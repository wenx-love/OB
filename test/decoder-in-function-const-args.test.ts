// 2026-12-01 用户：「你能自己去真实的网站测试吗」——政采云（zcygov）的签名库：OB 代码以字符串存在 webpack 模块里，运行时 (0,eval) 执行。
// ① 整段包在 (function(){ … })() 里，解码函数不是脚本顶层声明；② 1040 个解码调用里 778 个的实参是只读常量对象的属性
// （obfuscator.io 4.x stringArrayCallsTransform：var o = { k: 0x2e4 }, d = dec; … d(o.k)）。两种都按可证明的条件支持。
import { describe, it, expect } from 'vitest';
import vm from 'node:vm';
import { computeCapturePlan } from '../src/core/capture-plan.js';
import { collectDecoderCallSites, planManualCapture, buildManualCapture, fingerprintAtFunctionLocation } from '../src/core/manual-capture-convert.js';
import { validateCaptures, type ValidationScript } from '../src/core/capture-validation.js';
import { dryRunReplacements } from '../src/core/replacement-dryrun.js';
import { planSandboxProgram, buildSandboxEval } from '../src/core/sandbox-decode.js';

const STRS = Array.from({ length: 30 }, (_, i) => 's' + i);
const SRC = [
  '(function(){',
  'function i(){var a=' + JSON.stringify(STRS) + ';i=function(){return a;};return i();}',
  'function j(a,b){var c=i();return j=function(d,e){d=d-0x10;var f=c[d];return f;},j(a,b);}',
  'function run(){var C={k1:0x12,k2:0x15},D=j;var x=D(C.k1);var y=D(C.k2);var z=D(0x11);return [x,y,z];}',
  'function mut(){var M={m:0x12},E=j;M.m=0x13;return E(M.m);}',
  'function esc(){var N={n:0x12},F=j;g(N);return F(N.n);}',
  'function early(){var x=j(Q.q);var Q={q:0x12};return x;}',
  'function g(o){return o;}',
  'globalThis.r=run();',
  '})();',
].join('\n');
const vs: ValidationScript = { scriptId: '9', source: SRC, url: '' };
const entry = () => computeCapturePlan(SRC, SRC.indexOf('function j(')).entry!;
const run = (code: string): unknown[] => JSON.parse(vm.runInContext(code, vm.createContext({}), { timeout: 5000 }) as string);

describe('只读常量对象属性作实参、解码函数在函数体里', () => {
  it('收集调用点：常量对象属性实参的调用列出来；对象被改写、被传出去、声明前读取的不列', () => {
    expect(vm.runInNewContext(SRC + '\n;r')).toEqual(['s2', 's5', 's1']);
    const sites = collectDecoderCallSites(vs, entry());
    expect(sites.map((s) => s.callText)).toEqual(['D(C.k1)', 'D(C.k2)', 'D(0x11)']);
  });

  it('求值计划：解码函数不在全局作用域也计划；按根名字和算出的实参求值', () => {
    const sites = collectDecoderCallSites(vs, entry());
    expect(planManualCapture(vs, entry(), 'j', sites[0].call)).toMatchObject({ ok: true, expression: 'j(18)', callText: 'D(C.k1)' });
    expect(planManualCapture(vs, entry(), 'j', sites[2].call)).toMatchObject({ ok: true, expression: 'j(0x11)' });
  });

  it('沙箱：按解码函数的位置找到它所在的函数体切出程序，算出的值与原文运行一致；不给位置时照旧拒绝', () => {
    expect(planSandboxProgram(SRC, 'j')).toMatchObject({ ok: false, code: 'not-top-level' });
    const p = planSandboxProgram(SRC, 'j', SRC.indexOf('function j('));
    if (!p.ok) throw new Error(p.message);
    expect(run(buildSandboxEval(p, ['j(18)', 'j(21)', 'j(17)']))).toEqual(['s2', 's5', 's1']);
  });

  it('沙箱：同一函数体里的变量一起切出；读外层函数的变量、所在函数的参数（沙箱里没有）时拒绝', () => {
    const same = SRC.replace('(function(){', '(function(){var K=0x10;').replace('d=d-0x10;', 'd=d-K;');
    const ps = planSandboxProgram(same, 'j', same.indexOf('function j('));
    if (!ps.ok) throw new Error(ps.message);
    expect(run(buildSandboxEval(ps, ['j(18)']))).toEqual(['s2']);
    const outer = '(function(){var K=0x10;' + same.replace('(function(){var K=0x10;', '(function(){') + '})();';
    const po = planSandboxProgram(outer, 'j', outer.indexOf('function j('));
    expect(po).toMatchObject({ ok: false, code: 'unsafe-global' });
    if (!po.ok) expect(po.message).toContain('K');
    const param = same.replace('(function(){var K=0x10;', '(function(K){').replace(/\}\)\(\);$/, '})(0x10);');
    expect(vm.runInNewContext(param + '\n;r')).toEqual(['s2', 's5', 's1']);
    const pp = planSandboxProgram(param, 'j', param.indexOf('function j('));
    expect(pp).toMatchObject({ ok: false, code: 'unsafe-global' });
  });

  it('验证与预检：按算出的实参核对，通过后按位置替换；记录的实参对不上就拒绝', async () => {
    const site = collectDecoderCallSites(vs, entry())[0];
    const plan = planManualCapture(vs, entry(), 'j', site.call);
    if (!plan.ok) throw new Error(plan.message);
    const ok = buildManualCapture(plan, { success: true, result: { type: 'string', value: plan.bindingFingerprint } }, { success: true, result: { type: 'string', value: 's2' } }, { scriptUrl: vs.url, seq: 2000000001, timestamp: 1 });
    if (!ok.ok) throw new Error(ok.message);
    const rep = validateCaptures([{ ...ok.capture, manualSource: 'sandbox' }], [vs]);
    expect(rep.groups[0].status).toBe('verified');
    const dry = await dryRunReplacements(rep, [vs]);
    expect(dry.candidates.map((c) => [c.callText, c.replacement])).toEqual([['D(C.k1)', '"s2"']]);
    const wrong = { ...ok.capture, manualSource: 'sandbox' as const, arguments: [{ type: 'number', value: 19 }] as any, key: ok.capture.key + '|w' };
    const dry2 = await dryRunReplacements(validateCaptures([wrong], [vs]), [vs]);
    expect(dry2.candidates).toEqual([]);
  });

  it('页面改写了 Function.prototype.toString 时：按 [[FunctionLocation]]（参数表左括号）在源码里算出的指纹与解码函数的指纹相同，可以照常通过指纹比对', () => {
    const site = collectDecoderCallSites(vs, entry())[0];
    const plan = planManualCapture(vs, entry(), 'j', site.call);
    if (!plan.ok) throw new Error(plan.message);
    const locOf = (needle: string) => {
      const at = SRC.indexOf(needle) + needle.length - 1;
      const before = SRC.slice(0, at);
      return { lineNumber: before.split('\n').length - 1, columnNumber: at - (before.lastIndexOf('\n') + 1) };
    };
    const fp = fingerprintAtFunctionLocation(vs, { scriptId: '9', ...locOf('function j(') });
    expect(fp).toBe(plan.bindingFingerprint);
    const built = buildManualCapture(plan, { success: true, result: { type: 'string', value: fp! } }, { success: true, result: { type: 'string', value: 's2' } }, { scriptUrl: vs.url, seq: 2000000002, timestamp: 1 });
    expect(built.ok).toBe(true);
    // 别的脚本、别的函数：不当作这个解码函数
    expect(fingerprintAtFunctionLocation(vs, { scriptId: '8', ...locOf('function j(') })).toBeNull();
    const other = fingerprintAtFunctionLocation(vs, { scriptId: '9', ...locOf('function run(') });
    expect(other).not.toBe(plan.bindingFingerprint);
    const wrong = buildManualCapture(plan, { success: true, result: { type: 'string', value: other! } }, { success: true, result: { type: 'string', value: 's2' } }, { scriptUrl: vs.url, seq: 2000000003, timestamp: 1 });
    expect(wrong.ok).toBe(false);
  });
});
