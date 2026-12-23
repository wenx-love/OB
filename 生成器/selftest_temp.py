"""自检临时文件的生命周期：父进程统一回收，意外退出后按任务锁补清理。"""
from contextlib import contextmanager
import os
from pathlib import Path
import shutil
import stat
import tempfile
import time


_PREFIX = 'collector-selftest-'
_MARKER = '.collector-selftest-v1.lock'


def _plain(path: Path, kind) -> bool:
    info = path.lstat()
    return (kind(info.st_mode) and
            not getattr(info, 'st_file_attributes', 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT)


@contextmanager
def _lease(job: Path, role: str):
    """父子进程可同时使用；清理必须独占。进程被强制结束时系统会释放锁。"""
    marker = job / _MARKER
    if role != 'owner' and not _plain(marker, stat.S_ISREG):
        raise OSError('无效的自检任务标记')
    with marker.open('xb' if role == 'owner' else 'r+b', buffering=0) as handle:
        if os.name == 'nt':
            import msvcrt
            # 父、子各占一个字节，清理时同时锁住两个字节。
            handle.seek(1 if role == 'child' else 0)
            msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 2 if role == 'clean' else 1)
        else:
            import fcntl
            mode = fcntl.LOCK_EX if role == 'clean' else fcntl.LOCK_SH
            fcntl.flock(handle, mode | fcntl.LOCK_NB)
        yield


def _remove(job: Path) -> None:
    if not _plain(job, stat.S_ISDIR):
        return
    with _lease(job, 'clean'):
        work = job / 'work'
        if work.exists():
            if not _plain(work, stat.S_ISDIR):
                return
            shutil.rmtree(work)
    # 最后才去掉标记。文件被占用时，保留标记以便下次启动再试。
    (job / _MARKER).unlink()
    job.rmdir()


def cleanup_stale_selftests() -> None:
    """只回收带本程序标记、且没有进程使用的工作区。"""
    for job in Path(tempfile.gettempdir()).glob(_PREFIX + '*'):
        try:
            _remove(job)
        except OSError:
            continue


@contextmanager
def selftest_workspace(parent: Path | None = None):
    if parent is not None:
        # 每次重试仍有独立目录。子进程被终止时由父进程删除整个工作区。
        with _lease(parent.parent, 'child'):
            with tempfile.TemporaryDirectory(dir=parent, prefix='out-', ignore_cleanup_errors=True) as output:
                yield Path(output)
        return

    job = Path(tempfile.mkdtemp(prefix=_PREFIX))
    try:
        with _lease(job, 'owner'):
            work = job / 'work'
            work.mkdir()
            yield work
    finally:
        for delay in (0, 0.05, 0.15):
            if delay:
                time.sleep(delay)
            try:
                _remove(job)
                break
            except FileNotFoundError:
                break
            except OSError:
                continue
