/**
 * Phase 4.5：手动断点模式面板
 *
 * 只读取用户自己的暂停：调用栈、作用域，并在指定帧里对调用点求值，
 * 把结果转成 DecoderCapture 交给现有的 Phase 3.2 验证和 Phase 4 位置级替换。
 * 不设置断点，不 resume，不 step，不切换面板；页面传来的值一律只用 textContent 渲染。
 * 求值记录单独存放；能不能替换完全由验证层决定。
 */
import { computeCapturePlan, type CdpPosition } from '../../core/capture-plan.js';
import { parseCode } from '../../core/parser.js';
import type { CandidateDecoder, DiscoveryResult } from '../../core/decoder-discovery.js';
import type { ValidationScript } from '../../core/capture-validation.js';
import { argText, exactValues, nativeName, sameFunctionExpression, standardOf, standardsNamed, type NativeFn } from '../../core/native-repro.js';
import { planManualCapture, buildManualCapture, type ManualPlan, collectDecoderCallSites, rankCallSitesForPause, bindingProbeFor, objectLiteralRangesForPause, MANUAL_SEQ_BASE, fingerprintAtFunctionLocation, runtimeIdentityProblem } from '../../core/manual-capture-convert.js';
import { cacheReadPlanFor, cacheKeyFor, type CacheReadPlan, cacheEvidenceRecipeFor, type CacheKeyRecipe } from '../../core/cache-read.js';
import { planSandboxProgram, buildSandboxEval, buildSandboxCheck, stateDigestExpression, stateHashesExpression, initialArrayHashes, rotationProgress, crossCheckSandbox, MIN_CROSS_CHECK, type SandboxProgram as SandboxProgramOk, type SandboxReject,
  planSandboxFromPage, pageArrayExpression, pageVarExpression, bindPageInputs, type SandboxPagePlan, type PagePrimitive } from '../../core/sandbox-decode.js';
import { listEvalDecoderCalls, type EvalArgEvidence } from '../../core/eval-annotate.js';
import { resolvePauseBindings, informative, structuralNamesAt, pausedFunctionRange, type PauseValue, type ResolvedPauseValue, type StructuralItem } from '../../core/semantic-names.js';
import { heldDecoderResults, type HeldResult } from '../../core/held-results.js';
import { routeReport, decideRoute, decides } from '../../core/branch-route.js';
import { composeArgs, composeCall, cjsTextOf, type Composed, type PageRead } from '../../core/cryptojs-call.js';
import { ownerOf, planSelectionEval, planCallEval, callAt, callMoment, callNodeAt, substitute, callSite, forwardOf, pieceRequest, wholePiece, type CallAt, type SourcePiece, type CallMoment, type CallPlan, type FrameAt, type SelectionRequest, type DecodedSpan } from '../../core/selection-eval.js';
import { keptIn, planFinish, finishPlaces } from '../../core/call-finish.js';
import { jsencryptLike } from '../../core/bundled-libs.js';
import { jsencryptKeyExpression } from '../../core/jsencrypt-repro.js';
import { pageFunctionAt, offsetDirectlyIn, offsetDirectlyInRanges, pageJsonExpression } from '../../core/function-export.js';
import type { ExportStatic } from '../../core/local-analysis.js';
import { standardVectorMatch } from '../../core/crypto-detect.js';
import { outsideRefFor } from '../../core/response-decode.js';
import { fnRangeAt } from '../../core/decrypt-sites.js';
import type { CryptoVectorResult } from '../../core/restored-view.js';
import type { DecoderCapture, RuntimeValue } from '../debugger/capture-types.js';
import type { ManualCaptureRecord, ManualFrameInfo, ManualScopeInfo, ClosureTarget, ClosureEvalRequest, ClosureEvalResult } from '../debugger/manual-capture.js';
import type { DebuggerPausedInfo, DiscoveredScript } from '../debugger/types.js';
import type { LiveAnswer, LiveCall, LiveOp } from '../../core/live-types.js';
import { callersOf, type FinishOutcome, type FinishSpec } from '../debugger/finish-call.js';
import type { WatchOutcome, WatchSpec } from '../debugger/watch-call.js';
import { aliasPairsExpression, freeGlobalReads, globalValuesExpression, parseGlobalValues, type AliasPair, type GlobalValue } from '../../core/page-globals.js';
import { panelBudget, estimateBytes, sourceChars, PLAN_BYTES_PER_CHAR } from './worker-budget.js';

const NL = String.fromCharCode(10);
/** Phase 6：一次断点最多说明的分支数（每个要在暂停帧里求一次值） */
const MAX_ROUTE_NOTES = 40;
const REQUEST_TIMEOUT_MS = 15000;
const MAX_CALLSITE_OPTIONS = 200;
/** 「求值当前函数里的全部调用点」一次最多求值的个数 */
const MAX_BATCH_EVAL = 60;
/** 断点时最多读取多少个对象映射里的解码调用（只读缓存，不求值） */
const MAX_DEP_READS = 2000;
/** 断点时最多读取多少个脚本其他位置的解码调用（只读缓存，不求值） */
const MAX_REST_READS = 100000;
/** 长循环每隔这么多次让出主线程一次（2026-11-30 用户：「点击什么滑动什么立刻响应」） */
const YIELD_EVERY = 500;
/** 没有可读缓存的解码函数：当前函数里每个解码函数最多在页面里求值这么多个（沙箱的核对样本），其余交给沙箱 */
const EVAL_SAMPLE = 12;
const yieldToUi = (): Promise<void> => new Promise((r) => setTimeout(r, 0));
/** 沙箱预解码时最多拿这么多个运行时值来核对 */
const MAX_SANDBOX_CROSS_CHECK = 300;
const MAX_RECORDS_SHOWN = 30;
const MAX_RECORDS_KEPT = 100;

export interface ManualPanelContext {
  tabId: number;
  getPort(): { postMessage(msg: any): void } | null;
  getScript(scriptId: string): DiscoveredScript | undefined;
  isRetired(scriptId: string): boolean;
  getMinConfidence(): 'high' | 'medium';
  log(level: 'info' | 'warn' | 'error', message: string): void;
  /** M 行：手动记录加入后，对当前选中的脚本做一次与「应用已验证替换」相同的验证、预检和应用，返回结果说明 */
  autoApply?(scriptId?: string): Promise<string>;
  /** 断点停下、应用解码值之前：选中断点所在的脚本（动态执行的、列表里没有的加进文件列表）。2026-12-04 起不只是动态执行的脚本 */
  selectPausedScript?(scriptId: string): void;
  /** 选中断点所在的脚本，还没有右栏时生成（脚本里没有解码调用时用：页面全局变量、分支照样写进右栏） */
  showPausedScript?(scriptId: string): Promise<void>;
  /** 断点命中并分析完后：两栏跳到断点所在位置并标出该行（位置是调用栈帧的资源坐标） */
  revealPause?(frame: { scriptId: string; location: { lineNumber: number; columnNumber: number } }): void;
  /** 执行恢复：清除断点行标记 */
  clearPause?(): void;
  /** 第 3 项：断点时为 eval 字符串里的调用查到的值（按脚本 URL 交给还原视图） */
  setEvalEvidence?(url: string, list: EvalArgEvidence[]): void;
  /** T 行：在扩展的沙箱页里运行一段切出的解码代码，返回每个表达式的值 */
  sandboxDecode?(code: string): Promise<{ values: unknown[]; ms: number; state?: string | null; orderDependent?: number }>;
  /** Phase 5：断点处作用域里的值（已对到原文声明）与按代码结构推测的名字，交给面板与页面发出的请求对照；返回新对上的证据条数 */
  setPauseValues?(url: string, data: { values: ResolvedPauseValue[]; structural: StructuralItem[]; pause?: number; fieldValues?: ResolvedPauseValue[] }): number;
  /** 断点时两栏在断点所在函数的行尾显示变量此刻的值（原文区间 + 每个变量的显示文本）；继续运行时由 clearPause 清除 */
  showPauseValues?(url: string, info: { start: number; end: number; nested: [number, number][]; values: { name: string; text: string; full?: string; objectId?: string; pauseId?: number }[] }): void;
  /** Phase 6：断点所在函数这一次调用走了哪些分支（行尾说明 + 确定没走、可以变暗的原文区间）；继续运行时由 clearPause 清除 */
  showBranches?(url: string, info: { notes: { start: number; text: string }[]; dims: [number, number][] }): void;
  /** 断点处读到的变量值（已对到原文声明）：面板据此显示加密相关的定值（整个页面期间保留） */
  setConstValues?(url: string, values: { declStart: number; value: string; kind: 'string' | 'number' | 'boolean'; truncated: boolean }[]): void;
  /** 2026-12-04 页面全局变量：脚本里只有读取、没有声明的名字（Gas = "headers"……），断点时只读地读到的值（page-globals.ts） */
  /** gone：这次确实读过、但已经不是字符串 / 数字 / 布尔（变成对象、被删掉、变成访问器）的名字：之前读到的值要撤回 */
  setGlobalValues?(url: string, values: GlobalValue[], gone: string[]): void;
  /** 断点停下了（自动分析马上开始）、分析做完了：这期间读到的新证据攒着，做完再更新右栏（restored-view.ts 的 holdRefresh） */
  analysing?(on: boolean): void;
  /** Phase 6：还原视图给出的分支条件还原写法（键：节点类型:原文起点:原文终点） */
  getConditionTexts?(url: string): Map<string, string>;
  /** 断点停在还没分析完的脚本里：把它排到分析队列最前面（返回 false 表示它不在队列里） */
  prioritizeAnalysis?(scriptId: string): boolean;
}

/** closureEval 要找的函数：在原文里的范围，函数对象的 length 与可能的 name（decrypt-sites.ts 的 fnIdentity） */
export interface ClosureFn { key: string; start: number; end: number; arity: number; names: string[]; deep?: boolean }

export interface ManualPanel {
  handleResponse(msg: any): void;
  onPaused(info: DebuggerPausedInfo): void;
  onResumed(): void;
  onPageReset(): void;
  onRecord(record: ManualCaptureRecord): void;
  getCaptures(): DecoderCapture[];
  /** 某个脚本的静态分析刚完成：若断点正停在它里面、当时因为没有分析结果没能解码，现在补上 */
  onScriptAnalyzed(scriptId: string): void;
  /**
   * 2026-12-02 不下断点也能解码：选中的脚本分析完成、页面没有暂停时调用。解码函数和字符串数组声明在脚本顶层（全局读得到）时，
   * 在脚本所在的执行上下文里只读核对后用沙箱补出全部调用并应用到右栏；解码函数在闭包里的仍要下断点
   */
  decodeWithoutPause(scriptId: string): Promise<void>;
  /** 在不下断点解码用的那个 Worker 里算（decoder-analysis.worker.ts 带 op 的请求）；Worker 用不了、出错、超时：null */
  offThread<T>(req: Record<string, unknown>, timeoutMs?: number): Promise<T | null>;
  /** 清理网站缓存之后：停在断点上就重新分析这一处断点；没停就允许再做一次不下断点解码 */
  rerun(): void;
  /** 设置页「清理这个网站的缓存」：清掉手动断点取得的值（不改变当前的暂停状态） */
  clearRecords(): void;
  /**
   * 左栏选中的表达式：在暂停帧里只读求值（见 selection-eval.ts；2026-12-01 用户：选中后鼠标悬停显示值）。
   * 没有暂停时返回 null（不显示）；decoded 为右栏用的已验证替换（原文偏移 → 值的写法）
   */
  evaluateSelection(target: { url: string; source: string; scriptId?: string }, req: SelectionRequest, decoded: DecodedSpan[]): Promise<{ ok: boolean; text: string; frame?: string; functionLocation?: { scriptId: string; lineNumber: number; columnNumber: number; viaBind?: boolean }; functionSource?: string; nativeCall?: NativeFn } | null>;
  /**
   * 2026-12-09 悬停提示框的「复现代码」：选中的函数在断点处的这次调用（md5(signatureold) 里选中 md5）。
   * 每个参数、整个调用的结果都在挑好的那一帧里只读求，写成 JSON（只收纯数据；V8 拒绝的给原因）。没有暂停时返回 null。
   * native：调用的是浏览器自带的函数，参数、结果按 native-repro.ts 的 exactValues 读（undefined、NaN 不会变成 null），多给 native 那几样
   */
  evaluateCall(target: { url: string; source: string; scriptId?: string }, req: SelectionRequest, decoded: DecodedSpan[], native?: boolean): Promise<CallValues | null>;
  /**
   * 2026-12-16 「复现代码」：这次调用返回的是 Promise（CallValues.promise 的 wait），让页面把这一句走完，停在后一句，读它 await 得到的。
   * 走完以前页面停在别的断点上也接着等；cancelFinish：对话框关了，不等了
   */
  /** 从停着的函数对象出发取代码（panel/live-export.ts）：和后台说的话 */
  live(op: LiveOp): Promise<LiveAnswer>;
  /** 选中的函数在停着的哪一帧里、怎么取到它（不知道怎么调用的）；没有暂停、读不到 null */
  liveTarget(target: { url: string; source: string; scriptId?: string }, req: SelectionRequest, decoded: DecodedSpan[]): Promise<LiveCall | null>;
  /** 在停着的那一帧里只读求值，JSON 文字 */
  readIn(at: { frameIndex: number; pauseId: number }, expression: string): Promise<{ json: string } | { reason: string }>;
  finishCall(ticket: FinishTicket): Promise<FinishOutcome>;
  /** 2026-12-25 「继续运行并核对」：让页面继续，读这个函数下一次被调用的参数和返回值（debugger/watch-call.ts）。cancelFinish 也取消它 */
  watchCall(spec: Omit<WatchSpec, 'id' | 'json' | 'timeoutMs'>): Promise<WatchOutcome>;
  cancelFinish(): void;
  /** 后台的 call-finished 事件 */
  onCallFinished(id: number, outcome: FinishOutcome | WatchOutcome): void;
  /** 2026-12-02：断点读到的对象变量的完整写法（点开行尾的值时用）；暂停变了或取不到返回 null */
  fullObject(objectId: string, pauseId: number): Promise<string | null>;
  /**
   * 2026-12-02 路线第 4 项：导出函数时，在暂停帧里读这次调用的输入、外部名字的值（只收纯数据），再用同样的输入在页面里只读调用它，
   * 得到页面算出的结果。[start, end) 是函数在原文里的范围（右栏对回来的）；reads 用原名，closure 只在这个函数自己的帧里读。没有暂停时返回 null
   */
  exportProbe(target: { url: string; source: string; scriptId?: string }, start: number, end: number, reads: Array<{ name: string; kind: 'closure' | 'global' }>, known?: { args: string; expected: string | null }, pre?: ExportStatic | null): Promise<ExportProbe | null>;
  /**
   * 2026-12-02 路线第 3 项：名字像标准摘要的函数（与 CryptoJS 的摘要）用 "abc" 在页面里只读调用一次，与标准结果比。
   * 暂停时先在这个脚本的帧里调用，再在脚本所在的执行上下文里（只有全局读得到的函数）；按名字取到的必须是同一个函数（看定义位置）。
   * 这次没法调用的（闭包里的函数又没有暂停）reason 为 'pending'，面板下次再试
   */
  checkHashVectors(target: { url: string; source: string; scriptId?: string }, items: HashVectorItem[]): Promise<CryptoVectorResult[]>;
  /** 2026-12-24 全局别名（dd.a 与 CryptoJS）：在脚本所在的执行上下文里只读比较每一对此刻是不是同一个值；null 是页面里现在没有值，undefined 是这次没有读成 */
  checkAliasPairs(target: { url: string; source: string; scriptId?: string }, pairs: AliasPair[]): Promise<(boolean | null | undefined)[]>;
  /**
   * 2026-12-05 按定义位置找到页面里活着的函数（含闭包里的），在它的闭包里只读求值，不需要暂停（后台的 closureEval）。
   * fns 的 start / end 是函数在 target.source 里的范围。没有连接调试器、这个脚本不在页面里时返回 null
   */
  closureEval(target: { url: string; source: string; scriptId?: string }, fns: ClosureFn[], evals: ClosureEvalRequest[]): Promise<ClosureEvalResult | null>;
  /** 2026-12-03 路线第 8 项：一个请求的返回内容（Network.getResponseBody）；取不到时给原因 */
  responseBody(requestId: string, url: string): Promise<{ body: string; base64Encoded: boolean; truncated: boolean; via?: string } | { error: string }>;
  /**
   * 2026-12-05 页面现在的 HTML（主文档，DOM.getOuterHTML：不在页面里执行代码）。页面 HTML 的原文读不到时用
   * （DevTools 在页面加载之后才打开，浏览器已不留原文）；没有连接调试器、读不到时给原因
   */
  liveHtml(): Promise<{ url: string; html: string } | { error: string }>;
  /**
   * 2026-12-03 路线第 8 项：用页面里的解密函数只读地解一次 value。[start, end) 为函数在原文里的范围；
   * 暂停时先在各帧里找，再在脚本所在的执行上下文里找；按 outsideRefFor 的写法取到的必须是这个函数（看定义位置）。
   * ref、nested 由调用的地方先算好（response-decode.ts 的 outsideRefsFor，面板在 Worker 里算）：这里不解析脚本、不走语法树
   * （2026-12-05 实测：每个候选走一遍语法树，一次调用占面板主线程 1.2～1.5 秒）。alive 返回 false 时不再试剩下的候选
   */
  /** argCode：传给它的参数的写法（默认是 value 的字符串字面量；二进制的写成 ArrayBuffer） */
  tryDecrypt(target: { url: string; source: string; scriptId?: string }, items: DecryptTryItem[], value: string, alive?: () => boolean, argCode?: string): Promise<DecryptTry[]>;
}

/** 在页面里试解密的结果：out 为结果的 JSON 文本 */
export interface DecryptTryItem {
  label: string;
  start: number;
  end: number;
  /** 从函数外面取到它的写法；取不到时 null */
  ref: string | null;
  /** [start, end) 里嵌套的函数：按 ref 取到的函数定义位置落在这些里面的不算 */
  nested: { start: number; end: number }[];
}
export interface DecryptTry {
  label: string;
  ref: string | null;
  out?: string;
  reason?: string;
  /** 在哪里调用的（帧或全局） */
  where?: string;
  /** 从外面取不到这个函数（闭包里、模块里的局部函数）：面板再按定义位置找页面里的函数对象调用 */
  unreachable?: boolean;
}

/** 要核对的摘要函数：at、fn 为原文位置；name 为原文里的名字（CryptoJS 用 expression） */
export interface HashVectorItem {
  label: string;
  algo: string;
  at: number;
  fn: { start: number; end: number } | null;
  expression: string | null;
  name: string | null;
}

/** 导出函数时在页面里读到的东西（都是 JSON 文本） */
export interface ExportProbe {
  /** 用的哪一帧（调用栈里没有这个函数时 null） */
  frame: string | null;
  /** 这次调用的输入（JSON 数组） */
  args: string | null;
  argsError?: string;
  /** 按原名：读到的 JSON 文本，或读不了的原因 */
  values: Record<string, { json: string } | { reason: string }>;
  /** 页面里用同样的输入算出的结果（JSON；返回 undefined 时是 undefined） */
  expected: string | null;
  expectedError?: string;
}

/** 断点处的一次调用（evaluateCall）：参数、结果都是 JSON 文本；读不了的为 null，带原因 */
export type CallValues =
  | {
    ok: true;
    /** 原文里被调函数、每个参数的写法 */
    callee: string;
    argTexts: string[];
    /** 这次调用在原文里从哪到哪 */
    start: number;
    end: number;
    /** 这次调用的输入（JSON 数组） */
    args: string | null;
    argsReason?: string;
    /** 页面里只读调用一次得到的结果（JSON；返回 undefined 时是 undefined） */
    expected: string | null;
    expectedReason?: string;
    /** 在哪一帧求的 */
    frame: string;
    /** 页面的地址、navigator.userAgent（要用 iv8 补环境时写进脚本）；读不到 null */
    page: { url: string; userAgent: string } | null;
    /** 被调的是对象的方法时，那个对象自己和它原型上的属性名（认 sm-crypto 的 sm2 这类库自己的函数）；不是方法、读不到时 null */
    calleeKeys: string[] | null;
    /** 那个对象是 JSEncrypt 的实例时，上面设好的密钥（jsencryptKeyPem 认的写法）；没设、读不到 null */
    rsaKey: string | null;
    /** 这次调用执行着的时候，V8 给的调用者的位置落在原文的哪一段（见 callSite） */
    site: { from: number; to: number } | null;
    /** 选中的函数是经混淆器的代理函数调用的（原文 O.f(md5, t)，右栏 md5(t)）时，hops 是中间隔着几层，直接调用的 0。只在 native 或者经代理调用时有 */
    via?: { hops: number };
    /** 调用的是浏览器自带的函数时：被调函数的写法（已解码的换成值）、它所在的对象是纯数据时的值 */
    native?: { callee: string; self: string | null };
    /** 断点停在这次调用的什么地方 */
    moment: CallMoment | null;
    /** 这次调用在停着的那一帧里怎么写 */
    live?: LiveCall;
    /**
     * V8 不让读、要拆开写的（core/cryptojs-call.ts）：whole 整个调用（crypto-js 自己的函数、参数读不到的标准内置函数），不是 whole 的只拆了参数。
     * live：页面里此刻的 CryptoJS 的文字
     */
    composed?: { part: Composed['part']; lib: Composed['lib']; whole: boolean; live: string | null };
    /** 它返回的是 Promise、只读调用拿不到结果时：页面这次 await 得到的怎么拿；不是 Promise 的 null */
    promise: PromiseResult | null;
    /** V8 不让只读调用、断点停在这次调用后面时：代码把结果存在哪，那里现在的值（JSON）。它可能又变过，和切出的代码算出的一样才能说明问题 */
    stored?: string;
  }
  /** lib：选中的就是 crypto-js 自己的函数，切它的代码没有用 */
  | { ok: false; reason: string; lib?: true };

/**
 * ready：断点停在这一句后面，已经在变量里（doubt：现在读到的参数不一定是调用时的，为什么；一定是的空着）；wait：要让页面把这一句走完（finishCall）；no：拿不到，为什么。
 * part：读到的是结果的哪一部分（core/call-finish.ts 的 FinishPlan）
 */
export type PromiseResult = { at: 'ready'; json: string; doubt: string; part: ResultPart } | { at: 'wait'; ticket: FinishTicket; part: ResultPart } | { at: 'no'; reason: string };
export interface ResultPart { path: string[]; keys?: string[]; parsed: boolean }
export interface FinishTicket { pauseId: number; spec: Omit<FinishSpec, 'id'> }
/** 页面运行多久还没走完这一句就不等了（停在别的断点上的时间不算） */
export const FINISH_TIMEOUT_MS = 15000;
/** 等它下一次被调用：用户可能要去翻页、重新搜索 */
export const WATCH_TIMEOUT_MS = 60000;
const JSON_OF_THIS = 'function () { return ' + pageJsonExpression('this') + '; }';

interface CallSiteChoice {
  cand: CandidateDecoder;
  entry: CdpPosition;
  call: CdpPosition;
  label: string;
  callText: string;
  /** 0：与暂停位置在同一个函数里；1：暂停所在函数的嵌套函数里；2：其他位置 */
  rank: 0 | 1 | 2;
  /** 调用表达式在源码里的起点偏移 */
  start: number;
  /** 断点处要先核对解码函数此刻的绑定（见 DecoderCallSite.runtimeIdentity） */
  runtimeIdentity?: string;
}

/**
 * 2026-12-02 不下断点也能解码：没有暂停时用脚本所在的执行上下文代替暂停帧（evalInFrame 据 contextId 改用全局求值）。
 * 2026-12-06 jianyu360 main-cabdead5.js：ES module 顶层的名字不在全局上，带上 moduleAnchors（模块顶层、从不重新赋值的函数）时在模块作用域里求值
 */
type GlobalFrame = ManualFrameInfo & { contextId?: number; moduleAnchors?: ClosureTarget[] };

interface PendingRequest {
  type: string;
  timer: number;
  resolve: (m: any) => void;
}

function noopPanel(): ManualPanel {
  return {
    handleResponse() {},
    onPaused() {},
    onResumed() {},
    onPageReset() {},
    onRecord() {},
    getCaptures: () => [],
    onScriptAnalyzed() {},
    decodeWithoutPause: async () => {},
    offThread: async () => null,
    rerun() {},
    clearRecords() {},
    evaluateSelection: async () => null,
    evaluateCall: async () => null,
    live: async () => ({ ok: false, error: '没有连接调试器' }),
    liveTarget: async () => null,
    readIn: async () => ({ reason: '没有连接调试器' }),
    finishCall: async () => ({ status: 'gone', reason: '没有连接调试器' }),
    watchCall: async () => ({ status: 'gone', reason: '没有连接调试器' }),
    cancelFinish() {},
    onCallFinished() {},
    fullObject: async () => null,
    exportProbe: async () => null,
    checkHashVectors: async () => [],
    checkAliasPairs: async (_target, pairs) => pairs.map(() => undefined),
    closureEval: async () => null,
    responseBody: async () => ({ error: '没有连接调试器' }),
    liveHtml: async () => ({ error: '没有连接调试器' }),
    tryDecrypt: async () => [],
  };
}

function errText(e: any): string {
  return e && e.message ? String(e.message) : String(e);
}

function fmt(v: RuntimeValue | undefined): string {
  if (!v) return '—';
  if (v.type === 'undefined') return 'undefined';
  if (v.type === 'null') return 'null';
  if (v.type === 'string') return JSON.stringify(v.value) + (v.truncated ? ' …(已截断)' : '');
  if (v.unserializable) return v.unserializable;
  if (v.value !== undefined) return String(v.value);
  // 2026-12-01：数组、对象显示内容（V8 预览）
  if (v.preview) return v.preview;
  const d = v.description ? String(v.description) : v.type;
  return d.length > 120 ? d.slice(0, 120) + '…' : d;
}

function fileOf(url: string, scriptId: string): string {
  return url ? (url.split('/').pop() || url) : 'script:' + scriptId;
}

/** 每一行开头的偏移（\n 分行；只用于把解码函数入口位置换成偏移） */
function lineStartsOf(text: string): number[] {
  const out = [0];
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) out.push(i + 1);
  return out;
}
export function initManualPanel(ctx: ManualPanelContext): ManualPanel {
  const section = document.getElementById('man-section');
  const stateEl = document.getElementById('man-state') as HTMLSpanElement | null;
  const btnRefresh = document.getElementById('btn-man-refresh') as HTMLButtonElement | null;
  const btnClear = document.getElementById('btn-man-clear') as HTMLButtonElement | null;
  const frameSel = document.getElementById('man-frame') as HTMLSelectElement | null;
  const btnScopes = document.getElementById('btn-man-scopes') as HTMLButtonElement | null;
  const callSiteSel = document.getElementById('man-callsite') as HTMLSelectElement | null;
  const btnEval = document.getElementById('btn-man-eval') as HTMLButtonElement | null;
  const btnEvalAll = document.getElementById('btn-man-eval-all') as HTMLButtonElement | null;
  const autoBox = document.getElementById('man-auto') as HTMLInputElement | null;
  // 关掉自动解码时展开「高级」区域：这时要手动选择调用点求值
  const advanced = document.getElementById('man-advanced') as HTMLDetailsElement | null;
  autoBox?.addEventListener('change', () => { if (advanced && !autoBox.checked) advanced.open = true; });
  const infoEl = document.getElementById('man-info') as HTMLDivElement | null;
  const scopesEl = document.getElementById('man-scopes') as HTMLPreElement | null;
  const resultEl = document.getElementById('man-result') as HTMLDivElement | null;
  const recordsEl = document.getElementById('man-records') as HTMLDivElement | null;
  // 2026-11-29 用户要求去掉手动断点页顶上那一栏：状态标签（工具栏里已有）和「清空记录」不再有，自动解码开关移到设置页
  if (!section || !btnRefresh || !frameSel || !btnScopes || !callSiteSel || !btnEval || !infoEl || !scopesEl || !resultEl || !recordsEl) {
    return noopPanel();
  }

  let paused = false;
  let busy = false;
  let frames: ManualFrameInfo[] = [];
  let choices: CallSiteChoice[] = [];
  let seq = 0;
  let pending: PendingRequest | null = null;
  let queue: Promise<unknown> = Promise.resolve();
  const table = new Map<string, DecoderCapture>();
  const records: ManualCaptureRecord[] = [];
  const astCache = new Map<string, ReturnType<typeof parseCode>>();
  /** 入口 -> 缓存读取规则（null 表示没有可证明的私有缓存） */
  const cachePlans = new Map<string, CacheReadPlan | null>();
  let autoRunning = false;
  /** 面板收到的每次暂停和恢复都加 1：自动分析据此判断它分析的那次暂停是否还在 */
  let pauseGen = 0;
  /** 等待静态分析的那次暂停（断点命中时脚本还没分析完） */
  let waitingAnalysis: { scriptId: string; gen: number } | null = null;
  let rerunPending = false;
  /** 已经走完自动分析（读调用栈、分析、跳转）的那次暂停 */
  let doneGen = -1;
  /** 同一时间只有一轮自动分析；正在分析时到来的暂停，由这一轮结束后接着处理 */
  let driving = false;
  /** 当前帧所在脚本里的全部调用点（不截断；下拉框 choices 只列离暂停位置最近的若干个） */
  let allChoices: CallSiteChoice[] = [];

  // 与 Background 的请求/响应：响应没有请求编号，所以所有请求串行发送，一次只等一个响应类型
  function request(msg: Record<string, unknown>, responseType: string): Promise<any> {
    const run = (): Promise<any> => new Promise<any>((resolve, reject) => {
      const port = ctx.getPort();
      if (!port) {
        reject(new Error('与 Background 的连接已断开'));
        return;
      }
      const timer = window.setTimeout(() => {
        if (pending && pending.timer === timer) pending = null;
        reject(new Error('等待 Background 响应超时（' + responseType + '）'));
      }, REQUEST_TIMEOUT_MS);
      pending = {
        type: responseType,
        timer,
        resolve: (m: any) => {
          window.clearTimeout(timer);
          resolve(m);
        },
      };
      try {
        port.postMessage(Object.assign({ tabId: ctx.tabId }, msg));
      } catch (e: any) {
        window.clearTimeout(timer);
        pending = null;
        reject(e);
      }
    });
    const p = queue.then(run, run);
    queue = p.catch(() => undefined);
    return p;
  }

  function handleResponse(msg: any): void {
    if (!pending || pending.type !== msg.type) return;
    const p = pending;
    pending = null;
    p.resolve(msg);
  }

  // 带上帧所属的暂停编号：用户已经继续执行或停到了下一处断点时，后台拒绝，不会在另一次暂停的同序号帧里求值
  async function evalInFrame(frame: ManualFrameInfo, expression: string, full = false): Promise<{ success: boolean; result?: RuntimeValue; error?: string; sideEffectBlocked?: boolean; functionLocation?: { scriptId: string; lineNumber: number; columnNumber: number; viaBind?: boolean }; functionSource?: string }> {
    // 2026-12-02 不下断点也能解码：没有暂停时传进来的是 globalFrame，在脚本所在的执行上下文里只读求值（throwOnSideEffect 同样固定为 true）
    const contextId = (frame as GlobalFrame).contextId;
    const anchors = (frame as GlobalFrame).moduleAnchors;
    if (typeof contextId === 'number' && anchors && anchors.length) {
      const m = await request({ type: 'manual-capture-evaluate-module', contextId, anchors, expression, ...(full ? { full: true } : {}) }, 'manual-capture-evaluate-module-response');
      return (m && m.data) || { success: false, error: 'Background 没有返回结果' };
    }
    if (typeof contextId === 'number') {
      const g = await request({ type: 'manual-capture-evaluate-global', contextId, expression, ...(full ? { full: true } : {}) }, 'manual-capture-evaluate-global-response');
      return (g && g.data) || { success: false, error: 'Background 没有返回结果' };
    }
    const r = await request({ type: 'manual-capture-evaluate', frameIndex: frame.index, pauseId: frame.pauseId, expression, ...(full ? { full: true } : {}) }, 'manual-capture-evaluate-response');
    return (r && r.data) || { success: false, error: 'Background 没有返回结果' };
  }

  /**
   * 绑定指纹探针。2026-12-01 政采云实测：页面改写了 Function.prototype.toString，探针调用它被 V8 按副作用拒绝（全部 probe-failed）。
   * 只在被 V8 拒绝时：只读地读这个名字（不调用）取函数对象的定义位置，按本脚本源码在那个位置的函数算指纹，交给同一套指纹比对
   */
  async function probeBinding(frame: ManualFrameInfo, script: DiscoveredScript, probeExpr: string): Promise<Awaited<ReturnType<typeof evalInFrame>>> {
    const r = await evalInFrame(frame, probeExpr);
    if (r.success || !r.sideEffectBlocked || typeof script.source !== 'string') return r;
    const name = /\)\(([A-Za-z_$][\w$]*)\)$/.exec(probeExpr)?.[1];
    if (!name) return r;
    const f = await evalInFrame(frame, name);
    if (!f.success || !f.functionLocation) return r;
    const fp = fingerprintAtFunctionLocation({ scriptId: script.scriptId, source: script.source, url: script.url, startLine: script.startLine, startColumn: script.startColumn }, f.functionLocation);
    return fp ? { success: true, result: { type: 'string', value: fp } as RuntimeValue } : r;
  }

  /**
   * 2026-12-04 易盾：计划要求核对解码函数此刻的绑定时（脚本里有内容无法读取、可能给它重新赋值的 eval），
   * 只读地求值根名字（不调用），取函数对象的 [[FunctionLocation]]，与静态分析的解码函数比定义位置。
   * 返回 undefined：不用核对；null：通过；字符串：不通过的原因。同一次暂停里同一个名字只取一次。
   * 2026-12-25：经典脚本顶层的 var / let 别名也这样核对（names 里每一个名字都要通过）
   */
  async function identityOf(frame: ManualFrameInfo, script: DiscoveredScript, plan: ManualPlan, perPause?: Map<string, any>): Promise<string | null | undefined> {
    if (!plan.runtimeIdentity || typeof script.source !== 'string') return undefined;
    const vs: ValidationScript = { scriptId: script.scriptId, source: script.source, url: script.url, startLine: script.startLine, startColumn: script.startColumn };
    for (const name of plan.runtimeIdentity.names) {
      const k = 'identity|' + name;
      let r = perPause?.get(k);
      if (!r) {
        r = await evalInFrame(frame, name);
        perPause?.set(k, r);
      }
      const problem = runtimeIdentityProblem(vs, plan, r && r.success ? r.functionLocation : null, name);
      if (problem) return r && !r.success && r.error ? problem + '（' + String(r.error).slice(0, 80) + '）' : problem;
    }
    return null;
  }

  function setResult(text: string): void {
    resultEl!.textContent = text;
    resultEl!.hidden = text === '';
  }

  function setInfo(text: string): void {
    infoEl!.textContent = text;
  }

  function renderState(): void {
    if (!stateEl) return;
    stateEl.textContent = paused ? '已暂停' : '运行中';
    stateEl.className = 'rt-value rt-badge ' + (paused ? 'paused' : 'running');
  }

  function updateControls(): void {
    const haveFrames = frames.length > 0;
    frameSel!.disabled = !haveFrames || busy;
    btnScopes!.disabled = !haveFrames || busy;
    callSiteSel!.disabled = choices.length === 0 || busy;
    btnEval!.disabled = !haveFrames || choices.length === 0 || busy;
    if (btnEvalAll) btnEvalAll.disabled = !haveFrames || !choices.some((c) => c.rank === 0) || busy;
    btnRefresh!.disabled = busy;
  }

  function selectedFrame(): ManualFrameInfo | undefined {
    return frames[Number(frameSel!.value)];
  }

  function astOf(script: DiscoveredScript): ReturnType<typeof parseCode> {
    const key = script.scriptId + ':' + (script.source ? script.source.length : 0);
    let ast = astCache.get(key);
    if (!ast) {
      ast = parseCode(script.source as string);
      astCache.set(key, ast);
    }
    return ast;
  }

  /** 每个脚本、每个候选解码函数的入口与调用点（与暂停位置无关）；页面刷新时清空 */
  const siteCache = new Map<string, { entry: CdpPosition | undefined; sites: ReturnType<typeof collectDecoderCallSites> }>();
  /** 入口与调用点只取决于脚本与候选函数，与暂停位置无关：按脚本缓存（2026-11-30 nhsa：每次断点都重算，主线程卡 6 秒以上） */
  function sitesOf(script: DiscoveredScript, cand: CandidateDecoder, ast: ReturnType<typeof parseCode>, vs: ValidationScript): { entry: CdpPosition | undefined; sites: ReturnType<typeof collectDecoderCallSites> } {
    const ck = script.scriptId + ':' + (script.source as string).length + ':' + cand.location.start;
    let cached = siteCache.get(ck);
    if (!cached) {
      let entry: CdpPosition | undefined;
      try {
        const plan = computeCapturePlan(script.source as string, cand.location.start, ast);
        if (plan.supported && plan.entry) entry = plan.entry;
      } catch {
        entry = undefined;
      }
      cached = { entry, sites: entry ? collectDecoderCallSites(vs, entry) : [] };
      siteCache.set(ck, cached);
    }
    return cached;
  }

  /**
   * 2026-12-04 用户：「刚分析完的话滚动代码、调整宽度等会卡，过一会就好了」。不下断点解码之前的静态规划（切出沙箱程序、找出全部调用点）
   * 原来在面板主线程上算，实测 3.4 MB 的脚本连续占 5 秒，这期间滚动、拖动都不动。改在 Worker 里算：同一个函数、同一份源码，
   * 结果是普通数据（见 decoder-analysis.worker.ts 带 op 的请求）。Worker 不可用、出错或超时就照旧在主线程上算。
   * 只有没有断点的这条路用它；断点命中时仍在主线程上直接算（那时用户在等值，源码也已经解析过，不多绕一圈）。
   */
  const PLAN_TIMEOUT_MS = 60000;
  /** 不下断点解码时，Worker 里一批规划多少个调用 */
  const PLAN_CHUNK = 8000;
  let planWorker: Worker | null = null;
  let planWorkerBroken = false;
  let planReqId = 0;
  const planPending = new Map<number, (r: unknown) => void>();
  // 2026-12-07 内存预算（worker-budget.ts）：面板和它的 Worker 合用 4 GB。这个 Worker 解码一个 4.7 MB 的脚本时到过 1.6 GB，
  // 算完留下的垃圾闲着不回收。每个请求按要解析的源码大小报一个估计值，放行了才发给 Worker；别的活放不下、别的闲着的都关了还不够时，
  // 这个 Worker 没有在算的请求就关掉（排最后：里面留着解析过的脚本和位置索引，关了下次要重新解析）。
  // 正在不下断点解码一个脚本时（规划、验证一步接一步，用的都是这里解析过的那一份；实测中途被关掉，这一步从 12 秒变成 37 秒）先不关：
  // 要地方的活等这一轮做完，等得太久了（force）才关
  const planSlot = panelBudget.open('不下断点解码的 Worker', (force) => {
    if (planPending.size > 0) return false;
    if (globalTask && !force) return 'later';
    if (planWorker) { try { planWorker.terminate(); } catch { /* 已经结束 */ } planWorker = null; }
    return true;
  }, { last: true });
  /** 一个请求要解析多少个字符的源码：验证与预检只解析有解码值的脚本，别的按请求里带的源码算 */
  function planChars(req: Record<string, unknown>): number {
    if (req.op === 'validate-dry' && Array.isArray(req.captures) && Array.isArray(req.scripts)) {
      const ids = new Set<unknown>();
      for (const c of req.captures as { scriptId?: unknown }[]) ids.add(c?.scriptId);
      let n = 0;
      for (const sc of req.scripts as { scriptId?: unknown; source?: unknown }[]) if (ids.has(sc?.scriptId) && typeof sc.source === 'string') n += sc.source.length;
      return n;
    }
    return sourceChars(req);
  }
  /**
   * timeoutMs：等多久就不等了（交回 null，调用方照旧在主线程上算）。
   * 2026-12-06 nhsa：面板应用解码值之前的验证与预检也用这一个实例（ManualPanel.offThread）：规划时解析过的脚本、建过的位置索引接着用。
   * 另开一个 Worker 时，验证 6 万个解码值要 117 秒（主线程上 3 秒，那时规划已经在主线程上做过）
   */
  function offThread<T>(req: Record<string, unknown>, timeoutMs = PLAN_TIMEOUT_MS): Promise<T | null> {
    if (planWorkerBroken || typeof Worker === 'undefined') return Promise.resolve(null);
    // 内存预算放行了才发给 Worker（等多久的计时也从那时起）；做完、超时、出错都把放行还回去
    return panelBudget.begin(planSlot, estimateBytes(planChars(req), PLAN_BYTES_PER_CHAR))
      .then(() => postOffThread<T>(req, timeoutMs))
      .finally(() => { panelBudget.endSoon(planSlot); });
  }
  function postOffThread<T>(req: Record<string, unknown>, timeoutMs: number): Promise<T | null> {
    if (planWorkerBroken) return Promise.resolve(null);
    try {
      if (!planWorker) {
        const w = new Worker(new URL('../workers/decoder-analysis.worker.ts', import.meta.url), { type: 'module', name: 'ob-plan' });
        w.onmessage = (ev: MessageEvent) => {
          const d = ev.data;
          const done = planPending.get(d?.id);
          if (!done) return;
          planPending.delete(d.id);
          done(d.ok ? d.result : null);
        };
        w.onerror = () => {
          planWorkerBroken = true;
          for (const done of [...planPending.values()]) done(null);
          planPending.clear();
          try { w.terminate(); } catch { /* 已经结束 */ }
          planWorker = null;
          panelBudget.released(planSlot);
        };
        planWorker = w;
      }
      const id = ++planReqId;
      const w = planWorker;
      return new Promise<T | null>((resolve) => {
        const timer = setTimeout(() => { if (planPending.delete(id)) resolve(null); }, timeoutMs);
        planPending.set(id, (r) => { clearTimeout(timer); resolve(r as T | null); });
        w.postMessage({ id, ...req });
      });
    } catch {
      planWorkerBroken = true;
      return Promise.resolve(null);
    }
  }
  async function planSandboxOffThread(source: string, rootName: string, at?: number): Promise<ReturnType<typeof planSandboxProgram>> {
    const r = await offThread<ReturnType<typeof planSandboxProgram>>({ op: 'sandbox-plan', source, rootName, ...(typeof at === 'number' ? { at } : {}) });
    return r && typeof r === 'object' && typeof (r as any).ok === 'boolean' ? r : planSandboxProgram(source, rootName, at);
  }
  async function sitesOfOffThread(script: DiscoveredScript, cand: CandidateDecoder, ast: () => ReturnType<typeof parseCode>, vs: ValidationScript): Promise<{ entry: CdpPosition | undefined; sites: ReturnType<typeof collectDecoderCallSites> }> {
    const ck = script.scriptId + ':' + (script.source as string).length + ':' + cand.location.start;
    const hit = siteCache.get(ck);
    if (hit) return hit;
    const r = await offThread<{ entry?: CdpPosition; sites: ReturnType<typeof collectDecoderCallSites> }>({ op: 'call-sites', script: vs, ownerStart: cand.location.start });
    if (r && Array.isArray(r.sites)) {
      // 等 Worker 的时候断点流程可能已经算过并存下了：用已有的
      const cached = siteCache.get(ck) ?? { entry: r.entry, sites: r.sites };
      siteCache.set(ck, cached);
      return cached;
    }
    return sitesOf(script, cand, ast(), vs);
  }

  // 调用点来自静态发现的候选解码函数：只列字面量参数的直接调用，按离暂停行的距离排序。最终是否可用由 planManualCapture 再检查一遍
  /** 每次重新列调用点加一：让出主线程之后发现又开始了新的一轮（例如新的暂停），这一轮就停下 */
  let callSiteSeq = 0;
  async function renderCallSites(): Promise<void> {
    const mySeq = ++callSiteSeq;
    callSiteSel!.textContent = '';
    choices = [];
    allChoices = [];
    const frame = selectedFrame();
    if (!frame) {
      updateControls();
      return;
    }
    const script = ctx.getScript(frame.scriptId);
    if (!script || !script.source) {
      // 2026-11-30：断点在页面加载期间命中（例如 webpack 的 __webpack_require__），面板还没收到这个脚本的源码。
      // 记下这次暂停在等它；脚本取到源码、分析完成时（onScriptAnalyzed）补上自动解码，不用继续运行再命中一次
      if (paused && frame.index === 0) waitingAnalysis = { scriptId: frame.scriptId, gen: pauseGen };
      setInfo('帧所在脚本 ' + frame.scriptId + ' 的源码还没取到' + (paused ? '：取到并分析完成后自动解码当前断点，不用继续运行。' : '，无法静态定位调用点。'));
      updateControls();
      return;
    }
    if (ctx.isRetired(script.scriptId)) {
      setInfo('脚本 ' + script.scriptId + ' 已过期（页面已刷新），不能用于手动求值。');
      updateControls();
      return;
    }
    const res = script.discoveryResult as DiscoveryResult | undefined;
    if (!res || !res.analyzed) {
      // 2026-11-30 用户：「每次都要等 Decoder 跑完吗」。断点停在还没分析完的脚本里：把它排到分析队列最前面，
      // 记下这次暂停；分析完成时（onScriptAnalyzed）对同一次暂停补上自动解码，不用继续运行再命中一次
      const failed = script.analysisError;
      // 2026-12-01 jianyu360：分析曾被拒（队列已满）或失败的脚本，断点停在里面时也重新排到最前面（不再只显示失败）
      if (paused && ctx.prioritizeAnalysis?.(script.scriptId)) {
        waitingAnalysis = { scriptId: script.scriptId, gen: pauseGen };
        setInfo('脚本 ' + script.scriptId + ' 的静态分析' + (failed ? '之前没完成（' + failed + '），已重新' : '还没完成，已') + '排到最前面；分析完成后自动解码当前断点，不用继续运行。');
      } else {
        setInfo('脚本 ' + script.scriptId + ' 还没有可用的静态分析结果' + (failed ? '（分析失败：' + failed + '）' : '') + '。');
      }
      updateControls();
      return;
    }
    const min = ctx.getMinConfidence();
    const cands = res.candidates.filter((c) => !!c.name && (c.confidence === 'high' || (min === 'medium' && c.confidence === 'medium')));
    if (cands.length === 0) {
      setInfo('该脚本没有满足当前门槛（' + min + '）的候选解码函数。门槛在设置 → 手动断点里切换，默认只用高可信度。');
      updateControls();
      return;
    }
    let ast: ReturnType<typeof parseCode>;
    try {
      ast = astOf(script);
    } catch (e: any) {
      setInfo('脚本源码解析失败：' + errText(e));
      updateControls();
      return;
    }
    // 2026-11-28：调用点从 AST 收集，含别名调用（jsjiami 的业务调用全经别名），每个都经 resolveCalleeIdentity 证明只指向该解码函数；
    // 按与暂停位置的字符距离排序，暂停所在函数本身的调用点排在最前（单行脚本按行距排序会失效）
    const vs: ValidationScript = { scriptId: script.scriptId, source: script.source, url: script.url, startLine: script.startLine, startColumn: script.startColumn };
    const seenCall = new Set<string>();
    const raw: Array<CallSiteChoice & { distance: number }> = [];
    // 2026-11-30 nhsa：第一次断点要为每个候选解码函数找入口、收集调用点（共几秒）。超过 30ms 就让出一次主线程，点击、滚动不用等它
    let sliceStart = performance.now();
    for (const cand of cands) {
      if (performance.now() - sliceStart > 30) {
        await yieldToUi();
        if (mySeq !== callSiteSeq) return;
        sliceStart = performance.now();
      }
      const cached = sitesOf(script, cand, ast, vs);
      const entry = cached.entry;
      if (!entry) continue;
      const ranked = rankCallSitesForPause(vs, cached.sites, frame.location);
      for (const cs of ranked) {
        const k = cs.call.lineNumber + ':' + cs.call.columnNumber;
        if (seenCall.has(k)) continue; // 外层包装与内层函数都是候选时，同一个调用点只列一次（先列门槛更高的候选）
        seenCall.add(k);
        raw.push({
          cand,
          entry,
          call: cs.call,
          callText: cs.callText,
          rank: cs.rank,
          start: cs.start,
          distance: cs.distance,
          ...(cs.runtimeIdentity ? { runtimeIdentity: cs.runtimeIdentity } : {}),
          label: (cs.rank === 0 ? '★ ' : '') + 'L' + (cs.call.lineNumber + 1) + ':' + (cs.call.columnNumber + 1) + '  ' + cs.callText.slice(0, 80) + (cs.via === 'direct' ? '' : '  （别名）') + (cs.runtimeIdentity ? '  （断点处核对绑定）' : ''),
        });
      }
    }
    raw.sort((a, b) => a.rank - b.rank || a.distance - b.distance);
    allChoices = raw;
    choices = raw.slice(0, MAX_CALLSITE_OPTIONS);
    choices.forEach((c, i) => {
      const o = document.createElement('option');
      o.value = String(i);
      o.textContent = c.label;
      callSiteSel!.appendChild(o);
    });
    const inFn = raw.filter((c) => c.rank === 0).length;
    // 2026-12-04 易盾：脚本里有读不出内容的 eval，解码函数的绑定要在断点处核对
    const rtCheck = raw.filter((c) => c.runtimeIdentity).length;
    setInfo(raw.length === 0
      ? '该脚本里没有能证明指向候选解码函数、且实参全是字面量的调用点。'
      : '共 ' + raw.length + ' 个可求值的调用点（含别名调用），其中 ' + inFn + ' 个在暂停所在的函数里（★）' + (raw.length > choices.length ? '；列出离暂停位置最近的 ' + choices.length + ' 个' : '') + '。'
        + (rtCheck ? '脚本里有读不出内容的 eval，其中 ' + rtCheck + ' 个调用点要先在断点处核对解码函数此刻的定义位置，对上了才取值。' : ''));
    updateControls();
  }

  async function renderFrames(): Promise<void> {
    frameSel!.textContent = '';
    frames.forEach((f) => {
      const o = document.createElement('option');
      o.value = String(f.index);
      o.textContent = '#' + f.index + ' ' + f.functionName + ' @ ' + fileOf(f.scriptUrl, f.scriptId) + ':' + (f.location.lineNumber + 1) + ':' + (f.location.columnNumber + 1);
      frameSel!.appendChild(o);
    });
    await renderCallSites();
    updateControls();
  }

  function renderRecords(): void {
    recordsEl!.textContent = '';
    for (const r of records.slice(0, MAX_RECORDS_SHOWN)) {
      const row = document.createElement('div');
      row.className = 'decoder-info-row';
      const strong = document.createElement('strong');
      strong.textContent = new Date(r.timestamp).toLocaleTimeString();
      const span = document.createElement('span');
      span.textContent = r.functionName + ' @ ' + fileOf(r.scriptUrl, r.scriptId) + ':' + (r.location.lineNumber + 1) + ':' + (r.location.columnNumber + 1) + '  栈深 ' + r.stackDepth;
      row.append(strong, span);
      recordsEl!.appendChild(row);
    }
  }

  async function refresh(quiet: boolean): Promise<void> {
    try {
      const r = await request({ type: 'manual-capture-get-frames' }, 'manual-capture-frames-response');
      const d = r && r.data;
      if (!d || !d.success) throw new Error((d && d.error) || '读取调用栈失败');
      frames = d.frames as ManualFrameInfo[];
      paused = true;
      renderState();
      await renderFrames();
      if (!quiet) setResult('');
    } catch (e: any) {
      frames = [];
      choices = [];
      void renderFrames();
      if (quiet) {
        setInfo('收到暂停，但没有保存到调用栈：' + errText(e));
      } else {
        setResult('读取调用栈失败：' + errText(e));
      }
    }
  }

  async function showScopes(): Promise<void> {
    const frame = selectedFrame();
    if (!frame) {
      setResult('请先读取暂停调用栈并选择一帧。');
      return;
    }
    try {
      const r = await request({ type: 'manual-capture-get-scopes', frameIndex: frame.index }, 'manual-capture-scopes-response');
      const d = r && r.data;
      if (!d || !d.success) throw new Error((d && d.error) || '读取作用域失败');
      const lines: string[] = ['帧 #' + frame.index + ' ' + d.functionName + ' 的作用域（只读；页面传来的值按文本显示）'];
      for (const s of d.scopes as ManualScopeInfo[]) {
        lines.push('[' + s.type + (s.name ? ' ' + s.name : '') + ']' + (s.skipped ? '  ' + s.skipped : ''));
        for (const [k, v] of Object.entries(s.variables)) lines.push('  ' + k + ' = ' + fmt(v));
        if (s.truncated) lines.push('  …变量过多，已截断');
      }
      scopesEl!.textContent = lines.join(NL);
      scopesEl!.hidden = false;
    } catch (e: any) {
      setResult('读取作用域失败：' + errText(e));
    }
  }

  /** 对一个调用点求值并加入验证；返回一行结果说明（不改 busy 状态） */
  /** identity：解码函数此刻的绑定核对不通过时的原因（同一次暂停里各调用点相同，自动分析合成一行显示） */
  /** planned：已经在 Worker 里规划好的（不下断点解码时）；没有就在这里规划（断点流程：源码已经解析过） */
  async function evalChoice(frame: ManualFrameInfo, script: DiscoveredScript, choice: CallSiteChoice, perPause?: Map<string, any>, planned?: ReturnType<typeof planManualCapture>): Promise<{ ok: boolean; line: string; blocked?: boolean; identity?: string }> {
    const vs: ValidationScript = { scriptId: script.scriptId, source: script.source as string, url: script.url, startLine: script.startLine, startColumn: script.startColumn };
    const plan = planned ?? planManualCapture(vs, choice.entry, choice.cand.name as string, choice.call);
    if (!plan.ok) return { ok: false, line: '❌ ' + choice.callText + '：' + plan.code + '：' + plan.message };
    // 绑定此刻不是这个解码函数时不在页面里调用它
    const identity = await identityOf(frame, script, plan, perPause);
    if (typeof identity === 'string') {
      const why = plan.runtimeIdentity!.reason + '；断点处核对：' + identity;
      return { ok: false, identity: why, line: '❌ ' + plan.callText + '：identity-mismatch：' + why };
    }
    const probe = await probeBinding(frame, script, plan.bindingProbe);
    const evaluated = await evalInFrame(frame, plan.expression);
    const built = buildManualCapture(plan, probe, evaluated, { scriptUrl: script.url, seq: MANUAL_SEQ_BASE + (++seq), timestamp: Date.now() }, identity);
    if (!built.ok) {
      if (built.blocked) {
        // V8 的 throwOnSideEffect 不允许这次求值：记为证据不足，不自动降级重试，不进入替换候选
        table.set(built.blocked.key, built.blocked);
        ctx.log('warn', '手动求值被 V8 拒绝（可能有副作用），已记为证据不足：' + plan.expression);
        return { ok: false, blocked: true, line: '⛔ ' + plan.callText + '：证据不足（V8 拒绝了可能有副作用的求值；jsjiami 第一次解码某个字符串时会写缓存，这种情况读不到）' };
      }
      return { ok: false, line: '❌ ' + plan.callText + '：' + built.code + '：' + built.message };
    }
    table.set(built.capture.key, built.capture);
    ctx.log('info', '手动求值已加入验证：' + plan.callText + ' → ' + fmt(built.capture.returnValue));
    return { ok: true, line: '✅ ' + plan.callText + ' → ' + fmt(built.capture.returnValue) + (plan.via === 'direct' ? '' : '  （按 ' + plan.expression + ' 求值）') };
  }

  function pausedContext(): { frame: ManualFrameInfo; script: DiscoveredScript } | null {
    if (!paused || frames.length === 0) {
      setResult('当前没有处于暂停状态的调用栈。请先在 Sources 里自己设置断点并触发，再点“读取暂停调用栈”。');
      return null;
    }
    const frame = selectedFrame();
    if (!frame) { setResult('请选择调用栈帧。'); return null; }
    const script = ctx.getScript(frame.scriptId);
    if (!script || !script.source) { setResult('帧所在脚本没有源码，不能求值。'); return null; }
    return { frame, script };
  }

  async function evalSelected(): Promise<void> {
    if (busy) return;
    const pc = pausedContext();
    if (!pc) return;
    const choice = choices[Number(callSiteSel!.value)];
    if (!choice) { setResult('请选择调用点。'); return; }
    busy = true;
    updateControls();
    try {
      const r = await evalChoice(pc.frame, pc.script, choice);
      setResult([
        r.line,
        r.ok ? '已加入验证（手动求值，只算 1 次观测）。这是在暂停时重新执行一次调用，不是读取原调用当时的返回值；能否替换由验证和替换前检查决定。' : '未加入验证。',
      ].join(NL));
    } catch (e: any) {
      setResult('❌ 求值出错：' + errText(e));
    } finally {
      busy = false;
      updateControls();
      void drive(); // 求值期间停到了新的断点：现在补上自动分析
    }
  }

  /**
   * M 行：只读地从解码函数的私有缓存取值。有可证明的缓存时才走这条路；读到的值经与手动求值相同的计划、指纹探针和记录组装进入验证。
   * 返回 null 表示这个解码函数没有可证明的缓存（调用方改用求值）。
   */
  async function readFromCache(frame: ManualFrameInfo, script: DiscoveredScript, choice: CallSiteChoice, perPause: Map<string, any>, quiet = false, rootFirst = false): Promise<{ ok: boolean; waiting?: boolean; line: string; identity?: string } | null> {
    const vs: ValidationScript = { scriptId: script.scriptId, source: script.source as string, url: script.url, startLine: script.startLine, startColumn: script.startColumn };
    const ek = script.scriptId + ':' + choice.entry.lineNumber + ':' + choice.entry.columnNumber;
    if (!cachePlans.has(ek)) cachePlans.set(ek, cacheReadPlanFor(vs, choice.entry));
    const cp = cachePlans.get(ek);
    if (!cp) return null;
    const plan = planManualCapture(vs, choice.entry, choice.cand.name as string, choice.call);
    if (!plan.ok) return { ok: false, line: '❌ ' + choice.callText + '：' + plan.code + '：' + plan.message };
    // 读调用点自己的被调用者（别名指向的那个函数实例，缓存属于它）；在这一帧里看不到它时改用根名字
    const callee = plan.callText.slice(0, plan.callText.indexOf('('));
    const r = cp.recipe;
    const read = async (name: string) => {
      const k = name + '|' + r.cacheName;
      if (!perPause.has(k)) {
        const resp = await request({ type: 'manual-capture-read-cache', frameIndex: frame.index, pauseId: frame.pauseId, fnExpression: name, cacheName: r.cacheName, arrayName: r.e && r.e.kind === 'array' ? r.e.arrayName : undefined, arrayIndex: r.e && r.e.kind === 'array' ? r.e.index : undefined }, 'manual-capture-read-cache-response');
        perPause.set(k, (resp && resp.data) || { success: false, error: 'Background 没有返回结果' });
      }
      return { name, res: perPause.get(k) };
    };
    const root = plan.expression.slice(0, plan.expression.indexOf('('));
    let got = await read(rootFirst ? root : callee);
    if (!got.res.success) got = await read(rootFirst ? callee : root);
    if (!got.res.success) return { ok: false, line: '❌ ' + plan.callText + '：读不到解码函数的缓存（' + got.res.error + '）' };
    const key = cacheKeyFor(r, plan.args, got.res.element ?? null);
    if (key === null) return { ok: false, line: '❌ ' + plan.callText + '：算不出缓存键' };
    const value = got.res.entries ? got.res.entries[key] : undefined;
    if (typeof value !== 'string') return { ok: false, waiting: true, line: '⏳ ' + plan.callText + '：缓存里还没有这组实参的值（本页还没解码过它），保留原调用' };
    // 同一次暂停里，同一个名字指向的函数只探一次指纹
    const pk = 'probe|' + got.name;
    if (!perPause.has(pk)) perPause.set(pk, await probeBinding(frame, script, bindingProbeFor(got.name)));
    const probe = perPause.get(pk);
    const identity = await identityOf(frame, script, plan, perPause);
    const built = buildManualCapture(plan, probe, { success: true, result: { type: 'string', value } }, { scriptUrl: script.url, seq: MANUAL_SEQ_BASE + (++seq), timestamp: Date.now() }, identity);
    if (!built.ok) return { ok: false, line: '❌ ' + plan.callText + '：' + built.code + '：' + built.message, ...(built.code === 'identity-mismatch' || built.code === 'identity-unchecked' ? { identity: built.message } : {}) };
    built.capture.manualSource = 'cache-read';
    table.set(built.capture.key, built.capture);
    if (!quiet) ctx.log('info', '断点暂停后从解码函数缓存读到：' + plan.callText + ' → ' + fmt(built.capture.returnValue));
    return { ok: true, line: '✅ ' + plan.callText + ' → ' + fmt(built.capture.returnValue) + '（从 ' + got.name + ' 的缓存读取，未执行页面代码）' };
  }

  /**
   * 第 3 项：eval 字符串里的解码调用（指向顶层解码函数、实参全是字面量）。按与缓存读取相同的规则查页面缓存；
   * 缓存里没有、而这个解码函数的沙箱本次已核对通过的，用沙箱值。只用于 eval 后面的注释（eval 本身不动）
   */
  async function evalEvidence(frame: ManualFrameInfo, script: DiscoveredScript, perPause: Map<string, any>, trusted: Map<string, SandboxProgramOk>): Promise<{ list: EvalArgEvidence[]; line: string | null }> {
    if (!script.source) return { list: [], line: null };
    let calls: ReturnType<typeof listEvalDecoderCalls>;
    try { calls = listEvalDecoderCalls(astOf(script) as any); } catch { return { list: [], line: null }; }
    if (calls.length === 0) return { list: [], line: null };
    const vs: ValidationScript = { scriptId: script.scriptId, source: script.source, url: script.url, startLine: script.startLine, startColumn: script.startColumn };
    const list: EvalArgEvidence[] = [];
    const missing: typeof calls = [];
    // 每个解码函数（顶层名字）找一个调用点，借它的缓存规则
    const recipeOf = new Map<string, CacheReadPlan['recipe'] | null>();
    for (const call of calls) {
      if (!recipeOf.has(call.fn)) {
        let recipe: CacheReadPlan['recipe'] | null = null;
        for (const c of allChoices) {
          const pl = planManualCapture(vs, c.entry, c.cand.name as string, c.call);
          if (!pl.ok || !pl.expression.startsWith(call.fn + '(')) continue;
          const ek = script.scriptId + ':' + c.entry.lineNumber + ':' + c.entry.columnNumber;
          if (!cachePlans.has(ek)) cachePlans.set(ek, cacheReadPlanFor(vs, c.entry));
          recipe = cachePlans.get(ek)?.recipe ?? null;
          break;
        }
        recipeOf.set(call.fn, recipe);
      }
      const r = recipeOf.get(call.fn);
      if (!r) { missing.push(call); continue; }
      const k = call.fn + '|' + r.cacheName;
      if (!perPause.has(k)) {
        const resp = await request({ type: 'manual-capture-read-cache', frameIndex: frame.index, pauseId: frame.pauseId, fnExpression: call.fn, cacheName: r.cacheName, arrayName: r.e && r.e.kind === 'array' ? r.e.arrayName : undefined, arrayIndex: r.e && r.e.kind === 'array' ? r.e.index : undefined }, 'manual-capture-read-cache-response');
        perPause.set(k, (resp && resp.data) || { success: false });
      }
      const res = perPause.get(k);
      const args = call.args.map((a) => ({ type: a === null ? 'null' : typeof a, value: a }) as RuntimeValue);
      const key = res && res.success ? cacheKeyFor(r, args, res.element ?? null) : null;
      const v = key !== null && res.entries ? res.entries[key] : undefined;
      if (typeof v === 'string') list.push({ fn: call.fn, args: call.args, value: v, source: 'cache' });
      else missing.push(call);
    }
    let fromSandbox = 0;
    const byFn = new Map<string, typeof calls>();
    for (const m of missing) { if (!trusted.has(m.fn)) continue; if (!byFn.has(m.fn)) byFn.set(m.fn, []); byFn.get(m.fn)!.push(m); }
    for (const [fn, ms] of byFn) {
      try {
        const res = await ctx.sandboxDecode!(buildSandboxEval(trusted.get(fn)!, ms.map((m) => m.expr)));
        ms.forEach((m, i) => { const v = res.values[i]; if (typeof v === 'string' || typeof v === 'number') { list.push({ fn, args: m.args, value: v, source: 'sandbox' }); fromSandbox++; } });
      } catch { /* 沙箱出错：这些调用在注释里保留原样 */ }
    }
    const fromCache = list.length - fromSandbox;
    return { list, line: 'eval 字符串里的解码调用：' + calls.length + ' 个，' + fromCache + ' 个从页面缓存读出' + (fromSandbox ? '，' + fromSandbox + ' 个来自已核对的沙箱' : '') + (calls.length - list.length ? '，' + (calls.length - list.length) + ' 个没有值' : '') + '（显示在右栏 eval 后面的注释里）' };
  }

  /** 每个脚本、每个解码函数根名字的沙箱程序（null 表示不能在沙箱里运行，附原因） */
  const sandboxPlans = new Map<string, ReturnType<typeof planSandboxProgram>>();
  const pagePlans = new Map<string, SandboxPagePlan | SandboxReject>();
  const evidenceRecipes = new Map<string, CacheKeyRecipe | null>();
  /** 原文里字符串数组旋转之前的逐项哈希（按脚本、数组表达式），判断断点是不是停在旋转数组的过程中 */
  const initialHashes = new Map<string, string[] | null>();

  /**
   * T 行：断点时还没执行到的调用（缓存里没有值），在与页面隔离的沙箱里算出来。
   * 只运行切出的解码代码；同一解码函数的沙箱值必须先与本次读到的运行时值逐一核对（至少 MIN_CROSS_CHECK 个一致、0 个不一致），
   * 通过后补出的记录标为 manualSource: 'sandbox'，与缓存读取的记录走同一套验证、预检和按位置替换，右栏单独标出。
   */
  /**
   * 2026-12-02 政采云湖南站：整套切出被拒时（字符串数组里夹着完整性校验）只切解码函数，字符串数组和外层变量读页面断点此刻的值。
   * 求值结果最多 2000 个字符：数组按 JSON 分段读（每段只读地重新算一次 JSON，暂停期间数组不变），拼好后核对总长与项数
   */
  async function readPageInputs(frame: ManualFrameInfo, pp: SandboxPagePlan, perPause: Map<string, any>): Promise<SandboxProgramOk | string> {
    const key = 'pagein|' + pp.arrayFn + '|' + pp.vars.join(',');
    if (perPause.has(key)) return perPause.get(key);
    const done = (v: SandboxProgramOk | string): SandboxProgramOk | string => { perPause.set(key, v); return v; };
    const expr = pageArrayExpression(pp.arrayFn);
    const num = (r: any): number | null => (r && r.success && r.result && r.result.type === 'number' && typeof r.result.value === 'number' ? r.result.value : null);
    const lenR = await evalInFrame(frame, '(function(s){return s===null?-1:s.length})(' + expr + ')');
    const total = num(lenR);
    if (total === null || total < 0) return done('断点处读不到字符串数组 ' + pp.arrayFn + '()' + (lenR && lenR.error ? '（' + String(lenR.error).slice(0, 80) + '）' : '（不是全由字符串组成的数组）'));
    if (total > 4_000_000) return done('字符串数组太大（' + total + ' 个字符）');
    const CHUNK = 1900;
    let json = '';
    for (let i = 0; i < total; i += CHUNK) {
      const r = await evalInFrame(frame, '(function(s){return s.slice(' + i + ',' + (i + CHUNK) + ')})(' + expr + ')');
      if (!r || !r.success || !r.result || r.result.type !== 'string' || (r.result as any).truncated) return done('分段读取字符串数组失败（第 ' + (i / CHUNK + 1) + ' 段）');
      json += String(r.result.value);
    }
    let arr: unknown;
    try { arr = JSON.parse(json); } catch { return done('读到的字符串数组无法解析'); }
    const countR = await evalInFrame(frame, pp.arrayFn + '().length');
    if (json.length !== total || !Array.isArray(arr) || arr.length !== num(countR) || !arr.every((x) => typeof x === 'string')) return done('读到的字符串数组与页面的长度不一致');
    const values: Record<string, PagePrimitive> = {};
    for (const v of pp.vars) {
      const r = await evalInFrame(frame, pageVarExpression(v));
      const j = r && r.success && r.result && r.result.type === 'string' ? String(r.result.value) : null;
      if (!j) return done('断点处读不到变量 ' + v + '（或它不是有限数字、字符串、布尔值、null）');
      const o = JSON.parse(j);
      values[v] = o.t === 'undefined' ? undefined : o.v;
    }
    return done(bindPageInputs(pp, arr as string[], values));
  }

  /**
   * 2026-12-02 政采云湖南站：解码函数里有写闭包变量的语句（I = arguments），V8 在帧里一律拒绝调用它，页面这次算出的值一个也求不到；
   * 缓存的私有证明也不成立（数组里夹着完整性校验）。按形状推出的键规则读页面缓存里已解码的值，只用来核对沙箱
   */
  async function cacheEvidence(frame: ManualFrameInfo, script: DiscoveredScript, entry: CdpPosition, rootName: string, perPause: Map<string, any>): Promise<{ recipe: CacheKeyRecipe; entries: Record<string, string>; element: RuntimeValue | null } | null> {
    if (typeof (frame as GlobalFrame).contextId === 'number') return null;
    const vs: ValidationScript = { scriptId: script.scriptId, source: script.source as string, url: script.url, startLine: script.startLine, startColumn: script.startColumn };
    const ek = script.scriptId + ':' + entry.lineNumber + ':' + entry.columnNumber;
    if (!evidenceRecipes.has(ek)) evidenceRecipes.set(ek, cacheEvidenceRecipeFor(vs, entry));
    const r = evidenceRecipes.get(ek);
    if (!r) return null;
    const k = 'evidence|' + rootName + '|' + r.cacheName;
    if (!perPause.has(k)) {
      const resp = await request({ type: 'manual-capture-read-cache', frameIndex: frame.index, pauseId: frame.pauseId, fnExpression: rootName, cacheName: r.cacheName, arrayName: r.e && r.e.kind === 'array' ? r.e.arrayName : undefined, arrayIndex: r.e && r.e.kind === 'array' ? r.e.index : undefined }, 'manual-capture-read-cache-response');
      perPause.set(k, (resp && resp.data) || { success: false });
    }
    const res = perPause.get(k);
    if (!res || !res.success || !res.entries) return null;
    return { recipe: r, entries: res.entries, element: res.element ?? null };
  }

  async function sandboxFill(frame: ManualFrameInfo, script: DiscoveredScript, waiting: CallSiteChoice[], perPause: Map<string, any>, trusted: Map<string, SandboxProgramOk>): Promise<{ ok: number; lines: string[] }> {
    if (!ctx.sandboxDecode || waiting.length === 0 || !script.source) return { ok: 0, lines: [] };
    const vs: ValidationScript = { scriptId: script.scriptId, source: script.source, url: script.url, startLine: script.startLine, startColumn: script.startColumn };
    const groups = new Map<string, CallSiteChoice[]>();
    for (const c of waiting) {
      const k = c.entry.lineNumber + ':' + c.entry.columnNumber;
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k)!.push(c);
    }
    const lines: string[] = [];
    let total = 0;
    for (const list of groups.values()) {
      // 6 万个调用逐个做计划约 1 秒：每 YIELD_EVERY 个让出一次主线程。
      // 2026-12-06 nhsa：第一个计划要解析、遍历整个脚本（app.js 一次 2 秒，解析结果还留在面板里）。没有断点（不下断点解码）时在 Worker 里做，
      // 每 PLAN_CHUNK 个一批（一次交回太多，收的时候主线程也要卡一下）；Worker 用不了就照旧在这里做
      const plans: ManualPlan[] = [];
      let offDone = false;
      if (typeof (frame as GlobalFrame).contextId === 'number') {
        const got: ManualPlan[] = [];
        let k = 0;
        for (; k < list.length; k += PLAN_CHUNK) {
          const part = await offThread<ManualPlan[]>({ op: 'manual-plans', script: vs, items: list.slice(k, k + PLAN_CHUNK).map((c) => ({ entry: c.entry, name: c.cand.name, call: c.call })) });
          if (!Array.isArray(part)) break;
          for (const pl of part) got.push(pl);
        }
        if (k >= list.length) { for (const pl of got) plans.push(pl); offDone = true; }
      }
      for (let k = 0; !offDone && k < list.length; k++) {
        const pl = planManualCapture(vs, list[k].entry, list[k].cand.name as string, list[k].call);
        if (pl.ok) plans.push(pl);
        if (k % YIELD_EVERY === YIELD_EVERY - 1) await yieldToUi();
      }
      if (plans.length === 0) continue;
      const rootName = plans[0].expression.slice(0, plans[0].expression.indexOf('('));
      const same = plans.filter((p) => p.expression.startsWith(rootName + '('));
      // 解码函数可能声明在函数体里（不在脚本顶层）：带上它的位置，让切出程序找到所在的函数体
      const fl0 = plans[0].functionLocation;
      const lineStarts = lineStartsOf(script.source);
      const at = (lineStarts[fl0.lineNumber - (script.startLine ?? 0)] ?? 0) + (fl0.lineNumber === (script.startLine ?? 0) ? fl0.columnNumber - (script.startColumn ?? 0) : fl0.columnNumber);
      const pk = script.scriptId + ':' + (script.source.length) + ':' + rootName + ':' + at;
      // 没有断点（不下断点解码）时在 Worker 里算，不卡界面；断点命中时直接算
      if (!sandboxPlans.has(pk)) {
        const planNow = typeof (frame as GlobalFrame).contextId === 'number' ? await planSandboxOffThread(script.source, rootName, at) : planSandboxProgram(script.source, rootName, at);
        if (!sandboxPlans.has(pk)) sandboxPlans.set(pk, planNow);
      }
      const planned = sandboxPlans.get(pk)!;
      let resolved: SandboxProgramOk | SandboxReject = planned;
      // 2026-12-02 政采云湖南站：整套切出因为引用了页面环境被拒时，只切解码函数，字符串数组和外层变量用页面此刻的值（只能靠运行时值核对信任）
      if (!planned.ok && planned.code === 'unsafe-global') {
        const ppk = 'page|' + pk;
        if (!pagePlans.has(ppk)) pagePlans.set(ppk, planSandboxFromPage(script.source, rootName, at));
        const pp = pagePlans.get(ppk)!;
        if (pp.ok) {
          const bound = await readPageInputs(frame, pp, perPause);
          if (typeof bound === 'string') { lines.push('沙箱预解码没有运行（' + rootName + '）：' + planned.message + '；改用页面此刻的字符串数组也不行：' + bound); continue; }
          resolved = bound;
        }
      }
      if (!resolved.ok) { lines.push('沙箱预解码没有运行（' + rootName + '）：' + resolved.message); continue; }
      const prog = resolved;
      // 切进沙箱的解码代码本身（解码函数、字符串数组、旋转数组的立即执行语句）里的调用不补：
      // 旋转过程中同一个调用每一圈返回不同的值，沙箱只给得出旋转结束后的一个值，替换成常量会掩盖这一点
      const inSetup = (c: CallSiteChoice): boolean => prog.statements.some((s) => c.start >= s.start && c.start < s.end);
      const business = new Set(list.filter((c) => !inSetup(c)));
      const skippedSetup = list.length - business.size;
      // 2026-11-30 nhsa 实测：原来每个计划都在整张列表里找一遍（6 万 × 6 万），沙箱这一步用了 115 秒。改为按位置建集合
      const bizAt = new Set<string>();
      for (const c of business) bizAt.add(c.call.lineNumber + ':' + c.call.columnNumber);
      const sameBiz = same.filter((p) => bizAt.has(p.callLocation.lineNumber + ':' + p.callLocation.columnNumber));
      same.length = 0;
      for (const x of sameBiz) same.push(x);
      if (same.length === 0) { if (skippedSetup) lines.push('沙箱预解码（' + rootName + '）：' + skippedSetup + ' 个未执行的调用在解码代码本身里（例如旋转数组），不补'); continue; }
      // 核对用的运行时值：同一个解码函数、本脚本里从页面缓存读到的记录
      const fl = plans[0].functionLocation;
      // 2026-12-06 同花顺 chameleon：解码函数读不到的位置上记的是 undefined（求值计划也写 undefined）
      const lit = (v: RuntimeValue): string | null => (v.type === 'string' ? JSON.stringify(v.value)
        : v.type === 'number' && typeof v.value === 'number' && Number.isFinite(v.value) ? (Object.is(v.value, -0) ? '-0' : String(v.value))
        : v.type === 'undefined' ? 'undefined' : v.type === 'null' ? 'null' : v.type === 'boolean' && typeof v.value === 'boolean' ? String(v.value) : null);
      // 运行时值：从页面缓存读到的，或断点时在帧里求值得到的（两者都是页面这次运行算出的值；沙箱补出的不算）
      const runtime = Array.from(table.values()).filter((c) => c.origin === 'manual' && (c.manualSource === 'cache-read' || c.manualSource === 'scope-read' || c.manualSource === undefined) && c.captureStatus === 'success' && c.scriptId === script.scriptId
        && c.functionLocation.lineNumber === fl.lineNumber && c.functionLocation.columnNumber === fl.columnNumber).slice(0, MAX_SANDBOX_CROSS_CHECK);
      const crossExprs: string[] = [];
      const crossRuntime: RuntimeValue[] = [];
      for (const c of runtime) {
        const parts = c.arguments.map(lit);
        if (parts.some((x) => x === null) || !c.returnValue) continue;
        const expr = rootName + '(' + parts.join(', ') + ')';
        // 同样的实参只核对一次（同一组实参出现在多个位置时，缓存里各有一条记录）
        if (crossExprs.includes(expr)) continue;
        crossExprs.push(expr);
        crossRuntime.push(c.returnValue);
      }
      let res: { values: unknown[]; ms: number; state?: string | null; hashes?: string | null; orderDependent?: number };
      try {
        // 2026-12-01：两个全新实例正序、倒序各算一遍（值不同说明解码函数有内部状态），并带回旋转后字符串数组的摘要
        res = await ctx.sandboxDecode(buildSandboxCheck(prog, [...crossExprs, ...same.map((p) => p.expression)]));
      } catch (e: any) {
        lines.push('沙箱预解码出错（' + rootName + '）：' + errText(e) + '。这些调用保留原样');
        continue;
      }
      const cc = crossCheckSandbox(crossExprs.map((expression, i) => ({ expression, sandbox: res.values[i], runtime: crossRuntime[i] })));
      const orderDep = res.orderDependent ?? 0;
      // 信任来源：① 与页面这次算出的值核对（至少 MIN_CROSS_CHECK 个一致、0 个不一致）；
      // ② 2026-12-01 jianyu360：页面里一个解码值也读不到（调用解码函数会重新赋值它自己，V8 一律按副作用拒绝）时，
      //    断点处只读地取页面字符串数组的摘要，与沙箱旋转后的数组相同、且正序倒序算出的值相同，才信任
      let trustBy: 'runtime' | 'state' | 'cache' | 'rotating' | null = null;
      let rotating: { done: number; total: number } | null = null;
      let cacheMatched = 0;
      let stateNote = '';
      if (cc.mismatched === 0 && orderDep === 0) {
        if (cc.trusted) trustBy = 'runtime';
        else if (prog.stateExpr && typeof res.state === 'string') {
          const sk = 'state|' + rootName + '|' + prog.stateExpr;
          if (!perPause.has(sk)) perPause.set(sk, await evalInFrame(frame, stateDigestExpression(prog.stateExpr)));
          const ps = perPause.get(sk);
          const pageState = ps && ps.success && ps.result && ps.result.type === 'string' ? String(ps.result.value) : null;
          if (pageState !== null && pageState === res.state) trustBy = 'state';
          else if (pageState !== null && typeof res.hashes === 'string') {
            // 2026-12-02 3conline plugin-locate（用户在解码函数里下断点）：第一次停下时页面还在旋转数组。页面此刻的数组是沙箱结果的循环移位
            // （同一组字符串）、并且还没转过沙箱停下的位置时，页面接着转会停在同一处（结束条件只看数组内容），沙箱的值就是旋转结束后页面会算出的值
            const hk = 'hashes|' + rootName + '|' + prog.stateExpr;
            if (!perPause.has(hk)) perPause.set(hk, await evalInFrame(frame, stateHashesExpression(prog.stateExpr), true));
            const ph = perPause.get(hk);
            const text = ph && ph.success && ph.result && ph.result.type === 'string' ? (ph.result.full ? JSON.parse(ph.result.full) : ph.result.truncated ? null : String(ph.result.value)) : null;
            const ik = 'initial|' + script.scriptId + '|' + prog.stateExpr;
            if (!initialHashes.has(ik)) initialHashes.set(ik, typeof script.source === 'string' ? initialArrayHashes(script.source, prog.stateExpr) : null);
            const initial = initialHashes.get(ik) ?? null;
            rotating = typeof text === 'string' && initial ? rotationProgress(initial, res.hashes.split(','), text.split(',')) : null;
            if (rotating) trustBy = 'rotating';
          }
          if (!trustBy) stateNote = pageState === null
            ? '；断点处读不到页面的字符串数组 ' + prog.stateExpr + '（' + (ps && ps.error ? String(ps.error).slice(0, 80) : '不是全由字符串组成的数组') + '）'
            : '；页面的字符串数组 ' + prog.stateExpr + ' 与沙箱旋转后的不同（页面 ' + pageState + '，沙箱 ' + res.state + '）';
        } else if (prog.pageInputs) stateNote = '；用的是页面此刻的字符串数组' + (prog.pageInputs.vars.length ? '和变量 ' + prog.pageInputs.vars.join('、') : '') + '，只能靠运行时值核对';
      }
      // 2026-12-02 政采云湖南站：页面这次算出的值一个也求不到、数组摘要又用不了（数组读自页面）时，与页面缓存里已解码的值核对
      if (!trustBy && cc.mismatched === 0 && orderDep === 0) {
        const ev = await cacheEvidence(frame, script, list[0].entry, rootName, perPause);
        if (ev) {
          const pairs: Array<{ expression: string; sandbox: unknown; runtime: RuntimeValue }> = [];
          same.forEach((p, i) => {
            const key = cacheKeyFor(ev.recipe, p.args, ev.element);
            const v = key === null ? undefined : ev.entries[key];
            if (typeof v === 'string') pairs.push({ expression: p.expression, sandbox: res.values[crossExprs.length + i], runtime: { type: 'string', value: v } });
          });
          const cc2 = crossCheckSandbox(pairs);
          if (cc2.mismatched > 0) {
            lines.push('沙箱预解码不可信（' + rootName + '）：与页面缓存里已解码的值核对，' + cc2.mismatched + ' 个不一致（例如 ' + cc2.samples.map((s) => s.expression + ' 沙箱 ' + JSON.stringify(s.sandbox) + '、页面缓存 ' + JSON.stringify(s.runtime)).join('；') + '），沙箱值全部作废');
            continue;
          }
          if (cc2.trusted) { trustBy = 'cache'; cacheMatched = cc2.matched; }
          else stateNote += '；页面缓存里能对上的已解码值只有 ' + cc2.matched + ' 个';
        }
      }
      if (!trustBy) {
        lines.push(cc.mismatched > 0
          ? '沙箱预解码不可信（' + rootName + '）：与运行时值核对，' + cc.mismatched + ' 个不一致（例如 ' + cc.samples.map((s) => s.expression + ' 沙箱 ' + JSON.stringify(s.sandbox) + '、页面 ' + JSON.stringify(s.runtime)).join('；') + '），沙箱值全部作废'
          : orderDep > 0
            ? '沙箱预解码不可信（' + rootName + '）：同样的调用按不同顺序算出的值不同（' + orderDep + ' 个），解码函数有内部状态，沙箱值全部作废'
            : '沙箱预解码没有采用（' + rootName + '）：可用于核对的运行时值只有 ' + cc.matched + ' 个（至少要 ' + MIN_CROSS_CHECK + ' 个）' + stateNote);
        continue;
      }
      // 2026-12-04 易盾：解码函数的绑定要在断点处核对时（同一解码函数的计划核对的是同一个名字、同一个函数，取一次），
      // 对不上就整个不信任这份沙箱：不补调用，也不给 eval 字符串里的调用用
      const needId = same.find((p) => p.runtimeIdentity?.names.includes(rootName));
      const identity = needId ? await identityOf(frame, script, needId, perPause) : undefined;
      if (typeof identity === 'string') {
        lines.push('沙箱预解码没有采用（' + rootName + '）：' + needId!.runtimeIdentity!.reason + '；断点处核对：' + identity);
        continue;
      }
      trusted.set(rootName, prog);
      // 解码函数的绑定指纹：在这一帧里探一次（只读，不调用它），与缓存读取共用
      const probeKey = 'probe|' + rootName;
      if (!perPause.has(probeKey)) perPause.set(probeKey, await probeBinding(frame, script, bindingProbeFor(rootName)));
      const probe = perPause.get(probeKey);
      // 2026-12-25 mashangpa 第 10 题：经脚本顶层别名的调用，按别名核对（同样的几个别名核对一次）。对不上的只是这几个别名，别的调用照补
      const aliasIds = new Map<string, string | null | undefined>();
      const aliasKey = (plan: ManualPlan): string => plan.runtimeIdentity?.names.join('|') ?? '';
      for (const plan of same) if (plan.runtimeIdentity && !aliasIds.has(aliasKey(plan))) aliasIds.set(aliasKey(plan), await identityOf(frame, script, plan, perPause));
      for (const [k, why] of aliasIds) if (typeof why === 'string') lines.push('经别名 ' + k.split('|').join('、') + ' 的 ' + same.filter((p) => aliasKey(p) === k).length + ' 个调用保留原样：' + why);
      let filled = 0;
      same.forEach((plan, i) => {
        const v = res.values[crossExprs.length + i];
        if (typeof v !== 'string' && typeof v !== 'number') return;
        const built = buildManualCapture(plan, probe, { success: true, result: { type: typeof v, value: v } as RuntimeValue }, { scriptUrl: script.url, seq: MANUAL_SEQ_BASE + (++seq), timestamp: Date.now() }, plan.runtimeIdentity ? aliasIds.get(aliasKey(plan)) : undefined);
        if (!built.ok) return;
        built.capture.manualSource = 'sandbox';
        built.capture.sandboxCrossChecked = cc.matched;
        built.capture.sandboxTrust = trustBy!;
        table.set(built.capture.key, built.capture);
        filled++;
      });
      total += filled;
      const how = trustBy === 'cache'
        ? '与页面缓存里 ' + cacheMatched + ' 个已解码的值核对一致（缓存键按解码函数的形状推出，缓存值只用来核对）' + (prog.pageInputs ? '（解码函数用页面此刻的字符串数组 ' + prog.pageInputs.arrayLength + ' 项' + (prog.pageInputs.vars.length ? '、变量 ' + prog.pageInputs.vars.join('、') : '') + '）' : '')
        : trustBy === 'state'
        ? '页面此刻的字符串数组与沙箱旋转后的完全相同（' + String(res.state).split(':')[0] + ' 项），正序倒序算出的值相同'
        : trustBy === 'rotating' && rotating
        ? '断点停在旋转字符串数组的过程中（页面已转 ' + rotating.done + ' 格，原文数组共要转 ' + rotating.total + ' 格）：页面此刻的数组与沙箱旋转后的是同一组字符串、只差还没转完的 ' + (rotating.total - rotating.done) + ' 格，正序倒序算出的值相同；值是旋转结束后页面会算出的'
        : '与 ' + cc.matched + ' 个运行时值核对一致' + (prog.pageInputs ? '（解码函数用页面此刻的字符串数组 ' + prog.pageInputs.arrayLength + ' 项' + (prog.pageInputs.vars.length ? '、变量 ' + prog.pageInputs.vars.join('、') : '') + '）' : '');
      lines.push('沙箱预解码（' + rootName + '）：' + how + '，补出 ' + filled + ' 个调用（' + res.ms + 'ms，右栏用虚线标出）' + (skippedSetup ? '；解码代码本身里的 ' + skippedSetup + ' 个不补（例如旋转数组时每一圈返回不同的值）' : ''));
      if (filled > 0) ctx.log('info', '沙箱预解码：' + how + '，补出 ' + filled + ' 个调用');
    }
    return { ok: total, lines };
  }

  /**
   * M 行：用户断点命中后自动执行，不需要悬停或点按钮。对暂停所在函数里的调用点（★）：
   * 有可证明私有缓存的解码函数只读地取缓存值，其余用禁止副作用的方式求值；结果作为手动观测进入验证，
   * 随后对选中的脚本自动做一次验证、预检和应用，右栏随之刷新。何时继续执行仍由用户决定。
   *
   * gen 是这一轮分析的那次暂停。用户在分析途中按了继续（或已经停在下一处断点）时，这一轮在发下一个请求前停下：
   * 已经取得的值保留（后台按暂停编号核对过，确实来自那次暂停）；停在了下一处断点就不在这里应用，接着分析新断点时一起应用；
   * 只是继续执行、没有新的暂停，就把已取得的值应用到右栏。
   */
  /**
   * 2026-12-06 同花顺 chameleon：解码结果已经存在断点处看得到的变量里（暂停所在函数的 var o = Hn(…)、外层的 Pn = Kn(…)）。
   * 变量唯一的一次赋值就是这个调用时，读到的值就是页面在这个调用点算出的值（held-results.ts）。作用域里的变量断点时已经只读地读出，
   * 不执行页面代码；解码函数在暂停帧里调用会被 V8 拒绝（宽松模式的 arguments）时也读得到
   */
  async function readHeldResults(frame: ManualFrameInfo, script: DiscoveredScript, list: CallSiteChoice[], perPause: Map<string, any>): Promise<{ done: Set<CallSiteChoice>; lines: string[]; others: string[] }> {
    const done = new Set<CallSiteChoice>();
    const lines: string[] = [];
    const others: string[] = [];
    if (!script.source || list.length === 0) return { done, lines, others };
    const pr = await readPauseValues(frame, script);
    if (!pr) return { done, lines, others };
    const byStart = new Map<number, CallSiteChoice>();
    for (const c of list) if (!byStart.has(c.start)) byStart.set(c.start, c);
    let held: HeldResult[];
    try { held = heldDecoderResults(pr.ast as any, pr.pos, pr.values, new Map([...byStart.values()].map((c) => [c.start, c.start + c.callText.length]))); } catch { return { done, lines, others }; }
    const vs: ValidationScript = { scriptId: script.scriptId, source: script.source, url: script.url, startLine: script.startLine, startColumn: script.startColumn };
    for (const h of held) {
      const c = byStart.get(h.callStart);
      if (!c) continue;
      const plan = planManualCapture(vs, c.entry, c.cand.name as string, c.call);
      if (!plan.ok) continue;
      const identity = await identityOf(frame, script, plan, perPause);
      if (typeof identity === 'string') continue;
      const pk = 'probe|' + plan.bindingProbe;
      if (!perPause.has(pk)) perPause.set(pk, await probeBinding(frame, script, plan.bindingProbe));
      const value: RuntimeValue = typeof h.value === 'number' ? { type: 'number', value: h.value } : { type: 'string', value: h.value };
      const built = buildManualCapture(plan, perPause.get(pk), { success: true, result: value }, { scriptUrl: script.url, seq: MANUAL_SEQ_BASE + (++seq), timestamp: Date.now() }, identity);
      if (!built.ok) continue;
      built.capture.manualSource = 'scope-read';
      table.set(built.capture.key, built.capture);
      done.add(c);
      if (c.rank === 0) lines.push('✅ ' + plan.callText + ' → ' + fmt(built.capture.returnValue) + '（变量 ' + h.name + ' 里页面已经算好的值，没有执行页面代码）');
      else others.push(h.name);
    }
    if (done.size > 0) ctx.log('info', '断点处从变量里读到 ' + done.size + ' 个解码调用的结果（页面已经算好的值）');
    return { done, lines, others };
  }

  async function autoAnalyze(gen: number): Promise<void> {
    if (autoRunning || busy || (autoBox && !autoBox.checked)) return;
    if (globalTask) { try { await globalTask; } catch { /* 那一轮自己记日志 */ } }
    const pc = pausedContextQuiet();
    if (!pc) return;
    const live = (): boolean => gen === pauseGen && paused;
    let cut = false;
    const targets = choices.filter((c) => c.rank === 0).slice(0, MAX_BATCH_EVAL);
    // O 行：断点所在函数引用的对象映射（声明在外层，例如 OB 外层 IIFE 开头的 _0x27a7e9 = { … }）。
    // 其字面量里的解码调用在建立对象时已执行，只读地从缓存取值作为证据（不求值，不执行页面代码）
    const vsAll: ValidationScript = { scriptId: pc.script.scriptId, source: pc.script.source as string, url: pc.script.url, startLine: pc.script.startLine, startColumn: pc.script.startColumn };
    const objRanges = objectLiteralRangesForPause(vsAll, pc.frame.location);
    const deps = objRanges.length === 0 ? [] : allChoices.filter((c) => c.rank !== 0 && objRanges.some((o) => c.start >= o.start && c.start < o.end)).slice(0, MAX_DEP_READS);
    // 脚本其他位置的调用点：页面运行到断点时已经执行过的解码调用，值都在缓存里。只读缓存（不求值），汇总显示
    const depSet = new Set(deps);
    // 2026-11-29 用户实测 qccqcc：暂停所在函数有 80 个解码调用，求值上限 60，多出的 20 个原来既不读缓存也不进沙箱；现在和脚本其他位置一样只读缓存、没执行过的交给沙箱
    const targetSet = new Set(targets);
    const rest = allChoices.filter((c) => !targetSet.has(c) && !depSet.has(c)).slice(0, MAX_REST_READS);
    if (targets.length === 0 && deps.length === 0 && rest.length === 0) {
      // 脚本里没有解码调用：仍把断点处的变量值留作对照（Phase 5）
      // 分支走向同样显示（Phase 6）
      void (async () => {
        const line = ctx.setPauseValues ? await recordPauseValues(pc.frame, pc.script).catch(() => null) : null;
        if (line) ctx.log('info', line);
        // 2026-12-04 DeepSeek 复核问题 4b：停在 eval 生成的短脚本里（解码函数在别的脚本里，这段里没有解码调用），原来直接返回，
        // 没有选中它、右栏为空。动态执行的脚本（没有地址）照有值时的规则切过去并生成右栏；有地址的（例如库）不打扰当前选中的文件
        if (live() && !pc.script.url && ctx.showPausedScript) await ctx.showPausedScript(pc.script.scriptId).catch(() => undefined);
        const br = live() && ctx.showBranches ? await recordBranches(pc.frame, pc.script).catch(() => [] as string[]) : [];
        if (br.length && live()) setResult(br.join(NL));
      })();
      return;
    }
    autoRunning = true;
    busy = true;
    ctx.analysing?.(true);
    updateControls();
    const lines: string[] = [];
    let ok = 0;
    const t0 = performance.now();
    const perPause = new Map<string, any>();
    // 缓存里还没有值的调用点（页面还没执行到）：最后交给沙箱预解码（T 行）
    const waiting: CallSiteChoice[] = [];
    // Phase 5：先读断点处的变量值（两栏行尾马上显示此刻的值；与页面发出的请求对照、按代码结构推测名字）
    let pvLine: string | null = null;
    let brLines: string[] = [];
    try {
      if (live() && ctx.setPauseValues) {
        try { pvLine = await recordPauseValues(pc.frame, pc.script); } catch { pvLine = null; }
      }
      // 2026-12-06 同花顺 chameleon：结果已经存在断点处看得到的变量里的调用，直接用读到的值（页面在这个调用点算出的），
      // 不再求值、读缓存或交给沙箱；这些值也是沙箱核对用的运行时值
      const held = live() ? await readHeldResults(pc.frame, pc.script, [...targets, ...deps, ...rest], perPause).catch(() => null) : null;
      const heldDone = held ? held.done : new Set<CallSiteChoice>();
      ok += targets.filter((c) => heldDone.has(c)).length;
      if (held) lines.push(...held.lines);
      const heldOther = held ? held.others.length : 0;
      if (held && heldOther > 0) lines.push('脚本其他位置 ' + heldOther + ' 个解码调用的结果存在断点处看得到的变量里（' + held.others.slice(0, 8).join('、') + (heldOther > 8 ? ' …' : '') + '），直接读出，没有执行页面代码');
      // 2026-11-30 nhsa 实测：没有可读缓存的解码函数（obfuscator.io），当前函数里 60 个调用逐个在页面里求值用了 43 秒。
      // 每个这样的解码函数只求值 EVAL_SAMPLE 个，作为沙箱的核对样本；其余交给沙箱。沙箱没补出来的（例如核对不通过），最后再逐个求值
      const sampled = new Map<string, number>();
      const deferred: CallSiteChoice[] = [];
      let blockedToSandbox = 0;
      // 2026-12-04 易盾：解码函数此刻的绑定核对不通过（同一次暂停里各调用点原因相同）：计数，合成一行
      const idFail = { n: 0, why: '' };
      const noteIdentity = (r: { ok: boolean; identity?: string }): boolean => {
        if (r.ok || !r.identity) return false;
        idFail.n++;
        idFail.why = r.identity;
        return true;
      };
      for (const c of targets) {
        if (!live()) { cut = true; break; }
        if (heldDone.has(c)) continue;
        const viaCache = await readFromCache(pc.frame, pc.script, c, perPause);
        if (viaCache && viaCache.waiting) waiting.push(c);
        if (!viaCache) {
          const ek = c.entry.lineNumber + ':' + c.entry.columnNumber;
          const n = sampled.get(ek) ?? 0;
          if (n >= EVAL_SAMPLE) { deferred.push(c); waiting.push(c); continue; }
          sampled.set(ek, n + 1);
        }
        const r = viaCache ?? await evalChoice(pc.frame, pc.script, c, perPause);
        if (r.ok) ok++;
        // 2026-12-01 jianyu360：调用解码函数会改写页面状态（重新赋值解码函数本身、写缓存），V8 按副作用拒绝——交给沙箱，不当失败
        if (!viaCache && !r.ok && (r as { blocked?: boolean }).blocked) { waiting.push(c); blockedToSandbox++; }
        else if (!noteIdentity(r)) lines.push(r.line);
        setResult('断点命中，正在自动分析当前函数：' + (lines.length + blockedToSandbox + idFail.n) + ' / ' + targets.length + ' …');
      }
      if (blockedToSandbox > 0) lines.push('⛔ 当前函数里 ' + blockedToSandbox + ' 个调用在页面里求值被 V8 拒绝（调用解码函数会改写页面状态，例如重新赋值解码函数、写缓存），交给沙箱');
      // 2026-11-30：暂停的函数里不同的解码调用太少（webpack 的 __webpack_require__ 只有 2 个），沙箱核对至少要 MIN_CROSS_CHECK 个不同的值，
      // 否则整个沙箱不采用、别处一个也补不出来。没有可读缓存的解码函数在当前函数里取样不足 EVAL_SAMPLE 个时，从脚本其他位置再取几个
      // 同一解码函数的调用，在暂停帧里按根名字求值（与当前函数里的求值相同：禁止副作用，结果只作运行时值进入验证）
      if (!cut && live()) {
        for (const [ek, n] of sampled) {
          if (n >= EVAL_SAMPLE) continue;
          const seenExpr = new Set<string>();
          let got = n;
          let tried = 0;
          for (const c of rest) {
            if (got >= EVAL_SAMPLE || !live() || tried >= EVAL_SAMPLE * 5) break;
            if (c.entry.lineNumber + ':' + c.entry.columnNumber !== ek || heldDone.has(c)) continue;
            // 同样的实参只取一次（核对按不同的调用表达式计数）
            const key = c.callText.slice(c.callText.indexOf('('));
            if (seenExpr.has(key)) continue;
            seenExpr.add(key);
            tried++;
            const r = await evalChoice(pc.frame, pc.script, c, perPause);
            if (r.ok) { ok++; got++; }
          }
          if (got > n) lines.push('（当前函数里不同的解码调用只有 ' + n + ' 个，另从脚本其他位置取 ' + (got - n) + ' 个在暂停帧里求值，作为沙箱的核对样本）');
        }
      }
      const tTargets = performance.now();
      let depOk = 0;
      let depWait = 0;
      const depFail: string[] = [];
      for (let i = 0; i < deps.length && !cut; i++) {
        if (!live()) { cut = true; break; }
        if (heldDone.has(deps[i])) continue;
        const r = await readFromCache(pc.frame, pc.script, deps[i], perPause, true);
        if (i % YIELD_EVERY === YIELD_EVERY - 1) await yieldToUi();
        // 解码函数没有可证明的缓存（obfuscator.io 的字符串数组解码，2026-11-30 nhsa）：不在页面里求值，交给沙箱（先与断点处求值得到的运行时值核对）
        if (r === null) { depWait++; waiting.push(deps[i]); continue; }
        if (r.ok) depOk++;
        else if (r.waiting) { depWait++; waiting.push(deps[i]); }
        else depFail.push(r.line);
        if (i % 20 === 0) setResult('断点命中，正在读取对象映射里的解码值：' + (i + 1) + ' / ' + deps.length + ' …');
      }
      const depLines = deps.length === 0 ? [] : [
        '',
        '断点所在函数用到的对象映射（' + objRanges.map((o) => o.name).join('、') + '）：' + deps.length + ' 个解码调用，' + depOk + ' 个从缓存读出' + (depWait ? '，' + depWait + ' 个还没解码过' : '') + (depFail.length ? '，' + depFail.length + ' 个失败' : '') + '。',
        ...depFail.slice(0, 3),
      ];
      if (depOk > 0) ctx.log('info', '断点暂停后从解码函数缓存读出对象映射里的 ' + depOk + ' 个值');
      const tDeps = performance.now();
      let restOk = 0;
      let restWait = 0;
      let restNoCache = 0;
      const restFail: string[] = [];
      for (let i = 0; i < rest.length && !cut; i++) {
        if (!live()) { cut = true; break; }
        if (heldDone.has(rest[i])) continue;
        const r = await readFromCache(pc.frame, pc.script, rest[i], perPause, true, true);
        if (i % YIELD_EVERY === YIELD_EVERY - 1) await yieldToUi();
        // 没有可证明缓存的解码函数：同上，交给沙箱
        if (r === null) { restNoCache++; waiting.push(rest[i]); continue; }
        if (r.ok) restOk++;
        else if (r.waiting) { restWait++; waiting.push(rest[i]); }
        else restFail.push(r.line);
        if (i % 50 === 0) setResult('断点命中，正在读取脚本其他位置已解码过的值：' + (i + 1) + ' / ' + rest.length + ' …');
      }
      const restLines = rest.length === 0 ? [] : [
        '',
        '脚本其他位置：' + rest.length + ' 个解码调用，' + restOk + ' 个页面已解码过（从缓存读出）' + (restWait ? '，' + restWait + ' 个还没执行过' : '') + (restNoCache ? '，' + restNoCache + ' 个的解码函数没有可读的缓存（交给沙箱）' : '') + (restFail.length ? '，' + restFail.length + ' 个失败' : '') + '。',
        ...restFail.slice(0, 3),
      ];
      if (restOk > 0) ctx.log('info', '断点暂停后从解码函数缓存读出脚本其他位置的 ' + restOk + ' 个值');
      const tRest = performance.now();
      // T 行：还没执行到的调用，在隔离沙箱里算（先用上面读到的运行时值核对）
      const trustedSandbox = new Map<string, SandboxProgramOk>();
      let sbOk = 0;
      let sbLines: string[] = [];
      if (!cut && live() && waiting.length > 0) {
        setResult('断点命中，正在沙箱里预解码还没执行过的 ' + waiting.length + ' 个调用 …');
        const sb = await sandboxFill(pc.frame, pc.script, waiting, perPause, trustedSandbox);
        sbOk = sb.ok;
        sbLines = sb.lines.length ? ['', ...sb.lines] : [];
      }
      if (deferred.length > 0 && !cut && live()) {
        const filled = new Set<string>();
        for (const cap of table.values()) if (cap.origin === 'manual' && cap.captureStatus === 'success') filled.add(cap.callLocation.lineNumber + ':' + cap.callLocation.columnNumber);
        const left = deferred.filter((c) => !filled.has(c.call.lineNumber + ':' + c.call.columnNumber));
        let blockedLeft = 0;
        for (const c of left) {
          if (!live()) { cut = true; break; }
          const r = await evalChoice(pc.frame, pc.script, c, perPause);
          if (r.ok) ok++;
          // 被 V8 按副作用拒绝的只计数（2026-12-01：几十个同样的 ⛔ 行没有信息量）
          if (r.blocked) blockedLeft++;
          else if (!noteIdentity(r)) lines.push(r.line);
          setResult('沙箱没补出的调用，逐个求值：' + (lines.length + blockedLeft + idFail.n) + ' …');
        }
        if (blockedLeft > 0) lines.push('⛔ 另有 ' + blockedLeft + ' 个调用在页面里求值被 V8 拒绝（可能有副作用），沙箱也没补出，保留原样');
        if (deferred.length > left.length) lines.push('（当前函数另有 ' + (deferred.length - left.length) + ' 个调用由已核对的沙箱补出，没有在页面里逐个求值）');
      }
      if (idFail.n > 0) lines.push('❌ 当前函数里 ' + idFail.n + ' 个调用没有取值，保留原调用：' + idFail.why);
      // 第 3 项：eval 字符串里的解码调用，查页面缓存；缓存里没有、而沙箱已核对通过的用沙箱值。结果交给还原视图写进 eval 后面的注释
      let evLines: string[] = [];
      if (!cut && live() && ctx.setEvalEvidence) {
        const ev = await evalEvidence(pc.frame, pc.script, perPause, trustedSandbox);
        ctx.setEvalEvidence(pc.script.url, ev.list);
        evLines = ev.line ? ['', ev.line] : [];
      }
      if (pvLine) evLines = [...evLines, '', pvLine];
      const tSandbox = performance.now();
      const got = ok + depOk + restOk + sbOk + heldOther;
      // 被打断时 paused 仍为 true，说明已经停在了下一处断点：那一轮分析会把这里取得的值一起应用
      const superseded = cut && paused;
      let applied = '';
      // 有地址的脚本：这次取得了值（要应用到它的右栏）才切过去；没取得值（停在普通库里）不打扰当前选中的文件
      if (!superseded && (got > 0 || !pc.script.url)) ctx.selectPausedScript?.(pc.script.scriptId);
      if (got > 0 && ctx.autoApply && !superseded) applied = await ctx.autoApply(pc.script.scriptId);
      // Phase 6：在应用了这次断点的解码值之后再看分支（条件用右栏的还原写法：解码调用已换成值、代理函数已内联）
      if (!cut && live() && ctx.showBranches) {
        try { brLines = await recordBranches(pc.frame, pc.script); } catch { brLines = []; }
      }
      const tApplied = performance.now();
      ctx.log('info', '自动分析耗时' + (cut ? '（被打断）' : '') + '：当前函数 ' + Math.round(tTargets - t0) + 'ms，对象映射 ' + Math.round(tDeps - tTargets) + 'ms，其他位置 ' + Math.round(tRest - tDeps) + 'ms，沙箱 ' + Math.round(tSandbox - tRest) + 'ms，验证与应用 ' + Math.round(tApplied - tSandbox) + 'ms');
      if (superseded) {
        ctx.log('info', '页面停在了下一处断点，上一处断点的分析提前结束（已取得 ' + got + ' 个值，随新断点的分析一起应用）');
        setResult('上一处断点的分析提前结束：页面已经停在下一处断点，已取得的 ' + got + ' 个值会随新断点的分析一起应用。正在分析新的断点…');
      } else if (cut) {
        setResult(['执行已恢复，断点处的分析提前结束：已取得 ' + got + ' 个值。', ...lines, ...depLines, ...restLines, ...sbLines, ...evLines, ...(applied ? ['', '自动应用到右栏：', applied] : [])].join(NL));
      } else {
        setResult(['断点命中后自动分析当前函数：' + targets.length + ' 个调用点，' + ok + ' 个取得已确认的值。', ...lines, ...depLines, ...restLines, ...sbLines, ...evLines, ...(applied ? ['', '自动应用到右栏：', applied] : []), ...(brLines.length ? ['', ...brLines] : [])].join(NL));
      }
    } catch (e: any) {
      setResult(['❌ 自动分析出错：' + errText(e), ...lines].join(NL));
    } finally {
      busy = false;
      autoRunning = false;
      ctx.analysing?.(false);
      updateControls();
    }
  }

  /**
   * Phase 5：读暂停帧的作用域（只读，对象再读一层自有字段），按 CDP 作用域链顺序对到原文的声明上。
   * 交给面板三样东西：与请求对照的值（字符串、数字、对象字段）、断点所在函数里按代码结构推测的名字、两栏行尾显示的「此刻的值」。
   */
  /**
   * 2026-12-04 用户（mashangpa 第 8 题）：「_0x416a83[Gas]['m'] = …，Gas 的值是 "headers"，为什么没有解出来？」
   * 页面运行时用算出来的名字挂到 window 上的常量，脚本里只有读取、没有声明（page-globals.ts）。断点时只读地读出这些名字的值交给面板，
   * 还原视图按来自页面的定值规则换成值。别的脚本顶层的 let / const（script 作用域）断点时已经读到，名字解析时它们先于 window 上的属性；
   * 其余只读 window 自己的数据属性（不调用 getter，throwOnSideEffect）
   */
  const globalNamesCache = new Map<string, string[]>();
  /**
   * ast：断点流程里已经解析过的（直接用）；null：不下断点解码时，名字在 Worker 里算（2026-12-06 nhsa：点字段时自动解码调用栈上 3.4 MB 的脚本，
   * 原来为了这些名字在主线程上解析整个脚本、解析结果一直留着）。Worker 用不了才在这里解析
   */
  async function readPageGlobals(frame: ManualFrameInfo | GlobalFrame, script: DiscoveredScript, ast: ReturnType<typeof astOf> | null, scopeValues: PauseValue[]): Promise<void> {
    if (!ctx.setGlobalValues || typeof script.source !== 'string') return;
    const key = script.scriptId + ':' + script.source.length;
    let names = globalNamesCache.get(key);
    if (!names) {
      if (!ast) {
        const r = await offThread<{ names: string[] }>({ op: 'global-names', source: script.source });
        if (r && Array.isArray(r.names)) names = r.names;
      }
      if (!names) {
        try { names = freeGlobalReads((ast ?? astOf(script)) as any); } catch { names = []; }
      }
      globalNamesCache.set(key, names);
    }
    if (!names.length) return;
    const out: GlobalValue[] = [];
    // 2026-12-04 DeepSeek 复核问题 2：这次确实读到了、但不再是字符串 / 数字 / 布尔的名字（之前读到的值要撤回）
    const gone: string[] = [];
    const want = new Set(names);
    for (const v of scopeValues) {
      if (v.scope !== 'script' || !want.has(v.name)) continue;
      want.delete(v.name);
      // 别的脚本顶层的 let / const：全局词法绑定，不在 window 上（DeepSeek 复核问题 1：写明来源）
      if (v.kind && !v.fields) out.push({ name: v.name, value: v.value, kind: v.kind, truncated: !!v.truncated, from: 'script' });
      else gone.push(v.name);
    }
    if (want.size) {
      const r = await evalInFrame(frame, globalValuesExpression([...want]), true);
      const res = r.success ? r.result : undefined;
      if (res && res.type === 'string' && !(res.truncated && !res.full)) {
        try {
          const got = parseGlobalValues(res.full ? (JSON.parse(res.full) as string) : String(res.value));
          out.push(...got);
          const have = new Set(got.map((g) => g.name));
          for (const n of want) if (!have.has(n)) gone.push(n);
        } catch { /* 读不全就不用 */ }
      }
    }
    if (out.length || gone.length) ctx.setGlobalValues(script.url, out, gone);
  }

  /**
   * 读暂停帧的作用域，把断点所在函数里变量此刻的值显示到两栏行尾。
   * 2026-12-05 用户：「第二个断点过了好一会才有紫色高亮和代码末尾的黄色值」——原来这一步排在自动分析里面（要先等不下断点的解码、
   * 上一处断点的收尾），紫色行更是等整轮分析和右栏重算完才标。现在读到调用栈就先标行、先显示值，分析随后做；这里读到的留给分析接着用
   */
  type PauseRead = { values: PauseValue[]; ast: ReturnType<typeof astOf>; pos: { lineNumber: number; columnNumber: number } };
  let pauseRead: { key: string; task: Promise<PauseRead | null> } | null = null;
  function readPauseValues(frame: ManualFrameInfo, script: DiscoveredScript): Promise<PauseRead | null> {
    const key = frame.pauseId + ':' + frame.index + ':' + script.scriptId;
    if (pauseRead && pauseRead.key === key) return pauseRead.task;
    const task = readPauseValuesNow(frame, script).catch(() => null);
    pauseRead = { key, task };
    return task;
  }
  async function readPauseValuesNow(frame: ManualFrameInfo, script: DiscoveredScript): Promise<PauseRead | null> {
    if (!script.source) return null;
    const gen = pauseGen;
    const r = await request({ type: 'manual-capture-get-scopes', frameIndex: frame.index, pauseId: frame.pauseId, expandObjects: true }, 'manual-capture-scopes-response');
    const d = r && r.data;
    if (!d || !d.success) return null;
    // 等回应的这会儿页面已经继续执行或停到了别处：这些值不再是此刻的，不显示
    if (gen !== pauseGen) return null;
    const values: PauseValue[] = [];
    const shown: { name: string; text: string; full?: string; objectId?: string; pauseId?: number }[] = [];
    const seen = new Set<string>();
    for (const s of d.scopes as ManualScopeInfo[]) {
      for (const [name, v] of Object.entries(s.variables)) {
        // 不是字符串或数字的也要留着：同名时内层遮蔽外层，按顺序判断
        let value = '';
        if (v.type === 'string' && typeof v.value === 'string') value = v.value;
        else if (v.type === 'number' && typeof v.value === 'number' && Number.isFinite(v.value)) value = String(v.value);
        // 2026-12-01：布尔也交给定值（qccqcc 的 _0x2e25c3 = false）；太短，不参与按值对照请求
        else if (v.type === 'boolean' && typeof v.value === 'boolean') value = String(v.value);
        const fields = s.objectFields?.[name];
        const fieldKinds = s.objectFieldKinds?.[name];
        values.push({ scope: s.type, name, value, truncated: !!(v as any).truncated, ...(fields ? { fields } : {}), ...(fieldKinds ? { fieldKinds } : {}), ...(v.type === 'string' || v.type === 'number' || v.type === 'boolean' ? { kind: v.type as 'string' | 'number' | 'boolean' } : {}) });
        if (!seen.has(name) && s.type !== 'global' && s.type !== 'script') {
          seen.add(name);
          shown.push({ name, text: inlineText(v), full: fullText(v), ...(v.objectId ? { objectId: v.objectId, pauseId: frame.pauseId } : {}) });
          // 2026-11-30 用户：`_0x37c213[_0x10c326(0x1250)]` 解出 url 后，希望行尾直接看到 _0x37c213.url 此刻的值。
          // 断点时已经只读地取了对象自己的一层字段（不调用 getter），按「名字.字段」一并交给行尾显示
          if (fields) for (const [k, fv] of Object.entries(fields)) shown.push({ name: name + '.' + k, text: fieldText(fv), full: fieldKinds && fieldKinds[k] ? fv : JSON.stringify(fv) });
        }
      }
    }
    let ast: ReturnType<typeof astOf>;
    try { ast = astOf(script); } catch { return null; }
    // 内联脚本的帧位置相对整个文档：换成相对脚本源码（与面板跳到断点行的换算一致）
    const sl = script.startLine ?? 0;
    const sc = script.startColumn ?? 0;
    const pos = { lineNumber: frame.location.lineNumber - sl, columnNumber: frame.location.lineNumber === sl ? frame.location.columnNumber - sc : frame.location.columnNumber };
    const range = pausedFunctionRange(ast as any, pos);
    if (range && ctx.showPauseValues) ctx.showPauseValues(script.url, { ...range, values: shown });
    lastShown = new Map(shown.map((x) => [x.name, x.text]));
    return { values, ast, pos };
  }

  /**
   * 刚收到暂停：读调用栈最上面一帧的值，先显示到行尾（请求排在队列里，不等上一处断点的分析收尾）。
   * 2026-12-25 用户（mashangpa 第 9 题）：「需要过几秒然后闪一下代码区域才出现每行代码末尾的黄色高亮和else分支的代码变淡」——走了哪个分支原来等整轮分析、
   * 右栏重算完才看（第一次停下 6 秒）。条件的还原写法上一次生成右栏时就有了，这时就能看；分析完再看一遍
   */
  async function showPauseEarly(gen: number): Promise<void> {
    if (!ctx.showPauseValues || gen !== pauseGen) return;
    const r = await request({ type: 'manual-capture-get-frames' }, 'manual-capture-frames-response').catch(() => null);
    const d = r && r.data;
    if (gen !== pauseGen || !d || !d.success) return;
    const top = (d.frames as ManualFrameInfo[])[0];
    if (!top) return;
    const script = ctx.getScript(top.scriptId);
    if (!script || !script.source || ctx.isRetired(script.scriptId)) return;
    await readPauseValues(top, script);
    if (gen === pauseGen) await recordBranches(top, script, true);
  }

  async function recordPauseValues(frame: ManualFrameInfo, script: DiscoveredScript): Promise<string | null> {
    if (!ctx.setPauseValues || !script.source) return null;
    const pr = await readPauseValues(frame, script);
    if (!pr) return null;
    const { values, ast, pos } = pr;
    const all = resolvePauseBindings(ast as any, pos, values);
    // 定值显示：字符串、数字值都交给面板，面板只取还原视图认出的加密相关定值
    ctx.setConstValues?.(script.url, all.filter((v) => v.kind && !v.fields).map((v) => ({ declStart: v.declStart, value: v.value, kind: v.kind!, truncated: !!v.truncated })));
    await readPageGlobals(frame, script, ast, values).catch(() => undefined);
    const resolved = all.filter((v) => (v.fields ? Object.keys(v.fields).length >= 2 : informative(v.value)));
    let structural: StructuralItem[] = [];
    try { structural = structuralNamesAt(ast as any, pos); } catch { structural = []; }
    // pause：这次暂停的编号（同一次暂停重复分析时相同），面板按它判断对象字段是不是在不同的暂停里读到同一个值
    // fieldValues：所有读到对象字段的变量（不受「至少 2 个字段」的限制），面板按它累计字段值，读到 1 次就在右栏直接替换
    const matched = ctx.setPauseValues(script.url, { values: resolved, structural, pause: pauseGen, fieldValues: all.filter((v) => v.fields && Object.keys(v.fields).length > 0) });
    if (resolved.length === 0 && structural.length === 0) return null;
    return '变量语义命名：断点处 ' + resolved.length + ' 个变量的值留作对照（页面发出的请求里有字段与它们的值相同时，右栏把变量改成字段名' + (matched ? '，已对上 ' + matched + ' 处' : '') + '）' +
      (structural.length ? '；' + structural.length + ' 个变量按代码结构推测名字（' + structural.slice(0, 6).map((x) => x.original + ' → ' + x.name).join('、') + (structural.length > 6 ? ' …' : '') + '）' : '');
  }

  /** 最近一次断点读到的「此刻的值」（名字 → 显示文本） */
  let lastShown = new Map<string, string>();

  /** 帧位置换成相对脚本源码的位置（内联脚本的帧位置相对整个文档） */
  function scriptPos(frame: Pick<ManualFrameInfo, 'location'>, script: DiscoveredScript): CdpPosition {
    const sl = script.startLine ?? 0;
    const sc = script.startColumn ?? 0;
    return { lineNumber: frame.location.lineNumber - sl, columnNumber: frame.location.lineNumber === sl ? frame.location.columnNumber - sc : frame.location.columnNumber };
  }

  /**
   * Phase 6：断点所在函数里，这一次调用一定执行过的分支各走了哪边。结构上确定的直接说；其余在暂停帧里只读地重新求条件
   * （还原写法，throwOnSideEffect），条件里的变量证明此后没变过才算确定，否则只作推测。交给面板在两栏标出，返回结果区的文字。
   */
  /** early：分析之前先看的那一次，条件求不出值的先不说（里面可能还有没解码的调用，分析完再看） */
  async function recordBranches(frame: ManualFrameInfo, script: DiscoveredScript, early = false): Promise<string[]> {
    if (!ctx.showBranches || !script.source) return [];
    const gen = pauseGen;
    let ast: ReturnType<typeof astOf>;
    try { ast = astOf(script); } catch { return []; }
    const rep = routeReport(ast as any, script.source, scriptPos(frame, script), ctx.getConditionTexts?.(script.url) ?? new Map());
    if (rep.status !== 'ok') return [];
    const notes = rep.notes.slice(0, MAX_ROUTE_NOTES);
    const shown: { start: number; text: string }[] = [];
    const dims: [number, number][] = [];
    const lines: string[] = [];
    const starts = [0];
    for (let i = 0; i < script.source.length; i++) if (script.source.charCodeAt(i) === 10) starts.push(i + 1);
    const lc = (o: number) => { let lo = 0, hi = starts.length - 1; while (lo < hi) { const m = (lo + hi + 1) >> 1; if (starts[m] <= o) lo = m; else hi = m - 1; } return 'L' + (lo + 1 + (script.startLine ?? 0)) + ':' + (o - starts[lo] + 1); };
    // 平坦化的循环：顺序表读出来没有重复，每个 case 就只执行一遍（见 branch-route.ts 的 again）
    const onceBy = new Map<string, boolean>();
    const onceIn = async (n: (typeof notes)[number]): Promise<boolean> => {
      if (!n.again?.once) return false;
      for (const tx of n.again.once) {
        if (!onceBy.has(tx)) { const r = await evalInFrame(frame, tx); onceBy.set(tx, r.success && (r.result as any)?.value === true); }
        if (!onceBy.get(tx)) return false;
      }
      return true;
    };
    for (const n of notes) {
      const once = await onceIn(n);
      let d, failed = false;
      if (n.certainty === 'structural' || !n.evalText) d = decideRoute(n, null, undefined, undefined, once);
      else {
        // 只能推测的条件：先看可证明的那几项能否靠短路决定整个条件（&& 里有一项为假 / || 里有一项为真）
        let decided: { text: string; value: any } | null = null;
        for (const tx of n.certainty === 'speculative' ? (n.deciders?.texts ?? []).slice(0, 4) : []) {
          const r0 = await evalInFrame(frame, tx);
          if (r0.success && r0.result && decides(n.deciders!.op, r0.result as any)) { decided = { text: tx, value: r0.result }; break; }
        }
        if (decided) d = decideRoute(n, null, undefined, decided, once);
        // 条件读的值被改写过（arg4 || (arg4 = {})）：断点处的值说明不了当时，不用求
        else if (n.overwritten) d = decideRoute(n, null, undefined, undefined, once);
        else {
          const r = await evalInFrame(frame, n.evalText);
          failed = !r.success || !r.result;
          d = failed ? decideRoute(n, null, r.error || '求值失败', undefined, once) : decideRoute(n, r.result as any, undefined, undefined, once);
        }
      }
      // 求值的这会儿页面已经继续执行或停到了别处
      if (gen !== pauseGen) return [];
      if (early && failed) continue;
      shown.push({ start: n.start, text: d.text });
      dims.push(...d.dim);
      // 只列原始值（函数、对象说明不了走向）
      const prim = (x: string) => /^("|-?\d|true$|false$|null$|undefined$|NaN$|-?Infinity$)/.test(x);
      const vals = n.vars.filter((v) => lastShown.has(v) && prim(lastShown.get(v)!)).slice(0, 6).map((v) => v + ' = ' + lastShown.get(v));
      lines.push('  ' + lc(n.start) + ' ' + n.kind + ' (' + n.condition + ') → ' + d.text + (vals.length ? '；条件里的变量（断点处的值）：' + vals.join(', ') : ''));
    }
    ctx.showBranches(script.url, { notes: shown, dims });
    if (notes.length === 0) return ['分支走向：断点所在函数里，断点之前没有这一次一定执行过的分支。'];
    return ['分支走向（这一次调用；确定的在两栏把没走的块变暗，推测的不变暗，其他分支照原样保留）：', ...lines, ...(rep.notes.length > notes.length ? ['  …另有 ' + (rep.notes.length - notes.length) + ' 处'] : [])];
  }

  /** 行尾显示的值：字符串加引号并截短，对象显示类型描述 */
  /** 对象字段的显示文本：字段值读的时候已转成文字，数字与布尔原样，其余按字符串加引号（过长截断） */
  function fieldText(v: string): string {
    if (/^-?\d+(\.\d+)?$/.test(v) || v === 'true' || v === 'false') return v;
    return JSON.stringify(v.length > 60 ? v.slice(0, 60) + '…' : v);
  }

  /** 2026-12-01 用户：点行尾黄色的值可以展开。完整的值（读到时就被截断的注明） */
  function fullText(v: RuntimeValue): string {
    // 2026-12-02：超过 2000 字的字符串，后台给了全文
    if (v.full) return v.full;
    if (v.type === 'string') return JSON.stringify(String(v.value ?? '')) + ((v as any).truncated ? '（读到的值被截断）' : '');
    if (v.type === 'number' || v.type === 'boolean' || v.type === 'bigint') return v.unserializable ?? String(v.value);
    if (v.type === 'undefined') return 'undefined';
    if (v.type === 'null' || v.subtype === 'null') return 'null';
    if (v.preview) return v.preview;
    return (v.description ?? v.subtype ?? v.type) + ((v as any).truncated ? '…' : '');
  }

  function inlineText(v: RuntimeValue): string {
    if (v.type === 'string') { const t = String(v.value ?? ''); return JSON.stringify(t.length > 40 ? t.slice(0, 40) + '…' : t); }
    if (v.type === 'number' || v.type === 'boolean' || v.type === 'bigint') return v.unserializable ?? String(v.value);
    if (v.type === 'undefined') return 'undefined';
    if (v.type === 'null' || v.subtype === 'null') return 'null';
    if (v.type === 'function') return 'ƒ';
    // 2026-12-01：数组、对象在行尾显示内容的开头（点开看全部）
    if (v.preview) return v.preview.length > 50 ? v.preview.slice(0, 50) + '…' : v.preview;
    const d = v.description ?? v.subtype ?? v.type;
    return d.length > 40 ? d.slice(0, 40) + '…' : d;
  }

  function pausedContextQuiet(): { frame: ManualFrameInfo; script: DiscoveredScript } | null {
    if (!paused || frames.length === 0) return null;
    const frame = selectedFrame();
    if (!frame) return null;
    const script = ctx.getScript(frame.scriptId);
    if (!script || !script.source || ctx.isRetired(script.scriptId)) return null;
    return { frame, script };
  }

  /** 求值暂停所在函数里的全部调用点（★），最多 MAX_BATCH_EVAL 个 */
  async function evalAll(): Promise<void> {
    if (busy) return;
    const pc = pausedContext();
    if (!pc) return;
    const targets = choices.filter((c) => c.rank === 0).slice(0, MAX_BATCH_EVAL);
    if (targets.length === 0) { setResult('暂停所在的函数里没有可求值的调用点。'); return; }
    busy = true;
    updateControls();
    const lines: string[] = [];
    let ok = 0;
    const perPause = new Map<string, any>();
    try {
      for (const c of targets) {
        const r = await evalChoice(pc.frame, pc.script, c, perPause);
        if (r.ok) ok++;
        lines.push(r.line);
        setResult('正在求值 ' + lines.length + ' / ' + targets.length + ' …');
      }
      setResult(['暂停所在函数里的 ' + targets.length + ' 个调用点：' + ok + ' 个已加入验证（每个只算 1 次观测），' + (targets.length - ok) + ' 个没有。', ...lines].join(NL));
    } catch (e: any) {
      setResult(['❌ 求值出错：' + errText(e), ...lines].join(NL));
    } finally {
      busy = false;
      updateControls();
      void drive(); // 求值期间停到了新的断点：现在补上自动分析
    }
  }

  /**
   * 处理最新的一次暂停：读调用栈、自动分析、跳到断点。同一时间只跑一轮；
   * 分析途中又停在下一处断点时，这一轮提前结束，循环接着处理最新的那次暂停（中间已经恢复执行的暂停不补）。
   */
  async function drive(): Promise<void> {
    if (driving) return;
    driving = true;
    try {
      while (paused && doneGen !== pauseGen && !busy) {
        const gen = pauseGen;
        rerunPending = false; // 这一轮开始之后才到的分析结果，结束时再跑一轮
        await refresh(true);
        if (gen !== pauseGen) continue;
        await autoAnalyze(gen);
        if (gen !== pauseGen) continue;
        doneGen = gen;
        if (rerunPending) { doneGen = -1; continue; }
        // 分析（含自动应用、右栏刷新）完成后再跳转，避免右栏重绘把标记冲掉
        if (paused && frames.length > 0) ctx.revealPause?.(frames[0]);
      }
    } catch (e: any) {
      ctx.log('error', '断点处的自动分析出错：' + errText(e));
    } finally {
      driving = false;
      // 脚本还没分析完的（等 onScriptAnalyzed 再来一轮）接着攒
      if (waitingAnalysis?.gen !== pauseGen) ctx.analysing?.(false);
    }
  }

  // ── 左栏选中表达式求值（2026-12-01） ──
  const lineStartsCache = new Map<string, number[]>();
  function cachedLineStarts(key: string, source: string): number[] {
    let starts = lineStartsCache.get(key);
    if (!starts) {
      starts = [0];
      for (let i = 0; i < source.length; i++) if (source.charCodeAt(i) === 10) starts.push(i + 1);
      if (lineStartsCache.size > 8) lineStartsCache.clear();
      lineStartsCache.set(key, starts);
    }
    return starts;
  }
  function offsetIn(key: string, source: string, pos: CdpPosition): number {
    const starts = cachedLineStarts(key, source);
    const ls = starts[pos.lineNumber];
    return ls === undefined ? -1 : ls + pos.columnNumber;
  }
  let selAst: { key: string; ast: ReturnType<typeof parseCode> } | null = null;

  /** 只读地把 expr 的值写成 JSON（pageJsonExpression：遇到函数、类实例、页面对象就不收） */
  async function readJson(frame: ManualFrameInfo, expr: string): Promise<{ json: string } | { reason: string }> {
    const r = await evalInFrame(frame, pageJsonExpression(expr), true);
    if (!r.success) {
      const e = r.error ?? '';
      if (r.sideEffectBlocked) return { reason: 'V8 认为读它会有副作用，没有读' };
      if (/ob-not-data/.test(e)) return { reason: '不是纯数据（函数、类实例或页面对象），属于页面环境' };
      if (/is not defined/.test(e)) return { reason: '这里读不到这个名字' };
      const early = /Cannot access '([^']+)' (?:from debugger|before initialization)/.exec(e);
      if (early) return { reason: '断点停在给 ' + early[1] + ' 赋值之前，它还没有值。把断点下在这次调用上，停下后再点' };
      return { reason: e.split('\n')[0].slice(0, 160) || '读取失败' };
    }
    const v = r.result;
    if (!v || v.type === 'undefined') return { json: 'undefined' };
    if (v.type !== 'string') return { reason: '读取结果不是文本' };
    if (v.truncated && !v.full) return { reason: '值太大（超过 30 万个字符），没有写进文件' };
    return { json: v.full ? (JSON.parse(v.full) as string) : String(v.value) };
  }

  /** 可以求值的地方：暂停时的各帧（这个脚本的在前），再加脚本所在的执行上下文 */
  async function evalPlaces(target: { url: string; source: string; scriptId?: string }): Promise<ManualFrameInfo[]> {
    let fr: ManualFrameInfo[] = [];
    if (paused) {
      fr = frames;
      if (fr.length === 0) {
        try { const r = await request({ type: 'manual-capture-get-frames' }, 'manual-capture-frames-response'); if (r && r.data && r.data.success) fr = r.data.frames as ManualFrameInfo[]; } catch { /* 读不到调用栈 */ }
      }
    }
    const mine = (f: ManualFrameInfo) => { const sc = ctx.getScript(f.scriptId); return !!sc && sc.url === target.url && sc.source === target.source; };
    const out = [...fr.filter(mine), ...fr.filter((f) => !mine(f))];
    const ds = target.scriptId ? ctx.getScript(target.scriptId) : undefined;
    if (ds && typeof ds.executionContextId === 'number') out.push({ index: -1, pauseId: -1, callFrameId: '', functionName: '', scriptId: ds.scriptId, scriptUrl: ds.url, location: { lineNumber: 0, columnNumber: 0 }, scopeTypes: [], contextId: ds.executionContextId } as GlobalFrame);
    return out;
  }

  /** 在 f 里按 ref 取到的函数，定义位置在原文 [start, end) 这个函数里（不在它嵌套的函数里） */
  async function resolvesTo(f: ManualFrameInfo, ref: string, target: { url: string; source: string }, directly: (offset: number) => boolean): Promise<boolean> {
    const o = await definedAt(f, ref, target);
    return o >= 0 && directly(o);
  }
  /** 在 f 里按 ref 取到的函数定义在原文的哪里；取不到、取到的不是这个脚本里的函数时 -1 */
  async function definedAt(f: ManualFrameInfo, ref: string, target: { url: string; source: string }): Promise<number> {
    const g = await evalInFrame(f, ref);
    const loc = g.success ? g.functionLocation : undefined;
    const lsc = loc ? ctx.getScript(loc.scriptId) : undefined;
    if (!loc || !lsc || typeof lsc.source !== 'string' || lsc.url !== target.url || lsc.source !== target.source) return -1;
    const sl = lsc.startLine ?? 0;
    return offsetIn(lsc.scriptId + ':' + lsc.source.length, lsc.source, { lineNumber: loc.lineNumber - sl, columnNumber: loc.lineNumber === sl ? loc.columnNumber - (lsc.startColumn ?? 0) : loc.columnNumber });
  }

  function placeLabel(f: ManualFrameInfo): string {
    return typeof (f as GlobalFrame).contextId === 'number' ? '全局' : '帧 #' + f.index + ' ' + (f.functionName || '(匿名函数)');
  }

  async function tryDecrypt(target: { url: string; source: string; scriptId?: string }, items: DecryptTryItem[], value: string, alive?: () => boolean, argCode?: string): Promise<DecryptTry[]> {
    const where = await evalPlaces(target);
    const out: DecryptTry[] = [];
    const arg = argCode ?? JSON.stringify(value);
    for (const it of items) {
      if (alive && !alive()) { out.push({ label: it.label, ref: it.ref, reason: '没有试（已经在看别的请求）' }); continue; }
      const ref = it.ref;
      if (!ref) { out.push({ label: it.label, ref: null, reason: '从函数外面取不到它（比如是直接写在调用参数里的对象的方法）', unreachable: true }); continue; }
      let res: DecryptTry | null = null;
      for (const f of where) {
        // 与 offsetDirectlyIn 判断的是同一件事：定义位置在这个函数里、不在它里面嵌套的函数里
        const o = await definedAt(f, ref, target);
        if (o < it.start || o > it.end || it.nested.some((n) => o >= n.start && o <= n.end)) continue;
        const r = await readJson(f, '(' + ref + ')(' + arg + ')');
        res = 'json' in r ? { label: it.label, ref, out: r.json, where: placeLabel(f) } : { label: it.label, ref, reason: r.reason, where: placeLabel(f) };
        break;
      }
      out.push(res ?? { label: it.label, ref, reason: paused ? '暂停的各帧里都取不到这个函数' : '全局取不到这个函数：它在闭包里', unreachable: true });
    }
    return out;
  }

  /** 原文里的函数范围 → 后台按定义位置找函数用的目标（CDP 的行列，内联脚本相对整个文档） */
  function closureTargetsOf(ds: DiscoveredScript & { source: string }, fns: ClosureFn[]): ClosureTarget[] {
    const starts = cachedLineStarts(ds.scriptId + ':' + ds.source.length, ds.source);
    const pos = (o: number): { line: number; col: number } => {
      let lo = 0, hi = starts.length - 1;
      while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (starts[mid] <= o) lo = mid; else hi = mid - 1; }
      return { line: lo + (ds.startLine ?? 0), col: o - starts[lo] + (lo === 0 ? ds.startColumn ?? 0 : 0) };
    };
    return fns.map((f) => {
      // 类的静态方法：toString 的结果不带 static
      const lead = /^static\s+/.exec(ds.source.slice(f.start, f.end))?.[0].length ?? 0;
      const s = pos(f.start), e = pos(f.end);
      return { key: f.key, source: ds.source.slice(f.start + lead, f.end), arity: f.arity, names: f.names, ...(f.deep ? { deep: true } : {}), scriptId: ds.scriptId, startLine: s.line, startColumn: s.col, endLine: e.line, endColumn: e.col };
    });
  }

  async function closureEval(target: { url: string; source: string; scriptId?: string }, fns: ClosureFn[], evals: ClosureEvalRequest[]): Promise<ClosureEvalResult | null> {
    const ds = target.scriptId ? ctx.getScript(target.scriptId) : undefined;
    if (!ds || typeof ds.executionContextId !== 'number' || typeof ds.source !== 'string' || ds.url !== target.url || ds.source !== target.source || fns.length === 0) return null;
    const targets = closureTargetsOf(ds as DiscoveredScript & { source: string }, fns);
    try {
      const t0 = Date.now();
      const r = await request({ type: 'manual-capture-closure-eval', contextId: ds.executionContextId, targets, evals }, 'manual-capture-closure-eval-response');
      const tm = r?.data?.timing;
      // 慢的时候在日志里留一行：时间花在哪一步
      if (tm && Date.now() - t0 >= 1500) ctx.log('info', '在页面里按定义位置找函数用了 ' + (Date.now() - t0) + ' ms（' + (target.url.split('/').pop() || '').split('?')[0].slice(0, 40) + '，' + targets.length + ' 个目标、' + evals.length + ' 次求值；页面里 ' + tm.fns + ' 个函数：' + (tm.reused ? '用刚列过的' : '列出 ' + tm.query + ' ms') + '、取 ' + tm.compared + ' 个的源码来比 ' + tm.filter + ' ms、读位置和闭包 ' + tm.read + ' ms、求值 ' + tm.evals + ' ms）');
      return (r && r.data) || null;
    } catch { return null; }
  }

  async function checkAliasPairs(target: { url: string; source: string; scriptId?: string }, pairs: AliasPair[]): Promise<(boolean | null | undefined)[]> {
    const ds = target.scriptId ? ctx.getScript(target.scriptId) : undefined;
    if (!pairs.length || !ds || typeof ds.executionContextId !== 'number' || ds.url !== target.url || ds.source !== target.source) return pairs.map(() => undefined);
    // 比较的是顶层的名字：断在函数里也在全局上读，不受那一帧里同名局部变量影响
    const g = { index: -1, pauseId: -1, callFrameId: '', functionName: '', scriptId: ds.scriptId, scriptUrl: ds.url, location: { lineNumber: 0, columnNumber: 0 }, scopeTypes: [], contextId: ds.executionContextId } as GlobalFrame;
    const read = async (list: AliasPair[]): Promise<string | null> => {
      const r = await evalInFrame(g, aliasPairsExpression(list));
      return r.success && r.result?.type === 'string' && String(r.result.value).length === list.length ? String(r.result.value) : null;
    };
    let got = await read(pairs);
    // 其中一对要调用页面的 getter 时 V8 拒绝的是整句：逐对再读，只留下读不到的那几对
    if (got === null && pairs.length > 1) {
      got = '';
      for (const p of pairs.slice(0, 40)) got += (await read([p])) ?? ' ';
    }
    return pairs.map((_, i) => ({ '1': true, '0': false, '?': null } as Record<string, boolean | null>)[got?.[i] ?? '']);
  }

  async function checkHashVectors(target: { url: string; source: string; scriptId?: string }, items: HashVectorItem[]): Promise<CryptoVectorResult[]> {
    const same = (sc: DiscoveredScript | undefined): sc is DiscoveredScript => !!sc && typeof sc.source === 'string' && sc.url === target.url && sc.source === target.source;
    let fr: ManualFrameInfo[] = [];
    if (paused) {
      fr = frames;
      if (fr.length === 0) {
        try { const r = await request({ type: 'manual-capture-get-frames' }, 'manual-capture-frames-response'); if (r && r.data && r.data.success) fr = r.data.frames as ManualFrameInfo[]; } catch { /* 读不到调用栈 */ }
      }
      fr = fr.filter((f) => same(ctx.getScript(f.scriptId)));
    }
    const ds = target.scriptId ? ctx.getScript(target.scriptId) : undefined;
    const where: ManualFrameInfo[] = [...fr];
    if (ds && typeof ds.executionContextId === 'number') {
      const g: GlobalFrame = { index: -1, pauseId: -1, callFrameId: '', functionName: '', scriptId: ds.scriptId, scriptUrl: ds.url, location: { lineNumber: 0, columnNumber: 0 }, scopeTypes: [], contextId: ds.executionContextId } as GlobalFrame;
      where.push(g);
    }
    const out: CryptoVectorResult[] = [];
    for (const it of items) {
      const base = { at: it.at, label: it.label, algo: it.algo };
      let res: CryptoVectorResult | null = null;
      for (const f of where) {
        let expr: string;
        if (it.expression) expr = it.expression;
        else {
          if (!it.name || !it.fn) break;
          // 按名字取到的必须是这个函数
          const g = await evalInFrame(f, it.name);
          const loc = g.success ? g.functionLocation : undefined;
          const lsc = loc ? ctx.getScript(loc.scriptId) : undefined;
          if (!loc || !same(lsc)) continue;
          const sl = lsc.startLine ?? 0;
          const o = offsetIn(lsc.scriptId + ':' + lsc.source!.length, lsc.source!, { lineNumber: loc.lineNumber - sl, columnNumber: loc.lineNumber === sl ? loc.columnNumber - (lsc.startColumn ?? 0) : loc.columnNumber });
          if (o < it.fn.start || o > it.fn.end) continue;
          expr = it.name + '("abc")';
        }
        const r = await evalInFrame(f, expr, true);
        if (!r.success) {
          if (/is not defined/.test(r.error ?? '')) continue;
          res = { ...base, result: 'failed', reason: r.sideEffectBlocked ? 'V8 的只读检查没让调用（函数里有它确认不了安全的写法，例如回调里改外层变量；插件不在页面里执行可能有副作用的代码）' : (r.error ?? '调用失败').split('\n')[0].slice(0, 120) };
          break;
        }
        const v = r.result;
        if (!v || v.type !== 'string') { res = { ...base, result: 'failed', reason: '结果不是字符串（' + (v ? v.type : '无') + '）' }; break; }
        const got = v.full ? (JSON.parse(v.full) as string) : String(v.value);
        res = standardVectorMatch(it.algo, got) ? { ...base, result: 'standard' } : { ...base, result: 'different', got: got.slice(0, 130) };
        break;
      }
      out.push(res ?? { ...base, result: 'failed', reason: 'pending' });
    }
    return out;
  }

  async function exportProbe(target: { url: string; source: string; scriptId?: string }, start: number, end: number, reads: Array<{ name: string; kind: 'closure' | 'global' }>, known?: { args: string; expected: string | null }, pre?: ExportStatic | null): Promise<ExportProbe | null> {
    if (!paused && !known) return null;
    let fr: ManualFrameInfo[] = [];
    if (paused) {
      fr = frames;
      if (fr.length === 0) {
        try {
          const r = await request({ type: 'manual-capture-get-frames' }, 'manual-capture-frames-response');
          if (r && r.data && r.data.success) fr = r.data.frames as ManualFrameInfo[];
        } catch { /* 读不到调用栈 */ }
      }
    }
    if (!known && (!paused || fr.length === 0)) return null;
    const out: ExportProbe = { frame: null, args: null, values: {}, expected: null };
    const same = (sc: DiscoveredScript | undefined): sc is DiscoveredScript => !!sc && typeof sc.source === 'string' && sc.url === target.url && sc.source === target.source;
    const doc = fr.map((f) => ctx.getScript(f.scriptId)).find(same);
    // 2026-12-06 nhsa（8d 实测）：调用栈里没有这个脚本时（没有暂停），原来每次在面板主线程上解析整个脚本（3.4 MB，一次 1.5～1.8 秒）。
    // 面板在 Worker 里看好了的（pre，同一个范围）直接用；没有的照旧解析
    const st = !doc && pre && pre.at[0] === start && pre.at[1] === end ? pre : null;
    let ast: ReturnType<typeof parseCode> | null = null;
    if (!st) { try { ast = doc ? astOf(doc) : parseCode(target.source); } catch { out.argsError = '脚本解析失败'; return out; } }
    const fn = ast ? pageFunctionAt(ast, target.source, start, end) : st!.fn;
    const directly = (o: number): boolean => !!fn && (ast ? offsetDirectlyIn(ast, fn.start, fn.end, o) : offsetDirectlyInRanges(fn.start, fn.end, st!.nested, o));
    // 这个函数自己的帧（暂停位置直接在它里面，不在嵌套的函数里）
    const own = fn ? fr.find((f) => {
      const sc = ctx.getScript(f.scriptId);
      if (!same(sc)) return false;
      const o = offsetIn(sc.scriptId + ':' + sc.source!.length, sc.source!, scriptPos(f, sc));
      return o >= 0 && directly(o);
    }) : undefined;
    // 2026-12-03 路线第 8 项：已知一组输入输出（返回内容与页面解出的明文）时，没有这个函数自己的帧也行：
    // 在「从外面按名字取到的就是这个函数」的地方读外层变量与全局（取到的是同一个函数，读到的名字多半就是它用的；不是的话沙箱核对会不一致）
    let scope: ManualFrameInfo | undefined = own;
    const outside = fn ? (ast ? outsideRefFor(ast, target.source, fn.start, fn.end) : st!.outside) : null;
    if (!scope && known && fn && outside) {
      for (const f of await evalPlaces(target)) if (await resolvesTo(f, outside, target, directly)) { scope = f; break; }
    }
    // 2026-12-05 ccprec：解密函数是 webpack 模块里的局部函数，没有暂停时从外面按名字取不到它，它外层的变量也就读不到。
    // 按定义位置找到页面里活着的这个函数对象（closureEval），在它的闭包里只读地读这些名字（全局的名字在那里也读得到）
    if (!own && !scope && known && fn) {
      const fa = ast ? fnRangeAt(ast as any, fn.start, fn.end) : st!.fa;
      const r = fa ? await closureEval(target, [{ key: 'f', start: fa.start, end: fa.end, arity: fa.arity, names: fa.names, deep: true }],
        reads.map((rd) => ({ id: rd.name, target: 'f', expression: pageJsonExpression(rd.name), names: rd.kind === 'closure' ? [rd.name] : [] }))) : null;
      if (r && r.success && (r.targets.f?.found ?? 0) > 0) {
        for (const x of r.results) {
          out.values[x.id] = x.ok && typeof x.value === 'string' ? { json: x.value }
            : { reason: x.sideEffect ? 'V8 认为读它会有副作用，没有读' : x.error === 'unbound' ? '它的闭包里没有这个名字' : /ob-not-data/.test(x.error ?? '') ? '不是纯数据（函数、类实例或页面对象），属于页面环境' : (x.error ?? '读取失败').slice(0, 160) };
        }
        out.frame = '按定义位置找到页面里的这个函数（没有暂停）';
        out.args = known.args;
        out.expected = known.expected;
        return out;
      }
    }
    for (const r of reads) {
      if (r.kind === 'closure' && !scope) { out.values[r.name] = { reason: '调用栈里没有这个函数，读不到它外层的变量' }; continue; }
      const rf = scope ?? fr[0];
      if (!rf) { out.values[r.name] = { reason: '没有暂停，也取不到这个函数' }; continue; }
      out.values[r.name] = await readJson(rf, r.name);
    }
    if (!fn) { out.argsError = '原文里找不到这个函数'; return out; }
    if (!own && known && scope) {
      out.frame = placeLabel(scope) + '（按 ' + outside + ' 取到这个函数）';
      out.args = known.args;
      out.expected = known.expected;
      return out;
    }
    if (!own) { out.argsError = '调用栈里没有这个函数：在它里面下断点，停下后再导出'; return out; }
    out.frame = '帧 #' + own.index + ' ' + (own.functionName || '(匿名函数)');
    if (!fn.argsExpr) { out.argsError = '箭头函数的参数不是简单的名字，读不了这次调用的输入'; return out; }
    const a = await readJson(own, fn.argsExpr);
    if ('reason' in a) { out.argsError = '这次调用的输入读不成纯数据：' + a.reason; return out; }
    out.args = a.json;
    if (!fn.ref) { out.expectedError = '这个函数在页面里没有名字可以引用，插件没法在页面里调用它'; return out; }
    // 按名字取到的必须就是这个函数（看函数对象的定义位置）
    const f = await evalInFrame(own, fn.ref);
    const loc = f.success ? f.functionLocation : undefined;
    const lsc = loc ? ctx.getScript(loc.scriptId) : undefined;
    let lo = -1;
    if (loc && same(lsc)) {
      const sl = lsc.startLine ?? 0;
      lo = offsetIn(lsc.scriptId + ':' + lsc.source!.length, lsc.source!, { lineNumber: loc.lineNumber - sl, columnNumber: loc.lineNumber === sl ? loc.columnNumber - (lsc.startColumn ?? 0) : loc.columnNumber });
    }
    if (lo < 0 || !directly(lo)) { out.expectedError = '在页面里按 ' + fn.ref + ' 取到的不是这个函数，没有调用'; return out; }
    const call = await readJson(own, '(' + fn.ref + ').apply(' + fn.thisRef + ', ' + out.args + ')');
    if ('json' in call) out.expected = call.json;
    else out.expectedError = /副作用/.test(call.reason) ? 'V8 的只读检查没让调用这个函数（里面有它确认不了安全的写法，例如回调里改外层变量）；插件不在页面里执行可能有副作用的代码，结果请自己核对' : '页面里调用它没有得到纯数据结果：' + call.reason;
    return out;
  }

  /** 悬停求值、读断点处的一次调用都要的：暂停的各帧（这个脚本的帧带原文偏移）和这个脚本的语法树。没有暂停时 null */
  async function selectionScope(target: { url: string; source: string; scriptId?: string }): Promise<{ fr: ManualFrameInfo[]; framesAt: FrameAt[]; ast: ReturnType<typeof parseCode> } | { reason: string } | null> {
    if (!paused) return null;
    let fr = frames;
    if (fr.length === 0) {
      try {
        const r = await request({ type: 'manual-capture-get-frames' }, 'manual-capture-frames-response');
        if (r && r.data && r.data.success) fr = r.data.frames as ManualFrameInfo[];
      } catch { /* 读不到调用栈就不显示 */ }
    }
    if (!paused || fr.length === 0) return null;
    // 这个脚本：调用栈里 URL 与源码都和左栏相同的帧
    let doc: DiscoveredScript | undefined;
    const framesAt: FrameAt[] = fr.map((f) => {
      const sc = ctx.getScript(f.scriptId);
      if (!sc || typeof sc.source !== 'string' || sc.url !== target.url || sc.source !== target.source) return { index: f.index, offset: null };
      doc ??= sc;
      const o = offsetIn(sc.scriptId + ':' + sc.source.length, sc.source, scriptPos(f, sc));
      return { index: f.index, offset: o >= 0 ? o : null };
    });
    let ast: ReturnType<typeof parseCode>;
    try {
      if (doc) ast = astOf(doc);
      else {
        const key = target.url + ':' + target.source.length;
        if (!selAst || selAst.key !== key) selAst = { key, ast: parseCode(target.source) };
        ast = selAst.ast;
      }
    } catch {
      return { reason: '脚本解析失败，不能求值' };
    }
    return { fr, framesAt, ast };
  }

  async function live(op: LiveOp): Promise<LiveAnswer> {
    const r = await request({ type: 'manual-capture-live', op }, 'manual-capture-live-response');
    return (r && r.data) || { ok: false, error: 'Background 没有返回结果' };
  }
  async function liveTarget(target: { url: string; source: string; scriptId?: string }, req: SelectionRequest, decoded: DecodedSpan[]): Promise<LiveCall | null> {
    const s = await selectionScope(target);
    if (!s || 'reason' in s) return null;
    const p = planSelectionEval(s.ast, target.source, wholePiece(s.ast, target.source, req), s.framesAt, decoded), frame = p.ok ? s.fr.find((f) => f.index === p.frameIndex) : undefined;
    return p.ok && frame ? { ...ownerOf(p.expression), frameIndex: frame.index, pauseId: frame.pauseId, args: null } : null;
  }
  // 求值只看是哪次暂停的第几帧（后台按暂停编号核对）
  const readIn = (at: { frameIndex: number; pauseId: number }, expression: string): Promise<{ json: string } | { reason: string }> => readJson({ index: at.frameIndex, pauseId: at.pauseId } as ManualFrameInfo, expression);

  async function evaluateCall(target: { url: string; source: string; scriptId?: string }, req: SelectionRequest, decoded: DecodedSpan[], native = false): Promise<CallValues | null> {
    const s = await selectionScope(target);
    if (!s) return null;
    if ('reason' in s) return { ok: false, reason: s.reason };
    if (native) req = wholePiece(s.ast, target.source, req);
    // 选中的在原文里是另一个调用的参数：O.f(md5, t)，O.f 只是原样转发时，这次调用就是 md5(t)
    let at = callAt(s.ast, target.source, req, decoded);
    const via = !at ? null : native ? await nativeTarget(s, target, at, decoded) : typeof at.picked === 'number' ? await followCall(s, target, at, decoded) : null;
    if (native && !via) return { ok: false, reason: '选中的不是浏览器自带函数的一次调用，或者现在读不到它了' };
    if (!via) at = null;
    const plan = planCallEval(s.ast, target.source, at ? pieceRequest(target.source, at) : req, s.framesAt, decoded);
    if (!plan.ok) return { ok: false, reason: plan.reason };
    const frame = s.fr.find((f) => f.index === plan.frameIndex);
    if (!frame) return null;
    // 转发给它的那几个，不是代理函数的全部参数
    const given = via ? via.args.map((i) => plan.args[i]) : plan.args, inputs = given.map((x) => x.expression), called = via?.passed ?? null;
    const calleeObject = called ? called.object : plan.calleeObject;
    let a = await readJson(frame, native ? exactValues(inputs) : '[' + inputs.join(', ') + ']');
    const composed = await composeOf(s.ast, target.source, frame, plan, decoded, { args: via?.args ?? null, callee: called?.expression ?? null, standard: (via && 'fn' in via ? (via as { fn: NativeFn }).fn.standard : null), native, refused: 'reason' in a && /副作用/.test(a.reason) });
    if (composed && 'no' in composed && composed.lib) return { ok: false, reason: composed.no, lib: true };
    if (composed && 'no' in composed && 'reason' in a) a = { reason: composed.no };
    // 输入读不成纯数据时不调用：结果没法和输入对上
    const c = 'json' in a ? await readJson(frame, native ? exactValues([plan.call]) : plan.call) : null;
    const pg = await readJson(frame, '[String(location.href), String(navigator.userAgent)]');
    let page: { url: string; userAgent: string } | null = null;
    try { const v = 'json' in pg ? JSON.parse(pg.json) : null; if (Array.isArray(v) && typeof v[0] === 'string' && typeof v[1] === 'string') page = { url: v[0], userAgent: v[1] }; } catch { /* 读不到就不写 */ }
    // 只读地列出对象自己和原型上的属性名（Object.keys、getOwnPropertyNames 不调用页面的代码）
    let calleeKeys: string[] | null = null;
    if (calleeObject) {
      const o = calleeObject;
      const k = await readJson(frame, 'Object.keys(Object(' + o + ')).concat(Object.getOwnPropertyNames(Object.getPrototypeOf(Object(' + o + ')) || {}))');
      try { const v = 'json' in k ? JSON.parse(k.json) : null; if (Array.isArray(v)) calleeKeys = v.filter((x): x is string => typeof x === 'string').slice(0, 500); } catch { /* 读不到就不认 */ }
    }
    const rk = calleeObject && calleeKeys && jsencryptLike(calleeKeys) ? await readJson(frame, jsencryptKeyExpression(calleeObject)) : null;
    let own: Extract<CallValues, { ok: true }>['native'];
    if (native && via) {
      const self = plan.calleeObject && !called ? await readJson(frame, exactValues([plan.calleeObject])) : null;
      own = { callee: via.expression, self: self && 'json' in self ? self.json : null };
    }
    const refused = 'json' in a && c && 'reason' in c, by = called && via ? { callee: called.expression, args: via.args } : undefined;
    const promise = refused ? await promiseResult(s, target, plan, decoded, by) : null, stored = refused && !promise && !native ? await storedResult(s, target, plan, decoded) : null;
    return {
      ...(own ? { native: own } : {}),
      ...(composed && 'part' in composed ? { composed } : {}),
      moment: callMoment(s.ast, target.source, plan.start, plan.end, s.framesAt.find((x) => x.index === plan.frameIndex)?.offset ?? null),
      ...(at && via ? { via: { hops: via.hops } } : {}),
      page,
      calleeKeys,
      rsaKey: rk && 'json' in rk ? rk.json : null,
      site: callSite(s.ast, plan.start, plan.end),
      promise,
      ...(native ? {} : { live: { ...ownerOf(called?.expression ?? plan.calleeExpression), frameIndex: frame.index, pauseId: frame.pauseId, args: inputs } }),
      ...(stored !== null ? { stored } : {}),
      ok: true,
      callee: called ? target.source.slice(called.start, called.end) : plan.callee,
      start: plan.start,
      end: plan.end,
      argTexts: given.map((x) => (via ? argText(x.text, x.expression) : x.text)),
      args: 'json' in a ? a.json : null,
      ...('reason' in a ? { argsReason: a.reason } : {}),
      expected: c && 'json' in c ? c.json : null,
      ...(c && 'reason' in c ? { expectedReason: c.reason } : {}),
      frame: '帧 #' + frame.index + ' ' + (frame.functionName || '(匿名函数)'),
    };
  }

  /**
   * 2026-12-25 用户（mashangpa 第 7 题）：选中的是 crypto-js 自己的函数，或者参数里有 V8 不让读的调用（encodeURIComponent(CryptoJS.SHA256(x))）：拆开来，读得到的读值。
   * via：经代理函数转发的，它实际调用的是谁、传的是第几个参数
   */
  async function composeOf(ast: ReturnType<typeof parseCode>, source: string, frame: ManualFrameInfo, plan: Extract<CallPlan, { ok: true }>, decoded: DecodedSpan[], via: { args: number[] | null; callee: string | null; standard: string | null; native: boolean; refused: boolean }): Promise<NonNullable<Extract<CallValues, { ok: true }>['composed']> | { no: string; lib: boolean } | null> {
    const node = callNodeAt(ast, plan.start, plan.end);
    if (!node || (via.native && !via.refused)) return null;
    const page: PageRead = {
      sub: (x) => substitute(source, x.start, x.end, decoded).expression,
      json: (expr) => readJson(frame, expr),
      fn: async (expr) => {
        const r = await evalInFrame(frame, expr), name = r.success && !r.functionLocation ? nativeName(r.functionSource) : null;
        if (name !== null) return { standard: await standardIn(frame, expr, name), source: '' };
        return r.success && r.functionSource ? { standard: null, source: r.functionSource, ...(r.functionLocation ? { at: r.functionLocation } : {}) } : null;
      },
    };
    const args = via.args ? via.args.map((i) => node.arguments[i]) : [...node.arguments], span = { start: plan.start, end: plan.end };
    const all = via.native && !via.standard ? null : await composeCall(page, { span, callee: via.callee ?? page.sub({ start: node.callee.start as number, end: node.callee.end as number }), args, standard: via.standard });
    const r = all ?? (via.refused ? await composeArgs(page, args, span) : null);
    if (!r || 'no' in r) return r;
    const live = r.lib ? await readJson(frame, cjsTextOf(r.lib.root)) : null;
    return { ...r, whole: !!all, live: live && 'json' in live ? JSON.parse(live.json) as string : null };
  }
  /** config.headers["m"] = OOOoOo(…), config.data = …，断点停在后面那一段上：结果已经存好了，读它（2026-12-25 mashangpa 第 8 题） */
  async function storedResult(s: { fr: ManualFrameInfo[]; framesAt: FrameAt[]; ast: ReturnType<typeof parseCode> }, target: { source: string }, plan: Extract<CallPlan, { ok: true }>, decoded: DecodedSpan[]): Promise<string | null> {
    const f = keptIn(s.ast, target.source, { start: plan.start, end: plan.end }, decoded);
    if (!f) return null;
    const at = s.framesAt.find((x) => x.offset !== null && offsetDirectlyIn(s.ast as any, f.fn.start, f.fn.end, x.offset)), frame = at && s.fr.find((x) => x.index === at.index);
    if (!frame || (at.offset as number) < plan.end) return null;
    const v = await readJson(frame, f.read);
    return 'json' in v ? v.json : null;
  }
  /** 只读调用拿不到结果的：它返回的是不是 Promise（代码里等着它，或者它是 async 函数）；是的话，这次 await 得到的从哪读 */
  async function promiseResult(s: { fr: ManualFrameInfo[]; framesAt: FrameAt[]; ast: ReturnType<typeof parseCode> }, target: { source: string }, plan: Extract<CallPlan, { ok: true }>, decoded: DecodedSpan[], called?: { callee: string; args: number[] }): Promise<PromiseResult | null> {
    const r = planFinish(s.ast, target.source, { start: plan.start, end: plan.end, ...(called ? { given: called.args } : {}) }, decoded), callee = called?.callee ?? r.callee;
    if (!(r.ok ? r.plan.awaited : r.awaited)) {
      const frame = s.fr.find((f) => f.index === plan.frameIndex);
      const kind = frame && callee && (await readJson(frame, 'Object.prototype.toString.call(' + callee + ')'));
      if (!kind || !('json' in kind) || kind.json !== '"[object AsyncFunction]"') return null;
    }
    if (!r.ok) return { at: 'no', reason: r.reason };
    const f = r.plan, part: ResultPart = { path: f.path, ...(f.keys ? { keys: f.keys } : {}), parsed: f.parsed };
    const at = s.framesAt.find((x) => x.offset !== null && offsetDirectlyIn(s.ast as any, f.fn.start, f.fn.end, x.offset)), frame = at && s.fr.find((x) => x.index === at.index), sc = frame && ctx.getScript(frame.scriptId);
    if (!at || !frame || !sc || typeof sc.source !== 'string') return { at: 'no', reason: '断点没有停在调用它的那个函数里' };
    const offset = at.offset as number;
    if (f.done && offset >= f.done.from && offset < f.done.to && f.read !== null) {
      const v = await readJson(frame, f.read);
      if (!('json' in v)) return { at: 'no', reason: '断点停在这一句后面，存它结果的变量读不出来：' + v.reason };
      for (const e of f.instead) { const x = await readJson(frame, e); if ('json' in x && x.json === v.json) return { at: 'no', reason: '读到的和代码里写的备用值一样：它这次的结果可能是空的' }; }
      // 参数都是这次执行自己的变量、又不是对象的，调用以后没有变过
      const plain = !f.loose && f.proof && (await readJson(frame, '[' + f.own.map(({ name }) => name + ' === null || !/^(object|function)$/.test(typeof ' + name + ')').join(', ') + '].every(Boolean)'));
      return { at: 'ready', json: v.json, doubt: plain && 'json' in plain && plain.json === 'true' ? '' : f.loose || '断点停在这一句后面，它的参数可能已经变过', part };
    }
    if (offset > f.call.end) return { at: 'no', reason: '断点停的位置已经过了这一句：把断点下在这一句上，停下后再点' };
    const inputs: FinishSpec['inputs'] = [];
    for (const i of f.inputs) {
      const v = await readJson(frame, i.expression);
      if ('json' in v) inputs.push({ expr: pageJsonExpression(i.expression), want: v.json });
    }
    return {
      at: 'wait', part,
      ticket: {
        pauseId: frame.pauseId,
        spec: {
          ...finishPlaces(f, offset, (o) => placeIn(sc, o)),
          scriptId: sc.scriptId, frame: frame.callFrameId, callers: callersOf(s.fr, s.fr.indexOf(frame) + 1), inputs, json: JSON_OF_THIS, timeoutMs: FINISH_TIMEOUT_MS,
        },
      },
    };
  }
  /** 原文偏移 → 调试器的位置（scriptPos、offsetIn 反过来） */
  function placeIn(sc: DiscoveredScript, offset: number): CdpPosition {
    const starts = cachedLineStarts(sc.scriptId + ':' + sc.source!.length, sc.source!);
    let lo = 0, hi = starts.length - 1;
    while (lo < hi) { const m = (lo + hi + 1) >> 1; if (starts[m] <= offset) lo = m; else hi = m - 1; }
    return { lineNumber: lo + (sc.startLine ?? 0), columnNumber: offset - starts[lo] + (lo === 0 ? sc.startColumn ?? 0 : 0) };
  }

  let finishing: { id: number; end: (o: any) => void } | null = null;
  let finishSeq = 0;
  function endFinishing(outcome: FinishOutcome | WatchOutcome, id = finishing?.id): void {
    if (!finishing || finishing.id !== id) return;
    const f = finishing;
    finishing = null;
    f.end(outcome);
  }
  const finishCall = (ticket: FinishTicket): Promise<FinishOutcome> => askBackground('manual-capture-finish-call', { pauseId: ticket.pauseId }, ticket.spec);
  const watchCall = (spec: Omit<WatchSpec, 'id' | 'json' | 'timeoutMs'>): Promise<WatchOutcome> => askBackground('manual-capture-watch-call', {}, { ...spec, json: JSON_OF_THIS, timeoutMs: WATCH_TIMEOUT_MS });
  /** 请后台下临时断点、让页面继续；它的结果随后以 call-finished 事件来 */
  async function askBackground<T extends FinishOutcome | WatchOutcome>(type: 'manual-capture-finish-call' | 'manual-capture-watch-call', more: object, spec: object): Promise<T> {
    endFinishing({ status: 'gone', reason: '又点了一次' });
    const id = ++finishSeq, port = ctx.getPort();
    const answer = new Promise<T>((end) => { finishing = { id, end }; });
    // 和后台的连接断了（后台重新启动）：它下的断点也没有了，不会再有结果
    const watch = window.setInterval(() => { if (ctx.getPort() !== port) endFinishing({ status: 'gone', reason: '和后台的连接断开了' }, id); }, 1000);
    try {
      const r = await request({ type, ...more, spec: { ...spec, id } }, type + '-response');
      if (!r?.data?.ok) endFinishing({ status: 'gone', reason: r?.data?.reason ?? 'Background 没有返回结果' }, id);
    } catch (e: any) {
      endFinishing({ status: 'gone', reason: errText(e) }, id);
    }
    try { return await answer; } finally { window.clearInterval(watch); }
  }
  function cancelFinish(): void {
    if (!finishing) return;
    try { ctx.getPort()?.postMessage({ type: 'manual-capture-finish-cancel', tabId: ctx.tabId, id: finishing.id }); } catch { /* 连接断了：后台的断点也没有了 */ }
    endFinishing({ status: 'gone', reason: '已经取消了' });
  }

  /** followCall 找到的：expression 是执行的那个函数的写法，r 是在 frame 里读到的它；passed：它是当参数传进来的，直接调用的 null；args：传给它的依次是这次调用的第几个参数；hops：隔着几层代理函数 */
  interface Followed { frame: ManualFrameInfo; expression: string; r: Awaited<ReturnType<typeof evalInFrame>>; passed: SourcePiece | null; args: number[]; hops: number }
  /**
   * 这次调用真正执行的是哪个函数。只读。
   * 2026-12-24 用户（mashangpa 第 8 题，右栏里的 btoa(time)）：原文是 O["VQUpZ"](btoa, t)，O.VQUpZ 是混淆器的代理函数 function (f, a) { return f(a); }。
   * 读页面里现在的那个函数，只是原样转发的就往里看（可以套几层），看到选中的那个参数、或者不再转发的函数为止。选中的参数不是被这样调用的（回调、多做了别的）null
   */
  async function followCall(s: { fr: ManualFrameInfo[]; framesAt: FrameAt[]; ast: ReturnType<typeof parseCode> }, target: { url: string; source: string }, call: CallAt, decoded: DecodedSpan[]): Promise<Followed | null> {
    const wanted = typeof call.picked === 'number' ? call.args[call.picked] : null;
    let at: { start: number; end: number } = call.callee, passed: SourcePiece | null = null, args = call.args.map((_, i) => i);
    for (let hops = 0; hops < 8; hops++) {
      const p = planSelectionEval(s.ast, target.source, pieceRequest(target.source, at), s.framesAt, decoded), frame = p.ok ? s.fr.find((f) => f.index === p.frameIndex) : undefined;
      if (!p.ok || !frame) return null;
      const r = await evalInFrame(frame, p.expression), loc = r.functionLocation;
      if (!r.success) return null;
      const f: ReturnType<typeof forwardOf> = passed && passed === wanted ? null : loc && !loc.viaBind ? forwardOf(r.functionSource ?? '') : null;
      if (!f) return wanted && passed !== wanted || (!passed && at !== call.callee) ? null : { frame, expression: p.expression, r, passed, args, hops };
      if (f.args.some((i) => i >= args.length)) return null;
      const given = args;
      if (typeof f.callee === 'number') {
        if (f.callee >= given.length) return null;
        at = passed = call.args[given[f.callee]];
      } else {
        // 代理套着代理：里层那个写在这个函数的代码里，要在原文里找到它
        const sc = ctx.getScript(loc!.scriptId), text = r.functionSource!;
        if (!sc || sc.url !== target.url || sc.source !== target.source) return null;
        const o = offsetIn(sc.scriptId + ':' + sc.source.length, sc.source, scriptPos({ location: loc! }, sc)), from = o < 0 ? -1 : sc.source.lastIndexOf(text, o);
        if (from < 0 || o >= from + text.length) return null;
        at = { start: from + f.callee.start, end: from + f.callee.end };
        passed = null;
      }
      args = f.args.map((i) => given[i]);
    }
    return null;
  }
  /** 同名的不一定是同一个（CSS.escape 和 escape）：在页面里看它是不是那个标准函数 */
  async function standardIn(frame: ManualFrameInfo, expr: string, name: string): Promise<string | null> {
    const paths = standardsNamed(name), same = paths.length ? await readJson(frame, sameFunctionExpression(expr, paths)) : null;
    return standardOf(name, paths, same && 'json' in same ? JSON.parse(same.json) : null);
  }
  /** 这次调用执行的是浏览器自带的函数（V8 给的说明是 [native code]，没有 [[FunctionLocation]]）时，是哪一个；不是自带的 null */
  async function nativeTarget(s: { fr: ManualFrameInfo[]; framesAt: FrameAt[]; ast: ReturnType<typeof parseCode> }, target: { url: string; source: string }, call: CallAt, decoded: DecodedSpan[]): Promise<(Followed & { fn: NativeFn }) | null> {
    const to = await followCall(s, target, call, decoded), name = to && !to.r.functionLocation ? nativeName(to.r.functionSource) : null;
    if (!to || name === null) return null;
    const standard = await standardIn(to.frame, to.expression, name);
    // 对象的方法经过转发就没有了 this，写成 a.b(x) 和页面里的不是一回事
    return to.passed?.object && standard === null ? null : { ...to, fn: { name, standard } };
  }

  async function evaluateSelection(target: { url: string; source: string; scriptId?: string }, req: SelectionRequest, decoded: DecodedSpan[]): Promise<{ ok: boolean; text: string; frame?: string; functionLocation?: { scriptId: string; lineNumber: number; columnNumber: number; viaBind?: boolean }; functionSource?: string; nativeCall?: NativeFn } | null> {
    const s = await selectionScope(target);
    if (!s) return null;
    if ('reason' in s) return { ok: false, text: s.reason };
    const { fr, framesAt, ast } = s;
    req = wholePiece(ast, target.source, req);
    const plan = planSelectionEval(ast, target.source, req, framesAt, decoded);
    if (!plan.ok) return { ok: false, text: plan.reason };
    const frame = fr.find((f) => f.index === plan.frameIndex);
    if (!frame) return null;
    const where = '帧 #' + frame.index + ' ' + (frame.functionName || '(匿名函数)');
    // 2026-12-02 用户：悬停时对象显示完整、不用省略号（full：按对象自己的属性拼出完整写法）
    const r = await evalInFrame(frame, plan.expression, true);
    // 2026-12-24 用户：悬停选中浏览器自带函数的调用（btoa(time)，或者里面的 btoa）时也要「复现代码」
    const maybe = r.functionLocation ? false : (r.success && nativeName(r.functionSource) !== null) || /\)[\s;,]*$/.test(req.text);
    const call = maybe ? callAt(ast, target.source, req, decoded) : null, nativeFn = call && await nativeTarget(s, target, call, decoded), own = nativeFn ? { nativeCall: nativeFn.fn } : {};
    // 函数：带上定义位置，面板给出「跳到定义」
    if (r.success) return { ok: true, text: r.result?.full ?? fmt(r.result), frame: where, ...(r.functionLocation ? { functionLocation: r.functionLocation } : {}), ...(r.functionSource ? { functionSource: r.functionSource } : {}), ...own };
    if (r.sideEffectBlocked) return { ok: false, text: '这段代码可能有副作用，V8 拒绝了只读求值（插件不会为了看值去执行有副作用的代码）', frame: where, ...own };
    if ((r as any).stalePause) return { ok: false, text: '暂停已经变了，请重新选中' };
    return { ok: false, text: '求值出错：' + (r.error ?? '未知错误'), frame: where, ...own };
  }

  function onPaused(info: DebuggerPausedInfo): void {
    pauseGen++;
    paused = true;
    ctx.analysing?.(true);
    renderState();
    setInfo('收到暂停（' + info.reason + '），正在读取调用栈…');
    // 先把值和分支显示出来，再做整轮分析：分析一开始要列全部调用点，第一次停在一个脚本里要占主线程 0.7 秒
    void showPauseEarly(pauseGen).catch(() => undefined).then(() => drive());
  }

  /** 不下断点就解码过的脚本（脚本编号 + 源码长度）；页面刷新后清空 */
  const globalDone = new Set<string>();
  let globalTask: Promise<void> | null = null;
  /** 没有暂停时最多在页面里直接求值几个调用（作为核对沙箱的运行时值） */
  const GLOBAL_SAMPLE = 8;

  /** 排着或正在做的脚本（同一个脚本只排一次） */
  const globalQueued = new Map<string, Promise<void>>();

  /**
   * 2026-12-06 nhsa：点字段时，调用栈上的脚本也要不下断点解码（字段名在原文里是编码的），要等它做完。
   * 原来正在做另一个脚本时这次直接不做；现在排在它后面，返回做完的时候
   */
  function decodeWithoutPause(scriptId: string): Promise<void> {
    if (paused) return Promise.resolve();
    const queued = globalQueued.get(scriptId);
    if (queued) return queued;
    const before = globalTask;
    const mine: Promise<void> = (async () => {
      if (before) await before;
      if (paused) return;
      try { await runWithoutPause(scriptId); } catch (e: any) { ctx.log('warn', '不下断点解码出错：' + errText(e)); }
    })().finally(() => {
      globalQueued.delete(scriptId);
      if (globalTask === mine) globalTask = null;
      // 这一轮做完了：等着这个 Worker 让出内存的活可以开始了
      if (!globalTask) panelBudget.poke();
    });
    globalQueued.set(scriptId, mine);
    globalTask = mine;
    return mine;
  }

  /**
   * 2026-12-02（接「不下断点也能解码」）：解码函数声明在经典脚本的顶层时，它和字符串数组就是页面的全局函数，不用暂停也读得到。
   * 在脚本所在的执行上下文里只读求值（Runtime.evaluate，throwOnSideEffect 固定为 true，也不会停在断点上）：
   *   1. 先在页面里直接求值几个业务调用（解码函数不写缓存的能求出来，作为运行时值）；
   *   2. 交给与断点相同的沙箱步骤：探解码函数的绑定指纹（与静态分析的是同一个函数），核对运行时值或字符串数组摘要，补出全部调用；
   *   3. 应用到右栏。
   * 解码函数在闭包里（全局读不到，切不出顶层的沙箱程序）、模块脚本、页面正暂停时不走这里，仍按断点流程。
   */
  async function runWithoutPause(scriptId: string): Promise<void> {
    if (paused || !ctx.sandboxDecode || (autoBox && !autoBox.checked)) return;
    const script = ctx.getScript(scriptId);
    if (!script || typeof script.source !== 'string' || ctx.isRetired(scriptId) || typeof script.executionContextId !== 'number') return;
    const res = script.discoveryResult as DiscoveryResult | undefined;
    if (!res || !res.analyzed) return; // 分析完成时（面板转来 onScriptAnalyzed 之后）再来
    const key = scriptId + ':' + script.source.length;
    if (globalDone.has(key)) return;
    globalDone.add(key);
    const min = ctx.getMinConfidence();
    const cands = res.candidates.filter((c) => !!c.name && (c.confidence === 'high' || (min === 'medium' && c.confidence === 'medium')));
    if (cands.length === 0) return;
    const vs: ValidationScript = { scriptId: script.scriptId, source: script.source, url: script.url, startLine: script.startLine, startColumn: script.startColumn };
    // 解析结果用到时再取（规划在 Worker 里算时主线程不用先解析一遍）
    const getAst = (): ReturnType<typeof parseCode> => astOf(script);
    const frame: GlobalFrame = { index: -1, pauseId: -1, callFrameId: '', functionName: '', scriptId, scriptUrl: script.url, location: { lineNumber: 0, columnNumber: 0 }, scopeTypes: [], contextId: script.executionContextId };
    const waiting: CallSiteChoice[] = [];
    const notTop: string[] = [];
    // 2026-12-08 birdreport：在顶层、但切出的代码引用了页面环境（或有 eval、with），原来也算进 notTop，日志说成「不在脚本顶层」
    const needsPage: string[] = [];
    const seen = new Set<string>();
    // ES module：顶层的名字不在全局上。用模块顶层、从不重新赋值的函数找到模块作用域，在那里求值（沙箱计划给出这些函数）
    let inModule = false;
    for (const cand of cands) {
      await yieldToUi();
      if (paused) return;
      // 只处理顶层的解码函数：能切出顶层的沙箱程序（字符串数组、旋转代码也在顶层），全局读得到
      const pk0 = 'top|' + key + ':' + cand.name;
      if (!sandboxPlans.has(pk0)) {
        const planNow = await planSandboxOffThread(script.source, cand.name as string);
        if (paused) return;
        if (!sandboxPlans.has(pk0)) sandboxPlans.set(pk0, planNow);
      }
      const top = sandboxPlans.get(pk0)!;
      if (!top.ok) {
        if (top.code === 'parse-failed') return; // 脚本解析不了：和原来一样不做
        if (top.code === 'not-top-level') notTop.push(cand.name as string);
        else needsPage.push('解码函数 ' + cand.name + ' 不下断点解不了：' + top.message + '。在 Sources 里下断点，可以读到页面这次算出的值');
        continue;
      }
      if (top.module) {
        inModule = true;
        if (!frame.moduleAnchors && top.scopeAnchors?.length) frame.moduleAnchors = closureTargetsOf(script as DiscoveredScript & { source: string }, top.scopeAnchors.map((a, i) => ({ key: 'm' + i, ...a })));
        if (!frame.moduleAnchors) { notTop.push(cand.name as string); continue; }
      }
      let cached: Awaited<ReturnType<typeof sitesOfOffThread>>;
      try { cached = await sitesOfOffThread(script, cand, getAst, vs); } catch { return; }
      if (paused) return;
      if (!cached.entry) continue;
      const setup = (start: number): boolean => top.statements.some((st) => start >= st.start && start < st.end);
      for (const cs of cached.sites) {
        const k = cs.call.lineNumber + ':' + cs.call.columnNumber;
        if (seen.has(k)) continue;
        seen.add(k);
        waiting.push({ cand, entry: cached.entry, call: cs.call, callText: cs.callText, rank: setup(cs.start) ? 1 : 2, start: cs.start, label: cs.callText.slice(0, 80) });
      }
    }
    if (waiting.length === 0) {
      if (notTop.length) ctx.log('info', '解码函数 ' + notTop.join('、') + ' 不在脚本顶层（全局读不到）：要在 Sources 里下断点才能解码');
      for (const l of needsPage) ctx.log('info', l);
      return;
    }
    const where = inModule ? '解码函数在模块脚本的顶层，在页面里按模块里的函数找到模块作用域' : '解码函数在脚本顶层';
    setResult('没有断点：' + where + '，正在页面里只读核对（不暂停页面）…');
    // 1. 几个业务调用在页面里直接求值（rank 2 = 不在解码代码本身里），同样的实参只试一次；被拒（解码函数会写缓存）就不再试这个解码函数
    const sampleLines: string[] = [];
    const blockedRoots = new Set<string>();
    const tried = new Set<string>();
    let sampled = 0;
    for (const c of waiting) {
      if (sampled >= GLOBAL_SAMPLE || paused) break;
      if (c.rank !== 2 || blockedRoots.has(c.cand.name as string) || tried.has(c.callText)) continue;
      tried.add(c.callText);
      // 2026-12-06 nhsa：规划要解析、遍历整个脚本（3.4 MB 的 app.js 一次 2.7 秒），在 Worker 里做；Worker 用不了才在这里做
      const planned = await offThread<ReturnType<typeof planManualCapture>>({ op: 'manual-plan', script: vs, entry: c.entry, name: c.cand.name, call: c.call });
      if (paused) return;
      const r = await evalChoice(frame, script, c, undefined, planned && typeof planned === 'object' && typeof (planned as any).ok === 'boolean' ? planned : undefined);
      sampled++;
      if (r.blocked) blockedRoots.add(c.cand.name as string);
      else sampleLines.push(r.line);
    }
    if (paused) return; // 停在了断点上：交给断点流程（已取得的值在记录里，随它一起应用）
    // 2. 与断点相同的沙箱步骤
    const perPause = new Map<string, any>();
    const trusted = new Map<string, SandboxProgramOk>();
    const sb = await sandboxFill(frame, script, waiting, perPause, trusted);
    if (paused) return;
    const okSamples = sampleLines.filter((l) => l.startsWith('✅')).length;
    const lines = ['没有断点：' + where + '，在页面里只读核对（不暂停页面，求值同样禁止副作用）。', ...(okSamples ? ['页面里直接求出 ' + okSamples + ' 个值作为核对样本' + (blockedRoots.size ? '（' + [...blockedRoots].join('、') + ' 调用时会写缓存，页面拒绝求值）' : '')] : blockedRoots.size ? ['在页面里直接求值被拒绝（' + [...blockedRoots].join('、') + ' 调用时会写缓存），改用字符串数组核对'] : []), ...sb.lines];
    if (notTop.length) lines.push('解码函数 ' + notTop.join('、') + ' 不在脚本顶层：要在 Sources 里下断点才能解码它的调用');
    lines.push(...needsPage);
    // 页面全局变量（Gas = "headers"……）：在脚本的执行上下文里只读地读出值，和解码值一起应用（名字在 Worker 里算）
    // 页面全局变量只在全局上读（模块作用域里的名字不是全局变量）
    await readPageGlobals({ ...frame, moduleAnchors: undefined }, script, null, []).catch(() => undefined);
    if (paused) return;
    // 3. 应用到右栏
    let applied = '';
    if ((sb.ok > 0 || okSamples > 0) && ctx.autoApply) applied = await ctx.autoApply(scriptId);
    if (paused) return;
    if (applied) lines.push('', '自动应用到右栏：', applied);
    setResult(lines.join(NL));
    ctx.log('info', '不下断点解码：' + (sb.ok + okSamples) + ' 个值' + (applied ? '，已应用到右栏' : ''));
  }

  function onScriptAnalyzed(scriptId: string): void {
    const w = waitingAnalysis;
    if (!w || w.scriptId !== scriptId) return;
    waitingAnalysis = null;
    // 已经继续运行或停到了别处：那次暂停作废，不补
    if (!paused || w.gen !== pauseGen) return;
    ctx.log('info', '脚本 ' + scriptId + ' 分析完成，补上当前断点的自动解码');
    doneGen = -1;
    rerunPending = true; // 正在跑这次暂停的分析时，drive 的循环结束前会再跑一轮
    // 停下时源码还没到的，值和分支也还没显示
    void showPauseEarly(pauseGen).catch(() => undefined).then(() => drive());
  }

  function onResumed(): void {
    waitingAnalysis = null;
    pauseGen++;
    ctx.clearPause?.();
    const was = paused || frames.length > 0;
    paused = false;
    frames = [];
    choices = [];
    renderState();
    void renderFrames();
    scopesEl!.hidden = true;
    scopesEl!.textContent = '';
    if (was) setInfo('执行已恢复，保存的调用栈已失效。');
  }

  function onPageReset(): void {
    globalDone.clear();
    table.clear();
    astCache.clear();
    siteCache.clear();
    endFinishing({ status: 'gone', reason: '页面刷新或跳转了' });
    onResumed();
  }

  function onRecord(record: ManualCaptureRecord): void {
    records.unshift(record);
    if (records.length > MAX_RECORDS_KEPT) records.length = MAX_RECORDS_KEPT;
    renderRecords();
  }

  btnRefresh.addEventListener('click', () => { void refresh(false); });
  btnScopes.addEventListener('click', () => { void showScopes(); });
  btnEval.addEventListener('click', () => { void evalSelected(); });
  btnEvalAll?.addEventListener('click', () => { void evalAll(); });
  frameSel.addEventListener('change', () => {
    scopesEl!.hidden = true;
    void renderCallSites();
  });
  function clearRecords(): void {
    table.clear();
    records.length = 0;
    cachePlans.clear();
    sandboxPlans.clear();
    renderRecords();
    setResult('');
    ctx.getPort()?.postMessage({ type: 'manual-capture-clear', tabId: ctx.tabId });
  }
  btnClear?.addEventListener('click', clearRecords);
  function rerun(): void {
    globalDone.clear();
    if (paused) { doneGen = -1; void drive(); }
  }

  renderState();
  updateControls();

  return {
    handleResponse,
    onPaused,
    onResumed,
    onPageReset,
    onRecord,
    getCaptures: () => Array.from(table.values()),
    onScriptAnalyzed,
    decodeWithoutPause,
    offThread,
    rerun,
    clearRecords,
    evaluateSelection,
    evaluateCall,
    live,
    liveTarget,
    readIn,
    finishCall,
    watchCall,
    cancelFinish,
    onCallFinished: (id, outcome) => endFinishing(outcome, id),
    exportProbe,
    checkHashVectors,
    checkAliasPairs,
    tryDecrypt,
    closureEval,
    responseBody: async (requestId: string, url: string) => {
      const r = await request({ type: 'network-response-body', requestId }, 'network-response-body-response');
      const d = r && r.data;
      if (d && d.success) return { body: String(d.body ?? ''), base64Encoded: !!d.base64Encoded, truncated: !!d.truncated };
      // 2026-12-03 实测：XHR 的返回内容要等 onload 等处理函数执行完，浏览器才交给调试器；停在这些处理函数里时取不到。
      // 这时调用栈上通常有一帧的 this 就是这个 XHR：只读地读它的 responseText（responseURL 要和这个请求一致）
      if (paused) {
        let fr = frames;
        if (fr.length === 0) {
          try { const q = await request({ type: 'manual-capture-get-frames' }, 'manual-capture-frames-response'); if (q && q.data && q.data.success) fr = q.data.frames as ManualFrameInfo[]; } catch { /* 读不到调用栈 */ }
        }
        for (const f of fr.slice(0, 16)) {
          const e = await evalInFrame(f, '(this instanceof XMLHttpRequest && this.responseURL === ' + JSON.stringify(url) + ') ? this.responseText : null', true);
          const v = e.success ? e.result : undefined;
          if (v && v.type === 'string') return { body: v.full ? (JSON.parse(v.full) as string) : String(v.value), base64Encoded: false, truncated: !!(v.truncated && !v.full), via: '浏览器还没交出（XHR 的处理函数没执行完），从暂停的帧 #' + f.index + ' 的 XHR 读的' };
        }
      }
      return { error: (d && d.error) || '后台没有返回结果' };
    },
    liveHtml: async () => {
      try {
        const r = await request({ type: 'manual-capture-page-html' }, 'manual-capture-page-html-response');
        const d = r && r.data;
        if (d && d.success && typeof d.html === 'string') return { url: String(d.url ?? ''), html: d.html };
        return { error: (d && d.error) || '后台没有返回结果' };
      } catch (e: any) {
        return { error: errText(e) };
      }
    },
    fullObject: async (objectId: string, pauseId: number): Promise<string | null> => {
      const r = await request({ type: 'manual-capture-full-object', objectId, pauseId }, 'manual-capture-full-object-response');
      const d = r && r.data;
      return d && d.success && typeof d.text === 'string' ? d.text : null;
    },
  };
}
