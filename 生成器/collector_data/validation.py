"""仅核对当前文件。行数、进度和唯一性是三个独立的事实。"""
import json
import math

from .csv_projection import compare_csv
from .schema import Diagnostic, ParseResult, Quality
from .writers.json_file import count_state
from .writers.progress import PAGE_ERRORS, repeated_page, usable_row


def _duplicate_count(rows: list[dict]) -> tuple[int, str | None]:
    if not rows:
        return 0, None
    # 部分记录缺主键时，不能把所有空值当作同一条记录。
    for key in ('id', 'url', 'ID', 'URL'):
        if all(type(row.get(key)) in (str, int) and str(row[key]).strip() for row in rows):
            return len(rows) - len({str(row[key]).strip() for row in rows}), key
    unique = {json.dumps(row, sort_keys=True, ensure_ascii=False, separators=(',', ':')) for row in rows}
    return len(rows) - len(unique), None


def check(data: ParseResult, *, key_path='', infer_identity=False) -> Quality:
    issues = list(data.diagnostics)
    n, total, size = len(data.rows), data.total, data.page_size
    start, end = data.start_page, data.end_page
    if not n:
        issues.append(Diagnostic('empty_list', '列表结构有效，包含 0 条记录。', 'info'))
    if data.run_status == 'incomplete':
        issues.append(Diagnostic(data.stop_reason, PAGE_ERRORS[data.stop_reason], 'error'))
    if data.run_status == 'range_complete':
        issues.append(Diagnostic('range_complete', f'仅核对第 {start} 至 {end} 页，不能据此确认全量完整性。', 'info'))
    if data.run_status == 'source_end':
        issues.append(Diagnostic('source_end', f'记录的范围为首页至末页（第 {end} 页）。', 'info'))
    if data.format == 'JSON' and not all(usable_row(row) for row in data.rows):
        issues.append(Diagnostic('invalid_row', PAGE_ERRORS['invalid_row'], 'error'))
    elif data.page_counts:
        offset = repeated_page(data.rows, data.page_counts, key_path, infer=infer_identity)
        if offset is not None:
            issues.append(Diagnostic('repeated_pages', f'第 {start + offset} 页没有新增记录。', 'error'))
        else:
            issues.append(Diagnostic('page_counts', f'已按 {len(data.page_counts)} 页的实际记录数核对，共 {n} 条。', 'info'))
    if start is not None and end is not None and end < start:
        issues.append(Diagnostic('range_conflict', '结束页小于起始页，请检查进度信息。', 'error'))
    if end is not None and data.total_pages is not None and end > data.total_pages:
        issues.append(Diagnostic('range_conflict', '结束页超过声明页数。', 'error'))
    capped = any(d.code == 'total_limited' for d in issues)
    if size and total is not None and data.total_pages is not None:
        expected = (total + size - 1) // size
        if data.total_pages != expected and not (total == 0 and data.total_pages == 1):
            if data.total_pages < expected:
                issues.append(Diagnostic('pages_conflict', f'声明总数 {total} 按每页 {size} 条推算为 {expected} 页，页面显示 {data.total_pages} 页；可能站点只展示前 {data.total_pages} 页，按页面页数核对。', 'info'))
            else:
                issues.append(Diagnostic('pages_conflict', f'按声明总数和每页条数推算为 {expected} 页，与声明页数不符。'))
    count_check = count_state(n, total, data.completed)
    if count_check == 'pending':
        issues.append(Diagnostic('unfinished', '保存进度未完成，仅核对当前文件。', 'info'))
    elif count_check == 'equal':
        issues.append(Diagnostic('equal_count', '行数与声明总数相同，不代表逐条完整。', 'info'))
    if data.saved_count_check is not None and data.saved_count_check != count_check:
        issues.append(Diagnostic('stale_check', '已保存的条数核对状态与本次计算不符，请核对文件是否来自同一次保存。', 'error'))
    if total is not None and n > total:
        issues.append(Diagnostic('count_excess', f'比声明总数多 {n - total} 条，请核对范围与重复记录。', 'error'))
    elif (total is not None and n < total and data.completed is not False
          and data.run_status != 'range_complete' and not capped):
        pages = data.total_pages if data.total_pages is not None else (
            (total + size - 1) // size if size else None)
        partial = (start is not None and start > 1) or (
            end is not None and pages is not None and end < pages)
        if partial or (n and data.completed is None and end is None):
            issues.append(Diagnostic('partial', '本文件可能只包含部分页，不能据此判定漏数。', 'info'))
        else:
            issues.append(Diagnostic('count_short', f'比声明总数少 {total - n} 条，请核对保存范围。', 'error'))
    duplicates, key = _duplicate_count(data.rows)
    if duplicates:
        by = f'按 {key} 核对' if key else '按整行核对'
        issues.append(Diagnostic('duplicate', f'{by}发现 {duplicates} 条疑似重复，已保留原始记录。'))
    if data.rows and any(row.keys() != data.rows[0].keys() for row in data.rows):
        issues.append(Diagnostic('fields_vary', '各行字段不一致，预览按所有行的字段并集展示。'))
    return Quality(count_check, duplicates, key, tuple(issues))


def _same_json(a, b):
    """比较已解析的 JSON，不生成两份排序后的字符串。对象无序、数组有序。"""
    kind = type(a)
    if kind is not type(b):
        return False
    if kind is dict:
        if len(a) != len(b):
            return False
        for key, value in a.items():
            if key not in b or not _same_json(value, b[key]):
                return False
        return True
    if kind is list:
        return len(a) == len(b) and all(_same_json(x, y) for x, y in zip(a, b))
    if kind is float and a == b == 0.0:
        return math.copysign(1, a) == math.copysign(1, b)
    return a == b


def compare_export(source: ParseResult, other: ParseResult, name: str) -> Diagnostic:
    """比较一次保存的主结果和派生文件。只记录文件名、行号和数量。"""
    left, right = source.rows, other.rows
    if len(left) != len(right):
        return Diagnostic('export_count', f'{name} 有 {len(right)} 条，主结果有 {len(left)} 条。')
    if not left:
        return Diagnostic('export_empty', f'{name} 与主结果均为空。', 'info')
    if other.format == 'CSV':
        return compare_csv(left, right, name)
    for line, (a, b) in enumerate(zip(left, right), 1):
        # 比较完整对象、忽略对象键顺序；Python 的直接比较会把 true 和 1 当作相同。
        if not _same_json(a, b):
            return Diagnostic('export_content', f'{name} 第 {line} 条与主结果不同，请核对内容或排序。')
    return Diagnostic('export_match', f'{name} 全部 {len(left)} 条记录内容和顺序一致。', 'info')
