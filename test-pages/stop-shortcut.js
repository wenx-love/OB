// 快捷键停止捕获的受控页：jsjiami 形状的解码函数（同 manual-alias.js），页面每 50 毫秒连续调用 20 次业务函数，
// 开始自动捕获后页面会持续暂停，模拟用户在真实网站上遇到的「停不下来」。
function getArr() {
  var a = (function () { return ["alpha", "beta", "gamma", "delta", "epsilon"]; }());
  getArr = function () { return a; };
  return getArr();
}
function dec(c, b) {
  var arr = getArr();
  return dec = function (i, k) {
    i = i - 0;
    var x = arr[i];
    if (dec.ready === undefined) { c = arguments; dec.ready = true; }
    var e = arr[0], key = i + e, hit = c[key];
    return !hit ? (x = x + k, c[key] = x) : x = hit, x;
  }, dec(c, b);
}
// 第一次调用之前取的别名指向外层包装：经它再调用会重新生成内层函数，带一个空的新缓存。所以第一次调用之后重新取别名，
// 让 (1,"!") 与 (2,"?") 缓存在同一个内层函数里（jsjiami 的真实语义，见 2026-11-28 手动模式验收记录）
function warm() {
  var w = dec;
  var first = w(1, "!");
  w = dec;
  return first + w(2, "?");
}
function biz() {
  var al = dec;
  var al2 = al;
  var r = al2(1, "!") + "|" + al(2, "?") + "|" + al(3, "#");
  return r;
}
window.manualAliasWarm = warm();
window.stopShortcutCalls = 0;
setInterval(function () { for (var n = 0; n < 20; n++) { biz(); window.stopShortcutCalls++; } }, 50);
