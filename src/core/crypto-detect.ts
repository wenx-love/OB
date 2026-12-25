/**
 * 2026-12-02 路线第 3 项（docs/ROADMAP.md）：加密算法识别加强。
 *
 * Skill：references/crypto-patterns.md「Fast recognition checklist」「Modified standard algorithms: verify magic constants」
 * 「Fixed-input validation loop」；references/jsvmp-analysis-playbook.md「Algorithm fingerprint table」。
 *   - 按输出形状推测算法（32 位十六进制 → MD5……），只是推测；
 *   - 核对实现里的魔数：MD5 轮常量、SHA 初始值与轮常量、SM3 / SM4、CRC32、FNV、MurmurHash3、TEA、ChaCha、AES S 盒、HMAC 填充、Base64 字母表。
 *     长得像标准算法、但有常量和标准差一点（差几个比特、差得很小）时，标出改过的常量——这种实现用标准库算不出同样的结果；
 *   - 名字像标准摘要的函数（md5、hex_sha1、CryptoJS.MD5……）：面板在页面里用固定输入 "abc" 只读调用一次，与标准结果比（standardVectorMatch）。
 * 常量表按定义算出来（正弦、平方根与立方根的小数部分、GF(2^8) 求逆、CRC 多项式），不手抄。
 */
import * as t from '@babel/types';
import type { NodePath } from '@babel/traverse';
import type { File } from '@babel/types';
import { isSbox } from './algo-kit.js';
import { traverseLight, traverseWhere } from './quick-walk.js';

// ── 常量表（按定义算） ──

const PRIMES = (() => { const out: number[] = []; for (let n = 2; out.length < 80; n++) if (out.every((p) => n % p !== 0)) out.push(n); return out; })();
function iroot(x: bigint, k: 2n | 3n): bigint {
  // 整数 k 次方根（向下取整），牛顿迭代。要从不小于真值的地方开始，才会一路下降、停在真值上。
  // 2026-12-04 实测：浮点估计只有 53 位准，64 位精度的根有 67 位；原来直接从估计值开始，估计偏小时第一步就停，
  // 再靠下面的 r++ 一个一个数上去（每个常量上万次大整数乘方）——这张表在模块加载时算，面板打开后的 1.9 秒里有 1.7 秒花在这里，
  // 这段时间按钮点了没有反应。估计值相对误差不到 2^-50，加上 2^-40 就保证不小于真值，之后两三步收敛
  let r = BigInt(Math.floor(Number(x) ** (1 / Number(k))));
  if (r < 1n) r = 1n;
  r += (r >> 40n) + 2n;
  for (;;) {
    const next = ((k - 1n) * r + x / r ** (k - 1n)) / k;
    if (next >= r) break;
    r = next;
  }
  while ((r + 1n) ** k <= x) r++;
  while (r ** k > x) r--;
  return r;
}
const M32 = 0xffffffffn;
/** p 的 k 次方根小数部分的前 bits 位 */
const fracRoot = (p: number, k: 2n | 3n, bits: number): bigint => iroot(BigInt(p) << (BigInt(bits) * k), k) & ((1n << BigInt(bits)) - 1n);

const MD5_T = Array.from({ length: 64 }, (_, i) => Math.floor(Math.abs(Math.sin(i + 1)) * 2 ** 32) >>> 0);
const MD5_INIT = [0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476];
const SHA1_INIT = [...MD5_INIT, 0xc3d2e1f0];
const SHA1_K = [0x5a827999, 0x6ed9eba1, 0x8f1bbcdc, 0xca62c1d6];
const SHA256_INIT = PRIMES.slice(0, 8).map((p) => Number(fracRoot(p, 2n, 32)));
const SHA256_K = PRIMES.slice(0, 64).map((p) => Number(fracRoot(p, 3n, 32)));
const SHA224_INIT = PRIMES.slice(8, 16).map((p) => Number(fracRoot(p, 2n, 64) & M32));
const SHA512_INIT_LO = PRIMES.slice(0, 8).map((p) => Number(fracRoot(p, 2n, 64) & M32));
const SHA512_K_LO = PRIMES.slice(0, 80).map((p) => Number(fracRoot(p, 3n, 64) & M32));
const SM3_IV = [0x7380166f, 0x4914b2b9, 0x172442d7, 0xda8a0600, 0xa96f30bc, 0x163138aa, 0xe38dee4d, 0xb0fb0e4e];
const SM3_T = [0x79cc4519, 0x7a879d8a];
const SM4_FK = [0xa3b1bac6, 0x56aa3350, 0x677d9197, 0xb27022dc];
const SM4_CK = Array.from({ length: 32 }, (_, i) => [0, 1, 2, 3].reduce((w, j) => ((w << 8) | (((4 * i + j) * 7) & 0xff)) >>> 0, 0));
const RIPEMD160_K = [0x50a28be6, 0x5c4dd124, 0x6d703ef3, 0x7a6d76e9, 0x8f1bbcdc, 0xa953fd4e];
const MURMUR3 = [0xcc9e2d51, 0x1b873593, 0xe6546b64, 0x85ebca6b, 0xc2b2ae35];
const CHACHA = [0x61707865, 0x3320646e, 0x79622d32, 0x6b206574];
const SHA512_INIT_64 = PRIMES.slice(0, 8).map((p) => fracRoot(p, 2n, 64)), SHA384_INIT_64 = PRIMES.slice(8, 16).map((p) => fracRoot(p, 2n, 64)), SHA512_K_64 = PRIMES.slice(0, 80).map((p) => fracRoot(p, 3n, 64));
/** Keccak 的 24 个轮常量（64 位）：线性反馈移位寄存器一位一位生成 */
const KECCAK_RC = (() => { let r = 1; return Array.from({ length: 24 }, () => { let c = 0n; for (let j = 0; j < 7; j++) { r = ((r << 1) ^ ((r >> 7) * 0x71)) & 0xff; if (r & 2) c |= 1n << BigInt((1 << j) - 1); } return c; }); })();
/** 低 32 位里认得出来的（1、0x80 这些太常见，不算） */
const KECCAK_LO = [...new Set(KECCAK_RC.map((v) => Number(v & M32)))].filter((v) => v >= 0x8000);
const XXH32 = [0x9e3779b1, 0x85ebca77, 0xc2b2ae3d, 0x27d4eb2f, 0x165667b1];
const CRC32_TABLE = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? (0xedb88320 ^ (c >>> 1)) >>> 0 : c >>> 1; return c >>> 0; });
const AES_SBOX = (() => {
  // GF(2^8) 乘法逆元 + 仿射变换
  const mul = (a: number, b: number): number => { let r = 0; for (let i = 0; i < 8; i++) { if (b & 1) r ^= a; const hi = a & 0x80; a = (a << 1) & 0xff; if (hi) a ^= 0x1b; b >>= 1; } return r; };
  const inv = (a: number): number => { if (a === 0) return 0; for (let b = 1; b < 256; b++) if (mul(a, b) === 1) return b; return 0; };
  const rot = (x: number, s: number): number => ((x << s) | (x >> (8 - s))) & 0xff;
  return Array.from({ length: 256 }, (_, i) => { const b = inv(i); return b ^ rot(b, 1) ^ rot(b, 2) ^ rot(b, 3) ^ rot(b, 4) ^ 0x63; });
})();
const AES_INV_SBOX = (() => { const o = new Array<number>(256); AES_SBOX.forEach((v, i) => { o[v] = i; }); return o; })();
const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const B64URL = B64.slice(0, 62) + '-_';
/** obfuscator.io 解码字符串数组时用的字母表：小写字母在前 */
const B64_OBFUSCATOR = B64.slice(26, 52) + B64.slice(0, 26) + B64.slice(52);

/** 一组常量：至少 min 个出现在同一个函数（或脚本顶层）里才算。ordered：代码里常按标准的先后写（逐轮展开、或一张表），缺的按位置找（byPosition） */
interface Group { algo: string; part: string; values: number[]; min: number; ordered?: true }
const GROUPS: Group[] = [
  { algo: 'MD5', part: '64 个轮常量', values: MD5_T, min: 8, ordered: true },
  { algo: 'SHA-1', part: '轮常量', values: SHA1_K, min: 3 },
  { algo: 'SHA-256', part: '64 个轮常量', values: SHA256_K, min: 8, ordered: true },
  { algo: 'SHA-256', part: '初始值', values: SHA256_INIT, min: 5 },
  { algo: 'SHA-224', part: '初始值', values: SHA224_INIT, min: 5 },
  { algo: 'SHA-512', part: '初始值（低 32 位）', values: SHA512_INIT_LO, min: 5 },
  { algo: 'SHA-512', part: '80 个轮常量（低 32 位）', values: SHA512_K_LO, min: 8 },
  { algo: 'SHA-384', part: '初始值（高 32 位）', values: SHA384_INIT_64.map((v) => Number(v >> 32n)), min: 5 },
  // 至少 12 个：不到 0x10000 的有 9 个，字符编码表里会碰巧全有
  { algo: 'Keccak / SHA-3', part: '轮常量（低 32 位）', values: KECCAK_LO, min: 12 },
  { algo: 'SM3', part: '初始值', values: SM3_IV, min: 5 },
  { algo: 'SM3', part: '常量 T', values: SM3_T, min: 2 },
  { algo: 'SM4', part: '系统参数 FK', values: SM4_FK, min: 3 },
  { algo: 'SM4', part: '固定参数 CK', values: SM4_CK, min: 8 },
  { algo: 'RIPEMD-160', part: '轮常量', values: RIPEMD160_K, min: 4 },
  { algo: 'MurmurHash3', part: '常量', values: MURMUR3, min: 3 },
  { algo: 'ChaCha20 / Salsa20', part: '常量 "expand 32-byte k"', values: CHACHA, min: 3 },
  { algo: 'HMAC', part: '内外填充 0x36 / 0x5c', values: [0x36363636, 0x5c5c5c5c], min: 2 },
  { algo: 'CRC32', part: '多项式', values: [0xedb88320], min: 1 },
  { algo: 'CRC32', part: '多项式（没有反转的写法）', values: [0x04c11db7], min: 1 },
  { algo: 'xxHash32', part: '素数', values: XXH32, min: 3 },
  { algo: 'FNV-1 / FNV-1a（32 位）', part: '初始值与素数', values: [0x811c9dc5, 0x01000193], min: 1 },
  { algo: 'TEA / XTEA（也可能是黄金分割散列）', part: '常量 delta', values: [0x9e3779b9], min: 1 },
];
/** MD5 的初始值就是 SHA-1 的前四个：同一函数里有 SHA-1 的第五个初始值或轮常量时算 SHA-1，否则算 MD5 */
const SHA1_INIT_GROUP: Group = { algo: 'SHA-1', part: '初始值', values: SHA1_INIT, min: 4 };
const MD5_INIT_GROUP: Group = { algo: 'MD5', part: '初始值', values: MD5_INIT, min: 3 };
/** 常量表（数组字面量）：按下标逐项比 */
const TABLES: { algo: string; part: string; values: number[] }[] = [
  { algo: 'AES', part: 'S 盒', values: AES_SBOX },
  { algo: 'AES', part: '逆 S 盒', values: AES_INV_SBOX },
  { algo: 'CRC32', part: '查表', values: CRC32_TABLE },
];

/** 写成一个字符串的表（d76aa478e8c7b756…）还比这几张：32 位的数，按下标逐项比 */
const WORD_TABLES: { algo: string; part: string; values: number[] }[] = [
  { algo: 'MD5', part: '64 个轮常量', values: MD5_T },
  { algo: 'SHA-256', part: '64 个轮常量', values: SHA256_K },
  { algo: 'SHA-512', part: '80 个轮常量（高低 32 位交替）', values: SHA512_K_64.flatMap((v) => [Number(v >> 32n), Number(v & M32)]) },
];
/** 写成 BigInt 的（64 位） */
const BIG_GROUPS: { algo: string; part: string; values: bigint[]; min: number }[] = [
  { algo: 'SHA-512', part: '初始值（64 位）', values: SHA512_INIT_64, min: 5 },
  { algo: 'SHA-384', part: '初始值（64 位）', values: SHA384_INIT_64, min: 5 },
  { algo: 'SHA-512', part: '80 个轮常量（64 位）', values: SHA512_K_64, min: 8 },
  { algo: 'Keccak / SHA-3', part: '轮常量（64 位）', values: [...new Set(KECCAK_RC)], min: 8 },
  { algo: 'xxHash64', part: '素数', values: [0x9e3779b185ebca87n, 0xc2b2ae3d27d4eb4fn, 0x165667b19e3779f9n, 0x85ebca77c2b2ae63n, 0x27d4eb2f165667c5n], min: 3 },
  { algo: 'FNV-1 / FNV-1a（64 位）', part: '初始值与素数', values: [0xcbf29ce484222325n, 0x100000001b3n], min: 1 },
];
/** AES 的 T 表：S 盒的值乘 2、1、1、3（解密的乘 14、9、13、11），拼成 32 位，四种转法、两种字节序。键：第 0、1 项 */
let aesT: Map<string, { dec: boolean; values: number[] }> | null = null;
function aesTTable(vals: (number | null)[]): boolean | null {
  if (vals.length < 256 || vals[0] === null || vals[1] === null || vals[0] >>> 0 < 0x10000) return null;
  if (!aesT) {
    aesT = new Map();
    const mul = (a: number, b: number): number => { let r = 0; for (; b; b >>= 1) { if (b & 1) r ^= a; a = (a << 1) ^ (a & 0x80 ? 0x11b : 0); } return r; };
    for (const dec of [false, true]) for (const one of [dec ? [14, 9, 13, 11] : [2, 1, 1, 3], [1, 1, 1, 1]]) for (const c of [one, [...one].reverse()]) for (let k = 0; k < 4; k++) {
      const values = (dec ? AES_INV_SBOX : AES_SBOX).map((s) => [0, 1, 2, 3].reduce((w, j) => ((w << 8) | mul(s, c[(j + k) & 3])) >>> 0, 0));
      aesT.set(values[0] + ',' + values[1], { dec, values });
    }
  }
  const got = aesT.get((vals[0] >>> 0) + ',' + (vals[1] >>> 0));
  return got && got.values.every((v, i) => vals[i] !== null && vals[i]! >>> 0 === v) ? got.dec : null;
}

export interface CryptoFinding {
  algo: string;
  part: string;
  /** standard：全部与标准相同；modified：有和标准差一点的常量（标准库算不出同样的结果）；partial：只找到一部分（其余可能是运行时算出来的） */
  status: 'standard' | 'modified' | 'partial';
  matched: number;
  total: number;
  /** 改过的常量：标准值、代码里的值（32 位无符号）、位置；text：代码里写的超过 32 位（11261161415）时的原样 */
  modified: { expected: number; found: number; start: number; text?: string }[];
  /** 所在函数（脚本顶层为 null）；body：函数体的起始位置 */
  fn: { start: number; end: number; name: string; body?: number } | null;
  /** 常量表存在一个变量里时：引用了这个变量的函数（各自函数体的起始位置）。按变量的绑定找，不是按名字搜 */
  usedIn?: number[];
  /** 写说明的位置：第一个对上的常量 */
  anchor: number;
  /** 数值都在、但在代码里的先后与标准不同时：第一个写的是哪个值（2026-12-25 mashangpa 第 10 题：MD5 的四个初始值倒着赋，标准库算不出同样的结果） */
  startsWith?: number;
  /** 2026-12-25：同上，代码里全部初始值的先后（MD5、SHA-1、SHA-256、SM3）：照它排的变体拿去算（field-verdict.ts 的 variantsFromFindings） */
  order?: number[];
  /** 2026-12-25：MD5 的左移位数和标准不同时，代码里的 16 个（每轮 4 个） */
  shifts?: number[];
  /** 说明另写（不用 findingNote 的通用写法） */
  note?: string;
}

const hex = (n: number): string => '0x' + (n >>> 0).toString(16).padStart(8, '0');
const bits = (x: number): number => { let c = 0; x >>>= 0; while (x) { c += x & 1; x >>>= 1; } return c; };
/** 和标准值「差一点」：差 1～2 个比特，或差值不超过 16（Skill：FNV 初始值 0x811C9DC4 与标准差 1） */
const near = (a: number, b: number): boolean => a !== b && (bits((a ^ b) >>> 0) <= 2 || Math.abs((a >>> 0) - (b >>> 0)) <= 16);

export function fnName(f: NodePath<t.Function>): string {
  const n = f.node as any;
  if (n.id && t.isIdentifier(n.id)) return n.id.name;
  const p = f.parentPath;
  if (p?.isVariableDeclarator() && t.isIdentifier(p.node.id)) return p.node.id.name;
  if (p?.isAssignmentExpression() && t.isIdentifier(p.node.left)) return p.node.left.name;
  if (p?.isAssignmentExpression() && t.isMemberExpression(p.node.left) && t.isIdentifier(p.node.left.property)) return p.node.left.property.name;
  if (p?.isObjectProperty() && t.isIdentifier(p.node.key)) return p.node.key.name;
  if ((f.isObjectMethod() || f.isClassMethod()) && t.isIdentifier(n.key)) return n.key.name;
  return '';
}

/**
 * 2026-12-05 ccprec（honsanCloudAct 的请求体、返回内容）：加密、解密函数压缩后叫 A、k，只在放进对象时有名字——
 * var U = { encrypt: A, decrypt: k }，页面写 H.encrypt(…)、H.decrypt(…) 调用它们。函数放进对象、赋给属性、导出时用的名字
 * 也是作者给它的名字：按名字认加密、解密函数时一样算（只用来决定在哪里记录、先试哪个函数，结论仍靠运行时的值）。
 * 这个名字的绑定必须就是那个函数（函数声明、只赋值一次的变量的初始值是函数）。键：函数节点的 start；值：这些名字（最多 4 个）
 */
export function publishedNames(ast: File, want: (name: string) => boolean = () => true): Map<number, string[]> {
  const out = new Map<number, string[]>();
  const fnOf = (p: NodePath, name: string): t.Function | null => {
    const b = p.scope.getBinding(name);
    if (!b || b.constantViolations.length > 0) return null;
    if (b.path.isFunctionDeclaration()) return b.path.node;
    if (b.path.isVariableDeclarator()) {
      const init = b.path.node.init;
      if (init && (t.isFunctionExpression(init) || t.isArrowFunctionExpression(init))) return init;
    }
    return null;
  };
  const add = (f: t.Function | null, name: string): void => {
    if (!f || f.start == null || !name) return;
    const l = out.get(f.start) ?? [];
    if (!l.includes(name) && l.length < 4) l.push(name);
    out.set(f.start, l);
  };
  const keyOf = (k: t.Node, computed: boolean): string | null => (!computed && t.isIdentifier(k) ? k.name : t.isStringLiteral(k) ? k.value : null);
  const other = (key: string | null, name: string): boolean => !!key && key !== name && want(key);
  const wanted = (n: any): boolean => n.type === 'ObjectProperty' ? t.isIdentifier(n.value) && other(keyOf(n.key, n.computed), n.value.name)
    : n.type === 'AssignmentExpression' ? n.operator === '=' && t.isMemberExpression(n.left) && t.isIdentifier(n.right) && other(keyOf(n.left.property, n.left.computed), n.right.name)
    : n.type === 'ExportSpecifier' && other(t.isIdentifier(n.exported) ? n.exported.name : n.exported.value, n.local.name);
  traverseWhere(ast, wanted, {
    // { encrypt: A }：简写的 { decrypt } 函数自己就叫这个名字，不用再记
    ObjectProperty(p: NodePath<t.ObjectProperty>) {
      const n = p.node;
      const key = keyOf(n.key, n.computed);
      if (key && t.isIdentifier(n.value) && other(key, n.value.name)) add(fnOf(p, n.value.name), key);
    },
    // x.decrypt = k、exports["decrypt"] = k
    AssignmentExpression(p: NodePath<t.AssignmentExpression>) {
      const n = p.node;
      if (n.operator !== '=' || !t.isMemberExpression(n.left) || !t.isIdentifier(n.right)) return;
      const key = keyOf(n.left.property, n.left.computed);
      if (key && other(key, n.right.name)) add(fnOf(p, n.right.name), key);
    },
    // export { k as decrypt }
    ExportSpecifier(p: NodePath<t.ExportSpecifier>) {
      const n = p.node;
      const name = t.isIdentifier(n.exported) ? n.exported.name : n.exported.value;
      if (other(name, n.local.name)) add(fnOf(p, n.local.name), name);
    },
  } as any);
  return out;
}

/** wide：代码里写的超过 32 位（只拿来当改过的常量，不拿来对标准值）；text 是它原来的写法 */
interface Lit { value: number; start: number; node: t.Node; fnKey: number; fn: CryptoFinding['fn']; wide?: true; text?: string }

/** 整数字面量（含 -123 这种写法），换成 32 位无符号 */
function intValue(p: NodePath<t.NumericLiteral>): { value: number; node: t.Node } | null {
  const v = p.node.value;
  if (!Number.isInteger(v)) return null;
  const neg = p.parentPath.isUnaryExpression({ operator: '-' });
  const signed = neg ? -v : v;
  if (signed < -0x80000000 || signed > 0xffffffff) return null;
  return { value: signed >>> 0, node: neg ? p.parentPath.node : p.node };
}
/**
 * 2026-12-14 用户转来的 match/1：改过的 MD5 里有一个轮常量写成 11261161415（标准是 1126891415，多写了一位）。超过 32 位，
 * 但页面的 safe_add 先 & 0xffff、>> 16，按 32 位算就是它除以 2^32 的余数。这种只拿来当改过的常量（按 32 位的值），原样留着显示
 */
function wideValue(p: NodePath<t.NumericLiteral>): { value: number; node: t.Node; text: string } | null {
  const v = p.node.value;
  if (!Number.isSafeInteger(v) || v <= 0xffffffff) return null;
  const neg = p.parentPath.isUnaryExpression({ operator: '-' });
  const m = v % 0x100000000;
  const raw = typeof (p.node as any).extra?.raw === 'string' ? (p.node as any).extra.raw as string : String(v);
  return { value: (neg ? 0x100000000 - m : m) % 0x100000000, node: neg ? p.parentPath.node : p.node, text: (neg ? '-' : '') + raw };
}
/** 各组的标准值里不到 0x10000 的 */
const SMALL = new Set([...GROUPS.flatMap((g) => g.values), ...SHA1_INIT].map((v) => v >>> 0).filter((v) => v < 0x10000));
/** 各组的标准值：改过的常量不会是别的标准值（MD5 的初始值写在第一个轮常量前面，按位置找时不能当成改过的轮常量） */
const KNOWN = (): Set<number> => new Set([...GROUPS.flatMap((g) => g.values), ...SHA1_INIT].map((v) => v >>> 0));
/**
 * 2026-12-14 用户转来的 match/1：逐轮展开的写法（md5_ff(a, b, c, d, x[k], 7, -680876936) 一共 64 行）常量按标准的先后出现。
 * 这一页的 MD5 改了 6 个：十进制改了几位（-680976936）、多写一位（11261161415），和标准差得不止一点，near 认不出。按位置找：
 * 对上的常量按位置排好、标准里的下标一路变大的够多（标准的先后）时，前后两个对上的之间缺几个、那中间又正好有几个不是任何标准值的大数，
 * 就按先后一一对上。Skill：crypto-patterns.md「Modified standard algorithms」——常量逐个和标准比；结论仍要把这几个代进标准实现，
 * 算得出页面的值才下（field-verdict、pipeline-search、crypto-calls）
 */
function byPosition(g: Group, hits: Lit[], spare: Lit[], missing: number[], taken: CryptoFinding['modified']): CryptoFinding['modified'] {
  const idx = new Map<number, number>(g.values.map((v, i) => [v >>> 0, i]));
  const seq: { i: number; start: number }[] = [];
  for (const h of [...hits].sort((a, b) => a.start - b.start)) {
    const i = idx.get(h.value);
    if (i !== undefined && (!seq.length || i > seq[seq.length - 1].i)) seq.push({ i, start: h.start });
  }
  if (seq.length < Math.max(8, Math.ceil((g.values.length - missing.length) * 0.75))) return [];
  const known = KNOWN();
  const takenAt = new Set(taken.map((x) => x.start)), takenWant = new Set(taken.map((x) => x.expected));
  const miss = new Set(missing.filter((v) => !takenWant.has(v >>> 0)).map((v) => idx.get(v >>> 0)!));
  const free = spare.filter((l) => !takenAt.has(l.start) && !known.has(l.value));
  const bounds = [{ i: -1, start: -Infinity }, ...seq, { i: g.values.length, start: Infinity }];
  const out: CryptoFinding['modified'] = [];
  for (let k = 0; k + 1 < bounds.length; k++) {
    const lo = bounds[k], hi = bounds[k + 1];
    const want: number[] = [];
    for (let i = lo.i + 1; i < hi.i; i++) if (miss.has(i)) want.push(i);
    if (!want.length) continue;
    const between = free.filter((l) => l.start > lo.start && l.start < hi.start).sort((a, b) => a.start - b.start);
    if (between.length !== want.length) continue;
    want.forEach((i, j) => out.push({ expected: g.values[i] >>> 0, found: between[j].value, start: between[j].start, ...(between[j].text ? { text: between[j].text } : {}) }));
  }
  return out;
}

/**
 * 2026-12-25：只由数字算成的式子（0xd76aa400 + 0x78、-0x5 * 0x2 + 0x1a3、x ^ MASK）的值，按 JS 的算法算；有别的东西的 null。
 * 先看右边：长的字符串拼接、变量相加马上就看得出不是。names：只赋过一个大数的变量（掩码），用到了就把 used 设成 true
 */
function numOf(n: t.Node | null | undefined, names?: { at: Map<string, number | null>; used: boolean }, depth = 0): number | null {
  if (!n || depth > 40) return null;
  if (n.type === 'NumericLiteral') return n.value;
  if (n.type === 'ParenthesizedExpression') return numOf(n.expression, names, depth + 1);
  if (n.type === 'Identifier') { const v = names?.at.get(n.name); if (typeof v !== 'number') return null; names!.used = true; return v; }
  if (n.type === 'UnaryExpression') {
    if (n.operator !== '-' && n.operator !== '~' && n.operator !== '+') return null;
    const v = numOf(n.argument, names, depth + 1);
    return v === null ? null : n.operator === '-' ? -v : n.operator === '~' ? ~v : v;
  }
  if (n.type !== 'BinaryExpression') return null;
  const b = numOf(n.right, names, depth + 1);
  if (b === null) return null;
  const a = numOf(n.left, names, depth + 1);
  if (a === null) return null;
  switch (n.operator) {
    case '+': return a + b; case '-': return a - b; case '*': return a * b; case '/': return a / b; case '%': return a % b; case '**': return a ** b;
    case '^': return a ^ b; case '|': return a | b; case '&': return a & b; case '<<': return a << b; case '>>': return a >> b; case '>>>': return a >>> b;
    default: return null;
  }
}
const isCallOf = (n: t.Node | null | undefined, name: string): n is t.CallExpression => t.isCallExpression(n)
  && (t.isIdentifier(n.callee, { name }) || (t.isMemberExpression(n.callee) && (n.callee.computed ? t.isStringLiteral(n.callee.property, { value: name }) : t.isIdentifier(n.callee.property, { name }))));
const isSin = (n: t.Node | null | undefined): boolean => isCallOf(n, 'sin') || (isCallOf(n, 'abs') && isSin((n as t.CallExpression).arguments[0]));
const is2to32 = (n: t.Node): boolean => numOf(n) === 0x100000000 || (isCallOf(n, 'pow') && numOf(n.arguments[0]) === 2 && numOf(n.arguments[1]) === 32);
/** 一个字符串里写着的一张表：整段十六进制（每 2 个或每 8 个字符一项），或者用逗号之类分开的数 */
function textTables(s: string): number[][] {
  if (s.length < 128) return [];
  if (/^[0-9a-f]+$/i.test(s)) return [...(s.length >= 512 ? [(s.slice(0, 512).match(/../g) ?? []).map((x) => parseInt(x, 16))] : []), ...(s.length % 8 === 0 && s.length >= 512 ? [(s.match(/.{8}/g) ?? []).map((x) => parseInt(x, 16))] : [])];
  // 先看字符、再切开逐项看：一条正则写完的话，一个数有两种读法，对不上时会来回试到停不下来
  if (!/^[\s0-9a-fx,;|[\]-]+$/i.test(s)) return [];
  const parts = s.split(/[\s,;|[\]]+/).filter(Boolean);
  if (parts.length < 64) return [];
  return [...(parts.every((x) => /^-?\d+$/.test(x)) ? [parts.map(Number)] : []), ...(parts.every((x) => /^(?:0x)?[0-9a-f]{1,8}$/i.test(x)) ? [parts.map((x) => parseInt(x, 16))] : [])];
}

/** 代码里的加密算法常量（见文件开头） */
export function detectCryptoConstants(ast: File): CryptoFinding[] {
  const lits: Lit[] = [];
  const arrays: { values: (number | null)[]; start: number; fn: CryptoFinding['fn']; usedIn: number[]; text?: true }[] = [];
  const bigs: { value: bigint; start: number; fnKey: number; fn: CryptoFinding['fn'] }[] = [];
  /** Math.sin 现算 MD5 轮常量的位置 */
  const sines: number[] = [];
  /** 已经并进外层式子里算过的数；从外层看过一遍的字符串拼接 */
  const folded = new Set<t.Node>(), joinedAt = new Set<t.Node>();
  const names = { at: new Map<string, number | null>(), used: false };
  const known = KNOWN();
  const strings: { value: string; start: number; fn: CryptoFinding['fn'] }[] = [];
  const homes = new Map<t.Node, { key: number; fn: CryptoFinding['fn'] }>();
  const fnOf = (p: NodePath): { key: number; fn: CryptoFinding['fn'] } => {
    const f = p.getFunctionParent() as NodePath<t.Function> | null, had = f ? homes.get(f.node) : undefined;
    if (had) return had;
    const r = f && f.node.start != null && f.node.end != null ? { key: f.node.start, fn: { start: f.node.start, end: f.node.end, name: fnName(f), ...(f.node.body.start != null ? { body: f.node.body.start } : {}) } } : { key: -1, fn: null };
    if (f) homes.set(f.node, r);
    return r;
  };
  const numbers = (n: any): (number | null)[] | null => {
    if (n.type !== 'ArrayExpression' || n.elements.length < 64 || n.start == null) return null;
    const vals = (n as t.ArrayExpression).elements.map((e) => { const v = numOf(e); return v !== null && Number.isInteger(v) ? v : null; });
    return vals.filter((v) => v !== null).length < 64 ? null : vals;
  };
  // MD5 的左移位数：轮常量所在的那次调用里另一个 1～31 的数（FF(a, b, c, d, x[0], 7, 0xd76aa478)），或者写成一张表
  const beside: { i: number; args: t.Node[] }[] = [];
  const smallVars = new Map<string, number | null>();
  const shiftTables: number[][] = [];
  /** 认出来的一个数（node：它整个的写法，含负号、算式） */
  const addLit = (value: number, node: t.Node, p: NodePath): void => {
    if (node.start == null) return;
    const { key, fn } = fnOf(p);
    lits.push({ value: value >>> 0, start: node.start, node, fnKey: key, fn });
    const i = MD5_T.indexOf(value >>> 0), up = p.parentPath;
    if (i >= 0 && up?.isCallExpression() && (up.node.arguments as t.Node[]).includes(node)) beside.push({ i, args: (up.node.arguments as t.Node[]).filter((a) => a !== node) });
  };
  const addText = (s: string, start: number | null | undefined, p: NodePath): void => { if (start != null) for (const values of textTables(s)) arrays.push({ values, start, fn: fnOf(p).fn, usedIn: [], text: true }); };
  const addBig = (s: string, p: NodePath): void => { let value: bigint; try { value = BigInt(s); } catch { return; } if (value >= 0x100000000n || KECCAK_RC.includes(value)) { const { key, fn } = fnOf(p); if (p.node.start != null) bigs.push({ value, start: p.node.start, fnKey: key, fn }); } };
  traverseLight(ast, {
    VariableDeclarator(p: NodePath<t.VariableDeclarator>) {
      const { id, init } = p.node;
      if (!init || !t.isIdentifier(id)) return;
      const v = numOf(init);
      if (v === null || !Number.isInteger(v)) return;
      if (Math.abs(v) >= 0x10000) names.at.set(id.name, (names.at.get(id.name) ?? v) === v ? v : null);
      if (isShift(v)) smallVars.set(id.name, (smallVars.get(id.name) ?? v) === v ? v : null);
    },
    BinaryExpression(p: NodePath<t.BinaryExpression>) {
      const n = p.node;
      if (folded.has(n)) return;
      if (n.operator === '+' && !joinedAt.has(n)) {
        // "d76aa478" + "e8c7b756" + …：拼起来看
        const parts: string[] = [];
        let x: t.Node = n;
        while (t.isBinaryExpression(x, { operator: '+' }) && t.isStringLiteral(x.right)) { joinedAt.add(x); parts.push(x.right.value); x = x.left; }
        if (parts.length && t.isStringLiteral(x)) { parts.push(x.value); addText(parts.reverse().join(''), n.start, p); }
      }
      if (n.operator === '*' && n.start != null && ((isSin(n.left) && is2to32(n.right)) || (isSin(n.right) && is2to32(n.left)))) sines.push(n.start);
      // 拆开写的常量：0xd76aa400 + 0x78、0x8d3f… ^ MASK
      let top: NodePath = p;
      while (top.parentPath && (top.parentPath.isParenthesizedExpression() || top.parentPath.isUnaryExpression({ operator: '-' }) || top.parentPath.isUnaryExpression({ operator: '~' }))) top = top.parentPath;
      names.used = false;
      const v = numOf(top.node, names);
      if (v === null) return;
      const inside: t.Node[] = [];
      const collect = (x: any): void => { inside.push(x); for (const c of [x.left, x.right, x.argument, x.expression]) if (c) collect(c); };
      collect(top.node);
      const std = known.has(v >>> 0), whole = Number.isInteger(v) && v >= -0x80000000 && v <= 0xffffffff, parts = inside.some((x) => t.isNumericLiteral(x) && known.has(x.value >>> 0));
      if (!whole || (Math.abs(v) < 0x10000 && !std)) {
        // 全是数字、算出来是个小数（循环左移的 5 写成 -0x44f + -0x1a9 + …）：里面的一段段不是常量，不要再各看一遍
        if (!names.used && !parts) for (const x of inside) folded.add(x);
        return;
      }
      // 算出来是标准值的算；不是的（可能是改过的常量），里面没有变量、也没有哪个数自己就是标准值时才算
      if (!std && (names.used || parts)) return;
      for (const x of inside) folded.add(x);
      addLit(v, top.node, top);
    },
    BigIntLiteral(p: NodePath<t.BigIntLiteral>) { addBig(p.node.value, p); },
    ArrayExpression(p: NodePath<t.ArrayExpression>) {
      const s = shiftTable(p.node);
      if (s) shiftTables.push(s);
    },
    NumericLiteral(p: NodePath<t.NumericLiteral>) {
      if (folded.has(p.node)) return;
      // 小的数既不是哪一组的标准值，也不当改过的常量
      const v = p.node.value;
      if (v < 0x10000 && !SMALL.has(v) && !p.parentPath.isUnaryExpression({ operator: '-' })) return;
      const iv = intValue(p);
      if (!iv) {
        const w = wideValue(p);
        if (w && w.node.start != null) { const { key, fn } = fnOf(p); lits.push({ value: w.value, start: w.node.start, node: w.node, fnKey: key, fn, wide: true, text: w.text }); }
        return;
      }
      addLit(iv.value, iv.node, iv.node === p.node ? p : p.parentPath);
    },
    StringLiteral(p: NodePath<t.StringLiteral>) {
      const v = p.node.value;
      if ((v.length === 64 || v.length === 65) && p.node.start != null) strings.push({ value: v, start: p.node.start, fn: fnOf(p).fn });
      if (v.length >= 128) addText(v, p.node.start, p);
      else if (v.length >= 3 && v.length <= 20 && p.parentPath.isCallExpression() && t.isIdentifier(p.parentPath.node.callee, { name: 'BigInt' })) addBig(v, p);
    },
  });
  // 数组要看哪些函数用到存它的变量：要作用域
  traverseWhere(ast, (n) => numbers(n) !== null, {
    ArrayExpression(p: NodePath<t.ArrayExpression>) {
      const vals = numbers(p.node);
      if (!vals || p.node.start == null) return;
      // 表存在哪个变量里（var S = [...]、S = [...]）：哪些函数引用了这个变量
      const usedIn: number[] = [];
      try {
        const par = p.parentPath;
        const id = par?.isVariableDeclarator() && t.isIdentifier(par.node.id) ? par.node.id.name
          : par?.isAssignmentExpression() && par.node.right === p.node && t.isIdentifier(par.node.left) ? par.node.left.name : null;
        const binding = id ? p.scope.getBinding(id) : null;
        for (const ref of (binding?.referencePaths ?? []).slice(0, 200)) {
          const b = fnOf(ref).fn?.body;
          if (b !== undefined && !usedIn.includes(b) && usedIn.length < 24) usedIn.push(b);
        }
      } catch { /* 找不到绑定：不写谁用了它 */ }
      arrays.push({ values: vals, start: p.node.start, fn: fnOf(p).fn, usedIn });
    },
  });
  const byFn = new Map<number, Lit[]>();
  for (const l of lits) { const a = byFn.get(l.fnKey) ?? []; a.push(l); byFn.set(l.fnKey, a); }
  const out: CryptoFinding[] = [];
  const used = new Set<Lit>();
  const groupIn = (g: Group, list: Lit[]): CryptoFinding | null => {
    const want = new Set(g.values.map((v) => v >>> 0));
    const hits = list.filter((l) => !l.wide && want.has(l.value));
    const distinct = new Set(hits.map((h) => h.value));
    if (distinct.size < g.min) return null;
    const missing = g.values.filter((v) => !distinct.has(v >>> 0));
    // 同一函数里、没对上任何一组的大数，和缺的标准值差一点：改过的常量
    const modified: CryptoFinding['modified'] = [];
    const spare = list.filter((l) => (l.wide || !want.has(l.value)) && !used.has(l) && l.value >= 0x10000);
    for (const m of missing) {
      const c = spare.find((l) => near(l.value, m >>> 0) && !modified.some((x) => x.start === l.start));
      if (c) modified.push({ expected: m >>> 0, found: c.value, start: c.start, ...(c.text ? { text: c.text } : {}) });
    }
    // 2026-12-14 用户转来的 match/1：按标准的先后写的，差得多的按位置找（byPosition）
    if (g.ordered && missing.length > modified.length) modified.push(...byPosition(g, hits, spare, missing, modified));
    hits.forEach((h) => used.add(h));
    const first = hits.reduce((a, b) => (a.start <= b.start ? a : b));
    return {
      algo: g.algo, part: g.part, status: modified.length ? 'modified' : missing.length ? 'partial' : 'standard',
      matched: distinct.size, total: g.values.length, modified, fn: first.fn, anchor: first.start,
    };
  };
  for (const list of byFn.values()) {
    const before = out.length;
    for (const g of GROUPS) {
      const f = groupIn(g, list);
      if (!f) continue;
      if (f.status === 'standard' && g.part === '初始值' && (g.algo === 'SHA-256' || g.algo === 'SM3')) { const o = outOfOrder(g.values, list); if (o) f.order = o; }
      out.push(f);
    }
    // SHA-384 初始值的低 32 位就是 SHA-224 的初始值：高 32 位也在的是 SHA-384
    if (out.slice(before).some((f) => f.algo === 'SHA-384')) for (let i = out.length - 1; i >= before; i--) if (out[i].algo === 'SHA-224') out.splice(i, 1);
    const sha1Here = list.some((l) => l.value === 0xc3d2e1f0) || out.slice(before).some((f) => f.algo === 'SHA-1');
    const init = groupIn(sha1Here ? SHA1_INIT_GROUP : MD5_INIT_GROUP, list.filter((l) => !used.has(l)));
    if (init) { if (init.status === 'standard') { const o = outOfOrder(sha1Here ? SHA1_INIT : MD5_INIT, list); if (o) { init.startsWith = o[0]; init.order = o; } } out.push(init); }
  }
  // 分散在几个函数里：整个脚本里一个不少才算（四个以上的数都碰巧出现的可能可以不计）
  const rest = lits.filter((l) => !l.wide && !used.has(l)), loose = new Set(rest.map((l) => l.value));
  for (const g of [...GROUPS, SHA1_INIT_GROUP, MD5_INIT_GROUP]) {
    if (g.values.length < 4 || out.some((f) => f.algo === g.algo && f.part === g.part) || !g.values.every((v) => loose.has(v >>> 0))) continue;
    if (g === MD5_INIT_GROUP && out.some((f) => f.algo === 'SHA-1')) continue;
    const f = groupIn(g, rest);
    if (f) out.push({ ...f, status: 'standard', modified: [], fn: null, note: '识别：' + g.algo + ' 的' + g.part + '（' + f.matched + '/' + f.total + ' 与标准相同，分散在几个函数里）' });
  }
  const bigBy = new Map<number, typeof bigs>();
  for (const b of bigs) { const a = bigBy.get(b.fnKey) ?? []; a.push(b); bigBy.set(b.fnKey, a); }
  for (const list of bigBy.values()) for (const g of BIG_GROUPS) {
    const hits = list.filter((b) => g.values.includes(b.value)), matched = new Set(hits.map((b) => b.value)).size;
    if (matched >= g.min) out.push({ algo: g.algo, part: g.part, status: matched === g.values.length ? 'standard' : 'partial', matched, total: g.values.length, modified: [], fn: hits[0].fn, anchor: Math.min(...hits.map((b) => b.start)) });
  }
  if (sines.length && !out.some((f) => f.algo === 'MD5' && f.part === '64 个轮常量')) {
    out.push({ algo: 'MD5', part: '64 个轮常量', status: 'standard', matched: 64, total: 64, modified: [], fn: null, anchor: sines[0], note: '识别：像 MD5 的轮常量，用 sin 现算（|sin(i)| × 2^32，和标准的定义是同一个式子）' });
  }
  const md5s = out.filter((f) => f.algo === 'MD5' && !f.note);
  if (md5s.length) { const s = shiftsBeside(beside, smallVars) ?? shiftTables.find((x) => x.some((v, i) => v !== MD5_SHIFTS[i])); if (s) for (const f of md5s) f.shifts = s; }
  // 常量表：数组字面量按下标比（至少一半对上才算）
  const seenT = new Map<number, { dec: boolean[]; f: CryptoFinding }>();
  for (const a of arrays) {
    const dec = aesTTable(a.values);
    if (dec !== null) {
      // 同一个函数里的几张 T 表写成一条
      const key = a.fn?.start ?? -1, had = seenT.get(key);
      if (had) { had.dec.push(dec); for (const u of a.usedIn) if (!had.f.usedIn?.includes(u)) (had.f.usedIn ??= []).push(u); }
      else { const f: CryptoFinding = { algo: 'AES', part: 'T 表', status: 'standard', matched: 256, total: 256, modified: [], fn: a.fn, anchor: a.start, ...(a.usedIn.length ? { usedIn: a.usedIn } : {}) }; seenT.set(key, { dec: [dec], f }); out.push(f); }
      continue;
    }
    // 整张表的每一项都先异或了同一个数：去掉以后和标准的逐项相同才算
    for (const tb of a.text ? [...TABLES, ...WORD_TABLES] : [...TABLES, ...WORD_TABLES.slice(0, 2)]) {
      if (a.values.length < tb.values.length || a.values[0] === null) continue;
      const mask = (a.values[0] ^ tb.values[0]) >>> 0;
      if (mask && tb.values.every((v, i) => a.values[i] !== null && (a.values[i]! ^ v) >>> 0 === mask)) {
        out.push({ algo: tb.algo, part: tb.part, status: 'standard', matched: tb.values.length, total: tb.values.length, modified: [], fn: a.fn, anchor: a.start, ...(a.usedIn.length ? { usedIn: a.usedIn } : {}),
          note: '识别：' + tb.algo + ' 的' + tb.part + '，每一项都先异或了 ' + hex(mask) + '（去掉以后 ' + tb.values.length + '/' + tb.values.length + ' 与标准相同）' });
      }
    }
    if (a.text) for (const tb of WORD_TABLES) {
      if (a.values.length < tb.values.length) continue;
      const modified = tb.values.flatMap((v, i) => (a.values[i]! >>> 0 === v ? [] : [{ expected: v, found: a.values[i]! >>> 0, start: a.start }]));
      if (modified.length <= tb.values.length / 2) out.push({ algo: tb.algo, part: tb.part, status: modified.length ? 'modified' : 'standard', matched: tb.values.length - modified.length, total: tb.values.length, modified, fn: a.fn, anchor: a.start });
    }
    for (const tb of TABLES) {
      if (a.values.length < tb.values.length) continue;
      let same = 0;
      const modified: CryptoFinding['modified'] = [];
      tb.values.forEach((v, i) => { const x = a.values[i]; if (x === null) return; if ((x >>> 0) === v) same++; else modified.push({ expected: v, found: x >>> 0, start: a.start }); });
      if (same < tb.values.length / 2) continue;
      out.push({ algo: tb.algo, part: tb.part + '（' + tb.values.length + ' 项）', status: modified.length ? 'modified' : 'standard', matched: same, total: tb.values.length, modified: modified.slice(0, 8), fn: a.fn, anchor: a.start, ...(a.usedIn.length ? { usedIn: a.usedIn } : {}) });
    }
  }
  for (const { dec, f } of seenT.values()) { const d = dec.filter(Boolean).length, e = dec.length - d; f.part = 'T 表（' + [e ? '加密 ' + e + ' 张' : '', d ? '解密 ' + d + ' 张' : ''].filter(Boolean).join('、') + '）'; f.matched = f.total = dec.length * 256; }
  // Base64 字母表：64 个不同的字符
  for (const s of strings) {
    const alpha = s.value.length === 65 ? s.value.slice(0, 64) : s.value;
    if (new Set(alpha).size !== 64 || !/^[\x21-\x7e]+$/.test(alpha)) continue;
    const sameSet = [...alpha].every((c) => B64.includes(c));
    const sameSetUrl = [...alpha].every((c) => B64URL.includes(c));
    if (!sameSet && !sameSetUrl && [...alpha].filter((c) => B64.includes(c)).length < 56) continue;
    if (alpha === B64_OBFUSCATOR) {
      out.push({ algo: 'Base64', part: '字母表（小写在前）', status: 'modified', matched: 64, total: 64, modified: [], fn: s.fn, anchor: s.start,
        note: '识别：Base64 字母表，小写字母在前——obfuscator.io 解码字符串数组用的写法，不是业务加密（用标准 Base64 解不对）' });
      continue;
    }
    const std = alpha === B64 ? 'standard' : alpha === B64URL ? 'url' : null;
    out.push({
      algo: std === 'url' ? 'Base64（URL 安全）' : 'Base64', part: std ? '字母表' : '字母表（与标准不同：' + (sameSet || sameSetUrl ? '字符相同、顺序打乱' : '换了字符') + '）',
      status: std ? 'standard' : 'modified', matched: 64, total: 64, modified: [], fn: s.fn, anchor: s.start,
    });
  }
  return out.sort((a, b) => a.anchor - b.anchor);
}

/** MD5 每轮的 4 个左移位数（4 个一组循环） */
const MD5_SHIFTS = [7, 12, 17, 22, 5, 9, 14, 20, 4, 11, 16, 23, 6, 10, 15, 21];
const isShift = (v: number): boolean => Number.isInteger(v) && v >= 1 && v <= 31;
/** 64 个（每 16 个里 4 个一组重复）、16 个、4 组各 4 个的左移位数表，都写成 16 个；不像的 null。16 个的至少 4 个和标准的在同一个位置（别的表也会碰巧全是小的数） */
function shiftTable(n: t.ArrayExpression): number[] | null {
  const nums = (a: t.ArrayExpression): number[] | null => { const v = a.elements.map((e) => numOf(e) ?? 0); return v.every(isShift) ? v : null; };
  const len = n.elements.length;
  if (len !== 4 && len !== 16 && len !== 64) return null;
  let v: number[] | null;
  if (len === 4) { const rows = n.elements.map((e) => (t.isArrayExpression(e) && e.elements.length === 4 ? nums(e) : null)); v = rows.every((r) => r) ? (rows as number[][]).flat() : null; } else v = nums(n);
  if (!v) return null;
  if (len === 64) { const all = v; return all.every((x, i) => x === all[(i & 48) + (i & 3)]) ? Array.from({ length: 16 }, (_, k) => all[(k >> 2) * 16 + (k & 3)]) : null; }
  return v.filter((x, i) => x === MD5_SHIFTS[i]).length >= 4 ? v : null;
}
/** 从轮常量旁边的数认左移位数：16 个位置都要有、同一个位置各处一样、和标准的不同；不然 null */
function shiftsBeside(at: { i: number; args: t.Node[] }[], vars: Map<string, number | null>): number[] | null {
  const out: number[] = [];
  for (const { i, args } of at) {
    const v = args.flatMap((a) => { const x = t.isIdentifier(a) ? vars.get(a.name) : numOf(a); return typeof x === 'number' && isShift(x) ? [x] : []; });
    const k = (i >> 4) * 4 + (i & 3);
    if (v.length !== 1 || (out[k] !== undefined && out[k] !== v[0])) return null;
    out[k] = v[0];
  }
  return Array.from({ length: 16 }, (_, k) => out[k]).every((x) => x !== undefined) && out.some((x, k) => x !== MD5_SHIFTS[k]) ? out : null;
}

/** 这几个值按代码里第一次出现的先后排，和标准的先后不同时给出代码里的先后；相同给 null */
function outOfOrder(std: number[], list: Lit[]): number[] | null {
  const want = std.map((v) => v >>> 0), seen: number[] = [];
  for (const l of [...list].sort((a, b) => a.start - b.start)) if (!l.wide && want.includes(l.value) && !seen.includes(l.value)) seen.push(l.value);
  return seen.every((v, i) => v === want[i]) ? null : seen;
}

/**
 * 2026-12-25：脚本里可以当 AES 的 S 盒用、又不是标准的表（十六进制，最多 4 个）：256 个数的数组，或 512 个字符的十六进制串，0～255 各出现一次。
 * 标准的 S 盒、逆 S 盒，和从 0 排到 255 的不要。是不是真的 S 盒由解密说了算（cipher-search.ts）
 */
export function aesBoxes(ast: File): string[] {
  const out: string[] = [];
  const known = [AES_SBOX, AES_INV_SBOX, Array.from({ length: 256 }, (_, i) => i)].map((b) => b.join());
  const add = (v: number[]): void => {
    if (out.length >= 4 || !isSbox(v) || known.includes(v.join())) return;
    const h = v.map((x) => x.toString(16).padStart(2, '0')).join('');
    if (!out.includes(h)) out.push(h);
  };
  traverseLight(ast, {
    ArrayExpression(p: NodePath<t.ArrayExpression>) { const e = p.node.elements; if (e.length === 256) add(e.map((x) => numOf(x) ?? -1)); },
    StringLiteral(p: NodePath<t.StringLiteral>) { const v = p.node.value; if (v.length === 512 && /^[0-9a-f]+$/i.test(v)) add((v.match(/../g) ?? []).map((x) => parseInt(x, 16))); },
  });
  return out;
}

/** 写在右栏行末的说明 */
export function findingNote(f: CryptoFinding): string {
  if (f.note) return f.note;
  if (f.shifts && f.status === 'standard' && f.startsWith === undefined) return '识别：' + f.algo + ' 的' + f.part + '（' + f.matched + '/' + f.total + ' 与标准相同），但左移的位数和标准不同（这里是 ' + f.shifts.join('、') + '）：多半是改过的 MD5，标准库算不出同样的结果';
  if (f.startsWith !== undefined) return '识别：' + f.algo + ' 的' + f.part + '，' + f.total + ' 个数值与标准相同，但先后不同（标准从 ' + hex(MD5_INIT[0]) + ' 写起，这里从 ' + hex(f.startsWith) + ' 写起）：多半是改过的 ' + f.algo + '，标准库算不出同样的结果，要照这里的先后赋值';
  if (f.status === 'standard') return '识别：' + f.algo + ' 的' + f.part + '（' + f.matched + '/' + f.total + ' 与标准相同）';
  if (f.status === 'partial') return '识别：像 ' + f.algo + ' 的' + f.part + '（只找到 ' + f.matched + '/' + f.total + ' 个，其余可能是运行时算的或被拆开写的）';
  const diff = f.modified.slice(0, 3).map((m) => (m.text ?? hex(m.found)) + '（标准 ' + hex(m.expected) + '）').join('、');
  return '识别：像 ' + f.algo + ' 的' + f.part + '，但改过' + (diff ? '：' + diff + (f.modified.length > 3 ? ' 等 ' + f.modified.length + ' 处' : '') : '') + '——标准库算不出同样的结果，要照这里的常量实现';
}

// ── 按输出形状推测（只是推测：要用固定输入核对） ──

// 20 字节的普通数据与多种摘要长度相同，十六进制和 Base64 都只描述格式。
const HEX_LEN: Record<number, string> = {
  8: 'CRC32 / FNV-32 等 32 位散列', 16: '64 位散列（FNV-64 等）或 8 字节分组密文', 32: 'MD5（或其他 128 位摘要）', 40: '20 个字节',
  56: 'SHA-224', 64: 'SHA-256（或 SM3、SHA3-256）', 96: 'SHA-384', 128: 'SHA-512（或 SHA3-512）', 256: 'RSA-1024 密文或签名', 512: 'RSA-2048 密文或签名',
};
const B64_BYTES: Record<number, string> = {
  16: 'MD5（Base64）或单块 AES 密文', 20: 'Base64 编码（20 个字节）', 32: 'SHA-256 / HMAC-SHA256（Base64）', 64: 'SHA-512 / HMAC-SHA512（Base64）',
  128: 'RSA-1024 密文或签名（Base64）', 256: 'RSA-2048 密文或签名（Base64）',
};

/** 按值的形状推测算法；看不出来时返回 null */
export function guessByShape(v: string): string | null {
  if (v.length < 8) return null;
  if (/^[0-9a-f]+$/i.test(v)) {
    if (HEX_LEN[v.length]) return HEX_LEN[v.length] + '（十六进制）';
    if (v.length % 32 === 0) return 'AES 等 16 字节分组密文（十六进制，' + v.length / 32 + ' 块）';
    return null;
  }
  if (/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*$/.test(v)) return 'JWT（三段 Base64URL 用点连接）';
  const b64 = /^[A-Za-z0-9+/]+={0,2}$/.test(v) || /^[A-Za-z0-9_-]+={0,2}$/.test(v);
  if (b64 && (v.length % 4 === 0 || !v.includes('='))) {
    const pad = (v.match(/=+$/) ?? [''])[0].length;
    const bytes = Math.floor((v.length * 3) / 4) - pad;
    if (B64_BYTES[bytes]) return B64_BYTES[bytes];
    if (bytes % 16 === 0 && v.length % 4 === 0) return 'AES 等分组密文（Base64，' + bytes / 16 + ' 块）';
    return 'Base64 编码（' + bytes + ' 字节；长度随输入变化时多半是加密或自定义编码）';
  }
  if (/[|,;:]/.test(v)) return '拼接格式（含分隔符，按段分别看）';
  return null;
}

// ── 固定输入核对（名字像标准摘要的函数） ──

/** 标准算法对 "abc" 的结果（十六进制） */
export const STANDARD_VECTORS: Record<string, string> = {
  MD5: '900150983cd24fb0d6963f7d28e17f72',
  'SHA-1': 'a9993e364706816aba3e25717850c26c9cd0d89d',
  'RIPEMD-160': '8eb208f7e05d987a9b044a8e98c6b087f15a0bfc',
  'SHA-224': '23097d223405d8228642a477bda255b32aadbce4bda0b3f7e36c9da7',
  'SHA-256': 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
  'SHA-512': 'ddaf35a193617abacc417349ae20413112e6fa4e89a97ea20a9eeee64b55d39a2192992a274fc1a836ba3c23a3feebbd454d4423643ce80e2a9ac94fa54ca49f',
  SM3: '66c7f0f462eeedd9d1f2d46bdc10e4e24167c4875cf2f7a2297da02b8f4ba8e0',
  'SHA-384': 'cb00753f45a35e8bb5a03d699ac65007272c32ab0eded1631a8b605a43ff5bed8086072ba1e7cc2358baeca134c825a7',
  'SHA3-256': '3a985da74fe225b2045c172d6bd390bd855f086e3e9d525b46bfe24511431532',
  'SHA3-512': 'b751850b1a57168a5693cd924b6b096e08f621827444f70d884f5d0240d2712e10e116e9192af3c91a7ec57647e3934057340b4cf408d5a56592f8274eec53f0',
  'Keccak-256': '4e03657aea45a94fc7d47ba826c8d667c0d1e6e33a64a036ec44f58fa12d6c45',
  'Keccak-512': '18587dc2ea106b9a1563e32b3312421ca164c7f1f07bc922a9c83d77cea3a1e5d0c69910739025372dc14ac9642629379540c17e2a65b19d77aa511a9d00bb96',
};

const hexToB64 = (h: string): string => {
  let bin = '';
  for (let i = 0; i < h.length; i += 2) bin += String.fromCharCode(parseInt(h.slice(i, i + 2), 16));
  return btoa(bin);
};

/** 页面算出的结果与标准是否相同（十六进制不分大小写，或 Base64） */
export function standardVectorMatch(algo: string, got: string): boolean {
  const want = STANDARD_VECTORS[algo];
  if (!want || typeof got !== 'string') return false;
  return got.toLowerCase() === want || got === hexToB64(want) || got.replace(/-/g, '+').replace(/_/g, '/').replace(/=+$/, '') === hexToB64(want).replace(/=+$/, '');
}

/** 名字像标准摘要的函数（与 CryptoJS 的摘要）：面板在页面里用 "abc" 核对 */
export interface HashCandidate {
  /** 显示用的名字 */
  label: string;
  algo: string;
  /** 函数的名字在代码里的位置（CryptoJS 是第一次用到的位置） */
  at: number;
  /** 函数的范围（CryptoJS 为 null：不核对是不是同一个函数） */
  fn: { start: number; end: number } | null;
  /** CryptoJS：页面里直接求值的写法；否则 null（面板按原名调用） */
  expression: string | null;
}

const NAME_ALGO: [RegExp, string][] = [
  [/^(hex_?|b64_?|str_?)?(?:ripemd|rmd)_?160$/i, 'RIPEMD-160'],
  [/^(hex_?|b64_?|str_?)?md5$/i, 'MD5'], [/^(hex_?|b64_?|str_?)?sha_?1$/i, 'SHA-1'], [/^(hex_?|b64_?)?sha_?224$/i, 'SHA-224'],
  [/^(hex_?|b64_?|str_?)?sha_?256$/i, 'SHA-256'], [/^(hex_?|b64_?)?sha_?512$/i, 'SHA-512'], [/^sm3$/i, 'SM3'],
  [/^(hex_?|b64_?)?sha_?384$/i, 'SHA-384'], [/^sha3_?256$/i, 'SHA3-256'], [/^sha3_?512$/i, 'SHA3-512'], [/^keccak_?256$/i, 'Keccak-256'], [/^keccak_?512$/i, 'Keccak-512'],
];
const CRYPTOJS_HASH: Record<string, string> = { MD5: 'MD5', SHA1: 'SHA-1', RIPEMD160: 'RIPEMD-160', SHA224: 'SHA-224', SHA256: 'SHA-256', SHA384: 'SHA-384', SHA512: 'SHA-512', SHA3: 'Keccak-512' };

export function hashCandidates(ast: File): HashCandidate[] {
  const out: HashCandidate[] = [];
  const seenCjs = new Set<string>(), named = new Set<t.Node>();
  traverseLight(ast, { Function(p: NodePath<t.Function>) { const name = fnName(p); if (name && NAME_ALGO.some(([re]) => re.test(name))) named.add(p.node); } });
  traverseWhere(ast, (n) => named.has(n) || (n.type === 'MemberExpression' && t.isIdentifier(n.object, { name: 'CryptoJS' })), {
    Function(p: NodePath<t.Function>) {
      const name = fnName(p);
      // b64_ / str_ 开头的不是十六进制输出：仍然核对（standardVectorMatch 认 Base64）；只收一个参数以内的
      const hit = NAME_ALGO.find(([re]) => re.test(name));
      if (!hit || p.node.params.length > 2 || p.node.start == null || p.node.end == null) return;
      const id = (p.node as any).id ?? (p.parentPath?.isVariableDeclarator() ? p.parentPath.node.id : p.parentPath?.isAssignmentExpression() ? p.parentPath.node.left : null);
      out.push({ label: name, algo: hit[1], at: id?.start ?? p.node.start, fn: { start: p.node.start, end: p.node.end }, expression: null });
    },
    MemberExpression(p: NodePath<t.MemberExpression>) {
      const n = p.node;
      if (!t.isIdentifier(n.object, { name: 'CryptoJS' }) || n.computed || !t.isIdentifier(n.property)) return;
      const algo = CRYPTOJS_HASH[n.property.name];
      if (!algo || seenCjs.has(algo) || p.scope.getBinding('CryptoJS') || n.start == null) return;
      seenCjs.add(algo);
      out.push({ label: 'CryptoJS.' + n.property.name, algo, at: n.start, fn: null, expression: 'CryptoJS.' + n.property.name + '("abc").toString()' });
    },
  } as any);
  return out;
}

/** 单元测试核对算出来的常量表用 */
export const _tablesForTest = { MD5_T, MD5_INIT, SHA1_K, SHA256_INIT, SHA256_K, SHA224_INIT, SHA512_INIT_LO, SHA512_K_LO, SM4_CK, AES_SBOX, AES_INV_SBOX, CRC32_TABLE };
