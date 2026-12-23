"""SQLite 原始记录放在 data，检索列可选清洗 HTML。"""
from contextlib import closing
import json
import sqlite3

from .atomic import check_database_idle, file_stamp, staged_file
from .csv_file import clean_cell


def sqlite_payloads(rows, clean_html=True):
    for row in rows:
        obj = row if isinstance(row, dict) else {}
        cols = [clean_cell(str(obj.get(k) or ''), clean_html) for k in ('title', 'url', 'date')]
        yield (*cols, json.dumps(row, ensure_ascii=False, allow_nan=False))


def _fill_database(path, rows, clean_html, *, create):
    with closing(sqlite3.connect(path, timeout=1)) as db:
        db.execute('PRAGMA trusted_schema=OFF')
        with db:
            if create:
                db.execute('CREATE TABLE records (id INTEGER PRIMARY KEY AUTOINCREMENT, '
                           'title TEXT, url TEXT, date TEXT, data TEXT NOT NULL)')
            db.executemany('INSERT INTO records(title, url, date, data) VALUES (?, ?, ?, ?)',
                           sqlite_payloads(rows, clean_html))


def save_sqlite(path, rows, *, clean_html=True, append=False, before_replace=None):
    if append:
        if file_stamp(path) is None:
            raise FileNotFoundError
        check_database_idle(path)
        _fill_database(path, rows, clean_html, create=False)
        return
    with staged_file(path, database=True, before_replace=before_replace) as tmp:
        _fill_database(tmp, rows, clean_html, create=True)
