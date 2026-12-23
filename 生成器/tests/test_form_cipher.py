# -*- coding: utf-8 -*-
"""安全回归：仅用合成表单和临时项目，不访问网络或站点脚本。"""
import contextlib
import importlib.util
import io
import json
import socket
import ssl
import sys
import tempfile
import unittest
from pathlib import Path
from types import ModuleType, SimpleNamespace
from unittest.mock import Mock, patch
from urllib.parse import urlencode

import requests

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
import 生成采集器 as g


class SafetyTests(unittest.TestCase):
    def setUp(self):
        td = tempfile.TemporaryDirectory(prefix='generator-safety-')
        self.addCleanup(td.cleanup)
        self.root = Path(td.name)
        self.source = self.root / 'input'
        self.source.mkdir()
        self.out = self.root / 'out'
        self.code = self.out / '运行代码'
        # 即使被测代码吞掉异常，也要验证没有尝试联网。
        for owner, method in [(socket, 'getaddrinfo'), (socket.socket, 'connect'),
                              (requests.Session, 'send')]:
            guard = patch.object(owner, method, side_effect=AssertionError('禁止联网'))
            mock = guard.start()
            self.addCleanup(guard.stop)
            self.addCleanup(mock.assert_not_called)

    def export(self, fields, response=None, *, omit_sample=False):
        request = {'method': 'POST', 'type': 'XHR', 'host': 'example.invalid',
                   'path': '/items', 'contentType': 'application/x-www-form-urlencoded',
                   'bodyNames': list(fields), 'paramNames': [], 'headerNames': ['Content-Type']}
        meta = {'url': 'https://example.invalid/', 'clickedRequest': request}
        (self.source / 'round.json').write_text(json.dumps(meta), encoding='utf-8')
        if not omit_sample:
            sample = dict(request, status=200, body=urlencode(fields),
                          responseContentType='application/json', response=json.dumps(response))
            (self.source / 'round.secret.json').write_text(
                json.dumps({'observedSamples': [sample]}), encoding='utf-8')

    def test_encrypted_form_analysis_is_offline_and_omits_values(self):
        marker = 'ab' * 50
        self.export({'chipherData': marker, 'chipherKey': 'dc' * 35}, {'chipherData': 'fe' * 40})
        info = g.analyze_round(self.source)
        self.assertEqual(info['formCipher'].get('dataField'), 'chipherData')
        self.assertEqual(info['formCipher'].get('keyField'), 'chipherKey')
        self.assertFalse(info['bodyTemplate'])
        self.assertFalse(info['paging'].get('viaForm'))
        notices = ' '.join(g.preflight_lines(info))
        self.assertIn('表单加密', notices)
        self.assertNotIn(marker, notices)
        # 合成导出没有页面脚本 URL：不发网络请求，直接报缺少加解密配置；不写输出
        with self.assertRaises(g.UnsupportedFormError):
            g.generate(self.source, self.out, info=info)
        self.assertFalse(self.out.exists())
        self.code.mkdir(parents=True)
        previous = self.code / 'common.py'
        previous.write_bytes(b'# keep me')
        log = io.StringIO()
        with patch.object(g, 'cleanup_stale_selftests'), patch.object(g, 'selftest_with_variants') as st, contextlib.redirect_stdout(log):
            self.assertNotEqual(g._cli(['--gen', str(self.source), str(self.out)]), 0)
        st.assert_not_called()
        self.assertNotIn(marker, log.getvalue())
        self.assertEqual(previous.read_bytes(), b'# keep me')
        self.assertEqual(list(self.code.iterdir()), [previous])

    def test_encrypted_form_template_from_page_scripts(self):
        self.export({'chipherData': 'ab' * 50, 'chipherKey': 'cd' * 35}, {'chipherData': 'ef' * 40})
        meta = json.loads((self.source / 'round.json').read_text(encoding='utf-8'))
        core = ('var r={EMP_SID:g.lily.CONFIG_SESSION_ID,RANDOM_ID:g.lily.CONFIG_RANDOM_ID,'
                'responseFormat:"JSON",channel:g.lily.PC_pb_tranCenter,version:g.lily.stander_version};'
                'if(s.data){g.extend(s.data,r)}else{s.data=r}'
                'g.extend(g.lily,{CONFIG_SESSION_ID:"",CONFIG_RANDOM_ID:"",PC_pb_tranCenter:"1101",stander_version:"stanver"});')
        self.assertEqual(g._base_ajax_defaults_from_js(self.source, meta, [('core.js', core)]), {
            'EMP_SID': '', 'RANDOM_ID': '', 'responseFormat': 'JSON', 'channel': '1101', 'version': 'stanver'})
        mod = ("$('#list').table({url:'queryBankNoteMes.do',parameter:"
               "{\"currentBusinessCode\":\"00140000\",\"turnPageBeginPos\":\"0\",\"turnPageShowNum\":\"5\","
               "\"session_customerId\":cstNo,\"session_branchId\":addOrgan},loadDataAtInit:true});")
        tpl = g.body_template_from_js(self.source, meta, '/perbank/queryBankNoteMes.do', extra_sources=[('mod.js', mod)])
        self.assertEqual(tpl, {'currentBusinessCode': '00140000', 'turnPageBeginPos': '0',
                               'turnPageShowNum': '5', 'session_customerId': '', 'session_branchId': ''})
        urls = g._meta_script_urls({
            'url': 'https://example.invalid/',
            'stage2': {'dropped': [{'url': 'https://static.example.invalid/js/sm/smUtils.js?v=1'}]},
            'observedRequests': [{'host': 'static.example.invalid', 'path': '/js/sm/smUtils.js'}],
        })
        self.assertEqual(urls, ['https://static.example.invalid/js/sm/smUtils.js?v=1'])

    def test_prepare_rejection_omits_input_values(self):
        marker = 'cd' * 55
        self.export({'cipherData': marker, 'cipherKey': 'ac' * 32}, {'cipherData': marker})
        result_path = self.root / 'status.json'
        log_path = self.root / 'prepare.log'
        code = g._cli(['--prepare', str(self.source), str(self.out), '1', '0', str(result_path), str(log_path)])
        self.assertNotEqual(code, 0)
        result = json.loads(result_path.read_text('utf-8'))
        self.assertTrue(result.get('blocked'))
        self.assertFalse(result['ok'])
        self.assertNotIn('tb', result)
        self.assertNotIn(marker, result_path.read_text('utf-8') + log_path.read_text('utf-8'))
        self.assertFalse(self.out.exists())

    def test_missing_sample_does_not_trigger_form_fallback(self):
        self.export({'cipherData': '', 'cipherKey': ''}, omit_sample=True)
        (self.source / '200.html').write_text(
            '<form action="/other"><input name="page" value="1"></form>', encoding='utf-8')
        info = g.analyze_round(self.source)
        self.assertFalse(info['paging'].get('viaForm'))
        with self.assertRaises(g.UnsupportedFormError):
            g.generate(self.source, self.out, info=info)
        self.assertFalse(self.out.exists())

    def test_old_template_blocked_before_import_or_execution(self):
        self.code.mkdir(parents=True)
        script = self.code / '翻页获取数据.py'
        script.write_text('raise AssertionError("must never run")', encoding='utf-8')
        for signature in ['_CIPHER_STATE = {}', 'class _CompatSSLAdapter: pass']:
            with self.subTest(signature=signature):
                (self.code / 'common.py').write_text(signature, encoding='utf-8')
                with patch.object(importlib.util, 'spec_from_file_location') as loader, patch.object(g.time, 'sleep') as wait:
                    result = g.selftest_with_variants(self.out)
                self.assertFalse(result['ok'])
                self.assertTrue(result.get('blocked'))
                self.assertEqual(result['tried'], [])
                self.assertIn('重新生成', g.selftest_failure_tip(result))
                loader.assert_not_called()
                wait.assert_not_called()
                with patch('runpy.run_path') as run, contextlib.redirect_stdout(io.StringIO()):
                    self.assertNotEqual(g._cli(['--run', str(self.out)]), 0)
                run.assert_not_called()
                app = SimpleNamespace(_task=None, generated=self.out, view=Mock(runnable=True), log=Mock())
                with patch.object(g, 'ScriptTask') as launch:
                    g.App.on_run(app)
                launch.assert_not_called()
                app.view.set_runnable.assert_called_once_with(False)

    def ordinary_project(self):
        self.export({'page': '1', 'size': '2'}, {'rows': [{'id': 1}], 'totalCount': 1})
        info = g.analyze_round(self.source)
        self.assertFalse(info['formCipher'])
        g.generate(self.source, self.out, info=info)
        self.assertEqual(g._project_safety_error(self.code), '')

        def module(name, path):
            spec = importlib.util.spec_from_file_location(name, path)
            mod = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(mod)
            return mod

        with patch.dict(sys.modules, {'iv8': ModuleType('iv8')}):
            common = module('common', self.code / 'common.py')
            sys.modules['common'] = common
            collect = module('sample_collect', self.code / '翻页获取数据.py')
        return common, collect

    def test_saved_count_check_is_separate_from_range_completion(self):
        _, collect = self.ordinary_project()
        collect.OUTPUT_FORMATS = ['json']
        rows = [{'id': 1}, {'id': 2}]
        for completed, total, status in [(False, 2, 'pending'), (True, None, 'unknown'),
                                         (True, 4, 'different'), (True, 2, 'equal')]:
            with self.subTest(completed=completed, total=total):
                log = io.StringIO()
                with contextlib.redirect_stdout(log):
                    self.assertEqual(collect.write_result(rows, total, 1, completed=completed), [])
                saved = json.loads(collect.OUTPUT_FILE.read_text('utf-8'))
                self.assertIs(saved['completed'], completed)
                self.assertEqual(saved['countCheck'], status)
                self.assertEqual(saved['rows'], rows)
                if status == 'different':
                    self.assertIn('请核对范围', log.getvalue())
                if status == 'equal':
                    self.assertIn('未核验逐条完整性', log.getvalue())

    def test_tls_verifies_certificates_and_allows_legacy_server_handshake(self):
        common, _ = self.ordinary_project()
        with requests.Session() as session:
            default_adapter = session.get_adapter('https://example.invalid/')
            session.verify = False
            common.configure_session(session)
            self.assertIs(session.verify, True)
            adapter = session.get_adapter('https://example.invalid/')
            self.assertIsNot(adapter, default_adapter)
            self.assertIsInstance(adapter, common._LegacyServerConnectAdapter)
            ctx = adapter.poolmanager.connection_pool_kw.get('ssl_context')
            self.assertIsInstance(ctx, ssl.SSLContext)
            self.assertEqual(ctx.verify_mode, ssl.CERT_REQUIRED)
            self.assertTrue(ctx.check_hostname)
            self.assertTrue(ctx.options & getattr(ssl, 'OP_LEGACY_SERVER_CONNECT', 0x4))
            for reason in ['UNSAFE_LEGACY_RENEGOTIATION_DISABLED', 'CERTIFICATE_VERIFY_FAILED']:
                with self.subTest(reason=reason):
                    err = requests.exceptions.SSLError(reason + ' https://example.invalid/?secret=do-not-log')
                    with patch.object(session, 'request', side_effect=err) as send, patch.object(common.time, 'sleep') as wait:
                        with self.assertRaisesRegex(RuntimeError, 'TLS_POLICY_BLOCKED') as caught:
                            common.http_request(session, 'GET', 'https://example.invalid/')
                    self.assertEqual(send.call_count, 1)
                    wait.assert_not_called()
                    self.assertNotIn('do-not-log', str(caught.exception))
                    result = {'ok': False, 'detail': str(caught.exception)}
                    self.assertTrue(g._selftest_failure_is_final(result))
                    self.assertIn('TLS', g.selftest_failure_tip(result))


if __name__ == '__main__':
    unittest.main(verbosity=2)
