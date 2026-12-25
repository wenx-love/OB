# -*- coding: utf-8 -*-
"""验证：生成+自检在后台线程跑，界面轮询保持响应；成功/失败/超时/重复点击。"""
import importlib.util, sys, io, time, shutil, json, tempfile, atexit
from pathlib import Path
sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding="utf-8", errors="replace")
REPO = Path(r"D:\我的资料库\Desktop\collector-repo")
sys.path.insert(0, str(REPO))
sys.path.insert(0, __file__.rsplit("\\", 1)[0].rsplit("/", 1)[0])
from samples import sample
spec = importlib.util.spec_from_file_location("gen", str(REPO / "生成采集器.py"))
g = importlib.util.module_from_spec(spec)
spec.loader.exec_module(g)

gs = sample("ggzyjy.gansu.gov.cn")
if not (gs / "round.json").is_file():
    print("SKIP: 缺少样本目录", gs)
    raise SystemExit(0)
root = g.create_root()
errors = []
root.report_callback_exception = lambda *exc: errors.append(exc)
app = g.App(root)
root.withdraw()

def pump(until, timeout=20.0):
    end = time.monotonic() + timeout
    gaps = []
    last = time.monotonic()
    while time.monotonic() < end:
        root.update()
        now = time.monotonic()
        gaps.append(now - last)
        last = now
        if until():
            break
        time.sleep(0.01)
    return max(gaps or [0])

# 1) 慢自检：1.5 秒，期间界面必须持续响应
orig = g.selftest_with_variants
def slow_ok(project):
    time.sleep(1.5)
    return {"ok": True, "how": "json", "detail": "14 条", "maxPages": 125}
g.selftest_with_variants = slow_ok
_tmp = tempfile.TemporaryDirectory(prefix="gen-async-")
atexit.register(_tmp.cleanup)
out = Path(_tmp.name) / "out"
app.round_var.set(str(gs))
app.out_var.set(str(out))
app.end_var.set("")
t0 = time.monotonic()
app.on_generate()
call_dt = time.monotonic() - t0
print("on_generate returned in %.3fs; busy=%s generating=%s" % (call_dt, app._gen_busy, app.view._generating))
assert call_dt < 0.5, "on_generate 不应阻塞主线程"
assert app._gen_busy and app.view._generating
assert app.view.generate_button.instate(['disabled']) and app.view.run_button.instate(['disabled'])
# 生成中再点一次不应重入
app.on_generate()
assert app._gen_busy
maxgap = pump(lambda: not app._gen_busy)
print("max update gap during slow selftest: %.3fs" % maxgap)
assert maxgap < 0.8, f"UI 卡顿 {maxgap:.3f}s"
lg = app.text.get("1.0", "end-1c")
print("log tail:", " | ".join(lg.strip().splitlines()[-4:]))
assert "自检通过" in lg and "生成完成，可以点击「运行采集」" in lg
assert app.end_var.get() == "125", app.end_var.get()
assert app.view.runnable is True and app.generated == out
assert app.view.generate_button.instate(['!disabled']) and app.view.run_button.instate(['!disabled'])
assert app.view.stop_button.instate(['disabled'])
assert not errors, errors

# 2) 失败路径
def slow_fail(project):
    time.sleep(0.6)
    return {"ok": False, "how": "fail", "detail": "没拿到数据", "log": ""}
g.selftest_with_variants = slow_fail
shutil.rmtree(out)
app.end_var.set("")
app.on_generate()
maxgap = pump(lambda: not app._gen_busy)
lg = app.text.get("1.0", "end-1c")
print("fail path maxgap %.3fs; runnable=%s; tail=%s" % (maxgap, app.view.runnable, lg.strip().splitlines()[-1]))
assert maxgap < 0.8
assert "自检失败：没拿到数据" in lg
assert app.view.runnable is False and app.generated is None
assert app.view.generate_button.instate(['!disabled'])
assert app.view.run_button.instate(['disabled'])
assert not errors, errors

# 3) 超时路径（模拟已过 180 秒）
g.selftest_with_variants = slow_ok
app.end_var.set("")
app.on_generate()
app._gen_started = time.monotonic() - 181.0
maxgap = pump(lambda: not app._gen_busy, timeout=5)
lg = app.text.get("1.0", "end-1c")
print("timeout path busy=%s generating=%s tail=%s" % (app._gen_busy, app.view._generating, lg.strip().splitlines()[-1]))
assert "自检运行超过 180 秒仍未结束" in lg
assert app.view.runnable is False
assert app.view.generate_button.instate(['!disabled']) and app.view.scan_button.instate(['!disabled'])
assert not errors, errors

g.selftest_with_variants = orig
try:
    root.destroy()
except Exception:
    pass
print("GENERATE ASYNC RESPONSIVE TEST PASSED")

