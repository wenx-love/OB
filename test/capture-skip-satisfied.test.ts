import { describe, it, expect } from 'vitest';
import vm from 'node:vm';
import { CaptureEngine, buildSkipCondition, type CaptureTarget } from '../src/extension/debugger/capture-engine.js';

// 2026-11-28（用户实测：翻一页就有几千次暂停）：同一调用点连续 satisfiedObservations 次一致观测后，
// 断点改为条件断点，条件在页面里读调用栈，直接调用者在名单里就不暂停。

const NL = String.fromCharCode(10);
const URL = 'http://t/x.js';

describe('buildSkipCondition：在真实 V8 里读调用栈判断直接调用者', () => {
  // 用 eval 模拟「条件在被调函数的帧里求值」：调用栈依次是 eval、dec（停在 eval 调用处）、调用者
  const code = [
    'function dec(i) { return eval(globalThis.__cond) ? "paused" : "skipped"; }',
    'function biz() { return dec(1) + "|" + dec(2); }',
    'function other() { return dec(3); }',
  ].join(NL);
  const line1 = code.split(NL)[0];
  const line2 = code.split(NL)[1];
  const mark = URL + ':1:' + (line1.indexOf('eval(') + 1);
  const site = (n: number) => URL + ':2:' + (line2.indexOf('dec(' + n + ')') + 1);

  function run(cond: string, expr: string) {
    const ctx = vm.createContext({});
    vm.runInContext(code, ctx, { filename: URL });
    (ctx as any).__cond = cond;
    return vm.runInContext(expr, ctx);
  }

  it('名单里的调用者不暂停，其他调用者照常暂停', () => {
    expect(run(buildSkipCondition(mark, [site(2)]), 'biz()')).toBe('paused|skipped');
    expect(run(buildSkipCondition(mark, [site(1), site(2)]), 'biz()')).toBe('skipped|skipped');
    expect(run(buildSkipCondition(mark, [site(1), site(2)]), 'other()')).toBe('paused');
  });

  it('名单为空、断点位置对不上（找不到那一帧）时照常暂停', () => {
    expect(run(buildSkipCondition(mark, []), 'biz()')).toBe('paused|paused');
    expect(run(buildSkipCondition(URL + ':99:1', [site(1), site(2)]), 'biz()')).toBe('paused|paused');
  });

  it('页面改写了 Error.prepareStackTrace：不读调用栈，照常暂停，也不调用页面的函数', () => {
    const ctx = vm.createContext({});
    vm.runInContext(code + NL + 'var hooked = 0; Error.prepareStackTrace = function () { hooked++; return ""; };', ctx, { filename: URL });
    (ctx as any).__cond = buildSkipCondition(mark, [site(1), site(2)]);
    expect(vm.runInContext('biz()', ctx)).toBe('paused|paused');
    expect(vm.runInContext('hooked', ctx)).toBe(0);
  });

  it('网址前缀相同、行号不同的调用者不会误判（10 行与 110 行）', () => {
    const near = URL + ':2:' + (line2.indexOf('dec(1)') + 1);
    expect(run(buildSkipCondition(mark, [near.replace(':2:', ':12:')]), 'biz()')).toBe('paused|paused');
  });
});

// ── 引擎：用假 CDP 驱动入口、return、单步三种暂停 ──

function makeEngine(need: number) {
  const calls: Array<{ method: string; params: any }> = [];
  let bp = 0;
  const send = async (method: string, params?: any) => {
    calls.push({ method, params });
    if (method === 'Debugger.setBreakpoint') return { breakpointId: 'bp' + (++bp) };
    if (method === 'Runtime.getProperties') return { result: [{ name: 'i', value: { type: 'number', value: (globalThis as any).__arg } }] };
    return {};
  };
  const engine = new CaptureEngine(send, () => undefined, { satisfiedObservations: need, watchdogMs: 60000 });
  const target: CaptureTarget = {
    scriptId: '7', scriptUrl: URL, functionName: 'dec',
    plan: { supported: true, entry: { lineNumber: 0, columnNumber: 18 }, returns: [{ lineNumber: 0, columnNumber: 30 }], paramNames: ['i'] },
  };
  return { engine, calls, target };
}

/** 一次完整调用：入口暂停 → return 断点暂停 → 单步后带返回值的暂停 */
async function call(engine: CaptureEngine, calls: any[], arg: number, ret: string, callerCol: number) {
  (globalThis as any).__arg = arg;
  const ids = calls.filter((c) => c.method === 'Debugger.setBreakpoint').length;
  const live = (engine as any).bps as Map<string, any>;
  const entryId = Array.from(live.entries()).find(([, v]) => v.kind === 'entry')![0];
  const exitId = Array.from(live.entries()).find(([, v]) => v.kind === 'exit')![0];
  void ids;
  const frames = (top: any) => [top, { functionName: 'biz', url: URL, location: { lineNumber: 1, columnNumber: callerCol } }];
  const local = { type: 'local', object: { objectId: 'L' } };
  await engine.onPaused({ hitBreakpoints: [entryId], callFrames: frames({ functionName: 'dec', location: { lineNumber: 0, columnNumber: 18 }, scopeChain: [local] }) });
  await engine.onPaused({ hitBreakpoints: [exitId], callFrames: frames({ functionName: 'dec', location: { lineNumber: 0, columnNumber: 30 }, scopeChain: [local] }) });
  await engine.onPaused({ hitBreakpoints: [], callFrames: frames({ functionName: 'dec', location: { lineNumber: 0, columnNumber: 40 }, scopeChain: [local], returnValue: { type: 'string', value: ret } }) });
}

describe('CaptureEngine：调用点观测够了就改成跳过它的条件断点', () => {
  it('连续 3 次一致：入口和 return 断点都在原位置重设为带名单的条件断点，旧断点移除', async () => {
    const { engine, calls, target } = makeEngine(3);
    await engine.start([target]);
    for (let k = 0; k < 3; k++) await call(engine, calls, 1, 'beta', 9);
    await new Promise((r) => setTimeout(r, 450));
    const conditional = calls.filter((c) => c.method === 'Debugger.setBreakpoint' && c.params.condition);
    expect(conditional.length).toBe(2);
    for (const c of conditional) expect(c.params.condition).toContain(URL + ':2:10');
    expect(conditional.map((c) => c.params.location.columnNumber).sort()).toEqual([18, 30]);
    expect(calls.filter((c) => c.method === 'Debugger.removeBreakpoint').map((c) => c.params.breakpointId).sort()).toEqual(['bp1', 'bp2']);
    expect(engine.getStats().satisfiedSites).toBe(1);
    expect(engine.getBreakpointCount()).toBe(2);
    expect(engine.getCaptures()[0].count).toBe(3);
  });

  it('同一调用点返回值不一致：永远不跳过（冲突本身就是证据）', async () => {
    const { engine, calls, target } = makeEngine(3);
    await engine.start([target]);
    await call(engine, calls, 1, 'beta', 9);
    await call(engine, calls, 1, 'OTHER', 9);
    for (let k = 0; k < 5; k++) await call(engine, calls, 1, 'beta', 9);
    await new Promise((r) => setTimeout(r, 450));
    expect(calls.some((c) => c.method === 'Debugger.setBreakpoint' && c.params.condition)).toBe(false);
    expect(engine.getStats().satisfiedSites ?? 0).toBe(0);
  });

  it('次数不够不跳过；satisfiedObservations = 0 时关闭', async () => {
    const a = makeEngine(3);
    await a.engine.start([a.target]);
    for (let k = 0; k < 2; k++) await call(a.engine, a.calls, 1, 'beta', 9);
    const b = makeEngine(0);
    await b.engine.start([b.target]);
    for (let k = 0; k < 6; k++) await call(b.engine, b.calls, 1, 'beta', 9);
    await new Promise((r) => setTimeout(r, 450));
    expect(a.calls.some((c) => c.params?.condition)).toBe(false);
    expect(b.calls.some((c) => c.params?.condition)).toBe(false);
  });

  it('只跳过观测够的调用点：另一个调用点的名单里没有它', async () => {
    const { engine, calls, target } = makeEngine(3);
    await engine.start([target]);
    for (let k = 0; k < 3; k++) await call(engine, calls, 1, 'beta', 9);
    await call(engine, calls, 2, 'gamma', 25);
    await new Promise((r) => setTimeout(r, 450));
    const cond = calls.filter((c) => c.params?.condition).map((c) => c.params.condition as string);
    expect(cond.length).toBeGreaterThan(0);
    for (const c of cond) { expect(c).toContain(URL + ':2:10'); expect(c).not.toContain(URL + ':2:26'); }
  });
});
