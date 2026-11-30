import { describe, it, expect } from 'vitest';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { planSandboxProgram, buildSandboxEval, crossCheckSandbox, instrumentLoops, MIN_CROSS_CHECK } from '../src/core/sandbox-decode.js';

// T 行：在隔离沙箱里预先解码。真实归档上切出的程序只含解码相关的顶层语句；
// 沙箱算出的值与 H1 独立参考（DeepSeek 整理，node:vm 独立运行原文得到）逐个比较。
const DIR = 'test/fixtures/real-ob-sites/l1-qccqcc-hangzhou/run-20261128T0454Z';
const SRC = readFileSync(DIR + '/script.js', 'utf8');
const REF = JSON.parse(readFileSync(DIR + '/reference/call-sites.vm.json', 'utf8'));

/** 测试里用一个全新的 node:vm 上下文代替扩展的沙箱 iframe（同样没有 window、document） */
function runSandbox(code: string): unknown[] {
  const ctx = vm.createContext({});
  return JSON.parse(vm.runInContext(code, ctx, { timeout: 20000 }) as string);
}

describe('planSandboxProgram：真实归档 hpailist-2', () => {
  const plan = planSandboxProgram(SRC, '_0x374d');

  it('只切出解码相关的四条顶层语句：版本标记、解码函数、字符串数组、旋转数组的立即执行函数', () => {
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    expect(plan.statements.map((s) => s.kind + ':' + s.names.join(','))).toEqual([
      'VariableDeclaration:_0xodf',
      'FunctionDeclaration:_0x374d',
      'FunctionDeclaration:_0x3a3a',
      'ExpressionStatement:',
    ]);
    expect(plan.statements[3]).toMatchObject({ start: 19151, end: 20828 });
    // 业务代码（第一条业务立即执行函数从 20828 开始）一行也不在里面
    expect(plan.program).not.toContain('QccJsWeb');
    expect(plan.program).not.toContain('_0x27a7e9');
    expect(plan.program).toContain('__ob_guard');
  });

  it('沙箱值与 H1 独立参考逐个一致（全部业务调用点）', () => {
    if (!plan.ok) throw new Error(plan.message);
    // 参考里的调用点都经别名调用解码函数：沙箱里统一用根名字 _0x374d 加同样的字面量实参
    const sites = REF.sites.filter((s: any) => s.referenceReturnValue && s.args.length === 2);
    const exprs = sites.map((s: any) => '_0x374d(' + s.args.map((a: any) => JSON.stringify(a.value)).join(', ') + ')');
    const values = runSandbox(buildSandboxEval(plan, exprs));
    let same = 0;
    const diff: string[] = [];
    sites.forEach((s: any, i: number) => {
      if (values[i] === s.referenceReturnValue.value) same++;
      else if (diff.length < 5) diff.push(s.callText + ' sandbox=' + JSON.stringify(values[i]) + ' ref=' + JSON.stringify(s.referenceReturnValue.value));
    });
    expect(diff).toEqual([]);
    expect(same).toBe(sites.length);
    expect(same).toBeGreaterThan(800);
  }, 30000);

  it('签名流程里断点之后才执行的 (475,"Yjs6") 在沙箱里算得出 "updateString"', () => {
    if (!plan.ok) throw new Error(plan.message);
    expect(runSandbox(buildSandboxEval(plan, ['_0x374d(475, "Yjs6")', '_0x374d(732, "APtb")']))).toEqual(['updateString', 'Signature']);
  }, 30000);
});

describe('planSandboxProgram：拒绝与保护', () => {
  it('解码函数依赖页面环境（window、Date、document）时拒绝', () => {
    const code = 'var arr = ["a","b"]; function dec(i) { return arr[i] + window.salt; } (function(){ var x = dec(0); })();';
    const p = planSandboxProgram(code, 'dec');
    expect(p.ok).toBe(false);
    if (!p.ok) { expect(p.code).toBe('unsafe-global'); expect(p.message).toContain('window'); }
    const q = planSandboxProgram('var arr=["a"]; function dec(i){ return arr[i] + Date.now(); }', 'dec');
    expect(q.ok === false && q.code).toBe('unsafe-global');
  });

  it('依赖的代码里有 eval 时拒绝；解码函数不在顶层时拒绝', () => {
    expect(planSandboxProgram('var a=["x"]; function dec(i){ return eval("a[i]"); }', 'dec')).toMatchObject({ ok: false, code: 'eval-or-with' });
    expect(planSandboxProgram('(function(){ function dec(i){ return i; } })();', 'dec')).toMatchObject({ ok: false, code: 'not-top-level' });
  });

  it('引用页面环境的业务语句不会被切进来，只操作数组的旋转语句会', () => {
    const code = [
      'var arr = ["c","a","b"];',
      'function dec(i) { return arr[i]; }',
      '(function(a, n){ while (n--) a.push(a.shift()); })(arr, 1);',
      'document.title = dec(0);',
      '(function(){ window.x = dec(1); })();',
    ].join('\n');
    const p = planSandboxProgram(code, 'dec');
    expect(p.ok).toBe(true);
    if (!p.ok) return;
    expect(p.statements.map((s) => s.kind)).toEqual(['VariableDeclaration', 'FunctionDeclaration', 'ExpressionStatement']);
    expect(runSandbox(buildSandboxEval(p, ['dec(0)', 'dec(2)', 'dec(9)']))).toEqual(['a', 'c', null]);
  });

  it('反调试死循环：计数上限抛错，不会卡住', () => {
    const code = 'var arr=["a"]; function dec(i){ return arr[i]; } (function(){ while (true) { arr.length; } })();';
    const p = planSandboxProgram(code, 'dec');
    expect(p.ok).toBe(true);
    if (!p.ok) return;
    const t0 = Date.now();
    expect(() => runSandbox(buildSandboxEval(p, ['dec(0)']))).toThrow(/__ob_sandbox_loop_limit/);
    expect(Date.now() - t0).toBeLessThan(25000);
    // 没有花括号的循环体也插得进去
    expect(instrumentLoops('for (;;) x++;')).toContain('__ob_guard');
  }, 30000);
});

describe('crossCheckSandbox：用运行时值核对', () => {
  const rv = (v: string) => ({ type: 'string', value: v } as any);
  it(`至少 ${MIN_CROSS_CHECK} 个一致、0 个不一致才信任`, () => {
    expect(crossCheckSandbox([{ expression: 'a', sandbox: 'x', runtime: rv('x') }, { expression: 'b', sandbox: 'y', runtime: rv('y') }]).trusted).toBe(false);
    expect(crossCheckSandbox(['x', 'y', 'z'].map((v) => ({ expression: v, sandbox: v, runtime: rv(v) }))).trusted).toBe(true);
    const bad = crossCheckSandbox([...['x', 'y', 'z', 'w'].map((v) => ({ expression: v, sandbox: v, runtime: rv(v) })), { expression: 'q', sandbox: 'stale', runtime: rv('fresh') }]);
    expect(bad).toMatchObject({ matched: 4, mismatched: 1, trusted: false });
    expect(bad.samples[0]).toEqual({ expression: 'q', sandbox: 'stale', runtime: 'fresh' });
    // 沙箱算不出（null）也算不一致
    expect(crossCheckSandbox([...['x', 'y', 'z'].map((v) => ({ expression: v, sandbox: v, runtime: rv(v) })), { expression: 'n', sandbox: null, runtime: rv('v') }]).trusted).toBe(false);
  });
});

// 2026-11-30 nhsa：obfuscator.io 把旋转数组的立即执行函数与 webpack 启动代码写在同一条逗号表达式里。
// 逗号表达式逐项看：开头只碰解码函数与数组的几项切进沙箱（也只有这几项算解码代码本身），从第一项不满足的开始是业务代码
describe('planSandboxProgram：旋转与业务代码在同一条逗号表达式里', () => {
  const SEQ = [
    "function dec(i) { var a = arr(); return dec = function (j) { j = j - 1; return a[j]; }, dec(i); }",
    "function arr() { var x = ['c', 'a', 'b', 'd']; arr = function () { return x; }; return arr(); }",
    "(function (f, target) { var d = dec, a = f(); while (true) { try { if (d(1) === target) break; a.push(a.shift()); } catch (e) { a.push(a.shift()); } } }(arr, 'b')), !function (w) { w.out = dec(1) + dec(2) + dec(3); }(globalThis);",
  ].join('\n');

  it('只切出开头的旋转一项；后面引用页面环境的 webpack 部分不进沙箱，也不算解码代码本身', () => {
    const plan = planSandboxProgram(SEQ, 'dec');
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    expect(plan.statements.map((s) => s.kind)).toEqual(['FunctionDeclaration', 'FunctionDeclaration', 'SequenceExpressionItem']);
    const rot = plan.statements[2];
    expect(SEQ.slice(rot.start, rot.end)).toMatch(/^function \(f, target\)/);
    expect(plan.program).not.toContain('globalThis');
    // 业务部分里的 dec(1) 不落在任何切出的区间里
    const biz = SEQ.indexOf('w.out = dec(1)') + 'w.out = '.length;
    expect(plan.statements.some((s) => biz >= s.start && biz < s.end)).toBe(false);
  });

  it('沙箱值等于原文完整运行后的值', () => {
    const plan = planSandboxProgram(SEQ, 'dec');
    if (!plan.ok) throw new Error(plan.message);
    const sbx = runSandbox(buildSandboxEval(plan, ['dec(1)', 'dec(2)', 'dec(3)']));
    const ctx: any = {}; vm.createContext(ctx); vm.runInContext(SEQ, ctx);
    expect(sbx.join('')).toBe(ctx.out);
  });
});
