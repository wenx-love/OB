// 2026-12-02 不下断点也能解码：解码函数和字符串数组声明在脚本顶层时，在脚本所在的执行上下文里只读求值（ManualCapture.evaluateGlobal）。
// 在 Node 内置的真实 V8（node:inspector）里核对：能求出值；会改写状态的求值被 V8 按副作用拒绝（与帧里求值一样，没有降级）；
// 函数结果带回定义位置；每次求值留下的对象句柄都释放。
// Run: npx vitest run test/evaluate-global.test.ts
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { ManualCapture } from '../src/extension/debugger/manual-capture.js';
import type { CaptureTransport } from '../src/extension/debugger/capture-types.js';

type Json = Record<string, unknown>;
interface InspectorSessionLike {
  connect(): void;
  disconnect(): void;
  post(method: string, params: Json, callback: (err: { message: string } | null, result: Json) => void): void;
  on(event: string, listener: (message: { params: Json }) => void): void;
}
const INSPECTOR_MODULE: string = 'node:inspector';
const VM_MODULE: string = 'node:vm';
let session!: InspectorSessionLike;
let runInThisContext!: (code: string) => unknown;
let contextId = -1;
const calls: string[] = [];

beforeAll(async () => {
  const inspectorModule: { Session: new () => InspectorSessionLike } = await import(/* @vite-ignore */ INSPECTOR_MODULE);
  const vmModule: { runInThisContext: (code: string) => unknown } = await import(/* @vite-ignore */ VM_MODULE);
  session = new inspectorModule.Session();
  session.connect();
  session.on('Runtime.executionContextCreated', (m) => { const c = (m.params as any).context; if (contextId < 0 || c.auxData?.isDefault) contextId = c.id; });
  session.post('Runtime.enable', {}, () => undefined);
  runInThisContext = vmModule.runInThisContext;
  // obfuscator.io 的形状：顶层的字符串数组函数（第一次调用后换成只返回数组的函数）、不写缓存的解码函数、写缓存的解码函数
  runInThisContext([
    "function __obArr(){var s=['alpha','beta','gamma'];__obArr=function(){return s;};return __obArr();}",
    'function __obPure(i){return __obArr()[i];}',
    'function __obCaching(i){__obCaching.c=__obCaching.c||{};return __obCaching.c[i]=__obArr()[i];}',
    '__obArr();',
  ].join('\n'));
});
afterAll(() => session.disconnect());

const transport: CaptureTransport = async (method, params) => {
  calls.push(method);
  const box: { done: boolean; err: { message: string } | null; res: Json } = { done: false, err: null, res: {} };
  session.post(method, (params ?? {}) as Json, (err, res) => { box.done = true; box.err = err; box.res = res; });
  if (!box.done) throw new Error('inspector reply was not synchronous');
  if (box.err) throw new Error(box.err.message);
  return box.res;
};

describe('不暂停、在执行上下文里只读求值', () => {
  it('不写状态的解码调用求得出值；写缓存的被 V8 按副作用拒绝（不降级）', async () => {
    expect(contextId).toBeGreaterThan(0);
    const mc = new ManualCapture(transport);
    const ok = await mc.evaluateGlobal(contextId, '__obPure(1)');
    expect(ok).toMatchObject({ success: true, result: { type: 'string', value: 'beta' } });
    const blocked = await mc.evaluateGlobal(contextId, '__obCaching(2)');
    expect(blocked.success).toBe(false);
    expect(blocked.sideEffectBlocked).toBe(true);
    expect(runInThisContext('typeof __obCaching.c')).toBe('undefined');
  });

  it('函数结果带回定义位置；每次求值后释放这次留下的对象句柄；参数不对直接拒绝', async () => {
    const mc = new ManualCapture(transport);
    calls.length = 0;
    const fn = await mc.evaluateGlobal(contextId, '__obPure');
    expect(fn.success).toBe(true);
    expect(fn.result?.type).toBe('function');
    expect(fn.functionLocation).toBeTruthy();
    expect(calls).toContain('Runtime.releaseObjectGroup');
    expect(await mc.evaluateGlobal(contextId, '  ')).toMatchObject({ success: false });
    expect(await mc.evaluateGlobal(undefined as any, '1')).toMatchObject({ success: false });
  });
});
