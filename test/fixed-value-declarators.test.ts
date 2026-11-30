// 2026-11-30 用户：qccqcc 的 var _0x528173 = …, _0x33afe2 = …, …, _0x5c446b = function () { …_0x528173… }，
// 断点读到了定值，右栏却没有替换。同一条 var 语句里写在后面的声明项（含其中的函数表达式）读取定值可以替换；
// 写在前面的不行；所在函数里有 eval 可能改写它时不算定值。每例在 node:vm 里比对原文与右栏代码的执行结果。
// Run: npx vitest run test/fixed-value-declarators.test.ts
import { describe, it, expect } from 'vitest';
import vm from 'node:vm';
import { buildRestoredView } from '../src/core/restored-view.js';

const NL = String.fromCharCode(10);
const STUB = [
  'var CryptoJS = { enc: { Utf8: { parse: function (s) { return "U<" + s + ">"; } } }, mode: { CBC: "CBC" },',
  '  AES: { encrypt: function (d, k, c) { return { toString: function () { return "enc(" + d + "," + k + "," + (c && c.iv) + ")"; } }; } } };',
].join(NL);
const run = (code: string) => { const c: any = {}; vm.createContext(c); vm.runInContext(STUB + NL + code, c); return c.out; };
const view = (src: string, names: Record<string, string>) => buildRestoredView({ scriptId: 's', url: '', source: src } as any, null, {
  fixedValues: Object.entries(names).map(([n, value]) => ({ declStart: src.indexOf(n + ' = "'), value, kind: 'string' as const })),
});
const fixedCount = (v: any) => v.changes.filter((c: any) => c.rule === 'fixed-value').length;

describe('同一条 var 语句里的定值', () => {
  it('正例：后面声明项里的函数表达式读 key / iv：替换成值，执行不变（真实案例的形状）', async () => {
    const src = [
      '(function () {',
      '  var parts = "K16|V16".split("|");',
      '  var key = "K16", iv = "V16", other = 1,',
      '    enc = function (text) {',
      '      var k = CryptoJS.enc.Utf8.parse(key), v = CryptoJS.enc.Utf8.parse(iv);',
      '      return CryptoJS.AES.encrypt(CryptoJS.enc.Utf8.parse(text), k, { iv: v, mode: CryptoJS.mode.CBC }).toString();',
      '    };',
      '  globalThis.out = enc("hello");',
      '})();',
    ].join(NL);
    const v = await view(src, { key: 'K16', iv: 'V16' });
    expect(v.code).toContain('CryptoJS.enc.Utf8.parse("K16")');
    expect(v.code).toContain('CryptoJS.enc.Utf8.parse("V16")');
    expect(fixedCount(v)).toBe(2);
    expect(run(v.code)).toBe(run(src));
  });

  it('正例：后面声明项的初值直接读定值，也替换', async () => {
    const src = ['(function () {', '  var key = "K", keyBytes = CryptoJS.enc.Utf8.parse(key);', '  globalThis.out = keyBytes;', '})();'].join(NL);
    const v = await view(src, { key: 'K' });
    expect(v.code).toContain('keyBytes = CryptoJS.enc.Utf8.parse("K")');
    expect(run(v.code)).toBe(run(src));
  });

  it('反例：写在前面的声明项里的函数（可能在赋值前就被调用）：不替换', async () => {
    const src = ['(function () {', '  var early = function () { return CryptoJS.enc.Utf8.parse(key); }, snap = early(), key = "K";', '  globalThis.out = snap + "|" + early();', '})();'].join(NL);
    const v = await view(src, { key: 'K' });
    expect(v.code).not.toContain('parse("K")');
    expect(run(v.code)).toBe(run(src));
  });

  it('反例：同一函数里的 eval 字符串给它赋值：不算定值，不替换', async () => {
    const src = ['(function () {', '  var key = "K", f = function () { return CryptoJS.enc.Utf8.parse(key); };', '  eval("key = \'Z\'");', '  globalThis.out = f();', '})();'].join(NL);
    const v = await view(src, { key: 'K' });
    expect(v.code).not.toContain('parse("K")');
    expect(run(v.code)).toBe(run(src));
  });

  it('反例：eval 字符串里重新声明同名 var（会泄漏到这个函数）：不替换', async () => {
    const src = ['(function () {', '  var key = "K", f = function () { return CryptoJS.enc.Utf8.parse(key); };', '  eval("var key = \'Z\'");', '  globalThis.out = f();', '})();'].join(NL);
    const v = await view(src, { key: 'K' });
    expect(v.code).not.toContain('parse("K")');
    expect(run(v.code)).toBe(run(src));
  });

  it('反例：实参不是字面量的 eval（执行的代码未知）：不替换', async () => {
    const src = ['(function () {', '  var code = "key = \'Z\'";', '  var key = "K", f = function () { return CryptoJS.enc.Utf8.parse(key); };', '  eval(code);', '  globalThis.out = f();', '})();'].join(NL);
    const v = await view(src, { key: 'K' });
    expect(v.code).not.toContain('parse("K")');
    expect(run(v.code)).toBe(run(src));
  });

  it('正例：eval 字符串只读不写（真实案例里中间那段 eval）：仍替换', async () => {
    const src = ['(function () {', '  var key = "K", r = eval("var tmp = 1; tmp + key"), f = function () { return CryptoJS.enc.Utf8.parse(key); };', '  globalThis.out = r + "|" + f();', '})();'].join(NL);
    const v = await view(src, { key: 'K' });
    expect(v.code).toContain('f = function () {' + NL + '      return CryptoJS.enc.Utf8.parse("K");');
    expect(run(v.code)).toBe(run(src));
  });
});
