/**
 * 任务 A：一次自动捕获只针对所选脚本。
 *
 * 用真实 CaptureEngine（桩传输层）+ 真实 discoverDecoders / computeCapturePlan / selectTargets，
 * 走与 background.onInstrumentation 相同的 handleInstrumentation。受控页 test-pages/capture-scope.html
 * 的 A、B、C 三份脚本做相同文本的 decDec(0x100) 调用、返回不同字符串。
 */
import { describe, it, expect, afterEach } from 'vitest';
import fs from 'node:fs';
import { CaptureEngine, type CaptureTarget } from '../src/extension/debugger/capture-engine.js';
import {
  createScopeState, decideWithSource, filterTargetsToScope, handleInstrumentation, makeScope,
  onScopePageReset, precheckInstrumentation, sourceFingerprint, summarizeScope, type ScopeState,
} from '../src/extension/debugger/capture-scope.js';
import { discoverDecoders } from '../src/core/decoder-discovery.js';
import { computeCapturePlan } from '../src/core/capture-plan.js';
import { parseCode } from '../src/core/parser.js';
import { DEFAULT_STRATEGY, selectTargets } from '../src/core/capture-strategy.js';

const SRC = {
  a: fs.readFileSync('test-pages/capture-scope-a.js', 'utf8'),
  b: fs.readFileSync('test-pages/capture-scope-b.js', 'utf8'),
  c: fs.readFileSync('test-pages/capture-scope-c.js', 'utf8'),
};
const URL = {
  a: 'http://127.0.0.1/capture-scope-a.js',
  b: 'http://127.0.0.1/capture-scope-b.js',
  c: 'http://127.0.0.1/capture-scope-c.js',
};

/** 模拟一个文档里的运行时脚本表：scriptId → {url, source} */
type Doc = Map<string, { url: string; source: string }>;

function buildTargets(scriptId: string, url: string, source: string): CaptureTarget[] {
  const d = discoverDecoders(source, scriptId, url);
  if (!d.analyzed) throw new Error(d.error);
  const picked = selectTargets(d.candidates, DEFAULT_STRATEGY);
  const ast = parseCode(source);
  return picked.map((c) => ({ scriptId, scriptUrl: url, functionName: c.name as string, plan: computeCapturePlan(source, c.location.start, ast) }));
}

const engines: CaptureEngine[] = [];
afterEach(() => {
  for (const e of engines) e.reset('cleanup');
  engines.length = 0;
});

function setup(doc: Doc, opts: { holdSetBreakpoint?: () => Promise<void> } = {}) {
  let n = 0;
  const bpScripts: string[] = [];
  const sent: { method: string; params: any }[] = [];
  const engine = new CaptureEngine(async (method, params) => {
    sent.push({ method, params });
    if (method === 'Debugger.setBreakpoint') {
      bpScripts.push((params as any).location.scriptId);
      const id = 'bp' + ++n;
      if (opts.holdSetBreakpoint) await opts.holdSetBreakpoint();
      return { breakpointId: id };
    }
    return {};
  }, () => {});
  engines.push(engine);
  const calls = { getSource: [] as string[], analyze: [] as string[] };
  const deps = {
    getUrl: (id: string) => doc.get(id)?.url ?? '',
    getSource: async (id: string) => {
      calls.getSource.push(id);
      return doc.get(id)?.source ?? '';
    },
    buildTargets: (id: string, url: string, source: string) => {
      calls.analyze.push(id);
      return buildTargets(id, url, source);
    },
    arm: (t: CaptureTarget[]) => engine.start(t),
    disarm: (id: string) => { engine.revokeScript(id); },
    log: () => {},
  };
  return { engine, deps, calls, bpScripts, sent };
}

/** 面板普通入口：所有脚本的候选都在 allCandidates 里，旧实现会全部发给后台 */
function panelTargetsForAllScripts(doc: Doc): CaptureTarget[] {
  return Array.from(doc.entries()).flatMap(([id, s]) => buildTargets(id, s.url, s.source));
}

describe('复现：未限定目标时，选 A 也会给 B 和后加载的 C 布点（旧语义）', () => {
  it('旧路径：初次布点 + 插桩都覆盖非目标脚本', async () => {
    const doc: Doc = new Map([['sA', { url: URL.a, source: SRC.a }], ['sB', { url: URL.b, source: SRC.b }]]);
    const { engine, deps } = setup(doc);
    await engine.start(panelTargetsForAllScripts(doc));
    doc.set('sC', { url: URL.c, source: SRC.c });
    await handleInstrumentation(null, 'sC', deps);
    const by = engine.getBreakpointsByScript();
    expect(by.sA).toBeGreaterThan(0);
    // 这就是 L1 记录里「捕获全部来自另一个脚本」的来源
    expect(by.sB).toBeGreaterThan(0);
    expect(by.sC).toBeGreaterThan(0);
  });
});

describe('限定目标：选 A 后，B 与新增非目标脚本的断点为 0', () => {
  it('初次布点只保留 A；捕获期间加载 C、B 再次执行前插桩都被跳过', async () => {
    const doc: Doc = new Map([['sA', { url: URL.a, source: SRC.a }], ['sB', { url: URL.b, source: SRC.b }]]);
    const { engine, deps, calls, bpScripts } = setup(doc);
    const scope = makeScope('cap-test-1', 'sA', URL.a, SRC.a);
    const state = createScopeState(scope);

    const { kept, dropped } = filterTargetsToScope(panelTargetsForAllScripts(doc), scope);
    expect(kept.every((t) => t.scriptId === 'sA')).toBe(true);
    expect(dropped.map((t) => t.scriptId)).toEqual(['sB']);
    await engine.start(kept);

    doc.set('sC', { url: URL.c, source: SRC.c });
    const oc = await handleInstrumentation(state, 'sC', deps);
    expect(oc).toMatchObject({ kind: 'skipped', reason: 'url-mismatch', sourceFetched: false, analyzed: false });

    expect(engine.getBreakpointsByScript()).toEqual({ sA: kept.reduce((n, t) => n + 1 + t.plan.returns.length + (t.plan.closing ? 1 : 0), 0) });
    expect(bpScripts.every((id) => id === 'sA')).toBe(true);
    // 非目标在取源码、做静态分析之前就跳过
    expect(calls.getSource).toEqual([]);
    expect(calls.analyze).toEqual([]);
  });

  it('同 URL 不同源码：取源码比对后跳过，不做静态分析、不布点', async () => {
    const doc: Doc = new Map([['sA', { url: URL.a, source: SRC.a }]]);
    const { engine, deps, calls } = setup(doc);
    const state = createScopeState(makeScope('cap-test-2', 'sA', URL.a, SRC.a));
    await engine.start(buildTargets('sA', URL.a, SRC.a));
    const before = engine.getBreakpointCount();

    doc.set('sA2', { url: URL.a, source: SRC.b.replace('-from-B', '-from-A2') });
    const oc = await handleInstrumentation(state, 'sA2', deps);
    expect(oc).toMatchObject({ kind: 'skipped', reason: 'source-mismatch', sourceFetched: true, analyzed: false });
    expect(calls.analyze).toEqual([]);
    expect(engine.getBreakpointCount()).toBe(before);
    expect(state.skipped['source-mismatch']).toBe(1);
  });

  it('当前文档里同 URL 同源码的另一份副本不是本次目标', async () => {
    const doc: Doc = new Map([['sA', { url: URL.a, source: SRC.a }]]);
    const { engine, deps } = setup(doc);
    const state = createScopeState(makeScope('cap-test-3', 'sA', URL.a, SRC.a));
    await engine.start(buildTargets('sA', URL.a, SRC.a));
    doc.set('sA-copy', { url: URL.a, source: SRC.a });
    const oc = await handleInstrumentation(state, 'sA-copy', deps);
    expect(oc).toMatchObject({ kind: 'skipped', reason: 'duplicate-copy' });
    expect(state.status).toBe('bound');
    expect(Object.keys(engine.getBreakpointsByScript())).toEqual(['sA']);
  });
});

describe('刷新/导航：旧身份失效，新文档唯一同源码才重新绑定', () => {
  it('刷新后第一份同源码脚本重新绑定；同一新文档再出现一份则 ambiguous 并停止追加', async () => {
    const doc: Doc = new Map([['sA', { url: URL.a, source: SRC.a }]]);
    const { engine, deps } = setup(doc);
    const state = createScopeState(makeScope('cap-test-4', 'sA', URL.a, SRC.a));
    await engine.start(buildTargets('sA', URL.a, SRC.a));

    // 页面刷新：引擎 softReset 清掉旧断点，scope 进入等待
    engine.softReset('page navigated');
    onScopePageReset(state);
    expect(summarizeScope(state)).toMatchObject({ status: 'awaiting-rebind', scriptId: null, epoch: 1, originalScriptId: 'sA' });

    doc.clear();
    doc.set('nB', { url: URL.b, source: SRC.b });
    doc.set('nA', { url: URL.a, source: SRC.a });
    expect(await handleInstrumentation(state, 'nB', deps)).toMatchObject({ kind: 'skipped', reason: 'url-mismatch' });
    expect(await handleInstrumentation(state, 'nA', deps)).toMatchObject({ kind: 'armed', rebind: true });
    expect(state.boundScriptId).toBe('nA');
    expect(Object.keys(engine.getBreakpointsByScript())).toEqual(['nA']);

    doc.set('nA2', { url: URL.a, source: SRC.a });
    expect(await handleInstrumentation(state, 'nA2', deps)).toMatchObject({ kind: 'skipped', reason: 'ambiguous', revoked: ['nA'] });
    expect(summarizeScope(state)).toMatchObject({ status: 'ambiguous', scriptId: null, lastBoundScriptId: 'nA', revokedScriptIds: ['nA', 'nA2'] });
    // 返工 A-duplicate：临时绑定 nA 的断点已撤销
    expect(engine.getBreakpointsByScript()).toEqual({});
    // ambiguous 后任何脚本都不再追加布点
    doc.set('nA3', { url: URL.a, source: SRC.a });
    expect(await handleInstrumentation(state, 'nA3', deps)).toMatchObject({ kind: 'skipped', reason: 'ambiguous', sourceFetched: false });
    expect(engine.getBreakpointsByScript()).toEqual({});
  });

  it('刷新后同 URL 但源码已变：不重新绑定，保持等待', async () => {
    const state = createScopeState(makeScope('cap-test-5', 'sA', URL.a, SRC.a));
    onScopePageReset(state);
    expect(precheckInstrumentation(state, 'nA', URL.a)).toBeNull();
    expect(decideWithSource(state, 'nA', SRC.a + '\n// v2')).toMatchObject({ kind: 'skip', reason: 'source-mismatch' });
    expect(state.status).toBe('awaiting-rebind');
    expect(state.boundScriptId).toBeNull();
  });
});

describe('源码指纹', () => {
  it('同长度不同内容的源码指纹不同；相同内容稳定', () => {
    expect(SRC.a.length).toBe(SRC.b.length);
    expect(sourceFingerprint(SRC.a)).not.toBe(sourceFingerprint(SRC.b));
    expect(sourceFingerprint(SRC.a)).toBe(sourceFingerprint(String(SRC.a)));
    expect(sourceFingerprint('')).toMatch(/^[0-9a-f]{16}$/);
  });
});

// ── 返工：刷新时的脚本身份（docs/PHASE4.7-INTEGRATION-REVIEW.md 的 A-duplicate、A-late-source）──

/** 让引擎在给定断点上命中一次完整调用：入口暂停读参数，出口暂停读返回值 */
async function hitOnce(engine: CaptureEngine, entryBp: string, exitBp: string, ret: string) {
  const frame = (line: number) => ({
    callFrameId: 'f0', functionName: 'decDec', location: { scriptId: 'x', lineNumber: line, columnNumber: 0 },
    scopeChain: [{ type: 'local', object: { objectId: 'loc' } }],
  });
  const caller = { callFrameId: 'f1', functionName: 'runDec', location: { scriptId: 'x', lineNumber: 10, columnNumber: 15 }, scopeChain: [] };
  await engine.onPaused({ hitBreakpoints: [entryBp], callFrames: [frame(3), caller] });
  await engine.onPaused({ hitBreakpoints: [exitBp], callFrames: [{ ...frame(5), returnValue: { type: 'string', value: ret } }, caller] });
}

describe('返工 A-duplicate：歧义时撤销临时绑定的断点与证据', () => {
  it('撤销后断点表为空；旧断点上的新暂停只恢复、不记录；已有捕获记录退出；之后无法再布点', async () => {
    const doc: Doc = new Map();
    const resumes: string[] = [];
    let n = 0;
    const engine = new CaptureEngine(async (method) => {
      if (method === 'Debugger.setBreakpoint') return { breakpointId: 'bp' + ++n };
      if (method === 'Debugger.resume' || method === 'Debugger.stepOver') resumes.push(method);
      if (method === 'Runtime.getProperties') return { result: [{ name: 'i', value: { type: 'number', value: 256 } }] };
      return {};
    }, () => {});
    engines.push(engine);
    const deps = {
      getUrl: (id: string) => doc.get(id)?.url ?? '',
      getSource: async (id: string) => doc.get(id)?.source ?? '',
      buildTargets,
      arm: (t: CaptureTarget[]) => engine.start(t),
      disarm: (id: string) => { engine.revokeScript(id); },
      log: () => {},
    };
    const state = createScopeState(makeScope('dup', 'original', URL.a, SRC.a));
    onScopePageReset(state);
    doc.set('copy-1', { url: URL.a, source: SRC.a });
    doc.set('copy-2', { url: URL.a, source: SRC.a });
    expect(await handleInstrumentation(state, 'copy-1', deps)).toMatchObject({ kind: 'armed', rebind: true });
    const bps: Map<string, { kind: string }> = (engine as any).bps;
    const bpIds = Array.from(bps.keys());
    expect(bpIds.length).toBe(3);
    const entry = bpIds.find((id) => bps.get(id)!.kind !== 'exit')!;
    const exit = bpIds.find((id) => bps.get(id)!.kind === 'exit')!;

    // 临时绑定期间产生一条真实证据
    await hitOnce(engine, entry, exit, 'alpha-from-A');
    expect(engine.getCaptures().some((c) => c.scriptId === 'copy-1')).toBe(true);

    expect(await handleInstrumentation(state, 'copy-2', deps)).toMatchObject({ kind: 'skipped', reason: 'ambiguous', revoked: ['copy-1'] });
    expect(state.status).toBe('ambiguous');
    expect(engine.getBreakpointsByScript()).toEqual({});
    expect(engine.getCaptures()).toEqual([]);

    // 用新的暂停验证：命中旧断点只恢复页面，不产生记录，也不算外来暂停
    const before = engine.getStats();
    resumes.length = 0;
    await hitOnce(engine, entry, exit, 'alpha-from-A');
    expect(engine.getCaptures()).toEqual([]);
    expect(engine.getStats().hits).toBe(before.hits);
    expect(engine.getStats().foreignPauses).toBe(before.foreignPauses);
    expect(resumes).toEqual(['Debugger.resume', 'Debugger.resume']);
    // 两份脚本都无法再增加断点
    expect((await engine.start(buildTargets('copy-1', URL.a, SRC.a))).set).toBe(0);
    expect(engine.getBreakpointsByScript()).toEqual({});
  });
});

describe('返工 A-late-source：跨越刷新的迟到结果不能绑定旧编号或布点', () => {
  it('读源码期间再次刷新：迟到读取不绑定、不请求布点；随后新文档唯一匹配正常绑定', async () => {
    const doc: Doc = new Map([['previous-document', { url: URL.a, source: SRC.a }], ['next-document', { url: URL.a, source: SRC.a }]]);
    const { engine, deps, sent } = setup(doc);
    const state = createScopeState(makeScope('late', 'original', URL.a, SRC.a));
    engine.softReset('page');
    onScopePageReset(state);
    let finishRead!: (s: string) => void;
    const late = handleInstrumentation(state, 'previous-document', { ...deps, getSource: () => new Promise<string>((r) => { finishRead = r; }) });
    engine.softReset('page');
    onScopePageReset(state);
    finishRead(SRC.a);
    expect(await late).toMatchObject({ kind: 'skipped', reason: 'stale-document' });
    expect(state).toMatchObject({ status: 'awaiting-rebind', boundScriptId: null, epoch: 2 });
    expect(sent.filter((c) => c.method === 'Debugger.setBreakpoint')).toEqual([]);
    expect(engine.getBreakpointsByScript()).toEqual({});

    expect(await handleInstrumentation(state, 'next-document', deps)).toMatchObject({ kind: 'armed', rebind: true });
    expect(state.boundScriptId).toBe('next-document');
    expect(Object.keys(engine.getBreakpointsByScript())).toEqual(['next-document']);
  });

  it('布点应答期间刷新：迟到应答的断点被移除、不登记、不绑定；新文档仍可正常绑定', async () => {
    const doc: Doc = new Map([['previous-document', { url: URL.a, source: SRC.a }], ['next-document', { url: URL.a, source: SRC.a }]]);
    let release: (() => void) | null = null;
    let hold = true;
    const { engine, deps, sent } = setup(doc, {
      holdSetBreakpoint: () => (hold ? new Promise<void>((r) => { release = r; }) : Promise.resolve()),
    });
    const state = createScopeState(makeScope('late-arm', 'original', URL.a, SRC.a));
    engine.softReset('page');
    onScopePageReset(state);
    const pending = handleInstrumentation(state, 'previous-document', deps);
    for (let i = 0; i < 100 && !release; i++) await Promise.resolve();
    expect(release).not.toBeNull();
    engine.softReset('page');
    onScopePageReset(state);
    hold = false;
    release!();
    expect(await pending).toMatchObject({ kind: 'skipped', reason: 'stale-document', revoked: ['previous-document'] });
    expect(engine.getBreakpointsByScript()).toEqual({});
    expect(state).toMatchObject({ status: 'awaiting-rebind', boundScriptId: null });
    // 只发出过一次 setBreakpoint（应答迟到后放弃剩余布点），迟到的断点被 removeBreakpoint，之后命中它只会被恢复
    expect(sent.filter((c) => c.method === 'Debugger.setBreakpoint').length).toBe(1);
    expect(sent.some((c) => c.method === 'Debugger.removeBreakpoint' && c.params.breakpointId === 'bp1')).toBe(true);
    expect(engine.ownsPause({ hitBreakpoints: ['bp1'] })).toBe(true);

    expect(await handleInstrumentation(state, 'next-document', deps)).toMatchObject({ kind: 'armed', rebind: true });
    expect(Object.keys(engine.getBreakpointsByScript())).toEqual(['next-document']);
  });
});
