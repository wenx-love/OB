"""输出文件提交。临时文件与目标同卷，每次提交只操作自己创建的临时文件。"""
from contextlib import contextmanager
import os
from pathlib import Path
import stat
import tempfile


class OutputConflict(OSError):
    """准备期间文件发生改变，或数据库有未合并的事务。"""


def file_stamp(path):
    try:
        info = Path(path).lstat()
    except FileNotFoundError:
        return None
    if not stat.S_ISREG(info.st_mode) or getattr(info, 'st_file_attributes', 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT:
        raise OSError('需要普通文件')
    return info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns


def check_database_idle(path):
    if any(path.with_name(path.name + suffix).exists() for suffix in ('-wal', '-shm', '-journal')):
        raise OutputConflict('数据库有事务文件')


@contextmanager
def staged_file(path, *, database=False, before_replace=None):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    previous = file_stamp(path)
    if database:
        check_database_idle(path)
    fd, name = tempfile.mkstemp(dir=path.parent, prefix='.' + path.name + '.', suffix='.tmp')
    tmp = Path(name)
    try:
        os.close(fd)
        yield tmp
        with tmp.open('r+b') as stream:
            os.fsync(stream.fileno())
        if before_replace is not None:
            before_replace(path)
        if file_stamp(path) != previous:
            raise OutputConflict('文件已被修改')
        if database:
            check_database_idle(path)
        tmp.replace(path)
    finally:
        tmp.unlink(missing_ok=True)
        if database:
            for suffix in ('-journal', '-shm', '-wal'):
                tmp.with_name(tmp.name + suffix).unlink(missing_ok=True)


def append_bytes(path, blocks):
    """同一写入任务追加失败时恢复原长度，避免留下半行。"""
    if file_stamp(path) is None:
        raise FileNotFoundError
    with Path(path).open('r+b', buffering=0) as stream:
        original = stream.seek(0, os.SEEK_END)
        try:
            for block in blocks:
                if stream.write(block) != len(block):
                    raise OSError('文件写入不完整')
        except BaseException:
            stream.truncate(original)
            raise
