# -*- coding: utf-8 -*-
"""TRS jpage dataproxy.jsp（XML 记录集 + URL 区间翻页）回归（离线）。

样本：www.lanzhou.gov.cn-20261223-200458（没有 observedSamples，靠页面 param_77162 + text/xml dataStore 推断）。
"""
import importlib.util
import json
import sys
import tempfile
from pathlib import Path
from types import ModuleType
from unittest.mock import patch

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
import 生成采集器 as g  # noqa: E402
sys.path.insert(0, __file__.rsplit("\\", 1)[0].rsplit("/", 1)[0])
from samples import sample

SAMPLE = sample("www.lanzhou.gov.cn")


def main():
    if not SAMPLE.is_dir():
        print("SKIP: 找不到样本目录", SAMPLE)
        return
    info = g.analyze_round(SAMPLE)
    assert info["bodyKind"] == "form"
    assert info["bodyTemplate"] == {
        "col": 1, "appid": "1", "webid": 1, "path": "/", "columnid": 15367,
        "sourceContentType": 1, "unitid": "77162", "webname": "兰州市人民政府", "permissiontype": 0,
    }, info["bodyTemplate"]
    pg = info["paging"]
    assert pg["mode"] == "record_range" and pg["perPage"] == 20 and pg["groupSize"] == 3, pg
    assert pg["recordRange"] == {"start": "startrecord", "end": "endrecord", "per": "perpage"}, pg
    assert pg["totalRecord"] == 115 and pg["totalPages"] == 6, pg
    assert info["pageSize"] == 20 and info["htmlTotal"] == 115 and info["htmlPages"] == 6, info
    assert info["htmlSpec"] and info["htmlSpec"]["container"]["tag"] == "li", info["htmlSpec"]
    lines = "\n".join(g.preflight_lines(info))
    assert "XML 记录集" in lines and "startrecord/endrecord/perpage" in lines, lines
    assert "每页 20 条" in lines and "共 115 条 / 6 页" in lines, lines

    td = tempfile.TemporaryDirectory(prefix="trs-jpage-test-")
    try:
        out = Path(td.name) / "proj"
        g.generate(SAMPLE, out, start_page=1, end_page=0, info=info)
        cfg = json.loads((out / "运行代码" / "config.json").read_text(encoding="utf-8"))
        assert cfg["pageSize"] == 20 and cfg["paging"]["mode"] == "record_range", cfg
        code_dir = out / "运行代码"
        sys.path.insert(0, str(code_dir))
        sys.modules.pop("common", None)
        try:
            with patch.dict(sys.modules, {"iv8": ModuleType("iv8")}):
                spec = importlib.util.spec_from_file_location("common_trs", str(code_dir / "common.py"))
                common = importlib.util.module_from_spec(spec)
                spec.loader.exec_module(common)
                sys.modules["common"] = common
                spec2 = importlib.util.spec_from_file_location("collect_trs", str(code_dir / "翻页获取数据.py"))
                collect = importlib.util.module_from_spec(spec2)
                spec2.loader.exec_module(collect)
            u1 = collect.build_page_request_url(1, 20, None)
            u2 = collect.build_page_request_url(2, 20, 115)
            u4 = collect.build_page_request_url(4, 20, 115)
            u6 = collect.build_page_request_url(6, 20, 115)
            assert "startrecord=1&endrecord=60&perpage=20" in u1, u1
            assert "startrecord=1&endrecord=60&perpage=20" in u2, u2
            assert "startrecord=61&endrecord=115&perpage=20" in u4, u4
            assert "startrecord=61&endrecord=115&perpage=20" in u6, u6
        finally:
            sys.path.remove(str(code_dir))
            sys.modules.pop("common", None)
        ct = (code_dir / "翻页获取数据.py").read_text(encoding="utf-8")
        assert "响应是 XML 记录集" in ct and "build_page_request_url" in ct
    finally:
        td.cleanup()
    print("TRS jpage XML recordset: OK")


if __name__ == "__main__":
    main()
