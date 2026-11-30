// Generate the K-row controlled page where the CryptoJS member chain itself is obfuscated.
// The page is local and uses a tiny CryptoJS stand-in; it never accesses a website.
// Run: npx tsx scripts/make-crypto-obf-case.mts
import { writeFileSync } from 'node:fs';
import vm from 'node:vm';

const js = [
  '// Local controlled page: the CryptoJS call chain is hidden behind _0x3b2e(decoder).',
  'var _0x3a1f = ["enc", "enc", "Utf8", "Utf8", "parse", "parse"];',
  'function _0x3b2e(_0x3c4d) {',
  '  return _0x3a1f[_0x3c4d - 0];',
  '}',
  'var CryptoJS = { enc: {}, lib: { CipherParams: { create: function (o) { return { ct: o.ciphertext }; } } }, mode: { CBC: "CBC" }, pad: { Pkcs7: "P7" },',
  '  AES: { decrypt: function (c, k, cfg) { return { toString: function () { return "dec(" + c.ct + "," + k + "," + cfg.iv + ")"; } }; } } };',
  '["Utf8", "Hex", "Base64"].forEach(function (n) { CryptoJS.enc[n] = { parse: function (s) { return n + "<" + s + ">"; }, stringify: function (w) { return n + "[" + w + "]"; } }; });',
  '(function () {',
  '  var _0x28f994 = function () {};',
  '  var _0x528173 = ["k16-fixed-key", "-from-config-0123456789"].join(""), _0x33afe2 = ["iv16-fixed", "-iv-xx"].join("");',
  '  var _0x2a5b01;',
  '  _0x2a5b01 = function (_0x3be236) {',
  '    var _0x1ed08c = _0x28f994;',
  '    var _0xb3b8df = CryptoJS.enc.Base64.stringify(CryptoJS.enc.Hex.parse(_0x3be236));',
  '    var _0x13737a = CryptoJS.lib.CipherParams.create({',
  '      ciphertext: CryptoJS.enc.Base64.parse(_0xb3b8df)',
  '    });',
  '    var _0x23c803 = CryptoJS.AES.decrypt(_0x13737a, CryptoJS[_0x3b2e(0)][_0x3b2e(2)][_0x3b2e(4)](_0x528173), {',
  '      iv: CryptoJS[_0x3b2e(1)][_0x3b2e(3)][_0x3b2e(5)](_0x33afe2),',
  '      mode: CryptoJS.mode.CBC,',
  '      padding: CryptoJS.pad.Pkcs7',
  '    });',
  '    return _0x23c803.toString(CryptoJS.enc.Utf8);',
  '  };',
  '  window.runC = function () { window.__cResult = _0x2a5b01("a1b2"); return window.__cResult; };',
  '})();',
  '',
].join('\n');
writeFileSync('test-pages/crypto-obf-case.js', js);
writeFileSync('test-pages/crypto-obf-case.html', '<!doctype html>\n<html><head><meta charset="utf-8"><title>crypto-obf-case</title></head>\n<body>\n<p>Local controlled page: the CryptoJS member chain is obfuscated by a string decoder.</p>\n<script src="crypto-obf-case.js"></script>\n</body></html>\n');
const ctx: any = {}; ctx.window = ctx;
vm.createContext(ctx);
vm.runInContext(js, ctx);
console.log('runC', vm.runInContext('runC()', ctx));
