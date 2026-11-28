// 手动断点 + 别名调用的受控页脚本（纯解码版）：与 manual-alias.js 相同的自替换包装与别名，但内层函数不带缓存。
// Chrome 155 的 V8 会拒绝任何含缓存写入的解码函数调用（即使命中缓存）；不带缓存的纯解码函数才能在手动模式下求值。
function getArr() {
  var a = (function () { return ["alpha", "beta", "gamma", "delta", "epsilon"]; }());
  getArr = function () { return a; };
  return getArr();
}
function dec(c, b) {
  var arr = getArr();
  return dec = function (i, k) {
    i = i - 0;
    return arr[i] + k;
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
