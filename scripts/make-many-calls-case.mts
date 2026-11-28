// 生成规模受控页 test-pages/many-calls-case.{js,html}（2026-11-28）：在 object-dispatch-case.js 的基础上，
// 把 hpailist-2 归档里全部解码调用的实参原样搬进若干生成的函数（每个函数经局部别名调用解码函数，与 OB 写法一致）。
// 页面加载时只执行偶数编号的函数：断点时缓存里有约一半的值，另一半调用还没执行过，应保留原调用。
// 运行：npx tsx scripts/make-object-dispatch-case.mts && npx tsx scripts/make-many-calls-case.mts
import { readFileSync, writeFileSync } from 'node:fs';
import vm from 'node:vm';

const ARCHIVE = 'test/fixtures/real-ob-sites/l1-qccqcc-hangzhou/run-20261128T0454Z/script.js';
const src = readFileSync(ARCHIVE, 'utf8');
const base = readFileSync('test-pages/object-dispatch-case.js', 'utf8');
const calls: string[] = [];
const re = /_0x[0-9a-f]{4,6}\((\d+),("(?:[^"\\]|\\.)*")\)/g;
let m: RegExpExecArray | null;
const body = src.slice(20828);
while ((m = re.exec(body))) calls.push(m[1] + ',' + m[2]);
const PER_FN = 20;
const fns: string[] = [];
const runs: string[] = [];
for (let i = 0; i * PER_FN < calls.length; i++) {
  const part = calls.slice(i * PER_FN, (i + 1) * PER_FN);
  const alias = '_0xa' + (1000 + i).toString(16);
  fns.push(`  var gen${i} = function () { var ${alias} = _0x28f994; return [${part.map((c) => `${alias}(${c})`).join(', ')}]; };`);
  if (i % 2 === 0) runs.push(`gen${i}()`);
}
const anchor = '  window.nextPage = function () {';
if (!base.includes(anchor)) throw new Error('anchor');
const out = base
  .replace('// ↓ O 行受控页：', '// ↓ 规模受控页（many-calls-case）：在 O 行受控页的基础上加了 ' + fns.length + ' 个生成函数（共 ' + calls.length + ' 个解码调用，实参取自归档），加载时执行偶数编号的。\n// ↓ O 行受控页：')
  .replace(anchor, fns.join('\n') + '\n  window.__genResults = [' + runs.join(', ') + '];\n' + anchor);
writeFileSync('test-pages/many-calls-case.js', out);
writeFileSync('test-pages/many-calls-case.html', '<!doctype html>\n<html><head><meta charset="utf-8"><title>many-calls-case</title></head>\n<body>\n<p>规模受控页：O 行受控页加上取自 hpailist-2 归档的全部解码调用实参（一半在加载时执行）。</p>\n<script src="many-calls-case.js"></script>\n</body></html>\n');
const ctx: any = {}; ctx.window = ctx;
vm.createContext(ctx);
vm.runInContext(out, ctx);
console.log('calls', calls.length, 'functions', fns.length, 'executed functions', runs.length, 'executed calls ~', runs.length * PER_FN, 'nextPage', vm.runInContext('nextPage()', ctx));
