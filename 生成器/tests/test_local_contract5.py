# -*- coding: utf-8 -*-
"""导出格式版本 5：同一接口两条样例带请求头。合成导出件，不访问网络。约定见 docs/插件对接需求.md。"""
import importlib.util
import json
from pathlib import Path
import sys
import tempfile
from types import ModuleType
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
import 生成采集器 as g  # noqa: E402


def sample(body=None, query=None, headers=None, opened=False, method="POST"):
    out = {"method": method, "path": "/api/list", "paramNames": [], "status": 200,
           "responseContentType": "application/json",
           "response": json.dumps({"total": 30, "rows": [{"id": 1}]})}
    if body is not None:
        out["body"], out["contentType"] = json.dumps(body), "application/json"
    if query is not None:
        out["query"] = query
    if headers is not None:
        out["headers"] = [{"name": k, "value": v} for k, v in headers.items()]
    if opened:
        out["opened"] = True
    return out


class ContractTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory(prefix="local-contract5-")
        self.addCleanup(tmp.cleanup)
        self.tmp = Path(tmp.name)
        self.count = 0

    def export(self, *samples, contract=5, clicked_headers=None, method="POST"):
        self.count += 1
        folder = self.tmp / f"round{self.count}"
        folder.mkdir()
        request = {"method": method, "type": "XHR", "host": "x.test", "path": "/api/list",
                   "contentType": "application/json" if method == "POST" else "",
                   "bodyNames": [], "paramNames": [], "headerNames": list(clicked_headers or {})}
        (folder / "round.json").write_text(json.dumps(
            {"url": "https://x.test/list.html", "clickedRequest": request, "reproContract": contract}),
            encoding="utf-8")
        secret = {"observedSamples": list(samples)}
        if clicked_headers:
            secret["clickedRequestHeaders"] = [{"name": k, "value": v} for k, v in clicked_headers.items()]
        (folder / "round.secret.json").write_text(json.dumps(secret), encoding="utf-8")
        return folder

    def bodies(self, folder, *pages):
        """生成项目后，问采集脚本第 N 页实际发什么参数。"""
        out = self.tmp / f"out{self.count}"
        g.generate(folder, out, info=g.analyze_round(folder))
        code = out / "运行代码"
        sys.modules.pop("common", None)
        sys.path.insert(0, str(code))
        try:
            with patch.dict(sys.modules, {"iv8": ModuleType("iv8")}):
                spec = importlib.util.spec_from_file_location("col_contract5", str(code / "翻页获取数据.py"))
                mod = importlib.util.module_from_spec(spec)
                spec.loader.exec_module(mod)
        finally:
            sys.path.remove(str(code))
            sys.modules.pop("common", None)
        return [mod.build_body(page, mod.PAGE_SIZE) for page in pages]

    def test_field_that_really_changes_beats_the_name_guess(self):
        folder = self.export(sample({"page": 1, "pn": 1, "size": 10}), sample({"page": 1, "pn": 2, "size": 10}))
        info = g.analyze_round(folder)
        self.assertEqual(info["paging"]["page"], ["pn"])
        self.assertEqual(info["pairPaging"], {"path": ["pn"], "values": [1, 2]})
        self.assertIn("对比两条样例确认分页字段是 pn", "\n".join(g.preflight_lines(info)))
        self.assertEqual([(b["page"], b["pn"]) for b in self.bodies(folder, 1, 3)], [(1, 1), (1, 3)])

    def test_first_page_without_page_parameter(self):
        folder = self.export(sample(query="kind=2", method="GET"), sample(query="kind=2&pageNo=2", method="GET"),
                             method="GET")
        info = g.analyze_round(folder)
        self.assertEqual((info["paging"]["page"], info["paging"]["zeroBased"]), (["pageNo"], False))
        self.assertEqual([b["pageNo"] for b in self.bodies(folder, 1, 2)], [1, 2])

    def test_zero_based_and_offset_values(self):
        info = g.analyze_round(self.export(sample({"pageNo": 1}), sample({"pageNo": 0})))
        self.assertTrue(info["paging"]["zeroBased"])
        folder = self.export(sample({"skip": 20, "limit": 20}), sample({"skip": 40, "limit": 20}))
        info = g.analyze_round(folder)
        self.assertEqual((info["paging"]["page"], info["paging"]["mode"]), (["skip"], "offset"))
        self.assertEqual([b["skip"] for b in self.bodies(folder, 1, 3)], [0, 40])

    def test_unclear_difference_changes_nothing(self):
        both_change = g.analyze_round(self.export(sample({"pageNo": 1, "pageIndex": 5}),
                                                  sample({"pageNo": 2, "pageIndex": 6})))
        self.assertEqual((both_change["pairPaging"], both_change["paging"]["page"]), (None, ["pageNo"]))
        # POST 接口只改请求体，地址上的页码不拿来当请求体字段
        in_query = g.analyze_round(self.export(sample({"a": 1}, query="page=1"), sample({"a": 1}, query="page=2")))
        self.assertIsNone(in_query["pairPaging"])

    def test_two_different_items_or_tabs_are_not_paging(self):
        for first, second in (({"id": 1011, "lang": "zh"}, {"id": 1012, "lang": "zh"}),
                              ({"type": 1, "noticeId": 5}, {"type": 2, "noticeId": 5})):
            info = g.analyze_round(self.export(sample(first), sample(second)))
            self.assertEqual((info["pairPaging"], info["paging"]["page"]), (None, None))
        short = g.analyze_round(self.export(sample({"p": 2, "id": 7}), sample({"p": 1, "id": 8})))
        self.assertEqual(short["paging"]["page"], ["p"])

    def test_only_headers_that_change_are_stale(self):
        first = {"Authorization": "Bearer AAAA", "sign": "sign-one", "time": "1798000000001", "x-app-sign": "fixed"}
        second = dict(first, sign="sign-two", time="1798000000002")
        info = g.analyze_round(self.export(sample({"pageNo": 1}, headers=first), sample({"pageNo": 2}, headers=second),
                                           clicked_headers=first))
        self.assertEqual(sorted(info["changedHeaders"]), ["sign", "time"])
        self.assertEqual(sorted(info["staleSignHeaders"]), ["sign", "time"])
        self.assertIn("这些请求头每次请求都在变", "\n".join(g.preflight_lines(info)))

    def test_opened_sample_is_the_template(self):
        info = g.analyze_round(self.export(sample({"pageNo": 1, "q": "other"}),
                                           sample({"pageNo": 2, "q": "mine"}, opened=True)))
        self.assertEqual(info["bodyTemplate"]["q"], "mine")
        self.assertEqual(info["pairPaging"]["values"], [2, 1])

    def test_newer_contract_is_reported(self):
        newer = g.analyze_round(self.export(sample({"pageNo": 1}), contract=g.SUPPORTED_CONTRACT + 1))
        self.assertIn("请更新生成器", "\n".join(g.preflight_lines(newer)))
        current = g.analyze_round(self.export(sample({"pageNo": 1})))
        self.assertNotIn("请更新生成器", "\n".join(g.preflight_lines(current)))
        self.assertIsNone(current["pairPaging"])


if __name__ == "__main__":
    unittest.main(verbosity=2)
