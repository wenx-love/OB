# -*- coding: utf-8 -*-
"""请求体签名检测与写回（离线，不访问网络）。"""
import importlib.util
import sys
import tempfile
from pathlib import Path
from types import ModuleType
from unittest.mock import patch

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
import 生成采集器 as g  # noqa: E402

JS = r'''
function Encrypt(v) { return CryptoJS.AES.encrypt(v, "k").toString(); }
function getKeyVal(data) {
  var key = '';
  var newkey = Object.keys(data).sort();
  for (var i = 0; i < newkey.length; i++) key += newkey[i] + (typeof data[newkey[i]] === 'object' ? JSON.stringify(data[newkey[i]]) : data[newkey[i]]);
  var timestamp = (new Date).getTime();
  return {"sign": Encrypt(timestamp + "" + key), "timestamp": timestamp};
}
'''
MOD = r'''
function untouched() { return 0; }
'''


def main():
    td = tempfile.TemporaryDirectory(prefix="body-sign-test-")
    try:
        rd = Path(td.name)
        (rd / "006_aejpublic.js").write_text(JS, encoding="utf-8")
        (rd / "007_other.js").write_text(MOD, encoding="utf-8")
        meta = {"url": "https://example.invalid/list.shtml"}
        tpl = {"pageNum": "2", "pageSize": "5", "sortMap": {"startTime": "desc"},
               "params": {"deptId": "x"}, "sign": "old-sign", "timestamp": 1}
        bs = g._detect_body_sign(rd, meta, tpl)
        assert bs and bs["fn"] == "getKeyVal", bs
        assert bs["fields"] == ["sign", "timestamp"], bs
        assert "getKeyVal(params)" in bs["js"], bs
        assert g._detect_body_sign(rd, meta, {"pageNum": "1"}) is None

        # 生成的 common.py 里 _apply_page_sign：签名字段写回 body（整数时间戳保留 int），其余进请求头
        out = rd / "proj"
        # 用最小合成导出件走 generate（不需要网络；该接口无 formCipher）
        src = rd / "round"
        src.mkdir()
        req = {"method": "POST", "type": "XHR", "host": "example.invalid", "path": "/list",
               "contentType": "application/json", "bodyNames": ["pageNum", "pageSize", "sign", "timestamp"],
               "paramNames": [], "headerNames": ["Content-Type"]}
        meta2 = {"url": "https://example.invalid/list.shtml", "clickedRequest": req}
        (src / "round.json").write_text(g.json.dumps(meta2), encoding="utf-8")
        sample = dict(req, status=200, body=g.json.dumps(tpl),
                      responseContentType="application/json",
                      response=g.json.dumps({"data": {"total": 2, "rows": [{"id": 1}]}}))
        (src / "round.secret.json").write_text(g.json.dumps({"observedSamples": [sample]}), encoding="utf-8")
        info = g.analyze_round(src)
        g.generate(src, out, info=info)
        code = out / "运行代码"
        sys.path.insert(0, str(code))
        try:
            with patch.dict(sys.modules, {"iv8": ModuleType("iv8")}):
                spec = importlib.util.spec_from_file_location("common_body_sign", str(code / "common.py"))
                common = importlib.util.module_from_spec(spec)
                spec.loader.exec_module(common)
            common.SIGN_BODY_FIELDS = ["sign", "timestamp"]
            common.page_sign = lambda ctx, params, url=None, method=None: {
                "sign": "new-sign", "timestamp": 1798008595367.0, "X-Extra": 123}
            body = {"pageNum": 1, "sign": "old", "timestamp": 1}
            extra, body = common._apply_page_sign(None, body, "POST", "https://example.invalid/list")
            assert body == {"pageNum": 1, "sign": "new-sign", "timestamp": 1798008595367}, body
            assert type(body["timestamp"]) is int, type(body["timestamp"])
            assert extra == {"X-Extra": 123}, extra
        finally:
            sys.path.remove(str(code))
            sys.modules.pop("common", None)
    finally:
        td.cleanup()
    print("body sign detection/merge: OK")


if __name__ == "__main__":
    main()
