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

export interface DecryptExport {
  name: string;
  text: string;
  /** 怎么运行（面板照着显示） */
  usage: string;
  /** 写不成代码时的原因 */
  unsupported?: string;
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

/** 解出来的字节怎么交出去：压缩过的先解压；是文本按 UTF-8，不是文本写成十六进制 */
function finishLines(h: CipherHit, bytesExpr: string | null, textExpr: string | null, hexExpr: string): string[] {
  if (h.compressed) {
    const out: string[] = [];
    if (bytesExpr) out.push('const bytes = ' + bytesExpr + ';   // 解出来的是 ' + h.compressed + ' 压缩数据：先转成字节');
    out.push('return zlib.' + (h.compressed === 'gzip' ? 'gunzipSync' : 'inflateSync') + '(' + (bytesExpr ? 'bytes' : 'out') + ').toString(' + (h.text !== null ? "'utf8');   // 解压之后就是明文" : "'hex');   // 解压之后不是文本，输出十六进制"));
    return out;
  }
  return h.text !== null ? ['return ' + textExpr + ';   // 字节 → UTF-8 文本'] : ['return ' + hexExpr + ';   // 明文不是文本（二进制），输出十六进制'];
}

/** AES、DES、3DES、RC4：crypto-js */
function cryptoJsParts(h: CipherHit, raw: Bytes, urlSafe: boolean): Parts {
  const bs = h.algo === 'AES' ? 16 : 8;
  const words = bs / 4;
  const bin = h.input === '二进制';
  const parse = bin ? 'CryptoJS.lib.WordArray.create(data)'
    : h.input === '十六进制' ? 'CryptoJS.enc.Hex.parse(data.trim())'
    : 'CryptoJS.enc.Base64.parse(data.trim()' + (urlSafe ? ".replace(/-/g, '+').replace(/_/g, '/')" : '') + ')';
  const parseNote = bin ? '返回内容的字节 → WordArray（crypto-js 里的字节串）' : h.input === '十六进制' ? '十六进制 → 字节' : urlSafe ? 'URL 安全的 Base64：- _ 换回 + / 再解码成字节' : 'Base64 → 字节';
  const pre: string[] = [], helpers: string[] = [], fn: string[] = [];
  const done = (res: string): Parts => {
    fn.push(...finishLines(h, 'Buffer.from(' + res + ".toString(CryptoJS.enc.Hex), 'hex')", res + '.toString(CryptoJS.enc.Utf8)', res + '.toString(CryptoJS.enc.Hex)'));
    return { pre, helpers, fn };
  };

  // CryptoJS 口令模式：密钥和 IV 是从口令和密文里的盐派生的，crypto-js 自己认得这种格式
  if (h.derived) {
    const pass = h.key.source.text ?? '';
    if (!wellFormed(pass)) return { unsupported: '口令里有不成对的代理字符，crypto-js 处理不了这样的口令；口令、派生出的密钥和 IV 见上面的说明' };
    pre.push('// 口令：传给 crypto-js 的是字符串时，它用口令和密文里的盐派生出密钥和 IV（EvpKDF：MD5，1 轮）');
    pre.push('const passphrase = ' + str(pass) + ';');
    const b64 = bin ? 'CryptoJS.lib.WordArray.create(data).toString(CryptoJS.enc.Base64)'
      : h.input === '十六进制' ? 'CryptoJS.enc.Hex.parse(data.trim()).toString(CryptoJS.enc.Base64)'
      : 'data.trim()' + (urlSafe ? ".replace(/-/g, '+').replace(/_/g, '/')" : '');
    fn.push('// 密文开头是 "Salted__" 和 8 个字节的盐（写成 Base64 以 U2FsdGVkX1 开头）：crypto-js 认得这种格式');
    fn.push('const decrypted = ' + CJS_ALGO[h.algo] + '.decrypt(' + b64 + ', passphrase' + (h.mode === 'ECB' ? ', { mode: CryptoJS.mode.ECB }' : '') + ');');
    return done('decrypted');
  }

  if (h.algo === 'RC4') {
    pre.push('const key = ' + cjsBytes(h.key) + ';');
    fn.push('const ciphertext = ' + parse + ';   // ' + parseNote);
    fn.push('const decrypted = CryptoJS.RC4.decrypt({ ciphertext }, key);');
    return done('decrypted');
  }

  pre.push('const key = ' + cjsBytes(h.key) + ';');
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
function sm4Parts(h: CipherHit): Parts {
  const bin = h.input === '二进制';
  const toBytes = bin ? 'Buffer.from(data)' : h.input === '十六进制' ? "Buffer.from(data.trim(), 'hex')" : "Buffer.from(data.trim(), 'base64')";
  const bytesNote = bin ? '返回内容的字节' : h.input === '十六进制' ? '十六进制 → 字节' : 'Base64 → 字节';
  const mode = h.mode ?? 'ECB';
  const pre: string[] = ['// sm-crypto 的密钥、IV 都写成十六进制', 'const key = ' + smHex(h.key) + ';'];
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
    } else hex = h.input === '十六进制' ? 'data.trim()' : toBytes + ".toString('hex')";
    const opts = ["mode: '" + mode.toLowerCase() + "'", ...(mode === 'CBC' ? ['iv: iv'] : [])];
    const simple = (h.padding === 'PKCS7' || h.padding === 'None') && !h.ivUnknown && !h.compressed && h.text !== null;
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
  fn.push(...finishLines(h, null, "out.toString('utf8')", "out.toString('hex')"));
  return { pre, helpers: [], fn };
}

/**
 * 一个能单独运行的解密文件。where：这段密文是哪里来的（请求地址，写在文件头的说明里）；at：密文本身和它在返回内容里的位置
 */
export function nodeDecryptCode(h: CipherHit, where: string, at: CipherAt): DecryptExport {
  const name = 'decrypt-response.js';
  const lib = h.algo === 'SM4' ? 'sm-crypto' : 'crypto-js';
  const usage = '在文件所在的目录装好 ' + lib + '（npm install ' + lib + '），再运行 node ' + name + '，输出这次的明文；解别的返回内容时，把代码里的 data 换成那一段密文';
  const bin = h.input === '二进制';
  const value = bin ? at.value : at.value.trim();
  const raw = bin ? latin1Bytes(value) : h.input === '十六进制' ? hexBytes(value) : base64Bytes(value);
  if (!raw || raw.length !== h.inputBytes) return { name, text: '', usage, unsupported: '这段密文与解出来的那一段对不上（' + h.input + '，应当解码出 ' + h.inputBytes + ' 字节），没有导出' };
  const parts = h.algo === 'SM4' ? sm4Parts(h) : cryptoJsParts(h, raw, h.input === 'Base64' && /[-_]/.test(value));
  if ('unsupported' in parts) return { name, text: '', usage, unsupported: parts.unsupported };

  const kind = bin ? '二进制' : h.input;
  const L: string[] = [];
  L.push('// OB-Recover 导出：返回内容解密（' + cipherName(h) + '）');
  L.push('// 来源：' + oneLine(where));
  for (const d of describeHit(h)) L.push('// ' + oneLine(d));
  L.push('// 用法：npm install ' + lib + '，再运行 node ' + name + '，输出这次的明文');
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
  return { name, text: L.join('\n') + '\n', usage };
}
