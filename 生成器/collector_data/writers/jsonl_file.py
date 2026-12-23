"""逐行保存完整记录。"""
import json

from .atomic import append_bytes, staged_file


def _jsonl_lines(rows):
    for row in rows:
        yield (json.dumps(row, ensure_ascii=False, allow_nan=False) + '\n').encode('utf-8')


def save_jsonl(path, rows, *, append=False, before_replace=None):
    if append:
        append_bytes(path, _jsonl_lines(rows))
        return
    with staged_file(path, before_replace=before_replace) as tmp:
        with tmp.open('wb') as stream:
            stream.writelines(_jsonl_lines(rows))
