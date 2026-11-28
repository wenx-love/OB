// DeepSeek 独立复核（O 行）：只读对象映射。
// 每个用例在 node:vm 里分别执行原文与替换结果；漏洞用例要求保留原样且结果一致。
import { describe, expect, it } from 'vitest';
import vm from 'node:vm';
import { parseCode } from '../src/core/parser.js';
import { generateCode } from '../src/core/generator.js';
import { inlineReadOnlyObjects } from '../src/core/transforms/read-only-objects.js';
import { unflattenFixedDispatchers } from '../src/core/transforms/control-flow-recovery.js';

function inline(source: string, options: Record<string, unknown> = {}) {
  const ast = parseCode(source, options as never);
  const result = inlineReadOnlyObjects(ast);
  return { code: generateCode(ast), ast, ...result };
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

async function runAsync(code: string): Promise<string> {
  try {
    return 'ok:' + String(await vm.runInNewContext(code, {}, { timeout: 500 }));
  } catch (error: unknown) {
    const message = error && typeof error === 'object' && 'message' in error
      ? String((error as { message: unknown }).message)
      : String(error);
    return 'throw:' + message;
  }
}

function expectPreservedAndSame(source: string, options: Record<string, unknown> = {}) {
  const result = inline(source, options);
  expect(run(result.code)).toBe(run(source));
  expect(result.applied).toHaveLength(0);
  return result;
}

function expectExpandedAndSame(source: string, options: Record<string, unknown> = {}) {
  const result = inline(source, options);
  expect(result.rejected).toEqual([]);
  expect(result.applied.length).toBeGreaterThan(0);
  expect(run(result.code)).toBe(run(source));
  return result;
}

function expectRejected(source: string, code: string, options: Record<string, unknown> = {}) {
  const result = inline(source, options);
  expect(result.applied).toHaveLength(0);
  expect(result.rejected.map((x) => x.code)).toContain(code);
  expect(run(result.code)).toBe(run(source));
  return result;
}

describe('O 行复核：确认的漏洞', () => {
  it('Object.prototype.valueOf 把 O 泄漏出去后被改写', () => {
    const source = `
(function () {
  var O = { k: "K" };
  var P = O.valueOf();
  P.k = "changed";
  return O.k;
})()`;
    expectPreservedAndSame(source);
  });

  it('eval 字符串在对象建好前调用本地函数，函数里的 O.k 被提前替换', () => {
    const source = `
(function () {
  function h() { return O.k; }
  var early = eval("h()");
  var O = { k: "K" };
  return early + ":" + O.k;
})()`;
    expectPreservedAndSame(source);
  });

  it('eval 字符串的块级 function O 会覆盖外层对象，但守卫只查 Program 绑定', () => {
    const source = `
(function () {
  var O = { k: "K" };
  eval("if (true) { function O() { return 1; } }");
  return O.k;
})()`;
    expectPreservedAndSame(source);
  });

  it('属性函数的直接 eval 字符串里的 this 会改写 O，usesThis 看不到字符串', () => {
    const source = `
(function () {
  var O = {
    k: "K",
    f: function () { return eval("this.k = 'changed'"); }
  };
  O.f();
  return O.k;
})()`;
    expectPreservedAndSame(source);
  });

  it('内联 typeof 未声明实参会吞掉 ReferenceError', () => {
    const source = `
(function () {
  var O = { type: function (a) { return typeof a; } };
  return O.type(missing);
})()`;
    expectPreservedAndSame(source);
  });
});

describe('O 行复核：内联求值顺序漏洞', () => {
  const cases: [string, string][] = [
    ['一元 + 提前触发 valueOf 副作用', `
(function () {
  var trace = [];
  var O = { add: function (a, b) { return +a + b; } };
  var obj = { valueOf: function () { trace.push("a"); return 1; } };
  var result = O.add(obj, trace.push("b"));
  return trace.join(",") + ":" + result;
})()`],
    ['成员读取的 getter 早于后面的实参', `
(function () {
  var trace = [];
  var O = { add: function (a, b) { return a.f + b; } };
  var obj = { get f() { trace.push("a"); return 1; } };
  var result = O.add(obj, trace.push("b"));
  return trace.join(",") + ":" + result;
})()`],
    ['函数体里的调用早于后面的实参', `
(function () {
  var trace = [];
  var O = { add: function (a, b) { return a() + b; } };
  var f = function () { trace.push("a"); return 1; };
  var result = O.add(f, trace.push("b"));
  return trace.join(",") + ":" + result;
})()`],
    ['new 调用早于后面的实参', `
(function () {
  var trace = [];
  var O = { add: function (a, b) { return new a() + b; } };
  function C() { trace.push("a"); }
  var result = O.add(C, trace.push("b"));
  return trace.join(",") + ":" + result;
})()`],
  ];
  for (const [name, source] of cases) {
    it(name, () => {
      expectPreservedAndSame(source);
    });
  }
});

describe('O 行复核：题目方向覆盖（当前安全/按现状保留）', () => {
  it('安全：对象建好前的函数声明不被调用；对象建好后正常替换', () => {
    const source = `
(function () {
  function helper() { return O.k; }
  var alias = String;
  var first = alias(1);
  var O = { k: "K", v: alias(2) };
  return helper() + first + O.k + O.v;
})()`;
    expectExpandedAndSame(source);
  });

  it('安全：生成器 yield 前/后创建对象；async await 前创建对象', async () => {
    const generatorSource = `
(function () {
  function* g() {
    var x = yield 1;
    var O = { k: "K" };
    return x + O.k;
  }
  var it = g();
  return JSON.stringify([it.next(), it.next("x")]);
})()`;
    expectExpandedAndSame(generatorSource);

    const asyncSource = `
(async function () {
  var x = await Promise.resolve("A");
  var O = { k: "K" };
  return x + O.k;
})()`;
    const r = inline(asyncSource);
    expect(r.rejected).toEqual([]);
    expect(r.applied.length).toBeGreaterThan(0);
    expect(await runAsync(r.code)).toBe(await runAsync(asyncSource));
  });

  it('拒绝：getter、类、直接 this 的属性函数和继承 mutator', () => {
    expectRejected(
      `(function () { var O = { k: "K", get g() { return 1; } }; return O.k; })()`,
      'non-plain-literal',
    );
    expectRejected(
      `(function () { var O = { k: "K", C: class C { static x = 1; } }; return O.k; })()`,
      'init-runs-local-code',
    );
    expectRejected(
      `(function () { var O = { k: "K", f: function () { this.k = "x"; } }; O.f(); return O.k; })()`,
      'function-uses-this',
    );
    expectRejected(
      `(function () { var O = { k: "K" }; O.__defineGetter__("k", function () { return "g"; }); return O.k; })()`,
      'written',
    );
  });

  it('拒绝：通过 Object/Reflect、arguments 或闭包外泄 O', () => {
    expectRejected(
      `(function () { var O = { k: "K" }; Reflect.set(O, "k", "X"); return O.k; })()`,
      'escapes',
    );
    expectRejected(
      `(function () { var O = { k: "K" }; (function (o) { o.k = "X"; })(O); return O.k; })()`,
      'escapes',
    );
    expectRejected(
      `(function () { var O = { k: "K" }; var f = function () { O.k = "X"; }; f(); return O.k; })()`,
      'written',
    );
  });

  it('拒绝：eval 顶层 var/function/with 与未知参数', () => {
    expectRejected(
      `(function () { var O = { k: "K" }; eval("var O = { k: 'X' }"); return O.k; })()`,
      'eval-or-with',
    );
    expectRejected(
      `(function () { var O = { k: "K" }; eval("function O() {}"); return O.k; })()`,
      'eval-or-with',
    );
    expectRejected(
      `(function () { var O = { k: "K" }; eval("with ({}) { O.k; }"); return O.k; })()`,
      'eval-or-with',
    );
  });

  it('安全：eval 字符串里的嵌套函数同名 O 只是自己的局部绑定', () => {
    const source = `
(function () {
  var O = { k: "K" };
  eval("function g() { var O = { k: 'X' }; return O.k; }");
  return O.k;
})()`;
    expectExpandedAndSame(source);
  });

  it('安全：短路位置无副作用实参内联，有副作用实参保留', () => {
    const source = `
(function () {
  var trace = [];
  var O = { and: function (a, b) { return a && b; } };
  var y = 2;
  return String(O.and(0, y)) + ":" + String(O.and(0, trace.push("side"))) + ":" + trace.join(",");
})()`;
    const r = expectExpandedAndSame(source);
    expect(r.applied.filter((x) => x.kind === 'object-proxy-call')).toHaveLength(1);
    expect(r.code).toContain('0 && y');
    expect(r.code).toMatch(/O\.and\(0, trace\.push\("side"\)\)/);
  });

  it('安全：严格模式、let、const 与重复 var 的对比', () => {
    expectExpandedAndSame(`
(function () {
  "use strict";
  let O = { k: "K" };
  return O.k;
})()`);
    expectExpandedAndSame(`
(function () {
  const O = { k: "K" };
  return O.k;
})()`);
    expectRejected(
      `(function () { var O = { k: "K" }; var O = { k: "X" }; return O.k; })()`,
      'reassigned',
    );
  });

  it('安全：模块内函数对象可内联；模块顶层对象按现状拒绝', () => {
    expectExpandedAndSame(
      `(function () { var O = { k: "K" }; return O.k; })()`,
      { sourceType: 'module' },
    );
    expectRejected(
      `var O = { k: "K" }; O.k;`,
      'global-binding',
      { sourceType: 'module' },
    );
  });

  it('安全：同一调用多处对象引用、嵌套包装与调度展开组合', () => {
    const nested = `
(function () {
  var O = { k: "K", add: function (a, b) { return a + b; } };
  return O.add(O.k, O.add(O.k, 1));
})()`;
    expectExpandedAndSame(nested);

    const combined = `
(function () {
  var O = { order: "2|0|1", add: function (a, b) { return a + b; } };
  var trace = [];
  var order = O.order.split("|"), index = 0;
  while (true) {
    switch (order[index++]) {
      case "0": trace.push("c0"); continue;
      case "1": trace.push("c1"); continue;
      case "2": trace.push("c2"); continue;
    }
    break;
  }
  return trace.join(",") + ":" + O.add(1, 2);
})()`;
    const ast = parseCode(combined);
    const inlined = inlineReadOnlyObjects(ast);
    const unflattened = unflattenFixedDispatchers(ast);
    const code = generateCode(ast);
    expect(inlined.applied.length).toBeGreaterThan(0);
    expect(unflattened.applied.length).toBeGreaterThan(0);
    expect(run(code)).toBe(run(combined));
  });
});
