# -*- coding: utf-8 -*-
"""生成项目的三件事：签名头怎么处理、登录凭据放哪、一键运行脚本里的解释器路径。全部用合成导出件，不访问网络。"""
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

SECRETS = ("TOKEN-abcdef123", "SIGN-0123456789", "NSS-9876543210")


def make_round(folder: Path, *, scripts=None, headers=True) -> Path:
    folder.mkdir(parents=True)
    request = {"method": "POST", "type": "XHR", "host": "x.test", "path": "/api/list",
               "contentType": "application/json", "bodyNames": ["pageNo", "pageSize"], "paramNames": [],
               "headerNames": ["Authorization", "sign", "nsssjss", "time"]}
    (folder / "round.json").write_text(json.dumps({"url": "https://x.test/list.html", "clickedRequest": request}),
                                       encoding="utf-8")
    secret = {"observedSamples": [dict(request, status=200, body='{"pageNo":1,"pageSize":10}',
                                       responseContentType="application/json",
                                       response='{"data":{"total":2,"rows":[{"id":1}]}}')]}
    if headers:
        secret["clickedRequestHeaders"] = [
            {"name": "Authorization", "value": SECRETS[0]}, {"name": "sign", "value": SECRETS[1]},
            {"name": "nsssjss", "value": SECRETS[2]}, {"name": "time", "value": "1798008595367"}]
    (folder / "round.secret.json").write_text(json.dumps(secret), encoding="utf-8")
    (folder / "412.html").write_text("<script r='m'>$_ts={}</script>", encoding="utf-8")
    for name, text in (scripts or {}).items():
        (folder / name).write_text(text, encoding="utf-8")
    return folder


def load_common(code_dir: Path):
    with patch.dict(sys.modules, {"iv8": ModuleType("iv8")}):
        spec = importlib.util.spec_from_file_location("common_local_generate", str(code_dir / "common.py"))
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
    return module


class GenerateTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory(prefix="local-generate-")
        self.addCleanup(tmp.cleanup)
        self.tmp = Path(tmp.name)

    def test_sign_header_without_page_signer_is_replayed_as_a_set(self):
        info = g.analyze_round(make_round(self.tmp / "round"))
        self.assertTrue(info["signMode"])
        self.assertFalse(info["signerFound"])
        self.assertEqual({k for k in info["extraHeaders"]}, {"Authorization", "sign", "nsssjss", "time"})
        self.assertEqual(set(info["staleSignHeaders"]), {"sign", "nsssjss", "time"})
        lines = "\n".join(g.preflight_lines(info))
        self.assertIn("只能带导出那一刻的旧值", lines)
        self.assertNotIn("自动调用页面函数算签名", lines)

    def test_sign_header_with_page_signer_is_computed_not_replayed(self):
        ajax = {"003_ajax.js": "function getSign(p){return p}\nfunction jsonMD5ToStr(s){return s}\n"}
        info = g.analyze_round(make_round(self.tmp / "round", scripts=ajax))
        self.assertTrue(info["signerFound"])
        self.assertNotIn("sign", info["extraHeaders"])
        self.assertEqual(info["staleSignHeaders"], [])
        self.assertIn("自动调用页面函数算签名", "\n".join(g.preflight_lines(info)))

    def test_credentials_stay_out_of_code_and_config(self):
        source = make_round(self.tmp / "round")
        g.generate(source, self.tmp / "out", info=g.analyze_round(source))
        code = self.tmp / "out" / "运行代码"
        for name in ("common.py", "翻页获取数据.py", "config.json", "一键运行.cmd"):
            text = (code / name).read_text(encoding="utf-8")
            self.assertFalse([v for v in SECRETS if v in text], name)
        saved = json.loads((code / g.CREDENTIALS_NAME).read_text(encoding="utf-8"))
        self.assertEqual(saved["site"], "x.test")
        self.assertEqual(saved["extraHeaders"]["Authorization"], SECRETS[0])
        self.assertEqual(load_common(code).EXTRA_HEADERS["Authorization"], SECRETS[0])
        # config.json 里手填的优先，重新生成后仍保留；与导出同名的项让位给新导出的值
        config = json.loads((code / "config.json").read_text(encoding="utf-8"))
        config["extraHeaders"] = {"X-Manual": "mine", "authorization": "OLD"}
        (code / "config.json").write_text(json.dumps(config), encoding="utf-8")
        self.assertEqual(load_common(code).EXTRA_HEADERS["X-Manual"], "mine")
        g.generate(source, self.tmp / "out", info=g.analyze_round(source))
        config = json.loads((code / "config.json").read_text(encoding="utf-8"))
        self.assertEqual(config["extraHeaders"], {"X-Manual": "mine"})

    def test_old_project_values_move_out_of_config(self):
        source = make_round(self.tmp / "round", headers=False)
        code = self.tmp / "out" / "运行代码"
        g.generate(source, self.tmp / "out", info=g.analyze_round(source))
        (code / g.CREDENTIALS_NAME).unlink()
        config = json.loads((code / "config.json").read_text(encoding="utf-8"))
        config["extraHeaders"] = {"Authorization": SECRETS[0]}
        (code / "config.json").write_text(json.dumps(config), encoding="utf-8")
        g.generate(source, self.tmp / "out", info=g.analyze_round(source))
        self.assertEqual(json.loads((code / "config.json").read_text(encoding="utf-8"))["extraHeaders"], {})
        saved = json.loads((code / g.CREDENTIALS_NAME).read_text(encoding="utf-8"))
        self.assertEqual(saved["extraHeaders"], {"Authorization": SECRETS[0]})

    def test_computed_headers_beat_exported_values(self):
        source = make_round(self.tmp / "round")
        g.generate(source, self.tmp / "out", info=g.analyze_round(source))
        code = self.tmp / "out" / "运行代码"
        sys.modules.pop("common", None)
        sys.path.insert(0, str(code))
        self.addCleanup(sys.modules.pop, "common", None)
        self.addCleanup(sys.path.remove, str(code))
        with patch.dict(sys.modules, {"iv8": ModuleType("iv8")}):
            spec = importlib.util.spec_from_file_location("collector_local_generate", str(code / "翻页获取数据.py"))
            collect = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(collect)
        import requests
        request = {"url": "https://x.test/api/list", "method": "POST", "headers": [], "cookieHeader": "",
                   "extraHeaders": {"sign": "fresh-sign", "time": "fresh-time"}, "referer": "https://x.test/"}
        _url, headers = collect._captured_parts(requests.Session(), request)
        self.assertEqual((headers["sign"], headers["time"]), ("fresh-sign", "fresh-time"))
        self.assertEqual((headers["Authorization"], headers["nsssjss"]), (SECRETS[0], SECRETS[2]))

    def test_run_cmd_uses_current_interpreter_or_exe(self):
        python = self.tmp / "py 100%" / "pythonw.exe"
        with patch.object(sys, "executable", str(python)):
            text = g.run_cmd_text()
        expected = str(python.with_name("python.exe")).replace("%", "%%")
        self.assertIn(f'set "PY={expected}"', text)
        self.assertNotIn("goto", text)
        with patch.object(sys, "executable", str(self.tmp / "生成采集器.exe")), patch.object(sys, "frozen", True, create=True):
            text = g.run_cmd_text()
        self.assertIn('"%APP%" --run "%~dp0.."', text)
        self.assertIn("生成采集器.exe", text)


if __name__ == "__main__":
    unittest.main(verbosity=2)
