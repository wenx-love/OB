/**
 * 2026-12-14 未知自定义算法第 5 步（用户「做」）：标准规则、XOR 信封、摘要拼法都解释不了的字段，用同一接口的几次请求，
 * 在小范围里搜一条能执行的管线（core/algorithm-ir.ts），每一条都用全部样本逐字核对。
 *
 * 怎么搜（短的、认不出的少的优先）：
 *   - 从外往里剥：URL 编码、Base64（标准 / URL 写法、带不带 =；字节按 UTF-8 或每个字节一个字符）、十六进制、
 *     和常量密钥循环异或（密钥只从写字段的函数里的字面量来，不猜）；
 *   - 剥到里面用拼接解释：字段、接口路径、参数的值按字典序或原顺序拼、参数写成「名字=值」再拼，以及它们的 Base64、URL 编码；
 *     各次都一样的一段是常量；各次不一样的数字试着当时间（毫秒 / 秒；减去的数从字面量里找，剩下的偏移各次相同）；
 *     各次不一样、又不是时间的一段，往里再剥一层试试，还不行就是认不出的一段（管线不能执行，不算定了）；
 *   - 摘要：值算摘要各次都对上的才算——字段、参数串这些直接试；记录加密调用记到的中间值（锚点）也试，锚点再用上面的办法解释。
 * 这一页看不出来的照实记进 unsure（有它就不算定了）：两种来源各次的值都一样、字典序和原顺序拼出来一样、Base64 的写法看不出、
 * 十六进制的大小写看不出、减去的数脚本里没有、字段各次都一样（分不出是字段还是写死的常量），
 * 以及（2026-12-14 DeepSeek 任务 G、独立复核）值里没有要编码的字（先做没做 URL 编码看不出）、参数串算没算请求体字段或地址参数、
 * 字段每次都是空的、几个字段正好是全部参数、常量像是当时的时间或日期。
 * 有上限：层数、每一层的候选数、总时间（到了就停，用已经找到的）。只做本地的纯计算。
 */
import { DIGESTS, hexOf, base64Of, swappedDigest, utf16leBytes, type Bytes, type ConstSwap, type DigestName } from './algo-kit.js';
import type { CryptoFinding } from './crypto-detect.js';
import { cutDigests, digestsOfSize, keyLike, rareDigests, recomputeDigest, valueShape, variantsFromFindings, type Atom, type DigestKind, type DigestMatch } from './field-verdict.js';
import { digestStdOf } from './digest-pipeline.js';
import { cipherLabel, cipherSpec, fromTable, isB64Table, isCipherSpec, openText, runPipeline, stepsOf, toTable, verifyPipeline, type CipherSpec, type IrNode, type IrSample, type IrVerdict } from './algorithm-ir.js';
import { settleByBtoa } from './btoa-settle.js';
import { samePipeline, timeSkewLimit } from './site-rules.js';
import { heldPulled } from './held-time.js';

/** 记到的一个中间值：key 是它是什么（例如「btoa 第 1 次的实参」），values 和样本一一对应（这次没记到的是 undefined） */
export interface SearchAnchor { key: string; label: string; values: (string | undefined)[] }

export interface SearchInput {
  samples: IrSample[];
  /** 写字段的函数里的字面量（字符串、数字）：常量、密钥、减去的数只从这里认 */
  consts?: string[];
  anchors?: SearchAnchor[];
  /** 记到的交给浏览器自带 btoa 的实参（定 Base64 的写法，同第 4 步） */
  btoaArgs?: string[];
  /** 写它的代码里看得出排序（有 .sort()）：参数按字典序和照原来的先后这一页分不出时，按字典序、不记 unsure */
  sortedHint?: boolean;
  /** 这个字段在地址里：最后一步是 URL 编码 */
  inQuery?: boolean;
  /** 2026-12-14（match/1）：页面脚本里认出的、常量改过的摘要（crypto-detect 的结果）：摘要那一步也按改过的常量试 */
  findings?: CryptoFinding[];
  /** 2026-12-25：脚本里换过顺序的 Base64 字母表（value-envelope.ts 的 base64Tables）；consts 里正好是 64 个不同字符的也算 */
  tables?: string[];
  /** 2026-12-25：已经在一个值上解开了的分组加密（cipher-pipeline.ts），或者规则里存的 */
  ciphers?: CipherSpec[];
  /** 改过常量的摘要（规则里存的那几种；换一页再搜时手里没有那段脚本） */
  variants?: DigestVariant[];
  /** 最多用多少毫秒（默认 300） */
  budgetMs?: number;
  /** 测试用：取当前时间 */
  now?: () => number;
}

export interface SearchResult {
  root: IrNode;
  /** 各样本注入的时钟（管线里有时间那一步时） */
  clocks: (number | undefined)[];
  verdict: IrVerdict;
  /** 核对过的候选有几条（证据包里写） */
  tried: number;
  ms: number;
  /** 时间到了没搜完 */
  cut: boolean;
}

/** 常量改过的一种摘要：哪种算法、哪几个常量换成了什么 */
export interface DigestVariant { alg: DigestName; swap: ConstSwap[]; shifts?: number[] }

type Vals = string[];
interface Term { node: IrNode; vals: Vals; cost: number; notes: string[]; kinds?: Set<string>; /** 「两种来源各次的值都一样」第 4 条以后的条数：不算进代价（和以前一样排先后） */ over?: number; /** 值里的时间当来源时：各样本的时钟 */ clocks?: number[] }
interface Cand { node: IrNode; cost: number; clocks?: number[]; unknown: boolean }

const MAX_DEPTH = 3;
const MAX_LEN = 8192;
const KBEST = 6;
const GAP_NEXT = 6;
const JOIN_SEPS = ['', ',', '&', '|', ';', '_', '-', '#', ':', '@', ' '];
const PAIR_SEPS = ['&', ',', ';', '|', ''];
const DAY = 86_400_000;

const q = (s: string): string => JSON.stringify(s);
/** 加「」：里面已经有「」的换成『』 */
const qq = (s: string): string => '「' + s.replace(/「/g, '『').replace(/」/g, '』') + '」';
const esc = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const key = (v: Vals): string => v.join('\u0001');
const allSame = (v: Vals): boolean => v.every((x) => x === v[0]);
/** 去掉说明和记号，比较两条管线是不是同一种算法 */
const shape = (n: IrNode): string => JSON.stringify(n, (k, x) => (k === 'ev' || k === 'unsure' ? undefined : x));
const withNotes = <T extends IrNode>(n: T, notes: string[]): T => {
  if (!notes.length) return n;
  const own = 'unsure' in n && n.unsure ? n.unsure : [];
  return { ...n, unsure: [...new Set([...own, ...notes])] };
};

/** Base64 写法的两条（btoa 定得了的）；别的「分不出」不能挂在 Base64 那一步上：btoa 定写法时那一步的 unsure 整个去掉（btoa-settle） */
const isB64Note = (s: string): boolean => s.startsWith('Base64 是标准写法') || s.startsWith('Base64 带不带 =');
function attach(n: IrNode, notes: string[]): IrNode {
  if (!notes.length) return n;
  if (n.op === 'base64') {
    const rest = notes.filter((x) => !isB64Note(x));
    return withNotes({ ...n, of: attach(n.of, rest) }, notes.filter(isB64Note));
  }
  return withNotes(n, notes);
}

function utf8Bytes(s: string): number[] { return Array.from(new TextEncoder().encode(s)); }
function latin1Of(bytes: number[]): string { let o = ''; for (const b of bytes) o += String.fromCharCode(b); return o; }
function utf8Of(bytes: number[]): string | null { try { return new TextDecoder('utf-8', { fatal: true }).decode(new Uint8Array(bytes)); } catch { return null; } }
const ascii = (bytes: number[]): boolean => bytes.every((b) => b < 0x80);
/** 可读的字符占多少 */
function printable(s: string): number {
  if (!s.length) return 0;
  let ok = 0;
  for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); if ((c >= 0x20 && c < 0x7f) || c === 9 || c === 10 || c === 13 || c >= 0xa0) ok++; }
  return ok / s.length;
}
const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
function b64Decode(v: string, url: boolean): number[] | null {
  let s = v.replace(/=+$/, '');
  if (url) s = s.replace(/-/g, '+').replace(/_/g, '/');
  if (!/^[A-Za-z0-9+/]*$/.test(s) || s.length % 4 === 1) return null;
  const out: number[] = [];
  let acc = 0, bits = 0;
  for (const c of s) { acc = ((acc << 6) | B64.indexOf(c)) & 0xffffff; bits += 6; if (bits >= 8) { bits -= 8; out.push((acc >> bits) & 0xff); } }
  return out;
}
function b64Encode(bytes: number[], url: boolean, pad: boolean): string {
  let out = base64Of(Uint8Array.from(bytes));
  if (url) out = out.replace(/\+/g, '-').replace(/\//g, '_');
  return pad ? out : out.replace(/=+$/, '');
}

/** 一种来源说成人话（几个来源各次的值都一样时写进 unsure） */
function describe(n: IrNode): string {
  switch (n.op) {
    case 'field': return '字段 ' + n.name + ' 的值';
    case 'path': return '接口路径' + (n.drop ? '（去掉开头 ' + n.drop + ' 段）' : '');
    case 'params': return (n.from === 'query' ? '其余地址参数' : '其余地址参数和请求体字段') + '的值' + (n.order === 'sorted' ? '按字典序' : '照原来的先后');
    case 'pairs': return (n.from === 'query' ? '其余地址参数' : '其余地址参数和请求体字段') + '写成「名字' + n.eq + '值」' + (n.order === 'sorted' ? '按名字排序' : '照原来的先后');
    case 'join': return describe(n.of) + (n.sep ? '用 ' + q(n.sep) + ' 拼起来' : '直接拼起来');
    case 'cipher': return describe(n.of) + '的 ' + cipherLabel(n) + ' 密文';
    case 'base64': return describe(n.of) + '的 Base64' + (n.table ? '（脚本里的字母表）' : '');
    case 'urlencode': return describe(n.of) + '的 URL 编码';
    case 'hex': return describe(n.of) + '的十六进制';
    case 'slice': return describe(n.of) + '的第 ' + (n.from + 1) + '～' + n.to + ' 个字符';
    case 'digest': return describe(n.of) + '的 ' + (n.swap?.length || n.shifts ? '改过的 ' : n.hmac !== undefined ? 'HMAC-' : '') + n.alg;
    case 'time': return '发请求时的时间（' + (n.unit === 's' ? '秒' : n.whole ? '毫秒，到整秒' : '毫秒') + '）';
    default: return n.op;
  }
}

/** 参数串那一族（参数的值、「名字=值」，从地址或者地址加请求体）：分隔符、排序不同的都算一族 */
function family(n: IrNode): { key: string; text: string } | null {
  if (n.op !== 'join' || (n.of.op !== 'params' && n.of.op !== 'pairs')) return null;
  const from = n.of.from === 'query' ? '其余地址参数' : '其余地址参数和请求体字段';
  return { key: n.of.op + ':' + n.of.from, text: from + (n.of.op === 'params' ? '的值' : '写成「名字' + n.of.eq + '值」') + '拼起来' };
}
/**
 * 两种来源各次的值都一样（这一页分不出用的是哪一个）时记的话；kind 相同的只记一次
 * （只有一个参数时，字段和十几种分隔符拼的参数串各次都一样：记一条，不记十几条）
 */
function altNote(a: IrNode, b: IrNode): { kind: string; text: string } {
  const fa = family(a), fb = family(b);
  if (fa && fb && fa.key === fb.key && a.op === 'join' && b.op === 'join') {
    if (a.sep !== b.sep) return { kind: 'sep:' + fa.key, text: '参数之间用什么隔开：这一页每次只有一个参数，分不出' };
    return { kind: 'order:' + fa.key, text: '参数按字典序还是照原来的先后拼：这一页两种拼出来一样' };
  }
  // 参数串只差算不算请求体字段（这一页请求体的字段值都是空的）：和没有请求体时记的是同一句话（bodyNote），换一页时规则按原话比
  if (fa && fb && a.op === 'join' && b.op === 'join' && a.of.op === b.of.op) return { kind: 'body:' + a.of.op, text: bodyNote(a) };
  return { kind: 'alt:' + (fb ? fb.key : shape(b)), text: qq(describe(a)) + '和' + qq(fb ? fb.text : describe(b)) + '这一页各次的值都一样，分不出是哪一个' };
}
/** 参数串那一步拼的是什么（不管从地址还是地址加请求体里取）：bodyNote、queryNote 里的来源，同一种拼法在哪一页都写成一样 */
function listText(n: IrNode, from: string): string {
  const of = n.op === 'join' ? n.of : n;
  return qq(from + (of.op === 'pairs' ? '写成「名字' + of.eq + '值」' : '的值') + '拼起来');
}
/**
 * 2026-12-14（DeepSeek 任务 G 的 S04、P03）：参数串算没算请求体字段，这一页分不出（请求都没有请求体，或者请求体的字段值都是空的）时记的话。
 * 不管这一页是哪种情形、管线里用的是哪一种来源，都是这一句：换一页时规则按原话比（site-rules applyPage）
 */
const bodyNote = (n: IrNode): string => listText(n, '其余地址参数') + '算没算请求体字段：这一页分不出（请求体里有字段、值又不是空的请求分得出）';
/** 2026-12-14（独立复核 #4）：反过来，参数串算没算地址参数（这一页地址里没有别的参数，或者值都是空的） */
const queryNote = (n: IrNode): string => listText(n, '其余地址参数和请求体字段') + '算没算地址参数：这一页分不出（地址里有别的参数、值又不是空的请求分得出）';

interface Ctx {
  samples: IrSample[];
  n: number;
  consts: string[];
  numConsts: number[];
  /** 脚本里换过顺序的 Base64 字母表 */
  tables: string[];
  ciphers: CipherSpec[];
  pool: Term[];
  base: Term[];
  /** 值里直接有的时间（和它换个单位）：摘要的来源（timedTerms） */
  timed: Term[];
  /** 常量改过的摘要 */
  variants: DigestVariant[];
  anchors: SearchAnchor[];
  sortedHint: boolean;
  deadline: number;
  now: () => number;
  cut: boolean;
  memo: Map<string, Cand[]>;
  tried: number;
  /** 正在解释的这一段外面的几层（解开以后的文字）：里面写着的时间也当摘要的来源 */
  around: Vals[];
  /** 拼了盐的摘要：看过的几段、一共用了多少毫秒（saltedDigestOf） */
  salted: Map<string, Cand[]>;
  saltedMs: number;
}
const over = (c: Ctx): boolean => { if (c.cut) return true; if (c.now() > c.deadline) c.cut = true; return c.cut; };

// ── 来源（这次请求里能直接拿到的值，和它们的一层变换）──
function buildPool(c: Ctx): void {
  const S = c.samples;
  const terms: Term[] = [];
  const add = (node: IrNode, cost: number): Term | null => {
    const vals: Vals = [];
    for (const s of S) {
      const v = evalTerm(node, s);
      if (v === null) return null;
      vals.push(v);
    }
    if (vals.every((v) => v === '')) return null;
    const t = { node, vals, cost, notes: [] as string[] };
    terms.push(t);
    return t;
  };
  // 字段：每次请求里都有的
  const names = new Set<string>();
  for (const x of [...S[0].query, ...S[0].body]) names.add(x.name);
  for (const nm of names) if (S.every((s) => [...s.query, ...s.body].some((x) => x.name === nm))) add({ op: 'field', name: nm, ev: '各次请求的这一段都是字段 ' + nm + ' 的值' }, 1);
  // 接口路径（baseURL 的前缀可能没拼进去：去掉开头一两段）
  const segs = Math.min(...S.map((s) => s.path.split('/').length - 1));
  for (let d = 0; d <= Math.min(2, segs - 1); d++) add({ op: 'path', drop: d, ev: '各次请求的这一段都是自己的接口路径' + (d ? '（去掉开头 ' + d + ' 段）' : '') }, 1 + d);
  // 参数串
  const froms: ('query' | 'query+body')[] = S.some((s) => s.body.length) ? ['query', 'query+body'] : ['query'];
  for (const from of froms) {
    for (const order of ['given', 'sorted'] as const) {
      const pv: IrNode = { op: 'params', from, order };
      for (const sep of JOIN_SEPS) add({ op: 'join', sep, of: pv, ev: '各次请求的这一段都是' + describe(pv) + (sep ? '用 ' + q(sep) + ' 拼起来' : '直接拼起来') }, 2 + (order === 'sorted' ? 0.1 : 0) + (sep ? 0.05 : 0));
      const pp: IrNode = { op: 'pairs', from, order, eq: '=' };
      for (const sep of PAIR_SEPS) add({ op: 'join', sep, of: pp, ev: '各次请求的这一段都是' + describe(pp) + (sep ? '用 ' + q(sep) + ' 拼起来' : '直接拼起来') }, 2 + (order === 'sorted' ? 0.1 : 0) + (sep === '&' ? 0 : 0.05));
    }
  }
  const base = terms.slice();
  // 一层变换：Base64（UTF-8，四种写法）、URL 编码
  for (const t of base) {
    for (const url of [false, true]) for (const pad of [true, false]) {
      add({ op: 'base64', utf8: true, url, pad, of: t.node, ev: '各次请求的这一段都是' + describe(t.node) + '的' + (url ? ' URL 写法的' : ' ') + 'Base64' + (pad ? '' : '（不带 =）') }, t.cost + 1 + (url ? 0.1 : 0) + (pad ? 0 : 0.1));
    }
    if (t.vals.some((v) => encodeURIComponent(v) !== v)) add({ op: 'urlencode', of: t.node, ev: '各次请求的这一段都是' + describe(t.node) + '的 URL 编码' }, t.cost + 1);
  }
  // 各次的值都一样的来源合成一个（便宜的那个），分不出的话记下来
  const by = new Map<string, Term>();
  const out: Term[] = [];
  for (const t of terms.sort((a, b) => a.cost - b.cost)) {
    const k = key(t.vals);
    const had = by.get(k);
    if (!had) { by.set(k, t); out.push(t); continue; }
    // Base64 的四种写法各次一样：在用到它时按值定写法、记 unsure（见 b64Notes），这里不另记
    if (had.node.op === 'base64' && t.node.op === 'base64' && shape(had.node.of) === shape(t.node.of)) continue;
    // 参数排序：代码里有 .sort() 时用字典序那个
    const note = altNote(had.node, t.node);
    if (c.sortedHint && note.kind.startsWith('order:')) {
      const sorted = [had, t].find((x) => JSON.stringify(x.node).includes('"order":"sorted"'));
      if (sorted && sorted !== had) { sorted.notes = had.notes; sorted.kinds = had.kinds; sorted.over = had.over; by.set(k, sorted); out[out.indexOf(had)] = sorted; }
      continue;
    }
    had.kinds ??= new Set();
    if (had.kinds.has(note.kind)) continue;
    had.kinds.add(note.kind);
    // 2026-12-14（DeepSeek 任务 G 的 P01）：一条不少地记——换一页时规则按原话比，少记一条，那一页剩下的正好是它，就被当成定下来了。
    // 代价只算前 4 条（和以前一样排先后）
    if (!had.notes.includes(note.text)) { if (had.notes.length >= 4) had.over = (had.over ?? 0) + 1; had.notes.push(note.text); }
  }
  // ⑤ 各次的值都一样的来源（字段、只看了一个接口时的接口路径……）：分不出是取的它还是写死的常量
  for (const t of out) if (c.n > 1 && allSame(t.vals)) t.notes.push(qq(describe(t.node)) + '各次的值都一样，分不出是取的它还是写死的常量');
  // Base64 的写法：这一页的值看不出来的记下来
  for (const t of out) if (t.node.op === 'base64') t.notes.push(...b64Notes(t.vals, t.node.url, t.node.pad));
  c.pool = out;
  c.base = out.filter((t) => t.node.op === 'field' || t.node.op === 'path' || t.node.op === 'join');
}

/** 来源在一次请求里的值（没有时间那一步，不会有认不出的节点） */
function evalTerm(n: IrNode, s: IrSample): string | null {
  switch (n.op) {
    case 'field': { const f = [...s.query, ...s.body].find((x) => x.name === n.name); return f ? f.value : null; }
    case 'path': { const segs = s.path.split('/'); return n.drop > 0 ? '/' + segs.slice(1 + n.drop).join('/') : s.path; }
    case 'join': {
      const of = n.of;
      if (of.op === 'params') { const vals = (of.from === 'query' ? s.query : [...s.query, ...s.body]).map((x) => x.value); return (of.order === 'sorted' ? [...vals].sort() : vals).join(n.sep); }
      if (of.op === 'pairs') {
        const list = of.from === 'query' ? s.query : [...s.query, ...s.body];
        const kv = of.order === 'sorted' ? [...list].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)) : list;
        return kv.map((x) => x.name + of.eq + x.value).join(n.sep);
      }
      return null;
    }
    case 'base64': { const v = evalTerm(n.of, s); return v === null ? null : b64Encode(utf8Bytes(v), n.url, n.pad); }
    case 'urlencode': { const v = evalTerm(n.of, s); return v === null ? null : encodeURIComponent(v); }
    default: return null;
  }
}

/** Base64 的写法这一页的值看不出来时记的话 */
function b64Notes(vals: Vals, url: boolean, pad: boolean): string[] {
  const out: string[] = [];
  if (!url && !vals.some((v) => /[+/]/.test(v))) out.push('Base64 是标准写法（+ /）还是 URL 写法（- _）：这一页的值里这几个字符都没有');
  if (url && !vals.some((v) => /[-_]/.test(v))) out.push('Base64 是标准写法（+ /）还是 URL 写法（- _）：这一页的值里这几个字符都没有');
  if (pad && !vals.some((v) => /=$/.test(v))) out.push('Base64 带不带 =：这一页的值都不用补 =');
  if (!pad && !vals.some((v) => v.length % 4 !== 0)) out.push('Base64 带不带 =：这一页的值都不用补 =');
  return out;
}

// ── 时间 ──
/** (lo, hi] 里末尾 0 最多的整数（有几个时取离 mean 近的）；这一段是空的时取 mean 四舍五入 */
function roundest(lo: number, hi: number, mean: number): number {
  if (!(hi > lo)) return Math.round(mean);
  for (let p = 15; p >= 0; p--) {
    const step = 10 ** p;
    let best: number | null = null;
    for (let k = Math.floor(lo / step) + 1; k * step <= hi; k++) {
      if (best === null || Math.abs(k * step - mean) < Math.abs(best - mean)) best = k * step;
      if (k - Math.floor(lo / step) > 20) break;
    }
    if (best !== null) return best;
  }
  return Math.round(mean);
}
/**
 * 各次不一样的一段数字当成时间：发请求的时间减去它，各次差不多（timeSkewLimit：毫秒的 2 秒、秒的 3 秒以内）才算。
 * 2026-12-18（8e，match/1）：发请求以前页面停着的那部分先去掉（core/held-time.ts heldPulled）：差得多少、平均差、减去的数都按去掉以后的算；没停过的和原来一样
 */
function solveTime(texts: Vals, c: Ctx): { node: IrNode; clocks: number[] } | null {
  if (!texts.every((t) => /^-?\d{6,16}$/.test(t) && String(Number(t)) === t)) return null;
  const nums = texts.map(Number);
  for (const unit of ['ms', 's'] as const) {
    const scale = unit === 's' ? 1000 : 1;
    const d = heldPulled(nums.map((x, i) => c.samples[i].time - x * scale), c.samples.map((s) => s.held));
    const spread = Math.max(...d) - Math.min(...d);
    // 2026-12-14（DeepSeek 任务 G 的 N02）：和拿规则跑时（site-rules ruleRun 的 limit）用同一个数：这里认作时间的，规则那边也认
    if (spread > timeSkewLimit(unit, nums.every((x) => x % 1000 === 0))) continue;
    const mean = d.reduce((a, b) => a + b, 0) / d.length;
    let minus = 0, runtime = 0;
    const notes: string[] = [];
    let ev: string;
    if (Math.abs(mean) <= DAY) {
      // 平均差在各次能差的范围里（毫秒的 2 秒）：当成就是发请求的时间，没有偏移
      runtime = Math.abs(mean) <= timeSkewLimit('ms') ? 0 : Math.round(mean);
      ev = runtime ? '各次请求的这一段都等于发请求的时间' + (unit === 's' ? '（秒）' : '') + '减去页面运行时算的偏移 ' + runtime + '（各次相同）' : '各次请求的这一段都是发请求时的时间戳' + (unit === 's' ? '（秒）' : '（毫秒）');
    } else {
      // 减去的数：脚本里的字面量（秒的也试乘 1000），剩下的是页面运行时算的偏移。
      // 2026-12-14（match/1：Date.parse(new Date()) + 1e8）：加上的数也试（字面量当成负的减去的数；minus 小于 0 是加上）
      const lit = c.numConsts.flatMap((x) => (unit === 's' ? [x, x * 1000] : [x])).flatMap((x) => [x, -x]).filter((x) => x !== 0 && Math.abs(mean - x) <= DAY).sort((a, b) => Math.abs(mean - a) - Math.abs(mean - b))[0];
      if (lit !== undefined) {
        minus = lit;
        const rest = mean - lit;
        runtime = Math.abs(rest) <= timeSkewLimit('ms') ? 0 : Math.round(rest);
        ev = (lit < 0 ? '加上的 ' + -lit : '减去的 ' + lit) + ' 写在脚本里' + (runtime ? '；剩下的 ' + runtime + ' 各次请求都一样' : '');
      } else {
        // 秒的：各次都对得上的那一段里取最整的数（时间只到秒，减去的数只看得出在哪一秒里；不取平均的零头）
        minus = unit === 's' ? roundest(Math.max(...d) - 1000, Math.min(...d), mean) : Math.round(mean);
        ev = '各次请求的这一段都等于发请求的时间' + (minus < 0 ? '加上 ' + -minus : '减去 ' + minus);
        notes.push(minus < 0 ? '加上的 ' + -minus + ' 在脚本里没找到（这一页各次都对得上）' : '减去的 ' + minus + ' 在脚本里没找到（这一页各次都对得上）');
      }
    }
    const node = withNotes({ op: 'time', unit, minus, runtime, ev } as IrNode, notes);
    // 时钟：解出的这一段推回去（秒的：这一秒的开头）
    const clocks = nums.map((x) => x * scale + minus + runtime);
    return { node, clocks };
  }
  return null;
}

// ── 拼接 ──
interface Seg { t?: Term; gap?: true; at: number; len: number }
interface Sol { cost: number; segs: Seg[] }

/** 第 0 个样本按来源出现的位置分段（代价最小的前几种）；每一种再用全部样本核对 */
function explainConcat(T: Vals, depth: number, c: Ctx): Cand[] {
  const T0 = T[0];
  const L = T0.length;
  if (!L || L > MAX_LEN) return [];
  // 第 0 个样本里各来源出现的位置
  const occ = new Map<number, Term[]>();
  for (const t of c.pool) {
    const v = t.vals[0];
    if (!v) continue;
    // 一个字符的来源只在各次都出现时才用（不然到处都是）
    if (v.length === 1 && !t.vals.every((x, i) => T[i].includes(x))) continue;
    let from = 0, k = 0;
    while (k < 16) { const p = T0.indexOf(v, from); if (p < 0) break; (occ.get(p) ?? occ.set(p, []).get(p)!).push(t); from = p + 1; k++; }
  }
  const starts = [...occ.keys()].sort((a, b) => a - b);
  // 从后往前：bestOcc[p] 从 p 开始、第一段是来源（或已经到头）的；bestAny[p] 第一段也可以是空当
  const bestOcc: Sol[][] = new Array(L + 1);
  const bestAny: Sol[][] = new Array(L + 1);
  bestOcc[L] = [{ cost: 0, segs: [] }];
  bestAny[L] = bestOcc[L];
  const merge = (list: Sol[]): Sol[] => list.sort((a, b) => a.cost - b.cost).slice(0, KBEST);
  const nextStarts = (p: number): number[] => { const out: number[] = []; for (const s of starts) { if (s > p) { out.push(s); if (out.length >= GAP_NEXT) break; } } return out; };
  for (let p = L - 1; p >= 0; p--) {
    const o: Sol[] = [];
    for (const t of occ.get(p) ?? []) {
      const len = t.vals[0].length;
      for (const rest of bestAny[p + len] ?? []) o.push({ cost: rest.cost + t.cost + 1 + (len === 1 ? 2 : 0), segs: [{ t, at: p, len }, ...rest.segs] });
    }
    bestOcc[p] = merge(o);
    const a: Sol[] = [...bestOcc[p]];
    for (const qd of [...nextStarts(p), L]) {
      for (const rest of bestOcc[qd] ?? []) a.push({ cost: rest.cost + 3, segs: [{ gap: true, at: p, len: qd - p }, ...rest.segs] });
    }
    bestAny[p] = merge(a);
  }
  const out: Cand[] = [];
  let checked = 0;
  for (const sol of bestAny[0] ?? []) {
    if (over(c) || checked >= 12) break;
    checked++;
    const cand = validate(sol, T, depth, c);
    if (cand) out.push(cand);
  }
  return out;
}

/** 一种分段用全部样本核对：各次按同样的来源顺序都对得上；空当按各次的值定成常量、时间、往里再剥一层，或者认不出 */
function validate(sol: Sol, T: Vals, depth: number, c: Ctx): Cand | null {
  if (sol.segs.length === 1 && sol.segs[0].gap) return explainGap(T, depth, c, true);
  // 空当太多的不核对：几个惰性的空当一起回溯会很慢（单次正则里看不了时间）
  if (sol.segs.filter((x) => x.gap).length > 5) return null;
  const gapTexts: Vals[] = sol.segs.filter((s) => s.gap).map(() => []);
  for (let i = 0; i < c.n; i++) {
    const re = new RegExp('^' + sol.segs.map((s) => (s.gap ? '([\\s\\S]*?)' : esc(s.t!.vals[i]))).join('') + '$');
    const m = re.exec(T[i]);
    if (!m) return null;
    gapTexts.forEach((g, k) => g.push(m[k + 1]));
  }
  const parts: IrNode[] = [];
  let cost = 0, unknown = false;
  let clocks: number[] | undefined;
  let gi = 0;
  for (const s of sol.segs) {
    if (s.t) {
      parts.push(attach(s.t.node, s.t.notes));
      cost += s.t.cost + (s.t.notes.length - (s.t.over ?? 0)) * 5;
      continue;
    }
    const g = gapTexts[gi++];
    if (g.every((x) => x === '')) continue;
    const sub = explainGap(g, depth, c, false);
    if (!sub) return null;
    if (sub.clocks) {
      if (clocks && sub.clocks.some((x, i) => x !== clocks![i])) return null;
      clocks = sub.clocks;
    }
    parts.push(sub.node);
    cost += sub.cost;
    unknown ||= sub.unknown;
  }
  if (!parts.length) return null;
  const node: IrNode = parts.length === 1 ? parts[0] : { op: 'concat', sep: '', parts, ev: '各次请求的值都由这几段依次拼成' };
  return { node, cost: cost + parts.length, clocks, unknown };
}

/**
 * 压平以后的整棵树上查两件事（拼接有几处会拼出来：validate、两头切、按分隔符切，所以放在最后统一查）：
 *   - 每个拼接查 fieldRun；
 *   - 各次都一样的一段（常量）不是脚本里的字面量（或者字面量和分隔符拼成的），这一页又有各次都不变的来源：
 *     这段可能是从那个来源算出来的（异或、转十六进制以后各次也都一样），和写死的分不出。
 */
function runNotes(n: IrNode, c: Ctx): IrNode {
  // 参数串：各次的参数名都一样（照原来先后的比名字的先后，按字典序的比有哪些名字）时，全部参数和固定的这几个字段分不出
  if (n.op === 'join' && (n.of.op === 'params' || n.of.op === 'pairs')) {
    const of = n.of;
    const names = (sm: IrSample): string => {
      const list = (of.from === 'query' ? sm.query : [...sm.query, ...sm.body]).map((x) => x.name);
      return JSON.stringify(of.order === 'sorted' ? [...list].sort() : list);
    };
    const n0 = names(c.samples[0]);
    if (c.n > 1 && c.samples.every((sm) => names(sm) === n0)) {
      const fam = family(n)!;
      return withNotes(n, [qq(fam.text) + '用的是全部参数，还是固定的这几个：这一页各次的参数名都一样，分不出（换个参数不一样的接口再看）']);
    }
    return n;
  }
  if (n.op === 'concat') {
    const parts = n.parts.map((p) => runNotes(p, c));
    const run = n.sep === '' ? fieldRun(parts, c) ?? allParamsRun(parts, c) : null;
    if (run) parts[run.at] = withNotes(parts[run.at], [run.note]);
    return { ...n, parts };
  }
  if (n.op === 'const') {
    // 2026-12-14（独立复核 #2）：常量里有一段像发请求时的时间（或那一天的日期）：这一页的请求离得太近（同一秒、同一天），它才各次都一样
    const tl = timeLikeIn(n.value, c.samples);
    if (tl) return withNotes(n, ['值里各次都一样的 ' + q(tl) + ' 像是发请求时的时间（或日期）：这一页的请求离得太近，分不出是写死的还是当时的时间（隔一阵再发的请求分得出）']);
    if (n.unsure?.length || grounded(n.value, c)) return n;
    const fixed = c.base.filter((t) => c.n > 1 && allSame(t.vals) && t.vals[0] !== '').slice(0, 2);
    if (!fixed.length) return n;
    const shown = n.value.length > 12 ? n.value.slice(0, 12) + '…' : n.value;
    return withNotes(n, [fixed.map((t) => qq(describe(t.node))).join('') + '各次都一样：值里各次都一样的 ' + q(shown) + ' 是写死的，还是从它算出来的，这一页分不出']);
  }
  if ('of' in n) return { ...n, of: runNotes(n.of, c) } as IrNode;
  return n;
}

/** 常量能不能由脚本里的字面量和分隔符（ASCII 的标点、空格：中文这类字不算）拼成 */
function grounded(v: string, c: Ctx): boolean {
  const ok: boolean[] = new Array(v.length + 1).fill(false);
  ok[0] = true;
  for (let i = 0; i < v.length; i++) {
    if (!ok[i]) continue;
    if (/[\x20-\x2f\x3a-\x40\x5b-\x60\x7b-\x7e]/.test(v[i])) ok[i + 1] = true;
    for (const lit of c.consts) if (lit.length <= v.length - i && v.startsWith(lit, i)) ok[i + lit.length] = true;
  }
  return ok[v.length];
}

/**
 * 两个以上字段（中间可以夹常量）依次拼成的一段，各次都等于参数串（参数的值按字典序或原顺序拼、「名字=值」拼）：
 * 页面写的是哪一种这一页分不出（参数串那一边记着「分不出」，这一边也要记，不然挑代价小的会挑到更具体、却分不出的这一种）
 */
function fieldRun(parts: IrNode[], c: Ctx): { at: number; note: string } | null {
  const joins = c.pool.filter((t) => family(t.node));
  if (!joins.length) return null;
  for (let i = 0; i < parts.length; i++) {
    if (parts[i].op !== 'field' && parts[i].op !== 'const') continue;
    const texts = c.samples.map(() => '');
    let fields = 0;
    for (let j = i; j < parts.length; j++) {
      const p = parts[j];
      if (p.op !== 'field' && p.op !== 'const') break;
      if (p.op === 'field') fields++;
      for (let k = 0; k < c.n; k++) texts[k] += p.op === 'const' ? p.value : evalTerm(p, c.samples[k]) ?? '\u0000';
      if (fields < 2) continue;
      // 两头的常量里可以多出各次都一样的前后缀（「&cat=…&size=…&」里的参数串是「cat=…&size=…」）
      const maxPre = parts[i].op === 'const' ? (parts[i] as { value: string }).value.length : 0;
      const maxPost = p.op === 'const' ? p.value.length : 0;
      const hit = joins.find((t) => {
        const v0 = t.vals[0];
        for (let at = texts[0].indexOf(v0); at >= 0 && at <= maxPre; at = texts[0].indexOf(v0, at + 1)) {
          const pre = texts[0].slice(0, at), post = texts[0].slice(at + v0.length);
          if (post.length <= maxPost && t.vals.every((v, k) => texts[k] === pre + v + post)) return true;
        }
        return false;
      });
      if (!hit) continue;
      const fs = parts.slice(i, j + 1).filter((x) => x.op === 'field');
      return { at: parts.indexOf(fs[0]), note: fs.map((x) => qq(describe(x))).join('') + '依次拼起来，还是' + qq(family(hit.node)!.text) + '：这一页各次都一样，分不出' };
    }
  }
  return null;
}

/**
 * 2026-12-14（独立复核 #3）：两个以上字段（中间可以夹常量）依次拼成的一段，这几个字段正好是每个请求的全部参数（地址里的，或者地址加请求体的）：
 * 页面写的是固定的这几个，还是全部参数（按名字排好、写成「名字:值」这些拼法管线里没有，fieldRun 比不出来），这一页分不出
 */
function allParamsRun(parts: IrNode[], c: Ctx): { at: number; note: string } | null {
  for (let i = 0; i < parts.length; i++) {
    if (parts[i].op !== 'field') continue;
    const fs: IrNode[] = [];
    let j = i;
    for (; j < parts.length && (parts[j].op === 'field' || parts[j].op === 'const'); j++) if (parts[j].op === 'field') fs.push(parts[j]);
    const names = [...new Set(fs.map((x) => (x.op === 'field' ? x.name : '')))].sort().join('\u0001');
    const covers = (list: (s: IrSample) => { name: string }[]): boolean => c.samples.every((s) => [...new Set(list(s).map((x) => x.name))].sort().join('\u0001') === names);
    if (fs.length >= 2 && (covers((s) => s.query) || covers((s) => [...s.query, ...s.body]))) {
      return { at: i, note: fs.map((x) => qq(describe(x))).join('') + '依次拼起来：这几个正好是这一页每个请求的全部参数，分不出是固定的这几个还是全部参数（多带一个参数的请求分得出）' };
    }
    i = j;
  }
  return null;
}

/**
 * 常量里像发请求时的时间（10 位的秒、13 位的毫秒，和发请求的时间差一天以内）或那一天的日期（年月日，前后差两天以内）的一段：没有就 null
 */
function timeLikeIn(v: string, S: IrSample[]): string | null {
  for (const m of v.matchAll(/\d+/g)) {
    const d = m[0];
    if (d.length !== 10 && d.length !== 13) continue;
    const t = Number(d) * (d.length === 10 ? 1000 : 1);
    if (S.every((s) => Math.abs(s.time - t) <= DAY)) return d;
  }
  for (const m of v.matchAll(/(\d{4})([-/.]?)(\d{2})\2(\d{2})/g)) {
    const t = Date.UTC(Number(m[1]), Number(m[3]) - 1, Number(m[4]));
    if (S.every((s) => Math.abs(s.time - t) <= 2 * DAY)) return m[0];
  }
  return null;
}

/** 各次都一样的一段写成常量 */
function constCand(text: string, c: Ctx): Cand {
  const lit = c.consts.includes(text);
  // 常量里有各次都一样的来源的值（接口路径、不变的字段……）：分不出是写死的还是取的它
  const notes = c.n > 1 ? c.pool.filter((t) => allSame(t.vals) && t.vals[0].length >= (t.vals[0] === text ? 1 : 3) && text.includes(t.vals[0])).slice(0, 2)
    .map((t) => qq(describe(t.node)) + '各次的值都一样，分不出是取的它还是写死的常量') : [];
  return { node: withNotes({ op: 'const', value: text, ev: '各次请求的这一段都一样' + (lit ? '，写在脚本里' : '') } as IrNode, notes), cost: (lit ? 0.5 : 1) + notes.length * 5, unknown: false };
}
const timeCand = (tm: { node: IrNode; clocks: number[] }): Cand => ({ node: tm.node, cost: 2 + (('unsure' in tm.node && tm.node.unsure?.length) ? 5 : 0), clocks: tm.clocks, unknown: false });

const lcp = (g: Vals): number => { let k = 0; const m = Math.min(...g.map((x) => x.length)); while (k < m && g.every((x) => x[k] === g[0][k])) k++; return k; };
const lcs = (g: Vals, max: number): number => { let k = 0; while (k < max && g.every((x) => x[x.length - 1 - k] === g[0][g[0].length - 1 - k])) k++; return k; };
const back = (P: number, at: (k: number) => string, re: RegExp): number => { let k = P; while (k > 0 && re.test(at(k))) k--; return k; };
/**
 * 各次不一样的一段：两头各次都一样的部分是常量（分隔符这类），中间试时间或再往里剥。
 * 各次开头几位碰巧一样时要往回退再切：时间退过数字（「|1797…」切成「|」和时间），Base64 这类退过字母数字（「?MTAw…」切成「?」和 Base64）
 */
function splitGap(g: Vals, depth: number, c: Ctx): Cand | null {
  const minLen = Math.min(...g.map((x) => x.length));
  const P = lcp(g);
  const S = lcs(g, minLen - P);
  if (!P && !S) return null;
  const head = (k: number): string => g[0][k - 1];
  const tail = (k: number): string => g[0][g[0].length - k];
  const as = [P, back(P, head, /\d/), back(P, head, /[A-Za-z0-9+/_-]/)];
  const bs = [S, back(S, tail, /\d/), back(S, tail, /[A-Za-z0-9+/=_-]/)];
  let best: Cand | null = null;
  for (const a of [...new Set(as)]) for (const b of [...new Set(bs)]) {
    if (a + b >= minLen || (!a && !b)) continue;
    const mid = g.map((x) => x.slice(a, x.length - b));
    if (allSame(mid)) continue;
    let sub: Cand | null = null;
    const tm = solveTime(mid, c);
    if (tm) sub = timeCand(tm);
    else if (depth < MAX_DEPTH && mid.every((x) => x.length >= 4)) sub = explain(mid, depth + 1, c).filter((x) => !x.unknown)[0] ?? null;
    if (!sub) continue;
    const parts: Cand[] = [...(a ? [constCand(g[0].slice(0, a), c)] : []), sub, ...(b ? [constCand(g[0].slice(g[0].length - b), c)] : [])];
    const cand: Cand = { node: { op: 'concat', sep: '', parts: parts.map((p) => p.node), ev: '各次请求的这一段由这几段依次拼成' }, cost: parts.reduce((x, p) => x + p.cost, 0) + parts.length, clocks: sub.clocks, unknown: false };
    if (!best || cand.cost < best.cost) best = cand;
  }
  return best;
}

/** 各次都正好是一个来源的值 */
function wholeTerm(col: Vals, c: Ctx): Cand | null {
  const t = c.pool.find((x) => x.vals.every((v, i) => v === col[i]));
  return t ? { node: attach(t.node, t.notes), cost: t.cost + (t.notes.length - (t.over ?? 0)) * 5, ...(t.clocks ? { clocks: t.clocks } : {}), unknown: false } : null;
}

/**
 * 各次都有同样几个分隔符（字母数字、Base64 的 + / = 以外的字符，或者脚本里这样的字面量）：按它切开，各段分别解释
 * （「a.b.c」几段 Base64 用点连起来这类）。每一段都要解释得了
 */
function splitOnSeps(g: Vals, depth: number, c: Ctx): Cand | null {
  if (depth >= MAX_DEPTH) return null;
  const seps = new Set<string>();
  for (const x of c.consts) if (x.length <= 4 && /^[^A-Za-z0-9+/=]+$/.test(x)) seps.add(x);
  for (const ch of new Set(g[0].replace(/[A-Za-z0-9+/=]/g, ''))) seps.add(ch);
  let best: Cand | null = null;
  for (const sep of seps) {
    if (over(c)) break;
    const pieces = g.map((x) => x.split(sep));
    const k = pieces[0].length;
    if (k < 2 || k > 8 || pieces.some((p) => p.length !== k)) continue;
    const parts: Cand[] = [];
    let clocks: number[] | undefined;
    let ok = true;
    for (let j = 0; j < k && ok; j++) {
      if (j) parts.push(constCand(sep, c));
      const col = pieces.map((p) => p[j]);
      if (allSame(col)) { if (col[0]) parts.push(constCand(col[0], c)); continue; }
      const tm = solveTime(col, c);
      // 2026-12-25（{"ts":…,"page":"1","sign":"摘要"}）：不到 4 个字符的一段，各次都正好是一个来源的值就是它；长的先往里剥，剥不出的去掉两头的引号这类再剥（不多算一层）
      const sub = tm ? timeCand(tm) : col.every((x) => x.length >= 4) ? explain(col, depth + 1, c).filter((x) => !x.unknown)[0] ?? splitGap(col, depth, c) : wholeTerm(col, c);
      if (!sub || (sub.clocks && clocks && sub.clocks.some((x, i) => x !== clocks![i]))) { ok = false; break; }
      clocks ??= sub.clocks;
      parts.push(sub);
    }
    if (!ok) continue;
    const cand: Cand = { node: { op: 'concat', sep: '', parts: parts.map((p) => p.node), ev: '各次请求的这一段按 ' + q(sep) + ' 分成几段' }, cost: parts.reduce((x, p) => x + p.cost, 0) + parts.length, clocks, unknown: false };
    if (!best || cand.cost < best.cost) best = cand;
  }
  return best;
}

/** 一段空当：各次一样是常量；数字试时间；两头一样的切出来、按分隔符切开；再往里剥一层；都不行是认不出的一段（whole：整个值都是空当时不当常量） */
function explainGap(g: Vals, depth: number, c: Ctx, whole: boolean): Cand | null {
  if (allSame(g)) return whole ? null : constCand(g[0], c);
  const tm = solveTime(g, c);
  if (tm) return timeCand(tm);
  const sp = [splitGap(g, depth, c), splitOnSeps(g, depth, c)].filter((x): x is Cand => !!x).sort((x, y) => x.cost - y.cost)[0];
  if (sp) return sp;
  if (whole) return null;
  if (depth < MAX_DEPTH && g.every((x) => x.length >= 4)) {
    const sub = explain(g, depth + 1, c).filter((x) => !x.unknown)[0];
    if (sub) return sub;
  }
  return { node: { op: 'unknown', what: '一段各次不同的值（' + g[0].length + ' 个字符），不知道从哪来' }, cost: 50, unknown: true };
}

// ── 往里剥一层 ──
function peelUrl(T: Vals, depth: number, c: Ctx): Cand[] {
  if (!T.some((v) => /%[0-9A-Fa-f]{2}/.test(v))) return [];
  const inner: Vals = [];
  for (const v of T) {
    let d: string;
    try { d = decodeURIComponent(v); } catch { return []; }
    if (encodeURIComponent(d) !== v) return [];
    inner.push(d);
  }
  return explain(inner, depth + 1, c).map((x) => ({ ...x, node: { op: 'urlencode', of: x.node, ev: '各次请求的值都是 URL 编码过的' }, cost: x.cost + 1 }));
}

/** 字节写成里面的字符串：都是 ASCII 时按 UTF-8（最常见的写法，ASCII 时两种一样）；不是 ASCII 时 UTF-8 解得开的、和每个字节一个字符的都试 */
function innerTexts(bytes: number[][]): { utf8: boolean; vals: Vals }[] {
  if (bytes.every(ascii)) return [{ utf8: true, vals: bytes.map(latin1Of) }];
  const out: { utf8: boolean; vals: Vals }[] = [];
  const u = bytes.map(utf8Of);
  if (u.every((x) => x !== null)) out.push({ utf8: true, vals: u as Vals });
  out.push({ utf8: false, vals: bytes.map(latin1Of) });
  return out;
}

function peelBase64(T: Vals, depth: number, c: Ctx): Cand[] {
  if (!T.every((v) => v.length >= 8 && /^[A-Za-z0-9+/_-]+={0,2}$/.test(v))) return [];
  const sawUrl = T.some((v) => /[-_]/.test(v)), sawStd = T.some((v) => /[+/]/.test(v));
  if (sawUrl && sawStd) return [];
  const sawPad = T.some((v) => /=$/.test(v)), sawBare = T.some((v) => v.length % 4 !== 0);
  if (sawPad && sawBare) return [];
  if (sawPad && T.some((v) => v.length % 4 !== 0)) return [];
  const url = sawUrl;
  const pad = sawPad ? true : !sawBare;
  const bytes: number[][] = [];
  for (const v of T) { const b = b64Decode(v, url); if (!b || !b.length) return []; bytes.push(b); }
  // 解开再编回去要和原来的一样（不是 Base64 的、末尾多出位的不算）
  if (bytes.some((b, i) => b64Encode(b, url, pad) !== T[i])) return [];
  const notes = b64Notes(T, url, pad);
  const out: Cand[] = [];
  for (const it of innerTexts(bytes)) {
    for (const x of explain(it.vals, depth + 1, c)) {
      out.push({ ...x, node: withNotes({ op: 'base64', utf8: it.utf8, url, pad, of: x.node, ev: '各次请求的值都是' + (url ? ' URL 写法的' : ' ') + 'Base64' + (pad ? '' : '（不带 =）') }, notes), cost: x.cost + 1 + notes.length * 5 });
    }
  }
  return out;
}

/**
 * 2026-12-25：字母表是脚本里的（换过顺序、换了字符）。别的都解释不了才试。用错了表解出来是乱码：外层允许（里面可能再异或），
 * 里面几层只要读得通的，不然每一段都要拿乱码去试密钥，时间不够用
 */
function peelTables(T: Vals, depth: number, c: Ctx): Cand[] {
  if (!T.every((v) => v.length >= 8)) return [];
  const sawPad = T.some((v) => /=$/.test(v)), sawBare = T.some((v) => v.length % 4 !== 0);
  if (sawPad && sawBare) return [];
  const pad = sawPad ? true : !sawBare;
  const notes = !sawPad && !sawBare ? b64Notes(T, false, true).filter((x) => x.startsWith('Base64 带不带 =')) : [];
  const out: Cand[] = [];
  for (const table of c.tables) {
    if (over(c)) break;
    const bytes: number[][] = [];
    for (const v of T) {
      const std = fromTable(v, table), b = std === null ? null : b64Decode(std, false);
      if (!b?.length || toTable(b64Encode(b, false, pad), table) !== v) break;
      bytes.push(b);
    }
    if (bytes.length !== T.length) continue;
    for (const it of innerTexts(bytes)) {
      if (depth > 0 && it.vals.some((v) => printable(v) < 0.9)) continue;
      for (const x of explain(it.vals, depth + 1, c)) {
        out.push({ ...x, node: withNotes({ op: 'base64', utf8: it.utf8, url: false, pad, table, of: x.node, ev: '字母表写在脚本里，各次请求的值按它都解得开' + (pad ? '' : '（不带 =）') }, notes), cost: x.cost + 2 + notes.length * 5 });
      }
    }
  }
  return out;
}

function peelHex(T: Vals, depth: number, c: Ctx): Cand[] {
  if (!T.every((v) => v.length >= 8 && v.length % 2 === 0 && /^[0-9a-fA-F]+$/.test(v))) return [];
  const lower = T.some((v) => /[a-f]/.test(v)), upper = T.some((v) => /[A-F]/.test(v));
  if (lower && upper) return [];
  const bytes = T.map((v) => { const b: number[] = []; for (let i = 0; i < v.length; i += 2) b.push(parseInt(v.slice(i, i + 2), 16)); return b; });
  const notes = !lower && !upper ? ['十六进制是大写还是小写：这一页的值里没有字母'] : [];
  const out: Cand[] = [];
  for (const it of innerTexts(bytes)) {
    for (const x of explain(it.vals, depth + 1, c)) {
      out.push({ ...x, node: withNotes({ op: 'hex', utf8: it.utf8, upper, of: x.node, ev: '各次请求的值都是十六进制（' + (upper ? '大写' : '小写') + '）' }, notes), cost: x.cost + 1 + notes.length * 5 });
    }
  }
  return out;
}

/** 和脚本里的字面量循环异或（密钥只从字面量来；起点各种都试）：解出来要是可读的字符才往里试 */
function peelXor(T: Vals, depth: number, c: Ctx): Cand[] {
  if (T[0].length < 6) return [];
  const keys = c.consts.filter((k) => k.length >= 2 && k.length <= 64);
  const hits: { key: string; shift: number; inner: Vals; score: number }[] = [];
  let tries = 0;
  for (const k of keys) {
    for (let shift = 0; shift < k.length; shift++) {
      if (++tries > 4000 || over(c)) break;
      const x = (v: string): string => { let o = ''; for (let i = 0; i < v.length; i++) o += String.fromCharCode(v.charCodeAt(i) ^ k.charCodeAt((i + shift) % k.length)); return o; };
      const i0 = x(T[0]);
      const p0 = printable(i0);
      if (p0 < 0.95) continue;
      const inner = T.map(x);
      if (inner.some((v) => printable(v) < 0.95)) continue;
      hits.push({ key: k, shift, inner, score: p0 });
    }
  }
  const out: Cand[] = [];
  for (const h of hits.sort((a, b) => b.score - a.score).slice(0, 8)) {
    if (over(c)) break;
    for (const x of explain(h.inner, depth + 1, c)) {
      out.push({ ...x, node: { op: 'xor', key: h.key, shift: h.shift, of: x.node, ev: '密钥写在脚本里（' + q(h.key) + '）' }, cost: x.cost + 2 });
    }
  }
  return out;
}

/**
 * 2026-12-14（match/1：md5(时间) + "丨" + 时间/1000）：值里直接有发请求的时间（10 位的秒、13 位的毫秒）时，它也当摘要的来源：
 * 同一单位的，再加换个单位的（秒的换成「毫秒、到整秒」，毫秒的换成秒）。各样本按从前数、从后数第几段 10 位或 13 位的数字对齐
 */
function timedTerms(c: Ctx, texts0: Vals = c.samples.map((s) => s.value)): Term[] {
  const runs = texts0.map((s) => [...s.matchAll(/\d+/g)].map((m) => m[0]).filter((d) => d.length === 10 || d.length === 13));
  const out: Term[] = [];
  const seen = new Set<string>();
  for (let k = 0; k < Math.min(runs[0].length, 3); k++) {
    for (const fromEnd of [false, true]) {
      const texts = runs.map((r) => r[fromEnd ? r.length - 1 - k : k]);
      if (texts.some((x) => x === undefined) || allSame(texts) || seen.has(key(texts))) continue;
      seen.add(key(texts));
      const tm = solveTime(texts, c);
      if (!tm || tm.node.op !== 'time') continue;
      const tn = tm.node;
      const cost = 2 + (tn.unsure?.length ? 5 : 0);
      out.push({ node: tn, vals: texts, cost, notes: [], clocks: tm.clocks });
      const other: IrNode = tn.unit === 's'
        ? { ...tn, unit: 'ms', whole: true, ev: '值里的时间（秒）换成毫秒（到整秒）' }
        : { ...tn, unit: 's', ev: '值里的时间（毫秒）换成秒' };
      out.push({ node: other, vals: texts.map((x) => (tn.unit === 's' ? String(Number(x) * 1000) : String(Math.floor(Number(x) / 1000)))), cost: cost + 0.5, notes: [], clocks: tm.clocks });
    }
  }
  return out;
}

/** 摘要的一种算法：标准的或常量改过的；转字节按 UTF-8 或 UTF-16（小端） */
interface DigestWay { alg: DigestName; out: 'hex' | 'HEX' | 'base64'; enc?: 'utf16le'; swap?: ConstSwap[]; shifts?: number[]; fn: (m: Bytes) => Bytes; cost: number }

/** 值是摘要：来源（字段、参数串、值里的时间……）或记到的中间值算出来各次都对得上 */
function digestOf(T: Vals, depth: number, c: Ctx): Cand[] {
  const fmts: { out: 'hex' | 'HEX' | 'base64'; size: number }[] = [];
  if (T.every((v) => /^[0-9a-f]+$/.test(v) && v.length === T[0].length && v.length % 2 === 0)) fmts.push({ out: 'hex', size: T[0].length / 2 });
  if (T.every((v) => /^[0-9A-F]+$/.test(v) && v.length === T[0].length && v.length % 2 === 0) && /[A-F]/.test(T.join(''))) fmts.push({ out: 'HEX', size: T[0].length / 2 });
  if (T.every((v) => /^[A-Za-z0-9+/]+={0,2}$/.test(v) && v.length === T[0].length && v.length % 4 === 0)) {
    const b = b64Decode(T[0], false);
    if (b) fmts.push({ out: 'base64', size: b.length });
  }
  const ways: DigestWay[] = [];
  for (const f of fmts) {
    const kinds: { alg: DigestName; swap?: ConstSwap[]; shifts?: number[]; fn: (m: Bytes) => Bytes; cost: number }[] = [];
    for (const a of Object.keys(DIGESTS) as DigestName[]) if (DIGESTS[a].size === f.size) kinds.push({ alg: a, fn: DIGESTS[a].fn, cost: 0 });
    for (const v of c.variants) {
      if (DIGESTS[v.alg].size !== f.size) continue;
      const fn = swappedDigest(v.alg, v.swap, v.shifts);
      if (fn) kinds.push({ alg: v.alg, ...(v.swap.length ? { swap: v.swap } : {}), ...(v.shifts ? { shifts: v.shifts } : {}), fn, cost: 0.5 });
    }
    // 少见的几种只按 UTF-8：都试一遍会占掉别的解释的时间
    for (const k of kinds) for (const enc of rareDigests(f.size).includes(k.alg) ? [undefined] : [undefined, 'utf16le' as const]) ways.push({ ...k, out: f.out, ...(enc ? { enc } : {}), cost: k.cost + (enc ? 0.5 : 0) });
  }
  if (!ways.length) return [];
  const calc = (w: DigestWay, v: string): string => {
    const bytes = w.fn(w.enc ? utf16leBytes(v) : new TextEncoder().encode(v));
    return w.out === 'base64' ? base64Of(bytes) : w.out === 'HEX' ? hexOf(bytes).toUpperCase() : hexOf(bytes);
  };
  const nodeOf = (w: DigestWay, of: IrNode, ev: string): IrNode =>
    withNotes({ op: 'digest', alg: w.alg, out: w.out, ...(w.enc ? { enc: w.enc } : {}), ...(w.swap ? { swap: w.swap } : {}), ...(w.shifts ? { shifts: w.shifts } : {}), of, ev } as IrNode, alphaNote(w.out));
  const name = (w: DigestWay): string => (w.swap || w.shifts ? '改过的 ' : '') + w.alg + (w.enc ? '（按 UTF-16 转字节）' : '');
  // 2026-12-14（独立复核）：写成 Base64 的摘要，这一页的值里没有 + / 时，是标准写法还是 URL 写法看不出（和 Base64 那一步同一句话）
  const alphaNote = (fmt: 'hex' | 'HEX' | 'base64'): string[] => (fmt === 'base64' ? b64Notes(T, false, true).filter((x) => x.startsWith('Base64 是标准写法')) : []);
  const out: Cand[] = [];
  // 来源直接算（值里的时间也是来源：带上它推回的时钟）
  for (const t of [...c.base, ...c.timed]) {
    for (const w of ways) {
      if (over(c)) return out;
      if (t.vals.every((v, i) => calc(w, v) === T[i])) {
        out.push({ node: nodeOf(w, attach(t.node, t.notes), describe(t.node) + '算 ' + name(w) + ' 各次都等于这个值'), cost: t.cost + 2 + w.cost + (t.notes.length - (t.over ?? 0)) * 5, ...(t.clocks ? { clocks: t.clocks } : {}), unknown: false });
      }
    }
  }
  // 记到的中间值算出来对得上：中间值再往里解释
  for (const an of c.anchors) {
    if (!an.values.every((v) => typeof v === 'string' && v.length > 0)) continue;
    const av = an.values as Vals;
    for (const w of ways) {
      if (over(c)) return out;
      if (!av.every((v, i) => calc(w, v) === T[i])) continue;
      const subs = depth < MAX_DEPTH ? explain(av, depth + 1, c).sort((x, y) => Number(x.unknown) - Number(y.unknown) || x.cost - y.cost) : [];
      const known = subs.filter((x) => !x.unknown).slice(0, 3);
      for (const sub of known.length ? known : subs.slice(0, 1).concat(subs.length ? [] : [undefined as unknown as Cand])) {
        const of: IrNode = sub ? sub.node : { op: 'unknown', what: an.label + '（记到了，各次不同，不知道从哪来）' };
        out.push({ node: nodeOf(w, of, an.label + '算 ' + name(w) + ' 各次都等于这个值'), cost: (sub ? sub.cost : 50) + 2 + w.cost, clocks: sub?.clocks, unknown: !sub || sub.unknown });
      }
    }
  }
  return out;
}

/** 2026-12-25：别的都解释不了的十六进制，看是不是更长的摘要里截取的一段（来源同 digestOf；各次都从同一个位置取） */
function cutDigestOf(T: Vals, c: Ctx): Cand[] {
  const len = T[0].length, upper = /[A-F]/.test(T.join(''));
  if (len % 2 || !T.every((v) => v.length === len && (upper ? /^[0-9A-F]+$/ : /^[0-9a-f]+$/).test(v))) return [];
  const out: Cand[] = [];
  for (const t of [...c.base, ...c.timed]) for (const alg of cutDigests(len / 2)) {
    if (over(c)) return out;
    const calc = (v: string): string => { const h = hexOf(DIGESTS[alg].fn(new TextEncoder().encode(v))); return upper ? h.toUpperCase() : h; };
    const from = calc(t.vals[0]).indexOf(T[0]);
    if (from < 0 || !t.vals.every((v, i) => calc(v).slice(from, from + len) === T[i])) continue;
    const d: IrNode = { op: 'digest', alg, out: upper ? 'HEX' : 'hex', of: attach(t.node, t.notes), ev: describe(t.node) + '算 ' + alg + '，各次都含有这个值' };
    out.push({ node: { op: 'slice', from, to: from + len, of: d, ev: '各次都是这个摘要的十六进制里的同一段' }, cost: t.cost + 3 + (t.notes.length - (t.over ?? 0)) * 5, ...(t.clocks ? { clocks: t.clocks } : {}), unknown: false });
  }
  return out;
}

/** 套在一段文字里的摘要：最多看几段、一共最多另用多少毫秒 */
const SALTED_MAX = 3, SALTED_MS = 1500;
/** 这样找到的摘要写的依据：它输入里的常量只从脚本的字面量里来（litsOf 靠它认；记录到的摘要实参里的常量看得见，不算） */
const SALTED_EV = '用请求里的值和脚本里的字面量重算，各次都等于这一段';
/**
 * 2026-12-25：一段更长的文字里套着的摘要，输入里拼了脚本的字面量（page|MD5(kw + 盐)、{"sign":HMAC(kw, 密钥)}，外面再 Base64 或 AES）。
 * 整个值就是这个摘要的由面板重算（recomputeDigest）；这里只看里面的一段，用同一套拼法：拿一个请求找，别的请求都逐字对得上才算。
 * 只在别的都解释不了时才试，另给时间
 */
function saltedDigestOf(T: Vals, c: Ctx): Cand[] {
  const mk = key(T), had = c.salted.get(mk);
  if (had) return had;
  if (c.salted.size >= SALTED_MAX || T.every((v, i) => v === c.samples[i].value) || T.some((v) => v.length !== T[0].length)) return [];
  const shapes = T.map(valueShape), enc = shapes[0].enc, size = shapes[0].bytes?.length ?? 0, hexed = enc === 'hex' || enc === 'HEX';
  if ((!hexed && enc !== 'base64') || shapes.some((x) => x.bytes?.length !== size) || !(digestsOfSize(size).some((x) => x !== 'CRC32') || (hexed && size === 8))) return [];
  c.salted.set(mk, []);
  const seen = new Set<string>();
  const terms = [...c.base, ...c.timed, ...c.around.flatMap((x) => timedTerms(c, x))].filter((t) => {
    if (t.node.op === 'join' && t.node.sep !== '' && t.node.sep !== '&') return false;
    const k = shape(t.node) + key(t.vals);
    return t.vals.every((v) => v !== '') && !seen.has(k) && !!seen.add(k);
  });
  const salts = keyLike(c.consts.filter((x) => x.length >= 2 && x.length <= 1024 && /[\p{L}\p{N}]/u.test(x)).map((text) => ({ label: '字面量 ' + q(text), text, kind: 'salt' as const })));
  const extra = c.variants.flatMap((v): DigestKind[] => {
    const fn = swappedDigest(v.alg, v.swap, v.shifts), d = DIGESTS[v.alg];
    return fn ? [{ name: '改过的 ' + v.alg, fn, size: d.size, block: d.block, changes: ['常量'], alg: v.alg, swaps: v.swap, ...(v.shifts ? { shifts: v.shifts } : {}) }] : [];
  });
  // 先拿各个来源的值最分得开的那个请求找：page 和 size 都是 1 的请求上，找到的可能是另一个
  const order = T.map((_, i) => ({ i, n: new Set(terms.map((t) => t.vals[i])).size })).sort((a, b) => b.n - a.n || a.i - b.i).map((x) => x.i);
  let out: Cand[] = [];
  for (const i of order.slice(0, 2)) {
    const left = SALTED_MS - c.saltedMs, t0 = c.now();
    if (left < 50) break;
    const atoms = terms.map((t): Atom => ({ label: describe(t.node), text: t.vals[i], ...(t.node.op === 'field' || t.node.op === 'time' ? { kind: 'field', where: 'query', ...(t.node.op === 'field' ? { name: t.node.name } : {}) } : { kind: t.node.op === 'path' ? 'whole' : 'canon' }) }));
    const m = recomputeDigest(T[i], [...atoms, ...salts], extra, { maxMs: Math.min(left, 500), totalMs: left }).match;
    if (m) out = saltedNodes(m, T, i, terms, c);
    const used = c.now() - t0;
    c.saltedMs += used;
    c.deadline += used;
    if (!m || out.length) break;
  }
  c.salted.set(mk, out);
  return out;
}
/** 在第 at 个请求上找到的拼法写成管线：同一段有几个来源的值在那个请求上一样时逐个换着试，留各次都对得上的那一种 */
function saltedNodes(m: DigestMatch, T: Vals, at: number, terms: Term[], c: Ctx): Cand[] {
  const std = digestStdOf({ ...m, inner: undefined });
  if (!std) return [];
  interface Part { node: IrNode; cost: number; clocks?: number[] }
  const lit = (text: string): Part => { const x = constCand(text, c); return { node: x.node, cost: x.cost }; };
  const from = (a: Atom | { sep: string }): Part[] => ('sep' in a ? [lit(a.sep)] : [...(a.kind === 'salt' ? [lit(a.text)] : []),
    ...terms.filter((t) => t.vals[at] === a.text).map((t) => ({ node: attach(t.node, t.notes), cost: t.cost + (t.notes.length - (t.over ?? 0)) * 5, ...(t.clocks ? { clocks: t.clocks } : {}) }))]);
  const slots = [...m.parts, ...(m.inner?.tail ? [m.inner.tail] : [])].filter((p) => !('sep' in p) || p.sep).map(from);
  const total = slots.reduce((x, l) => x * l.length, 1);
  const notes = std.out === 'base64' ? b64Notes(T, false, true).filter((x) => x.startsWith('Base64 是标准写法')) : [];
  const join = (l: IrNode[]): IrNode => (l.length === 1 ? l[0] : { op: 'concat', sep: '', parts: l, ev: '摘要的输入由这几段依次拼成' });
  for (let k = 0; k < Math.min(total, 64); k++) {
    let r = k;
    const pick = slots.map((l) => { const x = l[r % l.length]; r = Math.floor(r / l.length); return x; });
    const clocks = pick.find((x) => x.clocks)?.clocks;
    if (pick.some((x) => x.clocks && x.clocks.some((v, i) => v !== clocks![i]))) continue;
    const nodes = pick.map((x) => x.node), tail = m.inner?.tail ? nodes.pop() : undefined;
    const of: IrNode = m.inner ? join([{ op: 'digest', alg: m.inner.kind.name as DigestName, out: m.inner.upper ? 'HEX' : 'hex', of: join(nodes), ev: '里面一层摘要' }, ...(tail ? [tail] : [])]) : join(nodes);
    const d = withNotes({ op: 'digest', alg: std.alg, out: std.out, ...(std.swap ? { swap: std.swap } : {}), ...(std.shifts ? { shifts: std.shifts } : {}), ...(std.hmac !== undefined ? { hmac: std.hmac } : {}), of, ev: SALTED_EV } as IrNode, notes);
    const node: IrNode = std.slice ? { op: 'slice', from: std.slice.from, to: std.slice.to, of: d, ev: '各次都是这个摘要的十六进制里的同一段' } : d;
    if (!T.every((v, i) => { const x = runPipeline(node, c.samples[i], { clock: clocks?.[i] }); return 'value' in x && x.value === v; })) continue;
    return [{ node, cost: pick.reduce((x, p) => x + p.cost, 3), ...(clocks ? { clocks } : {}), unknown: false }];
  }
  return [];
}

/** 2026-12-25：值是密文的字节：各次都用给的密钥解得开、再加密回去一样的，明文接着解释（不算多一层：外面一定还有 Base64 或十六进制） */
function peelCipher(T: Vals, depth: number, c: Ctx): Cand[] {
  const out: Cand[] = [];
  for (const s of c.ciphers) {
    const inner: Vals = [];
    for (const v of T) { const t = over(c) ? null : openText(s, v); if (!t || printable(t) < 0.9) break; inner.push(t); }
    if (inner.length !== T.length) continue;
    for (const x of explain(inner, depth, c)) out.push({ ...x, node: { op: 'cipher', ...s, of: x.node, ev: '各次请求的值都用这把密钥解得开，明文再加密回去和线上的一样' }, cost: x.cost + 1 });
  }
  return out;
}

/** 解释一组值（各样本一个）：拼接、往里剥一层、摘要；按代价排好，认不出的排在后面 */
function explain(T: Vals, depth: number, c: Ctx): Cand[] {
  const mk = depth + '\u0002' + key(T);
  const had = c.memo.get(mk);
  if (had) return had;
  c.memo.set(mk, []);
  const all: Cand[] = [];
  c.around.push(T);
  try {
  // 解得开、明文也解释得了的：别的写法不用再试
  if (c.ciphers.length) { all.push(...peelCipher(T, depth, c)); if (all.some((x) => !x.unknown)) { const got = all.filter((x) => !x.unknown).sort((a, b) => a.cost - b.cost).slice(0, 8); c.memo.set(mk, got); return got; } }
  // 乱码（异或的结果、摘要、密文的字节）：只试和字面量异或
  if (T.some((v) => printable(v) < 0.9)) {
    if (depth < MAX_DEPTH && !over(c)) all.push(...peelXor(T, depth, c));
  } else {
    if (!over(c)) all.push(...explainConcat(T, depth, c));
  }
  if (depth < MAX_DEPTH && !T.some((v) => printable(v) < 0.9)) {
    if (!over(c)) all.push(...digestOf(T, depth, c));
    if (!over(c)) all.push(...peelUrl(T, depth, c));
    if (!over(c)) all.push(...peelBase64(T, depth, c));
    if (!over(c)) all.push(...peelHex(T, depth, c));
    if (!over(c)) all.push(...peelXor(T, depth, c));
    if (!over(c) && all.every((x) => x.unknown)) all.push(...cutDigestOf(T, c));
    if (c.tables.length && !over(c) && all.every((x) => x.unknown)) all.push(...peelTables(T, depth, c));
    if (!over(c) && all.every((x) => x.unknown)) all.push(...saltedDigestOf(T, c));
  }
  } finally { c.around.pop(); }
  const seen = new Set<string>();
  const out = all.sort((a, b) => Number(a.unknown) - Number(b.unknown) || a.cost - b.cost).filter((x) => { const k = shape(x.node); if (seen.has(k)) return false; seen.add(k); return true; }).slice(0, 8);
  c.memo.set(mk, out);
  return out;
}

/** 拼接里套的拼接（都是直接连、没有 unsure 的）压成一层，相邻的常量合成一个：步骤少些，算出来一样 */
function flatten(n: IrNode): IrNode {
  if (n.op === 'concat') {
    const parts: IrNode[] = [];
    for (const p of n.parts.map(flatten)) {
      const kids = n.sep === '' && p.op === 'concat' && p.sep === '' && !p.unsure?.length ? p.parts : [p];
      for (const x of kids) {
        const last = parts[parts.length - 1];
        if (n.sep === '' && last?.op === 'const' && x.op === 'const' && !last.unsure?.length && !x.unsure?.length) {
          const lit = /写在脚本里/.test(last.ev ?? '') && /写在脚本里/.test(x.ev ?? '');
          parts[parts.length - 1] = { op: 'const', value: last.value + x.value, ev: '各次请求的这一段都一样' + (lit ? '，几段都写在脚本里' : '') };
        } else parts.push(x);
      }
    }
    return parts.length === 1 && !n.unsure?.length ? parts[0] : { ...n, parts };
  }
  if ('of' in n) return { ...n, of: flatten(n.of) } as IrNode;
  return n;
}

export const ASCII_NOTE = '转成字节时按 UTF-8 还是每个字符当一个字节：这一页这一步的字都是 ASCII，两种转出来一样';
/** 值是发请求的时间（10 位的秒或 13 位的毫秒，和发请求的时间差一天以内）的字段：以后也是这样的数字，不会有要编码的字、中文这类字 */
function timeField(name: string, S: IrSample[]): boolean {
  return S.every((s) => {
    const f = [...s.query, ...s.body].find((x) => x.name === name);
    if (!f || !/^(\d{10}|\d{13})$/.test(f.value)) return false;
    return Math.abs(s.time - Number(f.value) * (f.value.length === 10 ? 1000 : 1)) <= DAY;
  });
}
/**
 * 这一段读了请求里的文字（字段、参数）：以后的请求里可能有中文这类字。
 * 2026-12-14（DeepSeek 任务 G 的 S03、独立复核 #4）：这一页全是数字的字段、参数也算——这一页是数字，不等于以后都是；只有值是发请求时间的字段不算
 */
function readsText(n: IrNode, S: IrSample[]): boolean {
  switch (n.op) {
    case 'field': return !timeField(n.name, S);
    case 'params': case 'pairs': return S.some((s) => (n.from === 'query' ? s.query : [...s.query, ...s.body]).some((x) => !timeField(x.name, S)));
    case 'concat': return n.parts.some((p) => readsText(p, S));
    default: return 'of' in n ? readsText(n.of, S) : false;
  }
}
/**
 * 转成字节的那一步（Base64、十六进制）这一页的字都是 ASCII、又读了请求里的文字时，按 UTF-8 还是每个字符当一个字节这一页分不出：
 * 记在这一步的输入上（不记在 Base64 那一步上，见 isB64Note）。接口路径在地址里是编码过的、值是发请求时间的字段，不算
 */
function asciiNotes(root: IrNode, samples: IrSample[], clocks: (number | undefined)[]): IrNode {
  const traces: Map<IrNode, string>[] = [];
  for (let i = 0; i < samples.length; i++) {
    const r = runPipeline(root, samples[i], { clock: clocks[i] });
    if ('error' in r) return root;
    traces.push(r.trace);
  }
  const walk = (n: IrNode): IrNode => {
    let out: IrNode = n;
    if (n.op === 'concat') { const parts = n.parts.map(walk); if (parts.some((p, i) => p !== n.parts[i])) out = { ...n, parts }; }
    else if ('of' in n) { const of = walk(n.of); if (of !== n.of) out = { ...n, of } as IrNode; }
    if ((out.op === 'base64' || out.op === 'hex') && (n.op === 'base64' || n.op === 'hex') && n.utf8) {
      const ins = traces.map((t) => t.get(n.of));
      if (ins.every((v) => typeof v === 'string' && /^[\x00-\x7f]*$/.test(v)) && readsText(n.of, samples)) out = { ...out, of: withNotes(out.of, [ASCII_NOTE]) };
    }
    return out;
  };
  return walk(root);
}

/** 字段、参数串的值里没有要编码的字时记的话（前面是来源：同一个来源在两页记的是同一句） */
export const URL_NOTE_TAIL = '先做没做 URL 编码：这一页它的值里没有要编码的字符，分不出（值里带空格、中文这类字的请求分得出）';
/** 参数串：这一页没有值是空的参数时记的话（值是空的参数算不算） */
export const EMPTY_NOTE_TAIL = '值是空的参数算不算：这一页没有值是空的参数，分不出（带空参数的请求分得出）';
/** 参数的值拼成的串：按参数名排好再拼和这一步的排法这一页拼出来一样时记的话 */
export const KEY_ORDER_TAIL = '和「按参数名排好再拼」这一页拼出来一样，分不出是哪一种（参数名和值排出来先后不一样的请求分得出）';
/**
 * 2026-12-14（DeepSeek 任务 G 的 S01、S02、S04，独立复核 #4）：这一页的值看不出来的另外几处，记在用到它的那一步上：
 *   - 字段、参数串的值里没有 URL 编码会改的字：用之前先做没做 URL 编码（拼进去之前先编一次很常见），这一页两种一样；
 *   - 参数串算没算请求体字段（这一页的请求都没有请求体、或者请求体的字段值都是空的）、算没算地址参数（反过来），两种一样；
 *   - 有字段每次都是空的：拼没拼进去分不出（参数写成「名字=值」、或者参数的值用分隔符连起来时，空的也看得出来，不记）。
 * 话按来源写、不按这一页的情形写：同一处在两页记的是同一句，换一页时规则按原话比（site-rules applyPage）。
 * 值是发请求时间的字段不记第一处（以后也是这样的数字）
 */
function pageNotes(root: IrNode, samples: IrSample[], clocks: (number | undefined)[]): IrNode {
  const traces: Map<IrNode, string>[] = [];
  for (let i = 0; i < samples.length; i++) {
    const r = runPipeline(root, samples[i], { clock: clocks[i] });
    if ('error' in r) return root;
    traces.push(r.trace);
  }
  const strs = (n: IrNode): string[] | null => { const v = traces.map((t) => t.get(n)); return v.every((x): x is string => typeof x === 'string') ? v : null; };
  const urlSafe = (v: string[]): boolean => v.some((x) => x !== '') && v.every((x) => encodeURIComponent(x) === x);
  const walk = (n: IrNode): IrNode => {
    let out: IrNode = n;
    if (n.op === 'concat') { const parts = n.parts.map(walk); if (parts.some((p, i) => p !== n.parts[i])) out = { ...n, parts }; }
    else if ('of' in n) { const of = walk(n.of); if (of !== n.of) out = { ...n, of } as IrNode; }
    const notes: string[] = [];
    if (n.op === 'field' && !timeField(n.name, samples)) {
      const v = strs(n);
      if (v && urlSafe(v)) notes.push(qq(describe(n)) + URL_NOTE_TAIL);
    } else if (n.op === 'join' && (n.of.op === 'params' || n.of.op === 'pairs')) {
      const v = strs(n);
      if (v) {
        // 页面先把每个参数的值编码、再拼：只有参数的值里有要编码的字时才看得出（拼好的串里的分隔符、= 是拼的时候加的，不算）
        const of = n.of;
        const items = (s: IrSample): { name: string; value: string }[] => (of.from === 'query' ? s.query : [...s.query, ...s.body]);
        if (urlSafe(samples.flatMap((s) => items(s).map((x) => x.value)))) notes.push(qq(describe(n)) + URL_NOTE_TAIL);
        // 2026-12-14（自查）：值是空的参数算不算（不少签名规定空值不参与）：这一页一个值是空的参数都没有时分不出
        if (samples.some((s) => items(s).length > 0) && samples.every((s) => items(s).every((x) => x.value !== ''))) notes.push(qq(describe(n)) + EMPTY_NOTE_TAIL);
        // 2026-12-14（自查）：参数的值按参数名排好再拼（管线里没有这种排法）：这一页和这一步的排法拼出来一样时分不出。
        // 别的话（「按字典序还是照原来的先后」）在不在都记：换一页时规则按原话比，少记一句就会被当成定下来
        if (of.op === 'params' && samples.every((s, i) => [...items(s)].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)).map((x) => x.value).join(n.sep) === v[i])) notes.push(qq(describe(n)) + KEY_ORDER_TAIL);
        const from: 'query' | 'query+body' = n.of.from === 'query' ? 'query+body' : 'query';
        const other: IrNode = { ...n, of: { ...n.of, from } };
        if (samples.every((s, i) => evalTerm(other, s) === v[i])) notes.push(bodyNote(n));
        // 只用请求体字段（管线里没有这种来源）：把请求体当地址参数算一遍
        const bodyOnly: IrNode = { ...n, of: { ...n.of, from: 'query' } };
        if (n.of.from === 'query+body' && samples.every((s, i) => evalTerm(bodyOnly, { ...s, query: s.body, body: [] }) === v[i])) notes.push(queryNote(n));
      }
    }
    return notes.length ? withNotes(out, notes) : out;
  };
  let out = walk(root);
  // 每次都是空的字段：管线里有参数写成「名字=值」、或者参数的值用分隔符连起来（盖得住它所在的地方）时看得出来
  const shows = (inQuery: boolean): boolean => {
    let hit = false;
    const visit = (n: IrNode): void => {
      if (n.op === 'join' && (n.of.op === 'pairs' || (n.of.op === 'params' && n.sep !== '')) && (inQuery || n.of.from === 'query+body')) hit = true;
      if ('of' in n) visit(n.of);
      if (n.op === 'concat') n.parts.forEach(visit);
    };
    visit(root);
    return hit;
  };
  const names = new Set<string>();
  for (const s of samples) for (const x of [...s.query, ...s.body]) names.add(x.name);
  const empty: string[] = [];
  for (const nm of names) {
    // 带它的请求里它都是空的（有的请求没带它也一样：没带时页面多半当空的拼）
    const has = samples.filter((s) => [...s.query, ...s.body].some((x) => x.name === nm));
    if (!has.every((s) => [...s.query, ...s.body].every((x) => x.name !== nm || x.value === ''))) continue;
    if (shows(has.every((s) => s.query.some((x) => x.name === nm)))) continue;
    empty.push('字段 ' + nm + ' 这一页每次都是空的：拼没拼进去分不出（它有值的请求分得出）');
  }
  if (empty.length) out = attach(out, empty);
  return out;
}

export const CUT_NOTE = '时间到了没搜完：别的写法没有找全，分不出是不是只有这一种';
/**
 * 这一页还有别的写法也逐字对得上、改一改请求时两种算出来不一样（what：改的是什么，告诉用户再看哪种请求分得出）。
 * lit：那种写法用到了这条管线没用的脚本字面量（别的密钥、多个字符的分隔符、减去的别的数）：换一页时手里没有它，查不出它还对不对得上（needsScript）
 */
export const otherWayNote = (what: string, lit = false): string => '这一页还有别的写法也逐字对得上，' + what + '时两种算出来不一样，分不出是哪一种' + (lit ? OTHER_LIT : '');
const OTHER_LIT = '（那种写法用到了脚本里别的字面量）';
/**
 * 规则换一页再核对时（面板拿那一页的请求再搜一次，看那一页的值能不能把规则里看不出来的地方定下来）：
 * 这几句要靠写字段的脚本里的字面量、或者要搜全了才查得出（还有别的写法、搜到一半时间到了、写死的还是算出来的、减去的数脚本里有没有）。
 * 那一页手里没有那些字面量，没查到不等于没有：照旧留着。只有单看值就分得出的那几句，才能因为那一页的值定下来
 */
export function needsScript(note: string): boolean {
  return note.endsWith(OTHER_LIT) || note === CUT_NOTE || note.includes('是写死的，还是从它算出来的') || note.includes('在脚本里没找到');
}
/** 管线用到的、要靠脚本字面量才搜得出的：异或的密钥、减去的数、多个字符的分隔符（单个字符的分隔符、别的常量不靠字面量也搜得出） */
function litsOf(n: IrNode, out = new Set<string>(), salted = false): Set<string> {
  if (salted && n.op === 'const') out.add('k:' + n.value);
  salted ||= n.op === 'digest' && n.ev === SALTED_EV;
  if (n.op === 'xor') out.add('k:' + n.key);
  if (n.op === 'digest' && n.hmac !== undefined) out.add('k:' + n.hmac);
  if (n.op === 'base64' && n.table) out.add('k:' + n.table);
  if (n.op === 'cipher') out.add('c:' + JSON.stringify(cipherSpec(n)));
  if (n.op === 'time' && n.minus) out.add('m:' + n.minus);
  if (n.op === 'const' && n.value.length >= 2 && n.value.length <= 4 && /^[^A-Za-z0-9+/=]+$/.test(n.value)) out.add('s:' + n.value);
  if ('of' in n) litsOf(n.of, out, salted);
  if (n.op === 'concat') { if (n.sep.length >= 2) out.add('s:' + n.sep); for (const p of n.parts) litsOf(p, out, salted); }
  return out;
}
/** a 用到的这类字面量 b 都用到了（换一页时把 b 的字面量交给搜索，a 也搜得出来） */
const litsWithin = (a: IrNode, b: IrNode): boolean => { const B = litsOf(b); return [...litsOf(a)].every((x) => B.has(x)); };
/** Base64 写法那两句（标准还是 URL 写法、带不带 =；外层的也算，同 btoa-settle.ts）：记到 btoa 就定得下来 */
const B64_STYLE = /Base64 是标准写法|Base64 带不带 =/;
/** 候选规则里有单看值就分得出的地方（Base64 写法那两句之外、不靠脚本里的字面量的）：换一页值得用那一页的请求再搜一次 */
export function worthSearchAgain(ruleUnsure: string[]): boolean {
  return ruleUnsure.some((u) => !B64_STYLE.test(u) && !needsScript(u));
}
/**
 * 换一页再搜时交给搜索的字面量：规则管线里的异或密钥、减去的数（脚本里没找到的不给）、常量和分隔符——那一页搜得出同一条管线，
 * 也搜得出只用到这些字面量的别的写法（otherWayNote 不带 lit 的那种，换一页能重新查）。
 * 常量给了，那一页就不会再记「写死的还是算出来的」：这句要看脚本，规则里有的照旧留着（needsScript）
 */
export function ruleLiterals(n: IrNode): string[] {
  const out: string[] = [];
  const walk = (x: IrNode): void => {
    if (x.op === 'xor') out.push(x.key);
    if (x.op === 'digest' && x.hmac !== undefined) out.push(x.hmac);
    if (x.op === 'base64' && x.table) out.push(x.table);
    if (x.op === 'time' && x.minus && !(x.unsure ?? []).some(needsScript)) out.push(String(x.minus));
    if (x.op === 'const') out.push(x.value);
    if (x.op === 'concat' && x.sep) out.push(x.sep);
    if ('of' in x) walk(x.of);
    if (x.op === 'concat') x.parts.forEach(walk);
  };
  walk(n);
  return [...new Set(out)];
}
/**
 * 那一页搜出来的管线和规则是同一条（逐字都对上、没有认不出的一段）时，当成那一页的管线交给规则（site-rules.ts applyPage）：
 * 看不出来的几句是那一页的，再加上规则里要靠脚本字面量才查得出、那一页查不了的（needsScript）。不是同一条的：null（照旧拿规则跑）
 */
export function pageFromSearch(rule: { pipeline: IrNode; unsure: string[] }, found: { root: IrNode; verdict: IrVerdict; cut?: boolean }): { root: IrNode; verdict: IrVerdict } | null {
  const v = found.verdict;
  // 那一页搜到一半时间到了：别的写法没找全，查不了规则里「还有别的写法」那几句，不拿它定
  if (found.cut || v.unknown || v.exact !== v.n || !samePipeline(found.root, rule.pipeline)) return null;
  const unsure = [...new Set([...v.unsure, ...rule.unsure.filter(needsScript)])];
  return { root: found.root, verdict: { ...v, unsure, confirmed: v.confirmed && !unsure.length } };
}
/**
 * 把这次请求改一改：换参数的先后、轮换参数的值（排序会变）、换掉参数的值、多一个参数（别的接口参数不一样）、接口路径改最后一段。
 * 接口路径开头那段不改：各次开头一样时「整段路径」和「常量 + 去掉开头一段」分不出，和 XOR 信封一样先用整段、不记（见第 5 步的决定）
 */
function perturb(s: IrSample, k: number): { what: string; s: IrSample }[] {
  const qy = s.query, bd = s.body;
  const out: { what: string; s: IrSample }[] = [];
  if (qy.length > 1) {
    out.push({ what: '参数换个先后', s: { ...s, query: [...qy].reverse() } });
    out.push({ what: '参数的值换一换（排序会变）', s: { ...s, query: qy.map((x, i) => ({ name: x.name, value: qy[(i + 1) % qy.length].value })) } });
  }
  if (bd.length > 1) out.push({ what: '请求体字段换个先后', s: { ...s, body: [...bd].reverse() } });
  out.push({ what: '参数的值换成别的', s: { ...s, query: qy.map((x, i) => ({ name: x.name, value: 'z' + k + i + x.value })), body: bd.map((x, i) => ({ name: x.name, value: 'y' + k + i + x.value })) } });
  // 2026-12-14（独立复核 #5）：再换一次长短不一的（前面加 1 到 3 个字符）：上面的前缀是 3 个字符，不改 Base64 按 3 个字节一组的对齐，
  // 一整段的 Base64 和几段各自的 Base64 换了也一样
  out.push({ what: '参数的值换成长短不一样的', s: { ...s, query: qy.map((x, i) => ({ name: x.name, value: 'w'.repeat((i % 3) + 1) + x.value })), body: bd.map((x, i) => ({ name: x.name, value: 'v'.repeat(((i + 1) % 3) + 1) + x.value })) } });
  out.push({ what: '多一个参数（别的接口参数不一样）', s: { ...s, query: [...qy, { name: 'zz' + k, value: 'v' + k }] } });
  const cut = s.path.lastIndexOf('/');
  out.push({ what: '换个接口', s: { ...s, path: s.path.slice(0, cut + 1) + 'q' + k + s.path.slice(cut + 1) } });
  out.push({ what: '换个接口', s: { ...s, path: s.path + '/x' + k } });
  return out;
}
/** 两条都逐字对得上这一页的管线，换一组请求（和时间）算出来不一样：返回改的是什么 */
function differ(a: IrNode, ca: (number | undefined)[], b: IrNode, cb: (number | undefined)[], samples: IrSample[]): string | null {
  const run = (n: IrNode, s: IrSample, clock: number | undefined): string | null => { const r = runPipeline(n, s, { clock }); return 'error' in r ? null : r.value; };
  for (let i = 0; i < Math.min(samples.length, 2); i++) {
    for (const v of perturb(samples[i], i)) if (run(a, v.s, ca[i]) !== run(b, v.s, cb[i])) return v.what;
    // 时间往后挪同样多（两条各用自己推回的时钟）
    const sh = 12_345_678;
    if (run(a, samples[i], ca[i] === undefined ? undefined : ca[i]! + sh) !== run(b, samples[i], cb[i] === undefined ? undefined : cb[i]! + sh)) return '换个时间';
  }
  return null;
}

/** 常量改过的摘要：认出的（crypto-detect）和规则里存的，同一种只要一个 */
function variantsOf(inp: SearchInput): DigestVariant[] {
  const out: DigestVariant[] = [];
  const seen = new Set<string>();
  const add = (alg: DigestName, swap: ConstSwap[], shifts?: number[]): void => {
    const k = alg + ':' + swap.map((x) => (x.from >>> 0) + '>' + (x.to >>> 0)).join(',') + (shifts ? '/' + shifts.join(',') : '');
    if ((!swap.length && !shifts) || seen.has(k)) return;
    seen.add(k);
    out.push({ alg, swap, ...(shifts ? { shifts } : {}) });
  };
  for (const v of inp.variants ?? []) add(v.alg, v.swap, v.shifts);
  for (const k of variantsFromFindings(inp.findings ?? [])) if (k.alg && k.swaps) add(k.alg, k.swaps, k.shifts);
  return out.slice(0, 8);
}
/** 规则里的管线用到的常量改过的摘要（换一页再搜时交给搜索：那一页手里不一定有那段脚本） */
export function ruleVariants(n: IrNode): DigestVariant[] {
  const out: DigestVariant[] = [];
  const walk = (x: IrNode): void => {
    if (x.op === 'digest' && (x.swap?.length || x.shifts)) out.push({ alg: x.alg, swap: x.swap ?? [], ...(x.shifts ? { shifts: x.shifts } : {}) });
    if ('of' in x) walk(x.of);
    if (x.op === 'concat') x.parts.forEach(walk);
  };
  walk(n);
  return out;
}
/** 规则里的管线用到的分组加密（换一页再搜时交给搜索） */
export function ruleCiphers(n: IrNode): CipherSpec[] {
  return stepsOf(n).flatMap((x) => (x.op === 'cipher' ? [cipherSpec(x)] : []));
}
/** 字面量里的数字（减去的数只从这里认） */
function numbersOf(consts: string[]): number[] {
  return [...new Set(consts.filter((x) => /^-?\d{4,16}$/.test(x)).map(Number))];
}

/**
 * 2026-12-15（猿人学 match/1）：面板给搜索的时间，按字面量多少给。字面量越多搜得越久（本机约每个 4 ms：102 个 0.3 秒，366 个 1.4 秒，528 个 2.4 秒），
 * 固定 300 ms 时，写字段的函数大一点就搜不完，只能说「时间到了没搜完」。真站 eval 出来的 request 有 26 KB，带来 366 个字面量。
 * 在 Worker 里搜，不卡面板；最多 3 秒（面板最多给 400 个字符串、128 个数）
 */
export function searchBudgetMs(consts: number): number {
  return Math.min(3000, 300 + 5 * Math.max(0, consts));
}

/**
 * 搜一条管线。各次的值都一样（不是算出来的）、样本里缺值时 null；
 * 找到的：认不出的一段都没有的排在前面；返回的管线已经用全部样本核对过（verdict）
 */
export function searchPipeline(inp: SearchInput): SearchResult | null {
  const now = inp.now ?? (() => Date.now());
  const t0 = now();
  const samples = inp.samples;
  if (!samples.length || samples.some((s) => !s.value) || allSame(samples.map((s) => s.value))) return null;
  const consts = [...new Set((inp.consts ?? []).filter((x) => typeof x === 'string' && x.length > 0 && x.length <= 4096))];
  const c: Ctx = {
    samples, n: samples.length, consts, numConsts: numbersOf(consts), pool: [], base: [], timed: [], variants: variantsOf(inp), tables: [...new Set([...(inp.tables ?? []), ...consts].filter(isB64Table))].slice(0, 16), ciphers: (inp.ciphers ?? []).filter((x) => isCipherSpec(x)).map(cipherSpec).slice(0, 4), sortedHint: !!inp.sortedHint,
    anchors: (inp.anchors ?? []).filter((a) => a.values.length === samples.length),
    deadline: t0 + (inp.budgetMs ?? 300), now, cut: false, memo: new Map(), tried: 0, around: [], salted: new Map(), saltedMs: 0,
  };
  buildPool(c);
  c.timed = timedTerms(c);
  const cands = explain(samples.map((s) => s.value), 0, c);
  let best: { root: IrNode; clocks: (number | undefined)[]; verdict: IrVerdict } | null = null;
  // 逐字对得上、没有认不出的一段的（找到的那条之外最多再看 4 条：有别的写法也对得上、换一组请求算出来不一样，这一页就分不出）
  const exacts: { root: IrNode; clocks: (number | undefined)[] }[] = [];
  // 2026-12-14（独立复核 #7）：压平以后一样的（explain 按压平前的样子去的重）只算一条：不占对照别的写法的名额
  const seenShapes = new Set<string>();
  for (const x of cands) {
    if (best && (best.verdict.unknown || exacts.length >= 5)) break;
    c.tried++;
    // 深拷贝：同一个来源用了两次时是同一个节点对象，步骤编号会把两处编成一个
    const body = runNotes(JSON.parse(JSON.stringify(flatten(x.node))) as IrNode, c);
    let root: IrNode = inp.inQuery ? { op: 'urlencode', of: body, ev: '这个字段在地址里' } : body;
    let clocks: (number | undefined)[] = x.clocks ?? samples.map(() => undefined);
    // 有 btoa 的实参时照第 4 步定 Base64 的写法
    if (inp.btoaArgs?.length) {
      const st = settleByBtoa(root, samples, clocks, inp.btoaArgs);
      if (st) root = st.root;
    }
    root = pageNotes(asciiNotes(root, samples, clocks), samples, clocks);
    const verdict = verifyPipeline(root, samples, { clock: (_, i) => clocks[i] });
    // 认不出的一段之外都要逐字对上（搜出来的应当都对得上：对不上说明这里有毛病，不用它）
    if (!verdict.unknown && verdict.exact !== verdict.n) continue;
    const sh = shape(root);
    if (seenShapes.has(sh)) continue;
    seenShapes.add(sh);
    if (!verdict.unknown) exacts.push({ root, clocks });
    if (!best) best = { root, clocks, verdict };
  }
  if (!best) return null;
  if (!best.verdict.unknown) {
    const b0 = best;
    const diffs = exacts.slice(1).map((e) => ({ root: e.root, what: differ(b0.root, b0.clocks, e.root, e.clocks, samples) })).filter((x): x is { root: IrNode; what: string } => x.what !== null);
    // 哪一种用到了这条没用的脚本字面量：换一页时查不了（needsScript）
    const lit = diffs.some((x) => !litsWithin(x.root, b0.root));
    // 搜到一半时间到了：别的写法可能没找全，上面这一项查不全
    const notes = [...(diffs.length ? [otherWayNote(diffs[0].what, lit)] : []), ...(c.cut ? [CUT_NOTE] : [])];
    if (notes.length) {
      const root = attach(b0.root, notes);
      best = { root, clocks: b0.clocks, verdict: verifyPipeline(root, samples, { clock: (_, i) => b0.clocks[i] }) };
    }
  }
  return { ...best, tried: c.tried, ms: now() - t0, cut: c.cut };
}
