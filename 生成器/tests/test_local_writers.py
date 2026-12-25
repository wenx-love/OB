"""第二阶段：仅使用临时文件、合成列表和本地自检替身。"""
import contextlib
from contextlib import closing, redirect_stdout
import importlib.util
import io
import json
import os
from pathlib import Path
import socket
import sqlite3
import sys
import tempfile
from types import ModuleType
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from collector_data import DataError, preview_directory, preview_file, rebuild_exports
from collector_data.__main__ import main as cli
from collector_data.diagnostics import inspect_saved_result
from collector_data.writers import EXPORT_NAMES, save_exports, save_json_result
from collector_data.writers.atomic import file_stamp
from collector_data.writers.jsonl_file import save_jsonl
from collector_data.writers.sqlite_file import save_sqlite


class WriterTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory(prefix='local-writers-')
        self.addCleanup(temp.cleanup)
        self.folder = Path(temp.name) / '数据 样本'
        self.folder.mkdir()
        self.primary = self.folder / 'result.json'
        self.paths = {k: self.folder / name for k, name in EXPORT_NAMES.items()}
        self.rows = [{'id': '01', 'title': '<b>公告</b> &amp; 日期', 'note': '两行\n备注',
                      'a.b': '普通列', 'a': {'b': '嵌套列'}, 'tags': ['甲', '乙']},
                     {'id': '02', 'title': '公告二', 'note': None, 'late': True}]
        self.primary.write_text(json.dumps({'rows': self.rows, 'completed': False, 'totalCount': 9},
                                           ensure_ascii=False), 'utf-8-sig')
        for owner, attr in [(socket, 'getaddrinfo'), (socket.socket, 'connect')]:
            guard = patch.object(owner, attr, side_effect=AssertionError('不应联网'))
            mock = guard.start()
            self.addCleanup(guard.stop)
            self.addCleanup(mock.assert_not_called)

    def test_rebuild_all_round_trip_and_selective_repair(self):
        original = self.primary.read_bytes()
        report = rebuild_exports(self.folder, ['jsonl', 'csv', 'sqlite', 'csv'])
        self.assertEqual(report.saved, ('result.jsonl', 'result.csv', 'result.db'))
        self.assertFalse(report.failures)
        self.assertEqual(self.primary.read_bytes(), original)
        view = preview_directory(self.folder)
        self.assertEqual(view.quality.count_check, 'pending')
        self.assertEqual([d.code for d in view.quality.diagnostics[:3]],
                         ['export_match', 'export_csv_match', 'export_match'])
        with closing(sqlite3.connect(self.paths['sqlite'])) as db:
            title, record = db.execute('SELECT title,data FROM records WHERE id=1').fetchone()
        self.assertEqual(title, '公告 & 日期')
        self.assertEqual(json.loads(record), self.rows[0])
        stable = [self.primary, self.paths['jsonl'], self.paths['sqlite']]
        stamps = [file_stamp(p) for p in stable]
        self.paths['csv'].write_text('旧内容', 'utf-8')
        with patch.object(sys, 'argv', ['preview', '--rebuild', 'csv', '--keep-html', str(self.folder)]), \
                redirect_stdout(io.StringIO()) as log:
            self.assertEqual(cli(), 0)
        self.assertIn('result.csv', log.getvalue())
        self.assertNotIn('公告', log.getvalue())
        self.assertIn('<b>公告</b>', self.paths['csv'].read_text('utf-8-sig'))
        self.assertEqual(stamps, [file_stamp(p) for p in stable])

    def test_rebuild_uses_complete_data_beyond_preview(self):
        rows = [{'id': i, 'title': '标题' * 120, 'meta': {'n': i}} for i in range(12)]
        save_json_result(self.primary, rows)
        self.assertEqual(len(preview_file(self.primary).rows), 5)
        report = rebuild_exports(self.folder, 'jsonl')
        self.assertEqual(report.rows, 12)
        self.assertEqual([json.loads(s) for s in self.paths['jsonl'].read_text('utf-8').splitlines()], rows)
        self.assertFalse(self.paths['csv'].exists())

    def test_csv_locked_others_finish_and_retry_only_csv(self):
        target = self.paths['csv']
        target.write_bytes(b'original')
        prior = self.primary.read_bytes()
        foreign = self.folder / 'result.csv.tmp'
        foreign.write_bytes(b'foreign')
        real_replace = Path.replace

        def locked(tmp, dest):
            if dest == target:
                raise PermissionError('internal-details')
            return real_replace(tmp, dest)

        with patch.object(Path, 'replace', locked):
            report = rebuild_exports(self.folder, ('csv', 'jsonl', 'sqlite'))
        self.assertEqual(report.saved, ('result.jsonl', 'result.db'))
        self.assertEqual(len(report.failures), 1)
        self.assertIn('Excel', report.failures[0].message)
        self.assertNotIn('internal-details', repr(report))
        self.assertEqual(target.read_bytes(), b'original')
        self.assertEqual(foreign.read_bytes(), b'foreign')
        self.assertEqual(self.primary.read_bytes(), prior)
        self.assertFalse(list(self.folder.glob('.*.tmp*')))
        self.assertFalse(rebuild_exports(self.folder, 'csv').failures)
        self.assertEqual(preview_file(target).row_count, 2)

    @unittest.skipUnless(os.name == 'nt', 'Windows 文件占用验证')
    def test_windows_open_file_preserves_old_csv(self):
        path = self.paths['csv']
        path.write_bytes(b'old-data')
        with path.open('rb') as holder:
            report = rebuild_exports(self.folder, 'csv')
            self.assertEqual(len(report.failures), 1)
            self.assertEqual(holder.read(), b'old-data')
        self.assertEqual(path.read_bytes(), b'old-data')
        self.assertFalse(rebuild_exports(self.folder, 'csv').failures)

    def test_invalid_or_empty_input_never_overwrites_exports(self):
        target = self.paths['jsonl']
        target.write_bytes(b'old')
        for bad in ('[]', '{"rows":[]}', '{', '{"rows":[1]}', '{"data":[{"id":1}]}',
                    '{"rows":[{"amount":1e999}]}', '{"error":"bad","rows":[{}]}'):
            with self.subTest(bad=bad):
                self.primary.write_text(bad, 'utf-8')
                with self.assertRaises(DataError):
                    rebuild_exports(self.folder, 'jsonl')
                self.assertEqual(target.read_bytes(), b'old')
        for invalid in ([], ['json'], ['../result.json'], ['csv', 'unknown']):
            with self.assertRaises(DataError):
                rebuild_exports(self.folder, invalid)
        self.assertFalse(self.paths['csv'].exists())

    def test_detect_change_before_and_during_rebuild(self):
        old = file_stamp(self.primary)
        self.primary.write_text('[{"id":42}]', 'utf-8')
        with self.assertRaises(DataError) as caught:
            rebuild_exports(self.folder, 'csv', expected_source=old)
        self.assertEqual(caught.exception.code, 'changing_file')
        from collector_data.storage import read_bytes
        calls = []

        def read(path):
            calls.append(path)
            if len(calls) == 2:
                self.primary.write_text('[{"id":99}]', 'utf-8')
            return read_bytes(path)

        with patch('collector_data.rebuild.read_bytes', side_effect=read):
            report = rebuild_exports(self.folder, 'csv')
        self.assertFalse(report.saved)
        self.assertEqual(report.failures[0].code, 'save_failed')
        self.assertFalse(self.paths['csv'].exists())
        self.assertFalse(list(self.folder.glob('.*.tmp*')))

    def test_database_with_journal_left_alone(self):
        db = self.paths['sqlite']
        db.write_bytes(b'old database')
        journal = db.with_name('result.db-wal')
        journal.write_bytes(b'in use')
        report = rebuild_exports(self.folder, ['sqlite', 'jsonl'])
        self.assertEqual(report.saved, ('result.jsonl',))
        self.assertEqual(db.read_bytes(), b'old database')
        self.assertEqual(journal.read_bytes(), b'in use')

    def test_partial_appends_roll_back(self):
        for fmt, writer in [('jsonl', save_jsonl), ('sqlite', save_sqlite)]:
            with self.subTest(fmt=fmt):
                path = self.paths[fmt]
                writer(path, self.rows)
                with self.assertRaises((ValueError, TypeError)):
                    writer(path, [{'id': 3}, {'field': object()}], append=True)
                self.assertEqual(preview_file(path).row_count, 2)

    def test_csv_schema_change_only_replaces_csv_and_recovers_missing_file(self):
        columns, replaced = [], []
        self.assertFalse(save_exports(self.paths, self.rows[:1], columns=columns))
        self.assertFalse(save_exports(self.paths, self.rows, columns=columns, new_rows=self.rows[1:],
                                      before_replace=replaced.append))
        self.assertEqual(replaced, [self.paths['csv']])
        self.assertIn('late', columns)
        replaced.clear()
        self.paths['jsonl'].unlink()
        extra = [{'id': 3, 'title': '第三条'}]
        self.assertFalse(save_exports(self.paths, self.rows + extra, columns=columns, new_rows=extra,
                                      before_replace=replaced.append))
        self.assertEqual(replaced, [self.paths['jsonl']])
        self.assertTrue(all(preview_file(p).row_count == 3 for p in self.paths.values()))

    def test_primary_write_failure_keeps_existing_file(self):
        before = self.primary.read_bytes()
        with self.assertRaises(TypeError):
            save_json_result(self.primary, {'rows': [object()]})
        self.assertEqual(before, self.primary.read_bytes())
        self.assertEqual(list(self.folder.iterdir()), [self.primary])

    def test_selftest_and_preview_report_same_findings(self):
        self.primary.write_bytes((ROOT / 'tests/fixtures/local/results.json').read_bytes())
        result = inspect_saved_result(self.primary)
        quality = preview_file(self.primary).quality
        self.assertEqual(result['dataCode'], 'duplicate')
        self.assertEqual(result['duplicates'], quality.duplicates)
        self.assertEqual([d['code'] for d in result['diagnostics']], [d.code for d in quality.diagnostics])
        self.assertNotIn('春季图书', repr(result))


class LocalIntegrationTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory(prefix='local-output-')
        self.addCleanup(temp.cleanup)
        self.project = Path(temp.name)
        self.code = self.project / '运行代码'
        self.code.mkdir()
        for owner, attr in [(socket, 'getaddrinfo'), (socket.socket, 'connect')]:
            guard = patch.object(owner, attr, side_effect=AssertionError('禁止联网'))
            mock = guard.start()
            self.addCleanup(guard.stop)
            self.addCleanup(mock.assert_not_called)
        import 生成采集器 as generator
        self.g = generator

    def test_offline_selftest_missing_empty_malformed_and_locked(self):
        formal = self.project / '响应数据'
        formal.mkdir()
        (formal / 'result.json').write_bytes(b'formal-data')
        for text, log, rc, code in [('{', '', 0, 'invalid_json'), ('{"rows":[]}', '', 0, 'empty_list'),
                                    ('{}', '', 0, 'no_list'), ('{"rows":[{"id":1}]}', '写 CSV 失败：测试', 6, 'save_failed'),
                                    (None, '列表结构有效，包含 0 条记录。', 5, 'empty_list'), (None, '', 5, 'no_list')]:
            with self.subTest(code=code):
                body = ('START_PAGE = 1\nPAGING = {}\n'
                        'def main():\n'
                        f'    print({log!r})\n'
                        '    (OUTPUT_DIR / "page-1.html").write_text("x" * 300)\n')
                if text is not None:
                    body += f'    OUTPUT_FILE.write_text({text!r}, encoding="utf-8")\n'
                body += f'    return {rc}\n'
                (self.code / '翻页获取数据.py').write_text(body, encoding='utf-8')
                with patch.object(self.g.time, 'sleep') as wait:
                    result = self.g.selftest_with_variants(self.project)
                self.assertFalse(result['ok'])
                self.assertEqual(result['dataCode'], code)
                self.assertEqual(result['tried'], [])
                wait.assert_not_called()
                self.assertEqual((formal / 'result.json').read_bytes(), b'formal-data')

    def test_offline_selftest_checks_saved_page_ledger_and_exports(self):
        # 模拟新生成项目保存的分页进度；不依赖真实网站或桌面样本。
        template = '''# -*- coding: utf-8 -*-
import json
from pathlib import Path
START_PAGE = 1
END_PAGE = 0
MAX_PAGES = 200
PAGING = {"page": ["page"]}
SELFTEST_MODE = False
DATA_FAILURE = None
OUTPUT_FORMATS = %r
DEDUPE_KEY = ""
OUTPUT_DIR = Path(__file__).resolve().parent.parent / "响应数据"
OUTPUT_FILE = OUTPUT_DIR / "result.json"
OUTPUT_JSONL = OUTPUT_DIR / "result.jsonl"
def main():
    OUTPUT_DIR.mkdir(parents=True, exist_ok=True)
    OUTPUT_FILE.write_text(%r, encoding="utf-8")
    return %d
'''
        base = {'startPage': 1, 'endPage': 2, 'totalCount': 2, 'completed': True,
                'runStatus': 'source_end', 'stopReason': 'record_count', 'hasMore': False}
        cases = [
            ('valid two pages', [{'id': 1}, {'id': 2}], [1, 1], ['json'], True, 'records', '已逐页核对 2 页'),
            ('duplicate second page', [{'id': 1}, {'id': 1}], [1, 1], ['json'], False, 'repeated_pages', '第 2 页'),
            ('missing enabled export', [{'id': 1}, {'id': 2}], [1, 1], ['json', 'jsonl'], False, 'export_missing', 'result.jsonl'),
            ('bad page ledger', [{'id': 1}, {'id': 2}], [2, 2], ['json'], False, 'invalid_progress', '进度'),
            ('incomplete result', [{'id': 1}], [1], ['json'], False, 'unfinished', '未完成'),
        ]
        for label, rows, counts, formats, expected_ok, code, text in cases:
            with self.subTest(label=label):
                incomplete = label == 'incomplete result'
                result = dict(base, rows=rows, pageCounts=counts, savedCount=len(rows),
                              completed=not incomplete,
                              runStatus='in_progress' if incomplete else 'source_end',
                              stopReason='' if incomplete else 'record_count',
                              hasMore=True if incomplete else False,
                              endPage=1 if incomplete else 2)
                (self.code / '翻页获取数据.py').write_text(
                    template % (formats, json.dumps(result, ensure_ascii=True), 0), encoding='utf-8')
                with patch.dict(sys.modules, {'iv8': ModuleType('iv8')}):
                    st = self.g.selftest_with_variants(self.project)
                self.assertEqual(st.get('ok'), expected_ok, st)
                self.assertEqual(st.get('dataCode'), code, st)
                self.assertIn(text, str(st.get('detail')), st)
                self.assertEqual(st.get('tried') or [], [], st)
        # 运行时发现重复页：退出码 7 + DATA_FAILURE 要原样转成确定性的自检失败。
        script = self.code / '翻页获取数据.py'
        script.write_text('START_PAGE = 1\nPAGING = {}\ndef main():\n    global DATA_FAILURE\n'
                          '    DATA_FAILURE = {"dataCode": "repeated_pages", "detail": "第 2 页重复"}\n'
                          '    return 7\n', encoding='utf-8')
        st = self.g.selftest_with_variants(self.project)
        self.assertFalse(st['ok'])
        self.assertEqual(st['dataCode'], 'repeated_pages')
        self.assertIn('第 2 页重复', st['detail'])

    def test_site_page_limit_raises_safety_cap_and_respects_explicit_end(self):
        info = dict(files=[], userAgent='', apiUrl='https://example.invalid/', apiMatch='/', apiPath='/',
                    challengeUrl='', pageUrl='', oName='', pName='', enableName='', hasRuishu=False,
                    bodyTemplate={'page': 1}, bodyFields=['page'],
                    paging={'page': ['page'], 'size': None, 'search': None, 'mode': 'index', 'zeroBased': False})
        self.g.generate(self.project, self.project, info=info)
        self.assertTrue(self.g.set_project_pages(self.project, 1, 250))
        cfg = json.loads((self.code / 'config.json').read_text('utf-8'))
        self.assertEqual((cfg['endPage'], cfg['maxPages']), (250, 250), cfg)
        script = (self.code / '翻页获取数据.py').read_text('utf-8')
        self.assertIn('MAX_PAGES = 250', script)
        with patch.dict(sys.modules, {'iv8': ModuleType('iv8')}), \
                patch.object(sys, 'path', [str(self.code)] + sys.path):
            sys.modules.pop('common', None)
            spec = importlib.util.spec_from_file_location('local_cap_test', self.code / '翻页获取数据.py')
            mod = importlib.util.module_from_spec(spec)
            with redirect_stdout(io.StringIO()):
                spec.loader.exec_module(mod)
                mod.START_PAGE = 1; mod.END_PAGE = 4; mod.MAX_PAGES = 2; mod.RESUME = False
                mod.PAGE_DELAY = 0; mod._ACTIVE_PAGE_DELAY = 0
                mod.OUTPUT_FORMATS = ['json']
                mod.prepare_round = lambda: contextlib.nullcontext(
                    {'ctx': None, 'session': object(), 'href': 'https://example.invalid/', 'defaults': {},
                     'data2': {'html': ''}})
                mod._needs_captcha = lambda resp: False
                calls = []

                def fetch(session, ctx, body, referer=None, **kw):
                    n = body['page']; calls.append(n)
                    class Resp:
                        status_code = 200
                        headers = {'content-type': 'application/json'}
                        text = json.dumps({'data': [{'id': n}], 'totalCount': 4, 'hasNext': n < 4})
                        def json(self):
                            return json.loads(self.text)
                    return Resp()
                mod.fetch_page_with_retry = fetch
                self.assertEqual(mod.main(), 0)
        self.assertEqual(calls, [1, 2, 3, 4], calls)
        saved = json.loads((self.code.parent / '响应数据' / 'result.json').read_text('utf-8'))
        self.assertEqual((saved['endPage'], saved['runStatus'], len(saved['rows'])), (4, 'source_end', 4), saved)

    def test_standalone_writer_after_incremental_failure(self):
        # 只生成本地文件和调用存储函数，所有输入均为固定的合成数据。
        info = dict(files=[], userAgent='', apiUrl='https://example.invalid/', apiMatch='/',
                    apiPath='/', challengeUrl='', pageUrl='', oName='', pName='', enableName='',
                    hasRuishu=False, bodyTemplate={}, bodyFields=[], paging={})
        self.g.generate(self.project, self.project, info=info)
        script = self.code / '翻页获取数据.py'
        self.assertNotIn('from collector_data', script.read_text('utf-8'))
        with patch.dict(sys.modules, {'iv8': ModuleType('iv8')}), patch.object(sys, 'path', [str(self.code)] + sys.path):
            sys.modules.pop('common', None)
            spec = importlib.util.spec_from_file_location('local_writer_test', script)
            mod = importlib.util.module_from_spec(spec)
            with redirect_stdout(io.StringIO()):
                spec.loader.exec_module(mod)
                rows = [{'id': 1}]
                self.assertFalse(mod.write_result(rows, 3, 1, new_rows=rows, reset_derived=True))
                rows = rows + [{'id': 2}]
                real_append = mod.append_bytes

                def fail_csv(path, blocks):
                    if path == mod.CSV_FILE:
                        raise PermissionError
                    return real_append(path, blocks)

                with patch.object(mod, 'append_bytes', fail_csv):
                    errors = mod.write_result(rows, 3, 2, new_rows=rows[-1:])
                self.assertEqual(len(errors), 1)
                self.assertIn('CSV', errors[0])
                self.assertEqual(preview_file(mod.OUTPUT_FILE).row_count, 2)
                rows = rows + [{'id': 3}]
                self.assertFalse(mod.write_result(rows, 3, 3, completed=True, new_rows=rows[-1:]))
                view = preview_directory(mod.OUTPUT_DIR)
                self.assertEqual(view.quality.count_check, 'equal')
                self.assertFalse([d for d in view.quality.diagnostics if d.level == 'warning'])


if __name__ == '__main__':
    unittest.main(verbosity=2)
