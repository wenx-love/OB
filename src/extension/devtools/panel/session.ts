/**
 * 几个模块都要改的状态，放在同一个对象里。import 进来的变量别的模块改不了，所以要跨模块改的都写成 session.xxx；只有自己模块改的，留在那个模块里
 */
import { type ManualPanel } from '../manual-panel.js';
import { initVmPanel } from '../vm-panel.js';
import { initWasmPanel } from '../wasm-panel.js';
import type { ViewSpot } from '../../../core/pos-map.js';
import { type RoundSample } from '../../../core/ruishu-round.js';
import type { DebuggerConnectionStatus, DebuggerPausedInfo, CallRecordWatch } from '../../debugger/types.js';
import type { DocIdentity, LoadRec, PageDoc, ReportRow, Script, TraceSeed } from './types.js';
import { randomId } from './text.js';

export interface PanelSession {
  anonDuplicates: number;
  activeScript: Script | null;
  /** 调试器暂停时，调用栈顶所在的脚本编号（没暂停时为 null；addScript 用，声明在它前面） */
  rtPausedScriptId: string | null;
  pickSeq: number;
  documentIdentity: DocIdentity | null;
  docStartedAt: number;
  reportAll: ReportRow[];
  reportView: ReportRow[];
  reportWindowKey: string;
  /** 当前断点位置：所在脚本（URL + 源码全文，与列表里的脚本按内容匹配）与原文偏移；执行恢复后清除 */
  pauseMark: { url: string; source: string; offset: number } | null;
  pageLoadId: string;
  loadStore: { key: string; recs: Record<string, LoadRec> } | null;
  inlinePause: { url: string; start: number; end: number; nested: [number, number][]; map: Map<string, string>; full: Map<string, string>; refs: Map<string, { objectId: string; pauseId: number }> } | null;
  /**
   * Phase 6：断点所在函数这一次调用走了哪些分支（manual-panel 给出）。确定没走的块里的行变暗（class cov-skip），
   * 分支所在行的行尾写走向（与「此刻的值」一起放在 data-inline 里）。继续运行时清除
   */
  /** 收到调试器的「页面重置」以后还没轮到 DevTools 的「页面已跳转」：旧页面读到的值那时已经清了，之后读到的都是新页面的 */
  evidenceFresh: boolean;
  branchPause: { url: string; notes: { start: number; text: string }[]; dims: [number, number][] } | null;
  /** 每次跳转加一：还原视图生成好之前用户又点了别的，前一次跳转就不再把代码栏拉回去 */
  jumpSeq: number;
  /** 最近一次定位的目标（原文偏移）：格式化结果晚到、把左栏换成格式化后的代码时再标一次（rejumpAfterFormat） */
  lastJump: { sc: Script; offset: number; seq: number; at: number; spot?: ViewSpot; shown?: number } | null;
  reqSelected: string | null;
  provSeq: number;
  /** docs：读到了原文的文档；missing：DevTools 列出了、原文读不到的文档地址 */
  pageDocsKept: { docs: PageDoc[]; missing: string[] } | null;
  /** 刚读过的页面现在的 HTML：同一次核对里会连着找几段值，几秒内不重读（页面刷新、跳转时清掉） */
  liveHtmlKept: { at: number; got: { url: string; html: string } | { error: string } } | null;
  /** 这次打开面板以后点过请求：之后新加载的脚本也先分析 */
  scanAheadWanted: boolean;
  recAddSeq: number;
  traceSeedsFor: { field: string; header: boolean; seeds: TraceSeed[]; scan: Script[]; value?: string } | null;
  /**
   * 2026-12-06 同花顺：在页面换上去的 XMLHttpRequest 方法里找到的写入位置（哪个字段、它的值、起点）。之后点的是同一个值的另一个字段
   * （Cookie v 和请求头 hexin-v 是同一个值），那个字段自己没有写入位置时也从这里往里追
   */
  hookSeedsKept: { field: string; value: string; seeds: TraceSeed[] } | null;
  /** 最近的请求里的值（字段的值；看起来是算出来的字段名也算），用来看一个函数的返回值有没有出现在请求里 */
  recentValuesKept: { at: string; exact: Set<string>; lower: Set<string>; long: string[] } | null;
  /** 最近点的请求参数、请求头、Cookie 字段所在请求要盯的函数（开始记录时用） */
  watchFor: { field: string; watches: CallRecordWatch[] } | null;
  /**
   * 点开接口请求、画出「导出这一轮」时就先读，点按钮时用现成的：只记最近点开的那一个。
   * 2026-12-17 datasearch.nmpa.gov.cn（反调试每秒新建一万多段脚本，浏览器一个来回要一秒多）：点的时候才读，等到 OPENED_WAIT_MS 还没回来，导出的是第 1 页的样例。
   * 没读到的（响应还没收完）不留着，下一次再读；在列表里再点它一次，重新读
   */
  openedRead: { id: string; sample: Promise<RoundSample | null> } | null;
  /** 记录加密调用时要不要也盯浏览器自带的 btoa（最近点的字段管线里有 Base64 的写法没定） */
  btoaWanted: string | null;
  /**
   * 这次暂停里每一栏上一次由插件滚到断点行之后停在哪。2026-12-05 起断点行一暂停就标出、跳过去，分析和右栏重算在后面做：
   * 用户这期间自己滚开去看别处时，之后的重新标记（右栏重算、分析结束）不再把画面拉回断点行（soft）
   */
  pauseSeq: number;
  rtPort: chrome.runtime.Port | null;
  vmPanel: ReturnType<typeof initVmPanel> | null;
  wasmPanel: ReturnType<typeof initWasmPanel> | null;
  rtStatus: DebuggerConnectionStatus;
  rtIsPaused: boolean;
  /** 这次暂停（记录加密调用时，记录栏和「源代码」侧栏据此说是谁停的） */
  rtPauseInfo: DebuggerPausedInfo | null;
  /** 用户点了「连接」、还没连上（见下面 requestConnect 的说明）。connectPort 里要读，声明在第一次调用它之前 */
  connectWanted: boolean;
  /** 用户自己断开了（点「断开」，或在 Chrome 的提示条上点「取消」）：不再自动连，点「连接」再连（见 autoConnect） */
  connectOff: boolean;
  linkNotice: 'checking' | 'silent' | null;
  portRetry: number | null;
  // Phase 4.5：手动断点模式的求值记录（解码值、页面缓存、沙箱）
  manualPanel: ManualPanel | null;
}

export const session: PanelSession = {
  anonDuplicates: 0,
  activeScript: null,
  rtPausedScriptId: null,
  pickSeq: 0,
  documentIdentity: null,
  docStartedAt: 0,
  reportAll: [],
  reportView: [],
  reportWindowKey: '',
  pauseMark: null,
  pageLoadId: randomId(),
  loadStore: null,
  inlinePause: null,
  evidenceFresh: false,
  branchPause: null,
  jumpSeq: 0,
  lastJump: null,
  reqSelected: null,
  provSeq: 0,
  pageDocsKept: null,
  liveHtmlKept: null,
  scanAheadWanted: false,
  recAddSeq: 0,
  traceSeedsFor: null,
  hookSeedsKept: null,
  recentValuesKept: null,
  watchFor: null,
  openedRead: null,
  btoaWanted: null,
  pauseSeq: 0,
  rtPort: null,
  vmPanel: null,
  wasmPanel: null,
  rtStatus: 'disconnected',
  rtIsPaused: false,
  rtPauseInfo: null,
  connectWanted: false,
  connectOff: false,
  linkNotice: null,
  portRetry: null,
  manualPanel: null,
};
