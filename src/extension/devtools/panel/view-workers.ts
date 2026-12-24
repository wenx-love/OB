/**
 * 还原视图的 Worker 池
 */
import type { RestoredView } from '../../../core/restored-view.js';
import type { ViewGain } from '../../../core/view-gain.js';
import { panelBudget, estimateBytes, VIEW_BYTES_PER_CHAR, type BudgetSlot } from '../worker-budget.js';
import type { Script } from './types.js';
import { allCaptures } from './decoder-list.js';
import { evalEvidenceByUrl, fieldObsByUrl, globalValuesByUrl, nameEvidenceByUrl, structuralByUrl } from './semantic-store.js';
import { constValuesByUrl } from './inline-values.js';

// ── 还原视图 Worker 池 ──
/**
 * 2026-12-05 用户：「选择一个加密字段…点击后显示正在生成…的还原视图…这里能不能快一点」。
 * 实测 mytokencap：点字段到列出写入位置 8.3 秒，其中 7 秒在等调用栈上 6 个脚本的还原视图——沙箱页只有一个线程，一个算完才算下一个
 * （0.4 + 1.8 + 1.6 + 0.7 + 3.3 + 0.5 秒），面板自己只忙 1.3 秒。
 * 这里开几个 Worker 同时算：同一个入口 buildRestoredViewFromParams、同样的参数，结果与沙箱页算的一样。
 * 只有「一次要好几个脚本的还原视图」的地方用它（字段溯源、返回内容找解密函数，见 ensureRestoredView）；点「还原」、断点自动应用仍走沙箱页。
 * Worker 不可用或出错时这一次改走沙箱页。闲置 VIEW_POOL_IDLE_MS 后关掉，不一直占着内存。
 *
 * 2026-12-05 qcc：调用栈上三个脚本 1.0、1.8、2.0 MB，三个 Worker 同时算，各占 400～870 MB 的 JS 堆，算完闲着的那 60 秒里也不放（实测闲着还占 551 + 808 MB）；
 * 加上面板别的线程，过了 Chrome 一个进程 4 GB 的上限，面板整个不再回应。所以：
 *  · 同时在算的脚本源码加起来不超过 VIEW_POOL_CHARS（只有一个在算时不管多大都算）；
 *  · 算过 VIEW_BIG_CHARS 以上脚本的 Worker 用完就关（它的堆整个还回去），下一个活开新的。
 */
const VIEW_POOL_MAX = Math.max(1, Math.min(6, (navigator.hardwareConcurrency || 4) - 1));
const VIEW_POOL_IDLE_MS = 60000;
const VIEW_JOB_TIMEOUT_MS = 300000;
// 实测一个 Worker 算的时候堆的最高点约是源码每个字符 450 字节（1.0 MB：420～590 MB；1.9 MB：810 MB；2.1 MB：870～900 MB）。
// 同时在算的按 1.9 GB 封顶：面板页面 0.3 GB、刷新后分析脚本的 Worker 0.5 GB、找写入位置的 Worker 0.2～0.6 GB 也在这 4 GB 里
const VIEW_POOL_CHARS = Math.floor(1900 * 1048576 / 450);
const VIEW_BIG_CHARS = 400_000;
interface ViewJob { params: unknown; chars: number; resolve: (v: RestoredView) => void; reject: (e: Error) => void }
interface ViewWorker { w: Worker; job: ViewJob | null; id: number; idleTimer: number | null; jobTimer: number | null; slot: BudgetSlot }
const viewWorkers: ViewWorker[] = [];
const viewJobs: ViewJob[] = [];
let viewPoolBroken = false;
let viewReqId = 0;
function dropViewWorker(vw: ViewWorker, why: string): void {
  const i = viewWorkers.indexOf(vw);
  if (i >= 0) viewWorkers.splice(i, 1);
  if (vw.idleTimer !== null) clearTimeout(vw.idleTimer);
  if (vw.jobTimer !== null) clearTimeout(vw.jobTimer);
  try { vw.w.terminate(); } catch { /* 已经结束 */ }
  panelBudget.close(vw.slot);
  const job = vw.job;
  vw.job = null;
  if (job) job.reject(new Error(why));
}
function pumpViewJobs(): void {
  while (viewJobs.length > 0) {
    // 正在算的加上这一个不超过上限的，排在最前面的那个；都超过就等有一个算完
    const busyChars = viewWorkers.reduce((n, x) => n + (x.job ? x.job.chars : 0), 0);
    const next = busyChars === 0 ? 0 : viewJobs.findIndex((x) => busyChars + x.chars <= VIEW_POOL_CHARS);
    if (next < 0) return;
    let vw = viewWorkers.find((x) => !x.job);
    if (!vw && viewWorkers.length < VIEW_POOL_MAX) {
      try {
        const w = new Worker(new URL('../../workers/decoder-analysis.worker.ts', import.meta.url), { type: 'module', name: 'ob-view' });
        const made: ViewWorker = { w, job: null, id: 0, idleTimer: null, jobTimer: null, slot: null as unknown as BudgetSlot };
        // 内存预算（worker-budget.ts）：别的活放不下时，闲着的这个 Worker 关掉让出内存
        made.slot = panelBudget.open('还原视图的 Worker', () => { if (made.job) return false; dropViewWorker(made, '让出内存'); return true; });
        w.onmessage = (ev: MessageEvent) => {
          const d = ev.data;
          const job = made.job;
          if (!job || d?.id !== made.id) return;
          made.job = null;
          if (made.jobTimer !== null) { clearTimeout(made.jobTimer); made.jobTimer = null; }
          panelBudget.end(made.slot);
          if (d.ok && d.result) job.resolve(d.result as RestoredView);
          else job.reject(new Error(String(d.error ?? 'Worker 没有返回结果')));
          // 算过大脚本的：堆里留着几百 MB，关掉才还回去
          if (job.chars >= VIEW_BIG_CHARS) dropViewWorker(made, '用完');
          else made.idleTimer = window.setTimeout(() => { if (!made.job) dropViewWorker(made, '闲置'); }, VIEW_POOL_IDLE_MS);
          pumpViewJobs();
        };
        w.onerror = (e: ErrorEvent) => { dropViewWorker(made, 'Worker 出错：' + String(e?.message ?? '未知错误')); pumpViewJobs(); };
        viewWorkers.push(made);
        vw = made;
      } catch {
        // 一个 Worker 都开不了：以后都走沙箱页
        if (viewWorkers.length === 0) viewPoolBroken = true;
      }
    }
    if (viewPoolBroken) { for (const j of viewJobs.splice(0)) j.reject(new Error('还原视图 Worker 不可用')); return; }
    if (!vw) return; // 都在忙：有一个做完会再来
    const job = viewJobs.splice(next, 1)[0];
    const worker = vw;
    if (worker.idleTimer !== null) { clearTimeout(worker.idleTimer); worker.idleTimer = null; }
    worker.job = job;
    worker.id = ++viewReqId;
    // 内存预算放行了才开始算，计时也从那时起。等的时候这个 Worker 被关掉（出错）就不会放行：这个活已经在 dropViewWorker 里交代了
    void panelBudget.begin(worker.slot, estimateBytes(job.chars, VIEW_BYTES_PER_CHAR)).then(() => {
      if (worker.job !== job) { panelBudget.end(worker.slot); return; }
      worker.jobTimer = window.setTimeout(() => { dropViewWorker(worker, '还原视图超时 (' + VIEW_JOB_TIMEOUT_MS / 1000 + 's)'); pumpViewJobs(); }, VIEW_JOB_TIMEOUT_MS);
      try { worker.w.postMessage({ id: worker.id, op: 'restore-view', params: job.params }); } catch (e: any) { dropViewWorker(worker, '向 Worker 发送失败：' + String(e?.message ?? e)); }
    });
  }
}
export function restoreViewInPool(params: unknown, chars: number): Promise<RestoredView> {
  if (viewPoolBroken || typeof Worker === 'undefined') return Promise.reject(new Error('还原视图 Worker 不可用'));
  return new Promise<RestoredView>((resolve, reject) => { viewJobs.push({ params, chars, resolve, reject }); pumpViewJobs(); });
}
/** 预先生成时失败过的脚本：不再自动重试（点字段时照常再试一次） */
export const viewPrefetchFailed = new WeakSet<Script>();
/**
 * 列出来可以点的一行（加密位置的调用栈、写入位置）：点了就要在还原后代码里定位，它的脚本的还原视图先在后台备好（warmView）
 * （2026-12-17 用户：「点加密位置的栈生成的还原代码……你看看速度能不能加快」）。绿色的那一行先做，别的最多再做 ROW_VIEW_MORE 个小一点的；
 * 太大的不先做（占内存，也占着别的活的时间），点了再生成
 */
export const ROW_VIEW_STRONG_CHARS = 3_000_000;
export const ROW_VIEW_CHARS = 800_000;
export const ROW_VIEW_MORE = 3;
export const rowViewWaiting = new Map<Script, boolean>();
/**
 * 这个脚本的还原视图里有没有原文里没有的值（运行时证据）：断点或沙箱读到的解码值、定值、页面全局变量、对象字段值、名字的证据、eval 里的值。
 * 有：混淆的名字要在还原视图里才看得到，字段溯源等它；返回等它的原因（写在进度那一行里），没有时返回空字符串。
 * 没有：还原视图只剩静态变换，对找这个字段有没有帮助在原文上就能看出来（core/view-gain.ts）。
 * 解码值按脚本地址对：只会多算（同地址的另一份脚本），多算的后果只是照旧生成还原视图
 */
export function viewEvidenceCheck(): (sc: Script) => string {
  const decoded = new Set<string>();
  for (const c of allCaptures()) decoded.add(c.scriptUrl);
  return (sc) => (decoded.has(sc.url) || evalEvidenceByUrl.get(sc.url)?.length ? '混淆的字段名要先解码'
    : constValuesByUrl.get(sc.url)?.size || globalValuesByUrl.get(sc.url)?.size || fieldObsByUrl.get(sc.url)?.size ? '断点读到的值要先代进去'
    : nameEvidenceByUrl.get(sc.url)?.size || structuralByUrl.get(sc.url)?.size ? '变量要先按断点的证据改名' : '');
}
/** 在原文上看出来的、要等还原视图的原因（进度那一行里写的） */
export const VIEW_GAIN_TEXT: Record<Exclude<ViewGain, null>, string> = {
  wrappers: '控制流平坦化的包装函数要先内联',
  dispatch: '控制流平坦化的调度表要先展开',
  split: '拆开的字符串要先拼回去',
  numbers: '写成算式的数字要先算出来',
  key: '字段名是几段拼出来的，要先化简',
  query: '字段名是几段拼出来的，要先化简',
  'wrapper-arg': '字段名经包装函数传进去，要先内联',
  many: '在原文上看不出来，要先化简',
  deep: '在原文上看不出来，要先化简',
  strings: '字符串表里的名字要先解码',
};
/** 在原文上看过的结果（脚本 + 字段）：还原视图对找这个字段有没有帮助。原文里的写入位置记在 writersBy 里 */
export const viewGainBy = new Map<string, ViewGain>();
