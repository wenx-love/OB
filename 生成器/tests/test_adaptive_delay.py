# -*- coding: utf-8 -*-
import importlib.util
import io
import contextlib
import pathlib
import sys
import tempfile

repo = pathlib.Path(r'D:\我的资料库\Desktop\collector-repo')
sys.path.insert(0, str(repo))
sys.path.insert(0, __file__.rsplit("\\", 1)[0].rsplit("/", 1)[0])
from samples import sample
spec = importlib.util.spec_from_file_location('gen', str(repo / '生成采集器.py'))
g = importlib.util.module_from_spec(spec)
spec.loader.exec_module(g)
d = sample("www.creditchina.gov.cn")
if not (d / "round.json").is_file():
    print("SKIP: 缺少样本目录", d)
    raise SystemExit(0)
_tmpdir = tempfile.TemporaryDirectory(prefix="adaptive-delay-")
out = pathlib.Path(_tmpdir.name) / "proj"
g.generate(d, out, start_page=1, end_page=0)
t = (out / '运行代码' / '翻页获取数据.py').read_text(encoding='utf-8')
for line in t.splitlines():
    if line.startswith(('PAGE_DELAY', 'WAF_RETRY', 'PAGE_DELAY_MAX', 'PAGE_DELAY_STEPS')):
        print('generated:', line)

code_dir = out / '运行代码'
sys.path.insert(0, str(code_dir))
sys.modules.pop('common', None)
spec2 = importlib.util.spec_from_file_location('col16', str(code_dir / '翻页获取数据.py'))
col = importlib.util.module_from_spec(spec2)
spec2.loader.exec_module(col)


class R:
    def __init__(self, code, text=''):
        self.status_code = code
        self.text = text
        self.headers = {}
        self.content = b''


def run_case(label, seq):
    col._ACTIVE_PAGE_DELAY = None
    seq = list(seq)
    calls = []
    waits = []
    orig_fetch, orig_sleep = col.fetch_page_resp, col.time.sleep
    try:
        def fake_fetch(*a, **k):
            r = seq.pop(0)
            calls.append(r.status_code)
            return r
        col.fetch_page_resp = fake_fetch
        col.time.sleep = lambda s: waits.append(s)
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            resp = col.fetch_page_with_retry(None, None, {}, 'http://x')
        print('\n[' + label + '] final_status=', resp.status_code, 'calls=', calls,
              'waits=', waits, 'active_delay=', col.get_page_delay())
        print(buf.getvalue().strip())
        # verify page_sleep uses learned delay
        col.time.sleep = lambda s: waits.append(('sleep', s))
        orig_uniform = col.random.uniform
        col.random.uniform = lambda a, b: 0
        col.page_sleep()
        col.random.uniform = orig_uniform
        print('page_sleep recorded:', waits[-1])
        return resp.status_code, calls, waits, col.get_page_delay()
    finally:
        col.fetch_page_resp = orig_fetch
        col.time.sleep = orig_sleep


st1, calls1, waits1, delay1 = run_case('one 403 then 200', [R(403, '创宇盾提示您：当前访问已被云防御精准访问控制拦截。'), R(200, '{}')])
assert st1 == 200 and calls1 == [403, 200] and waits1[:1] == [8], (st1, calls1, waits1)
assert waits1[-1][0] == 'sleep' and waits1[-1][1] > 0.5, waits1[-1]
st2, calls2, waits2, delay2 = run_case('two 403 then 200', [R(403, '创宇盾'), R(429, ''), R(200, '{}')])
assert st2 == 200 and calls2 == [403, 429, 200] and waits2[:2] == [8, 16], (st2, calls2, waits2)
st3, calls3, waits3, delay3 = run_case('three 403 still block', [R(403, '创宇盾'), R(403, '创宇盾'), R(403, '创宇盾'), R(403, '创宇盾')])
assert st3 == 403 and len(calls3) == 4 and waits3[:3] == [8, 16, 30], (st3, calls3, waits3)
_tmpdir.cleanup()
print("ADAPTIVE DELAY TESTS PASSED")
