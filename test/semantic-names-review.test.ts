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
import { resolvePauseBindings, matchPauseValues, planSemanticNames, extractWireFields, requestLabel, structuralNamesAt, pausedFunctionRange, type PauseValue, type WireRequestLike, type SemanticPlanItem } from '../src/core/semantic-names.js';
import { ManualCapture } from '../src/extension/debugger/manual-capture.js';

const NL = String.fromCharCode(10);
const src = (...lines: string[]): string => lines.join(NL);
const LONG_A = 'a3f9c2e17b5d40c8a3f9c2e17b5d40c8';
const LONG_B = 'b4e0d3f28c6e51d9b4e0d3f28c6e51d9';
const LONG_C = 'c5f1e4097d7f62eac5f1e4097d7f62ea';

const script = (source: string): ValidationScript => ({ scriptId: 'semantic-review', url: 'https://semantic.test/s.js', source, startLine: 0, startColumn: 0 });

function locate(source: string, needle: string, nth = 0): { lineNumber: number; columnNumber: number } {
  let index = -1;
  for (let i = 0; i <= nth; i++) index = source.indexOf(needle, index + 1);
  if (index < 0) throw new Error('locate not found: ' + needle);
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

describe('X 第二轮反例：结构推测、对象字段与行尾值', () => {
  it('同一变量在别的函数里作为不同字段的值：不按结构改名', async () => {
    const code = src(
      'function outer(_0xv) {',
      '  function nested() { return { Token: _0xv }; }',
      '  var o = { Sign: _0xv };',
      '  return { o: o, n: nested() };',
      '}',
      'var out = JSON.stringify(outer("field-value-aaaa"));',
    );
    const pos = locate(code, 'return { o: o, n: nested() };');
    const st = structuralNamesAt(parseCode(code) as any, pos);
    expect(st).toEqual([]);
    const p = planSemanticNames([], st);
    const r = await view(code, p);
    expect(r.view.semanticRenames).toEqual([]);
    expect(r.same).toBe(true);
  });

  it('对象键是动态计算属性或数字：不按对象字段改名', async () => {
    const sources = [
      src(
        'function f(k) {',
        '  var _0xv = "computed-value-aaaa";',
        '  var o = { [k]: _0xv };',
        '  return JSON.stringify(o);',
        '}',
        'var out = f("Sign");',
      ),
      src(
        'function f() {',
        '  var _0xv = "numeric-value-bbbb";',
        '  var o = { 123: _0xv };',
        '  return JSON.stringify(o);',
        '}',
        'var out = f();',
      ),
    ];
    for (const code of sources) {
      const pos = locate(code, 'return JSON.stringify(o);');
      const st = structuralNamesAt(parseCode(code) as any, pos);
      expect(st).toEqual([]);
      expect((await view(code, planSemanticNames([], st))).same).toBe(true);
    }
  });

  it('解构声明/赋值的目标不是对象字段值：不按结构改名', async () => {
    const sources = [
      src(
        'function f(src) {',
        '  var { Sign: _0xv } = src;',
        '  return _0xv;',
        '}',
        'var out = f({ Sign: "destruct-decl-aaaa" });',
      ),
      src(
        'function f(src) {',
        '  var _0xv;',
        '  ({ Sign: _0xv } = src);',
        '  return _0xv;',
        '}',
        'var out = f({ Sign: "destruct-assign-bbbb" });',
      ),
    ];
    for (const code of sources) {
      const pos = locate(code, 'return _0xv;');
      const st = structuralNamesAt(parseCode(code) as any, pos);
      expect(st).toEqual([]);
      expect((await view(code, planSemanticNames([], st))).same).toBe(true);
    }
  });

  it('对象字段与正文只有部分相等：不认成 requestBody；正文多字段时仍可认', async () => {
    const code = src(
      'function f(_0xo) {',
      '  return _0xo;',
      '}',
      'var out = JSON.stringify(f({ Sign: "' + LONG_A + '", Ver: "' + LONG_B + '", Extra: "' + LONG_C + '" }));',
    );
    const ast = parseCode(code) as any;
    const pos = locate(code, 'return _0xo;');
    const goodFields = { Sign: LONG_A, Ver: LONG_B };
    const goodReq = req({ Sign: LONG_A, Ver: LONG_B, Extra: LONG_C });
    const good = resolvePauseBindings(ast, pos, [{ scope: 'local', name: '_0xo', value: '', fields: goodFields }]);
    const goodEv = matchPauseValues(1, good, requestLabel(goodReq), extractWireFields(goodReq));
    expect(goodEv.filter((e) => e.match === 'object-fields')).toHaveLength(1);
    const goodPlan = planSemanticNames(goodEv, structuralNamesAt(ast, pos));
    expect(goodPlan.find((p) => p.original === '_0xo')).toMatchObject({ status: 'named', name: 'requestBody' });
    expect((await view(code, goodPlan)).same).toBe(true);

    // 对象自己多出正文没有的 Extra：不能把两三个字段的部分相等当成整段正文。
    const badFields = { Sign: LONG_A, Ver: LONG_B, Extra: LONG_C };
    const badReq = req({ Sign: LONG_A, Ver: LONG_B });
    const bad = resolvePauseBindings(ast, pos, [{ scope: 'local', name: '_0xo', value: '', fields: badFields }]);
    const badEv = matchPauseValues(1, bad, requestLabel(badReq), extractWireFields(badReq));
    expect(badEv.filter((e) => e.match === 'object-fields')).toEqual([]);
    const badPlan = planSemanticNames(badEv, structuralNamesAt(ast, pos));
    expect(badPlan.find((p) => p.name === 'requestBody')).toBeUndefined();
    expect((await view(code, badPlan)).same).toBe(true);
  });

  it('带 getter 的对象：展开时不调用 getter，数据字段仍可匹配，执行不变', async () => {
    const code = src(
      'var getterCalls = 0;',
      'function f(_0xo) {',
      '  return _0xo.Sign + "|" + _0xo.Ver;',
      '}',
      'var obj = { Sign: "' + LONG_A + '", Ver: "' + LONG_B + '", get Danger() { getterCalls++; return "danger"; } };',
      'var out = f(obj) + "|" + getterCalls;',
    );
    const ast = parseCode(code) as any;
    const pos = locate(code, 'return _0xo.Sign');
    let getterCalls = 0;
    const sourceObj: Record<string, unknown> = { Sign: LONG_A, Ver: LONG_B };
    Object.defineProperty(sourceObj, 'Danger', { enumerable: true, get() { getterCalls++; return 'danger'; } });
    const descriptors = Object.getOwnPropertyDescriptors(sourceObj);
    const fieldProps = Object.entries(descriptors)
      .filter(([, d]) => d.enumerable)
      .map(([name, d]) => (d.value !== undefined
        ? { name, enumerable: true, value: { type: typeof d.value, value: d.value } }
        : { name, enumerable: true, get: { type: 'function' } }));
    const send = async (method: string, params: { objectId?: string }) => {
      if (method === 'Runtime.getProperties' && params.objectId === 'scope-local') {
        return { result: [{ name: '_0xo', enumerable: true, value: { type: 'object', objectId: 'obj-1', description: 'Object' } }] };
      }
      if (method === 'Runtime.getProperties' && params.objectId === 'obj-1') return { result: fieldProps };
      return { result: [] };
    };
    const capture = new ManualCapture(send as any, { autoDetectCalls: false, captureLocals: false });
    await capture.onManualPause({
      callFrames: [{
        callFrameId: 'cf',
        functionName: 'f',
        location: { scriptId: 's', lineNumber: 2, columnNumber: 2 },
        scopeChain: [{ type: 'local', object: { objectId: 'scope-local' } }],
      }],
    });
    const scopes = await capture.getScopes(0, undefined, true);
    const local = scopes.scopes?.find((s) => s.type === 'local');
    expect(getterCalls).toBe(0);
    expect(local?.objectFields?._0xo).toEqual({ Sign: LONG_A, Ver: LONG_B });
    const values: PauseValue[] = [{ scope: 'local', name: '_0xo', value: '', fields: local!.objectFields!._0xo }];
    const resolved = resolvePauseBindings(ast, pos, values);
    const r = req({ Sign: LONG_A, Ver: LONG_B });
    const p = planSemanticNames(matchPauseValues(1, resolved, requestLabel(r), extractWireFields(r)), structuralNamesAt(ast, pos));
    expect(p.find((x) => x.original === '_0xo')).toMatchObject({ status: 'named', name: 'requestBody' });
    expect((await view(code, p)).same).toBe(true);
  });

  it('行尾值：嵌套函数里的同名参数不进入外层函数自己的行尾范围', async () => {
    const code = src(
      'function outer(_0xv) {',
      '  function inner(_0xv) {',
      '    return _0xv;',
      '  }',
      '  var value = inner("inner-value-aaaa");',
      '  return _0xv + "|" + value;',
      '}',
      'var out = outer("outer-value-bbbb");',
    );
    const ast = parseCode(code) as any;
    const pos = locate(code, 'return _0xv +');
    const outerReturn = code.indexOf('return _0xv +');
    const innerReturn = code.indexOf('return _0xv;');
    const range = pausedFunctionRange(ast, pos);
    expect(range).not.toBeNull();
    expect(range!.start <= outerReturn && outerReturn < range!.end).toBe(true);
    expect(range!.nested.some(([a, b]) => innerReturn >= a && innerReturn < b)).toBe(true);
    expect(range!.nested.some(([a, b]) => outerReturn >= a && outerReturn < b)).toBe(false);
    const resolved = resolvePauseBindings(ast, pos, [{ scope: 'local', name: '_0xv', value: 'outer-value-bbbb' }]);
    expect(resolved[0]?.declStart).toBe(code.indexOf('_0xv', code.indexOf('function outer(')));
    expect((await view(code, planSemanticNames([], []))).same).toBe(true);
  });

  it('行尾值：有缩进的嵌套函数声明行，不能因行首偏移在外层区间而被标外层同名值', async () => {
    const code = src(
      'function outer(_0xv) {',
      '  function inner(_0xv) {',
      '    return _0xv;',
      '  }',
      '  return _0xv;',
      '}',
      'var out = outer("outer-value-cccc");',
    );
    const ast = parseCode(code) as any;
    const pos = locate(code, 'return _0xv;', 1);
    const range = pausedFunctionRange(ast, pos)!;
    const innerStart = code.indexOf('function inner');
    const innerLineStart = code.lastIndexOf(NL, innerStart) + 1;
    // panel.decorateInline 用每行行首偏移判断是否在外层函数区间；缩进使行首
    // 落在嵌套函数 start 之前，当前会被当成外层行，给嵌套参数也贴上外层值。
    const inlineAllowed = (o: number) => o >= range.start && o < range.end && !range.nested.some(([a, b]) => o >= a && o < b);
    expect((await view(code, planSemanticNames([], []))).same).toBe(true);
    expect(inlineAllowed(innerLineStart)).toBe(false);
  });
});
