/**
 * 2026-12-05 用户（swguancha 的返回内容）：「响应解密这里还得改进……我要的是所有网站都要能解出来」。
 *
 * 返回内容在本地按标准算法解出来之后（cipher-search.ts），算法、密钥、IV、填充都是确定的：把它写成一个能单独运行的
 * Node.js 文件（只用 Node 自带的 crypto、zlib），不依赖页面里的代码。
 *
 * Skill：references/response-decode-playbook.md（在本地重建每一层，用抓到的那一份返回内容核对）。
 */
import { hexOf } from './algo-kit.js';
import { type CipherHit, cipherName, describeHit } from './cipher-search.js';

export interface DecryptExport {
  name: string;
  text: string;
  /** 写不成代码时的原因（Node 的 crypto 没有这个组合） */
  unsupported?: string;
}

/** Node（OpenSSL）里这个算法、模式叫什么；没有的返回 null。单 DES 在新版 OpenSSL 里默认关着，用三把相同密钥的 3DES 代替（结果相同） */
function nodeCipher(h: CipherHit): { name: string; key: 'KEY' | 'Buffer.concat([KEY, KEY, KEY])' } | null {
  const mode = h.mode === null ? '' : h.mode.toLowerCase();
  if (h.algo === 'AES') return { name: 'aes-' + h.keyBits + '-' + mode, key: 'KEY' };
  if (h.algo === 'SM4') return h.mode === 'GCM' ? null : { name: 'sm4-' + mode, key: 'KEY' };
  if (h.algo === 'DES' || h.algo === '3DES') {
    if (h.mode === 'CTR' || h.mode === 'GCM') return null;
    const two = h.algo === '3DES' && h.keyBits === 128;
    return { name: (two ? 'des-ede' : 'des-ede3') + (h.mode === 'ECB' ? '' : '-' + mode), key: h.algo === 'DES' ? 'Buffer.concat([KEY, KEY, KEY])' : 'KEY' };
  }
  return null;
}

/**
 * 一个能单独运行的解密文件。where：这段密文是哪里来的（请求地址，写在文件头的说明里）
 */
export function nodeDecryptCode(h: CipherHit, where: string): DecryptExport {
  const name = 'decrypt-response.js';
  const bs = h.algo === 'AES' || h.algo === 'SM4' ? 16 : 8;
  const L: string[] = [];
  L.push('// OB-Recover 导出：返回内容解密（' + cipherName(h) + '）');
  L.push('// 来源：' + where.replace(/[\r\n]+/g, ' '));
  for (const d of describeHit(h)) L.push('// ' + d.replace(/[\r\n]+/g, ' '));
  L.push('// 用法：node ' + name + ' <存着密文的文件>      或      require(\'./' + name + '\').decrypt(密文字符串)');
  L.push('\'use strict\';');
  L.push('const crypto = require(\'crypto\');');
  if (h.compressed) L.push('const zlib = require(\'zlib\');');
  L.push('');
  // 二进制的密文：文件原样读成字节（Buffer）；在代码里调用时也可以传每个字符一个字节的字符串
  const decode = h.input === '二进制'
    ? '(Buffer.isBuffer(body) ? body : body instanceof Uint8Array ? Buffer.from(body) : Buffer.from(String(body), \'latin1\'))'
    : 'Buffer.from(String(body).trim()' + (h.input === 'Base64' ? '.replace(/-/g, \'+\').replace(/_/g, \'/\'), \'base64\')' : ', \'hex\')');
  const strip = (pad: CipherHit['padding']): string[] => (pad === 'PKCS7' || pad === 'ANSI X.923' || pad === 'ISO 10126'
    ? ['  out = out.subarray(0, out.length - out[out.length - 1]); // 去掉填充：最后一个字节是填充的长度']
    : pad === 'Zero' ? ['  let end = out.length;', '  while (end > 0 && out[end - 1] === 0) end--; // 去掉末尾补的 0', '  out = out.subarray(0, end);'] : []);
  const tail = h.compressed ? ['  out = zlib.' + (h.compressed === 'gzip' ? 'gunzipSync' : 'inflateSync') + '(out); // 明文还压缩过一层（' + h.compressed + '）'] : [];
  if (h.algo === 'RC4') {
    L.push('const KEY = Buffer.from(' + JSON.stringify(hexOf(h.key.bytes)) + ', \'hex\');');
    L.push('');
    L.push('function decrypt(body) {');
    L.push('  const data = ' + decode + ';');
    L.push('  // RC4（新版 OpenSSL 默认关着，这里直接写出来）');
    L.push('  const s = Array.from({ length: 256 }, (_, i) => i);');
    L.push('  for (let i = 0, j = 0; i < 256; i++) { j = (j + s[i] + KEY[i % KEY.length]) & 255; [s[i], s[j]] = [s[j], s[i]]; }');
    L.push('  const out = Buffer.alloc(data.length);');
    L.push('  for (let n = 0, i = 0, j = 0; n < data.length; n++) { i = (i + 1) & 255; j = (j + s[i]) & 255; [s[i], s[j]] = [s[j], s[i]]; out[n] = data[n] ^ s[(s[i] + s[j]) & 255]; }');
    L.push('  return out.toString(\'utf8\');');
    L.push('}');
  } else {
    const nc = nodeCipher(h);
    if (!nc) return { name, text: '', unsupported: 'Node 自带的 crypto 里没有 ' + cipherName(h) + ' 这个组合，没法写成只用自带模块的文件；算法、密钥、IV 见上面的说明' };
    if (h.derived) {
      L.push('const PASSPHRASE = ' + JSON.stringify(h.key.source.text ?? '') + ';');
      L.push('/** CryptoJS 把密钥写成字符串时的派生方法（与 openssl enc 相同）：MD5，1 轮 */');
      L.push('function evpBytesToKey(pass, salt, keyLen, ivLen) {');
      L.push('  let all = Buffer.alloc(0), last = Buffer.alloc(0);');
      L.push('  while (all.length < keyLen + ivLen) { last = crypto.createHash(\'md5\').update(Buffer.concat([last, pass, salt])).digest(); all = Buffer.concat([all, last]); }');
      L.push('  return { key: all.subarray(0, keyLen), iv: all.subarray(keyLen, keyLen + ivLen) };');
      L.push('}');
    } else {
      L.push('const KEY = Buffer.from(' + JSON.stringify(hexOf(h.key.bytes)) + ', \'hex\');');
      if (h.iv) L.push('const IV = Buffer.from(' + JSON.stringify(hexOf(h.iv.bytes)) + ', \'hex\');');
    }
    L.push('');
    L.push('function decrypt(body) {');
    L.push('  let data = ' + decode + ';');
    let iv = 'null';
    if (h.derived) {
      L.push('  // 开头 8 个字节是 "Salted__"，接着 8 个字节是盐，后面才是密文');
      L.push('  const d = evpBytesToKey(Buffer.from(PASSPHRASE, \'utf8\'), data.subarray(8, 16), ' + (h.keyBits / 8) + ', ' + bs + ');');
      L.push('  const KEY = d.key;');
      L.push('  data = data.subarray(16);');
      iv = h.mode === 'ECB' ? 'null' : 'd.iv';
    } else if (h.mode === 'GCM') {
      if (h.ivRule === 'prefix') {
        const n = h.inputBytes - h.plain.length - 16;
        L.push('  const iv = data.subarray(0, ' + n + '); // IV 带在密文开头');
        L.push('  data = data.subarray(' + n + ');');
        iv = 'iv';
      } else iv = 'IV';
    } else if (h.mode !== 'ECB') {
      if (h.iv) iv = 'IV';
      else if (h.ivRule === 'zero') iv = 'Buffer.alloc(' + bs + ')';
      else if (h.ivRule === 'key') iv = 'KEY.subarray(0, ' + bs + ')';
      else if (h.ivRule === 'prefix') { L.push('  const iv = data.subarray(0, ' + bs + '); // IV 带在密文开头'); L.push('  data = data.subarray(' + bs + ');'); iv = 'iv'; }
      else { L.push('  // IV 没找到：CBC 从第二个分组起与 IV 无关，这里用全 0 的 IV 解，再丢掉开头的 ' + bs + ' 个字节'); iv = 'Buffer.alloc(' + bs + ')'; }
    }
    if (h.mode === 'GCM') {
      L.push('  const dec = crypto.createDecipheriv(' + JSON.stringify(nc.name) + ', KEY, ' + iv + ');');
      L.push('  dec.setAuthTag(data.subarray(data.length - 16)); // 最后 16 个字节是认证标签');
      L.push('  let out = Buffer.concat([dec.update(data.subarray(0, data.length - 16)), dec.final()]);');
    } else {
      L.push('  const dec = crypto.createDecipheriv(' + JSON.stringify(nc.name) + ', ' + nc.key + ', ' + iv + ');');
      // 分组模式下 PKCS7 由 Node 自己去掉；其余的填充、流式模式下的填充自己去
      const auto = h.padding === 'PKCS7' && (h.mode === 'ECB' || h.mode === 'CBC');
      if (!auto) L.push('  dec.setAutoPadding(false);');
      L.push('  let out = Buffer.concat([dec.update(data), dec.final()]);');
      if (!auto) L.push(...strip(h.padding));
      if (h.ivUnknown) L.push('  out = out.subarray(' + bs + ');');
    }
    L.push(...tail);
    L.push('  return out.toString(\'utf8\');');
    L.push('}');
  }
  L.push('');
  L.push('module.exports = { decrypt };');
  L.push('if (require.main === module) {');
  L.push('  const file = process.argv[2];');
  L.push('  if (!file) { console.error(\'用法：node ' + name + ' <存着密文的文件>\'); process.exit(1); }');
  L.push('  console.log(decrypt(require(\'fs\').readFileSync(file' + (h.input === '二进制' ? '' : ', \'utf8\'') + ')));');
  L.push('}');
  return { name, text: L.join('\n') + '\n' };
}
