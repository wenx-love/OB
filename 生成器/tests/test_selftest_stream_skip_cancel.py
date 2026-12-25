# -*- coding: utf-8 -*-
"""验证：自检日志实时流到界面；确定性失败/viaForm 不重试；取消时保持禁用直到子进程/线程退出。"""
import importlib.util, sys, io, time, tempfile, shutil
import json
from pathlib import Path
sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding="utf-8", errors="replace")
REPO = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(REPO))
spec = importlib.util.spec_from_file_location("gen", str(REPO / "生成采集器.py"))
g = importlib.util.module_from_spec(spec)
spec.loader.exec_module(g)

# 1) _selftest_failure_is_final 判定
assert g._selftest_failure_is_final({"detail": "", "log": "接口状态码： 400\n"})
assert g._selftest_failure_is_final({"detail": "RuntimeError: 页面上没有找到 r='m' 的外链脚本", "log": ""})
assert not g._selftest_failure_is_final({"detail": "自检失败", "log": "接口状态码： 200\n本页条数：0\n"})
assert not g._selftest_failure_is_final({"detail": "TimeoutError", "log": "网络瞬时错误"})
print("fatal classification: OK")

# 2) selftest_with_variants：viaForm 跳过重试/变体；确定性失败不重试；普通 POST 仍走重试+变体
# 用临时构造的最小项目，不依赖任何历史缓存目录
orig_selftest = g.selftest
calls = []


def make_variant_project(root: Path, via_form: bool) -> Path:
    proj = root / ("via-" if via_form else "post-")
    code = proj / "运行代码"
    code.mkdir(parents=True, exist_ok=True)
    paging = "{'viaForm': True, 'action': '/page'}" if via_form else "{}"
    (code / "翻页获取数据.py").write_text(
        f"START_PAGE = 1\nEND_PAGE = 0\nBODY_KIND = \"json\"\nPAGING = {paging}\n", encoding="utf-8")
    (code / "common.py").write_text(
        "HTTP_METHOD = \"POST\"\nBODY_KIND = \"json\"\n", encoding="utf-8")
    # 生成的项目都带 config.json：自检换请求体格式改的就是它
    (code / "config.json").write_text(json.dumps(
        {"bodyKind": "json", "paging": {"viaForm": True, "action": "/page"} if via_form else {}}), encoding="utf-8")
    return proj


with tempfile.TemporaryDirectory(prefix="selftest-variant-") as _td:
    _root = Path(_td)
    via_project = make_variant_project(_root, True)
    post_project = make_variant_project(_root, False)


    def fake_fail_final(project, on_output=None):
        calls.append("run")
        if on_output:
            on_output("接口状态码： 400\n")
        return {"ok": False, "how": "fail", "detail": "Traceback...", "log": "接口状态码： 400\n"}


    g.selftest = fake_fail_final
    try:
        calls.clear()
        st = g.selftest_with_variants(via_project)
        print("viaForm final failure calls:", len(calls), "tried:", st.get("tried"))
        assert len(calls) == 1 and st.get("tried") == []

        def fake_fail_transient(project, on_output=None):
            calls.append("run")
            if on_output:
                on_output("某个临时错误\n")
            return {"ok": False, "how": "fail", "detail": "临时错误", "log": "某个临时错误\n"}

        g.selftest = fake_fail_transient
        calls.clear()
        st = g.selftest_with_variants(via_project)
        print("viaForm transient failure calls:", len(calls), "tried:", st.get("tried"))
        assert len(calls) == 1 and st.get("tried") == []
        # 普通 POST 项目：先重试一次再换 BODY_KIND 变体；失败后文件必须完全恢复
        snap = {p: p.read_bytes() for p in (post_project / "运行代码").glob("*") if p.is_file()}
        calls.clear()
        st = g.selftest_with_variants(post_project)
        print("normal POST variant failure calls:", len(calls), "tried:", len(st.get("tried") or []))
        assert len(calls) >= 3 and len(st.get("tried") or []) >= 2
        for p, b in snap.items():
            assert p.read_bytes() == b, p
    finally:
        g.selftest = orig_selftest

    # 流式输出被收集
    seen = []

    def fake_stream(project, on_output=None):
        for i in range(3):
            if on_output:
                on_output(f"line{i}\n")
            time.sleep(0.01)
        return {"ok": True, "how": "json", "detail": "1 条", "log": "".join(f"line{i}\n" for i in range(3))}

    g.selftest = fake_stream
    try:
        st = g.selftest_with_variants(via_project, on_output=seen.append)
        assert st.get("ok") and "".join(seen) == "line0\nline1\nline2\n", seen
    finally:
        g.selftest = orig_selftest
print("stream output collect: OK")

# 3) 界面：实时流日志 + 取消自检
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

ui_tmpdir = tempfile.TemporaryDirectory(prefix="selftest-stream-ui-")
ui_root = Path(ui_tmpdir.name)
# 这组测试只检查日志与取消流程，不依赖用户电脑上保存的历史导出件。
gs = ui_root / "fixture"
gs.mkdir()
(gs / "seed.html").write_text("<html><body>fixture</body></html>", encoding="utf-8")
(gs / "round.json").write_text(json.dumps({
    "url": "https://example.invalid/", "status": {"stage1": 200},
    "clickedRequest": {"method": "POST", "type": "XHR", "host": "example.invalid",
                       "path": "/items", "bodyNames": ["page"], "contentType": "application/json"},
}), encoding="utf-8")
(gs / "round.secret.json").write_text(json.dumps({"observedSamples": [{
    "method": "POST", "path": "/items", "body": json.dumps({"page": 1}),
    "response": json.dumps({"items": [{"id": 1}]}), "responseContentType": "application/json",
}]}), encoding="utf-8")
out = ui_root / "gen_stream_out"

# fake selftest_with_variants 实时输出后确定性失败：界面应立即逐段看到日志，只跑一次
calls2 = []
def fake_variants_stream(project, on_output=None, cancel_event=None):
    calls2.append(1)
    for i in range(3):
        if on_output:
            on_output(f"接口状态码： 400（第{i+1}段）\n")
        time.sleep(0.35)
    return {"ok": False, "how": "fail", "detail": "Traceback...\n接口状态码： 400", "tried": []}
orig_sv = g.selftest_with_variants
g.selftest_with_variants = fake_variants_stream
try:
    app.round_var.set(str(gs))
    app.out_var.set(str(out))
    app.end_var.set("")
    app.on_generate()
    pump(lambda: "第1段" in app.text.get("1.0", "end-1c"), timeout=5)
    t1 = time.monotonic()
    partial = app.text.get("1.0", "end-1c")
    print("partial stream visible while busy=%s: %s" % (app._gen_busy, "第1段" in partial))
    assert app._gen_busy is True and "第1段" in partial, partial[-200:]
    assert app.view.stop_button.instate(['!disabled']) and str(app.view.stop_button["text"]) == '取消自检'
    pump(lambda: not app._gen_busy, timeout=10)
    lg = app.text.get("1.0", "end-1c")
    assert "第3段" in lg and "自检失败：Traceback" in lg, lg[-500:]
    assert len(calls2) == 1
    assert app.view.stop_button.instate(['disabled']) and str(app.view.stop_button["text"]) == '停止采集'
    assert not errors, errors
    print("streaming to UI + final failure: OK")
finally:
    g.selftest_with_variants = orig_sv

# 4) 取消自检：慢自检进行中点「取消自检」，后台退出前按钮保持禁用，退出后恢复且不再产生日志
def fake_slow_variants(project, on_output=None, cancel_event=None):
    for i in range(20):
        if on_output:
            on_output(f"slow{i}\n")
        time.sleep(0.2)
        if cancel_event is not None and cancel_event.is_set():
            return {"ok": False, "how": "fail", "detail": "已取消自检", "tried": []}
    return {"ok": True, "how": "json", "detail": "x 条", "log": ""}
g.selftest_with_variants = fake_slow_variants
try:
    out2 = ui_root / "gen_stream_out2"
    app.round_var.set(str(gs))
    app.out_var.set(str(out2))
    app.end_var.set("")
    app.text.delete("1.0", "end")
    app.on_generate()
    pump(lambda: "slow0" in app.text.get("1.0", "end-1c"), timeout=5)
    assert app._gen_busy is True
    t0 = time.monotonic()
    app.on_stop()  # 点「取消自检」走 on_stop
    cancel_dt = time.monotonic() - t0
    lg = app.text.get("1.0", "end-1c")
    print("cancel requested: %.3fs busy=%s cancelling=%s log_tail=%r" % (
        cancel_dt, app._gen_busy, app._gen_cancelling, lg.strip().splitlines()[-1]))
    assert cancel_dt < 0.3
    assert app._gen_busy is True and app._gen_cancelling is True
    assert app.generated is None and app.view.runnable is False
    assert app.view.generate_button.instate(['disabled']) and app.view.scan_button.instate(['disabled'])
    assert app.view.stop_button.instate(['disabled']) and "取消中" in str(app.view.stop_button["text"])
    pump(lambda: not app._gen_busy, timeout=5)
    lg = app.text.get("1.0", "end-1c")
    assert "已取消生成/自检" in lg, lg[-400:]
    assert app.generated is None and app.view.runnable is False
    assert app.view.generate_button.instate(['!disabled']) and app.view.scan_button.instate(['!disabled'])
    assert app.view.stop_button.instate(['disabled']) and str(app.view.stop_button["text"]) == '停止采集'
    # 等旧后台线程自己退出，确认不会回来改状态/追加日志
    mark = app.text.get("1.0", "end-1c")
    time.sleep(1.0)
    for _ in range(20):
        root.update(); time.sleep(0.01)
    assert app.text.get("1.0", "end-1c") == mark, "取消后不应再有日志更新"
    assert app._gen_busy is False and app.generated is None
    assert not errors, errors
    print("cancel selftest: OK")
finally:
    g.selftest_with_variants = orig_sv

try:
    root.destroy()
except Exception:
    pass
try:
    ui_tmpdir.cleanup()
except Exception:
    pass
print("ALL STREAM / SKIP / CANCEL TESTS PASSED")
