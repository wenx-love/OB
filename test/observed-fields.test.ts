// 断点读到的对象字段值，在右栏直接替换（适用于任何网站）。
// 2026-11-30 用户：「config.method 的值是 post，第一次就能定下来；跟之前 key、iv 的值一样直接替换，太长就省略号」
// 「我要的不只是针对这一个网站，是对所有网站都适用的插件」。
// Run: npx vitest run test/observed-fields.test.ts
import { describe, it, expect } from 'vitest';
import vm from 'node:vm';
import { recordFieldObservations, observedConstantFields, type FieldObservation, type ObservedField } from '../src/core/observed-fields.js';
import { buildRestoredView } from '../src/core/restored-view.js';

const NL = String.fromCharCode(10);
const BASE = '/ebus/fuwu/api';

describe('累计：读到 1 次就替换，读到不同的值撤回', () => {
  it('第一次暂停读到的字段都可以替换；同一次暂停重复分析只算一次', () => {
    const acc = new Map<string, FieldObservation>();
    recordFieldObservations(acc, 1, [{ declStart: 10, fields: { baseURL: BASE, url: '/a', method: 'post' } }]);
    recordFieldObservations(acc, 1, [{ declStart: 10, fields: { baseURL: BASE, url: '/a', method: 'post' } }]);
    expect(observedConstantFields(acc)).toEqual([
      { declStart: 10, field: 'baseURL', value: BASE, kind: 'string', pauses: 1 },
      { declStart: 10, field: 'method', value: 'post', kind: 'string', pauses: 1 },
      { declStart: 10, field: 'url', value: '/a', kind: 'string', pauses: 1 },
    ]);
  });

  it('第二次暂停 url 不同：撤回 url，其余保留并记 2 次', () => {
    const acc = new Map<string, FieldObservation>();
    recordFieldObservations(acc, 1, [{ declStart: 10, fields: { baseURL: BASE, url: '/a', method: 'post' } }]);
    recordFieldObservations(acc, 2, [{ declStart: 10, fields: { baseURL: BASE, url: '/b', method: 'post' } }]);
    expect(observedConstantFields(acc).map((f) => f.field + ':' + f.pauses)).toEqual(['baseURL:2', 'method:2']);
    // 撤回后再读到原来的值也不恢复（已经证明它会变）
    recordFieldObservations(acc, 3, [{ declStart: 10, fields: { baseURL: BASE, url: '/a', method: 'post' } }]);
    expect(observedConstantFields(acc).map((f) => f.field)).toEqual(['baseURL', 'method']);
  });

  it('数字、布尔按原来的类型；类型变了算不同；空字符串不换', () => {
    const acc = new Map<string, FieldObservation>();
    recordFieldObservations(acc, 1, [{ declStart: 10, fields: { timeout: '30000', code: '30000', flag: 'true', empty: '', size: '-5' }, fieldKinds: { timeout: 'number', flag: 'boolean', size: 'number' } }]);
    expect(observedConstantFields(acc).map((f) => f.field + ':' + f.kind + ':' + f.value)).toEqual(['code:string:30000', 'flag:boolean:true', 'size:number:-5', 'timeout:number:30000']);
    recordFieldObservations(acc, 2, [{ declStart: 10, fields: { timeout: '30000', code: '30000' }, fieldKinds: { code: 'number', timeout: 'number' } }]);
    expect(observedConstantFields(acc).map((f) => f.field)).toEqual(['flag', 'size', 'timeout']);
  });
});

const run = (code: string) => { const c: any = {}; vm.createContext(c); vm.runInContext(code, c); return JSON.stringify(c.out); };
const fieldsAt = (src: string, anchor: string, fields: Record<string, [string, ObservedField['kind']?]>): ObservedField[] =>
  Object.entries(fields).map(([field, [value, kind]]) => ({ declStart: src.indexOf(anchor), field, value, kind: kind ?? 'string', pauses: 1 }));
const view = async (src: string, observedFields: ObservedField[], extra: any = {}) => buildRestoredView({ scriptId: 's', url: '', source: src } as any, null, { observedFields, ...extra });
const stripComments = (code: string) => code.replace(/\/\/.*$/gm, '');

describe('还原视图：读取处直接换成值', () => {
  // axios 的 dispatchRequest 形状：每个请求都经过它；url 在函数里被改写
  const src = [
    '(function () {',
    '  var dispatch = function (_0x37c213) {',
    '    _0x37c213.baseURL && (_0x37c213.url = _0x37c213.baseURL + _0x37c213.url);',
    '    return [_0x37c213.method, _0x37c213.headers[_0x37c213.method], _0x37c213.url, _0x37c213.timeout, _0x37c213.withCredentials];',
    '  };',
    '  globalThis.out = dispatch({ baseURL: "' + BASE + '", url: "/q", method: "post", headers: { post: "P" }, timeout: 30000, withCredentials: false });',
    '})();',
  ].join(NL);
  const obs = () => fieldsAt(src, '_0x37c213)', { baseURL: [BASE], url: ['/q'], method: ['post'], timeout: ['30000', 'number'], withCredentials: ['false', 'boolean'] });

  it('第一次断点：method、baseURL、数字、布尔直接换成值；headers[method] 写成 headers.post；函数里被改写的 url 不换；执行结果不变', async () => {
    const v = await view(src, obs());
    const code = stripComments(v.code);
    // baseURL 换成值后 "/ebus/fuwu/api" && (…) 折叠成右边的赋值（非空字符串为真，substitute-fold.ts）
    expect(code).toContain('_0x37c213.url = "' + BASE + '" + _0x37c213.url;');
    expect(code).toContain('return ["post", _0x37c213.headers.post, _0x37c213.url, 30000, false]');
    expect(code).not.toMatch(/_0x37c213\.(method|baseURL|timeout|withCredentials)/);
    expect(code).not.toMatch(/const [A-Z_]+ =/);
    // 函数开头一行注释：哪些字段按断点读到的值替换、以后读到不同的值会撤回
    expect(v.code).toMatch(/function \(_0x37c213\) \{\s*\/\/ 断点读到的值，已直接替换：[^\n]*_0x37c213\.method = "post"[^\n]*（以后读到不同的值会自动撤回）/);
    const rep = v.changes.filter((c: any) => c.rule === 'observed-constant');
    expect(rep.some((c: any) => c.original === '_0x37c213.url' && /不替换：这个字段在代码里被写过/.test(c.replaced))).toBe(true);
    expect(rep.some((c: any) => c.original === '_0x37c213.method' && /断点读到的值 "post"/.test(c.replaced))).toBe(true);
    expect(run(v.code)).toBe(run(src));
  });

  it('与可读名字一起：变量仍按全部属性叫 config，注释用现在的名字', async () => {
    const v = await view(src, obs(), { readableNames: true });
    expect(v.code).toMatch(/function \(config\) \{\s*\/\/ 断点读到的值，已直接替换：[^\n]*config\.method = "post"/);
    expect(stripComments(v.code)).toContain('config.headers.post');
    expect(run(v.code)).toBe(run(src));
  });

  it('负数写成 -5（再与字面量运算时折叠：-5 * 2 → -10）', async () => {
    const s2 = '(function () { var f = function (_0xa) { return _0xa.size * 2; }; globalThis.out = f({ size: -5 }); })();';
    const v = await view(s2, fieldsAt(s2, '_0xa)', { size: ['-5', 'number'] }));
    expect(stripComments(v.code)).toContain('return -10;');
    expect(run(v.code)).toBe(run(s2));
  });

  // 每条反例：代码里有能改写字段的写法时，整个变量（或那个字段）都不换，转换报告写明原因
  const negatives: [string, string, RegExp][] = [
    ['变量被重新赋值', 'var f = function (_0xa) { _0xa = _0xa || {}; return _0xa.method; };', /变量被重新赋值/],
    ['动态键写入', 'var f = function (_0xa, k) { _0xa[k] = "get"; return _0xa.method; };', /动态键写入/],
    ['解构赋值的目标', 'var f = function (_0xa, o) { ({ m: _0xa.method } = o); return _0xa.method; };', /这个字段在代码里被写过/],
    ['调用它自己的方法', 'var f = function (_0xa) { _0xa.reset(); return _0xa.method; };', /调用了它自己的方法/],
    ['交给 Object.assign', 'var f = function (_0xa, o) { Object.assign(_0xa, o); return _0xa.method; };', /交给了 assign/],
    ['经别名改写', 'var f = function (_0xa) { var y = _0xa; y.method = "get"; return _0xa.method; };', /这个字段在代码里被写过/],
    ['存进了别的对象', 'var f = function (_0xa) { globalThis.keep = { c: _0xa }; return _0xa.method; };', /存进了别的对象/],
    ['用到 arguments', 'var f = function (_0xa) { arguments[0] = { method: "get" }; return _0xa.method; };', /arguments/],
    ['作用域里有 eval', 'var f = function (_0xa, s) { eval(s); return _0xa.method; };', /with 或直接 eval/],
  ];
  for (const [title, fn, reason] of negatives) {
    it('不换：' + title, async () => {
      const s2 = '(function () { ' + fn + ' globalThis.f = f; })();';
      const v = await view(s2, fieldsAt(s2, '_0xa', { method: ['post'] }));
      expect(stripComments(v.code)).toContain('_0xa.method');
      expect(stripComments(v.code)).not.toContain('"post"');
      expect(v.changes.some((c: any) => c.rule === 'observed-constant' && reason.test(c.replaced))).toBe(true);
    });
  }

  it('不换：脚本顶层的变量（别的脚本能改写）', async () => {
    const s2 = 'var _0xcfg = { method: "post" }; globalThis.out = _0xcfg.method;';
    const v = await view(s2, fieldsAt(s2, '_0xcfg', { method: ['post'] }));
    expect(stripComments(v.code)).toContain('_0xcfg.method');
    expect(v.changes.some((c: any) => c.rule === 'observed-constant' && /脚本顶层/.test(c.replaced))).toBe(true);
  });

  it('作为方法调用、可选链的读取保留，其余照换', async () => {
    const s2 = '(function () { var f = function (_0xa) { return [_0xa?.method, _0xa.method]; }; globalThis.out = f({ method: "post" }); })();';
    const v = await view(s2, fieldsAt(s2, '_0xa)', { method: ['post'] }));
    expect(stripComments(v.code)).toContain('return [_0xa?.method, "post"];');
    expect(run(v.code)).toBe(run(s2));
  });
});
