# -*- coding: utf-8 -*-
"""第二轮独立审查问题的回归测试（P0/P1 关键场景）。全部在临时目录运行，不删除固定目录。"""
import contextlib
import hashlib
import importlib.util
import io
import json
import sqlite3
import sys
import tempfile
import time
from pathlib import Path

sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding="utf-8", errors="replace")
REPO = Path(r"D:\我的资料库\Desktop\collector-repo")
sys.path.insert(0, str(REPO))
_spec = importlib.util.spec_from_file_location("gen_review", str(REPO / "生成采集器.py"))
g = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(g)

from html_list import HTML_LIB  # noqa: E402
_html = {}
exec(HTML_LIB, _html)
infer_html = _html["infer_html_list_spec"]
extract_html = _html["extract_html_rows"]
html_total = _html["html_total_count"]
html_find_date = _html["html_find_date"]

_seq = [0]


def make_gql_export(root: Path):
    rd = root / "gql-round"
    rd.mkdir(parents=True, exist_ok=True)
    body = {
        "operationName": "Search",
        "query": "query Search($page:Int!,$size:Int!,$kw:String){items(id title){id title}}",
        "variables": {"page": 1, "size": 10, "keyword": "abc"},
    }
    meta = {
        "url": "https://api.example.test/graphql",
        "userAgent": "Mozilla/5.0 test", "status": 200, "seedCookies": [],
        "observedRequests": [], "stage2": {},
        "clickedRequest": {"method": "POST", "path": "/graphql", "host": "api.example.test",
                           "paramNames": [], "bodyNames": ["operationName", "query", "variables"],
                           "headerNames": ["Content-Type"], "contentType": "application/json"},
    }
    secret = {"observedSamples": [{
        "method": "POST", "path": "/graphql", "contentType": "application/json",
        "body": json.dumps(body, ensure_ascii=False), "status": 200,
        "responseContentType": "application/json",
        "response": json.dumps({"data": {"items": [{"id": "g1"}], "total": 3}}, ensure_ascii=False),
    }]}
    (rd / "round.json").write_text(json.dumps(meta, ensure_ascii=False), encoding="utf-8")
    (rd / "round.secret.json").write_text(json.dumps(secret, ensure_ascii=False), encoding="utf-8")
    return rd


def load_collector(out_dir: Path, config_updates=None):
    """加载生成项目；严格隔离 sys.path / common，断言 common 来自当前项目。"""
    _seq[0] += 1
    if config_updates is not None:
        cfg_path = out_dir / "运行代码" / "config.json"
        cfg = json.loads(cfg_path.read_text(encoding="utf-8"))
        cfg.update(config_updates)
        cfg_path.write_text(json.dumps(cfg, ensure_ascii=False, indent=2), encoding="utf-8")
    code_dir = out_dir / "运行代码"
    old_path = list(sys.path)
    sys.modules.pop("common", None)
    sys.path.insert(0, str(code_dir))
    try:
        spec = importlib.util.spec_from_file_location(f"col_review_{_seq[0]}", str(code_dir / "翻页获取数据.py"))
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)
        common_mod = sys.modules.get("common")
        assert common_mod is not None
        assert Path(common_mod.__file__).resolve() == (code_dir / "common.py").resolve()
        return mod, common_mod
    finally:
        sys.path[:] = old_path
        sys.modules.pop("common", None)


def fresh_project(root: Path, config_updates=None):
    rd = make_gql_export(root)
    info = g.analyze_round(rd)
    out = root / "proj"
    g.generate(rd, out, start_page=1, end_page=0, info=info)
    mod, common_mod = load_collector(out, config_updates)
    mod.PAGE_DELAY = 0
    mod._ACTIVE_PAGE_DELAY = 0
    return out, mod, common_mod, info


class FakeResp:
    def __init__(self, payload=None, raw=None, ctype="application/json", encoding="utf-8"):
        if raw is not None:
            self.content = bytes(raw)
            self.text = raw.decode(encoding, errors="replace") if isinstance(raw, (bytes, bytearray)) else str(raw)
            self._payload = payload
        else:
            self.text = json.dumps(payload, ensure_ascii=False)
            self.content = self.text.encode("utf-8")
            self._payload = payload
        self.status_code = 200
        self.headers = {"content-type": ctype}
        self.encoding = encoding

    def json(self):
        if self._payload is None:
            return json.loads(self.text)
        return self._payload


@contextlib.contextmanager
def fake_prepare():
    yield {"ctx": None, "session": object(), "href": "https://api.example.test/page",
           "defaults": {}, "data2": {"html": ""}}


def run_main(mod, fetch, log_limit=1600):
    mod.prepare_round = fake_prepare
    mod._needs_captcha = lambda resp: False
    mod.fetch_page_with_retry = fetch
    buf = io.StringIO()
    with contextlib.redirect_stdout(buf):
        rc = mod.main()
    return rc, buf.getvalue()


def seed_result(mod, rows, end_page, total=3, next_cursor=None, start_page=1, completed=False,
                config_hash="auto", page_size=None, search=""):
    mod.OUTPUT_FILE.parent.mkdir(parents=True, exist_ok=True)
    data = {
        "totalCount": total, "startPage": start_page, "endPage": end_page,
        "pageSize": mod.PAGE_SIZE if page_size is None else page_size, "search": search, "rows": rows,
        "nextCursor": next_cursor, "completed": completed,
    }
    if config_hash == "auto":
        data["configHash"] = mod.config_fingerprint()
    elif config_hash is not None:
        data["configHash"] = config_hash
    mod.OUTPUT_FILE.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
    return data


def graphql_fetch(calls, responder):
    def fetch(session, ctx, body, referer=None, **kw):
        page = body.get("variables", {}).get("page")
        calls.append(page)
        return responder(page)
    return fetch


# ==================== P0-01 / P0-02：自检隔离 ====================
def make_fake_project(root: Path, mode: str):
    code = root / "运行代码"
    data = root / "响应数据"
    code.mkdir(parents=True, exist_ok=True)
    data.mkdir(parents=True, exist_ok=True)
    script = f'''# -*- coding: utf-8 -*-
from pathlib import Path
START_PAGE = 1
END_PAGE = 0
RESUME = True
PAGING = {{}}
OUTPUT_DIR = Path(__file__).resolve().parent.parent / "响应数据"
OUTPUT_FILE = OUTPUT_DIR / "result.json"
OUTPUT_JSONL = OUTPUT_DIR / "result.jsonl"
def main():
    OUTPUT_DIR.mkdir(parents=True, exist_ok=True)
    if {mode!r} == "fail":
        return 4
    if {mode!r} == "bin":
        (OUTPUT_DIR / "page-1.bin").write_bytes(b"x" * 600)
        (OUTPUT_DIR / "result.json").write_text('{{"rows": []}}', encoding="utf-8")
        return 0
    (OUTPUT_DIR / "result.json").write_text('{{"rows": [{{"id": 1}}]}}', encoding="utf-8")
    (OUTPUT_DIR / "page-1.html").write_text("<html><body>" + "x" * 300 + "</body></html>", encoding="utf-8")
    return 0
'''
    (code / "翻页获取数据.py").write_text(script, encoding="utf-8")
    files = {
        data / "result.json": b'{"rows":[{"id":"formal-old"}],"endPage":2}',
        data / "result.jsonl": b'{"id":"formal-old"}\n',
        data / "page-1.html": b"<html>formal page</html>",
        data / "page-notes.txt": "不要删我".encode("utf-8"),
    }
    for p, b in files.items():
        p.write_bytes(b)
    return files


with tempfile.TemporaryDirectory(prefix="review-selftest-") as td:
    root = Path(td)
    for mode in ("fail", "ok", "bin"):
        proj = root / f"proj-{mode}"
        formal = make_fake_project(proj, mode)
        st = g.selftest(proj)
        if mode == "ok":
            assert st.get("ok") is True, st
        else:
            assert st.get("ok") is False, (mode, st)
        for p, old in formal.items():
            assert p.is_file() and p.read_bytes() == old, (mode, p, "正式文件被自检改动/删除")
        assert sorted(x.name for x in (proj / "响应数据").iterdir()) == sorted(p.name for p in formal)
print("P0-01/02 selftest isolation: OK")

# ==================== HTML 引擎 P1-14/15 / P2-11 ====================
def html_rows_count(name, html):
    spec = infer_html(spec_html := html)
    assert spec, (name, "未推断出 HTML_SPEC")
    return extract_html(spec_html, spec)


assert len(html_rows_count("h3", "<html><body><ul>" + "".join(
    f"<li><h3>重要通知标题第{i}条</h3><span>2026-11-0{i}</span></li>" for i in range(1, 5)) + "</ul></body></html>")) == 4
assert len(html_rows_count("text", "<html><body><ul>" + "".join(
    f"<li>关于纯文本政府采购公告第{i}号 2026-11-0{i}</li>" for i in range(1, 5)) + "</ul></body></html>")) == 4
assert len(html_rows_count("empty-href", "<html><body><ul>" + "".join(
    f"<li><a href=''>空链接公告标题第{i}条</a><span>2026-11-0{i}</span></li>" for i in range(1, 5)) + "</ul></body></html>")) == 4
rows_th = html_rows_count("th", "<html><body><table><thead><tr><th>Document title</th><th>Date</th><th>Type</th></tr></thead><tbody>" + "".join(
    f"<tr><td>表格公告标题第{i}条</td><td>2026-11-0{i}</td><td>公告</td></tr>" for i in range(1, 5)) + "</tbody></table></body></html>")
assert len(rows_th) == 4 and all("document title" not in r["title"].lower() for r in rows_th)
nav_html = ("<html><body><div class='content'><ul>" + "".join(
    f"<li><a href='/detail/{i}'>内容记录标题第{i}条</a><span>2026-11-0{i}</span></li>" for i in range(1, 6)) +
    "</ul></div><nav><ul>" + "".join(f"<li><a href='/nav/{i}'>导航菜单{i}</a></li>" for i in range(1, 3)) + "</ul></nav></body></html>")
assert len(html_rows_count("nav", nav_html)) == 5
plain_nav_html = ("<html><body><ul>" + "".join(
    f"<li><a href='/detail/{i}'>内容记录标题第{i}条</a><span>2026-11-0{i}</span></li>" for i in range(1, 6)) +
    "</ul><ul>" + "".join(f"<li><a href='/nav/{i}'>{t}</a></li>" for i, t in enumerate(["Home", "关于我们"], 1)) +
    "</ul></body></html>")
assert len(html_rows_count("nav-plain", plain_nav_html)) == 5
same_title_html = "<html><body><ul class='records'>" + "".join(
    f"<li class='rec'><span class='title'>同名记录标题</span><span class='date'>2026-11-0{i}</span></li>" for i in range(1, 5)) + "</ul></body></html>"
assert len(html_rows_count("same-title", same_title_html)) == 4
rel_html = "<html><body><ul class='records'>" + "".join(
    f"<li class='rec'><a href='/detail/{i}'>短标题第{i}条</a><a href='/other/{i}'>非常长的其他链接文字说明{i}</a>"
    f"<span class='date'>2026-11-0{i}</span></li>" for i in range(1, 5)) + "</ul></body></html>"
rel_rows = html_rows_count("link-rel", rel_html)
assert rel_rows[0]["url"] == "/detail/1", rel_rows[0]
assert html_total("<html><body><input name='pageNum' value='1'><input id='totalCount' value='123'></body></html>") == 123
assert html_total("<html><body><input id='pageCount' value='12'></body></html>") is None
assert html_total("<html><body><p>共 12 页</p></body></html>") is None
assert html_total("<html><body><p>共 12 条</p></body></html>") == 12
assert html_find_date("2026-45-95") == "" and html_find_date("2026-12-12345") == ""
assert html_find_date("2026-02-29") == "" and html_find_date("2024-02-29") == "2024-02-29"
print("P1-14/15 + P2-11 HTML engine: OK")

# ==================== P0-03：指纹与旧结果不合并 ====================
with tempfile.TemporaryDirectory(prefix="review-fp-") as td:
    out, mod, common_mod, info = fresh_project(Path(td), {"pageSize": 2, "endPage": 2})
    # 指纹字段覆盖：等价模板初始页码不变，DEFAULTS/PAGE_ZERO_BASED/DEDUPE_KEY 会变
    fp0 = mod.config_fingerprint()
    old_tpl_page = mod.BODY_TEMPLATE["variables"]["page"]
    mod.BODY_TEMPLATE["variables"]["page"] = 9
    assert mod.config_fingerprint() == fp0, "被 build_body 覆盖的初始页码不应改变指纹"
    mod.BODY_TEMPLATE["variables"]["page"] = old_tpl_page
    mod.DEFAULTS["region"] = "N"
    assert mod.config_fingerprint() != fp0, "DEFAULTS 必须进入指纹"
    mod.DEFAULTS.pop("region", None)
    mod.PAGE_ZERO_BASED = True
    assert mod.config_fingerprint() != fp0, "PAGE_ZERO_BASED 必须进入指纹"
    mod.PAGE_ZERO_BASED = False
    mod.DEDUPE_KEY = "id"
    assert mod.config_fingerprint() != fp0, "DEDUPE_KEY 必须进入指纹"
    mod.DEDUPE_KEY = ""
    mod.DEFAULTS.clear(); mod.PAGE_ZERO_BASED = None; mod.START_PAGE = 1
    seed_result(mod, [{"id": "A-1"}], 1, total=2, next_cursor=None, start_page=1,
                completed=False, config_hash=None)
    calls = []
    mod.fetch_page_with_retry = graphql_fetch(calls, lambda p: FakeResp({"data": {"items": [{"id": f"B-{p}"}]}, "total": 4}))
    rc, log = run_main(mod, mod.fetch_page_with_retry)
    assert rc == 0 and "缺少配置指纹" in log and calls == [1, 2], (rc, calls, log[-800:])
    res = json.loads(mod.OUTPUT_FILE.read_text(encoding="utf-8"))
    assert [r["id"] for r in res["rows"]] == ["B-1", "B-2"], res["rows"]

    # 起始页不同（即使原指纹匹配）：不合并旧行
    mod.START_PAGE = 2
    mod.PAGE_SIZE = 1
    mod.END_PAGE = 3
    seed_result(mod, [{"id": "old-1"}, {"id": "old-2"}], 2, total=3, start_page=1, completed=False)
    calls = []
    mod.fetch_page_with_retry = graphql_fetch(calls, lambda p: FakeResp({"data": {"items": [{"id": f"P-{p}"}]}, "total": 3}))
    rc, log = run_main(mod, mod.fetch_page_with_retry)
    assert rc == 0 and calls == [2, 3] and "起始页与上次不同" in log, (rc, calls, log[-800:])
    res = json.loads(mod.OUTPUT_FILE.read_text(encoding="utf-8"))
    assert res["startPage"] == 2 and [r["id"] for r in res["rows"]] == ["P-2", "P-3"], res
print("P0-03 fingerprint/resume isolation: OK")

# ==================== P0-04：游标断点保存 nextCursor ====================
with tempfile.TemporaryDirectory(prefix="review-cursor-") as td:
    out, mod, common_mod, info = fresh_project(Path(td), {"pageSize": 2, "endPage": 1, "maxPages": 10})
    mod.PAGING = {"cursor": ["nextCursor"], "mode": "cursor", "page": None, "size": None, "search": None}
    mod.BODY_TEMPLATE = {"nextCursor": "", "size": 1}
    mod.JSON_FIELDS = []
    mod.PAGE_SIZE = 1
    mod.END_PAGE = 1
    responses = {
        "": {"rows": [{"id": 1}], "nextCursor": "c2", "totalCount": 3, "hasNext": True},
        "c2": {"rows": [{"id": 2}], "nextCursor": "c3", "totalCount": 3, "hasNext": True},
        "c3": {"rows": [{"id": 3}], "nextCursor": "", "totalCount": 3, "hasNext": False},
    }
    seen_cursors = []
    def fetch_cursor(session, ctx, body, referer=None, **kw):
        cur = body.get("nextCursor") or ""
        seen_cursors.append(cur)
        return FakeResp(responses[cur])
    rc, log = run_main(mod, fetch_cursor)
    assert rc == 0 and seen_cursors == [""], (rc, seen_cursors, log[-600:])
    saved = json.loads(mod.OUTPUT_FILE.read_text(encoding="utf-8"))
    assert saved["nextCursor"] == "c2" and saved["endPage"] == 1, saved
    # 重启并扩大 endPage 到 3：必须带 c2 从第 2 页继续
    mod.END_PAGE = 3
    seen_cursors = []
    rc, log = run_main(mod, fetch_cursor)
    assert rc == 0 and seen_cursors == ["c2", "c3"], (rc, seen_cursors, log[-900:])
    res = json.loads(mod.OUTPUT_FILE.read_text(encoding="utf-8"))
    assert [r["id"] for r in res["rows"]] == [1, 2, 3] and res["endPage"] == 3, res
    assert "从第 2 页继续" in log
print("P0-04 cursor resume: OK")

# ==================== P0-05 / P0-06 / P0-07 ====================
with tempfile.TemporaryDirectory(prefix="review-range-") as td:
    out, mod, common_mod, info = fresh_project(Path(td), {"pageSize": 2, "endPage": 3, "resume": False})
    seed_result(mod, [{"id": "keep-1"}, {"id": "keep-2"}, {"id": "keep-3"}], 1, total=3, config_hash=None)
    old_bytes = mod.OUTPUT_FILE.read_bytes()
    old_jsonl = b'{"id":"keep-1"}\n{"id":"keep-2"}\n{"id":"keep-3"}\n'
    mod.OUTPUT_JSONL.write_bytes(old_jsonl)
    mod.START_PAGE = 4; mod.END_PAGE = 2
    calls = []
    mod.fetch_page_with_retry = graphql_fetch(calls, lambda p: FakeResp({"data": {"items": []}}))
    rc, log = run_main(mod, mod.fetch_page_with_retry)
    assert rc == 2 and calls == [] and mod.OUTPUT_FILE.read_bytes() == old_bytes and mod.OUTPUT_JSONL.read_bytes() == old_jsonl, (rc, calls)
    # 空首页：保留旧结果，不写虚假结束页
    mod.START_PAGE = 1; mod.END_PAGE = 99; mod.RESUME = False
    calls = []
    mod.fetch_page_with_retry = graphql_fetch(calls, lambda p: FakeResp({"data": {"items": []}}))
    rc, log = run_main(mod, mod.fetch_page_with_retry)
    assert rc == 5 and calls == [1] and mod.OUTPUT_FILE.read_bytes() == old_bytes and mod.OUTPUT_JSONL.read_bytes() == old_jsonl, (rc, calls, log[-600:])
    # maxPages=0：按默认安全上限；重复 JSON 无翻页依据应自行停止
    mod.START_PAGE = 1; mod.END_PAGE = 0; mod.MAX_PAGES = 0; mod.RESUME = False
    mod.OUTPUT_FILE.unlink(missing_ok=True); mod.OUTPUT_JSONL.unlink(missing_ok=True)
    calls = []
    same_payload = {"data": {"items": [{"id": "same"}]}}
    mod.fetch_page_with_retry = graphql_fetch(calls, lambda p: FakeResp(same_payload))
    rc, log = run_main(mod, mod.fetch_page_with_retry)
    assert rc == 0 and calls == [1, 2] and "连续两页响应相同" in log, (rc, calls, log[-800:])
print("P0-05/07 invalid range + empty page + repeat stop: OK")

with tempfile.TemporaryDirectory(prefix="review-sqlite-") as td:
    out, mod, common_mod, info = fresh_project(Path(td))
    mod.OUTPUT_FORMATS = ["json", "sqlite"]
    mod.OUTPUT_FILE.write_text('{"rows":[{"id":"old"}]}', encoding="utf-8")
    mod._write_extra_outputs([{"id": "old"}])
    assert mod.SQLITE_FILE.is_file()
    con = sqlite3.connect(str(mod.SQLITE_FILE)); old_count = con.execute("SELECT COUNT(*) FROM records").fetchone()[0]; con.close()
    orig_replace = Path.replace
    def fake_replace(self, target):
        if Path(target).name == "result.db":
            raise PermissionError("replace blocked")
        return orig_replace(self, target)
    Path.replace = fake_replace
    try:
        errs = mod._write_extra_outputs([{"id": "new"}])
    finally:
        Path.replace = orig_replace
    assert errs and any("SQLite" in e for e in errs), errs
    assert mod.SQLITE_FILE.is_file(), "替换失败后旧数据库必须保留"
    con = sqlite3.connect(str(mod.SQLITE_FILE)); cnt = con.execute("SELECT COUNT(*) FROM records").fetchone()[0]; con.close()
    assert cnt == old_count
    assert not mod.SQLITE_FILE.with_name("result.db.tmp").exists()
print("P0-06 SQLite replace keeps old DB: OK")

# ==================== P1-01 / P1-02 / P1-03 / P1-04 ====================
with tempfile.TemporaryDirectory(prefix="review-dedupe-") as td:
    out, mod, common_mod, info = fresh_project(Path(td), {"pageSize": 1, "endPage": 3})
    mod.PAGE_SIZE = 1; mod.END_PAGE = 3; mod.DEDUPE_KEY = "id"; mod.RESUME = False
    mod.OUTPUT_FILE.unlink(missing_ok=True)
    calls = []
    def fetch_dedupe(session, ctx, body, referer=None, **kw):
        p = body["variables"]["page"]
        calls.append(p)
        rows = {1: [{"id": 1}], 2: [{"id": 1}], 3: [{"id": 3}]}[p]
        return FakeResp({"data": {"items": rows}, "totalCount": 3, "hasNext": p < 3})
    rc, log = run_main(mod, fetch_dedupe)
    assert rc == 0 and calls == [1, 2, 3], (rc, calls, log[-900:])
    res = json.loads(mod.OUTPUT_FILE.read_text(encoding="utf-8"))
    assert [r["id"] for r in res["rows"]] == [1, 3] and res["endPage"] == 3, res
print("P1-01 full duplicate page continues: OK")

# 正式采集的中间整页重复仍继续；保留去重行数边界并标注未确认完整性。
with tempfile.TemporaryDirectory(prefix="review-repeat-middle-") as td:
    out, mod, common_mod, info = fresh_project(Path(td), {"pageSize": 2, "endPage": 0, "resume": False,
                                                              "dedupeKey": "id"})
    mod.PAGE_SIZE = 2; mod.END_PAGE = 0; mod.DEDUPE_KEY = "id"; mod.RESUME = False
    calls = []
    pages = {1: [{"id": 1}, {"id": 2}], 2: [{"id": 1}, {"id": 2}], 3: [{"id": 3}]}
    def fetch_repeat_middle(session, ctx, body, referer=None, **kw):
        p = body["variables"]["page"]; calls.append(p)
        return FakeResp({"data": {"items": pages[p]}, "totalCount": 3, "hasNext": p < 3})
    rc, log = run_main(mod, fetch_repeat_middle)
    result = json.loads(mod.OUTPUT_FILE.read_text(encoding="utf-8"))
    assert rc == 0 and calls == [1, 2, 3], (rc, calls, log[-700:])
    assert [r["id"] for r in result["rows"]] == [1, 2, 3], result
    assert result["pageCounts"] == [2, 0, 1] and result["pageWarnings"][0]["page"] == 2, result
    assert result["runStatus"] == "incomplete" and result["completed"] is False, result
print("P1-18 repeated middle page: continue, retain page ledger, mark incomplete: OK")

with tempfile.TemporaryDirectory(prefix="review-total-") as td:
    out, mod, common_mod, info = fresh_project(Path(td), {"pageSize": 1, "endPage": 3})
    assert mod.pick_total_found({"count": 2, "totalCount": 8, "items": [{"id": 1}, {"id": 2}]}) == 8
    assert mod.pick_total_found({"totalCount": 8, "count": 2, "items": [{"id": 1}, {"id": 2}]}) == 8
    mod.PAGE_SIZE = 1; mod.END_PAGE = 3; mod.RESUME = False
    mod.OUTPUT_FILE.unlink(missing_ok=True)
    calls = []
    def fetch_unknown(session, ctx, body, referer=None, **kw):
        p = body["variables"]["page"]; calls.append(p)
        if p == 2:
            raise RuntimeError("page2 fail")
        return FakeResp({"data": {"items": [{"id": p}]}, "hasNext": True})
    rc, log = run_main(mod, fetch_unknown)
    assert rc == 4 and calls == [1, 2], (rc, calls)
    data = json.loads(mod.OUTPUT_FILE.read_text(encoding="utf-8"))
    assert data["totalCount"] is None and data["endPage"] == 1, data
    mod.END_PAGE = 3
    mod.RESUME = True
    calls = []
    def fetch_unknown2(session, ctx, body, referer=None, **kw):
        p = body["variables"]["page"]; calls.append(p)
        return FakeResp({"data": {"items": [{"id": p}]}, "hasNext": p < 3})
    rc, log = run_main(mod, fetch_unknown2)
    assert rc == 0 and calls == [2, 3] and "从第 2 页继续" in log, (rc, calls, log[-900:])
    data = json.loads(mod.OUTPUT_FILE.read_text(encoding="utf-8"))
    assert data["totalCount"] is None and [r["id"] for r in data["rows"]] == [1, 2, 3], data
    # P1-04 非字典行：首次保存就过滤，不出现恢复时静默丢失
    mod.PAGE_SIZE = 1; mod.END_PAGE = 1; mod.RESUME = False
    mod.OUTPUT_FILE.unlink(missing_ok=True)
    rc, log = run_main(mod, lambda *a, **k: FakeResp({"rows": [{"id": 1}, 3], "total": 1, "hasNext": False}))
    data = json.loads(mod.OUTPUT_FILE.read_text(encoding="utf-8"))
    assert data["rows"] == [{"id": 1}] and "非对象记录" in log, (data, log[-500:])
print("P1-02/03/04 unknown total + priority + non-dict: OK")

# ==================== P1-06/07 配置一致性 & 回滚 & 写入失败 ====================
with tempfile.TemporaryDirectory(prefix="review-config-") as td:
    root = Path(td)
    out, mod, common_mod, info = fresh_project(root)
    # 非法字段整份拒绝：不能先应用 startPage=3 再用默认 endPage
    cfg_path = out / "运行代码" / "config.json"
    good_cfg = json.loads(cfg_path.read_text(encoding="utf-8"))
    bad_cfg = dict(good_cfg); bad_cfg.update({"startPage": 3, "endPage": "bad", "resume": False, "bodyKind": "form"})
    cfg_path.write_text(json.dumps(bad_cfg, ensure_ascii=False), encoding="utf-8")
    buf = io.StringIO()
    with contextlib.redirect_stdout(buf):
        mod2, common2 = load_collector(out)
    assert mod2.START_PAGE == 1 and mod2.END_PAGE == 0 and mod2.RESUME is True and mod2.BODY_KIND == "json", (mod2.START_PAGE, mod2.END_PAGE, mod2.RESUME, mod2.BODY_KIND)
    assert common2.BODY_KIND == "json" and "读取 config.json 失败" in buf.getvalue()
    # 合法 bodyKind 必须同时作用于 common 和 collect
    ok_cfg = dict(good_cfg); ok_cfg.update({"bodyKind": "form", "requestTimeout": 12})
    cfg_path.write_text(json.dumps(ok_cfg, ensure_ascii=False), encoding="utf-8")
    mod3, common3 = load_collector(out)
    assert mod3.BODY_KIND == "form" and common3.BODY_KIND == "form" and common3.REQUEST_TIMEOUT == 12
    # bodyKind 配置=form、脚本=json 时，自检变体失败必须精确恢复原文件
    script_p = out / "运行代码" / "翻页获取数据.py"
    script_t = script_p.read_text(encoding="utf-8")
    script_t = script_t.replace('BODY_KIND = "form"', 'BODY_KIND = "json"', 1)
    script_p.write_text(script_t, encoding="utf-8")
    before = {p: p.read_bytes() for p in (script_p, out / "运行代码" / "common.py", cfg_path)}
    orig_st = g.selftest
    def always_fail(project_dir, on_output=None):
        return {"ok": False, "how": "fail", "detail": "mock fail", "log": ""}
    g.selftest = always_fail
    try:
        st = g.selftest_with_variants(out)
    finally:
        g.selftest = orig_st
    assert st.get("ok") is False and st.get("tried"), st
    for p, b in before.items():
        assert p.read_bytes() == b, p
    print("P1-06 config atomic + rollback: OK")

    # P1-07 重新生成保留运行参数；配置写入失败必须抛错；set_project_end_page 写失败返回 False
    cfg_now = json.loads(cfg_path.read_text(encoding="utf-8"))
    cfg_now.update({"startPage": 6, "resume": False, "dedupeKey": "id", "bodyKind": "json"})
    cfg_path.write_text(json.dumps(cfg_now, ensure_ascii=False), encoding="utf-8")
    rd2 = make_gql_export(root / "regen")
    info2 = g.analyze_round(rd2)
    g.generate(rd2, out, start_page=1, end_page=0, info=info2)
    kept = json.loads(cfg_path.read_text(encoding="utf-8"))
    assert kept["startPage"] == 6 and kept["resume"] is False and kept["dedupeKey"] == "id", kept
    assert g.set_project_end_page(out, 7) is True
    assert json.loads(cfg_path.read_text(encoding="utf-8"))["endPage"] == 7
    assert "END_PAGE = 7" in script_p.read_text(encoding="utf-8")

with tempfile.TemporaryDirectory(prefix="review-endfail-") as td:
    out, mod, common_mod, info = fresh_project(Path(td))
    orig_replace = Path.replace
    def block_cfg(self, target):
        if Path(target).name == "config.json":
            raise PermissionError("readonly config")
        return orig_replace(self, target)
    Path.replace = block_cfg
    try:
        assert g.set_project_end_page(out, 7) is False
    finally:
        Path.replace = orig_replace
    cfg = json.loads((out / "运行代码" / "config.json").read_text(encoding="utf-8"))
    assert cfg["endPage"] == 0
    # 生成时写 config 失败必须报错（不能静默成功）
    rd2 = make_gql_export(Path(td) / "regen2")
    info2 = g.analyze_round(rd2)
    orig_write_atomic = g._write_text_atomic
    def bad_write(path, text):
        if Path(path).name == "config.json":
            raise PermissionError("config readonly")
        return orig_write_atomic(path, text)
    g._write_text_atomic = bad_write
    try:
        try:
            g.generate(rd2, out, start_page=1, end_page=0, info=info2)
            raise AssertionError("generate 应抛 config 写失败")
        except RuntimeError as exc:
            assert "config.json" in str(exc)
    finally:
        g._write_text_atomic = orig_write_atomic
print("P1-07 preserve config + write failure: OK")

# ==================== P1-12/13 GraphQL 搜索词与协议错误 ====================
with tempfile.TemporaryDirectory(prefix="review-gql-") as td:
    out, mod, common_mod, info = fresh_project(Path(td))
    assert info["paging"]["search"] == ["variables", "keyword"], info["paging"]
    cfg_path = out / "运行代码" / "config.json"
    cfg = json.loads(cfg_path.read_text(encoding="utf-8"))
    cfg["search"] = "new-keyword"
    cfg_path.write_text(json.dumps(cfg, ensure_ascii=False), encoding="utf-8")
    mod2, common2 = load_collector(out)
    b = mod2.build_body(2, 5)
    assert b["query"].startswith("query Search(") and b["variables"]["keyword"] == "new-keyword", b
    assert b["variables"]["page"] == 2 and b["variables"]["size"] == 5, b
    # 协议错误对象不能当正常行/成功
    assert mod2.pick_protocol_error({"data": None, "errors": [{"message": "bad query"}]}) == "bad query"
    assert mod2.pick_rows({"data": None, "errors": [{"message": "bad query"}]}) == []
    rpc_err = {"jsonrpc": "2.0", "error": {"code": 1, "data": [{"detail": "bad"}]}}
    assert mod2.pick_protocol_error(rpc_err) and mod2.pick_rows(rpc_err) == []
    mod2.RESUME = False; mod2.END_PAGE = 1; mod2.PAGE_DELAY = 0
    rc, log = run_main(mod2, lambda *a, **k: FakeResp({"data": None, "errors": [{"message": "bad query"}]}))
    assert rc == 4 and "协议错误" in log and not mod2.OUTPUT_FILE.exists(), (rc, log[-500:])
    rc, log = run_main(mod2, lambda *a, **k: FakeResp(rpc_err))
    assert rc == 4 and "协议错误" in log, (rc, log[-500:])
print("P1-12/13 GraphQL search + protocol errors: OK")

# ==================== P1-16 二进制分类 / 旧进度不被污染 ====================
with tempfile.TemporaryDirectory(prefix="review-bin-") as td:
    out, mod, common_mod, info = fresh_project(Path(td), {"pageSize": 2, "endPage": 0, "resume": False})
    mod.PAGE_SIZE = 2; mod.END_PAGE = 0; mod.RESUME = False
    raw = b"[\x00\xff\x01\x02"
    calls = []
    def fetch_bin(session, ctx, body, referer=None, **kw):
        calls.append(body.get("variables", {}).get("page")); return FakeResp(raw=raw, ctype="application/octet-stream", encoding="latin-1")
    rc, log = run_main(mod, fetch_bin)
    assert rc == 0 and calls == [1] and "二进制" in log, (rc, calls, log[-600:])
    assert (mod.OUTPUT_DIR / "page-1.bin").read_bytes() == raw
    assert not mod.OUTPUT_FILE.exists(), "纯二进制不应写/覆盖 result.json"
    # 已有 JSON 断点，下一页返回二进制：不能把旧 JSON 标记成新页码/并吞掉
    seed_result(mod, [{"id": 1}], 1, total=3, config_hash="auto", page_size=2)
    old_bytes = mod.OUTPUT_FILE.read_bytes()
    mod.RESUME = True; mod.END_PAGE = 3
    calls = []
    rc, log = run_main(mod, fetch_bin)
    assert rc == 0 and mod.OUTPUT_FILE.read_bytes() == old_bytes and "不并入 JSON 进度" in log, (rc, calls, log[-700:])
print("P1-16 binary response/progress: OK")

# ==================== P1-17 表单自检两页校验 ====================
with tempfile.TemporaryDirectory(prefix="review-formst-") as td:
    root = Path(td)
    code = root / "运行代码"; data = root / "响应数据"
    code.mkdir(parents=True); data.mkdir(parents=True)
    script = '''# -*- coding: utf-8 -*-
import json
from pathlib import Path
START_PAGE = 1
END_PAGE = 0
RESUME = True
PAGING = {"viaForm": True, "action": "/page", "page": ["page"]}
OUTPUT_DIR = Path(__file__).resolve().parent.parent / "响应数据"
OUTPUT_FILE = OUTPUT_DIR / "result.json"
OUTPUT_JSONL = OUTPUT_DIR / "result.jsonl"
def main():
    OUTPUT_DIR.mkdir(parents=True, exist_ok=True)
    (OUTPUT_DIR / "result.json").write_text(json.dumps({"rows": [{"id": 1}], "endPage": 1}), encoding="utf-8")
    return 0
'''
    (code / "翻页获取数据.py").write_text(script, encoding="utf-8")
    st = g.selftest(root)
    assert st.get("ok") is False and "没跑完两页" in st.get("detail", ""), st
print("P1-17 form selftest requires 2 pages: OK")

# ==================== P1-05 / P2-10 / P2-15 / P2-03 补充 ====================
with tempfile.TemporaryDirectory(prefix="review-extra-") as td:
    root = Path(td)
    out, mod, common_mod, info = fresh_project(root, {"outputFormats": []})
    mod.OUTPUT_FORMATS = []
    mod.PAGE_SIZE = 1; mod.END_PAGE = 1; mod.RESUME = False
    calls = []
    rc, log = run_main(mod, graphql_fetch(calls, lambda p: FakeResp({"data": {"items": [{"id": 1}]}, "total": 1})))
    assert rc == 0 and mod.OUTPUT_FILE.is_file(), (rc, log[-500:])
    assert not mod.OUTPUT_JSONL.exists() and not mod.CSV_FILE.exists() and not mod.SQLITE_FILE.exists()
    # P2-10 扁平化同名键不覆盖，HTML 清洗只处理真标签
    flat = mod._flatten_row({"a.b": "first", "a": {"b": "second"}})
    assert flat.get("a\\.b") == "first" and flat.get("a.b") == "second", flat
    assert mod._clean_cell("1 < 2 and 3 > 0") == "1 < 2 and 3 > 0"
    assert mod._clean_cell("<b>标题</b>") == "标题"

    # P2-15 JSON-RPC params 是位置参数数组：[{"pageNo":1,"pageSize":2}]
    rd = root / "rpc-list"
    rd.mkdir(parents=True, exist_ok=True)
    rpc_body = {"jsonrpc": "2.0", "id": 1, "method": "search", "params": [{"pageNo": 1, "pageSize": 2}]}
    meta = {"url": "https://api.example.test/rpc", "userAgent": "UA", "status": 200,
            "seedCookies": [], "observedRequests": [], "stage2": {},
            "clickedRequest": {"method": "POST", "path": "/rpc", "host": "api.example.test",
                               "paramNames": [], "bodyNames": ["jsonrpc", "id", "method", "params"],
                               "headerNames": ["Content-Type"], "contentType": "application/json"}}
    secret = {"observedSamples": [{"method": "POST", "path": "/rpc", "contentType": "application/json",
                                   "body": json.dumps(rpc_body), "status": 200,
                                   "responseContentType": "application/json",
                                   "response": json.dumps({"jsonrpc": "2.0", "result": {"items": [{"id": 1}], "total": 2}})}]}
    (rd / "round.json").write_text(json.dumps(meta, ensure_ascii=False), encoding="utf-8")
    (rd / "round.secret.json").write_text(json.dumps(secret, ensure_ascii=False), encoding="utf-8")
    rinfo = g.analyze_round(rd)
    assert rinfo["paging"]["page"] == ["params", 0, "pageNo"], rinfo["paging"]
    assert rinfo["paging"]["size"] == ["params", 0, "pageSize"], rinfo["paging"]
    assert g._template_page_size(rinfo) == 2, rinfo["paging"]
    rout = root / "rpc-out"
    g.generate(rd, rout, start_page=1, end_page=0, info=rinfo)
    rmod, rcommon = load_collector(rout)
    rb = rmod.build_body(3, 5)
    assert rb["params"][0]["pageNo"] == 3 and rb["params"][0]["pageSize"] == 5, rb
    assert rb["method"] == "search" and rb["params"][0]["pageNo"] == 3

    # P2-03 子进程日志分块解码：UTF-8 中文字符被拆到两块也不能乱码
    logf = root / "split.log"
    got = []
    raw_text = "abc中文".encode("utf-8")
    logf.write_bytes(raw_text[:-1])
    reader = g._LogTailReader(logf, got.append)
    reader.drain()
    with open(logf, "ab") as fh:
        fh.write(raw_text[-1:])
    reader.drain(final=True)
    assert "".join(got) == "abc中文", got
    assert "\ufffd" not in "".join(got), got
print("P1-05 / P2-10 / P2-15 / P2-03 extras: OK")

# P2-16 增量派生输出：第 2 页出现新字段时自动全量重建，列和行都完整；普通追加不重复
with tempfile.TemporaryDirectory(prefix="review-incremental-out-") as td:
    out, mod, common_mod, info = fresh_project(Path(td), {"pageSize": 1, "endPage": 2, "resume": False})
    mod.PAGE_SIZE = 1; mod.END_PAGE = 2; mod.RESUME = False
    for _f in (mod.OUTPUT_FILE, mod.OUTPUT_JSONL, mod.CSV_FILE, mod.SQLITE_FILE, mod.OUTPUT_DIR / "result.db"):
        if _f.exists() and _f.is_file():
            _f.unlink()
    calls = []
    def fetch_schema(session, ctx, body, referer=None, **kw):
        p = body["variables"]["page"]; calls.append(p)
        if p == 1:
            return FakeResp({"data": {"items": [{"id": 1, "title": "a"}], "total": 2}})
        return FakeResp({"data": {"items": [{"id": 2, "title": "b", "newcol": "x"}], "total": 2}})
    rc, log = run_main(mod, fetch_schema)
    assert rc == 0 and calls == [1, 2], (rc, calls, log[-600:])
    csv_text = mod.CSV_FILE.read_text(encoding="utf-8-sig")
    assert "newcol" in csv_text and "a" in csv_text and "b" in csv_text, csv_text
    lines = [json.loads(x) for x in mod.OUTPUT_JSONL.read_text(encoding="utf-8").splitlines() if x.strip()]
    assert lines == [{"id": 1, "title": "a"}, {"id": 2, "title": "b", "newcol": "x"}], lines
    con = sqlite3.connect(str(mod.SQLITE_FILE))
    try:
        rows = [json.loads(x[0]) for x in con.execute("SELECT data FROM records ORDER BY id").fetchall()]
    finally:
        con.close()
    assert rows == lines, rows
    print("P2-16 incremental derived outputs: OK")

# P2-04/Windows 真实文件占用：result.db 被 SQLite 连接占用时替换失败，旧库保留且 tmp 清理
with tempfile.TemporaryDirectory(prefix="review-dblock-") as td:
    out, mod, common_mod, info = fresh_project(Path(td))
    mod.OUTPUT_FORMATS = ["sqlite"]
    mod._write_extra_outputs([{"id": "old"}])
    holder = sqlite3.connect(str(mod.SQLITE_FILE))
    try:
        errs = mod._write_extra_outputs([{"id": "new"}])
    finally:
        holder.close()
    assert errs and any("SQLite" in e for e in errs), errs
    assert mod.SQLITE_FILE.is_file()
    con = sqlite3.connect(str(mod.SQLITE_FILE))
    try:
        vals = [json.loads(x[0])["id"] for x in con.execute("SELECT data FROM records").fetchall()]
    finally:
        con.close()
    assert vals == ["old"], vals
    assert not mod.SQLITE_FILE.with_name("result.db.tmp").exists()
    print("P0-06 real Windows SQLite lock: OK")

# iv8 轮询：命中前按小步推进，命中即停，不再固定 sleep 900
class FakePollCtx:
    def __init__(self):
        self.steps = 0
        self.sleeps = []
    def eval(self, script, to_py=False):
        if "eventLoop.sleep" in script:
            import re as _re
            m = _re.search(r"sleep\((\d+)\)", script)
            self.sleeps.append(int(m.group(1)) if m else 0)
            self.steps += 1
            return None
        if "netLog.entries" in script:
            return {"url": "/api", "method": "POST", "headers": {}, "cookieHeader": "", "body": ""} if self.steps >= 2 else None
        return None

with tempfile.TemporaryDirectory(prefix="review-poll-") as td:
    out, mod, common_mod, info = fresh_project(Path(td))
    fctx = FakePollCtx()
    entry = common_mod.wait_for_xhr_entry(fctx, 0, "/api", max_ms=900, step_ms=80)
    assert entry and entry.get("url") == "/api", entry
    assert fctx.sleeps == [80, 80] and sum(fctx.sleeps) < 900, fctx.sleeps
    print("P4 iv8 polling steps: OK")

print("REVIEW FIX TESTS PASSED")
