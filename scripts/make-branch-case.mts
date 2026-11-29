// 生成 Phase 6（分支走向）受控页 test-pages/branch-case.{js,html}（2026-11-29）。
// 前半段与 signature-case.js 相同（hpailist-2 归档 0–20828 原文：字符串数组、旋转、解码函数 _0x374d）。
// 后半段仿 qccqcc 的 _0x45d93a：加密分支（Content、Sign）与明文分支（Ver），之后是用户下断点的 var _0x3c30f0 = !![]。
// runB(false) 走 else（明文），runB(true) 走 if（加密）；两次之间计数清零，验收两次断点分别说明走向。
// 条件写成 _0x27a7e9[_0x28b023(624, "rJMh")](_0x33c494, 0)：右栏解码成员名、内联代理后是 _0x33c494 > 0，断点处据此求值。
// 运行：npx tsx scripts/make-branch-case.mts
import { readFileSync, writeFileSync } from 'node:fs';
import vm from 'node:vm';

const sig = readFileSync('test-pages/signature-case.js', 'utf8');
const cut = sig.indexOf('// ↓ 以下仿照原脚本');
if (cut < 0) throw new Error('signature-case marker');
// 条件仿真实写法：经对象映射里的代理函数比较，成员名本身是解码调用（_0x28b023(624, "rJMh") 在归档里解出的名字）
const dec: any = {}; dec.window = dec;
vm.createContext(dec);
vm.runInContext(sig.slice(0, cut), dec);
const GT = String(vm.runInContext('_0x374d(624, "rJMh")', dec));
const tail = [
  '// ↓ Phase 6 受控页（branch-case）：仿 _0x45d93a 的加密 / 明文两个分支。用户在 var _0x3c30f0 = !![]; 一行下断点。',
  '(function () {',
  '  var _0x28f994 = _0x374d;',
  '  var _0x27a7e9 = { ' + JSON.stringify(GT) + ': function (_0xa, _0xb) { return _0xa > _0xb; } };',
  '  var _0x45d93a = function (_0x35f4f4, _0x2e25c3, _0x33c494) {',
  '    var _0x28b023 = _0x28f994;',
  '    var _0x500e87, _0x1c0044 = null;',
  '    if (!_0x2e25c3 && _0x27a7e9[_0x28b023(624, "rJMh")](_0x33c494, 0)) {',
  '      _0x500e87 = "enc:" + JSON.stringify(_0x35f4f4);',
  '      var _0x3904ec = _0x28b023(732, "APtb") + ":" + _0x500e87.length;',
  '      _0x1c0044 = { Content: _0x500e87, Sign: _0x3904ec };',
  '    } else {',
  '      _0x35f4f4.Ver = "2026.10.21.1", _0x1c0044 = _0x35f4f4;',
  '    }',
  '    _0x2e25c3 && (window.__plain = (window.__plain || 0) + 1);',
  '    var _0x3c30f0 = !![];',
  '    return { body: _0x1c0044, ok: _0x3c30f0 };',
  '  };',
  '  window.runB = function (enc) { window.__bResult = JSON.stringify(_0x45d93a({ q: "list" }, !enc, 2)); return window.__bResult; };',
  '})();',
  '',
].join('\n');
const out = sig.slice(0, cut) + tail;
writeFileSync('test-pages/branch-case.js', out);
writeFileSync('test-pages/branch-case.html', '<!doctype html>\n<html><head><meta charset="utf-8"><title>branch-case</title></head>\n<body>\n<p>Phase 6 受控页：断点处说明这次走了哪个分支。</p>\n<script src="branch-case.js"></script>\n</body></html>\n');
const ctx: any = {}; ctx.window = ctx;
vm.createContext(ctx);
vm.runInContext(out, ctx);
console.log('plain', vm.runInContext('runB(false)', ctx));
console.log('enc', vm.runInContext('runB(true)', ctx));
