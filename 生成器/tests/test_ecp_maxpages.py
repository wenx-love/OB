# -*- coding: utf-8 -*-
"""离线验证 ecp.sgcc.com.cn：count 被当总数、index 当页码、最大页数 55 能算出并写入输入框占位文案已改。"""
import contextlib
import importlib.util
import io
import json
import pathlib
import re
import sys
import tempfile

repo = pathlib.Path(r"D:\我的资料库\Desktop\collector-repo")
sys.path.insert(0, str(repo))
sys.path.insert(0, __file__.rsplit("\\", 1)[0].rsplit("/", 1)[0])
from samples import sample
spec = importlib.util.spec_from_file_location("gen", str(repo / "生成采集器.py"))
g = importlib.util.module_from_spec(spec)
spec.loader.exec_module(g)

export = sample("ecp.sgcc.com.cn")
if not (export / "round.json").is_file():
    print("SKIP: 缺少样本目录", export)
    raise SystemExit(0)
_tmpdir = tempfile.TemporaryDirectory(prefix="ecp-maxpages-")
out = pathlib.Path(_tmpdir.name) / "proj"
g.generate(export, out, start_page=1, end_page=0)
script = out / "运行代码" / "翻页获取数据.py"
text = script.read_text(encoding="utf-8")
for line in text.splitlines():
    if line.startswith(("PAGING =", "BODY_TEMPLATE =", "PAGE_SIZE =", "END_PAGE =")):
        print("GEN:", line[:220])
assert re.search(r"(?m)^PAGING = \{'page': \['index'\], 'size': \['size'\]", text), "PAGING 未识别 index 页码"
assert re.search(r"(?m)^END_PAGE = 0", text)

sys.path.insert(0, str(script.parent))
sys.modules.pop("common", None)
sp = importlib.util.spec_from_file_location("col_ecp", str(script))
col = importlib.util.module_from_spec(sp)
sp.loader.exec_module(col)

secret = json.loads((export / "round.secret.json").read_text(encoding="utf-8"))
sample0 = json.loads(secret["observedSamples"][0]["response"])
print("pick_total_found(sample0) =", col.pick_total_found(sample0))
assert col.pick_total_found(sample0) == sample0["resultValue"]["count"]
assert col.build_body(1, 20)["index"] == 1
assert col.build_body(2, 20)["index"] == 2
assert col.build_body(2, 20)["size"] == 20
print("build_body page1 index =", col.build_body(1, 20)["index"], "page2 index =", col.build_body(2, 20)["index"])


class FakeResp:
    status_code = 200
    headers = {"content-type": "application/json"}
    encoding = "utf-8"

    def __init__(self, payload):
        self._p = payload
        self.text = json.dumps(payload, ensure_ascii=False)

    def json(self):
        return self._p


@contextlib.contextmanager
def fake_prepare_round():
    yield {"ctx": None, "session": None, "href": "https://ecp.sgcc.com.cn/ecp2.0/portal/", "data2": {"html": ""}}


rows = sample0["resultValue"]["searchList"]
col.prepare_round = fake_prepare_round
col.PAGE_DELAY = 0
col._ACTIVE_PAGE_DELAY = 0
col.page_sleep = lambda: None
col.MAX_PAGES = 2  # 离线只跑 2 页验证日志/保存
col.END_PAGE = 0
seen_index = []


def fake_fetch(session, ctx, body, referer, **k):
    seen_index.append(body.get("index"))
    return FakeResp({"successful": True, "resultValue": {"searchList": rows, "count": 1083}})


col.fetch_page_with_retry = fake_fetch
buf = io.StringIO()
with contextlib.redirect_stdout(buf), contextlib.redirect_stderr(buf):
    rc = col.main()
log = buf.getvalue()
print("main rc =", rc, "seen index =", seen_index)
for line in log.splitlines():
    if any(t in line for t in ("totalCount", "最大页数", "本页条数", "已保存第", "已抓取条数")):
        print("  LOG:", line)
m = re.search(r"最大页数：\s*(\d+)", log)
assert m and int(m.group(1)) == 55, log
assert seen_index == [1, 2], seen_index
res = json.loads(col.OUTPUT_FILE.read_text(encoding="utf-8"))
assert res["totalCount"] == 1083 and res["endPage"] == 2 and len(res["rows"]) == 40, (res.get("totalCount"), res.get("endPage"), len(res.get("rows") or []))
# 确认原样返回 count 的响应也能被 pick_total_found 命中
assert col.pick_total_found({"resultValue": {"count": 1083}}) == 1083
_tmpdir.cleanup()
print("maxPages parsed by selftest regex =", int(m.group(1)), "OK")

# 占位文案检查（UI 源码 + 实例化窗口）
ui_src = (repo / "collector_ui" / "__init__.py").read_text(encoding="utf-8")
assert "默认最大页数，可改" not in ui_src
assert "'默认最大页数' if col == 1" in ui_src
import tkinter as tk
root = g.create_root()
root.withdraw()
app = g.App(root)


def walk(w):
    yield w
    for c in w.winfo_children():
        yield from walk(c)


texts = []
for w in walk(root):
    try:
        t = w.cget("text")
        if "默认最大页数" in str(t):
            texts.append(str(t))
    except Exception:
        pass
print("placeholder labels:", texts)
assert texts == ["默认最大页数"], texts
root.destroy()
print("ALL ECP MAXPAGES / PLACEHOLDER TESTS PASSED")
