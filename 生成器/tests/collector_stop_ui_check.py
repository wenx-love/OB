"""离线验证窗口的停止、重跑和清理；任务只读写本次临时目录。"""
import multiprocessing as mp
from pathlib import Path
import sys
import tempfile
import time


REPO = Path(r'D:\我的资料库\Desktop\collector-repo')


def check():
    sys.path.insert(0, str(REPO))
    import 生成采集器 as gen

    with tempfile.TemporaryDirectory(prefix='stop_gui_', dir=Path(__file__).parent) as td:
        project = Path(td)
        scripts = project / '运行代码'
        scripts.mkdir()
        script = scripts / '翻页获取数据.py'
        script.write_text('''from pathlib import Path
import json
START_PAGE = 1
OUTPUT_DIR = Path(__file__).parent.parent / '响应数据'
OUTPUT_FILE = OUTPUT_DIR / 'result.json'
def main():
    OUTPUT_DIR.mkdir(exist_ok=True)
    OUTPUT_FILE.write_text(json.dumps({'rows': [{'offline': True}]}), encoding='utf-8')
    return 0
if __name__ == '__main__':
    raise SystemExit(main())
''', encoding='utf-8')
        st = gen.selftest(project)
        assert st['ok'] and st['how'] == 'json', st
        print('离线 selftest:', st['detail'])
        root = gen.create_root()
        errors = []
        root.report_callback_exception = lambda *exc: errors.append(exc)
        app = gen.App(root)
        root.withdraw()
        app.generated = project
        view = app.view
        view.set_runnable(True)
        run, stop = view.run_button, view.stop_button

        def output():
            return app.text.get('1.0', 'end-1c')

        def wait_until(cond, timeout=8):
            end = time.monotonic() + timeout
            while not cond():
                root.update()
                assert not errors, errors
                assert time.monotonic() < end, output()[-600:]
                time.sleep(0.01)

        def idle():
            wait_until(lambda: app._task is None)
            assert app._task_poll is None
            assert stop.instate(['disabled'])
            assert all(b.instate(['!disabled']) for b in (run, view.generate_button, view.scan_button))
            assert not mp.active_children()

        def start(text):
            script.write_text(text, encoding='utf-8')
            run.invoke()
            assert app._task is not None, output()[-300:]
            assert stop.instate(['!disabled'])
            assert all(b.instate(['disabled']) for b in (run, view.generate_button, view.scan_button))

        try:
            idle()
            start("import time\nprint('本地等待开始')\ntime.sleep(30)\nprint('不应到达')")
            wait_until(lambda: '本地等待开始' in output())
            pid = app._task.process.pid
            run.invoke()
            assert app._task.process.pid == pid
            t0 = time.monotonic()
            stop.invoke()
            assert stop.instate(['disabled']) and '正在停止' in str(stop['text'])
            stop.invoke()
            idle()
            assert output().count('采集已停止。') == 1 and '不应到达' not in output()
            assert time.monotonic() - t0 < 3
            print('等待中停止 / 连点 / 无残留: OK，耗时 %.2f s' % (time.monotonic() - t0))
            view.theme.apply(True)
            start("import sys\nprint('第二轮正常', end='')\nprint('中文错误流', file=sys.stderr)")
            idle()
            assert '第二轮正常中文错误流' in output() and '采集结束（退出码 0）' in output(), output()
            print('深色模式重跑 / 日志 / 正常完成: OK')
            start("raise RuntimeError('模拟本地任务出错')")
            idle()
            assert 'RuntimeError: 模拟本地任务出错' in output() and '采集结束（退出码 1）' in output(), output()
            print('出错恢复: OK')
            start('import time\ntime.sleep(30)')
            stop.invoke()
            idle()
            assert output().count('采集已停止。') == 2
            print('刚启动立即停止: OK')
            start("import time\nprint('关窗检查')\ntime.sleep(30)")
            wait_until(lambda: '关窗检查' in output())
        finally:
            root.destroy()
        assert not errors and not mp.active_children() and app._task is None, errors
        print('关窗口清理: OK')


if __name__ == '__main__':
    mp.freeze_support()
    check()
