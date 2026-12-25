# -*- coding: utf-8 -*-
import importlib.util, sys, io, json, contextlib, tempfile
from pathlib import Path
sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding="utf-8", errors="replace")
_tmpdir = tempfile.TemporaryDirectory(prefix="item23-runtime-")
proj = Path(_tmpdir.name) / "proj"
code_dir = proj / "运行代码"
_repo = Path(r"D:\我的资料库\Desktop\collector-repo")
sys.path.insert(0, str(_repo))
sys.path.insert(0, __file__.rsplit("\\", 1)[0].rsplit("/", 1)[0])
from samples import sample
_spec = importlib.util.spec_from_file_location("gen_for_item23", str(_repo / "生成采集器.py"))
_g = importlib.util.module_from_spec(_spec); _spec.loader.exec_module(_g)
_rd = sample("www.ouyeel.com")
if not (_rd / "round.json").is_file():
    _tmpdir.cleanup()
    print("SKIP: 缺少样本目录", _rd)
    raise SystemExit(0)
_g.generate(_rd, proj, start_page=1, end_page=0, info=_g.analyze_round(_rd))
sys.path.insert(0, str(code_dir))
sys.modules.pop("common", None)
spec = importlib.util.spec_from_file_location("collector_i23", str(code_dir / "翻页获取数据.py"))
m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
sys.path.remove(str(code_dir))
sys.modules.pop("common", None)
m.PAGE_DELAY = 0.0
m.PAGE_DELAY_MAX = 0.0
m.PAGE_DELAY_STEPS = (0.0,)
m.PAGE_DELAY_JITTER = 0.0
# 下面的假响应按「页码从 0 开始、每页 10 条」写，固定住，不跟着当前导出点开的接口变
m.PAGING = {**m.PAGING, "zeroBased": True}
m.PAGE_SIZE = 10

class FakeResp:
    def __init__(self, payload):
        self.status_code = 200
        self.headers = {"content-type": "application/json"}
        self.text = json.dumps(payload, ensure_ascii=False)
        self.encoding = "utf-8"
    def json(self):
        return json.loads(self.text)

@contextlib.contextmanager
def fake_prepare():
    yield {"ctx": None, "session": object(), "href": "https://x.test/page", "defaults": {}, "data2": {"html": ""}}

def run_main(calls, fake_fetch):
    m.prepare_round = fake_prepare
    m.fetch_page_with_retry = lambda session, ctx, body, referer=None, **kw: fake_fetch(body, calls)
    m._needs_captcha = lambda resp: False
    out = io.StringIO()
    with contextlib.redirect_stdout(out):
        rc = m.main()
    return rc, out.getvalue()

def page_of(body):
    cj = body.get("criteriaJson")
    if isinstance(cj, str):
        cj = json.loads(cj)
    return cj.get("pageIndex")

# 1) totalCount stop + resume
def fetch_norm(body, calls):
    p = page_of(body)
    calls.append(p)
    n = 5 if p == 3 else 10
    rows = [{"id": p * 10 + i, "name": f"item-{p}-{i}"} for i in range(n)]
    return FakeResp({"totalCount": 35, "data": rows})

outdir = proj / "响应数据"
for f in (m.OUTPUT_FILE, m.OUTPUT_JSONL):
    if f.exists(): f.unlink()
calls = []
rc, log = run_main(calls, fetch_norm)
print("=== fresh run ==="); print(log[-700:])
assert rc == 0 and calls == [0, 1, 2, 3], calls
data = json.loads(m.OUTPUT_FILE.read_text(encoding="utf-8"))
assert data["totalCount"] == 35 and data["endPage"] == 4 and len(data["rows"]) == 35
assert len(m.OUTPUT_JSONL.read_text(encoding="utf-8").splitlines()) == 35

# resume: 保留前 2 页(20 条)，删掉后面，endPage=2
data["rows"] = data["rows"][:20]; data["endPage"] = 2
m.OUTPUT_FILE.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
calls = []
rc, log = run_main(calls, fetch_norm)
print("=== resume run ==="); print(log[-700:])
assert rc == 0 and calls == [2, 3], calls
data = json.loads(m.OUTPUT_FILE.read_text(encoding="utf-8"))
print("resumed rows:", len(data["rows"]), "endPage:", data["endPage"], "total:", data["totalCount"])
assert len(data["rows"]) == 35 and data["endPage"] == 4
assert len(m.OUTPUT_JSONL.read_text(encoding="utf-8").splitlines()) == 35
assert "从第 3 页继续" in log

# 2) totalPages / hasNext
def fetch_pages_meta(body, calls):
    p = page_of(body)
    calls.append(p)
    rows = [{"id": p * 10 + i} for i in range(10)]
    return FakeResp({"data": rows, "totalPages": 3, "hasNext": p < 2})

for f in (m.OUTPUT_FILE, m.OUTPUT_JSONL):
    if f.exists(): f.unlink()
calls = []
rc, log = run_main(calls, fetch_pages_meta)
print("=== totalPages/hasNext run ==="); print(log[-600:])
assert rc == 0 and calls == [0, 1, 2], calls
assert "最大页数： 3" in log and "hasNext" in log
data = json.loads(m.OUTPUT_FILE.read_text(encoding="utf-8"))
assert len(data["rows"]) == 30 and data["endPage"] == 3

# 3) 总数不一致提醒（保持第 1 页总数）
def fetch_unstable(body, calls):
    p = page_of(body)
    calls.append(p)
    return FakeResp({"totalCount": 35 if p == 0 else 999, "data": [{"id": p * 10 + i} for i in range(10)]})
for f in (m.OUTPUT_FILE, m.OUTPUT_JSONL):
    if f.exists(): f.unlink()
calls = []
rc, log = run_main(calls, fetch_unstable)
print("=== unstable total run ==="); print(log[-700:])
assert rc == 0 and calls == [0, 1, 2, 3], calls
assert "不一致" in log and "仍按 35 计算" in log
data = json.loads(m.OUTPUT_FILE.read_text(encoding="utf-8"))
assert data["totalCount"] == 35

# 4) cursor pagination runtime
m.PAGING = {"cursor": ["nextCursor"], "mode": "cursor", "page": None, "size": None, "search": None}
m.BODY_TEMPLATE = {"nextCursor": "", "size": 10}
m.JSON_FIELDS = []
cursor_calls = []
def fetch_cursor(body, calls):
    cur = body.get("nextCursor") or ""
    cursor_calls.append(cur)
    if cur == "": return FakeResp({"data": [{"id": 1}, {"id": 2}], "nextCursor": "c2"})
    if cur == "c2": return FakeResp({"data": [{"id": 3}, {"id": 4}], "nextCursor": "c3"})
    return FakeResp({"data": [{"id": 5}], "nextCursor": ""})
for f in (m.OUTPUT_FILE, m.OUTPUT_JSONL):
    if f.exists(): f.unlink()
calls = []
rc, log = run_main(calls, fetch_cursor)
print("=== cursor run ==="); print(log[-700:])
print("cursor_calls:", cursor_calls)
assert rc == 0 and cursor_calls == ["", "c2", "c3"], cursor_calls
assert "没有返回下一页游标" in log
data = json.loads(m.OUTPUT_FILE.read_text(encoding="utf-8"))
assert len(data["rows"]) == 5
_tmpdir.cleanup()
print("ITEM 2/3 RUNTIME TESTS PASSED")
