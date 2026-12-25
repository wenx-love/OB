"""本地数据预览、核对、配置检查与派生文件重建。"""
import argparse
import os
from pathlib import Path
import sys

from . import DataError, preview_directory, preview_file, summary_lines
from .rebuild import rebuild_exports
from .settings import ConfigError, config_summary
from .writers import EXPORT_NAMES
from .writers.atomic import file_stamp


def _check_config(filename):
    """只接受明确选择的普通配置文件，不导入所在目录的 Python 文件。"""
    path = Path(filename)
    if path.name.casefold() != 'config.json' or (os.name == 'nt' and str(path).startswith('\\\\')):
        raise DataError('config_file', '请选择本机的 config.json 文件。')
    try:
        stamp = file_stamp(path)
        if stamp is None:
            raise DataError('missing_config', '找不到 config.json，请检查文件路径。')
        with path.open('rb') as stream:
            raw = stream.read(8 * 1024 * 1024 + 1)
        if len(raw) > 8 * 1024 * 1024:
            raise DataError('config_size', '配置超过本地检查的 8 MiB 上限。')
        if file_stamp(path) != stamp:
            raise DataError('changing_file', '检查期间配置已变化，请重试。')
        return config_summary(raw)
    except OSError:
        raise DataError('config_read', '无法读取配置，请检查文件类型和权限。') from None
    except ConfigError as exc:
        raise DataError('config_invalid', str(exc)) from None


def main():
    cli = argparse.ArgumentParser(description='离线核对本地列表文件')
    modes = cli.add_mutually_exclusive_group()
    modes.add_argument('--check-config', action='store_true', help='只读校验所选的 config.json，输出版本、页码和输出偏好')
    modes.add_argument('--directory', action='store_true', help='核对所选目录中的 result.json 与派生文件')
    modes.add_argument('--rebuild', choices=tuple(EXPORT_NAMES), action='append',
                       help='按目录内的 result.json 重建所选格式，可重复指定，替换同名文件')
    cli.add_argument('--keep-html', action='store_true', help='重建 CSV 和 SQLite 检索列时保留 HTML')
    cli.add_argument('file', help='要核对的文件或结果目录路径')
    args = cli.parse_args()
    if args.keep_html and not args.rebuild:
        cli.error('--keep-html 仅用于 --rebuild')
    try:
        if args.check_config:
            print('\n'.join(_check_config(args.file)))
            return 0
        if args.rebuild:
            report = rebuild_exports(args.file, args.rebuild, clean_html=not args.keep_html)
            print('\n'.join(report.lines()))
            return 1 if report.failures else 0
        view = preview_directory(args.file) if args.directory else preview_file(args.file)
    except DataError as exc:
        print(f'[{exc.code}] {exc}', file=sys.stderr)
        return 2
    print('\n'.join(summary_lines(view)))
    if any(item.level == 'error' or (args.directory and item.level == 'warning' and item.code.startswith('export_'))
           for item in view.quality.diagnostics):
        return 1
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
