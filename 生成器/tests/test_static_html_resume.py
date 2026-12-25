# -*- coding: utf-8 -*-
"""静态 HTML 链接翻页续采回归（离线 mock，不访问网络）。

覆盖：
1) RESUME=True 续采时从上一页保存的 nextPageUrl 直接抓下一页（不再从第 1 页重抓导致重复并停止）；
2) 旧 result.json 没有 nextPageUrl 时，从上一页保存的 page-N.html 里找「下一页」链接续采。
"""
import contextlib
import importlib.util
import io
import json
import sys
import tempfile
from pathlib import Path
from types import ModuleType
from unittest.mock import patch

REPO = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(REPO))
import 生成采集器 as g  # noqa: E402
sys.path.insert(0, __file__.rsplit("\\", 1)[0].rsplit("/", 1)[0])
from samples import sample

SAMPLE = sample("www.cebbank.com")
BASE = "https://www.cebbank.com/site/ceb/gddt/xnxw52/093f0b2a-"
UA = "Mozilla/5.0 test"


class FakeResp:
    def __init__(self, html):
        self.text = html
        self.content = html.encode("utf-8")
        self.status_code = 200
        self.headers = {"content-type": "text/html; charset=utf-8"}
        self.encoding = "utf-8"
        self.url = ""


def page_html(n, total=4):
    rows = []
    for i in range(1, 3):
        rows.append(
            f'<li><span class="sp1 fl"></span><div class="gg_nr fl">'
            f'<a href="/news/{n}-{i}.html" target="_blank" title="中国光大银行测试新闻标题第{n}页第{i}条" istitle="true">'
            f'中国光大银行测试新闻标题第{n}页第{i}条</a>'
            f'</div><span class="sp2 fr">2026-09-0{i}</span><div class="clear"></div></li>'
        )
    prev = f'<a tagname="[PREVIOUSPAGE]" class="">上一页</a>' if n > 1 else ""
    nxt = (f'<a onclick="go(this,\'/site/ceb/gddt/xnxw52/093f0b2a-{n + 1}.html\')" '
           f'tagname="/site/ceb/gddt/xnxw52/093f0b2a-{n + 1}.html" class="pagingNormal">下一页</a>'
           if n < total else "")
    return (
        '<!DOCTYPE html><html><head><meta charset="utf-8"><title>列表</title></head><body>'
        '<div class="module_con"><ul class="gg_right_ul" opentype="page">'
        + "".join(rows) +
        '</ul></div><div id="ceb_fy">' + prev + f'<font>{n} / {total}</font>' + nxt +
        f'</div><input type="hidden" name="article_paging_list_hidden" totalpage="{total}">'
        '</body></html>'
    )


@contextlib.contextmanager
def fake_prepare():
    yield {"ctx": None, "session": object(), "href": BASE + "1.html", "defaults": {}, "data2": {"html": ""}}


def load_collect(out_dir):
    code_dir = out_dir / "运行代码"
    old_path = list(sys.path)
    sys.modules.pop("common", None)
    sys.path.insert(0, str(code_dir))
    try:
        with patch.dict(sys.modules, {"iv8": ModuleType("iv8")}):
            spec = importlib.util.spec_from_file_location("col_static_resume", str(code_dir / "翻页获取数据.py"))
            mod = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(mod)
        return mod
    finally:
        sys.path[:] = old_path
        sys.modules.pop("common", None)


def run_main(mod, end_page):
    mod.END_PAGE = end_page
    mod.PAGE_DELAY = 0
    mod._ACTIVE_PAGE_DELAY = 0
    mod.prepare_round = fake_prepare
    mod.API_URL = mod.PAGE_URL = BASE + "1.html"   # 本测试按「从第 1 页导出」写，不跟着导出时停在第几页变
    mod._needs_captcha = lambda resp: False
    fetched = []

    def fake_fetch(session, ctx, body, referer, **kwargs):
        fetched.append("first")
        return FakeResp(page_html(1))

    def fake_get(session, url, **kwargs):
        fetched.append(url)
        n = int(url.rsplit("-", 1)[1].split(".")[0])
        return FakeResp(page_html(n))

    mod.fetch_page_with_retry = fake_fetch
    mod.http_get = fake_get
    buf = io.StringIO()
    with contextlib.redirect_stdout(buf):
        rc = mod.main()
    return rc, buf.getvalue(), fetched


def main():
    if not SAMPLE.is_dir():
        print("SKIP: 找不到样本目录", SAMPLE)
        return
    td = tempfile.TemporaryDirectory(prefix="static-html-resume-")
    try:
        out = Path(td.name) / "proj"
        info = g.analyze_round(SAMPLE)
        assert info.get("htmlSpec"), "样本应识别出 HTML_SPEC"
        g.generate(SAMPLE, out, start_page=1, end_page=0, info=info)
        cfg_path = out / "运行代码" / "config.json"
        cfg = json.loads(cfg_path.read_text(encoding="utf-8"))
        cfg.update({"startPage": 1, "endPage": 2, "resume": True, "maxPages": 200})
        cfg_path.write_text(json.dumps(cfg, ensure_ascii=False, indent=2), encoding="utf-8")

        # 第一轮：抓 1-2 页
        mod = load_collect(out)
        rc, log, fetched = run_main(mod, 2)
        assert rc == 0, log
        saved = json.loads(mod.OUTPUT_FILE.read_text(encoding="utf-8"))
        assert saved["endPage"] == 2 and len(saved["rows"]) == 4, saved
        assert saved.get("nextPageUrl") == BASE + "3.html", saved
        assert fetched == ["first", BASE + "2.html"], fetched
        assert "页面链接" in log, log

        # 第二轮：续采 3-4 页，应从第 3 页开始，不能重抓第 1、2 页
        mod = load_collect(out)
        rc, log, fetched = run_main(mod, 4)
        assert rc == 0, log
        assert fetched == [BASE + "3.html", BASE + "4.html"], fetched
        saved = json.loads(mod.OUTPUT_FILE.read_text(encoding="utf-8"))
        assert saved["endPage"] == 4 and len(saved["rows"]) == 8, saved
        assert saved["completed"] is True, saved
        assert len({r["url"] for r in saved["rows"]}) == 8, saved
        assert "从第 3 页继续" in log, log

        # 旧格式 result.json（没有 nextPageUrl / pageUrl）：改回 2 页结果后测从 page-2.html 找下一页
        saved.pop("nextPageUrl", None)
        saved.pop("pageUrl", None)
        saved.update({"endPage": 2, "rows": saved["rows"][:4], "completed": False})
        mod.OUTPUT_FILE.write_text(json.dumps(saved, ensure_ascii=False, indent=2), encoding="utf-8")
        mod = load_collect(out)
        rc, log, fetched = run_main(mod, 4)
        assert rc == 0, log
        assert fetched == [BASE + "3.html", BASE + "4.html"], fetched
        saved = json.loads(mod.OUTPUT_FILE.read_text(encoding="utf-8"))
        assert saved["endPage"] == 4 and len(saved["rows"]) == 8, saved
        assert "按上一页保存的下一页链接续采" in log, log
    finally:
        td.cleanup()
    print("static HTML resume: OK")


if __name__ == "__main__":
    main()
