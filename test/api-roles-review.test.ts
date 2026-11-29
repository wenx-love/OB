// X 行第四到第六轮独立复核：api-roles 与 restored-view 的 fixedValues 反例。
//
// 每个用例都在 node:vm 里执行原文和右栏生成代码，用同一个 CryptoJS 替身核对行为；
// 不导入或修改 src/。
//
// Run: npx vitest run test/api-roles-review.test.ts
import { describe, it, expect } from 'vitest';
import vm from 'node:vm';
import { buildRestoredView } from '../src/core/restored-view.js';

const NL = String.fromCharCode(10);
const view = (source: string, fixedValues?: any[]) => buildRestoredView({ scriptId: 's', url: '', source } as any, null, fixedValues ? { fixedValues } : {});
const at = (src: string, needle: string) => src.indexOf(needle);

const STUB = [
  'var CryptoJS = {',
  '  enc: {},',
  '  lib: { CipherParams: { create: function (o) { return { ct: o.ciphertext }; } } },',
  '  mode: { CBC: "CBC", ECB: "ECB" }, pad: { Pkcs7: "P7" },',
  '  AES: {',
  '    encrypt: function (d, k, cfg) { return { toString: function () { return "enc(" + d + "," + k + "," + (cfg && cfg.iv) + ")"; } }; },',
  '    decrypt: function (c, k, cfg) { return { toString: function () { return "dec(" + c.ct + "," + k + "," + (cfg && cfg.iv) + ")"; } }; }',
  '  }',
  '};',
  '["Utf8", "Hex", "Base64"].forEach(function (n) { CryptoJS.enc[n] = { parse: function (s) { return n + "<" + s + ">"; }, stringify: function (x) { return n + "[" + x + "]"; } }; });',
].join(NL);
const run = (code: string) => { const c: any = {}; vm.createContext(c); vm.runInContext(STUB + NL + code, c); return c.out; };

function fixed(src: string, name: string, value: string) {
  return [{ declStart: at(src, name + ' = "'), value, kind: 'string' as const }];
}

describe('api-roles 相似反例', () => {
  it('key 经 .toString()/Utf8.parse(a + b) 拼接：不穿透到拼接文本，右栏执行不变', async () => {
    const src = [
      '(function () {',
      '  var keyText = "k16-join";',
      '  var a = "k16-", b = "join";',
      '  globalThis.out = CryptoJS.AES.encrypt("d", CryptoJS.enc.Utf8.parse(keyText.toString())).toString() + "|" + CryptoJS.AES.encrypt("d", CryptoJS.enc.Utf8.parse(a + b)).toString();',
      '})();',
    ].join(NL);
    const v = await view(src);
    expect(v.code).toContain('CryptoJS.enc.Utf8.parse(keyText.toString())');
    expect(v.code).toContain('CryptoJS.enc.Utf8.parse(a + b)');
    // parse 的实参是调用/拼接；不能把拼接前的 a/b 或者 toString 前的文本当成已核对的 keyText。
    expect(v.code).not.toContain('parse("k16-join")');
    expect(run(v.code)).toBe(run(src));
  });

  it('局部同名 CryptoJS 在箭头函数和 class 方法里被改写成别的对象：不按库的参数约定起名', async () => {
    const src = [
      '(function () {',
      '  var keyText = "global-key";',
      '  const arrow = () => {',
      '    var CryptoJS = { enc: { Utf8: { parse: (x) => "local:" + x } }, AES: { encrypt: (d, k) => "arrow(" + d + "," + k + ")" } };',
      '    return CryptoJS.AES.encrypt("d", CryptoJS.enc.Utf8.parse(keyText));',
      '  };',
      '  class C {',
      '    m() {',
      '      var CryptoJS = { enc: { Utf8: { parse: (x) => "class:" + x } }, AES: { encrypt: (d, k) => "class(" + d + "," + k + ")" } };',
      '      return CryptoJS.AES.encrypt("d", CryptoJS.enc.Utf8.parse(keyText));',
      '    }',
      '  }',
      '  globalThis.out = arrow() + "|" + new C().m();',
      '})();',
    ].join(NL);
    const v = await view(src);
    expect(v.code).toContain('local:" + x');
    expect(v.code).toContain('class:" + x');
    expect(v.code).not.toMatch(/按加密库的参数约定/);
    expect(run(v.code)).toBe(run(src));
  });
});

describe('fixedValues 相似反例', () => {
  it('try 抛错后 catch 读取的定值：声明还没执行，不能替换成断点值', async () => {
    const src = [
      '(function () {',
      '  try {',
      '    throw new Error("before-key");',
      '    var key = "fixed-key";',
      '  } catch (e) {',
      '    globalThis.out = CryptoJS.AES.encrypt("d", CryptoJS.enc.Utf8.parse(key)).toString();',
      '  }',
      '})();',
    ].join(NL);
    const fixedValues = fixed(src, 'key', 'fixed-key');
    const v = await view(src, fixedValues);
    // catch 实际执行时 key 仍是 undefined；断点读到的 fixed-key 不能证明这次读取之前已经赋值。
    const actual = run(src);
    const recovered = run(v.code);
    expect(recovered).toBe(actual);
    expect(v.code).not.toContain('parse("fixed-key")');
  });

  it('循环在赋值后读取定值可以替换，赋值前读取不能替换', async () => {
    const src = [
      '(function () {',
      '  var loopKey = "loop-key";',
      '  for (var i = 0; i < 1; i++) {',
      '    globalThis.out = CryptoJS.AES.encrypt("d", CryptoJS.enc.Utf8.parse(loopKey)).toString();',
      '  }',
      '})();',
    ].join(NL);
    const v = await view(src, fixed(src, 'loopKey', 'loop-key'));
    expect(v.code).toContain('parse("loop-key")');
    expect(run(v.code)).toBe(run(src));

    const late = [
      '(function () {',
      '  globalThis.out = CryptoJS.AES.encrypt("d", CryptoJS.enc.Utf8.parse(lateKey)).toString();',
      '  var lateKey = "late-key";',
      '})();',
    ].join(NL);
    const lv = await view(late, fixed(late, 'lateKey', 'late-key'));
    expect(lv.code).not.toContain('parse("late-key")');
    expect(run(lv.code)).toBe(run(late));
  });

  it('提前 return 前后读取定值：赋值之后的读取可替换，执行不变', async () => {
    const src = [
      '(function () {',
      '  var key = "return-key";',
      '  globalThis.before = CryptoJS.AES.encrypt("d", CryptoJS.enc.Utf8.parse(key)).toString();',
      '  if (globalThis.stop) return;',
      '  globalThis.out = CryptoJS.AES.encrypt("d", CryptoJS.enc.Utf8.parse(key)).toString();',
      '})();',
    ].join(NL);
    const v = await view(src, fixed(src, 'key', 'return-key'));
    expect(v.code.match(/parse\("return-key"\)/g)?.length).toBe(2);
    expect(run(v.code)).toBe(run(src));
  });

  it('普通函数被调用多次：局部变量不是定值，fixedValues 不替换', async () => {
    const src = [
      'function make(seed) {',
      '  var key = "local-key-" + seed;',
      '  return CryptoJS.AES.encrypt("d", CryptoJS.enc.Utf8.parse(key)).toString();',
      '}',
      'globalThis.out = make("a") + "|" + make("b");',
    ].join(NL);
    const fixedValues = [{ declStart: at(src, 'key = "local-key-"'), value: 'local-key-a', kind: 'string' as const }];
    const v = await view(src, fixedValues);
    // api-roles 可以把普通函数里的局部 key 起名为 keyText，但它不是定值，fixedValues 不能替换读取。
    expect(v.code).toContain('CryptoJS.enc.Utf8.parse(keyText)');
    expect(v.code).not.toContain('parse("local-key-a")');
    expect(v.code).not.toContain('parse("local-key-b")');
    expect(v.changes.filter((c: any) => c.rule === 'fixed-value')).toEqual([]);
    expect(run(v.code)).toBe(run(src));
  });

  it('switch 跨 case、带标签的块、if 块内声明后在块外读取：不能把声明当成必然执行', async () => {
    const sw = [
      '(function () {',
      '  globalThis.kind = "b";',
      '  switch (globalThis.kind) {',
      '    case "a": var key = "switch-key"; break;',
      '    case "b": globalThis.out = CryptoJS.AES.encrypt("d", CryptoJS.enc.Utf8.parse(key)).toString(); break;',
      '  }',
      '})();',
    ].join(NL);
    const sv = await view(sw, fixed(sw, 'key', 'switch-key'));
    expect(sv.code).not.toContain('parse("switch-key")');
    expect(run(sv.code)).toBe(run(sw));

    const labeled = [
      '(function () {',
      '  label: {',
      '    var key = "label-key";',
      '    break label;',
      '  }',
      '  globalThis.out = CryptoJS.AES.encrypt("d", CryptoJS.enc.Utf8.parse(key)).toString();',
      '})();',
    ].join(NL);
    const lv = await view(labeled, fixed(labeled, 'key', 'label-key'));
    expect(lv.code).not.toContain('parse("label-key")');
    expect(run(lv.code)).toBe(run(labeled));

    const inIf = [
      '(function () {',
      '  if (globalThis.take) { var key = "if-key"; }',
      '  globalThis.out = CryptoJS.AES.encrypt("d", CryptoJS.enc.Utf8.parse(key)).toString();',
      '})();',
    ].join(NL);
    const iv = await view(inIf, fixed(inIf, 'key', 'if-key'));
    expect(iv.code).not.toContain('parse("if-key")');
    expect(run(iv.code)).toBe(run(inIf));
  });

  it('IIFE 里箭头函数和 class 方法在赋值后读取定值：可替换且执行不变', async () => {
    const src = [
      '(function () {',
      '  var key = "arrow-class-key";',
      '  const arrow = () => CryptoJS.AES.encrypt("d", CryptoJS.enc.Utf8.parse(key)).toString();',
      '  class C { m() { return CryptoJS.AES.encrypt("d", CryptoJS.enc.Utf8.parse(key)).toString(); } }',
      '  globalThis.out = arrow() + "|" + new C().m();',
      '})();',
    ].join(NL);
    const v = await view(src, fixed(src, 'key', 'arrow-class-key'));
    expect(v.code.match(/parse\("arrow-class-key"\)/g)?.length).toBe(2);
    expect(v.changes.filter((c: any) => c.rule === 'fixed-value')).toHaveLength(1);
    expect(run(v.code)).toBe(run(src));
  });
});
