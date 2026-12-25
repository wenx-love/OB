# -*- coding: utf-8 -*-
"""www.fangdi.com.cn：瑞数第二段页面请求必须带 Referer（浏览器刷新同址导航），
不带会被 302 到 /index.html；验证生成的 common.fetch_stage2 已带导航请求头。离线 mock。"""
import importlib.util
import io
import sys
import tempfile
from pathlib import Path
sys.path.insert(0, __file__.rsplit("\\", 1)[0].rsplit("/", 1)[0])
from samples import sample

sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding="utf-8", errors="replace")
REPO = Path(r"D:\我的资料库\Desktop\collector-repo")
SAMPLE = sample("www.fangdi.com.cn")
sys.path.insert(0, str(REPO))
spec = importlib.util.spec_from_file_location("gen_fangdi", str(REPO / "生成采集器.py"))
g = importlib.util.module_from_spec(spec)
spec.loader.exec_module(g)

if not (SAMPLE / "round.json").is_file():
    print("SKIP: 缺少样本目录", SAMPLE)
    raise SystemExit(0)

info = g.analyze_round(SAMPLE)
print("bodyTemplate:", info.get("bodyTemplate"), "paging:", info.get("paging"))
assert info["apiUrl"] == "https://www.fangdi.com.cn/service/getNewsList.action"
assert info["httpMethod"] == "POST" and info["bodyKind"] == "form"
assert info["bodyTemplate"]["currentPage"] == "2"
assert info["paging"]["page"] == ["currentPage"] and info["paging"]["mode"] == "index"

with tempfile.TemporaryDirectory(prefix="fangdi-ref-") as td:
    out = Path(td) / "proj"
    g.generate(SAMPLE, out, info=info)
    code = out / "运行代码"
    common_text = (code / "common.py").read_text(encoding="utf-8")
    assert "Referer" in common_text and "_nav_headers" in common_text
    old_path = list(sys.path)
    sys.modules.pop("common", None)
    sys.path.insert(0, str(code))
    try:
        cs = importlib.util.spec_from_file_location("common_fangdi", str(code / "common.py"))
        cm = importlib.util.module_from_spec(cs)
        cs.loader.exec_module(cm)
    finally:
        sys.path[:] = old_path
        sys.modules.pop("common", None)

    class Resp:
        def __init__(self, status=200, text="", headers=None):
            self.status_code = status
            self.text = text
            self.headers = headers or {}

    calls = []

    def fake_get(session, url, **kw):
        h = kw.get("headers") or {}
        calls.append((url, h))
        if url == cm.PAGE_URL:
            # 模拟站点行为：缺 Referer 就 302 到首页
            if not h.get("Referer"):
                return Resp(302, "", {"Location": "/index.html"})
            return Resp(200, '<html><head><script r="m" src="/rs.js"></script></head><body>ok</body></html>')
        if url.endswith("/rs.js"):
            return Resp(200, "/* rs */")
        return Resp(404, "")

    cm.http_get = fake_get
    cm.set_session_cookie = lambda *a, **k: None
    data = cm.fetch_stage2(object(), "P-VALUE", {cm.O_NAME: "O-VALUE"})
    assert data["status"] == 200 and "ok" in data["html"] and any(u.endswith("/rs.js") for u in data["scripts"])
    page_call = next(h for u, h in calls if u == cm.PAGE_URL)
    print("stage2 headers:", page_call)
    assert page_call.get("Referer") == cm.PAGE_URL
    assert page_call.get("Sec-Fetch-Dest") == "document" and page_call.get("Sec-Fetch-Mode") == "navigate"
    # 缺 Referer 的模拟对照：会 302（证明这个头是必需的）
    assert fake_get(object(), cm.PAGE_URL, headers={}).status_code == 302

print("STAGE2 REFERER TEST PASSED")
