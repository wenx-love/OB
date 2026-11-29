// X 行独立复核：Phase 5 变量语义命名的相似反例。
//
// Run: npx vitest run test/semantic-names-review.test.ts
//
// 每个用例都用 node:vm 执行原文和右栏生成代码，核对行为不变。
import { describe, it, expect } from 'vitest';
import vm from 'node:vm';
import { parseCode } from '../src/core/parser.js';
import { buildRestoredView } from '../src/core/restored-view.js';
import type { ValidationScript } from '../src/core/capture-validation.js';
import { resolvePauseBindings, matchPauseValues, planSemanticNames, extractWireFields, requestLabel, type PauseValue, type WireRequestLike, type SemanticPlanItem } from '../src/core/semantic-names.js';

const NL = String.fromCharCode(10);
const src = (...lines: string[]): string => lines.join(NL);
const LONG_A = 'a3f9c2e17b5d40c8a3f9c2e17b5d40c8';
const LONG_B = 'b4e0d3f28c6e51d9b4e0d3f28c6e51d9';
const LONG_C = 'c5f1e4097d7f62eac5f1e4097d7f62ea';

const script = (source: string): ValidationScript => ({ scriptId: 'semantic-review', url: 'https://semantic.test/s.js', source, startLine: 0, startColumn: 0 });

function locate(source: string, needle: string): { lineNumber: number; columnNumber: number } {
  const index = source.indexOf(needle);
  const before = source.slice(0, index).split(NL);
  return { lineNumber: before.length - 1, columnNumber: before[before.length - 1].length };
}

function pauseValue(scope: string, name: string, value: string): PauseValue {
  return { scope, name, value };
}

function req(body: unknown, headers?: { name: string; value: string }[]): WireRequestLike {
  return {
    method: 'POST',
    url: 'https://semantic.test/api/GetPageList?from=list',
    headers: headers ?? [],
    postData: { mimeType: 'application/json', text: JSON.stringify(body) },
  };
}

function plan(source: string, pos: { lineNumber: number; columnNumber: number }, values: PauseValue[], requests: WireRequestLike[], pauseId = 1): SemanticPlanItem[] {
  const ast = parseCode(source) as any;
  const resolved = resolvePauseBindings(ast, pos, values);
  const evidence = requests.flatMap((r, i) => matchPauseValues(pauseId + i, resolved, requestLabel(r), extractWireFields(r)));
  return planSemanticNames(evidence);
}

function run(code: string): unknown {
  const ctx: any = {};
  vm.createContext(ctx);
  vm.runInContext(code, ctx);
  return ctx.out;
}

async function view(source: string, planItems: SemanticPlanItem[]) {
  const v = await buildRestoredView(script(source), null, { semanticPlan: planItems });
  return { view: v, same: run(v.code) === run(source) };
}

describe('X 相似反例', () => {
  it('同一变量在两次断点分别等于 Sign 和 Content：冲突，不改名，执行不变', async () => {
    const code = src(
      'function f(_0xv) {',
      '  var _0xv2 = _0xv;',
      '  return _0xv2;',
      '}',
      'var out = f("a3f9c2e17b5d40c8a3f9c2e17b5d40c8");',
    );
    const p = plan(code, locate(code, 'return _0xv2;'), [pauseValue('local', '_0xv', LONG_A)], [req({ Sign: LONG_A })]);
    const p2 = plan(code, locate(code, 'return _0xv2;'), [pauseValue('local', '_0xv', LONG_B)], [req({ Content: LONG_B })], 2);
    const merged = planSemanticNames([
      ...matchPauseValues(1, resolvePauseBindings(parseCode(code) as any, locate(code, 'return _0xv2;'), [pauseValue('local', '_0xv', LONG_A)]), requestLabel(req({ Sign: LONG_A })), extractWireFields(req({ Sign: LONG_A }))),
      ...matchPauseValues(2, resolvePauseBindings(parseCode(code) as any, locate(code, 'return _0xv2;'), [pauseValue('local', '_0xv', LONG_B)]), requestLabel(req({ Content: LONG_B })), extractWireFields(req({ Content: LONG_B }))),
    ]);
    expect(merged.find((x) => x.original === '_0xv')?.status).toBe('conflict');
    const r = await view(code, merged);
    expect(r.view.code).toContain('_0xv');
    expect(r.same).toBe(true);
    expect(p.length + p2.length).toBeGreaterThan(0);
  });

  it('let 循环的块作用域同名变量：绑定到循环变量而不是外层 let，执行不变', async () => {
    const code = src(
      'function f() {',
      '  let _0xv = "outer-value-1111";',
      '  for (let _0xv of ["inner-value-2222"]) {',
      '    return _0xv;',
      '  }',
      '}',
      'var out = f();',
    );
    const pos = locate(code, 'return _0xv;');
    const p = plan(code, pos, [pauseValue('block', '_0xv', 'inner-value-2222')], [req({ Sign: 'inner-value-2222' })]);
    expect(p.find((x) => x.original === '_0xv')?.status).toBe('named');
    const r = await view(code, p);
    expect(r.view.code).toContain('let sign');
    expect(r.same).toBe(true);
  });

  it('catch 参数：按 catch 作用域解析，执行不变', async () => {
    const code = src(
      'function f() {',
      '  try { throw "catch-value-3333"; }',
      '  catch (_0xv) {',
      '    return _0xv;',
      '  }',
      '}',
      'var out = f();',
    );
    const p = plan(code, locate(code, 'return _0xv;'), [pauseValue('catch', '_0xv', 'catch-value-3333')], [req({ Sign: 'catch-value-3333' })]);
    expect(p.find((x) => x.original === '_0xv')?.status).toBe('named');
    const r = await view(code, p);
    expect(r.same).toBe(true);
  });

  it('V8 优化掉闭包变量（CDP 没有该值）：不凭源码猜测命名，执行不变', async () => {
    const code = src(
      'function outer() {',
      '  var _0xkey = "closure-value-4444";',
      '  return function inner() { return _0xkey; };',
      '}',
      'var fn = outer();',
      'var out = fn();',
    );
    // 模拟 V8 在优化帧里只给出局部/参数，不给出闭包变量。
    const p = plan(code, locate(code, 'return _0xkey;'), [], [req({ Sign: 'closure-value-4444' })]);
    expect(p).toEqual([]);
    const r = await view(code, p);
    expect(r.view.code).not.toContain('阅读名');
    expect(r.same).toBe(true);
  });

  it('具名函数表达式与同名参数：解析到参数而不是函数名，执行不变', async () => {
    const code = src(
      'var fn = function _0xv(_0xv) {',
      '  return _0xv;',
      '};',
      'var out = fn("function-param-5555");',
    );
    const p = plan(code, locate(code, 'return _0xv;'), [pauseValue('local', '_0xv', 'function-param-5555')], [req({ Sign: 'function-param-5555' })]);
    expect(p.find((x) => x.original === '_0xv')?.status).toBe('named');
    const r = await view(code, p);
    // 参数改名为 sign；函数表达式自己的名字 _0xv 不应被当成参数一起改。
    expect(r.view.code).toContain('function _0xv(sign');
    expect(r.same).toBe(true);
  });

  it('同一请求头大小写不同且值不同：不能把同名头的另一个值当成同一字段', async () => {
    const fields = extractWireFields({
      method: 'POST',
      url: 'https://semantic.test/a',
      headers: [
        { name: 'X-Sign', value: LONG_A },
        { name: 'x-sign', value: LONG_B },
      ],
    });
    expect(fields.filter((f) => f.where === 'header')).toHaveLength(2);
    const code = src('function f(_0xv) { return _0xv; }', 'var out = f("' + LONG_A + '");');
    const ast = parseCode(code) as any;
    const resolved = resolvePauseBindings(ast, locate(code, 'return _0xv;'), [pauseValue('local', '_0xv', LONG_A)]);
    const plan = planSemanticNames(matchPauseValues(1, resolved, 'POST /a', fields));
    expect((await view(code, plan)).same).toBe(true);
    expect(plan.find((p) => p.original === '_0xv')?.status).not.toBe('named');
  });

  it('JSON 正文是数组：字段路径保留数组下标，执行不变', async () => {
    const code = src(
      'function f(_0xv) { return _0xv; }',
      'var out = f("' + LONG_A + '");',
    );
    const p = plan(code, locate(code, 'return _0xv;'), [pauseValue('local', '_0xv', LONG_A)], [req([{ Sign: LONG_A }, { Sign: LONG_B }])]);
    expect(p.find((x) => x.original === '_0xv')?.status).toBe('named');
    const r = await view(code, p);
    expect(r.same).toBe(true);
  });

  it('JSON 嵌套里同名字段等于同一个值：两个不同路径仍不能只按字段名合并', async () => {
    // 同一个值同时出现在 data.Sign 和 meta.Sign；这是两个不同路径的字段，
    // 不能因为最后一段都叫 Sign 就挑一个作为阅读名。
    const body = { data: { Sign: LONG_A }, meta: { Sign: LONG_A } };
    const code = src('function f(_0xv) { return _0xv; }', 'var out = f("' + LONG_A + '");');
    const ast = parseCode(code) as any;
    const pos = locate(code, 'return _0xv;');
    const resolved = resolvePauseBindings(ast, pos, [pauseValue('local', '_0xv', LONG_A)]);
    const fields = extractWireFields({ method: 'POST', url: 'https://semantic.test/a', postData: { mimeType: 'application/json', text: JSON.stringify(body) } });
    const plan = planSemanticNames(matchPauseValues(1, resolved, 'POST /a', fields));
    expect((await view(code, plan)).same).toBe(true);
    expect(plan.find((p) => p.original === '_0xv')?.status).not.toBe('named');
  });
});
