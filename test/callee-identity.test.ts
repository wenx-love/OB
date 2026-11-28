import { describe, it, expect } from 'vitest';
import _traverse, { type NodePath } from '@babel/traverse';
import * as t from '@babel/types';
import { parseCode } from '../src/core/parser.js';
import { resolveCalleeIdentity, isSelfReplacingWrapper } from '../src/core/callee-identity.js';
import { validateCaptures } from '../src/core/capture-validation.js';
import { dryRunReplacements, type DryRunResult } from '../src/core/replacement-dryrun.js';
import { drive } from './helpers/capture-driver.js';

const traverse = ((_traverse as any).default ?? _traverse) as typeof _traverse;

// 第 3 步 I2：调用点的被调用者身份（src/core/callee-identity.ts）。
// 运行时部分（这次调用从该位置进入了被捕获的函数）来自真实 CaptureEngine + node:vm（helpers/capture-driver.ts）；
// 静态部分要证明该位置在任何一次执行中都只能指向被捕获的函数。
// 自替换包装（jsjiami v7 的 _0x374d 形状）无法用 capture-driver 包装函数表达式，按 AST 单元测试，运行时部分见 scripts/p47-qcc-offline-capture.mts。

const ARR = `var _arr = ['alpha', 'beta', 'gamma', 'delta', 'epsilon'];`;
const src = (...lines: string[]): string => lines.join('\n');
const DEC = ['function dec(i) {', '  return _arr[i];', '}'];

async function dry(source: string, wrap: string[] = ['dec']) {
  const d = await drive(source, { wrap } as any);
  const report = validateCaptures(d.captures, [d.script]);
  const result = await dryRunReplacements(report, [d.script]);
  return { report, result };
}
const codes = (r: DryRunResult): string[] => r.rejections.flatMap((x) => x.reasons.map((y) => y.code));
/** 每个被观测的调用点各拒绝一次：断言拒绝原因全部是 code，且数目等于调用点数 */
const rejectedAs = (r: DryRunResult, code: string, n: number) => { expect(r.candidates).toEqual([]); expect(codes(r)).toEqual(Array(n).fill(code)); };

describe('别名链：运行时进入被捕获的函数 + 静态证明只能指向它', () => {
  it('两层局部别名都未改写：进入候选，注明链路', async () => {
    const SRC = src(ARR, ...DEC, 'function run() {', '  var a = dec;', '  var b = a;', '  b(2);', '  b(2);', '}');
    const { result } = await dry(SRC);
    expect(result.rejections).toEqual([]);
    expect(result.candidates.map((c) => [c.callText, c.replacement])).toEqual([['b(2)', '"gamma"'], ['b(2)', '"gamma"']]);
    expect(result.candidates[0].notes.find((n) => n.code === 'callee-alias')?.message).toContain('b → a → dec');
  });

  it('外层函数的别名被内层闭包使用：进入候选', async () => {
    const SRC = src(ARR, ...DEC, 'function run() {', '  var a = dec;', '  function inner() { return a(3); }', '  inner();', '  inner();', '}');
    const { result } = await dry(SRC);
    expect(result.candidates.map((c) => c.replacement)).toEqual(['"delta"']);
  });

  // capture-driver 在脚本加载后才包装 dec，顶层的 var g = dec 会拿到未包装的函数；因此在入口里给全局变量赋值
  it('反例：全局别名（其他脚本可改写 window 属性）→ 拒绝', async () => {
    const SRC = src(ARR, ...DEC, 'var g;', 'function run() {', '  g = dec;', '  g(1);', '  g(1);', '}');
    const { report, result } = await dry(SRC);
    expect(report.groups[0].status).toBe('verified');
    rejectedAs(result, 'callee-alias-global', 2);
  });

  it('反例：别名在未执行的分支里被改写 → 拒绝（运行时证据只覆盖执行过的那次）', async () => {
    const SRC = src(ARR, ...DEC, 'function other(i) { return "x" + i; }', 'function run(flag) {', '  var a = dec;', '  if (flag) a = other;', '  a(1);', '  a(1);', '}');
    const { result } = await dry(SRC);
    rejectedAs(result, 'callee-alias-reassigned', 2);
  });

  it('反例：别名被重复声明 → 拒绝', async () => {
    const SRC = src(ARR, ...DEC, 'function run() {', '  var a = dec;', '  a(1);', '  a(1);', '  var a = dec;', '}');
    const { result } = await dry(SRC);
    rejectedAs(result, 'callee-alias-reassigned', 2);
  });

  it('反例：别名的根在函数外被改写 → 拒绝', async () => {
    const SRC = src(ARR, ...DEC, 'function run() {', '  var a = dec;', '  a(1);', '  a(1);', '}', 'function later() { dec = function (i) { return "x"; }; }');
    const { result } = await dry(SRC);
    rejectedAs(result, 'binding-reassigned', 2);
  });

  it('反例：别名由函数调用结果初始化（var a = pick()）→ 拒绝', async () => {
    const SRC = src(ARR, ...DEC, 'function pick() { return dec; }', 'function run() {', '  var a = pick();', '  a(1);', '  a(1);', '}');
    const { result } = await dry(SRC);
    rejectedAs(result, 'callee-binding-unresolved', 2);
  });

  it('单次观测：局部别名可进入 verified；全局别名仍是 insufficient', async () => {
    const local = await drive(src(ARR, ...DEC, 'function run() {', '  var a = dec;', '  a(4);', '}'), { wrap: ['dec'] } as any);
    expect(validateCaptures(local.captures, [local.script]).groups[0].status).toBe('verified');
    const global = await drive(src(ARR, ...DEC, 'var a;', 'function run() {', '  a = dec;', '  a(4);', '}'), { wrap: ['dec'] } as any);
    expect(validateCaptures(global.captures, [global.script]).groups[0].status).toBe('insufficient');
  });
});

// ── 自替换包装（AST 单元测试）──

/** 在 code 中找到第 nth 个 callText 调用，以及赋给 R 的函数表达式（被捕获的内层函数） */
function locate(code: string, callText: string, R = 'R', nth = 0) {
  const ast = parseCode(code);
  const calls: NodePath<t.CallExpression>[] = [];
  let fn: NodePath<t.Function> | null = null;
  traverse(ast, {
    CallExpression(p) { if (code.slice(p.node.start!, p.node.end!) === callText) calls.push(p); },
    FunctionExpression(p) { if (p.parentPath.isAssignmentExpression() && t.isIdentifier(p.parentPath.node.left, { name: R })) fn = p as any; },
  });
  if (!calls[nth] || !fn) throw new Error('fixture not found');
  return { call: calls[nth], fn: fn as NodePath<t.Function> };
}

// jsjiami v7 的形状（与 qccqcc 归档脚本的 _0x374d 相同结构，名字简化）
const WRAPPER = (body = 'var arr = getArr();', tail = 'return R = function (i, k) { i = i - 1; return arr[i] + k; }, R(a, b);') =>
  src('function getArr() { return ["x", "y"]; }', `function R(a, b) { ${body} ${tail} }`, 'function biz() {', '  var al = R;', '  var al2 = al;', '  return al2(1, "!") + R(2, "?");', '}');

describe('自替换包装：return R = F, R(原参数)', () => {
  it('别名链与直接调用都解析到被捕获的内层函数', () => {
    const code = WRAPPER();
    const viaAlias = locate(code, 'al2(1, "!")');
    expect(resolveCalleeIdentity(viaAlias.call, viaAlias.fn)).toEqual({ ok: true, via: 'alias+self-replacing', chain: ['al2', 'al', 'R'] });
    const direct = locate(code, 'R(2, "?")');
    expect(resolveCalleeIdentity(direct.call, direct.fn)).toEqual({ ok: true, via: 'self-replacing', chain: ['R'] });
  });

  it('反例：委托前改写了形参（a = a + 1）→ 不是自替换包装', () => {
    const { call, fn } = locate(WRAPPER('var arr = getArr(); a = a + 1;'), 'al2(1, "!")');
    expect(resolveCalleeIdentity(call, fn).ok).toBe(false);
  });

  it('反例：委托时参数顺序不同（R(b, a)）→ 不是自替换包装', () => {
    const { call, fn } = locate(WRAPPER(undefined, 'return R = function (i, k) { return k; }, R(b, a);'), 'al2(1, "!")');
    expect(resolveCalleeIdentity(call, fn).ok).toBe(false);
  });

  it('反例：委托时少传参数 → 不是自替换包装', () => {
    const { call, fn } = locate(WRAPPER(undefined, 'return R = function (i, k) { return i; }, R(a);'), 'al2(1, "!")');
    expect(resolveCalleeIdentity(call, fn).ok).toBe(false);
  });

  it('反例：R 在别处还有一次赋值 → 不是自替换包装', () => {
    const code = WRAPPER() + '\nfunction swap() { R = function () { return "evil"; }; }';
    const { call, fn } = locate(code, 'al2(1, "!")');
    const r = resolveCalleeIdentity(call, fn);
    expect(r.ok).toBe(false);
  });

  it('反例：赋给 R 的函数表达式不是最后一条 return 的委托（先赋值、后面再做别的）→ 不是自替换包装', () => {
    const { call, fn } = locate(WRAPPER(undefined, 'R = function (i, k) { return i; }; return "other";'), 'al2(1, "!")');
    expect(resolveCalleeIdentity(call, fn).ok).toBe(false);
  });

  it('qccqcc 归档脚本：_0x374d 的外层是内层的自替换包装', async () => {
    const { readFileSync } = await import('node:fs');
    const code = readFileSync('test/fixtures/real-ob-sites/l1-qccqcc-hangzhou/run-20261110T1458Z/script.js', 'utf8');
    const ast = parseCode(code);
    let ok: boolean | null = null;
    traverse(ast, {
      FunctionExpression(p) {
        if (ok !== null || p.node.start !== 338) return;
        ok = isSelfReplacingWrapper(p.scope.parent!.getBinding('_0x374d')!, p as any);
      },
    });
    expect(ok).toBe(true);
  });
});

// ── 2026-11-28 K 行复核之后的补充（with/eval/arguments 的反例见 test/callee-identity-review.test.ts，作者 DeepSeek）──

/** 被捕获的是函数声明 fnName，调用点是第一个 callText */
function locateDecl(code: string, callText: string, fnName = 'dec') {
  const ast = parseCode(code);
  let fn: NodePath<t.Function> | null = null;
  let call: NodePath<t.CallExpression> | null = null;
  traverse(ast, {
    FunctionDeclaration(p) { if (!fn && p.node.id?.name === fnName) fn = p as any; },
    CallExpression(p) { if (!call && code.slice(p.node.start!, p.node.end!) === callText) call = p; },
  });
  if (!fn || !call) throw new Error('fixture not found: ' + callText);
  return { fn: fn as NodePath<t.Function>, call: call as NodePath<t.CallExpression> };
}
const idOf = (code: string, callText: string) => { const { call, fn } = locateDecl(code, callText); return resolveCalleeIdentity(call, fn); };
const DEC1 = 'function dec(i) { return ["alpha", "beta"][i]; }';

describe('动态作用域：块级函数声明、eval 的可读与不可读', () => {
  it('反例：同一函数里的块级函数声明与别名同名（宽松模式执行到块时会改写 var a）→ 拒绝', async () => {
    expect(idOf(`${DEC1}\nfunction run() { var a = dec; { function a(i) { return "x"; } } a(1); }`, 'a(1)')).toMatchObject({ ok: false, code: 'callee-alias-reassigned' });
    // 运行时只走了不进入块的分支，调用确实进入 dec；仍须拒绝
    const { result } = await dry(src(ARR, ...DEC, 'function run(flag) {', '  var a = dec;', '  if (flag) { function a(i) { return "x"; } }', '  a(1);', '  a(1);', '}'));
    rejectedAs(result, 'callee-alias-reassigned', 2);
  });

  it('反例：顶层块里还有同名的 function dec → 拒绝', () => {
    expect(idOf(`${DEC1}\nif (typeof flag !== "undefined") { function dec(i) { return "x"; } }\nfunction run() { dec(1); }`, 'dec(1)')).toMatchObject({ ok: false, code: 'binding-reassigned' });
  });

  it('jsjiami 写法：字面量 eval 只声明别的名字 → 别名仍可接受', () => {
    expect(idOf(`${DEC1}\nfunction run() { var a = dec; eval("var tmp = a; tmp(0);"); a(1); }`, 'a(1)')).toEqual({ ok: true, via: 'alias', chain: ['a', 'dec'] });
  });

  it('反例：嵌套闭包里有内容无法读取的 eval，能看见局部别名 → 拒绝', () => {
    expect(idOf(`${DEC1}\nfunction run(s) { var a = dec; function h() { eval(s); } h(); a(1); }`, 'a(1)')).toMatchObject({ ok: false, code: 'callee-dynamic-scope' });
  });

  it('反例：包住调用点的函数里有内容无法读取的 eval（可声明同名局部变量遮蔽全局 dec）→ 拒绝', () => {
    expect(idOf(`${DEC1}\nfunction run(s) { eval(s); dec(1); }`, 'dec(1)')).toMatchObject({ ok: false, code: 'callee-dynamic-scope' });
  });

  it('已知局限：内容无法读取的 eval 在别的函数里，全局根绑定仍按 I2 之前的直接调用规则接受', () => {
    expect(idOf(`${DEC1}\nfunction other(s) { return eval(s); }\nfunction run() { dec(1); }`, 'dec(1)')).toEqual({ ok: true, via: 'direct', chain: ['dec'] });
  });

  it('反例：字面量 eval 在顶层改写全局 dec → 拒绝', () => {
    expect(idOf(`${DEC1}\nfunction run() { dec(1); }\neval("dec = function () { return 'x'; }");`, 'dec(1)')).toMatchObject({ ok: false, code: 'callee-dynamic-scope' });
  });
});

describe('调用的值必须是返回值；包装在委托前不能有可观察的作用', () => {
  it('反例：被捕获的函数是 async 或生成器 → 拒绝', () => {
    expect(idOf('async function dec(i) { return "a"; }\nfunction run() { dec(1); }', 'dec(1)')).toMatchObject({ ok: false, code: 'callee-async-or-generator' });
    expect(idOf('function* dec(i) { return "a"; }\nfunction run() { dec(1); }', 'dec(1)')).toMatchObject({ ok: false, code: 'callee-async-or-generator' });
  });

  it('反例：async 的自替换包装（经它调用得到 Promise）→ 拒绝', () => {
    const code = WRAPPER().replace('function R(a, b)', 'async function R(a, b)');
    const { call, fn } = locate(code, 'al2(1, "!")');
    expect(resolveCalleeIdentity(call, fn)).toMatchObject({ ok: false, code: 'callee-wrapper-unsafe' });
  });

  it('反例：委托前调用的辅助函数写全局 → 拒绝；只读字面量的辅助函数 → 接受', () => {
    const code = WRAPPER().replace('function getArr() { return ["x", "y"]; }', 'function getArr() { window.seen = 1; return ["x", "y"]; }');
    const bad = locate(code, 'al2(1, "!")');
    const r = resolveCalleeIdentity(bad.call, bad.fn);
    expect(r).toMatchObject({ ok: false, code: 'callee-wrapper-unsafe' });
    expect((r as any).message).toContain('getArr');
    const good = locate(WRAPPER(), 'al2(1, "!")');
    expect(resolveCalleeIdentity(good.call, good.fn).ok).toBe(true);
  });

  it('反例：委托前的初值读取外部变量（不是字面量或函数调用）→ 拒绝', () => {
    const { call, fn } = locate(WRAPPER('var arr = getArr(); var seen = window.flag;'), 'al2(1, "!")');
    expect(resolveCalleeIdentity(call, fn)).toMatchObject({ ok: false, code: 'callee-wrapper-unsafe' });
  });
});
