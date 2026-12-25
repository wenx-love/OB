"""按结构抽取本地列表行。"""
from .dom import (
    _HTML_JUNK_HREF,
    _html_direct_cells,
    _html_has_scope,
    _html_in_bad_context,
    _html_re,
    html_anchor_for_title,
    html_best_anchor,
    html_class_tokens,
    html_find_date,
    html_find_heading,
    html_first_match,
    html_normalize_url,
    html_onclick_url,
    html_is_date_only,
    html_iter_elements,
    html_text_of,
    parse_html_dom,
)


# --- 本地解析实现 ---
def extract_html_rows(html_text, spec, base_url="", root=None, *, deduplicate=True):
    """按 HTML_SPEC 从一页 HTML 里提取记录（title/url/date/source/category/summary）；认不出返回空列表。
    root 可传入已解析好的 DOM（和 html_total_count 复用同一棵树）；不要求标题一定是 <a>，支持无 class 表格/列表。"""
    import urllib.parse as _up
    spec = spec or {}
    cont = spec.get("container") or {}
    tag = cont.get("tag")
    want_cls = set(cont.get("classes") or [])
    if not tag or (not want_cls and tag not in ("tr", "li", "dl")):
        return []
    if root is None:
        root = parse_html_dom(html_text)
    scope = cont.get("scope")
    nodes = []
    for n in html_iter_elements(root):
        if n.tag != tag or _html_in_bad_context(n):
            continue
        if want_cls and not want_cls.issubset(set(html_class_tokens(n))):
            continue
        if scope and not _html_has_scope(n, scope):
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
        if not url:
            url = html_onclick_url(n)
        if not title or len(title) < 2:
            continue
        # 无 class 的 li 分组可能把另一个短导航列表混进来（都是普通 ul）：没有日期、没有 heading、
        # 标题又很短的条目按导航过滤（带日期/长正文的记录不受影响）。
        if not want_cls and not cells and not date.strip() and hd is None and spec.get("title") is None and len(title) < 12:
            continue
        url_abs = _up.urljoin(base_url, url) if (base_url and url) else url
        url_abs = html_normalize_url(url_abs) if url_abs else url_abs
        date = date.strip()
        # 有 URL 时按 url+title 去重；无 URL 时把日期/摘要也算进 key，避免同名不同日期记录被吞
        key = (url_abs, title, date if not url_abs else "", summary if not url_abs else "")
        if deduplicate:
            if key in seen:
                continue
            seen.add(key)
        rows.append({"title": _html_re.sub(r"\s+", " ", title), "url": url_abs, "date": date,
                     "source": source, "category": category, "summary": summary})
    return rows
