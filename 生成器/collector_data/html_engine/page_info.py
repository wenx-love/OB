"""只读解析 HTML 中的总数、页码和链接。"""
from .dom import (
    _HtmlNode,
    _html_re,
    html_class_tokens,
    html_iter_elements,
    html_text_of,
    parse_html_dom,
)


# --- 本地解析实现 ---
def html_total_count(html_text, root=None):
    """从 HTML 里找记录总数：按字段语义打分选最像“记录总数”的隐藏 input，排除页码/每页条数/总页数；
    再找页面文字里的「相关结果 N 个 / 共 N 条 / 找到 N 条」（不把“共 N 页”当记录数）。找不到返回 None。"""
    best = None
    for m in _html_re.finditer(r"<input\b[^>]*>", html_text or "", _html_re.I):
        tag = m.group(0)
        attrs = {}
        for am in _html_re.finditer(r'([\w:-]+)\s*=\s*(?:"([^"]*)"|\'([^\']*)\'|([^\s>]+))', tag):
            attrs[am.group(1).lower()] = am.group(2) if am.group(2) is not None else (am.group(3) if am.group(3) is not None else am.group(4))
        ident_raw = ((attrs.get("id") or "") + " " + (attrs.get("name") or "")).lower()
        ident = _html_re.sub(r"[^a-z0-9]", "", ident_raw)
        if not ident or "page" in ident:
            continue
        val = (attrs.get("value") or "").strip().replace(",", "")
        if not val.isdigit() or not (0 < int(val) < 10**9):
            continue
        sc = 0
        if ident in ("totalcount", "totalrecord", "totalrecords", "recordcount", "recordstotal",
                     "totalrows", "resultcount", "itemcount", "totalnum", "totalnumber", "totalcnt",
                     "datacount", "listcount", "rowcount", "totalhits", "totalresults", "counttotal",
                     "total", "sumcount"):
            sc += 100
        elif "total" in ident and _html_re.search(r"count|num|record|row|result|size|hit|sum", ident):
            sc += 90
        elif _html_re.search(r"record|row|result|item", ident) and _html_re.search(r"count|num|size|total", ident):
            sc += 75
        elif _html_re.search(r"count|hits|found|sum|num", ident):
            sc += 35
        if not sc:
            continue
        cand = (sc, int(val))
        if best is None or cand[0] > best[0] or (cand[0] == best[0] and cand[1] > best[1]):
            best = cand
    if root is None:
        root = parse_html_dom(html_text)
    txt = html_text_of(root)
    m = _html_re.search(r"(?:相关结果|搜索结果|检索结果|共找到|找到|共|总计|约有?)\s*[:：]?\s*([\d,]+)\s*(?:个|条|项|篇|份)", txt)
    text_val = None
    if m:
        v = m.group(1).replace(",", "")
        if v.isdigit() and int(v) > 0:
            text_val = int(v)
    # 2026-12-22 zbzx.lzjtu.edu.cn：隐藏 input name="endnum" value="12" 被当成总数（35 分），
    # 页面可见文字却是「共45条 2/5」。可见的「共 N 条」比弱语义隐藏字段可靠。
    if text_val is not None and (best is None or best[0] < 75):
        return text_val
    if best is not None:
        return best[1]
    return text_val


_HTML_PAGE_NEXT_TEXTS = {"下一页", "下页", "next", "next page", "›", "»", "→", ">"}
_HTML_PAGE_LAST_TEXTS = {"尾页", "末页", "最后一页", "last", "end"}
_HTML_PAGE_PREV_TEXTS = {"首页", "第一页", "上一页", "上页", "first", "prev", "previous", "«", "‹", "<", "←"}
_HTML_PAGE_FIRST_TEXTS = {"首页", "第一页", "first", "«", "<<"}
_HTML_PAGE_TOKENS = {"next", "nextpage", "next-page", "page-next", "pager-next", "first", "firstpage", "first-page", "page-first",
                     "prev", "prevpage", "prev-page", "previous", "page-prev", "pager-prev", "page", "pages", "pager", "pagination", "pagelist",
                     "p_first", "p_prev", "p_next", "p_last", "p_no", "p_no_d", "p_pages"}


def html_pagination_links(html_text, base_url="", root=None):
    """从静态 HTML 列表的分页链接里找「首页」「下一页」的绝对地址（不写死站点/类名）。

    常见写法都覆盖：<a rel="next">、<a class="Next">下页</a>、文字 下一页/下页/Next/›/» 等；
    首页同理（首页/第一页/first，或 rel=first）。找不到返回空字符串。
    只认带分页标记的链接，不把导航栏里的「首页」当分页。返回 {"first": url, "next": url}。
    """
    if root is None:
        root = parse_html_dom(html_text)
    import urllib.parse as _up
    first_cands, next_cands = [], []

    def abs_url(href):
        try:
            u = _up.urljoin(base_url or "", href)
            p = _up.urlparse(u)
            if p.scheme not in ("http", "https") or not p.netloc:
                return ""
            netloc = p.netloc
            if (p.scheme == "https" and p.port == 443) or (p.scheme == "http" and p.port == 80):
                netloc = p.hostname or netloc
            return _up.urlunparse(p._replace(netloc=netloc, fragment=""))
        except Exception:
            return ""

    def tile_tokens(n):
        """链接自己 + 父/祖父节点的 class/rel（很多站把分页标记写在包链接的 span 上，如 span.p_next > a）。"""
        toks, rels = set(), set()
        cur = n
        for _ in range(3):
            if cur is None or not isinstance(cur, _HtmlNode):
                break
            toks |= set(x.lower() for x in html_class_tokens(cur))
            rels |= set(x.lower() for x in (cur.attrs.get("rel") or "").split())
            cur = cur.parent
        return toks, rels

    for n in html_iter_elements(root):
        if n.tag != "a":
            continue
        href = (n.attrs.get("href") or "").strip()
        if href and (href.startswith("#") or _html_re.match(r"^\s*(?:javascript:|mailto:|tel:|data:)", href, _html_re.I)):
            href = ""
        # 2026-12-22 www.cebbank.com：分页 <a> 不写 href，地址放在 tagname 属性和 onclick 参数里
        if not href:
            for attr in ("tagname", "data-href", "data-url", "data-link"):
                v = (n.attrs.get(attr) or "").strip()
                if v and not v.startswith("[") and (v.startswith("/") or v.startswith("http://") or v.startswith("https://") or _html_re.search(r"\.s?html?($|[?#])", v, _html_re.I)):
                    href = v
                    break
        if not href:
            oc = n.attrs.get("onclick") or ""
            for q in _html_re.findall(r"""['"]([^'"]+)['"]""", oc):
                q = q.strip()
                if q and (q.startswith("/") or q.startswith("http://") or q.startswith("https://") or _html_re.search(r"\.s?html?($|[?#])", q, _html_re.I)):
                    href = q
                    break
        if not href:
            continue
        url = abs_url(href)
        if not url:
            continue
        text = _html_re.sub(r"\s+", " ", html_text_of(n)).strip()
        tl = text.lower()
        tokens, rels = tile_tokens(n)
        if "disabled" in tokens or any("disabled" in x for x in tokens):
            continue
        # 下一页：文字匹配优先于只靠 class（同一页里 class=Next 的还可能有「尾页」）
        if "next" in rels:
            next_cands.append((100, url))
        elif tl in _HTML_PAGE_NEXT_TEXTS or tl.startswith("下一页") or tl.startswith("下页"):
            if not any(x in tl for x in ("尾页", "末页", "最后一页", "上一页", "上页", "首页")):
                next_cands.append((90, url))
        elif tokens & {"next", "nextpage", "next-page", "page-next", "pager-next", "p_next"}:
            if tl not in _HTML_PAGE_LAST_TEXTS and tl not in _HTML_PAGE_PREV_TEXTS and tl not in {"尾页", "末页", "最后一页"}:
                next_cands.append((50, url))
        # 首页：必须是分页控件里的链接（带 class/rel 分页标记，自己或外层 span 上有），避免认成站点导航的「首页」
        if "first" in rels:
            first_cands.append((100, url))
        elif tl in _HTML_PAGE_FIRST_TEXTS and (tokens & _HTML_PAGE_TOKENS or rels & {"prev", "first"}):
            first_cands.append((90, url))
        elif tokens & {"first", "firstpage", "first-page", "page-first", "p_first"} and tl not in _HTML_PAGE_LAST_TEXTS:
            first_cands.append((60, url))

    def pick(cands):
        if not cands:
            return ""
        return max(cands, key=lambda x: x[0])[1]

    return {"first": pick(first_cands), "next": pick(next_cands)}


def html_pagination_pages(html_text, base_url="", root=None):
    """从分页控件（页码 1..N、当前页、共 N 页）里取最大页数；找不到返回 0。
    页码必须在分页上下文里（自己或父/祖父带 page/pager/p_no/p_first/p_next 等 class/rel），
    不会把正文里的年份、数量当页码。"""
    if root is None:
        root = parse_html_dom(html_text)
    mx = 0
    for n in html_iter_elements(root):
        if n.tag not in ("a", "span", "strong", "b", "em"):
            continue
        text = html_text_of(n).strip()
        if not _html_re.fullmatch(r"\d{1,6}", text):
            continue
        toks, rels = set(), set()
        cur = n
        is_ctx = False
        for _ in range(4):
            if cur is None or not isinstance(cur, _HtmlNode):
                break
            toks |= set(x.lower() for x in html_class_tokens(cur))
            rels |= set(x.lower() for x in (cur.attrs.get("rel") or "").split())
            cur = cur.parent
        if rels & {"next", "prev", "first", "last"}:
            is_ctx = True
        elif any(_html_re.search(r"page|pager|paging|p_no|p_num|p_page|p_pages|p_first|p_next|p_prev|p_last|this-page|current|cur", t)
                 for t in toks):
            is_ctx = True
        if not is_ctx:
            continue
        v = int(text)
        if 1 <= v <= 100000 and v > mx:
            mx = v
    # 2026-12-22 www.cebbank.com：总页数写在隐藏 input 的 totalpage 属性里（不是 value）
    if html_text:
        for m in _html_re.finditer(r"<input\b[^>]*>", html_text, _html_re.I):
            tag = m.group(0)
            for am in _html_re.finditer(r'\b(totalpage|totalpages|pagecount|maxpage|total_page|page_count)\s*=\s*["\']?(\d{1,6})', tag, _html_re.I):
                v = int(am.group(2))
                if 1 <= v <= 100000 and v > mx:
                    mx = v
    # 分页链接所在容器里的「当前页 / 总页数」（如 1 / 161）
    if not mx:
        for n in html_iter_elements(root):
            if n.tag != "a":
                continue
            tl = (_html_re.sub(r"\s+", " ", html_text_of(n)).strip()).lower()
            if tl not in _HTML_PAGE_NEXT_TEXTS and tl not in _HTML_PAGE_PREV_TEXTS and not tl.startswith("下一页"):
                continue
            p = n.parent
            for _ in range(3):
                if p is None or not isinstance(p, _HtmlNode):
                    break
                mt = _html_re.search(r"(\d{1,6})\s*/\s*(\d{1,6})", html_text_of(p))
                if mt:
                    cur_v, all_v = int(mt.group(1)), int(mt.group(2))
                    if 0 < cur_v <= all_v <= 100000:
                        mx = all_v
                        break
                p = p.parent
            if mx:
                break
    if not mx:
        txt = html_text_of(root)
        m = _html_re.search(r"共\s*(\d+)\s*页", txt)
        if m and m.group(1).isdigit():
            mx = int(m.group(1))
    return mx
