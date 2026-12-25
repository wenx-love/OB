/**
 * 只读对象映射（O 行）。
 *
 * OB 常把字符串和小包装函数集中放在一个对象里，再到处按属性名读取：
 *
 *   (function (p) {
 *     var R = _0x374d, O = { vcXIS: "0|2|4|3|5|1|6", ULCFg: function (a, b) { return a > b; }, iIBYf: function (a, b) { return a(b); } };
 *     … O.vcXIS.split("|") … O.ULCFg(O.iIBYf(parseInt, x), 0) …
 *   })();
 *
 * 能证明对象只读时：读字面量属性换成字面量（O.vcXIS → "0|2|4|3|5|1|6"），调用包装函数内联成表达式
 * （O.ULCFg(O.iIBYf(parseInt, x), 0) → parseInt(x) > 0）。证明不了就不动，并给出拒绝码。
 *
 * 「只读」的证明：
 *   1. 建立前没有代码能看到它：声明在函数体顶部（前面只有同样惰性的声明或函数声明），函数参数都是普通标识符；
 *      这些声明的初值里不调用、不读取本函数自己的绑定（参数除外；被调用的别名可以，前提是它的初值是外层的函数）。
 *      这时本次调用里还没有任何闭包被外部拿到，所以对象建好之前不会有代码读到它；
 *   2. 之后只读：每一处引用都是 O.k / O["k"] / O[动态键] 的读取或调用，没有写入、自增、delete、解构目标，
 *      也没有把 O 本身传出去、赋给别的变量；没有重新赋值；
 *      改写写在垃圾分支里的（进分支的条件，在表没被改过时算出来是不进）不算：见 Unwritten；
 *   3. 字面量干净：只有普通属性（标识符或字符串键，无计算键、getter/setter、方法、展开、__proto__、重复键）；
 *      属性里的函数不使用 this（O.f() 调用时 this 是 O，用了 this 就可能改写 O）；
 *   4. 不在脚本顶层（全局变量可被别的脚本改写），作用域里没有 with；直接 eval 只允许参数是字符串字面量、
 *      且那段代码对对象只读（jsjiami 的「eval 字符串」）。
 *
 * 包装函数内联的条件（逐个调用点判断，不满足就保留调用）：
 *   - 普通函数表达式（非 async、非生成器），参数都是互不相同的普通标识符，函数体只有一条 return 表达式；
 *   - 表达式里只有参数和字面量，运算只含一元（不含 delete）、二元、逻辑、条件、调用、new、成员读取；
 *     不含 this、arguments、函数、赋值；
 *   - 每个参数恰好出现一次，且按求值顺序依次出现（原调用先按顺序求值全部实参，内联后求值顺序不变）；
 *   - 调用点的实参个数与参数个数相同，没有展开实参，不是可选调用；
 *   - 处在 &&、||、??、?: 可能被跳过位置的参数，对应实参必须无副作用、不会抛错
 *     （字面量，或已声明的 var / 参数 / 函数声明），因为原调用总会先求值它；
 *   - 参数出现在被调用的位置而实参是成员表达式时，写成 (0, a.b)(…)，保持被调函数里的 this 不变；
 *     实参是 eval 时写成 (0, eval)(…)，保持原来的间接 eval（直接 eval 能读写本地变量）。
 *
 * 替换出来的字面量与表达式骨架不带位置（不会把右栏的行对到对象字面量所在处）；实参节点是原节点，保留位置。
 *
 * 2026-12-01 jianyu360：obfuscator.io 的 transformObjectKeys 不写对象字面量，而是先建空对象再逐个赋值、最后取别名：
 *
 *   const x = _, W = {};
 *   W["tQHiX"] = "decrypt", W["xzWSE"] = function (d, a) { return d !== a; }, …;
 *   const e = W;
 *   if (e.xzWSE(n.data.type, e.tQHiX)) …
 *
 * foldObjectAssembly 先把这种写法并回对象字面量，再走上面同一套只读证明。并入的条件（不满足就原样保留）：
 *   - W 的初值是空对象 {}，W 是所在声明语句的最后一个声明（后面没有别的初值会在中间执行）；
 *   - 紧接着的语句只由 W["k"] = 值 / W.k = 值 组成（可用逗号连写），键是字符串或标识符、互不重复、不是 __proto__；
 *   - 值没有副作用、不读任何绑定：字面量、只含字面量的运算、函数表达式（函数体里引用什么都行，调用时才执行）；
 *   - 这时提前到声明处求值，结果与逐个赋值完全相同。
 * 之后若 W 只在紧随其后的 const e = W 里用到一次，直接写成 const e = {…}（去掉中间变量 W），只读证明就落在 e 上。
 */
import * as t from '@babel/types';
import type { File } from '@babel/types';
import type { NodePath, Binding, Scope } from '@babel/traverse';
import { traverse, generate } from './_common.js';
import { parseCode } from '../parser.js';
import { freshScopes, traverseWhere, walk } from '../quick-walk.js';
import type { SourceRange } from './_common.js';

export type ObjectInlineKind = 'object-constant' | 'object-proxy-call' | 'object-assembly';

export interface ObjectInlineRecord {
  kind: ObjectInlineKind;
  /** 对象变量名与属性名 */
  object: string;
  key: string;
  /** 被替换的节点（O.k 或整个调用）在输入源码中的区间 */
  range: SourceRange;
  /** 被替换节点与替换结果的紧凑文本（截断） */
  original: string;
  replaced: string;
  /** 对象声明与该属性在输入源码中的区间（用于说明依据） */
  objectRange: SourceRange;
  propertyRange: SourceRange;
}

export type ObjectRejectCode =
  | 'namespace-alias'
  | 'global-binding'
  | 'eval-or-with'
  | 'reassigned'
  | 'not-function-top'
  | 'non-simple-params'
  | 'init-runs-local-code'
  | 'non-plain-literal'
  | 'duplicate-key'
  | 'function-uses-this'
  | 'escapes'
  | 'written';

export interface ObjectRejection {
  object: string;
  objectRange: SourceRange;
  line: number;
  column: number;
  code: ObjectRejectCode;
  message: string;
}

export interface ReadOnlyObjectResult {
  applied: ObjectInlineRecord[];
  rejected: ObjectRejection[];
  /** 证明为只读的对象 */
  proven: { object: string; objectRange: SourceRange; line: number; column: number; assumptions: string[] }[];
}

class Reject extends Error {
  constructor(public code: ObjectRejectCode, message: string) {
    super(message);
  }
}

const range = (n: t.Node | null | undefined): SourceRange => ({
  start: n && typeof n.start === 'number' ? n.start : null,
  end: n && typeof n.end === 'number' ? n.end : null,
});
const compact = (n: t.Node): string => generate(n as any, { compact: true }).code.slice(0, 200);

/** 去掉位置信息（生成的骨架不应把右栏的行对到对象字面量处） */
function stripLoc<T extends t.Node>(n: T): T {
  t.traverseFast(n, (x: any) => {
    x.start = undefined;
    x.end = undefined;
    x.loc = null;
    delete x.extra?.parenthesized;
  });
  return n;
}

const isLiteralValue = (v: t.Node): boolean =>
  t.isStringLiteral(v) || t.isNumericLiteral(v) || t.isBooleanLiteral(v) || t.isNullLiteral(v)
  || (t.isUnaryExpression(v, { operator: '-' }) && t.isNumericLiteral(v.argument));

/**
 * 作用域块里的 with / 直接 eval 会不会让对象 name 被改写（含嵌套函数：直接 eval 能读写外层变量）。
 * with 一律不行。直接 eval 的参数是单个字符串字面量时，要执行的代码在静态时已知（jsjiami 的「eval 字符串」），
 * 解析后检查：其中对 name 的自由引用都是只读的成员访问；没有声明同名的 var / 函数（会改写原绑定）；
 * 没有嵌套的 with / 直接 eval。参数不是字面量（代码未知）或解析失败时不行。返回不行的原因，可以时返回 null。
 */
const evalCache = new WeakMap<t.Node, Map<string, string | null>>();
function evalBlocksProof(block: t.Node, name: string, ownKeys: Set<string>): string | null {
  let byName = evalCache.get(block);
  if (!byName) { byName = new Map(); evalCache.set(block, byName); }
  const ck = name + '|' + [...ownKeys].join(',');
  if (byName.has(ck)) return byName.get(ck)!;
  let reason: string | null = null;
  t.traverseFast(block, (n) => {
    if (reason) return;
    if (t.isWithStatement(n)) { reason = '所在函数里有 with 语句'; return; }
    if (!t.isCallExpression(n) || !t.isIdentifier(n.callee, { name: 'eval' })) return;
    const arg = n.arguments[0];
    if (n.arguments.length !== 1 || !t.isStringLiteral(arg)) { reason = '所在函数里有参数不是字符串字面量的直接 eval，执行的代码未知'; return; }
    reason = evalCodeProblem(arg.value, name, ownKeys);
  });
  byName.set(ck, reason);
  return reason;
}

/** 直接 eval 字符串里的代码会不会改写 name；没问题时返回 null */
function evalCodeProblem(code: string, name: string, ownKeys: Set<string>): string | null {
  let ast: File;
  try {
    ast = parseCode(code);
  } catch {
    return '直接 eval 的字符串无法解析';
  }
  let problem: string | null = null;
  traverse(ast, {
    Program(p) {
      // eval 代码顶层（不进入函数）的 var 与函数声明会落到外层函数作用域
      for (const [bn, b] of Object.entries(p.scope.bindings)) {
        if (bn === name && (b.kind === 'var' || b.kind === 'hoisted')) problem = '直接 eval 的代码声明了 ' + name + '，会改写原绑定';
      }
    },
    WithStatement() { problem = problem ?? '直接 eval 的代码里有 with'; },
    FunctionDeclaration(p) {
      // 非严格模式下，eval 代码里块中的同名函数声明（Annex B）也会写到外层函数作用域；嵌套函数里的不算
      if (p.node.id && p.node.id.name === name && !p.getFunctionParent()) problem = problem ?? '直接 eval 的代码里（块中）声明了函数 ' + name + '，会改写原绑定';
    },
    CallExpression(p) {
      if (t.isIdentifier(p.node.callee, { name: 'eval' })) problem = problem ?? '直接 eval 的代码里还有直接 eval';
    },
    Identifier(p) {
      if (problem || p.node.name !== name || !p.isReferencedIdentifier()) return;
      if (p.scope.getBinding(name)) return; // eval 代码自己声明的同名局部变量，不是外层的对象
      const m = p.parentPath;
      if (!m || !(m.isMemberExpression() || m.isOptionalMemberExpression()) || (m.node as t.MemberExpression).object !== p.node || isWriteContext(m)) {
        problem = '直接 eval 的代码里 ' + name + ' 被写入或传出';
        return;
      }
      const k = constKeyOf(m);
      if (k !== null && MUTATOR_KEYS.has(k)) problem = '直接 eval 的代码里调用了会改写对象的内置方法 ' + k;
      else if (k !== null && !ownKeys.has(k) && isCalleeSlot(m)) problem = '直接 eval 的代码里以 ' + name + ' 为 this 调用继承的方法 ' + k;
    },
  });
  return problem;
}

/** 非箭头函数体里（不进入嵌套的非箭头函数）有没有 this */
function usesThis(fn: t.Function): boolean {
  let found = false;
  const visit = (n: t.Node): void => {
    if (found) return;
    if (t.isThisExpression(n)) { found = true; return; }
    // 直接 eval 的字符串里可能用 this（eval("this.k = …")）
    if (t.isCallExpression(n) && t.isIdentifier(n.callee, { name: 'eval' })) { found = true; return; }
    for (const k of t.VISITOR_KEYS[n.type] || []) {
      const v = (n as any)[k];
      for (const c of Array.isArray(v) ? v : v ? [v] : []) {
        if (!c || typeof c.type !== 'string') continue;
        if (t.isFunction(c) && !t.isArrowFunctionExpression(c)) continue;
        visit(c);
      }
    }
  };
  for (const p of fn.params) visit(p);
  visit(fn.body);
  return found;
}

// ── 包装函数 ──

interface ProxySpec {
  params: string[];
  expr: t.Expression;
  /** 处在可能被跳过位置的参数 */
  conditional: Set<string>;
  /** 直接作为 typeof 操作数的参数：实参若是未声明的标识符，原调用会抛 ReferenceError，内联成 typeof x 就不抛了 */
  typeofParams: Set<string>;
  /**
   * return 之前的无用别名声明（`var _0x4feab6 = _0x28b023;`，新版 jsjiami 给包装函数加的一行）读取的外层名字。
   * 内联会去掉这次读取，所以每个名字都必须解析到读取不会出错、也不会执行代码的绑定（见 aliasReadsSafe）
   */
  aliasReads: string[];
}

const proxyCache = new WeakMap<t.Node, ProxySpec | null>();

/** table：对象字面量的那条声明（包装函数的外层）。别名声明读取的名字在这里解析 */
function proxySpecOf(fn: t.Node, table: NodePath<t.VariableDeclarator>): ProxySpec | null {
  if (!proxyCache.has(fn)) proxyCache.set(fn, computeProxySpec(fn));
  const spec = proxyCache.get(fn)!;
  return spec && aliasReadsSafe(spec, table) ? spec : null;
}

/**
 * 别名声明的初值只是读一个名字。去掉这次读取不改变行为的条件：名字是本函数的参数，
 * 或在外层解析到 var / 函数声明 / 参数绑定（没有暂时性死区，读取不抛错；不是全局对象上的属性，不会触发 getter）。
 * let / const 只认和表在同一串语句里、写在它前面的（表建好的时候已经赋过值）；
 * class、未声明的全局名字、import 绑定一律不认。
 */
function aliasReadsSafe(spec: ProxySpec, table: NodePath<t.VariableDeclarator>): boolean {
  const list = table.parentPath?.container;
  const before = (d: NodePath): boolean => {
    const st = d.parentPath, own = table.parentPath;
    if (!d.isVariableDeclarator() || !st || !own || !Array.isArray(list) || st.container !== list) return false;
    return st.node === own.node ? (d.key as number) < (table.key as number) : (st.key as number) < (own.key as number);
  };
  return spec.aliasReads.every((name) => {
    if (spec.params.includes(name)) return true;
    const b = table.scope.getBinding(name);
    return !!b && (b.kind === 'var' || b.kind === 'hoisted' || b.kind === 'param' || ((b.kind === 'const' || b.kind === 'let') && before(b.path)));
  });
}

function computeProxySpec(fn: t.Node): ProxySpec | null {
  if (!t.isFunctionExpression(fn) || fn.async || fn.generator) return null;
  const params: string[] = [];
  for (const p of fn.params) {
    if (!t.isIdentifier(p) || params.includes(p.name) || p.name === 'arguments') return null;
    params.push(p.name);
  }
  if (fn.body.body.length === 0 || (fn.body.directives && fn.body.directives.length > 0)) return null;
  // return 之前只允许 `var X = Y` / `var X` 形式的别名声明（A 行复测：qccqcc 的 _0x45d93a 里 _0x259748 的包装函数都是这样）：
  // X 不是参数（否则会改写实参），初值只能是标识符。
  // X 是函数自己的局部变量；return 的表达式只能用参数（下面的 visit 拒绝其他名字），所以 X 没有被用到
  const aliasReads: string[] = [];
  for (const st of fn.body.body.slice(0, -1)) {
    if (!t.isVariableDeclaration(st) || !/^(?:var|let|const)$/.test(st.kind)) return null;
    for (const d of st.declarations) {
      if (!t.isIdentifier(d.id) || params.includes(d.id.name) || d.id.name === 'arguments') return null;
      if (d.init == null) continue;
      if (!t.isIdentifier(d.init)) return null;
      // 读同一函数里的另一个别名：它在本函数里是 var（已提升，读到 undefined 不抛错），不必到外层解析
      const from = d.init.name, local = fn.body.body.flatMap((x) => (t.isVariableDeclaration(x) ? x.declarations.map((y) => ({ kind: x.kind, y })) : [])).find((x) => t.isIdentifier(x.y.id) && x.y.id.name === from);
      // let / const 声明的别名读早了会抛错
      if (local && local.kind !== 'var') return null;
      if (!local) aliasReads.push(from);
    }
  }
  const ret = fn.body.body[fn.body.body.length - 1];
  if (!t.isReturnStatement(ret) || !ret.argument) return null;
  const expr = ret.argument;
  const order: string[] = [];
  const conditional = new Set<string>();
  const typeofParams = new Set<string>();
  let ok = true;
  // 原调用先按顺序求值全部实参，再执行函数体。内联后函数体里的操作与实参交错求值，
  // 所以在最后一个参数求值之前，不允许出现任何可能有副作用的操作（ToNumber / ToPrimitive 会调用 valueOf，
  // 成员读取可能触发 getter，调用与 new 会执行代码）。逻辑运算、条件、!、typeof、void、===、!== 没有副作用。
  const effect = (): void => { if (order.length < params.length) ok = false; };
  // 按求值顺序遍历（操作在操作数之后执行）；cond 表示所在位置可能被跳过
  const visit = (n: t.Node, cond: boolean): void => {
    if (!ok) return;
    if (t.isIdentifier(n)) {
      if (!params.includes(n.name)) { ok = false; return; } // 自由变量：换个位置可能解析到别的绑定
      order.push(n.name);
      if (cond) conditional.add(n.name);
      return;
    }
    if (t.isStringLiteral(n) || t.isNumericLiteral(n) || t.isBooleanLiteral(n) || t.isNullLiteral(n)) return;
    if (t.isUnaryExpression(n) && n.operator !== 'delete') {
      if (n.operator === 'typeof' && t.isIdentifier(n.argument)) typeofParams.add(n.argument.name);
      visit(n.argument, cond);
      if (n.operator === '+' || n.operator === '-' || n.operator === '~') effect();
      return;
    }
    if (t.isBinaryExpression(n)) {
      if (t.isPrivateName(n.left)) { ok = false; return; }
      visit(n.left, cond);
      visit(n.right, cond);
      if (n.operator !== '===' && n.operator !== '!==') effect();
      return;
    }
    if (t.isLogicalExpression(n)) { visit(n.left, cond); visit(n.right, true); return; }
    if (t.isConditionalExpression(n)) { visit(n.test, cond); visit(n.consequent, true); visit(n.alternate, true); return; }
    if (t.isCallExpression(n) || t.isNewExpression(n)) {
      if (t.isV8IntrinsicIdentifier(n.callee) || t.isSuper(n.callee)) { ok = false; return; }
      visit(n.callee, cond);
      for (const a of n.arguments) {
        if (!t.isExpression(a)) { ok = false; return; } // 展开实参等
        visit(a, cond);
      }
      effect();
      return;
    }
    if (t.isMemberExpression(n)) {
      visit(n.object, cond);
      if (n.computed) visit(n.property, cond);
      else if (!t.isIdentifier(n.property)) ok = false;
      effect();
      return;
    }
    ok = false; // this、arguments、函数、赋值、模板、可选链等一律不内联
  };
  visit(expr, false);
  if (!ok) return null;
  // 每个参数恰好一次，且按参数顺序依次求值
  if (order.length !== params.length || order.some((name, i) => name !== params[i])) return null;
  return { params, expr, conditional, typeofParams, aliasReads };
}

/**
 * 实参无副作用且不会抛错：字面量，已声明的 var / 参数 / 函数声明（读取不会触发 TDZ），
 * 以及对它们取 ! / typeof / void（+x、-x 会调用对象的 valueOf，不算）。
 */
function isSafeArg(arg: NodePath): boolean {
  const n = arg.node;
  if (t.isUnaryExpression(n) && (n.operator === '!' || n.operator === 'typeof' || n.operator === 'void')) return isSafeArg(arg.get('argument') as unknown as NodePath);
  if (t.isStringLiteral(n) || t.isNumericLiteral(n) || t.isBooleanLiteral(n) || t.isNullLiteral(n)) return true;
  if (t.isIdentifier(n)) {
    const b = arg.scope.getBinding(n.name);
    return !!b && (b.kind === 'var' || b.kind === 'param' || b.kind === 'hoisted');
  }
  return false;
}

/** 用实参替换表达式骨架里的参数（实参是原节点，保留位置；骨架不带位置） */
function instantiate(spec: ProxySpec, args: t.Expression[]): t.Expression {
  const byName = new Map(spec.params.map((p, i) => [p, args[i]]));
  const build = (n: t.Node, parent: t.Node | null, key: string | null): t.Node => {
    if (t.isIdentifier(n) && !(parent && t.isMemberExpression(parent) && key === 'property' && !parent.computed)) {
      const arg = byName.get(n.name)!;
      const inCalleeSlot = !!parent && (((t.isCallExpression(parent) || t.isNewExpression(parent)) && key === 'callee'));
      // 被调用位置：成员表达式要去掉 this 绑定；标识符 eval 在原包装函数里是间接 eval，直接写 eval(…) 会变成能读写本地作用域的直接 eval
      if (inCalleeSlot && (t.isMemberExpression(arg) || t.isOptionalMemberExpression(arg) || t.isIdentifier(arg, { name: 'eval' }))) {
        return t.sequenceExpression([t.numericLiteral(0), arg]);
      }
      return arg;
    }
    const copy: any = { ...n };
    for (const k of t.VISITOR_KEYS[n.type] || []) {
      const v = (n as any)[k];
      if (Array.isArray(v)) copy[k] = v.map((c) => (c && typeof c.type === 'string' ? build(c, n, k) : c));
      else if (v && typeof v.type === 'string') copy[k] = build(v, n, k);
    }
    copy.start = undefined;
    copy.end = undefined;
    copy.loc = null;
    copy.leadingComments = null;
    copy.trailingComments = null;
    copy.innerComments = null;
    if (copy.extra) copy.extra = { ...copy.extra, parenthesized: false };
    return copy;
  };
  return build(spec.expr, null, null) as t.Expression;
}

// ── 证明 ──

interface ObjectInfo {
  name: string;
  declPath: NodePath<t.VariableDeclarator>;
  binding: Binding;
  props: Map<string, { prop: t.ObjectProperty; value: t.Expression }>;
}

/** 静态属性名：O.k 或 O["k"] */
function staticKey(m: t.MemberExpression): string | null {
  if (!m.computed && t.isIdentifier(m.property)) return m.property.name;
  if (m.computed && t.isStringLiteral(m.property)) return m.property.value;
  return null;
}

/** 继承自 Object.prototype、调用时会改写 this 的内置方法（以 O 为 this 调用就会改写 O） */
const MUTATOR_KEYS = new Set(['__defineGetter__', '__defineSetter__', '__proto__']);

/** 证明依赖的前提（静态分析证明不了的部分） */
export const OBJECT_ASSUMPTIONS = [
  '动态键（例如没有运行时证据的解码调用算出的键）在运行时只落在对象自己的属性上，或落在不改写对象的内置方法上',
  '页面没有在 Object.prototype 上添加会改写 this 的方法或访问器',
];

/**
 * 用于拒绝检查的键名：标识符、字符串 / 数字字面量，以及能静态求出常量的计算键（"value" + "Of"、模板字符串等）。
 * 只用来判断「会不会以对象为 this 调用继承方法、会不会碰到会改写对象的内置方法」；替换仍只认字面量键（staticKey）。
 */
function constKeyOf(m: NodePath): string | null {
  const node = m.node as t.MemberExpression;
  if (!node.computed) return t.isIdentifier(node.property) ? node.property.name : null;
  if (t.isStringLiteral(node.property)) return node.property.value;
  if (t.isNumericLiteral(node.property)) return String(node.property.value);
  try {
    const r = (m.get('property') as unknown as NodePath).evaluate();
    if (r.confident && (typeof r.value === 'string' || typeof r.value === 'number')) return String(r.value);
  } catch { /* 求值失败按动态键处理 */ }
  return null;
}

/** 成员表达式处在被调用的位置（调用、可选调用、new、标签模板）：被调函数的 this 是对象本身 */
function isCalleeSlot(m: NodePath): boolean {
  const p = m.parentPath;
  if (!p) return false;
  if ((p.isCallExpression() || p.isOptionalCallExpression() || p.isNewExpression()) && (p.node as any).callee === m.node) return true;
  if (p.isTaggedTemplateExpression() && p.node.tag === m.node) return true;
  return false;
}

/** 成员表达式所处的位置是不是写入（赋值左侧、自增、delete、for-in/of 左侧、解构目标） */
export function isWriteContext(m: NodePath): boolean {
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

/**
 * 声明语句里会不会在对象建好之前运行能看到它的代码：
 * 不进入函数体；本函数自己的绑定只允许参数，以及被调用的「外层函数的别名」。
 * 2026-12-02（3conline：顺序字符串放在代理对象里，控制流平坦化没展开）：upTo 给出时只查到第 upTo 个声明项（对象自己的那一项）为止——
 * 同一条 var 语句里写在它后面的声明项在对象建好之后才执行，与之后的语句一样由「之后只读」检查；
 * tableOf：绑定是没被改过的对象表——读它的属性不执行代码（字面量里没有 getter）；
 * 也用来查对象声明之前的任意语句（不只是声明）：它们看不到本函数里的绑定，就读不到这个对象，也调不了会读它的本地函数
 */
function checkInert(stmt: NodePath<t.Statement>, fnScope: any, tableOf: (b: Binding) => unknown, upTo?: number): void {
  const roots: NodePath[] = upTo !== undefined && stmt.isVariableDeclaration() ? (stmt.get('declarations') as unknown as NodePath[]).slice(0, upTo + 1) : [stmt];
  for (const root of roots) root.traverse({
    Function(p) {
      // 函数表达式只能直接作为变量初值，或作为对象 / 数组字面量的元素（再直接作为变量初值）。
      // 放在别处（例如作为实参传给外部函数：[1].map(function () { … O.k … })）就可能在对象建好之前被调用
      let q: NodePath | null = p;
      while (q && q.parentPath && (q.parentPath.isObjectProperty() || q.parentPath.isObjectExpression() || q.parentPath.isArrayExpression())) q = q.parentPath;
      if (!q || !q.parentPath || !q.parentPath.isVariableDeclarator() || q.key !== 'init') {
        throw new Reject('init-runs-local-code', '声明里的函数表达式不是直接存进变量（可能在对象建好之前被外部代码调用）');
      }
      p.skip();
    },
    Class(p) { throw new Reject('init-runs-local-code', '声明里有类定义（静态字段 / 静态块会在声明时执行）'); void p; },
    CallExpression(p) {
      if (t.isFunction(p.node.callee)) throw new Reject('init-runs-local-code', '声明里立即调用了本函数里的函数');
      // 直接 eval 的代码能调用本函数里的函数（例如 eval("h()")，h 里读对象），在对象建好之前执行
      if (t.isIdentifier(p.node.callee, { name: 'eval' })) throw new Reject('init-runs-local-code', '对象建好之前，声明里有直接 eval，它的代码能调用本函数里的函数');
    },
    NewExpression(p) { if (t.isFunction(p.node.callee) || t.isClass(p.node.callee)) throw new Reject('init-runs-local-code', '声明里立即构造了本函数里的函数'); },
    TaggedTemplateExpression(p) { if (t.isFunction(p.node.tag)) throw new Reject('init-runs-local-code', '声明里立即调用了本函数里的函数'); },
    Identifier(p) {
      if (!p.isReferencedIdentifier()) return;
      const b = p.scope.getBinding(p.node.name);
      if (!b || b.scope !== fnScope) return; // 外层或全局：外层代码看不到本次调用里的绑定
      if (b.kind === 'param') return;
      const parent = p.parentPath;
      if (parent?.isMemberExpression() && parent.node.object === p.node && staticKey(parent.node) !== null && !isWriteContext(parent) && !isCalleeSlot(parent) && tableOf(b)) return;
      const isCallee = !!parent && (parent.isCallExpression() || parent.isNewExpression()) && (parent.node as any).callee === p.node;
      if (isCallee && b.path.isVariableDeclarator()) {
        const init = (b.path.node as t.VariableDeclarator).init;
        if (t.isIdentifier(init)) {
          const ob = b.path.scope.getBinding(init.name);
          if (!ob || ob.scope !== fnScope) return; // 外层函数的别名，例如 _0x28f994 = _0x374d
        }
      }
      throw new Reject('init-runs-local-code', '对象建好之前，声明里读取或调用了本函数里的 ' + p.node.name);
    },
  });
}

/**
 * 混淆器的垃圾分支（2026-12-24 mashangpa 第 7 题：整张表 Y 只因为 if (v.a !== v.a) { …; Y = null } 里的一句就一处都没还原）。
 * 改写写在分支里，而进这个分支的条件，在表没被改过的时候算出来是「不进」：第一次改写之前表一定没被改过，所以永远轮不到它。
 * 条件里用到的别的表（v、j）一起假设、一起证明：每一张的改写都在这样的分支里，才算数。
 */
type Primitive = string | number | boolean;

class Unwritten {
  /** 正在证明的（先假设没被改过）和这一次里已经证明的 */
  private state = new Map<Binding, ObjectInfo | null>();

  constructor(first: ObjectInfo) { this.state.set(first.binding, first); }

  /** 绑定是没被改过的对象表：返回它的属性 */
  table(b: Binding): ObjectInfo | null {
    const known = this.state.get(b);
    if (known !== undefined) return known;
    const declPath = b.path;
    if (!declPath.isVariableDeclarator() || !objectInit(declPath.node)) { this.state.set(b, null); return null; }
    const info: ObjectInfo = { name: b.identifier.name, declPath, binding: b, props: new Map() };
    this.state.set(b, info);
    try { prove(info, this); } catch (e) {
      if (!(e instanceof Reject)) throw e;
      // 这一张不成立：开始证明它以后证明出来的，都可能靠着它，不算
      let later = false;
      for (const [k, v] of [...this.state]) { if (later && v) this.state.delete(k); if (k === b) later = true; }
      this.state.set(b, null);
      return null;
    }
    return info;
  }

  /** 表没被改过时表达式的值；只算字面量、表里的字面量、比较和包装函数，算不出的 undefined */
  private value(n: t.Node | null | undefined, scope: Scope, args: Map<string, Primitive>, depth: number): Primitive | undefined {
    if (!n || depth > 12) return undefined;
    if (t.isStringLiteral(n) || t.isNumericLiteral(n) || t.isBooleanLiteral(n)) return n.value;
    if (t.isIdentifier(n)) return args.get(n.name);
    if (t.isUnaryExpression(n, { operator: '!' })) { const v = this.value(n.argument, scope, args, depth + 1); return v === undefined ? undefined : !v; }
    if (t.isBinaryExpression(n) && /^[!=]==?$/.test(n.operator)) {
      const a = this.value(n.left, scope, args, depth + 1), b = a === undefined ? undefined : this.value(n.right, scope, args, depth + 1);
      return a === undefined || b === undefined || typeof a !== typeof b ? undefined : (a === b) === (n.operator[0] === '=');
    }
    const call = t.isCallExpression(n), m = call ? n.callee : n;
    if (!t.isMemberExpression(m) || !t.isIdentifier(m.object) || args.has(m.object.name)) return undefined;
    const key = staticKey(m), b = scope.getBinding(m.object.name), info = key !== null && b ? this.table(b) : null, got = info?.props.get(key!)?.value;
    if (!info || !got) return undefined;
    const home = info.declPath.scope;
    if (!call) return this.value(got, home, new Map(), depth + 1);
    // 包装函数：（没用到的别名声明）+ 一条 return
    if (!t.isFunctionExpression(got) || got.async || got.generator || !got.params.every((p) => t.isIdentifier(p))) return undefined;
    const body = got.body.body, ret = body[body.length - 1], names = new Set(got.params.map((p) => (p as t.Identifier).name));
    if (!t.isReturnStatement(ret) || !body.slice(0, -1).every((st) => t.isVariableDeclaration(st) && st.declarations.every((d) => {
      if (!t.isIdentifier(d.id) || !(d.init == null || t.isIdentifier(d.init)) || names.has(d.id.name)) return false;
      names.add(d.id.name);
      return true;
    }))) return undefined;
    const inner = new Map<string, Primitive>();
    for (let i = 0; i < got.params.length; i++) {
      const v = this.value(n.arguments[i], scope, args, depth + 1);
      if (v === undefined) return undefined;
      inner.set((got.params[i] as t.Identifier).name, v);
    }
    // return 里读的表是外层的：被包装函数自己的名字盖住的不算
    let hidden = false;
    t.traverseFast(ret, (x) => { if (t.isMemberExpression(x) && t.isIdentifier(x.object) && names.has(x.object.name)) hidden = true; });
    return hidden ? undefined : this.value(ret.argument, home, inner, depth + 1);
  }

  /** 这个位置永远执行不到 */
  unreachable(at: NodePath): boolean {
    for (let p: NodePath | null = at; p?.parentPath; p = p.parentPath) {
      const up = p.parentPath.node;
      if ((t.isIfStatement(up) || t.isConditionalExpression(up)) && p.key !== 'test') {
        const v = this.value(up.test, p.parentPath.scope, new Map(), 0);
        if (v !== undefined && !!v === (p.key === 'alternate')) return true;
      } else if (t.isLogicalExpression(up) && p.key === 'right' && up.operator !== '??') {
        const v = this.value(up.left, p.parentPath.scope, new Map(), 0);
        if (v !== undefined && !!v === (up.operator === '||')) return true;
      }
    }
    return false;
  }
}

function prove(info: ObjectInfo, unwritten = new Unwritten(info)): void {
  const { binding, declPath, name } = info;
  if (t.isProgram(binding.scope.block)) throw new Reject('global-binding', name + ' 声明在脚本顶层，是全局变量，别的脚本可能改写');
  if (binding.path.node !== declPath.node || !['var', 'let', 'const'].includes(binding.kind)) throw new Reject('reassigned', name + ' 不是这条声明定义的变量');
  const stmt = declPath.parentPath as NodePath<t.VariableDeclaration>;
  const body = stmt.parentPath;
  const fn = body?.parentPath;
  if (!stmt.isVariableDeclaration() || !body?.isBlockStatement() || !fn?.isFunction() || stmt.listKey !== 'body' || typeof stmt.key !== 'number') {
    throw new Reject('not-function-top', name + ' 的声明不在函数体的语句列表里');
  }
  const ownKeys = new Set<string>();
  for (const p of (declPath.node.init as t.ObjectExpression).properties) {
    if (t.isObjectProperty(p) && !p.computed) { if (t.isIdentifier(p.key)) ownKeys.add(p.key.name); else if (t.isStringLiteral(p.key)) ownKeys.add(p.key.value); }
  }
  const evalProblem = evalBlocksProof(fn.node, name, ownKeys);
  if (evalProblem) throw new Reject('eval-or-with', evalProblem + '，绑定分析不可信');
  if (!fn.node.params.every((p) => t.isIdentifier(p))) throw new Reject('non-simple-params', '函数参数有默认值、解构或剩余参数');
  // 声明之前：函数声明，或看不到本函数里任何绑定的语句（2026-12-02：原来只允许惰性的声明；
  // 控制流平坦化展开后，对象声明前面常有 if (window.x) return; 这类只读全局的语句，它们碰不到这个对象）
  const tableOf = (b: Binding): unknown => unwritten.table(b);
  const siblings = (body.get('body') as unknown as NodePath<t.Statement>[]);
  for (let i = 0; i < stmt.key; i++) {
    const s = siblings[i];
    if (s.isFunctionDeclaration()) continue;
    if (s.isVariableDeclaration()) { checkInert(s, fn.scope, tableOf); continue; }
    try { checkInert(s, fn.scope, tableOf); } catch (e) {
      if (e instanceof Reject) throw new Reject('not-function-top', name + ' 的声明之前有会执行的语句（第 ' + (i + 1) + ' 条），它能碰到本函数里的东西：' + e.message.replace(/^对象建好之前，声明里/, ''));
      throw e;
    }
  }
  // 对象自己这条声明只查到它这一项为止（后面的声明项在对象建好之后才执行）
  checkInert(stmt, fn.scope, tableOf, (stmt.node.declarations as t.Node[]).indexOf(declPath.node));

  // 字面量本身
  const obj = declPath.node.init as t.ObjectExpression;
  for (const p of obj.properties) {
    if (!t.isObjectProperty(p) || p.computed) throw new Reject('non-plain-literal', '对象字面量里有计算键、方法、getter/setter 或展开');
    const key = t.isIdentifier(p.key) ? p.key.name : t.isStringLiteral(p.key) ? p.key.value : null;
    if (key === null) throw new Reject('non-plain-literal', '对象字面量里有数字等非字符串键');
    if (key === '__proto__') throw new Reject('non-plain-literal', '对象字面量设置了 __proto__');
    if (info.props.has(key)) throw new Reject('duplicate-key', '属性 ' + key + ' 出现了两次');
    if (!t.isExpression(p.value)) throw new Reject('non-plain-literal', '属性 ' + key + ' 的值不是表达式');
    if (t.isFunction(p.value) && !t.isArrowFunctionExpression(p.value) && usesThis(p.value)) {
      throw new Reject('function-uses-this', '属性 ' + key + ' 的函数用到了 this（或有直接 eval，字符串里可能用 this），调用时可能改写对象');
    }
    info.props.set(key, { prop: p, value: p.value });
  }

  // 之后只读。放在属性读完以后：判断分支走不走得到，要用到表里的值
  for (const v of binding.constantViolations) if (!unwritten.unreachable(v)) throw new Reject('reassigned', name + ' 在别处被重新赋值或重复声明');
  for (const r of binding.referencePaths) {
    const problem = useProblem(info, r);
    if (problem && !unwritten.unreachable(r)) throw problem;
  }
}

/** 这一处引用会不会改写对象、把它传出去 */
function useProblem(info: ObjectInfo, r: NodePath): Reject | null {
  const { name } = info;
  const m = r.parentPath;
  if (!m || !(m.isMemberExpression() || m.isOptionalMemberExpression()) || (m.node as t.MemberExpression).object !== r.node) {
    return new Reject('escapes', name + ' 本身被传出、赋值或参与运算（第 ' + (r.node.loc?.start.line ?? '?') + ' 行），可能在别处被改写');
  }
  if (isWriteContext(m)) return new Reject('written', name + ' 的属性被写入、自增或删除（第 ' + (r.node.loc?.start.line ?? '?') + ' 行）');
  const k = constKeyOf(m);
  if (k !== null && MUTATOR_KEYS.has(k) && !info.props.has(k)) {
    return new Reject('written', name + '.' + k + ' 是会改写对象的内置方法（第 ' + (r.node.loc?.start.line ?? '?') + ' 行）');
  }
  if (k !== null && !info.props.has(k) && isCalleeSlot(m)) {
    return new Reject('escapes', '以 ' + name + ' 为 this 调用继承的方法 ' + k + '（例如 valueOf 会返回对象本身，第 ' + (r.node.loc?.start.line ?? '?') + ' 行），对象可能被泄漏后改写');
  }
  return null;
}

/** 顺序表有时跨了几层对象。沿用与内联相同的只读证明，属性值仍须在声明处的作用域中解析。 */
export function readOnlyProperties(binding: Binding): ReadonlyMap<string, { value: t.Expression }> | null {
  const declPath = binding.path;
  if (!declPath.isVariableDeclarator() || !objectInit(declPath.node)) return null;
  const info: ObjectInfo = { name: binding.identifier.name, declPath, binding, props: new Map() };
  try { prove(info); } catch (e) { if (e instanceof Reject) return null; throw e; }
  return info.props;
}

/**
 * 证明只读的对象上，把字面量属性读取换成字面量，把包装函数调用内联（原地修改 AST）。
 * 每次调用都会重新建立作用域信息（此前的变换可能已经改动了 AST）。
 */
/** 作对象键时写成标识符没问题，但为了读起来不歧义仍加引号的词 */
const RESERVED_KEY_WORDS = new Set(['__proto__', 'constructor']);

/** 值是否可以提前到对象声明处求值：没有副作用、不读任何绑定（函数表达式只创建、不执行） */
function inertValue(n: t.Node): boolean {
  if (t.isStringLiteral(n) || t.isNumericLiteral(n) || t.isBooleanLiteral(n) || t.isNullLiteral(n) || t.isBigIntLiteral(n)) return true;
  if (t.isTemplateLiteral(n)) return n.expressions.length === 0;
  if (t.isFunctionExpression(n) || t.isArrowFunctionExpression(n)) return true;
  if (t.isUnaryExpression(n)) return n.operator !== 'delete' && n.operator !== 'typeof' && inertValue(n.argument);
  if (t.isBinaryExpression(n)) return !t.isPrivateName(n.left) && n.operator !== 'in' && n.operator !== 'instanceof' && inertValue(n.left) && inertValue(n.right);
  if (t.isLogicalExpression(n)) return inertValue(n.left) && inertValue(n.right);
  return false;
}

/** 读另一张写成字面量的表（p.a = Y.b）：紧接在 p = {} 后面，并进去求值的先后不变；字面量里没有 getter，读它不执行代码 */
function readsTable(n: t.Node, own: string, scope: Scope): boolean {
  if (!t.isMemberExpression(n) || !t.isIdentifier(n.object) || n.object.name === own) return false;
  const key = staticKey(n), d = scope.getBinding(n.object.name)?.path.node;
  return key !== null && !!d && objectInit(d) && ((d as t.VariableDeclarator).init as t.ObjectExpression).properties.every((p) => t.isObjectProperty(p) && !p.computed);
}

/** var X = {…} */
const objectInit = (n: any): boolean => n.type === 'VariableDeclarator' && t.isIdentifier(n.id) && t.isObjectExpression(n.init);

/** W["k"] = v / W.k = v 的键（W 必须是 name 这个标识符），不是这种写法返回 null */
function assemblyKey(a: t.Node, name: string): string | null {
  if (!t.isAssignmentExpression(a, { operator: '=' }) || !t.isMemberExpression(a.left) || !t.isIdentifier(a.left.object, { name })) return null;
  const m = a.left;
  const k = m.computed ? (t.isStringLiteral(m.property) ? m.property.value : null) : (t.isIdentifier(m.property) ? m.property.name : null);
  return k === null || k === '__proto__' ? null : k;
}

/**
 * 把「空对象 + 紧接着逐个赋值（+ 紧接着取别名）」并回对象字面量（原地修改 AST），返回并入的记录。条件见文件头注释。
 */
export function foldObjectAssembly(ast: File): ObjectInlineRecord[] {
  // 先只收集（遍历过程中改语句列表会让 Babel 跳过或重复访问节点），遍历结束后再逐个改写
  interface Plan { name: string; decl: t.VariableDeclaration; dp: t.VariableDeclarator; block: t.BlockStatement; assembled: t.Statement[]; props: t.ObjectProperty[]; keys: string[]; alias: t.VariableDeclarator | null }
  const plans: Plan[] = [];
  // 后面紧接着往它里面赋值的空对象
  const empties = new Set<t.Node>();
  walk(ast, (n) => {
    if (n.type !== 'BlockStatement') return;
    const l = (n as t.BlockStatement).body;
    for (let i = 0; i + 1 < l.length; i++) {
      const d = l[i], next = l[i + 1];
      if (!t.isVariableDeclaration(d) || !t.isExpressionStatement(next)) continue;
      const x = d.declarations[d.declarations.length - 1], to = t.isSequenceExpression(next.expression) ? next.expression.expressions : [next.expression];
      if (objectInit(x) && (x.init as t.ObjectExpression).properties.length === 0 && to.every((a) => assemblyKey(a, (x.id as t.Identifier).name) !== null)) empties.add(x);
    }
  });
  traverseWhere(ast, (n) => empties.has(n), {
    VariableDeclarator(dp: NodePath<t.VariableDeclarator>) {
      const id = dp.node.id;
      const init = dp.node.init;
      if (!t.isIdentifier(id) || !t.isObjectExpression(init) || init.properties.length > 0) return;
      const decl = dp.parentPath;
      if (!decl?.isVariableDeclaration() || decl.node.declarations[decl.node.declarations.length - 1] !== dp.node) return;
      const block = decl.parentPath;
      if (!block?.isBlockStatement() || !block.parentPath?.isFunction() || typeof decl.key !== 'number') return;
      const name = id.name;
      const binding = dp.scope.getBinding(name);
      if (!binding || binding.path.node !== dp.node || binding.constantViolations.length > 0) return;
      const stmts = block.node.body;
      const props: t.ObjectProperty[] = [];
      const keys: string[] = [];
      let i = decl.key + 1;
      for (; i < stmts.length; i++) {
        const st = stmts[i];
        if (!t.isExpressionStatement(st)) break;
        const parts = t.isSequenceExpression(st.expression) ? st.expression.expressions : [st.expression];
        const ks = parts.map((a) => assemblyKey(a, name));
        if (ks.some((k) => k === null)) break;
        for (let j = 0; j < parts.length; j++) {
          const k = ks[j] as string;
          const v = (parts[j] as t.AssignmentExpression).right;
          if (keys.includes(k) || !(inertValue(v) || readsTable(v, name, dp.scope))) return; // 重复的键或可能有副作用的值：整段不并
          keys.push(k);
          props.push(t.objectProperty(/^[A-Za-z_$][\w$]*$/.test(k) && !RESERVED_KEY_WORDS.has(k) ? t.identifier(k) : t.stringLiteral(k), v));
        }
      }
      if (props.length === 0) return;
      const assembled = stmts.slice(decl.key + 1, i);
      const inside = (n: t.Node) => assembled.some((x) => n.start != null && x.start != null && x.end != null && n.start >= x.start && n.end! <= x.end);
      // 赋值目标 W[…] 之外，组装语句里还引用 W（例如某个值是读 W 的函数）：保留 W 这个名字，不做别名改写
      const valueRefs = binding.referencePaths.filter((r) => inside(r.node) && !(r.parentPath?.isMemberExpression() && r.parentPath.parentPath?.isAssignmentExpression() && r.parentPath.parentPath.node.left === r.parentPath.node));
      const outsideRefs = binding.referencePaths.filter((r) => !inside(r.node));
      let alias: t.VariableDeclarator | null = null;
      const next = stmts[i];
      if (valueRefs.length === 0 && outsideRefs.length === 1 && t.isVariableDeclaration(next) && next.declarations.length === 1) {
        const ad = next.declarations[0];
        if (t.isIdentifier(ad.id) && t.isIdentifier(ad.init, { name }) && outsideRefs[0].node === ad.init) alias = ad;
      }
      plans.push({ name, decl: decl.node, dp: dp.node, block: block.node, assembled, props, keys, alias });
    },
  });
  const out: ObjectInlineRecord[] = [];
  for (const p of plans) {
    const body = p.block.body;
    const di = body.indexOf(p.decl);
    if (di < 0 || p.assembled.some((x, k) => body[di + 1 + k] !== x)) continue;
    const init = p.dp.init as t.ObjectExpression;
    init.properties.push(...p.props);
    const first = p.assembled[0];
    const last = p.assembled[p.assembled.length - 1];
    let objectName = p.name;
    if (p.alias && body[di + 1 + p.assembled.length] && (body[di + 1 + p.assembled.length] as t.VariableDeclaration).declarations?.[0] === p.alias) {
      p.alias.init = init;
      p.decl.declarations.pop();
      objectName = (p.alias.id as t.Identifier).name;
    }
    body.splice(di + 1, p.assembled.length);
    if (p.decl.declarations.length === 0) body.splice(di, 1);
    out.push({
      kind: 'object-assembly', object: objectName, key: p.keys.slice(0, 6).join(',') + (p.keys.length > 6 ? ',…' : ''),
      range: { start: first.start ?? null, end: last.end ?? null },
      original: compact(first).slice(0, 120),
      replaced: '并入对象字面量 ' + objectName + ' = {…}（' + p.keys.length + ' 个属性' + (objectName !== p.name ? '，去掉中间变量 ' + p.name : '') + '）',
      objectRange: range(init), propertyRange: range(init),
    });
  }
  if (out.length) (traverse as any).cache?.clear?.();
  return out;
}

export function inlineReadOnlyObjects(ast: File): ReadOnlyObjectResult {
  freshScopes(ast);
  const applied: ObjectInlineRecord[] = [...foldObjectAssembly(ast)];
  if (applied.length) (traverse as any).cache?.clear?.();
  const rejected: ObjectRejection[] = [];
  const proven: ReadOnlyObjectResult['proven'] = [];
  const candidates: NodePath<t.VariableDeclarator>[] = [];
  // 哪些名字的哪些属性被读到（不看作用域）：一个属性都没人读的对象没有可换的，不为它建作用域
  const used = new Set<string>();
  walk(ast, (n) => { if (n.type === 'MemberExpression' && t.isIdentifier(n.object)) { const k = staticKey(n); if (k !== null) used.add(n.object.name + '.' + k); } });
  const inUse = (n: any): boolean => objectInit(n) && n.init.properties.some((p: t.Node) => t.isObjectProperty(p) && !p.computed && (t.isIdentifier(p.key) ? used.has(n.id.name + '.' + p.key.name) : t.isStringLiteral(p.key) && used.has(n.id.name + '.' + p.key.value)));
  traverseWhere(ast, inUse, {
    VariableDeclarator(p: NodePath<t.VariableDeclarator>) {
      if (inUse(p.node)) candidates.push(p);
    },
  });

  for (const declPath of candidates) {
    const name = (declPath.node.id as t.Identifier).name;
    const binding = declPath.scope.getBinding(name);
    if (!binding) continue;
    const info: ObjectInfo = { name, declPath, binding, props: new Map() };
    // 先看有没有可做的替换：没有就不报告（避免对普通对象产生噪声）
    const plainKeys = new Map<string, t.Node>();
    for (const p of (declPath.node.init as t.ObjectExpression).properties) {
      if (t.isObjectProperty(p) && !p.computed && (t.isIdentifier(p.key) || t.isStringLiteral(p.key))) {
        plainKeys.set(t.isIdentifier(p.key) ? p.key.name : p.key.value, p.value);
      }
    }
    const work = binding.referencePaths.filter((r) => {
      const m = r.parentPath;
      if (!m?.isMemberExpression() || m.node.object !== r.node) return false;
      const key = staticKey(m.node);
      const v = key === null ? undefined : plainKeys.get(key);
      if (!v) return false;
      const callee = m.parentPath?.isCallExpression() && m.parentPath.node.callee === m.node;
      return callee ? proxySpecOf(v, declPath) !== null : isLiteralValue(v) && !isWriteContext(m);
    });
    if (work.length === 0) continue;

    const objectRange = range(declPath.node);
    const loc = { line: declPath.node.loc?.start.line ?? 0, column: declPath.node.loc?.start.column ?? -1 };
    try {
      prove(info);
    } catch (e) {
      if (!(e instanceof Reject)) throw e;
      rejected.push({ object: name, objectRange, ...loc, code: e.code, message: e.message });
      continue;
    }
    proven.push({ object: name, objectRange, ...loc, assumptions: OBJECT_ASSUMPTIONS });

    // 按「被替换节点」的深度，深的先做：实参里的读取、内层调用先替换，外层调用再把替换结果当实参搬走。
    // （若外层先做，实参节点已被搬进新表达式，再按旧路径替换会落到脱离语法树的旧位置上）
    const depth = (p: NodePath) => { let d = 0; for (let q: NodePath | null = p; q; q = q.parentPath) d++; return d; };
    const target = (r: NodePath): NodePath => {
      const m = r.parentPath!;
      const c = m.parentPath;
      return c?.isCallExpression() && c.node.callee === m.node ? c : m;
    };
    const refs = work.map((r) => ({ r, d: depth(target(r)) })).sort((a, b) => b.d - a.d).map((x) => x.r);
    /** 路径的节点仍挂在语法树上 */
    const attached = (p: NodePath): boolean => {
      const c: any = p.container;
      return !!c && (Array.isArray(c) ? c[p.key as number] === p.node : c[p.key as string] === p.node);
    };
    for (const r of refs) {
      const m = r.parentPath as NodePath<t.MemberExpression>;
      if (!m.node || m.node.object !== r.node || !attached(m)) continue;
      const key = staticKey(m.node)!;
      const entry = info.props.get(key)!;
      const call = m.parentPath;
      if (call?.isCallExpression() && call.node.callee === m.node) {
        const spec = proxySpecOf(entry.value, declPath);
        if (!spec || call.node.optional || !attached(call)) continue;
        const args = call.node.arguments;
        if (args.length !== spec.params.length || !args.every((a) => t.isExpression(a))) continue;
        const argPaths = call.get('arguments') as unknown as NodePath[];
        if (spec.params.some((p, i) => spec.conditional.has(p) && !isSafeArg(argPaths[i]))) continue;
        // typeof 参数：实参是未声明的标识符时，原调用会抛 ReferenceError，typeof x 不会
        if (spec.params.some((p, i) => spec.typeofParams.has(p) && t.isIdentifier(args[i]) && !argPaths[i].scope.getBinding((args[i] as t.Identifier).name))) continue;
        const before = { range: range(call.node), original: compact(call.node) };
        const next = instantiate(spec, args as t.Expression[]);
        call.replaceWith(next);
        applied.push({ kind: 'object-proxy-call', object: name, key, range: before.range, original: before.original, replaced: compact(next), objectRange, propertyRange: range(entry.prop) });
      } else if (isLiteralValue(entry.value)) {
        const before = { range: range(m.node), original: compact(m.node) };
        const next = stripLoc(t.cloneNode(entry.value, true));
        m.replaceWith(next);
        applied.push({ kind: 'object-constant', object: name, key, range: before.range, original: before.original, replaced: compact(next), objectRange, propertyRange: range(entry.prop) });
      }
    }
  }
  return { applied, rejected, proven };
}
