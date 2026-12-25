# -*- coding: utf-8 -*-
"""离线验证：生成/自检不弹窗、只写日志；自检通过才允许点「运行采集」，不通过时按钮禁用。"""
import pathlib
import shutil
import sys
import tempfile
import time
import atexit
import tkinter.messagebox as mb

repo = pathlib.Path(r"D:\我的资料库\Desktop\collector-repo")
sys.path.insert(0, str(repo))
import 生成采集器 as gen
sys.path.insert(0, __file__.rsplit("\\", 1)[0].rsplit("/", 1)[0])
from samples import sample

export_dir = sample("www.creditchina.gov.cn")
if not (export_dir / "round.json").is_file():
    print("SKIP: 缺少样本目录", export_dir)
    raise SystemExit(0)
_tmp = tempfile.TemporaryDirectory(prefix="ui-gate-")
atexit.register(_tmp.cleanup)
base_out = pathlib.Path(_tmp.name)
out_ok = base_out / "ui-gate-ok"
out_fail = base_out / "ui-gate-fail"

# 监控弹窗：如果还有任何 messagebox 调用就记录（期望始终为 0）
popups = []


def _spy(name):
    def fn(*a, **k):
        popups.append((name, a, k))
    return fn


for _n in ("showinfo", "showwarning", "showerror"):
    setattr(mb, _n, _spy(_n))

# 确认源码里已无 messagebox 调用
src = (repo / "生成采集器.py").read_text(encoding="utf-8")
assert "messagebox" not in src, "生成采集器.py 仍残留 messagebox 引用"
ui_src = (repo / "collector_ui" / "__init__.py").read_text(encoding="utf-8")
assert "set_runnable" in ui_src

root = gen.create_root()
errors = []
root.report_callback_exception = lambda *exc: errors.append(exc)
app = gen.App(root)
root.withdraw()
view = app.view
run_btn = view.run_button
stop_btn = view.stop_button


def log():
    return app.text.get("1.0", "end-1c")


def reset_log():
    app.text.delete("1.0", "end")


def wait_generate(timeout=20.0):
    end = time.monotonic() + timeout
    while app._gen_busy and time.monotonic() < end:
        root.update()
        time.sleep(0.01)
    root.update()
    assert not app._gen_busy, "generate timed out"


def states():
    return {
        "run": "disabled" if run_btn.instate(["disabled"]) else "enabled",
        "gen": "disabled" if view.generate_button.instate(["disabled"]) else "enabled",
        "scan": "disabled" if view.scan_button.instate(["disabled"]) else "enabled",
        "stop": "disabled" if stop_btn.instate(["disabled"]) else "enabled",
    }


# 初始状态：未生成/未自检，运行采集按钮不可点
assert states() == {"run": "disabled", "gen": "enabled", "scan": "enabled", "stop": "disabled"}, states()
print("初始按钮状态:", states())

# 选择导出目录和输出目录
app.round_var.set(str(export_dir))
assert app.out_var.get() == str(export_dir)
app.out_var.set(str(out_ok))

# ── 1. 自检通过：无弹窗，日志提示，运行采集可点 ──
calls = {"n": 0}


def selftest_ok(project):
    calls["n"] += 1
    return {"ok": True, "how": "json", "detail": "10 条", "maxPages": 315}


orig_selftest = gen.selftest_with_variants
gen.selftest_with_variants = selftest_ok
try:
    app.on_generate()
    wait_generate()
finally:
    gen.selftest_with_variants = orig_selftest
lg = log()
assert not popups, popups
assert "自检通过（json）：10 条" in lg
assert "结束页：315（已按最大页数填写，可修改）" in lg
assert "生成完成，可以点击「运行采集」。" in lg
assert app.end_var.get() == "315"
assert app.generated == out_ok and view.runnable is True
assert (out_ok / "运行代码" / "翻页获取数据.py").exists()
assert "END_PAGE = 315" in (out_ok / "运行代码" / "翻页获取数据.py").read_text(encoding="utf-8")
assert states() == {"run": "enabled", "gen": "enabled", "scan": "enabled", "stop": "disabled"}, states()
print("自检通过: 无弹窗, 按钮状态:", states())

# 运行中/停止中按钮状态
view.set_running(True)
assert states() == {"run": "disabled", "gen": "disabled", "scan": "disabled", "stop": "enabled"}, states()
view.set_running(True, stopping=True)
assert states() == {"run": "disabled", "gen": "disabled", "scan": "disabled", "stop": "disabled"}, states()
assert "正在停止" in str(stop_btn["text"])
view.set_running(False)
assert states() == {"run": "enabled", "gen": "enabled", "scan": "enabled", "stop": "disabled"}, states()
print("运行/停止中状态恢复: OK")

# ── 2. 结束页超过最大页数：日志提醒，不弹窗 ──
reset_log()
app.end_var.set("999")
out_warn = base_out / "ui-gate-warn"
if out_warn.exists():
    shutil.rmtree(out_warn)
app.out_var.set(str(out_warn))


def selftest_ok2(project):
    return {"ok": True, "how": "json", "detail": "10 条", "maxPages": 315}


orig_selftest = gen.selftest_with_variants
gen.selftest_with_variants = selftest_ok2
try:
    app.on_generate()
    wait_generate()
finally:
    gen.selftest_with_variants = orig_selftest
lg = log()
assert not popups, popups
assert "提醒：结束页 999 超过最大页数 315。采集将在最后一页自动停止。" in lg
assert "生成完成，可以点击「运行采集」。" in lg
assert app.generated == out_warn and states()["run"] == "enabled"
print("结束页超最大页数: 仅日志提醒, 不弹窗: OK")

# ── 3. 换导出目录后旧项目运行资格作废 ──
app.round_var.set(str(export_dir.parent))
assert app.generated is None and view.runnable is False
assert states()["run"] == "disabled"
assert app.end_var.get() == ""
print("换导出目录: 运行采集已禁用: OK")

# ── 4. 自检不通过：无弹窗，运行采集禁用且点了也没用 ──
app.round_var.set(str(export_dir))
app.out_var.set(str(out_fail))
app.end_var.set("")
reset_log()


def selftest_fail(project):
    return {"ok": False, "detail": "第 1 页返回 403", "tried": [{"kind": "json", "ok": False}, {"kind": "form", "ok": False}]}


orig_selftest = gen.selftest_with_variants
gen.selftest_with_variants = selftest_fail
try:
    app.on_generate()
    wait_generate()
finally:
    gen.selftest_with_variants = orig_selftest
lg = log()
assert not popups, popups
assert "自检失败：第 1 页返回 403" in lg
assert "试过：json(✗)、form(✗)" in lg
assert "自检未通过，「运行采集」已禁用。" in lg
assert app.generated is None and view.runnable is False
assert states() == {"run": "disabled", "gen": "enabled", "scan": "enabled", "stop": "disabled"}, states()
print("自检失败: 无弹窗, 按钮状态:", states())

# 程序调用 on_run 也会被拒绝
app.on_run()
assert "自检未通过，不能运行采集" in log()
assert app._task is None
# 点击禁用的按钮不会启动任务
run_btn.invoke()
root.update()
assert app._task is None
print("自检失败时无法运行采集: OK")

# ── 5. 结束页格式不对：仅日志，不弹窗，禁用运行 ──
reset_log()
app.round_var.set(str(export_dir))
app.out_var.set(str(out_ok))
app.end_var.set("abc")
app.on_generate()
lg = log()
assert not popups, popups
assert "结束页格式不对。请填写正整数" in lg
assert app.generated is None and states()["run"] == "disabled"
print("结束页格式不对: 仅日志, 运行采集禁用: OK")

# ── 6. 未选导出目录：仅日志，不弹窗 ──
reset_log()
app.round_var.set("")
app.on_generate()
lg = log()
assert not popups, popups
assert "还没有选择导出目录" in lg
assert states()["run"] == "disabled"
print("未选导出目录: 仅日志, 不弹窗: OK")

# ── 7. 生成过程抛异常：仅日志，不弹窗，禁用运行 ──
reset_log()
app.round_var.set(str(export_dir))
app.out_var.set(str(out_ok))
app.end_var.set("")
orig_generate = gen.generate
gen.generate = lambda *a, **k: (_ for _ in ()).throw(RuntimeError("模拟生成异常"))
try:
    app.on_generate()
    wait_generate()
finally:
    gen.generate = orig_generate
lg = log()
assert not popups, popups
assert "生成失败：模拟生成异常" in lg
assert app.generated is None and states()["run"] == "disabled"
print("生成异常: 仅日志, 运行采集禁用: OK")

try:
    root.destroy()
except Exception:
    pass
assert not errors, errors
assert not popups, popups
print("ALL NO-POPUP / RUN-GATE TESTS PASSED")
