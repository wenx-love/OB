"""主结果保存完整快照。声明总数、进度和逐行完整性含义不同。"""
import json
import math
import os
import shutil
import tempfile

from .atomic import OutputConflict, file_stamp, staged_file


def count_state(saved, declared, completed):
    if completed is False:
        return 'pending'
    if type(declared) is not int or declared < 0:
        return 'unknown'
    return 'equal' if saved == declared else 'different'


def error_document(value):
    if not isinstance(value, dict):
        return False
    return bool(value.get('error') or value.get('errors') or value.get('success') is False or
                str(value.get('status', '')).strip().casefold() in ('error', 'fail', 'failed', 'failure'))


def explicit_empty_list(value):
    """仅承认明确的空数组；无法识别的内容不能被判为正常空列表。"""
    if isinstance(value, list):
        return not value
    if not isinstance(value, dict) or error_document(value):
        return False
    arrays = [obj[key] for obj in (value, value.get('data'), value.get('result')) if isinstance(obj, dict)
              for key in ('rows', 'list', 'records', 'items', 'data', 'result') if isinstance(obj.get(key), list)]
    return len(arrays) == 1 and not arrays[0]


def load_checkpoint(path):
    """断点会用于写回主结果，拒绝重名字段、非有限数及读到一半被替换的文件。"""
    def unique(pairs):
        obj = dict(pairs)
        if len(obj) != len(pairs):
            raise ValueError('重复字段')
        return obj

    def finite(value):
        number = float(value)
        if not math.isfinite(number):
            raise ValueError('非有限数')
        return number

    before = file_stamp(path)
    with path.open('r', encoding='utf-8-sig') as stream:
        data = json.load(stream, object_pairs_hook=unique, parse_float=finite, parse_constant=finite)
    if before != file_stamp(path):
        raise OutputConflict('主结果在读取期间已变化')
    return data


def backup_checkpoint(path, stamp):
    """保留无法直接续写的原件。只复制，不移动，不覆盖同名备份。"""
    if stamp is None or file_stamp(path) != stamp:
        raise OutputConflict('主结果已改变')
    with tempfile.NamedTemporaryFile(dir=path.parent, prefix=path.name + '.recovery-', suffix='.bak',
                                     delete=False) as target:
        backup = path.with_name(os.path.basename(target.name))
        try:
            with path.open('rb') as source:
                shutil.copyfileobj(source, target)
            target.flush()
            os.fsync(target.fileno())
            if target.tell() != stamp[2] or file_stamp(path) != stamp:
                raise OutputConflict('备份期间主结果已变化')
        except BaseException:
            target.close()
            backup.unlink(missing_ok=True)
            raise
    return backup


def save_json_result(path, result):
    with staged_file(path) as tmp:
        with tmp.open('w', encoding='utf-8') as stream:
            json.dump(result, stream, ensure_ascii=False, indent=2, allow_nan=False)
