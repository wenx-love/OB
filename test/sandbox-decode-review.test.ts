// T · 沙箱预解码独立复核（DeepSeek）。
//
// Run: npx vitest run test/sandbox-decode-review.test.ts
//
// 复核三个问题：
//   1. planSandboxProgram 会不会切入有副作用的顶层业务语句；
//   2. crossCheckSandbox / manual-panel 的核对能否被重复或状态型调用绕过；
//   3. 真实归档里旋转语句以外的解码调用是否稳定。
import { describe, it, expect } from 'vitest';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import {
  planSandboxProgram,
  buildSandboxEval,
  crossCheckSandbox,
  MIN_CROSS_CHECK,
} from '../src/core/sandbox-decode.js';
import { computeCapturePlan, type CdpPosition } from '../src/core/capture-plan.js';
import { validateCaptures, type ValidationScript } from '../src/core/capture-validation.js';
import { planManualCapture, buildManualCapture, MANUAL_SEQ_BASE } from '../src/core/manual-capture-convert.js';
import type { DecoderCapture } from '../src/extension/debugger/capture-engine.js';

const SCRIPT = 'test/fixtures/real-ob-sites/l1-qccqcc-hangzhou/run-20261128T0454Z/script.js';
const SRC = readFileSync(SCRIPT, 'utf8');
const rv = (value: string | number) => ({ type: typeof value, value } as any);

function runSandbox(code: string): unknown[] {
  const ctx = vm.createContext({});
  return JSON.parse(vm.runInContext(code, ctx, { timeout: 20000 }) as string);
}

function source(...lines: string[]): string {
  return lines.join('\n');
}

function locate(sourceText: string, needle: string): CdpPosition {
  const index = sourceText.indexOf(needle);
  const before = sourceText.slice(0, index).split('\n');
  return { lineNumber: before.length - 1, columnNumber: before[before.length - 1].length };
}

describe('T 正例：真实归档与普通核对', () => {
  it('归档解码程序可执行，旋转语句之外的重复调用稳定', () => {
    const p = planSandboxProgram(SRC, '_0x374d');
    expect(p.ok).toBe(true);
    if (!p.ok) return;
    const values = runSandbox(buildSandboxEval(p, [
      '_0x374d(475, "Yjs6")',
      '_0x374d(475, "Yjs6")',
      '_0x374d(732, "APtb")',
      '_0x374d(732, "APtb")',
    ]));
    expect(values).toEqual(['updateString', 'updateString', 'Signature', 'Signature']);
  }, 30000);

  it(`普通核对：至少 ${MIN_CROSS_CHECK} 个不同调用一致时 trusted`, () => {
    const pairs = [
      { expression: 'dec(0)', sandbox: 'a', runtime: rv('a') },
      { expression: 'dec(1)', sandbox: 'b', runtime: rv('b') },
      { expression: 'dec(2)', sandbox: 'c', runtime: rv('c') },
    ];
    expect(crossCheckSandbox(pairs)).toMatchObject({ matched: 3, mismatched: 0, trusted: true });
  });
});

describe('T 反例：切出规则与核对绕过', () => {
  it('不切入只引用解码名字、但会修改字符串数组的顶层业务语句', () => {
    const code = source(
      'var arr = ["a", "b"];',
      'function dec(i) { return arr[i]; }',
      'function run() { return dec(0); }',
      'run();',
      'arr[0] = "X";',
    );
    const p = planSandboxProgram(code, 'dec');
    // 期望：副作用语句被排除（或整个计划拒绝）；当前实现会把它当作
    // “只引用闭包名字和安全全局”的顶层表达式切进来。
    const included = p.ok && p.statements.some((s) => code.slice(s.start, s.end).includes('arr[0] = "X"'));
    expect(included).toBe(false);
    if (p.ok) {
      expect(runSandbox(buildSandboxEval(p, ['dec(0)']))).toEqual(['a']);
    }
  });

  it('三个相同调用点的样本不能证明其他调用点', () => {
    const pairs = [
      { expression: 'dec(0)', sandbox: 'same', runtime: rv('same') },
      { expression: 'dec(0)', sandbox: 'same', runtime: rv('same') },
      { expression: 'dec(0)', sandbox: 'same', runtime: rv('same') },
    ];
    // 期望：核对要求不同调用点，不能靠同一个调用点重复三次通过。
    expect(crossCheckSandbox(pairs).trusted).toBe(false);
  });

  it('状态型解码函数的其他未观察调用会被补成错误值', () => {
    const code = source(
      'var arr = ["a", "b"];',
      'var n = 0;',
      'function dec(i) { n++; return arr[i] + n; }',
    );
    const p = planSandboxProgram(code, 'dec');
    expect(p.ok).toBe(true);
    if (!p.ok) return;

    // 页面在断点前已经调用 4 次；缓存里只取到前 3 次作为样本。
    const pageCtx = vm.createContext({});
    vm.runInContext(code, pageCtx);
    const page = [
      pageCtx.dec(0), pageCtx.dec(1), pageCtx.dec(0), pageCtx.dec(0),
    ];
    const pageNext = pageCtx.dec(0);

    // 沙箱从 n=0 开始，先跑 3 个核对表达式，再跑 1 个未执行调用。
    const values = runSandbox(buildSandboxEval(p, [
      'dec(0)', 'dec(1)', 'dec(0)', 'dec(0)',
    ]));
    const check = crossCheckSandbox([
      { expression: 'dec(0)', sandbox: values[0], runtime: rv(page[0]) },
      { expression: 'dec(1)', sandbox: values[1], runtime: rv(page[1]) },
      { expression: 'dec(0)', sandbox: values[2], runtime: rv(page[2]) },
    ]);
    // 修复后同一调用表达式只算一次：这里只有 dec(0)、dec(1) 两个不同
    // 调用，未达到 MIN_CROSS_CHECK，因此不能信任。
    expect(check).toMatchObject({ matched: 2, trusted: false });
    expect(values[3]).not.toBe(pageNext);
  });

  it('三个不同实参可让核对通过，但状态型 sandbox 记录仍被验证层拒绝', () => {
    const code = source(
      'var arr = ["a", "b", "c"];',
      'var n = 0;',
      'function dec(i) { n++; return arr[i] + n; }',
      'function later() { return dec(1); }',
    );
    const p = planSandboxProgram(code, 'dec');
    expect(p.ok).toBe(true);
    if (!p.ok) return;

    const pageCtx = vm.createContext({});
    vm.runInContext(code, pageCtx);
    const page = [pageCtx.dec(0), pageCtx.dec(1), pageCtx.dec(2)];
    const values = runSandbox(buildSandboxEval(p, ['dec(0)', 'dec(1)', 'dec(2)', 'dec(0)']));
    const check = crossCheckSandbox([
      { expression: 'dec(0)', sandbox: values[0], runtime: rv(page[0]) },
      { expression: 'dec(1)', sandbox: values[1], runtime: rv(page[1]) },
      { expression: 'dec(2)', sandbox: values[2], runtime: rv(page[2]) },
    ]);
    expect(check).toMatchObject({ matched: 3, trusted: true });

    const script: ValidationScript = { scriptId: 's', source: code, url: 'http://t/s.js', startLine: 0, startColumn: 0 };
    const entry = computeCapturePlan(code, code.indexOf('function dec')).entry!;
    const plan = planManualCapture(script, entry, 'dec', locate(code, 'dec(1)'));
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    const built = buildManualCapture(
      plan,
      { success: true, result: { type: 'string', value: plan.bindingFingerprint } },
      { success: true, result: { type: 'string', value: 'a4' } },
      { scriptUrl: script.url ?? '', seq: MANUAL_SEQ_BASE + 1, timestamp: 1 },
    );
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    const capture: DecoderCapture = { ...built.capture, manualSource: 'sandbox', sandboxCrossChecked: 3 };
    const report = validateCaptures([capture], [script]);
    expect(report.groups).toHaveLength(1);
    expect(report.groups[0].status).not.toBe('verified');
    expect(report.groups[0].reasons.map((r) => r.code).join(' ')).toMatch(/dependency-suspected|outer-mutable-state/);
  });

  it('Math.random 被当作安全全局，沙箱无法复现页面随机值', () => {
    const code = source(
      'var arr = ["a"];',
      'function dec() { return Math.random() + arr[0]; }',
    );
    const p = planSandboxProgram(code, 'dec');
    // 期望：依赖随机源的解码函数在沙箱里算不出值（不能用沙箱里的随机数冒充页面的值）。
    // 2026-12-01 起由「代码里出现就拒绝」改为运行时拦截：沙箱里的 Math.random 一调用就抛错，这个调用的值是 null
    expect(p.ok).toBe(true);
    if (!p.ok) return;
    expect(JSON.parse(vm.runInContext(buildSandboxEval(p, ['dec()']), vm.createContext({}), { timeout: 5000 }))).toEqual([null]);
  });
});
