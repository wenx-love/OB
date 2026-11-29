// 生成第 3 项（eval 字符串里的代码）受控页 test-pages/eval-case.{js,html}（2026-11-29）。
// 前半段与 signature-case.js 相同（hpailist-2 归档 0–20828 原文：字符串数组、旋转、解码函数 _0x374d）。
// 后半段仿照归档里的两处 eval（字符串里经局部别名调用外层的解码函数别名 _0x28f994）：
//   - 第一个 eval 在页面加载时执行：(871, ")VuD") 的值进了页面缓存 → 注释里「页面缓存」；
//   - 第二个 eval 在断点之后才执行：(457, "cR92") 只能靠沙箱（核对通过时）→ 注释里「沙箱」。
// 加载时先执行几个普通解码调用（核对样本），stepE 里断点之后还有一个没执行的普通调用（让沙箱预解码运行）。
// 运行：npx tsx scripts/make-eval-case.mts
import { readFileSync, writeFileSync } from 'node:fs';
import vm from 'node:vm';

const sig = readFileSync('test-pages/signature-case.js', 'utf8');
const cut = sig.indexOf('// ↓ 以下仿照原脚本');
if (cut < 0) throw new Error('signature-case marker');
const tail = [
  '// ↓ 第 3 项受控页（eval-case）：两处 eval 字符串仿照归档写法，一处在加载时执行，一处在断点之后执行。',
  '// 用户在 stepE 的 var _0x9c3 一行下断点。',
  '(function () {',
  '  var _0x28f994 = _0x374d;',
  '  window.__warm = [_0x28f994(403, "oSVl"), _0x28f994(795, "yBNh"), _0x28f994(709, "gCia"), _0x28f994(850, "V5]P")];',
  '  var _0x4f6d27 = { setPublicKey: function (k) { window.__pk = k; } };',
  '  var _0x41fe9b = "KEY-1";',
  '  eval("var _0x3e3ec9 = _0x28f994;_0x4f6d27[_0x3e3ec9(871, \')VuD\')](_0x41fe9b);");',
  '  var stepE = function () {',
  '    var _0x2d = _0x28f994;',
  '    var _0x9c1 = _0x2d(732, "APtb");',
  '    var _0x9c3 = _0x9c1 + "|" + window.__pk;',
  '    var _0x9c4 = _0x2d(475, "Yjs6");',
  '    var _0x9c5 = eval("var _0x661125 = _0x28f994; _0x661125(457, \'cR92\')");',
  '    return _0x9c3 + "|" + _0x9c4 + "|" + _0x9c5;',
  '  };',
  '  window.runE = function () { window.__eResult = stepE(); return window.__eResult; };',
  '})();',
  '',
].join('\n');
const out = sig.slice(0, cut) + tail;
writeFileSync('test-pages/eval-case.js', out);
writeFileSync('test-pages/eval-case.html', '<!doctype html>\n<html><head><meta charset="utf-8"><title>eval-case</title></head>\n<body>\n<p>第 3 项受控页：eval 字符串里的解码调用。</p>\n<script src="eval-case.js"></script>\n</body></html>\n');
const ctx: any = {}; ctx.window = ctx;
vm.createContext(ctx);
vm.runInContext(out, ctx);
console.log('pk', vm.runInContext('__pk', ctx), 'runE', vm.runInContext('runE()', ctx));
