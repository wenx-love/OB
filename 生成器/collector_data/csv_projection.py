"""本地结果核对：把源记录投影为旧版 CSV 的列与文本，不修改原记录。"""
from .schema import Diagnostic
from .writers.csv_file import clean_cell, flatten_row


def compare_csv(source: list[dict], csv_rows: list[dict], name: str) -> Diagnostic:
    """调用方先核对行数和非空。整份文件必须能用同一种清洗规则解释。"""
    headers = set(csv_rows[0])
    seen = set()
    raw_ok = clean_ok = True
    for line, (original, actual) in enumerate(zip(source, csv_rows, strict=True), 1):
        try:
            expected = {k: '' if v is None else str(v) for k, v in flatten_row(original, clean_html=False).items()}
        except ValueError:
            return Diagnostic('export_columns', f'主结果第 {line} 条含有无法展开为 CSV 的列。')
        if not expected.keys() <= headers:
            return Diagnostic('export_columns', f'{name} 缺少第 {line} 条记录对应的列，请核对导出字段。')
        seen.update(expected)
        for key, value in actual.items():
            cell = expected.get(key, '')
            raw_ok = raw_ok and cell == value
            clean_ok = clean_ok and (clean_cell(cell) if '<' in cell else cell) == value
            if not raw_ok and not clean_ok:
                if key in ('id', 'ID', 'url', 'URL'):
                    return Diagnostic('export_identity', f'{name} 第 {line} 条的 {key} 与主结果不同，请核对内容或排序。')
                return Diagnostic('export_content', f'{name} 第 {line} 条的内容或清洗方式不一致。')
    if headers != seen:
        return Diagnostic('export_columns', f'{name} 含有主结果之外的列，请检查表头。')
    mode = '原始文本' if raw_ok else '清洗后的文本'
    return Diagnostic('export_csv_match', f'{name} 全部 {len(source)} 条的列、{mode}和行顺序一致。', 'info')
