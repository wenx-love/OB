/**
 * 页面直接调用的是 crypto-js 自己的函数（2026-12-25 用户，mashangpa 第 7 题 encodeURIComponent(CryptoJS.SHA256(m2 + "xxoo"))：「这两个函数的复现代码还是没有成功」）。
 *
 * V8 的只读检查不让调用 crypto-js 的任何函数（连 enc.Utf8.parse 都不让），所以读不到结果；它又是当参数传的，外面那个函数的输入也读不到。
 * 库的内部也切不出来（SHA256 用到闭包里的 r）。这里把这次调用一层一层拆开：读得到的读值，crypto-js 的、标准内置函数的照原样写成调用，
 * 写成 require('crypto-js') 的代码。
 *
 * 核对：同一段代码在沙箱里用两份库各算一次，npm 的 crypto-js 和页面自己的那个文件。页面自己的先和页面里此刻的 CryptoJS 逐个函数比过文字，
 * 运行时改过的（换了 Base64 的字母表）看得出来。
 */
import * as t from '@babel/types';
import { parseExpression } from '@babel/parser';
import { traverse, generate } from './transforms/_common.js';
import { hexBytes, utf8Text } from './algo-kit.js';
import { BYTES_KEY, valueCode } from './function-export.js';
import { NODE_FORM } from './native-repro.js';
import { CONSTANT, cut } from './repro-code.js';
import { forwardOf } from './selection-eval.js';

export interface Span { start: number; end: number }
/** 一次调用拆成的几层。value：读到的值（JSON，CryptoJS 的对象见 CJS_DATA）；cjs：crypto-js 的函数；std：标准内置函数；mix：a + b、{…}、x.toString() 这些照原样写的，code 比 kids 多一段 */
export type Part =
  | { kind: 'value'; json: string; text: string; span: Span }
  | { kind: 'cjs'; path: string[]; args: Part[]; span: Span }
  | { kind: 'std'; name: string; args: Part[]; span: Span }
  | { kind: 'mix'; code: string[]; kids: Part[]; span: Span };

// ── 在页面里只读执行的几段 ──
const CJS_KEY = '\u0000ob-cjs';
/** (值, CryptoJS) → JSON。WordArray 写成十六进制，CryptoJS.mode.CBC 这些写成名字，别的类实例、函数不收。不能用 for…in：Chrome 的只读检查不让（Node 里的 V8 让，测试看不出来） */
export const CJS_DATA = `(function (x, R) {
  var hex = function (w) { var s = "", i, b; for (i = 0; i < w.sigBytes; i++) { b = (w.words[i >>> 2] >>> (24 - (i % 4) * 8)) & 255; s += (b < 16 ? "0" : "") + b.toString(16); } return s; };
  var words = function (v) { return !!v && typeof v === "object" && Array.isArray(v.words) && typeof v.sigBytes === "number"; };
  var tag = function (kind, v) { var o = {}; o[${JSON.stringify(CJS_KEY)}] = kind; o.v = v; return o; };
  var ref = function (v) { var g = ["mode", "pad", "enc", "format", "algo", "kdf"], i, j, o, k; for (i = 0; R && i < g.length; i++) { o = R[g[i]] || {}; k = Object.keys(o); for (j = 0; j < k.length; j++) if (o[k[j]] === v) return g[i] + "." + k[j]; } return ""; };
  var no = function () { throw new Error("ob-not-data"); };
  if (x === void 0) return "undefined";
  return JSON.stringify([x], function (k, v) {
    var own = this[k], o, n;
    if (typeof v === "symbol" || typeof v === "bigint" || typeof v === "undefined" || typeof v === "number" && !(v - v === 0)) no();
    if (v === null || typeof v !== "object" && typeof v !== "function") { if (own && typeof own === "object") no(); return v; }
    if ((o = ref(v))) return tag("ref", o);
    if (typeof v === "function") no();
    if (words(v)) return tag("words", hex(v));
    if (words(v.ciphertext) && Object.getPrototypeOf(v) !== Object.prototype) { o = tag("cipher", hex(v.ciphertext)); if (words(v.salt)) o.salt = hex(v.salt); return o; }
    n = ArrayBuffer.isView(v) ? v.constructor && v.constructor.name : v instanceof ArrayBuffer ? "ArrayBuffer" : "";
    if (n) { o = {}; o[${JSON.stringify(BYTES_KEY)}] = n; o.v = Array.prototype.slice.call(n === "ArrayBuffer" ? new Uint8Array(v) : v); return o; }
    if (!Array.isArray(v) && Object.getPrototypeOf(v) !== null && Object.getPrototypeOf(Object.getPrototypeOf(v)) !== null) no();
    return v;
  }).slice(1, -1);
})`;
/**
 * CryptoJS 的每一项（SHA256、enc.Base64、algo.AES）→ 里面全部函数的源码、常量连起来的文字：两份一样的，就是同一份代码。
 * _reverseMap 不算：第一次用 Base64.parse 时库自己存的反查表
 */
const CJS_TEXT = `(function (C) {
  var out = {}, items = [];
  Object.keys(C).forEach(function (top) { if (C[top] && typeof C[top] === "object") Object.keys(C[top]).forEach(function (k) { items.push([top + "." + k, C[top][k]]); }); else items.push([top, C[top]]); });
  items.forEach(function (it) {
    var seen = [], s = [];
    (function walk(v) {
      if (typeof v === "function") s.push(Function.prototype.toString.call(v));
      else if (!v || typeof v !== "object") s.push(String(v));
      else if (seen.indexOf(v) >= 0) s.push("~" + seen.indexOf(v));
      else { seen.push(v); Object.keys(v).sort().forEach(function (k) { if (k !== "_reverseMap") { s.push(k); walk(v[k]); } }); }
    })(it[1]);
    out[it[0]] = s.join("\\n");
  });
  return JSON.stringify(out);
})`;
export const cjsTextOf = (root: string): string => CJS_TEXT + '(' + root + ')';
const dataOf = (expr: string, root: string | null): string => CJS_DATA + '(' + expr + ', ' + (root ?? 'null') + ')';
const isRoot = (expr: string): string => '(function (o) { return !!o && !!o.lib && !!o.lib.WordArray && !!o.enc && !!o.algo; })(' + expr + ')';
/** 单独拿出来的 CryptoJS.SHA256：在页面的 CryptoJS 里找是哪一个 */
const namedIn = (expr: string): string => '(function (f) { return typeof CryptoJS === "object" && CryptoJS && typeof f === "function" ? Object.keys(CryptoJS).filter(function (k) { return CryptoJS[k] === f; })[0] || "" : ""; })(' + expr + ')';

// ── 拆 ──
export interface FnInfo {
  /** 是哪一个标准内置函数；不是的 null */
  standard: string | null;
  /** 函数的代码；浏览器自带的空着 */
  source: string;
  at?: { scriptId: string; lineNumber: number; columnNumber: number };
}
export interface PageRead {
  /** 原文的一段换成能执行的写法（已解码的调用换成值） */
  sub(at: Span): string;
  /** 在暂停的帧里只读求值，得到的是纯数据（JSON） */
  json(expr: string): Promise<{ json: string } | { reason: string }>;
  fn(expr: string): Promise<FnInfo | null>;
}
export interface Composed {
  part: Part;
  /** 里面用到 crypto-js 的：页面里它的写法、用到的第一个函数在哪 */
  lib: { root: string; at?: FnInfo['at'] } | null;
}
type Target = { kind: 'cjs'; path: string[]; args: t.Node[] } | { kind: 'std'; name: string; args: t.Node[] } | { kind: 'op'; op: string; args: t.Node[] };

/** 能照原样写在外面的方法：字符串的、WordArray 的，只看自己和参数 */
const METHODS = new Set(['toString', 'toUpperCase', 'toLowerCase', 'slice', 'substring', 'substr', 'trim', 'charAt', 'concat', 'replace', 'padStart', 'padEnd', 'split', 'join', 'reverse', 'clone']);
/** crypto-js 顶层的名字：网站自己加上去的函数不算 */
const HEADS = /^(AES|DES|TripleDES|RC4|RC4Drop|Rabbit|RabbitLegacy|Blowfish|MD5|SHA1|SHA224|SHA256|SHA384|SHA512|SHA3|RIPEMD160|Hmac(MD5|SHA1|SHA224|SHA256|SHA384|SHA512|SHA3|RIPEMD160)|PBKDF2|EvpKDF|enc|lib|format|kdf)$/;
const MAX_KIDS = 60;

const parse = (code: string): t.Expression | null => { try { return parseExpression(code); } catch { return null; } };
const print = (n: t.Node): string => generate(n as any, { comments: false, jsescOption: { minimal: true } }).code;
const keyOf = (m: t.MemberExpression | t.OptionalMemberExpression): string | null => (!m.computed && t.isIdentifier(m.property) ? m.property.name : t.isStringLiteral(m.property) ? m.property.value : null);
const isMember = (n: t.Node | null | undefined): n is t.MemberExpression => t.isMemberExpression(n) || t.isOptionalMemberExpression(n);
const isCall = (n: t.Node | null | undefined): n is t.CallExpression => t.isCallExpression(n) || t.isOptionalCallExpression(n);
const plainArgs = (n: t.CallExpression): boolean => n.arguments.every((a) => t.isExpression(a));
const spanOf = (n: t.Node): Span => ({ start: n.start as number, end: n.end as number });
/** function (a, b) { return a + b; }：混淆器把运算符包成的函数 */
function operatorOf(source: string): { op: string; order: [number, number] } | null {
  if (source.length > 300) return null;
  const e = parse('(' + source + ')') ?? parse('({' + source + '})'), fn = t.isObjectExpression(e) ? e.properties[0] : e;
  if (!(t.isFunctionExpression(fn) || t.isArrowFunctionExpression(fn) || t.isObjectMethod(fn, { kind: 'method' })) || fn.async || fn.generator) return null;
  const st = t.isBlockStatement(fn.body) ? (fn.body.body.length === 1 && t.isReturnStatement(fn.body.body[0]) ? fn.body.body[0].argument : null) : fn.body, names = fn.params.map((p) => (t.isIdentifier(p) ? p.name : ''));
  if (!t.isBinaryExpression(st) || !t.isIdentifier(st.left) || !t.isIdentifier(st.right) || st.left.name === st.right.name) return null;
  const order: [number, number] = [names.indexOf(st.left.name), names.indexOf(st.right.name)];
  return order.includes(-1) || new Set(names).size !== names.length ? null : { op: st.operator, order };
}

/** 有一处读不到、又拆不开 */
class Unread extends Error {}

/**
 * node：选中的这次调用（原文）。call：它实际调用的是谁（经代理函数转发的 O.f(btoa, t)，调用的是 btoa，参数是 t）。
 * 参数里有读不到的时拆开；只读得到值的返回的那一层照样是值。拆不开的写明卡在哪（lib：选中的就是 crypto-js 的函数）
 */
export async function composeCall(page: PageRead, call: { span: Span; callee: string; args: t.Node[]; standard: string | null }): Promise<Composed | { no: string; lib: boolean } | null> {
  let root: string | null = null, at: FnInfo['at'], kids = 0;
  const seen = new Map<string, Promise<string[] | null>>(), known = new Map<t.Node, Promise<Target | null>>();
  /** 被调的是 crypto-js 的函数时，它在 CryptoJS 里的路径 */
  const cjsPath = (callee: string): Promise<string[] | null> => {
    let p = seen.get(callee);
    if (!p) seen.set(callee, p = (async () => {
      let n: t.Node | null = parse(callee);
      const outs: { root: string; path: string[] }[] = [];
      for (const path: string[] = []; isMember(n); ) { const k = keyOf(n); if (k === null) break; path.unshift(k); n = n.object; outs.push({ root: '(' + print(n) + ')', path: [...path] }); }
      const on = outs.length ? await page.json('[' + outs.map((o) => isRoot(o.root)).join(', ') + ']') : null;
      let hit = on && 'json' in on ? outs[(JSON.parse(on.json) as boolean[]).indexOf(true)] ?? null : null;
      if (!hit) { const r = await page.json(namedIn(callee)), k = 'json' in r ? JSON.parse(r.json) as string : ''; if (k) hit = { root: 'CryptoJS', path: [k] }; }
      if (!hit || !HEADS.test(hit.path[0])) return null;
      if (!root) { root = hit.root; at = (await page.fn(callee))?.at; }
      return hit.path;
    })());
    return p;
  };
  const target = (n: t.CallExpression): Promise<Target | null> => {
    let p = known.get(n);
    if (!p) known.set(n, p = (async (): Promise<Target | null> => {
      if (!plainArgs(n)) return null;
      let callee = page.sub(spanOf(n.callee)), args: t.Node[] = [...n.arguments];
      for (let hops = 0; hops < 6; hops++) {
        const path = await cjsPath(callee);
        if (path) return { kind: 'cjs', path, args };
        const f = await page.fn(callee);
        if (!f) return null;
        if (f.standard) return { kind: 'std', name: f.standard, args };
        const op = operatorOf(f.source), to = forwardOf(f.source);
        if (op) return args.length > Math.max(...op.order) ? { kind: 'op', op: op.op, args: op.order.map((i) => args[i]) } : null;
        if (!to || typeof to.callee !== 'number' || [to.callee, ...to.args].some((i) => i >= args.length)) return null;
        callee = page.sub(spanOf(args[to.callee]));
        args = to.args.map((i) => args[i]);
      }
      return null;
    })());
    return p;
  };
  const calls = (n: t.Node): t.CallExpression[] => { const out: t.CallExpression[] = []; const walk = (x: t.Node): void => { if (t.isFunction(x)) return; if (isCall(x)) out.push(x); for (const k of t.VISITOR_KEYS[x.type] ?? []) for (const c of [(x as any)[k]].flat()) if (c) walk(c); }; walk(n); return out; };
  const usesLib = async (n: t.Node): Promise<boolean> => { for (const c of calls(n).slice(0, 40)) if ((await target(c))?.kind === 'cjs') return true; return false; };
  const all = async (list: t.Node[], inLib: boolean): Promise<Part[]> => { const out: Part[] = []; for (const x of list) out.push(await part(x, inLib)); return out; };
  /** 照原样写在外面的一层；不是这几种的 null */
  const mix = async (n: t.Node, inLib: boolean): Promise<Part | null> => {
    const make = async (code: string[], list: t.Node[]): Promise<Part> => ({ kind: 'mix', code, kids: await all(list, inLib), span: spanOf(n) });
    if (t.isBinaryExpression(n) && !/^(in|instanceof|\|>)$/.test(n.operator)) return make(['(', ') ' + n.operator + ' (', ')'], [n.left, n.right]);
    if (t.isUnaryExpression(n) && /^([-+!~]|typeof)$/.test(n.operator)) return make([n.operator + ' (', ')'], [n.argument]);
    if (t.isTemplateLiteral(n)) return make(['`' + n.quasis[0].value.raw + (n.expressions.length ? '${' : '`'), ...n.quasis.slice(1).map((q, i) => '}' + q.value.raw + (i < n.expressions.length - 1 ? '${' : '`'))], n.expressions as t.Expression[]);
    if (t.isArrayExpression(n) && n.elements.length && n.elements.every((x) => t.isExpression(x))) return make(['[(', ...n.elements.slice(1).map(() => '), ('), ')]'], n.elements as t.Expression[]);
    if (t.isObjectExpression(n) && n.properties.length) {
      const keys: string[] = [];
      for (const p of n.properties) {
        if (!t.isObjectProperty(p) || !t.isExpression(p.value)) return null;
        const k = !p.computed && t.isIdentifier(p.key) ? t.stringLiteral(p.key.name) : parse(page.sub(spanOf(p.key)));
        if (!t.isStringLiteral(k)) return null;
        keys.push(JSON.stringify(k.value));
      }
      return make(['{ ' + keys[0] + ': (', ...keys.slice(1).map((k) => '), ' + k + ': ('), ') }'], n.properties.map((p) => (p as t.ObjectProperty).value));
    }
    if (isMember(n)) { const k = memberKey(n); return k && t.isExpression(n.object) ? make(['(', ').' + k], [n.object]) : null; }
    if (!isCall(n) || !plainArgs(n)) return null;
    const to = await target(n);
    if (to?.kind === 'op') return make(['(', ') ' + to.op + ' (', ')'], to.args);
    const k = isMember(n.callee) ? memberKey(n.callee) : null;
    if (!k || !METHODS.has(k)) return null;
    const args = n.arguments as t.Expression[];
    return make(['(', ').' + k + '(' + (args.length ? '(' : ')'), ...args.map((_, i) => (i < args.length - 1 ? '), (' : '))'))], [(n.callee as t.MemberExpression).object, ...args]);
  };
  const memberKey = (m: t.MemberExpression): string | null => { if (!m.computed && t.isIdentifier(m.property)) return m.property.name; const k = m.computed ? parse(page.sub(spanOf(m.property))) : null; return t.isStringLiteral(k) && t.isValidIdentifier(k.value, false) ? k.value : null; };
  async function part(n: t.Node, inLib: boolean): Promise<Part> {
    while (t.isParenthesizedExpression(n)) n = n.expression;
    if (++kids > MAX_KIDS) throw new Unread('这次调用套得太多了');
    const span = spanOf(n), to = isCall(n) ? await target(n) : null, lib = to?.kind === 'cjs' || await usesLib(n);
    if (to?.kind === 'cjs') return { kind: 'cjs', path: to.path, args: await all(to.args, true), span };
    // 里面有 crypto-js 的调用：V8 不会让读，直接拆。传给它的 { iv: …, mode: … } 也拆开写，一项一项看得清楚
    if (lib || (inLib && t.isObjectExpression(n))) { const m = to?.kind === 'std' ? null : await mix(n, inLib); if (m) return m; }
    if (!lib) {
      const text = page.sub(span), brief = cut(tidy(text).replace(/\s+/g, ' '), 80), r = await page.json(dataOf(text, root));
      if ('json' in r) return { kind: 'value', json: JSON.parse(r.json), text, span };
      if (!/副作用/.test(r.reason)) throw new Unread('参数里的 ' + brief + ' 读不到：' + r.reason);
    }
    if (to?.kind === 'std') return { kind: 'std', name: to.name, args: await all(to.args, false), span };
    const m = lib ? null : await mix(n, inLib);
    if (m) return m;
    throw new Unread('参数里的 ' + cut(tidy(page.sub(span)).replace(/\s+/g, ' '), 80) + '：V8 的只读检查不让调用，插件不替页面调用它');
  }
  try {
    const path = call.standard ? null : await cjsPath(call.callee);
    if (path) { const args = await all(call.args, true); return { part: { kind: 'cjs', path, args, span: call.span }, lib: { root: root!, ...(at ? { at } : {}) } }; }
    if (!call.standard) return null;
    const args = await all(call.args, false);
    return { part: { kind: 'std', name: call.standard, args, span: call.span }, lib: root ? { root, ...(at ? { at } : {}) } : null };
  } catch (e) {
    if (e instanceof Unread) return { no: e.message, lib: !call.standard };
    throw e;
  }
}
/** 选中的是页面自己的函数、参数读不到的（md5(CryptoJS.SHA256(x).toString())）：只拆参数，算出来的是参数的数组 */
export const composeArgs = (page: PageRead, args: t.Node[], span: Span): ReturnType<typeof composeCall> => composeCall(page, { span, callee: '', args, standard: 'Array.of' });
/** 算出的参数是不是纯数据（有 WordArray 这些的，写不成页面函数的输入） */
export const plainJson = (json: string): boolean => !json.includes(JSON.stringify(CJS_KEY));

// ── 写 ──
function wordsCode(hex: string): string {
  const bytes = hexBytes(hex), text = bytes && bytes.length ? utf8Text(bytes) : null;
  // eslint-disable-next-line no-control-regex
  return text !== null && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\ufffd]/.test(text) ? 'CryptoJS.enc.Utf8.parse(' + JSON.stringify(text) + ')' : 'CryptoJS.enc.Hex.parse(' + JSON.stringify(hex) + ')';
}
/** CJS_DATA 读到的值写成代码 */
function dataCode(v: any): string {
  if (Array.isArray(v)) return '[' + v.map(dataCode).join(', ') + ']';
  if (!v || typeof v !== 'object') return JSON.stringify(v);
  const kind = v[CJS_KEY];
  if (kind === 'ref') return 'CryptoJS.' + v.v;
  if (kind === 'words') return wordsCode(v.v);
  if (kind === 'cipher') return 'CryptoJS.lib.CipherParams.create({ ciphertext: CryptoJS.enc.Hex.parse(' + JSON.stringify(v.v) + ')' + (v.salt ? ', salt: CryptoJS.enc.Hex.parse(' + JSON.stringify(v.salt) + ')' : '') + ' })';
  if (BYTES_KEY in v) return valueCode(JSON.stringify(v));
  return '{ ' + Object.entries(v).map(([k, x]) => JSON.stringify(k) + ': ' + dataCode(x)).join(', ') + ' }';
}
/** 多余的括号去掉，a["b"] 写成 a.b */
function tidy(code: string): string {
  const e = parse(code);
  if (!e) return code;
  const file = t.file(t.program([t.expressionStatement(e)]));
  traverse(file as any, {
    MemberExpression(p: any) { const k = p.node.property; if (p.node.computed && t.isStringLiteral(k) && t.isValidIdentifier(k.value, false)) { p.node.computed = false; p.node.property = t.identifier(k.value); } },
    ObjectProperty(p: any) { const k = p.node.key; if (!p.node.computed && t.isStringLiteral(k) && t.isValidIdentifier(k.value, false)) p.node.key = t.identifier(k.value); },
    noScope: true,
  } as any);
  t.traverseFast(e, (n) => { delete n.extra?.parenthesized; });
  return generate(e as any, { comments: false, compact: false, concise: true, jsescOption: { minimal: true } }).code;
}
/** expr：在 Node 里的写法；run：在沙箱里跑的（那里没有 Buffer，btoa 就用浏览器自带的） */
export interface Written { decl: { name: string; code: string; text: string }[]; expr: string; run: string }
/** 一层表达式里面的几个，顺序和 Part 的 args、kids 一样 */
function inner(n: t.Node): t.Node[] {
  if (isCall(n)) return [...(isMember(n.callee) ? [n.callee.object] : []), ...n.arguments];
  if (t.isBinaryExpression(n)) return [n.left, n.right];
  if (t.isUnaryExpression(n)) return [n.argument];
  if (t.isTemplateLiteral(n)) return n.expressions;
  if (t.isArrayExpression(n)) return n.elements.filter((x): x is t.Expression => t.isExpression(x));
  if (t.isObjectExpression(n)) return n.properties.map((p) => (t.isObjectProperty(p) ? p.value : p));
  return isMember(n) ? [n.object] : [];
}
/** 右栏里这次调用的写法（right）里，读到的每个值是哪一段：按一层一层的结构对。原文里写死的 W["KjfHo"] 在右栏里的位置对不回来，不能一段一段地映射 */
function shownTexts(part: Part, right: string): Map<Part, string> {
  const out = new Map<Part, string>();
  const walk = (p: Part, n: t.Node): void => {
    if (p.kind === 'value') { out.set(p, right.slice(n.start as number, n.end as number)); return; }
    const kids = p.kind === 'mix' ? p.kids : p.args, on = p.kind === 'mix' ? inner(n) : isCall(n) ? n.arguments : [];
    if (on.length === kids.length) kids.forEach((k, i) => walk(k, on[i]));
  };
  const e = right ? parse(right) : null;
  if (e) walk(part, e);
  return out;
}
/** right：这次调用在右栏里的写法；对不上的那几处照原文写 */
export function writeParts(part: Part, right: string): Written {
  const shown = shownTexts(part, right);
  const decl: Written['decl'] = [], used = new Set(['CryptoJS', 'require', 'module', 'exports', 'console', 'Buffer']);
  const names = new Map<Part, string>();
  const go = (p: Part, node: boolean): string => {
    const all = (list: Part[]): string[] => list.map((x) => go(x, node));
    if (p.kind === 'cjs') return 'CryptoJS.' + p.path.join('.') + '(' + all(p.args).join(', ') + ')';
    if (p.kind === 'std') { const args = all(p.args); return node && args.length && NODE_FORM[p.name] ? NODE_FORM[p.name](args[0]) : p.name + '(' + args.join(', ') + ')'; }
    if (p.kind === 'mix') { const kids = all(p.kids); return p.code.map((c, i) => c + (kids[i] ?? '')).join(''); }
    if (!names.has(p)) names.set(p, leaf(p));
    return names.get(p)!;
  };
  /** 读到的值：写死的、CryptoJS.mode.CBC 这些直接写在调用里，别的起一个常量 */
  const leaf = (p: Extract<Part, { kind: 'value' }>): string => {
    const code = p.json === 'undefined' ? 'undefined' : dataCode(JSON.parse(p.json)), text = shown.get(p) ?? p.text.slice(1, -1).trim(), plain = text.replace(/\s+/g, ' ');
    if ((CONSTANT.test(code) && CONSTANT.test(text)) || /^CryptoJS\.(mode|pad|enc|format|algo|kdf)\.\w+$/.test(code)) return code;
    const same = decl.find((d) => d.code === code && d.text === plain);
    if (same) return same.name;
    const name = t.isValidIdentifier(text) && !used.has(text) ? text : 'arg' + (decl.length + 1);
    used.add(name);
    decl.push({ name, code, text: plain });
    return name;
  };
  return { expr: tidy(go(part, true)), run: go(part, false), decl };
}

// ── 核对 ──
/** 在一个只有这几样的环境里跑库的文件（一个，或者按顺序几个），取出 CryptoJS。webpack 分出来的块只登记模块：只跑里面 crypto-js 的那几个 */
export const LOAD = `(function (sources) {
  var win = { crypto: typeof crypto === "undefined" ? undefined : crypto, Math: Math }, mods = {}, C;
  var chunk = function (more) { for (var k in more) if (typeof more[k] === "function") mods[k] = more[k]; };
  win.webpackJsonp = function (ids, more) { chunk(more); };
  win.webpackJsonp.push = function (x) { chunk(x[1]); };
  var root = new Proxy(win, { has: function (o, k) { return typeof k === "string" && !/^(Object|Array|String|Number|Boolean|Function|Math|Date|RegExp|JSON|Map|Set|WeakMap|WeakSet|Promise|Symbol|Proxy|Reflect|Error|TypeError|RangeError|parseInt|parseFloat|isNaN|isFinite|escape|unescape|encodeURIComponent|decodeURIComponent|encodeURI|decodeURI|undefined|NaN|Infinity|ArrayBuffer|DataView|BigInt|Uint\\w+|Int\\w+|Float\\w+|arguments|__src)$/.test(k); },
    get: function (o, k) { if (k === Symbol.unscopables) return undefined; if (k === "window" || k === "self" || k === "globalThis" || k === "top" || k === "parent") return root; if (typeof k === "string" && /^webpack(Chunk|Jsonp)/.test(k) && !o[k]) { o[k] = []; o[k].push = win.webpackJsonp.push; } return o[k]; } });
  for (var i = 0; i < sources.length; i++) try { new Function("__root", "with (__root) {\\n" + sources[i] + "\\n}").call(root, root); } catch (e) { /* 这个文件单独跑不起来 */ }
  C = win.CryptoJS;
  if (!C) {
    var made = {}, req = function (id) { if (made[id]) return made[id].exports; var m = made[id] = { exports: {}, id: id, loaded: false }; mods[id].call(m.exports, m, m.exports, req); m.loaded = true; return m.exports; };
    req.d = function (e, n, g) { if (typeof n === "string") Object.defineProperty(e, n, { enumerable: true, get: g, configurable: true }); else for (var k in n) Object.defineProperty(e, k, { enumerable: true, get: n[k], configurable: true }); };
    req.r = function () {}; req.o = function (o, k) { return Object.prototype.hasOwnProperty.call(o, k); }; req.g = root; req.nmd = function (m) { return m; };
    req.n = function (m) { var f = function () { return m && m.__esModule ? m.default : m; }; f.a = f; return f; };
    Object.keys(mods).forEach(function (id) { if (!/_createHelper|_createHmacHelper|\\.lib\\.(?:WordArray|BlockCipher|StreamCipher|BlockCipherMode)|WordArray/.test(Function.prototype.toString.call(mods[id]))) return; try { var e = req(id); if (e && e.lib && e.lib.WordArray && e.enc && e.algo) C = e; } catch (x) { /* 不是它 */ } });
  }
  return C && C.lib && C.enc ? C : null;
})`;
export interface CheckRun { ok: boolean; json?: string; text?: string; error?: string }
export interface CheckOut { npm: CheckRun; again: CheckRun; page: CheckRun | null; /** 页面里此刻的和文件里的不一样的那几项；没有比成的 null */ changed: string[] | null; /** 用的是 pages 的第几种 */ from: number }
/** 沙箱里跑的程序（export-run）。pages：页面里 crypto-js 的文件，几种凑法，用第一种跑得起来的；live：cjsTextOf 在页面里读到的 */
export function cjsCheckProgram(w: Written, o: { npm: string | null; pages: string[][]; live: string | null }): string {
  return `(function () {
  var data = ${CJS_DATA}, textOf = ${CJS_TEXT}, load = ${LOAD};
  var run = function (lib) { try { var v = (function (CryptoJS) { ${w.decl.map((d) => 'var ' + d.name + ' = ' + d.code + ';').join(' ')} return (${w.run}); })(lib); return { ok: true, json: data(v, lib), text: String(v) }; } catch (e) { return { ok: false, error: String(e && e.message || e) }; } };
  var npm = ${o.npm === null ? 'null' : 'load([' + JSON.stringify(o.npm) + '])'}, pages = ${JSON.stringify(o.pages)}, live = ${o.live === null ? 'null' : 'JSON.parse(' + JSON.stringify(o.live) + ')'}, page = null, got = null, changed = null, from = 0;
  for (var i = 0; i < pages.length && !(got && got.ok); i++) { page = load(pages[i]); got = page ? run(page) : null; from = i; }
  if (got && live) { var own = JSON.parse(textOf(page)); changed = Object.keys(own).filter(function (k) { return own[k] !== live[k]; }); }
  return JSON.stringify({ npm: run(npm), again: run(npm), page: got, changed: changed, from: from });
})()`;
}

// ── 结论和代码 ──
const DIGEST: Record<string, string> = { MD5: 'MD5', SHA1: 'SHA-1', SHA224: 'SHA-224', SHA256: 'SHA-256', SHA384: 'SHA-384', SHA512: 'SHA-512', SHA3: 'Keccak（crypto-js 里叫 SHA3，和 FIPS 202 的 SHA-3 不同）', RIPEMD160: 'RIPEMD-160' };
const CIPHER: Record<string, string> = { AES: 'AES', DES: 'DES', TripleDES: '3DES', RC4: 'RC4', RC4Drop: 'RC4Drop', Rabbit: 'Rabbit', RabbitLegacy: 'RabbitLegacy', Blowfish: 'Blowfish' };
/** CryptoJS.SHA256 → 标准 SHA-256 */
export function cjsName(path: string[]): string {
  const [a, b] = path, hmac = /^Hmac(\w+)$/.exec(a);
  if (path.length === 1 && DIGEST[a]) return '标准 ' + DIGEST[a];
  if (path.length === 1 && hmac && DIGEST[hmac[1]]) return '标准 HMAC-' + DIGEST[hmac[1]];
  if (path.length === 1 && a === 'PBKDF2') return '标准 PBKDF2';
  if (path.length === 2 && CIPHER[a] && /^(en|de)crypt$/.test(b)) return '标准 ' + CIPHER[a] + (b === 'encrypt' ? ' 加密' : ' 解密');
  return 'crypto-js 的 ' + path.join('.');
}
/** 里面用到的 crypto-js 函数，外面的在前 */
function libCalls(p: Part): string[][] {
  if (p.kind === 'value') return [];
  return [...(p.kind === 'cjs' ? [p.path] : []), ...(p.kind === 'mix' ? p.kids : p.args).flatMap(libCalls)];
}
export interface CjsRepro { lines: { kind: 'ok' | 'bad' | 'warn' | 'info'; text: string }[]; file: { name: string; text: string } }
/**
 * out：cjsCheckProgram 的结果。callText：这次调用在右栏里的写法；pageFiles：页面里 crypto-js 的文件（地址、文件名）；note：断点没有停在这次调用上时的说明。
 * npm 的 crypto-js 里没有它、跑不了的返回 null，照别的办法做
 */
export function cjsRepro(c: { part: Part; written: Written; out: CheckOut; callText: string; callAt: string; pageFiles: { url: string; name: string }[]; note: string }): CjsRepro | null {
  const { part, written: w, out } = c, used = libCalls(part), lib = used.length > 0, std = part.kind === 'std' ? part.name : '';
  if (!out.npm.ok && !(out.page?.ok && lib)) return null;
  const named = lib ? cjsName(used[0]).replace(/^标准.*/, (x) => x + '（crypto-js）') : '', what = std ? '标准内置函数 ' + std + (lib ? '，参数是' + named + '算出的' : '') : named;
  const input = c.note ? '读到的输入' : '断点时这次调用的输入', files = c.pageFiles.map((f) => f.name).join('、') || 'crypto-js';
  const random = out.npm.ok && out.again.json !== out.npm.json, same = !!out.page?.ok && out.page.json === out.npm.json, changed = out.changed?.length ? out.changed : null;
  // 页面自己的库算出来不一样：代码改用页面自己的那个文件
  const ownFile = lib && !random && !!out.page?.ok && !same && !changed;
  const made = ownFile ? out.page! : out.npm, decrypts = part.kind === 'cjs' && part.path[1] === 'decrypt';
  const v: any = made.json === 'undefined' || made.json === undefined ? undefined : JSON.parse(made.json), kind = v && typeof v === 'object' ? v[CJS_KEY] : undefined;
  const plain = kind === 'words' && decrypts ? utf8Text(hexBytes(v.v) ?? new Uint8Array(0)) : null;
  // 出来的是 WordArray、密文对象：打印成看得懂的文字
  const show = kind === 'words' || kind === 'cipher' ? '.toString(' + (plain !== null ? 'CryptoJS.enc.Utf8' : '') + ')' : '';
  const value = plain ?? (kind || typeof v === 'string' ? made.text ?? '' : made.json ?? 'undefined'), shown = kind || typeof v === 'string' ? JSON.stringify(value) : value;
  const lines: CjsRepro['lines'] = c.note ? [{ kind: 'warn', text: c.note }] : [];
  let from = '在本地算出的（没有和页面核对）';
  if (!lib) lines.push({ kind: 'info', text: what + '：用' + input + '，在本地按标准算出 ' + cut(shown, 200) + '。没有和页面核对：V8 的只读检查没让调用它，插件不替页面再调用一次' });
  else if (random) { lines.push({ kind: 'info', text: what + "：写成了 require('crypto-js')。每次带随机数，结果每次都不同，没法和页面算出的逐字比" }); from = '在本地算出的一次（每次都不同）'; }
  else if (changed) lines.push({ kind: 'warn', text: '页面运行的时候改过 CryptoJS 的 ' + changed.slice(0, 5).join('、') + '：代码用的是 npm 的 crypto-js，算出 ' + cut(shown, 120) + '，和页面的可能不一样' });
  else if (ownFile) { lines.push({ kind: 'bad', text: '❌ 不是标准的 crypto-js：' + input + '，页面自己的 ' + files + ' 算出 ' + cut(shown, 120) + '，npm 的 crypto-js ' + (out.npm.ok ? '算出 ' + cut(out.npm.text ?? '', 120) : '报错 ' + cut(out.npm.error ?? '', 80)) + '（改过，或者版本不同、默认参数不同）。代码改用页面自己的文件' }); from = '页面自己的 ' + files + ' 在沙箱里算出的'; }
  else if (same && out.changed) { lines.push({ kind: 'ok', text: '✅ ' + what + '：' + input + '，npm 的 crypto-js 算出的和页面自己的 ' + files + ' 在沙箱里算出的一样' }); from = '页面自己的 ' + files + ' 在沙箱里算出的'; }
  else lines.push({ kind: 'info', text: what + "：写成了 require('crypto-js')，用" + input + '算出 ' + cut(shown, 200) + '。没有和页面核对：' + (same ? '没能读到页面里此刻的 CryptoJS，不知道运行时改过没有' : '页面里的 crypto-js ' + (c.pageFiles.length ? '在 ' + files + ' 里，' : '') + '插件没能把它单独跑起来，不知道它改过没有') });
  const L: string[] = [];
  if (ownFile) {
    for (const f of c.pageFiles) L.push('// 页面自己的 crypto-js 和 npm 的不一样：先把 ' + f.url + ' 存成同一个文件夹里的 ' + f.name);
    L.push("const code = [" + c.pageFiles.map((f) => JSON.stringify(f.name)).join(', ') + "].map((f) => require('fs').readFileSync(__dirname + '/' + f, 'utf8')).join('\\n;');", "const CryptoJS = new Function(code + '\\n;return CryptoJS;')();", '');
  } else if (lib) L.push("const CryptoJS = require('crypto-js');", '');
  if (c.note) L.push('// 注意：' + c.note);
  L.push('// ' + input + '：' + cut(c.callText.replace(/\s+/g, ' '), 160) + (c.callAt ? '（' + c.callAt + '）' : ''));
  for (const d of w.decl) L.push('const ' + d.name + ' = ' + tidy(d.code) + ';' + (d.name !== d.text ? ' // 原文：' + cut(d.text, 80) : ''));
  if (w.decl.length) L.push('');
  L.push('console.log(' + w.expr + show + ');', '// ' + from + '：' + cut(shown, 2000));
  const name = std || (used[0] ?? ['cryptojs']).join('.');
  return { lines, file: { name: name.split('.').slice(-1 - Number(/^(en|de)crypt$|^parse$|^stringify$/.test(name.split('.').pop()!))).join('_') + '.js', text: L.join('\n') + '\n' } };
}
