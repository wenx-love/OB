"""选择性提交派生格式；列变化或单个文件缺失时，只重建相关文件。"""
import csv
from pathlib import Path
import sqlite3

from .atomic import OutputConflict, file_stamp
from .csv_file import save_csv
from .jsonl_file import save_jsonl
from .sqlite_file import save_sqlite


EXPORT_NAMES = {'jsonl': 'result.jsonl', 'csv': 'result.csv', 'sqlite': 'result.db'}
EXPORT_LABELS = {'jsonl': 'JSONL', 'csv': 'CSV', 'sqlite': 'SQLite'}


def save_exports(paths, rows, *, clean_html=True, columns=None, new_rows=None, rebuild=(), before_replace=None):
    """只重建缺失、未提交完整或明确标记的格式。返回格式名到错误提示的映射。"""
    errors = {}
    for fmt, target in paths.items():
        path = Path(target)
        try:
            stamp = file_stamp(path) if new_rows is not None else None
            append = stamp is not None and stamp[2] > 0 and fmt not in rebuild
            if append and not new_rows:
                continue
            batch = new_rows if append else rows
            if fmt == 'jsonl':
                save_jsonl(path, batch, append=append, before_replace=before_replace)
            elif fmt == 'csv':
                save_csv(path, rows, clean_html=clean_html, columns=columns,
                         new_rows=batch if append else None, before_replace=before_replace)
            elif fmt == 'sqlite':
                save_sqlite(path, batch, clean_html=clean_html, append=append, before_replace=before_replace)
            else:
                raise ValueError('未知输出格式')
        except OutputConflict:
            errors[fmt] = '文件在操作期间发生变化或数据库仍在使用，请重新核对后再试。'
        except PermissionError:
            errors[fmt] = ('请关闭占用 result.csv 的 Excel 窗口，并检查写入权限。' if fmt == 'csv'
                           else '文件被占用或无写入权限，请关闭占用程序后再试。')
        except sqlite3.Error:
            errors[fmt] = '数据库写入失败，请检查文件占用、格式和存储空间。'
        except OSError:
            errors[fmt] = '写入失败，请检查目标文件、存储空间和写入权限。'
        except (TypeError, ValueError, OverflowError, RecursionError, csv.Error):
            errors[fmt] = '存在无法保存的字段或值，请检查数据格式。'
    return errors
