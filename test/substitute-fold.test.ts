// 代入定值后的常量折叠（2026-12-01 用户：qccqcc 的 if (!_0x2e25c3 && _0x33c494 != 0)「能不能直接改成 if (true)」）。
// Run: npx vitest run test/substitute-fold.test.ts
import { describe, it, expect } from 'vitest';
import vm from 'node:vm';
import { buildRestoredView } from '../src/core/restored-view.js';

const NL = String.fromCharCode(10);
const run = (code: string) => { const c: any = {}; vm.createContext(c); vm.runInContext(code, c); return JSON.stringify(c.out); };
const view = async (src: string, fixedValues: { declStart: number; value: string; kind: 'string' | 'number' | 'boolean' }[]) =>
  buildRestoredView({ scriptId: 's', url: '', source: src } as any, null, { fixedValues });

describe('定值代入后折叠：if (true)', () => {
  // qccqcc 的形状：IIFE 顶部同一条 var 里的标志与模式，之后从未重新赋值；请求函数里按它们选分支
  const src = [
    '(function () {',
    '  var _0x50a076 = typeof window === "undefined", _0x2e25c3 = _0x50a076 && 1 > 7, _0x33c494 = 2,',
    '    send = function (body) {',
    '      var out;',
    '      if (!_0x2e25c3 && _0x33c494 != 0) { out = "enc:" + body; } else { out = body; }',
    '      return [out, _0x2e25c3 || body, _0x33c494 * 3 + 1, !_0x2e25c3 && check(body)];',
    '    },',
    '    check = function (b) { return b.length; };',
    '  globalThis.out = send("abc");',
    '})();',
  ].join(NL);
  // _0x2e25c3 由 typeof window 算出（运行时输入）：两次页面加载读到同一个值（stable）才换；_0x33c494 = 2 是字面量，直接换
  const fv = (loads: 'stable' | 'unconfirmed' | 'differs' = 'stable') => [
    { declStart: src.indexOf('_0x2e25c3 ='), value: 'false', kind: 'boolean' as const, loads },
    { declStart: src.indexOf('_0x33c494 ='), value: '2', kind: 'number' as const },
  ];

  it('变量换成值、条件折成 true；分支保留；|| 选出另一边；算术折成数字；true && x 折成 x；执行结果不变', async () => {
    const v = await view(src, fv());
    expect(v.code).toContain('if (true) {');
    expect(v.code).toContain('} else {');
    expect(v.code).toContain('return [out, body, 7, check(body)];');
    // 声明保留
    expect(v.code).toMatch(/_0x2e25c3 = _0x50a076 && false/);
    expect(v.changes.some((c: any) => c.rule === 'constant-fold' && c.original === '!false && 2 != 0' && /化简为 true/.test(c.replaced))).toBe(true);
    expect(run(v.code)).toBe(run(src));
  });

  it('还原视图给出代码证明不变的变量与来源（面板据此交回读到的值、跨页面加载比较）', async () => {
    const v = await view(src, []);
    const at = (name: string) => v.fixedBindings.find((b: any) => b.declStart === src.indexOf(name));
    expect(at('_0x50a076 =')).toEqual({ declStart: src.indexOf('_0x50a076 ='), source: 'page', input: 'window' });
    expect(at('_0x2e25c3 =')).toMatchObject({ source: 'page', input: 'window' });
    expect(at('_0x33c494 =')).toEqual({ declStart: src.indexOf('_0x33c494 ='), source: 'code' });
    // 形参、函数里的局部变量不算
    expect(at('out;')).toBeUndefined();
  });

  it('来自页面的值只读到一次：照换（第一次命中就替换），声明后写明会撤回', async () => {
    const v = await view(src, fv('unconfirmed'));
    expect(v.code).toContain('if (true) {');
    expect(v.code).toContain('来自页面提供的 window：按断点读到的值直接替换（重新加载页面读到不同的值会撤回）');
    expect(run(v.code)).toBe(run(src));
  });

  it('重新加载页面读到不同的值：不换，声明后写明；字面量照换，条件里 X && true 化简成 X', async () => {
    const v = await view(src, fv('differs'));
    expect(v.code).toContain('if (!_0x2e25c3) {');
    expect(v.code).toContain('每次加载页面都不同（来自 window），不换成值');
    expect(v.code).toContain('return [out, _0x2e25c3 || body, 7, !_0x2e25c3 && check(body)];');
    expect(run(v.code)).toBe(run(src));
  });

  it('不是 IIFE 里的变量：读到值也不换', async () => {
    const s2 = 'var _0xg = false; globalThis.out = !_0xg && 1;';
    const v = await view(s2, [{ declStart: s2.indexOf('_0xg ='), value: 'false', kind: 'boolean' }]);
    expect(v.code).toContain('!_0xg && 1');
  });

  it('不折会改变结果的写法：NaN、-0、还有变量的运算', async () => {
    const s3 = ['(function () {', '  var a = 0, b = "x", f = function (y) { return [a / a, -a, b + y, a - y]; };', '  globalThis.out = f(1);', '})();'].join(NL);
    const v = await view(s3, [{ declStart: s3.indexOf('a = 0'), value: '0', kind: 'number' }, { declStart: s3.indexOf('b = "x"'), value: 'x', kind: 'string' }]);
    expect(v.code).toContain('return [0 / 0, -0, "x" + y, 0 - y];');
    expect(run(v.code)).toBe(run(s3));
  });
});
