// 2026-11-30 用户：「var _0xfa76e0 = _0x28f994 好像没有用了」。解码调用全部换成值后，没人用的别名声明从右栏删掉。
// 每个合成用例都在 node:vm 里分别执行原文与右栏代码，比对结果。
// Run: npx vitest run test/unused-alias.test.ts
import { describe, it, expect } from 'vitest';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { buildRestoredView } from '../src/core/restored-view.js';

const NL = String.fromCharCode(10);
const view = (source: string) => buildRestoredView({ scriptId: 's', url: '', source } as any, null);
const run = (code: string): string => {
  try { const c: any = {}; vm.createContext(c); vm.runInContext(code, c, { timeout: 500 }); return 'ok:' + String(c.out); } catch (e: any) { return 'throw:' + (e?.constructor?.name ?? '') ; }
};
const removed = (v: any) => v.changes.filter((c: any) => c.rule === 'unused-alias').map((c: any) => c.original);

describe('没人用的别名声明', () => {
  it('正例：函数里读外层 var / 函数声明 / 参数的别名，没有引用就删掉；链式别名一起删；执行不变', async () => {
    const src = [
      'function dec(n) { return "v" + n; }',
      'var root = dec;',
      'var f = function (p) {',
      '  var a = root, b = 1, c = dec;',
      '  var d = p, e;',
      '  var g = a2;',
      '  var a2 = root;',
      '  return b + p;',
      '};',
      'out = f(2);',
    ].join(NL);
    const v = await view(src);
    expect(v.code).not.toMatch(/\b(a|c|d|e|g|a2) =/);
    expect(v.code).toMatch(/var b = 1/);
    expect(v.code).toMatch(/var root = dec/); // 全局 var 不动
    expect(removed(v).length).toBeGreaterThanOrEqual(6);
    expect(run(v.code)).toBe(run(src));
  });

  const keeps = (name: string, lines: string[], kept: RegExp) => it(name, async () => {
    const src = lines.join(NL);
    const v = await view(src);
    expect(v.code).toMatch(kept);
    expect(removed(v)).toEqual([]);
    expect(run(v.code)).toBe(run(src));
  });
  keeps('反例：全局 var（是 window 的属性，别的脚本可能读）', ['function dec() {}', 'var alias = dec;', 'out = typeof globalThis.alias;'], /var alias = dec/);
  keeps('反例：初值是未声明的名字（原代码会抛 ReferenceError）', ['out = (function () { try { (function () { var x = notDeclared; })(); return "no"; } catch (e) { return e.name; } })();'], /var x = notDeclared/);
  keeps('反例：初值是暂时性死区里的 let', ['out = (function () { try { (function () { var x = late; let late = 1; })(); return "no"; } catch (e) { return e.name; } })();'], /var x = late/);
  keeps('反例：初值读全局对象上的 getter（读取会执行代码）', ['var hits = 0; Object.defineProperty(globalThis, "g", { get: function () { hits++; return 1; } });', '(function () { var x = g; })();', 'out = hits;'], /var x = g/);
  keeps('反例：所在函数里有 eval（字符串里的代码可能用到）', ['function dec() { return 7; }', 'out = (function () { var x = dec; return eval("x()"); })();'], /var x = dec/);
  keeps('反例：别名被重新赋值', ['function dec() {}', 'out = (function () { var x = dec; x = 3; return 1; })();'], /var x = dec/);
  keeps('反例：别名还在用', ['function dec() { return 5; }', 'out = (function () { var x = dec; return x(); })();'], /var x = dec/);
  keeps('反例：初值不是名字（成员读取可能触发 getter）', ['var o = { get y() { return 1; } };', 'out = (function () { var x = o.y; return 2; })();'], /var x = o\.y/);
  keeps('反例：for 头部的声明不动', ['function dec() {}', 'out = (function () { for (var x = dec; false;); return 1; })();'], /for \(var x = dec/);
});

describe('真实归档 hpailist-2：_0x5c446b 的 var _0xfa76e0 = _0x28f994', () => {
  it('全部解码调用都有值时，函数里的别名声明被删掉，其余声明（key / iv / 明文）保留', async () => {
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
    const v = await buildRestoredView({ scriptId: 's1', url: 'u', source } as any, { candidates, rejections: [], summary: { candidates: candidates.length, rejections: 0, byReason: {} } } as any);
    expect(source).toContain('_0x5c446b=function(_0x12a564){var _0xfa76e0=_0x28f994,');
    const i = v.code.indexOf('_0x5c446b = function');
    const body = v.code.slice(i, v.code.indexOf('};', i));
    expect(body).not.toContain('_0xfa76e0');
    expect(body).toContain('CryptoJS.enc.Utf8.parse(_0x528173)');
    expect(body).toContain('CryptoJS.AES.encrypt(');
    // 变更记录在原文位置上，写的是原文里的别名声明
    expect(v.changes.some((c: any) => c.rule === 'unused-alias' && c.exact && c.original === '_0xfa76e0=_0x28f994')).toBe(true);
  }, 60000);
});
