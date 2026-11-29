// 第 3 项：eval("…") 字符串里的代码在右栏以注释显示；能证明指向同一个解码函数、且同一组实参已有验证值的调用换成值。
// 走真实链路：缓存读取的手动记录 → 验证 → 预检 → 还原视图。
import { describe, it, expect } from 'vitest';
import vm from 'node:vm';
import { computeCapturePlan, type CdpPosition } from '../src/core/capture-plan.js';
import { validateCaptures, type ValidationScript } from '../src/core/capture-validation.js';
import { dryRunReplacements } from '../src/core/replacement-dryrun.js';
import { buildRestoredView } from '../src/core/restored-view.js';
import { planManualCapture, buildManualCapture, MANUAL_SEQ_BASE } from '../src/core/manual-capture-convert.js';
import type { DecoderCapture } from '../src/extension/debugger/capture-engine.js';

const NL = String.fromCharCode(10);
const src = (...lines: string[]): string => lines.join(NL);

function locate(source: string, needle: string, nth = 0): CdpPosition {
  let index = -1;
  for (let i = 0; i <= nth; i++) { index = source.indexOf(needle, index + 1); if (index < 0) throw new Error('needle ' + needle); }
  const before = source.slice(0, index).split(NL);
  return { lineNumber: before.length - 1, columnNumber: before[before.length - 1].length };
}

function cacheRecord(script: ValidationScript, needle: string, value: string, seq: number, nth = 0): DecoderCapture {
  const entry = computeCapturePlan(script.source, script.source.indexOf('function dec')).entry!;
  const plan = planManualCapture(script, entry, 'dec', locate(script.source, needle, nth));
  if (!plan.ok) throw new Error(plan.code + ': ' + plan.message);
  const built = buildManualCapture(plan, { success: true, result: { type: 'string', value: plan.bindingFingerprint } }, { success: true, result: { type: 'string', value } }, { scriptUrl: script.url ?? '', seq: MANUAL_SEQ_BASE + seq, timestamp: 1 });
  if (!built.ok) throw new Error(built.code + ': ' + built.message);
  built.capture.manualSource = 'cache-read';
  return built.capture;
}

async function view(source: string, records: (s: ValidationScript) => DecoderCapture[]) {
  const script: ValidationScript = { scriptId: 's', source, url: 'http://t/s.js', startLine: 0, startColumn: 0 };
  const report = validateCaptures(records(script), [script]);
  const dry = await dryRunReplacements(report, [script]);
  return buildRestoredView(script, dry);
}

const ARR = 'var arr = ["alpha", "beta", "gamma"];';
const DEC = 'function dec(i) { return arr[i]; }';

describe('eval 字符串里的代码', () => {
  it('经字符串内别名指向同一个解码函数、实参已有验证值：注释里换成值；其余保留；eval 本身原样', async () => {
    const code = src(ARR, DEC, '(function () {', '  var d = dec;', '  var x = d(1);', '  var y = eval("var a = d; a(1) + a(2);");', '})();');
    const v = await view(code, (s) => [cacheRecord(s, 'd(1)', 'beta', 1)]);
    // eval 调用原样保留
    expect(v.code).toContain('eval("var a = d; a(1) + a(2);")');
    // 注释：a(1) 换成 "beta"，a(2) 没有证据保留
    expect(v.code).toMatch(/eval 执行的代码（还原 1 处解码调用：同组已验证 1；1 处没有证据保留原样）/);
    expect(v.code).toMatch(/var a = d;\s+"beta" \+ a\(2\);/);
    const note = v.changes.find((c) => c.rule === 'eval-annotation');
    // 行号从 1 开始：eval 在第 6 行
    expect(note).toMatchObject({ exact: true, line: 6 });
    // 右栏代码仍可执行，结果与原文相同
    const run = (c: string) => { const ctx: any = {}; vm.createContext(ctx); vm.runInContext(c.replace('})();', 'globalThis.out = y; })();'), ctx); return ctx.out; };
    expect(run(v.code)).toBe(run(code));
  });

  it('别名被重新赋值、或指向别的函数：不还原', async () => {
    const code = src(ARR, DEC, 'function other(i) { return "other" + i; }', '(function () {', '  var d = dec;', '  var x = d(1);', '  var e = other;', '  eval("var a = e; a(1);");', '  var f = dec;', '  f = other;', '  eval("var b = f; b(1);");', '})();');
    const v = await view(code, (s) => [cacheRecord(s, 'd(1)', 'beta', 1)]);
    expect(v.code).not.toContain('"beta";' + NL + '   */');
    const notes = v.changes.filter((c) => c.rule === 'eval-annotation');
    expect(notes).toHaveLength(2);
    expect(notes.every((n) => /还原 0 处/.test(n.replaced))).toBe(true);
  });

  it('eval 被本地绑定遮蔽、或实参不是字符串字面量：不处理', async () => {
    // 这两种 eval 放在另一个函数里：和 d 在同一个函数里时，不可读的 eval 会让 d(1) 的身份证明失败（已有保护），记录根本造不出来
    const code = src(ARR, DEC, '(function () {', '  var d = dec;', '  var x = d(1);', '})();', '(function () {', '  var s = "var a = dec; a(1);";', '  eval(s);', '})();', '(function (eval) { eval("var a = dec; a(1);"); })(function () {});');
    const v = await view(code, (s) => [cacheRecord(s, 'd(1)', 'beta', 1)]);
    expect(v.changes.filter((c) => c.rule === 'eval-annotation')).toHaveLength(0);
    expect(v.code).not.toContain('eval 执行的代码');
  });

  it('字符串里的代码含 */ 时注释不会被提前截断', async () => {
    const code = src(ARR, DEC, '(function () {', '  var d = dec;', '  var x = d(1);', '  eval("var a = d; var r = /x*/; a(1);");', '})();');
    const v = await view(code, (s) => [cacheRecord(s, 'd(1)', 'beta', 1)]);
    expect(v.code).toContain('eval 执行的代码（还原 1 处');
    // 生成的代码仍能解析（注释没有被 */ 截断）
    expect(() => new Function(v.code)).not.toThrow();
  });
});

describe('真实归档 hpailist-2 的两处 eval', () => {
  it('找出字符串里的两个解码调用，指向顶层解码函数 _0x374d；给出页面缓存证据后注释里还原成值', async () => {
    const { readFileSync } = await import('node:fs');
    const { parseCode } = await import('../src/core/parser.js');
    const { listEvalDecoderCalls, annotateEvalStrings } = await import('../src/core/eval-annotate.js');
    const { planSandboxProgram, buildSandboxEval } = await import('../src/core/sandbox-decode.js');
    const SRC = readFileSync('test/fixtures/real-ob-sites/l1-qccqcc-hangzhou/run-20261128T0454Z/script.js', 'utf8');
    const calls = listEvalDecoderCalls(parseCode(SRC) as any);
    expect(calls.map((c) => c.expr).sort()).toEqual(['_0x374d(457, "cR92")', '_0x374d(871, ")VuD")']);
    // 期望值：用切出的解码代码在 node:vm 里独立算（与 H1 参考同一方法），模拟断点时从页面缓存读到的值
    const plan = planSandboxProgram(SRC, '_0x374d');
    if (!plan.ok) throw new Error(plan.message);
    const values = JSON.parse(vm.runInContext(buildSandboxEval(plan, calls.map((c) => c.expr)), vm.createContext({}), { timeout: 20000 }) as string);
    const extra = calls.map((c, i) => ({ fn: c.fn, args: c.args, value: values[i], source: 'cache' as const }));
    const notes = annotateEvalStrings(parseCode(SRC) as any, [], extra);
    expect(notes).toHaveLength(2);
    expect(notes.every((n) => n.decoded === 1 && n.kept === 0)).toBe(true);
    const all = notes.map((n) => n.comment).join('\n');
    expect(all).toContain('页面缓存 1');
    for (const v of values) expect(all).toContain(JSON.stringify(v));
  }, 30000);
});
