/**
 * 2026-12-05 记录加密调用（后台，每个标签页一个）。用户：「我的老师说这个函数本质上是HMAC 算法」「我要所有的网站都能找到加密位置」。
 * 只看请求和代码定不了的值（密钥是调用时现算的、字段名也是算出来的），要看页面运行时把什么交给了加密函数、加密函数返回了什么。
 *
 * 用户在面板里点「记录加密调用」才设断点（2026-12-02 用户：「只响应用户自己下的断点」——这里的断点只在用户开启的这一次记录里存在），
 * 停止、时间到、条数到、面板关闭时全部撤掉。断点下在面板认出的加密函数（core/crypto-calls.ts 的 cryptoEntries）的入口和返回处：
 *   - 入口：读这一帧的参数（局部作用域里的字符串、字节），再往上读几帧的局部变量——算法内部的函数（含摘要常量的）消息在调用它的那几层手里；
 *     别的函数靠它看出消息、密钥是在哪一帧拼出来的（再往上的帧里没有这个值的那一层）；
 *   - 返回处：V8 在这一帧给出返回值。
 * 每次暂停读完立刻继续，暂停不交给面板。读值只用调试协议的只读接口（Runtime.getProperties 不执行页面代码；
 * 读字节用 Runtime.callFunctionOn，throwOnSideEffect 固定为 true），不改页面里的任何东西。
 * 有地址的脚本按地址下断点：页面刷新后 V8 在新加载的同一个脚本里重新放上，页面加载时发的请求也记得到。
 * 一个函数 2 秒里进了 40 多次（按块算的内部函数、循环里的散列）：撤掉它的断点，不让页面被拖慢。
 * 这 2 秒是页面自己运行的时间——读一次调用时页面停着的时间不算在里面（页面加载时调试通道忙，读一次要上百毫秒，按墙上的钟算永远不「频繁」）。
 * 算法内部的函数（含摘要常量的）是在别的已记录函数执行期间被调用的：外面那一层已经记了参数和返回值，它不用再记，连着 3 次这样就撤掉它的断点。
 * 你自己单步（DevTools「源代码」里）时走到这些断点上，也会被带着继续运行：要单步先停止记录。
 *
 * 页面自己写的算法（认不出加密函数）：面板给的是「写这个字段的函数」（kind: traced）。第一次在它里面停下时，把它调用的函数
 * （面板从代码里列出来的表达式）在这一帧里只读地求一遍（Debugger.evaluateOnCallFrame，throwOnSideEffect 固定为 true），
 * 读出各自的 [[FunctionLocation]] 报给面板；面板把它们也加进来记录（add），哪一个的返回值是请求里的值，就接着往它里面追。
 */
import type { CallRecordPlan, CallRecordPoint, CallRecordRow, CallRecordValue, CallRecordLong, CallRecordFind, CallRecordFrame, CallRecordFound, CallRecordWatch, CallRecordHooked, CallRecordClimbed } from './types.js';
import { longText, sameLong } from '../../core/long-text.js';
import { wasmBreakpoints, wasmModuleName, wasmFrameUrl, wasmParams, wasmStackTop, wasmMemory, wasmPauseAt, noHits, isWasmFrame, WasmLeftovers, WASM_RUNTIME, type WasmModuleFuncs } from './wasm-frames.js';

/**
 * 在页面里只读执行（this 是 WASM 模块的 WebAssembly.Memory）：从 start 起扫 len 个字节，连续的可见字符（不含空格）拆成像密钥的片段
 * （8～128 个字符），按引号、逗号、分号、括号、=、: 再拆一次（gdtv.cn 的密钥在一段解密出来的配置里：s="…"）。
 * 返回 { t: 片段（用 \u0000 连成一个字符串）, next: 下次从哪里扫（扫到头回到 0）}。一次最多 2000 个。
 * 2026-12-07 cf 复核（Chrome 155 实测）：原来一次扫前 32 MB，页面停 1～2.6 秒；凑满 2000 个就停，后面的永远扫不到；
 * 还调了 push、split、String.fromCharCode.apply——页面改写过这些方法时，「只读」的扫描会执行页面的代码。
 * 现在分段扫、记着扫到哪里；只用下标、比较、+=，不调用页面能换掉的方法（字符按下面这张表拼）。
 * cf 再复核：片段原来写进数组，页面在 Array.prototype 上定义 "0" 的 setter 时会被调用：改成连成一个字符串；
 * 一段的起点只有前一个字节也是可见字符时才是上一段没扫完的那一串（原来一串正好从分段边界开始时，每一圈都跳过它）。
 * 还剩：全局的 Uint8Array、Memory 的 buffer 取值器页面也能换掉（很少见）
 */
export const MEM_TOKENS = String.raw`function (start, len) {
  var u8 = new Uint8Array(this.buffer), n = u8.length;
  var CH = "!\"#$%&'()*+,-./0123456789:;<=>?@ABCDEFGHIJKLMNOPQRSTUVWXYZ[\\]^_\`abcdefghijklmnopqrstuvwxyz{|}~";
  var SP = new Uint8Array(128);
  SP[34] = SP[39] = SP[96] = SP[44] = SP[59] = SP[91] = SP[93] = SP[123] = SP[125] = SP[40] = SP[41] = SP[60] = SP[62] = SP[61] = SP[58] = 1;
  var t = '', count = 0, seen = {};
  function add(x) { var k = '\u0001' + x; if (seen[k] !== 1) { seen[k] = 1; t += (count ? '\u0000' : '') + x; count++; } }
  function str(a, b) { var x = ''; for (var k = a; k < b; k++) x += CH[u8[k] - 33]; return x; }
  function emit(a, b) {
    if (b - a < 8) return;
    if (b - a > 4096) b = a + 4096;
    if (b - a <= 128) add(str(a, b));
    for (var p = a, k = a; k <= b; k++) {
      if (k === b || SP[u8[k]] === 1) { if (k - p >= 8 && k - p <= 128 && !(p === a && k === b)) add(str(p, k)); p = k + 1; }
    }
  }
  if (!(start >= 0 && start < n)) start = 0;
  var end = start + len > n ? n : start + len, i = start, s = -1;
  if (i > 0 && u8[i - 1] > 32 && u8[i - 1] < 127) while (i < n && u8[i] > 32 && u8[i] < 127) i++;
  for (; i < end || (s >= 0 && i < n && i - s < 4096); i++) {
    var c = u8[i];
    if (c > 32 && c < 127) { if (s < 0) s = i; continue; }
    if (s >= 0) { emit(s, i); s = -1; if (count >= 2000) return { t: t, next: i }; }
  }
  if (s >= 0) emit(s, i);
  return { t: t, next: i >= n ? 0 : i };
}`;
/** 同一个模块隔多久才再读一次内存（一次页面加载里导出函数可能被调用几十次） */
const MEM_EVERY_MS = 1000;
/** 一次扫多少个字节（cf 实测：32 MB 大多是 0 时约 1 秒，4 MB 约 0.12 秒） */
const MEM_CHUNK = 4 * 1024 * 1024;
/** 一个模块一共最多发几个片段 */
const MEM_PER_MODULE = 30000;
import { assignedAt, asyncOnly, bareArrow, callArgsAt, codeFrom, calledOnce, comesBack, firstPlace, functionAt, lineStarts, mayAssign, movedTo, ownArguments, ownReturns, paramNames, paramsOf, pickReturns, placeAt, returnsFrom, sameFunction, scriptOffset, suspends, type OwnReturns, type ScriptText } from './call-site.js';

type Send = (method: string, params?: Record<string, unknown>) => Promise<any>;

export interface CallRecorderHooks {
  emit(ev: { kind: 'call-record-rows'; rows: CallRecordRow[] } | { kind: 'call-record-stopped'; reason: string; total: number }
    | { kind: 'call-record-found'; point: number; found: CallRecordFound[]; tried: number } | { kind: 'call-record-muted'; point: number; why: 'hot' | 'nested' | 'dull' | 'deep' | 'heap' }
    | { kind: 'call-record-climbed'; from: number; points: CallRecordClimbed[] }): void;
  /** 继续运行（resumed 事件不交给面板）。stop：要放行的是哪一次（暂停参数里的 obStop）；那一次已经不在了的不发，报错（见 cdp-client 的 stopNow） */
  quiet(method: 'Debugger.resume', stop?: number): Promise<void>;
  log(level: 'info' | 'warn', message: string): void;
  /** 2026-12-06 spa14：页面里的 WASM 模块和它们导出的函数（后台按调试器报的 WASM 脚本取的字节） */
  wasm?(): WasmModuleFuncs[];
  /** 2026-12-15：后台已经取好的脚本源码（还没取到给 null），这份脚本在文档里从哪一行、哪一列开始（写在网页里的脚本；单独的脚本是 0），CDP 给的内容的哈希，和它的地址 */
  script?(scriptId: string): { source: string | null; startLine: number; startColumn: number; hash?: string; url?: string; from?: { scriptId: string; lineNumber: number; columnNumber: number } } | null;
  /** 2026-12-16：现在这份文档里，这个地址的脚本（写在网页里的几段共用网页的地址），给编号 */
  scriptsAt?(url: string): string[];
}

/**
 * 2026-12-06 用户（spa14.scrape.center）：「接口地址：…/api/movie/?limit=10&offset=0&sign=598859561 插件没有分析出来，继续改进」。
 * sign 是 WASM 导出函数 encrypt(offset, 秒级时间戳) 的返回值，页面脚本里没有加密函数可记。记录加密调用时也在页面里 WASM 模块的
 * 导出函数（有返回值的，运行时的栈、分配内存那些不要）上下断点：入口读参数，出口（return、最后的 end）读表达式栈顶的返回值（wasm-frames.ts）。
 * 有地址的模块按地址下：刷新页面后 V8 在新加载的同一个模块里重新放上
 */
/** sid、col：下在哪个 WASM 脚本的哪个字节位置（刷新后调试器报不出这个断点的编号时按位置认，见 wasm-frames.ts 的 WasmLeftovers） */
interface WasmBp { fn: number; role: 'entry' | 'exit' | 'both'; byUrl: boolean; sid: string; col: number }
/** 最多记录几个 WASM 导出函数（名字像签名、加解密的排在前面）：大的模块导出几百个函数，一个个下断点要好几秒 */
const WASM_FNS_MAX = 160;
const WASM_SIGNER = /sign|encrypt|decrypt|crypt|hash|md5|sha|hmac|aes|sm[234]|token|encode|digest|nonce|cipher|key/i;
interface WasmFnRec { key: string; label: string; name: string; url: string; params: number; results: number; recent: number[]; muted: boolean }

interface Bp { point: number; role: 'entry' | 'return'; byUrl: boolean; /** 要停在哪里 */ at?: { lineNumber: number; columnNumber: number }; /** 下断点时给的是前一个字符（见 Late） */ early?: boolean; /** 下的时候放对了地方的那几份（脚本编号）；按编号下的就是那一份 */ in?: string[]; /** 停错了几次（见 wrongStop） */ wrong?: number; /** 撤掉又下回来时，有一份里没放对：以后加载的里面也说不准（见 putEntry） */ stray?: boolean; /** 只认一模一样的位置（见 setAt） */ exact?: boolean; /** 按地址下的：下的时候已经加载了的那几份脚本（编号） */ old?: string[]; /** 按地址下的入口：在哪几份脚本里停对过 */ right?: Set<string>; /** 往上找到的调用者多下的返回处（见 pickReturns 的 extra、moreReturns）：用不上的只撤它们（见 spare） */ extra?: boolean; /** 撤掉了、过一会儿还要下回来（见 entryOff） */ off?: boolean; /** 和别的点合用一个断点：它的编号（见 usesOf） */ via?: string }
/** 一帧的局部变量里记下的：现成的值，或者要读的对象（objects 里第几个） */
type LocalSlot = CallRecordValue[] | { obj: number; name: string; frame: number; pos: { at?: number } };
/** 要读的一个页面对象（CDP 的 RemoteObject 里用到的两项） */
interface ObjectRef { objectId: string; subtype?: string }
/** vars：读到的每个变量，是不是对象；longs：太长没有记原文的字符串 */
interface LocalScan { slots: LocalSlot[]; objects: ObjectRef[]; vars: Map<string, boolean>; longs: CallRecordLong[] }
/** 一条记录里拿来对的几样：值、数字和布尔、太长的字符串 */
type Values = Pick<CallRecordRow, 'args' | 'lits' | 'longs' | 'partial'>;
/**
 * 2026-12-15：返回处的断点怎么下（同一个地址的脚本，刷新后是新的一份，iframe 里又是一份）。
 *  - sure：每次执行都先经过入口那一处（见 firstPlace）的，等停在入口时再按这一份脚本里的位置下（returnsIn），没执行到的函数里不留用不上的断点
 *    （见 GROUP 后面的说明）。不一定经过的：开始时按地址（哈希）下好，V8 解析到新的一份时就放好，脚本加载时的调用也停得到
 *  - 按地址（url）、按哈希下的，V8 放进别的份时，拿原来停的地方后面的源码（去掉开头的空白）在附近找，找到的和原来不是同一处就挪过去：return x; 后面是
 *    空格、换行的（没有压缩过的脚本都是），挪到了下一条语句上。Chrome 159 实测：普通的 RSAEncrypt 刷新后 return h; 那一处停不到，还多记出没有返回值的「返回」。
 *    地址写成正则（urlRegex）的不挪（同一天实测，三处都在原位；400 个断点、1500 段脚本，页面总共多 0.3 秒）：后面是空白的用它。哈希没有这种写法，停在入口时
 *    再按位置补一份
 *  - 不带大括号的箭头函数（e => f(e)）：它返回的地方正好是它结束的地方，V8 找「包含这个位置的最里层函数」时不算它自己。外面那个函数在那里也能停的
 *    （function mk(){return e=>f(e)}、最后一个类字段），断点下到了外面那个函数里：外面的每次返回都停，箭头函数自己返回时停不到。给前一个字符的位置，V8
 *    找到的就是它自己，停下的还是返回处（early；Chrome 159 实测 28 种写法，刷新后也一样）。结尾又是一个这样的函数的（k => a ? b : x => f(x)），前一个
 *    字符在里面那个函数里，照它自己结束的地方下（见 endsInArrow）
 *  - 按地址下的返回处，在挪了位置、内容变了的那一份里多半不对（2026-12-16 5d 核对：入口 V8 找对了，返回处写成正则的不找，返回值都丢了）：停在入口时问 V8
 *    这个函数返回的地方，按编号下
 * entry、rets：计划时的入口、停在入口时要按位置下的返回处；ins：下过的脚本编号 → 下上了没有（asked：停在入口时下的）；entered：这份文档里进去过
 * （可能还没返回，不撤）；waits：async 函数、生成器，可能停在半路；early：返回处要给前一个字符的位置
 */
interface Late { entry: any; rets: any[]; ins: Map<string, { done: Promise<boolean>; asked: boolean }>; sure: boolean; entered: boolean; waits: boolean; early: boolean }
/**
 * 记录的函数在计划时的那一份源码里：text 源码，end 函数结束，fn 是 V8 给它的位置（见 functionAt；看不出来 -1）。sid、hash：那份脚本的编号（刷新后作废）、
 * CDP 给的内容的哈希。entry、rets：入口、返回处的位置；nth：入口是能停的地方里的第几个；early：返回处要给前一个字符的位置（见 Late）；body：函数体开始的位置；loop：入口那一处在循环里，一次执行可能停几次（见 again）；
 * waits、gen：会停在半路的（async 函数、生成器）、其中的生成器；back：停在半路以后接着执行还会经过入口（见 comesBack）
 */
interface Planned { text: ScriptText; end: number; fn: number; sid: string; hash: string; entry: number; nth: number; rets: number[]; early: boolean; body: number; loop: boolean; waits: boolean; gen: boolean; back: boolean; /** 同一个地址的别的脚本里也找得到它（见 noteOthers）；没看过的 undefined */ twin?: boolean }
/** 一次还没返回的调用：进去时调用栈有几帧、是哪个函数、调用它的那几层各停在哪里（从进去到返回都不变） */
/** gen：在第几次暂停里记下的（停在入口的才有） */
interface OpenCall { depth: number; fn: string; below: string; gen?: number }
/**
 * 开头就是循环的函数（入口每圈停一次）的一次执行。2026-12-16 5d、6d 在 Chrome 里核对出来的：停在入口上，要分清是又转了一圈，还是上一次抛了异常、同一处又调用了
 * 一次；原来看调用处写的实参来猜，参数是对象时分不出来，后一次的返回值配给了前一次。现在进去以后，在调用它的那一处（site）也下一个断点：再从那里调用时先停在
 * 那里，这时它那一帧已经不在调用栈里，就知道上一次结束了（见 loopsOver）。浏览器直接调用的（定时器、事件、then）没有这一处（见 mayBeOther）。row：记下的那一条，
 * 没有的是进去时没记。unknown：进去时没停到（不知道参数）。away：async 函数、生成器停在半路过（不在调用栈里了，以后还会接着执行）。turned：进去以后又停到过入口。
 * loose：盯着它的（调用处的断点、「执行完没有」）还没好，页面就先继续了（用户点了继续、到时先放行，见 rescue）
 */
interface LoopCall { index: number; at: OpenCall; site: any; row?: CallRecordRow; unknown?: boolean; away?: boolean; turned?: boolean; loose?: boolean }
/** 每个返回处都下（try { return a } catch { return b }、if (…) return a; return b：只下最后一个的话，从别处返回的调用记不到返回值） */
const capReturns = (locs: any[]): any[] => { const r = locs.filter((l) => l?.type === 'return'); return r.length > RETURNS_MAX ? [...r.slice(0, RETURNS_MAX - 1), r[r.length - 1]] : r; };
const placeKey = (l: any): string => (l?.scriptId ?? '') + ':' + (l?.lineNumber ?? 0) + ':' + (l?.columnNumber ?? 0);
const placeOf = (l: any): { scriptId: string; lineNumber: number; columnNumber: number } => ({ scriptId: String(l?.scriptId ?? ''), lineNumber: Number(l?.lineNumber ?? 0), columnNumber: Number(l?.columnNumber ?? 0) });
const samePlace = (a: any, b: any): boolean => a?.lineNumber === b?.lineNumber && (a?.columnNumber ?? 0) === (b?.columnNumber ?? 0);
/**
 * V8 说这段代码是谁排的（asyncStackTrace 的 description）：写着 Promise.then、catch、finally 的是它们调用的，刚进去。别的说明不了：定时器、事件的回调里排的微任务、打开异步调用栈
 * 以前就停下的 await，写的都是那个定时器、事件（2026-12-16 7b 在 Chrome 159 里测的；Node 里看不到）；停过以后接着执行的 async 函数写的是 await
 */
const isFresh = (by: any): boolean => /^Promise\.(?:then|catch|finally)$/.test(String(by ?? ''));
/** 调用栈上的一帧，照调用位置分不清是开着的哪一次（见 underOf）：rows 是可能的几条，at 是 under 里的第几项 */
interface CallerAsk { index: number; frame: any; rows: CallRecordRow[]; at: number; lost: boolean }
/** 调用栈第 from 帧起往外，每一层停在哪里（最近的 64 层；一共几层另外比） */
const callersOf = (stack: any[], from = 1): string => stack.slice(from, from + 64).map((f) => placeKey(f?.location)).join(' ');
/** 地址写成正则，只认它自己（见 Late） */
const exactUrl = (url: string): string => '^' + url.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&') + '$';
/** 往上找到的一个调用者，到最外层代码为止的每一层函数：开始、结束的位置，和外面那一层里正在执行的调用的位置。最外层代码自己：calls 是空的 */
interface Nest { key: string; scriptId: string; calls: { fn: any; end: any; call: any }[] }
/** 停住的一帧的函数在源码的哪里（见 headOf）；set：参数在里面会不会改（见 mayAssign）；ahead：停在各处时，往后还有没有 return 一个值的（见 returnsAhead） */
interface Head { text: ScriptText; src: string; fn: number; body: number; end: number; names: Set<string>; set: Map<string, boolean>; ahead: Map<number, Ahead | null> }
interface Ahead { text: ScriptText; own: OwnReturns; at: number; from: number; end: number; value: boolean }

/** 只接受当前脚本、当前调用者函数体内的位置。表达式箭头的隐式返回可以在末尾之后一列。 */
function callerLocations(look: Ahead, scriptId: string, locations: unknown): any[] {
  if (!Array.isArray(locations)) return [];
  return locations.filter((loc) => {
    if (!loc || (loc.scriptId != null && String(loc.scriptId) !== scriptId) || !Number.isInteger(loc.lineNumber)) return false;
    const offset = scriptOffset(look.text, loc);
    return offset >= look.from && offset <= look.end;
  });
}
/** 一帧里记下的字符串：arguments 里的（已经读好，或者要读的是 lists 里第几个），局部、块作用域里的字符串和要读的数组（lists 里第几个），按原来的先后 */
interface FrameScan { index: number; args: string[] | { list: number }; steps: ({ name: string; s: string } | { name: string; list: number })[]; lists: string[] }

const MAX_TEXT = 200_000;
/** 往上几帧的局部变量里的字符串只留短的（消息、密钥、它们的各段；整段的返回内容之类不要） */
const MAX_TEXT_UP = 20_000;
/** 比这长的不记原文，每一帧最多留几个的样子（见 CallRecordLong） */
const LONGS_MAX = 4;
const READ_FRAMES = 5;
/** 一个函数最多在几个返回处下断点 */
const RETURNS_MAX = 12;
/** 进了这么久还没返回的调用（抛了异常、返回处没设上断点）：不再等 */
const OPEN_MAX_MS = 5000;
const NESTED_HITS = 3;
/** 一次加密、解密调用里面最多记几次摘要调用（见 insideRecorded） */
const DIGESTS_IN_CIPHER = 4;
const HOT_WINDOW_MS = 2000;
/** 开头就是循环的函数，HOT_WINDOW_MS 里多停了这么多圈以后，进去了就先撤掉入口的断点（见 entryOff） */
const LOOP_ROUNDS = 16;
/** 入口撤着的时候，最多在几处调用它的地方下断点（见 entryOff） */
const SITES_MAX = 6;
/** 一处调用的地方停了这么多次，这份文档里不再在那里下：好些函数都从那里调用的（f.apply(this, arguments) 那种包装函数、regenerator 的 tryCatch），每次调用都停 */
const SITE_STOPS = 200;
/** 按地址下的断点在别处停错了这么多次，就不再靠它（见 wrongStop） */
const WRONG_HITS = 10;
const HOT_HITS = 40;
/** 往里追到的函数：进得多的是工具函数（取字符串、拼接），早点撤掉；只读它自己和调用它的那一帧 */
const HOT_HITS_TRACED = 16;
const READ_FRAMES_TRACED = 2;
const RESOLVE_MAX = 32;
/** 往里追到的函数连着这么多次返回的都不是字符串、数字、字节（取模块、取对象的工具函数）：不再记录它 */
const DULL_HITS = 8;
/**
 * 往上找到的调用者：连着 2 次返回的都不是字符串或字节就撤掉。2026-12-14 Bilibili 刷新时：往上找到的九十多个调用者大多是框架、上报代码
 * （中间件的 handler 返回 Promise、Vue 挂载里的函数），每个停满 8 次才撤，刷新后停的次数里它们占三分之二；停在 Vue 挂载里调用栈有一百七十多层，
 * 每停一次页面实际停的比后台读值的时间长得多。返回对象、Promise 的调用者本来就对不上值（值只看字符串和字节），调用栈停在按写法挑出的函数里时已经有了
 */
const DULL_HITS_CLIMBED = 2;
const POINTS_MAX = 400;
/** 2026-12-14 《加密位置从值出发》：停在按写法挑出的函数里时往上找几层调用者、一次记录里一共最多加几个（见 climb） */
const CLIMB_FRAMES = 8;
const CLIMB_MAX = 120;
/**
 * 2026-12-14 用户问「为什么点击记录加密调用插件自己调试的时间变长了，能不能缩短」（Bilibili 实测：开始记录后刷新，25 秒里停了 528 次、
 * 停着 17.5 秒）。记录中途加进来的函数（往上找到的调用者、往里追到的函数）多半是页面别处的代码：日志、上报、框架。原来每次都读变量——
 * 往上找到的每一层读一次、往里追到的进去时读两帧——一次几十毫秒，绝大多数返回的不是字符串或字节，读到的用不上。
 * 改成：进去时不读，只记先后；返回的是至少 LAZY_MIN_TEXT 个字符的字符串、或一段字节时，才读它这一帧的变量（这时参数和算出的中间值都在）。
 * 往上找到的调用者也要返回过这样的值，才求它调用的函数、往里追（原来第一次返回就求：日志代码里一个调用者一次能带进来三十多个函数）
 */
const LAZY_MIN_TEXT = 6;
/**
 * 这些函数返回、局部变量里的字节数组、数组超过这么长的不读（Bilibili 上报脚本的 protobuf 编码器每次返回几十 KB，读一次一两百毫秒）；
 * 也不读它们的 this（编码器、上报器自己，属性里是整段缓冲）。开始时给的函数（认出的加密函数、按写法挑出的）照旧读
 */
const LAZY_MAX_BYTES = 16384;
/** 读不出字符串、字节的返回值（不用再问一次后台） */
const NOT_BYTES = new Set(['promise', 'node', 'regexp', 'date', 'map', 'set', 'weakmap', 'weakset', 'iterator', 'generator', 'error', 'proxy', 'weakref']);
/**
 * 2026-12-14 DeepSeek 验收 G（Bilibili、网易云音乐：点到不确定的字段、自动开始记录后页面卡死）。按写法挑出的、往上找到的、往里追到的函数
 * 是猜的：猜中 Vue 的渲染函数时，停在里面（不经扩展、只用一个调试会话停下马上继续也一样），页面的一次更新再也做不完；读值慢的页面上，
 * 一次请求的加密里停十几回、每回几百毫秒，页面一直停着。按函数数次数、按两秒算频率都挡不住——每个函数只停几次，猜的函数多。
 * 改成看页面本身（见 watchStall）：停在猜的函数上以后，发一个只等页面「这段脚本执行完」的探测；探测发出 STALL_MS 还没答复、
 * 这期间又停了 STALL_PAUSES 次以上，页面卡在一段长脚本里、记录的断点在里面一再停下：这段时间里停了 STALL_POINT_HITS 次以上的猜的函数都撤掉
 */
// 2026-12-18 lark 真实页面：et_f 在一段 1.6 秒的执行里停了 147 次，三秒才撤赶不上。一秒：读值慢的页面上停 8 次就要半秒，再短会撤掉一次加密里正常停的几个
const STALL_MS = 1000;
const STALL_PAUSES = 8;
const STALL_POINT_HITS = 4;
/**
 * 探测用的表达式：一个已经完成的 Promise（async 函数给的是 V8 自带的 Promise，页面换掉 window.Promise 也调不到页面的函数）。
 * awaitPromise 时 V8 在微任务里才答复：页面正在执行的那段脚本没执行完，就一直不答复
 */
const PROBE_EXPR = '(async () => {})()';
/** 一个点在哪个脚本（见 SCRIPT_NOISE_TASKS）：有地址的按地址（刷新后、iframe 里的那一份算同一个），eval 出来的按哈希 */
const scriptKeyOf = (p: CallRecordPoint): string => p.url || (p.hash ? 'h:' + p.hash : 's:' + p.scriptId);
/** 写给人看的脚本名字 */
const scriptNameOf = (p: CallRecordPoint): string => (p.url ? p.url.split(/[?#]/)[0].split('/').pop() || p.url : 'eval 生成的脚本');
const GROUP = 'ob-recover-call-record';
/**
 * 2026-12-15 网易云音乐（用户：记录时刷新页面后卡十几秒，「怎么正确怎么来，要严谨」）：检查副作用的求值，每次都要把下了断点的函数全部重新改一遍
 * （见 OBJECTS_READER），函数越大、里面的断点越多越慢。接着电源、用它刷新后的脚本离线实测，每次求值 5.0～5.7 毫秒，没有断点时 0.36 毫秒；
 * 线上主页面和 iframe 各加载一份，再翻一倍。用不上的断点不留着，记到的不变：
 *  - 往上找到的调用者里，整份脚本包在里面的那几个函数最大（三个就占了四成），脚本加载时执行一次、以后再也不会进去：返回以后撤掉（见 dropOnce）
 *  - 开始记录时挑出的一百多个函数，刷新后真正执行到的不到两成：返回处的断点等停在它的入口时再下（见 Late）
 * 停在 XMLHttpRequest.open 这些函数上时，八帧的 arguments、四个方法、调用处的实参原来各求各的，一次停下求十几次：能合的合成一次（见 evalTogether、scanStrings）
 */
/**
 * 2026-12-15 DeepSeek 验收 H（网易云音乐：开始记录后页面一直停在 Paused in debugger）。记录造成的暂停一定要放行：
 * 停下以后 PAUSE_GUARD_MS 还没读完（读值、往上找调用者、求它调用的函数，哪一步卡住了），先让页面继续，这一次记到哪算哪；
 * 读值的队列也不等卡住的那一次（CHAIN_MAX_MS），后面的暂停照常读、照常放行
 */
const PAUSE_GUARD_MS = 2500;
const CHAIN_MAX_MS = PAUSE_GUARD_MS + 500;
/** 不再等读取以后，还等这一次收尾多久（见 bounded） */
const WRAP_UP_MS = 500;
/** 停下时在页面里只读求值的上限（毫秒）：调用处的实参里有页面函数的调用时，只读地（throwOnSideEffect）再算一遍会慢几十倍 */
const EVAL_TIMEOUT_MS = 300;
/** 停在 eval 那一处、设了「脚本开始执行前」的断点以后，这么久还没停下就撤掉（见 evalSites） */
const EVAL_WAIT_MS = 5000;
/** 跟进 eval 的情况最多往日志里写这么多行 */
const EVAL_LOGS = 12;
/** 开始时哪些函数跟进 eval，最多往日志里写这么多行 */
const ARM_LOGS = 3;
/**
 * 2026-12-15 DeepSeek 验收 H（携程：开始记录后 35 秒里停了 861 次，九成停在按写法挑出的 3 个函数上——广告轮播、上报脚本里做位运算的函数，
 * 页面开着就一直调用，每秒 4～15 次；三分钟停了将近四千次）。每停一次，开着的 DevTools 自己的调试会话都留下这一次各帧作用域的拷贝
 * （那个会话不发「继续」就不放；实测携程每停一次留四十到一百 KB），页面的堆三分钟涨到五百多兆；页面也一直一卡一卡的。
 * 原来的「两秒里四十多次」按页面自己运行的时间算，每秒十几次的赶不上。改成按墙上时间看一段：猜的函数（按写法挑出的、往上找到的、往里追到的）
 * NOISE_WINDOW_MS 里停了 NOISE_HITS 次以上就撤掉；记录的暂停这段时间里一共有 PAUSE_BUDGET 次以上时（刷新后页面启动的那一阵：
 * 各个脚本一个接一个地执行，每个脚本里同一种写法的函数各调用十几次），这段时间里停到 BUDGET_MIN_HITS 次的猜的函数都撤掉，一直停得这么密就每次停下都看。
 * 认出的加密函数、写字段的函数不按这条撤
 */
const NOISE_WINDOW_MS = 10_000;
const NOISE_HITS = 24;
const PAUSE_BUDGET = 150;
/** 按总次数撤的函数这段时间里至少停了几次（停得少的不撤：发一次请求时经过的那一串函数各停一两次） */
const BUDGET_MIN_HITS = 10;
/**
 * 2026-12-18 用户（lark.yuekeyun.com 登录页：开始记录后点登录，页面一直停着，/idp/loginAccountAndPwd 发不出去；「我要的是所有网站通用」）。
 * 页面上阿里的安全脚本（fireyejs.js、et_f.js、feilin）混淆过，里面几十个按写法挑出的函数（循环里异或、取字符编码），鼠标、键盘一动就调用；
 * 每个函数十秒里只停六到十三次，按函数数的几条（NOISE_HITS、BUDGET_MIN_HITS）一次只撤得掉一个：开始记录后移动鼠标、填表、点登录，页面停了近六百次、空了九秒。
 * 取过的源码留着（见 rawSource，原来每往上找到一批调用者都重新取一遍几百 KB 的源码）、加上这条以后，同样的操作停三百次，页面没有超过 0.4 秒的空档。
 * 真实页面上 et_f.js 是把鼠标数据攒起来一段执行里一起编码的（3 秒里 200 次停在 5 段执行里），不够这条的段数，按 SCRIPT_BATCH_TASKS 那条撤；
 * 这条管的是每个事件里都调用一回的写法（每下鼠标停十几次、分在几个脚本里）：一秒移几下鼠标就整组撤掉，不用一个个撤。
 * 按脚本看：SCRIPT_NOISE_MS 里同一个脚本里猜的函数停了 SCRIPT_NOISE_HITS 次以上，分在 SCRIPT_NOISE_TASKS 段以上不同的脚本执行里（鼠标、键盘事件，定时器，各是一段），
 * 停到的有 SCRIPT_NOISE_FNS 个以上，就是这个脚本一直在跑：停到的都撤掉，这个脚本记成停得密的，以后它里面猜的函数停一次就撤。
 * 一次请求里算加密是一段（或 await 隔开的几段）执行，停得再多也不按这条撤；用户连着点几次、页面加载时一连发十几个请求、每次调用一回签名函数的（几秒里十来段，每段停在签名函数和它的几层调用者上）也不撤。
 * 分段靠 watchStall 的探测：页面执行完一段脚本时它答复。
 * 写字段的函数所在的脚本不按这条撤（算法多半就在那里）；认出的加密函数、写字段的函数本来就不是猜的
 */
const SCRIPT_NOISE_MS = 3000;
const SCRIPT_NOISE_HITS = 60;
const SCRIPT_NOISE_TASKS = 20;
const SCRIPT_NOISE_FNS = 3;
/**
 * 另一种一直在跑的写法（真实 lark 页面的 et_f.js：3 秒里停 200 次，只分在 5 段执行里）：把鼠标、按键数据攒起来，定时器里一次调用几十个编码函数。
 * SCRIPT_NOISE_MS 里停了 SCRIPT_NOISE_HITS 次以上、分在 SCRIPT_BATCH_TASKS 段以上、平均每段 SCRIPT_BATCH_PER_TASK 次以上、停到的有 SCRIPT_BATCH_FNS 个以上，也整组撤掉。
 * 用户点一次、页面签一次名的，每段只停在签名函数和它的几层调用者上，平均每段到不了这么多；一次加密停得再多也只是一段
 */
const SCRIPT_BATCH_TASKS = 3;
const SCRIPT_BATCH_PER_TASK = 10;
const SCRIPT_BATCH_FNS = 5;
/** 取过的源码一共留多少个字符（见 rawSource）：一份 5 MB 的打包脚本加上几份小的 */
const RAW_KEEP_CHARS = 20_000_000;
/**
 * 2026-12-15 DeepSeek 验收 H（Bilibili：开始记录后刷新，页面卡了四十多秒，堆涨到两 GB 多，「页面停着（OOM）」）。刷新后第一个请求的 w_rid
 * 是在 Vue 挂载 → 请求中间件这一串调用里算的，停下时调用栈有 180 层。V8 每停一次，要给每个调试会话把每一层的作用域都拷一份：实测只开一个会话、
 * 停下立刻继续，180 层的一次 0.3～0.5 秒（33 层的 0.04～0.08 秒）；再开一个像 DevTools 那样只看不动的会话，一次 0.6～0.7 秒，
 * 那个会话还把每一次的拷贝都留着（它自己不发「继续」就不放），停了 24 次（一半 180 层）以后强制回收还剩 486 MB（放掉它的 backtrace 以后 14 MB）。
 * 记录在这一个请求里停了五十来次（写字段的函数，按写法挑出的几个，往上找到的调用者的返回，内置函数的调用处），每次一秒左右。
 * 所以停下时调用栈有 DEEP_FRAMES 层以上的：不往上找调用者，不盯内置函数，猜的函数这一次读完就撤掉（继续运行之前撤，它的返回处不再停）。
 * 写字段的函数、认出的加密函数不因为停得深撤掉：撤了面板当它们还在记，之后的请求会说成「记录着的函数一次都没有被调用」；它们停得多了
 * 由别的几条管（同一段脚本里一再停下的撤掉，见 STALL_MS；页面的堆涨多了停止记录，见 HEAP_SOFT_MB）
 */
const DEEP_FRAMES = 64;
/**
 * 2026-12-15 DeepSeek 验收 H（同上，Bilibili 刷新后 OOM）。开着的开发者工具把记录的每一次暂停里各层的变量都留一份，这份文档不关就不放：
 * 实测 Bilibili 刷新后记了 30 秒（241 次暂停，10 次在 180 层深的地方），强制回收后页面的堆还有 705 MB，开发者工具放掉它留的那些以后 15 MB
 * （携程停三分钟留七十来兆：每个网站每次留多少差得很多，按次数数不准）。一直记下去页面的堆涨满就 OOM。
 * 所以停下、继续运行以后隔 HEAP_CHECK_MS 看一次页面的堆（Performance.getMetrics 的 JSHeapUsedSize；Runtime.getHeapUsage 扩展的调试会话不让用，
 * Chrome 159 实测答「not allowed for untrusted」）：连着两次比这份文档里读到的最少的时候多了 HEAP_SOFT_MB，猜的函数都撤掉、浏览器自带的函数不再盯；
 * 连着两次多了 HEAP_HARD_MB，停止记录（记到的照样在面板上）。读到的含还没回收的，所以都要连着两次（隔 HEAP_CHECK_MS）
 */
const HEAP_CHECK_MS = 2000;
const HEAP_SOFT_MB = 600;
const HEAP_HARD_MB = 1500;
/**
 * 2026-12-14 DeepSeek 验收 G（网易云音乐）：Runtime.callFunctionOn 每调一次，V8 都把传过去的函数编译成一段新脚本（Chrome 159 实测：
 * 同样的源码调 5 次出来 5 段）。读值的函数有两千多个字符，后台当成页面的新脚本，每段都取一次源码、交给面板——一次记录取了 600 多次，
 * 页面停着的时候和读值的命令排在一起。读值的函数后面加上这个 sourceURL，cdp-client 认出来直接跳过，不当成页面的脚本
 */
export const READ_URL = 'ob-recover-read.js';
/** 交给 Runtime.callFunctionOn 的读值函数：加上 READ_URL（行注释后面要换行，V8 把它包在括号里编译） */
export const readFn = (fn: string): string => fn + '\n//# sourceURL=' + READ_URL + '\n';
/** 问「这一段代码执行完没有」的小函数，撤过入口时用的（见 afterTask）：第二行执行到时正好执行完，断点（按这个 sourceURL）就下在那里 */
export const OVER_URL = 'ob-recover-over.js';
export const OVER_FN = 'async function () { var i = 0; await 0;\ni++;\n}\n//# sourceURL=' + OVER_URL + '\n';
/**
 * 把一个对象读成字节或它的几个属性（只读）。返回：'h' + 十六进制（CryptoJS 的 WordArray / CipherParams 的密文、ArrayBuffer、
 * 各种 TypedArray、全是 0～255 的数字数组）；'O' + JSON（普通对象：字符串和字节的属性，最多 8 个——加密调用的配置 { iv, mode… }）；'o'：读不成
 */
// 2026-12-14 Bilibili（用户问记录时调试的时间能不能缩短）：上报脚本的 protobuf 编码器 this.buf 是几十 KB 的字节，读 this、读局部变量里的对象时
// 每次都把它整段转成十六进制（检查副作用的模式下 64 KB 要 100 多毫秒）。对象的属性里的字节和属性里的字符串一样只读 4096 个以内的（L），最多看 200 个属性
// 2026-12-15 网易云音乐（用户：记录时刷新页面后卡十几秒，「怎么正确怎么来，要严谨」）：检查副作用（throwOnSideEffect）的模式下，V8 给执行到的、
// 写了属性（o[k]=…）或给内层函数用到的变量赋了值的函数另存一份插了检查的字节码，调试器开着就一直留着；开着调试器时 V8 不缓存编译结果，
// 每次 callFunctionOn 都是新编译的一份，于是越留越多，之后每一次检查副作用的求值（包括断点条件）开始、结束时都要把它们全部重新改一遍。
// 原来的写法调 1500 次以后，一次最小的求值从 0.04 毫秒变成 7.5 毫秒（Node 22 实测；Chrome 159 调 1000 次后 0.8 → 10.5 毫秒），
// 记录得越久每次停下越慢。现在不写任何属性，内层函数只用自己的参数和变量（结果拼成字符串，十六进制查表）；读页面对象的哪些属性、按什么顺序读，与原来相同
/** 读一个值的三个函数：by 字节、bn 大整数、rd 一个对象（OBJECT_READER 读 this，OBJECTS_READER 一次读几个） */
const READ_FNS = ''
  // 字节：CryptoJS 的 WordArray / CipherParams 的密文、ArrayBuffer 和各种视图、全是 0～255 的整数的数组。L：最多几个字节（不给就不限），一次最多转 65536 个
  + 'function by(v,L){if(!v||typeof v!=="object")return null;if(!L)L=1/0;if(v.ciphertext&&v.ciphertext.words)v=v.ciphertext;var X="0123456789abcdef",w=v.words,n=v.sigBytes,s="",i,b,u;'
  + 'if(w&&typeof n==="number"&&typeof w.length==="number"&&n>=0&&n<=w.length*4){if(n>L)return null;for(i=0;i<n&&i<65536;i++){b=(w[i>>>2]>>>(24-(i%4)*8))&255;s+=X[b>>4]+X[b&15]}return s}'
  + 'if(typeof v.byteLength==="number"){if(v.byteLength>L)return null;u=v.buffer?new Uint8Array(v.buffer,v.byteOffset||0,v.byteLength):new Uint8Array(v);n=u.length;for(i=0;i<n&&i<65536;i++){b=u[i]&255;s+=X[b>>4]+X[b&15]}return s}'
  + 'if(typeof v.length==="number"&&v.length>0&&v.length<=65536&&v.length<=L&&typeof v[0]==="number"){for(i=0;i<v.length;i++){b=v[i];if(!(b>=0&&b<=255&&(b|0)===b))return null}n=v.length;for(i=0;i<n&&i<65536;i++){b=v[i]&255;s+=X[b>>4]+X[b&15]}return s}'
  + 'return null}'
  // 大整数（模幂的底数、指数、模）：jsbn / JSEncrypt（每位 DB 个比特，放在 this[0..t-1]；forge 放在 data 里）、BN.js（words，每位 26 个比特）、
  // RSA.js（digits，每位 16 个比特）、sjcl（limbs，每位 radix 个比特）。只读属性。
  // 2026-12-07 网易云音乐（用户转来的报告、截图：BarrettMu_powMod「返回的是 BigInt，不是字符串或字节」）：RSA.js 在顶层定义了自己的
  // function BigInt(a){…}，把浏览器自带的盖掉了，原来用全局的 BigInt 拼，调到的是页面的构造函数（写全局变量），V8 按副作用拒绝。
  // 不用页面里的任何全局函数：从低位起逐位放进累加器，满 4 个比特在前面接上一位十六进制（只用运算符，每位最多 32 个比特，累加器不超过 2^53）
  + 'function bn(v){if(!v||typeof v!=="object")return null;var a=null,n=0,w=0;'
  + 'if(typeof v.t==="number"&&typeof v.s==="number"&&typeof v.DB==="number"){if(v.s!==0)return null;a=Array.isArray(v.data)?v.data:v;n=v.t;w=v.DB}'
  + 'else if(Array.isArray(v.words)&&typeof v.negative==="number"&&typeof v.length==="number"){if(v.negative!==0||v.red)return null;a=v.words;n=v.length;w=26}'
  + 'else if(Array.isArray(v.digits)&&typeof v.isNeg==="boolean"){if(v.isNeg)return null;a=v.digits;n=a.length;w=16}'
  + 'else if(Array.isArray(v.limbs)&&typeof v.radix==="number"){a=v.limbs;n=a.length;w=v.radix}'
  + 'else return null;if(!(n>=0&&n<=2048&&w>=8&&w<=32))return null;var X="0123456789abcdef",P=[1,2,4,8],r="",s="",c=0,k=0,i,d,q;'
  + 'for(i=0;i<n;i++){d=a[i];if(typeof d!=="number"||!(d>=0&&d<281474976710656)||d%1!==0)return null;c+=d*P[k];k+=w;while(k>=4){q=c%16;r=X[q]+r;c=(c-q)/16;k-=4}}'
  + 'while(c>0){q=c%16;r=X[q]+r;c=(c-q)/16}for(i=0;i<r.length&&r[i]==="0";i++);for(;i<r.length;i++)s+=r[i];if(s==="")s="0";return s.length%2?"0"+s:s}'
  // 普通对象：字符串、字节、大整数的属性，最多 8 个（拼成 JSON 的写法；__proto__ 照原来那样算一个、不写出来）。by、bn 当参数传进来（内层函数只用自己的参数和变量）
  + 'function rd(t,by,bn){var g=bn(t);if(g!==null)return"n"+g;var h=by(t);if(h!==null)return"h"+h;var j="",c=0,ks=Object.keys(t),i,k,d,x,e;'
  + 'for(i=0;i<ks.length&&i<200&&c<8;i++){k=ks[i];d=Object.getOwnPropertyDescriptor(t,k);if(!d||!("value" in d))continue;x=d.value;e=null;'
  + 'if(typeof x==="string"){if(x.length<=4096)e="s"+x}else{e=bn(x);if(e!==null)e="n"+e;else{e=by(x,4096);if(e!==null)e="h"+e}}'
  + 'if(e===null)continue;c++;if(k!=="__proto__")j+=(j?",":"")+JSON.stringify(k)+":"+JSON.stringify(e)}'
  + 'return c?"O{"+j+"}":"o"}';
export const OBJECT_READER = 'function(){' + READ_FNS + 'return rd(this,by,bn)}';
/**
 * 2026-12-15 网易云音乐（同上）：检查副作用的模式下，V8 每求一次值，开始、结束时还要把下了断点的函数全部重新改一遍，每个断点都要从
 * 函数开头数到它那里（本地实测：一个两万行的函数末尾 12 个返回处的断点，每求一次值多 87 毫秒；网易云音乐刷新后
 * 每次 10～17 毫秒）。一次停下要读的几个对象就一起读：一次 callFunctionOn，对象当参数传进去，每个的结果按「长度:内容」接起来
 * （splitReads 拆开）。严格模式：不然 arguments 和参数绑在一起，V8 按副作用拒绝
 */
export const OBJECTS_READER = 'function(){"use strict";' + READ_FNS + 'var s="",i,r;for(i=0;i<arguments.length;i++){r=rd(arguments[i],by,bn);s+=r.length+":"+r}return s}';
/** OBJECTS_READER 的结果拆成 n 个；格式对不上返回 null */
export function splitReads(s: string, n: number): string[] | null {
  const out: string[] = [];
  let at = 0;
  while (out.length < n) {
    const colon = s.indexOf(':', at);
    if (colon <= at || !/^\d+$/.test(s.slice(at, colon))) return null;
    const end = colon + 1 + Number(s.slice(at, colon));
    if (end > s.length) return null;
    out.push(s.slice(colon + 1, end));
    at = end;
  }
  return at === s.length ? out : null;
}
/** OBJECT_READER 读出来的一个局部变量 name 记成的值：字节、大整数，普通对象里的字符串和字节属性（最多 8 个） */
function objectValues(r: string | null, name: string, frame: number, pos: { at?: number }): CallRecordValue[] {
  if (!r) return [];
  if (r[0] === 'h') return [{ name, frame, h: r.slice(1), ...pos }];
  if (r[0] === 'n') return [{ name, frame, h: r.slice(1), big: true, ...pos }];
  if (r[0] !== 'O') return [];
  try {
    return Object.entries(JSON.parse(r.slice(1)) as Record<string, string>).slice(0, 8).map(([k, x]): CallRecordValue => (x[0] === 's' ? { name: name + '.' + k, frame, s: x.slice(1), ...pos } : { name: name + '.' + k, frame, h: x.slice(1), ...(x[0] === 'n' ? { big: true } : {}), ...pos }));
  } catch { return []; }
}
/** 读到一半暂停就结束了的（用户点了继续、等太久先放行、网页换了），那一行里写的原因 */
const CUT = '还没读完，暂停就结束了';
/** 停下的那一帧的 this 值得读的（不是全局对象）：它的句柄 */
function thisObject(frame: any): ObjectRef | null {
  const th = frame?.this;
  if (!th || th.type !== 'object' || !th.objectId || th.subtype === 'null' || /Window|GlobalScope/.test(String(th.className ?? ''))) return null;
  return { objectId: String(th.objectId), ...(th.subtype ? { subtype: String(th.subtype) } : {}) };
}
/** this 读出来是一段字节、一个大整数的：算一个值；nums（模幂函数）：this 是别的对象时，它里面的大整数（模放在 this.modulus 里的写法） */
function thisValues(r: string | null, nums: boolean): CallRecordValue[] | null {
  if (!r || r.length <= 1) return null;
  if (r[0] === 'h') return [{ name: 'this', frame: 0, h: r.slice(1) }];
  if (r[0] === 'n') return [{ name: 'this', frame: 0, h: r.slice(1), big: true }];
  if (r[0] !== 'O' || !nums) return null;
  try {
    return Object.entries(JSON.parse(r.slice(1)) as Record<string, string>).filter(([, x]) => x[0] === 'n').slice(0, 4).map(([k, x]): CallRecordValue => ({ name: 'this.' + k, frame: 0, h: x.slice(1), big: true }));
  } catch { return null; }
}

/**
 * 2026-12-06 浏览器自带的函数（types.ts 的 CallRecordWatch）。页面刷新后是新的一份函数，按函数下的断点随旧文档失效：
 * 记录期间在每个新文档最前面加一句 debugger（Page.addScriptToEvaluateOnNewDocument，在页面的任何脚本之前执行，不改页面里的任何东西），
 * 停在那里时重新下好——页面还没来得及把它们换掉。
 * 实测不能用的：「脚本第一条语句前暂停」（DOMDebugger.setInstrumentationBreakpoint 转给 EventBreakpoints 域，扩展的调试接口没有这个域）；
 * Debugger.setInstrumentationBreakpoint 的暂停里求值、读 DOM 都不答复；新文档的执行环境出现时再下，第一段内联脚本已经执行了
 */
export const FIRST_STATEMENT_URL = 'ob-recover-first-statement.js';
/** 停在了记录加在新文档最前面的那句 debugger 上（cdp-client 按脚本编号认出来、做了记号） */
export const isFirstStatementPause = (p: any): boolean => p?.obFirstStatement === true;
const WATCH_EXPR: Record<CallRecordWatch['what'], string> = {
  'xhr-open': 'XMLHttpRequest.prototype.open',
  fetch: 'fetch',
  'set-header': 'XMLHttpRequest.prototype.setRequestHeader',
  cookie: "Object.getOwnPropertyDescriptor(Document.prototype, 'cookie').set",
  btoa: 'btoa',
  'subtle-encrypt': 'SubtleCrypto.prototype.encrypt',
  'subtle-decrypt': 'SubtleCrypto.prototype.decrypt',
  'subtle-sign': 'SubtleCrypto.prototype.sign',
  'subtle-digest': 'SubtleCrypto.prototype.digest',
  'subtle-import': 'SubtleCrypto.prototype.importKey',
};
export const WATCH_LABEL: Record<CallRecordWatch['what'], string> = {
  'xhr-open': 'XMLHttpRequest.open', fetch: 'fetch', 'set-header': 'XMLHttpRequest.setRequestHeader', cookie: 'document.cookie 的写入', btoa: 'btoa',
  'subtle-encrypt': 'crypto.subtle.encrypt', 'subtle-decrypt': 'crypto.subtle.decrypt', 'subtle-sign': 'crypto.subtle.sign', 'subtle-digest': 'crypto.subtle.digest', 'subtle-import': 'crypto.subtle.importKey',
};
/** 停下时看这几个现在是不是页面自己的函数（换掉了没有） */
const HOOKABLE = ['XMLHttpRequest.prototype.open', 'XMLHttpRequest.prototype.send', 'XMLHttpRequest.prototype.setRequestHeader', 'fetch'];
/** 一个类数组（arguments、数组）里的字符串（只读） */
export const STRINGS_READER = 'function(){var o=[];var n=this.length>>>0;if(n>40)n=40;for(var i=0;i<n;i++){var v=this[i];if(typeof v==="string"&&v.length<=20000)o.push(v)}return o}';
/** 几个类数组里的字符串一起读（每个同 STRINGS_READER；严格模式，见 OBJECTS_READER）：每个一个字符串数组 */
export const STRINGS_LISTS_READER = 'function(){"use strict";var out=[],i,j,t,n,o,v;for(i=0;i<arguments.length;i++){t=arguments[i];o=[];n=t.length>>>0;if(n>40)n=40;for(j=0;j<n;j++){v=t[j];if(typeof v==="string"&&v.length<=20000)o.push(v)}out.push(o)}return out}';
/**
 * 一帧里 arguments 里的字符串（同 STRINGS_READER），在那一帧里一次求出来：原来先求 arguments、再在它上面调 STRINGS_READER，是两次检查副作用的求值
 * （见 OBJECTS_READER）。arguments 不是对象（页面自己起了这个名字的变量）时什么都不读，和原来一样
 */
export const ARGS_STRINGS = '(function(t){var o=[];if(t===null||(typeof t!=="object"&&typeof t!=="function"))return o;var n=t.length>>>0;if(n>40)n=40;for(var i=0;i<n;i++){var v=t[i];if(typeof v==="string"&&v.length<=20000)o.push(v)}return o})(arguments)';
const WATCH_FRAMES = 8;
/**
 * 2026-12-17 用户（网易云：输入“周杰伦”，点「记录加密调用」，再点页面上的搜索，没有搜；停止记录就能搜）。点了面板再点回页面，浏览器先告诉页面「得到焦点了」，
 * 紧接着才是鼠标按下。网易云的搜索框一得到焦点就发搜索建议和打点，都要加密：记录的断点停在这里，随后到的鼠标按下、松开 Chrome 直接丢掉，恢复以后也不补
 * （登录后实测，三次点击页面一次都没收到；停止记录以后同样的点法，焦点之后 2 毫秒就是按下）。所以页面重新得到焦点引起的那段代码里不停，点击送得到。
 *  - 只认浏览器给的：焦点没有从页面里别处过来（relatedTarget），也不是鼠标点到它上面引起的（sourceCapabilities；点到输入框上的，按下已经收到了，照样停）
 *  - 页面脚本自己调 focus() 的（点开搜索弹窗、光标放进去），样子和它一样：用户刚操作过页面（userActivation，5 秒以内）的当成这一种，照样停
 *  - 处理这个事件的可能是别的窗口（iframe 里的输入框调用外面那一页的加密函数）：上一层、最外层、里面的几个都看；看不了的（跨域）跳过
 * 只用来下在不会停在半路的函数上：它的入口和返回处在同一次事件里，两处都不停，别的调用照样对得上。async 函数、生成器的返回可能在别的时候，入口不停就
 * 不知道进去过，照旧都停（见 stopWhen）
 *
 * UNLESS_PRESS：再加上鼠标（手指、笔）刚按下的那段处理里也不停。同一天在网易云接着实测：从别处点回页面，按下收到了，页面在按下的处理里调用了一个遍历数组的
 * 工具函数，它是往里追时加进来的，断点停了两次，90 毫秒以后的松开被丢掉，这一次点击就没了。只给猜的函数用（见 guessed）：认出的加密函数、写字段的函数
 * 在按下的处理里照样停，按下就发请求的页面（选下拉框里的一条）还记得到。页面脚本自己造的按下（不是 isTrusted 的）没有松开要等，照样停
 */
const unless = (press: boolean, input = false): string => '(() => { try { const g = globalThis; if (!g.document) return true;'
  + ' const back = (w) => { try { const e = w.event; return !!e && e.eventPhase > 0 && (e.type === "focus" || e.type === "focusin") && e.relatedTarget === null && e.sourceCapabilities === null && w.navigator.userActivation.isActive === false'
  + (press ? ' || !!e && e.eventPhase > 0 && e.isTrusted === true && (e.type === "mousedown" || e.type === "pointerdown" || e.type === "touchstart")' : '')
  + (input ? ' || !!e && e.eventPhase > 0 && e.isTrusted === true && ' + JSON.stringify(INPUT_EVENTS) + '.indexOf(e.type) >= 0' : '') + ' } catch { return false } };'
  + ' if (back(g) || (g.parent !== g && back(g.parent)) || (g.top !== g.parent && back(g.top))) return false;'
  + ' for (let i = 0; i < g.length && i < 8; i++) if (back(g[i])) return false;'
  + ' return true } catch { return true } })()';
/**
 * 2026-12-18 用户（lark 登录页，「我要的是所有网站通用」：记录时点击、输入、XHR 都要照常）。a0 在复现页上对照发出的和页面收到的输入：页面停着的时候到的
 * 按下、松开、按键 Chrome 都丢掉（和 UNLESS_REFOCUS 那里说的一样），点登录发不出去是点击没了、账号密码没打进去，不是页面卡死（心跳空档都不到 0.7 秒）。
 * 最容易丢的是一个输入动作的后半截：按键的处理里停了，字符（keypress、input）和松开随后几毫秒就到；按下、换焦点的处理里停了，松开随后就到；
 * 移动鼠标的处理里停着时按下也常常正好到。安全、上报脚本就是在这些处理里采集的（每按一个键算一次 MD5、每动一下鼠标编码一次）。
 * UNLESS_INPUT：在 UNLESS_PRESS 的基础上，用户按键、输入、按下、换焦点、移动鼠标的那段处理里也不停（页面脚本自己造的事件照样停）。
 * 给猜的函数和与这次请求无关的脚本里的函数用（见 CallRecordPoint.far）；写字段的函数、有关的脚本里认出的加密函数照旧（按回车登录的页面在按键的处理里加密）
 */
// 2026-12-18 a0 在真实 lark 页面上（dist-new2）：点账号框，松开以后 3 毫秒起 et_f 在 mouseup 的处理里连着停了 147 次、1.6 秒，这期间打的 11 个键全丢了，
// click 也拖到 1.6 秒以后。松开（mouseup、pointerup、touchend）、抬起按键（keyup）的处理里也不停：用户接着就要打字、再按
const INPUT_EVENTS = ['keydown', 'keypress', 'keyup', 'beforeinput', 'input', 'compositionstart', 'compositionupdate', 'focus', 'focusin', 'blur', 'focusout', 'mousemove', 'pointermove', 'touchmove', 'mouseup', 'pointerup', 'touchend'];
/**
 * 2026-12-18 a0 在 lark 复现页上接着量（dist-new2）：点击都送到了，每遍还丢一个按键，账号或密码就错了。丢的那一下页面不在处理输入事件：安全脚本的定时器
 * 上报（xreplay 每 3 秒、fl 每 5 秒），一串停在 open、setRequestHeader 和十来个编码函数上，前后二三十毫秒，按键正好落在里面。
 * USER_IDLE：用户最近在用页面（userActivation.isActive：五秒内按过键、点过）时，只在处理用户的一个动作做完的事件（点击、提交、改了选项……；松开、抬键不算，见 INPUT_EVENTS）
 * 和页面脚本自己造的事件里停，定时器、网络回调、别的事件里不停；用户没在用页面时照旧都停。点击处理里排进去的 Promise 回调还在这个事件里，照样停。
 * 给猜的函数、无关脚本里的函数（UNLESS_INPUT）和盯着的浏览器自带的 open、fetch、setRequestHeader、Cookie 写入（这次请求的地址照样停）用；
 * 写字段的函数、有关的脚本里认出的加密函数照旧（点登录以后 await 了再加密的页面也记得到）
 * 2026-12-18 a0 lark 复现页 v4：用户还没按过键、点过（只移动了鼠标）时 isActive 是 false，第一次按下落在一个 50 毫秒定时器里的停顿上，被丢了，输入框没拿到焦点，
 * 打的字全落在页面上。鼠标停在页面上（documentElement 处在 :hover，只读）也算用户在用：马上就要按。鼠标在开发者工具里、在窗口外时照旧都停
 */
const DONE_EVENTS = ['click', 'auxclick', 'dblclick', 'contextmenu', 'submit', 'change', 'reset', 'paste', 'cut', 'copy', 'drop'];
export const USER_IDLE = '(() => { try { const g = globalThis; if (!g.document) return true;'
  + ' const act = (w) => { try { return w.navigator.userActivation.isActive === true } catch { return false } };'
  + ' const over = (w) => { try { const d = w.document.documentElement; return !!d && d.matches(":hover") } catch { return false } };'
  + ' if (!act(g) && !(g.top !== g && act(g.top)) && !over(g) && !(g.top !== g && over(g.top))) return true;'
  + ' const done = (w) => { try { const e = w.event; return !!e && e.eventPhase > 0 && (e.isTrusted !== true || ' + JSON.stringify(DONE_EVENTS) + '.indexOf(e.type) >= 0) } catch { return false } };'
  + ' if (done(g) || (g.parent !== g && done(g.parent)) || (g.top !== g.parent && done(g.top))) return true;'
  + ' for (let i = 0; i < g.length && i < 8; i++) if (done(g[i])) return true;'
  + ' return false } catch { return true } })()';
export const UNLESS_REFOCUS = unless(false), UNLESS_PRESS = unless(true), UNLESS_INPUT = unless(true, true) + ' && ' + USER_IDLE;
/** 地址（第 arg 个实参）里有这几段之一；不是字符串的（URL、Request 对象）当成有 */
const urlHas = (arg: number, urls: string[]): string => '((s) => { if (typeof s !== "string") return true;'
  + ' const has = (p) => { const n = s.length, m = p.length; for (let i = 0; i + m <= n; i++) { let j = 0; while (j < m && s[i + j] === p[j]) j++; if (j === m) return true } return false };'
  + ' return ' + urls.map((u) => 'has(' + JSON.stringify(u) + ')').join(' || ') + ' })(arguments[' + arg + '])';
/** 盯着的浏览器自带函数的断点什么时候停（见 USER_IDLE） */
function watchStop(w: CallRecordWatch): string {
  const only = watchCondition(w), parts = only ? ['(' + only + ')'] : [];
  const urls = (w.urls ?? []).filter((u) => u.length > 0 && u.length <= 300).slice(0, 4);
  if ((w.what === 'xhr-open' || w.what === 'fetch') && urls.length) parts.push('(' + urlHas(w.what === 'fetch' ? 0 : 1, urls) + ' || ' + USER_IDLE + ')');
  else if (w.what === 'xhr-open' || w.what === 'fetch' || w.what === 'set-header' || w.what === 'cookie') parts.push(USER_IDLE);
  parts.push(UNLESS_REFOCUS);
  return parts.join(' && ');
}
/**
 * 条件只用比较运算（页面能改的 String.prototype.indexOf 之类不调用）：Cookie 名是 N 的写入就是以 "N=" 开头的串，
 * 也就是 >= "N=" 且 < "N>"（'>' 紧跟在 '=' 后面）
 */
function watchCondition(w: CallRecordWatch): string | undefined {
  const names = (w.names ?? []).filter((n) => n.length > 0 && n.length <= 200).slice(0, 12);
  if (w.what === 'set-header' && names.length) {
    // 请求头名不分大小写（HTTP/2 里看到的都是小写，页面设的可能是 kbfJdf1e）：一个个字符比，大写小写都算（字符串的下标、length 页面改不了）
    const one = (n: string): string => '(arguments[0].length === ' + n.length + n.split('').map((ch, i) => {
      const lo = ch.toLowerCase(), up = ch.toUpperCase();
      return ' && ' + (lo === up ? 'arguments[0][' + i + '] === ' + JSON.stringify(ch) : '(arguments[0][' + i + '] === ' + JSON.stringify(lo) + ' || arguments[0][' + i + '] === ' + JSON.stringify(up) + ')');
    }).join('') + ')';
    return 'typeof arguments[0] === "string" && (' + names.filter((n) => n.length <= 64).map(one).join(' || ') + ')';
  }
  if (w.what === 'cookie' && names.length) {
    return 'typeof arguments[0] === "string" && (' + names.map((n) => '(arguments[0] >= ' + JSON.stringify(n + '=') + ' && arguments[0] < ' + JSON.stringify(n + '>') + ')').join(' || ') + ')';
  }
  // btoa：短的串（页面常拿它编码几个字符的标记）不停
  if (w.what === 'btoa') return 'typeof arguments[0] === "string" && arguments[0].length >= 16';
  // 2026-12-14 S5：只记原始字节导入的密钥（jwk、pkcs8 这些里面没有直接可比的字节）
  if (w.what === 'subtle-import') return 'arguments[0] === "raw"';
  return undefined;
}

/**
 * 2026-12-10 未知自定义算法第 4 步（原语记录）：写字段的函数（CallRecordPoint.prims）执行期间页面调用的浏览器自带函数。
 * 进入它时在这几个函数上下函数调用断点，它返回时撤掉：只记它执行的那一段，页面别的代码调用这些函数不停。
 * 读调用处的实参（只读求值）；同一次里一个函数记到 PRIM_PER_CALL 次就撤掉它的断点（异或那种逐个字符的循环不拖慢页面）。
 * 页面换掉了的（不是浏览器自带的）照样记，标出来
 */
export const PRIMS: { what: string; expr: string; label: string }[] = [
  { what: 'sort', expr: 'Array.prototype.sort', label: 'Array.prototype.sort' },
  { what: 'join', expr: 'Array.prototype.join', label: 'Array.prototype.join' },
  { what: 'btoa', expr: 'btoa', label: 'btoa' },
  { what: 'Date', expr: 'Date', label: 'new Date' },
  { what: 'Date.now', expr: 'Date.now', label: 'Date.now' },
  { what: 'encodeURIComponent', expr: 'encodeURIComponent', label: 'encodeURIComponent' },
  { what: 'fromCharCode', expr: 'String.fromCharCode', label: 'String.fromCharCode' },
  { what: 'charCodeAt', expr: 'String.prototype.charCodeAt', label: 'String.prototype.charCodeAt' },
  // 2026-12-10 第 4 步收尾：开发流程文档 A3 列的另外几个（解码一侧、旧的 escape；Math.random 只看调没调，用来判断值里有没有随机数）
  { what: 'atob', expr: 'atob', label: 'atob' },
  { what: 'decodeURIComponent', expr: 'decodeURIComponent', label: 'decodeURIComponent' },
  { what: 'escape', expr: 'escape', label: 'escape' },
  { what: 'unescape', expr: 'unescape', label: 'unescape' },
  { what: 'random', expr: 'Math.random', label: 'Math.random' },
];
const PRIM_PER_CALL = 4;
/** 写字段的函数一直没返回（抛了异常）时，最多记这么多条就都撤掉 */
const PRIM_ROWS_MAX = 80;
/**
 * 2026-12-15 DeepSeek 验收 H（Bilibili：记录时页面一卡一卡的）：写 w_rid 的函数每进去一次，盯着的浏览器自带函数要停二十来回
 * （解开密钥的循环里 charCodeAt、fromCharCode 各 4 次，排序、拼接、编码、MD5 里的几处），每回一百多毫秒，一个请求卡三秒左右，
 * 开着的开发者工具还把每一回的变量都留一份；刷新后接连几个请求都盯的时候，页面最长停了 11 秒。所以写字段的函数照样每次进去都盯
 * （未知自定义算法第 4 步），但盯着的那一次从进去到返回用了 PRIM_SLOW_MS 以上的，这份文档里之后的调用不再盯（刷新后重新盯）
 */
const PRIM_SLOW_MS = 1000;

/** 同一个函数上只能下一个断点（实测第二个报 Breakpoint at specified location already exists）：同一个函数的合成一个，名字合在一起，有一个不限名字的就不限 */
function mergeWatches(ws: CallRecordWatch[]): CallRecordWatch[] {
  const by = new Map<CallRecordWatch['what'], CallRecordWatch>();
  for (const w of ws) {
    if (!WATCH_EXPR[w.what]) continue;
    const had = by.get(w.what);
    if (!had) { by.set(w.what, { what: w.what, ...(w.names?.length ? { names: [...w.names] } : {}), ...(w.urls?.length ? { urls: [...w.urls] } : {}) }); continue; }
    if (!had.urls || !w.urls?.length) delete had.urls;
    else for (const u of w.urls) if (!had.urls.includes(u)) had.urls.push(u);
    if (!had.names || !w.names?.length) { delete had.names; continue; }
    for (const n of w.names) if (!had.names.includes(n)) had.names.push(n);
  }
  return [...by.values()];
}

/** 调试器的一帧写成记录里的一帧 */
const frameOf = (f: any): CallRecordFrame => ({
  functionName: String(f.functionName ?? ''), scriptId: String(f.location?.scriptId ?? ''), url: String(f.url ?? ''),
  lineNumber: Number(f.location?.lineNumber ?? 0), columnNumber: Number(f.location?.columnNumber ?? 0),
  ...(f.functionLocation ? { fn: { lineNumber: Number(f.functionLocation.lineNumber ?? 0), columnNumber: Number(f.functionLocation.columnNumber ?? 0) } } : {}),
});

/** 调试器给的一帧是哪个函数：V8 给的函数开始位置；没给时用脚本和函数名 */
const frameFn = (f: any): string => {
  const at = f?.functionLocation;
  return at ? String(at.scriptId ?? f?.location?.scriptId ?? '') + ':' + Number(at.lineNumber ?? 0) + ':' + Number(at.columnNumber ?? 0)
    : String(f?.location?.scriptId ?? '') + '#' + String(f?.functionName ?? '');
};

/** 一帧是它那份脚本里的哪个函数（不带脚本编号：刷新后编号会变）；V8 没给函数位置时用函数名 */
const fnPlace = (f: any): string => (f?.functionLocation ? Number(f.functionLocation.lineNumber ?? 0) + ':' + Number(f.functionLocation.columnNumber ?? 0) : '#' + String(f?.functionName ?? ''));

/**
 * 往上找到的调用者是哪一个（climb 的 climbed、climbedAt 的键）：V8 给的函数位置，没给时用这一层停的位置。
 * 有地址的（返回处按地址下断点）用地址代替脚本编号，前面加 url:——刷新后 V8 在新文档的同一个脚本里重新放上断点，脚本编号换了也认得出来（见 reset）
 */
const climbKey = (fr: any): string => {
  const fl = fr?.functionLocation, loc = fr?.location;
  const at = fl?.scriptId ? fl : loc;
  const url = String(fr?.url ?? '');
  const tail = ':' + at.lineNumber + ':' + (at.columnNumber ?? 0);
  return /^https?:/.test(url) ? 'url:' + (fl?.scriptId ? 'fn ' : 'at ') + url + tail : (fl?.scriptId ? 'fn:' : 'at:') + at.scriptId + tail;
};

/** 字节数组、数组有多长（调试器给的 description：Uint8Array(70000)、ArrayBuffer(70000)、Array(70000)）；别的对象、看不出的 0 */
const sizeOf = (v: any): number => {
  if (!/^(typedarray|arraybuffer|array|dataview)$/.test(String(v?.subtype ?? ''))) return 0;
  const m = /\((\d+)\)$/.exec(String(v?.description ?? ''));
  return m ? Number(m[1]) : 0;
};

/** 调试器给的一个数字 / BigInt（不是负数的整数）写成十六进制 */
function intHex(v: any): string | null {
  try {
    const text = v.type === 'bigint' ? String(v.unserializableValue ?? v.description ?? '').replace(/n$/, '') : Number.isSafeInteger(v.value) ? String(v.value) : '';
    if (!/^\d+$/.test(text)) return null;
    const h = BigInt(text).toString(16);
    return h.length % 2 ? '0' + h : h;
  } catch { return null; }
}

export class CallRecorder {
  private active = false;
  private plan: CallRecordPlan | null = null;
  private bps = new Map<string, Bp>();
  /**
   * 撤掉了的断点。撤的命令发出去到 V8 真的撤掉之间，页面还可能停在上面（调用频繁的函数正是因为频繁才撤的）：
   * 这种暂停也是记录造成的，不能交给面板当成用户的断点（页面会一直停着），直接继续
   */
  private retired = new Set<string>();
  private seq = 0;
  /** 进入、返回的先后次序 */
  private tick = 0;
  private outbox: CallRecordRow[] = [];
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  private stopTimer: ReturnType<typeof setTimeout> | null = null;
  /** 进了还没返回的调用（按函数，后进先出） */
  private open = new Map<number, CallRecordRow[]>();
  /** 进了还没返回的调用，进入时是什么样（见 stillRunning、takeOpen） */
  private openAt = new WeakMap<CallRecordRow, OpenCall>();
  /** 各个函数会不会停在半路（见 mayWait） */
  private waiting = new Map<number, boolean>();
  /** 记录的函数在计划时的源码里是什么样；内容变了的脚本里，停住的函数是不是它（见 ours） */
  private planned = new Map<number, Planned>();
  /**
   * 2026-12-18 用户（猿人学 match/1：「记录加密调用时没有记录到 hex_md5/core_md5 的调用，动态 eval 出来的函数没有被记录器作为种子/调用栈命中」）。
   * 页面每次调用都把一段带着这次时间的代码重新 eval 一遍（oo0O0 → eval(atob(window.b).replace('mwqqppz', …))），每一份内容都不一样，
   * 按哈希下的断点放不进新的那一份；旧的那一份执行完就被回收，按编号也下不上（V8 实测：Script not found）。
   * 记着旧那一份里这个函数的原文（tpl）和 eval 的那一处（from，scriptParsed 的调用栈第一帧）：停在那一处时设「脚本开始执行前」的断点
   * （Debugger.setInstrumentationBreakpoint），新的那一份一开始执行就停下，在里面找到同样的函数（movedTo），按编号下断点（armHere），再继续。
   * key 是 eval 那一处（脚本编号:行:列）
   */
  /** 跟进 eval 的日志写了几行（见 EVAL_LOGS） */
  private evalLogs = 0;
  /** 开始时跟进 eval 的日志写了几行（见 ARM_LOGS） */
  private armLogs = 0;
  private evalSites = new Map<string, { from: { scriptId: string; lineNumber: number; columnNumber: number }; id?: string; tpl: Map<number, { src: string; fn: number; body: number; end: number }> }>();
  /** eval 那一处的断点编号 → evalSites 的 key */
  private ebps = new Map<string, string>();
  /** 设着的「脚本开始执行前」的断点：在哪一处 eval 时设的、什么时候（到时没停下就撤，见 EVAL_WAIT_MS） */
  private instr: { id: string; site: string; timer: ReturnType<typeof setTimeout> } | null = null;
  private checked = new Map<string, boolean>();
  /** 往上找到的调用者是哪个函数（fnPlace） */
  private climbedFn = new Map<number, string>();
  /** 往上找到的调用者：从源码的哪里往后的返回处都下了断点（见 moreReturns） */
  private climbedFrom = new Map<number, number>();
  /** 多下的返回处连着几次没用上（见 spare） */
  private spares = new Map<number, number>();
  /** 开头就是循环的函数：最近停了几圈（见 manyRounds）；圈数多的，进去以后先撤掉入口的断点（见 entryOff） */
  private rounds = new Map<number, number[]>();
  private once = new Set<number>();
  /** 开头就是循环的函数正在执行的、停在半路的那几次（见 LoopCall），先进去的在前 */
  private loops: LoopCall[] = [];
  /** 这份文档里内容和计划时一样的脚本（编号，见 fill） */
  private copies = new Set<string>();
  /** 一再停在别的代码里、撤掉了的按地址下的断点：换了文档再下（见 wrongStop） */
  private strays: Bp[] = [];
  /** 这些函数各从哪几处调用过，最近的在后（位置见 placeKey） */
  private callers = new Map<number, Map<string, any>>();
  /** 下在调用处的断点（位置 → 编号，还没下好的是空的），和在那里停了几次（见 keepSites） */
  private sites = new Map<string, { id: string; done?: Promise<void> }>();
  private siteStops = new Map<string, number>();
  /** 这些函数在每一份脚本里（编号）入口停在哪里、是哪个函数（见 entryOn） */
  private entered = new Map<number, Map<string, any>>();
  /** 问了这一段代码什么时候执行完，还没答复（见 afterTask）；stop：执行完时停一下。over：停在那里的断点，还没下好的编号是空的 */
  private asked: { stop: boolean } | null = null;
  private over: { id: string } | null = null;
  /** 入口是页面可能正在执行的时候下的（哪个函数 + 哪一份脚本，空的是每一份），还没停到过，那一段代码也还没执行完（见 settleEntry）；里面是已经看到从头进去的那几份 */
  private blind = new Map<string, Set<string>>();
  /** 这些会停在半路的函数，有的调用进去时没记下（停到了、分不清是不是新的一次的也算）：以后返回的不一定是记下的那几次（见 fromStart） */
  private doubt = new Set<number>();
  /** 记录的函数里有没有可能给哪个变量重新赋值（见 mayAssign） */
  private assigns = new Map<string, boolean>();
  /** 返回时才读变量的函数（键是 frameFn）：参数表里的名字，函数体在源码的哪一段，各个名字在里面会不会改（见 mayAssign）。看不出来的 null（见 asPassed） */
  private heads = new Map<string, Head | null>();
  /** 函数体自己这一层的 return 和循环（见 ownReturns），按内容记（哈希 + 函数的位置）：换了网页不用重新看 */
  private owns = new Map<string, OwnReturns | null>();
  /** 停在半路的几次调用里有一次返回了、认不出是哪一次时，当时开着的那几条（见 sameArgs） */
  private unclear = new WeakSet<CallRecordRow>();
  /** 正在执行的加密、解密调用里面已经记了几次摘要调用 */
  private digestsIn = new WeakMap<CallRecordRow, number>();
  /** 正在执行的 traced 调用里面，每个算法内部函数各读了几次（按块调用的内部函数用完自己的次数，不占算签名的那个的） */
  private coresIn = new WeakMap<CallRecordRow, Map<number, number>>();
  private recent = new Map<number, number[]>();
  private muted = new Set<number>();
  /** 算法内部的函数在别的已记录函数里面被调用的次数 */
  private nested = new Map<number, number>();
  /** 已经求过它调用的函数的 */
  private resolved = new Set<number>();
  /** 进去时没读变量、返回时看返回值再读的行（见 LAZY_MIN_TEXT） */
  private lazyRows = new WeakSet<CallRecordRow>();
  /** 往上找到的调用者（点的下标）：返回过字符串或字节才求它调用的函数 */
  private climbedIdx = new Set<number>();
  /** 往里追到的函数连着几次没有返回字符串或字节 */
  private dull = new Map<number, number>();
  /** 往上找过的调用者（有地址的按地址和函数位置，别的按 V8 给的函数位置，见 climbKey）和一共加了几个 */
  private climbed = new Set<string>();
  /** 往上找到、设上了断点的调用者：climbKey → 点的下标 */
  private climbedAt = new Map<string, number>();
  private climbs = 0;
  /** 按位置（脚本编号）下的点里断点已经撤掉、或随旧文档没了的（下标）：不再下回来，不占 POINTS_MAX 的名额 */
  private gone = new Set<number>();
  /** 往上找到的调用者里可能只会执行一次的：它返回以后对着源码看，是的话撤掉它的断点（见 nestOf、dropOnce） */
  private nests = new Map<number, Nest>();
  /** 返回处的断点等停在入口时再下的函数 */
  private late = new Map<number, Late>();
  /** 开始时给的函数个数（之后加进来的是往里追到的） */
  private initial = 0;
  private busy: Promise<void> = Promise.resolve();
  /** 记录造成的暂停一共用了多少毫秒（页面这些时间停着） */
  private pausedTotal = 0;
  /** 现在停着、等记录放行的这一次从什么时候起；没停着的是 0 */
  private since = 0;
  /** 在途的「页面这段脚本执行完了没有」探测（见 watchStall）：什么时候发的、第几次 */
  private probe: { sent: number; gen: number } | null = null;
  private probeGen = 0;
  /** 探测发出以后停在猜的函数上的次数：一共几次、每个函数几次 */
  private stallPauses = 0;
  private stallHits = new Map<number, number>();
  /** 猜的函数最近 NOISE_WINDOW_MS 里每次停下的时间；记录的暂停最近 NOISE_WINDOW_MS 里每次的时间（见 noteNoise） */
  private noise = new Map<number, number[]>();
  private pauseTimes: number[] = [];
  /** 每个脚本里猜的函数最近 SCRIPT_NOISE_MS 里每次停下：时间、第几段执行（探测的编号）、哪个函数；停得密的脚本（见 SCRIPT_NOISE_TASKS） */
  private scriptNoise = new Map<string, { t: number; task: number; i: number }[]>();
  private noisyScripts = new Set<string>();
  /** 取过的源码（见 rawSource）：键是第几个网页、脚本编号、哈希 */
  private raws = new Map<string, string>();
  /** 停下时没有在途的探测：各算一段 */
  private looseTasks = 0;
  /** 盯着浏览器自带函数的那一次写字段的调用从什么时候开始盯（见 PRIM_SLOW_MS）；primsSlow：这份文档里盯的那一次太慢，之后不再盯；primsOff：页面的堆涨多了，这份文档里不再盯（见 onHeap） */
  private primArmedAt = 0;
  private primsSlow = false;
  private primsOff = false;
  /** 页面的堆（见 HEAP_SOFT_MB）：这份文档里读到的最少的 MB、上次读的时间、撤过猜的函数没有、连着几次多了 HEAP_SOFT_MB / HEAP_HARD_MB */
  private heapMin: number | null = null;
  private heapAt = 0;
  private heapSoft = false;
  private heapOver = 0;
  private heapHard = 0;
  /** 读堆用的 Performance 域：没开过 undefined，开了 'on'，用不了 null（这次记录里不再看堆） */
  private heapVia: 'on' | null | undefined = undefined;
  /** 盯着的浏览器自带函数（见 CallRecordWatch） */
  private watches: CallRecordWatch[] = [];
  /** 盯着的函数上的断点：哪一个、断点下在浏览器自带的函数上还是页面换上去的函数上 */
  private wbps = new Map<string, { watch: number; native: boolean }>();
  /** 当前文档里已经下好（页面刷新后要在新文档的第一段脚本前重新下） */
  private watchArmed = false;
  /** 加在新文档最前面的那句 debugger（Page.addScriptToEvaluateOnNewDocument 给的编号），没加为 null */
  private firstStmt: string | null = null;
  /** 停在盯着的函数上的次数（按函数，算「太频繁」） */
  private watchRecent = new Map<number, number[]>();
  private watchMuted = new Set<number>();
  /** 这一份文档里 XMLHttpRequest 的方法、fetch 现在是谁（停下时读一次，之后读到的一样就不再读） */
  private hookedNow: { list: CallRecordHooked[]; reads: number } | null = null;
  /**
   * 第几次暂停。读完一次暂停再继续时先看有没有更新的暂停：2026-12-06 华能电商实测，刷新页面时旧文档停在盯着的函数上，
   * 读完发出的继续落到了新文档最前面那次暂停上，新文档里正在下的断点一半没下上（Can only perform operation while paused）
   */
  private pauseGen = 0;
  /** 已经放行了的那次暂停（第几次）：读完放行、到时放行，只放一次 */
  private resumedGen = 0;
  /** 现在这次暂停在 cdp-client 那里的编号（见 CallRecorderHooks 的 quiet） */
  private stopNo: number | undefined;
  /**
   * 换过几次网页；lastGen：最近一次换的时候数到第几次暂停。换网页的时候还没处理完的那一次暂停、还没答复的命令，都是旧网页的：以后不再往记着的里面写（开着的行、
   * 正在转圈的、按脚本编号记的结论）。换了进程，脚本编号从头编，会和旧的撞上，参数就配错了（2026-12-16 5d 核对出「继续」发晚了，接着整个查了一遍）
   */
  private docs = 0;
  /** 还在开始记录：断点没有下完（见 start） */
  private starting = false;
  /**
   * 正在下断点的（开始记录、中途加函数），和正在做的停止。停止要等它们看到已经停了、收了尾才算完，再开始要等停止做完：答复到了只看 active，就知道是不是停止以后
   * 才下好的（见 put）。2026-12-16 6d 在 Chrome 里核对，原来：还没开始完就停止（开始以后马上关了面板），开始照样走完，又记了起来，最长 15 分钟；还在加函数时
   * 停止、再开始，旧的下标指到了新的一批里，两个函数的调用标反了
   */
  private arming = new Set<Promise<unknown>>();
  private ending: Promise<void> | null = null;
  private lastGen = 0;
  /** 这次暂停到时放行的计时（见 PAUSE_GUARD_MS） */
  private guardTimer: ReturnType<typeof setTimeout> | null = null;
  /** 到时放行了几次 */
  private rescued = 0;
  /** 不是读值的那一次暂停求的（见 armWatches、hooksNow）：每一轮的对象各放一组，第几组 */
  private groupNo = 0;
  /** 正在读的那一次拖得太久时失败（见 bounded） */
  private cut: Promise<never> | null = null;
  /** 拖得太久的那几次暂停：cut 没答复的读取不等了，left 收尾也不等了（见 bounded） */
  private stuck = new Map<number, 'cut' | 'left'>();
  /** 有东西没读到、因为暂停已经结束了的，是哪几次暂停（见 read；读完就去掉）。两次的读取会同时进行：前一次不等了，还没收完尾 */
  private missed = new Set<number>();
  /** 有过收尾也不等了的：它停在的那一处可能没记上，会停在半路的函数以后返回的不一定是记着的（见 fromStart） */
  private skipped = false;
  /** 一条的第 0 帧读到了哪些变量、是不是对象（this 是对象的不记，见 atReturn） */
  private locals = new WeakMap<CallRecordRow, Map<string, boolean>>();
  /** WASM 导出函数上的断点、函数、进了还没返回的调用（出口要对上同一次调用：同一个函数、调用栈一样深） */
  private wasmBps = new Map<string, WasmBp>();
  private wasmFns: WasmFnRec[] = [];
  private wasmOpen: { fn: number; depth: number; row: CallRecordRow }[] = [];
  /**
   * 2026-12-07 gdtv.cn：WASM 断点按位置（脚本编号:字节位置）。页面刷新后 V8 沿用同一个 WASM 脚本，刷新前下的断点还在，
   * 停下时调试器却报不出编号（hitBreakpoints 是空的）：按位置认出是哪个函数的入口、出口
   */
  private wasmAt = new Map<string, WasmBp>();
  /** 页面刷新之后调试器还没重新报上来的 WASM 脚本（上面的断点调试器不认：报不出编号、撤不掉）；报上来时在同一处重新下 */
  private wasmStale = new Set<string>();
  /** 下过断点的 WASM 脚本（编号）：记录着的时候新报上来的别的模块也下上 */
  private wasmArmed = new Set<string>();
  /** 这一份文档里调试器报过的 WASM 脚本（编号） */
  private wasmLive = new Set<string>();
  /** 记录结束、函数太频繁不再记录时撤不掉、还留在模块里的 WASM 断点：停在那里直接继续，脚本再报上来时清掉 */
  private leftovers = new WasmLeftovers();
  /** 每个模块（WasmFnRec.key 的 # 前面）：发过的内存片段、上次读的时间 */
  private memSeen = new Map<string, { sent: Set<string>; at: number; cursor: number }>();
  /** 记录着的时候关了浏览器缓存（停止时打开） */
  private cacheOff = false;
  /** 原语断点（见 PRIMS）：哪一个、是不是浏览器自带的 */
  private pbps = new Map<string, { prim: number; native: boolean }>();
  /** 进了还没返回的写字段的调用（函数、那一行），原语记在最里面那一次下 */
  private primOpen: { fn: string; row: CallRecordRow }[] = [];
  private primCount = new Map<number, number>();
  private primRows = 0;
  /** 停在浏览器自带的函数上时取调用处的实参用的源码（按脚本编号，最近几份；太大的记 null 不取） */
  private sources = new Map<string, ScriptText | null>();

  constructor(private send: Send, private hooks: CallRecorderHooks) {}

  /**
   * 2026-12-06 同花顺：记录着的时候不用浏览器缓存。用户翻页让页面再发的那次请求，浏览器按 max-age=60 从缓存里拿了，
   * 没有发到服务器、没带 Cookie（Cookie v 从字段里没了），记到的调用对不上一个真的发出去的请求。停止时打开（每个调试连接各管各的）
   */
  private async setCache(off: boolean): Promise<void> {
    if (this.cacheOff === off) return;
    this.cacheOff = off;
    try { await this.send('Network.setCacheDisabled', { cacheDisabled: off }); } catch { /* Network 没开：照旧 */ }
  }

  /**
   * 2026-12-06 同花顺：现在 XMLHttpRequest 的方法、fetch 是不是页面换上去的函数，是的给出定义位置（不用暂停；只读）。
   * chameleon 换掉了 XMLHttpRequest.open，hexin-v 是在换上去的函数里设的：发请求时调用栈上没有它，面板按这里给的位置去找
   */
  async hooksNow(): Promise<CallRecordHooked[]> {
    const group = GROUP + '-hooks-' + ++this.groupNo;
    const list: CallRecordHooked[] = [];
    try {
      for (const name of HOOKABLE) {
        try {
          const r = await this.send('Runtime.evaluate', { expression: name, throwOnSideEffect: true, silent: true, objectGroup: group, timeout: EVAL_TIMEOUT_MS });
          const o = r?.result;
          if (r?.exceptionDetails || !o?.objectId || o.type !== 'function') continue;
          const loc = await this.locationOf(o.objectId);
          if (loc) list.push({ name, ...loc });
        } catch { /* 读不了的不列 */ }
      }
    } finally {
      void this.send('Runtime.releaseObjectGroup', { objectGroup: group }).catch(() => undefined);
    }
    return list;
  }

  /** 一个脚本的源码（后台取好的、取过的直接用；超过 8 MB 的不取） */
  private async sourceOf(scriptId: string): Promise<ScriptText | null> {
    const now = this.textNow(scriptId);
    if (now || this.sources.has(scriptId)) return now;
    const doc = this.docs, src = await this.rawSource(scriptId);
    // 等的时候换了网页：这个编号可能给了别的脚本，不留着
    return doc === this.docs ? this.keepText(scriptId, src ?? '') : null;
  }

  /** 手里现成的源码：取过的，或后台已经取好的（停着的时候不用再取一遍：一兆的脚本取一次二三十毫秒）；没有给 null */
  private textNow(scriptId: string): ScriptText | null {
    const had = this.sources.get(scriptId);
    if (had !== undefined) return had;
    const src = this.hooks.script?.(scriptId)?.source;
    return src ? this.keepText(scriptId, src) : null;
  }

  private keepText(scriptId: string, src: string): ScriptText | null {
    const at = this.hooks.script?.(scriptId);
    const got: ScriptText | null = src && src.length <= 8_000_000 ? { src, starts: lineStarts(src), line: at?.startLine ?? 0, column: at?.startColumn ?? 0 } : null;
    this.sources.set(scriptId, got);
    while (this.sources.size > 16) this.sources.delete(this.sources.keys().next().value as string);
    return got;
  }

  /**
   * 2026-12-06 同花顺：停在浏览器自带的函数上时，第 0 帧是调用它的那一行。chameleon 换上去的 open 里是 this.setRequestHeader(Pn, c)，
   * c 是外面那个函数声明的变量（闭包里的），只读这一帧的 arguments、局部变量读不到。按停下的位置在源码里取出这次调用的实参
   * （写 document.cookie 的取等号右边），在第 0 帧里只读地求一遍（throwOnSideEffect）：Pn 读出来是 "hexin-v"，c 就是请求里的值
   */
  private async callSiteValues(frame: any, what: CallRecordWatch['what'], gen: number): Promise<CallRecordValue[]> {
    const scriptId = String(frame?.location?.scriptId ?? '');
    if (!scriptId || !frame?.callFrameId) return [];
    const s = await this.sourceOf(scriptId);
    if (!s) return [];
    const at = scriptOffset(s, frame.location);
    let exprs: string[];
    if (what === 'cookie') { const rhs = assignedAt(s.src, at); exprs = rhs ? [rhs] : []; }
    else exprs = callArgsAt(s.src, at);
    // 字面量不用求（名字、地址里写死的，面板从请求里就看得到）
    const want = exprs.slice(0, 4).map((e, i) => ({ e, i })).filter(({ e }) => e && e.length <= 400 && !/^(["'`]).*\1$/s.test(e));
    // 2026-12-15：没有调用、赋值的几个实参一起求（见 evalTogether）；有的话各求各的，免得其中一个按副作用被拒，整次白求
    const all = want.length > 1 && want.every(({ e }) => !/[(=`]|\+\+|--/.test(e)) ? await this.evalTogether(frame.callFrameId, want.map(({ e }) => e), gen) : null;
    const out: CallRecordValue[] = [];
    for (let k = 0; k < want.length; k++) {
      const { e, i } = want[k];
      const v = all ? all[k] : await this.evalOne(frame.callFrameId, '(' + e + '\n)', gen);
      if (!v || v.type !== 'string') continue;
      const text = String(v.value ?? '');
      if (text.length > 0 && text.length <= 20000) out.push({ name: e.length > 60 ? e.slice(0, 57) + '…' : e, frame: 0, s: text, arg: what === 'cookie' ? 0 : i });
    }
    return out;
  }

  /** 在一帧里只读地求一个表达式；抛了异常、有副作用、求不了给 null */
  private async evalOne(callFrameId: string, expression: string, gen: number): Promise<any | null> {
    try {
      const r = await this.read(gen, 'Debugger.evaluateOnCallFrame', { callFrameId, expression, throwOnSideEffect: true, silent: true, objectGroup: GROUP, timeout: EVAL_TIMEOUT_MS });
      return r?.exceptionDetails ? null : r?.result ?? null;
    } catch { return null; }
  }

  /**
   * 在一帧里一次只读地求几个表达式，每个给出 V8 的值（字符串的原文、对象的句柄）。检查副作用的求值每次都有固定的开销（见 GROUP 后面的说明），
   * 合成一次只付一次。其中一个抛了异常、有副作用时整次都不算，给 null：由调用的地方一个一个求，求出来的与原来相同
   */
  private async evalTogether(callFrameId: string, exprs: string[], gen: number): Promise<any[] | null> {
    const r = await this.evalOne(callFrameId, readFn('((...a)=>a)(' + exprs.map((e) => '(' + e + '\n)').join(',') + ')'), gen);
    if (!r?.objectId) return null;
    try {
      const pr = await this.read(gen, 'Runtime.getProperties', { objectId: r.objectId, ownProperties: true });
      const by = new Map<string, any>((Array.isArray(pr?.result) ? pr.result : []).map((p: any) => [String(p?.name), p?.value]));
      const out = exprs.map((_, i) => by.get(String(i)));
      return out.every(Boolean) ? out : null;
    } catch { return null; }
  }

  isActive(): boolean { return this.active; }

  async start(plan: CallRecordPlan): Promise<{ points: { ok: boolean; entry?: boolean; ret?: boolean; error?: string }[]; watches: { ok: boolean; native?: boolean; error?: string }[]; wasm: { label: string; ok: boolean; error?: string }[] }> {
    // 调试器断开、刷新以后自己结束的（见 reset）没有停止可等：等还在下断点的收了尾再开始，不然它们看到 active 又是真的，会接着往新的一次里下
    while (this.active || this.ending || this.arming.size) await (this.active || this.ending ? this.stop('重新开始') : Promise.allSettled(this.arming));
    return this.during(this.begin(plan));
  }

  private during<T>(p: Promise<T>): Promise<T> {
    const off = (): void => { this.arming.delete(p); };
    this.arming.add(p);
    p.then(off, off);
    return p;
  }

  /**
   * 下断点。停止以后不再下；等答复的时候停止了的，下好了就撤掉：停止的时候不知道它的编号。2026-12-16 6d 在 Chrome 里核对，原来：正给浏览器自带的函数下断点时
   * 停止，后下好的没人撤，以后页面每调一次都停一下
   */
  private async put(method: string, params: any): Promise<any> {
    if (!this.active) return null;
    const r = await this.send(method, params);
    if (this.active) return r;
    this.discard(String(r?.breakpointId ?? ''));
    return null;
  }

  private async begin(plan: CallRecordPlan): ReturnType<CallRecorder['start']> {
    this.plan = plan;
    this.evalLogs = 0;
    this.armLogs = 0;
    this.bps.clear();
    this.pbps.clear();
    this.primOpen = [];
    this.open.clear();
    this.recent.clear();
    this.muted.clear();
    this.nested.clear();
    this.resolved.clear();
    this.dull.clear();
    this.climbed.clear();
    this.climbedAt.clear();
    this.climbedIdx.clear();
    this.lazyRows = new WeakSet();
    this.heads.clear();
    this.climbs = 0;
    this.gone.clear();
    this.nests.clear();
    this.late.clear();
    this.waiting.clear();
    this.planned.clear();
    this.copies.clear();
    this.strays = [];
    this.assigns.clear();
    this.checked.clear();
    this.once.clear();
    this.forgetLoops();
    this.over = null;
    this.climbedFn.clear();
    this.climbedFrom.clear();
    this.spares.clear();
    this.owns.clear();
    this.probe = null;
    this.stallPauses = 0;
    this.stallHits.clear();
    this.noise.clear();
    this.pauseTimes = [];
    this.scriptNoise.clear();
    this.noisyScripts.clear();
    this.raws.clear();
    this.rescued = 0;
    this.heapVia = undefined;
    this.primArmedAt = 0; this.primsSlow = false; this.primsOff = false; this.heapMin = null; this.heapAt = 0; this.heapSoft = false; this.heapOver = 0; this.heapHard = 0;
    this.wbps.clear();
    this.watchRecent.clear();
    this.watchMuted.clear();
    this.wasmBps.clear();
    this.wasmFns = [];
    this.wasmOpen = [];
    this.wasmAt.clear();
    this.wasmStale.clear();
    this.wasmArmed.clear();
    this.memSeen.clear();
    this.hookedNow = null;
    this.watches = mergeWatches(plan.watches ?? []);
    this.watchArmed = false;
    this.initial = plan.points.length;
    this.seq = 0;
    this.tick = 0;
    // 断点是一个个下的，先下好的在别的还没下完时就可能命中：从第一个断点起就算在记录
    this.active = true;
    this.starting = true;
    const points: { ok: boolean; entry?: boolean; ret?: boolean; error?: string }[] = [], doc = this.docs;
    for (let i = 0; i < plan.points.length; i++) points.push(await this.arm(i, plan.points[i], doc));
    const noted = this.noteOthers(0, doc);
    // 不等它：页面忙着的时候要等它忙完才有答复
    void this.deferReturns();
    let watches: { ok: boolean; native?: boolean; error?: string }[] = [];
    if (this.watches.length && this.active) {
      // 先在新文档最前面加暂停（之后刷新页面时在新文档里重新下），再在现在这份文档里下
      try {
        // Page 域要打开，新文档最前面的脚本才会执行（Blink 的页面代理打开后才接到「新文档」的通知）；别处不用 Page 域，停止记录时关掉
        await this.send('Page.enable', {});
        const r = await this.send('Page.addScriptToEvaluateOnNewDocument', { source: 'debugger;\n//# sourceURL=' + FIRST_STATEMENT_URL });
        this.firstStmt = r?.identifier ? String(r.identifier) : null;
      } catch (e: any) {
        this.hooks.log('warn', '记录加密调用：没能在新文档最前面加暂停，刷新页面后盯不了浏览器自带的函数（' + String(e?.message ?? e).slice(0, 160) + '）');
      }
      const on = this.docs;
      watches = await this.armWatches(null);
      // 下的时候换了网页：新网页的脚本执行之前都会下上（见 onFirstStatement；那一句 debugger 在换之前就加好了）
      if (on === this.docs) this.watchArmed = true;
      else if (this.firstStmt) watches = this.watches.map(() => ({ ok: true, native: true }));
    }
    const wasm = await this.armWasm();
    this.starting = false;
    // 开始的时候停止了的不再记起来：等着它的那次停止接着收尾
    this.active &&= this.bps.size > 0 || this.wbps.size > 0 || this.wasmBps.size > 0 || (this.watches.length > 0 && this.firstStmt !== null);
    if (!this.active) await this.dropFirstStmt();
    if (this.active) this.stopTimer = setTimeout(() => { void this.stop('到了时间上限（' + Math.round(plan.maxMs / 60000) + ' 分钟）'); }, plan.maxMs);
    if (this.active) await this.setCache(true);
    await noted;
    return { points, watches, wasm };
  }

  /**
   * 页面里 WASM 模块导出的、有返回值的函数：入口、出口各下断点。fresh：只下还没下过的模块（记录着的时候调试器新报上来的：
   * 刷新后 V8 重新编译了同样的字节、或页面新加载的模块）；同一份模块（key 相同）的函数还是同一条，已经不再记录的不下
   */
  private async armWasm(fresh = false): Promise<{ label: string; ok: boolean; error?: string }[]> {
    let mods: WasmModuleFuncs[] = [];
    try { mods = this.hooks.wasm?.() ?? []; } catch { mods = []; }
    if (fresh) mods = mods.filter((m) => !this.wasmArmed.has(String(m.scriptId)));
    if (!mods.length) return [];
    const keyOf = (m: WasmModuleFuncs, index: number): string => (m.key ?? (/^https?:/i.test(m.url) ? m.url : m.scriptId)) + '#' + index;
    const state = new Map<number, { entry: boolean; error?: string }>();
    // 名字像签名、加解密的在前；太多时只留前面的（新报上来的模块里已经在记录的函数不占名额）
    const known = (m: WasmModuleFuncs, index: number): WasmFnRec | undefined => this.wasmFns.find((x) => x.key === keyOf(m, index));
    const cands = mods.flatMap((m) => m.funcs.filter((f) => f.results.length > 0 && !WASM_RUNTIME.test(f.name) && !known(m, f.index)?.muted).map((f) => ({ m, f })));
    const order = cands.filter((x) => !known(x.m, x.f.index))
      .sort((a, b) => Number(WASM_SIGNER.test(b.f.name)) - Number(WASM_SIGNER.test(a.f.name))).slice(0, Math.max(0, WASM_FNS_MAX - this.wasmFns.length));
    const keep = new Set([...order, ...cands.filter((x) => known(x.m, x.f.index))].map((x) => x.f));
    for (const m of mods) {
      const sid = String(m.scriptId);
      this.wasmArmed.add(sid);
      this.wasmLive.add(sid);
      const byUrl = /^https?:/i.test(m.url);
      for (const b of wasmBreakpoints(m, (f) => keep.has(f))) {
        // 有地址的按地址下：同一个地址的模块（字节相同、编译了几次）只算一份
        const key = keyOf(m, b.f.index);
        let fi = this.wasmFns.findIndex((x) => x.key === key);
        if (fi < 0) fi = this.wasmFns.push({ key, label: 'WASM 导出函数 ' + b.f.name + '（' + wasmModuleName(m.url) + '）', name: b.f.name, url: wasmFrameUrl(m.url), params: b.f.params.length, results: b.f.results.length, recent: [], muted: false }) - 1;
        const st = state.get(fi) ?? { entry: false };
        state.set(fi, st);
        const bp: WasmBp = { fn: fi, role: b.role, byUrl, sid, col: b.at };
        try {
          const r = byUrl ? await this.put('Debugger.setBreakpointByUrl', { url: m.url, lineNumber: 0, columnNumber: b.at })
            : await this.put('Debugger.setBreakpoint', { location: { scriptId: sid, lineNumber: 0, columnNumber: b.at } });
          const id = String(r?.breakpointId ?? '');
          if (!id) continue;
          this.wasmBps.set(id, bp);
          this.wasmAt.set(sid + ':' + b.at, bp);
          this.leftovers.drop(sid, b.at);
          if (b.role !== 'exit') st.entry = true;
        } catch (e: any) {
          // 同一个地址已经下过（同一个模块编译了几次，调试器把按地址下的断点也放进了这一个）：算下上了
          if (/already exists/i.test(String(e?.message ?? e))) {
            this.wasmAt.set(sid + ':' + b.at, bp);
            if (b.role !== 'exit') st.entry = true;
          } else st.error ??= String(e?.message ?? e).slice(0, 160);
        }
      }
    }
    return [...state].map(([fi, st]) => ({ label: this.wasmFns[fi].label, ok: st.entry, ...(st.entry ? {} : { error: st.error ?? '设不上断点' }) }));
  }

  /**
   * 后台：调试器报了一个 WASM 脚本（字节已经取好）。页面刷新后 V8 沿用同一个脚本时会用同一个编号再报一次：
   * 记录着的、刷新前按脚本编号下的断点在同一处重新下（之后停下报得出编号，停止时撤得掉）；没下过的模块下上；
   * 留在模块里的旧断点清掉
   */
  onWasmScript(scriptId: string): void {
    const sid = String(scriptId);
    this.wasmLive.add(sid);
    this.busy = this.busy.then(() => this.bounded(async () => {
      try {
        if (this.active && this.wasmStale.has(sid)) await this.readoptWasm(sid);
        else if (this.active && !this.wasmArmed.has(sid)) {
          const got = await this.armWasm(true);
          const ok = got.filter((x) => x.ok);
          if (ok.length) this.hooks.log('info', '记录加密调用：调试器新报上来的 WASM 模块上也下好了断点（' + [...new Set(ok.map((x) => x.label))].slice(0, 4).join('、') + (ok.length > 4 ? ' 等 ' + ok.length + ' 个' : '') + '）');
        }
        if (this.leftovers.has(sid)) await this.leftovers.sweep(this.send, sid);
      } catch (e: any) {
        this.hooks.log('warn', '记录加密调用：在新报上来的 WASM 模块上下断点时出错：' + String(e?.message ?? e).slice(0, 160));
      }
    }));
  }

  /** 刷新后沿用的 WASM 脚本：刷新前按脚本编号下的断点在同一处再下一次（按地址下的调试器自己放回去了） */
  private async readoptWasm(sid: string): Promise<void> {
    this.wasmStale.delete(sid);
    for (const bp of [...this.wasmAt.values()]) {
      if (bp.sid !== sid || bp.byUrl || this.wasmFns[bp.fn]?.muted) continue;
      try {
        const r = await this.put('Debugger.setBreakpoint', { location: { scriptId: sid, lineNumber: 0, columnNumber: bp.col } });
        const id = String(r?.breakpointId ?? '');
        if (id) this.wasmBps.set(id, bp);
      } catch { /* 已经有了 */ }
    }
  }

  /**
   * 在一份文档里给盯着的函数下断点。callFrameId：停在新文档第一段脚本的第一条语句前（这时都还是浏览器自带的）；null：页面在运行（记录开始时）。
   * 页面已经把它换成了自己的函数（[[FunctionLocation]] 有位置）：浏览器自带的那个拿不到，就盯页面换上去的那个——停在它的入口，
   * 收到的参数是业务代码传的（刷新页面后才盯得到浏览器自带的那个）。document 自己有 cookie 访问器的（页面改了写 Cookie 的路），两个都盯
   */
  /**
   * 2026-12-14 《加密位置从值出发》S5：停在 crypto.subtle 的 encrypt / sign / digest / importKey 上（停在调用它的那一帧）：调用处的每个实参
   * 在这一帧里只读地求出来——字符串照记；字节（ArrayBuffer、TypedArray）记成十六进制；算法参数这种对象记它的字符串、字节属性
   * （name、iv、counter、additionalData……，hash 是对象时另读 hash.name）。名字记成「#第几个实参」或「#第几个实参.属性」，arg 是第几个实参。
   * 结果在 Promise 里，这里拿不到：面板拿这些在本地按 WebCrypto 重算，和请求里的值比（core/subtle-match.ts）
   */
  private async subtleArgs(frame: any, gen: number): Promise<CallRecordValue[]> {
    const scriptId = String(frame?.location?.scriptId ?? '');
    if (!scriptId || !frame?.callFrameId) return [];
    const s = await this.sourceOf(scriptId);
    if (!s) return [];
    const exprs = callArgsAt(s.src, scriptOffset(s, frame.location));
    const out: CallRecordValue[] = [];
    const ev = (expression: string): Promise<any> => this.evalOne(frame.callFrameId, expression, gen);
    for (let i = 0; i < exprs.length && i < 4; i++) {
      const e = exprs[i];
      if (!e || e.length > 400) continue;
      try {
        const v = await ev('(' + e + '\n)');
        if (!v) continue;
        if (v.type === 'string') { const text = String(v.value ?? ''); if (text.length <= 20000) out.push({ name: '#' + i, frame: 0, s: text, arg: i }); continue; }
        if (v.type === 'number') { out.push({ name: '#' + i, frame: 0, s: String(v.value), arg: i }); continue; }
        if (v.type !== 'object' || !v.objectId || v.subtype === 'null') continue;
        const r = await this.readObject(v.objectId, gen);
        if (!r) continue;
        if (r[0] === 'h') { out.push({ name: '#' + i, frame: 0, h: r.slice(1), arg: i }); continue; }
        if (r[0] !== 'O' && r[0] !== 'o') continue;
        const props: Record<string, string> = r[0] === 'O' ? JSON.parse(r.slice(1)) : {};
        for (const [k, x] of Object.entries(props)) {
          if (x[0] === 's') out.push({ name: '#' + i + '.' + k, frame: 0, s: x.slice(1), arg: i });
          else if (x[0] === 'h') out.push({ name: '#' + i + '.' + k, frame: 0, h: x.slice(1), arg: i });
        }
        // { name: 'HMAC', hash: { name: 'SHA-256' } }：hash 是对象，读它的 name；数字参数（length、tagLength）也读
        for (const k of ['hash', 'length', 'tagLength']) {
          if (props[k] !== undefined) continue;
          const g = await ev('(' + e + '\n)[' + JSON.stringify(k) + ']');
          if (g?.type === 'number') out.push({ name: '#' + i + '.' + k, frame: 0, s: String(g.value), arg: i });
          else if (g?.type === 'string') out.push({ name: '#' + i + '.' + k, frame: 0, s: String(g.value), arg: i });
          else if (g?.type === 'object' && g.objectId && k === 'hash') {
            const nm = await ev('(' + e + '\n).hash.name');
            if (nm?.type === 'string') out.push({ name: '#' + i + '.hash', frame: 0, s: String(nm.value), arg: i });
          }
        }
      } catch { /* 这一个不读 */ }
    }
    this.releaseGroup(gen);
    return out;
  }

  private async armWatches(callFrameId: string | null): Promise<{ ok: boolean; native?: boolean; error?: string }[]> {
    const out: { ok: boolean; native?: boolean; error?: string }[] = [], doc = this.docs;
    // 求到的函数自己一组：正在读值的那次暂停、换了网页以后另一边正在下的那一轮，各放各的
    const group = GROUP + '-watch-' + ++this.groupNo;
    for (let i = 0; i < this.watches.length; i++) {
      const w = this.watches[i];
      const exprs = [WATCH_EXPR[w.what]];
      if (w.what === 'cookie') exprs.push("(Object.getOwnPropertyDescriptor(document, 'cookie') || {}).set");
      let ok = false, native: boolean | undefined, error: string | undefined;
      for (const expr of exprs) {
        try {
          const r = callFrameId
            ? await this.send('Debugger.evaluateOnCallFrame', { callFrameId, expression: expr, throwOnSideEffect: true, silent: true, objectGroup: group, timeout: EVAL_TIMEOUT_MS })
            : await this.send('Runtime.evaluate', { expression: expr, throwOnSideEffect: true, silent: true, objectGroup: group, timeout: EVAL_TIMEOUT_MS });
          const o = r?.result;
          if (r?.exceptionDetails || !o?.objectId || o.type !== 'function') continue;
          const loc = await this.locationOf(o.objectId);
          // 又换了网页：不下了，新网页最前面那次停下时下。接着下的话，这里求到的可能已经是新网页里的，两边抢着下同一处
          if (doc !== this.docs) break;
          const condition = watchStop(w);
          const bp = await this.put('Debugger.setBreakpointOnFunctionCall', { objectId: o.objectId, condition });
          const id = String(bp?.breakpointId ?? '');
          if (!id) continue;
          // 等答复的时候网页换了：它随旧网页没了（见 reset），不用撤
          if (doc !== this.docs) break;
          this.wbps.set(id, { watch: i, native: !loc });
          ok = true;
          if (native === undefined || !loc) native = !loc;
        } catch (e: any) {
          // 开始记录的时候刷新了，两边都在给这一页下（start 和 onFirstStatement）：那边已经下好了
          const had = /already exists/i.test(String(e?.message ?? e)) ? [...this.wbps.values()].find((b) => b.watch === i) : undefined;
          if (had) { ok = true; native ??= had.native; } else error = String(e?.message ?? e).slice(0, 160);
        }
      }
      out.push(ok ? { ok, native } : { ok: false, error: error ?? '拿不到 ' + WATCH_LABEL[w.what] });
    }
    void this.send('Runtime.releaseObjectGroup', { objectGroup: group }).catch(() => undefined);
    return out;
  }

  /** 页面脚本里的函数：V8 给的位置；浏览器自带的（没有位置）：null。bind 过的看目标函数 */
  private async locationOf(objectId: string, ask: Send = this.send): Promise<{ scriptId: string; lineNumber: number; columnNumber: number } | null> {
    let id: string | undefined = objectId;
    for (let hop = 0; hop < 3 && id; hop++) {
      const pr = await ask('Runtime.getProperties', { objectId: id, ownProperties: true });
      const ips: any[] = Array.isArray(pr?.internalProperties) ? pr.internalProperties : [];
      const loc = ips.find((x) => x?.name === '[[FunctionLocation]]')?.value?.value;
      if (loc?.scriptId) return { scriptId: String(loc.scriptId), lineNumber: Number(loc.lineNumber ?? 0), columnNumber: Number(loc.columnNumber ?? 0) };
      id = ips.find((x) => x?.name === '[[TargetFunction]]')?.value?.objectId;
    }
    return null;
  }

  private async dropFirstStmt(): Promise<void> {
    const identifier = this.firstStmt;
    this.firstStmt = null;
    if (identifier) {
      await this.send('Page.removeScriptToEvaluateOnNewDocument', { identifier }).catch(() => undefined);
      await this.send('Page.disable', {}).catch(() => undefined);
    }
  }

  /** 记录中途再加几个函数（往里追到的）。base：第一个新加的在 points 里的下标 */
  async add(points: CallRecordPoint[]): Promise<{ base: number; points: { ok: boolean; entry?: boolean; ret?: boolean; error?: string }[] }> {
    const plan = this.plan;
    return this.active && plan ? this.during(this.addTo(plan, points)) : { base: -1, points: [] };
  }

  private async addTo(plan: CallRecordPlan, points: CallRecordPoint[]): ReturnType<CallRecorder['add']> {
    // 先把下标占好（下断点要等，等的时候可能又来一批）
    const base = plan.points.length, doc = this.docs;
    // 按位置下、断点已经没了的不算（见 gone）
    const take = points.slice(0, Math.max(0, POINTS_MAX - (base - this.gone.size)));
    plan.points.push(...take);
    const out: { ok: boolean; entry?: boolean; ret?: boolean; error?: string }[] = [];
    for (let j = 0; j < take.length; j++) out.push(await this.arm(base + j, take[j], doc));
    await this.noteOthers(base, doc);
    for (let j = take.length; j < points.length; j++) out.push({ ok: false, error: '记录的函数已经到上限（' + POINTS_MAX + ' 个）' });
    return { base, points: out };
  }

  /**
   * 一个函数。在没有地址的脚本里、知道这段脚本是在别的脚本的哪一处 eval 出来的（见 evalSites）：也跟进以后每次新 eval 出来的那一份。
   * 这一份已经没了（执行完被回收）、下不上的，跟进设好了也算下上了
   */
  private async arm(index: number, p: CallRecordPoint, doc: number): Promise<{ ok: boolean; entry?: boolean; ret?: boolean; error?: string }> {
    const from = !p.url && this.active && doc === this.docs ? this.hooks.script?.(String(p.scriptId))?.from : undefined;
    const follows = !!from && from.scriptId !== String(p.scriptId) && await this.followEval(index, p, from);
    if (!p.url && this.armLogs++ < ARM_LOGS) this.hooks.log('info', '记录加密调用：' + p.label + (follows ? ' 每次重新 eval 的也跟进（在脚本 ' + from!.scriptId + ' 第 ' + (from!.lineNumber + 1) + ' 行 eval 出来的）' : from ? ' 没能在 eval 那一处下断点，只记这一份' : ' 不知道是在哪里生成的，只记这一份'));
    const got = await this.armHere(index, p, doc);
    return follows && !got.ok && this.active && doc === this.docs ? { ok: true, entry: false, ret: false } : got;
  }

  /** 记下这个函数在旧的那一份里的原文，在 eval 那一处下断点（同一处只下一个）。设好了给 true */
  private async followEval(index: number, p: CallRecordPoint, from: { scriptId: string; lineNumber: number; columnNumber: number }): Promise<boolean> {
    const src = await this.rawSource(String(p.scriptId)), at = this.hooks.script?.(String(p.scriptId));
    if (!src || !this.active) return false;
    const t: ScriptText = { src, starts: lineStarts(src), line: at?.startLine ?? 0, column: at?.startColumn ?? 0 };
    const body = scriptOffset(t, p.start), end = scriptOffset(t, p.end), fn = body >= 0 ? functionAt(src, body) : -1;
    if (fn < 0 || end <= body) return false;
    const key = from.scriptId + ':' + from.lineNumber + ':' + from.columnNumber;
    let site = this.evalSites.get(key);
    if (!site) {
      site = { from, tpl: new Map() };
      this.evalSites.set(key, site);
      const r = await this.put('Debugger.setBreakpoint', { location: await this.callStart(from) }).catch(() => null);
      if (r?.breakpointId) { site.id = String(r.breakpointId); this.ebps.set(site.id, key); }
    }
    site.tpl.set(index, { src, fn, body, end });
    return !!site.id;
  }

  /**
   * eval 那一处要停在调用之前。scriptParsed 的调用栈给的是调用的括号那里（V8 实测：eval(code) 给的是左括号），下在那里 V8 往后挪到调用之后，
   * 停下时这一次已经 eval 完了。取同一行里它前面（含它）最后一个能停的地方：调用写在参数前面，参数里的调用都在括号后面
   */
  private async callStart(from: { scriptId: string; lineNumber: number; columnNumber: number }): Promise<{ scriptId: string; lineNumber: number; columnNumber: number }> {
    const got = await this.send('Debugger.getPossibleBreakpoints', { start: { scriptId: from.scriptId, lineNumber: from.lineNumber, columnNumber: 0 }, end: { scriptId: from.scriptId, lineNumber: from.lineNumber, columnNumber: from.columnNumber + 1 } }).catch(() => null);
    const before = (Array.isArray(got?.locations) ? got.locations : []).filter((l: any) => l?.lineNumber === from.lineNumber && Number(l.columnNumber ?? 0) <= from.columnNumber);
    const last = before[before.length - 1];
    return last ? { scriptId: from.scriptId, lineNumber: from.lineNumber, columnNumber: Number(last.columnNumber ?? 0) } : { ...from };
  }

  /** 停在 eval 那一处：设「脚本开始执行前」的断点再继续，接着要 eval 的那一份一开始执行就停下（见 onEvalEntry） */
  private async onEvalSite(key: string, resume: boolean, gen: number): Promise<void> {
    if (this.active && !this.instr && this.evalSites.get(key)?.tpl.size) {
      // 后台的会话把匿名脚本列入了忽略列表（cdp-client 的 skipAnonymous，挡反调试的 debugger），V8 在忽略的脚本里也不停在「开始执行前」（Chrome 159 实测）：
      // 到停下为止先不忽略（见 dropInstr）。这中间页面匿名脚本里的 debugger 照样由 cdp-client 跳过
      await this.read(gen, 'Debugger.setBlackboxPatterns', { patterns: [], skipAnonymous: false }).catch(() => null);
      const r = await this.read(gen, 'Debugger.setInstrumentationBreakpoint', { instrumentation: 'beforeScriptExecution' }).catch(() => null);
      if (!r?.breakpointId) void this.send('Debugger.setBlackboxPatterns', { patterns: [], skipAnonymous: true }).catch(() => undefined);
      if (!r?.breakpointId && this.evalLogs++ < EVAL_LOGS) this.hooks.log('warn', '记录加密调用：停在 eval 那一处，没能设「脚本开始执行前」的断点');
      if (r?.breakpointId) {
        const id = String(r.breakpointId);
        // 到时还没停下（eval 那一处这次没有 eval，或者在别的分支里）：撤掉，别停在以后不相干的脚本上
        this.instr = { id, site: key, timer: setTimeout(() => { if (this.instr?.id === id) { this.dropInstr(); if (this.evalLogs++ < EVAL_LOGS) this.hooks.log('warn', '记录加密调用：停在 eval 那一处以后 ' + EVAL_WAIT_MS / 1000 + ' 秒里没等到新 eval 出来的脚本开始执行'); } }, EVAL_WAIT_MS) };
        if (this.evalLogs++ < EVAL_LOGS) this.hooks.log('info', '记录加密调用：停在 eval 那一处，等新 eval 出来的脚本开始执行');
      }
    }
    if (resume) await this.resumeIf(gen);
  }

  private dropInstr(): void {
    const x = this.instr;
    if (!x) return;
    this.instr = null;
    clearTimeout(x.timer);
    void this.send('Debugger.removeBreakpoint', { breakpointId: x.id }).catch(() => undefined);
    // 匿名脚本重新列入忽略列表（见 onEvalSite）
    void this.send('Debugger.setBlackboxPatterns', { patterns: [], skipAnonymous: true }).catch(() => undefined);
  }

  /**
   * 新的一份脚本开始执行前停下了：是从记着的那一处 eval 出来的（调用它的那一帧在那里），就在里面找记着的函数、按编号下断点，再继续。
   * 找不到（内容不一样了）的不下。不是从那一处 eval 出来的（别处生成的脚本），或者里面一个记着的函数都没有（eval 的参数里又生成了别的脚本，
   * 也是在那一行；页面换了要 eval 的代码）：断点留着接着等，到时撤（见 EVAL_WAIT_MS）
   */
  private async onEvalEntry(params: any, gen: number): Promise<void> {
    const x = this.instr;
    const site = x ? this.evalSites.get(x.site) : undefined;
    const frames: any[] = Array.isArray(params?.callFrames) ? params.callFrames : [];
    const sid = String(params?.data?.scriptId ?? frames[0]?.location?.scriptId ?? '');
    const fromSite = !!site && String(frames[1]?.location?.scriptId ?? '') === site.from.scriptId && Number(frames[1]?.location?.lineNumber) === site.from.lineNumber;
    if (!site) this.dropInstr();
    else if (!fromSite && this.evalLogs++ < EVAL_LOGS) this.hooks.log('info', '记录加密调用：新脚本 ' + sid + ' 开始执行前停下，不是从 eval 那一处来的（调用它的在脚本 ' + String(frames[1]?.location?.scriptId ?? '-') + ' 第 ' + (Number(frames[1]?.location?.lineNumber ?? -1) + 1) + ' 行），接着等');
    if (site && fromSite && sid && this.active) {
      const src = await this.read(gen, 'Debugger.getScriptSource', { scriptId: sid }).then((r: any) => (typeof r?.scriptSource === 'string' ? r.scriptSource : null), () => null);
      const at = this.hooks.script?.(sid), doc = this.docs;
      if (!src && this.evalLogs++ < EVAL_LOGS) this.hooks.log('warn', '记录加密调用：新 eval 出来的脚本 ' + sid + ' 取不到源码');
      if (src) {
        const t: ScriptText = { src, starts: lineStarts(src), line: at?.startLine ?? 0, column: at?.startColumn ?? 0 };
        if (![...site.tpl.values()].some((tp) => movedTo(tp.src, tp.fn, tp.body, tp.end, src) >= 0) && this.evalLogs++ < EVAL_LOGS) this.hooks.log('info', '记录加密调用：新 eval 出来的脚本 ' + sid + '（' + src.length + ' 个字符）里没找到记着的函数，接着等');
        const got: string[] = [], miss: string[] = [];
        for (const [index, tp] of site.tpl) {
          const p = this.plan?.points[index];
          if (!p || this.muted.has(index) || this.gone.has(index)) continue;
          const fn = movedTo(tp.src, tp.fn, tp.body, tp.end, src);
          if (fn < 0) continue;
          if (this.instr === x) this.dropInstr();
          const by = fn - tp.fn;
          // 上一份里的断点都在已经执行完的脚本里，再也停不到：撤掉，这一份里重新下
          this.removeBps(index);
          // 按编号下：每一份的哈希都不一样，按哈希下的只会越积越多
          const r = await this.armHere(index, { ...p, scriptId: sid, hash: undefined, start: placeAt(t, tp.body + by), end: placeAt(t, tp.end + by) }, doc);
          (r.ok ? got : miss).push(p.label.replace(/（.*$/, '') + (r.ok ? '' : '（' + (r.error ?? '') + '）'));
        }
        if ((got.length || miss.length) && this.evalLogs++ < EVAL_LOGS) this.hooks.log(miss.length ? 'warn' : 'info', '记录加密调用：新 eval 出来的脚本 ' + sid + ' 里' + (got.length ? '下上了 ' + got.length + ' 个函数：' + got.join('、') : '') + (miss.length ? (got.length ? '；' : '') + '没下上 ' + miss.join('、') : ''));
      }
    }
    await this.resumeIf(gen);
  }

  /** 一个函数：问 V8 它里面可以停的位置，第一个是入口，类型是 return 的是返回处；各下一个断点 */
  private async armHere(index: number, p: CallRecordPoint, doc: number): Promise<{ ok: boolean; entry?: boolean; ret?: boolean; error?: string }> {
    // 脚本编号是给的时候（doc）那个网页的：换了网页再拿它问，问到的可能是新网页里另一份脚本。面板还不知道换了网页、照旧的编号加进来的，看地址、内容对不对得上
    const left = { ok: false, error: '下断点的时候网页换了，这个函数没有下上' }, off = { ok: false, error: '下断点的时候记录停止了' }, now = this.hooks.script?.(p.scriptId);
    if (!this.active) return off;
    if (doc !== this.docs || (p.url ? now?.url && now.url !== p.url : p.hash && now?.hash && now.hash !== p.hash)) return left;
    try {
      const s = await this.sourceOf(p.scriptId);
      if (doc !== this.docs) return left;
      const from = s ? scriptOffset(s, p.start) : -1;
      // 不带大括号的箭头函数（(e) => f(e)；e => ({…}) 返回的是对象，不是函数体）：V8 给的返回位置在表达式后面一个字符，正好是这个函数结束的地方，end 不含它
      // ——原来一直问不到，这种函数只记参数、没有返回值（2026-12-15 在 Chrome 159 里实测）。不给 end，问到这个函数为止（restrictToFunction）。从 => 那里问：
      // 函数体又是一个函数的（k => m => f(k + m)），从函数体问，V8 给的是里面那个函数的
      const fn = s && from >= 0 ? functionAt(s.src, from) : -1;
      const arrow = s && from >= 0 ? bareArrow(s.src, from, fn) : -1, bare = arrow >= 0;
      const ask = bare ? placeAt(s!, arrow) : p.start;
      const got = await this.send('Debugger.getPossibleBreakpoints', { start: { scriptId: p.scriptId, ...ask }, ...(bare ? {} : { end: { scriptId: p.scriptId, ...p.end } }), restrictToFunction: true });
      const locs: any[] = Array.isArray(got?.locations) ? got.locations : [];
      if (!locs.length) return { ok: false, error: '这个函数里没有可以停的位置' };
      const stops = locs.filter((l) => l?.type !== 'return');
      // 执行时最先经过的那一处（for (x of list) 是 list，排第一个的 x 是每圈一次）
      const first = s && from >= 0 && stops.length ? firstPlace(s.src, from, stops.map((l) => scriptOffset(s, l))) : { i: 0, sure: false, loop: false };
      const entry = stops[first.i] ?? locs[0];
      let rets = p.kind === 'core' ? [] : capReturns(locs);
      if (bare && rets.length) {
        // 函数体又是一个函数的：返回的是那个函数，没有可记的；两个函数结束在同一处，V8 也分不开，不等它返回。从函数体问到的第一处不同，就是这种
        const inner = await this.send('Debugger.getPossibleBreakpoints', { start: { scriptId: p.scriptId, ...p.start }, restrictToFunction: true }).catch(() => null);
        if (inner?.locations?.length && !samePlace(inner.locations[0], locs[0])) rets = [];
      }
      const early = bare && rets.length > 0 && !await this.endsInArrow(p.scriptId, s!, from, locs);
      // 只有一个可以停的位置（空的函数）：入口和返回是同一处，在返回处一起读
      const single = rets.some((r) => samePlace(entry, r));
      const sure = !!s && !single && first.sure;
      const waits = !s || fn < 0 || suspends(s.src, fn) !== false;
      if (doc !== this.docs) return left;
      if (this.hasPoint(index, p, entry)) return { ok: false, error: '这个函数已经在记录了' };
      if (s && from >= 0) this.planned.set(index, { text: s, end: scriptOffset(s, p.end), fn, sid: String(p.scriptId), hash: this.hashOf(p.scriptId), entry: scriptOffset(s, entry), nth: first.i, rets: rets.map((r) => scriptOffset(s, r)), early, body: from, loop: first.loop, waits, gen: waits && !asyncOnly(s.src, fn), back: waits && first.loop && comesBack(s.src, from, scriptOffset(s, entry), scriptOffset(s, p.end)) });
      /** 按地址（哈希）下，V8 放进别的份时会挪的（见 Late） */
      const moves = (r: any): boolean => bare || (!!s && /\s/.test(s.src[scriptOffset(s, r)] ?? ''));
      // 停在入口时按位置下的；别的（空的）在挪了位置、内容变了的那一份里停在入口时，也按那一份的位置下（见 setReturns）
      const own = sure ? rets : !p.url && p.hash ? rets.filter(moves) : [];
      const l: Late | null = s && !single && rets.length ? { entry, rets: own, ins: new Map(), sure, entered: false, waits, early } : null;
      // 先记着：入口的断点一下好就可能停下
      if (l) this.late.set(index, l);
      const mine = { ...p, doc }, put = single ? null : this.setAt(index, mine, entry, 'entry').catch(() => null);
      if (put && first.loop) void this.settleEntry(index + ' ', put);
      const at = await put;
      // 现在就在的这几份，按地址下的撤掉时也要按编号下（见 wrongStop）
      const here = doc === this.docs;
      if (here) for (const sid of [String(p.scriptId), ...at ?? []]) this.copies.add(sid);
      let retOk = false;
      if (!sure) for (const r of rets) if (await this.setReturn(index, mine, r, early, moves(r))) retOk = true;
      if (l && sure) {
        // 入口没下上（那里已经有断点）：等不到停在入口的时候
        if (!at) l.sure = false;
        // 等答复的时候换了网页的，到新网页里停在入口时再下
        const ok = here ? await Promise.all((at?.length ? at : [p.scriptId]).map((sid) => this.returnsIn(index, l, sid))) : [!!at];
        if (ok.some(Boolean)) retOk = true;
      }
      if (!at && !retOk) return this.active ? { ok: false, error: '设不上断点（这个位置可能已经有断点）' } : off;
      return { ok: true, entry: !!at, ret: retOk };
    } catch (e: any) {
      return { ok: false, error: String(e?.message ?? e).slice(0, 160) };
    }
  }

  /**
   * 不带大括号的箭头函数（从 from 往后看，places 是它里面从那里往后能停的地方），结尾是不是它里面的另一个：从后往前，每个 => 后面问 V8 那里是哪个函数
   * ——第一处不是它自己的，就是里面的函数；最后一处（那个函数返回的地方）和它自己返回的地方一样的，就是。里面那个函数只有返回一处的（x => x + k），
   * 和字符串里的 => 分不开，看它是不是代码
   */
  private async endsInArrow(scriptId: string, s: ScriptText, from: number, places: any[]): Promise<boolean> {
    const own = new Set(places.map((l) => scriptOffset(s, l)));
    let end = -1;
    for (const x of own) if (x > end) end = x;
    for (let at = s.src.lastIndexOf('=>', end - 1), tries = 0; at >= from && tries < 8; at = s.src.lastIndexOf('=>', at - 1), tries++) {
      const got = await this.send('Debugger.getPossibleBreakpoints', { start: { scriptId, ...placeAt(s, at + 2) }, restrictToFunction: true }).catch(() => null);
      const l: number[] = (Array.isArray(got?.locations) ? got.locations : []).map((x: any) => scriptOffset(s, x));
      if (l.length && l[l.length - 1] === end && (!own.has(l[0]) || codeFrom(s.src, from, at))) return true;
    }
    return false;
  }

  /** CDP 给的这份脚本内容的哈希；没有给空串 */
  private hashOf(scriptId: string): string { return String(this.hooks.script?.(String(scriptId))?.hash ?? ''); }

  /**
   * 别的点记的就是这个函数：入口在同一处，脚本的地址（内容、编号）和内容都一样。同样的代码 eval 了两次的，面板按脚本编号认，当成两个交过来；断点按内容下，
   * 前一个在哪一份里都停得到。再加一个，一次调用记成两行，前一个的返回处也被占走了（2026-12-16 7b 核对）
   */
  private hasPoint(index: number, p: CallRecordPoint, entry: any): boolean {
    return [...this.bps.values()].some((b) => {
      const q = b.point === index || b.role !== 'entry' || !samePlace(b.at, entry) ? undefined : this.plan?.points[b.point], pl = this.planned.get(b.point);
      return !!q && !!pl && (q.scriptId === p.scriptId || (p.url ? q.url === p.url : !!p.hash && q.hash === p.hash)) && this.sameText(pl, p.scriptId);
    });
  }

  /** 这份脚本和计划时的那一份内容一样；没有哈希、手里也没有源码可比的当一样 */
  private sameText(pl: Planned, scriptId: string): boolean {
    if (scriptId === pl.sid) return true;
    const h = this.hashOf(scriptId);
    if (h && pl.hash) return h === pl.hash;
    const t = this.textNow(scriptId);
    return !t || t.src === pl.text.src;
  }

  /**
   * 停住的那一帧是不是记录的那个函数（2026-12-15 6d 在 Chrome 159 里核对出来的）。不是的时候：
   *  - 同一个地址、内容变了的脚本（每次加载都不一样的，写在网页里、上面的行数变了的）：断点落在了别的函数里，原来照样记成它
   *  - 函数体末尾又是一个函数的箭头函数（e => a ? f(e) : x => y），给前一个字符的位置时落在了里面那个函数里
   * 内容没变的比位置（从脚本开头数起：写在网页里的，上面的行数可能变了）；内容变了的比函数的名字和源码（sameFunction），认不出是同一个的不记。
   * 计划时没有源码、看不出函数位置的：当是。给 never 的：这个断点在内容一样的脚本里都停不到它
   */
  private async ours(bp: Bp, top: any): Promise<'yes' | 'no' | 'never'> {
    const index = bp.point;
    const climbed = this.climbedFn.get(index);
    // 往上找到的调用者：停在类里算出来的方法名上时，V8 给的是那个方法里能停的地方，返回的是那个方法——照样记，按停住的函数认（见 handle）
    if (climbed !== undefined) return !bp.early || fnPlace(top) === climbed ? 'yes' : 'never';
    const pl = this.planned.get(index), fl = top?.functionLocation;
    const sid = String(fl?.scriptId ?? top?.location?.scriptId ?? '');
    const scopes: any[] = Array.isArray(top?.scopeChain) ? top.scopeChain : [];
    if (!pl || !sid) return 'yes';
    // 最外层的代码（网页里别的一段脚本的）：不是函数。V8 也给它函数位置（那份脚本的开头；2026-12-16 5d 核对），靠作用域认：函数都有 local
    if (scopes.length && !scopes.some((x) => x?.type === 'local')) return 'no';
    if (!fl) return 'yes';
    if (this.sameText(pl, sid)) {
      const at = this.hooks.script?.(sid);
      const inside = (loc: any): number => scriptOffset(at ? { ...pl.text, line: at.startLine, column: at.startColumn } : pl.text, loc);
      // 停在计划的入口上的就是它：函数的位置以 V8 这时给的为准（看源码得出的看不出来时也有了）
      if (bp.role === 'entry' && inside(top.location) === pl.entry) { pl.fn = inside(fl); return 'yes'; }
      const moved = !!at && (at.startLine !== pl.text.line || at.startColumn !== pl.text.column);
      // 整份往上挪了的，按地址下的可能落在同一个函数的半中间
      if (moved && (bp.role === 'entry' || !top.returnValue)) return 'no';
      // 带大括号的函数，能停的地方都在它自己的大括号里面，不会和别的函数的重合
      if (pl.fn < 0 || (!moved && !this.atEnd(bp, pl)) || inside(fl) === pl.fn) return 'yes';
      return moved ? 'no' : 'never';
    }
    if (pl.fn < 0 || pl.end < 0) return 'yes';
    // 入口还要看停在哪里：按地址下的可能落在同一个函数的循环里（2026-12-16 5d 核对：只按函数记，第一次认对了，后面停在循环里的每圈都当成又调用了一次）
    const key = bp.role + index + ' ' + frameFn(top) + (bp.role === 'entry' ? ' ' + placeKey(top.location) : '');
    const had = this.checked.get(key);
    if (had !== undefined) return had ? 'yes' : 'no';
    const doc = this.docs, t = await this.sourceOf(sid);
    const a = t ? scriptOffset(t, fl) : -1;
    const b = t ? scriptOffset(t, scopes.find((x) => x?.type === 'local')?.endLocation) : -1;
    const same = !t || a < 0 || b <= a || sameFunction(pl.text.src, pl.fn, pl.end, t.src, a, b) && (bp.role !== 'entry' || await this.atEntry(pl, t, a, top));
    if (doc === this.docs) this.checked.set(key, same);
    return same ? 'yes' : 'no';
  }

  /**
   * 内容变了的脚本里，停在同一个函数上（a：它在这一份里的位置）：停的是不是计划的入口那一处。离函数开头一样远的就是；不一样的（里面的字符串长了短了）问 V8
   * 这个函数里能停的地方，看是不是同样的第几个。函数在文件里往上挪了一点，按地址下的会落在它的半中间，那时参数可能改过了
   */
  private async atEntry(pl: Planned, t: ScriptText, a: number, top: any): Promise<boolean> {
    if (scriptOffset(t, top.location) - a === pl.entry - pl.fn) return true;
    const from = top.functionLocation;
    const got = await this.send('Debugger.getPossibleBreakpoints', { start: { scriptId: String(from.scriptId ?? top.location?.scriptId ?? ''), lineNumber: from.lineNumber, columnNumber: from.columnNumber ?? 0 }, restrictToFunction: true }).catch(() => null);
    const stops: any[] = (Array.isArray(got?.locations) ? got.locations : []).filter((l: any) => l?.type !== 'return');
    return !stops.length || samePlace(stops[pl.nth], top.location);
  }

  /** 返回处的断点要停在函数结束的地方：不带大括号的箭头函数（见 Late） */
  private atEnd(bp: Bp, pl: Planned): boolean { return bp.role === 'return' && (!!bp.early || scriptOffset(pl.text, bp.at) === pl.end); }

  /**
   * 内容没变、却停在了别的函数里的断点：再停多少次也不是它，撤掉（见 ours）。给的是前一个字符的：函数体末尾那个函数里也有这个位置，下一次停在入口时换成
   * 它自己结束的地方再下；还不对的，不再等它返回
   */
  private misplaced(bp: Bp): void {
    const gone = [...this.bps.values()].filter((b) => b === bp || (bp.early && b.early && b.point === bp.point));
    for (const b of gone) this.drop(b);
    const l = this.late.get(bp.point), pl = this.planned.get(bp.point);
    if (bp.early && pl) pl.early = false;
    if (!l || bp.role !== 'return') return;
    if (bp.early) {
      for (const b of gone) if (b.byUrl && !l.rets.some((r) => samePlace(r, b.at))) l.rets.push(b.at);
      l.early = false;
      l.ins.clear();
      return;
    }
    l.rets = l.rets.filter((r) => !samePlace(r, bp.at));
    if (!l.rets.length) for (const k of [...l.ins.keys()]) l.ins.set(k, { done: Promise.resolve(false), asked: true });
  }

  /**
   * 断点停错了地方，不记。按编号下的，停得太频繁才不再记录它（见 tooHot）。按地址（哈希）下的，别的份里多半还是对的：
   *  - 内容一样、位置也没挪的一份里（按哈希下的返回处，V8 在每一份新的里都挪：2026-12-15 6d 核对，return 'end' 挪进了循环，一圈停一次）：撤掉，
   *    返回处改成停在入口时按编号下（见 Late）；停着的这一份、当初放对了地方的那几份现在就补上，没经过入口的那几次照样记得到
   *  - 内容变了的：返回处停错 WRONG_HITS 次，也改成停在入口时按编号下
   *  - 整份挪了位置的、入口落在别的代码里的（写在网页里的几段脚本共用网页的地址，刷新后上面多了几行，就落进另一段里）：停错 WRONG_HITS 次，按地址下的都撤掉，
   *    这份文档里每一份都按编号下（见 fill）；换了文档再按地址下一遍，位置多半又是原来的，加载当场就调用的也停得到。2026-12-16 5d 核对：落进别人的循环里，一圈停一次，原来按「太频繁」不再记录它，它自己那一份里的也丢了
   */
  private async wrongStop(bp: Bp, p: CallRecordPoint, top: any): Promise<void> {
    const l = this.late.get(bp.point), pl = this.planned.get(bp.point), sid = String(top.location?.scriptId ?? '');
    if (!bp.byUrl || !pl) { this.tooHot(bp.point, p); return; }
    const at = this.hooks.script?.(sid), same = this.sameText(pl, sid);
    const moved = !!at && (at.startLine !== pl.text.line || at.startColumn !== pl.text.column);
    if (bp.role !== 'return' || !l || l.sure || (same && moved)) {
      if (!pl.hash || !p.url) { this.tooHot(bp.point, p); return; }
      bp.wrong = (bp.wrong ?? 0) + 1;
      if (bp.wrong < WRONG_HITS) return;
      for (const b of [...this.bps.values()]) if (b.point === bp.point && b.byUrl) { this.drop(b); this.strays.push(b); }
      await Promise.all([...this.copies].flatMap((id) => this.fill(id)));
      return;
    }
    bp.wrong = (bp.wrong ?? 0) + 1;
    if (!same && bp.wrong < WRONG_HITS) return;
    if (!l.rets.some((r) => samePlace(r, bp.at))) l.rets.push(bp.at);
    const ids = [...(same ? [sid] : []), ...(bp.in ?? [])];
    await Promise.all([...new Set(ids)].map(async (id) => { l.ins.delete(id); return this.returnsIn(bp.point, l, id); }));
    this.drop(bp);
  }

  /** 撤掉一个断点 */
  private drop(bp: Bp): void {
    for (const [id, b] of [...this.bps]) {
      if (b === bp) this.unset(id, b);
    }
  }

  /**
   * 后台：调试器报了一份新的脚本（2026-12-16 5d 在 Chrome 里核对：写在网页里的脚本，刷新后上面多了几行，整份往下挪了，按地址下的断点还在原来的行列，
   * 落在上面那一段脚本里，或者哪里都没放上；这样的函数刷新后一次都记不到）。内容（哈希）和计划时一样，开始的位置、地址（文件名后面的 ?t= 每次不同）不一样的，
   * 照这一份的位置、按编号下：入口，和不一定先经过入口的函数的返回处（别的停在入口时再下，见 Late）。按地址下的撤掉了的（见 wrongStop），都一样的也下。
   * 同样的脚本在网页里有两份的，计划里有两份函数：一份脚本里一个函数只归其中一份。内容变了的见 fillChanged
   */
  onScript(scriptId: string): void {
    if (!this.active || !this.planned.size) return;
    const sid = String(scriptId);
    void Promise.all(this.fill(sid));
    void this.fillChanged(sid);
  }

  /** 内容和计划时一样的一份脚本里，该有断点、还没有的函数按编号下上（见 onScript）；不是这样的脚本不管 */
  private fill(sid: string): Promise<unknown>[] {
    const at = this.hooks.script?.(sid);
    if (!at?.hash) return [];
    const same = [...this.planned].filter(([i, pl]) => pl.hash === at.hash && pl.entry >= 0 && !!this.plan?.points[i]?.url);
    if (!same.length) return [];
    this.copies.add(sid);
    const out: Promise<unknown>[] = [];
    /** 按地址下的还在计划的位置上（入口撤掉又下回来的，可能换了位置，见 entryOn） */
    const asPlanned = (b: Bp): boolean => { const pl = this.planned.get(b.point); return b.role === 'return' || !pl || (!b.stray && scriptOffset(pl.text, b.at) === pl.entry); };
    const byUrl = new Set([...this.bps.values()].filter((b) => b.byUrl && asPlanned(b)).map((b) => b.point));
    const fnKey = (pl: Planned): string => pl.fn + ' ' + pl.entry;
    const byId = new Set([...this.bps.values()].filter((b) => !b.byUrl && b.in?.[0] === sid).map((b) => b.point));
    /** 这一份里已经按编号下了，或者按地址下的是对的 */
    const right = same.filter(([i, pl]) => byId.has(i) || (byUrl.has(i) && at.startLine === pl.text.line && at.startColumn === pl.text.column && (at.url === undefined || at.url === this.plan?.points[i]?.url)));
    const have = new Set(right.map(([, pl]) => fnKey(pl)));
    for (const [index, pl] of same) {
      if (have.has(fnKey(pl))) continue;
      have.add(fnKey(pl));
      out.push(...this.armIn(index, pl, sid, { ...pl.text, line: at.startLine, column: at.startColumn }));
    }
    return out;
  }

  /** 这一份脚本（t）里，这个函数按编号下断点。by：在这一份里往后挪了多少个字符 */
  private armIn(index: number, pl: Planned, sid: string, t: ScriptText, by = 0): Promise<unknown>[] {
    const out: Promise<unknown>[] = [], here = { scriptId: sid, doc: this.docs };
    // 入口和返回是同一处的（空的函数），只下返回
    if (!pl.rets.includes(pl.entry)) {
      const put = this.setAt(index, here, placeAt(t, pl.entry + by), 'entry').catch(() => null);
      if (pl.loop) void this.settleEntry(index + ' ' + sid, put);
      out.push(put);
    }
    if (!this.late.get(index)?.sure) for (const r of pl.rets) out.push(this.setReturn(index, here, placeAt(t, r + by), pl.early).catch(() => false));
    return out;
  }

  /**
   * 同一个地址、内容变了的脚本（写在网页里的，同一段里的 token 每次不一样）：函数自己的原文没变的，找到它现在的位置（见 movedTo），按编号下。2026-12-16 5d 核对：
   * V8 按原来的行列在前后找，上面又多了几行的就找不到，一百页里漏了一百多次。源码取来要一两毫秒，加载当场就调用的来不及。
   * 刷新后才多出来的一段里也可能有一样的函数，所以前后紧挨着的代码也要对得上；开始记录时的那份文档里就分不清是哪一处的不找（见 noteOthers）。找到的其实在注释、字符串里的，V8 放不到那一处，撤掉（见 setAt）
   */
  private async fillChanged(sid: string): Promise<void> {
    const at = this.hooks.script?.(sid);
    if (!at?.hash || !at.url) return;
    const want = [...this.planned].filter(([i, pl]) => pl.twin === false && pl.hash !== at.hash && this.plan?.points[i]?.url === at.url);
    if (!want.length) return;
    const src = await this.rawSource(sid), now = this.hooks.script?.(sid), have = new Set<number>();
    // 等源码的时候刷新了（编号可能给了别的脚本）
    if (!src || now?.hash !== at.hash) return;
    const t: ScriptText = { src, starts: lineStarts(src), line: now.startLine, column: now.startColumn };
    for (const [index, pl] of want) {
      // 停止了、这个函数不再记录了
      if (!this.active || this.planned.get(index) !== pl) continue;
      const is = (b: string): number => movedTo(pl.text.src, pl.fn, pl.body, pl.end, b);
      const fn = is(src);
      if (fn < 0 || have.has(fn) || is(pl.text.src) !== pl.fn) continue;
      have.add(fn);
      this.armIn(index, pl, sid, t, fn - pl.fn);
    }
  }

  /**
   * 刷新后要在内容变了的脚本里按原文找函数的（见 fillChanged），趁开始记录时的这份文档还在，先在同一个地址的别的脚本（写在网页里的几段）里照样找一遍：
   * 那里也找得到的（同一段模板写了几份），刷新后分不清是哪一份，不找。
   * from：从第几个函数起（记录中途加进来的）。doc：它们是在第几个网页里下的：这以后换了网页，旧的那些脚本看不到了，分不清，也不找
   */
  private async noteOthers(from: number, doc = this.docs): Promise<void> {
    const list = [...this.planned].filter(([i, pl]) => i >= from && !!pl.hash && pl.fn >= 0 && !!this.plan?.points[i]?.url);
    for (const url of new Set(list.map(([i]) => this.plan!.points[i].url!))) {
      const there = await Promise.all((this.hooks.scriptsAt?.(url) ?? []).map(async (id) => ({ at: this.hooks.script?.(id), src: await this.rawSource(id) })));
      if (!this.active || doc !== this.docs) return;
      for (const [i, pl] of list) {
        if (this.plan?.points[i]?.url !== url || !there.length) continue;
        // 内容、位置都一样的是它自己（同一个文件加载了两次）。取不到源码的说不准，当有
        pl.twin = there.some(({ at, src }) => !(at?.hash === pl.hash && at.startLine === pl.text.line && at.startColumn === pl.text.column) && (src === null || movedTo(pl.text.src, pl.fn, pl.body, pl.end, src) !== -1));
      }
    }
  }

  /**
   * 一份脚本的源码；取不到给 null。2026-12-18 lark（app.js 5 MB，后台没留它的源码）：往上找到调用者时每加一批都要对着同一个地址的几份脚本看一遍（见 noteOthers），
   * 原来每次都重新取：点一次登录停了 44 次、取了 47 次源码，每次停一百多毫秒。取过的按编号、哈希和第几个网页留几份（见 RAW_KEEP_CHARS）
   */
  private async rawSource(scriptId: string): Promise<string | null> {
    const at = this.hooks.script?.(scriptId);
    if (at?.source) return at.source;
    const key = this.docs + ':' + scriptId + ':' + (at?.hash ?? '');
    const kept = this.raws.get(key);
    if (kept !== undefined) return kept;
    try {
      const r = await this.send('Debugger.getScriptSource', { scriptId });
      const src = typeof r?.scriptSource === 'string' ? r.scriptSource : null;
      if (src && src.length <= RAW_KEEP_CHARS) {
        this.raws.set(key, src);
        let total = 0;
        for (const v of this.raws.values()) total += v.length;
        for (const [k, v] of this.raws) { if (total <= RAW_KEEP_CHARS || this.raws.size <= 1) break; this.raws.delete(k); total -= v.length; }
      }
      return src;
    } catch { return null; }
  }

  /**
   * 下一个断点：有地址的按地址，eval 出来的按 CDP 的哈希（2026-12-15：同样的代码再 eval 一次也停得到；和按地址的一样，刷新后也还在），别的按脚本编号。
   * 返回放进了哪几份脚本（编号）；没下上的给 null。exact：放进别的份时不能挪的；early：给前一个字符的位置（都见 Late）。
   * p.doc：脚本编号是第几个网页里的（见 docs）。按编号下的，换了网页就不下了：那个编号可能给了别的脚本
   */
  private async setAt(index: number, p: { scriptId: string; url?: string; hash?: string; doc?: number }, loc: any, role: Bp['role'], how: { early?: boolean; exact?: boolean; extra?: boolean } = {}): Promise<string[] | null> {
    const at = { lineNumber: Number(loc.lineNumber), columnNumber: Number(loc.columnNumber ?? 0) };
    const pos = how.early ? { ...at, columnNumber: at.columnNumber - 1 } : at;
    const byUrl = !!(p.url || p.hash), doc = this.docs;
    if (!byUrl && p.doc !== undefined && p.doc !== doc) return null;
    if (!byUrl) this.dropSite(placeKey({ scriptId: p.scriptId, ...pos }));
    let r: any, via: string | undefined;
    try {
      r = byUrl ? await this.put('Debugger.setBreakpointByUrl', { ...(p.url ? (how.exact ? { urlRegex: exactUrl(p.url) } : { url: p.url }) : { scriptHash: p.hash }), ...pos, ...this.stopWhen(index) })
        : await this.put('Debugger.setBreakpoint', { location: { scriptId: p.scriptId, ...pos }, ...this.stopWhen(index) });
    } catch (e) {
      via = byUrl || role !== 'return' ? undefined : this.mateAt(index, p.scriptId, at, !!how.early);
      if (!via) throw e;
      r = { breakpointId: via };
    }
    const id = String(r?.breakpointId ?? '');
    if (!id) return null;
    // 等答复的时候换了网页：按编号下的随旧网页没了，也可能到了新网页里才执行，下到编号一样的另一份脚本上
    if (!byUrl && doc !== this.docs) { if (!via) this.discard(id); return null; }
    const placed: any[] = byUrl ? (Array.isArray(r.locations) ? r.locations : []) : r.actualLocation ? [{ ...r.actualLocation, scriptId: p.scriptId }] : [];
    // 下好的时候这个函数已经不记了（当时的断点都撤掉了），或者返回处没放在那一处（同一个地址、内容变了的脚本；函数体只有一个字符的箭头函数，
    // 前一个字符就是入口）：撤掉
    if (this.muted.has(index) || (role === 'return' && (!byUrl || how.early) && placed.some((x) => String(x?.scriptId ?? '') === p.scriptId && !samePlace(x, at)))) {
      if (via) return null;
      this.retire(id);
      void this.send('Debugger.removeBreakpoint', { breakpointId: id }).catch(() => undefined);
      return null;
    }
    const there = byUrl ? placed.map((x) => String(x?.scriptId ?? '')).filter(Boolean) : [p.scriptId];
    this.bps.set(via ? via + ' + ' + index : id, { point: index, role, byUrl, at, ...(via ? { via } : {}), ...(how.early ? { early: true } : {}), ...(how.exact ? { exact: true } : {}), ...(how.extra ? { extra: true } : {}), ...(byUrl ? { old: there } : {}), in: byUrl ? placed.filter((x) => doc === this.docs && samePlace(x, at)).map((x) => String(x?.scriptId ?? '')) : [p.scriptId] });
    return there;
  }

  /** 这个函数的断点什么时候停（见 UNLESS_REFOCUS、UNLESS_INPUT）：肯定不会停在半路的才加条件，看不出来的每次都停 */
  private stopWhen(index: number): { condition?: string } { return (this.planned.get(index)?.waits ?? this.waiting.get(index)) === false ? { condition: this.guessed(index) || this.plan?.points[index]?.far ? UNLESS_INPUT : UNLESS_REFOCUS } : {}; }

  /**
   * V8 在同一处只让下一个按编号的断点。往上找到的调用者（见 climb）本来就是要记的函数时，返回处两边都要：一边记参数和返回值，一边告诉面板、接着往里追它调用的函数。
   * 合用先下的那一个（2026-12-16 7b 核对：不合用的话，后下的那一边一次都等不到返回）。给出它的编号；两边都不是、都是往上找到的，不合用
   */
  private mateAt(index: number, scriptId: string, at: any, early: boolean): string | undefined {
    const id = [...this.bps].find(([, b]) => !b.byUrl && !b.via && b.role === 'return' && b.in?.[0] === scriptId && !!b.early === early && samePlace(b.at, at))?.[0];
    return id && this.usesOf(id).every((b) => this.climbedIdx.has(b.point) !== this.climbedIdx.has(index)) ? id : undefined;
  }

  /** 这个断点是哪几个点的（合用的不止一个，见 mateAt） */
  private usesOf(id: string): Bp[] {
    const b = this.bps.get(id);
    return b ? [b, ...[...this.bps.values()].filter((x) => x.via === id)] : [];
  }

  /** 撤掉一个点的一个断点（id：bps 里的）。合用的，别的点还要，断点留着 */
  private unset(id: string, b: Bp): void {
    this.bps.delete(id);
    if (b.via) return;
    const next = [...this.bps].find(([, x]) => x.via === id);
    if (next) { this.bps.delete(next[0]); delete next[1].via; this.bps.set(id, next[1]); return; }
    this.retire(id);
    void this.send('Debugger.removeBreakpoint', { breakpointId: id }).catch(() => undefined);
  }

  /** 一个返回处的断点，下上了没有。early：先给前一个字符的位置，放到的不是返回处再照原位置下（见 Late） */
  private async setReturn(index: number, p: { scriptId: string; url?: string; hash?: string; doc?: number }, r: any, early: boolean, exact = false, extra = false): Promise<boolean> {
    if (early && Number(r.columnNumber ?? 0) > 0 && await this.setAt(index, p, r, 'return', { early, exact: true }).catch(() => null)) return true;
    return !!(await this.setAt(index, p, r, 'return', { exact, extra }).catch(() => null));
  }

  /** 这一份脚本里这个函数返回处的断点（Late 的 rets）下上了没有；没下过就现在下。top：正停在它的入口（那一帧） */
  private async returnsIn(index: number, l: Late, scriptId: string, top?: any): Promise<boolean> {
    const had = l.ins.get(scriptId);
    if (had && (had.asked || !top || await had.done)) return had.done;
    // 脚本报上来时已经按这一份的位置下好了（见 onScript）
    if (top && [...this.bps.values()].some((b) => b.point === index && b.role === 'return' && !b.byUrl && b.in?.[0] === scriptId)) return true;
    const now = { done: this.setReturns(index, l, scriptId, top), asked: !!top };
    l.ins.set(scriptId, now);
    return now.done;
  }

  private async setReturns(index: number, l: Late, scriptId: string, top?: any): Promise<boolean> {
    const here = { scriptId, doc: this.docs };
    const put = (rets: any[]): Promise<boolean[]> => Promise.all(rets.map((r) => this.setReturn(index, here, r, l.early)));
    // 内容变了的脚本（写在网页里的，上面的行数变了的也是）：位置对不上，问这一份里它的返回处（从函数开始的地方问：停住的地方可能是它里面另一个函数的开头）
    const pl = this.planned.get(index);
    let ok = top && (!samePlace(top.location, l.entry) || (pl && !this.sameText(pl, scriptId))) ? [false] : await put(l.rets);
    if (top && ok.includes(false) && here.doc === this.docs) {
      const from = top.functionLocation ?? top.location;
      try {
        const got = await this.send('Debugger.getPossibleBreakpoints', { start: { scriptId, lineNumber: from.lineNumber, columnNumber: from.columnNumber ?? 0 }, restrictToFunction: true });
        ok = [...ok, ...await put(capReturns(Array.isArray(got?.locations) ? got.locations : []))];
      } catch { /* 问不到 */ }
    }
    return ok.some(Boolean);
  }

  /**
   * 开始记录时下好的断点里，返回处的撤掉，等停在入口时再下（见 Late）：之后进去的每一次都先停在入口，返回时都停得到。下断点的那一刻正在执行、还没返回的
   * 停不到入口，所以返回处的先都下好，确认那些调用都执行完了再撤。确认的办法：下断点的命令 V8 会插在正在执行的代码中间处理，这一条（求一个不存在的
   * 调用帧）要等代码执行完；停着时也会处理，报的错不同。报「没有停着」就是这时没有代码在执行（Chrome 159 实测：页面一段 1.5 秒的脚本执行到一半时，
   * 下断点 2 毫秒就好，这一条等到它停下才有答复）。停在 await、yield 上的不算在执行，async 函数、生成器的这时不撤
   */
  private async deferReturns(): Promise<void> {
    const list = [...this.late].filter(([, l]) => l.sure);
    if (!list.length) return;
    for (let tries = 1; ; tries++) {
      const idle = await this.pageIdle();
      if (!this.active) return;
      if (idle) break;
      // 正停着（多半是记录自己的暂停）：过一会儿再问，问几次还停着就不撤了
      if (idle === null || tries >= 5) return;
      await new Promise<void>((r) => setTimeout(r, 200));
    }
    for (const [i, l] of list) if (this.late.get(i) === l && l.sure && !l.waits && !l.entered) { l.ins.clear(); this.removeBps(i, 'return'); }
  }

  /** 返回 true：这次暂停是记录用的，已处理（不交给面板）。同一处还有用户自己的断点时照常交给面板，这里只读、不继续 */
  onPaused(params: any): boolean {
    const gen = ++this.pauseGen;
    this.stopNo = params?.obStop;
    const mine = this.route(params, gen);
    // 2026-12-15：记录造成、要放行的暂停，到时一定放行（见 PAUSE_GUARD_MS）。交给面板的（同一处有用户的断点）不管
    if (mine) { this.since = Date.now(); this.guard(gen); }
    return mine;
  }

  /** 这次暂停交给哪一段读（排进读值的队列）；返回 true：记录造成、读完放行 */
  private route(params: any, gen: number): boolean {
    // 加在新文档最前面的那句 debugger：给盯着的函数重新下断点，然后继续（记录已经结束的也直接继续）
    if (isFirstStatementPause(params)) {
      this.queue(gen, () => this.onFirstStatement(params, gen));
      return true;
    }
    // 2026-12-07 gdtv.cn：撤不掉、还留在 WASM 模块里的断点（停止记录前页面刷新过）：直接继续，不交给面板
    if (this.leftovers.matches(params)) {
      this.queue(gen, () => this.resumeIf(gen));
      return true;
    }
    // 刷新后沿用的 WASM 脚本：刷新前下的断点还在，停下时报不出编号（hitBreakpoints 是空的）：按位置认
    if (this.active && noHits(params)) {
      const at = wasmPauseAt(params);
      const bp = at ? this.wasmAt.get(at) : undefined;
      if (bp) {
        this.queue(gen, () => this.handleWasm(params, [bp], true, gen));
        return true;
      }
    }
    // 2026-12-18：记录自己设的「脚本开始执行前」的断点（见 evalSites）：在新 eval 出来的那一份里下好断点再继续
    // 到时已经撤了的（见 EVAL_WAIT_MS）也只是继续（cdp-client 只把本插件设了插桩断点时的插桩暂停交过来）
    if (params?.reason === 'instrumentation') {
      this.queue(gen, () => this.onEvalEntry(params, gen));
      return true;
    }
    let hits: string[] = Array.isArray(params?.hitBreakpoints) ? params.hitBreakpoints.map(String) : [];
    const evalHit = hits.find((h) => this.ebps.has(h));
    if (evalHit) {
      hits = hits.filter((h) => !this.ebps.has(h));
      this.queue(gen, () => this.onEvalSite(this.ebps.get(evalHit)!, !hits.length, gen));
      if (!hits.length) return true;
      // 同一处还有别的断点（记录的、用户的）：照常交给它们，由它们继续
      params = { ...params, hitBreakpoints: hits };
    }
    // 停在问「执行完没有」的小函数里（见 afterTask）。按地址下的，编号的结尾就是地址：断点的答复还没到、记录已经停了的也认得
    if (hits.some((h) => h === this.over?.id || h.endsWith(':' + OVER_URL))) {
      this.queue(gen, () => this.handleOver(gen));
      return true;
    }
    /** 停在了哪几处调用的地方（见 LoopCall）；撤掉了的和这些，都是记录自己的 */
    const sites = [...this.sites].filter(([, x]) => x.id && hits.includes(x.id));
    const own = (h: string): boolean => this.retired.has(h) || sites.some(([, x]) => x.id === h);
    // WASM 导出函数的入口、出口
    const wasmHits = hits.filter((h) => this.wasmBps.has(h));
    if (wasmHits.length) {
      const foreign = hits.some((h) => !this.wasmBps.has(h) && !this.bps.has(h) && !this.wbps.has(h) && !own(h)), at = wasmHits.map((h) => this.wasmBps.get(h)!);
      this.queue(gen, () => this.handleWasm(params, at, !foreign, gen));
      return !foreign;
    }
    const prim = hits.filter((h) => this.pbps.has(h));
    if (prim.length) {
      // 先取出来：轮到它的时候，前一次停下可能已经把断点撤了（见 disarmPrims）
      const foreign = hits.some((h) => !this.pbps.has(h) && !own(h)), at = this.pbps.get(prim[0])!;
      this.queue(gen, () => this.handlePrim(params, at, !foreign, gen));
      return !foreign;
    }
    const watched = hits.filter((h) => this.wbps.has(h));
    if (watched.length) {
      const foreign = hits.some((h) => !this.wbps.has(h) && !this.bps.has(h) && !own(h));
      const plain = hits.filter((h) => this.bps.has(h)), at = watched.map((h) => this.wbps.get(h)!);
      // 同一处既是盯着的函数又是记录的加密函数的不会有（盯的是浏览器自带的、页面换上去的 XMLHttpRequest、fetch）：只按盯着的读
      this.queue(gen, () => this.handleWatch(params, at, !foreign && !plain.length, gen));
      if (plain.length) this.handleHits(params, plain, !foreign, gen);
      return !foreign;
    }
    const ours = hits.filter((h) => this.bps.has(h));
    const gone = hits.filter((h) => !this.bps.has(h) && own(h));
    if (ours.length === 0 && gone.length === 0) return false;
    const foreign = hits.length > ours.length + gone.length;
    if (!this.active || (ours.length === 0 && !sites.length)) {
      // 已经停止记录、或命中的都是刚撤掉的断点：不记，直接继续（同一处还有用户自己的断点时交给面板）
      if (foreign) return false;
      this.queue(gen, () => this.resumeIf(gen));
      return true;
    }
    this.handleHits(params, ours, !foreign, gen, sites.map(([k]) => k));
    return !foreign;
  }

  /** 停在记录的函数的入口、返回处（ids：哪几个断点）、调用它的那几处（sites）：排队去读。断点到轮到它的时候才取：前一次停下时可能撤了、换了 */
  private handleHits(params: any, ids: string[], resume: boolean, gen: number, sites: string[] = []): void {
    let hit: Bp[] = [];
    this.queue(gen, () => this.handle(params, hit = ids.flatMap((h) => this.usesOf(h)), resume, gen, sites), () => this.unseen(params, hit, gen));
  }

  /** 继续运行：这次暂停之后又停过（页面跳转时旧的暂停已经被浏览器结束了）就不发，免得把新的那次暂停放走 */
  private async resumeIf(gen: number): Promise<void> {
    if (gen !== this.pauseGen || this.resumedGen === gen) return;
    this.goesOn(gen);
    try { await this.hooks.quiet('Debugger.resume', this.stopNo); } catch { /* 已经继续 */ }
  }

  /** 这次暂停是旧网页的（见 docs），或者拖得太久、后面的已经在读了（见 bounded）：什么都不再往记着的里面写 */
  private past(gen: number): boolean { return gen <= this.lastGen || this.stuck.get(gen) === 'left'; }

  /** 排进读值的队列。轮到的时候网页已经换了的，不读：它已经结束了，编号、对象都是旧网页的。left：读它的那一段不等了的时候做什么（见 bounded） */
  private queue(gen: number, read: () => Promise<void>, left?: () => void): void {
    this.busy = this.busy.then(() => (this.past(gen) ? undefined : this.bounded(read, gen, left)));
  }

  /** 这次暂停已经结束了：用户点了继续、到时先放行了（见 rescue）、网页换了；后一次已经到了（暂停有编号的，见 cdp-client 的 obStop：一次只停一处） */
  private ended(gen: number): boolean { return gen <= this.resumedGen || (gen < this.pauseGen && this.stopNo !== undefined); }

  /**
   * 停着的时候读值（gen：第几次暂停）。这次暂停结束以后才答复的不要，已经结束了的不再问：页面接着执行，里面可能改过了；求值的更不能要，V8 只认是第几层
   * （callFrameId 里没有是哪一次暂停，2026-12-16 7b 实测），晚到的在后一次暂停的那一帧里求，求出来的是别的调用的。拖得太久的不再等（见 bounded）。
   * 没读到的记在 missed 里，写那一行的地方照它说明。snap：读的是停下那一刻各层变量的拷贝（scopeChain 里的对象），结束以后读到的也还是那时的
   */
  private async read(gen: number, method: string, params: any, snap = false): Promise<any> {
    const over = (): boolean => this.stuck.has(gen) || (!snap && this.ended(gen));
    if (!over()) {
      try {
        const r = await Promise.race([this.send(method, params), ...(this.cut ? [this.cut] : [])]);
        if (!over()) return r;
      } catch (e) { if (!this.ended(gen)) throw e; }
    }
    this.missed.add(gen);
    throw new Error(CUT);
  }

  private guard(gen: number): void {
    this.unguard();
    this.guardTimer = setTimeout(() => { this.guardTimer = null; this.rescue(gen); }, PAUSE_GUARD_MS);
  }

  private unguard(): void {
    if (this.guardTimer) { clearTimeout(this.guardTimer); this.guardTimer = null; }
  }

  /**
   * 页面被别人继续了（用户在 DevTools 里按了继续、页面跳转结束了暂停）。记录自己发的继续报不到这里：cdp-client 发之前先记下要吞掉的那一次
   * Debugger.resumed（swallowResumed），发失败了再减回去。这次暂停算放行过了：读完、到时都不再发「继续」，免得落到下一次暂停上
   * （用户的断点、新文档最前面那次；2026-12-15 7b 复核）。只会标记当前这次：Debugger.resumed 总是先于下一次 Debugger.paused 到达
   */
  onResumed(): void {
    this.goesOn(this.pauseGen);
  }

  /** 第 gen 次停下到此为止：停着的这一段不算页面自己运行的时间（读它的可能更晚才完，见 rescue）。停在用户的断点上、交给面板的，用户看多久都算在里面，不因此说哪个函数太频繁 */
  private goesOn(gen: number): void {
    this.resumedGen = gen;
    this.unguard();
    if (this.since) this.pausedTotal += Date.now() - this.since;
    this.since = 0;
  }

  /** 页面自己运行到什么时候了（毫秒；停着的时候是停下那一刻），看「太频繁」用 */
  private pageTime(): number { return (this.since || Date.now()) - this.pausedTotal; }

  /** 到时还没放行（见 PAUSE_GUARD_MS）：先放行，读到一半的那一次记到哪算哪（之后的读取在已经继续的页面上出错，不记） */
  private rescue(gen: number): void {
    if (gen !== this.pauseGen || this.resumedGen === gen) return;
    this.goesOn(gen);
    this.rescued++;
    if (this.rescued <= 3 || this.rescued % 20 === 0) this.hooks.log('warn', '记录加密调用：读一次调用用了 ' + PAUSE_GUARD_MS / 1000 + ' 秒还没读完，先让页面继续（这一次记到哪算哪；第 ' + this.rescued + ' 次）');
    void this.hooks.quiet('Debugger.resume', this.stopNo).catch(() => undefined);
  }

  /**
   * 放掉读值时留下的对象（GROUP）。只有最新那次暂停的读取放：读得慢的那一次被 bounded 放过以后才读完，这时后一次暂停的读取可能正拿着
   * 同一组里的对象读参数、局部变量，放掉了那边就读不到（2026-12-15 7b 复核）。最新的那次读完时一起放；停止记录时也放
   */
  private releaseGroup(gen: number): void {
    if (gen !== this.pauseGen) return;
    void this.send('Runtime.releaseObjectGroup', { objectGroup: GROUP }).catch(() => undefined);
  }

  /**
   * 读值的队列里的一项最多等 CHAIN_MAX_MS：卡住的那一次不挡住后面的暂停（它自己到时也会被放行，见 rescue）。到时还没答复的读取都不再等（见 read），它马上收尾，
   * 后面的才开始读——那一行总在它返回以前就记着。2026-12-16 5d 核对：原来不等它收尾就往下读，读一次要 3 秒的，那一行来晚了，领走了同一处下一次调用的返回值。
   * 收尾时下断点的命令也迟迟不答复的，再等 WRAP_UP_MS 就不等了（left）：它以后什么都不再写（见 past）。它停在的那一处没记上，以后停到的不一定是刚进去（见 settleEntry）。
   * 停在用户自己的断点上、还没点继续的，后面没有别的在等，不急。gen：第几次暂停；0：不是停下时的（新报上来的 WASM 模块下断点）
   */
  private bounded(read: () => Promise<void>, gen = 0, left?: () => void): Promise<void> {
    return new Promise<void>((resolve) => {
      let t: ReturnType<typeof setTimeout>, cut: () => void = () => undefined;
      this.cut = new Promise<never>((_, no) => { cut = () => no(new Error(CUT)); });
      this.cut.catch(() => undefined);
      const leave = (): void => {
        this.stuck.set(gen, 'left');
        // 旧网页的那一次，新网页里没有漏什么
        if (gen > this.lastGen) {
          this.skipped = true;
          for (const c of this.loops) c.loose = true;
          for (const [i, pl] of this.planned) if (pl.loop) void this.settleEntry(i + ' ', Promise.resolve());
          left?.();
        }
        resolve();
      };
      const late = (): void => {
        if (!gen) { resolve(); return; }
        if (this.active && !this.ended(gen)) { t = setTimeout(late, WRAP_UP_MS); return; }
        this.stuck.set(gen, 'cut');
        cut();
        t = setTimeout(leave, WRAP_UP_MS);
      };
      t = setTimeout(late, CHAIN_MAX_MS);
      const done = (): void => { clearTimeout(t); this.stuck.delete(gen); this.missed.delete(gen); resolve(); };
      read().then(done, done);
    });
  }

  /** 页面的一段代码刚执行完，下一段还没开始（见 afterTask）：撤着的入口趁这时下回来 */
  private async handleOver(gen: number): Promise<void> {
    try {
      if (this.active) await this.loopsOver([], [], true, gen);
    } finally {
      await this.resumeIf(gen);
      this.noteNoise([]);
    }
  }

  /** sites：停在了哪几处调用的地方（见 LoopCall） */
  private async handle(params: any, hit: Bp[], resume: boolean, gen: number, sites: string[] = []): Promise<void> {
    const plan = this.plan;
    /** 这次停在了哪几个猜的函数上（见 watchStall） */
    const guessed = new Set<number>();
    /** 停下时调用栈有几层；deep：DEEP_FRAMES 层以上，这里不往上找调用者、不盯内置函数（见 DEEP_FRAMES 前的说明） */
    let depth = 0;
    let deep = false;
    /** 这次停在它的返回处、以后可能不会再执行的（见 dropOnce） */
    const ended: number[] = [];
    /** 这次停下真的是在哪几个函数里（按哈希、按位置各下了一份的，同一处命中两个断点，算一次） */
    const done = new Set<string>();
    /** 撤、下断点的，读的时候一起做，继续运行之前做完 */
    const later: Promise<void>[] = [];
    /** 这次返回，函数自己的那个点（不是往上找到的）记在了哪一条里，返回的值不值得往里追；没有 row：没记上，不另记 */
    let kept: { row?: CallRecordRow; worth: boolean } | undefined;
    try {
      const top = params.callFrames?.[0];
      if (!plan || !top) return;
      const stack: any[] = Array.isArray(params.callFrames) ? params.callFrames : [];
      depth = stack.length;
      deep = depth >= DEEP_FRAMES;
      if (this.loops.length || sites.length) await this.loopsOver(stack, sites, true, gen);
      // 同一处既是一个函数的返回、又是另一个的入口时：先记返回。两个点都是它的（见 mateAt）：先看它自己的那个
      const early = (b: Bp): number => (b.role === 'entry' ? 2 : this.climbedIdx.has(b.point) ? 1 : 0);
      for (const bp of [...hit, ...this.ownReturn(hit, stack)].sort((a, b) => early(a) - early(b))) {
        const p = plan.points[bp.point];
        if (!p || this.muted.has(bp.point) || done.has(bp.role + bp.point)) continue;
        // 和后一句并成一处的返回处（见 pickReturns）：没有返回值的，停在了后一句上
        if (bp.extra && !top.returnValue) { this.spare(bp.point); continue; }
        if (!bp.extra && (p.kind === 'shape' || p.kind === 'traced')) guessed.add(bp.point);
        // V8 把按地址（哈希）下的放到了别的语句上（见 Late），不是返回；停住的不是它（见 ours）：不记。这一份脚本内容变了的，别的份里还是对的，断点留着，停得太频繁才撤
        const mine = bp.role === 'return' && !top.returnValue && bp.at && !samePlace(top.location, bp.at) ? 'no' : await this.ours(bp, top);
        // 等答复的时候网页换了（见 docs）。下面每等一次都要看
        if (this.past(gen)) return;
        if (mine !== 'yes') { if (mine === 'never') this.misplaced(bp); else await this.wrongStop(bp, p, top); continue; }
        done.add(bp.role + bp.point);
        if (bp.role === 'entry') {
          // 返回处的断点这一份脚本里还没下的，现在（页面停着）下
          if (bp.byUrl) (bp.right ??= new Set()).add(String(top.location?.scriptId ?? ''));
          const l0 = this.late.get(bp.point);
          if (l0) l0.entered = true;
          const armed = !!l0 && await this.returnsIn(bp.point, l0, String(top.location?.scriptId ?? ''), top);
          if (this.past(gen)) return;
          const at: OpenCall = { depth: stack.length, fn: frameFn(top), below: callersOf(stack), gen };
          const loop = this.planned.get(bp.point)?.loop ? this.planned.get(bp.point) : undefined;
          let call: LoopCall | undefined;
          if (loop) {
            const here = placeOf(top.location), seen = this.entered.get(bp.point) ?? new Map<string, any>();
            // 下断点时它可能已经在转圈了（见 settleEntry）：停到过一次以后就知道它在不在执行。按地址下的、这一份加载以前就下好的也停在这里，每次进去就都停到了
            // （2026-12-16 5d 核对：要记住是这一份：入口撤了又下回来，它就不是「加载以前下好的」了，新网页里的第二次调用少记了参数）。有哪一次停下没记上的（skipped）不算：可能就是进去的那一次
            const sid = here.scriptId, keys = [bp.point + ' ', bp.point + ' ' + sid];
            if (!this.skipped && hit.some((b) => b.point === bp.point && b.role === 'entry' && b.byUrl && !b.old?.includes(sid))) for (const k of keys) this.blind.get(k)?.add(sid);
            const unknown = keys.filter((k) => this.blind.has(k) && !this.blind.get(k)!.has(sid) && this.blind.delete(k)).length > 0;
            // 绕回来的不算又调用了一次（见 tooHot）。圈数多的撤掉入口（见 entryOff）：停在半路以后每次接着执行都还要停一回的，照样算「太频繁」
            if (this.again(bp.point, at, stack, params.asyncStackTrace?.description)) {
              if ((this.once.has(bp.point) || this.manyRounds(bp.point)) && !(loop.back && this.tooHot(bp.point, p))) await this.entryOff(bp.point, top);
              continue;
            }
            call = this.loopIn(bp.point, at, stack);
            this.entered.set(bp.point, seen.set(here.scriptId, { ...here, fn: at.fn }));
            // 盯着的（调用处的断点、「执行完没有」）都好了页面才能继续。没好就先放行了的：同一处又进去一次看不出来（见 mayBeOther）
            const c = call;
            later.push((this.once.has(bp.point) ? this.entryOff(bp.point, top) : Promise.all([this.afterTask(top), this.keepSites()])).then(() => { c.loose = this.ended(gen); }));
            // 这一次进去时的参数不知道：不记
            if (unknown) { call.unknown = true; this.running(bp.point, stack); continue; }
          }
          if (p.kind === 'core' && this.insideRecorded(bp.point, p, stack)) continue;
          if (p.kind === 'shape' && this.insideKnown(bp.point, p, stack, true)) { this.doubt.add(bp.point); this.older(bp.point, stack, gen); continue; }
          const hasReturn = armed || (!l0?.sure && [...this.bps.values()].some((b) => b.point === bp.point && b.role === 'return'));
          if (this.tooHot(bp.point, p)) continue;
          if (p.kind === 'shape' && !deep) await this.climb(params, bp.point, gen);
          // 记录中途加进来的函数：进去时不读，返回时看返回值（见 LAZY_MIN_TEXT）
          const lazy = hasReturn && this.lazy(bp.point, p);
          const row = lazy ? await this.bareRow(params, bp.point, p, gen) : await this.readEntry(params, bp.point, p, gen);
          // 没读完的（见 CUT）：in 就是进去时的
          if (row.partial) row.late = false;
          if (this.mayGoOn(bp.point, stack, params.asyncStackTrace?.description)) { row.unseen = true; if (!lazy) { this.settled(bp.point, row, '可能是停在半路、接着执行的一次'); delete row.late; } }
          if (!hasReturn) await this.resolveCallees(top, bp.point, p, gen);
          if (hasReturn && this.past(gen)) { this.noReturn(row); if (this.stuck.has(gen)) row.note = CUT + '，返回值没有记'; this.push(row); return; }
          if (hasReturn) {
            const l = this.open.get(bp.point) ?? [];
            l.push(row);
            this.openAt.set(row, at);
            if (l.length > 64) { this.push(l.shift()!); this.doubt.add(bp.point); }
            this.open.set(bp.point, l);
            if (call) call.row = row;
            if (p.prims && !deep && this.primsWanted()) { this.primOpen.push({ fn: frameFn(top), row }); if (this.primOpen.length === 1) { await this.armPrims(top.callFrameId, gen); this.primArmedAt = this.pbps.size ? Date.now() : 0; } }
          }
          else this.push(row);
        } else {
          // 往上找到的调用者返回了。停下的要就是它（见 ours）
          if (this.nests.get(bp.point)?.key === 'fn:' + frameFn(top)) ended.push(bp.point);
          // 返回的是 Promise、已经有结果了的（async 函数）：结果当返回值记（见 settledValue）
          const by = params.asyncStackTrace?.description, value = await this.settledValue(top.returnValue, gen), back = value ? { ...top, returnValue: value } : top;
          if (this.past(gen)) return;
          const found = this.climbedIdx.has(bp.point);
          // 这一次已经由它自己的那个点记了：不另记一行，只往里求它调用的函数（太长的字节算没有返回值，见 LAZY_MAX_BYTES）
          if (found && kept) {
            if (this.tooHot(bp.point, p, bp.extra)) continue;
            const long = sizeOf(top.returnValue) > LAZY_MAX_BYTES;
            if (kept.worth && !long) await this.resolveCallees(top, bp.point, p, gen);
            this.dulled(bp.point, p, long ? undefined : kept.row, gen, bp.extra);
            continue;
          }
          const pl = this.planned.get(bp.point), call = this.loops.find((c) => c.index === bp.point && !c.away && this.frameOf(c.at, stack) === 0);
          // 生成器：调用处没有断点的（for…of 这些里面调用的），同一处可能已经是另一次了。会停在半路、进去时没停到的：也可能是开着的哪一次接着执行
          // async 函数返回的是值的：停过以后接着执行的，可能是开着的别的哪一次（见 surely）。straight：async 函数，从进去到现在一次也没停过
          const straight = !!pl?.waits && !pl.gen && (stack.length > 1 || isFresh(by));
          const own = call && !(call.unknown && pl?.waits && !straight) && (!pl?.gen || this.siteOk(call)) && !(value && pl?.waits && !pl.gen && !this.surely(call, stack, by)) ? call : undefined;
          const left = own ? this.takeRow(bp.point, own.row) : this.takeOpen(bp.point, top, stack, straight);
          let row: CallRecordRow | undefined = Array.isArray(left) ? undefined : left, skip = false, made = false, unseen = false;
          if (Array.isArray(left)) {
            const now = await this.readEntry(params, bp.point, p, gen);
            if (this.past(gen)) return;
            const is = this.sameArgs(bp.point, left, now, stack, !!value, straight);
            if (is) row = is;
            // 不是开着的哪一条；或者分不清，返回的是值：另记一条。分不清的 Promise 没有值可记，不另记（开着的那几条写着分不清，见 noReturn）
            else if (is === null || back.returnValue?.subtype !== 'promise') { row = pl || value ? this.settled(bp.point, now, is === null ? undefined : '分不清是哪一次调用返回的') : now; made = true; unseen = is === null; }
            else skip = true;
          } else if (row && own && !pl?.waits && !this.lazyRows.has(row) && this.mayBeOther(own)) {
            // 返回时再读一遍，参数只留没改过的：是不是同一次，它们都对。从不重新赋值的不一样了，记着的那一次就是抛了异常，这是后来的一次
            const had = row, now = await this.readEntry(params, bp.point, p, gen);
            if (this.past(gen)) { this.push(this.noReturn(had)); return; }
            if (this.differs(bp.point, had, now)) await this.threw(had);
            else { now.seq = had.seq; now.time = had.time; for (const x of this.primOpen) if (x.row === had) x.row = now; }
            row = this.atReturn(bp.point, now);
          }
          if (pl?.loop) {
            // 这一次执行完了。撤着的入口下回来；外面那一次还在转圈的，停一次再撤（见 again）
            // 返回的是别的一次（row 不是 call 的）：call 还停在半路
            const over = own || !row || !call?.row || call.row === row ? call : undefined;
            if (call && !over) call.away = true;
            this.loops = this.loops.filter((c) => c !== over && (!row || c.row !== row));
            if (!call && this.once.has(bp.point)) this.calledFrom(bp.point, stack);
            later.push(this.entryOn(bp.point, stack.slice(1), false, gen).then(() => this.keepSites()));
          }
          if (skip) { kept = { worth: false }; continue; }
          if (!row) {
            // 在认出的加密函数里面、入口没读的那次调用返回了：照样不读（入口已经算过次数）
            if (p.kind === 'shape' && this.insideKnown(bp.point, p, stack, false)) continue;
            // 入口没记到（入口和返回是同一处，或入口的断点没设上）：在返回处读参数
            if (this.tooHot(bp.point, p, bp.extra)) continue;
            if (p.kind === 'shape' && !deep) await this.climb(params, bp.point, gen);
            row = this.lazy(bp.point, p) ? await this.bareRow(params, bp.point, p, gen) : await this.readEntry(params, bp.point, p, gen);
            made = unseen = true;
            // 进去时没停到的：开头就是循环的，入口撤着的时候从没见过的地方进去的；下断点时已经在执行的；停到了、没来得及记的（见 bounded）；停在半路、开始记录以后
            // 才接着执行的。只有一处能停的（空的函数），入口就是返回处，参数就是进去时的
            if (!this.lazyRows.has(row) && !pl?.rets.includes(pl.entry)) { if (pl?.waits) this.settled(bp.point, row); else this.atReturn(bp.point, row); }
          }
          // 往上找到的那个点也开着一条：它自己返回时才记的，就是这一次的，取走，不另交，进去的先后照那一条（它里面调用的都在后面）；进去时就记了的，那一条是同一处
          // 以前的一次，没有返回（会停在半路的不一定：留着）
          const waits = this.mayWait(bp.point, top) !== false, twin = found || (waits && !made) ? undefined : this.foundOpen(top, stack);
          if (twin && !made) this.push(this.noReturn(twin));
          else if (twin) { row.up = true; if (!waits) row.in = twin.in; }
          if (value) row.awaited = true;
          // 会停在半路的（见 CallRecordRow.waits）：async 函数外面还有调用它的函数的，从进去到现在一次也没停过。取不到源码、看不出来的照旧当不会停
          const yields = pl?.gen ?? true;
          if (this.mayWait(bp.point, top) && (yields || stack.length === 1)) { row.waits = yields ? 'gen' : 'async'; if (unseen) row.unseen = true; }
          await this.readReturn(back, row, gen);
          // 进去时没读的：返回了字符串或字节才读这一帧的变量
          const worth = this.worthReading(back, row);
          // 多下的返回处，这一次没有开着、返回的又不是字符串或字节：原来也没有这一条
          if (bp.extra && made && !worth) { this.spare(bp.point); continue; }
          if (this.lazyRows.has(row)) { this.lazyRows.delete(row); if (worth) await this.readAtReturn(top, row, gen, !made || row.in === twin?.in); }
          if (p.prims) {
            const k = this.primOpen.findIndex((x) => x.row === row);
            if (k >= 0) this.primOpen.splice(k, 1);
            if (!this.primOpen.length) { this.notePrimSpan(); await this.disarmPrims(); }
          }
          // 返回处这个函数里的变量都有值了：它调用的函数在这里求。往上找到的调用者要返回过字符串或字节才求（见 LAZY_MIN_TEXT）
          if (worth || !found) await this.resolveCallees(top, bp.point, p, gen);
          this.push(row);
          if (!found) kept = { row, worth };
          this.dulled(bp.point, p, row, gen, bp.extra);
        }
      }
    } catch (e: any) {
      for (const b of hit) this.doubt.add(b.point);
      this.unseen(params, hit, gen, '读这次调用时出错');
      // 暂停已失效（别的客户端已经继续运行）等：这一次不记
      this.hooks.log('warn', '记录加密调用：读这次调用时出错：' + String(e?.message ?? e).slice(0, 160));
    } finally {
      // 停在深处的：该撤的断点在继续运行之前撤（同一个会话的命令按顺序处理，页面继续以后不会再停在它的返回处）
      await Promise.all(later);
      if (resume && deep) for (const b of hit) if (b.extra) this.dropExtra(b.point);
      if (resume && deep) this.noteDeep(hit.filter((b) => !b.extra && done.has(b.role + b.point)).map((b) => b.point), depth);
      if (resume) await this.resumeIf(gen);
      for (const i of ended) void this.dropOnce(i);
      // 2026-12-15：这一次求值留下的对象（arguments、函数）放掉，不攒在页面里（页面继续以后再放，不多停这一下；只由最新那次暂停的读取放，见 releaseGroup）
      this.releaseGroup(gen);
      if (resume && guessed.size) this.watchStall([...guessed]);
      if (resume) this.noteNoise(hit.filter((b) => !b.extra).map((b) => b.point));
      if (resume) this.checkHeap();
      if (this.active && plan && this.seq >= plan.maxRows) void this.stop('到了条数上限（' + plan.maxRows + ' 条）');
    }
  }

  /**
   * 页面是不是卡在一段长脚本里、记录的断点在里面一再停下（见 STALL_MS 前的说明）。停在猜的函数上、继续运行以后调用：
   * 没有在途的探测就发一个；有的话记下这次停在了哪几个函数上，探测发出 STALL_MS 还没答复、又停了 STALL_PAUSES 次以上时，
   * 撤掉这期间停了 STALL_POINT_HITS 次以上的。页面执行完那段脚本时探测答复，下一次停下时重新开始数
   */
  private watchStall(points: number[]): void {
    if (!this.active) return;
    const now = Date.now();
    if (!this.probe) { this.sendProbe(now); return; }
    this.stallPauses++;
    for (const i of points) this.stallHits.set(i, (this.stallHits.get(i) ?? 0) + 1);
    if (now - this.probe.sent < STALL_MS || this.stallPauses < STALL_PAUSES) return;
    const sec = ((now - this.probe.sent) / 1000).toFixed(1);
    const off = [...this.stallHits].filter(([i, n]) => n >= STALL_POINT_HITS && !this.muted.has(i)).map(([i]) => i);
    // 在途的那次探测不再理会：下一次停下时重新开始数
    this.probe = null;
    this.stallPauses = 0;
    this.stallHits.clear();
    for (const i of off) {
      this.unarm(i, 'hot');
      this.hooks.log('info', '记录加密调用：' + (this.plan?.points[i]?.label ?? '函数') + ' 在页面一段 ' + sec + ' 秒还没执行完的脚本里一再停下，不再记录它，免得拖住页面');
    }
  }

  /** 停在记录的函数上、继续运行以后：数这段时间里停了几次，猜的函数停得太多就撤掉（见 NOISE_WINDOW_MS 前的说明） */
  private noteNoise(points: number[]): void {
    const plan = this.plan;
    if (!this.active || !plan) return;
    const now = Date.now();
    this.pauseTimes.push(now);
    while (this.pauseTimes.length && now - this.pauseTimes[0] > NOISE_WINDOW_MS) this.pauseTimes.shift();
    const recent = (i: number): number[] => (this.noise.get(i) ?? []).filter((t) => now - t <= NOISE_WINDOW_MS);
    for (const i of new Set(points)) {
      if (!this.guessed(i) || this.muted.has(i)) continue;
      const l = recent(i);
      l.push(now);
      this.noise.set(i, l);
      if (l.length < NOISE_HITS) continue;
      this.noise.delete(i);
      this.unarm(i, 'hot');
      this.hooks.log('info', '记录加密调用：' + plan.points[i].label + ' ' + NOISE_WINDOW_MS / 1000 + ' 秒里停了 ' + l.length + ' 次（页面一直在调用它，多半是广告、上报之类的代码），不再记录它，免得拖慢页面');
    }
    this.noteScriptNoise(points, now);
    const total = this.pauseTimes.length;
    if (total < PAUSE_BUDGET) return;
    const off: [number, number][] = [];
    for (const i of [...this.noise.keys()]) {
      const l = recent(i);
      if (!l.length || this.muted.has(i)) { this.noise.delete(i); continue; }
      this.noise.set(i, l);
      if (l.length >= BUDGET_MIN_HITS) off.push([i, l.length]);
    }
    if (!off.length) return;
    off.sort((a, b) => b[1] - a[1]);
    for (const [i] of off) { this.noise.delete(i); this.unarm(i, 'hot'); }
    this.hooks.log('info', '记录加密调用：' + NOISE_WINDOW_MS / 1000 + ' 秒里停了 ' + total + ' 次，停得太密，撤掉这段时间里停了 ' + BUDGET_MIN_HITS + ' 次以上的 ' + off.length + ' 个猜的函数（'
      + off.slice(0, 3).map(([i, n]) => plan.points[i].label + ' ' + n + ' 次').join('、') + (off.length > 3 ? ' 等' : '') + '），免得拖慢页面');
  }

  /** 停在猜的函数上、继续运行以后（见 SCRIPT_NOISE_TASKS）：按脚本数，一直在跑的脚本里猜的函数都撤掉 */
  private noteScriptNoise(points: number[], now: number): void {
    const plan = this.plan;
    if (!this.active || !plan) return;
    // 这一次停在第几段执行里：watchStall 刚发的、或还没答复的探测
    const task = this.probe ? this.probe.gen : -1 - ++this.looseTasks;
    let seedOwn: Set<string> | null = null;
    for (const i of new Set(points)) {
      if (!this.guessed(i) || this.muted.has(i)) continue;
      const k = scriptKeyOf(plan.points[i]);
      seedOwn ??= new Set(plan.points.slice(0, this.initial).filter((p) => p.kind === 'traced').map(scriptKeyOf));
      if (seedOwn.has(k)) continue;
      if (this.noisyScripts.has(k)) { this.unarm(i, 'hot'); continue; }
      const l = (this.scriptNoise.get(k) ?? []).filter((x) => now - x.t <= SCRIPT_NOISE_MS);
      l.push({ t: now, task, i });
      this.scriptNoise.set(k, l);
      const fns = [...new Set(l.map((x) => x.i))].filter((j) => !this.muted.has(j));
      const tasks = new Set(l.map((x) => x.task)).size;
      const spread = tasks >= SCRIPT_NOISE_TASKS && fns.length >= SCRIPT_NOISE_FNS;
      const batch = tasks >= SCRIPT_BATCH_TASKS && l.length >= tasks * SCRIPT_BATCH_PER_TASK && fns.length >= SCRIPT_BATCH_FNS;
      if (l.length < SCRIPT_NOISE_HITS || (!spread && !batch)) continue;
      this.noisyScripts.add(k);
      this.scriptNoise.delete(k);
      for (const j of fns) this.unarm(j, 'hot');
      this.hooks.log('info', '记录加密调用：' + scriptNameOf(plan.points[i]) + ' 里猜的 ' + fns.length + ' 个函数 ' + SCRIPT_NOISE_MS / 1000 + ' 秒里在 ' + new Set(l.map((x) => x.task)).size
        + ' 段不同的脚本执行里一共停了 ' + l.length + ' 次（这个脚本一直在跑：鼠标、键盘事件，定时器里都在调用，多半是安全、上报之类的代码），不再记录它们；这个脚本里别的猜的函数停一次就撤，免得拖慢页面');
    }
  }

  /**
   * 停在深处（调用栈 DEEP_FRAMES 层以上）、继续运行之前调用（见 DEEP_FRAMES 前的说明）：猜的函数这一次读完就撤掉。
   * 进了还没返回的那几次照样交给面板（入口读到的参数不丢），记成没等到返回
   */
  private noteDeep(points: number[], depth: number): void {
    const plan = this.plan;
    if (!this.active || !plan) return;
    for (const i of new Set(points)) {
      if (this.muted.has(i) || !this.guessed(i)) continue;
      this.muteNow(i, 'deep');
      this.hooks.log('info', '记录加密调用：' + plan.points[i].label + ' 在 ' + depth + ' 层深的调用里停下：调用栈越深，页面每停一次等得越久、占的内存越多，读完这一次就不再记录它');
    }
  }

  /** 撤掉一个函数（见 noteDeep、onHeap；面板按 why 说为什么不再记录）：进了还没返回的那几次照样交给面板（入口读到的参数不丢），记成没等到返回；它进去时盯上的浏览器自带函数放掉 */
  private muteNow(i: number, why: 'deep' | 'heap'): void {
    const rows = this.open.get(i) ?? [];
    for (const row of rows) this.push(this.noReturn(row));
    if (this.primOpen.some((x) => rows.includes(x.row))) {
      this.primOpen = this.primOpen.filter((x) => !rows.includes(x.row));
      if (!this.primOpen.length) void this.disarmPrims();
    }
    this.unarm(i, why);
  }

  /** 写字段的函数进去时要不要盯浏览器自带的函数：外面一层进去时已经盯上的照样记；没在盯的，这份文档里盯的那一次太慢（见 PRIM_SLOW_MS）或页面的堆涨多了（见 onHeap）就不再盯 */
  private primsWanted(): boolean {
    if (this.primsOff) return false;
    return this.primOpen.length > 0 || !this.primsSlow;
  }

  /** 盯着浏览器自带函数的那一次写字段的调用返回了（见 PRIM_SLOW_MS）：从进去到返回用了 PRIM_SLOW_MS 以上，这份文档里之后的调用不再盯 */
  private notePrimSpan(): void {
    const at = this.primArmedAt;
    this.primArmedAt = 0;
    if (!at || this.primsSlow) return;
    const ms = Date.now() - at;
    if (ms < PRIM_SLOW_MS) return;
    this.primsSlow = true;
    this.hooks.log('info', '记录加密调用：写字段的函数这一次盯着它调用的浏览器自带函数，从进去到返回用了 ' + (ms / 1000).toFixed(1) + ' 秒（它每调用一次浏览器自带的函数，页面都要停一下），这个页面里之后的调用不再盯；刷新页面后重新盯');
  }

  /** 停下、继续运行以后：隔 HEAP_CHECK_MS 看一次页面的堆（见 HEAP_SOFT_MB 前的说明） */
  private checkHeap(): void {
    if (!this.active || this.heapVia === null) return;
    const now = Date.now();
    if (now - this.heapAt < HEAP_CHECK_MS) return;
    this.heapAt = now;
    void (async () => {
      try {
        if (this.heapVia === undefined) {
          await this.send('Performance.enable', {});
          // 开的这会儿记录停了（停的时候还不知道开了，没关）：这里关
          if (!this.active) { await this.send('Performance.disable', {}).catch(() => undefined); return; }
          this.heapVia = 'on';
        }
        const r = await this.send('Performance.getMetrics', {});
        const m = (Array.isArray(r?.metrics) ? r.metrics : []).find((x: any) => x?.name === 'JSHeapUsedSize');
        if (m) this.onHeap(Number(m.value) / 2 ** 20);
        // 答不出 JSHeapUsedSize（没开着，比如页面换了进程）：下次重新开
        else this.heapVia = undefined;
      } catch {
        // 读不了（不让用、调试器断开）：这次记录里不再看
        this.heapVia = null;
      }
    })();
  }

  private onHeap(mb: number): void {
    const plan = this.plan;
    if (!this.active || !plan || !(mb > 0)) return;
    if (this.heapMin === null || mb < this.heapMin) this.heapMin = mb;
    const grown = Math.round(mb - this.heapMin);
    this.heapHard = grown >= HEAP_HARD_MB ? this.heapHard + 1 : 0;
    if (this.heapHard >= 2) {
      void this.stop('页面的内存比这个页面记录期间最少的时候多了 ' + grown + ' MB，再记下去页面可能崩溃，先停止记录（记到的照样在）');
      return;
    }
    this.heapOver = grown >= HEAP_SOFT_MB ? this.heapOver + 1 : 0;
    if (this.heapOver < 2 || this.heapSoft) return;
    this.heapSoft = true;
    this.primsOff = true;
    if (this.primOpen.length || this.pbps.size) void this.disarmPrims();
    let n = 0;
    for (let i = 0; i < plan.points.length; i++) if (this.guessed(i) && !this.muted.has(i)) { this.muteNow(i, 'heap'); n++; }
    this.hooks.log('warn', '记录加密调用：页面的内存比这个页面记录期间最少的时候多了 ' + grown + ' MB：'
      + (n ? '撤掉 ' + n + ' 个猜的函数，' : '') + '不再盯浏览器自带的函数，只记写字段的函数和认出的加密函数；多到 ' + HEAP_HARD_MB + ' MB 就停止记录');
  }

  /** 猜的函数：按写法挑出的，和记录中途加进来的（往上找到的调用者、往里追到的函数）。认出的加密函数、写字段的函数不算 */
  private guessed(i: number): boolean {
    const p = this.plan?.points[i];
    return !!p && (p.kind === 'shape' || (p.kind === 'traced' && i >= this.initial));
  }

  private sendProbe(now: number): void {
    const gen = ++this.probeGen;
    this.probe = { sent: now, gen };
    this.stallPauses = 0;
    this.stallHits.clear();
    const done = (): void => { if (this.probe?.gen === gen) this.probe = null; };
    void this.send('Runtime.evaluate', { expression: PROBE_EXPR, awaitPromise: true, returnByValue: true, silent: true }).then(done, done);
  }

  /**
   * 2026-12-14 DeepSeek 验收 G（网易云音乐点 params 后页面停住）：按写法挑出的函数在认出的加密函数（CryptoJS 的加密入口、名字像加密的）
   * 里面被调用——AES 的轮函数、密钥扩展、分块处理都挑得出来，外面那次加密调用已经记了参数和返回值。原来每次照样停下读两帧的变量，
   * 轮函数的局部变量里是五张 256 项的表、整段明文，一次加密停十几回、每回几百毫秒。和算法内部的函数一样：不读；count 时算一次，
   * 连着 NESTED_HITS 次就撤掉。外面是按写法挑出的、往里追的函数时照样读（它们可能不返回值，值只在里面那层的返回里）
   */
  private insideKnown(index: number, p: CallRecordPoint, stack: any[], count: boolean): boolean {
    const now = Date.now();
    let inside = false;
    for (const [k, l] of this.open) {
      const kind = this.plan?.points[k]?.kind;
      if (kind !== 'helper' && kind !== 'named') continue;
      if (l.some((r) => now - r.time < OPEN_MAX_MS && this.stillRunning(r, stack))) { inside = true; break; }
    }
    if (!inside || !count) return inside;
    const n = (this.nested.get(index) ?? 0) + 1;
    this.nested.set(index, n);
    if (n >= NESTED_HITS) {
      this.unarm(index, 'nested');
      this.hooks.log('info', '记录加密调用：' + p.label + ' 是认出的加密函数内部调用的（外面那一层已经记了参数和返回值），不再单独记录它');
    }
    return true;
  }

  /**
   * 停在 WASM 导出函数的入口：页面脚本调用的才记（WASM 里面互相调用的不记），读参数，等它返回；
   * 停在出口：对上同一次调用（同一个函数、调用栈一样深），读表达式栈顶的返回值
   */
  private async handleWasm(params: any, hit: WasmBp[], resume: boolean, gen: number): Promise<void> {
    try {
      const frames: any[] = Array.isArray(params.callFrames) ? params.callFrames : [];
      const top = frames[0];
      if (!this.active || !top) return;
      for (const b of hit) {
        const f = this.wasmFns[b.fn];
        if (!f || f.muted) continue;
        if (b.role !== 'exit') {
          // 又进去了一次：同样深的、更深的那几次都不在执行了（出错退出的），不会再返回，不能领走这一次的返回值（见 older）
          for (const o of this.wasmOpen.filter((x) => x.fn === b.fn && x.depth >= frames.length)) { o.row.note = '没等到返回'; this.push(o.row); }
          this.wasmOpen = this.wasmOpen.filter((x) => x.fn !== b.fn || x.depth < frames.length);
          if (isWasmFrame(frames[1]) || this.wasmTooHot(b.fn)) continue;
          const t0 = Date.now();
          const row: CallRecordRow = { seq: ++this.seq, time: Date.now(), point: -1, in: ++this.tick, label: f.label, kind: 'wasm', what: 'wasm', frames: frames.slice(0, 12).map(frameOf), args: [], ...this.underOf(frames, []) };
          // 调试器给 WASM 帧的地址是空的：写上模块的地址（调用栈里写得出是哪个模块）
          if (row.frames[0] && !row.frames[0].url) row.frames[0].url = f.url;
          const ask: Send = (m, q) => this.read(gen, m, q, true);
          const vals = await wasmParams(ask, top, f.params).catch(() => []);
          if (this.missed.has(gen)) row.partial = CUT + '，参数没有记全';
          vals.forEach((v, i) => { if (v) row.args.push({ name: '参数 ' + (i + 1), frame: 0, s: v.text, at: i }); });
          row.read = 1;
          row.paused = Date.now() - t0;
          if (b.role === 'both') { row.out = ++this.tick; this.push(row); continue; }
          if (this.past(gen)) { row.note = '没等到返回'; this.push(row); return; }
          this.wasmOpen.push({ fn: b.fn, depth: frames.length, row });
          if (this.wasmOpen.length > 64) { const o = this.wasmOpen.shift()!; o.row.note = '没等到返回'; this.push(o.row); }
        } else {
          let k = -1;
          for (let i = this.wasmOpen.length - 1; i >= 0; i--) if (this.wasmOpen[i].fn === b.fn && this.wasmOpen[i].depth === frames.length) { k = i; break; }
          if (k < 0) continue;
          const [o] = this.wasmOpen.splice(k, 1);
          const t0 = Date.now();
          const vals = await wasmStackTop((m, q) => this.read(gen, m, q, true), top, f.results).catch(() => []);
          o.row.out = ++this.tick;
          const v = vals[0];
          if (v) o.row.ret = { s: v.text }; else o.row.note = this.missed.has(gen) ? CUT + '，返回值没有记' : '没读到返回值';
          // 2026-12-07 gdtv.cn：签名在 WASM 里用 HMAC-SHA256 算，密钥是模块解密后放在内存里的一个串，脚本里没有。返回时读一遍内存
          const mem = await this.wasmTokens(top, f, (m, q) => this.read(gen, m, q)).catch(() => null);
          if (mem?.length) o.row.mem = mem;
          o.row.paused = (o.row.paused ?? 0) + Date.now() - t0;
          this.push(o.row);
        }
      }
    } catch (e: any) {
      this.hooks.log('warn', '记录加密调用：读 WASM 函数的调用时出错：' + String(e?.message ?? e).slice(0, 160));
    } finally {
      if (resume) await this.resumeIf(gen);
      this.releaseGroup(gen);
      if (this.active && this.plan && this.seq >= this.plan.maxRows) void this.stop('到了条数上限（' + this.plan.maxRows + ' 条）');
    }
  }

  /** 停在 WASM 导出函数出口时：模块内存里接着上次扫的下一段，还没发过的像密钥的片段（同一个模块 MEM_EVERY_MS 内只读一次）；读不到给 null */
  private async wasmTokens(frame: any, f: WasmFnRec, ask: Send): Promise<string[] | null> {
    const mod = f.key.split('#')[0];
    const st = this.memSeen.get(mod) ?? { sent: new Set<string>(), at: 0, cursor: 0 };
    this.memSeen.set(mod, st);
    if (Date.now() - st.at < MEM_EVERY_MS || st.sent.size >= MEM_PER_MODULE) return null;
    st.at = Date.now();
    const mem = await wasmMemory(ask, frame);
    if (!mem) return null;
    // silent：DevTools 勾了「在出现异常时暂停」时，扫描里抛的异常不停下
    const r = await ask('Runtime.callFunctionOn', { objectId: mem, functionDeclaration: readFn(MEM_TOKENS), arguments: [{ value: st.cursor }, { value: MEM_CHUNK }], returnByValue: true, silent: true });
    const v = r?.exceptionDetails ? null : r?.result?.value;
    if (!v || typeof v.t !== 'string') return null;
    st.cursor = typeof v.next === 'number' && v.next >= 0 ? v.next : 0;
    const fresh: string[] = [];
    for (const t of v.t ? (v.t as string).split('\u0000') : []) {
      if (!t || st.sent.has(t)) continue;
      st.sent.add(t);
      fresh.push(t);
      if (st.sent.size >= MEM_PER_MODULE) break;
    }
    return fresh;
  }

  /** WASM 导出函数进得太频繁：撤掉它的断点 */
  private wasmTooHot(fi: number): boolean {
    const f = this.wasmFns[fi];
    const now = this.pageTime();
    f.recent = f.recent.filter((t) => now - t < HOT_WINDOW_MS);
    f.recent.push(now);
    if (f.recent.length <= HOT_HITS) return false;
    f.muted = true;
    this.wasmOpen = this.wasmOpen.filter((o) => o.fn !== fi);
    for (const [id, b] of [...this.wasmBps]) {
      if (b.fn !== fi) continue;
      this.wasmBps.delete(id);
      this.retire(id);
      void this.send('Debugger.removeBreakpoint', { breakpointId: id }).catch(() => undefined);
    }
    // 刷新后还没重新下的（调试器不认、撤不掉）：记成留下的，停在那里直接继续，脚本再报上来时清掉
    for (const [at, b] of [...this.wasmAt]) {
      if (b.fn !== fi) continue;
      this.wasmAt.delete(at);
      if (this.wasmStale.has(b.sid)) this.leftovers.add(b.sid, [b.col]);
    }
    this.hooks.log('info', '记录加密调用：' + f.label + ' ' + (HOT_WINDOW_MS / 1000) + ' 秒里被调用了 ' + HOT_HITS + ' 多次，不再记录它');
    return true;
  }

  /** 新文档里页面的脚本还没执行：盯着的函数还没下的，在这里下（这时都还是浏览器自带的） */
  private async onFirstStatement(params: any, gen: number): Promise<void> {
    try {
      const top = params?.callFrames?.[0];
      if (this.active && this.watches.length && !this.watchArmed && top?.callFrameId) {
        this.watchArmed = true;
        this.hookedNow = null;
        const got = await this.armWatches(top.callFrameId);
        if (this.past(gen)) return;
        const bad = got.filter((x) => !x.ok).length;
        if (bad && got.some((x) => /while paused/.test(x.error ?? ''))) this.watchArmed = false;
        if (bad) this.hooks.log('warn', '记录加密调用：新页面里有 ' + bad + ' 个浏览器自带的函数没盯上（' + got.map((x) => x.error).filter(Boolean)[0] + '）');
        else this.hooks.log('info', '记录加密调用：新页面的脚本执行之前，在浏览器自带的 ' + this.watches.map((w) => WATCH_LABEL[w.what]).join('、') + ' 上重新下好了断点');
      }
    } catch (e: any) {
      this.hooks.log('warn', '记录加密调用：新页面里盯浏览器自带的函数时出错：' + String(e?.message ?? e).slice(0, 160));
    } finally {
      await this.resumeIf(gen);
    }
  }

  /**
   * 停在盯着的函数上：记调用栈（第 0 帧是调用它的代码）和前几帧里的字符串（arguments 和局部变量，含数组、arguments 里的；只读）。
   * 不读它自己的参数（浏览器自带的函数没有 JS 的帧）：要的地址、请求头名、Cookie 名由条件、请求本身给出
   */
  /** 写字段的函数进入了：在 PRIMS 上下断点（在这一帧里取这些函数，页面换掉了的取到的是页面的） */
  private async armPrims(callFrameId: string, gen: number): Promise<void> {
    if (!callFrameId || this.pbps.size) return;
    const doc = this.docs;
    this.primCount.clear();
    this.primRows = 0;
    // 页面停在写字段的函数入口等着：各个原语一起求（求不成再一个一个求）、一起下（一个一个下，13 个要多停几十毫秒）
    const all = await this.evalTogether(callFrameId, PRIMS.map((pr) => pr.expr), gen);
    await Promise.all(PRIMS.map(async (pr, i) => {
      try {
        const o = all ? all[i] : await this.evalOne(callFrameId, pr.expr, gen);
        if (!o?.objectId || o.type !== 'function') return;
        const loc = await this.locationOf(o.objectId, (m, q) => this.read(gen, m, q));
        const bp = await this.put('Debugger.setBreakpointOnFunctionCall', { objectId: o.objectId });
        const id = String(bp?.breakpointId ?? '');
        // 等答复的时候网页换了：它们随旧网页没了，不用撤
        if (id && doc === this.docs) this.pbps.set(id, { prim: i, native: !loc });
      } catch { /* 这一个不记 */ }
    }));
    this.releaseGroup(gen);
  }

  private async disarmPrims(only?: number): Promise<void> {
    const ids = [...this.pbps].filter(([, b]) => only === undefined || b.prim === only).map(([id]) => id);
    for (const id of ids) { this.retire(id); this.pbps.delete(id); }
    if (only === undefined) this.primOpen = [];
    await Promise.all(ids.map((id) => this.send('Debugger.removeBreakpoint', { breakpointId: id }).catch(() => undefined)));
  }

  /** 停在一个原语上：调用栈里有进了还没返回的写字段的函数才记（它抛了异常没返回时都撤掉） */
  private async handlePrim(params: any, b: { prim: number; native: boolean }, resume: boolean, gen: number): Promise<void> {
    const began = Date.now();
    try {
      const frames: any[] = Array.isArray(params.callFrames) ? params.callFrames : [];
      const top = frames[0];
      if (!this.active || !top) return;
      const fns = new Set(frames.map(frameFn));
      const owner = [...this.primOpen].reverse().find((x) => fns.has(x.fn));
      if (!owner || this.primRows >= PRIM_ROWS_MAX) { await this.disarmPrims(); return; }
      const n = (this.primCount.get(b.prim) ?? 0) + 1;
      // 记够了：撤掉以前就停在这里、排着队的
      if (n > PRIM_PER_CALL) return;
      this.primCount.set(b.prim, n);
      this.primRows++;
      const pr = PRIMS[b.prim];
      const exprs = await this.callSiteExprs(top);
      const args = exprs ? await this.callSiteValues(top, 'fetch', gen).catch(() => [] as CallRecordValue[]) : [];
      const row: CallRecordRow = {
        seq: ++this.seq, time: Date.now(), point: -1, in: ++this.tick, label: pr.label + (b.native ? '' : '（页面换上去的）'),
        kind: 'prim', what: pr.what, frames: frames.slice(0, 4).map(frameOf), args, within: owner.row.seq,
        ...(exprs ? { argc: exprs.length } : {}),
        ...(b.native ? {} : { note: 'hook' }),
        ...(this.missed.has(gen) ? { partial: CUT + '，参数没有记全' } : {}),
      };
      row.out = ++this.tick;
      row.paused = Date.now() - began;
      this.push(row);
      if (n >= PRIM_PER_CALL) await this.disarmPrims(b.prim);
      // 停在深处的（见 DEEP_FRAMES）：这一次读完，内置函数都不再盯（写字段的函数下次在浅的地方进去时再盯）
      if (frames.length >= DEEP_FRAMES) await this.disarmPrims();
    } catch (e: any) {
      this.hooks.log('warn', '记录加密调用：读这次调用时出错：' + String(e?.message ?? e).slice(0, 160));
    } finally {
      if (resume) await this.resumeIf(gen);
      this.releaseGroup(gen);
      if (resume) this.checkHeap();
    }
  }

  /** 停在调用处时这次调用写的实参（表达式原文）；取不到源码时 null */
  private async callSiteExprs(frame: any): Promise<string[] | null> {
    const scriptId = String(frame?.location?.scriptId ?? '');
    if (!scriptId) return null;
    const s = await this.sourceOf(scriptId);
    if (!s) return null;
    return callArgsAt(s.src, scriptOffset(s, frame.location));
  }

  private async handleWatch(params: any, hit: { watch: number; native: boolean }[], resume: boolean, gen: number): Promise<void> {
    const began = Date.now();
    try {
      const top = params.callFrames?.[0];
      const h = hit.find((x) => !this.watchMuted.has(x.watch));
      if (!this.active || !top || !h) return;
      const w = this.watches[h.watch];
      if (!w || this.watchTooHot(h.watch, w)) return;
      const frames: any[] = Array.isArray(params.callFrames) ? params.callFrames : [];
      const row: CallRecordRow = {
        seq: ++this.seq, time: Date.now(), point: -1, in: ++this.tick, label: WATCH_LABEL[w.what] + (h.native ? '（浏览器自带）' : '（页面换上去的）'),
        kind: h.native ? 'native' : 'hook', what: w.what,
        frames: frames.slice(0, 12).map((f): CallRecordFrame => ({
          functionName: String(f.functionName ?? ''), scriptId: String(f.location?.scriptId ?? ''), url: String(f.url ?? ''),
          lineNumber: Number(f.location?.lineNumber ?? 0), columnNumber: Number(f.location?.columnNumber ?? 0),
          ...(f.functionLocation ? { fn: { lineNumber: Number(f.functionLocation.lineNumber ?? 0), columnNumber: Number(f.functionLocation.columnNumber ?? 0) } } : {}),
        })),
        args: [],
        ...(w.names?.length ? { names: w.names.slice(0, 12) } : {}),
      };
      // btoa：要的只是交给它的那一串（调用处的实参），只读调用它的那一帧，少停一会
      const subtle = w.what.startsWith('subtle-');
      // 2026-12-15：几帧里要读的数组一次读完（见 OBJECTS_READER）
      const scans = await Promise.all(frames.slice(0, w.what === 'btoa' || subtle ? 1 : WATCH_FRAMES).map((f, i) => this.scanStrings(f, i, gen).catch(() => null)));
      const lists = await this.readLists(scans.flatMap((x) => x?.lists ?? []), gen);
      let off = 0;
      const got = scans.map((x): CallRecordValue[] => {
        if (!x) return [];
        const v = this.frameValues(x, lists.slice(off, off + x.lists.length));
        off += x.lists.length;
        return v;
      });
      // 停在浏览器自带的函数上：第 0 帧这次调用写的实参（闭包里的变量也读得到）放在最前
      if (h.native) {
        const call = subtle ? await this.subtleArgs(top, gen).catch(() => [] as CallRecordValue[]) : await this.callSiteValues(top, w.what, gen).catch(() => [] as CallRecordValue[]);
        const seen = new Set(call.map((v) => v.s));
        row.args.push(...call);
        for (const g of got) row.args.push(...g.filter((v) => !(v.frame === 0 && v.s !== undefined && seen.has(v.s))));
      } else for (const g of got) row.args.push(...g);
      row.read = got.length;
      // 没读完暂停就结束了的：哪一帧都不算读全了（面板靠「这一帧里没有」找地址是在哪里改的）
      if (this.missed.has(gen)) { row.read = 0; row.partial = CUT + '，参数没有记全'; }
      // 写 Cookie 时也读：看是不是在页面换上去的 XMLHttpRequest 方法里写的
      const hk = w.what === 'btoa' || subtle ? [] : await this.readHooked(top.callFrameId, gen);
      if (hk.length) row.hooked = hk;
      row.out = ++this.tick;
      row.paused = Date.now() - began;
      this.push(row);
    } catch (e: any) {
      this.hooks.log('warn', '记录加密调用：读这次调用时出错：' + String(e?.message ?? e).slice(0, 160));
    } finally {
      if (resume) await this.resumeIf(gen);
      this.releaseGroup(gen);
      const plan = this.plan;
      if (this.active && plan && this.seq >= plan.maxRows) void this.stop('到了条数上限（' + plan.maxRows + ' 条）');
    }
  }

  /**
   * 一帧里的字符串：arguments 里的，和局部作用域里的（数组、arguments 对象里的也读一层）。数组先记下，由 handleWatch 把几帧的一起读完
   * （readLists），再按原来的先后记（frameValues）。
   * 2026-12-15：arguments 原来每一帧各求一次（ARGS_STRINGS，检查副作用），八帧就是八次。有自己的 arguments 的函数（ownArguments）里，这个名字就是
   * 它的参数对象（或者它自己声明的同名变量），只取过来、不读里面，不执行页面的代码，不用检查副作用；里面的字符串和别的数组一起读（那一次照样检查）。
   * 箭头函数、最外层代码里这个名字是外面的，全局可能有取值函数；with 里可能是那个对象的属性：这几种、看不出来的，照旧用 ARGS_STRINGS
   */
  private async scanStrings(frame: any, index: number, gen: number): Promise<FrameScan> {
    const scopes: any[] = Array.isArray(frame?.scopeChain) ? frame.scopeChain : [];
    const s = this.textNow(String(frame?.functionLocation?.scriptId ?? ''));
    const plain = !!s && scopes.some((x) => x?.type === 'local') && !scopes.some((x) => x?.type === 'with') && ownArguments(s.src, scriptOffset(s, frame.functionLocation));
    // 和下面问作用域的一起发出去
    const argsAsked = !frame?.callFrameId ? null : this.read(gen, 'Debugger.evaluateOnCallFrame', plain
      ? { callFrameId: frame.callFrameId, expression: 'arguments', silent: true, objectGroup: GROUP, timeout: EVAL_TIMEOUT_MS }
      : { callFrameId: frame.callFrameId, expression: readFn(ARGS_STRINGS), returnByValue: true, throwOnSideEffect: true, silent: true, timeout: EVAL_TIMEOUT_MS }).catch(() => null);
    // 局部、块作用域（最多两个）里的字符串和数组（每个作用域最多 4 个）
    const steps: FrameScan['steps'] = [];
    const lists: string[] = [];
    for (const sc of (frame?.scopeChain ?? []).filter((s: any) => s.type === 'local' || s.type === 'block').slice(0, 2)) {
      if (!sc.object?.objectId) continue;
      const pr = await this.read(gen, 'Runtime.getProperties', { objectId: sc.object.objectId, ownProperties: true }, true).catch(() => null);
      let n = 0;
      for (const p of (pr?.result ?? []).slice(0, 60)) {
        const v = p?.value;
        if (!v) continue;
        if (v.type === 'string') steps.push({ name: String(p.name), s: String(v.value ?? '') });
        else if (v.type === 'object' && v.objectId && n < 4 && (v.subtype === 'array' || /Arguments/.test(String(v.className ?? '')))) {
          n++;
          steps.push({ name: String(p.name), list: lists.push(String(v.objectId)) - 1 });
        }
      }
    }
    const a = await argsAsked;
    const o = a && !a.exceptionDetails ? a.result : null;
    if (plain) return { index, args: o?.type === 'object' && o.objectId && o.subtype !== 'null' ? { list: lists.push(String(o.objectId)) - 1 } : [], steps, lists };
    const args = Array.isArray(o?.value) ? o.value.filter((x: unknown): x is string => typeof x === 'string') : [];
    return { index, args, steps, lists };
  }

  /** scanStrings 记下的数组读完以后（got 与 scan.lists 一一对应）：这一帧的字符串，按原来的先后，去掉重复的，最多 16 个 */
  private frameValues(scan: FrameScan, got: string[][]): CallRecordValue[] {
    const out: CallRecordValue[] = [];
    const seen = new Set<string>();
    const add = (name: string, s: string): void => { if (s.length && s.length <= 20000 && !seen.has(s) && out.length < 16) { seen.add(s); out.push({ name, frame: scan.index, s }); } };
    (Array.isArray(scan.args) ? scan.args : got[scan.args.list] ?? []).forEach((s, i) => add('arguments[' + i + ']', s));
    for (const st of scan.steps) {
      if ('s' in st) add(st.name, st.s);
      else (got[st.list] ?? []).forEach((x, i) => add(st.name + '[' + i + ']', x));
    }
    return out;
  }

  /** XMLHttpRequest 的方法、fetch 现在是不是页面自己的函数（只读；同一份文档里读到 3 次一样就不再读）。几个一起求，一起求不成就一个一个求（见 evalTogether） */
  private async readHooked(callFrameId: string, gen: number): Promise<CallRecordHooked[]> {
    if (this.hookedNow && this.hookedNow.reads >= 3) return this.hookedNow.list;
    const all = await this.evalTogether(callFrameId, HOOKABLE, gen);
    const list: CallRecordHooked[] = [];
    for (let i = 0; i < HOOKABLE.length; i++) {
      try {
        const o = all ? all[i] : await this.evalOne(callFrameId, HOOKABLE[i], gen);
        if (!o?.objectId || o.type !== 'function') continue;
        const loc = await this.locationOf(o.objectId, (m, q) => this.read(gen, m, q));
        if (loc) list.push({ name: HOOKABLE[i], ...loc });
      } catch { /* 读不了的不列 */ }
    }
    // 没读完暂停就结束了（网页换了的也是）：不算读到过一次
    if (this.ended(gen)) return list;
    const same = this.hookedNow && JSON.stringify(this.hookedNow.list) === JSON.stringify(list);
    this.hookedNow = { list, reads: same ? this.hookedNow!.reads + 1 : 1 };
    return list;
  }

  private watchTooHot(index: number, w: CallRecordWatch): boolean {
    const now = this.pageTime();
    const l = (this.watchRecent.get(index) ?? []).filter((t) => now - t < HOT_WINDOW_MS);
    l.push(now);
    this.watchRecent.set(index, l);
    if (l.length <= HOT_HITS) return false;
    this.watchMuted.add(index);
    for (const [id, b] of [...this.wbps]) {
      if (b.watch !== index) continue;
      this.wbps.delete(id);
      this.retire(id);
      void this.send('Debugger.removeBreakpoint', { breakpointId: id }).catch(() => undefined);
    }
    this.hooks.log('info', '记录加密调用：浏览器自带的 ' + WATCH_LABEL[w.what] + ' ' + (HOT_WINDOW_MS / 1000) + ' 秒里被调用了 ' + HOT_HITS + ' 多次，不再盯它，免得拖慢页面');
    return true;
  }

  private retire(id: string): void {
    if (this.retired.size >= 4000) this.retired.clear();
    this.retired.add(id);
  }

  private unarm(index: number, why: 'hot' | 'nested' | 'dull' | 'deep' | 'heap'): void {
    this.hooks.emit({ kind: 'call-record-muted', point: index, why });
    this.muted.add(index);
    this.open.delete(index);
    this.once.delete(index);
    this.late.delete(index);
    this.planned.delete(index);
    this.nests.delete(index);
    this.removeBps(index);
    this.loops = this.loops.filter((c) => c.index !== index);
    this.callers.delete(index);
    this.entered.delete(index);
    void this.keepSites();
    if (this.byLocation(index)) this.gone.add(index);
  }

  /** 按位置（脚本编号）下断点的点：没有地址、也没有 CDP 的哈希（见 setAt）；刷新后随旧文档没了，不再下回来 */
  private byLocation(index: number): boolean {
    const p = this.plan?.points[index];
    return !!p && !p.url && !p.hash;
  }

  /** 撤掉一个函数上的断点（role：只撤返回处的） */
  private removeBps(index: number, role?: Bp['role']): void {
    for (const [id, b] of [...this.bps]) {
      if (b.point === index && (!role || b.role === role)) this.unset(id, b);
    }
  }

  /**
   * 算法内部的函数：现在有别的已记录函数正在执行（进了还没返回），它的参数、返回值外面那一层已经记了。
   * 2026-12-05 SM2（用户：知网登录的 pwd「插件分析不出来」）：加密函数里面直接调用的摘要照记——sm2.doEncrypt 的参数、返回值定不了
   * C3、C2 的先后和明文，要靠它里面那几次 SM3 的输入（x2 ‖ 明文 ‖ y2、x2 ‖ y2 ‖ ct）在本地核对。
   * 2026-12-06 kugou（signature，开始记录后的第一次请求还是「不确定」）：从写入位置往里追的函数（traced）不算外面那一层——
   * infSign 的 f 把签名写进参数对象、返回 null，摘要的输入只在它里面的 MD5 内部函数的参数里；按外面已经记了跳过，第一次请求就没有一处记到。
   * 和加密里的摘要一样，每次 traced 调用里每个内部函数最多读 DIGESTS_IN_CIPHER 次：按块调用的内部函数（每 64 字节进一次）再多的不读，
   * 算进「太频繁」。按函数分开算：按块的那个先用完次数时，后面算签名的那个照样读得到。
   * 进了没等到返回、已经不在调用栈里的（抛了异常退出的）不算外面那一层（见 stillRunning）
   */
  private insideRecorded(index: number, p: CallRecordPoint, stack: any[]): boolean {
    const now = Date.now();
    let inside = false;
    /** 最里面那一层（最后进去、还没返回的） */
    let last: CallRecordRow | null = null;
    /** 最里面那一层从写入位置往里追的函数（traced） */
    let traced: CallRecordRow | null = null;
    for (const [k, l] of [...this.open]) {
      // 还在执行的不管多久都留着，返回时记得全。停在半路太久的先交出去，以后返回的就可能不是开着的哪一条了（见 fromStart）
      const live = l.filter((r) => now - r.time < OPEN_MAX_MS || this.stillRunning(r, stack));
      for (const r of l) if (!live.includes(r)) { this.push(this.noReturn(r)); this.doubt.add(k); }
      if (live.length) {
        this.open.set(k, live);
        // 只算现在还在执行的（抛了异常退出的留在 open 里，等它超时）：在 await 处挂起的异步函数也不在调用栈里，它返回时照旧对上这一行
        const running = live.filter((r) => this.stillRunning(r, stack));
        if (!running.length) continue;
        if (this.plan?.points[k]?.kind === 'traced') { for (const r of running) if (!traced || (r.in ?? 0) > (traced.in ?? 0)) traced = r; continue; }
        inside = true;
        for (const r of running) if (!last || (r.in ?? 0) > (last.in ?? 0)) last = r;
      } else this.open.delete(k);
    }
    if (!inside) {
      if (!traced) return false;
      let per = this.coresIn.get(traced);
      if (!per) { per = new Map(); this.coresIn.set(traced, per); }
      const n = (per.get(index) ?? 0) + 1;
      per.set(index, n);
      if (n <= DIGESTS_IN_CIPHER) return false;
      this.tooHot(index, p);
      return true;
    }
    // 每次加密最多记 DIGESTS_IN_CIPHER 次（SM2 核对只要一次：KDF 的输入以 x2 ‖ y2 开头）；再多的（PBKDF2 那种在加密里算上千次摘要的）
    // 不读参数，但算进「太频繁」：页面不会因为每次都停下读参数被拖慢，太频繁了照样撤掉
    if (p.what === 'digest' && last && (last.what === 'cipher' || last.what === 'decipher')) {
      const n = (this.digestsIn.get(last) ?? 0) + 1;
      this.digestsIn.set(last, n);
      if (n <= DIGESTS_IN_CIPHER) return false;
      this.tooHot(index, p);
      return true;
    }
    const n = (this.nested.get(index) ?? 0) + 1;
    this.nested.set(index, n);
    if (n >= NESTED_HITS) {
      this.unarm(index, 'nested');
      this.hooks.log('info', '记录加密调用：' + p.label + ' 是别的已记录的加密函数内部调用的（外面那一层已经记了参数和返回值），不再单独记录它');
    }
    return true;
  }

  /**
   * 进了还没返回的那次调用现在是不是还在执行：它的函数还在这次暂停的调用栈里，而且在进入时的那一层
   * （调用它的那几帧没变，它下面的帧数和进入时一样）。
   * 2026-12-08 birdreport（用户：「记住我要的是所有网站都能分析的插件」）：页面只有公钥，包装库加密后拿公钥「解密」核对，
   * 解密里的模幂抛了异常、被外面接住，返回处的断点不会停。原来 5 秒内都算它们还在执行：接着算 sign 的 MD5 内部函数
   * 被当成「在别的已记录函数里面，外面那一层已经记了」跳过，连着三次就撤掉了——刷新后第一个请求的 sign 核对不出来
   */
  private stillRunning(r: CallRecordRow, stack: any[]): boolean {
    const at = this.openAt.get(r);
    if (!at) return true;
    const k = stack.length - at.depth;
    return k >= 1 && frameFn(stack[k]) === at.fn;
  }

  /** 现在这一帧（stack 的第 0 帧）和进去时是同一个函数、同一串调用位置 */
  private sameSpot(r: CallRecordRow, stack: any[], below: string): boolean {
    const at = this.openAt.get(r);
    return !at || (at.depth === stack.length && at.below === below && at.fn === frameFn(stack[0]));
  }

  /**
   * 这次返回的是哪一条进了还没返回的：同一份脚本里的同一个函数，调用它的那几层停在同样的地方（从进去到返回都不变）。原来只取这个点的最后一条：
   * 进去时没停过的那次调用（见 firstPlace）、在别处跳过没记的那次，返回时领走的是别的调用留下的一条，参数和返回值对不上（2026-12-15，对着页面自己的
   * 调用清单核对出来的）。这样的有几条时取最后一条，先记的那几次抛了异常，不会再返回。一条也没有：在返回处读参数，新记一条（undefined）。
   * async 函数、生成器会停在半路、换一处再接着执行（同一处 it.next() 也可能是另一次的），调用位置不作数：都给出来，由调用的地方对参数认（sameArgs）。
   * 进去时没读参数的（见 LAZY_MIN_TEXT）对不了，取最早的（straight 的取最后进去的）；只有一条、每次进去都记下了的（见 fromStart）就是它，不用对。
   * straight：从进去到现在一次也没停过的 async 函数（外面还有调用它的函数，或者就在排它的那一段里）。同一处最后进去的那一次就是它，前面的几次是停在半路了，不算抛了异常；
   * 入口撤过的、有分不清的不这样认，凭参数对。别处调用的都不是它（2026-12-16 7b 核对：参数一样的两次，前一次停在半路，后一次从没见过的地方进去、没停到，
   * 它返回的值记到了前一次头上）
   */
  private takeOpen(index: number, top: any, stack: any[], straight = false): CallRecordRow | CallRecordRow[] | undefined {
    const l = this.open.get(index);
    if (!l?.length) return undefined;
    const fn = frameFn(top), below = callersOf(stack);
    const mine = l.filter((r) => (this.openAt.get(r)?.fn ?? fn) === fn);
    const here = mine.filter((r) => this.sameSpot(r, stack, below));
    // 看不出会不会停在半路的：有同一串调用位置的就当不会
    const waits = mine.length ? this.mayWait(index, top) ?? !here.length : false;
    if (straight && here.length && !this.once.has(index) && !this.doubt.has(index) && !this.skipped) return this.takeRow(index, here[here.length - 1]);
    const maybe = straight ? here : mine;
    if (waits && maybe.length && !maybe.some((r) => this.lazyRows.has(r)) && !(maybe.length === 1 && this.fromStart(index, String(top.location?.scriptId ?? '')))) return maybe;
    const row = waits && !straight ? here[0] ?? mine[0] : here[here.length - 1];
    if (!row) return undefined;
    const gone = waits ? [] : here.slice(0, -1);
    for (const r of gone) this.push(this.noReturn(r));
    if (gone.length) this.primOpen = this.primOpen.filter((x) => !gone.includes(x.row));
    this.open.set(index, l.filter((r) => r !== row && !gone.includes(r)));
    return row;
  }

  /**
   * 停在半路的那几次调用里（rows），现在（now：照现在读到的）返回的是哪一次。null：哪一次都不是；undefined：分不清（可能是的那几条记在 unclear 里）。
   * 函数里从不重新赋值的参数（见 mayAssign）不一样的，不是它。剩下的：
   *  - 生成器、有了结果的 async 函数（value）返回的是值，配错了就是错的（2026-12-16 5d 核对：抛了异常的那一次，领走了后一次的返回值，因为有一个参数碰巧一样）：要认准。每次进去都记下了的（见
   *    fromStart），就在剩下的里面；不然要剩下的每一条参数都和现在一样、都是从不重新赋值的。剩下几条的，参数、调用它的地方都一样才不用分
   *  - 返回的 Promise 还没有结果的，没有值可记，认错了只是说明写得不对：剩下一条就是它；几条的，进去时读到的值现在都还在的那一次（里面的变量后来才有值，不比），
   *    几次都对得上时取对上的最多的。都对不全的（参数在里面改过了）：对上的最多、只有一次这么多的。取不到源码、看不出会不会停在半路的也这样认
   * 几条都行的：一次也没停过的（straight，见 takeOpen），是最后进去的那一次，前面的都停在半路；别的取最早的（先进去的先做完）
   */
  private sameArgs(index: number, rows: CallRecordRow[], now: CallRecordRow, stack: any[], value: boolean, straight = false): CallRecordRow | null | undefined {
    const pl = this.planned.get(index), { could, still, have, has, same } = this.fits(index, rows, now);
    if (!could.length) return null;
    let l = could;
    if (pl?.gen || value) {
      // async 函数：对象的内容也能分（见 fits）。它调用的函数改得碰巧一样的看不出来，标上是返回时读的
      if (still.length && still.length < could.length) { l = still; for (const r of still) for (const x of r.args) if (x.frame === 0 && x.name.includes('.')) x.held = true; }
      const sure = (this.fromStart(index, String(stack[0]?.location?.scriptId ?? '')) || l.every(same)) && new Set(l.map((r) => JSON.stringify([has(r), this.openAt.get(r)?.below]))).size === 1;
      if (!sure) l = [];
    } else if (could.length > 1 || !pl) {
      const fits = could.map((r) => { const x = has(r), n = x.filter((y) => have.has(y)).length; return { r, n, all: n === x.length }; });
      const most = (a: typeof fits): typeof fits => a.filter((x) => x.n === Math.max(...a.map((y) => y.n)));
      const whole = most(fits.filter((x) => x.all)), part = whole.length ? [] : most(fits).filter((x) => x.n > 0);
      l = (whole.length ? whole : part.length === 1 ? part : []).map((x) => x.r);
    }
    if (!l.length) { for (const r of could) this.unclear.add(r); return undefined; }
    return this.takeRow(index, l[straight ? l.length - 1 : 0]);
  }

  /** 同一个函数的两条，从不重新赋值的参数（见 mayAssign）有不一样的：不是同一次调用。只看字符串、数字、布尔（对象里的可以在里面改） */
  private differs(index: number, a: Values, b: Values): boolean {
    const plain = (r: Values): Map<string, string> => new Map([...r.args.filter((x) => x.frame === 0 && x.at !== undefined && x.s !== undefined && !x.name.includes('.')).map((x): [string, string] => [x.name, 's' + x.s]), ...(r.lits ?? []).map((x): [string, string] => [x.name, 'l' + x.text]),
      ...(r.longs ?? []).filter((x) => x.frame === 0).map((x): [string, string] => [x.name, 'n' + x.n + x.sample])]);
    const now = plain(b);
    return [...plain(a)].some(([name, v]) => now.has(name) && now.get(name) !== v && !this.mayChange(index, name));
  }

  /** 往上找到的那个点（见 climb）给现在返回的这一次开着的那一条：取走 */
  private foundOpen(top: any, stack: any[]): CallRecordRow | undefined {
    const k = this.climbedAt.get(climbKey(top)), r = k === undefined ? undefined : this.takeOpen(k, top, stack);
    return Array.isArray(r) ? undefined : r;
  }

  /** 停在往上找到的那个点的返回处，它自己那个点给这一次开着一条，在这里却没有断点（返回处太多，只下了一部分，见 RETURNS_MAX）：一样当它自己的返回了 */
  private ownReturn(hit: Bp[], stack: any[]): Bp[] {
    const b = hit.find((x) => x.role === 'return' && this.climbedIdx.has(x.point)), below = b ? callersOf(stack) : '';
    // V8 停在返回处时都给返回值：没有的不是返回（脚本换了内容，那个位置是别的一句了）
    if (!b || !stack[0]?.returnValue) return [];
    return [...this.open].filter(([k, l]) => !this.climbedIdx.has(k) && !hit.some((x) => x.role === 'return' && x.point === k) && l.some((r) => this.openAt.has(r) && this.sameSpot(r, stack, below))).map(([k]) => ({ ...b, point: k, extra: undefined }));
  }

  /** 往里追的函数返回了：连着几次返回的都不是字符串、字节的，不再记它。没读完的（见 CUT）不知道返回的是什么，不算 */
  private dulled(index: number, p: CallRecordPoint, row: CallRecordRow | undefined, gen: number, extra = false): void {
    if (p.kind !== 'traced' || index < this.initial || this.ended(gen)) return;
    if (extra) { if (row?.ret) this.spares.delete(index); else this.spare(index); return; }
    const n = row?.ret ? 0 : (this.dull.get(index) ?? 0) + 1, limit = this.climbedIdx.has(index) ? DULL_HITS_CLIMBED : DULL_HITS;
    this.dull.set(index, n);
    if (n < limit) return;
    this.unarm(index, 'dull');
    this.hooks.log('info', '记录加密调用：' + p.label + ' 连着 ' + limit + ' 次返回的都不是字符串或字节（取对象、取模块的工具函数），不再记录它');
  }

  /** 停在多下的返回处，没用上：连着几次的，撤掉它们。算「太频繁」「返回的不是字符串」都和原来那几处分开，不连累它们 */
  private spare(index: number): void {
    const n = (this.spares.get(index) ?? 0) + 1;
    this.spares.set(index, n);
    if (n >= DULL_HITS) this.dropExtra(index);
  }

  private dropExtra(index: number): void {
    for (const [id, b] of [...this.bps]) if (b.point === index && b.extra) this.unset(id, b);
  }

  /**
   * 开着的几条（rows）里，现在这一帧里的值（now）可能是哪几条的。could：从不重新赋值的参数没有不一样的。still（生成器不分）：里面记到的值现在都还在、函数自己不改的
   */
  private fits(index: number, rows: CallRecordRow[], now: Values): { could: CallRecordRow[]; still: CallRecordRow[]; have: Set<string>; has: (r: CallRecordRow) => string[]; same: (r: CallRecordRow) => boolean } {
    const pl = this.planned.get(index);
    const own = (r: Values): CallRecordValue[] => r.args.filter((x) => x.frame === 0 && x.at !== undefined), long = (r: Values): CallRecordLong[] => (r.longs ?? []).filter((x) => x.frame === 0);
    const has = (r: Values): string[] => [...own(r).map((x) => JSON.stringify([x.at, x.name, x.s, x.h])), ...(r.lits ?? []).map((x) => JSON.stringify([x.at, x.name, x.text])), ...long(r).map((x) => JSON.stringify([x.at, x.name, x.n, x.sample]))];
    const names = (r: Values): string[] => [...own(r), ...(r.lits ?? []), ...long(r)].map((x) => x.name);
    const have = new Set(has(now)), got = names(now);
    const could = rows.filter((r) => !this.differs(index, r, now));
    // 参数都和现在一样、都从不重新赋值；只记了没改过的那几个的（partial），对象里的不算少
    const same = (r: Values): boolean => { const n = names(r); return has(r).every((x) => have.has(x)) && !n.some((x) => this.mayChange(index, x)) && got.every((x) => n.includes(x) || this.mayChange(index, x) || (!!r.partial && x.includes('.'))); };
    // async 函数：对象的内容也能分：记到的值现在都还在、函数自己不改的那几次里面的。它调用的函数改得碰巧一样的看不出来，标上是返回时读的
    const still = pl && !pl.gen ? could.filter((r) => has(r).length > 0 && same(r)) : [];
    return { could, still, have, has, same };
  }

  /** 这一条返回了：不再是开着的 */
  private takeRow(index: number, row: CallRecordRow | undefined): CallRecordRow | undefined {
    if (row) this.open.set(index, (this.open.get(index) ?? []).filter((r) => r !== row));
    return row;
  }

  /**
   * 这一条（row）的参数不一定是进去时的：返回时才读的（进去时没停到、认不出是哪一次的），停在半路以后接着执行的。多半在循环里改过了：自己这一帧的只留从不重新赋值的
   * 字符串、数字（对象的内容可能在里面改过；2026-12-16 6d 核对：原来把最后一圈的值当成了参数）。why 写在 partial 里
   */
  private settled(index: number, row: CallRecordRow, why = '返回时才读的'): CallRecordRow {
    const keep = (name: string): boolean => !name.includes('.') && !this.mayChange(index, name);
    row.args = row.args.filter((x) => x.frame !== 0 || (x.at !== undefined && x.s !== undefined && keep(x.name)));
    if (row.lits) row.lits = row.lits.filter((x) => keep(x.name));
    if (row.longs) row.longs = row.longs.filter((x) => x.frame !== 0 || keep(x.name));
    row.partial = why + '，参数只记了没改过的';
    return row;
  }

  /**
   * 不会停在半路的函数，进去时没停到、返回时才读的。参数都是从不重新赋值的字符串、数字，现在读到的就是进去时的，算记全了；有对象的（内容可能在里面改过）、
   * this 是对象的（可能是一段字节）、参数表认不了的不算
   */
  private atReturn(index: number, row: CallRecordRow): CallRecordRow {
    const pl = this.planned.get(index), vars = this.locals.get(row);
    const names = pl && vars && !vars.has('arguments') ? paramNames(pl.text.src, pl.fn, pl.body) : null;
    const whole = !!names?.every((x) => vars!.get(x) === false && !this.mayChange(index, x));
    this.settled(index, row).late = true;
    if (whole) delete row.partial;
    return row;
  }

  /** 这个函数里有没有可能改 name（见 mayAssign） */
  private mayChange(index: number, name: string): boolean {
    const key = index + ' ' + name, had = this.assigns.get(key), pl = this.planned.get(index);
    if (had !== undefined || !pl) return had ?? true;
    const yes = mayAssign(pl.text.src, pl.fn, pl.body, pl.end, name);
    this.assigns.set(key, yes);
    return yes;
  }

  /**
   * 这一份脚本（sid）里，这个函数（会停在半路的）的每一次调用，进去时都停到了：按地址下的入口，脚本加载时就在（刷新以后的）。下断点以前就进去了、还停在半路的，以后接着
   * 执行、返回时不知道是它，所以脚本加载以后才下的不算。按地址下的在这一份里停对过，就不看后来又按编号下的。入口撤过的、有分不清的也不算
   */
  private fromStart(index: number, sid: string): boolean {
    const on = [...this.bps.values()].filter((b) => b.point === index && b.role === 'entry');
    const url = on.filter((b) => b.byUrl && !b.old?.includes(sid));
    return url.length > 0 && (url.some((b) => b.right?.has(sid)) || !on.some((b) => b.in?.includes(sid))) && !this.once.has(index) && !this.doubt.has(index) && !this.skipped;
  }

  /**
   * 停在入口上（不是记着的哪一次，见 again），可能是停在半路、没记着的一次接着执行：接着执行时还会经过入口的（见 comesBack）。async 函数接着执行时外面没有别的
   * 函数，外面有的就是刚进去
   */
  private mayGoOn(index: number, stack: any[], by: any): boolean {
    const pl = this.planned.get(index);
    return !!pl?.back && (pl.gen || (stack.length === 1 && !isFresh(by))) && !this.fromStart(index, String(stack[0]?.location?.scriptId ?? ''));
  }

  /** 进了没等到返回的那一条交出去之前，写上为什么没有返回值 */
  private noReturn(row: CallRecordRow): CallRecordRow {
    row.note = this.unclear.has(row) ? '有一次返回了，分不清是不是这一次' : '没等到返回';
    return row;
  }

  /**
   * 又进去了一次，这一次却不记（在已记录的函数里面）、没记上（见 unseen）：同一处以前进去、还开着的都是抛了异常的（见 takeOpen），先交出去，不然它们会领走这一次的
   * 返回值（2026-12-16 7b 用随机的慢命令跑出来的）。会停在半路的是按参数认的，不用（见 sameArgs）。gen：这次暂停，它自己记下的不算。why：停在返回处的，为什么没记上：
   * 最后一条就是返回的这一次
   */
  private older(index: number, stack: any[], gen: number, why = ''): void {
    const l = this.open.get(index);
    if (!l?.length || this.mayWait(index, stack[0])) return;
    const below = callersOf(stack), gone = l.filter((r) => this.openAt.get(r)?.gen !== gen && this.sameSpot(r, stack, below));
    gone.forEach((r, i) => {
      this.noReturn(r);
      if (why && i === gone.length - 1) r.note = why + '，返回值没有记';
      this.push(r);
    });
    this.open.set(index, l.filter((r) => !gone.includes(r)));
    if (!this.primOpen.some((x) => gone.includes(x.row))) return;
    this.primOpen = this.primOpen.filter((x) => !gone.includes(x.row));
    if (!this.primOpen.length) void this.disarmPrims();
  }

  /** 停下了，没来得及记（见 bounded）、读的时候出了错的（why）：停在入口的，这一次以后的返回值不是以前那几条的；停在返回处的，它自己那一条写明返回值没有记 */
  private unseen(params: any, hit: Bp[], gen: number, why = CUT): void {
    const stack: any[] = Array.isArray(params?.callFrames) ? params.callFrames : [];
    if (stack[0]) for (const b of hit) if (b.role === 'return' || !this.planned.get(b.point)?.loop) this.older(b.point, stack, gen, b.role === 'return' ? why : '');
  }

  /** 这个函数会不会停在半路、换一层再接着执行（async 函数、生成器，见 suspends）；取不到源码、看不出来的给 null */
  private mayWait(index: number, frame: any): boolean | null {
    const had = this.waiting.get(index);
    if (had !== undefined) return had;
    const fl = frame?.functionLocation;
    const s = fl ? this.textNow(String(fl.scriptId ?? frame.location?.scriptId ?? '')) : null;
    const w = s ? suspends(s.src, scriptOffset(s, fl)) : null;
    if (w !== null) this.waiting.set(index, w);
    return w;
  }

  /**
   * 2026-12-16：调用栈上（第 0 帧刚进去，从第 1 帧起）会停在半路的函数，各是开着的哪一次（见 CallRecordRow.under）。开着的和栈上的一样多：都在栈上。
   * 多出来的停在半路：async 函数接着执行时外面没有别的函数，外面还有的那一帧是从同样那几层进去的里面最后的一次；剩下的分不清，都列出来。
   * 开始记录以前就进去、一直停在半路的那一次（比如隔几秒问一次的循环）看不到：没看全的函数，接着执行的那一帧带上 0，读了参数对得上才认（见 callersOfRow）
   */
  private underOf(stack: any[], ask: CallerAsk[]): { under?: number[][] } {
    const under: number[][] = [];
    let fns: string[] | undefined;
    for (const [index, rows] of this.open) {
      const pl = this.planned.get(index), fn = rows.length && pl?.waits !== false ? this.openAt.get(rows[0])?.fn : undefined;
      if (!fn) continue;
      const on = (fns ??= stack.map(frameFn)).flatMap((x, k) => (k && x === fn ? [k] : []));
      if (!on.length || (!pl && !this.mayWait(index, stack[on[0]]))) continue;
      // all：每一次进去都看到了（见 fromStart）。lost：有哪一次进去了没有记下。都不是的，开始记录以前就进去、停在半路的也看不到
      const all = this.fromStart(index, String(stack[on[0]]?.location?.scriptId ?? '')), lost = this.once.has(index) || this.doubt.has(index) || this.skipped;
      const known = new Set<number>();
      let left = rows.filter((r) => this.openAt.get(r)?.fn === fn), n = on.length;
      for (const k of on) {
        if (!pl || pl.gen || lost || k === stack.length - 1 || (all && left.length === n)) continue;
        const below = callersOf(stack, k + 1), r = left.filter((x) => { const at = this.openAt.get(x)!; return at.depth === stack.length - k && at.below === below; }).pop();
        if (r) { under.push([r.seq]); known.add(k); left = left.filter((x) => x !== r); n--; }
      }
      const each = all && left.length === n;
      for (let k = 0; k < n && left.length; k++) under.push(each ? [left[k].seq] : [...left.map((r) => r.seq), ...(all ? [] : [0])]);
      if (!each && n === 1 && left.length && !left.some((r) => this.lazyRows.has(r))) ask.push({ index, frame: stack[on.find((k) => !known.has(k))!], rows: left, at: under.length - 1, lost });
    }
    return under.length ? { under } : {};
  }

  /** 照调用位置分不清是哪一次的那一帧（ask，见 underOf）：读它自己的参数，和开着的几条对（见 fits），不是的划掉 */
  private async callersOfRow(row: CallRecordRow, ask: CallerAsk[], gen: number): Promise<void> {
    for (const a of ask) {
      const lits: { name: string; text: string; at: number }[] = [], got = await this.readLocals(a.frame, 0, gen, false, false, lits).catch(() => null);
      if (!got || !row.under) continue;
      const { could, still } = this.fits(a.index, a.rows, { ...got, lits }), l = still.length ? still : could;
      // 参数都一样的就是它；有没记下的（lost）、没有能比的，也可能是没看到的那一次（0）。一条也不是：就是没看到的那一次；每一次都看到了的不会这样，照旧都列着
      const unseen = row.under[a.at].includes(0);
      if (l.length || unseen) row.under[a.at] = [...l.map((r) => r.seq), ...(unseen && (a.lost || !still.length) ? [0] : [])];
    }
  }

  /** 这一次执行的那一帧现在是调用栈里的第几帧（同一个函数，调用它的那几层都停在原处）；不在了给 -1 */
  private frameOf(at: OpenCall, stack: any[]): number {
    const k = stack.length - at.depth;
    return k >= 0 && frameFn(stack[k]) === at.fn && callersOf(stack, k + 1) === at.below ? k : -1;
  }

  /**
   * 又停在入口上的，是不是刚才那一次执行绕回来了（while (s.length < n) s = "0" + s 这种，开头就是循环的，入口每圈停一次）。2026-12-15 6d 核对：
   * 原来每圈另记一条，带返回值的那一条参数是最后一圈改过的值。调用它的那几层都停在原处的就是：再从那里调用的话，先停在调用的那一处，上一次已经算结束了
   * （见 LoopCall）。会停在半路的：循环里没有 await、yield 的，接着执行时不会再经过入口（见 comesBack），停到的是另一次。会再经过的分不清：async 函数接着执行时
   * 外面没有别的函数，这样停到的当成接着执行；生成器从哪里接着执行都可能，有停在半路的就当是它
   */
  private again(index: number, at: OpenCall, stack: any[], by: any): boolean {
    const pl = this.planned.get(index), mine = this.loops.filter((c) => c.index === index && c.at.fn === at.fn);
    const here = mine.find((c) => !c.away && c.at.depth === at.depth && c.at.below === at.below);
    const yes = !!here || (!!pl?.back && mine.some((c) => c.away) && ((stack.length === 1 && !isFresh(by)) || pl.gen));
    if (here) here.turned = true;
    // 也可能是另一次：当成接着执行的；生成器的调用处没有断点，同一处又调用了一次的。以后返回的、再停到入口的，不一定是记下的那一次
    // async 函数返回的值要配给哪一次，也要认准（见 surely）
    if (yes && pl?.waits && !(here && (pl.gen ? this.siteOk(here) : !this.mayBeOther(here)))) this.doubt.add(index);
    return yes;
  }

  /** 这一次的调用处（LoopCall 的 site）的断点在那里放着：再从那里调用时先停得到（见 keepSites） */
  private siteOk(c: LoopCall): boolean { return !!c.site && !c.loose && (this.siteStops.get(placeKey(c.site)) ?? 0) < SITE_STOPS; }

  /** 开头就是循环的函数进去了一次（见 LoopCall）。停在半路、再也没有接着执行的会攒下来，一个函数最多留 64 次 */
  private loopIn(index: number, at: OpenCall, stack: any[]): LoopCall {
    const c: LoopCall = { index, at, site: this.calledFrom(index, stack), loose: true };
    this.loops.push(c);
    const mine = this.loops.filter((x) => x.index === index);
    if (mine.length > 64) { this.loops = this.loops.filter((x) => x !== mine[0]); this.doubt.add(index); }
    return c;
  }

  /** 现在（停在它里面）是从哪一处调用的，记下来（生成器的是 it.next() 那里）。浏览器直接调用的、WASM 调用的没有 */
  private calledFrom(index: number, stack: any[]): any {
    const loc = stack[1] && !isWasmFrame(stack[1]) ? stack[1].location : null;
    if (!loc?.scriptId) return null;
    const k = placeKey(loc), l = this.callers.get(index) ?? new Map<string, any>();
    l.delete(k);
    l.set(k, placeOf(loc));
    for (const x of [...l.keys()].slice(0, -SITES_MAX)) l.delete(x);
    this.callers.set(index, l);
    return l.get(k);
  }

  /**
   * 停下时先看（stack 是空的：页面没有代码在执行了；paused：现在停着没有）：开头就是循环的函数，记着的那几次还在不在调用栈里。不在的是抛了异常，不会再返回，照已经读到的交出去；
   * async 函数、生成器的是停在半路了。都不在执行了（停在半路的不算）的，撤着的入口下回来；正要从见过的地方再调用的（sites，多半是自己调自己）也下回来，下一次就停得到
   */
  private async loopsOver(stack: any[], sites: string[] = [], paused = false, gen = 0): Promise<void> {
    const over: LoopCall[] = [];
    for (const c of this.loops) {
      const gone = this.frameOf(c.at, stack) < 0, pl = this.planned.get(c.index);
      // 停在半路过的就一直算：接着执行时换了地方，同一处再进去的可能是另一次（见 again）
      if (pl?.waits) c.away = c.away || gone;
      else if (gone) over.push(c);
    }
    this.loops = this.loops.filter((c) => !over.includes(c));
    for (const k of sites) this.siteStops.set(k, (this.siteStops.get(k) ?? 0) + 1);
    for (const { index, row } of over) {
      const l = this.open.get(index);
      if (!row || !l?.includes(row)) continue;
      this.open.set(index, l.filter((r) => r !== row));
      await this.threw(row);
    }
    const off = new Set([...this.bps.values()].filter((b) => b.off).map((b) => b.point));
    await Promise.all([...off].filter((i) => !this.loops.some((c) => c.index === i && !c.away) || sites.some((k) => this.callers.get(i)?.has(k))).map((i) => this.entryOn(i, stack, !paused, gen)));
    await this.keepSites();
  }

  /** 这一条不会再返回了（抛了异常）：照已经读到的交出去 */
  private async threw(row: CallRecordRow): Promise<void> {
    this.push(this.noReturn(row));
    if (!this.primOpen.some((x) => x.row === row)) return;
    this.primOpen = this.primOpen.filter((x) => x.row !== row);
    if (!this.primOpen.length) await this.disarmPrims();
  }

  /**
   * 现在返回的，有没有可能不是记着的这一次（c），是后来的另一次：前一次抛了异常，又从同样的地方进去了。停在入口时当成绕了一圈（见 again），入口撤着的停都没停。
   * 调用处下得了断点的，看得出来（见 LoopCall）。别的看不出来：浏览器直接调用的，几个微任务排在一起，问「执行完没有」的答复排在它们后面（见 afterTask）；取属性、
   * 比较大小时调用的，调用处下不了断点（2026-12-16 6d 核对：Promise.resolve(s).then(f) 连着几次，后一次的返回值配给了抛了异常的前一次）。V8 写的是谁排的
   * （asyncStackTrace 的 description）说明不了：定时器回调里排的 queueMicrotask(f)、{ then: f }，写的也是 setTimeout（2026-12-16 7b 在 Chrome 159 里核对）
   */
  private mayBeOther(c: LoopCall): boolean {
    return (!!c.turned || !!c.loose || this.once.has(c.index)) && !this.siteOk(c);
  }

  /**
   * 2026-12-16：async 函数（开头是循环的）这次返回的是值（见 settledValue），一定就是记着的这一次（c）：外面还有调用它的函数，或者 V8 说它是刚进去的（by），从进去到
   * 现在就一次也没停过，是同一处最后进去的；后来又从同一处进去过的，另外看（见 mayBeOther）
   */
  private surely(c: LoopCall, stack: any[], by: any): boolean { return (stack.length > 1 || isFresh(by)) && !this.mayBeOther(c); }

  /**
   * 调用处的断点（见 LoopCall）现在该在哪几处：正在执行的那几次各自的；撤过入口的函数正在执行的，见过的几处都要（它里面自己调自己、抛了异常以后从别处
   * 再调用，都先停在那里）。多的撤掉，少的下上。V8 没放在那一处的（不是写出来的调用：取属性、比较大小时调的）、停得太多的（见 SITE_STOPS）不要
   */
  private async keepSites(): Promise<void> {
    const want = new Map<string, any>();
    for (const c of this.loops) {
      if (c.away) continue;
      if (c.site) want.set(placeKey(c.site), c.site);
      if (this.once.has(c.index)) for (const [k, loc] of this.callers.get(c.index) ?? []) want.set(k, loc);
    }
    for (const k of [...want.keys()]) if ((this.siteStops.get(k) ?? 0) >= SITE_STOPS) want.delete(k);
    for (const k of [...this.sites.keys()]) if (!want.has(k)) this.dropSite(k);
    await Promise.all([...want].map(([k, loc]) => {
      // 已经有了的；前一次停下时下的、还没答复的，也等它
      const had = this.sites.get(k);
      if (had) return had.done;
      // 那里已经有按编号下的（V8 同一处不让下第二个）：停在那里时一样先看
      if ([...this.bps.values()].some((b) => !b.byUrl && !b.off && b.in?.[0] === loc.scriptId && samePlace(b.at, loc))) return undefined;
      const x: { id: string; done?: Promise<void> } = { id: '' }, doc = this.docs;
      this.sites.set(k, x);
      return x.done = (async () => {
        const r = await this.send('Debugger.setBreakpoint', { location: loc }).catch(() => null);
        x.id = String(r?.breakpointId ?? '');
        if (doc !== this.docs) { this.discard(x.id); return; }
        const right = !!x.id && samePlace(r.actualLocation, loc);
        if (!right) this.siteStops.set(k, SITE_STOPS);
        if (right && this.sites.get(k) === x) return;
        if (this.sites.get(k) === x) this.sites.delete(k);
        this.discard(x.id);
      })();
    }));
  }

  /** 撤掉调用处的一个断点（还没下好的，下好时看到不要了再撤） */
  private dropSite(k: string): void {
    const x = this.sites.get(k);
    this.sites.delete(k);
    if (x) this.discard(x.id);
  }

  private discard(id: string): void {
    if (!id) return;
    this.retire(id);
    void this.send('Debugger.removeBreakpoint', { breakpointId: id }).catch(() => undefined);
  }

  /** 换了文档、停止记录：正在执行的那几次、下在调用处的断点都作废 */
  private forgetLoops(): void {
    this.loops = [];
    this.rounds.clear();
    this.callers.clear();
    this.sites.clear();
    this.siteStops.clear();
    this.entered.clear();
    this.blind.clear();
    this.doubt.clear();
    this.asked = null;
    this.skipped = false;
  }

  /** 开头就是循环的函数又绕回了入口：HOT_WINDOW_MS（页面自己运行的时间）里是不是多停了 LOOP_ROUNDS 圈以上 */
  private manyRounds(index: number): boolean {
    const now = this.pageTime();
    const l = (this.rounds.get(index) ?? []).filter((t) => now - t < HOT_WINDOW_MS);
    l.push(now);
    this.rounds.set(index, l);
    return l.length > LOOP_ROUNDS;
  }

  /**
   * 开头就是循环的函数，入口每圈停一次（见 again）。2026-12-16 5d 核对：一次转 10 圈的，调五次就按「太频繁」不再记录它了，后面的调用都漏。圈数多的
   * （见 LOOP_ROUNDS）：进去时记下以后，入口的断点先撤掉，循环里不再停；返回时、抛了异常以后（见 loopsOver）下回来。这中间再从见过的地方进去的，
   * 先停在调用的那一处（见 keepSites）。async 函数停在半路以后，这一段代码执行完就下回来（见 afterTask），接着执行时再停一回、再撤（5d 核对：原来不撤、
   * 每圈都算「太频繁」，一次转 25 圈的调两次就不再记录它了）。生成器停在半路的时候（同一段代码里）从没见过的地方又调用了一次的，会漏，返回时认不出是哪一次，不记。
   * top：正停在它的入口
   */
  private async entryOff(index: number, top: any): Promise<void> {
    this.once.add(index);
    const on = [...this.bps].filter(([, b]) => b.point === index && b.role === 'entry' && !b.off);
    const here = placeOf(top.location);
    const own = on.some(([, b]) => !b.byUrl && b.in?.[0] === here.scriptId);
    await Promise.all([...on.map(([id, b]) => {
      b.off = true;
      if (b.byUrl && !own) b.at = { lineNumber: here.lineNumber, columnNumber: here.columnNumber };
      return this.send('Debugger.removeBreakpoint', { breakpointId: id }).catch(() => undefined);
    }), this.keepSites(), this.afterTask(top, true)]);
  }

  /**
   * entryOff 撤掉的入口下回来。按地址下的，给停着的这一份里它真的在的位置：内容变了的那几份里和计划的不一样，V8 又是拿放下时那一处后面的源码在以后加载的里面找的
   * （2026-12-16 5d 核对：照计划的位置下，落在函数中间，刷新后加载的 iframe 里那一份跟着错）。同时有几份内容不一样的，V8 先放哪一份说不准：见过它入口的那几份里
   * 没放对的，各按编号补一个。一起发：发到一半这个函数不再记录了，后发的就没人撤了。
   * stack：现在正在执行的调用栈。里面有它、进去时没停到的（入口撤着、从没见过的地方进去的），先记下来：它绕回来停在入口上，不是又进去了一次。
   * live：没有停着，它可能正在转圈（见 settleEntry）。gen：停着的时候下的；没下好就先放行了的，也一样
   */
  private async entryOn(index: number, stack: any[], live = false, gen = 0): Promise<void> {
    const p = this.plan?.points[index];
    const off = p ? [...this.bps].filter(([, b]) => b.point === index && b.off) : [];
    if (!off.length) return;
    this.running(index, stack);
    const putting = this.putEntry(index, p!, [...this.entered.get(index)?.values() ?? []], off);
    if (live) void this.settleEntry(index + ' ', putting);
    await putting;
    if (!live && this.ended(gen)) void this.settleEntry(index + ' ', Promise.resolve());
  }

  /**
   * 调用栈里正在执行这个函数的那几层，还没记着的记下来（见 LoopCall）。从没停到过的那几份里的也要（2026-12-16 5d 核对：同一个文件加载了两次，互相调用，开始记录时都正转着圈：
   * 停到过里面那一份的以后，外面那一份绕回来的当成了刚进去）：内容和计划时一样的脚本，看得出是不是它
   */
  private running(index: number, stack: any[]): void {
    const known = [...this.entered.get(index)?.values() ?? []].map((x) => x.fn), pl = this.planned.get(index);
    stack.forEach((f, k) => {
      const fn = frameFn(f), at = this.hooks.script?.(String(f?.functionLocation?.scriptId ?? ''));
      const is = known.includes(fn) || (!!pl?.hash && pl.fn >= 0 && at?.hash === pl.hash && scriptOffset({ ...pl.text, line: at.startLine, column: at.startColumn }, f.functionLocation) === pl.fn);
      if (!is || this.loops.some((c) => c.index === index && this.frameOf(c.at, stack) === k)) return;
      this.loops.push({ index, at: { depth: stack.length - k, fn, below: callersOf(stack, k + 1) }, site: this.calledFrom(index, stack.slice(k)), unknown: true });
    });
  }

  private async putEntry(index: number, p: CallRecordPoint, known: any[], off: [string, Bp][]): Promise<void> {
    const doc = this.docs;
    const put = (await Promise.all(off.map(async ([id, b]) => {
      b.off = false;
      if (!b.byUrl) this.dropSite(placeKey({ scriptId: b.in?.[0], ...b.at }));
      const r = await (b.byUrl ? this.send('Debugger.setBreakpointByUrl', { ...(p.url ? { url: p.url } : { scriptHash: p.hash }), ...b.at, ...this.stopWhen(index) })
        : this.send('Debugger.setBreakpoint', { location: { scriptId: b.in?.[0] ?? '', ...b.at }, ...this.stopWhen(index) })).catch(() => null);
      const now = String(r?.breakpointId ?? id);
      // 等答复的时候换了网页。按编号下的随旧网页没了；按地址下的可能到了新网页里才放上，它这时可能正在转圈（见 settleEntry）
      if (doc !== this.docs) { if (!b.byUrl) { if (r) this.discard(now); return []; } void this.settleEntry(index + ' ', Promise.resolve()); }
      if (now !== id) { if (this.bps.get(id) === b) { this.bps.delete(id); this.bps.set(now, b); } else this.discard(now); }
      const locs: any[] = r?.actualLocation ? [r.actualLocation] : Array.isArray(r?.locations) ? r.locations : [];
      const at = locs.map(placeKey), right = known.map(placeKey);
      if (b.byUrl) { b.stray = at.some((x) => !right.includes(x)); b.old = locs.map((x) => String(x?.scriptId ?? '')); }
      return at;
    }))).flat();
    if (!this.active || this.muted.has(index) || doc !== this.docs) return;
    await Promise.all(known.filter((x) => !put.includes(placeKey(x))).map((x) => this.setAt(index, { scriptId: x.scriptId }, x, 'entry').catch(() => null)));
  }

  /**
   * 现在停着的这一段代码执行完的时候，开头就是循环的函数没有一次还在执行了（见 loopsOver）。停着的时候就问：V8 在微任务里答复，正好是这一段执行完、下一段
   * 还没开始的时候（2026-12-16 在 Chrome 159 里核对：连着排的几个定时器，前一个抛了异常的，答复也在后一个开始之前）。等页面闲下来再问就晚了：定时器直接
   * 调用的，没有调用处可以下断点，后一个的返回值会配给抛了异常的前一个（6d 的 spinT）。frame：停着的那一帧。
   * stop：撤了入口的。等答复到了再下回来，一来一回要一两毫秒，紧接着的定时器、接着执行的 async 函数已经过去了（6d 核对：漏了两次）：
   * 让小函数执行到第二行时停一下（见 OVER_FN），停着的时候下回来。没停成的照样有答复。
   * 返回的等到了才能让页面继续：「继续」（还有下、撤断点）和问的走两条通道，后发的「继续」可能先到，那时停着的这一帧已经没了，问不成（2026-12-16 在 Chrome 159
   * 里核对：几次里就有一次）。所以再发一条同一条通道的，它答复了，前面问的 V8 就收到了
   */
  private async afterTask(frame: any, stop = false): Promise<void> {
    if (this.asked && (!stop || this.asked.stop)) return;
    const mine = { stop };
    this.asked = mine;
    if (stop && !this.over) {
      const o = { id: '' };
      this.over = o;
      void this.send('Debugger.setBreakpointByUrl', { url: OVER_URL, lineNumber: 1, columnNumber: 0 }).then((r) => {
        o.id = String(r?.breakpointId ?? '');
        if (o.id && this.over !== o) this.discard(o.id);
      }, () => { if (this.over === o) this.over = null; });
    }
    void this.taskOver(frame, stop).then((over) => {
      if (this.asked !== mine) return;
      this.asked = null;
      if (!this.active) return;
      if (over) return this.loopsOver([]);
      // 没答上来：过一会儿再问
      if (this.loops.some((c) => !c.away)) setTimeout(() => void this.afterTask(null), 500);
    }).catch(() => undefined);
    if (frame) await this.send('Runtime.releaseObjectGroup', { objectGroup: OVER_URL }).catch(() => undefined);
  }

  /** 正在执行的这一段代码执行完了（连同它留下的微任务里排在前面的）。frame：停着的那一帧（在它那个页面里问）；没有的照页面问，有代码在执行时 V8 也是等它执行完才看 */
  private taskOver(frame?: any, stop = false): Promise<boolean> {
    const objectId = frame?.scopeChain?.[0]?.object?.objectId, how = { awaitPromise: true, returnByValue: true, silent: true };
    return (objectId ? this.send('Runtime.callFunctionOn', { objectId, functionDeclaration: stop ? OVER_FN : readFn('async function () {}'), ...how }) : this.send('Runtime.evaluate', { expression: PROBE_EXPR, ...how })).then((r) => !r?.exceptionDetails, () => false);
  }

  /**
   * 开头就是循环的函数，入口的断点（put 下好）是页面可能正在执行的时候下的：它可能正转着圈，先停到的是半中间，看着像刚进去，参数其实改过了。
   * 下好以后第一次停到的不记，从它起就知道哪几次正在执行了（见 handle）；正在执行的代码都执行完了（见 taskOver）还没停到过的，以后停到的都是进去的时候（key 见 blind）。
   * 等答复的时候换了网页的照样算：按地址下的可能到了新网页里才放上
   */
  private async settleEntry(key: string, put: Promise<unknown>): Promise<void> {
    const doc = this.docs;
    let mine = new Set<string>();
    this.blind.set(key, mine);
    await put;
    if (doc !== this.docs) this.blind.set(key, mine = new Set());
    while (this.active && this.blind.get(key) === mine && !await this.taskOver()) await new Promise<void>((r) => setTimeout(r, 200));
    if (this.blind.get(key) === mine) this.blind.delete(key);
  }

  /** 等正在执行的代码执行完（办法见 deferReturns）。true：页面闲着；false：正停着；null：看不出来 */
  private async pageIdle(): Promise<boolean | null> {
    try { await this.send('Debugger.evaluateOnCallFrame', { callFrameId: '-', expression: '0', silent: true, timeout: EVAL_TIMEOUT_MS }); } catch (e: any) {
      const why = String(e?.message ?? e);
      return /while paused/i.test(why) ? true : /call frame/i.test(why) ? false : null;
    }
    return null;
  }

  /** 这个函数进得太频繁（按块算的内部函数、循环里的散列）：撤掉它的断点 */
  private tooHot(index: number, p: CallRecordPoint, extra = false): boolean {
    // 页面自己运行的时间
    const now = this.pageTime(), key = extra ? -1 - index : index;
    const l = (this.recent.get(key) ?? []).filter((t) => now - t < HOT_WINDOW_MS);
    l.push(now);
    this.recent.set(key, l);
    const max = p.kind === 'traced' ? HOT_HITS_TRACED : HOT_HITS;
    if (l.length <= max) return false;
    if (extra) { this.dropExtra(index); return true; }
    this.unarm(index, 'hot');
    this.hooks.log('info', '记录加密调用：' + p.label + ' ' + (HOT_WINDOW_MS / 1000) + ' 秒里被调用了 ' + max + ' 多次（' + (p.kind === 'traced' ? '多半是工具函数' : '算法内部的函数，或在循环里算') + '），不再记录它，免得拖慢页面');
    return true;
  }

  private async readEntry(params: any, index: number, p: CallRecordPoint, gen: number): Promise<CallRecordRow> {
    const frames: any[] = Array.isArray(params.callFrames) ? params.callFrames : [], ask: CallerAsk[] = [];
    const row: CallRecordRow = {
      seq: ++this.seq, time: Date.now(), point: index, in: ++this.tick, label: p.label, kind: p.kind, what: p.what,
      frames: frames.slice(0, 12).map(frameOf),
      args: [],
      ...this.underOf(frames, ask),
    };
    if (ask.length) await this.callersOfRow(row, ask, gen);
    const t0 = Date.now();
    // 几帧的局部变量一起问（各自一次往返，不用一帧等一帧）；到第一个问不到的帧为止
    const depth = p.kind === 'traced' || p.kind === 'shape' ? READ_FRAMES_TRACED : READ_FRAMES;
    const lits: { name: string; text: string; at: number }[] = [];
    const scans = await Promise.all(frames.slice(0, p.what === 'modpow' ? 1 : depth).map((f, i) => this.scanLocals(f, i, gen, p.kind !== 'core', p.what === 'modpow', i === 0 && p.kind !== 'core' && p.what !== 'modpow' ? lits : undefined).catch(() => null)));
    const cut = scans.findIndex((x) => !x);
    const kept = (cut < 0 ? scans : scans.slice(0, cut)) as LocalScan[];
    // 2026-12-15：要读的对象（各帧的、this）一次读完（见 OBJECTS_READER）
    const th = p.kind === 'core' || !kept.length ? null : thisObject(frames[0]);
    const ids = kept.flatMap((x) => x.objects);
    if (th) ids.push(th);
    const reads = await this.readObjects(ids, gen);
    const self = th ? thisValues(reads[ids.length - 1], p.what === 'modpow') : null;
    if (!th && kept.length) this.locals.set(row, kept[0].vars);
    row.read = 0;
    let off = 0;
    for (const g of kept) {
      row.args.push(...this.localValues(g, reads.slice(off, off + g.objects.length)));
      off += g.objects.length;
      // this 是一段字节（散列对象、字节数组的方法）：算在这一帧的参数里
      if (row.read === 0 && self) row.args.push(...self);
      row.read++;
    }
    const longs = kept.flatMap((x) => x.longs);
    if (longs.length) row.longs = longs;
    if (lits.length) row.lits = lits.slice(0, 8);
    if (this.missed.has(gen) && (!kept.length || kept[0].objects.length || th)) row.partial = CUT + '，参数没有记全';
    row.paused = Date.now() - t0;
    return row;
  }

  /** 记录中途加进来的函数（往上找到的、往里追到的）：进去时不读变量（见 LAZY_MIN_TEXT） */
  private lazy(index: number, p: CallRecordPoint): boolean {
    return p.kind === 'traced' && index >= this.initial;
  }

  /** 不读变量的一行：只记先后和调用栈，返回时看返回值再决定读不读 */
  private async bareRow(params: any, index: number, p: CallRecordPoint, gen: number): Promise<CallRecordRow> {
    const frames: any[] = Array.isArray(params.callFrames) ? params.callFrames : [], ask: CallerAsk[] = [];
    const row: CallRecordRow = {
      seq: ++this.seq, time: Date.now(), point: index, in: ++this.tick, label: p.label, kind: p.kind, what: p.what,
      frames: frames.slice(0, 12).map(frameOf),
      args: [], read: 0, paused: 0,
      ...this.underOf(frames, ask),
    };
    this.lazyRows.add(row);
    if (ask.length) await this.callersOfRow(row, ask, gen);
    return row;
  }

  /** 返回值值得读变量：至少 LAZY_MIN_TEXT 个字符的字符串，或一段字节、一个大整数（数字、对象、没有返回值的不读） */
  private worthReading(top: any, row: CallRecordRow): boolean {
    const v = top?.returnValue;
    if (!v || !row.ret) return false;
    if (v.type === 'string') return String(v.value ?? '').length >= LAZY_MIN_TEXT;
    return v.type === 'bigint' || (v.type === 'object' && row.ret.h !== undefined);
  }

  /** 进去时没读的函数返回了字符串或字节：读它这一帧的变量（参数和算出的中间值；太长的字节不读，不读 this，见 LAZY_MAX_BYTES）。seen：进去时停到了 */
  private async readAtReturn(top: any, row: CallRecordRow, gen: number, seen: boolean): Promise<void> {
    const t0 = Date.now();
    const lits: { name: string; text: string; at: number }[] = [];
    try {
      const got = await this.readLocals(top, 0, gen, true, false, lits, LAZY_MAX_BYTES).catch(() => null);
      if (this.missed.has(gen)) row.partial = CUT + '，参数没有记全';
      else if (got) {
        row.args.push(...got.args);
        if (got.longs.length) row.longs = got.longs;
        row.read = 1;
      }
      await this.asPassed(top, row, lits, gen, seen);
    } finally { row.paused = (row.paused ?? 0) + Date.now() - t0; }
  }

  /**
   * 返回时才读的变量里（自己这一帧的），哪些是传给它的：参数，函数里没有给它重新赋值的字符串、数字（看源码，见 mayAssign）。函数自己的变量标上 own，可能重新赋值过的参数标上 changed；
   * 对象、数组的内容标上 held，函数自己可能改过的、和返回值一样的（它调用的函数就地改的）算 changed。有参数原来的值看不到了的、看不出来的写 partial。
   * 2026-12-16 6d 核对：原来都当成传给它的。function sign(t) { var out = mix(t, SALT); return out; } 的 out 也成了「参数」，和返回值一样，加密过程里这一步当成
   * 只是换了写法收起来了；t = t + SALT 以后的 t 也说成是传给它的
   */
  private async asPassed(top: any, row: CallRecordRow, lits: { name: string; text: string; at: number }[], gen: number, seen: boolean): Promise<void> {
    // 读完的时候网页换了：脚本编号是旧网页的，不拿去问（见 docs）
    const h = this.past(gen) ? null : await this.headOf(top).catch(() => null);
    const changed = (name: string): boolean => {
      let yes = h!.set.get(name);
      if (yes === undefined) h!.set.set(name, yes = mayAssign(h!.src, h!.fn, h!.body, h!.end, name));
      return yes;
    };
    // 参数重新赋值过的，arguments 里的可能也跟着变了
    const set = !h || [...h.names].some(changed);
    let lost = set;
    for (const x of row.args) {
      if (x.frame !== 0) continue;
      const name = x.name.split('.')[0];
      if (!h || !(h.names.has(name) || name === 'this' || name === 'arguments')) { x.local = 'own'; continue; }
      if (x.name === name && x.s !== undefined) { if (changed(name)) x.local = 'changed'; continue; }
      const same = x.s !== undefined ? x.s === row.ret?.s : x.h === row.ret?.h;
      if ((name === 'arguments' && set) || changed(name) || changed(x.name === name ? name + '.0' : x.name) || same) { x.local = 'changed'; lost = true; } else x.held = true;
    }
    for (const x of row.longs ?? []) if (!h?.names.has(x.name)) x.local = 'own'; else if (changed(x.name)) x.local = 'changed';
    const own = h ? lits.filter((x) => h.names.has(x.name) && !changed(x.name)).slice(0, 8) : [];
    if (own.length) row.lits = own; else delete row.lits;
    // 进去时没停到的：不会停在半路的照调用栈认它里面的调用（见 CallRecordRow.late），会停在半路的认不出
    if (!seen) { if (h && suspends(h.src, h.fn) === false) row.late = true; else lost = true; }
    // 已经写着没读完的（见 CUT）不改
    if (lost) row.partial ??= '返回时才读的，参数只记了没改过的';
    if (row.partial && seen) row.late = false;
  }

  /** 停住的这一帧的函数：参数表、函数体在源码的哪里（见 heads） */
  private async headOf(top: any): Promise<Head | null> {
    const key = frameFn(top), had = this.heads.get(key), doc = this.docs;
    if (had !== undefined) return had;
    const at = top?.functionLocation, end = (Array.isArray(top?.scopeChain) ? top.scopeChain : []).find((x: any) => x?.type === 'local')?.endLocation;
    const s = at && end ? await this.sourceOf(String(at.scriptId ?? top.location?.scriptId ?? '')) : null;
    const fn = s ? scriptOffset(s, at) : -1, p = s ? paramsOf(s.src, fn) : null;
    const got = s && p ? { text: s, src: s.src, fn, body: p.body, end: scriptOffset(s, end), names: p.names, set: new Map<string, boolean>(), ahead: new Map<number, Ahead | null>() } : null;
    if (doc === this.docs) this.heads.set(key, got);
    return got;
  }

  /**
   * 2026-12-14 《加密位置从值出发》（用户：「能不能插件自己分析出加密位置，比如一个陌生的没见过的网站」；同意「按代码写法挑函数 + 停下时往上找调用者」）。
   * 停在按写法挑出的函数（shape）里时，调用它的那几层还在执行：当场问 V8 这个函数里还会执行到的地方（restrictToFunction；从哪里问起见 returnsAhead），
   * 在它们的返回处下断点——同一次请求里它们返回时就记得到返回值（七麦：从异或函数往上，停在拦截器里写 analysis 的那一行）。
   * 最多往上 CLIMB_FRAMES 层，一次记录一共 CLIMB_MAX 个；同一个函数（V8 给的函数位置）只加一次。新加的点按往里追的函数（traced）记，
   * 报给面板（call-record-climbed）：面板把它们当成往里追的起点，求出它们调用的函数后用 setResolve 交回来
   */
  private async climb(params: any, from: number, gen: number): Promise<void> {
    const plan = this.plan;
    const frames: any[] = Array.isArray(params.callFrames) ? params.callFrames : [];
    if (!plan || frames.length < 2) return;
    const added: CallRecordClimbed[] = [], doc = this.docs;
    /** 这一次停下时新记的「进了还没返回」的行，外层的先进去：由里到外地记，in 从这几个数里由大到小地给（DeepSeek 任务 F 的 F2：原来按由里到外给，几层调用者时面板会把谁在谁里面判反） */
    const base = this.tick + CLIMB_FRAMES + 1;
    this.tick = base;
    for (let i = 1; i < Math.min(frames.length, CLIMB_FRAMES + 1); i++) {
      // 停止记录了（stop 已经把当时的断点撤掉）、网页换了：不再下新的，免得留下撤不掉的断点
      if (!this.active || this.past(gen)) break;
      const fr = frames[i];
      const loc = fr?.location;
      const url = String(fr?.url ?? '');
      if (!loc?.scriptId || isWasmFrame(fr) || /^(chrome-extension|devtools):/.test(url)) continue;
      // HTML 事件属性每次重建都可能换 scriptId。先跳过，不能让它占用调用者名额或命中同 URL 的旧点。
      if (/^on[a-z]+$/.test(fr.functionName ?? '')) continue;
      const fl = fr.functionLocation;
      if (!fl || (fl.scriptId != null && fl.scriptId !== loc.scriptId)) continue;
      const key = climbKey(fr);
      let index = this.climbedAt.get(key);
      if (index === undefined && (this.climbed.has(key) || this.climbs >= CLIMB_MAX || plan.points.length - this.gone.size >= POINTS_MAX)) continue;
      if (index !== undefined && this.muted.has(index)) continue;
      // 内联事件的源码可能只有几条语句，没有参数表和函数体。即使同一地址曾经有点也要核对当前帧。
      const look = await this.returnsAhead(fr);
      if (!this.active || this.past(gen) || doc !== this.docs) break;
      if (!look?.value) continue;
      if (index === undefined) {
        try {
          const at = { lineNumber: Number(loc.lineNumber ?? 0), columnNumber: Number(loc.columnNumber ?? 0) };
          const got = await this.send('Debugger.getPossibleBreakpoints', { start: { scriptId: String(loc.scriptId), ...(look.from < look.at ? placeAt(look.text, look.from) : at) }, restrictToFunction: true });
          if (!this.active || this.past(gen) || doc !== this.docs) break;
          const locs = callerLocations(look, String(loc.scriptId), got?.locations);
          const pick = pickReturns(look.text.src, look.own, look.at, locs.map((l) => ({ at: scriptOffset(look.text, l), ret: l.type === 'return' })), RETURNS_MAX);
          const rets = pick.main.map((i) => locs[i]), extra = pick.extra.map((i) => locs[i]);
          // V8 说这里往后没有返回处（执行不到的、try … finally 里的）：停在别的地方时再看
          if (!rets.length && !extra.length) { look.value = false; continue; }
          this.climbed.add(key);
          const idx = plan.points.length;
          const label = '调用它的函数 ' + (String(fr.functionName ?? '') || '(匿名函数)');
          const point: CallRecordPoint = { label, kind: 'traced', what: 'fn', scriptId: String(loc.scriptId), ...(/^https?:/.test(url) ? { url } : {}), start: at, end: at };
          plan.points.push(point);
          this.climbs++;
          // 返回处正好是它结束的地方：不带大括号的箭头函数（见 Late）
          const end = (Array.isArray(fr.scopeChain) ? fr.scopeChain : []).find((x: any) => x?.type === 'local')?.endLocation;
          const t = point.url ? look.text : null;
          const tail = rets.some((r) => !!end && samePlace(r, end)) && await this.endsInArrow(point.scriptId, look.text, look.at, locs);
          let ok = false;
          this.climbedIdx.add(idx);
          // 先看它会不会停在半路：下断点时要用（见 stopWhen）
          this.mayWait(idx, fr);
          for (const r of [...rets, ...extra]) if (await this.setReturn(idx, { ...point, doc }, r, !tail && !!end && samePlace(r, end), !!t && /\s/.test(t.src[scriptOffset(t, r)] ?? ''), extra.includes(r))) ok = true;
          if (!this.active) break;
          if (this.past(gen)) { this.removeBps(idx); this.gone.add(idx); break; }
          if (!ok) { this.muted.add(idx); continue; }
          index = idx;
          this.climbedAt.set(key, idx);
          this.climbedFn.set(idx, fnPlace(fr));
          this.climbedFrom.set(idx, look.from);
          const calls = point.url ? null : this.nestOf(frames, i);
          if (calls) this.nests.set(idx, { key, scriptId: point.scriptId, calls });
          added.push({ index: idx, label, scriptId: point.scriptId, url, ...at, ...(fl?.scriptId ? { fn: { scriptId: String(fl.scriptId), lineNumber: Number(fl.lineNumber ?? 0), columnNumber: Number(fl.columnNumber ?? 0) } } : {}) });
        } catch { continue; /* 问不到这个函数里可以停的位置 */ } finally {
          // 没下完网页就换了：到新网页里停下时再找、再下
          if (this.past(gen)) this.climbed.delete(key);
        }
      } else {
        await this.moreReturns(index, fr, look);
        if (!this.active || this.past(gen)) break;
      }
      if (this.muted.has(index)) continue;
      // 它这时正在执行（进去在先）：现在就记一条「进了还没返回」的，返回时接着记返回值——先后（in / out）对得上，面板才分得出
      // 哪次调用是在它执行期间发生的（算出值的函数里最里面那个）。以前找到过的调用者也一样（同一个函数第二次、第三次被调用）；
      // 这一次已经有一条开着的就不再记（同一深度、别处调用的是以前抛了异常的那次）。这一次算进「太频繁」（DeepSeek 任务 F 的 F3：原来第一次不算，阈值晚一拍）
      const at: OpenCall = { depth: frames.length - i, fn: frameFn(fr), below: callersOf(frames, i + 1) };
      const here = (r: CallRecordRow): boolean => { const had = this.openAt.get(r); return had?.depth === at.depth && had.fn === at.fn && had.below === at.below; };
      const l = this.open.get(index) ?? [];
      if (l.some(here)) continue;
      // 它自己就有一个点（认出的、按写法挑的、往里追加进来的），这一次已经开着一条的，不再开：一次调用只记一行（2026-12-16 6d 核对：两行一个套着一个，加密过程多出一层，
      // 最里面的几步看不到了）。会停在半路的，接着执行时调用位置不一样，开着的哪一条都可能是它
      const own = [...this.open].flatMap(([k, rows]) => (this.climbedIdx.has(k) ? [] : rows.filter((r) => here(r) || (this.openAt.get(r)?.fn === at.fn && this.mayWait(k, fr)))));
      for (const r of own) r.up = true;
      if (own.length) continue;
      const p = plan.points[index];
      if (!p || this.tooHot(index, p)) continue;
      const row: CallRecordRow = {
        seq: ++this.seq, time: Date.now(), point: index, in: base - i, label: p.label, kind: 'traced', what: 'fn',
        frames: frames.slice(i, i + 12).map(frameOf),
        // 这时不读它的变量：返回了字符串或字节才读（见 LAZY_MIN_TEXT）
        args: [], read: 0,
      };
      this.lazyRows.add(row);
      l.push(row);
      if (l.length > 64) this.push(l.shift()!);
      this.open.set(index, l);
      this.openAt.set(row, at);
    }
    if (added.length) this.hooks.emit({ kind: 'call-record-climbed', from, points: added });
  }

  /**
   * 只在能核对函数体和调用位置时查询返回处。循环可能回到前面的 return（见 returnsFrom）；
   * 有完整函数头和作用域范围的表达式箭头、构造函数还可能隐式返回。
   */
  private async returnsAhead(fr: any): Promise<Ahead | null> {
    const end = fr.scopeChain?.find?.((s: any) => s?.type === 'local')?.endLocation;
    if (!end || (end.scriptId != null && end.scriptId !== fr.location.scriptId)) return null;
    const h = await this.headOf(fr).catch(() => null), at = h ? scriptOffset(h.text, fr.location) : -1;
    if (!h || at < h.body || at >= h.end || scriptOffset(h.text, end) !== h.end) return null;
    const had = h.ahead.get(at);
    if (had !== undefined) return had;
    const hash = this.hashOf(String(fr.functionLocation?.scriptId ?? fr.location?.scriptId ?? '')), key = hash + ' ' + h.fn;
    let own = hash ? this.owns.get(key) : undefined;
    if (own === undefined) {
      own = ownReturns(h.src, h.body, h.end);
      if (hash) this.owns.set(key, own);
    }
    const arrow = !own && bareArrow(h.src, h.body, h.fn) >= 0;
    const ctor = own && /(?<![\w$.])constructor\s*$/.test(h.src.slice(Math.max(0, h.fn - 40), h.fn));
    const got = own || arrow ? {
      text: h.text, own: own ?? { returns: [], loops: [] }, at, end: h.end,
      ...(own && !ctor ? returnsFrom(h.src, own, at) : { from: at, value: true }),
    } : null;
    h.ahead.set(at, got);
    return got;
  }

  /**
   * 以前找到过的调用者，这次停在它里面更前面的地方（if (a) return f(x); return g(x); 先停在后一处的）：这里到那里之间的返回处还没下，现在下。不下的话这一次返回时不停，
   * 开着的那一条会当成后一次调用的，别处调用的都算到它里面去
   */
  private async moreReturns(index: number, fr: any, look: Ahead): Promise<void> {
    const p = this.plan?.points[index], to = this.climbedFrom.get(index), doc = this.docs;
    if (!p || to === undefined || look.from >= to) return;
    if (!look.own.returns.some((r) => r.end < to && (r.at >= look.from || r.end >= look.at))) return;
    const got = await this.send('Debugger.getPossibleBreakpoints', { start: { scriptId: String(fr.location.scriptId), ...placeAt(look.text, look.from) }, end: { scriptId: String(fr.location.scriptId), ...placeAt(look.text, to) }, restrictToFunction: true }).catch(() => null);
    if (!Array.isArray(got?.locations) || doc !== this.docs) return;
    this.climbedFrom.set(index, look.from);
    const locs = callerLocations(look, String(fr.location.scriptId), got.locations), pick = pickReturns(look.text.src, look.own, to, locs.map((l) => ({ at: scriptOffset(look.text, l), ret: l.type === 'return' })), RETURNS_MAX);
    for (const i of pick.extra) await this.setReturn(index, { ...p, scriptId: String(fr.location.scriptId), doc }, locs[i], false, !!p.url && /\s/.test(look.text.src[scriptOffset(look.text, locs[i])] ?? ''), true);
  }

  /**
   * 调用栈第 i 帧往外，到这份脚本的最外层代码为止的每一层函数（Nest 的 calls）；中间隔着别的脚本、到不了最外层的给 null。
   * 最外层代码：V8 给的作用域里没有 local（Chrome 159 实测：函数都有，最外层、eval、模块都没有）
   */
  private nestOf(frames: any[], i: number): Nest['calls'] | null {
    const id = String(frames[i]?.location?.scriptId ?? '');
    const out: Nest['calls'] = [];
    for (let k = i; ; k++) {
      const f = frames[k];
      const scopes: any[] = Array.isArray(f?.scopeChain) ? f.scopeChain : [];
      if (!scopes.length || String(f.location?.scriptId ?? '') !== id) return null;
      const own = scopes.find((x) => x?.type === 'local');
      if (!own) return out;
      const call = frames[k + 1]?.location;
      if (!f.functionLocation || !own.endLocation || !call) return null;
      out.push({ fn: f.functionLocation, end: own.endLocation, call });
    }
  }

  /**
   * 往上找到的调用者返回了（页面已经继续）：它以后不会再执行的话，撤掉它的断点。一份脚本的最外层代码只执行一次（调试器开着时，同一个文件写在两个
   * script 里、同一段代码 eval 几次，都是各自的一份：Chrome 159 实测）；写在那里面、写出来当场调用的函数也只有这一次（calledOnce）。
   * 断点是按脚本编号下在这一份脚本上的，刷新后是新的一份、停下时重新找，所以什么也不少记。万一还是又执行了：停下时照新找到的调用者重新下
   */
  private async dropOnce(index: number): Promise<void> {
    const n = this.nests.get(index);
    if (!n) return;
    this.nests.delete(index);
    if (n.calls.length) {
      const s = await this.sourceOf(n.scriptId);
      if (!s || !n.calls.every((c) => calledOnce(s.src, scriptOffset(s, c.fn), scriptOffset(s, c.end), scriptOffset(s, c.call)))) return;
    }
    if (this.climbedAt.get(n.key) !== index) return;
    this.climbed.delete(n.key);
    this.climbedAt.delete(n.key);
    this.removeBps(index);
    this.gone.add(index);
  }

  /** 面板求出了往上找到的函数调用的函数（表达式原文）：它下一次停下时在那一帧里求（同 resolveCallees） */
  setResolve(index: number, resolve: string[]): void {
    const p = this.plan?.points[index];
    if (!p || this.resolved.has(index) || !resolve.length) return;
    p.resolve = resolve.slice(0, RESOLVE_MAX);
  }

  /**
   * 这个函数里调用的函数：在这一帧里只读地求表达式（读变量、读属性；throwOnSideEffect 固定为 true，会改东西的求不出来、跳过），
   * 是页面脚本里的函数的，读它的 [[FunctionLocation]]（bind 过的读 [[TargetFunction]] 的）。每个函数只求一次
   */
  private async resolveCallees(top: any, index: number, p: CallRecordPoint, gen: number): Promise<void> {
    if (!p.resolve?.length || this.resolved.has(index) || !top?.callFrameId || this.past(gen)) return;
    this.resolved.add(index);
    const exprs = p.resolve.slice(0, RESOLVE_MAX), doc = this.docs;
    const got = await Promise.all(exprs.map(async (expr): Promise<CallRecordFound | null> => {
      try {
        const r = await this.read(gen, 'Debugger.evaluateOnCallFrame', { callFrameId: top.callFrameId, expression: expr, throwOnSideEffect: true, silent: true, objectGroup: GROUP, timeout: EVAL_TIMEOUT_MS });
        let o = r?.result;
        if (r?.exceptionDetails || !o) return null;
        for (let hop = 0; hop < 3 && o?.type === 'function' && o.objectId; hop++) {
          const pr = await this.read(gen, 'Runtime.getProperties', { objectId: o.objectId, ownProperties: true });
          const ips: any[] = Array.isArray(pr?.internalProperties) ? pr.internalProperties : [];
          const loc = ips.find((x) => x?.name === '[[FunctionLocation]]')?.value?.value;
          if (loc?.scriptId) return { expr, scriptId: String(loc.scriptId), lineNumber: Number(loc.lineNumber ?? 0), columnNumber: Number(loc.columnNumber ?? 0) };
          o = ips.find((x) => x?.name === '[[TargetFunction]]')?.value;
        }
        return null;
      } catch { return null; }
    }));
    this.releaseGroup(gen);
    // 求的时候网页换了（脚本编号是旧网页的）、暂停结束了：没求完。下一次停下时再求
    if (doc !== this.docs || this.missed.has(gen)) { this.resolved.delete(index); return; }
    this.hooks.emit({ kind: 'call-record-found', point: index, found: got.filter((x): x is CallRecordFound => !!x), tried: exprs.length });
  }

  /** 一帧的局部变量：字符串、数字当场记下（太长的只记样子）；对象先不读，记下要读的，由调用的地方和别的帧、this 的一起读（readObjects） */
  private async scanLocals(frame: any, index: number, gen: number, light = false, nums = false, lits?: { name: string; text: string; at: number }[], cap = 0): Promise<LocalScan> {
    const scope = (frame.scopeChain ?? []).find((s: any) => s.type === 'local');
    const vars = new Map<string, boolean>(), longs: CallRecordLong[] = [];
    if (!scope?.object?.objectId) return { slots: [], objects: [], vars, longs };
    const props = await this.read(gen, 'Runtime.getProperties', { objectId: scope.object.objectId, ownProperties: true }, true);
    // 这一帧最多读几个对象：函数自己这一帧 4 个；往上的帧，light（不是算法内部的函数）只读字符串，否则 2 个
    const maxObjects = index === 0 ? 4 : light ? 0 : 2;
    const slots: LocalSlot[] = [];
    const objs: ObjectRef[] = [];
    let objects = 0, strings = 0;
    const list: any[] = (props?.result ?? []).slice(0, 40);
    for (let at = 0; at < list.length; at++) {
      const pr = list[at];
      const v = pr?.value;
      if (!v) continue;
      const name = String(pr.name);
      vars.set(name, v.type === 'object' && v.subtype !== 'null');
      // 函数自己这一帧的值记下排第几（参数在前），写给人看时按这个顺序
      const pos = index === 0 ? { at } : {};
      if (v.type === 'string') {
        const s = String(v.value ?? '');
        if (s.length > (index === 0 ? MAX_TEXT : MAX_TEXT_UP)) { if (longs.length < LONGS_MAX) longs.push({ name, frame: index, ...pos, ...longText(s) }); }
        else if (strings < 12 && s.length > 0) { strings++; slots.push([{ name, frame: index, s, ...pos }]); }
      } else if (lits && !nums && (v.type === 'number' || v.type === 'boolean')) {
        // 数字、布尔（z(16)、D(…, false) 这类）：只记原样的写法
        lits.push({ name, text: String(v.unserializableValue ?? v.value), at });
      } else if (nums && (v.type === 'number' || v.type === 'bigint')) {
        const h = intHex(v);
        if (h) slots.push([{ name, frame: index, h, big: true }]);
      } else if (v.type === 'object' && v.objectId && v.subtype !== 'null' && objects < maxObjects && !(cap && sizeOf(v) > cap)) {
        objects++;
        slots.push({ obj: objs.push({ objectId: String(v.objectId), ...(v.subtype ? { subtype: String(v.subtype) } : {}) }) - 1, name, frame: index, pos });
      }
    }
    return { slots, objects: objs, vars, longs };
  }

  /** scanLocals 记下的对象读完以后（reads 与 scan.objects 一一对应）：按原来的先后排成这一帧的值，最多 16 个 */
  private localValues(scan: LocalScan, reads: (string | null)[]): CallRecordValue[] {
    return scan.slots.flatMap((x) => (Array.isArray(x) ? x : objectValues(reads[x.obj] ?? null, x.name, x.frame, x.pos))).slice(0, 16);
  }

  /** 一帧的局部作用域里的字符串和字节（入口处别的局部变量还没有值，读到的就是参数） */
  private async readLocals(frame: any, index: number, gen: number, light = false, nums = false, lits?: { name: string; text: string; at: number }[], cap = 0): Promise<{ args: CallRecordValue[]; longs: CallRecordLong[] }> {
    const scan = await this.scanLocals(frame, index, gen, light, nums, lits, cap);
    return { args: this.localValues(scan, await this.readObjects(scan.objects, gen)), longs: scan.longs };
  }

  private async readObject(objectId: string, gen: number): Promise<string | null> {
    try {
      const r = await this.read(gen, 'Runtime.callFunctionOn', { objectId, functionDeclaration: readFn(OBJECT_READER), returnByValue: true, throwOnSideEffect: true, silent: true });
      return r?.result?.type === 'string' && !r.exceptionDetails ? String(r.result.value) : null;
    } catch { return null; }
  }

  /**
   * 一次停下要读的几个对象一次读完（OBJECTS_READER），结果与 refs 一一对应。V8 按副作用拒绝了其中一个（整次求值都终止，里面的
   * try/catch 接不住）、不在同一个执行环境里（V8 不让把别的环境的对象当参数传）或者结果对不上：退回一个一个读，读到的与原来相同。
   * Proxy（如 Vue 3 的响应式对象、组件实例 this）读属性要调页面的拦截函数，多半按副作用被拒：单独读，不连累一起读的
   */
  private async readObjects(refs: ObjectRef[], gen: number): Promise<(string | null)[]> {
    const alone = refs.map((x) => (x.subtype === 'proxy' ? this.readObject(x.objectId, gen) : null));
    const ids = refs.filter((x) => x.subtype !== 'proxy').map((x) => x.objectId);
    let got: string[] | null = null;
    if (ids.length >= 2) {
      try {
        const r = await this.read(gen, 'Runtime.callFunctionOn', { objectId: ids[0], functionDeclaration: readFn(OBJECTS_READER), arguments: ids.map((objectId) => ({ objectId })), returnByValue: true, throwOnSideEffect: true, silent: true });
        got = r?.result?.type === 'string' && !r.exceptionDetails ? splitReads(String(r.result.value), ids.length) : null;
      } catch { got = null; }
    }
    let k = 0;
    return Promise.all(refs.map((x, i) => alone[i] ?? (got ? got[k++] : this.readObject(x.objectId, gen))));
  }

  /** 几个类数组里的字符串一次读完（STRINGS_LISTS_READER），结果与 ids 一一对应；读不成退回一个一个读（STRINGS_READER） */
  private async readLists(ids: string[], gen: number): Promise<string[][]> {
    const one = async (objectId: string): Promise<string[]> => {
      try {
        const r = await this.read(gen, 'Runtime.callFunctionOn', { objectId, functionDeclaration: readFn(STRINGS_READER), returnByValue: true, throwOnSideEffect: true, silent: true });
        return Array.isArray(r?.result?.value) && !r.exceptionDetails ? r.result.value.filter((x: unknown) => typeof x === 'string') : [];
      } catch { return []; }
    };
    if (ids.length < 2) return Promise.all(ids.map(one));
    try {
      const r = await this.read(gen, 'Runtime.callFunctionOn', { objectId: ids[0], functionDeclaration: readFn(STRINGS_LISTS_READER), arguments: ids.map((objectId) => ({ objectId })), returnByValue: true, throwOnSideEffect: true, silent: true });
      const v = r?.result?.value;
      if (!r?.exceptionDetails && Array.isArray(v) && v.length === ids.length && v.every((x: unknown) => Array.isArray(x))) return v.map((x: unknown[]) => x.filter((y): y is string => typeof y === 'string'));
    } catch { /* 一个一个读 */ }
    return Promise.all(ids.map(one));
  }

  private async readReturn(top: any, row: CallRecordRow, gen: number): Promise<void> {
    row.out = ++this.tick;
    const t0 = Date.now();
    try { await this.readReturnValue(top, row, gen); } finally { row.paused = (row.paused ?? 0) + Date.now() - t0; }
  }

  /**
   * 2026-12-16：async 函数停在返回处时，返回的 Promise 多半已经完成了，结果就是等它的人（await、then）拿到的值。还没完成的（return 的是另一个 Promise）给 null。
   * Chrome 159 实测：有没有 await、提前返回、箭头函数、方法都一样。原来只写「返回的是 Promise」，这种签名函数的返回值一直没有，加密位置也就定不了；连着几次还当成
   * 不返回字符串的工具函数撤掉
   */
  private async settledValue(v: any, gen: number): Promise<any | null> {
    if (v?.subtype !== 'promise' || !v.objectId) return null;
    const r = await this.read(gen, 'Runtime.getProperties', { objectId: String(v.objectId), ownProperties: true }).catch(() => null);
    const of = (name: string): any => (Array.isArray(r?.internalProperties) ? r.internalProperties : []).find((x: any) => x?.name === name)?.value;
    return of('[[PromiseState]]')?.value === 'fulfilled' ? of('[[PromiseResult]]') ?? null : null;
  }

  private async readReturnValue(top: any, row: CallRecordRow, gen: number): Promise<void> {
    const v = top.returnValue;
    if (!v) { row.note = '没读到返回值'; return; }
    if (v.type === 'string') {
      const s = String(v.value ?? '');
      if (s.length <= MAX_TEXT) row.ret = { s }; else row.note = '返回值太长（' + s.length + ' 个字符），没有记';
    } else if (v.type === 'bigint' && intHex(v)) row.ret = { h: intHex(v)!, big: true };
    else if (v.type === 'number' || v.type === 'bigint') row.ret = { s: String(v.unserializableValue ?? v.value) };
    else if (v.type === 'object' && v.objectId && v.subtype !== 'null') {
      // 记录中途加进来的函数返回的长字节（编码器、上报的缓冲）：不读（见 LAZY_MAX_BYTES）
      if (this.lazyRows.has(row) && sizeOf(v) > LAZY_MAX_BYTES) { row.note = '返回的数组有 ' + sizeOf(v) + ' 项，太长，没有记'; return; }
      const skip = NOT_BYTES.has(String(v.subtype ?? '')), r = skip ? null : await this.readObject(v.objectId, gen);
      if ((!skip || v.subtype === 'promise') && r === null && this.missed.has(gen)) row.note = CUT + '，返回值没有记';
      else if (r && r[0] === 'h') row.ret = { h: r.slice(1) };
      else if (r && r[0] === 'n' && r.length > 1) row.ret = { h: r.slice(1), big: true };
      else row.note = v.subtype === 'promise' ? '返回的是 Promise（结果要等它完成，没有记）' : '返回的是 ' + String(v.className ?? '对象') + '，不是字符串或字节';
    }
  }

  private push(row: CallRecordRow): void {
    this.outbox.push(row);
    if (this.outbox.length >= 50) { this.flush(); return; }
    if (!this.flushTimer) this.flushTimer = setTimeout(() => this.flush(), 250);
  }

  private flush(): void {
    if (this.flushTimer) { clearTimeout(this.flushTimer); this.flushTimer = null; }
    if (this.outbox.length === 0) return;
    const rows = this.outbox;
    this.outbox = [];
    this.hooks.emit({ kind: 'call-record-rows', rows });
  }

  /**
   * 2026-12-17 用户（剑鱼标讯，解密位置标成了解密钥的那一处）：进去了还没返回的（停在 await、返回时分不清是哪一次的、抛了异常的），进去时读到的参数早就有了，只是要等返回、
   * 停止记录才交出去。面板找拿着一段密文的那次解密调用时，先问一下这里：手里有这段文本（find）的几次。给的是拷贝，它们返回时照旧补上返回值交出去
   */
  openWith(find: CallRecordFind): CallRecordRow[] {
    // 已经返回了、攒着没发的先发：回答到面板时，那边有的就是到现在为止的全部
    this.flush();
    const holds = (r: CallRecordRow): boolean => r.args.some((x) => (x.s !== undefined ? x.s.length === find.n && sameLong(longText(x.s), find) : !!find.hex && !x.big && !!x.h?.startsWith(find.hex))) || !!r.longs?.some((x) => sameLong(x, find));
    return [...this.open.values()].flat().filter(holds).map((r) => ({ ...r }));
  }

  /** 进了还没返回的（抛了异常、还在运行）：照已经读到的发出去 */
  private flushOpen(): void {
    for (const l of this.open.values()) for (const row of l) this.outbox.push(this.noReturn(row));
    this.open.clear();
    for (const o of this.wasmOpen) { o.row.note = '没等到返回'; this.outbox.push(o.row); }
    this.wasmOpen = [];
  }

  async stop(reason: string): Promise<void> {
    if (!this.active) return this.ending ?? undefined;
    this.active = false;
    this.ending = this.end(reason);
    try { await this.ending; } finally { this.ending = null; }
  }

  private async end(reason: string): Promise<void> {
    this.probe = null;
    if (this.stopTimer) { clearTimeout(this.stopTimer); this.stopTimer = null; }
    // 先都算作撤掉了的（撤的过程中命中的直接继续），再一个个撤
    this.dropInstr();
    const ids = [...this.ebps.keys(), ...[...this.bps].filter(([, b]) => !b.via).map(([id]) => id), ...this.wbps.keys(), ...this.wasmBps.keys(), ...this.pbps.keys(), ...[...this.sites.values(), ...(this.over ? [this.over] : [])].map((x) => x.id).filter(Boolean)];
    for (const id of ids) this.retire(id);
    this.over = null;
    this.bps.clear();
    this.ebps.clear();
    this.evalSites.clear();
    this.once.clear();
    this.forgetLoops();
    this.late.clear();
    this.planned.clear();
    this.checked.clear();
    this.nests.clear();
    this.wbps.clear();
    this.pbps.clear();
    this.primOpen = [];
    this.wasmBps.clear();
    // 页面刷新后还没在同一处重新下的 WASM 断点：调试器不认，按编号撤不掉，记成留下的（见 WasmLeftovers）
    const stale = new Set<string>();
    for (const b of this.wasmAt.values()) if (this.wasmStale.has(b.sid)) { this.leftovers.add(b.sid, [b.col]); stale.add(b.sid); }
    this.wasmAt.clear();
    this.wasmStale.clear();
    this.wasmArmed.clear();
    try { await this.busy; } catch { /* 忽略 */ }
    await Promise.allSettled(this.arming);
    await this.dropFirstStmt();
    await Promise.all(ids.map((id) => this.send('Debugger.removeBreakpoint', { breakpointId: id }).catch(() => undefined)));
    // 调试器已经重新报上来的脚本现在就清（还没报的等报上来时清）
    for (const sid of stale) if (this.wasmLive.has(sid)) await this.leftovers.sweep(this.send, sid);
    await this.setCache(false);
    void this.send('Runtime.releaseObjectGroup', { objectGroup: GROUP }).catch(() => undefined);
    if (this.heapVia === 'on') { this.heapVia = undefined; await this.send('Performance.disable', {}).catch(() => undefined); }
    this.flushOpen();
    this.flush();
    this.hooks.emit({ kind: 'call-record-stopped', reason, total: this.seq });
  }

  /**
   * 页面刷新、跳转：按地址下的断点还在（V8 在新加载的同一个脚本里重新放上），继续记录；按脚本编号下的随旧文档失效。
   * 调试器断开：全部失效，记录结束
   */
  reset(reason: string): void {
    // 停着的那一次随旧网页没了，Chrome 不报 Debugger.resumed：算放行过了，读完、到时都不再发「继续」，免得落到新网页的第一次暂停上（见 docs 和 cdp-client 的 stopNow）。
    // 新网页的暂停总在换了网页的通知之后才到，不会在这里被算进去
    this.onResumed();
    this.docs++;
    this.lastGen = this.pauseGen;
    // 换了文档：调试器报过的 WASM 脚本要重新报；调试器断开：留下的断点也管不了了
    this.wasmLive.clear();
    if (!reason.startsWith('page')) this.leftovers.clear();
    if (!this.active) return;
    this.flushOpen();
    this.flush();
    if (reason.startsWith('page')) {
      for (const [id, b] of [...this.bps]) if (!b.byUrl) this.bps.delete(id);
      // 2026-12-18：eval 那一处是按编号下的，随旧文档没了；设着的「脚本开始执行前」的断点撤掉
      this.ebps.clear();
      this.evalSites.clear();
      this.dropInstr();
      // 2026-12-15：按位置下的点随旧文档没了，不再占 POINTS_MAX 的名额。往上找过的调用者只留有地址的（新文档里换了脚本编号也认得出来，
      // 见 climbKey），次数只算它们。原来都留着：CLIMB_MAX 刷新一次就用完，之后不再往上找；有地址的在新文档里换了编号，又当成新的加一遍
      // （同一处已经有断点，设不上，白占一个）；新文档的脚本编号和旧的重复时，还会把别的函数认成找过的
      if (this.plan) for (let i = 0; i < this.plan.points.length; i++) if (this.byLocation(i)) this.gone.add(i);
      for (const k of [...this.climbed]) if (!k.startsWith('url:')) this.climbed.delete(k);
      for (const k of [...this.climbedAt.keys()]) if (!k.startsWith('url:')) this.climbedAt.delete(k);
      this.climbs = this.climbedAt.size;
      // 「太频繁」从新文档起重新数（2026-12-16 5d 核对：两次加载里各调用二十几次的，加在一起过了 HOT_HITS，不再记录了）
      this.recent.clear();
      this.watchRecent.clear();
      for (const f of this.wasmFns) f.recent = [];
      // 返回处的断点是按旧文档的脚本编号下的，随它没了：新文档里停在入口时再下
      for (const [i, l] of [...this.late]) {
        const p = this.plan?.points[i];
        if (!p?.url && !p?.hash) { this.late.delete(i); continue; }
        l.ins.clear();
        l.entered = false;
      }
      this.nests.clear();
      this.waiting.clear();
      // 新文档的脚本编号可能和旧文档的重复（换了进程时从头编）：旧的源码、按编号认的都不留
      this.sources.clear();
      this.heads.clear();
      this.checked.clear();
      for (const pl of this.planned.values()) pl.sid = '';
      for (const b of this.bps.values()) { delete b.in; delete b.old; delete b.right; }
      this.copies.clear();
      this.forgetLoops();
      for (const i of [...this.once]) if (this.byLocation(i)) this.once.delete(i); else void this.entryOn(i, [], true);
      for (const b of this.strays.splice(0)) {
        const p = this.plan?.points[b.point];
        if (!p || this.muted.has(b.point)) continue;
        const put = this.setAt(b.point, p, b.at, b.role, b).catch(() => null);
        if (b.role === 'entry' && this.planned.get(b.point)?.loop) void this.settleEntry(b.point + ' ', put);
      }
      // 2026-12-07 gdtv.cn：WASM 的断点不丢。实测页面刷新后 V8 沿用同一个 WASM 脚本（编号不变），按脚本编号下的断点还在、照样停，
      // 原来在这里把它们从记着的里去掉，停下时又报不出编号（hitBreakpoints 是空的），当成用户的断点交给了面板，页面一直停在函数入口。
      // 现在都留着：停下时按位置认（wasmAt），调试器把脚本重新报上来时在同一处重新下（onWasmScript）
      for (const b of this.wasmAt.values()) this.wasmStale.add(b.sid);
      // 盯着的浏览器自带函数随旧文档失效：新文档的第一段脚本前重新下（「脚本第一条语句前暂停」一直开着）。下在它们上面的断点不用撤：也随旧网页没了，新网页里是另一些编号
      // （2026-12-16 在 Chrome 159 里核对：刷新、在同一个进程里重新加载、后退回到缓存里的旧网页，都是）
      this.wbps.clear();
      this.pbps.clear();
      this.primOpen = [];
      this.watchArmed = false;
      this.hookedNow = null;
      // 开着的开发者工具留下的旧文档那几次暂停的拷贝随旧文档放掉了：盯浏览器自带函数的次数、页面的堆都重新数
      this.primArmedAt = 0; this.primsSlow = false; this.primsOff = false; this.heapMin = null; this.heapAt = 0; this.heapSoft = false; this.heapOver = 0; this.heapHard = 0;
      // 按编号下的，换了文档等脚本报上来再下（见 onScript）
      const later = [...this.planned].some(([i, pl]) => !!pl.hash && !!this.plan?.points[i]?.url);
      // 还在开始：一个都没下上也不算完，下完了再看（见 start）
      if (this.starting || this.bps.size > 0 || this.late.size > 0 || later || this.wasmBps.size > 0 || (this.watches.length > 0 && this.firstStmt)) return;
      reason = '页面刷新或跳转，要记录的函数都在没有地址的脚本里，记录结束';
    } else reason = '调试器断开，记录结束';
    this.active = false;
    if (this.stopTimer) { clearTimeout(this.stopTimer); this.stopTimer = null; }
    this.bps.clear();
    this.wbps.clear();
    this.wasmBps.clear();
    this.pbps.clear();
    this.primOpen = [];
    if (reason.startsWith('页面')) for (const b of this.wasmAt.values()) this.leftovers.add(b.sid, [b.col]);
    this.wasmAt.clear();
    this.wasmStale.clear();
    this.wasmArmed.clear();
    // 调试器断开时打开的东西都已经没了；页面跳转后结束的：撤掉
    if (reason.startsWith('页面')) { void this.dropFirstStmt(); void this.setCache(false); this.discard(this.over?.id ?? ''); } else { this.firstStmt = null; this.cacheOff = false; }
    this.over = null;
    this.hooks.emit({ kind: 'call-record-stopped', reason, total: this.seq });
  }
}
