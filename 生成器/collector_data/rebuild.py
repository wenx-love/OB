"""根据本地完整主结果重建所选派生文件；不加载项目、配置或运行脚本。"""
from dataclasses import dataclass
from pathlib import Path

from .parsers.structured import parse_json
from .schema import DataError, Diagnostic
from .storage import decode_sample, read_bytes
from .writers import EXPORT_NAMES, save_exports
from .writers.atomic import file_stamp, OutputConflict


@dataclass(frozen=True)
class RebuildReport:
    rows: int
    saved: tuple[str, ...]
    failures: tuple[Diagnostic, ...]

    def lines(self):
        if self.saved:
            yield f'已重建 {"、".join(self.saved)}，每份 {self.rows} 条。'
        for failure in self.failures:
            yield failure.message


def rebuild_exports(folder, formats, *, clean_html=True, expected_source=None, cancelled=None):
    """目录和目标名固定。逐份原子替换，坏输入、空列表均不覆盖原文件。"""
    folder = Path(folder)
    if isinstance(formats, str):
        formats = [formats]
    requested = tuple(dict.fromkeys(formats))
    if not requested or any(fmt not in EXPORT_NAMES for fmt in requested):
        raise DataError('invalid_export', '请选择 JSONL、CSV 或 SQLite。')
    path = folder / 'result.json'
    try:
        raw = read_bytes(path)
        stamp = file_stamp(path)
    except OSError:
        raise DataError('read_failed', '无法读取主结果，请检查 result.json 是否为普通文件。') from None
    if expected_source is not None and stamp != expected_source:
        raise DataError('changing_file', '主结果已更新，请重新核对目录后再重建。')
    source = parse_json(decode_sample(raw), primary=True)
    if not source.rows:
        raise DataError('empty_list', '主结果为有效空列表，已保留原有派生文件。')

    def verify_source(_):
        try:
            if (cancelled and cancelled.is_set()) or file_stamp(path) != stamp or read_bytes(path) != raw:
                raise OutputConflict
        except (OSError, DataError):
            raise OutputConflict from None

    paths = {fmt: folder / EXPORT_NAMES[fmt] for fmt in requested}
    errors = save_exports(paths, source.rows, clean_html=clean_html, before_replace=verify_source)
    return RebuildReport(len(source.rows), tuple(EXPORT_NAMES[k] for k in requested if k not in errors),
                         tuple(Diagnostic('save_failed', f'{EXPORT_NAMES[k]} 未更新：{why}', 'error')
                               for k, why in errors.items()))
