// 2026-12-01 用户：「为什么要把两个 if 语句放同一行，源代码面板中第二个 if 是换行且缩进的」。
// 没有花括号的语句体又是 if / 循环 / try / switch 时换到下一行缩进（与 DevTools 的格式化一致）；简单语句、else if 照旧同一行；
// 只改换行和缩进：重新解析后与原文同一棵语法树。
import { describe, it, expect } from 'vitest';
import { parseCode } from '../src/core/parser.js';
import { generateCodeWithLineOrigins } from '../src/core/generator.js';
import { nestedBodyPatchApplied } from '../src/core/printer-patch.js';
import { generate } from '../src/core/transforms/_common.js';

const fmt = (src: string) => generateCodeWithLineOrigins(parseCode(src), src).code;
const shape = (code: string) => generate(parseCode(code) as any, { compact: true, comments: false }).code;

describe('没有花括号的复合语句体换行缩进', () => {
  it('打印器补丁已生效（Babel 版本对得上）', () => {
    expect(nestedBodyPatchApplied).toBe(true);
  });

  it('if 里套 if（jianyu360 那一处）：第二个 if 换行缩进，else 留在里层', () => {
    expect(fmt('function f(a,b){if(a)if(b){x()}else return;}')).toBe(
      'function f(a, b) {\n  if (a)\n    if (b) {\n      x();\n    } else return;\n}');
  });

  it('循环体、try、外层 else：复合语句换行；外层 else 回到外层缩进；else if 与简单语句照旧', () => {
    const out = fmt('function f(a,b,c){while(a)for(;;)break;if(a)try{x()}catch(e){}else y();if(a)return 1;else if(b)return 2;if(c)y();else z();}');
    expect(out).toBe([
      'function f(a, b, c) {',
      '  while (a)',
      '    for (;;) break;',
      '  if (a)',
      '    try {',
      '      x();',
      '    } catch (e) {}',
      '  else y();',
      '  if (a) return 1; else if (b) return 2;',
      '  if (c) y(); else z();',
      '}',
    ].join('\n'));
  });

  it('悬挂 else：外层有 else、里层 if 没有 else 时仍补花括号（意思不变）', () => {
    const src = 'function f(a,b){if(a)if(b)x();else{}else y()}';
    const out = fmt('function f(a,b){if(a){if(b)x()}else y()}');
    expect(out).toContain('if (a) {\n    if (b) x();\n  } else y();');
    expect(shape(fmt(src))).toBe(shape(src));
  });

  it('只改换行缩进：重新解析与原文是同一棵语法树', () => {
    for (const src of [
      'if(a)if(b)c();else d();',
      'for(;;)while(x)if(y)break;else continue;',
      'label:for(;;)if(a)break label;',
      'if(a)switch(b){case 1:break}else for(var k in o)if(k)y();',
      'do if(a)b();while(c)',
    ]) {
      expect(shape(fmt(src))).toBe(shape(src));
    }
  });
});
