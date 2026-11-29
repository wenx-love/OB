// 生成多断点受控页 test-pages/multi-bp-case.{js,html}（2026-11-29，Q 行）。
// 前半段与 signature-case.js 相同：hpailist-2 新归档偏移 0–20828 的原文（字符串数组、旋转、自替换解码函数 _0x374d）。
// 后半段：把归档里的解码调用实参搬进若干生成的函数（加载时全部执行，断点时缓存里有这些值，自动分析要读、要应用，耗时与真实页面同一量级），
// 再加两个函数 stepA、stepB，用户在两处各下一个断点：
//   stepA 里 (732,"APtb") 先执行，断点停在它之后；stepB 里 (475,"Yjs6") 在第一个断点之后、第二个断点之前才执行。
// 生成函数里不放下标 475 的调用：第一个断点时缓存里不能有 stepB 的值，只有分析第二个断点才能读到。
// 运行：npx tsx scripts/make-multi-bp-case.mts
import { readFileSync, writeFileSync } from 'node:fs';
import vm from 'node:vm';

const ARCHIVE = 'test/fixtures/real-ob-sites/l1-qccqcc-hangzhou/run-20261128T0454Z/script.js';
const src = readFileSync(ARCHIVE, 'utf8');
const sig = readFileSync('test-pages/signature-case.js', 'utf8');
const cut = sig.indexOf('// ↓ 以下仿照原脚本');
if (cut < 0) throw new Error('signature-case marker');
const prefix = sig.slice(0, cut);
const calls: string[] = [];
const re = /_0x[0-9a-f]{4,6}\((\d+),("(?:[^"\\]|\\.)*")\)/g;
let m: RegExpExecArray | null;
const body = src.slice(20828);
while ((m = re.exec(body))) if (m[1] !== '475') calls.push(m[1] + ',' + m[2]);
const PER_FN = 20;
const fns: string[] = [];
const runs: string[] = [];
for (let i = 0; i * PER_FN < calls.length; i++) {
  const part = calls.slice(i * PER_FN, (i + 1) * PER_FN);
  const alias = '_0xa' + (1000 + i).toString(16);
  fns.push(`  var gen${i} = function () { var ${alias} = _0x28f994; return [${part.map((c) => `${alias}(${c})`).join(', ')}]; };`);
  runs.push(`gen${i}()`);
}
const tail = [
  '// ↓ 多断点受控页（multi-bp-case，Q 行）：' + fns.length + ' 个生成函数（共 ' + calls.length + ' 个解码调用，实参取自归档，不含下标 475），加载时全部执行；',
  '// 用户在 stepA 的 var _0x6a2 一行和 stepB 的 var _0x6b2 一行各下一个断点，命中第一个后马上继续，页面接着停在第二个。',
  '(function () {',
  '  var _0x28f994 = _0x374d;',
  ...fns,
  '  window.__genResults = [' + runs.join(', ') + '];',
  '  var stepA = function (_0x51a0) {',
  '    var _0x2c11 = _0x28f994;',
  '    var _0x6a1 = _0x2c11(732, "APtb");',
  '    var _0x6a2 = _0x51a0 + "|" + _0x6a1;',
  '    return _0x6a2;',
  '  };',
  '  var stepB = function (_0x51b0) {',
  '    var _0x2c12 = _0x28f994;',
  '    var _0x6b1 = _0x2c12(475, "Yjs6");',
  '    var _0x6b2 = _0x51b0 + "|" + _0x6b1;',
  '    return _0x6b2;',
  '  };',
  '  window.twoSteps = function () { var a = stepA("a"); var b = stepB("b"); window.__twoResult = a + "#" + b; return window.__twoResult; };',
  '})();',
  '',
].join('\n');
const out = prefix + tail;
writeFileSync('test-pages/multi-bp-case.js', out);
writeFileSync('test-pages/multi-bp-case.html', '<!doctype html>\n<html><head><meta charset="utf-8"><title>multi-bp-case</title></head>\n<body>\n<p>多断点受控页：hpailist-2 原样的解码部分 + 取自归档的解码调用 + 两个各下一个断点的函数 stepA、stepB。</p>\n<script src="multi-bp-case.js"></script>\n</body></html>\n');
const ctx: any = {}; ctx.window = ctx;
vm.createContext(ctx);
vm.runInContext(out, ctx);
console.log('calls', calls.length, 'functions', fns.length, 'twoSteps', vm.runInContext('twoSteps()', ctx));
