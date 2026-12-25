"""离线回归：只核对本地记录、进度和写入组件，不加载桌面案例。"""
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from collector_data.components import writer_source
from collector_data import html_engine
from collector_data.diagnostics import inspect_raw_pages, inspect_saved_result
from collector_data.writers import EXPORT_NAMES, save_json_result
from collector_data.writers.atomic import OutputConflict, file_stamp
from collector_data.writers.json_file import backup_checkpoint, load_checkpoint
from collector_data.writers.progress import PageProgress, checkpoint_prefix, valid_progress
from collector_data.writers.store import ResultStore


class LocalIntegrityTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory(prefix='local-integrity-')
        self.addCleanup(temp.cleanup)
        self.folder = Path(temp.name)
        self.primary = self.folder / 'result.json'
        self.exports = {key: self.folder / name for key, name in EXPORT_NAMES.items()}

    def test_overlap_is_not_an_empty_page(self):
        rows = [{'id': n} for n in (1, 2, 2, 3)]
        for sample in (False, True):
            with self.subTest(sample=sample):
                progress = PageProgress(1, 2, 8, sample=sample)
                self.assertTrue(progress.accept(1, rows[:2], total=4, more=True))
                self.assertTrue(progress.accept(2, rows[2:], total=4, more=False, terminal='last_page'))
                self.assertEqual(progress.status, 'source_end')
                save_json_result(self.primary, dict(progress.metadata(), rows=rows, totalCount=4, startPage=1, endPage=2))
                report = inspect_saved_result(self.primary, expected_range=(1, 2), require_progress=True)
                self.assertTrue(report['ok'], report)
                self.assertEqual(report['duplicates'], 1)
                self.assertEqual(progress.warnings, [{'code': 'partial_overlap', 'page': 2, 'count': 1}])

    def test_equal_total_cannot_hide_reordered_page_with_changed_labels(self):
        rows = [{'id': key, 'label': str(index)} for index, key in enumerate((1, 2, 2, 1))]
        progress = PageProgress(1, 2, 4, sample=True)
        self.assertTrue(progress.accept(1, rows[:2], total=4))
        self.assertFalse(progress.accept(2, rows[2:], total=4))
        self.assertEqual((progress.reason, progress.last, progress.saved), ('repeated_pages', 1, 2))
        # 即使文件自称已完成，也应从两页实际内容重算。
        save_json_result(self.primary, dict(rows=rows, totalCount=4, startPage=1, endPage=2, pageCounts=[2, 2],
                                            runStatus='source_end', stopReason='last_page', completed=True, savedCount=4))
        report = inspect_saved_result(self.primary, require_progress=True)
        self.assertFalse(report['ok'])
        self.assertEqual(report['dataCode'], 'repeated_pages')

    def test_middle_duplicate_and_later_record_survive_restart(self):
        store = ResultStore()
        progress = PageProgress(1, 3, 8, key_path='id')
        rows = []
        for page, batch in enumerate(([{'id': 1}], [], [{'id': 3}]), 1):
            self.assertTrue(progress.accept(page, batch, total=None, more=True))
            rows.extend(batch)
            meta = dict(progress.metadata(), startPage=1, endPage=page)
            _, errors = store.commit(self.primary, self.exports, rows, meta, self.exports, True, new_rows=batch)
            self.assertEqual(errors, [])
            if page == 2:
                progress = PageProgress(1, 3, 8, key_path='id')
                self.assertTrue(progress.restore(load_checkpoint(self.primary)))
        saved = load_checkpoint(self.primary)
        self.assertEqual(saved['pageCounts'], [1, 0, 1])
        self.assertEqual(saved['rows'], [{'id': 1}, {'id': 3}])
        self.assertFalse(saved['completed'])
        self.assertEqual(saved['stopReason'], 'repeated_pages')
        report = inspect_saved_result(self.primary, formats=self.exports)
        self.assertEqual(sum(d['code'] in ('export_match', 'export_csv_match') for d in report['diagnostics']), 3)

    def test_prefix_keeps_only_verified_warnings_and_no_stale_offsets(self):
        original = dict(startPage=1, endPage=2, pageCounts=[2, 0, 1], savedCount=3, rows=[{'id': 1}, {'id': 2}],
                        nextCursor='old', pageUrl='old', nextPageUrl='old',
                        pageWarnings=[{'code': 'repeated_pages', 'page': 2}, {'code': 'total_changed', 'page': 3}])
        prefix = checkpoint_prefix(original)
        self.assertTrue(valid_progress(prefix, 2))
        self.assertEqual(prefix['pageWarnings'], original['pageWarnings'][:1])
        self.assertFalse({'nextCursor', 'pageUrl', 'nextPageUrl'} & prefix.keys())
        self.assertIsNone(checkpoint_prefix(dict(original, rows=original['rows'][:1])))
        for bad in (None, [{}], [False], [{'code': 'repeated_pages', 'page': True}], []):
            with self.subTest(bad=bad):
                self.assertIsNone(checkpoint_prefix(dict(original, pageWarnings=bad)))

    def test_unreadable_progress_is_preserved_byte_for_byte(self):
        raw = b'{"rows":[{"id":1}],"rows":[]}'
        self.primary.write_bytes(raw)
        stamp = file_stamp(self.primary)
        with self.assertRaises(ValueError):
            load_checkpoint(self.primary)
        backup = backup_checkpoint(self.primary, stamp)
        self.assertEqual(self.primary.read_bytes(), raw)
        save_json_result(self.primary, {'rows': [{'id': 2}]})
        with self.assertRaises(OutputConflict):
            backup_checkpoint(self.primary, stamp)
        self.assertEqual(backup.read_bytes(), raw)

    def test_raw_fallback_compares_visible_content(self):
        for page in (1, 2):
            (self.folder / f'page-{page}.html').write_text(f'<script>n={page}</script>' + '样本正文' * 80, 'utf-8')
        self.assertEqual(inspect_raw_pages(self.folder, 1, 2)['dataCode'], 'repeated_pages')
        (self.folder / 'page-2.html').write_text('另一页正文' * 80, 'utf-8')
        report = inspect_raw_pages(self.folder, 1, 2)
        self.assertTrue(report['ok'])
        self.assertIn('未核验记录条数', report['detail'])
        (self.folder / 'page-1.html').write_text('<script>$_ts={}</script>' + '样本正文' * 80, 'utf-8')
        self.assertEqual(inspect_raw_pages(self.folder, 1, 2, legacy_pair=True)['dataCode'], 'no_list')

    def test_html_list_skips_nav_and_reads_onclick_paging(self):
        nav = ''.join(f'<li class="myflex"><a href="javascript:;" onclick="goPage(false,\'部门{i}\')">部门{i}(0)</a></li>'
                      for i in range(1, 4))
        rows = ''.join(
            f'<li class="myflex" onclick="window.open(\'/gkml/detail/{i}.shtml\',\'_blank\')">'
            f'<div class="cont">机构名称{i}</div><div class="unit">单位{i}</div>'
            f'<div class="date">2026-01-0{i}</div></li>' for i in range(1, 4))
        html = ('<html><body><div class="nav"><ul class="navContent">' + nav + '</ul></div>'
                '<div class="main_r"><ul class="list ">' + rows + '</ul></div>'
                '<script>$("#page").paging({ total: 30, numberPage: 10, activePage: 2 }, '
                'function (msg) { window.open(\'/gkml/jgjj/detail-list/column-index-\' + msg + '
                '\'.shtml?page=\' + msg, \'_self\') });</script></body></html>')
        spec = html_engine.infer_html_list_spec(html)
        self.assertIsNotNone(spec)
        self.assertEqual(spec['container'], {'tag': 'li', 'classes': ['myflex']})
        self.assertEqual(spec['title'], {'tag': 'div', 'classes': ['cont']})
        extracted = html_engine.extract_html_rows(html, spec, 'https://example.test/list?page=2')
        self.assertEqual(len(extracted), 3)
        self.assertEqual(extracted[0], {'title': '机构名称1', 'url': 'https://example.test/gkml/detail/1.shtml',
                                        'date': '2026-01-01', 'source': '', 'category': '', 'summary': ''})
        self.assertEqual(html_engine.html_pagination_pages(html), 3)
        self.assertEqual(html_engine.html_total_count(html), 30)

    def test_page_count_cap_finishes_with_warning_instead_of_conflict(self):
        progress = PageProgress(1, 12, 100)
        for page in range(1, 4):
            self.assertTrue(progress.accept(page, [{'id': page}], total=120, pages=3))
        saved = dict(progress.metadata(), rows=[{'id': 1}, {'id': 2}, {'id': 3}], totalCount=120,
                     startPage=1, endPage=3, pageSize=1)
        self.assertEqual((saved['runStatus'], saved['stopReason'], saved['completed']),
                         ('source_end', 'page_count', True), saved)
        self.assertEqual(saved['pageWarnings'], [{'code': 'total_limited', 'page': 3,
                                                   'expected': 120, 'actual': 3}])
        self.assertTrue(valid_progress(saved, 3))
        save_json_result(self.primary, saved)
        report = inspect_saved_result(self.primary, require_progress=True)
        self.assertTrue(report['ok'], report)
        self.assertNotIn('count_short', [d['code'] for d in report['diagnostics']])
        self.assertEqual(report['dataCode'], 'inconsistent')

    def test_js_create_page_html_pagination(self):
        html = '<html><ul class="pagination"><script>createPageHTML(100, 1, "index", "html");</script></ul></html>'
        base = 'https://example.test/policy/index_1.html'
        self.assertEqual(html_engine.html_pagination_pages(html), 100)
        self.assertEqual(html_engine.html_pagination_pages(html, base), 100)
        links = html_engine.html_pagination_links(html, base)
        self.assertEqual(links, {'first': 'https://example.test/policy/index.html',
                                 'next': 'https://example.test/policy/index_2.html'})
        last = '<html><script>createPageHTML(100, 99, "index", "html");</script></html>'
        base_last = 'https://example.test/policy/index_99.html'
        self.assertEqual(html_engine.html_pagination_links(last, base_last)['next'], '')

    def test_default_port_normalization_and_static_pager_helpers(self):
        self.assertEqual(html_engine.html_normalize_url('https://example.test:443/news/1'),
                         'https://example.test/news/1')
        self.assertEqual(html_engine.html_normalize_url('http://example.test:80/list?page=2'),
                         'http://example.test/list?page=2')
        self.assertEqual(html_engine.html_normalize_url('https://example.test:8443/news/1'),
                         'https://example.test:8443/news/1')
        pager = ('<div class="paging"><a href="/list">1</a>'
                 '<a id="selectpage" class="transition active"><b>2</b></a>'
                 '<a href="/list?page=1">下一页</a></div>')
        self.assertEqual(html_engine.html_pagination_current(pager), 2)
        links = html_engine.html_pagination_links(pager, 'https://example.test/list?page=1')
        self.assertEqual(links['first'], 'https://example.test/list')
        item = ('<ul><li><a href="https://example.test:443/a/1">第一条新闻标题</a>'
                '<span>2026-01-01</span></li></ul>')
        rows = html_engine.extract_html_rows(item, {'container': {'tag': 'li', 'classes': []}},
                                               'https://example.test:443/list')
        self.assertEqual(rows[0]['url'], 'https://example.test/a/1')
        self.assertEqual(rows[0]['date'], '2026-01-01')

    def test_standalone_writer_round_trip(self):
        # 在不含仓库和 site-packages 的解释器里执行内嵌写入模块。
        script = self.folder / 'local_writer.py'
        script.write_text(writer_source() + '''
paths = {key: Path(name) for key, name in EXPORT_NAMES.items()}
rows = [{'id': 0, 'title': '首行'}, {'id': 2, 'title': '次行'}]
progress = PageProgress(1, 2, 2)
store = ResultStore()
for page, row in enumerate(rows, 1):
    if not progress.accept(page, [row], total=2, pages=2):
        raise RuntimeError(progress.reason)
    meta = dict(progress.metadata(), startPage=1, endPage=page, totalCount=2)
    state, errors = store.commit(Path('result.json'), paths, rows[:page], meta, paths, True, new_rows=[row])
    if errors:
        raise RuntimeError(errors)
''', encoding='utf-8')
        proc = subprocess.run([sys.executable, '-I', '-S', '-B', '-X', 'utf8', str(script)], cwd=self.folder,
                              capture_output=True, text=True, encoding='utf-8', timeout=20)
        self.assertEqual(proc.returncode, 0, proc.stderr)
        report = inspect_saved_result(self.primary, require_progress=True, formats=self.exports)
        self.assertTrue(report['ok'], report)
        self.assertEqual((report['pagesChecked'], report['countCheck']), (2, 'equal'))
        self.assertEqual(json.loads(self.primary.read_text('utf-8'))['pageCounts'], [1, 1])


if __name__ == '__main__':
    unittest.main(verbosity=2)
