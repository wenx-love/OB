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
  utf8Bytes, utf8Text, hexBytes, hexOf, base64Bytes, blockCipher, decryptMode, unpad, rc4, evpBytesToKey, aesGcmDecrypt, concatBytes, KEY_SIZES,
} from './algo-kit.js';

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
}

export interface KeyMaterial {
  bytes: Bytes;
  /** 这些字节是怎么从值得到的 */
  how: 'UTF-8 文本' | '十六进制' | 'Base64' | '字节';
  source: SecretSource;
}

const KEY_LENS = new Set([8, 12, 16, 24, 32]);

/** 来源 → 可以当密钥 / IV 的字节串（一个字符串可能有不止一种读法：按 UTF-8、按十六进制、按 Base64）；近的排前面 */
export function keyMaterial(sources: SecretSource[]): KeyMaterial[] {
  const out: KeyMaterial[] = [];
  const seen = new Map<string, KeyMaterial>();
  const add = (bytes: Bytes, how: KeyMaterial['how'], source: SecretSource): void => {
    if (!KEY_LENS.has(bytes.length)) return;
    const k = hexOf(bytes);
    const had = seen.get(k);
    if (had) { if (source.near && !had.source.near) { had.source = source; had.how = how; } return; }
    const m = { bytes, how, source };
    seen.set(k, m);
    out.push(m);
  };
  for (const s of sources) {
    if (s.bytes) add(Uint8Array.from(s.bytes), '字节', s);
    if (typeof s.text !== 'string' || s.text.length < 8 || s.text.length > 64) continue;
    add(utf8Bytes(s.text), 'UTF-8 文本', s);
    const h = hexBytes(s.text);
    if (h) add(h, '十六进制', s);
    const b = s.text.length >= 11 && /[A-Za-z]/.test(s.text) ? base64Bytes(s.text) : null;
    if (b) add(b, 'Base64', s);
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

/** 开头的这几个字节像文本：可见的 ASCII、换行制表，或者合法的 UTF-8 多字节序列（末尾允许截断） */
function textStart(b: Bytes): boolean {
  let i = 0;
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
 * 里面带着填充（PKCS7 一类：最后一个字节是填充的长度；或者补 0），先去掉再看
 */
function headLooksPlain(b: Bytes, bs: number, last: boolean): boolean {
  if (compression(concatBytes(b, new Uint8Array(4)))) return true;
  if (!last) return textStart(b);
  const n = b[b.length - 1];
  if (n >= 1 && n <= bs && n <= b.length) { const body = b.subarray(0, b.length - n); if (body.length === 0 || textStart(body)) return true; }
  let z = b.length;
  while (z > 0 && b[z - 1] === 0) z--;
  return z > 0 && textStart(b.subarray(0, z));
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
  input: 'Base64' | '十六进制';
  /** 密文解码后的字节数 */
  inputBytes: number;
  key: KeyMaterial;
  /** CryptoJS 口令模式：key 是口令，真正的密钥和 IV 是从口令和密文里的盐派生的 */
  derived?: { key: Bytes; iv: Bytes; salt: Bytes };
  iv: KeyMaterial | null;
  /** IV 不是另外给的：全 0、与密钥相同、带在密文开头 */
  ivRule?: 'zero' | 'key' | 'prefix';
  /** 明文不是 JSON，候选里只有这一个 IV 读得通：开头的一个分组没法严格核对（其余部分与 IV 无关，是确定的） */
  ivLikely?: boolean;
  /** IV 没找到：CBC 从第二个分组起与 IV 无关，明文少开头的一个分组 */
  ivUnknown?: boolean;
  /** 明文（去掉填充） */
  plain: Bytes;
  /** 明文按 UTF-8 的文本；明文是压缩数据时为 null */
  text: string | null;
  compressed?: 'gzip' | 'zlib';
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

/** 去填充后读得通（或是压缩数据）才算。补 0 只在末尾确实有 0 时才这么叫 */
function finish(out: Bytes, bs: number, paddings: Padding[] = PADDINGS): { plain: Bytes; text: string | null; padding: Padding; compressed?: 'gzip' | 'zlib' } | null {
  for (const padding of paddings) {
    if (padding === 'Zero' && out[out.length - 1] !== 0) continue;
    const u = unpad(out, bs, padding);
    if (!u || u.length === 0) continue;
    const z = compression(u);
    // 压缩数据没法靠「读得通」核对，只认填充最严格的 PKCS7
    if (z) { if (padding === 'PKCS7') return { plain: u, text: null, padding, compressed: z }; continue; }
    const text = readableText(u);
    if (text !== null) return { plain: u, text, padding };
  }
  return null;
}

/**
 * 用这些来源去解 value。解出来（通过核对）返回 hit；否则 hit 为 null，stats 说明试过什么。
 * maxMs：要 IV 的流式模式组合多，超时就停（timedOut）
 */
export function searchCipher(value: string, sources: SecretSource[], opts: { maxMs?: number } = {}): { hit: CipherHit | null; stats: CipherSearchStats } {
  const t0 = Date.now();
  const maxMs = opts.maxMs ?? 4000;
  const mats = keyMaterial(sources);
  const passes: SecretSource[] = [];
  { const seen = new Set<string>(); for (const s of [...sources].sort((a, b) => Number(!!b.near) - Number(!!a.near))) if (typeof s.text === 'string' && s.text.length >= 1 && s.text.length <= 256 && !seen.has(s.text)) { seen.add(s.text); passes.push(s); } }
  const inputs: { bytes: Bytes; input: CipherHit['input'] }[] = [];
  const v = value.trim();
  const hx = hexBytes(v);
  if (hx && hx.length >= 8) inputs.push({ bytes: hx, input: '十六进制' });
  const b64 = base64Bytes(v);
  if (b64 && b64.length >= 8 && !(hx && /^[0-9a-f]+$|^[0-9A-F]+$/.test(v))) inputs.push({ bytes: b64, input: 'Base64' });
  const stats: CipherSearchStats = { inputs: inputs.map((i) => i.input), keys: mats.length, passphrases: passes.length, tried: 0, ms: 0, timedOut: false };
  const done = (hit: CipherHit | null): { hit: CipherHit | null; stats: CipherSearchStats } => { stats.ms = Date.now() - t0; return { hit, stats }; };
  const cache = new Map<string, BlockCipher>();
  const cipherOf = (algo: CipherName, m: KeyMaterial): BlockCipher | null => {
    if (!KEY_SIZES[algo].includes(m.bytes.length)) return null;
    const k = algo + hexOf(m.bytes);
    let c = cache.get(k);
    if (!c) { c = blockCipher(algo, m.bytes)!; cache.set(k, c); }
    return c;
  };
  const late = (): boolean => { if (Date.now() - t0 > maxMs) { stats.timedOut = true; return true; } return false; };
  let partial: CipherHit | null = null;

  for (const { bytes: B, input } of inputs) {
    const base = { input, inputBytes: B.length };
    // ① CryptoJS 口令模式 / openssl enc：密文以 "Salted__" 开头，后面 8 字节是盐
    if (B.length >= 24 && utf8Text(B.subarray(0, 8)) === 'Salted__') {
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
            if (f) return done({ ...base, algo, keyBits: kl * 8, mode, padding: f.padding, key: { bytes: utf8Bytes(p.text!), how: 'UTF-8 文本', source: p }, derived: { key: d.key, iv: d.iv, salt }, iv: null, plain: f.plain, text: f.text, ...(f.compressed ? { compressed: f.compressed } : {}) });
          }
        }
        if (late()) break;
      }
    }
    // ② ECB、CBC：每把密钥只要解开头的一两个分组就知道对不对
    for (const m of mats) {
      for (const algo of ALGOS) {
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
          if (f) return done({ ...hitBase, mode: 'ECB', padding: f.padding, iv: null, plain: f.plain, text: f.text, ...(f.compressed ? { compressed: f.compressed } : {}) });
        }
        const ivs: { iv: Bytes; m: KeyMaterial | null; rule?: CipherHit['ivRule'] }[] = [
          ...mats.filter((x) => x.bytes.length === bs).map((x) => ({ iv: x.bytes, m: x })),
          { iv: new Uint8Array(bs), m: null, rule: 'zero' as const },
          ...(m.bytes.length >= bs ? [{ iv: m.bytes.subarray(0, bs), m: null, rule: 'key' as const }] : []),
        ];
        const xor = (iv: Bytes): Bytes => { const o = new Uint8Array(bs); for (let i = 0; i < bs; i++) o[i] = d1[i] ^ iv[i]; return o; };
        if (B.length === bs) {
          for (const x of ivs) {
            const f = finish(xor(x.iv), bs);
            if (f && f.padding === 'PKCS7' && f.text !== null && isJson(f.text)) { const rule = x.rule ?? (x.m && sameBytes(x.m.bytes, m.bytes.subarray(0, bs)) ? 'key' as const : undefined); return done({ ...hitBase, mode: 'CBC', padding: f.padding, iv: rule ? null : x.m, ...(rule ? { ivRule: rule } : {}), plain: f.plain, text: f.text }); }
          }
          continue;
        }
        // CBC 从第二个分组起与 IV 无关：先看第二个分组
        const p2 = new Uint8Array(bs);
        c.decryptBlock(B, bs, p2, 0);
        for (let i = 0; i < bs; i++) p2[i] ^= B[i];
        if (!headLooksPlain(p2, bs, B.length === 2 * bs)) continue;
        const rest = decryptMode(c, 'CBC', B, new Uint8Array(bs))!.subarray(bs);
        // 第一个分组是 D(C1) ^ IV：候选的 IV 都是可见字符时，错的 IV 也常常异或出可见字符。整段是合法的 JSON 才确定是这个 IV；
        // 明文不是 JSON 时，只有一个候选读得通才用它（标 ivLikely：开头这一个分组没法严格核对），不止一个就当没找到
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
        const sure = fits.find((y) => y.json || y.f.compressed) ?? (fits.length === 1 ? fits[0] : null);
        if (sure) {
          const { x, f } = sure;
          const rule = x.rule ?? (x.m && sameBytes(x.m.bytes, m.bytes.subarray(0, bs)) ? 'key' as const : undefined);
          return done({ ...hitBase, mode: 'CBC', padding: f.padding, iv: rule ? null : x.m, ...(rule ? { ivRule: rule } : {}), ...(sure.json || f.compressed ? {} : { ivLikely: true }), plain: f.plain, text: f.text, ...(f.compressed ? { compressed: f.compressed } : {}) });
        }
        const f = finish(rest, bs);
        if (f && f.text !== null) {
          // 第二个分组起自己就是完整的 JSON：密文开头的那个分组是 IV
          const whole = isJson(f.text);
          const h: CipherHit = { ...hitBase, mode: 'CBC', padding: f.padding, iv: null, plain: f.plain, text: f.text, ...(whole ? { ivRule: 'prefix' as const } : { ivUnknown: true }) };
          if (whole) return done(h);
          partial ??= h;
        }
      }
    }
    if (partial) continue;
    // ③ AES-GCM：IV 另给，或带在密文开头（12 或 16 字节）；认证标签对得上才算
    for (const m of mats) {
      const c = cipherOf('AES', m);
      if (!c || B.length < 16 + 12 + 1) continue;
      const tries: { iv: Bytes; data: Bytes; m: KeyMaterial | null; rule?: CipherHit['ivRule'] }[] = [
        { iv: B.subarray(0, 12), data: B.subarray(12), m: null, rule: 'prefix' },
        ...(m.source.near ? mats.filter((x) => x.source.near && (x.bytes.length === 12 || x.bytes.length === 16)).map((x) => ({ iv: x.bytes, data: B, m: x })) : []),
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
        const z = compression(out), text = z ? null : (utf8Text(out) ?? null);
        return done({ ...base, algo: 'AES', keyBits: m.bytes.length * 8, mode: 'GCM', padding: null, key: m, iv: x.m, ...(x.rule ? { ivRule: x.rule } : {}), plain: out, text, ...(z ? { compressed: z } : {}) });
      }
      if (late()) break;
    }
    // ④ CFB、OFB、CTR：要 IV。只用离解密代码近的密钥和 IV（组合多）
    const nearMats = mats.filter((x) => x.source.near);
    outer: for (const m of nearMats) {
      for (const algo of ALGOS) {
        const c = cipherOf(algo, m);
        if (!c) continue;
        const bs = c.blockSize;
        const ivs: { iv: Bytes; data: Bytes; m: KeyMaterial | null; rule?: CipherHit['ivRule'] }[] = [
          ...nearMats.filter((x) => x.bytes.length === bs).map((x) => ({ iv: x.bytes, data: B, m: x })),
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
          if (f) return done({ ...base, algo, keyBits: m.bytes.length * 8, mode, padding: f.padding, key: m, iv: x.m, ...(x.rule ? { ivRule: x.rule } : {}), plain: f.plain, text: f.text, ...(f.compressed ? { compressed: f.compressed } : {}) });
        }
        if (late()) break outer;
      }
    }
    // ⑤ RC4：密钥长度随意
    for (const p of passes) {
      const key = utf8Bytes(p.text!);
      if (key.length < 4 || key.length > 256) continue;
      stats.tried++;
      if (!textStart(rc4(key, B.subarray(0, Math.min(B.length, 48))))) continue;
      const text = readableText(rc4(key, B));
      if (text !== null && B.length >= 16) return done({ ...base, algo: 'RC4', keyBits: key.length * 8, mode: null, padding: null, key: { bytes: key, how: 'UTF-8 文本', source: p }, iv: null, plain: utf8Bytes(text), text });
      if (late()) break;
    }
  }
  return done(partial);
}

/** 字节串的两种写法：能当文本读的写文本，同时给十六进制 */
export function bytesLabel(b: Bytes): string {
  const t = utf8Text(b);
  const printable = t !== null && /^[\x20-\x7e]+$/.test(t);
  return (printable ? JSON.stringify(t) + '（十六进制 ' + hexOf(b) + '）' : '十六进制 ' + hexOf(b));
}

/** 算法的名字：AES-256-ECB、3DES-CBC、SM4-CTR、AES-128-GCM、RC4 */
export function cipherName(h: CipherHit): string {
  return (h.algo === 'AES' ? 'AES-' + h.keyBits : h.algo) + (h.mode ? '-' + h.mode : '');
}

/** 结论与依据，一行一条（面板照着显示；导出的说明里也用） */
export function describeHit(h: CipherHit): string[] {
  const bs = h.algo === 'AES' || h.algo === 'SM4' ? 16 : 8;
  const out: string[] = [];
  out.push('密文：' + h.input + '，解码后 ' + h.inputBytes + ' 字节' + (h.derived ? '；开头是 "Salted__" 加 8 字节的盐（CryptoJS 把密钥写成字符串时的格式，与 openssl enc 相同）' : ''));
  if (h.derived) {
    out.push('口令：' + JSON.stringify(h.key.source.text ?? '') + '——' + h.key.source.from);
    out.push('密钥和 IV 是从口令和盐派生的（EVP_BytesToKey，MD5，1 轮）：密钥 ' + hexOf(h.derived.key) + (h.mode === 'CBC' ? '，IV ' + hexOf(h.derived.iv) : '') + '，盐 ' + hexOf(h.derived.salt));
  } else {
    out.push('密钥：' + h.key.bytes.length + ' 字节，' + bytesLabel(h.key.bytes) + (h.key.how === '十六进制' || h.key.how === 'Base64' ? '，代码里写成 ' + h.key.how + ' ' + JSON.stringify(h.key.source.text ?? '') : '') + '——' + h.key.source.from);
  }
  if (h.mode && h.mode !== 'ECB' && !h.derived) {
    if (h.iv) out.push('IV：' + h.iv.bytes.length + ' 字节，' + bytesLabel(h.iv.bytes) + '——' + h.iv.source.from);
    else if (h.ivRule === 'zero') out.push('IV：' + bs + ' 个 0 字节');
    else if (h.ivRule === 'key') out.push('IV：与密钥' + (h.key.bytes.length === bs ? '相同' : '的前 ' + bs + ' 个字节相同'));
    else if (h.ivRule === 'prefix') out.push('IV：带在密文开头（解码后的前 ' + (h.mode === 'GCM' ? h.inputBytes - h.plain.length - 16 : bs) + ' 个字节），后面才是密文' + (h.mode === 'GCM' ? '，最后 16 个字节是认证标签' : ''));
    else if (h.ivUnknown) out.push('IV：没找到。CBC 从第二个分组起与 IV 无关，所以下面的明文少开头的 ' + bs + ' 个字节');
  }
  if (h.padding) out.push('填充：' + (h.padding === 'None' ? '不填充（明文长度正好是分组的整数倍）' : h.padding === 'Zero' ? '末尾补 0' : h.padding));
  out.push('依据：用上面的密钥在本地按标准 ' + cipherName(h) + ' 解这段密文，'
    + (h.mode === 'GCM' ? '认证标签对得上' : (h.padding && h.padding !== 'None' && h.padding !== 'Zero' ? '填充合法、' : '') + (h.compressed ? '解出来是 ' + h.compressed + ' 压缩数据' : '解出来整段是读得通的文本'))
    + '——密钥、模式、填充有一样不对都得不到这个结果');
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

/** PAGE_SECRETS_FN 的结果 → 来源。what：这个值是什么（f 的闭包变量 a、c() 的返回值） */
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
