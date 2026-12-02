// 2026-12-02 用户：「悬停在上面时，对象的话能不能显示完整，不用省略号」「一起修复吧」（点开行尾黄色的值也要完整）。
// 在 Node 内置的真实 V8 里（node:inspector，真实 Debugger.paused 暂停帧）经由 ManualCapture 取值：
// V8 的预览会把长字符串截在中间、只列前 5 个属性、嵌套对象写成 {…}；完整写法要全都给出，且不调用 getter。
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { ManualCapture } from '../src/extension/debugger/manual-capture.js';
import type { CaptureTransport } from '../src/extension/debugger/capture-engine.js';

type Json = Record<string, unknown>;
interface InspectorSessionLike {
  connect(): void;
  disconnect(): void;
  post(method: string, params: Json, callback: (err: { message: string } | null, result: Json) => void): void;
  on(event: string, listener: (message: { params: Json }) => void): void;
  off(event: string, listener: (message: { params: Json }) => void): void;
}
const INSPECTOR_MODULE: string = 'node:inspector';
const VM_MODULE: string = 'node:vm';
let session!: InspectorSessionLike;
let runInThisContext!: (code: string) => unknown;

beforeAll(async () => {
  const inspectorModule: { Session: new () => InspectorSessionLike } = await import(/* @vite-ignore */ INSPECTOR_MODULE);
  const vmModule: { runInThisContext: (code: string) => unknown } = await import(/* @vite-ignore */ VM_MODULE);
  session = new inspectorModule.Session();
  session.connect();
  runInThisContext = vmModule.runInThisContext;
});
afterAll(() => session.disconnect());

// 检查器的回复在同一线程里同步到达
const transport: CaptureTransport = async (method, params) => {
  const box: { done: boolean; err: { message: string } | null; res: Json } = { done: false, err: null, res: {} };
  session.post(method, (params ?? {}) as Json, (err, res) => { box.done = true; box.err = err; box.res = res; });
  if (!box.done) throw new Error('inspector reply was not synchronous');
  if (box.err) throw new Error(box.err.message);
  return box.res;
};

const LONG = 'QUJD'.repeat(100);
// 8 个键（预览只列 5 个）、400 字的字符串（预览截断）、嵌套对象与数组、一个 getter（不能被调用）
const HOST = `(function host() {
  globalThis.__getterCalls = 0;
  var data = { type: "decrypt", base64Key: ${JSON.stringify(LONG)}, f1: 1, f2: 2, f3: 3, f4: 4, meta: { a: 1, list: [1, 2, { c: 3 }] } };
  Object.defineProperty(data, 'lazy', { enumerable: true, get: function () { globalThis.__getterCalls++; return 1; } });
  var plain = 5;
  debugger;
  return data.type;
})()`;

async function inPause<T>(fn: (mc: ManualCapture) => Promise<T>): Promise<T> {
  const mc = new ManualCapture(transport);
  let out: Promise<T> | null = null;
  const onPaused = (message: { params: Json }): void => {
    void mc.onManualPause(message.params);
    out = fn(mc);
    session.post('Debugger.resume', {}, () => undefined);
  };
  session.post('Debugger.enable', {}, () => undefined);
  session.on('Debugger.paused', onPaused);
  try { runInThisContext(HOST); } finally {
    session.off('Debugger.paused', onPaused);
    session.post('Debugger.disable', {}, () => undefined);
  }
  return out!;
}

describe('对象的完整写法（真实 V8）', () => {
  it('悬停求值（full）：长字符串完整、全部键、嵌套展开，getter 写成 (…) 且没有被调用；预览仍是截断的', async () => {
    const r = await inPause((mc) => mc.evaluateOnFrame({ frameIndex: 0 }, 'data', { full: true }));
    expect(r.success).toBe(true);
    const full = r.result!.full!;
    expect(full).toBe('{type: "decrypt", base64Key: ' + JSON.stringify(LONG) + ', f1: 1, f2: 2, f3: 3, f4: 4, meta: {a: 1, list: (3) [1, 2, {c: 3}]}, lazy: (…)}');
    expect(full).not.toContain('…}');
    expect(r.result!.preview).toContain('…');
    expect(runInThisContext('globalThis.__getterCalls')).toBe(0);
  });

  it('不要求完整写法时不读：只有预览', async () => {
    const r = await inPause((mc) => mc.evaluateOnFrame({ frameIndex: 0 }, 'data'));
    expect(r.result!.full).toBeUndefined();
  });

  // 取完整写法要在暂停期间读（暂停结束时 V8 释放调用栈与作用域的对象）。这里的同线程检查器在暂停处理函数返回后才继续异步步骤，
  // 读到时暂停已经结束：成功路径在真实 Chrome 里验证（页面一直停着，见 docs/AI-WORKPLAN.md NH 第三十三轮）；这里只查句柄的记录与拒绝
  it('点开行尾的值：断点时读到的对象变量记下句柄（原始值没有）；暂停变了、句柄不是这次读到的都不给', async () => {
    const r = await inPause(async (mc) => {
      const sc: any = await mc.getScopes(0, undefined, true);
      const local = sc.scopes.find((s: any) => s.type === 'local');
      const ref = local.variables.data.objectId as string;
      const pauseId = (mc as any).pauseSeq as number;
      const stale = await mc.fullObject(ref, pauseId + 1);
      const unknown = await mc.fullObject('{"injectedScriptId":1,"id":999999}', pauseId);
      return { ref, stale, unknown, plainRef: local.variables.plain.objectId };
    });
    expect(typeof r.ref).toBe('string');
    expect(r.stale).toMatchObject({ success: false, stalePause: true });
    expect(r.unknown).toMatchObject({ success: false, error: '这个对象不是本次暂停读到的变量' });
    expect(r.plainRef).toBeUndefined();
  });
});
