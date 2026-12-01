import { describe, it, expect, vi } from 'vitest';
import { discoverDecoders } from '../src/core/decoder-discovery.js';
import { DecoderAnalysisClient } from '../src/extension/devtools/decoder-analysis-client.js';

// Phase 4.7 面板性能修复：队列、去重、失败、取消、超时的语义测试。
// 用假的 Worker 注入，验证真实的客户端逻辑；不做任何静态分析以外的浏览器操作，不访问外部站点。

/** 一个可编程的假 Worker：记录收到的任务，按模式回结果、回错误、或永不回复 */
class FakeWorker {
  static instances: FakeWorker[] = [];
  /** 由测试在调用 analyze 之前设置：决定接下来这批任务的行为 */
  static mode: 'ok' | 'throw' | 'silent' | 'throwPost' = 'ok';
  onmessage: ((ev: { data: any }) => void) | null = null;
  onerror: ((ev: any) => void) | null = null;
  onmessageerror: ((ev: any) => void) | null = null;
  received: any[] = [];
  terminated = false;

  constructor() { FakeWorker.instances.push(this); }

  postMessage(msg: any): void {
    if (this.terminated) throw new Error('worker terminated');
    if (FakeWorker.mode === 'throwPost') throw new Error('模拟 postMessage 失败');
    this.received.push(msg);
    if (FakeWorker.mode === 'silent') return;
    const finish = (): void => {
      if (this.terminated) return;
      if (FakeWorker.mode === 'throw') { this.onmessage?.({ data: { id: msg.id, ok: false, error: '模拟 Worker 内部异常' } }); return; }
      const result = discoverDecoders(msg.source, msg.scriptId, msg.scriptUrl);
      this.onmessage?.({ data: { id: msg.id, ok: true, result } });
    };
    // 异步完成，模拟真实 Worker 的消息往返
    setTimeout(finish, 0);
  }

  terminate(): void { this.terminated = true; }
}

function makeClient(hooks: any = {}): { client: DecoderAnalysisClient; workers: FakeWorker[] } {
  FakeWorker.instances = [];
  FakeWorker.mode = 'ok';
  const client = new DecoderAnalysisClient({ createWorker: () => new FakeWorker() as any, ...hooks });
  return { client, workers: FakeWorker.instances };
}

const SRC = `var _0xc=['p','q'];function dec(i){return _0xc[i-1];}var z=dec(1)+dec(2);`;

describe('分析客户端：队列、去重、失败与取消', () => {
  it('串行队列：并发上限为 1，任务按到达顺序执行', async () => {
    const { client, workers } = makeClient();
    workers.length = 0;
    const a = client.analyze({ scriptId: 'a', source: SRC });
    const b = client.analyze({ scriptId: 'b', source: SRC });
    const c = client.analyze({ scriptId: 'c', source: SRC });
    const r = await Promise.all([a, b, c]);
    expect(r.every((x) => x.kind === 'result')).toBe(true);
    expect(client.stats().queued).toBe(0);
    expect(client.stats().inflight).toBe(false);
    // 只创建了一个 Worker（串行复用）
    expect(FakeWorker.instances.length).toBe(1);
    expect(FakeWorker.instances[0].received.map((m) => m.scriptId)).toEqual(['a', 'b', 'c']);
    client.dispose();
  });

  it('去重：同一 scriptId 重复请求只分析一次，结果复用', async () => {
    const { client } = makeClient();
    const first = await client.analyze({ scriptId: 'dup', source: SRC });
    const second = await client.analyze({ scriptId: 'dup', source: SRC });
    expect(first.kind).toBe('result');
    expect(second.kind).toBe('result');
    expect(FakeWorker.instances[0].received.length).toBe(1);
    client.dispose();
  });

  it('去重：同一 scriptId 并发到达时合并成一次分析', async () => {
    const { client, workers } = makeClient();
    workers.length = 0;
    const p1 = client.analyze({ scriptId: 'same', source: SRC });
    const p2 = client.analyze({ scriptId: 'same', source: SRC });
    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1.kind).toBe('result');
    expect(r2.kind).toBe('result');
    expect(FakeWorker.instances[0].received.length).toBe(1);
    client.dispose();
  });

  it('force=true 绕过缓存重新分析，但仍走同一队列且不阻塞调用方', async () => {
    const { client } = makeClient();
    await client.analyze({ scriptId: 'f', source: SRC });
    await client.analyze({ scriptId: 'f', source: SRC }, { force: true });
    expect(FakeWorker.instances[0].received.length).toBe(2);
    client.dispose();
  });

  it('Worker 内部异常 → 显式错误，不返回伪造的成功结果', async () => {
    const { client, workers } = makeClient();
    workers.length = 0;
    FakeWorker.mode = 'throw';
    const p = client.analyze({ scriptId: 'boom', source: SRC });
    const r = await p;
    expect(r.kind).toBe('error');
    expect(r.kind === 'error' && r.error).toContain('模拟 Worker 内部异常');
    client.dispose();
  }, 60000);

  it('分析本身失败（源码语法错误）→ 作为合法结果透传 analyzed:false', async () => {
    const { client } = makeClient();
    const r = await client.analyze({ scriptId: 'bad', source: 'function ( {' });
    expect(r.kind).toBe('result');
    expect(r.kind === 'result' && r.result.analyzed).toBe(false);
    expect(r.kind === 'result' && typeof r.result.error).toBe('string');
    client.dispose();
  });

  it('超时 → 显式失败并重建 Worker，后续任务仍可完成（失败后恢复）', async () => {
    vi.useFakeTimers();
    try {
      const { client } = makeClient({ timeoutMs: 50 });
      FakeWorker.mode = 'silent';
      const p = client.analyze({ scriptId: 'hang', source: SRC });
      await vi.advanceTimersByTimeAsync(60);
      const r = await p;
      expect(r.kind).toBe('error');
      expect(r.kind === 'error' && r.error).toContain('超时');
      // 恢复：同一 job 重试发出新请求，并用新 Worker 正常完成
      FakeWorker.mode = 'ok';
      const retry = client.analyze({ scriptId: 'hang', source: SRC });
      await vi.advanceTimersByTimeAsync(60);
      const r2 = await retry;
      expect(r2.kind).toBe('result');
      const good = client.analyze({ scriptId: 'good', source: SRC });
      await vi.advanceTimersByTimeAsync(60);
      const r3 = await good;
      expect(r3.kind).toBe('result');
      client.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it('Worker 构造失败 → onWorkerUnavailable 且任务显式失败，不伪装成功', async () => {
    const events: string[] = [];
    const client = new DecoderAnalysisClient({
      createWorker: () => { throw new Error('Worker 不可用'); },
      onWorkerUnavailable: (r) => events.push(r),
    });
    const r = await client.analyze({ scriptId: 'w', source: SRC });
    expect(r.kind).toBe('error');
    expect(events.length).toBeGreaterThan(0);
    client.dispose();
  });

  it('取消：在飞行与排队的任务全部以显式错误结束，缓存被清空', async () => {
    const { client, workers } = makeClient();
    workers.length = 0;
    const p1 = client.analyze({ scriptId: 'k1', source: SRC });
    const p2 = client.analyze({ scriptId: 'k2', source: SRC });
    FakeWorker.mode = 'silent';
    client.cancelAll('页面已刷新，分析任务已取消');
    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1.kind).toBe('error');
    expect(r2.kind).toBe('error');
    expect(r1.kind === 'error' && r1.error).toContain('取消');
    expect(client.stats().cached).toBe(0);
    expect(client.stats().queued).toBe(0);
    expect(client.stats().inflight).toBe(false);
    FakeWorker.mode = 'ok';
    const retry = await client.analyze({ scriptId: 'k1', source: SRC });
    expect(retry.kind).toBe('result');
    client.dispose();
  });

  it('面板关闭（dispose）：后续请求显式失败，Worker 被终止', async () => {
    const { client, workers } = makeClient();
    workers.length = 0;
    await client.analyze({ scriptId: 'd', source: SRC });
    const w = FakeWorker.instances[0];
    client.dispose();
    expect(w.terminated).toBe(true);
    const r = await client.analyze({ scriptId: 'after', source: SRC });
    expect(r.kind).toBe('error');
  });

  it('队列上限：超限的任务显式失败，不静默丢弃', async () => {
    const { client } = makeClient();
    FakeWorker.mode = 'silent'; // 队列不会推进，从而把上限真正压出来
    const ps: Promise<any>[] = [];
    for (let i = 0; i < 100; i++) ps.push(client.analyze({ scriptId: 'q' + i, source: SRC }));
    // 前 64 个被接受，其余立刻以显式错误结束（await Promise.all 会因在飞行任务永不结束而挂住）
    const settled = await Promise.all(ps.map((p) => Promise.race([p, Promise.resolve('pending')])));
    const failed = settled.filter((r: any) => r && r.kind === 'error');
    // 队列上限 64 含在飞行任务：1 个在飞行 + 63 个排队，其余显式失败
    expect(failed.length).toBe(36);
    expect(failed.every((r: any) => typeof r.error === 'string' && r.error.includes('队列已满'))).toBe(true);
    // 队列长度始终有界，没有被撑爆
    expect(client.stats().queued).toBeLessThanOrEqual(64);
    client.cancelAll('测试结束');
  }, 60000);

  it('无界积压防护：大量任务下队列长度始终有界', async () => {
    const { client, workers } = makeClient();
    workers.length = 0;
    FakeWorker.instances.length = 0;
    const ps: Promise<any>[] = [];
    for (let i = 0; i < 200; i++) ps.push(client.analyze({ scriptId: 'b' + i, source: SRC }));
    expect(client.stats().queued).toBeLessThanOrEqual(64);
    await Promise.all(ps);
    expect(client.stats().queued).toBe(0);
    client.dispose();
  }, 120000);

  it('Worker 原生 error：当前任务立即失败，排队任务在新 Worker 继续', async () => {
    const { client, workers } = makeClient({ timeoutMs: 1000 });
    workers.length = 0;
    FakeWorker.mode = 'silent';
    const p1 = client.analyze({ scriptId: 'native-1', source: SRC });
    const p2 = client.analyze({ scriptId: 'native-2', source: SRC });
    expect(workers.length).toBe(1);
    FakeWorker.mode = 'ok';
    const first = workers[0];
    first.onerror?.({ message: 'native boom' });
    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1.kind).toBe('error');
    expect(r1.kind === 'error' && r1.error).toContain('native boom');
    expect(r2.kind).toBe('result');
    expect(first.terminated).toBe(true);
    expect(workers.length).toBe(2);
    expect(client.stats().inflight).toBe(false);
    client.dispose();
  });

  it('Worker messageerror：当前任务失败，后续任务可恢复', async () => {
    const { client, workers } = makeClient({ timeoutMs: 1000 });
    workers.length = 0;
    FakeWorker.mode = 'silent';
    const p1 = client.analyze({ scriptId: 'msg-1', source: SRC });
    const p2 = client.analyze({ scriptId: 'msg-2', source: SRC });
    FakeWorker.mode = 'ok';
    workers[0].onmessageerror?.({ data: 'bad-clone' });
    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1.kind).toBe('error');
    expect(r1.kind === 'error' && r1.error).toContain('消息');
    expect(r2.kind).toBe('result');
    const retry = await client.analyze({ scriptId: 'msg-1', source: SRC });
    expect(retry.kind).toBe('result');
    client.dispose();
  });

  it('旧 Worker 的迟到 error 不会结束新 Worker 的任务', async () => {
    const { client, workers } = makeClient({ timeoutMs: 1000 });
    workers.length = 0;
    FakeWorker.mode = 'silent';
    const p1 = client.analyze({ scriptId: 'old-1', source: SRC });
    const p2 = client.analyze({ scriptId: 'old-2', source: SRC });
    FakeWorker.mode = 'ok';
    const oldWorker = workers[0];
    oldWorker.onerror?.({ message: 'first crash' });
    await p1;
    await p2;
    // 新 Worker 已接管；旧句柄再次报错不能影响它
    oldWorker.onerror?.({ message: 'late crash' });
    const r3 = await client.analyze({ scriptId: 'old-3', source: SRC });
    expect(r3.kind).toBe('result');
    client.dispose();
  });

  it('postMessage 抛错：当前任务失败，下一条任务重建 Worker 后成功', async () => {
    const { client } = makeClient({ timeoutMs: 1000 });
    FakeWorker.mode = 'throwPost';
    const first = await client.analyze({ scriptId: 'post-1', source: SRC });
    expect(first.kind).toBe('error');
    FakeWorker.mode = 'ok';
    const retry = await client.analyze({ scriptId: 'post-1', source: SRC });
    expect(retry.kind).toBe('result');
    const second = await client.analyze({ scriptId: 'post-2', source: SRC });
    expect(second.kind).toBe('result');
    client.dispose();
  });

  it('同一 scriptId 源码变化时重新分析，不复用旧结果', async () => {
    const { client } = makeClient();
    FakeWorker.mode = 'ok';
    const a = `var _0xa=['x'];function dec(i){return _0xa[i-1];}dec(1);`;
    const b = `var _0xb=['y'];function dec(i){return _0xb[i-1];}dec(1);`;
    const r1 = await client.analyze({ scriptId: 'reuse', source: a });
    const r2 = await client.analyze({ scriptId: 'reuse', source: b });
    expect(r1.kind).toBe('result');
    expect(r2.kind).toBe('result');
    expect(FakeWorker.instances[0].received.length).toBe(2);
    expect(FakeWorker.instances[0].received[0].source).toBe(a);
    expect(FakeWorker.instances[0].received[1].source).toBe(b);
    client.dispose();
  });

  it('Worker 原生 error 后，同一 job 的普通重试会发出新请求并成功', async () => {
    const { client, workers } = makeClient({ timeoutMs: 1000 });
    workers.length = 0;
    FakeWorker.mode = 'silent';
    const first = client.analyze({ scriptId: 'retry-same', source: SRC });
    expect(workers.length).toBe(1);
    FakeWorker.mode = 'ok';
    workers[0].onerror?.({ message: 'retry boom' });
    const r1 = await first;
    expect(r1.kind).toBe('error');
    const r2 = await client.analyze({ scriptId: 'retry-same', source: SRC });
    expect(r2.kind).toBe('result');
    expect(workers.length).toBe(2);
    expect(workers[1].received.length).toBe(1);
    client.dispose();
  });

  it('原生解析失败：结果保留 analyzed:false，最近任务状态为 failed', async () => {
    const events: any[] = [];
    const { client } = makeClient({ onTaskUpdate: (e: any) => events.push(e) });
    const bad = await client.analyze({ scriptId: 'parse-bad', source: 'function {' });
    expect(bad.kind).toBe('result');
    expect(bad.kind === 'result' && bad.result.analyzed).toBe(false);
    const failed = events[events.length - 1];
    expect(failed.status).toBe('failed');
    expect(failed.error).toContain('Unexpected token');
    const good = await client.analyze({ scriptId: 'parse-good', source: 'var x = 1;' });
    expect(good.kind).toBe('result');
    expect(good.kind === 'result' && good.result.analyzed).toBe(true);
    const succeeded = events[events.length - 1];
    expect(succeeded.status).toBe('succeeded');
    client.dispose();
  });

  it('并发等待者在 Worker error 后各收到一次同一结算', async () => {
    const { client, workers } = makeClient({ timeoutMs: 1000 });
    workers.length = 0;
    FakeWorker.mode = 'silent';
    const p1 = client.analyze({ scriptId: 'waiters', source: SRC });
    const p2 = client.analyze({ scriptId: 'waiters', source: SRC });
    FakeWorker.mode = 'ok';
    workers[0].onerror?.({ message: 'waiters boom' });
    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1.kind).toBe('error');
    expect(r1.kind === 'error' && r1.error).toContain('waiters boom');
    expect(r2.kind).toBe('error');
    expect(r2.kind === 'error' && r2.error).toContain('waiters boom');
    expect(client.stats().inflight).toBe(false);
    client.dispose();
  });

  it('任务信息关联请求编号、源码版本、状态和耗时', async () => {
    const events: any[] = [];
    const { client } = makeClient({ onTaskUpdate: (e: any) => events.push(e) });
    const r = await client.analyze({ scriptId: 'info', source: SRC });
    expect(r.kind).toBe('result');
    expect(events.some((e) => e.status === 'queued')).toBe(true);
    expect(events.some((e) => e.status === 'running')).toBe(true);
    expect(events.some((e) => e.status === 'succeeded')).toBe(true);
    const final = events[events.length - 1];
    expect(final.requestId).toBeGreaterThan(0);
    expect(final.scriptId).toBe('info');
    expect(final.sourceVersion).toBeTruthy();
    expect(final.elapsedMs).toBeGreaterThanOrEqual(0);
    const snapshot = client.taskSnapshot();
    expect(snapshot.recent[0].requestId).toBe(final.requestId);
    client.dispose();
  });

  it('队列满后拥堵解除，目标可以重试并成功', async () => {
    const { client } = makeClient();
    FakeWorker.mode = 'silent';
    const ps: Promise<any>[] = [];
    for (let i = 0; i < 100; i++) ps.push(client.analyze({ scriptId: 'full-' + i, source: SRC }));
    const target = await client.analyze({ scriptId: 'target', source: SRC });
    expect(target.kind).toBe('error');
    expect(target.kind === 'error' && target.error).toContain('队列已满');
    client.cancelAll('测试解除拥堵');
    FakeWorker.mode = 'ok';
    const retry = await client.analyze({ scriptId: 'target', source: SRC });
    expect(retry.kind).toBe('result');
    client.dispose();
  });
});

// 2026-11-30 用户：「每次都要等 Decoder 跑完吗」。选中的脚本、断点停在的脚本排到分析队列最前面
describe('分析客户端：优先分析某个脚本', () => {
  it('排队中的脚本移到队首；正在执行的不打断，其余保持原来的相对顺序', async () => {
    const { client } = makeClient();
    const all = ['a', 'b', 'c', 'd'].map((id) => client.analyze({ scriptId: id, source: SRC }));
    // a 已经开始执行（并发上限 1），b、c、d 在排队
    expect(client.prioritize('d')).toBe(true);
    expect(client.prioritize('a')).toBe(false); // 正在执行，不在队列里
    expect(client.prioritize('zzz')).toBe(false);
    const r = await Promise.all(all);
    expect(r.every((x) => x.kind === 'result')).toBe(true);
    expect(FakeWorker.instances[0].received.map((m) => m.scriptId)).toEqual(['a', 'd', 'b', 'c']);
    client.dispose();
  });

  it('已经在队首时不改变顺序；已完成的脚本返回 false', async () => {
    const { client } = makeClient();
    const all = ['a', 'b', 'c'].map((id) => client.analyze({ scriptId: id, source: SRC }));
    expect(client.prioritize('b')).toBe(true);
    await Promise.all(all);
    expect(FakeWorker.instances[0].received.map((m) => m.scriptId)).toEqual(['a', 'b', 'c']);
    expect(client.prioritize('b')).toBe(false);
    client.dispose();
  });
});

// 2026-12-01 jianyu360：反调试生成的匿名脚本把队列（上限 64）占满，用户选中、断点停在的脚本被拒、再也没分析
describe('分析客户端：队列满时优先任务不被拒', () => {
  it('队列满：普通任务被拒；优先任务排到队首，排在最后的普通任务让位（显式失败，可重排）', async () => {
    const { client } = makeClient();
    FakeWorker.mode = 'silent';
    const ps: Promise<any>[] = [];
    for (let i = 0; i < 64; i++) ps.push(client.analyze({ scriptId: 'full-' + i, source: SRC + '//' + i }));
    expect(client.room()).toBe(0);
    const plain = await client.analyze({ scriptId: 'plain', source: SRC });
    expect(plain.kind === 'error' && plain.error).toContain('队列已满');
    expect(client.isRunning('full-0')).toBe(true);
    FakeWorker.mode = 'ok';
    const target = client.analyze({ scriptId: 'target', source: SRC + '//t' }, { priority: true });
    // 让位的是最后一个排队的普通任务 full-63
    const evicted = await ps[63];
    expect(evicted.kind === 'error' && evicted.error).toContain('让位给选中的脚本');
    // 正在分析的普通任务 full-0 被打断（旧 Worker 结束），target 立刻在新 Worker 上执行，full-0 排在它后面从头分析
    expect(client.isRunning('target')).toBe(true);
    expect(FakeWorker.instances[0].terminated).toBe(true);
    expect((await target).kind).toBe('result');
    expect((await ps[0]).kind).toBe('result');
    expect(FakeWorker.instances[1].received.slice(0, 2).map((m) => m.scriptId)).toEqual(['target', 'full-0']);
    client.cancelAll('测试结束');
  });

  it('优先任务打断正在分析的普通任务；不打断正在分析的优先任务；prioritize 默认不打断', async () => {
    const { client } = makeClient();
    FakeWorker.mode = 'silent';
    const big = client.analyze({ scriptId: 'big', source: SRC + '//big' });
    const q = client.analyze({ scriptId: 'q', source: SRC + '//q' });
    // prioritize 默认（不带 preempt）只挪队列，不打断 big
    expect(client.prioritize('q')).toBe(true);
    expect(client.isRunning('big')).toBe(true);
    // 带 preempt：q 打断 big
    expect(client.prioritize('q', true)).toBe(true);
    expect(client.isRunning('q')).toBe(true);
    expect(FakeWorker.instances[0].terminated).toBe(true);
    // 另一个优先任务不打断正在分析的优先任务 q，排在队首等它
    const p2 = client.analyze({ scriptId: 'p2', source: SRC + '//p2' }, { priority: true });
    expect(client.isRunning('q')).toBe(true);
    expect(FakeWorker.instances.length).toBe(2);
    FakeWorker.mode = 'ok';
    const w = FakeWorker.instances[1];
    w.onmessage?.({ data: { id: w.received[0].id, ok: true, result: discoverDecoders(SRC + '//q', 'q') } });
    const r = await Promise.all([q, p2, big]);
    expect(r.every((x) => x.kind === 'result')).toBe(true);
    expect(w.received.map((m) => m.scriptId)).toEqual(['q', 'p2', 'big']);
    client.dispose();
  });

  it('已在排队的脚本再按优先提交：挪到队首、打断正在分析的普通任务，不重复排队', async () => {
    const { client } = makeClient();
    const all = ['a', 'b', 'c'].map((id) => client.analyze({ scriptId: id, source: SRC + '//' + id }));
    const again = client.analyze({ scriptId: 'c', source: SRC + '//c' }, { priority: true });
    const r = await Promise.all([...all, again]);
    expect(r.every((x) => x.kind === 'result')).toBe(true);
    // a 正在分析时被打断（旧 Worker 结束），新 Worker 上依次是 c、a（从头分析）、b；c 只分析一次
    expect(FakeWorker.instances[0].terminated).toBe(true);
    expect(FakeWorker.instances[1].received.map((m) => m.scriptId)).toEqual(['c', 'a', 'b']);
    client.dispose();
  });
});
