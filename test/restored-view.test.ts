import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { drive } from './helpers/capture-driver.js';
import { runPipeline } from './helpers/real-site-compare.js';
import { buildRestoredView, EXCLUDED_RULES } from '../src/core/restored-view.js';
import type { ValidationScript } from '../src/core/capture-validation.js';

// 同一份还原视图：运行时证据（真实 CaptureEngine + node:vm 执行 + 桩 CDP，见 helpers/capture-driver.ts）
// 与可证明的静态变换组合在同一不可变原文上。

const L3 = 'test/fixtures/real-ob-sites/l3-controlled-scenarios/';
const fixture = (id: string) => readFileSync(L3 + id + '/run-001/script.js', 'utf8');
const count = (hay: string, needle: string) => hay.split(needle).length - 1;

async function evidence(source: string, entry = 'run') {
  const drv = await drive(source, { wrap: ['dec'], entry } as any);
  const pipe = await runPipeline(drv.captures, [drv.script]);
  return { script: drv.script as ValidationScript, dry: pipe.dry };
}

describe('同一份还原视图：起步验证', () => {
  it('同时展示 1 + 2 → 3 与一处解码调用的真实返回值，位置都指向原文', async () => {
    const source = [
      "var _arr = ['alpha', 'beta'];",
      'function dec(i) {',
      '  return _arr[i];',
      '}',
      'function run() {',
      '  var sum = 1 + 2;',
      '  var word = dec(0);',
      '  return [sum, word];',
      '}',
    ].join('\n');
    const { script, dry } = await evidence(source);
    const view = await buildRestoredView(script, dry);
    expect(view.code).toContain('var sum = 3;');
    expect(view.code).toContain('var word = "alpha";');
    const runtime = view.changes.filter((c) => c.kind === 'runtime');
    const fold = view.changes.filter((c) => c.rule === 'fold-literals');
    expect(runtime).toEqual([{ kind: 'runtime', rule: 'verified-call', line: 7, column: 13, exact: true, original: 'dec(0)', replaced: '"alpha"' }]);
    expect(fold).toEqual([{ kind: 'static', rule: 'fold-literals', line: 6, column: 12, exact: true, original: '1 + 2', replaced: '3' }]);
    // 原文从不被修改
    expect(script.source).toBe(source);
    expect(view.excludedRules).toBe(EXCLUDED_RULES);
  });

  it('同一行里运行时替换之后的静态变换，列号仍换算回原文', async () => {
    const source = [
      "var _arr = ['alpha'];",
      'function dec(i) { return _arr[i]; }',
      'function run() { return [dec(0) + "-x", 0x10 + 1]; }',
    ].join('\n');
    const { script, dry } = await evidence(source);
    const view = await buildRestoredView(script, dry);
    expect(view.code).toContain('"alpha-x"');
    expect(view.code).toContain('17');
    const at = (orig: string) => view.changes.find((c) => c.original === orig)!;
    const line3 = source.split('\n')[2];
    expect(at('dec(0)')).toMatchObject({ kind: 'runtime', line: 3, column: line3.indexOf('dec(0)') });
    // 折叠的起点就是原文 dec(0) 的起点；original 是原文文本，不是派生出的 "alpha"+"-x"
    expect(view.changes.find((c) => c.rule === 'fold-literals' && c.replaced === '"alpha-x"')).toMatchObject({ line: 3, column: line3.indexOf('dec(0)'), exact: true, original: 'dec(0) + "-x"' });
    // 替换让派生源码变短了，0x10 + 1 的列号必须是原文列号
    expect(at('0x10 + 1')).toMatchObject({ rule: 'fold-literals', line: 3, column: line3.indexOf('0x10'), exact: true });
  });
});

describe('同一份还原视图：第二轮回归用例', () => {
  it('同文本：执行过的两处 dec(1) 显示 "beta"，未观测和被遮蔽的两处保留原调用', async () => {
    const source = fixture('s1-same-text-different-position');
    const { script, dry } = await evidence(source);
    const view = await buildRestoredView(script, dry);
    expect(view.changes.filter((c) => c.kind === 'runtime').map((c) => `${c.line}:${c.column}`)).toEqual(['6:2', '7:2']);
    const run = /function run\(\) \{([\s\S]*?)\n\}/.exec(view.code)![1];
    expect(count(run, '"beta"')).toBe(2);
    expect(view.code).toMatch(/function later\(\) \{\s*return dec\(1\);/);
    expect(view.code).toMatch(/function shadowed\(\) \{[\s\S]*return dec\(1\);/);
    expect(count(view.code, 'dec(1)')).toBe(2);
  });

  it('数组旋转：同参数先后返回不同值，运行时替换为 0，所有调用保留', async () => {
    const source = fixture('s2-array-rotation');
    const { script, dry } = await evidence(source);
    expect(dry.candidates.length).toBe(0);
    const view = await buildRestoredView(script, dry);
    expect(view.runtime.applied).toEqual([]);
    expect(view.changes.filter((c) => c.kind === 'runtime')).toEqual([]);
    expect(count(view.code, 'dec(')).toBe(count(source, 'dec('));
  });
});

describe('同一份还原视图：组合与守卫', () => {
  it('只由（原文, 证据）决定：先看静态视图再加入证据，结果与直接组合相同', async () => {
    const source = fixture('s1-same-text-different-position');
    const { script, dry } = await evidence(source);
    const staticOnly = await buildRestoredView(script, null);
    expect(staticOnly.runtime.applied).toEqual([]);
    expect(count(staticOnly.code, 'dec(1)')).toBe(4);
    const a = await buildRestoredView(script, dry);
    const b = await buildRestoredView(script, dry);
    expect(a.code).toBe(b.code);
    expect(a.changes).toEqual(b.changes);
  });

  it('其他脚本的候选不进入本视图', async () => {
    const source = fixture('s1-same-text-different-position');
    const { script, dry } = await evidence(source);
    const other = { ...script, scriptId: 'another' };
    const view = await buildRestoredView(other, dry);
    expect(view.runtime.applied).toEqual([]);
    expect(view.runtime.rejected).toEqual([]);
    expect(count(view.code, 'dec(1)')).toBe(4);
  });

  it('不跟随标识符：undefined、NaN、变量都不折叠；字面量照常折叠', async () => {
    const script: ValidationScript = { scriptId: 's', url: '', source: 'var a = 1; var x = [a + 1, undefined + 1, NaN * 2, "a" + "b", 2 ** 3, !0];' };
    const view = await buildRestoredView(script, null);
    expect(view.code).toContain('[a + 1, undefined + 1, NaN * 2, "ab", 8, true]');
  });

  it('常量分支：保留块作用域；被删分支含 var 或函数声明时不删', async () => {
    const script: ValidationScript = {
      scriptId: 's', url: '',
      source: ['if (true) { let y = 1; f(y); }', 'if (false) { g(); }', 'if (false) { var hoisted = 1; }', 'if (0) { h(); } else { k(); }', 'var c = 1 ? "yes" : "no";', 'if (x) { m(); }'].join('\n'),
    };
    const view = await buildRestoredView(script, null);
    expect(view.code).toMatch(/^\{\s*let y = 1;\s*f\(y\);\s*\}/);
    expect(view.code).not.toContain('g()');
    expect(view.code).toContain('if (false) {\n  var hoisted = 1;\n}');
    expect(view.code).toMatch(/\{\s*k\(\);\s*\}/);
    expect(view.code).not.toContain('h()');
    expect(view.code).toContain('var c = "yes";');
    expect(view.code).toContain('if (x)');
  });
});
