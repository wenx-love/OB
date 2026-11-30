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

describe('真实归档 hpailist-2：按面板的路径给定值（先取 cryptoConstants，再按其 declStart 给值）', () => {
  it('_0x5c446b（加密）与 _0x2a5b01（解密）里的 _0x528173 / _0x33afe2 都换成断点读到的值', async () => {
    const { readFileSync } = await import('node:fs');
    const { createHash } = await import('node:crypto');
    const DIR = 'test/fixtures/real-ob-sites/l1-qccqcc-hangzhou/run-20261128T0454Z/';
    const source = readFileSync(DIR + 'script.js', 'utf8');
    const hash = createHash('sha256').update(source).digest('hex');
    const sites = JSON.parse(readFileSync(DIR + 'reference/call-sites.json', 'utf8')).sites;
    const candidates = sites.map((s: any) => ({
      groupId: 'g' + s.callee, functionName: s.callee, scriptId: 's1', scriptUrl: 'u', scriptHash: hash,
      position: { lineNumber: 0, columnNumber: s.columnNumber }, start: s.columnNumber, end: s.columnNumber + s.callText.length,
      callText: s.callText, before: 'CallExpression', after: 'StringLiteral', replacement: JSON.stringify(s.returnValue.value), value: s.returnValue.value,
      parentType: 'x', observations: 1, notes: [], textKeyConflicts: [], callLocationsTruncated: false,
    }));
    const dry = { candidates, rejections: [], summary: { candidates: candidates.length, rejections: 0, byReason: {} } } as any;
    const first = await buildRestoredView({ scriptId: 's1', url: 'u', source } as any, dry);
    const consts = first.cryptoConstants.filter((c: any) => c.original === '_0x528173' || c.original === '_0x33afe2');
    expect(consts.map((c: any) => c.original).sort()).toEqual(['_0x33afe2', '_0x528173']);
    // 与面板 fixedValuesFor 相同：只给 cryptoConstants 里的、断点时读到的值（这里用占位值，不是真实密钥）
    const fixedValues = consts.map((c: any) => ({ declStart: c.declStart, value: c.original === '_0x528173' ? 'KEY-PLACEHOLDER' : 'IV-PLACEHOLDER', kind: 'string' as const }));
    const v = await buildRestoredView({ scriptId: 's1', url: 'u', source } as any, dry, { fixedValues });
    const fnBody = (name: string) => { const i = v.code.indexOf(name + ' = function'); return v.code.slice(i, v.code.indexOf('return', i)); };
    for (const name of ['_0x5c446b', '_0x2a5b01']) {
      const body = fnBody(name);
      expect(body).toContain('CryptoJS.enc.Utf8.parse("KEY-PLACEHOLDER")');
      expect(body).toContain('CryptoJS.enc.Utf8.parse("IV-PLACEHOLDER")');
      expect(body).not.toMatch(/parse\(_0x528173\)|parse\(_0x33afe2\)/);
    }
  }, 120000);
});

// 2026-11-30 用户：「这些定值直接替换掉，太长可以自己声明 const」
describe('太长的定值：在声明前单独声明 const，读取处换成常量', () => {
  it('超过 120 个字符的 key：声明前多一条 const KEY_TEXT = "…"，读取处换成 KEY_TEXT；短的 iv 照旧直接写成字面量；执行结果不变', async () => {
    const LONG = 'K'.repeat(150);
    const src = [
      '(function () {',
      '  var parts = ["' + LONG + '", "V16"];',
      '  var key = "' + LONG + '", iv = "V16",',
      '    enc = function (text) {',
      '      return CryptoJS.AES.encrypt(CryptoJS.enc.Utf8.parse(text), CryptoJS.enc.Utf8.parse(key), { iv: CryptoJS.enc.Utf8.parse(iv) }).toString();',
      '    };',
      '  globalThis.out = enc("hello");',
      '})();',
    ].join(NL);
    const v = await view(src, { key: LONG, iv: 'V16' });
    expect(v.code).toMatch(/const KEY(_TEXT)? = "K{150}";/);
    const constLine = v.code.indexOf('const KEY');
    const declLine = v.code.indexOf('var key');
    expect(constLine).toBeGreaterThanOrEqual(0);
    expect(constLine).toBeLessThan(declLine >= 0 ? declLine : Infinity);
    expect(v.code).toMatch(/CryptoJS\.enc\.Utf8\.parse\(KEY(_TEXT)?\)/);
    expect(v.code).toContain('CryptoJS.enc.Utf8.parse("V16")');
    expect(run(v.code)).toBe(run(src));
  });

  it('常量名不和已有名字重复', async () => {
    const LONG = 'Z'.repeat(130);
    const src = ['(function () {', '  var KEY_TEXT = 1, FIXED_KEY = 2;', '  var key = "' + LONG + '", f = function () { return CryptoJS.enc.Utf8.parse(key) + KEY_TEXT + FIXED_KEY; };', '  globalThis.out = f();', '})();'].join(NL);
    const v = await view(src, { key: LONG });
    const m = v.code.match(/const ([A-Z_0-9$]+) = "Z{130}";/);
    expect(m).not.toBeNull();
    expect(['KEY_TEXT', 'FIXED_KEY']).not.toContain(m![1]);
    expect(run(v.code)).toBe(run(src));
  });
});
