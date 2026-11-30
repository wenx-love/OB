// O 行（2026-11-28，Opus 实现）：只读对象映射——字面量属性换成字面量，包装函数调用内联。
// 每个用例都在 V8（node:vm）里分别执行原文与替换结果，比对返回值或抛出的错误。
import { describe, it, expect } from 'vitest';
import vm from 'node:vm';
import { parseCode } from '../src/core/parser.js';
import { generateCode } from '../src/core/generator.js';
import { inlineReadOnlyObjects } from '../src/core/transforms/read-only-objects.js';

function inline(source: string) {
  const ast = parseCode(source);
  const r = inlineReadOnlyObjects(ast);
  return { code: generateCode(ast), ...r };
}

function run(code: string): string {
  try {
    return 'ok:' + String(vm.runInNewContext(code, {}, { timeout: 500 }));
  } catch (e: any) {
    return 'throw:' + String(e && e.message ? e.message : e).replace(/\S+ is not a function/, 'X is not a function');
  }
}

/** 标准形态：IIFE 第一条语句声明别名与对象 */
const wrap = (props: string, body: string, pre = '') => [
  '(function (arg) {',
  `  var dec = function (n) { return "s" + n; }, O = { ${props} };`,
  pre,
  '  var trace = [];',
  body,
  '  return trace.join(",");',
  '})("A")',
].join('\n');

describe('正例：证明只读后替换', () => {
  it('字面量属性换成字面量；O.k.split("|") 变成字面量 split（供调度展开使用）', () => {
    const src = wrap('order: "2|0|1", n: 7, flag: false, nil: null, neg: -1', '  trace.push(O.order.split("|").join("/"), O.n + 1, O.flag, O.nil, O.neg, O["order"]);');
    const r = inline(src);
    expect(r.proven.map((p) => p.object)).toEqual(['O']);
    expect(r.applied.filter((a) => a.kind === 'object-constant')).toHaveLength(6);
    expect(r.code).toContain('"2|0|1".split("|")');
    expect(r.code).not.toMatch(/O\./);
    expect(run(r.code)).toBe(run(src));
  });

  it('包装函数内联：二元运算、调用、嵌套（O.gt(O.call(parseInt, x), 0) → parseInt(x) > 0）', () => {
    const src = wrap(
      'gt: function (a, b) { return a > b; }, call: function (f, x) { return f(x); }, add: function (a, b) { return a + b; }',
      '  var x = "12";\n  trace.push(O.gt(O.call(parseInt, x), 0), O.add(x, 1), O.call(String, O.add(1, 2)));',
    );
    const r = inline(src);
    expect(r.code).toContain('parseInt(x) > 0');
    expect(r.code).toContain('x + 1');
    expect(r.code).toContain('String(1 + 2)');
    expect(r.code).not.toMatch(/O\./);
    expect(run(r.code)).toBe(run(src));
  });

  it('参数在被调用位置、实参是成员表达式：写成 (0, obj.m)(…)，被调函数里的 this 不变', () => {
    const src = wrap('call: function (f, x) { return f(x); }', '  var obj = { m: function (v) { return (this === obj) + ":" + v; } };\n  trace.push(O.call(obj.m, 1));');
    const r = inline(src);
    expect(r.code).toContain('(0, obj.m)(1)');
    expect(run(src)).toBe('ok:false:1');
    expect(run(r.code)).toBe(run(src));
  });

  it('同一调用里实参也引用对象：O.add(x, O.k) 两处都替换，且替换没有丢失', () => {
    const src = wrap('add: function (a, b) { return a + b; }, k: "K"', '  var x = "x";\n  trace.push(O.add(x, O.k), O.add(O.k, O.add(O.k, x)));');
    const r = inline(src);
    expect(r.code).toContain('x + "K"');
    expect(r.code).toContain('"K" + ("K" + x)');
    expect(r.code).not.toMatch(/O\./);
    expect(run(r.code)).toBe(run(src));
  });

  it('逻辑包装：被跳过位置的实参无副作用才内联；有副作用的保留调用', () => {
    const src = wrap('and: function (a, b) { return a && b; }', '  var y = 2, obj = { valueOf: function () { trace.push("valueOf"); return 1; } };\n  trace.push(O.and(0, y), O.and(0, !y), O.and(0, trace.push("side")), O.and(0, -obj));');
    const r = inline(src);
    expect(r.code).toContain('0 && y');
    expect(r.code).toContain('0 && !y');
    expect(r.code).toMatch(/O\.and\(0, -obj\)/);
    expect(r.code).toMatch(/O\.and\(0, trace\.push\("side"\)\)/);
    expect(run(r.code)).toBe(run(src));
  });

  it('动态键读取不妨碍证明：O[name] 保留，其余静态读取照常替换', () => {
    const src = wrap('a: "A", b: "B"', '  var name = "b";\n  trace.push(O[name], O.a);');
    const r = inline(src);
    expect(r.code).toContain('O[name]');
    expect(r.code).toContain('trace.push(O[name], "A")');
    expect(run(r.code)).toBe(run(src));
  });

  it('直接 eval 的参数是字符串字面量、且只读对象（jsjiami 的 eval 字符串）：仍可证明', () => {
    const src = wrap('k: "K", call: function (f, x) { return f(x); }', '  trace.push(eval("var t2 = dec; O.call(t2, O.k)"), O.k);');
    const r = inline(src);
    expect(r.proven).toHaveLength(1);
    expect(r.code).toContain('trace.push(eval("var t2 = dec; O.call(t2, O.k)"), "K")');
    expect(run(r.code)).toBe(run(src));
  });

  it('包装函数把 eval 当实参调用（原来是间接 eval）：内联成 (0, eval)(…)，看不到本地变量', () => {
    const src = wrap('call: function (f, x) { return f(x); }', '  var secret = "local";\n  trace.push(O.call(eval, "typeof secret"));');
    const r = inline(src);
    expect(r.code).toContain('(0, eval)("typeof secret")');
    expect(run(src)).toBe('ok:undefined');
    expect(run(r.code)).toBe(run(src));
  });

  it('声明前可以有函数声明与惰性的 var（调用外层函数的别名）', () => {
    const src = [
      '(function () {',
      '  function helper() { return O.k; }',
      '  var alias = String, first = alias(1);',
      '  var O = { k: "K", v: alias(2) };',
      '  return helper() + first + O.k;',
      '})()',
    ].join('\n');
    const r = inline(src);
    expect(r.proven).toHaveLength(1);
    expect(r.code).toContain('return "K";');
    expect(run(r.code)).toBe(run(src));
  });
});

describe('包装函数不内联的情形（保留调用，结果不变）', () => {
  const cases: [string, string, string][] = [
    ['参数用了两次', 'dbl: function (a) { return a + a; }', 'trace.push(O.dbl(trace.push("e")));'],
    ['参数顺序与求值顺序不同', 'sub: function (a, b) { return b - a; }', 'trace.push(O.sub(trace.push("1"), trace.push("2")));'],
    ['函数体有自由变量', 'g: function (a) { return a + arg; }', 'var arg = "shadow"; trace.push(O.g(1));'],
    ['实参个数不同', 'add: function (a, b) { return a + b; }', 'trace.push(O.add(1), O.add(1, 2, trace.push("extra")));'],
    ['展开实参', 'add: function (a, b) { return a + b; }', 'var xs = [1, 2]; trace.push(O.add(...xs));'],
    ['函数体不止一条 return', 'f: function (a) { var b = a; return b; }', 'trace.push(O.f(1));'],
  ];
  for (const [name, props, body] of cases) {
    it(name, () => {
      const src = wrap(props, '  ' + body);
      const r = inline(src);
      expect(r.applied.filter((a) => a.kind === 'object-proxy-call')).toHaveLength(0);
      expect(run(r.code)).toBe(run(src));
    });
  }
});

describe('反例：证明不了只读时整个对象保留，并给出原因', () => {
  const cases: { name: string; src: string; code: string; differs?: boolean }[] = [
    { name: '属性被写入', src: wrap('k: "K"', '  O.k = "changed";\n  trace.push(O.k);'), code: 'written' },
    { name: '属性被删除', src: wrap('k: "K"', '  delete O.k;\n  trace.push(O.k);'), code: 'written' },
    { name: '属性被自增', src: wrap('n: 1', '  O.n++;\n  trace.push(O.n);'), code: 'written' },
    { name: '属性是解构目标', src: wrap('k: "K"', '  [O.k] = ["d"];\n  trace.push(O.k);'), code: 'written' },
    { name: '对象被传给其他函数', src: wrap('k: "K"', '  (function (o) { o.k = "via"; })(O);\n  trace.push(O.k);'), code: 'escapes' },
    { name: '对象被赋给别的变量', src: wrap('k: "K"', '  var P = O; P.k = "alias";\n  trace.push(O.k);'), code: 'escapes' },
    { name: '对象被重新赋值', src: wrap('k: "K"', '  O = { k: "new" };\n  trace.push(O.k);'), code: 'reassigned' },
    { name: '属性函数用 this 改写对象', src: wrap('k: "K", set: function () { this.k = "this"; }', '  O.set();\n  trace.push(O.k);'), code: 'function-uses-this' },
    { name: '声明之前有会执行的语句', src: '(function () {\n  var trace = [];\n  trace.push("x");\n  var O = { k: "K" };\n  trace.push(O.k);\n  return trace.join(",");\n})()', code: 'not-function-top' },
    { name: '对象建好之前，声明里调用了会读它的本地函数', src: '(function () {\n  var h = function () { return O.k; }, early = h(), O = { k: "K" };\n  return early + O.k;\n})()', code: 'init-runs-local-code' },
    { name: '对象建好之前，声明里立即执行了函数', src: '(function () {\n  var early = (function () { return typeof O; })(), O = { k: "K" };\n  return early + O.k;\n})()', code: 'init-runs-local-code' },
    { name: '对象建好之前，声明里的回调被外部函数调用（[1].map(function () { … O.k … })）', src: '(function () {\n  var early = [1].map(function () { try { return O.k; } catch (e) { return "early"; } })[0], O = { k: "K" };\n  return early + O.k;\n})()', code: 'init-runs-local-code' },
    { name: '继承的 __defineGetter__ 改写对象', src: wrap('k: "K"', '  O.__defineGetter__("k", function () { return "getter"; });\n  trace.push(O.k);'), code: 'written' },
    { name: 'eval 字符串里调用 __defineSetter__', src: wrap('k: "K"', '  eval("O.__defineSetter__(\'k\', function () {})");\n  trace.push(O.k);'), code: 'eval-or-with' },
    { name: '函数参数有默认值', src: '(function (a = 1) {\n  var O = { k: "K" };\n  return O.k + a;\n})()', code: 'non-simple-params' },
    { name: '脚本顶层（全局变量）', src: 'var O = { k: "K" };\nO.k;', code: 'global-binding' },
    { name: '直接 eval 的字符串写入对象', src: wrap('k: "K"', '  eval("O.k = \'eval\'");\n  trace.push(O.k);'), code: 'eval-or-with' },
    { name: '直接 eval 的字符串重新声明对象', src: wrap('k: "K"', '  eval("var O = { k: \'redeclared\' }");\n  trace.push(O.k);'), code: 'eval-or-with' },
    { name: '直接 eval 的字符串把对象传出', src: wrap('k: "K"', '  var hold = []; eval("hold.push(O)"); hold[0].k = "out";\n  trace.push(O.k);'), code: 'eval-or-with' },
    { name: '直接 eval 的参数不是字面量（代码未知）', src: wrap('k: "K"', '  var code = "O.k = 1"; eval(code);\n  trace.push(O.k);'), code: 'eval-or-with' },
    { name: '嵌套函数里的直接 eval 也算', src: wrap('k: "K"', '  (function () { eval("O.k = \'inner\'"); })();\n  trace.push(O.k);'), code: 'eval-or-with' },
    { name: '有 with 语句', src: wrap('k: "K"', '  with ({}) { O.k; }\n  trace.push(O.k);'), code: 'eval-or-with' },
    { name: '有 getter', src: wrap('k: "K", get g() { return 1; }', '  trace.push(O.k);'), code: 'non-plain-literal' },
    { name: '有计算键', src: wrap('k: "K", ["c" + 1]: 2', '  trace.push(O.k);'), code: 'non-plain-literal' },
    { name: '有展开', src: wrap('k: "K", ...{ x: 1 }', '  trace.push(O.k);'), code: 'non-plain-literal' },
    { name: '设置 __proto__', src: wrap('k: "K", __proto__: { z: 1 }', '  trace.push(O.k);'), code: 'non-plain-literal' },
    { name: '重复键', src: wrap('k: "K", k: "K2"', '  trace.push(O.k);'), code: 'duplicate-key' },
  ];
  for (const c of cases) {
    it(c.name + ' → ' + c.code, () => {
      const r = inline(c.src);
      expect(r.applied).toHaveLength(0);
      expect(r.rejected.map((x) => x.code)).toEqual([c.code]);
      expect(run(r.code)).toBe(run(c.src));
    });
  }
});

describe('随机生成的程序：只要替换了，V8 里的结果就必须一致', () => {
  let seed = 7;
  const rnd = (n: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor(seed / 65536) % n; };
  const pick = <T>(xs: T[]): T => xs[rnd(xs.length)];
  const wrappers = [
    'function (a, b) { return a + b; }', 'function (a, b) { return a < b; }', 'function (a, b) { return a(b); }',
    'function (a, b, c) { return a(b, c); }', 'function (a, b) { return a && b; }', 'function (a, b, c) { return a ? b : c; }',
    'function (a, b) { return b - a; }', 'function (a) { return a + a; }', 'function (a, b) { return a === b; }',
    'function (a) { return typeof a; }', 'function (a, b) { return a[b]; }',
  ];
  const args = ['1', '"s"', 'fnA', 'obj.m', '(trace.push("e"), 2)', 'x', 'fnA(3)', 'O.k0', 'null'];

  it('300 个程序：随机字面量、包装函数、实参副作用、写入与外泄', () => {
    let changed = 0;
    let rejectedN = 0;
    for (let n = 0; n < 300; n++) {
      const props: string[] = [];
      const kinds: ('lit' | 'fn')[] = [];
      for (let i = 0; i < 5; i++) {
        if (rnd(2) === 0) { props.push(`k${i}: ${pick(['"v' + i + '"', String(i), 'true', 'null', '"a|b"'])}`); kinds.push('lit'); }
        else { props.push(`k${i}: ${pick(wrappers)}`); kinds.push('fn'); }
      }
      const body: string[] = [];
      for (let j = 0; j < 4; j++) {
        const i = rnd(5);
        if (kinds[i] === 'lit') body.push(`trace.push(show(O.k${i}));`);
        else {
          const argc = 1 + rnd(3);
          body.push(`trace.push(show(O.k${i}(${Array.from({ length: argc }, () => pick(args)).join(', ')})));`);
        }
      }
      const twist = rnd(10);
      if (twist === 0) body.splice(rnd(body.length), 0, `O.k${rnd(5)} = "w";`);
      if (twist === 1) body.splice(rnd(body.length), 0, 'sink(O);');
      const src = [
        // 函数转字符串会暴露重新排版后的源码（与语义无关），统一成固定文本
        'Function.prototype.toString = function () { return "fn"; };',
        '(function () {',
        `  var O = { ${props.join(', ')} };`,
        '  var trace = [], x = 5;',
        '  function fnA(v) { trace.push("f" + v); return v; }',
        // 函数值只记作 fn：Function.prototype.toString 会暴露重新排版后的源码，与语义无关
        '  function show(v) { return typeof v === "function" ? "fn" : String(v); }',
        '  function sink(o) { o.k0 = "sunk"; }',
        '  var obj = { m: function (v) { return (this === obj) + "/" + v; } };',
        ...body.map((b) => '  try { ' + b + ' } catch (e) { trace.push("E:" + e.constructor.name); }'),
        '  return trace.join(",");',
        '})()',
      ].join('\n');
      const r = inline(src);
      expect(run(r.code), src + '\n----\n' + r.code).toBe(run(src));
      if (r.applied.length > 0) changed++;
      if (r.rejected.length > 0) rejectedN++;
    }
    expect(changed).toBeGreaterThan(150);
    expect(rejectedN).toBeGreaterThan(10);
  }, 60000);
});

// A 行复测（2026-11-30）：新版 jsjiami 的包装函数在 return 前多一行无用的别名声明（`var _0x4feab6 = _0x28b023;`）
describe('包装函数 return 前的无用别名声明', () => {
  it('正例：读外层 var、全局函数声明、参数的别名声明可以去掉，调用照常内联，执行不变', () => {
    const src = [
      'function gdec(n) { return "g" + n; }',
      '(function (arg) {',
      '  var dec = gdec, O = {',
      '    ne: function (a, b) { var t1 = dec; return a !== b; },',
      '    add: function (a, b) { var t2 = gdec, t3; return a + b; },',
      '    call: function (f, x) { var t4 = f, t5 = t4; return f(x); },',
      '  };',
      '  return [O.ne("vPRct", "leiHA"), O.add(arg, 1), O.call(String, 2)].join(",");',
      '})("A")',
    ].join('\n');
    const r = inline(src);
    expect(r.applied.filter((a) => a.kind === 'object-proxy-call')).toHaveLength(3);
    expect(r.code).toContain('"vPRct" !== "leiHA"');
    expect(r.code).toContain('arg + 1');
    expect(r.code).toContain('String(2)');
    expect(run(r.code)).toBe(run(src));
  });

  const keeps = (name: string, props: string, call: string, pre = '') => it(name, () => {
    const src = [pre, '(function (arg) {', '  var dec = function (n) { return n; }, O = { ' + props + ' };', '  return String(' + call + ');', '})("A")'].join('\n');
    const r = inline(src);
    expect(r.applied.filter((a) => a.kind === 'object-proxy-call')).toHaveLength(0);
    expect(run(r.code)).toBe(run(src));
  });
  keeps('反例：读未声明的全局名字（原调用抛 ReferenceError）：不内联', 'f: function (a, b) { var t = notDeclared; return a + b; }', 'O.f(1, 2)');
  keeps('反例：读全局对象上的 getter（读取会执行代码）：不内联', 'f: function (a, b) { var t = sideEffect; return a + b; }', 'O.f(1, 2)', 'var hits = 0; Object.defineProperty(globalThis, "sideEffect", { get: function () { hits++; return 1; } });');
  keeps('反例：读暂时性死区里的 let（原调用抛错）：不内联', 'f: function (a, b) { var t = late; return a + b; }', '(function () { try { return O.f(1, 2); } catch (e) { return e.name; } })()');
  keeps('反例：别名名字与参数同名（会改写实参）：不内联', 'f: function (a, b) { var a = arg; return a + b; }', 'O.f(1, 2)');
  keeps('反例：初值不是名字（成员读取可能触发 getter）：不内联', 'f: function (a, b) { var t = dec.x; return a + b; }', 'O.f(1, 2)');
  keeps('反例：return 前是表达式语句（可能有副作用）：不内联', 'f: function (a, b) { dec(1); return a + b; }', 'O.f(1, 2)');
  keeps('反例：return 前是 let 声明：不内联', 'f: function (a, b) { let t = dec; return a + b; }', 'O.f(1, 2)');
  keeps('反例：return 用到别名（自由变量）：不内联', 'f: function (a, b) { var t = dec; return t(a) + b; }', 'O.f(1, 2)');
});
