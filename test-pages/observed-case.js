(function () {
  var n = 0, _0x2e25c3 = location.protocol === 'never:', _0x33c494 = 2;
  var dispatch = function (_0x37c213) {
    var full = _0x37c213.baseURL + _0x37c213.url;
    var tag = _0x37c213.method; // 请求方法（测试：黄色说明写在这条注释前面）
    if (!_0x2e25c3 && _0x33c494 != 0) { full = full + ''; }
    window.__last = [full + tag, _0x37c213.method, _0x37c213.remark, _0x37c213.timeout];
    return full;
  };
  document.addEventListener('click', function (e) {
    if (e.target && e.target.id === 'go') { n++; dispatch({ baseURL: 'https://api.example.cn/ebus/fuwu/api', url: '/nthl/api/q' + n, method: n >= 3 ? 'get' : 'post', remark: 'T'.repeat(120), timeout: 30000 }); }
  });
})();
