// DeepSeek 独立复核（N 行）：固定调度展开的剩余守卫。
// 每个用例都在 node:vm 里分别执行原文和展开结果；漏洞用例要求“保留原结构且结果一致”。
import { describe, expect, it } from 'vitest';
import vm from 'node:vm';
import { parseCode } from '../src/core/parser.js';
import { generateCode } from '../src/core/generator.js';
import { unflattenFixedDispatchers } from '../src/core/transforms/control-flow-recovery.js';

function unflatten(source: string, options: Record<string, unknown> = {}) {
  const ast = parseCode(source, options as never);
  const result = unflattenFixedDispatchers(ast);
  return { code: generateCode(ast), ...result };
}

/** 返回值或抛出的错误（两者都参与比较）。 */
function run(code: string): string {
  try {
    return 'ok:' + String(vm.runInNewContext(code, {}, { timeout: 300 }));
  } catch (error: unknown) {
    const message = error && typeof error === 'object' && 'message' in error
      ? String((error as { message: unknown }).message)
      : String(error);
    return 'throw:' + message;
  }
}

function expectExpandedAndSame(source: string, options: Record<string, unknown> = {}) {
  const result = unflatten(source, options);
  expect(result.rejected).toEqual([]);
  expect(result.applied.length).toBeGreaterThan(0);
  expect(run(result.code)).toBe(run(source));
  return result;
}

function expectPreservedAndSame(source: string, options: Record<string, unknown> = {}) {
  const result = unflatten(source, options);
  expect(run(result.code)).toBe(run(source));
  expect(result.applied).toHaveLength(0);
  return result;
}

describe('N 行复核：死 case 的嵌套块函数声明', () => {
  // 漏洞：死 case 的顶层是 BlockStatement，里面的 FunctionDeclaration 没被
  // hasHoistedDeclaration 发现；walk() 会跳过 FunctionDeclaration 子节点。
  // sloppy 模式下该块函数在函数作用域建立 Annex B 绑定。删掉死 case 后，
  // 活 case 对 f 的引用从“undefined”变成 ReferenceError。
  const directBlock = `
(function () {
  var trace = [];
  var order = "0".split("|"), index = 0;
  while (true) {
    switch (order[index++]) {
      case "0":
        trace.push(String(f));
        continue;
      case "1": {
        function f() { return 1; }
        continue;
      }
    }
    break;
  }
  return trace.join(",");
})()`;

  it('保留死 case 直接块内的函数声明', () => {
    expectPreservedAndSame(directBlock);
  });

  it('保留死 case 的 if 块内的函数声明', () => {
    const source = `
(function () {
  var trace = [];
  var order = "0".split("|"), index = 0;
  while (true) {
    switch (order[index++]) {
      case "0":
        trace.push(String(g));
        continue;
      case "1":
        if (false) {
          function g() { return 2; }
        }
        continue;
    }
    break;
  }
  return trace.join(",");
})()`;
    expectPreservedAndSame(source);
  });

  it('保留执行 case 之后死 case 的嵌套块函数声明', () => {
    const source = `
(function () {
  var trace = [];
  var order = "0".split("|"), index = 0;
  while (true) {
    switch (order[index++]) {
      case "0":
        trace.push("live");
        continue;
      case "1": {
        function h() { return 3; }
        continue;
      }
    }
    break;
  }
  trace.push(String(h));
  return trace.join(",");
})()`;
    expectPreservedAndSame(source);
  });
});

describe('N 行复核：题述方向的覆盖（当前等价）', () => {
  it('arguments / this / new.target 在 case 体内可保持值', () => {
    const sources = [
      `
(function (arg) {
  var trace = [];
  var order = "0".split("|"), index = 0;
  while (true) {
    switch (order[index++]) {
      case "0": trace.push(String(arguments.length)); continue;
    }
    break;
  }
  return trace.join(",");
})("x")`,
      `
(function () {
  var trace = [];
  var order = "0".split("|"), index = 0;
  while (true) {
    switch (order[index++]) {
      case "0": trace.push(String(this.tag)); continue;
    }
    break;
  }
  return trace.join(",");
}).call({ tag: "T" })`,
      `
(function () {
  function f() {
    var trace = [];
    var order = "0".split("|"), index = 0;
    while (true) {
      switch (order[index++]) {
        case "0": trace.push(new.target ? "new" : "call"); continue;
      }
      break;
    }
    return trace.join(",");
  }
  return f() + ":" + typeof new f();
})()`,
    ];
    for (const source of sources) expectExpandedAndSame(source);
  });

  it('生成器 case 体的 yield 保持产出顺序', () => {
    const source = `
(function () {
  function* f() {
    var trace = [];
    var order = "0|1".split("|"), index = 0;
    while (true) {
      switch (order[index++]) {
        case "0": trace.push("a"); yield "a"; continue;
        case "1": trace.push("b"); yield "b"; continue;
      }
      break;
    }
    return trace.join(",");
  }
  var g = f();
  return JSON.stringify([g.next(), g.next(), g.next()]);
})()`;
    expectExpandedAndSame(source);
  });

  it('try/finally 包住循环，case 内 return 仍先执行 finally', () => {
    const source = `
(function () {
  var trace = [];
  try {
    var order = "0|1".split("|"), index = 0;
    while (true) {
      switch (order[index++]) {
        case "0": trace.push("c0"); continue;
        case "1": trace.push("c1"); return trace.join(",");
      }
      break;
    }
  } catch (e) {
    trace.push("caught");
  } finally {
    trace.push("finally");
  }
  return trace.join(",");
})()`;
    expectExpandedAndSame(source);
  });

  it('带标签 break / continue 指向循环外时结果不变', () => {
    const sources = [
      `
(function () {
  var trace = [];
  outer: {
    var order = "0|1".split("|"), index = 0;
    while (true) {
      switch (order[index++]) {
        case "0": if (trace.length === 99) break outer; trace.push("c0"); continue;
        case "1": trace.push("c1"); continue;
      }
      break;
    }
    trace.push("after");
  }
  return trace.join(",");
})()`,
      `
(function () {
  var trace = [];
  outer: for (var k = 0; k < 2; k++) {
    var order = "0|1".split("|"), index = 0;
    while (true) {
      switch (order[index++]) {
        case "0": if (k === 0) continue outer; trace.push("c0"); continue;
        case "1": trace.push("c1"); continue;
      }
      break;
    }
  }
  return trace.join(",");
})()`,
    ];
    for (const source of sources) expectExpandedAndSame(source);
  });

  it('嵌套调度：内层在外层 case、在 for 初始化、内外同名都可保持顺序', () => {
    const sources = [
      `
(function () {
  var trace = [];
  var order = "0".split("|"), index = 0;
  while (true) {
    switch (order[index++]) {
      case "0": {
        let order = "1|0".split("|"), index = 0;
        while (true) {
          switch (order[index++]) {
            case "0": trace.push("i0"); continue;
            case "1": trace.push("i1"); continue;
          }
          break;
        }
        trace.push("o0");
        continue;
      }
    }
    break;
  }
  return trace.join(",");
})()`,
      `
(function () {
  var trace = [];
  for (var init = (function () {
    var order = "1|0".split("|"), index = 0;
    while (true) {
      switch (order[index++]) {
        case "0": trace.push("i0"); continue;
        case "1": trace.push("i1"); continue;
      }
      break;
    }
    return "i";
  })(); ; ) {
    var order = "0|1".split("|"), index = 0;
    while (true) {
      switch (order[index++]) {
        case "0": trace.push("o0"); continue;
        case "1": trace.push("o1"); continue;
      }
      break;
    }
    break;
  }
  return trace.join(",");
})()`,
    ];
    for (const source of sources) {
      const result = expectExpandedAndSame(source);
      expect(result.applied.length).toBe(2);
    }
  });

  it('for 初始化里的其他 let/var 声明与无花括号的 else/外层循环体', () => {
    const sources = [
      `
(function () {
  var trace = [];
  if (false) trace.push("no");
  else
    for (let order = "0|1".split("|"), index = 0, z = "z"; ; ) {
      switch (order[index++]) {
        case "0": trace.push("c0" + z); continue;
        case "1": trace.push("c1" + z); continue;
      }
      break;
    }
  return trace.join(",");
})()`,
      `
(function () {
  var trace = [];
  if (false) trace.push("no");
  else
    for (var order = "0|1".split("|"), index = 0, z = "z"; ; ) {
      switch (order[index++]) {
        case "0": trace.push("c0" + z); continue;
        case "1": trace.push("c1" + z); continue;
      }
      break;
    }
  return trace.join(",");
})()`,
      `
(function () {
  var trace = [];
  for (var k = 0; k < 2; k++)
    for (let order = "0".split("|"), index = 0, z = "z"; ; ) {
      switch (order[index++]) { case "0": trace.push("c" + k + z); continue; }
      break;
    }
  return trace.join(",");
})()`,
    ];
    for (const source of sources) expectExpandedAndSame(source);
  });

  it('模块顶层声明在非顶层脚本中不按全局处理', () => {
    const moduleSource = `
var trace = [];
var order = "0|1".split("|"), index = 0;
while (true) {
  switch (order[index++]) {
    case "0": trace.push("c0"); continue;
    case "1": trace.push("c1"); continue;
  }
  break;
}
trace.join(",");
`;
    expectExpandedAndSame(moduleSource, { sourceType: 'module' });

    const scriptTop = `
var order = "0".split("|"), index = 0;
while (true) {
  switch (order[index++]) { case "0": continue; }
  break;
}
`;
    const r = unflatten(scriptTop);
    expect(r.applied).toHaveLength(0);
    expect(r.rejected.map((x) => x.code)).toContain('global-binding');
  });

  it('空键、非 | 分隔符、下标超出表长', () => {
    const sources = [
      `
(function () {
  var trace = [];
  var order = "".split("|"), index = 0;
  while (true) {
    switch (order[index++]) { case "": trace.push("empty"); continue; }
    break;
  }
  return trace.join(",");
})()`,
      `
(function () {
  var trace = [];
  var order = "1,0".split(","), index = 0;
  while (true) {
    switch (order[index++]) {
      case "0": trace.push("c0"); continue;
      case "1": trace.push("c1"); continue;
    }
    break;
  }
  return trace.join(",");
})()`,
      `
(function () {
  var trace = [];
  var order = "0".split("|"), index = 2;
  while (true) {
    switch (order[index++]) { case "0": trace.push("c0"); continue; }
    break;
  }
  trace.push("after");
  return trace.join(",");
})()`,
    ];
    for (const source of sources) expectExpandedAndSame(source);
  });

  it('调度表的重复键/重复 case 被保留', () => {
    const duplicate = `
(function () {
  var order = "0|0".split("|"), index = 0;
  while (true) {
    switch (order[index++]) { case "0": continue; }
    break;
  }
})()`;
    const r = unflatten(duplicate);
    expect(r.applied).toHaveLength(0);
    expect(r.rejected.map((x) => x.code)).toContain('case-repeated');
  });

  it('同名遮蔽：typeof 引用保留，嵌套函数参数同名不影响调度', () => {
    const typeofSource = `
(function () {
  var trace = [];
  var order = "0".split("|"), index = 0;
  while (true) {
    switch (order[index++]) {
      case "0": trace.push(typeof order); continue;
    }
    break;
  }
  return trace.join(",");
})()`;
    const typed = unflatten(typeofSource);
    expect(typed.applied).toHaveLength(0);
    expect(typed.rejected.map((x) => x.code)).toContain('order-rewritten');
    expect(run(typed.code)).toBe(run(typeofSource));

    const parameterSource = `
(function (order) {
  var trace = [];
  var order2 = "0".split("|"), index = 0;
  while (true) {
    switch (order2[index++]) {
      case "0": trace.push(String((function (order) { return order; })("p"))); continue;
    }
    break;
  }
  return trace.join(",");
})("outer")`;
    expectExpandedAndSame(parameterSource);
  });
});
