# -*- coding: utf-8 -*-
"""wwj.gansu.gov.cn（2026-12-23）两条误报回归（离线 mock，不访问网络）：
1) 「到第 [2] 页」跳转框 <input id="pnum" value="2"> 不能被当成记录总数；
2) 正常业务页里带瑞数保护脚本标记（$_ts / r='m'）但已解析出列表时，不提示「可能是挑战页」；
   页面确实没有列表只有挑战标记时，仍要提示。
"""
import contextlib
import importlib.util
import io
import json
import sys
import tempfile
import types
from pathlib import Path
from unittest.mock import patch
sys.path.insert(0, __file__.rsplit("\\", 1)[0].rsplit("/", 1)[0])
from samples import sample

REPO = Path(__file__).resolve().parent.parent
SAMPLE = sample("wwj.gansu.gov.cn")
sys.path.insert(0, str(REPO))

from html_list import HTML_LIB  # noqa: E402
import 生成采集器 as g  # noqa: E402

ns = {}
exec(compile(HTML_LIB, "<html_list_lib>", "exec"), ns)
total_fn = ns["html_total_count"]

# ── 1) 总数识别：pnum 跳页框不参与；真正的总数输入框/可见「共 N 条」照常识别 ──
pnum_html = (
    '<html><body><ul><li>列表</li></ul>'
    '<ul><li>共2页</li><li><span>到第</span><input id="pnum" class="textnum" type="text" size="1" value=2><span>页</span></li></ul>'
    '</body></html>'
)
assert total_fn(pnum_html) is None, total_fn(pnum_html)
pnum_with_total = pnum_html.replace("</body>", '<input type="hidden" id="totalCount" value="44"></body>')
assert total_fn(pnum_with_total) == 44, total_fn(pnum_with_total)
pnum_with_text = pnum_html.replace("<ul><li>列表</li></ul>", "<p>共45条</p>")
assert total_fn(pnum_with_text) == 45, total_fn(pnum_with_text)
# 其他带 num 的合法总数字段不受影响
for ident in ("totalnum", "recordnum", "itemnum", "num"):
    html = f'<html><body><input type="hidden" id="{ident}" value="66"></body></html>'
    assert total_fn(html) == 66, (ident, total_fn(html))
print("html_total_count pnum: OK")

if not (SAMPLE / "响应数据" / "page-2.html").is_file():
    print("SKIP: 缺少样本目录里上次采集的原始页（响应数据/page-1.html、page-2.html）", SAMPLE)
    raise SystemExit(0)


class FakeResp:
    def __init__(self, html, url=""):
        self.text = html
        self.content = html.encode("utf-8")
        self.status_code = 200
        self.headers = {"content-type": "text/html; charset=utf-8"}
        self.encoding = "utf-8"
        self.url = url


@contextlib.contextmanager
def fake_prepare():
    yield {"ctx": None, "session": object(),
           "href": "https://wwj.gansu.gov.cn/wwj/c105482/news_list.shtml",
           "defaults": {}, "data2": {"html": ""}}


def load_collect(out):
    code_dir = out / "运行代码"
    old_path = list(sys.path)
    sys.modules.pop("common", None)
    sys.path.insert(0, str(code_dir))
    try:
        with patch.dict(sys.modules, {"iv8": types.ModuleType("iv8")}):
            spec = importlib.util.spec_from_file_location("col_pnum_marker", str(code_dir / "翻页获取数据.py"))
            mod = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(mod)
        return mod
    finally:
        sys.path[:] = old_path
        sys.modules.pop("common", None)


def run_main(mod, page1, page2, end_page=2):
    mod.END_PAGE = end_page
    mod.PAGE_DELAY = 0
    mod._ACTIVE_PAGE_DELAY = 0
    mod.prepare_round = fake_prepare
    mod._needs_captcha = lambda resp: False
    mod.fetch_page_with_retry = lambda session, ctx, body, referer, **kw: FakeResp(
        page1, "https://wwj.gansu.gov.cn/wwj/c105482/news_list.shtml")
    mod.http_get = lambda session, url, **kw: FakeResp(page2, url)
    buf = io.StringIO()
    with contextlib.redirect_stdout(buf):
        rc = mod.main()
    return rc, buf.getvalue()


def main():
    p1 = (SAMPLE / "响应数据" / "page-1.html").read_text(encoding="utf-8", errors="replace")
    p2 = (SAMPLE / "响应数据" / "page-2.html").read_text(encoding="utf-8", errors="replace")
    assert "$_ts" in p2 or "r='m'" in p2 or 'r="m"' in p2
    td = tempfile.TemporaryDirectory(prefix="pnum-marker-")
    try:
        out = Path(td.name) / "proj"
        info = g.analyze_round(SAMPLE)
        g.generate(SAMPLE, out, start_page=1, end_page=2, info=info)
        mod = load_collect(out)
        rc, log = run_main(mod, p1, p2)
        saved = json.loads(mod.OUTPUT_FILE.read_text(encoding="utf-8"))
        assert rc == 0, (rc, log[-1000:])
        assert len(saved["rows"]) == 37, len(saved["rows"])
        assert saved["completed"] is True and saved.get("runStatus") == "source_end", saved
        assert saved.get("pageWarnings") in (None, []), saved
        assert "小于本页条数" not in log, log
        assert "瑞数挑战标记" not in log, log
        assert "最大页数： 2" in log, log

        # 真正的挑战页（有标记、没有列表数据）仍要提示
        out2 = Path(td.name) / "proj2"
        g.generate(SAMPLE, out2, start_page=1, end_page=2, info=g.analyze_round(SAMPLE))
        mod2 = load_collect(out2)
        challenge = '<html><head><script r="m">$_ts=window["$_ts"];</script></head><body>请稍候</body></html>'
        _rc2, log2 = run_main(mod2, challenge, challenge, end_page=1)
        assert "瑞数挑战标记" in log2, log2
        assert "本页条数" not in log2, log2
    finally:
        td.cleanup()
    print("pnum / ruishu marker warnings: OK")


if __name__ == "__main__":
    main()
