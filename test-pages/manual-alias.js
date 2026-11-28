// 手动断点 + 别名调用的受控页脚本（jsjiami v7 形状，名字简化）：
// 字符串数组函数自替换；解码函数是自替换包装，内层把结果缓存在包装的形参 c 里（键 = 下标 + 数组首元素）；
// 业务代码全部经局部别名调用。warm() 先解码 (1,"!") 与 (2,"?")，所以这两个之后命中缓存，(3,"#") 从没解码过。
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
