/**
 * Phase 4.7 第 3 步 I2 第 3 条（2026-11-28 用户选 A）：识别自替换包装里的私有取值缓存。
 *
 * jsjiami v7 的内层解码函数 F 把解码结果缓存在外层包装 R 的形参里（qccqcc 的 `_0x5dacbd`）：
 *   第一次调用时 `C = arguments`，之后 `v = C[k]`，未命中时计算 x、`C[k] = x`，命中时 `x = v`，最后返回 x。
 * 函数特征分析把这两处写入记为 outer-state-write，验证层因此把所有分组判为 dependency-suspected。
 *
 * 缓存本身改变返回值，只在两种情况下发生：缓存的值不是当次返回的值，或者参数不同的调用落到了同一个键上。
 * 下面的条件全部满足时，才把这些写入从「阻塞」降为「备注」；任何一条不满足，保持原来的阻塞。
 *   1. F 是 R 的自替换内层（isSelfReplacingWrapper），C 是 R 的形参或 R 内无初值的 var。
 *   2. 私有：C 只在 F 本身（不含 F 内嵌套的函数）出现，此外只能作为 R 末尾委托 `R(p1…pn)` 的实参出现；
 *      在 F 里只能是 `C = arguments | {} | []`、`L = C[K]`（读到一个局部变量）、`C[K] = X`（写入）。
 *   3. 键：所有读写都用同一个局部变量 K，K 只声明一次、不被改写，初值为 `P`、`P + E` 或 `E + P`。
 *      P 是 F 的一个形参，只允许在函数体顶层、K 声明之前被 `P = P ± 数字` 改写一次；
 *      E 是数字或字符串字面量，或一个只赋值一次的局部变量，其初值为 `A[数字]`，A 是 R 的局部变量。
 *      E 在初始化（字符串数组旋转）结束后固定，所以 K 是 P 的单射。
 *   4. 值：每处写入 `C[K] = X` 的 X 都是 F 最后返回的那个局部变量；每处读取 `L = C[K]` 都有 `X = L` 把命中的值作为返回值。
 *   5. 调用方：包装 R 及其全部别名（函数作用域内 `var X = Y` 链）只以三种方式出现：别名声明、全部实参都是字面量的直接调用、R 自身内部。
 *      不作为值传递、不以计算出的实参调用。字面量 eval 代码里的别名与调用一并计入；
 *      能看见某个函数作用域别名、内容无法读取的 eval 使证明失败。
 *   6. 键覆盖：P 对应的实参位置上，同一个值在所有调用点总是配同一组其余实参，所以缓存键相同就意味着实参完全相同；
 *      P 的字面量全是同一种类型，有 ± 调整时全是有限数字。
 * 已知局限：其他脚本、间接 eval 和别处内容无法读取的 eval 可以调用全局的 R，本脚本的静态检查看不到，
 *   与 I2 第 1 条对全局根绑定的局限相同。字符串数组在旋转期间被修改，属于确定性的初始化，返回值是否稳定仍由运行时的同参数一致观测判定。
 */
import type { NodePath, Binding } from '@babel/traverse';
import * as t from '@babel/types';
import { parse } from '@babel/parser';
import _traverse from '@babel/traverse';
import type { FunctionFeatures, FunctionFeature } from './function-features.js';
import { isSelfReplacingWrapper, isSelfReplacementOf, programIndex, evalWrites, isWithin } from './callee-identity.js';

const traverse = (typeof _traverse === 'function' ? _traverse : (_traverse as any).default) as typeof _traverse;

/**
 * 缓存键的构成（2026-11-28 M 行：用户断点命中后只读地取缓存值）。键 = 形参 paramIndex 的实参 + delta，再按 side 与 e 拼接（JS 的 + 语义）。
 * e：null 表示键就是形参；literal 是字面量；array 表示包装的局部数组 arrayName 的第 index 个元素（运行时从闭包读取）。
 */
export interface CacheKeyRecipe {
  cacheName: string;
  paramIndex: number;
  delta: number;
  side: 'P+E' | 'E+P';
  e: null | { kind: 'literal'; value: string | number } | { kind: 'array'; arrayName: string; index: number };
}

export type PrivateCacheProof =
  | { ok: true; cache: string; key: string; keyParam: string; writes: t.Node[]; callSites: number; assumptions: string[]; recipe: CacheKeyRecipe }
  | { ok: false; cache: string; reason: string };

const isLit = (n: t.Node | null | undefined): n is t.StringLiteral | t.NumericLiteral | t.BooleanLiteral | t.NullLiteral =>
  t.isStringLiteral(n) || t.isNumericLiteral(n) || t.isBooleanLiteral(n) || t.isNullLiteral(n);
const litKey = (n: t.Node): string => JSON.stringify([n.type, (n as any).value ?? null]);

/** F 被赋给的包装 R 的绑定（自替换形状成立时） */
function wrapperRootOf(fn: NodePath<t.Function>): Binding | null {
  const assign = fn.parentPath;
  if (!assign?.isAssignmentExpression({ operator: '=' }) || !t.isIdentifier(assign.node.left)) return null;
  const root = assign.scope.getBinding(assign.node.left.name);
  return root && isSelfReplacingWrapper(root, fn) ? root : null;
}

/** F 末尾返回的局部变量：`return X` 或 `return (…, X)` */
function returnedLocal(fn: NodePath<t.Function>): Binding | null {
  const body = fn.node.body;
  if (!t.isBlockStatement(body)) return null;
  const last = body.body[body.body.length - 1];
  if (!t.isReturnStatement(last)) return null;
  const arg = t.isSequenceExpression(last.argument) ? last.argument.expressions[last.argument.expressions.length - 1] : last.argument;
  if (!t.isIdentifier(arg)) return null;
  const b = fn.scope.getBinding(arg.name);
  return b && b.scope === fn.scope ? b : null;
}

function proveCache(fn: NodePath<t.Function>, root: Binding, cache: Binding): PrivateCacheProof {
  const name = cache.identifier.name;
  const bad = (reason: string): PrivateCacheProof => ({ ok: false, cache: name, reason });
  const outer = root.path as NodePath<t.FunctionDeclaration>;
  // 1. C 属于 R
  if (cache.scope !== outer.scope) return bad(`${name} 不是包装 ${root.identifier.name} 的形参或局部变量`);
  if (cache.kind !== 'param' && !(cache.kind === 'var' && cache.path.isVariableDeclarator() && !cache.path.node.init)) return bad(`${name} 不是形参或无初值的 var`);
  const lastStmt = outer.node.body.body[outer.node.body.body.length - 1] as t.ReturnStatement;
  const delegation = (lastStmt.argument as t.SequenceExpression).expressions[1] as t.CallExpression;

  // 2. 私有，且只以缓存的形状出现
  let keyBinding: Binding | null = null;
  const writes: t.Node[] = [];
  const reads: Binding[] = [];
  const valueStores: Binding[] = [];
  const sameKey = (k: t.Node, at: NodePath): string | null => {
    if (!t.isIdentifier(k)) return '缓存的键不是局部变量';
    const kb = at.scope.getBinding(k.name);
    if (!kb || kb.scope !== fn.scope) return `缓存的键 ${k.name} 不是解码函数的局部变量`;
    if (keyBinding && keyBinding !== kb) return '缓存的读写使用了不同的键';
    keyBinding = kb;
    return null;
  };
  for (const ref of cache.referencePaths) {
    if (!isWithin(ref, fn)) {
      if (delegation.arguments.includes(ref.node as t.Expression)) continue;
      return bad(`${name} 在解码函数之外被读取（第 ${ref.node.loc?.start.line ?? '?'} 行）`);
    }
    if (ref.getFunctionParent()?.node !== fn.node) return bad(`${name} 在解码函数内嵌套的函数里被使用`);
    const member = ref.parentPath;
    if (!member?.isMemberExpression() || member.node.object !== ref.node || !member.node.computed) return bad(`${name} 不是以 ${name}[键] 的形式使用`);
    const why = sameKey(member.node.property, member);
    if (why) return bad(why);
    const use = member.parentPath!;
    if (use.isAssignmentExpression({ operator: '=' }) && use.node.left === member.node) {
      if (!t.isIdentifier(use.node.right)) return bad('写入缓存的不是一个局部变量');
      const xb = use.scope.getBinding(use.node.right.name);
      if (!xb || xb.scope !== fn.scope) return bad('写入缓存的不是解码函数的局部变量');
      valueStores.push(xb);
      writes.push(use.node);
    } else if (use.isVariableDeclarator() && use.node.init === member.node && t.isIdentifier(use.node.id)) {
      const lb = use.scope.getBinding(use.node.id.name);
      if (!lb || lb.scope !== fn.scope || lb.constantViolations.length > 0) return bad('读出缓存的局部变量被改写');
      reads.push(lb);
    } else return bad(`${name}[键] 出现在缓存读写之外的位置`);
  }
  for (const v of cache.constantViolations) {
    if (!isWithin(v, fn) || v.getFunctionParent()?.node !== fn.node) return bad(`${name} 在解码函数之外被赋值`);
    const n = v.node;
    if (!t.isAssignmentExpression(n, { operator: '=' }) || !(t.isIdentifier(n.right, { name: 'arguments' }) || (t.isObjectExpression(n.right) && n.right.properties.length === 0) || (t.isArrayExpression(n.right) && n.right.elements.length === 0))) {
      return bad(`${name} 的赋值不是新建缓存对象（arguments、{}、[]）`);
    }
    writes.push(n);
  }
  const initKinds = new Set(cache.constantViolations.map((v) => {
    const r = (v.node as t.AssignmentExpression).right;
    return t.isIdentifier(r, { name: 'arguments' }) ? 'arguments' : t.isArrayExpression(r) ? 'array' : 'object';
  }));
  const kb = keyBinding as Binding | null;
  if (!kb || writes.length === 0) return bad('没有找到缓存的读写');
  // K 行第五轮：宽松模式下 arguments[i] 与形参联动，arguments[0] = 99 会悄悄改掉键对应的形参。
  // 解码函数本身（不含嵌套的普通函数）里，arguments 只能出现在新建缓存的那一处 C = arguments
  const initArgs = new Set(cache.constantViolations.map((v) => (v.node as t.AssignmentExpression).right));
  let stray: t.Node | null = null;
  fn.traverse({
    Function(p) { if (!p.isArrowFunctionExpression()) p.skip(); },
    Identifier(p) { if (!stray && p.node.name === 'arguments' && p.isReferencedIdentifier() && !initArgs.has(p.node)) { stray = p.node; p.stop(); } },
  });
  if (stray) return bad(`解码函数在第 ${(stray as t.Node).loc?.start.line ?? '?'} 行使用了 arguments（宽松模式下可改写键对应的形参）`);

  // 3. 键是某个形参的单射
  if (kb.constantViolations.length > 0 || !kb.path.isVariableDeclarator()) return bad('缓存的键被改写或不是 var 声明');
  const init = kb.path.node.init;
  let pId: t.Identifier | null = null;
  let other: t.Node | null = null;
  let integerKeyArgs = false;
  let eRecipe: CacheKeyRecipe['e'] = null;
  // 键里可能出现的数字部分（E 为数字字面量或数组的数字取值），以及 E 是否为字符串；用来检查键会不会与缓存对象自带的属性同名
  let eNumbers: number[] = [];
  let eHasString = false;
  let eString: string | null = null;
  let eDigitStrings: string[] = [];
  const assumptions: string[] = [];
  if (t.isIdentifier(init)) pId = init;
  else if (t.isBinaryExpression(init, { operator: '+' })) {
    if (t.isIdentifier(init.left) && fn.scope.getBinding(init.left.name)?.kind === 'param') { pId = init.left; other = init.right; }
    else if (t.isIdentifier(init.right) && fn.scope.getBinding(init.right.name)?.kind === 'param') { pId = init.right; other = init.left; }
  }
  const pb = pId ? fn.scope.getBinding(pId.name) : undefined;
  if (!pId || !pb || pb.kind !== 'param' || pb.scope !== fn.scope) return bad('缓存的键不是由解码函数的形参构成');
  const keySide: 'P+E' | 'E+P' = t.isIdentifier(init) || (t.isBinaryExpression(init) && init.left === pId) ? 'P+E' : 'E+P';
  if (other && !isLit(other)) {
    if (!t.isIdentifier(other)) return bad('缓存键里形参之外的部分不是字面量或局部变量');
    const eb = fn.scope.getBinding(other.name);
    const einit = eb?.path.isVariableDeclarator() ? eb.path.node.init : null;
    if (t.isMemberExpression(einit) && t.isIdentifier(einit.object) && t.isNumericLiteral(einit.property)) eRecipe = { kind: 'array', arrayName: einit.object.name, index: einit.property.value };
    if (!eb || eb.scope !== fn.scope || eb.constantViolations.length > 0 || !t.isMemberExpression(einit) || !einit.computed || !t.isNumericLiteral(einit.property) || !t.isIdentifier(einit.object)) {
      return bad('缓存键里形参之外的部分不是 A[数字]');
    }
    const ab = fn.scope.getBinding(einit.object.name);
    if (!ab || ab.scope !== outer.scope || ab.constantViolations.length > 0) return bad('缓存键读取的数组不是包装的局部变量');
    // K 行第四轮：数组在包装和解码函数里只能被读取；被传出（mutate(arr)）、写入或调用方法，E 就可能变成任意值
    const ro = arrayReadOnlyProblem(ab);
    if (ro) return bad(ro);
    // E 只能是数组字面量里的元素：元素是互不相同的非空字符串，且在 P 的一侧不以数字或 - 结尾/开头，K 才能唯一拆回 (P, E)
    const elements = helperArrayElements(ab, assumptions);
    if (!elements) return bad('无法确认缓存键读取的数组只含字符串字面量');
    const injective = elementsInjectiveProblem(elements, t.isIdentifier(init) || (t.isBinaryExpression(init) && init.left === pId) ? 'P+E' : 'E+P');
    if (injective) return bad(injective);
    integerKeyArgs = true;
    eNumbers = elements.values.filter((v): v is number => typeof v === 'number');
    eDigitStrings = elements.values.filter((v): v is string => typeof v === 'string' && /^[0-9]*$/.test(v)); // 只有全是数字的元素才可能拼成下标
  } else if (t.isNumericLiteral(other)) { eNumbers = [other.value]; eRecipe = { kind: 'literal', value: other.value }; }
  else if (t.isStringLiteral(other)) { eHasString = true; eString = other.value; eRecipe = { kind: 'literal', value: other.value }; }
  else if (other) return bad('缓存键里形参之外的字面量不是数字或字符串（布尔值、null 与数字相加会改变键的含义）');
  const topLevel = (fn.node.body as t.BlockStatement).body;
  const keyStmt = kb.path.parentPath!.node;
  const keyIndex = topLevel.indexOf(keyStmt as t.Statement);
  if (keyIndex < 0) return bad('缓存的键不在解码函数体顶层声明');
  let adjusted = false;
  let delta = 0;
  for (const v of pb.constantViolations) {
    const n = v.node;
    const st = v.parentPath?.node;
    const okShape = t.isAssignmentExpression(n, { operator: '=' }) && t.isBinaryExpression(n.right) && (n.right.operator === '-' || n.right.operator === '+') &&
      t.isIdentifier(n.right.left, { name: pId.name }) && t.isNumericLiteral(n.right.right);
    const idx = topLevel.indexOf(st as t.Statement);
    if (!okShape || !t.isExpressionStatement(st) || idx < 0 || idx >= keyIndex || adjusted) return bad(`形参 ${pId.name} 在缓存键之外还被改写`);
    adjusted = true;
    const r = (n as t.AssignmentExpression).right as t.BinaryExpression;
    delta = (r.operator === '-' ? -1 : 1) * (r.right as t.NumericLiteral).value;
  }
  // 当前参数位置 j（R 以同样顺序委托，所以调用点第 j 个实参就是 P）
  const j = fn.node.params.findIndex((p) => t.isIdentifier(p, { name: pId!.name }));

  // 4. 写入的是返回值，命中时返回读出的值：严格匹配 `return !L ? (…, C[K] = X) : X = L, X`（K 行第四轮的命中、未命中反例）
  const ret = returnedLocal(fn);
  if (!ret) return bad('解码函数末尾没有返回一个局部变量');
  if (valueStores.some((x) => x !== ret)) return bad('写入缓存的值不是函数返回的值');
  const shape = returnShapeProblem(fn, name, ret, reads, writes);
  if (shape) return bad(shape);

  // 5、6. 调用方与键覆盖
  const calls = collectCalls(root, outer);
  if (!calls.ok) return bad(calls.reason);
  const byKey = new Map<string, string>();
  const types = new Set<string>();
  for (const args of calls.sites) {
    if (args.length <= j) return bad('有调用点没有传入缓存键对应的实参');
    const pk = args[j];
    types.add(pk.type);
    if (adjusted && (!t.isNumericLiteral(pk) || !Number.isFinite(pk.value))) return bad('键对应的实参不全是有限数字');
    if (integerKeyArgs && (!t.isNumericLiteral(pk) || !Number.isSafeInteger(pk.value))) return bad('键由形参和数组元素拼成时，键对应的实参必须全是整数');
    // K 行第六轮：缓存对象是 arguments 时，它一开始就带着第一次调用的实参（下标 0…n-1，n 为包装委托的实参个数）；
    // 数字键落在这个范围里，命中的就是实参而不是解码结果。字符串实参直接作键，还可能与 length、constructor 等自带属性同名
    if (t.isNumericLiteral(pk)) {
      const pv = pk.value + delta;
      const numericKeys = eHasString ? [] : eNumbers.length > 0 ? eNumbers.map((m) => pv + m) : other ? [] : [pv];
      if (initKinds.has('arguments')) {
        const hitArg = numericKeys.find((k) => Number.isInteger(k) && k >= 0 && k < outer.node.params.length);
        if (hitArg !== undefined) return bad(`缓存对象是 arguments，键 ${hitArg} 会读到第一次调用的实参`);
        // K 行第七、八轮：键里有字符串部分时，按具体实参拼出键串（区分 P + E 与 E + P），只要是小于委托实参个数的下标就会读到实参。
        // 不再按「至少两位、参数不超过 10 个」推断（包装可以有任意多个形参）
        const ps = Object.is(pv, -0) ? '0' : String(pv);
        const spell = (str: string) => (keySide === 'P+E' ? ps + str : str + ps);
        const isArgIndex = (ks: string) => /^(0|[1-9][0-9]*)$/.test(ks) && Number(ks) < outer.node.params.length;
        if (eString !== null && isArgIndex(spell(eString))) return bad(`缓存对象是 arguments，键 "${spell(eString)}" 会读到第一次调用的实参`);
        for (const str of eDigitStrings) if (isArgIndex(spell(str))) return bad(`缓存对象是 arguments，键 "${spell(str)}" 会读到第一次调用的实参`);
      }
    } else {
      return bad('键对应的实参不是数字：字符串实参拼成的键可能与缓存对象自带的属性（length、constructor 等）同名');
    }
    const rest = JSON.stringify(args.filter((_, i) => i !== j).map(litKey));
    const k = litKey(pk);
    if (byKey.has(k) && byKey.get(k) !== rest) return bad(`同一个键实参 ${(pk as any).value} 配了不同的其余实参：缓存键没有覆盖全部参数`);
    byKey.set(k, rest);
  }
  if (types.size > 1) return bad('键对应的实参类型不一致，P + E 可能把不同的实参映射到同一个键');
  return { ok: true, cache: name, key: kb.identifier.name, keyParam: pId.name, writes, callSites: calls.sites.length, assumptions,
    recipe: { cacheName: name, paramIndex: j, delta, side: keySide, e: eRecipe } };
}

/** 数组绑定的每处引用都是 A[表达式] 的普通读取：不被写入、不调用方法、不被当作值传出 */
function arrayReadOnlyProblem(ab: Binding): string | null {
  const name = ab.identifier.name;
  for (const ref of ab.referencePaths) {
    const m = ref.parentPath;
    if (!m?.isMemberExpression() || m.node.object !== ref.node) return `字符串数组 ${name} 被当作值使用（第 ${ref.node.loc?.start.line ?? '?'} 行），可能在别处被改写`;
    // 只认确定是读取的上下文（白名单）；解构赋值 [A[0]] = … 之类的写入位置都不在其中（K 行第五轮）
    const use = m.parentPath!;
    const u = use.node;
    const isRead = (use.isVariableDeclarator() && u === use.node && (u as t.VariableDeclarator).init === m.node)
      || (use.isAssignmentExpression() && (u as t.AssignmentExpression).right === m.node)
      || use.isBinaryExpression() || use.isLogicalExpression() || use.isConditionalExpression() || use.isSequenceExpression() || use.isReturnStatement()
      || (use.isUnaryExpression() && (u as t.UnaryExpression).operator !== 'delete')
      || (use.isCallExpression() && (u as t.CallExpression).arguments.includes(m.node as any))
      || (use.isMemberExpression() && (u as t.MemberExpression).object === m.node && !use.parentPath?.isAssignmentExpression());
    if (!isRead) return `字符串数组 ${name} 出现在读取以外的位置（第 ${m.node.loc?.start.line ?? '?'} 行），可能被写入或调用方法`;
  }
  return null;
}

/** 数组来自包装委托前的纯辅助函数 `var A = H()`：收集 H 里所有数组字面量的元素；元素只能是字符串字面量，或初值为字符串字面量、从不改写的变量 */
/**
 * 辅助函数实际返回的数组（K 行第五轮：只看返回值，不看函数里别的数组字面量）：
 * `return <可证明数组>`，或自替换形状 `var X = <可证明数组>; H = function () { return X; }; return H();`（X 从不改写）。
 */
function helperReturnedArray(hp: NodePath<t.FunctionDeclaration>): NodePath | null {
  const body = hp.get('body').get('body');
  const last = body[body.length - 1];
  if (!last?.isReturnStatement()) return null;
  // K 行第六轮：只认唯一的一条 return（不含嵌套函数里的）；前面还有 return 时，实际返回的可能是另一个数组
  let returns = 0;
  hp.get('body').traverse({ Function(p) { p.skip(); }, ReturnStatement() { returns++; } });
  if (returns !== 1) return null;
  const arg = last.get('argument') as unknown as NodePath;
  if (arg.node && provablyArrayNode(arg.node)) return arg;
  const name = hp.node.id?.name;
  if (!name || !arg.isCallExpression() || !t.isIdentifier(arg.node.callee, { name }) || arg.node.arguments.length > 0) return null;
  const hb = hp.parentPath!.scope.getBinding(name);
  if (!hb || hb.constantViolations.length !== 1) return null;
  const assign = hb.constantViolations[0].node;
  if (!t.isAssignmentExpression(assign) || !t.isFunctionExpression(assign.right)) return null;
  const inner = assign.right.body.body;
  if (inner.length !== 1 || !t.isReturnStatement(inner[0]) || !t.isIdentifier(inner[0].argument)) return null;
  // K 行第七轮：内层函数的形参或局部变量可能遮蔽外层的 X（function (X) { return X; } 返回的是实参）：在内层函数的作用域里解析
  if (assign.right.params.length > 0) return null;
  const innerFn = hb.constantViolations[0].get('right') as unknown as NodePath;
  const xb = innerFn.scope.getBinding(inner[0].argument.name);
  if (!xb || xb.scope !== hp.scope || xb.constantViolations.length > 0 || !xb.path.isVariableDeclarator()) return null;
  const init = xb.path.get('init') as unknown as NodePath;
  return init.node && provablyArrayNode(init.node) ? init : null;
}

/** 与 callee-identity 的 provablyArray 相同的形状：数组字面量、数组字面量的 .concat(可证明数组…)、每条 return 都返回可证明数组的 IIFE */
function provablyArrayNode(n: t.Node): boolean {
  if (t.isArrayExpression(n)) return true;
  if (!t.isCallExpression(n)) return false;
  const c = n.callee;
  if (t.isMemberExpression(c)) return !c.computed && t.isIdentifier(c.property, { name: 'concat' }) && t.isArrayExpression(c.object) && n.arguments.every((a) => provablyArrayNode(a));
  if (!t.isFunctionExpression(c) || n.arguments.length > 0) return false;
  const body = c.body.body;
  const last = body[body.length - 1];
  return t.isReturnStatement(last) && !!last.argument && provablyArrayNode(last.argument) && body.slice(0, -1).every((s) => !t.isReturnStatement(s));
}

/**
 * 数组元素可能的取值：只收集辅助函数返回的那个数组里的元素。
 * 元素是字符串字面量；或是变量，取它的初值和所有赋值（都必须是字面量，K 行第五轮：创建前被改写的值也要算进去）。
 */
interface ElementValues { values: Array<string | number>; duplicate: string | number | null }

function helperArrayElements(ab: Binding, assumptions: string[]): ElementValues | null {
  if (!ab.path.isVariableDeclarator()) return null;
  const init = ab.path.node.init;
  if (!t.isCallExpression(init) || !t.isIdentifier(init.callee)) return null;
  const hb = ab.path.scope.getBinding(init.callee.name);
  const hp = hb?.path;
  if (!hp || !hp.isFunctionDeclaration()) return null;
  const returned = helperReturnedArray(hp);
  if (!returned) return null;
  // 每个数组位置一组可能取值；不同位置的取值有重叠才算元素重复（旋转后同一个首元素可能对应不同排列）
  const positions: Array<Set<string | number>> = [];
  let ok = true;
  const literalValue = (n: t.Node | null | undefined): string | number | undefined =>
    t.isStringLiteral(n) ? n.value : t.isNumericLiteral(n) ? n.value : undefined;
  const collect = (p: NodePath<t.ArrayExpression>) => {
    for (const el of p.node.elements) {
      const lit = literalValue(el);
      if (lit !== undefined) { positions.push(new Set([lit])); continue; }
      if (t.isIdentifier(el)) {
        const b = p.scope.getBinding(el.name);
        const v = b?.path.isVariableDeclarator() ? literalValue(b.path.node.init) : undefined;
        if (b && v !== undefined && declaredBeforeAnyCall(b)) {
          const assigned = b.constantViolations.map((c) => (t.isAssignmentExpression(c.node, { operator: '=' }) ? literalValue(c.node.right) : undefined));
          if (assigned.some((x) => x === undefined)) { ok = false; continue; }
          positions.push(new Set([v, ...(assigned as Array<string | number>)]));
          if (assigned.length > 0) assumptions.push(`数组元素 ${el.name} 还会被赋值为 ${assigned.map((x) => JSON.stringify(x)).join('、')}，已按它的全部可能取值检查键的单射`);
          continue;
        }
      }
      ok = false;
    }
  };
  if (returned.isArrayExpression()) collect(returned);
  returned.traverse({ ArrayExpression(p) { collect(p); } });
  if (!ok || positions.length === 0) return null;
  assumptions.push(`字符串数组在包装之外仍可被改动（辅助函数 ${init.callee.name} 被交给其他代码，qccqcc 为加载时的旋转），按只被轮换、不写入新值处理`);
  const seen = new Set<string | number>();
  let duplicate: string | number | null = null;
  for (const set of positions) for (const v of set) { if (seen.has(v) && duplicate === null) duplicate = v; seen.add(v); }
  return { values: [...seen], duplicate };
}

/**
 * 元素变量是顶层 var，且声明之前的顶层语句里没有调用（函数体不算，声明时不执行）：
 * 本脚本里任何代码调用辅助函数时，它都已经有了初值，不会读到 undefined（K 行第五轮）。
 */
function declaredBeforeAnyCall(b: Binding): boolean {
  if (b.kind !== 'var' || !b.scope.path.isProgram()) return false;
  const stmts = (b.scope.path as NodePath<t.Program>).get('body');
  const idx = stmts.findIndex((s) => s.node === b.path.parentPath?.node);
  if (idx < 0) return false;
  // K 行第六轮：可选调用、getter、valueOf 等都能在声明之前间接调用到辅助函数，所以不再列举「调用」，改为白名单：
  // 声明之前的顶层语句只能是函数声明、空语句、初值为字面量（或没有初值）的 var，以及「名字或成员 = 字面量」的赋值语句。
  // 给 window 属性赋值时触发的、其他脚本定义的 setter 属于已知局限。
  const simpleTarget = (n: t.Node): boolean =>
    t.isIdentifier(n) || (t.isMemberExpression(n) && !n.computed && t.isIdentifier(n.property) && simpleTarget(n.object));
  const literalAssign = (e: t.Node): boolean =>
    t.isAssignmentExpression(e, { operator: '=' }) && simpleTarget(e.left) && isLit(e.right);
  for (const st of stmts.slice(0, idx)) {
    const n = st.node;
    if (t.isFunctionDeclaration(n) || t.isEmptyStatement(n)) continue;
    if (t.isVariableDeclaration(n) && n.kind === 'var' && n.declarations.every((d) => t.isIdentifier(d.id) && (!d.init || isLit(d.init)))) continue;
    if (t.isExpressionStatement(n) && (literalAssign(n.expression) || (t.isSequenceExpression(n.expression) && n.expression.expressions.every(literalAssign)))) continue;
    return false;
  }
  return true;
}

/**
 * 键 = String(P) + E（或 E + String(P)），P 是整数实参，E 取自数组元素。两组 (P1, E1)、(P2, E2) 同键，当且仅当
 * P+E：某个元素等于「若干位数字 + 另一个元素」（String(P2) = String(P1) + 这些数字）；
 * E+P：某个元素等于「另一个元素 + 若干位数字（可带开头的负号）」。
 * 逐个元素检查这两种拆法，再要求元素非空、互不相同，就能保证键唯一对应 (P, E)。
 */
function elementsInjectiveProblem(ev: ElementValues, side: 'P+E' | 'E+P'): string | null {
  if (ev.duplicate !== null) return `字符串数组里不同位置可能取到同一个值 ${JSON.stringify(ev.duplicate)}，旋转后同一个首元素可能对应不同的数组排列`;
  const elements = ev.values.filter((v): v is string => typeof v === 'string');
  const numbers = ev.values.filter((v): v is number => typeof v === 'number');
  const set = new Set(elements);
  if (set.has('')) return '字符串数组里有空字符串';
  // 数字取值 N：键变成数值相加 P + N（字符串是 String(P + N)）。只允许一个整数取值，且没有全是数字的字符串元素，两类键才不会相同
  if (numbers.length > 1) return `数组元素可能取到多个数字（${numbers.slice(0, 3).join('、')}），P + 数字会同键`;
  if (numbers.length === 1) {
    if (!Number.isSafeInteger(numbers[0])) return `数组元素可能取到非整数 ${numbers[0]}`;
    const digitLike = elements.find((e) => (side === 'P+E' ? /^[0-9]+$/ : /^-?[0-9]*$/).test(e));
    if (digitLike !== undefined) return `数组元素可能取到数字 ${numbers[0]}，又有全是数字的字符串元素 ${JSON.stringify(digitLike)}，两类键可能相同`;
  }
  for (const e of elements) {
    if (side === 'P+E') {
      const digits = /^[0-9]+/.exec(e)?.[0].length ?? 0;
      for (let k = 1; k <= digits; k++) {
        if (set.has(e.slice(k))) return `数组元素 ${JSON.stringify(e.slice(0, 16))} 等于数字 ${JSON.stringify(e.slice(0, k))} 加另一个元素，形参与它们拼接后会同键`;
      }
    } else {
      for (let j = e.length - 1; j >= 1 && /^-?[0-9]*$/.test(e.slice(j)); j--) {
        if (set.has(e.slice(0, j))) return `数组元素 ${JSON.stringify(e.slice(0, 16))} 等于另一个元素加 ${JSON.stringify(e.slice(j))}，与形参拼接后会同键`;
      }
    }
  }
  return null;
}

/**
 * 末尾必须是 `return !L ? (…, C[K] = X) : X = L, X`：
 * 未命中分支的最后一步就是写入缓存；命中分支只做 X = L；X 在缓存读取之后不在别处被改写。
 */
function returnShapeProblem(fn: NodePath<t.Function>, cacheName: string, ret: Binding, reads: Binding[], writes: t.Node[]): string | null {
  const body = (fn.node.body as t.BlockStatement).body;
  const last = body[body.length - 1] as t.ReturnStatement;
  const seq = t.isSequenceExpression(last.argument) ? last.argument.expressions : null;
  if (!seq || seq.length !== 2 || !t.isIdentifier(seq[1], { name: ret.identifier.name })) return '解码函数末尾不是 return 条件表达式, X 的形状';
  const cond = seq[0];
  if (reads.length !== 1) return '缓存读取不止一处';
  const L = reads[0].identifier.name;
  const X = ret.identifier.name;
  if (!t.isConditionalExpression(cond) || !t.isUnaryExpression(cond.test, { operator: '!' }) || !t.isIdentifier(cond.test.argument, { name: L })) return '命中判断不是 !L ? 未命中 : 命中';
  if (!t.isAssignmentExpression(cond.alternate, { operator: '=' }) || !t.isIdentifier(cond.alternate.left, { name: X }) || !t.isIdentifier(cond.alternate.right, { name: L })) return '命中分支不是单纯的 X = L';
  const miss = t.isSequenceExpression(cond.consequent) ? cond.consequent.expressions : [cond.consequent];
  const store = miss[miss.length - 1];
  const memberWrites = writes.filter((w) => t.isAssignmentExpression(w) && t.isMemberExpression(w.left));
  if (memberWrites.length !== 1 || memberWrites[0] !== store) return `未命中分支的最后一步不是唯一的一次 ${cacheName}[K] = X`;
  const readStmt = reads[0].path.parentPath!.node;
  for (const v of ret.constantViolations) {
    if (v.getFunctionParent()?.node !== fn.node) return `返回值 ${X} 在嵌套函数里被改写`;
    if (v.node === cond.alternate) continue;
    const s = v.node.start ?? 0;
    if (s < (readStmt.start ?? 0)) continue; // 缓存读取之前的计算
    if (s >= (cond.consequent.start ?? 0) && s < (store.start ?? 0)) continue; // 未命中分支里、写入缓存之前的计算
    return `返回值 ${X} 在缓存读取之后、写入缓存之外的位置被改写（第 ${v.node.loc?.start.line ?? '?'} 行）`;
  }
  return null;
}

type Calls = { ok: true; sites: t.Node[][] } | { ok: false; reason: string };

/** 包装 R 及其全部别名的每一次出现；以值传递、实参不是字面量都使证明失败 */
function collectCalls(root: Binding, outer: NodePath<t.FunctionDeclaration>): Calls {
  const family = new Set<Binding>([root]);
  const sites: t.Node[][] = [];
  const queue: Binding[] = [root];
  const lastStmt = outer.node.body.body[outer.node.body.body.length - 1] as t.ReturnStatement;
  const delegation = (lastStmt.argument as t.SequenceExpression).expressions[1] as t.CallExpression;
  while (queue.length) {
    const b = queue.shift()!;
    for (const ref of b.referencePaths) {
      const par = ref.parentPath!;
      // K 行第四轮：with 里的名字可能解析到对象属性，静态列出的调用点就不可信
      if (ref.findParent((q) => q.isWithStatement())) return { ok: false, reason: `解码函数或别名 ${(ref.node as t.Identifier).name} 出现在 with 语句里（第 ${ref.node.loc?.start.line ?? '?'} 行）` };
      if (isWithin(ref, outer)) {
        // 包装自身内部只允许：末尾的委托调用、读写自身属性（R.x）；把 R 当作值传出去同样使证明失败
        if (par.node === delegation && delegation.callee === ref.node) continue;
        if (par.isMemberExpression() && par.node.object === ref.node) continue;
        return { ok: false, reason: `包装 ${root.identifier.name} 在自身内部第 ${ref.node.loc?.start.line ?? '?'} 行被当作值使用` };
      }
      if (par.isVariableDeclarator() && par.node.init === ref.node && t.isIdentifier(par.node.id)) {
        const nb = par.scope.getBinding(par.node.id.name);
        if (!nb || nb.constantViolations.length > 0) return { ok: false, reason: `别名 ${par.node.id.name} 被改写` };
        if (!family.has(nb)) { family.add(nb); queue.push(nb); }
        continue;
      }
      if (par.isCallExpression() && par.node.callee === ref.node) {
        if (!par.node.arguments.every((a) => isLit(a))) return { ok: false, reason: `第 ${par.node.loc?.start.line ?? '?'} 行以非字面量实参调用了解码函数` };
        sites.push(par.node.arguments as t.Node[]);
        continue;
      }
      return { ok: false, reason: `解码函数 ${ref.node.type === 'Identifier' ? (ref.node as t.Identifier).name : ''} 在第 ${ref.node.loc?.start.line ?? '?'} 行被当作值使用` };
    }
  }
  // 字面量 eval 代码里的别名与调用；内容无法读取的 eval 若能看见函数作用域的别名，证明失败
  for (const e of programIndex(outer).evals) {
    const visible = [...family].filter((b) => isWithin(e, b.scope.path) && e.scope.getBinding(b.identifier.name) === b);
    if (visible.length === 0) continue;
    const writes = evalWrites(e);
    if (writes === null) {
      if (visible.some((b) => !b.scope.path.isProgram())) return { ok: false, reason: '能看见解码函数别名的 eval 内容无法读取' };
      continue; // 全局根绑定：已知局限
    }
    const arg = e.node.arguments[0];
    const src = t.isStringLiteral(arg) ? arg.value : t.isTemplateLiteral(arg) ? arg.quasis[0]?.value.cooked ?? '' : '';
    const names = new Set(visible.map((b) => b.identifier.name));
    let failure: string | null = null;
    const ast = parse(src, { sourceType: 'script' });
    // K 行第四轮：eval 代码改写了解码函数的任何别名，别名可能指向别的函数，或别的名字变成解码函数的别名，证明失败
    const rewritten = visible.find((b) => writes.has(b.identifier.name));
    if (rewritten) return { ok: false, reason: `eval 代码改写了解码函数的别名 ${rewritten.identifier.name}` };
    // K 行第五轮：eval 代码里按名字收集调用，不做作用域分析；它若声明了与外面可见别名同名的形参、变量或函数，名字就不再可靠，证明失败
    let shadow: string | null = null;
    traverse(ast, {
      Scopable(p) {
        if (shadow) return;
        for (const n of Object.keys(p.scope.bindings)) if (names.has(n)) { shadow = n; p.stop(); return; }
      },
    });
    if (shadow) return { ok: false, reason: `eval 代码里声明了与解码函数别名同名的 ${shadow}，按名字收集的调用点不可靠` };
    for (let round = 0; round < 4; round++) {
      traverse(ast, {
        VariableDeclarator(p) { if (t.isIdentifier(p.node.init) && names.has(p.node.init.name) && t.isIdentifier(p.node.id)) names.add(p.node.id.name); },
      });
    }
    traverse(ast, {
      AssignmentExpression(p) { if (!failure && t.isIdentifier(p.node.left) && names.has(p.node.left.name)) failure = `eval 代码改写了别名 ${p.node.left.name}`; },
      WithStatement() { if (!failure) failure = 'eval 代码里有 with 语句'; },
    });
    traverse(ast, {
      Identifier(p) {
        if (failure || !names.has(p.node.name) || !p.isReferencedIdentifier()) return;
        const par = p.parentPath;
        if (par.isVariableDeclarator() && par.node.init === p.node) return;
        if (par.isCallExpression() && par.node.callee === p.node) {
          if (!par.node.arguments.every((a) => isLit(a))) failure = 'eval 代码以非字面量实参调用了解码函数';
          else sites.push(par.node.arguments as t.Node[]);
          return;
        }
        failure = 'eval 代码把解码函数当作值使用';
      },
    });
    if (failure) return { ok: false, reason: failure };
  }
  return { ok: true, sites };
}

/** 常量算术表达式的值（数字字面量与 + - * 、正负号、括号）；不是常量返回 null */
function constNumber(n: t.Node | null | undefined): number | null {
  if (!n) return null;
  if (t.isNumericLiteral(n)) return n.value;
  if (t.isParenthesizedExpression(n)) return constNumber(n.expression);
  if (t.isUnaryExpression(n) && (n.operator === '-' || n.operator === '+')) { const v = constNumber(n.argument); return v === null ? null : n.operator === '-' ? -v : v; }
  if (t.isBinaryExpression(n) && (n.operator === '+' || n.operator === '-' || n.operator === '*')) {
    const a = constNumber(n.left as t.Node); const b = constNumber(n.right);
    if (a === null || b === null) return null;
    return n.operator === '+' ? a + b : n.operator === '-' ? a - b : a * b;
  }
  return null;
}

/**
 * 2026-12-02 政采云湖南站：只按形状推出缓存键规则，不做私有、键单射、调用方覆盖这些证明。
 * 结果只用来核对沙箱：按这条规则从页面缓存读出已解码的值，与沙箱对同一调用算出的值比较，一致的够多、没有不一致才信任沙箱；
 * 不直接当解码值替换（规则错了只会造成不一致，沙箱作废，偏向保守）。
 * 湖南站：字符串数组里夹着值静态未知的完整性校验元素，外层先执行的语句也不纯，proveCache 必然不成立；
 * 偏移与下标写成常量表达式（F=F-(-0x1fcc+0x72f+0x1*0x19ba)、B[0xb*0x3a+0x28*0x10+-0x4fe]）。
 * 形状：外层 R 在函数体里把自己换成内层 F；F 里 C = arguments | {} | []（C 是 R 的形参或局部变量），L = C[K]，
 * K 的初值为 P、P + E 或 E + P（P 是 F 的形参，最多在前面被 P = P ± 常量 改写一次；E 是字面量或 A[常量]，A 是 R 的局部变量）
 */
export function cacheShapeRecipe(entryFn: NodePath<t.Function>): CacheKeyRecipe | null {
  let fn: NodePath<t.Function> | null = null;
  let root: Binding | null = null;
  if (entryFn.isFunctionDeclaration() && entryFn.node.id) {
    const b = entryFn.parentPath?.scope.getBinding(entryFn.node.id.name);
    if (!b || b.path.node !== entryFn.node || b.constantViolations.length !== 1) return null;
    const v = b.constantViolations[0];
    if (!v.isAssignmentExpression({ operator: '=' }) || !isWithin(v, entryFn)) return null;
    const right = v.get('right') as unknown as NodePath;
    if (!right.isFunctionExpression()) return null;
    fn = right as unknown as NodePath<t.Function>;
    root = b;
  } else {
    const assign = entryFn.parentPath;
    if (!assign?.isAssignmentExpression({ operator: '=' }) || !t.isIdentifier(assign.node.left)) return null;
    const b = assign.scope.getBinding(assign.node.left.name);
    if (!b || !isSelfReplacementOf(b, entryFn)) return null;
    fn = entryFn;
    root = b;
  }
  const outerScope = root.path.scope;
  const inner = fn;
  const caches = new Set<Binding>();
  const reads: Array<{ cache: Binding; key: t.Identifier }> = [];
  inner.traverse({
    Function(p) { p.skip(); },
    AssignmentExpression(p) {
      const r = p.node.right;
      if (!t.isIdentifier(p.node.left) || !(t.isIdentifier(r, { name: 'arguments' }) || (t.isObjectExpression(r) && r.properties.length === 0) || (t.isArrayExpression(r) && r.elements.length === 0))) return;
      const b = p.scope.getBinding(p.node.left.name);
      if (b && b.scope === outerScope && b !== root) caches.add(b);
    },
    VariableDeclarator(p) {
      const init = p.node.init;
      if (!t.isMemberExpression(init) || !init.computed || !t.isIdentifier(init.object) || !t.isIdentifier(init.property)) return;
      const b = p.scope.getBinding(init.object.name);
      if (b) reads.push({ cache: b, key: init.property });
    },
  });
  for (const rd of reads) {
    if (!caches.has(rd.cache)) continue;
    const kb = inner.scope.getBinding(rd.key.name);
    if (!kb || kb.scope !== inner.scope || !kb.path.isVariableDeclarator() || kb.constantViolations.length > 0) continue;
    const init = kb.path.node.init;
    let pId: t.Identifier | null = null;
    let other: t.Node | null = null;
    if (t.isIdentifier(init)) pId = init;
    else if (t.isBinaryExpression(init, { operator: '+' })) {
      if (t.isIdentifier(init.left) && inner.scope.getBinding(init.left.name)?.kind === 'param') { pId = init.left; other = init.right; }
      else if (t.isIdentifier(init.right) && inner.scope.getBinding(init.right.name)?.kind === 'param') { pId = init.right; other = init.left as t.Node; }
    }
    const pb = pId ? inner.scope.getBinding(pId.name) : undefined;
    if (!pId || !pb || pb.kind !== 'param' || pb.scope !== inner.scope) continue;
    const side: 'P+E' | 'E+P' = t.isIdentifier(init) || (t.isBinaryExpression(init) && init.left === pId) ? 'P+E' : 'E+P';
    let e: CacheKeyRecipe['e'] = null;
    if (other) {
      if (t.isNumericLiteral(other) || t.isStringLiteral(other)) e = { kind: 'literal', value: other.value };
      else if (t.isIdentifier(other)) {
        const eb = inner.scope.getBinding(other.name);
        const einit = eb?.path.isVariableDeclarator() ? eb.path.node.init : null;
        if (!eb || eb.scope !== inner.scope || eb.constantViolations.length > 0 || !t.isMemberExpression(einit) || !einit.computed || !t.isIdentifier(einit.object)) continue;
        const ab = inner.scope.getBinding(einit.object.name);
        const idx = constNumber(einit.property);
        if (!ab || ab.scope !== outerScope || idx === null || !Number.isInteger(idx) || idx < 0) continue;
        e = { kind: 'array', arrayName: einit.object.name, index: idx };
      } else continue;
    }
    let delta = 0;
    if (pb.constantViolations.length > 1) continue;
    if (pb.constantViolations.length === 1) {
      const n = pb.constantViolations[0].node;
      if (!t.isAssignmentExpression(n, { operator: '=' }) || !t.isBinaryExpression(n.right) || (n.right.operator !== '-' && n.right.operator !== '+') || !t.isIdentifier(n.right.left, { name: pId.name })) continue;
      const c = constNumber(n.right.right);
      if (c === null) continue;
      delta = (n.right.operator === '-' ? -1 : 1) * c;
    }
    const j = inner.node.params.findIndex((p) => t.isIdentifier(p, { name: pId!.name }));
    if (j < 0) continue;
    return { cacheName: rd.cache.identifier.name, paramIndex: j, delta, side, e };
  }
  return null;
}

/**
 * 对被捕获函数的特征做第 3 条的后处理：可证明的私有缓存写入由阻塞降为备注。
 * 只处理 outer-state-write，且只处理写入目标是 R 的形参或局部变量、并且证明成立的那些位置。
 */
export function applyPrivateCache(fn: NodePath<t.Function>, feats: FunctionFeatures): FunctionFeatures & { privateCaches?: PrivateCacheProof[] } {
  if (!feats.blocking.some((f) => f.category === 'outer-state-write')) return feats;
  const root = wrapperRootOf(fn);
  if (!root) return feats;
  const outer = root.path;
  // 找出写入 R 作用域里绑定的赋值目标
  const targets = new Set<Binding>();
  fn.traverse({
    AssignmentExpression(p) {
      let left: t.Node = p.node.left;
      while (t.isMemberExpression(left)) left = left.object;
      if (!t.isIdentifier(left)) return;
      const b = p.scope.getBinding(left.name);
      if (b && b.scope === outer.scope && b !== root) targets.add(b);
    },
  });
  const proofs = [...targets].map((b) => proveCache(fn, root, b));
  const proven = new Set<string>();
  for (const pr of proofs) if (pr.ok) for (const w of pr.writes) proven.add((w.loc?.start.line ?? 0) + ':' + (w.loc?.start.column ?? 0));
  if (proven.size === 0) return { ...feats, privateCaches: proofs };
  const blocking: FunctionFeature[] = [];
  const notes = [...feats.notes];
  for (const f of feats.blocking) {
    if (f.category === 'outer-state-write' && proven.has(f.line + ':' + f.column)) {
      const pr = proofs.find((x) => x.ok && x.writes.some((w) => w.loc?.start.line === f.line && w.loc?.start.column === f.column)) as Extract<PrivateCacheProof, { ok: true }>;
      notes.push({ ...f, category: 'self-memoization', message: `${f.message}：可证明的私有取值缓存（${pr.cache}[${pr.key}]，键由形参 ${pr.keyParam} 唯一确定，${pr.callSites} 个调用点的实参覆盖检查通过）${pr.assumptions.length ? '；前提：' + pr.assumptions.join('；') : ''}，降为备注` });
    } else blocking.push(f);
  }
  return { ...feats, blocking, notes, privateCaches: proofs };
}
