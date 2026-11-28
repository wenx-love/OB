// Opus 5.5 对 B（DeepSeek 的分析 Worker 客户端）的独立复核反例。只读 src/，不改 DeepSeek 的测试。
// Usage: npx tsx scripts/p47-opus-review-b.mjs
import { DecoderAnalysisClient } from '../src/extension/devtools/decoder-analysis-client.ts';

const SRC = `var _0xc=['p','q'];function dec(i){return _0xc[i-1];}var z=dec(1)+dec(2);`;
const checks = [];
const check = (name, pass, actual) => checks.push({ name, pass, actual });
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

/** 手动应答的假 Worker：测试决定何时、以什么内容回复 */
class ManualWorker {
  static all = [];
  constructor() { this.received = []; this.terminated = false; this.onmessage = null; this.onerror = null; this.onmessageerror = null; ManualWorker.all.push(this); }
  postMessage(m) { if (this.terminated) throw new Error('terminated'); this.received.push(m); }
  reply(id, data) { this.onmessage?.({ data: { id, ...data } }); }
  terminate() { this.terminated = true; }
}
const ok = (tag) => ({ ok: true, result: { analyzed: true, candidates: [], tag } });
const make = () => { ManualWorker.all = []; return new DecoderAnalysisClient({ createWorker: () => new ManualWorker(), timeoutMs: 60000 }); };
const settleCounter = (p) => { const s = { n: 0, v: undefined }; p.then((v) => { s.n++; s.v = v; }); return s; };

// R1 取消后旧 Worker 的迟到回包不影响下一轮同一 key 的任务
{
  const c = make();
  const first = settleCounter(c.analyze({ scriptId: '7', source: SRC }));
  await tick();
  const w1 = ManualWorker.all[0];
  c.cancelAll('页面已刷新');
  const second = settleCounter(c.analyze({ scriptId: '7', source: SRC }));
  await tick();
  const w2 = ManualWorker.all[1];
  w1.reply(w1.received[0].id, ok('stale-from-w1'));
  await tick();
  const beforeW2 = second.n;
  w2.reply(w2.received[0].id, ok('fresh-from-w2'));
  await tick();
  check('R1 迟到回包被忽略，新任务只由新 Worker 结束', first.n === 1 && first.v.kind === 'error' && beforeW2 === 0 && second.n === 1 && second.v.result?.tag === 'fresh-from-w2',
    { first: first.v, beforeW2, second: second.v, workers: ManualWorker.all.length });
  c.dispose();
}

// R2 并发等待者（排队中合并 + 执行中合并）在原生 error 后各结束一次，随后的普通重试成功
{
  const c = make();
  const a = settleCounter(c.analyze({ scriptId: 'a', source: SRC }));
  const b1 = settleCounter(c.analyze({ scriptId: 'b', source: SRC }));
  const b2 = settleCounter(c.analyze({ scriptId: 'b', source: SRC })); // 合并到排队中的 b
  await tick();
  const w1 = ManualWorker.all[0];
  const a2 = settleCounter(c.analyze({ scriptId: 'a', source: SRC })); // 合并到执行中的 a（轮询）
  w1.onerror?.({ message: 'native crash' });
  await tick(250);
  const w2 = ManualWorker.all[1];
  w2.reply(w2.received[0].id, ok('b-ok'));
  await tick(250);
  const retry = settleCounter(c.analyze({ scriptId: 'a', source: SRC }));
  await tick();
  const w2b = ManualWorker.all[1];
  w2b.reply(w2b.received.at(-1).id, ok('a-retry'));
  await tick();
  check('R2 每个等待者恰好结束一次；a 失败、b 成功、a 重试成功',
    [a, a2, b1, b2, retry].every((s) => s.n === 1) && a.v.kind === 'error' && a2.v.kind === 'error' && b1.v.result?.tag === 'b-ok' && b2.v.result?.tag === 'b-ok' && retry.v.result?.tag === 'a-retry',
    { a: a.v, a2: a2.v, b1: b1.v?.kind, b2: b2.v?.kind, retry: retry.v, stats: c.stats() });
  c.dispose();
}

// R3 force 重新分析与同 key 普通请求并存：普通请求不应拿到 force 之前的旧结果后、force 结果又覆盖不同的值（记录实际行为）
{
  const c = make();
  const p1 = settleCounter(c.analyze({ scriptId: 'f', source: SRC }));
  await tick();
  const w = ManualWorker.all[0];
  const forced = settleCounter(c.analyze({ scriptId: 'f', source: SRC }, { force: true }));
  w.reply(w.received[0].id, ok('v1'));
  await tick();
  const plain = settleCounter(c.analyze({ scriptId: 'f', source: SRC }));
  await tick();
  w.reply(w.received.at(-1).id, ok('v2'));
  await tick();
  check('R3 force 进行中时普通请求合并到 force 任务（不返回 force 前的旧结果）', plain.v?.result?.tag === 'v2',
    { p1: p1.v?.result?.tag, forced: forced.v?.result?.tag, plain: plain.v?.result?.tag, posted: w.received.length });
  c.dispose();
}

for (const c of checks) console.log((c.pass ? 'PASS ' : 'FAIL ') + c.name + (c.pass ? '' : '\n  ' + JSON.stringify(c.actual)));
process.exitCode = checks.every((c) => c.pass) ? 0 : 1;
