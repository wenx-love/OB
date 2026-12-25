/**
 * 2026-12-17 用户：「瑞数这里只有华能电子商务才有导出这一轮吗？我要如果有瑞数的都要有导出这一轮」。
 * 「导出这一轮」要的东西（HTML、返回头、Cookie、脚本、请求名），页面打开的时候就要抓下来：页面接着重新打开，浏览器就不留了。
 * 原来写在 cdp-client.ts 里，只抓返回 412 的文档和它后面那次加载，一个标签页一条；现在按框架、按每一次文档加载记（Load）。
 *
 * 一轮从第一页开始。第一页是：
 *   - 返回 412 的文档（返回头一到就算）；
 *   - HTML 里有瑞数标志的文档（html-tags.ts 的 riverPage），不管返回什么状态码：实测 etax.chinatax.gov.cn 先返回 404，
 *     ecp.sgcc.com.cn、zxgk.court.gov.cn、www.ouyeel.com 第一次就返回 200，老版本先返回 202。要等 HTML 收完、看过才知道，
 *     这之前它的脚本、请求、接着来的那次加载都先排着（held、queue），定了是才交给面板，不是就扔掉——不相干的网站什么都不留、不交。
 * 第 2 段是第一页之后同一个框架里的下一次加载，要算同一次页面打开（whyNotSame）。接着那次加载返回 200 的是第 2 段，不再算新的第一页；
 * 返回的不是 200 的（又是 412、404），前一轮的第 2 段就是它（没过），它自己再开一轮。
 * 第 2 段自己又打开了一个带瑞数标志的页面（www.189.cn：412 → 200 的壳页 → /web/）：那一页自己是第一页，HTML 上附 prev 写是哪次加载打开它的，面板接回挑战页。
 *
 * 交给面板的事件（types.ts）：
 *   - network-document-html：第一页的 HTML，round 是配对用的 loaderId、返回头、Set-Cookie 的值、请求带的 Cookie、UA。
 *     挑战页常用的状态码（CHALLENGE_STATUSES）不是瑞数的也交 HTML（面板的「挑战页」一节用），不带 round；
 *   - network-challenge-script：挑战页加载的脚本、第一页 r="m" 的脚本的源码；
 *   - round-page-script / round-page-request：不是 412 的第一页自己加载的别的脚本（最多 20 个、合起来 20 MB）、看到的请求名（最多 300 个不同的）。
 *     第一次就返回 200 的只有这一段，业务脚本、接口请求都在这一页里；
 *   - round-stage2-*：第 2 段（2026-12-09 用户：「两段必须同一次页面打开（同一 loaderId 链），跨次禁止拼」「200 阶段必须在这次加载里抓」）；
 *   - round-page-sample / round-stage2-sample：这两段里返回 JSON 的接口请求，请求体和响应体的原文（2026-12-17 用户，挑法见 round-samples.ts）。
 *     收完就取（页面换了浏览器就不留了）；同一个路径只取最先发出的那个，不相干的网站一个都不取。
 * Set-Cookie、请求 Cookie 的原值只在认出来的一轮上交给面板，面板只在用户点「导出这一轮」时写进 round.secret.json；别的文档看完就删。
 *
 * 跨站 iframe 有自己的调试会话，它的网络事件不在这里：瑞数放在跨站 iframe 里的抓不到
 */
import type { ChallengeRoundMeta } from '../../core/ruishu-round.js';
import { riverPage, noHash } from '../../core/html-tags.js';
import { observedRequest } from '../../core/observed-request.js';
import { sampleOf, isJsonType, type Exchange } from '../../core/round-samples.js';
import { parseSetCookie } from '../../core/set-cookie.js';
import { STAGE2_MAX_SCRIPTS, STAGE2_MAX_BYTES, STAGE2_WINDOW_MS, STAGE2_CAP_COUNT, STAGE2_CAP_BYTES, PAGE_CAP_COUNT, PAGE_CAP_BYTES } from '../../core/round-target.js';

export interface RoundCaptureDeps {
  send(tabId: number, method: string, params: Record<string, unknown>, timeoutMs: number): Promise<any>;
  emit(tabId: number, event: any): void;
  attached(tabId: number): boolean;
  /** 请求正文（postDataEntries 的字节，或 postData） */
  postBody(request: any): string | null;
  /** Network.getResponseBody 的结果转成文字 */
  bodyText(result: any): string;
}

/**
 * 2026-12-06 同花顺：直接打开接口地址，服务器先返回 401 的页面，它加载保护脚本、写 Cookie，再打开同一个地址（这次 200）。
 * 挑战页常用的状态码都先存下 HTML 和它加载的脚本：401、403、412、429、503，和 202。
 * 是不是挑战页由面板认：同一页面（来源 + 路径）接着又打开了一次（见 panel.ts 的 challengeBefore）
 */
const CHALLENGE_STATUSES = new Set([202, 401, 403, 412, 429, 503]);
/** 浏览器跟着重定向时，前一跳的返回也报 responseReceivedExtraInfo（同一个 requestId），不是这个文档的返回头 */
const REDIRECTS = new Set([301, 302, 303, 307, 308]);
const CHALLENGE_SCRIPT_MAX = 3_000_000;
const CHALLENGE_HTML_MAX = 512_000;
const ROUND_HTML_MAX = 8_000_000;
const MAX_REQUESTS = 300;
/** 一次加载最多给这么多个路径做样例、合起来这么多个字符（导出时只挑 10 条；多留的给用户点开的那个接口）；一个路径返回的不是 JSON，最多看这么多次 */
const MAX_SAMPLE_PATHS = 60;
const MAX_SAMPLE_CHARS = 16_000_000;
const MAX_SAMPLE_TRIES = 5;
/** 2026-12-24（一个接口留两条样例）：同一个路径后面再发的（翻页、搜索）也交，最多这么多次；只用总量的一半，剩下的留给还没有样例的路径 */
const MAX_SAMPLE_MORE = 6;
const MAX_MORE_CHARS = MAX_SAMPLE_CHARS / 2;
/** 类型不是 JSON、也不是文字的（视频分片这种），超过这么大就不取来看了 */
const MAX_SAMPLE_BLOB = 1_000_000;
/** 取返回内容最多等这么久：保护脚本在算的时候，页面的主线程顾不上回答 */
const BODY_WAIT_MS = 15_000;
const HTML_MIME = /^(text\/html|application\/xhtml\+xml)$/i;

interface Doc { url: string; status: number; mimeType: string; protocol: string; statusText: string; headers: Record<string, unknown>; at: number; html: boolean;
  /** 浏览器说这个返回没有原始返回头（从缓存里拿的） */
  noExtra: boolean }
/** 一个框架里的一次文档加载 */
interface Load {
  tabId: number;
  requestId: string;
  loaderId: string;
  frameId: string;
  /** 请求的地址（重定向之后是后一个） */
  url: string;
  initiatorType: string;
  gesture: boolean;
  requestedAt: number;
  /** 返回头到了才有 */
  doc: Doc | null;
  /** 状态码是挑战页常用的 */
  challenge: boolean;
  /** 正文收完了 */
  ended: boolean;
  /** 同一个框架里它前面那一页 */
  before: Load | null;
  /** 是不是一轮的第一页；null：还没定 */
  first: boolean | null;
  /** 它是第 2 段时：接在哪个第一页后面 */
  from: Load | null;
  /** 前面那一页还没定，这次加载的事件先排着（定了就是 null） */
  queue: (() => void)[] | null;
  /** 它自己还没定，它的脚本、请求先排着 */
  held: (() => void)[];
  /** 等它定下来的（接着来的那次加载） */
  waiting: Load[];
  /** 第一页 r="m" 外链的地址 */
  rm: Set<string>;
  /** 列了几个脚本、取到的源码合起来几个字节、记过哪些请求（方法、类型、主机、路径、名字一样的算一个） */
  order: number;
  bytes: number;
  seen: Set<string>;
  /** 接口请求（XHR、Fetch）：发过几个；每个路径做了样例的是第几个（还没做成的是 Infinity）、看过几次；做成了几个路径的样例、合起来几个字符 */
  calls: number;
  sampled: Map<string, { order: number; tries: number; more: number }>;
  samples: number;
  sampleChars: number;
}
/** 一个还没收完的外链脚本。first：HTML 里写的那个地址（重定向之后 url 换成后一个）；say：列进去了才有 */
interface Sub { load: Load; first: string; url: string; documentURL: string; status: number; challenge: boolean; rm: boolean; say: ((x: Record<string, unknown>) => void) | null }

/** 一个还没收完的接口请求。path：网站加路径；what：请求的样子；body 是 undefined 的：有请求体，浏览器没随事件给（超过 64 KB、带着文件），收完了另外取 */
interface Call { load: Load; path: string; what: Omit<Exchange, 'response' | 'sentLength'> }

const utf8Len = (s: string): number => new TextEncoder().encode(s).length;
/** 每个字符是一个字节的字符串（atob 解出来的） */
const bytesOf = (bin: string): Uint8Array => Uint8Array.from(bin, (c) => c.charCodeAt(0));
const headerOf = (h: any, name: string): string => String(Object.entries(h && typeof h === 'object' ? h : {}).find(([k]) => k.toLowerCase() === name)?.[1] ?? '');
/** 请求体的字节（postDataEntries，或者 postData）。没有请求体：null；有、但没给：undefined */
function bodyBytes(req: any): Uint8Array | null | undefined {
  const list = Array.isArray(req.postDataEntries) ? req.postDataEntries : [];
  if (list.length && list.every((e: any) => typeof e?.bytes === 'string')) {
    try { return bytesOf(list.map((e: any) => atob(e.bytes)).join('')); } catch { /* 不是 Base64：用 postData */ }
  }
  return typeof req.postData === 'string' ? new TextEncoder().encode(req.postData) : req.hasPostData ? undefined : null;
}
const hostOf = (u: string): string => { try { return new URL(u).host.toLowerCase(); } catch { return ''; } };
/** 返回头一行一个：同名的多个头（Set-Cookie）CDP 用换行连在一起，拆开 */
function headerPairs(h: Record<string, unknown>): [string, string][] {
  const out: [string, string][] = [];
  for (const [k, v] of Object.entries(h ?? {})) for (const line of String(v).split('\n')) out.push([k, line]);
  return out;
}

/**
 * n 这次加载为什么不算 p（第一页）的同一次页面打开；算的返回 null。三条都要对：文档请求的发起方不是 other（是页面脚本、HTML 这些发起的；
 * 手动刷新、地址栏打开、DevTools 刷新是 other），没有用户手势，p 返回后一分钟内发出。
 * 不是 412 的第一页还要同一个主机：200 的业务页接着跳去别的网站，不是它重新打开自己
 */
function whyNotSame(p: Load, n: Load): string | null {
  const after = n.requestedAt - p.doc!.at;
  if (n.initiatorType === 'other' || !n.initiatorType) return '412 之后的那次加载是浏览器发起的（手动刷新、地址栏打开这种，发起方是 ' + (n.initiatorType || '空的') + '），不是这一页自己重新打开的，不算同一次页面打开';
  if (n.gesture) return '412 之后的那次加载带着用户手势（点了链接、按钮这种），不是这一页自己重新打开的，不算同一次页面打开';
  if (after > STAGE2_WINDOW_MS) return '412 之后的那次加载在 412 返回 ' + Math.round(after / 1000) + ' 秒之后才发出，不算同一次页面打开';
  if (p.doc!.status !== 412 && hostOf(n.url) !== hostOf(p.doc!.url)) return '接着那次加载打开的是另一个网站';
  return null;
}

export function createRoundCapture(deps: RoundCaptureDeps) {
  const key = (tabId: number, id: string): string => tabId + '|' + id;
  /** 正文还没收完的文档：标签页|requestId */
  const docs = new Map<string, Load>();
  /** 还在页面上的加载：标签页|loaderId（它的脚本、请求带同一个 loaderId） */
  const loads = new Map<string, Load>();
  /** 每个框架现在的加载：标签页|frameId */
  const frames = new Map<string, Load>();
  const subs = new Map<string, Sub>();
  const calls = new Map<string, Call>();
  /** 带表单字段的请求实际发出的 Content-Length（用户选的文件有多长，浏览器只在这里说） */
  const lengths = new Map<string, number>();
  /** 2026-12-24：接口请求实际发出的请求头（没有 Cookie），做成样例就删 */
  const heads = new Map<string, { name: string; value: string }[]>();
  /**
   * 2026-12-07 指令 B：按 标签页|requestId 暂存，收完正文、看过就删（Cookie 的原值不留在后台）。
   * extras：原始返回头（responseReceivedExtraInfo：HTTP/1.1 才有 headersText；Set-Cookie 只在这里看得全），blocked：浏览器拒收的 Set-Cookie；
   * reqCookies：请求文档时实际带上的 Cookie（含 HttpOnly 的值），host：请求头里的 Host / :authority；uas：请求时的 User-Agent
   */
  const extras = new Map<string, { headersText: string | null; headers: Record<string, unknown>; blocked: { line: string; reasons: string[] }[] }>();
  const reqCookies = new Map<string, { host: string | null; list: { name: string; value: string; httpOnly: boolean }[] }>();
  const uas = new Map<string, string>();
  /**
   * 2026-12-07 用户（cf 复核 c501f2a 新发现 3）：已经看完、或者加载失败的文档。晚到的原始返回头、请求 Cookie 不再存
   * （原来 2 秒之后才到的会在删过之后又被存进去，一直留在后台内存里）；最多记 200 个
   */
  const done = new Set<string>();
  const trim = (m: Map<string, unknown> | Set<string>, max: number): void => { while (m.size > max) m.delete(m.keys().next().value as string); };

  const say = (tabId: number, event: Record<string, unknown>): void => { if (deps.attached(tabId)) deps.emit(tabId, event); };
  const text = async (tabId: number, requestId: string): Promise<string> => deps.bodyText(await deps.send(tabId, 'Network.getResponseBody', { requestId }, BODY_WAIT_MS));
  /** 一个文档的暂存删掉，晚到的也不再存 */
  function drop(k: string): void {
    extras.delete(k); reqCookies.delete(k); uas.delete(k);
    done.add(k); trim(done, 200);
  }

  // ── 先后：前面那一页、这一页自己定下来之前先排着 ──

  /** 等前面那一页定下来再做 */
  function later(l: Load, f: () => void): void { if (l.queue) l.queue.push(f); else f(); }
  /** 这次加载的一个脚本、请求：第 2 段的交；还没定的排着；第一页自己的交（412 的不用：挑战页没有业务脚本，也不发接口请求）；别的扔掉 */
  function route(l: Load, f: () => void): void {
    if (l.queue) l.queue.push(() => route(l, f));
    else if (l.from) f();
    else if (l.first === null) { if (l.held.length < 3000) l.held.push(f); }
    else if (l.first && l.doc?.status !== 412) f();
  }
  /** l 是不是一轮的第一页定下来了 */
  function settle(l: Load, first: boolean, rm: string[] = []): void {
    if (l.first !== null) return;
    l.first = first;
    l.rm = new Set(rm.map(noHash));
    const held = l.held, waiting = l.waiting;
    l.held = []; l.waiting = [];
    for (const f of held) route(l, f);
    for (const n of waiting) {
      const q = n.queue ?? [];
      n.queue = null;
      link(n);
      for (const f of q) f();
    }
  }
  /** 前面那一页是一轮的第一页：这次加载算不算它的第 2 段。不算的，412 的告诉面板为什么（只导出第 1 段时要写），别的不用说（第一次就返回 200 的本来只有一段） */
  function link(n: Load): void {
    const p = n.before;
    if (!p?.first || !p.doc) return;
    const why = whyNotSame(p, n);
    if (!why) n.from = p;
    if (!why || p.doc.status === 412) say(n.tabId, { kind: 'round-stage2-start', from: p.loaderId, loaderId: n.loaderId, url: n.url, linked: !why, ...(why ? { why } : {}), initiatorType: n.initiatorType, requestedAt: n.requestedAt });
  }

  // ── 文档 ──

  /** 一次新的文档加载。同一个框架里前一次加载到此为止：之后它的请求不再记（已经发出的脚本照样收） */
  function open(tabId: number, p: any, url: string): Load {
    const requestId = String(p.requestId), loaderId = String(p.loaderId ?? ''), frameId = String(p.frameId ?? ''), fk = key(tabId, frameId);
    const cur = frameId ? frames.get(fk) ?? null : null;
    // 前一次还没返回就被顶掉了：页面还是它前面那一页
    const before = cur && !cur.doc ? cur.before : cur;
    for (const x of [cur, before]) if (x) loads.delete(key(tabId, x.loaderId));
    // 再前面的不用记了；前一次还没定、也在等再前面的，留着（见 response）
    if (before && before.first !== null) before.before = null;
    const l: Load = {
      tabId, requestId, loaderId, frameId, url, initiatorType: String(p.initiator?.type || ''), gesture: !!p.hasUserGesture, requestedAt: Date.now(),
      doc: null, challenge: false, ended: false, before, first: null, from: null, queue: null, held: [], waiting: [], rm: new Set(), order: 0, bytes: 0, seen: new Set(),
      calls: 0, sampled: new Map(), samples: 0, sampleChars: 0,
    };
    frames.delete(fk);
    if (frameId) frames.set(fk, l);
    if (frames.size > 300) for (const [k, x] of frames) if (x !== l && x.first === false) { frames.delete(k); break; }
    if (loaderId) loads.set(key(tabId, loaderId), l);
    trim(loads, 400);
    docs.set(key(tabId, requestId), l);
    trim(docs, 200);
    if (before && before.first === null) { l.queue = []; before.waiting.push(l); } else link(l);
    return l;
  }

  /** 返回头到了。前面那一页是第一页、这次算第 2 段的：返回 200 就是第 2 段；不是 200 的当场告诉面板，它自己再看是不是新一轮的第一页 */
  function responded(l: Load): void {
    const d = l.doc!;
    if (l.from) {
      if (d.status !== 200 || !d.html) say(l.tabId, { kind: 'round-stage2-doc', from: l.from.loaderId, loaderId: l.loaderId, status: d.status, mimeType: d.mimeType, url: d.url });
      if (d.status === 200) { settle(l, false); return; }
      l.from = null; l.order = 0; l.bytes = 0; l.seen.clear();
    }
    if (d.status === 412) settle(l, true);
    else if (!d.html || !/^https?:/i.test(d.url)) settle(l, false);
  }

  /** 正文收完了：要看的、要交的取下来（页面接着重新打开，浏览器就不留了，所以不等别的，先取） */
  function docFinished(l: Load): void {
    const k = key(l.tabId, l.requestId);
    docs.delete(k);
    l.ended = true;
    const d = l.doc;
    const need = !!d && (l.challenge || (d.html && (!!l.queue || !!l.from || l.first !== false)));
    if (!need) { drop(k); if (!d) settle(l, false); return; }
    void text(l.tabId, l.requestId).catch(() => null).then((t) => later(l, () => judged(l, t)));
  }
  /** 看过正文：第 2 段的交给它的第一页；是瑞数的页面，定下来是第一页，交 HTML 和配对信息；挑战页常用状态码的照样交 HTML */
  function judged(l: Load, t: string | null): void {
    const d = l.doc!, k = key(l.tabId, l.requestId);
    if (l.from) { void stage2Html(l, l.from, t).catch(() => undefined); return; }
    const rm = t ? riverPage(t, d.url) : null;
    // 它前面那一页是第 2 段、自己打开了这一页
    const b = l.before, prev = rm && d.status === 200 && b?.from && b.doc && !whyNotSame(b, l) ? { loaderId: b.loaderId, requestedAt: l.requestedAt, initiatorType: l.initiatorType } : null;
    settle(l, !!rm, rm ?? []);
    if (!rm && !l.challenge) { drop(k); return; }
    void (async () => {
      // 2026-12-07 指令 B：配对信息（返回头、Cookie 的值）只在能导出的上面给（cf 审查低 15：别的挑战页不把 Set-Cookie 原值送进面板）
      const round = d.status === 412 || rm ? await metaOf(l) : undefined;
      drop(k);
      // 正文没取到：412 照样交给面板（「导出这一轮」写明为什么不导出），别的状态码算了
      if (!t && !round) return;
      const html = t ?? '', max = rm ? ROUND_HTML_MAX : CHALLENGE_HTML_MAX;
      say(l.tabId, { kind: 'network-document-html', requestId: l.requestId, url: d.url, status: d.status, html: html.slice(0, max), ...(html.length > max ? { truncated: true } : {}), ...(rm ? { river: true } : {}), ...(round ? { round } : {}), ...(prev ? { prev } : {}) });
    })().catch(() => undefined);
  }
  /** 第 2 段的 200 HTML：正文和返回头、Cookie 交给面板。url：返回到的地址（经过重定向时是最后那一个，200.html 就是它的正文） */
  async function stage2Html(l: Load, from: Load, t: string | null): Promise<void> {
    const d = l.doc!, at = { kind: 'round-stage2-doc', from: from.loaderId, loaderId: l.loaderId, status: d.status, mimeType: d.mimeType, url: d.url };
    const meta = await metaOf(l);
    drop(key(l.tabId, l.requestId));
    if (t === null) { say(l.tabId, { ...at, why: '200 的正文没取到（页面又换了文档，浏览器不留了）' }); return; }
    say(l.tabId, { ...at, html: t.slice(0, ROUND_HTML_MAX), ...(t.length > ROUND_HTML_MAX ? { truncated: true } : {}), meta });
  }
  /**
   * 2026-12-07 用户（导出这一轮，cf 审查中 1）：这次加载的元数据。原始返回头偶尔比正文晚到：最多等 2 秒（请求带的 Cookie 总在它前面到）；
   * 还没到就记下 extraInfo: false（面板不导出：responseReceived 的头里没有 Set-Cookie，种子就空了）
   */
  async function metaOf(l: Load): Promise<ChallengeRoundMeta> {
    const k = key(l.tabId, l.requestId), d = l.doc!;
    for (let t = 0; !extras.has(k) && !d.noExtra && t < 20; t++) await new Promise((ok) => setTimeout(ok, 100));
    const extra = extras.get(k);
    const headers = headerPairs(extra?.headers ?? d.headers);
    // 浏览器拒收的 Set-Cookie 不算种子（浏览器里没有它，复放也不该带）
    const blocked = extra?.blocked ?? [];
    const refused = new Set(blocked.map((b) => b.line.trim()));
    // 留着的是前一跳的 Cookie 时当没收到：主机对不上的（cf 复核），最后一跳从浏览器缓存里拿的（noExtra，没有发请求）。
    // 不按到过几次算：前一跳是缓存里的重定向、http 自动换 https 时，它本来就不报
    const rc = reqCookies.get(k), host = hostOf(d.url);
    return {
      loaderId: l.loaderId || null, protocol: d.protocol, statusText: d.statusText, headersText: extra?.headersText ?? null, headers,
      setCookies: extra ? headers.filter(([h, v]) => h.toLowerCase() === 'set-cookie' && !refused.has(v.trim())).map(([, v]) => parseSetCookie(v)).filter((c): c is NonNullable<typeof c> => !!c) : [],
      ...(blocked.length ? { blockedSetCookies: blocked.map((b) => ({ name: parseSetCookie(b.line)?.name ?? '', reasons: b.reasons })) } : {}),
      extraInfo: !!extra,
      requestCookies: rc && !d.noExtra && (!rc.host || !host || rc.host === host) ? rc.list : null,
      userAgent: uas.get(k) ?? null,
      capturedAt: d.at,
    };
  }

  // ── 脚本、请求 ──

  /** 这次加载的一个请求（文档自己的也算）：名字记一份；外链脚本排上号 */
  function note(l: Load, p: any): void {
    route(l, () => {
      if (l.seen.size >= MAX_REQUESTS) return;
      const headers = p.request.headers && typeof p.request.headers === 'object' ? Object.entries(p.request.headers as Record<string, unknown>).map(([name, value]) => ({ name, value: String(value) })) : [];
      const o = observedRequest({ method: String(p.request.method || ''), type: String(p.type || ''), url: String(p.request.url || ''), headers, body: deps.postBody(p.request) });
      const s = JSON.stringify(o);
      if (!o || l.seen.has(s)) return;
      l.seen.add(s);
      say(l.tabId, { ...(l.from ? { kind: 'round-stage2-request', from: l.from.loaderId } : { kind: 'round-page-request' }), loaderId: l.loaderId, request: o });
    });
    const url = String(p.request.url || ''), k = key(l.tabId, String(p.requestId));
    // 重定向：同一个请求，样例的请求体、地址是一开始那个的
    if ((p.type === 'XHR' || p.type === 'Fetch') && (l.first !== false || l.from) && !calls.has(k)) {
      const o = observedRequest({ method: '', type: '', url, headers: [], body: null });
      if (o) calls.set(k, { load: l, path: o.host + o.path, what: { id: String(p.requestId), order: ++l.calls, method: String(p.request.method || ''), type: p.type, url, headers: Object.entries((p.request.headers ?? {}) as Record<string, unknown>).map(([name, value]) => ({ name, value: String(value) })), body: bodyBytes(p.request), status: 0, responseType: '' } });
      trim(calls, 500);
    }
    if (p.type !== 'Script' || !/^https?:/i.test(url)) return;
    const known = subs.get(k);
    // 脚本重定向：同一个请求，地址换成后一个，编号不变
    if (known) { known.url = url; return; }
    if (l.first === false && !l.from && !l.challenge) return;
    // 挑战页返回后一分钟内加载的外链脚本，源码都交（2026-12-06 用户要「复制源码」；同花顺那种不是瑞数的也要）
    const s: Sub = { load: l, first: url, url, documentURL: String(p.documentURL || ''), status: 0, challenge: l.challenge && Date.now() - l.doc!.at < 60_000, rm: false, say: null };
    subs.set(k, s);
    trim(subs, 500);
    route(l, () => listScript(l, s));
  }
  /** 排进这一段的脚本：按请求发出的先后编号，最多 20 个；第一页 r="m" 的那个不占号，一定取 */
  function listScript(l: Load, s: Sub): void {
    if (!l.from && l.rm.has(noHash(s.first))) { s.rm = true; return; }
    const at = l.from ? { kind: 'round-stage2-script', from: l.from.loaderId } : { kind: 'round-page-script' };
    const order = ++l.order;
    const tell = (x: Record<string, unknown>): void => say(l.tabId, { ...at, loaderId: l.loaderId, order, url: s.url, ...x });
    if (order > STAGE2_MAX_SCRIPTS) { tell({ dropped: l.from ? STAGE2_CAP_COUNT : PAGE_CAP_COUNT }); return; }
    s.say = tell;
    tell({ pending: true });
  }
  function scriptFinished(s: Sub, requestId: string): void {
    const l = s.load;
    let got: Promise<string> | null = null;
    const source = (): Promise<string> => (got ??= text(l.tabId, requestId));
    const asChallenge = (): void => {
      void source().then((js) => {
        if (js) say(l.tabId, { kind: 'network-challenge-script', requestId, url: s.first, documentURL: s.documentURL, status: s.status, source: js.slice(0, CHALLENGE_SCRIPT_MAX), ...(js.length > CHALLENGE_SCRIPT_MAX ? { truncated: true } : {}), loaderId: l.loaderId });
      }).catch(() => undefined);
    };
    if (s.challenge) asChallenge();
    // 这一页是不是瑞数的还没定（正文刚收完，或者返回的不是 200）：先取下来，它可能马上重新打开自己。正文还在收的 200 页面等定了再取，不相干的网站就不用取
    if (l.first === null && !l.from && (l.ended || (!!l.doc && l.doc.status !== 200))) source().catch(() => undefined);
    route(l, () => {
      if (s.rm) { if (!s.challenge) asChallenge(); return; }
      const tell = s.say;
      if (!tell) return;
      void source().then((js) => {
        const b = utf8Len(js);
        if (l.bytes + b > STAGE2_MAX_BYTES) { tell({ dropped: l.from ? STAGE2_CAP_BYTES : PAGE_CAP_BYTES }); return; }
        l.bytes += b;
        tell({ source: js });
      }).catch(() => tell({ dropped: '取不到源码（浏览器已经不留这个脚本了）' }));
    });
  }

  /** 一个接口请求收完了：返回 JSON 的做成样例交给面板。size：传了几个字节 */
  function callFinished(c: Call, requestId: string, size: number): void {
    const l = c.load, x = c.what, k = key(l.tabId, requestId), sentLength = lengths.get(k), sent = heads.get(k);
    lengths.delete(k); heads.delete(k);
    if (size > MAX_SAMPLE_BLOB && !isJsonType(x.responseType) && !/^text\//i.test(x.responseType)) return;
    // 还没定是不是瑞数的页面，等定了再取：它要是马上重新打开自己，样例用的是后面那次加载的，这一次的取不到也不要紧
    route(l, () => {
      const at = l.sampled.get(c.path) ?? { order: Infinity, tries: 0, more: 0 };
      // 这个路径已经有更早的一条：这是翻页、搜索那样后面再发的
      const later = (): boolean => at.order < x.order;
      const again = later();
      if (again) {
        if (at.more >= MAX_SAMPLE_MORE || l.sampleChars > MAX_MORE_CHARS) return;
        at.more++;
      } else if (at.tries >= MAX_SAMPLE_TRIES || l.samples >= MAX_SAMPLE_PATHS || l.sampleChars > MAX_SAMPLE_CHARS || (!at.tries && l.sampled.size >= MAX_REQUESTS)) return;
      else { at.tries++; l.sampled.set(c.path, at); }
      void Promise.all([text(l.tabId, requestId), x.body === undefined ? lateBody(l.tabId, requestId) : x.body]).then(([response, body]) => {
        const sample = sampleOf({ ...x, body, response, ...(sentLength !== undefined ? { sentLength } : {}), ...(sent ? { sent } : {}) });
        if (!sample) return;
        // 取的时候还没有、取回来时有了更早的一条：也是后面再发的
        if (later()) { if (!again && at.more++ >= MAX_SAMPLE_MORE) return; }
        else { if (at.order === Infinity) l.samples++; at.order = x.order; }
        l.sampleChars += sample.response.length + (sample.body?.length ?? 0);
        say(l.tabId, { ...(l.from ? { kind: 'round-stage2-sample', from: l.from.loaderId } : { kind: 'round-page-sample' }), loaderId: l.loaderId, sample });
      }).catch(() => undefined);
    });
  }
  /** 浏览器没随事件给的请求体；取不到的照样做样例，写明没存 */
  function lateBody(tabId: number, requestId: string): Promise<Exchange['body']> {
    return deps.send(tabId, 'Network.getRequestPostData', { requestId }, BODY_WAIT_MS)
      .then((r) => (r?.base64Encoded ? bytesOf(atob(String(r.postData))) : typeof r?.postData === 'string' ? new TextEncoder().encode(r.postData) : undefined)).catch(() => undefined);
  }

  return {
    /** Network.requestWillBeSent */
    request(tabId: number, p: any): void {
      if (!p?.requestId || !p.request) return;
      const k = key(tabId, String(p.requestId)), url = String(p.request.url || '');
      if (p.type !== 'Document') {
        // 先到的 ExtraInfo 还不知道是什么请求，先留下了：不是文档的删掉
        reqCookies.delete(k); extras.delete(k);
        if (p.type !== 'XHR' && p.type !== 'Fetch') heads.delete(k);
        const l = p.loaderId ? loads.get(key(tabId, String(p.loaderId))) : undefined;
        if (l) note(l, p);
        return;
      }
      const ua = p.request.headers?.['User-Agent'] ?? p.request.headers?.['user-agent'];
      if (ua) { uas.set(k, String(ua)); trim(uas, 60); }
      // 重定向（同一个请求换地址）不算新的一次加载
      let l = docs.get(k);
      if (l) l.url = url; else l = open(tabId, p, url);
      note(l, p);
    },
    /** Network.responseReceived */
    response(tabId: number, p: any, status: number): void {
      const k = key(tabId, String(p.requestId));
      const s = subs.get(k), c = calls.get(k);
      if (s) s.status = status;
      if (c) { c.what.status = status; c.what.responseType = headerOf(p.response.headers, 'content-type') || String(p.response.mimeType || ''); }
      if (p.type !== 'Document') return;
      // 没看到它的请求（刚连上调试器）：从这里记起
      const l = docs.get(k) ?? open(tabId, p, String(p.response.url || ''));
      const mimeType = String(p.response.mimeType || '');
      l.doc = { url: String(p.response.url || ''), status, mimeType, protocol: String(p.response.protocol || ''), statusText: String(p.response.statusText || ''), headers: p.response.headers ?? {}, at: Date.now(), html: HTML_MIME.test(mimeType.trim()), noExtra: p.hasExtraInfo === false };
      l.challenge = CHALLENGE_STATUSES.has(status);
      // 换了网页，前面几页里正文还没收完的：收不到了（不一定挨着：中间可能隔着一个不是网页的文档，它也在等）
      if (l.doc.html) for (let b = l.before; b; b = b.before) { const x = b; if (!x.ended) later(x, () => settle(x, false)); }
      later(l, () => responded(l));
    },
    /** Network.requestWillBeSentExtraInfo。2026-12-07 用户（中 2）：浏览器里已经有种子、这次返回不再用 Set-Cookie 重发时，从请求实际带上的 Cookie 补 */
    requestExtra(tabId: number, p: any, type: string | undefined): void {
      const k = key(tabId, String(p?.requestId ?? '')), h = p?.headers ?? {};
      if (p?.requestId && /^multipart\//i.test(headerOf(h, 'content-type')) && headerOf(h, 'content-length')) { lengths.set(k, Number(headerOf(h, 'content-length'))); trim(lengths, 60); }
      // 2026-12-24（样例带请求头）：接口请求实际发出的请求头；Cookie 那一行不留
      if (p?.requestId && (!type || type === 'XHR' || type === 'Fetch')) { heads.set(k, Object.entries(h as Record<string, unknown>).filter(([n]) => n.toLowerCase() !== 'cookie').map(([name, value]) => ({ name, value: String(value) }))); trim(heads, 200); }
      if (!p?.requestId || (type && type !== 'Document') || done.has(k)) return;
      reqCookies.delete(k);
      reqCookies.set(k, {
        host: String(h.Host ?? h.host ?? h[':authority'] ?? '').trim().toLowerCase() || null,
        list: (Array.isArray(p.associatedCookies) ? p.associatedCookies : []).filter((c: any) => c && c.cookie && !(Array.isArray(c.blockedReasons) && c.blockedReasons.length)).slice(0, 100)
          .map((c: any) => ({ name: String(c.cookie.name ?? ''), value: String(c.cookie.value ?? ''), httpOnly: !!c.cookie.httpOnly })),
      });
      trim(reqCookies, 60);
    },
    /** Network.responseReceivedExtraInfo：原始返回头留到看过正文为止 */
    responseExtra(tabId: number, p: any, type: string | undefined): void {
      const k = key(tabId, String(p?.requestId ?? ''));
      if (!p?.requestId || (type && type !== 'Document') || done.has(k) || REDIRECTS.has(Number(p.statusCode))) return;
      const blocked = (Array.isArray(p.blockedCookies) ? p.blockedCookies : []).filter((b: any) => b && typeof b.cookieLine === 'string')
        .map((b: any) => ({ line: String(b.cookieLine), reasons: Array.isArray(b.blockedReasons) ? b.blockedReasons.map(String) : [] }));
      extras.delete(k);
      extras.set(k, { headersText: typeof p.headersText === 'string' ? p.headersText : null, headers: p.headers ?? {}, blocked });
      trim(extras, 60);
    },
    /** Network.loadingFinished。size：encodedDataLength */
    finished(tabId: number, requestId: string, size = 0): void {
      const k = key(tabId, requestId), l = docs.get(k);
      if (l) { docFinished(l); return; }
      const s = subs.get(k);
      if (s) { subs.delete(k); scriptFinished(s, requestId); }
      const c = calls.get(k);
      if (c) { calls.delete(k); callFinished(c, requestId, size); }
    },
    /** Network.loadingFailed */
    failed(tabId: number, requestId: string, errorText: string): void {
      const k = key(tabId, requestId), l = docs.get(k), why = errorText ? '（' + errorText + '）' : '';
      const s = subs.get(k);
      calls.delete(k); lengths.delete(k); heads.delete(k);
      if (s) { subs.delete(k); route(s.load, () => s.say?.({ dropped: '加载失败' + why })); }
      // 2026-12-07 用户（cf 复核新发现 3）：取消的导航、下载这些加载失败的，暂存（含 HttpOnly Cookie 的值）当场删，晚到的也不再存
      if (l || extras.has(k) || reqCookies.has(k)) drop(k);
      if (!l) return;
      docs.delete(k);
      l.ended = true;
      later(l, () => {
        if (l.from) say(tabId, { kind: 'round-stage2-doc', from: l.from.loaderId, loaderId: l.loaderId, status: l.doc?.status ?? 0, mimeType: l.doc?.mimeType ?? '', why: '接着那次加载失败了' + why });
        settle(l, false);
      });
      // 网页没换成（还没返回就取消了，或者是下载）：页面还是前面那一页，接着记它的
      const fk = key(tabId, l.frameId);
      if (l.doc?.html || frames.get(fk) !== l) return;
      loads.delete(key(tabId, l.loaderId));
      if (l.before) { frames.set(fk, l.before); if (l.before.loaderId) loads.set(key(tabId, l.before.loaderId), l.before); } else frames.delete(fk);
    },
    /** 断开调试器、关标签页：这个标签页的全部清掉（cf 复核新发现 3） */
    forget(tabId: number): void {
      const p = tabId + '|';
      for (const m of [docs, loads, frames, subs, calls, lengths, extras, reqCookies, uas] as Map<string, unknown>[]) for (const k of [...m.keys()]) if (k.startsWith(p)) m.delete(k);
      for (const k of [...done]) if (k.startsWith(p)) done.delete(k);
    },
  };
}
