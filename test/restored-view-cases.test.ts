import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { drive } from './helpers/capture-driver.js';
import { runPipeline, evalIn } from './helpers/real-site-compare.js';
import { buildRestoredView } from '../src/core/restored-view.js';
import type { ValidationScript } from '../src/core/capture-validation.js';

// E card: independent reference answers. Values below are authored from source
// semantics and cross-checked with node:vm through evalIn(); no expected value is
// taken from buildRestoredView / OB-Recover output.
const FIXTURE = 'test/fixtures/unified-view/';

function fixture(name: string): string {
  return readFileSync(FIXTURE + name, 'utf8');
}

function count(hay: string, needle: string): number {
  return hay.split(needle).length - 1;
}

function compact(s: string): string {
  return s.replace(/\s+/g, '');
}

async function evidence(name: string): Promise<{
  source: string;
  script: ValidationScript;
  view: Awaited<ReturnType<typeof buildRestoredView>>;
  candidates: number;
}> {
  const source = fixture(name);
  const drv = await drive(source, { wrap: ['dec'], scriptId: name.replace(/[^a-z0-9]/gi, '-') });
  const pipe = await runPipeline(drv.captures, [drv.script]);
  const view = await buildRestoredView(drv.script, pipe.dry);
  return { source, script: drv.script, view, candidates: pipe.dry.candidates.length };
}

function staticView(name: string): Promise<Awaited<ReturnType<typeof buildRestoredView>>> {
  const source = fixture(name);
  const script: ValidationScript = { scriptId: name, url: 'http://test/' + name, source };
  return buildRestoredView(script, null);
}

function exactPositionIsOriginal(source: string, change: { line: number; column: number; original: string; exact: boolean }): { ok: boolean; actual: string } {
  if (!change.exact) return { ok: true, actual: '' };
  const lines = source.split('\n');
  const line = lines[change.line - 1];
  if (!line || change.column < 0) return { ok: false, actual: '<invalid position>' };
  const actual = line.slice(change.column);
  return { ok: compact(actual).startsWith(compact(change.original)), actual };
}

describe('E · 同一份还原视图的独立参考答案', () => {
  it('同文本：只替换被执行的位置，未执行/未观测的同文调用保留；嵌套调用语义不变', async () => {
    const { source, view, candidates } = await evidence('same-text.js');
    // Independent decoder values, computed by node:vm from the original source.
    expect(await evalIn(source, 'dec(1)')).toBe(11);
    expect(await evalIn(source, 'dec(2)')).toBe(12);
    expect(await evalIn(source, 'dec(dec(0))')).toBe(20);

    // Pair (two same-line calls), ternary taken branch, nested inner, f(), g().
    expect(candidates).toBe(6);
    expect(view.runtime.applied.length).toBe(6);
    expect(view.changes.filter((c) => c.kind === 'runtime').map((c) => c.original)).toEqual([
      'dec(1)', 'dec(1)', 'dec(1)', 'dec(0)', 'dec(3)', 'dec(4)',
    ]);
    expect(view.code).toContain('var pair = [11, 11];');
    expect(view.code).toContain('var ternary = flag ? 11 : dec(2);');
    expect(view.code).toContain('var nested = dec(10);');
    expect(view.code).toMatch(/function later\(\) \{\s*return dec\(1\);/);
    expect(await evalIn(view.code, 'run()')).toEqual(await evalIn(source, 'run()'));
  });

  it('遮蔽：内层函数、参数、catch、块 let 和属性调用都不被运行时替换', async () => {
    const { source, view } = await evidence('shadowing.js');
    expect(view.runtime.applied).toEqual([]);
    expect(view.changes.filter((c) => c.kind === 'runtime')).toEqual([]);
    // Four bare dec(1) calls remain; obj.dec(1) is a separate property call.
    expect(count(view.code, 'dec(1)') - count(view.code, 'obj.dec(1)')).toBe(4);
    // obj.dec(1) is never runtime-replaced (asserted above). Since the O row (2026-11-28, Opus taking over
    // from Codex) the static view proves `obj` read-only and inlines the property call as a static change;
    // semantic parity is still checked below.
    expect(view.changes.some((c) => c.kind === 'static' && c.rule === 'object-proxy-call' && c.original === 'obj.dec(1)')).toBe(true);
    // Independent values from the original source; view must not change semantics.
    expect(await evalIn(source, 'run()')).toEqual([
      'inner:1', 'param:1', 'catch:1', 'block:1', 'obj:1',
    ]);
    expect(await evalIn(view.code, 'run()')).toEqual(await evalIn(source, 'run()'));
  });

  it('冲突：数组旋转和隐藏计数器没有候选，全部保留原调用且语义不变', async () => {
    for (const name of ['rotation.js', 'counter.js']) {
      const { source, view, candidates } = await evidence(name);
      expect(candidates, name + ' candidates').toBe(0);
      expect(view.runtime.applied, name + ' applied').toEqual([]);
      expect(count(view.code, 'dec(0)') + count(view.code, 'dec(1)'), name + ' calls').toBe(2);
      expect(await evalIn(view.code, 'run()'), name + ' semantic parity').toEqual(await evalIn(source, 'run()'));
    }
    expect(await evalIn(fixture('rotation.js'), 'run()')).toEqual(['a', 'b']);
    expect(await evalIn(fixture('counter.js'), 'run()')).toEqual([2, 3]);
  });

  it('运行时字面量参与静态折叠，并保持原文调用起点', async () => {
    const { source, view } = await evidence('fold-after-runtime.js');
    expect(await evalIn(source, 'dec(0) + "-x"')).toBe('alpha-x');
    expect(view.code).toContain('"alpha-x"');
    expect(await evalIn(view.code, 'run()')).toBe('alpha-x');
    const staticFold = view.changes.find((c) => c.rule === 'fold-literals');
    expect(staticFold?.exact).toBe(true);
    // The original source at the fold's reported start is dec(0)+"-x", not
    // the generated "alpha"+"-x"; this assertion is intentionally independent of D.
    if (staticFold) {
      const pos = exactPositionIsOriginal(source, staticFold);
      expect(pos.ok, `expected original "${staticFold.original}" at ${staticFold.line}:${staticFold.column}; actual "${pos.actual}"`).toBe(true);
    }
  });

  it('静态守卫：undefined 遮蔽、var 提升、块 let、假 while 函数声明都保持语义', async () => {
    const source = fixture('static-guards.js');
    const view = await staticView('static-guards.js');
    const expected = await evalIn(source, 'run()');
    expect(expected).toEqual([6, 'undefined', 'undefined', 'undefined']);
    expect(await evalIn(view.code, 'run()')).toEqual(expected);
    expect(view.code).toContain('undefined + 1');
    expect(view.code).toMatch(/if \(false\) \{\s*var x = 1;/);
    expect(view.code).toMatch(/while \(false\) \{\s*function f\(\)/);
    expect(view.code).toMatch(/let y = 2/);
  });

  it('位置：每条 exact:true 的变化都以原文对应片段开头（紧凑比较）', async () => {
    const { source, view } = await evidence('same-text.js');
    for (const change of view.changes.filter((c) => c.exact)) {
      const pos = exactPositionIsOriginal(source, change);
      expect(pos.ok, `${change.rule} ${change.line}:${change.column} expected "${change.original}" actual "${pos.actual}"`).toBe(true);
    }
  });

  it('位置：静态 member/条件分支的 exact 记录也必须对应原文片段', async () => {
    const source = fixture('static-mixed.js');
    const view = await staticView('static-mixed.js');
    const bad = view.changes
      .filter((c) => c.exact)
      .map((c) => ({ change: c, pos: exactPositionIsOriginal(source, c) }))
      .filter(({ pos }) => !pos.ok)
      .map(({ change, pos }) => ({
        rule: change.rule,
        line: change.line,
        column: change.column,
        original: change.original,
        actual: pos.actual,
      }));
    expect(bad, JSON.stringify(bad)).toEqual([]);
  });
});
