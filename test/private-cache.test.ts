import { describe, it, expect } from 'vitest';
import _traverse, { type NodePath } from '@babel/traverse';
import * as t from '@babel/types';
import { readFileSync } from 'node:fs';
import { parseCode } from '../src/core/parser.js';
import { analyzeFunctionFeatures } from '../src/core/function-features.js';
import { applyPrivateCache } from '../src/core/private-cache.js';
import { findFunctionPathsByEntry } from '../src/core/ast-locate.js';

const traverse = ((_traverse as any).default ?? _traverse) as typeof _traverse;

// 第 3 步 I2 第 3 条（2026-11-28 用户选 A）：自替换包装里的私有取值缓存（src/core/private-cache.ts）。
// jsjiami v7 的形状：缓存是包装 R 的形参 c，第一次调用时 c = arguments，键 = 形参 i（减去偏移）+ 数组首元素。
// 每个反例只破坏一个条件，断言 outer-state-write 仍然阻塞；正例断言阻塞降为备注。

interface Shape { init?: string; key?: string; store?: string; extraF?: string; calls?: string; extraTop?: string; adjust?: string; tail?: string }
function fixture(s: Shape = {}): string {
  return [
    'function getArr() { return ["s0", "s1", "s2", "s3"]; }',
    'function R(c, b) {',
    '  var arr = getArr();',
    '  return R = function (i, k) {',
    `    ${s.adjust ?? 'i = i - 0;'}`,
    '    var x = arr[i];',
    `    if (R.ready === undefined) { ${s.init ?? 'c = arguments;'} R.ready = true; }`,
    `    ${s.extraF ?? ''}`,
    `    var e = arr[0], key = ${s.key ?? 'i + e'}, hit = c[key];`,
    `    ${s.tail ?? `return !hit ? (x = x + k, c[key] = ${s.store ?? 'x'}) : x = hit, x;`}`,
    '  }, R(c, b);',
    '}',
    `function biz() { var al = R; return ${s.calls ?? 'al(1, "k1") + al(2, "k2") + R(3, "k3")'}; }`,
    s.extraTop ?? '',
  ].join('\n');
}

function analyze(code: string) {
  const ast = parseCode(code);
  let fn: NodePath<t.Function> | null = null;
  traverse(ast, {
    FunctionExpression(p) {
      if (!fn && p.parentPath.isAssignmentExpression() && t.isIdentifier(p.parentPath.node.left, { name: 'R' })) fn = p as any;
    },
  });
  if (!fn) throw new Error('fixture not found');
  const before = analyzeFunctionFeatures(fn);
  const after: any = applyPrivateCache(fn, before);
  const blocked = (x: any) => x.blocking.filter((f: any) => f.category === 'outer-state-write').length;
  return { before: blocked(before), after: blocked(after), proofs: after.privateCaches ?? [] };
}
const reasonOf = (r: ReturnType<typeof analyze>) => r.proofs.map((p: any) => p.reason ?? 'ok').join(' | ');

describe('私有取值缓存：正例', () => {
  it('jsjiami 形状：两处缓存写入由阻塞降为备注，调用点 3 个', () => {
    const r = analyze(fixture());
    expect(r.before).toBe(2);
    expect(r.after).toBe(0);
    expect(r.proofs[0]).toMatchObject({ ok: true, cache: 'c', key: 'key', keyParam: 'i', callSites: 3 });
  });

  it('键由第二个形参唯一确定（每个 k 只配一个 i）也成立', () => {
    // 键里拼了数组元素时，键对应的实参必须是整数（字符串实参 "a"+"bc" 与 "ab"+"c" 会同键）
    const r = analyze(fixture({ adjust: '', key: 'k + e', calls: 'al(1, 11) + al(2, 12) + R(3, 13)' }));
    expect(r.after).toBe(0);
  });

  it('qccqcc 新归档：_0x5dacbd 是私有缓存，825 个调用点（含字面量 eval 里的 2 个）覆盖检查通过', () => {
    const code = readFileSync('test/fixtures/real-ob-sites/l1-qccqcc-hangzhou/run-20261128T0454Z/script.js', 'utf8');
    const fns = findFunctionPathsByEntry(parseCode(code), { lineNumber: 0, columnNumber: 367 } as any);
    expect(fns.length).toBe(1);
    const after: any = applyPrivateCache(fns[0], analyzeFunctionFeatures(fns[0]));
    expect(after.blocking).toEqual([]);
    expect(after.privateCaches[0]).toMatchObject({ ok: true, cache: '_0x5dacbd', key: '_0x44f0da', keyParam: '_0x374d57', callSites: 825 });
  });
});

describe('私有取值缓存：反例（保持阻塞）', () => {
  const cases: Array<[string, Shape, RegExp]> = [
    ['键与参数无关（常量键）', { key: '0' }, /形参/],
    ['同一个键实参配了不同的其余实参（缓存会把 (1,"b") 答成 (1,"a") 的值）', { calls: 'al(1, "a") + al(1, "b")' }, /不同的其余实参/],
    ['键取自第二个形参，但同一个 k 配了不同的 i', { adjust: '', key: 'k + e', calls: 'al(1, 5) + al(2, 5)' }, /不同的其余实参/],
    ['键拼了数组元素，实参却是字符串（"a"+"bc" 与 "ab"+"c" 同键）', { adjust: '', key: 'k + e', calls: 'al(1, "a") + al(2, "ab")' }, /必须全是整数/],
    ['字符串数组被传给别的函数（可能被改写）', { extraF: 'touch(arr);' }, /被当作值使用/],
    ['缓存对象是 arguments、键就是数字实参：键 0、1 会读到第一次调用的实参', { key: 'i', calls: 'al(0, "k") + al(1, "k2")' }, /arguments/],
    ['命中后又改了返回值', { tail: 'return !hit ? (x = x + k, c[key] = x) : (x = hit, x = x + k), x;' }, /命中分支/],
    ['写入缓存之后又改了返回值', { tail: 'return !hit ? (x = x + k, c[key] = x, x = x + 1) : x = hit, x;' }, /最后一步/],
    ['写入缓存的不是返回值', { store: 'k' }, /返回的值/],
    ['缓存外泄：作为实参传给别的函数', { extraF: 'sink(c);' }, /形式使用/],
    ['缓存在 F 内嵌套的函数里被读取', { extraF: 'var peek = function () { return c[key]; };' }, /嵌套的函数/],
    ['缓存被赋成别的对象', { init: 'c = shared;' }, /新建缓存对象/],
    ['解码函数被当作值传出去', { calls: '[1, 2].map(R).length' }, /当作值/],
    ['以非字面量实参调用', { calls: 'al(Number("1"), "k1")' }, /非字面量/],
    ['键实参类型不一致（数字与字符串）', { adjust: '', key: 'i + "_"', calls: 'al(1, "a") + al("x", "b")' }, /不是数字|类型不一致/],
    ['有 ± 调整时出现非数字实参', { calls: 'al("1", "a")' }, /有限数字/],
    ['形参在键之外又被改写', { extraF: 'i = i + 1;' }, /还被改写/],
    ['能看见函数作用域别名的 eval 内容无法读取', { calls: 'al(1, "k1")', extraTop: 'function other(s) { var al2 = R; eval(s); return al2(2, "k2"); }' }, /无法读取/],
  ];
  for (const [title, shape, reason] of cases) {
    it(title, () => {
      const r = analyze(fixture(shape));
      expect(r.before).toBeGreaterThan(0);
      expect(r.after).toBe(r.before);
      expect(reasonOf(r)).toMatch(reason);
    });
  }

  it('辅助函数有提前的 return、声明前有可选调用 → 保持阻塞', () => {
    const early = analyze(fixture().replace('["s0", "s1", "s2", "s3"]; }', '["b0", "b1"]; return ["s0", "s1", "s2", "s3"]; }'));
    expect(early.after).toBe(early.before);
    expect(reasonOf(early)).toMatch(/只含字符串字面量/);
  });

  it('数组元素「数字 + 另一个元素」会同键（1+"6ab" 与 16+"ab"）→ 保持阻塞', () => {
    const r = analyze(fixture().replace('["s0", "s1", "s2", "s3"]', '["6ab", "ab", "s2", "s3"]'));
    expect(r.after).toBe(r.before);
    expect(reasonOf(r)).toMatch(/同键/);
  });

  it('qccqcc 的证明如实记下两条无法静态证明的前提（数组元素后来被改写、数组被交给旋转代码）', () => {
    const code = readFileSync('test/fixtures/real-ob-sites/l1-qccqcc-hangzhou/run-20261128T0454Z/script.js', 'utf8');
    const fns = findFunctionPathsByEntry(parseCode(code), { lineNumber: 0, columnNumber: 367 } as any);
    const after: any = applyPrivateCache(fns[0], analyzeFunctionFeatures(fns[0]));
    expect(after.privateCaches[0].assumptions.join(' | ')).toMatch(/_0xodf/);
    expect(after.privateCaches[0].assumptions.join(' | ')).toMatch(/只被轮换/);
  });

  it('不是自替换包装（包装委托前读取了缓存形参）→ 不做识别', () => {
    const code = fixture().replace('var arr = getArr();', 'var arr = getArr(); var peek = c;');
    const r = analyze(code);
    expect(r.after).toBe(r.before);
    expect(r.proofs).toEqual([]);
  });
});
