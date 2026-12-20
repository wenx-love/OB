# -*- coding: utf-8 -*-
"""通用 HTML 列表解析库：HTML_LIB 是源码字符串（生成器 exec 后使用；生成的采集脚本也嵌入同一份）。"""

HTML_LIB = r'''# ==================== 通用 HTML 列表解析（标准库，无第三方依赖） ====================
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
        p = p.parent
        depth += 1
    return False


def _html_direct_cells(node):
    return [c for c in node.children if isinstance(c, _HtmlNode) and c.tag in ("td", "th")]



def extract_html_rows(html_text, spec, base_url="", root=None):
    """按 HTML_SPEC 从一页 HTML 里提取记录（title/url/date/source/category/summary）；认不出返回空列表。
    root 可传入已解析好的 DOM（和 html_total_count 复用同一棵树）；不要求标题一定是 <a>，支持无 class 表格/列表。"""
    import urllib.parse as _up
    spec = spec or {}
    cont = spec.get("container") or {}
    tag = cont.get("tag")
    want_cls = set(cont.get("classes") or [])
    if not tag or (not want_cls and tag not in ("tr", "li")):
        return []
    if root is None:
        root = parse_html_dom(html_text)
    scope = cont.get("scope")
    nodes = []
    for n in html_iter_elements(root):
        if n.tag != tag:
            continue
        if want_cls and not want_cls.issubset(set(html_class_tokens(n))):
            continue
        if scope and not _html_has_scope(n, scope):
            continue
        if not want_cls and _html_in_bad_context(n):
            continue
        nodes.append(n)
    node_ids = set(id(x) for x in nodes)
    outer = []
    for n in nodes:
        p = n.parent
        nested = False
        while p is not None:
            if id(p) in node_ids:
                nested = True
                break
            p = p.parent
        if not nested:
            outer.append(n)
    rows = []
    seen = set()
    for n in outer:
        full = html_text_of(n)
        title = url = summary = source = category = ""
        date = ""
        cells = _html_direct_cells(n) if n.tag == "tr" else []
        if cells and all(c.tag == "th" for c in cells):
            continue
        if len(cells) >= 2:
            cell_texts = [html_text_of(c) for c in cells]
            title_idx = 0
            best_score = -1.0
            for idx, c in enumerate(cells):
                ct = cell_texts[idx]
                if not ct:
                    continue
                hd = html_find_heading(c)
                ba = html_best_anchor(c)
                sc = min(len(ct), 120) * 0.4 + (30 if hd else 0) + (20 if ba else 0)
                if html_is_date_only(ct) or (html_find_date(ct) and len(ct) <= 30):
                    sc -= 60
                if sc > best_score:
                    best_score, title_idx = sc, idx
            cell = cells[title_idx]
            hd = html_find_heading(cell)
            ba = html_best_anchor(cell)
            if hd:
                title = hd[1]
            elif ba and len(ba[1]) >= 4:
                title = ba[1]
            else:
                title = cell_texts[title_idx]
            url = html_anchor_for_title(cell, title, hd[0] if hd else (ba[0] if ba else None))
            if not url:
                row_ba = html_best_anchor(n)
                url = row_ba[2] if row_ba and row_ba[2] and not _HTML_JUNK_HREF.match(row_ba[2]) else ""
            date = html_find_date(full)
            others = []
            for idx, ct in enumerate(cell_texts):
                if idx == title_idx or not ct:
                    continue
                if html_is_date_only(ct) or (len(ct) <= 25 and html_find_date(ct) == ct.strip()):
                    continue
                others.append(ct)
            summary = " | ".join(others)[:1000]
        else:
            t_el = html_first_match(n, spec.get("title")) if spec.get("title") else None
            hd = html_find_heading(n)
            ba = html_best_anchor(n)
            if t_el is not None:
                t_txt = html_text_of(t_el)
                if len(t_txt) >= 2:
                    title = t_txt
                    url = html_anchor_for_title(n, title, t_el)
            if not title:
                if hd is not None and (ba is None or len(hd[1]) >= len(ba[1]) * 0.8):
                    title = hd[1]
                    url = html_anchor_for_title(n, title, hd[0])
                elif ba is not None:
                    title = ba[1]
                    url = ba[2] if (ba[2] and not _HTML_JUNK_HREF.match(ba[2])) else ""
            if not title or len(title) < 2:
                # 纯文本标题兜底：去掉日期后的正文（没有 <a>、没有 heading/class 时也能抽）
                fb = full
                d_fb = html_find_date(fb)
                if d_fb:
                    fb = fb.replace(d_fb, " ")
                fb = _html_re.sub(r"\s+", " ", fb).strip(" -|:：")
                if len(fb) >= 4:
                    title = fb[:300]
                    url = url or ""
                else:
                    continue
            if not url:
                url = html_anchor_for_title(n, title, hd[0] if hd else None)
            if not url and hd is None and t_el is None and ba is not None and ba[2] and not _HTML_JUNK_HREF.match(ba[2]):
                url = ba[2]
            date = ""
            d_el = html_first_match(n, spec.get("date"))
            if d_el is not None:
                date = html_find_date(html_text_of(d_el))
            if not date:
                date = html_find_date(full)
            sum_el = html_first_match(n, spec.get("summary"))
            summary = html_text_of(sum_el) if sum_el is not None else ""
            src_el = html_first_match(n, spec.get("source"))
            source = html_text_of(src_el) if src_el is not None else ""
            lab_el = html_first_match(n, spec.get("label"))
            category = html_text_of(lab_el) if lab_el is not None else ""
        if not title or len(title) < 2:
            continue
        # 无 class 的 li 分组可能把另一个短导航列表混进来（都是普通 ul）：没有日期、没有 heading、
        # 标题又很短的条目按导航过滤（带日期/长正文的记录不受影响）。
        if not want_cls and not cells and not date.strip() and hd is None and spec.get("title") is None and len(title) < 12:
            continue
        url_abs = _up.urljoin(base_url, url) if (base_url and url) else url
        date = date.strip()
        # 有 URL 时按 url+title 去重；无 URL 时把日期/摘要也算进 key，避免同名不同日期记录被吞
        key = (url_abs, title, date if not url_abs else "", summary if not url_abs else "")
        if key in seen:
            continue
        seen.add(key)
        rows.append({"title": _html_re.sub(r"\s+", " ", title), "url": url_abs, "date": date,
                     "source": source, "category": category, "summary": summary})
    return rows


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
    if best is not None:
        return best[1]
    if root is None:
        root = parse_html_dom(html_text)
    txt = html_text_of(root)
    m = _html_re.search(r"(?:相关结果|搜索结果|检索结果|共找到|找到|共|总计|约有?)\s*[:：]?\s*([\d,]+)\s*(?:个|条|项|篇|份)", txt)
    if m:
        v = m.group(1).replace(",", "")
        if v.isdigit() and int(v) > 0:
            return int(v)
    return None


def infer_html_list_spec(html_text, root=None):
    """从第 1 页 HTML 自动推断列表结构（不写死站点/类名）：
    1) 按「标签+class 集合」把重复元素分组（无 class 的 tr/li 按父级+祖先范围分组，避免混入另一个导航列表）；
    2) 每条记录标题可以来自 <a>（允许空 href）、h1-h6/strong/b、class 含 title/heading 的元素，或纯文本标题；
    3) 跳过全 th 表头、导航祖先区域里的条目；
    4) 用推出来的规格试抽一遍，抽不出多条不同记录就不采用。"""
    if root is None:
        root = parse_html_dom(html_text)
    groups = {}
    for n in html_iter_elements(root):
        cls = html_class_tokens(n)
        if n.tag not in _HTML_RECORD_TAGS:
            continue
        if cls:
            key = (n.tag, cls, "", (), "", ())
        elif n.tag in ("tr", "li"):
            p = n.parent
            if p is None or p.tag not in ("table", "tbody", "thead", "ul", "ol", "div", "dl", "section", "main"):
                continue
            gp = p.parent
            key = (n.tag, (), p.tag, html_class_tokens(p),
                   gp.tag if (gp is not None and gp.tag != "#root") else "",
                   html_class_tokens(gp) if (gp is not None and gp.tag != "#root") else ())
        else:
            continue
        groups.setdefault(key, []).append(n)
    cands = []
    for key, nodes in groups.items():
        cnt = len(nodes)
        if cnt < 3 or cnt > 500:
            continue
        tag, cls, p_tag, p_cls, gp_tag, gp_cls = key
        if cls and _HTML_HINT_BAD.search(" ".join(cls).lower()):
            continue
        ok = 0
        date_hits = 0
        url_hits = 0
        title_lens = []
        texts = []
        valid_nodes = []
        for n in nodes:
            if not cls and _html_in_bad_context(n):
                continue
            if n.tag == "tr":
                _cells = _html_direct_cells(n)
                if _cells and all(c.tag == "th" for c in _cells):
                    continue
            txt = html_text_of(n)
            if len(txt) < 8:
                continue
            ba = html_best_anchor(n)
            hd = html_find_heading(n)
            if ba is not None and (hd is None or len(ba[1]) >= len(hd[1]) * 0.8):
                title_txt = ba[1]
                has_url = bool(ba[2])
            elif hd is not None:
                title_txt = hd[1]
                has_url = bool(ba and ba[2])
            else:
                title_txt = ""
                has_url = False
                if n.tag == "tr":
                    cells = [html_text_of(c) for c in _html_direct_cells(n)]
                    cells = [c for c in cells if c and not html_is_date_only(c)]
                    if len(cells) >= 2:
                        c0 = max(cells, key=len)
                        if len(c0) >= 6:
                            title_txt = c0
                            has_url = bool(ba and ba[2])
                if not title_txt:
                    fb = txt
                    d_fb = html_find_date(fb)
                    if d_fb:
                        fb = fb.replace(d_fb, " ")
                    fb = _html_re.sub(r"\s+", " ", fb).strip(" -|:：")
                    if len(fb) >= 4:
                        title_txt = fb[:200]
                if not title_txt:
                    continue
            if len(title_txt) < 4:
                continue
            ok += 1
            valid_nodes.append(n)
            title_lens.append(len(title_txt))
            texts.append(txt)
            if html_find_date(txt):
                date_hits += 1
            if has_url:
                url_hits += 1
        if ok < 3 or ok < cnt * 0.5:
            continue
        avg_title = sum(title_lens) / len(title_lens)
        avg_text = sum(len(t) for t in texts) / ok
        if avg_title < 6:
            continue
        date_ratio = date_hits / ok
        if url_hits == 0 and date_hits == 0 and avg_text < 30:
            continue
        if not cls and tag == "li" and date_hits == 0 and avg_text < 30:
            continue
        score = ok * 2.0 + min(avg_title, 40) * 1.2 + date_ratio * 45 + (url_hits / ok) * 8
        if 20 <= avg_text <= 900:
            score += 15
        elif avg_text > 2500:
            score -= 10
        score -= len(cls) * 0.5
        if not cls:
            score -= 2
        bad_anc = False
        for n in valid_nodes[:20]:
            if _html_in_bad_context(n):
                bad_anc = True
                break
        if bad_anc:
            score -= 150
        cands.append({"score": score, "key": key, "count": ok, "nodes": valid_nodes,
                      "node_ids": set(id(x) for x in valid_nodes), "avg_title": round(avg_title, 1),
                      "avg_text": round(avg_text, 1), "date_ratio": round(date_ratio, 2)})
    for a in cands:
        for b in cands:
            if a is b or b["count"] < max(3, a["count"] * 0.8):
                continue
            inside = 0
            for n in a["nodes"]:
                p = n.parent
                while p is not None:
                    if id(p) in b["node_ids"]:
                        inside += 1
                        break
                    p = p.parent
            if inside >= max(1, len(a["nodes"]) * 0.8) and b["avg_text"] >= a["avg_text"] * 1.25:
                a["score"] -= 45
    cands.sort(key=lambda x: -x["score"])
    best = cands[0] if cands and cands[0]["score"] > 0 else None
    if not best:
        return None
    nodes = best["nodes"]
    sub = {}
    for n in nodes:
        seen_in_item = set()
        for d in html_iter_elements(n):
            if d is n:
                continue
            k = (d.tag, html_class_tokens(d))
            if not k[1] or k in seen_in_item:
                continue
            seen_in_item.add(k)
            sub.setdefault(k, []).append(d)
    need = max(2, len(nodes) * 0.4)
    best_title = best_summary = best_date = best_label = best_source = None
    for k, els in sub.items():
        if len(els) < need:
            continue
        tag, cls = k
        cls_l = " ".join(cls).lower()
        texts = [html_text_of(e) for e in els]
        nonempty = [t for t in texts if t]
        cov = len(els) / len(nodes)
        ne_cov = len(nonempty) / max(1, len(els))
        avg = sum(len(t) for t in nonempty) / max(1, len(nonempty))
        if tag == "a":
            hrefs = [e.attrs.get("href") or "" for e in els]
            real = [h for h in hrefs if h and not _HTML_JUNK_HREF.match(h)]
            if len(real) >= need and avg >= 5:
                sc = min(avg, 60) * cov + (40 if _html_re.search(r"title|tit", cls_l) else 0)
                if best_title is None or sc > best_title[0]:
                    best_title = (sc, k)
            if ne_cov >= 0.4 and 1 <= avg <= 30 and _html_re.search(r"source|from|author|origin|publish", cls_l):
                sc = (35 if _html_re.search(r"source|from|author|origin", cls_l) else 0) + cov * 10
                if best_source is None or sc > best_source[0]:
                    best_source = (sc, k)
        else:
            is_title_el = tag in _HTML_TITLE_TAGS or bool(_HTML_TITLE_CLASS_RE.search(cls_l))
            if is_title_el and avg >= 4 and avg <= 300 and ne_cov >= 0.4:
                rank_bonus = 45 if tag in ("h1", "h2", "h3") else 30 if tag in _HTML_TITLE_TAGS else 25
                sc = rank_bonus + min(avg, 80) * 0.5 + cov * 25
                if best_title is None or sc > best_title[0]:
                    best_title = (sc, k)
            if cov >= 0.4 and _html_re.search(r"summary|abstract|desc|intro|digest|excerpt|content|text", cls_l):
                if _html_re.search(r"summary|abstract|excerpt|digest", cls_l):
                    kwd = 60
                elif _html_re.search(r"desc", cls_l):
                    kwd = 50
                elif _html_re.search(r"intro|content", cls_l):
                    kwd = 20
                else:
                    kwd = 10
                sc = kwd + cov * 15 + ne_cov * 10 - min(avg, 800) * 0.01
                if avg < 3:
                    sc -= 20
                if best_summary is None or sc > best_summary[0]:
                    best_summary = (sc, k)
            if cov >= 0.4 and avg <= 25 and _html_re.search(r"date|time", cls_l):
                date_ok = sum(1 for t in nonempty if html_find_date(t)) / max(1, len(nonempty))
                if date_ok >= 0.5:
                    sc = cov * 10 + 40 * date_ok - min(avg, 20) * 0.2
                    if best_date is None or sc > best_date[0]:
                        best_date = (sc, k)
            if cov >= 0.5 and avg <= 20 and _html_re.search(r"label|tag|cat|type|column|channel|kind|badge", cls_l):
                sc = cov * 10 + 20
                if best_label is None or sc > best_label[0]:
                    best_label = (sc, k)
    if best_date is None:
        for k, els in sub.items():
            cls_l = " ".join(k[1]).lower()
            if _html_re.search(r"date|time", cls_l):
                texts = [html_text_of(e) for e in els]
                if any(html_find_date(t) for t in texts if t):
                    best_date = (1, k)
                    break
    src_sig = None
    if best_source is not None:
        src_sig = {"tag": best_source[1][0], "classes": list(best_source[1][1])}
    tag, cls, p_tag, p_cls, gp_tag, gp_cls = best["key"]
    container = {"tag": tag, "classes": list(cls)}
    if not cls and p_tag:
        container["scope"] = {"tag": p_tag, "classes": list(p_cls)}
        if gp_tag:
            container["scope"]["ancestor"] = {"tag": gp_tag, "classes": list(gp_cls)}
    spec = {
        "container": container,
        "title": {"tag": best_title[1][0], "classes": list(best_title[1][1])} if best_title else None,
        "summary": {"tag": best_summary[1][0], "classes": list(best_summary[1][1])} if best_summary else None,
        "date": {"tag": best_date[1][0], "classes": list(best_date[1][1])} if best_date else None,
        "source": src_sig,
        "label": {"tag": best_label[1][0], "classes": list(best_label[1][1])} if best_label else None,
    }
    if tag == "tr" and not cls:
        spec["table"] = True
    rows = extract_html_rows(html_text, spec, root=root)
    good = [r for r in rows if r.get("title") and len(r["title"]) >= 3]
    if len(good) < 3 or len(good) < best["count"] * 0.5:
        return None
    if len({(r["title"], r.get("date")) for r in good}) < len(good) * 0.5:
        return None
    return spec
'''
