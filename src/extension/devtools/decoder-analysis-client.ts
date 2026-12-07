/**
 * Phase 4.7 面板性能修复 — Decoder Discovery 面板侧客户端
 *
 * 把 discoverDecoders 从面板主线程挪到 Worker，并保证：
 *  - 串行队列、固定并发上限（1），不产生无界积压；
 *  - 同一 scriptId 结果复用，重复的 script-discovered 事件不会重复分析；
 *  - 失败、超时、取消、Worker 崩溃都**显式失败**，绝不把未分析的脚本标成已分析；
 *  - 取消/关闭时 terminate 并拒绝全部在飞行与排队任务。
 *
 * 本文件不含任何分析逻辑：分析永远发生在 Worker 里，且调用的是同一个 discoverDecoders。
 */
import type { DiscoveryResult } from '../../core/decoder-discovery.js';

export interface AnalysisJob {
  scriptId: string;
  source: string;
  scriptUrl?: string;
}

export type AnalysisOutcome =
  | { kind: 'result'; result: DiscoveryResult }
  | { kind: 'error'; error: string };

export type AnalysisTaskStatus = 'queued' | 'running' | 'succeeded' | 'failed' | 'canceled';

export interface AnalysisTaskInfo {
  requestId: number;
  scriptId: string;
  /** 源码内容版本；相同 scriptId 但源码变化时必须重新分析 */
  sourceVersion: string;
  scriptUrl?: string;
  status: AnalysisTaskStatus;
  queuedAt: number;
  startedAt?: number;
  finishedAt?: number;
  elapsedMs?: number;
  error?: string;
}

export interface AnalysisClientHooks {
  /** Worker 搭建失败或崩溃时调用（例如 DevTools 面板所在环境不允许 Worker） */
  onWorkerUnavailable?: (reason: string) => void;
  /** 可选任务状态观察点；供面板/A/C 侧关联请求、源码版本与耗时 */
  onTaskUpdate?: (task: AnalysisTaskInfo) => void;
  /**
   * 测试注入点：替换真实的 Worker 构造。
   * 生产环境不传，走 new Worker(new URL(...))。注入的实现只用于验证队列/去重/失败语义，
   * 不参与任何分析逻辑。
   */
  createWorker?: () => Worker;
  /** 测试注入点：超时阈值（毫秒）。生产不传，用 TIMEOUT_MS。 */
  timeoutMs?: number;
  /**
   * 2026-12-07 内存预算（worker-budget.ts）：面板和它的 Worker 合用 4 GB，几个 Worker 的大活叠在一起占满了面板就不回应。
   * 面板里才给：每个任务开始前 begin(源码字符数) 等放行，做完 end()；Worker 关掉时 released()；
   * 等放行的时候不等了（优先任务要先来、任务取消）cancel()。不给时和原来一样，任务马上开始
   */
  budget?: { begin(chars: number): Promise<void>; end(): void; released(): void; cancel(): void };
  /**
   * 队列空了之后隔多久把 Worker 关掉（毫秒）。实测分析完一个 4.7 MB 的脚本，Worker 里 870 MB 的垃圾在它闲着的时候一直不回收，
   * 关掉才还回去；下一个任务来了再开新的。不给就一直留着（原来的行为）
   */
  idleMs?: number;
}

/** 队列上限：超出后新任务显式失败，不静默丢弃、不伪装成功 */
const MAX_QUEUE = 64;
/** 队列已满的错误文字（面板据此在空出位置后自动重排） */
export const QUEUE_FULL = `分析队列已满（上限 ${MAX_QUEUE}），该脚本未分析`;
/**
 * 超时是「挂死检测」而不是性能上限。
 * 实测 512 KB 脚本同步分析需约 145 s，因此阈值取得远高于它：只在 Worker 真的不再回应时触发。
 */
const TIMEOUT_MS = 10 * 60 * 1000;

// 面板主线程里没有 self（那是 Worker 的全局）；这里用两处都能用的取法。
const g: any = globalThis;

function sourceVersion(source: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < source.length; i += 1) {
    const c = source.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ (c + i), 0x85ebca6b) >>> 0;
  }
  return `${source.length.toString(16)}-${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}`;
}

function jobKey(job: AnalysisJob): string {
  return `${job.scriptId}\u0000${job.scriptUrl || ''}\u0000${job.source}`;
}

interface Pending {
  id: number;
  key: string;
  job: AnalysisJob;
  info: AnalysisTaskInfo;
  resolve: (o: AnalysisOutcome) => void;
  timer: number;
  done: boolean;
  /** 选中的、断点停在的脚本：排在队首，队列满时也收下 */
  priority?: boolean;
  /** 内存预算已经放行、还没告诉它做完 */
  admitted?: boolean;
}

export class DecoderAnalysisClient {
  private worker: Worker | null = null;
  private hooks: AnalysisClientHooks;
  private nextId = 1;
  private queue: Pending[] = [];
  private inflight: Pending | null = null;
  /** scriptId + scriptUrl + source 内容 → 已完成结果（含分析失败），用于去重 */
  private cache = new Map<string, AnalysisOutcome>();
  /** 正在排队或正在执行的任务 key */
  private active = new Set<string>();
  private history: AnalysisTaskInfo[] = [];
  private disposed = false;
  private workerBroken = false;
  /** 排在队首、正在等内存预算放行的任务（还在队列里） */
  private admitting: Pending | null = null;
  private idleTimer = 0;

  constructor(hooks: AnalysisClientHooks = {}) {
    this.hooks = hooks;
    this.timeoutMs = hooks.timeoutMs ?? TIMEOUT_MS;
  }

  /** 挂死检测阈值；生产固定为 TIMEOUT_MS，测试可注入更短的值 */
  private timeoutMs: number;

  /**
   * 分析一个脚本。同一 scriptId 重复调用复用同一结果（force=true 时重新分析）。
   * 永远不 reject：结果与错误都通过 resolve 返回，调用方按显式分支处理。
   */
  analyze(job: AnalysisJob, opts: { force?: boolean; priority?: boolean } = {}): Promise<AnalysisOutcome> {
    if (this.disposed) return Promise.resolve({ kind: 'error', error: '分析客户端已关闭' });

    const key = jobKey(job);
    // 去重一：同一脚本+源码已在排队或执行中，挂到同一结果上
    if (!opts.force && this.active.has(key)) {
      if (opts.priority) this.prioritize(job.scriptId, true);
      return this.attachToActive(key);
    }
    // 去重二：只复用成功结果；错误是可重试的，不能永久缓存
    if (!opts.force) {
      const hit = this.cache.get(key);
      if (hit && hit.kind === 'result') return Promise.resolve(hit);
      if (hit && hit.kind === 'error') this.cache.delete(key);
    }

    if (this.workerBroken) {
      return Promise.resolve({ kind: 'error', error: '分析 Worker 不可用' });
    }
    if (this.queue.length + (this.inflight ? 1 : 0) >= MAX_QUEUE) {
      // 2026-12-01：优先任务不被拒——排在最后的一个普通任务让位（显式失败，调用方空出位置后重排）
      let evict = -1;
      if (opts.priority) for (let i = this.queue.length - 1; i >= 0; i--) if (!this.queue[i].priority) { evict = i; break; }
      if (evict < 0) return Promise.resolve({ kind: 'error', error: QUEUE_FULL });
      const [out] = this.queue.splice(evict, 1);
      out.done = true;
      out.info.status = 'canceled';
      out.info.finishedAt = Date.now();
      out.info.elapsedMs = 0;
      out.info.error = QUEUE_FULL + '（让位给选中的脚本）';
      this.active.delete(out.key);
      this.publish(out, true);
      out.resolve({ kind: 'error', error: out.info.error });
    }

    return new Promise<AnalysisOutcome>((resolve) => {
      const id = this.nextId++;
      const p: Pending = {
        id,
        key,
        job,
        info: {
          requestId: id,
          scriptId: job.scriptId,
          sourceVersion: sourceVersion(job.source),
          scriptUrl: job.scriptUrl,
          status: 'queued',
          queuedAt: Date.now(),
        },
        resolve,
        timer: 0,
        done: false,
        ...(opts.priority ? { priority: true } : {}),
      };
      if (opts.priority) {
        // 2026-12-01：正在分析的是普通脚本（例如几百 KB 的库，要分析几分钟）时打断它，选中的脚本不用等
        this.preemptInflight();
        this.queue.unshift(p);
      } else this.queue.push(p);
      this.active.add(key);
      this.publish(p, true);
      this.pump();
    });
  }

  /**
   * 2026-11-30 用户：「每次都要等 Decoder 跑完吗」。把还在排队的这个脚本移到队首（不打断正在执行的任务，不改变其他任务的相对顺序）。
   * 用于面板里选中的脚本、断点停在的脚本。返回 true：已在队首或已移过去；false：不在队列里（已完成、正在执行或从未提交）。
   */
  prioritize(scriptId: string, preempt = false): boolean {
    const i = this.queue.findIndex((p) => p.job.scriptId === scriptId);
    if (i < 0) return false;
    const [p] = this.queue.splice(i, 1);
    p.priority = true;
    // preempt：用户选中、断点停在这个脚本——正在分析的普通脚本让出 Worker（2026-12-01）
    if (preempt) this.preemptInflight();
    this.queue.unshift(p);
    if (preempt) this.pump();
    return true;
  }

  /** 同一 scriptId+源码的并发调用合并到队列里已存在的那一项上 */
  private attachToActive(key: string): Promise<AnalysisOutcome> {
    const inQueue = this.queue.find((p) => p.key === key);
    if (inQueue) {
      return new Promise<AnalysisOutcome>((resolve) => {
        const orig = inQueue.resolve;
        inQueue.resolve = (o) => { orig(o); resolve(o); };
      });
    }
    // 正在执行中：等它结束后的缓存结果
    return new Promise<AnalysisOutcome>((resolve) => {
      const wait = (): void => {
        if (this.disposed) { resolve({ kind: 'error', error: '分析客户端已关闭' }); return; }
        const hit = this.cache.get(key);
        if (hit) { resolve(hit); return; }
        if (!this.active.has(key)) { resolve({ kind: 'error', error: '分析任务已结束但没有结果' }); return; }
        g.setTimeout(wait, 100);
      };
      wait();
    });
  }

  /** 串行推进队列：并发上限为 1。给了内存预算的，队首的任务先等放行 */
  private pump(): void {
    if (this.disposed || this.inflight || this.admitting) return;
    const gate = this.hooks.budget;
    if (!gate) {
      const next = this.queue.shift();
      if (!next) { this.idleSoon(); return; }
      this.start(next);
      return;
    }
    const head = this.queue[0];
    if (!head) { this.idleSoon(); return; }
    this.clearIdle();
    this.admitting = head;
    void gate.begin(head.job.source.length).then(() => {
      // 等的时候不等了的都先 cancel 过（这里不会来）；来了却对不上的，把放行还回去
      if (this.admitting !== head) { gate.end(); return; }
      this.admitting = null;
      const i = this.queue.indexOf(head);
      if (this.disposed || head.done || i < 0) { gate.end(); this.pump(); return; }
      this.queue.splice(i, 1);
      head.admitted = true;
      this.start(head);
    });
  }

  /** 开始一个任务（已经从队列里取出来） */
  private start(next: Pending): void {
    this.clearIdle();
    const w = this.ensureWorker();
    if (!w) {
      this.finish(next, { kind: 'error', error: '分析 Worker 不可用' });
      return;
    }

    this.inflight = next;
    next.info.status = 'running';
    next.info.startedAt = Date.now();
    this.publish(next);
    next.timer = g.setTimeout(() => {
      // 挂死检测：terminate 并重建，该任务显式失败
      this.breakWorker('分析超时');
      this.finish(next, { kind: 'error', error: `分析超时（超过 ${this.timeoutMs} ms 无响应）` });
    }, this.timeoutMs);

    try {
      w.postMessage({ id: next.id, source: next.job.source, scriptId: next.job.scriptId, scriptUrl: next.job.scriptUrl });
    } catch (e: any) {
      this.breakWorker('postMessage 失败');
      this.finish(next, { kind: 'error', error: `向 Worker 发送任务失败：${e?.message ?? e}` });
    }
  }

  private ensureWorker(): Worker | null {
    if (this.worker) return this.worker;
    if (this.workerBroken) return null;
    try {
      // Phase 4.7：Worker 作为独立产物输出（vite 的 new URL(..., import.meta.url) 形式），
      // 面板据此创建同源 ES module Worker；测试可注入替代实现。
      const w = this.hooks.createWorker
        ? this.hooks.createWorker()
        : new Worker(new URL('../workers/decoder-analysis.worker.ts', import.meta.url), { type: 'module', name: 'ob-analysis' });
      w.onmessage = (ev: MessageEvent<any>) => {
        if (this.worker !== w) return;
        this.onWorkerMessage(ev.data);
      };
      w.onerror = (ev: any) => {
        if (this.worker !== w) return; // 旧 Worker 的迟到错误不能结束新任务
        this.handleWorkerFailure(w, 'Worker 错误：' + (ev?.message ?? 'unknown'));
      };
      w.onmessageerror = (ev: any) => {
        if (this.worker !== w) return;
        this.handleWorkerFailure(w, 'Worker 消息无法反序列化');
      };
      this.worker = w;
      return w;
    } catch (e: any) {
      this.workerBroken = true;
      this.hooks.onWorkerUnavailable?.(String(e?.message ?? e));
      return null;
    }
  }

  private onWorkerMessage(data: any): void {
    const cur = this.inflight;
    if (!cur || !data || data.id !== cur.id) return; // 陈旧或无法识别的回复：忽略
    if (data.ok && data.result) this.finish(cur, { kind: 'result', result: data.result as DiscoveryResult });
    else this.finish(cur, { kind: 'error', error: String(data.error ?? 'Worker 未返回结果') });
  }

  private finish(p: Pending, outcome: AnalysisOutcome): void {
    if (p.done) return;
    p.done = true;
    if (p.timer) g.clearTimeout(p.timer);
    if (this.inflight === p) this.inflight = null;
    const admitted = p.admitted === true;
    p.admitted = false;
    this.active.delete(p.key);
    this.cache.set(p.key, outcome);
    p.info.status = outcome.kind === 'result' && outcome.result.analyzed !== false ? 'succeeded' : 'failed';
    p.info.finishedAt = Date.now();
    p.info.elapsedMs = p.info.startedAt ? p.info.finishedAt - p.info.startedAt : 0;
    if (outcome.kind === 'error') p.info.error = outcome.error;
    if (outcome.kind === 'result' && outcome.result.analyzed === false) {
      p.info.error = outcome.result.error;
    }
    this.publish(p, true);
    p.resolve(outcome);
    this.pump();
    // 下一个任务排上了再把放行还回去：别的活要地方时看得见这个 Worker 还有活，不急着关它
    if (admitted) this.hooks.budget?.end();
  }

  /** 当前 Worker 已死亡：只结束该 Worker 的在飞任务，队列继续用新 Worker */
  private handleWorkerFailure(w: Worker, reason: string): void {
    if (this.worker !== w) return;
    this.worker = null;
    try { w.terminate(); } catch { /* ignore */ }
    this.hooks.budget?.released();
    this.hooks.onWorkerUnavailable?.(reason);
    const cur = this.inflight;
    if (cur) this.finish(cur, { kind: 'error', error: reason });
    else this.pump();
  }

  private publish(p: Pending, final = false): void {
    const snapshot: AnalysisTaskInfo = { ...p.info };
    try { this.hooks.onTaskUpdate?.(snapshot); } catch { /* 观察点不能影响队列 */ }
    if (final) {
      this.history.push(snapshot);
      if (this.history.length > 64) this.history.shift();
    }
  }

  /** Worker 崩溃：丢弃它，后续任务重建一个新的 */
  private breakWorker(reason: string): void {
    const w = this.worker;
    if (w) {
      this.worker = null;
      try { w.terminate(); } catch { /* ignore */ }
      this.hooks.budget?.released();
    }
    if (this.queue.length > MAX_QUEUE) this.queue.length = MAX_QUEUE;
    this.hooks.onWorkerUnavailable?.(reason);
  }

  private drainQueueAsFailed(reason: string, status: 'failed' | 'canceled' = 'failed'): void {
    const rest = this.queue;
    this.queue = [];
    for (const p of rest) {
      if (p.done) continue;
      p.done = true;
      p.info.status = status;
      p.info.finishedAt = Date.now();
      p.info.elapsedMs = 0;
      p.info.error = reason;
      this.active.delete(p.key);
      this.cache.set(p.key, { kind: 'error', error: reason });
      this.publish(p, true);
      p.resolve({ kind: 'error', error: reason });
    }
  }

  /**
   * 取消全部任务（页面刷新重置、面板关闭）。
   * 在飞行与排队的任务全部以显式错误结束；清空去重缓存，因为旧脚本已过期。
   */
  cancelAll(reason: string): void {
    this.clearIdle();
    if (this.admitting) { this.admitting = null; this.hooks.budget?.cancel(); }
    if (this.inflight) {
      const cur = this.inflight;
      this.inflight = null;
      cur.done = true;
      this.active.delete(cur.key);
      if (cur.timer) g.clearTimeout(cur.timer);
      cur.info.status = 'canceled';
      cur.info.finishedAt = Date.now();
      cur.info.elapsedMs = cur.info.startedAt ? cur.info.finishedAt - cur.info.startedAt : 0;
      cur.info.error = reason;
      this.publish(cur, true);
      cur.resolve({ kind: 'error', error: reason });
    }
    this.drainQueueAsFailed(reason, 'canceled');
    this.cache.clear();
    const w = this.worker;
    if (w) {
      this.worker = null;
      try { w.terminate(); } catch { /* ignore */ }
      this.hooks.budget?.released();
    }
    this.workerBroken = false;
  }

  dispose(): void {
    this.disposed = true;
    this.cancelAll('面板已关闭');
  }

  /** 只读任务快照：供面板/A/C 关联请求、源码版本、状态与耗时 */
  taskSnapshot(): { queued: AnalysisTaskInfo[]; inflight: AnalysisTaskInfo | null; recent: AnalysisTaskInfo[] } {
    return {
      queued: this.queue.map((p) => ({ ...p.info })),
      inflight: this.inflight ? { ...this.inflight.info } : null,
      recent: this.history.slice(-20),
    };
  }

  /** 只读观测：队列状态，供测试与进度显示使用 */
  /**
   * 打断正在分析的普通任务：结束当前 Worker（迟到的回复被忽略），任务回到队首（随后的优先任务排在它前面），重新分析时从头开始。
   * 正在分析的是优先任务时不打断
   */
  private preemptInflight(): void {
    // 还在等内存预算放行的普通任务：不等了（它留在队列里），让优先任务先来
    if (this.admitting && !this.admitting.priority) { this.admitting = null; this.hooks.budget?.cancel(); }
    const cur = this.inflight;
    if (!cur || cur.priority || cur.done) return;
    if (cur.timer) g.clearTimeout(cur.timer);
    cur.timer = 0;
    this.inflight = null;
    const w = this.worker;
    this.worker = null;
    try { w?.terminate(); } catch { /* ignore */ }
    cur.admitted = false;
    if (w) this.hooks.budget?.released();
    cur.info.status = 'queued';
    delete cur.info.startedAt;
    this.queue.unshift(cur);
    this.publish(cur);
  }

  /** 队列空了：过 idleMs 还空着就把 Worker 关掉（没给 idleMs 的不关） */
  private idleSoon(): void {
    const ms = this.hooks.idleMs;
    if (ms === undefined || !this.worker || this.idleTimer) return;
    this.idleTimer = g.setTimeout(() => {
      this.idleTimer = 0;
      if (this.disposed || this.inflight || this.admitting || this.queue.length > 0) return;
      const w = this.worker;
      if (!w) return;
      this.worker = null;
      try { w.terminate(); } catch { /* ignore */ }
      this.hooks.budget?.released();
    }, ms);
  }
  private clearIdle(): void {
    if (this.idleTimer) { g.clearTimeout(this.idleTimer); this.idleTimer = 0; }
  }

  /**
   * 内存预算要地方：Worker 闲着（没有正在分析的任务）就关掉，返回 true；正在分析返回 false。
   * 排着的任务不受影响，轮到时再开新的
   */
  dropIdleWorker(): boolean {
    if (this.inflight) return false;
    this.clearIdle();
    const w = this.worker;
    this.worker = null;
    try { w?.terminate(); } catch { /* ignore */ }
    return true;
  }

  /** 这个脚本正在 Worker 里分析 */
  isRunning(scriptId: string): boolean {
    return !!this.inflight && this.inflight.job.scriptId === scriptId;
  }

  /** 队列还能收几个普通任务 */
  room(): number {
    return Math.max(0, MAX_QUEUE - this.queue.length - (this.inflight ? 1 : 0));
  }

  stats(): { queued: number; inflight: boolean; cached: number; workerBroken: boolean } {
    return { queued: this.queue.length, inflight: this.inflight !== null, cached: this.cache.size, workerBroken: this.workerBroken };
  }
}
