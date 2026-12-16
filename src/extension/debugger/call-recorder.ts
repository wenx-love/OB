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
import type { CallRecordPlan, CallRecordPoint, CallRecordRow, CallRecordValue, CallRecordFrame, CallRecordFound, CallRecordWatch, CallRecordHooked, CallRecordClimbed } from './types.js';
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
import { assignedAt, callArgsAt, lineStarts, offsetAt } from './call-site.js';

type Send = (method: string, params?: Record<string, unknown>) => Promise<any>;

export interface CallRecorderHooks {
  emit(ev: { kind: 'call-record-rows'; rows: CallRecordRow[] } | { kind: 'call-record-stopped'; reason: string; total: number }
    | { kind: 'call-record-found'; point: number; found: CallRecordFound[]; tried: number } | { kind: 'call-record-muted'; point: number; why: 'hot' | 'nested' | 'dull' | 'deep' | 'heap' }
    | { kind: 'call-record-climbed'; from: number; points: CallRecordClimbed[] }): void;
  /** 继续运行（resumed 事件不交给面板） */
  quiet(method: 'Debugger.resume'): Promise<void>;
  log(level: 'info' | 'warn', message: string): void;
  /** 2026-12-06 spa14：页面里的 WASM 模块和它们导出的函数（后台按调试器报的 WASM 脚本取的字节） */
  wasm?(): WasmModuleFuncs[];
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

interface Bp { point: number; role: 'entry' | 'return'; byUrl: boolean }
/** 一帧的局部变量里记下的：现成的值，或者要读的对象（objects 里第几个） */
type LocalSlot = CallRecordValue[] | { obj: number; name: string; frame: number; pos: { at?: number } };
/** 要读的一个页面对象（CDP 的 RemoteObject 里用到的两项） */
interface ObjectRef { objectId: string; subtype?: string }
interface LocalScan { slots: LocalSlot[]; objects: ObjectRef[] }
/** 一帧里记下的字符串：arguments 里的（已经读好），局部、块作用域里的字符串和要读的数组（lists 里第几个），按原来的先后 */
interface FrameScan { index: number; args: string[]; steps: ({ name: string; s: string } | { name: string; list: number })[]; lists: string[] }

const MAX_TEXT = 200_000;
/** 往上几帧的局部变量里的字符串只留短的（消息、密钥、它们的各段；整段的返回内容之类不要） */
const MAX_TEXT_UP = 20_000;
const READ_FRAMES = 5;
/** 一个函数最多在几个返回处下断点 */
const RETURNS_MAX = 12;
/** 进了这么久还没返回的调用（抛了异常、返回处没设上断点）：不再等 */
const OPEN_MAX_MS = 5000;
const NESTED_HITS = 3;
/** 一次加密、解密调用里面最多记几次摘要调用（见 insideRecorded） */
const DIGESTS_IN_CIPHER = 4;
const HOT_WINDOW_MS = 2000;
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
const STALL_MS = 3000;
const STALL_PAUSES = 8;
const STALL_POINT_HITS = 4;
/**
 * 探测用的表达式：一个已经完成的 Promise（async 函数给的是 V8 自带的 Promise，页面换掉 window.Promise 也调不到页面的函数）。
 * awaitPromise 时 V8 在微任务里才答复：页面正在执行的那段脚本没执行完，就一直不答复
 */
const PROBE_EXPR = '(async () => {})()';
const GROUP = 'ob-recover-call-record';
/**
 * 2026-12-15 DeepSeek 验收 H（网易云音乐：开始记录后页面一直停在 Paused in debugger）。记录造成的暂停一定要放行：
 * 停下以后 PAUSE_GUARD_MS 还没读完（读值、往上找调用者、求它调用的函数，哪一步卡住了），先让页面继续，这一次记到哪算哪；
 * 读值的队列也不等卡住的那一次（CHAIN_MAX_MS），后面的暂停照常读、照常放行
 */
const PAUSE_GUARD_MS = 2500;
const CHAIN_MAX_MS = PAUSE_GUARD_MS + 500;
/** 停下时在页面里只读求值的上限（毫秒）：调用处的实参里有页面函数的调用时，只读地（throwOnSideEffect）再算一遍会慢几十倍 */
const EVAL_TIMEOUT_MS = 300;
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
  'subtle-sign': 'SubtleCrypto.prototype.sign',
  'subtle-digest': 'SubtleCrypto.prototype.digest',
  'subtle-import': 'SubtleCrypto.prototype.importKey',
};
export const WATCH_LABEL: Record<CallRecordWatch['what'], string> = {
  'xhr-open': 'XMLHttpRequest.open', fetch: 'fetch', 'set-header': 'XMLHttpRequest.setRequestHeader', cookie: 'document.cookie 的写入', btoa: 'btoa',
  'subtle-encrypt': 'crypto.subtle.encrypt', 'subtle-sign': 'crypto.subtle.sign', 'subtle-digest': 'crypto.subtle.digest', 'subtle-import': 'crypto.subtle.importKey',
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
    if (!had) { by.set(w.what, { what: w.what, ...(w.names?.length ? { names: [...w.names] } : {}) }); continue; }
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
  /** 进了还没返回的调用进入时的调用栈有几帧、第 0 帧是哪个函数（见 stillRunning） */
  private openAt = new WeakMap<CallRecordRow, { depth: number; fn: string }>();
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
  /** 开始时给的函数个数（之后加进来的是往里追到的） */
  private initial = 0;
  private busy: Promise<void> = Promise.resolve();
  /** 记录造成的暂停一共用了多少毫秒（页面这些时间停着） */
  private pausedTotal = 0;
  /** 在途的「页面这段脚本执行完了没有」探测（见 watchStall）：什么时候发的、第几次 */
  private probe: { sent: number; gen: number } | null = null;
  private probeGen = 0;
  /** 探测发出以后停在猜的函数上的次数：一共几次、每个函数几次 */
  private stallPauses = 0;
  private stallHits = new Map<number, number>();
  /** 猜的函数最近 NOISE_WINDOW_MS 里每次停下的时间；记录的暂停最近 NOISE_WINDOW_MS 里每次的时间（见 noteNoise） */
  private noise = new Map<number, number[]>();
  private pauseTimes: number[] = [];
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
  /** 这次暂停到时放行的计时（见 PAUSE_GUARD_MS） */
  private guardTimer: ReturnType<typeof setTimeout> | null = null;
  /** 到时放行了几次 */
  private rescued = 0;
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
  private sources = new Map<string, { src: string; starts: number[] } | null>();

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
    const group = GROUP + '-hooks';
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

  /** 一个脚本的源码（取过的直接用；超过 8 MB 的不取） */
  private async sourceOf(scriptId: string): Promise<{ src: string; starts: number[] } | null> {
    if (this.sources.has(scriptId)) return this.sources.get(scriptId) ?? null;
    let got: { src: string; starts: number[] } | null = null;
    try {
      const r = await this.send('Debugger.getScriptSource', { scriptId });
      const src = typeof r?.scriptSource === 'string' ? r.scriptSource : '';
      if (src && src.length <= 8_000_000) got = { src, starts: lineStarts(src) };
    } catch { got = null; }
    this.sources.set(scriptId, got);
    while (this.sources.size > 6) this.sources.delete(this.sources.keys().next().value as string);
    return got;
  }

  /**
   * 2026-12-06 同花顺：停在浏览器自带的函数上时，第 0 帧是调用它的那一行。chameleon 换上去的 open 里是 this.setRequestHeader(Pn, c)，
   * c 是外面那个函数声明的变量（闭包里的），只读这一帧的 arguments、局部变量读不到。按停下的位置在源码里取出这次调用的实参
   * （写 document.cookie 的取等号右边），在第 0 帧里只读地求一遍（throwOnSideEffect）：Pn 读出来是 "hexin-v"，c 就是请求里的值
   */
  private async callSiteValues(frame: any, what: CallRecordWatch['what']): Promise<CallRecordValue[]> {
    const scriptId = String(frame?.location?.scriptId ?? '');
    if (!scriptId || !frame?.callFrameId) return [];
    const s = await this.sourceOf(scriptId);
    if (!s) return [];
    const at = offsetAt(s.src, s.starts, Number(frame.location.lineNumber ?? 0), Number(frame.location.columnNumber ?? 0));
    let exprs: string[];
    if (what === 'cookie') { const rhs = assignedAt(s.src, at); exprs = rhs ? [rhs] : []; }
    else exprs = callArgsAt(s.src, at);
    const out: CallRecordValue[] = [];
    for (let i = 0; i < exprs.length && i < 4; i++) {
      const e = exprs[i];
      // 字面量不用求（名字、地址里写死的，面板从请求里就看得到）
      if (!e || e.length > 400 || /^(["'`]).*\1$/s.test(e)) continue;
      try {
        const r = await this.send('Debugger.evaluateOnCallFrame', { callFrameId: frame.callFrameId, expression: '(' + e + '\n)', throwOnSideEffect: true, silent: true, objectGroup: GROUP, timeout: EVAL_TIMEOUT_MS });
        const v = r?.result;
        if (r?.exceptionDetails || !v || v.type !== 'string') continue;
        const text = String(v.value ?? '');
        if (text.length > 0 && text.length <= 20000) out.push({ name: e.length > 60 ? e.slice(0, 57) + '…' : e, frame: 0, s: text, arg: what === 'cookie' ? 0 : i });
      } catch { /* 这一个不读 */ }
    }
    return out;
  }

  isActive(): boolean { return this.active; }

  async start(plan: CallRecordPlan): Promise<{ points: { ok: boolean; entry?: boolean; ret?: boolean; error?: string }[]; watches: { ok: boolean; native?: boolean; error?: string }[]; wasm: { label: string; ok: boolean; error?: string }[] }> {
    if (this.active) await this.stop('重新开始');
    this.plan = plan;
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
    this.climbs = 0;
    this.gone.clear();
    this.probe = null;
    this.stallPauses = 0;
    this.stallHits.clear();
    this.noise.clear();
    this.pauseTimes = [];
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
    const points: { ok: boolean; entry?: boolean; ret?: boolean; error?: string }[] = [];
    for (let i = 0; i < plan.points.length; i++) points.push(await this.arm(i, plan.points[i]));
    let watches: { ok: boolean; native?: boolean; error?: string }[] = [];
    if (this.watches.length) {
      // 先在新文档最前面加暂停（之后刷新页面时在新文档里重新下），再在现在这份文档里下
      try {
        // Page 域要打开，新文档最前面的脚本才会执行（Blink 的页面代理打开后才接到「新文档」的通知）；别处不用 Page 域，停止记录时关掉
        await this.send('Page.enable', {});
        const r = await this.send('Page.addScriptToEvaluateOnNewDocument', { source: 'debugger;\n//# sourceURL=' + FIRST_STATEMENT_URL });
        this.firstStmt = r?.identifier ? String(r.identifier) : null;
      } catch (e: any) {
        this.hooks.log('warn', '记录加密调用：没能在新文档最前面加暂停，刷新页面后盯不了浏览器自带的函数（' + String(e?.message ?? e).slice(0, 160) + '）');
      }
      watches = await this.armWatches(null);
      this.watchArmed = true;
    }
    const wasm = await this.armWasm();
    this.active = this.bps.size > 0 || this.wbps.size > 0 || this.wasmBps.size > 0 || (this.watches.length > 0 && this.firstStmt !== null);
    if (!this.active) await this.dropFirstStmt();
    if (this.active) this.stopTimer = setTimeout(() => { void this.stop('到了时间上限（' + Math.round(plan.maxMs / 60000) + ' 分钟）'); }, plan.maxMs);
    if (this.active) await this.setCache(true);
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
          const r = byUrl ? await this.send('Debugger.setBreakpointByUrl', { url: m.url, lineNumber: 0, columnNumber: b.at })
            : await this.send('Debugger.setBreakpoint', { location: { scriptId: sid, lineNumber: 0, columnNumber: b.at } });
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
    this.busy = this.busy.then(() => this.bounded((async () => {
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
    })()));
  }

  /** 刷新后沿用的 WASM 脚本：刷新前按脚本编号下的断点在同一处再下一次（按地址下的调试器自己放回去了） */
  private async readoptWasm(sid: string): Promise<void> {
    this.wasmStale.delete(sid);
    for (const bp of [...this.wasmAt.values()]) {
      if (bp.sid !== sid || bp.byUrl || this.wasmFns[bp.fn]?.muted) continue;
      try {
        const r = await this.send('Debugger.setBreakpoint', { location: { scriptId: sid, lineNumber: 0, columnNumber: bp.col } });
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
  private async subtleArgs(frame: any): Promise<CallRecordValue[]> {
    const scriptId = String(frame?.location?.scriptId ?? '');
    if (!scriptId || !frame?.callFrameId) return [];
    const s = await this.sourceOf(scriptId);
    if (!s) return [];
    const at = offsetAt(s.src, s.starts, Number(frame.location.lineNumber ?? 0), Number(frame.location.columnNumber ?? 0));
    const exprs = callArgsAt(s.src, at);
    const out: CallRecordValue[] = [];
    const ev = async (expression: string): Promise<any> => {
      const r = await this.send('Debugger.evaluateOnCallFrame', { callFrameId: frame.callFrameId, expression, throwOnSideEffect: true, silent: true, objectGroup: GROUP, timeout: EVAL_TIMEOUT_MS });
      return r?.exceptionDetails ? null : r?.result ?? null;
    };
    for (let i = 0; i < exprs.length && i < 4; i++) {
      const e = exprs[i];
      if (!e || e.length > 400) continue;
      try {
        const v = await ev('(' + e + '\n)');
        if (!v) continue;
        if (v.type === 'string') { const text = String(v.value ?? ''); if (text.length <= 20000) out.push({ name: '#' + i, frame: 0, s: text, arg: i }); continue; }
        if (v.type === 'number') { out.push({ name: '#' + i, frame: 0, s: String(v.value), arg: i }); continue; }
        if (v.type !== 'object' || !v.objectId || v.subtype === 'null') continue;
        const r = await this.readObject(v.objectId);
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
    void this.send('Runtime.releaseObjectGroup', { objectGroup: GROUP }).catch(() => undefined);
    return out;
  }

  private async armWatches(callFrameId: string | null): Promise<{ ok: boolean; native?: boolean; error?: string }[]> {
    const out: { ok: boolean; native?: boolean; error?: string }[] = [];
    for (let i = 0; i < this.watches.length; i++) {
      const w = this.watches[i];
      const exprs = [WATCH_EXPR[w.what]];
      if (w.what === 'cookie') exprs.push("(Object.getOwnPropertyDescriptor(document, 'cookie') || {}).set");
      let ok = false, native: boolean | undefined, error: string | undefined;
      for (const expr of exprs) {
        try {
          const r = callFrameId
            ? await this.send('Debugger.evaluateOnCallFrame', { callFrameId, expression: expr, throwOnSideEffect: true, silent: true, objectGroup: GROUP, timeout: EVAL_TIMEOUT_MS })
            : await this.send('Runtime.evaluate', { expression: expr, throwOnSideEffect: true, silent: true, objectGroup: GROUP, timeout: EVAL_TIMEOUT_MS });
          const o = r?.result;
          if (r?.exceptionDetails || !o?.objectId || o.type !== 'function') continue;
          const loc = await this.locationOf(o.objectId);
          const condition = watchCondition(w);
          const bp = await this.send('Debugger.setBreakpointOnFunctionCall', { objectId: o.objectId, ...(condition ? { condition } : {}) });
          const id = String(bp?.breakpointId ?? '');
          if (!id) continue;
          this.wbps.set(id, { watch: i, native: !loc });
          ok = true;
          if (native === undefined || !loc) native = !loc;
        } catch (e: any) { error = String(e?.message ?? e).slice(0, 160); }
      }
      out.push(ok ? { ok, native } : { ok: false, error: error ?? '拿不到 ' + WATCH_LABEL[w.what] });
    }
    void this.send('Runtime.releaseObjectGroup', { objectGroup: GROUP }).catch(() => undefined);
    return out;
  }

  /** 页面脚本里的函数：V8 给的位置；浏览器自带的（没有位置）：null。bind 过的看目标函数 */
  private async locationOf(objectId: string): Promise<{ scriptId: string; lineNumber: number; columnNumber: number } | null> {
    let id: string | undefined = objectId;
    for (let hop = 0; hop < 3 && id; hop++) {
      const pr = await this.send('Runtime.getProperties', { objectId: id, ownProperties: true });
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
    if (!this.active || !plan) return { base: -1, points: [] };
    // 先把下标占好（下断点要等，等的时候可能又来一批）
    const base = plan.points.length;
    // 按位置下、断点已经没了的不算（见 gone）
    const take = points.slice(0, Math.max(0, POINTS_MAX - (base - this.gone.size)));
    plan.points.push(...take);
    const out: { ok: boolean; entry?: boolean; ret?: boolean; error?: string }[] = [];
    for (let j = 0; j < take.length; j++) out.push(await this.arm(base + j, take[j]));
    for (let j = take.length; j < points.length; j++) out.push({ ok: false, error: '记录的函数已经到上限（' + POINTS_MAX + ' 个）' });
    return { base, points: out };
  }

  /** 一个函数：问 V8 它里面可以停的位置，第一个是入口，类型是 return 的是返回处；各下一个断点 */
  private async arm(index: number, p: CallRecordPoint): Promise<{ ok: boolean; entry?: boolean; ret?: boolean; error?: string }> {
    try {
      const got = await this.send('Debugger.getPossibleBreakpoints', { start: { scriptId: p.scriptId, ...p.start }, end: { scriptId: p.scriptId, ...p.end }, restrictToFunction: true });
      const locs: any[] = Array.isArray(got?.locations) ? got.locations : [];
      if (!locs.length) return { ok: false, error: '这个函数里没有可以停的位置' };
      const entry = locs[0];
      const rets = locs.filter((l) => l.type === 'return');
      // 每个返回处都下（try { return a } catch { return b }、if (…) return a; return b：只下最后一个的话，从别处返回的调用记不到返回值）
      const retList = p.kind === 'core' ? [] : rets.length > RETURNS_MAX ? [...rets.slice(0, RETURNS_MAX - 1), rets[rets.length - 1]] : rets;
      const same = (a: any, b: any): boolean => a.lineNumber === b.lineNumber && (a.columnNumber ?? 0) === (b.columnNumber ?? 0);
      const set = async (loc: any, role: Bp['role']): Promise<boolean> => {
        const pos = { lineNumber: loc.lineNumber, columnNumber: loc.columnNumber ?? 0 };
        // 2026-12-15：eval 出来的脚本按 CDP 的哈希下（同样的代码再 eval 一次也停得到；和按地址的一样，刷新后也还在）
        const byUrl = !!p.url;
        const byHash = !byUrl && !!p.hash;
        const r = byUrl ? await this.send('Debugger.setBreakpointByUrl', { url: p.url, ...pos })
          : byHash ? await this.send('Debugger.setBreakpointByUrl', { scriptHash: p.hash, ...pos })
          : await this.send('Debugger.setBreakpoint', { location: { scriptId: p.scriptId, ...pos } });
        const id = String(r?.breakpointId ?? '');
        if (!id) return false;
        this.bps.set(id, { point: index, role, byUrl: byUrl || byHash });
        return true;
      };
      // 只有一个可以停的位置（(e) => x 这种）：入口和返回是同一处，在返回处一起读
      const entryOk = retList.some((r) => same(entry, r)) ? false : await set(entry, 'entry').catch(() => false);
      let retOk = false;
      for (const r of retList) if (await set(r, 'return').catch(() => false)) retOk = true;
      if (!entryOk && !retOk) return { ok: false, error: '设不上断点（这个位置可能已经有断点）' };
      return { ok: true, entry: entryOk, ret: retOk };
    } catch (e: any) {
      return { ok: false, error: String(e?.message ?? e).slice(0, 160) };
    }
  }

  /** 返回 true：这次暂停是记录用的，已处理（不交给面板）。同一处还有用户自己的断点时照常交给面板，这里只读、不继续 */
  onPaused(params: any): boolean {
    const gen = ++this.pauseGen;
    const mine = this.route(params, gen);
    // 2026-12-15：记录造成、要放行的暂停，到时一定放行（见 PAUSE_GUARD_MS）。交给面板的（同一处有用户的断点）不管
    if (mine) this.guard(gen);
    return mine;
  }

  /** 这次暂停交给哪一段读（排进读值的队列）；返回 true：记录造成、读完放行 */
  private route(params: any, gen: number): boolean {
    // 加在新文档最前面的那句 debugger：给盯着的函数重新下断点，然后继续（记录已经结束的也直接继续）
    if (isFirstStatementPause(params)) {
      this.busy = this.busy.then(() => this.bounded(this.onFirstStatement(params, gen)));
      return true;
    }
    // 2026-12-07 gdtv.cn：撤不掉、还留在 WASM 模块里的断点（停止记录前页面刷新过）：直接继续，不交给面板
    if (this.leftovers.matches(params)) {
      this.busy = this.busy.then(() => this.bounded(this.resumeIf(gen)));
      return true;
    }
    // 刷新后沿用的 WASM 脚本：刷新前下的断点还在，停下时报不出编号（hitBreakpoints 是空的）：按位置认
    if (this.active && noHits(params)) {
      const at = wasmPauseAt(params);
      const bp = at ? this.wasmAt.get(at) : undefined;
      if (bp) {
        this.busy = this.busy.then(() => this.bounded(this.handleWasm(params, [bp], true, gen)));
        return true;
      }
    }
    const hits: string[] = Array.isArray(params?.hitBreakpoints) ? params.hitBreakpoints.map(String) : [];
    // WASM 导出函数的入口、出口
    const wasmHits = hits.filter((h) => this.wasmBps.has(h));
    if (wasmHits.length) {
      const foreign = hits.some((h) => !this.wasmBps.has(h) && !this.bps.has(h) && !this.wbps.has(h) && !this.retired.has(h));
      this.busy = this.busy.then(() => this.bounded(this.handleWasm(params, wasmHits.map((h) => this.wasmBps.get(h)!), !foreign, gen)));
      return !foreign;
    }
    const prim = hits.filter((h) => this.pbps.has(h));
    if (prim.length) {
      const foreign = hits.some((h) => !this.pbps.has(h) && !this.retired.has(h));
      this.busy = this.busy.then(() => this.bounded(this.handlePrim(params, this.pbps.get(prim[0])!, !foreign, gen)));
      return !foreign;
    }
    const watched = hits.filter((h) => this.wbps.has(h));
    if (watched.length) {
      const foreign = hits.some((h) => !this.wbps.has(h) && !this.bps.has(h) && !this.retired.has(h));
      const plain = hits.filter((h) => this.bps.has(h));
      // 同一处既是盯着的函数又是记录的加密函数的不会有（盯的是浏览器自带的、页面换上去的 XMLHttpRequest、fetch）：只按盯着的读
      this.busy = this.busy.then(() => this.bounded(this.handleWatch(params, watched.map((h) => this.wbps.get(h)!), !foreign && !plain.length, gen)));
      if (plain.length) this.busy = this.busy.then(() => this.bounded(this.handle(params, plain.map((h) => this.bps.get(h)!), !foreign, gen)));
      return !foreign;
    }
    const ours = hits.filter((h) => this.bps.has(h));
    const gone = hits.filter((h) => !this.bps.has(h) && this.retired.has(h));
    if (ours.length === 0 && gone.length === 0) return false;
    const foreign = hits.length > ours.length + gone.length;
    if (!this.active || ours.length === 0) {
      // 已经停止记录、或命中的都是刚撤掉的断点：不记，直接继续（同一处还有用户自己的断点时交给面板）
      if (foreign) return false;
      this.busy = this.busy.then(() => this.bounded(this.resumeIf(gen)));
      return true;
    }
    this.busy = this.busy.then(() => this.bounded(this.handle(params, ours.map((h) => this.bps.get(h)!), !foreign, gen)));
    return !foreign;
  }

  /** 继续运行：这次暂停之后又停过（页面跳转时旧的暂停已经被浏览器结束了）就不发，免得把新的那次暂停放走 */
  private async resumeIf(gen: number): Promise<void> {
    if (gen !== this.pauseGen || this.resumedGen === gen) return;
    this.resumedGen = gen;
    this.unguard();
    try { await this.hooks.quiet('Debugger.resume'); } catch { /* 已经继续 */ }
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
    this.resumedGen = this.pauseGen;
    this.unguard();
  }

  /** 到时还没放行（见 PAUSE_GUARD_MS）：先放行，读到一半的那一次记到哪算哪（之后的读取在已经继续的页面上出错，不记） */
  private rescue(gen: number): void {
    if (gen !== this.pauseGen || this.resumedGen === gen) return;
    this.resumedGen = gen;
    this.rescued++;
    if (this.rescued <= 3 || this.rescued % 20 === 0) this.hooks.log('warn', '记录加密调用：读一次调用用了 ' + PAUSE_GUARD_MS / 1000 + ' 秒还没读完，先让页面继续（这一次记到哪算哪；第 ' + this.rescued + ' 次）');
    void this.hooks.quiet('Debugger.resume').catch(() => undefined);
  }

  /**
   * 放掉读值时留下的对象（GROUP）。只有最新那次暂停的读取放：读得慢的那一次被 bounded 放过以后才读完，这时后一次暂停的读取可能正拿着
   * 同一组里的对象读参数、局部变量，放掉了那边就读不到（2026-12-15 7b 复核）。最新的那次读完时一起放；停止记录时也放
   */
  private releaseGroup(gen: number): void {
    if (gen !== this.pauseGen) return;
    void this.send('Runtime.releaseObjectGroup', { objectGroup: GROUP }).catch(() => undefined);
  }

  /** 读值的队列里的一项最多等 CHAIN_MAX_MS：卡住的那一次不挡住后面的暂停（它自己到时也会被放行，见 rescue） */
  private bounded(p: Promise<void>): Promise<void> {
    return new Promise<void>((resolve) => {
      const t = setTimeout(resolve, CHAIN_MAX_MS);
      p.then(() => { clearTimeout(t); resolve(); }, () => { clearTimeout(t); resolve(); });
    });
  }

  private async handle(params: any, hit: Bp[], resume: boolean, gen: number): Promise<void> {
    const plan = this.plan;
    const began = Date.now();
    /** 这次停在了哪几个猜的函数上（见 watchStall） */
    const guessed = new Set<number>();
    /** 停下时调用栈有几层；deep：DEEP_FRAMES 层以上，这里不往上找调用者、不盯内置函数（见 DEEP_FRAMES 前的说明） */
    let depth = 0;
    let deep = false;
    try {
      const top = params.callFrames?.[0];
      if (!plan || !top) return;
      const stack: any[] = Array.isArray(params.callFrames) ? params.callFrames : [];
      depth = stack.length;
      deep = depth >= DEEP_FRAMES;
      // 同一处既是一个函数的返回、又是另一个的入口时：先记返回
      for (const bp of [...hit].sort((a, b) => Number(a.role === 'entry') - Number(b.role === 'entry'))) {
        const p = plan.points[bp.point];
        if (!p || this.muted.has(bp.point)) continue;
        if (p.kind === 'shape' || p.kind === 'traced') guessed.add(bp.point);
        if (bp.role === 'entry') {
          if (p.kind === 'core' && this.insideRecorded(bp.point, p, stack)) continue;
          if (p.kind === 'shape' && this.insideKnown(bp.point, p, stack, true)) continue;
          if (this.tooHot(bp.point, p)) continue;
          if (p.kind === 'shape' && !deep) await this.climb(params, bp.point);
          const hasReturn = [...this.bps.values()].some((b) => b.point === bp.point && b.role === 'return');
          // 记录中途加进来的函数：进去时不读，返回时看返回值（见 LAZY_MIN_TEXT）
          const row = hasReturn && this.lazy(bp.point, p) ? this.bareRow(params, bp.point, p) : await this.readEntry(params, bp.point, p);
          if (!hasReturn) await this.resolveCallees(top, bp.point, p);
          if (hasReturn) {
            const l = this.open.get(bp.point) ?? [];
            l.push(row);
            this.openAt.set(row, { depth: stack.length, fn: frameFn(top) });
            if (p.prims && !deep && this.primsWanted()) { this.primOpen.push({ fn: frameFn(top), row }); if (this.primOpen.length === 1) { await this.armPrims(top.callFrameId); this.primArmedAt = this.pbps.size ? Date.now() : 0; } }
            if (l.length > 64) this.push(l.shift()!);
            this.open.set(bp.point, l);
          }
          else this.push(row);
        } else {
          let row = this.open.get(bp.point)?.pop();
          if (!row) {
            // 在认出的加密函数里面、入口没读的那次调用返回了：照样不读（入口已经算过次数）
            if (p.kind === 'shape' && this.insideKnown(bp.point, p, stack, false)) continue;
            // 入口没记到（入口和返回是同一处，或入口的断点没设上）：在返回处读参数
            if (this.tooHot(bp.point, p)) continue;
            if (p.kind === 'shape' && !deep) await this.climb(params, bp.point);
            row = this.lazy(bp.point, p) ? this.bareRow(params, bp.point, p) : await this.readEntry(params, bp.point, p);
          }
          await this.readReturn(top, row);
          // 进去时没读的：返回了字符串或字节才读这一帧的变量
          const worth = this.worthReading(top, row);
          if (this.lazyRows.has(row)) { this.lazyRows.delete(row); if (worth) await this.readAtReturn(top, row); }
          if (p.prims) {
            const k = this.primOpen.findIndex((x) => x.row === row);
            if (k >= 0) this.primOpen.splice(k, 1);
            if (!this.primOpen.length) { this.notePrimSpan(); await this.disarmPrims(); }
          }
          // 返回处这个函数里的变量都有值了：它调用的函数在这里求。往上找到的调用者要返回过字符串或字节才求（见 LAZY_MIN_TEXT）
          if (worth || !this.climbedIdx.has(bp.point)) await this.resolveCallees(top, bp.point, p);
          this.push(row);
          if (p.kind === 'traced' && bp.point >= this.initial) {
            const n = row.ret ? 0 : (this.dull.get(bp.point) ?? 0) + 1;
            this.dull.set(bp.point, n);
            const limit = this.climbedIdx.has(bp.point) ? DULL_HITS_CLIMBED : DULL_HITS;
            if (n >= limit) {
              this.unarm(bp.point, 'dull');
              this.hooks.log('info', '记录加密调用：' + p.label + ' 连着 ' + limit + ' 次返回的都不是字符串或字节（取对象、取模块的工具函数），不再记录它');
            }
          }
        }
      }
    } catch (e: any) {
      // 暂停已失效（别的客户端已经继续运行）等：这一次不记
      this.hooks.log('warn', '记录加密调用：读这次调用时出错：' + String(e?.message ?? e).slice(0, 160));
    } finally {
      // 停在深处的：该撤的断点在继续运行之前撤（同一个会话的命令按顺序处理，页面继续以后不会再停在它的返回处）
      if (resume && deep) this.noteDeep(hit.map((b) => b.point), depth);
      if (resume) await this.resumeIf(gen);
      // 2026-12-15：这一次求值留下的对象（arguments、函数）放掉，不攒在页面里（页面继续以后再放，不多停这一下；只由最新那次暂停的读取放，见 releaseGroup）
      this.releaseGroup(gen);
      this.pausedTotal += Date.now() - began;
      if (resume && guessed.size) this.watchStall([...guessed]);
      if (resume) this.noteNoise(hit.map((b) => b.point));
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
    const sec = Math.round((now - this.probe.sent) / 1000);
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
    for (const row of rows) { row.note = '没等到返回'; this.push(row); }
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
    const began = Date.now();
    try {
      const frames: any[] = Array.isArray(params.callFrames) ? params.callFrames : [];
      const top = frames[0];
      if (!this.active || !top) return;
      for (const b of hit) {
        const f = this.wasmFns[b.fn];
        if (!f || f.muted) continue;
        if (b.role !== 'exit') {
          if (isWasmFrame(frames[1]) || this.wasmTooHot(b.fn)) continue;
          const t0 = Date.now();
          const row: CallRecordRow = { seq: ++this.seq, time: Date.now(), point: -1, in: ++this.tick, label: f.label, kind: 'wasm', what: 'wasm', frames: frames.slice(0, 12).map(frameOf), args: [] };
          // 调试器给 WASM 帧的地址是空的：写上模块的地址（调用栈里写得出是哪个模块）
          if (row.frames[0] && !row.frames[0].url) row.frames[0].url = f.url;
          const vals = await wasmParams(this.send, top, f.params);
          vals.forEach((v, i) => { if (v) row.args.push({ name: '参数 ' + (i + 1), frame: 0, s: v.text, at: i }); });
          row.read = 1;
          row.paused = Date.now() - t0;
          if (b.role === 'both') { row.out = ++this.tick; this.push(row); continue; }
          this.wasmOpen.push({ fn: b.fn, depth: frames.length, row });
          if (this.wasmOpen.length > 64) { const o = this.wasmOpen.shift()!; o.row.note = '没等到返回'; this.push(o.row); }
        } else {
          let k = -1;
          for (let i = this.wasmOpen.length - 1; i >= 0; i--) if (this.wasmOpen[i].fn === b.fn && this.wasmOpen[i].depth === frames.length) { k = i; break; }
          if (k < 0) continue;
          const [o] = this.wasmOpen.splice(k, 1);
          const t0 = Date.now();
          const vals = await wasmStackTop(this.send, top, f.results);
          o.row.out = ++this.tick;
          const v = vals[0];
          if (v) o.row.ret = { s: v.text }; else o.row.note = '没读到返回值';
          // 2026-12-07 gdtv.cn：签名在 WASM 里用 HMAC-SHA256 算，密钥是模块解密后放在内存里的一个串，脚本里没有。返回时读一遍内存
          const mem = await this.wasmTokens(top, f).catch(() => null);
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
      this.pausedTotal += Date.now() - began;
      if (this.active && this.plan && this.seq >= this.plan.maxRows) void this.stop('到了条数上限（' + this.plan.maxRows + ' 条）');
    }
  }

  /** 停在 WASM 导出函数出口时：模块内存里接着上次扫的下一段，还没发过的像密钥的片段（同一个模块 MEM_EVERY_MS 内只读一次）；读不到给 null */
  private async wasmTokens(frame: any, f: WasmFnRec): Promise<string[] | null> {
    const mod = f.key.split('#')[0];
    const st = this.memSeen.get(mod) ?? { sent: new Set<string>(), at: 0, cursor: 0 };
    this.memSeen.set(mod, st);
    if (Date.now() - st.at < MEM_EVERY_MS || st.sent.size >= MEM_PER_MODULE) return null;
    st.at = Date.now();
    const mem = await wasmMemory(this.send, frame);
    if (!mem) return null;
    // silent：DevTools 勾了「在出现异常时暂停」时，扫描里抛的异常不停下
    const r = await this.send('Runtime.callFunctionOn', { objectId: mem, functionDeclaration: readFn(MEM_TOKENS), arguments: [{ value: st.cursor }, { value: MEM_CHUNK }], returnByValue: true, silent: true });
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
    const now = Date.now() - this.pausedTotal;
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
  private async armPrims(callFrameId: string): Promise<void> {
    if (!callFrameId || this.pbps.size) return;
    this.primCount.clear();
    this.primRows = 0;
    // 页面停在写字段的函数入口等着：各个原语一起下（一个一个下，13 个要多停几十毫秒）
    await Promise.all(PRIMS.map(async (pr, i) => {
      try {
        const r = await this.send('Debugger.evaluateOnCallFrame', { callFrameId, expression: pr.expr, throwOnSideEffect: true, silent: true, objectGroup: GROUP, timeout: EVAL_TIMEOUT_MS });
        const o = r?.result;
        if (r?.exceptionDetails || !o?.objectId || o.type !== 'function') return;
        const loc = await this.locationOf(o.objectId);
        const bp = await this.send('Debugger.setBreakpointOnFunctionCall', { objectId: o.objectId });
        const id = String(bp?.breakpointId ?? '');
        if (id) this.pbps.set(id, { prim: i, native: !loc });
      } catch { /* 这一个不记 */ }
    }));
    void this.send('Runtime.releaseObjectGroup', { objectGroup: GROUP }).catch(() => undefined);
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
      this.primCount.set(b.prim, n);
      this.primRows++;
      const pr = PRIMS[b.prim];
      const exprs = await this.callSiteExprs(top);
      const args = exprs ? await this.callSiteValues(top, 'fetch').catch(() => [] as CallRecordValue[]) : [];
      const row: CallRecordRow = {
        seq: ++this.seq, time: Date.now(), point: -1, in: ++this.tick, label: pr.label + (b.native ? '' : '（页面换上去的）'),
        kind: 'prim', what: pr.what, frames: frames.slice(0, 4).map(frameOf), args, within: owner.row.seq,
        ...(exprs ? { argc: exprs.length } : {}),
        ...(b.native ? {} : { note: 'hook' }),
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
      this.pausedTotal += Date.now() - began;
      if (resume) this.checkHeap();
    }
  }

  /** 停在调用处时这次调用写的实参（表达式原文）；取不到源码时 null */
  private async callSiteExprs(frame: any): Promise<string[] | null> {
    const scriptId = String(frame?.location?.scriptId ?? '');
    if (!scriptId) return null;
    const s = await this.sourceOf(scriptId);
    if (!s) return null;
    return callArgsAt(s.src, offsetAt(s.src, s.starts, Number(frame.location.lineNumber ?? 0), Number(frame.location.columnNumber ?? 0)));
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
      const scans = await Promise.all(frames.slice(0, w.what === 'btoa' || subtle ? 1 : WATCH_FRAMES).map((f, i) => this.scanStrings(f, i).catch(() => null)));
      const lists = await this.readLists(scans.flatMap((x) => x?.lists ?? []));
      let off = 0;
      const got = scans.map((x): CallRecordValue[] => {
        if (!x) return [];
        const v = this.frameValues(x, lists.slice(off, off + x.lists.length));
        off += x.lists.length;
        return v;
      });
      // 停在浏览器自带的函数上：第 0 帧这次调用写的实参（闭包里的变量也读得到）放在最前
      if (h.native) {
        const call = subtle ? await this.subtleArgs(top).catch(() => [] as CallRecordValue[]) : await this.callSiteValues(top, w.what).catch(() => [] as CallRecordValue[]);
        const seen = new Set(call.map((v) => v.s));
        row.args.push(...call);
        for (const g of got) row.args.push(...g.filter((v) => !(v.frame === 0 && v.s !== undefined && seen.has(v.s))));
      } else for (const g of got) row.args.push(...g);
      row.read = got.length;
      // 写 Cookie 时也读：看是不是在页面换上去的 XMLHttpRequest 方法里写的
      const hk = w.what === 'btoa' || subtle ? [] : await this.readHooked(top.callFrameId);
      if (hk.length) row.hooked = hk;
      row.out = ++this.tick;
      row.paused = Date.now() - began;
      this.push(row);
    } catch (e: any) {
      this.hooks.log('warn', '记录加密调用：读这次调用时出错：' + String(e?.message ?? e).slice(0, 160));
    } finally {
      if (resume) await this.resumeIf(gen);
      this.releaseGroup(gen);
      this.pausedTotal += Date.now() - began;
      const plan = this.plan;
      if (this.active && plan && this.seq >= plan.maxRows) void this.stop('到了条数上限（' + plan.maxRows + ' 条）');
    }
  }

  /**
   * 一帧里的字符串：arguments 里的，和局部作用域里的（数组、arguments 对象里的也读一层）。数组先记下，由 handleWatch 把几帧的一起读完
   * （readLists），再按原来的先后记（frameValues）
   */
  private async scanStrings(frame: any, index: number): Promise<FrameScan> {
    // 2026-12-15：arguments 里的字符串一次求出来（见 ARGS_STRINGS），和下面问作用域的一起发出去
    const argsAsked = frame?.callFrameId ? this.send('Debugger.evaluateOnCallFrame', { callFrameId: frame.callFrameId, expression: readFn(ARGS_STRINGS), returnByValue: true, throwOnSideEffect: true, silent: true, timeout: EVAL_TIMEOUT_MS }).catch(() => null) : null;
    // 局部、块作用域（最多两个）里的字符串和数组（每个作用域最多 4 个）
    const steps: FrameScan['steps'] = [];
    const lists: string[] = [];
    for (const sc of (frame?.scopeChain ?? []).filter((s: any) => s.type === 'local' || s.type === 'block').slice(0, 2)) {
      if (!sc.object?.objectId) continue;
      const pr = await this.send('Runtime.getProperties', { objectId: sc.object.objectId, ownProperties: true }).catch(() => null);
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
    const v = a && !a.exceptionDetails ? a.result?.value : null;
    const args = Array.isArray(v) ? v.filter((x: unknown): x is string => typeof x === 'string') : [];
    return { index, args, steps, lists };
  }

  /** scanStrings 记下的数组读完以后（got 与 scan.lists 一一对应）：这一帧的字符串，按原来的先后，去掉重复的，最多 16 个 */
  private frameValues(scan: FrameScan, got: string[][]): CallRecordValue[] {
    const out: CallRecordValue[] = [];
    const seen = new Set<string>();
    const add = (name: string, s: string): void => { if (s.length && s.length <= 20000 && !seen.has(s) && out.length < 16) { seen.add(s); out.push({ name, frame: scan.index, s }); } };
    scan.args.forEach((s, i) => add('arguments[' + i + ']', s));
    for (const st of scan.steps) {
      if ('s' in st) add(st.name, st.s);
      else (got[st.list] ?? []).forEach((x, i) => add(st.name + '[' + i + ']', x));
    }
    return out;
  }

  /** XMLHttpRequest 的方法、fetch 现在是不是页面自己的函数（只读；同一份文档里读到 3 次一样就不再读） */
  private async readHooked(callFrameId: string): Promise<CallRecordHooked[]> {
    if (this.hookedNow && this.hookedNow.reads >= 3) return this.hookedNow.list;
    const list: CallRecordHooked[] = [];
    for (const name of HOOKABLE) {
      try {
        const r = await this.send('Debugger.evaluateOnCallFrame', { callFrameId, expression: name, throwOnSideEffect: true, silent: true, objectGroup: GROUP, timeout: EVAL_TIMEOUT_MS });
        const o = r?.result;
        if (r?.exceptionDetails || !o?.objectId || o.type !== 'function') continue;
        const loc = await this.locationOf(o.objectId);
        if (loc) list.push({ name, ...loc });
      } catch { /* 读不了的不列 */ }
    }
    const same = this.hookedNow && JSON.stringify(this.hookedNow.list) === JSON.stringify(list);
    this.hookedNow = { list, reads: same ? this.hookedNow!.reads + 1 : 1 };
    return list;
  }

  private watchTooHot(index: number, w: CallRecordWatch): boolean {
    const now = Date.now() - this.pausedTotal;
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
    for (const [id, b] of [...this.bps]) {
      if (b.point !== index) continue;
      this.bps.delete(id);
      this.retire(id);
      void this.send('Debugger.removeBreakpoint', { breakpointId: id }).catch(() => undefined);
    }
    if (this.byLocation(index)) this.gone.add(index);
  }

  /** 按位置（脚本编号）下断点的点：没有地址、也没有 CDP 的哈希（见 setAt）；刷新后随旧文档没了，不再下回来 */
  private byLocation(index: number): boolean {
    const p = this.plan?.points[index];
    return !!p && !p.url && !p.hash;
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
      const live = l.filter((r) => now - r.time < OPEN_MAX_MS);
      for (const r of l) if (!live.includes(r)) { r.note = '没等到返回'; this.push(r); }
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

  /** 这个函数进得太频繁（按块算的内部函数、循环里的散列）：撤掉它的断点 */
  private tooHot(index: number, p: CallRecordPoint): boolean {
    // 页面自己运行的时间
    const now = Date.now() - this.pausedTotal;
    const l = (this.recent.get(index) ?? []).filter((t) => now - t < HOT_WINDOW_MS);
    l.push(now);
    this.recent.set(index, l);
    const max = p.kind === 'traced' ? HOT_HITS_TRACED : HOT_HITS;
    if (l.length <= max) return false;
    this.unarm(index, 'hot');
    this.hooks.log('info', '记录加密调用：' + p.label + ' ' + (HOT_WINDOW_MS / 1000) + ' 秒里被调用了 ' + max + ' 多次（' + (p.kind === 'traced' ? '多半是工具函数' : '算法内部的函数，或在循环里算') + '），不再记录它，免得拖慢页面');
    return true;
  }

  private async readEntry(params: any, index: number, p: CallRecordPoint): Promise<CallRecordRow> {
    const frames: any[] = Array.isArray(params.callFrames) ? params.callFrames : [];
    const row: CallRecordRow = {
      seq: ++this.seq, time: Date.now(), point: index, in: ++this.tick, label: p.label, kind: p.kind, what: p.what,
      frames: frames.slice(0, 12).map((f): CallRecordFrame => ({ functionName: String(f.functionName ?? ''), scriptId: String(f.location?.scriptId ?? ''), url: String(f.url ?? ''), lineNumber: Number(f.location?.lineNumber ?? 0), columnNumber: Number(f.location?.columnNumber ?? 0) })),
      args: [],
    };
    const t0 = Date.now();
    // 几帧的局部变量一起问（各自一次往返，不用一帧等一帧）；到第一个问不到的帧为止
    const depth = p.kind === 'traced' || p.kind === 'shape' ? READ_FRAMES_TRACED : READ_FRAMES;
    const lits: { name: string; text: string; at: number }[] = [];
    const scans = await Promise.all(frames.slice(0, p.what === 'modpow' ? 1 : depth).map((f, i) => this.scanLocals(f, i, p.kind !== 'core', p.what === 'modpow', i === 0 && p.kind !== 'core' && p.what !== 'modpow' ? lits : undefined).catch(() => null)));
    const cut = scans.findIndex((x) => !x);
    const kept = (cut < 0 ? scans : scans.slice(0, cut)) as LocalScan[];
    // 2026-12-15：要读的对象（各帧的、this）一次读完（见 OBJECTS_READER）
    const th = p.kind === 'core' || !kept.length ? null : thisObject(frames[0]);
    const ids = kept.flatMap((x) => x.objects);
    if (th) ids.push(th);
    const reads = await this.readObjects(ids);
    const self = th ? thisValues(reads[ids.length - 1], p.what === 'modpow') : null;
    row.read = 0;
    let off = 0;
    for (const g of kept) {
      row.args.push(...this.localValues(g, reads.slice(off, off + g.objects.length)));
      off += g.objects.length;
      // this 是一段字节（散列对象、字节数组的方法）：算在这一帧的参数里
      if (row.read === 0 && self) row.args.push(...self);
      row.read++;
    }
    if (lits.length) row.lits = lits.slice(0, 8);
    row.paused = Date.now() - t0;
    return row;
  }

  /** 记录中途加进来的函数（往上找到的、往里追到的）：进去时不读变量（见 LAZY_MIN_TEXT） */
  private lazy(index: number, p: CallRecordPoint): boolean {
    return p.kind === 'traced' && index >= this.initial;
  }

  /** 不读变量的一行：只记先后和调用栈，返回时看返回值再决定读不读 */
  private bareRow(params: any, index: number, p: CallRecordPoint): CallRecordRow {
    const frames: any[] = Array.isArray(params.callFrames) ? params.callFrames : [];
    const row: CallRecordRow = {
      seq: ++this.seq, time: Date.now(), point: index, in: ++this.tick, label: p.label, kind: p.kind, what: p.what,
      frames: frames.slice(0, 12).map((f): CallRecordFrame => ({ functionName: String(f.functionName ?? ''), scriptId: String(f.location?.scriptId ?? ''), url: String(f.url ?? ''), lineNumber: Number(f.location?.lineNumber ?? 0), columnNumber: Number(f.location?.columnNumber ?? 0) })),
      args: [], read: 0, paused: 0,
    };
    this.lazyRows.add(row);
    return row;
  }

  /** 返回值值得读变量：至少 LAZY_MIN_TEXT 个字符的字符串，或一段字节、一个大整数（数字、对象、没有返回值的不读） */
  private worthReading(top: any, row: CallRecordRow): boolean {
    const v = top?.returnValue;
    if (!v || !row.ret) return false;
    if (v.type === 'string') return String(v.value ?? '').length >= LAZY_MIN_TEXT;
    return v.type === 'bigint' || (v.type === 'object' && row.ret.h !== undefined);
  }

  /** 进去时没读的函数返回了字符串或字节：读它这一帧的变量（参数和算出的中间值；太长的字节不读，不读 this，见 LAZY_MAX_BYTES） */
  private async readAtReturn(top: any, row: CallRecordRow): Promise<void> {
    const t0 = Date.now();
    const lits: { name: string; text: string; at: number }[] = [];
    try {
      const got = await this.readLocals(top, 0, true, false, lits, LAZY_MAX_BYTES).catch(() => null);
      if (got) {
        row.args.push(...got);
        row.read = 1;
      }
      if (lits.length) row.lits = lits.slice(0, 8);
    } finally { row.paused = (row.paused ?? 0) + Date.now() - t0; }
  }

  /**
   * 2026-12-14 《加密位置从值出发》（用户：「能不能插件自己分析出加密位置，比如一个陌生的没见过的网站」；同意「按代码写法挑函数 + 停下时往上找调用者」）。
   * 停在按写法挑出的函数（shape）里时，调用它的那几层还在执行：当场按每一层停的位置问 V8 这个函数里还能停的地方（restrictToFunction），
   * 在它们的返回处下断点——同一次请求里它们返回时就记得到返回值（七麦：从异或函数往上，停在拦截器里写 analysis 的那一行）。
   * 最多往上 CLIMB_FRAMES 层，一次记录一共 CLIMB_MAX 个；同一个函数（V8 给的函数位置）只加一次。新加的点按往里追的函数（traced）记，
   * 报给面板（call-record-climbed）：面板把它们当成往里追的起点，求出它们调用的函数后用 setResolve 交回来
   */
  private async climb(params: any, from: number): Promise<void> {
    const plan = this.plan;
    const frames: any[] = Array.isArray(params.callFrames) ? params.callFrames : [];
    if (!plan || frames.length < 2) return;
    const added: CallRecordClimbed[] = [];
    /** 这一次停下时新记的「进了还没返回」的行（由里到外），最后按由外到里给 in */
    const opened: CallRecordRow[] = [];
    for (let i = 1; i < Math.min(frames.length, CLIMB_FRAMES + 1); i++) {
      // 停止记录了（stop 已经把当时的断点撤掉）：不再下新的，免得留下撤不掉的断点
      if (!this.active) break;
      const fr = frames[i];
      const loc = fr?.location;
      const url = String(fr?.url ?? '');
      if (!loc?.scriptId || isWasmFrame(fr) || /^(chrome-extension|devtools):/.test(url)) continue;
      const fl = fr.functionLocation;
      const key = climbKey(fr);
      let index = this.climbedAt.get(key);
      if (index === undefined) {
        // 第一次见到这个调用者：问它里面能停的地方，在返回处下断点
        if (this.climbed.has(key) || this.climbs >= CLIMB_MAX || plan.points.length - this.gone.size >= POINTS_MAX) continue;
        this.climbed.add(key);
        try {
          const at = { lineNumber: Number(loc.lineNumber ?? 0), columnNumber: Number(loc.columnNumber ?? 0) };
          const got = await this.send('Debugger.getPossibleBreakpoints', { start: { scriptId: String(loc.scriptId), ...at }, restrictToFunction: true });
          const rets: any[] = (Array.isArray(got?.locations) ? got.locations : []).filter((l: any) => l.type === 'return');
          if (!this.active) break;
          if (!rets.length) continue;
          const idx = plan.points.length;
          const label = '调用它的函数 ' + (String(fr.functionName ?? '') || '(匿名函数)');
          const point: CallRecordPoint = { label, kind: 'traced', what: 'fn', scriptId: String(loc.scriptId), ...(/^https?:/.test(url) ? { url } : {}), start: at, end: at };
          plan.points.push(point);
          this.climbs++;
          let ok = false;
          for (const r of rets.length > RETURNS_MAX ? [...rets.slice(0, RETURNS_MAX - 1), rets[rets.length - 1]] : rets) {
            try {
              const pos = { lineNumber: r.lineNumber, columnNumber: r.columnNumber ?? 0 };
              const byUrl = !!point.url;
              const bp = byUrl ? await this.send('Debugger.setBreakpointByUrl', { url: point.url, ...pos }) : await this.send('Debugger.setBreakpoint', { location: { scriptId: point.scriptId, ...pos } });
              const id = String(bp?.breakpointId ?? '');
              if (id && !this.active) { void this.send('Debugger.removeBreakpoint', { breakpointId: id }).catch(() => undefined); continue; }
              if (id) { this.bps.set(id, { point: idx, role: 'return', byUrl }); ok = true; }
            } catch { /* 这一处已经有断点（它本来就在记录） */ }
          }
          if (!ok) { this.muted.add(idx); continue; }
          index = idx;
          this.climbedAt.set(key, idx);
          this.climbedIdx.add(idx);
          added.push({ index: idx, label, scriptId: point.scriptId, url, ...at, ...(fl?.scriptId ? { fn: { scriptId: String(fl.scriptId), lineNumber: Number(fl.lineNumber ?? 0), columnNumber: Number(fl.columnNumber ?? 0) } } : {}) });
        } catch { continue; /* 问不到这个函数里可以停的位置 */ }
      }
      if (this.muted.has(index)) continue;
      // 它这时正在执行（进去在先）：现在就记一条「进了还没返回」的，返回时接着记返回值——先后（in / out）对得上，面板才分得出
      // 哪次调用是在它执行期间发生的（算出值的函数里最里面那个）。以前找到过的调用者也一样（同一个函数第二次、第三次被调用）；
      // 同一深度已经有一条开着的就不再记。这一次算进「太频繁」（DeepSeek 任务 F 的 F3：原来第一次不算，阈值晚一拍）
      const depth = frames.length - i;
      const l = this.open.get(index) ?? [];
      if (l.some((r) => this.openAt.get(r)?.depth === depth)) continue;
      const p = plan.points[index];
      if (!p || this.tooHot(index, p)) continue;
      const row: CallRecordRow = {
        seq: ++this.seq, time: Date.now(), point: index, in: 0, label: p.label, kind: 'traced', what: 'fn',
        frames: frames.slice(i, i + 12).map((f): CallRecordFrame => ({ functionName: String(f.functionName ?? ''), scriptId: String(f.location?.scriptId ?? ''), url: String(f.url ?? ''), lineNumber: Number(f.location?.lineNumber ?? 0), columnNumber: Number(f.location?.columnNumber ?? 0) })),
        // 这时不读它的变量：返回了字符串或字节才读（见 LAZY_MIN_TEXT）
        args: [], read: 0,
      };
      this.lazyRows.add(row);
      l.push(row);
      if (l.length > 64) this.push(l.shift()!);
      this.open.set(index, l);
      this.openAt.set(row, { depth, fn: frameFn(fr) });
      opened.push(row);
    }
    // 外层的先进去（DeepSeek 任务 F 的 F2：原来按由里到外给，几层调用者时面板会把谁在谁里面判反）；停在的这个函数自己的行在这之后记
    for (let k = opened.length - 1; k >= 0; k--) opened[k].in = ++this.tick;
    if (added.length) this.hooks.emit({ kind: 'call-record-climbed', from, points: added });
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
  private async resolveCallees(top: any, index: number, p: CallRecordPoint): Promise<void> {
    if (!p.resolve?.length || this.resolved.has(index) || !top?.callFrameId) return;
    this.resolved.add(index);
    const exprs = p.resolve.slice(0, RESOLVE_MAX);
    const got = await Promise.all(exprs.map(async (expr): Promise<CallRecordFound | null> => {
      try {
        const r = await this.send('Debugger.evaluateOnCallFrame', { callFrameId: top.callFrameId, expression: expr, throwOnSideEffect: true, silent: true, objectGroup: GROUP, timeout: EVAL_TIMEOUT_MS });
        let o = r?.result;
        if (r?.exceptionDetails || !o) return null;
        for (let hop = 0; hop < 3 && o?.type === 'function' && o.objectId; hop++) {
          const pr = await this.send('Runtime.getProperties', { objectId: o.objectId, ownProperties: true });
          const ips: any[] = Array.isArray(pr?.internalProperties) ? pr.internalProperties : [];
          const loc = ips.find((x) => x?.name === '[[FunctionLocation]]')?.value?.value;
          if (loc?.scriptId) return { expr, scriptId: String(loc.scriptId), lineNumber: Number(loc.lineNumber ?? 0), columnNumber: Number(loc.columnNumber ?? 0) };
          o = ips.find((x) => x?.name === '[[TargetFunction]]')?.value;
        }
        return null;
      } catch { return null; }
    }));
    void this.send('Runtime.releaseObjectGroup', { objectGroup: GROUP }).catch(() => undefined);
    this.hooks.emit({ kind: 'call-record-found', point: index, found: got.filter((x): x is CallRecordFound => !!x), tried: exprs.length });
  }

  /** 一帧的局部变量：字符串、数字当场记下；对象先不读，记下要读的，由调用的地方和别的帧、this 的一起读（readObjects） */
  private async scanLocals(frame: any, index: number, light = false, nums = false, lits?: { name: string; text: string; at: number }[], cap = 0): Promise<LocalScan> {
    const scope = (frame.scopeChain ?? []).find((s: any) => s.type === 'local');
    if (!scope?.object?.objectId) return { slots: [], objects: [] };
    const props = await this.send('Runtime.getProperties', { objectId: scope.object.objectId, ownProperties: true });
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
      // 函数自己这一帧的值记下排第几（参数在前），写给人看时按这个顺序
      const pos = index === 0 ? { at } : {};
      if (v.type === 'string') {
        const s = String(v.value ?? '');
        if (strings < 12 && s.length > 0 && s.length <= (index === 0 ? MAX_TEXT : MAX_TEXT_UP)) { strings++; slots.push([{ name, frame: index, s, ...pos }]); }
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
    return { slots, objects: objs };
  }

  /** scanLocals 记下的对象读完以后（reads 与 scan.objects 一一对应）：按原来的先后排成这一帧的值，最多 16 个 */
  private localValues(scan: LocalScan, reads: (string | null)[]): CallRecordValue[] {
    return scan.slots.flatMap((x) => (Array.isArray(x) ? x : objectValues(reads[x.obj] ?? null, x.name, x.frame, x.pos))).slice(0, 16);
  }

  /** 一帧的局部作用域里的字符串和字节（入口处别的局部变量还没有值，读到的就是参数） */
  private async readLocals(frame: any, index: number, light = false, nums = false, lits?: { name: string; text: string; at: number }[], cap = 0): Promise<CallRecordValue[]> {
    const scan = await this.scanLocals(frame, index, light, nums, lits, cap);
    return this.localValues(scan, await this.readObjects(scan.objects));
  }

  private async readObject(objectId: string): Promise<string | null> {
    try {
      const r = await this.send('Runtime.callFunctionOn', { objectId, functionDeclaration: readFn(OBJECT_READER), returnByValue: true, throwOnSideEffect: true, silent: true });
      return r?.result?.type === 'string' && !r.exceptionDetails ? String(r.result.value) : null;
    } catch { return null; }
  }

  /**
   * 一次停下要读的几个对象一次读完（OBJECTS_READER），结果与 refs 一一对应。V8 按副作用拒绝了其中一个（整次求值都终止，里面的
   * try/catch 接不住）、不在同一个执行环境里（V8 不让把别的环境的对象当参数传）或者结果对不上：退回一个一个读，读到的与原来相同。
   * Proxy（如 Vue 3 的响应式对象、组件实例 this）读属性要调页面的拦截函数，多半按副作用被拒：单独读，不连累一起读的
   */
  private async readObjects(refs: ObjectRef[]): Promise<(string | null)[]> {
    const alone = refs.map((x) => (x.subtype === 'proxy' ? this.readObject(x.objectId) : null));
    const ids = refs.filter((x) => x.subtype !== 'proxy').map((x) => x.objectId);
    let got: string[] | null = null;
    if (ids.length >= 2) {
      try {
        const r = await this.send('Runtime.callFunctionOn', { objectId: ids[0], functionDeclaration: readFn(OBJECTS_READER), arguments: ids.map((objectId) => ({ objectId })), returnByValue: true, throwOnSideEffect: true, silent: true });
        got = r?.result?.type === 'string' && !r.exceptionDetails ? splitReads(String(r.result.value), ids.length) : null;
      } catch { got = null; }
    }
    let k = 0;
    return Promise.all(refs.map((x, i) => alone[i] ?? (got ? got[k++] : this.readObject(x.objectId))));
  }

  /** 几个类数组里的字符串一次读完（STRINGS_LISTS_READER），结果与 ids 一一对应；读不成退回一个一个读（STRINGS_READER） */
  private async readLists(ids: string[]): Promise<string[][]> {
    const one = async (objectId: string): Promise<string[]> => {
      try {
        const r = await this.send('Runtime.callFunctionOn', { objectId, functionDeclaration: readFn(STRINGS_READER), returnByValue: true, throwOnSideEffect: true, silent: true });
        return Array.isArray(r?.result?.value) && !r.exceptionDetails ? r.result.value.filter((x: unknown) => typeof x === 'string') : [];
      } catch { return []; }
    };
    if (ids.length < 2) return Promise.all(ids.map(one));
    try {
      const r = await this.send('Runtime.callFunctionOn', { objectId: ids[0], functionDeclaration: readFn(STRINGS_LISTS_READER), arguments: ids.map((objectId) => ({ objectId })), returnByValue: true, throwOnSideEffect: true, silent: true });
      const v = r?.result?.value;
      if (!r?.exceptionDetails && Array.isArray(v) && v.length === ids.length && v.every((x: unknown) => Array.isArray(x))) return v.map((x: unknown[]) => x.filter((y): y is string => typeof y === 'string'));
    } catch { /* 一个一个读 */ }
    return Promise.all(ids.map(one));
  }

  private async readReturn(top: any, row: CallRecordRow): Promise<void> {
    row.out = ++this.tick;
    const t0 = Date.now();
    try { await this.readReturnValue(top, row); } finally { row.paused = (row.paused ?? 0) + Date.now() - t0; }
  }

  private async readReturnValue(top: any, row: CallRecordRow): Promise<void> {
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
      const r = NOT_BYTES.has(String(v.subtype ?? '')) ? null : await this.readObject(v.objectId);
      if (r && r[0] === 'h') row.ret = { h: r.slice(1) };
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

  /** 进了还没返回的（抛了异常、还在运行）：照已经读到的发出去 */
  private flushOpen(): void {
    for (const l of this.open.values()) for (const row of l) { row.note = '没等到返回'; this.outbox.push(row); }
    this.open.clear();
    for (const o of this.wasmOpen) { o.row.note = '没等到返回'; this.outbox.push(o.row); }
    this.wasmOpen = [];
  }

  async stop(reason: string): Promise<void> {
    if (!this.active) return;
    this.active = false;
    this.probe = null;
    if (this.stopTimer) { clearTimeout(this.stopTimer); this.stopTimer = null; }
    // 先都算作撤掉了的（撤的过程中命中的直接继续），再一个个撤
    const ids = [...this.bps.keys(), ...this.wbps.keys(), ...this.wasmBps.keys(), ...this.pbps.keys()];
    for (const id of ids) this.retire(id);
    this.bps.clear();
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
    // 换了文档：调试器报过的 WASM 脚本要重新报；调试器断开：留下的断点也管不了了
    this.wasmLive.clear();
    if (!reason.startsWith('page')) this.leftovers.clear();
    if (!this.active) return;
    this.flushOpen();
    this.flush();
    if (reason.startsWith('page')) {
      for (const [id, b] of [...this.bps]) if (!b.byUrl) this.bps.delete(id);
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
      // 2026-12-07 gdtv.cn：WASM 的断点不丢。实测页面刷新后 V8 沿用同一个 WASM 脚本（编号不变），按脚本编号下的断点还在、照样停，
      // 原来在这里把它们从记着的里去掉，停下时又报不出编号（hitBreakpoints 是空的），当成用户的断点交给了面板，页面一直停在函数入口。
      // 现在都留着：停下时按位置认（wasmAt），调试器把脚本重新报上来时在同一处重新下（onWasmScript）
      for (const b of this.wasmAt.values()) this.wasmStale.add(b.sid);
      // 盯着的浏览器自带函数随旧文档失效：新文档的第一段脚本前重新下（「脚本第一条语句前暂停」一直开着）
      const old = [...this.wbps.keys(), ...this.pbps.keys()];
      for (const id of old) this.retire(id);
      this.wbps.clear();
      this.pbps.clear();
      this.primOpen = [];
      this.watchArmed = false;
      // 旧文档的暂停随跳转结束了。这里不动 pauseGen：新文档的暂停到了自己会加一，读旧暂停的那一段就不再发「继续」；
      // 在这里加，万一重置晚于新文档最前面那次暂停到达，那次暂停就没人放行，页面停住
      // 旧断点一般随旧文档没了；还在的（同一个进程里浏览器自带的函数可能是同一份）先撤掉，新文档里才下得上。排在新文档最前面那次暂停前面
      if (old.length) this.busy = this.busy.then(() => this.bounded(Promise.all(old.map((id) => this.send('Debugger.removeBreakpoint', { breakpointId: id }).catch(() => undefined))).then(() => undefined)));
      this.hookedNow = null;
      // 开着的开发者工具留下的旧文档那几次暂停的拷贝随旧文档放掉了：盯浏览器自带函数的次数、页面的堆都重新数
      this.primArmedAt = 0; this.primsSlow = false; this.primsOff = false; this.heapMin = null; this.heapAt = 0; this.heapSoft = false; this.heapOver = 0; this.heapHard = 0;
      if (this.bps.size > 0 || this.wasmBps.size > 0 || (this.watches.length > 0 && this.firstStmt)) return;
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
    if (reason.startsWith('页面')) { void this.dropFirstStmt(); void this.setCache(false); } else { this.firstStmt = null; this.cacheOff = false; }
    this.hooks.emit({ kind: 'call-record-stopped', reason, total: this.seq });
  }
}
