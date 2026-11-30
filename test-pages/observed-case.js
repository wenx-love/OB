(function () {
  var n = 0;
  var dispatch = function (_0x37c213) {
    var full = _0x37c213.baseURL + _0x37c213.url;
    window.__last = full;
    return full;
  };
  document.addEventListener('click', function (e) {
    if (e.target && e.target.id === 'go') dispatch({ baseURL: 'https://api.example.cn/ebus/fuwu/api', url: '/nthl/api/q' + (++n), method: 'post', timeout: 30000 });
  });
})();
