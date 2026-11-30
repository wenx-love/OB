// O 行（2026-11-28）：断点时按位置批量读解码函数缓存，同一组实参出现在多个调用位置。
// 从缓存读取的手动记录（manualSource: cache-read）合起来仍只算 1 次观测；单次观测的严格检查逐个位置做，全部通过才验证。
// 手动求值（manualSource: evaluate）的记录不走这条路，仍按「单次观测只能对应一个调用点」（见 manual-auto-merge.test.ts）。
import { describe, it, expect } from 'vitest';
import { computeCapturePlan, type CdpPosition } from '../src/core/capture-plan.js';
import { validateCaptures, type ValidationScript } from '../src/core/capture-validation.js';
import { dryRunReplacements } from '../src/core/replacement-dryrun.js';
import { applyVerifiedReplacements } from '../src/core/verified-replacer.js';
import { planManualCapture, buildManualCapture, MANUAL_SEQ_BASE } from '../src/core/manual-capture-convert.js';
import type { DecoderCapture } from '../src/extension/debugger/capture-engine.js';

const NL = String.fromCharCode(10);
const src = (...lines: string[]): string => lines.join(NL);
const ARR = `var _arr = ['alpha', 'beta', 'gamma', 'delta', 'epsilon'];`;

function locate(source: string, needle: string, nth = 0): CdpPosition {
  let index = -1;
  for (let i = 0; i <= nth; i++) {
    index = source.indexOf(needle, index + 1);
    if (index < 0) throw new Error('needle not found: ' + needle);
  }
  const before = source.slice(0, index).split(NL);
  return { lineNumber: before.length - 1, columnNumber: before[before.length - 1].length };
}

function record(script: ValidationScript, needle: string, nth: number, value: string, seq: number, source: 'cache-read' | 'evaluate'): DecoderCapture {
  const plan0 = computeCapturePlan(script.source, script.source.indexOf('function dec'));
  const plan = planManualCapture(script, plan0.entry!, 'dec', locate(script.source, needle, nth));
  if (!plan.ok) throw new Error(plan.code + ': ' + plan.message);
  const built = buildManualCapture(
    plan,
    { success: true, result: { type: 'string', value: plan.bindingFingerprint } },
    { success: true, result: { type: 'string', value } },
    { scriptUrl: script.url ?? '', seq: MANUAL_SEQ_BASE + seq, timestamp: 1 },
  );
  if (!built.ok) throw new Error(built.code + ': ' + built.message);
  built.capture.manualSource = source;
  return built.capture;
}

async function chain(captures: DecoderCapture[], script: ValidationScript) {
  const report = validateCaptures(captures, [script]);
  const dry = await dryRunReplacements(report, [script]);
  const applied = await applyVerifiedReplacements(dry, script);
  return { report, dry, applied };
}

const PURE = src(ARR, 'function dec(i) {', '  return _arr[i];', '}', 'var p = dec(1);', 'var q = dec(1);', 'var r = dec(1);');
const PURE_SCRIPT: ValidationScript = { scriptId: 's1', source: PURE, url: 'http://test/pure.js', startLine: 0, startColumn: 0 };

describe('同一组实参在多个位置，都从缓存读出', () => {
  it('两个位置都有缓存读取的记录：逐个位置通过单次观测检查 → 只替换这两处，第三处没有记录保持原样', async () => {
    const { report, dry, applied } = await chain([record(PURE_SCRIPT, 'dec(1)', 0, 'beta', 1, 'cache-read'), record(PURE_SCRIPT, 'dec(1)', 1, 'beta', 2, 'cache-read')], PURE_SCRIPT);
    expect(report.groups).toHaveLength(1);
    const g = report.groups[0];
    expect(g.status).toBe('verified');
    expect(g.observations).toBe(1);
    expect(g.evidence).toBe('single-observation');
    expect(g.reasons.map((r) => r.code)).toContain('single-observation-per-position');
    expect(dry.candidates).toHaveLength(2);
    expect(applied.code).toBe(src(ARR, 'function dec(i) {', '  return _arr[i];', '}', 'var p = "beta";', 'var q = "beta";', 'var r = dec(1);'));
  });

  // 2026-11-30 改规则（nhsa，obfuscator.io 解码函数没有缓存）：帧内求值的记录也按这个位置的字面量实参取值、经静态计划绑定到这个位置，
  // 与缓存读取一样逐个位置做单次观测检查；仍只算 1 次观测（不叠加）。原来判证据不足，axios 函数里出现 10 次的 headers 一个都不换
  it('同样两处，记录来自手动求值（evaluate）：逐个位置通过单次观测检查 → 只替换这两处，第三处没有记录保持原样', async () => {
    const { report, dry, applied } = await chain([record(PURE_SCRIPT, 'dec(1)', 0, 'beta', 1, 'evaluate'), record(PURE_SCRIPT, 'dec(1)', 1, 'beta', 2, 'evaluate')], PURE_SCRIPT);
    expect(report.groups[0].status).toBe('verified');
    expect(report.groups[0].observations).toBe(1);
    expect(report.groups[0].reasons.map((r) => r.code)).toContain('single-observation-per-position');
    expect(dry.candidates).toHaveLength(2);
    expect(applied.code).toBe(src(ARR, 'function dec(i) {', '  return _arr[i];', '}', 'var p = "beta";', 'var q = "beta";', 'var r = dec(1);'));
  });

  it('一处缓存读取、一处手动求值：两处都有按位置取值的记录 → 都替换', async () => {
    const { report, dry } = await chain([record(PURE_SCRIPT, 'dec(1)', 0, 'beta', 1, 'cache-read'), record(PURE_SCRIPT, 'dec(1)', 1, 'beta', 2, 'evaluate')], PURE_SCRIPT);
    expect(report.groups[0].status).toBe('verified');
    expect(dry.candidates).toHaveLength(2);
  });

  it('两处缓存读取的值不同：同参不同值 → unstable，不替换', async () => {
    const { report, dry } = await chain([record(PURE_SCRIPT, 'dec(1)', 0, 'beta', 1, 'cache-read'), record(PURE_SCRIPT, 'dec(1)', 1, 'zzz', 2, 'cache-read')], PURE_SCRIPT);
    expect(report.groups[0].status).toBe('unstable');
    expect(dry.candidates).toEqual([]);
  });

  it('混合组（DeepSeek 第二轮）：一处记录的源码实参不符 → 整组仍 insufficient，只有独立通过的位置进入候选并替换', async () => {
    const MIX = src(ARR, 'function dec(i) {', '  return _arr[i];', '}', 'var p = dec(1);', 'var q = dec(2);');
    const MIX_SCRIPT: ValidationScript = { scriptId: 's3', source: MIX, url: 'http://test/mix.js', startLine: 0, startColumn: 0 };
    const good = record(MIX_SCRIPT, 'dec(1)', 0, 'beta', 1, 'cache-read');
    const bad = record(MIX_SCRIPT, 'dec(1)', 0, 'beta', 2, 'cache-read');
    const q = locate(MIX, 'dec(2)', 0);
    bad.callLocation = { ...q };
    bad.callLocations = [{ ...q }];
    const { report, dry, applied } = await chain([good, bad], MIX_SCRIPT);
    expect(report.groups).toHaveLength(1);
    const g = report.groups[0];
    expect(g.status).toBe('insufficient');
    expect(g.verifiedLocations).toEqual([locate(MIX, 'dec(1)', 0)]);
    expect(g.reasons.map((r) => r.code)).toContain('single-observation-partial');
    expect(dry.candidates).toHaveLength(1);
    expect(dry.candidates[0].position).toEqual(locate(MIX, 'dec(1)', 0));
    expect(dry.rejections.some((r) => r.position && r.position.lineNumber === q.lineNumber && r.position.columnNumber === q.columnNumber)).toBe(true);
    expect(applied.code).toBe(src(ARR, 'function dec(i) {', '  return _arr[i];', '}', 'var p = "beta";', 'var q = dec(2);'));
  });

  it('函数读取了函数外被改写的状态：逐个位置的严格检查都不通过 → 不替换', async () => {
    const STATE = src(`var _arr = ['a', 'b'];`, 'var off = 0;', 'function dec(i) {', '  return _arr[i + off];', '}', 'off = 1;', 'var x = dec(0);', 'var y = dec(0);');
    const STATE_SCRIPT: ValidationScript = { scriptId: 's2', source: STATE, url: 'http://test/state.js', startLine: 0, startColumn: 0 };
    const { report, dry, applied } = await chain([record(STATE_SCRIPT, 'dec(0)', 0, 'b', 1, 'cache-read'), record(STATE_SCRIPT, 'dec(0)', 1, 'b', 2, 'cache-read')], STATE_SCRIPT);
    expect(report.groups[0].status).toBe('insufficient');
    expect(report.groups[0].reasons.map((r) => r.code)).toContain('single-obs:outer-mutable-state');
    expect(dry.candidates).toEqual([]);
    expect(applied.code).toBe(STATE);
  });
});
