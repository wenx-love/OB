/**
 * 2026-12-24 用户（「导出这一轮」和「生成采集器」对接：「插件的地方让另一个会话解决」）：面板已经核对出来的签名、响应解密，
 * 写成自己带着算法的 JS 函数，随这一轮导出（round.secret.json 的 analysis）。格式两边商定，写在 collector-repo/docs/插件对接需求.md 第 4 节。
 *
 * 签名有两种来源：
 *   - 管线（algorithm-ir.ts）：这一页 3 个以上请求逐字对上的；
 *   - 重算找到的摘要（field-verdict.ts 的 recomputeDigest）：一个请求上逐字算对，拼法里各段怎么来的记在 Atom.how。
 * 生成的函数：function (url, path, params, time, secret, method)，同步，只用 ECMAScript 自己的对象（那边的 iv8 里 URLSearchParams 不编码、
 * 没有 TextEncoder），时间只从 time 推。签名用到的时间戳、随机数和签名一起返回。
 * 写出来的不直接信：面板拿 checkCode 在沙箱页里把抓到的同一接口的请求全部重算一遍，逐字相同的才导出（settleSigner）。
 * 纯函数，不碰浏览器
 */
import type { IrNode } from './algorithm-ir.js';
import { DIGESTS, hexOf, type ConstSwap, type DigestName } from './algo-kit.js';
import type { CipherHit } from './cipher-search.js';
import type { Atom, AtomHow, DigestMatch } from './field-verdict.js';
import { CIPHER_FN, DIGEST_FN, runtimeFor } from './sign-runtime.js';

export type SignAt = 'header' | 'query' | 'body';
export interface SignField { name: string; at: SignAt; random?: true }
export type SignParams = Record<string, unknown>;
export interface SignTest { url: string; params: SignParams; method: string; time: string; expect: Record<string, string | number> }
export interface Signer {
  endpoint: { method: string; path: string };
  fields: SignField[];
  js: string;
  /** 签名用到请求体原文：发出去的正文要和这种写法逐字相同 */
  body?: 'json' | 'form';
  verified: { samples: number; exact: number };
  unsure: string[];
  tests: SignTest[];
}
export interface Decrypter { endpoint: { method: string; path: string }; input: string; js: string; tests: { input: string; expect: string }[] }
/** round.secret.json 的 analysis */
export interface RoundAnalysis { signers?: Signer[]; decrypts?: Decrypter[] }

/** 重算找到的摘要，够换一个请求再算一次的几样 */
export interface DigestRecipe {
  alg: DigestName;
  swaps?: ConstSwap[];
  /** 改过的 MD5 左移位数 */
  shifts?: number[];
  out: 'hex' | 'HEX' | 'base64' | 'base64url';
  /** Base64 末尾补不补 = */
  pad: boolean;
  parts: (Atom | { sep: string })[];
  key?: Atom;
  inner?: { alg: DigestName; swaps?: ConstSwap[]; shifts?: number[]; upper: boolean; tail?: Atom };
  slice?: { from: number; to: number };
}
/** 认得出是哪种算法、怎么写出来的才有 */
export function digestRecipe(m: DigestMatch, value: string): DigestRecipe | null {
  const known = (k: { name: string; alg?: DigestName; swaps?: ConstSwap[]; shifts?: number[] }): { alg: DigestName; swaps?: ConstSwap[]; shifts?: number[] } | null => {
    const alg = k.alg ?? k.name;
    return Object.prototype.hasOwnProperty.call(DIGESTS, alg) ? { alg: alg as DigestName, ...(k.swaps?.length ? { swaps: k.swaps } : {}), ...(k.shifts ? { shifts: k.shifts } : {}) } : null;
  };
  const kind = known(m.kind), inner = m.inner ? known(m.inner.kind) : null;
  const out = m.output === '十六进制（小写）' ? 'hex' : m.output === '十六进制（大写）' ? 'HEX' : m.output === 'Base64' ? 'base64' : m.output === 'Base64（URL 写法）' ? 'base64url' : null;
  if (!kind || !out || (m.inner && !inner)) return null;
  return {
    ...kind, out, pad: value.includes('=') || m.kind.size % 3 === 0, parts: m.parts, ...(m.hmacKey ? { key: m.hmacKey } : {}),
    ...(m.inner && inner ? { inner: { ...inner, upper: m.inner.upper, ...(m.inner.tail ? { tail: m.inner.tail } : {}) } } : {}), ...(m.slice ? { slice: m.slice } : {}),
  };
}

/**
 * 2026-12-25（zfcg 的请求头 nsssjss = RSA(路径 + "$$" + 时间戳)，和生成器那边商定）：RSA 公钥加密的字段。填充是随机的，抓到的值没法逐字重算，
 * 只在记录加密调用时核对到那次模幂（公钥、填充、明文都是读到的）的才写。n、e 是十六进制；这个字段按 random 给：参数里带着就原样返回，没有才现场加密
 */
export interface RsaRecipe { n: string; e: string; out: 'hex' | 'HEX' | 'base64'; pad: boolean }
export const RSA_UNSURE = '是 RSA 公钥加密，填充是随机的，没法用抓到的值逐字核对';

/** 抓到的一个请求。clock：管线核对时给它注入的时钟；plain：RSA 字段加密前的明文（记录到的） */
export interface SignRequest {
  method: string;
  url: string;
  headers: { name: string; value: string }[];
  body: string | null;
  /** 正文没存全：用到请求体的算不了 */
  bodyCut?: boolean;
  contentType: string;
  time: number;
  clock?: number;
  plain?: string;
}
export type SignSource = { root: IrNode; unsure?: string[] } | { recipe: DigestRecipe } | { rsa: RsaRecipe };
export interface SignTarget { where: string; path: string; field: string }
/** 一种写法：js 和拿来核对它的全部请求。other：和前一种只差这一点（两种都对得上时写进 unsure） */
export interface SignerDraft { signer: Omit<Signer, 'verified' | 'tests'>; tests: SignTest[]; other?: string;
  /** 参数在哪（GET 在地址里，别的在请求体里），第一个请求里各参数的先后：几个签名合成一个时用 */
  main: 'query' | 'body'; names: string[] }
/** 同一个接口上别的签名给的字段：这个签名的参数里没有它们 */
export type OtherField = Pick<SignField, 'name' | 'at'>;

class No extends Error {}
const lit = (s: string): string => JSON.stringify(s).replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
const NESTED = /[.[]/;
type Pair = [string, string];

/** 请求拆开的样子（没有保护脚本加的参数） */
interface Seen { r: SignRequest; base: string; path: string; rawQuery: string[]; query: Pair[]; body: Pair[]; json: Record<string, unknown> | null; kind: 'json' | 'form' | null; /** 照约定的写法重新写一遍的请求体 */ again: string | null; headers: Map<string, { name: string; value: string }> }
const decoded = (s: string): string => { try { return decodeURIComponent(s.replace(/\+/g, ' ')); } catch { return s; } };
const nameOf = (part: string): string => decoded(part.split('=')[0]);
const textOf = (v: unknown): string | null => (typeof v === 'string' ? v : typeof v === 'number' && Number.isFinite(v) ? String(v) : null);
function seenOf(r: SignRequest, added: readonly string[], others: readonly OtherField[]): Seen | null {
  const s = seenWhole(r, added);
  if (!s || !others.length) return s;
  const gone = (at: SignAt, name: string): boolean => others.some((o) => o.at === at && (at === 'header' ? o.name.toLowerCase() === name : o.name === name));
  s.rawQuery = s.rawQuery.filter((p) => !gone('query', nameOf(p)));
  s.query = s.query.filter((x) => !gone('query', x[0]));
  s.body = s.body.filter((x) => !gone('body', x[0]));
  if (s.json) s.json = Object.fromEntries(Object.entries(s.json).filter(([k]) => !gone('body', k)));
  for (const k of [...s.headers.keys()]) if (gone('header', k)) s.headers.delete(k);
  return s;
}
function seenWhole(r: SignRequest, added: readonly string[]): Seen | null {
  let u: URL;
  try { u = new URL(r.url); } catch { return null; }
  const rawQuery = u.search.slice(1).split('&').filter((p) => p && !added.includes(nameOf(p)));
  const query: Pair[] = rawQuery.map((p) => { const i = p.indexOf('='); return [nameOf(p), i < 0 ? '' : decoded(p.slice(i + 1))]; });
  const s: Seen = { r, base: u.origin + u.pathname, path: u.pathname, rawQuery, query, body: [], json: null, kind: null, again: null, headers: new Map() };
  for (const h of r.headers) { const k = h.name.toLowerCase(), had = s.headers.get(k); s.headers.set(k, { name: had?.name ?? h.name, value: had ? had.value + ', ' + h.value : h.value }); }
  const text = r.bodyCut ? '' : (r.body ?? '').trim();
  if (!text) return s;
  let json: unknown;
  if (/^[{[]/.test(text)) try { json = JSON.parse(text); } catch { /* 不是 JSON */ }
  if (json && typeof json === 'object' && !Array.isArray(json)) {
    s.json = json as Record<string, unknown>; s.kind = 'json'; s.again = JSON.stringify(json);
    for (const [k, v] of Object.entries(s.json)) { const t = textOf(v); if (t !== null) s.body.push([k, t]); }
  } else if (json === undefined && (/x-www-form-urlencoded/i.test(r.contentType) || /^[^=&\s]+=[^&]*(&[^=&\s]+=[^&]*)*$/.test(text))) {
    s.kind = 'form';
    new URLSearchParams(text).forEach((v, k) => s.body.push([k, v]));
    s.again = encForm(s.body);
  }
  return s;
}
/** JSON 里 a.b[0] 这样的一处 */
function inJson(o: unknown, path: string): unknown {
  if (o && typeof o === 'object' && Object.prototype.hasOwnProperty.call(o, path)) return (o as Record<string, unknown>)[path];
  let v: unknown = o;
  for (const m of path.matchAll(/\[(\d+)\]|([^.[\]]+)/g)) { if (!v || typeof v !== 'object') return undefined; v = (v as Record<string, unknown>)[m[1] ?? m[2]]; }
  return v;
}
const isGet = (s: Seen): boolean => /^(GET|HEAD)$/i.test(s.r.method);
const encForm = (list: readonly Pair[]): string => list.map(([k, v]) => encodeURIComponent(k) + '=' + encodeURIComponent(v)).join('&').replace(/%20/g, '+');

/** 签名里用到的一个字段。time：时间戳（ms 13 位；whole 末三位总是 000；s 10 位）；random：每次随机的；fixed：请求头里一直不变的值；param：参数，照 params 里的 */
type Kind = { k: 'time'; unit: 'ms' | 'whole' | 's' } | { k: 'random'; form: 'uuid' | 'hex' | 'HEX' | 'digits'; len: number } | { k: 'fixed'; value: string } | { k: 'param' };
interface Used { at: SignAt; path: string; name: string; kind: Kind; v: string }
const RANDOM_NAME = /nonce|random|(^|[-_.])(rand|rnd|noise|salt|uuid|guid)$|(request|req|trace)[-_]?id$/i;
const NEAR = 60_000;
function kindOf(values: string[], seen: Seen[], at: SignAt, name: string): Kind | null {
  const near = (ms: number, i: number): boolean => Math.abs(seen[i].r.time - ms) <= NEAR;
  if (values.every((v, i) => /^1\d{12}$/.test(v) && near(Number(v), i))) return { k: 'time', unit: values.every((v) => v.endsWith('000')) ? 'whole' : 'ms' };
  if (values.every((v, i) => /^1\d{9}$/.test(v) && near(Number(v) * 1000, i))) return { k: 'time', unit: 's' };
  const len = values[0].length, fresh = new Set(values).size === values.length, one = values.length === 1;
  const all = (re: RegExp): boolean => values.every((v) => v.length === len && re.test(v));
  const form = all(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i) ? 'uuid' : len >= 4 && all(/^\d+$/) ? 'digits' : len >= 8 && all(/^[0-9a-f]+$/) ? 'hex' : len >= 8 && all(/^[0-9A-F]+$/) ? 'HEX' : null;
  // 参数里的编号也可能是一串十六进制、每次不同：名字像随机数的才算；请求头里没有页面的参数，每次都换的就算
  if (form && fresh && (RANDOM_NAME.test(name) || (at === 'header' && !one))) return { k: 'random', form, len };
  if (at !== 'header') return { k: 'param' };
  return new Set(values).size === 1 ? { k: 'fixed', value: values[0] } : null;
}

const HELPERS: Record<string, { needs?: string[]; code: string }> = {
  list: { code: String.raw`function obList(o, multi, dots) {
  var out = [];
  for (var k in o) {
    if (!Object.prototype.hasOwnProperty.call(o, k) || (!dots && /[.[]/.test(k))) continue;
    var v = Array.isArray(o[k]) ? (multi ? o[k] : []) : [o[k]];
    for (var i = 0; i < v.length; i++) if (typeof v[i] === 'string' || (typeof v[i] === 'number' && isFinite(v[i]))) out.push([k, String(v[i])]);
  }
  return out;
}` },
  query: { code: String.raw`function obQuery(u, dots) {
  function dec(s) { s = s.replace(/\+/g, ' '); try { return decodeURIComponent(s); } catch (e) { return s; } }
  var i = u.indexOf('?'), out = [], p = i < 0 ? [] : u.slice(i + 1).split('#')[0].split('&');
  for (i = 0; i < p.length; i++) {
    if (!p[i]) continue;
    var j = p[i].indexOf('='), k = dec(j < 0 ? p[i] : p[i].slice(0, j));
    if (dots || !/[.[]/.test(k)) out.push([k, j < 0 ? '' : dec(p[i].slice(j + 1))]);
  }
  return out;
}` },
  // 时间戳、随机数放回它在请求里原来的位置（before：排在它前面的名字）
  put: { code: String.raw`function obPut(list, name, value, before) {
  var at = 0;
  for (var i = 0; i < list.length; i++) {
    if (list[i][0] === name) { list[i] = [name, value]; return; }
    if (before.indexOf(list[i][0]) >= 0) at = i + 1;
  }
  list.splice(at, 0, [name, value]);
}` },
  sort: { code: String.raw`function obSort(list) {
  return list.map(function (x, i) { return [x[0], x[1], i]; }).sort(function (a, b) { return a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[2] - b[2]; });
}` },
  join: { code: String.raw`function obJoin(list, eq, sep, skip) {
  var out = [];
  for (var i = 0; i < list.length; i++) if (!skip || list[i][1] !== '') out.push((eq === null ? '' : list[i][0] + eq) + list[i][1]);
  return out.join(sep);
}` },
  val: { code: String.raw`function obVal(list, name) {
  for (var i = 0; i < list.length; i++) if (list[i][0] === name) return list[i][1];
  throw new Error('参数里没有 ' + name);
}` },
  enc: { code: String.raw`function obEnc(list) {
  var out = [];
  for (var i = 0; i < list.length; i++) out.push(encodeURIComponent(list[i][0]) + '=' + encodeURIComponent(list[i][1]));
  return out.join('&');
}` },
  // 参数里带着的用带着的，没有就现场生成一个
  rand: { code: String.raw`function obRand(given, form, len) {
  if (given !== undefined && given !== null) return String(given);
  var T = form === 'digits' ? '0123456789' : '0123456789abcdef', s = '';
  if (form === 'uuid') s = 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function (c) { return T.charAt(c === 'x' ? Math.random() * 16 | 0 : 8 + (Math.random() * 4 | 0)); });
  else while (s.length < len) s += T.charAt(form === 'digits' && !s ? 1 + (Math.random() * 9 | 0) : Math.random() * T.length | 0);
  return form === 'HEX' ? s.toUpperCase() : s;
}` },
  raw: { code: String.raw`function obRaw(o) {
  var out = [];
  for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) out.push([k, o[k]]);
  return out;
}` },
  object: { code: String.raw`function obObject(list) {
  var o = {};
  for (var i = 0; i < list.length; i++) o[list[i][0]] = list[i][1];
  return o;
}` },
};

/** 把一种来源写成代码：边写边记下用到了什么 */
class Writer {
  readonly runtime = new Set<string>();
  readonly helpers = new Set<string>();
  readonly used = new Map<string, Used>();
  readonly unsure: string[] = [];
  readonly lists = new Set<'query' | 'body'>();
  /** 照参数原来的先后拼的 */
  given = false;
  rawBody = false;
  clocked = false;
  vars = 0;
  constructor(readonly seen: Seen[], readonly self: { at: SignAt; path: string }, readonly dots: boolean) {}

  private first(): Seen { return this.seen[0]; }
  private valuesOf(at: SignAt, path: string): (string | null)[] {
    return this.seen.map((s) => (at === 'header' ? s.headers.get(path)?.value ?? null : at === 'query' ? s.query.find((x) => x[0] === path)?.[1] ?? null
      : s.body.find((x) => x[0] === path)?.[1] ?? (s.json ? textOf(inJson(s.json, path)) : null)));
  }
  /** 签名用到的一个字段：时间戳、随机数起个变量名，参数照 params 里的取 */
  use(at: SignAt, path: string): Used {
    const key = at + ' ' + path, had = this.used.get(key);
    if (had) return had;
    const got = this.valuesOf(at, path), values = got.filter((v): v is string => v !== null);
    if (values.length !== got.length) throw new No('有的请求里没有它用到的 ' + path);
    const nested = at === 'body' && NESTED.test(path) && !this.first().body.some((x) => x[0] === path);
    const kind = nested ? { k: 'param' as const } : kindOf(values, this.seen, at, path);
    if (!kind) throw new No('用到的请求头 ' + path + ' 每次都变，看不出是怎么来的');
    if (kind.k === 'fixed' && this.seen.length === 1) this.unsure.push('请求头 ' + path + ' 只见过一次，写死成当时的值');
    const u: Used = { at, path, name: at === 'header' ? this.first().headers.get(path)!.name : path, kind, v: kind.k === 'time' || kind.k === 'random' ? 'v' + ++this.vars : '' };
    this.used.set(key, u);
    return u;
  }
  field(at: SignAt, path: string): string {
    const u = this.use(at, path);
    if (u.kind.k === 'fixed') return lit(u.kind.value);
    if (u.v) return u.v;
    if (at === 'body' && NESTED.test(path) && !this.first().body.some((x) => x[0] === path)) return 'String(params' + [...path.matchAll(/\[(\d+)\]|([^.[\]]+)/g)].map((m) => '[' + (m[1] ?? lit(m[2])) + ']').join('') + ')';
    this.helpers.add('val');
    return 'obVal(' + this.list(at as 'query' | 'body') + ', ' + lit(path) + ')';
  }
  /** 参数的列表：里面的时间戳、随机数也要认出来（它们由这个函数给） */
  list(at: 'query' | 'body'): string {
    if (!this.lists.has(at)) {
      this.lists.add(at);
      const names = this.first()[at].map((x) => x[0]);
      for (const n of new Set(names)) if (!(this.self.at === at && this.self.path === n) && (this.dots || !NESTED.test(n)) && this.seen.every((s) => s[at].some((x) => x[0] === n))) this.use(at, n);
    }
    return at;
  }
  both(from: 'query' | 'body' | 'both' | 'query+body'): string {
    if (from === 'query' || from === 'body') return this.list(from);
    return this.list('query') + '.concat(' + this.list('body') + ')';
  }
  sorted(list: string, order: 'sorted' | 'given'): string {
    if (order === 'given') { this.given = true; return list; }
    this.helpers.add('sort');
    return 'obSort(' + list + ')';
  }

  // ── 管线 ──
  node(n: IrNode): { c: string; arr?: boolean } {
    const text = (x: IrNode): string => { const g = this.node(x); return g.arr ? g.c + ".join('')" : g.c; };
    const bytes = (x: string, utf8: boolean): string => { const f = utf8 ? 'obUtf8' : 'obLatin1'; this.runtime.add(f); return f + '(' + x + ')'; };
    switch (n.op) {
      case 'path': return { c: n.drop > 0 ? "('/' + path.split('/').slice(" + (1 + n.drop) + ").join('/'))" : 'path' };
      case 'params': { const l = this.both(n.from); if (n.order === 'given') this.given = true; return { c: l + '.map(function (x) { return x[1]; })' + (n.order === 'sorted' ? '.sort()' : ''), arr: true }; }
      case 'pairs': return { c: this.sorted(this.both(n.from), n.order) + '.map(function (x) { return x[0] + ' + lit(n.eq) + ' + x[1]; })', arr: true };
      case 'field': return { c: this.field(this.first().query.some((x) => x[0] === n.name) ? 'query' : 'body', n.name) };
      case 'time': {
        this.clocked = true;
        const off = n.minus + n.runtime, t = off ? '(time - ' + (off < 0 ? '(' + off + ')' : off) + ')' : 'Number(time)';
        return { c: 'String(' + (n.unit === 's' ? 'Math.floor(' + t + ' / 1000)' : n.whole ? 'Math.floor(' + t + ' / 1000) * 1000' : t) + ')' };
      }
      case 'const': return { c: lit(n.value) };
      case 'join': { const g = this.node(n.of); return { c: g.arr ? g.c + '.join(' + lit(n.sep) + ')' : g.c }; }
      case 'concat': return { c: '[' + n.parts.map(text).join(', ') + '].join(' + lit(n.sep) + ')' };
      case 'base64': {
        this.runtime.add('obB64');
        const std = 'obB64(' + bytes(text(n.of), n.utf8) + ', ' + n.url + ', ' + n.pad + ')';
        if (!n.table) return { c: std };
        this.runtime.add('obTable');
        return { c: 'obTable(' + std + ', ' + lit(n.table) + ')' };
      }
      case 'hex': this.runtime.add('obHex'); return { c: 'obHex(' + bytes(text(n.of), n.utf8) + ', ' + n.upper + ')' };
      case 'xor': this.runtime.add('obXor'); return { c: 'obXor(' + text(n.of) + ', ' + lit(n.key) + ', ' + n.shift + ')' };
      case 'slice': return { c: text(n.of) + '.slice(' + n.from + ', ' + n.to + ')' };
      case 'urlencode': return { c: 'encodeURIComponent(' + text(n.of) + ')' };
      case 'digest': {
        if (n.hmac !== undefined) {
          if (n.enc || n.swap?.length || n.shifts) throw new No('HMAC 用了没见过的写法');
          return { c: this.shown(this.mac(this.hash(n.alg), n.alg, lit(n.hmac), text(n.of)), n.out, true) };
        }
        const b = n.enc === 'utf16le' ? 'obUtf16' : 'obUtf8'; this.runtime.add(b); return { c: this.shown(this.hash(n.alg, n.swap, n.shifts) + '(' + b + '(' + text(n.of) + '))', n.out, true) }; }
      case 'cipher': {
        const fn = n.sbox ? 'obAesBox' : CIPHER_FN[n.alg], key = (h: string): string => "obUnhex('" + h + "')";
        for (const x of [fn, 'obSeal', 'obFill', 'obUnhex'] as const) this.runtime.add(x);
        return { c: 'obSeal(' + fn + '(' + key(n.key) + (n.sbox ? ', ' + key(n.sbox) : '') + '), ' + lit(n.mode) + ', obFill(' + bytes(text(n.of), true) + ', ' + (n.alg === 'AES' || n.alg === 'SM4' ? 16 : 8) + ', ' + lit(n.padding) + '), ' + (n.iv !== undefined ? key(n.iv) : 'null') + ')' };
      }
      case 'unknown': throw new No('有认不出的一段');
    }
  }
  /** 摘要函数：改过常量的包一层 */
  private hash(alg: DigestName, swaps?: readonly ConstSwap[], shifts?: readonly number[]): string {
    const { fn } = DIGEST_FN[alg];
    if (shifts) {
      if (alg !== 'MD5') throw new No('左移位数改过的只会写 MD5');
      this.runtime.add('obMd5s');
      return '(function (b) { return obMd5s(b, { ' + (swaps ?? []).map((s) => (s.from >>> 0) + ': ' + (s.to >>> 0)).join(', ') + ' }, [' + shifts.join(', ') + ']); })';
    }
    this.runtime.add(fn);
    return swaps?.length ? '(function (b) { return ' + fn + '(b, { ' + swaps.map((s) => (s.from >>> 0) + ': ' + (s.to >>> 0)).join(', ') + ' }); })' : fn;
  }
  /** HMAC：fn 是摘要函数的写法，key、msg 是字符串的写法 */
  private mac(fn: string, alg: DigestName, key: string, msg: string): string {
    this.runtime.add('obUtf8');
    this.runtime.add('obHmac');
    return 'obHmac(' + fn + ', ' + DIGEST_FN[alg].block + ', obUtf8(' + key + '), obUtf8(' + msg + '))';
  }
  private shown(bytes: string, out: DigestRecipe['out'], pad: boolean, slice?: { from: number; to: number }): string {
    if (out === 'base64' || out === 'base64url') { this.runtime.add('obB64'); return 'obB64(' + bytes + ', ' + (out === 'base64url') + ', ' + pad + ')'; }
    this.runtime.add('obHex');
    return 'obHex(' + bytes + ', ' + (out === 'HEX') + ')' + (slice ? '.slice(' + slice.from + ', ' + slice.to + ')' : '');
  }

  // ── 重算找到的摘要 ──
  private how(h: AtomHow): string {
    switch (h.k) {
      case 'path': return 'path';
      case 'method': return 'method.toUpperCase()';
      case 'list': {
        this.helpers.add('join');
        const [eq, sep] = h.join === 'k=v&' ? ["'='", "'&'"] : h.join === 'k=v' ? ["'='", "''"] : h.join === 'kv' ? ["''", "''"] : ['null', "''"];
        return 'obJoin(' + this.sorted(this.both(h.from), h.order) + ', ' + eq + ', ' + sep + ', ' + !!h.skipEmpty + ')';
      }
      case 'search': case 'path+search': case 'url': {
        this.helpers.add('enc');
        this.given = true;
        const s = 'obEnc(' + this.list('query') + ')';
        return h.k === 'search' ? s : '(' + (h.k === 'url' ? "url.split('?')[0]" : 'path') + " + (query.length ? '?' + " + s + " : ''))";
      }
      case 'body': {
        const kind = this.first().kind;
        if (!kind) throw new No('请求体不是 JSON 对象，也不是表单');
        for (const s of this.seen) {
          if (s.kind !== kind || s.again !== s.r.body) throw new No('签名用到请求体原文，原文和 ' + (kind === 'json' ? 'JSON.stringify' : 'encodeURIComponent') + ' 写出来的不一样，别处发不出同样的正文');
        }
        this.rawBody = true;
        this.given = true;
        this.list('body');
        if (kind === 'form') { this.helpers.add('enc'); return "obEnc(body).replace(/%20/g, '+')"; }
        for (const x of ['raw', 'object']) this.helpers.add(x);
        return 'JSON.stringify(obObject(whole))';
      }
    }
  }
  atom(a: Atom): string {
    if (a.kind === 'salt') {
      if (/内存里的串/.test(a.label)) this.unsure.push('密钥取自 WASM 的内存（' + a.label + '），每次打开页面可能不同');
      return lit(a.text);
    }
    if (a.kind === 'field' && a.name && a.where) {
      if (a.where === 'cookie') throw new No('用到了 Cookie ' + a.name + ' 的值');
      return this.field(a.where === 'form' ? 'body' : (a.where as SignAt), a.name);
    }
    if (!a.how) throw new No('用到的「' + a.label + '」换一个请求拼不出来');
    return this.how(a.how);
  }
  /** 参数里带着的原样返回，没有才现场加密 */
  rsa(r: RsaRecipe, parts: readonly PlainPart[], name: string): string {
    for (const x of ['obUtf8', 'obRsa']) this.runtime.add(x);
    const msg = parts.map((p) => { if ('sep' in p) return lit(p.sep); if (!('now' in p)) return this.atom(p); this.clocked = true; return p.now === 'ms' ? 'String(time)' : 'String(Math.floor(time / 1000))'; });
    const given = 'params[' + lit(name) + ']';
    return '(' + given + ' !== undefined && ' + given + ' !== null ? String(' + given + ') : ' + this.shown('obRsa(obUtf8(' + (msg.join(' + ') || "''") + '), ' + lit(r.n) + ', ' + lit(r.e) + ')', r.out, r.pad) + ')';
  }
  recipe(r: DigestRecipe): string {
    this.runtime.add('obUtf8');
    const parts = r.parts.map((p) => ('sep' in p ? lit(p.sep) : this.atom(p)));
    let msg = parts.length === 1 ? parts[0] : parts.join(' + ');
    if (r.inner) {
      msg = this.shown(this.hash(r.inner.alg, r.inner.swaps, r.inner.shifts) + '(obUtf8(' + msg + '))', r.inner.upper ? 'HEX' : 'hex', true) + (r.inner.tail ? ' + ' + this.atom(r.inner.tail) : '');
    }
    const fn = this.hash(r.alg, r.swaps, r.shifts);
    if (!r.key) return this.shown(fn + '(obUtf8(' + msg + '))', r.out, r.pad, r.slice);
    return this.shown(this.mac(fn, r.alg, this.atom(r.key), msg), r.out, r.pad, r.slice);
  }
}

/** RSA 明文里的一段：请求里的值、照抄的字、发请求那一刻的时间戳 */
type PlainPart = Atom | { sep: string } | { now: 'ms' | 's' };
const HEADER_COMMON = /^(user-agent|accept|accept-.*|content-type|content-length|referer|origin|host|connection|cache-control|pragma|sec-.*|cookie|dnt|priority|x-requested-with|upgrade-insecure-requests)$/;
/** 明文是由这个请求的哪些值拼成的：从长到短认，认不出的照抄 */
function plainParts(text: string, s: Seen, self: { at: SignAt; path: string }): PlainPart[] {
  const from: { text: string; part: PlainPart }[] = [];
  const add = (t: string, part: PlainPart): void => { if (t.length >= 3 && !from.some((x) => x.text === t)) from.push({ text: t, part }); };
  for (const how of [{ k: 'url' }, { k: 'path+search' }, { k: 'path' }, { k: 'body' }, { k: 'search' }] as AtomHow[]) { const t = textOfHow(how, s, self); if (t) add(t, { label: how.k, text: t, kind: 'whole', how }); }
  const fields: [SignAt, Pair[]][] = [['header', [...s.headers].filter(([k]) => !HEADER_COMMON.test(k)).map(([k, h]): Pair => [k, h.value])], ['query', s.query], ['body', s.body]];
  for (const [at, list] of fields) for (const [name, v] of list) if (!(at === self.at && name === self.path)) add(v, { label: name, text: v, kind: 'field', name, where: at });
  from.sort((a, b) => b.text.length - a.text.length);
  const stamp = (t: string): PlainPart | null => {
    if (!/^1\d{9}(\d{3})?$/.test(t)) return null;
    const ms = t.length === 13 ? Number(t) : Number(t) * 1000;
    // 和请求里带着的时间戳差几毫秒：页面取了两次时间，当作同一个
    const near = from.find((x) => 'kind' in x.part && x.part.kind === 'field' && x.text.length === t.length && /^1\d+$/.test(x.text) && Math.abs(Number(x.text) * (t.length === 13 ? 1 : 1000) - ms) <= 1000);
    return near ? near.part : Math.abs(ms - s.r.time) <= NEAR ? { now: t.length === 13 ? 'ms' : 's' } : null;
  };
  const cut = (t: string): PlainPart[] => {
    if (!t) return [];
    const hit = from.find((x) => t.includes(x.text));
    if (hit) { const i = t.indexOf(hit.text); return [...cut(t.slice(0, i)), hit.part, ...cut(t.slice(i + hit.text.length))]; }
    return t.split(/((?<!\d)1\d{12}(?!\d)|(?<!\d)1\d{9}(?!\d))/).filter((x) => x).map((x) => stamp(x) ?? { sep: x });
  };
  return cut(text);
}
/** 照这种拼法，另一个请求的明文该是什么；时间戳差一秒以内的算对 */
function plainFits(parts: readonly PlainPart[], s: Seen, self: { at: SignAt; path: string }): boolean {
  if (s.r.plain === undefined) return false;
  let rest = s.r.plain;
  for (const p of parts) {
    let want: string | null;
    if ('sep' in p) want = p.sep;
    else if ('now' in p) want = String(p.now === 'ms' ? s.r.time : Math.floor(s.r.time / 1000));
    else if (p.how) want = textOfHow(p.how, s, self);
    else want = p.where === 'header' ? s.headers.get(p.name!)?.value ?? null : s[p.where as 'query' | 'body'].find((x) => x[0] === p.name)?.[1] ?? null;
    if (want === null) return false;
    if (rest.startsWith(want)) { rest = rest.slice(want.length); continue; }
    const got = /^1\d+$/.test(want) ? rest.slice(0, want.length) : '';
    if (!/^1\d+$/.test(got) || Math.abs(Number(got) - Number(want)) * (want.length === 13 ? 1 : 1000) > ('now' in p ? NEAR : 1000)) return false;
    rest = rest.slice(want.length);
  }
  return rest === '';
}

const cmp = (a: Pair, b: Pair): number => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0);
/** 一种整段的写法在这个请求里是什么 */
function textOfHow(h: AtomHow, s: Seen, self: { at: SignAt; path: string }): string | null {
  const mine = (at: SignAt): ((x: Pair) => boolean) => (x) => !(self.at === at && x[0] === self.path) && !NESTED.test(x[0]);
  const search = s.rawQuery.filter((p) => !(self.at === 'query' && nameOf(p) === self.path)).join('&');
  switch (h.k) {
    case 'path': return s.path;
    case 'method': return s.r.method.toUpperCase();
    case 'search': return search;
    case 'path+search': return s.path + (search ? '?' + search : '');
    case 'url': return s.base + (search ? '?' + search : '');
    case 'body': return !s.again ? null : self.at !== 'body' ? s.r.body : s.kind === 'json' ? JSON.stringify(Object.fromEntries(Object.entries(s.json!).filter(([k]) => k !== self.path))) : encForm(s.body.filter((x) => x[0] !== self.path));
    case 'list': {
      let l = [...(h.from === 'body' ? [] : s.query.filter(mine('query'))), ...(h.from === 'query' ? [] : s.body.filter(mine('body')))];
      if (h.skipEmpty) l = l.filter((x) => x[1] !== '');
      if (h.order === 'sorted') l = l.sort(cmp);
      return l.map(([k, v]) => (h.join === 'v' ? v : k + (h.join === 'kv' ? '' : '=') + v)).join(h.join === 'k=v&' ? '&' : '');
    }
  }
}
const HOWS: AtomHow[] = [
  ...(['query', 'body', 'both'] as const).flatMap((from) => (['sorted', 'given'] as const).flatMap((order) => (['k=v&', 'k=v', 'kv', 'v'] as const).flatMap((join): AtomHow[] => [{ k: 'list', from, order, join }, { k: 'list', from, order, join, skipEmpty: true }]))),
  { k: 'search', without: true }, { k: 'body' }, { k: 'path' }, { k: 'path+search' }, { k: 'url' }, { k: 'method' },
];
/**
 * 重算只在点开的那一个请求上做，值一样的只留了第一个：page 和 size 都是 1 时，认成哪个都对得上。这里列出同样对得上的别的写法，交给全部请求去分。
 * 字段换成写死的值排在最后
 */
function sameAtoms(a: Atom, s: Seen, self: { at: SignAt; path: string }): Atom[] {
  const key = (x: Atom): string => (x.how ? JSON.stringify([x.how.k, 'from' in x.how ? [x.how.from, x.how.order, x.how.join, !!x.how.skipEmpty] : 0]) : x.kind + ' ' + (x.name ?? '') + ' ' + (x.where === 'form' ? 'body' : x.where ?? ''));
  const out = [a], seen = new Set([key(a)]);
  const add = (x: Atom): void => { if (out.length < 10 && !seen.has(key(x))) { seen.add(key(x)); out.push(x); } };
  if (a.kind === 'field' && a.where === 'cookie') return out;
  const fields: [SignAt, Pair[]][] = [['query', s.query], ['body', s.body], ['header', [...s.headers].map(([k, h]): Pair => [k, h.value])]];
  for (const [at, list] of fields) for (const [name, v] of list) if (v === a.text && !(at === self.at && name === self.path)) add({ label: name, text: v, kind: 'field', name, where: at });
  for (const how of HOWS) {
    // 一个参数也没有、只有一个参数时，去不去空值、排不排序写出来都一样：照简单的写
    const { skipEmpty, ...plain } = how as Extract<AtomHow, { k: 'list' }>;
    if (textOfHow(how, s, self) === a.text && !(skipEmpty && textOfHow(plain, s, self) === a.text && !s.query.concat(s.body).some((x) => x[1] === ''))) add({ label: '', text: a.text, kind: 'canon', how });
  }
  if (a.kind === 'field') add({ label: '固定的 ' + a.text, text: a.text, kind: 'salt' });
  return out;
}
const DRAFTS_MAX = 32;
/** 一种拼法的各种同样对得上的写法，改动少的在前；why：和第一种差在哪 */
function sameRecipes(r: DigestRecipe, s: Seen, self: { at: SignAt; path: string }): { recipe: DigestRecipe; why?: string }[] {
  const slots: { from: Atom[]; set: (r: DigestRecipe, a: Atom) => DigestRecipe }[] = [];
  r.parts.forEach((p, i) => { if (!('sep' in p)) slots.push({ from: sameAtoms(p, s, self), set: (x, a) => ({ ...x, parts: x.parts.map((y, k) => (k === i ? a : y)) }) }); });
  if (r.key) slots.push({ from: sameAtoms(r.key, s, self), set: (x, a) => ({ ...x, key: a }) });
  if (r.inner?.tail) slots.push({ from: sameAtoms(r.inner.tail, s, self), set: (x, a) => ({ ...x, inner: { ...x.inner!, tail: a } }) });
  let picks: number[][] = [[]];
  for (const x of slots) picks = picks.flatMap((p) => x.from.map((_, i) => [...p, i])).sort((a, b) => sum(a) - sum(b)).slice(0, DRAFTS_MAX);
  const say = (a: Atom, b: Atom): string => (a.how?.k === 'list' && b.how?.k === 'list' && a.how.from === b.how.from && a.how.join === b.how.join && a.how.order !== b.how.order ? '参数是按名字排序再拼，还是照原来的先后拼'
    : '用的是' + nameIt(a) + '还是' + nameIt(b)) + '，抓到的请求分不出来';
  return picks.map((p) => {
    const diff = p.findIndex((i) => i > 0);
    return { recipe: p.reduce((x, i, k) => (i ? slots[k].set(x, slots[k].from[i]) : x), r), ...(diff >= 0 ? { why: say(slots[diff].from[0], slots[diff].from[p[diff]]) } : {}) };
  });
}
const sum = (l: number[]): number => l.reduce((a, b) => a + b, 0);
function nameIt(a: Atom): string {
  if (a.kind === 'field') return '字段 ' + a.name;
  if (a.kind === 'salt') return '写死的值';
  const h = a.how;
  return !h ? a.label : h.k === 'list' ? (h.from === 'query' ? '地址参数' : h.from === 'body' ? '请求体字段' : '地址参数加请求体字段') + (h.skipEmpty ? '（去掉空值）' : '') + '拼的串' : { body: '请求体原文', search: '查询串', path: '路径', 'path+search': '路径加查询串', url: '完整地址', method: '请求方法' }[h.k];
}

/** 管线里时间那一步减去的偏移 */
function runtimes(n: IrNode, out: number[] = []): number[] {
  if (n.op === 'time') out.push(n.runtime);
  if ('of' in n) runtimes(n.of, out);
  if (n.op === 'concat') n.parts.forEach((p) => runtimes(p, out));
  return out;
}
const TIME_CODE = { ms: 'String(time)', whole: 'String(Math.floor(time / 1000) * 1000)', s: 'String(Math.floor(time / 1000))' };
const stampText = (ms: number, unit: 'ms' | 'whole' | 's'): string => String(unit === 's' ? Math.floor(ms / 1000) : unit === 'whole' ? Math.floor(ms / 1000) * 1000 : ms);

function draftOf(target: SignTarget, source: SignSource, seen: Seen[], endpoint: Signer['endpoint'], other?: string): SignerDraft {
  const at: SignAt = target.where === 'form' ? 'body' : (target.where as SignAt), first = seen[0];
  if (at === 'body' && NESTED.test(target.path) && !first.body.some((x) => x[0] === target.path)) throw new No('它在请求体的里层');
  const w = new Writer(seen, { at, path: target.path }, 'root' in source);
  const get = isGet(first), rsa = 'rsa' in source;
  const selfName = at === 'header' ? first.headers.get(target.path)?.name ?? target.field : target.path;
  let value: string, shift = 0;
  if ('root' in source) {
    // 地址参数的管线最后一步是放进地址时的编码：返回没编码的
    const root = source.root.op === 'urlencode' ? source.root.of : source.root;
    // 各次都一样的一点点偏移是「算出签名到发出请求」的时间，不是页面算的：不要它，时间从它推回去
    const rt = runtimes(root)[0] ?? 0;
    if (Math.abs(rt) <= 3000) shift = rt;
    else w.unsure.push('时间里减去了页面运行时算出来的偏移 ' + rt + ' 毫秒，重新打开页面可能不同');
    const g = w.node(shift ? JSON.parse(JSON.stringify(root), (k, v) => (k === 'runtime' && typeof v === 'number' ? v - shift : v)) as IrNode : root);
    value = g.arr ? g.c + ".join('')" : g.c;
    w.unsure.push(...(source.unsure ?? []));
  } else if (rsa) {
    if (first.r.plain === undefined) throw new No('没有记录到它加密前的明文');
    const self = { at, path: target.path }, parts = plainParts(first.r.plain, first, self);
    if (!seen.every((s) => plainFits(parts, s, self))) throw new No('照这一次看出来的明文拼法，对不上另一次记录到的明文');
    value = w.rsa(source.rsa, parts, selfName);
    w.unsure.push(selfName + ' ' + RSA_UNSURE + '；公钥和明文的拼法是从记录到的 ' + seen.length + ' 次加密调用里读出来的');
    const text = parts.map((p) => ('sep' in p ? p.sep : '')).join('');
    if (/[\p{L}\p{N}]{4,}/u.test(text)) w.unsure.push(selfName + ' 的明文里有一段是照抄记录到的，可能会变');
  } else value = w.recipe(source.recipe);
  // 每个请求签名时的时间：参数、请求头里写着的照它；没写着的用管线核对时的时钟
  const times = [...w.used.values()].filter((u) => u.kind.k === 'time');
  const fine = times.find((u) => u.kind.k === 'time' && u.kind.unit === 'ms') ?? times[0];
  const valueAt = (s: Seen, u: Pick<Used, 'at' | 'path'>): string => (u.at === 'header' ? s.headers.get(u.path)!.value : s[u.at].find((x) => x[0] === u.path)![1]);
  const clock = (s: Seen): number => {
    if (w.clocked && s.r.clock !== undefined) return s.r.clock - shift;
    if (!fine) return s.r.time;
    const t = Number(valueAt(s, fine));
    return fine.kind.k === 'time' && fine.kind.unit === 's' ? t * 1000 : t;
  };
  if (w.clocked) {
    // 签名里的时间没有写成字段用，请求里又带着同一个时间戳：要和签名一起给，两边才是同一个
    const all: { at: SignAt; path: string }[] = [...(['query', 'body'] as const).flatMap((k) => first[k].map((x) => ({ at: k, path: x[0] }))), ...[...first.headers.keys()].map((k) => ({ at: 'header' as const, path: k }))];
    for (const x of all) {
      if ((x.at === at && x.path === target.path) || w.used.has(x.at + ' ' + x.path)) continue;
      const has = seen.every((s) => (x.at === 'header' ? s.headers.has(x.path) : s[x.at].some((y) => y[0] === x.path)));
      const kind = has ? kindOf(seen.map((s) => valueAt(s, x)), seen, x.at, x.path) : null;
      if (kind?.k === 'time' && seen.every((s) => valueAt(s, x) === stampText(clock(s), kind.unit))) w.use(x.at, x.path);
    }
  }
  const fresh = [...w.used.values()].filter((u) => u.v);
  if (get && [...w.used.values()].some((u) => u.at === 'body')) throw new No('GET 请求用到了请求体');
  if (new Set([selfName, ...fresh.map((u) => u.name)]).size !== fresh.length + 1) throw new No('签名和它用到的字段重名');

  // ── 参数对象、地址：不含这个函数要给的签名、时间戳；随机数带着当时的值 ──
  const mine = (k: SignAt, name: string, random = false): boolean => (k === at && name === target.path) || fresh.some((u) => u.at === k && u.path === name && (random || u.kind.k !== 'random'));
  const paramsOf = (s: Seen): SignParams => {
    const out: SignParams = {};
    const pairs = (list: readonly Pair[], k: SignAt): void => {
      for (const [n, v] of list) {
        if (mine(k, n)) continue;
        const had = out[n];
        out[n] = had === undefined ? v : Array.isArray(had) ? [...had, v] : [had, v];
      }
    };
    if (get) pairs(s.query, 'query');
    else if (s.kind === 'json') { for (const [n, v] of Object.entries(s.json!)) if (!mine('body', n)) out[n] = v; }
    else pairs(s.body, 'body');
    for (const u of fresh) if (u.kind.k === 'random' && u.at !== (get ? 'query' : 'body')) out[u.name] = valueAt(s, u);
    if (rsa) out[selfName] = valueAt(s, { at, path: target.path });
    return out;
  };
  const urlOf = (s: Seen): string => { const q = get ? [] : s.rawQuery.filter((p) => !mine('query', nameOf(p), true)); return s.base + (q.length ? '?' + q.join('&') : ''); };
  const typed = (u: { at: SignAt; path: string }, s: Seen, v: string): string | number => (u.at === 'body' && s.kind === 'json' && typeof s.json![u.path] === 'number' ? Number(v) : v);
  const tests = seen.map((s): SignTest => ({
    url: urlOf(s), params: paramsOf(s), method: s.r.method.toUpperCase(), time: String(clock(s)),
    expect: Object.fromEntries([[selfName, typed({ at, path: target.path }, s, valueAt(s, { at, path: target.path }))], ...fresh.map((u) => [u.name, typed(u, s, valueAt(s, u))])]) as SignTest['expect'],
  }));

  // ── 写成函数 ──
  const L: string[] = [];
  for (const u of fresh) {
    if (u.kind.k === 'time') L.push('var ' + u.v + ' = ' + TIME_CODE[u.kind.unit] + ';   // ' + u.name);
    else if (u.kind.k === 'random') { w.helpers.add('rand'); L.push('var ' + u.v + ' = obRand(params[' + lit(u.name) + '], ' + lit(u.kind.form) + ', ' + u.kind.len + ');   // ' + u.name); }
  }
  const multi = first.kind !== 'json';
  const strays = [...(rsa ? [selfName] : []), ...fresh.filter((u) => u.kind.k === 'random' && u.at !== (get ? 'query' : 'body')).map((u) => u.name)];
  const from = strays.length ? 'given' : 'params';
  const before = (k: 'query' | 'body', name: string): string => {
    const names = k === 'body' && first.kind === 'json' ? Object.keys(first.json!) : first[k].map((x) => x[0]);
    return JSON.stringify([...new Set(names.slice(0, names.indexOf(name)))]);
  };
  const puts = (k: 'query' | 'body', list: string, num: boolean): string[] => fresh.filter((u) => u.at === k).map((u) => {
    w.helpers.add('put');
    return 'obPut(' + list + ', ' + lit(u.name) + ', ' + (num && typeof first.json![u.path] === 'number' ? 'Number(' + u.v + ')' : u.v) + ', ' + before(k, u.path) + ');';
  });
  if (strays.length) { w.helpers.add('raw'); w.helpers.add('object'); L.push('var given = obObject(obRaw(params).filter(function (x) { return ' + JSON.stringify(strays) + '.indexOf(x[0]) < 0; }));'); }
  if (w.lists.has('query')) {
    w.helpers.add('query');
    if (get) w.helpers.add('list');
    L.push('var query = obQuery(url, ' + w.dots + ')' + (get ? '.concat(obList(' + from + ', true, ' + w.dots + '))' : '') + ';', ...puts('query', 'query', false));
  }
  if (w.lists.has('body')) {
    w.helpers.add('list');
    L.push('var body = obList(' + from + ', ' + multi + ', ' + (multi && w.dots) + ');', ...puts('body', 'body', false));
    if (w.rawBody && first.kind === 'json') L.push('var whole = obRaw(' + from + ');', ...puts('body', 'whole', true));
  }
  const out = (u: { at: SignAt; path: string }, c: string): string => (typeof typed(u, first, '0') === 'number' ? 'Number(' + c + ')' : c);
  L.push('return {', '  ' + [lit(selfName) + ': ' + out({ at, path: target.path }, value), ...fresh.map((u) => lit(u.name) + ': ' + out(u, u.v))].join(',\n  '), '};');
  const code = [runtimeFor(w.runtime), ...[...w.helpers].map((h) => HELPERS[h].code), ...L].filter(Boolean).join('\n');
  const js = 'function (url, path, params, time, secret, method) {\n' + code.split('\n').map((x) => '  ' + x).join('\n') + '\n}';
  for (const u of w.used.values()) {
    if (u.kind.k !== 'param' || seen.length < 2 || u.at === 'header') continue;
    const vs = seen.map((s) => s[u.at as 'query' | 'body'].find((x) => x[0] === u.path)?.[1] ?? '');
    if (new Set(vs).size === vs.length && vs.every((v) => /^([0-9a-f]{32}|[0-9a-f]{40}|[0-9a-f]{64})$/i.test(v))) w.unsure.push('用到的参数 ' + u.path + ' 每次都变，看着也是算出来的，这里没有给出它怎么算');
  }
  if (w.given) w.unsure.push('照参数原来的先后拼（没有排序）：发送时参数的先后要和抓到的一样');
  const body = w.rawBody ? first.kind! : undefined;
  return {
    signer: { endpoint, fields: [{ name: selfName, at, ...(rsa ? { random: true } : {}) }, ...fresh.map((u): SignField => ({ name: u.name, at: u.at, ...(u.kind.k === 'random' ? { random: true } : {}) }))], js, ...(body ? { body } : {}), unsure: [...new Set(w.unsure)] },
    tests, ...(other ? { other } : {}), main: get ? 'query' : 'body', names: [...new Set(!get && first.kind === 'json' ? Object.keys(first.json!) : first[get ? 'query' : 'body'].map((x) => x[0]))],
  };
}

/**
 * 一个接口上的一个签名字段写成函数。requests：同一个接口（方法、路径、网站一样）带着这个字段的请求，点开的那个在最前。
 * 点开的那一个请求上看不出是哪种写法的（排没排序、值一样的几个字段），都写出来，由核对来分
 * others：同一个接口上别的签名给的字段，当作请求里没有它们（那边调用时也去掉）
 */
export function signerDrafts(target: SignTarget, source: SignSource, requests: SignRequest[], endpoint: Signer['endpoint'], added: readonly string[] = [], others: readonly OtherField[] = []): { drafts: SignerDraft[]; why?: string } | { no: string } {
  const seen = requests.map((r) => seenOf(r, added, others)).filter((s): s is Seen => !!s);
  if (!seen.length) return { no: '没有可以拿来核对的请求' };
  if (!['query', 'header', 'body', 'form'].includes(target.where)) return { no: '它不在地址参数、请求头、请求体里' };
  const drafts: SignerDraft[] = [];
  let no = '';
  const self = { at: (target.where === 'form' ? 'body' : target.where) as SignAt, path: target.path };
  for (const x of 'recipe' in source ? sameRecipes(source.recipe, seen[0], self) : [{ source }]) {
    try { drafts.push('recipe' in x ? draftOf(target, { recipe: x.recipe }, seen, endpoint, x.why) : draftOf(target, x.source, seen, endpoint)); }
    catch (e) { if (e instanceof No) no ||= e.message; else throw e; }
  }
  return drafts.length ? { drafts, ...(no ? { why: no } : {}) } : { no };
}

/**
 * 同一个接口上的几个签名合成一个：后面的用到前面算出来的值（或者共用一个随机数）时，分开给那边就对不上。
 * parts：照先后；用同一批请求、同样的先后写的（前面的参数里没有后面的字段，后面的参数里有前面的）
 */
export function chainDrafts(parts: readonly SignerDraft[]): { draft: SignerDraft } | { no: string } {
  const last = parts[parts.length - 1], { main, names } = last, bodies = new Set(parts.flatMap((p) => p.signer.body ?? []));
  if (bodies.size > 1 || parts.some((p) => p.tests.length !== last.tests.length || p.main !== main)) return { no: '几个签名合不到一起' };
  const fields: SignField[] = [];
  for (const f of parts.flatMap((p) => p.signer.fields)) if (!fields.some((x) => x.name === f.name && x.at === f.at)) fields.push(f);
  if (new Set(fields.map((f) => f.name)).size !== fields.length) return { no: '几个签名的字段重名' };
  /** 不在参数里的随机数：只给用到它的那个 */
  const strays = fields.filter((f) => f.random && f.at !== main).map((f) => f.name);
  const L = [HELPERS.put.code, HELPERS.raw.code, HELPERS.object.code, 'var out = {}, list = obRaw(params), had = {}, k;',
    'function step(sign, drop, give) {',
    '  var got = sign(url, path, obObject(list.filter(function (x) { return drop.indexOf(x[0]) < 0; })), time, secret, method);',
    '  for (k in got) if (!had[k]) { had[k] = 1; out[k] = got[k]; }',
    '  for (var i = 0; i < give.length; i++) obPut(list, give[i][0], out[give[i][0]], give[i][1]);', '}'];
  parts.forEach((p, i) => {
    const mine = p.signer.fields, later = i < parts.length - 1;
    const give = later ? mine.filter((f) => f.at === main || strays.includes(f.name)).map((f) => [f.name, names.slice(0, Math.max(0, names.indexOf(f.name)))]) : [];
    L.push('step(' + p.signer.js + ', ' + JSON.stringify(strays.filter((s) => !mine.some((f) => f.name === s))) + ', ' + JSON.stringify(give) + ');');
  });
  L.push('return out;');
  const fixed = new Set(fields.filter((f) => f.at === main && !f.random).map((f) => f.name));
  const tests = last.tests.map((t, i): SignTest => ({
    url: parts[0].tests[i].url, method: t.method, time: parts.map((p) => p.tests[i].time).sort((a, b) => Number(b) - Number(a))[0],
    params: Object.fromEntries([...Object.entries(t.params), ...parts.flatMap((p) => Object.entries(p.tests[i].params).filter(([k]) => strays.includes(k)))].filter(([k]) => !fixed.has(k))),
    expect: Object.assign({}, ...parts.map((p) => p.tests[i].expect)) as SignTest['expect'],
  }));
  const js = 'function (url, path, params, time, secret, method) {\n' + L.join('\n').split('\n').map((x) => '  ' + x).join('\n') + '\n}';
  const body = [...bodies][0];
  return { draft: { signer: { endpoint: last.signer.endpoint, fields, js, ...(body ? { body } : {}), unsure: [...new Set(parts.flatMap((p) => p.signer.unsure))] }, tests, main, names } };
}

/** 那边的环境里没有的：核对时也拿掉，用到了就算不出 */
const ABSENT = ['window', 'self', 'document', 'TextEncoder', 'TextDecoder', 'btoa', 'atob', 'crypto', 'URL', 'URLSearchParams', 'Buffer', 'Promise', 'require', 'fetch', 'XMLHttpRequest', 'CryptoJS'];
/** 在沙箱页里跑的核对程序：每个函数、每组输入的结果，出错的写成 { error } */
export function checkCode(list: { js: string; calls: unknown[][] }[]): string {
  const calls = list.map((x) => '[(' + x.js + '), ' + JSON.stringify(x.calls) + ']').join(',\n');
  return '(function (' + ABSENT.join(', ') + ') {\nvar all = [' + calls + '];\nreturn JSON.stringify(all.map(function (x) { return x[1].map(function (a) { try { return { value: x[0].apply(null, a) }; } catch (e) { return { error: String(e && e.message || e) }; } }); }));\n})()';
}
const pathOf = (url: string): string => { try { return new URL(url).pathname; } catch { return '/'; } };
export const signCalls = (tests: readonly SignTest[]): unknown[][] => tests.map((t) => [t.url, pathOf(t.url), t.params, t.time, '', t.method]);
export type CheckRow = { value?: unknown; error?: string }[];
const same = (got: unknown, want: Record<string, unknown>): boolean => !!got && typeof got === 'object' && Object.keys(got).length === Object.keys(want).length && Object.keys(want).every((k) => (got as Record<string, unknown>)[k] === want[k]);

/** 核对的结果（和 drafts 一一对应；why：有写不成的写法时的原因）：全部逐字相同的才要。文件里放 3 组输入，参数不一样的优先 */
export function settleSigner(drafts: readonly SignerDraft[], rows: readonly CheckRow[], why?: string): { signer: Signer; draft: SignerDraft } | { no: string } {
  const exact = drafts.map((d, i) => d.tests.filter((t, k) => same(rows[i]?.[k]?.value, t.expect)).length);
  const ok = drafts.filter((d, i) => exact[i] === d.tests.length && d.tests.length > 0);
  if (!ok.length) {
    if (why) return { no: why };
    const best = Math.max(0, ...exact), err = rows.flat().find((x) => x.error)?.error;
    return { no: '写成函数以后，抓到的 ' + (drafts[0]?.tests.length ?? 0) + ' 个请求里只有 ' + best + ' 个算得和线上一样' + (err ? '（' + err + '）' : '') };
  }
  const d = ok[0], n = d.tests.length, picked: SignTest[] = [], keys = new Set<string>();
  for (const again of [false, true]) for (const t of d.tests) {
    const k = JSON.stringify([t.url, t.params]);
    if (picked.length < 3 && !picked.includes(t) && (again || !keys.has(k))) { picked.push(t); keys.add(k); }
  }
  const unsure = [...d.signer.unsure, ...ok.slice(1).flatMap((x) => x.other ?? []).slice(0, 2), ...(n === 1 ? ['只核对过 1 个请求'] : [])];
  const { endpoint, fields, js, body } = d.signer;
  return { signer: { endpoint, fields, js, ...(body ? { body } : {}), verified: { samples: n, exact: n }, unsure, tests: picked }, draft: d };
}

// ── 响应解密 ──
export const DECRYPT_INPUT_MAX = 512 * 1024;
/** 返回内容里的位置写成那边的写法：data.list[0] → data.list.0，整段是空的 */
export const inputPath = (path: string): string => (path === '(正文)' ? '' : path.replace(/\[(\d+)\]/g, '.$1').replace(/^\./, ''));
/** 密钥、IV 都定了的一段密文写成函数。写不成的给原因 */
export function decrypterOf(h: CipherHit, at: { endpoint: Decrypter['endpoint']; path: string; value: string }): { d: Decrypter } | { no: string } {
  const value = at.value.trim();
  if (h.input === '二进制') return { no: '返回内容是二进制的' };
  if (h.compressed) return { no: '解密后还有一层压缩' };
  if (h.sbox) return { no: 'AES 的 S 盒改过' };
  if (h.text === null) return { no: '解出来的不是文本' };
  if (h.ivUnknown || h.ivLikely) return { no: 'IV 没有确定' };
  if (value.length > DECRYPT_INPUT_MAX) return { no: '密文太长（超过 512 KB）' };
  const names = new Set(['obText', 'obUnhex', ...(h.input === 'Base64' ? ['obUnb64'] : [])]);
  const bytes = (b: ArrayLike<number>): string => "obUnhex('" + hexOf(Uint8Array.from(b)) + "')";
  const L = ["if (value.charAt(0) === '\"') value = JSON.parse(value);", 'var data = ' + (h.input === 'Base64' ? 'obUnb64' : 'obUnhex') + '(value);'];
  if (h.algo === 'RC4') {
    if (h.derived) return { no: 'RC4 的密钥是从口令派生的' };
    names.add('obRc4');
    L.push('return obText(obRc4(' + bytes(h.key.bytes) + ', data));');
  } else {
    const fn = CIPHER_FN[h.algo], size = h.algo === 'AES' || h.algo === 'SM4' ? 16 : 8, gcm = h.mode === 'GCM', mode = gcm ? 'CTR' : h.mode;
    if (!mode) return { no: '不知道是哪种模式' };
    names.add(fn).add('obOpen').add('obUnpad');
    if (h.derived) {
      names.add('obEvp');
      const kl = h.derived.key.length, il = mode === 'ECB' ? 0 : size;
      L.push('var ki = obEvp(' + bytes(h.key.bytes) + ', data.slice(8, 16), ' + (kl + il) + '), key = ki.slice(0, ' + kl + '), iv = ' + (il ? 'ki.slice(' + kl + ')' : 'null') + ';', 'data = data.slice(16);');
    } else {
      L.push('var key = ' + bytes(h.key.bytes) + ';');
      const n = gcm ? h.inputBytes - h.plain.length - 16 : size;
      if (mode === 'ECB') L.push('var iv = null;');
      else if (h.ivRule === 'prefix') L.push('var iv = data.slice(0, ' + n + ');', 'data = data.slice(' + n + ');');
      else if (h.ivRule === 'key') L.push('var iv = key.slice(0, ' + n + ');');
      else if (h.ivRule === 'zero') L.push('var iv = ' + bytes(new Uint8Array(n)) + ';');
      else if (h.iv) L.push('var iv = ' + bytes(h.iv.bytes) + ';');
      else return { no: 'IV 没有确定' };
      // GCM：12 字节的 IV 后面接计数器，从 2 开始；最后 16 个字节是认证标签
      if (gcm) { if (h.ivRule !== 'prefix' && h.iv?.bytes.length !== 12 || h.ivRule === 'prefix' && n !== 12) return { no: 'GCM 的 IV 不是 12 个字节' }; L.push('iv = iv.concat([0, 0, 0, 2]);', 'data = data.slice(0, -16);'); }
    }
    L.push('return obText(obUnpad(obOpen(' + fn + '(key), ' + lit(mode) + ', data, iv), ' + size + ', ' + lit(h.padding ?? 'None') + '));');
  }
  const js = 'function (value) {\n' + (runtimeFor(names) + '\n' + L.join('\n')).split('\n').map((x) => '  ' + x).join('\n') + '\n}';
  return { d: { endpoint: at.endpoint, input: inputPath(at.path), js, tests: [{ input: value, expect: h.text }] } };
}
export const decryptPassed = (d: Decrypter, row: CheckRow | undefined): boolean => d.tests.length > 0 && d.tests.every((t, i) => row?.[i]?.value === t.expect);
