// 生成 Phase 5（变量语义命名）受控页 test-pages/semantic-case.{js,html}（2026-11-29）。
// 前半段与 signature-case.js 相同（hpailist-2 归档 0–20828 原文：字符串数组、旋转、解码函数 _0x374d）。
// 后半段仿照归档的 GetPageList 请求：签名、时间戳、整段 JSON 正文由混淆名变量算出后 POST 出去。
// 用户在 stepS 的 return 一行下断点；继续运行后页面发出 POST /api/GetPageList。
//   正例：_0x4e → Sign、_0x6f → TimesTamp、_0x7a → 整段正文、_0xb0（对象，字段与正文逐一相等）→ requestBody、_0x5a1 → 请求头 app-guestid（闭包变量）；
//   没走到的分支：_0xe1 只出现在 { Token: _0xe1 } 里 → 按代码结构推测叫 token（2026-11-29 用户：没有值的就语义转换）；
//   反例：_0x9d 同时作为查询参数 trace 和请求头 x-trace 发出（两个写入位置）→ 不改名；
//         _0x1b 只是签名的一部分 → 推测，不改名；_0x8b 没有发出 → 不动。
// 运行：npx tsx scripts/make-semantic-case.mts
import { readFileSync, writeFileSync } from 'node:fs';
import vm from 'node:vm';

const sig = readFileSync('test-pages/signature-case.js', 'utf8');
const cut = sig.indexOf('// ↓ 以下仿照原脚本');
if (cut < 0) throw new Error('signature-case marker');
const tail = [
  '// ↓ Phase 5 受控页（semantic-case）：仿照 GetPageList 请求，签名、时间戳、整段正文由混淆名变量算出后 POST 出去。',
  '// 用户在 stepS 的 return 一行下断点。',
  '(function () {',
  '  var _0x28f994 = _0x374d;',
  '  var _0x5a1 = "k-7Hq2pZx9";',
  '  var stepS = function (_0x1b, _0x2c) {',
  '    var _0x3d = _0x28f994(732, "APtb");',
  '    var _0x4e = _0x1b + "-" + _0x2c + "-" + _0x3d;',
  '    var _0x6f = String(_0x2c);',
  '    var _0x9d = "trace-" + _0x2c;',
  '    var _0x8b = "unsent-" + _0x2c;',
  '    var _0xe1;',
  '    if (_0x2c < 0) { _0xe1 = _0x1b + "-token"; window.__never = { Token: _0xe1 }; }',
  '    var _0xb0 = { KM: "list", Sign: _0x4e, TimesTamp: _0x6f, Ver: "2026.10.21.1" };',
  '    var _0x7a = JSON.stringify(_0xb0);',
  '    return { body: _0x7a, trace: _0x9d, key: _0x5a1 };',
  '  };',
  '  window.runS = function () {',
  '    var r = stepS("q7Zp2LmN4xR8sT1v", Date.now());',
  '    return fetch("/api/GetPageList?from=list&trace=" + encodeURIComponent(r.trace), { method: "POST", headers: { "Content-Type": "application/json", "app-guestid": r.key, "x-trace": r.trace }, body: r.body })',
  '      .then(function (x) { return x.text(); }).then(function (t) { window.__sResult = t; return t; });',
  '  };',
  '})();',
  '',
].join('\n');
const out = sig.slice(0, cut) + tail;
writeFileSync('test-pages/semantic-case.js', out);
writeFileSync('test-pages/semantic-case.html', '<!doctype html>\n<html><head><meta charset="utf-8"><title>semantic-case</title></head>\n<body>\n<p>Phase 5 受控页：变量语义命名（断点处的变量值与实际发出的请求字段对照）。</p>\n<script src="semantic-case.js"></script>\n</body></html>\n');
const ctx: any = { Date: { now: () => 1795939200123 }, JSON, String, encodeURIComponent };
ctx.window = ctx;
let sent: any = null;
ctx.fetch = (url: string, init: any) => { sent = { url, init }; return { then: () => ({ then: () => null }) }; };
vm.createContext(ctx);
vm.runInContext(out, ctx);
vm.runInContext('runS()', ctx);
console.log('sent', JSON.stringify(sent));
