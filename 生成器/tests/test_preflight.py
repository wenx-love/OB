# -*- coding: utf-8 -*-
"""离线验证：扫描/生成时的通用预判输出（不带站点硬编码）。"""
import importlib.util
import json
import pathlib
import sys
import tempfile
import time
import atexit

repo = pathlib.Path(r"D:\我的资料库\Desktop\collector-repo")
sys.path.insert(0, str(repo))
import 生成采集器 as gen
sys.path.insert(0, __file__.rsplit("\\", 1)[0].rsplit("/", 1)[0])
from samples import sample

eps = sample("eps.cntaiping.com")
ecp = sample("ecp.sgcc.com.cn")
credit = sample("www.creditchina.gov.cn")
missing = [p for p in (eps, ecp, credit) if not (p / "round.json").is_file()]
if missing:
    print("SKIP: 缺少样本目录", *missing)
    raise SystemExit(0)

lines = gen.preflight_lines(gen.analyze_round(eps))
print("=== eps preflight ===")
for x in lines:
    print(" ", x)
assert any("瑞数 XHR 加密" in x and "请求体+响应体" in x and "3 个字段" in x and "iv8 XHR 往返" in x for x in lines), lines
assert any("分页字段 pageNo / pageSize，每页 10 条" in x for x in lines), lines

lines = gen.preflight_lines(gen.analyze_round(ecp))
print("=== ecp preflight ===")
for x in lines:
    print(" ", x)
assert any("请求模板已识别" in x for x in lines), lines
assert any("分页字段 index / size，每页 20 条" in x for x in lines), lines
assert not any("瑞数 XHR 加密" in x for x in lines), lines

lines = gen.preflight_lines(gen.analyze_round(credit))
print("=== credit preflight ===")
for x in lines:
    print(" ", x)
if (json.loads((credit / "round.json").read_text(encoding="utf-8")).get("clickedRequest") or {}).get("type") == "Document":
    assert any("分页在页面链接里" in x for x in lines), lines      # 导出点开的是页面文档：静态列表页
else:
    assert any("分页字段 page / pageSize，每页 10 条" in x for x in lines), lines
assert any("图形验证码接口" in x for x in lines), lines

# 通用降级提示
f = gen.preflight_lines({"apiUrl": "https://x.test/api", "httpMethod": "POST", "wrappedXhr": True,
                         "wrappedRequest": True, "wrappedResponse": True, "bodyTemplate": {},
                         "paging": {}, "hasSamples": True})
print("=== wrapped no template ===")
for x in f:
    print(" ", x)
assert any("没从页面 JS 找到请求结构" in x and "BODY_TEMPLATE" in x for x in f), f
f = gen.preflight_lines({"apiUrl": "https://x.test/api", "httpMethod": "POST", "bodyTemplate": {"pageNo": 1},
                         "paging": {"page": ["pageNo"]}, "hasSamples": False})
assert any("没有 observedSamples" in x for x in f), f
f = gen.preflight_lines({})
assert any("没认出业务接口" in x for x in f), f

# 源码里不能有站点专用硬编码（域名只允许出现在注释里）
src = (repo / "生成采集器.py").read_text(encoding="utf-8")
code_lines = [ln for ln in src.splitlines() if not ln.lstrip().startswith("#")]
for dom in ("cntaiping", "sgcc", "creditchina", "chinaunicom", "singlewindow"):
    hits = [ln.strip() for ln in code_lines if dom in ln and "KNOWN_SITES" not in ln]
    # 只允许注释行/文档字符串里出现（上面的简单过滤可能抓到字符串里的说明，打印出来人工确认）
    if hits:
        print("domain text in non-# lines:", dom, hits[:3])

# UI：扫描 eps 目录后，日志顶部应出现预判；再点生成（mock 自检）也应先输出预判
root = gen.create_root()
errors = []
root.report_callback_exception = lambda *exc: errors.append(exc)
app = gen.App(root)
root.withdraw()
view = app.view
app.round_var.set(str(eps))
app.on_scan()
end = time.monotonic() + 10
while app._scan_stop is not None and time.monotonic() < end:
    root.update()
    time.sleep(0.01)
lg = app.text.get("1.0", "end-1c")
print("=== scan log head ===")
print("\n".join(lg.splitlines()[:8]))
assert "预判：识别到瑞数 XHR 加密" in lg and "分页字段 pageNo / pageSize，每页 10 条" in lg
assert lg.index("预判：") < lg.index("文件") if "文件" in lg else True
assert not errors, errors

_tmp = tempfile.TemporaryDirectory(prefix="preflight-gen-")
atexit.register(_tmp.cleanup)
out = pathlib.Path(_tmp.name) / "proj"
app.round_var.set(str(eps))
app.out_var.set(str(out))
app.end_var.set("")


def fake_selftest(project):
    return {"ok": True, "how": "json", "detail": "10 条", "maxPages": 1246}


orig = gen.selftest_with_variants
gen.selftest_with_variants = fake_selftest
try:
    app.on_generate()
    end = time.monotonic() + 20
    while app._gen_busy and time.monotonic() < end:
        root.update()
        time.sleep(0.01)
    assert not app._gen_busy, "generate did not finish"
finally:
    gen.selftest_with_variants = orig
lg = app.text.get("1.0", "end-1c")
print("=== generate log (preflight part) ===")
for line in lg.splitlines():
    if line.startswith(("预判：", "已生成：", "自检通过")) or "最大页数" in line:
        print(" ", line)
assert "预判：识别到瑞数 XHR 加密（请求体+响应体信封串）；已从页面 JS 反推请求模板 3 个字段（pageNo、pageSize、dto），将走 iv8 XHR 往返加解密。" in lg
assert "预判：分页字段 pageNo / pageSize，每页 10 条。" in lg
assert lg.index("预判：") < lg.index("自检（第 1 页）：运行中")
assert app.end_var.get() == "1246"
assert app.view.runnable is True
try:
    root.destroy()
except Exception:
    pass
assert not errors, errors
print("ALL PREFLIGHT TESTS PASSED")
