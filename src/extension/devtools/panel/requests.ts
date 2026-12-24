/**
 * 请求列表的数据：分类、同一字段在各次请求里的值
 */
import { requestLabel, type WireField } from '../../../core/semantic-names.js';
import { valueShape } from '../../../core/field-verdict.js';
import { type CharArithSample } from '../../../core/char-arith.js';
import { valueLifecycle, neverChanged, sharedBlock, expiryText, type SharedBlock } from '../../../core/value-history.js';
import { cookiePairOf, guardValue, type RiverRound } from '../river-rounds.js';
import type { NetworkRequestInfo } from '../../debugger/types.js';
import { reqBadgeEl, reqBodyEl, reqCountEl, reqRailCountEl, reqRailEl } from './dom.js';
import { hostOf, pageKeyOf, quoteShort, shortUrl } from './text.js';
import { session } from './session.js';
import { scripts } from './script-store.js';
import { provEvidence, provHead } from './detail-lines.js';
import { type ChallengePage, PAST_LOADS, challengePages, challengeScripts, pastLoads, redirectOf, redirectRoot, riverDoc, riverRound } from './rounds.js';
import { addScript } from './script-flow.js';
import { FIELD_WHERE, carries, requestValuesOf, serverGave, wireFieldsOf } from './field-origin.js';

// ── 2026-12-02 路线第 1 项（docs/ROADMAP.md）：从请求反查到代码 ──
// 页面脚本发出的请求（XHR、fetch、sendBeacon、脚本插入的 <script> 即 JSONP、脚本设置的图片地址）与发出时的调用栈
// （后台从 Network.requestWillBeSent 的 initiator.stack 取，不带请求体）。点一个请求列出调用栈：
// 最上面一帧是调用 send / fetch 的那一行（「发出请求」），往下第一处不在常见库里的是「业务代码」；点一帧在还原后代码里定位（没还原的先生成），
// 「Sources」在 DevTools 的源代码面板里打开这一行，用户在那里下断点（Skill：references/hook-techniques.md「Hooking order」）。
// 列表只在「请求」页显示时画，最多留最近 REQ_MAX 个（与 Decoder 页同样的做法，见 scheduleDecoderList）
export const REQ_MAX = 300;
export const requests: NetworkRequestInfo[] = [];
// 2026-12-04 用户：请求列表和右边的详情之间「中间可以移动」。拖动分隔条改左栏宽度，记在 localStorage
// 2026-12-04 用户：「两栏宽度默认改成左边小右边大」。换一个键：以前拖动记下的宽度不再盖住新的默认
export const REQ_SPLIT_KEY = 'ob_recover_req_split_v2';
// 2026-12-05 用户：请求列表「能不能像文件那样可以收起来」。标题栏右端 « 收起，左边只留一条窄栏（» 请求 N），点它展开；
// 收起与否记在 localStorage。收起时请求照常记录，个数照常更新
export const REQ_LIST_CLOSED_KEY = 'ob_recover_req_list_closed';
export function setReqListOpen(open: boolean): void {
  if (!reqBodyEl) return;
  reqBodyEl.dataset.list = open ? 'open' : 'closed';
  if (reqRailEl) reqRailEl.hidden = open;
}
/** 常见库与框架的脚本：这些帧只标成「库」，不当作业务代码（只看地址，是推测） */
export const LIB_URL = /(jquery|zepto|axios|vendors?[.~-]|polyfill|chunk-vendors|vue(\.runtime)?([.-]\w+)*\.js|react(-dom)?[.-]|lodash|underscore|sentry|gtag|analytics|\/hm\.js|umi\.|framework[.-])/i;
export function reqPaneVisible(): boolean {
  const dock = document.getElementById('dock');
  const pane = document.querySelector('.dock-pane[data-pane=requests]') as HTMLElement | null;
  return !!dock && !!pane && !pane.hidden && dock.dataset.open === 'true';
}
/**
 * 2026-12-06 用户：「我觉的请求这里可以改一下，如果我要的请求不是XHR呢，所以在设置里全部、Fetch/XHR、文档、字体、套接字、Wasm，这些，
 * 默认勾选的是Fetch/XHR，你有想法你也可以自己改一下」。后台什么类型都转过来；列表按这里勾的类型列（和 DevTools 网络面板的分类一样）。
 * Fetch/XHR 也包括页面脚本发出的 JSONP（脚本插入的 <script>）、sendBeacon、EventSource——原来默认就列这些，接口请求常常是它们。
 * 只是列表里不列（记录照旧：字段溯源、同一接口的值仍按全部请求算），标签上的个数也按列出来的算；改了马上重画。
 * 取代原来的「不显示图片请求」（2026-12-04）：那时选了显示图片的，默认多勾上「图片」
 */
export type ReqCat = 'xhr' | 'doc' | 'css' | 'js' | 'font' | 'img' | 'media' | 'manifest' | 'ws' | 'wasm' | 'other';
export const REQ_CATS: { key: ReqCat; label: string; tip: string }[] = [
  { key: 'xhr', label: 'Fetch/XHR', tip: 'XHR、fetch，和页面脚本发出的 JSONP（脚本插入的 <script>）、sendBeacon、EventSource' },
  { key: 'doc', label: '文档', tip: '页面和 iframe 的 HTML' },
  { key: 'css', label: 'CSS', tip: '样式表' },
  { key: 'js', label: 'JS', tip: 'HTML 里写的脚本（页面脚本插入的 JSONP 算在 Fetch/XHR 里）' },
  { key: 'font', label: '字体', tip: '字体文件' },
  { key: 'img', label: '图片', tip: '图片（img、背景图、图片打点）' },
  { key: 'media', label: '媒体', tip: '音频、视频' },
  { key: 'manifest', label: '清单', tip: 'Web 应用清单（manifest）' },
  { key: 'ws', label: '套接字', tip: 'WebSocket 连接（建连接时的地址和调用栈）' },
  { key: 'wasm', label: 'Wasm', tip: '返回的是 WebAssembly 模块（application/wasm）' },
  { key: 'other', label: '其他', tip: '别的类型（预取、CORS 预检、文本轨道……）' },
];
export const REQ_TYPES_KEY = 'ob_recover_request_types';
export function reqCatOf(r: NetworkRequestInfo): ReqCat {
  const t = r.type;
  if (/wasm/i.test(r.mimeType ?? '')) return 'wasm';
  if (t === 'XHR' || t === 'Fetch' || t === 'Ping' || t === 'EventSource') return 'xhr';
  // 页面脚本插入的 <script>（JSONP）和脚本发出的别的请求：原来就列在这里
  if ((t === 'Script' || t === 'Other') && r.initiatorType === 'script' && r.frames.length) return 'xhr';
  if (t === 'Script') return 'js';
  if (t === 'Document') return 'doc';
  if (t === 'Stylesheet') return 'css';
  if (t === 'Font') return 'font';
  if (t === 'Image') return 'img';
  if (t === 'Media') return 'media';
  if (t === 'Manifest') return 'manifest';
  if (t === 'WebSocket') return 'ws';
  return 'other';
}
/** 勾了哪些类型。没设过：Fetch/XHR（原来选了显示图片的，再加上图片） */
function loadReqTypes(): Set<ReqCat> {
  try {
    const v = JSON.parse(localStorage.getItem(REQ_TYPES_KEY) ?? 'null');
    if (Array.isArray(v)) return new Set(v.filter((x): x is ReqCat => REQ_CATS.some((c) => c.key === x)));
  } catch { /* 用默认 */ }
  return new Set<ReqCat>(localStorage.getItem('ob_recover_hide_image_requests') === '0' ? ['xhr', 'img'] : ['xhr']);
}
export const reqTypes = loadReqTypes();
export const reqTypeBoxes = Array.from(document.querySelectorAll<HTMLInputElement>('#opt-req-types input[data-req-type]'));
export function syncReqTypeBoxes(): void {
  for (const b of reqTypeBoxes) b.checked = b.dataset.reqType === 'all' ? REQ_CATS.every((c) => reqTypes.has(c.key)) : reqTypes.has(b.dataset.reqType as ReqCat);
}
const shownCat = (r: NetworkRequestInfo): boolean => reqTypes.has(reqCatOf(r));
/** 列表里列出的请求（设置里勾了的类型） */
export function listedRequests(): NetworkRequestInfo[] {
  return requests.filter(listedOne);
}
/**
 * 2026-12-06：每个返回用 Set-Cookie 设了哪些 Cookie（名字，区分大小写；值不要），按标签页记着，从连接调试器起，刷新页面也不清：
 * 文档、挑战页这种列表默认不列的返回也算。字段溯源里写「这个 Cookie 是服务器发的（HttpOnly，页面脚本读不到）」用它
 */
/** expires：Set-Cookie 写的过期时间（毫秒时间戳）；没写的是会话 Cookie */
export interface CookieSetter { url: string; type: string; status: number; time: number; httpOnly: boolean; document: boolean; frameUrl?: string; expires?: number }
export const cookieSetters = new Map<string, CookieSetter[]>();
export function onSetCookie(ev: { url: string; resourceType: string; documentURL: string; status: number; cookies: { name: string; httpOnly: boolean; expires?: number }[] }): void {
  const time = Date.now();
  for (const c of ev.cookies) {
    const list = cookieSetters.get(c.name) ?? [];
    list.push({ url: ev.url, type: ev.resourceType, status: ev.status, time, httpOnly: c.httpOnly, document: ev.resourceType === 'Document', ...(ev.documentURL && ev.documentURL !== ev.url ? { frameUrl: ev.documentURL } : {}), ...(c.expires !== undefined ? { expires: c.expires } : {}) });
    if (list.length > 20) list.splice(0, list.length - 20);
    cookieSetters.set(c.name, list);
  }
  if (cookieSetters.size > 500) cookieSetters.delete(cookieSetters.keys().next().value as string);
}
/** 用 Set-Cookie 设过这个名字的每一个返回，最早的在前；没有就是空数组 */
export function cookieSetBy(name: string): CookieSetter[] {
  return [...(cookieSetters.get(name) ?? [])].sort((a, b) => a.time - b.time);
}
/** 「有效期到 2036-12-03（约 10 年）」；会话 Cookie（没写过期时间）写「关掉浏览器就失效」 */
export const cookieLifeText = (s: CookieSetter): string => (s.expires !== undefined ? '有效期' + expiryText(s.expires, s.time) : '没写过期时间，关掉浏览器就失效');
/**
 * 2026-12-06 同花顺（直接打开接口地址）：r 这个文档是挑战页之后重新打开的——同一页面（来源 + 路径）上一次打开返回了挑战页常用的状态码、
 * 存下了 HTML（challengePages），r 是那之后这个页面第一次打开（两分钟内）。不按网站、脚本的名字认。
 * 返回挑战页的那次请求和存下的内容；不是的给 null
 */
export function challengeBefore(r: NetworkRequestInfo): { page: ChallengePage; req: NetworkRequestInfo } | null {
  if (r.type !== 'Document' || !challengePages.size || challengePages.has(r.requestId)) return null;
  const key = pageKeyOf(r.url);
  const docs = [...pastLoads.flat(), ...requests].filter((x) => x.type === 'Document' && pageKeyOf(x.url) === key).sort((a, b) => a.time - b.time);
  const at = docs.indexOf(r);
  const prev = at > 0 ? docs[at - 1] : undefined;
  const page = prev ? challengePages.get(prev.requestId) : undefined;
  // 挑战页要在页面里跑脚本（外链或内联）：没有脚本的 401、403 错误页，用户自己刷新一下不算
  return prev && page && (page.facts.scripts.length > 0 || page.facts.inline > 0) && r.time - prev.time < 120_000 ? { page, req: prev } : null;
}
/**
 * 列表里列不列：设置里勾了这一类，或者是挑战页之后重新打开的文档（不论勾没勾「文档」：直接打开接口地址时页面里没有别的请求）。
 * 2026-12-17：瑞数的页面也一样：页面里可能没有别的请求，得有一行能点开「瑞数」一节。它接着自己重新打开了的，列重新打开的那一次就够了
 * （带着 Cookie 刷新、直接返回 200 的那一页，riverRound 给的是前面抓到的那一轮，那不是它自己重新打开的，照样列）
 */
export function listedOne(r: NetworkRequestInfo): boolean {
  if (shownCat(r)) return true;
  if (r.type !== 'Document') return false;
  if (challengeBefore(r)) return true;
  if (!riverDoc(r)) return false;
  const rd = riverRound(r);
  return !(rd?.page.requestId === r.requestId && rd.stage2?.linked);
}
/**
 * 2026-12-06 同花顺：挑战页加载的脚本放进脚本列表（源码是返回时存下的）。挑战页接着重新打开同一页面，浏览器丢掉了这些脚本，
 * 新文档里也没有它们（直接打开接口地址：200 的页面一个脚本都没有，列表原来是空的）。
 * 只在页面已经重新打开之后放（这次页面加载里有挑战页之后重新打开的文档，challengeBefore），只放那一个挑战页加载的，标上「挑战页加载的」；
 * 挑战页本身还在时它的脚本照常由网络请求收进列表。列表里已经有（地址、源码都相同）的不重复放
 */
export function listChallengeScripts(): void {
  if (!challengeScripts.size) return;
  let c: ReturnType<typeof challengeBefore> = null;
  for (let i = requests.length - 1; i >= 0 && !c; i--) if (requests[i].type === 'Document') c = challengeBefore(requests[i]);
  if (!c) return;
  for (const s of challengeScripts.values()) {
    if (s.documentURL !== c.page.url || Math.abs(s.at - c.page.at) > 120_000) continue;
    if (!scripts.some((x) => x.url === s.url && x.source === s.source)) addScript(s.url, s.source, undefined, shortUrl(s.url) + '（挑战页加载的）');
  }
}
export function archiveLoad(upTo?: NetworkRequestInfo): void {
  const at = upTo ? requests.indexOf(upTo) : -1;
  const list = (at >= 0 ? requests.slice(0, at) : requests.slice()).filter((x) => x.type !== 'Image' && x.type !== 'Font' && x.type !== 'Stylesheet' && x.type !== 'Media');
  if (!list.length) return;
  pastLoads.push(list);
  if (pastLoads.length > PAST_LOADS) pastLoads.splice(0, pastLoads.length - PAST_LOADS);
}
/** 和 f 是同一个字段：同一主机、同一位置（请求头不分大小写）、同一路径；整段正文只算同一接口的 */
export function sameFieldIn(x: NetworkRequestInfo, r: NetworkRequestInfo, f: WireField): string[] {
  // 同一类请求才比：瑞数的脚本 Cookie 只在发接口请求前重写，文档和它加载的脚本、样式带的是同一个值，放在一起就看不出「每个请求都换」
  if (hostOf(x.url) !== hostOf(r.url) || reqCatOf(x) !== reqCatOf(r)) return [];
  if (f.where === 'raw-body' && requestLabel({ method: x.method, url: x.url }) !== requestLabel({ method: r.method, url: r.url })) return [];
  const name = f.where === 'header' ? f.path.toLowerCase() : f.path;
  return wireFieldsOf(x).filter((g) => g.where === f.where && (f.where === 'header' ? g.path.toLowerCase() : g.path) === name).map((g) => g.value);
}
/** 这个字段在这次页面加载里（到 r 为止，含 r 之后已发的）和之前几次页面加载里的值；cur 的第一个是 f 自己的值 */
/**
 * 2026-12-06 9d（易盾的 fp）：这次页面加载里 2 个以上的请求都带着同一个值——是加载页面时算好的，再发请求不会重算，
 * 记录加密调用时要刷新页面才记得到。提示里写「刷新页面」，不写「让页面再发一次请求」
 */
export function sameThroughLoad(r: NetworkRequestInfo, f: WireField): 'load' | 'stored' | 'unchanged' | { cookie: string } | null {
  const h = fieldHistory(r, f);
  const k = valueLifecycle(h.cur, h.prev).kind;
  // 刷新前的页面加载里也是这个值：这次页面加载里只有一个请求带它也说得上（2026-12-07 93：酷狗刷新后的 dfid、易盾刷新后的 fp）
  if (k === 'constant') {
    // 就是某个 Cookie 的值：存在 Cookie 里，刷新只是读出来（9d 复核 R2、R4，酷狗的 kg_mid、kg_dfid）。写明删哪一个
    const c = f.where === 'cookie' ? f.field : requests.flatMap((x) => wireFieldsOf(x)).find((g) => g.where === 'cookie' && g.value === f.value)?.field;
    if (c) return { cookie: c };
    // 里面的毫秒时间戳刷新后也没变：重算会换时间，是存着读出来的（2026-12-07 93 实测易盾的 fp：刷新后整个值连同时间戳都和刷新前一样）
    // 整分钟（整点、整天）的时间戳不算：同一个钟头里刷新，重算出来也一样（9d 复核 K1）
    const st = valueShape(f.value, r.time).stamp;
    if (st && st.ms % 60000 !== 0) return 'stored';
    // 没有时间戳的（固定接口上不带时间的签名）：刷新可能重算，也可能是存着的
    return 'unchanged';
  }
  if (h.reqs < 2) return null;
  if (k !== 'per-load' && k !== 'per-load-unknown') return null;
  // 带着这个值的请求别的字段也都一样（轮询同一个接口、同一秒发两次）：可能是每次都重算、只是输入相同，不能说不会重算（9d 复核 R1）
  const others = new Set(requests.filter((x) => sameFieldIn(x, r, f).includes(f.value)).map((x) => wireFieldsOf(x)
    .filter((g) => !(g.where === f.where && g.path === f.path)).map((g) => g.where + ':' + g.path + '=' + g.value).sort().join('&')));
  if (others.size < 2) return null;
  return 'load';
}
/**
 * 2026-12-08 birdreport（刷新后第一个请求的 X-Captcha-Ticket：每个请求都换的值，刷新后第一个请求带的却是刷新前发过的那一个）：
 * 刷新前的页面加载里有请求带过一模一样的值——这次页面加载多半没有重算，是存着读出来的，记录不到算它的调用。
 * 这次页面加载里后来有请求换了新值的，指过去；没有的，说清掉本地存储再刷新。不是这种情况给 null
 */
export function carriedOverText(r: NetworkRequestInfo, f: WireField): string | null {
  const h = fieldHistory(r, f);
  if (f.value.length < 8 || !h.prev.some((l) => l.includes(f.value))) return null;
  const seenBefore = new Set(h.prev.flat());
  const newer = requests.some((x) => x !== r && x.time > r.time && sameFieldIn(x, r, f).some((v) => v !== f.value && !seenBefore.has(v)));
  return '这个值刷新前的页面加载里就有请求带过（一模一样）：这次页面加载多半没有重算它，是存着读出来的，所以记录不到算它的调用'
    + (newer ? '。这次页面加载里后来的请求换了新值：点那个请求里的这个字段，看新值是怎么来的'
      : '。要看它是怎么来的：在 DevTools「应用」里清掉这个网站的 Local Storage、Session Storage、IndexedDB（存在那里的登录状态也会清掉），再刷新页面，再点新请求里的这个字段');
}
/** 这次页面加载没有算这个值：刷新前就有，而且是存着读出来的（Cookie 的值，或时间戳也没变） */
export function keptFromBefore(r: NetworkRequestInfo, f: WireField): boolean {
  const w = sameThroughLoad(r, f);
  return w === 'stored' || (!!w && typeof w === 'object');
}
/** 记录加密调用时要怎么让页面重算这个值 */
export function recomputeHint(r: NetworkRequestInfo, f: WireField): string {
  const w = sameThroughLoad(r, f);
  // 「这次页面加载里没变」只说可能（每次都变的 _=时间戳、请求号也会让别的字段不同；9d 复核 R3）；刷新页面在两种情况下都管用
  return w === 'load' ? '这个值在这次页面加载里没变，可能是加载页面时算好的：刷新页面（刷新也会让页面重发请求），再点新请求里的这个字段'
    : w === 'stored' ? '这个值刷新页面也不变，里面的时间戳也和刷新前一样（重算会换时间）：多半存在本地存储里，刷新只是读出来。在 DevTools「应用」里清掉这个网站的 Local Storage、Session Storage、IndexedDB（不用清 Cookie；存在那里的登录状态也会清掉），再刷新页面，再点新请求里的这个字段'
    : w === 'unchanged' ? '这个值刷新页面也不变：先刷新页面，再点新请求里的这个字段；还记录不到，多半存在本地存储里，在 DevTools「应用」里清掉这个网站的 Local Storage、Session Storage、IndexedDB（存在那里的登录状态也会清掉）再刷新页面'
    : w ? '这个值刷新页面也不变，就是 Cookie ' + w.cookie + ' 的值，刷新只是从 Cookie 里读出来：在浏览器里删掉 Cookie ' + w.cookie + '（DevTools「应用」→ Cookie）再刷新页面，再点新请求里的这个字段'
    : '让页面再发一次这个请求（重新搜索、翻页或刷新页面），再点新请求里的这个字段';
}
/** 同上，写在面板上的一句（为什么要这么做见 recomputeHint） */
export function recomputeStep(r: NetworkRequestInfo, f: WireField): string {
  const w = sameThroughLoad(r, f);
  return (w === 'load' || w === 'unchanged' ? '刷新页面' : w === 'stored' ? '在 DevTools「应用」里清掉这个网站的本地存储，再刷新页面' : w ? '在浏览器里删掉 Cookie ' + w.cookie + '，再刷新页面' : '让页面再发一次') + '，再点新请求里的这个字段';
}
export function fieldHistory(r: NetworkRequestInfo, f: WireField): { cur: string[]; reqs: number; apis: number; prev: string[][]; prevReqs: number } {
  // 一串重定向只算一个请求（spa14：/api/movie?… 被 301 到 /api/movie/?…，两次带着同一个 sign）：r 所在的那一串只留 r，别的只留最早那一次
  const rr = redirectRoot(r);
  const mine = requests.filter((x) => (x === r || (!redirectOf.has(x) && redirectRoot(x) !== rr)) && sameFieldIn(x, r, f).length > 0);
  const cur = [f.value, ...mine.flatMap((x) => (x === r ? sameFieldIn(x, r, f).filter((v, i, a) => !(v === f.value && a.indexOf(v) === i)) : sameFieldIn(x, r, f)))];
  const apis = new Set(mine.map((x) => requestLabel({ method: x.method, url: x.url }))).size;
  const past = pastLoads.map((l) => l.filter((x) => !redirectOf.has(x)).map((x) => sameFieldIn(x, r, f)).filter((v) => v.length > 0));
  return { cur, reqs: mine.length, apis, prev: past.map((l) => l.flat()), prevReqs: past.reduce((n, l) => n + l.length, 0) };
}
/** 三次都没变过（见 core/value-history.ts 的 neverChanged） */
export function steadyField(r: NetworkRequestInfo, f: WireField): boolean {
  const h = fieldHistory(r, f);
  return neverChanged(f.value, h.cur, h.prev, h.reqs + h.prevReqs);
}
/**
 * 与这次请求里别的字段相同：同一个值带了几处（它是怎么来的另外查）；没有相同的是空串。
 * 2026-12-06 kugou：mid 与 query 参数 uuid、Cookie kg_mid 都相同，原来只写第一个（uuid），看不出它就是 Cookie 里的那个值
 */
export function sameValueText(r: NetworkRequestInfo, f: WireField): string {
  const v = f.value;
  const twins = v.length >= 6 ? wireFieldsOf(r).filter((g) => !(g.where === f.where && g.path === f.path) && g.value === v) : [];
  if (!twins.length) return '';
  const at = twins.slice(0, 4).map((g) => (FIELD_WHERE[g.where] ?? '') + g.path).join('、');
  return '这个值与' + (/^[a-z]/i.test(at) ? ' ' : '') + at + (twins.length > 4 ? ' 等 ' + twins.length + ' 处' : '')
    + ' 的值完全相同（同一个值带了' + (twins.length === 1 ? '两' : ' ' + (twins.length + 1) + ' ') + '处）';
}
export const WHERE_LABEL: Record<WireField['where'], string> = { query: '地址参数', header: '请求头', cookie: 'Cookie', body: '正文字段', form: '表单字段', 'raw-body': '正文' };
/** 值里各个值共有的那一段标出来（值不长，整个显示） */
function sharedView(value: string, b: SharedBlock): HTMLElement {
  const pre = document.createElement('pre');
  pre.className = 'req-body-text open';
  const mark = document.createElement('mark');
  mark.className = 'req-shared';
  mark.textContent = b.text;
  pre.append(value.slice(0, b.start), mark, value.slice(b.end));
  pre.title = '标出来的是各个值共有的那一段';
  return pre;
}
/**
 * 「怎么变」「共有的一段」：拿同一个字段在这次页面加载、刷新前几次页面加载里的值比出来的（只看实际发出的值，见 core/value-history.ts）。
 * 华能电商的 kbfJdf1e：每个请求都换，中间 60 多个字符在一次页面加载里都相同、刷新后换掉；Cookie S6J51OuUjLieP：页面脚本在每个请求之前重写
 * 2026-12-16 用户（截图圈出下面单独一行的「这个值与…的值完全相同」）：「这句话加到上面，上面那句的括号里的不要显示」「怎么变的如果三次都不变，就显示成绿色」：
 * same（sameValueText）接在「怎么变」这一行后面；还要怎么做才看得出来，改成悬停说明
 */
export function valueChangeLines(r: NetworkRequestInfo, f: WireField, same: string): HTMLElement[] {
  const h = fieldHistory(r, f);
  const lc = valueLifecycle(h.cur, h.prev);
  const out: HTMLElement[] = [];
  const scope = '这次页面加载里 ' + h.reqs + ' 个请求' + (h.apis > 1 ? '（' + h.apis + ' 个接口）' : '') + '带了它';
  const prevN = (k: number): string => '刷新前的 ' + k + ' 次页面加载';
  // 页面脚本写的 Cookie（服务器没用 Set-Cookie 设过、带上的不是 HttpOnly）每个请求都换：是在发每个请求之前重写的
  const scriptCookie = f.where === 'cookie' && !cookieSetBy(f.field).length;
  const cls = steadyField(r, f) ? 'ok' : 'info';
  const say = (text: string, tip?: string): HTMLElement => provHead(cls, '怎么变', text + (same ? '，' + same : ''), tip ? { tip } : {});
  if (lc.kind === 'per-request') {
    out.push(say('每个请求都换新值'), provEvidence(scope + '，' + lc.n + ' 个值各不相同' + (lc.prevPerRequest ? '；' + prevN(lc.prevPerRequest) + '也是这样' : '')
      + (scriptCookie ? '。服务器没有用 Set-Cookie 设过它：是页面脚本在发每个请求之前重写的' : '')));
  } else if (lc.kind === 'per-load') {
    out.push(say('一次页面加载里不变，刷新后换了'), provEvidence(scope + '，都是这个值；' + prevN(lc.prevLoads) + '里' + (lc.prevSame ? '有 ' + lc.prevSame + ' 次相同、' + (lc.prevLoads - lc.prevSame) + ' 次不同' : '都是别的值')));
  } else if (lc.kind === 'constant') {
    out.push(say('刷新页面也不变'), provEvidence(scope + '，和' + prevN(lc.prevLoads) + '都是这个值'));
  } else if (lc.kind === 'per-load-unknown') {
    out.push(say('这次页面加载里不变', '刷新页面后再点这个字段，能看出它跟不跟着页面加载换'), provEvidence(scope + '，都是这个值'));
  } else if (lc.kind === 'mixed') {
    out.push(say('有的请求相同、有的不同'), provEvidence(scope + '，有 ' + lc.distinct + ' 个不同的值'));
  } else if (lc.kind === 'differs-from-prev') {
    out.push(say('和刷新前的值不同', '这次页面加载里只有这一个请求带它：让页面再发一次请求，能看出是每个请求都换还是跟着页面加载换'),
      provEvidence(prevN(lc.prevLoads) + '里各只有一个请求带它，值都和这次不同'));
  }
  if (lc.kind !== 'per-request' && lc.kind !== 'mixed') return out;
  const b = sharedBlock(h.cur);
  // 只写夹在中间的一段（瑞数 kbfJdf1e 的会话块）。从头开始的共同段多半是密文的第一块（同一把密钥、IV 加密开头相同的明文，d2 复核：qcc 的 Content），
  // 写出来像是会话标记，不写
  if (!b || b.start === 0 || b.end >= b.of) return out;
  const tail = b.of - b.end;
  out.push(provHead('info', '共有的一段', '第 ' + (b.start + 1) + '–' + b.end + ' 个字符（' + b.text.length + ' 个）在这次页面加载的 ' + new Set(h.cur).size + ' 个值里都相同'
    + (b.start || tail ? '，变的是' + [b.start ? '前 ' + b.start + ' 个' : '', tail ? '后 ' + tail + ' 个' : ''].filter(Boolean).join('和') + '字符' : '')));
  out.push(sharedView(f.value, b));
  const last = [...h.prev].reverse().find((p) => p.length > 0);
  if (last) {
    if (last.some((v) => v.includes(b.text))) out.push(provEvidence('刷新前的那次页面加载里也是这一段：刷新页面它也不变'));
    else {
      const pb = sharedBlock(last);
      out.push(provEvidence('刷新前的那次页面加载里' + (pb ? '共有的是另一段（' + quoteShort(pb.text) + '）' : '没有这一段') + '：这一段跟着页面加载换'));
    }
  }
  if (b.text.length >= 16) {
    const also = [...new Set(wireFieldsOf(r).filter((g) => !(g.where === f.where && g.path === f.path) && g.value.includes(b.text)).map((g) => WHERE_LABEL[g.where] + ' ' + g.path))];
    if (also.length) out.push(provEvidence('这次请求的' + also.slice(0, 4).join('、') + ' 里也有这一段'));
  }
  return out;
}
export function updateRequestCounts(): void {
  const n = listedRequests().length;
  if (reqCountEl) reqCountEl.textContent = String(n);
  if (reqBadgeEl) reqBadgeEl.textContent = n ? String(n) : '';
  if (reqRailCountEl) reqRailCountEl.textContent = n ? String(n) : '';
}
/** requestWillBeSentExtraInfo 可能比 requestWillBeSent 先到：Cookie 先存着，请求来了再挂上 */
export const pendingCookies = new Map<string, { cookies: { name: string; value: string }[]; httpOnly?: string[]; headers?: { name: string; value: string }[]; httpOnlyAt?: number[] }>();
export function reqEmpty(text: string): HTMLElement {
  const d = document.createElement('div');
  d.className = 'empty-state';
  d.textContent = text;
  return d;
}
/** 不是 XHR / fetch 的请求标出类型：JSONP 等脚本、图片打点、sendBeacon；2026-12-06 起还有文档、样式、字体、套接字、Wasm 这些 */
export function reqTypeLabel(type: string, mimeType?: string): string {
  if (/wasm/i.test(mimeType ?? '')) return 'Wasm';
  return type === 'Script' ? '脚本' : type === 'Image' ? '图片' : type === 'Ping' ? 'Beacon' : type === 'EventSource' ? 'SSE' : type === 'Document' ? '文档' : type === 'Stylesheet' ? 'CSS'
    : type === 'Font' ? '字体' : type === 'Media' ? '媒体' : type === 'Manifest' ? '清单' : type === 'WebSocket' ? '套接字' : type === 'XHR' || type === 'Fetch' || !type ? '' : '其他';
}
export function shortReqUrl(u: string): string {
  try { const x = new URL(u); return x.pathname + (x.search.length > 60 ? x.search.slice(0, 57) + '…' : x.search); } catch { return u; }
}
/** 一个请求在列表里的那一行：建一次一直用（见 renderRequestList） */
export const reqRowOf = new WeakMap<NetworkRequestInfo, HTMLElement>();
/** 这个地址的请求（JSONP）在 r 之前发过 */
export function jsonpEarlier(url: string, r: NetworkRequestInfo, v: string): boolean { return requests.some((x) => x !== r && x.url === url && x.time <= r.time && !carries(x, v)); }
export function rememberServerGave(v: string, label: string, r: NetworkRequestInfo): void {
  const k = siteOfLoad(r) + ' ' + v;
  serverGave.delete(k);
  serverGave.set(k, { label, load: session.pageLoadId });
  if (serverGave.size > 500) serverGave.delete(serverGave.keys().next().value as string);
}
/** 这次页面加载的页面地址的来源（第一个页面文档请求的；没有就用这个请求的） */
export function siteOfLoad(r: NetworkRequestInfo): string {
  const doc = requests.find((x) => x.type === 'Document');
  try { return new URL(doc?.url ?? r.url).origin; } catch { return ''; }
}
/** 逐字符算术变换（char-arith.ts）的请求样本：同一个接口同一个字段的几次请求，带其余字段（含请求头）和请求时间 */
export function charArithSamples(r: NetworkRequestInfo, f: WireField): CharArithSample[] {
  const label = requestLabel({ method: r.method, url: r.url });
  const isTarget = (g: WireField): boolean => g.where === f.where && (f.where === 'header' ? g.path.toLowerCase() === f.path.toLowerCase() : g.path === f.path);
  const mk = (x: NetworkRequestInfo, value: string): CharArithSample => ({
    value, time: x.time,
    fields: wireFieldsOf(x).filter((g) => !isTarget(g)).map((g) => ({ where: g.where, path: g.path, field: g.field, value: g.value })),
  });
  const out: CharArithSample[] = [mk(r, f.value.trim())];
  const seen = new Set([out[0].value]);
  for (const x of requests) {
    if (out.length >= 12) break;
    if (x === r || requestLabel({ method: x.method, url: x.url }) !== label) continue;
    const val = sameFieldIn(x, r, f).map((s) => s.trim()).find((s) => s && !seen.has(s));
    if (!val) continue;
    seen.add(val);
    out.push(mk(x, val));
  }
  return out;
}
export function recentRequestValues(): { exact: Set<string>; lower: Set<string>; long: string[] } {
  const last = requests[requests.length - 1];
  const at = requests.length + ':' + (last?.requestId ?? '');
  if (session.recentValuesKept?.at === at) return session.recentValuesKept;
  const exact = new Set<string>();
  for (const r of requests.slice(-40)) for (const v of requestValuesOf(r)) exact.add(v);
  session.recentValuesKept = { at, exact, lower: new Set([...exact].map((v) => v.toLowerCase())), long: [...exact].filter((v) => v.length >= 16 && v.length <= 262144) };
  return session.recentValuesKept;
}
/**
 * 保护脚本给每个接口请求加的：每个接口请求都带、每个请求都换、值像它加的那种的地址参数和请求头（名字相同的放在一起；值是在哪：地址参数、请求头）。
 * 它只给发往这一页自己网站（host）的请求加：点开的是页面文档、别的网站的接口时（pro.ouyeel.com、gd.etax.chinatax.gov.cn，实测都没有），看这个网站最近的一个接口请求
 */
export function riverAdded(r: NetworkRequestInfo, host: string): Map<string, string[]> {
  const xhrs = requests.filter((x) => hostOf(x.url) === host && reqCatOf(x) === 'xhr');
  const api = xhrs.includes(r) ? r : xhrs[xhrs.length - 1] ?? r;
  const added = new Map<string, string[]>(), fields = wireFieldsOf(api).filter((f) => guardValue(f.value));
  // 先看地址参数：请求头的名字不分大小写，两处都有的，名字照地址里的写（导出的 addedParams 要和地址里的对得上）
  for (const f of [...fields.filter((x) => x.where === 'query'), ...fields.filter((x) => x.where === 'header')]) {
    const h = fieldHistory(api, f);
    if (h.reqs < 2 || h.reqs < Math.min(xhrs.length, 3) || valueLifecycle(h.cur, []).kind !== 'per-request') continue;
    const name = [...added.keys()].find((n) => f.where === 'header' && n.toLowerCase() === f.field.toLowerCase()) ?? f.field;
    added.set(name, [...(added.get(name) ?? []), WHERE_LABEL[f.where]]);
  }
  return added;
}
/** 这一轮成对的 Cookie 叫什么：先看点开的这个请求带了哪些，再看同一个网站别的请求（后发的先看），最后看第 2 段的文档请求 */
export function riverPair(r: NetworkRequestInfo, rd: RiverRound<ChallengePage> | null): { server: string; script: string } | null {
  const of = (x: NetworkRequestInfo): ReturnType<typeof cookiePairOf> => cookiePairOf(x.httpOnlyCookies ?? [], (x.cookies ?? []).map((c) => c.name));
  const host = hostOf(rd ? rd.page.url : r.url);
  const sent = rd?.stage2?.doc?.meta?.requestCookies ?? [];
  return of(r) ?? [...pastLoads.flat(), ...requests].reverse().filter((x) => hostOf(x.url) === host).map(of).find((p) => !!p)
    ?? cookiePairOf(sent.filter((c) => c.httpOnly).map((c) => c.name), sent.filter((c) => !c.httpOnly).map((c) => c.name));
}
