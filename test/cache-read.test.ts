import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { cacheReadPlanFor, cacheKeyFor, type CacheKeyRecipe } from '../src/core/cache-read.js';
import { computeCapturePlan } from '../src/core/capture-plan.js';

// M 行（2026-11-28）：用户断点命中后，按 I2 第 3 条缓存证明给出的键规则，只读地从解码函数的私有缓存取值。

const num = (v: number) => ({ type: 'number', value: v }) as any;
const str = (v: string) => ({ type: 'string', value: v }) as any;

describe('cacheKeyFor：按 JS 的 + 语义算缓存键', () => {
  const r = (e: CacheKeyRecipe['e'], side: 'P+E' | 'E+P' = 'P+E', delta = -297): CacheKeyRecipe => ({ cacheName: 'c', paramIndex: 0, delta, side, e });
  it('数组元素是字符串：拼接（jsjiami：下标 - 297 + 数组首元素）', () => {
    expect(cacheKeyFor(r({ kind: 'array', arrayName: 'a', index: 0 }), [num(732), str('APtb')], str('WRFc'))).toBe('435WRFc');
  });
  it('数组元素是数字：相加', () => {
    expect(cacheKeyFor(r({ kind: 'array', arrayName: 'a', index: 0 }), [num(300)], num(9037))).toBe('9040');
  });
  it('E + P、字面量、没有 E 三种形状', () => {
    expect(cacheKeyFor(r({ kind: 'literal', value: 'x' }, 'E+P', 0), [num(5)], null)).toBe('x5');
    expect(cacheKeyFor(r(null, 'P+E', -1), [num(5)], null)).toBe('4');
  });
  it('算不出：实参不是数字、需要的数组元素缺失或被截断', () => {
    expect(cacheKeyFor(r(null), [str('5')], null)).toBeNull();
    expect(cacheKeyFor(r({ kind: 'array', arrayName: 'a', index: 0 }), [num(1)], null)).toBeNull();
    expect(cacheKeyFor(r({ kind: 'array', arrayName: 'a', index: 0 }), [num(1)], { type: 'string', value: 'x', truncated: true } as any)).toBeNull();
  });
});

describe('cacheReadPlanFor：只有可证明私有缓存的解码函数才给出读取规则', () => {
  it('hpailist-2 新归档：内层 _0x374d 的缓存规则，与页面实际的键一致（在 V8 里核对 "Signature"）', () => {
    const source = readFileSync('test/fixtures/real-ob-sites/l1-qccqcc-hangzhou/run-20261128T0454Z/script.js', 'utf8');
    const plan = cacheReadPlanFor({ scriptId: '1', source, url: 'u' }, { lineNumber: 0, columnNumber: 367 } as any);
    expect(plan?.recipe).toEqual({ cacheName: '_0x5dacbd', paramIndex: 0, delta: -297, side: 'P+E', e: { kind: 'array', arrayName: '_0x3a3ad6', index: 0 } });
    expect(plan?.assumptions.join(' | ')).toMatch(/只被轮换/);
    // 只执行归档里的解码部分（偏移 0–20828），在 V8 里按同样的规则算键：解码结果就是 "Signature"
    const ctx: any = vm.createContext({});
    ctx.window = ctx;
    vm.runInContext(source.slice(0, 20828), ctx);
    expect(vm.runInContext('_0x374d(732, "APtb")', ctx)).toBe('Signature');
  });

  it('不带缓存的纯解码函数：没有读取规则（改用禁止副作用的求值）', () => {
    const src = 'function dec(i) {\n  return ["a", "b"][i];\n}\nfunction biz() { return dec(1); }';
    const entry = computeCapturePlan(src, src.indexOf('function dec')).entry!;
    expect(cacheReadPlanFor({ scriptId: '1', source: src, url: 'u' }, entry)).toBeNull();
  });

  it('受控页 signature-case.js（归档解码部分 + 仿 _0x12a8a3 的签名流程）：同样的缓存规则', () => {
    const source = readFileSync('test-pages/signature-case.js', 'utf8');
    const plan = cacheReadPlanFor({ scriptId: '1', source, url: 'u' }, { lineNumber: 0, columnNumber: 367 } as any);
    expect(plan?.recipe.cacheName).toBe('_0x5dacbd');
  });
});
