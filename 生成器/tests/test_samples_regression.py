# -*- coding: utf-8 -*-
"""固定真实导出样本回归：analyze_round + preflight_lines 结果与 tests/samples_expected.json 一致。
离线测试（只读导出件，不发网络请求）。基线更新：python tests/make_samples_snapshot.py。"""
import json
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
from make_samples_snapshot import EXPECTED, load_gen, snapshot  # noqa: E402
from samples import SAMPLES, sample  # noqa: E402

g = load_gen()
expected = json.loads(EXPECTED.read_text(encoding="utf-8"))
missing = []
bad = []
checked = 0
for name, exp in sorted(expected.items()):
    rd = sample(name)
    if not rd.is_dir():
        missing.append(name)
        continue
    got = snapshot(g, rd)
    if got != exp:
        bad.append((name, got, exp))
    checked += 1
    print("OK", name, "apiPath=", (got or {}).get("apiPath"), "paging.page=", ((got or {}).get("paging") or {}).get("page"))
if missing:
    print("缺少样本目录（已跳过）：", missing)
if bad:
    for name, got, exp in bad:
        print("DIFF", name)
        for k in sorted(set(got) | set(exp)):
            if got.get(k) != exp.get(k):
                print("  key:", k)
                print("    got:", json.dumps(got.get(k), ensure_ascii=False)[:600])
                print("    exp:", json.dumps(exp.get(k), ensure_ascii=False)[:600])
    raise SystemExit(1)
if checked == 0:
    print(f"SKIP: 没有找到任何样本目录（需要 {SAMPLES}），未执行样本回归")
    raise SystemExit(0)
print(f"SAMPLES REGRESSION PASSED ({checked}/{len(expected)} 个样本，缺失 {len(missing)} 个)")

# 顺带验证自检失败提示的分类文案
tips = [
    ({"detail": "接口状态码：401 跳转 https://sso.x/oauth"}, "登录态"),
    ({"log": "接口状态码：403 创宇盾拦截"}, "WAF/限流"),
    ({"detail": "RuntimeError: 页面上没有找到 r='m' 的外链脚本"}, "r='m'"),
    ({"log": "接口状态码：400"}, "HTTP 400"),
    ({"log": "网络瞬时错误 SSLError"}, "网络连接"),
    ({"detail": "unknown"}, "操作日志"),
]
for st, needle in tips:
    tip = g.selftest_failure_tip(st)
    print("tip:", needle, "->", tip)
    assert needle in tip, (needle, tip)
print("FAILURE TIPS PASSED")
