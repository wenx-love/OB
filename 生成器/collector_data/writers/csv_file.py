"""CSV 投影规则供保存和离线核对共用，按字段首次出现的顺序确定表头。"""
import csv
import html
import io
import json
import re

from .atomic import append_bytes, staged_file


_OUTPUT_TAG = re.compile(r'</?[A-Za-z][A-Za-z0-9:_-]*(?:\s[^<>]*)?/?>')


def clean_cell(value, clean_html=True):
    if clean_html and isinstance(value, str) and _OUTPUT_TAG.search(value):
        return ' '.join(html.unescape(_OUTPUT_TAG.sub(' ', value)).split())
    return value


def flatten_row(row, prefix='', clean_html=True):
    if not isinstance(row, dict):
        return {prefix or 'value': clean_cell(row, clean_html)}
    flat = {}
    for name, value in row.items():
        part = str(name).replace('\\', '\\\\').replace('.', '\\.')
        if not part.strip():
            raise ValueError('CSV 列名为空')
        key = prefix + '.' + part if prefix else part
        if isinstance(value, dict):
            flat.update(flatten_row(value, key, clean_html))
        else:
            if isinstance(value, list):
                value = json.dumps(value, ensure_ascii=False, allow_nan=False)
            flat[key] = clean_cell(value, clean_html)
    return flat


def save_csv(path, rows, *, clean_html=True, columns=None, new_rows=None, before_replace=None):
    if new_rows is not None and columns:
        changes = [flatten_row(r, clean_html=clean_html) for r in new_rows]
        known = set(columns)
        if all(row.keys() <= known for row in changes):
            block = io.StringIO(newline='')
            csv.DictWriter(block, fieldnames=columns).writerows(changes)
            append_bytes(path, [block.getvalue().encode('utf-8')])
            return
    flat = [flatten_row(r, clean_html=clean_html) for r in rows]
    names = list(dict.fromkeys(key for row in flat for key in row))
    if not names and rows:
        raise ValueError('没有可展示的 CSV 列')
    names = names or ['title']
    with staged_file(path, before_replace=before_replace) as tmp:
        with tmp.open('w', encoding='utf-8-sig', newline='') as stream:
            writer = csv.DictWriter(stream, fieldnames=names)
            writer.writeheader()
            writer.writerows(flat)
    if columns is not None:
        columns[:] = names
