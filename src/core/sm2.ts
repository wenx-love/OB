/**
 * 2026-12-05 用户（知网登录：login.cnki.net 的 LoginPo，请求体的 pwd 是 214 个十六进制字符）：「请求体pwd插件分析不出来，你自己去学这些加密」。
 * 用户附的分析：pwd = '04' + sm2.doEncrypt(明文密码, 公钥, 0)，SM2 公钥加密（国密）。面板原来写「不确定」：当摘要重算、
 * 拿脚本里的字面量当对称密钥解（AES / SM4 / 3DES / DES / RC4 试了 7 万多种组合）都对不上——公钥加密本来就解不开。
 *
 * SM2 公钥加密（GB/T 32918.4）：取随机数 k，C1 = k·G（曲线上的点），(x2, y2) = k·公钥，
 *   C3 = SM3(x2 ‖ 明文 ‖ y2)（32 个字节），C2 = 明文 ⊕ KDF(x2 ‖ y2)（和明文一样长；KDF 把 SM3(x2 ‖ y2 ‖ 计数) 一段段接起来）。
 * 密文按 C1 ‖ C3 ‖ C2（现行标准）或 C1 ‖ C2 ‖ C3（旧的排法，sm-crypto 的 cipherMode 0）排；C1 前面常带一个 04（未压缩的点的记号）。
 * 也有按 GM/T 0009 写成 ASN.1（DER）的：SEQUENCE { INTEGER x, INTEGER y, OCTET STRING C3, OCTET STRING C2 }。
 *
 * 能在本地核对的：
 *   1. 只看值（parseSm2Cipher）：C1 的 64 个字节当坐标 (x, y)，要满足 SM2 推荐曲线的方程 y² = x³ + ax + b (mod p)。
 *      随机的 64 个字节碰巧满足的机会约 2^-255：满足的就是 SM2 的密文，明文的字节数 = 总长 - C1 - 32。
 *      C2、C3 谁在前、明文是什么，只看值定不了（C3 是摘要、C2 是异或出来的，都像随机的字节；没有私钥解不开）。
 *   2. 记录加密调用时记到了加密内部的 SM3 调用（verifySm2）：输入是 x2 ‖ 明文 ‖ y2（算 C3 的那次）或以 x2 ‖ y2 开头（KDF 的那次），
 *      (x2, y2) 也在曲线上。用它在本地按标准算 KDF、与 C2 异或得出明文，再算 SM3(x2 ‖ 明文 ‖ y2)：与 C3 一个字节不差，
 *      先后、明文就都定了。
 *   3. 公钥写在哪（sm2KeySpots）：脚本里 128 个（或带 04 的 130 个）十六进制字符、Base64 的公钥（SubjectPublicKeyInfo）里，
 *      是曲线上的点的；它传给了哪个调用（sm2KeyUses）。
 * 常量按 GB/T 32918.5 的推荐曲线（sm2p256v1）。G 在曲线上、n·G 是无穷远点，单元测试里核对。
 *
 * Skill：references/doctrine-index.md「Names do not prove algorithms」——变量叫 RSA_PUBLIC_KEY、脚本叫 jsencrypt.js 都不算数，
 * 结论只靠曲线方程和本地重算。
 */
import * as t from '@babel/types';
import type { NodePath } from '@babel/traverse';
import type { File } from '@babel/types';
import { traverse } from './transforms/_common.js';
import { hexBytes, hexOf, base64Bytes, concatBytes, sm3, type Bytes } from './algo-kit.js';

export const SM2_P = 0xfffffffeffffffffffffffffffffffffffffffff00000000ffffffffffffffffn;
export const SM2_A = 0xfffffffeffffffffffffffffffffffffffffffff00000000fffffffffffffffcn;
export const SM2_B = 0x28e9fa9e9d9f5e344d5a9e4bcf6509a7f39789f515ab8f92ddbcbd414d940e93n;
export const SM2_N = 0xfffffffeffffffffffffffffffffffff7203df6b21c6052b53bbf40939d54123n;
export const SM2_GX = 0x32c4ae2c1f1981195f9904466a39c9948fe30bbff2660be1715a4589334c74c7n;
export const SM2_GY = 0xbc3736a2f4f6779c59bdcee36b692153d0a9877cc62a474002df32e52139f0a0n;

/** (x, y) 在 SM2 推荐曲线上：y² ≡ x³ + ax + b (mod p) */
export function onSm2Curve(x: bigint, y: bigint): boolean {
  if (x < 0n || y < 0n || x >= SM2_P || y >= SM2_P) return false;
  const r = (y * y - (x * x * x + SM2_A * x + SM2_B)) % SM2_P;
  return r === 0n;
}

const big = (b: Bytes): bigint => (b.length ? BigInt('0x' + hexOf(b)) : 0n);
const hex64 = (x: bigint): string => x.toString(16).padStart(64, '0');
/** b 里从 at 开始的 64 个字节当坐标，在曲线上的给出这个点 */
function pointAt(b: Bytes, at: number): { x: bigint; y: bigint } | null {
  if (at < 0 || b.length < at + 64) return null;
  const x = big(b.subarray(at, at + 32)), y = big(b.subarray(at + 32, at + 64));
  return onSm2Curve(x, y) ? { x, y } : null;
}

export interface Sm2Cipher {
  /** 值是怎么写的 */
  encoding: 'hex' | 'Base64';
  /** GM/T 0009 的 ASN.1（DER）写法 */
  der: boolean;
  /** C1 前面多一个 04 */
  prefix04: boolean;
  /** C1 的坐标（各 64 个小写的十六进制字符） */
  x1: string;
  y1: string;
  /** C1 后面的字节：裸写法是 C3 ‖ C2 或 C2 ‖ C3；DER 的按 C3 ‖ C2 排好 */
  tail: Bytes;
  /** 明文的字节数（= tail 的长度 - 32） */
  plainLen: number;
}

/** 一个 DER 的 TLV：标签、内容、下一个从哪开始 */
function readTlv(b: Bytes, at: number): { tag: number; v: Bytes; next: number } | null {
  if (at + 2 > b.length) return null;
  const tag = b[at];
  let len = b[at + 1], hdr = 2;
  if (len & 0x80) {
    const k = len & 0x7f;
    if (k < 1 || k > 3 || at + 2 + k > b.length) return null;
    len = 0;
    for (let i = 0; i < k; i++) len = len * 256 + b[at + 2 + i];
    hdr += k;
  }
  if (at + hdr + len > b.length) return null;
  return { tag, v: b.subarray(at + hdr, at + hdr + len), next: at + hdr + len };
}
/** GM/T 0009：SEQUENCE { INTEGER x, INTEGER y, OCTET STRING C3（32 个字节）, OCTET STRING C2 }，整段正好用完 */
function derCipher(b: Bytes): { x: bigint; y: bigint; c3: Bytes; c2: Bytes } | null {
  const s = readTlv(b, 0);
  if (!s || s.tag !== 0x30 || s.next !== b.length) return null;
  const q = s.v;
  const ix = readTlv(q, 0);
  if (!ix || ix.tag !== 0x02 || ix.v.length > 33) return null;
  const iy = readTlv(q, ix.next);
  if (!iy || iy.tag !== 0x02 || iy.v.length > 33) return null;
  const h = readTlv(q, iy.next);
  if (!h || h.tag !== 0x04 || h.v.length !== 32) return null;
  const c = readTlv(q, h.next);
  if (!c || c.tag !== 0x04 || c.v.length < 1 || c.next !== q.length) return null;
  const x = big(ix.v), y = big(iy.v);
  return onSm2Curve(x, y) ? { x, y, c3: h.v, c2: c.v } : null;
}

/**
 * 请求里的值是不是 SM2 的密文：十六进制或 Base64；裸写法（C1 前面带不带 04 都认）或 GM/T 0009 的 DER。
 * C1 要在曲线上，后面至少还有 33 个字节（32 个字节的 C3 和至少 1 个字节的 C2）。不是返回 null
 */
export function parseSm2Cipher(value: string): Sm2Cipher | null {
  const v = value.trim();
  if (v.length < 128 || v.length > 4_000_000) return null;
  // 先只解开头的一段（141 个字节够看 DER 的头、04 和 C1）：没有曲线上的点的（绝大多数值）不用把整段解开——面板主线程上点字段时就跑
  const isHex = /^[0-9a-fA-F]+$/.test(v);
  const head = (isHex && v.length % 2 === 0 ? hexBytes(v.slice(0, 282)) : null) ?? base64Bytes(v.slice(0, 188).replace(/=+$/, ''));
  if (!head || !(head[0] === 0x30 || pointAt(head, 0) || (head[0] === 0x04 && pointAt(head, 1)))) return null;
  let bytes: Bytes | null = null;
  let encoding: Sm2Cipher['encoding'] = 'hex';
  if (isHex) bytes = hexBytes(v);
  if (!bytes) { bytes = base64Bytes(v); encoding = 'Base64'; }
  if (!bytes || bytes.length < 97) return null;
  if (bytes[0] === 0x30) {
    const d = derCipher(bytes);
    if (d) return { encoding, der: true, prefix04: false, x1: hex64(d.x), y1: hex64(d.y), tail: concatBytes(d.c3, d.c2), plainLen: d.c2.length };
  }
  if (bytes[0] === 0x04 && bytes.length >= 98) {
    const p = pointAt(bytes, 1);
    if (p) return { encoding, der: false, prefix04: true, x1: hex64(p.x), y1: hex64(p.y), tail: bytes.slice(65), plainLen: bytes.length - 97 };
  }
  const p = pointAt(bytes, 0);
  if (p) return { encoding, der: false, prefix04: false, x1: hex64(p.x), y1: hex64(p.y), tail: bytes.slice(64), plainLen: bytes.length - 96 };
  return null;
}

/** SM2 的密钥派生：SM3(z ‖ 计数) 一段段接起来取前 len 个字节，计数是 32 位大端、从 1 开始 */
export function sm2Kdf(z: Bytes, len: number): Bytes {
  const out = new Uint8Array(len);
  for (let ct = 1, at = 0; at < len; ct++, at += 32) {
    const h = sm3(concatBytes(z, new Uint8Array([(ct >>> 24) & 255, (ct >>> 16) & 255, (ct >>> 8) & 255, ct & 255])));
    out.set(h.subarray(0, Math.min(32, len - at)), at);
  }
  return out;
}

export interface Sm2Verified {
  order: 'C1C3C2' | 'C1C2C3';
  plain: Bytes;
  /** k·公钥 的坐标（十六进制） */
  x2: string;
  y2: string;
  /** 记录到的输入是哪一种：x2 ‖ 明文 ‖ y2（算 C3 的那次 SM3），还是以 x2 ‖ y2 开头（KDF 的那次） */
  from: 'c3' | 'kdf';
  /** inputs 里的第几个 */
  index: number;
}
const same = (a: Bytes, b: Bytes): boolean => a.length === b.length && a.every((x, i) => x === b[i]);

/**
 * 拿记录到的字节（十六进制）核对这段密文：哪一段输入里有 (x2, y2)（在曲线上），用它在本地按标准算出明文、C3，
 * 与密文里的 C3 一个字节不差的，先后和明文就定了。都对不上返回 null
 */
export function verifySm2(c: Sm2Cipher, inputs: string[]): Sm2Verified | null {
  const n = c.plainLen;
  const tryPair = (x2: Bytes, y2: Bytes, from: Sm2Verified['from'], index: number, given?: Bytes): Sm2Verified | null => {
    if (!onSm2Curve(big(x2), big(y2))) return null;
    const ks = sm2Kdf(concatBytes(x2, y2), n);
    const orders: Sm2Verified['order'][] = c.der ? ['C1C3C2'] : ['C1C3C2', 'C1C2C3'];
    for (const order of orders) {
      const c3 = order === 'C1C3C2' ? c.tail.subarray(0, 32) : c.tail.subarray(n);
      const c2 = order === 'C1C3C2' ? c.tail.subarray(32) : c.tail.subarray(0, n);
      const m = c2.map((b, i) => b ^ ks[i]);
      if (given && !same(given, m)) continue;
      if (same(sm3(concatBytes(x2, m, y2)), c3)) return { order, plain: m, x2: hexOf(x2), y2: hexOf(y2), from, index };
    }
    return null;
  };
  for (let i = 0; i < inputs.length; i++) {
    const b = hexBytes(inputs[i]);
    if (!b || b.length < 64) continue;
    if (b.length === 64 + n) {
      const r = tryPair(b.subarray(0, 32), b.subarray(32 + n), 'c3', i, b.subarray(32, 32 + n));
      if (r) return r;
    }
    const r = tryPair(b.subarray(0, 32), b.subarray(32, 64), 'kdf', i);
    if (r) return r;
  }
  return null;
}

/** 一段文字是不是十六进制写的 SM2 公钥（128 个字符，或带 04 的 130 个），是的给出 04 ‖ x ‖ y（小写） */
export function sm2PointHex(s: string): string | null {
  const m = /^(?:04)?([0-9a-fA-F]{64})([0-9a-fA-F]{64})$/.exec(s.trim());
  if (!m) return null;
  return onSm2Curve(BigInt('0x' + m[1]), BigInt('0x' + m[2])) ? ('04' + m[1] + m[2]).toLowerCase() : null;
}

export interface Sm2KeySpot {
  start: number;
  end: number;
  /** 04 ‖ x ‖ y（小写的十六进制） */
  key: string;
  /** 十六进制的点；Base64 的公钥（解开后里面有这个点） */
  how: 'hex' | 'der';
}

/** 代码里的 SM2 公钥：十六进制的点（128 个字符，或带 04 的 130 个），Base64 的公钥（PEM 分行写的接起来）。最多 max 处 */
export function sm2KeySpots(code: string, max = 8): Sm2KeySpot[] {
  const out: Sm2KeySpot[] = [];
  const hexRe = /(?<![0-9a-fA-F])(?:04)?[0-9a-fA-F]{128}(?![0-9a-fA-F])/g;
  // 基点 G 也在曲线上：库里把它写成一整串（'04' + Gx + Gy）的不是公钥
  const isG = (x: bigint, y: bigint): boolean => x === SM2_GX && y === SM2_GY;
  for (let m = hexRe.exec(code); m && out.length < max; m = hexRe.exec(code)) {
    const h = m[0].length === 130 ? m[0].slice(2) : m[0];
    const x = BigInt('0x' + h.slice(0, 64)), y = BigInt('0x' + h.slice(64));
    if (onSm2Curve(x, y) && !isG(x, y)) out.push({ start: m.index, end: m.index + m[0].length, key: '04' + h.toLowerCase(), how: 'hex' });
  }
  const b64Re = /[A-Za-z0-9+/]{40,}={0,2}/g;
  for (let m = b64Re.exec(code); m && out.length < max; m = b64Re.exec(code)) {
    // 字符串里的转义（"-----BEGIN PUBLIC KEY-----\nMFkw…"）：这一段从 \n 的 n 开始，n 不是 Base64 的内容，去掉（不去掉后面的 6 位一组全错开，找不到点）
    const esc = m.index > 0 && code[m.index - 1] === '\\' ? 1 : 0;
    const start = m.index + esc;
    // 分行写的 PEM：把紧跟着的几段（中间只隔着 \n、空白、"…" + "…" 的拼接）接起来。
    // 加号只在两个引号之间才算拼接：下一行 Base64 可能就以 + 开头（同 rsa-check 的 modulusSpot，2026-12-05 随机密钥约 5% 找不到）
    let text = m[0].slice(esc), end = m.index + m[0].length;
    for (let k = 0; k < 16; k++) {
      const gap = /^(?:\\[nrt]|\s|["'`]\s*\+\s*["'`])+/.exec(code.slice(end, end + 40));
      if (!gap) break;
      const next = /^[A-Za-z0-9+/]{4,}={0,2}/.exec(code.slice(end + gap[0].length, end + gap[0].length + 200));
      if (!next) break;
      text += next[0];
      end += gap[0].length + next[0].length;
      b64Re.lastIndex = end;
    }
    if (text.length < 88 || text.length > 1024 || /^[0-9a-fA-F]+$/.test(text)) continue;
    const body = text.replace(/=+$/, '');
    const b = base64Bytes(body.length % 4 === 1 ? body.slice(0, -1) : body);
    if (!b) continue;
    for (let i = 0; i + 65 <= b.length; i++) {
      if (b[i] !== 0x04) continue;
      const p = pointAt(b, i + 1);
      if (p && !isG(p.x, p.y)) { out.push({ start, end, key: '04' + hex64(p.x) + hex64(p.y), how: 'der' }); break; }
    }
  }
  return out.sort((a, b) => a.start - b.start);
}

export interface Sm2KeyUse {
  /** 公钥放在哪个名字里（变量名、属性名）；直接写在调用的参数里的是 null */
  name: string | null;
  /** 把它当参数的那个调用在原文里的范围、写法（太长的截断） */
  start: number;
  end: number;
  text: string;
}

/**
 * 这几处公钥（按 sm2KeySpots 给的 start）各自传给了哪些调用：字面量直接是参数的；放进变量、属性里的，看这个名字当参数的调用。
 * 每处最多 3 个
 */
export function sm2KeyUses(ast: File, code: string, starts: number[]): Sm2KeyUse[][] {
  const lits = new Map<number, NodePath<t.StringLiteral | t.TemplateLiteral>>();
  const want = new Set(starts);
  traverse(ast, {
    StringLiteral(p: NodePath<t.StringLiteral>) {
      const s = p.node.start ?? -1;
      // 字面量的范围包着引号：值从 start + 1 开始
      if (want.has(s + 1)) lits.set(s + 1, p);
      else for (const w of want) if (w > s && w < (p.node.end ?? s)) { lits.set(w, p); break; }
    },
    TemplateLiteral(p: NodePath<t.TemplateLiteral>) {
      const s = p.node.start ?? -1;
      for (const w of want) if (w > s && w < (p.node.end ?? s) && !lits.has(w)) { lits.set(w, p); break; }
    },
  } as any);
  const callText = (c: t.Node): string => { const s = code.slice(c.start ?? 0, c.end ?? 0).replace(/\s+/g, ' '); return s.length > 160 ? s.slice(0, 160) + '…' : s; };
  /** p 是哪个调用的参数（中间隔着 + 拼接也算）：那个调用 */
  const callOf = (p: NodePath): t.CallExpression | t.NewExpression | null => {
    let q: NodePath | null = p;
    for (let hop = 0; q && hop < 3; hop++) {
      const par: NodePath | null = q.parentPath;
      if (!par) return null;
      if ((par.isCallExpression() || par.isNewExpression()) && (par.node.arguments as t.Node[]).includes(q.node)) return par.node;
      if (!(par.isBinaryExpression({ operator: '+' }) || par.isSequenceExpression())) return null;
      q = par;
    }
    return null;
  };
  return starts.map((w) => {
    const p = lits.get(w);
    const out: Sm2KeyUse[] = [];
    if (!p) return out;
    const add = (name: string | null, c: t.Node | null): void => {
      if (!c || out.length >= 3 || out.some((x) => x.start === c.start)) return;
      out.push({ name, start: c.start ?? 0, end: c.end ?? 0, text: callText(c) });
    };
    add(null, callOf(p));
    const par = p.parentPath;
    // var K = '04…'、K = '04…'：K 当参数的调用
    let id: string | null = null;
    if (par?.isVariableDeclarator() && t.isIdentifier(par.node.id) && par.node.init === p.node) id = par.node.id.name;
    else if (par?.isAssignmentExpression() && par.node.right === p.node && t.isIdentifier(par.node.left)) id = par.node.left.name;
    if (id) {
      const b = p.scope.getBinding(id);
      for (const r of b?.referencePaths ?? []) add(id, callOf(r));
    }
    // x.publicKey = '04…'、{ publicKey: '04…' }：按属性名找 .publicKey 当参数的调用
    let prop: string | null = null;
    if (par?.isAssignmentExpression() && par.node.right === p.node && t.isMemberExpression(par.node.left)) {
      const k = par.node.left.property;
      prop = !par.node.left.computed && t.isIdentifier(k) ? k.name : t.isStringLiteral(k) ? k.value : null;
    } else if (par?.isObjectProperty() && par.node.value === p.node) {
      const k = par.node.key;
      prop = !par.node.computed && t.isIdentifier(k) ? k.name : t.isStringLiteral(k) ? k.value : null;
    }
    if (prop && out.length < 3) {
      traverse(ast, {
        MemberExpression(q: NodePath<t.MemberExpression>) {
          if (out.length >= 3) { q.stop(); return; }
          const k = q.node.property;
          const name = !q.node.computed && t.isIdentifier(k) ? k.name : t.isStringLiteral(k) ? k.value : null;
          if (name === prop) add(prop, callOf(q));
        },
      } as any);
    }
    return out;
  });
}
