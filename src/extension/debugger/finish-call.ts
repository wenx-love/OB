/**
 * 2026-12-16 用户（剑鱼标讯，断点停在 var u = await J[x(724, "(0wh")](c, t)，选中 J.AESDecrypt 点「复现代码」）：
 * 「由用户显式触发，对返回的 Promise 做带超时的等待（只用于『复现代码』，不要扩散到自动分析）……必须保证拿到的是这次相同输入的明文」。
 *
 * 页面停着时 Promise 不会完成；插件也不在页面里再调用一次（它可能又发一次请求）。所以让页面自己把这一句走完：在走完以后先到的地方
 * （core/call-finish.ts 从代码里看出来的）各下一个临时断点，继续运行，停下时先看是不是点的时候那一次，是的才读结果。
 * 读完撤掉断点，这次停交回正常流程：页面停在下一句上，和用户自己下的断点停住一样，面板接着读调用栈、解码。
 *
 * 走过去了不等于调用了（hit || await f(c, t) 用了缓存的值、if 没有进去、先返回了）：变量里的是别的值。停着的地方到这次调用还有岔路的（spec.call），
 * 先在调用自己的位置上停一下，参数和点的时候一样才算调用了；没有调用就走过去的，照实说。
 *
 * 同一个函数可能同时在跑几次，V8 不说停下的是哪一次，拿参数用到的变量认：别处改不了的，不一样就是另一次，放行。都一样、又一定是走完这一句才到得了
 * 这里的，读到的就是这组输入的结果（sure）。认不准的照样读，sure 是 false，由面板写明；只在能重算、或者切出的代码算出来一样的时候才说和页面一样。
 *
 * 停下时求值和手动断点一样固定 throwOnSideEffect。面板每次点「复现代码」才会走到这里，自动分析不用它。
 */
import type { FinishPlaces, Place, PlaceRange } from '../../core/call-finish.js';

/** 没有说明的几项见 core/call-finish.ts 的 finishPlaces */
export interface FinishSpec extends FinishPlaces {
  /** 面板给的编号：结果、取消都带着它 */
  id: number;
  scriptId: string;
  /** 点的时候停着的那一帧（包着这次调用的函数）；callers：它下面压着的各帧的位置（callersOf） */
  frame: string;
  callers: string;
  /** 停在调用自己的位置上时再求一遍 expr（得到一段 JSON 文字），应当还是 want */
  inputs: { expr: string; want: string }[];
  /** 把 this 写成 JSON 文字的函数（core/function-export.ts 的 pageJsonExpression；不是纯数据的抛错） */
  json: string;
  /** 页面运行多久还没走完就不等了 */
  timeoutMs: number;
}
/** paused：页面现在停在这一句后面；sure：核对过，就是点的时候那组输入的 */
export type FinishOutcome =
  | { status: 'value'; json: string; sure: boolean; paused: boolean }
  /** text：异常的说明，读不到的是空的 */
  | { status: 'threw'; text: string; sure: boolean; paused: boolean }
  | { status: 'unreadable'; reason: string; paused: boolean }
  /** 页面走过去了，这次没有调用它 */
  | { status: 'skipped'; paused: boolean }
  /** 页面要调用它了，参数和点的时候不一样（断点以后又改过）：现在停在这次调用上 */
  | { status: 'changed'; paused: boolean }
  /** called：已经用同样的参数调用了，还没有走完 */
  | { status: 'timeout'; called: boolean }
  | { status: 'gone'; reason: string };
export interface FinishEvent { kind: 'call-finished'; id: number; outcome: FinishOutcome }

export interface FinishHooks {
  emit(event: FinishEvent): void;
  /** 面板知道的「继续运行」 */
  resume(): Promise<void>;
  /** 悄悄放行这一次（stop：暂停参数里的 obStop；已经不在了就报错） */
  quiet(stop?: number): Promise<void>;
  /** 把一次停交回正常流程（去掉这里的断点以后） */
  deliver(params: any): void;
  /** 页面现在是不是停着等用户（停在别的断点上）：这段时间不算超时 */
  held(): boolean;
}
export type Send = (method: string, params?: any, timeoutMs?: number) => Promise<any>;

type Spot = FinishPlaces['spots'][number];
/** enter：这次调用自己的位置；exit：函数从这里返回 */
type Mark = Spot | { kind: 'enter' | 'exit' };
const isSpot = (m: Mark): m is Spot => m.kind !== 'enter' && m.kind !== 'exit';
interface Job {
  spec: FinishSpec;
  marks: Map<string, Mark>;
  timer: ReturnType<typeof setTimeout> | null;
  ended: boolean; heldOnce: boolean; waiting: boolean;
  /** 这次调用已经开始了；verified：开始的时候参数都核对过；enterAt：没有开始的，它自己的位置 */
  called: boolean; verified: boolean; enterAt: Place | null;
  /** 调用以前读的：参数用到的变量（spec.own），存它的变量（读不到的没有） */
  own: Map<string, any>; old: any;
}

const GROUP = 'ob-recover-finish';
/** 同一处放不下断点（V8 同一个位置、同一种断点只能有一个）时，在这一段里往后试几处 */
const PLACES = 4;
/** 函数返回的地方最多看几处 */
const EXITS = 24;
const MAX_CHARS = 4_000_000;
/** 等 Promise 的那条命令最多挂多久（多久算超时由 timeoutMs 管：停在别的断点上的时间不算） */
const AWAIT_MS = 600_000;
const message = (e: any): string => String(e?.message ?? e);
/** 一次停里，从第 from 帧往下各停在哪 */
export const callersOf = (frames: { scriptId?: string; location: Place & { scriptId?: string } }[], from: number): string => frames.slice(from).map((f) => (f.scriptId ?? f.location.scriptId) + ':' + f.location.lineNumber + ':' + f.location.columnNumber).join(' ');
export const samePlace = (a: Place, b: Place): boolean => a.lineNumber === b.lineNumber && a.columnNumber === b.columnNumber;

/** 一个值写成 JSON 文字；不是纯数据的说明原因。json：把 this 写成 JSON 文字的函数 */
export async function readJsonOf(send: Send, json: string, o: any): Promise<{ json: string } | { unreadable: string }> {
  const within = (text: string): { json: string } | { unreadable: string } => (text.length <= MAX_CHARS ? { json: text } : { unreadable: '结果太大（' + text.length + ' 个字符）' });
  if (!o || o.type === 'undefined') return { json: 'undefined' };
  if (o.type === 'string' || o.type === 'boolean' || o.subtype === 'null') return within(JSON.stringify(o.value ?? null));
  if (o.type === 'number') return { json: typeof o.value === 'number' ? JSON.stringify(o.value) : 'null' };
  if (o.type !== 'object' || !o.objectId) return { unreadable: '结果不是纯数据（函数、类实例或页面对象）' };
  const r = await send('Runtime.callFunctionOn', { objectId: o.objectId, functionDeclaration: json, returnByValue: true, silent: true, throwOnSideEffect: true });
  if (r?.exceptionDetails || typeof r?.result?.value !== 'string') return { unreadable: '结果不是纯数据（函数、类实例或页面对象）' };
  return within(r.result.value);
}
/** 在停着的帧里求一段文字；读不到（这里看不到那个变量、V8 不让）null */
export async function readText(send: Send, callFrameId: string, expression: string): Promise<string | null> {
  const r = await send('Debugger.evaluateOnCallFrame', { callFrameId, expression, silent: true, throwOnSideEffect: true, returnByValue: true });
  if (r?.exceptionDetails) return null;
  return r?.result?.type === 'string' ? String(r.result.value) : r?.result?.type === 'undefined' ? 'undefined' : null;
}

export class CallFinisher {
  private job: Job | null = null;
  /** 现在停着的是第几次（自己在读的那一次）；页面继续了、换了就不是了 */
  private reading = 0;

  constructor(private send: Send, private hooks: FinishHooks) {}

  active(): boolean { return this.job !== null; }

  /** 下好断点、让页面继续。samePause：还停在点「复现代码」时的那一次 */
  async start(spec: FinishSpec, samePause: () => boolean): Promise<{ ok: true } | { ok: false; reason: string }> {
    await this.cancel();
    const job: Job = { spec, marks: new Map(), timer: null, ended: false, heldOnce: false, waiting: false, called: !spec.call, verified: !spec.call, enterAt: null, own: new Map(), old: null };
    this.job = job;
    const fail = async (reason: string): Promise<{ ok: false; reason: string }> => { await this.close(job); return { ok: false, reason }; };
    const GONE = { ok: false as const, reason: '已经取消了' };
    /** 能停的地方：这一段里没有的，看后一段 */
    const placesIn = async (r: PlaceRange & { or?: PlaceRange[] }, type?: string): Promise<any[]> => {
      for (const x of [r, ...(r.or ?? [])]) {
        let places: any[] = [];
        try { places = (await this.send('Debugger.getPossibleBreakpoints', { start: { scriptId: spec.scriptId, ...x.start }, end: { scriptId: spec.scriptId, ...x.end }, restrictToFunction: true }))?.locations ?? []; } catch { /* 这一段问不到 */ }
        if (type) places = places.filter((p) => p.type === type);
        if (places.length) return places;
      }
      return [];
    };
    const put = async (p: any, mark: Mark): Promise<'set' | 'taken' | 'no'> => {
      if (job.ended) return 'no';
      try {
        const b = await this.send('Debugger.setBreakpoint', { location: { scriptId: spec.scriptId, lineNumber: p.lineNumber, columnNumber: p.columnNumber } });
        if (job.ended) { await this.send('Debugger.removeBreakpoint', { breakpointId: b.breakpointId }).catch(() => undefined); return 'no'; }
        job.marks.set(String(b.breakpointId), mark);
        return 'set';
      } catch (e) { return /already exists/.test(message(e)) ? 'taken' : 'no'; }
    };
    const c = spec.call;
    if (c) {
      const p = (await placesIn(c.enter, 'call'))[0];
      if (!p) return fail('这次调用的位置放不下断点');
      // 已经停在这次调用上（或者停在它里面）了
      if (samePlace(p, c.stopped)) job.called = job.verified = true;
      // 同一处已经有插件别的断点的，放不下第二个：停到那里时按位置认
      else { job.enterAt = { lineNumber: p.lineNumber, columnNumber: p.columnNumber }; if ((await put(p, { kind: 'enter' })) === 'no') return fail('这次调用的位置放不下断点'); }
    }
    let taken = false, main = 0;
    for (const s of spec.spots) {
      for (const p of (await placesIn(s, s.kind === 'return' ? 'return' : undefined)).slice(0, PLACES)) {
        const r = await put(p, s);
        if (r === 'set') { if (s.kind !== 'thrown') main++; break; }
        if (r === 'taken') taken = true;
      }
      if (job.ended) return GONE;
    }
    if (!main) return fail(taken ? '这一句后面正在记录加密调用，放不下断点：先停止记录再点' : '这一句走完以后先到的地方放不下断点');
    if (!job.called) for (const x of c!.exits.slice(0, EXITS)) for (const p of (await placesIn(x, 'return')).slice(-1)) await put(p, { kind: 'exit' });
    await this.remember(job, spec.frame).catch(() => undefined);
    if (!samePause()) return fail('暂停已经变了，请重新选中');
    if (job.ended) return GONE;
    this.arm(job, spec.timeoutMs);
    job.waiting = true;
    try { await this.hooks.resume(); } catch (e) { return fail('没能让页面继续运行：' + message(e)); }
    return { ok: true };
  }

  /** 这次停是不是这里等的。是的话先拿着（返回 true），读完自己交出去 */
  onPaused(params: any): boolean {
    const job = this.job;
    if (!job?.waiting || job.ended) return false;
    const at = params?.callFrames?.[0]?.location;
    const spot: Mark | undefined = !job.called && job.enterAt && at?.scriptId === job.spec.scriptId && samePlace(at, job.enterAt) ? { kind: 'enter' }
      : (params?.hitBreakpoints ?? []).map((h: any) => job.marks.get(String(h))).find((s: unknown) => s);
    if (!spot) return false;
    const stop = ++this.reading;
    // 读到一半出错的：还停着就交回去（页面不能停在没人知道的地方），已经继续了的不用管
    void this.atStop(job, params, spot, stop).catch(() => { if (stop === this.reading) this.handBack(job, params); });
    return true;
  }
  /** 页面继续了（不是这里放行的：用户在 DevTools 里按的） */
  onResumed(): void { this.reading++; }

  reset(reason: string): void {
    const job = this.job;
    this.reading++;
    // 断点按脚本编号下的：换了网页、断开连接以后本来就没有了
    if (job && !job.ended) this.finish(job, { status: 'gone', reason });
  }

  /** 不等了（对话框关了、又点了别的函数）。正在读的那次停照常交回去 */
  async cancel(id?: number): Promise<void> {
    const job = this.job;
    if (!job || (id !== undefined && job.spec.id !== id)) return;
    await this.close(job);
  }

  // ── 停下以后 ──

  private async atStop(job: Job, params: any, spot: Mark, stop: number): Promise<void> {
    const over = (): boolean => stop !== this.reading;
    const frame = params?.callFrames?.[0];
    const c = job.spec.call;
    if (!job.called && c) {
      /** 说清楚以后就停在这里 */
      const stay = async (status: 'skipped' | 'changed'): Promise<void> => {
        await this.unmark(job);
        if (over()) return;
        this.finish(job, { status, paused: true });
        this.deliver(job, params);
      };
      if (spot.kind === 'enter') {
        // 参数刚求完：每个都应当和点的时候一样
        let other = false, all = true;
        for (const i of job.spec.inputs) {
          const now = await this.text(frame.callFrameId, i.expr);
          if (over()) return;
          if (now === null) all = false; else if (now !== i.want) { other = true; break; }
        }
        if (job.ended) { this.handBack(job, params); return; }
        if (other && c.alone) return stay('changed');
        if (!other) {
          job.called = true; job.verified = all;
          await this.remember(job, frame.callFrameId);
          if (over()) return;
          // 后面只等它走完，别的调用不用再停
          await this.unmark(job, (m) => !isSpot(m));
          if (over()) return;
        }
      } else if (spot.kind === 'exit' || !c.loop) {
        const who = c.alone ? null : await this.whose(job, frame.callFrameId);
        if (over()) return;
        if (job.ended) { this.handBack(job, params); return; }
        if (!who || (who.mine && !who.other)) return stay('skipped');
      }
      await this.letGo(job, params);
      return;
    }
    if (!isSpot(spot)) { await this.letGo(job, params); return; }
    // 写着 await 的，走完（或者等出了异常）时调用栈里只有它自己：下面还压着别的函数的，是没有等过、直接走到这里的另一次。
    // 只有一种例外：被调的函数不是 async，当场就抛了异常，那时下面压着的还是点的时候那几帧
    const straight = job.spec.resumed && !spot.via && (params.callFrames?.length ?? 1) > 1 && (spot.kind === 'next' || spot.kind === 'return' || callersOf(params.callFrames, 1) !== job.spec.callers);
    const who = await this.whose(job, frame.callFrameId);
    if (over()) return;
    if (job.ended) { this.handBack(job, params); return; }
    if (who.other || straight) { await this.letGo(job, params); return; }
    const sure = !job.spec.loose && job.verified && (job.spec.direct || (!!spot.via && who.same));
    const r = await this.result(job, frame, spot);
    if (over()) return;
    if (job.ended) { this.handBack(job, params); return; }
    if ('pending' in r) {
      // 这一句只是拿到了 Promise（没有等它）：先撤断点、放行，等它完成
      const { pending } = r;
      await this.unmark(job);
      if (over()) return;
      await this.letGo(job, params);
      void this.whenSettled(job, pending, sure);
      return;
    }
    const outcome: FinishOutcome = 'json' in r ? { status: 'value', json: r.json, sure, paused: true } : 'threw' in r ? { status: 'threw', text: r.threw, sure, paused: true } : { status: 'unreadable', reason: r.unreadable, paused: true };
    await this.unmark(job);
    if (over()) return;
    this.finish(job, outcome);
    this.deliver(job, params);
  }

  private async result(job: Job, frame: any, spot: Spot): Promise<{ json: string } | { threw: string } | { unreadable: string } | { pending: string }> {
    const { read, item } = job.spec;
    if (spot.kind === 'thrown') return { threw: ((spot.param && (await this.text(frame.callFrameId, 'String(' + spot.param + ' && ' + spot.param + '.message || ' + spot.param + ')'))) || '').slice(0, 300) };
    let o: any;
    if (read === null) {
      o = frame.returnValue;
      if (o?.objectId && item !== undefined) o = (await this.send('Runtime.getProperties', { objectId: o.objectId, ownProperties: true }))?.result?.find((p: any) => p.name === String(item))?.value;
      if (!o) return { unreadable: '没有读到这一句返回的' };
    } else {
      o = await this.value(frame.callFrameId, read);
      if (!o) return { unreadable: '存它的变量这时读不到' };
      // 抛了异常、没有走这一句的另一次也到得了这里：变量里还是调用以前的那个，就不能当成这次的
      if (!spot.via && ((spot.kind === 'finally' && o.type === 'undefined') || (await this.unchanged(job, o)))) return { unreadable: (spot.kind === 'finally' ? '这次调用可能抛了异常：' : '') + '存它的变量里还是原来的值' };
    }
    const r = await this.settled(job, o);
    if ('json' in r) for (const e of job.spec.instead) if ((await this.text(frame.callFrameId, e)) === r.json) return { unreadable: '读到的和代码里写的备用值一样：它这次的结果可能是空的' };
    return r;
  }

  /** 一个值写成 JSON 文字；是 Promise 的，取它完成后的 */
  private async settled(job: Job, o: any): Promise<{ json: string } | { threw: string } | { unreadable: string } | { pending: string }> {
    if (o?.subtype !== 'promise') return this.data(job, o);
    const ip: any[] = (await this.send('Runtime.getProperties', { objectId: o.objectId, ownProperties: true }))?.internalProperties ?? [];
    const of = (name: string): any => ip.find((p) => p.name === name)?.value;
    const state = of('[[PromiseState]]')?.value;
    if (state === 'fulfilled') return this.data(job, of('[[PromiseResult]]'));
    if (state === 'rejected') return { threw: this.errorText(of('[[PromiseResult]]')) };
    // 继续运行时 V8 会丢掉这次停的对象：先换到自己这一组里留着
    const kept = await this.send('Runtime.callFunctionOn', { objectId: o.objectId, functionDeclaration: 'function () { return this; }', objectGroup: GROUP, silent: true, throwOnSideEffect: true });
    return kept?.result?.objectId ? { pending: kept.result.objectId } : { unreadable: '没有读到这一句返回的' };
  }

  private async whenSettled(job: Job, objectId: string, sure: boolean): Promise<void> {
    let outcome: FinishOutcome;
    try {
      const r = await this.send('Runtime.awaitPromise', { promiseObjectId: objectId }, AWAIT_MS);
      if (job.ended) return;
      if (r?.exceptionDetails) outcome = { status: 'threw', text: this.errorText(r.exceptionDetails.exception ?? r.result), sure, paused: false };
      else {
        const d = await this.data(job, r?.result);
        outcome = 'json' in d ? { status: 'value', json: d.json, sure, paused: false } : { status: 'unreadable', reason: d.unreadable, paused: false };
      }
    } catch (e) { outcome = { status: 'unreadable', reason: message(e).slice(0, 160), paused: false }; }
    if (!job.ended) this.finish(job, outcome);
  }

  private data(job: Job, o: any): ReturnType<typeof readJsonOf> { return readJsonOf(this.send, job.spec.json, o); }
  private errorText(o: any): string { return String((o?.type === 'object' ? o.description : o?.value) ?? o?.description ?? '').split('\n')[0].slice(0, 300); }

  /** 调用以前先读一遍：参数用到的变量（走完以后拿它认是不是这一次）；没有走完这一句也到得了那里的，还有存它的变量 */
  private async remember(job: Job, callFrameId: string): Promise<void> {
    for (const { name } of job.spec.own) { const v = await this.value(callFrameId, name); if (v) job.own.set(name, v); else job.own.delete(name); }
    if (job.spec.read !== null && job.spec.spots.some((s) => !s.via && s.kind !== 'thrown')) job.old = await this.value(callFrameId, job.spec.read);
  }
  /** other：一定是另一次；mine：每次执行各有一份的变量有一样的；same：参数用到的都一样，又都不是对象（对象里面的别处也能改） */
  private async whose(job: Job, callFrameId: string): Promise<{ other: boolean; mine: boolean; same: boolean }> {
    let mine = false, same = job.spec.proof;
    for (const { name, local } of job.spec.own) {
      const was = job.own.get(name), now = was && (await this.value(callFrameId, name));
      if (!now) { same = false; continue; }
      if (!(await this.equal(was, now))) return { other: true, mine, same: false };
      mine ||= local;
      if (now.objectId) same = false;
    }
    return { other: false, mine, same };
  }
  /** 还是同一个：文字、数字比值，对象看是不是同一个 */
  private async equal(a: any, b: any): Promise<boolean> {
    if (a.type !== b.type || !a.objectId !== !b.objectId) return false;
    if (!a.objectId) return a.value === b.value && a.unserializableValue === b.unserializableValue;
    const r = await this.send('Runtime.callFunctionOn', { objectId: b.objectId, functionDeclaration: 'function (o) { "use strict"; return this === o; }', arguments: [{ objectId: a.objectId }], returnByValue: true, silent: true, throwOnSideEffect: true });
    return r?.result?.value === true;
  }
  private async unchanged(job: Job, now: any): Promise<boolean> {
    if (!job.old) return false;
    if (await this.equal(job.old, now)) return true;
    // 解构出来的几个变量：每次读都拼成一个新的对象
    if (!job.spec.read!.startsWith('({')) return false;
    const a = await this.data(job, job.old), b = await this.data(job, now);
    return 'json' in a && 'json' in b && a.json === b.json;
  }

  /** 在停着的帧里读一个值（对象留在自己这一组里，页面继续以后还在）；读不到 null */
  private async value(callFrameId: string, expression: string): Promise<any> {
    const r = await this.send('Debugger.evaluateOnCallFrame', { callFrameId, expression, objectGroup: GROUP, silent: true, throwOnSideEffect: true });
    return r?.exceptionDetails ? null : r?.result ?? null;
  }
  private text(callFrameId: string, expression: string): Promise<string | null> { return readText(this.send, callFrameId, expression); }

  // ── 放行、交回、收尾 ──

  private rest(job: Job, params: any): any { return { ...params, hitBreakpoints: (params?.hitBreakpoints ?? []).filter((h: any) => !job.marks.has(String(h))) }; }
  /** 交回正常流程：记录器、手动断点、面板照常处理，看不到这里的断点 */
  private deliver(job: Job, params: any): void { const p = this.rest(job, params); this.reading++; this.hooks.deliver(p); }
  /** 不等了、出错了：页面不能停在没人知道的地方 */
  private handBack(job: Job, params: any): void { this.deliver(job, params); }
  /** 不是这一次、或者不用再停着：别的断点也停在这里的交给它们，没有的继续运行 */
  private async letGo(job: Job, params: any): Promise<void> {
    const p = this.rest(job, params);
    this.reading++;
    if (p.hitBreakpoints.length) this.hooks.deliver(p);
    else await this.hooks.quiet(params?.obStop).catch(() => undefined);
  }

  private arm(job: Job, ms: number): void {
    if (job.timer) clearTimeout(job.timer);
    job.timer = setTimeout(() => {
      if (job.ended) return;
      // 停在别的断点上的时间不算：放行以后从头数
      if (this.hooks.held()) { job.heldOnce = true; this.arm(job, 1000); return; }
      if (job.heldOnce) { job.heldOnce = false; this.arm(job, job.spec.timeoutMs); return; }
      this.finish(job, { status: 'timeout', called: job.called });
      void this.unmark(job);
    }, ms);
  }
  private finish(job: Job, outcome: FinishOutcome): void {
    if (job.ended) return;
    this.end(job);
    this.hooks.emit({ kind: 'call-finished', id: job.spec.id, outcome });
    void this.send('Runtime.releaseObjectGroup', { objectGroup: GROUP }).catch(() => undefined);
  }
  private end(job: Job): void {
    job.ended = true;
    if (job.timer) clearTimeout(job.timer);
    if (this.job === job) this.job = null;
  }
  private async close(job: Job): Promise<void> {
    if (!job.ended) { this.end(job); void this.send('Runtime.releaseObjectGroup', { objectGroup: GROUP }).catch(() => undefined); }
    await this.unmark(job);
  }
  /** 撤掉断点。编号留着：正在读的那次停交回去时要认得哪几个是这里的 */
  private async unmark(job: Job, which: (m: Mark) => boolean = () => true): Promise<void> {
    await Promise.all([...job.marks].filter(([, m]) => which(m)).map(([breakpointId]) => this.send('Debugger.removeBreakpoint', { breakpointId }).catch(() => undefined)));
  }
}
