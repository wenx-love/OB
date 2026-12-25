# -*- coding: utf-8 -*-
import importlib.util, sys, io, json, tempfile, atexit
from pathlib import Path
sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding="utf-8", errors="replace")
REPO = Path(r"D:\我的资料库\Desktop\collector-repo")
sys.path.insert(0, str(REPO))
sys.path.insert(0, __file__.rsplit("\\", 1)[0].rsplit("/", 1)[0])
from samples import sample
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

# 回归：真实导出件的分页识别保持不变（按域名取最新一份导出）
real = {
    "datasearch.nmpa.gov.cn": ["pageNum"],
    "ec.chng.com.cn": ["start"],
    "ecp.sgcc.com.cn": ["index"],
    "eps.cntaiping.com": ["pageNo"],
    "epub.cnipa.gov.cn": ["pageModel.pageNum"],
    "ggzyjy.gansu.gov.cn": ["pageNum"],
    "qikan.cqvip.com": ["searchParamModel", "PageNum"],
    "www.chinaunicombidding.cn": ["pageNo"],
    # 2026-12-24 的导出点开的是页面文档本身：静态列表页，按页面链接翻页，不该编出接口页码字段
    "www.creditchina.gov.cn": None,
    # 样例请求体里 page=1 恒定、searchRequestVo.pageNum=2 是当时所在页
    "www.obei.com.cn": ["searchRequestVo", "pageNum"],
    "www.ouyeel.com": ["criteriaJson", "pageIndex"],
    "www.singlewindow.cn": ["Data", "pageNo"],
    "zfcg.jxf.gov.cn": ["currPage"],
}
checked = 0
for host, expected in real.items():
    d = sample(host)
    if not d.exists():
        print("real", host, "没有导出件，未检查")
        continue
    info = g.analyze_round(d)
    pg = info["paging"]
    print("real", host, "page=", pg.get("page"))
    assert pg.get("page") == expected, (host, pg)
    checked += 1
print(f"real exports paging regression OK（{checked}/{len(real)}）")
