// 2026-12-01 用户：jianyu360「还是不行」。截图：沙箱预解码没有运行（l）：解码函数依赖的代码引用了页面环境：Math.random；
// 暂停所在的函数里 0 个调用点。按 web-protocol-recovery Skill（obfuscation-guide「String-table recovery」、string_table_recover.js）改：
//  ① 切出的代码逐字运行（只插循环计数保护）：obfuscator.io 的 self-defending 用 toString() 检查函数原文格式，重排格式会掉进死循环；
//  ② 旋转数组的立即执行函数写在（会提升的）函数声明之前也要切进来；
//  ③ 沙箱里 Math.random 一调用就抛错（不再按出现过就拒绝）；
//  ④ 页面里读不到解码值时的信任来源：正序倒序两个全新实例算出的值相同 + 字符串数组摘要与页面相同；
//  ⑤ ES module 顶层、经典脚本顶层 const 的别名可以证明（经典脚本顶层 var、let 仍拒绝）。
import { describe, it, expect } from 'vitest';
import vm from 'node:vm';
import _traverse, { type NodePath } from '@babel/traverse';
import * as t from '@babel/types';
import { planSandboxProgram, buildSandboxEval, buildSandboxCheck, instrumentLoops, STATE_DIGEST_FN, stateDigestExpression } from '../src/core/sandbox-decode.js';
import { parseCode } from '../src/core/parser.js';
import { resolveCalleeIdentity } from '../src/core/callee-identity.js';

const traverse = ((_traverse as any).default ?? _traverse) as typeof _traverse;
const run = (code: string): any => JSON.parse(vm.runInContext(code, vm.createContext({}), { timeout: 20000 }) as string);
const STRS = Array.from({ length: 20 }, (_, i) => 'v' + i);
const ARR_FN = 'function arr(){var a=' + JSON.stringify(STRS) + ';arr=function(){return a};return arr();}';
/** 与 obfuscator.io 相同思路的自检：函数原文是紧凑写法才通过，否则进死循环（循环里用 Math.random） */
const DEC_SELF_DEFENDING = 'function dec(i){var A=arr();var S=function(){this.f=function(){return"newState"};this.r="\\\\w+ *\\\\(\\\\) *{\\\\w+ *[\'|\\"].+[\'|\\"];? *}"};S.prototype.c=function(){return new RegExp(this.r).test(this.f.toString())};if(!new S().c()){for(var k=[1];;)k.push(Math.round(Math.random()))}return A[i];}';

describe('① 逐字运行：self-defending 的格式自检照常通过', () => {
  it('插循环保护只在循环体开头加字，其余原文一个字符不变', () => {
    const code = 'function f(){return"newState"};for(;;)x++;while(a){b()}';
    const out = instrumentLoops(code);
    expect(out).toContain('function f(){return"newState"}');
    expect(out).toContain('for(;;){if(++__ob_guard>');
    expect(out).toContain('x++;}');
    expect(out).toContain('while(a){if(++__ob_guard>');
    // 去掉插入的保护：除了没有花括号的循环体补了一对花括号，就是原文
    const stripped = out.replace('var __ob_guard = 0;\n', '').split(/if\(\+\+__ob_guard>\d+\)throw new Error\("__ob_sandbox_loop_limit"\);/).join('');
    expect(stripped).toBe('function f(){return"newState"};for(;;){x++;}while(a){b()}');
  });

  it('紧凑写法的自检函数在沙箱里通过，值正确（原来经 Babel 重新生成后格式变了，会掉进死循环）', () => {
    const code = ARR_FN + '\n' + DEC_SELF_DEFENDING + '\nfunction run(){return dec(3);}';
    const p = planSandboxProgram(code, 'dec');
    expect(p.ok).toBe(true);
    if (!p.ok) return;
    expect(p.program).toContain('this.f=function(){return"newState"}');
    expect(run(buildSandboxEval(p, ['dec(3)', 'dec(19)']))).toEqual(['v3', 'v19']);
  });
});

describe('② 旋转写在函数声明之前（声明会提升）', () => {
  const code = [
    'window.cfg = 1;',
    "(function(f,t){var a=f();for(;;){try{if(dec(0)===t)break;a.push(a.shift())}catch(e){a.push(a.shift())}}})(arr,'v5');",
    'const p = function(){ return document.title; };',
    ARR_FN,
    'function dec(i){var a=arr();return a[i];}',
    'function run(){ return dec(1); }',
  ].join('\n');

  it('旋转语句切进沙箱，页面配置与业务语句不切；值是旋转后的', () => {
    const p = planSandboxProgram(code, 'dec');
    expect(p.ok).toBe(true);
    if (!p.ok) return;
    expect(p.statements.map((s) => s.kind)).toEqual(['ExpressionStatement', 'FunctionDeclaration', 'FunctionDeclaration']);
    expect(p.program).not.toContain('window.cfg');
    expect(p.program).not.toContain('document');
    expect(run(buildSandboxEval(p, ['dec(0)', 'dec(1)']))).toEqual(['v5', 'v6']);
  });

  it('字符串数组：stateExpr 是 arr()；正序倒序一致，摘要等于旋转后数组的摘要', () => {
    const p = planSandboxProgram(code, 'dec');
    if (!p.ok) throw new Error(p.message);
    expect(p.stateExpr).toBe('arr()');
    const r = run(buildSandboxCheck(p, ['dec(0)', 'dec(1)', 'dec(19)']));
    expect(r.values).toEqual(['v5', 'v6', 'v4']);
    expect(r.orderDependent).toBe(0);
    const rotated = [...STRS.slice(5), ...STRS.slice(0, 5)];
    const pageDigest = vm.runInContext('(' + STATE_DIGEST_FN + ')(' + JSON.stringify(rotated) + ')', vm.createContext({}));
    expect(r.state).toBe(pageDigest);
    // 少旋转一格：摘要不同
    const off = [...STRS.slice(4), ...STRS.slice(0, 4)];
    expect(vm.runInContext('(' + STATE_DIGEST_FN + ')(' + JSON.stringify(off) + ')', vm.createContext({}))).not.toBe(r.state);
    // 页面里求值用的表达式只读数组
    expect(stateDigestExpression('arr()')).toBe('(' + STATE_DIGEST_FN + ')(arr())');
  });
});

describe('④ 有内部状态的解码函数：正序倒序算出的值不同，作废并计数', () => {
  it('每调用一次计数加一、值随次数变：orderDependent > 0，对应的值为 null', () => {
    const code = ARR_FN + '\nvar n = 0;\nfunction dec(i){ n++; return arr()[i] + (n > 1 ? "!" : ""); }';
    const p = planSandboxProgram(code, 'dec');
    expect(p.ok).toBe(true);
    if (!p.ok) return;
    const r = run(buildSandboxCheck(p, ['dec(0)', 'dec(1)', 'dec(2)']));
    expect(r.orderDependent).toBeGreaterThan(0);
    expect(r.values.filter((v: unknown) => v === null).length).toBe(r.orderDependent);
  });
});

describe('ES module：严格模式、顶层 this 是 undefined', () => {
  it('源码是 module 时沙箱按严格模式、this 为 undefined 运行', () => {
    const code = 'export const x = 1;\n' + ARR_FN + '\nfunction dec(i){ return arr()[i] + (this === undefined ? "" : "?"); }';
    const p = planSandboxProgram(code, 'dec');
    expect(p).toMatchObject({ ok: true, module: true, strict: true });
    if (!p.ok) return;
    expect(run(buildSandboxEval(p, ['dec(2)']))).toEqual(['v2']);
  });
});

describe('⑤ 顶层别名', () => {
  const callIn = (src: string, calleeName: string): { call: NodePath<t.CallExpression>; fn: NodePath<t.Function> } => {
    const ast = parseCode(src) as any;
    let call: NodePath<t.CallExpression> | null = null;
    let fn: NodePath<t.Function> | null = null;
    traverse(ast, {
      FunctionDeclaration(p) { if (p.node.id?.name === 'dec') fn = p as any; },
      CallExpression(p) { if (t.isIdentifier(p.node.callee, { name: calleeName }) && !call) call = p; },
    });
    return { call: call!, fn: fn! };
  };
  const DEC = 'function dec(i){ return ["a","b"][i]; }';

  it('ES module 顶层 const / let 别名：可以证明（模块私有）', () => {
    for (const kind of ['const', 'let']) {
      const { call, fn } = callIn('export {};\n' + DEC + '\n' + kind + ' D = dec;\nfunction run(){ const x = D; return x(1); }', 'x');
      expect(resolveCalleeIdentity(call, fn)).toMatchObject({ ok: true, chain: ['x', 'D', 'dec'] });
    }
  });

  it('经典脚本顶层 const：可以证明；顶层 var、let：拒绝（别的脚本能改写）', () => {
    const ok = callIn(DEC + '\nconst D = dec;\nfunction run(){ const x = D; return x(1); }', 'x');
    expect(resolveCalleeIdentity(ok.call, ok.fn)).toMatchObject({ ok: true });
    for (const kind of ['var', 'let']) {
      const bad = callIn(DEC + '\n' + kind + ' D = dec;\nfunction run(){ const x = D; return x(1); }', 'x');
      expect(resolveCalleeIdentity(bad.call, bad.fn)).toMatchObject({ ok: false, code: 'callee-alias-global' });
    }
  });

  it('模块里的顶层别名被重新赋值：照样拒绝', () => {
    const { call, fn } = callIn('export {};\n' + DEC + '\nlet D = dec;\nD = function(){ return "z"; };\nfunction run(){ const x = D; return x(1); }', 'x');
    expect(resolveCalleeIdentity(call, fn)).toMatchObject({ ok: false, code: 'callee-alias-reassigned' });
  });
});
