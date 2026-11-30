// 2026-11-30 用户：「尽量少出现 _0x… 这种，变成能看懂的，看不懂的就换个英文」。可读名字（readable-names.ts）：
// 每例都在 node:vm 里比较原文与右栏代码的执行结果，并检查不会改错名、不会遮蔽、不会改动不该改的名字。
// Run: npx vitest run test/readable-names.test.ts
import { describe, it, expect } from 'vitest';
import vm from 'node:vm';
import { buildRestoredView } from '../src/core/restored-view.js';

const NL = String.fromCharCode(10);
const view = (source: string) => buildRestoredView({ scriptId: 's', url: '', source } as any, null, { readableNames: true });
const run = (code: string): string => { const c: any = { console: { log() {} } }; vm.createContext(c); vm.runInContext(code, c, { timeout: 1000 }); return JSON.stringify(c.out); };

describe('可读名字', () => {
  it('webpack 模块工厂、axios 风格的 config、then / catch 回调、forEach、catch 子句、按初值起名；执行结果不变', async () => {
    const src = [
      '!function(_0x25ea1a){',
      '  var _0xd50238 = {};',
      '  function _0x5a92b2(_0x260d46){ if(_0xd50238[_0x260d46]) return _0xd50238[_0x260d46].exports; var _0x5d4808 = _0xd50238[_0x260d46] = { i: _0x260d46, exports: {} }; return _0x25ea1a[_0x260d46].call(_0x5d4808.exports, _0x5d4808, _0x5d4808.exports, _0x5a92b2), _0x5d4808.exports; }',
      '  globalThis.out = _0x5a92b2(0);',
      '}([function(_0x18377e, _0x3f1a2b, _0x2c1d33){',
      '  var _0x308117 = _0x2c1d33(1);',
      '  var _0x1a2b = [1, 2, 3], _0x3c4d = 0;',
      '  _0x1a2b.forEach(function (_0x2b3c, _0x3c4e) { _0x3c4d += _0x2b3c * _0x3c4e; });',
      '  var _0x7a7a = { url: "/a", baseURL: "https://x", method: "post" };',
      '  try { _0x308117.boom(); } catch (_0x9e9e) { _0x3c4d += 100; }',
      '  _0x18377e.exports = [_0x3c4d, _0x7a7a.baseURL + _0x7a7a.url, _0x308117.name];',
      '}, function(_0x1b1b, _0x2c2c){ _0x1b1b.exports = { name: "dep", boom: function(){ throw new Error("x"); } }; }]);',
    ].join(NL);
    const v = await view(src);
    expect(v.code).toMatch(/function \(module, exports, require\)/);
    expect(v.code).toContain('var mod = require(1)');
    expect(v.code).toMatch(/forEach\(function \(item, index\)/);
    expect(v.code).toMatch(/catch \(err\)/);
    expect(v.code).toMatch(/var config = \{/);
    expect(v.code).not.toMatch(/_0x[0-9a-f]{2,}/);
    expect(v.changes.filter((c: any) => c.rule === 'readable-name').length).toBeGreaterThan(10);
    expect(run(v.code)).toBe(run(src));
  });

  it('不遮蔽：内层用到外层的 config 时，内层参数不能也叫 config；没用到时可以', async () => {
    const src = [
      // 外层用形参（只读对象映射不会把它换成字面量），内层真的引用到它
      '(function (_0xaaaa) {',
      '  var _0xf1 = function (_0xbbbb) { return _0xaaaa.url + _0xbbbb.url + _0xbbbb.method + _0xaaaa.method; };',
      '  var _0xf2 = function (_0xcccc) { return _0xcccc.url + _0xcccc.headers; };',
      '  globalThis.out = _0xf1({ url: "/v", method: "post" }) + _0xf2({ url: "/w", headers: 1 });',
      '})({ url: "/u", method: "get" });',
    ].join(NL);
    const v = await view(src);
    // _0xf1 里同时用到外层的 config 和自己的参数：参数要换个名字
    expect(v.code).toMatch(/function \(config_?2\) \{\s*return config\.url \+ config_?2\.url/);
    expect(run(v.code)).toBe(run(src));
  });

  it('不改：脚本顶层变量、含 eval 的函数里的变量、名字已是可读的', async () => {
    const src = [
      'var _0xtop = 1;',
      'function _0xglobalFn(a) { return a + _0xtop; }',
      '(function () { var _0x1234 = 2; globalThis.out = eval("_0x1234 + 1") + _0xglobalFn(1); })();',
      '(function () { var already = 3; var _0x5678 = already; globalThis.out2 = _0x5678; })();',
    ].join(NL);
    const v = await view(src);
    expect(v.code).toContain('var _0xtop = 1');
    expect(v.code).toContain('function _0xglobalFn');
    expect(v.code).toContain('var _0x1234 = 2');
    expect(v.code).toContain('var already = 3');
    expect(v.code).not.toContain('_0x5678');
    expect(run(v.code)).toBe(run(src));
  });

  it('不撞全局名字；简写属性改名后属性名不变', async () => {
    const src = [
      '(function () {',
      '  var _0xabab = [1, 2];',
      '  var list = "global-like";',
      '  var _0xcdcd = { _0xabab };',
      '  globalThis.out = [Object.keys(_0xcdcd), list, _0xabab.length];',
      '})();',
    ].join(NL);
    const v = await view(src);
    expect(v.code).toContain('var list = "global-like"');
    expect(run(v.code)).toBe(run(src));
  });

  it('默认不改（核心库不传 readableNames 时与原来相同）', async () => {
    const src = '(function () { var _0xabcd = { url: "/u", method: "get" }; globalThis.out = _0xabcd.url; })();';
    const v = await buildRestoredView({ scriptId: 's', url: '', source: src } as any, null);
    expect(v.code).toContain('_0xabcd');
  });
});
