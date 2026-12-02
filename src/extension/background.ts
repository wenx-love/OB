/**
 * Background Service Worker (MV3)
 *
 * 负责：
 * 1. 静态还原消息路由（ping/pong）
 * 2. chrome.debugger API 封装（CDP 连接、事件转发）
 * 3. DevTools Panel 的长连接端口管理
 * 4. Phase 2 — 脚本自动发现与源码获取
 *
 * MV3 注意：Service Worker 可能被浏览器终止。
 * - chrome.debugger.onEvent / onDetach 在顶层注册，每次 SW 启动自动重新注册。
 * - panelPorts 是 ephemeral state，panel 通过 chrome.runtime.connect 重连。
 * - 只要 panel 保持 port 连接，SW 保持存活。
 */
import * as cdp from './debugger/cdp-client.js';
import { ScriptCollector } from './debugger/script-collector.js';
import { CaptureEngine } from './debugger/capture-engine.js';
import { ManualCapture } from './debugger/manual-capture.js';
import { discoverDecoders } from '../core/decoder-discovery.js';
import { computeCapturePlan } from '../core/capture-plan.js';
import { parseCode } from '../core/parser.js';
import { DEFAULT_STRATEGY, selectTargets, type CaptureStrategyConfig } from '../core/capture-strategy.js';
import type { PanelCommand, PanelCommandResponse, DebuggerPanelMessage } from './debugger/types.js';
import {
  createScopeState, filterTargetsToScope, handleInstrumentation, onScopePageReset, sourceMatchesScope, summarizeScope,
  type ScopeState,
} from './debugger/capture-scope.js';

// ── Port 管理 ──
// key: tabId, value: 与 panel 的长连接端口
const panelPorts = new Map<number, chrome.runtime.Port>();

// ── Phase 2: Script Collector（每个 tab 独立收集器）──
const scriptCollectors = new Map<number, ScriptCollector>();

function getOrCreateCollector(tabId: number): ScriptCollector {
  if (!scriptCollectors.has(tabId)) {
    scriptCollectors.set(tabId, new ScriptCollector());
  }
  return scriptCollectors.get(tabId)!;
}

// ── Phase 3: 运行时捕获引擎（每个 tab 独立）──
const captureEngines = new Map<number, CaptureEngine>();
// 每个 tab 的自动捕获策略（high 默认；medium/low 需用户显式开启）
const captureStrategies = new Map<number, CaptureStrategyConfig>();

// ── 手动断点捕获器（每个 tab 独立）──
const manualCaptures = new Map<number, ManualCapture>();
// 任务 A：本次自动捕获限定的目标脚本（普通面板入口必带；未带 scope 的显式多目标调用方保持旧语义）
const captureScopes = new Map<number, ScopeState>();

// 捕获模式：'auto' = 自动插桩和断点，'manual' = 只响应用户手动断点
const captureModes = new Map<number, 'auto' | 'manual'>();

function getOrCreateManualCapture(tabId: number): ManualCapture {
  let mc = manualCaptures.get(tabId);
  if (!mc) {
    mc = new ManualCapture(
      (method, params) => cdp.sendCommand(tabId, method, params),
      {},
      (scriptId) => getOrCreateCollector(tabId).getScript(scriptId)?.url ?? '',
    );
    manualCaptures.set(tabId, mc);
  }
  return mc;
}

function postPanel(tabId: number, msg: DebuggerPanelMessage): void {
  const port = panelPorts.get(tabId);
  if (!port) return;
  try {
    port.postMessage(msg);
  } catch {
    panelPorts.delete(tabId);
  }
}

function postCaptureState(tabId: number, extra: Record<string, unknown> = {}): void {
  const e = captureEngines.get(tabId);
  postPanel(tabId, {
    type: 'debugger-event',
    event: {
      kind: 'capture-state',
      active: e ? e.isActive() : false,
      breakpoints: e ? e.getBreakpointCount() : 0,
      stats: e ? e.getStats() : null,
      captures: e ? e.getCaptures() : [],
      stability: e ? e.getStability() : [],
      autoCaptureMinConfidence: captureStrategies.get(tabId)?.autoCaptureMinConfidence ?? 'high',
      scope: captureScopes.has(tabId) ? summarizeScope(captureScopes.get(tabId)!) : null,
      breakpointsByScript: e ? e.getBreakpointsByScript() : {},
      ...extra,
    } as any,
  });
}

function getOrCreateEngine(tabId: number): CaptureEngine {
  let e = captureEngines.get(tabId);
  if (!e) {
    e = new CaptureEngine(
      (method, params) => cdp.sendCommand(tabId, method, params),
      (ev) => postPanel(tabId, { type: 'debugger-event', event: { kind: 'capture-event', event: ev } }),
    );
    captureEngines.set(tabId, e);
  }
  return e;
}

// 暂停归属：根据捕获模式决定如何处理
cdp.setHooks({
  onPaused: (tabId, params) => {
    const mode = captureModes.get(tabId) || 'manual'; // 默认手动模式
    const e = captureEngines.get(tabId);
    
    // 自动模式：只处理自己设置的断点
    if (mode === 'auto') {
      if (!e || !e.ownsPause(params)) return false;
      void e.onPaused(params);
      return true;
    }
    
    // 手动模式：处理用户手动断点
    if (mode === 'manual') {
      // 如果是自动引擎的断点，忽略（防止冲突）
      if (e && e.ownsPause(params)) return false;
      
      const mc = getOrCreateManualCapture(tabId);
      if (mc.isEnabled()) {
        void mc.onManualPause(params).then((result) => {
          if (result.handled && result.record) {
            postPanel(tabId, {
              type: 'debugger-event',
              event: {
                kind: 'manual-capture',
                record: result.record,
              } as any,
            });
          }
        }).catch((err: any) => {
          postPanel(tabId, {
            type: 'debugger-event',
            event: {
              kind: 'log',
              level: 'error',
              message: '手动断点捕获失败: ' + (err && err.message ? err.message : String(err)),
            },
          });
        });
      }
      
      // 返回 false，让暂停事件继续转发到面板（不自动 resume）
      return false;
    }
    
    return false;
  },
  // 插桩暂停：目标脚本即将执行。只在自动模式且引擎激活时启用
  onInstrumentation: async (tabId, params) => {
    const mode = captureModes.get(tabId) || 'manual';
    // 手动模式不使用插桩断点
    if (mode === 'manual') return;
    
    const e = captureEngines.get(tabId);
    if (!e || !e.isActive()) return;
    const scriptId: string | undefined = params?.data?.scriptId;
    if (!scriptId) {
      postPanel(tabId, { type: 'debugger-event', event: { kind: 'log', level: 'warn', message: '插桩暂停没有携带 scriptId，已跳过' } });
      return;
    }
    const scope = captureScopes.get(tabId) ?? null;
    const statusBefore = scope?.status;
    const log = (level: 'info' | 'warn' | 'error', message: string) =>
      postPanel(tabId, { type: 'debugger-event', event: { kind: 'log', level, message } });
    let armResult: { skipped: any[]; errors: string[] } | null = null;
    const outcome = await handleInstrumentation(scope, scriptId, {
      getUrl: (id) => getOrCreateCollector(tabId).getScript(id)?.url ?? '',
      getSource: (id) => cdp.getScriptSource(tabId, id),
      buildTargets: (id, url, source) => {
        const d = discoverDecoders(source, id, url);
        if (!d.analyzed) throw new Error(d.error ?? '未知错误');
        const cfg = captureStrategies.get(tabId) ?? DEFAULT_STRATEGY;
        const picked = selectTargets(d.candidates, cfg);
        if (picked.length === 0) return [];
        const ast = parseCode(source);
        return picked.map((c) => ({ scriptId: id, scriptUrl: url, functionName: c.name as string, plan: computeCapturePlan(source, c.location.start, ast) }));
      },
      arm: async (targets) => {
        // 取源码/分析期间用户已停止或换了目标：不能让 start() 重新激活引擎
        if (!e.isActive() || (captureScopes.get(tabId) ?? null) !== scope) return { set: 0, skipped: [], errors: ['捕获已停止或目标已变更，未布点'] };
        const r = await e.start(targets);
        armResult = r;
        return r;
      },
      // 歧义或迟到：撤销该脚本的断点、待处理观测与捕获记录，使其证据退出预检和应用
      disarm: (id) => {
        const r = e.revokeScript(id);
        log('warn', `插桩：已撤销脚本 ${id} 的 ${r.breakpoints} 个断点与 ${r.captures} 条捕获记录`);
      },
      log,
    });
    // 捕获已停止或目标已换（异步期间用户点了停止/重新开始）：结果不再上报
    if ((captureScopes.get(tabId) ?? null) !== scope) return;
    if (outcome.kind === 'armed') {
      postCaptureState(tabId, { skipped: armResult!.skipped, errors: armResult!.errors });
    } else if (scope && (scope.status !== statusBefore || outcome.revoked?.length)) {
      postCaptureState(tabId);
    }
  },
  onResumed: (tabId) => {
    captureEngines.get(tabId)?.onResumed();
    manualCaptures.get(tabId)?.onResumed();
  },
  onReset: (tabId, reason) => {
    // 页面刷新/导航：旧 scriptId 全部失效，清理脚本收集器（Phase 2 要求刷新后清理旧脚本状态）
    if (reason.startsWith('page')) scriptCollectors.get(tabId)?.clear();
    // 手动模式保存的暂停调用栈随页面重置 / 调试器断开一并失效
    manualCaptures.get(tabId)?.onReset();
    // 目标的旧 scriptId 与位置证据随文档一起失效，等待新文档中唯一的同源码脚本重新绑定
    if (reason.startsWith('page')) {
      const scope = captureScopes.get(tabId);
      if (scope) onScopePageReset(scope);
    }
    const e = captureEngines.get(tabId);
    if (e) {
      // 用户仍在捕获时，保留激活状态（否则新文档的插桩钩子会失效，顶层立即执行调用又会漏掉）
      if (captureStrategies.has(tabId)) e.softReset(reason);
      else e.reset(reason);
    }
    postCaptureState(tabId, { resetReason: reason });
  },
});

// 标签页关闭：清理引擎和脚本收集器
/** 停止一个标签页的自动捕获：面板的「停止捕获」按钮与全局快捷键共用 */
async function stopAutoCapture(tabId: number): Promise<void> {
  captureStrategies.delete(tabId);
  captureScopes.delete(tabId);
  const engine = captureEngines.get(tabId);
  if (engine) await engine.stop();
  // 停止自动捕获：回到手动断点模式，并移除插桩断点，不再打扰页面执行
  captureModes.set(tabId, 'manual');
  await cdp.setInstrumentation(tabId, false);
  postCaptureState(tabId);
}

/**
 * 2026-11-28 用户实测反馈：自动捕获时页面频繁暂停，DevTools 一直跳回 Sources，进不了面板点「停止捕获」。
 * 全局快捷键（manifest 的 commands.stop-capture，默认 Ctrl+Shift+9）停止所有标签页正在进行的自动捕获，不需要打开面板。
 * 返回被停止的标签页编号；测试钩子也调用这个函数。
 */
async function handleStopCommand(command: string): Promise<number[]> {
  if (command !== 'stop-capture') return [];
  const active = Array.from(captureEngines.entries()).filter(([, e]) => e.isActive()).map(([id]) => id);
  for (const tabId of active) {
    try {
      await stopAutoCapture(tabId);
      postPanel(tabId, { type: 'debugger-event', event: { kind: 'log', level: 'warn', message: '已用快捷键停止自动捕获：断点已移除，页面已恢复运行' } });
    } catch (e: any) {
      postPanel(tabId, { type: 'debugger-event', event: { kind: 'log', level: 'error', message: '快捷键停止捕获失败：' + String(e && e.message ? e.message : e) } });
    }
  }
  return active;
}

// 在顶层注册，Service Worker 每次启动都会重新挂上
chrome.commands?.onCommand.addListener((command: string) => { void handleStopCommand(command); });

chrome.tabs.onRemoved.addListener((tabId) => {
  captureEngines.get(tabId)?.reset('tab closed');
  captureEngines.delete(tabId);
  scriptCollectors.delete(tabId);
  // 手动捕获器、捕获模式、捕获策略也按标签页保存：不清理会让已关闭的标签页一直占着这些 Map 里的条目
  manualCaptures.get(tabId)?.onReset();
  manualCaptures.delete(tabId);
  captureModes.delete(tabId);
  captureStrategies.delete(tabId);
  captureScopes.delete(tabId);
});

// ── CDP 事件 → Panel 转发 + 脚本收集 ──
cdp.addEventListener((tabId, msg) => {
  const port = panelPorts.get(tabId);

  // Phase 2: 拦截 script-parsed 事件，自动收集脚本
  if (msg.type === 'debugger-event' && msg.event.kind === 'script-parsed') {
    const collector = getOrCreateCollector(tabId);
    const script = collector.addScript(msg.event.info);
    // 2026-11-30 nhsa 实测：断点时每次在帧里求值都会产生一段几十字符的匿名脚本，原来每段都取源码、交给面板做静态分析，
    // 拖慢了逐个求值（每个约 0.7 秒）。没有 URL、只有一行、不到 500 个字符的脚本不可能是混淆解码器：记下但不取源码、不通知面板
    const info = msg.event.info;
    // 2026-12-01 jianyu360：反调试每隔一会儿 Function("debugger") 生成一段 3、4 行的匿名脚本，原来只看「一行」放过了它们，
    // 几千段排进分析队列把上限 64 占满，用户选中的脚本反而被拒。按 CDP 给的长度判断，不看行数
    const tiny = !!script && info.url === '' && (typeof info.length === 'number'
      ? info.length < 500
      : info.endLine === info.startLine && info.endColumn - info.startColumn < 500);
    if (script && !tiny) {
      // 新脚本，自动获取源码
      cdp.getScriptSource(tabId, script.scriptId)
        .then(source => {
          collector.setScriptSource(script.scriptId, source);
          script.source = source;
          // 通知 panel
          if (port) {
            port.postMessage({
              type: 'debugger-event',
              event: { kind: 'script-discovered', script },
            } satisfies DebuggerPanelMessage);
          }
        })
        .catch(err => {
          console.warn(`[OB-Recover] 获取脚本 ${script.scriptId} 源码失败:`, err.message);
          collector.setScriptSource(script.scriptId, '');
        });
    }
  }

  if (port) {
    try {
      port.postMessage(msg);
    } catch {
      // port 已失效（SW 重启期间）
      panelPorts.delete(tabId);
    }
  }
});

// ── Panel Port 连接 ──
chrome.runtime.onConnect.addListener((port) => {
  if (!port.name.startsWith('ob-recover-panel-')) return;

  const tabId = parseInt(port.name.replace('ob-recover-panel-', ''), 10);
  if (isNaN(tabId)) return;

  panelPorts.set(tabId, port);

  // Panel 断开时清理
  port.onDisconnect.addListener(() => {
    panelPorts.delete(tabId);
    // 不自动 detach：用户可能只是刷新 DevTools 面板
  });

  // 处理来自 panel 的命令
  port.onMessage.addListener(async (msg: PanelCommand) => {
    await handlePanelCommand(msg, port);
  });

  // 发送当前状态给刚连接的 panel
  const status = cdp.getStatus(tabId);
  port.postMessage({
    type: 'debugger-event',
    event: { kind: 'status-changed', status },
  } satisfies DebuggerPanelMessage);
});

/** 限定目标的开始请求被拒绝：既写日志，也让面板捕获区显示具体原因，引擎保持原状 */
function rejectScopedStart(tabId: number, reason: string): void {
  postPanel(tabId, { type: 'debugger-event', event: { kind: 'log', level: 'error', message: reason } });
  postCaptureState(tabId, { errors: [reason] });
}

// ── 命令处理 ──
async function handlePanelCommand(
  msg: PanelCommand,
  port: chrome.runtime.Port,
): Promise<void> {
  try {
    switch (msg.type) {
      case 'ping': {
        port.postMessage({ type: 'pong' });
        break;
      }

      case 'debugger-connect': {
        // 插桩断点只在自动捕获引擎激活时需要；手动断点模式下连接不设置任何断点
        await cdp.attach(msg.tabId, { instrumentation: !!captureEngines.get(msg.tabId)?.isActive() });
        break;
      }

      case 'debugger-disconnect': {
        await cdp.detach(msg.tabId);
        break;
      }

      case 'debugger-resume': {
        await cdp.resume(msg.tabId);
        break;
      }

      case 'debugger-set-skip-statements': {
        cdp.setSkipDebuggerStatements(msg.tabId, msg.enabled);
        break;
      }

      case 'debugger-get-source': {
        const source = await cdp.getScriptSource(msg.tabId, msg.scriptId);
        const response: PanelCommandResponse = { ok: true, data: { source } };
        port.postMessage({ type: 'get-source-response', ...response });
        break;
      }

      case 'debugger-get-status': {
        const status = cdp.getStatus(msg.tabId);
        port.postMessage({
          type: 'debugger-event',
          event: { kind: 'status-changed', status },
        } satisfies DebuggerPanelMessage);
        break;
      }

      case 'debugger-list-scripts': {
        const collector = getOrCreateCollector(msg.tabId);
        const scripts = collector.getAllScripts();
        const stats = collector.getStats();
        const response: PanelCommandResponse = { ok: true, data: { scripts, stats } };
        port.postMessage({ type: 'list-scripts-response', ...response });
        break;
      }

      case 'capture-start': {
        if (cdp.getStatus(msg.tabId) !== 'connected') {
          throw new Error('调试器未连接，无法开始运行时捕获。请先点击“连接”；若连接失败，请查看日志中 Chrome 返回的具体错误（例如同一标签页已被另一个调试器客户端占用）。');
        }
        let targets = msg.targets;
        const dropped: { functionName: string; scriptId: string; reason: string }[] = [];
        if (msg.scope) {
          // 一次捕获固定一个目标：先核对所选脚本在当前文档中仍然有效且源码一致
          if (captureEngines.get(msg.tabId)?.isActive() && captureScopes.has(msg.tabId)) {
            return rejectScopedStart(msg.tabId, `已有进行中的捕获（目标 ${captureScopes.get(msg.tabId)!.boundScriptId ?? '等待重新绑定'}），请先停止再开始新的捕获`);
          }
          const known = getOrCreateCollector(msg.tabId).getScript(msg.scope.scriptId);
          if (!known) return rejectScopedStart(msg.tabId, `所选脚本 ${msg.scope.scriptId} 不在当前文档中（页面可能已刷新），请重新选择脚本`);
          if ((known.url ?? '') !== msg.scope.scriptUrl) return rejectScopedStart(msg.tabId, `所选脚本 ${msg.scope.scriptId} 的 URL 与当前文档不一致，请重新选择脚本`);
          const liveSource = await cdp.getScriptSource(msg.tabId, msg.scope.scriptId);
          if (!sourceMatchesScope(msg.scope, liveSource ?? '')) return rejectScopedStart(msg.tabId, `所选脚本 ${msg.scope.scriptId} 的源码与运行时不一致（同 URL 不同源码或已过期），请重新选择脚本`);
          const f = filterTargetsToScope(targets, msg.scope);
          targets = f.kept;
          for (const t of f.dropped) dropped.push({ functionName: t.functionName, scriptId: t.scriptId, reason: '不属于本次捕获目标，未布点' });
          captureScopes.set(msg.tabId, createScopeState(msg.scope));
        } else {
          captureScopes.delete(msg.tabId);
        }
        captureStrategies.set(msg.tabId, { autoCaptureMinConfidence: msg.autoCaptureMinConfidence ?? 'high' });
        // 用户显式开始自动捕获：切到自动模式，否则引擎自己的断点暂停会被手动分支放过，页面会卡住
        captureModes.set(msg.tabId, 'auto');
        const engine = getOrCreateEngine(msg.tabId);
        const result = await engine.start(targets);
        await cdp.setInstrumentation(msg.tabId, true);
        postCaptureState(msg.tabId, { skipped: result.skipped.concat(dropped), errors: result.errors });
        break;
      }

      case 'capture-stop': {
        await stopAutoCapture(msg.tabId);
        break;
      }

      case 'capture-clear': {
        captureEngines.get(msg.tabId)?.clear();
        postCaptureState(msg.tabId);
        break;
      }

      case 'capture-get-state': {
        postCaptureState(msg.tabId);
        break;
      }

      case 'capture-set-mode': {
        const newMode = msg.mode as 'auto' | 'manual';
        captureModes.set(msg.tabId, newMode);
        if (newMode === 'manual') {
          // 切到手动模式：停掉自动引擎并移除插桩断点，否则引擎自己的断点暂停会让页面卡住
          const running = captureEngines.get(msg.tabId);
          if (running && running.isActive()) {
            captureStrategies.delete(msg.tabId);
            captureScopes.delete(msg.tabId);
            await running.stop();
            postCaptureState(msg.tabId);
          }
          await cdp.setInstrumentation(msg.tabId, false);
        }
        postPanel(msg.tabId, {
          type: 'debugger-event',
          event: {
            kind: 'log',
            level: 'info',
            message: `已切换到${newMode === 'auto' ? '自动' : '手动'}捕获模式`,
          },
        });
        // 同时发送模式状态
        postPanel(msg.tabId, {
          type: 'debugger-event',
          event: {
            kind: 'mode-changed',
            mode: newMode,
          } as any,
        });
        break;
      }

      case 'capture-get-mode': {
        const currentMode = captureModes.get(msg.tabId) || 'manual';
        postPanel(msg.tabId, {
          type: 'debugger-event',
          event: {
            kind: 'mode-changed',
            mode: currentMode,
          } as any,
        });
        break;
      }

      case 'manual-capture-get-records': {
        const mc = manualCaptures.get(msg.tabId);
        const records = mc ? mc.getRecords() : [];
        const response: PanelCommandResponse = { ok: true, data: { records } };
        port.postMessage({ type: 'manual-capture-records-response', ...response });
        break;
      }

      case 'manual-capture-clear': {
        manualCaptures.get(msg.tabId)?.clear();
        postPanel(msg.tabId, {
          type: 'debugger-event',
          event: { kind: 'log', level: 'info', message: '已清空手动捕获记录' },
        });
        break;
      }

      case 'manual-capture-get-frames': {
        const mc = manualCaptures.get(msg.tabId);
        const data = mc ? mc.getFrames() : { success: false, error: '当前没有处于暂停状态的调用栈（未收到用户断点暂停）' };
        port.postMessage({ type: 'manual-capture-frames-response', ok: true, data });
        break;
      }

      case 'manual-capture-get-scopes': {
        const mc = manualCaptures.get(msg.tabId);
        const data = mc ? await mc.getScopes(msg.frameIndex, msg.pauseId, msg.expandObjects === true) : { success: false, error: '当前没有处于暂停状态的调用栈（未收到用户断点暂停）' };
        port.postMessage({ type: 'manual-capture-scopes-response', ok: true, data });
        break;
      }

      case 'manual-capture-evaluate': {
        const mc = getOrCreateManualCapture(msg.tabId);
        const result = await mc.evaluateOnFrame({ callFrameId: msg.callFrameId, frameIndex: msg.frameIndex, pauseId: msg.pauseId }, msg.expression, { full: msg.full === true });
        const response: PanelCommandResponse = { ok: true, data: result };
        port.postMessage({ type: 'manual-capture-evaluate-response', ...response });
        break;
      }

      // 2026-12-02 用户：点开行尾黄色的值，对象也要完整（按断点时读到的对象句柄取完整写法，只在同一次暂停里有效）
      case 'manual-capture-full-object': {
        const mc = manualCaptures.get(msg.tabId);
        const data = mc ? await mc.fullObject(msg.objectId, msg.pauseId) : { success: false, error: '当前没有处于暂停状态的调用栈' };
        port.postMessage({ type: 'manual-capture-full-object-response', ok: true, data });
        break;
      }

      case 'manual-capture-read-cache': {
        const mc = manualCaptures.get(msg.tabId);
        const data = mc
          ? await mc.readClosureCache(msg.frameIndex, msg.fnExpression, msg.cacheName, msg.arrayName, msg.arrayIndex, msg.pauseId)
          : { success: false, error: '当前没有处于暂停状态的调用栈（未收到用户断点暂停）' };
        port.postMessage({ type: 'manual-capture-read-cache-response', ok: true, data });
        break;
      }

      default: {
        console.warn('[OB-Recover background] Unknown command:', (msg as any).type);
      }
    }
  } catch (err: any) {
    console.error('[OB-Recover background] Command error:', err.message);
    try {
      port.postMessage({
        type: 'debugger-event',
        event: { kind: 'log', level: 'error', message: err.message },
      } satisfies DebuggerPanelMessage);
    } catch {
      // port 已断开，忽略
    }
  }
}

// ── 保留原有静态还原消息路由 ──
chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message.type === 'ping') {
    sendResponse({ type: 'pong' });
  }
});

// ── 扩展集成测试钩子 ──
// 仅从本扩展的 service worker 上下文可达（外部需先 CDP attach 到 SW 才能看到），
// 不改变任何生产行为：它只是把既有的 handlePanelCommand / 引擎状态暴露出来，
// 供 scripts/extension-integration.ts 驱动真实代码路径（真实 chrome.debugger 调用）。
(globalThis as any).__obRecoverTest = {
  handlePanelCommand,
  /** 与全局快捷键相同的处理（验收用：系统按键无法经 CDP 模拟） */
  handleStopCommand,
  registerPort(tabId: number, port: any) { panelPorts.set(tabId, port); },
  unregisterPort(tabId: number) { panelPorts.delete(tabId); },
  getCaptureState(tabId: number) {
    const e = captureEngines.get(tabId);
    if (!e) return null;
    return {
      active: e.isActive(),
      breakpoints: e.getBreakpointCount(),
      breakpointsByScript: e.getBreakpointsByScript(),
      scope: captureScopes.has(tabId) ? summarizeScope(captureScopes.get(tabId)!) : null,
      stats: e.getStats(),
      captures: e.getCaptures(),
      stability: e.getStability(),
    };
  },
  getStatus(tabId: number) { return cdp.getStatus(tabId); },
};
