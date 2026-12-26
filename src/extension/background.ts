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
 * - 打开 Port 本身不保证 SW 存活；面板定期确认当前端口仍能双向通信。
 */
import * as cdp from './debugger/cdp-client.js';
import { ScriptCollector } from './debugger/script-collector.js';
import { isTinyAnonymous, tinyKey, RecentTiny, TinyForward } from './debugger/tiny-scripts.js';
import { ManualCapture } from './debugger/manual-capture.js';
import { VmTracer } from './debugger/vm-tracer.js';
import { CallRecorder, isFirstStatementPause } from './debugger/call-recorder.js';
import { CallFinisher, type FinishHooks } from './debugger/finish-call.js';
import { CallWatcher } from './debugger/watch-call.js';
import { LiveReader } from './debugger/live-read.js';
import { wasmBytesKey, type WasmModuleFuncs } from './debugger/wasm-frames.js';
import { exportedFunctions, type WasmFunc } from '../core/wasm-code.js';
import type { PanelCommand, PanelCommandResponse, DebuggerPanelMessage } from './debugger/types.js';

// ── Port 管理 ──
// key: tabId, value: 与 panel 的长连接端口
const panelPorts = new Map<number, chrome.runtime.Port>();

// ── Phase 2: Script Collector（每个 tab 独立收集器）──
const scriptCollectors = new Map<number, ScriptCollector>();

/** 很短的匿名脚本（每个 tab）：记着最近哪些，怎么转给面板（来得太密的只转最新一份，见 tiny-scripts.ts） */
const tinyScripts = new Map<number, { recent: RecentTiny; forward: TinyForward<DebuggerPanelMessage> }>();
function tinyOf(tabId: number): { recent: RecentTiny; forward: TinyForward<DebuggerPanelMessage> } {
  let t = tinyScripts.get(tabId);
  if (!t) {
    t = { recent: new RecentTiny(), forward: new TinyForward((m) => { if (forwardChain.has(tabId)) queueForward(tabId, async () => postPanel(tabId, m)); else postPanel(tabId, m); }) };
    tinyScripts.set(tabId, t);
  }
  return t;
}
/** 页面换了、断开了、标签页关了：攒着没转的是旧页面的，不要了 */
function forgetTiny(tabId: number): void {
  tinyScripts.get(tabId)?.forward.clear();
  tinyScripts.delete(tabId);
}

function getOrCreateCollector(tabId: number): ScriptCollector {
  if (!scriptCollectors.has(tabId)) {
    scriptCollectors.set(tabId, new ScriptCollector());
  }
  return scriptCollectors.get(tabId)!;
}

// ── 手动断点捕获器（每个 tab 独立）──
// 2026-12-02 用户：「capture这个模块我感觉用不到，能不能不要了」。自动捕获（插件自己布断点、插桩）已去掉，只响应用户在 Sources 里下的断点
const manualCaptures = new Map<number, ManualCapture>();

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

// ── 2026-12-06 spa14：页面里的 WASM 模块（调试器报的脚本编号、地址、字节）──
// 虚拟机记录、记录加密调用按字节里的位置在导出函数的入口、出口下断点（原来查堆找 WebAssembly.Instance，spa14 上这个命令一直不返回）
const wasmMods = new Map<number, Map<string, { url: string; bytes: Uint8Array; funcs?: WasmFunc[] | null; key?: string }>>();
function wasmExportsOf(tabId: number): WasmModuleFuncs[] {
  const out: WasmModuleFuncs[] = [];
  for (const [scriptId, m] of wasmMods.get(tabId) ?? []) {
    // 第一次要用时才读导出函数（页面加载时不占后台）
    if (m.funcs === undefined) { try { m.funcs = exportedFunctions(m.bytes); } catch { m.funcs = null; } }
    // 哪一份模块：有网址的是网址；data: 地址（整个模块的 Base64）和没有网址的按字节认（刷新后同样的字节再编译一次还认得）
    m.key ??= /^https?:/i.test(m.url) ? m.url : wasmBytesKey(m.bytes);
    if (m.funcs?.length) out.push({ scriptId, url: m.url, funcs: m.funcs, key: m.key });
  }
  return out;
}

// ── 2026-12-04 路线第 6 项：虚拟机记录（用户点「开始记录」才设断点；每个 tab 一个）──
const vmTracers = new Map<number, VmTracer>();
function getOrCreateTracer(tabId: number): VmTracer {
  let vt = vmTracers.get(tabId);
  if (!vt) {
    vt = new VmTracer((method, params) => cdp.sendCommand(tabId, method, params), {
      emit: (event) => postPanel(tabId, { type: 'debugger-event', event }),
      quiet: (method, stop) => cdp.sendQuiet(tabId, method, stop),
      panelAlive: () => panelPorts.has(tabId),
      wasm: () => wasmExportsOf(tabId),
    });
    vmTracers.set(tabId, vt);
  }
  return vt;
}

// ── 2026-12-05 记录加密调用（用户点「记录加密调用」才设断点；每个 tab 一个）──
const callRecorders = new Map<number, CallRecorder>();
function getOrCreateRecorder(tabId: number): CallRecorder {
  let cr = callRecorders.get(tabId);
  if (!cr) {
    cr = new CallRecorder((method, params) => cdp.sendCommand(tabId, method, params), {
      emit: (event) => postPanel(tabId, { type: 'debugger-event', event }),
      quiet: (method, stop) => cdp.sendQuiet(tabId, method, stop),
      log: (level, message) => postPanel(tabId, { type: 'debugger-event', event: { kind: 'log', level, message } }),
      wasm: () => wasmExportsOf(tabId),
      script: (scriptId) => {
        const x = scriptCollectors.get(tabId)?.getScript(scriptId);
        const from = cdp.scriptFrom(tabId, scriptId);
        return x ? { source: x.source || null, startLine: x.startLine, startColumn: x.startColumn, hash: cdp.scriptHash(tabId, scriptId), url: x.url, ...(from ? { from } : {}) } : null;
      },
      scriptsAt: (url) => (scriptCollectors.get(tabId)?.getAllScripts() ?? []).filter((x) => x.url === url).map((x) => x.scriptId),
    });
    callRecorders.set(tabId, cr);
  }
  return cr;
}

// ── 2026-12-16 「复现代码」：等用户选中的这次调用 await 出结果（点了才下临时断点；每个 tab 一个）──
const callFinishers = new Map<number, CallFinisher>();
const finishHooks = (tabId: number): Omit<FinishHooks, 'emit'> => ({
  resume: () => cdp.resume(tabId),
  quiet: (stop) => cdp.sendQuiet(tabId, 'Debugger.resume', stop),
  deliver: (params) => cdp.redeliver(tabId, params),
  held: () => manualCaptures.get(tabId)?.isPaused() ?? false,
});
function getOrCreateFinisher(tabId: number): CallFinisher {
  let cf = callFinishers.get(tabId);
  if (!cf) {
    cf = new CallFinisher((method, params, timeoutMs) => cdp.sendCommand(tabId, method, params, timeoutMs), { ...finishHooks(tabId), emit: (event) => postPanel(tabId, { type: 'debugger-event', event }) });
    callFinishers.set(tabId, cf);
  }
  return cf;
}
// ── 2026-12-25 「继续运行并核对」：读这个函数下一次被调用的参数和返回值（同上，点了才下临时断点）──
const callWatchers = new Map<number, CallWatcher>();
function getOrCreateWatcher(tabId: number): CallWatcher {
  let cw = callWatchers.get(tabId);
  if (!cw) {
    cw = new CallWatcher((method, params, timeoutMs) => cdp.sendCommand(tabId, method, params, timeoutMs), { ...finishHooks(tabId), emit: (event) => postPanel(tabId, { type: 'debugger-event', event }) });
    callWatchers.set(tabId, cw);
  }
  return cw;
}
/** 「复现代码」从停着的帧里读函数对象（live-read.ts） */
const liveReaders = new Map<number, LiveReader>();
function getOrCreateLiveReader(tabId: number): LiveReader {
  let lr = liveReaders.get(tabId);
  if (!lr) { lr = new LiveReader((method, params) => cdp.sendCommand(tabId, method, params), (frameIndex, pauseId) => getOrCreateManualCapture(tabId).frameAt(frameIndex, pauseId)); liveReaders.set(tabId, lr); }
  return lr;
}

/**
 * 2026-12-07 gdtv.cn：调试器报了一个 WASM 脚本（字节已经取好、或取不到）。页面刷新后 V8 沿用同一个脚本时会用同一个编号再报一次：
 * 记录加密调用在同一处重新下断点、给新模块下断点；两种记录都把刷新前留在模块里的旧断点清掉（call-recorder.ts、vm-tracer.ts 的 onWasmScript）
 */
function wasmScriptReported(tabId: number, scriptId: string): void {
  try { callRecorders.get(tabId)?.onWasmScript(scriptId); } catch { /* 忽略 */ }
  try { vmTracers.get(tabId)?.onWasmScript(scriptId); } catch { /* 忽略 */ }
}

/** 同一标签页重开 DevTools 时，新面板可能先注册，旧端口才通知断开。 */
function releasePanel(tabId: number, port: chrome.runtime.Port): void {
  if (panelPorts.get(tabId) !== port) return;
  panelPorts.delete(tabId);
  void vmTracers.get(tabId)?.stop('面板已关闭');
  void callRecorders.get(tabId)?.stop('面板已关闭');
  // 不自动 detach：用户可能只是刷新 DevTools 面板。
}

function postPanel(tabId: number, msg: DebuggerPanelMessage): void {
  const port = panelPorts.get(tabId);
  if (!port) return;
  try {
    port.postMessage(msg);
  } catch {
    releasePanel(tabId, port);
  }
}

// 暂停：用户的断点。ManualCapture 读调用栈并自动解码；暂停照常转发给面板，不自动恢复
cdp.setHooks({
  onPaused: (tabId, params) => {
    // 「复现代码」等结果下的临时断点：读完再交回来（去掉它自己的断点编号）
    if (callFinishers.get(tabId)?.onPaused(params) || callWatchers.get(tabId)?.onPaused(params)) return true;
    // 虚拟机记录自己的断点：读完立刻继续，不交给面板
    if (vmTracers.get(tabId)?.onPaused(params)) return true;
    // 记录加密调用自己的断点：同样读完立刻继续
    if (callRecorders.get(tabId)?.onPaused(params)) return true;
    // 记录加密调用加在新文档最前面的那句 debugger：记录已经不在了（后台重启过）也直接继续，不交给面板
    if (isFirstStatementPause(params)) { void cdp.sendQuiet(tabId, 'Debugger.resume', params.obStop).catch(() => undefined); return true; }
    const mc = getOrCreateManualCapture(tabId);
    if (mc.isEnabled()) {
      void mc.onManualPause(params).then((result) => {
        if (result.handled && result.record) {
          postPanel(tabId, { type: 'debugger-event', event: { kind: 'manual-capture', record: result.record } });
        }
      }).catch((err: any) => {
        postPanel(tabId, {
          type: 'debugger-event',
          event: { kind: 'log', level: 'error', message: '手动断点捕获失败: ' + (err && err.message ? err.message : String(err)) },
        });
      });
    }
    // 返回 false，让暂停事件继续转发到面板（不自动 resume）
    return false;
  },
  onResumed: (tabId) => {
    manualCaptures.get(tabId)?.onResumed();
    callFinishers.get(tabId)?.onResumed();
    callWatchers.get(tabId)?.onResumed();
    // 2026-12-15：页面被别人继续了（用户在 DevTools 里按了继续）：记录加密调用那次暂停算放行过了，读完、到时都不再发「继续」（call-recorder.ts onResumed）
    callRecorders.get(tabId)?.onResumed();
  },
  onReset: (tabId, reason) => {
    // 页面刷新/导航：旧 scriptId 全部失效，清理脚本收集器（Phase 2 要求刷新后清理旧脚本状态）
    if (reason.startsWith('page')) scriptCollectors.get(tabId)?.clear();
    forgetTiny(tabId);
    // 手动模式保存的暂停调用栈随页面重置 / 调试器断开一并失效
    manualCaptures.get(tabId)?.onReset();
    vmTracers.get(tabId)?.reset(reason.startsWith('page') ? '页面刷新或跳转，记录结束' : '调试器断开，记录结束');
    callRecorders.get(tabId)?.reset(reason);
    for (const w of [callFinishers.get(tabId), callWatchers.get(tabId)]) w?.reset(reason.startsWith('page') ? '页面刷新或跳转了' : '调试器断开了');
    // WASM 模块的脚本编号随旧文档、旧的调试连接失效（新的会重新报）
    wasmMods.delete(tabId);
    // 面板据此作废旧脚本编号、取消分析任务
    postPanel(tabId, { type: 'debugger-event', event: { kind: 'page-reset', reason } });
  },
  // 2026-12-18：页面刷脚本，要停收脚本通知了：用到 Debugger 的先收尾（记录加密调用、跟踪要撤自己的断点），攒着没转的小脚本不再转
  onScriptFlood: async (tabId) => {
    const why = '这一页的主页面每秒新建上千段脚本（反调试），插件停收了脚本通知';
    forgetTiny(tabId);
    await callRecorders.get(tabId)?.stop(why).catch(() => undefined);
    await vmTracers.get(tabId)?.stop(why).catch(() => undefined);
    callFinishers.get(tabId)?.reset(why);
    callWatchers.get(tabId)?.reset(why);
    manualCaptures.get(tabId)?.onReset();
  },
});

// 标签页关闭：清理脚本收集器和手动捕获器（不清理会让已关闭的标签页一直占着这些 Map 里的条目）
chrome.tabs.onRemoved.addListener((tabId) => {
  scriptCollectors.delete(tabId);
  forgetTiny(tabId);
  manualCaptures.get(tabId)?.onReset();
  manualCaptures.delete(tabId);
  liveReaders.delete(tabId);
  vmTracers.get(tabId)?.reset('标签页已关闭');
  vmTracers.delete(tabId);
  callRecorders.get(tabId)?.reset('标签页已关闭');
  callRecorders.delete(tabId);
  callFinishers.get(tabId)?.reset('标签页已关闭');
  callFinishers.delete(tabId);
  callWatchers.get(tabId)?.reset('标签页已关闭');
  callWatchers.delete(tabId);
  wasmMods.delete(tabId);
});

// ── CDP 事件 → Panel 转发 + 脚本收集 ──
cdp.addEventListener((tabId, msg) => {
  const port = panelPorts.get(tabId);

  // 2026-12-04 路线第 7 项：WASM 模块——取字节交给面板（读结构用，不进脚本列表、不做 JS 分析）
  if (msg.type === 'debugger-event' && msg.event.kind === 'script-parsed' && msg.event.info.scriptLanguage === 'WebAssembly') {
    const info = msg.event.info;
    cdp.sendCommand(tabId, 'Debugger.getScriptSource', { scriptId: info.scriptId })
      .then((r: any) => {
        const b64 = String(r?.bytecode ?? '');
        if (b64.length > 0 && b64.length <= 48_000_000) {
          try {
            const bin = atob(b64);
            const bytes = new Uint8Array(bin.length);
            for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
            let m = wasmMods.get(tabId);
            if (!m) { m = new Map(); wasmMods.set(tabId, m); }
            m.set(String(info.scriptId), { url: String(info.url || ''), bytes });
          } catch { /* 不是 Base64：只交给面板 */ }
        }
        wasmScriptReported(tabId, String(info.scriptId));
        postPanel(tabId, { type: 'debugger-event', event: { kind: 'wasm-module', scriptId: info.scriptId, url: info.url, length: Math.floor(b64.length * 3 / 4), ...(b64.length > 0 && b64.length <= 48_000_000 ? { bytecode: b64 } : { bytesError: b64.length ? '模块太大（超过 36 MB），没有取字节' : '调试器没有给出字节' }) } });
      })
      .catch((err: any) => {
        wasmScriptReported(tabId, String(info.scriptId));
        postPanel(tabId, { type: 'debugger-event', event: { kind: 'wasm-module', scriptId: info.scriptId, url: info.url, length: 0, bytesError: String(err?.message ?? err) } });
      });
  } else
  // Phase 2: 拦截 script-parsed 事件，自动收集脚本
  if (msg.type === 'debugger-event' && msg.event.kind === 'script-parsed') {
    const collector = getOrCreateCollector(tabId);
    const script = collector.addScript(msg.event.info);
    // 2026-12-16：刷新后内容没变、位置（网页里上面多了几行）或地址变了的脚本，记录加密调用的断点按编号再下（call-recorder.ts 的 onScript）
    try { callRecorders.get(tabId)?.onScript(msg.event.info.scriptId); } catch { /* 忽略 */ }
    // 2026-11-30 nhsa 实测：断点时每次在帧里求值都会产生一段几十字符的匿名脚本，原来每段都取源码、交给面板做静态分析，
    // 拖慢了逐个求值（每个约 0.7 秒）。没有 URL、只有一行、不到 500 个字符的脚本不可能是混淆解码器：记下但不取源码、不通知面板
    const info = msg.event.info;
    // 2026-12-01 jianyu360：反调试每隔一会儿 Function("debugger") 生成一段 3、4 行的匿名脚本，原来只看「一行」放过了它们，
    // 几千段排进分析队列把上限 64 占满，用户选中的脚本反而被拒。按 CDP 给的长度判断，不看行数
    const tiny = isTinyAnonymous(info);
    if (tiny) {
      const t = tinyOf(tabId), key = tinyKey(info);
      for (const old of t.recent.add(key, info.scriptId)) collector.forget(old);
      t.forward.push(key, msg);
      return;
    }
    if (script) {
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

  // 2026-12-04 DeepSeek 复核问题 4b：断点停在没取过源码的小匿名脚本里（上面不取源码的、eval 生成的不到 500 字的脚本），
  // 面板没有它的源码，自动分析直接跳过、右栏为空。先补取源码交给面板，再转发这次暂停；之后的事件排在后面，顺序不变
  if (msg.type === 'debugger-event' && msg.event.kind === 'paused') {
    tinyScripts.get(tabId)?.forward.flush();
    const top = msg.event.info.callFrames[0];
    const collector = getOrCreateCollector(tabId);
    const s = top ? collector.getScript(top.location.scriptId) : undefined;
    if (s && s.source === null && port) {
      queueForward(tabId, async () => {
        try {
          const source = await cdp.getScriptSource(tabId, s.scriptId);
          collector.setScriptSource(s.scriptId, source);
          s.source = source;
          postPanel(tabId, { type: 'debugger-event', event: { kind: 'script-discovered', script: s } });
        } catch { /* 取不到就照常转发暂停 */ }
        postPanel(tabId, msg);
      });
      return;
    }
  }
  if (forwardChain.has(tabId)) { queueForward(tabId, async () => postPanel(tabId, msg)); return; }

  postPanel(tabId, msg);
});

/** 补取源码期间到达的事件排队，按到达顺序转发 */
const forwardChain = new Map<number, Promise<void>>();
function queueForward(tabId: number, job: () => Promise<void>): void {
  const next = (forwardChain.get(tabId) ?? Promise.resolve()).then(job, job);
  forwardChain.set(tabId, next);
  void next.finally(() => { if (forwardChain.get(tabId) === next) forwardChain.delete(tabId); });
}

// ── Panel Port 连接 ──
chrome.runtime.onConnect.addListener((port) => {
  if (!port.name.startsWith('ob-recover-panel-')) return;

  const tabId = parseInt(port.name.replace('ob-recover-panel-', ''), 10);
  if (isNaN(tabId)) return;

  panelPorts.set(tabId, port);

  port.onDisconnect.addListener(() => releasePanel(tabId, port));

  // 处理来自 panel 的命令
  port.onMessage.addListener(async (msg: PanelCommand) => {
    if (panelPorts.get(tabId) !== port) return;
    if (msg.type === 'ping' && typeof msg.probe === 'number') {
      // 仅回报后台已知的状态，心跳不向被检查页面发命令。
      try { port.postMessage({ type: 'pong', probe: msg.probe, status: cdp.getStatus(tabId) }); }
      catch { releasePanel(tabId, port); }
      return;
    }
    await handlePanelCommand(msg, port);
  });

  // 发送当前状态给刚连接的 panel
  const status = cdp.getStatus(tabId);
  postPanel(tabId, {
    type: 'debugger-event',
    event: { kind: 'status-changed', status },
  } satisfies DebuggerPanelMessage);
});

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
        // 连接时不设置任何断点：只响应用户自己下的断点
        await cdp.attach(msg.tabId);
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

      case 'debugger-set-breakpoint':
      case 'debugger-remove-breakpoint': {
        // 2026-12-04 用户：右键行号下断点、放开断点。结果按 requestId 回给面板
        try {
          const data = msg.type === 'debugger-set-breakpoint'
            ? await cdp.setUserBreakpoint(msg.tabId, { url: msg.url, scriptHash: msg.scriptHash, scriptId: msg.scriptId, lineNumber: msg.lineNumber, columnNumber: msg.columnNumber })
            : (await cdp.removeUserBreakpoint(msg.tabId, msg.breakpointId), {});
          port.postMessage({ type: 'breakpoint-response', requestId: msg.requestId, ok: true, data });
        } catch (e: any) {
          port.postMessage({ type: 'breakpoint-response', requestId: msg.requestId, ok: false, error: String(e?.message ?? e) });
        }
        break;
      }

      case 'network-get-cookies': {
        // 2026-12-10 用户（右键复制成 Python 请求）：这个地址现在会带上的 Cookie，含 HttpOnly 的值（面板平时不留这些值：只在用户点复制时取，写进复制的代码）。
        // 结果和断点的一样按 requestId 回
        try {
          const r: any = await cdp.sendCommand(msg.tabId, 'Network.getCookies', { urls: [msg.url] });
          // 同名的（不同路径上的）按路径长的在前排，同浏览器那一行（Network.getCookies 给的不按这个排）；sort 不改等长的先后
          const list = (Array.isArray(r?.cookies) ? r.cookies : []).slice().sort((a: any, b: any) => String(b?.path ?? '').length - String(a?.path ?? '').length);
          const cookies = list.map((c: any) => ({ name: String(c?.name ?? ''), value: String(c?.value ?? ''), httpOnly: !!c?.httpOnly }));
          port.postMessage({ type: 'breakpoint-response', requestId: msg.requestId, ok: true, data: { cookies } });
        } catch (e: any) {
          port.postMessage({ type: 'breakpoint-response', requestId: msg.requestId, ok: false, error: String(e?.message ?? e) });
        }
        break;
      }

      case 'network-get-post-data': {
        // 2026-12-10 用户（右键复制成 Python / fetch 请求）：正文超过 32 KB 时面板只存了前一部分，复制时向浏览器要整个正文（4 MB 以内）
        try {
          const r: any = await cdp.sendCommand(msg.tabId, 'Network.getRequestPostData', { requestId: msg.netRequestId });
          const ok = typeof r?.postData === 'string' && r.postData.length <= 6_000_000;
          port.postMessage({ type: 'breakpoint-response', requestId: msg.requestId, ok, ...(ok ? { data: { postData: r.postData, base64Encoded: !!r.base64Encoded } } : { error: '正文太大' }) });
        } catch (e: any) {
          port.postMessage({ type: 'breakpoint-response', requestId: msg.requestId, ok: false, error: String(e?.message ?? e) });
        }
        break;
      }

      case 'debugger-set-skip-statements': {
        cdp.setSkipDebuggerStatements(msg.tabId, msg.enabled);
        break;
      }

      case 'debugger-get-source': {
        const source = await cdp.getScriptSource(msg.tabId, msg.scriptId);
        const response: PanelCommandResponse = { ok: true, data: { source } };
        port.postMessage({ type: 'get-source-response', ...(typeof msg.id === 'number' ? { id: msg.id } : {}), ...response });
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

      // 2026-12-16 「复现代码」：页面停着的这一句走完，读它 await 得到的结果。下好断点、继续运行就回，结果是 call-finished 事件
      case 'manual-capture-finish-call': {
        const mc = getOrCreateManualCapture(msg.tabId), now = (): boolean => { const f = mc.getFrames(); return f.success && f.pauseId === msg.pauseId; };
        const data = now() ? await getOrCreateFinisher(msg.tabId).start(msg.spec, now) : { ok: false, reason: '暂停已经变了，请重新选中' };
        port.postMessage({ type: 'manual-capture-finish-call-response', ok: true, data });
        break;
      }
      case 'manual-capture-watch-call': {
        const data = await getOrCreateWatcher(msg.tabId).start(msg.spec);
        port.postMessage({ type: 'manual-capture-watch-call-response', ok: true, data });
        break;
      }
      case 'manual-capture-live': {
        const data = await getOrCreateLiveReader(msg.tabId).run(msg.op);
        port.postMessage({ type: 'manual-capture-live-response', ok: true, data });
        break;
      }
      case 'manual-capture-finish-cancel': {
        await callFinishers.get(msg.tabId)?.cancel(msg.id);
        await callWatchers.get(msg.tabId)?.cancel(msg.id);
        break;
      }

      // 2026-12-02 不下断点也能解码：解码函数和字符串数组声明在脚本顶层时，在脚本所在的执行上下文里只读求值
      case 'manual-capture-evaluate-global': {
        const mc = getOrCreateManualCapture(msg.tabId);
        const data = await mc.evaluateGlobal(msg.contextId, msg.expression, { full: msg.full === true });
        port.postMessage({ type: 'manual-capture-evaluate-global-response', ok: true, data });
        break;
      }

      // 2026-12-06 不下断点也能解码（ES module）：在模块作用域里只读求值
      case 'manual-capture-evaluate-module': {
        const mc = getOrCreateManualCapture(msg.tabId);
        const data = await mc.evaluateInModule(msg.contextId, msg.anchors, msg.expression, { full: msg.full === true });
        port.postMessage({ type: 'manual-capture-evaluate-module-response', ok: true, data });
        break;
      }

      // 2026-12-05 按定义位置找到页面里活着的函数（含闭包里的），在它的闭包里只读求值
      case 'manual-capture-closure-eval': {
        const mc = getOrCreateManualCapture(msg.tabId);
        const data = await mc.closureEval(msg.contextId, msg.targets, msg.evals);
        port.postMessage({ type: 'manual-capture-closure-eval-response', ok: true, data });
        break;
      }

      // 2026-12-03 路线第 8 项：一个请求的返回内容（页面已经收到的；浏览器只留最近的一部分，太早的可能取不到）。超过 2 MB 截断
      case 'network-response-body': {
        let data: { success: boolean; body?: string; base64Encoded?: boolean; truncated?: boolean; error?: string };
        try {
          const r: any = await cdp.sendCommand(msg.tabId, 'Network.getResponseBody', { requestId: msg.requestId });
          const body = String(r?.body ?? '');
          data = { success: true, body: body.slice(0, 2_000_000), base64Encoded: !!r?.base64Encoded, ...(body.length > 2_000_000 ? { truncated: true } : {}) };
        } catch (e: any) {
          data = { success: false, error: String(e?.message ?? e) };
        }
        port.postMessage({ type: 'network-response-body-response', ok: true, data });
        break;
      }

      // 2026-12-05 页面现在的 HTML（主文档）：页面 HTML 的原文读不到时用（DevTools 在页面加载之后才打开，浏览器已不留原文，
      // 内联脚本跑完也可能已被回收、调试器里看不到）。DOM.getOuterHTML 只读 DOM，不在页面里执行代码；读完关掉 DOM 域（没有别处用它）
      case 'manual-capture-page-html': {
        let data: { success: boolean; url?: string; html?: string; error?: string };
        try {
          const doc: any = await cdp.sendCommand(msg.tabId, 'DOM.getDocument', { depth: 1 });
          const root = doc?.root;
          const el = (root?.children ?? []).find((c: any) => c && c.nodeType === 1);
          if (!el) throw new Error('页面没有 HTML 元素');
          const r: any = await cdp.sendCommand(msg.tabId, 'DOM.getOuterHTML', { nodeId: el.nodeId });
          const html = String(r?.outerHTML ?? '');
          data = html.length > 8_000_000 ? { success: false, error: '页面的 HTML 太大（' + html.length + ' 个字符）' } : { success: true, url: String(root?.documentURL ?? ''), html };
        } catch (e: any) {
          data = { success: false, error: String(e?.message ?? e) };
        } finally {
          try { await cdp.sendCommand(msg.tabId, 'DOM.disable', {}); } catch { /* 没有打开过 */ }
        }
        port.postMessage({ type: 'manual-capture-page-html-response', ok: true, data });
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

      case 'vm-trace-start': {
        let data: any;
        try { data = { success: true, ...(await getOrCreateTracer(msg.tabId).start(msg.plan)) }; }
        catch (e: any) { data = { success: false, error: String(e?.message ?? e) }; }
        port.postMessage({ type: 'vm-trace-start-response', ok: true, data });
        break;
      }

      case 'vm-trace-stop': {
        await vmTracers.get(msg.tabId)?.stop('已停止');
        port.postMessage({ type: 'vm-trace-stop-response', ok: true, data: { success: true } });
        break;
      }

      case 'call-record-start': {
        let data: any;
        try {
          if (cdp.scriptNoticesOff(msg.tabId)) throw new Error(cdp.FLOOD_OFF_WHY);
          data = { success: true, ...(await getOrCreateRecorder(msg.tabId).start(msg.plan)) };
        }
        catch (e: any) { data = { success: false, error: String(e?.message ?? e) }; }
        port.postMessage({ type: 'call-record-start-response', ok: true, id: msg.id, data });
        break;
      }

      case 'call-record-add': {
        let data: any;
        try { data = { success: true, ...(await (callRecorders.get(msg.tabId)?.add(msg.points) ?? Promise.resolve({ base: -1, points: [] }))) }; }
        catch (e: any) { data = { success: false, error: String(e?.message ?? e) }; }
        port.postMessage({ type: 'call-record-add-response', ok: true, id: msg.id, data });
        break;
      }

      // 2026-12-17：还没返回的调用里，哪几次拿着这段文本（找返回内容的解密位置用）
      case 'call-record-open': {
        port.postMessage({ type: 'call-record-open-response', ok: true, id: msg.id, data: callRecorders.get(msg.tabId)?.openWith(msg.find) ?? [] });
        break;
      }

      // 2026-12-14 《加密位置从值出发》：往上找到的函数调用的函数（面板从代码里列出来的表达式），它下一次停下时求
      case 'call-record-resolve': {
        callRecorders.get(msg.tabId)?.setResolve(Number(msg.point), Array.isArray(msg.resolve) ? msg.resolve.map(String) : []);
        break;
      }

      case 'call-record-hooks': {
        let data: any;
        try { data = { success: true, hooks: await getOrCreateRecorder(msg.tabId).hooksNow() }; }
        catch (e: any) { data = { success: false, error: String(e?.message ?? e) }; }
        port.postMessage({ type: 'call-record-hooks-response', ok: true, id: msg.id, data });
        break;
      }

      case 'call-record-stop': {
        await callRecorders.get(msg.tabId)?.stop('已停止');
        port.postMessage({ type: 'call-record-stop-response', ok: true, data: { success: true } });
        break;
      }

      case 'vm-trace-reader': {
        vmTracers.get(msg.tabId)?.onReader(msg.key, msg.reader);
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
// 不改变任何生产行为：它只是把既有的 handlePanelCommand 与连接状态暴露出来，
// 供 scripts/extension-integration.ts 驱动真实代码路径（真实 chrome.debugger 调用）。
(globalThis as any).__obRecoverTest = {
  handlePanelCommand,
  registerPort(tabId: number, port: any) { panelPorts.set(tabId, port); },
  unregisterPort(tabId: number) { panelPorts.delete(tabId); },
  getStatus(tabId: number) { return cdp.getStatus(tabId); },
};
