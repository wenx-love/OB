# -*- coding: utf-8 -*-
"""运行代码（collector_data/runtime）静态检查：生成出来的脚本没有未定义的名字、没有漏填的位置。不访问网络。"""
import builtins
import contextlib
import dis
import importlib.util
import io
import json
from pathlib import Path
import re
import sys
import tempfile
import unittest
from unittest.mock import patch

import requests

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
import 生成采集器 as g  # noqa: E402
from collector_data.runtime import picking  # noqa: E402


class PickingTests(unittest.TestCase):
    def test_rows_prefer_known_keys_even_inside_json_strings(self):
        payload = {"errors": [{"x": 1}] * 3, "extra": [{"a": 1}] * 3, "data": '{"list": [{"id": 1}]}'}
        self.assertEqual(picking.pick_rows(payload), [{"id": 1}])

    def test_totals_pages_and_next_flags(self):
        payload = {"count": 5, "data": {"totalCount": "1,200", "pageCount": 10, "totalPage": 7, "isLast": "false",
                                        "rows": [{"total": 9}]}}
        self.assertEqual(picking.pick_total_found(payload), 1200)
        self.assertEqual(picking.pick_total_pages(payload), 7)
        self.assertIs(picking.pick_has_next(payload), True)
        self.assertIsNone(picking.pick_total_found({"rows": [{"total": 9}]}))

    def test_cursor_and_protocol_errors(self):
        self.assertEqual(picking.pick_cursor_value({"cursor": "c", "data": {"nextCursor": "n"}}), "n")
        self.assertEqual(picking.pick_protocol_error({"errors": [{"message": "bad"}], "data": None}), "bad")
        self.assertEqual(picking.pick_protocol_error({"data": {"rows": []}}), "")


def _codes(code):
    yield code
    for const in code.co_consts:
        if hasattr(const, "co_code"):
            yield from _codes(const)


def undefined_names(source, filename):
    """引用了、模块级却没赋值或导入过的全局名字。这类错误只在走到那条分支时才抛 NameError。"""
    module = compile(source, filename, "exec")
    every = list(_codes(module))
    defined = set(dir(builtins)) | {"__file__", "__spec__", "__loader__", "__annotations__"}
    defined |= {i.argval for i in dis.get_instructions(module) if i.opname == "STORE_NAME"}
    defined |= {i.argval for c in every for i in dis.get_instructions(c) if i.opname == "STORE_GLOBAL"}
    missing = set()
    for code in every:
        own = {i.argval for i in dis.get_instructions(code) if i.opname == "STORE_NAME"}
        missing |= {i.argval for i in dis.get_instructions(code)
                    if i.opname in ("LOAD_GLOBAL", "LOAD_NAME") and i.argval not in defined | own}
    return missing


def generate_small_project(tmp):
    """用一份最小的导出件生成项目，返回项目目录。"""
    folder = Path(tmp) / "round"
    folder.mkdir()
    request = {"method": "POST", "type": "XHR", "host": "x.test", "path": "/api/list",
               "contentType": "application/json"}
    sample = {"method": "POST", "path": "/api/list", "body": '{"pageNo": 1, "pageSize": 10}',
              "response": '{"total": 30, "rows": [{"id": 1}]}'}
    (folder / "round.json").write_text(json.dumps(
        {"url": "https://x.test/list.html", "clickedRequest": request}), encoding="utf-8")
    (folder / "round.secret.json").write_text(json.dumps({"observedSamples": [sample]}), encoding="utf-8")
    out = Path(tmp) / "out"
    with contextlib.redirect_stdout(io.StringIO()):
        g.generate(folder, out)
    return out


class RuntimeTests(unittest.TestCase):
    def test_generated_scripts_have_no_undefined_names_or_blanks(self):
        with tempfile.TemporaryDirectory(prefix="local-runtime-") as tmp:
            out = generate_small_project(tmp)
            scripts = sorted((out / "运行代码").glob("*.py"))
            self.assertEqual([p.name for p in scripts], ["common.py", "翻页获取数据.py"])
            for path in scripts:
                source = path.read_text(encoding="utf-8")
                self.assertEqual(undefined_names(source, str(path)), set(), path.name)
                blanks = set(re.findall(r"__[A-Z][A-Z0-9_]*__", source)) - {"__CURSOR__"}
                self.assertEqual(blanks, set(), path.name)

    def test_check_catches_a_missing_import(self):
        broken = "import re\ndef f(url):\n    return url or API_MATCH\n"
        self.assertEqual(undefined_names(broken, "broken.py"), {"API_MATCH"})

    def test_generated_runtime_reports_failure_codes(self):
        with tempfile.TemporaryDirectory(prefix="local-codes-") as tmp:
            path = generate_small_project(tmp) / "运行代码" / "common.py"
            spec = importlib.util.spec_from_file_location("_generated_common", path)
            common = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(common)
            self.assertEqual(common.error_code(common.CollectError("xhr_not_captured", "x")), "xhr_not_captured")
            self.assertEqual(common.error_code(common.requests.exceptions.ReadTimeout()), "network")
            self.assertEqual(common.error_code(common.requests.exceptions.SSLError()), "tls")
            self.assertEqual(common.error_code(ValueError("x")), "")
            with self.assertRaises(common.CollectError) as caught:
                common.extract_rs_script("<html></html>", "https://x.test/")
            self.assertEqual(caught.exception.code, "no_challenge_script")


def reply(status, body, content_type="application/json"):
    response = requests.Response()
    response.status_code, response.encoding, response._content = status, "utf-8", body.encode("utf-8")
    response.headers["Content-Type"] = content_type
    return response


class SelftestEndToEndTests(unittest.TestCase):
    """生成出的项目接假服务器跑自检：状态从运行代码一路传到结果和提示。"""

    def selftest(self, api):
        calls = []

        def request(session, method, url, **kwargs):
            if not url.endswith("/api/list"):
                return reply(200, "<html><body>列表页</body></html>", "text/html")
            calls.append(method)
            return api(json.loads(kwargs["data"]))

        with tempfile.TemporaryDirectory(prefix="local-e2e-") as tmp:
            project = generate_small_project(tmp)
            with patch.object(requests.Session, "request", request), patch("time.sleep"):
                return g.selftest_with_variants(project), len(calls)

    def test_two_pages_pass_and_report_max_pages(self):
        def api(body):
            page = int(body["pageNo"])
            rows = [{"id": page * 100 + i, "title": f"第 {page} 页第 {i} 条"} for i in range(10)]
            return reply(200, json.dumps({"total": 30, "rows": rows}))

        st, calls = self.selftest(api)
        self.assertEqual((st["ok"], st.get("maxPages"), st.get("structured"), calls), (True, 3, True, 2), st)

    def test_http_400_stops_at_once(self):
        st, calls = self.selftest(lambda body: reply(400, "bad"))
        self.assertEqual((st["ok"], st.get("httpStatus"), st.get("tried"), calls), (False, 400, [], 1), st)
        self.assertIn("HTTP 400", g.selftest_failure_tip(st))

    def test_http_403_is_reported_as_rate_limit(self):
        st, _calls = self.selftest(lambda body: reply(403, "forbidden"))
        self.assertEqual((st["ok"], st.get("httpStatus")), (False, 403), st)
        self.assertIn("限流", g.selftest_failure_tip(st))

    def test_timeout_is_reported_as_network(self):
        def api(body):
            raise requests.exceptions.ReadTimeout("read timed out")

        st, _calls = self.selftest(api)
        self.assertEqual((st["ok"], st.get("reason")), (False, "network"), st)
        self.assertIn("超时", g.selftest_failure_tip(st))


class SelftestStatusTests(unittest.TestCase):
    """自检按运行代码给的状态决定要不要重试、给什么提示，日志里写什么字都不影响。"""

    def run_selftest(self, main_body):
        tmp = tempfile.TemporaryDirectory(prefix="local-status-")
        self.addCleanup(tmp.cleanup)
        code = Path(tmp.name) / "运行代码"
        code.mkdir()
        script = code / "翻页获取数据.py"
        script.write_text(
            "import json, pathlib\nSTART_PAGE = 1\nPAGING = {}\nBODY_KIND = 'json'\nHTTP_METHOD = 'POST'\n"
            "RUN_REPORT = {}\ndef error_code(exc):\n    return getattr(exc, 'code', '')\n"
            "def main():\n    here = pathlib.Path(__file__).parent\n"
            "    with open(here / 'seen.txt', 'a') as seen:\n"
            "        seen.write(json.loads((here / 'config.json').read_text())['bodyKind'] + ' ')\n"
            + main_body, encoding="utf-8")
        config = code / "config.json"
        config.write_text(json.dumps({"bodyKind": "json", "paging": {}}), encoding="utf-8")
        before = script.read_bytes(), config.read_bytes()
        st = g.selftest_with_variants(Path(tmp.name))
        self.assertEqual((script.read_bytes(), config.read_bytes()), before, "自检失败后项目文件要原样")
        return st, (code / "seen.txt").read_text().split()

    def test_final_status_is_not_retried(self):
        st, seen = self.run_selftest("    RUN_REPORT['httpStatus'] = 400\n    return 4\n")
        self.assertEqual(seen, ["json"])
        self.assertIn("HTTP 400", g.selftest_failure_tip(st))

    def test_coded_exception_picks_the_tip_even_if_the_text_mentions_rate_limit(self):
        st, seen = self.run_selftest("    e = RuntimeError('没找到脚本；可能被限流')\n"
                                     "    e.code = 'no_challenge_script'\n    raise e\n")
        self.assertEqual((seen, st["reason"]), (["json"], "no_challenge_script"))
        self.assertIn("保护脚本", g.selftest_failure_tip(st))

    def test_transient_failure_tries_other_body_kinds_through_config_only(self):
        st, seen = self.run_selftest("    print('接口状态码： 400')\n"
                                     "    RUN_REPORT['reason'] = 'network'\n    return 4\n")
        self.assertEqual(seen, ["json", "json", "form", "multipart"])
        self.assertEqual([t["kind"] for t in st["tried"]], ["form", "multipart"])
        self.assertIn("超时", g.selftest_failure_tip(st))

    def test_save_errors_and_empty_list_come_from_the_report(self):
        for body, code in (("    RUN_REPORT['writeErrors'] = ['result.json 写入失败：x']\n    return 6\n", "save_failed"),
                           ("    RUN_REPORT['emptyList'] = True\n    return 5\n", "empty_list"),
                           ("    print('列表结构有效，包含 0 条记录。')\n    return 5\n", "no_list")):
            with self.subTest(code=code):
                st, seen = self.run_selftest(body)
                self.assertEqual((st["dataCode"], seen), (code, ["json"]))


if __name__ == "__main__":
    unittest.main()
