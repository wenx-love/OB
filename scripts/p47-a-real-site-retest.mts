// A（2026-11-30）：真实站点整体复测。用 qccqcc 归档 hpailist-2（run-20261128T0454Z）离线重放「用户在 _0x12a8a3 下断点 → 自动分析 → 右栏」，
// 统计 S/T/V/O 等加上以后，823 个参考解码位置里还剩多少没解出来、各是什么原因。不访问网站。
//
// 真实的部分：归档脚本字节；L1 真机运行 j-20261128-06 里页面实际解出的值（作为断点时页面缓存里已有的值）；
//             产品的静态发现、调用点收集与排序、缓存规则证明、planManualCapture / buildManualCapture、沙箱切片与核对、
//             validateCaptures / dryRunReplacements / buildRestoredView（与面板、扩展沙箱页调用的是同一批函数）。
// 替身的部分：①页面缓存 = L1 捕获窗口里观测到的实参与返回值（真实断点时缓存里只会更多，因为页面加载阶段的调用也在里面）；
//             ②绑定指纹探针直接取静态指纹（用户真机验收 M/T 时探针已通过）；③扩展沙箱页的隔离 iframe 换成 node:vm（跑的是同一段 buildSandboxEval 代码）。
//             ④变量语义命名、定值、分支走向要读暂停帧作用域，不在这里重放（它们不影响解码位置）。
// 评分：逐位置对照 DeepSeek 独立参考 reference/call-sites.json 与 expected-classification.json（不取自 OB-Recover）。
//
// Usage: RUN_NO=<id> [CACHE=l1|none|min3] npx tsx scripts/p47-a-real-site-retest.mts
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import vm from 'node:vm';
import * as t from '@babel/types';
import { parse } from '@babel/parser';
import { discoverDecoders } from '../src/core/decoder-discovery.ts';
import { computeCapturePlan } from '../src/core/capture-plan.ts';
import { parseCode } from '../src/core/parser.ts';
import { planManualCapture, buildManualCapture, collectDecoderCallSites, rankCallSitesForPause, MANUAL_SEQ_BASE } from '../src/core/manual-capture-convert.ts';
import { cacheReadPlanFor } from '../src/core/cache-read.ts';
import { planSandboxProgram, buildSandboxEval, crossCheckSandbox } from '../src/core/sandbox-decode.ts';
import { validateCaptures } from '../src/core/capture-validation.ts';
import { dryRunReplacements } from '../src/core/replacement-dryrun.ts';
import { buildRestoredView } from '../src/core/restored-view.ts';
import { listEvalDecoderCalls, type EvalArgEvidence } from '../src/core/eval-annotate.ts';

const RUN_NO = String(process.env.RUN_NO || Date.now());
if (!/^[\w-]+$/.test(RUN_NO)) throw new Error('Invalid RUN_NO');
const CACHE = process.env.CACHE || 'l1';
const DIR = 'test/fixtures/real-ob-sites/l1-qccqcc-hangzhou/run-20261128T0454Z/';
const OUT = 'test/acceptance/p47-a-retest-' + RUN_NO + '.json';
// 与 manual-panel.ts 相同的上限
const MAX_BATCH_EVAL = 60, MAX_DEP_READS = 2000, MAX_REST_READS = 5000, MAX_SANDBOX_CROSS_CHECK = 300;

const source = readFileSync(DIR + 'script.js', 'utf8');
const sha = createHash('sha256').update(source).digest('hex');
const raw = JSON.parse(readFileSync(DIR + 'observed/raw-run.j-20261128-06.json', 'utf8'));
const ref = JSON.parse(readFileSync(DIR + 'reference/call-sites.json', 'utf8'));
const cls = JSON.parse(readFileSync(DIR + 'reference/expected-classification.json', 'utf8'));
if (ref.sourceSha256 !== sha || cls.sourceSha256 !== sha) throw new Error('reference does not match archive');
const url = raw.targetScriptUrl as string;
const vs = { scriptId: 's1', source, url, startLine: 0, startColumn: 0 };
const tally = (xs: string[]) => xs.reduce((m: Record<string, number>, k) => ((m[k] = (m[k] || 0) + 1), m), {});
const t0 = performance.now();

// ── 断点：_0x12a8a3 的 case "2"（用户的验收例；单行脚本，行 0） ──
const fnAt = source.indexOf('_0x12a8a3=function');
const pauseAt = source.indexOf('var _0x5d5442=new KJUR', fnAt);
if (fnAt < 0 || pauseAt < 0) throw new Error('pause location not found');
const pause = { lineNumber: 0, columnNumber: pauseAt };

// ── 页面缓存：L1 真机运行里页面实际解出的值（实参 → 返回值） ──
const l1 = raw.steps.engineRaw.captures.filter((c: any) => String(c.scriptId) === String(raw.steps.targetScript.scriptId) && c.captureStatus === 'success' && c.returnValue);
const argKey = (args: any[]) => JSON.stringify(args.map((a) => [a.type, a.value]));
const pageCache = new Map<string, any>();
for (const c of l1) pageCache.set(argKey(c.arguments), c.returnValue);
if (CACHE === 'none') pageCache.clear();
if (CACHE === 'min3') { const keep = [...pageCache.entries()].slice(0, 3); pageCache.clear(); for (const [k, v] of keep) pageCache.set(k, v); }

// ── 与 renderCallSites 相同：静态发现 → 每个高置信度候选收集调用点 → 按暂停位置排序 ──
const ast = parseCode(source);
const disc = discoverDecoders(source, 's1', url);
const cands = disc.candidates.filter((c: any) => !!c.name && c.confidence === 'high');
const seenCall = new Set<string>();
const allChoices: any[] = [];
for (const cand of cands) {
  let entry: any;
  try { const plan = computeCapturePlan(source, cand.location.start, ast); if (plan.supported && plan.entry) entry = plan.entry; } catch { entry = undefined; }
  if (!entry) continue;
  for (const cs of rankCallSitesForPause(vs, collectDecoderCallSites(vs, entry), pause)) {
    const k = cs.call.lineNumber + ':' + cs.call.columnNumber;
    if (seenCall.has(k)) continue;
    seenCall.add(k);
    allChoices.push({ cand, entry, call: cs.call, callText: cs.callText, rank: cs.rank, start: cs.start, distance: cs.distance, via: cs.via });
  }
}
allChoices.sort((a, b) => a.rank - b.rank || a.distance - b.distance);

// ── 与 autoAnalyze 相同的分组（对象映射范围这里不单独分：两组都只读缓存，结果相同，只影响上限） ──
const targets = allChoices.filter((c) => c.rank === 0).slice(0, MAX_BATCH_EVAL);
const targetSet = new Set(targets);
const rest = allChoices.filter((c) => !targetSet.has(c)).slice(0, MAX_DEP_READS + MAX_REST_READS);
const cutByCap = allChoices.length - targets.length - rest.length;

const table = new Map<string, any>();
const siteNote = new Map<string, string>(); // 位置 → 没有取得值的原因
const posKey = (p: any) => p.lineNumber + ':' + p.columnNumber;
let seq = 0;
const waiting: any[] = [];
const cachePlans = new Map<string, any>();
const sourceOf = new Map<string, string>(); // 位置 → cache-read / sandbox
for (const c of [...targets, ...rest]) {
  const ek = posKey(c.entry);
  if (!cachePlans.has(ek)) cachePlans.set(ek, cacheReadPlanFor(vs, c.entry));
  const cp = cachePlans.get(ek);
  const plan = planManualCapture(vs, c.entry, c.cand.name, c.call);
  if (!plan.ok) { siteNote.set(posKey(c.call), 'plan:' + plan.code); continue; }
  if (!cp) {
    // 没有可证明缓存：当前函数里的调用会改为在帧里求值（jsjiami 解码会写缓存，V8 拒绝）；其他位置不求值
    siteNote.set(posKey(c.call), targetSet.has(c) ? 'no-cache-proof:eval-in-frame' : 'no-cache-proof');
    continue;
  }
  const v = pageCache.get(argKey(plan.args));
  if (!v) { waiting.push(c); continue; }
  const built = buildManualCapture(plan, { success: true, result: { type: 'string', value: plan.bindingFingerprint } }, { success: true, result: { type: 'string', value: v.value } }, { scriptUrl: url, seq: MANUAL_SEQ_BASE + (++seq), timestamp: 0 });
  if (!built.ok) { siteNote.set(posKey(c.call), 'build:' + built.code); continue; }
  built.capture.manualSource = 'cache-read';
  table.set(built.capture.key, built.capture);
  sourceOf.set(posKey(c.call), 'cache-read');
}
const fromCache = table.size;

// ── 与 sandboxFill 相同：切出解码代码，先用缓存读到的值核对，再补没执行过的调用 ──
const sandboxLines: string[] = [];
const trusted = new Map<string, any>();
const runSandbox = (code: string): unknown[] => JSON.parse(vm.runInNewContext(code, Object.create(null), { timeout: 20000 }));
{
  const groups = new Map<string, any[]>();
  for (const c of waiting) { const k = posKey(c.entry); if (!groups.has(k)) groups.set(k, []); groups.get(k)!.push(c); }
  for (const list of groups.values()) {
    const plans = list.map((c) => planManualCapture(vs, c.entry, c.cand.name, c.call)).filter((p: any) => p.ok) as any[];
    if (!plans.length) continue;
    const rootName = plans[0].expression.slice(0, plans[0].expression.indexOf('('));
    const prog = planSandboxProgram(source, rootName);
    if (!prog.ok) { sandboxLines.push('沙箱没有运行（' + rootName + '）：' + prog.message); for (const c of list) siteNote.set(posKey(c.call), 'sandbox-plan:' + prog.code); continue; }
    const inSetup = (c: any) => prog.statements.some((s: any) => c.start >= s.start && c.start < s.end);
    for (const c of list) if (inSetup(c)) siteNote.set(posKey(c.call), 'sandbox:in-decoder-setup');
    const biz = list.filter((c) => !inSetup(c));
    const same = plans.filter((p) => p.expression.startsWith(rootName + '(') && biz.some((c) => c.call.lineNumber === p.callLocation.lineNumber && c.call.columnNumber === p.callLocation.columnNumber));
    for (const c of biz) if (!same.some((p) => p.callLocation.columnNumber === c.call.columnNumber && p.callLocation.lineNumber === c.call.lineNumber)) siteNote.set(posKey(c.call), 'sandbox:other-root');
    if (!same.length) continue;
    const fl = plans[0].functionLocation;
    const lit = (v: any) => (v.type === 'string' ? JSON.stringify(v.value) : v.type === 'number' && Number.isFinite(v.value) ? String(v.value) : null);
    const runtime = [...table.values()].filter((c) => c.manualSource === 'cache-read' && c.functionLocation.lineNumber === fl.lineNumber && c.functionLocation.columnNumber === fl.columnNumber).slice(0, MAX_SANDBOX_CROSS_CHECK);
    const crossExprs: string[] = []; const crossRuntime: any[] = [];
    for (const c of runtime) { const parts = c.arguments.map(lit); if (parts.some((x: any) => x === null)) continue; const e = rootName + '(' + parts.join(', ') + ')'; if (crossExprs.includes(e)) continue; crossExprs.push(e); crossRuntime.push(c.returnValue); }
    const ts = performance.now();
    const values = runSandbox(buildSandboxEval(prog, [...crossExprs, ...same.map((p) => p.expression)]));
    const cc = crossCheckSandbox(crossExprs.map((expression, i) => ({ expression, sandbox: values[i], runtime: crossRuntime[i] })));
    if (!cc.trusted) {
      sandboxLines.push('沙箱没有采用（' + rootName + '）：核对一致 ' + cc.matched + '、不一致 ' + cc.mismatched);
      for (const p of same) siteNote.set(posKey(p.callLocation), cc.mismatched ? 'sandbox:cross-check-mismatch' : 'sandbox:too-few-runtime-values');
      continue;
    }
    trusted.set(rootName, prog);
    let filled = 0;
    same.forEach((plan, i) => {
      const v = values[crossExprs.length + i];
      if (typeof v !== 'string' && typeof v !== 'number') { siteNote.set(posKey(plan.callLocation), 'sandbox:no-value'); return; }
      const built = buildManualCapture(plan, { success: true, result: { type: 'string', value: plan.bindingFingerprint } }, { success: true, result: { type: typeof v, value: v } as any }, { scriptUrl: url, seq: MANUAL_SEQ_BASE + (++seq), timestamp: 0 });
      if (!built.ok) { siteNote.set(posKey(plan.callLocation), 'build:' + built.code); return; }
      built.capture.manualSource = 'sandbox';
      built.capture.sandboxCrossChecked = cc.matched;
      table.set(built.capture.key, built.capture);
      sourceOf.set(posKey(plan.callLocation), 'sandbox');
      filled++;
    });
    sandboxLines.push('沙箱（' + rootName + '）：与 ' + cc.matched + ' 个运行时值核对一致，补出 ' + filled + ' 个（' + Math.round(performance.now() - ts) + 'ms）');
  }
}

// ── 与 evalEvidence 相同：eval 字符串里的解码调用（缓存，其次已核对的沙箱） ──
const evalEvidence: EvalArgEvidence[] = [];
const evalCalls = listEvalDecoderCalls(ast as any);
{
  const missing: typeof evalCalls = [];
  for (const call of evalCalls) {
    const v = pageCache.get(argKey(call.args.map((a: any) => ({ type: a === null ? 'null' : typeof a, value: a }))));
    if (v && typeof v.value === 'string') evalEvidence.push({ fn: call.fn, args: call.args, value: v.value, source: 'cache' }); else missing.push(call);
  }
  for (const m of missing) {
    const prog = trusted.get(m.fn);
    if (!prog) continue;
    const [v] = runSandbox(buildSandboxEval(prog, [m.expr]));
    if (typeof v === 'string' || typeof v === 'number') evalEvidence.push({ fn: m.fn, args: m.args, value: v, source: 'sandbox' });
  }
}

// ── 与面板「应用」相同：验证 → 预检 → 同一份还原视图 ──
const tCollect = performance.now();
const captures = [...table.values()];
const tV0 = performance.now();
const report = validateCaptures(captures, [vs], { captureActive: false });
const tV1 = performance.now();
const dry = await dryRunReplacements(report, [vs]);
const tV2 = performance.now();
const view = await buildRestoredView(vs as any, dry, { evalEvidence });
const elapsed = Math.round(performance.now() - t0);
const phases = { collectAndSandbox: Math.round(tCollect - t0), validate: Math.round(tV1 - tV0), dryRun: Math.round(tV2 - tV1), restoredView: Math.round(performance.now() - tV2) };

// ── 逐位置评分 ──
const appliedAt = new Map(view.runtime.applied.map((a: any) => [posKey(a.position), a]));
const dryRejAt = new Map(dry.rejections.map((r: any) => [posKey(r.position), r]));
const viewRejAt = new Map(view.runtime.rejected.map((r: any) => [posKey(r.position), r]));
const groupOf = new Map<string, any>();
for (const g of report.groups as any[]) for (const loc of (g.callLocations || [])) groupOf.set(posKey(loc), g);
const clsAt = new Map(cls.sites.map((s: any) => [posKey(s.position), s]));
const choiceAt = new Map(allChoices.map((c) => [posKey(c.call), c]));
const rows = ref.sites.map((s: any) => {
  const k = posKey(s);
  const expectCat = (clsAt.get(k) as any)?.category;
  const a: any = appliedAt.get(k);
  const want = JSON.stringify(s.returnValue.value);
  let verdict: string; let reason: string | null = null;
  let replacedValue: unknown; try { replacedValue = a ? vm.runInNewContext('(' + a.replaced + ')', Object.create(null)) : undefined; } catch { replacedValue = Symbol('unparsable'); }
  if (a) verdict = expectCat !== 'correct-replacement' ? 'false-replacement:must-reject' : replacedValue === s.returnValue.value ? (a.replaced === want ? 'correct' : 'correct-escaped') : 'false-replacement:wrong-value';
  else {
    verdict = expectCat === 'safe-rejection' ? 'safe-rejection' : 'unresolved';
    const vr: any = viewRejAt.get(k); const dr: any = dryRejAt.get(k);
    reason = vr ? 'apply:' + vr.reasons.map((x: any) => x.code).join('+')
      : dr ? 'dry-run:' + dr.reasons.map((x: any) => x.code).join('+')
      : siteNote.get(k) ?? (!choiceAt.has(k) ? 'not-collected' : sourceOf.has(k) ? 'validation:' + (groupOf.get(k)?.status ?? 'no-group') : 'no-evidence');
  }
  return { position: k, callText: s.callText, expectCat, verdict, source: a ? sourceOf.get(k) ?? null : null, reason, ...(a && a.replaced !== want ? { replacedText: a.replaced.slice(0, 80) } : {}) };
});

// 右栏代码里还剩的东西
const residual = (() => {
  const out = { unicodeEscapes: (view.code.match(/\\u[0-9A-Fa-f]{4}/g) || []).length, cjkChars: (view.code.match(/[一-鿿]/g) || []).length, sourceUnicodeEscapes: (source.match(/\\u[0-9A-Fa-f]{4}/g) || []).length, decoderLikeCalls: 0, decoderLikeSamples: [] as string[], proxyMemberCalls: 0, dispatchSplits: 0, parseError: null as string | null };
  try {
    const a = parse(view.code, { sourceType: 'script', errorRecovery: false, allowReturnOutsideFunction: true });
    const visit = (n: any) => {
      if (!n || typeof n.type !== 'string') return;
      if (t.isCallExpression(n)) {
        const [x, y] = n.arguments;
        if (t.isIdentifier(n.callee) && n.arguments.length === 2 && t.isNumericLiteral(x) && t.isStringLiteral(y)) { out.decoderLikeCalls++; if (out.decoderLikeSamples.length < 8) out.decoderLikeSamples.push(view.code.slice(n.start, n.end)); }
        if (t.isMemberExpression(n.callee) && t.isIdentifier(n.callee.object, { name: '_0x27a7e9' })) out.proxyMemberCalls++;
        if (t.isMemberExpression(n.callee) && t.isStringLiteral(n.callee.computed ? n.callee.property : null as any, { value: 'split' }) && t.isStringLiteral(x, { value: '|' })) out.dispatchSplits++;
        if (t.isMemberExpression(n.callee) && !n.callee.computed && t.isIdentifier(n.callee.property, { name: 'split' }) && t.isStringLiteral(x, { value: '|' })) out.dispatchSplits++;
      }
      for (const key of Object.keys(n)) { if (key === 'loc' || key === 'leadingComments' || key === 'trailingComments') continue; const v = n[key]; if (Array.isArray(v)) v.forEach(visit); else if (v && typeof v === 'object' && typeof v.type === 'string') visit(v); }
    };
    visit(a.program);
  } catch (e: any) { out.parseError = String(e?.message ?? e); }
  return out;
})();

const verdicts = tally(rows.map((r: any) => r.verdict));
const out = {
  schema: 'ob-recover.a-real-site-retest/1',
  runNo: RUN_NO, cacheMode: CACHE, archive: 'run-20261128T0454Z', sourceSha256: sha,
  pause: { function: '_0x12a8a3', case: '"2"', offset: pauseAt },
  baseline: { run: 'j-20261128-06', correct: 90, insufficientEvidence: 733, safeRejection: 0, falseReplacement: 0, note: 'L1 自动捕获：只替换捕获窗口里执行过的调用' },
  pipeline: {
    decoderCandidatesHigh: cands.map((c: any) => c.name), callSitesCollected: allChoices.length, rank0: allChoices.filter((c) => c.rank === 0).length,
    cutByCap, pageCacheEntries: pageCache.size, fromCache, waitingForSandbox: waiting.length, fromSandbox: captures.length - fromCache, sandbox: sandboxLines,
    validation: tally((report.groups as any[]).map((g) => g.status)), dryRun: { candidates: dry.candidates.length, rejections: tally(dry.rejections.flatMap((r: any) => r.reasons.map((x: any) => x.code))) },
    applied: view.runtime.applied.length, applyRejections: tally(view.runtime.rejected.flatMap((r: any) => r.reasons.map((x: any) => x.code))),
    evalCalls: evalCalls.length, evalEvidence: tally(evalEvidence.map((e) => e.source)),
    elapsedMs: elapsed, phasesMs: phases,
  },
  result: {
    referenceSites: rows.length, verdicts,
    correctBySource: tally(rows.filter((r: any) => String(r.verdict).startsWith('correct')).map((r: any) => r.source ?? '?')),
    unresolvedReasons: tally(rows.filter((r: any) => r.verdict === 'unresolved').map((r: any) => r.reason)),
    safeRejectionReasons: tally(rows.filter((r: any) => r.verdict === 'safe-rejection').map((r: any) => r.reason)),
    falseReplacements: rows.filter((r: any) => String(r.verdict).startsWith('false-replacement')).length,
  },
  staticChanges: tally(view.changes.map((c: any) => c.rule)),
  provenObjects: view.provenObjects.map((o: any) => o.object),
  objectRejections: tally(view.objectRejections.map((o: any) => o.code ?? o.reason ?? '?')),
  dispatchRejections: tally(view.dispatchRejections.map((d: any) => d.code ?? d.reason ?? '?')),
  rightPaneResidual: residual,
  unresolvedSamples: rows.filter((r: any) => r.verdict === 'unresolved').slice(0, 20),
  rows,
};
writeFileSync(OUT, JSON.stringify(out, null, 2));
if (process.env.DUMP) writeFileSync(process.env.DUMP, view.code);
const { rows: _r, ...summary } = out;
console.log(JSON.stringify(summary, null, 2));
console.log('wrote ' + OUT);
if (process.env.DUMP) writeFileSync(process.env.DUMP + '.objrej.json', JSON.stringify(view.objectRejections, null, 1));
