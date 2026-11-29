// S · 独立正反例：对象映射里的代理函数。
//
// Run: npx vitest run test/proxy-functions-review.test.ts
//
// 每个用例都在 node:vm 里执行原代码与还原后的代码；正例要求出现
// object-proxy-call 且结果一致，反例要求保留原调用且结果一致。
// 产品尚未接入 S 时，正例允许失败；预期写在断言里。
import { describe, it, expect } from 'vitest';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { parseCode } from '../src/core/parser.js';
import { generateCode } from '../src/core/generator.js';
import { inlineReadOnlyObjects } from '../src/core/transforms/read-only-objects.js';

function inline(source: string) {
  const ast = parseCode(source);
  const result = inlineReadOnlyObjects(ast);
  return { code: generateCode(ast), ...result };
}

function run(code: string): string {
  try {
    return 'ok:' + String(vm.runInNewContext(code, {}, { timeout: 500 }));
  } catch (e: any) {
    return 'throw:' + String(e && e.message ? e.message : e).replace(/\S+ is not a function/, 'X is not a function');
  }
}

/** 标准形态：IIFE 顶部声明对象；对象只读、成员函数有单一 return。 */
function wrap(props: string, body: string, pre = ''): string {
  return [
    '(function (arg) {',
    `  var dec = function (n) { return "s" + n; }, O = { ${props} };`,
    pre,
    '  var trace = [];',
    body,
    '  return trace.join(",");',
    '})("A")',
  ].join('\n');
}

const proxyCalls = (r: ReturnType<typeof inline>) =>
  r.applied.filter((a) => a.kind === 'object-proxy-call');

describe('S 参考数据', () => {
  it('归档成员与调用位置来自独立参考，且分类覆盖四类常见形态', () => {
    const ref = JSON.parse(readFileSync(
      'test/fixtures/real-ob-sites/l1-qccqcc-hangzhou/run-20261128T0454Z/reference/proxy-functions.json',
      'utf8',
    ));
    expect(ref.source.sha256).toBe('474a639f2432a1824dacc89498f0c397260f2a11e085535035b60fa326132b91');
    expect(ref.counts.functionMembers).toBe(73);
    expect(ref.counts.callSites).toBe(148);
    expect(ref.vm.allSemanticChecksPass).toBe(true);
    expect(ref.members.find((m: any) => m.name === 'MiVhO')).toMatchObject({
      kind: 'comparison',
      operator: '==',
    });
    expect(ref.calls.find((c: any) => c.member === 'MiVhO' && c.columnNumber === 50047)?.expected)
      .toBe('(_0x55915c == "==")');
  });
});

describe('S 正例：二元、比较、逻辑与把第一个参数当函数调用', () => {
  const positive = [
    {
      name: '二元运算',
      props: 'add: function (a, b) { return a + b; }',
      body: 'trace.push(O.add(1, 2));',
      wanted: 'trace.push(1 + 2)',
    },
    {
      name: '比较',
      props: 'eq: function (a, b) { return a === b; }',
      body: 'trace.push(O.eq("a", "a"));',
      wanted: 'trace.push("a" === "a")',
    },
    {
      name: '逻辑运算',
      props: 'and: function (a, b) { return a && b; }',
      body: 'trace.push(O.and(1, 2));',
      wanted: 'trace.push(1 && 2)',
    },
    {
      name: '把第一个参数当函数调用',
      props: 'call: function (f, x) { return f(x); }',
      body: 'trace.push(O.call(parseInt, "12"));',
      wanted: 'trace.push(parseInt("12"))',
    },
    {
      name: '计算属性成员调用',
      props: 'add: function (a, b) { return a + b; }',
      body: 'trace.push(O["add"](1, 2));',
      wanted: 'trace.push(1 + 2)',
    },
  ];
  for (const c of positive) {
    it(c.name, () => {
      const src = wrap(c.props, '  ' + c.body);
      const r = inline(src);
      expect(proxyCalls(r).length).toBeGreaterThan(0);
      expect(r.code).toContain(c.wanted);
      expect(r.code).not.toMatch(/O\.(add|eq|and|call)\(/);
      expect(run(r.code)).toBe(run(src));
    });
  }
});

describe('S 反例：证据不足时保留原调用', () => {
  const cases: { name: string; props: string; body: string; pre?: string; expectCode?: string }[] = [
    {
      name: '成员在别处被改写',
      props: 'add: function (a, b) { return a + b; }',
      body: 'O.add = function (a, b) { return a - b; }; trace.push(O.add(1, 2));',
    },
    {
      name: '成员被删除',
      props: 'add: function (a, b) { return a + b; }',
      body: 'delete O.add; trace.push(typeof O.add);',
    },
    {
      name: '对象被外泄给未知函数',
      props: 'add: function (a, b) { return a + b; }',
      body: 'sink(O); trace.push(O.add(1, 2));',
      pre: '  function sink(x) { return x; }',
    },
    {
      name: '对象被传给未知函数并可能改写',
      props: 'add: function (a, b) { return a + b; }',
      body: 'sink(O); trace.push(O.add(1, 2));',
      pre: '  function sink(x) { x.add = function (a, b) { return a * b; }; }',
    },
    {
      name: '函数体使用 this',
      props: 'x: 1, f: function (a) { return this.x + a; }',
      body: 'trace.push(O.f(2));',
    },
    {
      name: '函数体使用 arguments',
      props: 'f: function (a) { return arguments[0]; }',
      body: 'trace.push(O.f(2));',
    },
    {
      name: '函数参数使用展开',
      props: 'f: function (...xs) { return xs[0]; }',
      body: 'trace.push(O.f(2));',
    },
    {
      name: '调用实参使用展开',
      props: 'add: function (a, b) { return a + b; }',
      body: 'trace.push(O.add(...xs));',
      pre: '  var xs = [1, 2];',
    },
    {
      name: '参数被使用两次',
      props: 'f: function (a) { return a + a; }',
      body: 'trace.push(O.f(2));',
    },
    {
      name: '参数顺序被调换',
      props: 'f: function (a, b) { return b - a; }',
      body: 'trace.push(O.f(2, 5));',
    },
    {
      name: '函数体有副作用',
      props: 'f: function (a) { trace.push("side"); return a; }',
      body: 'trace.push(O.f(2));',
    },
    {
      name: '成员被当作回调传出',
      props: 'add: function (a, b) { return a + b; }',
      body: 'var f = O.add; trace.push(f(1, 2));',
    },
    {
      name: '同名局部变量遮蔽对象名',
      props: 'add: function (a, b) { return a + b; }',
      body: 'function inner(O) { return O.add(1, 2); } trace.push(inner({ add: function (a, b) { return a - b; } }));',
    },
  ];
  for (const c of cases) {
    it(c.name, () => {
      const src = wrap(c.props, '  ' + c.body, c.pre ?? '');
      const r = inline(src);
      expect(proxyCalls(r)).toHaveLength(0);
      expect(r.code).toContain('O.');
      expect(run(r.code)).toBe(run(src));
    });
  }
});
