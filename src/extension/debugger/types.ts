import type { VmTraceRow, ReaderParts } from '../../core/vm-trace-page.js';
/**
 * CDP 调试器类型定义
 */

import type { ManualCaptureRecord } from './manual-capture.js';

/** 调试器连接状态 */
export type DebuggerConnectionStatus =
  | 'disconnected'
  | 'connecting'
  | 'connected'
  | 'error';

/** 调用帧 */
export interface CdpCallFrame {
  callFrameId: string;
  functionName: string;
  location: {
    scriptId: string;
    lineNumber: number;
    columnNumber: number;
  };
  url: string;
}

/** 暂停信息（从 Debugger.paused 事件提取） */
export interface DebuggerPausedInfo {
  reason: string;
  callFrames: CdpCallFrame[];
  hitBreakpoints?: string[];
  /** 暂停位置脚本的源码（通过 Debugger.getScriptSource 获取） */
  scriptSource?: string;
}

/** 脚本解析信息 */
export interface ScriptParsedInfo {
  scriptId: string;
  url: string;
  startLine: number;
  startColumn: number;
  endLine: number;
  endColumn: number;
  sourceMapURL?: string;
  executionContextId?: number;
  hash?: string;
  /** CDP scriptParsed 的 length：脚本字符数（不取源码就能判断是不是很短的匿名脚本） */
  length?: number;
  /** 2026-12-04 路线第 7 项：WebAssembly 表示这是 WASM 模块 */
  scriptLanguage?: string;
}

/** Phase 2 — 已发现脚本的完整记录 */
export interface DiscoveredScript {
  scriptId: string;
  url: string;
  executionContextId?: number;
  startLine: number;
  startColumn: number;
  endLine: number;
  endColumn: number;
  sourceMapURL?: string;
  hash: string;
  isDynamic: boolean;
  source: string | null;
  analyzed: boolean;
  analysisError?: string;
  /** 分析结果（来自 decoder-discovery） */
  discoveryResult?: any;
}

/** 请求发出时调用栈里的一帧（行列从 0 开始；async 表示这一帧之前隔了一次异步，例如 Promise.then、setTimeout） */
export interface RequestFrame {
  functionName: string;
  scriptId: string;
  url: string;
  lineNumber: number;
  columnNumber: number;
  async?: string;
}

/** 页面脚本发出的一个请求：方法、地址、类型（CDP 的 ResourceType：XHR、Fetch、Script、Image、Ping 等）、发出时的调用栈、请求头与正文 */
export interface NetworkRequestInfo {
  requestId: string;
  method: string;
  url: string;
  type: string;
  /** 毫秒时间戳 */
  time: number;
  frames: RequestFrame[];
  /** 2026-12-02 路线第 2 项：页面脚本设的请求头（Cookie 等浏览器加的不在这里） */
  headers?: { name: string; value: string }[];
  /** 请求正文（最多 32 KB） */
  postData?: string;
  /** 2026-12-04：请求带上的 Cookie（不含 HttpOnly；requestWillBeSentExtraInfo 到了才有） */
  cookies?: { name: string; value: string }[];
  /** 正文超过上限被截断，或太大没有随事件给出 */
  postDataTruncated?: boolean;
  /** 2026-12-03 路线第 8 项：返回的状态码与类型（返回头到了才有） */
  status?: number;
  mimeType?: string;
}

/** Background → Panel 消息 */
export interface DebuggerPanelMessage {
  type: 'debugger-event';
  event:
    | { kind: 'status-changed'; status: DebuggerConnectionStatus; error?: string }
    | { kind: 'paused'; info: DebuggerPausedInfo }
    | { kind: 'resumed' }
    | { kind: 'script-parsed'; info: ScriptParsedInfo }
    | { kind: 'context-created'; context: any }
    | { kind: 'log'; level: 'info' | 'warn' | 'error'; message: string }
    /** 2026-12-01：页面在短时间内反复执行匿名脚本（Function/eval 生成）里的 debugger（反调试风暴），提示用户在 DevTools 里忽略匿名脚本 */
    | { kind: 'antidebug-storm'; count: number; seconds: number }
    /** 2026-12-04：页面第一次在匿名脚本（Function、eval 生成）里执行 debugger。插件停一下就继续，只有 DevTools 也忽略匿名脚本才完全不停 */
    | { kind: 'antidebug-anonymous' }
    | { kind: 'script-source'; scriptId: string; source: string | null; error?: string }
    | { kind: 'script-discovered'; script: DiscoveredScript }
    /** 2026-12-02 路线第 1 项：页面脚本发出的请求（XHR、fetch、JSONP、打点等）与发出时的调用栈（不含请求体） */
    | { kind: 'network-request'; request: NetworkRequestInfo }
    /** 2026-12-03 路线第 8 项：返回头到了（状态码与类型） */
    | { kind: 'network-response'; requestId: string; status: number; mimeType: string }
    /** 2026-12-04：请求实际带上的 Cookie（Network.requestWillBeSentExtraInfo；HttpOnly 的不带：页面脚本读写不到） */
    | { kind: 'network-request-extra'; requestId: string; cookies: { name: string; value: string }[] }
    /** 页面刷新、导航或调试器断开：旧 scriptId 全部失效（reason 以 page 开头表示页面换了文档） */
    | { kind: 'page-reset'; reason: string }
    | { kind: 'manual-capture'; record: ManualCaptureRecord }
    /** 2026-12-04 路线第 6 项：虚拟机记录的新记录（成批）、要面板给某个调用点的读法、记录结束 */
    | { kind: 'vm-trace-rows'; rows: VmTraceRow[] }
    | { kind: 'vm-trace-need-reader'; key: string; scriptId: string; lineNumber: number; columnNumber: number; label: string }
    | { kind: 'vm-trace-stopped'; reason: string; total: number; skipped: number }
    /** 2026-12-04 路线第 7 项：页面编译了一个 WASM 模块（字节是 base64；太大时不给，bytesError 说明） */
    | { kind: 'wasm-module'; scriptId: string; url: string; length: number; bytecode?: string; bytesError?: string };
}

/** 2026-12-04 路线第 6 项：虚拟机记录的计划（面板给后台） */
export interface VmTracePlan {
  natives: { label: string; expression: string; result: 'compute' | 'step' | 'none' }[];
  /** 只记录调用方在这些脚本里的调用（空：不限） */
  scriptIds: string[];
  /** 按指令地址逐条记录：取指语句处的断点（condition 只比较 pc） */
  ops: { label: string; scriptId: string; lineNumber: number; columnNumber: number; condition?: string; expr: string }[];
  /** 2026-12-04 路线第 7 项：记录页面里全部 WASM 实例的导出函数的调用 */
  wasm?: boolean;
  maxRows: number;
  maxMs: number;
}

/** 调用点读法（面板按源码给出）；给不出时 error */
export type VmTraceReader = { expr: string; resultExpr: string | null; parts?: ReaderParts } | { error: string };

/** Panel → Background 命令 */
export type PanelCommand =
  | { type: 'debugger-connect'; tabId: number }
  | { type: 'debugger-disconnect'; tabId: number }
  | { type: 'debugger-resume'; tabId: number }
  /** 2026-12-01：自动跳过页面里的 debugger 语句（无限 debugger），默认开 */
  | { type: 'debugger-set-skip-statements'; tabId: number; enabled: boolean }
  /** 2026-12-04 用户：右键行号「下断点 / 放开断点」。url 有值时按地址下（刷新后仍有效），没有地址的按内容哈希（同样内容的新脚本也有效），再不行按脚本编号；行列是 CDP 的（内联脚本相对整个文档） */
  | { type: 'debugger-set-breakpoint'; tabId: number; requestId: number; url?: string; scriptHash?: string; scriptId?: string; lineNumber: number; columnNumber: number }
  | { type: 'debugger-remove-breakpoint'; tabId: number; requestId: number; breakpointId: string }
  | { type: 'debugger-get-source'; tabId: number; scriptId: string }
  | { type: 'debugger-get-status'; tabId: number }
  | { type: 'debugger-list-scripts'; tabId: number }
  | { type: 'manual-capture-get-records'; tabId: number }
  | { type: 'manual-capture-clear'; tabId: number }
  | { type: 'manual-capture-get-frames'; tabId: number }
  | { type: 'manual-capture-get-scopes'; tabId: number; frameIndex: number; pauseId?: number; expandObjects?: boolean }
  | { type: 'manual-capture-evaluate'; tabId: number; callFrameId?: string; frameIndex?: number; pauseId?: number; expression: string; full?: boolean }
  | { type: 'manual-capture-full-object'; tabId: number; objectId: string; pauseId: number }
  /** 2026-12-02 不下断点也能解码：在脚本所在的执行上下文里只读求值（不需要暂停） */
  | { type: 'manual-capture-evaluate-global'; tabId: number; contextId: number; expression: string; full?: boolean }
  /** 2026-12-05 按定义位置找到页面里活着的函数（含闭包里的），在它的闭包里只读求值（不需要暂停） */
  | { type: 'manual-capture-closure-eval'; tabId: number; contextId: number; targets: import('./manual-capture.js').ClosureTarget[]; evals: import('./manual-capture.js').ClosureEvalRequest[] }
  /** 2026-12-03 路线第 8 项：一个请求的返回内容（Network.getResponseBody） */
  | { type: 'network-response-body'; tabId: number; requestId: string }
  | { type: 'manual-capture-read-cache'; tabId: number; frameIndex: number; pauseId?: number; fnExpression: string; cacheName: string; arrayName?: string; arrayIndex?: number }
  /** 2026-12-04 路线第 6 项：开始、停止虚拟机记录；回复某个调用点的读法 */
  | { type: 'vm-trace-start'; tabId: number; plan: VmTracePlan }
  | { type: 'vm-trace-stop'; tabId: number }
  | { type: 'vm-trace-reader'; tabId: number; key: string; reader: VmTraceReader }
  | { type: 'ping' };

/** Background → Panel 命令响应 */
export interface PanelCommandResponse {
  ok: boolean;
  error?: string;
  data?: any;
}
