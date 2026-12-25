/**
 * 和后台的连接，收到调试事件以后做什么
 */
import { challengeFacts, type ChallengeFacts } from '../../../core/challenge-page.js';
import type { DebuggerPanelMessage, DebuggerPausedInfo } from '../../debugger/types.js';
import { IDLE_GAP_MS, PING_INTERVAL_MS, PING_TIMEOUT_MS, btnRtConnect, btnRtDisconnect, btnRtResume, inspectedTabId, rtDebuggerEl, rtFunctionEl, rtLocationEl, rtPauseEl, rtRuntimeEl, rtScriptIdEl } from './dom.js';
import { shortUrl } from './text.js';
import { rtLog, setStatus } from './log.js';
import { session } from './session.js';
import { discoveredScripts, noteScriptParsed, pauseTrail } from './script-store.js';
import { antidebugBannerClosed, sendSkipDebuggerSetting } from './semantic-store.js';
import { bpPending, bpRequest, bpsOnPaneLine, markBreakpointRows, userBreakpoints } from './breakpoints.js';
import { isPauseScript, pauseLog } from './pause-rows.js';
import { callRec, hooksAsks } from './recording-store.js';
import { type ChallengePage, challengePages, challengeScripts, onRoundPage, onRoundStage2, riverDoc, riverPages, riverTag, roundBundles } from './rounds.js';
import { revealPause } from './jump.js';
import { challengeBefore, listChallengeScripts, onSetCookie, reqCatOf, reqRowOf, requests } from './requests.js';
import { handleScriptDiscovered, onScriptSourceResponse } from './page-scripts.js';
import { selEvalPauseChanged } from './hover-value.js';
import { dropCallRecordStart, onCallRecordEvent, onCallRecordResponse, updateCallRecBar } from './call-recording.js';
import { handlePageReset, onNetworkRequest, onRequestCookies, scheduleRequests } from './request-list.js';
import { recheckAliasPairs, viewForPause } from './restored-view.js';
import { carryOn } from './script-flow.js';

export async function removeBreakpointsAtLine(pre: HTMLPreElement | null, ln: number): Promise<void> {
  const sc = session.activeScript;
  if (!pre || !sc || ln < 0) return;
  const list = bpsOnPaneLine(pre, sc, ln);
  if (!list.length) return;
  // 2026-12-04 用户：「OB 面板下的断点跳到了，右键放开这个断点，为什么页面没有继续执行？」删断点本身不会恢复执行
  // （Chrome「源代码」里也一样）。放开的正是这次停住的断点时，放开后接着继续执行
  const wasHit = session.rtIsPaused && list.some((b) => rtHitBreakpoints.includes(b.id));
  pauseLog('remove-bp: start n=' + list.length + ' wasHit=' + wasHit);
  for (const b of list) {
    const r = await bpRequest({ type: 'debugger-remove-breakpoint', breakpointId: b.id });
    // 调试器断开过时断点已经不在了：同样从列表里去掉
    const i = userBreakpoints.indexOf(b);
    if (i >= 0) userBreakpoints.splice(i, 1);
    if (!r.ok) rtLog('warn', '放开断点时后台报错（断点可能已经不在了）：' + r.error);
  }
  pauseLog('remove-bp: removed');
  markBreakpointRows(session.activeScript);
  const where = (sc.url ? shortUrl(sc.url) : '动态脚本') + ' 第 ' + (ln + 1) + ' 行的断点';
  if (wasHit && session.rtIsPaused && session.rtPort) {
    session.rtPort.postMessage({ type: 'debugger-resume', tabId: inspectedTabId });
    setStatus('已放开 ' + where + '，页面继续执行');
  } else setStatus('已放开 ' + where);
}

// ── State ──
let rtRuntimeEnabled = false;
/** 这次暂停命中的插件断点（Debugger.paused 的 hitBreakpoints；只含插件这条调试连接下的断点） */
let rtHitBreakpoints: string[] = [];
/** 后台答复过这次连接请求（开始连接、已连接或出错） */
let connectAcked = false;
export let connectTimer: number | null = null;
let lastPanelReply = Date.now();
let pingSequence = 0;
let pendingPing: { id: number; sent: number; timer: number } | null = null;
export function clearPanelPing(): void {
  if (pendingPing) clearTimeout(pendingPing.timer);
  pendingPing = null;
}
function panelReplied(): void {
  clearPanelPing();
  lastPanelReply = Date.now();
  if (session.linkNotice === 'silent') rtLog('info', '后台已恢复响应');
  if (session.linkNotice) {
    session.linkNotice = null;
    renderRtPill();
  }
}
export function pingPanelPort(): void {
  const port = session.rtPort;
  if (!port) return;
  const sent = Date.now();
  if (pendingPing && sent >= pendingPing.sent && sent - pendingPing.sent < PING_TIMEOUT_MS) return;
  clearPanelPing();
  if (session.rtStatus === 'connected' && !session.linkNotice && sent - lastPanelReply >= IDLE_GAP_MS) {
    session.linkNotice = 'checking';
    renderRtPill();
  }
  const id = ++pingSequence;
  const timer = window.setTimeout(() => {
    if (session.rtPort !== port || pendingPing?.id !== id) return;
    // 定时器自身也可能睡了几小时。旧计时不算一次失败，给这次确认完整的等待时间。
    if (Date.now() - sent >= IDLE_GAP_MS) { pingPanelPort(); return; }
    if (session.rtStatus === 'connected' && session.linkNotice !== 'silent') {
      session.linkNotice = 'silent';
      renderRtPill();
      rtLog('warn', '后台 8 秒未回复，暂时无法确认连接状态');
    }
  }, PING_TIMEOUT_MS);
  pendingPing = { id, sent, timer };
  try { port.postMessage({ type: 'ping', probe: id }); }
  catch { panelPortLost(port); }
}
export function checkAfterIdle(): void {
  if (!document.hidden && Date.now() - lastPanelReply >= IDLE_GAP_MS) pingPanelPort();
}
function panelPortLost(port: chrome.runtime.Port): void {
  if (session.rtPort !== port) return;
  session.rtPort = null;
  clearPanelPing();
  session.linkNotice = null;
  connectAcked = false;
  session.rtStatus = session.connectWanted ? 'connecting' : 'disconnected';
  rtRuntimeEnabled = false;
  rtScriptIdEl.textContent = rtFunctionEl.textContent = rtLocationEl.textContent = '—';
  if (callRec.active) { callRec.active = false; callRec.note = '记录已停止（后台断开了）'; updateCallRecBar(); }
  dropCallRecordStart();
  updateRtStatusUI();
  rtLog('warn', '后台连接已断开，正在重新连接后台');
  session.portRetry = window.setTimeout(() => {
    session.portRetry = null;
    if (!session.rtPort) connectPort();
  }, session.connectWanted ? 50 : 1000);
}

// ── 初始化：连接到 Background ──
export function connectPort(): void {
  if (session.portRetry !== null) { clearTimeout(session.portRetry); session.portRetry = null; }
  clearPanelPing();
  const old = session.rtPort;
  session.rtPort = null;
  try { old?.disconnect(); } catch { /* 已断开 */ }
  const port = chrome.runtime.connect({ name: `ob-recover-panel-${inspectedTabId}` });
  session.rtPort = port;
  port.onMessage.addListener((msg: any) => {
    if (session.rtPort !== port) return;
    if (msg.type === 'debugger-event') {
      if (msg.event.kind === 'status-changed') panelReplied();
      handleDebuggerEvent(msg as DebuggerPanelMessage);
    } else if (msg.type === 'breakpoint-response') {
      bpPending.get(Number(msg.requestId))?.({ ok: !!msg.ok, data: msg.data, error: msg.error });
    } else if (msg.type === 'pong') {
      if (!pendingPing || msg.probe !== pendingPing.id) return;
      if (Date.now() - pendingPing.sent >= IDLE_GAP_MS) { pingPanelPort(); return; }
      panelReplied();
      // 相同状态不重复派发：心跳不能重做连接初始化，也不能清掉暂停显示。
      if (session.rtStatus === 'connected' && (msg.status === 'disconnected' || msg.status === 'error')) {
        handleDebuggerEvent({ type: 'debugger-event', event: { kind: 'status-changed', status: msg.status } });
      }
    } else if (typeof msg.type === 'string' && (msg.type.startsWith('manual-capture-') || msg.type.startsWith('network-')) && msg.type.endsWith('-response')) {
      session.manualPanel?.handleResponse(msg);
    } else if (typeof msg.type === 'string' && msg.type.startsWith('vm-trace-') && msg.type.endsWith('-response')) {
      session.vmPanel?.handleResponse(msg);
    } else if (msg.type === 'call-record-start-response' || msg.type === 'call-record-add-response' || msg.type === 'call-record-open-response') {
      onCallRecordResponse(msg);
    } else if (msg.type === 'call-record-hooks-response') {
      const g = hooksAsks.get(Number(msg.id));
      hooksAsks.delete(Number(msg.id));
      g?.(msg.data ?? null);
    } else if (msg.type === 'get-source-response' && typeof msg.id === 'number') {
      onScriptSourceResponse(msg);
    }
  });

  port.onDisconnect.addListener(() => panelPortLost(port));

  // 获取当前状态
  try {
    port.postMessage({ type: 'debugger-get-status', tabId: inspectedTabId });
    if (session.connectWanted) port.postMessage({ type: 'debugger-connect', tabId: inspectedTabId });
  } catch {
    // 初次加载期间面板的其他模块还未初始化。
    window.setTimeout(() => panelPortLost(port), 0);
  }
}
/**
 * 2026-12-04 用户：「有时候打开一个网站按 F12 到 OB 面板点连接没反应，过一会重新点击才连接」。实测与读代码找到三处会丢掉这次点击：
 *   ① 面板界面约 0.14 秒就画出来，主脚本原来约 1.9 秒才执行完、挂上按钮的处理（1.7 秒在算常量表，已在 core/crypto-detect.ts 改掉）：
 *      这中间点了要么落空、要么等到执行完才处理，界面没有反应（见 panel-early.ts）；
 *   ② 后台（Service Worker）闲置 30 秒被 Chrome 关掉，面板 1 秒后才重连，这 1 秒里点「连接」只重连、不发连接请求；
 *   ③ 请求发给了正在关闭的后台，没有人答复。
 * 现在：点了立刻显示「连接中...」；请求记着，连接断了重连后补发；3 秒没有答复再发（最多 3 次），仍没有答复就报错并说明怎么办。
 * 面板开着时每 20 秒给后台发一次消息，后台不再因为闲置被关掉。
 * （connectWanted 等三个变量声明在上面第一次调用 connectPort 之前。）
 */
function sendConnect(): void {
  if (!session.rtPort) { connectPort(); return; } // 连上后由 connectPort 补发
  try { session.rtPort.postMessage({ type: 'debugger-connect', tabId: inspectedTabId }); } catch { panelPortLost(session.rtPort); }
}
export function requestConnect(): void {
  if (session.rtStatus === 'connected') return;
  session.connectWanted = true;
  connectAcked = false;
  session.rtStatus = 'connecting';
  updateRtStatusUI();
  rtLog('info', `正在连接 tab ${inspectedTabId}...`);
  sendConnect();
  if (connectTimer !== null) clearTimeout(connectTimer);
  let tries = 0;
  let toldBusy = false;
  const check = (): void => {
    connectTimer = null;
    if (!session.connectWanted) return;
    if (connectAcked) {
      // 后台已经在连：等页面答复，不重发（重发会和正在进行的连接冲突）
      if (!toldBusy) { toldBusy = true; rtLog('warn', '已发出连接，页面还没有答复：页面可能正忙（在执行很长的脚本）。连上后这里会显示「已连接」'); }
      connectTimer = window.setTimeout(check, 5000);
      return;
    }
    if (tries < 3) {
      tries++;
      rtLog('warn', `后台还没有答复，再发一次连接请求（第 ${tries} 次）`);
      sendConnect();
      connectTimer = window.setTimeout(check, 3000);
      return;
    }
    session.connectWanted = false;
    session.rtStatus = 'error';
    updateRtStatusUI();
    rtLog('error', '连接没有成功：后台一直没有答复。请再点一次「连接」；还不行就关掉 DevTools 重新打开');
    setStatus('连接没有成功：后台没有答复，请再点一次「连接」');
  };
  connectTimer = window.setTimeout(check, 3000);
}
/**
 * 2026-12-17 用户：「点到OB这个面板自动连接」。面板这一页第一次点到它时才加载，加载好就连；以后再点到它（devtools.ts 的 onShown），断着的也连上
 */
export function autoConnect(): void {
  if (session.connectOff || session.rtStatus === 'connected' || session.rtStatus === 'connecting') return;
  requestConnect();
}
export const panelHeartbeat = setInterval(pingPanelPort, PING_INTERVAL_MS);

// ── 事件处理 ──
export function handleDebuggerEvent(msg: DebuggerPanelMessage): void {
  const ev = msg.event;

  switch (ev.kind) {
    case 'status-changed': {
      if (session.connectWanted) {
        // 点了「连接」、后台还没开始连：这是（重）连上后台时报来的旧状态，界面保持「连接中...」
        if (ev.status === 'disconnected' && !ev.error) break;
        connectAcked = true;
        if (ev.status !== 'connecting') { session.connectWanted = false; if (connectTimer !== null) { clearTimeout(connectTimer); connectTimer = null; } }
      }
      session.rtStatus = ev.status;
      rtRuntimeEnabled = (ev.status === 'connected');
      if (ev.status === 'disconnected' && ev.error === 'canceled_by_user') session.connectOff = true;
      // 断点下在插件的调试会话里：会话断开，断点也就没了
      if (ev.status !== 'connected' && userBreakpoints.length) { userBreakpoints.length = 0; markBreakpointRows(session.activeScript); }
      if (ev.status === 'connected') sendSkipDebuggerSetting(); else session.evidenceFresh = false;
      updateRtStatusUI();
      if (ev.error) rtLog('error', `状态: ${ev.status} — ${ev.error}`);
      else          rtLog('info', `状态: ${ev.status}`);
      break;
    }

    case 'paused': {
      session.rtIsPaused = true;
      rtHitBreakpoints = Array.isArray(ev.info?.hitBreakpoints) ? ev.info.hitBreakpoints : [];
      session.rtPausedScriptId = ev.info?.callFrames?.[0]?.location?.scriptId ?? null;
      session.rtPauseInfo = ev.info ?? null;
      if (callRec.active || callRec.starting) updateCallRecBar();
      if (Array.isArray(ev.info?.callFrames)) {
        pauseTrail.push({ time: Date.now(), frames: ev.info.callFrames.slice(0, 16).map((f: any) => ({ scriptId: String(f.location?.scriptId ?? ''), lineNumber: f.location?.lineNumber ?? 0, columnNumber: f.location?.columnNumber ?? 0 })) });
        if (pauseTrail.length > 300) pauseTrail.splice(0, pauseTrail.length - 300);
      }
      pauseLog('event: paused');
      session.pauseSeq++;
      updateRtPauseUI(ev.info);
      // 2026-12-05 用户：「第二个断点过了好一会才有紫色高亮」。收到暂停就先标出断点行、跳过去；分析完、右栏重算之后会再标一次
      { const top = ev.info?.callFrames?.[0]; if (top?.location?.scriptId) carryOn(String(top.location.scriptId));
        if (top?.location?.scriptId) revealPause({ scriptId: String(top.location.scriptId), location: { lineNumber: top.location.lineNumber ?? 0, columnNumber: top.location.columnNumber ?? 0 } }, true);
        const live = top && discoveredScripts.get(String(top.location?.scriptId ?? '')), sc = session.activeScript;
        if (live?.source && sc && isPauseScript(sc)) viewForPause(sc, { scriptId: live.scriptId, source: live.source, url: live.url, startLine: live.startLine, startColumn: live.startColumn }); }
      session.manualPanel?.onPaused(ev.info);
      selEvalPauseChanged();
      break;
    }

    case 'resumed': {
      pauseLog('event: resumed');
      session.rtIsPaused = false;
      rtHitBreakpoints = [];
      session.rtPausedScriptId = null;
      session.rtPauseInfo = null;
      if (callRec.active || callRec.starting) updateCallRecBar();
      rtPauseEl.textContent = '运行中';
      rtPauseEl.className = 'rt-value rt-badge running';
      rtScriptIdEl.textContent = '—';
      rtFunctionEl.textContent = '—';
      rtLocationEl.textContent = '—';
      btnRtResume.disabled = true;
      btnRtResume.hidden = true;
      updateRtStatusUI();
      rtLog('event', '▶ 执行已恢复');
      session.manualPanel?.onResumed();
      selEvalPauseChanged();
      // 停下时还没执行到的赋值，继续以后才有值
      setTimeout(() => recheckAliasPairs(false), 300);
      break;
    }

    case 'call-finished': {
      session.manualPanel?.onCallFinished(ev.id, ev.outcome);
      break;
    }

    case 'script-parsed': {
      noteScriptParsed(ev.info);
      const url = ev.info.url ? ev.info.url.split('/').pop() || ev.info.url : '(inline)';
      rtLog('event', `脚本已解析: [${ev.info.scriptId}] ${url}`);
      break;
    }

    case 'context-created': {
      rtRuntimeEnabled = true;
      rtRuntimeEl.textContent = '已启用';
      rtRuntimeEl.className = 'rt-value rt-badge enabled';
      rtLog('event', `执行上下文已创建: ${ev.context?.origin || ''}`);
      break;
    }

    case 'log': {
      rtLog(ev.level, ev.message);
      break;
    }

    case 'antidebug-anonymous': {
      // 2026-12-04（mashangpa 第 8 题）：第一次就提示，不等到风暴（定时器每秒一次的达不到风暴的门槛，但 DevTools 每秒都会停一下）
      rtLog('warn', '页面在用 Function / eval 生成的匿名脚本执行 debugger（反调试）。插件每次停一下立刻继续，定时出现的会按内容设为不再暂停；要完全不停，请在 DevTools 设置 → 忽略列表 → 勾选「来自 eval 或控制台的匿名脚本」');
      const banner = document.getElementById('antidebug-banner');
      if (banner && !antidebugBannerClosed) banner.hidden = false;
      break;
    }

    case 'antidebug-hold': {
      // 2026-12-06 jianyu360：风暴停不下来，后台没有再让页面继续（见 cdp-client.ts 的 HOLD_COUNT）。显示怎么办，和一个继续的按钮
      const hold = document.getElementById('antidebug-hold');
      const cnt = document.getElementById('antidebug-hold-count');
      if (cnt) cnt.textContent = ev.seconds + ' 秒内 ' + ev.count + ' 次' + (ev.recursion ? '，是递归生成的' : '');
      if (hold) hold.hidden = false;
      const banner = document.getElementById('antidebug-banner');
      if (banner) banner.hidden = true;
      break;
    }

    case 'antidebug-released': {
      const hold = document.getElementById('antidebug-hold');
      if (hold) hold.hidden = true;
      break;
    }

    case 'script-flood': {
      // 2026-12-18 用户（datasearch.nmpa.gov.cn）：「停收」。插件这个会话的 Debugger 关了，下的断点随它没了；刷新、跳转后重新打开（见 page-reset）
      rtLog('warn', '主页面 ' + ev.seconds + ' 秒内新建了 ' + ev.count + ' 段很短的匿名脚本（反调试），插件停收了脚本通知；刷新页面后重新开始');
      const flood = document.getElementById('script-flood');
      if (flood) flood.hidden = false;
      for (const id of ['antidebug-banner', 'antidebug-hold']) { const b = document.getElementById(id); if (b) b.hidden = true; }
      if (userBreakpoints.length) { userBreakpoints.length = 0; markBreakpointRows(session.activeScript); }
      break;
    }

    case 'antidebug-storm': {
      // 2026-12-01：反调试风暴。插件已忽略匿名脚本，DevTools 那边要用户勾选一次（扩展改不了 DevTools 的设置）
      rtLog('warn', `页面在 ${ev.seconds} 秒内 ${ev.count} 次执行匿名脚本里的 debugger（反调试）。请在 DevTools 设置 → 忽略列表 → 勾选「来自 eval 或控制台的匿名脚本」，然后刷新页面`);
      const banner = document.getElementById('antidebug-banner');
      if (banner) banner.hidden = false;
      break;
    }

    case 'script-discovered': {
      // Phase 2: 新脚本已获取源码
      handleScriptDiscovered(ev.script);
      break;
    }

    case 'network-request': {
      onNetworkRequest(ev.request);
      break;
    }

    case 'network-request-extra': {
      onRequestCookies(ev.requestId, ev.cookies, ev.httpOnly, ev.headers, ev.httpOnlyAt);
      break;
    }

    case 'network-response': {
      // 2026-12-03 路线第 8 项：返回头到了，记下状态码与类型（重定向时同一个 requestId 有几次：返回头是最后那一次的）
      const r = [...requests].reverse().find((x) => x.requestId === ev.requestId);
      if (r) {
        const was = reqCatOf(r);
        r.status = ev.status; r.mimeType = ev.mimeType;
        if (ev.cached) r.cached = true;
        // 返回的是 WebAssembly 模块：类型变成 Wasm，列表按勾选的类型重画
        if (reqCatOf(r) !== was) { reqRowOf.delete(r); scheduleRequests(); }
      }
      break;
    }

    case 'network-set-cookie': {
      onSetCookie(ev);
      break;
    }

    case 'network-document-html': {
      // 只读一遍 HTML，「瑞数」一节每次显示都用这一份（直接返回 200 的业务页面可能很长，用到时才读）
      let facts: ChallengeFacts | null = null;
      const page: ChallengePage = { requestId: ev.requestId, url: ev.url, status: ev.status, html: ev.html, ...(ev.truncated ? { truncated: true } : {}), get facts() { return (facts ??= challengeFacts(ev.html, ev.url)); }, at: Date.now(), round: ev.round ?? null, ...(ev.river ? { river: true } : {}), ...(ev.prev ? { prev: ev.prev } : {}) };
      const keep = (m: Map<string, ChallengePage>, max: number): void => { m.delete(ev.requestId); m.set(ev.requestId, page); while (m.size > max) m.delete(m.keys().next().value as string); };
      if (ev.status !== 200) keep(challengePages, 8);
      if (ev.river || ev.status === 412) keep(riverPages, 24);
      // 挑战页之后重新打开的文档、瑞数的页面要列出来（listedOne）。看过 HTML 才认得出，这一行可能已经有了：补上标签
      if (ev.river) for (const x of requests) {
        const row = x.requestId === ev.requestId && riverDoc(x) ? reqRowOf.get(x) : undefined;
        if (row && !row.querySelector('.river') && !challengeBefore(x)) row.querySelector('.req-url')?.before(riverTag());
      }
      scheduleRequests();
      break;
    }

    case 'round-stage2-start':
    case 'round-stage2-doc':
    case 'round-stage2-script':
    case 'round-stage2-request':
    case 'round-stage2-sample': {
      onRoundStage2(ev);
      // 第一页接着重新打开了：列表改成列重新打开的那一次
      if (ev.kind === 'round-stage2-start' || ev.kind === 'round-stage2-doc') scheduleRequests();
      break;
    }

    case 'round-page-script':
    case 'round-page-request':
    case 'round-page-sample': {
      onRoundPage(ev);
      break;
    }

    case 'network-challenge-script': {
      challengeScripts.delete(ev.url);
      challengeScripts.set(ev.url, { url: ev.url, documentURL: ev.documentURL, status: ev.status, source: ev.source, ...(ev.truncated ? { truncated: true } : {}), at: Date.now() });
      while (challengeScripts.size > 8) challengeScripts.delete(challengeScripts.keys().next().value as string);
      // 2026-12-07 指令 B：按「这一次加载 + 地址」再留一份，导出这一轮时和挑战页按 loaderId 配对（同一个地址的后一轮不会顶掉前一轮）
      if (ev.loaderId) {
        roundBundles.set(ev.loaderId + '|' + ev.url, { url: ev.url, loaderId: ev.loaderId, source: ev.source, ...(ev.truncated ? { truncated: true } : {}) });
        while (roundBundles.size > 32) roundBundles.delete(roundBundles.keys().next().value as string);
      }
      listChallengeScripts();
      break;
    }

    case 'page-reset': {
      // 停收脚本通知的，页面换了就重新收（cdp-client.ts 的 resumeScriptNotices）；断开了也不再显示
      { const flood = document.getElementById('script-flood'); if (flood) flood.hidden = true; }
      handlePageReset(ev.reason);
      break;
    }

    case 'manual-capture': {
      session.manualPanel?.onRecord(ev.record);
      break;
    }

    // 2026-12-04 路线第 6 项：虚拟机记录
    case 'vm-trace-rows':
    case 'vm-trace-need-reader':
    case 'vm-trace-stopped': {
      session.vmPanel?.onEvent(ev);
      break;
    }

    // 2026-12-05 记录加密调用
    case 'call-record-rows':
    case 'call-record-found':
    case 'call-record-muted':
    case 'call-record-climbed':
    case 'call-record-stopped': {
      onCallRecordEvent(ev);
      break;
    }

    // 2026-12-04 路线第 7 项：页面编译了一个 WASM 模块
    case 'wasm-module': {
      void session.wasmPanel?.onModule(ev);
      break;
    }
  }
}
function updateRtStatusUI(): void {
  const isConnected = session.rtStatus === 'connected';
  btnRtConnect.disabled    = isConnected || session.rtStatus === 'connecting';
  btnRtDisconnect.disabled = !isConnected;
  // 工具栏只显示当前能用的那个：未连接时「连接」，已连接时「断开」
  btnRtConnect.hidden    = isConnected;
  btnRtDisconnect.hidden = !isConnected;

  if (isConnected) {
    rtRuntimeEl.textContent = '已启用';
    rtRuntimeEl.className   = 'rt-value rt-badge enabled';
  } else {
    rtRuntimeEl.textContent = '—';
    rtRuntimeEl.className   = 'rt-value rt-badge';
    session.rtIsPaused = false;
    session.rtPauseInfo = null;
    updateCallRecBar();
    session.manualPanel?.onResumed();
    rtPauseEl.textContent = '—';
    rtPauseEl.className = 'rt-value rt-badge';
    btnRtResume.disabled = true;
    btnRtResume.hidden = true;
  }
  renderRtPill();
}
/** 工具栏的调试器状态标签：未连接 / 连接中 / 已连接 / 已暂停 合成一个 */
function renderRtPill(): void {
  const pill = document.getElementById('btn-rt-details');
  if (!pill) return;
  const labels = { disconnected: '未连接', connecting: '连接中...', connected: '已连接', error: '错误', paused: '已暂停' };
  const notice = session.rtStatus === 'connected' ? session.linkNotice : null;
  const paused = !notice && session.rtStatus === 'connected' && session.rtIsPaused;
  const state = notice === 'silent' ? 'error' : notice === 'checking' ? 'connecting' : paused ? 'paused' : session.rtStatus;
  pill.dataset.state = state;
  rtDebuggerEl.textContent = notice === 'silent' ? '后台无响应' : notice === 'checking' ? '正在确认连接' : labels[state];
  rtDebuggerEl.className = `rt-value rt-badge ${state}`;
  pill.title = (paused ? rtPauseEl.textContent : rtDebuggerEl.textContent) + '（点击展开详情：Script ID / 函数 / 位置 / 日志）';
}
function updateRtPauseUI(info: DebuggerPausedInfo): void {
  rtPauseEl.textContent = `已暂停 (${info.reason})`;
  rtPauseEl.className = 'rt-value rt-badge paused';

  const topFrame = info.callFrames[0];
  if (topFrame) {
    rtScriptIdEl.textContent = topFrame.location.scriptId || '—';
    rtFunctionEl.textContent = topFrame.functionName || '(anonymous)';
    rtLocationEl.textContent =
      `L${(topFrame.location.lineNumber + 1)}:C${topFrame.location.columnNumber}`;
  }

  btnRtResume.disabled = false;
  btnRtResume.hidden = false;
  renderRtPill();

  // 打印调用栈
  rtLog('paused', `⏸ 已暂停 (${info.reason})`);
  info.callFrames.forEach((cf, i) => {
    const fn = cf.functionName || '(anonymous)';
    const loc = `L${cf.location.lineNumber + 1}:C${cf.location.columnNumber}`;
    const url = cf.url ? cf.url.split('/').pop() || cf.url : `script:${cf.location.scriptId}`;
    rtLog('info', `  ${i === 0 ? '▶' : ' '} ${fn} @ ${url} ${loc}`);
  });
}
