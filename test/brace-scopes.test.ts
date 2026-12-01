import { describe, it, expect } from 'vitest';
import { findBracePairs, lineStarts, scopeGuides } from '../src/core/brace-scopes.js';

// R 行：代码栏的大括号配对与作用域竖线只按显示的文本扫描，字符串、注释、正则、模板文字里的大括号不参与配对

describe('findBracePairs', () => {
  it('截图里的 do { … } while：外层 do 与内层 if 各自配对', () => {
    const code = [
      'do {',
      '  x = f(1, "#V@t");',
      '  if (g(x)) {',
      '    break;',
      '  }',
      '  var y = x.slice(-2);',
      '} while (h(x, ""));',
    ].join('\n');
    const pairs = findBracePairs(code);
    expect(pairs).toHaveLength(2);
    const [outer, inner] = pairs;
    expect(code.slice(outer.open - 3, outer.open + 1)).toBe('do {');
    expect(code.slice(outer.close, outer.close + 7)).toBe('} while');
    expect(code.slice(inner.open - 2, inner.open + 1)).toBe(') {');
    expect(code.split('\n')[4].trim()).toBe('}');
    expect(inner.close).toBe(code.indexOf('  }\n') + 2);
  });

  it('字符串、注释里的大括号不配对', () => {
    const code = `var a = "{"; var b = '}{'; // { 行注释\n/* } 块注释 { */ function f() { return "}"; }`;
    const p = findBracePairs(code);
    expect(p).toHaveLength(1);
    expect(code.slice(p[0].open - 3, p[0].open + 1)).toBe('() {');
    expect(p[0].close).toBe(code.length - 1);
  });

  it('正则里的大括号不配对；除号不当成正则', () => {
    const code = 'function f(s) { var r = /\\{[}{]+/g; var q = a / b / c; return s.replace(/}/, "") }';
    const p = findBracePairs(code);
    expect(p).toHaveLength(1);
    expect(p[0].open).toBe(code.indexOf('{'));
    expect(p[0].close).toBe(code.length - 1);
    // return 之后是正则
    expect(findBracePairs('if (x) { return /{/.test(s); }')).toHaveLength(1);
    // ) 之后是除号：除号后面的 { } 照常配对
    expect(findBracePairs('var z = (a) / 2; if (z) { y(); }')).toHaveLength(1);
  });

  it('模板字符串：文字里的大括号不配对，${} 插值边界不算一对，插值里的对象字面量照常配对', () => {
    const code = 'var s = `a { b } ${ f({ k: 1 }) } c }`; if (s) { t(); }';
    const p = findBracePairs(code);
    expect(p.map((x) => code.slice(x.open, x.close + 1))).toEqual(['{ k: 1 }', '{ t(); }']);
  });

  it('嵌套模板与转义', () => {
    const code = 'x = `${ `${ {a:1}.a }` }`; y = "\\"{"; { z(); }';
    const p = findBracePairs(code);
    expect(p).toHaveLength(2);
    expect(code.slice(p[0].open, p[0].close + 1)).toBe('{a:1}');
    expect(code.slice(p[1].open, p[1].close + 1)).toBe('{ z(); }');
  });

  it('多余的右括号、缺少右括号：忽略，不影响其他配对', () => {
    expect(findBracePairs('} { a(); } }')).toEqual([{ open: 2, close: 9 }]);
    expect(findBracePairs('{ { b(); }')).toEqual([{ open: 2, close: 9 }]);
  });

  it('没闭合的字符串只到行尾，不吞掉后面行的括号', () => {
    const code = 'var s = "abc\n{ x(); }';
    expect(findBracePairs(code)).toHaveLength(1);
  });
});

describe('scopeGuides', () => {
  it('竖线画在 { 所在行的缩进列，从下一行到 } 的上一行；相邻行没有竖线', () => {
    const code = ['function f() {', '  if (a) {', '    b();', '  }', '  if (c) {', '  }', '}'].join('\n');
    const starts = lineStarts(code);
    const pairs = findBracePairs(code);
    const g = scopeGuides(code, pairs, starts);
    expect(g).toEqual([
      { pair: 0, col: 0, fromLine: 1, toLine: 5 },
      { pair: 1, col: 2, fromLine: 2, toLine: 2 },
    ]);
  });

  it('制表符按 tabSize 展开', () => {
    const code = '\tif (a) {\n\t\tb();\n\t}';
    const g = scopeGuides(code, findBracePairs(code), lineStarts(code), 4);
    expect(g).toEqual([{ pair: 0, col: 4, fromLine: 1, toLine: 1 }]);
  });
});

// 2026-12-01 用户：点前或后一个括号加阴影，() [] 与 {} 一样
import { findParenPairs } from '../src/core/brace-scopes.js';
describe('圆括号、方括号配对', () => {
  it('嵌套配对；字符串、注释、正则、模板文字里的不算', () => {
    const code = 'f(a[1], "(", /\)/, `[${g(2)}`) // ) ]\n';
    const { opens, closes } = findParenPairs(code);
    const pairs = Array.from(opens, (o, k) => code[o] + o + '-' + code[closes[k]] + closes[k]);
    // 按右括号的位置排：a[1]、g(2)、f(…)
    expect(pairs).toEqual(['[3-]5', '(23-)25', '(1-)28']);
  });
});
