"""仅预览本项目导出的 SQLite records 表。原始文件不会作为数据库打开。"""
from contextlib import closing
import sqlite3

from ..schema import DataError, ParseResult
from .structured import _decode


def parse_sqlite(raw: bytes) -> ParseResult:
    if not raw.startswith(b'SQLite format 3\x00') or len(raw) < 100:
        raise DataError('invalid_database', '不是完整的 SQLite 文件。')
    if raw[18:20] != b'\x01\x01':
        raise DataError('db_journal_mode', '只支持已关闭的独立 SQLite 文件，请选择同目录的 JSON 或 CSV。')
    if not hasattr(sqlite3.Connection, 'deserialize'):
        raise DataError('db_unsupported', '当前 Python 缺少 SQLite 内存读取支持。')
    rows = []
    try:
        with closing(sqlite3.connect(':memory:')) as db:
            db.deserialize(raw)
            db.execute('PRAGMA trusted_schema=OFF')
            db.execute('PRAGMA query_only=ON')
            db.execute('PRAGMA temp_store=MEMORY')
            db.setlimit(sqlite3.SQLITE_LIMIT_LENGTH, len(raw))
            # 不从视图、虚拟表、生成列读取值，也不拼接用户提供的表名或 SQL。
            tables = db.execute("PRAGMA main.table_list('records')").fetchall()
            if not any(name == 'records' and kind == 'table' for _, name, kind, *_ in tables):
                raise DataError('db_schema', '未找到本项目的 records 数据表。')
            physical = {col[1] for col in db.execute("PRAGMA main.table_xinfo('records')") if col[6] == 0}
            if not {'id', 'data'} <= physical:
                raise DataError('db_schema', '需要包含 id 和 data 列的 records 表。')
            for i, (value,) in enumerate(db.execute('SELECT data FROM main.records ORDER BY id'), 1):
                try:
                    row = _decode(value) if isinstance(value, str) else None
                except DataError:
                    row = None
                if not isinstance(row, dict):
                    raise DataError('invalid_row', f'records 表第 {i} 条记录的 data 不是有效的 JSON 对象。')
                rows.append(row)
    except sqlite3.Error:
        raise DataError('invalid_database', '无法读取 SQLite 表，请检查文件是否完整。') from None
    return ParseResult('SQLite', rows, '按 records.id 的顺序读取 data 列，使用原记录的业务字段核对')
