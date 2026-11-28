// N 行右栏集成（Codex 实现，Opus 接手补测）与断点跳转用的行映射（2026-11-28）。
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { buildRestoredView } from '../src/core/restored-view.js';
import { generateCodeWithLineOrigins, generateCode, lineStartOffsets } from '../src/core/generator.js';
import { parseCode } from '../src/core/parser.js';

const SIG = readFileSync('test-pages/signature-case.js', 'utf8');
const script = (source: string) => ({ scriptId: 's', source, url: 'http://t/signature-case.js', startLine: 0, startColumn: 0 });

/** 行映射里不晚于 offset 的最近一行（与面板里的查找规则相同） */
function lineFor(origins: number[], offset: number): number {
  let best = -1;
  let bestOff = -1;
  origins.forEach((o, i) => { if (o >= 0 && o <= offset && o > bestOff) { best = i; bestOff = o; } });
  return best;
}

describe('generateCodeWithLineOrigins：生成结果不变，每行对到输入位置', () => {
  it('与 generateCode 输出相同；每行的映射偏移就是该行第一条语句在输入里的起点', () => {
    const src = 'var a=1;function f(){if(a){return 2}else{a=3}}\nf();';
    const g = generateCodeWithLineOrigins(parseCode(src), src);
    expect(g.code).toBe(generateCode(parseCode(src)));
    const lines = g.code.split('\n');
    expect(g.lineOrigins).toHaveLength(lines.length);
    expect(src.slice(g.lineOrigins[lines.indexOf('    a = 3;')])).toMatch(/^a=3/);
    expect(src.slice(g.lineOrigins[lines.indexOf('f();')])).toMatch(/^f\(\);/);
  });

  it('CRLF 与单独 CR 换行时偏移仍按 Babel 的行号计算', () => {
    const src = 'var a = 1;\r\nvar b = 2;\rvar c = 3;';
    const g = generateCodeWithLineOrigins(parseCode(src), src);
    expect(g.lineOrigins.map((o) => src.slice(o, o + 5))).toEqual(['var a', 'var b', 'var c']);
    expect(lineStartOffsets(src)).toEqual([0, 12, 23]);
  });
});

describe('还原视图：固定调度展开（fixed-dispatch）与行映射', () => {
  it('signature-case：_0x12a8a3 在右栏按 2、5 展开；记录里的位置都是原文坐标；V8 执行结果不变', async () => {
    const view = await buildRestoredView(script(SIG), null);
    const fn = view.code.slice(view.code.indexOf('var _0x12a8a3'), view.code.indexOf('window.nextPage'));
    expect(fn).not.toMatch(/switch\s*\(/);
    const ch = view.changes.find((c) => c.rule === 'fixed-dispatch' && c.dispatch?.orderTable.join('|') === '2|5');
    expect(ch).toBeDefined();
    expect(ch!.exact).toBe(true);
    expect(ch!.original.startsWith('while (!![]) {')).toBe(true);
    const stmts = ch!.dispatch!.segments.flatMap((s) => s.statements.map((r) => SIG.slice(r.start!, r.end!)));
    expect(stmts[1]).toBe('var _0x31841d = _0x5d5442.sign() + "|" + _0x31598b;');
    const ctxA: any = {}; ctxA.window = ctxA;
    const ctxB: any = {}; ctxB.window = ctxB;
    expect(vm.runInNewContext(view.code + '\n;nextPage()', ctxB)).toBe(vm.runInNewContext(SIG + '\n;nextPage()', ctxA));
  });

  it('断点位置对到右栏：原文里 case "5" 的那条语句，在展开后的右栏里也找得到同一行', async () => {
    const view = await buildRestoredView(script(SIG), null);
    expect(view.lineOrigins).toHaveLength(view.code.split('\n').length);
    const bp = SIG.indexOf('var _0x31841d = _0x5d5442.sign()');
    const line = lineFor(view.lineOrigins, bp);
    expect(view.code.split('\n')[line].trim()).toBe('var _0x31841d = _0x5d5442.sign() + "|" + _0x31598b;');
    // 展开后语句顺序变了（case 体被移出 switch），映射仍对到原文同一位置
    expect(view.lineOrigins[line]).toBe(bp);
  });

  it('同一函数里断点之后的语句也对到右栏同一行', async () => {
    const view = await buildRestoredView(script(SIG), null);
    const bp = SIG.indexOf('var _0x4e7f01 = _0x29ae5c(475, "Yjs6");');
    expect(view.code.split('\n')[lineFor(view.lineOrigins, bp)].trim()).toBe('var _0x4e7f01 = _0x29ae5c(475, "Yjs6");');
  });

  it('保留原结构的调度循环给出原因（dispatchRejections，原文坐标）', async () => {
    const src = '(function () {\n  var o = "0|1".split("|"), i = 0;\n  o[0] = "1";\n  while (true) { switch (o[i++]) { case "0": f(); continue; case "1": g(); continue; } break; }\n})';
    const view = await buildRestoredView(script(src), null);
    expect(view.dispatchRejections.map((r) => r.code)).toEqual(['order-rewritten']);
    expect(view.dispatchRejections[0].line).toBe(4);
    expect(view.code).toMatch(/switch \(/);
  });
});
