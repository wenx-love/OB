/**
 * 2026-12-02 路线第 2 项（docs/ROADMAP.md）：字段溯源——请求里的一个字段（sign）是哪里写的，发请求前最后一次写的是哪一处。
 *
 * Skill：references/multi-writer-field-playbook.md——字段名不等于一个算法；每一类写入都要对到发请求时的调用栈，
 * 发出请求的调用栈与实际发出的值比只在源码里找到的候选更可信；同一字段出现两种长度时，说明可能有不止一条写入路径。
 *
 * 这里只做静态的部分：在（还原后的）代码里找所有写这个字段的位置，再按请求发出时的调用栈排出先后：
 *   - 写入所在的函数就在调用栈上、写在调用位置之前：这次一定执行过，离发请求越近（帧号越小、同一帧里越靠后）越晚；
 *   - 所在函数不在调用栈上，但调用栈上的函数在发请求之前调用过它：发请求时它已经执行完返回了。调用的名字对到了它的声明
 *     （同一脚本里的局部函数；或 webpack 模块的导出名：别的文件里 (0, s.xZ)(…)，s = require(88077)，88077 把 k 导出成 xZ），
 *     而且那次调用不在没走到的分支里，就是确定的；只按名字对上的是静态推断；
 *   - 所在函数是传给别的函数的回调（请求拦截器、beforeSend 等）：发请求前执行完就返回了，调用栈上看不到，按回调列出；
 *   - 都不是：这次的调用栈上看不到它（可能是之前调用过、已经返回的函数，也可能是别的请求用的）。
 * 找请求头时只留明确写进请求头的位置（有的话），同名的普通属性不算。
 */
import * as t from '@babel/types';
import type { NodePath, Binding } from '@babel/traverse';
import type { File } from '@babel/types';
import { traverse } from './transforms/_common.js';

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
}

/** 一段成员链 / 名字里出现的标识符和静态键（a.headers["m"] → a headers m），用来看它是不是请求头 */
function namesIn(n: t.Node | null | undefined): string[] {
  const out: string[] = [];
  for (let x: any = n; x; ) {
    if (t.isIdentifier(x)) { out.push(x.name); break; }
    if (t.isMemberExpression(x) || t.isOptionalMemberExpression(x)) {
      const k = keyOf(x.property, x.computed);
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
const isHeaderish = (n: t.Node | null | undefined): boolean => namesIn(n).some((s) => HEADERISH.test(s));

/** 这一处写入明确是写进请求头 */
function writesHeader(kind: WriterKind, p: NodePath): boolean {
  const n: any = p.node;
  if (kind === 'header') return true;
  if (kind === 'assign') return isHeaderish(n.left.object);
  if (kind === 'append') return isHeaderish(n.callee.object);
  if (kind !== 'object-key') return false;
  // 对象字面量的键：这个对象是 headers 的值、赋给名字带 header 的变量或属性、new Headers({…})、传给名字带 header 的函数
  const obj = p.parentPath;
  const host = obj?.parentPath;
  if (!obj || !host) return false;
  const h: any = host.node;
  if (host.isObjectProperty() && h.value === obj.node) { const k = keyOf(h.key, h.computed); return !!k && HEADERISH.test(k); }
  if (host.isAssignmentExpression() && h.right === obj.node) return isHeaderish(h.left);
  if (host.isVariableDeclarator() && h.init === obj.node) return t.isIdentifier(h.id) && HEADERISH.test(h.id.name);
  if ((host.isNewExpression() || host.isCallExpression()) && h.arguments.includes(obj.node)) {
    // Object.assign(x.headers, { m: … })：看第一个参数
    if (namesIn(h.callee).join('.') === 'assign.Object') return isHeaderish(h.arguments[0]);
    return isHeaderish(h.callee);
  }
  return false;
}

/** 从 p 往上到所在函数为止，经过的条件分支 */
function conditionalArms(p: NodePath): { start: number; end: number }[] {
  const out: { start: number; end: number }[] = [];
  for (let q: NodePath | null = p; q && q.parentPath && !q.isFunction(); q = q.parentPath) {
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

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * 代码里所有写字段 field 的位置：对象字面量的键、x.field = …、append / set("field", …)、setRequestHeader("field", …)、
 * 字符串或模板里的 ?field= / &field=。请求头不分大小写（ignoreCase）
 */
export function findFieldWriters(ast: File, code: string, field: string, ignoreCase = false, cookie = false): FieldWriter[] {
  const out: FieldWriter[] = [];
  const seen = new Set<number>();
  const same = (k: string | null): boolean => k !== null && (ignoreCase ? k.toLowerCase() === field.toLowerCase() : k === field);
  const lineText = (pos: number): string => {
    const a = code.lastIndexOf('\n', pos - 1) + 1;
    let b = code.indexOf('\n', pos);
    if (b < 0) b = code.length;
    return code.slice(a, b).trim().slice(0, 160);
  };
  const add = (kind: WriterKind, node: t.Node, p: NodePath): void => {
    if (node.start == null || node.end == null || seen.has(node.start)) return;
    seen.add(node.start);
    const f = p.getFunctionParent() as NodePath<t.Function> | null;
    out.push({
      kind, start: node.start, end: node.end, line: node.loc?.start.line ?? 0, text: lineText(node.start),
      fn: f && f.node.start != null && f.node.end != null ? { start: f.node.start, end: f.node.end, name: fnName(f) } : null,
      conds: conditionalArms(p),
      ...(ignoreCase && !cookie ? { toHeader: writesHeader(kind, p) } : {}),
    });
  };
  // 2026-12-04 用户：「我只要加密的请求头、Cookie……」。Cookie 的写入：document.cookie = "s=" + …（字符串或模板里以 名字= 开头，
  // 或在 ; 之后），以及名字带 cookie 的函数（setCookie("s", …)、Cookies.set("s", …)）。只认这两种，别的同名键不算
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
    traverse(ast, {
      AssignmentExpression(p: NodePath<t.AssignmentExpression>) {
        const l = p.node.left;
        if (t.isMemberExpression(l) && keyOf(l.property, l.computed) === 'cookie' && hasName(p.node.right)) add('cookie', p.node, p);
      },
      CallExpression(p: NodePath<t.CallExpression>) {
        const a0 = p.node.arguments[0];
        if (t.isStringLiteral(a0) && a0.value === field && cookieName(p.node.callee)) add('cookie', p.node, p);
      },
    } as any);
    return out.sort((a, b) => a.start - b.start);
  }
  const inQuery = new RegExp('(^|[?&])' + escapeRe(field) + '=', ignoreCase ? 'i' : '');
  traverse(ast, {
    ObjectProperty(p: NodePath<t.ObjectProperty>) {
      // 解构（const { sign } = x）是读，不是写
      if (p.parentPath.isObjectPattern()) return;
      if (same(keyOf(p.node.key, p.node.computed))) add('object-key', p.node, p);
    },
    AssignmentExpression(p: NodePath<t.AssignmentExpression>) {
      const l = p.node.left;
      if (t.isMemberExpression(l) && same(keyOf(l.property, l.computed))) add('assign', p.node, p);
    },
    CallExpression(p: NodePath<t.CallExpression>) {
      const c = p.node.callee;
      if (!t.isMemberExpression(c)) return;
      const m = keyOf(c.property, c.computed);
      const a0 = p.node.arguments[0];
      if (!t.isStringLiteral(a0)) return;
      if ((m === 'append' || m === 'set') && same(a0.value)) add('append', p.node, p);
      else if (m === 'setRequestHeader' && a0.value.toLowerCase() === field.toLowerCase()) add('header', p.node, p);
    },
    StringLiteral(p: NodePath<t.StringLiteral>) {
      if (inQuery.test(p.node.value)) add('query-string', p.node, p);
    },
    TemplateLiteral(p: NodePath<t.TemplateLiteral>) {
      if (p.node.quasis.some((q) => inQuery.test(q.value.cooked ?? q.value.raw))) add('query-string', p.node, p);
    },
  } as any);
  // 找请求头：有明确写进请求头的，只留这些（同名的普通属性 this.m = …、查询串里的 m= 与请求头无关）；
  // 一处也没有时全部留着，面板说明「只是同名属性」
  if (ignoreCase && out.some((w) => w.toHeader)) return out.filter((w) => w.toHeader).sort((a, b) => a.start - b.start);
  return out.sort((a, b) => a.start - b.start);
}

/** 请求发出时调用栈的一帧在这段代码里的位置（帧号从 0 开始，0 是发出请求的那一帧） */
export interface StackOffset {
  frame: number;
  offset: number;
}

/**
 * last：调用栈上最后一次写入；on-stack：在调用栈上、一定执行过；branch：在调用栈上、但在这次不一定走过的分支里；
 * callback：所在函数是传给别的函数的回调（请求拦截器、beforeSend、事件处理……），发请求前执行完就返回了，调用栈上看不到它
 */
export type WriterRole = 'last' | 'on-stack' | 'branch' | 'called-before' | 'callback' | 'after-call' | 'elsewhere';

export interface RelatedWriter extends FieldWriter {
  role: WriterRole;
  /** 所在函数在调用栈上的帧号（called-before 时是调用它的那一帧） */
  frame: number | null;
  /** called-before：调用它的函数名；callback：接收这个回调的函数（如 axios.interceptors.request.use） */
  via?: string;
  /**
   * called-before：调用的名字对到了这个函数的声明，那次调用也不在没走到的分支里——那一帧执行到发请求的位置之前一定调用过它。
   * 没有这一项的是静态推断（只按名字对上，或那次调用在这次不一定走过的分支里）
   */
  certain?: boolean;
  /** called-before：调用时用的名字和函数名不一样（导出名、别名）时给出 */
  calledAs?: string;
  /** called-before：调用在别的脚本里时，那个脚本（面板给的名字） */
  callScript?: string;
  /** called-before：调用所在的行（从 1 开始；在 callScript 里，没有 callScript 时在本脚本里） */
  callLine?: number;
}

/** 调用栈上的函数在发请求之前发出的一次调用 */
export interface CallBefore {
  /** 发出调用的那一帧 */
  frame: number;
  /** 发出调用的函数的名字（没有时空） */
  caller: string;
  /** 被调用的名字：f(…) 的 f；x.f(…)、(0, x.f)(…)、Object(x.f)(…)、x.f.call(…) 的 f */
  name: string;
  /** 经成员调用（x.f(…)）；false 是直接写名字（f(…)） */
  member: boolean;
  /** f(…) 直接写名字、这个名字在调用所在的脚本里有声明：那是那个脚本自己的函数，别的脚本里的函数不会是它 */
  local: boolean;
  /** x.f(…) 的 x 是 webpack 的 require(模块号) 取来的模块时，这个模块号 */
  module: string | null;
  /** 调用所在的行（从 1 开始） */
  line: number;
  /** 调用所在的条件分支都包含这一帧的位置：那一帧执行到发请求的位置之前它一定执行过 */
  certain: boolean;
  /** 调用所在的脚本（面板填；给别的脚本里的写入位置看） */
  script?: string;
}

const ROLE_ORDER: Record<WriterRole, number> = { last: 0, 'on-stack': 1, branch: 2, 'called-before': 3, callback: 4, 'after-call': 5, elsewhere: 6 };

/** 被调用的函数写成文字（成员链最多 4 段；算出来的键写成 [名字]） */
function calleeText(n: t.Node): string {
  const parts: string[] = [];
  let x: any = n;
  for (let i = 0; x && i < 4; i++) {
    if (t.isIdentifier(x)) { parts.unshift(x.name); x = null; break; }
    if (t.isThisExpression(x)) { parts.unshift('this'); x = null; break; }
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

interface FnInfo { start: number; end: number; name: string; path: NodePath<t.Function> }
/** 一份语法树里的所有函数（同一份语法树只走一遍） */
const fnIndex = new WeakMap<object, FnInfo[]>();
function functionsOf(ast: File): FnInfo[] {
  let fns = fnIndex.get(ast);
  if (!fns) {
    const list: FnInfo[] = [];
    traverse(ast, { Function(p: NodePath<t.Function>) { if (p.node.start != null && p.node.end != null) list.push({ start: p.node.start, end: p.node.end, name: fnName(p), path: p }); } } as any);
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

/** x 是不是 webpack 的 require(模块号) 取来的模块：var x = r(88077)，r 是所在模块函数的参数。是的话给出模块号 */
function requiredModule(p: NodePath, name: string): string | null {
  const b = p.scope.getBinding(name);
  if (!b || !b.path.isVariableDeclarator()) return null;
  const init = b.path.node.init;
  if (!t.isCallExpression(init) || !t.isIdentifier(init.callee) || init.arguments.length !== 1) return null;
  const a = init.arguments[0];
  if (!t.isNumericLiteral(a) && !t.isStringLiteral(a)) return null;
  return b.path.scope.getBinding(init.callee.name)?.kind === 'param' ? String(a.value) : null;
}

/** 本脚本里扫出来的调用：直接写名字的，带上这个名字解析到的声明（没有声明时 null） */
type ScannedCall = CallBefore & { binding?: Binding | null };

/** 被调用的是谁：f(…)、x.f(…)、(0, x.f)(…)、Object(x.f)(…)、f.call(…) / x.f.apply(…) */
function calleeTarget(p: NodePath<t.CallExpression | t.NewExpression>): Pick<ScannedCall, 'name' | 'member' | 'local' | 'module' | 'binding'> | null {
  let c: t.Node = p.node.callee;
  for (let i = 0; i < 4; i++) {
    if (t.isSequenceExpression(c)) c = c.expressions[c.expressions.length - 1];
    else if (t.isParenthesizedExpression(c)) c = c.expression;
    else if (t.isCallExpression(c) && t.isIdentifier(c.callee, { name: 'Object' }) && c.arguments.length === 1) c = c.arguments[0];
    else if (t.isMemberExpression(c) && (keyOf(c.property, c.computed) === 'call' || keyOf(c.property, c.computed) === 'apply')) c = c.object;
    else break;
  }
  if (t.isIdentifier(c)) {
    const b = p.scope.getBinding(c.name) ?? null;
    return { name: c.name, member: false, local: !!b, module: null, binding: b };
  }
  if (t.isMemberExpression(c) || t.isOptionalMemberExpression(c)) {
    const k = keyOf(c.property, c.computed);
    if (k === null) return null;
    return { name: k, member: true, local: false, module: t.isIdentifier(c.object) ? requiredModule(p, c.object.name) : null };
  }
  return null;
}

/**
 * 调用栈上每一帧所在的函数，在这一帧的位置之前直接发出的调用（嵌套函数里的不算）。
 * 「之前」：写在这一帧的位置前面、已经结束的调用；以及这一帧正在进行的那次调用的参数里的调用（参数先求值）
 */
function scanCalls(fns: FnInfo[], stack: StackOffset[]): ScannedCall[] {
  const out: ScannedCall[] = [];
  for (const s of [...stack].sort((a, b) => a.frame - b.frame)) {
    const fn = innermostFn(fns, s.offset);
    if (!fn) continue;
    const calls: NodePath<t.CallExpression | t.NewExpression>[] = [];
    fn.path.traverse({
      Function(p: NodePath<t.Function>) { p.skip(); },
      'CallExpression|NewExpression'(p: NodePath<t.CallExpression | t.NewExpression>) { if (p.node.start != null && p.node.end != null) calls.push(p); },
    } as any);
    // 这一帧正在进行的那次调用：包含这一帧位置的最内层调用
    let cur: t.Node | null = null;
    for (const p of calls) {
      const n = p.node;
      if (s.offset >= n.start! && s.offset < n.end! && (!cur || n.start! >= cur.start!)) cur = n;
    }
    for (const p of calls) {
      const n = p.node;
      // 包含这一帧位置的调用：正在进行的那一次，或者它外面还在等参数的调用，都还没有返回
      if (s.offset >= n.start! && s.offset < n.end!) continue;
      if (!(n.end! <= s.offset || (cur && n.start! >= cur.start! && n.end! <= cur.end!))) continue;
      const tgt = calleeTarget(p);
      if (!tgt) continue;
      out.push({ frame: s.frame, caller: fn.name, ...tgt, line: n.loc?.start.line ?? 0, certain: conditionalArms(p).every((c) => s.offset >= c.start && s.offset <= c.end) });
    }
  }
  return out;
}

/**
 * 调用栈上的函数在发请求之前发出的调用。写入位置在别的脚本里时，拿去对那个脚本里的函数（relateWritersToStack 的 outside）：
 * 2026-12-04 用户（mytokencap 的 code）：「老师已经分析出来就是这里加密的，为什么写发请求时不在调用栈上」。写 code 的函数 k 在 8551-….js，
 * 调用它的是另一个文件 4678-….js 里组装地址的函数（(0, s.xZ)(…)，xZ 是 k 的导出名），调完才去发请求
 */
export function callsBeforeRequest(ast: File, stack: StackOffset[]): CallBefore[] {
  return scanCalls(functionsOf(ast), stack).map(({ binding: _binding, ...c }) => c);
}

/** 一处对函数名的引用是不是在给它起别名（导出）：是的话给出别名 */
function aliasAt(ref: NodePath): string | null {
  const par = ref.parentPath;
  if (!par) return null;
  // x.alias = k
  if (par.isAssignmentExpression() && par.node.right === ref.node && t.isMemberExpression(par.node.left)) return keyOf(par.node.left.property, par.node.left.computed);
  // { alias: k }
  if (par.isObjectProperty() && par.node.value === ref.node && !par.parentPath.isObjectPattern()) return keyOf(par.node.key, par.node.computed);
  // export { k as alias }
  if (par.isExportSpecifier() && par.node.local === ref.node) return t.isIdentifier(par.node.exported) ? par.node.exported.name : par.node.exported.value;
  // 只返回它的取值函数：function () { return k; }、() => k
  let getter: NodePath<t.Function> | null = null;
  if (par.isArrowFunctionExpression() && par.node.body === ref.node && par.node.params.length === 0) getter = par;
  else if (par.isReturnStatement()) {
    const f = par.getFunctionParent() as NodePath<t.Function> | null;
    if (f && f.node.params.length === 0 && t.isBlockStatement(f.node.body) && f.node.body.body.length === 1 && f.node.body.body[0] === par.node) getter = f;
  }
  if (!getter) return null;
  // { alias() { return k; } }、{ get alias() { return k; } }
  if (getter.isObjectMethod()) return keyOf(getter.node.key, getter.node.computed);
  const host = getter.parentPath;
  if (!host) return null;
  if (host.isObjectProperty() && host.node.value === getter.node) {
    // webpack 5：r.d(t, { alias: function () { return k; } })
    const key = keyOf(host.node.key, host.node.computed);
    if (key !== 'get') return key;
    // Object.defineProperty(t, "alias", { enumerable: true, get: function () { return k; } })
    const call = host.parentPath?.parentPath;
    if (call?.isCallExpression() && call.node.arguments[2] === host.parentPath!.node && t.isStringLiteral(call.node.arguments[1])) return call.node.arguments[1].value;
    return null;
  }
  // webpack 4：r.d(t, "alias", function () { return k; })
  if (host.isCallExpression() && host.node.arguments[2] === getter.node && t.isStringLiteral(host.node.arguments[1])) return host.node.arguments[1].value;
  return null;
}

interface FnExports {
  /** 函数名的声明（function k、var k = function、k = function）；赋给成员、写在对象里的函数没有 */
  binding: Binding | null;
  /** 别处引用它时用的别名（导出名） */
  aliases: Set<string>;
  /** 声明它的函数是 webpack 模块表里的一项时，这个模块号（88077: function (n, t, r) { … }，或数组里的第几项） */
  module: string | null;
  /** 声明在脚本顶层（或没有声明）：别的脚本可以直接按名字调用 */
  global: boolean;
}
/** 写入所在的函数怎么被别处调用：声明、别名、所在的模块 */
function exportsOf(fn: FnInfo): FnExports {
  const p = fn.path;
  const par = p.parentPath;
  let id: string | null = null;
  if (p.isFunctionDeclaration() && p.node.id) id = p.node.id.name;
  else if (par?.isVariableDeclarator() && par.node.init === p.node && t.isIdentifier(par.node.id)) id = par.node.id.name;
  else if (par?.isAssignmentExpression() && par.node.right === p.node && t.isIdentifier(par.node.left)) id = par.node.left.name;
  const binding = id && par ? par.scope.getBinding(id) ?? null : null;
  const aliases = new Set<string>();
  let module: string | null = null;
  if (binding) {
    for (const ref of binding.referencePaths) {
      const a = aliasAt(ref);
      if (a) aliases.add(a);
    }
    const host = binding.scope.path;
    const hp = host.parentPath;
    if (host.isObjectMethod()) module = keyOf(host.node.key, host.node.computed);
    else if (host.isFunction() && hp?.isObjectProperty() && hp.node.value === host.node) module = keyOf(hp.node.key, hp.node.computed);
    else if (host.isFunction() && hp?.isArrayExpression()) module = String((hp.node.elements as (t.Node | null)[]).indexOf(host.node));
  }
  return { binding, aliases, module, global: !binding || binding.scope.path.isProgram() };
}

/** 这次调用是不是在调用这个函数：exact 对到了它的声明；name 只是名字相同 */
function hitOf(c: ScannedCall, fn: FnInfo, ex: FnExports, sameScript: boolean): 'exact' | 'name' | null {
  if (c.name !== fn.name && !ex.aliases.has(c.name)) return null;
  if (!c.member) {
    // 直接写名字：本脚本里解析到声明的，声明相同才是它
    if (sameScript && c.binding) return c.binding === ex.binding ? 'exact' : null;
    // 别的脚本里有自己的声明：是那个脚本自己的函数
    if (!sameScript && c.local) return null;
    // 全局名字，只能按名字对。别的脚本里：顶层的函数、或者起了这个别名（window.sign = k）才可能这样调用，太短的名字不算
    if (sameScript) return 'name';
    return (ex.aliases.has(c.name) || ex.global) && c.name.length >= 3 ? 'name' : null;
  }
  // x.f(…)：x 是 require(模块号) 取来的、这个函数所在的模块号也知道时，模块相同而且 f 是它的导出名才是它
  if (c.module !== null && ex.module !== null) return c.module === ex.module && ex.aliases.has(c.name) ? 'exact' : null;
  // 只知道成员名：压缩后的一两个字母（.Z、.e）到处重名，不算
  return c.name.length >= 3 ? 'name' : null;
}

/**
 * 按调用栈给写入位置分类，排出先后（见文件开头）。
 * outside：调用栈上别的脚本里的函数在发请求之前发出的调用（callsBeforeRequest），用来认出「别的文件调用过、已经返回」的写入
 */
export function relateWritersToStack(ast: File, writers: FieldWriter[], stack: StackOffset[], outside: CallBefore[] = []): RelatedWriter[] {
  // 每一帧所在的最内层函数
  const fns = functionsOf(ast);
  const frames = stack.map((s) => ({ ...s, fn: innermostFn(fns, s.offset) }));
  let ownCalls: ScannedCall[] | null = null;
  const exportsCache = new Map<FnInfo, FnExports>();
  const out: RelatedWriter[] = writers.map((w) => {
    const mine = frames.filter((f) => (f.fn ? !!w.fn && f.fn.start === w.fn.start && f.fn.end === w.fn.end : !w.fn)).sort((a, b) => a.frame - b.frame);
    if (mine.length) {
      const f = mine[0];
      if (w.start > f.offset) return { ...w, role: 'after-call', frame: f.frame };
      const certain = w.conds.every((c) => f.offset >= c.start && f.offset <= c.end);
      return { ...w, role: certain ? 'on-stack' : 'branch', frame: f.frame };
    }
    const me = w.fn ? fns.find((f) => f.start === w.fn!.start && f.end === w.fn!.end) : undefined;
    // 调用栈上的函数（本脚本的、别的脚本的）在发请求之前调用过它：对到声明、那次调用又一定执行过的最可信，其次离发请求近的
    if (me) {
      ownCalls ??= scanCalls(fns, stack);
      let ex = exportsCache.get(me);
      if (!ex) exportsCache.set(me, ex = exportsOf(me));
      let best: { c: ScannedCall; sure: boolean; same: boolean; score: number } | null = null;
      const consider = (c: ScannedCall, same: boolean): void => {
        const hit = hitOf(c, me, ex!, same);
        if (!hit) return;
        const sure = hit === 'exact' && c.certain;
        const score = (sure ? 0 : hit === 'exact' ? 1 : c.certain ? 2 : 3) * 1000 + c.frame;
        if (!best || score < best.score) best = { c, sure, same, score };
      };
      for (const c of ownCalls) consider(c, true);
      for (const c of outside) consider(c, false);
      if (best) {
        const { c, sure, same } = best as { c: ScannedCall; sure: boolean; same: boolean };
        return {
          ...w, role: 'called-before', frame: c.frame, via: c.caller || '(匿名函数)',
          ...(sure ? { certain: true } : {}),
          ...(c.name !== me.name ? { calledAs: c.name } : {}),
          ...(same ? {} : { callScript: c.script ?? '' }),
          callLine: c.line,
        };
      }
    }
    // 2026-12-04 用户（mashangpa）：「这次的调用栈上没有是什么意思」。真正写请求头 m 的是传给 $[Jms](…) 的请求拦截器：
    // 发请求前先执行、改完配置就返回，请求发出那一刻它已经不在调用栈上。所在函数直接作为参数传给了别的函数时，标成回调
    const par = me?.path.parentPath;
    if (par && (par.isCallExpression() || par.isNewExpression()) && (par.node.arguments as t.Node[]).includes(me!.path.node)) {
      return { ...w, role: 'callback', frame: null, via: calleeText(par.node.callee) };
    }
    return { ...w, role: 'elsewhere', frame: null };
  });
  // 调用栈上最后一次写入：一定执行过的写入里帧号最小（离发请求最近）、同一帧里最靠后。
  // 比它更晚、但在不一定走过的分支里的写入（branch）也可能覆盖它，面板一并列出
  let last: RelatedWriter | null = null;
  for (const w of out) if (w.role === 'on-stack' && (!last || w.frame! < last.frame! || (w.frame === last.frame && w.start > last.start))) last = w;
  if (last) last.role = 'last';
  return out.sort((a, b) => ROLE_ORDER[a.role] - ROLE_ORDER[b.role] || Number(!!b.certain) - Number(!!a.certain) || (a.frame ?? 99) - (b.frame ?? 99) || b.start - a.start);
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
