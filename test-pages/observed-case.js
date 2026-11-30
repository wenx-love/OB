(function () {
  var n = 0;
  var dispatch = function (_0x37c213) {
    var full = _0x37c213.baseURL + _0x37c213.url;
    window.__last = [full, _0x37c213.method, _0x37c213.token, _0x37c213.timeout];
    return full;
  };
  document.addEventListener('click', function (e) {
    if (e.target && e.target.id === 'go') { n++; dispatch({ baseURL: 'https://api.example.cn/ebus/fuwu/api', url: '/nthl/api/q' + n, method: n >= 3 ? 'get' : 'post', token: 'T'.repeat(120), timeout: 30000 }); }
  });
})();
