// 任务 A 受控页：脚本 a。与其他脚本做「相同文本」的解码调用 decDec(0x100)，但返回不同字符串。
(function () {
  var _arrDec = ['alpha-from-A', 'beta-from-A'];

  function decDec(i) {
    i = i - 0x100;
    return _arrDec[i];
  }

  function runDec() {
    var out = [decDec(0x100), decDec(0x101), decDec(0x100)];
    window.__scopeResult = window.__scopeResult || {};
    window.__scopeResult['a'] = out;
    return out;
  }

  window.__scopeTimers = window.__scopeTimers || [];
  window.__scopeTimers.push(setTimeout(runDec, 3500));
})();
