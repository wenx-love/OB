/**
 * 面板这个进程里的内存预算（2026-12-07）。
 *
 * DevTools 面板页面和它开的每个 Worker 在同一个 Chrome 进程里，所有线程的 JS 堆合用 4 GB。加起来到了上限，哪个线程都分不到内存，
 * 面板整个不再回应——看上去是卡死，不是报内存不足。实测一个 4.7 MB 脚本的页面，点一个加密字段：
 * 分析脚本的 Worker 871 MB、不下断点解码的 Worker 1063～1628 MB、找写入位置的 Worker 1109～1760 MB、核对加密方式的 Worker 974～1114 MB，
 * 各自都不算过分，叠在一起三次最高 3.3、3.6、3.5 GB；各线程回收之后真正留着的一共只有 0.44 GB。
 * 其中分析脚本的那个早就算完了，870 MB 的垃圾在它闲着的时候一直没回收（别的线程缺内存不会让它去回收）。脚本再大一点、叠得再巧一点就过 4 GB。
 *
 * 这里不认哪个网站、哪种活，只按「这个 Worker 估计占多少」记账：
 *   - 每个开 Worker 的地方登记一个位置（slot）。一个活开始前报它估计占多少（按源码大小算，见 estimateBytes），放行了才真的开始；
 *     Worker 做过的最大的活占的那么多一直算在它头上，直到它被关掉——算完留下的垃圾不一定回收，关掉才确实还回去；
 *   - 所有位置加起来不超过 limit。放不下：先关闲着的 Worker（占得多的先关；它的主人下一个活来了再开新的），还放不下就等别的活做完；
 *   - 一个活自己就比 limit 大：等别的都不在算、闲着的都关掉了，它单独算；
 *   - 接着做的活先做：一个 Worker 的下一个活已经排着、而且不比它做过的大（不多占内存），就先让它做，别的活要地方时不关它——
 *     关了它，下一个活又得把同一个脚本重新解析一遍（实测两个 Worker 轮流分析同一个 4.7 MB 的脚本，互相挤掉，核对的那一步从 9 秒变成 19 秒）；
 *   - 闲着的 Worker 也可以自己说「过会儿」（它正在一连串活的中间，下一步还没排上）。
 *     这两种情况，要地方的那个活都只等 graceMs，到点还没让出来就强制关；等的时候排在后面的照常放行。
 * 别的情况先来的先开始：排在前面的没放行，后面的不插队。
 */
export interface BudgetSlot {
  /** 给日志看的名字（analysis、field、view……） */
  readonly label: string;
  /** 算在这个位置头上的字节数：它的 Worker 做过的最大的活的估计值；Worker 关掉后归零 */
  held: number;
  /** 正在算（已经放行、还没做完） */
  busy: boolean;
}

/**
 * 关掉闲着的 Worker：关了返回 true；现在关不得（有活在手上）返回 false；
 * 'later'：正在一连串活的中间，最好先别关——force 为 true 时不能再说 'later'
 */
export type DropIdle = (force: boolean) => boolean | 'later';

interface Waiter { slot: BudgetSlot; bytes: number; start: () => void; /** 第一次被「过会儿」挡住的时间 */ since?: number }

export class WorkerBudget {
  private slots = new Map<BudgetSlot, { drop: DropIdle; last: boolean }>();
  private waiters: Waiter[] = [];
  private pumping = false;
  private again = false;
  private wakeTimer: ReturnType<typeof setTimeout> | null = null;

  /** limit：所有 Worker 加起来最多算多少字节；log：关了哪个闲着的 Worker（可以不给）；graceMs：闲着的说「过会儿」时最多等多久 */
  constructor(private readonly limit: number, private readonly log: (text: string) => void = () => undefined, private readonly graceMs = 0) {}

  /**
   * 登记一个位置。dropIdle：这个位置的 Worker 闲着（没有放行了还没做完的活）时把它关掉，关了返回 true；现在关不得返回 false。
   * 位置一直在：Worker 关掉之后，下一个活放行时它的主人再开新的。
   * last：重开的代价大的（里面留着接下来要用的解析结果），别的闲着的都关了还不够才关它
   */
  open(label: string, dropIdle: DropIdle, opts: { last?: boolean } = {}): BudgetSlot {
    const slot: BudgetSlot = { label, held: 0, busy: false };
    this.slots.set(slot, { drop: dropIdle, last: opts.last === true });
    return slot;
  }

  /** 这个位置不用了（它的 Worker 已经关掉、不会再开）：还在等的活也不再放行 */
  close(slot: BudgetSlot | null | undefined): void {
    if (!slot || !this.slots.delete(slot)) return;
    slot.held = 0;
    slot.busy = false;
    this.waiters = this.waiters.filter((w) => w.slot !== slot);
    this.pump();
  }

  /** 这个位置的 Worker 被它的主人关掉了（闲置到点、出错、用户取消）：占的还回去，正在算的也算结束 */
  released(slot: BudgetSlot | null | undefined): void {
    if (!slot || !this.slots.has(slot)) return;
    slot.held = 0;
    slot.busy = false;
    this.pump();
  }

  /**
   * 这个位置要开始一个估计占 bytes 的活：放行了才 resolve，做完（成功、出错、超时）调用 end。
   * 位置已经 close 的永远不 resolve（主人不会再用它）
   */
  begin(slot: BudgetSlot, bytes: number): Promise<void> {
    return new Promise<void>((resolve) => {
      if (!this.slots.has(slot)) return;
      this.waiters.push({ slot, bytes: Math.max(0, bytes), start: resolve });
      this.pump();
    });
  }

  /** 这个活做完了。Worker 还开着，它占的继续算在这个位置头上 */
  end(slot: BudgetSlot | null | undefined): void {
    if (!slot || !this.slots.has(slot)) return;
    slot.busy = false;
    this.pump();
  }

  /**
   * 这个活做完了，但等这一轮事件和它引出的微任务跑完再算数：主人拿到结果后马上接着要做的下一个活，这时已经排上了，
   * 别的活要地方时看得见它（见「接着做的活先做」）。不用定时器：面板不在前台时定时器会被拖到一秒一次
   */
  endSoon(slot: BudgetSlot | null | undefined): void {
    if (!slot || !this.slots.has(slot)) return;
    defer(() => this.end(slot));
  }

  /** 这个位置上还没放行的活不做了（用户取消）：从队里去掉。返回去掉了几个 */
  cancel(slot: BudgetSlot | null | undefined): number {
    const before = this.waiters.length;
    this.waiters = this.waiters.filter((w) => w.slot !== slot);
    if (this.waiters.length !== before) this.pump();
    return before - this.waiters.length;
  }

  /** 有闲着的 Worker 现在肯让出来了（它那一连串活做完了）：再看一遍等着的活 */
  poke(): void { this.pump(); }

  /** 现在一共算了多少字节 */
  total(): number {
    let n = 0;
    for (const s of this.slots.keys()) n += s.held;
    return n;
  }

  /** 还没放行的活有几个 */
  waiting(): number { return this.waiters.length; }

  private pump(): void {
    // dropIdle 里主人会调 released / close，又会进到这里：收成一个循环，不在遍历的时候改队列
    if (this.pumping) { this.again = true; return; }
    this.pumping = true;
    try {
      do {
        this.again = false;
        for (let i = 0; i < this.waiters.length; ) {
          const w = this.waiters[i];
          // 同一个位置的上一个活还没做完：它做完再轮到这一个，不挡排在后面的
          if (w.slot.busy) { i++; continue; }
          const ok = this.admit(w);
          // 只是在等说「过会儿」的 Worker：排在后面的照常看（那个 Worker 自己的下一步可能就排在后面）
          if (ok === 'later') { i++; continue; }
          // 放不下：它和排在它后面的都等（先来的先开始）
          if (!ok) break;
          this.waiters.splice(i, 1);
          w.slot.busy = true;
          w.slot.held = Math.max(w.slot.held, w.bytes);
          w.start();
        }
      } while (this.again);
    } finally { this.pumping = false; }
  }

  /** ms 之后再看一遍等着的活（等「过会儿」的到点） */
  private wake(ms: number): void {
    if (this.wakeTimer !== null) clearTimeout(this.wakeTimer);
    this.wakeTimer = setTimeout(() => { this.wakeTimer = null; this.pump(); }, Math.max(0, ms));
  }

  /**
   * 放不放得下；放不下、关掉闲着的就够（或者别的都不在算）时，关闲着的：重开代价小的在前，占得多的在前，够了就停。
   * 'later'：只差说「过会儿」的 Worker 没让出来，等它（到点强制关）
   */
  private admit(w: Waiter): boolean | 'later' {
    const mine = Math.max(w.slot.held, w.bytes);
    let busyHeld = 0, busyOthers = 0, idleHeld = 0;
    for (const s of this.slots.keys()) {
      if (s === w.slot) continue;
      if (s.busy) { busyHeld += s.held; busyOthers++; } else idleHeld += s.held;
    }
    if (busyHeld + idleHeld + mine <= this.limit) return true;
    // 闲着的全关掉也放不下，别的还有在算的：等它们做完（闲着的先不关，等的时候还可能用得上）
    if (busyHeld + mine > this.limit && busyOthers > 0) return false;
    const idle = [...this.slots].filter(([s]) => s !== w.slot && !s.busy && s.held > 0)
      .sort((x, y) => Number(x[1].last) - Number(y[1].last) || y[0].held - x[0].held);
    const force = w.since !== undefined && Date.now() - w.since >= this.graceMs;
    let others = busyHeld + idleHeld;
    let later = false;
    for (const [s, o] of idle) {
      if (others + mine <= this.limit) break;
      // 它的下一个活已经排着、不比它做过的大：先让它接着做（不多占内存），这一个等
      if (!force && this.waiters.some((x) => x.slot === s && x.bytes <= s.held)) { later = true; continue; }
      // 主人关 Worker 时自己可能就调了 released / close（占的已经归零）：先记下它占多少
      const was = s.held;
      let dropped: boolean | 'later' = false;
      try { dropped = o.drop(force); } catch { dropped = false; }
      if (dropped === 'later' && !force) { later = true; continue; }
      if (dropped !== true) continue;
      this.log('内存预算：' + w.slot.label + ' 要开始一个估计占 ' + mb(w.bytes) + ' MB 的活，先关掉闲着的 ' + s.label + '（' + mb(was) + ' MB）');
      others -= was;
      s.held = 0;
    }
    if (others + mine <= this.limit) return true;
    // 有说「过会儿」的：等它让出来，最多等 graceMs，到点再来时强制关
    if (later) {
      if (w.since === undefined) w.since = Date.now();
      this.wake(w.since + this.graceMs - Date.now());
      return 'later';
    }
    // 还放不下（有关不得的，或者这个活自己就比上限大）：别的都不在算时单独算；否则等
    return busyOthers === 0;
  }
}

const mb = (n: number): number => Math.round(n / 1048576);

/** 这一轮事件（和它的微任务）跑完之后执行。用 MessageChannel，不用定时器 */
let deferPort: { post: () => void; queue: (() => void)[] } | null = null;
function defer(fn: () => void): void {
  if (typeof MessageChannel !== 'function') { setTimeout(fn, 0); return; }
  if (!deferPort) {
    const ch = new MessageChannel();
    const queue: (() => void)[] = [];
    ch.port1.onmessage = () => { const next = queue.shift(); if (next) next(); };
    // Node 里（测试）不让这个端口拦着进程退出
    (ch.port1 as unknown as { unref?: () => void }).unref?.();
    deferPort = { post: () => ch.port2.postMessage(0), queue };
  }
  deferPort.queue.push(fn);
  deferPort.post();
}

/**
 * 面板这个进程里所有 Worker 加起来的上限：4 GB 里留出面板页面自己（0.1～0.3 GB）、没登记的零碎和估计不准的余量。
 * 一个 4.7 MB 的脚本，分析、解码规划、找写入位置、生成还原视图各估 1.2～2.2 GB：一次只放行一个；1～2 MB 的脚本能两三个一起算
 */
export const PANEL_WORKER_LIMIT = 2500 * 1048576;
/** 每个字符最高占多少字节（实测的高峰除以源码字符数，取整偏大）：分析脚本、找写入位置等本地分析、还原视图、不下断点解码的规划和验证 */
export const ANALYSIS_BYTES_PER_CHAR = 250;
export const LOCAL_BYTES_PER_CHAR = 400;
export const VIEW_BYTES_PER_CHAR = 450;
export const PLAN_BYTES_PER_CHAR = 400;
/** 闲着的 Worker 说「过会儿」时，要地方的活最多等它多久 */
export const PANEL_GRACE_MS = 20000;

let budgetLog: (text: string) => void = () => undefined;
/** 面板里各处共用的那一个预算 */
export const panelBudget = new WorkerBudget(PANEL_WORKER_LIMIT, (text) => budgetLog(text), PANEL_GRACE_MS);
/** 关了哪个闲着的 Worker 写到哪里（面板的日志） */
export function setBudgetLog(fn: (text: string) => void): void { budgetLog = fn; }

/**
 * 一个活估计占多少字节：按它要解析的源码有多少个字符。perChar 是实测的每个字符最高占的字节数
 * （语法树是源码的 50～110 倍，遍历时 Babel 的路径、作用域再占两倍）；不带源码的活（重算摘要、试密钥）按 floor 算
 */
export function estimateBytes(chars: number, perChar: number, floor = 48 * 1048576): number {
  return Math.max(floor, Math.round(chars * perChar));
}

/** 一个消息里带的源码一共多少个字符：code / source 字段，script、params 里的，和 scripts、sources 数组里每一项的 */
export function sourceChars(job: unknown): number {
  let n = 0;
  const one = (o: any): void => {
    if (!o || typeof o !== 'object') return;
    for (const k of ['code', 'source']) if (typeof o[k] === 'string') n += o[k].length;
  };
  const all = (j: any): void => {
    if (!j || typeof j !== 'object') return;
    one(j);
    one(j.script);
    for (const k of ['scripts', 'sources']) if (Array.isArray(j[k])) for (const x of j[k]) one(x);
  };
  all(job);
  all((job as any)?.params);
  return n;
}
