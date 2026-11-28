// DeepSeek 复验（O 行，2026-11-28）：8ff5d11 修复后的变体、逐位置验证和求值顺序。
// 每个对象用例仍在 node:vm 里比较原文/替换结果；逐位置验证直接比较 validateCaptures。
import { describe, expect, it } from 'vitest';
import vm from 'node:vm';
import { parseCode } from '../src/core/parser.js';
import { generateCode } from '../src/core/generator.js';
import { inlineReadOnlyObjects } from '../src/core/transforms/read-only-objects.js';
import { computeCapturePlan, type CdpPosition } from '../src/core/capture-plan.js';
import { validateCaptures, type ValidationScript } from '../src/core/capture-validation.js';
import { planManualCapture, buildManualCapture, MANUAL_SEQ_BASE } from '../src/core/manual-capture-convert.js';
import { dryRunReplacements } from '../src/core/replacement-dryrun.js';
import { applyVerifiedReplacements } from '../src/core/verified-replacer.js';
import type { DecoderCapture } from '../src/extension/debugger/capture-engine.js';

function inline(source: string) {
  const ast = parseCode(source);
  const result = inlineReadOnlyObjects(ast);
  return { code: generateCode(ast), ...result };
}

function run(code: string): string {
  try {
    return 'ok:' + String(vm.runInNewContext(code, {}, { timeout: 500 }));
  } catch (error: unknown) {
    const message = error && typeof error === 'object' && 'message' in error
      ? String((error as { message: unknown }).message)
      : String(error);
    return 'throw:' + message;
  }
}

function expectPreservedAndSame(source: string) {
  const result = inline(source);
  expect(run(result.code)).toBe(run(source));
  expect(result.applied).toHaveLength(0);
  return result;
}

function expectExpandedAndSame(source: string) {
  const result = inline(source);
  expect(result.rejected).toEqual([]);
  expect(result.applied.length).toBeGreaterThan(0);
  expect(run(result.code)).toBe(run(source));
  return result;
}

describe('O 行复验：同一根因的变体', () => {
  it('valueOf 的常量拼接键：静态可折叠，但不是 StringLiteral 键', () => {
    const source = `
(function () {
  var O = { k: "K" };
  var P = O["value" + "Of"]();
  P.k = "changed";
  return O.k;
})()`;
    expectPreservedAndSame(source);
  });

  it('valueOf 的模板字符串键：同样是静态常量键', () => {
    const source = `
(function () {
  var O = { k: "K" };
  var P = O[` + '`valueOf`' + `]();
  P.k = "changed";
  return O.k;
})()`;
    expectPreservedAndSame(source);
  });

  it('__defineGetter__ 的常量拼接键也会改写对象', () => {
    const source = `
(function () {
  var O = { k: "K" };
  O["__define" + "Getter__"]("k", function () { return "g"; });
  return O.k;
})()`;
    expectPreservedAndSame(source);
  });

  it('eval 字符串里的常量拼接键同样阻止错误展开', () => {
    const sources = [
      `
(function () {
  var O = { k: "K" };
  eval("O['value' + 'Of']().k = 'changed'");
  return O.k;
})()`,
      `
(function () {
  var O = { k: "K" };
  eval("O['__define' + 'Getter__']('k', function () { return 'g'; })");
  return O.k;
})()`,
    ];
    for (const source of sources) expectPreservedAndSame(source);
  });

  it('eval 本地函数：函数表达式、对象后声明、let 对象仍保留', () => {
    const sources = [
      `
(function () {
  var h = function () { return O.k; };
  var early = eval("h()");
  var O = { k: "K" };
  return early + ":" + O.k;
})()`,
      `
(function () {
  var early = eval("h()");
  var O = { k: "K" };
  function h() { return O.k; }
  return early + ":" + O.k;
})()`,
      `
(function () {
  function h() { return O.k; }
  var early = eval("h()");
  let O = { k: "K" };
  return early + ":" + O.k;
})()`,
      `
(function () {
  function h() { return O.k; }
  var O = { k: "K", x: eval("h()") };
  return O.k;
})()`,
    ];
    for (const source of sources) expectPreservedAndSame(source);
  });

  it('eval 块级 function O：if、try、switch、嵌套块都保留', () => {
    const sources = [
      `(function () { var O = { k: "K" }; eval("if (true) { function O() { return 1; } }"); return O.k; })()`,
      `(function () { var O = { k: "K" }; eval("try { function O() { return 1; } } catch (e) {}"); return O.k; })()`,
      `(function () { var O = { k: "K" }; eval("switch (1) { case 1: function O() { return 1; } }"); return O.k; })()`,
      `(function () { var O = { k: "K" }; eval("if (true) { if (true) { function O() { return 1; } } }"); return O.k; })()`,
    ];
    for (const source of sources) expectPreservedAndSame(source);
  });

  it('属性函数 hidden this：嵌套函数 call(this)、eval 里的 var self=this 都保留', () => {
    const sources = [
      `
(function () {
  var O = { k: "K", f: function () {
    var g = function () { return eval("this.k = 'changed'"); };
    return g.call(this);
  } };
  O.f();
  return O.k;
})()`,
      `
(function () {
  var O = { k: "K", f: function () {
    return eval("var s = this; s.k = 'changed'");
  } };
  O.f();
  return O.k;
})()`,
    ];
    for (const source of sources) expectPreservedAndSame(source);
  });

  it('typeof 变体：括号形保留；序列/条件表达式仍安全求值', () => {
    // 直接括号里的未声明标识符仍是一个 Identifier，原调用会抛错，必须保留。
    expectPreservedAndSame(
      `(function () { var O = { type: function (a) { return typeof a; } }; return O.type((missing)); })()`,
    );
    // 序列和条件表达式在 typeof 下仍会执行并抛同样的 ReferenceError，替换不会吞错。
    expectExpandedAndSame(
      `(function () { var O = { type: function (a) { return typeof a; } }; return O.type((0, missing)); })()`,
    );
    expectExpandedAndSame(
      `(function () { var O = { type: function (a) { return typeof a; } }; return O.type(true ? missing : 1); })()`,
    );
  });

  it('求值顺序：一元 +、成员 getter、调用、new 仍在最后一个参数前拒绝', () => {
    const sources = [
      `(function () { var trace = []; var O = { add: function (a, b) { return +a + b; } }; var obj = { valueOf: function () { trace.push("a"); return 1; } }; return String(O.add(obj, trace.push("b"))) + ":" + trace.join(","); })()`,
      `(function () { var trace = []; var O = { add: function (a, b) { return a.f + b; } }; var obj = { get f() { trace.push("a"); return 1; } }; return String(O.add(obj, trace.push("b"))) + ":" + trace.join(","); })()`,
      `(function () { var trace = []; var O = { add: function (a, b) { return a() + b; } }; var f = function () { trace.push("a"); return 1; }; return String(O.add(f, trace.push("b"))) + ":" + trace.join(","); })()`,
      `(function () { var trace = []; var O = { add: function (a, b) { return new a() + b; } }; function C() { trace.push("a"); } return String(O.add(C, trace.push("b"))) + ":" + trace.join(","); })()`,
    ];
    for (const source of sources) expectPreservedAndSame(source);
  });

  it('无副作用操作仍可内联：===、typeof、void、逻辑/条件', () => {
    const sources = [
      `(function () { var O = { f: function (a, b) { return a === b; } }; return String(O.f(1, 1)); })()`,
      `(function () { var O = { f: function (a) { return typeof a; } }; return O.f(1); })()`,
      `(function () { var O = { f: function (a) { return void a; } }; return String(O.f(1)); })()`,
      `(function () { var O = { f: function (a, b) { return a && b; } }; return String(O.f(1, 2)); })()`,
    ];
    for (const source of sources) expectExpandedAndSame(source);
  });
});

describe('O 行复验：逐位置验证的误判', () => {
  const NL = String.fromCharCode(10);
  const src = (...lines: string[]): string => lines.join(NL);
  const DIFF = src(
    "var _arr = ['alpha', 'beta', 'gamma'];",
    'function dec(i) {',
    '  return _arr[i];',
    '}',
    'var p = dec(1);',
    'var q = dec(2);',
  );
  const SCRIPT: ValidationScript = { scriptId: 'diff-script', source: DIFF, url: 'http://test/diff.js', startLine: 0, startColumn: 0 };

  function locate(source: string, needle: string, nth = 0): CdpPosition {
    let index = -1;
    for (let i = 0; i <= nth; i++) {
      index = source.indexOf(needle, index + 1);
      if (index < 0) throw new Error('needle not found: ' + needle);
    }
    const before = source.slice(0, index).split(NL);
    return { lineNumber: before.length - 1, columnNumber: before[before.length - 1].length };
  }

  function recordOn(script: ValidationScript, needle: string, nth: number, value: string, seq: number): DecoderCapture {
    const plan0 = computeCapturePlan(script.source, script.source.indexOf('function dec'));
    if (!plan0.entry) throw new Error('capture entry not found');
    const plan = planManualCapture(script, plan0.entry, 'dec', locate(script.source, needle, nth));
    if (!plan.ok) throw new Error(plan.code + ': ' + plan.message);
    const built = buildManualCapture(
      plan,
      { success: true, result: { type: 'string', value: plan.bindingFingerprint } },
      { success: true, result: { type: 'string', value } },
      { scriptUrl: script.url ?? '', seq: MANUAL_SEQ_BASE + seq, timestamp: 1 },
    );
    if (!built.ok) throw new Error(built.code + ': ' + built.message);
    built.capture.manualSource = 'cache-read';
    return built.capture;
  }

  function record(needle: string, nth: number, value: string, seq: number): DecoderCapture {
    return recordOn(SCRIPT, needle, nth, value, seq);
  }

  it('同一组实参的两个位置，其中一个源码实参不同：不应判 verified', () => {
    const first = record('dec(1)', 0, 'beta', 1);
    const second = record('dec(1)', 0, 'beta', 2);
    const q = locate(SCRIPT.source, 'dec(2)', 0);
    second.callLocation = { ...q };
    second.callLocations = [{ ...q }];

    const report = validateCaptures([first, second], [SCRIPT]);
    expect(report.groups).toHaveLength(1);
    // dec(2) 这一位置在源码里传的是 2，不是记录里的 1；逐位置检查必须发现它不能作为
    // “同一组实参”的证据。当前实现只查调用者身份，返回 verified，属误判。
    expect(report.groups[0].status).toBe('insufficient');
  });

  it('一处实参不匹配时，另一处证据完整的位置仍应可以替换', async () => {
    const first = record('dec(1)', 0, 'beta', 1);
    const second = record('dec(1)', 0, 'beta', 2);
    const q = locate(SCRIPT.source, 'dec(2)', 0);
    second.callLocation = { ...q };
    second.callLocations = [{ ...q }];

    const report = validateCaptures([first, second], [SCRIPT]);
    const dry = await dryRunReplacements(report, [SCRIPT]);
    // 逐位置的核心价值：坏位置保留原调用，同时不要丢掉同组里证据完整的位置。
    expect(dry.candidates).toHaveLength(1);
    expect(dry.candidates[0].position).toEqual(locate(SCRIPT.source, 'dec(1)', 0));
    const applied = await applyVerifiedReplacements(dry, SCRIPT);
    expect(applied.code).toBe(src(
      "var _arr = ['alpha', 'beta', 'gamma'];",
      'function dec(i) {',
      '  return _arr[i];',
      '}',
      'var p = "beta";',
      'var q = dec(2);',
    ));
  });

  it('两个位置实参都匹配：逐位置验证通过并替换两处', async () => {
    const SAME = src(
      "var _arr = ['alpha', 'beta', 'gamma'];",
      'function dec(i) {',
      '  return _arr[i];',
      '}',
      'var p = dec(1);',
      'var q = dec(1);',
    );
    const SAME_SCRIPT: ValidationScript = { scriptId: 'same-script', source: SAME, url: 'http://test/same.js', startLine: 0, startColumn: 0 };
    const first = recordOn(SAME_SCRIPT, 'dec(1)', 0, 'beta', 1);
    const second = recordOn(SAME_SCRIPT, 'dec(1)', 1, 'beta', 2);
    const report = validateCaptures([first, second], [SAME_SCRIPT]);
    expect(report.groups[0].status).toBe('verified');
    const dry = await dryRunReplacements(report, [SAME_SCRIPT]);
    expect(dry.candidates).toHaveLength(2);
    const applied = await applyVerifiedReplacements(dry, SAME_SCRIPT);
    expect(applied.code).toBe(src(
      "var _arr = ['alpha', 'beta', 'gamma'];",
      'function dec(i) {',
      '  return _arr[i];',
      '}',
      'var p = "beta";',
      'var q = "beta";',
    ));
  });
});
