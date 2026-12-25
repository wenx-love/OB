# -*- coding: utf-8 -*-
"""www.acftu.org（静态 HTML 列表 + 瑞数动态地址参数）：离线回归。
- 导出件页面地址带 ?JBO7hFaq=<长串>（没有 addedParams）：生成器应把它从挑战/页面地址和接口字段里去掉；
- run_stage1 要等 P 配对 cookie 稳定（过渡值 → 最终值），第二段按保护脚本 netLog 里重新打开的地址请求；
- 页面脚本解开后是字面量分页变量（pageCount/pageIndex/_sPageName/_sPageExt），HTML 分页识别要能推出第 1 页和下一页。"""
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
SAMPLE = sample("www.acftu.org")
sys.path.insert(0, str(REPO))
spec = importlib.util.spec_from_file_location("gen_acftu", str(REPO / "生成采集器.py"))
g = importlib.util.module_from_spec(spec)
spec.loader.exec_module(g)

if not (SAMPLE / "round.json").is_file():
    print("SKIP: 缺少样本目录", SAMPLE)
    raise SystemExit(0)

CLEAN = "https://www.acftu.org/gsgg/gsggtzgg/index_1.html"
info = g.analyze_round(SAMPLE)
print("pageUrl:", info.get("pageUrl"))
print("apiUrl:", info.get("apiUrl"), "bodyFields:", info.get("bodyFields"))
assert info["pageUrl"] == CLEAN
assert info["challengeUrl"] == CLEAN
assert info["apiUrl"] == CLEAN
assert info["bodyFields"] == []
pre = g.preflight_lines(info)
print("\n".join(pre))
assert not any("JBO7hFaq" in x for x in pre)
assert not any("GET 接口没有可用参数模板" in x for x in pre), pre
assert any("HTML 列表页" in x for x in pre)

with tempfile.TemporaryDirectory(prefix="acftu-dyn-") as td:
    out = Path(td) / "proj"
    g.generate(SAMPLE, out, info=info)
    code = out / "运行代码"
    common_text = (code / "common.py").read_text(encoding="utf-8")
    collect_text = (code / "翻页获取数据.py").read_text(encoding="utf-8")
    assert 'PAGE_URL = "%s"' % CLEAN in common_text
    assert 'CHALLENGE_URL = "%s"' % CLEAN in common_text
    assert "def stage2_target_url" in common_text and "stable >= 2" in common_text
    assert "static_via_xhr" in collect_text and "def _js_pager_info" in collect_text

    old_path = list(sys.path)
    sys.modules.pop("common", None)
    sys.path.insert(0, str(code))
    try:
        cs = importlib.util.spec_from_file_location("common_acftu", str(code / "common.py"))
        cm = importlib.util.module_from_spec(cs)
        cs.loader.exec_module(cm)
    finally:
        sys.path[:] = old_path
        sys.modules.pop("common", None)

    # 1) run_stage1：文档里的 P 还是过渡值，netLog 跳转 cookieHeader 里已是最终值；要等稳定后返回最终值
    class FakeCtx:
        def __init__(self, states):
            self.states = states
            self.i = 0
            self.sleeps = 0

        def expose(self, obj, name):
            self.exposed = (name, obj)

        def eval(self, code, to_py=False):
            if "eventLoop.sleep" in code:
                self.sleeps += 1
                return None
            st = self.states[min(self.i, len(self.states) - 1)]
            self.i += 1
            return st

    short = "Ba1H6HzkLIlUP=" + "0" * 40
    final = "Ba1H6HzkLIlUP=" + "F" * 60
    state_short = {"cookie": short, "href": CLEAN + "?OLD=1",
                   "entries": [{"url": CLEAN + "?OLD=1", "cookieHeader": ""}]}
    state_final = {"cookie": short, "href": CLEAN + "?OLD=1",
                   "entries": [{"url": CLEAN, "cookieHeader": final}]}
    ctx = FakeCtx([state_short, state_final, state_final, state_final, state_final])
    p_value, cookies, res = cm.run_stage1(ctx, {"html": "", "headers": {}, "js_url": "https://x/a.js", "js_code": ""})
    print("run_stage1:", len(p_value), "sleeps:", ctx.sleeps)
    assert p_value == "F" * 60 and ctx.sleeps >= 2
    assert cm.stage2_target_url(res) == CLEAN
    assert cm.stage2_target_url({"entries": []}) == cm.PAGE_URL

    # 2) fetch_stage2 按 target_url 请求（不是带旧动态参数的 PAGE_URL）
    class Resp:
        def __init__(self, status=200, text="", headers=None, url=""):
            self.status_code = status
            self.text = text
            self.headers = headers or {}
            self.url = url

    calls = []

    def fake_get(session, url, **kw):
        calls.append((url, kw.get("headers") or {}))
        if url == CLEAN:
            return Resp(200, '<html><head><script r="m" src="/rs.js"></script></head><body>ok</body></html>', url=CLEAN)
        if url.endswith("/rs.js"):
            return Resp(200, "/* rs */", url=url)
        return Resp(404, "")

    cm.http_get = fake_get
    cm.set_session_cookie = lambda *a, **k: None
    data = cm.fetch_stage2(object(), "P-VAL", {cm.O_NAME: "O-VAL"}, target_url=CLEAN)
    print("stage2 calls:", [u for u, _ in calls])
    assert data["status"] == 200 and "ok" in data["html"] and data["final_url"] == CLEAN
    assert all(u == CLEAN or u.endswith("/rs.js") for u, _ in calls)
    assert calls[0][1].get("Referer") == cm.PAGE_URL

    # 3) 页面脚本解开后的字面量分页变量
    sys.path.insert(0, str(code))
    sys.modules.pop("common", None)
    old_path = list(sys.path)
    try:
        cspec = importlib.util.spec_from_file_location("collect_acftu", str(code / "翻页获取数据.py"))
        cm2 = importlib.util.module_from_spec(cspec)
        cspec.loader.exec_module(cm2)
    finally:
        sys.path[:] = old_path
        sys.modules.pop("common", None)
    base = "https://www.acftu.org/gsgg/gsggtzgg/"
    pager = ('<script>var pageCount =  15\n var pageIndex =  1\n var _sPageName = "index"\n var _sPageExt = "html"</script>')
    links = cm2.html_pagination_links(pager, base + "index_1.html")
    print("pager links(index_1):", links, "pages:", cm2.html_pagination_pages(pager, base + "index_1.html"))
    assert links == {"first": base + "index.html", "next": base + "index_2.html"}
    assert cm2.html_pagination_pages(pager, base + "index_1.html") == 15
    links0 = cm2.html_pagination_links(pager.replace("pageIndex =  1", "pageIndex =  0"), base + "index.html")
    assert links0 == {"first": base + "index.html", "next": base + "index_1.html"}
    last = pager.replace("pageIndex =  1", "pageIndex =  14")
    assert cm2.html_pagination_links(last, base + "index_14.html")["next"] == ""
    assert cm2.html_pagination_pages(last, base + "index_14.html") == 15
    # 页面地址带动态参数时按路径文件名判断当前页
    links_q = cm2.html_pagination_links(pager, base + "index_1.html?0Iojuqea=abc")
    assert links_q["next"] == base + "index_2.html"

print("RUISHU DYNAMIC URL TEST PASSED")
