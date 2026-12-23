"""仅测试临时文本文件及旧配置的保护；不加载生成的脚本。"""
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from project_files import ProjectError, SettingsSnapshot, write_text_atomic


class ProjectProtectionTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.folder = Path(temp.name)
        self.config = self.folder / 'config.json'
        self.document = self.folder / '原文件.txt'
        self.document.write_bytes(b'\xef\xbb\xbfline1\r\nline2\n')

    def contents(self):
        return {p.name: p.read_bytes() for p in self.folder.iterdir()}

    def test_old_config_is_read_only_until_saved(self):
        self.config.write_text('{"endPage":7,"custom":{"note":"保留"}}', 'utf-8-sig')
        before = self.contents()
        settings = SettingsSnapshot.load(self.config)
        self.assertEqual(self.contents(), before)
        settings.save({'endPage': 8})
        self.assertEqual(json.loads(self.config.read_bytes()),
                         {'schemaVersion': 2, 'endPage': 8, 'custom': {'note': '保留'}})

    def test_bad_config_is_rejected_before_writes(self):
        for raw in ('[', '[]', '{"schemaVersion":true}', '{"schemaVersion":3}', '{"endPage":-1}',
                    '{"pageSize":false}', '{"resume":0}', '{"cleanHtml":"false"}',
                    '{"outputFormats":["invalid"]}', '{"a":{"b":0,"b":1}}', '{"n":1e999}',
                    '{"n":NaN}', '{"opaque":"do-not-print", "invalid":}'):
            with self.subTest(raw=raw):
                self.config.write_text(raw, 'utf-8')
                before = self.contents()
                with self.assertRaises(ProjectError) as caught:
                    SettingsSnapshot.load(self.config).save({}, {self.document: '覆盖'})
                self.assertNotIn('do-not-print', str(caught.exception))
                self.assertEqual(self.contents(), before)

    def test_invalid_merged_range_does_not_modify_files(self):
        self.config.write_bytes(b'{"startPage":4,"endPage":0}')
        before = self.contents()
        with self.assertRaises(ProjectError):
            SettingsSnapshot.load(self.config).save({'endPage': 3}, {self.document: 'changed'})
        self.assertEqual(before, self.contents())

    def test_changed_config_wins_over_stale_snapshot(self):
        for initially_present in (False, True):
            with self.subTest(initially_present=initially_present):
                if initially_present:
                    self.config.write_bytes(b'{}')
                settings = SettingsSnapshot.load(self.config)
                self.config.write_bytes(b'{"endPage":9}')
                before = self.contents()
                with self.assertRaises(ProjectError):
                    settings.save({'endPage': 7}, {self.document: 'changed'})
                self.assertEqual(before, self.contents())

    def test_failed_replace_rolls_back_bytes_and_preserves_foreign_tmp(self):
        self.config.write_bytes(b'{"schemaVersion":1}')
        (self.folder / 'config.json.tmp').write_bytes(b'not mine')
        before = self.contents()
        replace = Path.replace

        def fail_one(path, target):
            if target == self.config:
                raise PermissionError('not public')
            return replace(path, target)

        with patch.object(Path, 'replace', fail_one), self.assertRaisesRegex(ProjectError, 'config.json'):
            SettingsSnapshot.load(self.config).save({}, {self.document: '覆盖', self.folder / 'new.txt': '新建'})
        self.assertEqual(self.contents(), before)

    def test_rollback_does_not_overwrite_another_edit(self):
        def competing_writer(path, text):
            if path == self.config:
                self.document.write_bytes(b'other edit')
                raise PermissionError
            write_text_atomic(path, text)

        with self.assertRaisesRegex(ProjectError, '未能恢复'):
            SettingsSnapshot.load(self.config).save({}, {self.document: 'new'}, writer=competing_writer)
        self.assertEqual(self.document.read_bytes(), b'other edit')
        self.assertFalse(self.config.exists())


if __name__ == '__main__':
    unittest.main(verbosity=2)
