"""HTML 节点、文本、日期与标题工具。"""


# --- 本地解析实现 ---
# ==================== 通用 HTML 列表解析（标准库，无第三方依赖） ====================
import re as _html_re
from html.parser import HTMLParser as _HtmlParser

_HTML_VOID = {"area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"}
_HTML_SKIP_TEXT = {"script", "style", "noscript", "template"}
_HTML_BLOCK = {"address", "article", "aside", "blockquote", "br", "dd", "div", "dl", "dt", "fieldset", "figcaption",
               "figure", "footer", "form", "h1", "h2", "h3", "h4", "h5", "h6", "header", "hr", "li", "main", "nav",
               "ol", "p", "pre", "section", "table", "tbody", "td", "tfoot", "th", "thead", "tr", "ul"}
_HTML_RECORD_TAGS = {"div", "li", "tr", "article", "section", "dd", "dt", "p", "td", "figure", "dl"}
_HTML_TITLE_TAGS = {"h1", "h2", "h3", "h4", "h5", "h6", "strong", "b"}
_HTML_TITLE_CLASS_RE = _html_re.compile(
    r"(?:^|[-_ ])(?:title|tit|headline|heading|subject|caption|article[-_]?name|news[-_]?title)(?:$|[-_ ])",
    _html_re.I)
_HTML_DATE_RE = _html_re.compile(r"(?<!\d)((?:19|20)\d{2})\s*([-/.年])\s*(\d{1,2})\s*[-/.月]\s*(\d{1,2})\s*日?(?!\d)")
_HTML_JUNK_HREF = _html_re.compile(r"^\s*(?:javascript:|#|mailto:|tel:)", _html_re.I)


def html_normalize_url(url):
    """去掉 http/https 默认端口（:80 / :443），把等价链接统一后再用于记录和跨页去重。"""
    import urllib.parse as _up
    if not isinstance(url, str):
        return url
    s = url.strip()
    if not s:
        return url
    try:
        sp = _up.urlsplit(s)
        scheme = sp.scheme.lower()
        if scheme not in ("http", "https") or not sp.netloc:
            return s
        port = sp.port
        default = 443 if scheme == "https" else 80
        if port != default:
            return s
        host = sp.hostname or ""
        if ":" in host and not host.startswith("["):
            host = "[" + host + "]"
        userinfo = ""
        if sp.username is not None:
            userinfo = sp.username + (":" + sp.password if sp.password is not None else "") + "@"
        return _up.urlunsplit((sp.scheme, userinfo + host, sp.path, sp.query, sp.fragment))
    except Exception:
        return s


def html_find_date(text):
    """在文本里找第一个合法日期（校验月份/天数/闰年，避免 2026-45-95 或 2026-12-12345 被截断）。"""
    for m in _HTML_DATE_RE.finditer(text or ""):
        y, mo, d = int(m.group(1)), int(m.group(3)), int(m.group(4))
        if not (1 <= mo <= 12 and 1 <= d <= 31):
            continue
        if mo in (4, 6, 9, 11) and d > 30:
            continue
        if mo == 2:
            leap = (y % 4 == 0 and (y % 100 != 0 or y % 400 == 0))
            if d > (29 if leap else 28):
                continue
        return m.group(0).strip()
    return ""


def html_is_date_only(text):
    t = (text or "").strip()
    return bool(t) and html_find_date(t) == t
_HTML_HINT_BAD = _html_re.compile(
    r"(?:^|[-_ ])(?:nav|menu|header|footer|breadcrumb|crumb|pagination|pager|paging|sidebar|banner|copyright|advert|ads?|hotword|hot-word|related|recommend|rank)(?:$|[-_ ])",
    _html_re.I)


class _HtmlNode:
    __slots__ = ("tag", "attrs", "children", "parent")

    def __init__(self, tag, attrs, parent=None):
        self.tag = tag
        self.attrs = attrs
        self.children = []
        self.parent = parent


class _HtmlTreeBuilder(_HtmlParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.root = _HtmlNode("#root", {}, None)
        self.cur = self.root

    def handle_starttag(self, tag, attrs):
        tag = str(tag).lower()
        node = _HtmlNode(tag, {str(k).lower(): (v or "") for k, v in attrs}, self.cur)
        self.cur.children.append(node)
        if tag not in _HTML_VOID:
            self.cur = node

    def handle_startendtag(self, tag, attrs):
        tag = str(tag).lower()
        self.cur.children.append(_HtmlNode(tag, {str(k).lower(): (v or "") for k, v in attrs}, self.cur))

    def handle_endtag(self, tag):
        tag = str(tag).lower()
        cur = self.cur
        while cur is not None and cur.tag != tag:
            cur = cur.parent
        if cur is not None and cur.parent is not None:
            self.cur = cur.parent

    def handle_data(self, data):
        if data:
            self.cur.children.append(data)


def parse_html_dom(text):
    b = _HtmlTreeBuilder()
    try:
        b.feed(text or "")
        b.close()
    except Exception:
        pass
    return b.root


def html_class_tokens(node):
    return tuple(sorted(set((node.attrs.get("class") or "").split())))


def html_iter_elements(node):
    stack = [node]
    while stack:
        n = stack.pop()
        if isinstance(n, _HtmlNode):
            if n.tag != "#root":
                yield n
            stack.extend(reversed(n.children))


def html_text_of(node, max_nodes=8000):
    """可见文字：块级元素之间加空格，行内元素（span/a 等）直接拼接（避免把高亮拆出的字加空格）。"""
    out = []
    count = 0
    stack = [node]
    while stack:
        n = stack.pop()
        count += 1
        if count > max_nodes:
            break
        if isinstance(n, str):
            out.append(_html_re.sub(r"\s+", " ", n))
            continue
        if n.tag in _HTML_SKIP_TEXT:
            continue
        block = n.tag in _HTML_BLOCK
        if block:
            out.append(" ")
        for c in reversed(n.children):
            stack.append(c)
        if block:
            out.append(" ")
    return _html_re.sub(r"\s+", " ", "".join(out)).strip()


def html_best_anchor(node):
    """找记录里的主要链接：优先第一个像标题的 <a>（允许 href 为空或占位链接，url 可空），
    避免记录末尾“更多/其他”长链接抢走标题。"""
    first = None
    best = None
    for n in html_iter_elements(node):
        if n.tag != "a":
            continue
        href = (n.attrs.get("href") or "").strip()
        if href and _HTML_JUNK_HREF.match(href):
            continue
        t = html_text_of(n)
        if len(t) < 2:
            continue
        if first is None and len(t) >= 2:
            first = (n, t, href)
        if best is None or len(t) > len(best[1]):
            best = (n, t, href)
    return first or best


_HTML_ONCLICK_URL_RE = _html_re.compile(
    r"""(?:window\.open|window\.location(?:\.href)?|location(?:\.href)?)\s*(?:=|\()\s*['"]([^'"]+)['"]""",
    _html_re.I)


def html_onclick_url(node):
    """记录没有 <a href>、把详情地址写在 onclick 直接跳转里时取目标 URL；不认 goPage(...) 这类自定义函数。"""
    for n in html_iter_elements(node):
        oc = (n.attrs.get("onclick") or "").strip()
        if not oc:
            continue
        for m in _HTML_ONCLICK_URL_RE.finditer(oc):
            url = m.group(1).strip()
            if url and not _HTML_JUNK_HREF.match(url):
                return url
    return ""


def html_anchor_for_title(node, title, title_el=None):
    """按标题关系找详情链接：标题元素本身/内部链接 → 文本等于标题的链接；不再盲取最长链接。"""
    want = _html_re.sub(r"\s+", " ", title or "").strip()
    if title_el is not None:
        if title_el.tag == "a":
            h = (title_el.attrs.get("href") or "").strip()
            if h and not _HTML_JUNK_HREF.match(h):
                return h
        for d in html_iter_elements(title_el):
            if d.tag == "a":
                h = (d.attrs.get("href") or "").strip()
                if h and not _HTML_JUNK_HREF.match(h):
                    return h
    for n in html_iter_elements(node):
        if n.tag != "a":
            continue
        h = (n.attrs.get("href") or "").strip()
        if not h or _HTML_JUNK_HREF.match(h):
            continue
        if _html_re.sub(r"\s+", " ", html_text_of(n)).strip() == want:
            return h
    return ""


def html_find_heading(node, max_len=400):
    """找记录里的标题元素：h1-h6/strong/b 或 class 含 title/heading/subject 等，不要求是 <a>。"""
    best = None
    for n in html_iter_elements(node):
        if n is node or n.tag in _HTML_SKIP_TEXT:
            continue
        cls_l = " ".join(html_class_tokens(n)).lower()
        is_heading = n.tag in _HTML_TITLE_TAGS or bool(_HTML_TITLE_CLASS_RE.search(cls_l))
        if not is_heading:
            continue
        t = html_text_of(n)
        if not t or len(t) < 2 or len(t) > max_len:
            continue
        if html_is_date_only(t):
            continue
        # 同样是标题候选时，优先更长且更具体（标题）的元素；h1-h3 略优先
        rank = (len(t), 8 if n.tag in ("h1", "h2", "h3") else 4 if n.tag in _HTML_TITLE_TAGS else 0)
        if best is None or rank > best[3]:
            best = (n, t, cls_l, rank)
    return best


def html_matches_sig(node, sig):
    if not sig or node.tag != sig.get("tag"):
        return False
    need = set(sig.get("classes") or [])
    return need.issubset(set(html_class_tokens(node))) if need else True


def html_first_match(node, sig):
    if not sig:
        return None
    for d in html_iter_elements(node):
        if d is not node and html_matches_sig(d, sig):
            return d
    return None


def _html_has_scope(node, scope):
    if not scope:
        return True
    anc = scope.get("ancestor") if isinstance(scope, dict) else None
    p = node.parent
    while p is not None and p.tag != "#root":
        if html_matches_sig(p, scope):
            if not anc:
                return True
            q = p.parent
            while q is not None and q.tag != "#root":
                if html_matches_sig(q, anc):
                    return True
                q = q.parent
            return False
        p = p.parent
    return False


def _html_in_bad_context(node):
    """无 class 的记录可能和导航混在一组：沿祖先链排除 nav/header/footer 等区域。"""
    p = node.parent
    depth = 0
    while p is not None and p.tag != "#root" and depth < 8:
        pcls = ((p.attrs.get("class") or "") + " " + (p.attrs.get("id") or "")).lower()
        if p.tag in ("nav", "header", "footer", "aside") or _HTML_HINT_BAD.search(pcls):
            return True
        if "hidden" in p.attrs or _html_re.search(r"display\s*:\s*none|visibility\s*:\s*hidden",
                                                   p.attrs.get("style") or "", _html_re.I):
            return True
        p = p.parent
        depth += 1
    return False


def _html_direct_cells(node):
    return [c for c in node.children if isinstance(c, _HtmlNode) and c.tag in ("td", "th")]
