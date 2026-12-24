/**
 * 请求头、Cookie 是谁写的：顺着返回值往上找
 */
import { type WireField } from '../../../core/semantic-names.js';
import type { TraceFn, ComputedHeaderWrite, ValueAssign, ValueFlow } from '../../../core/crypto-calls.js';
import { type FnAt } from '../../../core/local-analysis.js';
import type { CallRecordRow, CallRecordFound, CallRecordHooked } from '../../debugger/types.js';
import type { Script, TraceSeed } from './types.js';
import { quoteShort } from './text.js';
import { session } from './session.js';
import { provHead, provLine, provLink } from './detail-lines.js';
import { localTry } from './local-worker.js';
import { runtimeOf } from './breakpoints.js';
import { codeKey, liveScriptId } from './decrypt-sites.js';
import { type FlowStep, HOOK_TEXT, type HookWrite, ONE_SCRIPT_MAX, callNameAt, chainKept, computedWritesBy, cryptoCalls, flowText, hookSeedOf, namesIn, pageHooks, recKey, rootOf } from './recording-store.js';
import { frameScriptOffset, hookPosOf } from './field-origin.js';
import { frameOfCall, scriptLabel } from './native-calls.js';
import { hookJump } from './code-links.js';

/**
 * 2026-12-16：进去时没停到、返回时才记的那一次（late），in 是返回那一刻的，它里面的调用都排在它前面，看着像是在它外面调用的：算出值的函数标到外面一层，
 * 加密过程少一层，加密位置也标到外面一层。它不会停在半路：紧挨在它前面、调用栈从这一次经过的都是它里面的，in 挪到最早的那一次前面
 */
export function settleIn(row: CallRecordRow): void {
  const at = row.frames[0]?.fn;
  let first: number | undefined;
  for (let i = cryptoCalls.length - 1; i >= 0; i--) {
    // 调用栈只留前 12 帧，留满了的看不出在不在里面：只往回看 5 秒
    const b = cryptoCalls[i], cut = b.frames.length >= 12;
    if (cut && row.time - b.time > 5000) break;
    // 这一次在 b 的调用栈里是第几帧：同一个函数，再往外每一层都停在同一处，层数也对得上（留满了的不比层数）
    const k = frameOfCall(b, row, 0), fn = b.frames[k]?.fn;
    const same = k >= 0 && (cut || b.frames.length - k === row.frames.length) && (!at || !fn || (at.lineNumber === fn.lineNumber && at.columnNumber === fn.columnNumber));
    // 第 0 帧：同一个函数从同一处调用的上一次（返回了，或者抛了异常），再往前的是那一次里面的
    if (same && k === 0) break;
    if (same) { if (b.in !== undefined && b.out !== undefined) first = Math.min(first ?? b.in, b.in); }
    // 不在它里面的：到头了
    else if (b.out !== undefined && !cut) break;
  }
  // 放在最早那一次和它前面那件事的中间（记录器给的 in、out 是整数）
  if (first !== undefined) { const before = Math.ceil(first) - 1; row.in = before + (first - before) / 2; }
}
async function valueChain(start: CallRecordFound[], alive: () => boolean): Promise<FlowStep[] | null> {
  const steps: FlowStep[] = [];
  if (!session.manualPanel) return steps;
  const mp = session.manualPanel;
  const ck = start.map((x) => x.scriptId + ':' + x.lineNumber + ':' + x.columnNumber).join('|');
  const kept = chainKept.get(ck);
  if (kept) return kept;
  const seen = new Set<string>();
  let level = start;
  for (let depth = 0; depth < 6 && level.length && steps.length < 8; depth++) {
    const next: CallRecordFound[] = [];
    for (const fd of level) {
      const k = fd.scriptId + ':' + fd.lineNumber + ':' + fd.columnNumber;
      if (seen.has(k) || steps.length >= 8) continue;
      seen.add(k);
      const at = frameScriptOffset(fd);
      if (!at || at.sc.source.length > ONE_SCRIPT_MAX) continue;
      const sc = at.sc;
      const what = '字段溯源：分析 ' + scriptLabel(sc) + ' 出错';
      const tf = ((await localTry<(TraceFn | null)[]>({ job: 'trace-fns', code: sc.source, at: [{ offset: at.offset, mode: 'loc' }] }, 'field', what)) ?? [null])[0];
      if (!alive()) return null;
      const vf = tf ? await localTry<ValueFlow | null>({ job: 'value-flow', code: sc.source, offset: at.offset }, 'field', what) : null;
      if (!alive()) return null;
      const fa = tf ? ((await localTry<(FnAt | null)[]>({ job: 'fn-ranges', code: sc.source, ranges: [{ start: tf.start, end: tf.end }] }, 'field', what)) ?? [null])[0] : null;
      if (!alive()) return null;
      if (!tf || !vf || !fa) continue;
      const own = new Set((await localTry<string[] | null>({ job: 'own-names', code: sc.source, offset: at.offset, mode: 'loc' }, 'field', what)) ?? []);
      if (!alive()) return null;
      // 它调用的函数、返回值来自的函数、交出去的调用里一起给的其它实参：一次在它的闭包里求完（它自己的变量求不到，不读同名的全局）
      const names = [...new Set([...vf.returns.map((x) => x.callee).filter((c): c is string => !!c), ...tf.callees])].filter((c) => !/^this\b/.test(c) && !own.has(rootOf(c))).slice(0, 16);
      const evals: { id: string; target: string; expression: string; names: string[]; want?: 'function' }[] = names.map((c, i) => ({ id: 'fn' + i, target: 'f', expression: c, names: namesIn(c), want: 'function' as const }));
      const passes = vf.passes.slice(0, 4).map((x) => ({ ...x, read: x.args.map((): string | undefined => undefined) }));
      passes.forEach((x, pi) => x.args.forEach((a, ai) => {
        if (ai === x.valueArg || ai > 3) return;
        const e = sc.source.slice(a.start, a.end);
        if (e.length > 80 || /^["'`\d]/.test(e) || /\bthis\b/.test(e) || namesIn(e).some((n) => own.has(n))) return;
        evals.push({ id: 'p' + pi + '_' + ai, target: 'f', expression: e, names: namesIn(e) });
      }));
      const r = evals.length ? await mp.closureEval({ url: sc.url, source: sc.source, scriptId: liveScriptId(sc) }, [{ key: 'f', start: fa.start, end: fa.end, arity: fa.arity, names: fa.names, deep: true }], evals) : null;
      if (!alive()) return null;
      const got = (id: string) => (r?.success ? r.results.find((y) => y.id === id) : undefined);
      const callees: CallRecordFound[] = [];
      names.forEach((c, i) => {
        const loc = got('fn' + i)?.functionLocation;
        if (!loc) return;
        const found: CallRecordFound = { expr: c, scriptId: loc.scriptId, lineNumber: loc.lineNumber, columnNumber: loc.columnNumber };
        callees.push(found);
        if (vf.returns.some((x) => x.callee === c)) next.push(found);
      });
      passes.forEach((x, pi) => x.args.forEach((_, ai) => { const v = got('p' + pi + '_' + ai); if (v?.ok && typeof v.value === 'string') x.read[ai] = v.value; }));
      const d = runtimeOf(sc);
      const leads = vf.returns.some((x) => x.callee && callees.some((c) => c.expr === x.callee));
      steps.push({ sc, at: at.offset, label: fd.expr, ...(d ? { key: recKey(sc, d, tf.bodyStart) } : {}), returns: vf.returns, passes, callees, ...(leads ? { leads: true as const } : {}) });
    }
    level = next;
  }
  if (chainKept.size >= 16) chainKept.delete(chainKept.keys().next().value as string);
  chainKept.set(ck, steps);
  return steps;
}
/** 页面换上去的 XMLHttpRequest 方法、fetch 里名字是运行时算出来的请求头写入，名字、值在闭包里读出来。null：用户已经点了别的 */
export async function hookHeaderWriters(alive: () => boolean, progress: (text: string) => void): Promise<HookWrite[] | null> {
  if (!session.manualPanel) return [];
  const hooks = await pageHooks();
  if (!alive()) return null;
  if (!hooks?.length) return [];
  const bySc = new Map<Script, { hook: CallRecordHooked; offset: number }[]>();
  for (const h of hooks) {
    const at = frameScriptOffset(h);
    if (!at || at.sc.source.length > ONE_SCRIPT_MAX) continue;
    const l = bySc.get(at.sc) ?? [];
    l.push({ hook: h, offset: at.offset });
    bySc.set(at.sc, l);
  }
  const out: HookWrite[] = [];
  for (const [sc, list] of bySc) {
    progress('正在看页面换上去的 ' + list.map((x) => HOOK_TEXT[x.hook.name] ?? x.hook.name).join('、') + '（' + scriptLabel(sc) + '）…');
    const ck = codeKey(sc, false, sc.source);
    let writes = computedWritesBy.get(ck);
    if (!writes) {
      writes = (await localTry<ComputedHeaderWrite[]>({ job: 'computed-writes', code: sc.source }, 'field', '字段溯源：分析 ' + scriptLabel(sc) + ' 出错')) ?? [];
      if (!alive()) return null;
      if (computedWritesBy.size >= 32) computedWritesBy.delete(computedWritesBy.keys().next().value as string);
      computedWritesBy.set(ck, writes);
    }
    if (!writes.length) continue;
    const fns = await localTry<(TraceFn | null)[]>({ job: 'trace-fns', code: sc.source, at: list.map((x) => ({ offset: x.offset, mode: 'loc' as const })) }, 'field', '字段溯源：分析 ' + scriptLabel(sc) + ' 出错');
    if (!alive()) return null;
    list.forEach((x, k) => {
      const fn = fns?.[k];
      if (!fn) return;
      for (const w of writes!) {
        if (w.start < fn.start || w.end > fn.end || !w.name || !w.value || out.some((o) => o.sc === sc && o.w.start === w.start)) continue;
        out.push({ sc, hook: x.hook, hookFn: fn, w, nameText: sc.source.slice(w.name.start, w.name.end), valueText: sc.source.slice(w.value.start, w.value.end), assigns: [], pre: [], chain: [] });
      }
    });
  }
  for (const x of out.slice(0, 4)) {
    const sc = x.sc;
    const what = '字段溯源：分析 ' + scriptLabel(sc) + ' 出错';
    // 写入所在的那一层函数（换上去的函数本身，或它里面的回调）：在它的闭包里求名字、值，和给值的那几处调用的函数
    const wfn = ((await localTry<(TraceFn | null)[]>({ job: 'trace-fns', code: sc.source, at: [{ offset: x.w.start, end: x.w.end, mode: 'write' }] }, 'field', what)) ?? [null])[0];
    if (!alive()) return null;
    if (!wfn) continue;
    if (/^[A-Za-z_$][\w$]*$/.test(x.valueText)) x.assigns = (await localTry<ValueAssign[] | null>({ job: 'value-assigns', code: sc.source, offset: x.w.value!.start }, 'field', what)) ?? [];
    if (!alive()) return null;
    const fa = ((await localTry<(FnAt | null)[]>({ job: 'fn-ranges', code: sc.source, ranges: [{ start: wfn.start, end: wfn.end }] }, 'field', what)) ?? [null])[0];
    if (!alive()) return null;
    if (!fa) continue;
    // 写入所在的函数自己的变量不在闭包里求：求到的是外面同名的那个（压缩过的代码里一个字母的名字到处重用）
    const own = new Set((await localTry<string[] | null>({ job: 'own-names', code: sc.source, offset: x.w.start, mode: 'in' }, 'field', what)) ?? []);
    if (!alive()) return null;
    const ownIn = (e: string): boolean => namesIn(e).some((n) => own.has(n));
    // 名字、值、给值的那几处调用的函数、它调用的别的函数（记录时加进来）：一次求完。闭包里没有的名字不求（不读同名的全局）
    const callees = [...new Set([...x.assigns.map((a) => a.callee).filter((c): c is string => !!c), ...wfn.callees])].filter((c) => !/^this\b/.test(c) && !own.has(rootOf(c))).slice(0, 12);
    const evals: { id: string; target: string; expression: string; names: string[]; want?: 'function' }[] = [];
    if (!/\bthis\b/.test(x.nameText) && !ownIn(x.nameText)) evals.push({ id: 'name', target: 'w', expression: x.nameText, names: namesIn(x.nameText) });
    if (!/\bthis\b/.test(x.valueText) && !ownIn(x.valueText)) evals.push({ id: 'value', target: 'w', expression: x.valueText, names: namesIn(x.valueText) });
    callees.forEach((c, i) => evals.push({ id: 'fn' + i, target: 'w', expression: c, names: namesIn(c), want: 'function' }));
    const r = await session.manualPanel.closureEval({ url: sc.url, source: sc.source, scriptId: liveScriptId(sc) }, [{ key: 'w', start: fa.start, end: fa.end, arity: fa.arity, names: fa.names, deep: true }], evals);
    if (!alive()) return null;
    if (!r?.success) continue;
    const got = (id: string) => r.results.find((y) => y.id === id);
    const nm = got('name'), vl = got('value');
    if (nm?.ok && typeof nm.value === 'string') x.name = nm.value;
    if (vl?.ok && typeof vl.value === 'string') x.value = vl.value;
    callees.forEach((c, i) => {
      const loc = got('fn' + i)?.functionLocation;
      if (!loc) return;
      const found: CallRecordFound = { expr: c, scriptId: loc.scriptId, lineNumber: loc.lineNumber, columnNumber: loc.columnNumber };
      x.pre.push(found);
      for (const a of x.assigns) if (a.callee === c) a.fn = found;
    });
    // 值是从哪几个函数一层层返回出来的（不用暂停）；第三处以后的写入不看
    const starts = x.assigns.map((a) => a.fn).filter((v): v is CallRecordFound => !!v);
    if (starts.length && out.indexOf(x) < 2) {
      const ch = await valueChain(starts, alive);
      if (!alive()) return null;
      x.chain = ch ?? [];
    }
  }
  return out;
}
/** 值一路返回出来的那几个函数写成几行（点一行定位到那个函数） */
function chainLines(x: HookWrite): HTMLElement[] {
  if (!x.chain.length) return [];
  const out: HTMLElement[] = [provLine('info', '这个值是从这几个函数一层层返回出来的（按源码和闭包里的值，没有暂停页面；点一行定位）：')];
  for (const st of x.chain) {
    out.push(provLink('info', st.label + '（' + scriptLabel(st.sc) + ' ' + hookPosOf(st.sc, st.at) + ' 开始）' + flowText(st), '在代码里定位 ' + st.label + ' 这个函数', () => hookJump(st.sc, st.at)));
  }
  return out;
}
/** 在换上去的函数里找到的写入位置写成几行；起点给记录加密调用。名字都读出来了、没有一个是这个字段的：null */
export function hookWriteLines(f: WireField, list: HookWrite[]): { lines: HTMLElement[]; seeds: TraceSeed[] } | null {
  const lc = f.field.toLowerCase();
  const hit = list.filter((x) => x.name !== undefined && x.name.toLowerCase() === lc);
  const use = hit.length ? hit : list.filter((x) => x.name === undefined);
  if (!use.length) return null;
  const posOf = hookPosOf;
  const jump = hookJump;
  const lines: HTMLElement[] = [];
  for (const x of use.slice(0, 3)) {
    const label = HOOK_TEXT[x.hook.name] ?? x.hook.name;
    const call = x.sc.source.slice(x.w.start, Math.min(x.w.end, x.w.start + 100));
    // 位置和 V8 停下的位置一样写：调用写在方法名上（a.setRequestHeader(…) 的 setRequestHeader），函数写它的定义位置（[[FunctionLocation]]）
    const writeAt = callNameAt(x.sc.source, x.w.start, x.w.end);
    const hookAt = frameScriptOffset(x.hook);
    const fnAt = hookAt && hookAt.sc === x.sc ? hookAt.offset : x.hookFn.start;
    lines.push(provHead(hit.length ? 'ok' : 'info', '写入位置', hit.length ? scriptLabel(x.sc) + ' ' + posOf(x.sc, writeAt) + ' · 页面换上去的 ' + label : '不确定'));
    const said = hit.length
      ? x.nameText + ' 读出来是 "' + x.name + '"' + (x.value === undefined ? '' : '，' + x.valueText + (x.value === f.value ? ' 读出来就是这次请求里的值' : ' 现在是 ' + quoteShort(x.value) + '（页面之后又发过请求，换成了新的值）'))
      : '名字是运行时算出来的，没读出来';
    lines.push(provLink(hit.length ? 'ok' : 'info', '页面把 ' + label + ' 换成了 ' + scriptLabel(x.sc) + ' 里的函数（' + posOf(x.sc, fnAt) + ' 开始）：它在 ' + call + ' 设请求头，' + said,
      '在代码里定位这一行', () => jump(x.sc, writeAt)));
    if (/\.open$/.test(label)) lines.push(provLine('info', label + ' 在 send 之前就返回了，所以发这次请求那一刻的调用栈上没有这个函数'));
    if (x.assigns.length) {
      lines.push(provLine('info', x.valueText + ' 在' + (x.assigns.length > 1 ? '这 ' + x.assigns.length + ' 处' : '这一处') + '得到值（点一行定位）：'));
      for (const a of x.assigns) {
        const at = a.fn ? frameScriptOffset(a.fn) : null;
        lines.push(provLink('info', a.text + (a.callee && at ? '：' + a.callee + ' 是 ' + scriptLabel(at.sc) + ' ' + posOf(at.sc, at.offset) + ' 开始的函数' : ''),
          at ? '在代码里定位 ' + a.callee + ' 这个函数' : '在代码里定位这一处', () => (at ? jump(at.sc, at.offset) : jump(x.sc, a.start))));
      }
    }
    lines.push(...chainLines(x));
  }
  return { lines, seeds: use.slice(0, 4).map(hookSeedOf) };
}
/**
 * 2026-12-06 同花顺：Cookie（v）的名字也是运行时算出来的，源码里按名字找不到。值一路返回出来的函数里有把这个值交出去、一起给的名字读出来就是这个 Cookie 的：
 * 那一处就是写它的调用（W 里 Wn.setCookie(On, r, …)，On 读出来是 "v"）。没有：null
 */
export function hookCookieLines(f: WireField, list: HookWrite[]): { lines: HTMLElement[]; seeds: TraceSeed[] } | null {
  for (const x of list) {
    for (const st of x.chain) {
      for (const ps of st.passes) {
        const ni = ps.read.findIndex((v, i) => i !== ps.valueArg && v === f.field);
        if (ni < 0) continue;
        const label = HOOK_TEXT[x.hook.name] ?? x.hook.name;
        const at = callNameAt(st.sc.source, ps.start, ps.end);
        const nameText = st.sc.source.slice(ps.args[ni].start, ps.args[ni].end);
        const valText = st.sc.source.slice(ps.args[ps.valueArg].start, ps.args[ps.valueArg].end);
        const lines: HTMLElement[] = [provHead('ok', '写入位置', scriptLabel(st.sc) + ' ' + hookPosOf(st.sc, at) + ' · ' + st.label)];
        lines.push(provLink('ok', st.label + ' 在 ' + ps.text + ' 把它要返回的值 ' + valText + ' 和名字一起交出去：' + nameText + ' 读出来是 "' + f.field + '"',
          '在代码里定位这一行', () => hookJump(st.sc, at)));
        const from = x.assigns.filter((a) => a.callee).map((a) => a.text).join('、');
        lines.push(provLine('info', '页面把 ' + label + ' 换成了 ' + scriptLabel(x.sc) + ' 里的函数，每次发请求前在那里算这个值（' + (from || x.valueText) + '）'
          + (x.name ? '，同一个值也设成了请求头 ' + x.name : '') + '：这个 Cookie 是在发每个请求之前写的'));
        lines.push(...chainLines(x));
        return { lines, seeds: [hookSeedOf(x)] };
      }
    }
  }
  return null;
}
