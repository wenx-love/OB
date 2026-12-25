# -*- coding: utf-8 -*-
"""学信网保送生名单（gaokao.chsi.com.cn）：瑞数加密 query → 页面 Vue data 还原参数；
start 偏移翻页 + 图片型 JSON（每页名单图片 + ID 字符串数组）下载与 result.json 记录。离线 mock。"""
import contextlib
import importlib.util
import io
import json
import sys
import tempfile
from pathlib import Path
sys.path.insert(0, __file__.rsplit("\\", 1)[0].rsplit("/", 1)[0])
from samples import sample

sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding="utf-8", errors="replace")
REPO = Path(r"D:\我的资料库\Desktop\collector-repo")
SAMPLE = sample("gaokao.chsi.com.cn")
sys.path.insert(0, str(REPO))
_spec = importlib.util.spec_from_file_location("gen_chsi", str(REPO / "生成采集器.py"))
g = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(g)

if not (SAMPLE / "round.json").is_file():
    print("SKIP: 缺少样本目录", SAMPLE)
    raise SystemExit(0)
info = g.analyze_round(SAMPLE)
print("bodyTemplate:", json.dumps(info.get("bodyTemplate"), ensure_ascii=False))
print("paging:", json.dumps(info.get("paging"), ensure_ascii=False))
print("pageSize:", info.get("pageSize"), "imageSpec:", json.dumps(info.get("imageSpec"), ensure_ascii=False))
assert info["bodyTemplate"] == {"prizeId": "7625206688", "ssdm": "", "start": 0}
assert info["bodyFields"] == ["prizeId", "ssdm", "start"]
assert info.get("paramsFrom") == "js"
assert info["paging"]["page"] == ["start"] and info["paging"]["mode"] == "offset" and info["paging"]["zeroBased"] is True
assert g._template_page_size(info) == 10
assert info["imageSpec"]["urlPath"] == ["msg", "imageUrl"]
assert info["imageSpec"]["itemsPath"] == ["msg", "page", "list"]
assert info["imageSpec"]["itemField"] == "id"
assert info["imageTotal"] == 32 and info["imageItemCount"] == 10
pre = g.preflight_lines(info)
print("\n".join(pre))
assert any("已从页面脚本还原请求参数" in x and "prizeId" in x for x in pre)
assert any("分页字段 start" in x and "每页 10 条" in x and "offset" in x for x in pre)
assert any("图片型数据" in x and "images/" in x for x in pre)
assert any("总条数 32" in x and "最大页数 4" in x for x in pre)

with tempfile.TemporaryDirectory(prefix="chsi-gen-") as td:
    out = Path(td) / "proj"
    g.generate(SAMPLE, out, info=info)
    code = out / "运行代码"
    collect_text = (code / "翻页获取数据.py").read_text(encoding="utf-8")
    for line in collect_text.splitlines():
        if line.startswith(("PAGE_SIZE =", "BODY_TEMPLATE =", "PAGING =", "IMAGE_SPEC =")):
            print(line[:280])
    assert "PAGE_SIZE = 10" in collect_text
    assert "'page': ['start']" in collect_text and "'mode': 'offset'" in collect_text
    assert "IMAGE_SPEC = {'kind': 'image'" in collect_text
    cfg = json.loads((code / "config.json").read_text(encoding="utf-8"))
    assert cfg["imageSpec"]["urlPath"] == ["msg", "imageUrl"]
    import py_compile
    py_compile.compile(str(code / "common.py"), doraise=True)
    py_compile.compile(str(code / "翻页获取数据.py"), doraise=True)

    old_path = list(sys.path)
    sys.modules.pop("common", None)
    sys.path.insert(0, str(code))
    try:
        cs = importlib.util.spec_from_file_location("collector_chsi", str(code / "翻页获取数据.py"))
        m = importlib.util.module_from_spec(cs)
        cs.loader.exec_module(m)
    finally:
        sys.path[:] = old_path
        sys.modules.pop("common", None)
    m.PAGE_DELAY = 0.0
    m._ACTIVE_PAGE_DELAY = 0.0

    class Resp:
        def __init__(self, payload=None, raw=None, ctype="application/json", status=200):
            if raw is not None:
                self.content = raw
                self.text = raw.decode("utf-8", "replace")
            else:
                self.content = json.dumps(payload, ensure_ascii=False).encode("utf-8")
                self.text = self.content.decode("utf-8")
            self.status_code = status
            self.headers = {"content-type": ctype}
            self._payload = payload
            self.encoding = "utf-8"

        def json(self):
            return self._payload if self._payload is not None else json.loads(self.text)

    @contextlib.contextmanager
    def fake_prepare():
        yield {"ctx": None, "session": object(), "href": "https://gaokao.chsi.com.cn/zsgs/bsszgmd.do",
               "defaults": {}, "data2": {"html": ""}}

    calls = []

    def fake_fetch(session, ctx, body, referer=None, **kw):
        calls.append(dict(body))
        start = int(body.get("start", 0))
        page = start // 10 + 1
        n = 10 if page < 4 else 2
        payload = {"msg": {
            "imageUrl": f"https://t2.chei.com.cn/fake/page-{page}.jpg",
            "page": {"totalCount": 32, "pageCount": 10, "curPage": page,
                     "list": [str(1000 + start + i) for i in range(n)], "totalPage": 4,
                     "nextPageAvailable": page < 4, "previousPageAvailable": page > 1,
                     "startOfNextPage": page * 10, "startOfPreviousPage": start - 10,
                     "startOfLastPage": 30, "size": 10},
        }, "flag": True}
        assert "msg" in payload and payload["flag"] is True
        return Resp(payload)

    def fake_get(session, url, **kw):
        assert "fake/page-" in str(url)
        return Resp(raw=b"\x89PNG\r\n\x1a\nFAKEIMG" + str(url).encode("utf-8"), ctype="image/png")

    m.prepare_round = fake_prepare
    m.fetch_page_with_retry = fake_fetch
    m.http_get = fake_get
    m._needs_captcha = lambda r: False
    buf = io.StringIO()
    with contextlib.redirect_stdout(buf):
        rc = m.main()
    log = buf.getvalue()
    print(log)
    assert rc == 0
    assert calls == [
        {"prizeId": "7625206688", "ssdm": "", "start": 0},
        {"prizeId": "7625206688", "ssdm": "", "start": 10},
        {"prizeId": "7625206688", "ssdm": "", "start": 20},
        {"prizeId": "7625206688", "ssdm": "", "start": 30},
    ], calls
    assert "最大页数： 4" in log and "图片已保存" in log
    data = json.loads(m.OUTPUT_FILE.read_text(encoding="utf-8"))
    assert data["totalCount"] == 32 and data["endPage"] == 4 and data["completed"] is True
    assert len(data["rows"]) == 32
    assert data["rows"][0] == {"id": "1000", "page": 1, "imageUrl": "https://t2.chei.com.cn/fake/page-1.jpg",
                               "imageFile": "images/page-1.png"}
    assert data["rows"][-1]["id"] == "1031" and data["rows"][-1]["page"] == 4
    assert len(m.OUTPUT_JSONL.read_text(encoding="utf-8").splitlines()) == 32
    for p in range(1, 5):
        img = m.OUTPUT_DIR / "images" / f"page-{p}.png"
        assert img.is_file() and img.read_bytes().startswith(b"\x89PNG\r\n\x1a\n"), img

    # 响应字段识别：totalPage 优先于 pageCount；nextPageAvailable 作为 hasNext
    sample_payload = {"msg": {"page": {"totalCount": 32, "pageCount": 10, "totalPage": 4,
                                       "nextPageAvailable": False}}}
    assert m.pick_total_pages(sample_payload) == 4
    assert m.pick_has_next(sample_payload) is False
    assert m.pick_total_found(sample_payload) == 32

# 合成页面：普通 jQuery params 对象 + var 默认值也能还原；与文档地址不同的 GET 接口不再误用页面 query
with tempfile.TemporaryDirectory(prefix="chsi-synth-") as td:
    rd = Path(td) / "round"
    rd.mkdir()
    meta = {"url": "https://example.test/list.do?method=list&id=9", "seedCookies": [], "observedRequests": [],
            "clickedRequest": {"method": "GET", "path": "/api/rows", "host": "example.test", "paramNames": ["dynToken"]},
            "stage2": {}}
    secret = {"observedSamples": [{
        "method": "GET", "path": "/api/rows", "query": "dynToken=" + "A" * 60 + "1",
        "status": 200, "responseContentType": "application/json",
        "response": json.dumps({"msg": {"imageUrl": "https://cdn.example.test/a.jpg",
                                        "page": {"totalCount": 5, "totalPage": 1, "pageCount": 5,
                                                 "list": ["u1", "u2"], "nextPageAvailable": False, "size": 5}}})}]}
    (rd / "round.json").write_text(json.dumps(meta, ensure_ascii=False), encoding="utf-8")
    (rd / "round.secret.json").write_text(json.dumps(secret, ensure_ascii=False), encoding="utf-8")
    (rd / "200.html").write_text("""<script>
      var keyword = 'abc';
      function load() {
        $.ajax({ url: '/api/rows', type: 'GET', data: { keyword: keyword, pageNo: 1, pageSize: 5 }, success: function(){} });
      }
    </script>""", encoding="utf-8")
    i2 = g.analyze_round(rd)
    print("synthetic:", i2["bodyTemplate"], i2["paging"], i2["pageSize"], i2["imageSpec"])
    assert i2["bodyTemplate"] == {"keyword": "abc", "pageNo": 1, "pageSize": 5}
    assert i2["paging"]["page"] == ["pageNo"] and i2["paging"]["mode"] == "index"
    assert i2["imageSpec"]["itemField"] == "list"  # 非纯数字 ID 保留原字段名
    assert i2["imageTotal"] == 5

print("CHSI PARAMS/IMAGE TESTS PASSED")
