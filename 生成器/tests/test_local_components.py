"""第三阶段：只用本地合成数据验证组件、历史兼容性和不同任务的文件隔离。"""
import ast
from contextlib import redirect_stderr, redirect_stdout
import io
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from collector_data import html_engine, preview_directory
from collector_data.__main__ import main as cli
from collector_data.components import html_source, settings_source, writer_source
from collector_data.settings import ConfigError, local_options, read_config_bytes, validate_config
from collector_data.writers import EXPORT_NAMES
from collector_data.writers.store import ResultStore
from project_files import ProjectError, SettingsSnapshot


class LocalConfigurationTests(unittest.TestCase):
    def setUp(self):
        td = tempfile.TemporaryDirectory(prefix='local-settings-')
        self.addCleanup(td.cleanup)
        self.path = Path(td.name) / 'config.json'

    def command(self, path):
        log = io.StringIO()
        with patch.object(sys, 'argv', ['collector_data', '--check-config', str(path)]), \
                redirect_stdout(log), redirect_stderr(log):
            status = cli()
        return status, log.getvalue()

    def test_cli_checks_bom_config_without_writing_or_loading_code(self):
        self.path.write_text(json.dumps({'pageSize': 13, 'endPage': 0, 'outputFormats': ['CSV', 'csv'],
                                         'custom': 'LOCAL-PRIVATE', 'cleanHtml': False}), 'utf-8-sig')
        sibling = self.path.with_name('common.py')
        sibling.write_text('raise AssertionError()', 'utf-8')
        before = self.path.stat().st_mtime_ns, self.path.read_bytes()
        status, log = self.command(self.path)
        self.assertEqual(status, 0)
        self.assertIn('兼容旧版', log)
        self.assertIn('每页 13 条', log)
        self.assertIn('JSON、CSV。', log)
        self.assertNotIn('LOCAL-PRIVATE', log)
        self.assertEqual(before, (self.path.stat().st_mtime_ns, self.path.read_bytes()))
        self.assertEqual(set(self.path.parent.iterdir()), {self.path, sibling})

    def test_cli_reports_invalid_field_and_omits_private_values(self):
        for payload in (b'{"cleanHtml":"LOCAL-PRIVATE"}', b'{"other":"LOCAL-PRIVATE","pageSize":}',
                        b'{"dedupeKey":null}', b'{"startPage":4,"endPage":3}', b'{"pageSize":true}',
                        b'{"schemaVersion":3}', b'{"notes":{"a":3,"a":4}}', b'{"amount":1e400}'):
            with self.subTest(payload=payload):
                self.path.write_bytes(payload)
                status, log = self.command(self.path)
                self.assertEqual(status, 2)
                self.assertIn('[config_invalid]', log)
                self.assertNotIn('LOCAL-PRIVATE', log)
                with self.assertRaises(ProjectError):
                    SettingsSnapshot.load(self.path)
                self.assertEqual(self.path.read_bytes(), payload)

    def test_wrong_file_and_missing_config_are_distinct(self):
        self.assertIn('[missing_config]', self.command(self.path)[1])
        self.assertIn('[config_file]', self.command(self.path.with_name('other.json'))[1])

    def test_normalized_values_are_isolated_from_saved_values(self):
        raw = b'{"outputFormats":["CSV","csv","SQLite"],"custom":{"a":1}}'
        self.path.write_bytes(raw)
        checked = read_config_bytes(raw, normalized=True)
        self.assertEqual(checked['outputFormats'], ['csv', 'sqlite'])
        self.assertEqual(read_config_bytes(raw), json.loads(raw))
        snapshot = SettingsSnapshot.load(self.path)
        snapshot.save({'endPage': 7})
        saved = json.loads(self.path.read_bytes())
        self.assertEqual(saved['custom'], {'a': 1})
        self.assertEqual(saved['outputFormats'], ['CSV', 'csv', 'SQLite'])
        self.assertEqual(saved['schemaVersion'], 2)

    def test_defaults_are_fresh_and_project_preferences_take_priority(self):
        first = local_options({})
        first['outputFormats'].clear()
        self.assertIn('jsonl', local_options({})['outputFormats'])
        options = local_options({'startPage': 3, 'resume': False, 'pageSize': 7, 'outputFormats': []},
                                start_page=1, page_size=9)
        self.assertEqual(options['startPage'], 3)
        self.assertEqual(options['pageSize'], 9)
        self.assertFalse(options['resume'])
        self.assertEqual(options['outputFormats'], [])
        for value in (True, -1, float('nan'), float('inf')):
            with self.assertRaises(ConfigError):
                validate_config({'pageDelay': value})


class LocalComponentTests(unittest.TestCase):
    def test_components_are_self_contained(self):
        for source in (html_source, settings_source, writer_source):
            with self.subTest(component=source.__name__):
                tree = ast.parse(source())
                for stmt in ast.walk(tree):
                    if isinstance(stmt, ast.ImportFrom):
                        self.assertEqual(stmt.level, 0)
                        self.assertIn(stmt.module.split('.')[0], sys.stdlib_module_names)
                    if isinstance(stmt, ast.Import):
                        for name in stmt.names:
                            self.assertIn(name.name.split('.')[0], sys.stdlib_module_names)

    def test_legacy_html_output_matches_native_module(self):
        from html_list import HTML_LIB
        sample = (ROOT / 'tests/fixtures/local/list.html').read_text('utf-8')
        # 只运行本仓库的解析库，样本内容只作为参数。
        standalone = {}
        exec(compile(HTML_LIB, '<local-html>', 'exec'), standalone)
        spec = html_engine.infer_html_list_spec(sample)
        self.assertIsNotNone(spec)
        self.assertEqual(standalone['infer_html_list_spec'](sample), spec)
        for dedup, expected in ((False, 4), (True, 3)):
            native = html_engine.extract_html_rows(sample, spec, deduplicate=dedup)
            self.assertEqual(len(native), expected)
            self.assertEqual(standalone['extract_html_rows'](sample, spec, deduplicate=dedup), native)
        self.assertEqual(html_engine.html_total_count(sample), 4)

    def test_storage_resets_headers_on_directory_change(self):
        with tempfile.TemporaryDirectory() as td:
            store = ResultStore()
            for name, field in [('first', 'name'), ('second', 'category')]:
                folder = Path(td) / name
                paths = {fmt: folder / filename for fmt, filename in EXPORT_NAMES.items()}
                rows = [{'id': '1', field: '甲'}, {'id': '2', field: '乙'}]
                state, errors = store.commit(folder / 'result.json', paths, rows,
                                             {'startPage': 1, 'endPage': 2, 'completed': True, 'totalCount': 2},
                                             list(paths), True, new_rows=rows[-1:])
                self.assertEqual((state, errors), ('equal', []))
                self.assertEqual(store.columns, ['id', field])
                view = preview_directory(folder)
                self.assertEqual(view.row_count, 2)
                self.assertFalse([x for x in view.quality.diagnostics if x.level == 'warning'])

    def test_reset_rebuilds_when_same_folder_is_reused(self):
        with tempfile.TemporaryDirectory() as td:
            folder = Path(td)
            paths = {'jsonl': folder / 'result.jsonl'}
            store = ResultStore()
            store.export(paths, [{'id': 99}], ['jsonl'], True)
            store.reset()
            rows = [{'id': 1}, {'id': 2}]
            self.assertFalse(store.export(paths, rows, ['jsonl'], True, new_rows=rows[-1:]))
            self.assertEqual([json.loads(line) for line in paths['jsonl'].read_text('utf-8').splitlines()], rows)


if __name__ == '__main__':
    unittest.main(verbosity=2)
