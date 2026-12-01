// 2026-12-01 jianyu360：obfuscator.io 的 self-defending 在解码函数里定义局部构造函数 d，再 new d(l).m()；
// 原来所有 this 写入都按「写入 this 上的状态」拦截，整个解码函数判为不稳定、一个值都不替换。
// 局部构造函数（只出现在 new d(…) 与 d.prototype 里）的 this 是函数内新建的对象，不算外部状态；其余 this 写入照常拦截。
// 另：Math.random 这条静态特征只对「全部来自沙箱」的记录不拦截（沙箱里 Math.random 一调用就抛错）。
import { describe, it, expect } from 'vitest';
import _traverse, { type NodePath } from '@babel/traverse';
import * as t from '@babel/types';
import { parseCode } from '../src/core/parser.js';
import { analyzeFunctionFeatures } from '../src/core/function-features.js';
import { validateCaptures, type ValidationScript } from '../src/core/capture-validation.js';
import { computeCapturePlan } from '../src/core/capture-plan.js';
import { planManualCapture, buildManualCapture } from '../src/core/manual-capture-convert.js';

const traverse = ((_traverse as any).default ?? _traverse) as typeof _traverse;
function features(src: string, name: string) {
  const ast = parseCode(src) as any;
  let fn: NodePath<t.Function> | null = null;
  traverse(ast, { FunctionDeclaration(p) { if (p.node.id?.name === name) fn = p as any; } });
  return analyzeFunctionFeatures(fn!);
}

describe('局部构造函数的 this 不算外部状态', () => {
  it('const d=function(a){this.x=a}; d.prototype.m=function(){--this.s[0]; this.s.push(1)}; new d(1).m()：不拦截', () => {
    const f = features('function dec(i){ const d=function(a){this.x=a,this.s=[1,0]}; d.prototype.m=function(){ --this.s[0]; this.s.push(1); return this.x; }; new d(i).m(); return i; }', 'dec');
    expect(f.blocking).toEqual([]);
    expect(f.notes.some((n) => /局部构造函数的 this/.test(n.message))).toBe(true);
  });
  it('解码函数自己的 this、被当普通函数调用或传出去的 d 里的 this：照常拦截', () => {
    expect(features('function dec(i){ this.c = i; return i; }', 'dec').blocking.map((b) => b.category)).toEqual(['outer-state-write']);
    expect(features('function dec(i){ const d=function(a){this.x=a}; d(i); return i; }', 'dec').blocking.length).toBe(1);
    expect(features('var keep; function dec(i){ const d=function(a){this.x=a}; keep = d; return i; }', 'dec').blocking.length).toBeGreaterThan(0);
  });
});

describe('Math.random：只有全部来自沙箱的记录不拦截', () => {
  const SRC = [
    'function C() { const n = ["a", "b", "c"]; return C = function () { return n; }, C(); }',
    'function dec(i, k) { const W = C(); if (W.length < 0) { for (;;) Math.random(); } return W[i] + k; }',
    'function run() { return dec(1, "x"); }',
  ].join('\n');
  const vs: ValidationScript = { scriptId: '7', source: SRC, url: 'http://t/a.js' };
  const capture = (source?: 'sandbox') => {
    const entry = computeCapturePlan(SRC, SRC.indexOf('function dec')).entry!;
    const lines = SRC.split('\n');
    const call = { lineNumber: 2, columnNumber: lines[2].indexOf('dec(1') };
    const plan = planManualCapture(vs, entry, 'dec', call);
    if (!plan.ok) throw new Error(plan.message);
    const built = buildManualCapture(plan, { success: true, result: { type: 'string', value: plan.bindingFingerprint } }, { success: true, result: { type: 'string', value: 'bx' } }, { scriptUrl: vs.url, seq: 2000000001, timestamp: 1 });
    if (!built.ok) throw new Error(built.message);
    return source ? { ...built.capture, manualSource: source } : built.capture;
  };
  it('沙箱补出的值：verified，并说明 Math.random 已在沙箱里拦截', () => {
    const g = validateCaptures([capture('sandbox')], [vs]).groups[0];
    expect(g.status).toBe('verified');
    expect(g.warnings.some((w) => w.code === 'sandbox-random-guarded')).toBe(true);
  });
  it('页面求值得到的值：仍按 Math.random 拦截（unstable）', () => {
    const g = validateCaptures([capture()], [vs]).groups[0];
    expect(g.status).toBe('unstable');
    expect(g.reasons.map((r) => r.code)).toContain('dependency-suspected');
  });
});
