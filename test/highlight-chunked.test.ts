// 2026-11-30：大文件分批高亮（panel.ts 的 highlightLater）必须与一次高亮全部行逐字相同：跨块的多行注释、模板字符串、续行字符串、正则判断都靠传下去的状态
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { highlightLines, highlightLinesFrom, HIGHLIGHT_START } from '../src/extension/devtools/highlight.js';

const chunked = (lines: string[], size: number): string[] => {
  let state = HIGHLIGHT_START;
  const out: string[] = [];
  for (let i = 0; i < lines.length; i += size) {
    const r = highlightLinesFrom(lines.slice(i, i + size), state);
    out.push(...r.html);
    state = r.state;
  }
  return out;
};

describe('分批高亮与一次高亮相同', () => {
  it('块边界落在多行注释、模板字符串、续行字符串里，以及边界前后的正则 / 除号', () => {
    const lines = [
      'var a = 1 / 2; /* 多行注释', '  还在注释里', '*/ var t = `模板', '${a} 还在模板', '`;',
      "var s = 'abc\\", "def'; var r = x", '/ 2 / g; return /re/g.test(s);', 'obj.return / 3;',
    ];
    for (const size of [1, 2, 3, 4]) expect(chunked(lines, size)).toEqual(highlightLines(lines));
  });

  it('本仓库的源码（数千行）按 200 行一块分批，结果与一次高亮逐行相同', () => {
    const dir = 'src/extension/devtools/';
    const text = readdirSync(dir).filter((f) => f.endsWith('.ts')).map((f) => readFileSync(dir + f, 'utf8')).join('\n');
    const lines = text.split('\n');
    expect(lines.length).toBeGreaterThan(3000);
    expect(chunked(lines, 200)).toEqual(highlightLines(lines));
  });
});
