# -*- coding: utf-8 -*-
import importlib.util
import json
import pathlib
import py_compile
import sys
import tempfile

repo = pathlib.Path(r"D:\我的资料库\Desktop\collector-repo")
sys.path.insert(0, str(repo))
sys.path.insert(0, __file__.rsplit("\\", 1)[0].rsplit("/", 1)[0])
from samples import sample
spec = importlib.util.spec_from_file_location("gen", str(repo / "生成采集器.py"))
g = importlib.util.module_from_spec(spec)
spec.loader.exec_module(g)

d = sample("eps.cntaiping.com")
if not (d / "round.json").is_file():
    print("SKIP: 缺少样本目录", d)
    raise SystemExit(0)
info = g.analyze_round(d)
print("apiUrl:", info["apiUrl"])
print("wrappedXhr:", info.get("wrappedXhr"))
print("bodyFields:", info.get("bodyFields"))
print("paging:", json.dumps(info.get("paging"), ensure_ascii=False))
print("bodyTemplate:", json.dumps(info.get("bodyTemplate"), ensure_ascii=False))
assert info.get("wrappedXhr") is True
assert info["paging"]["page"] == ["pageNo"] and info["paging"]["size"] == ["pageSize"]
assert info["paging"]["mode"] == "index" and info["paging"]["zeroBased"] is False
tpl = info["bodyTemplate"]
assert tpl["pageNo"] == 1 and tpl["pageSize"] == 10
assert tpl["dto"]["siteId"] == "725" and tpl["dto"]["categoryId"] == "229,230,231,232,233"
assert g._template_page_size(info) == 10

_tmpdir = tempfile.TemporaryDirectory(prefix="eps-gen-")
out = pathlib.Path(_tmpdir.name) / "proj"
r = g.generate(d, out, start_page=1, end_page=0)
print("\ngenerated:", r["outDir"], "missing:", r["missing"])
common_t = (out / "运行代码" / "common.py").read_text(encoding="utf-8")
collect_t = (out / "运行代码" / "翻页获取数据.py").read_text(encoding="utf-8")
for line in common_t.splitlines():
    if line.startswith(("WRAPPED_XHR", "API_URL", "HTTP_METHOD", "BODY_KIND")):
        print("common:", line)
for line in collect_t.splitlines():
    if line.startswith(("PAGE_SIZE =", "BODY_TEMPLATE =", "PAGING =", "BODY_KIND =", "BODY_FIELDS =")):
        print("collect:", line[:260])
assert "WRAPPED_XHR = True" in common_t
assert "PAGE_SIZE = 10" in collect_t
assert "'page': ['pageNo']" in collect_t and "'size': ['pageSize']" in collect_t
assert "def get_token_async" in common_t and "def finish_xhr_in_iv8" in common_t
assert "def send_captured_wrapped" in collect_t and "WRAPPED_XHR" in collect_t
py_compile.compile(str(out / "运行代码" / "common.py"), doraise=True)
py_compile.compile(str(out / "运行代码" / "翻页获取数据.py"), doraise=True)
print("generated files compile OK")

# 其它导出件不回归：只有 eps 变成 wrappedXhr=True
base = pathlib.Path(r"D:\我的资料库\Desktop\瑞数测试")
for sub in sorted(base.iterdir()) if base.is_dir() else ():
    if sub.is_dir() and (sub / "round.json").exists():
        try:
            i2 = g.analyze_round(sub)
            print("  other:", sub.name, "wrapped=", i2.get("wrappedXhr"), "paging.page=", (i2.get("paging") or {}).get("page"))
        except Exception as exc:
            print("  other:", sub.name, "ERR", exc)
_tmpdir.cleanup()
print("OK")
