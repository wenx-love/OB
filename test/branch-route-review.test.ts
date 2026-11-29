// Y 行（Phase 6）：断点处分支走向的相似反例。
//
// 每个用例在 node:vm 里把断点处插成直接 eval，模拟 evaluateOnCallFrame；
// routeReport 始终在未插桩的原文上运行，再用 VM 的真实分支结果核对 decideRoute。
//
// Run: npx vitest run test/branch-route-review.test.ts
import { describe, it, expect } from 'vitest';
import vm from 'node:vm';
import { parseCode } from '../src/core/parser.js';
import { routeReport, decideRoute, type RouteNote, type EvalValue } from '../src/core/branch-route.js';

const NL = String.fromCharCode(10);
const PAUSE = '/*PAUSE*/';

function prep(src: string) {
  const off = src.indexOf(PAUSE);
  if (off < 0) throw new Error('missing PAUSE');
  const clean = src.replace(PAUSE, '');
  const before = clean.slice(0, off).split(NL);
  return { src: clean, pos: { lineNumber: before.length - 1, columnNumber: before[before.length - 1].length }, off };
}

/** 直接在断点所在函数的作用域里求 notes 的 evalText；并返回源码写入的实际分支标志。 */
function atPause(srcWithMark: string, notes: RouteNote[], run: string) {
  const { src, off } = prep(srcWithMark);
  const ctx: any = { __texts: notes.map((n) => n.evalText), __vals: null, window: {} };
  vm.createContext(ctx);
  const inst = src.slice(0, off) + '__vals = __texts.map(function (t) { if (t === null) return null; var v = eval(t); return { type: v === null ? "object" : typeof v, subtype: v === null ? "null" : undefined, value: v }; });' + src.slice(off);
  vm.runInContext(inst, ctx);
  vm.runInContext(run, ctx);
  return { vals: ctx.__vals as (EvalValue | null)[], actual: ctx.__actual as string | undefined, seen: ctx.__seen as string | undefined, atPauseFlag: ctx.__atPause as string | undefined, finallyFlag: ctx.__finally as number | undefined, src, off };
}

function route(srcWithMark: string, run: string) {
  const { src, pos } = prep(srcWithMark);
  const r = routeReport(parseCode(src) as any, src, pos);
  const v = atPause(srcWithMark, r.notes, run);
  return { ...v, r };
}

function decisionFor(r: ReturnType<typeof route>, kind: RouteNote['kind'], nth = 0) {
  const indices = r.r.notes.map((n, i) => (n.kind === kind ? i : -1)).filter((i) => i >= 0);
  const i = indices[nth];
  if (i === undefined) throw new Error('no note ' + kind + '#' + nth);
  return { note: r.r.notes[i], decision: decideRoute(r.r.notes[i], r.vals[i]), index: i };
}

describe('Y 行相似反例：控制流边界', () => {
  it('循环里的 if：当前轮次的变量未被改写，确定实际分支且只变暗另一支', () => {
    const src = [
      'function f(n) {',
      '  for (var i = 0; i < n; i++) {',
      '    if (i === 0) { globalThis.__actual = "if"; } else { globalThis.__actual = "else"; }',
      '    ' + PAUSE + 'var z = i;',
      '  }',
      '  return i;',
      '}',
      'f(1);',
    ].join(NL);
    const r = route(src, 'f(1)');
    const { note, decision } = decisionFor(r, 'if');
    expect(r.actual).toBe('if');
    expect(note.certainty).toBe('evaluable');
    expect(decision.text).toMatch(/^走了 if/);
    expect(decision.dim).toEqual([note.blocks.alternate]);
  });

  it('try/finally 中提前 return：断点路径仍是 else，finally 不影响已走分支', () => {
    const src = [
      'function f(x) {',
      '  try {',
      '    if (x > 0) { globalThis.__actual = "early"; return "early"; }',
      '    globalThis.__actual = "after";',
      '    ' + PAUSE + 'var z = 1;',
      '  } finally { globalThis.__finally = 1; }',
      '  return "late";',
      '}',
      'f(-1);',
    ].join(NL);
    const r = route(src, 'f(-1)');
    const { note, decision } = decisionFor(r, 'if');
    expect(r.actual).toBe('after');
    expect(note.certainty).toBe('evaluable');
    expect(decision.text).toMatch(/^没进 if 块/);
    expect(decision.dim).toEqual([note.blocks.consequent]);
  });

  it('try 中提前 return 后停在 finally：finally 里的断点不把 try 内不可见的 if 当已走分支', () => {
    const src = [
      'function f(x) {',
      '  try {',
      '    if (x > 0) { globalThis.__actual = "early"; return "early"; }',
      '    globalThis.__actual = "late";',
      '  } finally {',
      '    ' + PAUSE + 'globalThis.__finally = 1;',
      '  }',
      '  return "late";',
      '}',
      'f(1);',
    ].join(NL);
    const r = route(src, 'f(1)');
    expect(r.actual).toBe('early');
    expect(r.finallyFlag).toBe(1);
    // if 在 try 块内，断点在其后的 finally 里；不在断点所在语句/外层语句的前置兄弟中，
    // 不能把这次没经过的 else 或经过的 return 分支当成可证明的断点前分支。
    expect(r.r.notes.filter((n) => n.kind === 'if')).toEqual([]);
  });

  it('带标签的 break：标签不影响断点前 if 的变量证明', () => {
    const src = [
      'function f() {',
      '  var n = 0;',
      '  outer: for (var i = 0; i < 2; i++) {',
      '    for (var j = 0; j < 2; j++) {',
      '      if (i === 1 && j === 1) { globalThis.__actual = "break"; break outer; }',
      '      globalThis.__actual = "continue"; globalThis.__atPause = "continue";',
      '      ' + PAUSE + 'var z = i + j;',
      '    }',
      '  }',
      '  return n;',
      '}',
      'f();',
    ].join(NL);
    const r = route(src, 'f()');
    const { note, decision } = decisionFor(r, 'if');
    expect(r.atPauseFlag).toBe('continue');
    expect(note.certainty).toBe('evaluable');
    expect(decision.text).toMatch(/^没进 if 块/);
    expect(decision.dim).toEqual([note.blocks.consequent]);
  });

  it('条件里的 typeof / in / instanceof：三个分支都能在断点处求值', () => {
    const src = [
      'function K() {}',
      'function f(x, C, o) {',
      '  if (typeof x === "string") { globalThis.__actual = "typeof-if"; } else { globalThis.__actual = "typeof-else"; }',
      '  if ("k" in o) { globalThis.__actual = "in-if"; } else { globalThis.__actual = "in-else"; }',
      '  if (x instanceof C) { globalThis.__actual = "instance-if"; } else { globalThis.__actual = "instance-else"; }',
      '  ' + PAUSE + 'var z = 1;',
      '  return z;',
      '}',
      'f(new K(), K, { k: 1 });',
    ].join(NL);
    const r = route(src, 'f(new K(), K, { k: 1 })');
    const notes = r.r.notes.filter((n) => n.kind === 'if');
    expect(notes).toHaveLength(3);
    expect(r.actual).toBe('instance-if');
    for (const n of notes) {
      const i = r.r.notes.indexOf(n);
      expect(n.certainty).toBe('evaluable');
      const d = decideRoute(n, r.vals[i]);
      expect(d.text).not.toMatch(/^推测/);
      expect(d.dim).toHaveLength(1);
    }
  });

  it('块内同名遮蔽：解析到当前块里的 let，不用外层同名变量', () => {
    const src = [
      'function f(x) {',
      '  var c = false;',
      '  {',
      '    let c = x;',
      '    if (c) { globalThis.__actual = "inner-if"; } else { globalThis.__actual = "inner-else"; }',
      '    ' + PAUSE + 'var z = 1;',
      '  }',
      '  return c;',
      '}',
      'f(true);',
    ].join(NL);
    const r = route(src, 'f(true)');
    const { note, decision } = decisionFor(r, 'if');
    expect(r.actual).toBe('inner-if');
    expect(note.certainty).toBe('evaluable');
    expect(note.vars).toContain('c');
    expect(decision.text).toMatch(/^走了 if/);
    expect(decision.dim).toEqual([note.blocks.alternate]);
  });

  it('逗号表达式里的 ?:：仍能定位并确定走向', () => {
    const src = [
      'function f(x) {',
      '  var a = (globalThis.__side = 1, x > 0 ? "yes" : "no");',
      '  ' + PAUSE + 'var z = 1;',
      '  return a;',
      '}',
      'f(1);',
    ].join(NL);
    const r = route(src, 'f(1)');
    const { note, decision } = decisionFor(r, 'conditional');
    expect(note.certainty).toBe('evaluable');
    expect(decision.text).toMatch(/^\?: 走了前一项/);
    expect(decision.dim).toEqual([note.blocks.alternate]);
  });

  it('switch 贯穿到下一个 case：进入的 case a 已执行，不能被当成没走的块变暗', () => {
    const src = [
      'function f(k) {',
      '  var r = "";',
      '  switch (k) {',
      '    case "a": globalThis.__actual = "a"; r += "a";',
      '    case "b": ' + PAUSE + 'globalThis.__seen = "b"; r += "b"; break;',
      '    default: r += "d";',
      '  }',
      '  return r;',
      '}',
      'f("a");',
    ].join(NL);
    const r = route(src, 'f("a")');
    const { note, decision } = decisionFor(r, 'switch');
    expect(r.actual).toBe('a');
    expect(note.certainty).toBe('structural');
    expect(decision.text).toMatch(/^断点在 case "b" 里/);
    const caseA = note.blocks.cases!.find((c) => c.label === '"a"')!;
    // case a 已经执行过（贯穿），不应因为它排在当前 case 之前就变暗。
    expect(decision.dim.some(([s, e]) => s === caseA.range[0] && e === caseA.range[1])).toBe(false);
  });

  it('短路链可证明项排在调用之后：项为 false 时确定整条 &&，为 true 时不能决定', () => {
    const mk = (x: number) => [
      'function f(x) {',
      '  var o = { f: function () { return true; } };',
      '  if (o.f() && x) { globalThis.__actual = "if"; } else { globalThis.__actual = "else"; }',
      '  ' + PAUSE + 'var z = 1;',
      '  return z;',
      '}',
      'f(' + x + ');',
    ].join(NL);
    const falseRun = route(mk(0), 'f(0)');
    const falseIf = decisionFor(falseRun, 'if');
    expect(falseRun.actual).toBe('else');
    expect(falseIf.note.certainty).toBe('speculative');
    expect(falseIf.note.deciders).toEqual({ op: '&&', texts: ['x'] });
    const falseVal = falseRun.vals[falseRun.r.notes.indexOf(falseIf.note)];
    expect(decideRoute(falseIf.note, falseVal).dim).toEqual([]);
    const falseDecided = decideRoute(falseIf.note, null, undefined, { text: 'x', value: falseVal! });
    expect(falseDecided.text).toMatch(/^走了 else/);
    expect(falseDecided.dim).toEqual([falseIf.note.blocks.consequent]);

    const trueRun = route(mk(1), 'f(1)');
    const trueIf = decisionFor(trueRun, 'if');
    expect(trueRun.actual).toBe('if');
    expect(trueIf.note.certainty).toBe('speculative');
    expect(trueIf.note.deciders).toEqual({ op: '&&', texts: ['x'] });
    const trueVal = trueRun.vals[trueRun.r.notes.indexOf(trueIf.note)];
    expect(decideRoute(trueIf.note, trueVal).dim).toEqual([]);
    const trueDecided = decideRoute(trueIf.note, null, undefined, { text: 'x', value: trueVal! });
    expect(trueDecided.text).toMatch(/^这次走向不明/);
    expect(trueDecided.dim).toEqual([]);
  });
});
