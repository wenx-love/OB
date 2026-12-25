# -*- coding: utf-8 -*-
import importlib.util, sys, io, json, tempfile, time
from pathlib import Path
sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding="utf-8", errors="replace")
REPO = Path(r"D:\我的资料库\Desktop\collector-repo")
sys.path.insert(0, str(REPO))
sys.path.insert(0, __file__.rsplit("\\", 1)[0].rsplit("/", 1)[0])
from samples import sample
spec = importlib.util.spec_from_file_location("gen", str(REPO / "生成采集器.py"))
g = importlib.util.module_from_spec(spec); spec.loader.exec_module(g)
rd = sample("www.ouyeel.com")
tmpdir = tempfile.TemporaryDirectory(prefix="item23-live-")
out = Path(tmpdir.name) / "proj"
info = g.analyze_round(rd)
print("paging:", info.get("paging"))
g.generate(rd, out, info=info)
# 1) subprocess selftest：自检在独立临时目录跑，不写正式 响应数据
chunks = []
t0 = time.monotonic()
st = g._run_selftest_subprocess(out, on_output=chunks.append)
print("subprocess selftest %.1fs ok=%s how=%s detail=%s maxPages=%s streamed=%d" % (time.monotonic()-t0, st.get("ok"), st.get("how"), str(st.get("detail"))[:80], st.get("maxPages"), sum(len(x) for x in chunks)))
assert st.get("ok") and st.get("maxPages") and "".join(chunks), st
formal = out / "响应数据"
assert not (formal / "result.json").exists() and not (formal / "result.jsonl").exists(), "自检不应写正式响应数据目录"
assert not list(formal.glob("page-*")), "自检不应在正式目录留下分页文件"
# 2) 超时路径
st2 = g._run_selftest_subprocess(out, timeout=0.01)
print("timeout path:", st2.get("ok"), st2.get("detail"))
assert not st2.get("ok") and "超过" in str(st2.get("detail"))
tmpdir.cleanup()
print("SELFTEST SUBPROCESS TESTS PASSED")
