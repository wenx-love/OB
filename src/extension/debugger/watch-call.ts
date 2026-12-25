/**
 * 2026-12-25 用户（mashangpa 第 8 题，选中 OOOoOo 点「复现代码」）：「我重新记录加密调用还是显示这句话」。
 *
 * 断点停在调用之前，V8 的只读检查又不让插件替页面调用（里面用了 Array.from、split、replace、Math.random 这些），这次的结果只有页面自己算过才有。
 * 用户在对话框里点「继续运行并核对」：在这个函数的入口和返回的地方各下一个临时断点，让页面继续；进去时读参数，返回时读返回值，读完立刻放行，撤掉断点。
 * 哪一次都行（别的输入也能核对切出的代码）；want 有值的只要参数和它一样的那一次。
 *
 * 停下时只读：求值固定 throwOnSideEffect。面板每次点那个按钮才会走到这里，自动分析不用它。
 */
import type { Place } from '../../core/call-finish.js';
import { callersOf, readJsonOf, readText, samePlace, type FinishHooks, type Send } from './finish-call.js';

export interface WatchSpec {
  /** 面板给的编号：结果、取消都带着它 */
  id: number;
  scriptId: string;
  /** V8 给这个函数的位置（[[FunctionLocation]]）；函数体从哪到哪 */
  fn: Place;
  start: Place;
  end: Place;
  /** 函数体没有大括号的箭头函数（s => f(s)）：返回的地方正好在它结束的位置，断点会下到外面那个函数里，要给前一个字符的位置 */
  bare: boolean;
  /** 刚进去时把参数写成 JSON 文字的写法；把 this 写成 JSON 文字的函数（core/function-export.ts 的 pageJsonExpression） */
  args: string;
  json: string;
  want: string | null;
  /** 页面运行多久还没调用它就不等了 */
  timeoutMs: number;
}
export type WatchOutcome =
  /** args、json：这次的参数、返回值（JSON 文字） */
  | { status: 'called'; args: string; json: string }
  | { status: 'unreadable'; reason: string }
  | { status: 'timeout' }
  | { status: 'gone'; reason: string };

type Role = 'enter' | 'exit' | 'both';
interface Job {
  spec: WatchSpec;
  marks: Map<string, Role>;
  /** 进去了还没返回的：调用栈的样子 → 进去时的参数 */
  open: Map<string, string>;
  /** 递归调用在里面停了几次 */
  nested: number;
  timer: ReturnType<typeof setTimeout> | null;
  ended: boolean; heldOnce: boolean;
}
/** 函数返回的地方最多下几处 */
const EXITS = 24;
/** 递归的等最外面那一次；里面调用得太多的不等了，读里面的一次（哪一次都能核对） */
const NESTED = 200;

export class CallWatcher {
  private job: Job | null = null;
  /** 现在停着的是第几次；页面继续了、换了就不是了 */
  private reading = 0;
  /** 正在撤的断点：这时停在上面的照样放行，不能留给用户 */
  private leaving = new Set<string>();

  constructor(private send: Send, private hooks: Omit<FinishHooks, 'emit'> & { emit(event: { kind: 'call-finished'; id: number; outcome: WatchOutcome }): void }) {}

  /** 下好断点；页面停着的，让它继续 */
  async start(spec: WatchSpec): Promise<{ ok: true } | { ok: false; reason: string }> {
    await this.cancel();
    const job: Job = { spec, marks: new Map(), open: new Map(), nested: 0, timer: null, ended: false, heldOnce: false };
    this.job = job;
    const fail = async (reason: string): Promise<{ ok: false; reason: string }> => { await this.close(job); return { ok: false, reason }; };
    let places: any[] = [];
    // 结束的位置多给一个字符：不带大括号的箭头函数，返回的地方就在它结束的位置
    try { places = (await this.send('Debugger.getPossibleBreakpoints', { start: { scriptId: spec.scriptId, ...spec.start }, end: { scriptId: spec.scriptId, lineNumber: spec.end.lineNumber, columnNumber: spec.end.columnNumber + 1 }, restrictToFunction: true }))?.locations ?? []; } catch { /* 脚本已经不在了 */ }
    if (!places.length) return fail('这个函数里放不下断点');
    const exits = places.filter((p) => p.type === 'return').slice(-EXITS), whole = places[0].type === 'return';
    if (!whole) await this.put(job, places[0], 'enter');
    for (const p of exits) await this.put(job, p, whole && p === places[0] ? 'both' : 'exit');
    if (job.ended) return { ok: false, reason: '已经取消了' };
    const roles = [...job.marks.values()];
    if (!roles.some((r) => r !== 'exit') || !roles.some((r) => r !== 'enter')) return fail('这个函数里放不下断点');
    this.arm(job, spec.timeoutMs);
    if (this.hooks.held()) { try { await this.hooks.resume(); } catch (e: any) { return fail('没能让页面继续运行：' + String(e?.message ?? e)); } }
    return { ok: true };
  }

  /** 这次停是不是这里等的。是的话先拿着（返回 true），读完自己放行 */
  onPaused(params: any): boolean {
    const job = this.job, hits: string[] = (params?.hitBreakpoints ?? []).map(String);
    const role = hits.map((h) => job?.marks.get(h)).find((r) => r);
    if (!job || !role) {
      if (!hits.some((h) => this.leaving.has(h))) return false;
      void this.letGo(params, this.leaving);
      return true;
    }
    const stop = ++this.reading;
    void this.atStop(job, params, role, stop).catch(() => { if (stop === this.reading) void this.letGo(params, job.marks); });
    return true;
  }
  /** 页面继续了（不是这里放行的） */
  onResumed(): void { this.reading++; }

  reset(reason: string): void {
    this.reading++;
    // 断点按脚本编号下的：换了网页、断开连接以后本来就没有了
    if (this.job) this.finish(this.job, { status: 'gone', reason });
  }

  async cancel(id?: number): Promise<void> {
    const job = this.job;
    if (job && (id === undefined || job.spec.id === id)) await this.close(job);
  }

  private async put(job: Job, p: any, role: Role): Promise<void> {
    const { scriptId } = job.spec, at: Place = { lineNumber: p.lineNumber, columnNumber: p.columnNumber };
    for (const column of job.spec.bare && role !== 'enter' && at.columnNumber > 0 ? [at.columnNumber - 1, at.columnNumber] : [at.columnNumber]) {
      if (job.ended) return;
      const b = await this.send('Debugger.setBreakpoint', { location: { scriptId, lineNumber: at.lineNumber, columnNumber: column } }).catch(() => null);
      if (!b) continue;
      if (!job.ended && samePlace(b.actualLocation, at)) { job.marks.set(String(b.breakpointId), role); return; }
      await this.send('Debugger.removeBreakpoint', { breakpointId: b.breakpointId }).catch(() => undefined);
    }
  }

  private async atStop(job: Job, params: any, role: Role, stop: number): Promise<void> {
    const { spec } = job, over = (): boolean => stop !== this.reading, [frame] = params.callFrames;
    if (!job.ended && samePlace(frame.functionLocation ?? spec.fn, spec.fn)) {
      // 从进去到返回，外面各层停的位置都不变；递归调用的更深
      const frames: any[] = params.callFrames, keyAt = (i: number): string => frames.length - i + ' ' + callersOf(frames, i + 1), key = keyAt(0);
      if (job.nested < NESTED && job.open.size && frames.some((f, i) => i > 0 && f.functionLocation && samePlace(f.functionLocation, spec.fn) && job.open.has(keyAt(i)))) { job.nested++; await this.letGo(params, job.marks); return; }
      let done: WatchOutcome | null = null;
      if (role !== 'exit') {
        const args = await readText(this.send, frame.callFrameId, spec.args);
        if (over()) return;
        job.open.delete(key);
        if (args === null) { if (spec.want === null) done = { status: 'unreadable', reason: '这次调用的参数不是纯数据' }; } else if (spec.want === null || args === spec.want) job.open.set(key, args);
      }
      const args = role === 'enter' ? undefined : job.open.get(key);
      if (args !== undefined) {
        job.open.delete(key);
        const r = await readJsonOf(this.send, spec.json, frame.returnValue);
        if (over()) return;
        done = 'json' in r ? { status: 'called', args, json: r.json } : { status: 'unreadable', reason: r.unreadable };
      }
      if (done && !job.ended) {
        await this.unmark(job);
        if (over()) return;
        this.finish(job, done);
      }
    }
    await this.letGo(params, job.marks);
  }

  /** 别的断点也停在这里的交给它们，没有的继续运行。mine：这里下的断点 */
  private async letGo(params: any, mine: { has(id: string): boolean }): Promise<void> {
    const p = { ...params, hitBreakpoints: (params?.hitBreakpoints ?? []).filter((h: any) => !mine.has(String(h))) };
    this.reading++;
    if (p.hitBreakpoints.length) this.hooks.deliver(p);
    else await this.hooks.quiet(params?.obStop).catch(() => undefined);
  }

  private arm(job: Job, ms: number): void {
    job.timer = setTimeout(() => {
      if (job.ended) return;
      // 停在用户的断点上的时间不算：放行以后从头数
      if (this.hooks.held()) { job.heldOnce = true; this.arm(job, 1000); return; }
      if (job.heldOnce) { job.heldOnce = false; this.arm(job, job.spec.timeoutMs); return; }
      this.finish(job, { status: 'timeout' });
      void this.unmark(job);
    }, ms);
  }
  private finish(job: Job, outcome: WatchOutcome): void {
    if (job.ended) return;
    this.end(job);
    this.hooks.emit({ kind: 'call-finished', id: job.spec.id, outcome });
  }
  private end(job: Job): void {
    job.ended = true;
    if (job.timer) clearTimeout(job.timer);
    if (this.job === job) this.job = null;
  }
  private async close(job: Job): Promise<void> {
    this.end(job);
    await this.unmark(job);
  }
  /** 撤掉断点。编号留着：正在读的那次停放行时要认得哪几个是这里的 */
  private async unmark(job: Job): Promise<void> {
    await Promise.all([...job.marks.keys()].map(async (breakpointId) => {
      this.leaving.add(breakpointId);
      await this.send('Debugger.removeBreakpoint', { breakpointId }).catch(() => undefined);
      this.leaving.delete(breakpointId);
    }));
  }
}
