"""本地自检只传递核对结论，原始记录不进入日志或状态消息。"""
from dataclasses import asdict
from pathlib import Path
import re

from .parsers.structured import parse_json
from .preview import compare_exports
from .schema import DataError, Diagnostic
from .storage import decode_sample, read_bytes
from .validation import check
from .writers.progress import END_REASONS, PAGE_ERRORS


def _sample_terms(value, depth=0):
    """沿用原始页的查询内容核对。只在内存中匹配，不将字段值写入诊断。"""
    if depth > 4:
        return
    if isinstance(value, str):
        term = value.strip()
        if 1 < len(term) <= 120 and term[0] not in '{["':
            yield term
    elif isinstance(value, (list, dict)):
        for item in (value.values() if isinstance(value, dict) else value[:10]):
            yield from _sample_terms(item, depth + 1)


def _page_content(text, html):
    if html:
        text = re.sub(r'<!--.*?-->|<(script|style)\b[^>]*>.*?</\1\s*>', ' ', text, flags=re.I | re.S)
        text = re.sub(r'<[^>]*>', ' ', text)
    return ' '.join(text.split())


def inspect_raw_pages(folder, start, end, *, body=None, form=False, legacy_pair=False):
    """仅检查这次临时任务的原始 HTML/文本页，不能替代主结果或导出校验。"""
    def fail(code, detail):
        return {'ok': False, 'how': 'fail', 'dataCode': code, 'detail': detail}

    terms = tuple(_sample_terms(body)) if not legacy_pair else ()
    names, contents = [], []
    for page in range(start, end + 1):
        path = folder / f'page-{page}.html'
        if not path.is_file() and not legacy_pair:
            path = folder / f'page-{page}.txt'
        if not path.is_file():
            if page == start and not form:
                return fail('no_list', '没有可核对的列表或原始页面。')
            return fail('missing_sample', f'自检没跑完两页，缺少第 {page} 页原始样本。')
        try:
            text = decode_sample(read_bytes(path)).strip()
        except DataError as exc:
            return fail(exc.code, f'第 {page} 页读取失败：{exc}')
        if '$_ts' in text or re.search(r'''\br\s*=\s*['"]m['"]''', text):
            return fail('no_list', f'第 {page} 页仅有带挑战标记的原始页面，无法确认数据。')
        if len(text) <= 200 or re.search(r'''<input\b[^>]*\btype\s*=\s*['"]?password\b''', text, re.I):
            return fail('no_list', f'第 {page} 页过短或为登录表单，无法确认数据。')
        if terms and not (form and page > start) and len(text) < 50000 and not any(t in text for t in terms):
            return fail('no_list', f'第 {page} 页未匹配到预期查询内容。')
        visible = _page_content(text, path.suffix == '.html')
        if not visible:
            return fail('no_list', f'第 {page} 页没有可核对的正文。')
        if (visible or text) in contents:
            return fail('repeated_pages', f'第 {page} 页和第 {start} 页内容一样（翻页没生效）。')
        contents.append(visible or text)
        names.append(path.name)
    return {'ok': True, 'how': 'html', 'dataCode': 'raw_pages', 'pagesChecked': len(names),
            'detail': '、'.join(names) + '（仅核对原始页面，未核验记录条数）'}


def _sample_error(data, expected_range, require_progress):
    if data.completed is False:
        return 'unfinished'
    if require_progress and (not data.run_status or not data.page_counts):
        return 'no_page_evidence'
    if expected_range is None:
        return None
    start, end = expected_range
    if data.start_page not in (None, start) or data.end_page is not None and not start <= data.end_page <= end:
        return 'invalid_progress'
    if end > start:
        if data.end_page != end:
            # 允许真实末页或只有一页可核对的静态样本。不把单页称为翻页已验证。
            if data.end_page != start or data.stop_reason not in (*END_REASONS, 'single_sample'):
                return 'missing_sample'
        elif not data.page_counts and require_progress:
            return 'no_page_evidence'
    return None


def inspect_saved_result(path: Path, *, expected_range=None, require_progress=False, key_path='', formats=None) -> dict:
    """按已保存的记录复核进度；样本边界和启用的导出格式来自本次临时任务。"""
    try:
        raw = read_bytes(path)
        data = parse_json(decode_sample(raw), primary=True)
        quality = check(data, key_path=key_path, infer_identity=require_progress)
        issues = list(quality.diagnostics)
        if formats is not None and data.rows:
            issues.extend(compare_exports(path.parent, data, formats))
            if read_bytes(path) != raw:
                raise DataError('changing_file', '核对期间主结果已更新。')
    except DataError as exc:
        return {'ok': False, 'how': 'fail', 'dataCode': exc.code, 'detail': f'主结果读取失败：{exc}'}
    except (RecursionError, ValueError, OverflowError):
        return {'ok': False, 'how': 'fail', 'dataCode': 'format_limit', 'detail': '主结果结构过深或数值超出范围。'}
    count = len(data.rows)
    result = {'ok': False, 'how': 'fail', 'endPage': data.end_page, 'runStatus': data.run_status,
              'countCheck': quality.count_check, 'duplicates': quality.duplicates,
              'diagnostics': [asdict(d) for d in issues]}
    if not count:
        result.update(dataCode='empty_list', detail='列表结构有效，但没有记录，无法验证数据内容。')
        return result
    sample_errors = {'repeated_pages', 'partial_parse', 'pages_changed', 'filtered_rows'}
    error = next((d for d in issues if d.level == 'error' or d.code == 'invalid_metadata' or
                  require_progress and d.code in sample_errors or
                  d.level == 'warning' and d.code.startswith('export_')), None)
    if not error:
        code = _sample_error(data, expected_range, require_progress)
        if code:
            error = Diagnostic(code, PAGE_ERRORS[code], 'error')
    if error:
        result.update(dataCode=error.code, detail=error.message)
        return result
    pages = len(data.page_counts or ())
    detail = f'{count} 条'
    if pages > 1 and all(data.page_counts):
        detail += f'，已逐页核对 {pages} 页，每页均有新增记录'
    elif pages > 1:
        detail += f'，{pages} 页中有 {data.page_counts.count(0)} 页没有新增记录'
    elif pages == 1:
        detail += '，单页样本，未验证翻页'
    elif expected_range and expected_range[0] < expected_range[1]:
        detail += '，旧版结果缺少每页条数，仅核对记录和结束页'
    result.update(ok=True, how='json', dataCode='records', detail=detail, pagesChecked=pages)
    # 估计页数不作为正式任务的上限，避免每页行数变化时截断后续数据。
    if data.total_pages:
        result['maxPages'] = data.total_pages
    elif data.run_status == 'source_end':
        result['maxPages'] = data.end_page
    if quality.duplicates:
        result['dataCode'] = 'duplicate'
    elif any(d.level == 'warning' for d in issues):
        result['dataCode'] = 'inconsistent'
    return result


def _save_failed(messages):
    names = [name for name in ('result.json', 'JSONL', 'CSV', 'SQLite') if any(name in line for line in messages)]
    label = '、'.join(names) or '结果文件'
    return {'ok': False, 'how': 'fail', 'dataCode': 'save_failed',
            'detail': f'{label} 保存失败，请检查文件占用和目录写入权限。'}


def _no_rows(empty):
    if empty:
        return {'ok': False, 'how': 'fail', 'dataCode': 'empty_list', 'detail': '列表结构有效，但没有记录，无法验证数据内容。'}
    return {'ok': False, 'how': 'fail', 'dataCode': 'no_list', 'detail': '没有可核对的列表记录，无法确认数据是否为空。'}


def report_failure(report: dict, rc=None) -> dict | None:
    """按运行代码给的状态（RUN_REPORT）判断写盘失败、没有记录。"""
    errors = [str(e) for e in report.get('writeErrors') or ()]
    if errors or rc == 6:
        return _save_failed(errors)
    return _no_rows(report.get('emptyList')) if rc == 5 else None


def output_failure(log: str, rc=None) -> dict | None:
    """旧项目没有 RUN_REPORT，只能从日志认。仅选择持久化阶段明确报告的错误。"""
    prefixes = ('写 result.json 失败：', '写 CSV 失败：', '写 SQLite 失败：', '写 JSONL 失败：',
                '输出提交警告：', 'result.json 写入失败：')
    lines = [line.strip() for line in log.splitlines() if line.strip().startswith(prefixes)]
    if lines or rc == 6:
        return _save_failed(lines)
    return _no_rows('列表结构有效，包含 0 条记录。' in log) if rc == 5 else None


def data_failure_tip(code: str) -> str:
    if code == 'save_failed':
        return '关闭占用文件的程序并检查目录权限。已有主结果时，可单独重建派生文件。'
    if code == 'empty_list':
        return '请核对样本的查询范围，空列表与解析失败是两种情况。'
    if code == 'repeated_pages':
        return '本页没有新增记录，请核对分页字段、样本范围和去重键。'
    if code in ('missing_sample', 'no_page_evidence'):
        return '请核对起止页和实际每页条数；旧项目缺少分页记录时需重新生成。'
    if code.startswith('export_'):
        return '请核对启用的输出格式，并比较派生文件与 result.json 的条数、内容和顺序。'
    if code in ('invalid_progress', 'stale_check', 'unfinished', 'range_conflict'):
        return '请保留原文件，核对起止页、保存条数和完成状态。'
    if code in ('count_short', 'count_excess', 'total_changed', 'count_conflict', 'end_conflict', 'unexpected_empty'):
        return '请核对声明总数、末页标记和实际保存条数是否一致。'
    if code == 'too_large':
        return '本地核对的单文件上限为 8 MiB，请选择较小的样本。'
    if code in ('read_failed', 'missing_file', 'changing_file'):
        return '请在文件保存结束后确认文件可读。'
    return '请检查数据文件格式和记录结构，并核对已保存的样本。'


def data_warnings(result):
    for issue in result.get('diagnostics') or ():
        if isinstance(issue, dict) and issue.get('level') == 'warning' and issue.get('message'):
            yield str(issue['message'])
