// 生成 T 行反例受控页 test-pages/sandbox-mismatch-case.{js,html}（2026-11-29）。
// 前半段与 signature-case.js 相同（hpailist-2 归档 0–20828 原文：字符串数组、旋转、解码函数 _0x374d）。
// 后半段的业务代码在运行时把字符串数组再旋转一次（引用了 window，不会被切进沙箱）：
// 此后页面解出的值与沙箱（只运行切出的解码代码、没有这次旋转）不同。沙箱预解码必须在核对时发现不一致并整体作废。
// 运行：npx tsx scripts/make-sandbox-mismatch-case.mts
import { readFileSync, writeFileSync } from 'node:fs';
import vm from 'node:vm';

const sig = readFileSync('test-pages/signature-case.js', 'utf8');
const cut = sig.indexOf('// ↓ 以下仿照原脚本');
if (cut < 0) throw new Error('signature-case marker');
const tail = [
  '// ↓ T 行反例受控页（sandbox-mismatch-case）：业务代码在运行时把字符串数组再旋转一次，之后解出的值与沙箱不同。',
  '// 用户在 step 的 var _0x7b2 一行下断点：(475,"Yjs6") 还没执行，沙箱预解码核对时应发现不一致而作废，保留原调用。',
  '(function () {',
  '  window.__tamper = true;',
  '  var _0xa1 = _0x3a3a();',
  '  _0xa1.push(_0xa1.shift());',
  '  var _0x2b = _0x374d;',
  '  window.__after = [_0x2b(732, "APtb"), _0x2b(403, "oSVl"), _0x2b(795, "yBNh"), _0x2b(871, ")VuD")];',
  '  var step = function (_0x5c1) {',
  '    var _0x2c = _0x374d;',
  '    var _0x7b1 = _0x2c(457, "cR92");',
  '    var _0x7b2 = _0x5c1 + "|" + _0x7b1;',
  '    var _0x7b3 = _0x2c(475, "Yjs6");',
  '    return _0x7b2 + "|" + _0x7b3;',
  '  };',
  '  window.stepRun = function () { window.__stepResult = step("t"); return window.__stepResult; };',
  '})();',
  '',
].join('\n');
const out = sig.slice(0, cut) + tail;
writeFileSync('test-pages/sandbox-mismatch-case.js', out);
writeFileSync('test-pages/sandbox-mismatch-case.html', '<!doctype html>\n<html><head><meta charset="utf-8"><title>sandbox-mismatch-case</title></head>\n<body>\n<p>T 行反例：业务代码在运行时再旋转一次字符串数组，沙箱预解码必须核对出不一致并作废。</p>\n<script src="sandbox-mismatch-case.js"></script>\n</body></html>\n');
const ctx: any = {}; ctx.window = ctx;
vm.createContext(ctx);
vm.runInContext(out, ctx);
console.log('after-rotation values', JSON.stringify(vm.runInContext('__after', ctx)), 'stepRun', vm.runInContext('stepRun()', ctx));
