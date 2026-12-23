"""仅组装仓库内固定的本地数据组件。无动态模块名、无项目文件读取和代码执行。"""
import ast
from functools import lru_cache
from importlib.resources import files


_GROUPS = {
    'html': ('html_engine', ('dom', 'records', 'page_info', 'infer')),
    'writers': ('writers', ('atomic', 'json_file', 'jsonl_file', 'csv_file', 'sqlite_file', 'outputs', 'store')),
    'settings': ('', ('settings',)),
}


def _section(source, name, available):
    tree = ast.parse(source, filename=name)
    lines = source.splitlines(keepends=True)
    exports = set()
    for node in tree.body:
        if isinstance(node, ast.ImportFrom) and node.level:
            if node.level != 1 or node.module not in available:
                raise RuntimeError(f'本地组件依赖顺序不正确：{name}')
            for alias in node.names:
                if alias.asname or alias.name not in available[node.module]:
                    raise RuntimeError(f'本地组件依赖名称不一致：{name}')
            for i in range(node.lineno - 1, node.end_lineno):
                lines[i] = ''
        elif isinstance(node, (ast.ClassDef, ast.FunctionDef)):
            exports.add(node.name)
        elif isinstance(node, ast.Assign):
            exports.update(t.id for t in node.targets if isinstance(t, ast.Name))
        elif isinstance(node, (ast.Import, ast.ImportFrom)):
            exports.update(a.asname or a.name for a in node.names)
    return ''.join(lines).strip(), exports


@lru_cache(maxsize=3)
def _bundle(group):
    folder, names = _GROUPS[group]
    base = files('collector_data')
    if folder:
        base = base.joinpath(folder)
    chunks, available = [], {}
    for name in names:
        try:
            source = base.joinpath(name + '.py').read_text(encoding='utf-8-sig')
        except OSError:
            raise RuntimeError(f'缺少本地组件 {group}/{name}.py，请检查安装文件。') from None
        part, available[name] = _section(source, name, available)
        chunks.append(f'# --- {group}/{name} ---\n{part}')
    joined = '\n\n'.join(chunks) + '\n'
    compile(joined, f'<local-{group}>', 'exec', dont_inherit=True)
    return joined


def html_source():
    return _bundle('html')


def settings_source():
    return _bundle('settings')


def writer_source():
    return _bundle('writers')
