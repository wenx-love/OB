/**
 * 2026-12-16 用户（猿人学 match/12）：请求参数 m 在代码里就是 btoa("yuanrenxue" + page)，步骤里却写成「按 UTF-8 转成字节，再 Base64」，
 * 「规则里完全没有出现 btoa」。管线是从各个请求的值搜出来的，只看值分不出 Base64 是谁转的；写这个字段的代码里看得出。
 *
 * 做法（不认网站）：
 *   1. writtenExprs：在写这个字段的地方，把写进去的值拆成几种认得出的写法（字面量、拼接、btoa、encodeURIComponent、先转 UTF-8……），
 *      只赋过一次值的变量、只有一个 return 的函数跟进去；认不出的留成 any，不猜；
 *   2. settleByCode：管线（已经逐字核对过）和这个写法从外往里对着走，管线的一步 Base64 正好对到浏览器自带的 btoa(…)，
 *      而且实参里写死的几段和各个请求这一步的输入都对得上，这一步就是 btoa 做的；
 *   3. replacesBtoa：页面把全局的 btoa 换成了自己的函数时不能说是浏览器自带的（只在没有时才补上的 polyfill 不算，Chrome 里有）。
 * btoa 把收到的每个字符当一个字节，和「按 UTF-8 转成字节」不是一回事：代码里直接交给 btoa 的，这一步改成每个字符一个字节；
 * 先 unescape(encodeURIComponent(x)) 再交给它的才是 UTF-8。
 */
import * as t from '@babel/types';
import type { NodePath, Binding } from '@babel/traverse';
import type { File } from '@babel/types';
import { traverse } from './transforms/_common.js';
import { runPipeline, type IrNode, type IrSample } from './algorithm-ir.js';
import { ASCII_NOTE } from './pipeline-search.js';
import { B64_NOTE } from './btoa-settle.js';
import { keyName, resolveCallee, singleReturn, valueOf } from './uuid-detect.js';

/** 写进去的值在代码里是怎么算的：只拆认得出的几种写法 */
export type WrittenExpr =
  | { k: 'lit'; text: string }
  /** 几段直接连起来（a + b、模板字符串、[a, b].join("x")，连接用的字算成字面量） */
  | { k: 'cat'; parts: WrittenExpr[] }
  /** 浏览器自带的 btoa(of)。at：调用写在代码的哪里；text：原文（截短） */
  | { k: 'btoa'; at: number; text: string; of: WrittenExpr }
  /** 先转成 UTF-8 的字节，每个字节一个字符：unescape(encodeURIComponent(of)) 这几种写法 */
  | { k: 'utf8'; of: WrittenExpr }
  | { k: 'url'; of: WrittenExpr }
  /** 只把 + / = 换掉或去掉：.replace(/\+/g, "-") */
  | { k: 'swap'; of: WrittenExpr }
  /** 按名字认的摘要函数 */
  | { k: 'digest'; of: WrittenExpr }
  /** 认不出的。call：是一次调用（里面做了什么不知道）；不是调用的是变量、参数、成员 */
  | { k: 'any'; call: boolean };

const VAR: WrittenExpr = { k: 'any', call: false };
const CALL: WrittenExpr = { k: 'any', call: true };
const lit = (text: string): WrittenExpr => ({ k: 'lit', text });
const GLOBALS = new Set(['window', 'self', 'globalThis', 'top', 'parent', 'frames']);
const DIGEST_NAME = /^(?:hex_?|b64_?)?(?:md5|sha_?(?:1|224|256|384|512)|sm3|rmd160|ripemd160)$/i;
const MAX_DEPTH = 16;
const MAX_STEPS = 600;
const MAX_LIT = 4096;

/** 函数的参数对到这次调用的实参（跟进函数里面时用） */
type Env = Map<Binding, { p: NodePath; env: Env }>;
interface Ctx { code: string; left: number }

/** 立即执行的函数 (function (window, $) { … })(window, jQuery)：这个参数收到的实参 */
function iifeArg(b: Binding): NodePath | null {
  if (b.kind !== 'param' || b.constantViolations.length) return null;
  const fn = b.scope.path;
  if (!fn.isFunctionExpression() && !fn.isArrowFunctionExpression()) return null;
  const i = fn.node.params.findIndex((x) => t.isIdentifier(x, { name: b.identifier.name }));
  let callee: NodePath = fn, shift = 0;
  const par = fn.parentPath;
  if (par?.isMemberExpression() && par.node.object === fn.node && keyName(par.node.property, par.node.computed) === 'call') { callee = par; shift = 1; }
  const call = callee.parentPath;
  if (i < 0 || !call?.isCallExpression() || call.node.callee !== callee.node) return null;
  return (call.get('arguments') as unknown as NodePath[])[i + shift] ?? null;
}
/** 这里写的是不是全局对象：window、self、globalThis，或者只是它的另一个名字 */
function isGlobalObject(p: NodePath, depth = 0): boolean {
  if (depth > 4 || !p.isIdentifier()) return false;
  const b = p.scope.getBinding(p.node.name);
  if (!b) return GLOBALS.has(p.node.name);
  const v = b.kind === 'param' ? iifeArg(b) : valueOf(p as NodePath<t.Identifier>);
  return !!v && isGlobalObject(v, depth + 1);
}
/** 调用的是哪个全局函数（btoa、window.btoa、self["btoa"]、var b = window.btoa 以后的 b）；页面里自己声明了同名的不算 */
function globalFn(p: NodePath, depth = 0): string | null {
  if (depth > 4) return null;
  if (p.isIdentifier()) {
    const b = p.scope.getBinding(p.node.name);
    if (!b) return p.node.name;
    const v = valueOf(p as NodePath<t.Identifier>);
    return v && (v.isIdentifier() || v.isMemberExpression()) ? globalFn(v, depth + 1) : null;
  }
  if (p.isSequenceExpression()) { const es = p.get('expressions') as unknown as NodePath[]; return globalFn(es[es.length - 1], depth + 1); }
  if (p.isMemberExpression() || p.isOptionalMemberExpression()) return isGlobalObject(p.get('object') as unknown as NodePath) ? keyName(p.node.property, p.node.computed) : null;
  return null;
}

/** 一定是字符串的：+ 的一边是字符串才是拼接，两个数相加不是 */
function isText(p: NodePath, env: Env, depth = 0): boolean {
  if (depth > 6) return false;
  if (p.isStringLiteral() || p.isTemplateLiteral()) return true;
  if (p.isBinaryExpression()) return p.node.operator === '+' && (isText(p.get('left') as unknown as NodePath, env, depth + 1) || isText(p.get('right') as unknown as NodePath, env, depth + 1));
  if (p.isIdentifier()) {
    const b = p.scope.getBinding(p.node.name), got = b && env.get(b);
    if (got) return isText(got.p, got.env, depth + 1);
    const v = valueOf(p as NodePath<t.Identifier>);
    return !!v && isText(v, env, depth + 1);
  }
  if (p.isCallExpression()) {
    const g = globalFn(p.get('callee') as unknown as NodePath);
    if (g && /^(?:btoa|atob|String|escape|unescape|(?:en|de)codeURI(?:Component)?)$/.test(g)) return true;
    const c = p.node.callee, k = t.isMemberExpression(c) ? keyName(c.property, c.computed) : null;
    return !!k && /^(?:toString|join|concat|replace|replaceAll|toUpperCase|toLowerCase|trim|substr|substring|fromCharCode|toFixed)$/.test(k);
  }
  return false;
}
const isConcat = (p: NodePath): p is NodePath<t.CallExpression> => p.isCallExpression() && t.isMemberExpression(p.node.callee) && keyName(p.node.callee.property, p.node.callee.computed) === 'concat';

/** 拼接的各段，照先后 */
function flat(p: NodePath, env: Env, c: Ctx, depth: number): WrittenExpr[] {
  if (p.isTemplateLiteral()) {
    const ex = p.get('expressions') as unknown as NodePath[];
    return p.node.quasis.flatMap((q, i) => [...(q.value.cooked ? [lit(q.value.cooked)] : []), ...(ex[i] ? flat(ex[i], env, c, depth + 1) : [])]);
  }
  if (p.isBinaryExpression() && p.node.operator === '+') {
    // 两个数相加（page + 1）：算出来是多少不知道
    if (!isText(p, env)) return [VAR];
    return [...flat(p.get('left') as unknown as NodePath, env, c, depth + 1), ...flat(p.get('right') as unknown as NodePath, env, c, depth + 1)];
  }
  if (isConcat(p) && isText(p.get('callee.object') as unknown as NodePath, env)) return [p.get('callee.object') as unknown as NodePath, ...(p.get('arguments') as unknown as NodePath[])].flatMap((x) => flat(x, env, c, depth + 1));
  if (p.isNumericLiteral()) return [lit(String(p.node.value))];
  const r = read(p, env, c, depth + 1);
  return r.k === 'cat' ? r.parts : [r];
}
function joined(parts: WrittenExpr[]): WrittenExpr {
  const out: WrittenExpr[] = [];
  for (const x of parts) {
    const last = out[out.length - 1];
    if (x.k === 'lit' && last?.k === 'lit') out[out.length - 1] = lit((last.text + x.text).slice(0, MAX_LIT));
    else out.push(x);
  }
  return out.length === 1 ? out[0] : out.length ? { k: 'cat', parts: out.slice(0, 64) } : lit('');
}

/** 只匹配 + / = 的正则或字符串：换掉、去掉它们是 Base64 的写法，不改内容 */
function onlyB64Chars(n: t.Node | undefined): boolean {
  if (t.isStringLiteral(n)) return /^[+/=]+$/.test(n.value);
  return t.isRegExpLiteral(n) && /[+/=]/.test(n.pattern) && /^(?:\\?[+/=]|\[(?:\\?[+/=])+\]|[+*$^|()?:]|\{\d*,?\d*\})+$/.test(n.pattern);
}
/** 先转成 UTF-8 的字节、每个字节一个字符的几种写法：给出转的是什么 */
function utf8Of(p: NodePath): NodePath | null {
  if (!p.isCallExpression()) return null;
  const args = p.get('arguments') as unknown as NodePath[];
  const g = globalFn(p.get('callee') as unknown as NodePath);
  const encoded = (x: NodePath | undefined): NodePath | null => (x?.isCallExpression() && globalFn(x.get('callee') as unknown as NodePath) === 'encodeURIComponent' ? (x.get('arguments') as unknown as NodePath[])[0] ?? null : null);
  if (g === 'unescape' && args.length === 1) return encoded(args[0]);
  const c = p.node.callee;
  if (!t.isMemberExpression(c)) return null;
  const k = keyName(c.property, c.computed);
  // encodeURIComponent(x).replace(/%([0-9A-F]{2})/g, function (m, h) { return String.fromCharCode("0x" + h) })
  if (k === 'replace' && args.length === 2 && t.isRegExpLiteral(args[0].node) && /^%/.test(args[0].node.pattern) && args[0].node.flags.includes('g') && args[1].isFunction() && /fromCharCode|fromCodePoint/.test(args[1].toString())) {
    return encoded(p.get('callee.object') as unknown as NodePath);
  }
  // String.fromCharCode(...new TextEncoder().encode(x))、String.fromCharCode.apply(null, new TextEncoder().encode(x))
  const bytesOf = (x: NodePath | undefined): NodePath | null => {
    const y = x?.isSpreadElement() ? x.get('argument') as unknown as NodePath : x;
    if (!y?.isCallExpression() || !t.isMemberExpression(y.node.callee) || keyName(y.node.callee.property, y.node.callee.computed) !== 'encode') return null;
    const enc = y.get('callee.object') as unknown as NodePath, made = enc.isIdentifier() ? valueOf(enc as NodePath<t.Identifier>) : enc;
    return made?.isNewExpression() && t.isIdentifier(made.node.callee, { name: 'TextEncoder' }) ? (y.get('arguments') as unknown as NodePath[])[0] ?? null : null;
  };
  const isFrom = (n: t.Node): boolean => t.isMemberExpression(n) && t.isIdentifier(n.object, { name: 'String' }) && keyName(n.property, n.computed) === 'fromCharCode';
  if (isFrom(c) && args.length === 1) return bytesOf(args[0]);
  if (k === 'apply' && isFrom(c.object) && args.length === 2) return bytesOf(args[1]);
  return null;
}
const isEmpty = (n: t.Node): boolean => t.isStringLiteral(n, { value: '' }) || t.isNullLiteral(n) || t.isIdentifier(n, { name: 'undefined' }) || (t.isUnaryExpression(n) && n.operator === 'void');

function read(p: NodePath, env: Env, c: Ctx, depth = 0): WrittenExpr {
  if (depth > MAX_DEPTH || --c.left < 0) return CALL;
  if (p.isStringLiteral()) return lit(p.node.value.slice(0, MAX_LIT));
  if (p.isTemplateLiteral() || p.isBinaryExpression() || isConcat(p)) return joined(flat(p, env, c, depth));
  if (p.isSequenceExpression()) { const es = p.get('expressions') as unknown as NodePath[]; return read(es[es.length - 1], env, c, depth + 1); }
  if (p.isAssignmentExpression()) return p.node.operator === '=' ? read(p.get('right') as unknown as NodePath, env, c, depth + 1) : CALL;
  if (p.isConditionalExpression()) {
    // x ? btoa(x) : ""：发出去的值不是空的，走的就是另一支；两支都有值时不知道走的哪一支
    const a = p.get('consequent') as unknown as NodePath, b = p.get('alternate') as unknown as NodePath;
    return isEmpty(b.node) ? read(a, env, c, depth + 1) : isEmpty(a.node) ? read(b, env, c, depth + 1) : CALL;
  }
  if (p.isLogicalExpression()) return p.node.operator === '&&' ? read(p.get('right') as unknown as NodePath, env, c, depth + 1) : isEmpty(p.node.right) ? read(p.get('left') as unknown as NodePath, env, c, depth + 1) : CALL;
  if (p.isIdentifier()) {
    const b = p.scope.getBinding(p.node.name), got = b && !b.constantViolations.length ? env.get(b) : undefined;
    if (got) return read(got.p, got.env, c, depth + 1);
    const v = valueOf(p as NodePath<t.Identifier>);
    return v ? read(v, env, c, depth + 1) : VAR;
  }
  if (!p.isCallExpression()) return p.isAwaitExpression() || p.isNewExpression() || p.isTaggedTemplateExpression() || p.isOptionalCallExpression() || p.isYieldExpression() ? CALL : VAR;
  const args = p.get('arguments') as unknown as NodePath[];
  const a0 = args[0] && (args[0].isExpression() ? args[0] : null);
  const u8 = utf8Of(p);
  if (u8) return { k: 'utf8', of: read(u8, env, c, depth + 1) };
  const g = globalFn(p.get('callee') as unknown as NodePath);
  if (g && a0) {
    if (g === 'btoa') return { k: 'btoa', at: p.node.start ?? 0, text: snippet(c.code, p.node), of: read(a0, env, c, depth + 1) };
    if (g === 'encodeURIComponent') return { k: 'url', of: read(a0, env, c, depth + 1) };
    if (g === 'String') return read(a0, env, c, depth + 1);
  }
  const callee = p.node.callee;
  const k = t.isMemberExpression(callee) ? keyName(callee.property, callee.computed) : t.isIdentifier(callee) ? callee.name : null;
  if (t.isMemberExpression(callee)) {
    const obj = p.get('callee.object') as unknown as NodePath;
    if (k === 'toString' && !args.length) return read(obj, env, c, depth + 1);
    if ((k === 'replace' || k === 'replaceAll') && args.length === 2 && onlyB64Chars(args[0].node)) return { k: 'swap', of: read(obj, env, c, depth + 1) };
    if (k === 'join' && args.length <= 1 && obj.isArrayExpression() && obj.node.elements.every((x) => t.isExpression(x)) && (!args.length || args[0].isStringLiteral())) {
      const sep = args.length ? (args[0].node as t.StringLiteral).value : ',';
      const els = obj.get('elements') as unknown as NodePath[];
      return joined(els.flatMap((x, i) => [...(i && sep ? [lit(sep)] : []), ...(x.isNumericLiteral() ? [lit(String(x.node.value))] : [read(x, env, c, depth + 1)])]).flatMap((x) => (x.k === 'cat' ? x.parts : [x])));
    }
  }
  // 同一个脚本里的函数、立即执行的函数：只有一个 return 的跟进去，参数对到这次的实参
  const own = p.get('callee') as unknown as NodePath;
  const fp = own.isFunctionExpression() || own.isArrowFunctionExpression() ? own as NodePath<t.Function> : resolveCallee(p as NodePath<t.CallExpression>).fp;
  if (fp && !fp.node.async && !fp.node.generator) {
    const ret = singleReturn(fp);
    if (ret) {
      const inner: Env = new Map(env);
      fp.node.params.forEach((x, i) => {
        const b = t.isIdentifier(x) ? fp.scope.getOwnBinding(x.name) : undefined;
        if (b && args[i]?.isExpression()) inner.set(b, { p: args[i], env });
      });
      const got = read(ret, inner, c, depth + 1);
      if (got.k !== 'any') return got;
    }
  }
  if (k && a0 && DIGEST_NAME.test(k)) return { k: 'digest', of: read(a0, env, c, depth + 1) };
  return CALL;
}
const snippet = (code: string, n: t.Node): string => { const s = code.slice(n.start!, n.end!).replace(/\s+/g, ' '); return s.length > 80 ? s.slice(0, 80) + '…' : s; };

/** 一处写入：field-writers 给的范围 */
export interface WriteSpot { start: number; end: number }
/**
 * 拼在一串里写的（"?page=" + p + "&m=" + btoa(x)、document.cookie = "m=" + v + "; path=/"）：名字后面、到下一个分隔之前的几段
 */
function afterName(parts: WrittenExpr[], name: RegExp, stop: RegExp): WrittenExpr | null {
  for (let i = 0; i < parts.length; i++) {
    const x = parts[i];
    const m = x.k === 'lit' ? name.exec(x.text) : null;
    if (x.k !== 'lit' || !m) continue;
    const out: WrittenExpr[] = [];
    const rest = x.text.slice(m.index + m[0].length), cut = rest.search(stop);
    if (cut >= 0) return lit(rest.slice(0, cut));
    if (rest) out.push(lit(rest));
    for (const y of parts.slice(i + 1)) {
      const end = y.k === 'lit' ? y.text.search(stop) : -1;
      if (y.k === 'lit' && end >= 0) { if (end) out.push(lit(y.text.slice(0, end))); break; }
      out.push(y);
    }
    return joined(out);
  }
  return null;
}
/** 这一段文字所在的整条拼接 */
function wholeConcat(p: NodePath): NodePath {
  let top = p;
  for (;;) {
    const par = top.parentPath;
    if (par?.isBinaryExpression() && par.node.operator === '+') top = par;
    else if (par && isConcat(par) && top.listKey === 'arguments') top = par;
    else if (par?.isMemberExpression() && top.key === 'object' && par.parentPath && isConcat(par.parentPath) && par.key === 'callee') top = par.parentPath;
    else return top;
  }
}
/**
 * 各处写入写进去的值在代码里是怎么算的（spots：field-writers 给的；cookie：找的是 Cookie 的写入）。找不到、写法认不出的给 null
 */
export function writtenExprs(ast: File, code: string, spots: WriteSpot[], field: string, cookie = false): (WrittenExpr | null)[] {
  const keyOf = (s: number | null | undefined, e: number | null | undefined): string => s + ':' + e;
  const want = new Set(spots.map((s) => keyOf(s.start, s.end)));
  const at = new Map<string, NodePath>();
  const visit = (p: NodePath): void => { const k = keyOf(p.node.start, p.node.end); if (want.has(k) && !at.has(k)) at.set(k, p); };
  traverse(ast, { ObjectProperty: visit, AssignmentExpression: visit, CallExpression: visit, StringLiteral: visit, TemplateLiteral: visit } as any);
  const esc = field.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const named = cookie ? new RegExp('(?:^|;\\s*)' + esc + '=') : new RegExp('(?:^|[?&])' + esc + '=');
  const stop = cookie ? /;/ : /[&#]/;
  return spots.map((s) => {
    const w = at.get(keyOf(s.start, s.end));
    if (!w) return null;
    const c: Ctx = { code, left: MAX_STEPS }, env: Env = new Map();
    try {
      if (w.isObjectProperty()) return read(w.get('value') as unknown as NodePath, env, c);
      if (w.isAssignmentExpression()) {
        const right = w.get('right') as unknown as NodePath;
        return cookie ? afterName(flat(right, env, c, 0), named, stop) : read(right, env, c);
      }
      if (w.isCallExpression()) { const v = (w.get('arguments') as unknown as NodePath[])[1]; return v ? read(v, env, c) : null; }
      return afterName(flat(wholeConcat(w), env, c, 0), named, stop);
    } catch { return null; }
  });
}

// ── 和管线对着走 ──
type B64 = Extract<IrNode, { op: 'base64' }>;
/** 实参里写死的几段（照先后）；null：随便什么 */
function pattern(e: WrittenExpr): (string | null)[] {
  if (e.k === 'lit') return [e.text];
  if (e.k === 'cat') return e.parts.flatMap(pattern);
  return [null];
}
/** 这串文字是不是写死的几段按先后夹着别的东西：第一段、最后一段写死时要在开头、结尾 */
function fits(text: string, pat: (string | null)[]): boolean {
  const p: (string | null)[] = [];
  for (const x of pat) { const last = p[p.length - 1]; if (x === null) { if (last !== null || !p.length) p.push(null); } else if (typeof last === 'string') p[p.length - 1] = last + x; else p.push(x); }
  let at = 0, loose = false;
  for (let i = 0; i < p.length; i++) {
    const x = p[i];
    if (x === null) { loose = true; continue; }
    if (!loose) { if (!text.startsWith(x, at)) return false; at += x.length; continue; }
    if (i === p.length - 1) return text.length - x.length >= at && text.endsWith(x);
    const j = text.indexOf(x, at);
    if (j < 0) return false;
    at = j + x.length;
    loose = false;
  }
  return loose || at === text.length;
}
/** 交给 btoa 的这一串里没有认不出的调用：看到的就是它本来的字，btoa 直接一个字符当一个字节 */
const plain = (e: WrittenExpr): boolean => (e.k === 'any' ? !e.call : e.k === 'cat' ? e.parts.every(plain) : e.k !== 'utf8' || plain(e.of));

interface Hit { at: number; text: string; bytes: 'char' | 'utf8' | null; swapped: boolean; lits: number }
/** 拼接的各段：写死的字（连同分隔符）合成一段 */
function irParts(n: Extract<IrNode, { op: 'concat' }>): (string | IrNode)[] {
  const out: (string | IrNode)[] = [];
  const add = (x: string | IrNode): void => { const last = out[out.length - 1]; if (typeof x === 'string') { if (!x) return; if (typeof last === 'string') { out[out.length - 1] = last + x; return; } } out.push(x); };
  n.parts.forEach((p, i) => { if (i) add(n.sep); add(p.op === 'const' ? p.value : p); });
  return out;
}

/** 代码里看出来的：root 是标好的管线（哪几步是 btoa 做的）；calls 是对到的那几次调用；lits：写死的、和各次输入对上了的字有几个 */
export interface CodeSettled { root: IrNode; calls: { at: number; text: string }[]; lits: number }
/**
 * 管线（已经逐字核对过）和写它的代码对着走。where(at)：这次调用写在哪（悬停说明用）。
 * 'other'：最外面那一步 Base64 的位置上是别的调用（里面做了什么不知道）；null：代码里看不出来
 */
export function settleByCode(root: IrNode, samples: IrSample[], clocks: (number | undefined)[], expr: WrittenExpr, where: (at: number) => string = () => ''): CodeSettled | 'other' | null {
  const traces: Map<IrNode, string>[] = [];
  for (let i = 0; i < samples.length; i++) { const r = runPipeline(root, samples[i], { clock: clocks[i] }); if ('error' in r) return null; traces.push(r.trace); }
  if (!traces.length) return null;
  const hits = new Map<IrNode, Hit>();
  const ascii = (n: B64): boolean => traces.every((t) => /^[\x00-\x7f]*$/.test(t.get(n.of) ?? ''));
  let other = false;
  const walk = (n: IrNode, e: WrittenExpr, outer: boolean): void => {
    if (e.k === 'url') { walk(n.op === 'urlencode' ? n.of : n, e.of, outer); return; }
    if (n.op === 'urlencode') { walk(n.of, e, outer); return; }
    if (n.op === 'base64' && !n.table) {
      let x: WrittenExpr = e, swapped = false;
      while (x.k === 'swap') { x = x.of; swapped = true; }
      if (x.k !== 'btoa') { if (outer && x.k === 'any' && x.call) other = true; return; }
      const inner = x.of.k === 'utf8' ? x.of.of : x.of;
      const pat = pattern(inner);
      if (!traces.every((t) => fits(t.get(n.of) ?? '', pat))) return;
      // 代码里先转成 UTF-8，值却是每个字符一个字节的（有不是 ASCII 的字）：不是这一处写的
      if (x.of.k === 'utf8' && !n.utf8 && !ascii(n)) return;
      hits.set(n, { at: x.at, text: x.text, bytes: x.of.k === 'utf8' ? 'utf8' : plain(x.of) ? 'char' : null, swapped, lits: pat.reduce((s, y) => s + (y?.length ?? 0), 0) });
      walk(n.of, inner, false);
      return;
    }
    if (n.op === 'digest' && e.k === 'digest') { walk(n.of, e.of, false); return; }
    if (n.op === 'concat') {
      const a = irParts(n), b = e.k === 'cat' ? e.parts : [e];
      if (a.length !== b.length || !a.every((x, i) => { const y = b[i]; return typeof x === 'string' ? y.k === 'lit' && y.text === x : y.k !== 'lit'; })) return;
      a.forEach((x, i) => { if (typeof x !== 'string') walk(x, b[i], false); });
    }
  };
  walk(root, expr, true);
  if (!hits.size) return other ? 'other' : null;
  const drop = (n: IrNode, gone: (u: string) => boolean): IrNode => {
    if (!('unsure' in n) || !n.unsure?.some(gone)) return n;
    const { unsure, ...rest } = n;
    const left = unsure!.filter((u) => !gone(u));
    return { ...rest, ...(left.length ? { unsure: left } : {}) } as IrNode;
  };
  const mark = (n: B64, h: Hit): IrNode => {
    const of = h.bytes ? drop(rewrite(n.of), (u) => u === ASCII_NOTE) : rewrite(n.of);
    // 字都是 ASCII 时照代码写的：直接交给 btoa 的每个字符一个字节，先转过的是 UTF-8。有别的字时，按哪种转各次的值已经看得出，照管线的
    const utf8 = h.bytes && ascii(n) ? h.bytes === 'utf8' : n.utf8;
    const { utf8By: _u, ...rest } = n;
    const utf8By = !utf8 ? undefined : h.bytes === 'utf8' ? n.utf8By ?? 'code' : n.utf8By;
    const spot = where(h.at);
    // btoa 的写法只有一种（+ /，补 =）：后面没有换过字的，这一页看不出来的写法也就定了
    const styled = !h.swapped && !n.url && n.pad;
    const out: IrNode = { ...rest, utf8, by: 'btoa', ...(utf8By ? { utf8By } : {}), of, ev: '写它的代码里就是这样算的：' + h.text + (spot ? '（' + spot + '）' : '') };
    return styled ? drop(out, (u) => B64_NOTE.test(u)) : out;
  };
  const rewrite = (n: IrNode): IrNode => {
    const h = hits.get(n);
    if (h && n.op === 'base64') return mark(n, h);
    if (n.op === 'concat') { const parts = n.parts.map(rewrite); return parts.every((x, i) => x === n.parts[i]) ? n : { ...n, parts }; }
    if (!('of' in n)) return n;
    const of = rewrite(n.of);
    return of === n.of ? n : ({ ...n, of } as IrNode);
  };
  const all = [...hits.values()];
  return { root: rewrite(root), calls: all.map((h) => ({ at: h.at, text: h.text })), lits: all.reduce((s, h) => s + h.lits, 0) };
}

// ── 页面有没有把 btoa 换掉 ──
const REPLACES = /\bbtoa\b["'`]?\s*\]?\s*=(?![=>])|\bfunction\s+btoa\b|["'`]btoa["'`]\s*,/;
/** 像是给全局的 btoa 赋了值、定义了同名的函数：有的才值得解析了细看。在面板主线程上对每个脚本跑，只看 btoa 前后的一小段 */
export function mayReplaceBtoa(code: string): boolean {
  for (let i = code.indexOf('btoa'); i >= 0; i = code.indexOf('btoa', i + 4)) if (REPLACES.test(code.slice(Math.max(0, i - 24), i + 24))) return true;
  return false;
}
const names = (n: t.Node): boolean => t.isIdentifier(n) ? /^(?:btoa|atob)$/.test(n.name) : (t.isMemberExpression(n) || t.isOptionalMemberExpression(n)) && /^(?:btoa|atob)$/.test(keyName(n.property, n.computed) ?? '');
const undef = (n: t.Node): boolean => isEmpty(n) || t.isStringLiteral(n, { value: 'undefined' });
/** 这个条件说的是「有 btoa」（want = true）还是「没有 btoa」 */
function tells(n: t.Node, want: boolean): boolean {
  if (names(n)) return want;
  if (t.isUnaryExpression(n) && n.operator === '!') return tells(n.argument, !want);
  if (t.isCallExpression(n) && n.arguments.length === 1 && t.isIdentifier(n.callee, { name: 'Boolean' })) return tells(n.arguments[0] as t.Node, want);
  if (t.isBinaryExpression(n)) {
    if (n.operator === 'in') return want && /^(?:btoa|atob)$/.test(t.isStringLiteral(n.left) ? n.left.value : '');
    const eq = n.operator === '==' || n.operator === '===', ne = n.operator === '!=' || n.operator === '!==';
    if (!eq && !ne) return false;
    const side = (x: t.Node): boolean => names(x) || (t.isUnaryExpression(x) && x.operator === 'typeof' && names(x.argument));
    const l = n.left as t.Node, r = n.right, other = side(l) ? r : side(r) ? l : null;
    if (!other) return false;
    return undef(other) ? (eq ? !want : want) : t.isStringLiteral(other, { value: 'function' }) || t.isStringLiteral(other, { value: 'object' }) ? (eq ? want : !want) : false;
  }
  // 「有」：&& 的每一边都是、或者 || 有一边是；「没有」反过来
  if (t.isLogicalExpression(n)) return (n.operator === '&&') === want ? tells(n.left, want) && tells(n.right, want) : tells(n.left, want) || tells(n.right, want);
  return false;
}
/** 只在没有 btoa 时才执行到这里 */
function onlyIfMissing(p: NodePath): boolean {
  for (let x: NodePath = p; x.parentPath; x = x.parentPath) {
    const par = x.parentPath;
    if (par.isIfStatement() || par.isConditionalExpression()) {
      if (x.key === 'consequent' && tells(par.node.test, false)) return true;
      if (x.key === 'alternate' && tells(par.node.test, true)) return true;
    }
    if (par.isLogicalExpression() && x.key === 'right' && tells(par.node.left, par.node.operator !== '&&')) return true;
    // if (window.btoa) return; 写在前面
    if (x.listKey === 'body' && typeof x.key === 'number') {
      const before = (par.node as any).body as t.Statement[];
      if (Array.isArray(before) && before.slice(0, x.key).some((s) => t.isIfStatement(s) && tells(s.test, true) && (t.isReturnStatement(s.consequent) || (t.isBlockStatement(s.consequent) && s.consequent.body.some((y) => t.isReturnStatement(y)))))) return true;
    }
  }
  return false;
}
/** 换上去的就是原来那个：window.btoa = window.btoa || function …、… ? window.btoa : … */
const keepsOwn = (n: t.Node | null | undefined): boolean => !!n && (names(n) || (t.isLogicalExpression(n) && n.operator !== '&&' && tells(n.left, true)) || (t.isConditionalExpression(n) && ((tells(n.test, true) && keepsOwn(n.consequent)) || (tells(n.test, false) && keepsOwn(n.alternate)))));
/** 这个对象可能就是全局对象：window、this、立即执行的函数收到的 window、var root = typeof self … ? self : this */
function maybeGlobal(p: NodePath): boolean {
  if (p.isThisExpression() || isGlobalObject(p)) return true;
  if (!p.isIdentifier()) return false;
  const b = p.scope.getBinding(p.node.name);
  const v = b && (b.kind === 'param' ? iifeArg(b) : valueOf(p as NodePath<t.Identifier>));
  if (!v || v.isObjectExpression() || v.isFunction()) return false;
  let hit = false;
  t.traverseFast(v.node, (n) => { if (t.isThisExpression(n) || (t.isIdentifier(n) && GLOBALS.has(n.name))) hit = true; });
  return hit;
}
/** 这个脚本会不会把页面全局的 btoa 换成自己的（只在没有时才补上的不算：Chrome 里有） */
export function replacesBtoa(ast: File): boolean {
  let hit = false;
  const found = (p: NodePath): void => { if (!onlyIfMissing(p)) { hit = true; p.stop(); } };
  traverse(ast, {
    AssignmentExpression(p: NodePath<t.AssignmentExpression>) {
      const l = p.node.left;
      if (p.node.operator !== '=' || keepsOwn(p.node.right)) return;
      if (t.isIdentifier(l, { name: 'btoa' }) ? !p.scope.getBinding('btoa') : t.isMemberExpression(l) && keyName(l.property, l.computed) === 'btoa' && maybeGlobal(p.get('left.object') as unknown as NodePath)) found(p);
    },
    FunctionDeclaration(p: NodePath<t.FunctionDeclaration>) { if (p.node.id?.name === 'btoa' && p.parentPath.isProgram()) found(p); },
    VariableDeclarator(p: NodePath<t.VariableDeclarator>) {
      if (t.isIdentifier(p.node.id, { name: 'btoa' }) && p.node.init && !keepsOwn(p.node.init) && p.scope.getBinding('btoa')?.scope.path.isProgram()) found(p);
    },
    CallExpression(p: NodePath<t.CallExpression>) {
      const c = p.node.callee, a = p.node.arguments;
      if (t.isMemberExpression(c) && keyName(c.property, c.computed) === 'defineProperty' && t.isStringLiteral(a[1], { value: 'btoa' }) && maybeGlobal((p.get('arguments') as unknown as NodePath[])[0])) found(p);
    },
  } as any);
  return hit;
}
