// 2026-11-30 用户：「把逗号表达式每一项放一行」（与 Chrome Sources 的格式化相近）。只改换行与缩进，不改代码
import { describe, it, expect } from 'vitest';
import vm from 'node:vm';
import { parseCode } from '../src/core/parser.js';
import { generateCode } from '../src/core/generator.js';
import _generate from '@babel/generator';

const gen = (src: string) => generateCode(parseCode(src));
const generate: any = typeof _generate === 'function' ? _generate : (_generate as any).default;

describe('逗号表达式每项一行', () => {
  it('return 与括号里的逗号表达式：第一项接在原位置，其余各占一行、多缩进一级', () => {
    const out = gen('function f(a){ return y(a), a.b = c(a.b), a; }');
    expect(out).toBe(['function f(a) {', '  return y(a),', '    a.b = c(a.b),', '    a;', '}'].join('\n'));
  });

  it('for 头部的逗号表达式、(0, obj.m)(…) 与 (0, eval)(…) 保持一行', () => {
    const out = gen('for (i = 0, j = 1; i < 3; i++, j++) {} (0, obj.m)(1); (0, eval)("x");');
    expect(out).toContain('for (i = 0, j = 1; i < 3; i++, j++) {}');
    expect(out).toContain('(0, obj.m)(1);');
    expect(out).toContain('(0, eval)("x");');
  });

  it('紧凑模式不换行；格式化前后运行结果相同', () => {
    const src = 'var log = []; function f(a){ return log.push(1), a > 0 ? (log.push(2), a) : (log.push(3), -a); } var out = f(2) + f(-3) + log.join("");';
    expect(generate(parseCode(src), { compact: true }).code).not.toContain('\n');
    const run = (code: string) => { const c: any = {}; vm.createContext(c); vm.runInContext(code, c); return c.out; };
    expect(run(gen(src))).toBe(run(src));
  });
});
