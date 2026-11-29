// 生成「定值显示」受控页 test-pages/crypto-case.{js,html}（2026-11-29）。
// 仿 qccqcc 的解密函数 _0x2a5b01（用户贴出的原样写法）。key 文本 _0x528173、iv 文本 _0x33afe2 是外层 IIFE 里从未重新赋值的变量，
// 值在运行时拼出（静态看不出来），key 文本超过 28 个字符（行尾要用省略号，点击看完整值）。CryptoJS 用一个最小替身。
// 用户在 _0x2a5b01 的 return 一行下断点。
// 运行：npx tsx scripts/make-crypto-case.mts
import { writeFileSync } from 'node:fs';
import vm from 'node:vm';

const js = [
  '// CryptoJS 的最小替身（受控页用；只为让页面能跑，结果是拼出的字符串）',
  'var CryptoJS = { enc: {}, lib: { CipherParams: { create: function (o) { return { ct: o.ciphertext }; } } }, mode: { CBC: "CBC" }, pad: { Pkcs7: "P7" },',
  '  AES: { decrypt: function (c, k, cfg) { return { toString: function () { return "dec(" + c.ct + "," + k + "," + cfg.iv + ")"; } }; } } };',
  '["Utf8", "Hex", "Base64"].forEach(function (n) { CryptoJS.enc[n] = { parse: function (s) { return n + "<" + s + ">"; }, stringify: function (w) { return n + "[" + w + "]"; } }; });',
  '(function () {',
  '  var _0x28f994 = function () {};',
  '  var _0x528173 = ["k16-fixed-key", "-from-config-0123456789"].join(""), _0x33afe2 = ["iv16-fixed", "-iv-xx"].join("");',
  '  var _0x2a5b01;',
  '  _0x2a5b01 = function (_0x3be236) {',
  '    var _0x1ed08c = _0x28f994;',
  '    var _0x500445 = CryptoJS.enc.Utf8.parse(_0x528173);',
  '    var _0x112ea0 = CryptoJS.enc.Utf8.parse(_0x33afe2);',
  '    var _0xb3b8df = CryptoJS.enc.Base64.stringify(CryptoJS.enc.Hex.parse(_0x3be236));',
  '    var _0x13737a = CryptoJS.lib.CipherParams.create({',
  '      ciphertext: CryptoJS.enc.Base64.parse(_0xb3b8df)',
  '    });',
  '    var _0x23c803 = CryptoJS.AES.decrypt(_0x13737a, _0x500445, {',
  '      iv: _0x112ea0,',
  '      mode: CryptoJS.mode.CBC,',
  '      padding: CryptoJS.pad.Pkcs7',
  '    });',
  '    return _0x23c803.toString(CryptoJS.enc.Utf8);',
  '  };',
  '  window.runC = function () { window.__cResult = _0x2a5b01("a1b2"); return window.__cResult; };',
  '})();',
  '',
].join('\n');
writeFileSync('test-pages/crypto-case.js', js);
writeFileSync('test-pages/crypto-case.html', '<!doctype html>\n<html><head><meta charset="utf-8"><title>crypto-case</title></head>\n<body>\n<p>受控页：加密相关的定值（key / iv 文本）在断点时读到后一直显示。</p>\n<script src="crypto-case.js"></script>\n</body></html>\n');
const ctx: any = {}; ctx.window = ctx;
vm.createContext(ctx);
vm.runInContext(js, ctx);
console.log('runC', vm.runInContext('runC()', ctx));
