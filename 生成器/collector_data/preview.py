"""仅向展示层交付摘要与有限的样本，不回写原始文件。"""
from dataclasses import replace
from pathlib import Path
import re

from .parsers import PARSERS
from .schema import DataError, Diagnostic, ParseResult, Preview
from .storage import read_bytes
from .validation import check, compare_export
from .writers import EXPORT_NAMES


MAX_ROWS = 5
MAX_COLUMNS = 24
_SENSITIVE = re.compile(r'cookie|session|password|passwd|secret|authorization|api[_-]?key|token|密码|口令|密钥', re.I)


def _display(value, limit=160):
    if isinstance(value, list):
        return f'数组（{len(value)} 项）'
    if isinstance(value, dict):
        return f'对象（{len(value)} 个字段）'
    if value is None:
        return 'null'
    # Tk 不能显示孤立的 UTF-16 代理项；JSON 字符串可能带有这种转义。
    text = ' '.join(str(value).split()).replace('\x00', '�').encode('utf-8', errors='replace').decode('utf-8')
    if text.startswith(('https://', 'http://', '//', '/')):
        text = re.split(r'[?#]', text, maxsplit=1)[0]
        text = re.sub(r'^(https?://|//)[^/]*@', r'\1', text)
    return text if len(text) <= limit else text[:limit - 1] + '…'


def summarize(data: ParseResult) -> Preview:
    quality = check(data)
    fields = dict.fromkeys(k for row in data.rows for k in row)
    keys = list(fields)[:MAX_COLUMNS]
    columns = tuple(_display(k, 60) or '（空列名）' for k in keys)
    rows = tuple(tuple('—' if k not in row else '已隐藏' if _SENSITIVE.search(k) else _display(row[k])
                       for k in keys) for row in data.rows[:MAX_ROWS])
    return Preview(data.format, data.confidence, data.evidence, len(data.rows), len(fields),
                   data.total, data.total_pages, data.page_size, quality, columns, rows)


def _parse_file(path: Path) -> ParseResult:
    return PARSERS.parse_bytes(read_bytes(path), path.suffix)


def preview_file(path: str | Path) -> Preview:
    try:
        return summarize(_parse_file(Path(path)))
    except RecursionError:
        raise DataError('format_limit', '数据嵌套过深，无法完成核对。') from None


def compare_exports(folder: Path, source: ParseResult, required=()):
    """仅核对固定文件名。自检知道启用的格式，单独预览时允许文件缺省。"""
    enabled = {str(fmt).lower() for fmt in required}
    reports = []
    for fmt, name in EXPORT_NAMES.items():
        try:
            other = _parse_file(folder / name)
            reports.append(compare_export(source, other, name))
            del other
        except DataError as exc:
            if exc.code == 'missing_file' and fmt in enabled:
                reports.append(Diagnostic('export_missing', f'已启用的 {name} 没有生成。', 'error'))
            elif exc.code != 'missing_file':
                reports.append(Diagnostic('export_read', f'{name} 无法核对：{exc}'))
        except RecursionError:
            reports.append(Diagnostic('export_read', f'{name} 嵌套过深，无法核对。'))
    return reports


def preview_directory(folder: str | Path) -> Preview:
    """用户主动选定的结果目录：只比较四个固定名称，找不到可选格式时不报错。"""
    folder = Path(folder)
    path = folder / 'result.json'
    try:
        raw = read_bytes(path)
        source = PARSERS.parse_bytes(raw, '.json')
    except DataError as exc:
        raise DataError(exc.code, f'请检查所选目录下的 result.json：{exc}') from None
    reports = compare_exports(folder, source)
    if not reports:
        reports.append(Diagnostic('no_exports', '只找到主结果，没有可比较的派生文件。', 'info'))
    # 保存进度使用原子替换，单次读取的文件句柄不一定能感知路径被替换。
    if read_bytes(path) != raw:
        raise DataError('changing_file', '核对期间主结果已更新，请在保存完成后重试。')
    try:
        return summarize(replace(source, evidence='以 result.json 为准，' + source.evidence,
                                 diagnostics=tuple(reports) + source.diagnostics))
    except RecursionError:
        raise DataError('format_limit', '主结果嵌套过深，无法完成核对。') from None


def summary_lines(view: Preview) -> list[str]:
    pieces = [view.format, f'结构：{view.confidence}', f'文件内 {view.row_count} 条', f'{view.field_count} 个字段']
    if view.total is not None:
        pieces.append(f'声明总数 {view.total}')
    if view.page_size:
        pieces.append(f'每页 {view.page_size} 条')
    if view.total_pages is not None:
        label = '页面提示页数' if view.format == 'HTML' else '声明页数'
        pieces.append(f'{label} {view.total_pages}')
    elif view.page_size and view.total is not None:
        pages = (view.total + view.page_size - 1) // view.page_size
        pieces.append(f'推算 {pages} 页')
    scope = f'显示 {len(view.rows)} 行、{len(view.columns)} 列'
    return ['   ·   '.join(pieces), f'{view.evidence}。{scope}。',
            *(issue.message for issue in view.quality.diagnostics)]
