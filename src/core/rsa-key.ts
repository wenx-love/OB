/**
 * 2026-12-05 用户（剑鱼标讯 jianyu360.cn 搜索页的 searchList，返回内容 { antiEncrypt, data, secretKey }，插件分析不出来）：
 * 「这个分工解决，我要的是所有网站都能解出来」。secretKey 是 128 字节的 Base64：页面用 RSA 私钥（JSEncrypt.setPrivateKey + decrypt，
 * 私钥的 PEM 是运行时拼出来的）解出 AES 的密钥。
 *
 * 这里是通用的一步：拿一段写成文字的 RSA 密钥解一段密文——
 *   密钥：PEM 的 PKCS#8 私钥（PRIVATE KEY）、PKCS#1 私钥（RSA PRIVATE KEY）、SPKI 公钥（PUBLIC KEY）、PKCS#1 公钥（RSA PUBLIC KEY），
 *         或者只有 Base64 / 十六进制的 DER（JSEncrypt.parseKey 认的那几种）；中间的空白、换行（真的或写成 \n 的）、引号不算；
 *         一长段文字里夹着的 PEM 也找得到；
 *   私钥：密文^d mod n；公钥：密文^e mod n（服务器拿私钥“加密”、页面拿公钥解开的那种，填充一般是第 1 类）；
 *   密文：十六进制或 Base64（连同 URL 安全的写法），不超过模的字节数、小于模。
 * 解出来按填充（PKCS#1 v1.5 加密 / 签名填充、OAEP、没有填充）拆开（rsa-check 的 splitPadding）。对不上已知填充的不算（密钥不对、密文不是它加密的）。
 *
 * strong：结构本身就能说明解对了——OAEP（标签摘要对上，错的密钥碰上的机会 2^-160）、签名填充（至少 8 个 FF）、没有填充（整段读得通）、
 * PKCS#1 v1.5 加密填充且里面是至少 8 个字节读得通的文本。PKCS#1 v1.5 加密填充的结构很弱（00 02、8 个非零字节、00：错的密钥约 16 万次碰上一次），
 * 里面又不是文本的，strong 为 false：要和记录到的返回值对上才能下结论
 */
import { hexBytes, hexOf, base64Bytes, base64Of, utf8Text, type Bytes } from './algo-kit.js';
import { modInverse, modPow, splitPadding, type RsaPadding } from './rsa-check.js';

export interface RsaKey {
  kind: 'private' | 'public';
  format: 'PKCS#8' | 'PKCS#1' | 'SPKI';
  /** 模的位数 */
  bits: number;
  n: bigint;
  e: bigint;
  /** 私钥指数（私钥才有） */
  d?: bigint;
  /** 文字里有 -----BEGIN … ----- 那几行 */
  armored: boolean;
}

// ── DER（只读到用得上的：SEQUENCE、INTEGER、OCTET STRING、BIT STRING、OID） ──

interface Tlv { tag: number; start: number; end: number }
function tlv(b: Bytes, at: number): Tlv | null {
  if (at + 2 > b.length) return null;
  const tag = b[at];
  let len = b[at + 1], p = at + 2;
  if (len & 0x80) {
    const n = len & 0x7f;
    if (n < 1 || n > 4 || p + n > b.length) return null;
    len = 0;
    for (let i = 0; i < n; i++) len = len * 256 + b[p + i];
    p += n;
  }
  if (p + len > b.length) return null;
  return { tag, start: p, end: p + len };
}
function children(b: Bytes, t: Tlv): Tlv[] | null {
  const out: Tlv[] = [];
  for (let at = t.start; at < t.end;) {
    const c = tlv(b, at);
    if (!c || c.end > t.end || out.length > 16) return null;
    out.push(c);
    at = c.end;
  }
  return out;
}
const intOf = (b: Bytes, t: Tlv): bigint => (t.end > t.start ? BigInt('0x' + hexOf(b.subarray(t.start, t.end))) : 0n);
/** AlgorithmIdentifier 的 OID 在 PKCS#1 那一支下（rsaEncryption 1.2.840.113549.1.1.1，连同 OAEP、PSS 的 OID） */
function rsaAlg(b: Bytes, t: Tlv): boolean {
  const k = t.tag === 0x30 ? children(b, t) : null;
  return !!k?.length && k[0].tag === 0x06 && hexOf(b.subarray(k[0].start, k[0].end)).startsWith('2a864886f70d0101');
}
function keyOfDer(b: Bytes): Omit<RsaKey, 'armored'> | null {
  const top = tlv(b, 0);
  if (!top || top.tag !== 0x30) return null;
  const k = children(b, top);
  if (!k) return null;
  const done = (kind: RsaKey['kind'], format: RsaKey['format'], n: bigint, e: bigint, d?: bigint): Omit<RsaKey, 'armored'> | null => {
    const bits = n.toString(2).length;
    if (bits < 256 || bits > 8192 || e < 3n || e >= n || (d !== undefined && (d < 2n || d >= n))) return null;
    return { kind, format, bits, n, e, ...(d !== undefined ? { d } : {}) };
  };
  // PKCS#1 私钥：version、n、e、d、p、q、dp、dq、qinv 都是 INTEGER
  if (k.length >= 9 && k.slice(0, 9).every((x) => x.tag === 0x02)) return done('private', 'PKCS#1', intOf(b, k[1]), intOf(b, k[2]), intOf(b, k[3]));
  // PKCS#1 公钥：n、e
  if (k.length === 2 && k[0].tag === 0x02 && k[1].tag === 0x02) return done('public', 'PKCS#1', intOf(b, k[0]), intOf(b, k[1]));
  // PKCS#8：version、AlgorithmIdentifier、OCTET STRING { PKCS#1 私钥 }
  if (k.length >= 3 && k[0].tag === 0x02 && k[2].tag === 0x04 && rsaAlg(b, k[1])) {
    const inner = keyOfDer(b.subarray(k[2].start, k[2].end));
    return inner?.kind === 'private' ? { ...inner, format: 'PKCS#8' } : null;
  }
  // SPKI：AlgorithmIdentifier、BIT STRING { 00 ‖ PKCS#1 公钥 }
  if (k.length === 2 && k[1].tag === 0x03 && rsaAlg(b, k[0]) && b[k[1].start] === 0) {
    const inner = keyOfDer(b.subarray(k[1].start + 1, k[1].end));
    return inner?.kind === 'public' ? { ...inner, format: 'SPKI' } : null;
  }
  return null;
}

/** 文字里的密钥正文（DER 的字节）：PEM 的一块块；没有 PEM 的整段当 Base64 或十六进制 */
function keyBodies(text: string): { der: Bytes; armored: boolean }[] {
  const out: { der: Bytes; armored: boolean }[] = [];
  // 写成 \n、\r 的换行（从代码里抄出来的字符串）
  const s = text.replace(/\\[nrt]/g, '\n');
  const pem = /-----BEGIN[^-\n]*-----([\s\S]*?)-----END[^-\n]*-----/g;
  let any = false;
  for (let m = pem.exec(s); m && out.length < 8; m = pem.exec(s)) {
    any = true;
    // 加密过的 PEM 的头（Proc-Type、DEK-Info）、空白、引号（+ 是 Base64 的字符，不能去；代码里拼接的在 rsaKeySpots 里已经接好）
    const body = m[1].replace(/^[A-Za-z-]+:.*$/gm, '').replace(/[\s"'`]/g, '');
    const der = base64Bytes(body);
    if (der) out.push({ der, armored: true });
  }
  if (any) return out;
  const body = s.replace(/[\s"'`]/g, '');
  if (body.length < 100 || body.length > 40000) return out;
  if (/^[0-9a-fA-F]+$/.test(body)) { const der = hexBytes(body); if (der) out.push({ der, armored: false }); }
  const der = base64Bytes(body);
  if (der) out.push({ der, armored: false });
  return out;
}

// ── 写成 PEM（SPKI 公钥） ──

/** DER 的长度：128 以下一个字节，否则 0x80 + 字节数，后面是大端的长度 */
function derLen(n: number): number[] {
  if (n < 0x80) return [n];
  const out: number[] = [];
  for (let x = n; x > 0; x = Math.floor(x / 256)) out.unshift(x & 0xff);
  return [0x80 | out.length, ...out];
}
const derOf = (tag: number, body: number[]): number[] => [tag, ...derLen(body.length), ...body];
/** INTEGER：大端、最少的字节；最高位是 1 的前面补一个 00（不然读成负数） */
function derInt(x: bigint): number[] {
  let h = x.toString(16);
  if (h.length % 2) h = '0' + h;
  const b = Array.from(hexBytes(h) ?? []);
  if (!b.length) b.push(0);
  if (b[0] & 0x80) b.unshift(0);
  return derOf(0x02, b);
}
/** rsaEncryption（1.2.840.113549.1.1.1）的 AlgorithmIdentifier，参数是 NULL */
const RSA_ALG_ID = [0x30, 0x0d, 0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x01, 0x05, 0x00];

/**
 * 2026-12-08 用户（passport.fang.com 的登录：公钥是 GET …/pwdpublickeyinit 返回的十六进制模、指数，页面拼成 PEM 再交给 JSEncrypt）：
 * 「分析运行时密钥时，插件只给“来源说明”，不给实际值」「和明文、指数、模这些放一块，写成PEM」「记住我要的是所有网站通用的插件」。
 * 模 n、指数 e 写成 SPKI 公钥（-----BEGIN PUBLIC KEY-----，Base64 每行 64 个字符）：和 OpenSSL、node:crypto 导出的写法一样，
 * JSEncrypt.setPublicKey、crypto.createPublicKey 都认。不管公钥是写在脚本里、更早的返回内容给的，还是运行时拼的，只用 n、e
 */
export function rsaPublicPem(n: bigint, e: bigint): string {
  const pkcs1 = derOf(0x30, [...derInt(n), ...derInt(e)]);
  const spki = derOf(0x30, [...RSA_ALG_ID, ...derOf(0x03, [0x00, ...pkcs1])]);
  return pemOf('PUBLIC KEY', spki);
}
function pemOf(name: string, der: number[]): string {
  const b64 = base64Of(new Uint8Array(der));
  const lines: string[] = [];
  for (let i = 0; i < b64.length; i += 64) lines.push(b64.slice(i, i + 64));
  return '-----BEGIN ' + name + '-----\n' + lines.join('\n') + '\n-----END ' + name + '-----';
}

/** 一把私钥的几个数 */
interface PrivateParts { n: bigint; e: bigint; d: bigint; p: bigint; q: bigint }
const gcd = (a: bigint, b: bigint): bigint => { while (b) [a, b] = [b, a % b]; return a; };

/**
 * 2026-12-17 用户（剑鱼标讯的 secretKey）：「RSA 这里怎么没有像上面那个 AES 加密一样，有密钥、iv、填充这样的表格」。
 * 从页面解密时真正用到的模和指数（rsa-check 的 decryptByModPow 核对过的）算出整把私钥：
 *   两次模幂（p、dp 和 q、dq）：e = dp 对 p−1 的逆，也必须等于 dq 对 q−1 的逆；
 *   一次模幂（n、d）：公钥指数试常见的几个，a^(e·d) ≡ a (mod n) 才算，再由 e·d−1 把 n 分解成 p、q。
 * 算不出整把的返回 null（指数不常见、用公钥解开的）
 */
export function privatePartsOf(used: { m: bigint; e: bigint }[]): PrivateParts | null {
  if (used.length === 2) {
    const [{ m: p, e: dp }, { m: q, e: dq }] = used, e = modInverse(dp, p - 1n);
    if (e === null || e < 3n || e !== modInverse(dq, q - 1n)) return null;
    const d = modInverse(e, ((p - 1n) * (q - 1n)) / gcd(p - 1n, q - 1n));
    return d === null ? null : { n: p * q, e, d, p, q };
  }
  if (used.length !== 1) return null;
  const { m: n, e: d } = used[0];
  // 指数很短的是公钥
  if (d < 1n << 64n) return null;
  const e = [65537n, 3n, 17n, 5n, 257n].find((x) => [2n, 3n].every((a) => modPow(a, x * d, n) === a));
  if (e === undefined) return null;
  let t = e * d - 1n, s = 0;
  while (t % 2n === 0n) { t /= 2n; s++; }
  for (const a of [2n, 3n, 5n, 7n, 11n, 13n, 17n, 19n, 23n, 29n]) {
    for (let x = modPow(a, t, n), i = 0; i < s && x !== 1n && x !== n - 1n; i++) {
      const y = (x * x) % n;
      if (y === 1n) { const p = gcd(x - 1n, n), q = n / p; return { n, e, d, p: p > q ? p : q, q: p > q ? q : p }; }
      x = y;
    }
  }
  return null;
}

/** 私钥写成 PKCS#8（-----BEGIN PRIVATE KEY-----）：和 OpenSSL、node:crypto 导出的写法一样，JSEncrypt.setPrivateKey、crypto.createPrivateKey 都认 */
export function rsaPrivatePem(k: PrivateParts): string | null {
  const qInv = modInverse(k.q, k.p);
  if (qInv === null) return null;
  const pkcs1 = derOf(0x30, [0n, k.n, k.e, k.d, k.p, k.q, k.d % (k.p - 1n), k.d % (k.q - 1n), qInv].flatMap(derInt));
  return pemOf('PRIVATE KEY', derOf(0x30, [...derInt(0n), ...RSA_ALG_ID, ...derOf(0x04, pkcs1)]));
}

/** 页面解这段密文用的密钥，写给人看的几行要用的 */
export interface UsedRsaKey {
  kind: RsaKey['kind'];
  /** 由那几个数写成的 PEM；算不出整把的是 null */
  pem: string | null;
  /** texts 里哪一段就是这把密钥（页面把它当文字传过的）：第几段、怎么写的 */
  text?: { index: number; format: RsaKey['format']; armored: boolean };
  /** 模、指数（十六进制）：算不出整把私钥时照写。分两次算、又合不成整把的没有指数 */
  n: string;
  exp?: string;
}
/** used：核对过的模和指数；texts：记录到的、可能就是密钥的文字 */
export function usedRsaKey(used: { m: bigint; e: bigint }[], texts: string[]): UsedRsaKey | null {
  if (!used.length) return null;
  const n = used.reduce((a, x) => a * x.m, 1n), short = used.length === 1 && used[0].e < 1n << 64n;
  const parts = short ? null : privatePartsOf(used);
  const out: UsedRsaKey = { kind: short ? 'public' : 'private', pem: short ? rsaPublicPem(n, used[0].e) : parts ? rsaPrivatePem(parts) : null, n: n.toString(16) };
  const exp = parts?.d ?? (used.length === 1 ? used[0].e : undefined);
  if (exp !== undefined) out.exp = exp.toString(16);
  for (const [index, t] of texts.entries()) {
    const k = parseRsaKey(t);
    if (k && k.n === n && k.kind === out.kind) { out.text = { index, format: k.format, armored: k.armored }; break; }
  }
  return out;
}

/** 一段文字里的 RSA 密钥（私钥、公钥都认）；认不出返回 null */
export function parseRsaKey(text: string): RsaKey | null {
  if (text.length > 60000) return null;
  for (const c of keyBodies(text)) {
    const k = keyOfDer(c.der);
    if (k) return { ...k, armored: c.armored };
  }
  return null;
}

export interface RsaKeyDecrypt {
  /** 第几个密钥、第几段密文 */
  keyIndex: number;
  cipherIndex: number;
  key: { kind: RsaKey['kind']; format: RsaKey['format']; bits: number; armored: boolean };
  /** 密文是怎么写的 */
  input: 'Base64' | '十六进制';
  /** 不会是 unknown */
  padding: RsaPadding;
  /** 填充里面的内容：读得通的是文本（JSEncrypt.decrypt 返回的就是它），否则 null */
  text: string | null;
  hex: string;
  /** 结构本身就说明解对了（见文件开头）；false 的要和记录到的返回值对上才能下结论 */
  strong: boolean;
}

/** 读得通的文本：能按 UTF-8 解开，没有控制字符（同 rsa-check） */
const readable = (b: Bytes): string | null => {
  if (!b.length) return null;
  const s = utf8Text(b);
  // eslint-disable-next-line no-control-regex
  return s !== null && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f�]/.test(s) ? s : null;
};

/** 密文当整数看：十六进制、Base64；不超过 k 个字节（前面的 0 可能省掉了，最多省 8 个）、小于模 */
function cipherInts(s: string, n: bigint, k: number): { x: bigint; input: RsaKeyDecrypt['input'] }[] {
  const v = s.trim().replace(/\s+/g, '');
  const out: { x: bigint; input: RsaKeyDecrypt['input'] }[] = [];
  if (/^[0-9a-fA-F]+$/.test(v) && v.length <= 2 * k && v.length >= 2 * (k - 8)) {
    const x = BigInt('0x' + v);
    if (x > 1n && x < n) out.push({ x, input: '十六进制' });
  }
  const b = base64Bytes(v);
  if (b && b.length <= k && b.length >= k - 8) {
    const x = BigInt('0x' + (hexOf(b) || '0'));
    if (x > 1n && x < n) out.push({ x, input: 'Base64' });
  }
  return out;
}

/**
 * 拿这几段文字里的 RSA 密钥解这几段密文：结构能说明解对了（strong）的第一个；没有的话取第一个填充对得上的；都没有返回 null。
 * 最多各看 40 个，超过 maxMs 毫秒停下
 */
export function rsaDecryptWithKeys(keys: string[], ciphers: string[], maxMs = 2000): RsaKeyDecrypt | null {
  const began = Date.now();
  let weak: RsaKeyDecrypt | null = null;
  const seen = new Set<string>();
  for (let ki = 0; ki < keys.length && ki < 40; ki++) {
    const key = parseRsaKey(keys[ki]);
    if (!key) continue;
    // 同一把钥匙（文字写法不同）只试一次
    const id = key.n.toString(36) + ':' + (key.d ?? key.e).toString(36);
    if (seen.has(id)) continue;
    seen.add(id);
    const k = (key.bits + 7) >> 3;
    for (let ci = 0; ci < ciphers.length && ci < 40; ci++) {
      for (const c of cipherInts(ciphers[ci], key.n, k)) {
        if (Date.now() - began > maxMs) return weak;
        const sp = splitPadding(modPow(c.x, key.d ?? key.e, key.n), k);
        if (sp.padding.kind === 'unknown') continue;
        const text = readable(sp.body);
        const strong = sp.padding.kind === 'oaep' || sp.padding.kind === 'none'
          || (sp.padding.kind === 'pkcs1-sig' && sp.padding.fill >= 8)
          || (sp.padding.kind === 'pkcs1-enc' && text !== null && sp.body.length >= 8);
        const hit: RsaKeyDecrypt = { keyIndex: ki, cipherIndex: ci, key: { kind: key.kind, format: key.format, bits: key.bits, armored: key.armored }, input: c.input, padding: sp.padding, text, hex: hexOf(sp.body), strong };
        if (strong) return hit;
        weak ??= hit;
      }
    }
  }
  return weak;
}

export interface RsaKeySpot {
  start: number;
  end: number;
  /** 接起来的密钥文字（PEM 分行拼的已经接好），可以直接交给 parseRsaKey / rsaDecryptWithKeys */
  text: string;
  kind: RsaKey['kind'];
  format: RsaKey['format'];
  bits: number;
}

/**
 * 代码里写着的 RSA 密钥（私钥、公钥）：PEM（一个字符串里带 \n 的、分行用 + 拼的、模板字符串里真换行的）、只有 Base64 正文的。最多 max 处。
 * 分行接起来的规则同 sm2KeySpots：加号只在两个引号之间才算拼接（Base64 的一行可能以 + 开头）
 */
export function rsaKeySpots(code: string, max = 8): RsaKeySpot[] {
  const out: RsaKeySpot[] = [];
  // DER 的 SEQUENCE（30）写成 Base64 第一个字符是 M（MI：30 81 / 30 82；512 位的公钥 30 5c 是 MF）：长的 Base64 一段段看
  const b64Re = /M[A-Za-z0-9+/]{60,}={0,2}/g;
  for (let m = b64Re.exec(code); m && out.length < max; m = b64Re.exec(code)) {
    let text = m[0], end = m.index + m[0].length;
    for (let k = 0; k < 120; k++) {
      const gap = /^(?:\\[nrt]|\s|["'`]\s*\+\s*["'`])+/.exec(code.slice(end, end + 40));
      if (!gap) break;
      const next = /^[A-Za-z0-9+/]{4,}={0,2}/.exec(code.slice(end + gap[0].length, end + gap[0].length + 200));
      if (!next) break;
      text += next[0];
      end += gap[0].length + next[0].length;
    }
    b64Re.lastIndex = end;
    if (text.length < 120) continue;
    const key = parseRsaKey(text);
    if (key) out.push({ start: m.index, end, text, kind: key.kind, format: key.format, bits: key.bits });
  }
  return out;
}
