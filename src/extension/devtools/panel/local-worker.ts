/**
 * 重的纯计算交给 Worker：排队、超时、取消
 */
import { runLocalJob, type LocalJob, type SitesResult } from '../../../core/local-analysis.js';
import { panelBudget, estimateBytes, sourceChars, LOCAL_BYTES_PER_CHAR, type BudgetSlot } from '../worker-budget.js';
import type { Script } from './types.js';
import { shortUrl } from './text.js';
import { rtLog } from './log.js';

export type LocalOwner = 'resp' | 'field' | 'rec' | 'scan' | 'ahead';
interface LocalPending { id: number; job: LocalJob; resolve: (v: any) => void; reject: (e: Error) => void }
/** admitted：正在算的这个活内存预算已经放行（发给了 Worker）；running 有了、admitted 还没有，就是在等放行 */
interface LocalLane { queue: LocalPending[]; running: LocalPending | null; worker: Worker | null; jobTimer: number | null; idleTimer: number | null; owner: LocalOwner; slot: BudgetSlot; admitted: boolean }
const LANE_LABEL: Record<LocalOwner, string> = { resp: '分析返回内容的 Worker', field: '分析加密字段的 Worker', rec: '分析记录到的加密调用的 Worker', scan: '记录前分析脚本的 Worker', ahead: '同时搜算法步骤的 Worker' };
const newLane = (owner: LocalOwner): LocalLane => {
  const lane: LocalLane = { queue: [], running: null, worker: null, jobTimer: null, idleTimer: null, owner, slot: null as unknown as BudgetSlot, admitted: false };
  // 内存预算（worker-budget.ts）：别的活放不下时，没有正在算的活的这个 Worker 关掉让出内存（里面留着的语法树下次重新解析）
  lane.slot = panelBudget.open(LANE_LABEL[owner], () => { if (lane.admitted) return false; stopLocalWorker(lane); return true; });
  return lane;
};
export const localLanes: Record<LocalOwner, LocalLane> = { resp: newLane('resp'), field: newLane('field'), rec: newLane('rec'), scan: newLane('scan'), ahead: newLane('ahead') };
/** Worker 开不了（一个活都没做成就出错）：以后在面板的主线程上算，结果一样，只是算的时候界面会卡 */
let localWorkerBroken = false;
let localWorkerAnswered = false;
let localJobId = 0;
const LOCAL_JOB_TIMEOUT_MS = 30_000;
const LOCAL_IDLE_MS = 120_000;
export const LOCAL_CANCELLED = '已取消';
export function stopLocalWorker(lane: LocalLane): void {
  if (lane.jobTimer !== null) { clearTimeout(lane.jobTimer); lane.jobTimer = null; }
  if (lane.idleTimer !== null) { clearTimeout(lane.idleTimer); lane.idleTimer = null; }
  if (lane.worker) { try { lane.worker.terminate(); } catch { /* 已经结束 */ } lane.worker = null; }
  lane.admitted = false;
  panelBudget.released(lane.slot);
}
function failLocalRunning(lane: LocalLane, why: string): void {
  const p = lane.running;
  lane.running = null;
  // 还在等内存预算放行的：不等了，Worker 留着（里面的语法树还用得上）；正在算的：连 Worker 一起停掉
  if (p && !lane.admitted) panelBudget.cancel(lane.slot);
  else stopLocalWorker(lane);
  if (p) p.reject(new Error(why));
}
function pumpLocalJobs(lane: LocalLane): void {
  if (lane.running || !lane.queue.length) return;
  const p = lane.queue.shift()!;
  lane.running = p;
  if (lane.idleTimer !== null) { clearTimeout(lane.idleTimer); lane.idleTimer = null; }
  // 2026-12-07 内存预算放行了才开始（worker-budget.ts）：面板和它的 Worker 合用 4 GB，几个 Worker 的大活叠在一起占满了面板就不回应。
  // 按这个活要解析的源码大小估计；不带源码的（重算摘要、试密钥）按下限算
  void panelBudget.begin(lane.slot, estimateBytes(sourceChars(p.job), LOCAL_BYTES_PER_CHAR)).then(() => {
    // 等的时候用户点了别的（这个活已经取消）：把放行还回去
    if (lane.running !== p) { panelBudget.end(lane.slot); return; }
    lane.admitted = true;
    startLocalJob(lane, p);
  });
}
/** 开始算一个已经放行的活 */
function startLocalJob(lane: LocalLane, p: LocalPending): void {
  if (!localWorkerBroken && !lane.worker) {
    try {
      const w = new Worker(new URL('../../workers/decoder-analysis.worker.ts', import.meta.url), { type: 'module', name: 'ob-local-' + lane.owner });
      w.onmessage = (ev: MessageEvent) => {
        const d = ev.data;
        const cur = lane.running;
        if (lane.worker !== w || !cur || d?.id !== cur.id) return;
        localWorkerAnswered = true;
        lane.running = null;
        lane.admitted = false;
        // 拿到结果的那段代码多半马上接着发下一个活：等它排上了再把放行还回去（endSoon），别的活要地方时不会把这个 Worker 白白关掉
        panelBudget.endSoon(lane.slot);
        if (lane.jobTimer !== null) { clearTimeout(lane.jobTimer); lane.jobTimer = null; }
        if (d.ok) cur.resolve(d.result);
        else cur.reject(new Error(String(d.error ?? 'Worker 没有返回结果')));
        // 闲了两分钟就关掉（里面留着几个脚本的语法树，占内存）
        if (!lane.queue.length) lane.idleTimer = window.setTimeout(() => { if (!lane.running && !lane.queue.length) stopLocalWorker(lane); }, LOCAL_IDLE_MS);
        pumpLocalJobs(lane);
      };
      w.onerror = (e: ErrorEvent) => {
        if (lane.worker !== w) return;
        const cur = lane.running;
        lane.running = null;
        stopLocalWorker(lane);
        if (!localWorkerAnswered) {
          localWorkerBroken = true;
          rtLog('warn', '本地分析的 Worker 开不了（' + String(e?.message ?? '未知错误') + '），改在面板的主线程上算');
          if (cur) lane.queue.unshift(cur);
        } else if (cur) cur.reject(new Error('Worker 出错：' + String(e?.message ?? '未知错误')));
        pumpLocalJobs(lane);
      };
      lane.worker = w;
    } catch { localWorkerBroken = true; }
  }
  if (localWorkerBroken || !lane.worker) {
    // 在主线程上算：先让出一次，进度的文字画得出来
    setTimeout(() => {
      if (lane.running !== p) return;
      lane.running = null;
      try { p.resolve(runLocalJob(p.job)); } catch (err: any) { p.reject(err instanceof Error ? err : new Error(String(err))); }
      lane.admitted = false;
      panelBudget.end(lane.slot);
      pumpLocalJobs(lane);
    }, 0);
    return;
  }
  lane.jobTimer = window.setTimeout(() => { failLocalRunning(lane, '超过 ' + LOCAL_JOB_TIMEOUT_MS / 1000 + ' 秒没算完'); pumpLocalJobs(lane); }, LOCAL_JOB_TIMEOUT_MS);
  try { lane.worker.postMessage({ id: p.id, op: 'local-analysis', params: p.job }); } catch (err: any) { failLocalRunning(lane, '向 Worker 发送失败：' + String(err?.message ?? err)); pumpLocalJobs(lane); }
}
export function localJob<T>(job: LocalJob, owner: LocalOwner): Promise<T> {
  const lane = localLanes[owner];
  return new Promise<T>((resolve, reject) => { lane.queue.push({ id: ++localJobId, job, resolve, reject }); pumpLocalJobs(lane); });
}
/** 做不成（出错、超时、被取消）时返回 null；不是被取消的把原因记在日志里 */
export async function localTry<T>(job: LocalJob, owner: LocalOwner, what: string): Promise<T | null> {
  try { return await localJob<T>(job, owner); } catch (err: any) {
    const m = String(err?.message ?? err);
    if (m !== LOCAL_CANCELLED) rtLog('warn', what + '：' + m);
    return null;
  }
}
/** 这一类的活不要了（用户点了别的请求、别的字段）：排着的去掉；正在算的连 Worker 一起停掉（同步的计算中途停不下来），下一个活来了再开 */
export function dropLocalJobs(owner: LocalOwner): void {
  const lane = localLanes[owner];
  for (const p of lane.queue.splice(0)) p.reject(new Error(LOCAL_CANCELLED));
  if (lane.running) failLocalRunning(lane, LOCAL_CANCELLED);
}
/** 每个脚本里找到的加密 / 解密调用和它们附近的字面量：同一个页面上连着点几个请求、几个字段，用的是同一批脚本，不重新找 */
export const sitesBy = new Map<string, SitesResult>();
/** 正在找的（同一份代码不找两遍） */
export const sitesRunning = new Map<string, Promise<SitesResult | null>>();
export interface SiteJob { sc: Script; restored: boolean; code: string; key: string; ck: string }
/** 一份代码里的加密 / 解密调用：找过的直接给，正在找的等它，没找过的在 owner 的 Worker 里找 */
export function sitesOf(j: SiteJob, kind: 'decrypt' | 'encrypt', owner: LocalOwner): Promise<SitesResult | null> {
  const hit = sitesBy.get(j.ck);
  if (hit) return Promise.resolve(hit);
  const on = sitesRunning.get(j.ck);
  if (on) return on;
  const run = localTry<SitesResult>({ job: 'sites', code: j.code, kind }, owner, '本地' + (kind === 'encrypt' ? '加密' : '解密') + '核对：分析 ' + shortUrl(j.sc.url) + ' 出错').then((got) => {
    sitesRunning.delete(j.ck);
    if (got) { if (sitesBy.size >= 24) sitesBy.delete(sitesBy.keys().next().value as string); sitesBy.set(j.ck, got); }
    return got;
  });
  sitesRunning.set(j.ck, run);
  return run;
}
/**
 * 按先后一个个找，没人找过、没人正在找的才找（2026-12-17 用户：「找找让用户等待的地方哪里可以变快」）：要看的脚本有好几个时，
 * 自己的 Worker 和记录前分析脚本的 Worker 各拿各的，用的地方（localDecrypt）照旧按先后取结果。ahead：放得下才做，不挤掉别的 Worker
 */
export const SITES_AHEAD_MAX = 10;
