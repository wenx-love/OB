# -*- coding: utf-8 -*-
"""第 2 轮改进回归：分析/生成子进程、JS/HTML 缓存、HTML 引擎升级、config.json、
签名引擎、输出格式、去重、续采指纹、耗时统计、运行时 HTML 兜底、日志限行。"""
import atexit
import contextlib
import hashlib
import importlib.util
import io
import json
import shutil
import sys
import tempfile
import time
from pathlib import Path

sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding="utf-8", errors="replace")

REPO = Path(r"D:\我的资料库\Desktop\collector-repo")
TMP = Path(tempfile.mkdtemp(prefix="round2-test-"))
atexit.register(shutil.rmtree, TMP, True)
SAMPLES = Path(r"D:\我的资料库\Desktop\瑞数测试")
sys.path.insert(0, str(REPO))
sys.path.insert(0, __file__.rsplit("\\", 1)[0].rsplit("/", 1)[0])
from samples import sample

_spec = importlib.util.spec_from_file_location("gen_round2", str(REPO / "生成采集器.py"))
g = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(g)


def make_export(name, meta_extra, secret):
    d = TMP / name
    d.mkdir(parents=True, exist_ok=True)
    meta = {
        "url": "https://api.example.test/graphql",
        "userAgent": "Mozilla/5.0 test",
        "status": 200,
        "seedCookies": [],
        "observedRequests": [],
        "stage2": {},
    }
    meta.update(meta_extra)
    (d / "round.json").write_text(json.dumps(meta, ensure_ascii=False), encoding="utf-8")
    (d / "round.secret.json").write_text(json.dumps(secret, ensure_ascii=False), encoding="utf-8")
    return d


# ==================== 1. 缓存 / HTML 引擎 / 子进程分析生成 ====================
gs = sample("ggzyjy.gansu.gov.cn")
epub_dir = sample("epub.cnipa.gov.cn")
if not (gs / "round.json").is_file():
    print("SKIP: 缺少样本目录", gs)
    raise SystemExit(0)
i1 = g.analyze_round(gs)
assert g._TEXT_CACHE, "analyze_round 应通过缓存读取 JS/HTML"
i2 = g.analyze_round(gs)
assert i1["htmlSpec"] == i2["htmlSpec"] and i1["paging"] == i2["paging"]
print("cache/snapshot: OK")

hn = {}
from html_list import HTML_LIB
exec(HTML_LIB, hn)
infer = hn["infer_html_list_spec"]
extract = hn["extract_html_rows"]
total_fn = hn["html_total_count"]
parse = hn["parse_html_dom"]

if (epub_dir / "seed.html").is_file():
    epub_html = (epub_dir / "seed.html").read_text(encoding="utf-8", errors="replace")
    spec = infer(epub_html)
    assert spec and spec["container"]["tag"] == "div" and spec["title"]["tag"] == "h1", spec
    rows = extract(epub_html, spec)
    assert len(rows) >= 3 and any("[发明公布]" in r["title"] for r in rows), rows
else:
    print("（没有 epub.cnipa 导出件，这一小段 HTML 样本检查未执行）")
table_html = ("<html><body><table><tbody>" + "".join(
    f"<tr><td>测试采购公告标题第{i}条</td><td>2026-12-0{i}</td><td>采购公告</td></tr>" for i in range(1, 5)
) + "</tbody></table><input id='totalCount' value='44'></body></html>")
s_tbl = infer(table_html)
r_tbl = extract(table_html, s_tbl)
assert len(r_tbl) == 4 and r_tbl[0]["title"].startswith("测试采购公告") and r_tbl[0]["date"] == "2026-12-01", r_tbl
root = parse(table_html)
assert total_fn(table_html, root=root) == 44
heading_html = "<html><body><div class='list'>" + "".join(
    f"<div class='item'><h3 class='title'>重要通知标题第{i}条</h3><span class='date'>2026-11-0{i}</span>"
    f"<div class='summary'>摘要内容{i}</div></div>" for i in range(1, 5)
) + "</div></body></html>"
s_hd = infer(heading_html)
r_hd = extract(heading_html, s_hd)
assert len(r_hd) == 4 and r_hd[0]["url"] == "" and r_hd[0]["title"] == "重要通知标题第1条", r_hd
print("html engine: OK")

# GraphQL 合成导出：嵌套 variables 分页 + 模板结构保留
gql_body = {
    "operationName": "Search",
    "query": "query Search($page:Int!,$size:Int!,$kw:String){items(id title){id title}}",
    "variables": {"page": 1, "size": 10, "keyword": "abc"},
}
gql_resp = {"data": {"items": [{"id": "g1", "title": "gql-1"}], "total": 3}}
gql_meta = {
    "url": "https://api.example.test/graphql",
    "clickedRequest": {"method": "POST", "path": "/graphql", "host": "api.example.test",
                       "paramNames": [], "bodyNames": ["operationName", "query", "variables"],
                       "headerNames": ["Content-Type"], "contentType": "application/json"},
}
gql_secret = {"observedSamples": [{
    "method": "POST", "path": "/graphql", "contentType": "application/json",
    "body": json.dumps(gql_body, ensure_ascii=False), "status": 200,
    "responseContentType": "application/json", "response": json.dumps(gql_resp, ensure_ascii=False),
}]}
gql_dir = make_export("gql-round", gql_meta, gql_secret)
gi = g.analyze_round(gql_dir)
assert gi["httpMethod"] == "POST" and gi["paging"]["page"] == ["variables", "page"], gi["paging"]
assert gi["paging"]["size"] == ["variables", "size"], gi["paging"]
assert gi["bodyTemplate"]["variables"]["size"] == 10

# JSON-RPC 合成导出：params 内分页
rpc_body = {"jsonrpc": "2.0", "id": 1, "method": "search", "params": {"pageNo": 1, "pageSize": 5, "kw": "x"}}
rpc_meta = {"url": "https://api.example.test/rpc",
            "clickedRequest": {"method": "POST", "path": "/rpc", "host": "api.example.test",
                               "paramNames": [], "bodyNames": ["jsonrpc", "id", "method", "params"],
                               "headerNames": ["Content-Type"], "contentType": "application/json"}}
rpc_secret = {"observedSamples": [{
    "method": "POST", "path": "/rpc", "contentType": "application/json",
    "body": json.dumps(rpc_body, ensure_ascii=False), "status": 200,
    "responseContentType": "application/json", "response": json.dumps({"jsonrpc": "2.0", "result": {"total": 2, "items": [{"id": 1}]}}),
}]}
rpc_dir = make_export("rpc-round", rpc_meta, rpc_secret)
ri = g.analyze_round(rpc_dir)
assert ri["paging"]["page"] == ["params", "pageNo"] and ri["paging"]["size"] == ["params", "pageSize"], ri["paging"]
print("GraphQL / JSON-RPC: OK")

# 子进程 --prepare（_run_prepare_subprocess）端到端
gql_out = TMP / "gql-out"
chunks = []
pres = g._run_prepare_subprocess(gql_dir, gql_out, 1, 0, on_output=chunks.append, timeout=90)
assert pres.get("ok"), pres
joined = "".join(chunks)
assert "预判：" in joined and "variables.page / variables.size" in joined, joined
assert "operationName" in joined and "query" in joined, joined
assert pres["generated"]["method"] == "POST" and "/graphql" in pres["generated"]["apiUrl"]
cfg_path = gql_out / "运行代码" / "config.json"
assert cfg_path.is_file()
cfg = json.loads(cfg_path.read_text(encoding="utf-8"))
for k in ("startPage", "endPage", "pageSize", "paging", "bodyTemplate", "htmlSpec", "outputFormats",
          "dedupeKey", "requestTimeout", "proxy", "extraHeaders", "sign"):
    assert k in cfg, k
assert cfg["paging"]["page"] == ["variables", "page"]
assert cfg["bodyTemplate"]["variables"]["page"] == 1
print("prepare subprocess + config.json: OK")

# ==================== 2. 配置加载 / 运行时 JSON / 输出 / 去重 / 指纹 ====================
# 修改 config.json 验证覆盖生效：endPage=2(0-based page 字段 => 跑到 page=2 即两页)、去重 id、签名模板
cfg["endPage"] = 2
cfg["pageSize"] = 2
cfg["pageDelay"] = 0
cfg["dedupeKey"] = "id"
cfg["cleanHtml"] = True
cfg["requestTimeout"] = 12
cfg["sign"] = {"algo": "md5_time_path", "secret": "s3cret", "header": "x-sign",
               "timeHeader": "x-time", "pathHeader": "x-path", "extraHeaders": {}}
cfg_path.write_text(json.dumps(cfg, ensure_ascii=False, indent=2), encoding="utf-8")

code_dir = gql_out / "运行代码"
sys.path.insert(0, str(code_dir))
sys.modules.pop("common", None)
spec_c = importlib.util.spec_from_file_location("collector_round2_gql", str(code_dir / "翻页获取数据.py"))
m = importlib.util.module_from_spec(spec_c)
spec_c.loader.exec_module(m)
import common as _common
assert Path(_common.__file__).resolve() == (code_dir / "common.py").resolve()
sys.path.remove(str(code_dir))
sys.modules.pop("common", None)
assert m.END_PAGE == 2 and m.DEDUPE_KEY == "id" and m.PAGE_DELAY == 0 and m.REQUEST_TIMEOUT == 12
assert _common.PROXY == "" and _common.SIGN_ALGO == "md5_time_path" and _common.REQUEST_TIMEOUT == 12
assert m.build_body(3, 10)["variables"]["page"] == 3 and m.build_body(3, 10)["variables"]["size"] == 10
assert m.build_body(3, 10)["query"] == gql_body["query"]

# 签名模板：md5_time_path 用可控时间计算
_orig_time = _common.time.time
try:
    _common.time.time = lambda: 1700000000.0
    sig_headers = _common.page_sign(None, {"a": 1}, url="https://api.example.test/graphql", method="POST")
    want = hashlib.md5(("1700000000000_/graphql_s3cret").encode("utf-8")).hexdigest()
    assert sig_headers["x-sign"] == want and sig_headers["x-time"] == "1700000000000"
    assert sig_headers["x-path"] == "/graphql", sig_headers
finally:
    _common.time.time = _orig_time
# 其余内置模板
_common.SIGN_ALGO = "md5_params_secret"; _common.SIGN_SECRET = "sec"; _common.SIGN_HEADER = "sign"
h2 = _common._sign_builtin({"b": 2, "a": "x"}, url="https://api.example.test/p")
assert h2["sign"] == hashlib.md5("seca=x&b=2sec".encode("utf-8")).hexdigest(), h2
_common.SIGN_ALGO = "hmac_sha256_params"; _common.SIGN_SECRET = "k"
import hmac as _hmac
h3 = _common._sign_builtin({"a": "1"}, url="https://api.example.test/p")
assert h3["sign"] == _hmac.new(b"k", b"a=1", hashlib.sha256).hexdigest(), h3
_common.SIGN_ALGO = "sha1_md5_time_path"; _common.SIGN_SECRET = "k"
_orig_time = _common.time.time
try:
    _common.time.time = lambda: 1700000000.0
    h4 = _common._sign_builtin({}, url="https://api.example.test/p")
    assert h4["sign"] == hashlib.md5(hashlib.sha1(b"1700000000000_/p_k").hexdigest().encode()).hexdigest()
finally:
    _common.time.time = _orig_time
# SIGN_JS 优先级（无 SIGN_ALGO 时）
class FakeCtx:
    def __init__(self):
        self.exposed = {}
        self.script = ""
    def expose(self, data, name):
        self.exposed[name] = data
    def eval(self, script, to_py=False):
        self.script = script
        return {"x-js": "from-js", "t": "123"}
_common.SIGN_ALGO = ""; _common.SIGN_JS = "(url, path, params, time, secret) => ({'x-js': 'from-js', 't': time})"
_common.SIGN_MODE = True
ctx = FakeCtx()
out_js = _common.page_sign(ctx, {"q": 1}, url="https://api.example.test/p", method="POST")
assert out_js == {"x-js": "from-js", "t": "123"}, out_js
assert "signInput" in ctx.exposed and ctx.exposed["signInput"]["path"] == "/p"
print("signature engine: OK")

# 运行时 main：GraphQL 两页、第二页重复 id 去重、HTML 标签清洗到 CSV、CSV/SQLite、耗时日志、configHash
class FakeResp:
    def __init__(self, payload):
        self.status_code = 200
        self.headers = {"content-type": "application/json"}
        self.text = json.dumps(payload, ensure_ascii=False)
        self.encoding = "utf-8"
        self.content = self.text.encode("utf-8")
    def json(self):
        return json.loads(self.text)


@contextlib.contextmanager
def fake_prepare():
    yield {"ctx": None, "session": object(), "href": "https://api.example.test/page", "defaults": {}, "data2": {"html": ""}}


def make_fetcher(calls, dup_page2=True):
    def fake_fetch(session, ctx, body, referer=None, **kw):
        p = body["variables"]["page"]
        calls.append(p)
        if p == 1:
            rows = [{"id": "a1", "title": "<b>标题一</b>", "extra": {"k": "v1"}},
                    {"id": "a2", "title": "标题二", "extra": {"k": "v2"}}]
        else:
            rows = [{"id": "a2", "title": "重复条", "extra": {"k": "dup"}},
                    {"id": "a3", "title": "标题三", "extra": {"k": "v3"}}]
        return FakeResp({"data": {"items": rows}, "total": 3})
    return fake_fetch


for f in (m.OUTPUT_FILE, m.OUTPUT_JSONL, m.CSV_FILE, m.SQLITE_FILE):
    if f.exists():
        f.unlink()
m.prepare_round = fake_prepare
m._needs_captcha = lambda resp: False
calls = []
m.fetch_page_with_retry = make_fetcher(calls)
buf = io.StringIO()
with contextlib.redirect_stdout(buf):
    rc = m.main()
log = buf.getvalue()
print(log[-900:])
assert rc == 0 and calls == [1, 2], (rc, calls)
res = json.loads(m.OUTPUT_FILE.read_text(encoding="utf-8"))
assert len(res["rows"]) == 3 and [r["id"] for r in res["rows"]] == ["a1", "a2", "a3"], res["rows"]
assert res.get("configHash") == m.config_fingerprint() and len(res["configHash"]) == 16
assert "去重：跳过 1 条" in log and "本页耗时" in log and "总耗时" in log and "平均每页" in log
assert "预计剩余" in log  # 第 1 页已知总页数 2，会显示预计剩余
csv_bytes = m.CSV_FILE.read_bytes()
assert csv_bytes.startswith(b"\xef\xbb\xbf")
csv_text = csv_bytes.decode("utf-8-sig")
assert "extra.k" in csv_text and "标题一" in csv_text and "<b>" not in csv_text, csv_text
import sqlite3
con = sqlite3.connect(str(m.SQLITE_FILE))
try:
    n_rec = con.execute("SELECT COUNT(*) FROM records").fetchone()[0]
    first_data = json.loads(con.execute("SELECT data FROM records ORDER BY id LIMIT 1").fetchone()[0])
finally:
    con.close()
assert n_rec == 3 and first_data["id"] == "a1"
print("outputs(csv/sqlite)/dedupe/timing: OK")

# 断点续采：指纹一致 → 从第 2 页续；指纹不一致 → 不续采从头抓
one_page = dict(res)
one_page["rows"] = res["rows"][:2]
one_page["endPage"] = 1
m.OUTPUT_FILE.write_text(json.dumps(one_page, ensure_ascii=False), encoding="utf-8")
calls = []
m.fetch_page_with_retry = make_fetcher(calls)
buf = io.StringIO()
with contextlib.redirect_stdout(buf):
    rc = m.main()
log = buf.getvalue()
assert rc == 0 and calls == [2] and "从第 2 页继续" in log, (calls, log[-500:])
res2 = json.loads(m.OUTPUT_FILE.read_text(encoding="utf-8"))
assert len(res2["rows"]) == 3, len(res2["rows"])
# 指纹不一致
bad = dict(one_page); bad["configHash"] = "deadbeefdeadbeef"
m.OUTPUT_FILE.write_text(json.dumps(bad, ensure_ascii=False), encoding="utf-8")
m.OUTPUT_FILE.with_name("result.jsonl").unlink(missing_ok=True)
calls = []
m.fetch_page_with_retry = make_fetcher(calls)
buf = io.StringIO()
with contextlib.redirect_stdout(buf):
    rc = m.main()
log = buf.getvalue()
assert rc == 0 and calls == [1, 2] and "指纹与当前不一致" in log and "不续采" in log, (calls, log[-600:])
print("resume fingerprint: OK")

# ==================== 3. 运行时 HTML 兜底 + 表格/GBK 解码 ====================
html_body = ("<html><head><meta charset='gbk'><title>列表</title></head><body>"
             "<table><tbody>" + "".join(
                 f"<tr><td>运行时识别公告标题第{i}条</td><td>2026-10-0{i}</td><td>公告</td></tr>"
                 for i in range(1, 5)
             ) + "</tbody></table><input id='totalCount' value='12'></body></html>")
html_meta = {
    "url": "https://html.example.test/list",
    "clickedRequest": {"method": "GET", "path": "/list", "host": "html.example.test",
                       "paramNames": ["page", "pageSize"], "headerNames": []},
    "observedRequests": [{"method": "GET", "path": "/list", "host": "html.example.test",
                          "type": "Document", "paramNames": ["page", "pageSize"]}],
}
html_secret = {"observedSamples": [{
    "method": "GET", "path": "/list", "query": "page=1&pageSize=10", "status": 200,
    "responseContentType": "text/html", "response": html_body,
}]}
html_dir = make_export("html-round", html_meta, html_secret)
hi = g.analyze_round(html_dir)
assert hi["httpMethod"] == "GET" and not hi["htmlSpec"], hi.get("htmlSpec")
html_out = TMP / "html-out"
g.generate(html_dir, html_out, start_page=1, end_page=0, info=hi)
hcode = html_out / "运行代码"
sys.path.insert(0, str(hcode))
sys.modules.pop("common", None)
hspec = importlib.util.spec_from_file_location("collector_round2_html", str(hcode / "翻页获取数据.py"))
hm = importlib.util.module_from_spec(hspec)
hspec.loader.exec_module(hm)
import common as _hcommon
assert Path(_hcommon.__file__).resolve() == (hcode / "common.py").resolve(), _hcommon.__file__
sys.path.remove(str(hcode))
sys.modules.pop("common", None)
assert hm.HTML_SPEC == {} and hm.PAGE_DELAY >= 0


class HtmlFakeResp:
    def __init__(self, html_text):
        self.status_code = 200
        self.headers = {"content-type": "text/html"}
        self.text = html_text
        self.encoding = "ISO-8859-1"
        self.content = html_text.encode("gb18030")
    def json(self):
        raise ValueError("not json")


hcalls = []
def html_fetch(session, ctx, body, referer=None, **kw):
    p = body.get("page", 1)
    hcalls.append(p)
    if p == 1:
        return HtmlFakeResp(html_body)
    return HtmlFakeResp("<html><body><table><tbody>" + "".join(
        f"<tr><td>第2页公告标题第{i}条</td><td>2026-10-1{i}</td><td>公告</td></tr>" for i in range(1, 4)
    ) + "</tbody></table></body></html>")


for f in (hm.OUTPUT_FILE, hm.OUTPUT_JSONL, hm.CSV_FILE, hm.SQLITE_FILE):
    if f.exists():
        f.unlink()
hm.prepare_round = fake_prepare
hm._needs_captcha = lambda resp: False
hm.fetch_page_with_retry = html_fetch
hm.PAGE_DELAY = 0
hm.END_PAGE = 2
buf = io.StringIO()
with contextlib.redirect_stdout(buf):
    rc = hm.main()
hlog = buf.getvalue()
print(hlog[-700:])
assert rc == 0, (rc, hlog[-1000:])
assert "运行时从响应 HTML 自动识别到列表结构" in hlog
hres = json.loads(hm.OUTPUT_FILE.read_text(encoding="utf-8"))
assert hres["totalCount"] == 12 and len(hres["rows"]) == 7, (hres["totalCount"], len(hres["rows"]))
assert hres["rows"][0]["title"] == "运行时识别公告标题第1条", hres["rows"][0]
page1_saved = (hm.OUTPUT_DIR / "page-1.html").read_text(encoding="utf-8")
assert "运行时识别公告标题第1条" in page1_saved
print("runtime HTML fallback + GBK decode: OK")

# 二进制响应：按原始字节存 page-N.bin（不做文本解码）
class BinResp:
    def __init__(self, raw):
        self.status_code = 200
        self.headers = {"content-type": "application/x-protobuf"}
        self.content = raw
        self.text = "\x00garbage"
        self.encoding = None
    def json(self):
        raise ValueError("not json")


for f in (hm.OUTPUT_FILE, hm.OUTPUT_JSONL, hm.CSV_FILE, hm.SQLITE_FILE):   # 不清掉上一段的进度会从第 3 页续采
    f.unlink(missing_ok=True)
raw_bin = b"\x08\x96\x01\x12\x05hello\x00\xff"
hm.PAGE_DELAY = 0
hm.END_PAGE = 0
hm.fetch_page_with_retry = lambda *a, **k: BinResp(raw_bin)
buf = io.StringIO()
with contextlib.redirect_stdout(buf):
    rc = hm.main()
blog = buf.getvalue()
assert rc == 0 and "响应是二进制" in blog and "page-1.bin" in blog, (rc, blog[-500:])
saved_bin = hm.OUTPUT_DIR / "page-1.bin"
assert saved_bin.is_file() and saved_bin.read_bytes() == raw_bin
print("binary response: OK")

# ==================== 4. UI 日志限行 ====================
root = g.create_root()
try:
    app = g.App(root)
    for i in range(3600):
        app.log(f"line-{i}")
    app.view.trim_log()
    line_count = int(app.text.index("end-1c").split(".")[0])
    first_line = app.text.get("1.0", "1.end")
    last_line = app.text.get("end-2l", "end-1c")
    print("log lines:", line_count, "first:", first_line, "last:", last_line)
    assert line_count <= app.view.MAX_LOG_LINES + app.view.TRIM_SLACK + 2, line_count
    assert "line-3599" in last_line and "line-0" not in first_line
finally:
    try:
        app._cancel_generate()
    except Exception:
        pass
    try:
        root.destroy()
    except Exception:
        pass
print("ui log trim: OK")

print("ROUND 2 FEATURE TESTS PASSED")
