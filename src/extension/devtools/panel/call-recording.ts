/**
 * 记录加密调用：开始、停止、往上追调用者
 */
import { type RecGone } from '../rec-gone.js';
import { cipherName, type SecretSource } from '../../../core/cipher-search.js';
import type { CallSearch, TraceFn } from '../../../core/crypto-calls.js';
import type { RecordScan } from '../../../core/local-analysis.js';
import { type CipherResult } from '../../../core/local-analysis.js';
import type { CallRecordRow, CallRecordFound, CallRecordClimbed, CallRecordPlan, CallRecordPoint, CallRecordWatch } from '../../debugger/types.js';
import type { ChainArm, Script, TraceSeed } from './types.js';
import { inspectedTabId } from './dom.js';
import { shortUrl } from './text.js';
import { rtLog } from './log.js';
import { session } from './session.js';
import { scripts } from './script-store.js';
import { unlistedScripts } from './decoder-list.js';
import { actionLink, provLine, whyUnsure } from './detail-lines.js';
import { type LocalOwner, localLanes, localTry, stopLocalWorker } from './local-worker.js';
import { cdpPosOf, runtimeOf } from './breakpoints.js';
import { CALL_POINTS_MAX, CRYPTO_CALLS_MAX, type CallRecordEvent, EVAL_PLAN_MAX, NATIVE_CALLS_MAX, ONE_SCRIPT_MAX, PRIM_CALLS_MAX, SHAPE_PER_SCRIPT, SHAPE_POINTS_MAX, TRACE_DEPTH_MAX, TRACE_POINTS_MAX, addWasmMem, askedFns, callRec, cryptoCalls, inRequests, moveBack, nativeCalls, nativeSeedAsked, pauseNotice, pauseWhyText, pointWhere, primCalls, recAdds, recChannel, recKey, recKeyTo, recPoints, restoreRecordingDispatch, scanBy, scanForRecord, scanWants, stopCallRecording, tracedPoint } from './recording-store.js';
import { frameScriptOffset, modifiedFindings } from './field-origin.js';
import { recentRequestValues, requests } from './requests.js';
import { listFrameScripts } from './page-scripts.js';
import { WATCH_TEXT, scriptLabel, watchText, watchesFor } from './native-calls.js';
import { settleIn } from './header-writers.js';

// ── 2026-12-05 记录加密调用 ──
// 用户：「你再看看研究一下，我的老师说这个函数本质上是HMAC 算法」「反正你自己结合Skill研究一下，我要所有的网站都能找到加密位置」。
// 只看请求和代码定不了的值（密钥是调用时现算的、字段的名字也是算出来的）：用户点「记录加密调用」，后台在脚本里认出的加密函数
// （core/crypto-calls.ts）的入口和返回处读参数、返回值、调用栈（debugger/call-recorder.ts：只读，读完立刻继续）。
// 之后点请求里的加密字段，拿记录到的调用去对：返回值就是这个值——加密位置确定；拿参数在本地按标准实现重算出这个值——算法、消息、密钥也确定。
// 认不出加密函数的网站（名字压缩了、算法是页面自己写的）：从最近看的那个字段的写入位置所在的函数开始记录，它调用的函数由后台在运行时求出来、
// 接着记录；哪一个的返回值出现在请求里，就接着往它里面追（onCallFound / expandOnPath）。最里面那个返回这个值的函数就是算出它的函数。
let callRecReply: ((data: any) => void) | null = null;
/** 第几次请后台开始记录：上一次的答复来晚了，不能当成这一次的 */
let callRecStartId = 0;
/**
 * 等后台把断点下完，最多等这么久。原来是 30 秒：lark 登录页（5 MB 的 app.js、40 个函数）空闲时要 11 秒，电脑忙时 20 秒以上，会超过；
 * 超过以后面板写「没能开始记录」，后台却接着下完、开始记录，页面一直停停走走，面板上也没有「停止」可点。现在等不到就让后台停下、撤掉断点
 */
const REC_START_WAIT_MS = 120_000;
/** 后台断开了：不会再有答复，不用等到时间 */
export function dropCallRecordStart(): void {
  const f = callRecReply;
  callRecReply = null;
  f?.({ success: false, error: '后台断开了' });
}
export let callRecBar: HTMLElement | null = null;
export function onCallRecordResponse(msg: any): void {
  if (msg?.type === 'call-record-add-response' || msg?.type === 'call-record-open-response') {
    const g = recAdds.get(Number(msg.id));
    recAdds.delete(Number(msg.id));
    g?.(msg.data ?? null);
    return;
  }
  if (msg?.id !== undefined && msg.id !== callRecStartId) return;
  const f = callRecReply;
  callRecReply = null;
  f?.(msg?.data ?? null);
}
export function onCallRecordEvent(ev: CallRecordEvent): void {
  if (ev.kind === 'call-record-rows') {
    // 停在浏览器自带的函数上记到的（kind native / hook）另放：它们不是加密函数
    for (const row of ev.rows) {
      if (row.late) settleIn(row);
      (row.kind === 'prim' ? primCalls : row.kind === 'native' || row.kind === 'hook' ? nativeCalls : cryptoCalls).push(row);
    }
    if (primCalls.length > PRIM_CALLS_MAX) primCalls.splice(0, primCalls.length - PRIM_CALLS_MAX);
    for (const row of ev.rows) if (row.mem?.length) addWasmMem(row);
    // 2026-12-06 同花顺：停在浏览器自带的 setRequestHeader、document.cookie 的写入上，看到了是谁写的：没有起点的字段从它往里追
    for (const row of ev.rows) if (row.kind === 'native' && (row.what === 'set-header' || row.what === 'cookie')) void seedFromNative(row);
    if (cryptoCalls.length > CRYPTO_CALLS_MAX) cryptoCalls.splice(0, cryptoCalls.length - CRYPTO_CALLS_MAX);
    if (nativeCalls.length > NATIVE_CALLS_MAX) nativeCalls.splice(0, nativeCalls.length - NATIVE_CALLS_MAX);
    scheduleExpand();
  } else if (ev.kind === 'call-record-found') {
    void onCallFound(ev.point, ev.found, ev.tried);
    return;
  } else if (ev.kind === 'call-record-muted') {
    const m = recPoints[ev.point];
    if (m) m.muted = ev.why;
    return;
  } else if (ev.kind === 'call-record-climbed') {
    void onClimbed(ev.points);
    return;
  } else {
    const wasOn = callRec.active;
    callRec.active = false;
    callRec.stoppedAt = Date.now();
    // 没能开始、让后台撤掉断点的那一次：留着没能开始的原因
    if (wasOn || !callRec.note.startsWith('没能开始记录')) callRec.note = '记录已停止（' + ev.reason + '）';
    for (const g of recAdds.values()) g(null);
    recAdds.clear();
    rtLog('info', '记录加密调用已停止（' + ev.reason + '），这一次共记录 ' + ev.total + ' 次调用');
    // 2026-12-15 点了「在这个页面上重新开始记录」：停下来了，接着开始（10 秒内没停下来的不算）
    const again = restartRecAt > 0 && Date.now() - restartRecAt < 10_000;
    restartRecAt = 0;
    if (again) void startCallRecording();
  }
  updateCallRecBar();
}
/**
 * 一个函数里调用的函数求出来了（后台在它第一次返回时求的）：对回各自的脚本，看是哪个函数、它又调用了谁。
 * 起点（写字段的函数）调用的直接加进来记录；再往里的先放着，等它的返回值在请求里出现了才接着加（expandOnPath）——不然一层层全加，记不过来
 */
async function onCallFound(index: number, found: CallRecordFound[], tried: number): Promise<void> {
  const meta = recPoints[index];
  if (!meta) return;
  meta.resolved = { found: found.length, tried };
  if (meta.depth < 0 || meta.depth >= TRACE_DEPTH_MAX || !found.length) return;
  // 2026-12-15：在页面 HTML 里的内联脚本、eval 出来的脚本里的，先加进「文件」列表
  await listFrameScripts(found, () => recPoints[index] === meta);
  if (recPoints[index] !== meta) return;
  const bySc = new Map<Script, { offset: number; expr: string }[]>();
  for (const fd of found) {
    const at = frameScriptOffset(fd);
    if (!at || at.sc.source.length > ONE_SCRIPT_MAX) { meta.unlisted++; continue; }
    const l = bySc.get(at.sc) ?? [];
    l.push({ offset: at.offset, expr: fd.expr });
    bySc.set(at.sc, l);
  }
  const pending: { key: string; point: CallRecordPoint }[] = [];
  for (const [sc, list] of bySc) {
    const d = runtimeOf(sc);
    if (!d) { meta.unlisted += list.length; continue; }
    const fns = await localTry<(TraceFn | null)[]>({ job: 'trace-fns', code: sc.source, at: list.map((x) => ({ offset: x.offset, mode: 'loc' as const })) }, 'rec', '记录加密调用：看 ' + shortUrl(sc.url) + ' 里的函数出错');
    if (recPoints[index] !== meta) return;
    list.forEach((x, k) => {
      const fn = fns?.[k] ?? null;
      if (!fn) { meta.unlisted++; return; }
      const tp = tracedPoint(sc, d, fn, '函数 ' + (fn.name || x.expr) + '（' + shortUrl(sc.url) + '）');
      if (!tp) return;
      const known = recKeyTo.get(tp.key);
      if (known !== undefined) { if (known !== index && !meta.kids.includes(known)) meta.kids.push(known); return; }
      if (!pending.some((p) => p.key === tp.key)) pending.push(tp);
    });
  }
  meta.pending = pending;
  if (meta.depth === 0) await armChildren(index);
  else scheduleExpand();
}
/**
 * 2026-12-14 《加密位置从值出发》：后台停在按写法挑出的函数里，往上找到了调用它的函数（已经在它们的返回处下了断点，下标是后台给的）。
 * 记成往里追的起点（第 0 层）：在代码里找到这个函数，把它调用的函数交给后台（call-record-resolve），它下一次停下时求出来，接着往里追（onCallFound）——
 * 调用完就返回、不在调用栈上的那一步（比如最后再做一次 Base64）也追得到
 */
async function onClimbed(points: CallRecordClimbed[]): Promise<void> {
  for (const c of points) {
    recPoints[c.index] = { label: c.label + (c.url ? '（' + shortUrl(c.url) + '）' : ''), kind: 'traced', ok: true, depth: 0, key: 'climb:' + c.index, armedAt: Date.now(), kids: [], unlisted: 0, ...(/^https?:/.test(c.url) ? { url: c.url } : {}) };
    callRec.climbed++;
  }
  updateCallRecBar();
  // 2026-12-15：调用者在页面 HTML 里的内联脚本、eval 出来的脚本里的，先加进「文件」列表（往里追要它的源码）
  await listFrameScripts(points.map((c) => ({ ...(c.fn ?? { scriptId: c.scriptId, lineNumber: c.lineNumber, columnNumber: c.columnNumber }), url: c.url })), () => true);
  for (const c of points) {
    const at = frameScriptOffset(c.fn ?? { scriptId: c.scriptId, lineNumber: c.lineNumber, columnNumber: c.columnNumber });
    if (!at || at.sc.source.length > ONE_SCRIPT_MAX) continue;
    const fns = await localTry<(TraceFn | null)[]>({ job: 'trace-fns', code: at.sc.source, at: [{ offset: at.offset, mode: c.fn ? 'loc' as const : 'write' as const }] }, 'rec', '记录加密调用：看 ' + shortUrl(at.sc.url) + ' 里的函数出错');
    const fn = fns?.[0];
    const meta = recPoints[c.index];
    if (!fn || !meta || meta.key !== 'climb:' + c.index) continue;
    meta.label = '调用它的函数 ' + (fn.name || '(匿名函数)') + '（' + shortUrl(at.sc.url) + '）';
    // 按函数体的位置记：往里追时加同一个函数，不再重复加
    const d = runtimeOf(at.sc);
    if (d) { const k = recKey(at.sc, d, fn.bodyStart); if (!recKeyTo.has(k)) { recKeyTo.set(k, c.index); meta.key = k; } }
    if (fn.callees.length && callRec.active && session.rtPort) { try { session.rtPort.postMessage({ type: 'call-record-resolve', tabId: inspectedTabId, point: c.index, resolve: fn.callees }); } catch { /* 后台断开时记录已经没了 */ } }
  }
}
/** 把一个函数调用的函数加进来记录 */
async function armChildren(index: number): Promise<void> {
  const meta = recPoints[index];
  const list = (meta?.pending ?? []).filter((k) => !recKeyTo.has(k.key));
  if (!meta || !meta.pending) return;
  // 别处已经加了的：直接算它调用的
  for (const k of meta.pending) { const known = recKeyTo.get(k.key); if (known !== undefined && known >= 0 && known !== index && !meta.kids.includes(known)) meta.kids.push(known); }
  meta.pending = undefined;
  const send = list.slice(0, Math.max(0, TRACE_POINTS_MAX - callRec.traced));
  if (!send.length || !callRec.active || !session.rtPort) return;
  for (const k of send) recKeyTo.set(k.key, -1);
  callRec.traced += send.length;
  const id = ++session.recAddSeq;
  const data = await new Promise<any>((resolve) => {
    recAdds.set(id, resolve);
    window.setTimeout(() => { if (recAdds.delete(id)) resolve(null); }, 30_000);
    try { session.rtPort!.postMessage({ type: 'call-record-add', tabId: inspectedTabId, id, points: send.map((k) => k.point) }); } catch { recAdds.delete(id); resolve(null); }
  });
  const base = Number(data?.base ?? -1);
  if (recPoints[index] !== meta) return;
  if (!data?.success || base < 0) {
    for (const k of send) if (recKeyTo.get(k.key) === -1) recKeyTo.delete(k.key);
    callRec.traced -= send.length;
    return;
  }
  send.forEach((k, j) => {
    const ok = !!data.points?.[j]?.ok;
    recPoints[base + j] = { label: k.point.label, kind: 'traced', ok, depth: meta.depth + 1, key: k.key, armedAt: Date.now(), kids: [], unlisted: 0, ...(k.point.url ? { url: k.point.url } : {}) };
    recKeyTo.set(k.key, base + j);
    meta.kids.push(base + j);
  });
  updateCallRecBar();
}
/**
 * 2026-12-06 同花顺：记录着的时候加几个往里追的起点（停在浏览器自带的函数上，看到了是哪个函数写的这个字段）。
 * 和开始时给的起点一样是第 0 层：它调用的函数第一次求出来就加进来
 */
async function armSeeds(list: { key: string; point: CallRecordPoint }[], field: string): Promise<void> {
  const send = list.filter((k) => !recKeyTo.has(k.key)).slice(0, Math.max(0, TRACE_POINTS_MAX - callRec.traced));
  if (!send.length || !callRec.active || !session.rtPort) return;
  for (const k of send) recKeyTo.set(k.key, -1);
  const id = ++session.recAddSeq;
  const data = await new Promise<any>((resolve) => {
    recAdds.set(id, resolve);
    window.setTimeout(() => { if (recAdds.delete(id)) resolve(null); }, 30_000);
    try { session.rtPort!.postMessage({ type: 'call-record-add', tabId: inspectedTabId, id, points: send.map((k) => k.point) }); } catch { recAdds.delete(id); resolve(null); }
  });
  const base = Number(data?.base ?? -1);
  if (!data?.success || base < 0) {
    for (const k of send) if (recKeyTo.get(k.key) === -1) recKeyTo.delete(k.key);
    return;
  }
  let ok = 0;
  send.forEach((k, j) => {
    const armed = !!data.points?.[j]?.ok;
    if (armed) ok++;
    recPoints[base + j] = { label: k.point.label, kind: 'traced', ok: armed, depth: 0, key: k.key, armedAt: Date.now(), kids: [], unlisted: 0, ...(k.point.url ? { url: k.point.url } : {}) };
    recKeyTo.set(k.key, base + j);
  });
  callRec.seeds += ok;
  if (ok && !callRec.seedField) callRec.seedField = field;
  updateCallRecBar();
  if (ok) rtLog('info', '记录加密调用：停在浏览器自带的函数上看到了写「' + field + '」的函数，从它往里追（' + send.map((k) => k.point.label).join('、') + '）');
}
/**
 * 2026-12-06 同花顺：停在浏览器自带的 setRequestHeader、document.cookie 的写入上（名字是盯着的那个），调用它的函数就是写这个字段的。
 * 这个字段没有可以开始追的写入位置时（名字是运行时算出来的），从这个函数往里追。写 Cookie 的常常是通用的 setCookie(名字, 值)：
 * 往上一帧（算出值、调用 setCookie 的函数）也加上
 */
async function seedFromNative(row: CallRecordRow): Promise<void> {
  if (!callRec.active) return;
  const named = row.args.find((a) => a.arg === 0 && a.s !== undefined)?.s;
  const field = row.what === 'cookie' ? (named && named.includes('=') ? named.slice(0, named.indexOf('=')).trim() : row.names?.length === 1 ? row.names[0] : '')
    : named ?? (row.names?.length === 1 ? row.names[0] : '');
  if (!field) return;
  const sf = session.traceSeedsFor;
  if (sf && sf.field.toLowerCase() === field.toLowerCase() && sf.seeds.length) return;
  await listFrameScripts(row.what === 'cookie' ? row.frames.slice(0, 2) : row.frames.slice(0, 1), () => callRec.active);
  for (const fr of row.what === 'cookie' ? row.frames.slice(0, 2) : row.frames.slice(0, 1)) {
    const at = frameScriptOffset(fr);
    if (!at || at.sc.source.length > ONE_SCRIPT_MAX) continue;
    const ask = fr.scriptId + ':' + fr.lineNumber + ':' + fr.columnNumber;
    if (nativeSeedAsked.has(ask)) continue;
    nativeSeedAsked.add(ask);
    const d = runtimeOf(at.sc);
    if (!d) continue;
    const fns = await localTry<(TraceFn | null)[]>({ job: 'trace-fns', code: at.sc.source, at: [{ offset: at.offset, mode: 'write' }] }, 'rec', '记录加密调用：分析 ' + shortUrl(at.sc.url) + ' 出错');
    const fn = fns?.[0];
    if (!fn || !callRec.active) continue;
    const tp = tracedPoint(at.sc, d, fn, '写「' + field + '」的函数 ' + (fn.name || '(匿名函数)') + '（' + shortUrl(at.sc.url) + '）');
    if (tp) await armSeeds([tp], field);
  }
}
let expandTimer = 0;
/** 攒 300 毫秒再看一次（记录、请求一批批地来） */
export function scheduleExpand(): void {
  if (expandTimer || !callRec.active) return;
  expandTimer = window.setTimeout(() => { expandTimer = 0; expandOnPath(); }, 300);
}
/**
 * 往里追到的函数里，返回值出现在请求里的：把它调用的函数也加进来记录。
 * 先看它是不是标准算法——拿它自己的参数在本地重算（摘要、HMAC）得出它的返回值，或拿参数当密钥按标准算法解得开它的返回值：
 * 是的话不往里追（里面是算法内部一轮一轮的函数，调用很多，追进去只会拖慢页面；算法已经定了）
 */
export function expandOnPath(): void {
  if (!callRec.active) return;
  const waiting = recPoints.map((m, i) => ({ m, i })).filter((x) => x.m?.pending?.length && x.m.depth >= 1 && !x.m.checking && !x.m.standard);
  if (!waiting.length) return;
  const vals = recentRequestValues();
  // 2026-12-05 ccprec：密钥是另一个函数现算的（E 算出 16 个字节，传给 D 加密），它的返回值不在请求里，但它是「返回值进了请求的那次调用」的参数：
  // 这样的函数也在算这个值的路上，一样往里追。按值一层层往回找，最多 3 层
  const recent = cryptoCalls.slice(-400);
  const keyOf = (v: { s?: string; h?: string }): string => (v.h !== undefined ? 'h' + v.h.toLowerCase() : 's' + (v.s ?? ''));
  const fed = new Set<string>();
  const feeds = (c: CallRecordRow): void => { for (const a of c.args) if (a.frame === 0 && (a.s ?? a.h ?? '').length >= 16) fed.add(keyOf(a)); };
  const direct = new Set<CallRecordRow>(recent.filter((c) => c.ret && inRequests(c.ret, vals)));
  for (const c of direct) feeds(c);
  for (let round = 0; round < 3 && fed.size; round++) {
    const before = fed.size;
    for (const c of recent) if (c.ret && !direct.has(c) && fed.has(keyOf(c.ret))) { direct.add(c); feeds(c); }
    if (fed.size === before) break;
  }
  for (const { m, i } of waiting) {
    const row = cryptoCalls.filter((c) => c.point === i && c.ret).slice(-6).reverse().find((c) => direct.has(c) || inRequests(c.ret!, vals));
    if (!row) continue;
    m.checking = true;
    void (async () => {
      try {
        const own = row.args.filter((x) => x.frame === 0);
        const value = row.ret!.s ?? row.ret!.h ?? '';
        // 2026-12-14（match/1）：常量改过的摘要也算标准算法（认出的改过的常量交给重算）：是的话一样不往里追
        const got = own.length && value.length >= 8 ? await localTry<CallSearch>({ job: 'match-calls', value, calls: [{ id: row.seq, args: own }], findings: modifiedFindings(), maxMs: 1200, slice: false }, 'rec', '记录加密调用：核对 ' + m.label + ' 出错') : null;
        const hit = got?.matches.find((x) => x.how === 'recomputed');
        let std = hit?.kind ?? '', inside = [hit?.msg, hit?.key].some((k) => k !== undefined && !!own[k]?.local);
        if (!std && own.length && value.length >= 16) {
          const sources: SecretSource[] = own.filter((x) => (x.s ?? x.h ?? '').length <= 4096).map((x) => (x.s !== undefined ? { from: x.name, text: x.s, near: true } : { from: x.name, bytes: (x.h!.match(/../g) ?? []).map((y) => parseInt(y, 16)), near: true }));
          const cr = sources.length ? await localTry<CipherResult>({ job: 'cipher', value, sources, maxMs: 1200 }, 'rec', '记录加密调用：核对 ' + m.label + ' 出错') : null;
          if (cr?.hit) {
            const h = cr.hit, used = [h.key.source, h.iv?.source].filter((x): x is SecretSource => !!x).map((x) => x.from);
            std = cipherName(h);
            inside = own.some((x) => !!x.local && (used.includes(x.name) || (x.s !== undefined && x.s === h.text)));
          }
        }
        if (recPoints[i] !== m) return;
        if (std) { m.standard = std; m.inside = inside || undefined; m.pending = undefined; return; }
        await armChildren(i);
      } finally { m.checking = false; }
    })();
  }
}
export async function startCallRecording(): Promise<void> {
  if (callRec.starting || callRec.active) return;
  if (session.rtStatus !== 'connected' || !session.rtPort) { callRec.note = '要先点「连接」'; updateCallRecBar(); return; }
  callRec.starting = true;
  callRec.note = '';
  updateCallRecBar();
  try {
    interface Planned { point: CallRecordPoint; key: string; depth: number; pre?: CallRecordFound[]; chain?: ChainArm[]; score?: number; sc?: Script; asked?: true }
    const say = (text: string): void => { callRec.note = text; updateCallRecBar(); };
    // ① 往里追的起点：写这个字段的函数
    const sf = session.traceSeedsFor;
    const seedList: TraceSeed[] = [...(sf?.seeds ?? [])];
    let seedField = sf?.field ?? '';
    const kept = session.hookSeedsKept;
    if (sf && !seedList.length && kept && sf.value && kept.value === sf.value && kept.field !== sf.field) { seedList.push(...kept.seeds); seedField = kept.field; }
    if (sf && !seedList.length && sf.header) {
      for (const sc of sf.scan.filter((x) => x.source.length <= ONE_SCRIPT_MAX && /headers?\b|setRequestHeader/i.test(x.source)).slice(0, 6)) {
        say('正在 ' + shortUrl(sc.url) + ' 里找名字是运行时算出来的请求头写入…');
        const ws = await localTry<{ start: number; end: number }[]>({ job: 'computed-writes', code: sc.source }, 'rec', '记录加密调用：分析 ' + shortUrl(sc.url) + ' 出错');
        for (const w of ws ?? []) seedList.push({ sc, start: w.start, end: w.end });
      }
    }
    const seeds: Planned[] = [];
    const seedScs = new Set<Script>();
    const seedsBySc = new Map<Script, TraceSeed[]>();
    for (const s of seedList.slice(0, 24)) { const l = seedsBySc.get(s.sc) ?? []; l.push(s); seedsBySc.set(s.sc, l); }
    for (const [sc, list] of seedsBySc) {
      const d = runtimeOf(sc);
      if (!d || sc.source.length > ONE_SCRIPT_MAX) continue;
      say('正在看 ' + shortUrl(sc.url) + ' 里写「' + seedField + '」的函数…');
      const fns = await localTry<(TraceFn | null)[]>({ job: 'trace-fns', code: sc.source, at: list.map((s) => ({ offset: s.start, end: s.end, mode: 'write' as const })) }, 'rec', '记录加密调用：分析 ' + shortUrl(sc.url) + ' 出错');
      (fns ?? []).forEach((fn, k) => {
        if (!fn) return;
        const tp = tracedPoint(sc, d, fn, '写「' + seedField + '」的函数 ' + (fn.name || '(匿名函数)') + '（' + shortUrl(sc.url) + '）');
        const pre = list[k]?.pre, chain = list[k]?.chain;
        // 2026-12-10 第 4 步：写字段的函数执行期间也记它调用的浏览器自带函数（sort、join、btoa、Date……）
        if (tp && !seeds.some((x) => x.key === tp.key)) { seeds.push({ ...tp, point: { ...tp.point, prims: true }, depth: 0, ...(pre?.length ? { pre } : {}), ...(chain?.length ? { chain } : {}) }); seedScs.add(sc); }
      });
    }
    // ② 认出的加密函数
    const points: Planned[] = [];
    let withEntries = 0;
    const list = scripts.filter((sc) => !!runtimeOf(sc) && !!scanWants(sc));
    // 2026-12-18 用户（猿人学 match/1）：「记录加密调用必须能命中 eval 生成的自定义 MD5」。页面每次请求都重新 eval 一份（不在脚本列表里），
    // 只差几个字面量的按一份算，取最新的那份里的加密函数；后台停在 eval 那一处，跟进以后每次新 eval 出来的（call-recorder.ts 的 evalSites）
    for (const sc of unlistedScripts(true).filter((x) => !x.url && !!runtimeOf(x) && !!scanWants(x)?.entries).slice(0, EVAL_PLAN_MAX)) list.push(sc);
    const scans = new Map<Script, RecordScan>();
    const todo = list.filter((sc) => { const hit = scanBy.get(scanWants(sc)!.key); if (hit) scans.set(sc, hit); return !hit; }).sort((a, b) => b.source.length - a.source.length);
    if (todo.length) {
      // 还没分析过的：大的先开始，两个 Worker 同时做（内存放不下时 worker-budget.ts 让它们轮流）
      let next = 0, done = 0;
      const lane = async (owner: LocalOwner): Promise<void> => {
        while (next < todo.length) {
          const sc = todo[next++];
          say('正在找脚本里的加密函数（' + done + ' / ' + todo.length + '）：' + shortUrl(sc.url) + '…');
          const r = await scanForRecord(sc, owner);
          done++;
          if (r) scans.set(sc, r);
        }
      };
      await Promise.all([lane('rec'), lane('scan')]);
      if (!localLanes.scan.running && !localLanes.scan.queue.length) stopLocalWorker(localLanes.scan);
    }
    for (const sc of list) {
      const d = runtimeOf(sc), got = scans.get(sc);
      if (!d || !got) continue;
      const entries = got.entries;
      if (!entries.length) continue;
      withEntries++;
      // 名字像加密 / 签名的函数不一定是标准算法：它调用的函数也列出来，返回值对上了可以接着往里追
      const named = entries.filter((e) => e.kind === 'named');
      const inner = got.inner;
      for (const e of entries) {
        const start = cdpPosOf(sc, e.bodyStart, d), end = cdpPosOf(sc, e.end, d);
        if (!start || !end) continue;
        const fn = e.kind === 'named' ? inner[named.indexOf(e)] ?? null : null;
        const resolve = fn && fn.bodyStart === e.bodyStart && fn.callees.length ? { resolve: fn.callees } : {};
        points.push({ key: recKey(sc, d, e.bodyStart), depth: e.kind === 'named' ? 1 : -1, sc, point: { label: e.label + '（' + scriptLabel(sc) + '）', kind: e.kind, what: e.what, scriptId: d.scriptId, ...pointWhere(sc, d), start, end, ...resolve } });
      }
    }
    // 2026-12-25 用户（mashangpa 第 8 题的 OOOoOo）：「我重新记录加密调用还是显示这句话」。点过「复现代码」的，名字和写法认不出是加密函数也记
    for (const a of askedFns) {
      const sc = scripts.find((x) => x.url === a.url && x.source === a.source), d = sc && runtimeOf(sc);
      const fn = sc && d ? (await localTry<(TraceFn | null)[]>({ job: 'trace-fns', code: sc.source, at: [{ offset: a.offset, mode: 'loc' }] }, 'rec', '记录加密调用：看 ' + shortUrl(sc.url) + ' 里的函数出错'))?.[0] : null;
      const tp = sc && d && fn ? tracedPoint(sc, d, fn, '函数 ' + (fn.name || '(匿名函数)') + '（' + scriptLabel(sc) + '）') : null, had = tp && points.find((x) => x.key === tp.key);
      if (had) had.asked = true;
      else if (tp) { const { resolve: _callees, ...point } = tp.point; points.push({ key: tp.key, depth: -1, sc, asked: true, point: { ...point, kind: 'named' } }); }
    }
    // ②b 2026-12-14 《加密位置从值出发》：按代码写法挑出的做计算的函数（不看名字）。停在它们里面时后台往上找调用者（call-recorder.ts 的 climb）
    const shapes: Planned[] = [];
    const knownKeys = new Set(points.map((x) => x.key));
    for (const sc of list) {
      const d = runtimeOf(sc);
      if (!d) continue;
      for (const c of scans.get(sc)?.shapes ?? []) {
        const k = recKey(sc, d, c.bodyStart);
        if (knownKeys.has(k)) continue;
        const start = cdpPosOf(sc, c.bodyStart, d), end = cdpPosOf(sc, c.end, d);
        if (!start || !end) continue;
        knownKeys.add(k);
        shapes.push({ key: k, depth: -1, score: c.score, sc, point: { label: c.label + '（' + scriptLabel(sc) + '）', kind: 'shape', what: 'fn', scriptId: d.scriptId, ...pointWhere(sc, d), start, end } });
      }
    }
    shapes.sort((a, b) => (b.score ?? 0) - (a.score ?? 0));
    // ③ 盯浏览器自带的函数：最近点的是请求参数、请求头、Cookie，源码里又没找到写它的位置（瑞数那种：页面换掉了 XMLHttpRequest 的方法，名字是运行时算的）
    const selReq = session.reqSelected ? requests.find((x) => x.requestId === session.reqSelected) : undefined;
    // 2026-12-07 gdtv.cn：选了请求、没点字段就开始记录时，原来认出了加密函数就不盯 setRequestHeader，签名头是谁写的一直是「没找到」。现在都盯
    const wf = session.watchFor ?? (selReq ? { field: '', watches: watchesFor(selReq) } : null);
    const watches: CallRecordWatch[] = wf && !(sf && sf.field === wf.field && sf.seeds.length) ? [...wf.watches] : [];
    // 有写字段的函数时 btoa 在它执行期间记（原语记录）；同一个函数上只能下一个断点，这里就不全局盯
    if (session.btoaWanted && !seeds.length && !watches.some((w) => w.what === 'btoa')) watches.push({ what: 'btoa' });
    // 2026-12-14 S5：浏览器自带的 crypto.subtle（加密、签名、摘要，和导入原始密钥）都盯：加密交给浏览器做的，脚本里挑不出加密函数
    // 2026-12-17 用户（剑鱼标讯）：解密也盯，收到的就是返回内容里那段密文的，调用它的那一行是解密位置
    for (const what of ['subtle-encrypt', 'subtle-decrypt', 'subtle-sign', 'subtle-digest', 'subtle-import'] as const) if (!watches.some((w) => w.what === what)) watches.push({ what });
    // 2026-12-06 spa14：页面里有 WASM 模块的，后台也在它们导出的函数上记录（脚本里没认出加密函数也开始）
    if (!points.length && !shapes.length && !seeds.length && !watches.length && !(session.wasmPanel?.count() ?? 0)) {
      callRec.note = !scripts.length ? '还没有脚本（先点「连接」，再打开页面）'
        : '在 ' + scripts.length + ' 个脚本里没认出加密函数（CryptoJS 的入口、名字像摘要 / 加密 / 签名的函数、含摘要常量的函数都没有）'
          + (sf ? '，「' + sf.field + '」也没找到可以开始追的写入位置' : '。先点一个加密字段：找到它的写入位置后再开始记录，会从写它的函数往里追');
      return;
    }
    // 写字段的函数在最前；CryptoJS 的入口、名字像的其次，算法内部的函数在后；太多时只留前面的
    const rank: Record<CallRecordPoint['kind'], number> = { traced: 0, helper: 1, named: 2, core: 3, shape: 4 };
    points.sort((a, b) => Number(!!b.asked) - Number(!!a.asked) || rank[a.point.kind] - rank[b.point.kind]);
    const seedKeys = new Set(seeds.map((x) => x.key));
    // 2026-12-14：按写法挑出的函数最多占 SHAPE_POINTS_MAX 个；认出的加密函数少时，空出来的位置给它们
    const entryList = points.filter((x) => !seedKeys.has(x.key));
    const shapeList = shapes.filter((x) => !seedKeys.has(x.key));
    // 2026-12-18 lark（见 SHAPE_PER_SCRIPT）：和这次请求有关的脚本：写字段的函数所在的、看字段时看过的调用栈上的、选中的请求调用栈上的
    const near = new Set<Script>([...seedScs, ...(sf?.scan ?? [])]);
    for (const fr of selReq?.frames ?? []) { const at = frameScriptOffset(fr); if (at) near.add(at.sc); }
    const nearShapes = shapeList.filter((x) => !!x.sc && near.has(x.sc));
    const perScript = new Map<Script | undefined, number>();
    const farShapes = seeds.length ? [] : shapeList.filter((x) => !(x.sc && near.has(x.sc)) && perScript.set(x.sc, (perScript.get(x.sc) ?? 0) + 1).get(x.sc)! <= SHAPE_PER_SCRIPT);
    const shapeOrder = [...nearShapes, ...farShapes];
    const room = Math.max(0, CALL_POINTS_MAX - seeds.length);
    let shapeTake = Math.min(shapeOrder.length, SHAPE_POINTS_MAX, room);
    const entryTake = Math.min(entryList.length, room - shapeTake);
    shapeTake = Math.max(shapeTake, Math.min(nearShapes.length, room - entryTake));
    const all = [...seeds, ...entryList.slice(0, entryTake), ...shapeOrder.slice(0, shapeTake)];
    const allCount = seeds.length + entryList.length + shapeList.length;
    const sent = all.slice(0, CALL_POINTS_MAX);
    // 2026-12-18 lark：和这次请求无关的脚本里的（见 CallRecordPoint.far）：用户正在按键、按鼠标时不停
    const plan: CallRecordPlan = { points: sent.map((x) => (near.size && x.sc && !near.has(x.sc) ? { ...x.point, far: true } : x.point)), maxRows: CRYPTO_CALLS_MAX, maxMs: 15 * 60_000, ...(watches.length ? { watches } : {}) };
    say(plan.points.length ? '正在 ' + plan.points.length + ' 个函数上下断点…' : watches.length ? '正在浏览器自带的 ' + watchText(watches) + ' 上下断点…' : '正在 WASM 导出函数上下断点…');
    const data = await new Promise<any>((resolve) => {
      callRecReply = resolve;
      window.setTimeout(() => {
        if (callRecReply !== resolve) return;
        callRecReply = null;
        stopCallRecording();
        resolve({ success: false, error: REC_START_WAIT_MS / 1000 + ' 秒里没有下完断点，已经让后台撤掉，可以再点一次' });
      }, REC_START_WAIT_MS);
      try { session.rtPort!.postMessage({ type: 'call-record-start', tabId: inspectedTabId, id: ++callRecStartId, plan }); } catch { callRecReply = null; resolve(null); }
    });
    const armed: { ok: boolean; error?: string }[] = Array.isArray(data?.points) ? data.points : [];
    const ok = armed.filter((x) => x.ok).length;
    const wArmed: { ok: boolean; native?: boolean; error?: string }[] = Array.isArray(data?.watches) ? data.watches : [];
    const wok = wArmed.filter((x) => x.ok).length;
    const wsArmed: { label: string; ok: boolean; error?: string }[] = Array.isArray(data?.wasm) ? data.wasm : [];
    const wsOk = wsArmed.filter((x) => x.ok);
    if (!data?.success || (ok === 0 && wok === 0 && wsOk.length === 0)) {
      callRec.note = '没能开始记录：' + (data?.error ?? armed.find((x) => x.error)?.error ?? wArmed.find((x) => x.error)?.error ?? wsArmed.find((x) => x.error)?.error ?? '后台没有答复');
      return;
    }
    // 新的一次记录，后台的编号（第几次调用、进出的先后、第几个函数）都从头来：上一次记录留下的调用整体挪到前面去，
    // 不然旧的调用会被当成是在新的调用执行期间发生的（过程里混进别的请求的调用），第几个函数也对到别的函数上
    const shift = cryptoCalls.reduce((m, c) => Math.max(m, c.seq, c.in ?? 0, c.out ?? 0), 0) + 1;
    moveBack(shift);
    recPoints.length = 0;
    recKeyTo.clear();
    nativeSeedAsked.clear();
    session.recentValuesKept = null;
    const now = Date.now();
    sent.forEach((x, i) => { recPoints.push({ label: x.point.label, kind: x.point.kind, ok: !!armed[i]?.ok, depth: x.depth, key: x.key, armedAt: now, kids: [], unlisted: 0, ...(x.point.url ? { url: x.point.url } : {}) }); recKeyTo.set(x.key, i); });
    const seedOk = sent.filter((x, i) => x.point.kind === 'traced' && armed[i]?.ok).length;
    const shapeOk = sent.filter((x, i) => x.point.kind === 'shape' && armed[i]?.ok).length;
    callRec.active = true;
    callRec.points = ok - seedOk - shapeOk;
    callRec.shapes = shapeOk;
    callRec.climbed = 0;
    callRec.seeds = seedOk;
    callRec.traced = 0;
    callRec.seedField = seedOk && sf ? seedField : '';
    callRec.scripts = withEntries;
    callRec.startedAt = now;
    callRec.stoppedAt = 0;
    callRec.note = '';
    // 只看选中的脚本和当前请求关联的脚本，不在每一批调用到达时重复计算。
    if (session.activeScript) restoreRecordingDispatch(session.activeScript);
    for (const sc of near) if (sc !== session.activeScript && scripts.includes(sc)) restoreRecordingDispatch(sc);
    // 后台按同样的次序一个个下（同一个函数只有一项）
    callRec.watching = watchText(watches.filter((_, i) => wArmed[i]?.ok));
    callRec.hooked = watches.filter((_, i) => wArmed[i]?.ok && wArmed[i]?.native === false).map((w) => WATCH_TEXT[w.what]).join('、');
    callRec.wasm = wsOk.length > 3 ? wsOk.length + ' 个 WASM 导出函数' : wsOk.map((x) => x.label).join('、');
    // 2026-12-06 同花顺：起点调用的函数已经在它的闭包里求出来了（找写入位置时）：现在就加进来，第一次请求就记得到它们的返回值
    // 值一路返回出来的那几个函数（W → qn.update → R → Qn.encode …）：它们的返回值就是请求里的值，不等返回值先出现在请求里，
    // 它们调用的函数也现在就加进来（按层次，上一层加上了才有下一层的点），第一次请求就记到最里面
    void (async () => {
      for (const [i, x] of sent.entries()) if (x.pre?.length && armed[i]?.ok) await onCallFound(i, x.pre, x.pre.length);
      for (const x of sent) {
        for (const st of x.chain ?? []) {
          if (!callRec.active) return;
          const idx = recKeyTo.get(st.key);
          if (idx === undefined || idx < 0 || !recPoints[idx]) continue;
          await onCallFound(idx, st.callees, st.callees.length);
          if (recPoints[idx]?.pending) await armChildren(idx);
        }
      }
    })();
    rtLog('info', '开始记录加密调用：' + (callRec.points ? '在 ' + withEntries + ' 个脚本的 ' + callRec.points + ' 个加密函数上' : '没认出加密函数') + (callRec.shapes ? '；在按代码写法挑出的 ' + callRec.shapes + ' 个函数上（停下时往上找调用它的函数）' : '') + (callRec.wasm ? '；在 ' + callRec.wasm + ' 上' : '')
      + (callRec.watching ? '；盯着浏览器自带的 ' + callRec.watching + (callRec.hooked ? '（' + callRec.hooked + ' 页面已经换成了自己的函数，盯的是换上去的那个；刷新页面后盯浏览器自带的）' : '') : '')
      + (seedOk ? '；从写「' + seedField + '」的 ' + seedOk + ' 个函数往里追' : '') + (ok < plan.points.length ? '（另外 ' + (plan.points.length - ok) + ' 个没设上断点）' : '')
      + (allCount > sent.length ? '（共 ' + allCount + ' 个，只记录前 ' + sent.length + ' 个）' : '') + '。让页面再发一次请求，再点新请求里的加密字段');
  } finally {
    callRec.starting = false;
    updateCallRecBar();
  }
}
/** 2026-12-15「在这个页面上重新开始记录」：记录着的先停，后台答复停了（call-record-stopped）以后接着开始，按这个页面加载的脚本重新找函数 */
let restartRecAt = 0;
function restartCallRecording(): void {
  if (!callRec.active) { void startCallRecording(); return; }
  restartRecAt = Date.now();
  stopCallRecording();
}
/** 写出哪些脚本这个页面没有加载、所以看不出是谁算的；记录着时给重新开始记录的入口（停着时下面本来就有开始记录的入口） */
export function goneLines(g: RecGone, verb: string): HTMLElement[] {
  const names = g.urls.slice(0, 3).map(shortUrl).join('、') + (g.urls.length > 3 ? ' 等 ' + g.urls.length + ' 个脚本' : '');
  const out: HTMLElement[] = [whyUnsure('这次请求是记录期间发的，但' + (g.all ? '记录着的 ' + g.n + ' 个函数都在 ' : '记录着的函数里有 ' + g.n + ' 个在 ') + names + ' 里，'
    + '这个页面（刷新或跳转后）没有加载' + (g.urls.length > 1 ? '这些脚本' : '它') + '：' + (g.all ? '它们这次不会被调用，看不出是谁' : '这些函数这次不会被调用，看不出是不是它们') + verb)];
  if (callRec.active) out.push(actionLink('点这里在这个页面上重新开始记录，再让页面发一次这个请求', '先停止记录，再在这个页面加载的脚本里重新找函数、下断点', restartCallRecording));
  return out;
}
/** 「加密字段」上面的一行：记录的状态和开关 */
export function callRecBarEl(): HTMLElement {
  const bar = document.createElement('div');
  bar.className = 'req-rec-bar';
  callRecBar = bar;
  updateCallRecBar();
  return bar;
}
export function updateCallRecBar(): void {
  const bar = callRecBar;
  if (!bar) { recBarText = callRec.active ? '正在记录加密调用，已记录 ' + cryptoCalls.length + ' 次' : callRec.starting ? (callRec.note || '正在找脚本里的加密函数…') : callRec.note; publishRecState(); return; }
  const text = document.createElement('span');
  text.className = 'req-rec-text';
  const btn = document.createElement('button');
  btn.className = 'req-rec-btn';
  btn.title = '在脚本里认出的摘要、HMAC、加密、签名函数，和最近看的那个字段的写入位置所在的函数（认不出加密函数时从它往里追）的入口和返回处下断点，页面调用它们时只读地读参数和返回值、立刻继续（不改页面里的任何东西）。'
    + '记录到的调用用来核对请求里的加密字段：返回值就是字段的值——加密位置确定；拿参数在本地重算出同样的值——算法、密钥也确定。'
    + '选了请求（或点过请求参数、请求头、Cookie 字段）时，还会停在浏览器自带的 XMLHttpRequest.open、fetch、setRequestHeader、document.cookie 的写入上，看是哪段代码调用的（页面换掉了这些方法时也看得出来）。'
    + '记录期间这些函数每调用一次页面会停一下再继续；浏览器不用缓存（让页面再发的请求都真的发到服务器）；你自己单步调试时先停止记录';
  const n = cryptoCalls.length;
  if (callRec.starting) {
    text.textContent = callRec.note || '正在找脚本里的加密函数…';
    bar.replaceChildren(text, ...(session.rtIsPaused && session.rtPauseInfo ? [pauseNotice(session.rtPauseInfo)] : []));
    recBarText = text.textContent;
    publishRecState();
    return;
  }
  if (callRec.active) {
    const tracedOk = recPoints.filter((m) => m.kind === 'traced' && m.depth >= 1 && m.ok).length;
    text.textContent = '正在记录加密调用（' + [callRec.points ? callRec.scripts + ' 个脚本里的 ' + callRec.points + ' 个加密函数' : '', callRec.shapes ? '按代码写法挑出的 ' + callRec.shapes + ' 个函数' + (callRec.climbed ? '，往上找到 ' + callRec.climbed + ' 个调用它们的函数' : '') : '', callRec.wasm, callRec.seeds ? '从写「' + callRec.seedField + '」的 ' + callRec.seeds + ' 个函数往里追' + (tracedOk ? '，已追到 ' + tracedOk + ' 个函数' : '') : ''].filter(Boolean).join('；')
      + (callRec.watching ? (callRec.points || callRec.seeds || callRec.shapes ? '；' : '') + '盯着浏览器自带的 ' + callRec.watching : '')
      + '），已记录 ' + n + ' 次' + (nativeCalls.length ? '，停在浏览器自带的函数上 ' + nativeCalls.length + ' 次' : '') + '。'
      + (callRec.hooked ? '页面已经把 ' + callRec.hooked + ' 换成了自己的函数：要看是哪段代码调用浏览器自带的那个，记录着的时候刷新页面。' : '')
      + '让页面再发一次请求（重新搜索、翻页或刷新页面），再点新请求里的加密字段；返回内容是加密的，点新的那条请求看「返回内容」。'
      // 2026-12-07 93：记录着的时候刷新页面，DevTools 会自己切到「源代码」面板
      + '刷新页面后 DevTools 可能自己切到「源代码」面板：切回 OB-Recover 再点；「源代码」右边栏的「OB-Recover 记录」标签页里也能继续执行、停止记录';
    btn.textContent = '停止记录';
    btn.addEventListener('click', stopCallRecording);
    // 页面停着：记录器自己的断点读完会立刻继续，交到面板的暂停都不是它的。写清是谁停的，给「继续执行」
    recBarText = '正在记录加密调用，已记录 ' + n + ' 次' + (nativeCalls.length ? '，停在浏览器自带的函数上 ' + nativeCalls.length + ' 次' : '');
    publishRecState();
    if (session.rtIsPaused && session.rtPauseInfo) { bar.replaceChildren(text, btn, pauseNotice(session.rtPauseInfo)); return; }
  } else {
    text.textContent = (n ? '已记录 ' + n + ' 次加密调用。' : '') + (nativeCalls.length ? '停在浏览器自带的函数上 ' + nativeCalls.length + ' 次。' : '') + (callRec.note ? callRec.note : n ? '' : '加密方式、加密位置核对不出来时：点右边开始记录，再让页面发一次请求');
    btn.textContent = n ? '再记录' : '记录加密调用';
    btn.addEventListener('click', () => { void startCallRecording(); });
    recBarText = text.textContent;
    publishRecState();
  }
  bar.replaceChildren(text, btn);
}
let recBarText = '';
export function publishRecState(): void {
  if (!recChannel) return;
  const tabId = chrome.devtools.inspectedWindow.tabId;
  const pause = session.rtIsPaused && session.rtPauseInfo && (callRec.active || callRec.starting) ? pauseWhyText(session.rtPauseInfo) : null;
  try { recChannel.postMessage({ type: 'ob-rec-state', tabId, active: callRec.active, starting: callRec.starting, text: recBarText, calls: cryptoCalls.length, pause }); } catch { /* 面板正在关 */ }
}
/** 没有记录到这次调用时：怎么把解密位置确定下来 */
export function recordHintLine(): HTMLElement {
  const again = '让页面再发一次这个请求（重新搜索、翻页或刷新页面），再点新的那条请求';
  if (!callRec.active) return actionLink('要确定这次返回内容实际经过的是哪几层：点这里开始记录加密、解密调用', '在脚本里认出的加密、解密、摘要、签名函数上记录页面的调用（只读，不改页面）。开始以后' + again, () => { void startCallRecording(); });
  const l = provLine('info', '正在记录加密、解密调用：让页面再发一次这个请求，再点新的那条请求');
  l.title = again + '：记录到的那次解密调用的调用栈就是确定的解密位置';
  return l;
}
