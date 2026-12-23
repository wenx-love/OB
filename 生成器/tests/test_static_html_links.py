# -*- coding: utf-8 -*-
"""静态 HTML 列表（zbzx.lzjtu.edu.cn 2026-12-22）回归：
1) jQuery 改名成 j.min.js（URL 没有 jquery）按内容签名跳过，避免 iv8 原生崩溃；
2) 隐藏 input endnum=12 不能盖过页面可见的「共45条」；
3) 分页链接识别首页/下一页（不把导航栏的「首页」当分页）。
"""
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from html_list import HTML_LIB
from templates import COMMON_T

ns = {}
exec(compile(HTML_LIB, "<html_list_lib>", "exec"), ns)
total_fn = ns["html_total_count"]
links_fn = ns["html_pagination_links"]
pages_fn = ns["html_pagination_pages"]

sample = (
    '<html><body><nav><a href="../../index.htm">首页</a></nav>'
    '<div class="listmain"><ul>'
    '<li><a href="../../info/1.htm">测试公告一</a><p>[2026年08月23日]</p></li>'
    '<li><a href="../../info/2.htm">测试公告二</a><p>[2026年07月23日]</p></li>'
    '</ul></div>'
    '<input type="hidden" name="endnum" value="12">'
    '<table><tr><td>共45条&nbsp;&nbsp;2/5</td><td>'
    '<a href="../gcl.htm" class="Prev">首页</a>'
    '<a href="../gcl.htm" class="Prev">上页</a>'
    '<a href="3.htm" class="Next">下页</a>'
    '<a href="1.htm" class="Next">尾页</a>'
    '</td></tr></table></body></html>'
)
assert total_fn(sample) == 45, total_fn(sample)
links = links_fn(sample, "https://zbzx.lzjtu.edu.cn:443/zbxx/gcl/4.htm")
assert links == {
    "first": "https://zbzx.lzjtu.edu.cn/zbxx/gcl.htm",
    "next": "https://zbzx.lzjtu.edu.cn/zbxx/gcl/3.htm",
}, links

last_page = (
    '<html><body><a href="../gcl.htm" class="Prev">首页</a>'
    '<span class="NextDisabled">下页</span></body></html>'
)
assert links_fn(last_page, "https://zbzx.lzjtu.edu.cn/zbxx/gcl/1.htm")["next"] == ""

# www.chinadegrees.cn：分页标记在父级 span 上（p_first / p_next），页码 1..7，当前页 p_no_d=2
degrees_html = (
    '<html><body><div class="pb_sys_common"><span class="p_pages">'
    '<span class="p_first p_fun"><a href="../xwdt.htm">首页</a></span>'
    '<span class="p_prev p_fun"><a href="../xwdt.htm">上页</a></span>'
    '<span class="p_no"><a href="../xwdt.htm">1</a></span><span class="p_no_d">2</span>'
    '<span class="p_no"><a href="5.htm">3</a></span><span class="p_no"><a href="4.htm">4</a></span>'
    '<span class="p_no"><a href="3.htm">5</a></span><span class="p_dot">...</span>'
    '<span class="p_no"><a href="1.htm">7</a></span>'
    '<span class="p_next p_fun"><a href="5.htm">下页</a></span>'
    '<span class="p_last p_fun"><a href="1.htm">尾页</a></span>'
    '</span></div></body></html>'
)
dlinks = links_fn(degrees_html, "https://www.chinadegrees.cn/xwdt/6.htm")
assert dlinks == {
    "first": "https://www.chinadegrees.cn/xwdt.htm",
    "next": "https://www.chinadegrees.cn/xwdt/5.htm",
}, dlinks
assert pages_fn(degrees_html) == 7, pages_fn(degrees_html)
# 正文里的年份/数字不靠分页 class 不会被当页码
assert pages_fn("<html><body><span class='year'>2026</span><b>12345</b></body></html>") == 0

# www.cebbank.com：下一页没有 href，地址在 tagname/onclick 里；总页数在隐藏 input 的 totalpage 属性
ceb_html = (
    '<html><body><div id="ceb_fy">'
    '<a tagname="[PREVIOUSPAGE]" class="">上一页</a>'
    '<font>1 / 161</font>'
    '<a onclick="queryArticleByCondition(this,\'/site/ceb/gddt/xnxw52/093f0b2a-2.html\')" '
    'tagname="/site/ceb/gddt/xnxw52/093f0b2a-2.html" class="pagingNormal">下一页</a>'
    '</div><input type="hidden" name="article_paging_list_hidden" totalpage="161"></body></html>'
)
clinks = links_fn(ceb_html, "https://www.cebbank.com/site/ceb/gddt/xnxw52/093f0b2a-1.html")
assert clinks["next"] == "https://www.cebbank.com/site/ceb/gddt/xnxw52/093f0b2a-2.html", clinks
assert pages_fn(ceb_html) == 161, pages_fn(ceb_html)

# 从 COMMON_T 里取跳过脚本的规则（生成后的 common.py 与这里同源）
m = re.search(r"SKIP_SCRIPT_RE = .*?(?=\n\ndef build_environment)", COMMON_T.template, re.S)
assert m, "COMMON_T 里找不到 SKIP_SCRIPT_RE / should_skip_script"
sn = {"re": re}
exec(m.group(0), sn)
skip = sn["should_skip_script"]
assert skip("https://example.test/js/j.min.js", "!function(a,b){...jQuery requires a window with a document...}") is True
assert skip("https://example.test/js/protect.js", "var $_ts = {}; function _$jz() {}") is False
assert skip("https://example.test/js/jquery-3.6.min.js", "/*! jQuery JavaScript Library v3.6.0 */") is True


print("static HTML pagination / total / script sniff: OK")
