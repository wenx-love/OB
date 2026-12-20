# -*- coding: utf-8 -*-
"""审查 P1-07/08/09/10 界面回归：结束页写失败、运行前页码同步、生成中换目录、关窗终止子进程。"""
import contextlib
import importlib.util
import io
import json
import subprocess
import sys
import tempfile
import time
from pathlib import Path

sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding="utf-8", errors="replace")
REPO = Path(r"D:\我的资料库\Desktop\collector-repo")
sys.path.insert(0, str(REPO))
_spec = importlib.util.spec_from_file_location("gen_ui_review", str(REPO / "生成采集器.py"))
g = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(g)

REAL_ANALYZE = g._REAL_ANALYZE_ROUND
REAL_GENERATE = g._REAL_GENERATE


def make_gql_export(root: Path) -> Path:
    rd = root / "gql-round"
    rd.mkdir(parents=True, exist_ok=True)
    body = {"operationName": "Search", "query": "query Q($page:Int!,$size:Int!){items{id}}",
            "variables": {"page": 1, "size": 10}}
    meta = {"url": "https://api.example.test/graphql", "userAgent": "Mozilla/5.0 test", "status": 200,
            "seedCookies": [], "observedRequests": [], "stage2": {},
            "clickedRequest": {"method": "POST", "path": "/graphql", "host": "api.example.test",
                               "paramNames": [], "bodyNames": ["operationName", "query", "variables"],
                               "headerNames": ["Content-Type"], "contentType": "application/json"}}
    secret = {"observedSamples": [{"method": "POST", "path": "/graphql", "contentType": "application/json",
                                   "body": json.dumps(body), "status": 200,
                                   "responseContentType": "application/json",
                                   "response": json.dumps({"data": {"items": [{"id": 1}], "total": 3}})}]}
    (rd / "round.json").write_text(json.dumps(meta, ensure_ascii=False), encoding="utf-8")
    (rd / "round.secret.json").write_text(json.dumps(secret, ensure_ascii=False), encoding="utf-8")
    (rd / "seed.html").write_text("<html><body>seed</body></html>", encoding="utf-8")
    return rd


# 让界面生成走进程内（仍调用真实 analyze_round/generate，只是换成不同函数对象），加快 UI 测试
def fast_analyze(rd):
    return REAL_ANALYZE(rd)


def fast_generate(*a, **k):
    return REAL_GENERATE(*a, **k)


g.analyze_round = fast_analyze
g.generate = fast_generate

orig_sv = g.selftest_with_variants
orig_task_cls = g.ScriptTask

root = g.create_root()
errors = []
root.report_callback_exception = lambda *exc: errors.append(exc)
app = g.App(root)
root.withdraw()


def pump(until, timeout=15.0):
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        root.update()
        if until():
            break
        time.sleep(0.01)
    root.update()


def wait_generate():
    pump(lambda: not app._gen_busy, timeout=15)
    assert not app._gen_busy, "generate did not finish"


with tempfile.TemporaryDirectory(prefix="ui-review-") as td:
    tdp = Path(td)
    rd = make_gql_export(tdp)
    out = tdp / "proj"

    # ── 1) P1-08 生成后改界面页码，运行前必须同步到 config.json 和脚本 ──
    def fake_ok(project):
        return {"ok": True, "how": "json", "detail": "2 条", "maxPages": 3}

    class FakeTask:
        def __init__(self, script):
            self.script = script
            self.stopping = False
            self.closed = False

        def poll(self):
            return ("", None)

        def stop(self):
            return True

        def close(self):
            self.closed = True

    g.selftest_with_variants = fake_ok
    g.ScriptTask = FakeTask
    try:
        app.round_var.set(str(rd))
        app.out_var.set(str(out))
        app.end_var.set("")
        app.start_var.set("1")
        app.text.delete("1.0", "end")
        app.on_generate()
        wait_generate()
        if not (app.generated == out and app.view.runnable is True):
            print("DEBUG LOG:\n", app.text.get("1.0", "end-1c"))
            print("DEBUG STATE:", app.generated, app.view.runnable, app._gen_busy, app._gen_cancelling)
        assert app.generated == out and app.view.runnable is True
        cfg_path = out / "运行代码" / "config.json"
        script_p = out / "运行代码" / "翻页获取数据.py"
        assert json.loads(cfg_path.read_text(encoding="utf-8"))["endPage"] == 3
        assert app.end_var.get() == "3"
        # 用户生成后改了输入框再点运行
        app.start_var.set("2")
        app.end_var.set("4")
        app.on_run()
        assert isinstance(app._task, FakeTask), app._task
        cfg = json.loads(cfg_path.read_text(encoding="utf-8"))
        assert cfg["startPage"] == 2 and cfg["endPage"] == 4, cfg
        stxt = script_p.read_text(encoding="utf-8")
        assert "START_PAGE = 2" in stxt and "END_PAGE = 4" in stxt
        # 清理任务轮询
        if app._task_poll is not None:
            root.after_cancel(app._task_poll)
            app._task_poll = None
        app._task.close()
        app._task = None
        app.view.set_running(False)
        assert "已按界面输入同步页码" in app.text.get("1.0", "end-1c")
        print("P1-08 run sync pages: OK")

        # ── 2) P1-07 结束页写入失败：不得显示成功/启用运行 ──
        out2 = tdp / "proj-fail"
        orig_set_end = g.set_project_end_page
        g.set_project_end_page = lambda project_dir, end_page: False
        try:
            app.round_var.set(str(rd))
            app.out_var.set(str(out2))
            app.end_var.set("")
            app.start_var.set("1")
            app.text.delete("1.0", "end")
            app.on_generate()
            wait_generate()
        finally:
            g.set_project_end_page = orig_set_end
        lg = app.text.get("1.0", "end-1c")
        assert "结束页同步失败" in lg and app.generated is None and app.view.runnable is False, lg[-800:]
        assert app.view.run_button.instate(["disabled"])
        assert json.loads((out2 / "运行代码" / "config.json").read_text(encoding="utf-8"))["endPage"] == 0
        print("P1-07 end page write failure UI: OK")

        # ── 3) P1-09 生成期间切换导出目录：旧任务取消，不得启用旧项目 ──
        out3 = tdp / "proj-switch"

        def slow_ok_ignore_cancel(project, on_output=None, cancel_event=None):
            time.sleep(0.35)
            return {"ok": True, "how": "json", "detail": "2 条", "maxPages": 3}

        g.selftest_with_variants = slow_ok_ignore_cancel
        app.round_var.set(str(rd))
        app.out_var.set(str(out3))
        app.end_var.set("")
        app.start_var.set("1")
        app.text.delete("1.0", "end")
        app.on_generate()
        pump(lambda: app._gen_busy, timeout=5)
        time.sleep(0.05)
        root.update()
        app.round_var.set(str(tdp))  # 切换导出目录触发取消
        wait_generate()
        lg = app.text.get("1.0", "end-1c")
        assert app.generated is None and app.view.runnable is False, (app.generated, app.view.runnable)
        assert app.view.run_button.instate(["disabled"])
        assert "导出目录已变更" in lg and ("已取消生成/自检" in lg), lg[-1000:]
        assert "生成完成，可以点击「运行采集」" not in lg
        print("P1-09 directory switch cancels stale task: OK")

        # ── 4) P2-06 目录定位很慢时 on_generate 仍立即返回；选父目录也能正确定位并完成 ──
        out4 = tdp / "proj-slow-find"
        orig_find = g.find_round_dir

        def slow_find(folder, stop_event=None):
            time.sleep(0.35)
            return orig_find(folder, stop_event=stop_event)

        g.selftest_with_variants = fake_ok
        g.find_round_dir = slow_find
        try:
            app.round_var.set(str(tdp))  # 父目录（下面有 gql-round 子目录）
            app.out_var.set(str(out4))
            app.end_var.set("")
            app.start_var.set("1")
            app.text.delete("1.0", "end")
            t0 = time.monotonic()
            app.on_generate()
            call_dt = time.monotonic() - t0
            assert call_dt < 0.25, f"on_generate 仍被目录遍历阻塞 {call_dt:.3f}s"
            assert app._gen_busy is True
            wait_generate()
        finally:
            g.find_round_dir = orig_find
        lg = app.text.get("1.0", "end-1c")
        assert app.generated == out4 and app.view.runnable is True, (app.generated, lg[-800:])
        assert app.round_var.get() == str(rd), app.round_var.get()
        assert "在所选目录下找到导出的这一轮" in lg and "自检通过" in lg
        print("P2-06 async round lookup (+ parent dir): OK")
    finally:
        g.selftest_with_variants = orig_sv
        g.ScriptTask = orig_task_cls

try:
    root.destroy()
except Exception:
    pass
assert not errors, errors

# ── 4) P1-10 关窗同步终止活动子进程 ──
root2 = g.create_root()
root2.withdraw()
app2 = g.App(root2)
proc = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(10)"])
app2._set_active_proc(proc)


class _DestroyEvent:
    widget = root2


t0 = time.monotonic()
app2._on_destroy(_DestroyEvent())
dt = time.monotonic() - t0
assert app2._closing is True
assert proc.poll() is not None, "关闭窗口后子进程仍在运行"
assert dt < 3.0, dt
try:
    root2.destroy()
except Exception:
    pass
print("P1-10 window close kills child: OK")

assert not errors, errors
print("UI REVIEW FIX TESTS PASSED")
