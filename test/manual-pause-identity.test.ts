import { describe, it, expect } from 'vitest';
import { ManualCapture } from '../src/extension/debugger/manual-capture.js';
import type { CaptureTransport } from '../src/extension/debugger/capture-engine.js';

// Q 行（2026-11-29）：用户下了好几个断点、连续按继续时，帧序号只在一次暂停之内有意义。
// 面板的请求带上暂停编号：编号对不上就不发 CDP 命令；CDP 命令在途中暂停变了（恢复、又停在下一处断点），结果作废。

interface Sent { method: string; params: any }

function frame(fn: string, line: number, id: string): any {
  return { callFrameId: id, functionName: fn, url: 'http://t/a.js', location: { scriptId: '7', lineNumber: line, columnNumber: 4 }, scopeChain: [] };
}
const PAUSE_A = { reason: 'other', callFrames: [frame('stepA', 51, 'cf-0'), frame('twoSteps', 60, 'cf-1')] };
const PAUSE_B = { reason: 'other', callFrames: [frame('stepB', 57, 'cf-0'), frame('twoSteps', 60, 'cf-1')] };

/** 立即回复的桩：记下每个命令 */
function instant(sent: Sent[]): CaptureTransport {
  return async (method, params) => {
    sent.push({ method, params });
    if (method === 'Debugger.evaluateOnCallFrame') return { result: { type: 'string', value: 'v@' + (params as any).callFrameId } };
    return {};
  };
}

/** 第一个命令挂起，直到测试调用 release()：用来在命令途中切换暂停 */
function gated(sent: Sent[]): { send: CaptureTransport; release: () => void; started: Promise<void> } {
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
      // 读缓存的第一步是取到函数对象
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

describe('手动断点：请求按暂停编号核对（连续按继续停在下一处断点）', () => {
  it('读调用栈时给出暂停编号，每一帧带同一个编号；每次暂停、恢复编号都变', async () => {
    const mc = new ManualCapture(instant([]));
    await mc.onManualPause(PAUSE_A);
    const a = mc.getFrames();
    expect(a.success).toBe(true);
    expect(a.frames!.every((f) => f.pauseId === a.pauseId)).toBe(true);
    mc.onResumed();
    await mc.onManualPause(PAUSE_B);
    const b = mc.getFrames();
    expect(b.pauseId).not.toBe(a.pauseId);
    expect(b.frames![0].functionName).toBe('stepB');
  });

  it('编号是当前暂停：照常求值', async () => {
    const sent: Sent[] = [];
    const mc = new ManualCapture(instant(sent));
    await mc.onManualPause(PAUSE_A);
    const pid = mc.getFrames().pauseId!;
    const r = await mc.evaluateOnFrame({ frameIndex: 0, pauseId: pid }, '1 + 1');
    expect(r).toEqual({ success: true, result: { type: 'string', value: 'v@cf-0' } });
    expect(sent.map((s) => s.method)).toEqual(['Debugger.evaluateOnCallFrame']);
  });

  it('编号属于已经结束的暂停（已停在下一处断点）：不发 CDP 命令，返回 stalePause', async () => {
    const sent: Sent[] = [];
    const mc = new ManualCapture(instant(sent));
    await mc.onManualPause(PAUSE_A);
    const old = mc.getFrames().pauseId!;
    mc.onResumed();
    await mc.onManualPause(PAUSE_B);
    const r = await mc.evaluateOnFrame({ frameIndex: 0, pauseId: old }, '_0xdec(475, "Yjs6")');
    expect(r.success).toBe(false);
    expect(r.stalePause).toBe(true);
    const c = await mc.readClosureCache(0, '_0xdec', '_cache', undefined, undefined, old);
    expect(c.success).toBe(false);
    expect(c.stalePause).toBe(true);
    expect(sent).toEqual([]);
  });

  it('已恢复、还没有新的暂停：带编号的请求也拒绝', async () => {
    const sent: Sent[] = [];
    const mc = new ManualCapture(instant(sent));
    await mc.onManualPause(PAUSE_A);
    const pid = mc.getFrames().pauseId!;
    mc.onResumed();
    const r = await mc.evaluateOnFrame({ frameIndex: 0, pauseId: pid }, 'x');
    expect(r.success).toBe(false);
    expect(r.stalePause).toBe(true);
    expect(sent).toEqual([]);
  });

  it('求值途中暂停变了：CDP 返回了值也作废（同一个帧序号已指向另一次暂停的帧）', async () => {
    const sent: Sent[] = [];
    const g = gated(sent);
    const mc = new ManualCapture(g.send);
    await mc.onManualPause(PAUSE_A);
    const pid = mc.getFrames().pauseId!;
    const p = mc.evaluateOnFrame({ frameIndex: 0, pauseId: pid }, 'x');
    await g.started;
    mc.onResumed();
    await mc.onManualPause(PAUSE_B);
    g.release();
    const r = await p;
    expect(r.success).toBe(false);
    expect(r.stalePause).toBe(true);
    expect(r.result).toBeUndefined();
  });

  it('不带编号的旧调用方式：照常求值，但途中暂停变了同样作废', async () => {
    const sent: Sent[] = [];
    const mc = new ManualCapture(instant(sent));
    await mc.onManualPause(PAUSE_A);
    expect((await mc.evaluateOnFrame({ frameIndex: 0 }, 'x')).success).toBe(true);
    const g = gated([]);
    const mc2 = new ManualCapture(g.send);
    await mc2.onManualPause(PAUSE_A);
    const p = mc2.evaluateOnFrame({ frameIndex: 0 }, 'x');
    await g.started;
    mc2.onResumed();
    g.release();
    const r = await p;
    expect(r.success).toBe(false);
    expect(r.stalePause).toBe(true);
  });

  it('读缓存途中暂停变了：读到的内容作废；暂停没变时照常读出', async () => {
    const g = gated([]);
    const mc = new ManualCapture(g.send);
    await mc.onManualPause(PAUSE_A);
    const pid = mc.getFrames().pauseId!;
    const p = mc.readClosureCache(0, '_0xdec', '_cache', undefined, undefined, pid);
    await g.started;
    mc.onResumed();
    await mc.onManualPause(PAUSE_B);
    g.release();
    const r = await p;
    expect(r.success).toBe(false);
    expect(r.stalePause).toBe(true);
    expect(r.entries).toBeUndefined();

    const g2 = gated([]);
    const mc2 = new ManualCapture(g2.send);
    await mc2.onManualPause(PAUSE_A);
    const pid2 = mc2.getFrames().pauseId!;
    const p2 = mc2.readClosureCache(0, '_0xdec', '_cache', undefined, undefined, pid2);
    await g2.started;
    g2.release();
    const r2 = await p2;
    expect(r2.success).toBe(true);
    expect(r2.entries).toEqual({ '475Yjs6': 'updateString' });
  });
});
