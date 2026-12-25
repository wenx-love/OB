# -*- coding: utf-8 -*-
"""离线回归：页码在 URL 路径里的 HTML 列表（成都政务公开样本），不访问网络。"""
import contextlib
import importlib.util
import io
import json
from pathlib import Path
import sys
import tempfile
import types
from unittest.mock import patch
sys.path.insert(0, __file__.rsplit("\\", 1)[0].rsplit("/", 1)[0])
from samples import sample

sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding="utf-8", errors="replace")
REPO = Path(__file__).resolve().parent.parent
SAMPLE = sample("www.chengdu.gov.cn")
sys.path.insert(0, str(REPO))
import 生成采集器 as g  # noqa: E402

if not (SAMPLE / "round.json").is_file():
    print("SKIP: 缺少样本目录", SAMPLE)
    raise SystemExit(0)

info = g.analyze_round(SAMPLE)
assert info["paging"].get("urlPathTemplate") == "/gkml/jgjj/detail-list/column-index-{page}.shtml", info["paging"]
assert info.get("htmlTotal") == 39 and info.get("htmlPages") == 4, (info.get("htmlTotal"), info.get("htmlPages"))
spec = info.get("htmlSpec") or {}
assert spec.get("container") == {"tag": "li", "classes": ["myflex"]}, spec
assert spec.get("title") == {"tag": "div", "classes": ["cont"]}, spec
assert spec.get("date") == {"tag": "div", "classes": ["date"]}, spec
print("chengdu analyze: OK")


class FakeResp:
    def __init__(self, html, url=""):
        self.status_code = 200
        self.headers = {"content-type": "text/html; charset=utf-8"}
        self.encoding = "utf-8"
        self.text = html
        self.content = html.encode("utf-8")
        self.url = url


def make_page(n):
    per = 9 if n == 4 else 10
    start = (n - 1) * 10
    items = "".join(
        f'<li class="myflex" onclick="window.open(\'/gkml/jgjj/detail-{start + i}.shtml\',\'_blank\')">'
        f'<div class="cont">机构名称{start + i}</div><div class="unit">单位</div>'
        f'<div class="date">2026-01-{(i % 28) + 1:02d}</div></li>' for i in range(1, per + 1))
    return ('<html><body><div class="main_r"><ul class="list ">' + items + '</ul></div>'
            '<script>$("#page").paging({ total: 39, numberPage: 10, activePage: ' + str(n) + ' }, '
            'function (msg) { window.open(\'/gkml/jgjj/detail-list/column-index-\' + msg + '
            '\'.shtml?page=\' + msg, \'_self\') });</script></body></html>')


@contextlib.contextmanager
def fake_prepare():
    yield {"ctx": None, "session": object(),
           "href": "https://www.chengdu.gov.cn/gkml/jgjj/detail-list/column-index-2.shtml?page=2",
           "defaults": {}, "data2": {"html": ""}}


def load_collect(out):
    code_dir = out / "运行代码"
    old_path = list(sys.path)
    sys.modules.pop("common", None)
    sys.path.insert(0, str(code_dir))
    try:
        with patch.dict(sys.modules, {"iv8": types.ModuleType("iv8")}):
            spec2 = importlib.util.spec_from_file_location("col_url_path_paging", str(code_dir / "翻页获取数据.py"))
            mod = importlib.util.module_from_spec(spec2)
            spec2.loader.exec_module(mod)
        return mod
    finally:
        sys.path[:] = old_path
        sys.modules.pop("common", None)


with tempfile.TemporaryDirectory(prefix="url-path-paging-") as td:
    out = Path(td) / "proj"
    g.generate(SAMPLE, out, start_page=1, end_page=0, info=info)
    mod = load_collect(out)
    assert mod.build_page_request_url(1, 10) == "https://www.chengdu.gov.cn/gkml/jgjj/detail-list/column-index-1.shtml"
    assert mod.build_page_request_url(4, 10) == "https://www.chengdu.gov.cn/gkml/jgjj/detail-list/column-index-4.shtml"
    mod.RESUME = False
    mod.END_PAGE = 0
    mod.PAGE_DELAY = 0
    mod._ACTIVE_PAGE_DELAY = 0
    mod.prepare_round = fake_prepare
    mod._needs_captcha = lambda resp: False
    calls = []

    def fake_fetch(session, ctx, body, referer, **kw):
        n = int(body.get("page"))
        calls.append((n, kw.get("request_url") or ""))
        return FakeResp(make_page(n), kw.get("request_url") or "")

    mod.fetch_page_with_retry = fake_fetch
    buf = io.StringIO()
    with contextlib.redirect_stdout(buf):
        rc = mod.main()
    log = buf.getvalue()
    assert rc == 0, (rc, log[-1200:])
    assert [n for n, _ in calls] == [1, 2, 3, 4], calls
    assert all(f"column-index-{n}.shtml" in u for n, u in calls), calls
    saved = json.loads(mod.OUTPUT_FILE.read_text(encoding="utf-8"))
    assert len(saved["rows"]) == 39 and saved["endPage"] == 4, (len(saved["rows"]), saved["endPage"])
    assert saved["totalCount"] == 39 and saved["totalPages"] == 4, saved
    assert saved["pageCounts"] == [10, 10, 10, 9], saved
    assert saved["completed"] is True and saved.get("runStatus") == "source_end", saved
    assert saved["rows"][0]["title"] == "机构名称1"
    assert saved["rows"][-1]["url"].endswith("/gkml/jgjj/detail-39.shtml")
print("url path paging: OK")
