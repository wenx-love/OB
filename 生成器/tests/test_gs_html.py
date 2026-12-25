# -*- coding: utf-8 -*-
import importlib.util, json, sys, io, tempfile, py_compile
from pathlib import Path
sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding="utf-8", errors="replace")
REPO = Path(r"D:\我的资料库\Desktop\collector-repo")
sys.path.insert(0, str(REPO))
sys.path.insert(0, __file__.rsplit("\\", 1)[0].rsplit("/", 1)[0])
from samples import sample
spec = importlib.util.spec_from_file_location("gen", str(REPO / "生成采集器.py"))
g = importlib.util.module_from_spec(spec)
spec.loader.exec_module(g)

rd = sample("ggzyjy.gansu.gov.cn")
if not (rd / "round.json").is_file():
    print("SKIP: 缺少样本目录", rd)
    raise SystemExit(0)
info = g.analyze_round(rd)
for k in ("apiPath", "apiUrl", "apiMatch", "httpMethod", "apiFrom", "bodyFields", "bodyKind", "bodyTemplate",
          "paging", "htmlSpec", "htmlTotal", "hasSamples", "wrappedXhr", "captcha"):
    print(k, "=", json.dumps(info.get(k), ensure_ascii=False, default=str)[:900])
assert info.get("httpMethod") == "GET" and info.get("htmlSpec") and info.get("htmlTotal") == 1243
print("PREFLIGHT:")
for line in g.preflight_lines(info):
    print("  ", line)

tmpdir = tempfile.TemporaryDirectory(prefix="gs-html-test-")
out = Path(tmpdir.name) / "proj"
r = g.generate(rd, out, start_page=1, end_page=0, info=info)
print("generated:", r["outDir"], "missing:", r["missing"])
ct = (out / "运行代码" / "翻页获取数据.py").read_text(encoding="utf-8")
for ln in ct.splitlines():
    if ln.startswith(("PAGE_SIZE =", "PAGING =", "HTML_SPEC =", "BODY_TEMPLATE =")):
        print("collect:", ln[:260])
assert "HTML_SPEC = {" in ct and "pageNum" in ct
assert (out / "运行代码" / "config.json").is_file()
py_compile.compile(str(out / "运行代码" / "翻页获取数据.py"), doraise=True)
print("compile OK")

if "--selftest" in sys.argv:
    print("running live selftest...")
    st = g.selftest(out)
    print(json.dumps({k: v for k, v in st.items() if k != "log"}, ensure_ascii=False))
    print(st.get("log", "")[:2500])
    assert st.get("ok") is True, st
    assert int(st.get("maxPages") or 0) == 125, st
    formal = out / "响应数据"
    assert not (formal / "result.json").exists(), "自检不应写正式 result.json"
    assert not list(formal.glob("page-*")), "自检不应在正式目录留分页文件"
    # 自检日志里能看到解析行数与总数
    log = st.get("log") or ""
    assert "totalCount：" in log and "1243" in log and "本页条数：" in log, log[-800:]
tmpdir.cleanup()
print("GS HTML TEST PASSED")
