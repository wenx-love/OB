"""本地样本读取边界。只读取显式选择的普通数据文件。"""
import codecs
import os
from pathlib import Path

from .schema import DataError


MAX_BYTES = 8 * 1024 * 1024


def read_bytes(path: Path) -> bytes:
    name = path.name.casefold()
    if (name in {'round.json', 'config.json', 'secret.json'} or
            name.endswith(('.secret.json', '.headers.txt'))):
        raise DataError('private_file', '这是配置、请求头或凭据文件。请选择本地列表或 result.json。')
    try:
        if os.name == 'nt' and (str(path).startswith('\\\\') or os.path.isreserved(path)):
            raise DataError('not_local', '请选择本机磁盘上的普通文件。')
        if not path.is_file():
            raise DataError('missing_file', '文件不存在或不是普通文件，请重新选择。')
        if path.suffix.lower() in {'.db', '.sqlite', '.sqlite3'}:
            # 不在写入过程中核对半份数据库或遗漏尚未合并的事务。
            for suffix in ('-wal', '-journal'):
                sidecar = path.with_name(path.name + suffix)
                if sidecar.exists() and sidecar.stat().st_size:
                    raise DataError('db_busy', '数据库有尚未合并的事务日志，请在写入结束后查看完整副本。')
        with path.open('rb') as stream:
            before = os.fstat(stream.fileno())
            raw = stream.read(MAX_BYTES + 1)
            after = os.fstat(stream.fileno())
    except OSError:
        raise DataError('read_failed', '读取失败，请检查文件权限或文件是否被占用。') from None
    if len(raw) > MAX_BYTES:
        raise DataError('too_large', '文件超过 8 MiB，请选择较小的样本。')
    if (before.st_size, before.st_mtime_ns) != (after.st_size, after.st_mtime_ns):
        raise DataError('changing_file', '读取期间文件发生变化，请在保存完成后重试。')
    if not raw:
        raise DataError('empty_file', '文件没有内容，无法确认列表是否为空。')
    return raw


def decode_sample(raw: bytes) -> str:
    if raw.startswith((codecs.BOM_UTF16_LE, codecs.BOM_UTF16_BE)):
        encodings = ('utf-16',)
    elif raw.startswith(codecs.BOM_UTF8):
        encodings = ('utf-8-sig',)
    else:
        encodings = ('utf-8', 'gb18030')
    for encoding in encodings:
        try:
            text = raw.decode(encoding)
        except UnicodeError:
            continue
        if '\x00' in text:
            break
        return text
    raise DataError('encoding', '无法解码为文本。请检查编码或选择 UTF-8 文件。')
