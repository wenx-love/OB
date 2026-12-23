"""用真实子进程和离线脚本验证：在临时结果已落盘后中断自检。"""
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import threading
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import 生成采集器 as gen


SCRIPT = '''
import os
import time
from pathlib import Path

START_PAGE = 1
PAGING = {}

def main():
    mode = Path(__file__).with_name('mode').read_text()
    OUTPUT_FILE.write_text('{"rows":[{"id":1}]}')
    Path(__file__).with_name('written').write_text(str(OUTPUT_FILE), encoding='utf-8')
    print('ready')
    if mode == 'crash':
        os._exit(17)
    if mode in ('cancel', 'timeout'):
        time.sleep(30)
    return 0
'''


def check(root):
    scratch = root / 'temp'
    scratch.mkdir()
    project = root / 'project'
    code = project / '运行代码'
    code.mkdir(parents=True)
    (code / '翻页获取数据.py').write_text(SCRIPT, encoding='utf-8')
    formal = project / '响应数据' / 'result.json'
    formal.parent.mkdir()
    formal.write_bytes(b'original')
    written = code / 'written'
    env = dict.fromkeys(('TMPDIR', 'TEMP', 'TMP'), str(scratch))
    with patch.dict(os.environ, env), patch.object(tempfile, 'tempdir', str(scratch)):
        for mode in ('ok', 'cancel', 'timeout', 'crash'):
            (code / 'mode').write_text(mode)
            written.unlink(missing_ok=True)
            cancel = threading.Event()

            def on_output(text):
                if mode == 'cancel' and 'ready' in text:
                    cancel.set()

            result = gen._run_selftest_subprocess(project, on_output=on_output, cancel_event=cancel,
                                                  timeout=2 if mode == 'timeout' else 10)
            output = Path(written.read_text(encoding='utf-8'))
            assert output.is_relative_to(scratch) and not output.exists(), (mode, output)
            assert not list(scratch.iterdir()), mode
            assert formal.read_bytes() == b'original'
            assert result['ok'] == (mode == 'ok'), result
            if mode == 'cancel':
                assert '已取消' in result['detail'], result
            if mode == 'timeout':
                assert '超过' in result['detail'], result

        # 独立进程整体崩溃：下次启动清理遗留目录，但跳过其他窗口和同名前缀的无关文件。
        reply = root / 'reply.json'
        cmd = [sys.executable, '-X', 'utf8', gen.__file__, '--selftest', str(project), str(reply)]
        assert subprocess.run(cmd, timeout=10).returncode == 17
        orphan = Path(written.read_text(encoding='utf-8'))
        assert orphan.is_file()
        other = scratch / 'collector-selftest-unrelated' / 'work' / 'keep.txt'
        other.parent.mkdir(parents=True)
        other.touch()
        (code / 'mode').write_text('ok')
        with gen.selftest_workspace() as active:
            (active / 'keep').touch()
            subprocess.run(cmd, check=True, timeout=10)
            assert (active / 'keep').exists()
        assert not orphan.exists() and other.exists() and reply.exists()
        assert formal.read_bytes() == b'original'
        assert list(scratch.iterdir()) == [other.parent.parent]


if __name__ == '__main__':
    with tempfile.TemporaryDirectory(prefix='selftest-cleanup-test-') as tmp:
        check(Path(tmp))
    print('Selftest cleanup: OK')
