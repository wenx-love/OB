/**
 * 2026-12-16 用户（剑鱼标讯，J.AESDecrypt 上点「复现代码」）：「对实际使用 WebCrypto crypto.subtle 的 AES-CTR（以及后续能识别的标准 AES 用法），
 * 不要只切 iframe 包装函数。识别实际算法、key、counter/iv、密文，生成能在 Node 直接运行的复现代码……输入照断点时这次的值，运行结果和页面一致……
 * 不要按域名或函数名硬编码」。
 *
 * 认的是断点时这次调用的值，不看函数叫什么、在哪个网站：
 *   - 解密：参数里的每一段文字、字节轮流当密文，其余的（还有函数里写死的、闭包里读到的）当密钥、IV，在本地按标准算法解（cipher-search.ts）。
 *     解得通、解出来的又就是页面这次返回的，算法、密钥、IV 就都定了；
 *   - 加密：页面返回的当密文，解出来正好是某个参数，就是它加的。
 * 返回的不一定是明文本身：{ 某个名字: 明文 }、JSON.parse(明文) 或它的一项、字节，都照页面这次返回的样子写。
 */
import {
  type Bytes, type CipherMode, type CipherName, type Padding, aesGcmDecrypt, base64Bytes, base64Of, blockCipher, concatBytes, decryptMode, evpBytesToKey, hexBytes, hexOf, KEY_SIZES, rc4, unpad,
  utf8Bytes, utf8Text,
} from './algo-kit.js';
import { isBinaryString, latin1Bytes } from './binary-payload.js';
import { cipherName, keyMaterial, searchCipher, type CipherHit, type KeyMaterial, type SecretSource } from './cipher-search.js';
import { secretLiterals } from './decrypt-sites.js';
import { BYTES_KEY, type ExportValues } from './function-export.js';
import { parseCode } from './parser.js';

type Step = string | number;
/** 值在第几个参数里的哪一项（json：这个参数是一段 JSON 文字，先 JSON.parse） */
export interface ArgRef { arg: number; json?: true; path: Step[] }
interface Leaf { ref: ArgRef; text?: string; bytes?: Bytes }

/** 密钥、IV 从哪来、怎么变成字节 */
export interface SecretUse {
  /** 从参数来；写死的没有 */
  ref?: ArgRef;
  /** 写死的（函数里的常量、闭包里读到的值）：原来的写法，和它是什么 */
  fixed?: { text?: string; from: string };
  how: 'utf8' | 'hex' | 'base64' | 'bytes';
  /** 先变一次：取前几个字符；算摘要（upper：十六进制写成大写；cut：取其中一段）；IV 后面接计数器的起点凑满一个分组 */
  derive?: { kind: 'head'; n: number } | { kind: 'digest'; algo: 'md5' | 'sha256'; hex: boolean; upper?: boolean; cut?: [number, number] } | { kind: 'counter'; tail: number[] };
  bytes: Bytes;
}

/** 页面返回的样子 */
export type Shape =
  | { kind: 'text' }
  | { kind: 'bytes'; type: string }
  | { kind: 'encoded'; as: 'base64' | 'base64url' | 'hex' | 'HEX'; bare?: true }
  /** JSON.parse(明文)，或它的一项（str：这一项是文字） */
  | { kind: 'json'; path: Step[]; str?: true }
  /** 一个对象：解出来的几项，其余的照这次的值写（先后和页面的一样） */
  | { kind: 'object'; items: ({ key: string; shape: Shape } | { key: string; value: unknown })[] };

/** 页面算出的结果（面板读到的）。path、keys、parsed：读到的是返回值的哪一部分（call-finish.ts 的 FinishPlan） */
export interface PageResult { value: unknown; path?: string[]; keys?: string[]; parsed?: boolean }

export interface CipherCall {
  op: 'decrypt' | 'encrypt';
  /** AES-128-CTR */
  name: string;
  algo: CipherName | 'RC4';
  mode: CipherMode | 'GCM' | null;
  padding: Padding | null;
  /** 解密：密文在哪；加密：明文在哪（json：整个参数 JSON.stringify 以后才是明文） */
  input: { ref: ArgRef; as: 'base64' | 'hex' | 'bytes' | 'latin1' | 'text' | 'json' };
  key: SecretUse;
  /** 密钥是 CryptoJS 的口令（真正的密钥、IV 是从它和密文里的盐派生的） */
  passphrase?: true;
  iv: SecretUse | null;
  /** IV 不是另外给的：带在密文开头、全 0、与密钥相同 */
  ivRule?: 'prefix' | 'zero' | 'key';
  /** 带在密文开头的 IV 有几个字节；加密时页面这次用的是什么（十六进制；口令的盐也是） */
  ivBytes?: number;
  ivHex?: string;
  /** 只有一个分组：这几种模式算出来也一样（CTR、CFB、OFB 之间；ECB 和 IV 全 0 的 CBC 之间） */
  also?: CipherMode[];
  /** 明文开头有 BOM，页面返回的没有 */
  bom?: true;
  compressed?: 'gzip' | 'zlib';
  shape: Shape;
  /** 本地算出的和页面这次的一样；页面的结果没有拿到时 null */
  same: boolean | null;
  /** 密文里计数器最后 32 位会进位（crypto-js 的 CTR 不往前进位） */
  wraps?: true;
}

const sameBytes = (a: Bytes, b: Bytes): boolean => a.length === b.length && a.every((x, i) => x === b[i]);
const hasBom = (b: Bytes): boolean => b.length > 3 && b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf;

/** pageJsonExpression 写成的字节、一串 0～255 的数字 → 字节 */
function bytesIn(v: unknown): { bytes: Bytes; type: string } | null {
  if (Array.isArray(v)) return v.length >= 8 && v.length <= 1 << 20 && v.every((x) => Number.isInteger(x) && x >= 0 && x <= 255) ? { bytes: Uint8Array.from(v as number[]), type: 'Array' } : null;
  const o = v as Record<string, unknown> | null;
  if (!o || typeof o !== 'object' || typeof o[BYTES_KEY] !== 'string' || !Array.isArray(o.v)) return null;
  return /^(ArrayBuffer|Uint8Array|Uint8ClampedArray|Int8Array)$/.test(o[BYTES_KEY]) ? { bytes: Uint8Array.from(o.v as number[], (x) => x & 255), type: o[BYTES_KEY] } : null;
}

/** 参数里的每一段文字、字节 */
function leavesOf(args: unknown[]): Leaf[] {
  const out: Leaf[] = [];
  const walk = (v: unknown, ref: ArgRef, depth: number): void => {
    if (out.length >= 200) return;
    if (typeof v === 'string') {
      out.push({ ref, text: v });
      if (!ref.json && !ref.path.length && /^\s*[[{]/.test(v) && v.length <= 1 << 20) { try { walk(JSON.parse(v), { ...ref, json: true }, depth + 1); } catch { /* 不是 JSON */ } }
      return;
    }
    const b = bytesIn(v);
    if (b) { out.push({ ref, bytes: b.bytes }); return; }
    if (!v || typeof v !== 'object' || depth > 4) return;
    for (const [k, x] of Object.entries(v)) walk(x, { ...ref, path: [...ref.path, Array.isArray(v) ? Number(k) : k] }, depth + 1);
  };
  args.forEach((v, arg) => walk(v, { arg, path: [] }, 0));
  return out;
}

/** 两个纯数据是不是一样（键的先后不算） */
export function sameData(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a), kb = Object.keys(b);
  return ka.length === kb.length && ka.every((k) => Object.prototype.hasOwnProperty.call(b, k) && sameData((a as any)[k], (b as any)[k]));
}

/** 明文 JSON 里的哪一项和页面返回的一样（先看整个，再一层层往里） */
function jsonPath(root: unknown, value: unknown): Step[] | null {
  if (!value || typeof value !== 'object' || !Object.keys(value).length) { if (typeof value !== 'string' || value.length < 4) return null; }
  let level: { v: unknown; path: Step[] }[] = [{ v: root, path: [] }], seen = 0;
  for (let depth = 0; depth < 5 && level.length; depth++) {
    const next: typeof level = [];
    for (const x of level) {
      if (sameData(x.v, value)) return x.path;
      if (!x.v || typeof x.v !== 'object') continue;
      for (const [k, y] of Object.entries(x.v)) { if (++seen > 4000) return null; next.push({ v: y, path: [...x.path, Array.isArray(x.v) ? Number(k) : k] }); }
    }
    level = next;
  }
  return null;
}
const parsed = (text: string | null): unknown => { if (text === null) return undefined; try { return JSON.parse(text); } catch { return undefined; } };

/** 字节写成文字的几种写法里，哪一种就是 value */
function encodedAs(b: Bytes, value: string): Shape | null {
  const hex = hexOf(b);
  if (value === hex) return { kind: 'encoded', as: 'hex' };
  if (value === hex.toUpperCase()) return { kind: 'encoded', as: 'HEX' };
  const b64 = base64Of(b), url = b64.replace(/\+/g, '-').replace(/\//g, '_');
  for (const [s, as] of [[b64, 'base64'], [url, 'base64url']] as const) {
    if (value === s) return { kind: 'encoded', as };
    if (value === s.replace(/=+$/, '')) return { kind: 'encoded', as, bare: true };
  }
  return null;
}

/** 页面返回的 value 是怎么由明文（text：按 UTF-8 的文字）来的；看不出时 null */
function shapeOf(plain: Bytes, text: string | null, value: unknown, cipherOut: boolean, depth = 0): Shape | null {
  if (typeof value === 'string') {
    if (text !== null && value === text) return { kind: 'text' };
    if (cipherOut || value.length >= 8) { const e = encodedAs(plain, value); if (e) return e; }
  }
  const b = bytesIn(value);
  if (b) return sameBytes(b.bytes, plain) ? { kind: 'bytes', type: b.type } : null;
  const data = cipherOut ? undefined : parsed(text);
  if (data !== undefined) { const path = jsonPath(data, value); if (path) return { kind: 'json', path, ...(typeof value === 'string' ? { str: true as const } : {}) }; }
  if (!value || typeof value !== 'object' || Array.isArray(value) || depth > 2) return null;
  const items = Object.entries(value).map(([key, v]) => {
    const s = (typeof v === 'string' && v.length < 4) || v === null || typeof v === 'number' || typeof v === 'boolean' ? null : shapeOf(plain, text, v, cipherOut, depth + 1);
    return s ? { key, shape: s } : { key, value: v };
  });
  return items.some((x) => 'shape' in x) ? { kind: 'object', items } : null;
}

/** 页面的结果只读到一部分的（(await f()).data、const { data } = await f()、JSON.parse(await f())）：照样写成函数返回的样子 */
function resultShape(plain: Bytes, text: string | null, got: PageResult, cipherOut: boolean): Shape | null {
  let s: Shape | null;
  if (got.parsed) s = text !== null && sameData(parsed(text), got.value) ? { kind: 'text' } : null;
  else s = shapeOf(plain, text, got.value, cipherOut);
  for (const key of [...(got.path ?? [])].reverse()) s = s && { kind: 'object', items: [{ key, shape: s }] };
  return s;
}

const HOW: Record<KeyMaterial['how'], SecretUse['how']> = { 'UTF-8 文本': 'utf8', 十六进制: 'hex', Base64: 'base64', 字节: 'bytes' };
const SOURCE = /^(?:(MD5|SHA-256)\()?(#\d+|=\d+)(\+ctr)?/;
/** 试的时候来源写成 #几（第几段参数）、=几（写死的第几个），按常见做法变过的（cipher-search.ts 的 keyMaterial）写在它前后：认回来 */
function useOf(m: KeyMaterial, leaves: Leaf[], fixed: SecretSource[]): SecretUse | null {
  const from = m.source.from, hit = SOURCE.exec(from);
  if (!hit) return null;
  const at = Number(hit[2].slice(1)), leaf = hit[2][0] === '#' ? leaves[at] : undefined, lit = hit[2][0] === '=' ? fixed[at] : undefined;
  if (!leaf && !lit) return null;
  const base = { ...(leaf ? { ref: leaf.ref } : { fixed: { from: lit!.from, ...(typeof lit!.text === 'string' ? { text: lit!.text } : {}) } }), bytes: m.bytes };
  if (hit[3]) { const t = /\+ctr (\w+) (\d+)$/.exec(from)!; return { ...base, how: t[1] as SecretUse['how'], derive: { kind: 'counter', tail: [...m.bytes.subarray(16 - Number(t[2]))] } }; }
  if (!m.source.derived) return { ...base, how: HOW[m.how] };
  if (hit[1]) {
    const cut = /前 (\d+) 个字符/.exec(from), mid = /中间 16 个字符/.test(from);
    return { ...base, how: 'utf8', derive: { kind: 'digest', algo: hit[1] === 'MD5' ? 'md5' : 'sha256', hex: /十六进制/.test(from), ...(/大写/.test(from) ? { upper: true } : {}), ...(cut ? { cut: [0, Number(cut[1])] as [number, number] } : mid ? { cut: [8, 24] as [number, number] } : {}) } };
  }
  const n = /的前 (\d+) 个字符$/.exec(from);
  return n ? { ...base, how: 'utf8', derive: { kind: 'head', n: Number(n[1]) } } : null;
}

const MAX_TEXT = 1 << 21;
const sizeOf = (l: Leaf): number => l.bytes?.length ?? l.text!.length;
type Raw = { bytes: Bytes; as: 'base64' | 'hex' | 'bytes' | 'latin1' };
/** 去掉空白：后端给的 Base64 常常 76 个字符一换行，末尾也可能多一个换行 */
const solid = (t: string): string => t.replace(/\s+/g, '');
/** 一段文字、字节当密文的读法（十六进制的也是合法的 Base64：两种都试） */
function rawsOf(l: Leaf): Raw[] {
  if (l.bytes) return [{ bytes: l.bytes, as: 'bytes' }];
  const t = solid(l.text!), hex = hexBytes(t), b64 = base64Bytes(t);
  return [...(hex ? [{ bytes: hex, as: 'hex' as const }] : []), ...(b64 ? [{ bytes: b64, as: 'base64' as const }] : []), ...(isBinaryString(l.text!) ? [{ bytes: latin1Bytes(l.text!), as: 'latin1' as const }] : [])];
}

/** 密钥、IV 的来源：参数里的每一段（当密文的那一段除外）、写死的、8 或 12 字节的 IV 后面接上计数器 */
function sourcesOf(leaves: Leaf[], skip: Leaf | null, fixed: SecretSource[]): SecretSource[] {
  const out: SecretSource[] = [];
  leaves.forEach((l, i) => {
    if (l === skip || !sizeOf(l) || (l.bytes && l.bytes.length > 256)) return;
    out.push({ from: '#' + i, near: true, ...(l.bytes ? { bytes: l.bytes } : { text: l.text! }) });
  });
  fixed.forEach((s, i) => out.push({ from: '=' + i, ...(s.text !== undefined ? { text: s.text } : {}), ...(s.bytes ? { bytes: s.bytes } : {}), ...(s.near ? { near: true } : {}) }));
  const short: SecretSource[] = [];
  for (const s of out) {
    const t = s.text !== undefined && s.text.length <= 24 ? s.text : null;
    const forms: [string, Bytes | null][] = s.bytes ? [['bytes', Uint8Array.from(s.bytes)]] : t !== null ? [['utf8', utf8Bytes(t)], ['hex', hexBytes(t)], ['base64', base64Bytes(t)]] : [];
    for (const [how, b] of forms) if (s.near && b && (b.length === 12 || b.length === 8)) for (const last of [0, 1]) {
      const full = new Uint8Array(16);
      full.set(b); full[15] = last;
      short.push({ from: s.from + '+ctr ' + how + ' ' + (16 - b.length), bytes: full, near: true });
    }
  }
  return [...out, ...short];
}

const STREAM: CipherMode[] = ['CTR', 'CFB', 'OFB'];
/** 只有一个分组（one）时，哪几种模式算出来也一样 */
function alike(mode: CipherCall['mode'], rule: CipherCall['ivRule'], one: boolean): CipherMode[] | null {
  if (!one || !mode || mode === 'GCM') return null;
  return STREAM.includes(mode) ? STREAM.filter((x) => x !== mode) : mode === 'ECB' ? ['CBC'] : mode === 'CBC' && rule === 'zero' ? ['ECB'] : null;
}
/** 算出来一样的几种里，函数的写法（hint）提到哪种就是哪种（AES-CTR、mode.CBC、aes-128-cbc） */
function byHint(m: CipherCall, hint: string): CipherCall {
  const says = (x: string): boolean => new RegExp(x, 'i').test(hint), to = m.also && m.mode && !says(m.mode) ? m.also.find(says) : undefined;
  if (!to) return m;
  const { ivRule, ...rest } = m, rule = to === 'CBC' ? 'zero' as const : to === 'ECB' ? undefined : ivRule;
  return { ...rest, ...(rule ? { ivRule: rule } : {}), mode: to, name: m.name.replace(/[A-Z]+$/, to), also: alike(to, rule, true)! };
}

/** 页面的结果在手里时要找的：明文只能是 known 里的一个；页面返回的是解析过的 JSON 时（json）明文开头是 { 或 [ */
interface Goal<T> { known: Bytes[]; json: boolean; judge(plain: Bytes, text: string | null): { got: T; bits: number } | null }
interface Found<T> {
  algo: CipherCall['algo']; mode: CipherCall['mode']; padding: Padding | null; key: KeyMaterial; iv: KeyMaterial | null;
  ivRule?: CipherCall['ivRule']; ivBytes?: number; ivValue: Bytes | null; also?: CipherMode[]; passphrase?: true; plain: Bytes; got: T;
}

/**
 * 明文（或它的开头）已经知道：每把密钥、每个 IV、每种模式先只解第一个分组，对得上的再整段解、去填充、和页面的结果逐字比
 */
function knownSearch<T>(raw: Bytes, sources: SecretSource[], goal: Goal<T>, until: number): Found<T> | null {
  if (raw.length < 4) return null;
  let tried = 0;
  const starts = (b: Bytes): boolean => goal.known.some((k) => { const n = Math.min(b.length, k.length); for (let i = 0; i < n; i++) if (b[i] !== k[i]) return false; return n > 0; })
    || (goal.json && jsonStart(b));
  const full = (plain: Bytes, extra: number): { got: T } | null => {
    const r = goal.judge(plain, utf8Text(plain));
    return r && r.bits + extra >= 27 + Math.log2(tried + 1) ? r : null;
  };
  const texts = sources.filter((s) => s.text !== undefined && !s.from.includes('+ctr'));
  // CryptoJS 的口令：密文开头是 Salted__ 和 8 个字节的盐
  if (raw.length >= 24 && utf8Text(raw.subarray(0, 8)) === 'Salted__') {
    const salt = raw.subarray(8, 16), body = raw.subarray(16);
    for (const s of texts) for (const [algo, kl, il] of [['AES', 32, 16], ['3DES', 24, 8], ['DES', 8, 8]] as const) {
      tried++;
      const d = evpBytesToKey(utf8Bytes(s.text!), salt, kl, il), c = blockCipher(algo, d.key)!;
      const out = decryptMode(c, 'CBC', body, d.iv), plain = out && unpad(out, il, 'PKCS7'), r = plain && full(plain, 8);
      if (plain && r) return { algo, mode: 'CBC', padding: 'PKCS7', key: { bytes: d.key, how: 'UTF-8 文本', source: s }, iv: null, ivValue: salt, ivBytes: 8, passphrase: true, plain, got: r.got };
    }
    return null;
  }
  const mats = keyMaterial(sources).slice(0, 400);
  for (const m of mats) for (const algo of Object.keys(KEY_SIZES) as CipherName[]) {
    if (Date.now() > until) return null;
    const c = blockCipher(algo, m.bytes);
    if (!c) continue;
    const bs = c.blockSize, tmp = new Uint8Array(bs);
    type Try = { iv: Bytes; from: number; m: KeyMaterial | null; rule?: CipherCall['ivRule'] };
    const ivs: Try[] = [
      ...mats.filter((x) => x.bytes.length === bs && x !== m).map((x) => ({ iv: x.bytes, from: 0, m: x })), ...(raw.length > bs ? [{ iv: raw.subarray(0, bs), from: bs, m: null, rule: 'prefix' as const }] : []),
      { iv: new Uint8Array(bs), from: 0, m: null, rule: 'zero' }, ...(m.bytes.length >= bs ? [{ iv: m.bytes.subarray(0, bs), from: 0, m: null, rule: 'key' as const }] : []),
    ];
    const whole = (mode: CipherMode, x: Try | null): Found<T> | null => {
      const data = x ? raw.subarray(x.from) : raw, out = decryptMode(c, mode, data, x?.iv ?? null);
      for (const padding of out ? (['PKCS7', 'None', 'ANSI X.923', 'Zero'] as Padding[]) : []) {
        // 流式模式不用填充；明文正好是分组的整数倍时，才可能是按分组填充过的
        if (padding !== 'None' && mode !== 'ECB' && mode !== 'CBC' && data.length % bs !== 0) continue;
        const plain = unpad(out!, bs, padding), r = plain && plain.length >= 1 && full(plain, padding === 'PKCS7' ? 8 * (out!.length - plain.length) : 0);
        if (!plain || !r) continue;
        const also = alike(mode, x?.rule, data.length <= bs);
        return {
          algo, mode, padding, key: m, iv: x?.m ?? null, ...(x?.rule ? { ivRule: x.rule } : {}), ...(x?.rule === 'prefix' ? { ivBytes: bs } : {}), ivValue: x?.iv ?? null,
          ...(also ? { also } : {}), plain, got: r.got,
        };
      }
      return null;
    };
    if (raw.length % bs === 0) {
      tried++;
      c.decryptBlock(raw, 0, tmp, 0);
      const hit = starts(tmp) && whole('ECB', null);
      if (hit) return hit;
    }
    for (const x of ivs) {
      const first = raw.subarray(x.from, x.from + bs);
      if (first.length === bs && (raw.length - x.from) % bs === 0) {
        tried++;
        c.decryptBlock(first, 0, tmp, 0);
        for (let i = 0; i < bs; i++) tmp[i] ^= x.iv[i];
        const hit = starts(tmp) && whole('CBC', x);
        if (hit) return hit;
      }
      tried += 3;
      c.encryptBlock(x.iv, 0, tmp, 0);
      if (starts(first.map((b, i) => b ^ tmp[i]))) for (const mode of STREAM) { const hit = whole(mode, x); if (hit) return hit; }
    }
    if (algo === 'AES') for (const x of [...mats.filter((y) => y !== m && (y.bytes.length === 12 || y.bytes.length === 16)).map((y) => ({ iv: y.bytes, from: 0, m: y as KeyMaterial | null })), { iv: raw.subarray(0, 12), from: 12, m: null }, { iv: raw.subarray(0, 16), from: 16, m: null }]) {
      const data = raw.subarray(x.from);
      if (data.length < 17) continue;
      tried++;
      if (x.iv.length === 12) {
        c.encryptBlock(concatBytes(x.iv, Uint8Array.of(0, 0, 0, 2)), 0, tmp, 0);
        if (!starts(data.subarray(0, Math.min(16, data.length - 16)).map((b, i) => b ^ tmp[i]))) continue;
      } else if (data.length > 1 << 16) continue;
      const plain = aesGcmDecrypt(m.bytes, x.iv, data), r = plain && full(plain, 128);
      if (plain && r) return { algo, mode: 'GCM', padding: 'None', key: m, iv: x.m, ...(x.m ? {} : { ivRule: 'prefix' as const, ivBytes: x.from }), ivValue: x.iv, plain, got: r.got };
    }
  }
  for (const s of sources.filter((x) => !x.from.includes('+ctr'))) {
    const forms: [KeyMaterial['how'], Bytes | null][] = s.bytes ? [['字节', Uint8Array.from(s.bytes)]] : [['UTF-8 文本', utf8Bytes(s.text!)], ['十六进制', hexBytes(s.text!)], ['Base64', base64Bytes(s.text!)]];
    for (const [how, k] of forms) {
      if (!k || !k.length || k.length > 256) continue;
      tried++;
      if (!starts(rc4(k, raw.subarray(0, 16)))) continue;
      const plain = rc4(k, raw), r = full(plain, 0);
      if (r) return { algo: 'RC4', mode: null, padding: null, key: { bytes: k, how, source: s }, iv: null, ivValue: null, plain, got: r.got };
    }
  }
  return null;
}
/** 像一段 JSON 的开头 */
function jsonStart(b: Bytes): boolean {
  let i = hasBom(b) ? 3 : 0;
  while (i < b.length && (b[i] === 32 || b[i] === 10 || b[i] === 13 || b[i] === 9)) i++;
  if (b[i] !== 0x7b && b[i] !== 0x5b) return false;
  for (; i < b.length; i++) if (b[i] < 32 && b[i] !== 10 && b[i] !== 13 && b[i] !== 9) return b.length - i <= 16 && b[i] === b.length - i;
  return true;
}

/** crypto-js 的 CTR 只在最后 32 位上加 1：这段密文解到中途会不会进位 */
function wraps32(mode: CipherCall['mode'], iv: Bytes | null, length: number): boolean {
  return mode === 'CTR' && !!iv && iv.length === 16 && ((iv[12] << 24) | (iv[13] << 16) | (iv[14] << 8) | iv[15]) >>> 0 > 0xffffffff - (Math.ceil(length / 16) - 1);
}
const nameOf = (h: { algo: CipherCall['algo']; mode: CipherCall['mode']; key: KeyMaterial }): string => (h.algo === 'AES' ? 'AES-' + h.key.bytes.length * 8 : h.algo) + (h.mode ? '-' + h.mode : '');

type Parts = Omit<CipherCall, 'op' | 'input' | 'shape' | 'same'>;
function partsOf(f: Found<unknown>, leaves: Leaf[], fixed: SecretSource[], length: number): Parts | null {
  const key = useOf(f.key, leaves, fixed), iv = f.iv ? useOf(f.iv, leaves, fixed) : null;
  if (!key || (f.iv && !iv)) return null;
  return {
    name: nameOf(f), algo: f.algo, mode: f.mode, padding: f.padding, key, iv, ...(f.passphrase ? { passphrase: true as const } : {}), ...(f.ivRule ? { ivRule: f.ivRule } : {}), ...(f.ivBytes ? { ivBytes: f.ivBytes } : {}),
    ...(f.ivValue && (f.ivRule === 'prefix' || f.passphrase) ? { ivHex: hexOf(f.ivValue) } : {}), ...(f.also ? { also: f.also } : {}), ...(wraps32(f.mode, f.ivValue, length) ? { wraps: true as const } : {}),
  };
}

/** 页面的结果里有的文字、字节（连同它们是十六进制、Base64 时解出来的字节）：明文只能是其中之一 */
function plainsIn(got: PageResult): Bytes[] {
  const out: Bytes[] = [];
  for (const l of leavesOf([got.value])) {
    if (l.ref.json) continue;
    if (l.bytes) { out.push(l.bytes); continue; }
    if (!l.text) continue;
    const u = utf8Bytes(l.text), h = hexBytes(l.text), b = l.text.length >= 8 ? base64Bytes(l.text) : null;
    out.push(u, Uint8Array.of(0xef, 0xbb, 0xbf, ...u.subarray(0, 64)), ...(h?.length ? [h] : []), ...(b?.length ? [b] : []));
  }
  return out;
}

/** 切出的代码里写死的、断点时页面里读到的值（values）：可能是密钥、IV */
export function fixedSources(pieces: string[], values: ExportValues): SecretSource[] {
  const out: SecretSource[] = [];
  for (const code of pieces) {
    try { for (const s of secretLiterals(parseCode(code), [{ start: 0, end: code.length }], '')) out.push({ from: s.from, near: true, ...(s.text !== undefined ? { text: s.text } : {}), ...(s.bytes ? { bytes: s.bytes } : {}) }); } catch { /* 解析不了的不看 */ }
  }
  for (const [name, json] of Object.entries(values)) {
    let v: unknown;
    try { v = JSON.parse(json); } catch { continue; }
    for (const l of leavesOf([v])) if (sizeOf(l) && sizeOf(l) <= 256) out.push({ from: '断点时页面里的 ' + name, near: true, ...(l.bytes ? { bytes: l.bytes } : { text: l.text! }) });
  }
  return out;
}

/**
 * 这次调用是不是一次标准的加密、解密。fixed：函数里写死的、闭包里读到的字符串和字节（可能是密钥、IV）；
 * hint：函数的写法（模式的名字写在里面时，分不清的几种按它说）。页面的结果没有拿到（got 为 null）时只看解出来读不读得通
 */
export function matchCipherCall(q: { args: unknown[]; got?: PageResult | null; fixed?: SecretSource[]; hint?: string; maxMs?: number }): CipherCall | null {
  const m = matchCall(q);
  return m && byHint(m, q.hint ?? '');
}
function matchCall(q: { args: unknown[]; got?: PageResult | null; fixed?: SecretSource[]; maxMs?: number }): CipherCall | null {
  const until = Date.now() + (q.maxMs ?? 4000);
  const leaves = leavesOf(q.args), fixed = q.fixed ?? [], got = q.got ?? null;
  const inputs = leaves.filter((l) => sizeOf(l) >= 4 && sizeOf(l) <= MAX_TEXT).sort((a, b) => sizeOf(b) - sizeOf(a)).slice(0, 8);
  if (got) {
    const size = JSON.stringify(got.value)?.length ?? 0, json = !!got.parsed || (!!got.value && typeof got.value === 'object' && !bytesIn(got.value)) || (typeof got.value === 'string' && !got.path?.length);
    const goal: Goal<Shape> = {
      known: plainsIn(got), json,
      judge: (plain, text) => { const shape = resultShape(plain, text, got, false); return shape ? { got: shape, bits: 8 * Math.min(plain.length, size) + (needsJson(shape) ? plain.length : 0) } : null; },
    };
    for (const c of inputs) for (const r of rawsOf(c)) {
      const f = knownSearch(r.bytes, sourcesOf(leaves, c, fixed), goal, until), p = f && partsOf(f, leaves, fixed, r.bytes.length);
      // 流式的加密、解密是同一个运算：读得通的是参数、读不通的是结果，就是加密（下面 encryptCall 认）
      if (f && !f.ivRule && f.padding !== 'PKCS7' && utf8Text(f.plain) === null && utf8Text(r.bytes) !== null) continue;
      if (f && p) return { op: 'decrypt', ...p, input: { ref: c.ref, as: r.as }, shape: f.got, same: true, ...(hasBom(f.plain) ? { bom: true as const } : {}) };
    }
    const e = encryptCall(q.args, leaves, fixed, got, until);
    if (e) return e;
  }
  // 页面的结果没有拿到、明文还压缩过、页面返回前又改过：看解出来的读不读得通
  let other: CipherCall | null = null;
  for (const c of inputs.filter((l) => sizeOf(l) >= 8)) {
    if (Date.now() > until) break;
    const whole = c.text === undefined ? '' : solid(c.text);
    const { hit } = searchCipher(c.bytes ? hexOf(c.bytes) : hexBytes(whole) || base64Bytes(whole) ? whole : c.text!, sourcesOf(leaves, c, fixed), { maxMs: Math.max(50, until - Date.now()) });
    const m = hit && callOf(hit, c, leaves, fixed);
    if (!hit || !m) continue;
    const plain = hit.inflated ?? hit.plain, shape = got ? resultShape(plain, hit.text, got, false) : null;
    const call: CipherCall = { ...m, shape: shape ?? (hit.text !== null ? { kind: 'text' } : { kind: 'encoded', as: 'hex' }), same: got ? !!shape : null, ...(shape && hasBom(plain) ? { bom: true as const } : {}) };
    if (call.same !== false) return call;
    other ??= call;
  }
  return other;
}
const needsJson = (s: Shape): boolean => s.kind === 'json' || (s.kind === 'object' && s.items.some((x) => 'shape' in x && needsJson(x.shape)));

/** 认不回来源的、IV 只是猜的不要 */
function callOf(hit: CipherHit, c: Leaf, leaves: Leaf[], fixed: SecretSource[]): Omit<CipherCall, 'shape' | 'same'> | null {
  if (hit.ivUnknown || hit.ivLikely) return null;
  const key = useOf(hit.key, leaves, fixed), iv = hit.iv ? useOf(hit.iv, leaves, fixed) : null, bs = hit.algo === 'AES' || hit.algo === 'SM4' ? 16 : 8;
  if (!key || (hit.iv && !iv)) return null;
  const raw = c.bytes ?? (hit.input === '十六进制' ? hexBytes(solid(c.text!)) : hit.input === 'Base64' ? base64Bytes(solid(c.text!)) : latin1Bytes(c.text!));
  const also = alike(hit.mode, hit.ivRule, hit.inputBytes - (hit.ivRule === 'prefix' ? bs : 0) <= bs);
  const ivValue = hit.iv?.bytes ?? (hit.ivRule === 'prefix' ? raw?.subarray(0, bs) : hit.ivRule === 'key' ? hit.key.bytes.subarray(0, bs) : null) ?? null;
  return {
    op: 'decrypt', name: cipherName(hit), algo: hit.algo, mode: hit.mode, padding: hit.padding,
    input: { ref: c.ref, as: c.bytes ? 'bytes' : hit.input === '十六进制' ? 'hex' : hit.input === 'Base64' ? 'base64' : 'latin1' },
    key, ...(hit.derived ? { passphrase: true as const } : {}), iv, ...(hit.ivRule ? { ivRule: hit.ivRule } : {}),
    ...(hit.ivRule === 'prefix' ? { ivBytes: hit.mode === 'GCM' ? hit.inputBytes - hit.plain.length - 16 : bs } : {}), ...(hit.compressed ? { compressed: hit.compressed } : {}), ...(also ? { also } : {}),
    ...(wraps32(hit.mode, ivValue, hit.inputBytes) ? { wraps: true as const } : {}),
  };
}

/** 加密：页面返回的（或它的一项）当密文，解出来正好是某个参数 */
function encryptCall(args: unknown[], leaves: Leaf[], fixed: SecretSource[], got: PageResult, until: number): CipherCall | null {
  if (got.parsed) return null;
  // 明文：某一段参数，或者整个参数 JSON.stringify 以后的
  const plains: { ref: ArgRef; as: 'text' | 'json' | 'bytes'; bytes: Bytes }[] = [
    ...leaves.filter((l) => l.text || l.bytes).map((l) => (l.bytes ? { ref: l.ref, as: 'bytes' as const, bytes: l.bytes } : { ref: l.ref, as: 'text' as const, bytes: utf8Bytes(l.text!) })),
    ...args.map((v, arg) => ({ v, arg })).filter((x) => x.v && typeof x.v === 'object' && !bytesIn(x.v)).map((x) => ({ ref: { arg: x.arg, path: [] }, as: 'json' as const, bytes: utf8Bytes(JSON.stringify(x.v)) })),
  ];
  const goal: Goal<(typeof plains)[number]> = { known: plains.map((p) => p.bytes), json: false, judge: (plain) => { const p = plains.find((x) => sameBytes(x.bytes, plain)); return p ? { got: p, bits: 8 * plain.length } : null; } };
  for (const c of leavesOf([got.value]).filter((l) => !l.ref.json && sizeOf(l) >= 4).slice(0, 4)) for (const r of rawsOf(c)) {
    const f = knownSearch(r.bytes, sourcesOf(leaves, null, fixed), goal, until), shape = f && resultShape(r.bytes, null, got, true);
    const p = f && shape && partsOf(f, leaves, fixed, r.bytes.length);
    if (f && shape && p) return { op: 'encrypt', ...p, input: { ref: f.got.ref, as: f.got.as }, shape, same: true };
  }
  return null;
}
