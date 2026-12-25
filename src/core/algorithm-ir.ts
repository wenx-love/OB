/**
 * 2026-12-09 用户（「OB-Recover-未知自定义算法分析开发流程.md」，docs/ 里有逐字节的副本）：标准规则认不出的字段，
 * 不只写「不确定」，要写成一条能执行、能用多组样本逐字验证的管线（IR），验证通过的才算定了。
 *
 * 管线是 JSON（不是一段 JS 代码）：可以审、可以显示、可以存成规则。执行器只做本地的纯计算，不发请求、不碰页面。
 * 一个节点的输入写在 of / parts 里，整条管线是一棵表达式树；显示时按先算输入、再算自己的顺序排成第 1、2、3… 步。
 * 时间：页面签名时取的 Date.now() 拿不到（记录到的发请求时间晚几毫秒），验证时由调用方给每组样本注入时钟
 * （从样本里解出的那一段推回去），再另外核对注入的时钟和发请求的时间相差在容许范围内。
 */

/** 一次请求里管线能用的输入，和要算出的那个值 */
import {
  DIGESTS, KEY_SIZES, addPad, aesSbox, isSbox, base64Of as bytesBase64, blockCipher, decryptMode, encryptMode, hexBytes, hexOf, hmac, swappedDigest, unpad, utf16leBytes, utf8Text,
  type BlockCipher, type CipherMode, type CipherName, type ConstSwap, type DigestName, type Padding,
} from './algo-kit.js';

export interface IrSample {
  /** 接口路径（/rank/offline），不带查询串 */
  path: string;
  /** 地址里别的参数（名字、值），按在地址里的先后，不含要算的这个字段 */
  query: { name: string; value: string }[];
  /** 请求体第一层的字段（表单、JSON） */
  body: { name: string; value: string }[];
  /** 发请求的时间（毫秒） */
  time: number;
  /** 2026-12-18：发这个请求以前页面停着的毫秒数（NetworkRequestInfo.held，见 core/held-time.ts）；没停过的没有 */
  held?: number;
  /** 线上这个字段的值（地址参数是解码后的） */
  value: string;
  /** 这个字段在地址里原样的写法（URL 编码过的）；不在地址里、拿不到时没有 */
  raw?: string;
}

/** 分组加密的参数：key、iv 是十六进制（小写）；ECB 没有 iv；sbox：脚本里改过的 AES S 盒（256 个字节的十六进制） */
export interface CipherSpec { alg: CipherName; mode: CipherMode; padding: Exclude<Padding, 'ISO 10126'>; key: string; iv?: string; sbox?: string }

/**
 * 管线的节点。ev：这一步是凭什么定的（显示在悬停说明里）。
 * unsure：这一步有的写法这一页的值看不出来、先按常见的写的（2026-12-09 DeepSeek 的反例：这一页的值里没有 + / - _，
 * 外层是标准还是 URL 写法看不出，管线照样 3/3，换一个请求就错）——有这样的步骤，验证全对也不算定了
 */
export type IrNode =
  /** 接口路径；drop：去掉开头几段（baseURL 里的 /api 这类前缀没拼进去） */
  | { op: 'path'; drop: number; ev?: string; unsure?: string[] }
  /** 别的参数的值（一个列表）：只有地址参数，或地址参数加请求体字段；按字典序排好或照原来的先后 */
  | { op: 'params'; from: 'query' | 'query+body'; order: 'sorted' | 'given'; ev?: string; unsure?: string[] }
  /** 某一个字段的值（地址参数或请求体字段） */
  | { op: 'field'; name: string; ev?: string; unsure?: string[] }
  /**
   * 2026-12-14 第 5 步：别的参数写成「名字 + eq + 值」的列表（eq 一般是 =）；sorted 按名字的字典序排（名字一样的照原来的先后），given 照原来的先后
   */
  | { op: 'pairs'; from: 'query' | 'query+body'; order: 'sorted' | 'given'; eq: string; ev?: string; unsure?: string[] }
  /**
   * 发请求时的时间（注入的时钟）减去 minus、再减去 runtime（页面运行时算的偏移，各次相同），按毫秒或秒写成十进制。
   * minus 是负数时是加上（match/1：Date.parse(new Date()) + 100000000）。whole：毫秒数只到整秒、末三位是 000（Date.parse(new Date()) 的写法）
   */
  | { op: 'time'; unit: 'ms' | 's'; minus: number; runtime: number; whole?: true; ev?: string; unsure?: string[] }
  | { op: 'const'; value: string; ev?: string; unsure?: string[] }
  /** 列表拼成一串 */
  | { op: 'join'; sep: string; of: IrNode; ev?: string; unsure?: string[] }
  /**
   * Base64：utf8 先按 UTF-8 转成字节（encodeURIComponent 再把 %XX 还原的写法），否则每个字符当一个字节；url：- _ 的写法；pad：带不带 =。
   * 2026-12-16 用户（猿人学 match/12，m = btoa("yuanrenxue" + page)）：「规则里完全没有出现 btoa，只说成了通用的『UTF-8 转字节再 Base64』」。
   * by：这一步是浏览器自带的 btoa 做的（写它的代码里就是这么调的，或者记录到了这次调用）。btoa 把收到的每个字符当一个字节；
   * utf8 为 true 时是先转成 UTF-8 的字节、再交给它（btoa(unescape(encodeURIComponent(x)))）。
   * utf8By：按 UTF-8 转字节是怎么知道的——code 代码里就是这么写的，wire 有请求的这一步里有不是 ASCII 的字、按 UTF-8 算逐字对得上。
   * table（2026-12-25）：脚本里换过顺序（或换了字符）的 64 个字符的字母表，有它时 url 是 false。
   * 没有 utf8By 的 utf8 只是先这么写：字都是 ASCII 时，按 UTF-8 还是每个字符当一个字节转出来一样（步骤里不说成 UTF-8，见 stepText 的 ascii）
   */
  | { op: 'base64'; utf8: boolean; url: boolean; pad: boolean; table?: string; by?: 'btoa'; utf8By?: 'code' | 'wire'; of: IrNode; ev?: string; unsure?: string[] }
  /** 几段用分隔符连起来 */
  | { op: 'concat'; sep: string; parts: IrNode[]; ev?: string; unsure?: string[] }
  /** 逐字符和密钥循环异或：第 i 个字符用 key[(i + shift) % key.length] */
  | { op: 'xor'; key: string; shift: number; of: IrNode; ev?: string; unsure?: string[] }
  /** 2026-12-14 第 5 步：转成字节（utf8：按 UTF-8；否则每个字符当一个字节）再写成十六进制（upper：大写） */
  | { op: 'hex'; utf8: boolean; upper: boolean; of: IrNode; ev?: string; unsure?: string[] }
  /** 2026-12-25：取第 from + 1 到第 to 个字符（摘要的十六进制截短的写法：md5(x).substr(8, 16)） */
  | { op: 'slice'; from: number; to: number; of: IrNode; ev?: string; unsure?: string[] }
  /** 放进地址里时的 URL 编码（encodeURIComponent） */
  | { op: 'urlencode'; of: IrNode; ev?: string; unsure?: string[] }
  /**
   * 2026-12-10（mashangpa 第 4 题）：标准摘要。输入按 UTF-8 转成字节，输出写成十六进制（hex 小写、HEX 大写）或 Base64。
   * 2026-12-14 用户转来的 match/1：enc 'utf16le'：按 UTF-16（小端）转成字节（老 md5.js 的 chrsz = 16）；swap：改过的常量
   * （标准值换成脚本里的，见 algo-kit swappedDigest），只有 MD5、SHA-1、SHA-256、SM3 能换。
   * 2026-12-25：hmac 是 HMAC 的密钥（脚本里的字面量，按 UTF-8 转成字节），of 是消息；不和 enc、swap 一起用。
   * shifts：改过的 MD5 左移位数（16 个，每轮 4 个）
   */
  | { op: 'digest'; alg: DigestName; out: 'hex' | 'HEX' | 'base64'; enc?: 'utf16le'; swap?: ConstSwap[]; shifts?: number[]; hmac?: string; of: IrNode; ev?: string; unsure?: string[] }
  /**
   * 2026-12-25：分组加密。输入按 UTF-8 转成字节、加好填充再加密；输出是密文的字节，每个字符一个字节，外面再接 Base64 或十六进制那一步
   * （URL 写法、不带 =、自定义字母表都由那一步管）。参数见 CipherSpec
   */
  | ({ op: 'cipher'; of: IrNode; ev?: string; unsure?: string[] } & CipherSpec)
  /** 认不出的一段：管线不能执行 */
  | { op: 'unknown'; what: string; ev?: string };

/** 执行时给的：注入的时钟（毫秒）；不给就用发请求的时间 */
export interface IrRun { clock?: number }

type Val = string | string[];

class IrError extends Error {}

const asText = (v: Val): string => (Array.isArray(v) ? v.join('') : v);

/** UTF-8 的字节（和 encodeURIComponent 再把 %XX 还原成字节一样） */
function utf8Bytes(s: string): number[] {
  return Array.from(new TextEncoder().encode(s));
}

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
function base64Of(bytes: number[], url: boolean, pad: boolean): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i], b = bytes[i + 1], c = bytes[i + 2];
    const n = (a << 16) | ((b ?? 0) << 8) | (c ?? 0);
    out += B64[(n >> 18) & 63] + B64[(n >> 12) & 63] + (b === undefined ? '=' : B64[(n >> 6) & 63]) + (c === undefined ? '=' : B64[n & 63]);
  }
  if (url) out = out.replace(/\+/g, '-').replace(/\//g, '_');
  return pad ? out : out.replace(/=+$/, '');
}

/** 能当 Base64 字母表的：64 个互不相同的可见字符，不含 =（填充用），也不是标准的两种 */
export function isB64Table(x: unknown): x is string {
  return typeof x === 'string' && x.length === 64 && /^[\x21-\x3c\x3e-\x7e]+$/.test(x) && new Set(x).size === 64 && x !== B64 && x !== B64.slice(0, 62) + '-_';
}
/** 标准写法的 Base64 换成这张字母表的写法（= 不动），和换回来（有表里没有的字符时 null） */
export const toTable = (std: string, table: string): string => std.replace(/[A-Za-z0-9+/]/g, (c) => table[B64.indexOf(c)]);
export function fromTable(v: string, table: string): string | null {
  let out = '';
  for (const c of v.replace(/=+$/, '')) { const i = table.indexOf(c); if (i < 0) return null; out += B64[i]; }
  return out + (/=+$/.exec(v)?.[0] ?? '');
}

const MODES: readonly string[] = ['ECB', 'CBC', 'CFB', 'OFB', 'CTR'] satisfies CipherMode[];
const PADS: readonly string[] = ['PKCS7', 'ANSI X.923', 'Zero', 'None'] satisfies CipherSpec['padding'][];
const isHex = (x: unknown, sizes: number[]): boolean => typeof x === 'string' && /^(?:[0-9a-f]{2})+$/.test(x) && sizes.includes(x.length / 2);
const blockOf = (alg: CipherName): number => (alg === 'AES' || alg === 'SM4' ? 16 : 8);
/** 参数齐全、长度都对的（从存储里读回来的规则、交给搜索的都要过这一关） */
export function isCipherSpec(x: { alg?: unknown; mode?: unknown; padding?: unknown; key?: unknown; iv?: unknown; sbox?: unknown }): x is CipherSpec {
  if (typeof x.alg !== 'string' || !Object.prototype.hasOwnProperty.call(KEY_SIZES, x.alg)) return false;
  const alg = x.alg as CipherName;
  if (!MODES.includes(x.mode as string) || !PADS.includes(x.padding as string) || !isHex(x.key, KEY_SIZES[alg])) return false;
  if (x.sbox !== undefined && (alg !== 'AES' || !isHex(x.sbox, [256]) || !isSbox(hexBytes(x.sbox as string)!) || x.sbox === hexOf(aesSbox()))) return false;
  return x.mode === 'ECB' ? x.iv === undefined : isHex(x.iv, [blockOf(alg)]);
}
/** 只留参数那几项 */
export const cipherSpec = (n: CipherSpec): CipherSpec => ({ alg: n.alg, mode: n.mode, padding: n.padding, key: n.key, ...(n.iv !== undefined ? { iv: n.iv } : {}), ...(n.sbox !== undefined ? { sbox: n.sbox } : {}) });
const engine = (n: CipherSpec): BlockCipher | null => blockCipher(n.alg, hexBytes(n.key) ?? new Uint8Array(0), n.sbox ? hexBytes(n.sbox)! : undefined);
/** AES-128-CBC、SM4-ECB、改过 S 盒的 AES-128-CBC */
export const cipherLabel = (n: CipherSpec): string => (n.sbox ? '改过 S 盒的 ' : '') + (n.alg === 'AES' ? 'AES-' + n.key.length * 4 : n.alg) + '-' + n.mode;
const bytesText = (b: Uint8Array): string => { let o = ''; for (const x of b) o += String.fromCharCode(x); return o; };
/** 加密一段文本：密文每个字符一个字节；不行的（不填充、长度又不是整数倍）null */
export function sealText(n: CipherSpec, text: string): string | null {
  const c = engine(n);
  const out = c && encryptMode(c, n.mode, addPad(new TextEncoder().encode(text), c.blockSize, n.padding), n.iv ? hexBytes(n.iv) : null);
  return out ? bytesText(out) : null;
}
/** 解开一段密文（每个字符一个字节）：填充不对、不是合法的 UTF-8、再加密回去不一样的 null */
export function openText(n: CipherSpec, data: string): string | null {
  const b = new Uint8Array(data.length);
  for (let i = 0; i < data.length; i++) { const x = data.charCodeAt(i); if (x > 255) return null; b[i] = x; }
  const c = engine(n);
  const out = c && decryptMode(c, n.mode, b, n.iv ? hexBytes(n.iv) : null), plain = out && unpad(out, c.blockSize, n.padding);
  const text = plain ? utf8Text(plain) : null;
  return text !== null && sealText(n, text) === data ? text : null;
}

function evalNode(n: IrNode, s: IrSample, run: IrRun, trace: Map<IrNode, string> | null): Val {
  let v: Val;
  switch (n.op) {
    case 'path': {
      const segs = s.path.split('/');
      // '/a/b/c'.split('/') = ['', 'a', 'b', 'c']：去掉开头 drop 段
      v = n.drop > 0 ? '/' + segs.slice(1 + n.drop).join('/') : s.path;
      break;
    }
    case 'params': {
      const vals = (n.from === 'query' ? s.query : [...s.query, ...s.body]).map((x) => x.value);
      v = n.order === 'sorted' ? [...vals].sort() : vals;
      break;
    }
    case 'pairs': {
      const list = n.from === 'query' ? s.query : [...s.query, ...s.body];
      // sort 是稳定的：名字一样的照原来的先后
      const kv = n.order === 'sorted' ? [...list].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)) : list;
      v = kv.map((x) => x.name + n.eq + x.value);
      break;
    }
    case 'field': {
      const f = [...s.query, ...s.body].find((x) => x.name === n.name);
      if (!f) throw new IrError('这次请求里没有字段 ' + n.name);
      v = f.value;
      break;
    }
    case 'time': {
      const clock = run.clock ?? s.time;
      const t = clock - n.minus - n.runtime;
      v = String(n.unit === 's' ? Math.floor(t / 1000) : n.whole ? Math.floor(t / 1000) * 1000 : t);
      break;
    }
    case 'const': v = n.value; break;
    case 'digest': {
      const d = DIGESTS[n.alg];
      if (!d) throw new IrError('不认识的摘要算法 ' + n.alg);
      const fn = n.swap?.length || n.shifts ? swappedDigest(n.alg, n.swap ?? [], n.shifts) : d.fn;
      if (!fn) throw new IrError(n.alg + ' 的常量不能换');
      if (n.hmac !== undefined && (!d.block || n.enc || n.swap?.length || n.shifts)) throw new IrError('HMAC 不能这样用：' + n.alg);
      const text = asText(evalNode(n.of, s, run, trace));
      const msg = n.enc === 'utf16le' ? utf16leBytes(text) : new TextEncoder().encode(text);
      const bytes = n.hmac !== undefined ? hmac(n.alg, new TextEncoder().encode(n.hmac), msg) : fn(msg);
      v = n.out === 'base64' ? bytesBase64(bytes) : n.out === 'HEX' ? hexOf(bytes).toUpperCase() : hexOf(bytes);
      break;
    }
    case 'join': {
      const x = evalNode(n.of, s, run, trace);
      v = Array.isArray(x) ? x.join(n.sep) : x;
      break;
    }
    case 'base64': {
      const x = asText(evalNode(n.of, s, run, trace));
      let bytes: number[];
      if (n.utf8) bytes = utf8Bytes(x);
      else {
        bytes = [];
        for (let i = 0; i < x.length; i++) { const c = x.charCodeAt(i); if (c > 255) throw new IrError('有超过 255 的字符，不能按每个字符一个字节转 Base64'); bytes.push(c); }
      }
      v = base64Of(bytes, n.url, n.pad);
      if (n.table) v = toTable(v, n.table);
      break;
    }
    case 'concat': v = n.parts.map((p) => asText(evalNode(p, s, run, trace))).join(n.sep); break;
    case 'xor': {
      const x = asText(evalNode(n.of, s, run, trace));
      const L = n.key.length;
      if (!L) throw new IrError('密钥是空的');
      let out = '';
      for (let i = 0; i < x.length; i++) out += String.fromCharCode(x.charCodeAt(i) ^ n.key.charCodeAt((i + n.shift) % L));
      v = out;
      break;
    }
    case 'urlencode': v = encodeURIComponent(asText(evalNode(n.of, s, run, trace))); break;
    case 'slice': {
      const x = asText(evalNode(n.of, s, run, trace));
      if (n.from < 0 || n.to <= n.from || x.length < n.to) throw new IrError('不够长，取不到第 ' + (n.from + 1) + '～' + n.to + ' 个字符');
      v = x.slice(n.from, n.to);
      break;
    }
    case 'hex': {
      const x = asText(evalNode(n.of, s, run, trace));
      let bytes: number[];
      if (n.utf8) bytes = utf8Bytes(x);
      else {
        bytes = [];
        for (let i = 0; i < x.length; i++) { const c = x.charCodeAt(i); if (c > 255) throw new IrError('有超过 255 的字符，不能按每个字符一个字节转十六进制'); bytes.push(c); }
      }
      let h = '';
      for (const b of bytes) h += (b < 16 ? '0' : '') + b.toString(16);
      v = n.upper ? h.toUpperCase() : h;
      break;
    }
    case 'cipher': {
      const x = sealText(n, asText(evalNode(n.of, s, run, trace)));
      if (x === null) throw new IrError(cipherLabel(n) + ' 加密不了：密钥、IV 或明文的长度不对');
      v = x;
      break;
    }
    case 'unknown': throw new IrError('认不出的一段：' + n.what);
  }
  if (trace) trace.set(n, asText(v));
  return v;
}

/** 执行管线：返回结果和每个节点的输出（定位哪一步对不上用）；有认不出的节点、输入里缺字段时 error */
export function runPipeline(root: IrNode, s: IrSample, run: IrRun = {}): { value: string; trace: Map<IrNode, string> } | { error: string } {
  const trace = new Map<IrNode, string>();
  try {
    return { value: asText(evalNode(root, s, run, trace)), trace };
  } catch (e) {
    if (e instanceof IrError) return { error: e.message };
    throw e;
  }
}

/** 管线里有没有认不出的节点 */
export function hasUnknown(n: IrNode): boolean {
  if (n.op === 'unknown') return true;
  if ('of' in n) return hasUnknown(n.of);
  if (n.op === 'concat') return n.parts.some(hasUnknown);
  return false;
}

/** 这一页看不出来、先按常见写法写的地方（各步的 unsure 合在一起） */
export function unsureOf(n: IrNode): string[] {
  const own = 'unsure' in n && n.unsure ? n.unsure : [];
  const kids = 'of' in n ? unsureOf(n.of) : n.op === 'concat' ? n.parts.flatMap(unsureOf) : [];
  // 同一句话挂在几步上（里外两层 Base64 都看不出写法……）只写一次
  return [...new Set([...kids, ...own])];
}

/** 按先算输入、再算自己的顺序列出节点（显示成第 1、2、3… 步） */
export function stepsOf(root: IrNode): IrNode[] {
  const out: IrNode[] = [];
  const walk = (n: IrNode): void => {
    if ('of' in n) walk(n.of);
    if (n.op === 'concat') n.parts.forEach(walk);
    out.push(n);
  };
  walk(root);
  return out;
}

/**
 * 这一页各个请求里，转字节的各步（Base64、十六进制）的输入是不是都只有 ASCII 字符。有一个请求跑不完的（有认不出的一段、缺字段）不算，
 * 一个请求都跑不完时说不上来：照节点上写的写（都不算）
 */
export function asciiSteps(root: IrNode, samples: IrSample[], clock?: (s: IrSample, i: number) => number | undefined): (n: IrNode) => boolean {
  const traces = samples.map((s, i) => runPipeline(root, s, { clock: clock?.(s, i) })).flatMap((r) => ('error' in r ? [] : [r.trace]));
  return (n) => ('of' in n) && traces.length > 0 && traces.every((t) => /^[\x00-\x7f]*$/.test(t.get(n.of) ?? '\u0080'));
}
/** 各步写成一行一行的（面板、证据包、简报同一份）：「第 1 步：…」。samples：这一页的请求（按它们的输入写转字节的那几步） */
export function stepLines(root: IrNode, samples: IrSample[] = [], clock?: (s: IrSample, i: number) => number | undefined): { steps: IrNode[]; no: Map<IrNode, number>; lines: string[] } {
  const steps = stepsOf(root);
  const no = new Map<IrNode, number>(steps.map((n, i) => [n, i + 1]));
  const ascii = asciiSteps(root, samples, clock);
  return { steps, no, lines: steps.map((n, i) => '第 ' + (i + 1) + ' 步：' + stepText(n, no, ascii)) };
}

/** 一步写成人话；no：各个节点是第几步（concat 写它连起来的是哪几步） */
/** 改过的常量写成人话（和面板「与标准不同的地方」同一种写法）：代码里写的超过 32 位的照原样，后面写按 32 位算的值 */
function swapText(sw: readonly ConstSwap[]): string {
  const hx = (x: number): string => '0x' + (x >>> 0).toString(16).padStart(8, '0');
  return sw.length + ' 个常量和标准不同：' + sw.map((x) => hx(x.from) + ' 改成了 ' + (x.text ? x.text + '（按 32 位算是 ' + hx(x.to) + '）' : hx(x.to))).join('、');
}
/**
 * Base64 那一步。2026-12-16 用户（match/12）：「如果这一步实际由浏览器原生 btoa 完成……请写出『浏览器自带 btoa』，不要把它完全抹成通用 Base64」
 * 「如果无法确认具体实现，至少不要把 btoa 场景写成 UTF-8 语义」。same：这一页这一步的字都是 ASCII、按 UTF-8 转字节又没有依据
 */
function base64Text(n: Extract<IrNode, { op: 'base64' }>, from: string, same: boolean): string {
  if (n.table) return from + (same ? '' : n.utf8 ? '按 UTF-8 转成字节，再' : '每个字符当一个字节，') + '转成 Base64，字母表是脚本里的 ' + JSON.stringify(n.table) + (same || !n.pad ? '（' + [...(same ? [SAME_BYTES] : []), ...(n.pad ? [] : ['不带 ='])].join('；') + '）' : '');
  if (n.by === 'btoa') {
    return from + (n.utf8 && !same ? '按 UTF-8 转成字节，再' : '') + '用浏览器自带的 btoa 转成 Base64' + (same ? '（' + SAME_BYTES + '）' : n.utf8 ? '' : '（每个字符当一个字节）')
      + (n.url ? '，+ / 换成 - _' : '') + (n.pad ? '' : '，去掉末尾的 =');
  }
  if (same) return from + '转成' + (n.url ? ' URL 写法的' : ' ') + 'Base64（' + SAME_BYTES + (n.pad ? '' : '；不带 =') + '）';
  return from + (n.utf8 ? '按 UTF-8 转成字节，' : '') + '再' + (n.url ? ' URL 写法的' : ' ') + 'Base64' + (n.pad ? '' : '（不带 =）');
}
const SAME_BYTES = '这一页都是 ASCII 字符，一个字符一个字节';
/** 密钥、IV：都是可见字符的写成字符串，别的写十六进制 */
function secretText(hex: string): string {
  const t = bytesText(hexBytes(hex) ?? new Uint8Array(0));
  return /^[\x20-\x7e]+$/.test(t) ? JSON.stringify(t) : '十六进制 ' + hex;
}
/**
 * ascii：这一页各个请求里，这个节点的输入是不是都只有 ASCII 字符（asciiSteps 算的）。不给：照节点上写的写。
 * 都是 ASCII 时按 UTF-8 还是每个字符当一个字节转出来一样：没有依据的不说是 UTF-8
 */
export function stepText(n: IrNode, no: Map<IrNode, number>, ascii?: (n: IrNode) => boolean): string {
  const q = (x: string): string => JSON.stringify(x);
  switch (n.op) {
    case 'path': return '接口路径' + (n.drop ? '（去掉开头的 ' + n.drop + ' 段）' : '');
    case 'params': return (n.from === 'query' ? '其余地址参数的值' : '其余地址参数和请求体字段的值') + (n.order === 'sorted' ? '，按字典序排好' : '，照原来的先后');
    case 'field': return '字段 ' + n.name + ' 的值';
    case 'pairs': return (n.from === 'query' ? '其余地址参数' : '其余地址参数和请求体字段') + '写成「名字' + n.eq + '值」' + (n.order === 'sorted' ? '，按名字的字典序排好' : '，照原来的先后');
    // 2026-12-14 用户转来的 match/1：加上的（minus 是负数）写「加上 … 毫秒」（秒的那一步也是按毫秒加的）；whole：毫秒只到整秒
    case 'time': return '发请求的时间（' + (n.unit === 's' ? '秒' : n.whole ? '毫秒，到整秒、末三位是 000' : '毫秒') + '）'
      + (n.minus > 0 ? '减去 ' + n.minus : n.minus < 0 ? '加上 ' + -n.minus + ' 毫秒' : '') + (n.runtime ? (n.minus ? '，再' : '') + '减去 ' + n.runtime + '（页面运行时算的偏移，各次相同）' : '');
    case 'const': return '常量 ' + q(n.value);
    case 'join': return '把第 ' + no.get(n.of) + ' 步拼成一串' + (n.sep ? '，中间用 ' + q(n.sep) : '');
    case 'base64': return base64Text(n, '第 ' + no.get(n.of) + ' 步', n.utf8 && !n.utf8By && !!ascii?.(n));
    case 'concat': return '用 ' + q(n.sep) + ' 把第 ' + n.parts.map((p) => no.get(p)).join('、') + ' 步连起来';
    case 'xor': return '第 ' + no.get(n.of) + ' 步逐字符和密钥 ' + q(n.key) + (n.shift ? '（从第 ' + (n.shift + 1) + ' 个字符起）' : '') + '循环异或';
    case 'urlencode': return '第 ' + no.get(n.of) + ' 步 URL 编码（放进地址里）';
    case 'slice': return '取第 ' + no.get(n.of) + ' 步的第 ' + (n.from + 1) + '～' + n.to + ' 个字符';
    case 'hex': return '第 ' + no.get(n.of) + ' 步' + (n.utf8 && ascii?.(n) ? '' : n.utf8 ? '按 UTF-8 转成字节，' : '每个字符当一个字节，') + '写成十六进制（' + (n.upper ? '大写' : '小写') + (n.utf8 && ascii?.(n) ? '；' + SAME_BYTES : '') + '）';
    case 'digest': return '第 ' + no.get(n.of) + ' 步按 ' + (n.enc === 'utf16le' ? 'UTF-16（小端，每个字符两个字节）转成字节算' : 'UTF-8 转成字节算')
      + (n.swap?.length || n.shifts ? '改过的 ' + n.alg + '（' + [...(n.swap?.length ? [swapText(n.swap)] : []), ...(n.shifts ? ['左移的位数是 ' + n.shifts.join('、')] : [])].join('；') + '，别的常量与标准相同）' : n.hmac !== undefined ? ' HMAC-' + n.alg + '（密钥 ' + q(n.hmac) + '）' : ' ' + n.alg) + '，写成' + (n.out === 'base64' ? ' Base64' : '十六进制（' + (n.out === 'HEX' ? '大写' : '小写') + '）');
    case 'cipher': return '第 ' + no.get(n.of) + ' 步按 UTF-8 转成字节，用 ' + cipherLabel(n) + ' 加密（密钥 ' + secretText(n.key) + (n.iv !== undefined ? '，IV ' + secretText(n.iv) : '') + '，'
      + (n.padding === 'None' ? '不填充' : '填充 ' + (n.padding === 'Zero' ? '补 0' : n.padding)) + '）';
    case 'unknown': return '认不出：' + n.what;
  }
}

/** 一组样本对不上的地方：第一处和期望不同的节点（期望由调用方给，例如从解出的明文得到的各段） */
export interface IrFail { sample: number; at: IrNode | null; got: string | null; want: string; error?: string }

export interface IrVerdict {
  /** 样本组数 */
  n: number;
  /** 算出的和线上的值逐字相同的组数 */
  exact: number;
  fails: IrFail[];
  /** 管线里有认不出的节点 */
  unknown: boolean;
  /** 这一页看不出来、先按常见写法写的地方（见 IrNode 的 unsure） */
  unsure: string[];
  /** 3 组以上、全部逐字相同、没有认不出的节点、没有看不出来的地方（开发流程文档的 L3） */
  confirmed: boolean;
}

/**
 * 用多组样本逐字验证。每组：按注入的时钟执行，算出的和线上的值（root 是 urlencode 时：解码前的值和 value 比，编码后的和地址里原样的 raw 比）逐字相同才算；
 * 不同时按先算输入的顺序找第一处和期望（expect 给的那几个节点的期望输出）不同的节点
 */
export function verifyPipeline(root: IrNode, samples: IrSample[], o: { clock?: (s: IrSample, i: number) => number | undefined; expect?: (s: IrSample, i: number) => Map<IrNode, string> | null } = {}): IrVerdict {
  const unknown = hasUnknown(root);
  const order = stepsOf(root);
  const fails: IrFail[] = [];
  let exact = 0;
  samples.forEach((s, i) => {
    const r = runPipeline(root, s, { clock: o.clock?.(s, i) });
    if ('error' in r) { fails.push({ sample: i, at: null, got: null, want: s.value, error: r.error }); return; }
    const exp = o.expect?.(s, i) ?? null;
    // root 是 urlencode：值比解码前的，原样的写法比编码后的
    const enc = root.op === 'urlencode';
    const decoded = enc ? r.trace.get(root.of)! : r.value;
    const rawOk = !enc || s.raw === undefined || r.value === s.raw;
    if (decoded === s.value && rawOk) { exact++; return; }
    let at: IrNode | null = null;
    if (exp) for (const n of order) { const w = exp.get(n); if (w !== undefined && r.trace.get(n) !== w) { at = n; break; } }
    if (!at && decoded === s.value && !rawOk) at = root;
    fails.push({ sample: i, at, got: at ? r.trace.get(at) ?? null : decoded, want: at ? exp?.get(at) ?? (at === root ? s.raw ?? s.value : s.value) : s.value });
  });
  const unsure = unsureOf(root);
  return { n: samples.length, exact, fails, unknown, unsure, confirmed: !unknown && !unsure.length && samples.length >= 3 && exact === samples.length };
}
