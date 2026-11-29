// DeepSeek Q 行独立复核：连续暂停的帧身份、越界帧序号、页面刷新后的迟到回包。
// 真实 V8 部分用 node:inspector；桩传输部分模拟分析途中暂停/重置。
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { ManualCapture } from '../src/extension/debugger/manual-capture.js';
import type { CaptureTransport } from '../src/extension/debugger/capture-engine.js';
import { computeCapturePlan, type CdpPosition } from '../src/core/capture-plan.js';
import { planManualCapture, buildManualCapture, MANUAL_SEQ_BASE } from '../src/core/manual-capture-convert.js';
import { validateCaptures, type ValidationScript } from '../src/core/capture-validation.js';

type Json = Record<string, unknown>;
interface PausedMessage { params: Json }
interface InspectorSessionLike {
  connect(): void;
  disconnect(): void;
  post(method: string, params: Json, callback: (err: { message: string } | null, result: Json) => void): void;
  on(event: string, listener: (message: PausedMessage) => void): void;
  off(event: string, listener: (message: PausedMessage) => void): void;
}
interface Sent { method: string; params: any }

let session!: InspectorSessionLike;
let runInThisContext!: (code: string) => unknown;

beforeAll(async () => {
  const inspector: { Session: new () => InspectorSessionLike } = await import(/* @vite-ignore */ 'node:inspector');
  const vm: { runInThisContext: (code: string) => unknown } = await import(/* @vite-ignore */ 'node:vm');
  session = new inspector.Session();
  session.connect();
  runInThisContext = vm.runInThisContext;
});

afterAll(() => {
  session.disconnect();
});

function inspectorTransport(sent: Sent[]): CaptureTransport {
  return async (method, params) => {
    const p: Json = params ?? {};
    sent.push({ method, params: p });
    const box: { done: boolean; err: { message: string } | null; res: Json } = { done: false, err: null, res: {} };
    session.post(method, p, (err, res) => {
      box.done = true;
      box.err = err;
      box.res = res;
    });
    if (!box.done) throw new Error('inspector reply was not synchronous');
    if (box.err) throw new Error(box.err.message);
    return box.res;
  };
}

function rawEval(callFrameId: string, expression: string): { success: boolean; result?: any; error?: string } {
  const box: { done: boolean; err: any; res: any } = { done: false, err: null, res: null };
  session.post('Debugger.evaluateOnCallFrame', {
    callFrameId,
    expression,
    silent: true,
    throwOnSideEffect: true,
  }, (err, res) => {
    box.done = true;
    box.err = err;
    box.res = res;
  });
  if (!box.done) return { success: false, error: 'inspector reply was not synchronous' };
  if (box.err) return { success: false, error: box.err.message };
  return { success: !box.res.exceptionDetails, result: box.res.result };
}

describe('真实 V8：两次 debugger 暂停的帧身份', () => {
  it('旧 callFrameId 会在新暂停里落到新帧；旧帧序号也会指向新暂停的帧', async () => {
    const sent: Sent[] = [];
    const mc = new ManualCapture(inspectorTransport(sent));
    const pauses: any[] = [];
    let firstFrames: any[] = [];
    let secondFrames: any[] = [];
    let firstPauseId = -1;
    let secondPauseId = -1;
    let rawOld: ReturnType<typeof rawEval> | null = null;
    let staleResult: any = null;
    let outOfRangeResult: any = null;
    let oldIndexCommand: any = null;
    let staleCommandDelta = 0;
    let doneResolve!: () => void;
    const done = new Promise<void>((r) => { doneResolve = r; });
    let stalePromise: Promise<any> | null = null;
    let outOfRangePromise: Promise<any> | null = null;
    let oldIndexPromise: Promise<any> | null = null;

    const code = `
var __q = 0;
function deep(n) { if (n > 0) return deep(n - 1); debugger; return 'deep'; }
function shallow() { debugger; return 'shallow'; }
deep(2);
shallow();
'end';
`;

    const onPaused = (message: PausedMessage): void => {
      pauses.push(message.params);
      if (pauses.length === 1) {
        void mc.onManualPause(message.params);
        const fr = mc.getFrames();
        firstFrames = fr.frames as any[];
        firstPauseId = fr.pauseId as number;
        mc.onResumed();
        session.post('Debugger.resume', {}, () => undefined);
        return;
      }
      if (pauses.length !== 2) return;
      void mc.onManualPause(message.params);
      const fr = mc.getFrames();
      secondFrames = fr.frames as any[];
      secondPauseId = fr.pauseId as number;
      // 真实 Node/V8 中 callFrameId 是同一个调试会话内的稳定编号；旧暂停的帧号
      // 在新暂停里仍可能指向一个有效帧。这里用旧帧号直接求值，验证前提。
      rawOld = rawEval(firstFrames[1].callFrameId, 'typeof shallow');
      const beforeStale = sent.length;
      stalePromise = mc.evaluateOnFrame({ frameIndex: firstFrames.length - 1, pauseId: firstPauseId }, '1');
      staleCommandDelta = sent.length - beforeStale;
      outOfRangePromise = mc.evaluateOnFrame({ frameIndex: firstFrames.length - 1 }, '1');
      const beforeOldIndex = sent.length;
      oldIndexPromise = mc.evaluateOnFrame({ frameIndex: 1 }, 'typeof shallow');
      oldIndexCommand = sent.slice(beforeOldIndex).find((x) => x.method === 'Debugger.evaluateOnCallFrame') ?? null;
      mc.onResumed();
      session.post('Debugger.resume', {}, () => doneResolve());
    };

    session.post('Debugger.enable', {}, () => undefined);
    session.on('Debugger.paused', onPaused);
    try {
      expect(runInThisContext(code)).toBe('end');
      await done;
      const stale = await stalePromise;
      const outOfRange = await outOfRangePromise;
      const oldIndex = await oldIndexPromise;
      staleResult = stale;
      outOfRangeResult = outOfRange;
      await oldIndex;
    } finally {
      session.off('Debugger.paused', onPaused);
      session.post('Debugger.disable', {}, () => undefined);
    }

    expect(pauses).toHaveLength(2);
    expect(firstFrames.length).toBeGreaterThan(secondFrames.length);
    expect(firstPauseId).not.toBe(secondPauseId);
    // Node/V8 的 callFrameId 在新暂停里重复使用，旧编号可以落到新帧。
    expect(firstFrames[1].callFrameId).toBe(secondFrames[1].callFrameId);
    expect(rawOld).not.toBeNull();
    expect(rawOld!.success).toBe(true);
    expect(rawOld!.result).toMatchObject({ type: 'string', value: 'function' });
    // 旧帧序号在新栈里仍可能有效（frame 1）；真正防止跨暂停的是 pauseId。
    expect(firstFrames.length - 1).toBeGreaterThanOrEqual(secondFrames.length);
    expect(staleResult.stalePause).toBe(true);
    expect(staleCommandDelta).toBe(0);
    expect(outOfRangeResult.success).toBe(false);
    expect(String(outOfRangeResult.error)).toContain('越界');
    expect(oldIndexCommand).not.toBeNull();
    expect(oldIndexCommand.params.callFrameId).toBe(secondFrames[1].callFrameId);
  });

  it('另一个脚本的旧暂停请求，不会落到随后选中脚本的暂停帧上', async () => {
    const sent: SentStub[] = [];
    const g = gated(sent);
    const mc = new ManualCapture(g.send);
    const PAUSE_OTHER = { reason: 'other', callFrames: [frame('other', 10, 'other-0')] };
    const PAUSE_SELECTED = { reason: 'other', callFrames: [frame('selected', 20, 'sel-0')] };
    await mc.onManualPause(PAUSE_OTHER);
    const oldPid = mc.getFrames().pauseId!;
    const oldReq = mc.evaluateOnFrame({ frameIndex: 0, pauseId: oldPid }, '1');
    await g.started;
    await mc.onManualPause(PAUSE_SELECTED);
    const newPid = mc.getFrames().pauseId!;
    g.release();
    const old = await oldReq;
    expect(old.success).toBe(false);
    expect(old.stalePause).toBe(true);
    const newer = await mc.evaluateOnFrame({ frameIndex: 0, pauseId: newPid }, '2');
    expect(newer.success).toBe(true);
    expect(newer.result).toEqual({ type: 'string', value: 'v@sel-0' });
  });
});

describe('同一断点循环命中：捕获键去重与冲突', () => {
  const NL = String.fromCharCode(10);
  const SRC = [`var _arr = ['a', 'b', 'c'];`, 'function dec(i) { return _arr[i]; }', 'var x = dec(1);'].join(NL);
  const SCRIPT: ValidationScript = { scriptId: 'loop-script', source: SRC, url: 'http://test/loop.js', startLine: 0, startColumn: 0 };
  const entry = computeCapturePlan(SRC, SRC.indexOf('function dec')).entry!;
  const callPos: CdpPosition = { lineNumber: 2, columnNumber: 8 };
  const plan = planManualCapture(SCRIPT, entry, 'dec', callPos);
  if (!plan.ok) throw new Error(plan.code + ': ' + plan.message);
  const probe = { success: true, result: { type: 'string', value: plan.bindingFingerprint } } as const;

  function capture(value: string, seq: number) {
    const built = buildManualCapture(
      plan,
      probe,
      { success: true, result: { type: 'string', value } },
      { scriptUrl: SCRIPT.url ?? '', seq: MANUAL_SEQ_BASE + seq, timestamp: 1 },
    );
    if (!built.ok) throw new Error(built.code + ': ' + built.message);
    return built.capture;
  }

  it('同一位置/实参/返回值只产生一个键；同参不同返回值进入 unstable', () => {
    const first = capture('b', 1);
    const second = capture('b', 2);
    const third = capture('c', 3);
    const table = new Map<string, unknown>();
    table.set(first.key, first);
    table.set(second.key, second);
    expect(table.size).toBe(1);
    expect(first.key).not.toBe(third.key);

    const report = validateCaptures([first, third], [SCRIPT]);
    expect(report.groups).toHaveLength(1);
    expect(report.groups[0].status).toBe('unstable');
    expect(report.groups[0].conflict).toBe(true);
  });
});
interface SentStub { method: string; params: any }

function frame(fn: string, line: number, id: string): any {
  return { callFrameId: id, functionName: fn, url: 'http://t/a.js', location: { scriptId: '7', lineNumber: line, columnNumber: 4 }, scopeChain: [] };
}
const PAUSE_A = { reason: 'other', callFrames: [frame('stepA', 51, 'cf-0')] };

function gated(sent: SentStub[]): { send: CaptureTransport; release: () => void; started: Promise<void> } {
  let release!: () => void;
  let started!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  const startedP = new Promise<void>((r) => { started = r; });
  let first = true;
  const send: CaptureTransport = async (method, params) => {
    sent.push({ method, params });
    if (first) { first = false; started(); await gate; }
    if (method === 'Debugger.evaluateOnCallFrame') {
      const p: any = params;
      if (p.expression === '_0xdec') return { result: { type: 'function', objectId: 'fn-1' } };
      return { result: { type: 'string', value: 'v@' + p.callFrameId } };
    }
    if (method === 'Runtime.getProperties') {
      const id = (params as any).objectId;
      if (id === 'fn-1') return { internalProperties: [{ name: '[[Scopes]]', value: { objectId: 'scopes-1' } }] };
      if (id === 'scopes-1') return { result: [{ name: '0', value: { objectId: 'clo-1', description: 'Closure (_0xdec)' } }] };
      if (id === 'clo-1') return { result: [{ name: '_cache', value: { objectId: 'cache-1' } }] };
      if (id === 'cache-1') return { result: [{ name: '475Yjs6', value: { type: 'string', value: 'updateString' } }] };
    }
    return {};
  };
  return { send, release, started: startedP };
}

describe('重置后的迟到回包', () => {
  it('页面刷新 onReset 后，求值/读缓存结果作废且不写入值', async () => {
    const sent: SentStub[] = [];
    const g = gated(sent);
    const mc = new ManualCapture(g.send);
    await mc.onManualPause(PAUSE_A);
    const pid = mc.getFrames().pauseId!;
    const evaluation = mc.evaluateOnFrame({ frameIndex: 0, pauseId: pid }, '1 + 1');
    await g.started;
    mc.onReset();
    g.release();
    const e = await evaluation;
    expect(e.success).toBe(false);
    expect(e.stalePause).toBe(true);
    expect(e.result).toBeUndefined();

    const g2 = gated([]);
    const mc2 = new ManualCapture(g2.send);
    await mc2.onManualPause(PAUSE_A);
    const pid2 = mc2.getFrames().pauseId!;
    const cached = mc2.readClosureCache(0, '_0xdec', '_cache', undefined, undefined, pid2);
    await g2.started;
    mc2.onReset();
    g2.release();
    const c = await cached;
    expect(c.success).toBe(false);
    expect(c.stalePause).toBe(true);
    expect(c.entries).toBeUndefined();

    const before = sent.length;
    const afterReset = await mc.evaluateOnFrame({ frameIndex: 0, pauseId: pid }, '1');
    expect(afterReset.stalePause).toBe(true);
    expect(sent.length).toBe(before);
  });
});
