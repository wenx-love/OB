// 左栏选中表达式、鼠标停在上面显示此刻的值（2026-12-01 用户）：求什么、在哪一帧求。
// Run: npx vitest run test/selection-eval.test.ts
import { describe, it, expect } from 'vitest';
import { parseCode } from '../src/core/parser.js';
import { planSelectionEval, type FrameAt } from '../src/core/selection-eval.js';

// 原文是压缩的写法，左栏显示的是格式化后的写法（空格不同）
const SRC = '(function(){var o={a:function(x,y){return x!=y}},dec=function(i){return"a"},m=2,x="outer";var f=function(){debugger;return o[dec(1)](m,0)};var g=function(x){return x+this.k};f();})();';
const ast = () => parseCode(SRC);
const at = (s: string) => SRC.indexOf(s);
const whole = (text: string, anchor: string) => ({ text, approxStart: at(anchor), windowStart: 0, windowEnd: SRC.length });
const pausedInF: FrameAt[] = [{ index: 0, offset: at('debugger') }, { index: 1, offset: at('f();') }];
const decoded = [{ start: at('dec(1)'), end: at('dec(1)') + 'dec(1)'.length, text: '"a"' }];

describe('选中的表达式：在哪一帧、求什么', () => {
  it('格式化后的写法也能对上原文；已解码的调用先换成值；在断点所在的帧求', () => {
    const r = planSelectionEval(ast(), SRC, whole('o[dec(1)](m, 0)', 'o[dec(1)]'), pausedInF, decoded);
    expect(r).toEqual({ ok: true, start: at('o[dec(1)]'), end: at('o[dec(1)]') + 'o[dec(1)](m,0)'.length, frameIndex: 0, expression: '(o[("a")](m,0))', substituted: 1 });
  });

  it('外层的变量：从断点所在的帧看得到，同样在栈顶求', () => {
    const r = planSelectionEval(ast(), SRC, whole('m', 'm=2'), pausedInF, []);
    expect(r.ok && r.frameIndex).toBe(0);
  });

  it('别的函数的形参被同名变量遮蔽：不求，说明原因', () => {
    // g 的形参 x 此刻不存在；断点所在的帧里 x 是外层的 "outer"
    const r = planSelectionEval(ast(), SRC, { text: 'x + this.k', approxStart: at('x+this.k'), windowStart: at('x+this.k'), windowEnd: at('x+this.k') + 8 }, pausedInF, []);
    expect(r.ok).toBe(false);
    expect(!r.ok && r.reason).toMatch(/x 在暂停的帧里看不到/);
  });

  it('this：只在它所在的函数正暂停时求', () => {
    const r = planSelectionEval(ast(), SRC, { text: 'this.k', approxStart: at('this.k'), windowStart: at('this.k'), windowEnd: at('this.k') + 6 }, pausedInF, []);
    expect(!r.ok && r.reason).toMatch(/this/);
  });

  it('赋值、半个表达式不求', () => {
    expect(planSelectionEval(ast(), SRC, whole('m = 3', 'm=2'), pausedInF, []).ok).toBe(false);
    const half = planSelectionEval(ast(), SRC, whole('o[dec(1)](m,', 'o[dec(1)]'), pausedInF, []);
    expect(!half.ok && half.reason).toMatch(/不是一个完整的表达式/);
  });

  it('块里的 let：断点就在那个块里时看得到', () => {
    const src = '(function(){var f=function(){{let k=1;debugger;k+1}};f();})();';
    const r = planSelectionEval(parseCode(src), src, { text: 'k + 1', approxStart: src.indexOf('k+1'), windowStart: 0, windowEnd: src.length }, [{ index: 0, offset: src.indexOf('debugger') }], []);
    expect(r.ok && r.expression).toBe('(k+1)');
  });

  it('只用到全局变量：断点停在别的脚本里也能求（栈顶）', () => {
    const src = 'var z=Math.max(1,2);';
    const r = planSelectionEval(parseCode(src), src, { text: 'Math.max(1, 2)', approxStart: 6, windowStart: 0, windowEnd: src.length }, [{ index: 0, offset: null }], []);
    expect(r.ok && r.frameIndex).toBe(0);
  });
});
