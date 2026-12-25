/**
 * 瑞数一节的显示和「导出这一轮」
 */
import { type WireField } from '../../../core/semantic-names.js';
import { splitSecretFields } from '../../../core/request-secrets.js';
import { isBinaryString, base64ToBytes } from '../../../core/binary-payload.js';
import { valueLifecycle, msTimestampParam } from '../../../core/value-history.js';
import { lastEntryCall } from '../../../core/challenge-page.js';
import { buildRound, type RoundSample } from '../../../core/ruishu-round.js';
import { observedRequest, type ObservedRequest } from '../../../core/observed-request.js';
import { sampleOf } from '../../../core/round-samples.js';
import { utf8Text } from '../../../core/multipart.js';
import { ROUND_FILE, ONE_PAGE, STAGE2_WINDOW_MS } from '../../../core/round-target.js';
import { riverSteps, cookiePairOf, type RiverRound, type RiverStep } from '../river-rounds.js';
import type { NetworkRequestInfo } from '../../debugger/types.js';
import { hostOf, pageKeyOf, shortUrl } from './text.js';
import { setStatus } from './log.js';
import { session } from './session.js';
import { bodyBlock } from './body-block.js';
import { discoveredScripts, scripts } from './script-store.js';
import { copyLine, provClick, provEvidence, provHead, provLine, reqSection } from './detail-lines.js';
import { bpRequest } from './breakpoints.js';
import { type ChallengePage, OPENED_WAIT_MS, challengePages, challengeScripts, copyScript, pastLoads, riverOwn, riverPages, riverRound, riverScripts, riverStep, roundBundles, roundStage2, scriptSourceOf } from './rounds.js';
import { addScript, selectScript } from './script-flow.js';
import { wireFieldsOf } from './field-origin.js';
import { type CookieSetter, WHERE_LABEL, challengeBefore, cookieLifeText, cookieSetBy, cookieSetters, fieldHistory, reqCatOf, requests, riverAdded, riverPair } from './requests.js';
import { collectAnalysis } from './analysis-export.js';
import { hookedAs, matchHeader, matchQuery, scriptCookieNames } from './native-calls.js';

/**
 * 瑞数（River Security）的标志里这次看到了哪些。Skill 的 river-security/PROVIDER.md：要有两个以上互相独立、实际看到的标志才算是它
 * （HTTP 412、$_ts.nsd / $_ts.cd、脚本写的 Cookie 和服务器发的 Cookie 成对、受保护的 XMLHttpRequest 改了地址或请求头……）。specific：其中瑞数特有的几个
 */
export function riverMarkers(r: NetworkRequestInfo): { all: string[]; specific: number } {
  const out: string[] = [];
  let specific = 0;
  // 2026-12-17：后台存下的 HTML 里看到的（第一次就返回 200 的网站，不开始「记录加密调用」时原来只认得出 $_ts 一个标志，整节都不出）
  const page = riverRound(r)?.page;
  if (page?.river) { out.push('页面的 HTML 里有 r="m" 的外链脚本（' + shortUrl(page.url) + '）'); specific++; }
  const setters = [...cookieSetters.entries()].flatMap(([name, l]) => l.map((s) => ({ name, ...s })));
  const doc412 = setters.find((s) => s.status === 412 && s.document);
  // 刷新前的页面加载里的也算（412 的挑战页之后页面会自己重新打开文档，挑战页那次在刷新前）
  const req412 = doc412 ? null : [...requests, ...pastLoads.flat()].find((x) => x.type === 'Document' && x.status === 412);
  if (doc412) out.push('页面文档返回 412，同时用 Set-Cookie 发了 ' + doc412.name + '（' + shortUrl(doc412.url) + '）');
  else if (req412) out.push('页面文档返回 412（' + shortUrl(req412.url) + '）');
  const { ts, guard } = riverScripts();
  if (ts) { const nm = ts.name ?? '$_ts'; out.push('页面脚本给 ' + nm + '.nsd / ' + nm + '.cd 赋值（' + (ts.url ? shortUrl(ts.url) : '没有地址的脚本') + '）'); specific++; }
  else if (page?.river && page.facts.ts) { const nm = page.facts.ts.varName ?? '$_ts'; out.push('页面的 HTML 里给 ' + nm + ' 赋值'); specific++; }
  if (ts && guard.length) out.push('外链脚本 ' + shortUrl(guard[0].url) + ' 读 ' + (ts.name ?? '$_ts'));
  const sent = cookiePairOf(r.httpOnlyCookies ?? [], (r.cookies ?? []).map((c) => c.name));
  if (sent) out.push('请求带的 Cookie ' + sent.server + ' 和 ' + sent.script + ' 成对（名字只差最后一个字符）');
  else for (const n of scriptCookieNames()) {
    const pair = [...cookieSetters.keys()].find((m) => m !== n && m.length === n.length && m.length >= 6 && m.slice(0, -1) === n.slice(0, -1));
    // 成对的 Cookie 自己写的防护也能照着起名（field-writers-06 复核：GUARDO / GUARDP），只算普通的标志
    if (pair) { out.push('页面脚本写的 Cookie ' + n + ' 和服务器用 Set-Cookie 发的 ' + pair + ' 成对（名字只差最后一个字符）'); break; }
  }
  const secret = splitSecretFields(wireFieldsOf(r)).secret.map((x) => x.f);
  const changed: string[] = [];
  for (const g of secret) {
    const m = g.where === 'query' ? matchQuery(r, g) : g.where === 'header' ? matchHeader(r, g) : null;
    if (m && m.hookedFrame >= 0 && hookedAs(m.c, m.c.frames[m.hookedFrame]).length) changed.push((g.where === 'query' ? '地址参数 ' : '请求头 ') + g.field);
  }
  if (changed.length) out.push('页面换上去的 XMLHttpRequest 方法给请求加了' + changed.join('、'));
  return { all: out, specific };
}
/**
 * 2026-12-07 用户（指令 B，docs/P47-RUISHU-NEXT-INSTRUCTION.md）：「导出这一轮」。挑战页那次返回（HTML、返回头、Set-Cookie）
 * 和它响应体里 r="m" 的外链（同一个 loaderId 加载的）拼成五个文件（ruishu-round.ts），交给导出窗口写到用户选的目录，给 iv8 复放。
 * 不发请求，只导出已经抓到的那一轮；拼不成同一轮的不导出，状态栏写原因。
 * 面板是 DevTools 里的第三方 iframe，弹不出选目录的对话框（ob-recover-42 实测）：开一个扩展自己的窗口（ruishu-export.html），
 * 它加载完发 ready，这里再把这一轮交过去。manifest 不加权限
 */
export let pendingRound: import('../../../core/ruishu-round.js').RoundExport | null = null;
/** 导出窗口加载完来要时，还没拼好/拼不成的提示 */
export let pendingExportNote = '';
export let exportWin: Window | null = null;
/**
 * 2026-12-17 用户（导出件补请求体、响应体原文）：点开的这一次请求自己的。页面里翻页、搜索、换条件，是同一个接口又发了一次，后台一个接口只取最先的那一次。
 * 只读浏览器已经收到的，不发请求；取不到的（页面换了文档）给 null，样例用这个接口最先的那一次，导出时写明
 */
async function openedSample(r: NetworkRequestInfo): Promise<RoundSample | null> {
  if (!session.manualPanel) return null;
  const has = r.postData !== undefined || !!r.postDataTruncated;
  const [got, post] = await Promise.all([session.manualPanel.responseBody(r.requestId, r.url), has ? bpRequest({ type: 'network-get-post-data', netRequestId: r.requestId }) : null]);
  // 停着、浏览器还没交出来时，是从暂停的那一帧读的：太长的只读到一部分
  if ('error' in got || (got.via && got.truncated)) return null;
  const bytes = (s: string, base64: boolean): Uint8Array | null => (base64 ? base64ToBytes(s) : new TextEncoder().encode(s));
  const response = got.base64Encoded ? utf8Text(bytes(got.body, true) ?? new Uint8Array()) : got.body;
  // 面板自己存的正文最多 32 KB，二进制的还变了样：先用浏览器给的
  const body = !has ? null : post?.ok && typeof post.data?.postData === 'string' ? bytes(post.data.postData, !!post.data.base64Encoded) ?? undefined : r.postDataTruncated || isBinaryString(r.postData!) ? undefined : bytes(r.postData!, false)!;
  const sent = Number(r.sentHeaders?.find((h) => h.name.toLowerCase() === 'content-length')?.value);
  return response === null ? null : sampleOf({ id: r.requestId, order: 0, method: r.method, type: r.type, url: r.url, headers: r.headers ?? [], body, ...(sent > 0 ? { sentLength: sent } : {}), ...(r.sentHeaders?.length ? { sent: r.sentHeaders } : {}), status: r.status ?? 0, responseType: r.mimeType ?? '', response });
}
function readOpened(r: NetworkRequestInfo): Promise<RoundSample | null> {
  if (session.openedRead?.id === r.requestId) return session.openedRead.sample;
  const mine = { id: r.requestId, sample: openedSample(r).catch(() => null) };
  session.openedRead = mine;
  void mine.sample.then((x) => { if (!x && session.openedRead === mine) session.openedRead = null; });
  return mine.sample;
}
/**
 * 2026-12-07 用户（cf 审查后的修复）：拼的时候出错写进状态栏（低 9：原来按钮像没反应）；拼不成时已经开着的导出窗口也清掉上一轮（低 6）；
 * 窗口开着就直接把这一轮交过去，不重新加载它（低 5：重新加载会打断正在写的那一轮）。
 * 2026-12-17 用户：「我要如果有瑞数的都要有导出这一轮」：rd 是点开的请求 from 所在的那一轮（没抓到是 null）；added：保护脚本给每个请求加的地址参数。
 * 点开的是接口请求时，把它的名字（不带值）也写进 round.json：「生成采集器」按它认要采的是哪个接口；它自己的请求体、响应体放进 round.secret.json 的样例
 */
async function exportRound(rd: RiverRound<ChallengePage> | null, from: NetworkRequestInfo, added: string[] | (() => string[])): Promise<void> {
  // 2026-12-22 用户（ems 请求多）：先在点击的同步调用栈里打开导出窗口。拼这一轮要等 SHA-256、点开请求的响应等异步结果，
  // 异步之后再 window.open 会被 Chrome 当弹窗拦截；工具栏收起时状态栏也看不到，点了像没反应。拼不成也把原因显示在导出窗口里。
  let win: Window | null = exportWin && !exportWin.closed ? exportWin : null;
  if (!win) {
    win = window.open(chrome.runtime.getURL('ruishu-export.html'), 'ob-ruishu-export', 'popup,width=760,height=700');
    if (!win) { setStatus('导出这一轮：浏览器没让打开导出窗口'); return; }
    exportWin = win;
  }
  pendingRound = null;
  pendingExportNote = '正在整理这一轮…';
  try { win.postMessage({ type: 'ob-ruishu-export-none', why: pendingExportNote }, location.origin); } catch { /* 窗口还没加载完时，加载完会来要 */ }
  setStatus('导出这一轮：正在整理这一轮…');
  let r: import('../../../core/ruishu-round.js').RoundResult;
  try {
    const addedNames = typeof added === 'function' ? added() : added;
    if (!rd) r = { ok: false, why: '还没抓到这一页的 HTML 和脚本。刷新页面，等它加载完，再点一次「导出这一轮」' };
    else {
      // 2026-12-09 用户：第 2 段（同一次页面打开里接着那次加载）一起交过去；没抓到就只导第 1 段，round.json 写 stage2.state="missing" 和原因
      const { page, stage2 } = rd;
      const own = page.status !== 412 && page.round?.loaderId ? riverOwn.get(page.round.loaderId) ?? null : null;
      const cat = reqCatOf(from), isXhr = cat === 'xhr', isDoc = cat === 'doc';
      const observedFrom = (x: NetworkRequestInfo): ObservedRequest | null => observedRequest({ method: x.method, type: x.type, url: x.url, headers: x.headers ?? [], body: x.postData ?? null });
      let clicked: ObservedRequest | null = isXhr || isDoc ? observedFrom(from) : null;
      // 点的是脚本等既不是接口也不是文档的请求：兜底记这一轮真正一起导出的 stage2 主文档（必须 linked、接在这一页后面）
      if (!clicked) {
        const meta = page.round, s = stage2;
        const d = s?.doc;
        const main = meta && s && s.linked && s.from === meta.loaderId && s.requestedAt - meta.capturedAt <= STAGE2_WINDOW_MS
          && d && !d.why && d.status === 200 && /html/i.test(d.mimeType) && d.html !== undefined && !d.truncated && d.html.trim()
          ? { loaderId: s.loaderId, url: d.url || s.url } : null;
        if (main) {
          // 有 loaderId 时只认这一次加载的文档，不能按路径去历史加载里找（会拿到旧页面/无关页）；没 loaderId 时只看当前请求列表，不翻历史
          const hit = main.loaderId
            ? [...requests, ...pastLoads.flat()].find((x) => x.type === 'Document' && x.loaderId === main.loaderId)
            : [...requests].reverse().find((x) => x.type === 'Document' && x.url === main.url);
          clicked = hit ? observedFrom(hit) : null;
          // 面板当前列表没留下这次主文档时，用后台记下的这一轮请求里的 Document（不猜方法，更不假装成 GET）
          if (!clicked) {
            let u: URL | null = null;
            try { u = new URL(main.url); } catch { /* 地址不完整 */ }
            if (u) {
              const path = u.pathname.replace(/;[^/]*/g, '');
              for (let i = (s?.requests.length ?? 0) - 1; i >= 0; i--) {
                const x = s!.requests[i];
                if (x.type === 'Document' && x.host === u.host && x.path === path) { clicked = x; break; }
              }
            }
          }
        }
      }
      // 点开的那一次后台存下了就用存的（不管是哪次打开里发的）；一条样例都没有的，它也不是返回 JSON 的。别的向浏览器要，不等太久：久了导出窗口会被当成弹窗拦下来
      // Document 的响应体就是页面 HTML（已经导出在 seed/412/200.html 里），不向浏览器读，也不拿它当 observedSamples
      // 点开的接口请求实际带上的请求头（名字 + 值）：优先浏览器实际发出的 sentHeaders，没有/为空再用页面设的 headers。
      // 只认真正的 XHR/Fetch/Ping/EventSource；JSONP 这类 reqCatOf 归到 xhr 的脚本请求不记请求头值
      const rawClickedHeaders = from.sentHeaders?.length ? from.sentHeaders : from.headers ?? [];
      const headerApi = isXhr && from.type !== 'Script' && from.type !== 'Other';
      const clickedHeaders = headerApi && clicked && rawClickedHeaders.length
        ? rawClickedHeaders.map((h) => ({ name: h.name, value: h.value })) : null;
      const stored = (): RoundSample[] => [...riverOwn.values(), ...roundStage2.values()].flatMap((x) => x.samples ?? []);
      const mine = (): RoundSample | undefined => stored().find((s) => s.id === from.requestId);
      // 等的这一会儿里后台可能刚存好它：浏览器没答上来的，再找一次
      const opened = !clicked || !isXhr || !stored().length ? null : mine()
        ?? await Promise.race([readOpened(from), new Promise<null>((ok) => { setTimeout(() => ok(null), OPENED_WAIT_MS); })]) ?? mine() ?? null;
      // 2026-12-24：点过的签名字段、加密的返回内容，写成函数一起带上；出错了照常导出别的
      setStatus('导出这一轮：正在核对签名和解密…');
      const { analysis, skipped } = await collectAnalysis(from, addedNames).catch((e) => ({ analysis: null, skipped: ['核对签名和解密时出错：' + (e instanceof Error ? e.message : String(e))] }));
      r = await buildRound({ url: page.url, status: page.status, html: page.html, truncated: page.truncated, meta: page.round ?? null, own }, [...roundBundles.values()], navigator.userAgent, stage2,
        { cookiePair: riverPair(from, rd), addedParams: addedNames, clicked, opened: clicked && isXhr ? { id: from.requestId, loaderId: from.loaderId ?? '', sample: opened } : null, clickedHeaders, analysis });
      if (r.ok && r.round.analysis) r.round.analysis.skipped = skipped;
    }
  } catch (e) {
    r = { ok: false, why: '拼这一轮时出错：' + (e instanceof Error ? e.message : String(e)) };
  }
  const open = !!exportWin && !exportWin.closed && exportWin === win;
  if (!r.ok) {
    pendingRound = null;
    pendingExportNote = r.why;
    if (open) { try { win.postMessage({ type: 'ob-ruishu-export-none', why: r.why }, location.origin); } catch { /* 窗口已关 */ } }
    setStatus('导出这一轮：' + r.why);
    return;
  }
  pendingRound = r.round;
  pendingExportNote = '';
  if (!open) { pendingRound = null; setStatus('导出这一轮：导出窗口已关闭，请再点一次「导出这一轮」'); return; }
  win.postMessage({ type: 'ob-ruishu-export-round', round: pendingRound }, location.origin);
  win.focus();
  // 直接返回 200 的：服务器认了请求带的值，不是陈旧的
  const stale = r.round.json.status.stage1 !== 200 && r.round.json.seedCookies.some((c) => c.source === 'request');
  const s2 = r.round.json.stage2;
  setStatus('导出这一轮：在打开的窗口里选项目目录、点「导出到这个目录」' + (s2.state === 'missing' ? (s2.why === ONE_PAGE ? '' : '（只有第 1 段：' + s2.why + '）') : '（两段都有）') + (stale ? '（种子取自请求，可能是陈旧值，复放可能失败）' : ''));
}
/**
 * 2026-12-06 用户（华能电商 ec.chng.com.cn）读了自己整理的「瑞数 Cookie 与 Token 生成流程」后：「瑞数这里还是不太行……再去改进一下插件」。
 * 那份流程是三层：服务器发种子 Cookie（412 挑战页，HttpOnly）→ 保护脚本算出脚本 Cookie、页面重新打开 → 之后每个接口请求现算一个参数。
 * 认出是瑞数（riverMarkers：两个以上标志、至少一个是它特有的）时，在请求详情里把这次看到的每一层写出来，每一行都是这次实际看到的：
 * 挑战页和它发的 Cookie（有效期）、重新打开的文档（带毫秒时间戳的参数）、这次请求带的成对 Cookie、每个请求都加、每个请求都换的参数和请求头。
 * 2026-12-09 用户：「只要分析流程」「每一步要干什么，要怎么做，说清楚」——按四步排（river-rounds.ts）：每一步先写干什么、怎么做，
 * 再接这一步这次看到的；末尾的「复现」照旧。
 * 2026-12-14 用户（截图）：「复制地址、源码这些的都不要显示，复现也不要显示了，再把导出这一轮变成一个按钮放在最后面」
 * 2026-12-17 用户：「瑞数这里只有华能电子商务才有导出这一轮吗？我要如果有瑞数的都要有导出这一轮」：不再只认 412。后台在 HTML 里认出来的瑞数页面
 * （先返回 404、202 的，直接返回 200 的），它发的请求、同一个网站的请求都列这一节，最后都有「导出这一轮」
 */
export function riverSection(r: NetworkRequestInfo): HTMLElement | null {
  if (!r.url.startsWith('http')) return null;
  const mk = riverMarkers(r);
  const mine = riverRound(r);
  if (!mine?.page.river && (mk.all.length < 2 || mk.specific < 1)) return null;
  // 按标志认出来、但不是瑞数的页面发的请求（页面里别的框架）：用现在打开着的那一页
  const rd = mine ?? [...requests].reverse().filter((x) => x.type === 'Document').map(riverRound).find((x) => !!x) ?? null;
  const sec = reqSection('瑞数（River Security）', '瑞数的分析流程：每一步干什么、怎么做，和这次看到的');
  // 这一轮的第一页（后台存下了 HTML 的）和它所在的网站
  const page = rd?.page;
  const host = hostOf(page ? page.url : r.documentURL ?? r.url);
  const loads = [...pastLoads, requests];
  const docs = loads.flat().filter((x) => x.type === 'Document' && hostOf(x.url) === host).sort((a, b) => a.time - b.time);
  const kids: HTMLElement[] = [];
  // 2026-12-09 用户：开头的三层结构表换成下面四步的分析流程（riverStep）。怎么认出来的不显示（怎么对上的不写），留在页面里
  kids.push(provEvidence('认出的依据（' + mk.all.length + ' 个互相独立的标志，其中 ' + mk.specific + ' 个是它特有的）：' + mk.all.join('；'), { hide: true }));
  const steps = riverSteps(page ? page.status : null, !!rd?.stage2?.linked);
  /** 这一步的标题和两行说明；这一轮没有这一步的（第一次就返回 200 的不重新打开）不写 */
  const step = (kind: RiverStep['kind']): HTMLElement[] => { const i = steps.findIndex((x) => x.kind === kind); return i < 0 ? [] : riverStep(i + 1, steps[i]); };
  /** 一步下面这次看到了东西时，在它们前面加一行「这次看到的」 */
  const seen = (from: number): void => { if (kids.slice(from).some((k) => k.style.display !== 'none')) kids.splice(from, 0, provLine('info river-seen', '这次看到的：')); };
  // ① 挑战页：412 的文档，和它用 Set-Cookie 发的 Cookie。2026-12-17：第一页不一定返回 412（404、202，或者直接返回 200），按实际的写
  const ch = page ? docs.filter((x) => x.requestId === page.requestId).pop() : docs.filter((x) => x.status === 412).pop();
  const got = page ? page.status : 412, direct = got === 200;
  const inPage = direct ? '这一页' : got + ' 页面';
  const pair = riverPair(r, rd);
  const seed = [...cookieSetters.entries()].map(([name, l]) => ({ name, s: l.filter((s) => s.document && s.status === got && hostOf(s.url) === host).pop() })).filter((x): x is { name: string; s: CookieSetter } => !!x.s)
    // 业务页面还会发别的 Cookie（登录、负载均衡）：只写成对的那一个
    .filter((x) => !direct || x.name === pair?.server);
  const rs = riverScripts();
  const riverVar = page?.facts.ts?.varName ?? rs.ts?.name ?? '$_ts';
  // 2026-12-06 用户：「这个案例插件显示瑞数的地方没有从 412 响应 HTML 里提取挑战 JS 地址，这些流程里重要的步骤能加上吗」。
  // 412 返回时就存下的 HTML（challengePages）：挑战 JS 的地址、$_ts、meta、入口函数（他整理的流程的阶段 1），HTML 原文放在后面
  const cf = page?.facts ?? null;
  const challengeJs = cf ? (cf.scripts.some((s) => s.rm) ? cf.scripts.filter((s) => s.rm) : cf.scripts).slice(0, 3) : [];
  /** 一个脚本：这次加载它的返回、调试器拿到的长度；在脚本列表里的，点一下打开 */
  const scriptHead = (label: string, url: string, what: string): HTMLElement => {
    const req = loads.flat().filter((x) => x.url === url).pop();
    const d = [...discoveredScripts.values()].find((x) => x.url === url && typeof x.source === 'string');
    const cap = challengeScripts.get(url);
    const sc = scripts.find((x) => x.url === url);
    // 退休后调试器里没有了，源码取存下来的那一份
    const len = d ? String(d.source).length : cap ? cap.source.length : null;
    const h = provHead('ok', label, url, { hint: [what, req?.status ? '返回 ' + req.status : cap ? '返回 ' + cap.status : '', len !== null ? len.toLocaleString() + ' 个字符' + (cap?.truncated && !d ? '，只存了前面这些' : '') : ''].filter(Boolean).join('，') });
    return sc ? provClick(h, '在「文件」列表里打开它', () => { ++session.pickSeq; selectScript(sc); }) : h;
  };
  /** 没有 412 时在「挑战页」下列过的保护脚本（第 3 步不再列） */
  const shownGuard: string[] = [];
  // ── 第 1 步：挑战页 ──
  kids.push(...step('open'));
  const o1 = kids.length;
  if (page || ch || seed.length) {
    const at = ch?.url ?? page?.url;
    kids.push(provHead('ok', direct ? '页面' : '挑战页', (at ? '打开 ' + shortUrl(at) : '页面文档') + (direct ? ' 直接返回 200' : ' 返回 ' + got) + (seed.length ? '，同时用 Set-Cookie 发了 ' + seed.map((x) => x.name + '（' + (x.s.httpOnly ? 'HttpOnly，' : '') + cookieLifeText(x.s) + '）').join('、') : '')));
    if (page && cf) {
      if (seed.some((x) => x.s.httpOnly)) kids.push(provEvidence('HttpOnly 的 Cookie 页面脚本读不到也改不了，只能由服务器发'));
      // 存下的几次挑战页里挑战 JS 的地址不一样：写出来（复现时地址要从当次的 HTML 里取）
      const seen = [...(direct ? riverPages : challengePages).values()].filter((p) => hostOf(p.url) === host && (!direct || (p.status === 200 && pageKeyOf(p.url) === pageKeyOf(page.url)))).map((p) => p.facts.scripts.filter((s) => s.rm).map((s) => s.url).join(' ')).filter(Boolean);
      const urls = new Set(seen);
      const times = seen.length + (direct ? ' 次打开' : ' 次挑战页');
      const differ = urls.size < 2 ? '' : urls.size === seen.length ? '，这 ' + times + '的地址都不同' : '，这 ' + times + '里有 ' + urls.size + ' 个不同的地址';
      // 2026-12-14 用户（截图圈出挑战 JS 下面的「复制地址」「复制源码」和 $_ts、meta 两行）：「这里全都不要显示」「复制地址、源码这些的都不要显示」。
      // 复制的几行不出（这一节里都不出，脚本和 HTML 在「导出这一轮」的目录里）；$_ts、meta 两行不显示（元素还在，核对脚本照样读得到）
      for (const s of challengeJs) kids.push(scriptHead(direct ? '保护脚本' : '挑战 JS', s.url, inPage + (s.rm ? '里 r="m" 的外链脚本' : '里的外链脚本') + differ));
      if (cf.ts) {
        const other = cf.ts.keys.filter((k) => k !== 'nsd' && k !== 'cd'), cfName = cf.ts.varName ?? '$_ts';
        kids.push(provEvidence(cfName + '：' + [cf.ts.nsd !== null ? 'nsd = ' + cf.ts.nsd : '', cf.ts.cdChars !== null ? 'cd ' + cf.ts.cdChars.toLocaleString() + ' 个字符' : '', other.length ? '另外赋值了 ' + other.join('、') : ''].filter(Boolean).join('，') + '（' + inPage + '里的内联脚本赋值）', { hide: true }));
      }
      for (const m of cf.metas.filter((x) => x.rm).slice(0, 2)) kids.push(provEvidence('meta' + (m.id ? ' id="' + m.id + '"' : '') + ' r="m"：content ' + m.chars + ' 个字符', { hide: true }));
      // 2026-12-07 用户（指令 C 修 2）：入口按 HTML 里怎么调用的写；HTML 里没有调用的，写明由保护脚本自己启动
      kids.push(provLine('info', cf.entry
        ? '入口：' + inPage + (cf.entryHow === 'call' ? '调用 ' + cf.entry + '()（r="m" 的内联脚本里，不在末尾）' : '最后调用 ' + cf.entry + '()')
        : '入口：该页面由 bundle 自行启动（' + inPage + '里没有调用 _$xx()）'));
      if (page.html) {
        kids.push(provLine('info', (direct ? '这一页' : got + ' 返回') + '的 HTML（' + page.html.length.toLocaleString() + ' 个字符' + (page.truncated ? '，只存了前面这些' : '') + '，点开看全部）：'));
        kids.push(bodyBlock(page.html, { plain: true }));
      } else kids.push(provLine('warn', got + ' 的正文没取到（返回头到了，正文是空的）：刷新页面，等挑战页重新出现'));
      // 「导出这一轮」在这一节最后面（见末尾）
    } else if (rs.ts || rs.guard.length) kids.push(provEvidence('页面里的内联脚本给 ' + riverVar + '.nsd / ' + riverVar + '.cd 赋值' + (rs.guard.length ? '，保护脚本 ' + rs.guard.slice(0, 3).map((g) => shortUrl(g.url) + '（' + g.size.toLocaleString() + ' 个字符）').join('、') + '读它' : '')
      + '。HttpOnly 的 Cookie 页面脚本读不到也改不了，只能由服务器发'));
  } else if (rs.ts && rs.guard.length) {
    // 2026-12-07 用户（指令 C 修 2）：首访就返回 200 的瑞数页面没有 412 挑战页；HTML 里也没有调用 _$xx() 的，该页面由 bundle 自行启动。
    // 看这一页的内联脚本（调试器拿到的：地址是页面地址，不从第 0 行第 0 列开始）里有没有调用；不在面板主线程上解析保护脚本
    const doc = docs.filter((x) => x.status === 200).pop();
    const call = [...discoveredScripts.values()]
      .filter((d) => typeof d.source === 'string' && !d.isDynamic && (d.startLine > 0 || d.startColumn > 0) && hostOf(d.url) === host)
      .map((d) => lastEntryCall(String(d.source))).filter((x): x is string => !!x).pop();
    // 一个文档都没见过：点「连接」之前就打开了，返回过什么不知道
    kids.push(provHead('ok', '挑战页', (doc ? '没有 412：' + shortUrl(doc.url) + ' 直接返回 200' : '没看到，这一页在点「连接」之前就打开了') + '，' + riverVar + ' 和保护脚本就在这一页里'));
    for (const g of rs.guard.slice(0, 2)) { kids.push(scriptHead('保护脚本', g.url, '读 ' + riverVar + ' 的外链脚本')); shownGuard.push(g.url); }
    kids.push(provLine('info', call ? '入口：这一页的内联脚本调用 ' + call + '()' : '入口：该页面由 bundle 自行启动（这一页的内联脚本里没有调用 _$xx()）'));
  }
  seen(o1);
  // 挑战页之后页面自己重新打开文档：地址里加了一个毫秒时间戳的参数
  const again = direct ? undefined : docs.filter((x) => !ch || x.time >= ch.time).map((x) => ({ x, ts: msTimestampParam(x.url, x.time) })).find((y) => y.ts && y.x !== ch);
  // 地址里没加时间戳的（etax.chinatax.gov.cn 重新打开的就是原来的地址）：后台记下的、接着的那次加载
  const next = !again && rd?.stage2?.linked ? rd.stage2 : null;
  // 重新打开的这一页的保护脚本（读 $_ts 的外链脚本；挑战页里的挑战 JS、上面没有 412 时列过的不再列）
  const known = new Set([...challengeJs.map((s) => s.url), ...shownGuard]);
  const guard2 = rs.guard.filter((g) => !known.has(g.url)).slice(0, 2);
  // 重新打开文档时带上的、服务器没有用 Set-Cookie 设过的 Cookie：挑战页上的脚本写的
  const written = again ? (again.x.cookies ?? []).filter((c) => !cookieSetBy(c.name).length).map((c) => c.name) : [];
  // ── 第 2 步：挑战 JS 算出配对的 Cookie ──
  kids.push(...step('cookie'));
  const o2 = kids.length;
  // 这次请求带的成对 Cookie：服务器发的（HttpOnly）和页面脚本写的，名字只差最后一个字符
  const httpOnly = r.httpOnlyCookies ?? [];
  const pairs = (r.cookies ?? []).map((c) => ({ c, o: httpOnly.find((n) => n !== c.name && n.length === c.name.length && n.length >= 6 && n.slice(0, -1) === c.name.slice(0, -1)) })).filter((p): p is { c: { name: string; value: string }; o: string } => !!p.o);
  for (const p of pairs.slice(0, 2)) {
    const f: WireField = { where: 'cookie', path: p.c.name, field: p.c.name, value: p.c.value };
    const lc = valueLifecycle(fieldHistory(r, f).cur, []);
    const os = cookieSetBy(p.o).pop();
    kids.push(provHead('ok', 'Cookie', p.o + '（服务器发的' + (os ? '，' + cookieLifeText(os) : '') + '）和 ' + p.c.name + '（页面脚本写的' + (lc.kind === 'per-request' ? '，每个请求都换新值' : '') + '）成对'));
    if (!cookieSetBy(p.c.name).length) kids.push(provEvidence(p.c.name + ' 服务器没有用 Set-Cookie 设过' + (lc.kind === 'per-request' ? '；这次页面加载的 ' + lc.n + ' 个请求带了 ' + lc.n + ' 个不同的值：发每个请求之前都重写了' : '')));
  }
  // 这次请求没带成对的（例如点的是挑战页那一次）：写重新打开页面时带上的、页面脚本写的那几个
  if (!pairs.length && !written.length && pair) {
    const os = cookieSetBy(pair.server).pop();
    kids.push(provHead('ok', 'Cookie', pair.server + '（服务器发的' + (os ? '，' + cookieLifeText(os) : '') + '）和 ' + pair.script + '（页面脚本写的）成对'));
  }
  if (!pairs.length && written.length) kids.push(provHead('ok', '页面脚本写的 Cookie', written.slice(0, 3).join('、') + '（重新打开页面时带上的，服务器没有用 Set-Cookie 设过）'));
  seen(o2);
  // ── 第 3 步：带上这对 Cookie 重新打开页面 ──
  kids.push(...step('again'));
  const o3 = kids.length;
  if (again?.ts) {
    kids.push(provHead('ok', '重新打开文档', shortUrl(again.x.url) + (again.x.status ? '，返回 ' + again.x.status : '')));
    for (const g of guard2) kids.push(scriptHead('这一页的保护脚本', g.url, '读 ' + riverVar + ' 的外链脚本'));
    kids.push(provEvidence('参数 ' + again.ts.name + ' 的值是毫秒时间戳（离发出这个请求 ' + Math.abs(again.ts.delta) + ' 毫秒）'));
  } else if (next) {
    kids.push(provHead('ok', direct ? '下一页' : '重新打开文档', next.via ? shortUrl(next.via[0]) + '，返回 200' : shortUrl(next.doc?.url ?? next.url) + (next.doc?.status ? '，返回 ' + next.doc.status : '')));
    if (!next.via) for (const g of guard2) kids.push(scriptHead('这一页的保护脚本', g.url, '读 ' + riverVar + ' 的外链脚本'));
  }
  // 页面自己又接着打开了别的页（www.189.cn：412 → 200 的壳页 → /web/）
  const via = rd?.stage2?.linked ? rd.stage2.via : undefined;
  if (via) {
    for (const u of [...via.slice(1), rd!.stage2!.doc?.url ?? rd!.stage2!.url]) kids.push(provHead('ok', '接着打开', shortUrl(u) + '，返回 200'));
    if (next) for (const g of guard2) kids.push(scriptHead('这一页的保护脚本', g.url, '读 ' + riverVar + ' 的外链脚本'));
  }
  seen(o3);
  // ── 第 4 步：第二段保护脚本给每个接口请求现算参数 ──
  kids.push(...step('api'));
  const o4 = kids.length;
  const added = riverAdded(r, host);
  if (added.size) {
    kids.push(provHead('ok', '每个请求都加', [...added].map(([n, w]) => n + '（' + w.join('、') + '）').join('、')));
    // 怎么往下看写在这一步的「怎么做」里
    kids.push(provEvidence('这次页面加载里发往 ' + host + ' 的接口请求都带着它，每个请求的值都不同'));
  }
  seen(o4);
  // 复现：看到了挑战页的 HTML 时按这次看到的顺序写（用户整理的流程第 7 节：挑战页 → 挑战 JS → 写 Cookie、重新打开 → 第二份保护脚本 → 每个请求现算）
  // 2026-12-06 用户决定保留这一节，照旧。2026-12-14 用户（截图圈出这一节）：「复现也不要显示了」——照旧写出来，不显示（元素还在，核对脚本照样读得到）
  const repeat: string[] = [];
  if (ch && page && !direct) {
    const w = written.slice(0, 2).join('、');
    repeat.push('请求 ' + ch.url + '：返回 ' + got + '，留下 HTML 和 Set-Cookie 发的 ' + (seed.map((x) => x.name).join('、') || 'Cookie'));
    if (challengeJs.length) repeat.push('用同一个会话下载 HTML 里的挑战 JS（地址从当次的 HTML 里取）');
    repeat.push('在浏览器或补环境里加载这页 HTML' + (challengeJs.length ? ' 和挑战 JS' : '') + (w ? '：' + (challengeJs.length ? '挑战 JS ' : '页面脚本') + '写出 Cookie ' + w : '') + (again?.ts ? (w ? '，' : '：') + '再打开带 ' + again.ts.name + '=<毫秒时间戳> 的地址' : ''));
    if (again?.ts) repeat.push('带上 ' + [...seed.map((x) => x.name), ...written.slice(0, 2)].join('、') + ' 请求这个地址' + (again.x.status ? '，返回 ' + again.x.status : '') + (guard2.length ? '，再加载这一页的保护脚本' : ''));
    if (added.size) repeat.push('之后的接口请求都在这个环境里发出：保护脚本给每个请求现算 ' + [...added.keys()].join('、') + '（每个请求都换，旧值不能再用），用它改过的地址、请求头和 Cookie 去发');
  }
  const repro: HTMLElement[] = [];
  if (repeat.length >= 3) {
    repro.push(provHead('info', '复现', '按这次看到的顺序'));
    repeat.forEach((s, i) => repro.push(provLine('info', (i + 1) + '. ' + s)));
  } else repro.push(provHead('info', '复现', '这些值由保护脚本在页面里现算（每个请求都换），要复现就让保护脚本为每个请求现算（浏览器或补环境执行），取它加上的参数、请求头和 Cookie；记下的旧值不当新请求的值用'));
  for (const e of repro) e.style.display = 'none';
  kids.push(...repro);
  // 2026-12-07 用户（指令 B）：这一轮（412 的 HTML 和返回头、它 r="m" 的外链、种子 Cookie）导出成一个目录，给 iv8 复放
  // 2026-12-09 用户（两段导出那张卡）：一个目录一次导完两段，文件名见 ROUND_FILE
  // 2026-12-14 用户：「再把导出这一轮变成一个按钮放在最后面」（原来是第 1 步里 412 的 HTML 下面一行蓝字）
  // 2026-12-17 用户：「我要如果有瑞数的都要有导出这一轮」：认出是瑞数就有这个按钮。这一页的 HTML 没抓到的（点「连接」之前就打开了），点了说怎么办
  if (reqCatOf(r) === 'xhr' && r.status) void readOpened(r);
  const btn = document.createElement('button');
  btn.className = 'btn btn-sm';
  btn.dataset.role = 'action';
  btn.textContent = '导出这一轮';
  btn.title = got === 412 ? '导出成一个目录：第 1 段 ' + ROUND_FILE.html + '、' + ROUND_FILE.header + '、001_<挑战 JS 的文件名>；第 2 段（同一次页面打开里接着来的 200）'
      + ROUND_FILE.html2 + '、' + ROUND_FILE.header2 + '、它加载的脚本（002_ 起）；索引 ' + ROUND_FILE.meta + '，' + ROUND_FILE.readme + ' 给人看，Cookie 的值单独放在 ' + ROUND_FILE.secret
      + '：python main.py --round <目录>'
    : '导出成一个目录：这一页的 ' + ROUND_FILE.seedHtml + '、' + ROUND_FILE.seedHeader + ' 和它加载的脚本（001_ 是 r="m" 的那个）' + (direct ? '' : '；接着来的 200 的 ' + ROUND_FILE.html2 + '、' + ROUND_FILE.header2 + ' 和它加载的脚本')
      + '；索引 ' + ROUND_FILE.meta + '，' + ROUND_FILE.readme + ' 给人看，Cookie 的值单独放在 ' + ROUND_FILE.secret;
  // 这一节画好之后页面又发了请求的，点的时候再看一次：画的时候可能只有一个，还看不出哪个参数是保护脚本加的
  btn.addEventListener('click', () => {
    // 参数列表等打开导出窗口之后再算（在 exportRound 的 try 里）：算的时候出错也能在窗口里看到原因
    void exportRound(rd, r, () => [...new Set([...added, ...riverAdded(r, host)].filter(([, w]) => w.includes(WHERE_LABEL.query)).map(([n]) => n))]);
  });
  const row = document.createElement('div');
  row.className = 'req-prov-line river-export';
  row.appendChild(btn);
  kids.push(row);
  sec.body.append(...kids);
  return sec.box;
}
/**
 * 2026-12-06 用户（同花顺，直接打开接口地址）：「这个插件分析不出来，改进」。服务器先返回 401 的页面，它加载保护脚本、写 Cookie，
 * 再打开同一个地址（这次是 200 的表格）；插件跟着清空了脚本和请求，什么都看不到。
 * 挑战页之后重新打开的文档（challengeBefore，不按网站、脚本的名字认）在详情里写：先后；挑战页加载的脚本（在脚本列表里打开、复制）；
 * 这次请求比挑战页那次多带的、这之间没有哪个返回用 Set-Cookie 设过的 Cookie（挑战页上的脚本写的）；挑战页的 HTML。
 * 认出是瑞数时由「瑞数」一节写，这一节不出
 */
export function challengeSection(r: NetworkRequestInfo): HTMLElement | null {
  const c = challengeBefore(r);
  if (!c) return null;
  const { page, req } = c;
  const sec = reqSection('挑战页', '打开这个地址时先返回的那一页：它加载的脚本在页面里执行完，页面重新打开了这个地址');
  const kids: HTMLElement[] = [];
  // 挑战页的返回用 Set-Cookie 发的
  const seed = [...cookieSetters.entries()].filter(([, l]) => l.some((s) => s.document && s.url === page.url && s.status === page.status && s.time >= req.time - 1000 && s.time <= r.time)).map(([n]) => n);
  kids.push(provHead('ok', '挑战页', '打开 ' + shortUrl(page.url) + ' 先返回 ' + page.status + (seed.length ? '（同时用 Set-Cookie 发了 ' + seed.slice(0, 4).join('、') + '）' : '')
    + '，接着页面重新打开' + (r.url === page.url ? '同一个地址' : ' ' + shortUrl(r.url)) + (r.status ? '，这次返回 ' + r.status : '')));
  // 挑战页加载的外链脚本：HTML 里写着的，和返回时存下了源码的（页面脚本插进去的也在这里）
  const urls = [...new Set([...page.facts.scripts.map((s) => s.url), ...[...challengeScripts.values()].filter((s) => s.documentURL === page.url && Math.abs(s.at - page.at) < 120_000).map((s) => s.url)])];
  for (const url of urls.slice(0, 4)) {
    const src = scriptSourceOf(url);
    const h = provHead('ok', '挑战页加载的脚本', url, { hint: src ? src.text.length.toLocaleString() + ' 个字符' + (src.truncated ? '，只存了前面这些' : '') : '没有拿到源码' });
    kids.push(provClick(h, '在「文件」列表里打开它', () => {
      const s = scriptSourceOf(url);
      const sc = scripts.find((x) => x.url === url) ?? (s ? addScript(url, s.text, undefined, shortUrl(url) + '（挑战页加载的）') : null);
      if (sc) { ++session.pickSeq; selectScript(sc); } else setStatus('没有拿到这个脚本的源码');
    }));
    kids.push(...copyScript(url));
  }
  if (page.facts.inline) kids.push(provLine('info', 'HTML 里还有 ' + page.facts.inline + ' 段内联脚本（在下面的 HTML 里）'));
  // 这次请求比挑战页那次多带的 Cookie，这之间也没有哪个返回用 Set-Cookie 设过：挑战页上的脚本写的
  const had = new Set([...(req.cookies ?? []).map((x) => x.name), ...(req.httpOnlyCookies ?? [])]);
  const written = (r.cookies ?? []).filter((x) => !had.has(x.name) && !cookieSetBy(x.name).some((s) => s.time >= req.time - 1000 && s.time <= r.time + 1000)).map((x) => x.name);
  if (written.length) {
    kids.push(provHead('ok', 'Cookie', written.slice(0, 6).join('、') + ' 是挑战页上的脚本写的（这次请求带上了）'));
    kids.push(provEvidence('依据：挑战页那次请求还没有 ' + written.slice(0, 6).join('、') + '，这之间也没有哪个返回用 Set-Cookie 设过'));
  }
  kids.push(provLine('info', '挑战页返回的 HTML（' + page.html.length.toLocaleString() + ' 个字符' + (page.truncated ? '，只存了前面这些' : '') + '，点开看全部）：'));
  kids.push(bodyBlock(page.html, { plain: true }));
  kids.push(copyLine('复制挑战页的 HTML', () => page.html));
  sec.body.append(...kids);
  return sec.box;
}
