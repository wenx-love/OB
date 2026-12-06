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

// ── SM2 签名（GB/T 32918.2） ──
// 2026-12-06 用户（国家医保局 fuwu.nhsa.gov.cn 的 queryFixedHospital，请求体的 signData 是 88 个字符的 Base64）：
// 「你去看看插件能不能分析出来……如果插件不能分析请改进，记住我要的是所有网站都能分析」。
// signData = Base64(sm2.doSignature(签名原文, 私钥, { hash: true }))，私钥写在脚本里。面板原来写「不确定」：
// 签名带随机数 k，每次都不同，拿参数重算比不上；doSignature 返回的是十六进制的 r ‖ s，页面又换成了 Base64，返回值也比不上。
// 签名只能验：r、s 是这个值里的两个整数，公钥 P 由记录到的私钥算出（d·G）或就是记录到的公钥，
//   t = (r + s) mod n，(x1, y1) = s·G + t·P，(e + x1) mod n = r 就是这把私钥对摘要 e 的签名。
// e 的几种算法：SM3(Z ‖ 消息)（标准的 SM3withSM2，Z = SM3(ENTL ‖ 用户 ID ‖ a ‖ b ‖ Gx ‖ Gy ‖ Px ‖ Py)，用户 ID 默认 "1234567812345678"）、
// SM3(消息)（不带 Z）、消息本身（调用方先算好了摘要，sm-crypto 的 hash: false）。
// 随机的 r、s 碰巧验得过的机会约 1/n（2^-256）：验过了，算法、消息、密钥就都定了。

type Jac = { x: bigint; y: bigint; z: bigint } | null;
const modP = (a: bigint): bigint => { const r = a % SM2_P; return r < 0n ? r + SM2_P : r; };
const modN = (a: bigint): bigint => { const r = a % SM2_N; return r < 0n ? r + SM2_N : r; };
function invMod(a: bigint, m: bigint): bigint {
  let r0 = a % m, r1 = m, x0 = 1n, x1 = 0n;
  if (r0 < 0n) r0 += m;
  while (r1 !== 0n) { const q = r0 / r1; [r0, r1] = [r1, r0 - q * r1]; [x0, x1] = [x1, x0 - q * x1]; }
  return ((x0 % m) + m) % m;
}
/** 雅可比坐标（x = X/Z²，y = Y/Z³）的倍点、点加：中间不求逆，最后换回仿射坐标时求一次 */
function jDbl(P: Jac): Jac {
  if (!P || P.y === 0n) return null;
  const xx = modP(P.x * P.x), yy = modP(P.y * P.y), yyyy = modP(yy * yy), zz = modP(P.z * P.z);
  const s = modP(4n * P.x * yy), m = modP(3n * xx + SM2_A * zz * zz);
  const x = modP(m * m - 2n * s);
  return { x, y: modP(m * (s - x) - 8n * yyyy), z: modP(2n * P.y * P.z) };
}
function jAdd(P: Jac, Q: Jac): Jac {
  if (!P) return Q;
  if (!Q) return P;
  const z1z1 = modP(P.z * P.z), z2z2 = modP(Q.z * Q.z);
  const u1 = modP(P.x * z2z2), u2 = modP(Q.x * z1z1);
  const s1 = modP(P.y * Q.z * z2z2), s2 = modP(Q.y * P.z * z1z1);
  if (u1 === u2) return s1 === s2 ? jDbl(P) : null;
  const h = modP(u2 - u1), r = modP(s2 - s1), hh = modP(h * h), hhh = modP(h * hh), v = modP(u1 * hh);
  const x = modP(r * r - hhh - 2n * v);
  return { x, y: modP(r * (v - x) - s1 * hhh), z: modP(P.z * Q.z * h) };
}
function jMul(k: bigint, P: Jac): Jac {
  let R: Jac = null;
  let Q = P;
  for (let e = k; e > 0n; e >>= 1n) { if (e & 1n) R = jAdd(R, Q); Q = jDbl(Q); }
  return R;
}
function affine(P: Jac): { x: bigint; y: bigint } | null {
  if (!P) return null;
  const zi = invMod(P.z, SM2_P), zi2 = modP(zi * zi);
  return { x: modP(P.x * zi2), y: modP(P.y * zi2 * zi) };
}
const G_JAC: Jac = { x: SM2_GX, y: SM2_GY, z: 1n };
/** k·G（仿射坐标）；无穷远点给 null */
export function sm2MulG(k: bigint): { x: bigint; y: bigint } | null {
  return affine(jMul(modN(k), G_JAC));
}
/** 私钥 d 的公钥 d·G，写成 04 ‖ x ‖ y（小写十六进制） */
export function sm2PublicOf(d: bigint): string | null {
  if (d <= 0n || d >= SM2_N) return null;
  const p = sm2MulG(d);
  return p ? '04' + hex64(p.x) + hex64(p.y) : null;
}
/** 标准的 Z 值：SM3(ENTL ‖ 用户 ID ‖ a ‖ b ‖ Gx ‖ Gy ‖ Px ‖ Py)，ENTL 是用户 ID 的位数（两个字节，大端） */
export function sm2Za(publicKey: string, userId: Bytes): Bytes {
  const bits = userId.length * 8;
  const fixed = hexBytes(hex64(SM2_A) + hex64(SM2_B) + hex64(SM2_GX) + hex64(SM2_GY) + publicKey.slice(-128))!;
  return sm3(concatBytes(new Uint8Array([(bits >>> 8) & 255, bits & 255]), userId, fixed));
}
/** 签名的 r、s：64 个字节接在一起的，或 DER（SEQUENCE { INTEGER r, INTEGER s }）的 */
export function sm2SigOf(b: Bytes): { r: bigint; s: bigint; der: boolean } | null {
  if (b.length === 64) return { r: big(b.subarray(0, 32)), s: big(b.subarray(32)), der: false };
  if (b[0] !== 0x30) return null;
  const seq = readTlv(b, 0);
  if (!seq || seq.tag !== 0x30 || seq.next !== b.length) return null;
  const r = readTlv(seq.v, 0);
  const s = r && readTlv(seq.v, r.next);
  if (!r || !s || r.tag !== 0x02 || s.tag !== 0x02 || s.next !== seq.v.length || r.v.length > 33 || s.v.length > 33) return null;
  return { r: big(r.v), s: big(s.v), der: true };
}
/** r、s 对公钥 P 验签时的 x1（s·G + t·P 的横坐标）：与摘要无关，几种摘要的算法共用 */
function sigX1(r: bigint, s: bigint, P: { x: bigint; y: bigint }): bigint | null {
  if (r <= 0n || r >= SM2_N || s <= 0n || s >= SM2_N) return null;
  const t = modN(r + s);
  if (t === 0n) return null;
  const X = affine(jAdd(jMul(s, G_JAC), jMul(t, { x: P.x, y: P.y, z: 1n })));
  return X ? X.x : null;
}

export interface Sm2SignMatch {
  /** 记录到的哪一次调用（calls 里的 id） */
  id: number;
  /** args 里的下标：消息、密钥 */
  msg: number;
  key: number;
  /** 记录到的是私钥（公钥由它算出）还是公钥 */
  keyKind: 'private' | 'public';
  /** 公钥：04 ‖ x ‖ y */
  publicKey: string;
  /** 摘要：za = SM3(Z ‖ 消息)（标准的）；sm3 = SM3(消息)，不带 Z；raw = 消息本身就是摘要 */
  hash: 'za' | 'sm3' | 'raw';
  /** hash 是 za 时用的用户 ID */
  userId?: string;
  /** 消息按什么换成字节：utf8；hex（消息是十六进制写的字节）；bytes（记录到的就是字节） */
  msgAs: 'utf8' | 'hex' | 'bytes';
  /** 签名是 DER 写的（不是 r ‖ s 接在一起） */
  der: boolean;
}
export const SM2_DEFAULT_USER_ID = '1234567812345678';

/** 一个记录到的值能不能当 SM2 私钥（1 ≤ d < n 的 32 字节整数，十六进制前面可以多一个 00） */
function privateOf(a: { s?: string; h?: string }): bigint | null {
  const h = a.h ?? (a.s !== undefined && /^(?:00)?[0-9a-fA-F]{64}$/.test(a.s.trim()) ? a.s.trim() : null);
  if (!h || !/^(?:00)?[0-9a-fA-F]{64}$/.test(h)) return null;
  const d = BigInt('0x' + h);
  return d > 0n && d < SM2_N ? d : null;
}
/** 一个记录到的值能不能当 SM2 公钥（曲线上的点，十六进制带不带 04 都认） */
function publicOf(a: { s?: string; h?: string }): string | null {
  const t = a.h ?? a.s;
  return t !== undefined && t.length <= 132 ? sm2PointHex(t) : null;
}

/**
 * 这个值是不是记录到的某次调用里的密钥对某个参数做的 SM2 签名（见上面）。calls 按「最可能」排好，验过的第一个就返回；
 * 签名本身、密钥都不当消息。都验不过返回 null
 */
export function sm2SignMatch(value: string, calls: { id: number; args: { s?: string; h?: string }[] }[], maxMs = 3000): Sm2SignMatch | null {
  const v = value.trim();
  const bytes = /^[0-9a-fA-F]+$/.test(v) && v.length % 2 === 0 ? hexBytes(v) : base64Bytes(v.replace(/-/g, '+').replace(/_/g, '/').replace(/=+$/, ''));
  if (!bytes) return null;
  const sig = sm2SigOf(bytes);
  if (!sig) return null;
  const t0 = Date.now();
  const pubOfPriv = new Map<bigint, string | null>();
  const x1Of = new Map<string, bigint | null>();
  const defaultId = new TextEncoder().encode(SM2_DEFAULT_USER_ID);
  for (const c of calls) {
    if (Date.now() - t0 > maxMs) break;
    const args = c.args.slice(0, 16);
    const keys: { i: number; kind: Sm2SignMatch['keyKind']; pub: string }[] = [];
    args.forEach((a, i) => {
      const d = privateOf(a);
      if (d !== null) {
        if (!pubOfPriv.has(d)) pubOfPriv.set(d, sm2PublicOf(d));
        const pub = pubOfPriv.get(d);
        if (pub) keys.push({ i, kind: 'private', pub });
      }
      const pub = publicOf(a);
      if (pub) keys.push({ i, kind: 'public', pub });
    });
    if (!keys.length) continue;
    for (const k of keys) {
      if (!x1Of.has(k.pub)) x1Of.set(k.pub, sigX1(sig.r, sig.s, { x: BigInt('0x' + k.pub.slice(2, 66)), y: BigInt('0x' + k.pub.slice(66)) }));
      const x1 = x1Of.get(k.pub);
      if (x1 === null || x1 === undefined) continue;
      const ok = (e: Bytes): boolean => modN(big(e) + x1) === sig.r;
      // 用户 ID：默认的，和这次调用里像用户 ID 的短字符串
      const ids: Bytes[] = [defaultId, ...args.filter((a, i) => i !== k.i && a.s !== undefined && a.s.length > 0 && a.s.length <= 64 && a.s !== SM2_DEFAULT_USER_ID).map((a) => new TextEncoder().encode(a.s!))];
      for (let mi = 0; mi < args.length; mi++) {
        const a = args[mi];
        if (mi === k.i || keys.some((x) => x.i === mi)) continue;
        const forms: { b: Bytes; as: Sm2SignMatch['msgAs'] }[] = [];
        if (a.h !== undefined) { const b = hexBytes(a.h); if (b) forms.push({ b, as: 'bytes' }); }
        else if (a.s !== undefined) {
          if (a.s.length > 1_000_000) continue;
          forms.push({ b: new TextEncoder().encode(a.s), as: 'utf8' });
          if (/^[0-9a-fA-F]+$/.test(a.s) && a.s.length % 2 === 0) { const b = hexBytes(a.s); if (b) forms.push({ b, as: 'hex' }); }
        }
        for (const fm of forms) {
          // 签名的值本身当消息的不算（验签那一次的参数里有签名）
          if (fm.b.length === bytes.length && fm.b.every((x, j) => x === bytes[j])) continue;
          for (let u = 0; u < ids.length; u++) {
            if (ok(sm3(concatBytes(sm2Za(k.pub, ids[u]), fm.b)))) return { id: c.id, msg: mi, key: k.i, keyKind: k.kind, publicKey: k.pub, hash: 'za', userId: new TextDecoder().decode(ids[u]), msgAs: fm.as, der: sig.der };
          }
          if (ok(sm3(fm.b))) return { id: c.id, msg: mi, key: k.i, keyKind: k.kind, publicKey: k.pub, hash: 'sm3', msgAs: fm.as, der: sig.der };
          if (ok(fm.b)) return { id: c.id, msg: mi, key: k.i, keyKind: k.kind, publicKey: k.pub, hash: 'raw', msgAs: fm.as, der: sig.der };
        }
      }
    }
  }
  return null;
}
