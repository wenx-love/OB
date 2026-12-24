/**
 * 只读数组表（2026-12-06 同花顺 chameleon）。
 *
 * 有的混淆把字符串、数字和几个内置对象写进数组字面量，作为实参传给立即调用的函数，再在各处按下标读：
 *
 *   !function (n, t, r, e) {
 *     … Kn(t[3], e[1], n[8]) …
 *     function A(a) { var o, i, u; o = i = u = e; … o[44] … }
 *   }([…], […], […], […]);
 *
 * 能证明数组只读时，t[3] 就是第二个数组字面量里下标 3 的那一项：解码调用的实参能按字面量求出（断点处可以求值、核对、替换），
 * 还原视图里也能把这些读取换成字面量。证明不了就不认，调用点照旧按「实参不是字面量」处理。
 *
 * 「只读」的证明（以参数 X 为例，别名同样检查）：
 *   1. 函数是立即调用的函数表达式或箭头函数，实参里没有展开；参数都是互不相同的普通标识符；
 *      有名字的函数表达式，名字没有被引用（否则可能被再次调用，或经 f.arguments 改写参数）；
 *   2. 函数自己没有用 arguments（宽松模式下 arguments[i] 与参数联动）；函数里（含嵌套函数）没有 with、直接 eval；
 *      脚本里没有 f.arguments、g.caller 这样的读法（能从外面拿到正在执行的函数的实参；出现 "arguments" / "caller" 字符串、with 语句也算，
 *      见 scanReflective，2026-12-06 7c 审查）；
 *      函数里（含嵌套函数）没有与参数、别名同名的块级函数声明（宽松模式下块执行时会改写函数级的同名变量，Annex B）；
 *   3. X 没有被重新赋值；每一处引用都是：
 *        - 成员读取 X[k]、X.length 等（不是赋值左侧、自增、delete、for-in/of 左侧、解构目标）；
 *          处在被调用的位置时（X[k](…)，被调函数的 this 是 X），第 k 项只能是字面量或不读 this 的内置函数；new X[k]() 可以；
 *        - 别名：var a, b, c; … a = b = c = X（这个赋值的值没有被接着使用），a、b、c 是没有初值的 var、此后没有别的赋值；
 *          或 var a = X、此后没有别的赋值。别名的引用按同样的规则检查。
 *          别名在赋值之前是 undefined，那时读它的成员会抛错，不会读出别的值；
 *   4. 数组字面量里没有展开；读的下标是整数（字面量，或本身是能读出整数的表里的一项），落在数组里，不是空位。
 *
 * 读出的值：字符串、数字、布尔、null 字面量（可带一元运算），undefined / NaN / Infinity；
 * 或者内置对象、函数的名字（String、window 等，在数组字面量处没有被遮蔽）。名字只用在还原视图（读取处也没有被遮蔽时）
 * 和解码函数的特征识别里，不当作实参的值。
 * 前提（与产品其他部分相同）：页面没有改写这些内置对象，也没有在 Array.prototype 上加数字下标的属性。
 */
import * as t from '@babel/types';
import type { NodePath, Binding, Scope } from '@babel/traverse';
import { skipDull, someNode, walk } from './quick-walk.js';

export type TableValue = string | number | boolean | null | undefined;
export type TableElement = { kind: 'literal'; value: TableValue } | { kind: 'global'; name: string };

export interface TableRead {
  /** X[k] 本身。只在 fresh 构建的结果里可以拿来改写语法树（缓存的结果里路径可能已经过期） */
  path: NodePath<t.MemberExpression>;
  element: TableElement;
  /** 参数名（不是别名）、下标、数组字面量的起点：说明依据用 */
  table: string;
  index: number;
  arrayStart: number | null;
}

/**
 * 数组里可以按名字读出的全局：内置对象与函数、几个浏览器全局对象。
 * 以 X[k](…) 调用它们时 this 是 X：内置函数不读 this，浏览器的方法遇到别的 this 会抛错，都不会改写 X
 */
export const TABLE_GLOBALS = new Set([
  'window', 'self', 'globalThis', 'top', 'parent', 'frames', 'document', 'navigator', 'location', 'screen', 'history',
  'localStorage', 'sessionStorage', 'XMLHttpRequest', 'Image',
  'String', 'Number', 'Boolean', 'Object', 'Array', 'Function', 'RegExp', 'Date', 'Math', 'JSON', 'Symbol', 'Promise',
  'Error', 'TypeError', 'RangeError', 'SyntaxError', 'Map', 'Set', 'WeakMap', 'Reflect',
  'Uint8Array', 'Uint16Array', 'Uint32Array', 'Int8Array', 'Int16Array', 'Int32Array', 'ArrayBuffer', 'DataView',
  'parseInt', 'parseFloat', 'isNaN', 'isFinite', 'encodeURIComponent', 'decodeURIComponent', 'encodeURI', 'decodeURI',
  'escape', 'unescape', 'atob', 'btoa', 'setTimeout', 'setInterval', 'clearTimeout', 'clearInterval',
]);
/** 不可写的全局：直接当作值 */
const GLOBAL_VALUES = new Map<string, TableValue>([['undefined', undefined], ['NaN', NaN], ['Infinity', Infinity]]);

const MAX_ALIAS_DEPTH = 6;
const NOT = Symbol('not-literal');

/** 字面量（可带一元运算）的值；不是返回 NOT */
function literalOf(n: t.Node): TableValue | typeof NOT {
  if (t.isStringLiteral(n) || t.isNumericLiteral(n) || t.isBooleanLiteral(n)) return n.value;
  if (t.isNullLiteral(n)) return null;
  if (t.isTemplateLiteral(n) && n.expressions.length === 0 && n.quasis.length === 1) return n.quasis[0].value.cooked ?? NOT;
  if (t.isUnaryExpression(n) && (n.operator === '-' || n.operator === '+' || n.operator === '!' || n.operator === '~')) {
    const v = literalOf(n.argument);
    if (v === NOT) return NOT;
    const x: any = v;
    return n.operator === '-' ? -x : n.operator === '+' ? +x : n.operator === '!' ? !x : ~x;
  }
  return NOT;
}

function elementAt(arr: t.ArrayExpression, k: number, arrScope: Scope): TableElement | null {
  if (!Number.isInteger(k) || k < 0 || k >= arr.elements.length) return null;
  const e = arr.elements[k];
  if (!e || t.isSpreadElement(e)) return null;
  const v = literalOf(e);
  if (v !== NOT) return { kind: 'literal', value: v };
  if (t.isIdentifier(e) && !arrScope.getBinding(e.name)) {
    if (GLOBAL_VALUES.has(e.name)) return { kind: 'literal', value: GLOBAL_VALUES.get(e.name) };
    if (TABLE_GLOBALS.has(e.name)) return { kind: 'global', name: e.name };
  }
  return null;
}

/** 以 X[k](…) 调用时，第 k 项不会以 X 为 this 改写它：字面量、正则（调用会抛错），或 TABLE_GLOBALS 里没有被遮蔽的名字 */
function inertCallee(arr: t.ArrayExpression, k: number | null, arrScope: Scope): boolean {
  if (k === null || !Number.isInteger(k) || k < 0 || k >= arr.elements.length) return false;
  const e = arr.elements[k];
  if (!e || t.isSpreadElement(e)) return false;
  if (literalOf(e) !== NOT || t.isRegExpLiteral(e)) return true;
  return t.isIdentifier(e) && !arrScope.getBinding(e.name) && (TABLE_GLOBALS.has(e.name) || GLOBAL_VALUES.has(e.name));
}

/** 成员表达式所处的位置是不是写入（赋值左侧、自增、delete、for-in/of 左侧、解构目标） */
function isWriteContext(m: NodePath): boolean {
  const p = m.parentPath;
  if (!p) return false;
  if (p.isAssignmentExpression() && p.node.left === m.node) return true;
  if (p.isUpdateExpression()) return true;
  if (p.isUnaryExpression({ operator: 'delete' })) return true;
  if ((p.isForInStatement() || p.isForOfStatement()) && p.node.left === m.node) return true;
  if (p.isArrayPattern() || p.isRestElement() || (p.isAssignmentPattern() && p.node.left === m.node)) return true;
  if (p.isObjectProperty() && p.parentPath?.isObjectPattern() && p.node.value === m.node) return true;
  return false;
}

/** 成员表达式被调用，被调函数的 this 是它的对象（调用、可选调用、标签模板；new 不是） */
function calledWithThis(m: NodePath): boolean {
  const p = m.parentPath;
  if (!p) return false;
  if ((p.isCallExpression() || p.isOptionalCallExpression()) && (p.node as t.CallExpression).callee === m.node) return true;
  return p.isTaggedTemplateExpression() && p.node.tag === m.node;
}

const literalIndex = (m: t.MemberExpression | t.OptionalMemberExpression): number | null =>
  m.computed && t.isNumericLiteral(m.property) ? m.property.value : null;

/** 赋值链 a = b = X 最外层的值没有被接着使用：表达式语句、逗号表达式里不是最后一项、for 的初始化或更新 */
function valueDiscarded(top: NodePath): boolean {
  const p = top.parentPath;
  if (!p) return false;
  if (p.isExpressionStatement()) return true;
  if (p.isSequenceExpression()) return typeof top.key === 'number' && top.key < p.node.expressions.length - 1;
  if (p.isForStatement()) return top.key === 'init' || top.key === 'update';
  return false;
}

const inProgramScope = (b: Binding): boolean => b.scope.path.isProgram();

/** 赋值链里的别名：没有初值的 var / let，只有这一处赋值，不是全局变量 */
function assignedAliasOk(b: Binding, assign: NodePath<t.AssignmentExpression>): boolean {
  if (b.kind !== 'var' && b.kind !== 'let') return false;
  if (!b.path.isVariableDeclarator() || b.path.node.init != null) return false;
  if (b.constantViolations.length !== 1 || b.constantViolations[0].node !== assign.node) return false;
  return !inProgramScope(b);
}

/** 块级函数声明（不直接写在函数体或脚本顶层的函数声明）的名字：宽松模式下块执行时会赋给所在函数的同名变量（Annex B） */
const annexCache = new WeakMap<t.Node, Set<string>>();
function blockFunctionNames(fn: t.Function): Set<string> {
  let names = annexCache.get(fn);
  if (names) return names;
  const out = new Set<string>();
  const walk = (n: t.Node, direct: boolean): void => {
    if (t.isFunctionDeclaration(n) && !direct && n.id) out.add(n.id.name);
    for (const key of (t.VISITOR_KEYS as Record<string, string[]>)[n.type] ?? []) {
      const v = (n as any)[key];
      // 函数体（块）里直接写的声明是普通的函数声明
      const childDirect = t.isFunction(n) && key === 'body';
      if (Array.isArray(v)) { for (const c of v) if (c && typeof c.type === 'string') walk(c, false); }
      else if (v && typeof v.type === 'string') {
        if (childDirect && t.isBlockStatement(v)) { for (const st of v.body) walk(st, true); }
        else walk(v, false);
      }
    }
  };
  walk(fn, false);
  annexCache.set(fn, out);
  return out;
}

interface Proof {
  arr: t.ArrayExpression;
  arrScope: Scope;
  reads: NodePath<t.MemberExpression>[];
  seen: Set<Binding>;
}

/** binding（参数或别名）的每一处引用都只读；读取 X[…] 收进 reads */
function usesReadOnly(b: Binding, pf: Proof, depth: number): boolean {
  for (const ref of b.referencePaths) {
    const par = ref.parentPath;
    if (!par) return false;
    if ((par.isMemberExpression() || par.isOptionalMemberExpression()) && par.node.object === ref.node) {
      if (isWriteContext(par)) return false;
      if (calledWithThis(par) && !inertCallee(pf.arr, literalIndex(par.node), pf.arrScope)) return false;
      if (par.isMemberExpression() && par.node.computed) pf.reads.push(par);
      continue;
    }
    if (par.isAssignmentExpression({ operator: '=' }) && par.node.right === ref.node && t.isIdentifier(par.node.left)) {
      const chain: NodePath<t.AssignmentExpression>[] = [par];
      let top: NodePath<t.AssignmentExpression> = par;
      for (;;) {
        const up = top.parentPath;
        if (!up?.isAssignmentExpression({ operator: '=' }) || up.node.right !== top.node || !t.isIdentifier(up.node.left)) break;
        top = up;
        chain.push(up);
      }
      if (!valueDiscarded(top)) return false;
      for (const a of chain) {
        const ab = a.scope.getBinding((a.node.left as t.Identifier).name);
        if (!ab || pf.seen.has(ab) || !assignedAliasOk(ab, a) || depth >= MAX_ALIAS_DEPTH) return false;
        pf.seen.add(ab);
        if (!usesReadOnly(ab, pf, depth + 1)) return false;
      }
      continue;
    }
    if (par.isVariableDeclarator() && par.node.init === ref.node && t.isIdentifier(par.node.id)) {
      const ab = par.scope.getBinding(par.node.id.name);
      if (!ab || pf.seen.has(ab) || ab.path.node !== par.node || ab.constantViolations.length > 0 || inProgramScope(ab) || depth >= MAX_ALIAS_DEPTH) return false;
      pf.seen.add(ab);
      if (!usesReadOnly(ab, pf, depth + 1)) return false;
      continue;
    }
    // 传出去、参与运算、typeof 等：可能在别处被改写，或者无法逐处证明
    return false;
  }
  return true;
}

/** 函数里有 with、直接 eval（含嵌套函数），或者函数自己用了 arguments */
function bodyProblem(fn: t.Function): boolean {
  let bad = false;
  const walk = (n: t.Node, own: boolean): void => {
    if (bad) return;
    if (t.isWithStatement(n)) { bad = true; return; }
    if (t.isCallExpression(n) && t.isIdentifier(n.callee, { name: 'eval' })) { bad = true; return; }
    if (own && t.isIdentifier(n, { name: 'arguments' })) { bad = true; return; }
    const ownNext = own && !(t.isFunction(n) && !t.isArrowFunctionExpression(n));
    // 不是引用的名字：非计算的属性名、对象键
    const skip = ((t.isMemberExpression(n) || t.isOptionalMemberExpression(n)) && !n.computed) ? 'property'
      : ((t.isObjectProperty(n) || t.isObjectMethod(n) || t.isClassMethod(n) || t.isClassProperty(n)) && !n.computed) ? 'key' : null;
    for (const key of (t.VISITOR_KEYS as Record<string, string[]>)[n.type] ?? []) {
      if (key === skip) continue;
      const v = (n as any)[key];
      if (Array.isArray(v)) { for (const c of v) if (c && typeof c.type === 'string') walk(c, ownNext); }
      else if (v && typeof v.type === 'string') walk(v, ownNext);
    }
  };
  walk(fn.body, !t.isArrowFunctionExpression(fn));
  for (const p of fn.params) walk(p, !t.isArrowFunctionExpression(fn));
  return bad;
}

/** 证明只读的一张表 */
export interface ArrayTable {
  /** 参数名 */
  name: string;
  /** 参数的标识符节点（同一份语法树里判断「是不是这张表」用它，不用 Binding 对象：遍历缓存清掉后 Binding 会重建） */
  param: t.Identifier;
  arr: t.ArrayExpression;
  arrScope: Scope;
  /** 对表（含别名）的全部计算成员读取 X[…]；能求出下标和那一项的，在 arrayTableReads 里 */
  reads: NodePath<t.MemberExpression>[];
}
type ProvenTable = ArrayTable;

function proveCall(call: NodePath<t.CallExpression>, tables: ProvenTable[]): void {
  const fn = call.get('callee') as unknown as NodePath<t.FunctionExpression | t.ArrowFunctionExpression>;
  const args = call.node.arguments;
  if (args.some((a) => t.isSpreadElement(a) || t.isArgumentPlaceholder(a))) return;
  const params = fn.node.params;
  if (!params.every((p) => t.isIdentifier(p))) return;
  const names = params.map((p) => (p as t.Identifier).name);
  if (new Set(names).size !== names.length) return;
  if (t.isFunctionExpression(fn.node) && fn.node.id) {
    const self = fn.scope.getBinding(fn.node.id.name);
    if (!self || self.referencePaths.length > 0 || self.constantViolations.length > 0) return;
  }
  if (bodyProblem(fn.node)) return;
  params.forEach((prm, i) => {
    const arr = args[i];
    if (!t.isArrayExpression(arr) || arr.elements.some((e) => t.isSpreadElement(e))) return;
    const b = fn.scope.getBinding((prm as t.Identifier).name);
    if (!b || b.kind !== 'param' || b.identifier !== prm || b.constantViolations.length > 0) return;
    const pf: Proof = { arr, arrScope: call.scope, reads: [], seen: new Set([b]) };
    if (!usesReadOnly(b, pf, 0)) return;
    const blockFns = blockFunctionNames(fn.node);
    if (blockFns.size > 0 && [...pf.seen].some((x) => blockFns.has(x.identifier.name))) return;
    tables.push({ name: (prm as t.Identifier).name, param: prm as t.Identifier, arr, arrScope: call.scope, reads: pf.reads });
  });
}

interface Built { reads: Map<t.Node, TableRead>; tables: ArrayTable[] }

const REFLECTIVE = new Set(['arguments', 'caller']);
/**
 * 脚本里可能有 f.arguments / g.caller 这样的读法（宽松模式下能从外面拿到正在执行的函数的实参对象，2026-12-06 7c 审查）。
 * 属性名可能经变量、表的读取（Dec[t[0]]，t[0] 是 "arguments"）、Reflect.get 传过去，看不出从哪来：
 * 脚本里出现 "arguments" / "caller" 这两个字符串（字符串、没有插值的模板；表里的项也是字符串）、.arguments / .caller、
 * { caller } 这样的键（解构会读它），或者 with 语句（with (f) { caller }）就算有。运行时才拼出来、解码出来的属性名看不出来
 */
function scanReflective(program: t.Node): boolean {
  return someNode(program, (n) => {
    let name: string | null | undefined = null;
    if (t.isStringLiteral(n)) name = n.value;
    else if (t.isTemplateLiteral(n) && n.expressions.length === 0 && n.quasis.length === 1) name = n.quasis[0].value.cooked;
    else if ((t.isMemberExpression(n) || t.isOptionalMemberExpression(n)) && !n.computed && t.isIdentifier(n.property)) name = n.property.name;
    else if (t.isObjectProperty(n) && !n.computed && t.isIdentifier(n.key)) name = n.key.name;
    else if (t.isWithStatement(n)) return true;
    return typeof name === 'string' && REFLECTIVE.has(name);
  });
}

const reflectiveCache = new WeakMap<t.Node, boolean>();
/** 结论只看原文里有没有这些写法：还原视图把表的读取换成读出的项，不会多出原来没有的字符串 */
export function reflectiveIn(program: t.Node): boolean {
  let hit = reflectiveCache.get(program);
  if (hit === undefined) { hit = scanReflective(program); reflectiveCache.set(program, hit); }
  return hit;
}

function build(program: NodePath<t.Program>): Built {
  const out = new Map<t.Node, TableRead>();
  // 能从外面拿到立即调用函数的实参（g.caller.arguments[0][0] = …）：哪张表都证明不了
  if (reflectiveIn(program.node)) return { reads: out, tables: [] };
  // 先不建路径扫一遍：没有「实参里有数组字面量的立即调用」就不用遍历（大多数脚本）
  const calls = new Set<t.Node>();
  walk(program.node, (n) => {
    if (t.isCallExpression(n) && (t.isFunctionExpression(n.callee) || t.isArrowFunctionExpression(n.callee)) && n.arguments.some((a) => t.isArrayExpression(a))) calls.add(n);
  });
  if (calls.size === 0) return { reads: out, tables: [] };
  const tables: ProvenTable[] = [];
  program.traverse({
    CallExpression(p: NodePath<t.CallExpression>) {
      if (calls.has(p.node)) proveCall(p, tables);
    },
    shouldSkip: skipDull(program.node, (n) => calls.has(n)),
  } as any);
  // 下标：整数字面量，或者本身是表里读出整数的一项（e[t[5]]）。后一种要等那一项先认出来，按轮重复
  const pending: { tb: ProvenTable; r: NodePath<t.MemberExpression> }[] = [];
  for (const tb of tables) for (const r of tb.reads) pending.push({ tb, r });
  for (let round = 0; round < 4 && pending.length > 0; round++) {
    let progress = false;
    for (let i = pending.length - 1; i >= 0; i--) {
      const { tb, r } = pending[i];
      const prop = r.node.property;
      let k: number | null | undefined;
      if (t.isNumericLiteral(prop)) k = prop.value;
      else if (t.isMemberExpression(prop) && prop.computed) {
        const inner = out.get(prop);
        k = inner ? (inner.element.kind === 'literal' && typeof inner.element.value === 'number' ? inner.element.value : null) : undefined;
      } else k = null;
      if (k === undefined) continue;
      pending.splice(i, 1);
      progress = true;
      if (k === null) continue;
      const element = elementAt(tb.arr, k, tb.arrScope);
      if (element) out.set(r.node, { path: r, element, table: tb.name, index: k, arrayStart: tb.arr.start ?? null });
    }
    if (!progress) break;
  }
  return { reads: out, tables };
}

const cache = new WeakMap<t.Node, Built>();

/**
 * 脚本里能证明只读的数组表的全部读取（X[k] 节点 → 读出的项）。同一份语法树缓存一次；
 * fresh：语法树改过（还原视图的静态变换），重新证明、不进缓存，结果里的路径可以拿来改写
 */
export function arrayTableReads(anyPath: NodePath, fresh = false): Map<t.Node, TableRead> {
  return built(anyPath, fresh).reads;
}

/** 脚本里可能有 f.arguments / g.caller 这样的读法（见 scanReflective） */
export function readsArgumentsReflectively(anyPath: NodePath): boolean {
  return reflectiveIn(anyPath.scope.getProgramParent().path.node);
}

/**
 * 数组里的这一项可能读出值（字面量，或没有被遮蔽时的内置名字）。不看作用域，给不建路径的快速扫描用：
 * 只由函数、对象组成的数组（webpack 的模块数组之类）怎么读都换不成值
 */
export function itemMayYield(e: t.Node | null): boolean {
  if (!e || t.isSpreadElement(e)) return false;
  if (literalOf(e) !== NOT) return true;
  return t.isIdentifier(e) && (GLOBAL_VALUES.has(e.name) || TABLE_GLOBALS.has(e.name));
}

/** 脚本里能证明只读的数组表（与 arrayTableReads 同一次证明、同一份缓存） */
export function arrayTables(anyPath: NodePath): ArrayTable[] {
  return built(anyPath, false).tables;
}

function built(anyPath: NodePath, fresh: boolean): Built {
  const program = anyPath.scope.getProgramParent().path as NodePath<t.Program>;
  if (!fresh) {
    const hit = cache.get(program.node);
    if (hit) return hit;
  }
  const b = build(program);
  if (!fresh) cache.set(program.node, b);
  return b;
}

/**
 * 表里第 k 项在别处按原样重写出来的代码（沙箱里声明这张表用）：字面量按原文；undefined / NaN / Infinity 和
 * available 认可的内置名字照写；空位写 void 0。别的（正则——带着 lastIndex 状态，页面里的那个可能已经被用过；函数、对象、局部变量……）返回 null
 */
export function tableElementText(tb: ArrayTable, k: number, source: string, available: (name: string) => boolean): string | null {
  const e = tb.arr.elements[k];
  if (e === null) return 'void 0';
  if (!e || t.isSpreadElement(e) || e.start == null || e.end == null) return null;
  if (literalOf(e) !== NOT) return source.slice(e.start, e.end);
  if (t.isIdentifier(e) && !tb.arrScope.getBinding(e.name) && (GLOBAL_VALUES.has(e.name) || (TABLE_GLOBALS.has(e.name) && available(e.name)))) return e.name;
  return null;
}

/** member 是能证明只读的数组表的一次读取时，读出的那一项 */
export function tableReadAt(member: NodePath): TableRead | null {
  if (!member.isMemberExpression() || !member.node.computed) return null;
  return arrayTableReads(member).get(member.node) ?? null;
}
