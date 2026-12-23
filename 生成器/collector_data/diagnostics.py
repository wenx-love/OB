"""本地自检只传递核对结论，原始记录不进入日志或状态消息。"""
from dataclasses import asdict
from pathlib import Path

from .parsers.structured import parse_json
from .schema import DataError
from .storage import decode_sample, read_bytes
from .validation import check


def inspect_saved_result(path: Path) -> dict:
    try:
        data = parse_json(decode_sample(read_bytes(path)), primary=True)
        quality = check(data)
    except DataError as exc:
        return {'ok': False, 'how': 'fail', 'dataCode': exc.code, 'detail': f'主结果读取失败：{exc}'}
    except (RecursionError, ValueError, OverflowError):
        return {'ok': False, 'how': 'fail', 'dataCode': 'format_limit', 'detail': '主结果结构过深或数值超出范围。'}
    count = len(data.rows)
    result = {'ok': bool(count), 'how': 'json' if count else 'fail', 'endPage': data.end_page,
              'detail': f'{count} 条', 'dataCode': 'records', 'countCheck': quality.count_check,
              'duplicates': quality.duplicates, 'diagnostics': [asdict(d) for d in quality.diagnostics]}
    if not count:
        result.update(dataCode='empty_list', detail='列表结构有效，但没有记录，无法验证数据内容。')
    elif quality.duplicates:
        result['dataCode'] = 'duplicate'
    elif any(d.level == 'warning' for d in quality.diagnostics):
        result['dataCode'] = 'inconsistent'
    return result


def output_failure(log: str, rc=None) -> dict | None:
    """兼容旧项目的文本日志。仅选择持久化阶段明确报告的错误。"""
    prefixes = ('写 result.json 失败：', '写 CSV 失败：', '写 SQLite 失败：', '写 JSONL 失败：',
                '输出提交警告：', 'result.json 写入失败：')
    lines = [line.strip() for line in log.splitlines() if line.strip().startswith(prefixes)]
    if lines or rc == 6:
        names = [name for name in ('result.json', 'JSONL', 'CSV', 'SQLite') if any(name in line for line in lines)]
        label = '、'.join(names) or '结果文件'
        return {'ok': False, 'how': 'fail', 'dataCode': 'save_failed',
                'detail': f'{label} 保存失败，请检查文件占用和目录写入权限。'}
    if rc == 5:
        if '列表结构有效，包含 0 条记录。' in log:
            return {'ok': False, 'how': 'fail', 'dataCode': 'empty_list',
                    'detail': '列表结构有效，但没有记录，无法验证数据内容。'}
        return {'ok': False, 'how': 'fail', 'dataCode': 'no_list',
                'detail': '没有可核对的列表记录，无法确认数据是否为空。'}
    return None


def data_failure_tip(code: str) -> str:
    if code == 'save_failed':
        return '关闭占用文件的程序并检查目录权限。已有主结果时，可单独重建派生文件。'
    if code == 'empty_list':
        return '请核对样本的查询范围，空列表与解析失败是两种情况。'
    if code == 'repeated_pages':
        return '两份样本相同，请检查数据范围。'
    if code == 'too_large':
        return '本地核对的单文件上限为 8 MiB，请选择较小的样本。'
    if code in ('read_failed', 'missing_file', 'changing_file'):
        return '请在文件保存结束后确认文件可读。'
    return '请检查数据文件格式和记录结构，并核对已保存的样本。'


def data_warnings(result):
    for issue in result.get('diagnostics') or ():
        if isinstance(issue, dict) and issue.get('level') == 'warning' and issue.get('message'):
            yield str(issue['message'])
