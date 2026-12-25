/**
 * 记录加密调用：记到的行、断点、预先扫描
 */
import { recGoneOf, type RecGone } from '../rec-gone.js';
import { bytesString } from '../../../core/binary-payload.js';
import type { TraceFn, ComputedHeaderWrite, ValueAssign, ValueReturn, ValuePass } from '../../../core/crypto-calls.js';
import { bytesForms } from '../../../core/crypto-calls.js';
import type { RecordScan } from '../../../core/local-analysis.js';
import { panelBudget, PANEL_WORKER_LIMIT, estimateBytes, LOCAL_BYTES_PER_CHAR } from '../worker-budget.js';
import type { DebuggerPausedInfo, DiscoveredScript, NetworkRequestInfo, CallRecordRow, CallRecordFound, CallRecordHooked, CallRecordClimbed, CallRecordPoint } from '../../debugger/types.js';
import type { Script, TraceSeed } from './types.js';
import { codeRecovered, inspectedTabId } from './dom.js';
import { quoteShort, shortUrl } from './text.js';
import { rtLog } from './log.js';
import { session } from './session.js';
import { cdpHashOf, docUrls, scripts } from './script-store.js';
import { type LocalOwner, localLanes, localTry, stopLocalWorker } from './local-worker.js';
import { cdpPosOf } from './breakpoints.js';
import { codeKey } from './decrypt-sites.js';
import { RECOVERED_EMPTY, RECOVERED_PENDING, refreshRestoredView, viewInFlight } from './restored-view.js';

/** 这次页面加载里记录到的加密调用 */
export const cryptoCalls: CallRecordRow[] = [];
export const CRYPTO_CALLS_MAX = 3000;
/**
 * 2026-12-07 gdtv.cn：记录加密调用时，WASM 导出函数返回那一刻模块内存里像密钥的片段（call-recorder 读的）：文字 → 哪个导出函数。
 * 签名的 HMAC 密钥是模块解密后放在内存里的，脚本里没有；核对加密方式时当候选密钥。只在面板内存里，不存盘，换页面不清（同一个模块）
 */
export const wasmMemTokens = new Map<string, { fn: string; time: number; /** 模块的地址（记录里 WASM 帧的地址） */ url: string }>();
const WASM_MEM_MAX = 30000;
export function addWasmMem(row: CallRecordRow): void {
  for (const t of row.mem ?? []) if (!wasmMemTokens.has(t)) wasmMemTokens.set(t, { fn: row.label, time: row.time, url: row.frames[0]?.url ?? '' });
  // 最早的先丢
  for (const t of wasmMemTokens.keys()) { if (wasmMemTokens.size <= WASM_MEM_MAX) break; wasmMemTokens.delete(t); }
}
/** 每个 WASM 模块的数据段字符串常量，按 scriptId+长度缓存；核对字段时当盐，不依赖记录调用 */
export const wasmDataTokenCache = new Map<string, string[]>();
export const CALL_POINTS_MAX = 160;
/** 往里追（页面自己写的算法）：最多几层、一共加多少个函数 */
export const TRACE_DEPTH_MAX = 5;
export const TRACE_POINTS_MAX = 160;
export const callRec = { active: false, starting: false, points: 0, scripts: 0, seeds: 0, traced: 0,
  /** 2026-12-14 《加密位置从值出发》：按代码写法挑出的函数有几个设上了断点、往上找到了几个调用它们的函数 */
  shapes: 0, climbed: 0, seedField: '', startedAt: 0, stoppedAt: 0, note: '',
  /** 盯着的浏览器自带函数（写给人看的）；hooked：其中有页面在记录前就换掉了的（盯的是换上去的函数） */
  watching: '', hooked: '',
  /** 2026-12-06 spa14：记录着的 WASM 导出函数（写给人看的） */
  wasm: '' };
/** 原文里像是有加密函数的脚本才去解析（CryptoJS 的属性名，摘要、加密、签名的名字，摘要的初始值和 HMAC 的填充常量） */
/**
 * 记录加密调用时在多大的脚本里找加密函数（在 Worker 里找）。2026-12-06 国家医保局：解返回内容的 SM4 在 3,442,270 个字符的
 * app.js（webpack 打包、混淆过）里，原来 300 万个字符以上的脚本不找，记录时一个也没下断点。实测在这个脚本里找一遍约 5 秒
 */
export const ENTRY_SCAN_MAX = 8_000_000;
/**
 * 2026-12-18 用户（lark.yuekeyun.com 登录页：app.js 有 5,080,358 个字符，登录、RSA 加密都在里面）：原来只看 300 万个字符以内的脚本，记录时写 password 的函数
 * 一个也没下断点，记到的 encryptedString 也往外找不到交过来的那一帧（库和业务代码的模块边界、参数是哪一帧传来的、公钥写在哪都看不了），加密位置只能停在库里。
 * 只针对一个脚本的分析（写字段的函数、记到的调用所在的函数、它往外传值的那几帧、公钥的字面量）和找加密函数一样看到 ENTRY_SCAN_MAX；
 * 把每个脚本都扫一遍的（找库、找 SM2 公钥、找随机数……）照旧只看 300 万个字符以内的
 */
export const ONE_SCRIPT_MAX = ENTRY_SCAN_MAX;
const CRYPTO_ENTRY_MARK = /_createHmacHelper|_createHelper|decrypt|decipher|mod_?pow|pow(?:er)?_?mod|mod_?exp|exp_?mod|powm|md5|sha_?(?:1|224|256|384|512)|sm3|hmac|encrypt|sign(?:ature)?\b|1732584193|67452301|1779033703|6a09e667|1937774191|7380166f|909522486|36363636/i;
/**
 * 2026-12-14 《加密位置从值出发》（用户：「能不能插件自己分析出加密位置，比如一个陌生的没见过的网站」）：记录时也在按代码写法挑出的
 * 做计算的函数上等着（shape-candidates.ts，不看名字），最多 SHAPE_POINTS_MAX 个；原文里一处位运算、字符转数字、进制转换都没有的脚本不用解析
 */
export const SHAPE_POINTS_MAX = 80;
/**
 * 2026-12-18 用户（lark.yuekeyun.com 登录页，「我要的是所有网站通用」）：页面上还有好几个阿里的安全脚本（验证码、设备指纹、行为采集），里面混淆过的函数
 * 大多是循环里异或、取字符编码的写法，按写法挑出的 139 个函数里 135 个在它们里面；鼠标一动、一按键它们就调用，记录时页面十秒停了五百多次，点登录发不出请求。
 * 按写法挑的函数先从和这次请求有关的脚本里挑：写这个字段的函数所在的脚本、发这次请求的调用栈上的脚本。找到了写字段的函数时只从这些脚本里挑；
 * 没有时别的脚本每个最多挑 SHAPE_PER_SCRIPT 个（按分数），一共不超过 SHAPE_POINTS_MAX 个。认出的加密函数少时空出来的位置只给有关的脚本里的
 */
export const SHAPE_PER_SCRIPT = 16;
const SHAPE_MARK = /\^|<<|>>|imul|charCodeAt|fromCharCode|toString\(\s*(?:2|16|32|36)\s*\)/;
/**
 * 2026-12-17 用户：「记录加密调用点击完要过一会才行……你看看速度能不能加快」。网易云登录后的页面 55 个脚本，点了以后要先把每个脚本分析完
 * （找加密函数、这些函数里调用了谁、按写法挑做计算的函数），一个接一个，11～17 秒才开始记录。现在：
 * 三样在一次解析里一起做（record-scan）；看请求的时候就在后台先分析（scanAhead），点的时候多半已经分析完了；
 * 还没分析的用两个 Worker 同时做。按内容记着（脚本没变，刷新页面后也不用重新分析）
 */
const SCAN_KEEP_MAX = 400;
export const scanBy = new Map<string, RecordScan>();
const scanRunning = new Map<string, Promise<RecordScan | null>>();
const scanMarks = new WeakMap<Script, { entries: boolean; shapes: boolean; key: string }>();
/** 这个脚本要找什么（原文里没有加密函数的样子、也没有位运算之类的写法：不用解析，返回 null） */
export function scanWants(sc: Script): { entries: boolean; shapes: boolean; key: string } | null {
  let m = scanMarks.get(sc);
  if (!m) {
    const small = sc.source.length <= ENTRY_SCAN_MAX, entries = small && CRYPTO_ENTRY_MARK.test(sc.source), shapes = small && SHAPE_MARK.test(sc.source);
    m = { entries, shapes, key: entries || shapes ? codeKey(sc, false, sc.source) : '' };
    scanMarks.set(sc, m);
  }
  return m.entries || m.shapes ? m : null;
}
/** 记录前的脚本分析。分析过的直接给；正在分析的等那一次；做不成返回 null（原因在日志里） */
export function scanForRecord(sc: Script, owner: LocalOwner): Promise<RecordScan | null> {
  const m = scanWants(sc);
  if (!m) return Promise.resolve(null);
  const hit = scanBy.get(m.key);
  if (hit) return Promise.resolve(hit);
  const on = scanRunning.get(m.key);
  if (on) return on;
  const run = localTry<RecordScan>({ job: 'record-scan', code: sc.source, entries: m.entries, shapes: m.shapes }, owner, '记录加密调用：分析 ' + shortUrl(sc.url) + ' 出错').then((r) => {
    scanRunning.delete(m.key);
    if (r) {
      if (scanBy.size >= SCAN_KEEP_MAX) scanBy.delete(scanBy.keys().next().value as string);
      scanBy.set(m.key, r);
    }
    return r;
  });
  scanRunning.set(m.key, run);
  return run;
}
/** 后台先分析的脚本最大多少字符：再大的占内存太多（每个字符按 400 字节估），点了「记录加密调用」再分析 */
const SCAN_AHEAD_CHARS = 2_000_000;
const SCAN_AHEAD_WAIT_MS = 1500;
/** 放不下时最多等几次（每次 SCAN_AHEAD_WAIT_MS 的 3 倍）：不为先做这个把别的 Worker 留着的语法树挤掉 */
const SCAN_AHEAD_TRIES = 60;
let scanAheadTimer: number | null = null;
let scanAheadOn = false;
const scanAheadFailed = new WeakSet<Script>();
/** 点过请求之后（接着可能要记录加密调用）：脚本不再增加 1.5 秒后，在后台一个一个先分析好。别的活在等内存、或者放不下时等着 */
export function scanAheadSoon(): void {
  if (!session.scanAheadWanted || scanAheadOn) return;
  if (scanAheadTimer !== null) clearTimeout(scanAheadTimer);
  scanAheadTimer = window.setTimeout(() => { scanAheadTimer = null; void scanAhead(); }, SCAN_AHEAD_WAIT_MS);
}
async function scanAhead(): Promise<void> {
  if (scanAheadOn) return;
  scanAheadOn = true;
  try {
    for (let waited = 0; !callRec.starting; ) {
      const sc = scripts.find((x) => { const m = x.source.length <= SCAN_AHEAD_CHARS && !scanAheadFailed.has(x) ? scanWants(x) : null; return !!m && !scanBy.has(m.key) && !scanRunning.has(m.key); });
      if (!sc) break;
      const room = PANEL_WORKER_LIMIT - panelBudget.total() + localLanes.scan.slot.held;
      if (panelBudget.waiting() > 0 || estimateBytes(sc.source.length, LOCAL_BYTES_PER_CHAR) > room) {
        if (++waited > SCAN_AHEAD_TRIES) break;
        await new Promise((r) => setTimeout(r, SCAN_AHEAD_WAIT_MS * 3));
        continue;
      }
      if (!await scanForRecord(sc, 'scan')) scanAheadFailed.add(sc);
    }
  } finally {
    scanAheadOn = false;
    // 做完了就关掉这个 Worker，占的内存还回去
    const lane = localLanes.scan;
    if (!lane.running && !lane.queue.length) stopLocalWorker(lane);
  }
}
/** 记录着的每个函数（下标和后台的一样） */
export interface RecPoint {
  label: string;
  kind: CallRecordPoint['kind'];
  ok: boolean;
  /** 往里追的层数：0 是起点（写字段的函数：它调用的函数直接加进来）；1 以上（名字像加密 / 签名的函数也算 1）要等返回值出现在请求里才接着往里；-1：认出的标准算法入口，不往里追 */
  depth: number;
  /** 它的返回值拿它自己的参数按标准算法重算得出来（或按标准算法解得开）：是标准算法，不用往它里面追 */
  standard?: string;
  /** 对上的是它返回时的变量（它自己的、改过的参数）：标准算法在它里面，算的不是传给它的参数 */
  inside?: boolean;
  /** 正在看它是不是标准算法 */
  checking?: boolean;
  key: string;
  armedAt: number;
  /** 它调用的函数：求出来几个是页面脚本里的 / 代码里列了几处 */
  resolved?: { found: number; tried: number };
  /** 求出来了、还没加进来记录的 */
  pending?: { key: string; point: CallRecordPoint }[];
  /** 已经在记录的、它调用的函数 */
  kids: number[];
  /** 它调用的函数里，所在脚本不在「文件」列表里（或对不上函数）的 */
  unlisted: number;
  muted?: 'hot' | 'nested' | 'dull' | 'deep' | 'heap';
  /** 2026-12-15：断点按这个地址下的（http(s) 脚本，和后台一样）：刷新后新文档里加载了同一个地址的脚本才放得上（rec-gone.ts） */
  url?: string;
}
export const recPoints: RecPoint[] = [];
export const recKeyTo = new Map<string, number>();
export const recAdds = new Map<number, (data: any) => void>();
/** 一个函数在刷新前后都认得出来的记号（有地址的脚本按地址） */
export const recKey = (sc: Script, d: DiscoveredScript, bodyStart: number): string => (/^https?:/.test(sc.url) ? sc.url : 'id:' + d.scriptId) + '#' + bodyStart;
/**
 * 2026-12-16：返回值没有记到的：async 函数返回的 Promise、太长的、没等到返回的（抛了异常；从 for…of、try/finally 里返回的，V8 在那里停不下来）。请求里的值可能就是它返回的，
 * 不说成「算它的函数没有记录」。返回了别的东西的（没有返回值、布尔、对象）不算
 */
export const returnUnseen = (c: CallRecordRow): boolean => !c.ret && !(c.out !== undefined && (!c.note || /不是字符串或字节$/.test(c.note)));
/** 是哪几个函数（最多写三个），返回的是 Promise 的写出来 */
export function unseenLabels(l: CallRecordRow[]): string {
  const names = [...new Set(l.map((c) => c.label + (/^返回的是 Promise/.test(c.note ?? '') ? '，返回的是 Promise' : '')))];
  return names.slice(0, 3).join('；') + (names.length > 3 ? ' 等 ' + names.length + ' 个' : '');
}
/** b 是在 a 执行期间被调用的 */
export const nestedIn = (b: CallRecordRow, a: CallRecordRow): boolean => a.in !== undefined && a.out !== undefined && b.in !== undefined && b.out !== undefined && a.in < b.in && b.out < a.out && (!a.waits || ranIn(b, a, true));
/** ranIn 用到的：编号对回记录，求过的；记录多了几条就重新求 */
let ranKept: { n: number; last: CallRecordRow | undefined; bySeq: Map<number, CallRecordRow>; unseen: CallRecordRow[]; had: WeakMap<CallRecordRow, Map<number, boolean>> } = { n: -1, last: undefined, bySeq: new Map(), unseen: [], had: new WeakMap() };
/**
 * 2026-12-16：a 停在半路过（async 函数、生成器）：停着的时候页面在执行别的，先后说明不了 b 是在它里面调用的，要看 b 进去时的调用栈经过哪几次调用（记录器写的 under）。
 * async 函数停过以后接着执行，栈上只剩它自己，再往外的看它进去时的。sure：一定在里面，分不清是哪一次的，每一个都在 a 里面才算；不要求 sure 的：可能在里面
 */
export function ranIn(b: CallRecordRow, a: CallRecordRow, sure: boolean): boolean {
  const n = cryptoCalls.length, last = cryptoCalls[n - 1];
  if (ranKept.n !== n || ranKept.last !== last) ranKept = { n, last, bySeq: new Map(cryptoCalls.map((c) => [c.seq, c])), unseen: cryptoCalls.filter((c) => c.unseen), had: new WeakMap() };
  const { bySeq, unseen, had } = ranKept, kept = had.get(a) ?? new Map<number, boolean>();
  had.set(a, kept);
  const at = (c: CallRecordRow): boolean => {
    const key = c.seq * 2 + Number(sure), known = kept.get(key);
    if (known !== undefined) return known;
    const through = (s: number): boolean => { if (s === a.seq) return true; const o = bySeq.get(s); return !!o && o.in !== undefined && o.in > a.in! && at(o); };
    // 开始记录以前就进去了、那时还没返回的：也可能是它
    const lost = (l: number[]): boolean => unseen.some((u) => u.point === bySeq.get(l.find((s) => bySeq.has(s)) ?? 0)?.point && (u.out ?? Infinity) > c.in!);
    const yes = (c.under ?? []).some((l) => (sure ? l.every(through) && !lost(l) : l.some(through)));
    kept.set(key, yes);
    return yes;
  };
  return at(b);
}
/** 又开始记录：上一次记录留下的调用整体挪到前面去（见 startCallRecording）。0 是没记着的一次，不动 */
export function moveBack(shift: number): void {
  for (const c of cryptoCalls) { c.seq -= shift; if (c.in !== undefined) c.in -= shift; if (c.out !== undefined) c.out -= shift; if (c.under) c.under = c.under.map((l) => l.map((s) => (s ? s - shift : 0))); c.point = -1; }
}
/** 返回了同一个值的两次（签名、密文，不会碰巧一样）：b 可能在 a 里面的，就当在它里面 */
export const mayNest = (b: CallRecordRow, a: CallRecordRow): boolean => nestedIn(b, a) || (!!a.waits && nestedIn(b, { ...a, waits: undefined }) && ranIn(b, a, false));
/** a 停在半路的时候进去的、分不清是不是在它里面的（同一个函数那时还有别的调用也没返回） */
export const mixedUp = (a: CallRecordRow): CallRecordRow[] => (a.waits && a.in !== undefined && a.out !== undefined ? cryptoCalls.filter((b) => b.in !== undefined && a.in! < b.in && b.in < a.out! && ranIn(b, a, false) && !ranIn(b, a, true)) : []);
/**
 * 下断点的位置：有地址的按地址（刷新后 V8 在新加载的同一个脚本里重新放上）；2026-12-15 eval 出来的脚本按 CDP 的哈希（同样的代码再 eval 一次也停得到），都没有的按脚本编号
 */
export function pointWhere(sc: Script, d: DiscoveredScript): { url: string } | { hash: string } | Record<string, never> {
  if (/^https?:/.test(sc.url)) return { url: sc.url };
  const hash = sc.url ? undefined : cdpHashOf.get(d.scriptId);
  return hash ? { hash } : {};
}
export function tracedPoint(sc: Script, d: DiscoveredScript, fn: TraceFn, label: string): { key: string; point: CallRecordPoint } | null {
  const start = cdpPosOf(sc, fn.bodyStart, d), end = cdpPosOf(sc, fn.end, d);
  if (!start || !end) return null;
  return { key: recKey(sc, d, fn.bodyStart), point: { label, kind: 'traced', what: 'fn', scriptId: d.scriptId, ...pointWhere(sc, d), start, end, ...(fn.callees.length ? { resolve: fn.callees } : {}) } };
}
/** 2026-12-25：点过「复现代码」、页面这次的结果拿不到的函数（在原文里的位置）。认不出是加密函数的，开始记录时也带上 */
export const askedFns: { url: string; source: string; offset: number }[] = [];
export function askToRecord(sc: Script, offset: number): void {
  if (askedFns.some((a) => a.offset === offset && a.url === sc.url && a.source === sc.source)) return;
  askedFns.push({ url: sc.url, source: sc.source, offset });
  if (askedFns.length > 12) askedFns.shift();
}
export type CallRecordEvent = { kind: 'call-record-rows'; rows: CallRecordRow[] } | { kind: 'call-record-stopped'; reason: string; total: number }
  | { kind: 'call-record-found'; point: number; found: CallRecordFound[]; tried: number } | { kind: 'call-record-muted'; point: number; why: 'hot' | 'nested' | 'dull' | 'deep' | 'heap' }
  | { kind: 'call-record-climbed'; from: number; points: CallRecordClimbed[] };
/** 停在浏览器自带的函数上、已经看过要不要从它往里追的那一处（脚本、行、列） */
export const nativeSeedAsked = new Set<string>();
/**
 * 2026-12-06 用户（同花顺 q.10jqka.com.cn 的 hexin-v）：「这个插件分析不出来，改进」。
 * chameleon 把 XMLHttpRequest.open 换成了自己的函数，hexin-v 是在换上去的函数里设的：this.setRequestHeader(Pn, c)，名字 Pn 运行时才解出来。
 * open 在 send 之前就返回了，发请求那一刻的调用栈上没有它：原来点 hexin-v 写「写入位置：没找到」，记录时也从 jQuery 的 send、ajax 开始追（追不到）。
 * 现在：问后台现在 XMLHttpRequest 的方法、fetch 是不是页面换上去的函数（定义位置）；在换上去的函数里找名字是运行时算出来的请求头写入；
 * 按定义位置找到页面里活着的这个函数，在它的闭包里只读地求名字和值（manualPanel.closureEval，不用暂停）：名字就是这个字段的，就是它的写入位置。
 * 值是一个变量的，按作用域列出它在哪几处得到值（c = W()、c = qn.update()），被调用的函数也在闭包里求出定义位置：记录时直接从它们记起
 */
export const hooksAsks = new Map<number, (data: any) => void>();
let hooksSeq = 0;
/** 现在 XMLHttpRequest 的方法、fetch 里是页面换上去的函数的那几个（定义位置）。后台没答复：null */
export function pageHooks(): Promise<CallRecordHooked[] | null> {
  if (!session.rtPort || session.rtStatus !== 'connected') return Promise.resolve(null);
  const id = ++hooksSeq;
  return new Promise((resolve) => {
    hooksAsks.set(id, (data) => resolve(data?.success && Array.isArray(data.hooks) ? data.hooks : null));
    window.setTimeout(() => { if (hooksAsks.delete(id)) resolve(null); }, 8000);
    try { session.rtPort!.postMessage({ type: 'call-record-hooks', tabId: inspectedTabId, id }); } catch { hooksAsks.delete(id); resolve(null); }
  });
}
export const HOOK_TEXT: Record<string, string> = { 'XMLHttpRequest.prototype.open': 'XMLHttpRequest.open', 'XMLHttpRequest.prototype.send': 'XMLHttpRequest.send', 'XMLHttpRequest.prototype.setRequestHeader': 'XMLHttpRequest.setRequestHeader', fetch: 'fetch' };
/** 换上去的函数里的一处请求头写入，和在它的闭包里读到的名字、值；assigns：值那个变量在哪几处得到值（fn：被调用的函数的定义位置）；pre：它调用的函数 */
export interface HookWrite {
  sc: Script; hook: CallRecordHooked; hookFn: TraceFn; w: ComputedHeaderWrite; nameText: string; valueText: string;
  name?: string; value?: string; assigns: (ValueAssign & { fn?: CallRecordFound })[]; pre: CallRecordFound[];
  /** 值从哪几个函数一层层返回出来（c = W() → W 返回 r = qn.update() → qn.update 返回 R() → …） */
  chain: FlowStep[];
}
export const computedWritesBy = new Map<string, ComputedHeaderWrite[]>();
const JS_WORDS = new Set(['this', 'true', 'false', 'null', 'undefined', 'typeof', 'new', 'void', 'in', 'instanceof', 'delete', 'function', 'return', 'var', 'let', 'const', 'NaN', 'Infinity', 'arguments']);
/** a.b.c、a[0] 最前面那个名字 */
export const rootOf = (e: string): string => /^[A-Za-z_$][\w$]*/.exec(e)?.[0] ?? '';
/** 表达式里读的名字（成员的属性名、字符串里的不算）：在闭包里求值时按名字传进去 */
export function namesIn(expr: string): string[] {
  const bare = expr.replace(/(["'`])(?:\\.|(?!\1)[^\\])*\1/g, '""');
  return [...new Set((bare.match(/(?<![\w$.])[A-Za-z_$][\w$]*/g) ?? []).filter((x) => !JS_WORDS.has(x)))];
}
/**
 * 2026-12-06 同花顺：值往里一层层是从哪个函数返回出来的。每一层：按源码看它返回什么（value-flow），在它的闭包里只读地求出被调用的函数的定义位置，
 * 再看下一层（W 返回 r，r = qn.update() → qn.update 返回 R() → R 返回 Qn.encode(t) → …）。还在闭包里读它把这个值交出去时一起给的名字
 * （W 里 Wn.setCookie(On, r, …) 的 On 读出来是 "v"：写 Cookie v 的就是这一处）。callees：它调用的函数，记录时直接加进来
 */
export interface FlowStep {
  sc: Script; at: number; label: string; key?: string;
  returns: ValueReturn[]; passes: (ValuePass & { read: (string | undefined)[] })[]; callees: CallRecordFound[];
  /** 返回值来自一个求出了定义位置的函数（还有下一层）；最后一层没有 */
  leads?: true;
}
/** 一路返回出来的函数按起点记住（同一个页面里函数不变；脚本重新加载后 scriptId 不同，自然是新的） */
export const chainKept = new Map<string, FlowStep[]>();
/** 这一层函数返回的东西、它把这个值交给了谁（读出来的名字）写成一句 */
export function flowText(st: FlowStep): string {
  const ret = st.returns.map((x) => (x.via ? x.text + '（' + x.via + '）' : x.text + (x.args?.length ? '（' + x.args.join('，') + '）' : ''))).join(' 或 ');
  const pass = st.passes.filter((x) => x.read.some((v) => v !== undefined)).map((x) => x.text + '（'
    + x.args.map((a, i) => (x.read[i] !== undefined ? st.sc.source.slice(a.start, a.end) + ' 读出来是 ' + quoteShort(x.read[i]!) : '')).filter(Boolean).join('，') + '）');
  return '返回 ' + (ret || '的东西源码里看不出来') + (pass.length ? '；还把这个值交给了 ' + pass.join('、') : '');
}
/** 一次调用写在方法名上（和 V8 停下的位置一样：a.setRequestHeader(…) 的 setRequestHeader） */
export function callNameAt(src: string, start: number, end: number): number {
  const call = src.slice(start, Math.min(end, start + 200));
  const paren = call.indexOf('(');
  const dot = paren > 0 ? call.lastIndexOf('.', paren) : -1;
  return dot >= 0 ? start + dot + 1 : start;
}
/** 给记录加密调用的起点：写入所在的位置，和换上去的函数调用的、值一路返回出来的那几个函数 */
export function hookSeedOf(x: HookWrite): TraceSeed {
  const chain = x.chain.filter((st) => st.key && st.callees.length && st.leads).map((st) => ({ key: st.key!, callees: st.callees }));
  return { sc: x.sc, start: x.w.start, end: x.w.end, ...(x.pre.length ? { pre: x.pre } : {}), ...(chain.length ? { chain } : {}) };
}
/** 一个请求里的值：每个请求只拆一次（页面加载时请求很多、正文可能很大，每来一个都把最近几十个重新拆一遍会把面板占住）；Cookie 后到的重拆 */
export const requestValuesKept = new WeakMap<NetworkRequestInfo, { cookies: unknown; vals: string[] }>();
/** 记录到的一个返回值是不是请求里的值（相同、只差大小写、字节写成十六进制 / Base64 相同、一个是另一个的一段） */
export function inRequests(ret: { s?: string; h?: string }, vals: { exact: Set<string>; lower: Set<string>; long: string[] }): boolean {
  // 整段二进制的请求体在请求里是每个字节一个字符的串（ccprec：加密函数返回 ArrayBuffer 直接当请求体发）；密文只是其中一段的也算
  if (typeof ret.h === 'string') {
    if (ret.h.length < 16) return false;
    if (bytesForms(ret.h).some((x) => vals.exact.has(x))) return true;
    const bin = bytesString(Uint8Array.from((ret.h.match(/../g) ?? []).map((x) => parseInt(x, 16))));
    return vals.exact.has(bin) || (bin.length >= 16 && vals.long.some((v) => v.length >= bin.length && v.includes(bin)));
  }
  const s = ret.s ?? '';
  if (s.length < 8) return false;
  if (vals.exact.has(s) || vals.lower.has(s.toLowerCase())) return true;
  // 2026-12-14 《加密位置从值出发》S1（七麦 analysis）：返回的是一串原始字节（每个字符一个字节），请求里是它的 Base64 / 十六进制
  if (s.length <= 65536 && !/[^\u0000-\u00ff]/.test(s) && bytesForms(Array.from(s, (ch) => ch.charCodeAt(0).toString(16).padStart(2, '0')).join('')).some((x) => vals.exact.has(x))) return true;
  return s.length >= 16 && s.length <= 200_000 && vals.long.some((v) => v.includes(s) || s.includes(v));
}
/** 找出要记录的函数（认出的加密函数，加上最近看的那个字段的写入位置所在的函数），让后台在它们的入口和返回处开始记录 */
/** 记录时最多加几份不在脚本列表里、eval 出来的脚本（见 startCallRecording） */
export const EVAL_PLAN_MAX = 3;
/** 记录开始或记录中选中文件时，在现有 Worker 里生成右栏。调用记录里的返回值不能当作固定顺序。 */
export function restoreRecordingDispatch(sc: Script): void {
  if (viewInFlight.has(sc) || !/\bswitch\s*\(\s*[\w$]+\s*\[\s*[\w$]+\s*\+\+\s*\]\s*\)/.test(sc.source)) return;
  // 当前版本已经生成过的直接复用；旧版缓存可能还保留着未识别的调度循环。
  if (typeof sc.recovered === 'string' && (sc.stats?.dispatchCount != null || sc.stats?.runtime > 0)) return;
  if (session.activeScript === sc && typeof sc.recovered !== 'string') codeRecovered.textContent = RECOVERED_PENDING;
  void refreshRestoredView(sc, undefined, true).catch((err: unknown) => {
    if (session.activeScript === sc && !viewInFlight.has(sc) && codeRecovered.textContent === RECOVERED_PENDING) codeRecovered.textContent = RECOVERED_EMPTY;
    rtLog('warn', `控制流还原失败：${shortUrl(sc.url)}：${String(err)}`);
  });
}
export function stopCallRecording(): void {
  try { session.rtPort?.postMessage({ type: 'call-record-stop', tabId: inspectedTabId }); } catch { /* 后台断开时记录已经没了 */ }
}
/** 记录期间、这次加载之后发的请求：记录着的函数里，所在脚本这个页面没有加载的（rec-gone.ts）。之前发的（比如这次跳转的文档请求）是在旧页面里算的，不看 */
export function recGone(r: { time: number }): RecGone {
  return r.time >= session.docStartedAt ? recGoneOf(recPoints, docUrls) : { n: 0, all: false, urls: [] };
}
/**
 * 2026-12-07 用户（gdtv.cn）：「用户反馈记录后刷新会一直停住」「页面停留在非记录器断点时，是否显示暂停原因和“继续执行”按钮」。
 * 记录器自己的断点（加密函数、WASM 导出函数、浏览器自带的函数、刷新后留在 WASM 模块里的）由后台读完立刻继续，不会交到面板；
 * 交到面板的暂停按 reason 和断点说是谁停的。调试器只告诉插件自己下的断点（hitBreakpoints），在「源代码」里下的断点停下时是空的
 */
export function pauseWhyText(info: DebuggerPausedInfo): string {
  const top = info.callFrames[0];
  const wasm = !!top && (/^\$/.test(top.functionName) || /^wasm:|^data:application\/wasm|\.wasm(?:[?#]|$)/i.test(top.url));
  const where = top ? (top.functionName && top.functionName !== '(anonymous)' ? top.functionName + '，' : '') + (wasm ? 'WASM 模块' : top.url ? shortUrl(top.url) : '没有地址的脚本') : '';
  const at = where ? '（' + where + '）' : '';
  const r = info.reason;
  if (r === 'exception' || r === 'promiseRejection') return '页面停在抛出异常的地方' + at + '：DevTools「源代码」里勾了「在出现异常时暂停」，不是记录器停的';
  if ((info.hitBreakpoints ?? []).length) return '这是你的断点，不是记录器断点：页面停在你在 OB-Recover 里下的断点上' + at;
  if (r === 'step') return '你在单步执行' + at + '，不是记录器停的';
  if (wasm) return '页面停在 WASM 里' + at + '，没有插件的断点：是你在「源代码」里下的断点，或者刷新前留在模块里、调试器已经认不出的断点，不是记录器在读';
  // 插件这条调试连接里，「源代码」里下的断点、按的暂停、XHR / DOM / 事件监听器断点和页面里的 debugger 语句都是 other（cf 在 Chrome 155 上实测）
  if (r === 'other') return '这是你的断点，不是记录器断点：你在「源代码」里下的断点（含 XHR、DOM、事件监听器断点）、按了暂停，或者页面里的 debugger 语句' + at;
  return '页面停着（' + r + '）' + at + '，不是记录器停的';
}
/** 「源代码」面板侧栏「OB-Recover 记录」（devtools.ts 的 recPane）：DevTools 切到「源代码」后也能继续执行、停止记录 */
export const recChannel = typeof BroadcastChannel === 'function' ? new BroadcastChannel('ob-recover-rec') : null;
export function pauseNotice(info: DebuggerPausedInfo): HTMLElement {
  const row = document.createElement('div');
  row.className = 'req-rec-pause';
  const t = document.createElement('span');
  t.className = 'req-rec-text';
  t.textContent = pauseWhyText(info) + '。记录器自己的断点读完参数、返回值会立刻继续';
  const go = document.createElement('button');
  go.className = 'req-rec-btn';
  go.textContent = '继续执行';
  go.title = '让页面接着执行（同 DevTools 的 F8）；断点还在，下次走到还会停';
  go.addEventListener('click', () => { if (session.rtPort && session.rtIsPaused) session.rtPort.postMessage({ type: 'debugger-resume', tabId: inspectedTabId }); });
  row.append(t, go);
  return row;
}
/** 记录时停在浏览器自带的函数上记到的调用。不和加密调用放在一起：它们不是加密函数，帧里读到的地址、Cookie 不能当成加密的输入、输出去核对 */
export const nativeCalls: CallRecordRow[] = [];
export const NATIVE_CALLS_MAX = 400;
/**
 * 2026-12-10 未知自定义算法第 3 步（用户：「存成候选规则」）：站点规则只存本机（chrome.storage.local），不进仓库。
 * 匹配站点 + 字段；规则是管线 JSON，不存代码。逻辑在 core/site-rules.ts
 */
/** 2026-12-10 第 4 步：写字段的函数执行期间页面调用的浏览器自带函数（记录器的 PRIMS），按记录的先后 */
export const primCalls: CallRecordRow[] = [];
export const PRIM_CALLS_MAX = 600;
