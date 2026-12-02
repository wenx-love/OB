// 2026-12-02 3conline plugin-locate（用户在解码函数里下断点）：第一次停下时页面还在旋转字符串数组，数组摘要与沙箱旋转后的不同，
// 原来一个值也补不出来。页面此刻的数组是沙箱结果的循环移位（同一组字符串）、并且还没转过沙箱停下的位置时，沙箱的值就是旋转结束后页面会算出的值。
// 合成用例（obfuscator.io 的写法），只在 node:vm 里运行自己写的代码。
// Run: npx vitest run test/sandbox-rotation-progress.test.ts
import { describe, it, expect } from 'vitest';
import vm from 'node:vm';
import { initialArrayHashes, rotationProgress, STATE_HASHES_FN, planSandboxProgram, buildSandboxCheck } from '../src/core/sandbox-decode.js';

const NL = String.fromCharCode(10);
const WORDS = Array.from({ length: 20 }, (_, i) => 'w' + i + '_' + String.fromCharCode(97 + i));
// 第 3 项写成数字开头的串，旋转结束条件是 parseInt(d(0)) === 7（转到它在最前面时停下）
WORDS[3] = '7xyz';
const ARRAY = 'function _0xarr(){var s=' + JSON.stringify(WORDS) + ';_0xarr=function(){return s;};return _0xarr();}';
const DEC = 'function _0xdec(i){var a=_0xarr();return a[i];}';
const ROT_LEFT = "(function(f,t){var a=f();while(!![]){try{if(parseInt(_0xdec(0))===t)break;else a['push'](a['shift']());}catch(e){a['push'](a['shift']());}}}(_0xarr,7));";
const ROT_RIGHT = "(function(f,t){var a=f();while(!![]){try{if(parseInt(_0xdec(0))===t)break;else a['unshift'](a['pop']());}catch(e){a['unshift'](a['pop']());}}}(_0xarr,7));";
const SRC = [ARRAY, DEC, ROT_LEFT, 'out = _0xdec(1);'].join(NL);
const hashesInVm = (arr: string[]): string[] => (vm.runInNewContext('(' + STATE_HASHES_FN + ')(a)', { a: arr }) as string).split(',');
const rot = (arr: string[], k: number): string[] => arr.map((_, i) => arr[(i + k) % arr.length]);

describe('断点停在旋转字符串数组的过程中', () => {
  it('原文数组的逐项哈希与页面里算的（STATE_HASHES_FN）一致；旋转方向是 push(shift()) 才给', () => {
    const init = initialArrayHashes(SRC, '_0xarr()');
    expect(init).toEqual(hashesInVm(WORDS));
    expect(initialArrayHashes([ARRAY, DEC, ROT_RIGHT].join(NL), '_0xarr()')).toBeNull();
    expect(initialArrayHashes(SRC, '_0xother()')).toBeNull();
  });

  it('进度：页面转了 2 格、沙箱共转 3 格 → 可信；页面已转过沙箱停下的位置、或不是同一组字符串 → 不信', () => {
    const init = hashesInVm(WORDS);
    const fin = hashesInVm(rot(WORDS, 3));
    expect(rotationProgress(init, fin, hashesInVm(rot(WORDS, 2)))).toEqual({ done: 2, total: 3 });
    expect(rotationProgress(init, fin, hashesInVm(rot(WORDS, 0)))).toEqual({ done: 0, total: 3 });
    expect(rotationProgress(init, fin, fin)).toEqual({ done: 3, total: 3 });
    expect(rotationProgress(init, fin, hashesInVm(rot(WORDS, 5)))).toBeNull();
    const other = WORDS.slice();
    other[10] = 'changed';
    expect(rotationProgress(init, fin, hashesInVm(rot(other, 1)))).toBeNull();
    expect(rotationProgress(init, fin, init.slice(1))).toBeNull();
  });

  it('沙箱核对带回旋转结束后数组的逐项哈希：正是原文数组转了 3 格（parseInt("7xyz") === 7 时停下）', () => {
    const plan = planSandboxProgram(SRC, '_0xdec');
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    expect(plan.stateExpr).toBe('_0xarr()');
    const res = JSON.parse(vm.runInNewContext(buildSandboxCheck(plan, ['_0xdec(1)']), {}) as string);
    expect(res.hashes.split(',')).toEqual(hashesInVm(rot(WORDS, 3)));
    expect(res.values).toEqual([WORDS[4]]);
    const p = rotationProgress(initialArrayHashes(SRC, plan.stateExpr!)!, res.hashes.split(','), hashesInVm(rot(WORDS, 1)));
    expect(p).toEqual({ done: 1, total: 3 });
  });
});
