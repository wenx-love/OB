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
 * 十六进制的大小写看不出、减去的数脚本里没有、字段各次都一样（分不出是字段还是写死的常量）。
 * 有上限：层数、每一层的候选数、总时间（到了就停，用已经找到的）。只做本地的纯计算。
 */
import { DIGESTS, hexOf, base64Of, type DigestName } from './algo-kit.js';
import { runPipeline, verifyPipeline, type IrNode, type IrSample, type IrVerdict } from './algorithm-ir.js';
import { settleByBtoa } from './btoa-settle.js';
import { pipelineShape } from './site-rules.js';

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

type Vals = string[];
interface Term { node: IrNode; vals: Vals; cost: number; notes: string[]; kinds?: Set<string> }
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
    case 'base64': return describe(n.of) + '的 Base64';
    case 'urlencode': return describe(n.of) + '的 URL 编码';
    case 'hex': return describe(n.of) + '的十六进制';
    case 'digest': return describe(n.of) + '的 ' + n.alg;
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
  return { kind: 'alt:' + (fb ? fb.key : shape(b)), text: qq(describe(a)) + '和' + qq(fb ? fb.text : describe(b)) + '这一页各次的值都一样，分不出是哪一个' };
}

interface Ctx {
  samples: IrSample[];
  n: number;
  consts: string[];
  numConsts: number[];
  pool: Term[];
  base: Term[];
  anchors: SearchAnchor[];
  sortedHint: boolean;
  deadline: number;
  now: () => number;
  cut: boolean;
  memo: Map<string, Cand[]>;
  tried: number;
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
      if (sorted && sorted !== had) { sorted.notes = had.notes; sorted.kinds = had.kinds; by.set(k, sorted); out[out.indexOf(had)] = sorted; }
      continue;
    }
    had.kinds ??= new Set();
    if (had.kinds.has(note.kind)) continue;
    had.kinds.add(note.kind);
    if (!had.notes.includes(note.text) && had.notes.length < 4) had.notes.push(note.text);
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
/** 各次不一样的一段数字当成时间：发请求的时间减去它，各次差不多（毫秒的 5 秒以内）才算 */
function solveTime(texts: Vals, c: Ctx): { node: IrNode; clocks: number[] } | null {
  if (!texts.every((t) => /^-?\d{6,16}$/.test(t) && String(Number(t)) === t)) return null;
  const nums = texts.map(Number);
  for (const unit of ['ms', 's'] as const) {
    const scale = unit === 's' ? 1000 : 1;
    const d = nums.map((x, i) => c.samples[i].time - x * scale);
    const spread = Math.max(...d) - Math.min(...d);
    if (spread > (unit === 's' ? 6000 : 5000)) continue;
    const mean = d.reduce((a, b) => a + b, 0) / d.length;
    let minus = 0, runtime = 0;
    const notes: string[] = [];
    let ev: string;
    if (Math.abs(mean) <= DAY) {
      runtime = Math.abs(mean) <= 5000 ? 0 : Math.round(mean);
      ev = runtime ? '各次请求的这一段都等于发请求的时间' + (unit === 's' ? '（秒）' : '') + '减去页面运行时算的偏移 ' + runtime + '（各次相同）' : '各次请求的这一段都是发请求时的时间戳' + (unit === 's' ? '（秒）' : '（毫秒）');
    } else {
      // 减去的数：脚本里的字面量（秒的也试乘 1000），剩下的是页面运行时算的偏移
      const lit = c.numConsts.flatMap((x) => (unit === 's' ? [x, x * 1000] : [x])).filter((x) => Math.abs(mean - x) <= DAY).sort((a, b) => Math.abs(mean - a) - Math.abs(mean - b))[0];
      if (lit !== undefined) {
        minus = lit;
        const rest = mean - lit;
        runtime = Math.abs(rest) <= 5000 ? 0 : Math.round(rest);
        ev = '减去的 ' + lit + ' 写在脚本里' + (runtime ? '；剩下的 ' + runtime + ' 各次请求都一样' : '');
      } else {
        minus = Math.round(mean);
        ev = '各次请求的这一段都等于发请求的时间减去 ' + minus;
        notes.push('减去的 ' + minus + ' 在脚本里没找到（这一页各次都对得上）');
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
      cost += s.t.cost + s.t.notes.length * 5;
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
    const run = n.sep === '' ? fieldRun(parts, c) : null;
    if (run) parts[run.at] = withNotes(parts[run.at], [run.note]);
    return { ...n, parts };
  }
  if (n.op === 'const') {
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
      const sub = tm ? timeCand(tm) : col.every((x) => x.length >= 4) ? explain(col, depth + 1, c).filter((x) => !x.unknown)[0] : undefined;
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

/** 值是标准摘要：来源（字段、参数串……）或记到的中间值算出来各次都对得上 */
function digestOf(T: Vals, depth: number, c: Ctx): Cand[] {
  const fmts: { out: 'hex' | 'HEX' | 'base64'; size: number }[] = [];
  if (T.every((v) => /^[0-9a-f]+$/.test(v) && v.length === T[0].length && v.length % 2 === 0)) fmts.push({ out: 'hex', size: T[0].length / 2 });
  if (T.every((v) => /^[0-9A-F]+$/.test(v) && v.length === T[0].length && v.length % 2 === 0) && /[A-F]/.test(T.join(''))) fmts.push({ out: 'HEX', size: T[0].length / 2 });
  if (T.every((v) => /^[A-Za-z0-9+/]+={0,2}$/.test(v) && v.length === T[0].length && v.length % 4 === 0)) {
    const b = b64Decode(T[0], false);
    if (b) fmts.push({ out: 'base64', size: b.length });
  }
  const algs = fmts.flatMap((f) => (Object.keys(DIGESTS) as DigestName[]).filter((a) => DIGESTS[a].size === f.size).map((a) => ({ ...f, alg: a })));
  if (!algs.length) return [];
  const enc = (alg: DigestName, out: 'hex' | 'HEX' | 'base64', v: string): string => {
    const bytes = DIGESTS[alg].fn(new TextEncoder().encode(v));
    return out === 'base64' ? base64Of(bytes) : out === 'HEX' ? hexOf(bytes).toUpperCase() : hexOf(bytes);
  };
  const out: Cand[] = [];
  // 来源直接算
  for (const t of c.base) {
    for (const a of algs) {
      if (over(c)) return out;
      if (t.vals.every((v, i) => enc(a.alg, a.out, v) === T[i])) {
        out.push({ node: { op: 'digest', alg: a.alg, out: a.out, of: attach(t.node, t.notes), ev: describe(t.node) + '算 ' + a.alg + ' 各次都等于这个值' }, cost: t.cost + 2 + t.notes.length * 5, unknown: false });
      }
    }
  }
  // 记到的中间值算出来对得上：中间值再往里解释
  for (const an of c.anchors) {
    if (!an.values.every((v) => typeof v === 'string' && v.length > 0)) continue;
    const av = an.values as Vals;
    for (const a of algs) {
      if (over(c)) return out;
      if (!av.every((v, i) => enc(a.alg, a.out, v) === T[i])) continue;
      const subs = depth < MAX_DEPTH ? explain(av, depth + 1, c).sort((x, y) => Number(x.unknown) - Number(y.unknown) || x.cost - y.cost) : [];
      const known = subs.filter((x) => !x.unknown).slice(0, 3);
      for (const sub of known.length ? known : subs.slice(0, 1).concat(subs.length ? [] : [undefined as unknown as Cand])) {
        const of: IrNode = sub ? sub.node : { op: 'unknown', what: an.label + '（记到了，各次不同，不知道从哪来）' };
        out.push({ node: { op: 'digest', alg: a.alg, out: a.out, of, ev: an.label + '算 ' + a.alg + ' 各次都等于这个值' }, cost: (sub ? sub.cost : 50) + 2, clocks: sub?.clocks, unknown: !sub || sub.unknown });
      }
    }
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
  }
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
const nonDigit = (v: string): boolean => !/^\d*$/.test(v);
/** 这一段读了请求里的文字（值里有数字以外的字符的字段、参数）：以后的请求里可能有中文这类字 */
function readsText(n: IrNode, S: IrSample[]): boolean {
  switch (n.op) {
    case 'field': return S.some((s) => [...s.query, ...s.body].some((x) => x.name === n.name && nonDigit(x.value)));
    case 'params': case 'pairs': return S.some((s) => (n.from === 'query' ? s.query : [...s.query, ...s.body]).some((x) => nonDigit(x.value)));
    case 'concat': return n.parts.some((p) => readsText(p, S));
    default: return 'of' in n ? readsText(n.of, S) : false;
  }
}
/**
 * 转成字节的那一步（Base64、十六进制）这一页的字都是 ASCII、又读了请求里的文字时，按 UTF-8 还是每个字符当一个字节这一页分不出：
 * 记在这一步的输入上（不记在 Base64 那一步上，见 isB64Note）。接口路径在地址里是编码过的、纯数字的字段，不算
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
function litsOf(n: IrNode, out = new Set<string>()): Set<string> {
  if (n.op === 'xor') out.add('k:' + n.key);
  if (n.op === 'time' && n.minus) out.add('m:' + n.minus);
  if (n.op === 'const' && n.value.length >= 2 && n.value.length <= 4 && /^[^A-Za-z0-9+/=]+$/.test(n.value)) out.add('s:' + n.value);
  if ('of' in n) litsOf(n.of, out);
  if (n.op === 'concat') { if (n.sep.length >= 2) out.add('s:' + n.sep); for (const p of n.parts) litsOf(p, out); }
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
  if (found.cut || v.unknown || v.exact !== v.n || pipelineShape(found.root) !== pipelineShape(rule.pipeline)) return null;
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

/** 字面量里的数字（减去的数只从这里认） */
function numbersOf(consts: string[]): number[] {
  return [...new Set(consts.filter((x) => /^-?\d{4,16}$/.test(x)).map(Number))];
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
    samples, n: samples.length, consts, numConsts: numbersOf(consts), pool: [], base: [], sortedHint: !!inp.sortedHint,
    anchors: (inp.anchors ?? []).filter((a) => a.values.length === samples.length),
    deadline: t0 + (inp.budgetMs ?? 300), now, cut: false, memo: new Map(), tried: 0,
  };
  buildPool(c);
  const cands = explain(samples.map((s) => s.value), 0, c);
  let best: { root: IrNode; clocks: (number | undefined)[]; verdict: IrVerdict } | null = null;
  // 逐字对得上、没有认不出的一段的（找到的那条之外最多再看 4 条：有别的写法也对得上、换一组请求算出来不一样，这一页就分不出）
  const exacts: { root: IrNode; clocks: (number | undefined)[] }[] = [];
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
    root = asciiNotes(root, samples, clocks);
    const verdict = verifyPipeline(root, samples, { clock: (_, i) => clocks[i] });
    // 认不出的一段之外都要逐字对上（搜出来的应当都对得上：对不上说明这里有毛病，不用它）
    if (!verdict.unknown && verdict.exact !== verdict.n) continue;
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
