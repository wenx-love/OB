/**
 * 还原视图：生成、缓存、断点后刷新、标准摘要核对
 */
import { validateCaptures, type ValidationScript } from '../../../core/capture-validation.js';
import { dryRunReplacements } from '../../../core/replacement-dryrun.js';
import type { RestoredView } from '../../../core/restored-view.js';
import { recordFieldObservations, observedConstantFields, fieldValueText } from '../../../core/observed-fields.js';
import type { GlobalValue } from '../../../core/page-globals.js';
import { extractWireFields, requestLabel, matchPauseValues, type ResolvedPauseValue, type NameEvidence, type StructuralItem } from '../../../core/semantic-names.js';
import { sha256Hex } from '../../../core/response-decode.js';
import type { CryptoVectorResult } from '../../../core/restored-view.js';
import { plainJson, candidatesKey } from '../../../core/view-key.js';
import type { Script } from './types.js';
import { btnCopyRecovered, codeRecovered, statsRecovered } from './dom.js';
import { fnv32, formatBytes, shortUrl } from './text.js';
import { rtLog } from './log.js';
import { session } from './session.js';
import { type RuntimeForView, discoveredScripts, readableNamesOn, saveScriptsToCache, scripts, viewLog, viewSeqOf } from './script-store.js';
import { allCaptures, currentValidationScripts, retiredScriptIds } from './decoder-list.js';
import { MAX_SNAPS, MAX_WIRE, ensureLoadStore, evalEvidenceByUrl, fieldObsByUrl, fixedGlobalsFor, globalLoadKey, globalValuesByUrl, hashValue, loadKeyOf, loadStatus, markSandboxValues, nameEvidenceByUrl, observedFieldsFor, observedFieldsOn, observedKeyByUrl, pageFixedDeclsOf, pauseSnaps, semanticAgain, semanticBusy, semanticPlanFor, structuralByUrl, wireRequests } from './semantic-store.js';
import { callSandbox } from './format-worker.js';
import { showTransforms } from './report.js';
import { decodedSpansOf, restoredExtendOf, restoredPosOf } from './selection.js';
import { decorateInline, fixedValuesFor } from './inline-values.js';
import { applyPauseMark } from './pause-rows.js';
import { closeSearchBox, lastPane, renderCodeWithLineNumbers, searchStates } from './code-panes.js';
import { ROW_VIEW_CHARS, ROW_VIEW_MORE, ROW_VIEW_STRONG_CHARS, restoreViewInPool, rowViewWaiting, viewPrefetchFailed } from './view-workers.js';

// ── 还原 ──
/**
 * 2026-12-06 nhsa：验证解码值、预检替换要解析和遍历每个有解码值的脚本（3.4 MB 的 app.js 一次约 3 秒，一整段不响应，解析结果还留在面板里），
 * 原来在面板主线程上算。点加密字段时自动不下断点解码调用栈上的脚本以后，这一步跟着点字段走，改在 Worker 里算：
 * 同样的两个函数、同样的输入（全部解码值、当前文档的全部脚本），结果是普通数据。用的是不下断点解码规划调用的那个 Worker，
 * 规划时解析过的脚本、建过的位置索引接着用。Worker 用不了、出错、5 分钟没算完就照旧在这里算
 */
export async function validateAndDryRun(captures: ReturnType<typeof allCaptures>, scripts: ValidationScript[]): Promise<{ report: ReturnType<typeof validateCaptures>; dry: Awaited<ReturnType<typeof dryRunReplacements>> }> {
  type Got = { report: ReturnType<typeof validateCaptures>; dry: Awaited<ReturnType<typeof dryRunReplacements>>; dryKeys?: Record<string, string> };
  let got: Got | null = null;
  try { got = (await session.manualPanel?.offThread<Got>({ op: 'validate-dry', captures, scripts }, 300_000)) ?? null; } catch { got = null; }
  if (got && got.dry && Array.isArray(got.dry.candidates)) {
    // 各脚本候选的摘要（Worker 里算好的）：生成还原视图时的缓存键不用在主线程上把几十 MB 的候选再写一遍 JSON
    if (got.dryKeys && typeof got.dryKeys === 'object') dryKeysOf.set(got.dry, got.dryKeys);
    return { report: got.report, dry: got.dry };
  }
  const report = validateCaptures(captures, scripts);
  return { report, dry: await dryRunReplacements(report, scripts) };
}
async function runtimeForView(script: Script): Promise<RuntimeForView> {
  const live = currentValidationScripts();
  const matches = live.filter((s) => s.url === script.url && s.source === script.source);
  if (matches.length !== 1) {
    return {
      script: { scriptId: '(无运行时脚本)', url: script.url, source: script.source },
      dry: null,
      note: matches.length === 0
        ? '没有对应的运行时脚本（URL 与源码都相同），视图只含静态化简'
        : `有 ${matches.length} 个 URL 与源码都相同的运行时脚本，无法唯一确定，视图只含静态化简`,
    };
  }
  const { dry } = await validateAndDryRun(allCaptures(), live);
  return { script: matches[0], dry, note: '' };
}
let viewSeq = 0;

// ── 还原视图按参数复用（2026-12-05 qcc） ──
/**
 * qcc 上刷新页面后点一次字段，要把调用栈上几个 1～2 MB 脚本的还原视图重新生成一遍（实测 qccd 12～15 秒、vendor 7～9 秒），
 * 而这些脚本的地址和源码与刷新前完全相同。还原视图只由参数决定（buildRestoredViewFromParams 是参数的纯函数，沙箱页与 Worker 算出的一样），
 * 所以按参数的完整 SHA-256（整份参数，不抽样）把生成过的视图留着，页面刷新不清；参数完全相同就直接用，任何一项不同照旧重算。
 * 源码、试运行结果、eval 证据、改名计划、定值与全局值（连同跨加载的判定 stable / differs / unconfirmed）、可读名字设置、观测字段、
 * 摘要核对结果都在参数里：刷新后读到的值不同而撤回的定值，参数随之不同，不会用到旧视图。
 * 运行时脚本编号每次加载都不同：这个脚本自己没有运行时候选时，视图只在 scriptId 一项回显编号（运行时替换为空），键里不放编号，取出时换成这次的；
 * 有运行时候选时编号进键（候选按编号归属，换了加载就不会命中）。试运行结果里别的脚本的候选不进这个脚本的视图（buildRestoredView 按编号筛掉），也不进键。
 * 参数里有写不成 JSON 的值（Map、类型化数组、NaN、Date 等）时不复用。按估计大小设上限，超出时丢掉最久没用的；「清理这个网站的缓存」一并清掉
 */
const VIEW_CACHE_MAX_BYTES = 192 * 1024 * 1024;
const VIEW_CACHE_MAX_ENTRIES = 32;
export const viewCache = new Map<string, { view: RestoredView; bytes: number }>();
export let viewCacheBytes = 0;
export const viewCacheStats = { hits: 0, misses: 0, skipped: 0 };
/** 估计一份视图占的内存（字节）：代码、行映射、位置映射和转换记录 */
function viewBytes(v: RestoredView): number {
  return v.code.length * 2 + (v.lineOrigins?.length ?? 0) * 8 + (v.posMap?.byteLength ?? 0) + (v.posExtend?.byteLength ?? 0) + (v.changes?.length ?? 0) * 300;
}
/**
 * 预检结果里各脚本自己那些候选的摘要（core/view-key.ts 的 dryKeysByScript），由算出它们的 Worker 一起给回来（validateAndDryRun）；
 * 键是那一份预检结果对象本身
 */
const dryKeysOf = new WeakMap<object, Record<string, string>>();
/**
 * 源码的摘要：同一份源码只算一次（几次生成视图用的都是同一份）。键就是源码本身，留着它就留着那份源码：
 * 只留最近的 SOURCE_DIGEST_MAX 份（刷新后旧的源码不该因为这里一直占着内存；算一份 3.4 MB 的也只要几毫秒）
 */
const SOURCE_DIGEST_MAX = 4;
const sourceDigests = new Map<string, string>();
async function sourceDigest(src: string): Promise<string> {
  const got = sourceDigests.get(src);
  if (got) return got;
  const d = await sha256Hex(src);
  if (sourceDigests.size >= SOURCE_DIGEST_MAX) sourceDigests.delete(sourceDigests.keys().next().value as string);
  sourceDigests.set(src, d);
  return d;
}
/**
 * 视图参数的键；parts 是各项参数的摘要（诊断用：没命中时看是哪一项变了）。参数里有写不成 JSON 的值时返回 null（不复用）。
 * 2026-12-06 源码和候选只放摘要（见 core/view-key.ts）：nhsa 的 app.js 原来这一步在主线程上 927 ms
 */
async function viewCacheKey(params: { script: ValidationScript; dryRunResult: RuntimeForView['dry'] } & Record<string, unknown>): Promise<{ key: string; parts: Record<string, string> } | null> {
  const self = params.script.scriptId;
  const dry = params.dryRunResult;
  const own = dry ? dry.candidates.filter((c) => c.scriptId === self) : [];
  const pre = dry ? dryKeysOf.get(dry) : undefined;
  const ownKey = pre && (self in pre || own.length === 0) ? (pre[self] ?? await candidatesKey([])) : await candidatesKey(own);
  if (!ownKey) return null;
  const norm: Record<string, unknown> = {
    ...params,
    script: { ...params.script, scriptId: own.length ? self : '', source: 'sha256:' + await sourceDigest(params.script.source) },
    dryRunResult: 'sha256:' + ownKey,
  };
  const parts: Record<string, string> = {};
  const pieces: string[] = [];
  for (const k of Object.keys(norm)) {
    const s = plainJson(norm[k]);
    if (s === null) return null; // BigInt、循环引用、不是纯数据
    pieces.push(JSON.stringify(k) + ':' + s);
    parts[k] = s.length > 200_000 ? 'len ' + s.length : fnv32(s);
  }
  return { key: await sha256Hex('{' + pieces.join(',') + '}'), parts };
}
function viewCacheGet(key: string, scriptId: string): RestoredView | null {
  const e = viewCache.get(key);
  if (!e) return null;
  // 最近用过的排到最后（超出上限时从前面丢）
  viewCache.delete(key);
  viewCache.set(key, e);
  return e.view.scriptId === scriptId ? e.view : { ...e.view, scriptId };
}
function viewCachePut(key: string, view: RestoredView): void {
  const bytes = viewBytes(view);
  if (bytes > VIEW_CACHE_MAX_BYTES / 2) return;
  const old = viewCache.get(key);
  if (old) { viewCacheBytes -= old.bytes; viewCache.delete(key); }
  viewCache.set(key, { view, bytes });
  viewCacheBytes += bytes;
  for (const [k, e] of viewCache) {
    if (viewCacheBytes <= VIEW_CACHE_MAX_BYTES && viewCache.size <= VIEW_CACHE_MAX_ENTRIES) break;
    if (k === key) continue;
    viewCache.delete(k);
    viewCacheBytes -= e.bytes;
  }
}
export function clearViewCache(): void {
  viewCache.clear();
  viewCacheBytes = 0;
}
/** 正在生成的还原视图（按脚本，不论是谁发起的；同一脚本先后发起了几次时记的是最后一次） */
export const viewInFlight = new Map<Script, Promise<unknown>>();
/** 还原后代码那一栏没有视图时的提示：还没生成过；正在生成（跳到定义时先在原始代码里标出了位置，见 jumpToFunction） */
export const RECOVERED_EMPTY = '点击 "还原" 按钮处理该脚本';
export const RECOVERED_PENDING = '正在生成还原视图…';
export function refreshRestoredView(script: Script, rt?: RuntimeForView, pool = false): Promise<{ view: RestoredView; rt: RuntimeForView; committed: boolean }> {
  const p = refreshRestoredViewRun(script, rt, pool);
  viewInFlight.set(script, p);
  const done = (): void => { if (viewInFlight.get(script) === p) viewInFlight.delete(script); };
  p.then(done, done);
  return p;
}
async function refreshRestoredViewRun(script: Script, rt?: RuntimeForView, pool = false): Promise<{ view: RestoredView; rt: RuntimeForView; committed: boolean }> {
  const seq = ++viewSeq;
  viewSeqOf.set(script, seq);
  const logEntry: (typeof viewLog)[number] = { seq, url: script.url, t0: Date.now(), plan: semanticPlanFor(script.url).length };
  viewLog.push(logEntry);
  if (viewLog.length > 60) viewLog.shift();
  try {
    const r = await refreshRestoredViewInner(script, seq, rt, pool);
    logEntry.t1 = Date.now(); logEntry.committed = r.committed; logEntry.renames = r.view.semanticRenames?.length ?? 0;
    return r;
  } catch (e: any) {
    logEntry.t1 = Date.now(); logEntry.error = String(e && e.message ? e.message : e).slice(0, 200);
    throw e;
  }
}
/** 生成还原视图的参数：这个脚本的源码，和现在手里的全部运行时证据 */
function viewParams(script: Script, runtime: RuntimeForView, fixedUsed: ReturnType<typeof fixedValuesFor>) {
  return { script: runtime.script, dryRunResult: runtime.dry, evalEvidence: evalEvidenceByUrl.get(script.url) ?? [], semanticPlan: semanticPlanFor(script.url), fixedValues: fixedUsed, fixedGlobals: fixedGlobalsFor(script), readableNames: readableNamesOn(), observedFields: observedFieldsFor(script.url), cryptoVectors: cryptoVectorsFor(script) };
}
/** 正在后台先备着的还原视图（按参数的摘要，见 warmView） */
const viewWarming = new Map<string, Promise<RestoredView | null>>();
/**
 * 在后台把还原视图先算好、只放进 viewCache：不换右栏，列出来的行照旧按原文写行号。用户点了要看时，参数没变就直接用；
 * 中间又读到了新的值（参数变了）就照常重新生成
 */
async function warmView(script: Script): Promise<void> {
  if (typeof script.recovered === 'string' || viewInFlight.has(script)) return;
  const runtime = await runtimeForView(script);
  const params = viewParams(script, runtime, fixedValuesFor(script));
  const key = (await viewCacheKey(params).catch(() => null))?.key;
  if (!key || viewCache.has(key) || viewWarming.has(key) || typeof script.recovered === 'string' || viewInFlight.has(script)) return;
  const t0 = performance.now();
  const run = restoreViewInPool(params, script.source.length).then((view) => {
    viewCachePut(key, view);
    rtLog('info', '还原视图先在后台备好了：' + shortUrl(script.url) + '（' + Math.round(performance.now() - t0) + ' ms）');
    return view;
  }, () => null).finally(() => { viewWarming.delete(key); });
  viewWarming.set(key, run);
  await run;
}
async function refreshRestoredViewInner(script: Script, seq: number, rt?: RuntimeForView, pool = false): Promise<{ view: RestoredView; rt: RuntimeForView; committed: boolean }> {
  const runtime = rt ?? await runtimeForView(script);
  const fixedUsed = fixedValuesFor(script);
  // 第 3 项：断点时为 eval 字符串里的调用查到的值（页面缓存或已核对的沙箱），用于 eval 后面的注释
  const params = viewParams(script, runtime, fixedUsed);
  // 参数与之前生成过的某一次完全相同（例如刷新页面后、源码没变）：直接用那一次的视图（见 viewCache）
  const cacheKey = await viewCacheKey(params).catch(() => null);
  const logEntry = viewLog.find((x) => x.seq === seq);
  if (logEntry && cacheKey) { logEntry.key = cacheKey.key.slice(0, 12); logEntry.parts = cacheKey.parts; }
  // 正在后台备着的就是这一份：等它算完
  const warm = cacheKey ? await viewWarming.get(cacheKey.key) : null;
  const cached = cacheKey ? viewCacheGet(cacheKey.key, runtime.script.scriptId) ?? warm ?? null : null;
  if (cacheKey) viewCacheStats[cached ? 'hits' : 'misses']++; else viewCacheStats.skipped++;
  let view: RestoredView;
  if (cached) {
    view = cached;
    if (logEntry) logEntry.reused = true;
    rtLog('info', '还原视图与之前生成的那一次参数完全相同，直接用：' + shortUrl(script.url));
  } else if (pool) {
    // 几个脚本同时生成时在 Worker 池里算（见 restoreViewInPool）；不行就照旧在沙箱页里算
    const tPool = performance.now();
    try {
      view = await restoreViewInPool(params, script.source.length);
      rtLog('info', '还原视图已在后台生成：' + shortUrl(script.url) + '（' + Math.round(performance.now() - tPool) + ' ms）');
    } catch (err: any) {
      rtLog('info', '还原视图改在沙箱页里生成（' + String(err?.message ?? err) + '）：' + shortUrl(script.url));
      view = await callSandbox('restore-view', params);
    }
  } else view = await callSandbox('restore-view', params);
  if (cacheKey && !cached) viewCachePut(cacheKey.key, view);
  if (viewSeqOf.get(script) !== seq) { if (pool) rtLog('info', '还原视图没有采用（这个脚本又发起了一次生成）：' + shortUrl(script.url)); return { view, rt: runtime, committed: false }; }
  script.recovered = view.code;
  if (view.posMap) restoredPosOf.set(script, view.posMap);
  if (view.posExtend) restoredExtendOf.set(script, view.posExtend);
  decodedSpansOf.set(script, runtime.dry ? runtime.dry.candidates.filter((c) => c.scriptId === runtime.script.scriptId).map((c) => ({ start: c.start, end: c.end, text: c.replacement })) : []);
  (script as any)._recoveredOrigins = view.lineOrigins;
  (script as any)._recoveredHl = (view as { hl?: Uint8Array }).hl;
  (script as any)._semanticRenames = view.semanticRenames ?? [];
  (script as any)._conditionTexts = view.conditionTexts ?? {};
  (script as any)._cryptoConstants = view.cryptoConstants ?? [];
  (script as any)._fixedBindings = view.fixedBindings ?? [];
  // 2026-11-30 用户：行尾已显示 _0x528173 = "…"，右栏却没换。断点时先读到值，那时右栏还没解码，认不出它是 key 的来源，
  // 不在 cryptoConstants 里；解码后的这次视图认出来了，但给值用的是上一份名单。新名单里有已读到值、这次没给的定值时，再算一次
  // （第二次用的就是新名单，名单不再变，不会循环）
  const usedAt = new Set(fixedUsed.map((f) => f.declStart));
  if (fixedValuesFor(script).some((f) => !usedAt.has(f.declStart))) scheduleSemanticRefresh(script.url);
  script.transforms = view.changes;
  // 2026-12-04 路线第 6 项：认出的 JSVMP 解释器（「虚拟机」页列出、记录时用）
  (script as any)._interpreters = view.interpreters ?? [];
  if (session.activeScript === script) session.vmPanel?.refresh();
  script.stats = {
    runtime: view.runtime.applied.length, static: view.changes.length - view.runtime.applied.length,
    dispatchCount: view.changes.filter(c => c.rule === 'fixed-dispatch').length,
    note: runtime.note, excludedRules: view.excludedRules, dispatchRejections: view.dispatchRejections, objectRejections: view.objectRejections, provenObjects: view.provenObjects,
  };
  saveScriptsToCache();
  if (session.activeScript === script) renderRestoredView(script);
  // 2026-12-02 路线第 3 项：名字像标准摘要的函数，在页面里用 "abc" 核对（结果交回来再生成一次，右栏那一行写明）
  if (view.hashCandidates?.length) void checkHashVectorsSoon(script, view.hashCandidates);
  return { view, rt: runtime, committed: true };
}

// ── 2026-12-02 路线第 3 项（docs/ROADMAP.md）：名字像标准摘要的函数用固定输入核对（Skill：crypto-patterns.md「Fixed-input validation loop」） ──
// 结果按脚本记下（页面刷新时清空）；这次没法调用的（闭包里的函数、没有暂停）不记，下次生成还原视图时再试
export const cryptoVectorsBy = new Map<string, CryptoVectorResult[]>();
const hashCheckBusy = new Set<string>();
export const cvKey = (s: Script): string => s.url + ':' + s.source.length;
export function cryptoVectorsFor(s: Script): CryptoVectorResult[] { return cryptoVectorsBy.get(cvKey(s)) ?? []; }
async function checkHashVectorsSoon(script: Script, cands: RestoredView['hashCandidates']): Promise<void> {
  const key = cvKey(script);
  const todo = cands.filter((c) => !cryptoVectorsFor(script).some((h) => h.at === c.at && h.label === c.label));
  if (!session.manualPanel || todo.length === 0 || hashCheckBusy.has(key)) return;
  hashCheckBusy.add(key);
  try {
    const items = todo.map((c) => ({ ...c, name: c.expression ? null : (/^[\p{L}_$][\p{L}\p{N}_$]*/u.exec(script.source.slice(c.at, c.at + 200))?.[0] ?? null) }));
    // 调试器看到的这个脚本（与 resolveSelectedRuntimeScript 一样按 URL 与源码对，不用 Script 自己记的编号：从网络收进来的脚本没有）
    const live = [...discoveredScripts.values()].find((d) => !retiredScriptIds.has(d.scriptId) && d.url === script.url && d.source === script.source);
    const res = await session.manualPanel.checkHashVectors({ url: script.url, source: script.source, scriptId: live?.scriptId ?? script.scriptId }, items);
    const fresh = res.filter((r) => r.reason !== 'pending');
    if (fresh.length === 0) return;
    cryptoVectorsBy.set(key, [...cryptoVectorsFor(script), ...fresh]);
    for (const r of fresh) rtLog(r.result === 'different' ? 'warn' : 'info', '摘要核对：' + r.label + '("abc") ' + (r.result === 'standard' ? '与标准 ' + r.algo + ' 相同' : r.result === 'different' ? '= ' + r.got + '，与标准 ' + r.algo + ' 不同' : '没做成：' + r.reason));
    void refreshRestoredView(script);
  } finally {
    hashCheckBusy.delete(key);
  }
}
export function renderRestoredView(script: Script): void {
  const st = script.stats ?? {};
  renderCodeWithLineNumbers(codeRecovered, script.recovered as string, { key: script.url + '|rec', origins: (script as any)._recoveredOrigins ?? null }, (script as any)._recoveredHl);
  markSandboxValues(script);
  decorateInline();
  statsRecovered.textContent = typeof st.runtime === 'number'
    ? `${formatBytes((script.recovered as string).length)} | 运行时替换 ${st.runtime} 处 · 静态化简 ${st.static} 处`
    : `${formatBytes((script.recovered as string).length)} | ${script.transforms?.length || 0} 次转换`;
  if (st.dispatchCount) statsRecovered.textContent += ` · 控制流展开 ${st.dispatchCount} 处`;
  statsRecovered.title = st.excludedRules
    ? '未纳入视图的规则：\n' + st.excludedRules.map((r: any) => `${r.rule}：${r.reason}`).join('\n') + (st.note ? '\n\n' + st.note : '')
    : '';
  if (st.dispatchRejections?.length) {
    const reasons = st.dispatchRejections.map((r: RestoredView['dispatchRejections'][number]) =>
      `L${r.line}:${r.column} ${r.message}（${r.code}）`);
    statsRecovered.title += '\n\n保留原结构的调度循环：\n' + reasons.join('\n');
  }
  if (st.provenObjects?.length) {
    const first = st.provenObjects[0];
    statsRecovered.title += '\n\n已证明只读并替换的对象映射：' + st.provenObjects.map((p: RestoredView['provenObjects'][number]) => `${p.object}（L${p.line}）`).join('、')
      + '\n前提：' + first.assumptions.join('；');
  }
  if (st.objectRejections?.length) {
    const reasons = st.objectRejections.map((r: RestoredView['objectRejections'][number]) =>
      `L${r.line}:${r.column} ${r.object}：${r.message}（${r.code}）`);
    statsRecovered.title += '\n\n未替换的对象映射（证明不了只读）：\n' + reasons.join('\n');
  }
  showTransforms(script.transforms || []);
  btnCopyRecovered.disabled = false;
  applyPauseMark(script, 'soft');
}
/**
 * 没有还原视图就生成一个（在 Worker 池里，几个脚本能同时算）；已经在生成的等那一次。
 * 返回后 sc.recovered 可能仍然没有（生成失败）：调用的地方按没有还原视图处理
 */
export async function ensureRestoredView(sc: Script): Promise<void> {
  // 这个脚本正在生成（不论是这里发起的、点「还原」还是断点自动应用发起的）就等那一次，不另外发起——后发起的会顶掉先发起的，
  // 用户点「还原」的那一次就白算了；没有在生成的才自己发起。等的那一次失败或者被顶掉了，再来一轮
  for (let i = 0; i < 4 && typeof sc.recovered !== 'string'; i++) {
    const running = viewInFlight.get(sc);
    if (running) await running.catch(() => undefined);
    else await refreshRestoredView(sc, undefined, true);
  }
}
/**
 * 几个脚本的还原视图一起生成：大的先开始。实测总时间由最大的那个脚本决定（5776-….js 一个就要 3.3 秒），
 * 它排在后面等 Worker 空出来的话，前面白等的时间都加在它头上
 */
export function ensureRestoredViews(list: Script[]): void {
  for (const sc of [...list].sort((a, b) => b.source.length - a.source.length)) {
    if (typeof sc.recovered === 'string' || viewPrefetchFailed.has(sc)) continue;
    void ensureRestoredView(sc).catch(() => { viewPrefetchFailed.add(sc); });
  }
}
let rowViewTimer: number | null = null;
export function prefetchRowView(sc: Script, strong: boolean): void {
  if (typeof sc.recovered === 'string' || sc.source.length > (strong ? ROW_VIEW_STRONG_CHARS : ROW_VIEW_CHARS)) return;
  rowViewWaiting.set(sc, strong || rowViewWaiting.get(sc) === true);
  // 等这一批行都列出来：绿色的那一行不一定在最前
  rowViewTimer ??= window.setTimeout(() => {
    rowViewTimer = null;
    const all = [...rowViewWaiting];
    rowViewWaiting.clear();
    const first = all.filter((x) => x[1]).map((x) => x[0]), more = all.filter((x) => !x[1]).map((x) => x[0]).slice(0, ROW_VIEW_MORE);
    const make = (list: Script[]): Promise<unknown> => Promise.all(list.map((x) => warmView(x).catch(() => undefined)));
    void make(first).then(() => make(more));
  }, 150);
}

// ── Phase 5：变量语义命名。断点处的变量值与页面实际发出的请求字段对照（只在内存里比较，证据只记字段名、请求和长度） ──
let snapSeq = 0;
let semanticRefresh: ReturnType<typeof setTimeout> | null = null;
/** 新证据加入后返回新增条数 */
function addNameEvidence(url: string, list: NameEvidence[]): number {
  let m = nameEvidenceByUrl.get(url);
  if (!m) { m = new Map(); nameEvidenceByUrl.set(url, m); }
  let added = 0;
  for (const e of list) {
    const k = [e.declStart, e.pauseId, e.request, e.where, e.path, e.match].join('|');
    if (!m.has(k)) { m.set(k, e); added++; }
  }
  if (added > 0) scheduleSemanticRefresh(url);
  return added;
}
function runSemanticRefresh(sc: Script): void {
  if (semanticBusy.has(sc)) { semanticAgain.add(sc); return; }
  semanticBusy.add(sc);
  const t0 = Date.now();
  void refreshRestoredView(sc)
    .then((r) => { if (r.committed) rtLog('info', '按请求证据更新了右栏：' + (r.view.semanticRenames?.length ?? 0) + ' 个变量改了名（' + (Date.now() - t0) + 'ms）'); })
    // 出错不再静默：记到 Runtime 日志，下次刷新再算
    .catch((e: any) => { rtLog('warn', '变量命名的右栏刷新失败：' + String(e && e.message ? e.message : e)); })
    .finally(() => {
      semanticBusy.delete(sc);
      if (semanticAgain.delete(sc)) runSemanticRefresh(sc);
    });
}
export function scheduleSemanticRefresh(url: string): void {
  if (semanticRefresh) clearTimeout(semanticRefresh);
  semanticRefresh = setTimeout(() => {
    semanticRefresh = null;
    // 只重算已经有还原视图的脚本；其余脚本下次打开时带上证据
    for (const sc of scripts) if (sc.url === url && sc.recovered) runSemanticRefresh(sc);
  }, 150);
}
export function recordGlobalValues(url: string, list: GlobalValue[], gone: string[] = []): void {
  let m = globalValuesByUrl.get(url);
  if (!m) { m = new Map(); globalValuesByUrl.set(url, m); }
  let fresh = false;
  // 2026-12-04 DeepSeek 复核问题 2：之前读到字符串，这次读到的是对象（或被删掉）：同样算两次读到的不同，撤回
  for (const name of gone) {
    const prev = m.get(name);
    if (prev && !prev.changed) { prev.changed = true; fresh = true; }
  }
  for (const v of list) {
    const prev = m.get(v.name);
    if (!prev) {
      if (m.size >= 2000) continue;
      m.set(v.name, { value: v.value, kind: v.kind, truncated: v.truncated, changed: false, ...(v.from ? { from: v.from } : {}) });
      if (!v.truncated) fresh = true;
    } else if (prev.value !== v.value || prev.kind !== v.kind) {
      // 同一次页面加载里读到不同的值：撤回、不再换（值留着最后读到的，供显示）
      if (!prev.changed) fresh = true;
      prev.changed = true;
      prev.value = v.value;
      prev.kind = v.kind;
      prev.truncated = v.truncated;
    }
  }
  if (fresh) scheduleSemanticRefresh(url);
  const sc = scripts.find((x) => x.url === url);
  if (sc) void noteLoads(sc, list.filter((v) => !v.truncated).map((v) => ({ key: globalLoadKey(sc, v.name), value: v.value }))).catch((e: any) => rtLog('warn', '跨页面加载比较页面全局变量失败：' + String(e?.message ?? e)));
}
let loadStoreSave: ReturnType<typeof setTimeout> | null = null;
/** 断点读到来自页面的定值：记下这次加载的哈希；结论变了（unconfirmed → stable / differs）时重算右栏 */
export async function noteLoadValues(script: Script, list: { declStart: number; value: string; truncated: boolean }[]): Promise<void> {
  const want = pageFixedDeclsOf(script);
  await noteLoads(script, list.filter((v) => want.has(v.declStart) && !v.truncated).map((v) => ({ key: loadKeyOf(script, v.declStart), value: v.value })));
}
/** 按键记下这次页面加载读到的值的哈希（定值按声明位置，页面全局变量按名字）；结论变了时重算右栏 */
async function noteLoads(script: Script, vals: { key: string; value: string }[]): Promise<void> {
  if (!vals.length) return;
  // 「之前」取在读入存储之前：面板刚打开时右栏按 unconfirmed 算的，存储里已是 stable 的也要重算一次
  const befores = new Map(vals.map((v) => [v.key, loadStatus(v.key)]));
  const recs = await ensureLoadStore();
  let changed = false;
  for (const v of vals) {
    const key = v.key;
    const before = befores.get(key);
    const hv = await hashValue(v.value);
    const r = recs[key];
    if (!r) recs[key] = { h: hv, loads: [session.pageLoadId], differs: false };
    else if (r.h !== hv) { r.differs = true; r.h = hv; if (!r.loads.includes(session.pageLoadId)) r.loads.push(session.pageLoadId); }
    else if (!r.loads.includes(session.pageLoadId)) { r.loads.push(session.pageLoadId); if (r.loads.length > 5) r.loads.shift(); }
    if (loadStatus(key) !== before) changed = true;
  }
  const keys = Object.keys(recs);
  if (keys.length > 3000) for (const k of keys.slice(0, keys.length - 3000)) delete recs[k];
  if (loadStoreSave) clearTimeout(loadStoreSave);
  const store = session.loadStore;
  loadStoreSave = setTimeout(() => { loadStoreSave = null; if (store) void chrome.storage.local.set({ [store.key]: store.recs }); }, 800);
  if (changed) scheduleSemanticRefresh(script.url);
}
/** DevTools 网络记录里的 XHR / fetch（以及带正文的其他请求）：拆成字段，与已有的断点值对照 */
export function recordWireRequest(entry: any): void {
  const req = entry && entry.request;
  if (!req || typeof req.url !== 'string' || !/^https?:/i.test(req.url)) return;
  const type = String(entry._resourceType || '').toLowerCase();
  if (!(type === 'xhr' || type === 'fetch' || (req.postData && req.postData.text))) return;
  const fields = extractWireFields(req);
  if (fields.length === 0) return;
  const label = requestLabel(req);
  wireRequests.push({ label, fields });
  if (wireRequests.length > MAX_WIRE) wireRequests.shift();
  for (const snap of pauseSnaps) addNameEvidence(snap.url, matchPauseValues(snap.id, snap.values, label, fields));
}
export function recordPauseValues(url: string, data: { values: ResolvedPauseValue[]; structural: StructuralItem[]; pause?: number; fieldValues?: ResolvedPauseValue[] }): number {
  if (typeof data.pause === 'number') {
    // 2026-11-30 用户：「config.method 的值是 post，第一次就能定下来，直接替换」。读到 1 次就在右栏直接替换，以后读到不同的值撤回；
    // Runtime 日志写明哪些字段换了、哪些撤回了（过程看得见）
    const fv = data.fieldValues ?? data.values;
    let acc = fieldObsByUrl.get(url);
    if (!acc) { acc = new Map(); fieldObsByUrl.set(url, acc); }
    const fkey = (f: { declStart: number; field: string }) => f.declStart + '|' + f.field;
    const before = new Map(observedConstantFields(acc).map((f) => [fkey(f), f]));
    recordFieldObservations(acc, data.pause, fv);
    const nowList = observedConstantFields(acc);
    const now = new Map(nowList.map((f) => [fkey(f), f]));
    // 读到的次数变了不重算（只有替换的字段或值变了才重算右栏）
    const key = nowList.map((f) => fkey(f) + '|' + f.kind + '|' + f.value).join(',');
    if (observedFieldsOn() && key !== (observedKeyByUrl.get(url) ?? '')) { observedKeyByUrl.set(url, key); scheduleSemanticRefresh(url); }
    if (observedFieldsOn()) {
      const nameAt = new Map<number, string>();
      for (const v of fv) nameAt.set(v.declStart, v.name);
      const label = (f: { declStart: number; field: string }) => (nameAt.get(f.declStart) ?? '?') + '.' + f.field;
      const added: string[] = [];
      const withdrawn: string[] = [];
      for (const [k, f] of now) if (!before.has(k) && nameAt.has(f.declStart)) added.push(label(f) + ' = ' + fieldValueText(f.value, f.kind, 40));
      for (const [k, f] of before) if (!now.has(k)) withdrawn.push(label(f));
      const list = (xs: string[]) => xs.slice(0, 6).join('、') + (xs.length > 6 ? ' 等 ' + xs.length + ' 个' : '');
      if (added.length) rtLog('info', '字段值：' + list(added) + ' 按断点读到的值在右栏直接替换（代码里写过这个字段、或对象可能被别处改写的除外，见转换报告；以后读到不同的值会撤回）');
      if (withdrawn.length) rtLog('info', '字段值：' + list(withdrawn) + ' 这次读到的值与之前不同，撤回替换，右栏恢复成读取');
    }
  }
  const values = data.values;
  let st = structuralByUrl.get(url);
  if (!st) { st = new Map(); structuralByUrl.set(url, st); }
  let newStructural = false;
  for (const x of data.structural) if (!st.has(x.declStart)) { st.set(x.declStart, x); newStructural = true; }
  if (newStructural) scheduleSemanticRefresh(url);
  const snap = { url, id: ++snapSeq, values };
  pauseSnaps.push(snap);
  if (pauseSnaps.length > MAX_SNAPS) pauseSnaps.shift();
  let n = 0;
  for (const w of wireRequests) n += addNameEvidence(url, matchPauseValues(snap.id, values, w.label, w.fields));
  return n;
}
export function openSearch(): void {
  const recoveredVisible = codeRecovered.textContent && codeRecovered.textContent !== RECOVERED_EMPTY && codeRecovered.textContent !== RECOVERED_PENDING;
  let id = lastPane ?? (recoveredVisible ? 'recovered' : 'original');
  // 那一栏看不见（单栏切到了另一栏、源码布局没有原始代码栏）：在看得见的那一栏里搜
  if (searchStates[id].pre.clientHeight === 0 && searchStates[id === 'recovered' ? 'original' : 'recovered'].pre.clientHeight > 0) id = id === 'recovered' ? 'original' : 'recovered';
  const other = id === 'recovered' ? 'original' : 'recovered';
  closeSearchBox(other, false);
  const target = searchStates[id];
  target.input.closest('.code-panel')?.classList.add('searching');
  target.input.focus();
  target.input.select();
}
