import type { VmTraceRow, ReaderParts } from '../../core/vm-trace-page.js';
import type { ChallengeRoundMeta } from '../../core/ruishu-round.js';
import type { LongText } from '../../core/long-text.js';
import type { ObservedRequest } from '../../core/observed-request.js';
import type { RoundSample } from '../../core/round-samples.js';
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
  /**
   * 2026-12-18（8e，match/1）：发这个请求以前页面停着的毫秒数：从发请求往回数页面自己跑的 3 秒，这中间停着的都算
   * （记录加密调用的断点、用户的断点、被跳过的 debugger、单步，谁停的都算；core/held-time.ts）。认时间那一步先从差里去掉它。没停过的没有这一项
   */
  held?: number;
  /** 2026-12-18（8e 实测 match/1）：发这个请求以前 20 秒里页面停着的各段，相对发出时刻的毫秒（负数），按先后平铺成 [起, 止, …]，最多 2000 段（core/held-time.ts stopsBefore）。没停过的没有这一项 */
  stops?: number[];
  frames: RequestFrame[];
  /** 2026-12-02 路线第 2 项：页面脚本设的请求头（Cookie 等浏览器加的不在这里） */
  headers?: { name: string; value: string }[];
  /** 请求正文（最多 32 KB）。二进制的正文（不是 UTF-8）每个字符就是一个字节（core/binary-payload.ts） */
  postData?: string;
  /** 2026-12-04：请求带上的 Cookie（不含 HttpOnly；requestWillBeSentExtraInfo 到了才有） */
  cookies?: { name: string; value: string }[];
  /** 2026-12-10 用户（右键复制成 Python / fetch 请求）：浏览器实际发出的请求头（requestWillBeSentExtraInfo：Accept-Language、Origin 这些发请求时还没有的也在）。Cookie 那一行不在这里 */
  sentHeaders?: { name: string; value: string }[];
  /** 2026-12-06 同花顺：返回是浏览器从缓存里拿的，这个请求没有发到服务器（没带 Cookie） */
  cached?: boolean;
  /** 正文超过上限被截断，或太大没有随事件给出 */
  postDataTruncated?: boolean;
  /** 2026-12-03 路线第 8 项：返回的状态码与类型（返回头到了才有） */
  status?: number;
  mimeType?: string;
  /** 2026-12-06：请求带上的 HttpOnly 的 Cookie 的名字（值不要；页面脚本读不到，服务器用 Set-Cookie 发的） */
  httpOnlyCookies?: string[];
  /** 2026-12-10（右键复制成 Python）：httpOnlyCookies 每一个在这次 Cookie 那一行里排第几（从 0 数），复制时按浏览器的先后排 */
  httpOnlyAt?: number[];
  /** 2026-12-06：谁发起的（script：页面脚本；parser：HTML 解析；other、preload…）。列表按类型筛选时 JSONP、打点算在 Fetch/XHR 里要看它 */
  initiatorType?: string;
  /** 这个请求是为哪个文档发的（文档的地址） */
  documentURL?: string;
  /** 2026-12-17：哪一次文档加载发的（文档请求自己的就是它这次加载的）。同一个地址打开几次，靠它分得开 */
  loaderId?: string;
  /** 2026-12-06 spa14：服务器重定向（301、302……）之后浏览器跟着发的这一次：重定向之前那一次的地址、重定向的状态码（同一个 requestId） */
  redirectFrom?: { url: string; status: number };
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
    // 风暴停不下来：后台没有再让页面继续，页面停着等用户（勾上 DevTools 的忽略匿名脚本后点继续）；released：那一次停顿被继续了
    | { kind: 'antidebug-hold'; count: number; seconds: number; recursion: boolean }
    | { kind: 'antidebug-released' }
    /** 2026-12-04：页面第一次在匿名脚本（Function、eval 生成）里执行 debugger。插件停一下就继续，只有 DevTools 也忽略匿名脚本才完全不停 */
    | { kind: 'antidebug-anonymous' }
    /** 2026-12-18：页面 seconds 秒内新建了 count 段很短的匿名脚本（反调试），插件停收了脚本通知（cdp-client.ts 的 stopScriptNotices），刷新、跳转后重新打开 */
    | { kind: 'script-flood'; count: number; seconds: number }
    | { kind: 'script-source'; scriptId: string; source: string | null; error?: string }
    | { kind: 'script-discovered'; script: DiscoveredScript }
    /** 2026-12-02 路线第 1 项：页面脚本发出的请求（XHR、fetch、JSONP、打点等）与发出时的调用栈（不含请求体） */
    | { kind: 'network-request'; request: NetworkRequestInfo }
    /** 2026-12-03 路线第 8 项：返回头到了（状态码与类型） */
    /** cached：2026-12-06 同花顺，浏览器从缓存里拿的（没有发到服务器，没带 Cookie） */
    | { kind: 'network-response'; requestId: string; status: number; mimeType: string; cached?: boolean }
    | { kind: 'network-set-cookie'; requestId: string; url: string; resourceType: string; documentURL: string; status: number; cookies: { name: string; httpOnly: boolean; expires?: number }[] }
    /**
     * 2026-12-06 华能电商（瑞数）：返回 412、202 的文档（挑战页）的 HTML，返回时就取下来（页面接着就重新打开，浏览器不再留它）。
     * 用户：「插件显示瑞数的地方没有从 412 响应 HTML 里提取挑战 JS 地址」
     */
    | { kind: 'network-document-html'; requestId: string; url: string; status: number; html: string; truncated?: boolean;
        /** 2026-12-17 用户（有瑞数的都要有「导出这一轮」）：HTML 里有瑞数的标志（r="m" 的外链脚本，加上 $_ts 或 r="m" 的内联脚本、meta），不管返回什么状态码 */
        river?: true;
        /** 2026-12-07 指令 B（导出这一轮）：配对用的 loaderId、返回头、Set-Cookie 的名字和值、请求时的 UA（只在返回 412 的、river 的上给） */
        round?: ChallengeRoundMeta;
        /** 2026-12-17：这一页直接返回 200，是前面一轮的第 2 段自己打开的：那次加载的 loaderId，和这次加载的发起方、发出的时间（www.189.cn：412 → 200 的壳页 → /web/） */
        prev?: { loaderId: string; requestedAt: number; initiatorType: string } }
    /** 2026-12-06 华能电商（瑞数）：挑战页加载的外链脚本（r="m" 的挑战 JS）的源码，返回完就取下来。用户要「复制源码」；页面接着就重新打开，之后取不到 */
    | { kind: 'network-challenge-script'; requestId: string; url: string; documentURL: string; status: number; source: string; truncated?: boolean;
        /** 2026-12-07 指令 B：加载它的文档的 loaderId（和挑战页的对上才算同一轮） */
        loaderId?: string }
    /**
     * 2026-12-09 用户（瑞数导出改成两段）：412 之后同一个框架里的下一次加载（第 2 段）。from 是 412 文档的 loaderId，loaderId 是这次加载的。
     * start：文档请求发出（linked：是 412 那一页自己发起的、没有用户手势、一分钟内；不是时 why）；doc：返回到了（200 的 HTML 收完才带 html 和返回头、Cookie）；
     * script：这次加载的外链脚本（pending：请求发出了还没取到；dropped：没取的原因）；request：这次加载里的请求，只有名字
     */
    | { kind: 'round-stage2-start'; from: string; loaderId: string; url: string; linked: boolean; why?: string; initiatorType: string; requestedAt: number }
    | { kind: 'round-stage2-doc'; from: string; loaderId: string; status: number; mimeType: string; html?: string; truncated?: boolean; meta?: ChallengeRoundMeta; why?: string;
        /** 返回到的地址（重定向之后最后那一个；start 里的是一开始请求的地址） */
        url?: string }
    | { kind: 'round-stage2-script'; from: string; loaderId: string; order: number; url: string; source?: string; dropped?: string; pending?: boolean }
    | { kind: 'round-stage2-request'; from: string; loaderId: string; request: ObservedRequest }
    /** 2026-12-17 用户（导出件补请求体、响应体原文）：这次加载里一个返回 JSON 的接口请求。收完一个交一个，先后看 order；值只在「导出这一轮」时写进 round.secret.json */
    | { kind: 'round-stage2-sample'; from: string; loaderId: string; sample: RoundSample }
    /**
     * 2026-12-17 用户（有瑞数的都要有「导出这一轮」）：不是 412 的瑞数页面自己加载的脚本（r="m" 的那个不在里面，走 network-challenge-script）、看到的请求名。
     * 第一次打开就返回 200 的只有这一段，业务脚本和接口请求都在这一页里。字段的意思同 round-stage2-*
     */
    | { kind: 'round-page-script'; loaderId: string; order: number; url: string; source?: string; dropped?: string; pending?: boolean }
    | { kind: 'round-page-request'; loaderId: string; request: ObservedRequest }
    | { kind: 'round-page-sample'; loaderId: string; sample: RoundSample }
    /** 2026-12-04：请求实际带上的 Cookie（Network.requestWillBeSentExtraInfo；HttpOnly 的不带：页面脚本读写不到） */
    | { kind: 'network-request-extra'; requestId: string; cookies: { name: string; value: string }[]; httpOnly?: string[]; headers?: { name: string; value: string }[]; httpOnlyAt?: number[] }
    /** 页面刷新、导航或调试器断开：旧 scriptId 全部失效（reason 以 page 开头表示页面换了文档） */
    | { kind: 'page-reset'; reason: string }
    | { kind: 'manual-capture'; record: ManualCaptureRecord }
    /** 2026-12-04 路线第 6 项：虚拟机记录的新记录（成批）、要面板给某个调用点的读法、记录结束 */
    | { kind: 'vm-trace-rows'; rows: VmTraceRow[] }
    | { kind: 'vm-trace-need-reader'; key: string; scriptId: string; lineNumber: number; columnNumber: number; label: string }
    | { kind: 'vm-trace-stopped'; reason: string; total: number; skipped: number }
    /** 2026-12-16 「复现代码」：等的那次调用有结果了（或者没等到） */
    | import('./finish-call.js').FinishEvent
    | { kind: 'call-finished'; id: number; outcome: import('./watch-call.js').WatchOutcome }
    /** 2026-12-05 记录加密调用：新记录到的调用（成批）、记录结束 */
    | { kind: 'call-record-rows'; rows: CallRecordRow[] }
    | { kind: 'call-record-stopped'; reason: string; total: number }
    | { kind: 'call-record-found'; point: number; found: CallRecordFound[]; tried: number }
    | { kind: 'call-record-muted'; point: number; why: 'hot' | 'nested' | 'dull' | 'deep' | 'heap' }
    /** 2026-12-14 《加密位置从值出发》：停在按写法挑出的函数入口时，往上找到的调用者（已经在它们的返回处下了断点；index 是新加的点的下标） */
    | { kind: 'call-record-climbed'; from: number; points: CallRecordClimbed[] }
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

/**
 * 2026-12-05 记录加密调用的计划（面板给后台）。每一项是面板在脚本里认出的一个加密函数（core/crypto-calls.ts）：
 * 后台按它的范围问 V8 入口和返回处在哪，各下一个断点（有地址的按地址下，刷新后仍有效）。
 * traced：不是认出的加密函数，是从「写这个字段的函数」往里追到的函数（页面自己写的算法也这样找到）：同样在入口、返回处读，
 * 第一次在它里面停下时把它调用的函数（resolve 里的表达式）只读地求出来，位置报给面板，面板决定要不要接着记录它们
 */
export interface CallRecordPoint {
  label: string;
  /**
   * helper / named：读这一帧的参数和返回值；core：算法内部的函数，只在入口读，往上多读几帧；
   * shape（2026-12-14 《加密位置从值出发》）：按代码写法挑出的做计算的函数（shape-candidates.ts）：停在入口时往上找调用者（call-recorder.ts 的 climb）
   */
  kind: 'helper' | 'named' | 'core' | 'traced' | 'shape';
  what: 'digest' | 'hmac' | 'cipher' | 'decipher' | 'sign' | 'modpow' | 'fn';
  scriptId: string;
  url?: string;
  /** 2026-12-15：没有地址的脚本（eval / new Function 生成的）的 CDP 哈希：按哈希下断点，同样的代码再 eval 一次也停得到 */
  hash?: string;
  /** 函数体开始、函数结束的位置（CDP 的行列；内联脚本相对整个文档） */
  start: { lineNumber: number; columnNumber: number };
  end: { lineNumber: number; columnNumber: number };
  /** 这个函数里调用的函数（表达式原文，只有读变量、读属性、不带参数的取值调用这几种写法） */
  resolve?: string[];
  /** 2026-12-10 第 4 步：写字段的函数。它执行期间页面调用的浏览器自带函数（sort、join、btoa、Date……）也记（见 call-recorder 的 PRIMS） */
  prims?: boolean;
  /**
   * 2026-12-18 lark：所在的脚本和这次请求没关系（不是写字段的函数所在的、不在请求的调用栈上、看字段时没看过）。用户正在按键、按鼠标、移鼠标、换焦点时
   * 它和猜的函数一样不停（见 call-recorder.ts 的 UNLESS_INPUT）：多半是安全、上报脚本在采集按键和鼠标
   */
  far?: boolean;
}
/** 往上找到的一个调用者：新加的点的下标、显示用的名字、停的位置（调用处）和 V8 给的函数位置 */
export interface CallRecordClimbed { index: number; label: string; scriptId: string; url: string; lineNumber: number; columnNumber: number; fn?: { scriptId: string; lineNumber: number; columnNumber: number } }
/** 在一个函数里求出来的、它调用的函数：表达式原文和 V8 给的函数位置（参数表开始的地方） */
export interface CallRecordFound { expr: string; scriptId: string; lineNumber: number; columnNumber: number }
/**
 * 2026-12-06 用户（华能电商 ec.chng.com.cn，瑞数）：「这个案例有JSVMP」「你看看插件能不能弄这个了」。URL 参数 kbfJdf1e、同名请求头、Cookie S6J51OuUjLieP
 * 都不是业务代码写的：页面把 XMLHttpRequest.prototype.open / send、fetch 换成了 eval 生成的脚本里的函数，在发出前加上；字段名也是运行时算的，在源码里找不到。
 * 看的是浏览器自带的那几个函数：页面调用它们时停下（Debugger.setBreakpointOnFunctionCall，条件里只用比较运算），记调用栈和各帧里的字符串——
 * 调用它的那一帧就是加上参数、设请求头、写 Cookie 的代码；往上找到收到的地址里还没有这个参数的那一帧，再往上就是业务代码
 */
export interface CallRecordWatch {
  /** btoa（2026-12-10 第 4 步）：页面把哪一串交给了浏览器自带的 btoa（定 Base64 的写法） */
  /**
   * subtle-*（2026-12-14 《加密位置从值出发》S5）：浏览器自带的 crypto.subtle 的 encrypt / sign / digest / importKey（只记 raw 格式的密钥）：读调用处的实参（算法参数、数据的字节、原始密钥）。
   * 2026-12-17 起也有 decrypt：收到的就是返回内容里那段密文的，调用它的那一行是解密位置
   */
  what: 'xhr-open' | 'fetch' | 'set-header' | 'cookie' | 'btoa' | 'subtle-encrypt' | 'subtle-decrypt' | 'subtle-sign' | 'subtle-digest' | 'subtle-import';
  /** set-header：只在这几个请求头名上停；cookie：只在写这几个 Cookie 时停 */
  names?: string[];
  /** 2026-12-18 lark：xhr-open / fetch：这次请求的路径。地址里有它的照样停；别的地址在用户正在用页面时不停（见 call-recorder.ts 的 USER_IDLE） */
  urls?: string[];
}
export interface CallRecordPlan { points: CallRecordPoint[]; maxRows: number; maxMs: number; watches?: CallRecordWatch[] }
export interface CallRecordFrame {
  functionName: string; scriptId: string; url: string; lineNumber: number; columnNumber: number;
  /** 这一帧的函数从哪里开始（V8 给的；同一段函数代码造出的几个函数位置相同） */
  fn?: { lineNumber: number; columnNumber: number };
}
/** 停在浏览器自带的函数上时，页面里这几个函数现在是不是页面自己的（换掉了的写出位置） */
export interface CallRecordHooked { name: string; scriptId: string; lineNumber: number; columnNumber: number }
/** 记录到的一个值：字符串，或一段字节（写成十六进制）。name：变量名（对象的属性写成 cfg.iv）；frame：第几帧读到的 */
/** big：h 是一个大整数（十六进制，高位在前），不是一段字节 */
export interface CallRecordValue {
  name: string;
  frame: number;
  s?: string;
  h?: string;
  big?: boolean;
  /** 函数自己这一帧的值：在局部变量（参数在前）里排第几 */
  at?: number;
  /** 2026-12-06 同花顺：停在浏览器自带的函数上时，调用处写的第几个实参（从 0 数；写 Cookie 的是等号右边，记 0）。name 是实参的原文 */
  arg?: number;
  /**
   * 2026-12-16：返回时才读的（记录中途加进来的函数，见 call-recorder.ts 的 LAZY_MIN_TEXT；进去时没停到的），是返回那一刻的值，不能说成传给它的。
   * own：函数自己的变量（看不出是不是参数的也算）；changed：参数、或者它里面的内容，函数里可能改过（原来的值看不到了，行上写着 partial）
   */
  local?: 'own' | 'changed';
  /** 同上：参数是对象、数组的，内容是返回时读的。函数自己没有改它；交给别的函数改了的，看不出来 */
  held?: true;
}
/** 2026-12-17：太长、没有记下原文的一个字符串：在哪个变量里，多少个字符，均匀取出的一些字符（long-text.ts）。别的字段同 CallRecordValue */
export interface CallRecordLong extends LongText { name: string; frame: number; at?: number; local?: 'own' | 'changed' }
/** 找拿着一段文本的调用：它的样子（long-text.ts）；hex：它解码后的字节开头的一段（十六进制），参数是字节的用它认 */
export interface CallRecordFind extends LongText { hex?: string }
export interface CallRecordRow {
  seq: number;
  /** 进入函数的时间（后台的 Date.now()） */
  time: number;
  point: number;
  /** 进入、返回的先后次序（同一次记录里所有调用排在一起）：a.in < b.in 且 b.out < a.out——b 是在 a 执行期间被调用的 */
  in?: number;
  out?: number;
  label: string;
  kind: string;
  what: string;
  /** 进入时的调用栈（第 0 帧是加密函数自己） */
  frames: CallRecordFrame[];
  args: CallRecordValue[];
  /** 太长、没有记在 args 里的字符串（各帧的） */
  longs?: CallRecordLong[];
  /** 读了前几帧的局部变量。停在浏览器自带的函数上、没读完暂停就结束了的是 0：哪一帧都不算读全了 */
  read?: number;
  /** kind prim（写字段的函数执行期间调用的浏览器自带函数）：在哪一次写字段的调用里（那一行的 seq）、调用处写了几个实参 */
  within?: number;
  argc?: number;
  ret?: { s?: string; h?: string; big?: boolean };
  /** 函数自己的参数里的数字、布尔值（原样的写法，如 16、false）；at：在参数里排第几。只用来把调用写给人看，不参与核对 */
  lits?: { name: string; text: string; at: number }[];
  /** 读这次调用用了多少毫秒（页面这段时间停着） */
  paused?: number;
  /** 返回值没记到的原因 */
  note?: string;
  /** 2026-12-16：函数自己的参数没有都记下的原因（进去时没停到的，返回时只读得出没改过的那几个；还没读完暂停就结束了的，kind 'native'、'prim'、'wasm' 的也有）。没列出来的不等于没有，拿列出来的几个重算不出也说明不了什么 */
  partial?: string;
  /**
   * 进去时没停到、返回时才记的，而且不会停在半路的（参数都没改过的，没有 partial）：in 是返回那一刻的，它里面的调用都排在它前面。面板照调用栈把 in 挪回去（panel.ts 的 settleIn）。
   * false：有 partial，但只是变量到返回时才读，in 就是进去时的。有 partial、没有这一项的会停在半路，in 说明不了什么
   */
  late?: boolean;
  /** 这个函数也是往上找到的调用者（见 CallRecordClimbed）：里面按写法挑的函数停下时，这一次正在执行 */
  up?: boolean;
  /**
   * 2026-12-16：这一次在进去和返回之间可能停在半路过（async 函数、生成器）：停着的时候页面在执行别的，in、out 之间的不都是在它里面调用的（看 under）。
   * async 函数返回时外面还有调用它的函数的，一次也没停过，没有这一项
   */
  waits?: 'async' | 'gen';
  /**
   * 2026-12-16：进去的时候，调用栈上那几个会停在半路的函数，各是开着的哪一次（那一行的 seq）。一项是一帧；写了几个的，分不清是其中哪一个；0 是没记着的一次（开始记录以前就进去、停在半路的也是）
   */
  under?: number[][];
  /** 2026-12-16：会停在半路的，进去时没停到：什么时候开始的不知道（开始记录以前就进去了，停在半路） */
  unseen?: true;
  /** 2026-12-16：返回的是 Promise，ret 是它的结果（await 它拿到的值） */
  awaited?: true;
  /** 停在浏览器自带的函数上（kind 'native'）：XMLHttpRequest 的方法、fetch 现在是谁（换掉了的才列） */
  hooked?: CallRecordHooked[];
  /** 停在浏览器自带的函数上时，条件里的名字（请求头名、Cookie 名）：只有一个时这次调用就是它的 */
  names?: string[];
  /**
   * WASM 导出函数返回时，模块内存里像密钥的可读片段（8～128 个字符；同一个模块发过的不再发）。2026-12-07 gdtv.cn：签名的 HMAC 密钥是
   * 模块解密后放在内存里的一个串，脚本里没有。面板核对加密方式时当候选密钥；只在面板内存里，不存盘
   */
  mem?: string[];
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
  /** 2026-12-10 用户（右键复制成 Python 请求）：这个地址现在会带上的 Cookie（含 HttpOnly 的值）。结果按 requestId 回（breakpoint-response） */
  | { type: 'network-get-cookies'; tabId: number; requestId: number; url: string }
  /** 2026-12-10 同上：正文超过 32 KB 时面板只存了前一部分，复制时要整个正文（netRequestId：浏览器的请求编号；requestId 是这次问答的编号） */
  | { type: 'network-get-post-data'; tabId: number; requestId: number; netRequestId: string }
  | { type: 'debugger-get-source'; tabId: number; scriptId: string; id?: number }
  | { type: 'debugger-get-status'; tabId: number }
  | { type: 'debugger-list-scripts'; tabId: number }
  | { type: 'manual-capture-get-records'; tabId: number }
  | { type: 'manual-capture-clear'; tabId: number }
  | { type: 'manual-capture-get-frames'; tabId: number }
  | { type: 'manual-capture-get-scopes'; tabId: number; frameIndex: number; pauseId?: number; expandObjects?: boolean }
  | { type: 'manual-capture-evaluate'; tabId: number; callFrameId?: string; frameIndex?: number; pauseId?: number; expression: string; full?: boolean }
  /** 2026-12-16 「复现代码」：让页面把停着的这一句走完，停在后一句读它 await 得到的结果（finish-call.ts）。结果是事件 call-finished；取消：对话框关了 */
  | { type: 'manual-capture-finish-call'; tabId: number; pauseId: number; spec: import('./finish-call.js').FinishSpec }
  /** 2026-12-25 「继续运行并核对」：让页面继续，读这个函数下一次被调用的参数和返回值（watch-call.ts）。结果、取消同上 */
  | { type: 'manual-capture-watch-call'; tabId: number; spec: import('./watch-call.js').WatchSpec }
  | { type: 'manual-capture-finish-cancel'; tabId: number; id: number }
  /** 2026-12-26 「复现代码」：从停着的帧里的一个函数对象出发，只读地看它的闭包、属性（live-read.ts） */
  | { type: 'manual-capture-live'; tabId: number; op: import('../../core/live-types.js').LiveOp }
  | { type: 'manual-capture-full-object'; tabId: number; objectId: string; pauseId: number }
  /** 2026-12-02 不下断点也能解码：在脚本所在的执行上下文里只读求值（不需要暂停） */
  | { type: 'manual-capture-evaluate-global'; tabId: number; contextId: number; expression: string; full?: boolean }
  /** 2026-12-06 不下断点也能解码（ES module）：按模块顶层的函数找到模块作用域，在那里只读求值（不需要暂停） */
  | { type: 'manual-capture-evaluate-module'; tabId: number; contextId: number; anchors: import('./manual-capture.js').ClosureTarget[]; expression: string; full?: boolean }
  /** 2026-12-05 按定义位置找到页面里活着的函数（含闭包里的），在它的闭包里只读求值（不需要暂停） */
  | { type: 'manual-capture-closure-eval'; tabId: number; contextId: number; targets: import('./manual-capture.js').ClosureTarget[]; evals: import('./manual-capture.js').ClosureEvalRequest[] }
  /** 2026-12-03 路线第 8 项：一个请求的返回内容（Network.getResponseBody） */
  | { type: 'network-response-body'; tabId: number; requestId: string }
  /** 2026-12-05 页面现在的 HTML（主文档，DOM.getOuterHTML）：页面 HTML 的原文读不到时用 */
  | { type: 'manual-capture-page-html'; tabId: number }
  | { type: 'manual-capture-read-cache'; tabId: number; frameIndex: number; pauseId?: number; fnExpression: string; cacheName: string; arrayName?: string; arrayIndex?: number }
  /** 2026-12-04 路线第 6 项：开始、停止虚拟机记录；回复某个调用点的读法 */
  | { type: 'vm-trace-start'; tabId: number; plan: VmTracePlan }
  | { type: 'vm-trace-stop'; tabId: number }
  | { type: 'vm-trace-reader'; tabId: number; key: string; reader: VmTraceReader }
  /** 2026-12-05 开始、停止记录加密调用 */
  | { type: 'call-record-start'; tabId: number; id?: number; plan: CallRecordPlan }
  | { type: 'call-record-add'; tabId: number; id: number; points: CallRecordPoint[] }
  /** 2026-12-17 用户（剑鱼标讯）：进去了还没返回的（async 函数返回时分不清是哪一次的也在里面）那些调用里，哪几次拿着这段文本 */
  | { type: 'call-record-open'; tabId: number; id: number; find: CallRecordFind }
  /** 2026-12-14 《加密位置从值出发》：往上找到的函数（point）调用的函数，面板从代码里列出来的表达式（后台在它下一次停下时求） */
  | { type: 'call-record-resolve'; tabId: number; point: number; resolve: string[] }
  | { type: 'call-record-stop'; tabId: number }
  /** 2026-12-06 同花顺：现在 XMLHttpRequest 的方法、fetch 是不是页面换上去的函数（定义位置），不用记录也能问 */
  | { type: 'call-record-hooks'; tabId: number; id: number }
  | { type: 'ping'; probe?: number };

/** Background → Panel 命令响应 */
export interface PanelCommandResponse {
  ok: boolean;
  error?: string;
  data?: any;
}
