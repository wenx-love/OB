/**
 * 2026-12-05 用户（swguancha 的返回内容）：「响应解密这里还得改进……我要的是所有网站都要能解出来」。
 * 2026-12-06 用户：「导出解密代码这里不要用crypto，用crypto-js，然后我的想法是不要通过密文保存在另一个文件这样，
 * 就假设密文在代码里，就用data表示什么的，你自己想然后注释一下」。
 *
 * 返回内容在本地按标准算法解出来之后（cipher-search.ts），算法、密钥、IV、填充都是确定的：把它写成一个能单独运行的
 * Node.js 文件，不依赖页面里的代码。用 crypto-js，写法与用户自己的复现代码一样（CryptoJS.enc.Utf8.parse 写密钥，
 * { ciphertext } 传密文，mode、padding 写明）；crypto-js 没有 SM4，SM4 用 sm-crypto（用户的国密案例也用它）。
 * 密文就写在代码里的 data：放的是这次抓到的那一段，node 直接运行就输出明文；注释写明在自己的代码里 data 从哪来。
 *
 * Skill：references/response-decode-playbook.md（在本地重建每一层，用抓到的那一份返回内容核对）。
 */
import { hexOf, hexBytes, base64Bytes, base64Of, utf8Bytes, type Bytes } from './algo-kit.js';
import { latin1Bytes } from './binary-payload.js';
import { type CipherHit, type KeyMaterial, cipherName, describeHit } from './cipher-search.js';
import { parseRsaKey, privatePartsOf, rsaPrivatePem, rsaPublicPem } from './rsa-key.js';
import type { RsaOpened } from './local-analysis.js';

export interface DecryptExport {
  name: string;
  text: string;
  /** 写不成代码时的原因 */
  unsupported?: string;
}

/** 导出整份响应体时，密钥链里的一层（按顺序：响应字段 → 第 1 层 → … → 最终密钥 → 解密 data） */
export interface ExportRsaLayer {
  kind: 'rsa';
  /** 这一层解密的响应字段路径（JSON 字段，如 secretKey；不认字段名） */
  path: string;
  /** 沿用 rsa-decrypt-calls 的核对结果（填充、位数、模幂还原出的密钥都在里面） */
  rsa: RsaOpened;
  /** 记录到的 PEM / 私钥文本（和 keyLayerLines 传给 rsa-decrypt-calls 的 texts 同一份） */
  texts?: string[];
}

/** 对称算法包着下一层密钥（AES/DES/3DES/SM4 解出下一层 key）：沿用本地核对出的 CipherHit */
export interface ExportCipherLayer {
  kind: 'cipher';
  /** 这一层解密的响应字段路径 */
  path: string;
  hit: CipherHit;
  /** true：这一层的密钥用上一层导出结果；默认用 hit.key（脚本/页面里认出的密钥） */
  keyFromPrev?: boolean;
  /** 这一层响应字段的原始值（用来判断是否 URL 安全 Base64，可不给） */
  value?: string;
}

export type ExportKeyLayer = ExportRsaLayer | ExportCipherLayer;

export interface DecryptExportContext {
  /** 完整响应体（对象或字符串）；给了就生成 decryptResponse(resp)，解整个响应体 */
  response?: unknown;
  /** data 在响应里的路径；默认用 at.path */
  dataPath?: string;
  /** 密钥链，按顺序；空或未给全时退回直接写最终密钥并写注释 */
  keyLayers?: ExportKeyLayer[];
  /** 密钥来源分析里没能导出的说明（写进文件头注释） */
  keyNote?: string;
  /** 密钥来源的简短说明（记录到的哪次调用） */
  keySource?: string;
}

/**
 * 密文在哪。value：密文本身（二进制的每个字符一个字节）；path：它在返回内容里的位置，'(正文)' 或 JSON 里的路径；
 * quoted：整段返回内容是带引号的 JSON 字符串
 */
export interface CipherAt {
  value: string;
  path: string;
  quoted?: boolean;
}

const WHOLE = '(正文)';
const I = '    ';
/** 字符串字面量：没有要转义的字符就用单引号（与用户的复现代码一样），否则按 JSON 写 */
const str = (s: string): string => (/^[^'\\\u0000-\u001f]*$/.test(s) ? "'" + s + "'" : JSON.stringify(s));
const sameBytes = (a: Bytes, b: Bytes | null): boolean => !!b && a.length === b.length && a.every((x, i) => x === b[i]);
/** 没有不成对的代理字符（crypto-js 的 Utf8.parse 遇到会抛错） */
const wellFormed = (s: string): boolean => !/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/.test(s);
const oneLine = (s: string): string => s.replace(/[\r\n]+/g, ' ');

/** 密钥、IV 在代码里原来的写法（文本、十六进制、Base64）；写不回原样的（算出来的字节）返回 null */
function written(m: KeyMaterial): { as: 'Utf8' | 'Hex' | 'Base64'; text: string } | null {
  const t = m.source.text;
  if (typeof t !== 'string') return null;
  if (m.how === 'UTF-8 文本' && wellFormed(t) && sameBytes(m.bytes, utf8Bytes(t))) return { as: 'Utf8', text: t };
  if (m.how === '十六进制' && /^[0-9a-fA-F]+$/.test(t) && sameBytes(m.bytes, hexBytes(t))) return { as: 'Hex', text: t };
  if (m.how === 'Base64' && /^[A-Za-z0-9+/]+={0,2}$/.test(t) && sameBytes(m.bytes, base64Bytes(t))) return { as: 'Base64', text: t };
  return null;
}
/** crypto-js 里的写法（WordArray） */
function cjsBytes(m: KeyMaterial): string {
  const w = written(m);
  return w ? 'CryptoJS.enc.' + w.as + '.parse(' + str(w.text) + ')' : 'CryptoJS.enc.Hex.parse(' + str(hexOf(m.bytes)) + ')';
}
/** sm-crypto 里的写法（十六进制字符串） */
function smHex(m: KeyMaterial): string {
  const w = written(m);
  if (!w) return str(hexOf(m.bytes));
  return w.as === 'Hex' ? str(w.text) : 'Buffer.from(' + str(w.text) + (w.as === 'Base64' ? ", 'base64'" : '') + ").toString('hex')";
}

/** JSON 里的路径写成取值的代码：data.list[0] → .data.list[0]（只用在注释里） */
function accessor(path: string): string {
  let out = '';
  for (const m of path.matchAll(/\[(\d+)\]|([^.[\]]+)/g)) out += m[1] !== undefined ? '[' + m[1] + ']' : /^[A-Za-z_$][\w$]*$/.test(m[2]) ? '.' + m[2] : '[' + str(m[2]) + ']';
  return out;
}

const PAD: Record<NonNullable<CipherHit['padding']>, string> = { PKCS7: 'Pkcs7', 'ANSI X.923': 'AnsiX923', 'ISO 10126': 'Iso10126', Zero: 'ZeroPadding', None: 'NoPadding' };
const CJS_ALGO: Record<string, string> = { AES: 'CryptoJS.AES', DES: 'CryptoJS.DES', '3DES': 'CryptoJS.TripleDES' };

/** IV 不是 12 字节时 GCM 计数器的起点（J0 = GHASH(IV)，再加 1） */
const GCM_COUNTER = [
  '// IV 不是 12 字节时，GCM 规定计数器的起点 J0 = GHASH(IV)：IV 按 16 字节一组（最后一组补 0）异或进来再乘 H，',
  '// 最后一组是 IV 的比特数。乘法在 GF(2^128) 上，H 是用密钥加密 16 个 0 字节的结果',
  'function gcmCounter(iv) {',
  I + 'const zero = CryptoJS.lib.WordArray.create([0, 0, 0, 0], 16);',
  I + 'const H = CryptoJS.AES.encrypt(zero, key, { mode: CryptoJS.mode.ECB, padding: CryptoJS.pad.NoPadding }).ciphertext.words;',
  I + 'const mulH = (x) => {',
  I + I + 'const z = [0, 0, 0, 0], v = H.slice(0, 4);',
  I + I + 'for (let i = 0; i < 128; i++) {',
  I + I + I + 'if ((x[i >>> 5] >>> (31 - (i & 31))) & 1) for (let k = 0; k < 4; k++) z[k] ^= v[k];',
  I + I + I + 'const lsb = v[3] & 1;',
  I + I + I + 'for (let k = 3; k > 0; k--) v[k] = (v[k] >>> 1) | (v[k - 1] << 31);',
  I + I + I + 'v[0] >>>= 1;',
  I + I + I + 'if (lsb) v[0] ^= 0xe1000000;',
  I + I + '}',
  I + I + 'return z;',
  I + '};',
  I + 'const w = iv.clone();',
  I + 'w.clamp();',
  I + 'let y = [0, 0, 0, 0];',
  I + 'for (let o = 0; o < w.sigBytes; o += 16) {',
  I + I + 'for (let k = 0; k < 4; k++) y[k] ^= w.words[o / 4 + k] | 0;',
  I + I + 'y = mulH(y);',
  I + '}',
  I + 'y[3] ^= w.sigBytes * 8;',
  I + 'y = mulH(y);',
  I + 'y[3] = (y[3] + 1) | 0;   // J0 + 1：密文从这个计数器开始',
  I + 'return CryptoJS.lib.WordArray.create(y, 16);',
  '}',
];

type Parts = { pre: string[]; helpers: string[]; fn: string[] } | { unsupported: string };

interface PartOptions {
  /** 密文表达式，默认 data（导出整份响应体时用 resp.xxx） */
  dataExpr?: string;
  /** 动态密钥表达式（CryptoJS 的 WordArray / SM4 的十六进制字符串）；给了就不写死密钥 */
  keyExpr?: string;
  /** 口令模式（h.derived）下的口令表达式 */
  passphraseExpr?: string;
  /** 中间层只要明文字节 Buffer，不要按文本/十六进制输出 */
  returnBytes?: boolean;
}

/** 解出来的字节怎么交出去：压缩过的先解压；是文本按 UTF-8，不是文本写成十六进制 */
function finishLines(h: CipherHit, bytesExpr: string | null, textExpr: string | null, hexExpr: string, returnBytes = false): string[] {
  if (h.compressed) {
    const out: string[] = [];
    if (bytesExpr) out.push('const bytes = ' + bytesExpr + ';   // 解出来的是 ' + h.compressed + ' 压缩数据：先转成字节');
    const raw = (bytesExpr ? 'bytes' : 'out');
    out.push('return zlib.' + (h.compressed === 'gzip' ? 'gunzipSync' : 'inflateSync') + '(' + raw + ')' + (returnBytes ? ';   // 解压后的明文字节（Buffer）' : '.toString(' + (h.text !== null ? "'utf8');   // 解压之后就是明文" : "'hex');   // 解压之后不是文本，输出十六进制")));
    return out;
  }
  if (returnBytes) return ['return ' + (bytesExpr ?? 'out') + ';   // 明文字节（Buffer）'];
  return h.text !== null ? ['return ' + textExpr + ';   // 字节 → UTF-8 文本'] : ['return ' + hexExpr + ';   // 明文不是文本（二进制），输出十六进制'];
}

/** AES、DES、3DES、RC4：crypto-js */
function cryptoJsParts(h: CipherHit, raw: Bytes, urlSafe: boolean, o: PartOptions = {}): Parts {
  if (h.sbox) return { unsupported: 'AES 的 S 盒改过，crypto-js 解不开，没有导出' };
  const bs = h.algo === 'AES' ? 16 : 8;
  const words = bs / 4;
  const bin = h.input === '二进制';
  const d = o.dataExpr ?? 'data';
  const parse = bin ? 'CryptoJS.lib.WordArray.create(' + d + ')'
    : h.input === '十六进制' ? 'CryptoJS.enc.Hex.parse(' + d + '.trim())'
    : 'CryptoJS.enc.Base64.parse(' + d + '.trim()' + (urlSafe ? ".replace(/-/g, '+').replace(/_/g, '/')" : '') + ')';
  const parseNote = bin ? '返回内容的字节 → WordArray（crypto-js 里的字节串）' : h.input === '十六进制' ? '十六进制 → 字节' : urlSafe ? 'URL 安全的 Base64：- _ 换回 + / 再解码成字节' : 'Base64 → 字节';
  const pre: string[] = [], helpers: string[] = [], fn: string[] = [];
  const done = (res: string): Parts => {
    fn.push(...finishLines(h, 'Buffer.from(' + res + ".toString(CryptoJS.enc.Hex), 'hex')", res + '.toString(CryptoJS.enc.Utf8)', res + '.toString(CryptoJS.enc.Hex)', o.returnBytes === true));
    return { pre, helpers, fn };
  };

  // CryptoJS 口令模式：密钥和 IV 是从口令和密文里的盐派生的，crypto-js 自己认得这种格式
  if (h.derived) {
    const pass = h.key.source.text ?? '';
    if (!wellFormed(pass)) return { unsupported: '口令里有不成对的代理字符，crypto-js 处理不了这样的口令；口令、派生出的密钥和 IV 见上面的说明' };
    pre.push('// 口令：传给 crypto-js 的是字符串时，它用口令和密文里的盐派生出密钥和 IV（EvpKDF：MD5，1 轮）');
    pre.push('const passphrase = ' + (o.passphraseExpr ?? str(pass)) + ';');
    const b64 = bin ? 'CryptoJS.lib.WordArray.create(' + d + ').toString(CryptoJS.enc.Base64)'
      : h.input === '十六进制' ? 'CryptoJS.enc.Hex.parse(' + d + '.trim()).toString(CryptoJS.enc.Base64)'
      : d + '.trim()' + (urlSafe ? ".replace(/-/g, '+').replace(/_/g, '/')" : '');
    fn.push('// 密文开头是 "Salted__" 和 8 个字节的盐（写成 Base64 以 U2FsdGVkX1 开头）：crypto-js 认得这种格式');
    fn.push('const decrypted = ' + CJS_ALGO[h.algo] + '.decrypt(' + b64 + ', passphrase' + (h.mode === 'ECB' ? ', { mode: CryptoJS.mode.ECB }' : '') + ');');
    return done('decrypted');
  }

  if (h.algo === 'RC4') {
    pre.push('const key = ' + (o.keyExpr ?? cjsBytes(h.key)) + ';');
    fn.push('const ciphertext = ' + parse + ';   // ' + parseNote);
    fn.push('const decrypted = CryptoJS.RC4.decrypt({ ciphertext }, key);');
    return done('decrypted');
  }

  pre.push('const key = ' + (o.keyExpr ?? cjsBytes(h.key)) + ';');
  if (h.algo === '3DES' && h.key.bytes.length === 16) pre.push('key.concat(CryptoJS.lib.WordArray.create(key.words.slice(0, 2), 8));   // 16 字节是两把密钥 K1 K2，第三把与第一把相同：接上前 8 个字节凑成 24 字节（旧版 crypto-js 不会自己补）');

  if (h.mode === 'GCM') {
    // 只有 AES；IV 另给（12 或 16 字节），或带在密文开头
    const n = h.iv ? h.iv.bytes.length : h.inputBytes - h.plain.length - 16;
    const off = h.iv ? 0 : n;
    if (off % 4 !== 0) return { unsupported: '带在密文开头的 IV 是 ' + off + ' 字节（不是 4 的整数倍），导出的代码没有写这种切分；算法、密钥、IV 见上面的说明' };
    if (h.iv) pre.push('const iv = ' + cjsBytes(h.iv) + ';');
    helpers.push('// crypto-js 没有 GCM 模式。GCM 的解密就是 CTR：计数器从 J0 + 1 开始（IV 是 12 字节时 J0 是 IV 后接 00000001），',
      '// 每个分组只在最后 32 位上加 1，crypto-js 的 CTR 就是这样加的。认证标签只用来校验密文没被改过（导出前已经用这把密钥核对过），解密用不到');
    if (n !== 12) helpers.push(...GCM_COUNTER);
    fn.push('const raw = ' + parse + ';   // ' + parseNote);
    if (off) fn.push('const iv = CryptoJS.lib.WordArray.create(raw.words.slice(0, ' + off / 4 + '), ' + off + ');   // 开头 ' + off + ' 个字节是 IV');
    fn.push('const ciphertext = CryptoJS.lib.WordArray.create(raw.words' + (off ? '.slice(' + off / 4 + ')' : '') + ', raw.sigBytes - ' + (off + 16) + ');   // ' + (off ? '中间' : '前面') + '是密文，最后 16 个字节是认证标签');
    fn.push(n === 12 ? "const counter = iv.clone().concat(CryptoJS.enc.Hex.parse('00000002'));   // IV 后接 00000002（00000001 那一组用在认证标签上）" : 'const counter = gcmCounter(iv);');
    fn.push('const decrypted = CryptoJS.AES.decrypt({ ciphertext }, key, {', I + 'iv: counter,', I + 'mode: CryptoJS.mode.CTR,', I + 'padding: CryptoJS.pad.NoPadding,', '});');
    return done('decrypted');
  }

  const mode = h.mode ?? 'ECB';
  let hasIv = false;
  if (mode !== 'ECB') {
    hasIv = true;
    if (h.iv) pre.push('const iv = ' + cjsBytes(h.iv) + ';');
    else if (h.ivRule === 'zero') pre.push("const iv = CryptoJS.enc.Hex.parse('" + '00'.repeat(bs) + "');   // IV：" + bs + ' 个 0 字节');
    else if (h.ivRule === 'key') pre.push(h.key.bytes.length === bs ? 'const iv = key;   // IV 与密钥相同' : 'const iv = CryptoJS.lib.WordArray.create(key.words.slice(0, ' + words + '), ' + bs + ');   // IV 是密钥的前 ' + bs + ' 个字节');
    else if (h.ivRule !== 'prefix') pre.push("const iv = CryptoJS.enc.Hex.parse('" + '00'.repeat(bs) + "');   // IV 没找到：CBC 从第二个分组起与 IV 无关，这里用全 0 的 IV 解，解完去掉开头的 " + bs + ' 个字节');
  }
  // crypto-js 的 CTR 只在计数器的最后 32 位上加 1、不往前进位；本地解的时候整个分组进位。中途会进位的写不成 crypto-js 的 CTR
  if (mode === 'CTR') {
    const iv = h.iv ? h.iv.bytes : h.ivRule === 'zero' ? new Uint8Array(bs) : h.ivRule === 'key' ? h.key.bytes.subarray(0, bs) : h.ivRule === 'prefix' ? raw.subarray(0, bs) : null;
    const n = raw.length - (h.ivRule === 'prefix' ? bs : 0);
    if (iv && ((iv[bs - 4] << 24) | (iv[bs - 3] << 16) | (iv[bs - 2] << 8) | iv[bs - 1]) >>> 0 > 0xffffffff - (Math.ceil(n / bs) - 1)) {
      return { unsupported: 'crypto-js 的 CTR 只在计数器的最后 32 位上加 1、不往前进位，这段密文解到中途最后 32 位会进位：用 crypto-js 解出来后半段不对。算法、密钥、IV 见上面的说明' };
    }
  }
  if (h.ivRule === 'prefix') {
    fn.push('const raw = ' + parse + ';   // ' + parseNote);
    fn.push('const iv = CryptoJS.lib.WordArray.create(raw.words.slice(0, ' + words + '), ' + bs + ');   // 开头 ' + bs + ' 个字节是 IV');
    fn.push('const ciphertext = CryptoJS.lib.WordArray.create(raw.words.slice(' + words + '), raw.sigBytes - ' + bs + ');   // 后面是密文');
  } else fn.push('const ciphertext = ' + parse + ';   // ' + parseNote);
  fn.push('const decrypted = ' + CJS_ALGO[h.algo] + '.decrypt({ ciphertext }, key, {');
  if (hasIv) fn.push(I + 'iv: iv,');
  fn.push(I + 'mode: CryptoJS.mode.' + mode + ',', I + 'padding: CryptoJS.pad.' + PAD[h.padding ?? 'None'] + ',', '});');
  if (h.ivUnknown) {
    fn.push('const plain = CryptoJS.lib.WordArray.create(decrypted.words.slice(' + words + '), decrypted.sigBytes - ' + bs + ');   // 去掉开头的 ' + bs + ' 个字节（要用真正的 IV 才解得对）');
    return done('plain');
  }
  return done('decrypted');
}

/** SM4：sm-crypto（只有 ECB、CBC；CTR、CFB、OFB 按分组自己做） */
function sm4Parts(h: CipherHit, o: PartOptions = {}): Parts {
  const bin = h.input === '二进制';
  const d = o.dataExpr ?? 'data';
  const toBytes = bin ? 'Buffer.from(' + d + ')' : h.input === '十六进制' ? "Buffer.from(" + d + ".trim(), 'hex')" : "Buffer.from(" + d + ".trim(), 'base64')";
  const bytesNote = bin ? '返回内容的字节' : h.input === '十六进制' ? '十六进制 → 字节' : 'Base64 → 字节';
  const mode = h.mode ?? 'ECB';
  const pre: string[] = ['// sm-crypto 的密钥、IV 都写成十六进制', 'const key = ' + (o.keyExpr ?? smHex(h.key)) + ';'];
  const fn: string[] = [];
  if (mode !== 'ECB') {
    if (h.iv) pre.push('const iv = ' + smHex(h.iv) + ';');
    else if (h.ivRule === 'zero') pre.push("const iv = '" + '00'.repeat(16) + "';   // IV：16 个 0 字节");
    else if (h.ivRule === 'key') pre.push('const iv = key;   // IV 与密钥相同');
    else if (h.ivRule !== 'prefix') pre.push("const iv = '" + '00'.repeat(16) + "';   // IV 没找到：CBC 从第二个分组起与 IV 无关，这里用全 0 的 IV 解，解完去掉开头的 16 个字节");
  }
  // 去填充：PKCS7 在 ECB、CBC 下由 sm-crypto 去
  const strip = (pad: CipherHit['padding'], bySm: boolean): string[] => (pad === 'PKCS7' && bySm) || pad === 'None' || !pad ? []
    : pad === 'Zero' ? ['let end = out.length;', 'while (end > 0 && out[end - 1] === 0) end--;   // 去掉末尾补的 0', 'out = out.subarray(0, end);']
    : ['out = out.subarray(0, out.length - out[out.length - 1]);   // 去掉填充：最后一个字节是填充的长度'];

  if (mode === 'ECB' || mode === 'CBC') {
    let hex: string;
    if (h.ivRule === 'prefix') {
      fn.push('const bytes = ' + toBytes + ';   // ' + bytesNote);
      fn.push("const iv = bytes.subarray(0, 16).toString('hex');   // 开头 16 个字节是 IV");
      hex = "bytes.subarray(16).toString('hex')";
    } else hex = h.input === '十六进制' ? d + '.trim()' : toBytes + ".toString('hex')";
    const opts = ["mode: '" + mode.toLowerCase() + "'", ...(mode === 'CBC' ? ['iv: iv'] : [])];
    const simple = (h.padding === 'PKCS7' || h.padding === 'None') && !h.ivUnknown && !h.compressed && h.text !== null && !o.returnBytes;
    if (h.padding !== 'PKCS7') opts.push("padding: 'none'");
    if (simple) {
      fn.push('// sm-crypto 解密：输入写成十六进制，' + (h.padding === 'PKCS7' ? '默认去掉 PKCS#7 填充，' : '') + '默认输出 UTF-8 文本');
      fn.push('return sm4.decrypt(' + hex + ', key, { ' + opts.join(', ') + ' });');
      return { pre, helpers: [], fn };
    }
    opts.push("output: 'array'");
    fn.push('// sm-crypto 解密：输入写成十六进制；输出字节数组，后面自己处理');
    fn.push('let out = Buffer.from(sm4.decrypt(' + hex + ', key, { ' + opts.join(', ') + ' }));');
    fn.push(...strip(h.padding, true));
    if (h.ivUnknown) fn.push('out = out.subarray(16);   // 去掉开头的 16 个字节（要用真正的 IV 才解得对）');
  } else {
    if (h.ivRule === 'prefix') {
      fn.push('const all = ' + toBytes + ';   // ' + bytesNote);
      fn.push("const iv = all.subarray(0, 16).toString('hex');   // 开头 16 个字节是 IV");
      fn.push('const bytes = all.subarray(16);   // 后面是密文');
    } else fn.push('const bytes = ' + toBytes + ';   // ' + bytesNote);
    fn.push('// sm-crypto 只有 ECB、CBC：' + mode + ' 在这里按分组自己做——' + (mode === 'CTR' ? '用密钥加密计数器得到密钥流' : mode === 'CFB' ? '用密钥加密上一个分组的密文（第一个分组用 IV）得到密钥流' : '用密钥反复加密 IV 得到密钥流') + '，与密文逐字节异或');
    fn.push('let out = Buffer.alloc(bytes.length);');
    fn.push("let feed = Buffer.from(iv, 'hex');");
    fn.push('for (let o = 0; o < bytes.length; o += 16) {');
    fn.push(I + "const stream = sm4.encrypt(Array.from(feed), key, { padding: 'none', output: 'array' });   // 加密一个分组");
    fn.push(I + 'for (let i = 0; i < 16 && o + i < bytes.length; i++) out[o + i] = bytes[o + i] ^ stream[i];');
    if (mode === 'CTR') fn.push(I + 'for (let i = 15; i >= 0; i--) { feed[i] = (feed[i] + 1) & 255; if (feed[i] !== 0) break; }   // 计数器加 1（整个分组进位）');
    else if (mode === 'CFB') fn.push(I + 'feed = bytes.subarray(o, o + 16);   // 下一个分组用这个分组的密文');
    else fn.push(I + 'feed = Buffer.from(stream);   // 下一个分组接着加密这次的结果');
    fn.push('}');
    fn.push(...strip(h.padding, false));
  }
  fn.push(...finishLines(h, null, "out.toString('utf8')", "out.toString('hex')", o.returnBytes === true));
  return { pre, helpers: [], fn };
}

function responseFieldExpr(path: string): string {
  return path === WHOLE ? 'resp' : 'resp' + accessor(path);
}
function responseDataExpr(h: CipherHit, path: string): string {
  const f = responseFieldExpr(path);
  return h.input === '二进制' ? 'Buffer.from(String(' + f + "), 'base64')" : f;
}
function padLabel(p: RsaOpened['padding']): string {
  return p.kind === 'pkcs1-enc' ? 'PKCS#1 v1.5 填充' : p.kind === 'oaep' ? 'OAEP（' + p.hash + '）' : p.kind === 'pkcs1-sig' ? 'PKCS#1 v1.5 签名填充' : p.kind === 'none' ? '无填充' : '未确认填充';
}
function normalizePemText(s: string): string {
  // 页面里的 PEM 常写在缩进的模板字符串/拼接字符串里：每一行两头的空白不是密钥的一部分，去掉后 OpenSSL 才认
  return s.replace(/\r\n/g, '\n').replace(/\\r/g, '').replace(/\\n/g, '\n').replace(/\r/g, '')
    .split('\n').map((x) => x.trim()).filter((x) => x.length > 0).join('\n').trim();
}
function parsedKeyMatches(p: NonNullable<ReturnType<typeof parseRsaKey>>, key: NonNullable<RsaOpened['key']>): boolean {
  if (p.kind !== key.kind) return false;
  try { return p.n === BigInt('0x' + key.n); } catch { return false; }
}
function pemOfParsed(p: NonNullable<ReturnType<typeof parseRsaKey>>): string | null {
  if (p.kind === 'public') return rsaPublicPem(p.n, p.e);
  if (p.d === undefined) return null;
  const parts = privatePartsOf([{ m: p.n, e: p.d }]);
  return parts ? rsaPrivatePem(parts) : null;
}
interface ResolvedRsa {
  op: 'privateDecrypt' | 'publicDecrypt';
  keyName: 'privateKey' | 'publicKey';
  pem: string;
  pemSource: string;
  paddingExpr: string;
  oaepHash?: string;
}
function resolveRsaLayer(layer: ExportRsaLayer, idx: number): { ok: true; r: ResolvedRsa } | { ok: false; reason: string } {
  const rsa = layer.rsa, key = rsa.key, pre = '第 ' + (idx + 1) + ' 层（响应字段 ' + layer.path + '）';
  if (!key || (key.kind !== 'private' && key.kind !== 'public')) return { ok: false, reason: '密钥来源/私钥未取到：' + pre + '没有核对出 RSA 密钥' };
  let paddingExpr: string, oaepHash: string | undefined;
  if (rsa.padding.kind === 'pkcs1-enc' || rsa.padding.kind === 'pkcs1-sig') paddingExpr = 'crypto.constants.RSA_PKCS1_PADDING';
  else if (rsa.padding.kind === 'oaep') {
    paddingExpr = 'crypto.constants.RSA_PKCS1_OAEP_PADDING';
    oaepHash = rsa.padding.hash === 'SHA-256' ? 'sha256' : rsa.padding.hash === 'SHA-1' ? 'sha1' : '';
    if (!oaepHash) return { ok: false, reason: pre + '的 OAEP 摘要没有确认，未导出这一层' };
  } else if (rsa.padding.kind === 'none') paddingExpr = 'crypto.constants.RSA_NO_PADDING';
  else return { ok: false, reason: pre + '的 RSA 填充没有确认，未导出这一层' };
  if (rsa.input !== 'Base64' && rsa.input !== '十六进制') return { ok: false, reason: pre + '的密文写法没有确认，未导出这一层' };
  const texts = layer.texts ?? [], what = key.kind === 'private' ? '私钥' : '公钥';
  let pem: string | null = null, pemSource = '';
  const takeText = (rawText: string, from: string): void => {
    const t = normalizePemText(rawText);
    if (!t || t.length > 60_000) return;
    const p = parseRsaKey(t);
    if (!p || !parsedKeyMatches(p, key)) return;
    if (/-----BEGIN /.test(t)) { pem = t; pemSource = from; return; }
    const generated = pemOfParsed(p);
    if (generated) { pem = generated; pemSource = from; }
  };
  // 优先级：记录到的 PEM 文本 → 记录到的模幂（p,dp,q,dq 或 n,d）经 privatePartsOf / rsaPrivatePem 还原的 PEM → 页面里的私钥字面量
  if (key.text && texts[key.text.index] !== undefined) takeText(texts[key.text.index], what + '从页面记录到的 PEM 写入');
  if (!pem && key.pem) {
    const p = parseRsaKey(key.pem);
    if (p && parsedKeyMatches(p, key)) { pem = key.pem; pemSource = what + (key.kind === 'private' ? '由页面记录到的模幂运算（p/dp、q/dq 或 n/d）经 privatePartsOf / rsaPrivatePem 还原成 PEM 写入' : '由页面记录到的模幂运算还原成 PEM 写入'); }
  }
  if (!pem) for (const t of texts) { takeText(t, what + '从页面里的私钥字面量写入'); if (pem) break; }
  if (!pem) return { ok: false, reason: '密钥来源/私钥未取到：' + pre + '的 RSA ' + what + '未取到（记录里没有 PEM/私钥文本，也没能从模幂运算还原成 PEM）' };
  return {
    ok: true,
    r: { op: key.kind === 'public' ? 'publicDecrypt' : 'privateDecrypt', keyName: key.kind === 'public' ? 'publicKey' : 'privateKey', pem, pemSource, paddingExpr, ...(oaepHash ? { oaepHash } : {}) },
  };
}
function rsaMatchesKey(rsa: RsaOpened, km: KeyMaterial): boolean {
  if (rsa.hex.toLowerCase() === hexOf(km.bytes).toLowerCase()) return true;
  if (rsa.text !== null) {
    if (km.source.text !== undefined && rsa.text === km.source.text) return true;
    if (sameBytes(utf8Bytes(rsa.text), km.bytes)) return true;
  }
  return false;
}
function cipherMatchesKey(hit: CipherHit, km: KeyMaterial): boolean {
  const plain = hit.inflated ?? hit.plain;
  if (sameBytes(plain, km.bytes)) return true;
  if (hit.text !== null) {
    if (km.source.text !== undefined && hit.text === km.source.text) return true;
    if (sameBytes(utf8Bytes(hit.text), km.bytes)) return true;
  }
  return false;
}
interface PreparedLayer { layer: ExportKeyLayer; rsa?: ResolvedRsa; }
function prepareKeyLayers(layers: ExportKeyLayer[], finalKey: CipherHit): { ok: true; steps: PreparedLayer[] } | { ok: false; reason: string } {
  const steps: PreparedLayer[] = [];
  for (let i = 0; i < layers.length; i++) {
    const layer = layers[i], pre = '第 ' + (i + 1) + ' 层（响应字段 ' + (layer.path || '?') + '）';
    if (!layer.path || layer.path === WHOLE) return { ok: false, reason: pre + '没有对应的响应字段路径，未导出这一层' };
    if (i + 1 < layers.length) {
      const next = layers[i + 1];
      if (next.kind !== 'cipher' || !next.keyFromPrev) return { ok: false, reason: '第 ' + (i + 2) + ' 层没有用到第 ' + (i + 1) + ' 层解出的密钥，密钥链不完整，未导出这些层' };
    }
    if (layer.kind === 'rsa') {
      const rr = resolveRsaLayer(layer, i);
      if (!rr.ok) return rr;
      const target = i + 1 < layers.length ? (layers[i + 1] as ExportCipherLayer).hit.key : finalKey.key;
      if (!rsaMatchesKey(layer.rsa, target)) return { ok: false, reason: pre + '解出的值与' + (i + 1 < layers.length ? '下一层密钥' : '最终密钥') + '对不上，未导出这一层' };
      steps.push({ layer, rsa: rr.r });
    } else {
      if (i === 0 && layer.keyFromPrev) return { ok: false, reason: '第 1 层没有上一层密钥可用，未导出这一层' };
      const target = i + 1 < layers.length ? (layers[i + 1] as ExportCipherLayer).hit.key : finalKey.key;
      if (!cipherMatchesKey(layer.hit, target)) return { ok: false, reason: pre + '解出的内容与' + (i + 1 < layers.length ? '下一层密钥' : '最终密钥') + '对不上，未导出这一层' };
      steps.push({ layer });
    }
  }
  return { ok: true, steps };
}
/** 上一层解出的 Buffer 转换成这一层需要的密钥写法 */
function keyExprFromPrev(hit: CipherHit, prevVar: string): string | undefined {
  if (hit.derived) return undefined;
  if (hit.algo === 'SM4') {
    if (hit.key.how === 'UTF-8 文本') return "Buffer.from(" + prevVar + ".toString('utf8'), 'utf8').toString('hex')";
    if (hit.key.how === '十六进制') return prevVar + ".toString('utf8')";
    if (hit.key.how === 'Base64') return "Buffer.from(" + prevVar + ".toString('utf8'), 'base64').toString('hex')";
    return prevVar + ".toString('hex')";
  }
  if (hit.key.how === 'UTF-8 文本') return "CryptoJS.enc.Utf8.parse(" + prevVar + ".toString('utf8'))";
  if (hit.key.how === '十六进制') return "CryptoJS.enc.Hex.parse(" + prevVar + ".toString('utf8'))";
  if (hit.key.how === 'Base64') return "CryptoJS.enc.Base64.parse(" + prevVar + ".toString('utf8'))";
  return "CryptoJS.enc.Hex.parse(" + prevVar + ".toString('hex'))";
}
function finalKeyExpr(hit: CipherHit, textVar: string | null, bufVar: string | null): { cjs?: string; sm?: string; passphrase?: string } {
  if (textVar) {
    if (hit.derived) return { passphrase: textVar };
    if (hit.algo === 'SM4') {
      const sm = hit.key.how === '十六进制' ? textVar : hit.key.how === 'Base64' ? "Buffer.from(" + textVar + ", 'base64').toString('hex')" : "Buffer.from(" + textVar + ", 'utf8').toString('hex')";
      return { sm };
    }
    const cls = hit.key.how === '十六进制' ? 'Hex' : hit.key.how === 'Base64' ? 'Base64' : 'Utf8';
    return { cjs: 'CryptoJS.enc.' + cls + '.parse(' + textVar + ')' };
  }
  if (!bufVar) return {};
  if (hit.algo === 'SM4') return { sm: bufVar + ".toString('hex')" };
  return { cjs: 'CryptoJS.enc.Hex.parse(' + bufVar + ".toString('hex'))" };
}
function generateCipherLayer(step: PreparedLayer, idx: number): { ok: true; fnName: string; lines: string[]; requires: ('crypto-js' | 'sm-crypto' | 'zlib')[] } | { ok: false; reason: string } {
  const layer = step.layer as ExportCipherLayer, hit = layer.hit, fnName = 'decryptKeyLayer' + (idx + 1);
  const field = responseFieldExpr(layer.path);
  const dataExpr = hit.input === '二进制' ? 'Buffer.from(String(' + field + "), 'base64')" : field;
  const keyExpr = layer.keyFromPrev ? keyExprFromPrev(hit, 'prevKey') : undefined;
  const o: PartOptions = {
    dataExpr, returnBytes: true,
    ...(keyExpr !== undefined ? { keyExpr } : {}),
    ...(hit.derived && layer.keyFromPrev ? { passphraseExpr: "prevKey.toString('utf8')" } : {}),
  };
  const dummy = new Uint8Array(Math.max(16, hit.inputBytes));
  const parts = hit.algo === 'SM4' ? sm4Parts(hit, o) : cryptoJsParts(hit, dummy, hit.input === 'Base64' && !!layer.value && /[-_]/.test(layer.value), o);
  if ('unsupported' in parts) return { ok: false, reason: '第 ' + (idx + 1) + ' 层（响应字段 ' + layer.path + '）：' + parts.unsupported };
  const requires: ('crypto-js' | 'sm-crypto' | 'zlib')[] = [hit.algo === 'SM4' ? 'sm-crypto' : 'crypto-js'];
  if (hit.compressed) requires.push('zlib');
  const body = [...parts.pre, ...parts.helpers, ...parts.fn].map((x) => I + x);
  return { ok: true, fnName, lines: ['function ' + fnName + '(resp' + (layer.keyFromPrev ? ', prevKey' : '') + ') {', ...body, '}'], requires };
}
function pemConstLine(pem: string): string {
  return '`' + pem.replace(/`/g, '\\`').replace(/\$\{/g, '\\${') + '`';
}
function nodeDecryptResponseCode(h: CipherHit, where: string, at: CipherAt, ctx: DecryptExportContext): DecryptExport {
  const name = 'decrypt-response.js';
  const bin = h.input === '二进制';
  const value = bin ? at.value : at.value.trim();
  const raw = bin ? latin1Bytes(value) : h.input === '十六进制' ? hexBytes(value) : base64Bytes(value);
  if (!raw || raw.length !== h.inputBytes) return { name, text: '', unsupported: '这段密文与解出来的那一段对不上（' + h.input + '，应当解码出 ' + h.inputBytes + ' 字节），没有导出' };
  const dataPath = ctx.dataPath ?? at.path;
  const reqs = new Set<'crypto' | 'crypto-js' | 'sm-crypto' | 'zlib'>();
  reqs.add(h.algo === 'SM4' ? 'sm-crypto' : 'crypto-js');
  if (h.compressed) reqs.add('zlib');
  const top: string[] = [];
  const chainBody: string[] = [];
  let finalTextVar: string | null = null, finalBufVar: string | null = null;
  let fallbackReason = '';
  let layersOk = false;
  let finalParts: Parts | null = null;

  if (ctx.keyLayers && ctx.keyLayers.length) {
    const prep = prepareKeyLayers(ctx.keyLayers, h);
    if (!prep.ok) fallbackReason = prep.reason;
    else {
      let failed = '';
      const pemVars = new Map<string, string>();
      let prevVar = '';
      const stepsLines: string[] = [];
      for (let i = 0; i < prep.steps.length && !failed; i++) {
        const step = prep.steps[i], isLast = i === prep.steps.length - 1;
        if (step.layer.kind === 'rsa') {
          reqs.add('crypto');
          const r = step.rsa!, rsa = step.layer.rsa;
          let pemVar = pemVars.get(r.pem);
          if (!pemVar) {
            pemVar = r.keyName;
            if ([...pemVars.values()].includes(pemVar)) pemVar = r.keyName + (pemVars.size + 1);
            pemVars.set(r.pem, pemVar);
            top.push('// 来自响应字段 ' + step.layer.path + ' 的 RSA 解密；' + r.pemSource);
            top.push('const ' + pemVar + ' = ' + pemConstLine(r.pem) + ';');
            top.push('');
          }
          const textish = h.key.how !== '字节';
          const useText = isLast && textish;
          const varName = useText ? 'aesKey' : 'layer' + (i + 1);
          const field = responseFieldExpr(step.layer.path);
          const padOpts = '{ key: ' + pemVar + ', padding: ' + r.paddingExpr + (r.oaepHash ? ', oaepHash: ' + str(r.oaepHash) : '') + ' }';
          stepsLines.push('// 第 ' + (i + 1) + ' 层：响应字段 ' + step.layer.path + ' 用 RSA ' + (r.op === 'privateDecrypt' ? '私钥解密' : '公钥解密') + '（' + padLabel(rsa.padding) + '）' + (useText ? '，解出的就是解密 ' + dataPath + ' 用的 ' + cipherName(h) + ' 密钥' : ''));
          stepsLines.push('const ' + varName + ' = crypto.' + r.op + '(');
          stepsLines.push(I + padOpts + ',');
          stepsLines.push(I + 'Buffer.from(' + field + ', ' + (rsa.input === 'Base64' ? "'base64'" : "'hex'") + ')');
          stepsLines.push(')' + (useText ? ".toString('utf8')" : '') + ';');
          if (useText) finalTextVar = 'aesKey'; else { finalBufVar = varName; prevVar = varName; }
        } else {
          const gen = generateCipherLayer(step, i);
          if (!gen.ok) { failed = gen.reason; break; }
          for (const r of gen.requires) reqs.add(r);
          top.push(...gen.lines);
          top.push('');
          const varName = 'layer' + (i + 1);
          stepsLines.push('// 第 ' + (i + 1) + ' 层：响应字段 ' + step.layer.path + ' 用 ' + cipherName(step.layer.hit) + ' 解密，解出下一层 / 最终密钥');
          stepsLines.push('const ' + varName + ' = ' + gen.fnName + '(resp' + (step.layer.keyFromPrev ? ', ' + prevVar : '') + ');');
          finalBufVar = varName;
          prevVar = varName;
        }
      }
      if (failed) fallbackReason = failed;
      else {
        if (!finalTextVar) {
          if (h.key.how !== '字节') {
            if (!finalBufVar) fallbackReason = '密钥链没有解出最终密钥，未导出这些层';
            else {
              stepsLines.push('const aesKey = ' + finalBufVar + ".toString('utf8');");
              finalTextVar = 'aesKey';
            }
          }
        }
        if (!fallbackReason) {
          const keyExprs = finalKeyExpr(h, finalTextVar, finalBufVar);
          // 先生成最终 data 解密部分，写不成（比如 CTR 进位）就整体退回写死密钥
          const field = responseDataExpr(h, dataPath);
          const po: PartOptions = { dataExpr: field, ...(keyExprs.cjs ? { keyExpr: keyExprs.cjs } : {}), ...(keyExprs.sm ? { keyExpr: keyExprs.sm } : {}), ...(keyExprs.passphrase ? { passphraseExpr: keyExprs.passphrase } : {}) };
          const parts = h.algo === 'SM4' ? sm4Parts(h, po) : cryptoJsParts(h, raw, h.input === 'Base64' && /[-_]/.test(value), po);
          if ('unsupported' in parts) fallbackReason = '解密 ' + dataPath + ' 的那一层：' + parts.unsupported;
          else {
            layersOk = true;
            chainBody.push(...stepsLines);
            finalParts = parts;
          }
        }
      }
    }
  }

  // 密钥层没能导出：退回直接写最终密钥，并在头注释说明是哪一层没导出
  let parts: Parts;
  if (layersOk && finalParts) {
    parts = finalParts;
  } else {
    // 丢掉中间层需要的东西
    reqs.clear();
    reqs.add(h.algo === 'SM4' ? 'sm-crypto' : 'crypto-js');
    if (h.compressed) reqs.add('zlib');
    top.length = 0;
    chainBody.length = 0;
    const field = responseDataExpr(h, dataPath);
    parts = h.algo === 'SM4' ? sm4Parts(h, { dataExpr: field }) : cryptoJsParts(h, raw, h.input === 'Base64' && /[-_]/.test(value), { dataExpr: field });
    if ('unsupported' in parts) return { name, text: '', unsupported: parts.unsupported };
  }

  const L: string[] = [];
  L.push('// OB-Recover 导出：解密整个返回内容（' + cipherName(h) + '）');
  L.push('// 来源：' + oneLine(where));
  for (const d of describeHit(h)) if (!d.startsWith('依据：') && !(layersOk && /^(?:密钥|口令)：/.test(d))) L.push('// ' + oneLine(d));
  if (ctx.keySource) L.push('// 密钥来源：' + oneLine(ctx.keySource));
  if (!layersOk && (fallbackReason || ctx.keyNote)) {
    const why = [ctx.keyNote, fallbackReason].filter(Boolean).join('；');
    L.push('// 密钥来源/私钥未取到或未能验证：' + oneLine(why) + '。');
    L.push('// 这一层没有导出：下面退回直接写最终 ' + cipherName(h) + ' 密钥，只对当前响应里的这把密钥有效，不假装完整。');
  } else if (layersOk) {
    const chain = (ctx.keyLayers ?? []).map((x) => '响应字段 ' + x.path + '（' + (x.kind === 'rsa' ? 'RSA' : cipherName(x.hit)) + '）').join(' → ');
    L.push('// 密钥链：' + oneLine(chain) + ' → 最终 ' + cipherName(h) + ' 密钥 → 解密 ' + dataPath);
  } else if (!ctx.keyLayers?.length && ctx.keySource) {
    L.push('// 密钥来源没有更上层的响应字段可以导出，下面直接写最终密钥。');
  }
  if (reqs.has('crypto')) L.push("const crypto = require('crypto');");
  if (reqs.has('crypto-js')) L.push("const CryptoJS = require('crypto-js');");
  if (reqs.has('sm-crypto')) L.push("const { sm4 } = require('sm-crypto');");
  if (reqs.has('zlib')) L.push("const zlib = require('zlib');   // 解压用 Node 自带的 zlib");
  if (top.length) L.push('', ...top);
  L.push('');
  L.push('/** 解密整个响应体：resp 可以是响应 JSON 对象或 JSON 字符串，返回解密后的文本/十六进制 */');
  L.push('function decryptResponse(resp) {');
  L.push(I + "if (typeof resp === 'string') resp = JSON.parse(resp);");
  if (chainBody.length) { L.push(''); L.push(...chainBody.map((x) => I + x)); }
  L.push('');
  L.push(...parts.pre.map((x) => I + x));
  if (parts.helpers.length) { L.push(''); L.push(...parts.helpers.map((x) => I + x)); }
  L.push(...parts.fn.map((x) => I + x));
  L.push('}');
  L.push('');
  L.push('// response：这里放的是这次抓到的整份响应体；换别的响应时把它换掉，或直接调用 decryptResponse(resp)');
  L.push('const response = ' + JSON.stringify(ctx.response) + ';');
  L.push('');
  L.push('console.log(decryptResponse(response));');
  L.push("if (typeof module !== 'undefined') module.exports = { decryptResponse };");
  return { name, text: L.join('\n') + '\n' };
}

/**
 * 一个能单独运行的解密文件。where：这段密文是哪里来的（请求地址，写在文件头的说明里）；at：密文本身和它在返回内容里的位置；
 * ctx：给了完整响应体/keyLayers 时导出 decryptResponse(resp)，按密钥链从响应字段解出密钥再解 data。
 */
export function nodeDecryptCode(h: CipherHit, where: string, at: CipherAt, ctx?: DecryptExportContext): DecryptExport {
  if (ctx && ctx.response !== undefined) return nodeDecryptResponseCode(h, where, at, ctx);
  const name = 'decrypt-response.js';
  const lib = h.algo === 'SM4' ? 'sm-crypto' : 'crypto-js';
  const bin = h.input === '二进制';
  const value = bin ? at.value : at.value.trim();
  const raw = bin ? latin1Bytes(value) : h.input === '十六进制' ? hexBytes(value) : base64Bytes(value);
  if (!raw || raw.length !== h.inputBytes) return { name, text: '', unsupported: '这段密文与解出来的那一段对不上（' + h.input + '，应当解码出 ' + h.inputBytes + ' 字节），没有导出' };
  const parts = h.algo === 'SM4' ? sm4Parts(h) : cryptoJsParts(h, raw, h.input === 'Base64' && /[-_]/.test(value));
  if ('unsupported' in parts) return { name, text: '', unsupported: parts.unsupported };

  const kind = bin ? '二进制' : h.input;
  const L: string[] = [];
  L.push('// OB-Recover 导出：返回内容解密（' + cipherName(h) + '）');
  L.push('// 来源：' + oneLine(where));
  // 2026-12-07 用户：导出的代码里不写依据和用法
  for (const d of describeHit(h)) if (!d.startsWith('依据：')) L.push('// ' + oneLine(d));
  L.push(lib === 'crypto-js' ? "const CryptoJS = require('crypto-js');" : "const { sm4 } = require('sm-crypto');");
  if (h.compressed) L.push("const zlib = require('zlib');   // 解压用 Node 自带的 zlib");
  L.push('', ...parts.pre, '');
  if (parts.helpers.length) L.push(...parts.helpers, '');
  L.push('/** 解密：data 是密文（' + (bin ? '字节，Buffer' : h.input === 'Base64' ? 'Base64 字符串' : '十六进制字符串') + '），返回明文 */');
  L.push('function decrypt(data) {');
  L.push(...parts.fn.map((x) => I + x));
  L.push('}');
  L.push('');
  // 密文就写在代码里：这次抓到的那一段；在自己的代码里换成请求拿到的
  const from = at.path !== WHOLE ? '(await response.json())' + accessor(at.path) : bin ? 'Buffer.from(await response.arrayBuffer())' : at.quoted ? 'await response.json()' : 'await response.text()';
  L.push('// data：密文。这里放的是这次抓到的那一段：' + (at.path === WHOLE ? '整段返回内容' : '返回内容里 ' + oneLine(at.path) + ' 的值') + '（' + kind + '）。');
  L.push('// 解别的返回内容时把它换掉，例如自己发请求拿到的：const data = ' + from + ';');
  L.push(bin ? 'const data = Buffer.from(' + str(base64Of(raw)) + ", 'base64');   // 二进制的密文，这里写成 Base64 再转回字节" : 'const data = ' + str(value) + ';');
  L.push('');
  L.push('console.log(decrypt(data));');
  return { name, text: L.join('\n') + '\n' };
}
