"""仅组装仓库内固定的本地数据组件。无动态模块名、无项目文件读取和代码执行。"""
import ast
from functools import lru_cache
from importlib.resources import files
import re


_GROUPS = {
    'html': ('html_engine', ('dom', 'records', 'page_info', 'infer')),
    'writers': ('writers', ('atomic', 'json_file', 'jsonl_file', 'csv_file', 'sqlite_file', 'outputs', 'progress', 'store')),
    'settings': ('', ('settings',)),
    'export_analysis': ('', ('export_analysis',)),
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


@lru_cache(maxsize=4)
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


def export_analysis_source():
    return _bundle('export_analysis')


_TOKEN = re.compile(r'__([A-Z][A-Z0-9_]*)__')


@lru_cache(maxsize=4)
def _runtime_source(name):
    try:
        return files('collector_data').joinpath('runtime', name + '.py').read_text(encoding='utf-8-sig')
    except OSError:
        raise RuntimeError(f'缺少运行代码 collector_data/runtime/{name}.py，请检查安装文件。') from None


_BODY_MARK = '# ---- 以下内联进生成的脚本 ----\n'


def runtime_part(name):
    """运行代码里单独成模块的部分：标记行之后的代码，生成时内联进脚本。"""
    return _runtime_source(name).split(_BODY_MARK, 1)[1].rstrip('\n')


class RuntimeTemplate:
    """collector_data/runtime 里的运行代码；__名字__ 是生成时填值的位置。"""

    def __init__(self, name):
        self.name = name

    @property
    def template(self):
        return _runtime_source(self.name)

    def safe_substitute(self, **values):
        return _TOKEN.sub(lambda m: str(values[m[1]]) if m[1] in values else m[0], self.template)
