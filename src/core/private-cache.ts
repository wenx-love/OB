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
import { isSelfReplacingWrapper, programIndex, evalWrites, isWithin } from './callee-identity.js';

const traverse = (typeof _traverse === 'function' ? _traverse : (_traverse as any).default) as typeof _traverse;

export type PrivateCacheProof =
  | { ok: true; cache: string; key: string; keyParam: string; writes: t.Node[]; callSites: number }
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
  const kb = keyBinding as Binding | null;
  if (!kb || writes.length === 0) return bad('没有找到缓存的读写');

  // 3. 键是某个形参的单射
  if (kb.constantViolations.length > 0 || !kb.path.isVariableDeclarator()) return bad('缓存的键被改写或不是 var 声明');
  const init = kb.path.node.init;
  let pId: t.Identifier | null = null;
  let other: t.Node | null = null;
  if (t.isIdentifier(init)) pId = init;
  else if (t.isBinaryExpression(init, { operator: '+' })) {
    if (t.isIdentifier(init.left) && fn.scope.getBinding(init.left.name)?.kind === 'param') { pId = init.left; other = init.right; }
    else if (t.isIdentifier(init.right) && fn.scope.getBinding(init.right.name)?.kind === 'param') { pId = init.right; other = init.left; }
  }
  const pb = pId ? fn.scope.getBinding(pId.name) : undefined;
  if (!pId || !pb || pb.kind !== 'param' || pb.scope !== fn.scope) return bad('缓存的键不是由解码函数的形参构成');
  if (other && !isLit(other)) {
    if (!t.isIdentifier(other)) return bad('缓存键里形参之外的部分不是字面量或局部变量');
    const eb = fn.scope.getBinding(other.name);
    const einit = eb?.path.isVariableDeclarator() ? eb.path.node.init : null;
    if (!eb || eb.scope !== fn.scope || eb.constantViolations.length > 0 || !t.isMemberExpression(einit) || !einit.computed || !t.isNumericLiteral(einit.property) || !t.isIdentifier(einit.object)) {
      return bad('缓存键里形参之外的部分不是 A[数字]');
    }
    const ab = fn.scope.getBinding(einit.object.name);
    if (!ab || ab.scope !== outer.scope || ab.constantViolations.length > 0) return bad('缓存键读取的数组不是包装的局部变量');
  }
  const topLevel = (fn.node.body as t.BlockStatement).body;
  const keyStmt = kb.path.parentPath!.node;
  const keyIndex = topLevel.indexOf(keyStmt as t.Statement);
  if (keyIndex < 0) return bad('缓存的键不在解码函数体顶层声明');
  let adjusted = false;
  for (const v of pb.constantViolations) {
    const n = v.node;
    const st = v.parentPath?.node;
    const okShape = t.isAssignmentExpression(n, { operator: '=' }) && t.isBinaryExpression(n.right) && (n.right.operator === '-' || n.right.operator === '+') &&
      t.isIdentifier(n.right.left, { name: pId.name }) && t.isNumericLiteral(n.right.right);
    const idx = topLevel.indexOf(st as t.Statement);
    if (!okShape || !t.isExpressionStatement(st) || idx < 0 || idx >= keyIndex || adjusted) return bad(`形参 ${pId.name} 在缓存键之外还被改写`);
    adjusted = true;
  }
  // 当前参数位置 j（R 以同样顺序委托，所以调用点第 j 个实参就是 P）
  const j = fn.node.params.findIndex((p) => t.isIdentifier(p, { name: pId!.name }));

  // 4. 写入的是返回值，命中时返回读出的值
  const ret = returnedLocal(fn);
  if (!ret) return bad('解码函数末尾没有返回一个局部变量');
  if (valueStores.some((x) => x !== ret)) return bad('写入缓存的值不是函数返回的值');
  for (const lb of reads) {
    const hit = ret.constantViolations.some((v) => t.isAssignmentExpression(v.node, { operator: '=' }) && t.isIdentifier(v.node.right, { name: lb.identifier.name }));
    if (!hit) return bad('读出的缓存值没有作为返回值');
  }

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
    const rest = JSON.stringify(args.filter((_, i) => i !== j).map(litKey));
    const k = litKey(pk);
    if (byKey.has(k) && byKey.get(k) !== rest) return bad(`同一个键实参 ${(pk as any).value} 配了不同的其余实参：缓存键没有覆盖全部参数`);
    byKey.set(k, rest);
  }
  if (types.size > 1) return bad('键对应的实参类型不一致，P + E 可能把不同的实参映射到同一个键');
  return { ok: true, cache: name, key: kb.identifier.name, keyParam: pId.name, writes, callSites: calls.sites.length };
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
    for (let round = 0; round < 4; round++) {
      traverse(ast, {
        VariableDeclarator(p) { if (t.isIdentifier(p.node.init) && names.has(p.node.init.name) && t.isIdentifier(p.node.id)) names.add(p.node.id.name); },
      });
    }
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
      notes.push({ ...f, category: 'self-memoization', message: `${f.message}：可证明的私有取值缓存（${pr.cache}[${pr.key}]，键由形参 ${pr.keyParam} 唯一确定，${pr.callSites} 个调用点的实参覆盖检查通过），降为备注` });
    } else blocking.push(f);
  }
  return { ...feats, blocking, notes, privateCaches: proofs };
}
