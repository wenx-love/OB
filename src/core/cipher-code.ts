/**
 * 认出来的标准加密、解密（cipher-call.ts）写成能直接用 node 运行的代码，写法和「复现代码」别的几种一样：函数名照页面的，
 * 参数照断点时这次的值写在代码里，最后打印结果，页面算出的写在注释里。
 *
 * 用哪个库：页面用的是浏览器自带的 crypto.subtle，写 Node 自带的 crypto（2026-12-16 用户：「例如 node:crypto 的 webcrypto.subtle 或 createDecipheriv」）；
 * 别的用 crypto-js（2026-12-06 用户：「不要用crypto，用crypto-js」），SM4 用 sm-crypto。库里没有的（crypto-js 的 GCM、node 的 DES 和 RC4）换另一个。
 */
import { hexOf } from './algo-kit.js';
import type { ArgRef, CipherCall, SecretUse, Shape } from './cipher-call.js';
import { bytesOfResult, valueCode } from './function-export.js';
import { argNames, cut, DOUBT, reproName, type ReproArg } from './repro-code.js';

export type CipherLib = 'crypto' | 'crypto-js' | 'sm-crypto';
export interface CipherCodeCall {
  /** 被调函数的写法（右栏里还原后的名字优先） */
  callee: string;
  args: ReproArg[];
  /** 页面算出的（写成函数返回的样子，JSON）；没有拿到 null */
  expected: string | null;
  /** 这个结果是页面 await 得到的（函数返回 Promise） */
  awaited?: boolean;
  /** 结果不是页面这次算出的：怎么来的（同 repro-code.ts 的 ReproCall） */
  from?: string;
  /** 没能核对出是断点时这一次调用的 */
  doubt?: boolean;
  fnAt: string;
  callAt: string;
}

const I = '    ';
/**
 * 页面的写法里有这个库不认的：Base64URL 的 - 和 _（crypto-js 不认，Buffer.from 认）、换行和空格。读以前先换掉。
 * as：这段文字按什么读；返回接在它后面的写法
 */
function readable(text: unknown, as: string, lib: CipherLib): string {
  if (typeof text !== 'string' || (as !== 'hex' && as !== 'base64') || (as === 'base64' && lib !== 'crypto-js')) return '';
  return (/\S\s+\S/.test(text) ? ".replace(/\\s+/g, '')" : /\s/.test(text) ? '.trim()' : '') + (as === 'base64' && /[-_]/.test(text) ? ".replace(/-/g, '+').replace(/_/g, '/')" : '');
}
/** 只有一个分组时，别的模式算出来也一样：照实写 */
export const alsoText = (m: CipherCall): string => (m.also?.length ? '（这次只有一个分组，' + m.also.map((x) => (x === 'CBC' && m.mode === 'ECB' ? 'CBC（IV 全 0）' : x)).join('、') + ' 算出来也一样）' : '');
const str = (s: string): string => (/^[^'\\\u0000-\u001f\u2028\u2029]*$/.test(s) ? "'" + s + "'" : JSON.stringify(s));
const prop = (path: (string | number)[]): string => path.map((k) => (typeof k === 'number' ? '[' + k + ']' : /^[A-Za-z_$][\w$]*$/.test(k) ? '.' + k : '[' + str(k) + ']')).join('');
const key = (k: string): string => (/^[A-Za-z_$][\w$]*$/.test(k) ? k : str(k));

/** 库里有没有这种算法、模式 */
function libFor(m: CipherCall, want: 'crypto' | 'crypto-js'): CipherLib {
  if (m.passphrase || m.algo === 'DES' || m.algo === 'RC4' || (m.algo === '3DES' && m.mode === 'CTR')) return 'crypto-js';
  if (m.mode === 'GCM' || m.wraps) return 'crypto';
  // 加密时按别的规则补齐：node 只会 PKCS7
  if (m.op === 'encrypt' && m.algo !== 'SM4' && padNote(m).strip) return 'crypto-js';
  if (want === 'crypto') return 'crypto';
  if (m.algo === 'SM4') return (m.mode === 'ECB' || m.mode === 'CBC') && m.padding === 'PKCS7' && !m.compressed && textOnly(m.shape) && m.input.as !== 'latin1' ? 'sm-crypto' : 'crypto';
  return 'crypto-js';
}
const textOnly = (s: Shape): boolean => (s.kind === 'object' ? s.items.every((x) => !('shape' in x) || textOnly(x.shape)) : s.kind === 'text' || s.kind === 'json');
const needs = (s: Shape, what: 'text' | 'bytes'): boolean => (s.kind === 'object' ? s.items.some((x) => 'shape' in x && needs(x.shape, what)) : (s.kind === 'text' || s.kind === 'json') === (what === 'text'));

/** 打印出来看得懂的写法：整个是字节的写十六进制；里面有字节的原样打印（JSON.stringify 会把它写成 {}） */
const inner = (s: Shape): boolean => (s.kind === 'object' ? s.items.some((x) => 'shape' in x && inner(x.shape)) : s.kind === 'bytes' && s.type !== 'Array');
function printLine(call: string, s: Shape): string {
  return 'console.log(' + (s.kind === 'bytes' ? 'Buffer.from(' + call + ").toString('hex')" : (s.kind === 'object' && !inner(s)) || (s.kind === 'json' && !s.str) ? 'JSON.stringify(' + call + ')' : call) + ');';
}
function pageText(expected: string, s: Shape): string {
  const b = s.kind === 'bytes' ? (s.type === 'Array' ? Uint8Array.from(JSON.parse(expected) as number[]) : bytesOfResult(expected)) : null;
  return cut(b ? hexOf(b) : valueCode(expected), 2000);
}

/** 页面返回的样子：text、bytes 是两个变量的名字 */
function shapeCode(s: Shape, text: string, bytes: string): string {
  switch (s.kind) {
    case 'text': return text;
    case 'bytes': return s.type === 'ArrayBuffer' ? 'new Uint8Array(' + bytes + ').buffer' : s.type === 'Array' ? 'Array.from(' + bytes + ')' : 'new ' + s.type + '(' + bytes + ')';
    case 'encoded': return bytes + ".toString('" + (s.as === 'hex' || s.as === 'HEX' ? 'hex' : 'base64') + "')" + (s.as === 'HEX' ? '.toUpperCase()' : s.as === 'base64url' ? ".replace(/\\+/g, '-').replace(/\\//g, '_')" : '') + (s.bare ? ".replace(/=+$/, '')" : '');
    case 'json': return 'JSON.parse(' + text + ')' + prop(s.path);
    case 'object': return '{ ' + s.items.map((x) => ('shape' in x ? (shapeCode(x.shape, text, bytes) === x.key ? x.key : key(x.key) + ': ' + shapeCode(x.shape, text, bytes)) : key(x.key) + ': ' + valueCode(JSON.stringify(x.value) ?? 'undefined'))).join(', ') + ' }';
  }
}

/** 密钥、IV 写成字节：e 是它的原样（参数、常量） */
function nodeBytes(u: SecretUse, e: string): string {
  const as = (how: SecretUse['how']): string => (u.fixed && how === 'bytes' ? e : 'Buffer.from(' + e + (how === 'bytes' ? ')' : ", '" + how + "')"));
  const d = u.derive;
  if (!d) return as(u.how);
  if (d.kind === 'head') return 'Buffer.from(' + e + '.slice(0, ' + d.n + "), 'utf8')";
  if (d.kind === 'counter') return 'Buffer.concat([' + as(u.how) + ', Buffer.from([' + d.tail.join(', ') + '])])';
  const h = "crypto.createHash('" + d.algo + "').update(" + e + ", 'utf8').digest(";
  return d.hex ? 'Buffer.from(' + h + "'hex')" + (d.upper ? '.toUpperCase()' : '') + (d.cut ? '.slice(' + d.cut.join(', ') + ')' : '') + ", 'utf8')" : h + ')';
}
function cjsBytes(u: SecretUse, e: string): string {
  const as = (how: SecretUse['how']): string => (how === 'bytes' ? 'CryptoJS.lib.WordArray.create(new Uint8Array(' + e + '))' : 'CryptoJS.enc.' + (how === 'utf8' ? 'Utf8' : how === 'hex' ? 'Hex' : 'Base64') + '.parse(' + e + ')');
  const d = u.derive;
  if (!d) return as(u.how);
  if (d.kind === 'head') return 'CryptoJS.enc.Utf8.parse(' + e + '.slice(0, ' + d.n + '))';
  if (d.kind === 'counter') return as(u.how) + ".concat(CryptoJS.enc.Hex.parse('" + hexOf(Uint8Array.from(d.tail)) + "'))";
  const h = 'CryptoJS.' + (d.algo === 'md5' ? 'MD5' : 'SHA256') + '(' + e + ')';
  return d.hex ? 'CryptoJS.enc.Utf8.parse(' + h + '.toString()' + (d.upper ? '.toUpperCase()' : '') + (d.cut ? '.slice(' + d.cut.join(', ') + ')' : '') + ')' : h;
}

type Names = { input: string; key: string; iv: string };
/** 页面用 TextDecoder 解的时候去掉了开头的 BOM */
const BOM = (m: CipherCall): string => (m.bom ? ".replace(/^" + String.fromCharCode(92) + "uFEFF/, '')" : '');

const nodeName = (m: CipherCall): string => (m.algo === 'AES' ? 'aes-' + m.key.bytes.length * 8 : m.algo === 'SM4' ? 'sm4' : m.key.bytes.length === 16 ? 'des-ede' : 'des-ede3') + (m.algo === '3DES' && m.mode === 'ECB' && m.key.bytes.length === 16 ? '' : '-' + m.mode!.toLowerCase());
const IV_WORD = (m: CipherCall): string => (m.mode === 'CTR' ? '计数器' : ' IV');
/** 去填充：node 自己只会 PKCS7，也只在 ECB、CBC 下去 */
const padNote = (m: CipherCall): { off: boolean; strip: string | null } => {
  const block = m.mode === 'ECB' || m.mode === 'CBC', p = m.padding;
  if (p === 'PKCS7' && block) return { off: false, strip: null };
  return { off: block, strip: !p || p === 'None' ? null : p === 'Zero' ? 'zero' : 'last' };
};

function nodeLines(m: CipherCall, e: Names): string[] {
  const L: string[] = [], iv = m.mode === 'CTR' ? 'counter' : 'iv', n = m.ivBytes ?? 16, gcm = m.mode === 'GCM', pad = padNote(m);
  const bs = m.algo === '3DES' ? 8 : 16, keyE = nodeBytes(m.key, e.key);
  const ivE = m.mode === 'ECB' ? 'null' : m.iv ? nodeBytes(m.iv, e.iv) : m.ivRule === 'zero' ? 'Buffer.alloc(' + bs + ')' : m.ivRule === 'key' ? (m.key.bytes.length === bs ? keyE : keyE + '.subarray(0, ' + bs + ')') : iv;
  if (m.op === 'encrypt') {
    const text = m.input.as === 'json' ? 'JSON.stringify(' + e.input + "), 'utf8'" : m.input.as === 'text' ? e.input + ", 'utf8'" : 'Buffer.from(' + e.input + ')';
    L.push('const cipher = crypto.createCipheriv(' + [str(nodeName(m)), keyE, ivE].join(', ') + ');');
    if (pad.off) L.push('cipher.setAutoPadding(false);');
    L.push('const bytes = Buffer.concat([' + [...(m.ivRule === 'prefix' ? [iv] : []), 'cipher.update(' + text + ')', 'cipher.final()', ...(gcm ? ['cipher.getAuthTag()'] : [])].join(', ') + ']);' + (m.ivRule === 'prefix' ? ' // ' + IV_WORD(m).trim() + (m.mode === 'CTR' ? '' : ' ') + '放在密文前面' : ''));
    L.push('return ' + shapeCode(m.shape, 'bytes', 'bytes') + ';');
    return L;
  }
  const from = m.input.as === 'bytes' ? 'Buffer.from(' + e.input + ')' : 'Buffer.from(' + e.input + ", '" + m.input.as + "')";
  let body = from;
  if (m.ivRule === 'prefix' || gcm) {
    L.push('const bytes = ' + from + ';');
    if (m.ivRule === 'prefix') L.push('const ' + iv + ' = bytes.subarray(0, ' + n + '); // 前 ' + n + ' 个字节是' + IV_WORD(m) + '，后面是密文' + (gcm ? '，最后 16 个字节是认证标签' : ''));
    body = 'bytes.subarray(' + (m.ivRule === 'prefix' ? n : 0) + (gcm ? ', bytes.length - 16' : '') + ')';
  }
  L.push('const decipher = crypto.createDecipheriv(' + [str(nodeName(m)), keyE, ivE].join(', ') + ');');
  if (gcm) L.push('decipher.setAuthTag(bytes.subarray(bytes.length - 16));' + (m.ivRule === 'prefix' ? '' : ' // 最后 16 个字节是认证标签'));
  if (pad.off) L.push('decipher.setAutoPadding(false);');
  const out = 'Buffer.concat([decipher.update(' + body + '), decipher.final()])';
  return finish(m, L, out, pad.strip);
}

/** 解出来的字节 → 去填充、解压、转成文字 → 返回 */
function finish(m: CipherCall, L: string[], bytes: string, strip: string | null): string[] {
  const text = needs(m.shape, 'text'), raw = needs(m.shape, 'bytes');
  if (strip) {
    L.push('let plain = ' + bytes + ';');
    L.push(strip === 'zero' ? "while (plain[plain.length - 1] === 0) plain = plain.subarray(0, plain.length - 1); // 去掉末尾补的 0" : 'plain = plain.subarray(0, plain.length - plain[plain.length - 1]); // 去掉填充');
    bytes = 'plain';
  }
  if (m.compressed) bytes = 'zlib.' + (m.compressed === 'gzip' ? 'gunzipSync' : 'inflateSync') + '(' + bytes + ')';
  if (raw && !strip) { L.push('const plain = ' + bytes + ';'); bytes = 'plain'; }
  const str8 = bytes + ".toString('utf8')" + BOM(m);
  if (m.shape.kind === 'text') { L.push('return ' + str8 + ';'); return L; }
  if (text) L.push('const text = ' + str8 + ';');
  L.push('return ' + shapeCode(m.shape, 'text', bytes) + ';');
  return L;
}

function cjsLines(m: CipherCall, e: Names): string[] {
  const L: string[] = [], bs = m.algo === 'AES' ? 16 : 8, words = bs / 4, iv = m.mode === 'CTR' ? 'counter' : 'iv';
  const algo = 'CryptoJS.' + (m.algo === '3DES' ? 'TripleDES' : m.algo), keyE = m.passphrase ? e.key : cjsBytes(m.key, e.key);
  const ivE = m.iv ? cjsBytes(m.iv, e.iv) : m.ivRule === 'zero' ? "CryptoJS.enc.Hex.parse('" + '00'.repeat(bs) + "')" : m.ivRule === 'key' ? (m.key.bytes.length === bs ? keyE : 'CryptoJS.lib.WordArray.create(' + keyE + '.words.slice(0, ' + words + '), ' + bs + ')') : iv;
  const pad = { PKCS7: 'Pkcs7', 'ANSI X.923': 'AnsiX923', 'ISO 10126': 'Iso10126', Zero: 'ZeroPadding', None: 'NoPadding' }[m.padding ?? 'None'];
  const opts = m.passphrase ? (m.mode === 'ECB' ? ', { mode: CryptoJS.mode.ECB }' : '') : m.algo === 'RC4' ? '' : ', { ' + [...(m.mode === 'ECB' ? [] : [ivE === 'iv' ? 'iv' : 'iv: ' + ivE]), 'mode: CryptoJS.mode.' + m.mode, 'padding: CryptoJS.pad.' + pad].join(', ') + ' }';
  if (m.op === 'encrypt') {
    const text = m.input.as === 'json' ? 'JSON.stringify(' + e.input + ')' : m.input.as === 'text' ? e.input : 'CryptoJS.lib.WordArray.create(new Uint8Array(' + e.input + '))';
    if (m.passphrase) {
      const [k, v] = m.algo === 'AES' ? [8, 4] : m.algo === '3DES' ? [6, 2] : [2, 2];
      L.push('const derived = CryptoJS.kdf.OpenSSL.execute(' + e.key + ', ' + k + ', ' + v + ', salt); // 从口令和盐派生出密钥、IV');
      L.push('const encrypted = ' + algo + '.encrypt(' + text + ', derived.key, { iv: derived.iv });');
      L.push('encrypted.salt = salt; // 密文开头带上 Salted__ 和盐');
      if (m.shape.kind === 'encoded' && m.shape.as === 'base64' && !m.shape.bare) L.push('return encrypted.toString();');
      else L.push("const bytes = Buffer.from(encrypted.toString(), 'base64');", 'return ' + shapeCode(m.shape, 'bytes', 'bytes') + ';');
      return L;
    }
    if (m.ivRule === 'prefix' || m.shape.kind !== 'encoded' || m.shape.as === 'base64url' || m.shape.bare) {
      L.push('const encrypted = ' + algo + '.encrypt(' + text + ', ' + keyE + opts + ');');
      L.push('const bytes = Buffer.from(' + (m.ivRule === 'prefix' ? iv + '.toString(CryptoJS.enc.Hex) + ' : '') + "encrypted.ciphertext.toString(CryptoJS.enc.Hex), 'hex');" + (m.ivRule === 'prefix' ? ' // ' + IV_WORD(m).trim() + (m.mode === 'CTR' ? '' : ' ') + '放在密文前面' : ''));
      L.push('return ' + shapeCode(m.shape, 'bytes', 'bytes') + ';');
    } else L.push('return ' + algo + '.encrypt(' + text + ', ' + keyE + opts + ')' + (m.shape.as === 'base64' ? '.toString()' : '.ciphertext.toString(CryptoJS.enc.Hex)' + (m.shape.as === 'HEX' ? '.toUpperCase()' : '')) + ';');
    return L;
  }
  const parse = m.input.as === 'hex' ? 'CryptoJS.enc.Hex.parse(' + e.input + ')' : m.input.as === 'base64' ? 'CryptoJS.enc.Base64.parse(' + e.input + ')'
    : m.input.as === 'latin1' ? 'CryptoJS.enc.Latin1.parse(' + e.input + ')' : 'CryptoJS.lib.WordArray.create(new Uint8Array(' + e.input + '))';
  let data: string;
  if (m.ivRule === 'prefix') {
    L.push('const bytes = ' + parse + ';');
    L.push('const ' + iv + ' = CryptoJS.lib.WordArray.create(bytes.words.slice(0, ' + words + '), ' + bs + '); // 前 ' + bs + ' 个字节是' + IV_WORD(m) + '，后面是密文');
    L.push('const ciphertext = CryptoJS.lib.WordArray.create(bytes.words.slice(' + words + '), bytes.sigBytes - ' + bs + ');');
    data = '{ ciphertext }';
  } else data = m.input.as === 'base64' ? e.input : m.passphrase ? parse + '.toString(CryptoJS.enc.Base64)' : '{ ciphertext: ' + parse + ' }';
  L.push('const decrypted = ' + algo + '.decrypt(' + data + ', ' + keyE + opts + ');');
  const str8 = 'decrypted.toString(CryptoJS.enc.Utf8)' + BOM(m);
  if (m.shape.kind === 'text' && !m.compressed) { L.push('return ' + str8 + ';'); return L; }
  const hex = "Buffer.from(decrypted.toString(CryptoJS.enc.Hex), 'hex')";
  if (!m.compressed && !needs(m.shape, 'bytes')) { L.push('const text = ' + str8 + ';', 'return ' + shapeCode(m.shape, 'text', '') + ';'); return L; }
  return finish(m, L, hex, null);
}

function smLines(m: CipherCall, e: Names): string[] {
  const hexE = (u: SecretUse, x: string): string => (u.how === 'hex' && !u.derive ? x : nodeBytes(u, x) + ".toString('hex')");
  const opts = [...(m.mode === 'CBC' ? ["mode: 'cbc'", 'iv: ' + (m.iv ? hexE(m.iv, e.iv) : m.ivRule === 'zero' ? "'" + '00'.repeat(16) + "'" : m.ivRule === 'key' ? hexE(m.key, e.key) : 'iv')] : [])];
  const tail = opts.length ? ', { ' + opts.join(', ') + ' }' : '';
  const L: string[] = [];
  if (m.op === 'encrypt') {
    const text = m.input.as === 'json' ? 'JSON.stringify(' + e.input + ')' : m.input.as === 'text' ? e.input : 'Array.from(' + e.input + ')';
    L.push('const bytes = Buffer.from(' + (m.ivRule === 'prefix' ? 'iv + ' : '') + 'sm4.encrypt(' + text + ', ' + hexE(m.key, e.key) + tail + "), 'hex');" + (m.ivRule === 'prefix' ? ' // IV 放在密文前面' : ''));
    L.push('return ' + shapeCode(m.shape, 'bytes', 'bytes') + ';');
    return L;
  }
  let data = m.input.as === 'hex' ? e.input : 'Buffer.from(' + e.input + (m.input.as === 'bytes' ? ')' : ", 'base64')") + ".toString('hex')";
  if (m.ivRule === 'prefix') { L.push('const hex = ' + data + ';', 'const iv = hex.slice(0, 32); // 前 16 个字节是 IV，后面是密文'); data = 'hex.slice(32)'; }
  const out = 'sm4.decrypt(' + data + ', ' + hexE(m.key, e.key) + tail + ')';
  if (m.shape.kind === 'text') L.push('return ' + out + ';'); else L.push('const text = ' + out + ';', 'return ' + shapeCode(m.shape, 'text', '') + ';');
  return L;
}

export function cipherCallCode(m: CipherCall, c: CipherCodeCall, want: 'crypto' | 'crypto-js'): { code: string; lib: CipherLib } {
  const lib = libFor(m, want), name = reproName(c.callee, m.op);
  const ivName = m.passphrase ? 'salt' : m.mode === 'CTR' ? 'counter' : 'iv';
  // 函数的参数：直接就是密文、密钥、IV 的按用处起名，里面装着它们的叫 data
  const used = new Set<string>();
  const uses: [ArgRef | undefined, string][] = [[m.input.ref, m.op === 'decrypt' ? 'cipherText' : m.input.as === 'text' ? 'text' : 'data'], [m.key.ref, m.passphrase ? 'passphrase' : 'key'], [m.iv?.ref, ivName]];
  const params = c.args.map((_, i) => {
    const u = uses.filter(([r]) => r?.arg === i), whole = u.find(([r]) => !r!.path.length && !r!.json);
    let p = whole ? whole[1] : u.length ? 'data' : 'arg' + (i + 1);
    while (used.has(p)) p += i + 1;
    used.add(p);
    return p;
  });
  const consts: string[] = [];
  const exprOf = (u: SecretUse | null, constName: string): string => {
    if (!u) return '';
    if (u.ref) return refCode(u.ref, params) + readable(valueAt(u.ref, c.args), u.how, lib);
    consts.push('const ' + constName + ' = ' + (u.fixed!.text !== undefined && u.how !== 'bytes' ? str(u.fixed!.text) : "Buffer.from('" + hexOf(u.derive?.kind === 'counter' ? u.bytes.subarray(0, 16 - u.derive.tail.length) : u.bytes) + "', 'hex')") + ';');
    return constName + readable(u.fixed!.text, u.how, lib);
  };
  const e: Names = { input: refCode(m.input.ref, params) + readable(valueAt(m.input.ref, c.args), m.input.as, lib), key: exprOf(m.key, m.passphrase ? 'PASSPHRASE' : 'KEY'), iv: exprOf(m.iv, 'IV') };
  // 加密时 IV（口令的盐）每次都不同、带在密文开头：当最后一个参数传进去，这里传页面这次用的
  const ivParam = m.op === 'encrypt' && (m.ivRule === 'prefix' || !!m.passphrase);
  const texts = [...new Set([m.input.ref, m.key.ref, m.iv?.ref].flatMap((r) => (r?.json ? [r.arg] : [])))];
  const body = [...texts.map((i) => 'const ' + PARSED + (i || '') + ' = JSON.parse(' + params[i] + ');'), ...(lib === 'crypto' ? nodeLines(m, e) : lib === 'crypto-js' ? cjsLines(m, e) : smLines(m, e))];
  const L: string[] = [];
  if (lib === 'crypto' || body.some((x) => x.includes('crypto.createHash('))) L.push("const crypto = require('crypto');");
  if (lib === 'crypto-js') L.push("const CryptoJS = require('crypto-js');");
  if (lib === 'sm-crypto') L.push("const { sm4 } = require('sm-crypto');");
  if (m.compressed) L.push("const zlib = require('zlib');");
  L.push('', '');
  if (consts.length) L.push(...consts, '', '');
  L.push('// ' + name + '：标准 ' + m.name + (m.op === 'decrypt' ? ' 解密' : ' 加密') + alsoText(m) + (c.fnAt ? '（页面里的函数在 ' + c.fnAt + '）' : ''));
  L.push('function ' + name + '(' + [...params, ...(ivParam ? [ivName] : [])].join(', ') + ') {');
  L.push(...body.map((x) => I + x), '}', '', '');
  const names = argNames(c.args, name);
  L.push('// 断点时这次调用的输入：' + cut(c.callee + '(' + c.args.map((a) => a.text).join(', ') + ')', 120) + (c.callAt ? '（' + c.callAt + '）' : ''));
  c.args.forEach((a, i) => L.push('const ' + names[i] + ' = ' + valueCode(JSON.stringify(a.value) ?? 'undefined') + ';' + (names[i] !== a.text.trim() ? ' // 原文：' + cut(a.text.replace(/\s+/g, ' '), 80) : '')));
  if (ivParam) L.push('const ' + ivName + ' = ' + (lib === 'crypto' ? "Buffer.from('" + m.ivHex + "', 'hex')" : lib === 'crypto-js' ? "CryptoJS.enc.Hex.parse('" + m.ivHex + "')" : "'" + m.ivHex + "'") + '; // 页面每次随机取，这是这一次的');
  L.push('');
  L.push(printLine(name + '(' + [...names, ...(ivParam ? [ivName] : [])].join(', ') + ')', m.shape));
  if (c.expected !== null) L.push('// ' + (c.from ?? '页面' + (c.awaited ? ' await 得到的' : '算出的')) + (c.doubt ? DOUBT : '') + '：' + pageText(c.expected, m.shape));
  return { code: L.join('\n') + '\n', lib };
}

const refCode = (r: ArgRef, params: string[]): string => (r.json ? PARSED + (r.arg || '') : params[r.arg]) + prop(r.path);
const valueAt = (r: ArgRef, args: ReproArg[]): unknown => r.path.reduce<any>((v, k) => v?.[k], r.json ? JSON.parse(String(args[r.arg].value)) : args[r.arg].value);
const PARSED = 'input';
