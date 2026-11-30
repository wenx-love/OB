// 2026-11-30 用户：「baseURL 这种经常出现、比较长的定值，自己定义一下」。按多次断点的观测当作定值的对象字段。
// Run: npx vitest run test/observed-fields.test.ts
import { describe, it, expect } from 'vitest';
import vm from 'node:vm';
import { recordFieldObservations, observedConstantFields, type FieldObservation } from '../src/core/observed-fields.js';
import { buildRestoredView } from '../src/core/restored-view.js';

const NL = String.fromCharCode(10);

describe('按观测当作定值的字段', () => {
  const BASE = 'https://fuwu.example.cn/ebus/api';
  it('同一个字段在 2 次不同的暂停里读到同一个值：当作定值；同一次暂停重复分析只算一次', () => {
    const acc = new Map<string, FieldObservation>();
    recordFieldObservations(acc, 1, [{ declStart: 10, fields: { baseURL: BASE, url: '/a', method: 'post' } }]);
    recordFieldObservations(acc, 1, [{ declStart: 10, fields: { baseURL: BASE, url: '/a', method: 'post' } }]);
    expect(observedConstantFields(acc)).toEqual([]);
    recordFieldObservations(acc, 2, [{ declStart: 10, fields: { baseURL: BASE, url: '/b', method: 'post' } }]);
    // url 两次不同，不算；baseURL 与 method（短值也算）两次相同
    expect(observedConstantFields(acc)).toEqual([{ declStart: 10, field: 'baseURL', value: BASE, pauses: 2 }, { declStart: 10, field: 'method', value: 'post', pauses: 2 }]);
  });

  it('某次读到过别的值：不再当作定值；数字、布尔、空字符串不算', () => {
    const acc = new Map<string, FieldObservation>();
    recordFieldObservations(acc, 1, [{ declStart: 10, fields: { baseURL: BASE, timeout: '30000', flag: 'true', key: 'abcdef', empty: '' } }]);
    recordFieldObservations(acc, 2, [{ declStart: 10, fields: { baseURL: BASE, timeout: '30000', flag: 'true', key: 'abcdef', empty: '' } }]);
    recordFieldObservations(acc, 3, [{ declStart: 10, fields: { baseURL: 'https://other', timeout: '30000', flag: 'true', key: 'abcdef', empty: '' } }]);
    expect(observedConstantFields(acc).map((f) => f.field)).toEqual(['key']);
  });
});

describe('还原视图：常量声明与替换', () => {
  const BASE = 'https://fuwu.example.cn/ebus/api';
  const src = [
    '(function () {',
    '  var dispatch = function (_0x37c213) {',
    '    return _0x37c213.baseURL && (_0x37c213.url = _0x37c213.baseURL + _0x37c213.url), _0x37c213.url;',
    '  };',
    '  globalThis.out = [dispatch({ baseURL: "' + BASE + '", url: "/a" }), dispatch({ baseURL: "' + BASE + '", url: "/b" })];',
    '})();',
  ].join(NL);
  const declStart = src.indexOf('_0x37c213)');
  const run = (code: string) => { const c: any = {}; vm.createContext(c); vm.runInContext(code, c); return JSON.stringify(c.out); };

  it('函数开头声明 const BASE_URL，读取 baseURL 的地方换成它；函数里被赋值的 url 不换；执行结果不变', async () => {
    const v = await buildRestoredView({ scriptId: 's', url: '', source: src } as any, null, {
      observedFields: [{ declStart, field: 'baseURL', value: BASE, pauses: 2 }, { declStart, field: 'url', value: '/a', pauses: 2 }],
    });
    expect(v.code).toMatch(/function \(_0x37c213\) \{\s*const BASE_URL = "https:\/\/fuwu\.example\.cn\/ebus\/api"; \/\/ _0x37c213\.baseURL：2 次断点读到的值都相同/);
    expect(v.code).toContain('return BASE_URL && (_0x37c213.url = BASE_URL + _0x37c213.url)');
    // 代码里不再读 baseURL（常量声明后面的注释里会写出原来的写法）
    expect(v.code.replace(/\/\/.*$/gm, '')).not.toContain('_0x37c213.baseURL');
    expect(v.changes.some((c: any) => c.rule === 'observed-constant' && /不当作定值：函数里给这个字段赋了值/.test(c.replaced) && c.original === '_0x37c213.url')).toBe(true);
    expect(run(v.code)).toBe(run(src));
  });

  it('变量本身被重新赋值：不当作定值', async () => {
    const src2 = src.replace('return _0x37c213.baseURL &&', '_0x37c213 = _0x37c213 || {}; return _0x37c213.baseURL &&');
    const v = await buildRestoredView({ scriptId: 's', url: '', source: src2 } as any, null, {
      observedFields: [{ declStart: src2.indexOf('_0x37c213)'), field: 'baseURL', value: BASE, pauses: 3 }],
    });
    expect(v.code).not.toContain('BASE_URL');
    expect(run(v.code)).toBe(run(src2));
  });

  it('常量名与已有名字不重复', async () => {
    const src3 = src.replace('(function () {', '(function () { var BASE_URL = 1;');
    const v = await buildRestoredView({ scriptId: 's', url: '', source: src3 } as any, null, {
      observedFields: [{ declStart: src3.indexOf('_0x37c213)'), field: 'baseURL', value: BASE, pauses: 2 }],
    });
    expect(v.code).toMatch(/const BASE_URL_2 = "/);
    expect(run(v.code)).toBe(run(src3));
  });
});

describe('与可读名字一起：名字按全部属性取，不因 baseURL 换成常量而变', () => {
  it('仍叫 config，常量注释写现在的名字并注明原名', async () => {
    const BASE = 'https://fuwu.example.cn/ebus/api';
    const src = ['(function () {', '  var dispatch = function (_0x37c213) { return _0x37c213.baseURL + _0x37c213.url + _0x37c213.method; };', '  globalThis.out = dispatch({ baseURL: "' + BASE + '", url: "/a", method: "post" });', '})();'].join(NL);
    const v = await buildRestoredView({ scriptId: 's', url: '', source: src } as any, null, { readableNames: true, observedFields: [{ declStart: src.indexOf('_0x37c213)'), field: 'baseURL', value: BASE, pauses: 2 }] });
    expect(v.code).toMatch(/function \(config\) \{\s*const BASE_URL = "[^"]+"; \/\/ config\.baseURL（原名 _0x37c213）：2 次断点读到的值都相同/);
    expect(v.code).toContain('return BASE_URL + config.url + config.method;');
    const c: any = {}; vm.createContext(c); vm.runInContext(v.code, c);
    const d: any = {}; vm.createContext(d); vm.runInContext(src, d);
    expect(c.out).toBe(d.out);
  });
});
