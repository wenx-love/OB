"""常见本地列表格式。显式空列表与找不到列表分别处理。"""
import csv
import io
import json
import math
from threading import local

from ..schema import Confidence, DataError, Diagnostic, ParseResult
from ..writers.json_file import error_document
from ..writers.progress import PAGE_ERRORS, PAGE_NOTICES, valid_progress


def _object(pairs):
    obj = dict(pairs)
    if len(obj) != len(pairs):
        raise DataError('duplicate_field', 'JSON 有重名字段，无法无损读取。')
    return obj


def _reject_constant(_):
    raise DataError('invalid_json', 'JSON 中存在非标准数值。')


def _finite_number(text):
    number = float(text)
    if not math.isfinite(number):
        raise DataError('invalid_json', 'JSON 数字超出可表示范围。')
    return number


_decoders = local()


def _decode(text, line=None):
    # JSONL 与数据库每条记录都要解码。同一线程复用严格解码器，避免逐行创建。
    decoder = getattr(_decoders, 'json', None)
    if decoder is None:
        decoder = _decoders.json = json.JSONDecoder(object_pairs_hook=_object,
                                                     parse_constant=_reject_constant,
                                                     parse_float=_finite_number)
    try:
        return decoder.decode(text)
    except json.JSONDecodeError as exc:
        raise DataError('invalid_json', f'JSON 格式错误：第 {line or exc.lineno} 行，第 {exc.colno} 列。') from None
    except DataError:
        raise
    except (ValueError, RecursionError):
        raise DataError('invalid_json', 'JSON 嵌套过深或数字超出范围。') from None


def _rows(items):
    for i, item in enumerate(items, 1):
        if not isinstance(item, dict):
            raise DataError('invalid_row', f'第 {i} 条记录不是对象，未跳过或丢弃该记录。')
    return items


def _value(objs, names):
    for obj in objs:
        for name in names:
            if obj.get(name) is not None:
                return obj[name]
    return None


def metadata(*objs):
    """仅在列表容器及其上层读明确的元数据，绝不从第一条记录猜总数。"""
    issues = []

    def number(*keys, minimum=0):
        value = _value(objs, keys)
        if value is None:
            return None
        if isinstance(value, str) and value.strip().isdecimal() and len(value.strip()) <= 18:
            value = int(value.strip())
        if type(value) is int and minimum <= value < 10**18:
            return value
        issues.append(Diagnostic('invalid_metadata', f'{keys[0]} 不是有效整数，已忽略。'))
        return None

    completed = _value(objs, ('completed',))
    if completed is not None and type(completed) is not bool:
        issues.append(Diagnostic('invalid_metadata', 'completed 不是布尔值，进度未知。'))
        completed = None
    saved_check = _value(objs, ('countCheck',))
    if saved_check is not None and saved_check not in ('equal', 'different', 'unknown', 'pending'):
        issues.append(Diagnostic('invalid_metadata', '已保存的条数核对状态无效，已重新计算。'))
        saved_check = None
    return dict(total=number('totalCount', 'total', 'totalRecord', 'totalrecord'),
                total_pages=number('totalPages', 'totalPage', 'pageTotal', 'totalpage'),
                page_size=number('pageSize', 'perPage', minimum=1),
                start_page=number('startPage', minimum=1), end_page=number('endPage', minimum=1),
                completed=completed, diagnostics=tuple(issues), saved_count_check=saved_check)


def parse_json(text: str, *, primary=False) -> ParseResult:
    obj = _decode(text)
    if isinstance(obj, list):
        return ParseResult('JSON', _rows(obj), '根节点是数组')
    if not isinstance(obj, dict):
        raise DataError('no_list', 'JSON 根节点不是列表或对象。')
    if error_document(obj):
        raise DataError('error_document', '文件包含错误标记，不能当作正常列表。')
    matches = []
    for prefix, parent in [('', obj), ('data.', obj.get('data')), ('result.', obj.get('result'))]:
        if not isinstance(parent, dict):
            continue
        for key in ('rows', 'list', 'records', 'items', 'data', 'result'):
            if isinstance(parent.get(key), list):
                matches.append((prefix + key, parent, parent[key]))
    if len(matches) > 1:
        raise DataError('ambiguous_list', '发现多个候选列表，请单独选择所需的数组。')
    if not matches:
        raise DataError('no_list', '没有识别到记录数组；这与空列表不同。')
    path, parent, items = matches[0]
    if primary and path != 'rows':
        raise DataError('invalid_primary', '主结果必须是数组或含有顶层 rows 数组的对象。')
    meta = metadata(parent, obj)
    if path == 'rows':
        if not valid_progress(obj, len(items)):
            meta['diagnostics'] += (Diagnostic('invalid_progress', PAGE_ERRORS['invalid_progress'], 'error'),)
        else:
            if 'pageCounts' in obj:
                meta['page_counts'] = tuple(obj['pageCounts'])
            notices = []
            for item in obj.get('pageWarnings', ()):
                code = item['code']
                message = f"第 {item['page']} 页：{PAGE_NOTICES[code]}"
                if 'expected' in item and 'actual' in item:
                    message += f"（{item['expected']} → {item['actual']}）"
                elif 'count' in item:
                    message += f"（{item['count']} 条）"
                notices.append(Diagnostic(code, message + '。'))
            meta['diagnostics'] += tuple(notices)
            meta.update(run_status=obj.get('runStatus'), stop_reason=obj.get('stopReason'))
    return ParseResult('JSON', _rows(items), f'记录路径：{path}', **meta)


def parse_jsonl(text: str) -> ParseResult:
    rows = []
    for line_no, line in enumerate(io.StringIO(text), 1):
        if line.strip():
            item = _decode(line, line_no)
            if not isinstance(item, dict):
                raise DataError('invalid_row', f'JSONL 第 {line_no} 行不是对象。')
            rows.append(item)
    return ParseResult('JSONL', rows, '每个非空行是一个对象')


def parse_csv(text: str) -> ParseResult:
    reader = csv.reader(io.StringIO(text, newline=''), strict=True)
    try:
        header = next(reader, [])
        if not header or any(not name.strip() for name in header) or len(header) != len(set(header)):
            raise DataError('invalid_header', 'CSV 列名为空或重复，无法无损读取。')
        rows = []
        for row in reader:
            if not row:
                continue
            if len(row) != len(header):
                raise DataError('invalid_row', f'CSV 第 {reader.line_num} 行列数与表头不同。')
            rows.append(dict(zip(header, row)))
    except csv.Error:
        raise DataError('invalid_csv', f'CSV 第 {reader.line_num} 行格式错误或字段过长。') from None
    return ParseResult('CSV', rows, '按表头和列数核对')


def parse_text(text: str) -> ParseResult:
    rows = [{'文本': line} for line in text.splitlines() if line.strip()]
    return ParseResult('纯文本', rows, '按非空行展示，行数不是业务记录数', Confidence.UNKNOWN)
