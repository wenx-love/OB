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
    // 2026-12-01：来源。key、iv、TimesTamp 都来自页面给的 qccppm.split("|")（运行时输入）；_0x33c494 = 2 是代码里的字面量
    const fb = first.fixedBindings;
    for (const name of ['_0x528173', '_0x33afe2', '_0x23f8ec']) expect(fb.find((b: any) => b.declStart === source.indexOf(name + '=_0x42088e['))).toMatchObject({ source: 'page', input: 'qccppm' });
    expect(fb.find((b: any) => b.declStart === source.indexOf('_0x33c494=2'))).toMatchObject({ source: 'code' });
    // 与面板 fixedValuesFor 相同：只给断点时读到的值（这里用占位值，不是真实密钥）
    const valuesWith = (loads: any) => consts.map((c: any) => ({ declStart: c.declStart, value: c.original === '_0x528173' ? 'KEY-PLACEHOLDER' : 'IV-PLACEHOLDER', kind: 'string' as const, loads }));
    // 2026-12-01 用户选「第一次命中就直接替换，错了再撤回」：只在一次页面加载里读到也换，声明后写明
    const once = await buildRestoredView({ scriptId: 's1', url: 'u', source } as any, dry, { fixedValues: valuesWith('unconfirmed') });
    expect(once.code).toContain('CryptoJS.enc.Utf8.parse("KEY-PLACEHOLDER")');
    expect(once.code).toContain('来自页面提供的 qccppm：按断点读到的值直接替换（重新加载页面读到不同的值会撤回）');
    // 重新加载页面读到了不同的值：撤回，不换
    const differs = await buildRestoredView({ scriptId: 's1', url: 'u', source } as any, dry, { fixedValues: valuesWith('differs') });
    expect(differs.code).not.toContain('KEY-PLACEHOLDER');
    expect(differs.code).toContain('每次加载页面都不同（来自 qccppm），不换成值');
    // 两次页面加载读到同一个值（面板报告 stable）：换
    const v = await buildRestoredView({ scriptId: 's1', url: 'u', source } as any, dry, { fixedValues: valuesWith('stable') });
    // 2026-12-01 起作用域里只有字面量 eval 时也改名：加密、解密函数可能已改成 aesEncrypt / aesDecrypt
    const fnBody = (names: string[]) => { for (const n of names) { const i = v.code.indexOf(n + ' = function'); if (i >= 0) return v.code.slice(i, v.code.indexOf('return', i)); } return ''; };
    for (const names of [['_0x5c446b', 'aesEncrypt'], ['_0x2a5b01', 'aesDecrypt']]) {
      const body = fnBody(names);
      expect(body).toContain('CryptoJS.enc.Utf8.parse("KEY-PLACEHOLDER")');
      expect(body).toContain('CryptoJS.enc.Utf8.parse("IV-PLACEHOLDER")');
      expect(body).not.toMatch(/parse\(_0x528173\)|parse\(_0x33afe2\)/);
    }
    // TimesTamp（_0x23f8ec）：请求证据里是正文字段 TimesTamp，即使两次加载读到同一个值（页面被缓存）也不换
    const d23 = source.indexOf('_0x23f8ec=_0x42088e[2]');
    const TS = '0123456789abcdef0123456789abcdef';
    const ts = await buildRestoredView({ scriptId: 's1', url: 'u', source } as any, dry, {
      fixedValues: [{ declStart: d23, value: TS, kind: 'string', loads: 'stable' }],
      semanticPlan: [{ declStart: d23, original: '_0x23f8ec', status: 'named', name: 'timesTamp', facts: ['值等于 POST /api/services/app/SearchFactory/GetPageList 的正文字段 TimesTamp（32 字符，1 次断点观测）'] } as any],
    });
    expect(ts.code).not.toContain(TS);
    expect(ts.code).toMatch(/看起来是每次生成的值（名字 (timesTamp|TimesTamp)），来自 qccppm，不换成值/);
    // 第一次断点：还没有请求证据、名字还是 _0x23f8ec，按它被放进的字段 TimesTamp 判断，同样不换
    const ts1 = await buildRestoredView({ scriptId: 's1', url: 'u', source } as any, dry, { fixedValues: [{ declStart: d23, value: TS, kind: 'string', loads: 'unconfirmed' }] });
    expect(ts1.code).not.toContain(TS);
    expect(ts1.code).toContain('看起来是每次生成的值（名字 TimesTamp），来自 qccppm，不换成值');
  }, 180000);
});

// 2026-11-30 用户：「这些定值直接替换掉，太长可以自己声明 const」
// 2026-11-30 用户：「跟之前 key 的值和 iv 的值一样，就直接替换，如果太长就省略号」。长值不再单独声明 const，直接写在读取处；
// 右栏显示时太长的字符串收起成省略号（highlight.ts 的 tk-long，见 test/highlight.test.ts）
describe('太长的定值：也直接写成字面量', () => {
  it('150 个字符的 key 与短的 iv 一样直接写在读取处，没有额外的 const；执行结果不变', async () => {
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
    expect(v.code).not.toMatch(/const [A-Z_0-9$]+ = "K{150}";/);
    expect(v.code).toContain('CryptoJS.enc.Utf8.parse("' + LONG + '")');
    expect(v.code).toContain('CryptoJS.enc.Utf8.parse("V16")');
    expect(run(v.code)).toBe(run(src));
  });
});
