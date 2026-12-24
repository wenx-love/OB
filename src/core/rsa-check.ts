/**
 * 2026-12-05 用户（login.10086.cn 邮箱登录，account / password 是 344 个字符的 Base64、256 字节）：
 * 「已经触发3次了，还是不确定」。页面是 new JSEncrypt().setPublicKey(…).encrypt(x)：RSA 公钥加密。
 *
 * RSA 的填充里有随机字节，同样的明文每次的密文都不同：拿明文重算不出线上的值，手里也没有私钥去解。
 * 能在本地核对的是它的数学核心——模幂：密文 = 底数^e mod n。记录加密调用时把模幂函数（modPow、modPowInt、powMod……）
 * 的底数、指数、模、返回值（都是大整数）读回来，在这里：
 *   1. 用大整数重算 底数^e mod n，要与记录到的返回值相同——这次调用确实是模幂，三个数谁是谁也就定了；
 *   2. 请求里的值（十六进制 / Base64）当整数看要等于这个返回值——这个值就是这次模幂的结果；
 *   3. 把底数按模的字节数写开，按填充格式拆：
 *        00 02 ‖ 至少 8 个非零字节 ‖ 00 ‖ 明文         PKCS#1 v1.5 加密填充
 *        00 01 ‖ FF…FF ‖ 00 ‖ 内容                     PKCS#1 v1.5 签名填充（内容是 DigestInfo 的写出摘要算法）
 *        00 ‖ 掩过的种子 ‖ 掩过的数据块                 OAEP：用 MGF1 解开，数据块开头要是空标签的摘要（SHA-1 / SHA-256 都试）
 *        底数直接就是明文的字节                         没有填充
 *      都对不上的：模幂是确定的，填充写不确定。
 * 页面改过的地方（指数不是 65537、明文倒过来放、不按标准填充）都落在这三步的结果里，照实写出来。
 */
import * as t from '@babel/types';
import type { NodePath } from '@babel/traverse';
import type { File } from '@babel/types';
import { traverseWhere } from './quick-walk.js';
import { hexBytes, hexOf, base64Bytes, utf8Text, sha1, sha256, type Bytes } from './algo-kit.js';

// ── 脚本里的模幂函数 ──

/** 名字是模幂的函数：jsbn / JSEncrypt / forge 的 modPow、modPowInt，RSA.js 的 biPowMod、powMod，sjcl 的 powermod，各种 modExp、expMod、powm */
const MODPOW_NAME = /^(?:bn|bi|big|n|_)?_?(?:mod_?pow(?:_?int)?|pow(?:er)?_?mod|mod_?exp|exp_?mod|powm)$/i;

export interface ModPowEntry {
  label: string;
  kind: 'named';
  what: 'modpow';
  bodyStart: number;
  start: number;
  end: number;
}

/**
 * 脚本里的模幂函数：函数自己叫这个名字（function modPow、modPow: function、X.prototype.modPow = function），
 * 或者名字被压缩了、但脚本里把它赋给了叫这个名字的属性（function F(t,e){…} … X.prototype.modPowInt = F）
 */
export function modPowEntries(ast: File): ModPowEntry[] {
  const out: ModPowEntry[] = [];
  const seen = new Set<number>();
  const add = (fn: t.Function, label: string): void => {
    if (fn.start == null || fn.end == null || seen.has(fn.start) || fn.params.length < 1 || fn.params.length > 4) return;
    const body = fn.body;
    if (!t.isBlockStatement(body) || body.start == null) return;
    seen.add(fn.start);
    out.push({ label, kind: 'named', what: 'modpow', bodyStart: body.start + 1, start: fn.start, end: fn.end });
  };
  const keyName = (k: t.Node, computed: boolean): string | null => (!computed && t.isIdentifier(k) ? k.name : t.isStringLiteral(k) ? k.value : null);
  /** 赋给叫 name 的属性的那个值：是函数就是它；是名字就找它绑定的函数 */
  const published = (name: string, value: NodePath<t.Node>): void => {
    if (!MODPOW_NAME.test(name)) return;
    if (value.isFunction()) { add(value.node, '函数 ' + name); return; }
    if (!value.isIdentifier()) return;
    const b = value.scope.getBinding(value.node.name);
    const d = b?.path;
    if (!b || !d || !b.constant) return;
    if (d.isFunctionDeclaration()) add(d.node, '函数 ' + value.node.name + '（对外叫 ' + name + '）');
    else if (d.isVariableDeclarator()) { const init = d.get('init'); if (!Array.isArray(init) && init.isFunction()) add(init.node, '函数 ' + value.node.name + '（对外叫 ' + name + '）'); }
  };
  const like = (name: string | null): boolean => !!name && MODPOW_NAME.test(name);
  const wanted = (n: any): boolean => n.type === 'FunctionDeclaration' || n.type === 'VariableDeclarator' ? t.isIdentifier(n.id) && like(n.id.name)
    : n.type === 'AssignmentExpression' ? like(t.isMemberExpression(n.left) ? keyName(n.left.property, n.left.computed) : t.isIdentifier(n.left) ? n.left.name : null)
    : (n.type === 'ObjectProperty' || n.type === 'ObjectMethod' || n.type === 'ClassMethod') && like(keyName(n.key, n.computed));
  traverseWhere(ast, wanted, {
    FunctionDeclaration(p: NodePath<t.FunctionDeclaration>) { if (p.node.id && MODPOW_NAME.test(p.node.id.name)) add(p.node, '函数 ' + p.node.id.name); },
    VariableDeclarator(p: NodePath<t.VariableDeclarator>) { if (t.isIdentifier(p.node.id)) { const init = p.get('init'); if (!Array.isArray(init) && init.node) published(p.node.id.name, init as NodePath<t.Node>); } },
    AssignmentExpression(p: NodePath<t.AssignmentExpression>) {
      const l = p.node.left;
      const name = t.isMemberExpression(l) ? keyName(l.property, l.computed) : t.isIdentifier(l) ? l.name : null;
      if (name) published(name, p.get('right') as unknown as NodePath<t.Node>);
    },
    ObjectProperty(p: NodePath<t.ObjectProperty>) { const name = keyName(p.node.key, p.node.computed); if (name) published(name, p.get('value') as unknown as NodePath<t.Node>); },
    ObjectMethod(p: NodePath<t.ObjectMethod>) { const name = keyName(p.node.key, p.node.computed); if (name && MODPOW_NAME.test(name)) add(p.node, '函数 ' + name); },
    ClassMethod(p: NodePath<t.ClassMethod>) { const name = keyName(p.node.key, p.node.computed); if (name && MODPOW_NAME.test(name)) add(p.node, '函数 ' + name); },
  } as any);
  return out.sort((a, b) => a.start - b.start);
}

// ── 核对 ──

export interface BigCall {
  id: number;
  /** 这次调用里读到的大整数（参数、this、this 里的字段），十六进制 */
  nums: { name: string; hex: string }[];
  /** 返回的大整数，十六进制 */
  ret: string;
}

export type RsaPadding =
  /** 00 02 ‖ 非零随机字节 ‖ 00 ‖ 明文 */
  | { kind: 'pkcs1-enc'; random: number }
  /** 00 01 ‖ FF…FF ‖ 00 ‖ 内容；内容是 DigestInfo 的写出摘要算法 */
  | { kind: 'pkcs1-sig'; fill: number; digest: string | null }
  /** OAEP，标签为空；hash 是掩码和标签用的摘要 */
  | { kind: 'oaep'; hash: 'SHA-1' | 'SHA-256' }
  /** 底数就是明文的字节 */
  | { kind: 'none' }
  /** 对不上已知的填充 */
  | { kind: 'unknown' };

export interface RsaVerdict {
  id: number;
  /** 模的位数 */
  bits: number;
  /** 模、指数（十六进制，不带前面的 0） */
  n: string;
  e: string;
  /** 这三个数在记录里叫什么 */
  names: { base: string; e: string; n: string };
  /** 请求里的值是怎么写的 */
  output: '十六进制' | 'Base64';
  padding: RsaPadding;
  /** 填充里面的内容（明文；签名填充是摘要）：读得通的是文本，否则十六进制 */
  text: string | null;
  hex: string;
  /** 明文在填充里是倒过来放的 */
  reversed: boolean;
}

const big = (hex: string): bigint | null => (/^[0-9a-f]+$/i.test(hex) ? BigInt('0x' + hex) : null);

export function modPow(base: bigint, exp: bigint, mod: bigint): bigint {
  if (mod <= 1n) return 0n;
  let r = 1n, b = base % mod, e = exp;
  while (e > 0n) {
    if (e & 1n) r = (r * b) % mod;
    e >>= 1n;
    if (e > 0n) b = (b * b) % mod;
  }
  return r;
}

const toBytes = (x: bigint, len: number): Bytes => {
  const h = x.toString(16).padStart(len * 2, '0');
  return hexBytes(h.length % 2 ? '0' + h : h) ?? new Uint8Array(0);
};
const xor = (a: Bytes, b: Bytes): Bytes => a.map((x, i) => x ^ b[i]);
function mgf1(hash: (m: Bytes) => Bytes, seed: Bytes, len: number): Bytes {
  const out = new Uint8Array(len);
  let at = 0;
  for (let c = 0; at < len; c++) {
    const block = new Uint8Array(seed.length + 4);
    block.set(seed);
    block.set([c >>> 24, (c >>> 16) & 255, (c >>> 8) & 255, c & 255], seed.length);
    const h = hash(block);
    out.set(h.subarray(0, Math.min(h.length, len - at)), at);
    at += h.length;
  }
  return out;
}
/** DigestInfo 的开头（到摘要之前）：摘要算法 */
const DIGEST_INFO: [string, string][] = [
  ['MD5', '3020300c06082a864886f70d020505000410'],
  ['SHA-1', '3021300906052b0e03021a05000414'],
  ['SHA-224', '302d300d06096086480165030402040500041c'],
  ['SHA-256', '3031300d060960864801650304020105000420'],
  ['SHA-384', '3041300d060960864801650304020205000430'],
  ['SHA-512', '3051300d060960864801650304020305000440'],
];
/** 读得通的文本：能按 UTF-8 解开，没有控制字符 */
const readable = (b: Bytes): string | null => {
  if (!b.length) return null;
  const s = utf8Text(b);
  // eslint-disable-next-line no-control-regex
  return s !== null && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f�]/.test(s) ? s : null;
};

/** 把底数按 k 个字节写开，按填充格式拆出里面的内容 */
export function splitPadding(base: bigint, k: number): { padding: RsaPadding; body: Bytes } {
  const em = toBytes(base, k);
  // OAEP 先核对（标签的摘要对得上才算，碰巧对上的可能是 2^-160）：它的块第二个字节碰巧是 02、后面又有 00 时，会被下面的 PKCS#1 v1.5 认走
  if (em.length === k && em[0] === 0) {
    for (const [name, hash, size] of [['SHA-1', sha1, 20], ['SHA-256', sha256, 32]] as const) {
      if (k < 2 * size + 2) continue;
      const maskedSeed = em.subarray(1, 1 + size), maskedDb = em.subarray(1 + size);
      const seed = xor(maskedSeed, mgf1(hash, maskedDb, size));
      const db = xor(maskedDb, mgf1(hash, seed, maskedDb.length));
      if (hexOf(db.subarray(0, size)) !== hexOf(hash(new Uint8Array(0)))) continue;
      let i = size;
      while (i < db.length && db[i] === 0) i++;
      if (i < db.length && db[i] === 1) return { padding: { kind: 'oaep', hash: name }, body: db.subarray(i + 1) };
    }
  }
  if (em.length === k && em[0] === 0 && em[1] === 2) {
    const z = em.indexOf(0, 2);
    if (z >= 10) return { padding: { kind: 'pkcs1-enc', random: z - 2 }, body: em.subarray(z + 1) };
  }
  if (em.length === k && em[0] === 0 && em[1] === 1) {
    let i = 2;
    while (i < em.length && em[i] === 0xff) i++;
    if (i >= 10 && em[i] === 0) {
      const body = em.subarray(i + 1);
      const h = hexOf(body);
      const d = DIGEST_INFO.find(([, pre]) => h.startsWith(pre));
      return { padding: { kind: 'pkcs1-sig', fill: i - 2, digest: d ? d[0] : null }, body: d ? body.subarray(d[1].length / 2) : body };
    }
  }
  // 没有填充：底数（不补 0）就是明文的字节
  const raw = toBytes(base, 0);
  if (readable(raw) !== null && raw.length >= 1) return { padding: { kind: 'none' }, body: raw };
  return { padding: { kind: 'unknown' }, body: em };
}

/** 请求里的值当整数看：十六进制、Base64（连同 URL 安全的写法） */
function valueInts(value: string): { x: bigint; output: RsaVerdict['output'] }[] {
  const out: { x: bigint; output: RsaVerdict['output'] }[] = [];
  const v = value.trim();
  if (v.length < 16) return out;
  if (/^[0-9a-f]+$/i.test(v)) out.push({ x: BigInt('0x' + v), output: '十六进制' });
  const b = base64Bytes(v);
  if (b && b.length >= 8 && !/^[0-9a-f]+$/i.test(v)) out.push({ x: BigInt('0x' + (hexOf(b) || '0')), output: 'Base64' });
  return out;
}

/**
 * 记录到的模幂调用里，哪一次的返回值就是请求里的这个值：重算核对过的才算。
 * 三个数谁是底数、指数、模：模比返回值和底数都大；剩下的两个各当一次底数，重算对得上的那种就是。
 * texts：同一次记录里读到的字符串（外面那层加密函数收到的参数……）。2026-12-07 网易云音乐：RSA.js 的 encryptedString 把 16 个字符
 * 按「低字节在前」拼成底数，倒过来的字节（9Jn0…）和原来的（Jhc9…）都读得通；记录里有其中一个方向的，就按那个方向
 */
export function matchModPow(value: string, calls: BigCall[], maxMs = 1500, texts: string[] = []): RsaVerdict | null {
  const known = new Set(texts);
  const ints = valueInts(value);
  if (!ints.length) return null;
  const began = Date.now();
  for (const c of calls) {
    const out = big(c.ret);
    if (out === null) continue;
    const hit = ints.find((i) => i.x === out);
    if (!hit) continue;
    const nums = c.nums.map((n) => ({ name: n.name, x: big(n.hex) })).filter((n): n is { name: string; x: bigint } => n.x !== null);
    for (const n of nums) {
      if (n.x <= out || n.x < 1n << 255n) continue;
      const rest = nums.filter((m) => m !== n && m.x < n.x);
      for (const b of rest) for (const e of rest) {
        if (b === e || e.x < 2n) continue;
        if (Date.now() - began > maxMs) return null;
        if (modPow(b.x, e.x, n.x) !== out) continue;
        const bits = n.x.toString(2).length;
        const k = (bits + 7) >> 3;
        const sp = splitPadding(b.x, k);
        let body = sp.body, reversed = false;
        // 明文倒过来放的（有的页面自己写的 RSA）：正着读不通、倒过来读得通；两个方向都读得通时，按记录里出现过的那个方向
        if (sp.padding.kind !== 'unknown' && sp.padding.kind !== 'pkcs1-sig') {
          const r = body.slice().reverse();
          const fwd = readable(body), rev = readable(r);
          if (rev !== null && (fwd === null || (known.has(rev) && !known.has(fwd)))) { body = r; reversed = true; }
        }
        return { id: c.id, bits, n: n.x.toString(16), e: e.x.toString(16), names: { base: b.name, e: e.name, n: n.name }, output: hit.output, padding: sp.padding, text: sp.padding.kind === 'unknown' ? null : readable(body), hex: hexOf(body), reversed };
      }
    }
  }
  return null;
}

// ── 解密方向：记录到的模幂调用就是私钥运算 ──

export interface RsaCallDecrypt {
  /** 用到的模幂调用（CRT 是两次） */
  ids: number[];
  /** 模的位数（CRT：两个模相乘） */
  bits: number;
  /** 分成两次模幂算的（中国剩余定理：模是两个素数 p、q） */
  crt: boolean;
  /** 密文是怎么写的 */
  input: '十六进制' | 'Base64';
  padding: RsaPadding;
  /** 去掉填充后的内容：读得通的是文本，否则十六进制 */
  text: string | null;
  hex: string;
  /** 那几次模幂用的模和指数：一次的是 [n, d]，两次的是 [p, dp]、[q, dq] */
  used: { m: bigint; e: bigint }[];
}

export function modInverse(a: bigint, m: bigint): bigint | null {
  let [r0, r1] = [((a % m) + m) % m, m];
  let [s0, s1] = [1n, 0n];
  while (r1 !== 0n) {
    const q = r0 / r1;
    [r0, r1] = [r1, r0 - q * r1];
    [s0, s1] = [s1, s0 - q * s1];
  }
  return r0 === 1n ? ((s0 % m) + m) % m : null;
}

/**
 * 这个值是 RSA 密文，记录到的模幂调用把它解开了：把密文当整数，用记录到的指数和模在本地重算，结果等于那次调用的返回值才算。
 * 一次模幂（模和密文一样长）：返回值就是填充块。两次模幂（模是 p、q，各是一半长）：按中国剩余定理合起来才是填充块。
 * 填充认不出的不算（合错了的、不是这段密文的都会落在这里）
 */
export function decryptByModPow(value: string, calls: BigCall[], maxMs = 1500): RsaCallDecrypt | null {
  const ints = valueInts(value);
  if (!ints.length) return null;
  const began = Date.now();
  const late = (): boolean => Date.now() - began > maxMs;
  for (const { x: c, output } of ints) {
    const cBits = c.toString(2).length;
    const parts: { id: number; p: bigint; e: bigint; m: bigint }[] = [];
    for (const call of calls) {
      const out = big(call.ret);
      if (out === null) continue;
      const nums = call.nums.map((n) => big(n.hex)).filter((n): n is bigint => n !== null);
      for (const n of new Set(nums)) {
        if (n <= out || n < 1n << 127n) continue;
        const nBits = n.toString(2).length;
        // 模和密文一样长（密文比模小），或大约是一半长（CRT）
        const whole = n > c && nBits - cBits <= 16;
        const half = n < c && Math.abs(nBits * 2 - cBits) <= 24;
        if (!whole && !half) continue;
        for (const e of new Set(nums)) {
          if (e === n || e < 2n || e >= n) continue;
          if (late()) return null;
          if (modPow(c % n, e, n) !== out) continue;
          if (whole) {
            const k = (nBits + 7) >> 3;
            const sp = splitPadding(out, k);
            if (sp.padding.kind === 'unknown') continue;
            return { ids: [call.id], bits: nBits, crt: false, input: output, padding: sp.padding, text: readable(sp.body), hex: hexOf(sp.body), used: [{ m: n, e }] };
          }
          if (!parts.some((x) => x.p === n)) parts.push({ id: call.id, p: n, e, m: out });
          break;
        }
      }
    }
    for (const a of parts) for (const b of parts) {
      if (a === b || a.p <= b.p) continue;
      const n = a.p * b.p;
      if (n <= c) continue;
      const nBits = n.toString(2).length;
      if (nBits - cBits > 16) continue;
      const qInv = modInverse(b.p, a.p);
      if (qInv === null) continue;
      // m ≡ a.m (mod p)、m ≡ b.m (mod q)
      const h = ((((a.m - b.m) * qInv) % a.p) + a.p) % a.p;
      const m = b.m + h * b.p;
      const sp = splitPadding(m, (nBits + 7) >> 3);
      if (sp.padding.kind === 'unknown') continue;
      return { ids: [a.id, b.id].sort((x, y) => x - y), bits: nBits, crt: true, input: output, padding: sp.padding, text: readable(sp.body), hex: hexOf(sp.body), used: [{ m: a.p, e: a.e }, { m: b.p, e: b.e }] };
    }
  }
  return null;
}

// ── 公钥写在哪 ──

/**
 * 模写在代码的哪个字面量里：字面量按 Base64 解开（DER / PEM 的公钥）里面有模的字节，或者字面量里直接有模的十六进制。
 * 返回字面量的位置；找不到返回 null
 */
export function modulusSpot(code: string, nHex: string): { start: number; end: number; how: 'der' | 'hex' } | null {
  const n = nHex.toLowerCase().replace(/^0+/, '');
  if (n.length < 64) return null;
  const lower = code.length <= 8_000_000 ? code.toLowerCase() : '';
  const at = lower ? lower.indexOf(n) : -1;
  if (at >= 0) return { start: at, end: at + n.length, how: 'hex' };
  // 够长的 Base64 字面量（PEM 的换行写成 \n、分几行拼的都算一段一段地看）
  const re = /[A-Za-z0-9+/_-]{64,}={0,2}/g;
  const want = n.length % 2 ? '0' + n : n;
  for (let m = re.exec(code); m; m = re.exec(code)) {
    // 分行写的 PEM：把紧跟着的几段（中间只隔着 \n、引号、加号、空白）接起来
    let text = m[0], end = m.index + m[0].length;
    for (let k = 0; k < 64; k++) {
      // 两段之间：写成 \n、\r 的换行和空白，或者「引号 + 引号」。加号只在两个引号之间才算拼接——
      // Base64 里本来就有加号，下一段以加号开头时不能把它当拼接符吃掉（吃掉一个字符，后面全错位，公钥就认不出来）
      const gap = /^(?:(?:\\n|\\r|\s)+|["'`]\s*\+\s*["'`])+/.exec(code.slice(end, end + 40));
      if (!gap) break;
      const next = /^[A-Za-z0-9+/_-]{4,}={0,2}/.exec(code.slice(end + gap[0].length, end + gap[0].length + 200));
      if (!next) break;
      text += next[0];
      end += gap[0].length + next[0].length;
      re.lastIndex = end;
    }
    const body = text.replace(/=+$/, '');
    const b = base64Bytes(body.length % 4 === 1 ? body.slice(0, -1) : body);
    if (b && hexOf(b).includes(want)) return { start: m.index, end, how: 'der' };
  }
  return null;
}
