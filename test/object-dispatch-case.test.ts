// O 行（2026-11-28）：受控页 object-dispatch-case.js（hpailist-2 原文的解码部分、对象映射 _0x27a7e9 与签名函数 _0x12a8a3）。
// 模拟断点命中时 _0x12a8a3 里的解码调用与对象字面量里的解码调用都有了运行时证据（按解码值替换文本），
// 检查右栏还原结果，并在 V8 里比对原文与还原结果的执行结果。
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { buildRestoredView } from '../src/core/restored-view.js';
import { objectLiteralRangesForPause } from '../src/core/manual-capture-convert.js';

const PAGE = readFileSync('test-pages/object-dispatch-case.js', 'utf8');
const script = (source: string) => ({ scriptId: 'o', source, url: 'http://t/object-dispatch-case.js', startLine: 0, startColumn: 0 });

function decoderContext(): any {
  const ctx: any = {};
  ctx.window = ctx;
  vm.createContext(ctx);
  vm.runInContext(PAGE, ctx);
  return ctx;
}

/** 把 [from, to) 区间里形如 name(数字,"字符串") 的解码调用换成解码值（模拟有运行时证据） */
function withEvidence(source: string, from: number, to: number, ctx: any): string {
  const part = source.slice(from, to).replace(/(_0x29ae5c|_0x28f994)\((\d+),"([^"]*)"\)/g, (_m, _n, a, k) => JSON.stringify(vm.runInContext(`_0x374d(${a}, ${JSON.stringify(k)})`, ctx)));
  return source.slice(0, from) + part + source.slice(to);
}

describe('受控页 object-dispatch-case.js', () => {
  it('断点在 _0x12a8a3 里：它引用的外层对象映射 _0x27a7e9 的字面量区间被找出', () => {
    const lines = PAGE.split('\n');
    const line = lines.findIndex((l) => l.includes('case"6":return _0x31841d;'));
    const col = lines[line].indexOf('return _0x31841d;');
    const ranges = objectLiteralRangesForPause(script(PAGE), { lineNumber: line, columnNumber: col } as any);
    expect(ranges.map((r) => r.name)).toEqual(['_0x27a7e9']);
    expect(PAGE.slice(ranges[0].start, ranges[0].start + 20)).toBe('{fjDXN:function(_0x4');
  });

  it('有证据时：_0x12a8a3 从上到下按 0|2|4|3|5|1|6 排列，对象映射全部替换，V8 结果不变', async () => {
    const ctx = decoderContext();
    const objStart = PAGE.indexOf('_0x27a7e9={');
    const objEnd = PAGE.indexOf('};', objStart) + 2;
    let derived = withEvidence(PAGE, objStart, objEnd, ctx);
    const fnStart = derived.indexOf('var _0x12a8a3 = ');
    const fnEnd = derived.indexOf('window.nextPage');
    derived = withEvidence(derived, fnStart, fnEnd, ctx);
    const view = await buildRestoredView(script(derived), null);
    const fn = view.code.slice(view.code.indexOf('var _0x12a8a3 = '), view.code.indexOf('window.nextPage'));
    expect(fn.replace(/\s+/g, ' ').trim()).toBe([
      'var _0x12a8a3 = function (_0x31598b) {',
      'var _0x29ae5c = _0x28f994;',
      'var _0x530a75 = KEYUTIL.getKey(_0x1f3a57);',
      'var _0x5d5442 = new KJUR.crypto.Signature({ alg: "SHA1withRSA" });',
      '_0x5d5442.init(_0x530a75);',
      '_0x5d5442.updateString(_0x31598b);',
      'var _0x31841d = hextob64(_0x5d5442.sign());',
      '_0x50a076 && parseInt(_0x734831) > 0 && (_0x31841d = _0x1d50df(_0x1d50df(_0x31841d, parseInt(qccrkeys[2]), parseInt(qccrkeys[3]), parseInt(qccrkeys[4])), parseInt(qccrkeys[2]), parseInt(qccrkeys[3]), parseInt(qccrkeys[4])));',
      'return _0x31841d;',
      '};',
    ].join(' '));
    expect(view.changes.some((c) => c.rule === 'fixed-dispatch')).toBe(true);
    expect(view.objectRejections).toEqual([]);
    const a: any = {}; a.window = a;
    const b: any = {}; b.window = b;
    expect(vm.runInNewContext(view.code + '\n;nextPage()', b)).toBe(vm.runInNewContext(PAGE + '\n;nextPage()', a));
  });

  it('没有任何运行时证据时：对象仍证明为只读，但键是解码调用，_0x12a8a3 保留原结构', async () => {
    const view = await buildRestoredView(script(PAGE), null);
    const fn = view.code.slice(view.code.indexOf('var _0x12a8a3 = '), view.code.indexOf('window.nextPage'));
    expect(fn).toMatch(/switch \(/);
    expect(view.objectRejections).toEqual([]);
    expect(view.dispatchRejections.map((r) => r.code)).toEqual(['order-not-literal']);
  });
});
