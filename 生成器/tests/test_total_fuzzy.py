# -*- coding: utf-8 -*-
import importlib.util, sys, io, json, tempfile
from pathlib import Path
sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding="utf-8", errors="replace")
# load pick_total_found from generated ouyeel project after regeneration? read template via generate fresh
REPO = Path(r"D:\我的资料库\Desktop\collector-repo")
sys.path.insert(0, str(REPO))
spec = importlib.util.spec_from_file_location("gen", str(REPO / "生成采集器.py"))
g = importlib.util.module_from_spec(spec); spec.loader.exec_module(g)
rd = Path(r"D:\我的资料库\Desktop\瑞数测试\www.ouyeel.com-20261219-113536")
_tmpdir = tempfile.TemporaryDirectory(prefix="total-fuzzy-")
out = Path(_tmpdir.name) / "proj"
info = g.analyze_round(rd); g.generate(rd, out, info=info)
sys.path.insert(0, str(out / "运行代码"))
spec2 = importlib.util.spec_from_file_location("collector_t", str(out / "运行代码" / "翻页获取数据.py"))
m = importlib.util.module_from_spec(spec2); spec2.loader.exec_module(m)
cases = [
    ({"totalCount": 100, "shopCount": 56}, 10, 100),
    ({"shopCount": 56, "items": [1]*10}, 10, 56),
    ({"goodsCount": 25}, 10, 25),
    ({"pageCount": 5, "totalPage": 5, "pageSize": 10, "rows": [1]*10}, 10, None),
    ({"shopCount": 3, "rows": [1]*10}, 10, None),
    ({"data": {"resultCount": 33}}, 10, 33),
]
for obj, rl, exp in cases:
    got = m.pick_total_found(obj, rows_len=rl)
    print(obj, "->", got, "exp", exp)
    assert got == exp
# generated ouyeel's actual sample
sec = json.loads((rd / "round.secret.json").read_text(encoding="utf-8"))
s = next(x for x in sec["observedSamples"] if x["path"] == "/search-ng/queryResource/queryShop")
payload = json.loads(s["response"])
rows = m.pick_rows(payload)
print("ouyeel actual rows:", len(rows), "total:", m.pick_total_found(payload, rows_len=len(rows)))
assert m.pick_total_found(payload, rows_len=len(rows)) == 56
print("PICK TOTAL FUZZY TESTS PASSED")
