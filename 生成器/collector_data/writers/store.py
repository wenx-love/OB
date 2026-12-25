"""单个输出任务的存储状态。调用方显式传路径和偏好；不同任务不共享表头和重建记录。"""
from .json_file import count_state, save_json_result
from .outputs import EXPORT_LABELS, save_exports
from .progress import valid_progress


class ResultStore:
    def __init__(self):
        self.columns = []
        self.rebuild = set()
        self._scope = None

    def reset(self):
        self._scope = None
        self.columns.clear()
        self.rebuild.clear()

    def export(self, paths, rows, formats, clean_html, *, new_rows=None, selected=None, reset=False):
        enabled = {str(f).lower() for f in formats or ()}
        scope = (tuple(paths.items()), frozenset(enabled), bool(clean_html))
        if reset or scope != self._scope:
            self.reset()
            self._scope = scope
            new_rows = None
        errors = []
        if reset:
            for name, path in paths.items():
                if name not in enabled:
                    try:
                        path.unlink(missing_ok=True)
                    except OSError:
                        errors.append(f'{name} 关闭后清理旧文件失败，请检查文件占用和写入权限。')
        targets = {k: v for k, v in paths.items() if k in enabled and (selected is None or k in selected)}
        failed = save_exports(targets, rows, clean_html=clean_html, columns=self.columns,
                              new_rows=new_rows, rebuild=self.rebuild)
        self.rebuild.difference_update(targets)
        self.rebuild.update(failed)
        for name, reason in failed.items():
            errors.append(f'{EXPORT_LABELS[name]} 未更新：{reason}')
        return errors

    def commit(self, primary, paths, rows, metadata, formats, clean_html, *, new_rows=None, reset=False):
        """先原子提交主结果，再按格式提交。返回条数状态、错误列表。"""
        result = dict(metadata)
        if (not rows or int(result['endPage']) < int(result['startPage'])
                or not valid_progress(result, len(rows))):
            return None, ['result.json 写入失败：记录为空或保存进度不一致，已保留原文件。']
        state = count_state(len(rows), result.get('totalCount'), result.get('completed'))
        result.update(rows=rows, countCheck=state)
        try:
            save_json_result(primary, result)
        except (OSError, ValueError, TypeError, OverflowError, RecursionError) as exc:
            why = '请检查文件占用、磁盘空间和目录权限。' if isinstance(exc, OSError) else '请检查记录的格式和嵌套深度。'
            return None, ['result.json 写入失败：' + why]
        errors = self.export(paths, rows, formats, clean_html, new_rows=new_rows, reset=reset or new_rows is None)
        return state, errors
