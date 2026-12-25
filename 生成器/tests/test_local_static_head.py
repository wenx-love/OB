# -*- coding: utf-8 -*-
"""静态列表从中间页导出时，采集要先回到第 1 页。合成导出件和假页面，不访问网络。"""
import contextlib
import importlib.util
import io
import json
from pathlib import Path
import sys
import tempfile
from types import ModuleType
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
import 生成采集器 as g  # noqa: E402
from html_list import html_pagination_links  # noqa: E402

BASE = "https://x.test/list/"
TOTAL = 4


def page_html(n, pager):
    """pager：number = 页码 1 挨着下一页、page 类名在往上第三层（fyy.sdfyy.cn）；
    prev = 只有上一页/下一页（www.cebbank.com）；script = 上一页是脚本按钮，认不出地址。"""
    rows = "".join(
        f'<li><a href="/news/{n}-{i}.html" title="测试公告标题第{n}页第{i}条">测试公告标题第{n}页第{i}条</a>'
        f'<span class="date">2026-09-0{i}</span></li>' for i in range(1, 6))

    def link(i, text, cls="x"):
        return f'<a class="{cls}" href="/list/{i}.html">{text}</a>'

    before = link(n - 1, "上一页") if n > 1 else "<a>上一页</a>"
    after = link(n + 1, "下一页") if n < TOTAL else ""
    if pager == "number":
        numbers = "".join(f'<span class="current">{i}</span>' if i == n else link(i, i, "num")
                          for i in range(1, TOTAL + 1))
        bar = f'<div class="page"><div><div>{before}{numbers}{after}</div></div></div>'
    elif pager == "prev":
        bar = f'<div id="fy">{before}<font>{n} / {TOTAL}</font>{after}</div>'
    else:
        bar = (f'<div class="page"><a href="javascript:;">上一页</a>'
               f'<span class="current">{n}</span>{after}</div>')
    return ('<!DOCTYPE html><html><head><meta charset="utf-8"><title>列表</title></head><body>'
            f'<ul class="news">{rows}</ul>{bar}</body></html>')


class Response:
    def __init__(self, text, url):
        self.text, self.content, self.url = text, text.encode("utf-8"), url
        self.status_code, self.encoding = 200, "utf-8"
        self.headers = {"content-type": "text/html; charset=utf-8"}


@contextlib.contextmanager
def fake_prepare():
    yield {"ctx": None, "session": object(), "href": BASE, "defaults": {}, "data2": {"html": ""}}


class LinkTests(unittest.TestCase):
    def links(self, n, pager):
        return html_pagination_links(page_html(n, pager), f"{BASE}{n}.html")

    def test_back_link_on_middle_page(self):
        self.assertEqual(self.links(3, "number")["back"], BASE + "1.html")
        self.assertEqual(self.links(3, "prev")["back"], BASE + "2.html")

    def test_no_back_link_when_nothing_to_follow(self):
        self.assertNotIn("back", self.links(1, "prev"))
        self.assertNotIn("back", self.links(3, "script"))

    def test_carousel_arrows_and_other_hosts_are_not_followed(self):
        carousel = ('<div class="banner"><a class="prev" href="/promo/a.html">‹</a><a href="/promo/1.html">1</a>'
                    '<a class="next" href="/promo/b.html">›</a></div>')
        self.assertNotIn("back", html_pagination_links(carousel, BASE + "1.html"))
        outside = '<div class="pager"><a href="https://other.test/1.html">上一页</a></div>'
        self.assertNotIn("back", html_pagination_links(outside, BASE + "3.html"))


class CollectTests(unittest.TestCase):
    def run_from(self, captured, pager, *, start=1, selftest=False):
        tmp = tempfile.TemporaryDirectory(prefix="local-static-head-")
        self.addCleanup(tmp.cleanup)
        source = Path(tmp.name) / "round"
        source.mkdir()
        request = {"method": "GET", "type": "Document", "host": "x.test", "path": f"/list/{captured}.html",
                   "contentType": "", "bodyNames": [], "paramNames": [], "headerNames": []}
        (source / "round.json").write_text(
            json.dumps({"url": f"{BASE}{captured}.html", "clickedRequest": request}), encoding="utf-8")
        (source / "round.secret.json").write_text("{}", encoding="utf-8")
        (source / "200.html").write_text(page_html(captured, pager), encoding="utf-8")
        out = Path(tmp.name) / "out"
        g.generate(source, out, info=g.analyze_round(source))
        code = out / "运行代码"
        sys.modules.pop("common", None)
        sys.path.insert(0, str(code))
        try:
            with patch.dict(sys.modules, {"iv8": ModuleType("iv8")}):
                spec = importlib.util.spec_from_file_location("col_local_static_head", str(code / "翻页获取数据.py"))
                mod = importlib.util.module_from_spec(spec)
                spec.loader.exec_module(mod)
        finally:
            sys.path.remove(str(code))
            sys.modules.pop("common", None)
        asked = []

        def fetch(*args, **kwargs):
            asked.append(captured)
            return Response(page_html(captured, pager), f"{BASE}{captured}.html")

        def get(session, url, **kwargs):
            number = int(url.rsplit("/", 1)[1].split(".")[0])
            asked.append(number)
            return Response(page_html(number, pager), url)

        mod.START_PAGE, mod.END_PAGE, mod.PAGE_DELAY, mod._ACTIVE_PAGE_DELAY = start, 0, 0, 0
        mod.SELFTEST_MODE = selftest
        if selftest:
            mod.END_PAGE = start + 1
        mod.prepare_round, mod._needs_captcha = fake_prepare, lambda response: False
        mod.fetch_page_with_retry, mod.http_get = fetch, get
        log = io.StringIO()
        with contextlib.redirect_stdout(log):
            rc = mod.main()
        saved = json.loads(mod.OUTPUT_FILE.read_text(encoding="utf-8")) if mod.OUTPUT_FILE.is_file() else None
        return rc, saved, asked, log.getvalue()

    @staticmethod
    def pages_of(saved):
        return [int(row["title"].split("第")[1].split("页")[0]) for row in saved["rows"]][::5]

    def assert_whole_list(self, saved):
        self.assertEqual(self.pages_of(saved), [1, 2, 3, 4])
        self.assertEqual((saved["startPage"], saved["endPage"], saved["runStatus"]), (1, 4, "source_end"))

    def test_page_one_link_is_used_directly(self):
        rc, saved, asked, _log = self.run_from(3, "number")
        self.assertEqual((rc, asked), (0, [3, 1, 2, 3, 4]))
        self.assert_whole_list(saved)

    def test_walks_back_with_previous_links(self):
        rc, saved, asked, _log = self.run_from(3, "prev")
        self.assertEqual((rc, asked), (0, [3, 2, 1, 2, 3, 4]))
        self.assert_whole_list(saved)

    def test_page_one_export_needs_no_extra_request(self):
        rc, saved, asked, _log = self.run_from(1, "prev")
        self.assertEqual((rc, asked), (0, [1, 2, 3, 4]))
        self.assert_whole_list(saved)

    def test_start_page_counts_from_the_first_page(self):
        rc, saved, asked, _log = self.run_from(2, "prev", start=3)
        self.assertEqual((rc, asked), (0, [2, 1, 2, 3, 4]))
        self.assertEqual(self.pages_of(saved), [3, 4])
        self.assertEqual((saved["startPage"], saved["endPage"], saved["runStatus"]), (3, 4, "range_complete"))

    def test_start_page_beyond_the_list_saves_nothing(self):
        rc, saved, _asked, log = self.run_from(2, "prev", start=6)
        self.assertEqual(rc, 5, log)
        self.assertIsNone(saved)
        self.assertIn("翻不到第 6 页", log)

    def test_unfindable_first_page_is_not_reported_complete(self):
        rc, saved, asked, log = self.run_from(3, "script")
        self.assertEqual((rc, asked), (0, [3, 4]))
        self.assertEqual((saved["runStatus"], saved["stopReason"], saved["completed"]),
                         ("incomplete", "head_missing", False))
        self.assertEqual([note["code"] for note in saved["pageWarnings"]], ["head_missing"])
        self.assertIn("认不出回到第 1 页的链接", log)
        self.assertNotIn("已从首页到达末页", log)

    def test_unfindable_first_page_does_not_block_selftest(self):
        rc, saved, _asked, log = self.run_from(3, "script", selftest=True)
        self.assertEqual(rc, 0, log)
        self.assertNotEqual(saved["runStatus"], "incomplete")


if __name__ == "__main__":
    unittest.main(verbosity=2)
