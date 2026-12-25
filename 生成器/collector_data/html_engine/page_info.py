"""只读解析 HTML 中的总数、页码和链接。"""
from .dom import (
    _HtmlNode,
    _html_re,
    html_class_tokens,
    html_iter_elements,
    html_normalize_url,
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
        # 2026-12-23 wwj.gansu.gov.cn：「到第 [2] 页」跳转框 <input id="pnum" value="2">
        # 含 num 会命中下面的弱语义打分，但它是页码不是记录总数
        if _html_re.fullmatch(r"(?:p|pg|jump|skip|go|to)(?:num|no|idx|index)", ident):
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
    if text_val is not None:
        return text_val
    # 2026-12-24：jQuery 分页插件的 total 是记录总数，除以 numberPage（每页条数）才是总页数
    js_cfg = _js_paging_config(html_text)
    if js_cfg:
        return js_cfg["total"]
    return None


def _js_pager_info(html_text, base_url=""):
    """识别脚本里写死的分页变量或分页初始化调用：
    var pageCount = 15; var _sPageName = "index"; var _sPageExt = "html";
    createPageHTML(100, 1, "index", "html");   # 总页数、当前 0-based 页索引、文件名、扩展名
    第 1 页是 <name>.<ext>，第 N(>=2) 页是 <name>_<N-1>.<ext>（current 由 base_url 文件名或 pageIndex 推出）。
    返回 {"pages", "current", "first", "next", "prev"}；认不出返回 None。"""
    import urllib.parse as _js_up
    text = html_text or ""
    m_cnt = _html_re.search(r"\bpageCount\s*=\s*[\"']?(\d{1,6})", text)
    m_name = _html_re.search(r"\b_sPageName\s*=\s*[\"']([^\"']+)[\"']", text)
    m_ext = _html_re.search(r"\b_sPageExt\s*=\s*[\"']([^\"']+)[\"']", text)
    call_hint = None
    if m_cnt and m_name and m_ext:
        pages = int(m_cnt.group(1))
        name, ext = m_name.group(1).strip(), m_ext.group(1).strip().lstrip(".")
    else:
        # 2026-12-24 www.creditchina.gov.cn：CMS 分页脚本 createPageHTML(100, 1, "index", "html")，
        # 页面里的 <script> 由浏览器 document.write 生成页码；服务端原始 HTML 只有这个调用。
        m_call = _html_re.search(
            r"""createPageHTML\s*\(\s*(\d{1,8})\s*,\s*(\d{1,6})\s*,\s*['"]([^'"]+)['"]\s*,\s*['"]([^'"]+)['"]\s*\)""",
            text, _html_re.I)
        if not m_call:
            return None
        pages = int(m_call.group(1))
        call_hint = int(m_call.group(2))
        name, ext = m_call.group(3).strip(), m_call.group(4).strip().lstrip(".")
    if not (1 <= pages <= 100000):
        return None
    if not name or not ext or "/" in name or "/" in ext or "\\" in name or "\\" in ext:
        return None
    cur = call_hint + 1 if call_hint is not None else 0
    if not cur or cur > pages:
        cur = 1
    sp = _js_up.urlsplit(html_normalize_url(base_url or ""))
    has_base = sp.scheme in ("http", "https") and bool(sp.netloc)
    if not has_base:
        # analyze_round 只读本地 seed.html 时没有当前页基址；页数仍然有效，链接留给运行时补。
        return {"pages": pages, "current": cur, "first": "", "next": "", "prev": ""}
    dir_path = sp.path.rsplit("/", 1)[0] + "/" if "/" in sp.path else "/"

    def page_file(n):
        return (name + "." + ext) if n <= 1 else (name + "_" + str(n - 1) + "." + ext)

    def page_url(n):
        return _js_up.urlunsplit((sp.scheme, sp.netloc, dir_path + page_file(n), "", ""))

    base_name = sp.path.rsplit("/", 1)[-1]
    cur = 0
    if base_name == page_file(1):
        cur = 1
    else:
        m_cur = _html_re.fullmatch(_html_re.escape(name) + r"_(\d+)\." + _html_re.escape(ext), base_name)
        if m_cur:
            cur = int(m_cur.group(1)) + 1
    if not cur:
        if call_hint is not None:
            cur = call_hint + 1
        else:
            m_idx = _html_re.search(r"\bpageIndex\s*=\s*[\"']?(\d{1,6})", text)
            if m_idx:
                cur = int(m_idx.group(1)) + 1
    if not cur or cur > pages:
        cur = 1
    return {"pages": pages, "current": cur, "first": page_url(1),
            "next": page_url(cur + 1) if cur < pages else "",
            "prev": page_url(cur - 1) if cur > 1 else ""}


_HTML_PAGE_NEXT_TEXTS = {"下一页", "下页", "next", "next page", "›", "»", "→", ">"}
_HTML_PAGE_LAST_TEXTS = {"尾页", "末页", "最后一页", "last", "end"}
_HTML_PAGE_PREV_TEXTS = {"首页", "第一页", "上一页", "上页", "first", "prev", "previous", "«", "‹", "<", "←"}
_HTML_PAGE_FIRST_TEXTS = {"首页", "第一页", "first", "«", "<<"}
_HTML_PAGE_TOKENS = {"next", "nextpage", "next-page", "page-next", "pager-next", "first", "firstpage", "first-page", "page-first",
                     "prev", "prevpage", "prev-page", "previous", "page-prev", "pager-prev", "page", "pages", "pager", "paging", "pagination", "pagelist",
                     "p_first", "p_prev", "p_next", "p_last", "p_no", "p_no_d", "p_pages"}


def html_pagination_links(html_text, base_url="", root=None):
    """从静态 HTML 列表的分页链接里找「首页」「下一页」的绝对地址（不写死站点/类名）。

    常见写法都覆盖：<a rel="next">、<a class="Next">下页</a>、文字 下一页/下页/Next/›/» 等；
    首页同理（首页/第一页/first，或 rel=first）。找不到返回空字符串。
    只认带分页标记的链接，不把导航栏里的「首页」当分页。返回 {"first": url, "next": url}。
    认不出首页时，能往回找第 1 页就另给 "back"：和翻页链接挨在一起的页码 1，没有页码 1 就用「上一页」。
    """
    if root is None:
        root = parse_html_dom(html_text)
    import urllib.parse as _up
    first_cands, next_cands, prev_cands = [], [], []
    numeric_first = ""

    def abs_url(href):
        try:
            u = html_normalize_url(_up.urljoin(base_url or "", href))
            p = _up.urlparse(u)
            if p.scheme not in ("http", "https") or not p.netloc:
                return ""
            return _up.urlunparse(p._replace(fragment=""))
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

    def link_url(n):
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
        return abs_url(href) if href else ""

    def link_text(n):
        return _html_re.sub(r"\s+", " ", html_text_of(n)).strip().lower()

    def link_group(n):
        """和链接 n 挨在一起的一组链接（分页条）：往上最多 3 层，取第一个含 2 个以上链接的容器。"""
        cur = n.parent
        for _ in range(3):
            if cur is None or cur.tag in ("#root", "html", "body"):
                break
            links = [x for x in html_iter_elements(cur) if x.tag == "a"]
            if len(links) > 1:
                return links if len(links) <= 40 else []
            cur = cur.parent
        return []

    for n in html_iter_elements(root):
        if n.tag != "a":
            continue
        url = link_url(n)
        if not url:
            continue
        tl = link_text(n)
        tokens, rels = tile_tokens(n)
        if "disabled" in tokens or any("disabled" in x for x in tokens):
            continue
        # 下一页：文字匹配优先于只靠 class（同一页里 class=Next 的还可能有「尾页」）
        if "next" in rels:
            next_cands.append((100, url, n))
        elif tl in _HTML_PAGE_NEXT_TEXTS or tl.startswith("下一页") or tl.startswith("下页"):
            if not any(x in tl for x in ("尾页", "末页", "最后一页", "上一页", "上页", "首页")):
                next_cands.append((90, url, n))
        elif tokens & {"next", "nextpage", "next-page", "page-next", "pager-next", "p_next"}:
            if tl not in _HTML_PAGE_LAST_TEXTS and tl not in _HTML_PAGE_PREV_TEXTS and tl not in {"尾页", "末页", "最后一页"}:
                next_cands.append((50, url, n))
        # 上一页：只用来往回找第 1 页。‹ < 这类符号常是轮播箭头，不认
        if "prev" in rels:
            prev_cands.append((100, url, n))
        elif tl.startswith(("上一页", "上页")) or tl in ("prev", "previous"):
            prev_cands.append((90, url, n))
        # 首页：必须是分页控件里的链接（带 class/rel 分页标记，自己或外层 span 上有），避免认成站点导航的「首页」
        in_pager_ctx = bool(tokens & _HTML_PAGE_TOKENS or rels & {"prev", "next", "first", "last"})
        if not in_pager_ctx:
            in_pager_ctx = any(_html_re.search(
                r"page|pager|paging|p_no|p_num|p_page|p_pages|p_first|p_next|p_prev|p_last", t) for t in tokens)
        if tl == "1" and in_pager_ctx and not numeric_first:
            # 数字分页只显示 1..N 时，页码 1 的链接就是首页（如 csc 从中间页开始抓时回退到首页）
            numeric_first = url
        if "first" in rels:
            first_cands.append((100, url))
        elif tl in _HTML_PAGE_FIRST_TEXTS and (tokens & _HTML_PAGE_TOKENS or rels & {"prev", "first"}):
            first_cands.append((90, url))
        elif tokens & {"first", "firstpage", "first-page", "page-first", "p_first"} and tl not in _HTML_PAGE_LAST_TEXTS:
            first_cands.append((60, url))

    def best(cands):
        return max(cands, key=lambda x: x[0]) if cands else None

    def pick(cands):
        return best(cands)[1] if cands else ""

    js_info = _js_pager_info(html_text, base_url) or {}
    first = pick(first_cands) or js_info.get("first", "") or numeric_first
    result = {"first": first, "next": pick(next_cands) or js_info.get("next", "")}
    if not first:
        # 2026-12-24 fyy.sdfyy.cn：页码 1 和「下一页」并排，但分页 class 在往上第三层；
        # www.cebbank.com：没有首页和页码，只有「上一页」
        host = _up.urlsplit(base_url or "").netloc.lower()
        ones = []
        for cand in (best(next_cands), best(prev_cands)):
            if cand and (cand[0] == 100 or _html_re.search(r"页|next|prev", link_text(cand[2]))):
                ones += [link_url(a) for a in link_group(cand[2]) if link_text(a) == "1"]
        for url in ones + [pick(prev_cands)]:
            if url and (not host or _up.urlsplit(url).netloc.lower() == host):
                result["back"] = url
                break
    return result


def _js_paging_config(html_text):
    """识别 jQuery 分页插件配置，如 $("#page").paging({total:39, numberPage:10, activePage:2})。
    total 是记录总数，numberPage 是每页条数，总页数要向上取整。"""
    best = None
    for m in _html_re.finditer(r"(?:\.\s*paging|\bpaging)\s*\(\s*\{([^{}]*)\}", html_text or "", _html_re.S | _html_re.I):
        block = m.group(1)
        mt = _html_re.search(r"\btotal\s*:\s*(\d{1,8})", block)
        mp = _html_re.search(r"\bnumberPage\s*:\s*(\d{1,6})", block)
        ma = _html_re.search(r"\bactivePage\s*:\s*(\d{1,6})", block)
        if not (mt and mp and ma):
            continue
        total, per = int(mt.group(1)), int(mp.group(1))
        if not (0 < total <= 10**8 and 1 <= per <= 100000):
            continue
        pages = (total + per - 1) // per
        if 1 <= pages <= 100000:
            cand = {"total": total, "perPage": per, "activePage": int(ma.group(1)), "pages": pages}
            if best is None or pages > best["pages"]:
                best = cand
    return best


def html_pagination_current(html_text, base_url="", root=None):
    """从分页控件里读当前页码（active/current 标记、当前页无链接数字或 JS 分页器当前页）；找不到返回 0。
    用于判断「下一页指回当前页」时是否已经到页面声明的末页，避免从中间页开始抓被误判成 page_loop。"""
    if root is None:
        root = parse_html_dom(html_text)
    js_info = _js_pager_info(html_text, base_url)
    if js_info and js_info.get("current"):
        return int(js_info["current"])
    js_cfg = _js_paging_config(html_text)
    if js_cfg and js_cfg.get("activePage"):
        return int(js_cfg["activePage"])
    cur = 0
    for n in html_iter_elements(root):
        if n.tag not in ("a", "span", "strong", "b", "em"):
            continue
        text = html_text_of(n).strip()
        if not _html_re.fullmatch(r"\d{1,6}", text):
            continue
        v = int(text)
        if not (1 <= v <= 100000):
            continue
        toks, rels = set(), set()
        is_ctx = False
        node = n
        for _ in range(3):
            if node is None or not isinstance(node, _HtmlNode):
                break
            toks |= {x.lower() for x in html_class_tokens(node)}
            rels |= {x.lower() for x in (node.attrs.get("rel") or "").split()}
            nid = str(node.attrs.get("id") or "").lower()
            if nid:
                toks.add(nid)
                toks |= {p for p in _html_re.split(r"[-_\s]+", nid) if p}
            if node is n:
                ac = str(node.attrs.get("aria-current") or "").lower()
                if ac in ("page", "true", "1"):
                    is_ctx = True
            node = node.parent
        for t in toks:
            if (_html_re.search(r"page|pager|paging|p_no|p_num|p_page|p_pages|p_first|p_next|p_prev|p_last|this-page|current|cur|active", t)
                    or t in ("p_no_d",)):
                is_ctx = True
                break
        if not is_ctx:
            continue
        marked = any(
            ("active" in t or "current" in t or "selected" in t or t in ("cur", "on", "now", "p_no_d", "this-page", "thispage"))
            for t in toks)
        if not marked and n.tag in ("strong", "b", "em") and not (n.parent and n.parent.tag == "a"):
            marked = True
        if marked and v > cur:
            cur = v
    return cur


def html_pagination_pages(html_text, base_url="", root=None):
    """从分页控件（页码 1..N、当前页、共 N 页）里取最大页数；找不到返回 0。
    页码必须在分页上下文里（自己或父/祖父带 page/pager/p_no/p_first/p_next 等 class/rel），
    不会把正文里的年份、数量当页码。"""
    if root is None:
        root = parse_html_dom(html_text)
    js_info = _js_pager_info(html_text, base_url)
    js_cfg = _js_paging_config(html_text)
    mx = max(js_info["pages"] if js_info else 0, js_cfg["pages"] if js_cfg else 0)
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
