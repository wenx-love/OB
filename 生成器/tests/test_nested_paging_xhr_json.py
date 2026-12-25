# -*- coding: utf-8 -*-
"""离线回归：① POST 搜索请求体不带页码，响应嵌套 pagination 回显 page/limit；
② 点开的是 Document 页面，但同站 XHR 样例是带 totalSize/list 的 JSON 时优先用 XHR，
并从页面脚本 base + '/getPage' 的 data 对象与当前页地址还原 GET query 参数。"""
import importlib.util
import io
import json
import sys
import tempfile
from pathlib import Path

sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding="utf-8", errors="replace")
REPO = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(REPO))
spec = importlib.util.spec_from_file_location("gen_nested_paging", str(REPO / "生成采集器.py"))
g = importlib.util.module_from_spec(spec)
spec.loader.exec_module(g)


def write_round(root: Path, name: str, meta: dict, secret: dict, files: dict | None = None) -> Path:
    rd = root / name
    rd.mkdir(parents=True, exist_ok=True)
    (rd / "round.json").write_text(json.dumps(meta, ensure_ascii=False), encoding="utf-8")
    (rd / "round.secret.json").write_text(json.dumps(secret, ensure_ascii=False), encoding="utf-8")
    for fname, text in (files or {}).items():
        (rd / fname).write_text(text, encoding="utf-8")
    return rd


with tempfile.TemporaryDirectory(prefix="nested-paging-") as tmp:
    base = Path(tmp)

    # ① 类似 cnipa 专利检索：POST executeSearch 的请求体只有查询条件，响应 t.pagination 回显 page/limit
    pss_body = {
        "searchExp": "AES(abc)", "genSearchType": "AI", "docTypeScope": [],
        "countryScope": [], "dbName": "CNDB", "interfaceId": "1982630",
    }
    pss_resp = {
        "status": 200,
        "t": {
            "searchResultRecord": [{"vid": "WO1", "pn": "CN1"}],
            "pagination": {"limit": 10, "page": 1, "start": 0, "totalCount": 77625},
        },
    }
    pss_meta = {
        "url": "https://pss.example.test/retrieveList", "userAgent": "UA", "reproContract": 4,
        "seedCookies": [], "observedRequests": [], "stage2": {},
        "clickedRequest": {"method": "POST", "type": "XHR", "host": "pss.example.test",
                           "path": "/api/search/executeSearch", "contentType": "application/json",
                           "paramNames": [], "bodyNames": list(pss_body),
                           "headerNames": ["Content-Type"]},
    }
    pss_secret = {"observedSamples": [{
        "method": "POST", "path": "/api/search/executeSearch", "contentType": "application/json",
        "body": json.dumps(pss_body, ensure_ascii=False), "responseContentType": "application/json",
        "response": json.dumps(pss_resp, ensure_ascii=False),
    }]}
    pss_dir = write_round(base, "pss", pss_meta, pss_secret, {"200.html": "<html></html>"})
    info = g.analyze_round(pss_dir)
    assert info["paging"]["page"] == ["pagination", "page"], info["paging"]
    assert info["paging"]["size"] == ["pagination", "limit"], info["paging"]
    assert info["paging"]["mode"] == "index" and info["paging"]["zeroBased"] is False, info["paging"]
    assert info["bodyTemplate"]["pagination"] == {"page": 1, "limit": 10}, info["bodyTemplate"]
    assert g._template_page_size(info) == 10, g._template_page_size(info)
    print("nested response pagination echo OK")

    # ② 类似 zxgk：clickedRequest 是静态 Document，observedSamples 里才有真正的 JSON 数据接口
    zxgk_meta = {
        "url": "https://zx.example.test/assets/secondPage.html?system=zxzx&page=2",
        "userAgent": "UA", "reproContract": 4, "seedCookies": [], "stage2": {},
        "addedParams": ["vDynTok"],
        "clickedRequest": {"method": "GET", "type": "Document", "host": "zx.example.test",
                           "path": "/assets/secondPage.html", "paramNames": ["system", "page"]},
        "observedRequests": [
            {"method": "GET", "type": "Document", "host": "zx.example.test",
             "path": "/assets/secondPage.html", "paramNames": ["system", "page"]},
            {"method": "GET", "type": "XHR", "host": "zx.example.test",
             "path": "/gkw/shouye/getPage", "paramNames": ["vDynTok"]},
        ],
    }
    zxgk_resp = {
        "code": 200, "msg": "ok",
        "data": {"currentPage": 1, "pageSize": 10, "totalSize": 47,
                 "result": [{"id": 1, "title": "执行一线"}]},
    }
    zxgk_secret = {"observedSamples": [{
        "method": "GET", "path": "/gkw/shouye/getPage", "query": None,
        "contentType": None, "responseContentType": "application/json",
        "response": json.dumps(zxgk_resp, ensure_ascii=False),
    }]}
    getpage_js = (
        "function getShouyeApiBase() { return location.origin + '/gkw/shouye'; }\n"
        "var pageNumber = 0;\n"
        "$.ajax({ type: 'get', url: getShouyeApiBase() + '/getPage', dataType: 'json',\n"
        "  data: { system: system, page: pageNumber },\n"
        "  success: function (resp) {} });\n"
    )
    zxgk_dir = write_round(base, "zxgk", zxgk_meta, zxgk_secret,
                           {"seed.html": "<html></html>", "004_getPage.js": getpage_js})
    info = g.analyze_round(zxgk_dir)
    assert info["apiFrom"] == "observed_json", info["apiFrom"]
    assert info["apiPath"] == "/gkw/shouye/getPage" and info["httpMethod"] == "GET", info["apiPath"]
    assert info["bodyTemplate"] == {"system": "zxzx", "page": 2}, info["bodyTemplate"]
    assert info["paging"]["page"] == ["page"] and info["paging"]["zeroBased"] is False, info["paging"]
    assert g._template_page_size(info) == 10, g._template_page_size(info)
    print("clicked Document -> observed JSON XHR + JS query template OK")

print("nested pagination / observed JSON XHR tests OK")
