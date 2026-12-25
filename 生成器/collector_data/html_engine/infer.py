"""根据本地文档的重复结构选择列表容器。"""
from .dom import (
    _HTML_HINT_BAD,
    _HTML_JUNK_HREF,
    _HTML_RECORD_TAGS,
    _HTML_TITLE_CLASS_RE,
    _HTML_TITLE_TAGS,
    _html_direct_cells,
    _html_in_bad_context,
    _html_re,
    html_best_anchor,
    html_class_tokens,
    html_find_date,
    html_find_heading,
    html_is_date_only,
    html_iter_elements,
    html_onclick_url,
    html_text_of,
    parse_html_dom,
)
from .records import (
    extract_html_rows,
)


# --- 本地解析实现 ---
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
        if n.tag not in _HTML_RECORD_TAGS or _html_in_bad_context(n):
            continue
        if cls:
            key = (n.tag, cls, "", (), "", ())
        elif n.tag in ("tr", "li", "dl"):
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
            if not has_url:
                has_url = bool(html_onclick_url(n))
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
    if best["key"][0] == "dl":
        dt_hits = 0
        for n in nodes:
            dt = next((c for c in n.children if not isinstance(c, str) and getattr(c, "tag", None) == "dt"), None)
            if dt is None:
                continue
            for a in html_iter_elements(dt):
                if a.tag == "a":
                    if len(html_text_of(a)) >= 4:
                        dt_hits += 1
                    break
        if dt_hits >= max(2, len(nodes) * 0.4):
            best_title = (1000, ("a", ()))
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
            if (ne_cov >= 0.4 and 1 <= avg <= 30 and len(real) >= need
                    and _html_re.search(r"source|from|author|origin|publish", cls_l)):
                sc = (35 if _html_re.search(r"source|from|origin|publish", cls_l) else 0) + cov * 10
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
            if ne_cov >= 0.4 and 1 <= avg <= 30 and _html_re.search(r"source|from|origin|publish", cls_l):
                sc = 35 + cov * 10
                if best_source is None or sc > best_source[0]:
                    best_source = (sc, k)
            if (len(els) <= len(nodes) * 1.2 and cov >= 0.5 and avg <= 20
                    and _html_re.search(r"label|tag|cat|type|column|channel|kind|badge", cls_l)):
                sc = cov * 10 + 20
                if best_label is None or sc > best_label[0]:
                    best_label = (sc, k)
    if best_title is None:
        # 有些站点的记录标题放在 div.cont/div.name 等普通文本块里（如成都政务公开列表），
        # 没有任何 a/h 标签或 title 类名；从重复子元素中选较长、非日期、非单位的文本块作标题。
        fallback_title = None
        for k, els in sub.items():
            tag, cls = k
            cls_l = " ".join(cls).lower()
            if not cls or tag in ("a", "img", "br", "hr", "input") or _html_re.search(
                    r"date|time|summary|abstract|desc|intro|digest|excerpt|unit", cls_l):
                continue
            texts = [html_text_of(e) for e in els]
            nonempty = [t for t in texts if t]
            cov = len(els) / len(nodes)
            if cov < 0.4 or not nonempty:
                continue
            if sum(1 for t in nonempty if html_find_date(t) and len(t) <= 20) >= len(nonempty) * 0.5:
                continue
            avg = sum(len(t) for t in nonempty) / len(nonempty)
            if not (3 <= avg <= 160):
                continue
            sc = cov * 20 + min(avg, 80) * 0.5
            if _html_re.search(r"(?:^|[-_ ])(?:cont|content|name|txt|text|info|caption|subject)(?:$|[-_ ])", cls_l):
                sc += 25
            if fallback_title is None or sc > fallback_title[0]:
                fallback_title = (sc, k)
        if fallback_title is not None:
            best_title = fallback_title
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
    elif tag == "dl" and not cls:
        spec["list"] = True
    rows = extract_html_rows(html_text, spec, root=root)
    good = [r for r in rows if r.get("title") and len(r["title"]) >= 3]
    if len(good) < 3 or len(good) < best["count"] * 0.5:
        return None
    if len({(r["title"], r.get("date")) for r in good}) < len(good) * 0.5:
        return None
    return spec
