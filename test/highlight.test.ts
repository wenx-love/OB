// 代码栏语法高亮（2026-11-28）：只包标签、不改字符；各类记号分对。
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { highlightLines } from '../src/extension/devtools/highlight.js';
import { parseCode } from '../src/core/parser.js';
import { generateCode } from '../src/core/generator.js';

const strip = (html: string): string => html.replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
const tokens = (html: string, cls: string): string[] => Array.from(html.matchAll(new RegExp('<span class="' + cls + '">([^<]*)</span>', 'g')), (m) => strip(m[1]));

describe('highlightLines', () => {
  it('各类记号：关键字、字符串、数字、注释、正则、函数名、属性', () => {
    const [h] = highlightLines(['var a = obj.prop + fn(0x1F, "s\\"t") / 2; if (re.test(/a[/]b/gi)) return this.x; // note']);
    expect(tokens(h, 'tk-kw')).toEqual(['var', 'if', 'return', 'this']);
    expect(tokens(h, 'tk-str')).toEqual(['"s\\"t"']);
    expect(tokens(h, 'tk-num')).toEqual(['0x1F', '2']);
    expect(tokens(h, 'tk-re')).toEqual(['/a[/]b/gi']);
    expect(tokens(h, 'tk-fn')).toEqual(['fn', 'test']);
    expect(tokens(h, 'tk-prop')).toEqual(['prop', 'x']);
    expect(tokens(h, 'tk-com')).toEqual(['// note']);
  });

  it('跨行：多行注释、模板字符串', () => {
    const h = highlightLines(['a = 1; /* start', 'middle', 'end */ b = `x', 'y${z}`; c = 2;']);
    expect(tokens(h[1], 'tk-com')).toEqual(['middle']);
    expect(tokens(h[2], 'tk-com')).toEqual(['end */']);
    expect(tokens(h[3], 'tk-num')).toEqual(['2']);
  });

  it('引号在行尾：模板从下一行续上，不丢字符', () => {
    const lines = ['x = `', 'body`; y = 1;'];
    const h = highlightLines(lines);
    expect(h.map(strip)).toEqual(lines);
    expect(tokens(h[0], 'tk-str')).toEqual(['`']);
    expect(tokens(h[1], 'tk-str')).toEqual(['body`']);
  });

  it('除号不当成正则：a / b / c、x) / 2', () => {
    const [h] = highlightLines(['r = a / b / c + (x) / 2;']);
    expect(tokens(h, 'tk-re')).toEqual([]);
  });

  it('不增删字符：真实归档格式化后的每一行去掉标签后与原行逐字相同', () => {
    const src = readFileSync('test/fixtures/real-ob-sites/l1-qccqcc-hangzhou/run-20261128T0454Z/script.js', 'utf8');
    const lines = generateCode(parseCode(src)).split('\n');
    const html = highlightLines(lines);
    expect(html).toHaveLength(lines.length);
    const bad = lines.findIndex((l, i) => strip(html[i]) !== l);
    expect(bad).toBe(-1);
    // 原始压缩脚本（一整行很长）也一样
    const raw = src.split('\n');
    const rawHtml = highlightLines(raw);
    expect(raw.every((l, i) => strip(rawHtml[i]) === l)).toBe(true);
  });
});

// 2026-11-30 用户：「太长就省略号」。右栏用 CSS 把 tk-long 收起成省略号；这里只确认标记对、字符一个不少
describe('太长的字符串标成 tk-long', () => {
  it('超过 80 个字符的普通字符串：除收尾引号外放进 tk-long，文本不变；短字符串、模板不标', () => {
    const long = '"' + 'A'.repeat(100) + '"';
    const line = 'var k = ' + long + ', s = "short", t = `' + 'B'.repeat(100) + '`;';
    const [h] = highlightLines([line]);
    expect(strip(h)).toBe(line);
    const m = h.match(/<span class="tk-str tk-long"[^>]*>([^<]*)<\/span><span class="tk-str">"<\/span>/);
    expect(m && m[1]).toBe('"' + 'A'.repeat(100));
    expect(h.match(/tk-long/g)!.length).toBe(1);
    expect(tokens(h, 'tk-str')).toContain('"short"');
  });
});
