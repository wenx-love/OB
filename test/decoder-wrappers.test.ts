// 2026-12-01 用户：「你能自己去真实的网站测试吗」——中国报告大厅（chinabgao）的 home.min.js：真正的解码函数 j 的调用几乎全经过
// 175 个四参数包装函数 function sU(a,b,d,e){return j(a- -0xb8,b);}（obfuscator.io 4.x stringArrayWrappersType: 'function'，可多层：t8 → sY → j）。
// 原来只认字面量直接调用，断点处「没有能证明指向候选解码函数的调用点」。包装函数形状可证明时，按包装函数算出 j 实际收到的实参。
import { describe, it, expect } from 'vitest';
import vm from 'node:vm';
import _traverse, { type NodePath } from '@babel/traverse';
import * as t from '@babel/types';
import { parseCode } from '../src/core/parser.js';
import { resolveWrappedCall } from '../src/core/callee-identity.js';
import { computeCapturePlan } from '../src/core/capture-plan.js';
import { collectDecoderCallSites, planManualCapture, buildManualCapture } from '../src/core/manual-capture-convert.js';
import { validateCaptures, type ValidationScript } from '../src/core/capture-validation.js';
import { dryRunReplacements } from '../src/core/replacement-dryrun.js';

const traverse = ((_traverse as any).default ?? _traverse) as typeof _traverse;
const STRS = Array.from({ length: 30 }, (_, i) => 's' + i);
const SRC = [
  "function i(){var a=" + JSON.stringify(STRS) + ";i=function(){return a;};return i();}",
  'function j(a,b){var c=i();return j=function(d,e){d=d-(0x1*0x10+-0xa);var f=c[d];return f;},j(a,b);}',
  'function sU(a,b,d,e){return j(a- -0x3,b);}',
  'function t8(a,b,d,e){return sU(a-0x2,b,d,e);}',
  'function run(){var x=sU(0x5,0x9,-0x1,0x2);var y=t8(0xa,0x0,0x0,0x0);var z=j(0x8);return [x,y,z];}',
  'function bad1(a){a=a+1;return j(a);}',
  'function bad2(a){return j(a,arguments);}',
  'var r=run();',
].join('\n');
const vs: ValidationScript = { scriptId: '9', source: SRC, url: 'http://t/w.js' };

function callAt(src: string, needle: string): NodePath<t.CallExpression> {
  const ast = parseCode(src) as any;
  const at = src.indexOf(needle);
  let hit: NodePath<t.CallExpression> | null = null;
  traverse(ast, { CallExpression(p) { if (p.node.start === at) hit = p; } });
  return hit!;
}
function fnOf(src: string, call: NodePath<t.CallExpression>): NodePath<t.Function> {
  let fn: any = null;
  call.findParent((p) => p.isProgram())!.traverse({ FunctionDeclaration(p) { if (p.node.id?.name === 'j') fn = p; } });
  return fn;
}

describe('包装函数调用：按包装函数算出解码函数实际收到的实参', () => {
  it('一层与两层包装：实参算对，与在 V8 里运行原文的结果一致', () => {
    const c1 = callAt(SRC, 'sU(0x5');
    const w1 = resolveWrappedCall(c1, fnOf(SRC, c1));
    expect(w1).toMatchObject({ ok: true, args: [8, 9], chain: ['sU', 'j'] });
    const c2 = callAt(SRC, 't8(0xa');
    const w2 = resolveWrappedCall(c2, fnOf(SRC, c2));
    expect(w2).toMatchObject({ ok: true, args: [11, 0], chain: ['t8', 'sU', 'j'] });
    const ran = vm.runInNewContext(SRC + '\n;r');
    expect(ran).toEqual(['s2', 's5', 's2']);
  });

  it('包装函数改写参数、读 arguments、被重新赋值：不当作包装函数', () => {
    expect(resolveWrappedCall(callAt(SRC + '\nbad1(1);', 'bad1(1)'), fnOf(SRC, callAt(SRC + '\nbad1(1);', 'bad1(1)')))).toMatchObject({ ok: false });
    expect(resolveWrappedCall(callAt(SRC + '\nbad2(1);', 'bad2(1)'), fnOf(SRC, callAt(SRC + '\nbad2(1);', 'bad2(1)')))).toMatchObject({ ok: false });
    const re = SRC + '\nsU=function(a){return "x";};sU(1,2,3,4);';
    expect(resolveWrappedCall(callAt(re, 'sU(1,2'), fnOf(re, callAt(re, 'sU(1,2')))).toMatchObject({ ok: false });
  });

  it('收集调用点：经包装函数的调用也列出来；求值计划用根名字和算出的实参', () => {
    const entry = computeCapturePlan(SRC, SRC.indexOf('function j(')).entry!;
    const sites = collectDecoderCallSites(vs, entry);
    expect(sites.map((s) => s.callText)).toEqual(['sU(0x5,0x9,-0x1,0x2)', 't8(0xa,0x0,0x0,0x0)', 'j(0x8)']);
    expect(sites.map((s) => s.via)).toEqual(['wrapper', 'wrapper', 'direct']);
    const plan = planManualCapture(vs, entry, 'j', sites[0].call);
    expect(plan).toMatchObject({ ok: true, expression: 'j(8, 9)', via: 'wrapper', callText: 'sU(0x5,0x9,-0x1,0x2)' });
  });

  it('验证与预检：经包装函数的记录按算出的实参核对，通过后可按位置替换；实参对不上就拒绝', async () => {
    const entry = computeCapturePlan(SRC, SRC.indexOf('function j(')).entry!;
    const site = collectDecoderCallSites(vs, entry)[0];
    const plan = planManualCapture(vs, entry, 'j', site.call);
    if (!plan.ok) throw new Error(plan.message);
    const ok = buildManualCapture(plan, { success: true, result: { type: 'string', value: plan.bindingFingerprint } }, { success: true, result: { type: 'string', value: 's2' } }, { scriptUrl: vs.url, seq: 2000000001, timestamp: 1 });
    if (!ok.ok) throw new Error(ok.message);
    const rep = validateCaptures([{ ...ok.capture, manualSource: 'sandbox' }], [vs]);
    expect(rep.groups[0].status).toBe('verified');
    const dry = await dryRunReplacements(rep, [vs]);
    expect(dry.candidates.map((c) => c.callText)).toEqual(['sU(0x5,0x9,-0x1,0x2)']);
    expect(dry.candidates[0].replacement).toBe('"s2"');
    // 记录里的实参与包装函数算出的不同：预检拒绝
    const wrong = { ...ok.capture, manualSource: 'sandbox' as const, arguments: [{ type: 'number', value: 7 }, { type: 'number', value: 9 }] as any, key: ok.capture.key + '|w' };
    const rep2 = validateCaptures([wrong], [vs]);
    const dry2 = await dryRunReplacements(rep2, [vs]);
    expect(dry2.candidates).toEqual([]);
  });
});
