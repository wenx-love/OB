// V 行独立复核：eval("…") 注释里的别名身份与值的来源。
//
// Run: npx vitest run test/eval-annotate-review.test.ts
//
// 每个用例都在 node:vm 里执行原文，和注释里显示的解码值对照；不改 src/。
import { describe, it, expect } from 'vitest';
import vm from 'node:vm';
import { parseCode } from '../src/core/parser.js';
import {
  annotateEvalStrings,
  listEvalDecoderCalls,
  type EvalArgEvidence,
} from '../src/core/eval-annotate.js';

const NL = String.fromCharCode(10);
const src = (...lines: string[]): string => lines.join(NL);
const ARR = 'var arr = ["alpha", "beta", "gamma"];';
const DEC = 'function dec(i) { return arr[i]; }';
const OTHER = 'function other(i) { return "other" + i; }';

function runOut(code: string): unknown {
  const ctx: any = {};
  vm.createContext(ctx);
  vm.runInContext(code, ctx);
  return ctx.out;
}

function evidence(fn: string, args: Array<string | number | boolean | null>, value: string | number): EvalArgEvidence[] {
  return [{ fn, args, value, source: 'cache' }];
}

function notes(code: string, extra: EvalArgEvidence[] = []) {
  return annotateEvalStrings(parseCode(code) as any, [], extra);
}

describe('V 正例：可证明的字符串内别名', () => {
  it('字符串内 var a = d，d 指向顶层 dec；注释值与页面执行值一致', () => {
    const code = src(
      ARR,
      DEC,
      'var d = dec;',
      'var out = eval("var a = d; a(1);");',
    );
    const all = notes(code, evidence('dec', [1], 'beta'));
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ decoded: 1, kept: 0 });
    expect(all[0].comment).toContain('"beta"');
    expect(runOut(code)).toBe('beta');
  });
});

describe('V 反例：别名身份与值的来源', () => {
  it('外层别名在 eval 执行前被改写：不能把 d 当成 dec', () => {
    const code = src(
      ARR,
      DEC,
      OTHER,
      'var d = dec;',
      'd = other;',
      'var out = eval("var a = d; a(1);");',
    );
    const calls = listEvalDecoderCalls(parseCode(code) as any);
    // d 已经指向 other；字符串里没有可证明的解码调用。
    expect(calls).toEqual([]);
    const all = notes(code, evidence('d', [1], 'WRONG'));
    expect(all.every((n) => n.decoded === 0)).toBe(true);
    expect(all.map((n) => n.comment).join('\n')).not.toContain('"WRONG"');
    expect(runOut(code)).toBe('other1');
  });

  it('字符串内的别名在 eval 内部被重新赋值：不还原 a(1)', () => {
    const code = src(
      ARR,
      DEC,
      OTHER,
      'var d = dec;',
      'var out = eval("var a = d; a = other; a(1);");',
    );
    const all = notes(code, evidence('dec', [1], 'WRONG'));
    expect(all.every((n) => n.decoded === 0)).toBe(true);
    expect(all.map((n) => n.comment).join('\n')).not.toContain('"WRONG"');
    expect(runOut(code)).toBe('other1');
  });

  it('同名参数遮蔽外层别名：不把 a 当成 dec', () => {
    const code = src(
      ARR,
      DEC,
      OTHER,
      'var d = dec;',
      'function f(d) { return eval("var a = d; a(1);"); }',
      'var out = f(other);',
    );
    const all = notes(code, evidence('dec', [1], 'WRONG'));
    expect(all.every((n) => n.decoded === 0)).toBe(true);
    expect(all.map((n) => n.comment).join('\n')).not.toContain('"WRONG"');
    expect(runOut(code)).toBe('other1');
  });

  it('eval 嵌套 eval 在运行时改写别名：外层注释不能提前填 dec 的值', () => {
    const code = src(
      ARR,
      DEC,
      OTHER,
      'var d = dec;',
      'var out = eval("var a = d; eval(\'a = other\'); a(1);");',
    );
    const all = notes(code, evidence('dec', [1], 'WRONG'));
    expect(all.every((n) => n.decoded === 0)).toBe(true);
    expect(all.map((n) => n.comment).join('\n')).not.toContain('"WRONG"');
    expect(runOut(code)).toBe('other1');
  });

  it('缓存证据属于改写前的旧数组状态：注释值不能与页面实际执行值不同', () => {
    const code = src(
      'var arr = ["alpha", "beta"];',
      'function dec(i) { return arr[i]; }',
      'var d = dec;',
      'var before = d(1);',
      'arr.reverse();',
      'var out = eval("var a = d; a(1);");',
    );
    // 字符串里的调用是 dec(1)；页面在 reverse 后实际得到 alpha，
    // 不能把 reverse 前缓存下来的 beta 当作不变值。
    const all = notes(code, evidence('dec', [1], 'beta'));
    const comments = all.map((n) => n.comment).join('\n');
    expect(runOut(code)).toBe('alpha');
    expect(comments).not.toContain('"beta"');
    expect(all.every((n) => n.decoded === 0)).toBe(true);
  });
});

describe('V e003191 修复补测', () => {
  it('自替换的解码函数在自己函数体外被改写：不还原', () => {
    const code = src(
      'var arr = ["alpha", "beta"];',
      'function R(a, b) { R = function (i, k) { return arr[i] + k; }; return R(a, b); }',
      'R = function (i) { return "outside" + i; };',
      'var out = eval("var a = R; a(1);");',
    );
    expect(listEvalDecoderCalls(parseCode(code) as any)).toEqual([]);
    const all = notes(code, evidence('R', [1], 'WRONG'));
    expect(all.every((n) => n.decoded === 0)).toBe(true);
    expect(all.map((n) => n.comment).join('\n')).not.toContain('"WRONG"');
    expect(runOut(code)).toBe('outside1');
  });

  it('eval 字符串顶层 function 声明遮蔽外层解码函数：不还原', () => {
    const code = src(
      ARR,
      DEC,
      "var out = eval(\"function dec(i) { return 'shadow' + i; } dec(1);\");",
    );
    expect(listEvalDecoderCalls(parseCode(code) as any)).toEqual([]);
    const all = notes(code, evidence('dec', [1], 'WRONG'));
    expect(all.every((n) => n.decoded === 0)).toBe(true);
    expect(all.map((n) => n.comment).join('\n')).not.toContain('"WRONG"');
    expect(runOut(code)).toBe('shadow1');
  });

  it('解码函数把数组传给别的函数：缓存证据不能证明值在 eval 时仍不变', () => {
    const code = src(
      'var arr = ["alpha", "beta"];',
      'function touch(a) { return a; }',
      'function dec(i) { touch(arr); return arr[i]; }',
      'var d = dec;',
      'var out = eval("var a = d; a(1);");',
    );
    expect(listEvalDecoderCalls(parseCode(code) as any)).toEqual([{ fn: 'dec', args: [1], expr: 'dec(1)' }]);
    const all = notes(code, evidence('dec', [1], 'WRONG'));
    expect(all.every((n) => n.decoded === 0)).toBe(true);
    expect(all.map((n) => n.comment).join('\n')).not.toContain('"WRONG"');
    expect(runOut(code)).toBe('beta');
  });
});
