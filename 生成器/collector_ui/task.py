"""桌面窗口的单次脚本任务。每次运行独占一个进程和一条日志管道。"""
import contextlib
import multiprocessing as mp
from pathlib import Path
import runpy
import sys
import traceback


class _LogWriter:
    def __init__(self, pipe):
        self.pipe = pipe

    def write(self, text):
        if text:
            self.pipe.send_bytes(text.encode('utf-8', 'replace'))
        return len(text)

    def flush(self):
        pass  # write 直接发送，不依赖窗口版 exe 的控制台。


def _run_script(script, pipe):
    sys.path.insert(0, str(script.parent))
    writer = _LogWriter(pipe)
    with pipe, contextlib.redirect_stdout(writer), contextlib.redirect_stderr(writer):
        try:
            runpy.run_path(str(script), run_name='__main__')
        except Exception:
            traceback.print_exc()
            raise SystemExit(1)


class ScriptTask:
    def __init__(self, script: Path):
        ctx = mp.get_context('spawn')
        self.reader, sender = ctx.Pipe(duplex=False)
        self.process = ctx.Process(target=_run_script, args=(script.resolve(), sender))
        self.stopping = False
        try:
            self.process.start()
        except Exception:
            self.reader.close()
            raise
        finally:
            sender.close()

    def stop(self) -> bool:
        if self.stopping or not self.process.is_alive():
            return False
        self.process.terminate()
        self.stopping = True
        return True

    def poll(self) -> tuple[str, int | None]:
        # 先取退出码，再读完已有日志。单次限量，保证日志很多时也能点击停止。
        code = self.process.exitcode
        chunks = []
        try:
            for _ in range(256):
                if not self.reader.poll():
                    break
                chunks.append(self.reader.recv_bytes().decode('utf-8', 'replace'))
            else:
                code = None
        except (EOFError, OSError):
            pass  # 正常退出或停止时，写端可能在读取途中关闭。
        return ''.join(chunks), code

    def close(self):
        try:
            if self.process.is_alive():  # 直接关闭主窗口时也要结束本次任务。
                self.process.kill()
            self.process.join(timeout=1)
            if not self.process.is_alive():
                self.process.close()
        finally:
            self.reader.close()
