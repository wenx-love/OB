# -*- coding: utf-8 -*-
"""导出件带的签名和解密函数：生成时核对对照，采集时现算。合成导出件 + 真实 iv8，不访问网络。"""
import contextlib
import importlib.util
import io
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

import iv8
import requests

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
import 生成采集器 as g  # noqa: E402

URL = "https://x.test/api/list"
TIME = "1798008595367"
HASH_JS = ("function hash(s) { var h = 2166136261; for (var i = 0; i < s.length; i++) "
           "{ h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; } return ('0000000' + h.toString(16)).slice(-8); }")


def fnv(text):
    h = 2166136261
    data = text.encode("utf-16-le")
    for i in range(0, len(data), 2):
        h = ((h ^ (data[i] | data[i + 1] << 8)) * 16777619) & 0xffffffff
    return f"{h:08x}"


def compact(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"))


def signer(body_js, fields, params, expect, method="POST", **extra):
    out = {"endpoint": {"method": method, "path": "/api/list"},
           "fields": [{"name": n, "at": at} for n, at in fields],
           "js": "function (url, path, params, time, secret, method) { %s %s }" % (HASH_JS, body_js),
           "verified": {"samples": 1, "exact": 1}, "unsure": [],
           "tests": [{"url": URL, "params": params, "method": method, "time": TIME, "expect": expect}]}
    out.update(extra)
    return out


GET_SIGNER = signer(
    "var text = Object.keys(params).map(function (k) { return k + '=' + params[k]; }).join('&');"
    " return { sign: hash([method, url, path, text, time].join('|')), t: time };",
    [("sign", "query"), ("t", "header")], {"pageNo": "1", "kw": "a b"},
    {"sign": fnv(f"GET|{URL}|/api/list|pageNo=1&kw=a b|{TIME}"), "t": TIME}, method="GET")

JSON_SIGNER = signer(
    "return { sign: hash(JSON.stringify(params) + time), ts: Number(time) };",
    [("sign", "body"), ("ts", "body")], {"pageNo": 1, "kw": "中 文"},
    {"sign": fnv(compact({"pageNo": 1, "kw": "中 文"}) + TIME), "ts": int(TIME)}, body="json")

FORM_TEXT = "pageNo=1&kw=a+b!"
FORM_SIGNER = signer(
    "var text = Object.keys(params).map(function (k) { return encodeURIComponent(k) + '=' "
    "+ encodeURIComponent(params[k]); }).join('&').replace(/%20/g, '+'); return { 'X-Sign': hash(text) };",
    [("X-Sign", "header")], {"pageNo": "1", "kw": "a b!"}, {"X-Sign": fnv(FORM_TEXT)}, body="form")

RANDOM_SIGNER = signer(
    "var n = params.nonce; if (n === undefined) { n = ''; for (var i = 0; i < 32; i++) "
    "n += Math.floor(Math.random() * 16).toString(16); } return { nonce: n, sign: hash(n + time) };",
    [("nonce", "header"), ("sign", "header")], {"pageNo": 1, "nonce": "ab" * 16},
    {"nonce": "ab" * 16, "sign": fnv("ab" * 16 + TIME)})


def encrypt(text):
    return "".join(f"{ord(c) ^ 0x5a5a:04x}" for c in text)


DECRYPT_JS = ("function (value) { var s = ''; for (var i = 0; i < value.length; i += 4) "
              "s += String.fromCharCode(parseInt(value.substr(i, 4), 16) ^ 23130); return s; }")


def decrypter(where, **extra):
    out = {"endpoint": {"method": "POST", "path": "/api/list"}, "input": where, "js": DECRYPT_JS,
           "tests": [{"input": encrypt("x中"), "expect": "x中"}]}
    out.update(extra)
    return out


class Reply:
    def __init__(self, text, status_code=200):
        self.status_code, self.text, self.headers = status_code, text, {}

    def json(self):
        return json.loads(self.text)


class AnalysisTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory(prefix="local-analysis-")
        self.addCleanup(tmp.cleanup)
        self.tmp = Path(tmp.name)
        self.count = 0

    def export(self, signers, *, method="POST", body=None, form=None, query=None, headers=None,
               decrypts=None, response=None):
        self.count += 1
        folder = self.tmp / f"round{self.count}"
        folder.mkdir()
        content_type = "application/x-www-form-urlencoded" if form is not None else "application/json"
        request = {"method": method, "type": "XHR", "host": "x.test", "path": "/api/list",
                   "contentType": content_type if method == "POST" else "", "bodyNames": [], "paramNames": [],
                   "headerNames": list(headers or {})}
        sample = {"method": method, "path": "/api/list", "paramNames": [], "status": 200,
                  "responseContentType": "application/json",
                  "response": response or json.dumps({"total": 30, "rows": [{"id": 1}]})}
        if body is not None:
            sample["body"], sample["contentType"] = compact(body), content_type
        if form is not None:
            sample["body"], sample["contentType"] = form, content_type
        if query is not None:
            sample["query"] = query
        secret = {"observedSamples": [sample], "analysis": {"signers": signers, "decrypts": decrypts or []}}
        if headers:
            secret["clickedRequestHeaders"] = [{"name": k, "value": v} for k, v in headers.items()]
        (folder / "round.json").write_text(json.dumps(
            {"url": "https://x.test/list.html", "clickedRequest": request, "reproContract": 5}), encoding="utf-8")
        (folder / "round.secret.json").write_text(json.dumps(secret), encoding="utf-8")
        return folder

    def project(self, folder, out=None):
        out = out or self.tmp / f"out{self.count}"
        info = g.analyze_round(folder)
        g.generate(folder, out, info=info)
        return info, out / "运行代码"

    @contextlib.contextmanager
    def loaded(self, code):
        """加载生成出来的 common.py 和采集脚本。"""
        sys.modules.pop("common", None)
        sys.path.insert(0, str(code))
        try:
            spec = importlib.util.spec_from_file_location("col_analysis", str(code / "翻页获取数据.py"))
            mod = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(mod)
            yield sys.modules["common"], mod
        finally:
            sys.path.remove(str(code))
            sys.modules.pop("common", None)

    def page_request(self, common, mod, page=2):
        with iv8.JSContext(environment=common.build_environment(common.PAGE_URL),
                           config={"timezone": "Asia/Shanghai"}) as ctx:
            req = common.get_token(ctx, mod.build_body(page, mod.PAGE_SIZE))
            _url, headers = mod._captured_parts(requests.Session(), req)
            # 签名用的是另一个 iv8 环境，用完页面环境要照常能用
            self.assertEqual(ctx.eval("1 + 1", to_py=True), 2)
        return req, {k.lower(): v for k, v in headers.items()}

    def test_get_signature_keeps_its_place_and_is_recomputed(self):
        folder = self.export([GET_SIGNER], method="GET", query="pageNo=1&kw=a%20b&sign=" + "0a" * 32 + "&z=9",
                             headers={"t": "1700000000000", "Authorization": "Bearer keep"})
        info, code = self.project(folder)
        self.assertEqual(list(info["bodyTemplate"]), ["pageNo", "kw", "sign", "z"])
        self.assertEqual(list(info["extraHeaders"]), ["Authorization"])
        text = "\n".join(g.preflight_lines(info))
        self.assertIn("导出件带签名函数（sign、t），自带的 1 组对照全部算对", text)
        self.assertNotIn("认不出算法", text)
        self.assertNotIn("1700000000000", (code / "登录凭据.json").read_text(encoding="utf-8"))
        self.assertTrue((code / "导出分析.json").is_file())
        with self.loaded(code) as (common, mod):
            req, headers = self.page_request(common, mod)
        time_ms = headers["t"]
        self.assertRegex(time_ms, r"^\d{13}$")
        self.assertNotEqual(time_ms, "1700000000000")
        sign = fnv(f"GET|{URL}|/api/list|pageNo=2&kw=a b&z=9|{time_ms}")
        self.assertEqual(req["url"], f"{URL}?pageNo=2&kw=a%20b&sign={sign}&z=9")

    def test_two_signers_on_one_endpoint_get_the_same_time(self):
        one = signer("return { 'X-A': hash('a' + time) };", [("X-A", "header")],
                     {"pageNo": 1}, {"X-A": fnv("a" + TIME)})
        two = signer("return { 'X-B': hash('b' + time + JSON.stringify(params)), 'X-T': time };",
                     [("X-B", "header"), ("X-T", "header")], {"pageNo": 1},
                     {"X-B": fnv("b" + TIME + compact({"pageNo": 1})), "X-T": TIME})
        _info, code = self.project(self.export([one, two], body={"pageNo": 1}))
        with self.loaded(code) as (common, mod):
            _req, headers = self.page_request(common, mod)
        time_ms = headers["x-t"]
        self.assertEqual((headers["x-a"], headers["x-b"]),
                         (fnv("a" + time_ms), fnv("b" + time_ms + compact({"pageNo": 2}))))

    def test_header_left_stale_next_to_computed_ones_is_called_out(self):
        only_sign = signer("return { sign: hash(time) };", [("sign", "header")], {"pageNo": 1},
                           {"sign": fnv(TIME)})
        folder = self.export([only_sign], body={"pageNo": 1}, headers={"sign": "old-sign", "nsssjss": "old-rsa"})
        text = "\n".join(g.preflight_lines(g.analyze_round(folder)))
        self.assertIn("sign 由签名函数现算，nsssjss 还是旧值", text)

    def test_json_body_is_the_exact_text_that_was_signed(self):
        folder = self.export([JSON_SIGNER], body={"pageNo": 1, "sign": "old", "kw": "中 文", "ts": 1})
        info, code = self.project(folder)
        sent = {}

        def post(_session, url, data=None, headers=None, timeout=None):
            sent.update(url=url, data=data.decode("utf-8"))

        with self.loaded(code) as (common, mod):
            req, _headers = self.page_request(common, mod)
            with patch.object(common, "http_post", post):
                common.direct_fetch(requests.Session(), mod.build_body(3, mod.PAGE_SIZE))
        for text, page in ((req["body"], 2), (sent["data"], 3)):
            obj = json.loads(text)
            self.assertEqual(list(obj), ["pageNo", "sign", "kw", "ts"])
            self.assertEqual(obj["sign"], fnv(compact({"pageNo": page, "kw": "中 文"}) + str(obj["ts"])))
            self.assertEqual(text, compact(obj))

    def test_form_body_uses_jquery_encoding(self):
        folder = self.export([FORM_SIGNER], form="pageNo=1&kw=a+b!")
        _info, code = self.project(folder)
        with self.loaded(code) as (common, mod):
            req, headers = self.page_request(common, mod)
        self.assertEqual(req["body"], "pageNo=2&kw=a+b!")
        self.assertEqual(headers["x-sign"], fnv(req["body"]))

    def test_random_values_are_new_each_time(self):
        folder = self.export([RANDOM_SIGNER], body={"pageNo": 1}, headers={"nonce": "ab" * 16, "sign": "old"})
        info, code = self.project(folder)
        self.assertEqual(info["extraHeaders"], {})
        with self.loaded(code) as (common, mod):
            first, second = [self.page_request(common, mod)[1] for _ in range(2)]
        self.assertRegex(first["nonce"], r"^[0-9a-f]{32}$")
        self.assertNotEqual(first["nonce"], second["nonce"])

    def test_query_field_on_post_keeps_fixed_query(self):
        post_signer = signer("return { token: hash(url + time) };", [("token", "query")], {"pageNo": 1},
                             {"token": fnv(URL + "?v=2" + TIME)})
        post_signer["tests"][0]["url"] = URL + "?v=2"
        folder = self.export([post_signer], body={"pageNo": 1}, query="v=2&token=stale")
        info, code = self.project(folder)
        self.assertEqual(info["apiUrl"], URL + "?v=2")
        with self.loaded(code) as (common, mod):
            req, _headers = self.page_request(common, mod)
        self.assertRegex(req["url"], r"/api/list\?v=2&token=[0-9a-f]{8}$")

    def test_wrong_signer_is_not_used(self):
        wrong = dict(GET_SIGNER, tests=[dict(GET_SIGNER["tests"][0], expect={"sign": "00000000", "t": TIME})])
        folder = self.export([wrong], method="GET", query="pageNo=1", headers={"t": "1700000000000", "sign": "old"})
        info, code = self.project(folder)
        self.assertEqual(info["exportSigners"], [])
        self.assertIn("没通过核对（第 1 组对照里 sign 算得不一样）", "\n".join(g.preflight_lines(info)))
        self.assertEqual(sorted(info["extraHeaders"]), ["sign", "t"])
        self.assertFalse((code / "导出分析.json").exists())
        self.assertIn("运行出错", g.signer_check(dict(GET_SIGNER, js="function () { return window.nothing.x; }")))
        self.assertIn("没有对照", g.signer_check(dict(GET_SIGNER, tests=[])))

    def test_other_endpoint_and_regeneration(self):
        other = dict(GET_SIGNER, endpoint={"method": "GET", "path": "/api/other"})
        info = g.analyze_round(self.export([other], method="GET", query="pageNo=1"))
        self.assertIn("别的接口", "\n".join(g.preflight_lines(info)))
        first = self.export([FORM_SIGNER], form="pageNo=1&kw=a")
        _info, code = self.project(first)
        self.assertTrue((code / "导出分析.json").is_file())
        self.project(self.export([], form="pageNo=1&kw=a"), code.parent)
        self.assertFalse((code / "导出分析.json").exists())

    def fetched(self, code, reply):
        """让生成的项目抓一页，接口返回 reply。"""
        with self.loaded(code) as (common, mod):
            with patch.object(common, "http_post", lambda *_a, **_k: reply):
                return mod.fetch_page_resp(requests.Session(), None, mod.build_body(2, mod.PAGE_SIZE),
                                           common.PAGE_URL)

    def test_encrypted_response_is_read_as_plain_text_and_decrypted_at_run_time(self):
        plain = {"pageNo": 1, "pageSize": 2, "total": 30, "rows": [{"id": 1}, {"id": 2}]}
        folder = self.export([], body={"kind": "a"}, decrypts=[decrypter("")], response=encrypt(compact(plain)))
        info, code = self.project(folder)
        self.assertEqual(info["paging"]["page"], ["pageNo"])   # 页码是从解开后的样例响应里认出来的
        self.assertIn("导出件带解密函数", "\n".join(g.preflight_lines(info)))
        self.assertEqual(self.fetched(code, Reply(encrypt(compact(plain)))).json(), plain)

    def test_only_the_encrypted_field_is_replaced(self):
        rows = {"total": 30, "rows": [{"name": "甲"}]}
        response = json.dumps({"code": 0, "data": encrypt(compact(rows))})
        _info, code = self.project(self.export([], body={"pageNo": 1}, decrypts=[decrypter("data")],
                                               response=response))
        self.assertEqual(self.fetched(code, Reply(response)).json(), {"code": 0, "data": rows})
        error = Reply(json.dumps({"code": 1, "msg": "busy"}))
        self.assertEqual(self.fetched(code, error).json(), {"code": 1, "msg": "busy"})
        blocked = Reply("<html>403</html>", 403)
        self.assertIs(self.fetched(code, blocked), blocked)

    def test_wrong_decrypter_is_not_used(self):
        wrong = decrypter("data", tests=[{"input": encrypt("x"), "expect": "y"}])
        info, code = self.project(self.export([], body={"pageNo": 1}, decrypts=[wrong]))
        self.assertEqual(info["exportDecrypts"], [])
        self.assertIn("解密函数没通过核对（第 1 组对照解出来不一样）", "\n".join(g.preflight_lines(info)))
        self.assertFalse((code / "导出分析.json").exists())

    def test_manual_sign_config_wins(self):
        _info, code = self.project(self.export([FORM_SIGNER], form="pageNo=1&kw=a"))
        config = json.loads((code / "config.json").read_text(encoding="utf-8"))
        config["sign"]["js"] = "function () { return { 'X-Sign': 'manual' }; }"
        (code / "config.json").write_text(json.dumps(config, ensure_ascii=False), encoding="utf-8")
        with contextlib.redirect_stdout(io.StringIO()):
            with self.loaded(code) as (common, mod):
                _req, headers = self.page_request(common, mod)
        self.assertEqual(headers["x-sign"], "manual")


if __name__ == "__main__":
    unittest.main(verbosity=2)
