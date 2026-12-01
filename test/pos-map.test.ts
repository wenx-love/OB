// 两栏互相定位：选中的一段在另一栏的确切位置（2026-12-01 用户：「高亮一下选中的解码或者原始代码的位置并显示在中间」）。
// Run: npx vitest run test/pos-map.test.ts
import { describe, it, expect } from 'vitest';
import { createHash } from 'node:crypto';
import { buildRestoredView } from '../src/core/restored-view.js';
import { mapRange, tokenEnd, closeBrackets } from '../src/core/pos-map.js';
import { moveNotesToLineEndMapped } from '../src/core/semantic-names.js';

const NL = String.fromCharCode(10);

describe('记号与括号', () => {
  it('字符串、名字、数字的末尾；没配对的括号补完', () => {
    const t = 'a("x\\"y", 12.5, foo.bar)';
    expect(t.slice(2, tokenEnd(t, 2))).toBe('"x\\"y"');
    expect(t.slice(10, tokenEnd(t, 10))).toBe('12.5');
    expect(t.slice(16, tokenEnd(t, 16))).toBe('foo');
    expect(t.slice(0, closeBrackets(t, 0, 3))).toBe(t);
  });
});

describe('还原视图的位置映射', () => {
  const source = [
    '(function () {',
    '  var dec = function (i) { return "x"; };',
    '  var send = function (_0x1c0044) { var _0x3904ec = dec(1); return _0x3904ec + _0x1c0044.length; };',
    '  globalThis.out = send("abc");',
    '})();',
  ].join(NL);
  const callAt = source.indexOf('dec(1)');
  const hash = createHash('sha256').update(source).digest('hex');
  const dry = {
    candidates: [{
      groupId: 'g', functionName: 'dec', scriptId: 's1', scriptUrl: 'u', scriptHash: hash, position: { lineNumber: 2, columnNumber: callAt - source.indexOf('  var send') },
      start: callAt, end: callAt + 'dec(1)'.length, callText: 'dec(1)', before: 'CallExpression', after: 'StringLiteral', replacement: '"Signature"', value: 'Signature',
      parentType: 'x', observations: 1, notes: [], textKeyConflicts: [], callLocationsTruncated: false,
    }],
    rejections: [], summary: { candidates: 1, rejections: 0, byReason: {} },
  } as any;

  it('原文里解码调用 dec(1) ↔ 还原后的 "Signature"；改过名的变量对到新名字', async () => {
    const v = await buildRestoredView({ scriptId: 's1', url: 'u', source } as any, dry, { readableNames: true });
    expect(v.code).toContain('"Signature"');
    // 原文 → 还原后
    const fwd = mapRange(v.posMap, 'input-to-gen', callAt, callAt + 6, v.code);
    expect(fwd && v.code.slice(fwd.start, fwd.end)).toBe('"Signature"');
    // 还原后 → 原文：解码出的值对回整个调用
    const gs = v.code.indexOf('"Signature"');
    const back = mapRange(v.posMap, 'gen-to-input', gs, gs + 11, source, new Map([[callAt, callAt + 6]]));
    expect(back && source.slice(back.start, back.end)).toBe('dec(1)');
    // 改过名的局部变量：原文的声明 → 还原后的新名字
    const declAt = source.indexOf('_0x3904ec =');
    const nm = mapRange(v.posMap, 'input-to-gen', declAt, declAt + '_0x3904ec'.length, v.code);
    const newName = v.code.slice(nm!.start, nm!.end);
    expect(newName).toMatch(/^[A-Za-z_$][\w$]*$/);
    expect(newName).not.toBe('_0x3904ec');
    expect(v.code).toContain('var ' + newName + ' = "Signature"');
    // 整个表达式：原文 _0x3904ec + _0x1c0044.length → 还原后的同一个表达式
    const exprAt = source.indexOf('_0x3904ec + _0x1c0044.length');
    const ex = mapRange(v.posMap, 'input-to-gen', exprAt, exprAt + '_0x3904ec + _0x1c0044.length'.length, v.code);
    expect(v.code.slice(ex!.start, ex!.end)).toMatch(/^\w+ \+ \w+\.length$/);
  });
});

describe('注释挪到行尾后位置跟着移', () => {
  it('同一行里标记后面的位置往前移；别的行不变', () => {
    const code = 'var a = 1 /*OBSN:0*/, b = 2;' + NL + 'call(b);';
    const r = moveNotesToLineEndMapped(code, ['原名 _0x1']);
    expect(r.code).toBe('var a = 1, b = 2; // 原名 _0x1' + NL + 'call(b);');
    const bOld = code.indexOf('b = 2');
    expect(r.code.slice(r.mapOffset(bOld), r.mapOffset(bOld) + 5)).toBe('b = 2');
    const callOld = code.indexOf('call');
    expect(r.code.slice(r.mapOffset(callOld), r.mapOffset(callOld) + 4)).toBe('call');
  });
});

describe('代入的值也能对回原文的整段', () => {
  it('断点字段值 _0x37c213.method ↔ "post"；折叠后的 baseURL + url ↔ 一个字符串', async () => {
    const src = [
      '(function () {',
      '  var dispatch = function (_0x37c213) {',
      '    var full = _0x37c213.baseURL + _0x37c213.url;',
      '    var tag = _0x37c213.method;',
      '    return full + tag;',
      '  };',
      '  globalThis.out = dispatch({ baseURL: "https://a.cn/api", url: "/q", method: "post" });',
      '})();',
    ].join(NL);
    const at = src.indexOf('_0x37c213)');
    const f = (field: string, value: string) => ({ declStart: at, field, value, kind: 'string' as const, pauses: 1 });
    const v = await buildRestoredView({ scriptId: 's', url: '', source: src } as any, null, { observedFields: [f('baseURL', 'https://a.cn/api'), f('url', '/q'), f('method', 'post')] });
    const ext = new Map<number, number>();
    for (let i = 0; i < v.posExtend.length; i += 2) ext.set(v.posExtend[i], v.posExtend[i + 1]);
    // 原文 → 还原后
    const m0 = src.indexOf('_0x37c213.method');
    const fwd = mapRange(v.posMap, 'input-to-gen', m0, m0 + '_0x37c213.method'.length, v.code);
    expect(fwd && v.code.slice(fwd.start, fwd.end)).toBe('"post"');
    // 还原后 → 原文：整个 _0x37c213.method
    const g0 = v.code.indexOf('"post"', v.code.indexOf('var tag'));
    const back = mapRange(v.posMap, 'gen-to-input', g0, g0 + 6, src, ext);
    expect(back && src.slice(back.start, back.end)).toBe('_0x37c213.method');
    // 折叠：baseURL + url 两个值相加折成一个字符串，两边都能对上
    const b0 = src.indexOf('_0x37c213.baseURL + _0x37c213.url');
    const fwd2 = mapRange(v.posMap, 'input-to-gen', b0, b0 + '_0x37c213.baseURL + _0x37c213.url'.length, v.code);
    expect(fwd2 && v.code.slice(fwd2.start, fwd2.end)).toBe('"https://a.cn/api/q"');
    const g1 = v.code.indexOf('"https://a.cn/api/q"');
    const back2 = mapRange(v.posMap, 'gen-to-input', g1, g1 + '"https://a.cn/api/q"'.length, src, ext);
    expect(back2 && src.slice(back2.start, back2.end)).toBe('_0x37c213.baseURL + _0x37c213.url');
  });
});
