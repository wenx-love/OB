# -*- coding: utf-8 -*-
import importlib.util, sys, io, json, tempfile, atexit
from pathlib import Path
sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding="utf-8", errors="replace")
REPO = Path(r"D:\我的资料库\Desktop\collector-repo")
sys.path.insert(0, str(REPO))
spec = importlib.util.spec_from_file_location("gen", str(REPO / "生成采集器.py"))
g = importlib.util.module_from_spec(spec); spec.loader.exec_module(g)
_tmp = tempfile.TemporaryDirectory(prefix="fuzzy-page-")
atexit.register(_tmp.cleanup)
base = Path(_tmp.name) / "fuzzy-rounds"
base.mkdir(parents=True)

def mk(name, query):
    d = base / name
    d.mkdir()
    meta = {"url": "https://x.test/api/list", "userAgent": "UA", "reproContract": 4,
            "seedCookies": [{"name": "abcdS"}],
            "clickedRequest": {"method": "GET", "type": "XHR", "host": "x.test", "path": "/api/list",
                               "paramNames": [k.split("=")[0] for k in query.split("&")]},
            "observedRequests": [], "stage2": {"state": "missing"}}
    (d / "round.json").write_text(json.dumps(meta, ensure_ascii=False), encoding="utf-8")
    sec = {"seedCookies": [{"name": "abcdS", "value": "v"}],
           "observedSamples": [{"method": "GET", "path": "/api/list", "query": query,
                                "responseContentType": "application/json", "response": '{"rows":[]}'}]}
    (d / "round.secret.json").write_text(json.dumps(sec, ensure_ascii=False), encoding="utf-8")
    (d / "seed.html").write_text("<html></html>", encoding="utf-8")
    return d

cases = [
    ("foopage", "fooPageCur=2&pageSize=10", ["fooPageCur"], 10, False),
    ("camel", "currentPageNo=1&pageSize=20", ["currentPageNo"], 20, False),
    ("only_size_total", "pageSize=10&totalPage=5&pageCount=3", None, None, None),
    ("ambig_index", "index=2&size=20&pageTotal=9", ["index"], None, None),
    ("exact", "pageNo=1&pageSize=20", ["pageNo"], 20, False),
]
for name, q, page, size, zb in cases:
    d = mk(name, q)
    info = g.analyze_round(d)
    pg = info["paging"]
    print(name, "-> page=", pg["page"], "size=", pg["size"], "mode=", pg["mode"], "zero=", pg["zeroBased"])
    assert pg["page"] == page, (name, pg)
    if size is not None: assert g._template_page_size(info) == size, (name, pg)
    if zb is not None: assert pg["zeroBased"] == zb, (name, pg)
print("synthetic fuzzy paging tests OK")

# 回归：真实导出件的分页识别保持不变
real = {
    "datasearch.nmpa.gov.cn-20261219-113304": ["pageNum"],
    "ec.chng.com.cn-20261219-113724": ["start"],
    "ecp.sgcc.com.cn-20261219-215227": ["index"],
    "eps.cntaiping.com-20261219-221308": ["pageNo"],
    "epub.cnipa.gov.cn-20261219-124527": ["pageModel.pageNum"],
    "ggzyjy.gansu.gov.cn-20261219-223404": ["pageNum"],
    "qikan.cqvip.com-20261219-120905": ["searchParamModel", "PageNum"],
    "www.chinaunicombidding.cn-20261219-204316": ["pageNo"],
    "www.creditchina.gov.cn-20261219-185153": ["page"],
    "www.obei.com.cn-20261219-115042": ["page"],
    "www.ouyeel.com-20261219-113536": ["criteriaJson", "pageIndex"],
    "www.singlewindow.cn-20261219-214844": ["Data", "pageNo"],
    "zfcg.jxf.gov.cn-20261220-003035": ["currPage"],
    "epub.cnipa.gov.cn-20261220-000423": ["pageModel.pageNum"],
}
root = Path(r"D:\我的资料库\Desktop\瑞数测试")
for name, expected in real.items():
    d = root / name
    if not d.exists(): continue
    info = g.analyze_round(d)
    pg = info["paging"]
    print("real", name, "page=", pg.get("page"))
    assert pg.get("page") == expected, (name, pg)
print("real exports paging regression OK")
