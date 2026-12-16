/**
 * CDP 客户端 - 封装 chrome.debugger API
 * 在 Background Service Worker 中运行
 */
import { isDebuggerStatementAt, muteBreakpointParams, shouldMuteAnonymous, stackHasRecursion } from '../../core/debugger-statement.js';
import { FIRST_STATEMENT_URL, OVER_URL, READ_URL } from './call-recorder.js';
import { isWasmFrame } from './wasm-frames.js';
import { setCookieExpiry } from '../../core/value-history.js';
import type { ChallengeRoundMeta, ObservedRequest } from '../../core/ruishu-round.js';
import { STAGE2_MAX_SCRIPTS, STAGE2_MAX_BYTES, STAGE2_WINDOW_MS, STAGE2_CAP_COUNT, STAGE2_CAP_BYTES } from '../../core/round-target.js';
import { parseSetCookie } from '../../core/set-cookie.js';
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
// 2026-12-04（mashangpa 第 8 题）：也管 worker、跨站 iframe——自动连上这些子目标，每个子目标一个会话 sid（主页面的 sid 是 ''）；
// 匿名脚本按内容区分「定时器那种」（隔一会儿又来）与「递归、死循环那种」（紧挨着反复来），前者按内容哈希设「这里不再暂停」
/** 每个 tab 是否自动跳过（默认开；面板设置可关） */
const skipDebuggerOff = new Set<number>();
type ScriptMetaInfo = { hash?: string; url: string; startLine: number; startColumn: number };
/** 主页面：脚本编号 → 哈希、URL、起始行列（判断暂停位置、设「这里不再暂停」断点用）；页面重置、断开时清空 */
const scriptMeta = new Map<number, Map<string, ScriptMetaInfo>>();
/** 子目标（worker、iframe）的脚本：键是 tabId|sid */
const childMeta = new Map<string, Map<string, ScriptMetaInfo>>();
const tk = (tabId: number, sid: string): string => tabId + '|' + sid;
function metaOf(tabId: number, sid: string, scriptId: string): ScriptMetaInfo | undefined {
  return sid ? childMeta.get(tk(tabId, sid))?.get(scriptId) : scriptMeta.get(tabId)?.get(scriptId);
}
/** 主页面里一份脚本内容的哈希（调试器报脚本时给的）；没有的 undefined */
export const scriptHash = (tabId: number, scriptId: string): string | undefined => metaOf(tabId, '', scriptId)?.hash;
/** 已设的「这里不再暂停」断点：key → 断点编号与所在会话 */
const mutedDebugger = new Map<number, Map<string, { id: string; sid: string }>>();
/** 匿名脚本按内容：上次停下的时刻、是否紧挨着反复停过（递归、死循环：不设「不再暂停」）、设过的「不再暂停」、设了以后新建的时刻 */
const anonByHash = new Map<string, { last?: number; storm: boolean; mute?: { key: string; id: string }; parsed: number[] }>();
/** 已确认是 debugger 语句的位置（按内容哈希记：同样内容的脚本再停时不用取源码） */
const debuggerAt = new Set<string>();
/** 子目标会话：tabId → sid → 类型、地址 */
const childSessions = new Map<number, Map<string, { type: string; url: string }>>();
/** 最近暂停过的脚本源码（每个 tab 最多 8 段）：你自己的断点再次命中时不用每次重新取源码 */
const pausedSourceCache = new Map<string, Map<string, string>>();
async function pausedSource(tabId: number, sid: string, scriptId: string): Promise<string> {
  const k = tk(tabId, sid);
  let m = pausedSourceCache.get(k);
  const hit = m?.get(scriptId);
  if (hit !== undefined) return hit;
  let src = '';
  try { src = String((await sendCommand(tabId, 'Debugger.getScriptSource', { scriptId }, SEND_TIMEOUT_MS, sid))?.scriptSource ?? ''); } catch { src = ''; }
  if (!src) return src; // 取源码失败不缓存
  if (!m) { m = new Map(); pausedSourceCache.set(k, m); }
  m.set(scriptId, src);
  if (m.size > 8) m.delete(m.keys().next().value as string);
  return src;
}
/** 匿名脚本里的 debugger 暂停时刻（判断反调试风暴）；每个 tab 每次页面加载只提示一次 */
const anonDebuggerTimes = new Map<number, number[]>();
const stormNotified = new Set<number>();
/** 匿名脚本里的 debugger 第一次停下时就提示（每次页面加载一次）：只有 DevTools 也忽略匿名脚本，它们才完全不停 */
const anonNotified = new Set<number>();
/** 3 秒内匿名脚本里的 debugger 暂停到这么多次，就当作反调试风暴提示用户 */
const STORM_COUNT = 10;
const STORM_WINDOW_MS = 3000;
/**
 * 2026-12-06 用户（jianyu360）：「插件刚刚卡灰屏了，现在点连接显示错误」。实测：页面递归地生成匿名 debugger（每层一段新脚本，定时器隔几秒重来一轮），
 * DevTools 没勾「忽略匿名脚本」时每一层都真的停一下、插件再让它继续——一轮上万次来回，页面的进程 CPU 占满、30 秒从 300 MB 涨到 1 GB，最后整个窗口灰掉。
 * 停一下就继续救不了这种页面：风暴到了这个程度就不再自动继续，让页面停在那一处（停着不占 CPU、不涨内存），告诉用户去勾那一项再继续。
 * 门槛：3 秒内这么多次（调用栈里有递归的更少就算）
 */
const HOLD_COUNT = 40;
const HOLD_COUNT_RECURSION = 20;
/** 因为风暴停着没有自动继续的 tab */
const heldForStorm = new Set<number>();
/** 设了「不再暂停」的匿名脚本 1 秒内又新建超过这么多段（递归、死循环），撤掉它：静音的 debugger 每次都要算一次断点条件，递归里会把页面拖死 */
const MUTED_STORM_PER_SEC = 20;
/** 跳过的次数（日志：第 1 次和每 100 次） */
const skippedDebugger = new Map<number, number>();
/**
 * 现在停着的是第几次暂停（键见 tk）：来一次 Debugger.paused 换一个编号，写在暂停的参数里（obStop）；继续了、换了网页就是 0；后台重启以后还没见过暂停的没有这一项。
 * 插件要放行哪一次、要把哪一次交给面板，都先看它还在不在（stillPaused）。2026-12-16 5d 在 Chrome 159 里核对：换网页时旧网页停着的那一次随它没了，
 * 不报 Debugger.resumed，只报执行环境清空了；这以后才发出去的「继续」落到了新网页的第一次暂停上，用户下的断点停了不到 1 毫秒就自己继续了。
 * 新网页的暂停总在清空的通知之后才到。跨站 iframe 自己换网页时没有这个通知（它的会话没有打开 Runtime），只看有没有继续过、有没有又停过
 */
const stopNow = new Map<string, number>();
let stopCount = 0;
/** 我们自己发的 resume 带来的 resumed 事件不转给面板（面板没收到那次暂停） */
const swallowResumed = new Map<number, number>();

export function setSkipDebuggerStatements(tabId: number, enabled: boolean): void {
  if (enabled) {
    skipDebuggerOff.delete(tabId);
    // 已经连上的 worker、iframe：现在才打开它们的 Debugger
    for (const sid of childSessions.get(tabId)?.keys() ?? []) {
      void sendCommand(tabId, 'Debugger.enable', {}, SEND_TIMEOUT_MS, sid)
        .then(() => sendCommand(tabId, 'Debugger.setBlackboxPatterns', { patterns: [], skipAnonymous: true }, SEND_TIMEOUT_MS, sid))
        .catch(() => undefined);
    }
    return;
  }
  skipDebuggerOff.add(tabId);
  // 关掉：撤掉已设的「这里不再暂停」断点，debugger 语句照常暂停
  const m = mutedDebugger.get(tabId);
  mutedDebugger.delete(tabId);
  if (m && attachedTabs.has(tabId)) for (const b of m.values()) if (b.id) void sendCommand(tabId, 'Debugger.removeBreakpoint', { breakpointId: b.id }, SEND_TIMEOUT_MS, b.sid).catch(() => undefined);
  for (const [k, st] of anonByHash) if (k.startsWith(tabId + '|')) delete st.mute;
}

/** 又停了一次：给它一个编号 */
function markPaused(tabId: number, sid: string, params: any): void {
  stopNow.set(tk(tabId, sid), ++stopCount);
  if (params) params.obStop = stopCount;
}

/** 这一次暂停（stop：暂停参数里的 obStop；没有的只看现在停着没有）还在不在 */
function stillPaused(tabId: number, sid: string, stop?: number): boolean {
  const now = stopNow.get(tk(tabId, sid));
  return now === undefined || (now > 0 && (stop === undefined || stop === now));
}

function clearDebuggerSkipState(tabId: number, keepMutes: boolean): void {
  // 换网页时不删：删了就成了「还没见过暂停的」，旧网页那一次的「继续」又会发出去
  if (!keepMutes) for (const k of [...stopNow.keys()]) if (k.startsWith(tabId + '|')) stopNow.delete(k);
  scriptMeta.delete(tabId);
  for (const k of [...childMeta.keys()]) if (k.startsWith(tabId + '|')) childMeta.delete(k);
  for (const k of [...pausedSourceCache.keys()]) if (k.startsWith(tabId + '|')) pausedSourceCache.delete(k);
  childSessions.delete(tabId);
  if (!keepMutes) {
    mutedDebugger.delete(tabId);
    for (const k of [...anonByHash.keys()]) if (k.startsWith(tabId + '|')) anonByHash.delete(k);
  } else {
    // 「不再暂停」按哈希、URL 设，刷新后仍然有效；子目标的会话没了，它们的断点也没了
    const m = mutedDebugger.get(tabId);
    if (m) for (const [k, b] of [...m]) if (b.sid) m.delete(k);
    for (const [k, st] of anonByHash) if (k.startsWith(tabId + '|')) { st.last = undefined; st.parsed = []; if (k.slice(String(tabId).length + 1).split('|')[0] !== '') anonByHash.delete(k); }
  }
  skippedDebugger.delete(tabId);
  swallowResumed.delete(tabId);
  anonDebuggerTimes.delete(tabId);
  stormNotified.delete(tabId);
  anonNotified.delete(tabId);
  heldForStorm.delete(tabId);
  reqMeta.delete(tabId);
}

/** 新建了一段脚本：设过「不再暂停」的匿名内容 1 秒内新建太多（递归），撤掉 */
function guardMutedStorm(tabId: number, sid: string, hash: string | undefined): void {
  if (!hash) return;
  const st = anonByHash.get(tk(tabId, sid) + '|' + hash);
  if (!st || !st.mute) return;
  const now = Date.now();
  st.parsed = st.parsed.filter((x) => now - x < 1000);
  st.parsed.push(now);
  if (st.parsed.length <= MUTED_STORM_PER_SEC) return;
  const mute = st.mute;
  delete st.mute;
  st.storm = true;
  mutedDebugger.get(tabId)?.delete(mute.key);
  void sendCommand(tabId, 'Debugger.removeBreakpoint', { breakpointId: mute.id }, SEND_TIMEOUT_MS, sid).catch(() => undefined);
  log(tabId, 'warn', '同样内容的匿名 debugger 脚本 1 秒内新建了 ' + st.parsed.length + ' 段（递归或死循环）：撤掉按内容设的「不再暂停」（静音的 debugger 每次都要算断点条件，递归里会把页面拖死），改为停下就继续');
}

/** 暂停在 debugger 语句上：（按规则）设「这里不再暂停」并继续运行，返回 true（这次暂停不交给面板）。不是 debugger 语句返回 false */
async function skipIfDebuggerStatement(tabId: number, sid: string, params: any): Promise<boolean> {
  const top = params?.callFrames?.[0];
  const loc = top?.location;
  if (!loc || !loc.scriptId) return false;
  const meta = metaOf(tabId, sid, loc.scriptId);
  // 同样内容的脚本、同一位置已经确认过是 debugger：不再取源码（定时器、递归每次都是新脚本）
  const vkey = meta?.hash ? meta.hash + ':' + (loc.lineNumber ?? 0) + ':' + (loc.columnNumber ?? 0) : '';
  if (!vkey || !debuggerAt.has(vkey)) {
    let source = '';
    try { source = await pausedSource(tabId, sid, loc.scriptId); } catch { return false; }
    if (!isDebuggerStatementAt(source, loc.lineNumber ?? 0, loc.columnNumber ?? 0, meta?.startLine ?? 0, meta?.startColumn ?? 0)) return false;
    if (vkey) debuggerAt.add(vkey);
  }
  // 判断期间别人已经让它继续了、网页换了：不再恢复，也不交给面板
  if (!stillPaused(tabId, sid, params.obStop)) return true;
  const anonymous = !meta?.url;
  const where = sid ? '（' + (childSessions.get(tabId)?.get(sid)?.type ?? '子目标') + '）' : '';
  let muted = mutedDebugger.get(tabId);
  if (!muted) { muted = new Map(); mutedDebugger.set(tabId, muted); }
  if (anonymous) {
    const now = Date.now();
    const times = (anonDebuggerTimes.get(tabId) ?? []).filter((x) => now - x < STORM_WINDOW_MS);
    times.push(now);
    anonDebuggerTimes.set(tabId, times);
    if (!anonNotified.has(tabId)) {
      anonNotified.add(tabId);
      emit(tabId, { type: 'debugger-event', event: { kind: 'antidebug-anonymous' } });
    }
    if (times.length >= STORM_COUNT && !stormNotified.has(tabId)) {
      stormNotified.add(tabId);
      emit(tabId, { type: 'debugger-event', event: { kind: 'antidebug-storm', count: times.length, seconds: STORM_WINDOW_MS / 1000 } });
    }
    // 风暴停不下来：不再自动继续，页面停在这一处等用户（只管主页面；这次暂停不交给面板当作用户的断点）
    if (!sid && times.length >= (stackHasRecursion(params?.callFrames) ? HOLD_COUNT_RECURSION : HOLD_COUNT)) {
      heldForStorm.add(tabId);
      anonDebuggerTimes.set(tabId, []);
      const n = skippedDebugger.get(tabId) ?? 0;
      log(tabId, 'warn', `页面在 ${STORM_WINDOW_MS / 1000} 秒内 ${times.length} 次执行匿名脚本里的 debugger（反调试，已自动跳过 ${n} 次）：再跳下去页面会卡死，已停在这一处不再自动继续。在 DevTools 设置 → 忽略列表 → 勾选「来自 eval 或控制台的匿名脚本」，再点面板上方提示里的「继续运行」`);
      emit(tabId, { type: 'debugger-event', event: { kind: 'antidebug-hold', count: times.length, seconds: STORM_WINDOW_MS / 1000, recursion: stackHasRecursion(params?.callFrames) } });
      return true;
    }
    // 2026-12-04：同样内容隔一会儿（≥ 300 毫秒）又停下（定时器那种），按内容哈希设「不再暂停」；紧挨着反复停过的（递归、死循环）不设
    // （2026-12-01 jianyu360 实测：obfuscator.io 的 debugProtection 递归里每层都生成，按哈希静音后页面卡死；见 debugger-statement.ts）
    if (meta?.hash) {
      const ak = tk(tabId, sid) + '|' + meta.hash;
      const st = anonByHash.get(ak) ?? { storm: false, parsed: [] };
      // 紧挨着又停（死循环、递归），或调用栈里有递归：这个内容以后都不静音
      if ((st.last !== undefined && now - st.last < 300) || stackHasRecursion(params?.callFrames)) st.storm = true;
      const doMute = !st.storm && !st.mute && shouldMuteAnonymous(st.last, now);
      st.last = now;
      anonByHash.set(ak, st);
      if (doMute) {
        const mute = muteBreakpointParams({ scriptId: loc.scriptId, lineNumber: loc.lineNumber ?? 0, columnNumber: loc.columnNumber ?? 0 }, meta);
        try {
          const r = await sendCommand(tabId, mute.method, mute.params, SEND_TIMEOUT_MS, sid);
          if (r && r.breakpointId) {
            st.mute = { key: mute.key, id: r.breakpointId };
            muted.set(mute.key, { id: r.breakpointId, sid });
            log(tabId, 'info', '同样内容的匿名 debugger' + where + '隔一会儿又出现（定时器反调试），已按内容设为以后不再暂停');
          }
        } catch (err: any) {
          log(tabId, 'warn', '给匿名 debugger 设「这里不再暂停」失败：' + (err?.message ?? err));
        }
      }
    }
  } else {
    const mute = muteBreakpointParams({ scriptId: loc.scriptId, lineNumber: loc.lineNumber ?? 0, columnNumber: loc.columnNumber ?? 0 }, meta);
    if (!muted.has(mute.key)) {
      muted.set(mute.key, { id: '', sid });
      try {
        const r = await sendCommand(tabId, mute.method, mute.params, SEND_TIMEOUT_MS, sid);
        if (r && r.breakpointId) muted.set(mute.key, { id: r.breakpointId, sid });
      } catch (err: any) {
        // 同一位置已有断点等：不影响继续运行
        log(tabId, 'warn', '给 debugger 语句设「这里不再暂停」失败：' + (err?.message ?? err));
      }
    }
  }
  // 设「不再暂停」的时候已经过去了的，不用放行（要在 swallowResumed 加一之前看：加了又没发，以后用户点的继续会被当成插件自己的，面板一直显示停着）
  if (!stillPaused(tabId, sid, params.obStop)) return true;
  const n = (skippedDebugger.get(tabId) ?? 0) + 1;
  skippedDebugger.set(tabId, n);
  if (n === 1 || n % 100 === 0) {
    log(tabId, 'info', anonymous
      ? `已跳过页面里的 debugger 语句 ${n} 次${where}（反调试；Function/eval 生成的匿名脚本 第 ${(loc.lineNumber ?? 0) + 1} 行，直接继续运行）；设置里可关`
      : `已跳过页面里的 debugger 语句 ${n} 次${where}（反调试；${meta?.url} 第 ${(loc.lineNumber ?? 0) + 1} 行）。这个位置以后不再暂停；设置里可关`);
  }
  if (!sid) swallowResumed.set(tabId, (swallowResumed.get(tabId) ?? 0) + 1);
  try {
    await sendCommand(tabId, 'Debugger.resume', {}, SEND_TIMEOUT_MS, sid);
  } catch {
    if (!sid) swallowResumed.set(tabId, Math.max(0, (swallowResumed.get(tabId) ?? 1) - 1));
  }
  return true;
}

// ── 2026-12-04：子目标（worker、跨站 iframe）。它们各有自己的 V8，页面放在里面的 debugger 原来插件看不到，DevTools 一停就停住 ──

/** 自动连上了一个子目标：打开它的 Debugger（忽略匿名脚本），让它继续往下连自己的子目标，然后让它开始运行 */
function handleAttachedChild(tabId: number, params: any): void {
  const sid = String(params?.sessionId ?? '');
  const info = params?.targetInfo ?? {};
  if (!sid) return;
  let m = childSessions.get(tabId);
  if (!m) { m = new Map(); childSessions.set(tabId, m); }
  m.set(sid, { type: String(info.type ?? ''), url: String(info.url ?? '') });
  const send = (method: string, p: Record<string, unknown> = {}) => sendCommand(tabId, method, p, SEND_TIMEOUT_MS, sid);
  void (async () => {
    try {
      if (!skipDebuggerOff.has(tabId)) {
        await send('Debugger.enable');
        await send('Debugger.setBlackboxPatterns', { patterns: [], skipAnonymous: true }).catch(() => undefined);
      }
      await send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true }).catch(() => undefined);
    } catch {
      // 子目标已经没了
    } finally {
      if (params?.waitingForDebugger) await send('Runtime.runIfWaitingForDebugger').catch(() => undefined);
    }
  })();
}

/** 子目标会话的事件：只管 debugger 语句（你在 worker 里下的断点、其他暂停交给 DevTools） */
function handleChildEvent(tabId: number, sid: string, method: string, params: any): void {
  if (method === 'Debugger.scriptParsed') {
    let m = childMeta.get(tk(tabId, sid));
    if (!m) { m = new Map(); childMeta.set(tk(tabId, sid), m); }
    m.set(String(params.scriptId), { ...(params.hash ? { hash: String(params.hash) } : {}), url: params.url || '', startLine: params.startLine || 0, startColumn: params.startColumn || 0 });
    guardMutedStorm(tabId, sid, params.hash);
  } else if (method === 'Debugger.paused') {
    const p = params;
    markPaused(tabId, sid, p);
    if (!skipDebuggerOff.has(tabId) && p?.reason === 'other' && !(Array.isArray(p.hitBreakpoints) && p.hitBreakpoints.length)) void skipIfDebuggerStatement(tabId, sid, p).catch(() => false);
  } else if (method === 'Debugger.resumed') {
    stopNow.set(tk(tabId, sid), 0);
  } else if (method === 'Target.attachedToTarget') {
    handleAttachedChild(tabId, params);
  } else if (method === 'Target.detachedFromTarget') {
    forgetChild(tabId, String(params?.sessionId ?? ''));
  }
}

function forgetChild(tabId: number, sid: string): void {
  if (!sid) return;
  childSessions.get(tabId)?.delete(sid);
  childMeta.delete(tk(tabId, sid));
  stopNow.delete(tk(tabId, sid));
  pausedSourceCache.delete(tk(tabId, sid));
  for (const k of [...anonByHash.keys()]) if (k.startsWith(tk(tabId, sid) + '|')) anonByHash.delete(k);
  const m = mutedDebugger.get(tabId);
  if (m) for (const [k, b] of [...m]) if (b.sid === sid) m.delete(k);
}

/** 普通暂停：捕获钩子先处理，不属于它的交给面板 */
function deliverPaused(tabId: number, params: any): void {
  if (hooks.onPaused && hooks.onPaused(tabId, params)) return;
  handlePaused(tabId, params as any);
}

/** 2026-12-16 「复现代码」等 await 的结果时自己拿着的那次停（finish-call.ts），读完交回正常流程；页面已经继续了的不交 */
export function redeliver(tabId: number, params: any): void {
  if (attachedTabs.has(tabId) && stillPaused(tabId, '', params?.obStop)) deliverPaused(tabId, params);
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
/** 记录加密调用加在新文档最前面的那句 debugger 所在的脚本（按标签页） */
const firstStmtScripts = new Map<number, Set<string>>();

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
  // 2026-12-04：worker、跨站 iframe 的会话（自动连上的子目标）
  const sid = (source as any).sessionId as string | undefined;
  if (sid) { handleChildEvent(tabId, sid, method, params as any); return; }
  if (method === 'Target.attachedToTarget') { handleAttachedChild(tabId, params as any); return; }
  if (method === 'Target.detachedFromTarget') { forgetChild(tabId, String((params as any)?.sessionId ?? '')); return; }

  if (method === 'Debugger.paused') {
    markPaused(tabId, '', params);
    // 插桩暂停（本插件不设插桩断点，是 DevTools 等其他客户端设的，例如为 source map 布断点）：不是用户的断点，不交给面板，由设它的客户端恢复
    if ((params as any)?.reason === 'instrumentation') return;
    // 2026-12-01 无限 debugger：暂停在页面的 debugger 语句上（不是本插件的断点）→ 这里不再暂停、继续运行，不交给面板
    const p = params as any;
    // 记录加密调用自己加在新文档最前面的那句 debugger（call-recorder.ts）：不是页面的，不按反调试处理。
    // 认脚本编号：暂停给的帧没有地址（CallFrame.url 已经不填了），脚本解析时给的地址是它的 sourceURL
    if (p?.reason === 'other' && firstStmtScripts.get(tabId)?.has(String(p.callFrames?.[0]?.location?.scriptId ?? ''))) { p.obFirstStatement = true; deliverPaused(tabId, p); return; }
    // 2026-12-07 gdtv.cn：停在 WASM 里的（WASM 没有 debugger 语句）不用看是不是 debugger：原来要取一遍这个脚本的源码，
    // WASM 脚本给的是整个模块的字节（几百 KB），每次都取
    if (!skipDebuggerOff.has(tabId) && p?.reason === 'other' && !(Array.isArray(p.hitBreakpoints) && p.hitBreakpoints.length) && !isWasmFrame(p.callFrames?.[0])) {
      void skipIfDebuggerStatement(tabId, '', p).catch(() => false).then((skipped) => {
        // 看的时候已经过去了的（用户点了继续、网页换了）不再交给面板：面板会一直显示停着
        if (!skipped && attachedTabs.has(tabId) && stillPaused(tabId, '', p.obStop)) deliverPaused(tabId, p);
      });
      return;
    }
    deliverPaused(tabId, p);
  } else if (method === 'Debugger.resumed') {
    stopNow.set(tk(tabId, ''), 0);
    // 因为风暴停着的那一次被继续了（用户点了面板上的「继续运行」，或在 DevTools 里按了继续）：这次不是面板知道的暂停，不转给面板
    if (heldForStorm.delete(tabId)) { emit(tabId, { type: 'debugger-event', event: { kind: 'antidebug-released' } }); return; }
    const sw = swallowResumed.get(tabId) ?? 0;
    if (sw > 0) { swallowResumed.set(tabId, sw - 1); return; }
    hooks.onResumed?.(tabId);
    emit(tabId, { type: 'debugger-event', event: { kind: 'resumed' } });
  } else if (method === 'Debugger.globalObjectCleared' || method === 'Runtime.executionContextsCleared') {
    stopNow.set(tk(tabId, ''), 0);
    pageResetEvent(tabId);
  } else if (method === 'Network.requestServedFromCache') {
    const p = params as any;
    if (p?.requestId) { servedFromCache.add(tabId + '|' + String(p.requestId)); if (servedFromCache.size > 300) servedFromCache.delete(servedFromCache.values().next().value as string); }
  } else if (method === 'Network.responseReceived') {
    // 2026-12-03 路线第 8 项：返回的状态码与类型。2026-12-06 起所有类型都给（列表按类型筛选，Wasm 要看返回的类型才认得出）
    const p = params as any;
    if (p && p.response) {
      const status = Number(p.response.status) || 0;
      // 2026-12-09 用户（瑞数导出改成两段）：第 2 段的文档返回了；412 开一条新链（412 之后又是 412：前一条链的第 2 段就是这个 412）
      if (p.type === 'Document') stage2DocResponse(tabId, p, status);
      if (p.type === 'Document' && CHALLENGE_STATUSES.has(status)) {
        challengeDocs.set(tabId + '|' + String(p.requestId), { url: String(p.response.url || ''), status, loaderId: p.loaderId ? String(p.loaderId) : null,
          protocol: String(p.response.protocol || ''), statusText: String(p.response.statusText || ''), headers: p.response.headers ?? {}, at: Date.now() });
        if (challengeDocs.size > 50) challengeDocs.delete(challengeDocs.keys().next().value as string);
        if (p.loaderId) challengePageAt.set(tabId, { loaderId: String(p.loaderId), at: Date.now() });
      }
      const cs = challengeScriptReqs.get(tabId + '|' + String(p.requestId));
      if (cs) cs.status = status;
      // 2026-12-06 同花顺：浏览器从缓存里拿的（磁盘缓存、预取，或先报了 requestServedFromCache 的内存缓存）：没有发到服务器，没带 Cookie
      const ck = tabId + '|' + String(p.requestId);
      const cached = !!(p.response.fromDiskCache || p.response.fromPrefetchCache) || servedFromCache.has(ck);
      servedFromCache.delete(ck);
      emit(tabId, { type: 'debugger-event', event: { kind: 'network-response', requestId: String(p.requestId), status, mimeType: String(p.response.mimeType || ''), ...(cached ? { cached: true } : {}) } });
    }
  } else if (method === 'Network.loadingFinished') {
    // 2026-12-06 华能电商（瑞数）。用户：「插件显示瑞数的地方没有从 412 响应 HTML 里提取挑战 JS 地址」。
    // 挑战页（返回 412、202 的文档）的 HTML 返回完就取下来：挑战脚本接着就写 Cookie、重新打开页面，浏览器不再留前一个文档的返回内容
    // （Network.getResponseBody 报 No resource with given identifier）。取不到就算了，不当出错
    const id = String((params as any)?.requestId ?? '');
    const doc = challengeDocs.get(tabId + '|' + id);
    if (doc) {
      const key = tabId + '|' + id;
      challengeDocs.delete(key);
      void (async () => {
        let html = '';
        try { html = bodyText(await sendCommand(tabId, 'Network.getResponseBody', { requestId: id }, 5000)); } catch { /* 已经换了文档：取不到 */ }
        // 2026-12-07 指令 B（导出这一轮）：只在返回 412 的文档上给配对用的 loaderId、返回头（原始的优先）、Set-Cookie 的名字和值、
        // 请求实际带的 Cookie、请求时的 UA。别的状态码不给（cf 审查低 15：原来 202、401、403、429、503 也把 Set-Cookie 原值送进面板）
        const round = doc.status === 412 ? await roundMetaOf(key, doc) : undefined;
        docReqCookies.delete(key);
        challengeExtra.delete(key);
        markRoundDone(key);
        // 正文没取到：412 照样交给面板（「导出这一轮」写明为什么不导出），别的状态码和原来一样算了
        if ((!html && !round) || !attachedTabs.has(tabId)) return;
        const max = 512_000;
        emit(tabId, { type: 'debugger-event', event: { kind: 'network-document-html', requestId: id, url: doc.url, status: doc.status, html: html.slice(0, max), ...(html.length > max ? { truncated: true } : {}), ...(round ? { round } : {}) } });
      })().catch(() => { /* 取不到：不当出错 */ });
    } else if (!stage2DocFinished(tabId, id)) {
      // 不是挑战页的文档：请求 Cookie（含 HttpOnly 的值）删掉，晚到的 requestWillBeSentExtraInfo 也不再存（cf 复核新发现 3）
      const key = tabId + '|' + id;
      if (docReqCookies.delete(key) || reqMetaOf(tabId).get(id)?.type === 'Document') markRoundDone(key);
    }
    stage2ScriptFinished(tabId, id);
    // 挑战页加载的外链脚本：同样返回完就取源码
    const js = challengeScriptReqs.get(tabId + '|' + id);
    if (js) {
      challengeScriptReqs.delete(tabId + '|' + id);
      void sendCommand(tabId, 'Network.getResponseBody', { requestId: id }, 5000).then((r: any) => {
        const source = bodyText(r);
        if (!source || !attachedTabs.has(tabId)) return;
        emit(tabId, { type: 'debugger-event', event: { kind: 'network-challenge-script', requestId: id, url: js.url, documentURL: js.documentURL, status: js.status ?? 0, source: source.slice(0, CHALLENGE_SCRIPT_MAX), ...(source.length > CHALLENGE_SCRIPT_MAX ? { truncated: true } : {}), loaderId: js.loaderId } });
      }).catch(() => { /* 取不到：不当出错 */ });
    }
  } else if (method === 'Network.loadingFailed') {
    // 2026-12-07 用户（cf 复核新发现 3）：取消的导航、下载这些加载失败的，挑战页暂存（含 HttpOnly Cookie 的值）当场删，晚到的也不再存
    const key = tabId + '|' + String((params as any)?.requestId ?? '');
    challengeDocs.delete(key);
    challengeExtra.delete(key);
    docReqCookies.delete(key);
    docUa.delete(key);
    challengeScriptReqs.delete(key);
    markRoundDone(key);
    stage2Failed(tabId, String((params as any)?.requestId ?? ''), String((params as any)?.errorText ?? ''));
  } else if (method === 'Network.responseReceivedExtraInfo') {
    // 2026-12-06：每个返回（文档、412 的挑战页也算）用 Set-Cookie 设了哪些 Cookie：只要名字和 HttpOnly，不要值。
    // 「这个 Cookie 是服务器发的、页面脚本读不到」要靠它（瑞数、加速乐那种页面）；与列表显示哪些类型无关
    const p = params as any;
    // 2026-12-07 指令 B（导出这一轮）：返回 412 的，原始返回头留一份（Set-Cookie 只在这里看得全），取 HTML 时交给面板。
    // 只留 412（cf 审查低 15：只有 412 能导出，别的状态码不留 Set-Cookie 原值）；已知不是文档的不留；
    // 不知道类型的（页面重置清掉了 reqMeta）也留，取 HTML 时只用文档的那一份，最多 30 个
    const xm = p?.requestId ? reqMetaOf(tabId).get(String(p.requestId)) : undefined;
    if (p?.requestId && (Number(p.statusCode) === 412 || isStage2Doc(tabId, String(p.requestId))) && (!xm || xm.type === 'Document') && !roundDone.has(tabId + '|' + String(p.requestId))) {
      const blocked = (Array.isArray(p.blockedCookies) ? p.blockedCookies : []).filter((b: any) => b && typeof b.cookieLine === 'string')
        .map((b: any) => ({ line: String(b.cookieLine), reasons: Array.isArray(b.blockedReasons) ? b.blockedReasons.map(String) : [] }));
      challengeExtra.set(tabId + '|' + String(p.requestId), { headersText: typeof p.headersText === 'string' ? p.headersText : null, headers: p.headers ?? {}, blocked });
      if (challengeExtra.size > 30) challengeExtra.delete(challengeExtra.keys().next().value as string);
    }
    const cookies = setCookieNamesOf(p?.headers);
    if (p?.requestId && cookies.length) {
      const m = reqMetaOf(tabId).get(String(p.requestId));
      emit(tabId, { type: 'debugger-event', event: { kind: 'network-set-cookie', requestId: String(p.requestId), url: m?.url ?? '', resourceType: m?.type ?? '', documentURL: m?.documentURL ?? '', status: Number(p.statusCode) || 0, cookies } });
    }
  } else if (method === 'Network.webSocketCreated') {
    // 2026-12-06 用户：请求列表也要能看套接字（WebSocket）。建连接的那一刻记一条，调用栈是页面里 new WebSocket 的那一行
    const p = params as any;
    if (p?.requestId && typeof p.url === 'string') {
      reqMetaOf(tabId).set(String(p.requestId), { url: String(p.url), type: 'WebSocket', documentURL: '' });
      emit(tabId, { type: 'debugger-event', event: { kind: 'network-request', request: { requestId: String(p.requestId), method: 'GET', url: String(p.url), type: 'WebSocket', time: Date.now(), frames: framesOf(p.initiator?.stack), initiatorType: String(p.initiator?.type || '') } } });
    }
  } else if (method === 'Network.requestWillBeSentExtraInfo') {
    // 2026-12-04 用户：「我只要加密的请求头、Cookie……」。请求实际带上的 Cookie；HttpOnly 的不带（服务器下发、页面脚本读写不到）
    const p = params as any;
    const list = Array.isArray(p?.associatedCookies) ? p.associatedCookies : [];
    const cookies = list
      .filter((c: any) => c && c.cookie && !(Array.isArray(c.blockedReasons) && c.blockedReasons.length) && !c.cookie.httpOnly)
      .slice(0, 60)
      .map((c: any) => ({ name: String(c.cookie.name), value: String(c.cookie.value ?? '').slice(0, 4096) }));
    // 2026-12-06：HttpOnly 的只给名字（值不要）：请求详情里写「另外带了这几个 HttpOnly 的 Cookie，是服务器发的」（加速乐的 __jsluid_s 这种）
    const httpOnly = list.filter((c: any) => c && c.cookie && c.cookie.httpOnly && !(Array.isArray(c.blockedReasons) && c.blockedReasons.length)).slice(0, 60).map((c: any) => String(c.cookie.name));
    // 2026-12-10（右键复制成 Python）：HttpOnly 的在这次 Cookie 那一行里排第几（associatedCookies 的先后同那一行），复制时按浏览器的先后排；值照旧不要
    const httpOnlyAt = list.filter((c: any) => c && c.cookie && !(Array.isArray(c.blockedReasons) && c.blockedReasons.length))
      .map((c: any, i: number) => (c.cookie.httpOnly ? i : -1)).filter((i: number) => i >= 0).slice(0, 60);
    // 2026-12-10 用户（右键复制成 Python / fetch 请求）：浏览器实际发出的请求头。Cookie 那一行不交（HttpOnly 的值不留），HTTP/2 的 :authority 这些不要
    const sent = Object.entries((p?.headers ?? {}) as Record<string, unknown>).filter(([k]) => k && !k.startsWith(':') && k.toLowerCase() !== 'cookie').slice(0, 80)
      .map(([name, value]) => ({ name, value: String(value).slice(0, 8192) }));
    if (p?.requestId && (cookies.length || httpOnly.length || sent.length)) emit(tabId, { type: 'debugger-event', event: { kind: 'network-request-extra', requestId: String(p.requestId), cookies, ...(httpOnly.length ? { httpOnly, httpOnlyAt } : {}), ...(sent.length ? { headers: sent } : {}) } });
    // 2026-12-07 用户（导出这一轮，中 2）：请求文档时实际带上的 Cookie（含 HttpOnly 的值）留一份，只给返回 412 的挑战页用：
    // 浏览器里已经有种子、412 不再用 Set-Cookie 重发时，从这里补。不交给面板的别处；已知不是文档的不留，
    // 还不知道类型的（这条比 requestWillBeSent 先到）先留，requestWillBeSent 说不是文档就删；最多 30 个
    const dm = p?.requestId ? reqMetaOf(tabId).get(String(p.requestId)) : undefined;
    if (p?.requestId && (!dm || dm.type === 'Document') && !roundDone.has(tabId + '|' + String(p.requestId))) {
      const h = p.headers ?? {};
      const host = String(h.Host ?? h.host ?? h[':authority'] ?? '').trim().toLowerCase() || null;
      docReqCookies.set(tabId + '|' + String(p.requestId), {
        host,
        list: list.filter((c: any) => c && c.cookie && !(Array.isArray(c.blockedReasons) && c.blockedReasons.length)).slice(0, 100)
          .map((c: any) => ({ name: String(c.cookie.name ?? ''), value: String(c.cookie.value ?? ''), httpOnly: !!c.cookie.httpOnly })),
      });
      if (docReqCookies.size > 30) docReqCookies.delete(docReqCookies.keys().next().value as string);
    }
  } else if (method === 'Network.requestWillBeSent') {
    const p = params as any;
    // 每个请求的地址、类型、所在文档：Set-Cookie 到的时候要知道是哪个返回设的（重定向时同一个 requestId 换地址，先到的 Set-Cookie 属于前一个地址）
    if (p?.requestId && p.request) reqMetaOf(tabId).set(String(p.requestId), { url: String(p.request.url || ''), type: String(p.type || ''), documentURL: String(p.documentURL || '') });
    // 先到的 requestWillBeSentExtraInfo 留下的请求 Cookie：不是文档的删掉（只给挑战页用）
    if (p?.requestId && p.type !== 'Document') docReqCookies.delete(tabId + '|' + String(p.requestId));
    // 2026-12-07 指令 B（导出这一轮）：请求文档时的 User-Agent（iv8 复放要用同一个）
    if (p?.requestId && p.type === 'Document' && p.request?.headers) {
      const ua = p.request.headers['User-Agent'] ?? p.request.headers['user-agent'];
      if (ua) { docUa.set(tabId + '|' + String(p.requestId), String(ua)); if (docUa.size > 50) docUa.delete(docUa.keys().next().value as string); }
    }
    // 挑战页（一分钟内返回 412、202 的那一次加载的文档）加载的外链脚本：返回完取源码（见 challengeScriptReqs）
    const cp = challengePageAt.get(tabId);
    if (cp && p?.type === 'Script' && p.request && p.loaderId && String(p.loaderId) === cp.loaderId && Date.now() - cp.at < 60_000) {
      challengeScriptReqs.set(tabId + '|' + String(p.requestId), { url: String(p.request.url || ''), documentURL: String(p.documentURL || ''), loaderId: String(p.loaderId) });
      if (challengeScriptReqs.size > 50) challengeScriptReqs.delete(challengeScriptReqs.keys().next().value as string);
    }
    stage2Request(tabId, p);
    const req = networkRequestOf(p);
    if (req) emit(tabId, { type: 'debugger-event', event: { kind: 'network-request', request: req } });
  } else if (method === 'Debugger.scriptParsed') {
    // 记录加密调用自己加的那句 debugger：记下编号，不当成页面的脚本
    if ((params as any)?.url === FIRST_STATEMENT_URL) {
      const ids = firstStmtScripts.get(tabId) ?? new Set<string>();
      ids.add(String((params as any).scriptId));
      if (ids.size > 64) ids.delete(ids.values().next().value as string);
      firstStmtScripts.set(tabId, ids);
      return;
    }
    // 记录加密调用读值、问页面执行完没有时交给 Runtime.callFunctionOn 的函数（每调一次 V8 编译出一段，见 call-recorder.ts 的 READ_URL、OVER_URL）：不是页面的脚本
    if ((params as any)?.url === READ_URL || (params as any)?.url === OVER_URL) return;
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
  forgetRoundState(tabId);
  firstStmtScripts.delete(tabId);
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

/** 正在连接中的标签页：面板等不到答复会再发一次连接请求，不能对同一个标签页同时连两次（第二次会报「已有调试器连着」） */
const attaching = new Set<number>();

export async function attach(tabId: number): Promise<void> {
  if (attachedTabs.has(tabId)) {
    log(tabId, 'info', '已连接');
    // 面板那边可能还显示着「连接中」（它重发了请求）：把实际状态再告诉它一次
    emit(tabId, { type: 'debugger-event', event: { kind: 'status-changed', status: 'connected' } });
    return;
  }
  if (attaching.has(tabId)) {
    emit(tabId, { type: 'debugger-event', event: { kind: 'status-changed', status: 'connecting' } });
    return;
  }

  attaching.add(tabId);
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
    // 2026-12-04：worker、跨站 iframe 里的 debugger 也要跳过——自动连上子目标，各自打开 Debugger（见 handleAttachedChild）
    await sendCommand(tabId, 'Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true }).catch(() => undefined);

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
  } finally {
    attaching.delete(tabId);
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
    forgetRoundState(tabId);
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
  /** 子目标（worker、iframe）的会话；不给就是主页面 */
  sessionId?: string,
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

    chrome.debugger.sendCommand((sessionId ? { tabId, sessionId } : { tabId }) as any, method, params || {}, (result) => {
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
 * 随之而来的 resumed 事件也不转给面板（与跳过 debugger 语句相同）。
 * stop：要放行的是哪一次（暂停参数里的 obStop）。已经不在了的不发，报错（见 stopNow）；要在 swallowResumed 加一之前看
 */
export async function sendQuiet(tabId: number, method: 'Debugger.resume' | 'Debugger.stepOver' | 'Debugger.stepOut', stop?: number): Promise<void> {
  if (!stillPaused(tabId, '', stop)) throw new Error('要放行的那一次暂停已经结束了');
  // 发出去了：同一次暂停不再发第二回
  stopNow.set(tk(tabId, ''), 0);
  swallowResumed.set(tabId, (swallowResumed.get(tabId) ?? 0) + 1);
  try {
    await sendCommand(tabId, method, {});
  } catch (err) {
    swallowResumed.set(tabId, Math.max(0, (swallowResumed.get(tabId) ?? 1) - 1));
    throw err;
  }
}

/**
 * 2026-12-04 用户：「右键行号可以选择放开断点和下断点」。断点下在本插件的调试会话里（DevTools「源代码」的断点列表里看不到），
 * 命中时和用户在 Sources 下的断点一样暂停、交给手动断点流程。有地址的按地址下（页面刷新后 V8 在新脚本里重新放上），
 * 没有地址的（eval、new Function 生成的）按内容哈希下（每次新生成的同样内容的脚本也会放上），没有哈希才按脚本编号。返回 V8 实际放下的位置（可能移到同一行或后面最近的可暂停处）
 */
export async function setUserBreakpoint(tabId: number, at: { url?: string; scriptHash?: string; scriptId?: string; lineNumber: number; columnNumber: number }): Promise<{ breakpointId: string; location?: { scriptId: string; lineNumber: number; columnNumber: number } }> {
  const pos = { lineNumber: Math.max(0, Math.floor(at.lineNumber)), columnNumber: Math.max(0, Math.floor(at.columnNumber)) };
  if (at.url || at.scriptHash) {
    const r = await sendCommand(tabId, 'Debugger.setBreakpointByUrl', { ...(at.url ? { url: at.url } : { scriptHash: at.scriptHash }), ...pos });
    return { breakpointId: String(r?.breakpointId ?? ''), location: Array.isArray(r?.locations) && r.locations.length ? r.locations[0] : undefined };
  }
  if (!at.scriptId) throw new Error('没有脚本地址或编号');
  const r = await sendCommand(tabId, 'Debugger.setBreakpoint', { location: { scriptId: at.scriptId, ...pos } });
  return { breakpointId: String(r?.breakpointId ?? ''), location: r?.actualLocation };
}

export async function removeUserBreakpoint(tabId: number, breakpointId: string): Promise<void> {
  await sendCommand(tabId, 'Debugger.removeBreakpoint', { breakpointId });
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
 * 2026-12-06 华能电商（瑞数）：返回了 412、202 的文档（挑战页），等返回内容收完（loadingFinished）就取它的 HTML。
 * 键：标签页 + '|' + requestId。不放在 reqMeta 里：挑战页一提交，页面重置就清掉了 reqMeta，loadingFinished 在那之后才到
 */
const challengeDocs = new Map<string, { url: string; status: number; loaderId: string | null; protocol: string; statusText: string; headers: Record<string, unknown>; at: number }>();
/**
 * 2026-12-07 用户（指令 B，导出这一轮）：挑战页的配对信息、返回头、Set-Cookie 的值和请求时的 UA，取 HTML 时一起交给面板。
 * docUa：标签页|requestId → 请求文档时的 User-Agent（页面重置会清掉 reqMeta，单独留）；
 * challengeExtra：标签页|requestId → 原始返回头（responseReceivedExtraInfo：HTTP/1.1 才有 headersText；Set-Cookie 只在这里看得全）。
 * docReqCookies：标签页|requestId → 请求文档时实际带上的 Cookie（名字、值、HttpOnly；requestWillBeSentExtraInfo）。
 * Set-Cookie 的值、请求 Cookie 的值只在返回 412 的文档（和它之后同一次页面打开里接着来的那次加载，见 stage2Chains）上交给面板，面板只在用户点「导出这一轮」时写进 round.secret.json
 */
const docUa = new Map<string, string>();
/** blocked：浏览器拒收的 Set-Cookie 原行和原因（responseReceivedExtraInfo.blockedCookies），不算种子 */
const challengeExtra = new Map<string, { headersText: string | null; headers: Record<string, unknown>; blocked: { line: string; reasons: string[] }[] }>();
/** host：请求头里的 Host / :authority（重定向时核对是不是最后一跳的） */
const docReqCookies = new Map<string, { host: string | null; list: { name: string; value: string; httpOnly: boolean }[] }>();
/**
 * 2026-12-07 用户（cf 复核 c501f2a 新发现 3）：已经交给面板、或者加载失败的文档。晚到的原始返回头、请求 Cookie 不再存
 * （原来 2 秒之后才到的会在删过之后又被存进去，一直留在后台内存里）；最多记 200 个
 */
const roundDone = new Set<string>();
function markRoundDone(key: string): void {
  roundDone.add(key);
  if (roundDone.size > 200) roundDone.delete(roundDone.values().next().value as string);
}
/** 一个标签页的挑战页暂存全部清掉（断开调试器、关标签页：cf 复核新发现 3，原来只在取完 HTML 时删） */
function forgetRoundState(tabId: number): void {
  const p = tabId + '|';
  for (const m of [challengeDocs, challengeExtra, docReqCookies, docUa, challengeScriptReqs] as Map<string, unknown>[]) {
    for (const k of [...m.keys()]) if (k.startsWith(p)) m.delete(k);
  }
  for (const k of [...roundDone]) if (k.startsWith(p)) roundDone.delete(k);
  stage2Chains.delete(tabId);
  for (const k of [...stage2Scripts.keys()]) if (k.startsWith(p)) stage2Scripts.delete(k);
}
/**
 * 2026-12-07 用户（导出这一轮，cf 审查中 1）：返回 412 的那次加载的元数据。原始返回头（responseReceivedExtraInfo）偶尔比正文晚到：
 * 最多等 2 秒；还没到就记下 extraInfo: false，面板不导出（原来不出声地改用 responseReceived 的头，那里没有 Set-Cookie，种子就空了）
 */
async function roundMetaOf(key: string, doc: { url: string; loaderId: string | null; protocol: string; statusText: string; headers: Record<string, unknown>; at: number }): Promise<ChallengeRoundMeta> {
  let extra = challengeExtra.get(key);
  for (let t = 0; !extra && t < 20; t++) {
    await new Promise((ok) => setTimeout(ok, 100));
    extra = challengeExtra.get(key);
  }
  const headers = headerPairs(extra?.headers ?? doc.headers);
  // 浏览器拒收的 Set-Cookie 不算种子（浏览器里没有它，复放也不该带）
  const blocked = extra?.blocked ?? [];
  const refused = new Set(blocked.map((b) => b.line.trim()));
  // 重定向时最后一跳的 requestWillBeSentExtraInfo 没来，留着的是前一跳（可能是别的站）的 Cookie：主机对不上就当没收到（cf 复核）
  const rc = docReqCookies.get(key);
  let host = '';
  try { host = new URL(doc.url).host.toLowerCase(); } catch { /* 地址不完整：不核对 */ }
  return {
    loaderId: doc.loaderId, protocol: doc.protocol, statusText: doc.statusText, headersText: extra?.headersText ?? null, headers,
    setCookies: extra ? headers.filter(([k, v]) => k.toLowerCase() === 'set-cookie' && !refused.has(v.trim())).map(([, v]) => parseSetCookie(v)).filter((c): c is NonNullable<typeof c> => !!c) : [],
    ...(blocked.length ? { blockedSetCookies: blocked.map((b) => ({ name: parseSetCookie(b.line)?.name ?? '', reasons: b.reasons })) } : {}),
    extraInfo: !!extra,
    requestCookies: rc && (!rc.host || !host || rc.host === host) ? rc.list : null,
    userAgent: docUa.get(key) ?? null,
    capturedAt: doc.at,
  };
}
/** 返回头一行一个：同名的多个头（Set-Cookie）CDP 用换行连在一起，拆开 */
function headerPairs(h: Record<string, unknown>): [string, string][] {
  const out: [string, string][] = [];
  for (const [k, v] of Object.entries(h ?? {})) for (const line of String(v).split('\n')) out.push([k, line]);
  return out;
}
/**
 * 2026-12-06 同花顺：直接打开接口地址，服务器先返回 401 的页面，它加载保护脚本、写 Cookie，再打开同一个地址（这次 200）。
 * 挑战页常用的状态码都先存下 HTML 和它加载的脚本：401、403、412、429、503，和 202。
 * 是不是挑战页由面板认：同一页面（来源 + 路径）接着又打开了一次（见 panel.ts 的 challengeBefore）
 */
const CHALLENGE_STATUSES = new Set([202, 401, 403, 412, 429, 503]);
/**
 * 2026-12-06 华能电商（瑞数）：挑战页加载的外链脚本（r="m" 的挑战 JS），返回完就取它的源码。用户要「复制源码」：
 * 页面接着就重新打开，调试器那份脚本作废，Network.getResponseBody 也取不到了。
 * challengePageAt：标签页 → 最近一个挑战页的 loaderId（这一次加载的文档；刷新、重新打开都换新的）和时间；
 * challengeScriptReqs：标签页 + '|' + requestId → 脚本地址、所在文档、返回的状态码。
 * 不按地址认：页面把地址改回挑战页的地址再刷新时，新文档的脚本地址和文档地址都对得上（华能电商刷新后的 200 页就是这样）
 */
const challengePageAt = new Map<number, { loaderId: string; at: number }>();
const challengeScriptReqs = new Map<string, { url: string; documentURL: string; status?: number; loaderId: string }>();
const CHALLENGE_SCRIPT_MAX = 3_000_000;

/**
 * 2026-12-09 用户（瑞数导出改成两段：「两段必须同一次页面打开（同一 loaderId 链），跨次禁止拼」「200 阶段必须在这次加载里抓」）。
 * 一条链：返回 412 的文档（from：它的 loaderId，frameId：它所在的框架）→ 同一个框架里的下一次加载（next）。
 * next 算同一次页面打开（linked）要三条都对：文档请求的发起方不是 other（是页面脚本、HTML 这些发起的；手动刷新、地址栏打开、DevTools 刷新是 other），
 * 没有用户手势（hasUserGesture），412 返回后一分钟内发出。再下一次加载来了，这条链就结束（之后的请求不算第 2 段）。
 * 第 2 段要的：文档的返回头、原始返回头（Set-Cookie）、请求带的 Cookie、HTML（收完就取，页面再跳走浏览器就不留了），
 * 这次加载的外链脚本（按请求发出的先后，最多 20 个、合起来 20 MB），这次加载里的请求（只有名字，最多 300 个不同的）。
 * 都交给面板，面板只在用户点「导出这一轮」时用
 */
interface Stage2Chain {
  from: string;
  frameId: string;
  at: number;
  next: { requestId: string; loaderId: string; linked: boolean; url: string } | null;
  doc?: { url: string; status: number; mimeType: string; protocol: string; statusText: string; headers: Record<string, unknown>; at: number };
  /** 脚本的个数（按请求发出的先后编号）、取到的源码合起来的字节数 */
  order: number;
  bytes: number;
  /** 记过的请求（方法、类型、主机、路径、名字一样的算一个） */
  seen: Set<string>;
}
const stage2Chains = new Map<number, Stage2Chain>();
/** 标签页|requestId → 第 2 段的一个外链脚本（链本身可能已经结束，这里留着它的引用，好接着算字节数） */
const stage2Scripts = new Map<string, { chain: Stage2Chain; order: number; url: string }>();
const STAGE2_MAX_REQUESTS = 300;
const STAGE2_HTML_MAX = 8_000_000;

const utf8Len = (s: string): number => new TextEncoder().encode(s).length;
/** 查询参数、表单的参数名（按出现的先后，不重复） */
function paramNamesOf(q: URLSearchParams): string[] {
  const out: string[] = [];
  q.forEach((_v, k) => { if (!out.includes(k)) out.push(k); });
  return out;
}
/** 正文的字段名：JSON 对象取第一层的键，表单取参数名；别的不取。最多 50 个 */
function bodyNamesOf(body: string | null, contentType: string): string[] {
  if (!body) return [];
  const t = body.trim();
  if (t.startsWith('{')) {
    try { const o = JSON.parse(t); return o && typeof o === 'object' && !Array.isArray(o) ? Object.keys(o).slice(0, 50) : []; } catch { return []; }
  }
  if (/x-www-form-urlencoded/i.test(contentType) || /^[\w.%\-[\]]+=[^\s]*$/.test(t)) {
    try { return paramNamesOf(new URLSearchParams(t)).slice(0, 50); } catch { return []; }
  }
  return [];
}
/** 第 2 段的一个请求，只有名字（2026-12-09 用户：「只记名字，不记值」）；路径里「;」带的路径参数去掉 */
function observedOf(p: any): ObservedRequest | null {
  let u: URL;
  try { u = new URL(String(p.request?.url || '')); } catch { return null; }
  if (!/^(https?|wss?):$/.test(u.protocol)) return null;
  const headers = p.request.headers && typeof p.request.headers === 'object' ? p.request.headers as Record<string, unknown> : {};
  const ct = String(Object.entries(headers).find(([k]) => k.toLowerCase() === 'content-type')?.[1] ?? '');
  const bodyNames = bodyNamesOf(postBodyOf(p.request), ct);
  return {
    method: String(p.request.method || 'GET'), type: String(p.type || 'Other'), host: u.host, path: u.pathname.replace(/;[^/]*/g, ''),
    paramNames: paramNamesOf(u.searchParams).slice(0, 50), headerNames: Object.keys(headers).slice(0, 50),
    ...(bodyNames.length ? { bodyNames } : {}),
  };
}
function emitStage2(tabId: number, event: any): void {
  if (attachedTabs.has(tabId)) emit(tabId, { type: 'debugger-event', event });
}
/** 第 2 段的文档（链上 next 那个请求，而且算同一次页面打开） */
function isStage2Doc(tabId: number, requestId: string): boolean {
  const c = stage2Chains.get(tabId);
  return !!c?.next?.linked && c.next.requestId === requestId;
}
/** requestWillBeSent：412 之后同一个框架的下一次加载、第 2 段里的脚本和请求 */
function stage2Request(tabId: number, p: any): void {
  const c = stage2Chains.get(tabId);
  if (!c || !p?.requestId || !p.request) return;
  const requestId = String(p.requestId);
  const loaderId = p.loaderId ? String(p.loaderId) : '';
  if (p.type === 'Document' && String(p.frameId || '') === c.frameId && loaderId && loaderId !== c.from) {
    if (c.next) {
      // 重定向（同一个请求换地址）不算新的一次加载；再下一次加载来了：这条链结束
      if (c.next.requestId !== requestId) stage2Chains.delete(tabId);
      else c.next.url = String(p.request.url || '');
      if (c.next.requestId !== requestId) return;
    } else {
      const initiatorType = String(p.initiator?.type || '');
      const after = Date.now() - c.at;
      const why = initiatorType === 'other' || !initiatorType ? '412 之后的那次加载是浏览器发起的（手动刷新、地址栏打开这种，发起方是 ' + (initiatorType || '空的') + '），不是这一页自己重新打开的，不算同一次页面打开'
        : p.hasUserGesture ? '412 之后的那次加载带着用户手势（点了链接、按钮这种），不是这一页自己重新打开的，不算同一次页面打开'
        : after > STAGE2_WINDOW_MS ? '412 之后的那次加载在 412 返回 ' + Math.round(after / 1000) + ' 秒之后才发出，不算同一次页面打开'
        : null;
      c.next = { requestId, loaderId, linked: !why, url: String(p.request.url || '') };
      emitStage2(tabId, { kind: 'round-stage2-start', from: c.from, loaderId, url: c.next.url, linked: !why, ...(why ? { why } : {}), initiatorType, requestedAt: Date.now() });
    }
  }
  if (!c.next?.linked || loaderId !== c.next.loaderId) return;
  const o = observedOf(p);
  if (o && c.seen.size < STAGE2_MAX_REQUESTS) {
    const k = JSON.stringify(o);
    if (!c.seen.has(k)) { c.seen.add(k); emitStage2(tabId, { kind: 'round-stage2-request', from: c.from, loaderId, request: o }); }
  }
  if (p.type !== 'Script' || !/^https?:/i.test(String(p.request.url || ''))) return;
  const key = tabId + '|' + requestId;
  const known = stage2Scripts.get(key);
  // 脚本重定向：同一个请求，地址换成后一个，编号不变
  if (known) { known.url = String(p.request.url); return; }
  const order = ++c.order;
  if (order > STAGE2_MAX_SCRIPTS) { emitStage2(tabId, { kind: 'round-stage2-script', from: c.from, loaderId, order, url: String(p.request.url), dropped: STAGE2_CAP_COUNT }); return; }
  stage2Scripts.set(key, { chain: c, order, url: String(p.request.url) });
  emitStage2(tabId, { kind: 'round-stage2-script', from: c.from, loaderId, order, url: String(p.request.url), pending: true });
}
/** responseReceived 的文档：第 2 段的文档记下返回（不是 200 的 HTML 当场告诉面板）；返回 412 的开一条新链 */
function stage2DocResponse(tabId: number, p: any, status: number): void {
  const c = stage2Chains.get(tabId);
  const requestId = String(p.requestId ?? '');
  if (c?.next?.linked && c.next.requestId === requestId) {
    const mimeType = String(p.response.mimeType || '');
    c.doc = { url: String(p.response.url || ''), status, mimeType, protocol: String(p.response.protocol || ''), statusText: String(p.response.statusText || ''), headers: p.response.headers ?? {}, at: Date.now() };
    if (status !== 200 || !/^(text\/html|application\/xhtml\+xml)$/i.test(mimeType.trim())) {
      emitStage2(tabId, { kind: 'round-stage2-doc', from: c.from, loaderId: c.next.loaderId, status, mimeType, url: c.doc.url });
    }
  }
  if (status === 412 && p.loaderId && p.frameId) {
    stage2Chains.set(tabId, { from: String(p.loaderId), frameId: String(p.frameId), at: Date.now(), next: null, order: 0, bytes: 0, seen: new Set() });
  }
}
/** loadingFinished：第 2 段的 200 HTML 收完了，取正文和返回头、Cookie 交给面板。是第 2 段的文档返回 true（暂存由这里删） */
function stage2DocFinished(tabId: number, requestId: string): boolean {
  const c = stage2Chains.get(tabId);
  if (!c?.next?.linked || c.next.requestId !== requestId || !c.doc) return false;
  const key = tabId + '|' + requestId;
  const doc = c.doc;
  const from = c.from, loaderId = c.next.loaderId;
  if (doc.status !== 200 || !/^(text\/html|application\/xhtml\+xml)$/i.test(doc.mimeType.trim())) return false;
  void (async () => {
    let html: string | null = null;
    try { html = bodyText(await sendCommand(tabId, 'Network.getResponseBody', { requestId }, 5000)); } catch { /* 已经换了文档：取不到 */ }
    const meta = await roundMetaOf(key, { url: doc.url, loaderId, protocol: doc.protocol, statusText: doc.statusText, headers: doc.headers, at: doc.at });
    docReqCookies.delete(key);
    challengeExtra.delete(key);
    docUa.delete(key);
    markRoundDone(key);
    // url：返回到的地址（经过重定向时是最后那一个，200.html 就是它的正文）
    if (html === null) { emitStage2(tabId, { kind: 'round-stage2-doc', from, loaderId, status: doc.status, mimeType: doc.mimeType, url: doc.url, why: '200 的正文没取到（页面又换了文档，浏览器不留了）' }); return; }
    emitStage2(tabId, { kind: 'round-stage2-doc', from, loaderId, status: doc.status, mimeType: doc.mimeType, url: doc.url, html: html.slice(0, STAGE2_HTML_MAX), ...(html.length > STAGE2_HTML_MAX ? { truncated: true } : {}), meta });
  })().catch(() => { /* 取不到：不当出错 */ });
  return true;
}
/** loadingFinished：第 2 段的外链脚本，取源码；合起来超过 20 MB 的不取 */
function stage2ScriptFinished(tabId: number, requestId: string): void {
  const key = tabId + '|' + requestId;
  const s = stage2Scripts.get(key);
  if (!s) return;
  stage2Scripts.delete(key);
  const base = { kind: 'round-stage2-script', from: s.chain.from, loaderId: s.chain.next?.loaderId ?? '', order: s.order, url: s.url };
  void sendCommand(tabId, 'Network.getResponseBody', { requestId }, 5000).then((r: any) => {
    const source = bodyText(r);
    const b = utf8Len(source);
    if (s.chain.bytes + b > STAGE2_MAX_BYTES) { emitStage2(tabId, { ...base, dropped: STAGE2_CAP_BYTES }); return; }
    s.chain.bytes += b;
    emitStage2(tabId, { ...base, source });
  }).catch(() => emitStage2(tabId, { ...base, dropped: '取不到源码（浏览器已经不留这个脚本了）' }));
}
/** loadingFailed：第 2 段的脚本、文档加载失败 */
function stage2Failed(tabId: number, requestId: string, errorText: string): void {
  const key = tabId + '|' + requestId;
  const s = stage2Scripts.get(key);
  if (s) {
    stage2Scripts.delete(key);
    emitStage2(tabId, { kind: 'round-stage2-script', from: s.chain.from, loaderId: s.chain.next?.loaderId ?? '', order: s.order, url: s.url, dropped: '加载失败' + (errorText ? '（' + errorText + '）' : '') });
  }
  const c = stage2Chains.get(tabId);
  if (c?.next && c.next.requestId === requestId) {
    if (c.next.linked) emitStage2(tabId, { kind: 'round-stage2-doc', from: c.from, loaderId: c.next.loaderId, status: c.doc?.status ?? 0, mimeType: c.doc?.mimeType ?? '', why: '接着那次加载失败了' + (errorText ? '（' + errorText + '）' : '') });
    // 还没返回就取消了（页面又发起了一次导航，前一次被顶掉）：空出位置，412 之后真正接着来的那次加载还算第 2 段
    if (!c.doc) { c.next = null; c.order = 0; c.bytes = 0; c.seen.clear(); }
  }
}
/** 2026-12-06 同花顺：报过 Network.requestServedFromCache 的请求（tabId|requestId），返回到了就删 */
const servedFromCache = new Set<string>();
/** Network.getResponseBody 的结果转成文字 */
const bodyText = (r: any): string => {
  const s = String(r?.body ?? '');
  return r?.base64Encoded ? new TextDecoder().decode(Uint8Array.from(atob(s), (c) => c.charCodeAt(0))) : s;
};
/** 每个标签页最近的请求：地址、类型、所在文档（Set-Cookie 到的时候查是哪个返回设的）。最多留 3000 个 */
const reqMeta = new Map<number, Map<string, { url: string; type: string; documentURL: string }>>();
function reqMetaOf(tabId: number): Map<string, { url: string; type: string; documentURL: string }> {
  let m = reqMeta.get(tabId);
  if (!m) { m = new Map(); reqMeta.set(tabId, m); }
  if (m.size > 3000) for (const k of [...m.keys()].slice(0, 1000)) m.delete(k);
  return m;
}
/**
 * 返回头里的 Set-Cookie：每个 Cookie 的名字（区分大小写）和有没有 HttpOnly。值不要。
 * 原始返回头里同名的头只有一个键（大小写不定），多个 Set-Cookie 用换行连在一起
 */
/** 2026-12-06 华能电商（瑞数）：服务器发的种子 Cookie 有效期 10 年，要写出来；只要过期时间（Max-Age 或 Expires），值照旧不要 */
function setCookieNamesOf(headers: unknown): { name: string; httpOnly: boolean; expires?: number }[] {
  if (!headers || typeof headers !== 'object') return [];
  const now = Date.now();
  const out: { name: string; httpOnly: boolean; expires?: number }[] = [];
  for (const [k, v] of Object.entries(headers as Record<string, unknown>)) {
    if (k.toLowerCase() !== 'set-cookie') continue;
    for (const line of String(v).split('\n')) {
      const eq = line.indexOf('=');
      const name = (eq > 0 ? line.slice(0, eq) : '').trim();
      if (!name || out.length >= 60) continue;
      const expires = setCookieExpiry(line, now);
      out.push({ name, httpOnly: /;\s*httponly\s*(?:;|$)/i.test(line), ...(expires !== null ? { expires } : {}) });
    }
  }
  return out;
}
/** 发出请求时的调用栈（含异步之前的部分，最多 40 帧） */
function framesOf(stack: any): RequestFrame[] {
  const frames: RequestFrame[] = [];
  let st = stack;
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
  return frames;
}
/**
 * 转给面板的请求：方法、地址、类型、发起方（页面脚本、HTML 解析……）、发出时的调用栈、请求头与正文（最多 32 KB）。
 * 2026-12-06 用户：「如果我要的请求不是XHR呢，所以在设置里全部、Fetch/XHR、文档、字体、套接字、Wasm，这些，默认勾选的是Fetch/XHR」。
 * 原来只转页面脚本发出的（XHR、fetch、sendBeacon、脚本插入的 <script>（JSONP）、打点图片、EventSource）；现在什么类型都转，面板按设置筛选。
 * data:、blob:、扩展自己的地址不是网络请求，不转
 */
function networkRequestOf(p: any): NetworkRequestInfo | null {
  if (!p || !p.request) return null;
  const url = String(p.request.url || '');
  if (/^(data|blob|chrome-extension|about|chrome):/i.test(url)) return null;
  const frames = framesOf(p.initiator && p.initiator.stack);
  // 2026-12-02 路线第 2 项：请求头（页面脚本设的，Cookie 不在这里）与正文，给「请求」页拆字段、查是哪里写的
  const headers = p.request.headers && typeof p.request.headers === 'object' ? Object.entries(p.request.headers as Record<string, unknown>).map(([name, value]) => ({ name, value: String(value) })) : [];
  const body = postBodyOf(p.request);
  return {
    requestId: String(p.requestId), method: String(p.request.method || ''), url, type: String(p.type || 'Other'), time: typeof p.wallTime === 'number' ? Math.round(p.wallTime * 1000) : Date.now(), frames, headers,
    initiatorType: String(p.initiator?.type || ''), ...(p.documentURL ? { documentURL: String(p.documentURL) } : {}),
    // 2026-12-06 spa14：服务器重定向之后浏览器跟着发的这一次（同一个 requestId，带着前一次的返回头）：发起方是 other，没有调用栈
    ...(p.redirectResponse ? { redirectFrom: { url: String(p.redirectResponse.url || ''), status: Number(p.redirectResponse.status) || 0 } } : {}),
    ...(body !== null ? { postData: body.slice(0, POST_DATA_MAX), ...(body.length > POST_DATA_MAX ? { postDataTruncated: true } : {}) } : p.request.hasPostData ? { postDataTruncated: true } : {}),
  };
}

/**
 * 请求正文。2026-12-05 ccprec：正文是二进制密文（application/x-honsan-crypto-v3）。postData 是 Chrome 转好的字符串：
 * UTF-8 读得通的按 UTF-8，读不通的按 Latin-1（每个字节一个字符）——实测与 postDataEntries 的字节一一相同。
 * 有 postDataEntries（字节的 Base64）时按字节自己转：读不通 UTF-8 的写成每个字节一个字符，保证面板拿到的二进制一个字节不差
 */
function postBodyOf(req: any): string | null {
  const entries = Array.isArray(req.postDataEntries) ? req.postDataEntries : null;
  // 太大的（上传文件之类）不转：面板只看前 32 KB，用 postData
  if (entries && entries.length > 0 && entries.every((e: any) => typeof e?.bytes === 'string') && entries.reduce((n: number, e: any) => n + e.bytes.length, 0) <= 4_000_000) {
    try {
      let bin = '';
      for (const e of entries) bin += atob(e.bytes);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      try { return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes); } catch { return bin; }
    } catch { /* 不是 Base64：用 postData */ }
  }
  return typeof req.postData === 'string' ? req.postData : null;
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
    // 2026-12-04：面板据此知道这次停在哪些插件断点上（放开正停着的断点时接着继续执行）
    hitBreakpoints: Array.isArray(params.hitBreakpoints) ? params.hitBreakpoints.map(String) : [],
  };

  log(tabId, 'info', `已暂停 (${reason})`);
  emit(tabId, { type: 'debugger-event', event: { kind: 'paused', info } });
}

function handleScriptParsed(tabId: number, params: any): void {
  let metas = scriptMeta.get(tabId);
  if (!metas) { metas = new Map(); scriptMeta.set(tabId, metas); }
  metas.set(String(params.scriptId), { ...(params.hash ? { hash: String(params.hash) } : {}), url: params.url || '', startLine: params.startLine || 0, startColumn: params.startColumn || 0 });
  guardMutedStorm(tabId, '', params.hash);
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
