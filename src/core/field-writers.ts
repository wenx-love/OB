/**
 * 2026-12-02 路线第 2 项（docs/ROADMAP.md）：字段溯源——请求里的一个字段（sign）是哪里写的，发请求前最后一次写的是哪一处。
 *
 * Skill：references/multi-writer-field-playbook.md——字段名不等于一个算法；每一类写入都要对到发请求时的调用栈，
 * 发出请求的调用栈与实际发出的值比只在源码里找到的候选更可信；同一字段出现两种长度时，说明可能有不止一条写入路径。
 *
 * 这里只做静态的部分：在（还原后的）代码里找所有写这个字段的位置，再按请求发出时的调用栈排出先后：
 *   - 写入所在的函数就在调用栈上、写在调用位置之前：这次一定执行过，离发请求越近（帧号越小、同一帧里越靠后）越晚；
 *   - 所在函数不在调用栈上，但调用栈上的函数在发请求之前调用过它（直接调用，或隔几层）：发请求时它已经执行完返回了。
 *     每一层调用的名字都对到了声明（同一脚本里的声明、webpack 的模块号 + 导出名、import / export、this.方法……），
 *     而且都不在没走到的分支里，就是确定的；有一层只按名字对上的是静态推断；
 *   - 它写进去的对象被调用栈上的函数在发请求之前用到了（页面加载时算好存着的、几个函数共用的）；
 *   - 所在函数是传给别的函数的回调（请求拦截器、beforeSend 等）：发请求前执行完就返回了，调用栈上看不到，按回调列出；
 *   - 都不是：这次的调用栈上看不到它（可能是之前调用过、已经返回的函数，也可能是别的请求用的）。
 * 不认某个网站、某种打包方式；规则见 relateAcrossScripts 上面的说明。
 * 找请求头时只留明确写进请求头的位置（有的话），同名的普通属性不算。
 */
import * as t from '@babel/types';
import type { NodePath, Binding } from '@babel/traverse';
import type { File } from '@babel/types';
import { traverse } from './transforms/_common.js';
import { traverseWhere, walk } from './quick-walk.js';

export type WriterKind = 'object-key' | 'assign' | 'append' | 'header' | 'query-string' | 'cookie';

export interface FieldWriter {
  kind: WriterKind;
  /** 写入在代码里的范围 */
  start: number;
  end: number;
  /** 行号（从 1 开始） */
  line: number;
  /** 这一行代码（去掉首尾空白，最多 160 个字） */
  text: string;
  /** 所在的最内层函数；在顶层时 null */
  fn: { start: number; end: number; name: string } | null;
  /**
   * 从所在函数到这一处之间的条件分支（if / else、三元、&& ||、switch 的 case、循环体、catch）的范围：
   * 发请求的位置也在这些范围里，说明这些分支这次走过，写入一定执行过；否则这次走没走要断点确认
   */
  conds: { start: number; end: number }[];
  /**
   * 只在找请求头时给出：这一处明确是写进请求头（x.headers[…]、headers: { … }、setRequestHeader、headers.set(…)）。
   * 2026-12-04 用户（mashangpa 请求头 m）：只按名字找，把哈希库里的 this.m = 32768 也列了出来
   */
  toHeader?: boolean;
  /** 请求头从全局属性取值时，同脚本里为它赋值的右侧表达式。只给静态位置，不是本次执行的证明。 */
  valueSources?: { start: number; end: number; line: number; column: number; text: string }[];
  /**
   * 字段名在这一处写的是一个变量（var R = "X-Sign"; r.headers[R] = …）：变量名、声明时给的字面量、声明的位置。
   * 这个变量只在声明时给了一个字符串字面量、之后没再赋值，所以按那个字面量认（见 constString）
   */
  keyVar?: { name: string; value: string; start: number; end: number };
  /**
   * 2026-12-18 用户（match/1 的 m：「m 拼接位置」「写入请求位置」）：写进去的值是什么样的。read：读一个现成的值（m: window.match1、obj.m = h）；
   * join：在这里拼起来（obj.m = val2 + "丨" + val / 1000、`${a}|${b}`、[a, b].join(…)）。别的（函数调用、字面量……）不给
   */
  value?: 'read' | 'join';
  /**
   * 2026-12-26（mashangpa 第 10 题的 t）：写进去的值是哪个式子算出来的。写的是变量时（_pa = OOOO(url); url = url + "&t=" + _pa），是同一个函数里唯一一次给它赋值的那一处
   * （整个赋值：代理函数内联以后，记录到的位置会对到变量名和等号中间），name 是变量名。记录到的加密调用经过这里，写进去的就是它算出的值。
   * 写的是变量的一个属性（网易云：var r = window.asrsea(…); { params: r.encText }）、解构出来的，也找到给它赋值的那一处
   */
  valueAt?: { start: number; end: number; name?: string };
  /** 2026-12-26（网易云的 params）：写在对象字面量里的（{ params: …, encSecKey: … }）：这个对象有哪些字段（按写的先后）。有展开、有算出来的名字的不给 */
  siblings?: string[];
  /** 名字是几段拼起来的，其中拼接用的代理函数（O[f(222)](a, b)）还没解码：按写法认的，解码以后才确定 */
  undecoded?: true;
}

function writtenValue(node: t.Node): t.Node | undefined {
  if (t.isObjectProperty(node)) return node.value;
  if (t.isAssignmentExpression(node)) return node.right;
  if (t.isCallExpression(node)) return node.arguments[1];
}

/** 写进去的值：读现成的值、还是在这里拼起来的（见 FieldWriter.value） */
function valueKind(v: t.Node | null | undefined): 'read' | 'join' | undefined {
  while (v && (t.isParenthesizedExpression(v) || t.isTSAsExpression(v))) v = v.expression;
  if (!v) return undefined;
  if (t.isIdentifier(v) || ((t.isMemberExpression(v) || t.isOptionalMemberExpression(v)) && !t.isCallExpression(v.object))) return 'read';
  if ((t.isBinaryExpression(v) && v.operator === '+') || (t.isTemplateLiteral(v) && v.expressions.length > 0)) return 'join';
  if (t.isCallExpression(v) && t.isMemberExpression(v.callee) && !v.callee.computed && t.isIdentifier(v.callee.property) && (v.callee.property.name === 'join' || v.callee.property.name === 'concat')) return 'join';
  return undefined;
}

/** 一段成员链 / 名字里出现的标识符和静态键（a.headers["m"] → a headers m），用来看它是不是请求头。at：按它的作用域认写成常量变量的键 */
function namesIn(n: t.Node | null | undefined, at?: NodePath): string[] {
  const out: string[] = [];
  for (let x: any = n; x; ) {
    if (t.isIdentifier(x)) { out.push(x.name); break; }
    if (t.isMemberExpression(x) || t.isOptionalMemberExpression(x)) {
      const k = keyOf(x.property, x.computed) ?? (at && x.computed ? constString(at, x.property)?.value ?? null : null);
      if (k) out.push(k);
      x = x.object;
      continue;
    }
    if (t.isCallExpression(x) && t.isMemberExpression(x.callee)) { x = x.callee; continue; } // a.getHeaders().m
    break;
  }
  return out;
}
const HEADERISH = /header/i;
const isHeaderish = (n: t.Node | null | undefined, at?: NodePath): boolean => namesIn(n, at).some((s) => HEADERISH.test(s));

// 同一脚本的词法变量用声明节点区分；只有未绑定的名字和经典脚本的顶层 var 才与全局属性互通。
// top / parent / frames 可能是别的窗口，不能和本窗口合并。
const HEADER_GLOBALS = new Set(['window', 'globalThis', 'self']);
type HeaderRef = t.Identifier | string;
type HeaderDefinition = { left: t.Node; right: t.Expression; fn: t.Node | null };
interface HeaderIndex {
  uses: Map<HeaderRef, { node: t.Node; fn: t.Node | null }[]>;
  definitions: Map<string, HeaderDefinition[]>;
}
const headerIndexes = new WeakMap<File, HeaderIndex>();

function headerRef(at: NodePath, obj: t.Node | null | undefined): HeaderRef | null {
  if (at.findParent((p) => p.isWithStatement())) return null;
  if (t.isIdentifier(obj)) {
    const b = at.scope.getBinding(obj.name);
    if (!b || (b.kind === 'var' && b.scope.path.isProgram() && b.scope.path.node.sourceType === 'script')) return obj.name;
    return b.identifier;
  }
  if (!(t.isMemberExpression(obj) || t.isOptionalMemberExpression(obj)) || !t.isIdentifier(obj.object) ||
      !HEADER_GLOBALS.has(obj.object.name) || at.scope.getBinding(obj.object.name)) return null;
  return keyOf(obj.property, obj.computed) ?? constString(at, obj.property)?.value ?? null;
}

/** 按 AST 建一次索引。每个字段只查表，不给每个同名键各扫一遍脚本，也不把 Babel 路径送到面板。 */
function headerIndex(ast: File): HeaderIndex {
  const cached = headerIndexes.get(ast);
  if (cached) return cached;
  const uses: HeaderIndex['uses'] = new Map();
  const definitions = new Map<string, HeaderDefinition[]>();
  const use = (p: NodePath, value: t.Node) => {
    const ref = headerRef(p, value);
    if (ref === null) return;
    const list = uses.get(ref) ?? [];
    list.push({ node: value, fn: p.getFunctionParent()?.node ?? null });
    uses.set(ref, list);
  };
  const define = (p: NodePath, left: t.Node, right: t.Expression) => {
    const ref = headerRef(p, left);
    if (typeof ref !== 'string') return;
    const list = definitions.get(ref) ?? [];
    list.push({ left, right, fn: p.getFunctionParent()?.node ?? null });
    definitions.set(ref, list);
  };
  const possible = (n: t.Node) => t.isIdentifier(n) || ((t.isMemberExpression(n) || t.isOptionalMemberExpression(n)) &&
    t.isIdentifier(n.object) && HEADER_GLOBALS.has(n.object.name));
  const wanted = (n: t.Node): boolean => {
    if (t.isObjectProperty(n)) return possible(n.value) && (n.computed || HEADERISH.test(keyOf(n.key, false) ?? ''));
    if (t.isAssignmentExpression(n)) return n.operator === '=' && (possible(n.left) || possible(n.right));
    if (t.isVariableDeclaration(n)) return n.kind === 'var';
    return (t.isCallExpression(n) || t.isNewExpression(n)) && n.arguments.some(possible) &&
      (isHeaderish(n.callee) || (t.isMemberExpression(n.callee) && n.callee.computed));
  };
  traverseWhere(ast, wanted, {
    ObjectProperty(p: NodePath<t.ObjectProperty>) {
      if (p.parentPath.isObjectPattern()) return;
      const { key, computed, value } = p.node;
      if (HEADERISH.test(keyOf(key, computed) ?? constString(p, key)?.value ?? '')) use(p, value);
    },
    AssignmentExpression(p: NodePath<t.AssignmentExpression>) {
      const { left, right, operator } = p.node;
      if (operator !== '=') return;
      if (isHeaderish(left, p)) use(p, right);
      if (possible(left)) define(p, left, right);
    },
    VariableDeclaration(p: NodePath<t.VariableDeclaration>) {
      if (p.node.kind !== 'var' || !p.scope.path.isProgram()) return;
      for (const d of p.node.declarations) if (d.init && t.isIdentifier(d.id)) define(p, d.id, d.init);
    },
    'CallExpression|NewExpression'(p: NodePath<t.CallExpression | t.NewExpression>) {
      if (isHeaderish(p.node.callee, p)) for (const arg of p.node.arguments) use(p, arg);
    },
  } as any);
  const index = { uses, definitions };
  headerIndexes.set(ast, index);
  return index;
}

function usedAsHeaders(p: NodePath, obj: t.Node | null | undefined, index: HeaderIndex): boolean {
  const ref = headerRef(p, obj);
  return ref !== null && index.uses.has(ref);
}

/** 来源行只显示表达式结构，不复制字面量或调用实参。 */
function headerExpr(n: t.Node, depth = 0): string {
  if (depth >= 6) return '…';
  if (t.isIdentifier(n)) return n.name;
  if (t.isMemberExpression(n) || t.isOptionalMemberExpression(n)) {
    const k = keyOf(n.property, n.computed);
    return headerExpr(n.object, depth + 1) + (k !== null && t.isValidIdentifier(k, false) ? '.' + k : '[…]');
  }
  if (t.isCallExpression(n) || t.isNewExpression(n) || t.isOptionalCallExpression(n)) {
    return (t.isNewExpression(n) ? 'new ' : '') + headerExpr(n.callee, depth + 1) + (n.arguments.length ? '(…)' : '()');
  }
  return '…';
}

function headerValueSources(p: NodePath, value: t.Node, index: HeaderIndex): NonNullable<FieldWriter['valueSources']> {
  const name = headerRef(p, value);
  if (typeof name !== 'string') return [];
  const defs = index.definitions.get(name);
  if (!defs) return [];
  const fn = p.getFunctionParent()?.node ?? null;
  const sources: NonNullable<FieldWriter['valueSources']> = [];
  // 同一次执行中，构造对象时读取的值不可能来自后续赋值；跨函数不能按书写顺序推断执行顺序。
  for (let i = defs.length - 1; i >= 0 && sources.length < 5; i--) {
    const { left, right, fn: owner } = defs[i];
    if (right.start == null || right.end == null || !right.loc || value.start == null) continue;
    if (right.end > value.start && (owner === fn || right.start <= value.start)) continue;
    sources.push({ start: right.start, end: right.end, line: right.loc.start.line, column: right.loc.start.column,
      text: headerExpr(left) + ' = ' + headerExpr(right) });
  }
  return sources;
}

/** 这一处写入明确是写进请求头 */
function writesHeader(kind: WriterKind, p: NodePath, index: HeaderIndex): boolean {
  const n: any = p.node;
  if (kind === 'header') return true;
  if (kind === 'assign') return isHeaderish(n.left.object, p) || usedAsHeaders(p, n.left.object, index);
  if (kind === 'append') return isHeaderish(n.callee.object, p) || usedAsHeaders(p, n.callee.object, index);
  if (kind !== 'object-key') return false;
  // 对象字面量的键：这个对象是 headers 的值、赋给名字带 header 的变量或属性、new Headers({…})、传给名字带 header 的函数
  const obj = p.parentPath;
  const host = obj?.parentPath;
  if (!obj || !host) return false;
  const h: any = host.node;
  if (host.isObjectProperty() && h.value === obj.node) { const k = keyOf(h.key, h.computed) ?? (h.computed ? constString(host, h.key)?.value ?? null : null); return !!k && HEADERISH.test(k); }
  if (host.isAssignmentExpression() && h.right === obj.node) return isHeaderish(h.left, p) || usedAsHeaders(host, h.left, index);
  if (host.isVariableDeclarator() && h.init === obj.node) return t.isIdentifier(h.id) && (HEADERISH.test(h.id.name) || usedAsHeaders(host, h.id, index));
  if ((host.isNewExpression() || host.isCallExpression()) && h.arguments.includes(obj.node)) {
    // Object.assign(x.headers, { m: … })：看第一个参数
    if (namesIn(h.callee).join('.') === 'assign.Object') return isHeaderish(h.arguments[0], p) || usedAsHeaders(host, h.arguments[0], index);
    return isHeaderish(h.callee, p);
  }
  return false;
}

/** 从 p 往上到所在函数为止，经过的条件分支。crossSelf：p 自己是函数（立即执行的函数）时，从它往上 */
function conditionalArms(p: NodePath, crossSelf = false): { start: number; end: number }[] {
  const out: { start: number; end: number }[] = [];
  for (let q: NodePath | null = p; q && q.parentPath && ((crossSelf && q === p) || !q.isFunction()); q = q.parentPath) {
    const par = q.parentPath;
    const n = q.node;
    const arm = (par.isIfStatement() && (n === par.node.consequent || n === par.node.alternate))
      || (par.isConditionalExpression() && (n === par.node.consequent || n === par.node.alternate))
      || (par.isLogicalExpression() && n === par.node.right)
      || par.isSwitchCase() || par.isCatchClause()
      || ((par.isWhileStatement() || par.isForStatement() || par.isForInStatement() || par.isForOfStatement() || par.isDoWhileStatement()) && n === (par.node as any).body);
    if (arm && n.start != null && n.end != null) out.push({ start: n.start, end: n.end });
  }
  return out;
}

const keyOf = (k: t.Node, computed: boolean): string | null => {
  if (!computed && t.isIdentifier(k)) return k.name;
  if (t.isStringLiteral(k)) return k.value;
  if (t.isNumericLiteral(k)) return String(k.value);
  return null;
};

/**
 * 2026-12-07 用户（请求页四站实测）：var R = "X-Sign"; r.headers[R] = sign(…) 这样把字段名先放进变量再写的，一处写入也找不到。
 * 标识符 n 在 at 这里读出来是哪个字符串：它绑定的变量（按作用域找，同名的内层变量、参数不会认错）用 var / let / const 声明，
 * 声明时给的就是一个字符串字面量（或不带 ${} 的模板字符串），之后没有再赋值、没有重复声明。
 * 不认：参数、解构出来的、函数和类的名字、赋过值的；和这一处在同一个函数里、声明却写在它后面的（执行到这里时还没有值）。
 * 返回字面量和声明的位置；不是这种变量给 null
 */
function constString(at: NodePath, n: t.Node | null | undefined): { value: string; name: string; start: number; end: number } | null {
  if (!t.isIdentifier(n)) return null;
  const b = at.scope.getBinding(n.name);
  if (!b || b.constantViolations.length > 0 || !b.path.isVariableDeclarator()) return null;
  const d = b.path.node;
  if (!t.isIdentifier(d.id) || d.start == null || d.end == null) return null;
  const init = d.init;
  const value = t.isStringLiteral(init) ? init.value : t.isTemplateLiteral(init) && init.expressions.length === 0 ? init.quasis[0]?.value.cooked ?? null : null;
  if (value === null || value === undefined) return null;
  if (n.start != null && n.start < d.end && b.path.getFunctionParent()?.node === at.getFunctionParent()?.node) return null;
  return { value, name: n.name, start: d.start, end: d.end };
}

/** swap：反过来加。known：是不是相加已经确定；false：中间有还没解码的名字，按写法认的 */
interface Adds { swap: boolean; known: boolean }
const addsMemo = new WeakMap<t.Node, Adds | null>();
/** 只把两个参数加起来的函数：return a + b，或者转手交给另一个这样的函数（混淆器里层的代理调用外层的：var f = g; return P[f(1)](a, b)） */
function addsArgs(f: NodePath, depth: number): Adds | null {
  const n = f.node;
  if (!t.isFunction(n) || n.async || n.generator || n.params.length !== 2 || depth > 4) return null;
  const got = addsMemo.get(n);
  if (got !== undefined) return got;
  addsMemo.set(n, null);
  const [a, b] = n.params;
  let e = f.get('body') as unknown as NodePath;
  if (e.isBlockStatement()) {
    const st = e.get('body') as unknown as NodePath[], last = st[st.length - 1];
    if (!last?.isReturnStatement() || !st.slice(0, -1).every((x) => x.isVariableDeclaration() && x.node.declarations.every((d) => t.isIdentifier(d.id) && t.isIdentifier(d.init)))) return null;
    e = last.get('argument') as unknown as NodePath;
  }
  if (!e.node || !t.isIdentifier(a) || !t.isIdentifier(b) || a.name === b.name) return null;
  const inner: Adds | null = e.isBinaryExpression({ operator: '+' }) ? { swap: false, known: true } : e.isCallExpression() ? addCall(e, depth + 1) : null;
  const [x, y] = e.isBinaryExpression() ? [e.node.left, e.node.right] : e.isCallExpression() ? e.node.arguments : [];
  if (!inner || !t.isIdentifier(x) || !t.isIdentifier(y)) return null;
  const same = x.name === a.name && y.name === b.name;
  if (!same && !(x.name === b.name && y.name === a.name)) return null;
  const out = { swap: inner.swap === same, known: inner.known };
  addsMemo.set(n, out);
  return out;
}
/**
 * 这次调用是不是只把两个参数加起来：混淆器的代理函数 O.k(a, b)，或者直接叫名字的 add(a, b)。
 * O[f(222)](a, b) 的键还没解码的：O 里有这样的函数就算，known 为 false（参数是 x + "&t" 和 "=" 这样的文字，除了相加没有别的用处）
 */
function addCall(p: NodePath, depth = 0): Adds | null {
  const n = p.node;
  if (!t.isCallExpression(n) || n.arguments.length !== 2) return null;
  const c = n.callee, id = t.isIdentifier(c) ? c : t.isMemberExpression(c) && t.isIdentifier(c.object) ? c.object : null, b = id && p.scope.getBinding(id.name);
  if (!b || b.constantViolations.length) return null;
  const init = b.path.isVariableDeclarator() ? b.path.get('init') as unknown as NodePath : b.path;
  if (c === id) return addsArgs(init, depth);
  if (!t.isMemberExpression(c) || !init.isObjectExpression()) return null;
  const key = keyOf(c.property, c.computed) ?? constString(p, c.property)?.value ?? null;
  for (const q of init.get('properties') as unknown as NodePath[]) {
    if (q.isSpreadElement() || (key !== null && keyOf((q.node as t.ObjectProperty).key, (q.node as t.ObjectProperty).computed) !== key)) continue;
    const r = addsArgs(q.isObjectMethod() ? q : q.get('value') as unknown as NodePath, depth);
    if (r && (key !== null || !r.swap)) return { swap: r.swap, known: r.known && key !== null };
    if (key !== null) return null;
  }
  return null;
}
/** 拼接里的一段：写死的文字，或者别的值（text 为 null）。at：它在代码里的哪个节点 */
interface Piece { text: string | null; at: NodePath; via?: NonNullable<ReturnType<typeof constString>> }
interface Joined { pieces: Piece[]; undecoded: boolean }
/** 包着 p 的整个拼接：+、模板字符串、只做加法的代理函数 */
function joinRoot(p: NodePath): NodePath {
  for (let q = p; ; ) {
    const par: NodePath | null = q.parentPath;
    if (!par || !(par.isBinaryExpression({ operator: '+' }) || par.isParenthesizedExpression() || par.isTemplateLiteral() || (par.isCallExpression() && q.listKey === 'arguments' && addCall(par)))) return q;
    q = par;
  }
}
/** 拼接按先后拆成一段一段 */
function joinPieces(root: NodePath): Joined {
  const out: Joined = { pieces: [], undecoded: false };
  const visit = (start: NodePath): void => {
    // 连加几千项的左边很深：左边用循环，不用递归
    const rights: NodePath[] = [];
    let p = start;
    for (;;) {
      if (p.isParenthesizedExpression()) p = p.get('expression') as unknown as NodePath;
      else if (p.isBinaryExpression({ operator: '+' })) { rights.push(p.get('right') as unknown as NodePath); p = p.get('left') as unknown as NodePath; }
      else break;
    }
    const n = p.node, call = addCall(p);
    if (t.isStringLiteral(n)) out.pieces.push({ text: n.value, at: p });
    else if (t.isTemplateLiteral(n)) {
      const es = p.get('expressions') as unknown as NodePath[];
      (p.get('quasis') as unknown as NodePath<t.TemplateElement>[]).forEach((q, i) => {
        out.pieces.push({ text: q.node.value.cooked ?? q.node.value.raw, at: q });
        if (es[i]) visit(es[i]);
      });
    } else if (call) {
      if (!call.known) out.undecoded = true;
      const [a, b] = p.get('arguments') as unknown as NodePath[];
      visit(call.swap ? b : a); visit(call.swap ? a : b);
    } else {
      const via = constString(p, n);
      out.pieces.push(via ? { text: via.value, at: p, via } : { text: null, at: p });
    }
    while (rights.length) visit(rights.pop()!);
  };
  visit(root);
  return out;
}
/** 拼接里紧挨着的几段文字连起来以后，re 对上的地方：从哪一段到哪一段，后面紧接着的值（中间还有别的文字的没有） */
function matchJoined(j: Joined, re: RegExp): { first: Piece; last: Piece; value: NodePath | null }[] {
  const out: { first: Piece; last: Piece; value: NodePath | null }[] = [], all = new RegExp(re.source, re.flags.replace('g', '') + 'g'), ps = j.pieces;
  for (let i = 0; i < ps.length; ) {
    if (ps[i].text === null) { i++; continue; }
    let k = i, text = '';
    const ends: number[] = [];
    for (; k < ps.length && ps[k].text !== null; k++) ends.push((text += ps[k].text).length);
    for (const m of text.matchAll(all)) {
      const stop = m.index + m[0].length, a = ends.findIndex((e) => e > m.index), b = ends.findIndex((e) => e >= stop);
      out.push({ first: ps[i + a], last: ps[i + b], value: stop === text.length && k < ps.length ? ps[k].at : null });
    }
    i = k;
  }
  return out;
}

/** a.b.c、a["b"]：每一层的名字都是写死的，给最左边的标识符；不是这种给 null */
function memberRoot(p: NodePath): NodePath<t.Identifier> | null {
  let q: NodePath = p;
  while (q.isMemberExpression()) {
    if (keyOf(q.node.property, q.node.computed) === null) return null;
    q = q.get('object') as unknown as NodePath;
  }
  return q !== p && q.isIdentifier() ? (q as unknown as NodePath<t.Identifier>) : null;
}
/** 只换写法、不改内容的（发出去以后解开还是原来的值）：encodeURIComponent(r.encText) */
const SAME_VALUE = new Set(['encodeURIComponent', 'encodeURI', 'String']);

/**
 * 这个值是哪个式子算出来的（见 FieldWriter.valueAt）：变量的，找同一个函数里唯一一次给它赋的值；
 * 变量的一个属性（r.encText）：同一个函数里给这个属性赋过值的（唯一一次）是那一处，没有的是给变量 r 赋值的那一处
 */
function valueSource(value: NodePath | null | undefined): FieldWriter['valueAt'] {
  let v = value, name: string | undefined, whole: NodePath | null = null;
  for (let i = 0; v?.node && i < 6; i++) {
    while (v.isParenthesizedExpression()) v = v.get('expression') as unknown as NodePath;
    if (v.isCallExpression()) {
      const c = v.node.callee, a: NodePath = v.get('arguments')[0] as unknown as NodePath;
      if (!t.isIdentifier(c) || !SAME_VALUE.has(c.name) || v.node.arguments.length !== 1 || v.scope.hasBinding(c.name, true) || !(a.isIdentifier() || memberRoot(a))) break;
      v = a;
      continue;
    }
    const from: NodePath = v, root = memberRoot(from);
    if (!from.isIdentifier() && !root) break;
    const fn: NodePath | null = from.getFunctionParent(), body: NodePath | null = fn ?? from.findParent((p) => p.isProgram());
    if (root) {
      const own: NodePath[] = [];
      let odd = false;
      body?.traverse({ AssignmentExpression(p: NodePath<t.AssignmentExpression>) {
        if (!t.isNodesEquivalent(p.node.left, from.node) || p.scope.getBinding(root.node.name) !== root.scope.getBinding(root.node.name)) return;
        if (p.node.operator === '=' && p.getFunctionParent()?.node === fn?.node) own.push(p as unknown as NodePath); else odd = true;
      } } as any);
      if (odd || own.length > 1) return undefined;
      if (own.length) { name ??= (function text(n: any): string { return t.isIdentifier(n) ? n.name : text(n.object) + '.' + keyOf(n.property, n.computed); })(from.node); whole = own[0]; v = whole.get('right') as unknown as NodePath; continue; }
    }
    const idAt: NodePath = root ?? from, id = (idAt.node as t.Identifier).name, b = idAt.scope.getBinding(id), set: NodePath[] = [];
    let odd = false;
    const take = (p: NodePath): void => {
      if (p.isAssignmentExpression({ operator: '=' }) && t.isIdentifier(p.node.left, { name: id })) set.push(p);
      else odd = true;
    };
    if (b) {
      if (!b.path.isVariableDeclarator() || b.path.getFunctionParent()?.node !== fn?.node) { if (root) break; return undefined; }
      // 解构出来的（const { encText: p } = enc(x)）：算出它的是等号右边
      if (b.path.node.init) set.push(b.path);
      b.constantViolations.forEach(take);
    } else {
      // 没有声明的（隐式全局 _pa = …）
      body?.traverse({ AssignmentExpression(p: NodePath<t.AssignmentExpression>) { if (t.isIdentifier(p.node.left, { name: id }) && !p.scope.getBinding(id)) take(p); } } as any);
    }
    if (odd || set.length !== 1 || set[0].getFunctionParent()?.node !== fn?.node) { if (root) break; return undefined; }
    name ??= id;
    whole = set[0];
    v = whole.get(whole.isVariableDeclarator() ? 'init' : 'right') as unknown as NodePath;
  }
  const n = v?.node && (!v.isLiteral() || v.isTemplateLiteral()) ? (whole ?? v)!.node : null;
  return n && n.start != null && n.end != null ? { start: n.start, end: n.end, ...(name ? { name } : {}) } : undefined;
}

/**
 * 算出这个值的那次加密调用（at：它的调用栈在这份代码里的位置）和这一处写入的关系。line：经过这一处，或经过给写进去的变量赋值的那一处，
 * 这次的值就是这里写的；fn：只知道发生在它所在的函数里。
 * 经过的是赋值的那一处时还要看这一处确实接着执行了：还没执行到的（after-call）不算；这一处在另一个分支里
 * （var r = enc(x); if (a) q.sign = r.text; else h.sign = r.text）、几处写的是同一个变量时，看不出走的是哪一处，也不算
 */
export function recordedAt(w: RelatedWriter | FieldWriter, all: readonly FieldWriter[], at: readonly number[]): 'line' | 'fn' | null {
  if (at.some((o) => o >= w.start && o <= w.end)) return 'line';
  const v = w.valueAt;
  if (v && !('role' in w && w.role === 'after-call') && at.some((o) => o >= v.start && o <= v.end)
    && (w.conds.every((a) => v.start >= a.start && v.end <= a.end) || all.filter((y) => y.valueAt?.start === v.start).length <= 1)) return 'line';
  return w.fn && at.some((o) => o >= w.fn!.start && o <= w.fn!.end) ? 'fn' : null;
}

function fnName(f: NodePath<t.Function>): string {
  const n = f.node as any;
  if (n.id && t.isIdentifier(n.id)) return n.id.name;
  const p = f.parentPath;
  if (p?.isVariableDeclarator() && t.isIdentifier(p.node.id)) return p.node.id.name;
  if (p?.isAssignmentExpression()) {
    const l = p.node.left;
    if (t.isIdentifier(l)) return l.name;
    if (t.isMemberExpression(l)) { const k = keyOf(l.property, l.computed); if (k) return k; }
  }
  if (f.isObjectMethod() || f.isClassMethod()) { const k = keyOf(n.key, n.computed); if (k) return k; }
  if (p?.isObjectProperty()) { const k = keyOf(p.node.key, p.node.computed); if (k) return k; }
  return '';
}

/** 写入位置在语法树里的节点（找它写进了哪个对象时用；不放进结果里） */
const writerPaths = new WeakMap<FieldWriter, NodePath>();

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * 代码里所有写字段 field 的位置：对象字面量的键、x.field = …、append / set("field", …)、setRequestHeader("field", …)、
 * 字符串或模板里的 ?field= / &field=，拆成几段拼的也算（url + "&t" + "="，见 joinPieces）。请求头不分大小写（ignoreCase）。
 * 键、名字写成变量的（var R = "field"; x[R] = …、{ [R]: … }、set(R, …)）：变量只在声明时给过这个字符串字面量就认，见 constString
 */
export function findFieldWriters(ast: File, code: string, field: string, ignoreCase = false, cookie = false): FieldWriter[] {
  const out: FieldWriter[] = [];
  const seen = new Set<number>();
  const same = (k: string | null): boolean => k !== null && (ignoreCase ? k.toLowerCase() === field.toLowerCase() : k === field);
  const lineText = (pos: number): string => {
    const a = code.lastIndexOf('\n', pos - 1) + 1;
    let b = code.indexOf('\n', pos);
    if (b < 0) b = code.length;
    // 压缩成一行的原文（几十万字一行）：从这一处写入开始截，不然截到的是这一行的开头，和这一处无关
    if (b - a > 400) return (pos > a ? '… ' : '') + code.slice(pos, Math.min(b, pos + 160)).trim();
    return code.slice(a, b).trim().slice(0, 160);
  };
  // 键、名字：直接写的（a.k、a["k"]、"k"），或写成了只在声明时给过一个字符串字面量的变量（见 constString）；via 是那个变量
  type Via = NonNullable<ReturnType<typeof constString>>;
  const keyAt = (p: NodePath, k: t.Node, computed: boolean): { key: string | null; via?: Via } => {
    const key = keyOf(k, computed);
    if (key !== null || !computed) return { key };
    const via = constString(p, k);
    return via ? { key: via.value, via } : { key: null };
  };
  const nameArg = (p: NodePath, a: t.Node | undefined): { key: string | null; via?: Via } => {
    if (t.isStringLiteral(a)) return { key: a.value };
    const via = constString(p, a);
    return via ? { key: via.value, via } : { key: null };
  };
  /** 声明时给的字面量就是这个字段名（不分大小写）的变量名：键、名字写成变量的，只有这些名字才可能对得上（constString 再按作用域核对） */
  const carriers = new Set<string>();
  walk(ast, (n) => {
    if (n.type !== 'VariableDeclarator' || n.id.type !== 'Identifier' || !n.init) return;
    const v = n.init.type === 'StringLiteral' ? n.init.value : n.init.type === 'TemplateLiteral' && n.init.expressions.length === 0 ? n.init.quasis[0]?.value.cooked : null;
    if (typeof v === 'string' && v.toLowerCase() === field.toLowerCase()) carriers.add(n.id.name);
  });
  const mayBe = (k: string | null, n: t.Node | null | undefined): boolean => (k !== null ? k.toLowerCase() === field.toLowerCase() : t.isIdentifier(n) && carriers.has(n.name));
  const keyMay = (k: t.Node, computed: boolean): boolean => mayBe(keyOf(k, computed), computed ? k : null);
  const argMay = (a: t.Node | undefined): boolean => mayBe(t.isStringLiteral(a) ? a.value : null, a);
  const add = (kind: WriterKind, node: Pick<t.Node, 'start' | 'end' | 'loc'>, p: NodePath, via?: Via, value?: NodePath | null, undecoded = false): void => {
    if (node.start == null || node.end == null || seen.has(node.start)) return;
    seen.add(node.start);
    const f = p.getFunctionParent() as NodePath<t.Function> | null;
    const w: FieldWriter = {
      kind, start: node.start, end: node.end, line: node.loc?.start.line ?? 0, text: lineText(node.start),
      fn: f && f.node.start != null && f.node.end != null ? { start: f.node.start, end: f.node.end, name: fnName(f) } : null,
      conds: conditionalArms(p),
      ...(via ? { keyVar: { name: via.name, value: via.value, start: via.start, end: via.end } } : {}),
    };
    const vk = node === p.node ? valueKind(writtenValue(p.node)) : undefined, from = undecoded ? undefined : valueSource(value);
    if (vk) w.value = vk;
    if (from) w.valueAt = from;
    if (undecoded) w.undecoded = true;
    if (kind === 'object-key' && p.parentPath?.isObjectExpression()) {
      const names = p.parentPath.node.properties.map((x) => (t.isSpreadElement(x) ? null : keyOf(x.key, x.computed)));
      if (names.length > 1 && names.length <= 40 && names.every((x) => x !== null)) w.siblings = names as string[];
    }
    writerPaths.set(w, p);
    out.push(w);
  };
  // 2026-12-04 用户：「我只要加密的请求头、Cookie……」。Cookie 的写入：document.cookie = "s=" + …（字符串或模板里以 名字= 开头，
  // 或在 ; 之后），以及名字带 cookie 的函数（setCookie("s", …)、Cookies.set("s", …)）。只认这两种，别的同名键不算
  // 2026-12-06 酷狗（d2 转来）：d.Cookie.read("kg_mid") 被列成了 kg_mid 的写入位置。名字带 cookie 的函数只认写：
  // 函数名是读、查、删的（get / read / has / exist(s) / remove / del(ete) / clear / erase，整个名字或开头，如 Cookies.get、
  // getCookie、Cookie.read、$.removeCookie）不算；至少两个参数（名字和值），$.cookie("s") 是读、$.cookie("s", v) 是写；
  // document.cookie.indexOf("s") 这类是在 Cookie 字符串上调方法，也是读
  if (cookie) {
    const named = new RegExp('(^|;\\s*)' + escapeRe(field) + '=');
    const hasName = (n: t.Node): boolean => {
      let hit = false;
      t.traverseFast(n, (x: any) => {
        if (hit) return;
        if (x.type === 'StringLiteral' && named.test(x.value)) hit = true;
        else if (x.type === 'TemplateLiteral' && x.quasis.some((q: any) => named.test(q.value.cooked ?? q.value.raw))) hit = true;
      });
      return hit;
    };
    const cookieName = (n: t.Node): boolean => {
      if (t.isIdentifier(n)) return /cookie/i.test(n.name);
      if (t.isMemberExpression(n)) { const k = keyOf(n.property, n.computed); return (!!k && /cookie/i.test(k)) || cookieName(n.object); }
      return false;
    };
    // 被调用的函数自己的名字（Cookie.read 取 read，getCookie 取 getCookie）
    const ownName = (n: t.Node): string | null => t.isIdentifier(n) ? n.name : t.isMemberExpression(n) ? keyOf(n.property, n.computed) : null;
    // 读、查、删：动词是整个名字，或在开头、后面接大写字母 / _ / $ / 数字 / cookie（getCookie、get_cookie、getcookie）；getter、delay、hash 不算
    const readsOrRemoves = (name: string | null): boolean => {
      if (!name) return false;
      const m = /^(get|read|has|exists?|remove|delete|del|clear|erase)/i.exec(name);
      if (!m) return false;
      const rest = name.slice(m[0].length);
      return rest === '' || /^[A-Z_$0-9]/.test(rest) || /^cookie/i.test(rest);
    };
    // document.cookie.split(…) / .indexOf(…)：在 Cookie 字符串上调方法，读
    const onCookieString = (n: t.Node): boolean => t.isMemberExpression(n) && t.isMemberExpression(n.object) && keyOf(n.object.property, n.object.computed) === 'cookie';
    const wanted = (n: any): boolean => (n.type === 'AssignmentExpression' ? t.isMemberExpression(n.left) && keyOf(n.left.property, n.left.computed) === 'cookie'
      : n.type === 'CallExpression' && n.arguments.length >= 2 && argMay(n.arguments[0]) && cookieName(n.callee));
    traverseWhere(ast, wanted, {
      AssignmentExpression(p: NodePath<t.AssignmentExpression>) {
        const l = p.node.left;
        if (t.isMemberExpression(l) && keyOf(l.property, l.computed) === 'cookie' && (hasName(p.node.right) || matchJoined(joinPieces(p.get('right') as unknown as NodePath), named).length)) add('cookie', p.node, p);
      },
      CallExpression(p: NodePath<t.CallExpression>) {
        const a0 = p.node.arguments[0];
        const c = p.node.callee;
        if (p.node.arguments.length < 2 || !cookieName(c) || readsOrRemoves(ownName(c)) || onCookieString(c)) return;
        const name = nameArg(p, a0 as t.Node | undefined);
        if (name.key === field) add('cookie', p.node, p, name.via);
      },
    } as any);
    return out.sort((a, b) => a.start - b.start);
  }
  const inQuery = new RegExp('(^|[?&])' + escapeRe(field) + '=', ignoreCase ? 'i' : '');
  // 拆成几段拼的（url + "&t" + "="、"&" + k + "="）：名字从哪一段开始——这一段的结尾是名字的前几个字。再把整个拼接连起来看（splitQuery）
  const opens = new RegExp('(^|[?&])(?:' + [...field].map((_, i, cs) => escapeRe(cs.slice(0, i + 1).join(''))).join('|') + ')$', ignoreCase ? 'i' : '');
  const joinedBy = new Map<t.Node, { joined: Joined; hits: ReturnType<typeof matchJoined> }>();
  const joinedAt = (p: NodePath) => {
    const root = joinRoot(p);
    let r = joinedBy.get(root.node);
    if (!r) { const joined = joinPieces(root); joinedBy.set(root.node, r = { joined, hits: matchJoined(joined, inQuery) }); }
    return r;
  };
  /** 一个字符串里就有 ?name= 的：它后面拼上的值（拼接用的函数还没解码的不给） */
  const afterQuery = (p: NodePath): NodePath | null => {
    const { joined, hits } = joinedAt(p);
    return joined.undecoded ? null : hits.find((h) => h.last.at.node === p.node || h.last.at.parent === p.node)?.value ?? null;
  };
  const splitQuery = (p: NodePath): void => {
    const { joined, hits } = joinedAt(p);
    for (const { first, last, value } of hits) {
      if (first === last) continue;
      // 反过来加的，后一段在代码里写在前面
      const [a, b] = [first.at.node, last.at.node].sort((x, y) => (x.start ?? 0) - (y.start ?? 0)), via = joined.pieces.find((x) => x.via && same(x.via.value))?.via;
      add('query-string', { start: a.start, end: b.end, loc: a.loc }, first.at, via, value, joined.undecoded);
    }
  };
  // 值是函数或类的定义（Signer.prototype.sign = function、{ sign: function () { … } }、exports.sign = sign）：
  // 这是在定义一个名叫 sign 的方法，不是写请求里的字段（函数发不出去）。不算写入
  const definesFn = (v: t.Node | null | undefined, p: NodePath): boolean => {
    if (!v) return false;
    if (t.isFunction(v) || t.isClass(v)) return true;
    if (!t.isIdentifier(v)) return false;
    const b = p.scope.getBinding(v.name);
    return !!b && (b.path.isFunctionDeclaration() || b.path.isClassDeclaration());
  };
  /** 下面的访问函数会起作用的节点（只看节点自己）：别的子树不用进 */
  const wanted = (n: any): boolean => {
    switch (n.type) {
      case 'ObjectProperty': return keyMay(n.key, n.computed);
      case 'AssignmentExpression': return t.isMemberExpression(n.left) && keyMay(n.left.property, n.left.computed);
      case 'CallExpression': { const m = t.isMemberExpression(n.callee) ? keyOf(n.callee.property, n.callee.computed) : null; return (m === 'append' || m === 'set' || m === 'setRequestHeader') && argMay(n.arguments[0]); }
      case 'StringLiteral': return inQuery.test(n.value) || opens.test(n.value);
      case 'TemplateLiteral': return n.quasis.some((q: t.TemplateElement) => { const x = q.value.cooked ?? q.value.raw; return inQuery.test(x) || (x !== '' && opens.test(x)); });
      case 'Identifier': return carriers.has(n.name);
    }
    return false;
  };
  traverseWhere(ast, wanted, {
    ObjectProperty(p: NodePath<t.ObjectProperty>) {
      // 解构（const { sign } = x）是读，不是写
      if (p.parentPath.isObjectPattern()) return;
      const k = keyAt(p, p.node.key, p.node.computed);
      if (same(k.key) && !definesFn(p.node.value, p)) add('object-key', p.node, p, k.via, p.get('value') as unknown as NodePath);
    },
    AssignmentExpression(p: NodePath<t.AssignmentExpression>) {
      const l = p.node.left;
      if (!t.isMemberExpression(l)) return;
      const k = keyAt(p, l.property, l.computed);
      if (same(k.key) && !definesFn(p.node.right, p)) add('assign', p.node, p, k.via, p.get('right') as unknown as NodePath);
    },
    CallExpression(p: NodePath<t.CallExpression>) {
      const c = p.node.callee;
      if (!t.isMemberExpression(c)) return;
      const m = keyOf(c.property, c.computed);
      if (m !== 'append' && m !== 'set' && m !== 'setRequestHeader') return;
      const name = nameArg(p, p.node.arguments[0] as t.Node | undefined);
      if (name.key === null) return;
      if (m !== 'setRequestHeader' && same(name.key)) add('append', p.node, p, name.via, p.get('arguments')[1] as NodePath | undefined);
      else if (m === 'setRequestHeader' && name.key.toLowerCase() === field.toLowerCase()) add('header', p.node, p, name.via, p.get('arguments')[1] as NodePath | undefined);
    },
    StringLiteral(p: NodePath<t.StringLiteral>) {
      if (inQuery.test(p.node.value)) add('query-string', p.node, p, undefined, afterQuery(p));
      if (opens.test(p.node.value)) splitQuery(p);
    },
    TemplateLiteral(p: NodePath<t.TemplateLiteral>) {
      if (p.node.quasis.some((q) => inQuery.test(q.value.cooked ?? q.value.raw))) add('query-string', p.node, p, undefined, afterQuery(p));
      if (p.node.quasis.some((q) => opens.test(q.value.cooked ?? q.value.raw))) splitQuery(p);
    },
    Identifier(p: NodePath<t.Identifier>) { if (carriers.has(p.node.name)) splitQuery(p); },
  } as any);
  // 找请求头：有明确写进请求头的，只留这些（同名的普通属性 this.m = …、查询串里的 m= 与请求头无关）；
  // 一处也没有时全部留着，面板说明「只是同名属性」
  if (ignoreCase && !cookie && out.length) {
    const index = headerIndex(ast);
    for (const w of out) {
      const p = writerPaths.get(w)!;
      w.toHeader = writesHeader(w.kind, p, index);
      if (!w.toHeader || w.value !== 'read') continue;
      const value = writtenValue(p.node);
      if (!value) continue;
      const sources = headerValueSources(p, value, index);
      if (sources.length) w.valueSources = sources;
    }
    if (out.some((w) => w.toHeader)) return out.filter((w) => w.toHeader).sort((a, b) => a.start - b.start);
  }
  return out.sort((a, b) => a.start - b.start);
}

/** 请求发出时调用栈的一帧在这段代码里的位置（帧号从 0 开始，0 是发出请求的那一帧） */
export interface StackOffset {
  frame: number;
  offset: number;
}

/**
 * last：调用栈上最后一次写入；on-stack：在调用栈上、一定执行过；branch：在调用栈上、但在这次不一定走过的分支里；
 * called-before：所在函数发请求时已经返回，调用栈上的函数在发请求之前调用过它（直接调用，或隔几层）；
 * used：它写进去的对象，被调用栈上的函数在发请求之前用到了（页面加载时算好存着的、几个函数共用的）；
 * callback：所在函数是传给别的函数的回调（请求拦截器、beforeSend、事件处理……），发请求前执行完就返回了，调用栈上看不到它
 */
export type WriterRole = 'last' | 'on-stack' | 'branch' | 'called-before' | 'used' | 'callback' | 'after-call' | 'elsewhere';

export interface RelatedWriter extends FieldWriter {
  role: WriterRole;
  /** 所在函数在调用栈上的帧号（called-before、used 时是调用它 / 用到它的那一帧） */
  frame: number | null;
  /** called-before、used：调用栈上那个函数的名字；callback：接收这个回调的函数（如 axios.interceptors.request.use） */
  via?: string;
  /**
   * called-before：每一层调用的名字都对到了声明，也都不在没走到的分支里——那一帧执行到发请求的位置之前一定调用过它。
   * 没有这一项的是静态推断（有一层只按名字对上，或在这次不一定走过的分支里，或是传给别的函数的回调）
   */
  certain?: boolean;
  /** called-before：直接调用、调用时用的名字和函数名不一样（导出名、别名）时给出 */
  calledAs?: string;
  /** called-before：调用栈上那个函数发出的调用在别的脚本里时，那个脚本（面板给的名字） */
  callScript?: string;
  /** called-before：调用栈上那个函数发出的调用所在的行（从 1 开始） */
  callLine?: number;
  /** called-before：隔了几层时，中间经过的函数（从调用栈上的函数往这个函数数，不含两头） */
  through?: string[];
  /** called-before：这个函数是调用栈上的函数当场传给别的函数的回调（forEach、new Promise…）时，接收回调的函数 */
  callbackOf?: string;
  /** called-before：它是登记给请求库的回调（$.ajaxPrefilter），调用栈上那个函数在发出之前会把登记的都执行一遍（在库的代码里核实过，见 prefilterRun） */
  hook?: string;
  /** used：被用到的对象的名字 */
  object?: string;
}

/** 字段溯源要看的一个脚本 */
export interface ProvScript {
  /** 显示用的名字（面板给） */
  label: string;
  /** 脚本地址：对 import … from "./x.js" 用；没有时不按文件对 */
  url?: string;
  ast: File;
  /** 这个脚本在这次请求调用栈上的帧；不在调用栈上的脚本给空数组 */
  stack: StackOffset[];
  writers: FieldWriter[];
}

/** 调用栈上的函数调用了、但定义不在给出的脚本里的目标：面板据此把那个脚本找来再看一遍 */
export type WantedTarget = { kind: 'webpack'; module: string } | { kind: 'import'; source: string };

const ROLE_ORDER: Record<WriterRole, number> = { last: 0, 'on-stack': 1, branch: 2, 'called-before': 3, used: 4, callback: 5, 'after-call': 6, elsewhere: 7 };

/** 被调用的函数写成文字（成员链最多 4 段；算出来的键写成 [名字]） */
function calleeText(n: t.Node): string {
  const parts: string[] = [];
  let x: any = n;
  for (let i = 0; x && i < 6; i++) {
    if (t.isIdentifier(x)) { parts.unshift(x.name); x = null; break; }
    if (t.isThisExpression(x)) { parts.unshift('this'); x = null; break; }
    // Object.keys(p).forEach：调用的结果上再取成员
    if (t.isCallExpression(x) && parts.length) { parts.unshift('(…)'); x = x.callee; continue; }
    if (t.isMemberExpression(x) || t.isOptionalMemberExpression(x)) {
      const k = keyOf(x.property, x.computed);
      parts.unshift(k !== null ? (/^[A-Za-z_$][\w$]*$/.test(k) ? '.' + k : '[' + JSON.stringify(k) + ']') : '[' + (t.isIdentifier(x.property) ? x.property.name : '…') + ']');
      x = x.object;
      continue;
    }
    parts.unshift('(…)');
    x = null;
  }
  if (x) parts.unshift('…');
  return parts.join('').replace(/^\./, '');
}

// ───────────────────────── 调用栈之外的写入：怎么对到这次请求 ─────────────────────────
//
// 2026-12-04 用户（mytokencap 的 code）：「老师已经分析出来就是这里加密的，为什么写发请求时不在调用栈上」，接着：
// 「我要的是针对所有网站，不单单这个网站通过就行了」。写字段的函数多半在发请求之前就返回了（组装参数、签名的辅助函数），
// 调用栈上看不到它。这里不认某个网站、某种打包方式，只按代码里看得出的关系对：
//   1. 同一次执行：立即执行的函数（(function () { … })()）算在外层函数里；
//   2. 调用：调用栈上的函数在发请求之前调用了谁，被调用的又调用了谁（最多 3 层）。被调用的名字怎么对到函数：
//      同一脚本里的声明；webpack 的 require(模块号) + 导出名（含转手再导出）；import / export；this.方法；
//      对象字面量、new 出来的对象的方法；都对不上时按名字（太短、重名太多的不算，只当静态推断）；
//      异步函数编译出来的几层包装（return n.apply(this, arguments)、return __generator(this, function () { … })）当作同一个函数；
//      传给 forEach / map / new Promise 这类当场执行的回调也算；
//   3. 用到：它写的对象（h = { code: … }）被调用栈上的函数在发请求之前用到了；
//   4. 回调：所在函数是传给别的函数的回调（请求拦截器）；
//   5. 都不是：未确认。
// Skill：references/multi-writer-field-playbook.md（每一类写入都要对到发请求时的调用栈）、transport-wrapper-playbook.md
// （先看包装层：$.ajaxSetup、拦截器、fetch 包装，它们在发出前改写）。

interface FnInfo { start: number; end: number; name: string; path: NodePath<t.Function> }
type Range = { start: number; end: number };

/** 一份语法树里的所有函数（同一份语法树只走一遍） */
const fnIndex = new WeakMap<object, FnInfo[]>();
function functionsOf(ast: File): FnInfo[] {
  let fns = fnIndex.get(ast);
  if (!fns) {
    const list: FnInfo[] = [];
    traverseWhere(ast, t.isFunction, { Function(p: NodePath<t.Function>) { if (p.node.start != null && p.node.end != null) list.push({ start: p.node.start, end: p.node.end, name: fnName(p), path: p }); } } as any);
    fnIndex.set(ast, fns = list);
  }
  return fns;
}
/** 包含这个位置的最内层函数 */
function innermostFn(fns: FnInfo[], o: number): FnInfo | null {
  let best: FnInfo | null = null;
  for (const f of fns) if (o >= f.start && o <= f.end && (!best || f.start >= best.start)) best = f;
  return best;
}

/** 立即执行的函数：(function () { … })()、(() => { … })()、(function () { … }).call(this) */
function isIife(p: NodePath<t.Function>): boolean {
  if ((p.node as any).generator || !(p.isFunctionExpression() || p.isArrowFunctionExpression())) return false;
  const par = p.parentPath;
  if (!par) return false;
  if (par.isCallExpression() && par.node.callee === p.node) return true;
  if (par.isMemberExpression() && par.node.object === p.node) {
    const k = keyOf(par.node.property, par.node.computed);
    const g = par.parentPath;
    return (k === 'call' || k === 'apply') && !!g && g.isCallExpression() && g.node.callee === par.node;
  }
  return false;
}

/** 从 p 往上到所在的那一次执行为止（穿过立即执行的函数）经过的条件分支 */
function armsToHost(p: NodePath): Range[] {
  return [...conditionalArms(p), ...armsAboveIifes(p.getFunctionParent() as NodePath<t.Function> | null)];
}
/** 所在的函数是立即执行的函数时：从它到所在的那一次执行之间经过的条件分支 */
function armsAboveIifes(fn: NodePath<t.Function> | null): Range[] {
  const out: Range[] = [];
  let f = fn;
  for (let i = 0; f && i < 12 && isIife(f); i++) {
    out.push(...conditionalArms(f, true));
    f = f.getFunctionParent() as NodePath<t.Function> | null;
  }
  return out;
}

/** 回调当场就执行的那些函数（数组遍历、字符串替换、常见工具库的遍历） */
const SYNC_CALLBACK = new Set(['forEach', 'map', 'filter', 'reduce', 'reduceRight', 'some', 'every', 'find', 'findIndex', 'findLast', 'flatMap', 'sort', 'replace', 'replaceAll', 'each', 'forOwn', 'forIn', 'mapValues', 'mapKeys', 'times']);
/** 回调以后才执行的那些函数：return x.then(function () { … }) 不算「当场执行」 */
const LATER_CALLBACK = new Set(['then', 'catch', 'finally', 'setTimeout', 'setInterval', 'setImmediate', 'requestAnimationFrame', 'requestIdleCallback', 'queueMicrotask', 'nextTick', 'addEventListener', 'on', 'once', 'subscribe', 'use', 'bind', 'debounce', 'throttle']);

/** wrapped：写成 包装(function () { … }) 的函数，调用这个名字时它不一定当场执行 */
interface Fn { fn: FnInfo; wrapped: boolean }
type ExportTo = { fns: Fn[] } | { module: string; name: string } | { source: string; name: string };

interface Site { path: NodePath<t.CallExpression | t.NewExpression>; node: t.CallExpression | t.NewExpression; arms: Range[] }
interface Scan { sites: Site[]; globals: { name: string; start: number; end: number }[] }

/** 写成 window.X(…) 这样调用全局函数时的那个全局对象 */
const GLOBAL_OBJECTS = new Set(['window', 'self', 'globalThis', 'top', 'parent', 'frames']);
/** 浏览器、JS 自带的全局函数和构造函数：调用它们不用去找哪个脚本定义了它们 */
const BUILTIN_GLOBALS = new Set(['encodeURIComponent', 'decodeURIComponent', 'encodeURI', 'decodeURI', 'escape', 'unescape', 'parseInt', 'parseFloat', 'isNaN', 'isFinite',
  'String', 'Number', 'Boolean', 'Object', 'Array', 'Function', 'Symbol', 'BigInt', 'Date', 'RegExp', 'Error', 'TypeError', 'RangeError', 'SyntaxError', 'JSON', 'Math', 'Reflect', 'Proxy',
  'Promise', 'Map', 'Set', 'WeakMap', 'WeakSet', 'WeakRef', 'ArrayBuffer', 'DataView', 'Uint8Array', 'Uint16Array', 'Uint32Array', 'Int8Array', 'Int16Array', 'Int32Array', 'Float32Array', 'Float64Array',
  'Uint8ClampedArray', 'BigInt64Array', 'BigUint64Array', 'TextEncoder', 'TextDecoder', 'URL', 'URLSearchParams', 'FormData', 'Headers', 'Request', 'Response', 'Blob', 'File', 'FileReader',
  'XMLHttpRequest', 'fetch', 'setTimeout', 'setInterval', 'clearTimeout', 'clearInterval', 'setImmediate', 'requestAnimationFrame', 'cancelAnimationFrame', 'requestIdleCallback', 'queueMicrotask',
  'structuredClone', 'atob', 'btoa', 'alert', 'confirm', 'prompt', 'eval', 'require', 'define', 'Image', 'Event', 'CustomEvent', 'MutationObserver', 'Worker', 'WebSocket', 'getComputedStyle', 'open', 'close', 'postMessage']);
/**
 * 2026-12-15（match/1：页面把请求代码分成两段 <script>，或者 eval 出来）：这一处调用的是一个全局函数——没声明的名字 X(…)，
 * 或者 window.X(…)、self.X(…)、globalThis.X(…)——时它的名字；别的写法、浏览器自带的、太短的（找不准）给 null
 */
function globalCallee(site: Site): string | null {
  const p = site.path;
  let callee: t.Node = p.node.callee;
  for (let i = 0; i < 4; i++) {
    if (t.isSequenceExpression(callee)) callee = callee.expressions[callee.expressions.length - 1];
    else if (t.isParenthesizedExpression(callee)) callee = callee.expression;
    else if (t.isMemberExpression(callee) && (keyOf(callee.property, callee.computed) === 'call' || keyOf(callee.property, callee.computed) === 'apply')) callee = callee.object;
    else break;
  }
  let name: string | null = null;
  if (t.isIdentifier(callee)) name = p.scope.getBinding(callee.name) ? null : callee.name;
  else if ((t.isMemberExpression(callee) || t.isOptionalMemberExpression(callee)) && t.isIdentifier(callee.object) && GLOBAL_OBJECTS.has(callee.object.name) && !p.scope.getBinding(callee.object.name)) {
    name = keyOf(callee.property, callee.computed);
  }
  return name && name.length >= 3 && /^[A-Za-z_$][\w$]*$/.test(name) && !BUILTIN_GLOBALS.has(name) ? name : null;
}

/** 一个脚本在这一次分析里的状态 */
interface Ctx {
  s: ProvScript;
  fns: FnInfo[];
  byNode: Map<t.Node, FnInfo>;
  scans: Map<FnInfo | null, Scan>;
  program: NodePath | null;
  byBinding: Map<Binding, Fn[]>;
  factories: Map<string, FnInfo[]> | null;
  wpExports: Map<FnInfo, Map<string, ExportTo>>;
  esm: Map<string, ExportTo> | null;
  esmStars: string[];
  named: Map<string, FnInfo[]> | null;
  proto: Map<string, FnInfo[]> | null;
  names: Map<FnInfo, string>;
}

function makeCtx(s: ProvScript): Ctx {
  const fns = functionsOf(s.ast);
  const byNode = new Map<t.Node, FnInfo>();
  for (const f of fns) byNode.set(f.path.node, f);
  return { s, fns, byNode, scans: new Map(), program: null, byBinding: new Map(), factories: null, wpExports: new Map(), esm: null, esmStars: [], named: null, proto: null, names: new Map() };
}

/** 立即执行的函数算在外层函数里：给出这个函数所在的那一次执行（null 是脚本顶层） */
function hostOf(ctx: Ctx, fn: FnInfo | null): FnInfo | null {
  let f = fn;
  for (let i = 0; f && i < 12 && isIife(f.path); i++) {
    const up = f.path.getFunctionParent();
    f = up ? ctx.byNode.get(up.node) ?? null : null;
  }
  return f;
}

function programOf(ctx: Ctx): NodePath | null {
  if (!ctx.program) traverse(ctx.s.ast, { Program(p: NodePath) { ctx.program = p; p.stop(); } } as any);
  return ctx.program;
}

/** 一次执行里直接发出的调用、用到的全局名字：嵌套的函数不看，立即执行的函数算在里面 */
function scanOf(ctx: Ctx, host: FnInfo | null): Scan {
  let sc = ctx.scans.get(host);
  if (sc) return sc;
  sc = { sites: [], globals: [] };
  ctx.scans.set(host, sc);
  const root = host ? host.path : programOf(ctx);
  if (!root) return sc;
  const out = sc;
  root.traverse({
    Function(p: NodePath<t.Function>) { if (!isIife(p)) p.skip(); },
    'CallExpression|NewExpression'(p: NodePath<t.CallExpression | t.NewExpression>) {
      if (p.node.start != null && p.node.end != null && out.sites.length < 4000) out.sites.push({ path: p, node: p.node, arms: armsToHost(p) });
    },
    Identifier(p: NodePath<t.Identifier>) {
      const n = p.node;
      if (n.name.length >= 3 && n.start != null && n.end != null && out.globals.length < 4000 && p.isReferencedIdentifier() && !p.scope.getBinding(n.name)) out.globals.push({ name: n.name, start: n.start, end: n.end });
    },
  } as any);
  return sc;
}

/** 没有名字的函数叫什么：往外找它被赋给的名字（异步函数编译出的几层包装里，用最外面那个名字） */
function displayName(ctx: Ctx, fn: FnInfo): string {
  const got = ctx.names.get(fn);
  if (got !== undefined) return got;
  let name = fn.name;
  // { key: "sign", value: function () { … } }（编译后的类）：名字在旁边的 key 里
  const pp = fn.path.parentPath;
  if (pp?.isObjectProperty() && keyOf(pp.node.key, pp.node.computed) === 'value' && pp.parentPath.isObjectExpression()) {
    const k = (pp.parentPath.node.properties as t.Node[]).find((x) => t.isObjectProperty(x) && keyOf(x.key, x.computed) === 'key' && t.isStringLiteral(x.value)) as t.ObjectProperty | undefined;
    if (k) name = (k.value as t.StringLiteral).value;
  }
  if (!name) {
    let p: NodePath | null = fn.path;
    for (let i = 0; p && i < 24 && !name; i++) {
      const par: NodePath | null = p.parentPath;
      if (!par || par.isProgram()) break;
      if (par.isVariableDeclarator() && t.isIdentifier(par.node.id)) {
        // var n = 包装(function () { … }) 写在立即执行的函数里：这个 n 只是中间变量，接着往外找
        const up = par.getFunctionParent() as NodePath<t.Function> | null;
        if (!(up && isIife(up))) name = par.node.id.name;
      } else if (par.isAssignmentExpression()) {
        const l = par.node.left;
        name = t.isIdentifier(l) ? l.name : t.isMemberExpression(l) ? keyOf(l.property, l.computed) ?? '' : '';
      } else if (par.isObjectProperty()) name = keyOf(par.node.key, par.node.computed) ?? '';
      else if (par.isObjectMethod() || par.isClassMethod()) name = keyOf((par.node as any).key, (par.node as any).computed) ?? '';
      else if (par.isFunctionDeclaration() && par.node.id) name = par.node.id.name;
      else if (par.isFunction() && fnName(par as NodePath<t.Function>)) name = fnName(par as NodePath<t.Function>);
      p = par;
    }
  }
  ctx.names.set(fn, name);
  return name;
}

/** 一个表达式的值是哪些函数：函数本身；立即执行的函数返回的函数；包装(function () { … }) 里的函数（wrapped：不一定当场执行） */
function fnsOfExpr(ctx: Ctx, e: NodePath | null | undefined, depth = 0): Fn[] {
  if (!e || !e.node || depth > 4) return [];
  if (e.isFunction()) { const f = ctx.byNode.get(e.node); return f ? [{ fn: f, wrapped: false }] : []; }
  if (e.isIdentifier()) { const b = e.scope.getBinding(e.node.name); return b ? fnsOfBinding(ctx, b, depth + 1) : []; }
  if (e.isSequenceExpression()) return fnsOfExpr(ctx, (e.get('expressions') as unknown as NodePath[]).pop(), depth + 1);
  if (e.isCallExpression()) {
    const callee = e.get('callee') as unknown as NodePath;
    if (callee.isFunction() && isIife(callee as NodePath<t.Function>)) {
      // (function () { …; return function () { … }; })()
      const out: Fn[] = [];
      callee.traverse({
        Function(p: NodePath) { p.skip(); },
        ReturnStatement(p: NodePath<t.ReturnStatement>) { out.push(...fnsOfExpr(ctx, p.get('argument') as unknown as NodePath, depth + 1)); },
      } as any);
      return out.slice(0, 4);
    }
    // 取一个模块（var md5 = require_md5()）：模块整个导出的那个函数（module.exports = function）
    const facs = moduleFactories(ctx, e);
    if (facs.length) return facs.flatMap((fac) => { const x = wpExportsOf(ctx, fac).get('default'); return x && 'fns' in x ? x.fns : []; }).slice(0, 4);
    // 包装(function () { … })、包装(标记(function () { … }))、包装({ "路径": function (exports, module) { … } })
    const out: Fn[] = [];
    for (const a of e.get('arguments') as unknown as NodePath[]) {
      if (a.isFunction()) { const f = ctx.byNode.get(a.node); if (f) out.push({ fn: f, wrapped: true }); }
      else if (a.isCallExpression()) out.push(...fnsOfExpr(ctx, a, depth + 1).map((x) => ({ fn: x.fn, wrapped: true })));
      else if (a.isObjectExpression() && a.node.properties.length === 1) {
        const pr = a.node.properties[0];
        const f = ctx.byNode.get(t.isObjectProperty(pr) ? pr.value : pr);
        if (f) out.push({ fn: f, wrapped: true });
      }
    }
    return out.slice(0, 4);
  }
  return [];
}

/**
 * 这个表达式是不是在「取一个模块」：F()，F = 包装(function (exports, module) { … })（打包工具给每个 CommonJS 模块包的一层）；
 * 外面可以再套一层转换（转换(F())）。是的话给出模块函数
 */
function moduleFactories(ctx: Ctx, e: NodePath | null | undefined): FnInfo[] {
  let x: NodePath | null | undefined = e;
  for (let i = 0; x && i < 3; i++) {
    if (!x.isCallExpression()) return [];
    const callee = x.get('callee') as unknown as NodePath;
    const args = x.get('arguments') as unknown as NodePath[];
    if (callee.isIdentifier() && args.length === 0) {
      const b = callee.scope.getBinding(callee.node.name);
      if (!b || !b.path.isVariableDeclarator() || !(b.path.get('init') as unknown as NodePath).isCallExpression()) return [];
      return fnsOfBinding(ctx, b).filter((y) => y.wrapped).map((y) => y.fn);
    }
    x = args.length >= 1 && args[0].isCallExpression() ? args[0] : null;
  }
  return [];
}

/** 一个名字（声明）指的是哪些函数：function k、var k = function、k = function、var k = (function () { return function () { … }; })() */
function fnsOfBinding(ctx: Ctx, b: Binding, depth = 0): Fn[] {
  const got = ctx.byBinding.get(b);
  if (got) return got;
  const out: Fn[] = [];
  ctx.byBinding.set(b, out);
  const p = b.path;
  if (p.isFunctionDeclaration()) { const f = ctx.byNode.get(p.node); if (f) out.push({ fn: f, wrapped: false }); }
  else if (p.isVariableDeclarator() && p.node.init) out.push(...fnsOfExpr(ctx, p.get('init') as unknown as NodePath, depth));
  if (!out.length) {
    for (const v of b.constantViolations) {
      if (v.isAssignmentExpression() && t.isIdentifier(v.node.left)) out.push(...fnsOfExpr(ctx, v.get('right') as unknown as NodePath, depth));
      if (out.length >= 4) break;
    }
  }
  return out;
}

/**
 * 这个函数一执行就跟着执行的函数（异步函数编译出来的包装）：
 *   return 包装(this, function () { 真正的函数体 })   —— 回调当场执行（then、setTimeout 这类以后才执行的不算）
 *   return n.apply(this, arguments)，n = 包装(function () { … })   —— 转手调用
 *   (p) => 包装(this, null, function* () { … })   —— 箭头函数直接返回的也一样
 */
function syncBodies(ctx: Ctx, fn: FnInfo): FnInfo[] {
  const body = (fn.path.node as any).body;
  let arg: t.Node;
  if (t.isBlockStatement(body)) {
    const last = body.body[body.body.length - 1];
    if (!t.isReturnStatement(last) || !last.argument) return [];
    arg = last.argument;
  } else arg = body;   // (p) => 包装(this, null, function* () { … })
  while (t.isSequenceExpression(arg)) arg = arg.expressions[arg.expressions.length - 1];
  if (!t.isCallExpression(arg) && !t.isNewExpression(arg)) return [];
  const out: FnInfo[] = [];
  let c: t.Node = arg.callee;
  while (t.isSequenceExpression(c)) c = c.expressions[c.expressions.length - 1];
  const key = t.isMemberExpression(c) ? keyOf(c.property, c.computed) : t.isIdentifier(c) ? c.name : null;
  if (t.isMemberExpression(c) && (key === 'apply' || key === 'call') && t.isIdentifier(c.object)) {
    // return n.apply(this, arguments)：n 是 包装(function () { … })
    const b = fn.path.scope.getBinding(c.object.name);
    if (b) {
      const inits: NodePath[] = [];
      if (b.path.isVariableDeclarator() && b.path.node.init) inits.push(b.path.get('init') as unknown as NodePath);
      for (const v of b.constantViolations) if (v.isAssignmentExpression()) inits.push(v.get('right') as unknown as NodePath);
      for (const e of inits) if (e.isCallExpression()) out.push(...fnsOfExpr(ctx, e).filter((x) => x.wrapped).map((x) => x.fn));
    }
    return out.slice(0, 4);
  }
  if (key !== null && LATER_CALLBACK.has(key)) return [];
  for (const a of arg.arguments) if (t.isFunction(a)) { const f = ctx.byNode.get(a); if (f) out.push(f); }
  return out.slice(0, 4);
}

/**
 * 这个名字是不是打包工具的 require：模块函数的参数（function (n, t, r) { … r(88077) … }）；
 * 或者启动代码里那个取模块的函数本身（入口模块和它写在一起时：function r(n) { … return e[n](i, i.exports, r), i.exports; }）
 */
const requireLike = new WeakMap<Binding, boolean>();
function isRequire(b: Binding | undefined | null): boolean {
  if (!b) return false;
  if (b.kind === 'param') return true;
  let got = requireLike.get(b);
  if (got === undefined) {
    got = false;
    const fn = b.path.isFunctionDeclaration() ? b.path : b.path.isVariableDeclarator() && (b.path.get('init') as unknown as NodePath).isFunction() ? (b.path.get('init') as unknown as NodePath) : null;
    if (fn) {
      fn.traverse({
        MemberExpression(p: NodePath<t.MemberExpression>) { if (keyOf(p.node.property, p.node.computed) === 'exports') { got = true; p.stop(); } },
      } as any);
    }
    requireLike.set(b, got);
  }
  return got;
}

/** x 是不是 require(模块号) 取来的模块：var x = r(88077)。是的话给出模块号 */
function requiredModule(b: Binding | undefined | null): string | null {
  if (!b || !b.path.isVariableDeclarator()) return null;
  const direct = (init: t.Node | null | undefined): string | null => {
    if (!t.isCallExpression(init) || !t.isIdentifier(init.callee) || init.arguments.length !== 1) return null;
    const a = init.arguments[0];
    if (!t.isNumericLiteral(a) && !t.isStringLiteral(a)) return null;
    return isRequire(b.path.scope.getBinding(init.callee.name)) ? String(a.value) : null;
  };
  const init = b.path.node.init;
  // 外面套一层转换：var _sign = interop(require("./sign"))
  const mod = direct(init) ?? (t.isCallExpression(init) && init.arguments.length >= 1 ? direct(init.arguments[0]) : null);
  if (mod === null) return null;
  // browserify：模块函数旁边带着依赖表（[function (require, module, exports) { … }, { "./sign": 2 }]），把路径换成模块号
  const fn = b.path.getFunctionParent();
  const arr = fn?.parentPath;
  if (fn && arr?.isArrayExpression() && arr.node.elements.length === 2 && arr.node.elements[0] === fn.node && t.isObjectExpression(arr.node.elements[1])) {
    for (const pr of arr.node.elements[1].properties) {
      if (t.isObjectProperty(pr) && keyOf(pr.key, pr.computed) === mod && (t.isNumericLiteral(pr.value) || t.isStringLiteral(pr.value))) return String(pr.value.value);
    }
  }
  return mod;
}

/** 模块表：模块号 → 模块函数（webpack 的 88077: function (n, t, r) { … }、88077(n, t, r) { … }、数组里的第几项；browserify 的 1: [function, 依赖表]） */
function factoriesOf(ctx: Ctx): Map<string, FnInfo[]> {
  if (ctx.factories) return ctx.factories;
  const m = new Map<string, FnInfo[]>();
  const put = (k: string | null, f: FnInfo): void => { if (k !== null) m.set(k, [...(m.get(k) ?? []), f]); };
  for (const f of ctx.fns) {
    const p = f.path;
    const par = p.parentPath;
    if (p.isObjectMethod()) put(keyOf(p.node.key, p.node.computed), f);
    else if (par?.isObjectProperty() && par.node.value === p.node) put(keyOf(par.node.key, par.node.computed), f);
    else if (par?.isArrayExpression() && (par.node.elements as (t.Node | null)[]).filter((x) => t.isFunction(x)).length >= 2) put(String((par.node.elements as (t.Node | null)[]).indexOf(p.node)), f);
    else if (par?.isArrayExpression() && par.node.elements.length === 2 && par.node.elements[0] === p.node && par.parentPath.isObjectProperty()) {
      // browserify：1: [function (require, module, exports) { … }, { "./sign": 2 }]
      put(keyOf(par.parentPath.node.key, par.parentPath.node.computed), f);
    }
  }
  return (ctx.factories = m);
}

/** 只返回一个值的取值函数（function () { return k; }、() => k）返回的是什么 */
function getterResult(g: NodePath): NodePath | null {
  if (!g.isFunction() || (g.node as any).params.length) return null;
  const body = g.get('body') as unknown as NodePath;
  if (!body.isBlockStatement()) return body;
  const st = body.get('body') as unknown as NodePath[];
  return st.length === 1 && st[0].isReturnStatement() ? (st[0].get('argument') as unknown as NodePath) : null;
}

/** 一个 webpack 模块导出了什么：导出名 → 函数，或者转手导出别的模块的（y.WE，y = r(47836)） */
function wpExportsOf(ctx: Ctx, factory: FnInfo): Map<string, ExportTo> {
  let m = ctx.wpExports.get(factory);
  if (m) return m;
  m = new Map<string, ExportTo>();
  ctx.wpExports.set(factory, m);
  const out = m;
  const to = (e: NodePath | null): ExportTo | null => {
    if (!e || !e.node) return null;
    if (e.isMemberExpression() && t.isIdentifier(e.node.object)) {
      const mod = requiredModule(e.scope.getBinding(e.node.object.name));
      const k = keyOf(e.node.property, e.node.computed);
      if (mod !== null && k !== null) return { module: mod, name: k };
    }
    const fns = fnsOfExpr(ctx, e);
    return fns.length ? { fns } : null;
  };
  // 模块函数的参数里哪个是 exports、哪个是 module，各家打包工具顺序不一样（webpack：module, exports, require；browserify：require, module, exports；
  // esbuild：exports, module），压缩后名字也没了：直接写在模块函数里的 参数.名字 = 函数、参数.exports = … 都按导出算
  const params = new Set<string>(((factory.path.node as any).params as t.Node[]).filter((x) => t.isIdentifier(x)).map((x) => (x as t.Identifier).name));
  const isModule = (o: t.Node): boolean => t.isIdentifier(o) && (params.has(o.name) || o.name === 'module');
  const isExports = (o: t.Node): boolean => {
    if (t.isIdentifier(o)) return params.has(o.name) || o.name === 'exports';
    return t.isMemberExpression(o) && keyOf(o.property, o.computed) === 'exports' && isModule(o.object);
  };
  factory.path.traverse({
    Function(p: NodePath<t.Function>) { if (!isIife(p)) p.skip(); },
    CallExpression(p: NodePath<t.CallExpression>) {
      const c = p.node.callee;
      const args = p.get('arguments') as unknown as NodePath[];
      const k = t.isMemberExpression(c) ? keyOf(c.property, c.computed) : null;
      if (k === 'd' && args.length === 2 && args[1].isObjectExpression()) {
        // webpack 5：r.d(t, { 导出名: function () { return k; } })
        for (const pr of args[1].get('properties') as unknown as NodePath[]) {
          const name = pr.isObjectProperty() || pr.isObjectMethod() ? keyOf((pr.node as any).key, (pr.node as any).computed) : null;
          const g = pr.isObjectMethod() ? pr : pr.isObjectProperty() ? (pr.get('value') as unknown as NodePath) : null;
          const x = name !== null && g ? to(getterResult(g)) : null;
          if (x) out.set(name!, x);
        }
      } else if (k === 'd' && args.length === 3 && args[1].isStringLiteral()) {
        // webpack 4：r.d(t, "导出名", function () { return k; })
        const x = to(getterResult(args[2]));
        if (x) out.set((args[1].node as t.StringLiteral).value, x);
      } else if (k === 'defineProperty' && args.length === 3 && args[1].isStringLiteral() && args[2].isObjectExpression()) {
        // Object.defineProperty(t, "导出名", { enumerable: true, get: function () { return k; } })
        for (const pr of args[2].get('properties') as unknown as NodePath[]) {
          if (!(pr.isObjectProperty() || pr.isObjectMethod()) || keyOf((pr.node as any).key, (pr.node as any).computed) !== 'get') continue;
          const x = to(getterResult(pr.isObjectMethod() ? pr : (pr.get('value') as unknown as NodePath)));
          if (x) out.set((args[1].node as t.StringLiteral).value, x);
        }
      }
    },
    AssignmentExpression(p: NodePath<t.AssignmentExpression>) {
      const l = p.node.left;
      if (!t.isMemberExpression(l)) return;
      const k = keyOf(l.property, l.computed);
      const right = p.get('right') as unknown as NodePath;
      if (k !== null && k !== 'exports' && isExports(l.object)) { const x = to(right); if (x) out.set(k, x); return; }
      // n.exports = { 导出名: k, … }；n.exports = k
      if (k === 'exports' && isModule(l.object)) {
        if (right.isObjectExpression()) {
          for (const pr of right.get('properties') as unknown as NodePath[]) {
            const name = pr.isObjectProperty() || pr.isObjectMethod() ? keyOf((pr.node as any).key, (pr.node as any).computed) : null;
            const x = name === null ? null : pr.isObjectMethod() ? to(pr) : to(pr.get('value') as unknown as NodePath);
            if (x) out.set(name!, x);
          }
        } else { const x = to(right); if (x) out.set('default', x); }
      }
    },
  } as any);
  return out;
}

/** 脚本自己（ES 模块）导出了什么：export function k、export { k as x }、export default、export { x } from "./b.js"、export * from */
function esmExportsOf(ctx: Ctx): Map<string, ExportTo> {
  if (ctx.esm) return ctx.esm;
  const m = new Map<string, ExportTo>();
  ctx.esm = m;
  const prog = programOf(ctx);
  if (!prog) return m;
  const fnsOfName = (scope: any, name: string): Fn[] => { const b = scope.getBinding(name); return b ? fnsOfBinding(ctx, b) : []; };
  for (const st of prog.get('body') as unknown as NodePath[]) {
    if (st.isExportAllDeclaration()) { ctx.esmStars.push(st.node.source.value); continue; }
    if (st.isExportDefaultDeclaration()) {
      const d = st.get('declaration') as unknown as NodePath;
      const fns = fnsOfExpr(ctx, d);
      if (fns.length) m.set('default', { fns });
      continue;
    }
    if (!st.isExportNamedDeclaration()) continue;
    const src = st.node.source?.value;
    for (const sp of st.node.specifiers) {
      if (!t.isExportSpecifier(sp)) continue;
      const exported = t.isIdentifier(sp.exported) ? sp.exported.name : sp.exported.value;
      if (src !== undefined) m.set(exported, { source: src, name: sp.local.name });
      else { const fns = fnsOfName(st.scope, sp.local.name); if (fns.length) m.set(exported, { fns }); }
    }
    const d = st.node.declaration;
    if (t.isFunctionDeclaration(d) && d.id) { const f = ctx.byNode.get(d); if (f) m.set(d.id.name, { fns: [{ fn: f, wrapped: false }] }); }
    else if (t.isVariableDeclaration(d)) for (const dc of d.declarations) if (t.isIdentifier(dc.id)) { const fns = fnsOfName(st.scope, dc.id.name); if (fns.length) m.set(dc.id.name, { fns }); }
  }
  return m;
}

/** 一处对函数名的引用是不是在给它起别名（导出）：是的话给出别名。只在按名字对的时候用 */
function aliasAt(ref: NodePath): string | null {
  const par = ref.parentPath;
  if (!par) return null;
  if (par.isAssignmentExpression() && par.node.right === ref.node && t.isMemberExpression(par.node.left)) return keyOf(par.node.left.property, par.node.left.computed);
  if (par.isObjectProperty() && par.node.value === ref.node && !par.parentPath.isObjectPattern()) return keyOf(par.node.key, par.node.computed);
  if (par.isExportSpecifier() && par.node.local === ref.node) return t.isIdentifier(par.node.exported) ? par.node.exported.name : par.node.exported.value;
  return null;
}

/** 函数名的声明（function k、var k = function、k = function）；赋给成员、写在对象里的函数没有 */
function ownBinding(fn: FnInfo): Binding | null {
  const p = fn.path;
  const par = p.parentPath;
  let id: string | null = null;
  if (p.isFunctionDeclaration() && p.node.id) id = p.node.id.name;
  else if (par?.isVariableDeclarator() && par.node.init === p.node && t.isIdentifier(par.node.id)) id = par.node.id.name;
  else if (par?.isAssignmentExpression() && par.node.right === p.node && t.isIdentifier(par.node.left)) id = par.node.left.name;
  return id && par ? par.scope.getBinding(id) ?? null : null;
}

/** 按名字找函数用的索引：自己的名字、别名；global：别的脚本直接按名字调得到（顶层的声明、赋给成员的） */
function namedOf(ctx: Ctx): Map<string, FnInfo[]> {
  if (ctx.named) return ctx.named;
  const m = new Map<string, FnInfo[]>();
  const put = (k: string, f: FnInfo): void => { if (k.length >= 3) { const l = m.get(k) ?? []; if (!l.includes(f)) { l.push(f); m.set(k, l); } } };
  for (const f of ctx.fns) {
    const name = displayNameShallow(f);
    if (name) put(name, f);
    const b = ownBinding(f);
    if (b) for (const ref of b.referencePaths) { const a = aliasAt(ref); if (a) put(a, f); }
  }
  return (ctx.named = m);
}
/** 函数自己的名字（编译后的类 { key: "sign", value: function () { … } } 取 key） */
function displayNameShallow(f: FnInfo): string {
  const pp = f.path.parentPath;
  if (pp?.isObjectProperty() && keyOf(pp.node.key, pp.node.computed) === 'value' && pp.parentPath.isObjectExpression()) {
    const k = (pp.parentPath.node.properties as t.Node[]).find((x) => t.isObjectProperty(x) && keyOf(x.key, x.computed) === 'key' && t.isStringLiteral(x.value)) as t.ObjectProperty | undefined;
    if (k) return (k.value as t.StringLiteral).value;
  }
  return f.name;
}

/** 这个脚本是 ES 模块（有 import / export）：顶层的声明别的脚本按名字调不到 */
function isModuleScript(ctx: Ctx): boolean {
  const prog = programOf(ctx);
  return !!prog && ((prog.node as t.Program).body as t.Node[]).some((s) => t.isImportDeclaration(s) || t.isExportDeclaration(s));
}

/** X.prototype.名字 = function 的索引（键是 "X.prototype.名字"） */
function protoOf(ctx: Ctx): Map<string, FnInfo[]> {
  if (ctx.proto) return ctx.proto;
  const m = new Map<string, FnInfo[]>();
  for (const f of ctx.fns) {
    const par = f.path.parentPath;
    if (!par?.isAssignmentExpression() || par.node.right !== f.path.node || !t.isMemberExpression(par.node.left)) continue;
    const k = keyOf(par.node.left.property, par.node.left.computed);
    if (k === null) continue;
    const key = calleeText(par.node.left.object) + '.' + k;
    m.set(key, [...(m.get(key) ?? []), f]);
  }
  return (ctx.proto = m);
}

/** 对象字面量 / 类 / 编译后的类里名叫 name 的那个函数 */
function memberFn(ctx: Ctx, holder: NodePath, name: string): FnInfo[] {
  const out: FnInfo[] = [];
  const add = (n: t.Node | null | undefined): void => { const f = n ? ctx.byNode.get(n) : undefined; if (f) out.push(f); };
  if (holder.isObjectExpression()) {
    for (const pr of holder.node.properties) {
      if (t.isObjectMethod(pr) && keyOf(pr.key, pr.computed) === name) add(pr);
      else if (t.isObjectProperty(pr) && keyOf(pr.key, pr.computed) === name) add(pr.value);
    }
  } else if (holder.isClassBody()) {
    for (const mth of holder.node.body) {
      if ((t.isClassMethod(mth) || t.isClassPrivateMethod(mth)) && t.isIdentifier(mth.key) && mth.key.name === name) add(mth);
      else if (t.isClassProperty(mth) && keyOf(mth.key, mth.computed) === name) add(mth.value);
    }
  } else if (holder.isArrayExpression()) {
    // 编译后的类：[{ key: "sign", value: function () { … } }, …]
    for (const el of holder.node.elements) {
      if (!t.isObjectExpression(el)) continue;
      const k = el.properties.find((x) => t.isObjectProperty(x) && keyOf(x.key, x.computed) === 'key') as t.ObjectProperty | undefined;
      if (!k || !t.isStringLiteral(k.value) || k.value.value !== name) continue;
      const v = el.properties.find((x) => t.isObjectProperty(x) && keyOf(x.key, x.computed) === 'value') as t.ObjectProperty | undefined;
      add(v?.value);
    }
  }
  return out;
}

/** this.name(…) 调的是谁：调用所在的函数是类的方法、对象里的函数、X.prototype.f = function 时，同一个类 / 对象 / 原型上的那个 */
function siblingMethod(ctx: Ctx, at: NodePath, name: string): { fns: FnInfo[]; exact: boolean } {
  let m = at.getFunctionParent() as NodePath<t.Function> | null;
  while (m && m.isArrowFunctionExpression()) m = m.getFunctionParent() as NodePath<t.Function> | null;
  if (!m) return { fns: [], exact: false };
  const par = m.parentPath;
  if (m.isClassMethod() || m.isClassPrivateMethod()) return { fns: par ? memberFn(ctx, par, name) : [], exact: true };
  if (m.isObjectMethod()) return { fns: par ? memberFn(ctx, par, name) : [], exact: true };
  if (par?.isObjectProperty() && par.node.value === m.node) {
    const obj = par.parentPath;
    // 编译后的类的一项 { key, value }：到外面的数组里找
    if (keyOf(par.node.key, par.node.computed) === 'value' && obj.parentPath?.isArrayExpression()) return { fns: memberFn(ctx, obj.parentPath, name), exact: true };
    return { fns: memberFn(ctx, obj, name), exact: true };
  }
  if (par?.isClassProperty()) return { fns: par.parentPath ? memberFn(ctx, par.parentPath, name) : [], exact: true };
  if (par?.isAssignmentExpression() && par.node.right === m.node && t.isMemberExpression(par.node.left)) {
    return { fns: protoOf(ctx).get(calleeText(par.node.left.object) + '.' + name) ?? [], exact: false };
  }
  return { fns: [], exact: false };
}

/** callback：这个函数是传给谁的回调（当场执行的那些：forEach、new Promise…） */
interface Target { ctx: Ctx; fn: FnInfo; exact: boolean; sync: boolean; callback?: string }

/** 按调用栈给多个脚本里的写入位置分类（见上面的说明）。related[i] 是 scripts[i] 的写入位置，各自排好了先后 */
export function relateAcrossScripts(scripts: ProvScript[]): { related: RelatedWriter[][]; wanted: WantedTarget[]; globals: string[] } {
  const ctxs = scripts.map(makeCtx);
  const ctxOfFn = new Map<FnInfo, Ctx>();
  for (const c of ctxs) for (const f of c.fns) ctxOfFn.set(f, c);
  const wanted = new Map<string, WantedTarget>();
  /** 调用栈上的函数在发请求之前调用的全局函数里，给出的脚本里找不到定义的（名字 → 隔了几层调用） */
  const unresolved = new Map<string, number>();
  const noteUnresolved = (site: Site, targets: Target[], depth: number): void => {
    if (targets.length) return;
    const g = globalCallee(site);
    if (g && (unresolved.get(g) ?? 99) > depth) unresolved.set(g, depth);
  };
  const baseName = (u: string): string => u.replace(/[?#].*$/, '').replace(/^.*[\\/]/, '');

  /**
   * 按名字找：太短的、重名太多的不算，找到的是静态推断。
   * globalOnly：调用处这个名字没有声明（别的脚本里的全局函数）——给出的脚本里只有一处在顶层声明了这个名字时，就是它
   */
  const byName = (name: string, globalOnly: boolean): Target[] => {
    if (name.length < 3) return [];
    const out: Target[] = [];
    const tops: Target[] = [];
    for (const c of ctxs) {
      for (const f of namedOf(c).get(name) ?? []) {
        const b = f.name === name ? ownBinding(f) : null;
        if (globalOnly && b && !b.scope.path.isProgram()) continue;
        const top = !!b && b.scope.path.isProgram() && !isModuleScript(c);
        (top ? tops : out).push({ ctx: c, fn: f, exact: false, sync: true });
      }
    }
    if (globalOnly && tops.length === 1) return [{ ...tops[0], exact: true }];
    const all = [...tops, ...out];
    return all.length <= 3 ? all : [];
  };
  const fromExport = (c: Ctx, x: ExportTo | undefined, depth: number): Target[] | null => {
    if (!x) return [];
    if ('fns' in x) return x.fns.map((y) => ({ ctx: c, fn: y.fn, exact: true, sync: !y.wrapped }));
    if ('module' in x) return byModule(x.module, x.name, depth + 1);
    return bySource(x.source, x.name, depth + 1);
  };
  /** webpack：模块号 + 导出名。null：给出的脚本里没有这个模块 */
  const byModule = (mod: string, name: string, depth = 0): Target[] | null => {
    if (depth > 4) return [];
    let found = false;
    const out: Target[] = [];
    for (const c of ctxs) {
      for (const fac of factoriesOf(c).get(mod) ?? []) {
        const ex = wpExportsOf(c, fac);
        if (!ex.size) continue;
        found = true;
        out.push(...(fromExport(c, ex.get(name), depth) ?? []));
      }
    }
    return found ? out : null;
  };
  /** import … from "./x.js"：按文件名找脚本，再按导出名。null：给出的脚本里没有这个文件 */
  const bySource = (source: string, name: string, depth = 0): Target[] | null => {
    if (depth > 4) return [];
    const file = baseName(source);
    const hits = ctxs.filter((c) => c.s.url && baseName(c.s.url) === file);
    if (!hits.length) return null;
    const out: Target[] = [];
    for (const c of hits) {
      const ex = esmExportsOf(c);
      if (ex.has(name)) out.push(...(fromExport(c, ex.get(name), depth) ?? []));
      else for (const star of c.esmStars) out.push(...(bySource(star, name, depth + 1) ?? []));
    }
    return out;
  };

  /** 这一处调用调的是谁 */
  const resolve = (c: Ctx, site: Site): { targets: Target[]; name: string } => {
    const p = site.path;
    let callee: t.Node = p.node.callee;
    for (let i = 0; i < 4; i++) {
      if (t.isSequenceExpression(callee)) callee = callee.expressions[callee.expressions.length - 1];
      else if (t.isParenthesizedExpression(callee)) callee = callee.expression;
      else if (t.isCallExpression(callee) && t.isIdentifier(callee.callee, { name: 'Object' }) && callee.arguments.length === 1) callee = callee.arguments[0];
      else if (t.isMemberExpression(callee) && (keyOf(callee.property, callee.computed) === 'call' || keyOf(callee.property, callee.computed) === 'apply')) callee = callee.object;
      else break;
    }
    const local = (fns: FnInfo[], exact = true): Target[] => fns.map((fn) => ({ ctx: c, fn, exact, sync: true }));
    if (t.isFunction(callee)) return { targets: [], name: '' };   // 立即执行的函数：已经算在这一次执行里
    if (t.isIdentifier(callee)) {
      const name = callee.name;
      const b = p.scope.getBinding(name);
      if (!b) return { targets: byName(name, true), name };
      if (b.path.isImportSpecifier() || b.path.isImportDefaultSpecifier()) {
        const src = (b.path.parent as t.ImportDeclaration).source.value;
        const imp = b.path.isImportDefaultSpecifier() ? 'default' : t.isIdentifier(b.path.node.imported) ? b.path.node.imported.name : b.path.node.imported.value;
        const got = bySource(src, imp);
        if (got === null) { wanted.set('i:' + src, { kind: 'import', source: src }); return { targets: byName(imp, false), name: imp }; }
        return { targets: got, name: imp };
      }
      return { targets: fnsOfBinding(c, b).map((y) => ({ ctx: c, fn: y.fn, exact: true, sync: !y.wrapped })), name };
    }
    if (!t.isMemberExpression(callee) && !t.isOptionalMemberExpression(callee)) return { targets: [], name: '' };
    const name = keyOf(callee.property, callee.computed);
    if (name === null) return { targets: [], name: '' };
    let obj: t.Node = callee.object;
    if (t.isIdentifier(obj)) {
      const b = p.scope.getBinding(obj.name);
      const mod = requiredModule(b);
      if (mod !== null) {
        const got = byModule(mod, name);
        if (got !== null) return { targets: got, name };
        wanted.set('w:' + mod, { kind: 'webpack', module: mod });
        return { targets: byName(name, false), name };
      }
      if (b?.path.isImportNamespaceSpecifier()) {
        const src = (b.path.parent as t.ImportDeclaration).source.value;
        const got = bySource(src, name);
        if (got !== null) return { targets: got, name };
        wanted.set('i:' + src, { kind: 'import', source: src });
        return { targets: byName(name, false), name };
      }
      const init = b?.path.isVariableDeclarator() ? (b.path.get('init') as unknown as NodePath) : null;
      // var s = 转换(F()); s.makeSign(…)：F 是打包工具给 CommonJS 模块包的一层，按那个模块的导出名对
      const facs = init ? moduleFactories(c, init) : [];
      if (facs.length) {
        const got = facs.flatMap((fac) => fromExport(c, wpExportsOf(c, fac).get(name), 0) ?? []);
        if (got.length) return { targets: got, name };
      }
      if (init?.isThisExpression()) obj = t.thisExpression();   // var self = this; self.f(…)
      else if (init?.isObjectExpression()) { const fns = memberFn(c, init, name); if (fns.length) return { targets: local(fns), name }; }
      else if (init?.isNewExpression() && t.isIdentifier(init.node.callee)) {
        // var s = new Signer(); s.sign(…)：类的方法，或 Signer.prototype.sign = function
        const cb = init.scope.getBinding(init.node.callee.name);
        const cls = cb?.path.isClassDeclaration() ? cb.path : cb?.path.isVariableDeclarator() && (cb.path.get('init') as unknown as NodePath).isClassExpression() ? (cb.path.get('init') as unknown as NodePath) : null;
        const fns = cls ? memberFn(c, cls.get('body') as unknown as NodePath, name) : [];
        if (fns.length) return { targets: local(fns), name };
        const pr = protoOf(c).get(init.node.callee.name + '.prototype.' + name) ?? [];
        if (pr.length) return { targets: local(pr, false), name };
      }
    }
    if (t.isThisExpression(obj)) {
      const sib = siblingMethod(c, p, name);
      if (sib.fns.length) return { targets: local(sib.fns, sib.exact), name };
    }
    return { targets: byName(name, false), name };
  };

  // ── 调用栈上的每一帧：所在的那一次执行、正在进行的那次调用 ──
  interface Frame { ctx: Ctx; frame: number; offset: number; fn: FnInfo | null; host: FnInfo | null; cur: t.Node | null }
  const frames: Frame[] = [];
  for (const c of ctxs) {
    for (const s of c.s.stack) {
      const fn = innermostFn(c.fns, s.offset);
      const host = hostOf(c, fn);
      let cur: t.Node | null = null;
      for (const site of scanOf(c, host).sites) {
        const n = site.node;
        if (s.offset >= n.start! && s.offset < n.end! && (!cur || n.start! >= cur.start!)) cur = n;
      }
      frames.push({ ctx: c, frame: s.frame, offset: s.offset, fn, host, cur });
    }
  }
  frames.sort((a, b) => a.frame - b.frame);
  /** 这一帧执行到发请求的位置之前：写在前面、已经结束的；以及正在进行的那次调用的参数里的（参数先求值） */
  const before = (f: Frame, start: number, end: number): boolean => {
    if (f.offset >= start && f.offset < end) return false;
    return end <= f.offset || (!!f.cur && start >= f.cur.start! && end <= f.cur.end!);
  };
  const isOnStack = (c: Ctx, host: FnInfo | null): boolean => frames.some((f) => f.ctx === c && f.host === host);

  // ── 调用栈上的函数在发请求之前调用过谁（最多 3 层） ──
  interface Reach { frame: number; exact: boolean; certain: boolean; depth: number; caller: string; callCtx: Ctx; line: number; calledAs: string; through: string[]; callback?: string; score: number }
  const reach = new Map<FnInfo, Reach>();
  const queue: FnInfo[] = [];
  const MAX_DEPTH = 3;
  const offer = (tg: Target, r: Omit<Reach, 'score'>): void => {
    if (isOnStack(tg.ctx, hostOf(tg.ctx, tg.fn))) return;
    const score = (r.certain ? 0 : r.exact ? 1 : 2) * 1e6 + r.depth * 1e4 + r.frame;
    const old = reach.get(tg.fn);
    if (old && old.score <= score) return;
    reach.set(tg.fn, { ...r, score });
    queue.push(tg.fn);
  };
  /** 一处调用带来的目标：被调用的函数；传给当场执行回调的函数（forEach、new Promise）的回调 */
  const targetsAt = (c: Ctx, site: Site): { targets: Target[]; name: string } => {
    const r = resolve(c, site);
    const callee = site.node.callee;
    const key = t.isMemberExpression(callee) ? keyOf(callee.property, callee.computed) : t.isIdentifier(callee) ? callee.name : null;
    if (key !== null && (SYNC_CALLBACK.has(key) || (t.isNewExpression(site.node) && key === 'Promise'))) {
      for (const a of site.node.arguments) {
        const f = t.isFunction(a) ? c.byNode.get(a) : undefined;
        // 回调当场执行，但执行几次（数组是不是空的）不知道：静态推断
        if (f) r.targets.push({ ctx: c, fn: f, exact: true, sync: t.isNewExpression(site.node), callback: calleeText(callee) });
      }
    }
    return r;
  };
  for (const f of frames) {
    const caller = f.fn ? displayName(f.ctx, f.fn) : '';
    for (const site of scanOf(f.ctx, f.host).sites) {
      if (!before(f, site.node.start!, site.node.end!)) continue;
      const { targets, name } = targetsAt(f.ctx, site);
      noteUnresolved(site, targets, 1);
      const sure = site.arms.every((a) => f.offset >= a.start && f.offset <= a.end);
      for (const tg of targets) {
        offer(tg, { frame: f.frame, exact: tg.exact, certain: tg.exact && tg.sync && sure, depth: 1, caller, callCtx: f.ctx, line: site.node.loc?.start.line ?? 0, calledAs: tg.callback ? '' : name, through: [], ...(tg.callback ? { callback: tg.callback } : {}) });
      }
    }
  }
  for (let done = 0; queue.length && done < 400; done++) {
    const fn = queue.shift()!;
    const r = reach.get(fn)!;
    const c = ctxOfFn.get(fn)!;
    // 异步函数编译出来的包装：里面真正的函数体跟着执行
    for (const b of syncBodies(c, fn)) offer({ ctx: c, fn: b, exact: true, sync: true }, { ...r, calledAs: r.depth === 1 ? r.calledAs : '' });
    if (r.depth >= MAX_DEPTH) continue;
    const me = displayName(c, fn) || '(匿名函数)';
    for (const site of scanOf(c, fn).sites) {
      const { targets } = targetsAt(c, site);
      noteUnresolved(site, targets, r.depth + 1);
      for (const tg of targets) {
        if (tg.fn === fn) continue;
        offer(tg, { ...r, exact: r.exact && tg.exact, certain: r.certain && tg.exact && tg.sync && site.arms.length === 0, depth: r.depth + 1, calledAs: '', through: [...r.through, me], callback: undefined });
      }
    }
  }

  /**
   * 2026-12-26 用户（mashangpa 第 10 题的 t）：写入在 $.ajaxPrefilter 登记的回调里，只能写成「回调里写入」。jQuery 发每个请求之前都把登记的回调执行一遍：
   * 库里 ajaxPrefilter: 登记(R) 的 R，被调用栈上那一帧（ajax）在发请求之前传给了别的函数去执行，就是它。不看版本、不看压缩后的名字。
   * 确定：页面加载时无条件登记的、不限数据类型的（只有回调一个参数），写入不在分支里、前面也没有 return，拼好的地址赋回了 config.url
   */
  const registries = new Map<Ctx, { binding: Binding; made: t.Node }[]>();
  const registriesOf = (c: Ctx): { binding: Binding; made: t.Node }[] => {
    let out = registries.get(c);
    if (!out) {
      const list: { binding: Binding; made: t.Node }[] = out = [];
      registries.set(c, out);
      traverseWhere(c.s.ast, (n: any) => n.type === 'ObjectProperty' && keyOf(n.key, n.computed) === 'ajaxPrefilter' && t.isCallExpression(n.value), {
        ObjectProperty(p: NodePath<t.ObjectProperty>) {
          const v = p.node.value, a = t.isCallExpression(v) && v.arguments.length === 1 ? v.arguments[0] : null, b = keyOf(p.node.key, p.node.computed) === 'ajaxPrefilter' && t.isIdentifier(a) ? p.scope.getBinding(a.name) : null;
          if (b) list.push({ binding: b, made: v });
        },
      } as any);
    }
    return out;
  };
  /** 拼好的地址直接赋给了回调第一个参数的 url：config.url = config.url + "&t=" + v、config.url += … */
  const intoConfigUrl = (w: FieldWriter, host: FnInfo): boolean => {
    let q = writerPaths.get(w);
    for (; q?.parentPath && !q.parentPath.isAssignmentExpression(); q = q.parentPath) {
      const par: NodePath = q.parentPath;
      if (!(par.isBinaryExpression({ operator: '+' }) || par.isParenthesizedExpression() || par.isTemplateLiteral() || (par.isLogicalExpression() && q.key === 'left' && par.node.operator !== '&&') || addCall(par)?.known)) return false;
    }
    const set = q?.parentPath, l = set?.isAssignmentExpression() ? set.node.left : null, config = (host.path.node as t.Function).params[0];
    return !!q && q.key === 'right' && /^\+?=$/.test((set!.node as t.AssignmentExpression).operator) && t.isMemberExpression(l) && keyOf(l.property, l.computed) === 'url'
      && t.isIdentifier(l.object) && t.isIdentifier(config) && set!.scope.getBinding(l.object.name)?.identifier === config;
  };
  const prefilterRun = (c: Ctx, w: FieldWriter, host: FnInfo): Pick<RelatedWriter, 'frame' | 'via' | 'certain' | 'hook'> | null => {
    const call = host.path.parentPath, callee = call?.isCallExpression() ? call.node.callee : null;
    if (!call?.isCallExpression() || !t.isMemberExpression(callee) || keyOf(callee.property, callee.computed) !== 'ajaxPrefilter' || !(call.node.arguments as t.Node[]).includes(host.path.node)) return null;
    for (const f of frames) {
      const rs = f.host ? registriesOf(f.ctx) : [];
      const runs = rs.length && scanOf(f.ctx, f.host).sites.some((x) => !rs.some((r) => r.made === x.node) && before(f, x.node.start!, x.node.end!) && x.arms.every((a) => f.offset >= a.start && f.offset <= a.end)
        && x.node.arguments.some((a) => t.isIdentifier(a) && rs.some((r) => r.binding === x.path.scope.getBinding(a.name))));
      if (!runs) continue;
      let early = false;
      host.path.traverse({ Function(p: NodePath) { p.skip(); }, 'ReturnStatement|ThrowStatement'(p: NodePath) { if (p.node.start! < w.start) early = true; } } as any);
      const upper = hostOf(c, (() => { const up = call.getFunctionParent(); return up ? c.byNode.get(up.node) ?? null : null; })());
      const sure = !upper && armsToHost(call).length === 0 && call.node.arguments.length === 1 && w.conds.length === 0 && !w.undecoded && !early && w.fn?.start === host.start && intoConfigUrl(w, host);
      return { frame: f.frame, via: displayName(f.ctx, f.host!) || '(匿名函数)', hook: calleeText(callee), ...(sure ? { certain: true } : {}) };
    }
    return null;
  };

  // ── 写入位置分类 ──
  const related = ctxs.map((c) => {
    const out: RelatedWriter[] = c.s.writers.map((w) => {
      const me = w.fn ? c.fns.find((f) => f.start === w.fn!.start && f.end === w.fn!.end) ?? null : null;
      const host = hostOf(c, me);
      // 同一次执行在调用栈上
      const mine = frames.filter((f) => f.ctx === c && f.host === host);
      if (mine.length) {
        const f = mine[0];
        if (w.start > f.offset && !before(f, w.start, w.end)) return { ...w, role: 'after-call', frame: f.frame };
        const arms = [...w.conds, ...armsAboveIifes(me ? me.path : null)];
        const sure = arms.every((a) => f.offset >= a.start && f.offset <= a.end);
        return { ...w, role: sure ? 'on-stack' : 'branch', frame: f.frame };
      }
      // 调用栈上的函数在发请求之前调用过它（直接，或隔几层）
      const r = (me && reach.get(me)) || (host && reach.get(host)) || null;
      if (r) {
        const mineName = me ? displayName(c, me) : '';
        return {
          ...w, role: 'called-before', frame: r.frame, via: r.caller || '(匿名函数)',
          ...(r.certain ? { certain: true } : {}),
          ...(r.depth === 1 && r.calledAs && r.calledAs !== mineName ? { calledAs: r.calledAs } : {}),
          ...(r.callback ? { callbackOf: r.callback } : {}),
          ...(r.callCtx !== c ? { callScript: r.callCtx.s.label } : {}),
          callLine: r.line,
          ...(r.through.length ? { through: r.through } : {}),
        };
      }
      // 它写的对象被调用栈上的函数在发请求之前用到了
      const obj = writtenObject(w);
      if (obj) {
        let best: { frame: number; via: string } | null = null;
        const take = (frame: number, via: string): void => { if (!best || frame < best.frame) best = { frame, via }; };
        const considerUse = (n: t.Node, up: t.Node | null) => {
          if (n.start == null || n.end == null) return;
          const rf = up ? c.byNode.get(up) ?? null : null;
          const rh = hostOf(c, rf);
          if (rh === host) return;
          for (const f of frames) if (f.ctx === c && f.host === rh && before(f, n.start, n.end)) take(f.frame, f.fn ? displayName(c, f.fn) : '');
          const rr = (rf && reach.get(rf)) || (rh && reach.get(rh));
          if (rr) take(rr.frame, rr.caller);
        };
        if (obj.binding) {
          for (const ref of [...obj.binding.referencePaths, ...obj.binding.constantViolations]) considerUse(ref.node, ref.getFunctionParent()?.node ?? null);
        } else {
          // 全局属性没有 referencePaths，按已核对作用域的 headers 使用点对齐发请求的函数。
          if (w.toHeader) {
            for (const use of headerIndexes.get(c.s.ast)?.uses.get(obj.name) ?? []) considerUse(use.node, use.fn);
          }
          for (const f of frames) {
            if (f.ctx === c && f.host === host) continue;
            if (scanOf(f.ctx, f.host).globals.some((g) => g.name === obj.name && before(f, g.start, g.end))) take(f.frame, f.fn ? displayName(f.ctx, f.fn) : '');
          }
        }
        if (best) return { ...w, role: 'used', frame: (best as { frame: number }).frame, via: (best as { via: string }).via || '(匿名函数)', object: obj.name };
      }
      // 2026-12-04 用户（mashangpa）：「这次的调用栈上没有是什么意思」。真正写请求头 m 的是传给 $[Jms](…) 的请求拦截器：
      // 发请求前先执行、改完配置就返回，请求发出那一刻它已经不在调用栈上。所在函数直接作为参数传给了别的函数时，标成回调
      const run = host ? prefilterRun(c, w, host) : null;
      if (run) return { ...w, role: 'called-before', ...run };
      const cb = host ? callbackOf(host.path) : null;
      if (cb) return { ...w, role: 'callback', frame: null, via: cb };
      return { ...w, role: 'elsewhere', frame: null };
    });
    // 调用栈上最后一次写入：一定执行过的写入里帧号最小（离发请求最近）、同一帧里最靠后。
    // 比它更晚、但在不一定走过的分支里的写入（branch）也可能覆盖它，面板一并列出
    let last: RelatedWriter | null = null;
    for (const w of out) if (w.role === 'on-stack' && (!last || w.frame! < last.frame! || (w.frame === last.frame && w.start > last.start))) last = w;
    if (last) last.role = 'last';
    return out.sort((a, b) => ROLE_ORDER[a.role] - ROLE_ORDER[b.role] || Number(!!b.certain) - Number(!!a.certain) || (a.through?.length ?? 0) - (b.through?.length ?? 0) || (a.frame ?? 99) - (b.frame ?? 99) || b.start - a.start);
  });
  // 隔的层数少的在前，最多 12 个：面板去找定义它们的脚本（别的 <script>、eval 出来的），加进来再分类一次
  const globals = [...unresolved].sort((a, b) => a[1] - b[1]).slice(0, 12).map(([n]) => n);
  return { related, wanted: [...wanted.values()], globals };
}

/**
 * 这个函数是传给谁的回调：直接作参数（x.use(function () { … })），或写在作参数的配置对象里
 * （$.ajaxSetup({ beforeSend: function () { … } })、axios.create({ transformRequest: [function () { … }] })）
 */
function callbackOf(fn: NodePath<t.Function>): string | null {
  const par = fn.parentPath;
  // 传给立即执行的启动函数的（(function (root, factory) { … })(this, function () { 整个库 })）是模块本身，不是回调
  if (par && (par.isCallExpression() || par.isNewExpression()) && (par.node.arguments as t.Node[]).includes(fn.node)) return t.isFunction(par.node.callee) ? null : calleeText(par.node.callee);
  // 配置对象里的一项：{ beforeSend: function () { … } }、{ transformRequest: [function () { … }] }，对象直接作参数。
  // 模块表（{ 88077: function (n, t, r) { … } }、键不是名字的、传给立即执行的启动函数的）不是回调
  let prop: NodePath | null = null;
  if (fn.isObjectMethod()) prop = fn;
  else if (par?.isObjectProperty() && par.node.value === fn.node) prop = par;
  else if (par?.isArrayExpression() && par.parentPath?.isObjectProperty() && par.parentPath.node.value === par.node) prop = par.parentPath;
  if (!prop) return null;
  const key = keyOf((prop.node as any).key, (prop.node as any).computed);
  const obj = prop.parentPath;
  const call = obj?.parentPath;
  if (!key || !/^[A-Za-z_$][\w$]*$/.test(key) || !obj?.isObjectExpression() || !call || !(call.isCallExpression() || call.isNewExpression())) return null;
  if (!(call.node.arguments as t.Node[]).includes(obj.node) || t.isFunction(call.node.callee)) return null;
  return calleeText(call.node.callee) + ' 的 ' + key;
}

/** 只看一个脚本时的写法（按调用栈给写入位置分类，排出先后） */
export function relateWritersToStack(ast: File, writers: FieldWriter[], stack: StackOffset[]): RelatedWriter[] {
  return relateAcrossScripts([{ label: '', ast, stack, writers }]).related[0];
}

/** 这一处写进了哪个对象（名字、声明）：x.sign = … 的 x；h = { sign: … } 的 h；q.append("sign", …) 的 q；url = base + "&sign=" + … 的 url */
function writtenObject(w: FieldWriter): { binding: Binding | null; name: string } | null {
  const p = writerPaths.get(w);
  if (!p) return null;
  let target: t.Node | null = null;
  const n: any = p.node;
  if (w.kind === 'assign') target = n.left.object;
  else if (w.kind === 'append' || w.kind === 'header') target = t.isMemberExpression(n.callee) ? n.callee.object : null;
  else {
    let q: NodePath = p;
    for (let i = 0; i < 16 && q.parentPath; i++) {
      const par = q.parentPath;
      if (par.isVariableDeclarator() && par.node.init === q.node) { target = par.node.id; break; }
      if (par.isAssignmentExpression() && par.node.right === q.node) { target = par.node.left; break; }
      if (par.isCallExpression() && par.node.arguments.length > 1 && par.node.arguments[0] !== q.node && (par.node.arguments as t.Node[]).includes(q.node)) {
        // Object.assign(target, { sign: … })、$.extend(target, { … })
        const k = t.isMemberExpression(par.node.callee) ? keyOf(par.node.callee.property, par.node.callee.computed) : null;
        if (k === 'assign' || k === 'extend' || k === 'merge') { target = par.node.arguments[0]; break; }
      }
      if (par.isStatement() || par.isFunction()) break;
      q = par;
    }
  }
  if (w.toHeader) {
    const ref = headerRef(p, target);
    if (typeof ref === 'string') return { name: ref, binding: null };
  }
  while (target && (t.isMemberExpression(target) || t.isOptionalMemberExpression(target))) target = target.object;
  if (!target || !t.isIdentifier(target)) return null;
  const name = target.name;
  if (name === 'window' || name === 'self' || name === 'globalThis' || name === 'document' || name === 'top' || name === 'parent') return null;
  const binding = p.scope.getBinding(name) ?? null;
  // 函数的参数：别的函数用不到同一个名字，不算
  return binding || name.length >= 3 ? { binding, name } : null;
}

/** 值的形状：长度 + 字符种类 */
export function shapeOf(v: string): string {
  const kind = v === '' ? '空' : /^\d+$/.test(v) ? '数字' : /^[0-9a-f]+$/i.test(v) ? '十六进制' : /^[A-Za-z0-9]+$/.test(v) ? '字母数字'
    : /^[A-Za-z0-9+/]+=*$/.test(v) ? 'base64' : /^[A-Za-z0-9_-]+=*$/.test(v) ? 'base64url' : '其他';
  return '长度 ' + v.length + ' · ' + kind;
}

/** 同一字段在多个请求里的值按形状分组（多的在前）；长度不止一种时可能有不止一条写入路径 */
export function fieldShapes(values: string[]): { shape: string; count: number }[] {
  const m = new Map<string, number>();
  for (const v of values) m.set(shapeOf(v), (m.get(shapeOf(v)) ?? 0) + 1);
  return [...m].map(([shape, count]) => ({ shape, count })).sort((a, b) => b.count - a.count);
}
