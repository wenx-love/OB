import { describe, it, expect } from 'vitest';
import { runInNewContext } from 'node:vm';
import { buildRestoredView } from '../src/core/restored-view.js';

// 2026-11-28 Codex 独立复核（scripts/p47-independent-review.mjs）找到的反例，以及同类的相邻情况。
// 判据：原文与还原视图在同一个全新的 vm 上下文中执行，结果（值或错误类型）必须相同。

function run(source: string): unknown {
  try {
    return { value: runInNewContext(source, {}, { timeout: 1000 }) };
  } catch (e) {
    return { error: (e as Error).name };
  }
}

const view = (source: string) => buildRestoredView({ scriptId: 's', url: 's.js', source } as any, null);

describe('还原视图：条件表达式与指令序言不改变语义', () => {
  const cases: [string, string][] = [
    // Codex 复核的反例
    ['方法调用的 this', 'const o = {m(){return this === o}}; (true ? o.m : 0)()'],
    ['delete 的操作数', 'const o = {x:1}; delete (true ? o.x : 0); "x" in o'],
    ['typeof 未声明标识符', 'typeof (true ? missingBinding : 0)'],
    ['折叠出 "use strict"', 'function f(){"use " + "strict"; return this === undefined;} f()'],
    // 同类
    ['可选调用的 this', 'const o = {m(){return this === o}}; (false ? 0 : o.m)?.()'],
    ['标签模板的 this', 'const o = {m(){return this === o}}; (true ? o.m : 0)`x`'],
    ['计算属性调用的 this', 'const o = {m(){return this === o}}; (true ? o["m"] : 0)()'],
    ['间接 eval 保持间接', 'var v = "global"; function f(){ var v = "local"; return (true ? eval : 0)("v"); } f()'],
    ['with 中的标识符调用', 'var o = {m(){return this === o}}; with (o) { (true ? m : 0)() }'],
    ['delete 全局绑定', 'globalThis.g = 1; delete (true ? g : 0); typeof g'],
    ['折叠的字符串延长序言', 'function f(){"a" + "b"; "use strict"; return this === undefined;} f()'],
    ['删除 if 后露出 "use strict"', 'function f(){ if (false) { x(); } "use strict"; return this === undefined;} f()'],
    ['取分支后露出 "use strict"', 'function f(){ true ? "use strict" : 0; return this === undefined;} f()'],
    ['脚本顶层', '"use " + "strict"; (function(){ return this === undefined; })()'],
    ['if 中的函数声明', 'var r = typeof f; if (true) function f(){} [r, typeof f]'],
  ];
  for (const [name, source] of cases) {
    it(name, async () => {
      const v = await view(source);
      expect(run(v.code)).toEqual(run(source));
    });
  }

  it('普通取值位置不加 (0, x)，只在引用敏感的位置加', async () => {
    const v = await view('var a = true ? o.m : 0; f(true ? o.m : 0); (true ? o.m : 0)();');
    expect(v.code).toContain('var a = o.m;');
    expect(v.code).toContain('f(o.m);');
    expect(v.code).toContain('(0, o.m)();');
  });
});

describe('还原视图：各种行终止符下的原文位置', () => {
  for (const [name, nl] of [['LF', '\n'], ['CRLF', '\r\n'], ['CR', '\r'], ['U+2028', ' '], ['U+2029', ' ']]) {
    it(name, async () => {
      const second = 'const t = "😀"; const n = 1 + 2;';
      const v = await view('const a=0;' + nl + nl + second);
      const c = v.changes.find((x) => x.rule === 'fold-literals')!;
      expect({ line: c.line, column: c.column, original: c.original, exact: c.exact }).toEqual({ line: 3, column: second.indexOf('1 + 2'), original: '1 + 2', exact: true });
    });
  }
});
