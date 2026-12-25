# -*- coding: utf-8 -*-
"""离线验证：生成的采集器每抓到一页就原子更新 result.json，模拟中途停止仍保留已完成页。"""
import contextlib
import importlib.util
import io
import json
import pathlib
import sys
import tempfile
import atexit

repo = pathlib.Path(r"D:\我的资料库\Desktop\collector-repo")
sys.path.insert(0, str(repo))
sys.path.insert(0, __file__.rsplit("\\", 1)[0].rsplit("/", 1)[0])
from samples import sample
spec = importlib.util.spec_from_file_location("gen", str(repo / "生成采集器.py"))
g = importlib.util.module_from_spec(spec)
spec.loader.exec_module(g)

export_dir = sample("www.creditchina.gov.cn")
if not (export_dir / "round.json").is_file():
    print("SKIP: 缺少样本目录", export_dir)
    raise SystemExit(0)


class FakeResp:
    status_code = 200
    headers = {"content-type": "application/json"}
    encoding = "utf-8"

    def __init__(self, payload):
        self._payload = payload
        self.text = json.dumps(payload, ensure_ascii=False)

    def json(self):
        return self._payload


_tmp = tempfile.TemporaryDirectory(prefix="incremental-save-")
atexit.register(_tmp.cleanup)


def make_project(tag):
    out = pathlib.Path(_tmp.name) / ("incremental-" + tag)
    g.generate(export_dir, out, start_page=1, end_page=0)
    script = out / "运行代码" / "翻页获取数据.py"
    sys.path.insert(0, str(script.parent))
    sys.modules.pop("common", None)
    sp = importlib.util.spec_from_file_location("col_" + tag, str(script))
    mod = importlib.util.module_from_spec(sp)
    sp.loader.exec_module(mod)
    mod.START_PAGE = 1
    mod.END_PAGE = 0
    mod.PAGE_DELAY = 0
    mod._ACTIVE_PAGE_DELAY = 0
    mod.page_sleep = lambda: None

    @contextlib.contextmanager
    def fake_prepare_round():
        yield {"ctx": None, "session": None, "href": "https://example.test/", "data2": {"html": ""}}

    mod.prepare_round = fake_prepare_round
    return out, mod


def page_payload(page):
    pages = {1: [{"id": "p1-1"}, {"id": "p1-2"}], 2: [{"id": "p2-1"}, {"id": "p2-2"}], 3: [{"id": "p3-1"}]}
    return {"data": {"list": pages[page], "total": 25}}


# ── 场景 A：正常翻 3 页，在第 3 页请求发出前检查 result.json 已有前 2 页 ──
out, col = make_project("normal")
snap = {}
state = {"n": 0}


def fetch_normal(*a, **k):
    state["n"] += 1
    page = state["n"]
    if page == 3:
        if col.OUTPUT_FILE.exists():
            snap["exists"] = True
            snap["data"] = json.loads(col.OUTPUT_FILE.read_text(encoding="utf-8"))
    return FakeResp(page_payload(page))


col.fetch_page_with_retry = fetch_normal
buf = io.StringIO()
with contextlib.redirect_stdout(buf), contextlib.redirect_stderr(buf):
    rc = col.main()
log = buf.getvalue()
print("A rc=", rc)
print("A snapshot before page3:", snap.get("exists"), "endPage=", (snap.get("data") or {}).get("endPage"),
      "rows=", len((snap.get("data") or {}).get("rows") or []))
final = json.loads(col.OUTPUT_FILE.read_text(encoding="utf-8"))
print("A final: endPage=", final.get("endPage"), "rows=", len(final.get("rows") or []), "totalCount=", final.get("totalCount"))
print("A log progress lines:", [l for l in log.splitlines() if "已保存第" in l])
assert rc == 0
assert snap.get("exists") and snap["data"]["endPage"] == 2 and len(snap["data"]["rows"]) == 4 and snap["data"]["totalCount"] == 25
assert final["endPage"] == 3 and len(final["rows"]) == 5 and final["rows"][-1]["id"] == "p3-1"
assert not (col.OUTPUT_FILE.parent / "result.json.tmp").exists()

# ── 场景 B：第 3 页请求进行中被“停止”（模拟进程直接结束/异常），前 2 页仍在 ──
out2, col2 = make_project("stop")
state2 = {"n": 0}


def fetch_stop(*a, **k):
    state2["n"] += 1
    page = state2["n"]
    if page == 3:
        raise KeyboardInterrupt("simulated stop while requesting page 3")
    return FakeResp(page_payload(page))


col2.fetch_page_with_retry = fetch_stop
buf2 = io.StringIO()
try:
    with contextlib.redirect_stdout(buf2), contextlib.redirect_stderr(buf2):
        col2.main()
    stopped = False
except BaseException as exc:
    stopped = isinstance(exc, KeyboardInterrupt)
print("B stopped=", stopped, "log lines:", len(buf2.getvalue().splitlines()))
assert stopped
res2 = json.loads(col2.OUTPUT_FILE.read_text(encoding="utf-8"))
print("B result after stop: endPage=", res2.get("endPage"), "rows=", len(res2.get("rows") or []),
      "ids=", [r["id"] for r in res2["rows"]])
assert res2["endPage"] == 2 and len(res2["rows"]) == 4 and res2["totalCount"] == 25
assert not (col2.OUTPUT_FILE.parent / "result.json.tmp").exists()

# ── 场景 C：第 3 页返回 500，main 返回 4，前 2 页仍保留 ──
out3, col3 = make_project("http500")
state3 = {"n": 0}


def fetch_500(*a, **k):
    state3["n"] += 1
    page = state3["n"]
    if page == 3:
        r = FakeResp({"error": "boom"})
        r.status_code = 500
        r.text = '{"error":"boom"}'
        return r
    return FakeResp(page_payload(page))


col3.fetch_page_with_retry = fetch_500
buf3 = io.StringIO()
with contextlib.redirect_stdout(buf3), contextlib.redirect_stderr(buf3):
    rc3 = col3.main()
res3 = json.loads(col3.OUTPUT_FILE.read_text(encoding="utf-8"))
print("C rc=", rc3, "endPage=", res3.get("endPage"), "rows=", len(res3.get("rows") or []))
assert rc3 == 4 and res3["endPage"] == 2 and len(res3["rows"]) == 4

# ── 场景 D：只有 HTML 响应时仍不写 result.json ──
out4, col4 = make_project("html")


def fetch_html(*a, **k):
    r = FakeResp({})
    r.headers = {"content-type": "text/html; charset=utf-8"}
    r.text = "<html><body>" + "内容" * 500 + "</body></html>"
    return r


col4.fetch_page_with_retry = fetch_html
col4.END_PAGE = 1
buf4 = io.StringIO()
with contextlib.redirect_stdout(buf4), contextlib.redirect_stderr(buf4):
    rc4 = col4.main()
print("D rc=", rc4, "result exists=", col4.OUTPUT_FILE.exists(),
      "page exists=", (col4.OUTPUT_DIR / "page-1.html").exists())
assert rc4 == 0 and not col4.OUTPUT_FILE.exists() and (col4.OUTPUT_DIR / "page-1.html").exists()

print("ALL INCREMENTAL SAVE TESTS PASSED")
