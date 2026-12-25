/**
 * 请求列表的显示，页面重置
 */
import type { NetworkRequestInfo } from '../../debugger/types.js';
import { reqDetailEl, reqFilterEl, reqListEl } from './dom.js';
import { rtLog } from './log.js';
import { session } from './session.js';
import { allCandidates, anonSourceFirst, discoveredScripts, docUrls, forgetUnlisted, overflowWaiting, pauseTrail } from './script-store.js';
import { retiredScriptIds, scheduleDecoderList } from './decoder-list.js';
import { userBreakpoints } from './breakpoints.js';
import { showRequestMenu } from './context-menu.js';
import { clearSemanticEvidence } from './inline-values.js';
import { aliasPairsBy, cryptoVectorsBy } from './restored-view.js';
import { callRec, cryptoCalls, nativeCalls, primCalls, scanAheadSoon } from './recording-store.js';
import { redirectOf, riverDoc, riverTag } from './rounds.js';
import { analysisClient } from './script-flow.js';
import { REQ_MAX, archiveLoad, challengeBefore, listedOne, listedRequests, pendingCookies, reqCatOf, reqEmpty, reqPaneVisible, reqRowOf, reqTypeLabel, reqTypes, requests, shortReqUrl, updateRequestCounts } from './requests.js';
import { scheduleExpand, updateCallRecBar } from './call-recording.js';
import { cookiesCameLate, renderRequestDetail } from './request-detail.js';

let reqDirty = false;
let reqTimer: number | null = null;
export function scheduleRequests(): void {
  reqDirty = true;
  if (reqTimer !== null) return;
  reqTimer = window.setTimeout(() => {
    reqTimer = null;
    updateRequestCounts();
    if (reqPaneVisible()) { reqDirty = false; renderRequestList(); }
  }, 300);
}
export function watchRequestPane(): void {
  {
    const dock = document.getElementById('dock');
    if (dock) new MutationObserver(() => { if (reqDirty && reqPaneVisible()) { reqDirty = false; renderRequestList(); } })
      .observe(dock, { attributes: true, subtree: true, attributeFilter: ['data-open', 'data-pane', 'hidden'] });
  }
}
/** 2026-12-06：httpOnly：同时带上的 HttpOnly 的 Cookie 的名字（只有名字） */
/** 2026-12-10：headers：浏览器实际发出的请求头（右键复制成 Python / fetch 请求用；只有它时不重画详情） */
/** 2026-12-10：httpOnlyAt：HttpOnly 的在 Cookie 那一行里排第几（复制成 Python 时按浏览器的先后排） */
export function onRequestCookies(requestId: string, cookies: { name: string; value: string }[], httpOnly?: string[], headers?: { name: string; value: string }[], httpOnlyAt?: number[]): void {
  // 重定向以后浏览器跟着发的那一次是同一个编号：前一次已经有自己的了，这一份是跟着发的那一次的（可能还没来，先存着）
  const r = [...requests].reverse().find((x) => x.requestId === requestId);
  if (r && !r.sentHeaders) { if (headers?.length) r.sentHeaders = headers; if (cookies.length) r.cookies = cookies; if (httpOnly?.length) { r.httpOnlyCookies = httpOnly; r.httpOnlyAt = httpOnlyAt; } if ((cookies.length || httpOnly?.length) && session.reqSelected === requestId) cookiesCameLate(r); return; }
  pendingCookies.set(requestId, { cookies, ...(httpOnly?.length ? { httpOnly } : {}), ...(headers?.length ? { headers } : {}), ...(httpOnlyAt?.length ? { httpOnlyAt } : {}) });
  if (pendingCookies.size > 200) pendingCookies.delete(pendingCookies.keys().next().value as string);
}
export function onNetworkRequest(r: NetworkRequestInfo): void {
  const ck = pendingCookies.get(r.requestId);
  if (ck) { if (ck.cookies.length) r.cookies = ck.cookies; if (ck.httpOnly?.length) { r.httpOnlyCookies = ck.httpOnly; r.httpOnlyAt = ck.httpOnlyAt; } if (ck.headers?.length) r.sentHeaders = ck.headers; pendingCookies.delete(r.requestId); }
  if (r.redirectFrom) {
    const prev = [...requests].reverse().find((x) => x.requestId === r.requestId);
    if (prev) {
      redirectOf.set(r, prev);
      if (!r.frames.length && prev.frames.length) { r.frames = prev.frames; if (prev.initiatorType) r.initiatorType = prev.initiatorType; }
    }
  }
  requests.push(r);
  // 记录加密调用、往里追时：新请求里的值出现在哪个函数的返回值里，就接着往它里面追（接口那一类，和带正文的请求）
  if (callRec.active && (reqCatOf(r) === 'xhr' || r.postData !== undefined)) scheduleExpand();
  if (requests.length > REQ_MAX) {
    // 超出上限先删最早的、设置里没勾选列出的那类请求（图片、字体、样式这些多）：不把列着的接口请求挤掉
    const i = requests.findIndex((x) => !listedOne(x));
    if (i >= 0 && i < requests.length - 1) { requests.splice(i, 1); scheduleRequests(); return; }
    requests.splice(0, requests.length - REQ_MAX);
  }
  scheduleRequests();
}
/**
 * 页面刷新：旧请求的调用栈指向旧文档的脚本编号，清掉。keepFrom：这一个和它之后的留着（页面跳转时新文档自己的请求，见 handlePageReset）
 */
export function clearRequests(keepFrom?: NetworkRequestInfo): void {
  const at = keepFrom ? requests.indexOf(keepFrom) : -1;
  const kept = at >= 0 ? requests.slice(at) : [];
  requests.length = 0;
  requests.push(...kept);
  pendingCookies.clear();
  session.reqSelected = null;
  // 2026-12-04 用户：右边不放提示字
  if (reqDetailEl) reqDetailEl.replaceChildren();
  scheduleRequests();
}
export function renderRequestList(): void {
  if (!reqListEl) return;
  const words = (reqFilterEl?.value ?? '').trim().toLowerCase().split(/\s+/).filter(Boolean);
  const listed = listedRequests();
  const hidden = requests.length - listed.length;
  const shown = listed.filter((r) => words.every((w) => (r.method + ' ' + reqTypeLabel(r.type, r.mimeType) + ' ' + r.url).toLowerCase().includes(w))).reverse();
  // 有没列出的类型时在列表最下面说一声（点一下打开设置）
  const hiddenNote = (): HTMLElement[] => {
    if (!hidden) return [];
    const d = document.createElement('div');
    d.className = 'req-hidden-note';
    // 2026-12-05 用户：「（设置 → 请求）这几个字删掉」。去哪里改写在悬停说明里
    d.textContent = '已隐藏 ' + hidden + ' 个请求（这些类型没勾选）';
    d.title = '点这里打开设置（设置 → 请求 → 列出哪些类型的请求）';
    d.addEventListener('click', () => document.getElementById('btn-settings')?.click());
    return [d];
  };
  const want: HTMLElement[] = shown.length === 0
    ? [reqEmpty(listed.length ? '没有匹配的请求' : hidden ? '这里的请求的类型都没勾选，已隐藏' : !reqTypes.size ? '设置里没有勾选要列出的请求类型' : '连接后，页面发出的请求会列在这里（列哪些类型在设置里选，默认 Fetch/XHR）'), ...hiddenNote()]
    : [...shown.map(requestRow), ...hiddenNote()];
  // 2026-12-05 用户：「请求这里有点卡…点不了另一个请求…滚动也卡」。原来每来一个请求就把整个列表的行全部换成新的（页面轮询时几秒一次）：
  // 鼠标按下和松开之间赶上一次，这一下点击就没了（按下的那一行已经不在页面上）；滚到下面看时内容也跟着跳。
  // 现在每个请求的行只建一次，列表里只插入新来的、拿掉没有了的，原有的行不动——点击不会落空，浏览器也能按原有的行把滚动位置稳住
  let cur = reqListEl.firstElementChild;
  for (const el of want) {
    if (cur === el) { cur = cur.nextElementSibling; continue; }
    reqListEl.insertBefore(el, cur);
  }
  while (cur) { const next = cur.nextElementSibling; cur.remove(); cur = next; }
}
export function requestRow(r: NetworkRequestInfo): HTMLElement {
  let row = reqRowOf.get(r);
  if (!row) {
    const made = document.createElement('div');
    made.className = 'req-row';
    made.title = r.method + ' ' + r.url;
    const m = document.createElement('span');
    m.className = 'req-method m-' + r.method.toLowerCase().replace(/[^a-z]/g, '');
    m.textContent = r.method;
    const u = document.createElement('span');
    u.className = 'req-url';
    u.textContent = shortReqUrl(r.url);
    made.append(m);
    const kind = reqTypeLabel(r.type, r.mimeType);
    if (kind) { const k = document.createElement('span'); k.className = 'req-kind'; k.textContent = kind; made.append(k); }
    // 2026-12-06 同花顺：挑战页之后重新打开的文档（没勾「文档」也列出，标出来为什么列着）
    if (r.type === 'Document' && challengeBefore(r)) { const k = document.createElement('span'); k.className = 'req-kind'; k.textContent = '挑战后'; k.title = '打开这个地址时先返回了挑战页，这是之后重新打开的那一次（点开看挑战页）'; made.append(k); }
    else if (riverDoc(r)) made.append(riverTag());
    made.append(u);
    made.addEventListener('click', () => {
      session.reqSelected = r.requestId;
      reqListEl?.querySelectorAll('.req-row.active').forEach((x) => x.classList.remove('active'));
      made.classList.add('active');
      session.openedRead = null;
      renderRequestDetail(r);
      session.scanAheadWanted = true;
      scanAheadSoon();
    });
    // 2026-12-10 用户：右键「复制为 Python 请求」「复制为 fetch 请求」
    made.addEventListener('contextmenu', (e) => showRequestMenu(e, r));
    reqRowOf.set(r, made);
    row = made;
  }
  row.classList.toggle('active', r.requestId === session.reqSelected);
  return row;
}
/** 页面刷新或跳转：旧 scriptId 全部失效，在飞行与排队的分析任务作废，候选等新文档的脚本重新发现（调试器断开不用处理：后台已记日志） */
export function handlePageReset(reason: string): void {
  if (!reason.startsWith('page')) return;
  docUrls.clear();
  session.docStartedAt = Date.now();
  for (let i = userBreakpoints.length - 1; i >= 0; i--) if (!userBreakpoints[i].url && !userBreakpoints[i].scriptHash) userBreakpoints.splice(i, 1);
  rtLog('warn', '页面已刷新或跳转：刷新前的脚本编号作废，等新文档的脚本重新发现');
  // 2026-12-06：这次跳转的文档请求在页面重置之前就发出了：它（和它之后发的）留着，列表勾了「文档」时要有它
  let doc: NetworkRequestInfo | undefined;
  for (let i = requests.length - 1; i >= 0 && !doc; i--) if (requests[i].type === 'Document') doc = requests[i];
  const keep = doc && Date.now() - doc.time < 30_000 ? doc : undefined;
  // 字段怎么变（每个请求都换、跟着页面加载换）要和刷新前的值比：这次页面加载的请求留一份
  archiveLoad(keep);
  clearRequests(keep);
  cryptoCalls.length = 0;
  nativeCalls.length = 0;
  primCalls.length = 0;
  // 记录着时刷新：新文档里在页面的脚本之前就盯上了浏览器自带的函数，「页面已经换掉了」不再成立
  if (callRec.active) callRec.hooked = '';
  session.recentValuesKept = null;
  session.pageDocsKept = null;
  session.liveHtmlKept = null;
  updateCallRecBar();
  // 页面换了文档：摘要核对的结果（页面加载的 CryptoJS 可能不同）重新做
  cryptoVectorsBy.clear();
  aliasPairsBy.clear();
  // 断点处读到的值也在这时清：这个通知和「停下了」走同一条通道，一定在新页面的断点之前到（DevTools 的「页面已跳转」会晚到，见 resetForNewDocument）
  clearSemanticEvidence();
  pauseTrail.length = 0;
  session.evidenceFresh = true;
  for (const id of discoveredScripts.keys()) retiredScriptIds.add(id);
  forgetUnlisted();
  session.manualPanel?.onPageReset();
  session.vmPanel?.onPageReset();
  session.wasmPanel?.onPageReset();
  analysisClient.cancelAll('页面已刷新，分析任务已取消');
  discoveredScripts.clear();
  overflowWaiting.clear();
  anonSourceFirst.clear();
  session.anonDuplicates = 0;
  allCandidates.length = 0;
  scheduleDecoderList();
}
