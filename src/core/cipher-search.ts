/**
 * 2026-12-05 用户（swguancha 的返回内容）：「响应解密这里还得改进……我要的是所有网站都要能解出来」
 * 「加密方式我不要推测的……我要确定的，不确定的就写着不确定」。
 *
 * 原来只有一条路：在页面里只读地调用解密函数。实测（真实 Chrome）V8 的只读检查拒绝 CryptoJS 的全部入口
 * （create 里用 arguments、extend 里的写法），返回内容用 CryptoJS 解的站点这条路都走不通。
 *
 * 这里是另一条路，不在页面里执行解密：拿到可能是密钥、IV、口令的东西（脚本里的字面量、解密函数闭包里的变量、
 * 解密调用的参数只读求出来的值），用本地的标准实现（algo-kit.ts）去解这段密文。只有解出来的东西通过了下面的核对才算：
 *   - 填充合法，并且整段是合法的 UTF-8、读得通（JSON 或可见字符），或者是 gzip / zlib 的数据头；
 *   - AES-GCM 另有认证标签，标签对得上才算。
 * 随便一把错的密钥通过这些核对的可能性可以忽略（每个分组约 2^-16 以下，整段连乘），所以解出来了，
 * 算法、密钥长度、模式、填充、密钥、IV 就都是确定的——不是按密文的长度猜的。解不出来就是不确定，照实说。
 *
 * Skill：references/response-decode-playbook.md（在本地重建每一层，用抓到的那一份返回内容核对）；
 * references/crypto-patterns.md（密钥长度定 AES-128/192/256；CBC 要 IV、ECB 不要；密钥、IV 可能是切出来、拼出来的）。
 */
import {
  type Bytes, type BlockCipher, type CipherName, type CipherMode, type Padding,
  utf8Bytes, utf8Text, hexBytes, hexOf, base64Bytes, blockCipher, decryptMode, unpad, rc4, evpBytesToKey, aesGcmDecrypt, concatBytes, md5, sha256, gunzip, zlibInflate, KEY_SIZES, aesSbox,
} from './algo-kit.js';
import { isBinaryString, latin1Bytes } from './binary-payload.js';

/** 一份可能是密钥、IV 或口令的东西 */
export interface SecretSource {
  /** 它是什么：字面量、f 的闭包变量 a、c() 的返回值……（显示用，不含位置） */
  from: string;
  text?: string;
  bytes?: number[] | Bytes;
  /** 离解密代码近（同一个模块里的字面量、闭包里的变量、解密调用的参数）：只有近的才去试要 IV 的流式模式 */
  near?: boolean;
  /** 在脚本原文里的位置（字面量）；面板据此写行号、点了定位 */
  at?: number;
  /** 所在脚本（面板自己认的标识） */
  script?: string;
  /** 不是原样的值，是按常见做法从它变出来的（切前几个字符、MD5、SHA-256）；from 里写着怎么变的 */
  derived?: boolean;
  /**
   * 2026-12-07：认得的加密库调用里写明的 IV，静态求出来的（decrypt-sites.ts 的 declaredSources）：写它的那处调用。
   * 只有这把密钥就是那处调用的密钥、用到这把密钥的调用写明的 IV 都求出来了，searchCipher 才说这段密文的 IV 就是写明的那个
   */
  declared?: DeclaredCall;
  /**
   * 2026-12-08 用户定的 (d)：写明的 IV 的值经过经典脚本顶层的 var / let，页面上别的脚本按名字就能改（decrypt-sites.ts 的 DeclaredIv.maybe）。
   * 照样拿它解；只凭它定下来的 IV 标「可能」（CipherHit.ivWhy），这是原因。只在带着 declared 的来源上有
   */
  maybe?: string;
}

/** 写明 IV 的那处调用（decrypt-sites.ts 的 DeclaredOptions，去掉 iv 本身） */
export interface DeclaredCall {
  /** 调用的写法（CryptoJS.AES.encrypt） */
  call: string;
  /** 算法；求不出来没有 */
  alg?: CipherName;
  /** 实际用的模式；求不出来没有 */
  mode?: CipherMode | 'GCM';
  /** 密钥（静态求出来的字节）；求不出来没有 */
  key?: number[];
  /**
   * 同一个脚本里要用 IV、IV 却求不出来的调用（算法、模式、密钥同上）。它们也可能用这把密钥加了这段密文，
   * 真正的 IV 就可能不在写明的里面：这把密钥对得上其中任何一处时，写明的通得过也不算数
   */
  open: { alg?: CipherName; mode?: CipherMode | 'GCM'; key?: number[] }[];
}

export interface KeyMaterial {
  bytes: Bytes;
  /** 这些字节是怎么从值得到的 */
  how: 'UTF-8 文本' | '十六进制' | 'Base64' | '字节';
  source: SecretSource;
  /** 2026-12-25：这些字节也能从脚本里的字面量得到（source 可能是闭包里读到的同一个值） */
  inScript?: boolean;
}

const KEY_LENS = new Set([8, 12, 16, 24, 32]);

/**
 * 每两位十进制数字是一个字符码的写法（2026-12-22 观鸟记录：aes.util.js 的 getMapping 把 "6756…" 逐两位用
 * String.fromCharCode("67") 变成 "C8…"；decodeURI 那种 %XX 是十六进制，这里是十进制、没有分隔符）。
 * 只认全部是数字、偶数位、每两位落在可见 ASCII（32–126）的，否则 null
 */
export function digitPairText(text: string): string | null {
  if (text.length < 2 || text.length % 2 !== 0 || !/^[0-9]+$/.test(text)) return null;
  let out = '';
  for (let i = 0; i < text.length; i += 2) {
    const c = Number(text.slice(i, i + 2));
    if (c < 0x20 || c > 0x7e) return null;
    out += String.fromCharCode(c);
  }
  return out;
}

/** 来源 → 可以当密钥 / IV 的字节串（一个字符串可能有不止一种读法：按 UTF-8、按十六进制、按 Base64）；近的排前面 */
export function keyMaterial(sources: SecretSource[]): KeyMaterial[] {
  const out: KeyMaterial[] = [];
  const seen = new Map<string, KeyMaterial>();
  const add = (bytes: Bytes, how: KeyMaterial['how'], source: SecretSource): void => {
    if (!KEY_LENS.has(bytes.length)) return;
    const k = hexOf(bytes);
    const had = seen.get(k);
    if (had && source.at !== undefined) had.inScript = true;
    if (had) { if (source.near && !had.source.near) { had.source = source; had.how = how; } return; }
    const m: KeyMaterial = { bytes, how, source, ...(source.at !== undefined ? { inScript: true } : {}) };
    seen.set(k, m);
    out.push(m);
  };
  for (const s of sources) {
    if (s.bytes) add(Uint8Array.from(s.bytes), '字节', s);
    // 上限 128：32 字节密钥写成 64 个十六进制字符、再套一层 Base64 是 88 个字符（2026-12-22 观鸟记录，下面会再按十六进制解一次）
    if (typeof s.text !== 'string' || s.text.length < 8 || s.text.length > 128) continue;
    add(utf8Bytes(s.text), 'UTF-8 文本', s);
    const h = hexBytes(s.text);
    if (h) add(h, '十六进制', s);
    const dp = digitPairText(s.text);
    if (dp) add(utf8Bytes(dp), 'UTF-8 文本', { ...s, from: s.from + '（每两位数字是一个字符码）', text: dp, derived: true });
    const b = s.text.length >= 11 && /[A-Za-z]/.test(s.text) ? base64Bytes(s.text) : null;
    if (b) {
      add(b, 'Base64', s);
      // 2026-12-22 观鸟记录：混淆器把密钥 / IV 的数字串先按十六进制写成字符串（"675669…"），再套一层 Base64（"Njc1NjY5…"）。
      // Base64 解出来是纯十六进制文本就按十六进制再读一次；是「每两位十进制一个字符码」的写法就按字符码读（页面的 getMapping）。
      const t = utf8Text(b);
      if (t && t.length >= 8 && t.length <= 256 && t.length % 2 === 0 && /^[0-9a-fA-F]+$/.test(t)) {
        const inner = hexBytes(t);
        if (inner) add(inner, '十六进制', { ...s, from: s.from + ' 的 Base64 解码结果（十六进制）', text: t, derived: true });
      }
      const dp2 = t ? digitPairText(t) : null;
      if (dp2) add(utf8Bytes(dp2), 'UTF-8 文本', { ...s, from: s.from + ' 的 Base64 解码结果（每两位数字是一个字符码）', text: dp2, derived: true });
    }
  }
  // 密钥不一定直接写着（Skill：可能是切出来、摘要出来的）：附近的字符串再按常见的做法各变一次。
  // 这些同样只是候选，解不出明文就不算
  let derived = 0;
  for (const s of sources) {
    if (!s.near || typeof s.text !== 'string' || s.text.length < 1 || s.text.length > 128 || s.derived || ++derived > 240) continue;
    const as = (text: string, what: string): void => add(utf8Bytes(text), 'UTF-8 文本', { ...s, from: what, text, derived: true });
    const raw = utf8Bytes(s.text);
    for (const n of [8, 16, 24, 32]) if (raw.length > n && s.text.length > n) as(s.text.slice(0, n), s.from + ' 的前 ' + n + ' 个字符');
    const m = hexOf(md5(raw));
    as(m, 'MD5(' + s.from + ') 的十六进制');
    as(m.toUpperCase(), 'MD5(' + s.from + ') 的十六进制（大写）');
    as(m.slice(0, 16), 'MD5(' + s.from + ') 十六进制的前 16 个字符');
    as(m.slice(8, 24), 'MD5(' + s.from + ') 十六进制的中间 16 个字符');
    as(m.slice(0, 16).toUpperCase(), 'MD5(' + s.from + ') 十六进制（大写）的前 16 个字符');
    add(hexBytes(m)!, '字节', { ...s, from: 'MD5(' + s.from + ') 的 16 个字节', derived: true });
    const h = sha256(raw);
    add(h, '字节', { ...s, from: 'SHA-256(' + s.from + ') 的 32 个字节', derived: true });
    as(hexOf(h).slice(0, 32), 'SHA-256(' + s.from + ') 十六进制的前 32 个字符');
    as(hexOf(h).slice(0, 16), 'SHA-256(' + s.from + ') 十六进制的前 16 个字符');
  }
  return out.sort((a, b) => Number(!!b.source.near) - Number(!!a.source.near));
}

/** 整段是合法的 UTF-8 而且读得通：JSON，或者几乎全是可见字符 */
export function readableText(b: Bytes): string | null {
  const t = utf8Text(b);
  if (t === null || t.length < 2) return null;
  const s = t.trim();
  if (s[0] === '{' || s[0] === '[') { try { JSON.parse(s); return t; } catch { /* 不是 JSON，按文本看 */ } }
  let ok = 0;
  for (let i = 0; i < t.length; i++) { const c = t.charCodeAt(i); if ((c >= 0x20 && c !== 0x7f && c !== 0xfffd) || c === 9 || c === 10 || c === 13) ok++; }
  return t.length >= 4 && ok / t.length >= 0.98 ? t : null;
}

/**
 * 开头的这几个字节像文本：可见的 ASCII、换行制表，或者合法的 UTF-8 多字节序列（末尾允许截断）。
 * mid：这一段是从明文中间切下来的（CBC 的第二个分组），开头允许是一个多字节字符的后几个字节（最多 3 个 0x80～0xBF）。
 * 2026-12-05：明文 {"Keyword":"冲锋衣",…} 的第二个分组从「锋」的后两个字节开始，原来当成不像文本、对的密钥也跳过了
 */
function textStart(b: Bytes, mid = false): boolean {
  let i = 0;
  if (mid) while (i < 3 && i < b.length && (b[i] & 0xc0) === 0x80) i++;
  while (i < b.length) {
    const c = b[i];
    if (c < 0x80) { if (c < 0x20 ? c !== 9 && c !== 10 && c !== 13 : c === 0x7f) return false; i++; continue; }
    const n = c >= 0xf0 && c <= 0xf4 ? 3 : c >= 0xe0 ? 2 : c >= 0xc2 ? 1 : -1;
    if (n < 0 || c > 0xf4) return false;
    for (let k = 1; k <= n; k++) { if (i + k >= b.length) return true; if ((b[i + k] & 0xc0) !== 0x80) return false; }
    i += n + 1;
  }
  return b.length > 0;
}

/**
 * 解出来的开头这一段像明文：是文本，或者是压缩数据的头。last 为真表示这一段到了密文的末尾，
 * 里面带着填充（PKCS7 一类：最后一个字节是填充的长度；或者补 0），先去掉再看。mid：见 textStart
 */
function headLooksPlain(b: Bytes, bs: number, last: boolean, mid = false): boolean {
  if (compression(concatBytes(b, new Uint8Array(4)))) return true;
  if (!last) return textStart(b, mid);
  const n = b[b.length - 1];
  if (n >= 1 && n <= bs && n <= b.length) { const body = b.subarray(0, b.length - n); if (body.length === 0 || textStart(body, mid)) return true; }
  let z = b.length;
  while (z > 0 && b[z - 1] === 0) z--;
  return z > 0 && textStart(b.subarray(0, z), mid);
}

const sameBytes = (a: Bytes, b: Bytes): boolean => a.length === b.length && a.every((x, i) => x === b[i]);
/** 整段是合法的 JSON 对象或数组 */
function isJson(text: string): boolean {
  const s = text.trim();
  if (s[0] !== '{' && s[0] !== '[') return false;
  try { JSON.parse(s); return true; } catch { return false; }
}

/** gzip / zlib 的数据头（明文还压缩过一层） */
function compression(b: Bytes): 'gzip' | 'zlib' | null {
  if (b.length >= 10 && b[0] === 0x1f && b[1] === 0x8b && b[2] === 8) return 'gzip';
  if (b.length >= 6 && b[0] === 0x78 && ((b[0] << 8) | b[1]) % 31 === 0 && [0x01, 0x5e, 0x9c, 0xda].includes(b[1])) return 'zlib';
  return null;
}

export interface CipherHit {
  algo: CipherName | 'RC4';
  /** 密钥的比特数 */
  keyBits: number;
  mode: CipherMode | 'GCM' | null;
  padding: Padding | null;
  /** 密文是怎么编码的 */
  /** 二进制：密文本身就是字节（二进制的返回内容、请求体，面板写成每个字符一个字节，core/binary-payload.ts） */
  input: 'Base64' | '十六进制' | '二进制';
  /** 密文解码后的字节数 */
  inputBytes: number;
  key: KeyMaterial;
  /** CryptoJS 口令模式：key 是口令，真正的密钥和 IV 是从口令和密文里的盐派生的 */
  derived?: { key: Bytes; iv: Bytes; salt: Bytes };
  iv: KeyMaterial | null;
  /** IV 不是另外给的：全 0、与密钥相同、带在密文开头 */
  ivRule?: 'zero' | 'key' | 'prefix';
  /**
   * 明文不是 JSON，候选里只有这一个 IV 读得通：开头的一个分组没法严格核对（其余部分与 IV 无关，是确定的）。
   * 也可能是 ivWhy 说的原因：IV 是调用里写明的那个，可页面上别的代码能改它
   */
  ivLikely?: boolean;
  /**
   * 2026-12-08 (d)：ivLikely 的原因不是明文核对不了——IV 是调用里写明的那个（同 ivDeclared 的条件），可它写在经典脚本顶层的 var / let 上
   * （或者用这把密钥的另一处调用写明的 iv 是这样），页面上别的代码能改。这时不标 ivDeclared
   */
  ivWhy?: string;
  /** IV 没找到：CBC 从第二个分组起与 IV 无关，明文少开头的一个分组 */
  ivUnknown?: boolean;
  /**
   * IV 是调用里写明的那个（SecretSource.declared）：那处调用的密钥就是这把，用这把密钥（或密钥求不出来）、要 IV 的调用写明的 IV 都求出来了，
   * 其中只有它解出来开头的分组读得通
   */
  ivDeclared?: boolean;
  /** 明文（去掉填充） */
  plain: Bytes;
  /** 明文按 UTF-8 的文本（压缩过的是解压之后的）；不是文本时为 null */
  text: string | null;
  /** 明文还压缩过一层：已经解压，校验和（gzip 的 CRC-32、zlib 的 Adler-32）对得上 */
  compressed?: 'gzip' | 'zlib';
  /** 解压之后的字节 */
  inflated?: Bytes;
  /** 2026-12-25：AES 用的是脚本里改过的 S 盒（256 个字节）；没有就是标准的 */
  sbox?: Bytes;
}

export interface CipherSearchStats {
  /** 密文可以按哪些编码解开 */
  inputs: string[];
  /** 当密钥试过的字节串 */
  keys: number;
  /** 当口令试过的字符串 */
  passphrases: number;
  /** 试过的（算法、模式、密钥、IV）组合 */
  tried: number;
  ms: number;
  timedOut: boolean;
}

const ALGOS: CipherName[] = ['AES', 'SM4', '3DES', 'DES'];
const PADDINGS: Padding[] = ['PKCS7', 'ANSI X.923', 'ISO 10126', 'Zero', 'None'];

type Finished = { plain: Bytes; text: string | null; padding: Padding; compressed?: 'gzip' | 'zlib'; inflated?: Bytes };
/** 解出来的是压缩数据：真的解压一遍，校验和对得上、压缩数据正好到去掉填充后的末尾才算 */
function inflated(u: Bytes): { kind: 'gzip' | 'zlib'; out: Bytes } | null {
  const kind = compression(u);
  if (!kind) return null;
  const r = kind === 'gzip' ? gunzip(u) : zlibInflate(u);
  return r && r.end === u.length ? { kind, out: r.out } : null;
}
/** 去填充后读得通（或是解得开、校验和对得上的压缩数据）才算。补 0 只在末尾确实有 0 时才这么叫 */
function finish(out: Bytes, bs: number, paddings: Padding[] = PADDINGS): Finished | null {
  for (const padding of paddings) {
    if (padding === 'Zero' && out[out.length - 1] !== 0) continue;
    const u = unpad(out, bs, padding);
    if (!u || u.length === 0) continue;
    if (compression(u)) {
      const z = inflated(u);
      if (z) return { plain: u, text: utf8Text(z.out), padding, compressed: z.kind, inflated: z.out };
      continue;
    }
    const text = readableText(u);
    if (text !== null) return { plain: u, text, padding };
  }
  return null;
}
/**
 * 这个结果有多少比特的证据：密钥不对时，解出来的字节是随机的，碰巧得到这样的结果的概率是 2^-bits。
 * 填充：PKCS7、ANSI X.923、补 0 的每个填充字节都是定死的，一个字节 8 比特；ISO 10126 只有最后一个字节有要求（log2(256 / 分组长度)）；不填充没有证据。
 * 明文：随机字节是可见字符或合法 UTF-8 的概率约 0.4，每个读得通的字节算 1.3 比特；整段是合法的 JSON 对象或数组另加 16；
 * 压缩数据解压成功、校验和对得上算 48（数据头 + 32 位校验和）
 */
const TEXT_BITS = 1.3;
function evidenceBits(f: Finished, total: number, bs: number): number {
  const pad = f.padding === 'None' ? 0 : f.padding === 'ISO 10126' ? Math.log2(256 / bs) : 8 * (total - f.plain.length);
  if (f.compressed) return pad + 48;
  if (f.text === null) return pad;
  return pad + f.plain.length * TEXT_BITS + (f.text.trim().length >= 4 && isJson(f.text) ? 16 : 0);
}
/** 命中里与明文有关的几项 */
const plainOf = (f: Finished): Pick<CipherHit, 'plain' | 'text' | 'compressed' | 'inflated'> => ({ plain: f.plain, text: f.text, ...(f.compressed ? { compressed: f.compressed, inflated: f.inflated } : {}) });

/**
 * 用这些来源去解 value。解出来（通过核对）返回 hit；否则 hit 为 null，stats 说明试过什么。
 * maxMs：要 IV 的流式模式组合多，超时就停（timedOut）
 */
export function searchCipher(value: string, sources: SecretSource[], opts: { maxMs?: number; /** 只按这个改过的 S 盒试 AES（标准的先试过了） */ sbox?: Bytes } = {}): { hit: CipherHit | null; stats: CipherSearchStats } {
  const t0 = Date.now();
  const maxMs = opts.maxMs ?? 4000;
  const box = opts.sbox, algos: CipherName[] = box ? ['AES'] : ALGOS;
  const mats = keyMaterial(sources);
  const passes: SecretSource[] = [];
  { const seen = new Set<string>(); for (const s of [...sources].sort((a, b) => Number(!!b.near) - Number(!!a.near))) if (typeof s.text === 'string' && s.text.length >= 1 && s.text.length <= 256 && !seen.has(s.text)) { seen.add(s.text); passes.push(s); } }
  const inputs: { bytes: Bytes; input: CipherHit['input'] }[] = [];
  if (isBinaryString(value)) {
    // 2026-12-05：二进制的密文（ccprec 的返回内容、请求体）原样就是字节，不去头尾、不再解码
    if (value.length >= 8) inputs.push({ bytes: latin1Bytes(value), input: '二进制' });
  } else {
    const v = value.trim();
    const hx = hexBytes(v);
    if (hx && hx.length >= 8) inputs.push({ bytes: hx, input: '十六进制' });
    const b64 = base64Bytes(v);
    if (b64 && b64.length >= 8 && !(hx && /^[0-9a-f]+$|^[0-9A-F]+$/.test(v))) inputs.push({ bytes: b64, input: 'Base64' });
  }
  const stats: CipherSearchStats = { inputs: inputs.map((i) => i.input), keys: mats.length, passphrases: passes.length, tried: 0, ms: 0, timedOut: false };
  // 调用里写明的 IV（来源带着 declared）。带着写成的字符串的（Utf8.parse("…") 等）：how 按字符串和字节对得上的那种读法记，导出代码照原样写回去
  const howOf = (b: Bytes, t: string | undefined): KeyMaterial['how'] => t === undefined ? '字节' : sameBytes(b, utf8Bytes(t)) ? 'UTF-8 文本'
    : sameBytes(b, hexBytes(t) ?? new Uint8Array(0)) ? '十六进制' : sameBytes(b, base64Bytes(t) ?? new Uint8Array(0)) ? 'Base64' : '字节';
  type DeclaredIv = KeyMaterial & { call: DeclaredCall };
  const declaredIvs: DeclaredIv[] = [];
  for (const s of sources) {
    if (!s.declared || !s.bytes) continue;
    const b = Uint8Array.from(s.bytes);
    declaredIvs.push({ bytes: b, how: howOf(b, typeof s.text === 'string' ? s.text : undefined), source: s, call: s.declared });
  }
  const keyIs = (k: number[] | undefined, kb: Bytes): boolean => !!k && k.length === kb.length && k.every((x, i) => x === kb[i]);
  /**
   * 用这把密钥解 CBC 时，写明的 IV 里可以拿来认的：
   *   own：写它的那处调用的密钥（静态求出来的）就是这把；
   *   all：再加上密钥求不出来的调用写明的（这段密文也可能是它们加的）。
   * 只要还有用这把密钥（或密钥求不出来）、可能是 CBC、IV 却求不出来的调用，就不给：这段密文可能是它加的，真正的 IV 不在写明的里面，
   * 写明的那个解出来开头的分组照样常常读得通（两个 IV 都是数字或十六进制字符时，异或出来的差别很小）
   */
  const declaredFor = (algo: CipherName, bs: number, kb: Bytes): { own: DeclaredIv[]; all: DeclaredIv[]; maybe?: DeclaredIv } | null => {
    const cbc = (d: { alg?: CipherName; mode?: CipherMode | 'GCM' }): boolean => (!d.alg || d.alg === algo) && (!d.mode || d.mode === 'CBC');
    const usable = declaredIvs.filter((x) => x.bytes.length === bs && cbc(x.call));
    const own = usable.filter((x) => keyIs(x.call.key, kb));
    if (!own.length) return null;
    if (declaredIvs.some((x) => x.call.open.some((o) => cbc(o) && (!o.key || keyIs(o.key, kb))))) return null;
    const all: DeclaredIv[] = [];
    const mine = [...own, ...usable.filter((y) => !y.call.key)];
    for (const x of mine) if (!all.some((y) => sameBytes(y.bytes, x.bytes))) all.push(x);
    // (d)：其中有页面上别的代码能改的（写在经典脚本顶层的 var / let 上）：运行时的 IV 可能不是写明的哪一个，通得过的那个只是可能
    const maybe = mine.find((x) => x.source.maybe);
    return { own, all, ...(maybe ? { maybe } : {}) };
  };
  const done = (found: CipherHit | null): { hit: CipherHit | null; stats: CipherSearchStats } => {
    stats.ms = Date.now() - t0;
    // 别的路上解出来的 IV（JSON、解压、记录到的明文核对过的，GCM、CTR……）和写明的一样：写它的那处调用的算法、模式、密钥都对得上，
    // 来历写成那处调用写明的；对不上的只注一句「与 … 写明的 iv 相同」（只换显示，不改结论的把握）
    let hit = found && box ? { ...found, sbox: box } : found;
    const iv = hit?.iv;
    if (hit && iv && !hit.ivDeclared && !hit.ivLikely) {
      const h = hit;
      const same = declaredIvs.filter((x) => sameBytes(x.bytes, iv.bytes));
      const mine = same.find((x) => (!x.call.alg || x.call.alg === h.algo) && (!x.call.mode || x.call.mode === h.mode) && (!x.call.key || keyIs(x.call.key, h.key.bytes)));
      if (mine) hit = { ...h, iv: mine };
      else if (same.length) hit = { ...h, iv: { ...iv, source: { ...iv.source, from: iv.source.from + '（与 ' + same[0].call.call + ' 写明的 iv 相同）' } } };
    }
    return { hit, stats };
  };
  /** 看着像 JSON（开头是 { [，或结尾是 } ]）整段却不是合法 JSON：多半是开头的分组用错了 IV */
  const brokenJson = (text: string): boolean => { const s = text.trim(); return (/^[[{]/.test(s) || /[\]}]$/.test(s)) && !isJson(s); };
  const cache = new Map<string, BlockCipher>();
  const cipherOf = (algo: CipherName, m: KeyMaterial): BlockCipher | null => {
    if (!KEY_SIZES[algo].includes(m.bytes.length)) return null;
    const k = algo + hexOf(m.bytes);
    let c = cache.get(k);
    if (!c) { c = blockCipher(algo, m.bytes, box)!; cache.set(k, c); }
    return c;
  };
  const late = (): boolean => { if (Date.now() - t0 > maxMs) { stats.timedOut = true; return true; } return false; };
  let partial: CipherHit | null = null;
  // 证据门槛。密文短的时候（一两个分组），成千上万把候选密钥、几种算法和模式里总有碰巧解出「像文本」的：
  // 试过 tried 种组合，就要求证据比 log2(tried) 多 27 比特（24：碰巧通过的概率小于千万分之一；3：每种组合里还有几种填充、ECB 和 CBC 两种模式）。
  // 不够的不算解出来——宁可写不确定
  const enough = (bits: number): boolean => bits >= 27 + (box ? 3 : 0) + Math.log2(Math.max(1, stats.tried));
  // 要 IV 的流式模式和 GCM：密钥乘 IV 的组合多，另给的 IV 只从近的、原样的值里找（派生出来的只当密钥），最多 64 个
  const nearIvs = mats.filter((x) => x.source.near && !x.source.derived).slice(0, 64);
  // 传进来的值原样的字节（CBC 的 IV 不在候选里时，拿它们对明文：见下面的 exact）
  const plainCands: { bytes: Bytes; from: string }[] = [];
  for (const s of sources) {
    if (plainCands.length >= 4096) break;
    const b = typeof s.text === 'string' ? (s.text.length <= 1 << 20 ? utf8Bytes(s.text) : null) : s.bytes && s.bytes.length <= 1 << 20 ? Uint8Array.from(s.bytes) : null;
    if (b && b.length > 8 && !s.derived) plainCands.push({ bytes: b, from: s.from });
  }
  let n2 = 0;

  for (const { bytes: B, input } of inputs) {
    const base = { input, inputBytes: B.length };
    // 改过 S 盒的：口令加盐、GCM、RC4 不试
    // ① CryptoJS 口令模式 / openssl enc：密文以 "Salted__" 开头，后面 8 字节是盐
    if (!box && B.length >= 24 && utf8Text(B.subarray(0, 8)) === 'Salted__') {
      const salt = B.subarray(8, 16), data = B.subarray(16);
      for (const p of passes) {
        for (const [algo, kl, il] of [['AES', 32, 16], ['3DES', 24, 8], ['DES', 8, 8]] as [CipherName, number, number][]) {
          if (data.length % il !== 0 || data.length === 0) continue;
          const d = evpBytesToKey(utf8Bytes(p.text!), salt, kl, il);
          const c = blockCipher(algo, d.key)!;
          for (const mode of ['CBC', 'ECB'] as CipherMode[]) {
            stats.tried++;
            const out = decryptMode(c, mode, data, mode === 'CBC' ? d.iv : null)!;
            const f = finish(out, il, ['PKCS7']);
            if (f && enough(evidenceBits(f, out.length, il))) return done({ ...base, algo, keyBits: kl * 8, mode, padding: f.padding, key: { bytes: utf8Bytes(p.text!), how: 'UTF-8 文本', source: p }, derived: { key: d.key, iv: d.iv, salt }, iv: null, ...plainOf(f) });
          }
        }
        if (late()) break;
      }
    }
    // ② ECB、CBC：每把密钥只要解开头的一两个分组就知道对不对
    for (const m of mats) {
      if ((++n2 & 63) === 0 && late()) break;
      for (const algo of algos) {
        const c = cipherOf(algo, m);
        if (!c) continue;
        const bs = c.blockSize;
        if (B.length % bs !== 0 || B.length < bs) continue;
        stats.tried++;
        const d1 = new Uint8Array(bs);
        c.decryptBlock(B, 0, d1, 0);
        const hitBase = { ...base, algo, keyBits: m.bytes.length * 8, key: m };
        if (headLooksPlain(d1, bs, B.length === bs)) {
          const f = finish(decryptMode(c, 'ECB', B, null)!, bs);
          if (f && enough(evidenceBits(f, B.length, bs))) return done({ ...hitBase, mode: 'ECB', padding: f.padding, iv: null, ...plainOf(f) });
        }
        // 候选的 IV（只在这把密钥看起来对了之后才用得到，用到时再列）
        const ivsOf = (): { iv: Bytes; m: KeyMaterial | null; rule?: CipherHit['ivRule'] }[] => [
          ...mats.filter((x) => x.bytes.length === bs).map((x) => ({ iv: x.bytes, m: x })),
          { iv: new Uint8Array(bs), m: null, rule: 'zero' as const },
          ...(m.bytes.length >= bs ? [{ iv: m.bytes.subarray(0, bs), m: null, rule: 'key' as const }] : []),
        ];
        const xor = (iv: Bytes): Bytes => { const o = new Uint8Array(bs); for (let i = 0; i < bs; i++) o[i] = d1[i] ^ iv[i]; return o; };
        if (B.length === bs) {
          // 只有一个分组：明文全在这一个分组里，要 PKCS7 加整段是 JSON（或解得开的压缩数据）才算。
          // 写明的 IV 也一样（它在候选里；对上了 done 会把来历写成那处调用写明的）——这一个分组没有别的地方能核对 IV
          const one = ivsOf();
          for (const x of one) {
            const f = finish(xor(x.iv), bs);
            if (f && f.padding === 'PKCS7' && (f.compressed || (f.text !== null && isJson(f.text))) && enough(evidenceBits(f, bs, bs) - Math.log2(one.length))) { const rule = x.rule ?? (x.m && sameBytes(x.m.bytes, m.bytes.subarray(0, bs)) ? 'key' as const : undefined); return done({ ...hitBase, mode: 'CBC', padding: f.padding, iv: rule ? null : x.m, ...(rule ? { ivRule: rule } : {}), ...plainOf(f) }); }
          }
          continue;
        }
        // CBC 从第二个分组起与 IV 无关：先看第二个分组
        const p2 = new Uint8Array(bs);
        c.decryptBlock(B, bs, p2, 0);
        for (let i = 0; i < bs; i++) p2[i] ^= B[i];
        if (!headLooksPlain(p2, bs, B.length === 2 * bs, true)) {
          // 明文压缩过时第二个分组是二进制，看不出这把密钥对不对：用近的 IV、全 0、密钥看第一个分组是不是压缩数据的头，是的话整段解压核对
          const zIvs: { iv: Bytes; m: KeyMaterial | null; rule?: CipherHit['ivRule'] }[] = [
            ...nearIvs.filter((y) => y.bytes.length === bs).map((y) => ({ iv: y.bytes, m: y })),
            { iv: new Uint8Array(bs), m: null, rule: 'zero' as const },
            ...(m.bytes.length >= bs ? [{ iv: m.bytes.subarray(0, bs), m: null, rule: 'key' as const }] : []),
          ];
          for (const x of zIvs) {
            const p1 = xor(x.iv);
            if (!compression(concatBytes(p1, new Uint8Array(4)))) continue;
            const f = finish(concatBytes(p1, decryptMode(c, 'CBC', B, new Uint8Array(bs))!.subarray(bs)), bs);
            if (!f?.compressed || !enough(evidenceBits(f, B.length, bs) - Math.log2(zIvs.length))) continue;
            const rule = x.rule ?? (x.m && sameBytes(x.m.bytes, m.bytes.subarray(0, bs)) ? 'key' as const : undefined);
            return done({ ...hitBase, mode: 'CBC', padding: f.padding, iv: rule ? null : x.m, ...(rule ? { ivRule: rule } : {}), ...plainOf(f) });
          }
          continue;
        }
        const rest = decryptMode(c, 'CBC', B, new Uint8Array(bs))!.subarray(bs);
        // 第一个分组是 D(C1) ^ IV：候选的 IV 都是可见字符时，错的 IV 也常常异或出可见字符。整段是合法的 JSON 才确定是这个 IV；
        // 明文不是 JSON 时，只有一个候选读得通才用它（标 ivLikely：开头这一个分组没法严格核对），不止一个就当没找到
        const ivs = ivsOf();
        const fits: { x: (typeof ivs)[number]; f: NonNullable<ReturnType<typeof finish>>; json: boolean }[] = [];
        for (const x of ivs) {
          const p1 = xor(x.iv);
          if (!headLooksPlain(p1, bs, false)) continue;
          const f = finish(concatBytes(p1, rest), bs);
          if (!f) continue;
          const json = f.text !== null && isJson(f.text);
          fits.push({ x, f, json });
          if (json || f.compressed) break;
        }
        // 2026-12-07 网易云音乐 params：真正的 IV（记录到的变量 d.iv）在候选里，却写了「IV：没找到」——还有别的候选也读得通。
        // IV 和明文开头都是 ASCII 时，第一个分组解密的结果（IV ⊕ 明文开头）是 ASCII，再和别的 ASCII 候选（MD5 的十六进制……）异或常常还是可见字符。
        // 明文在（记录到的参数）时就能定：传进来的某个值从第二个分组起与解出来的一字不差，它就是明文，IV = 第一个分组解密的结果 ⊕ 明文的第一个分组。
        // 算出来的 IV 正好是某个候选（记录到的变量、字面量、全 0、与密钥相同）的，写那个候选的来历。证据：对上的每个字节 8 比特，加上填充
        const exact = ((): { x: (typeof ivs)[number]; f: NonNullable<ReturnType<typeof finish>> } | null => {
          const fr = finish(rest, bs);
          if (!fr || fr.compressed) return null;
          const padBits = evidenceBits({ ...fr, text: null }, rest.length, bs);
          if (!enough(padBits + 8 * fr.plain.length - Math.log2(Math.max(1, plainCands.length)))) return null;
          for (const s of plainCands) {
            if (s.bytes.length !== bs + fr.plain.length || !sameBytes(s.bytes.subarray(bs), fr.plain)) continue;
            const f = finish(concatBytes(s.bytes.subarray(0, bs), rest), bs);
            if (!f || f.plain.length !== s.bytes.length) continue;
            const ivb = xor(s.bytes.subarray(0, bs));
            const known = ivs.find((y) => sameBytes(y.iv, ivb));
            if (known) return { x: known, f };
            const t = readableText(ivb);
            return { x: { iv: ivb, m: { bytes: ivb, how: t !== null ? 'UTF-8 文本' : '字节', source: { from: '由明文和密文算出（明文是' + s.from + '，从第二个分组起与解出来的一字不差；IV = 第一个分组解密的结果 ⊕ 明文的第一个分组）', ...(t !== null ? { text: t } : {}), near: true } } }, f };
          }
          return null;
        })();
        const fit = fits.find((y) => y.json || y.f.compressed) ?? (fits.length === 1 ? fits[0] : null);
        const sure = exact ?? (fit && enough(evidenceBits(fit.f, B.length, bs) - Math.min(bs * TEXT_BITS, Math.log2(ivs.length))) ? fit : null);
        // 严格核对过的（明文对上了传进来的值、整段是 JSON、解压成功）不标 ivLikely
        const strict = !!sure && (sure === exact || !!fit?.json || !!sure.f.compressed);
        const hitOf = (s: NonNullable<typeof sure>, sureIv: boolean): CipherHit => {
          const rule = s.x.rule ?? (s.x.m && sameBytes(s.x.m.bytes, m.bytes.subarray(0, bs)) ? 'key' as const : undefined);
          return { ...hitBase, mode: 'CBC', padding: s.f.padding, iv: rule ? null : s.x.m, ...(rule ? { ivRule: rule } : {}), ...(sureIv ? {} : { ivLikely: true }), ...plainOf(s.f) };
        };
        if (sure && strict) return done(hitOf(sure, true));
        // 2026-12-07 用户报告（离线，只给实现和一段密文，BANDAI-IV-01）：加密调用写明了 {iv: CryptoJS.enc.Utf8.parse(…), mode: CBC, padding: Pkcs7}，
        // 那个 IV 却和一堆字面量（还有它们的 MD5、前 16 个字符……）一起当候选，明文是「时间戳 + 常量」不是 JSON，别的候选也读得通，就写了「IV：没找到」。
        // 明文核对不了时，看写明的 IV：这把密钥就是写它的那处调用的密钥，用这把密钥的调用写明的 IV 都求出来了（declaredFor），
        // 这段密文只能是这几处调用加的；其中只有一个解出来开头的分组读得通、整段连同填充通过核对，就是它。
        // 别的（还有 IV 求不出来的调用、不止一个通得过、像 JSON 又不是合法 JSON）照旧往下走：候选里只有一个读得通（ivLikely）、没找到
        const dec = declaredFor(algo, bs, m.bytes);
        if (dec) {
          const ok: { x: DeclaredIv; f: Finished }[] = [];
          for (const x of dec.all) {
            const p1 = xor(x.bytes);
            if (!headLooksPlain(p1, bs, false)) continue;
            const f = finish(concatBytes(p1, rest), bs);
            if (f && (f.compressed || (f.text !== null && !brokenJson(f.text)))) ok.push({ x, f });
          }
          if (ok.length === 1 && dec.own.includes(ok[0].x) && enough(evidenceBits(ok[0].f, B.length, bs) - Math.log2(dec.all.length))) {
            // 2026-12-08 用户定的 (d)：写在经典脚本顶层的 var / let 上的，照样用，标「可能」并写明原因
            const x = ok[0].x;
            const why = x.source.maybe ?? (dec.maybe ? '用这把密钥的另一处调用 ' + dec.maybe.call.call + ' 写明的 iv ' + dec.maybe.source.maybe : undefined);
            return done({ ...hitBase, mode: 'CBC', padding: ok[0].f.padding, iv: x, ...(why ? { ivLikely: true, ivWhy: why } : { ivDeclared: true }), ...plainOf(ok[0].f) });
          }
        }
        if (sure) return done(hitOf(sure, false));
        const f = finish(rest, bs);
        if (f && (f.text !== null || f.compressed) && enough(evidenceBits(f, rest.length, bs))) {
          // 第二个分组起自己就是完整的 JSON（或解得开的压缩数据）：密文开头的那个分组是 IV
          const whole = !!f.compressed || isJson(f.text!);
          const h: CipherHit = { ...hitBase, mode: 'CBC', padding: f.padding, iv: null, ...plainOf(f), ...(whole ? { ivRule: 'prefix' as const } : { ivUnknown: true }) };
          if (whole) return done(h);
          partial ??= h;
        }
      }
    }
    if (partial) continue;
    // ③ AES-GCM：IV 另给，或带在密文开头（12 或 16 字节）；认证标签对得上才算
    for (const m of box ? [] : mats) {
      const c = cipherOf('AES', m);
      if (!c || B.length < 16 + 12 + 1) continue;
      const tries: { iv: Bytes; data: Bytes; m: KeyMaterial | null; rule?: CipherHit['ivRule'] }[] = [
        { iv: B.subarray(0, 12), data: B.subarray(12), m: null, rule: 'prefix' },
        ...(m.source.near ? nearIvs.filter((x) => x.bytes.length === 12 || x.bytes.length === 16).map((x) => ({ iv: x.bytes, data: B, m: x })) : []),
        ...(m.source.near ? [{ iv: B.subarray(0, 16), data: B.subarray(16), m: null, rule: 'prefix' as const }] : []),
      ];
      for (const x of tries) {
        stats.tried++;
        if (x.iv.length === 12) {
          // 先看开头两个分组像不像文本，再算整段的认证标签
          const ctr = new Uint8Array(16);
          ctr.set(x.iv); ctr[15] = 2;
          const head = decryptMode(c, 'CTR', x.data.subarray(0, Math.min(32, x.data.length - 16)), ctr)!;
          if (!headLooksPlain(head, 16, false)) continue;
        }
        const out = aesGcmDecrypt(m.bytes, x.iv, x.data);
        if (!out) continue;
        const z = inflated(out);
        return done({ ...base, algo: 'AES', keyBits: m.bytes.length * 8, mode: 'GCM', padding: null, key: m, iv: x.m, ...(x.rule ? { ivRule: x.rule } : {}), plain: out, text: utf8Text(z ? z.out : out), ...(z ? { compressed: z.kind, inflated: z.out } : {}) });
      }
      if (late()) break;
    }
    // ④ CFB、OFB、CTR：要 IV。只用离解密代码近的密钥和 IV（组合多）
    const nearMats = mats.filter((x) => x.source.near);
    outer: for (const m of nearMats) {
      for (const algo of algos) {
        const c = cipherOf(algo, m);
        if (!c) continue;
        const bs = c.blockSize;
        const ivs: { iv: Bytes; data: Bytes; m: KeyMaterial | null; rule?: CipherHit['ivRule'] }[] = [
          ...nearIvs.filter((x) => x.bytes.length === bs).map((x) => ({ iv: x.bytes, data: B, m: x })),
          { iv: new Uint8Array(bs), data: B, m: null, rule: 'zero' },
          ...(m.bytes.length >= bs ? [{ iv: m.bytes.subarray(0, bs), data: B, m: null, rule: 'key' as const }] : []),
          ...(B.length > bs ? [{ iv: B.subarray(0, bs), data: B.subarray(bs), m: null, rule: 'prefix' as const }] : []),
        ];
        for (const x of ivs) for (const mode of ['CTR', 'CFB', 'OFB'] as CipherMode[]) {
          stats.tried++;
          const head = decryptMode(c, mode, x.data, x.iv, Math.min(x.data.length, 2 * bs))!;
          if (!headLooksPlain(head, bs, x.data.length <= 2 * bs)) continue;
          const out = decryptMode(c, mode, x.data, x.iv)!;
          // CryptoJS 在这些模式下默认也填充；别的库不填充
          const f = finish(out, bs, x.data.length % bs === 0 ? ['PKCS7', 'None'] : ['None']);
          if (f && enough(evidenceBits(f, out.length, bs))) return done({ ...base, algo, keyBits: m.bytes.length * 8, mode, padding: f.padding, key: m, iv: x.m, ...(x.rule ? { ivRule: x.rule } : {}), ...plainOf(f) });
        }
        if (late()) break outer;
      }
    }
    // ⑤ RC4：密钥长度随意
    for (const p of box ? [] : passes) {
      const key = utf8Bytes(p.text!);
      if (key.length < 4 || key.length > 256) continue;
      stats.tried++;
      if (!textStart(rc4(key, B.subarray(0, Math.min(B.length, 48))))) continue;
      const text = readableText(rc4(key, B));
      if (text !== null && B.length >= 16 && enough(B.length * TEXT_BITS + (text.trim().length >= 4 && isJson(text) ? 16 : 0))) return done({ ...base, algo: 'RC4', keyBits: key.length * 8, mode: null, padding: null, key: { bytes: key, how: 'UTF-8 文本', source: p }, iv: null, plain: utf8Bytes(text), text });
      if (late()) break;
    }
  }
  return done(partial);
}

/**
 * 一段值看得出来的事实：怎么编码的、解码后多少字节、是不是分组长度的整数倍。只写事实，不由此猜算法
 * （长度是 16 的整数倍只说明「可能是分组密文」，AES、SM4 都是这样，DES、3DES 是 8 的整数倍）
 */
export function encodingFacts(value: string): string {
  const v = value.trim();
  const hx = hexBytes(v);
  const b = hx ?? base64Bytes(v);
  if (!b || b.length === 0) return v.length + ' 个字符，不是十六进制也不是 Base64';
  const enc = hx ? '十六进制' : /[-_]/.test(v) ? 'Base64（URL 写法）' : 'Base64';
  const salted = b.length >= 16 && utf8Text(b.subarray(0, 8)) === 'Salted__';
  return v.length + ' 个字符，' + enc + '，解码后 ' + b.length + ' 字节'
    + (salted ? '，开头是 "Salted__"（CryptoJS 用字符串当密钥时的格式）' : b.length % 16 === 0 ? '（16 的整数倍）' : b.length % 8 === 0 ? '（8 的整数倍，不是 16 的整数倍）' : '（不是 8 的整数倍：不是不带 IV 的分组密文）');
}

/**
 * 只是编码、没有加密：按十六进制 / Base64 解码（可以叠两层，可以再有一层压缩）之后整段是读得通的文本。
 * Skill：references/response-decode-playbook.md（别把「只是编码」当成加密）。太短的不算（十来个字节的乱码也可能碰巧读得通）
 */
export function decodeOnly(value: string): { steps: string[]; text: string } | null {
  const steps: string[] = [];
  let v = value.trim();
  for (let depth = 0; depth < 3; depth++) {
    const hx = hexBytes(v);
    const b = hx ?? base64Bytes(v);
    if (!b || b.length < 12) return null;
    steps.push(hx ? '十六进制解码' : 'Base64 解码');
    const z = inflated(b);
    if (z) steps.push(z.kind + ' 解压（校验和对得上）');
    const text = readableText(z ? z.out : b);
    if (text === null) return null;
    // 解出来还是一整段十六进制 / Base64：再解一层
    const t = text.trim();
    if (t.length >= 16 && !/^[[{]/.test(t) && (hexBytes(t) || (/^[A-Za-z0-9+/_-]+=*$/.test(t) && base64Bytes(t)))) { v = t; continue; }
    return { steps, text };
  }
  return null;
}

/** 字节串的两种写法：能当文本读的写文本，同时给十六进制 */
export function bytesLabel(b: Bytes): string {
  const t = utf8Text(b);
  const printable = t !== null && /^[\x20-\x7e]+$/.test(t);
  return (printable ? JSON.stringify(t) + '（十六进制 ' + hexOf(b) + '）' : '十六进制 ' + hexOf(b));
}

/** 算法的名字：AES-256-ECB、3DES-CBC、SM4-CTR、AES-128-GCM、RC4 */
export function cipherName(h: CipherHit): string {
  return (h.sbox ? '改过 S 盒的 ' : '') + (h.algo === 'AES' ? 'AES-' + h.keyBits : h.algo) + (h.mode ? '-' + h.mode : '');
}

/** 结论与依据，一行一条（面板照着显示；导出的说明里也用） */
export function describeHit(h: CipherHit): string[] {
  const bs = h.algo === 'AES' || h.algo === 'SM4' ? 16 : 8;
  const out: string[] = [];
  out.push('密文：' + h.input + (h.input === '二进制' ? '，' : '，解码后 ') + h.inputBytes + ' 字节' + (h.derived ? '；开头是 "Salted__" 加 8 字节的盐（CryptoJS 把密钥写成字符串时的格式，与 openssl enc 相同）' : ''));
  if (h.derived) {
    out.push('口令：' + JSON.stringify(h.key.source.text ?? '') + '——' + h.key.source.from);
    out.push('密钥和 IV 是从口令和盐派生的（EVP_BytesToKey，MD5，1 轮）：密钥 ' + hexOf(h.derived.key) + (h.mode === 'CBC' ? '，IV ' + hexOf(h.derived.iv) : '') + '，盐 ' + hexOf(h.derived.salt));
  } else {
    out.push('密钥：' + h.key.bytes.length + ' 字节，' + bytesLabel(h.key.bytes) + (h.key.how === '十六进制' || h.key.how === 'Base64' ? '，代码里写成 ' + h.key.how + ' ' + JSON.stringify(h.key.source.text ?? '') : '') + '——' + h.key.source.from);
  }
  if (h.mode && h.mode !== 'ECB' && !h.derived) {
    if (h.iv) out.push('IV：' + h.iv.bytes.length + ' 字节，' + bytesLabel(h.iv.bytes) + '——' + h.iv.source.from + (!h.ivLikely ? ''
      : h.ivWhy ? '。可能是这个：' + h.ivWhy + '（不是它的话，明文只有开头的 ' + bs + ' 个字节不对）'
        : '。明文不是 JSON，开头的 ' + bs + ' 个字节没法严格核对（候选里只有这一个读得通）；其余部分与 IV 无关，是确定的'));
    else if (h.ivRule === 'zero') out.push('IV：' + bs + ' 个 0 字节');
    else if (h.ivRule === 'key') out.push('IV：与密钥' + (h.key.bytes.length === bs ? '相同' : '的前 ' + bs + ' 个字节相同'));
    else if (h.ivRule === 'prefix') out.push('IV：带在密文开头（前 ' + (h.mode === 'GCM' ? h.inputBytes - h.plain.length - 16 : bs) + ' 个字节），后面才是密文' + (h.mode === 'GCM' ? '，最后 16 个字节是认证标签' : ''));
    else if (h.ivUnknown) out.push('IV：没找到。CBC 从第二个分组起与 IV 无关，所以下面的明文少开头的 ' + bs + ' 个字节');
  }
  if (h.sbox) { const std = aesSbox(); out.push('S 盒：脚本里写的 256 个数里有 ' + h.sbox.filter((v, i) => v !== std[i]).length + ' 个和标准的不同，标准库解不开'); }
  if (h.padding) out.push('填充：' + (h.padding === 'None' ? (h.mode === 'CTR' || h.mode === 'CFB' || h.mode === 'OFB' ? '不填充（' + h.mode + ' 模式不需要填充：明文多长，密文就多长）' : '不填充（明文长度正好是分组的整数倍）') : h.padding === 'Zero' ? '末尾补 0' : h.padding));
  out.push('依据：用上面的密钥在本地按' + (h.sbox ? '' : '标准 ') + cipherName(h) + ' 解这段密文，'
    + (h.mode === 'GCM' ? '认证标签对得上' : (h.padding && h.padding !== 'None' && h.padding !== 'Zero' ? '填充合法、' : '') + (h.compressed ? '解出来是 ' + h.compressed + ' 压缩数据，解压成功、校验和（' + (h.compressed === 'gzip' ? 'CRC-32' : 'Adler-32') + '）对得上' : '解出来整段是读得通的文本'))
    + '——密钥、模式、填充有一样不对都得不到这个结果'
    + (h.ivDeclared || h.ivWhy ? '；IV 是调用里写明的那个，开头的分组用它解出来也读得通' : ''));
  return out;
}

/**
 * 在页面里只读执行的函数（Runtime.callFunctionOn，参数是要看的值）：把一个值里可能是密钥的东西列出来——
 * 字符串、CryptoJS 的 WordArray（words + sigBytes）、字节数组、对象里的这些（最多两层）。只读属性，不调用任何页面函数
 */
export const PAGE_SECRETS_FN = `function(value){
  var out = [];
  function bytes(a){ var o = []; for (var i = 0; i < a.length; i++) { var x = a[i]; if (typeof x !== 'number' || x < 0 || x > 255 || x % 1) return null; o.push(x); } return o; }
  function take(v, path, depth){
    if (out.length >= 80) return;
    var t = typeof v;
    if (t === 'string') { if (v.length >= 1 && v.length <= 512) out.push({ p: path, s: v }); return; }
    if (t !== 'object' || v === null) return;
    if (typeof v.sigBytes === 'number' && v.words && typeof v.words.length === 'number' && v.sigBytes <= 64 && v.sigBytes >= 0) {
      var w = [];
      for (var i = 0; i < v.sigBytes; i++) w.push((v.words[i >>> 2] >>> (24 - (i % 4) * 8)) & 255);
      out.push({ p: path, b: w, w: 1 });
      return;
    }
    if (typeof v.length === 'number' && typeof v !== 'function' && (v.length === 8 || v.length === 12 || v.length === 16 || v.length === 24 || v.length === 32) && typeof v[0] === 'number') {
      var b = bytes(v);
      if (b) { out.push({ p: path, b: b }); return; }
    }
    if (typeof v.byteLength === 'number' && typeof v.length !== 'number' && typeof v.slice === 'function' && v.byteLength <= 64) {
      try { var u = new Uint8Array(v), bb = bytes(u); if (bb && bb.length) out.push({ p: path, b: bb }); } catch (e) {}
      return;
    }
    if (depth >= 2) return;
    var keys = Object.keys(v);
    for (var k = 0; k < keys.length && k < 40; k++) {
      var d = Object.getOwnPropertyDescriptor(v, keys[k]);
      if (d && 'value' in d) take(d.value, path + (path ? '.' : '') + keys[k], depth + 1);
    }
  }
  take(value, '', 0);
  return out;
}`;

/**
 * PAGE_SECRETS_FN 的结果 → 来源。what：这个值是什么（f 的闭包变量 a、c() 的返回值）。
 * 加密调用的选项对象里读到的 iv 也只是候选：读到的是现在的值，每次请求换 IV 的写法里不是发这条请求时用的那个
 */
export function sourcesFromPage(found: unknown, what: string): SecretSource[] {
  if (!Array.isArray(found)) return [];
  const out: SecretSource[] = [];
  for (const it of found as { p?: unknown; s?: unknown; b?: unknown; w?: unknown }[]) {
    if (!it || typeof it !== 'object') continue;
    const from = what + (typeof it.p === 'string' && it.p ? ' 的 ' + it.p : '') + (it.w ? '（CryptoJS 的 WordArray）' : '');
    if (typeof it.s === 'string') out.push({ from, text: it.s, near: true });
    else if (Array.isArray(it.b) && it.b.every((x) => typeof x === 'number')) out.push({ from, bytes: it.b as number[], near: true });
  }
  return out;
}
