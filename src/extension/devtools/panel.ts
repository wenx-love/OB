/**
 * OB-Recover DevTools Panel
 *
 * 脚本捕获：chrome.devtools.network.onRequestFinished
 * 还原引擎：通过 MessageChannel 调用 sandbox iframe 内的 recover()
 * 展示：左侧脚本列表 + 右侧原始/还原双栏对比 + 底部转换报告
 * Phase 2: 自动发现 OB 解码函数（通过 CDP Debugger.scriptParsed）
 *
 * 这里是入口：建好各个模块，把按钮、页面事件按固定的先后接上。功能在 panel/ 里，一个文件一件事；
 * 后面的模块可以用前面的，反过来不行，不许循环引用。几个模块都要改的状态在 panel/session.ts
 */
import { activeBraces, foldState, allSelectedPane, paneSelection, paneLineCount } from './code-reading.js';
import './layout.js';
import { initManualPanel } from './manual-panel.js';
import { initVmPanel } from './vm-panel.js';
import { initWasmPanel } from './wasm-panel.js';
import { buildCallReader } from '../../core/vm-trace.js';
import { getScriptAst } from '../../core/capture-validation.js';
import { lineStartOffsets } from '../../core/generator.js';
import { startDrag } from './drag-shield.js';
import { type WireField } from '../../core/semantic-names.js';
import { setBudgetLog } from './worker-budget.js';
import { btnCopyOriginal, btnCopyRecovered, btnRecover, btnRtClear, btnRtConnect, btnRtDisconnect, btnRtResume, codeOriginal, codeRecovered, contextMenu, ctxBpRemove, ctxBpSet, ctxCopy, ctxCopyFetch, ctxCopyPython, ctxLocate, ctxToOriginal, ctxToRecovered, exportCode, exportDialog, formatRespBox, inspectedTabId, minConfSel, observedBox, panelOriginal, panelRecovered, readableBox, reportScopeEl, reqBodyEl, reqFilterEl, reqListColEl, reqRailEl, reqSplitEl, resizePanels, resizeSidebar, rtLogEl, rtTabIdEl, scriptListEl, scriptSearchEl, sidebarEl, skipDebuggerBox, tipPosSel, transformListEl } from './panel/dom.js';
import { shortUrl } from './panel/text.js';
import { rtLog, setStatus } from './panel/log.js';
import { session } from './panel/session.js';
import { FORMAT_RESP_KEY, bodyBlocks } from './panel/body-block.js';
import { READABLE_KEY, applyScriptFilter, discoveredScripts, navLog, sandboxEl, scriptEmptyEl, scripts, viewLog, listenSandboxReady } from './panel/script-store.js';
import { allCaptures, btnRefreshEl, currentValidationScripts, retiredScriptIds, watchDecoderPane } from './panel/decoder-list.js';
import { OBSERVED_KEY, SKIP_DEBUGGER_KEY, evalEvidenceByUrl, fixedDeclsOf, lineForOffset, nameEvidenceByUrl, observedKeyByUrl, pauseSnaps, semanticPlanFor, sendSkipDebuggerSetting, structuralByUrl, wireRequests, wireAntidebugClose } from './panel/semantic-store.js';
import { callSandbox, listenFormatWorker } from './panel/format-worker.js';
import { openLineInSources, setBreakpointAtLine } from './panel/breakpoints.js';
import { applyReportFilter, renderReportWindow, wireReportScroll, wireReportFilter } from './panel/report.js';
import { clearLocate, openInSources } from './panel/locate.js';
import { TIP_POS_KEY, hideSelTip, selTip, selectionOriginalRange } from './panel/selection.js';
import { constPop, constRow, constValuesByUrl, decorateInline, inlineItemsOfTd } from './panel/inline-values.js';
import { minConfidence, resolveSelectedRuntimeScript, wireConfidenceSelect } from './panel/runtime-script.js';
import { clearPauseRows, pauseDebug, pauseLog, pauseResizeObserver, pendingPauseScroll, trackUserInput } from './panel/pause-rows.js';
import { alignPaneTo, alignToSearch, clearSearch, closeSearchBox, doSearch, navigateSearch, openSearchWithSelection, originsOf, paneAnchor, renderCodeWithLineNumbers, rowOrigin, searchStates, searchedQuery, watchWordSelection, trackOriginalFocus, trackRecoveredFocus } from './panel/code-panes.js';
import { respDone } from './panel/decrypt-sites.js';
import { copyRequestAs, ctxBpLine, ctxBpRemoveMode, ctxPane, handleContextMenu } from './panel/context-menu.js';
import { noteLoadValues, openSearch, recordGlobalValues, recordPauseValues, refreshRestoredView, scheduleSemanticRefresh, validateAndDryRun, viewCache, viewCacheBytes, viewCacheStats } from './panel/restored-view.js';
import { setupResize } from './panel/resize.js';
import { callRec, cryptoCalls, nativeCalls, primCalls, recChannel, recPoints, stopCallRecording } from './panel/recording-store.js';
import { locateInOtherPane, manBack, revealPause, updateBackToPause } from './panel/jump.js';
import { analysisClient, applyVerified, backToPause, bringAnalysisToFront, liveScriptOf, loadScriptsFromCache, pausedScriptListed, refreshDecoderDiscovery, selectPausedScript, wireClearSiteButton } from './panel/script-flow.js';
import { wireFieldsOf } from './panel/field-origin.js';
import { REQ_CATS, REQ_LIST_CLOSED_KEY, REQ_SPLIT_KEY, REQ_TYPES_KEY, type ReqCat, cookieSetBy, cookieSetters, reqCatOf, reqTypeBoxes, reqTypes, requests, setReqListOpen, syncReqTypeBoxes, updateRequestCounts } from './panel/requests.js';
import { collectCurrentResources, navGate, startScriptCapture } from './panel/page-scripts.js';
import { closeExport, exportFile } from './panel/function-export.js';
import { argStrings, sameUrl, withoutParam } from './panel/native-calls.js';
import { jumpToFunction } from './panel/code-links.js';
import { exportWin, pendingExportNote, pendingRound } from './panel/round-section.js';
import { armSelectionEval, dropStaleSelectionEval } from './panel/hover-value.js';
import { publishRecState } from './panel/call-recording.js';
import { loadSiteRules } from './panel/field-custom.js';
import { clearRequests, renderRequestList, watchRequestPane } from './panel/request-list.js';
import { autoConnect, checkAfterIdle, clearPanelPing, connectPort, connectTimer, panelHeartbeat, removeBreakpointsAtLine, requestConnect } from './panel/debugger-events.js';

setBudgetLog((text) => rtLog('info', text));
scriptEmptyEl.className = 'script-empty';
scriptEmptyEl.textContent = '没有匹配的文件';
scriptEmptyEl.hidden = true;
scriptListEl.after(scriptEmptyEl);
scriptSearchEl?.addEventListener('input', applyScriptFilter);
// 列表在别处增删（抓到新脚本、页面刷新清空、从缓存恢复）：重新按当前的词过滤，数量跟着改
new MutationObserver(() => applyScriptFilter()).observe(scriptListEl, { childList: true });
// 右栏收起的长字符串（tk-long）：点一下展开 / 收起；拖选文字时不切换
codeRecovered.addEventListener('click', (e) => {
  const el = (e.target as Element | null)?.closest?.('.tk-long');
  if (!el || e.button !== 0) return;
  const sel = window.getSelection();
  if (sel && !sel.isCollapsed) return;
  el.classList.toggle('open');
});
sandboxEl.style.display = 'none';
sandboxEl.src = 'sandbox.html';
document.body.appendChild(sandboxEl);
listenSandboxReady();
startScriptCapture();
wireClearSiteButton();
// 只恢复同一文档的缓存。站点上次选中的文件仍由 restoreLastPick 单独记忆。
void navGate.then(async () => {
  const epoch = session.pageLoadId;
  try { if (!scripts.length) await loadScriptsFromCache(); } catch { /* 存储不可用仍补收 */ }
  if (epoch === session.pageLoadId) collectCurrentResources();
});
if (readableBox) readableBox.checked = localStorage.getItem(READABLE_KEY) !== '0';
readableBox?.addEventListener('change', () => {
  localStorage.setItem(READABLE_KEY, readableBox!.checked ? '1' : '0');
  if (session.activeScript && typeof session.activeScript.recovered === 'string') void refreshRestoredView(session.activeScript).catch((e: any) => rtLog('warn', '切换可读名字后重算失败：' + String(e?.message ?? e)));
});
btnRecover.addEventListener('click', async () => {
  if (!session.activeScript) return;
  // 异步期间用户可能切换了脚本：结果只归属发起时的脚本，切走后不渲染到别的脚本上
  const script = session.activeScript;
  btnRecover.disabled = true;
  btnRecover.textContent = '⏳ 处理中...';
  setStatus('正在生成还原视图...');
  const t0 = performance.now();
  try {
    const { view, rt, committed } = await refreshRestoredView(script);
    if (!committed) return;
    const runtimeN = view.runtime.applied.length;
    const head = session.activeScript === script ? '✅ 还原视图' : `✅ ${shortUrl(script.url)} 的还原视图已更新（当前显示的是其他脚本）`;
    setStatus(`${head} (${(performance.now() - t0).toFixed(0)}ms) — 运行时替换 ${runtimeN} 处，静态化简 ${view.changes.length - runtimeN} 处${rt.note ? '；' + rt.note : ''}`);
  } catch (err: any) {
    setStatus(`❌ ${shortUrl(script.url)} 还原失败: ${err.message}`);
    rtLog('warn', '还原失败：' + shortUrl(script.url) + '：' + String(err?.message ?? err));
    if (session.activeScript === script && typeof script.recovered !== 'string') codeRecovered.textContent = `错误:\n${err.message}`;
  } finally {
    btnRecover.disabled = false;
    btnRecover.textContent = '还原';
  }
});

// ── 复制 ──
btnCopyOriginal.addEventListener('click', () => {
  if (session.activeScript) {
    navigator.clipboard.writeText(session.activeScript.source);
    setStatus('✅ 已复制原始代码');
  }
});
btnCopyRecovered.addEventListener('click', async () => {
  if (typeof session.activeScript?.recovered !== 'string') return;
  try {
    await navigator.clipboard.writeText(session.activeScript.recovered);
    setStatus('✅ 已复制还原代码');
  } catch (err) {
    setStatus(`复制还原代码失败：${err instanceof Error ? err.message : String(err)}`);
  }
});
wireReportScroll();
// 报告页从隐藏变成显示、或抽屉改变高度时：按新高度补渲染
new ResizeObserver(() => { session.reportWindowKey = ''; renderReportWindow(); }).observe(transformListEl);
wireReportFilter();
reportScopeEl?.addEventListener('change', () => { transformListEl.scrollTop = 0; applyReportFilter(); });
listenFormatWorker();
// 2026-12-06 jianyu360 实测：停过以后只继续不刷新，页面的进程照样占满 CPU、20 秒涨到 2 GB（页面按耗时发现自己被停过）；勾上设置再刷新才正常
document.getElementById('antidebug-hold-reload')?.addEventListener('click', () => {
  if (!session.rtPort || inspectedTabId === undefined) return;
  try { session.rtPort.postMessage({ type: 'debugger-resume', tabId: inspectedTabId }); } catch { /* 端口断了：刷新照做 */ }
  const hold = document.getElementById('antidebug-hold');
  if (hold) hold.hidden = true;
  setTimeout(() => { try { chrome.devtools.inspectedWindow.reload({}); } catch { /* 不在 DevTools 里（测试页）：没有可刷新的页面 */ } }, 200);
});
document.getElementById('antidebug-hold-resume')?.addEventListener('click', () => {
  if (!session.rtPort || inspectedTabId === undefined) return;
  try { session.rtPort.postMessage({ type: 'debugger-resume', tabId: inspectedTabId }); } catch { /* 端口断了：重新连接后页面会继续 */ }
});
wireAntidebugClose();
if (skipDebuggerBox) skipDebuggerBox.checked = localStorage.getItem(SKIP_DEBUGGER_KEY) !== '0';
skipDebuggerBox?.addEventListener('change', () => {
  localStorage.setItem(SKIP_DEBUGGER_KEY, skipDebuggerBox!.checked ? '1' : '0');
  sendSkipDebuggerSetting();
  rtLog('info', skipDebuggerBox!.checked ? '已打开：自动跳过页面里的 debugger 语句' : '已关闭：页面里的 debugger 语句照常暂停');
});
if (observedBox) observedBox.checked = localStorage.getItem(OBSERVED_KEY) !== '0';
observedBox?.addEventListener('change', () => {
  localStorage.setItem(OBSERVED_KEY, observedBox!.checked ? '1' : '0');
  observedKeyByUrl.clear();
  if (session.activeScript && typeof session.activeScript.recovered === 'string') void refreshRestoredView(session.activeScript).catch((e: any) => rtLog('warn', '切换字段值替换后重算失败：' + String(e?.message ?? e)));
});
constPop.className = 'const-full';
constPop.hidden = true;
document.body.appendChild(constPop);
constPop.addEventListener('mousedown', (e) => e.stopPropagation());
document.addEventListener('mousedown', () => { constPop.hidden = true; });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') constPop.hidden = true; });
for (const pre of [codeOriginal, codeRecovered]) {
  // 按在黄色说明上不移动光标、不开始选中
  pre.addEventListener('mousedown', (e: MouseEvent) => { if ((e.target as Element | null)?.closest?.('.inl')) e.preventDefault(); });
  pre.addEventListener('click', (e: MouseEvent) => {
    const mk = (e.target as Element | null)?.closest?.('.inl') as HTMLElement | null;
    const td = mk?.closest('td.line-code');
    const list = td ? inlineItemsOfTd.get(td) : undefined;
    if (!mk || !td || !list || !list.length) return;
    const place = (): void => {
      const rr = mk.getBoundingClientRect();
      const w = Math.min(window.innerWidth - 16, 640);
      constPop.style.maxWidth = w + 'px';
      const ph = constPop.getBoundingClientRect().height;
      constPop.style.left = Math.max(8, Math.min(rr.left, window.innerWidth - w - 8)) + 'px';
      // 默认在这一行下面展开，下面放不下再放上面
      constPop.style.top = (rr.bottom + 4 + ph > window.innerHeight - 8 ? Math.max(8, rr.top - ph - 4) : rr.bottom + 4) + 'px';
    };
    // 取到完整写法后内容变高：重新摆放（弹框还开着时）
    constPop.replaceChildren(...list.map((c) => constRow(c, () => { if (!constPop.hidden) place(); })));
    constPop.hidden = false;
    place();
  });
}
selTip.className = 'sel-eval-tip';
selTip.hidden = true;
document.body.appendChild(selTip);
if (tipPosSel) tipPosSel.value = localStorage.getItem(TIP_POS_KEY) || 'above';
tipPosSel?.addEventListener('change', () => localStorage.setItem(TIP_POS_KEY, tipPosSel!.value));
armSelectionEval();
// 点提示框外面：关掉（点在提示框里不关，好选中文字、点按钮）
document.addEventListener('mousedown', (e) => { if (!selTip.hidden && !selTip.contains(e.target as Node)) hideSelTip(); }, true);
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') hideSelTip(); });
dropStaleSelectionEval();
// 在代码栏里按下鼠标：清掉这一栏的定位高亮
for (const pre of [codeOriginal, codeRecovered]) {
  pre.addEventListener('mousedown', () => { pre.querySelectorAll('tr.code-row.jump-line').forEach((r) => r.classList.remove('jump-line')); clearLocate(pre); });
}
// 点下方的「手动断点」标签：断点暂停着就回到断点位置
document.querySelector(".dock-tab[data-pane='manual']")?.addEventListener('click', () => { backToPause(); });
manBack.className = 'btn btn-sm man-back';
manBack.textContent = '⏸ 回到断点';
manBack.title = '两栏回到断点所在的行';
manBack.hidden = true;
manBack.addEventListener('click', () => { backToPause(); });
// 2026-12-04：停靠按钮（btn-dock-side）紧挨着展开收起按钮，「回到断点」放在它们前面
(document.getElementById('btn-dock-side') ?? document.getElementById('btn-dock-toggle'))?.before(manBack);
{
  const saved = Number(localStorage.getItem(REQ_SPLIT_KEY));
  if (reqListColEl && Number.isFinite(saved) && saved >= 160) reqListColEl.style.width = saved + 'px';
}
reqSplitEl?.addEventListener('mousedown', (e: MouseEvent) => {
  if (e.button !== 0 || !reqBodyEl || !reqListColEl) return;
  e.preventDefault();
  // 2026-12-06 用户：「请求这里拖动两栏宽度会卡拖动不了」。原来每次鼠标移动都改左栏宽度（右边的详情整个重新排版），
  // 开始、结束时还改 body 的 user-select（两个代码栏十几万个元素重算样式）。改成和其它分隔条一样：拖动时只移动参考线，松手时才改宽度（drag-shield.ts）
  const box = reqBodyEl.getBoundingClientRect();
  const max = Math.max(160, reqBodyEl.clientWidth - 200);
  const widthAt = (ev: MouseEvent): number => Math.round(Math.min(max, Math.max(160, ev.clientX - box.left)));
  reqSplitEl!.classList.add('dragging');
  startDrag(e, {
    cursor: 'col-resize',
    axis: 'x',
    guideAt: (ev) => box.left + widthAt(ev),
    commit: (ev) => {
      reqListColEl!.style.width = widthAt(ev) + 'px';
      localStorage.setItem(REQ_SPLIT_KEY, String(widthAt(ev)));
    },
    onEnd: () => reqSplitEl!.classList.remove('dragging'),
  });
});
setReqListOpen(localStorage.getItem(REQ_LIST_CLOSED_KEY) !== '1');
document.getElementById('btn-req-collapse')?.addEventListener('click', () => { setReqListOpen(false); localStorage.setItem(REQ_LIST_CLOSED_KEY, '1'); });
reqRailEl?.addEventListener('click', () => { setReqListOpen(true); localStorage.removeItem(REQ_LIST_CLOSED_KEY); });
syncReqTypeBoxes();
for (const b of reqTypeBoxes) {
  b.addEventListener('change', () => {
    const k = b.dataset.reqType as ReqCat | 'all';
    if (k === 'all') { reqTypes.clear(); if (b.checked) for (const c of REQ_CATS) reqTypes.add(c.key); }
    else if (b.checked) reqTypes.add(k); else reqTypes.delete(k);
    localStorage.setItem(REQ_TYPES_KEY, JSON.stringify([...reqTypes]));
    syncReqTypeBoxes();
    updateRequestCounts();
    renderRequestList();
  });
}
watchRequestPane();
reqFilterEl?.addEventListener('input', () => renderRequestList());
// 2026-12-05 用户：「点击请求这两个字清空请求」。列表上面的标题「请求 (N)」点一下：清空已经记下的请求和右边的详情；之后页面发出的请求照常记录
document.getElementById('req-title')?.addEventListener('click', () => {
  const n = requests.length;
  if (n === 0) return;
  clearRequests();
  updateRequestCounts();
  renderRequestList();
  rtLog('info', '已清空请求列表（' + n + ' 个）；之后页面发出的请求照常记录');
});
recChannel?.addEventListener('message', (e: MessageEvent) => {
  const d = e.data as { type?: string; tabId?: number } | null;
  if (!d || d.tabId !== chrome.devtools.inspectedWindow.tabId) return;
  if (d.type === 'ob-rec-hello') publishRecState();
  else if (d.type === 'ob-rec-resume') { if (session.rtPort && session.rtIsPaused) session.rtPort.postMessage({ type: 'debugger-resume', tabId: chrome.devtools.inspectedWindow.tabId }); }
  else if (d.type === 'ob-rec-stop') { if (callRec.active) stopCallRecording(); }
});
// 种子 Cookie 的值只交给这里打开的那个导出窗口。窗口（重新）加载完来要：有这一轮就给，没有就告诉它（正在整理/拼不成的原因）
window.addEventListener('message', (e: MessageEvent) => {
  if (e.origin !== location.origin || (e.data as { type?: string })?.type !== 'ob-ruishu-export-ready' || !exportWin || e.source !== exportWin) return;
  exportWin.postMessage(pendingRound ? { type: 'ob-ruishu-export-round', round: pendingRound }
    : { type: 'ob-ruishu-export-none', why: pendingExportNote || '面板里没有要导出的一轮：在「瑞数」一节再点一次「导出这一轮」' }, location.origin);
});
loadSiteRules();
if (formatRespBox) formatRespBox.checked = localStorage.getItem(FORMAT_RESP_KEY) !== '0';
formatRespBox?.addEventListener('change', () => {
  localStorage.setItem(FORMAT_RESP_KEY, formatRespBox!.checked ? '1' : '0');
  for (const b of [...bodyBlocks]) { if (b.el.isConnected) b.render(); else bodyBlocks.delete(b); }
});
// 改了「返回内容格式化」：留着的块不在页面上，不会跟着重画，不留了
formatRespBox?.addEventListener('change', () => respDone.clear());
pauseResizeObserver.observe(codeOriginal);
pauseResizeObserver.observe(codeRecovered);
trackUserInput();
watchWordSelection();
(globalThis as any).__obAlignToSearch = alignToSearch;
// layout.ts 在单栏切换前后调用（同步开启时，切过去的那一栏显示同一段代码）
(globalThis as any).__obPaneAnchor = paneAnchor;
(globalThis as any).__obPaneAlign = (to: HTMLPreElement, a: { origin: number; dy: number }) => alignPaneTo(to, a.origin, a.dy);
// 绑定事件
for (const [id, state] of Object.entries(searchStates)) {
  let timer: any;
  // 输入法组字期间（拼音还没选定）不搜索：每一步都改代码栏、滚动，会和输入法抢主线程，打字断断续续
  state.input.addEventListener('input', (e: Event) => {
    clearTimeout(timer);
    if ((e as InputEvent).isComposing) return;
    // 超过 2 万行的大文件里只输入了 1 个字符时不自动搜索（单个字母有成千上万处匹配，一次要卡几百毫秒到一秒多）；
    // 先清掉上一次的结果，按回车仍会搜
    const v = state.input.value;
    if (v.length === 1 && paneLineCount(state.pre) > 20000) {
      clearSearch(id);
      searchedQuery.delete(id);
      state.countEl.textContent = '';
      return;
    }
    timer = setTimeout(() => doSearch(id), 250);
  });
  state.input.addEventListener('compositionend', () => {
    clearTimeout(timer);
    timer = setTimeout(() => doSearch(id), 250);
  });
  state.input.addEventListener('keydown', (e: KeyboardEvent) => {
    if (e.key === 'Enter') {
      if (e.isComposing) return;
      e.preventDefault();
      clearTimeout(timer);
      if (state.matches.length === 0 || !state.matches[0].isConnected || searchedQuery.get(id) !== state.input.value) doSearch(id);
      else navigateSearch(id, e.shiftKey ? 'prev' : 'next');
    }
    if (e.key === 'Escape') {
      state.input.value = '';
      clearSearch(id);
      state.countEl.textContent = '';
      // Esc 只用来关搜索框：不让它再传给 DevTools（DevTools 会用 Esc 开关控制台抽屉、把焦点带走）
      e.preventDefault();
      e.stopPropagation();
      state.input.blur();
      closeSearchBox(id, true);
    }
  });
}
// 2026-11-29 用户改进 4：搜索之后点一下代码（任何一栏、任何一行），搜索框关闭、高亮清除，与按 Esc 相同（焦点留在点到的代码上）。
// 只看点在代码行上的：拖滚动条、点空白处不算。代码栏自己重新渲染（例如断点后刷新右栏）不关闭，仍按原词重新标出
// 用文档级的捕获监听（不在代码栏上再挂一个 mousedown：实测会让「滚动刚停就单击」的第一次单击丢掉光标）
{
  document.addEventListener('mousedown', (e: MouseEvent) => {
    const row = (e.target as Element | null)?.closest?.('tr.code-row');
    if (e.button !== 0 || !row || !(codeOriginal.contains(row) || codeRecovered.contains(row))) return;
    for (const [id, st] of Object.entries(searchStates)) {
      if (!st.input.closest('.code-panel')?.classList.contains('searching')) continue;
      st.input.value = '';
      clearSearch(id);
      searchedQuery.delete(id);
      st.countEl.textContent = '';
      closeSearchBox(id, false);
    }
  }, true);
}
// 导航按钮
document.querySelectorAll('.search-nav').forEach((btn) => {
  btn.addEventListener('click', () => {
    const target = (btn as HTMLElement).dataset.target!;
    const dir = (btn as HTMLElement).dataset.dir as 'prev' | 'next';
    navigateSearch(target, dir);
  });
});
trackOriginalFocus();
trackRecoveredFocus();
document.addEventListener('keydown', (e: KeyboardEvent) => {
  const isSlash = e.key === '/' && !e.ctrlKey && !e.metaKey && !e.altKey;
  const isFind = (e.ctrlKey || e.metaKey) && (e.key === 'f' || e.key === 'F');
  if (!isSlash && !isFind) return;
  const tag = (e.target as HTMLElement)?.tagName;
  if (isSlash && (tag === 'INPUT' || tag === 'TEXTAREA')) return;
  e.preventDefault();
  if (!openSearchWithSelection()) openSearch();
});
setupResize(resizeSidebar, () => sidebarEl, 'width', 120, 600);
setupResize(resizePanels, () => panelOriginal, 'flex', 100, 2000, panelRecovered);
codeOriginal.addEventListener('contextmenu', handleContextMenu);
codeRecovered.addEventListener('contextmenu', handleContextMenu);
ctxBpSet.addEventListener('click', () => { contextMenu.classList.remove('visible'); void setBreakpointAtLine(ctxPane, ctxBpLine); });
ctxBpRemove.addEventListener('click', () => {
  contextMenu.classList.remove('visible');
  if (ctxBpRemoveMode === 'sources') openLineInSources(ctxPane, ctxBpLine);
  else void removeBreakpointsAtLine(ctxPane, ctxBpLine);
});
ctxCopyPython.addEventListener('click', () => { void copyRequestAs('python'); });
ctxCopyFetch.addEventListener('click', () => { void copyRequestAs('fetch'); });
// 点菜单时不让选区丢掉（复制、定位都要用到选区）
contextMenu.addEventListener('mousedown', (e) => e.preventDefault());
document.addEventListener('click', () => { contextMenu.classList.remove('visible'); });
document.addEventListener('keydown', (e: KeyboardEvent) => { if (e.key === 'Escape') contextMenu.classList.remove('visible'); });
ctxLocate.addEventListener('click', () => {
  contextMenu.classList.remove('visible');
  const pre = ctxPane;
  if (!pre) return;
  const r = selectionOriginalRange(pre);
  if (!r) { setStatus('没能把选中的位置对应到原文'); return; }
  openInSources(r.sc, r.s, r.exact);
});
ctxToRecovered.addEventListener('click', () => {
  contextMenu.classList.remove('visible');
  if (ctxPane === codeOriginal && !ctxToRecovered.classList.contains('disabled')) void locateInOtherPane(codeOriginal);
});
ctxToOriginal.addEventListener('click', () => {
  contextMenu.classList.remove('visible');
  if (ctxPane === codeRecovered) void locateInOtherPane(codeRecovered);
});
document.getElementById('export-close')!.addEventListener('click', closeExport);
exportDialog.addEventListener('mousedown', (e) => { if (e.target === exportDialog) closeExport(); });
document.getElementById('export-copy')!.addEventListener('click', () => {
  if (!exportFile) return;
  void navigator.clipboard.writeText(exportFile.text).then(() => setStatus('已复制导出的文件'), () => {
    const r = document.createRange();
    r.selectNodeContents(exportCode);
    const s = window.getSelection();
    s?.removeAllRanges();
    s?.addRange(r);
    document.execCommand('copy');
    setStatus('已复制导出的文件');
  });
});
document.getElementById('export-download')!.addEventListener('click', () => {
  if (!exportFile) return;
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([exportFile.text], { type: 'text/javascript' }));
  a.download = exportFile.name;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
});
ctxCopy.addEventListener('click', () => {
  contextMenu.classList.remove('visible');
  // 走代码栏自己的复制（按显示的代码文本，不带行号；折叠的部分一并复制）
  document.execCommand('copy');
});
rtTabIdEl.textContent = String(inspectedTabId);
connectPort();
(window as any).__obShown = () => { checkAfterIdle(); autoConnect(); };
window.addEventListener('focus', checkAfterIdle);
document.addEventListener('visibilitychange', checkAfterIdle);
// 面板关闭：终止分析 Worker，拒绝全部在飞行与排队任务
window.addEventListener('unload', () => {
  clearInterval(panelHeartbeat);
  clearPanelPing();
  if (session.portRetry !== null) clearTimeout(session.portRetry);
  if (connectTimer !== null) clearTimeout(connectTimer);
  analysisClient.dispose();
});

// ── 按钮事件 ──
btnRtConnect.addEventListener('click', () => { session.connectOff = false; requestConnect(); });
// 等这个脚本整个执行完再连：现在就调，requestConnect 会用到下面还没初始化的变量（实测抛 ReferenceError，整个面板脚本停在这里）
setTimeout(autoConnect, 0);
btnRtDisconnect.addEventListener('click', () => {
  session.connectOff = true;
  if (!session.rtPort) return;
  session.rtPort.postMessage({ type: 'debugger-disconnect', tabId: inspectedTabId });
});
btnRtResume.addEventListener('click', () => {
  if (!session.rtPort || !session.rtIsPaused) return;
  session.rtPort.postMessage({ type: 'debugger-resume', tabId: inspectedTabId });
});
btnRtClear.addEventListener('click', () => {
  rtLogEl.innerHTML = '';
});
btnRefreshEl.addEventListener('click', () => { void refreshDecoderDiscovery(); });
watchDecoderPane();
if (minConfSel) minConfSel.value = minConfidence;
wireConfidenceSelect();

// ── 2026-12-04 路线第 6 项：「虚拟机」页 ──
session.vmPanel = initVmPanel({
  tabId: inspectedTabId,
  getPort: () => session.rtPort,
  selected: () => {
    const sc = session.activeScript;
    if (!sc) return null;
    const { d, why } = liveScriptOf(sc);
    return { name: shortUrl(sc.url), runtimeId: d ? d.scriptId : null, why, interpreters: (sc as any)._interpreters ?? [], startLine: d?.startLine ?? 0, startColumn: d?.startColumn ?? 0, noView: typeof sc.recovered !== 'string' };
  },
  reader: (req) => {
    const ds = discoveredScripts.get(req.scriptId);
    if (!ds || typeof ds.source !== 'string') return { error: '面板没有这个脚本的源码（脚本 ' + req.scriptId + '）' };
    const sl = ds.startLine ?? 0, scol = ds.startColumn ?? 0;
    const line = req.lineNumber - sl;
    const col = line === 0 ? req.columnNumber - scol : req.columnNumber;
    const starts = lineStartOffsets(ds.source);
    if (line < 0 || line >= starts.length || col < 0) return { error: '位置不在这个脚本里' };
    const { ast } = getScriptAst({ scriptId: ds.scriptId, source: ds.source, url: ds.url, startLine: sl, startColumn: scol });
    if (!ast) return { error: '脚本源码解析不了' };
    const sc: any = scripts.find((x) => x.url === ds.url && x.source === ds.source);
    const r = buildCallReader(ds.source, ast as any, starts[line] + col, sc?._interpreters ?? []);
    return 'error' in r ? r : { expr: r.expr, resultExpr: r.resultExpr, parts: r.parts };
  },
  jump: (loc) => jumpToFunction(loc, true),
  showPane: () => { (document.querySelector('.dock-tab[data-pane="vm"]') as HTMLElement | null)?.click(); },
  log: (level, message) => rtLog(level, message),
  wasmName: (sid) => session.wasmPanel?.shortName(sid) ?? 'wasm#' + sid,
  onWasmRows: () => session.wasmPanel?.refresh(),
});
// 2026-12-04 路线第 7 项：「WASM」页
session.wasmPanel = initWasmPanel({
  calls: (sid) => session.vmPanel?.wasmCalls(sid) ?? [],
  showVmPane: () => { (document.querySelector('.dock-tab[data-pane="vm"]') as HTMLElement | null)?.click(); },
  log: (level, message) => rtLog(level, message),
});
session.manualPanel = initManualPanel({
  tabId: inspectedTabId,
  prioritizeAnalysis: (scriptId) => bringAnalysisToFront(scriptId),
  getPort: () => session.rtPort,
  getScript: (id) => discoveredScripts.get(id),
  isRetired: (id) => retiredScriptIds.has(id),
  getMinConfidence: () => minConfidence,
  log: (level, message) => rtLog(level, message),
  // M 行：验证、预检、位置级替换（脚本身份、源码版本、当前绑定、唯一调用位置的核对都在 applyVerified 里），完成后返回结果说明
  revealPause: (frame) => revealPause(frame),
  clearPause: () => { session.pauseMark = null; updateBackToPause(); pendingPauseScroll.clear(); clearPauseRows(); session.inlinePause = null; session.branchPause = null; decorateInline(); },
  // Phase 6：这次走了哪些分支
  showBranches: (url, info) => { session.branchPause = { url, ...info }; decorateInline(); },
  getConditionTexts: (url) => { const sc: any = scripts.find((x) => x.url === url && (x as any)._conditionTexts); return new Map(Object.entries(sc?._conditionTexts ?? {})); },
  // 第 3 项：断点时为 eval 字符串里的调用查到的值，按脚本 URL 记下，构建还原视图时带上
  setEvalEvidence: (url, list) => { evalEvidenceByUrl.set(url, list); },
  // Phase 5：断点处的变量值，与页面发出的请求对照
  setPauseValues: (url, data) => recordPauseValues(url, data),
  // 定值：断点处读到的值按声明位置记下（整个页面期间保留），只显示还原视图认出的加密相关定值
  setConstValues: (url, list) => {
    let m = constValuesByUrl.get(url);
    if (!m) { m = new Map(); constValuesByUrl.set(url, m); }
    // 新读到某个定值时，重算还原视图把读取处换成值（用户：「定值能直接替换掉吗」；2026-12-01 起包括所有代码证明不变的变量）
    const sc: any = scripts.find((x) => x.url === url && ((x as any)._cryptoConstants || (x as any)._fixedBindings));
    const fixedAt = sc ? fixedDeclsOf(sc) : new Set<number>();
    let fresh = false;
    for (const v of list) {
      if (fixedAt.has(v.declStart) && !v.truncated && m.get(v.declStart)?.value !== v.value) fresh = true;
      if (m.size < 5000 || m.has(v.declStart)) m.set(v.declStart, { value: v.value, kind: v.kind, truncated: v.truncated });
    }
    decorateInline();
    if (fresh) scheduleSemanticRefresh(url);
    if (sc) void noteLoadValues(sc, list).catch((e: any) => rtLog('warn', '跨页面加载比较定值失败：' + String(e?.message ?? e)));
  },
  // 2026-12-04 页面全局变量（Gas = "headers"……）：断点时读到的值，还原视图把读取处换成值
  setGlobalValues: (url, list, gone) => recordGlobalValues(url, list, gone),
  // 断点时两栏行尾显示变量此刻的值
  showPauseValues: (url, info) => {
    session.inlinePause = { url, start: info.start, end: info.end, nested: info.nested, map: new Map(info.values.map((v) => [v.name, v.text])), full: new Map(info.values.map((v) => [v.name, v.full ?? v.text])),
      refs: new Map(info.values.filter((v) => v.objectId && typeof v.pauseId === 'number').map((v) => [v.name, { objectId: v.objectId!, pauseId: v.pauseId! }])) };
    pauseLog('inline values: ' + info.values.length);
    decorateInline();
  },
  // T 行：沙箱预解码在扩展的沙箱页里执行（与被调试页面隔离）
  sandboxDecode: (code) => callSandbox('sandbox-decode', { code }),
  selectPausedScript: (scriptId) => selectPausedScript(scriptId),
  showPausedScript: async (scriptId) => {
    const sc = pausedScriptListed(scriptId);
    if (!sc) return;
    selectPausedScript(scriptId);
    if (typeof sc.recovered === 'string') return;
    try { await refreshRestoredView(sc); } catch (e: any) { rtLog('warn', '生成断点所在脚本的右栏失败：' + String(e?.message ?? e)); }
  },
  autoApply: (scriptId) => applyVerified(scriptId ? pausedScriptListed(scriptId) ?? undefined : undefined),
});
(globalThis as any).__obRecoverPanel = {
  // 2026-12-06：每个 Cookie 名字是哪些返回用 Set-Cookie 设的（cookieSetBy 的全部内容，给核对脚本看）
  setCookieNames: () => Object.fromEntries([...cookieSetters.keys()].map((k) => [k, cookieSetBy(k)])),
  // 列表现在列哪些类型（设置里勾的），每个请求算哪一类
  requestTypes: () => ({ shown: [...reqTypes], cats: requests.map((r) => ({ url: r.url.slice(0, 160), type: r.type, cat: reqCatOf(r), initiator: r.initiatorType ?? '', ...(r.held ? { held: r.held } : {}), ...(r.stops?.length ? { stops: r.stops } : {}) })) }),
  // 记录加密调用：状态与每次调用的概况（只含函数、时间、读用了多久、各有几个值，不含值本身）
  /** 核对用：最新一条地址里有 pat 的请求、它的参数 name，和每次停在 open / fetch 上时各帧的字符串对不对得上（只有是非和长度，没有值） */
  nativeProbe: (pat: string, name: string) => {
    const r = [...requests].reverse().find((x) => x.url.includes(pat));
    if (!r) return null;
    const cut = withoutParam(r.url, name);
    const f = wireFieldsOf(r).find((g) => g.where === 'query' && g.field === name);
    return { reqTime: r.time % 100000, cut: !!cut, rawLen: cut?.raw.length ?? 0, valueLen: f?.value.length ?? 0, rows: nativeCalls.filter((c) => c.what === 'xhr-open' || c.what === 'fetch').map((c) => ({ kind: c.kind, t: c.time % 100000, frames: c.frames.slice(0, 8).map((_, i) => {
      const all = c.args.filter((x) => x.frame === i && x.s !== undefined).map((x) => x.s!);
      const args = argStrings(c, i);
      return { i, n: all.length, args: args.length, name: all.some((x) => x.includes(name + '=')), raw: !!cut && all.some((x) => x.includes(cut.raw)), value: !!f && f.value.length >= 8 && all.some((x) => x.includes(f.value)), bare: !!cut && args.some((x) => sameUrl(x, cut.bare)), path: all.some((x) => x.includes(new URL(r.url).pathname)), lens: all.map((x) => x.length).slice(0, 8) };
    }) })) };
  },
  /** 停在浏览器自带的函数上记到的调用（只有形状：帧数、读到几个字符串、换掉了几个方法、条件里的名字） */
  primCalls: () => primCalls.map((c) => ({ what: c.what, label: c.label, within: c.within, argc: c.argc, strings: c.args.length, paused: c.paused ?? 0 })),
  nativeCalls: () => nativeCalls.map((c) => ({ kind: c.kind, what: c.what, time: c.time, frames: c.frames.length, top: c.frames.slice(0, 4).map((f) => (f.url ? 'url' : 'nourl') + ':' + (f.functionName || '(anon)').length), read: c.read ?? 0, strings: c.args.length, hooked: c.hooked?.length ?? 0, names: c.names ?? [], paused: c.paused ?? 0 })),
  callRecordState: () => ({ ...callRec, trace: recPoints.map((m, i) => ({ i, label: m.label, kind: m.kind, ok: m.ok, depth: m.depth, standard: m.standard ?? null, resolved: m.resolved ?? null, pending: m.pending?.length ?? 0, kids: m.kids, unlisted: m.unlisted, muted: m.muted ?? null })), calls: cryptoCalls.map((c) => ({ seq: c.seq, time: c.time, point: c.point, in: c.in ?? 0, out: c.out ?? 0, label: c.label, kind: c.kind, what: c.what, frames: c.frames.length, read: c.read ?? 0, args: c.args.length, ret: c.ret ? (c.ret.s !== undefined ? 's' + c.ret.s.length : 'h' + (c.ret.h ?? '').length) : null, note: c.note ?? null, paused: c.paused ?? 0 })) }),
  // Phase 5：当前的命名证据与计划（只含字段名、请求、长度与匹配方式，不含原值）
  semanticState: () => ({ snaps: pauseSnaps.length, wire: wireRequests.length, structural: [...structuralByUrl].map(([url, m]) => ({ url, list: [...m.values()] })), evidence: [...nameEvidenceByUrl].map(([url, m]) => ({ url, list: [...m.values()] })), plans: [...nameEvidenceByUrl.keys()].map((url) => ({ url, plan: semanticPlanFor(url) })) }),
  /**
   * 2026-11-30 诊断（用户：真实站点 _0x1c0044 不再改名 requestBody）：断点快照与记下的请求的形状，以及对象字段与请求正文顶层字段是否逐一相等。
   * 只返回变量名、字段名、长度与布尔结果，不返回任何值（真实站点的值不离开面板）。
   */
  /** 2026-12-01 诊断：CDP 发现的脚本摘要（编号、地址、大小、是否动态、分析状态、候选数、看起来是否 OB 混淆；不含源码内容） */
  discovered: () => [...discoveredScripts.values()].map((d) => ({
    scriptId: d.scriptId, url: d.url, size: d.source ? d.source.length : 0, dynamic: d.isDynamic, analyzed: d.analyzed,
    error: d.analysisError ?? null, candidates: d.discoveryResult?.candidates?.length ?? null,
    ob: !!d.source && /_0x[0-9a-f]{4,}\(/.test(d.source.slice(0, 200000)), inList: scripts.some((s) => s.url === d.url && s.source === d.source),
  })),
  /** 验收用：某一栏的选区（paneSelection 的结果摘要） */
  paneSel: (w: string) => { const s2 = paneSelection(w === 'recovered' ? codeRecovered : codeOriginal); return s2 ? { text: s2.text.slice(0, 30), from: s2.from, to: s2.to } : null; },
  semanticDebug: () => {
    const top = (w: { fields: WireField[] }) => new Map(w.fields.filter((f) => (f.where === 'body' || f.where === 'form') && f.path === f.field).map((f) => [f.field, f.value]));
    return {
      snaps: pauseSnaps.map((s) => ({ id: s.id, url: s.url, vars: s.values.map((v) => ({ name: v.name, scope: v.scope, declStart: v.declStart, len: v.value.length, truncated: !!v.truncated, fields: v.fields ? Object.keys(v.fields) : undefined })) })),
      wire: wireRequests.map((w) => ({ label: w.label, fields: w.fields.map((f) => ({ where: f.where, path: f.path, len: f.value.length })) })),
      compare: pauseSnaps.flatMap((s) => s.values.filter((v) => v.fields).flatMap((v) => wireRequests.map((w) => {
        const t = top(w);
        return { snap: s.id, name: v.name, request: w.label, fields: Object.entries(v.fields!).map(([k, x]) => ({ k, inWire: t.has(k), equal: t.get(k) === x, len: x.length, wireLen: t.has(k) ? t.get(k)!.length : null })) };
      }))),
      scalarHits: pauseSnaps.flatMap((s) => s.values.filter((v) => !v.fields && v.value.length >= 8).flatMap((v) => wireRequests.flatMap((w) => w.fields.filter((f) => f.value === v.value).map((f) => ({ snap: s.id, name: v.name, request: w.label, where: f.where, path: f.path }))))),
    };
  },
  /** 还原视图每次重算的记录（诊断用） */
  viewLog: () => viewLog.map((x) => ({ ...x })),
  /** 按参数留着的还原视图：条数、估计字节数、命中 / 没命中 / 参数写不成 JSON 而没复用的次数（只读） */
  viewCacheState: () => ({ entries: viewCache.size, bytes: viewCacheBytes, ...viewCacheStats }),
  /** 断点跳转的诊断记录（只读） */
  getPauseDebug() { return [...pauseDebug]; },
  /** R 行：当前高亮的一对大括号（只读，供验收） */
  activeBraces,
  /** 改进 2：某一栏可折叠 / 已折叠的行（只读，供验收） */
  foldState: (which: 'original' | 'recovered') => foldState(which === 'original' ? codeOriginal : codeRecovered),
  /** 改进 1：处于 Ctrl+A 整栏选中的栏 */
  allSelectedPane,
  /** 定值：当前脚本认出的加密相关定值与已读到的值（只读，供验收） */
  constState: () => { const sc: any = session.activeScript; const m = sc ? constValuesByUrl.get(sc.url) : null; return { consts: sc?._cryptoConstants ?? [], known: (sc?._cryptoConstants ?? []).filter((c: any) => m?.has(c.declStart)).length }; },
  /** 改进 3、5：某一栏里离栏顶 dy 像素处那一行的原文偏移（只读，供验收） */
  rowOriginAt(which: 'original' | 'recovered', dy: number): number {
    const pre = which === 'original' ? codeOriginal : codeRecovered;
    const pr = pre.getBoundingClientRect();
    const row = document.elementsFromPoint(pr.left + Math.min(pr.width / 2, 120), pr.top + dy).map((e) => e.closest('tr.code-row')).find((r) => !!r && pre.contains(r)) as HTMLElement | undefined;
    return row ? rowOrigin(pre, Number(row.dataset.ln)) : -1;
  },
  /** 改进 3、5：另一栏里与原文偏移 origin 对应的行（与对齐用的是同一个映射） */
  mappedOrigin(which: 'original' | 'recovered', origin: number): number {
    const pre = which === 'original' ? codeOriginal : codeRecovered;
    const o = originsOf(pre);
    const i = o ? lineForOffset(o, origin) : -1;
    return i >= 0 ? rowOrigin(pre, i) : -1;
  },
  /** 验收用：按正常流程把一段代码渲染进左栏或右栏（例如把大文件重复到 3 万行测搜索），返回渲染耗时（含排版） */
  renderPaneForTest(which: 'original' | 'recovered', code: string, foldKey?: string): number {
    const pre = which === 'original' ? codeOriginal : codeRecovered;
    const t0 = performance.now();
    renderCodeWithLineNumbers(pre, code, foldKey ? { key: foldKey, origins: lineStartOffsets(code) } : undefined);
    pre.getBoundingClientRect();
    void pre.scrollHeight;
    return Math.round(performance.now() - t0);
  },
  /** 只读：对当前全部观测做一次验证与预检，返回候选数与拒绝原因计数（供验收与排查，不应用任何替换） */
  async dryRunSummary() {
    const scripts = currentValidationScripts();
    const caps = allCaptures();
    const { report, dry } = await validateAndDryRun(caps, scripts);
    const codes: Record<string, number> = {};
    const samples: string[] = [];
    for (const r of dry.rejections) for (const x of r.reasons) { codes[x.code] = (codes[x.code] || 0) + 1; if (samples.length < 8) samples.push(x.code + ': ' + String((r as any).callText ?? '') + ' — ' + x.message); }
    return { captures: caps.length, groups: report.summary.groups, byStatus: report.summary.byStatus, candidates: dry.candidates.length, rejections: dry.rejections.length, codes, samples };
  },
  /** 最近 20 次 onNavigated 的文档身份判定（只读，供验收与排查） */
  getNavigationLog() {
    return navLog.map((e) => ({ ...e }));
  },
  /** 验收用（只读）：当前脚本还原视图的全部转换（种类、原文、替换结果、行列），与转换报告同源、不截断 */
  transforms: () => (session.activeScript?.transforms ?? []).map((t: any) => ({ kind: t.kind ?? '', rule: t.rule ?? '', original: String(t.original), replaced: String(t.replaced), line: t.line, column: t.column })),
  /** 选中的脚本是否已唯一对上当前文档的运行时脚本、静态分析是否完成（验收脚本等它就绪） */
  resolveSelected() {
    const r = resolveSelectedRuntimeScript(session.activeScript);
    return r.kind === 'ok' ? { kind: 'ok', scriptId: r.runtime.scriptId } : r;
  },
};
