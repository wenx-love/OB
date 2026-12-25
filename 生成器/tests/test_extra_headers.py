# -*- coding: utf-8 -*-
import importlib.util, sys, io, json, shutil, tempfile, atexit
from pathlib import Path
sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding="utf-8", errors="replace")
REPO = Path(r"D:\我的资料库\Desktop\collector-repo")
sys.path.insert(0, str(REPO))
sys.path.insert(0, __file__.rsplit("\\", 1)[0].rsplit("/", 1)[0])
from samples import sample
spec = importlib.util.spec_from_file_location("gen", str(REPO / "生成采集器.py"))
g = importlib.util.module_from_spec(spec); spec.loader.exec_module(g)
src = sample("pss-system.cponline.cnipa.gov.cn")
if not (src / "round.json").is_file():
    print("SKIP: 缺少样本目录", src)
    raise SystemExit(0)

_tmp = tempfile.TemporaryDirectory(prefix="extra-headers-")
_tmp_root = Path(_tmp.name)
atexit.register(_tmp.cleanup)

# 1) 旧版插件的导出（没有 header 值）：预判应提示缺登录态。现在的导出带值了，删掉字段模拟旧版
old_export = _tmp_root / "pss-round-old"
shutil.copytree(src, old_export)
_sec0 = json.loads((old_export / "round.secret.json").read_text(encoding="utf-8"))
_sec0.pop("clickedRequestHeaders", None)
(old_export / "round.secret.json").write_text(json.dumps(_sec0, ensure_ascii=False), encoding="utf-8")
info = g.analyze_round(old_export)
print("original extraHeaders:", info.get("extraHeaders"), "missingAuth:", info.get("missingAuthHeaders"))
assert info.get("extraHeaders") == {} and "Authorization" in (info.get("missingAuthHeaders") or [])
lines = g.preflight_lines(info)
for x in lines: print("  pre:", x)
assert any("登录/鉴权字段" in x and "登录凭据.json" in x and "Authorization" in x for x in lines), lines
assert not any("已从导出件读取" in x for x in lines)

# 2) 模拟插件改完后：round.secret.json 带 clickedRequestHeaders（列表形状）
work = _tmp_root / "pss-round-sim"
shutil.copytree(src, work)
secp = work / "round.secret.json"
sec = json.loads(secp.read_text(encoding="utf-8"))
sec["clickedRequestHeaders"] = [
    {"name": "Authorization", "value": "Bearer TESTTOKEN123"},
    {"name": "EncryptAesKey", "value": "AESKEYVALUE456"},
    {"name": "language", "value": "zh"},
    {"name": "Content-Type", "value": "application/json;charset=utf-8"},
    {"name": "Content-Length", "value": "123"},
    {"name": "Host", "value": "pss-system.cponline.cnipa.gov.cn"},
    {"name": ":authority", "value": "pss-system.cponline.cnipa.gov.cn"},
    {"name": "sec-ch-ua", "value": "\"Chromium\";v=\"159\""},
    {"name": "Cookie", "value": "SSO_TOKEN=abc123; locale=zh-CN"},
]
secp.write_text(json.dumps(sec, ensure_ascii=False), encoding="utf-8")
info2 = g.analyze_round(work)
print("\nsim extraHeaders:", info2.get("extraHeaders"))
print("sim extraCookies:", info2.get("extraCookies"))
print("sim missingAuth:", info2.get("missingAuthHeaders"))
assert info2["extraHeaders"].get("Authorization") == "Bearer TESTTOKEN123"
assert info2["extraHeaders"].get("EncryptAesKey") == "AESKEYVALUE456"
assert info2["extraHeaders"].get("language") == "zh"
assert not any(k.lower() in ("content-type", "content-length", "host", "sec-ch-ua") for k in info2["extraHeaders"])
assert info2["extraCookies"] == {"SSO_TOKEN": "abc123", "locale": "zh-CN"}
assert info2.get("missingAuthHeaders") == []
for x in g.preflight_lines(info2): print("  pre2:", x)
assert any("已从导出件读取 3 个请求头值" in x and "Authorization" in x for x in g.preflight_lines(info2))

# 3) 生成项目：值只进 登录凭据.json，不进代码和 config.json；_captured_parts 会合并，Cookie 并进 session
out = _tmp_root / "pss-extra-out"
g.generate(work, out, start_page=1, end_page=0, info=info2)
for name in ("common.py", "翻页获取数据.py", "config.json", "一键运行.cmd"):
    body = (out / "运行代码" / name).read_text(encoding="utf-8")
    assert not any(v in body for v in ("TESTTOKEN123", "AESKEYVALUE456", "abc123")), name
creds = json.loads((out / "运行代码" / "登录凭据.json").read_text(encoding="utf-8"))
assert creds["extraHeaders"]["Authorization"] == "Bearer TESTTOKEN123", creds["extraHeaders"].keys()
assert creds["extraCookies"] == {"SSO_TOKEN": "abc123", "locale": "zh-CN"}
code_dir = out / "运行代码"
sys.path.insert(0, str(code_dir))
import importlib
cmod = importlib.import_module("common")
spec2 = importlib.util.spec_from_file_location("collector_t", str(code_dir / "翻页获取数据.py"))
c = importlib.util.module_from_spec(spec2); spec2.loader.exec_module(c)
import requests
s = requests.Session()
req = {"url": "https://pss-system.cponline.cnipa.gov.cn/api/x", "method": "POST", "headers": [["hhp4kgam", "abc"], ["Accept", "application/json"]],
       "cookieHeader": "hHp4Kgam=abc", "extraHeaders": {}, "referer": cmod.PAGE_URL}
url, headers = c._captured_parts(s, req)
print("merged headers:", {k: v for k, v in headers.items() if k in ("Authorization", "EncryptAesKey", "language", "Content-Type", "Accept")})
assert headers.get("Authorization") == "Bearer TESTTOKEN123"
assert headers.get("EncryptAesKey") == "AESKEYVALUE456"
assert headers.get("language") == "zh"
assert "Content-Type" in headers and headers["Content-Type"] == cmod.api_headers()["Content-Type"]
assert "Content-Length" not in headers and "Host" not in headers
print("session cookies:", {ck.name: ck.value for ck in s.cookies})
assert s.cookies.get("SSO_TOKEN") == "abc123" and s.cookies.get("locale") == "zh-CN"

# 4) 字典形状的 clickedRequestHeaders 也兼容
work2 = _tmp_root / "pss-round-sim2"
shutil.copytree(src, work2)
sec2 = json.loads((work2 / "round.secret.json").read_text(encoding="utf-8"))
sec2["clickedRequestHeaders"] = {"Authorization": "Bearer DICTVAL", "language": "en"}
(work2 / "round.secret.json").write_text(json.dumps(sec2, ensure_ascii=False), encoding="utf-8")
i3 = g.analyze_round(work2)
assert i3["extraHeaders"] == {"Authorization": "Bearer DICTVAL", "language": "en"}, i3["extraHeaders"]
print("dict shape OK")

# 5) addedParams 同名的动态保护头不静态重放（瑞数 hHp4Kgam 这类每次现算）
work3 = _tmp_root / "pss-round-sim3"
shutil.copytree(src, work3)
metap = work3 / "round.json"
meta3 = json.loads(metap.read_text(encoding="utf-8"))
meta3["addedParams"] = ["dynToken"]
metap.write_text(json.dumps(meta3, ensure_ascii=False), encoding="utf-8")
sec3 = json.loads((work3 / "round.secret.json").read_text(encoding="utf-8"))
sec3["clickedRequestHeaders"] = [
    {"name": "Authorization", "value": "Bearer STATIC123"},
    {"name": "dynToken", "value": "STALE-DYNAMIC-TOKEN"},
]
(work3 / "round.secret.json").write_text(json.dumps(sec3, ensure_ascii=False), encoding="utf-8")
i4 = g.analyze_round(work3)
assert i4["extraHeaders"] == {"Authorization": "Bearer STATIC123"}, i4["extraHeaders"]
print("addedParams dynamic header filtered OK")
print("EXTRA HEADERS TESTS PASSED")
