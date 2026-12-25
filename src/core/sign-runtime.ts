/**
 * 2026-12-24 用户（「导出这一轮」和「生成采集器」对接，见 sign-export.ts）：导出的签名、解密函数要自己带着算法，放进别人的 JS 环境里直接能跑。
 * 这里是算法的源码（一段段文字，不在插件里执行）：用到哪几个就写哪几个（runtimeFor）。算法和 algo-kit.ts 是同一套，test/sign-runtime.test.ts 逐个比过。
 *
 * 写法上的限制（那边在 iv8 的页面环境里同步调用）：不用 require、Promise、crypto、TextEncoder、btoa、atob、Buffer；字节一律是普通数组。
 * SHA-384、SHA-512 用 BigInt。名字都以 ob 开头，不和参数、页面的名字撞上
 */

import { DES_TABLES, SM4_SBOX, SM4_FK, hexOf, type CipherName, type DigestName } from './algo-kit.js';

interface Piece { needs?: string[]; code: string }

const PIECES: Record<string, Piece> = {
  // ── 转字节、写成文字 ──
  obUtf8: { code: String.raw`function obUtf8(s) {
  var out = [];
  for (var i = 0; i < s.length; i++) {
    var c = s.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length) {
      var d = s.charCodeAt(i + 1);
      if (d >= 0xdc00 && d <= 0xdfff) { c = 0x10000 + ((c - 0xd800) << 10) + (d - 0xdc00); i++; }
    }
    if (c >= 0xd800 && c <= 0xdfff) c = 0xfffd;
    if (c < 0x80) out.push(c);
    else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 63));
    else if (c < 0x10000) out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
    else out.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 63), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
  }
  return out;
}` },
  obUtf16: { code: String.raw`function obUtf16(s) {
  var out = [];
  for (var i = 0; i < s.length; i++) { var c = s.charCodeAt(i); out.push(c & 255, c >> 8); }
  return out;
}` },
  obLatin1: { code: String.raw`function obLatin1(s) {
  var out = [];
  for (var i = 0; i < s.length; i++) {
    var c = s.charCodeAt(i);
    if (c > 255) throw new Error('有超过 255 的字符，不能按每个字符一个字节算');
    out.push(c);
  }
  return out;
}` },
  obHex: { code: String.raw`function obHex(b, upper) {
  var s = '';
  for (var i = 0; i < b.length; i++) s += (b[i] < 16 ? '0' : '') + b[i].toString(16);
  return upper ? s.toUpperCase() : s;
}` },
  obB64: { code: String.raw`function obB64(b, url, pad) {
  var T = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789' + (url ? '-_' : '+/'), s = '';
  for (var i = 0; i < b.length; i += 3) {
    var n = (b[i] << 16) | ((b[i + 1] || 0) << 8) | (b[i + 2] || 0);
    s += T.charAt((n >> 18) & 63) + T.charAt((n >> 12) & 63);
    s += i + 1 < b.length ? T.charAt((n >> 6) & 63) : pad ? '=' : '';
    s += i + 2 < b.length ? T.charAt(n & 63) : pad ? '=' : '';
  }
  return s;
}` },
  obTable: { code: String.raw`function obTable(s, table) {
  var T = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  return s.replace(/[A-Za-z0-9+/]/g, function (c) { return table.charAt(T.indexOf(c)); });
}` },
  obUnhex: { code: String.raw`function obUnhex(s) {
  var out = [];
  for (var i = 0; i + 1 < s.length; i += 2) out.push(parseInt(s.substr(i, 2), 16));
  return out;
}` },
  obUnb64: { code: String.raw`function obUnb64(s) {
  var T = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/', out = [], n = 0, bits = 0;
  for (var i = 0; i < s.length; i++) {
    var c = s.charAt(i), v = T.indexOf(c === '-' ? '+' : c === '_' ? '/' : c);
    if (v < 0) continue;
    n = ((n << 6) | v) & 0xffffff; bits += 6;
    if (bits >= 8) { bits -= 8; out.push((n >> bits) & 255); }
  }
  return out;
}` },
  obText: { code: String.raw`function obText(b) {
  var s = '';
  for (var i = b.length > 2 && b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf ? 3 : 0; i < b.length;) {
    var c = b[i++], n = c < 0x80 ? 0 : c < 0xe0 ? 1 : c < 0xf0 ? 2 : 3;
    if (n) { c &= 63 >> n; while (n--) c = (c << 6) | (b[i++] & 63); }
    if (c > 0xffff) { c -= 0x10000; s += String.fromCharCode(0xd800 | (c >> 10), 0xdc00 | (c & 1023)); }
    else s += String.fromCharCode(c);
  }
  return s;
}` },

  obXor: { code: String.raw`function obXor(s, key, shift) {
  var out = '';
  for (var i = 0; i < s.length; i++) out += String.fromCharCode(s.charCodeAt(i) ^ key.charCodeAt((i + shift) % key.length));
  return out;
}` },

  // ── 摘要。sw：改过的常量（标准值 → 换成的值），标准的不给 ──
  obPad: { code: String.raw`function obPad(m, little) {
  var b = m.slice(), n = m.length, hi = Math.floor(n / 0x20000000), lo = (n << 3) >>> 0, w = [];
  b.push(0x80);
  while (b.length % 64 !== 56) b.push(0);
  for (var i = 0; i < b.length; i += 4) w.push((little ? b[i] | (b[i + 1] << 8) | (b[i + 2] << 16) | (b[i + 3] << 24) : (b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]) >>> 0);
  if (little) w.push(lo, hi); else w.push(hi, lo);
  return w;
}` },
  obWords: { code: String.raw`function obWords(w, little) {
  var out = [];
  for (var i = 0; i < w.length; i++) {
    if (little) out.push(w[i] & 255, (w[i] >>> 8) & 255, (w[i] >>> 16) & 255, (w[i] >>> 24) & 255);
    else out.push((w[i] >>> 24) & 255, (w[i] >>> 16) & 255, (w[i] >>> 8) & 255, w[i] & 255);
  }
  return out;
}` },
  obSwap: { code: String.raw`function obSwap(list, sw) {
  var out = [];
  for (var i = 0; i < list.length; i++) out.push(sw && sw[list[i]] !== undefined ? sw[list[i]] : list[i]);
  return out;
}` },
  obRol: { code: String.raw`function obRol(x, n) { n &= 31; return n ? ((x << n) | (x >>> (32 - n))) >>> 0 : x >>> 0; }` },
  obMd5: { needs: ['obPad', 'obWords', 'obSwap', 'obRol'], code: String.raw`function obMd5(m, sw) {
  var S = [7, 12, 17, 22, 5, 9, 14, 20, 4, 11, 16, 23, 6, 10, 15, 21], T = [], w = obPad(m, true), i;
  for (i = 0; i < 64; i++) T.push(Math.floor(Math.abs(Math.sin(i + 1)) * 4294967296) >>> 0);
  T = obSwap(T, sw);
  var h = obSwap([0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476], sw);
  for (var o = 0; o < w.length; o += 16) {
    var a = h[0], b = h[1], c = h[2], d = h[3];
    for (i = 0; i < 64; i++) {
      var r = i >> 4, f = r === 0 ? (b & c) | (~b & d) : r === 1 ? (d & b) | (~d & c) : r === 2 ? b ^ c ^ d : c ^ (b | ~d);
      var g = r === 0 ? i : r === 1 ? (5 * i + 1) % 16 : r === 2 ? (3 * i + 5) % 16 : (7 * i) % 16;
      var t = (a + f + T[i] + w[o + g]) >>> 0;
      a = d; d = c; c = b; b = (b + obRol(t, S[r * 4 + i % 4])) >>> 0;
    }
    h = [(h[0] + a) >>> 0, (h[1] + b) >>> 0, (h[2] + c) >>> 0, (h[3] + d) >>> 0];
  }
  return obWords(h, true);
}` },
  // 左移位数改过的 MD5：S 由外面给
  obMd5s: { needs: ['obPad', 'obWords', 'obSwap', 'obRol'], code: String.raw`function obMd5s(m, sw, S) {
  var T = [], w = obPad(m, true), i;
  for (i = 0; i < 64; i++) T.push(Math.floor(Math.abs(Math.sin(i + 1)) * 4294967296) >>> 0);
  T = obSwap(T, sw);
  var h = obSwap([0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476], sw);
  for (var o = 0; o < w.length; o += 16) {
    var a = h[0], b = h[1], c = h[2], d = h[3];
    for (i = 0; i < 64; i++) {
      var r = i >> 4, f = r === 0 ? (b & c) | (~b & d) : r === 1 ? (d & b) | (~d & c) : r === 2 ? b ^ c ^ d : c ^ (b | ~d);
      var g = r === 0 ? i : r === 1 ? (5 * i + 1) % 16 : r === 2 ? (3 * i + 5) % 16 : (7 * i) % 16;
      var t = (a + f + T[i] + w[o + g]) >>> 0;
      a = d; d = c; c = b; b = (b + obRol(t, S[r * 4 + i % 4])) >>> 0;
    }
    h = [(h[0] + a) >>> 0, (h[1] + b) >>> 0, (h[2] + c) >>> 0, (h[3] + d) >>> 0];
  }
  return obWords(h, true);
}` },
  obSha1: { needs: ['obPad', 'obWords', 'obSwap', 'obRol'], code: String.raw`function obSha1(m, sw) {
  var h = obSwap([0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476, 0xc3d2e1f0], sw), K = obSwap([0x5a827999, 0x6ed9eba1, 0x8f1bbcdc, 0xca62c1d6], sw), p = obPad(m, false);
  for (var o = 0; o < p.length; o += 16) {
    var w = p.slice(o, o + 16), a = h[0], b = h[1], c = h[2], d = h[3], e = h[4], i;
    for (i = 16; i < 80; i++) w.push(obRol(w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16], 1));
    for (i = 0; i < 80; i++) {
      var r = Math.floor(i / 20), f = r === 0 ? (b & c) | (~b & d) : r === 2 ? (b & c) | (b & d) | (c & d) : b ^ c ^ d;
      var t = (obRol(a, 5) + (f >>> 0) + e + K[r] + w[i]) >>> 0;
      e = d; d = c; c = obRol(b, 30); b = a; a = t;
    }
    h = [(h[0] + a) >>> 0, (h[1] + b) >>> 0, (h[2] + c) >>> 0, (h[3] + d) >>> 0, (h[4] + e) >>> 0];
  }
  return obWords(h, false);
}` },
  obSha256: { needs: ['obPad', 'obWords', 'obSwap', 'obRol'], code: String.raw`function obSha256(m, sw, H) {
  var K = obSwap([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2], sw);
  var h = obSwap(H || [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19], sw), p = obPad(m, false);
  for (var o = 0; o < p.length; o += 16) {
    var w = p.slice(o, o + 16), v = h.slice(), i;
    for (i = 16; i < 64; i++) {
      var x = w[i - 15], y = w[i - 2];
      w.push((w[i - 16] + ((obRol(x, 25) ^ obRol(x, 14) ^ (x >>> 3)) >>> 0) + w[i - 7] + ((obRol(y, 15) ^ obRol(y, 13) ^ (y >>> 10)) >>> 0)) >>> 0);
    }
    for (i = 0; i < 64; i++) {
      var e = v[4], a = v[0];
      var t1 = (v[7] + ((obRol(e, 26) ^ obRol(e, 21) ^ obRol(e, 7)) >>> 0) + (((e & v[5]) ^ (~e & v[6])) >>> 0) + K[i] + w[i]) >>> 0;
      var t2 = (((obRol(a, 30) ^ obRol(a, 19) ^ obRol(a, 10)) >>> 0) + (((a & v[1]) ^ (a & v[2]) ^ (v[1] & v[2])) >>> 0)) >>> 0;
      v = [(t1 + t2) >>> 0, a, v[1], v[2], (v[3] + t1) >>> 0, e, v[5], v[6]];
    }
    for (i = 0; i < 8; i++) h[i] = (h[i] + v[i]) >>> 0;
  }
  return obWords(h, false);
}` },
  obSha224: { needs: ['obSha256'], code: String.raw`function obSha224(m) {
  return obSha256(m, null, [0xc1059ed8, 0x367cd507, 0x3070dd17, 0xf70e5939, 0xffc00b31, 0x68581511, 0x64f98fa7, 0xbefa4fa4]).slice(0, 28);
}` },
  obSha512: { code: String.raw`function obSha512(m, short) {
  var B = BigInt, M = (B(1) << B(64)) - B(1), P = [], n, i;
  for (n = 2; P.length < 80; n++) { for (i = 0; i < P.length && n % P[i]; i++); if (i === P.length) P.push(n); }
  // 前几个质数的平方根、立方根的小数部分（标准里常量的定义）
  function root(p, k) {
    var v = B(p) << B(64 * k), x = B(1) << B(70);
    for (;;) { var y = k === 2 ? (x + v / x) >> B(1) : (B(2) * x + v / (x * x)) / B(3); if (y >= x) return x & M; x = y; }
  }
  function ror(x, s) { return ((x >> B(s)) | (x << B(64 - s))) & M; }
  var K = [], h = [], b = m.slice(), len = B(m.length) * B(8);
  for (i = 0; i < 80; i++) K.push(root(P[i], 3));
  for (i = 0; i < 8; i++) h.push(root(P[short ? i + 8 : i], 2));
  b.push(0x80);
  while (b.length % 128 !== 112) b.push(0);
  for (i = 15; i >= 0; i--) b.push(Number((len >> B(8 * i)) & B(255)));
  for (var o = 0; o < b.length; o += 128) {
    var w = [], v = h.slice();
    for (i = 0; i < 16; i++) { var x = B(0); for (n = 0; n < 8; n++) x = (x << B(8)) | B(b[o + 8 * i + n]); w.push(x); }
    for (i = 16; i < 80; i++) {
      var p = w[i - 15], q = w[i - 2];
      w.push((w[i - 16] + (ror(p, 1) ^ ror(p, 8) ^ (p >> B(7))) + w[i - 7] + (ror(q, 19) ^ ror(q, 61) ^ (q >> B(6)))) & M);
    }
    for (i = 0; i < 80; i++) {
      var e = v[4], a = v[0];
      var t1 = (v[7] + (ror(e, 14) ^ ror(e, 18) ^ ror(e, 41)) + ((e & v[5]) ^ ((e ^ M) & v[6])) + K[i] + w[i]) & M;
      var t2 = ((ror(a, 28) ^ ror(a, 34) ^ ror(a, 39)) + ((a & v[1]) ^ (a & v[2]) ^ (v[1] & v[2]))) & M;
      v = [(t1 + t2) & M, a, v[1], v[2], (v[3] + t1) & M, e, v[5], v[6]];
    }
    for (i = 0; i < 8; i++) h[i] = (h[i] + v[i]) & M;
  }
  var out = [];
  for (i = 0; i < (short ? 6 : 8); i++) for (n = 7; n >= 0; n--) out.push(Number((h[i] >> B(8 * n)) & B(255)));
  return out;
}` },
  obSha384: { needs: ['obSha512'], code: 'function obSha384(m) { return obSha512(m, true); }' },
  obSm3: { needs: ['obPad', 'obWords', 'obSwap', 'obRol'], code: String.raw`function obSm3(m, sw) {
  var h = obSwap([0x7380166f, 0x4914b2b9, 0x172442d7, 0xda8a0600, 0xa96f30bc, 0x163138aa, 0xe38dee4d, 0xb0fb0e4e], sw), T = obSwap([0x79cc4519, 0x7a879d8a], sw), p = obPad(m, false);
  for (var o = 0; o < p.length; o += 16) {
    var w = p.slice(o, o + 16), v = h.slice(), i;
    for (i = 16; i < 68; i++) {
      var x = w[i - 16] ^ w[i - 9] ^ obRol(w[i - 3], 15);
      w.push((x ^ obRol(x, 15) ^ obRol(x, 23) ^ obRol(w[i - 13], 7) ^ w[i - 6]) >>> 0);
    }
    for (i = 0; i < 64; i++) {
      var a = v[0], b = v[1], c = v[2], e = v[4], f = v[5], g = v[6], r = i < 16 ? 0 : 1;
      var s1 = obRol((obRol(a, 12) + e + obRol(T[r], i % 32)) >>> 0, 7), s2 = (s1 ^ obRol(a, 12)) >>> 0;
      var t1 = (((r ? (a & b) | (a & c) | (b & c) : a ^ b ^ c) >>> 0) + v[3] + s2 + ((w[i] ^ w[i + 4]) >>> 0)) >>> 0;
      var t2 = (((r ? (e & f) | (~e & g) : e ^ f ^ g) >>> 0) + v[7] + s1 + w[i]) >>> 0;
      v = [t1, a, obRol(b, 9), c, (t2 ^ obRol(t2, 9) ^ obRol(t2, 17)) >>> 0, e, obRol(f, 19), g];
    }
    for (i = 0; i < 8; i++) h[i] = (h[i] ^ v[i]) >>> 0;
  }
  return obWords(h, false);
}` },
  obCrc32: { needs: ['obWords'], code: String.raw`function obCrc32(m) {
  var c = 0xffffffff;
  for (var i = 0; i < m.length; i++) { c ^= m[i]; for (var k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; }
  return obWords([(c ^ 0xffffffff) >>> 0], false);
}` },
  // size：输出的字节数；pad：SHA-3 是 6，原来的 Keccak 是 1
  obKeccak: { code: String.raw`function obKeccak(m, size, pad) {
  var rot = [], to = [], rc = [], x = 1, y = 0, i, j, t, r = 1, rate = 200 - 2 * size, b = m.slice(), s = [], o, n;
  for (i = 0; i < 24; i++) { rot[x + 5 * y] = ((i + 1) * (i + 2) / 2) % 64; t = y; y = (2 * x + 3 * y) % 5; x = t; }
  rot[0] = 0;
  for (x = 0; x < 5; x++) for (y = 0; y < 5; y++) to[x + 5 * y] = y + 5 * ((2 * x + 3 * y) % 5);
  for (i = 0; i < 48; i++) rc.push(0);
  for (i = 0; i < 24; i++) for (j = 0; j < 7; j++) { r = ((r << 1) ^ ((r >> 7) * 0x71)) & 255; if (r & 2) { t = (1 << j) - 1; rc[2 * i + (t >> 5)] ^= 1 << (t & 31); } }
  b.push(pad);
  while (b.length % rate) b.push(0);
  b[b.length - 1] |= 128;
  for (i = 0; i < 50; i++) s.push(0);
  for (o = 0; o < b.length; o += rate) {
    for (i = 0; i < rate; i += 4) s[i / 4] ^= b[o + i] | (b[o + i + 1] << 8) | (b[o + i + 2] << 16) | (b[o + i + 3] << 24);
    for (n = 0; n < 24; n++) {
      var c = [], q = [];
      for (i = 0; i < 10; i++) c.push(s[i] ^ s[i + 10] ^ s[i + 20] ^ s[i + 30] ^ s[i + 40]);
      for (x = 0; x < 5; x++) {
        var l = c[2 * ((x + 1) % 5)], h = c[2 * ((x + 1) % 5) + 1], p = 2 * ((x + 4) % 5), dl = c[p] ^ ((l << 1) | (h >>> 31)), dh = c[p + 1] ^ ((h << 1) | (l >>> 31));
        for (i = 2 * x; i < 50; i += 10) { s[i] ^= dl; s[i + 1] ^= dh; }
      }
      for (i = 0; i < 25; i++) {
        var k = rot[i] & 31, w = rot[i] >> 5, u = s[2 * i + w], v = s[2 * i + 1 - w];
        q[2 * to[i]] = k ? (u << k) | (v >>> (32 - k)) : u; q[2 * to[i] + 1] = k ? (v << k) | (u >>> (32 - k)) : v;
      }
      for (y = 0; y < 50; y += 10) for (i = 0; i < 10; i++) s[y + i] = q[y + i] ^ (~q[y + (i + 2) % 10] & q[y + (i + 4) % 10]);
      s[0] ^= rc[2 * n]; s[1] ^= rc[2 * n + 1];
    }
  }
  var out = [];
  for (i = 0; i < size; i++) out.push((s[i >> 2] >>> (8 * (i & 3))) & 255);
  return out;
}` },
  obSha3b256: { needs: ['obKeccak'], code: 'function obSha3b256(m) { return obKeccak(m, 32, 6); }' },
  obSha3b512: { needs: ['obKeccak'], code: 'function obSha3b512(m) { return obKeccak(m, 64, 6); }' },
  obKeccak256: { needs: ['obKeccak'], code: 'function obKeccak256(m) { return obKeccak(m, 32, 1); }' },
  obKeccak512: { needs: ['obKeccak'], code: 'function obKeccak512(m) { return obKeccak(m, 64, 1); }' },
  obRmd160: { needs: ['obPad', 'obWords', 'obRol'], code: String.raw`function obRmd160(m) {
  var rho = [7, 4, 13, 1, 10, 6, 15, 3, 12, 0, 9, 5, 2, 14, 11, 8], by = ['befc5879bdef6798', 'cdbf6997cfbd7877', 'dfeb7768dedc5569', 'ebce8655fcfe9986', 'fcdd9586ebcb8655'];
  var K = [[0, 0x5a827999, 0x6ed9eba1, 0x8f1bbcdc, 0xa953fd4e], [0x50a28be6, 0x5c4dd124, 0x6d703ef3, 0x7a6d76e9, 0]], h = [0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476, 0xc3d2e1f0], w = obPad(m, true);
  function f(j, x, y, z) { return j === 0 ? x ^ y ^ z : j === 1 ? (x & y) | (~x & z) : j === 2 ? (x | ~y) ^ z : j === 3 ? (x & z) | (y & ~z) : x ^ (y | ~z); }
  for (var o = 0; o < w.length; o += 16) {
    var both = [];
    for (var side = 0; side < 2; side++) {
      var a = h[0], b = h[1], c = h[2], d = h[3], e = h[4], at = [], i, x;
      for (i = 0; i < 16; i++) at.push(side ? (9 * i + 5) % 16 : i);
      for (i = 0; i < 80; i++) {
        var j = i >> 4;
        x = (obRol((a + f(side ? 4 - j : j, b, c, d) + w[o + at[i & 15]] + K[side][j]) >>> 0, parseInt(by[j].charAt(at[i & 15]), 16)) + e) >>> 0;
        a = e; e = d; d = obRol(c, 10); c = b; b = x;
        if ((i & 15) === 15) for (x = 0; x < 16; x++) at[x] = rho[at[x]];
      }
      both.push([a, b, c, d, e]);
    }
    var n = [];
    for (i = 0; i < 5; i++) n.push((h[(i + 1) % 5] + both[0][(i + 2) % 5] + both[1][(i + 3) % 5]) >>> 0);
    h = n;
  }
  return obWords(h, true);
}` },
  obHmac: { code: String.raw`function obHmac(hash, block, key, msg) {
  var k = (key.length > block ? hash(key) : key).slice(), i = [], o = [];
  while (k.length < block) k.push(0);
  for (var n = 0; n < block; n++) { i.push(k[n] ^ 0x36); o.push(k[n] ^ 0x5c); }
  return hash(o.concat(hash(i.concat(msg))));
}` },

  // ── 分组加密：返回 { size, enc, dec }，enc、dec 收一个分组、给一个分组 ──
  obAes: { code: String.raw`function obAes(key) {
  function mul(a, b) { var r = 0; for (; b; b >>= 1) { if (b & 1) r ^= a; a = (a << 1) ^ (a & 0x80 ? 0x11b : 0); } return r; }
  var S = [], I = [], M = {}, i, j, p = 1, q = 1;
  S[0] = 0x63; I[0x63] = 0;
  do {
    p = p ^ ((p << 1) & 255) ^ (p & 0x80 ? 0x1b : 0);
    q ^= q << 1; q ^= q << 2; q ^= q << 4; q &= 255; if (q & 0x80) q ^= 0x09;
    var x = q ^ ((q << 1) | (q >> 7)) ^ ((q << 2) | (q >> 6)) ^ ((q << 3) | (q >> 5)) ^ ((q << 4) | (q >> 4));
    S[p] = (x & 255) ^ 0x63; I[S[p]] = p;
  } while (p !== 1);
  [2, 3, 9, 11, 13, 14].forEach(function (k) { M[k] = []; for (var n = 0; n < 256; n++) M[k].push(mul(n, k)); });
  var nk = key.length / 4, nr = nk + 6, w = key.slice(), rcon = 1;
  for (i = nk; i < 4 * (nr + 1); i++) {
    var t = w.slice(4 * i - 4, 4 * i);
    if (i % nk === 0) { t = [S[t[1]] ^ rcon, S[t[2]], S[t[3]], S[t[0]]]; rcon = M[2][rcon]; }
    else if (nk > 6 && i % nk === 4) t = [S[t[0]], S[t[1]], S[t[2]], S[t[3]]];
    for (j = 0; j < 4; j++) w.push(w[4 * (i - nk) + j] ^ t[j]);
  }
  function add(s, r) { for (var n = 0; n < 16; n++) s[n] ^= w[16 * r + n]; }
  function mix(s, a, b, c, d) {
    var o = [];
    for (var n = 0; n < 16; n += 4) for (var r = 0; r < 4; r++) o.push(a[s[n + r]] ^ b[s[n + (r + 1) % 4]] ^ c[s[n + (r + 2) % 4]] ^ d[s[n + (r + 3) % 4]]);
    return o;
  }
  var one = []; for (i = 0; i < 256; i++) one.push(i);
  return {
    size: 16,
    enc: function (b) {
      var s = b.slice(); add(s, 0);
      for (var r = 1; r <= nr; r++) {
        var o = [];
        for (var n = 0; n < 16; n++) o.push(S[s[(n + 4 * (n % 4)) % 16]]);
        s = r < nr ? mix(o, M[2], M[3], one, one) : o;
        add(s, r);
      }
      return s;
    },
    dec: function (b) {
      var s = b.slice(); add(s, nr);
      for (var r = nr - 1; r >= 0; r--) {
        var o = [];
        for (var n = 0; n < 16; n++) o.push(I[s[(n + 16 - 4 * (n % 4)) % 16]]);
        s = o; add(s, r);
        if (r) s = mix(s, M[14], M[11], M[13], M[9]);
      }
      return s;
    }
  };
}` },
  // S 盒改过的 AES：S 由外面给
  obAesBox: { code: String.raw`function obAesBox(key, S) {
  function mul(a, b) { var r = 0; for (; b; b >>= 1) { if (b & 1) r ^= a; a = (a << 1) ^ (a & 0x80 ? 0x11b : 0); } return r; }
  var I = [], M = {}, i, j;
  for (i = 0; i < 256; i++) I[S[i]] = i;
  [2, 3, 9, 11, 13, 14].forEach(function (k) { M[k] = []; for (var n = 0; n < 256; n++) M[k].push(mul(n, k)); });
  var nk = key.length / 4, nr = nk + 6, w = key.slice(), rcon = 1;
  for (i = nk; i < 4 * (nr + 1); i++) {
    var t = w.slice(4 * i - 4, 4 * i);
    if (i % nk === 0) { t = [S[t[1]] ^ rcon, S[t[2]], S[t[3]], S[t[0]]]; rcon = M[2][rcon]; }
    else if (nk > 6 && i % nk === 4) t = [S[t[0]], S[t[1]], S[t[2]], S[t[3]]];
    for (j = 0; j < 4; j++) w.push(w[4 * (i - nk) + j] ^ t[j]);
  }
  function add(s, r) { for (var n = 0; n < 16; n++) s[n] ^= w[16 * r + n]; }
  function mix(s, a, b, c, d) {
    var o = [];
    for (var n = 0; n < 16; n += 4) for (var r = 0; r < 4; r++) o.push(a[s[n + r]] ^ b[s[n + (r + 1) % 4]] ^ c[s[n + (r + 2) % 4]] ^ d[s[n + (r + 3) % 4]]);
    return o;
  }
  var one = []; for (i = 0; i < 256; i++) one.push(i);
  return {
    size: 16,
    enc: function (b) {
      var s = b.slice(); add(s, 0);
      for (var r = 1; r <= nr; r++) {
        var o = [];
        for (var n = 0; n < 16; n++) o.push(S[s[(n + 4 * (n % 4)) % 16]]);
        s = r < nr ? mix(o, M[2], M[3], one, one) : o;
        add(s, r);
      }
      return s;
    },
    dec: function (b) {
      var s = b.slice(); add(s, nr);
      for (var r = nr - 1; r >= 0; r--) {
        var o = [];
        for (var n = 0; n < 16; n++) o.push(I[s[(n + 16 - 4 * (n % 4)) % 16]]);
        s = o; add(s, r);
        if (r) s = mix(s, M[14], M[11], M[13], M[9]);
      }
      return s;
    }
  };
}` },
  obDes: { code: String.raw`function obDes(key) {
  var IP = [${DES_TABLES.ip}], FP = [${DES_TABLES.fp}], P = [${DES_TABLES.p}];
  var C1 = [${DES_TABLES.pc1}];
  var C2 = [${DES_TABLES.pc2}];
  var X = [${DES_TABLES.s.map((b) => '\n    [' + b + ']')}];
  function pick(b, t) { var o = []; for (var i = 0; i < t.length; i++) o.push(b[t[i] - 1]); return o; }
  function bits(b) { var o = []; for (var i = 0; i < b.length; i++) for (var k = 7; k >= 0; k--) o.push((b[i] >> k) & 1); return o; }
  var cd = pick(bits(key), C1), c = cd.slice(0, 28), d = cd.slice(28), sub = [];
  for (var i = 0; i < 16; i++) {
    var n = i < 2 || i === 8 || i === 15 ? 1 : 2;
    c = c.slice(n).concat(c.slice(0, n)); d = d.slice(n).concat(d.slice(0, n));
    sub.push(pick(c.concat(d), C2));
  }
  function run(b, dec) {
    var s = pick(bits(b), IP), l = s.slice(0, 32), r = s.slice(32), i, j;
    for (i = 0; i < 16; i++) {
      var k = sub[dec ? 15 - i : i], f = [];
      for (j = 0; j < 8; j++) {
        var v = 0;
        for (var n = 0; n < 6; n++) v = (v << 1) | (r[(4 * j + n + 31) % 32] ^ k[6 * j + n]);
        v = X[j][((v >> 4) & 2 | v & 1) * 16 + ((v >> 1) & 15)];
        f.push((v >> 3) & 1, (v >> 2) & 1, (v >> 1) & 1, v & 1);
      }
      f = pick(f, P);
      for (j = 0; j < 32; j++) f[j] ^= l[j];
      l = r; r = f;
    }
    s = pick(r.concat(l), FP);
    var out = [];
    for (i = 0; i < 64; i += 8) { var x = 0; for (j = 0; j < 8; j++) x = (x << 1) | s[i + j]; out.push(x); }
    return out;
  }
  return { size: 8, enc: function (b) { return run(b, false); }, dec: function (b) { return run(b, true); } };
}` },
  ob3des: { needs: ['obDes'], code: String.raw`function ob3des(key) {
  var a = obDes(key.slice(0, 8)), b = obDes(key.slice(8, 16)), c = key.length >= 24 ? obDes(key.slice(16, 24)) : a;
  return { size: 8, enc: function (x) { return c.enc(b.dec(a.enc(x))); }, dec: function (x) { return a.dec(b.enc(c.dec(x))); } };
}` },
  obSm4: { needs: ['obUnhex', 'obRol', 'obWords'], code: String.raw`function obSm4(key) {
  var S = obUnhex('${hexOf(SM4_SBOX)}');
  function tau(x) { return ((S[x >>> 24] << 24) | (S[(x >>> 16) & 255] << 16) | (S[(x >>> 8) & 255] << 8) | S[x & 255]) >>> 0; }
  function words(b) { var o = []; for (var i = 0; i < 16; i += 4) o.push(((b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]) >>> 0); return o; }
  var F = [${SM4_FK}], k = words(key), rk = [], i;
  for (i = 0; i < 4; i++) k[i] = (k[i] ^ F[i]) >>> 0;
  for (i = 0; i < 32; i++) {
    var ck = 0;
    for (var j = 0; j < 4; j++) ck = ((ck << 8) | (((4 * i + j) * 7) & 255)) >>> 0;
    var t = tau((k[i + 1] ^ k[i + 2] ^ k[i + 3] ^ ck) >>> 0);
    k.push((k[i] ^ t ^ obRol(t, 13) ^ obRol(t, 23)) >>> 0); rk.push(k[i + 4]);
  }
  function run(b, dec) {
    var x = words(b);
    for (var i = 0; i < 32; i++) {
      var t = tau((x[i + 1] ^ x[i + 2] ^ x[i + 3] ^ rk[dec ? 31 - i : i]) >>> 0);
      x.push((x[i] ^ t ^ obRol(t, 2) ^ obRol(t, 10) ^ obRol(t, 18) ^ obRol(t, 24)) >>> 0);
    }
    return obWords([x[35], x[34], x[33], x[32]], false);
  }
  return { size: 16, enc: function (b) { return run(b, false); }, dec: function (b) { return run(b, true); } };
}` },
  // 按模式解开（不去填充）
  obOpen: { code: String.raw`function obOpen(c, mode, data, iv) {
  var n = c.size, out = [], feed = iv ? iv.slice() : [], i, o;
  if ((mode === 'ECB' || mode === 'CBC') && data.length % n) throw new Error('密文的长度不是 ' + n + ' 的整数倍');
  for (o = 0; o < data.length; o += n) {
    var b = data.slice(o, o + n), x = mode === 'ECB' || mode === 'CBC' ? c.dec(b) : c.enc(feed);
    for (i = 0; i < b.length; i++) out.push(mode === 'ECB' ? x[i] : mode === 'CBC' ? x[i] ^ feed[i] : x[i] ^ b[i]);
    if (mode === 'CBC' || mode === 'CFB') feed = b;
    else if (mode === 'OFB') feed = x;
    else for (i = n - 1; mode === 'CTR' && i >= 0; i--) { feed[i] = (feed[i] + 1) & 255; if (feed[i]) break; }
  }
  return out;
}` },
  // 按模式加密（填充先加好）；密文写成每个字符一个字节的串
  obSeal: { code: String.raw`function obSeal(c, mode, b, iv) {
  var n = c.size, out = '', feed = iv ? iv.slice() : [], i, o;
  if ((mode === 'ECB' || mode === 'CBC') && b.length % n) throw new Error('明文的长度不是 ' + n + ' 的整数倍');
  for (o = 0; o < b.length; o += n) {
    var p = b.slice(o, o + n), k = mode === 'ECB' || mode === 'CBC' ? null : c.enc(feed), x = [];
    for (i = 0; i < p.length; i++) x.push(k ? p[i] ^ k[i] : mode === 'CBC' ? p[i] ^ feed[i] : p[i]);
    if (!k) x = c.enc(x);
    for (i = 0; i < x.length; i++) out += String.fromCharCode(x[i]);
    if (mode === 'CBC' || mode === 'CFB') feed = x;
    else if (mode === 'OFB') feed = k;
    else for (i = n - 1; mode === 'CTR' && i >= 0; i--) { feed[i] = (feed[i] + 1) & 255; if (feed[i]) break; }
  }
  return out;
}` },
  obFill: { code: String.raw`function obFill(b, size, padding) {
  var n = size - b.length % size, out = b.slice(), i;
  if (padding === 'None' || (padding === 'Zero' && n === size)) return out;
  for (i = 1; i <= n; i++) out.push(padding === 'PKCS7' || (padding === 'ANSI X.923' && i === n) ? n : 0);
  return out;
}` },
  obUnpad: { code: String.raw`function obUnpad(b, size, padding) {
  var n = b.length;
  if (padding === 'None' || !n) return b;
  if (padding === 'Zero') { while (n > 0 && b[n - 1] === 0) n--; return b.slice(0, n); }
  var p = b[n - 1];
  if (p < 1 || p > size || p > n) throw new Error('解出来的填充不对：密钥或密文变了');
  return b.slice(0, n - p);
}` },
  obRc4: { code: String.raw`function obRc4(key, data) {
  var s = [], out = [], i, j = 0, t;
  for (i = 0; i < 256; i++) s.push(i);
  for (i = 0; i < 256; i++) { j = (j + s[i] + key[i % key.length]) & 255; t = s[i]; s[i] = s[j]; s[j] = t; }
  i = j = 0;
  for (var n = 0; n < data.length; n++) { i = (i + 1) & 255; j = (j + s[i]) & 255; t = s[i]; s[i] = s[j]; s[j] = t; out.push(data[n] ^ s[(s[i] + s[j]) & 255]); }
  return out;
}` },
  // CryptoJS 的密钥写成口令时：用口令和密文开头的盐算出密钥、IV（OpenSSL 的 EVP_BytesToKey，MD5 一次）
  obEvp: { needs: ['obMd5'], code: String.raw`function obEvp(pass, salt, n) {
  var all = [], prev = [];
  while (all.length < n) { prev = obMd5(prev.concat(pass, salt)); all = all.concat(prev); }
  return all.slice(0, n);
}` },
  // 2026-12-25（zfcg 的 nsssjss）：RSA 公钥加密，PKCS#1 v1.5 填充，每次的随机字节都不同；n、e 是十六进制
  obRsa: { needs: ['obHex', 'obUnhex'], code: String.raw`function obRsa(m, n, e) {
  var N = BigInt('0x' + n), E = BigInt('0x' + e), zero = BigInt(0), one = BigInt(1), two = BigInt(2), r = one, size = Math.ceil(n.length / 2), b = [0, 2];
  if (m.length > size - 11) throw new Error('RSA 的明文太长');
  while (b.length < size - m.length - 1) b.push(1 + Math.floor(Math.random() * 255));
  var x = BigInt('0x' + obHex(b.concat([0], m), false));
  while (E > zero) { if (E % two === one) r = r * x % N; x = x * x % N; E = E / two; }
  var h = r.toString(16);
  while (h.length < size * 2) h = '0' + h;
  return obUnhex(h);
}` },
};

/** 这几个函数和它们用到的，按先用后写排好，拼成一段源码 */
export function runtimeFor(names: Iterable<string>): string {
  const done: string[] = [];
  const add = (n: string): void => {
    if (done.includes(n)) return;
    const p = PIECES[n];
    if (!p) throw new Error('没有这段算法：' + n);
    for (const x of p.needs ?? []) add(x);
    if (!done.includes(n)) done.push(n);
  };
  for (const n of names) add(n);
  return done.map((n) => PIECES[n].code).join('\n');
}
/** 摘要算法对应的函数名、HMAC 用的分组长度 */
export const DIGEST_FN: Record<DigestName, { fn: string; block: number }> = {
  MD5: { fn: 'obMd5', block: 64 }, 'SHA-1': { fn: 'obSha1', block: 64 }, 'SHA-224': { fn: 'obSha224', block: 64 }, 'SHA-256': { fn: 'obSha256', block: 64 },
  'SHA-384': { fn: 'obSha384', block: 128 }, 'SHA-512': { fn: 'obSha512', block: 128 }, SM3: { fn: 'obSm3', block: 64 }, CRC32: { fn: 'obCrc32', block: 0 },
  'SHA3-256': { fn: 'obSha3b256', block: 136 }, 'SHA3-512': { fn: 'obSha3b512', block: 72 }, 'Keccak-256': { fn: 'obKeccak256', block: 136 }, 'Keccak-512': { fn: 'obKeccak512', block: 72 },
  'RIPEMD-160': { fn: 'obRmd160', block: 64 },
};
export const CIPHER_FN: Record<CipherName, string> = { AES: 'obAes', DES: 'obDes', '3DES': 'ob3des', SM4: 'obSm4' };
