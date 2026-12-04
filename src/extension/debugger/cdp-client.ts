/**
 * CDP 客户端 - 封装 chrome.debugger API
 * 在 Background Service Worker 中运行
 */
import { isDebuggerStatementAt, muteBreakpointParams } from '../../core/debugger-statement.js';
import type {
  DebuggerConnectionStatus,
  DebuggerPausedInfo,
  ScriptParsedInfo,
  DebuggerPanelMessage,
  NetworkRequestInfo,
  RequestFrame,
} from './types.js';

// ── 全局状态（Service Worker 生命周期内有效）──

const attachedTabs = new Set<number>();
const tabStatus = new Map<number, DebuggerConnectionStatus>();
const eventListeners = new Set<(tabId: number, msg: DebuggerPanelMessage) => void>();

// ── 等待中的 CDP 命令：超时或调试器断开时统一拒绝，避免调用方永久挂起 ──
const SEND_TIMEOUT_MS = 30_000;
interface PendingCommand {
  method: string;
  reject: (e: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}
const pendingCommands = new Map<number, Set<PendingCommand>>();

function rejectPending(tabId: number, reason: string): void {
  const set = pendingCommands.get(tabId);
  if (!set) return;
  pendingCommands.delete(tabId);
  for (const p of set) {
    clearTimeout(p.timer);
    p.reject(new Error(reason + '（' + p.method + ' 未得到回复）'));
  }
  set.clear();
}

// ── 暂停、恢复、页面重置钩子（由 background 注册）──
export interface CaptureHooks {
  /** 返回 true 表示这次暂停已被处理，不再转发给面板 */
  onPaused?: (tabId: number, params: any) => boolean;
  onResumed?: (tabId: number) => void;
  onReset?: (tabId: number, reason: string) => void;
}
let hooks: CaptureHooks = {};
// ── 2026-12-01 无限 debugger：自动跳过页面里的 debugger 语句（见 src/core/debugger-statement.ts）──
/** 每个 tab 是否自动跳过（默认开；面板设置可关） */
const skipDebuggerOff = new Set<number>();
/** 脚本编号 → 哈希、URL、起始行列（判断暂停位置、设「这里不再暂停」断点用）；页面重置、断开时清空 */
const scriptMeta = new Map<number, Map<string, { hash?: string; url: string; startLine: number; startColumn: number }>>();
/** 已设的「这里不再暂停」断点：key → breakpointId */
const mutedDebugger = new Map<number, Map<string, string>>();
/** 最近暂停过的脚本源码（每个 tab 最多 8 段）：你自己的断点再次命中时不用每次重新取源码 */
const pausedSourceCache = new Map<number, Map<string, string>>();
async function pausedSource(tabId: number, scriptId: string): Promise<string> {
  let m = pausedSourceCache.get(tabId);
  const hit = m?.get(scriptId);
  if (hit !== undefined) return hit;
  const src = await getScriptSource(tabId, scriptId);
  if (!src) return src; // 取源码失败不缓存
  if (!m) { m = new Map(); pausedSourceCache.set(tabId, m); }
  m.set(scriptId, src);
  if (m.size > 8) m.delete(m.keys().next().value as string);
  return src;
}
/** 匿名脚本里的 debugger 暂停时刻（判断反调试风暴）；每个 tab 每次页面加载只提示一次 */
const anonDebuggerTimes = new Map<number, number[]>();
const stormNotified = new Set<number>();
/** 3 秒内匿名脚本里的 debugger 暂停到这么多次，就当作反调试风暴提示用户 */
const STORM_COUNT = 10;
const STORM_WINDOW_MS = 3000;
/** 跳过的次数（日志：第 1 次和每 100 次） */
const skippedDebugger = new Map<number, number>();
/** 每次恢复运行加一：判断期间别人（DevTools）已经恢复了，就什么都不做 */
const resumeSeq = new Map<number, number>();
/** 我们自己发的 resume 带来的 resumed 事件不转给面板（面板没收到那次暂停） */
const swallowResumed = new Map<number, number>();

export function setSkipDebuggerStatements(tabId: number, enabled: boolean): void {
  if (enabled) { skipDebuggerOff.delete(tabId); return; }
  skipDebuggerOff.add(tabId);
  // 关掉：撤掉已设的「这里不再暂停」断点，debugger 语句照常暂停
  const m = mutedDebugger.get(tabId);
  mutedDebugger.delete(tabId);
  if (m && attachedTabs.has(tabId)) for (const id of m.values()) void sendCommand(tabId, 'Debugger.removeBreakpoint', { breakpointId: id }).catch(() => undefined);
}

function clearDebuggerSkipState(tabId: number, keepMutes: boolean): void {
  scriptMeta.delete(tabId);
  pausedSourceCache.delete(tabId);
  if (!keepMutes) mutedDebugger.delete(tabId);
  skippedDebugger.delete(tabId);
  swallowResumed.delete(tabId);
  anonDebuggerTimes.delete(tabId);
  stormNotified.delete(tabId);
}

/** 暂停在 debugger 语句上：设「这里不再暂停」并继续运行，返回 true（这次暂停不交给面板）。不是 debugger 语句返回 false */
async function skipIfDebuggerStatement(tabId: number, params: any): Promise<boolean> {
  const top = params?.callFrames?.[0];
  const loc = top?.location;
  if (!loc || !loc.scriptId) return false;
  const seq = resumeSeq.get(tabId) ?? 0;
  const meta = scriptMeta.get(tabId)?.get(loc.scriptId);
  let source = '';
  try { source = await pausedSource(tabId, loc.scriptId); } catch { return false; }
  if (!isDebuggerStatementAt(source, loc.lineNumber ?? 0, loc.columnNumber ?? 0, meta?.startLine ?? 0, meta?.startColumn ?? 0)) return false;
  // 判断期间已经被别人恢复：不再恢复，也不交给面板
  if ((resumeSeq.get(tabId) ?? 0) !== seq) return true;
  // 2026-12-01 jianyu360 本地副本实测（scripts/p47-antidebug-cost-probe.ts）：Function/eval 生成的匿名脚本按哈希设「这里不再暂停」，
  // 遇到递归生成（obfuscator.io 的 debugProtection）时每段新脚本都要套一次断点，页面主线程卡死 60 秒以上；有 URL 的脚本里的 debugger
  // 即使在递归里设也不卡。所以匿名脚本只继续运行、不设断点，短时间内反复出现时提示用户在 DevTools 里忽略匿名脚本
  const anonymous = !meta?.url;
  if (anonymous) {
    const now = Date.now();
    const times = (anonDebuggerTimes.get(tabId) ?? []).filter((x) => now - x < STORM_WINDOW_MS);
    times.push(now);
    anonDebuggerTimes.set(tabId, times);
    if (times.length >= STORM_COUNT && !stormNotified.has(tabId)) {
      stormNotified.add(tabId);
      emit(tabId, { type: 'debugger-event', event: { kind: 'antidebug-storm', count: times.length, seconds: STORM_WINDOW_MS / 1000 } });
    }
  }
  const mute = muteBreakpointParams({ scriptId: loc.scriptId, lineNumber: loc.lineNumber ?? 0, columnNumber: loc.columnNumber ?? 0 }, meta);
  let muted = mutedDebugger.get(tabId);
  if (!muted) { muted = new Map(); mutedDebugger.set(tabId, muted); }
  if (!anonymous && !muted.has(mute.key)) {
    muted.set(mute.key, '');
    try {
      const r = await sendCommand(tabId, mute.method, mute.params);
      if (r && r.breakpointId) muted.set(mute.key, r.breakpointId);
    } catch (err: any) {
      // 同一位置已有断点等：不影响继续运行
      log(tabId, 'warn', '给 debugger 语句设「这里不再暂停」失败：' + (err?.message ?? err));
    }
  }
  const n = (skippedDebugger.get(tabId) ?? 0) + 1;
  skippedDebugger.set(tabId, n);
  if (n === 1 || n % 100 === 0) {
    log(tabId, 'info', anonymous
      ? `已跳过页面里的 debugger 语句 ${n} 次（反调试；Function/eval 生成的匿名脚本 第 ${(loc.lineNumber ?? 0) + 1} 行，直接继续运行）；设置里可关`
      : `已跳过页面里的 debugger 语句 ${n} 次（反调试；${meta?.url} 第 ${(loc.lineNumber ?? 0) + 1} 行）。这个位置以后不再暂停；设置里可关`);
  }
  swallowResumed.set(tabId, (swallowResumed.get(tabId) ?? 0) + 1);
  try {
    await sendCommand(tabId, 'Debugger.resume', {});
  } catch {
    swallowResumed.set(tabId, Math.max(0, (swallowResumed.get(tabId) ?? 1) - 1));
  }
  return true;
}

/** 普通暂停：捕获钩子先处理，不属于它的交给面板 */
function deliverPaused(tabId: number, params: any): void {
  if (hooks.onPaused && hooks.onPaused(tabId, params)) return;
  handlePaused(tabId, params as any);
}

export function setHooks(h: CaptureHooks): void {
  hooks = h;
}

// ── 监听 CDP 事件 ──

/**
 * 一次导航会收到多个「清除」事件，旧实现每个都触发一次页面重置。任务 A 之后页面重置会推进捕获目标的文档代次，
 * 多出的重置会丢掉新文档刚建立的有效绑定。
 *
 * 真实 Chrome 的事件顺序（scripts/p47-reset-order-probe.mjs 实测，记录见 test/acceptance/p47-reset-order-*.json）：
 * 刷新和导航都是 executionContextsCleared ×2 → executionContextCreated(isDefault) → scriptParsed…，
 * 没有 globalObjectCleared；没有脚本的页面就没有 scriptParsed。
 *
 * 因此以「新文档的默认执行上下文出现」为边界：一次重置之后，新的默认上下文出现之前收到的清除事件都属于同一次导航。
 * 不用「之后有没有新脚本」作边界（没有脚本的页面连续导航两次会少算，2026-11-28 Codex 独立复核），
 * 也不按 globalObjectCleared / executionContextsCleared 配对（真实事件流里同一种事件连发两次，会多算）。
 */
const resetAwaitingDocument = new Set<number>();

function pageResetEvent(tabId: number): void {
  if (resetAwaitingDocument.has(tabId)) return;
  resetAwaitingDocument.add(tabId);
  // 「这里不再暂停」断点按哈希、URL 设，刷新后仍然有效（同样内容的脚本）；脚本编号作废
  clearDebuggerSkipState(tabId, true);
  hooks.onReset?.(tabId, 'page navigated or reloaded');
}

chrome.debugger.onEvent.addListener((source, method, params) => {
  const tabId = source.tabId;
  if (tabId === undefined || !attachedTabs.has(tabId)) return;

  if (method === 'Debugger.paused') {
    // 插桩暂停（本插件不设插桩断点，是 DevTools 等其他客户端设的，例如为 source map 布断点）：不是用户的断点，不交给面板，由设它的客户端恢复
    if ((params as any)?.reason === 'instrumentation') return;
    // 2026-12-01 无限 debugger：暂停在页面的 debugger 语句上（不是本插件的断点）→ 这里不再暂停、继续运行，不交给面板
    const p = params as any;
    if (!skipDebuggerOff.has(tabId) && p?.reason === 'other' && !(Array.isArray(p.hitBreakpoints) && p.hitBreakpoints.length)) {
      void skipIfDebuggerStatement(tabId, p).then(
        (skipped) => { if (!skipped && attachedTabs.has(tabId)) deliverPaused(tabId, p); },
        () => { if (attachedTabs.has(tabId)) deliverPaused(tabId, p); },
      );
      return;
    }
    deliverPaused(tabId, p);
  } else if (method === 'Debugger.resumed') {
    resumeSeq.set(tabId, (resumeSeq.get(tabId) ?? 0) + 1);
    const sw = swallowResumed.get(tabId) ?? 0;
    if (sw > 0) { swallowResumed.set(tabId, sw - 1); return; }
    hooks.onResumed?.(tabId);
    emit(tabId, { type: 'debugger-event', event: { kind: 'resumed' } });
  } else if (method === 'Debugger.globalObjectCleared' || method === 'Runtime.executionContextsCleared') {
    pageResetEvent(tabId);
  } else if (method === 'Network.responseReceived') {
    // 2026-12-03 路线第 8 项：返回的状态码与类型（只给页面脚本发出的那几类）
    const p = params as any;
    if (p && p.response && /^(XHR|Fetch|Script|Ping|EventSource|Other)$/.test(String(p.type))) {
      emit(tabId, { type: 'debugger-event', event: { kind: 'network-response', requestId: String(p.requestId), status: Number(p.response.status) || 0, mimeType: String(p.response.mimeType || '') } });
    }
  } else if (method === 'Network.requestWillBeSent') {
    const req = networkRequestOf(params as any);
    if (req) emit(tabId, { type: 'debugger-event', event: { kind: 'network-request', request: req } });
  } else if (method === 'Debugger.scriptParsed') {
    handleScriptParsed(tabId, params as any);
  } else if (method === 'Runtime.executionContextCreated') {
    // 新文档的默认上下文（扩展的隔离世界 isDefault 为 false，不算）
    if ((params as any)?.context?.auxData?.isDefault === true) resetAwaitingDocument.delete(tabId);
    emit(tabId, {
      type: 'debugger-event',
      event: { kind: 'context-created', context: (params as any)?.context },
    });
  }
});

chrome.debugger.onDetach.addListener((source, reason) => {
  const tabId = source.tabId;
  if (tabId === undefined) return;
  
  log(tabId, 'warn', `调试器已断开: ${reason}`);
  hooks.onReset?.(tabId, 'debugger detached: ' + reason);
  attachedTabs.delete(tabId);
  resetAwaitingDocument.delete(tabId);
  clearDebuggerSkipState(tabId, false);
  rejectPending(tabId, '调试器已断开: ' + reason);
  tabStatus.set(tabId, 'disconnected');
  emit(tabId, {
    type: 'debugger-event',
    event: { kind: 'status-changed', status: 'disconnected', error: reason },
  });
});

// ── 公开 API ──

export async function attach(tabId: number): Promise<void> {
  if (attachedTabs.has(tabId)) {
    log(tabId, 'info', '已连接');
    return;
  }

  tabStatus.set(tabId, 'connecting');
  emit(tabId, { type: 'debugger-event', event: { kind: 'status-changed', status: 'connecting' } });

  try {
    await new Promise<void>((resolve, reject) => {
      chrome.debugger.attach({ tabId }, '1.3', () => {
        if (chrome.runtime.lastError) {
          reject(new Error(chrome.runtime.lastError.message));
        } else {
          resolve();
        }
      });
    });

    attachedTabs.add(tabId);
    resetAwaitingDocument.delete(tabId);

    // 启用 Debugger 和 Runtime 域
    await sendCommand(tabId, 'Debugger.enable', {});
    // 2026-12-01 jianyu360：obfuscator.io 的 debugProtection 在页面启动时递归生成几千段 Function("debugger")。
    // V8 只有在所有调试会话都把匿名脚本列入忽略列表时才跳过这些 debugger（几乎不花时间）；本会话先列入，
    // DevTools 那边由用户在设置 → 忽略列表里勾选「来自 eval 或控制台的匿名脚本」（插件提示）。旧版 Chrome 不支持时忽略
    await sendCommand(tabId, 'Debugger.setBlackboxPatterns', { patterns: [], skipAnonymous: true }).catch(() => undefined);
    await sendCommand(tabId, 'Runtime.enable', {});
    // 2026-12-02 路线第 1 项：请求发出时的调用栈（Network.requestWillBeSent 的 initiator.stack），异步调用栈一起带上（Promise、setTimeout 之前的那一段）
    await sendCommand(tabId, 'Debugger.setAsyncCallStackDepth', { maxDepth: 16 }).catch(() => undefined);
    // 2026-12-02 路线第 2 项（字段溯源）：请求正文也要（sign 常在 JSON 正文里），每个最多 64 KB，转给面板时再截到 32 KB
    await sendCommand(tabId, 'Network.enable', { maxPostDataSize: 65536 }).catch(() => undefined);

    tabStatus.set(tabId, 'connected');
    emit(tabId, { type: 'debugger-event', event: { kind: 'status-changed', status: 'connected' } });
    log(tabId, 'info', '已连接');
  } catch (err: any) {
    tabStatus.set(tabId, 'error');
    const message = err.message || '连接失败';
    emit(tabId, {
      type: 'debugger-event',
      event: { kind: 'status-changed', status: 'error', error: message },
    });
    log(tabId, 'error', message);
    throw err;
  }
}

export async function detach(tabId: number): Promise<void> {
  if (!attachedTabs.has(tabId)) return;

  try {
    await new Promise<void>((resolve, reject) => {
      chrome.debugger.detach({ tabId }, () => {
        if (chrome.runtime.lastError) {
          reject(new Error(chrome.runtime.lastError.message));
        } else {
          resolve();
        }
      });
    });

    attachedTabs.delete(tabId);
    clearDebuggerSkipState(tabId, false);
    rejectPending(tabId, '调试器已断开（主动断开）');
    tabStatus.set(tabId, 'disconnected');
    emit(tabId, { type: 'debugger-event', event: { kind: 'status-changed', status: 'disconnected' } });
    log(tabId, 'info', '已断开');
  } catch (err: any) {
    log(tabId, 'error', `断开失败: ${err.message}`);
  }
}

export function getStatus(tabId: number): DebuggerConnectionStatus {
  return tabStatus.get(tabId) || 'disconnected';
}

export function isAttached(tabId: number): boolean {
  return attachedTabs.has(tabId);
}

export async function sendCommand(
  tabId: number,
  method: string,
  params?: Record<string, any>,
  timeoutMs: number = SEND_TIMEOUT_MS,
): Promise<any> {
  return new Promise((resolve, reject) => {
    if (!attachedTabs.has(tabId)) {
      reject(new Error('调试器未连接'));
      return;
    }

    const owner = pendingCommands.get(tabId) ?? new Set<PendingCommand>();
    pendingCommands.set(tabId, owner);
    const entry: PendingCommand = {
      method,
      reject,
      timer: setTimeout(() => {
        owner.delete(entry);
        reject(new Error('CDP command timed out: ' + method + ' (' + timeoutMs + 'ms)'));
      }, timeoutMs),
    };
    owner.add(entry);

    chrome.debugger.sendCommand({ tabId }, method, params || {}, (result) => {
      // 先读取 lastError：即使回复已被忽略，也不留下未检查的 runtime.lastError
      const lastError = chrome.runtime.lastError;
      clearTimeout(entry.timer);
      // 已超时或已因断开被拒绝：迟到的回复直接忽略
      if (!owner.delete(entry)) return;
      if (lastError) {
        reject(new Error(lastError.message));
      } else {
        resolve(result);
      }
    });
  });
}

/**
 * 2026-12-04 路线第 6 项：插件自己的暂停（虚拟机记录）读完后继续运行或单步越过。面板没收到那次暂停，
 * 随之而来的 resumed 事件也不转给面板（与跳过 debugger 语句相同）
 */
export async function sendQuiet(tabId: number, method: 'Debugger.resume' | 'Debugger.stepOver' | 'Debugger.stepOut'): Promise<void> {
  swallowResumed.set(tabId, (swallowResumed.get(tabId) ?? 0) + 1);
  try {
    await sendCommand(tabId, method, {});
  } catch (err) {
    swallowResumed.set(tabId, Math.max(0, (swallowResumed.get(tabId) ?? 1) - 1));
    throw err;
  }
}

export async function resume(tabId: number): Promise<void> {
  try {
    await sendCommand(tabId, 'Debugger.resume', {});
    log(tabId, 'info', '已恢复执行');
  } catch (err: any) {
    log(tabId, 'error', `恢复失败: ${err.message}`);
    throw err;
  }
}

export async function getScriptSource(tabId: number, scriptId: string): Promise<string> {
  try {
    const result = await sendCommand(tabId, 'Debugger.getScriptSource', { scriptId });
    return result.scriptSource || '';
  } catch (err: any) {
    log(tabId, 'error', `获取脚本源码失败: ${err.message}`);
    return '';
  }
}

export function addEventListener(listener: (tabId: number, msg: DebuggerPanelMessage) => void): void {
  eventListeners.add(listener);
}

export function removeEventListener(listener: (tabId: number, msg: DebuggerPanelMessage) => void): void {
  eventListeners.delete(listener);
}

// ── 内部工具 ──

/** 转给面板的请求正文最多这么多个字符 */
const POST_DATA_MAX = 32768;

/**
 * 只转发页面脚本发出的请求：XHR、fetch、sendBeacon，以及脚本插入的 <script>（JSONP）、脚本设置的图片地址（打点）、EventSource。
 * 带方法、地址、类型、发出时的调用栈（含异步之前的部分，最多 40 帧）、请求头与正文（最多 32 KB）。HTML 里直接写的 <script>、<img> 没有调用栈，不列
 */
function networkRequestOf(p: any): NetworkRequestInfo | null {
  if (!p || !p.request) return null;
  const t = String(p.type || '');
  const byScript = !!(p.initiator && p.initiator.type === 'script' && p.initiator.stack);
  if (!(t === 'XHR' || t === 'Fetch' || t === 'Ping' || (byScript && (t === 'Script' || t === 'Image' || t === 'EventSource' || t === 'Other')))) return null;
  const frames: RequestFrame[] = [];
  let st = p.initiator && p.initiator.stack;
  let asyncDesc = '';
  while (st && frames.length < 40) {
    for (const f of st.callFrames || []) {
      if (frames.length >= 40) break;
      frames.push({ functionName: String(f.functionName || ''), scriptId: String(f.scriptId), url: String(f.url || ''), lineNumber: f.lineNumber, columnNumber: f.columnNumber, ...(asyncDesc ? { async: asyncDesc } : {}) });
      asyncDesc = '';
    }
    asyncDesc = st.parent ? String(st.parent.description || '异步') : '';
    st = st.parent;
  }
  // 2026-12-02 路线第 2 项：请求头（页面脚本设的，Cookie 不在这里）与正文，给「请求」页拆字段、查是哪里写的
  const headers = p.request.headers && typeof p.request.headers === 'object' ? Object.entries(p.request.headers as Record<string, unknown>).map(([name, value]) => ({ name, value: String(value) })) : [];
  const body = typeof p.request.postData === 'string' ? p.request.postData : null;
  return {
    requestId: String(p.requestId), method: String(p.request.method || ''), url: String(p.request.url || ''), type: String(p.type), time: typeof p.wallTime === 'number' ? Math.round(p.wallTime * 1000) : Date.now(), frames, headers,
    ...(body !== null ? { postData: body.slice(0, POST_DATA_MAX), ...(body.length > POST_DATA_MAX ? { postDataTruncated: true } : {}) } : p.request.hasPostData ? { postDataTruncated: true } : {}),
  };
}

function emit(tabId: number, msg: DebuggerPanelMessage): void {
  for (const listener of eventListeners) {
    listener(tabId, msg);
  }
}

function log(tabId: number, level: 'info' | 'warn' | 'error', message: string): void {
  emit(tabId, { type: 'debugger-event', event: { kind: 'log', level, message } });
}

function handlePaused(tabId: number, params: any): void {
  const callFrames = params.callFrames || [];
  const reason = params.reason || 'unknown';
  
  const info: DebuggerPausedInfo = {
    reason,
    callFrames: callFrames.map((cf: any) => ({
      callFrameId: cf.callFrameId,
      functionName: cf.functionName || '(anonymous)',
      location: {
        scriptId: cf.location?.scriptId || '',
        lineNumber: cf.location?.lineNumber || 0,
        columnNumber: cf.location?.columnNumber || 0,
      },
      url: cf.url || '',
    })),
  };

  log(tabId, 'info', `已暂停 (${reason})`);
  emit(tabId, { type: 'debugger-event', event: { kind: 'paused', info } });
}

function handleScriptParsed(tabId: number, params: any): void {
  let metas = scriptMeta.get(tabId);
  if (!metas) { metas = new Map(); scriptMeta.set(tabId, metas); }
  metas.set(String(params.scriptId), { ...(params.hash ? { hash: String(params.hash) } : {}), url: params.url || '', startLine: params.startLine || 0, startColumn: params.startColumn || 0 });
  const info: ScriptParsedInfo = {
    scriptId: params.scriptId,
    url: params.url || '',
    startLine: params.startLine || 0,
    startColumn: params.startColumn || 0,
    endLine: params.endLine || 0,
    endColumn: params.endColumn || 0,
    sourceMapURL: params.sourceMapURL,
    ...(typeof params.length === 'number' ? { length: params.length } : {}),
    // 2026-12-02 不下断点也能解码：脚本所在的执行上下文（没有暂停时在这里只读求值），原来没有转过来
    ...(typeof params.executionContextId === 'number' ? { executionContextId: params.executionContextId } : {}),
    ...(params.hash ? { hash: String(params.hash) } : {}),
    ...(params.scriptLanguage ? { scriptLanguage: String(params.scriptLanguage) } : {}),
  };

  emit(tabId, { type: 'debugger-event', event: { kind: 'script-parsed', info } });
}
