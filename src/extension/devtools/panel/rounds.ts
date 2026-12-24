/**
 * 瑞数：这次加载经过的页面
 */
import { type ChallengeFacts } from '../../../core/challenge-page.js';
import { type RoundBundle, type RoundSample, type RoundStage2, type Stage2Script } from '../../../core/ruishu-round.js';
import { type ObservedRequest } from '../../../core/observed-request.js';
import { PAGE_CAP_COUNT, PAGE_CAP_BYTES, STAGE2_CAP_COUNT, STAGE2_CAP_BYTES } from '../../../core/round-target.js';
import { noHash } from '../../../core/html-tags.js';
import { riverRoundOf, type RiverPage, type RiverRound, type RiverStep } from '../river-rounds.js';
import type { NetworkRequestInfo } from '../../debugger/types.js';
import { pageKeyOf } from './text.js';
import { discoveredScripts } from './script-store.js';
import { copyLine } from './detail-lines.js';

/**
 * 2026-12-06 华能电商（瑞数）：一个字段怎么变（每个请求都换 / 一次页面加载里不变、刷新后换）要和刷新前的请求比。
 * 刷新、跳转时把这次页面加载的请求留一份（最近 PAST_LOADS 次），只在比较字段的值时用；列表、调用栈都不用它们
 */
export const PAST_LOADS = 3;
export const pastLoads: NetworkRequestInfo[][] = [];
/**
 * 2026-12-06 华能电商（瑞数）：挑战页（返回 412、202 的文档）的 HTML，返回时就存下的（cdp-client 的 network-document-html：
 * 页面接着就重新打开，浏览器不再留它）。按 requestId，最多留 8 个。「瑞数」一节从里面取挑战 JS 的地址
 */
// 2026-12-06 同花顺：挑战页常用的状态码都存（401、403、412、429、503、202，见 cdp-client 的 CHALLENGE_STATUSES）；at：面板收到的时间
// 2026-12-07 指令 B：round：配对用的 loaderId、返回头、Set-Cookie 的值、请求时的 UA（cdp-client 在挑战页上给；只在「导出这一轮」时用）
// 2026-12-17：prev：它是前面一轮的第 2 段自己打开的（见 river-rounds.ts）
export interface ChallengePage extends RiverPage { requestId: string; html: string; truncated?: boolean; facts: ChallengeFacts; at: number }
export const challengePages = new Map<string, ChallengePage>();
/**
 * 2026-12-17 用户：「瑞数这里只有华能电子商务才有导出这一轮吗？我要如果有瑞数的都要有导出这一轮」。
 * 后台在 HTML 里认出是瑞数的页面（不看返回什么状态码），和返回 412 的；按 requestId，最多 24 个（页面里嵌的 iframe 也带瑞数时，一次打开就有好几个）。直接返回 200 的只放在这里：
 * 也放进 challengePages 的话，下一次打开就会被当成「挑战页之后重新打开的」
 */
export const riverPages = new Map<string, ChallengePage>();
/**
 * 不是 412 的瑞数页面自己加载的脚本、看到的请求名、接口的请求体和响应体（2026-12-17），按 loaderId，「导出这一轮」时交给 buildRound。一次加载的脚本最多 20 MB；
 * 留最近 24 次、合起来 6000 万个字符，后面还留着第 2 段的先不扔（刷新之后导出的还是那一轮）
 */
export const riverOwn = new Map<string, { scripts: Stage2Script[]; requests: ObservedRequest[]; samples: RoundSample[] }>();
/** 这次加载的那一份。脚本、请求比 HTML 先交来，文档自己就是第一个请求：HTML 到的时候一定已经有了 */
function riverOwnOf(loaderId: string): { scripts: Stage2Script[]; requests: ObservedRequest[]; samples: RoundSample[] } {
  let own = riverOwn.get(loaderId);
  if (!own) riverOwn.set(loaderId, (own = { scripts: [], requests: [], samples: [] }));
  const size = (): number => [...riverOwn.values()].reduce((n, o) => n + o.scripts.reduce((m, x) => m + (x.source?.length ?? 0), 0) + o.samples.reduce((m, x) => m + x.response.length, 0), 0);
  while (riverOwn.size > 1 && (riverOwn.size > 24 || size() > 60_000_000)) {
    const old = [...riverOwn.keys()].filter((k) => k !== loaderId);
    riverOwn.delete(old.find((k) => !roundStage2.has(k)) ?? old[0]);
  }
  return own;
}
export function onRoundPage(ev: Extract<import('../../debugger/types.js').DebuggerPanelMessage['event'], { kind: `round-page-${string}` }>): void {
  const own = riverOwnOf(ev.loaderId);
  if (ev.kind === 'round-page-script') putScript(own.scripts, ev);
  else if (ev.kind === 'round-page-sample') own.samples.push(ev.sample);
  else if (own.requests.length < 300) own.requests.push(ev.request);
}
/** 一段的脚本：同一个编号的换成新交来的（先说请求发出了，再给源码或没取的原因） */
function putScript(list: Stage2Script[], ev: { order: number; url: string; source?: string; dropped?: string; pending?: boolean }): void {
  const x = { order: ev.order, url: ev.url, ...(ev.source !== undefined ? { source: ev.source } : {}), ...(ev.dropped ? { dropped: ev.dropped } : {}), ...(ev.pending ? { pending: true } : {}) };
  const i = list.findIndex((y) => y.order === ev.order);
  if (i >= 0) list[i] = x; else list.push(x);
}
/** 2026-12-07 指令 B：挑战页加载的外链脚本，按 loaderId + '|' + 地址（导出这一轮时按 loaderId 配对），最多 32 个 */
export const roundBundles = new Map<string, RoundBundle>();
/**
 * 2026-12-09 用户（瑞数导出改成两段）：412 之后同一次页面打开里接着那次加载（第 2 段：200 的 HTML、返回头、Cookie、它的脚本、请求名），
 * cdp-client 的 round-stage2-* 交来，按 412 文档的 loaderId 存，「导出这一轮」时交给 buildRound。脚本合起来可到 20 MB，只留最近 4 条
 */
export const roundStage2 = new Map<string, RoundStage2>();
/** 第 2 段的事件：按 412 的 loaderId 找到那一条（loaderId 也要对上：同一个 412 后面只有一次接着的加载） */
export function onRoundStage2(ev: Extract<import('../../debugger/types.js').DebuggerPanelMessage['event'], { kind: `round-stage2-${string}` }>): void {
  if (ev.kind === 'round-stage2-start') {
    roundStage2.delete(ev.from);
    roundStage2.set(ev.from, { from: ev.from, loaderId: ev.loaderId, url: ev.url, linked: ev.linked, ...(ev.why ? { why: ev.why } : {}), initiatorType: ev.initiatorType, requestedAt: ev.requestedAt, scripts: [], requests: [], samples: [] });
    while (roundStage2.size > 4) roundStage2.delete(roundStage2.keys().next().value as string);
    return;
  }
  const s = roundStage2.get(ev.from);
  if (!s || s.loaderId !== ev.loaderId) return;
  if (ev.kind === 'round-stage2-doc') {
    s.doc = { status: ev.status, mimeType: ev.mimeType, ...(ev.url ? { url: ev.url } : {}), ...(ev.html !== undefined ? { html: ev.html } : {}), ...(ev.truncated ? { truncated: true } : {}), ...(ev.meta ? { meta: ev.meta } : {}), ...(ev.why ? { why: ev.why } : {}) };
  } else if (ev.kind === 'round-stage2-script') {
    putScript(s.scripts, ev);
  } else if (ev.kind === 'round-stage2-request') {
    if (s.requests.length < 300) s.requests.push(ev.request);
  } else if (ev.kind === 'round-stage2-sample') {
    s.samples!.push(ev.sample);
  }
}
// 2026-12-06 用户：「可以复制提取到的 JS」。412/202 文档加载它的脚本（挑战 JS、保护脚本）的源码，返回时就由 cdp-client 一起存下
// （network-challenge-script，按文档的 loaderId 配对，不按地址——chng 刷新后回到同一个地址）。页面重新打开后浏览器会丢掉这些脚本，
// 这里留着用于「复制源码」。按地址留，最多 8 个
export const challengeScripts = new Map<string, { url: string; documentURL: string; status: number; source: string; truncated?: boolean; at: number }>();
/** r 属于抓到的哪一轮瑞数（见 river-rounds.ts） */
export const riverRound = (r: NetworkRequestInfo): RiverRound<ChallengePage> | null => (riverPages.size ? riverRoundOf(r, [...riverPages.values()], roundStage2, riverAsStage2) : null);
/** 挑战页之后的壳页又打开的那一页（www.189.cn 的 /web/），当挑战页的第 2 段用：它的 HTML、脚本（r="m" 的那个在最前面）、看到的请求名 */
function riverAsStage2(p: ChallengePage): RoundStage2 | null {
  const id = p.round?.loaderId, own = id ? riverOwn.get(id) : undefined;
  if (!id || !own || !p.prev) return null;
  const rm = p.facts.scripts.find((s) => s.rm)?.url;
  const js = rm ? [...roundBundles.values()].filter((b) => b.loaderId === id && noHash(b.url) === noHash(rm)).pop() : undefined;
  const why = (x: Stage2Script): Stage2Script => (x.dropped === PAGE_CAP_COUNT ? { ...x, dropped: STAGE2_CAP_COUNT } : x.dropped === PAGE_CAP_BYTES ? { ...x, dropped: STAGE2_CAP_BYTES } : x);
  return {
    from: p.prev.loaderId, loaderId: id, url: p.url, linked: true, initiatorType: p.prev.initiatorType, requestedAt: p.prev.requestedAt,
    doc: { status: p.status, mimeType: 'text/html', html: p.html, url: p.url, ...(p.truncated ? { truncated: true } : {}), meta: p.round },
    scripts: [...(rm ? [{ order: 0, url: rm, ...(js ? { source: js.source, ...(js.truncated ? { truncated: true } : {}) } : {}) }] : []), ...own.scripts.map(why)], requests: own.requests, samples: own.samples,
  };
}
/** 这个文档就是瑞数的页面，或者是它接着自己重新打开的那一次（重定向之前的那几跳不算） */
export function riverDoc(r: NetworkRequestInfo): boolean {
  if (r.type !== 'Document' || !riverPages.size) return false;
  const p = riverPages.get(r.requestId);
  if (p) return !!p.river && pageKeyOf(p.url) === pageKeyOf(r.url);
  const x = r.loaderId ? [...roundStage2.values()].find((s) => s.linked && s.loaderId === r.loaderId) : undefined;
  return !!x && pageKeyOf(x.doc?.url ?? x.url) === pageKeyOf(r.url) && [...riverPages.values()].some((y) => y.river && y.round?.loaderId === x.from);
}
/** 这个脚本的源码，用于「复制源码」：先用返回时存下的那一份（挑战页的脚本退休后调试器里就没有了），没有再取调试器里还在的 */
export function scriptSourceOf(url: string): { text: string; truncated: boolean } | null {
  const cap = challengeScripts.get(url);
  if (cap) return { text: cap.source, truncated: !!cap.truncated };
  const d = [...discoveredScripts.values()].find((x) => x.url === url && typeof x.source === 'string');
  return d ? { text: String(d.source), truncated: false } : null;
}
/** 「复制地址」，拿得到源码时再加「复制源码」 */
export function copyScript(url: string): HTMLElement[] {
  const src = scriptSourceOf(url);
  return [copyLine('复制地址', () => url), ...(src ? [copyLine('复制源码（' + src.text.length.toLocaleString() + ' 个字符' + (src.truncated ? '，只存了前面这些' : '') + '）', () => src.text)] : [])];
}
/**
 * 2026-12-06 用户（spa14.scrape.center）：「接口地址：https://spa14.scrape.center/api/movie/?limit=10&offset=0&sign=598859561 插件没有分析出来」。
 * 页面请求的是 /api/movie?…，服务器 301 到 /api/movie/?…，浏览器跟着又发一次（同一个 requestId）。跟着发的这一次没有调用栈（发起方是 other），
 * 在列表里排在最上面，用户点的就是它：原来点它的字段写「写入位置：找不到」，记录加密调用也追不到写它的函数。
 * 现在接到重定向之前的那一次上：没有调用栈的用那一次的调用栈；比较字段的值怎么变时，一串重定向只算一个请求
 */
export const redirectOf = new WeakMap<NetworkRequestInfo, NetworkRequestInfo>();
/** 一串重定向里最早的那一次 */
export function redirectRoot(r: NetworkRequestInfo): NetworkRequestInfo {
  let o = r;
  for (let k = 0; k < 16; k++) { const p = redirectOf.get(o); if (!p) break; o = p; }
  return o;
}
/** 瑞数的页面在列表里的标签 */
export function riverTag(): HTMLElement {
  const k = document.createElement('span');
  k.className = 'req-kind river';
  k.textContent = '瑞数';
  k.title = '这一页有瑞数的防护（点开看「瑞数」一节、导出这一轮）';
  return k;
}
/** 给 $_ts / $_ss 的 nsd、cd 赋值的脚本（挑战页、业务页里的内联脚本）和读它的外部脚本（保护脚本）。按脚本个数记住，不每次都扫一遍源码 */
let riverScriptsKept: { key: string; ts: { url: string; name?: '$_ss' } | null; guard: { url: string; size: number }[] } | null = null;
export function riverScripts(): { ts: { url: string; name?: '$_ss' } | null; guard: { url: string; size: number }[] } {
  const all = [...discoveredScripts.values()];
  const key = all.length + ':' + (all[all.length - 1]?.scriptId ?? '');
  if (riverScriptsKept?.key === key) return riverScriptsKept;
  let ts: { url: string; name?: '$_ss' } | null = null;
  const guard: { url: string; size: number }[] = [];
  for (const d of all) {
    if (typeof d.source !== 'string' || d.source.length > 4_000_000) continue;
    const m = /\$(_ts|_ss)\s*\.\s*(?:nsd|cd)\s*=/.exec(d.source);
    if (!ts && m) ts = { url: d.url, ...(m[1] === '_ss' ? { name: '$_ss' as const } : {}) };
    else if (d.url && !guard.some((g) => g.url === d.url) && /\$(?:_ts|_ss)\b/.test(d.source) && !/\$(?:_ts|_ss)\s*\.\s*(?:nsd|cd)\s*=/.test(d.source)) guard.push({ url: d.url, size: d.source.length });
  }
  riverScriptsKept = { key, ts, guard };
  return riverScriptsKept;
}
/** 第 n 步的标题和「干什么」「怎么做」两行（几步、怎么写见 river-rounds.ts 的 riverSteps） */
export function riverStep(n: number, s: RiverStep): HTMLElement[] {
  const h = document.createElement('div');
  h.className = 'req-prov-line river-step';
  h.textContent = '第 ' + n + ' 步：' + s.title;
  const line = (label: string, text: string): HTMLElement => {
    const d = document.createElement('div');
    d.className = 'req-prov-line info river-sub';
    const b = document.createElement('span');
    b.className = 'req-prov-label';
    b.textContent = label + '：';
    d.append(b, text);
    return d;
  };
  return [h, line('干什么', s.what), line('怎么做', s.how)];
}
/** 向浏览器要点开的那一次的请求体、响应体，最多等这么久（毫秒） */
export const OPENED_WAIT_MS = 1500;
