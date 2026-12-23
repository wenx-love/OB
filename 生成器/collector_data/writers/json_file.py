"""主结果保存完整快照。声明总数、进度和逐行完整性含义不同。"""
import json

from .atomic import staged_file


def count_state(saved, declared, completed):
    if completed is False:
        return 'pending'
    if type(declared) is not int or declared < 0:
        return 'unknown'
    return 'equal' if saved == declared else 'different'


def explicit_empty_list(value):
    """仅承认明确的空数组；无法识别的内容不能被判为正常空列表。"""
    if isinstance(value, list):
        return not value
    if not isinstance(value, dict) or value.get('error') or value.get('errors') or value.get('success') is False:
        return False
    if str(value.get('status', '')).lower() in ('error', 'fail', 'failed', 'failure'):
        return False
    arrays = [obj[key] for obj in (value, value.get('data'), value.get('result')) if isinstance(obj, dict)
              for key in ('rows', 'list', 'records', 'items', 'data', 'result') if isinstance(obj.get(key), list)]
    return len(arrays) == 1 and not arrays[0]


def save_json_result(path, result):
    with staged_file(path) as tmp:
        with tmp.open('w', encoding='utf-8') as stream:
            json.dump(result, stream, ensure_ascii=False, indent=2, allow_nan=False)
