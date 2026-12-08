/**
 * 2026-12-08 用户：
 *   - 「POST 请求体即使不是 key=value 表单，也要有“请求体”区域」；
 *   - 「显示 Content-Type、原始长度、是否 Base64、是否像 RSA 密文、是否为原始字符串而非字段」；
 *   - 「不能把 RSA body 误判成普通 Base64 或无 body」「RSA 公钥密文不要尝试私钥解密，明确写“公钥加密，无明文”」。
 * 起因：birdreport 的 activity/search，Content-Type 写的是表单，正文整段是 RSA 密文的 Base64。
 *
 * 这里只看正文本身，不下加密方式的结论：
 *   - Content-Type、多少个字符；
 *   - 拆没拆成字段（JSON、表单），还是整段是一个值；
 *   - 整段是一个值时：什么写法（Base64、十六进制、二进制），解码后几个字节；
 *   - 字节数是不是正好是常见的 RSA 模长。
 * 是不是某把公钥加密出来的，要和页面脚本里的公钥比（rsaBlocks）：模长一样、每段按整数都比模小。
 * 这只说明「像」：公钥加密的密文没有私钥解不开，也重算不出来（填充里有随机字节），要记录到加密调用才确定
 */
import { extractWireFields, encodedBodyNotForm } from './semantic-names.js';
import { valueShape } from './field-verdict.js';
import { isBinaryString, latin1Bytes, binaryFacts } from './binary-payload.js';
import { hexOf, hexBytes, base64Canonical, type Bytes } from './algo-kit.js';
import { parseRsaKey, rsaKeySpots, type RsaKey } from './rsa-key.js';

export interface BodyFacts {
  /** 请求头里写的 Content-Type（没写是 null） */
  contentType: string | null;
  chars: number;
  /** json / form：拆成了字段；value：整段是一个编码过的值；binary：二进制；text：别的文字 */
  kind: 'json' | 'form' | 'value' | 'binary' | 'text';
  /** 拆成了几个字段（json、form） */
  fields: number;
  /** 写法：给人看的一句话 */
  shape: string;
  /** 整段是一个值（或二进制）时解码后的字节 */
  bytes: Bytes | null;
  /** Content-Type 和正文对不上：写的是表单 / JSON，正文却整段是一个值 */
  ctSays: 'form' | 'json' | null;
  /** 字节数正好是常见 RSA 模长（512、1024、2048、3072、4096 位）时的位数 */
  rsaBits: number | null;
}

const RSA_BYTES = new Set([64, 128, 256, 384, 512]);

export function bodyFacts(text: string, contentType: string | null): BodyFacts {
  const ct = contentType?.trim() || null;
  const base = { contentType: ct, chars: text.length, fields: 0, bytes: null, ctSays: null, rsaBits: null };
  const said = (kind: BodyFacts['kind']): BodyFacts['ctSays'] =>
    kind === 'json' || kind === 'form' ? null : /x-www-form-urlencoded/i.test(ct ?? '') ? 'form' : /json/i.test(ct ?? '') ? 'json' : null;
  if (isBinaryString(text)) {
    const b = latin1Bytes(text);
    return { ...base, kind: 'binary', shape: binaryFacts(b), bytes: b, ctSays: said('binary'), rsaBits: RSA_BYTES.has(b.length) ? b.length * 8 : null };
  }
  const fs = extractWireFields({ method: 'POST', url: 'http://body.invalid/', postData: { text, ...(ct ? { mimeType: ct } : {}) } });
  const t = text.trim();
  let json = false;
  if (t.startsWith('{') || t.startsWith('[')) { try { JSON.parse(t); json = true; } catch { /* 不是 JSON */ } }
  if (json) { const n = fs.filter((f) => f.where === 'body').length; return { ...base, kind: 'json', fields: n, shape: 'JSON，拆成 ' + n + ' 个字段' }; }
  const form = fs.filter((f) => f.where === 'form').length;
  if (form > 0) return { ...base, kind: 'form', fields: form, shape: '表单（key=value），拆成 ' + form + ' 个字段' };
  // 整段是 JSON 字符串（"…"）：看引号里面的；地址编码过的（%2B%3D）：解开再看
  let v = t;
  if (v.startsWith('"')) { try { const s = JSON.parse(v); if (typeof s === 'string') v = s.trim(); } catch { /* 原样 */ } }
  let how = '';
  if (/%[0-9A-Fa-f]{2}/.test(v)) { try { const d = decodeURIComponent(v); if (d !== v && valueShape(d).bytes) { v = d; how = '地址编码过的 '; } } catch { /* 原样 */ } }
  const sh = valueShape(v);
  const kind: BodyFacts['kind'] = sh.bytes ? 'value' : 'text';
  // 解不出字节的：没有空白的一串（自定义编码的令牌）也算一个值，带空白的是一段文字
  const lead = kind === 'value' || !/\s/.test(v) ? '整段是一个值，不是 key=value 字段：' : '整段是一段文字，不是 key=value 字段：';
  return { ...base, kind, shape: lead + how + sh.text, bytes: sh.bytes, ctSays: said(kind), rsaBits: sh.bytes && RSA_BYTES.has(sh.bytes.length) ? sh.bytes.length * 8 : null };
}

/**
 * 这些字节像不像用模为 n（bits 位）的公钥加密出来的：字节数是模的字节数的整数倍（分段加密的每一段一样长），每一段按整数都比模小、大于 1。
 * 像的话返回分了几段，不像返回 0。只是必要条件：随机字节有一半以上的机会也满足
 */
export function rsaBlocks(bytes: Bytes, n: bigint, bits: number): number {
  const k = (bits + 7) >> 3;
  if (k < 32 || bytes.length === 0 || bytes.length % k !== 0) return 0;
  for (let i = 0; i < bytes.length; i += k) {
    const x = BigInt('0x' + (hexOf(bytes.subarray(i, i + k)) || '0'));
    if (x >= n || x < 2n) return 0;
  }
  return bytes.length / k;
}

/** 代码里写着的一把 RSA 密钥：在代码里的位置、公钥还是私钥、模（十六进制）。按脚本留着，每个请求的正文拿来比（rsaKeyFor） */
export interface RsaModulus { start: number; end: number; kind: RsaKey['kind']; format: RsaKey['format']; bits: number; n: string }

/** 代码里写着的 RSA 密钥（rsaKeySpots）的模 */
export function rsaModuli(code: string): RsaModulus[] {
  const out: RsaModulus[] = [];
  for (const s of rsaKeySpots(code)) {
    const key = parseRsaKey(s.text);
    if (key) out.push({ start: s.start, end: s.end, kind: key.kind, format: key.format, bits: key.bits, n: key.n.toString(16) });
  }
  return out;
}

/**
 * 这段字节像是用哪一把密钥的模加密出来的（rsaBlocks）：公钥在前，同是公钥的模长的在前（256 个字节对得上一把 2048 位的，
 * 就不说是两段 1024 位的）。
 * 私钥也认：私钥的模对上了，用那一对的公钥加密出来的这段页面自己就解得开，不能说「无明文」
 */
export function rsaKeyFor(bytes: Bytes, keys: RsaModulus[]): { key: RsaModulus; blocks: number } | null {
  for (const key of [...keys].sort((a, b) => Number(a.kind === 'private') - Number(b.kind === 'private') || b.bits - a.bits)) {
    const blocks = rsaBlocks(bytes, BigInt('0x' + key.n), key.bits);
    if (blocks) return { key, blocks };
  }
  return null;
}

/**
 * 2026-12-08 birdreport：记录到的几次调用都返回了整段正文：JSEncrypt.encryptLong（传给它的是明文）、里面的 RSAKey.encryptLong、
 * 再里面的 hex2b64（传给它的是十六进制的密文，只换成 Base64）。换写法的那一次传进去的不是明文，不算「加密它的那次调用」。
 * 两段文字写的是不是同一串字节：一模一样，或者十六进制、Base64（连同 URL 安全的写法）之间换了写法（8 个字节以上）
 */
export function sameBytesWritten(a: string, b: string): boolean {
  if (a === b) return true;
  const ways = (s: string): Bytes[] => [hexBytes(s), base64Canonical(s)].filter((x): x is Bytes => !!x && x.length >= 8);
  const bs = ways(b);
  return ways(a).some((x) => bs.some((y) => x.length === y.length && x.every((v, i) => v === y[i])));
}
