// 生成 O 行受控页 test-pages/object-dispatch-case.{js,html}（2026-11-28）。
// 运行：npx tsx scripts/make-object-dispatch-case.mts
// 原样取自 hpailist-2 新归档（run-20261128T0454Z）的三段：解码部分（偏移 0–20828）、外层 IIFE 的第一条语句
// （别名 _0x28f994 与对象映射 _0x27a7e9，319 个属性）、签名函数 _0x12a8a3 的函数表达式。
// 其余只是让它能在本地运行的桩：KEYUTIL / KJUR / hextob64 / qccrkeys，以及 _0x12a8a3 用到的外层变量。
import { readFileSync, writeFileSync } from 'node:fs';
import vm from 'node:vm';
import { parseCode } from '../src/core/parser.js';
import { traverse, t } from '../src/core/transforms/_common.js';

const ARCHIVE = 'test/fixtures/real-ob-sites/l1-qccqcc-hangzhou/run-20261128T0454Z/script.js';
const src = readFileSync(ARCHIVE, 'utf8');
const ast = parseCode(src);
let objStmt: [number, number] | null = null;
let fnExpr: [number, number] | null = null;
traverse(ast, {
  VariableDeclarator(p: any) {
    if (t.isIdentifier(p.node.id, { name: '_0x27a7e9' }) && t.isObjectExpression(p.node.init) && !objStmt) objStmt = [p.parentPath.node.start, p.parentPath.node.end];
    if (t.isIdentifier(p.node.id, { name: '_0x12a8a3' }) && t.isFunctionExpression(p.node.init) && !fnExpr) fnExpr = [p.node.init.start, p.node.init.end];
  },
});
if (!objStmt || !fnExpr) throw new Error('archive pieces not found');
const NL = '\n';
const prefix = src.slice(0, 20828);
const out = [
  prefix,
  '// ↑ hpailist-2 新归档偏移 0–20828 原文：字符串数组、旋转、自替换解码函数 _0x374d。',
  '// ↓ O 行受控页：外层 IIFE 的第一条语句与签名函数 _0x12a8a3 均为归档原文，其余是让它在本地运行的桩。',
  'window.KEYUTIL = { getKey: function (k) { return "key(" + k + ")"; } };',
  'window.KJUR = { crypto: { Signature: function (o) { this.alg = o.alg; this.init = function (k) { this.key = k; }; this.updateString = function (s) { this.data = s; }; this.sign = function () { return "sig[" + this.alg + "|" + this.key + "|" + this.data + "]"; }; } } };',
  'window.hextob64 = function (h) { return "b64(" + h + ")"; };',
  'window.qccrkeys = ["", "", "2", "3", "4"];',
  '(function (_0x32994e) {',
  // 归档原文：var _0x28f994=_0x374d,_0x27a7e9={…};
  src.slice(objStmt[0], objStmt[1]),
  '  var _0x1f3a57 = "PEM", _0x50a076 = true, _0x734831 = "3", _0x1d50df = function () { return Array.prototype.join.call(arguments, "~"); };',
  // 归档原文：_0x12a8a3 的函数表达式
  '  var _0x12a8a3 = ' + src.slice(fnExpr[0], fnExpr[1]) + ';',
  '  window.nextPage = function () { window.__signResult = _0x12a8a3("page2"); return window.__signResult; };',
  '})(window);',
  '',
].join(NL);
writeFileSync('test-pages/object-dispatch-case.js', out);
writeFileSync('test-pages/object-dispatch-case.html', '<!doctype html>\n<html><head><meta charset="utf-8"><title>object-dispatch-case</title></head>\n<body>\n<p>O 行受控页：hpailist-2 原样的解码部分、对象映射 _0x27a7e9 与签名函数 _0x12a8a3，加上本地运行用的桩。</p>\n<script src="object-dispatch-case.js"></script>\n</body></html>\n');

const ctx: any = {}; ctx.window = ctx;
vm.createContext(ctx);
vm.runInContext(out, ctx);
console.log('nextPage ->', vm.runInContext('nextPage()', ctx));
for (const [n, k] of [[807, '9YoY'], [643, 'SSOs'], [763, 'GCpU'], [403, 'oSVl'], [475, 'Yjs6'], [795, 'yBNh'], [557, 'jJnQ'], [638, '51p5'], [402, '#V@t']] as const) {
  console.log(n, k, '->', JSON.stringify(vm.runInContext(`_0x374d(${n}, ${JSON.stringify(k)})`, ctx)));
}
const lines = out.split(NL);
const li = lines.findIndex((l) => l.includes('case"6":return _0x31841d;'));
console.log('breakpoint line (0-based)', li, 'col', lines[li].indexOf('return _0x31841d;'));
