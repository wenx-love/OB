// 同一份还原视图受控页：静态化简 1 + 2 与运行时证据并存；同文本 dec(1) 只有 run() 里的两处会执行
var _arr = ['alpha', 'beta', 'gamma'];
function dec(i) {
  i = i - 0x100;
  return _arr[i];
}
function run() {
  var sum = 1 + 2;
  var a = dec(0x101);
  var b = dec(0x101);
  return [sum, a, b];
}
function later() {
  return dec(0x101);
}
function shadowed() {
  function dec(i) {
    return 'X' + i;
  }
  return dec(0x101);
}
setTimeout(function () {
  window.__viewResult = run();
  document.title = 'done';
}, 3500);
