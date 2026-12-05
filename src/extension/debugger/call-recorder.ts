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
import type { CallRecordPlan, CallRecordPoint, CallRecordRow, CallRecordValue, CallRecordFrame, CallRecordFound } from './types.js';

type Send = (method: string, params?: Record<string, unknown>) => Promise<any>;

export interface CallRecorderHooks {
  emit(ev: { kind: 'call-record-rows'; rows: CallRecordRow[] } | { kind: 'call-record-stopped'; reason: string; total: number }
    | { kind: 'call-record-found'; point: number; found: CallRecordFound[]; tried: number } | { kind: 'call-record-muted'; point: number; why: 'hot' | 'nested' | 'dull' }): void;
  /** 继续运行（resumed 事件不交给面板） */
  quiet(method: 'Debugger.resume'): Promise<void>;
  log(level: 'info' | 'warn', message: string): void;
}

interface Bp { point: number; role: 'entry' | 'return'; byUrl: boolean }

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
const POINTS_MAX = 400;
const GROUP = 'ob-recover-call-record';
/**
 * 把一个对象读成字节或它的几个属性（只读）。返回：'h' + 十六进制（CryptoJS 的 WordArray / CipherParams 的密文、ArrayBuffer、
 * 各种 TypedArray、全是 0～255 的数字数组）；'O' + JSON（普通对象：字符串和字节的属性，最多 8 个——加密调用的配置 { iv, mode… }）；'o'：读不成
 */
export const OBJECT_READER = 'function(){var M=65536;function hx(g,n){var s="";for(var i=0;i<n&&i<M;i++){var b=g(i)&255;s+=(b<16?"0":"")+b.toString(16)}return s}'
  + 'function by(v){if(!v||typeof v!=="object")return null;if(v.ciphertext&&v.ciphertext.words)v=v.ciphertext;var w=v.words,n=v.sigBytes;'
  + 'if(w&&typeof n==="number"&&typeof w.length==="number"&&n>=0&&n<=w.length*4)return hx(function(j){return w[j>>>2]>>>(24-(j%4)*8)},n);'
  + 'if(typeof v.byteLength==="number"){var u=v.buffer?new Uint8Array(v.buffer,v.byteOffset||0,v.byteLength):new Uint8Array(v);return hx(function(j){return u[j]},u.length)}'
  + 'if(typeof v.length==="number"&&v.length>0&&v.length<=M&&typeof v[0]==="number"){for(var i=0;i<v.length;i++){var b=v[i];if(!(b>=0&&b<=255&&(b|0)===b))return null}return hx(function(j){return v[j]},v.length)}'
  + 'return null}'
  // 大整数（模幂的底数、指数、模）：jsbn / JSEncrypt（每位 DB 个比特，放在 this[0..t-1]；forge 放在 data 里）、BN.js（words，每位 26 个比特）、
  // RSA.js（digits，每位 16 个比特）、sjcl（limbs，每位 radix 个比特）。只读属性，用 BigInt 拼起来
  + 'function bn(v){if(!v||typeof v!=="object"||typeof BigInt!=="function")return null;var a=null,n=0,w=0;'
  + 'if(typeof v.t==="number"&&typeof v.s==="number"&&typeof v.DB==="number"){if(v.s!==0)return null;a=Array.isArray(v.data)?v.data:v;n=v.t;w=v.DB}'
  + 'else if(Array.isArray(v.words)&&typeof v.negative==="number"&&typeof v.length==="number"){if(v.negative!==0||v.red)return null;a=v.words;n=v.length;w=26}'
  + 'else if(Array.isArray(v.digits)&&typeof v.isNeg==="boolean"){if(v.isNeg)return null;a=v.digits;n=a.length;w=16}'
  + 'else if(Array.isArray(v.limbs)&&typeof v.radix==="number"){a=v.limbs;n=a.length;w=v.radix}'
  + 'else return null;if(!(n>=0&&n<=2048&&w>=8&&w<=32))return null;var r=BigInt(0),W=BigInt(w);'
  + 'for(var i=n-1;i>=0;i--){var d=a[i];if(typeof d!=="number"||d<0||d!==Math.floor(d))return null;r=(r<<W)+BigInt(d)}var s=r.toString(16);return s.length%2?"0"+s:s}'
  + 'var g=bn(this);if(g!==null)return"n"+g;'
  + 'var h=by(this);if(h!==null)return"h"+h;var o={},c=0,ks=Object.keys(this);for(var i=0;i<ks.length&&c<8;i++){var k=ks[i],d=Object.getOwnPropertyDescriptor(this,k);if(!d||!("value" in d))continue;'
  + 'var x=d.value;if(typeof x==="string"){if(x.length<=4096){o[k]="s"+x;c++}}else{var gg=bn(x);if(gg!==null){o[k]="n"+gg;c++}else{var hh=by(x);if(hh!==null){o[k]="h"+hh;c++}}}}'
  + 'return c?"O"+JSON.stringify(o):"o"}';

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
  /** 正在执行的加密、解密调用里面已经记了几次摘要调用 */
  private digestsIn = new WeakMap<CallRecordRow, number>();
  private recent = new Map<number, number[]>();
  private muted = new Set<number>();
  /** 算法内部的函数在别的已记录函数里面被调用的次数 */
  private nested = new Map<number, number>();
  /** 已经求过它调用的函数的 */
  private resolved = new Set<number>();
  /** 往里追到的函数连着几次没有返回字符串或字节 */
  private dull = new Map<number, number>();
  /** 开始时给的函数个数（之后加进来的是往里追到的） */
  private initial = 0;
  private busy: Promise<void> = Promise.resolve();
  /** 记录造成的暂停一共用了多少毫秒（页面这些时间停着） */
  private pausedTotal = 0;

  constructor(private send: Send, private hooks: CallRecorderHooks) {}

  isActive(): boolean { return this.active; }

  async start(plan: CallRecordPlan): Promise<{ points: { ok: boolean; entry?: boolean; ret?: boolean; error?: string }[] }> {
    if (this.active) await this.stop('重新开始');
    this.plan = plan;
    this.bps.clear();
    this.open.clear();
    this.recent.clear();
    this.muted.clear();
    this.nested.clear();
    this.resolved.clear();
    this.dull.clear();
    this.initial = plan.points.length;
    this.seq = 0;
    this.tick = 0;
    // 断点是一个个下的，先下好的在别的还没下完时就可能命中：从第一个断点起就算在记录
    this.active = true;
    const points: { ok: boolean; entry?: boolean; ret?: boolean; error?: string }[] = [];
    for (let i = 0; i < plan.points.length; i++) points.push(await this.arm(i, plan.points[i]));
    this.active = this.bps.size > 0;
    if (this.active) this.stopTimer = setTimeout(() => { void this.stop('到了时间上限（' + Math.round(plan.maxMs / 60000) + ' 分钟）'); }, plan.maxMs);
    return { points };
  }

  /** 记录中途再加几个函数（往里追到的）。base：第一个新加的在 points 里的下标 */
  async add(points: CallRecordPoint[]): Promise<{ base: number; points: { ok: boolean; entry?: boolean; ret?: boolean; error?: string }[] }> {
    const plan = this.plan;
    if (!this.active || !plan) return { base: -1, points: [] };
    // 先把下标占好（下断点要等，等的时候可能又来一批）
    const base = plan.points.length;
    const take = points.slice(0, Math.max(0, POINTS_MAX - base));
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
        const byUrl = !!p.url;
        const r = byUrl ? await this.send('Debugger.setBreakpointByUrl', { url: p.url, ...pos }) : await this.send('Debugger.setBreakpoint', { location: { scriptId: p.scriptId, ...pos } });
        const id = String(r?.breakpointId ?? '');
        if (!id) return false;
        this.bps.set(id, { point: index, role, byUrl });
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
    const hits: string[] = Array.isArray(params?.hitBreakpoints) ? params.hitBreakpoints.map(String) : [];
    const ours = hits.filter((h) => this.bps.has(h));
    const gone = hits.filter((h) => !this.bps.has(h) && this.retired.has(h));
    if (ours.length === 0 && gone.length === 0) return false;
    const foreign = hits.length > ours.length + gone.length;
    if (!this.active || ours.length === 0) {
      // 已经停止记录、或命中的都是刚撤掉的断点：不记，直接继续（同一处还有用户自己的断点时交给面板）
      if (foreign) return false;
      this.busy = this.busy.then(() => this.hooks.quiet('Debugger.resume').catch(() => undefined));
      return true;
    }
    this.busy = this.busy.then(() => this.handle(params, ours.map((h) => this.bps.get(h)!), !foreign));
    return !foreign;
  }

  private async handle(params: any, hit: Bp[], resume: boolean): Promise<void> {
    const plan = this.plan;
    const began = Date.now();
    try {
      const top = params.callFrames?.[0];
      if (!plan || !top) return;
      // 同一处既是一个函数的返回、又是另一个的入口时：先记返回
      for (const bp of [...hit].sort((a, b) => Number(a.role === 'entry') - Number(b.role === 'entry'))) {
        const p = plan.points[bp.point];
        if (!p || this.muted.has(bp.point)) continue;
        if (bp.role === 'entry') {
          if (p.kind === 'core' && this.insideRecorded(bp.point, p)) continue;
          if (this.tooHot(bp.point, p)) continue;
          const row = await this.readEntry(params, bp.point, p);
          const hasReturn = [...this.bps.values()].some((b) => b.point === bp.point && b.role === 'return');
          if (!hasReturn) await this.resolveCallees(top, bp.point, p);
          if (hasReturn) { const l = this.open.get(bp.point) ?? []; l.push(row); if (l.length > 64) this.push(l.shift()!); this.open.set(bp.point, l); }
          else this.push(row);
        } else {
          let row = this.open.get(bp.point)?.pop();
          if (!row) {
            // 入口没记到（入口和返回是同一处，或入口的断点没设上）：在返回处读参数
            if (this.tooHot(bp.point, p)) continue;
            row = await this.readEntry(params, bp.point, p);
          }
          await this.readReturn(top, row);
          // 返回处这个函数里的变量都有值了：它调用的函数在这里求
          await this.resolveCallees(top, bp.point, p);
          this.push(row);
          if (p.kind === 'traced' && bp.point >= this.initial) {
            const n = row.ret ? 0 : (this.dull.get(bp.point) ?? 0) + 1;
            this.dull.set(bp.point, n);
            if (n >= DULL_HITS) {
              this.unarm(bp.point, 'dull');
              this.hooks.log('info', '记录加密调用：' + p.label + ' 连着 ' + DULL_HITS + ' 次返回的都不是字符串或字节（取对象、取模块的工具函数），不再记录它');
            }
          }
        }
      }
    } catch (e: any) {
      // 暂停已失效（别的客户端已经继续运行）等：这一次不记
      this.hooks.log('warn', '记录加密调用：读这次调用时出错：' + String(e?.message ?? e).slice(0, 160));
    } finally {
      if (resume) { try { await this.hooks.quiet('Debugger.resume'); } catch { /* 已经继续 */ } }
      this.pausedTotal += Date.now() - began;
      if (this.active && plan && this.seq >= plan.maxRows) void this.stop('到了条数上限（' + plan.maxRows + ' 条）');
    }
  }

  private retire(id: string): void {
    if (this.retired.size >= 4000) this.retired.clear();
    this.retired.add(id);
  }

  private unarm(index: number, why: 'hot' | 'nested' | 'dull'): void {
    this.hooks.emit({ kind: 'call-record-muted', point: index, why });
    this.muted.add(index);
    this.open.delete(index);
    for (const [id, b] of [...this.bps]) {
      if (b.point !== index) continue;
      this.bps.delete(id);
      this.retire(id);
      void this.send('Debugger.removeBreakpoint', { breakpointId: id }).catch(() => undefined);
    }
  }

  /**
   * 算法内部的函数：现在有别的已记录函数正在执行（进了还没返回），它的参数、返回值外面那一层已经记了。
   * 2026-12-05 SM2（用户：知网登录的 pwd「插件分析不出来」）：加密函数里面直接调用的摘要照记——sm2.doEncrypt 的参数、返回值定不了
   * C3、C2 的先后和明文，要靠它里面那几次 SM3 的输入（x2 ‖ 明文 ‖ y2、x2 ‖ y2 ‖ ct）在本地核对
   */
  private insideRecorded(index: number, p: CallRecordPoint): boolean {
    const now = Date.now();
    let inside = false;
    /** 最里面那一层（最后进去、还没返回的） */
    let last: CallRecordRow | null = null;
    for (const [k, l] of [...this.open]) {
      const live = l.filter((r) => now - r.time < OPEN_MAX_MS);
      for (const r of l) if (!live.includes(r)) { r.note = '没等到返回'; this.push(r); }
      if (live.length) {
        this.open.set(k, live);
        inside = true;
        for (const r of live) if (!last || (r.in ?? 0) > (last.in ?? 0)) last = r;
      } else this.open.delete(k);
    }
    if (!inside) return false;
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
    // 几帧一起读（各自一次往返，不用一帧等一帧）
    const depth = p.kind === 'traced' ? READ_FRAMES_TRACED : READ_FRAMES;
    const lits: { name: string; text: string; at: number }[] = [];
    const [got, self] = await Promise.all([
      Promise.all(frames.slice(0, p.what === 'modpow' ? 1 : depth).map((f, i) => this.readLocals(f, i, p.kind !== 'core', p.what === 'modpow', i === 0 && p.kind !== 'core' && p.what !== 'modpow' ? lits : undefined).catch(() => null))),
      p.kind === 'core' ? null : this.readThis(frames[0], p.what === 'modpow').catch(() => null),
    ]);
    row.read = 0;
    for (const g of got) {
      if (!g) break;
      row.args.push(...g);
      // this 是一段字节（散列对象、字节数组的方法）：算在这一帧的参数里
      if (row.read === 0 && self) row.args.push(...self);
      row.read++;
    }
    if (lits.length) row.lits = lits.slice(0, 8);
    row.paused = Date.now() - t0;
    return row;
  }

  /** this 是一段字节、一个大整数的：算一个值；nums（模幂函数）：this 是别的对象时，它里面的大整数（模放在 this.modulus 里的写法） */
  private async readThis(frame: any, nums = false): Promise<CallRecordValue[] | null> {
    const th = frame?.this;
    if (!th || th.type !== 'object' || !th.objectId || th.subtype === 'null' || /Window|GlobalScope/.test(String(th.className ?? ''))) return null;
    const r = await this.readObject(th.objectId);
    if (!r || r.length <= 1) return null;
    if (r[0] === 'h') return [{ name: 'this', frame: 0, h: r.slice(1) }];
    if (r[0] === 'n') return [{ name: 'this', frame: 0, h: r.slice(1), big: true }];
    if (r[0] !== 'O' || !nums) return null;
    try {
      return Object.entries(JSON.parse(r.slice(1)) as Record<string, string>).filter(([, x]) => x[0] === 'n').slice(0, 4).map(([k, x]): CallRecordValue => ({ name: 'this.' + k, frame: 0, h: x.slice(1), big: true }));
    } catch { return null; }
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
        const r = await this.send('Debugger.evaluateOnCallFrame', { callFrameId: top.callFrameId, expression: expr, throwOnSideEffect: true, silent: true, objectGroup: GROUP });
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

  /** 一帧的局部作用域里的字符串和字节（入口处别的局部变量还没有值，读到的就是参数） */
  private async readLocals(frame: any, index: number, light = false, nums = false, lits?: { name: string; text: string; at: number }[]): Promise<CallRecordValue[]> {
    const scope = (frame.scopeChain ?? []).find((s: any) => s.type === 'local');
    if (!scope?.object?.objectId) return [];
    const props = await this.send('Runtime.getProperties', { objectId: scope.object.objectId, ownProperties: true });
    // 这一帧最多读几个对象：函数自己这一帧 4 个；往上的帧，light（不是算法内部的函数）只读字符串，否则 2 个
    const maxObjects = index === 0 ? 4 : light ? 0 : 2;
    const slots: (CallRecordValue[] | Promise<CallRecordValue[]>)[] = [];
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
      } else if (v.type === 'object' && v.objectId && v.subtype !== 'null' && objects < maxObjects) {
        objects++;
        // 几个对象一起读（各自一次往返，不用一个等一个）
        slots.push(this.readObject(v.objectId).then((r): CallRecordValue[] => {
          if (!r) return [];
          if (r[0] === 'h') return [{ name, frame: index, h: r.slice(1), ...pos }];
          if (r[0] === 'n') return [{ name, frame: index, h: r.slice(1), big: true, ...pos }];
          if (r[0] !== 'O') return [];
          try {
            return Object.entries(JSON.parse(r.slice(1)) as Record<string, string>).slice(0, 8).map(([k, x]): CallRecordValue => (x[0] === 's' ? { name: name + '.' + k, frame: index, s: x.slice(1), ...pos } : { name: name + '.' + k, frame: index, h: x.slice(1), ...(x[0] === 'n' ? { big: true } : {}), ...pos }));
          } catch { return []; }
        }));
      }
    }
    return (await Promise.all(slots)).flat().slice(0, 16);
  }

  private async readObject(objectId: string): Promise<string | null> {
    try {
      const r = await this.send('Runtime.callFunctionOn', { objectId, functionDeclaration: OBJECT_READER, returnByValue: true, throwOnSideEffect: true, silent: true });
      return r?.result?.type === 'string' && !r.exceptionDetails ? String(r.result.value) : null;
    } catch { return null; }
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
      const r = await this.readObject(v.objectId);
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
  }

  async stop(reason: string): Promise<void> {
    if (!this.active) return;
    this.active = false;
    if (this.stopTimer) { clearTimeout(this.stopTimer); this.stopTimer = null; }
    // 先都算作撤掉了的（撤的过程中命中的直接继续），再一个个撤
    const ids = [...this.bps.keys()];
    for (const id of ids) this.retire(id);
    this.bps.clear();
    try { await this.busy; } catch { /* 忽略 */ }
    await Promise.all(ids.map((id) => this.send('Debugger.removeBreakpoint', { breakpointId: id }).catch(() => undefined)));
    this.flushOpen();
    this.flush();
    this.hooks.emit({ kind: 'call-record-stopped', reason, total: this.seq });
  }

  /**
   * 页面刷新、跳转：按地址下的断点还在（V8 在新加载的同一个脚本里重新放上），继续记录；按脚本编号下的随旧文档失效。
   * 调试器断开：全部失效，记录结束
   */
  reset(reason: string): void {
    if (!this.active) return;
    this.flushOpen();
    this.flush();
    if (reason.startsWith('page')) {
      for (const [id, b] of [...this.bps]) if (!b.byUrl) this.bps.delete(id);
      if (this.bps.size > 0) return;
      reason = '页面刷新或跳转，要记录的函数都在没有地址的脚本里，记录结束';
    } else reason = '调试器断开，记录结束';
    this.active = false;
    if (this.stopTimer) { clearTimeout(this.stopTimer); this.stopTimer = null; }
    this.bps.clear();
    this.hooks.emit({ kind: 'call-record-stopped', reason, total: this.seq });
  }
}
