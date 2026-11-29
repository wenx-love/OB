// T 行修复 DeepSeek 复核（2026-11-29）后的补充用例：
//  ① 切出规则只在解码代码那一段里找表达式语句：业务代码开始之后的语句（哪怕只引用解码名字）不切进沙箱；
//    依赖声明之前的页面配置语句跳过但不终止（真实归档的结构）；
//  ② 核对按不同的调用表达式计数；
//  ③ Math.random 与无法静态确定的 Math 成员访问拒绝，Math.floor 等照常；
//  ④ 状态型解码函数（每次调用改外部计数）：沙箱值即使核对「通过」，进入验证时也被单次观测的静态检查拒绝，不会被替换。
import { describe, it, expect } from 'vitest';
import vm from 'node:vm';
import { planSandboxProgram, buildSandboxEval, crossCheckSandbox } from '../src/core/sandbox-decode.js';
import { computeCapturePlan, type CdpPosition } from '../src/core/capture-plan.js';
import { validateCaptures, type ValidationScript } from '../src/core/capture-validation.js';
import { planManualCapture, buildManualCapture, MANUAL_SEQ_BASE } from '../src/core/manual-capture-convert.js';
import type { DecoderCapture } from '../src/extension/debugger/capture-engine.js';

const NL = String.fromCharCode(10);
const src = (...lines: string[]): string => lines.join(NL);
const run = (code: string): unknown[] => JSON.parse(vm.runInContext(code, vm.createContext({}), { timeout: 5000 }) as string);

describe('① 切出规则：只在解码代码那一段里找', () => {
  it('业务代码开始之后的语句不切进来；之前的页面配置跳过但不终止，旋转语句照常切进来', () => {
    const code = src(
      'window.cfg = "x";',
      'var arr = ["c", "a", "b"];',
      'function dec(i) { return arr[i]; }',
      '(function (a, n) { while (n--) a.push(a.shift()); })(arr, 1);',
      'function run() { return dec(0); }',
      'run();',
      'arr[0] = "X";',
      'arr.push("late");',
    );
    const p = planSandboxProgram(code, 'dec');
    expect(p.ok).toBe(true);
    if (!p.ok) return;
    const texts = p.statements.map((s) => code.slice(s.start, s.end));
    expect(texts).toEqual([
      'var arr = ["c", "a", "b"];',
      'function dec(i) { return arr[i]; }',
      '(function (a, n) { while (n--) a.push(a.shift()); })(arr, 1);',
    ]);
    expect(run(buildSandboxEval(p, ['dec(0)', 'dec(2)']))).toEqual(['a', 'c']);
  });
});

describe('② 核对按不同的调用表达式计数', () => {
  const rv = (v: string) => ({ type: 'string', value: v } as any);
  it('同一个调用重复三次只算一个，不信任；三个不同调用才信任', () => {
    expect(crossCheckSandbox([1, 2, 3].map(() => ({ expression: 'dec(0)', sandbox: 'a', runtime: rv('a') })))).toMatchObject({ matched: 1, trusted: false });
    expect(crossCheckSandbox(['0', '1', '2'].map((i) => ({ expression: 'dec(' + i + ')', sandbox: i, runtime: rv(i) })))).toMatchObject({ matched: 3, trusted: true });
  });
});

describe('③ 随机源', () => {
  it('Math.random、Math[计算出的名字] 拒绝；Math.floor 照常', () => {
    expect(planSandboxProgram('var a=["x"]; function dec(i){ return a[Math.floor(i)]; }', 'dec')).toMatchObject({ ok: true });
    const r1 = planSandboxProgram('var a=["x"]; function dec(i){ return a[i] + Math.random(); }', 'dec');
    expect(r1).toMatchObject({ ok: false, code: 'unsafe-global' });
    expect(r1.ok === false && r1.message).toContain('Math.random');
    expect(planSandboxProgram('var a=["x"]; var k="ran"+"dom"; function dec(i){ return a[i] + Math[k](); }', 'dec')).toMatchObject({ ok: false, code: 'unsafe-global' });
  });
});

describe('④ 状态型解码函数：沙箱值进入验证也会被拒绝', () => {
  function locate(source: string, needle: string): CdpPosition {
    const index = source.indexOf(needle);
    const before = source.slice(0, index).split(NL);
    return { lineNumber: before.length - 1, columnNumber: before[before.length - 1].length };
  }
  it('dec 每次调用都改外部计数 n：标为 sandbox 的记录在验证时因读写外部状态被拒，不进入替换候选', () => {
    const code = src('var arr = ["a", "b"];', 'var n = 0;', 'function dec(i) { n++; return arr[i] + n; }', 'var later = dec(1);');
    const script: ValidationScript = { scriptId: 's', source: code, url: 'http://t/s.js', startLine: 0, startColumn: 0 };
    const entry = computeCapturePlan(code, code.indexOf('function dec')).entry!;
    const plan = planManualCapture(script, entry, 'dec', locate(code, 'dec(1)'));
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    const built = buildManualCapture(plan, { success: true, result: { type: 'string', value: plan.bindingFingerprint } }, { success: true, result: { type: 'string', value: 'b4' } }, { scriptUrl: script.url ?? '', seq: MANUAL_SEQ_BASE + 1, timestamp: 1 });
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    const cap: DecoderCapture = { ...built.capture, manualSource: 'sandbox', sandboxCrossChecked: 3 };
    const report = validateCaptures([cap], [script]);
    expect(report.groups).toHaveLength(1);
    expect(report.groups[0].status).not.toBe('verified');
    // 静态检查发现函数读写外部状态：按「依赖可疑」或「外部可变状态」拒绝，都不会进入替换候选
    expect(report.groups[0].reasons.map((r) => r.code).join(' ')).toMatch(/dependency-suspected|outer-mutable-state/);
  });
});
