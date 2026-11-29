// Phase 5：只按线上实际发出的值给变量起阅读名。
// Run: npx vitest run test/semantic-names.test.ts
import { describe, it, expect } from 'vitest';
import vm from 'node:vm';
import { parseCode } from '../src/core/parser.js';
import { buildRestoredView } from '../src/core/restored-view.js';
import type { ValidationScript } from '../src/core/capture-validation.js';
import {
  extractWireFields, requestLabel, informative, resolvePauseBindings, matchPauseValues, planSemanticNames, readingName, structuralNamesAt,
  type PauseValue, type WireRequestLike,
} from '../src/core/semantic-names.js';

const NL = String.fromCharCode(10);
const SIGN = 'a3f9c2e17b5d40c8a3f9c2e17b5d40c8';
const TS = '1795939200123';

// 受控样本：断点停在 send 之前（第 6 行 return 处），局部变量里有签名、时间戳和正文
const SRC = [
  'var _0xkey = "k-7Hq2pZ";',
  'function _0xsend(_0x1, _0x2) {',
  '  var _0xa = _0x1 + "f9c2e17b5d40c8";',
  '  var _0xb = String(_0x2);',
  '  var _0xc = JSON.stringify({ Sign: _0xa, TimesTamp: _0xb, Ver: "2026.10.21.1" });',
  '  return _0xc;',
  '}',
  'var out = _0xsend("a3f9c2e17b5d40c8a3", 1795939200123);',
].join(NL);
const PAUSE = { lineNumber: 5, columnNumber: 2 };
const REQ: WireRequestLike = {
  method: 'POST',
  url: 'https://api.example.test/api/services/app/SearchFactory/GetPageList?from=list',
  headers: [{ name: 'Content-Type', value: 'application/json' }, { name: 'User-Agent', value: 'Mozilla/5.0 test-agent' }, { name: 'app-guestid', value: 'k-7Hq2pZ' }],
  postData: { mimeType: 'application/json', text: JSON.stringify({ Sign: SIGN, TimesTamp: TS, Ver: '2026.10.21.1' }) },
};

function pauseValuesFromVm(): PauseValue[] {
  // 在 node:vm 里实际执行，取暂停处（return 前）的局部变量值：与面板在断点时读到的一致
  const ctx: any = { __snap: null };
  vm.createContext(ctx);
  vm.runInContext(SRC.replace('  return _0xc;', '  __snap = { _0x1: _0x1, _0x2: _0x2, _0xa: _0xa, _0xb: _0xb, _0xc: _0xc };' + NL + '  return _0xc;'), ctx);
  const local = Object.entries(ctx.__snap).map(([name, v]) => ({ scope: 'local', name, value: String(v) }));
  return [...local, { scope: 'closure', name: '_0xkey', value: 'k-7Hq2pZ' }];
}

const script = (source: string): ValidationScript => ({ scriptId: 's1', url: 'https://x.test/a.js', source });

describe('Phase 5 请求字段拆分', () => {
  it('JSON 正文拆成字段，保留整段正文；查询参数、自定义请求头保留，浏览器自己写的请求头去掉', () => {
    const f = extractWireFields(REQ);
    const keys = f.map((x) => x.where + ':' + x.path);
    expect(keys).toContain('body:Sign');
    expect(keys).toContain('body:TimesTamp');
    expect(keys).toContain('raw-body:(正文)');
    expect(keys).toContain('query:from');
    expect(keys).toContain('header:app-guestid');
    expect(keys).not.toContain('header:User-Agent');
    expect(requestLabel(REQ)).toBe('POST /api/services/app/SearchFactory/GetPageList');
  });

  it('表单正文与嵌套 JSON', () => {
    const form = extractWireFields({ method: 'POST', url: 'https://h.test/p', postData: { mimeType: 'application/x-www-form-urlencoded', text: 'sign=abcdef123456&t=1' } });
    expect(form.find((x) => x.where === 'form' && x.path === 'sign')?.value).toBe('abcdef123456');
    const nested = extractWireFields({ method: 'POST', url: 'https://h.test/p', postData: { text: '{"data":{"items":[{"tk":"zz9-ab12-cd34"}]}}' } });
    expect(nested.find((x) => x.path === 'data.items[0].tk')?.field).toBe('tk');
  });

  it('区分度：短值、重复字符、短数字不算', () => {
    for (const v of ['abc', '111111', '12345', 'true', 'undefined', 'aaaaaaa', 'ababab']) expect(informative(v)).toBe(false);
    for (const v of [SIGN, TS, '2026.10.21.1']) expect(informative(v)).toBe(true);
  });

  it('字段名转阅读名', () => {
    expect(readingName({ where: 'body', field: 'TimesTamp' })).toBe('timesTamp');
    expect(readingName({ where: 'header', field: 'app-guestid' })).toBe('appGuestid');
    expect(readingName({ where: 'body', field: 'class' })).toBe('class_');
    expect(readingName({ where: 'body', field: '2fa' })).toBe('_2fa');
    expect(readingName({ where: 'raw-body', field: '(正文)' })).toBe('requestBody');
  });
});

describe('Phase 5 正例：值完全等于实际发出的字段才改名', () => {
  it('暂停处的 _0xa / _0xb / _0xc 分别等于 Sign、TimesTamp、整段正文：改名并注明原名；页面执行结果不变', async () => {
    const ast = parseCode(SRC) as any;
    const resolved = resolvePauseBindings(ast, PAUSE, pauseValuesFromVm());
    expect(resolved.map((r) => r.name).sort()).toEqual(['_0x1', '_0x2', '_0xa', '_0xb', '_0xc', '_0xkey']);
    const ev = matchPauseValues(1, resolved, requestLabel(REQ), extractWireFields(REQ));
    const plan = planSemanticNames(ev);
    const by = Object.fromEntries(plan.map((p) => [p.original, p]));
    expect(by._0xa).toMatchObject({ status: 'named', name: 'sign' });
    // 实参 _0x2（数字）与 _0xb = String(_0x2) 都以 TimesTamp 发出：都叫 timesTamp，后一个加序号
    expect(by._0x2).toMatchObject({ status: 'named', name: 'timesTamp' });
    expect(by._0xb).toMatchObject({ status: 'named', name: 'timesTamp' });
    expect(by._0xc).toMatchObject({ status: 'named', name: 'requestBody' });
    // 实参 _0x1 只是签名的前半段：推测，不改名
    expect(by._0x1).toMatchObject({ status: 'speculative', name: null });
    // 顶层 _0xkey 等于请求头 app-guestid：命名成立，但顶层变量是全局属性，只加注释
    expect(by._0xkey).toMatchObject({ status: 'named', name: 'appGuestid' });

    const view = await buildRestoredView(script(SRC), null, { semanticPlan: plan });
    // 2026-11-29 用户要求：注释放在整行代码的最后
    expect(view.code).toMatch(/^ *var sign = _0x1 \+ "f9c2e17b5d40c8"; \/\/ 原名 _0xa：值等于 POST \/api\/services\/app\/SearchFactory\/GetPageList 的正文字段 Sign（32 字符，1 次断点观测）$/m);
    // 同一行两个变量的注释合在行尾，按出现顺序用「；」隔开
    expect(view.code).toMatch(/^function _0xsend\(_0x1, timesTamp\) \{ \/\/ 推测，不改名：值出现在 [^；]*正文字段 Sign（1 次断点观测）；原名 _0x2：值等于 [^；]*正文字段 TimesTamp/m);
    expect(view.code).toMatch(/^ *var timesTamp2 = String\(timesTamp\); \/\/ 原名 _0xb：/m);
    expect(view.code).toMatch(/^ *var requestBody = JSON\.stringify\(\{ \/\/ 原名 _0xc：值等于 [^\n]*整段正文/m);
    expect(view.code).toContain('Sign: sign');
    expect(view.code).toContain('return requestBody;');
    expect(view.code).not.toContain('/*');
    expect(view.code).toMatch(/^var _0xkey = "k-7Hq2pZ"; \/\/ 阅读名 appGuestid（未改名：脚本顶层变量是全局属性/m);
    const runs = (code: string) => { const c: any = {}; vm.createContext(c); vm.runInContext(code, c); return c.out; };
    expect(runs(view.code)).toBe(runs(SRC));
    const rec = view.changes.filter((c) => c.rule === 'semantic-name');
    expect(rec.find((c) => c.original === '_0xa')).toMatchObject({ line: 3, exact: true });
    // 证据只记字段名、请求和长度，不记原值
    expect(JSON.stringify(rec)).not.toContain(SIGN);
  });
});

describe('Phase 5 反例', () => {
  it('同一个值等于两个不同的字段（两个写入者）：不挑一个，不改名', () => {
    const ast = parseCode(SRC) as any;
    const resolved = resolvePauseBindings(ast, PAUSE, pauseValuesFromVm());
    const req2: WireRequestLike = { ...REQ, headers: [{ name: 'x-token', value: SIGN }] };
    const ev = [...matchPauseValues(1, resolved, requestLabel(REQ), extractWireFields(REQ)), ...matchPauseValues(2, resolved, requestLabel(req2), extractWireFields(req2))];
    const a = planSemanticNames(ev).find((p) => p.original === '_0xa')!;
    expect(a.status).toBe('conflict');
    expect(a.name).toBeNull();
  });

  it('同名遮蔽：CDP 作用域链里外层同名变量不对到内层声明上；作用域层级不一致的不认', () => {
    const src = ['function outer() {', '  var _0xv = "outer-value-123";', '  function inner() {', '    var _0xv = "inner-value-456";', '    return _0xv;', '  }', '  return inner();', '}', 'outer();'].join(NL);
    const ast = parseCode(src) as any;
    const r = resolvePauseBindings(ast, { lineNumber: 4, columnNumber: 4 }, [
      { scope: 'local', name: '_0xv', value: 'inner-value-456' },
      { scope: 'closure', name: '_0xv', value: 'outer-value-123' },
    ]);
    expect(r).toHaveLength(1);
    expect(src.slice(r[0].declStart, r[0].declStart + 4)).toBe('_0xv');
    expect(r[0].declStart).toBe(src.indexOf('var _0xv = "inner') + 4);
    // 声称是 closure，但 Babel 在当前函数里解析到它：层级对不上，不认
    expect(resolvePauseBindings(ast, { lineNumber: 4, columnNumber: 4 }, [{ scope: 'closure', name: '_0xv', value: 'x' }])).toHaveLength(0);
  });

  it('被截断的值不能当作完全相等', () => {
    const ast = parseCode(SRC) as any;
    const [a] = resolvePauseBindings(ast, PAUSE, [{ scope: 'local', name: '_0xa', value: SIGN.slice(0, 20), truncated: true }]);
    const ev = matchPauseValues(1, [a], 'POST /p', extractWireFields(REQ));
    expect(ev.every((e) => e.match !== 'exact')).toBe(true);
    expect(planSemanticNames(ev)[0].status).toBe('speculative');
  });

  it('短值巧合相等不算证据', () => {
    const src = 'function f() { var _0xq = "abc"; var _0xn = "1"; return _0xq; }\nf();';
    const ast = parseCode(src) as any;
    const r = resolvePauseBindings(ast, { lineNumber: 0, columnNumber: 50 }, [{ scope: 'local', name: '_0xq', value: 'abc' }, { scope: 'local', name: '_0xn', value: '1' }]);
    expect(matchPauseValues(1, r, 'POST /p', extractWireFields({ method: 'POST', url: 'https://h.test/p?q=abc&n=1' }))).toEqual([]);
  });

  it('作用域里有 eval：只加注释不改名（eval 字符串可能按名字引用它）', async () => {
    const src = ['function f(_0xs) {', '  var _0xa = _0xs + "-signed-value";', '  return eval("_0xa");', '}', 'var out = f("abcdef0123");'].join(NL);
    const ast = parseCode(src) as any;
    const r = resolvePauseBindings(ast, { lineNumber: 2, columnNumber: 2 }, [{ scope: 'local', name: '_0xa', value: 'abcdef0123-signed-value' }]);
    const plan = planSemanticNames(matchPauseValues(1, r, 'POST /p', [{ where: 'body', path: 'Sign', field: 'Sign', value: 'abcdef0123-signed-value' }]));
    const view = await buildRestoredView(script(src), null, { semanticPlan: plan });
    expect(view.code).toContain('var _0xa = _0xs + "-signed-value"; // 阅读名 sign（未改名：作用域里有 eval 或 with');
    const runs = (code: string) => { const c: any = {}; vm.createContext(c); vm.runInContext(code, c); return c.out; };
    expect(runs(view.code)).toBe('abcdef0123-signed-value');
  });

  it('新名字在代码里已经出现过：换成 sign2，不遮蔽外层的 sign', async () => {
    const src = ['var sign = "global-sign";', 'function f() {', '  var _0xa = "abcdef0123456789";', '  return sign + _0xa;', '}', 'var out = f();'].join(NL);
    const ast = parseCode(src) as any;
    const r = resolvePauseBindings(ast, { lineNumber: 3, columnNumber: 2 }, [{ scope: 'local', name: '_0xa', value: 'abcdef0123456789' }]);
    const plan = planSemanticNames(matchPauseValues(1, r, 'POST /p', [{ where: 'body', path: 'sign', field: 'sign', value: 'abcdef0123456789' }]));
    const view = await buildRestoredView(script(src), null, { semanticPlan: plan });
    expect(view.code).toContain('var sign2 = "abcdef0123456789"; // 原名 _0xa');
    expect(view.code).toContain('return sign + sign2;');
    const runs = (code: string) => { const c: any = {}; vm.createContext(c); vm.runInContext(code, c); return c.out; };
    expect(runs(view.code)).toBe(runs(src));
  });

  it('字段值里带注释结束符也不会截断右栏的注释', async () => {
    const src = ['function f() {', '  var _0xa = "abcdef0123456789";', '  return _0xa;', '}', 'f();'].join(NL);
    const ast = parseCode(src) as any;
    const r = resolvePauseBindings(ast, { lineNumber: 2, columnNumber: 2 }, [{ scope: 'local', name: '_0xa', value: 'abcdef0123456789' }]);
    const plan = planSemanticNames(matchPauseValues(1, r, 'POST /a*/b', [{ where: 'body', path: 'x*/y', field: 'y', value: 'abcdef0123456789' }]));
    const view = await buildRestoredView(script(src), null, { semanticPlan: plan });
    expect(() => parseCode(view.code)).not.toThrow();
    expect(view.code).toContain('return y;');
  });
});

describe('Phase 5 补充（2026-11-29 用户：没有值的就语义转换）', () => {
  const BODY_SRC = [
    'function send(_0xp) {',
    '  var _0xc, _0xs;',
    '  if (_0xp.enc) {',
    '    _0xc = "ENC:" + _0xp.q;',
    '    _0xs = _0xc + "#sig";',
    '    var _0xo = { KM: "list", Content: _0xc, Sign: _0xs, IV: _0xp.iv };',
    '  } else {',
    '    _0xp.Ver = "2026.10.21.1";',
    '    _0xo = _0xp;',
    '  }',
    '  var _0xz = { PMgAD: _0xc, tRTeS: function () {} };',
    '  return _0xo;',
    '}',
    'var out = JSON.stringify(send({ q: "abc", Ver: "x", page: 3, enc: false }));',
  ].join(NL);
  const PAUSE2 = { lineNumber: 11, columnNumber: 2 };

  it('全大写的字段名整段小写', () => {
    expect(readingName({ where: 'body', field: 'KM' })).toBe('km');
    expect(readingName({ where: 'body', field: 'IV' })).toBe('iv');
    expect(readingName({ where: 'body', field: 'RsaPubAes' })).toBe('rsaPubAes');
  });

  it('没走到的分支：按代码结构推测 content、sign（注明未经请求核对），混淆器的随机键不当名字', async () => {
    const ast = parseCode(BODY_SRC) as any;
    const st = structuralNamesAt(ast, PAUSE2);
    const by = Object.fromEntries(st.map((x) => [x.original, x.name]));
    expect(by).toMatchObject({ _0xc: 'content', _0xs: 'sign' });
    // _0xz 里有函数值、键是 PMgAD 这类随机键：_0xc 不因它而冲突，也不会被叫成 pMgAD
    expect(Object.values(by)).not.toContain('pMgAD');
    const plan = planSemanticNames([], st);
    const view = await buildRestoredView(script(BODY_SRC), null, { semanticPlan: plan });
    expect(view.code).toMatch(/^ *var content, sign; \/\/ 原名 _0xc，推测（按代码结构）：作为对象字段 Content 的值（断点处没有观测到它随请求发出，未经请求核对）；原名 _0xs，推测（按代码结构）：作为对象字段 Sign 的值/m);
    expect(view.code).toContain('Sign: sign');
    expect(view.semanticRenames.map((r) => r.renamedTo).sort()).toEqual(['content', 'sign']);
    const runs = (code: string) => { const c: any = {}; vm.createContext(c); vm.runInContext(code, c); return c.out; };
    expect(runs(view.code)).toBe(runs(BODY_SRC));
  });

  it('同一个变量在全文件里作为两个不同字段的值：不按结构命名', () => {
    const src = ['function f(_0xv) {', '  var a = { Sign: _0xv };', '  var b = { Token: _0xv };', '  return [a, b];', '}', 'f("x");'].join(NL);
    expect(structuralNamesAt(parseCode(src) as any, { lineNumber: 3, columnNumber: 2 })).toEqual([]);
  });

  it('对象变量：字段与请求正文的同名字段逐一相等 → requestBody；线上证据优先于结构推测', async () => {
    const ast = parseCode(BODY_SRC) as any;
    const vals: PauseValue[] = [
      { scope: 'local', name: '_0xp', value: '', fields: { q: 'abc', Ver: '2026.10.21.1', page: '3' } },
      { scope: 'local', name: '_0xo', value: '', fields: { q: 'abc', Ver: '2026.10.21.1', page: '3' } },
      { scope: 'local', name: '_0xc', value: '' },
    ];
    const resolved = resolvePauseBindings(ast, PAUSE2, vals);
    const req: WireRequestLike = { method: 'POST', url: 'https://h.test/api/GetPageList', postData: { text: JSON.stringify({ q: 'abc', Ver: '2026.10.21.1', page: 3, enc: false }) } };
    const ev = matchPauseValues(1, resolved, requestLabel(req), extractWireFields(req));
    expect(ev.filter((e) => e.match === 'object-fields').map((e) => e.original).sort()).toEqual(['_0xo', '_0xp']);
    const plan = planSemanticNames(ev, structuralNamesAt(ast, PAUSE2));
    const p = plan.find((x) => x.original === '_0xp')!;
    expect(p).toMatchObject({ status: 'named', name: 'requestBody' });
    expect(p.facts[0]).toBe('对象的 3 个字段与 POST /api/GetPageList 的正文字段逐一相等（1 次断点观测）');
    expect(plan.find((x) => x.original === '_0xc')).toMatchObject({ status: 'structural', name: 'content' });
    // 字段不全相等（正文里的 Ver 不同）就不算
    const bad = matchPauseValues(1, resolved, 'POST /p', extractWireFields({ method: 'POST', url: 'https://h.test/p', postData: { text: JSON.stringify({ q: 'abc', Ver: 'other', page: 3 }) } }));
    expect(bad.filter((e) => e.match === 'object-fields')).toEqual([]);
  });
});

describe('Phase 5 注释放到行尾（2026-11-29 用户要求）', () => {
  it('行尾在模板字符串或没闭合的块注释里时，就地写成块注释，代码不变', async () => {
    const { moveNotesToLineEnd } = await import('../src/core/semantic-names.js');
    expect(moveNotesToLineEnd('var a /*OBSN:0*/ = 1;', ['原名 x'])).toBe('var a = 1; // 原名 x');
    expect(moveNotesToLineEnd('var a /*OBSN:0*/ = `x', ['原名 x'])).toBe('var a /* 原名 x */ = `x');
    expect(moveNotesToLineEnd('f(a /*OBSN:0*/); /* eval 执行的代码：', ['原名 x'])).toBe('f(a /* 原名 x */); /* eval 执行的代码：');
    expect(moveNotesToLineEnd('var a /*OBSN:0*/ = 1; // 已有注释', ['原名 */ x'])).toBe('var a = 1; // 已有注释 // 原名 */ x');
  });
});
