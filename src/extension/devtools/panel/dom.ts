/**
 * 面板页面上的元素，和面板自己的几个固定参数
 */

// DOM
export const scriptListEl = document.getElementById('script-list') as HTMLUListElement;
export const scriptCountEl = document.getElementById('script-count') as HTMLSpanElement;
export const scriptSearchEl = document.getElementById('script-search') as HTMLInputElement | null;
export const btnRecover = document.getElementById('btn-recover') as HTMLButtonElement;
export const btnCopyOriginal = document.getElementById('btn-copy-original') as HTMLButtonElement;
export const btnCopyRecovered = document.getElementById('btn-copy-recovered') as HTMLButtonElement;
export const statusEl = document.getElementById('status') as HTMLSpanElement;
export const codeOriginal = document.getElementById('code-original') as HTMLPreElement;
export const codeRecovered = document.getElementById('code-recovered') as HTMLPreElement;
export const statsOriginal = document.getElementById('stats-original') as HTMLSpanElement;
export const statsRecovered = document.getElementById('stats-recovered') as HTMLSpanElement;
export const transformCountEl = document.getElementById('transform-count') as HTMLSpanElement;
export const transformListEl = document.getElementById('transform-list') as HTMLDivElement;
export const btnClearSite = document.getElementById('btn-clear-site-cache') as HTMLButtonElement | null;
export const clearSiteMsg = document.getElementById('clear-site-cache-msg') as HTMLElement | null;
export const readableBox = document.getElementById('opt-readable-names') as HTMLInputElement | null;
export const reportQueryEl = document.getElementById('report-filter') as HTMLInputElement | null;
export const reportScopeEl = document.getElementById('report-scope') as HTMLSelectElement | null;
export const reportShownEl = document.getElementById('report-shown') as HTMLElement | null;
export const skipDebuggerBox = document.getElementById('opt-skip-debugger') as HTMLInputElement | null;
export const observedBox = document.getElementById('opt-observed-fields') as HTMLInputElement | null;
export const tipPosSel = document.getElementById('opt-tip-pos') as HTMLSelectElement | null;
export const reqListEl = document.getElementById('req-list') as HTMLDivElement | null;
export const reqDetailEl = document.getElementById('req-detail') as HTMLDivElement | null;
export const reqCountEl = document.getElementById('req-count');
export const reqBadgeEl = document.getElementById('dock-req-badge');
export const reqFilterEl = document.getElementById('req-filter') as HTMLInputElement | null;
export const reqBodyEl = document.getElementById('req-body') as HTMLDivElement | null;
export const reqListColEl = document.getElementById('req-list-col') as HTMLDivElement | null;
export const reqSplitEl = document.getElementById('req-split') as HTMLDivElement | null;
export const reqRailEl = document.getElementById('req-list-rail') as HTMLButtonElement | null;
export const reqRailCountEl = document.getElementById('req-rail-count');
export const formatRespBox = document.getElementById('opt-format-response') as HTMLInputElement | null;
// 侧栏拖拽
export const sidebarEl = document.getElementById('sidebar') as HTMLElement;
export const resizeSidebar = document.getElementById('resize-sidebar') as HTMLElement;
// 面板间拖拽
export const panelOriginal = document.getElementById('panel-original') as HTMLElement;
export const panelRecovered = document.getElementById('panel-recovered') as HTMLElement;
export const resizePanels = document.getElementById('resize-panels') as HTMLElement;
// 转换报告改为底部抽屉（#dock），高度与折叠由 layout.ts 管理

export const contextMenu = document.getElementById('context-menu') as HTMLElement;
export const ctxLocate = document.getElementById('ctx-locate') as HTMLElement;
export const ctxCopy = document.getElementById('ctx-copy') as HTMLElement;
export const ctxToRecovered = document.getElementById('ctx-to-recovered') as HTMLElement;
export const ctxToOriginal = document.getElementById('ctx-to-original') as HTMLElement;
export const ctxBpSet = document.getElementById('ctx-bp-set') as HTMLElement;
export const ctxBpRemove = document.getElementById('ctx-bp-remove') as HTMLElement;
export const ctxCopyPython = document.getElementById('ctx-copy-python') as HTMLElement;
export const ctxCopyFetch = document.getElementById('ctx-copy-fetch') as HTMLElement;
// 2026-12-15 用户：「用以前的」——右键菜单不再有「导出这个函数」；切函数（exportFunctionAt）仍给「导出解密函数」按钮用

export const exportDialog = document.getElementById('export-dialog') as HTMLDivElement;
export const exportTitle = document.getElementById('export-title') as HTMLElement;
export const exportStatus = document.getElementById('export-status') as HTMLDivElement;
export const exportCode = document.getElementById('export-code') as HTMLPreElement;

// ── DOM refs ──
export const rtTabIdEl        = document.getElementById('rt-tab-id')          as HTMLSpanElement;
export const rtDebuggerEl     = document.getElementById('rt-debugger-status')  as HTMLSpanElement;
export const rtRuntimeEl      = document.getElementById('rt-runtime-status')   as HTMLSpanElement;
export const rtPauseEl        = document.getElementById('rt-pause-status')     as HTMLSpanElement;
export const rtScriptIdEl     = document.getElementById('rt-script-id')        as HTMLSpanElement;
export const rtFunctionEl     = document.getElementById('rt-function-name')    as HTMLSpanElement;
export const rtLocationEl     = document.getElementById('rt-location')         as HTMLSpanElement;
export const rtLogEl          = document.getElementById('runtime-log')         as HTMLDivElement;
export const btnRtConnect     = document.getElementById('btn-rt-connect')     as HTMLButtonElement;
export const btnRtDisconnect  = document.getElementById('btn-rt-disconnect')  as HTMLButtonElement;
export const btnRtResume      = document.getElementById('btn-rt-resume')      as HTMLButtonElement;
export const btnRtClear       = document.getElementById('btn-rt-clear')       as HTMLButtonElement;
export const inspectedWindow = chrome.devtools.inspectedWindow;
export const inspectedTabId = inspectedWindow.tabId;
// 调试器状态是后台上一次报告的值；端口活性单独显示。休眠会推迟定时器，醒来后先重新确认。
export const PING_INTERVAL_MS = 20_000;
export const PING_TIMEOUT_MS = 8_000;
export const IDLE_GAP_MS = 2 * PING_INTERVAL_MS + PING_TIMEOUT_MS;
export const decCandidatesEl = document.getElementById('dec-candidates') as HTMLSpanElement;
export const minConfSel = document.getElementById('opt-min-confidence') as HTMLSelectElement | null;
