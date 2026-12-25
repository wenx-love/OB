/**
 * 「复现代码」切出的代码和页面核对（2026-12-25 用户，mashangpa 第 8 题的 OOOoOo：「我重新记录加密调用还是显示这句话」）。
 * 断点停在调用之前、V8 又不让只读调用的，这次的结果页面还没有算出来。切出的代码对不对，不必等同样的输入：页面哪一次调用它都能拿来比。
 *   - 「记录加密调用」记到过它的，拿那几次的输入算一遍（core/repro-code.ts 的 recordedCases）；
 *   - 没有的，用户点「继续运行并核对」，让页面继续，读它下一次被调用的参数和返回值（debugger/watch-call.ts）
 */
import { pageJsonExpression } from '../../../core/function-export.js';
import { recordedCases, sameAsRecorded, type PageCase } from '../../../core/repro-code.js';
import type { TraceFn } from '../../../core/crypto-calls.js';
import type { ExportStatic } from '../../../core/local-analysis.js';
import { inspectedTabId } from './dom.js';
import { session } from './session.js';
import { discoveredScripts } from './script-store.js';
import { localTry } from './local-worker.js';
import type { FnLoc } from './selection.js';
import { frameScriptOffset } from './field-origin.js';
import { cdpPosOf } from './breakpoints.js';
import { callRec, cryptoCalls, recKey, recKeyTo, recPoints } from './recording-store.js';
import { WATCH_TIMEOUT_MS } from '../manual-panel.js';

/** 页面调用过它的一次。page：页面返回的（写给人看的） */
export interface CheckCase { args: string; same(out: string | null): boolean; page: string }
export const fromRecords = (cases: PageCase[]): CheckCase[] => cases.map((c) => ({ args: c.args, same: (out) => sameAsRecorded(out, c.ret), page: c.ret.s !== undefined ? JSON.stringify(c.ret.s) : c.ret.h! }));

type SandboxRun = { ok: boolean; value?: string | null; error?: string };
export type Checked = { status: 'same' } | { status: 'varies' } | { status: 'differs'; page: string; out: string } | { status: 'failed'; why: string };
/** 切出的代码用这几次的输入算，和页面返回的比。run：在沙箱里依次算几组输入 */
export async function checkCases(run: (args: string[]) => Promise<SandboxRun[] | null>, cases: CheckCase[]): Promise<Checked> {
  const args = cases.map((c) => c.args), got = await run(args);
  if (!got) return { status: 'failed', why: '沙箱没有返回结果' };
  const bad = cases.findIndex((c, i) => !got[i]?.ok || !c.same(got[i].value ?? null));
  if (bad < 0) return { status: 'same' };
  if (!got[bad]?.ok) return { status: 'failed', why: String(got[bad]?.error ?? '').slice(0, 200) };
  // 同样的输入再算一次，自己就不一样的（带随机数）不说成不一致
  const again = await run(args), out = String(got[bad].value ?? 'undefined');
  return again?.[bad]?.ok && String(again[bad].value ?? 'undefined') !== out ? { status: 'varies' } : { status: 'differs', page: cases[bad].page, out };
}

/** json：页面这次返回的（JSON 文字），记录里只有文字的没有 */
export type NextCall = { call: CheckCase; json: string | null } | { why: string };
/** 让页面继续，等它下一次调用这个函数。want：只要参数和它一样的那一次；null 哪一次都行 */
export async function nextCall(fn: FnLoc, want: string | null, alive: () => boolean): Promise<NextCall> {
  const at = frameScriptOffset(fn), d = discoveredScripts.get(fn.scriptId), mp = session.manualPanel;
  if (!at || !d || !mp) return { why: '找不到页面里的这个函数了' };
  const { sc, offset } = at, src = sc.source;
  const tf = (await localTry<(TraceFn | null)[]>({ job: 'trace-fns', code: src, at: [{ offset, mode: 'loc' }] }, 'field', '复现代码：看函数的位置出错'))?.[0];
  const st = tf && alive() ? await localTry<ExportStatic>({ job: 'export-static', code: src, start: tf.start, end: tf.end }, 'field', '复现代码：看函数的参数出错') : null;
  const start = tf && cdpPosOf(sc, tf.bodyStart, d), end = tf && cdpPosOf(sc, tf.end, d);
  if (!tf || !start || !end) return { why: '找不到页面里的这个函数了' };
  if (!st?.fn?.argsExpr) return { why: '它的参数不是简单的名字，读不了' };
  const point = callRec.active ? recPoints[recKeyTo.get(recKey(sc, d, tf.bodyStart)) ?? -1] : undefined;
  if (point?.ok && !point.muted) return recordedNext(fn, want, src, offset, alive);
  const r = await mp.watchCall({ scriptId: fn.scriptId, fn: { lineNumber: fn.lineNumber, columnNumber: fn.columnNumber }, start, end, bare: !(src[tf.bodyStart] === '{' && src[tf.end - 1] === '}'), args: pageJsonExpression(st.fn.argsExpr), want });
  if (r.status === 'called') return { call: { args: r.args, same: (out) => (out ?? 'undefined') === r.json, page: r.json }, json: r.json };
  return { why: r.status === 'timeout' ? '页面运行了 ' + WATCH_TIMEOUT_MS / 1000 + ' 秒，没有' + (want === null ? '' : '用断点时的输入') + '调用这个函数。让页面再调用它一次（例如翻页、重新搜索）再点' : r.reason };
}
/** 正在记录它的（同一处放不下两个断点）：等记录里来新的一次 */
async function recordedNext(fn: FnLoc, want: string | null, code: string, offset: number, alive: () => boolean): Promise<NextCall> {
  const params = (await localTry<(string[] | null)[]>({ job: 'fn-params', code, offsets: [offset] }, 'field', '复现代码：看函数的参数出错'))?.[0] ?? null;
  const before = new Set(cryptoCalls);
  if (session.rtIsPaused) session.rtPort?.postMessage({ type: 'debugger-resume', tabId: inspectedTabId });
  for (let ran = 0; ran < WATCH_TIMEOUT_MS && alive(); ) {
    await new Promise((r) => setTimeout(r, 200));
    // 停在别的断点上的时间不算
    if (!session.rtIsPaused) ran += 200;
    const c = recordedCases(cryptoCalls.filter((x) => !before.has(x)), fn, params).find((x) => want === null || x.args === want);
    if (c) return { call: fromRecords([c])[0], json: null };
  }
  return { why: '「记录加密调用」没有把它的输入和返回值都记下来，先停止记录再点' };
}
