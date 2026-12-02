/**
 * CDP 调试器类型定义
 */

import type { CaptureTarget, CaptureEvent, CaptureStats, DecoderCapture, StabilityRecord } from './capture-engine.js';
import type { ManualCaptureRecord } from './manual-capture.js';
import type { CaptureScope, ScopeSummary } from './capture-scope.js';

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
    | { kind: 'script-source'; scriptId: string; source: string | null; error?: string }
    | { kind: 'script-discovered'; script: DiscoveredScript }
    | { kind: 'capture-event'; event: CaptureEvent }
    | {
        kind: 'capture-state';
        active: boolean;
        breakpoints: number;
        stats: CaptureStats | null;
        captures: DecoderCapture[];
        stability?: StabilityRecord[];
        autoCaptureMinConfidence?: 'high' | 'medium' | 'low';
        skipped?: { functionName: string; scriptId: string; reason: string }[];
        errors?: string[];
        resetReason?: string;
        /** 本次捕获目标（未限定目标时为 null） */
        scope?: ScopeSummary | null;
        /** 引擎实际持有的断点按 scriptId 汇总 */
        breakpointsByScript?: Record<string, number>;
      }
    | { kind: 'mode-changed'; mode: 'auto' | 'manual' }
    | { kind: 'manual-capture'; record: ManualCaptureRecord };
}

/** Panel → Background 命令 */
export type PanelCommand =
  | { type: 'debugger-connect'; tabId: number }
  | { type: 'debugger-disconnect'; tabId: number }
  | { type: 'debugger-resume'; tabId: number }
  /** 2026-12-01：自动跳过页面里的 debugger 语句（无限 debugger），默认开 */
  | { type: 'debugger-set-skip-statements'; tabId: number; enabled: boolean }
  | { type: 'debugger-get-source'; tabId: number; scriptId: string }
  | { type: 'debugger-get-status'; tabId: number }
  | { type: 'debugger-list-scripts'; tabId: number }
  /**
   * scope：普通面板入口必带，后台据此把初次布点与插桩布点都限定在所选脚本；
   * 省略时保持既有的显式多目标语义（targets 里有哪些脚本就布哪些，插桩对所有新脚本生效）。
   */
  | { type: 'capture-start'; tabId: number; targets: CaptureTarget[]; autoCaptureMinConfidence?: 'high' | 'medium' | 'low'; scope?: CaptureScope }
  | { type: 'capture-stop'; tabId: number }
  | { type: 'capture-clear'; tabId: number }
  | { type: 'capture-get-state'; tabId: number }
  | { type: 'capture-set-mode'; tabId: number; mode: 'auto' | 'manual' }
  | { type: 'capture-get-mode'; tabId: number }
  | { type: 'manual-capture-get-records'; tabId: number }
  | { type: 'manual-capture-clear'; tabId: number }
  | { type: 'manual-capture-get-frames'; tabId: number }
  | { type: 'manual-capture-get-scopes'; tabId: number; frameIndex: number; pauseId?: number; expandObjects?: boolean }
  | { type: 'manual-capture-evaluate'; tabId: number; callFrameId?: string; frameIndex?: number; pauseId?: number; expression: string; full?: boolean }
  | { type: 'manual-capture-full-object'; tabId: number; objectId: string; pauseId: number }
  | { type: 'manual-capture-read-cache'; tabId: number; frameIndex: number; pauseId?: number; fnExpression: string; cacheName: string; arrayName?: string; arrayIndex?: number }
  | { type: 'ping' };

/** Background → Panel 命令响应 */
export interface PanelCommandResponse {
  ok: boolean;
  error?: string;
  data?: any;
}
