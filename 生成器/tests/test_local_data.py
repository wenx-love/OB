"""不导入生成器，不需要浏览器、网络或桌面案例。"""
import contextlib
import io
from pathlib import Path
import socket
import sqlite3
import sys
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from collector_data import DataError, ParseResult, preview_directory, preview_file, summary_lines
from collector_data.__main__ import main as cli
from collector_data.parsers import PARSERS, ParserRegistry
from collector_data.preview import summarize
from collector_data.schema import Confidence
from collector_data.validation import check


FIXTURES = Path(__file__).resolve().parent / 'fixtures' / 'local'


class LocalDataTests(unittest.TestCase):
    def setUp(self):
        for owner, method in [(socket, 'getaddrinfo'), (socket.socket, 'connect')]:
            guard = patch.object(owner, method, side_effect=AssertionError('不应联网'))
            mock = guard.start()
            self.addCleanup(guard.stop)
            self.addCleanup(mock.assert_not_called)

    def assert_code(self, code, func, *args):
        with self.assertRaises(DataError) as caught:
            func(*args)
        self.assertEqual(caught.exception.code, code)

    def test_preview_uses_whole_file_for_checks_but_shows_five(self):
        path = FIXTURES / 'results.json'
        before = path.read_bytes()
        view = preview_file(path)
        self.assertEqual((view.row_count, len(view.rows), view.field_count), (6, 5, 4))
        self.assertIn('note', view.columns)
        self.assertEqual(view.rows[0][-1], '—')
        self.assertEqual(view.quality.count_check, 'equal')
        self.assertEqual(view.quality.duplicates, 1)
        issues = {item.code for item in view.quality.diagnostics}
        self.assertTrue({'duplicate', 'fields_vary'} <= issues)
        self.assertIn('推算 2 页', summary_lines(view)[0])
        self.assertNotIn('只在第六条出现', repr(view))
        self.assertEqual(path.read_bytes(), before)

    def test_empty_missing_invalid_and_ambiguous_are_distinct(self):
        view = summarize(PARSERS.parse('{"data":{"rows":[],"total":0}}', '.JSON'))
        self.assertEqual(view.row_count, 0)
        self.assertIn('empty_list', [x.code for x in view.quality.diagnostics])
        for text, code in [('', 'empty_file'), ('{}', 'no_list'), ('[1]', 'invalid_row'),
                           ('{"rows":[', 'invalid_json'), ('{"items":[],"rows":[]}', 'ambiguous_list'),
                           ('{"rows":[],"rows":[]}', 'duplicate_field'),
                           ('{"success":false,"rows":[]}', 'error_document')]:
            with self.subTest(code=code):
                self.assert_code(code, PARSERS.parse, text, '.json')

    def test_progress_and_declared_total_do_not_imply_completeness(self):
        for flag, start, end, count, issue in [(False, 1, 1, 'pending', 'unfinished'),
                                                 (True, 2, 2, 'different', 'partial'),
                                                 (True, 1, 2, 'different', 'count_short')]:
            with self.subTest(flag=flag, start=start):
                data = ParseResult('JSON', [{'id': 7}], '合成数据', completed=flag,
                                   start_page=start, end_page=end, total=4, page_size=2)
                quality = check(data)
                self.assertEqual(quality.count_check, count)
                self.assertIn(issue, [d.code for d in quality.diagnostics])
        invalid = PARSERS.parse('{"data":{"rows":[{"total":8}],"total":false}}', '.json')
        self.assertIsNone(invalid.total)
        self.assertEqual(check(invalid).count_check, 'unknown')
        self.assertEqual(invalid.diagnostics[0].code, 'invalid_metadata')

    def test_metadata_conflicts(self):
        data = PARSERS.parse('{"rows":[{}],"startPage":2,"endPage":1,"totalCount":"12",'
                             '"pageSize":10,"pageTotal":"3"}', '.json')
        self.assertEqual(data.total, 12)
        issues = {d.code for d in check(data).diagnostics}
        self.assertTrue({'pages_conflict', 'range_conflict'} <= issues)

    def test_duplicate_fallback_does_not_merge_empty_ids(self):
        data = ParseResult('JSON', [{'id': '', 'a': 1}, {'id': '', 'a': 2}, {'a': 1, 'id': ''}], '合成数据')
        report = check(data)
        self.assertIsNone(report.duplicate_key)
        self.assertEqual(report.duplicates, 1)
        self.assertEqual(len(data.rows), 3)

    def test_html_keeps_duplicate_rows_for_audit(self):
        view = preview_file(FIXTURES / 'list.html')
        self.assertEqual(view.confidence, Confidence.INFERRED)
        self.assertEqual((view.row_count, view.total, view.quality.duplicates), (4, 4, 1))
        self.assertIn('2026-02-03', view.rows[0])
        self.assert_code('no_list', PARSERS.parse, '<html><body>没有列表</body></html>', '.html')

    def test_xml_including_old_text_extension(self):
        path = FIXTURES / 'records.xml'
        view = preview_file(path)
        self.assertEqual((view.row_count, view.total, view.total_pages), (3, 9, 3))
        self.assertEqual(view.confidence, Confidence.INFERRED)
        self.assertIn('新书到馆公告', view.rows[0])
        self.assertEqual(summarize(PARSERS.parse(path.read_text('utf-8'), '.txt')), view)
        data = PARSERS.parse('<rows xmlns="urn:example"><row><id>1</id></row></rows>', '.xml')
        self.assertEqual(data.rows, [{'id': '1'}])
        self.assertEqual(PARSERS.parse('<recordset/>', '.xml').rows, [])
        self.assert_code('xml_dtd', PARSERS.parse, '<!DOCTYPE rows><rows/>', '.xml')
        self.assert_code('invalid_xml', PARSERS.parse, '<rows>', '.xml')

    def test_csv_and_jsonl_diagnostics(self):
        csv = preview_file(FIXTURES / 'list.csv')
        self.assertEqual(csv.row_count, 2)
        self.assertEqual(csv.rows[0], ('001', '室内,室外', '第一行 第二行'))
        self.assertEqual(preview_file(FIXTURES / 'rows.jsonl').row_count, 2)
        self.assert_code('invalid_header', PARSERS.parse, 'a,a\n1,2', '.csv')
        self.assert_code('invalid_row', PARSERS.parse, 'a,b\n1', '.csv')
        with self.assertRaisesRegex(DataError, '第 3 行'):
            PARSERS.parse('{}\n\n{', '.jsonl')

    def test_local_file_boundaries_and_encodings(self):
        view = preview_file(FIXTURES / 'notes.txt')
        self.assertEqual((view.row_count, view.confidence), (2, Confidence.UNKNOWN))
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / '中文.csv'
            self.assert_code('missing_file', preview_file, path)
            for encoding in ('utf-8-sig', 'gb18030', 'utf-16'):
                path.write_bytes('列名\n中文样本'.encode(encoding))
                self.assertEqual(preview_file(path).rows, (('中文样本',),))
            path.write_bytes(b'\x00\x01')
            self.assert_code('encoding', preview_file, path)
            with patch('collector_data.storage.MAX_BYTES', 1):
                self.assert_code('too_large', preview_file, path)
            for name in ('round.secret.json', 'CONFIG.JSON', 'status.headers.txt'):
                self.assert_code('private_file', preview_file, Path(tmp) / name)

    def test_display_only_redaction_and_column_limit(self):
        row = {'token': 'value-to-hide', 'url': 'https://user@example.invalid/a?v=value-to-hide',
               'extra': {'nested': 'value-to-hide'}, 'caption': '长' * 400}
        row.update({f'k{i}': i for i in range(30)})
        view = summarize(ParseResult('JSON', [row], '显式数组'))
        self.assertEqual((len(view.columns), view.field_count), (24, 34))
        self.assertNotIn('value-to-hide', repr(view))
        self.assertEqual(view.rows[0][1], 'https://example.invalid/a')
        self.assertEqual(len(view.rows[0][3]), 160)
        self.assertEqual(row['token'], 'value-to-hide')

    def test_cli_emits_summary_only_and_exit_code(self):
        for name, status in [('results.json', 0), ('absent.json', 2)]:
            buf = io.StringIO()
            with patch.object(sys, 'argv', ['preview', str(FIXTURES / name)]), \
                    contextlib.redirect_stdout(buf), contextlib.redirect_stderr(buf):
                self.assertEqual(cli(), status)
            self.assertNotIn('春季图书目录', buf.getvalue())
            self.assertIn('疑似重复' if not status else 'missing_file', buf.getvalue())

    def test_isolated_registry(self):
        registry = ParserRegistry()
        registry.register('.demo', lambda s: ParseResult('Demo', [{'item': s}], '测试'))
        self.assertEqual(registry.parse('A', '.DEMO').rows, [{'item': 'A'}])
        with self.assertRaises(ValueError):
            registry.register('.demo', lambda _: None)
        self.assert_code('unsupported', PARSERS.parse, 'A', '.demo')

    def test_sqlite_preview_uses_record_fields_not_export_row_number(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / 'result.db'
            with contextlib.closing(sqlite3.connect(path)) as db:
                db.execute('CREATE TABLE records(id INTEGER PRIMARY KEY, title TEXT, url TEXT, date TEXT, data TEXT)')
                db.executemany('INSERT INTO records(id, data) VALUES (?, ?)', [
                    (2, '{"id":"a","title":"修订公告"}'), (1, '{"id":"a","title":"原公告"}')])
                db.commit()
            before = path.read_bytes()
            view = preview_file(path)
            self.assertEqual(view.format, 'SQLite')
            self.assertEqual(view.row_count, 2)
            self.assertIn('原公告', view.rows[0])
            self.assertEqual(view.quality.duplicates, 1)
            self.assertEqual(list(path.parent.iterdir()), [path])
            self.assertEqual(path.read_bytes(), before)
            path.with_name('result.db-wal').write_bytes(b'in progress')
            self.assert_code('db_busy', preview_file, path)

    def test_sqlite_refuses_unexpected_data(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / 'sample.sqlite'
            with contextlib.closing(sqlite3.connect(path)) as db:
                db.execute("CREATE VIEW records AS SELECT 1 AS id, '{}' AS data")
            self.assert_code('db_schema', preview_file, path)
            with contextlib.closing(sqlite3.connect(path)) as db:
                db.execute('DROP VIEW records')
                db.execute('CREATE TABLE records(id INTEGER PRIMARY KEY, data TEXT)')
                db.execute("INSERT INTO records(data) VALUES ('not json')")
                db.commit()
            self.assert_code('invalid_row', preview_file, path)
            path.write_bytes(b'not a database')
            self.assert_code('invalid_database', preview_file, path)

    def test_old_text_output_with_pretty_json_and_explicit_failure(self):
        self.assertEqual(PARSERS.parse('[\n  {"title":"示例"}\n]', '.txt').format, 'JSON')
        self.assert_code('error_document', PARSERS.parse, '{"status":"error","rows":[]}', '.json')

    def test_directory_reports_equal_count_but_wrong_values_and_order(self):
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp)
            (folder / 'result.json').write_text('[{"id":"01","open":true},{"id":"02"}]', 'utf-8')
            (folder / 'result.jsonl').write_text('{"id":"01","open":1}\n{"id":"02"}\n', 'utf-8')
            (folder / 'result.csv').write_text('id,open\n02,\n01,True\n', 'utf-8')
            with contextlib.closing(sqlite3.connect(folder / 'result.db')) as db:
                db.execute('CREATE TABLE records(id INTEGER PRIMARY KEY, data TEXT)')
                db.executemany('INSERT INTO records(data) VALUES (?)', [('{"open":true,"id":"01"}',),
                                                                          ('{"id":"02"}',)])
                db.commit()
            before = {p.name: p.read_bytes() for p in folder.iterdir()}
            view = preview_directory(folder)
            self.assertEqual([d.code for d in view.quality.diagnostics[:3]],
                             ['export_content', 'export_identity', 'export_match'])
            self.assertEqual(before, {p.name: p.read_bytes() for p in folder.iterdir()})
            with patch.object(sys, 'argv', ['preview', '--directory', tmp]), contextlib.redirect_stdout(io.StringIO()):
                self.assertEqual(cli(), 1)

    def test_directory_distinguishes_missing_short_and_invalid_files(self):
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp)
            self.assert_code('missing_file', preview_directory, tmp)
            (folder / 'result.json').write_text('[{"title":"A"},{"title":"B"}]', 'utf-8')
            self.assertEqual(preview_directory(tmp).quality.diagnostics[0].code, 'no_exports')
            (folder / 'result.jsonl').write_text('{"title":"A"}', 'utf-8')
            (folder / 'result.csv').write_text('title\nA\nB\n', 'utf-8')
            (folder / 'result.db').write_bytes(b'broken')
            result = preview_directory(tmp)
            self.assertEqual([d.code for d in result.quality.diagnostics],
                             ['export_count', 'export_csv_match', 'export_read'])

    def test_directory_csv_same_ids_and_late_schema_change(self):
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp)
            (folder / 'result.json').write_text('[{"id":"01","title":"书单"},'
                                                '{"id":"02","title":"通知","note":"增补"}]', 'utf-8')
            for csv, issue in [('id,title,note\n01,书单,\n02,旧通知,增补\n', 'export_content'),
                               ('id,title\n01,书单\n02,通知\n', 'export_columns'),
                               ('id,title,note,old\n01,书单,,\n02,通知,增补,\n', 'export_columns'),
                               ('note,id,title\n,01,书单\n增补,02,通知\n', 'export_csv_match')]:
                with self.subTest(issue=issue):
                    (folder / 'result.csv').write_text(csv, 'utf-8')
                    result = preview_directory(folder).quality.diagnostics[0]
                    self.assertEqual(result.code, issue)
                    self.assertNotIn('旧通知', result.message)

    def test_csv_projection_rich_text_escaped_keys_and_arrays(self):
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp)
            (folder / 'result.json').write_text(
                '[{"a.b":"1","a":{"b":"<b>标题</b> &amp; 内容"},"tags":["甲", "乙"],"note":null}]', 'utf-8')
            for value in ('标题 & 内容', '<b>标题</b> &amp; 内容'):
                csv = 'a\\.b,a.b,tags,note\n1,' + value + ',"[""甲"", ""乙""]",\n'
                (folder / 'result.csv').write_text(csv, 'utf-8-sig')
                self.assertEqual(preview_directory(folder).quality.diagnostics[0].code, 'export_csv_match')

    def test_csv_different_cleaning_modes_across_rows(self):
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp)
            (folder / 'result.json').write_text('[{"title":"<b>A</b>"},{"title":"<b>B</b>"}]', 'utf-8')
            (folder / 'result.csv').write_text('title\nA\n<b>B</b>\n', 'utf-8')
            result = preview_directory(folder).quality.diagnostics[0]
            self.assertEqual(result.code, 'export_content')
            self.assertIn('第 2 条', result.message)

    def test_saved_check_is_not_taken_as_evidence(self):
        for suffix, expected in [('', False), (',"countCheck":"equal"', True),
                                 (',"countCheck":"different"', False)]:
            data = PARSERS.parse('{"rows":[{"id":1}],"totalCount":2,"completed":true' + suffix + '}', '.json')
            quality = check(data)
            self.assertEqual(quality.count_check, 'different')
            self.assertEqual(any(d.code == 'stale_check' for d in quality.diagnostics), expected)

    def test_changing_reference_does_not_produce_stale_report(self):
        with tempfile.TemporaryDirectory() as tmp:
            ref = Path(tmp) / 'result.json'
            ref.write_text('[]', 'utf-8')
            from collector_data.storage import read_bytes
            calls = []

            def read(path):
                if path == ref:
                    calls.append(path)
                    if len(calls) == 2:
                        return b'[{"id":1}]'
                return read_bytes(path)

            with patch('collector_data.preview.read_bytes', side_effect=read):
                self.assert_code('changing_file', preview_directory, tmp)


if __name__ == '__main__':
    unittest.main(verbosity=2)
