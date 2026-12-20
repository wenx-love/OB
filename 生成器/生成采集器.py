# -*- coding: utf-8 -*-
"""生成采集器 —— 看「导出这一轮」的文件（瑞数 / 加速乐），生成一份能直接翻页拿数据的 Python 项目。

用法（图形界面，双击 启动生成器.cmd）：
    选导出目录 → 看它认出了什么 → 生成 → 得到一个「运行代码/翻页获取数据.py」

生成的是一套独立项目，运行时不依赖插件，也不依赖导出目录（导出那一轮 6 分钟就过期）：
    运行代码/common.py          现场过挑战（瑞数 412 或加速乐 521）→ iv8 铸 cookie → 200 → 载入第 2 段 JS → XHR 捕获被改写的请求
    运行代码/翻页获取数据.py   翻页取数，存 响应数据/result.json
    运行代码/一键运行.cmd        双击跑
    源码文件/                    从导出件复制的 412/200/两段 JS（给人看）
    响应数据/                    结果
"""
from __future__ import annotations

if __name__ == '__main__':
    # 打包版的子进程先进入任务入口，避免再次启动 GUI 或解析窗口命令行。
    import multiprocessing
    multiprocessing.freeze_support()

import html as html_lib
import html.parser  # noqa: F401  静态导入：HTML_LIB 是在运行期 exec 的，打包时要靠这里把 html.parser 带进 exe
import json
import os
import re
import stat
import string
import sys
import threading
import time
import traceback
import webbrowser
from datetime import datetime
from pathlib import Path
from queue import Empty, Queue
from urllib.parse import parse_qs, parse_qsl, urlsplit

import tkinter as tk
from tkinter import filedialog

HERE = Path(__file__).resolve().parent
if not getattr(sys, "frozen", False):
    if (HERE / "main.py").exists() and str(HERE) not in sys.path:
        sys.path.insert(0, str(HERE))
try:
    import main as repro  # round_file / load_round
except Exception:  # noqa: BLE001
    repro = None

# 2026-12-17 用户：不要按站点写死的表 —— 请求体模板、Content-Type、分页字段都从
# round.secret.json 的 observedSamples 里自动读（reproContract 4）。这里只留一个空表
# 给老导出兜底（老导出没有 observedSamples）。
KNOWN_SITES: dict = {}


# ───────────────────────── 分析导出目录 ─────────────────────────

def next_cookie_name(name: str) -> str:
    """瑞数的配对 cookie：名字末位字符码 +1（S→T、O→P）。"""
    if not name:
        return ""
    last = name[-1]
    return name[:-1] + chr(ord(last) + 1)


def _read_text_if_exists(path) -> str:
    try:
        p = Path(path)
        return p.read_text(encoding="utf-8", errors="replace") if p.is_file() else ""
    except Exception:
        return ""


def detect_challenge_kinds(round_dir: Path, meta: dict, secret: dict) -> dict:
    """从导出件里认挑战类型（只读本机文件，不发网络请求）。

    瑞数：challengeJs / ts / entry / bundle，或 HTML 里的 r='m'、$_ts。
    加速乐：X-Via-JSL 响应头、__jsluid_*/__jsl_clearance_* Cookie、521 状态，
    或导出件显式写了 challengeKind="jiasule" / jiasule 对象（留给以后的加速乐导出）。
    """
    round_dir = Path(round_dir)
    header = ""
    for name in ("seed.headers.txt", "seed.header", "412.headers.txt", "412返回头.txt"):
        header = _read_text_if_exists(round_dir / name)
        if header:
            break
    html = "\n".join(
        t for t in (
            _read_text_if_exists(round_dir / n)
            for n in ("seed.html", "412.html", "412返回的HTML.html",
                      "200.html", "200返回的HTML.html", "521.html")
        )
        if t
    )

    cookie_names: set[str] = set()

    def _collect_cookies(items):
        for c in items or []:
            if isinstance(c, dict) and c.get("name"):
                cookie_names.add(str(c["name"]).lower())
            elif isinstance(c, str) and c:
                cookie_names.add(c.lower())

    _collect_cookies(meta.get("seedCookies"))
    _collect_cookies(secret.get("seedCookies"))
    for src in (meta.get("stage2"), secret.get("stage2")):
        if isinstance(src, dict):
            _collect_cookies(src.get("newCookies"))
            _collect_cookies(src.get("setCookies"))

    status = meta.get("status")
    status1 = status.get("stage1") if isinstance(status, dict) else status
    ck = str(meta.get("challengeKind") or "").lower()

    jiasule = bool(
        "x-via-jsl" in header.lower()
        or any(n.startswith("__jsl") for n in cookie_names)
        or "__jsluid" in html.lower()
        or "__jsl_clearance" in html.lower()
        or meta.get("jiasule")
        or "jiasule" in ck
        or "jsl" in ck
        or str(status1) == "521"
    )
    ruishu = bool(
        meta.get("ts")
        or meta.get("entry")
        or meta.get("metas")
        or "r='m'" in html
        or 'r="m"' in html
        or "$_ts" in html
        or "_ts.nsd" in html
        or (meta.get("challengeJs") and "jiasule" not in ck and "jsl" not in ck)
        or (meta.get("bundle") and "jiasule" not in ck and "jsl" not in ck)
    )
    if meta.get("ruishu") is False:
        ruishu = False

    parts = []
    if jiasule:
        parts.append("jiasule")
    if ruishu:
        parts.append("ruishu")
    return {
        "kind": "+".join(parts) or "unknown",
        "hasJiasule": jiasule,
        "hasRuishu": ruishu,
    }


def file_overview(folder: Path, stop: threading.Event) -> list[str]:
    """只看文件属性。统计整棵目录树，限制预览行数，避免大目录拖慢窗口。"""
    limit = 200
    rows: list[tuple[str, str, int, float]] = []
    subdirs = direct = skipped = total = total_bytes = 0
    pending = [folder]
    while pending:
        if stop.is_set():
            return []
        current = pending.pop()
        try:
            with os.scandir(current) as entries:
                for item in entries:
                    if stop.is_set():
                        return []
                    try:
                        info = item.stat(follow_symlinks=False)
                    except OSError:
                        skipped += 1
                        continue
                    if (stat.S_ISLNK(info.st_mode) or
                            getattr(info, 'st_file_attributes', 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT):
                        skipped += 1
                        continue
                    if stat.S_ISDIR(info.st_mode):
                        pending.append(Path(item.path))
                        subdirs += 1
                    elif stat.S_ISREG(info.st_mode):
                        total += 1
                        total_bytes += info.st_size
                        direct += int(current == folder)
                        if len(rows) < limit:
                            parent = str(current.relative_to(folder)) if current != folder else ''
                            rows.append((parent, item.name, info.st_size, info.st_mtime))
        except OSError:
            if current == folder:
                raise
            skipped += 1

    lines = [f'扫描目录：{folder}',
             f'共 {total:,} 个文件，{total_bytes:,} 字节（本层 {direct:,} 个，{subdirs:,} 个子目录中 {total-direct:,} 个）']
    if skipped:
        lines.append(f'已跳过 {skipped:,} 个链接、联接或无法访问的项目。')
    if not total:
        return lines + ['没有找到可统计的文件。']
    if total > limit:
        lines.append(f'下方仅预览前 {limit} 个文件，统计已包含全部文件。')
    lines.append('')
    for parent, name, size, modified in sorted(rows, key=lambda item: (item[0].casefold(), item[1].casefold())):
        try:
            date = datetime.fromtimestamp(modified).strftime('%Y-%m-%d %H:%M')
        except (OverflowError, OSError, ValueError):
            date = '未知'
        location = f'  （{parent}）' if parent else ''
        lines.append(f'{date:<16}  {size:>12,} 字节   {name}{location}')
    return lines


def find_round_dir(folder: Path) -> Path | None:
    """给的是项目目录（导出的那一轮在它下面）时，找出下面最新的一轮；本身是一轮就直接返回。

    2026-12-15 用户：导出改成直接放所选目录下之后，选中的往往是项目目录（如「瑞数测试」），
    一轮在它子目录里（如 ec.chng.com.cn-20261215-175821）—— 生成时要自己往下找。
    """
    folder = Path(folder)
    html_names = ("412.html", "412返回的HTML.html", "seed.html", "521.html")
    meta_names = ("round.json", "这一轮的说明.json")

    def is_round(p: Path) -> bool:
        return any((p / n).is_file() for n in meta_names) and any((p / n).is_file() for n in html_names)

    if is_round(folder):
        return folder
    found: list[Path] = []
    for root, dirs, _files in os.walk(folder):
        cur = Path(root)
        try:
            if is_round(cur):
                found.append(cur)
                dirs[:] = []
                continue
        except OSError:
            continue
        dirs[:] = [d for d in dirs if not d.startswith('.')]
    if not found:
        return None
    return max(found, key=lambda p: p.stat().st_mtime)


def query_fields(query: str, skip=()) -> dict:
    """地址参数的原文拆成字段，名字在 skip 里的不要；同一个名字出现几次的放成列表。

    地址里的值都是文字，页码、每页条数要是数字才认得出来：7 位以内、写回去还是原样的转成数字；
    更长的多半是日期、时间戳、编号，留成文字（begin=20261201 不是从第几条开始）。
    """
    out: dict = {}
    for k, v in parse_qsl(query, keep_blank_values=True):
        if k in skip:
            continue
        value = int(v) if re.fullmatch(r"0|[1-9][0-9]{0,6}", v) else v
        if k not in out:
            out[k] = value
        elif isinstance(out[k], list):
            out[k].append(value)
        else:
            out[k] = [out[k], value]
    return out


def looks_dynamic_token(v) -> bool:
    """保护脚本塞进地址里的动态参数值：很长的一串字母数字（可带 . _ - ~ + / =），不是业务字段。"""
    if not isinstance(v, str):
        return False
    s = v.strip()
    if len(s) < 40 or not re.fullmatch(r"[A-Za-z0-9_.~+/=\-]+", s):
        return False
    return bool(re.search(r"\d", s)) and bool(re.search(r"[A-Za-z]", s))


# 分页/搜索参数名（不区分大小写；带点号的字段按最后一段认）
PAGE_KEYS = {"pageindex", "pageno", "pagenum", "page", "pageidx", "currpage", "currentpage", "pagenumber"}
OFFSET_KEYS = {"start", "offset", "begin", "from"}
AMBIG_PAGE_KEYS = {"index", "idx"}  # 模糊名字，只在没有任何明确页码/偏移字段时才当页码
SIZE_KEYS = {"limit", "pagesize", "size", "rows", "perpage", "rowsperpage"}
SEARCH_KEYS = {"search", "keyword", "keywords", "key", "q", "key_search", "keysearch", "query", "searchvalue"}


def _last_name(name) -> str:
    return str(name).split(".")[-1].lower()


# ───────────────────────── 通用 HTML 列表解析（服务端渲染页面） ─────────────────────────
# 2026-12-19：有些站的数据请求就是页面本身（Document GET 返回整页 HTML，没有 JSON 接口）。
# 这里用标准库 html.parser 建一棵轻量 DOM 树：从导出的第 1 页 HTML 里自动找出重复的记录容器
# （如每条的 div/li/tr）和各字段（标题链接、日期、摘要、来源、栏目标签），生成选择器规格；
# 采集时按同一规格解析每一页 HTML，把记录写成 result.json 的行。不含任何站点专用规则。
HTML_LIB = r'''# ==================== 通用 HTML 列表解析（标准库，无第三方依赖） ====================
import re as _html_re
from html.parser import HTMLParser as _HtmlParser

_HTML_VOID = {"area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"}
_HTML_SKIP_TEXT = {"script", "style", "noscript", "template"}
_HTML_BLOCK = {"address", "article", "aside", "blockquote", "br", "dd", "div", "dl", "dt", "fieldset", "figcaption",
               "figure", "footer", "form", "h1", "h2", "h3", "h4", "h5", "h6", "header", "hr", "li", "main", "nav",
               "ol", "p", "pre", "section", "table", "tbody", "td", "tfoot", "th", "thead", "tr", "ul"}
_HTML_RECORD_TAGS = {"div", "li", "tr", "article", "section", "dd", "dt", "p", "td", "figure", "dl"}
_HTML_DATE_RE = _html_re.compile(r"(?:19|20)\d{2}\s*[-/.年]\s*\d{1,2}\s*[-/.月]\s*\d{1,2}\s*日?")
_HTML_JUNK_HREF = _html_re.compile(r"^\s*(?:javascript:|#|mailto:|tel:)", _html_re.I)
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
    best = None
    for n in html_iter_elements(node):
        if n.tag != "a":
            continue
        href = (n.attrs.get("href") or "").strip()
        if not href or _HTML_JUNK_HREF.match(href):
            continue
        t = html_text_of(n)
        if len(t) < 2:
            continue
        if best is None or len(t) > len(best[1]):
            best = (n, t, href)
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


def extract_html_rows(html_text, spec, base_url=""):
    """按 HTML_SPEC 从一页 HTML 里提取记录（title/url/date/source/category/summary）；认不出返回空列表。"""
    import urllib.parse as _up
    spec = spec or {}
    cont = spec.get("container") or {}
    want_cls = set(cont.get("classes") or [])
    if not cont.get("tag") or not want_cls:
        return []
    root = parse_html_dom(html_text)
    nodes = [n for n in html_iter_elements(root)
             if n.tag == cont.get("tag") and want_cls.issubset(set(html_class_tokens(n)))]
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
        t_el = html_first_match(n, spec.get("title"))
        href = (t_el.attrs.get("href") or "").strip() if t_el is not None else ""
        if t_el is not None and href and not _HTML_JUNK_HREF.match(href) and len(html_text_of(t_el)) >= 2:
            title, url = html_text_of(t_el), href
        else:
            ba = html_best_anchor(n)
            title, url = (ba[1], ba[2]) if ba else ("", "")
        if not title or not url or len(title) < 2:
            continue
        full = html_text_of(n)
        date = ""
        d_el = html_first_match(n, spec.get("date"))
        if d_el is not None:
            m = _HTML_DATE_RE.search(html_text_of(d_el))
            if m:
                date = m.group(0)
        if not date:
            m = _HTML_DATE_RE.search(full)
            if m:
                date = m.group(0)
        sum_el = html_first_match(n, spec.get("summary"))
        summary = html_text_of(sum_el) if sum_el is not None else ""
        src_el = html_first_match(n, spec.get("source"))
        source = html_text_of(src_el) if src_el is not None else ""
        lab_el = html_first_match(n, spec.get("label"))
        category = html_text_of(lab_el) if lab_el is not None else ""
        url_abs = _up.urljoin(base_url, url) if base_url else url
        key = (url_abs, title)
        if key in seen:
            continue
        seen.add(key)
        rows.append({"title": _html_re.sub(r"\s+", " ", title), "url": url_abs, "date": date,
                     "source": source, "category": category, "summary": summary})
    return rows


def html_total_count(html_text):
    """从 HTML 里找总条数：优先隐藏 input（id/name 带 total/count/record/result/num/sum 且值为正整数），
    再找页面文字里的「相关结果 N 个 / 共 N 条 / 找到 N 条」等常见写法。找不到返回 None。"""
    for m in _html_re.finditer(r"<input\b[^>]*>", html_text or "", _html_re.I):
        tag = m.group(0)
        attrs = {}
        for am in _html_re.finditer(r'([\w:-]+)\s*=\s*(?:"([^"]*)"|\'([^\']*)\'|([^\s>]+))', tag):
            attrs[am.group(1).lower()] = am.group(2) if am.group(2) is not None else (am.group(3) if am.group(3) is not None else am.group(4))
        ident = (attrs.get("id", "") + " " + attrs.get("name", "")).lower()
        val = (attrs.get("value") or "").strip().replace(",", "")
        if val.isdigit() and 0 < int(val) < 10**9 and _html_re.search(r"total|count|record|result|num|sum", ident):
            return int(val)
    txt = html_text_of(parse_html_dom(html_text))
    m = _html_re.search(r"(?:相关结果|搜索结果|检索结果|共找到|找到|共|总计|约有?)\s*[:：]?\s*([\d,]+)\s*(?:个|条|项|篇|份|页)?", txt)
    if m:
        v = m.group(1).replace(",", "")
        if v.isdigit() and int(v) > 0:
            return int(v)
    return None


def infer_html_list_spec(html_text):
    """从第 1 页 HTML 自动推断列表结构（不写死站点/类名）：
    1) 按「标签+class 集合」把重复元素分组，挑像记录容器的（每条都有像样的链接文字，尽量带日期）；
    2) 被更外层记录容器包住、且文字明显更少的内层候选降分（避免选中标题块/时间块）；
    3) 在容器内部按类名/位置推断标题、摘要、日期、来源、栏目标签的子选择器；
    4) 用推出来的规格试抽一遍，抽不出多条不同标题就不采用。"""
    root = parse_html_dom(html_text)
    groups = {}
    for n in html_iter_elements(root):
        cls = html_class_tokens(n)
        if not cls or n.tag not in _HTML_RECORD_TAGS:
            continue
        groups.setdefault((n.tag, cls), []).append(n)
    cands = []
    for key, nodes in groups.items():
        cnt = len(nodes)
        if cnt < 3 or cnt > 300:
            continue
        tag, cls = key
        if _HTML_HINT_BAD.search(" ".join(cls).lower()):
            continue
        ok = 0
        date_hits = 0
        title_lens = []
        texts = []
        valid_nodes = []
        for n in nodes:
            ba = html_best_anchor(n)
            if not ba:
                continue
            txt = html_text_of(n)
            if len(txt) < 8:
                continue
            ok += 1
            valid_nodes.append(n)
            title_lens.append(len(ba[1]))
            texts.append(txt)
            if _HTML_DATE_RE.search(txt):
                date_hits += 1
        if ok < 3 or ok < cnt * 0.5:
            continue
        avg_title = sum(title_lens) / len(title_lens)
        avg_text = sum(len(t) for t in texts) / ok
        if avg_title < 6:
            continue
        date_ratio = date_hits / ok
        score = ok * 2.0 + min(avg_title, 40) * 1.2 + date_ratio * 45
        if 20 <= avg_text <= 900:
            score += 15
        elif avg_text > 2500:
            score -= 10
        score -= len(cls) * 0.5
        p = nodes[0].parent
        depth = 0
        while p is not None and depth < 6:
            pcls = ((p.attrs.get("class") or "") + " " + (p.attrs.get("id") or "")).lower()
            if p.tag in ("nav", "header", "footer", "aside") or _HTML_HINT_BAD.search(pcls):
                score -= 60
                break
            p = p.parent
            depth += 1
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
                date_ok = sum(1 for t in nonempty if _HTML_DATE_RE.search(t)) / max(1, len(nonempty))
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
                if any(_HTML_DATE_RE.search(t) for t in texts if t):
                    best_date = (1, k)
                    break
    src_sig = None
    if best_source is not None:
        src_sig = {"tag": best_source[1][0], "classes": list(best_source[1][1])}
    spec = {
        "container": {"tag": best["key"][0], "classes": list(best["key"][1])},
        "title": {"tag": best_title[1][0], "classes": list(best_title[1][1])} if best_title else None,
        "summary": {"tag": best_summary[1][0], "classes": list(best_summary[1][1])} if best_summary else None,
        "date": {"tag": best_date[1][0], "classes": list(best_date[1][1])} if best_date else None,
        "source": src_sig,
        "label": {"tag": best_label[1][0], "classes": list(best_label[1][1])} if best_label else None,
    }
    rows = extract_html_rows(html_text, spec)
    good = [r for r in rows if r.get("title") and r.get("url") and len(r["title"]) >= 3]
    if len(good) < 3 or len(good) < best["count"] * 0.5:
        return None
    if len({r["title"] for r in good}) < len(good) * 0.5:
        return None
    return spec
'''


exec(compile(HTML_LIB, "<html_list_lib>", "exec"), globals())


def html_forms(round_dir: Path, meta: dict) -> list:
    """把阶段页面里的 <form> 解析出来：[{action, method, enctype, fields}]（input/select/textarea 的 name→value）。"""
    stage2 = meta.get("stage2") if isinstance(meta.get("stage2"), dict) else {}
    seen = set()
    out = []
    for hname in [stage2.get("html") or "", "200.html", "seed.html", "412.html", "200返回的HTML.html", "412返回的HTML.html"]:
        if not hname or hname in seen:
            continue
        seen.add(hname)
        hp = Path(round_dir) / hname
        if not hp.is_file():
            continue
        try:
            htext = hp.read_text(encoding="utf-8", errors="replace")
        except Exception:
            continue
        for fm in re.finditer(r"<form[^>]*>(.*?)</form>", htext, re.S | re.I):
            tag, inner = fm.group(0), fm.group(1)
            act_m = re.search(r'action\s*=\s*["\']([^"\']*)', tag, re.I)
            met_m = re.search(r'method\s*=\s*["\']?([a-zA-Z]+)', tag, re.I)
            enc_m = re.search(r'enctype\s*=\s*["\']([^"\']*)', tag, re.I)
            fields = {}
            for im in re.finditer(r"<input[^>]*>", inner, re.I):
                itag = im.group(0)
                nm = re.search(r'\bname\s*=\s*["\']([^"\']+)', itag, re.I)
                if not nm:
                    continue
                name = html_lib.unescape(nm.group(1))
                typ = (re.search(r'\btype\s*=\s*["\']([^"\']+)', itag, re.I) or [None, "text"])[1].lower()
                if typ in ("submit", "button", "image", "reset", "file"):
                    continue
                if typ in ("checkbox", "radio") and "checked" not in itag.lower():
                    continue
                vm = re.search(r'\bvalue\s*=\s*["\']([^"\']*)', itag, re.I)
                val = html_lib.unescape(vm.group(1)) if vm else ("true" if typ == "checkbox" else "")
                if name not in fields:
                    fields[name] = val
            for sm in re.finditer(r"<select[^>]*name\s*=\s*[\"']([^\"']+)[\"'][^>]*>(.*?)</select>", inner, re.S | re.I):
                name = html_lib.unescape(sm.group(1))
                sel = re.search(r'<option[^>]*selected[^>]*value\s*=\s*["\']([^"\']*)', sm.group(2), re.I) or \
                    re.search(r'<option[^>]*value\s*=\s*["\']([^"\']*)', sm.group(2), re.I)
                if name not in fields:
                    fields[name] = html_lib.unescape(sel.group(1)) if sel else ""
            for tm in re.finditer(r"<textarea[^>]*name\s*=\s*[\"']([^\"']+)[\"'][^>]*>(.*?)</textarea>", inner, re.S | re.I):
                name = html_lib.unescape(tm.group(1))
                if name not in fields:
                    fields[name] = html_lib.unescape(tm.group(2)).strip()
            out.append({"action": html_lib.unescape(act_m.group(1)) if act_m else "",
                        "method": (met_m.group(1) if met_m else "get").lower(),
                        "enctype": (enc_m.group(1) if enc_m else "").lower(),
                        "fields": fields})
    return out


def form_template_from_html(round_dir: Path, meta: dict, api_path: str, body_fields: list) -> dict | None:
    """没样例时用页面表单组请求体：action 对得上接口路径、或字段名重叠最多的那个 form。"""
    want = {str(b).split(".")[-1].lower() for b in body_fields if b}
    best = None
    for fm in html_forms(round_dir, meta):
        fields = fm["fields"]
        if not fields:
            continue
        act_path = fm["action"].split("?")[0]
        if "://" in fm["action"]:
            act_path = urlsplit(fm["action"]).path
        overlap = len({n.split(".")[-1].lower() for n in fields} & want)
        action_match = bool(api_path) and act_path.rstrip("/") == api_path.rstrip("/")
        score = (2 if action_match else 0) + overlap
        if score <= 0:
            continue
        if best is None or score > best[0]:
            best = (score, fields)
    return best[1] if best else None


def _looks_wrapped_envelope(text) -> bool:
    """瑞数 XHR 加密后的请求/响应正文：不是 JSON，而是「随机字段名=0...」这种信封串（如 1xMnGSpN=0rm1j3...）。"""
    if not isinstance(text, str):
        return False
    t = text.strip()
    if not t or t[:1] in '{["<':
        return False
    return bool(re.match(r"^[A-Za-z0-9_][A-Za-z0-9_$\-]{1,64}=", t))


def _html_input_defaults(round_dir: Path, meta: dict) -> dict:
    """页面隐藏 input 的 class / name → value，给「从页面 JS 反推请求体模板」当默认值。"""
    defaults = {}
    stage2 = meta.get("stage2") if isinstance(meta.get("stage2"), dict) else {}
    texts = []
    for hname in (stage2.get("html") or "", "200.html", "200返回的HTML.html", "seed.html"):
        if not hname:
            continue
        hp = round_dir / hname
        if hp.is_file():
            try:
                texts.append(hp.read_text(encoding="utf-8", errors="replace"))
            except Exception:
                pass

    def attrs(tag):
        out = {}
        for m in re.finditer(r'([\w:-]+)\s*=\s*(["\'])(.*?)\2', tag, re.S):
            out[m.group(1).lower()] = html_lib.unescape(m.group(3))
        for m in re.finditer(r'([\w:-]+)\s*=\s*([^\s"\'>]+)', tag):
            out.setdefault(m.group(1).lower(), html_lib.unescape(m.group(2)))
        return out

    for text in texts:
        for tagm in re.finditer(r"<input\b[^>]*>", text, re.I):
            a = attrs(tagm.group(0))
            if "value" not in a:
                continue
            val = a.get("value", "")
            keys = (a.get("class", "") or "").split()
            if a.get("name"):
                keys.append(a["name"])
            for key in keys:
                k = str(key).strip().lower()
                if k and k not in defaults:
                    defaults[k] = val
    return defaults


def _js_var_defaults(src: str) -> dict:
    out = {}
    for m in re.finditer(r'\b(?:var|let|const)\s+([A-Za-z_$][\w$]*)\s*=\s*([\'"])([^\'"]*)\2', src):
        out.setdefault(m.group(1), m.group(3))
    for m in re.finditer(r'\b(?:var|let|const)\s+([A-Za-z_$][\w$]*)\s*=\s*(-?\d+(?:\.\d+)?)\s*[;,\n]', src):
        out.setdefault(m.group(1), m.group(2))
    return out


def _parse_js_object_literal(src: str, start: int):
    """从 src[start]=='{' 解析 JS 对象字面量，返回 (嵌套结构, 结束位置)。值保留字面量或 ("expr", 标识符)。"""
    n = len(src)

    def skip_ws(i):
        while i < n:
            if src[i] in " \t\r\n":
                i += 1
            elif src.startswith("//", i):
                j = src.find("\n", i)
                i = n if j < 0 else j + 1
            elif src.startswith("/*", i):
                j = src.find("*/", i + 2)
                i = n if j < 0 else j + 2
            else:
                break
        return i

    def read_string(i):
        q = src[i]
        i += 1
        buf = []
        while i < n:
            ch = src[i]
            if ch == "\\" and i + 1 < n:
                buf.append(src[i:i + 2])
                i += 2
                continue
            if ch == q:
                return "".join(buf), i + 1
            buf.append(ch)
            i += 1
        return "".join(buf), i

    def read_expr(i, stops):
        j = i
        depth = 0
        while j < n:
            ch = src[j]
            if ch in "'\"`":
                q = ch
                j += 1
                while j < n:
                    if src[j] == "\\":
                        j += 2
                        continue
                    if src[j] == q:
                        j += 1
                        break
                    j += 1
                continue
            if src.startswith("//", j):
                k = src.find("\n", j)
                j = n if k < 0 else k + 1
                continue
            if src.startswith("/*", j):
                k = src.find("*/", j + 2)
                j = n if k < 0 else k + 2
                continue
            if ch in "([{":
                depth += 1
                j += 1
                continue
            if ch in ")]}":
                if ch == "}" and depth == 0 and "}" in stops:
                    break
                depth = max(0, depth - 1)
                j += 1
                continue
            if depth == 0 and ch in stops:
                break
            j += 1
        return src[i:j].strip(), j

    def parse_obj(i):
        assert src[i] == "{"
        i = skip_ws(i + 1)
        out = {}
        while i < n:
            i = skip_ws(i)
            if i >= n:
                break
            if src[i] == "}":
                return out, i + 1
            if src[i] == ",":
                i += 1
                continue
            if src[i] in "'\"":
                key, i = read_string(i)
            else:
                m = re.match(r"[A-Za-z_$][\w$]*", src[i:])
                if not m:
                    _raw, i = read_expr(i, ",}")
                    if i < n and src[i] == ",":
                        i += 1
                    continue
                key = m.group(0)
                i += m.end()
            i = skip_ws(i)
            if i >= n or src[i] != ":":
                _raw, i = read_expr(i, ",}")
                if i < n and src[i] == ",":
                    i += 1
                continue
            i = skip_ws(i + 1)
            if i < n and src[i] == "{":
                val, i = parse_obj(i)
            else:
                raw, i = read_expr(i, ",}")
                raw = raw.strip()
                if raw[:1] in "'\"" and len(raw) >= 2 and raw[-1] == raw[0]:
                    q = raw[0]
                    val = ("lit", raw[1:-1].replace("\\" + q, q).replace("\\\\", "\\"))
                elif re.fullmatch(r"-?\d+(?:\.\d+)?", raw):
                    val = float(raw) if "." in raw else int(raw)
                elif raw in ("true", "false"):
                    val = ("lit", raw == "true")
                elif raw in ("null", "undefined", ""):
                    val = ("lit", "")
                else:
                    val = ("expr", raw)
            out[key] = val
            i = skip_ws(i)
            if i < n and src[i] == ",":
                i += 1
            elif i < n and src[i] == "}":
                return out, i + 1
        return out, i

    return parse_obj(start)


def _resolve_js_template(shape, inputs: dict, js_vars: dict):
    num_keys = {"pageno", "pageindex", "pagenum", "page", "pageidx", "pagesize", "size", "limit"}

    def leaf(key, v):
        kl = str(key).lower()
        if kl in inputs:
            s = str(inputs[kl]).strip()
            if kl in num_keys and re.fullmatch(r"-?\d+", s):
                try:
                    return int(s)
                except Exception:
                    return s
            return inputs[kl]
        if isinstance(v, tuple):
            if v[0] == "lit":
                return v[1]
            return js_vars.get(str(v[1]).strip(), "")
        if isinstance(v, (int, float)):
            return v
        return ""

    def walk(obj):
        out = {}
        for k, v in obj.items():
            out[k] = walk(v) if isinstance(v, dict) else leaf(k, v)
        return out

    return walk(shape)


def body_template_from_js(round_dir: Path, meta: dict, api_path: str):
    """瑞数 XHR 加密站：样例请求体是加密串，读不出 JSON 模板 →
    在页面 HTML/JS 里找发给这个接口的 data: JSON.stringify({...})，结构照抄，默认值取页面隐藏 input。"""
    if not api_path:
        return None
    inputs = _html_input_defaults(round_dir, meta)
    sources = []
    stage2 = meta.get("stage2") if isinstance(meta.get("stage2"), dict) else {}
    for name in (stage2.get("html") or "", "200.html", "200返回的HTML.html", "seed.html"):
        if not name:
            continue
        p = round_dir / name
        if p.is_file():
            try:
                sources.append((name, p.read_text(encoding="utf-8", errors="replace")))
            except Exception:
                pass
    try:
        for p in sorted(round_dir.iterdir()):
            if p.is_file() and p.suffix.lower() in (".js", ".mjs"):
                try:
                    sources.append((p.name, p.read_text(encoding="utf-8", errors="replace")))
                except Exception:
                    pass
    except Exception:
        pass
    for _name, txt in sources:
        if api_path not in txt:
            continue
        js_vars = _js_var_defaults(txt)
        for m in re.finditer(re.escape(api_path), txt):
            start = max(0, m.start() - 400)
            end = min(len(txt), m.end() + 2600)
            chunk = txt[start:end]
            for dm in re.finditer(r'data\s*:\s*(?:JSON\.stringify\s*\(\s*)?\{', chunk):
                brace = start + dm.end() - 1
                try:
                    shape, _ = _parse_js_object_literal(txt, brace)
                except Exception:
                    continue
                if isinstance(shape, dict) and shape:
                    tpl = _resolve_js_template(shape, inputs, js_vars)
                    if isinstance(tpl, dict) and tpl:
                        return tpl
    return None


def analyze_round(round_dir: Path) -> dict:
    """读导出的这一轮，抽出生成采集器需要的全部信息。"""
    round_dir = Path(round_dir)
    if repro is None:
        raise RuntimeError("找不到 main.py（同目录或 D:\\AI-TEST）")
    meta_path = repro.round_file(round_dir, "meta")
    meta = json.loads(meta_path.read_text(encoding="utf-8-sig"))
    url = meta.get("url") or ""
    host = urlsplit(url).hostname or ""
    known = KNOWN_SITES.get(host, {})

    secret = {}
    try:
        secret = json.loads(repro.round_file(round_dir, "secret").read_text(encoding="utf-8-sig"))
    except Exception:  # noqa: BLE001
        secret = {}

    # 挑战类型：瑞数 / 加速乐 / 双层（jiasule 在前，瑞数在后）
    challenge = detect_challenge_kinds(round_dir, meta, secret)
    has_ruishu = challenge["hasRuishu"]

    # 种子 cookie 名（值不读，只读名字；P 名按末位+1 推）。纯加速乐轮没有瑞数 O/P 配对。
    seed_names = []
    for c in meta.get("seedCookies") or []:
        if isinstance(c, dict) and c.get("name"):
            seed_names.append(c["name"])
    if not seed_names:
        seed_names = [c["name"] for c in (secret.get("seedCookies") or []) if isinstance(c, dict) and c.get("name")]
    o_name = p_name = enable_name = ""
    if has_ruishu:
        o_name = seed_names[0] if seed_names else ""
        p_name = next_cookie_name(o_name)
        # 2026-12-17：导出件写明了成对的是哪两个，就用它。第一个种子不一定是瑞数的
        # （www.nmpa.gov.cn 的第一个是 acw_tc），第一次打开就返回 200 的可能没有种子（zxgk.court.gov.cn）
        pair = meta.get("cookiePair")
        if isinstance(pair, dict) and pair.get("server") and pair.get("script"):
            o_name, p_name = str(pair["server"]), str(pair["script"])
        if not o_name and not p_name:
            # 2026-12-20：有的瑞数轮 412 不 Set-Cookie（没有服务端种子 cookie），只有挑战脚本写的 cookie。
            # 这种轮次没有 O/P 配对，P_NAME 取导出件里挑战脚本写出的那个 cookie 名（stage2.newCookies / setCookies）。
            cand = []
            st2meta = meta.get("stage2") if isinstance(meta.get("stage2"), dict) else {}
            for c in (st2meta.get("newCookies") or []) + (st2meta.get("setCookies") or []):
                if isinstance(c, dict) and c.get("name"):
                    cand.append(str(c["name"]))
            if not cand:
                st2sec = secret.get("stage2") if isinstance(secret.get("stage2"), dict) else {}
                for c in (st2sec.get("newCookies") or []) + (st2sec.get("setCookies") or []):
                    if isinstance(c, dict) and c.get("name"):
                        cand.append(str(c["name"]))
            if cand:
                p_name = next((n for n in cand if len(n) >= 8), cand[0])
        enable_name = ("enable_" + o_name[:-1]) if len(o_name) > 1 else ""

    # 请求线索：observedRequests（两段导出的索引）优先，老导出回落 KNOWN_SITES
    observed = [r for r in (meta.get("observedRequests") or []) if isinstance(r, dict)]
    # 本站的排前面：瑞数只改发给本站的请求，别的网站的（统计之类）不是业务接口
    page_host = urlsplit(url).netloc
    observed.sort(key=lambda r: (r.get("host") or page_host) != page_host)
    # 保护脚本给每个请求加的参数（导出件里有名字）：发请求时它自己会加，不算接口的字段
    added = {str(x) for x in (meta.get("addedParams") or [])}
    api_path, body_fields, api_match, api_host = "", [], "", page_host
    http_method = "POST"
    api_origin = ""  # clicked / observed / post / known / observed_get / page_url / form
    # 2026-12-17：导出时点开的是哪个接口，就用哪个。没记的（老导出，或者点开的是页面那一行）：内置表里写了的接口这次看到了，就用它
    # （华能电商首页先发 saveClickCount，按下面「第一个带正文的 POST」会认错）
    clicked = meta.get("clickedRequest")
    chosen = clicked if isinstance(clicked, dict) and clicked.get("path") else None
    if chosen is not None:
        api_origin = "clicked"
    if chosen is None and known.get("apiPath"):
        chosen = next((r for r in observed if r.get("path") == known["apiPath"]), None)
        if chosen is not None:
            api_origin = "observed"
    if chosen:
        http_method = (chosen.get("method") or "GET").upper()
        api_path = chosen["path"]
        api_match = api_path
        api_host = chosen.get("host") or page_host
        names = chosen.get("paramNames") if http_method == "GET" else chosen.get("bodyNames")
        body_fields = [n for n in (names or []) if n not in added]
    for r in observed:
        if api_path:
            break
        if r.get("method", "").upper() == "POST" and (r.get("bodyNames") or []):
            path = r.get("path") or ""
            if path:
                api_path = path
                body_fields = list(r.get("bodyNames") or [])
                api_match = path
                api_host = r.get("host") or page_host
                http_method = "POST"
                api_origin = "post"
                break
    if not api_path:
        api_path = known.get("apiPath", "")
        api_match = known.get("apiMatch", api_path.rstrip("/").rsplit("/", 1)[-1] if api_path else "")
        body_fields = list(known.get("bodyFields", []))
        if api_path:
            api_origin = "known"
    if not api_path:
        # 2026-12-19：从 observedRequests 里找带分页参数的 GET（含页面文档请求 Document：整页 HTML 就是数据接口）。
        # 不再只认 start/page/offset/pageNo 这几个精确名字，pageNum/pageSize 等分页参数也认；同名候选按
        # 「同站 + Document + 路径与页面一致 + 有明确页码 + 有每条条数 + 有搜索词」打分。
        page_path = urlsplit(url).path or ""
        scored = []
        for r in observed:
            if r.get("method", "").upper() != "GET":
                continue
            names = [str(n) for n in (r.get("paramNames") or [])]
            rpath = r.get("path") or ""
            if not names or not rpath:
                continue
            norm = {_last_name(n) for n in names}
            has_page = bool(norm & (PAGE_KEYS | OFFSET_KEYS))
            has_ambig = bool(norm & AMBIG_PAGE_KEYS)
            if not (has_page or has_ambig):
                continue
            score = 0.0
            if (r.get("host") or page_host) == page_host:
                score += 4
            if str(r.get("type") or "").lower() == "document":
                score += 4
            if page_path and rpath.rstrip("/") == page_path.rstrip("/"):
                score += 5
            if has_page:
                score += 5
            if norm & SIZE_KEYS:
                score += 2
            if norm & SEARCH_KEYS:
                score += 1
            score += min(len(names), 12) * 0.1
            scored.append((score, r))
        if scored:
            scored.sort(key=lambda x: -x[0])
            r = scored[0][1]
            api_path = r.get("path") or ""
            api_match = api_path
            api_host = r.get("host") or page_host
            body_fields = [n for n in (r.get("paramNames") or []) if n not in added]
            http_method = "GET"
            api_origin = "observed_get"
    if not api_path and urlsplit(url).query:
        # 没有 observedRequests 时，页面地址自己带分页参数的 GET 页面也可以当接口
        pq = query_fields(urlsplit(url).query)
        if {_last_name(k) for k in pq} & (PAGE_KEYS | OFFSET_KEYS):
            api_path = urlsplit(url).path or ""
            api_match = api_path
            api_host = urlsplit(url).netloc or page_host
            body_fields = list(pq.keys())
            http_method = "GET"
            api_origin = "page_url"

    # 2026-12-19：没有 clickedRequest、请求里也没有能认的接口（导出时停在首页、还没发搜索请求）→ 用页面里的 POST 表单当接口
    form_api = None
    if not api_path:
        cands = [f for f in html_forms(round_dir, meta) if f["fields"]]

        def _fs(f):
            nm = " ".join(f["fields"]).lower()
            score = 2 if any(k in nm for k in ("search", "query", "keyword", "key")) else 0
            score += min(len(f["fields"]), 6)
            score += 1 if f["method"] == "post" else 0
            return score

        if cands:
            form_api = max(cands, key=_fs)
            act = form_api["action"]
            act_path = urlsplit(act).path if "://" in act else act.split("?")[0]
            if act_path:
                api_path = act_path
                api_match = api_path
                body_fields = list(form_api["fields"].keys())
                http_method = (form_api["method"] or "post").upper()
                api_origin = "form"

    # 2026-12-20：导出时的页面地址本身是 POST 接口/非 GET 数据接口（如 epub 的 /Dxb/IndexQuery 或点开的翻页接口
    # /Dxb/PageQuery，GET 这些路径只回 400）→ 挑战/加载页面改用站点根。只要页面地址路径出现在 observedRequests
    # 的非 GET 请求里（Document POST 等）也算，不只跟 clickedRequest 的 api_path 比。
    page_url = url
    _pu = urlsplit(url)
    _non_get_paths = set()
    if api_path and http_method != "GET":
        _non_get_paths.add(api_path.rstrip("/"))
    for _r in observed:
        if str(_r.get("method") or "").upper() != "GET" and _r.get("path"):
            _non_get_paths.add(str(_r["path"]).split("?")[0].rstrip("/"))
    if _non_get_paths and _pu.path.rstrip("/") in _non_get_paths:
        page_url = f"{_pu.scheme}://{_pu.netloc}/"

    # 2026-12-18：接口带 sign 头（页面 ajax.js 用 MD5+secret 自己算的，如药监）→ 需要走 SIGN_MODE
    sign_mode = False
    hdr_src = chosen if isinstance(chosen, dict) and chosen.get("headerNames") else None
    if hdr_src is None:
        hdr_src = next((r for r in observed
                        if (r.get("path") or "") == api_path and (r.get("method") or "").upper() == http_method), None)
    if hdr_src:
        hnames = {str(h).lower() for h in (hdr_src.get("headerNames") or [])}
        sign_mode = bool(hnames & {"sign", "signature", "x-sign"})

    # ── 从 observedSamples 拿请求体模板、Content-Type、响应样例（reproContract 4）──
    samples = [x for x in (secret.get("observedSamples") or []) if isinstance(x, dict)]
    sample = None
    for x in samples:
        if (x.get("path") or "") == api_path and (x.get("method") or "").upper() == http_method:
            sample = x
            break
    if sample is None:
        sample = next((x for x in samples if (x.get("path") or "") == api_path), None)

    ct = ""
    if chosen and chosen.get("contentType"):
        ct = str(chosen.get("contentType"))
    elif sample and sample.get("contentType"):
        ct = str(sample.get("contentType"))
    if not ct:
        for r in observed:
            if (r.get("path") or "") == api_path and (r.get("method") or "").upper() == http_method and r.get("contentType"):
                ct = str(r.get("contentType"))
                break
    if not ct and form_api is not None:
        ct = "multipart/form-data" if "multipart" in form_api.get("enctype", "") else "application/x-www-form-urlencoded"
    ct_l = ct.lower()
    if ct_l.startswith("multipart"):
        body_kind = "multipart"
    elif "x-www-form-urlencoded" in ct_l:
        body_kind = "form"
    else:
        body_kind = "json"

    body_template = None
    raw_body = sample.get("body") if sample else None
    if isinstance(raw_body, str) and raw_body.strip():
        txt = raw_body.strip()
        try:
            obj = json.loads(txt)
            if isinstance(obj, (dict, list)):
                body_template = obj
        except Exception:
            if body_kind == "form":
                from urllib.parse import parse_qsl
                body_template = {k: v for k, v in parse_qsl(txt, keep_blank_values=True)}

    # GET 接口的参数在地址里：样例的 query 是地址「?」后面的原文，瑞数加的那个导出时已经去掉（2026-12-17 以前的导出没有这一项）
    # 2026-12-19：有的站保护脚本把业务参数整个加密成一个长动态参数（如 creditchina 的 rcwCQitg），样例里只剩这一串：
    # 先去掉这种动态参数；模板空了就用页面地址上的查询参数（搜索条件在地址里的站）。
    if body_template is None and http_method == "GET" and sample and isinstance(sample.get("query"), str):
        qf = query_fields(sample["query"], added)
        qf = {k: v for k, v in qf.items() if not looks_dynamic_token(v)}
        body_template = qf or None
    if body_template is None and http_method == "GET" and url:
        pq = query_fields(urlsplit(url).query)
        pq = {k: v for k, v in pq.items() if not looks_dynamic_token(v)}
        if pq:
            body_template = pq

    # 2026-12-19：接口返回 HTML（不是 JSON）时插件不给样例（如 qikan.cqvip.com 的 /Search/SearchList）。
    # 退一步从阶段二页面的隐藏 input 里找 JSON 值（名字和请求的正文/参数名对得上，如 preSearchParamModelJson → searchParamModel）。
    if body_template is None and body_fields and api_path:
        stage2 = meta.get("stage2") if isinstance(meta.get("stage2"), dict) else {}
        for hname in (stage2.get("html") or "", "200.html", "200返回的HTML.html"):
            if not hname:
                continue
            hp = round_dir / hname
            if not hp.is_file():
                continue
            try:
                htext = hp.read_text(encoding="utf-8", errors="replace")
            except Exception:
                continue
            names = [(str(b), str(b).lower()) for b in body_fields if b]
            for tagm in re.finditer(r"<input[^>]*>", htext, re.I):
                tag = tagm.group(0)
                tl = tag.lower()
                vm = re.search(r"value\s*=\s*(['\"])(.*?)\1", tag, re.S | re.I)
                if not vm:
                    continue
                val = html_lib.unescape(vm.group(2)).strip()
                if val[:1] not in "{[":
                    continue
                try:
                    parsed = json.loads(val)
                except Exception:
                    continue
                hit = next((orig for orig, low in names if low in tl), None)
                if hit is None:
                    continue
                body_template = {hit: json.dumps(parsed, ensure_ascii=False)}
                break
            if body_template is not None:
                break

    # 没有样例、页面里也没有同名 hidden JSON → 用页面表单（action 对得上 / 字段重叠）组请求体
    if body_template is None and body_fields and api_path:
        form_tpl = form_template_from_html(round_dir, meta, api_path, body_fields)
        if form_tpl:
            body_template = form_tpl

    # 2026-12-19：瑞数 XHR 加密站：样例请求体/响应体都是「随机字段=0...」加密串，不是 JSON。
    # 请求模板从页面 JS 的 data: JSON.stringify({...}) 反推（默认值取隐藏 input）；采集时走 iv8 XHR 往返：
    # 请求体用页面脚本加密后的正文，响应 add_resource 注回同一个 XHR 让页面脚本解密。
    resp_text = sample.get("response") if isinstance(sample, dict) else None
    request_wrapped = (body_kind != "form" and body_template is None and _looks_wrapped_envelope(raw_body))
    resp_ct = str((sample or {}).get("responseContentType") or "").lower()
    response_wrapped = bool(_looks_wrapped_envelope(resp_text) and ("json" in resp_ct or request_wrapped))
    wrapped_xhr = bool(request_wrapped or response_wrapped)
    if body_template is None and wrapped_xhr and api_path and http_method.upper() != "GET":
        js_tpl = body_template_from_js(round_dir, meta, api_path)
        if isinstance(js_tpl, dict) and js_tpl:
            body_template = js_tpl

    resp_obj = None
    if sample and isinstance(sample.get("response"), str):
        try:
            resp_obj = json.loads(sample["response"])
        except Exception:
            resp_obj = None

    json_fields: list[list[str]] = []

    def _parse_nested(obj, prefix):
        if isinstance(obj, dict):
            for k, v in list(obj.items()):
                if isinstance(v, str) and v.strip()[:1] in "{[":
                    try:
                        sub = json.loads(v)
                    except Exception:
                        sub = None
                    if isinstance(sub, (dict, list)):
                        obj[k] = sub
                        json_fields.append(prefix + [k])
                        _parse_nested(sub, prefix + [k])
                elif isinstance(v, dict):
                    _parse_nested(v, prefix + [k])

    if isinstance(body_template, dict):
        _parse_nested(body_template, [])

    paging = {"page": None, "size": None, "search": None, "mode": None, "zeroBased": None}
    ambig_page = []  # [(路径, 样例值)]
    fuzzy_page = []  # [(路径, 样例值, 名字)]：名字里带 page 但不在 PAGE_KEYS 里（如 currPageX / pageCurrent）

    def _find_paging(obj, prefix):
        if isinstance(obj, dict):
            for k, v in obj.items():
                kl = str(k).lower()
                if isinstance(v, bool) or v is None:
                    num, vnum = False, None
                elif isinstance(v, (int, float)):
                    num, vnum = True, v
                elif isinstance(v, str) and re.fullmatch(r"-?\d+", v.strip()):
                    num, vnum = True, int(v)
                else:
                    num, vnum = False, None
                if paging["page"] is None and num:
                    if kl in PAGE_KEYS:
                        paging["page"] = prefix + [k]
                        paging["mode"] = "index"
                        paging["zeroBased"] = (vnum == 0)
                    elif kl in OFFSET_KEYS:
                        paging["page"] = prefix + [k]
                        paging["mode"] = "offset"
                        paging["zeroBased"] = True
                    elif kl in AMBIG_PAGE_KEYS and not ambig_page:
                        ambig_page.append((prefix + [k], vnum))
                    elif "page" in kl and not re.search(r"size|limit|count|total|rows|perpage|length|sum|pages", kl):
                        # 2026-12-20：找不到标准分页字段时的兜底——名字里带 page 的数字字段（排除 pageSize/totalPage/pageCount 等）
                        fuzzy_page.append((prefix + [k], vnum, kl))
                if paging["size"] is None and num and kl in SIZE_KEYS:
                    paging["size"] = prefix + [k]
                if paging["search"] is None and kl in SEARCH_KEYS and not isinstance(v, (dict, list)):
                    paging["search"] = prefix + [k]
                if isinstance(v, dict):
                    _find_paging(v, prefix + [k])

    if isinstance(body_template, dict):
        _find_paging(body_template, [])

    # 模板里没有分页字段（如华能电商抓到的请求只发了 type）→ 从响应回显补
    if isinstance(resp_obj, dict):
        if body_template is None:
            body_template = {}
        if paging["page"] is None and isinstance(body_template, dict):
            for k in ("start", "offset", "begin", "pageIndex", "pageNo"):
                if isinstance(resp_obj.get(k), (int, float)) and not isinstance(resp_obj.get(k), bool):
                    body_template.setdefault(k, resp_obj[k])
                    paging["page"] = [k]
                    paging["mode"] = "offset" if k.lower() in OFFSET_KEYS else "index"
                    paging["zeroBased"] = (resp_obj[k] == 0)
                    break
        if paging["size"] is None and isinstance(body_template, dict):
            for k in ("limit", "pageSize", "size"):
                if isinstance(resp_obj.get(k), (int, float)) and not isinstance(resp_obj.get(k), bool):
                    body_template.setdefault(k, resp_obj[k])
                    paging["size"] = [k]
                    break

    # 2026-12-19：GET 接口的请求模板里仍没有页码（如页面地址只带搜索条件）→ 看响应 JSON 回显的 page/pageNum（可嵌套，如 data.page）；
    # 每页条数在模板/响应里都没有时，页面脚本里出现过 pageSize 之类的名字就补上（值取响应列表条数，取不到写 10）。
    if http_method == "GET" and isinstance(resp_obj, dict) and isinstance(body_template, dict):
        def _echo_number_pairs(obj, keys):
            out = []

            def walk(x):
                if isinstance(x, dict):
                    for kk, vv in x.items():
                        if str(kk).lower() in keys:
                            if isinstance(vv, (int, float)) and not isinstance(vv, bool):
                                out.append((kk, int(vv)))
                            elif isinstance(vv, str) and re.fullmatch(r"-?\d+", vv.strip()):
                                out.append((kk, int(vv.strip())))
                        if isinstance(vv, dict):
                            walk(vv)
            walk(obj)
            return out

        if paging["page"] is None:
            pairs = _echo_number_pairs(resp_obj, PAGE_KEYS | OFFSET_KEYS)
            picked = next(((k, v) for k, v in pairs if k in body_template), None) or (pairs[0] if pairs else None)
            if picked:
                kk, val = picked
                body_template.setdefault(kk, val)
                kl = kk.lower()
                paging["page"] = [kk]
                paging["mode"] = "offset" if kl in OFFSET_KEYS else "index"
                paging["zeroBased"] = (val == 0) if kl in PAGE_KEYS else True
        if paging["size"] is None and paging["page"]:
            js_blob = ""
            try:
                for jp in round_dir.glob("*.js"):
                    js_blob += jp.read_text(encoding="utf-8", errors="replace")[:400000]
            except Exception:
                js_blob = ""
            for cand in ("pageSize", "page_size", "rowsPerPage", "perPage", "limit", "size"):
                if re.search(r"(?<![A-Za-z0-9_])" + re.escape(cand) + r"(?![A-Za-z0-9_])", js_blob):
                    best, stack = [], [resp_obj]
                    while stack:
                        cur = stack.pop()
                        if isinstance(cur, list):
                            if cur and any(isinstance(i, dict) for i in cur) and len(cur) > len(best):
                                best = cur
                            stack.extend(cur[:5])
                        elif isinstance(cur, dict):
                            stack.extend(cur.values())
                    body_template.setdefault(cand, len(best) if 1 < len(best) <= 100 else 10)
                    paging["size"] = [cand]
                    break
    # 2026-12-19：请求体模板里没有分页字段（模板本身是搜索表单）→ 从这一页/返回 HTML 的 <form> 里找翻页表单。
    # 字段名按最后一段认（pageModel.pageNum → pagenum，带点号也认），翻页接口和整套表单字段一起记下来。
    if paging["page"] is None:
        def _seg(name):
            return str(name).split(".")[-1].lower()

        best_form = None
        for fm in html_forms(round_dir, meta):
            flds = fm["fields"]
            if not flds:
                continue
            page_name = next((n for n in flds if _seg(n) in PAGE_KEYS), None) or \
                next((n for n in flds if _seg(n) in OFFSET_KEYS), None)
            if not page_name:
                continue
            act = fm["action"] or ""
            act_path = urlsplit(act).path if "://" in act else act.split("?")[0]
            if not act_path:
                continue
            size_name = next((n for n in flds if _seg(n) in SIZE_KEYS), None)
            raw_pv = str(flds.get(page_name, "")).strip()
            pv = int(raw_pv) if re.fullmatch(r"-?\d+", raw_pv) else None
            score = (3 if act_path.rstrip("/") != api_path.rstrip("/") else 0) \
                + (2 if fm["method"] == "post" else 0) \
                + (2 if size_name else 0) + (1 if pv is not None else 0)
            if best_form is None or score > best_form[0]:
                best_form = (score, fm, page_name, size_name, act_path, pv)
        if best_form is not None:
            _score, _fm, _page_name, _size_name, _act_path, _pv = best_form
            _mode = "offset" if _seg(_page_name) in OFFSET_KEYS else "index"
            paging["page"] = [_page_name]
            paging["size"] = [_size_name] if _size_name else None
            paging["mode"] = _mode
            paging["zeroBased"] = (_pv == 0) if _pv is not None else (_mode == "offset")
            paging["action"] = _act_path
            paging["method"] = (_fm["method"] or "post").upper()
            paging["viaForm"] = True
            paging["formFields"] = dict(_fm["fields"])
    # 2026-12-20：导出时点开的是翻页接口（如 /Dxb/PageQuery）时，第 1 页的搜索表单提交是另一个接口
    # （如 /Dxb/IndexQuery）：从 observedRequests 里的非 GET 表单提交（Document POST，带 bodyNames）或导出页面
    # 里 action 不同的表单，找出第 1 页提交地址和字段；并从结果页表单字段的值里推搜索词（出现最多的非空文本值），
    # 采集时填回首页搜索表单（如 searchStr），第 1 页提交后才能拿到结果页和最新 token。
    if paging.get("viaForm") and (paging.get("action") or "").rstrip("/") == api_path.rstrip("/"):
        _page_cands = []
        for _r in observed:
            _rp = str(_r.get("path") or "")
            if not _rp or _rp.rstrip("/") == api_path.rstrip("/"):
                continue
            if str(_r.get("method") or "").upper() != "GET" and (_r.get("bodyNames") or []):
                _sc = (5 if str(_r.get("type") or "").lower() == "document" else 0) + len(_r.get("bodyNames") or []) * 0.1
                _page_cands.append((_sc, _rp, list(_r.get("bodyNames") or []), str(_r.get("method") or "POST").upper()))
        if not _page_cands:
            for _fm2 in html_forms(round_dir, meta):
                _act = _fm2.get("action") or ""
                _ap2 = (urlsplit(_act).path if "://" in _act else _act.split("?")[0]).rstrip("/")
                if _ap2 and _ap2 != api_path.rstrip("/") and _fm2.get("fields"):
                    _page_cands.append((len(_fm2["fields"]) * 0.1, _ap2, list(_fm2["fields"].keys()), (_fm2.get("method") or "post").upper()))
        if _page_cands:
            _page_cands.sort(key=lambda x: -x[0])
            _sc0, _pa, _pf, _pm = _page_cands[0]
            paging["pageAction"] = _pa
            paging["pageFields"] = _pf
            paging["pageMethod"] = _pm
            _word_counts = {}
            for _k, _v in (paging.get("formFields") or {}).items():
                if not isinstance(_v, str):
                    continue
                _s = _v.strip()
                if not (2 <= len(_s) <= 40):
                    continue
                if re.fullmatch(r"[\d\s\-+.,:]+", _s) or _s.lower() in ("true", "false"):
                    continue
                if re.fullmatch(r"[A-Za-z0-9_\-./=+]{24,}", _s):
                    continue
                if _s.startswith(("{", "[", "<", "http")):
                    continue
                _word_counts[_s] = _word_counts.get(_s, 0) + 1
            if _word_counts:
                _bw = max(_word_counts.items(), key=lambda kv: kv[1])
                if _bw[1] >= 2:
                    paging["searchHint"] = _bw[0]
    # 2026-12-20：标准分页字段都没认出来时，名字里带 page 的数字字段当页码（排除 size/limit/count/total/rows 等）；
    # 越像页码名字的越优先（page 开头/结尾、带 num/no/index/cur/current 的优先），比后面的模糊 index 优先。
    if paging["page"] is None and fuzzy_page:
        def _fuzzy_page_score(item):
            _kl = item[2]
            _sc = 0.0
            if _kl.startswith("page") or _kl.endswith("page") or "currpage" in _kl or "currentpage" in _kl:
                _sc += 6
            if any(x in _kl for x in ("num", "no", "index", "idx", "cur", "current")):
                _sc += 3
            return _sc - len(_kl) * 0.1
        fuzzy_page.sort(key=lambda it: -_fuzzy_page_score(it))
        _path, _val, _kl = fuzzy_page[0]
        paging["page"] = _path
        paging["mode"] = "index"
        paging["zeroBased"] = (_val == 0)
    # 2026-12-19：请求体里没有明确页码字段、只有 index 这类模糊名字时（如 ecp.sgcc.com.cn 的
    # {"index":2,"size":20}，响应里 rownum 从 21 开始说明 index 是 1 起的页码），没有其它页码线索才用它；
    # 像 creditchina 同时有 index 和 page 时，明确的 page 优先，不会被 index 抢走。
    if paging["page"] is None and ambig_page:
        _path, _val = ambig_page[0]
        paging["page"] = _path
        paging["mode"] = "index"
        paging["zeroBased"] = (_val == 0)
    if body_template is None:
        body_template = {}
    if isinstance(body_template, dict) and body_template:
        body_fields = list(body_template.keys())

    # 2026-12-19：数据接口是页面文档（Document GET）或样例返回 HTML 的站：从导出的第 1 页 HTML 推断通用列表结构
    # （容器/标题/日期/摘要/来源/栏目标签），采集时把每页 HTML 解析成行写入 result.json；认不出就维持原来的存 HTML 行为。
    first_page_html = ""
    stage2_meta = meta.get("stage2") if isinstance(meta.get("stage2"), dict) else {}
    for _hname in (stage2_meta.get("html") or "", "200.html", "200返回的HTML.html", "seed.html"):
        if not _hname:
            continue
        _hp = round_dir / _hname
        if _hp.is_file():
            try:
                first_page_html = _hp.read_text(encoding="utf-8", errors="replace")
            except Exception:
                first_page_html = ""
            if first_page_html:
                break
    resp_is_html = False
    if api_path:
        if isinstance(chosen, dict) and str(chosen.get("type") or "").lower() == "document":
            resp_is_html = True
        if isinstance(sample, dict) and "html" in str(sample.get("responseContentType") or "").lower():
            resp_is_html = True
        if not resp_is_html and not sample and http_method == "GET" and \
                (urlsplit(url).path or "").rstrip("/") == api_path.rstrip("/"):
            # 页面即接口：没有 JSON 样例，数据请求就是当前页面 URL 的 GET 请求
            resp_is_html = True
    html_spec, html_total = None, None
    if resp_is_html and first_page_html:
        try:
            html_spec = infer_html_list_spec(first_page_html)
        except Exception:
            html_spec = None
        try:
            html_total = html_total_count(first_page_html)
        except Exception:
            html_total = None

    # 2026-12-20：插件导出的「点开请求的实际请求头值」（round.secret.json 的 clickedRequestHeaders，仅 secret 文件）：
    # 用于登录态/鉴权接口（Authorization、EncryptAesKey、language、自定义签名头等）；采集时写进 common.py 的
    # EXTRA_HEADERS 带上（Cookie 拆进 EXTRA_COOKIES 并进 session）。也支持手改 common.py 的 EXTRA_HEADERS 补值。
    extra_headers, extra_cookies = {}, {}
    raw_ch = secret.get("clickedRequestHeaders")
    if raw_ch is None:
        raw_ch = secret.get("clickedHeaders")
    _hdr_pairs = []
    if isinstance(raw_ch, list):
        for _it in raw_ch:
            if isinstance(_it, dict) and _it.get("name") is not None:
                _hdr_pairs.append((str(_it["name"]), str(_it.get("value") or "")))
            elif isinstance(_it, (list, tuple)) and len(_it) >= 2:
                _hdr_pairs.append((str(_it[0]), str(_it[1])))
    elif isinstance(raw_ch, dict):
        for _k, _v in raw_ch.items():
            _hdr_pairs.append((str(_k), str(_v)))
    _skip_replay_hdrs = {"host", "content-length", "connection", "transfer-encoding", "accept-encoding",
                         "cookie", "content-type", "referer", "origin", "user-agent"}
    for _nm, _val in _hdr_pairs:
        _nl = _nm.strip().lower()
        if not _nl or _nl.startswith(":") or _nl.startswith("sec-"):
            continue
        if _nl == "cookie":
            for _part in _val.split(";"):
                if "=" in _part:
                    _ck, _cv = _part.strip().split("=", 1)
                    # 加速乐的 __jsluid_*/__jsl_clearance_* 由现场挑战生成，导出里的旧值不能覆盖新值
                    if _ck and not _ck.lower().startswith("__jsl"):
                        extra_cookies[_ck] = _cv
            continue
        if _nl in _skip_replay_hdrs or len(_val) > 16384:
            continue
        extra_headers[_nm.strip()] = _val
    clicked_hdr_names = []
    if isinstance(clicked, dict):
        clicked_hdr_names = [str(x) for x in (clicked.get("headerNames") or [])]
    _covered_hdrs = {k.lower() for k in extra_headers}
    missing_auth_headers = [h for h in clicked_hdr_names
                            if re.search(r"authorization|auth-|token|encryptaeskey", h, re.I) and h.lower() not in _covered_hdrs]

    # 2026-12-19：页面脚本里认出图形验证码接口（verify/getVerify + verify/checkVerify + verifyInput 之类）。
    # 生成的项目碰到接口要求验证码时用 ddddocr 自动识别提交；其它站点认不出就留空，不影响原流程。
    captcha = {}
    try:
        js_all = ""
        for jp in round_dir.glob("*.js"):
            js_all += "\n" + jp.read_text(encoding="utf-8", errors="replace")

        def _cap_path(raw, host_netloc):
            raw = html_lib.unescape(str(raw)).split("#")[0].strip()
            q = ""
            if "?" in raw:
                raw, q = raw.split("?", 1)
            if raw.startswith("http://") or raw.startswith("https://"):
                u = raw
            else:
                scheme = urlsplit(url).scheme or "https"
                origin = f"{scheme}://{host_netloc}"
                api_dir = api_path.rsplit("/", 1)[0] + "/" if "/" in api_path else "/"
                u = (origin + raw) if raw.startswith("/") else (origin + api_dir + raw.lstrip("/"))
            return u, q

        m_get = re.search(r"""['"]([^'"]*(?:getVerify|get_verify|verify/get|captchaImage|getCaptcha|captcha/get)[^'"]*)['"]""", js_all, re.I)
        m_check = re.search(r"""['"]([^'"]*(?:checkVerify|check_verify|verify/check|checkCaptcha|captcha/check)[^'"]*)['"]""", js_all, re.I)
        if m_get and m_check and api_host:
            get_url, get_q = _cap_path(m_get.group(1), api_host)
            check_url, _ = _cap_path(m_check.group(1), api_host)
            near_i = js_all.find(m_check.group(1))
            near = js_all[near_i:near_i + 900] if near_i >= 0 else ""
            field = ""
            fm = re.search(r"""['"]?([A-Za-z0-9_]*verify[A-Za-z0-9_]*input[A-Za-z0-9_]*)['"]?\s*:""", near, re.I) or \
                re.search(r"""['"]?([A-Za-z0-9_]*(?:verifyInput|captchaCode|imgCode|checkCode|code|answer))['"]?\s*:\s*(?:txt|code|val|input)\b""", near, re.I)
            if fm:
                field = fm.group(1)
            ok_field, ok_value = "", 0
            om = re.search(r"\.([A-Za-z_][A-Za-z0-9_]*)\s*===?\s*0\b", near)
            if om:
                ok_field, ok_value = om.group(1), 0
            ck_m = re.search(r"""setCookie[^(]*\(\s*['"]([A-Za-z0-9_]+)['"]\s*,\s*['"]([^'"]+)['"]""", near)
            cache_param = ""
            for kv in (get_q or "").split("&"):
                k = kv.split("=")[0].strip()
                if k:
                    cache_param = k
                    break
            scan_blob = js_all
            for hn in ("seed.html", "200.html", "412.html"):
                hp = round_dir / hn
                if hp.is_file():
                    try:
                        scan_blob += "\n" + hp.read_text(encoding="utf-8", errors="replace")[:400000]
                    except Exception:
                        pass
            hm_m = re.search(r"hm\.baidu\.com/hm\.js\?([0-9A-Za-z_-]{8,})", scan_blob)
            yfx_m = re.search(r"""_yfx_website\s*=\s*["']([^"']+)["']""", scan_blob)
            captcha = {"getUrl": get_url, "checkUrl": check_url, "field": field or "verifyInput",
                       **({"okField": ok_field} if ok_field else {}), "okValue": ok_value,
                       **({"cacheParam": cache_param} if cache_param else {}),
                       **({"cookieName": ck_m.group(1), "cookieValue": ck_m.group(2)} if ck_m else {}),
                       **({"hmId": hm_m.group(1)} if hm_m else {}),
                       **({"yfxId": yfx_m.group(1)} if yfx_m else {})}
    except Exception:
        captcha = {}

    # 第 1/2 段脚本文件的真实名字（给 源码文件/ 用）
    files = sorted(p.name for p in round_dir.iterdir() if p.is_file())
    scripts = [n for n in files if re.match(r"^\d{3}_.*\.m?js$", n, re.I)]
    return {
        "roundDir": str(round_dir),
        "meta": meta,
        "host": host,
        "url": url,
        "userAgent": meta.get("userAgent") or "",
        "oName": o_name,
        "pName": p_name,
        "enableName": enable_name,
        "apiPath": api_path,
        "apiMatch": api_match,
        "apiUrl": (f"{urlsplit(url).scheme}://{api_host}{api_path}" if api_path else ""),
        "bodyFields": body_fields,
        "httpMethod": http_method,
        "signMode": sign_mode,
        "contentType": ct,
        "bodyKind": body_kind,
        "bodyTemplate": body_template,
        "jsonFields": json_fields,
        "paging": paging,
        "defaults": known.get("defaults", {}),
        "pageUrl": known.get("pageUrl") or page_url,
        "challengeUrl": known.get("challengeUrl") or page_url,
        "files": files,
        "scripts": scripts,
        "hasObserved": bool(observed),
        "hasSamples": bool(samples),
        "entry": meta.get("entry") or "",
        "captcha": captcha,
        "wrappedXhr": wrapped_xhr,
        "wrappedRequest": bool(request_wrapped),
        "wrappedResponse": bool(response_wrapped),
        "apiFrom": api_origin,
        "htmlSpec": html_spec,
        "htmlTotal": html_total,
        "extraHeaders": extra_headers,
        "extraCookies": extra_cookies,
        "missingAuthHeaders": missing_auth_headers,
        "challengeKind": challenge["kind"],
        "hasJiasule": challenge["hasJiasule"],
        "hasRuishu": challenge["hasRuishu"],
    }


# ───────────────────────── 模板 ─────────────────────────

COMMON_T = string.Template(r'''# -*- coding: utf-8 -*-
"""挑战现场运行时（由「生成采集器」按导出件生成，可手改）。

HAS_RUISHU=True：现场 GET 412 → iv8 跑挑战脚本拿 P cookie → 带 P 请求 200 → 载入 200 页面和第 2 段脚本
→ 在 iv8 里发一次 XHR，捕获被页面 JS 改写后的请求（URL / 请求头 / Cookie），再交给 requests 发出。
遇到加速乐 521 会先用 iv8 过加速乐 JS 挑战（最多 6 轮）。
HAS_RUISHU=False：只有加速乐，过 521 后 ctx=None，采集器直接请求接口。
"""
import contextlib
import html as html_lib
import json
import random
import re
import time
import urllib.parse

import requests
import iv8

# ==================== 站点常量（生成时填的，可改） ====================
UA = $UA
CHALLENGE_URL = $CHALLENGE_URL
PAGE_URL = $PAGE_URL
API_URL = $API_URL
API_MATCH = $API_MATCH
O_NAME = $O_NAME
P_NAME = $P_NAME
ENABLE_NAME = $ENABLE_NAME
HTTP_METHOD = $HTTP_METHOD
BODY_KIND = $BODY_KIND
SIGN_MODE = $SIGN_MODE
WRAPPED_XHR = $WRAPPED_XHR   # True：页面保护脚本会加密请求体/响应体，用 iv8 XHR 往返加解密
HAS_RUISHU = $HAS_RUISHU   # True：瑞数挑战；False：纯加速乐站点，过 521 后直接请求接口
EXTRA_HEADERS = $EXTRA_HEADERS   # 2026-12-20：导出的 clickedRequestHeaders（登录/鉴权头，采集时带上；可手改补登录态）
EXTRA_COOKIES = $EXTRA_COOKIES   # 同上里的 Cookie（并进 session）

HEADERS = {
    "User-Agent": UA,
    "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8",
    "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
}

_TRANSIENT_NET_ERRORS = (requests.exceptions.SSLError, requests.exceptions.ConnectionError,
                         requests.exceptions.Timeout, requests.exceptions.ChunkedEncodingError)


def http_request(session, method, url, retries=4, **kwargs):
    """2026-12-19：网络请求带瞬时错误重试（SSL EOF / 连接重置 / 超时；代理或网络抖动时常见）。
    2026-12-20：响应是加速乐 521 JS 挑战时，先过挑战再重发原请求。"""
    last_exc = None
    attempts = max(1, int(retries))
    jsl_done = False
    for attempt in range(attempts):
        try:
            resp = session.request(method, url, **kwargs)
        except _TRANSIENT_NET_ERRORS as exc:
            last_exc = exc
            if attempt + 1 >= attempts:
                break
            wait = 1.2 * (2 ** attempt) + random.uniform(0, 0.4)
            print("网络瞬时错误 %s，%.1f 秒后重试（%d/%d）…" % (type(exc).__name__, wait, attempt + 1, attempts))
            time.sleep(wait)
            continue
        if not _JSL_SOLVING and not jsl_done and _is_jiasule_challenge(resp):
            solve_jiasule(session, first_resp=resp, url=str(url))
            jsl_done = True
            resp = session.request(method, url, **kwargs)
        return resp
    raise last_exc


def http_get(session, url, retries=4, **kwargs):
    return http_request(session, "GET", url, retries=retries, **kwargs)


def http_post(session, url, retries=4, **kwargs):
    return http_request(session, "POST", url, retries=retries, **kwargs)


# iv8 加载这些大 UI 库会原生崩溃（实测 jQuery → 0xC0000005），加载第 2 段脚本时跳过
SKIP_SCRIPT_RE = re.compile(r"(jquery|vue|element[-_.]?ui|polyfill|react|angular|lodash|moment|echarts|zepto|underscore|bootstrap)", re.I)


def build_environment(page_url):
    p = urllib.parse.urlparse(page_url)
    return {
        "location": {
            "ancestorOrigins": {},
            "href": page_url,
            "origin": f"{p.scheme}://{p.netloc}",
            "protocol": f"{p.scheme}:",
            "host": p.netloc,
            "hostname": p.hostname or "",
            "port": str(p.port or ""),
            "pathname": p.path or "/",
            "search": f"?{p.query}" if p.query else "",
            "hash": f"#{p.fragment}" if p.fragment else "",
        },
        "navigator": {
            "userAgent": UA, "platform": "Win32", "language": "zh-CN",
            "languages": ["zh-CN", "zh", "en"], "webdriver": False,
        },
        "screen": {"width": 1920, "height": 1080, "availWidth": 1920, "availHeight": 1040},
    }


def cookie_dict(cookie_text):
    out = {}
    for part in (cookie_text or "").split(";"):
        if "=" in part:
            k, v = part.strip().split("=", 1)
            if k:
                out[k] = v
    return out


def set_session_cookie(session, name, value, domain=None):
    """更新 session 里同名 Cookie 的值（已有的改，没有才新增）——别直接 session.cookies.set 添加，
    否则会和服务端 Set-Cookie 存下的同名 Cookie 重复成两条，Cookie 头里出现重复的 name=value。
    2026-12-19：domain 给页面主机时只改这个主机的（及父域 .xxx 的）Cookie，不覆盖别的子域同名 Cookie（如 __jsluid_s）。"""
    page_host = urllib.parse.urlparse(PAGE_URL).hostname or ""
    hit = False
    for ck in list(session.cookies):
        if ck.name != name:
            continue
        cd = str(getattr(ck, "domain", "") or "")
        if domain is None or not cd or cd == domain or (cd.startswith(".") and (domain or "").endswith(cd.lstrip("."))):
            ck.value = value
            hit = True
    if not hit:
        host = domain or page_host
        session.cookies.set(name, value, domain=host, path="/")


_JSL_SOLVING = False


def _is_jiasule_challenge(resp):
    """加速乐 521 的人机校验页：状态 521，响应头带 X-Via-JSL，或正文是写 cookie 的 JS。"""
    if resp is None or getattr(resp, "status_code", 0) != 521:
        return False
    try:
        text = resp.text or ""
        return bool(resp.headers.get("X-Via-JSL") or resp.headers.get("X-Via-Jsl")
                    or "document.cookie" in text or "__jsl" in text)
    except Exception:
        return False


def _run_jiasule_page(html, base_url, headers):
    """把一页加速乐 521 的 JS 在 iv8 里跑完，返回页面写出的 document.cookie。
    第二层的 go(...) 会按 wt 延时写 __jsl_clearance_*（实测 1500ms），这里按 wt 多等一会儿。"""
    wait_ms = 3000
    m = re.search(r'"wt"\s*:\s*"?(\d+)', html or "")
    if m:
        try:
            wait_ms = min(max(int(m.group(1)) + 800, 800), 6000)
        except Exception:
            pass
    elif "go(" not in (html or ""):
        wait_ms = 400
    snapshot = {
        "baseURL": base_url,
        "html": html,
        "headers": [[k, v] for k, v in (headers or {}).items()],
        "resources": {},
        "protocol": "h2",
    }
    with iv8.JSContext(environment=build_environment(base_url), config={"timezone": "Asia/Shanghai"}) as ctx:
        ctx.expose(snapshot, "jslPage")
        ctx.eval("window.__iv8__.page.load(window.__iv8__.data.jslPage)")
        ctx.eval("window.__iv8__.eventLoop.drainMicrotasks()")
        ctx.eval("window.__iv8__.eventLoop.sleep(%d)" % wait_ms)
        ctx.eval("window.__iv8__.eventLoop.drain()")
        return ctx.eval("document.cookie") or ""


def sync_cookies_text(session, cookie_text, domain=None):
    """把 iv8 里 document.cookie 的文本写回 requests 的 Cookie jar。"""
    _host = domain or (urllib.parse.urlparse(PAGE_URL).hostname or "")
    for part in (cookie_text or "").split(";"):
        if "=" in part:
            k, v = part.strip().split("=", 1)
            if k:
                set_session_cookie(session, k, v, domain=_host)


def solve_jiasule(session, first_resp=None, url=None, max_rounds=6):
    """现场过加速乐 521：每一轮把响应页的 JS 放进 iv8 跑，收下它写的 cookie 再请求。"""
    global _JSL_SOLVING
    old = _JSL_SOLVING
    _JSL_SOLVING = True
    try:
        target = url or CHALLENGE_URL or PAGE_URL
        resp = first_resp if first_resp is not None else http_get(session, target, timeout=30, allow_redirects=False)
        rounds = max(int(max_rounds), 1)
        for _ in range(rounds):
            if not _is_jiasule_challenge(resp):
                return resp
            cookie_text = _run_jiasule_page(resp.text, target, resp.headers)
            sync_cookies_text(session, cookie_text, domain=urllib.parse.urlparse(target).hostname)
            resp = http_get(session, target, timeout=30, allow_redirects=False)
        if _is_jiasule_challenge(resp):
            raise RuntimeError("加速乐挑战未通过（试了 %d 轮）：%s" % (rounds, target))
        return resp
    finally:
        _JSL_SOLVING = old


def extract_rs_script(html, base_url):
    patterns = [
        r"<script[^>]+src=[\"']([^\"']+\.js[^\"']*)[\"'][^>]*\br=[\"']m[\"']",
        r"<script[^>]+\br=[\"']m[\"'][^>]+src=[\"']([^\"']+\.js[^\"']*)[\"']",
    ]
    for pat in patterns:
        m = re.search(pat, html, re.I)
        if m:
            return urllib.parse.urljoin(base_url, m.group(1))
    raise RuntimeError("页面上没有找到 r='m' 的外链脚本")


# ==================== 第一步：412 + 第一段 JS ====================
def fetch_stage1():
    session = requests.Session()
    session.headers.update(HEADERS)
    resp = http_get(session, CHALLENGE_URL, timeout=30, allow_redirects=False)
    try:
        js_url = extract_rs_script(resp.text, CHALLENGE_URL)
    except RuntimeError:
        # 2026-12-20：别只说找不到脚本；把 HTTP 状态和响应开头写出来（常见是 400 空页面：被限流/封禁，或 CHALLENGE_URL 不对）
        raise RuntimeError("页面上没有找到 r='m' 的外链脚本（挑战页 %s 返回 HTTP %s，响应 %d 字节：%r；可能被限流/封禁或地址不是挑战页）"
                           % (CHALLENGE_URL, resp.status_code, len(resp.text), resp.text[:80]))
    js = http_get(session, js_url, headers={"Accept": "*/*", "Referer": CHALLENGE_URL}, timeout=30)
    return {"session": session, "status": resp.status_code, "html": resp.text, "headers": resp.headers,
            "js_url": js_url, "js_code": js.text, "js_status": js.status_code}


def run_stage1(ctx, data):
    snapshot = {
        "baseURL": PAGE_URL,
        "html": data["html"],
        "headers": [[k, v] for k, v in data["headers"].items()],
        "resources": {data["js_url"]: data["js_code"]},
        "protocol": "h2",
    }
    ctx.expose(snapshot, "stage1")
    ctx.eval("window.__iv8__.page.load(window.__iv8__.data.stage1)")
    ctx.eval("window.__iv8__.eventLoop.sleep(600)")
    res = ctx.eval("""
        (function () {
            var entries = window.__iv8__.netLog.entries || [];
            return { cookie: document.cookie || '',
                     href: location.href,
                     entries: entries.map(function (e) { return { url: e.url, cookieHeader: e.cookieHeader || '' }; }) };
        })()
    """, to_py=True)
    cookies = cookie_dict(res.get("cookie"))
    p_value = cookies.get(P_NAME, "")
    if not p_value:
        for e in res.get("entries", []):
            p_value = cookie_dict(e.get("cookieHeader")).get(P_NAME, "")
            if p_value:
                break
    return p_value, cookies, res


# ==================== 第二步：200 + 第 2 段脚本 ====================
def all_script_urls(html, base_url):
    """200 页面里所有外链脚本（按出现顺序，去重）。"""
    out = []
    for m in re.finditer(r"""<script[^>]+src=["']([^"']+)["']""", html, re.I):
        u = urllib.parse.urljoin(base_url, m.group(1))
        if u not in out:
            out.append(u)
    return out


def fetch_stage2(session, p_value, cookies):
    _page_host = urllib.parse.urlparse(PAGE_URL).hostname or ""
    if P_NAME:
        set_session_cookie(session, P_NAME, p_value, domain=_page_host)
    for nm in (O_NAME, ENABLE_NAME):
        if nm and nm in cookies:
            set_session_cookie(session, nm, cookies[nm], domain=_page_host)
    resp2 = http_get(session, PAGE_URL, timeout=30, allow_redirects=False)
    urls = all_script_urls(resp2.text, PAGE_URL)
    # r='m' 那个排最前（瑞数保护脚本），其他脚本也带上 —— 签名逻辑不一定只在 r='m' 里
    try:
        rm = extract_rs_script(resp2.text, PAGE_URL)
        if rm in urls:
            urls.remove(rm)
        urls.insert(0, rm)
    except RuntimeError:
        pass
    resources, total = {}, 0
    for u in urls[:30]:
        # iv8 加载某些大 UI 库会原生崩溃（实测 jQuery 触发 0xC0000005），这里先跳过；签名/瑞数参数不靠它们
        if SKIP_SCRIPT_RE.search(u):
            continue
        try:
            js = http_get(session, u, headers={"Accept": "*/*", "Referer": PAGE_URL}, timeout=30, retries=3)
        except Exception:
            continue
        if js.status_code != 200:
            continue
        if total + len(js.text) > 30 * 1024 * 1024:
            break
        resources[u] = js.text
        total += len(js.text)
    first = urls[0] if urls else ""
    return {"session": session, "status": resp2.status_code, "html": resp2.text, "headers": resp2.headers,
            "scripts": resources, "js_url": first, "js_code": resources.get(first, ""),
            "js_status": 200 if resources else 0}


def load_stage2(ctx, data2):
    """先载入 200 的 HTML（resources 不带脚本），再把脚本逐个 eval：
    单个脚本抛错（比如依赖被跳过的库）就跳过，不影响后面的；也避开一次性塞一大堆脚本。"""
    snapshot = {
        "baseURL": PAGE_URL,
        "html": data2["html"],
        "headers": [[k, v] for k, v in data2["headers"].items()],
        "resources": {},
        "protocol": "h2",
    }
    ctx.expose(snapshot, "stage2")
    ctx.eval("window.__iv8__.page.load(window.__iv8__.data.stage2)")
    for url, code in (data2.get("scripts") or {}).items():
        if SKIP_SCRIPT_RE.search(url):
            continue
        try:
            ctx.eval(code)
        except Exception:
            pass
    ctx.eval("window.__iv8__.eventLoop.sleep(600)")


def html_form_list(html_text):
    """把 HTML 里的 <form> 解析出来：[{action, method, enctype, fields}]（input/select/textarea 的 name→value）。"""
    out = []
    for fm in re.finditer(r"<form[^>]*>(.*?)</form>", html_text or "", re.S | re.I):
        tag, inner = fm.group(0), fm.group(1)
        act_m = re.search(r'action\s*=\s*["\']([^"\']*)', tag, re.I)
        met_m = re.search(r'method\s*=\s*["\']?([a-zA-Z]+)', tag, re.I)
        enc_m = re.search(r'enctype\s*=\s*["\']([^"\']*)', tag, re.I)
        fields = {}
        for im in re.finditer(r"<input[^>]*>", inner, re.I):
            itag = im.group(0)
            nm = re.search(r'\bname\s*=\s*["\']([^"\']+)', itag, re.I)
            if not nm:
                continue
            typ = (re.search(r'\btype\s*=\s*["\']([^"\']+)', itag, re.I) or [None, "text"])[1].lower()
            if typ in ("submit", "button", "image", "reset", "file"):
                continue
            if typ in ("checkbox", "radio") and "checked" not in itag.lower():
                continue
            vm = re.search(r'\bvalue\s*=\s*["\']([^"\']*)', itag, re.I)
            val = html_lib.unescape(vm.group(1)) if vm else ("true" if typ == "checkbox" else "")
            if nm.group(1) not in fields:
                fields[html_lib.unescape(nm.group(1))] = html_lib.unescape(val)
        for sm in re.finditer(r"<select[^>]*name\s*=\s*[\"']([^\"']+)[\"'][^>]*>(.*?)</select>", inner, re.S | re.I):
            name = html_lib.unescape(sm.group(1))
            sel = re.search(r'<option[^>]*selected[^>]*value\s*=\s*["\']([^"\']*)', sm.group(2), re.I) or \
                re.search(r'<option[^>]*value\s*=\s*["\']([^"\']*)', sm.group(2), re.I)
            if name not in fields:
                fields[name] = html_lib.unescape(sel.group(1)) if sel else ""
        for tm in re.finditer(r"<textarea[^>]*name\s*=\s*[\"']([^\"']+)[\"'][^>]*>(.*?)</textarea>", inner, re.S | re.I):
            name = html_lib.unescape(tm.group(1))
            if name not in fields:
                fields[name] = html_lib.unescape(tm.group(2)).strip()
        out.append({"action": html_lib.unescape(act_m.group(1)) if act_m else "",
                    "method": (met_m.group(1) if met_m else "get").lower(),
                    "enctype": (enc_m.group(1) if enc_m else "").lower(), "fields": fields})
    return out


def is_full_html(text):
    """完整的 HTML 页面（不是 AJAX 返回的片段）。"""
    return bool(re.search(r"<html[\s>]|<!doctype\s+html", text or "", re.I))


def sync_ctx_cookies(ctx, session):
    """把 iv8 页面当前的 document.cookie 写回 requests 的 Cookie jar（页面脚本改写的 Cookie，如瑞数的 T）。"""
    if ctx is None:
        return
    try:
        dc = ctx.eval("document.cookie") or ""
    except Exception:
        return
    sync_cookies_text(session, dc, domain=urllib.parse.urlparse(PAGE_URL).hostname or "")


def open_html_context(session, html, page_url):
    """把一份 HTML 文档载入新的 iv8 上下文（外链脚本 r='m' 优先，其余逐个 eval），返回 ctx。
    2026-12-19：接口返回完整 HTML 页面（如搜索提交后的结果页）时，后续翻页 XHR 要从这一页的脚本环境里发。"""
    urls = all_script_urls(html, page_url)
    try:
        rm = extract_rs_script(html, page_url)
        if rm in urls:
            urls.remove(rm)
        urls.insert(0, rm)
    except RuntimeError:
        pass
    resources, total = {}, 0
    for u in urls[:30]:
        if SKIP_SCRIPT_RE.search(u):
            continue
        try:
            js = http_get(session, u, headers={"Accept": "*/*", "Referer": page_url}, timeout=30, retries=2)
        except Exception:
            continue
        if js.status_code != 200:
            continue
        if total + len(js.text) > 30 * 1024 * 1024:
            break
        resources[u] = js.text
        total += len(js.text)
    hdrs = [["Content-Type", "text/html; charset=utf-8"]]
    for k, v in session.cookies.get_dict().items():
        hdrs.append(["Set-Cookie", "%s=%s; path=/" % (k, v)])
    ctx = iv8.JSContext(environment=build_environment(page_url), config={"timezone": "Asia/Shanghai"})
    snapshot = {"baseURL": page_url, "html": html, "headers": hdrs, "resources": {}, "protocol": "h2"}
    ctx.expose(snapshot, "stage2")
    ctx.eval("window.__iv8__.page.load(window.__iv8__.data.stage2)")
    for url, code in resources.items():
        if SKIP_SCRIPT_RE.search(url):
            continue
        try:
            ctx.eval(code)
        except Exception:
            pass
    ctx.eval("window.__iv8__.eventLoop.sleep(600)")
    return ctx


def document_headers(referer=PAGE_URL):
    """表单按「页面跳转」提交时的请求头（浏览器提交 <form> 的样子：要 HTML，不带 X-Requested-With）。"""
    p = urllib.parse.urlparse(referer)
    return {
        "User-Agent": UA,
        "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8",
        "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
        "Content-Type": "application/x-www-form-urlencoded",
        "Origin": "%s://%s" % (p.scheme, p.netloc), "Referer": referer,
        "Upgrade-Insecure-Requests": "1",
        "Sec-Fetch-Dest": "document", "Sec-Fetch-Mode": "navigate",
        "Sec-Fetch-Site": "same-origin", "Sec-Fetch-User": "?1",
    }


def learn_defaults(ctx):
    """页面自己发的接口请求里的参数值（type 之类）当模板；抓不到就空。"""
    entries = ctx.eval("""
        (function () {
            var out = [], es = window.__iv8__.netLog.entries || [];
            for (var i = 0; i < es.length; i++) {
                var e = es[i];
                if (String(e.url).indexOf(%s) !== -1) {
                    out.push({ url: e.url, method: e.method || '', body: e.body || '' });
                }
            }
            return out;
        })()
    """ % json.dumps(API_MATCH), to_py=True)
    for e in reversed(entries or []):
        raw = e.get("body") or ""
        if raw and isinstance(raw, str):
            try:
                obj = json.loads(raw)
                if isinstance(obj, dict) and obj:
                    return {"body": obj, "method": (e.get("method") or HTTP_METHOD).upper()}
            except Exception:
                pass
        qs = urllib.parse.urlparse(e.get("url") or "").query
        if qs:
            obj = {k: v[0] for k, v in urllib.parse.parse_qs(qs).items()}
            if obj:
                return {"body": obj, "method": "GET"}
    return {"body": {}, "method": HTTP_METHOD}


def apply_extra_cookies(session):
    """把 EXTRA_COOKIES（导出的点击请求 Cookie）并进 session。"""
    try:
        _page_host = urllib.parse.urlparse(PAGE_URL).hostname or ""
        for _ck, _cv in (EXTRA_COOKIES or {}).items():
            # 加速乐 Cookie 由现场 521 挑战生成，导出里的旧值不能覆盖新值
            if str(_ck).lower().startswith("__jsl"):
                continue
            set_session_cookie(session, _ck, _cv, domain=_page_host)
    except Exception:
        pass


@contextlib.contextmanager
def prepare_round():
    """现场准备一个可用会话。
    HAS_RUISHU=True：412 → P → 200 → 第 2 段脚本，产出一个活着的 iv8 context（中途遇到加速乐 521 会先过加速乐）。
    HAS_RUISHU=False：纯加速乐站点，过完 521 拿到 200 页后直接请求接口（ctx=None）。"""
    if not HAS_RUISHU:
        session = requests.Session()
        session.headers.update(HEADERS)
        apply_extra_cookies(session)
        resp = http_get(session, PAGE_URL, timeout=30, allow_redirects=True)
        if resp.status_code != 200:
            raise RuntimeError("纯加速乐模式：打开页面返回 %s（%s）" % (resp.status_code, PAGE_URL))
        apply_extra_cookies(session)
        page = {"status": resp.status_code, "html": resp.text, "headers": resp.headers, "scripts": {}}
        yield {"ctx": None, "session": session, "data1": page, "data2": page,
               "p_value": "", "href": resp.url or PAGE_URL,
               "defaults": {"body": {}, "method": HTTP_METHOD}}
        return
    data1 = fetch_stage1()
    session = data1["session"]
    with iv8.JSContext(environment=build_environment(PAGE_URL), config={"timezone": "Asia/Shanghai"}) as ctx:
        p_value, cookies, res = run_stage1(ctx, data1)
        if not p_value:
            raise RuntimeError("iv8 没有生成配对 cookie（%s）" % P_NAME)
        data2 = fetch_stage2(session, p_value, cookies)
        if data2["status"] != 200:
            raise RuntimeError("带 P 请求仍返回 %s（这一轮没过或网站变了）" % data2["status"])
        load_stage2(ctx, data2)
        ctx.eval("window.__iv8__.eventLoop.sleep(1000)")
        apply_extra_cookies(session)
        defaults = learn_defaults(ctx)
        yield {"ctx": ctx, "session": session, "data1": data1, "data2": data2,
               "p_value": p_value, "href": res.get("href") or PAGE_URL, "defaults": defaults}


# ==================== 第三步：在 iv8 里发 XHR，拿被改写后的请求 ====================
def capture_xhr_entry(ctx, start_index=0, api_match=None):
    return ctx.eval("""
        (function () {
            var entries = window.__iv8__.netLog.entries || [];
            for (var i = entries.length - 1; i >= %d; i--) {
                if (String(entries[i].url).indexOf(%s) !== -1) return entries[i];
            }
            return null;
        })()
    """ % (int(start_index), json.dumps(api_match or API_MATCH)), to_py=True)


def page_sign(ctx, params):
    """有些站（药监这类）的接口要页面自己算的签名头 sign + timestamp：用页面 ajax.js 的 getSign/jsonMD5ToStr 算。"""
    if not SIGN_MODE or ctx is None or not isinstance(params, dict):
        return {}
    try:
        ctx.expose({"p": params}, "signInput")
        out = ctx.eval("""
            (function () {
                var p = window.__iv8__.data.signInput.p;
                if (typeof getSign !== 'function' || typeof jsonMD5ToStr !== 'function') return null;
                return { sign: jsonMD5ToStr(getSign(p)), timestamp: p.timestamp };
            })()
        """, to_py=True)
    except Exception:
        return {}
    if not out or not out.get("sign"):
        return {}
    res = {"sign": str(out["sign"])}
    if out.get("timestamp") is not None:
        try:
            res["timestamp"] = str(int(float(out["timestamp"])))
        except Exception:
            res["timestamp"] = str(out["timestamp"])
    return res


def get_token(ctx, body, referer=PAGE_URL, api_url=None, api_match=None, form=False, method=None):
    """在 iv8 里发一次接口请求；页面 JS 改写后，netLog 里就是带签名的请求。body 可以是 dict 或 str。
    2026-12-19：api_url/api_match 可换（翻页接口和搜索提交不是同一个地址时用；相对地址按当前页面解析）；form=True 强制按表单编码发；method 可换 GET/POST。"""
    api_url = api_url or API_URL
    api_match = api_match or API_MATCH
    method = (method or HTTP_METHOD).upper()
    if isinstance(body, dict):
        body_obj = body
        body_text = json.dumps(body, ensure_ascii=False, separators=(",", ":"))
    else:
        body_text = body if isinstance(body, str) else json.dumps(body, ensure_ascii=False)
        try:
            body_obj = json.loads(body_text)
        except Exception:
            body_obj = {}
    extra = page_sign(ctx, body_obj)
    qs = urllib.parse.urlencode(body_obj, doseq=True) if (method == "GET" and isinstance(body_obj, dict)) else ""
    url = api_url + ((("&" if "?" in api_url else "?") + qs) if qs else "")
    before = ctx.eval("window.__iv8__.netLog.entries.length")
    extra_pairs = [[k, v] for k, v in extra.items()]
    if method == "GET":
        ctx.expose({"url": url, "method": "GET", "body": "", "extra": extra_pairs}, "xhrInput")
        ctx.eval("""
            (function () {
                var inp = window.__iv8__.data.xhrInput;
                var xhr = new XMLHttpRequest();
                xhr.open('GET', inp.url, true);
                xhr.setRequestHeader('Accept', 'application/json, text/plain, */*');
                xhr.setRequestHeader('X-Requested-With', 'XMLHttpRequest');
                for (var i = 0; i < inp.extra.length; i++) xhr.setRequestHeader(inp.extra[i][0], inp.extra[i][1]);
                xhr.send();
                window.__iv8__.eventLoop.sleep(900);
            })()
        """)
    else:
        if BODY_KIND == "form" or form:
            body_text = urllib.parse.urlencode(body_obj or {}, doseq=True)
            content_type = "application/x-www-form-urlencoded"
        else:
            content_type = "application/json"
        ctx.expose({"url": api_url, "method": "POST", "body": body_text, "ct": content_type, "extra": extra_pairs}, "xhrInput")
        ctx.eval("""
            (function () {
                var inp = window.__iv8__.data.xhrInput;
                var xhr = new XMLHttpRequest();
                xhr.open('POST', inp.url, true);
                xhr.setRequestHeader('Accept', 'application/json, text/plain, */*');
                xhr.setRequestHeader('Content-Type', inp.ct);
                xhr.setRequestHeader('X-Requested-With', 'XMLHttpRequest');
                for (var i = 0; i < inp.extra.length; i++) xhr.setRequestHeader(inp.extra[i][0], inp.extra[i][1]);
                xhr.send(inp.body);
                window.__iv8__.eventLoop.sleep(900);
            })()
        """)
    entry = capture_xhr_entry(ctx, before, api_match)
    if not entry:
        raise RuntimeError("iv8 没有捕获到接口 XHR（页面没改写它？看 API_MATCH 对不对）")
    return {"url": entry.get("url") or url, "method": (entry.get("method") or method).upper(),
            "headers": entry.get("headers") or {}, "cookieHeader": entry.get("cookieHeader") or "",
            "body": body_text, "body_obj": body_obj, "referer": referer, "extraHeaders": extra}


_XHR_SEQ = [0]


class XhrResponse:
    """把 iv8 里页面脚本解密后的响应包装成和 requests.Response 一样用（status_code/text/headers/json）。"""
    def __init__(self, status_code, text, headers=None, encoding="utf-8"):
        self.status_code = int(status_code or 0)
        self.text = text if isinstance(text, str) else str(text or "")
        self.headers = headers or {}
        self.encoding = encoding or "utf-8"

    def json(self):
        return json.loads(self.text)


def get_token_async(ctx, body, referer=PAGE_URL, api_url=None, api_match=None, form=False, method=None):
    """和 get_token 一样在 iv8 里发起 XHR，但不推进事件循环：返回 (req, xhr_id)。
    加密站用：netLog 里的 body 是页面脚本加密后的正文；先把真实请求发出去，再把响应 add_resource
    注回同一个 XHR，让页面脚本把 responseText 解密成明文。"""
    api_url = api_url or API_URL
    api_match = api_match or API_MATCH
    method = (method or HTTP_METHOD).upper()
    if isinstance(body, dict):
        body_obj = body
        body_text = json.dumps(body, ensure_ascii=False, separators=(",", ":"))
    else:
        body_text = body if isinstance(body, str) else json.dumps(body, ensure_ascii=False)
        try:
            body_obj = json.loads(body_text)
        except Exception:
            body_obj = {}
    extra = page_sign(ctx, body_obj)
    qs = urllib.parse.urlencode(body_obj, doseq=True) if (method == "GET" and isinstance(body_obj, dict)) else ""
    url = api_url + ((("&" if "?" in api_url else "?") + qs) if qs else "")
    before = ctx.eval("window.__iv8__.netLog.entries.length")
    extra_pairs = [[k, v] for k, v in extra.items()]
    _XHR_SEQ[0] += 1
    xid = _XHR_SEQ[0]
    if method == "GET":
        ctx.expose({"url": url, "method": "GET", "body": "", "extra": extra_pairs, "id": xid}, "xhrInput")
        ctx.eval("""
            (function () {
                var inp = window.__iv8__.data.xhrInput;
                var xhr = new XMLHttpRequest();
                window.__iv8_xhrs = window.__iv8_xhrs || {};
                window.__iv8_xhrs[inp.id] = {xhr: xhr, done: false, status: 0, text: ""};
                xhr.onreadystatechange = function () {
                    if (xhr.readyState === 4) {
                        var rec = window.__iv8_xhrs[inp.id];
                        rec.done = true;
                        rec.status = xhr.status;
                        try { rec.text = xhr.responseText; } catch (e) { rec.error = String(e); }
                    }
                };
                xhr.open('GET', inp.url, true);
                xhr.setRequestHeader('Accept', 'application/json, text/plain, */*');
                xhr.setRequestHeader('X-Requested-With', 'XMLHttpRequest');
                for (var i = 0; i < inp.extra.length; i++) xhr.setRequestHeader(inp.extra[i][0], inp.extra[i][1]);
                xhr.send();
            })()
        """)
    else:
        if BODY_KIND == "form" or form:
            body_text = urllib.parse.urlencode(body_obj or {}, doseq=True)
            content_type = "application/x-www-form-urlencoded"
        else:
            content_type = "application/json"
        ctx.expose({"url": api_url, "method": "POST", "body": body_text, "ct": content_type, "extra": extra_pairs, "id": xid}, "xhrInput")
        ctx.eval("""
            (function () {
                var inp = window.__iv8__.data.xhrInput;
                var xhr = new XMLHttpRequest();
                window.__iv8_xhrs = window.__iv8_xhrs || {};
                window.__iv8_xhrs[inp.id] = {xhr: xhr, done: false, status: 0, text: ""};
                xhr.onreadystatechange = function () {
                    if (xhr.readyState === 4) {
                        var rec = window.__iv8_xhrs[inp.id];
                        rec.done = true;
                        rec.status = xhr.status;
                        try { rec.text = xhr.responseText; } catch (e) { rec.error = String(e); }
                    }
                };
                xhr.open('POST', inp.url, true);
                xhr.setRequestHeader('Accept', 'application/json, text/plain, */*');
                xhr.setRequestHeader('Content-Type', inp.ct);
                xhr.setRequestHeader('X-Requested-With', 'XMLHttpRequest');
                for (var i = 0; i < inp.extra.length; i++) xhr.setRequestHeader(inp.extra[i][0], inp.extra[i][1]);
                xhr.send(inp.body);
            })()
        """)
    entry = capture_xhr_entry(ctx, before, api_match)
    if not entry:
        raise RuntimeError("iv8 没有捕获到接口 XHR（页面没改写它？看 API_MATCH 对不对）")
    entry_body = entry.get("body")
    sent_body = entry_body if isinstance(entry_body, str) and entry_body else body_text
    return ({"url": entry.get("url") or url, "method": (entry.get("method") or method).upper(),
             "headers": entry.get("headers") or {}, "cookieHeader": entry.get("cookieHeader") or "",
             "body": sent_body, "body_obj": body_obj, "referer": referer, "extraHeaders": extra}, xid)


def finish_xhr_in_iv8(ctx, xid, req, resp):
    """把真实响应注入 iv8 的同一个 XHR，推进事件循环让页面脚本解密 responseText；拿不到明文就原样返回 resp。"""
    try:
        ctx.add_resource(url=req["url"], body=resp.text, status=resp.status_code, headers=dict(resp.headers))
        ctx.eval("window.__iv8__.eventLoop.drain()")
        ctx.eval("window.__iv8__.eventLoop.sleep(100)")
        rec = ctx.eval("""
            (function () {
                var r = (window.__iv8_xhrs || {})[%d];
                return r ? {done: r.done, status: r.status, text: r.text, error: r.error} : null;
            })()
        """ % int(xid), to_py=True)
    except Exception:
        rec = None
    try:
        ctx.eval("(function () { try { delete window.__iv8_xhrs[%d]; } catch (e) {} })()" % int(xid))
    except Exception:
        pass
    if isinstance(rec, dict) and rec.get("done") and isinstance(rec.get("text"), str) and rec.get("text") != "":
        status = int(rec.get("status") or resp.status_code or 0) or resp.status_code
        return XhrResponse(status, rec["text"], resp.headers, getattr(resp, "encoding", None))
    return resp


def api_headers(referer=PAGE_URL):
    p = urllib.parse.urlparse(PAGE_URL)
    return {
        "User-Agent": UA, "Accept": "application/json, text/plain, */*",
        "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8", "Cache-Control": "no-cache", "Pragma": "no-cache",
        "Content-Type": "application/json", "Origin": f"{p.scheme}://{p.netloc}", "Referer": referer,
        "Sec-Fetch-Dest": "empty", "Sec-Fetch-Mode": "cors", "Sec-Fetch-Site": "same-origin",
        "X-Requested-With": "XMLHttpRequest",
    }


def direct_fetch(session, body, referer=PAGE_URL, api_url=None, method=None):
    """没有 iv8 上下文（纯加速乐站点）时的直连请求：按模板发 GET/POST。
    瑞数站页面脚本给 XHR 加的参数/签名不在这个函数里做。"""
    method = (method or HTTP_METHOD).upper()
    target = api_url or API_URL
    if "://" not in target:
        target = urllib.parse.urljoin(PAGE_URL, target)
    headers = api_headers(referer)
    for ek, ev in (EXTRA_HEADERS or {}).items():
        headers[ek] = ev
    apply_extra_cookies(session)
    if isinstance(body, dict):
        body_obj = body
    else:
        try:
            body_obj = json.loads(body) if isinstance(body, str) and body.strip() else {}
        except Exception:
            body_obj = {}
    if method == "GET":
        qs = urllib.parse.urlencode(body_obj, doseq=True) if isinstance(body_obj, dict) else ""
        url = target + ((("&" if "?" in target else "?") + qs) if qs else "")
        return http_get(session, url, headers=headers, timeout=30)
    if BODY_KIND == "form":
        headers["Content-Type"] = "application/x-www-form-urlencoded"
        data = urllib.parse.urlencode(body_obj or {}, doseq=True).encode("utf-8")
        return http_post(session, target, data=data, headers=headers, timeout=30)
    if BODY_KIND == "multipart":
        for hk in list(headers):
            if hk.lower() == "content-type":
                del headers[hk]
        files = {k: (None, v if isinstance(v, str) else json.dumps(v, ensure_ascii=False))
                 for k, v in (body_obj.items() if isinstance(body_obj, dict) else [])}
        return http_post(session, target, files=files, headers=headers, timeout=30)
    headers["Content-Type"] = "application/json"
    if isinstance(body, str):
        data = body.encode("utf-8")
    else:
        data = json.dumps(body_obj, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    return http_post(session, target, data=data, headers=headers, timeout=30)
''')

COLLECT_T = string.Template(r'''# -*- coding: utf-8 -*-
"""翻页获取接口数据：JSON 响应存 ../响应数据/result.json（每抓到一页就原子更新一次，
中途停止也保留已完成页）；响应是 HTML 时同时保存 page-N.html，如果导出的第 1 页 HTML
认出了列表结构（HTML_SPEC），会按同一结构解析每条记录写入 result.json；认不出列表结构
或响应是纯文本时只按 page-N.html（或 page-N.txt）原样保存。由「生成采集器」生成。"""
import json
import random
import re
import sys
import time
import urllib.parse
from pathlib import Path

from common import (API_URL, EXTRA_HEADERS, PAGE_URL, WRAPPED_XHR, api_headers, apply_extra_cookies, direct_fetch, document_headers, finish_xhr_in_iv8,
                    get_token, get_token_async, html_form_list, http_get, http_post, is_full_html,
                    open_html_context, prepare_round, set_session_cookie, sync_ctx_cookies)

OUTPUT_DIR = Path(__file__).resolve().parent.parent / "响应数据"

# ==================== 配置区 ====================
START_PAGE = 1
END_PAGE = 0                      # 0 = 自动抓完全部页（到最大页数/空页自动停）；手改数字可限制最大页
MAX_PAGES = 200                   # 自动模式安全上限（防止接口异常时无限翻页）
PAGE_SIZE = $PAGE_SIZE
PAGE_DELAY = 0.5                  # 每页间隔秒数（另有 0~0.5s 随机抖动）；被 WAF 限流时自动上调
PAGE_DELAY_MAX = 5.0              # 自适应测试时翻页间隔的上限（秒）
PAGE_DELAY_STEPS = (0.5, 1.0, 2.0, 4.0, 5.0)  # 限流后自动测试的间隔阶梯
WAF_RETRY_WAITS = (8, 16, 30)     # 收到 WAF 403/429 拦截后的等待重试秒数
SEARCH = ""
DEFAULTS = $DEFAULTS
$CONFIG_NOTE

OUTPUT_FILE = OUTPUT_DIR / "result.json"
BODY_FIELDS = $BODY_FIELDS
BODY_KIND = $BODY_KIND
BODY_TEMPLATE = $BODY_TEMPLATE
JSON_FIELDS = $JSON_FIELDS
PAGING = $PAGING
CAPTCHA = $CAPTCHA
HTML_SPEC = $HTML_SPEC

$HTML_LIB


def _dig(obj, path):
    cur = obj
    for k in path:
        cur = cur[k]
    return cur


def _set_path(obj, path, value):
    cur = obj
    for k in path[:-1]:
        cur = cur[k]
    cur[path[-1]] = value


def build_body(page, page_size):
    """按导出样例的请求体模板改分页/搜索字段（page 从 START_PAGE 起）。

    分页字段路径在 PAGING 里（如 ["criteriaJson","pageIndex"]）；JSON_FIELDS 里的字段
    是嵌了 JSON 字符串的（如 criteriaJson），改完再转回字符串。
    """
    body = json.loads(json.dumps(BODY_TEMPLATE or {}))
    if isinstance(body, dict):
        for k, v in (DEFAULTS or {}).items():
            body.setdefault(k, v)
    size = int(page_size)
    pg = PAGING or {}
    if pg.get("page"):
        if pg.get("mode") == "offset":
            value = (page - 1) * size
        else:
            value = (page - 1) if pg.get("zeroBased") else page
        _set_path(body, pg["page"], value)
    if pg.get("size"):
        _set_path(body, pg["size"], size)
    if SEARCH and pg.get("search"):
        _set_path(body, pg["search"], SEARCH)
    if isinstance(body, dict) and "timestamp" in body:
        try:
            body["timestamp"] = int(time.time() * 1000)
        except Exception:
            pass
    for path in JSON_FIELDS or []:
        try:
            _set_path(body, path, json.dumps(_dig(body, path), ensure_ascii=False))
        except Exception:
            pass
    return body


def build_paging_body(fields, page, page_size):
    """表单翻页：用结果页里翻页表单的字段（含最新 __RequestVerificationToken 等），改页码/每页条数。"""
    body = dict(fields or {})
    pg = PAGING or {}
    size = int(page_size)
    if pg.get("page"):
        if pg.get("mode") == "offset":
            value = (page - 1) * size
        else:
            value = (page - 1) if pg.get("zeroBased") else page
        _set_path(body, pg["page"], value)
    if pg.get("size"):
        _set_path(body, pg["size"], size)
    return body


def merge_doc_form(fresh_fields, template):
    """页面跳转提交的表单：以当前页面里的表单字段为底（字段名、最新 token 都对），
    空的值从导出模板里按字段末段名（searchStr / indexSearchModel.searchStr）带过来。"""
    out = dict(fresh_fields or {})
    base = {str(k).split(".")[-1].lower(): k for k in out}
    for k, v in (template or {}).items():
        if v in (None, ""):
            continue
        if k in out:
            if out[k] in (None, ""):
                out[k] = v
            continue
        bk = str(k).split(".")[-1].lower()
        if bk in base and out.get(base[bk]) in (None, ""):
            out[base[bk]] = v
    return out


def find_paging_fields(html_text, action, page_name):
    """从返回的完整 HTML 里取翻页表单的字段（先找 action 对得上的，再找带分页字段名的）；没有就用导出时的模板。"""
    forms = html_form_list(html_text)
    want = str(action or "").rstrip("/")
    for fm in forms:
        f = fm.get("fields") or {}
        act = fm.get("action") or ""
        ap = (urllib.parse.urlparse(act).path if "://" in act else act.split("?")[0]).rstrip("/")
        if want and ap == want and f:
            return dict(f)
    for fm in forms:
        f = fm.get("fields") or {}
        if page_name and page_name in f:
            return dict(f)
    return dict((PAGING or {}).get("formFields") or {})


def _captured_parts(session, req, url=None):
    """从 iv8 捕获到的请求构造 requests 的 URL 和请求头（Cookie 并回 session，不用 Cookie 头整体覆盖）。"""
    url = url or req["url"]
    headers = api_headers(req.get("referer") or PAGE_URL)

    def _put(name, value):
        for hk in list(headers):
            if hk.lower() == str(name).lower():
                del headers[hk]
        headers[name] = value

    eh = req["headers"]
    if isinstance(eh, dict):
        for k, v in eh.items():
            _put(k, v)
    elif isinstance(eh, list):
        for k, v in eh:
            _put(k, v)
    if req["cookieHeader"]:
        # 页面 XHR 带的 Cookie 只含 document.cookie 能看到的（拿不到服务端 HttpOnly 的种子），
        # 所以并进 session 的 cookie jar，别用 Cookie 头整体覆盖；只更新页面主机的，别覆盖别的子域同名 Cookie
        _page_host = urllib.parse.urlparse(PAGE_URL).hostname or ""
        for part in req["cookieHeader"].split(";"):
            if "=" in part:
                ck, cv = part.strip().split("=", 1)
                if ck:
                    set_session_cookie(session, ck, cv, domain=_page_host)
        for hk in list(headers):
            if hk.lower() == "cookie":
                del headers[hk]
    for ek, ev in (req.get("extraHeaders") or {}).items():
        _put(ek, ev)
    # 2026-12-20：插件导出的点击请求头值（Authorization/EncryptAesKey/language 等），最后合并（优先于页面默认头）
    for ek, ev in (EXTRA_HEADERS or {}).items():
        _put(ek, ev)
    apply_extra_cookies(session)
    return url, headers


def _send_captured_http(session, req, url, headers):
    if req.get("method") == "GET":
        return http_get(session, url, headers=headers, timeout=30)
    if BODY_KIND == "multipart":
        for hk in list(headers):
            if hk.lower() == "content-type":
                del headers[hk]
        body_obj = req.get("body_obj") or {}
        files = {k: (None, v if isinstance(v, str) else json.dumps(v, ensure_ascii=False))
                 for k, v in (body_obj.items() if isinstance(body_obj, dict) else [])}
        return http_post(session, url, files=files, headers=headers, timeout=30)
    if BODY_KIND == "form":
        for hk in list(headers):
            if hk.lower() == "content-type":
                del headers[hk]
        headers["Content-Type"] = "application/x-www-form-urlencoded"
        return http_post(session, url, data=req["body"].encode("utf-8"), headers=headers, timeout=30)
    return http_post(session, url, data=(req["body"] if isinstance(req["body"], str) else json.dumps(req["body"])).encode("utf-8"),
                     headers=headers, timeout=30)


def send_captured(session, req, url=None):
    """把 iv8 里捕获到的请求用 requests 发出。"""
    url, headers = _captured_parts(session, req, url)
    return _send_captured_http(session, req, url, headers)


def send_captured_wrapped(session, ctx, req, url=None, xid=None):
    """加密响应站：请求发出后把真实响应注回 iv8 的同一个 XHR，让页面保护脚本解密 responseText。"""
    url, headers = _captured_parts(session, req, url)
    resp = _send_captured_http(session, req, url, headers)
    if WRAPPED_XHR and xid is not None:
        resp = finish_xhr_in_iv8(ctx, xid, req, resp)
    return resp


def _sec_ch_ua():
    ua = api_headers(PAGE_URL).get("User-Agent", "")
    m = re.search(r"(?:Edg|Chrome)/(\d+)", ua)
    v = m.group(1) if m else "120"
    brand = "Microsoft Edge" if "Edg/" in ua else "Google Chrome"
    return '"%s";v="%s", "Not/A)Brand";v="8", "Chromium";v="%s"' % (brand, v, v)


def _captcha_headers(kind, referer=None):
    h = {"User-Agent": api_headers(PAGE_URL).get("User-Agent", ""),
         "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
         "sec-ch-ua": _sec_ch_ua(), "sec-ch-ua-mobile": "?0", "sec-ch-ua-platform": '"Windows"'}
    if kind == "nav":
        # 直接打开验证码图片地址的样子（创宇盾的精准访问控制只放行这种导航请求 + 页面 JS 写的 Cookie）
        h.update({
            "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8,application/signed-exchange;v=b3;q=0.7",
            "Upgrade-Insecure-Requests": "1",
            "Sec-Fetch-Dest": "document", "Sec-Fetch-Mode": "navigate",
            "Sec-Fetch-Site": "none", "Sec-Fetch-User": "?1",
        })
    elif kind == "prime":
        h.update({"Accept": "image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8",
                  "Sec-Fetch-Dest": "image", "Sec-Fetch-Mode": "no-cors", "Sec-Fetch-Site": "same-site"})
        if referer:
            h["Referer"] = referer
    else:
        p = urllib.parse.urlparse(PAGE_URL)
        origin = "%s://%s" % (p.scheme, p.netloc)
        h.update({
            "Accept": "application/json, text/javascript, */*; q=0.01",
            "Origin": origin, "Referer": origin + "/",
            "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
            "X-Requested-With": "XMLHttpRequest",
            "Sec-Fetch-Dest": "empty", "Sec-Fetch-Mode": "cors",
        })
        p2 = urllib.parse.urlparse(CAPTCHA.get("checkUrl") or CAPTCHA.get("getUrl") or API_URL)
        same_site = bool(p.hostname and p2.hostname and p.hostname.split(".", 1)[-1] == p2.hostname.split(".", 1)[-1])
        h["Sec-Fetch-Site"] = "same-origin" if (p.scheme, p.netloc) == (p2.scheme, p2.netloc) else ("same-site" if same_site else "cross-site")
    return h


def _captcha_referer():
    p1 = urllib.parse.urlparse(PAGE_URL)
    p2 = urllib.parse.urlparse(CAPTCHA.get("getUrl") or "")
    if p2.netloc and p2.netloc != p1.netloc:
        return "%s://%s/" % (p1.scheme, p1.netloc)
    return PAGE_URL


def _root_domain(host):
    parts = [x for x in (host or "").split(".") if x]
    if len(parts) >= 3 and parts[-2] in ("com", "net", "org", "gov", "edu", "co", "ac") and len(parts[-1]) == 2:
        return ".".join(parts[-3:])
    return ".".join(parts[-2:]) if len(parts) >= 2 else (host or "")


def _needs_captcha(resp):
    """接口要求先过图形验证码（业务码 10001/40001 或提示验证码/请刷新后重试）。"""
    if resp is None:
        return False
    text = resp.text or ""
    try:
        j = resp.json()
    except Exception:
        j = None
    if isinstance(j, dict):
        if str(j.get("status")) in ("10001", "40001") or str(j.get("code")) in ("10001", "40001"):
            return True
        msg = str(j.get("message") or j.get("msg") or "")
        if any(k in msg for k in ("验证码", "请刷新后重试")):
            return True
    if resp.status_code in (400, 401, 403, 429, 500) and any(k in text for k in ("验证码", "请刷新后重试")):
        return True
    return False


def _prep_captcha_variant(img_bytes, kind="gray"):
    """2026-12-19：验证码图像预处理算法变体（灰度放大 / 最大对比通道 / Otsu 二值）。"""
    try:
        import io as _io
        from PIL import Image, ImageOps
        im = Image.open(_io.BytesIO(img_bytes))
        if kind == "channel":
            import numpy as np
            arr = np.array(im.convert("RGB"))
            cand = [arr[:, :, i] for i in range(3)] + [arr.max(axis=2), arr.min(axis=2)]
            best = max(cand, key=lambda c: float(c.std()))
            im = Image.fromarray(best)
        else:
            im = im.convert("L")
        w, h = im.size
        if w < 200:
            im = im.resize((w * 2, h * 2), Image.LANCZOS)
        im = ImageOps.autocontrast(im)
        try:
            import numpy as np
            if float(np.array(im).mean()) < 128:
                im = ImageOps.invert(im)
        except Exception:
            pass
        if kind == "otsu":
            try:
                import cv2
                import numpy as np
                arr = np.array(im)
                _, bw = cv2.threshold(arr, 0, 255, cv2.THRESH_BINARY + cv2.THRESH_OTSU)
                bw = cv2.medianBlur(bw, 3)
                im = Image.fromarray(bw)
            except Exception:
                pass
        buf = _io.BytesIO()
        im.save(buf, format="PNG")
        return buf.getvalue()
    except Exception:
        return img_bytes


def _prep_captcha_img(img_bytes):
    return _prep_captcha_variant(img_bytes, "gray")


def _ocr_vote(candidates):
    """2026-12-19：多引擎/多模型/多预处理结果投票。candidates: [(text, conf, source, weight)]。"""
    groups = {}
    for text, conf, source, weight in candidates:
        text = str(text or "").strip()
        if not text:
            continue
        norm = "".join(ch for ch in text if ch.isalnum()).casefold() or text.casefold()
        g = groups.setdefault(norm, {"score": 0.0, "hits": 0, "best": None})
        cf = max(0.0, min(1.0, float(conf)))
        g["score"] += float(weight) * (0.25 + cf)
        g["hits"] += 1
        rank = (float(weight), cf)
        if g["best"] is None or rank > g["best"][2]:
            g["best"] = (text, cf, rank)
    if not groups:
        return ""
    winner = max(groups.values(), key=lambda g: (round(g["score"], 4), g["hits"]))
    return winner["best"][0]


def solve_captcha(session, tries=4, ctx=None, referer=None):
    """2026-12-19：自动识别图形验证码：补页面 JS Cookie → 取图 → 多算法投票识别 → POST 校验 → 写通过后的 Cookie。
    ctx 给 iv8 页面上下文时，POST 校验走 get_token（让页面保护脚本给校验请求加签名参数）。
    识别算法：ddddocr 默认/old/beta 三个模型 + 灰度放大/最大对比通道/Otsu 二值预处理 + RapidOCR 第二引擎；
    多个结果按置信度加权投票，失败换新图重试（默认 4 次，可在 CAPTCHA["tries"] 调整）。"""
    if not CAPTCHA or not CAPTCHA.get("getUrl") or not CAPTCHA.get("checkUrl"):
        return False
    tries = int(CAPTCHA.get("tries") or tries)
    try:
        import ddddocr
    except Exception as exc:
        print("验证码自动识别需要 ddddocr：", exc)
        return False
    models = {}
    rapid_state = [None, False]  # [RapidOCR 实例, 是否初始化失败]

    def _docr(data, model_key):
        kw = {}
        if model_key == "beta":
            kw["beta"] = True
        elif model_key == "old":
            kw["old"] = True
        if model_key not in models:
            models[model_key] = ddddocr.DdddOcr(show_ad=False, **kw)
        try:
            res = models[model_key].classification(data, png_fix=True, probability=True)
        except TypeError:
            res = models[model_key].classification(data, png_fix=True)
        if isinstance(res, dict):
            return str(res.get("text") or ""), float(res.get("confidence") or 0.0)
        return str(res or ""), 0.6

    def _rapid(arr):
        if rapid_state[1]:
            return []
        try:
            if rapid_state[0] is None:
                from rapidocr_onnxruntime import RapidOCR
                rapid_state[0] = RapidOCR()
            res = rapid_state[0].text_recognizer([arr])
            items = res[0] if isinstance(res, tuple) else res
            out = []
            for item in items or []:
                if isinstance(item, (list, tuple)) and len(item) >= 2:
                    out.append((str(item[0] or ""), float(item[1])))
            return out
        except Exception:
            rapid_state[1] = True
            return []

    def _recognize_all(img_bytes):
        import io as _io
        from PIL import Image, ImageOps
        import numpy as np
        cands = []
        preps = [("灰阶预处理", _prep_captcha_variant(img_bytes, "gray")),
                 ("通道预处理", _prep_captcha_variant(img_bytes, "channel")),
                 ("Otsu二值", _prep_captcha_variant(img_bytes, "otsu"))]
        runs = [("默认", "default", 1.0, img_bytes), ("old模型", "old", 0.9, img_bytes),
                ("beta模型", "beta", 0.75, img_bytes)]
        runs += [("默认+" + name, "default", 0.8, data) for name, data in preps]
        for label, mkey, weight, data in runs:
            try:
                text, conf = _docr(data, mkey)
                if text:
                    cands.append((text, conf, label, weight))
            except Exception as exc:
                if label in ("默认", "old模型", "beta模型"):
                    print("验证码识别出错（%s）：%s" % (label, exc))
        try:
            im0 = Image.open(_io.BytesIO(img_bytes)).convert("RGB")
            arrs = [("RapidOCR", np.array(im0)[:, :, ::-1].copy())]
            gray_big = ImageOps.autocontrast(im0.convert("L").resize((im0.width * 2, im0.height * 2), Image.LANCZOS))
            arrs.append(("RapidOCR灰阶", np.array(gray_big.convert("RGB"))[:, :, ::-1].copy()))
            for label, arr in arrs:
                for text, conf in _rapid(arr):
                    text = "".join(ch for ch in str(text or "").strip() if ch.isalnum())
                    if text:
                        cands.append((text, conf, label, 0.8))
        except Exception:
            pass
        return cands

    ref = _captcha_referer()
    get_url0 = CAPTCHA["getUrl"]
    cp = CAPTCHA.get("cacheParam") or "_v"
    api_host = urllib.parse.urlparse(get_url0).hostname or ""
    # 1) 先确认已经有 public 子域 WAF 发的 Cookie（没有就空手请求一次，让响应把 Cookie 种下）
    has_public = any((ck.name == "__jsluid_s" and str(getattr(ck, "domain", "")) == api_host) for ck in session.cookies)
    if not has_public:
        try:
            http_get(session, get_url0 + ("&" if "?" in get_url0 else "?") + cp + "=" + str(random.random()),
                     headers=_captcha_headers("prime", ref), timeout=20)
        except Exception:
            pass
    # 2) 补页面 JS 会写的统计/会话 Cookie（创宇盾等 WAF 会按这套 Cookie 判断是不是真浏览器）
    p_host = urllib.parse.urlparse(PAGE_URL).hostname or ""
    root = _root_domain(p_host)
    if root:
        rdom = "." + root
        now_ms = str(int(time.time() * 1000))
        ts10 = str(int(time.time()))
        if CAPTCHA.get("yfxId"):
            yfx = {"_yfx_firsttime": now_ms, "_yfx_lasttime": now_ms, "_yfx_visittime": now_ms, "_yfx_lastvisittime": now_ms,
                   "_yfx_domidgroup": now_ms, "_yfx_domallsize": "100",
                   "_yfx_cookie": "2026" + str(random.randint(10 ** 15, 10 ** 16 - 1))}
            set_session_cookie(session, "_yfx_session_" + str(CAPTCHA["yfxId"]), json.dumps(yfx, separators=(",", ":")), domain=rdom)
            set_session_cookie(session, "cookienum", str(random.random()), domain=rdom)
        if CAPTCHA.get("hmId"):
            hm = str(CAPTCHA["hmId"])
            set_session_cookie(session, "Hm_lvt_" + hm, ts10, domain=rdom)
            set_session_cookie(session, "Hm_lpvt_" + hm, ts10, domain=rdom)
            set_session_cookie(session, "HMACCOUNT", "%016X" % random.getrandbits(64), domain=rdom)
    # 3) 取图（导航式请求头）+ 多算法投票识别 + POST 校验
    for attempt in range(max(1, int(tries))):
        seed = ("&" if "?" in get_url0 else "?") + cp + "=" + str(random.random())
        try:
            rg = http_get(session, get_url0 + seed, headers=_captcha_headers("nav"), timeout=20)
        except Exception as exc:
            print("取验证码图片失败：", exc)
            continue
        ct = (rg.headers.get("content-type") or "").lower()
        magic = rg.content[:4]
        is_img = ct.startswith("image/") or magic in (b"\x89PNG", b"GIF8") or magic[:3] == b"\xff\xd8\xff"
        if rg.status_code != 200 or not is_img:
            print("取验证码图片失败：HTTP %s %s" % (rg.status_code, (rg.text or "")[:120].replace("\n", " ")))
            continue
        try:
            cands = _recognize_all(rg.content)
        except Exception as exc:
            print("验证码识别出错：", exc)
            continue
        if cands:
            print("验证码候选：" + "，".join("%s=%s(%.2f)" % (src, txt, cf) for txt, cf, src, wt in cands)[:300])
        code = _ocr_vote(cands)
        if not code:
            print("验证码识别结果为空，重试")
            continue
        field = CAPTCHA.get("field") or "verifyInput"
        try:
            if ctx is not None:
                req = get_token(ctx, {field: code}, referer or PAGE_URL, api_url=CAPTCHA["checkUrl"],
                                api_match=CAPTCHA.get("checkMatch") or "/checkVerify", form=True, method="POST")
                rc = send_captured(session, req, urllib.parse.urljoin(referer or PAGE_URL, req["url"]))
            else:
                rc = http_post(session, CAPTCHA["checkUrl"], data=urllib.parse.urlencode({field: code}),
                               headers=_captcha_headers("json", ref), timeout=20)
        except Exception as exc:
            print("提交验证码失败：", exc)
            continue
        try:
            cj = rc.json()
        except Exception:
            cj = {}
        ok = False
        if isinstance(cj, dict):
            of = CAPTCHA.get("okField") or "code"
            if of in cj:
                ok = str(cj.get(of)) == str(CAPTCHA.get("okValue", 0))
            elif "status" in cj:
                ok = str(cj.get("status")) in ("0", "1", "200")
        print("验证码识别结果“%s”（多算法投票），提交校验：HTTP %s %s" % (code, rc.status_code, str(cj)[:120]))
        if rc.status_code == 200 and ok:
            ck_name = CAPTCHA.get("cookieName") or "vcode"
            ck_value = CAPTCHA.get("cookieValue") or "1"
            try:
                set_session_cookie(session, ck_name, ck_value, domain=p_host)
            except Exception:
                pass
            return True
        time.sleep(0.5)
    return False

ROW_KEYS = ("rows", "list", "items", "records", "content", "result", "resultlist", "datas", "data", "root")


def pick_rows(payload):
    """递归找“行列表”：先看常见键名（可嵌套、可为 JSON 字符串），没有就取最大的带对象元素的 list。"""
    if isinstance(payload, list):
        return payload
    candidates = []

    def walk(obj, depth=0):
        if depth > 5 or not isinstance(obj, dict):
            return
        for k, v in obj.items():
            kl = str(k).lower()
            if isinstance(v, str) and v.lstrip()[:1] in "[{":
                try:
                    v = json.loads(v)
                except Exception:
                    continue
            if isinstance(v, list):
                if v and any(isinstance(x, dict) for x in v):
                    candidates.append((2 if kl in ROW_KEYS else 0, len(v), v))
                elif v and kl in ROW_KEYS:
                    candidates.append((1, len(v), v))
            elif isinstance(v, dict):
                walk(v, depth + 1)

    walk(payload)
    if not candidates:
        return []
    named = [c for c in candidates if c[0] >= 2]
    pool = named or candidates
    return max(pool, key=lambda c: c[1])[2]


TOTAL_KEYS = ("totalcount", "total", "totalelements", "totalsize", "recordstotal",
              "totalrows", "totalrecord", "totalrecords", "sumcount", "count")


def pick_total_found(payload):
    """递归找总数（只走 dict，不进数组，免得把行里的 count 当总数）；找不到返回 None。"""
    found = []

    def walk(obj, depth=0):
        if depth > 5 or not isinstance(obj, dict):
            return
        for k, v in obj.items():
            kl = str(k).lower()
            if kl in TOTAL_KEYS:
                if isinstance(v, (int, float)) and not isinstance(v, bool):
                    found.append(int(v))
                elif isinstance(v, str) and v.strip().isdigit():
                    found.append(int(v))
            if isinstance(v, dict):
                walk(v, depth + 1)

    walk(payload)
    return found[0] if found else None


def pick_total(payload, rows_len):
    """递归找总数；没找到时退回本页条数（保持旧接口）。"""
    val = pick_total_found(payload)
    return val if val is not None else rows_len


def is_waf_block(resp):
    """2026-12-19：判断是不是被 WAF（如创宇盾）频率限制/拦截，而不是接口业务错误。"""
    if resp is None:
        return False
    if resp.status_code == 429:
        return True
    if resp.status_code != 403:
        return False
    text = resp.text or ""
    marks = ("创宇盾", "云防御", "精准访问控制", "访问被拦截", "error_403", "加速乐",
             "Request blocked", "Too Many Requests")
    return any(m.lower() in text.lower() for m in marks) or bool(resp.headers.get("X-Via-JSL"))


_ACTIVE_PAGE_DELAY = None


def get_page_delay():
    global _ACTIVE_PAGE_DELAY
    if _ACTIVE_PAGE_DELAY is None:
        try:
            _ACTIVE_PAGE_DELAY = max(0.0, float(PAGE_DELAY))
        except Exception:
            _ACTIVE_PAGE_DELAY = 0.5
    return _ACTIVE_PAGE_DELAY


def bump_page_delay():
    """被 WAF 拦截时自动测试更大的翻页间隔：按阶梯上调（默认 0.5→1→2→4→5 秒）。"""
    global _ACTIVE_PAGE_DELAY
    cur = get_page_delay()
    try:
        cap = max(float(PAGE_DELAY_MAX), cur)
    except Exception:
        cap = max(5.0, cur)
    nxt = cap
    for step in PAGE_DELAY_STEPS:
        if float(step) > cur + 1e-6:
            nxt = min(float(step), cap)
            break
    else:
        if cur < cap:
            nxt = min(cap, cur * 2.0)
    if nxt <= cur + 1e-6:
        return cur, cur
    _ACTIVE_PAGE_DELAY = nxt
    return cur, nxt


def page_sleep():
    base = get_page_delay()
    if base > 0:
        time.sleep(base + random.uniform(0, 0.5))


def fetch_page_resp(session, ctx, body, referer, page_doc_url=None, paging_action=None):
    if ctx is None:
        # 纯加速乐站点：没有瑞数页面脚本改写 XHR，按模板直接发请求
        return direct_fetch(session, body, referer=(page_doc_url or referer),
                            api_url=(paging_action or API_URL))
    if paging_action:
        if WRAPPED_XHR:
            req, xid = get_token_async(ctx, body, page_doc_url, api_url=paging_action, api_match=paging_action)
            return send_captured_wrapped(session, ctx, req, urllib.parse.urljoin(page_doc_url, req["url"]), xid)
        req = get_token(ctx, body, page_doc_url, api_url=paging_action, api_match=paging_action)
        return send_captured(session, req, urllib.parse.urljoin(page_doc_url, req["url"]))
    if WRAPPED_XHR:
        req, xid = get_token_async(ctx, body, referer)
        return send_captured_wrapped(session, ctx, req, None, xid)
    req = get_token(ctx, body, referer)
    return send_captured(session, req)


def fetch_page_with_retry(session, ctx, body, referer, page_doc_url=None, paging_action=None):
    resp = fetch_page_resp(session, ctx, body, referer, page_doc_url, paging_action)
    if is_waf_block(resp):
        for wait_s in WAF_RETRY_WAITS:
            old_d, new_d = bump_page_delay()
            if new_d > old_d + 1e-6:
                print(f"检测到 WAF 限流/拦截（HTTP {resp.status_code}），自动测试更大翻页间隔：{old_d:g} 秒 → {new_d:g} 秒")
            else:
                print(f"检测到 WAF 限流/拦截（HTTP {resp.status_code}），翻页间隔已是上限 {old_d:g} 秒")
            print(f"等待 {wait_s} 秒后重试…")
            time.sleep(wait_s)
            try:
                resp = fetch_page_resp(session, ctx, body, referer, page_doc_url, paging_action)
            except Exception as exc:
                print("WAF 重试请求失败：", exc)
                break
            if not is_waf_block(resp):
                print(f"重试成功，后续翻页间隔使用 {get_page_delay():g} 秒")
                break
        if is_waf_block(resp):
            print("重试多次后仍被 WAF 拦截，建议稍后再跑或把 PAGE_DELAY_MAX 调大")
    return resp


def write_result(all_rows, total_count, last_page):
    """把当前已抓到的数据原子写入 result.json（先写 .tmp 再替换，停止时不会留下半个文件）。"""
    OUTPUT_FILE.parent.mkdir(parents=True, exist_ok=True)
    actual_end = last_page if last_page >= START_PAGE else END_PAGE
    result = {"totalCount": total_count, "startPage": START_PAGE, "endPage": actual_end,
              "pageSize": PAGE_SIZE, "search": SEARCH, "rows": all_rows}
    tmp = OUTPUT_FILE.with_name(OUTPUT_FILE.name + ".tmp")
    tmp.write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")
    tmp.replace(OUTPUT_FILE)


def main():
    all_rows = []
    seen_row_keys = set()
    total_count = None
    html_files = []
    with prepare_round() as r:
        ctx = r["ctx"]
        page_ctx = None
        session = r["session"]
        referer = r["href"]
        paging_fields = None
        page_doc_url = API_URL
        result_page_url = API_URL
        try:
            page = START_PAGE
            last_page = START_PAGE - 1
            while True:
                if END_PAGE and page > END_PAGE:
                    break
                if MAX_PAGES and page - START_PAGE >= MAX_PAGES:
                    print(f"达到安全上限 {MAX_PAGES} 页，停止翻页")
                    break
                start = (page - 1) * PAGE_SIZE
                pg = PAGING or {}
                via_form = bool(pg.get("viaForm") and pg.get("action"))
                resp = None
                if via_form and page == START_PAGE:
                    # 2026-12-19：表单翻页（搜索提交出结果页、翻页走另一个 AJAX 接口）。
                    # 第 1 页按浏览器提交 <form> 的样子做页面跳转 POST（要 HTML、不带 X-Requested-With），
                    # 拿回带保护脚本的完整结果页；后面翻页 XHR 要从结果页的脚本环境里发。
                    # 2026-12-20：点开的是翻页接口时，第 1 页提交的是 PAGING.pageAction（如 /Dxb/IndexQuery），
                    # 字段用首页搜索表单的新鲜字段 + 导出结果页里推断出的搜索词（searchHint）。
                    fresh = None
                    pg = PAGING or {}
                    target_url = API_URL
                    page_action = pg.get("pageAction") or ""
                    if page_action:
                        target_url = page_action if str(page_action).startswith("http") else urllib.parse.urljoin(referer, page_action)
                    api_path_name = urllib.parse.urlparse(target_url).path.rstrip("/")
                    for fm in html_form_list((r.get("data2") or {}).get("html") or ""):
                        f = fm.get("fields") or {}
                        act = fm.get("action") or ""
                        ap = (urllib.parse.urlparse(act).path if "://" in act else act.split("?")[0]).rstrip("/")
                        if f and ap == api_path_name:
                            fresh = f
                            break
                    base_tpl = dict(BODY_TEMPLATE or {})
                    if page_action and (pg.get("pageFields") or []):
                        base_tpl = {k: "" for k in (pg.get("pageFields") or [])}
                    fields = merge_doc_form(fresh, base_tpl) if fresh is not None else base_tpl
                    hint = str(pg.get("searchHint") or "")
                    if hint:
                        for fk in list(fields.keys()):
                            low = str(fk).lower()
                            if not str(fields.get(fk) or "").strip() and (
                                    "search" in low or "keyword" in low or low in ("q", "key", "kw", "query", "searchstr")):
                                fields[fk] = hint
                    sync_ctx_cookies(ctx, session)
                    print(f"\n=== 第 {page} 页，表单提交 {target_url} ===")
                    _doc_hdrs = document_headers(referer)
                    for _ek, _ev in (EXTRA_HEADERS or {}).items():
                        _doc_hdrs[_ek] = _ev
                    resp = http_post(session, target_url, data=urllib.parse.urlencode(fields).encode("utf-8"),
                                     headers=_doc_hdrs, timeout=30)
                    if not (resp.status_code == 200 and is_full_html(resp.text)
                            and (ctx is None or "r='m'" in resp.text or 'r="m"' in resp.text)):
                        print("返回的不是带保护脚本的完整页面，改用 iv8 XHR 提交")
                        resp = None
                    else:
                        result_page_url = target_url
                if resp is None:
                    if via_form and paging_fields is not None and page > START_PAGE:
                        body = build_paging_body(paging_fields, page, PAGE_SIZE)
                        print(f"\n=== 第 {page} 页，翻页接口 {pg.get('action')} ===")
                        try:
                            resp = fetch_page_with_retry(session, ctx, body, page_doc_url, paging_action=pg.get("action"))
                        except Exception as exc:
                            print("拿签名后的请求失败：", exc)
                            return 4
                    else:
                        body = build_body(page, PAGE_SIZE)
                        print(f"\n=== 第 {page} 页，start={start} ===")
                        try:
                            resp = fetch_page_with_retry(session, ctx, body, referer)
                        except Exception as exc:
                            print("拿签名后的请求失败：", exc)
                            return 4
                if resp is not None and _needs_captcha(resp) and CAPTCHA:
                    print("接口要求验证码，尝试自动识别…")
                    if solve_captcha(session, ctx=ctx, referer=referer):
                        try:
                            if via_form and paging_fields is not None and page > START_PAGE:
                                resp = fetch_page_with_retry(session, ctx, body, page_doc_url, paging_action=pg.get("action"))
                            elif not via_form or page > START_PAGE:
                                resp = fetch_page_with_retry(session, ctx, body, referer)
                        except Exception as exc:
                            print("验证码通过后重发失败：", exc)
                print("接口状态码：", resp.status_code)
                if resp.status_code != 200:
                    print(resp.text[:300])
                    return 4
                ctype = (resp.headers.get("content-type") or "").lower()
                text_body = resp.text
                looks_json = ("json" in ctype) or (text_body.lstrip()[:1] in ("{", "["))
                if not looks_json:
                    # 响应是 HTML / 文本：原样存成 .html / .txt，不冒充 .json
                    head = text_body.lstrip()[:200].lower()
                    if "html" in ctype or head.startswith("<!doctype") or head.startswith("<html"):
                        ext = "html"
                    elif "text/plain" in ctype or ctype.startswith("text/"):
                        ext = "txt"
                    else:
                        ext = "html" if head.startswith("<") else "txt"
                    out_page = OUTPUT_DIR / f"page-{page}.{ext}"
                    out_page.parent.mkdir(parents=True, exist_ok=True)
                    out_page.write_text(text_body, encoding=resp.encoding or "utf-8", errors="replace")
                    print(f"响应不是 JSON（Content-Type: {ctype or '无'}）→ 存成 {out_page.name}")
                    if "$_ts" in text_body or "r='m'" in text_body or 'r="m"' in text_body:
                        print("注意：这页里有瑞数挑战标记（$_ts / r='m'），可能是挑战页，不是业务数据")
                    html_files.append(out_page)
                    if via_form and page == START_PAGE and ext == "html" and is_full_html(text_body) and (ctx is None or "r='m'" in text_body or 'r="m"' in text_body):
                        # 完整结果页：载入新的 iv8 上下文（页面里的保护脚本给后面的翻页 XHR 签名），翻页表单字段也从这页取
                        paging_fields = find_paging_fields(text_body, pg.get("action"), (pg.get("page") or [None])[0])
                        page_doc_url = result_page_url if str(result_page_url).startswith("http") else urllib.parse.urljoin(referer, result_page_url)
                        if ctx is not None:
                            try:
                                page_ctx = open_html_context(session, text_body, page_doc_url)
                                ctx = page_ctx
                                print("已把结果页载入新的 iv8 上下文，后续翻页从这里发")
                            except Exception as exc:
                                print("载入结果页脚本上下文失败：", exc)
                    # 服务端渲染的 HTML 列表页：按导出第 1 页识别出的 HTML_SPEC 解析记录，写入 result.json
                    html_rows = []
                    if HTML_SPEC and ext == "html":
                        try:
                            html_rows = extract_html_rows(text_body, HTML_SPEC, API_URL or referer)
                        except Exception as exc:
                            print("HTML 列表解析失败：", exc)
                    if html_rows:
                        total_raw = None
                        try:
                            total_raw = html_total_count(text_body)
                        except Exception:
                            total_raw = None
                        total_pages = 0
                        if total_raw is not None:
                            total_count = total_raw
                            if PAGE_SIZE:
                                try:
                                    total_pages = (int(total_raw) + int(PAGE_SIZE) - 1) // int(PAGE_SIZE)
                                except Exception:
                                    total_pages = 0
                        if page == START_PAGE:
                            print("totalCount：", total_count if total_count is not None else "未知")
                            if total_pages:
                                print("最大页数：", total_pages)
                                if END_PAGE and int(END_PAGE) > total_pages:
                                    print(f"提醒：结束页 {END_PAGE} 超过最大页数 {total_pages}，实际最多抓到第 {total_pages} 页")
                        new_rows = []
                        for _row in html_rows:
                            _key = (str(_row.get("url") or ""), str(_row.get("title") or ""))
                            if _key in seen_row_keys:
                                continue
                            seen_row_keys.add(_key)
                            new_rows.append(_row)
                        if len(new_rows) != len(html_rows):
                            print(f"本页条数：{len(new_rows)}（解析到 {len(html_rows)} 条，去掉与前面页重复的 {len(html_rows) - len(new_rows)} 条）")
                        else:
                            print("本页条数：", len(new_rows))
                        if not new_rows:
                            print("本页没有新数据，停止翻页")
                            break
                        all_rows.extend(new_rows)
                        last_page = page
                        write_result(all_rows, total_count, last_page)
                        print(f"已保存第 {last_page} 页进度：累计 {len(all_rows)} 条 -> {OUTPUT_FILE}")
                        if total_pages > 0 and page >= total_pages:
                            print(f"已到最大页数 {total_pages}（totalCount={total_raw}，每页 {PAGE_SIZE} 条），停止翻页")
                            break
                        if END_PAGE and page >= END_PAGE:
                            break
                        page += 1
                        page_sleep()
                        continue
                    last_page = page
                    if END_PAGE and page >= END_PAGE:
                        break
                    page += 1
                    page_sleep()
                    continue
                try:
                    payload = resp.json()
                except Exception:
                    print("返回不是 JSON：", resp.text[:200])
                    return 4
                rows = pick_rows(payload)
                total_raw = pick_total_found(payload)
                total_count = total_raw if total_raw is not None else len(rows)
                total_pages = 0
                if total_raw and PAGE_SIZE:
                    try:
                        total_pages = (int(total_raw) + int(PAGE_SIZE) - 1) // int(PAGE_SIZE)
                    except Exception:
                        total_pages = 0
                print("totalCount：", total_count)
                if total_pages and page == START_PAGE:
                    print("最大页数：", total_pages)
                    if END_PAGE and int(END_PAGE) > total_pages:
                        print(f"提醒：结束页 {END_PAGE} 超过最大页数 {total_pages}，实际最多抓到第 {total_pages} 页")
                print("本页条数：", len(rows))
                all_rows.extend(rows)
                if not rows:
                    print("本页没有数据，停止翻页")
                    break
                last_page = page
                # 每抓到一页就保存当前进度：中途点「停止采集」（任务被直接结束）时，已完成页仍在 result.json 里
                write_result(all_rows, total_count, last_page)
                print(f"已保存第 {last_page} 页进度：累计 {len(all_rows)} 条 -> {OUTPUT_FILE}")
                if total_pages > 0 and page >= total_pages:
                    print(f"已到最大页数 {total_pages}（totalCount={total_raw}，每页 {PAGE_SIZE} 条），停止翻页")
                    break
                if END_PAGE and page >= END_PAGE:
                    break
                page += 1
                page_sleep()
        finally:
            # iv8 的 JSContext 只能按创建逆序 close：先关结果页的上下文，再让 prepare_round 关掉站点根页面的上下文
            if page_ctx is not None:
                try:
                    page_ctx.close()
                except Exception:
                    pass
    if html_files and not all_rows:
        print("\n=== 汇总 ===")
        print("响应不是 JSON，没有写 result.json")
        print("保存的 HTML/文本页：")
        for p in html_files:
            print("   ", p)
        return 0
    if html_files:
        print("\n原始 HTML/文本页已单独保存：")
        for p in html_files:
            print("   ", p)
    write_result(all_rows, total_count, last_page)
    print("\n=== 汇总 ===")
    print("totalCount：", total_count)
    print("已抓取条数：", len(all_rows))
    print("保存到：", OUTPUT_FILE)
    return 0 if all_rows else 5


if __name__ == "__main__":
    raise SystemExit(main())
''')

RUN_CMD_T = r'''@echo off
chcp 65001 >nul
cd /d "%~dp0"
"C:\Users\Administrator\.conda\envs\py313\python.exe" -X utf8 翻页获取数据.py
echo.
pause
'''


def q(s: str) -> str:
    return json.dumps(s, ensure_ascii=False)


def preflight_lines(info: dict) -> list[str]:
    """根据导出件的离线分析结果给出生成前预判（只读导出件，不发网络请求）。"""
    out = []
    if not info.get("apiUrl"):
        out.append("预判：没认出业务接口（导出时要在插件里点开要采集的接口再导出），生成会失败。")
        return out
    if info.get("hasJiasule"):
        if info.get("hasRuishu", True):
            out.append("预判：检测到加速乐外层（X-Via-JSL / __jsluid_*）；生成的采集器遇到 521 会自动过加速乐 JS 挑战，再走瑞数。")
        else:
            out.append("预判：检测到加速乐（X-Via-JSL / __jsluid_*），没发现瑞数标志；按纯加速乐站点生成，过 521 后直接请求接口。")
    elif not info.get("hasRuishu", True):
        out.append("预判：没检测到瑞数挑战标志，也没有加速乐痕迹；按普通会话生成（不加载挑战脚本）。")
    method = (info.get("httpMethod") or "POST").upper()
    wrapped = bool(info.get("wrappedXhr"))
    tpl = info.get("bodyTemplate")
    fields = list(tpl.keys()) if isinstance(tpl, dict) else []
    paging = info.get("paging") or {}
    page_path = paging.get("page")
    size_path = paging.get("size")
    if wrapped:
        kinds = []
        if info.get("wrappedRequest"):
            kinds.append("请求体")
        if info.get("wrappedResponse"):
            kinds.append("响应体")
        kind_txt = "+".join(kinds) or "请求/响应"
        if fields:
            shown = "、".join(str(x) for x in fields[:6]) + ("…" if len(fields) > 6 else "")
            out.append(f"预判：识别到瑞数 XHR 加密（{kind_txt}信封串）；已从页面 JS 反推请求模板 "
                       f"{len(fields)} 个字段（{shown}），将走 iv8 XHR 往返加解密。")
        else:
            out.append(f"预判：识别到瑞数 XHR 加密（{kind_txt}信封串），但没从页面 JS 找到请求结构；"
                       "需要手改 BODY_TEMPLATE，自检可能不通过。")
    else:
        if fields:
            shown = "、".join(str(x) for x in fields[:8]) + ("…" if len(fields) > 8 else "")
            out.append(f"预判：请求模板已识别（{len(fields)} 个字段：{shown}）。")
        elif info.get("bodyFields"):
            shown = "、".join(str(x) for x in (info.get("bodyFields") or [])[:8])
            out.append(f"预判：没识别出请求体模板（接口字段：{shown}），可能需要手改 BODY_TEMPLATE。")
        if method == "GET" and not fields:
            out.append("预判：GET 接口没有可用参数模板，可能需要重新导出带 query 的样例。")
    if paging.get("viaForm"):
        act = paging.get("action") or ""
        p1 = paging.get("pageAction") or ""
        if p1 and p1.rstrip("/") != act.rstrip("/"):
            out.append(f"预判：识别到表单翻页（第 1 页提交 {p1}，翻页走 {act}），自检会跑 2 页。")
        else:
            out.append(f"预判：识别到表单翻页（{act}），自检会跑 2 页。" if act else "预判：识别到表单翻页，自检会跑 2 页。")
    elif page_path:
        def _path_txt(p):
            return ".".join(str(x) for x in p) if isinstance(p, (list, tuple)) else str(p)
        desc = f"预判：分页字段 {_path_txt(page_path)}"
        if size_path:
            desc += f" / {_path_txt(size_path)}"
        sz = _template_page_size(info) or 0
        if sz:
            desc += f"，每页 {sz} 条"
        if paging.get("mode") == "offset":
            desc += "（offset 偏移模式）"
        elif paging.get("zeroBased"):
            desc += "（页码从 0 开始）"
        out.append(desc + "。")
    else:
        out.append("预判：没识别出分页字段（PAGING.page 为空），可能只能抓到第 1 页，需要手改 BODY_TEMPLATE/PAGING。")
    if info.get("apiFrom") == "observed_get":
        out.append(f"预判：没有点开的接口，按导出件里观察到的页面请求认出数据接口（GET {info.get('apiPath', '')}）。")
    if info.get("htmlSpec"):
        spec = info.get("htmlSpec") or {}
        names = ["title", "url"] + [k for k in ("date", "source", "category", "summary")
                                    if spec.get("label" if k == "category" else k)]
        out.append("预判：响应是 HTML 列表页，已识别列表结构（每条提取 " + "、".join(names) + "），解析结果写入 result.json。")
        if info.get("htmlTotal"):
            try:
                total = int(info["htmlTotal"])
                sz = _template_page_size(info) or 0
                if sz:
                    out.append(f"预判：页面里识别到总条数 {total}（每页 {sz} 条 → 最大页数 {(total + sz - 1) // sz}）。")
                else:
                    out.append(f"预判：页面里识别到总条数 {total}。")
            except Exception:
                pass
    if info.get("extraHeaders"):
        _eh_names = "、".join(list((info.get("extraHeaders") or {}).keys())[:8])
        out.append(f"预判：已从导出件读取 {len(info['extraHeaders'])} 个请求头值（{_eh_names}），采集时会带上。")
    if info.get("missingAuthHeaders"):
        _miss = "、".join((info.get("missingAuthHeaders") or [])[:6])
        out.append(f"预判：接口请求头里有登录/鉴权字段（{_miss}），但导出件没有它们的值；采集会缺少登录态（401/跳登录）。"
                   "可让插件导出请求头值（round.secret.json 的 clickedRequestHeaders），或在生成的 common.py 里手填 EXTRA_HEADERS。")
    if info.get("signMode"):
        if info.get("hasRuishu", True):
            out.append("预判：接口要页面签名（getSign/jsonMD5ToStr），采集器会自动调用页面函数算签名。")
        else:
            out.append("预判：接口要页面签名（sign 头），但当前是纯加速乐模式，没有页面 JS 上下文算签名，接口可能请求失败。")
    if info.get("captcha"):
        out.append("预判：识别到图形验证码接口，采集时会尝试多算法识别投票校验。")
    if not info.get("hasSamples"):
        out.append("预判：没有 observedSamples 请求/响应样例，模板和分页主要靠页面/表单推断，可能不准。")
    return out


def _template_page_size(info: dict) -> int:
    """样例请求体里的每页条数（PAGING.size 路径 或顶层 limit/pageSize/size）；拿不到返回 0。"""
    tpl = info.get("bodyTemplate") or {}
    path = (info.get("paging") or {}).get("size")

    def dig(obj, keys):
        cur = obj
        for k in keys or []:
            if not isinstance(cur, dict) or k not in cur:
                return None
            cur = cur[k]
        return cur

    def _num(x):
        if isinstance(x, bool):
            return None
        if isinstance(x, int):
            return x
        if isinstance(x, str) and re.fullmatch(r"\d+", x.strip()):
            return int(x.strip())
        return None

    v = _num(dig(tpl, path)) if path else None
    if v and v > 0:
        return v
    # 2026-12-19：翻页表单（如 query_form 的 pageModel.pageSize）里的每页条数
    form_fields = (info.get("paging") or {}).get("formFields") or {}
    v = _num(dig(form_fields, path)) if path else None
    if v and v > 0:
        return v
    for k in ("limit", "pageSize", "size"):
        v = _num(tpl.get(k))
        if v and v > 0:
            return v
    return 0


def set_project_end_page(project_dir: Path, end_page: int) -> None:
    """改写生成项目里的 END_PAGE（GUI 自检出最大页数后把结束页默认填成最大页数）。"""
    p = Path(project_dir) / "运行代码" / "翻页获取数据.py"
    if not p.is_file():
        return
    t = p.read_text(encoding="utf-8")
    t2 = re.sub(r"(?m)^END_PAGE = .*$",
                f"END_PAGE = {int(end_page)}  # 0 = 自动抓完全部页；默认填最大页数，可手改",
                t, count=1)
    if t2 != t:
        p.write_text(t2, encoding="utf-8")


def generate(round_dir: Path, out_dir: Path, *, start_page=1, end_page=0, page_size=None, info=None) -> dict:
    info = info if info is not None else analyze_round(round_dir)
    if page_size is None:
        page_size = _template_page_size(info) or 10
    out_dir = Path(out_dir)
    code_dir = out_dir / "运行代码"
    src_dir = out_dir / "源码文件"
    data_dir = out_dir / "响应数据"
    for d in (code_dir, src_dir, data_dir):
        d.mkdir(parents=True, exist_ok=True)

    defaults = info.get("defaults") or {}
    body_fields = info.get("bodyFields") or []
    if not info.get("apiUrl"):
        raise RuntimeError("认不出业务接口：导出的这一轮里没有看起来像翻页的请求。"
                           "在插件的请求列表里点开要采集的那个接口，再点「导出这一轮」，用新导出的目录生成。")

    (code_dir / "common.py").write_text(COMMON_T.safe_substitute(
        UA=q(info["userAgent"]), CHALLENGE_URL=q(info["challengeUrl"]), PAGE_URL=q(info["pageUrl"]),
        API_URL=q(info["apiUrl"]), API_MATCH=q(info["apiMatch"]), O_NAME=q(info["oName"]),
        P_NAME=q(info["pName"]), ENABLE_NAME=q(info["enableName"]),
        HTTP_METHOD=q(info.get("httpMethod") or "POST"), BODY_KIND=q(info.get("bodyKind") or "json"),
        SIGN_MODE=repr(bool(info.get("signMode"))), WRAPPED_XHR=repr(bool(info.get("wrappedXhr"))),
        HAS_RUISHU=repr(bool(info.get("hasRuishu", True))),
        EXTRA_HEADERS=repr(dict(info.get("extraHeaders") or {})),
        EXTRA_COOKIES=repr(dict(info.get("extraCookies") or {})),
    ), encoding="utf-8")

    config_note = "# 固定值（type 等）：从导出件没读到就填这里\n# 接口字段：" + "、".join(body_fields)
    (code_dir / "翻页获取数据.py").write_text(COLLECT_T.safe_substitute(
        PAGE_SIZE=page_size, DEFAULTS=json.dumps(defaults, ensure_ascii=False),
        CONFIG_NOTE=config_note, BODY_FIELDS=json.dumps(body_fields, ensure_ascii=False),
        BODY_KIND=q(info.get("bodyKind") or "json"),
        BODY_TEMPLATE=repr(info.get("bodyTemplate") or {}),
        JSON_FIELDS=repr(info.get("jsonFields") or []),
        PAGING=repr(info.get("paging") or {}),
        CAPTCHA=repr(info.get("captcha") or {}),
        HTML_SPEC=repr(info.get("htmlSpec") or {}),
        HTML_LIB=HTML_LIB,
    ).replace("START_PAGE = 1", f"START_PAGE = {start_page}").replace("END_PAGE = 0", f"END_PAGE = {end_page}"),
        encoding="utf-8")
    (code_dir / "一键运行.cmd").write_text(RUN_CMD_T, encoding="utf-8")

    # 源码文件：把导出件里两段 HTML 和脚本复制过去（给人看）
    for name in info["files"]:
        if name in ("412.html", "200.html", "412返回的HTML.html", "seed.html") or re.match(r"^\d{3}_.*\.m?js$", name, re.I) or name in ("挑战JS.js", "challenge.js"):
            (src_dir / name).write_bytes((Path(round_dir) / name).read_bytes())
    missing = [x for x in ("apiPath", "bodyFields") if not info.get(x)]
    if info.get("hasRuishu", True) and not info.get("pName"):
        missing.append("pName")
    return {"outDir": str(out_dir), "info": info,
            "common": str(code_dir / "common.py"), "collect": str(code_dir / "翻页获取数据.py"),
            "missing": missing}


# ───────────────────────── 自检 ─────────────────────────


class _TeeWriter:
    """自检输出同时写进内存缓冲和回调（界面上实时显示自检日志）。"""

    def __init__(self, buf, on_output=None):
        self.buf = buf
        self.on_output = on_output

    def write(self, text):
        if not text:
            return 0
        self.buf.write(text)
        if self.on_output:
            try:
                self.on_output(text)
            except Exception:
                pass
        return len(text)

    def flush(self):
        pass


def _selftest_failure_is_final(st: dict) -> bool:
    """非瞬时/无意义的失败：重试或切换 BODY_KIND 都不太可能成功，直接返回省得白等。"""
    text = "\n".join(str(st.get(k) or "") for k in ("detail", "log"))
    if re.search(r"接口状态码：\s*(?:400|401|404|405|406|410|422)\b", text):
        return True
    if "页面上没有找到" in text and ("r='m'" in text or 'r="m"' in text or "外链脚本" in text):
        return True
    return False


def selftest(project_dir: Path, on_output=None) -> dict:
    """生成后自检：把生成的采集器只跑第 1 页（不依赖界面）。返回 {ok, how, detail, log}
    on_output：可选回调，自检运行时把输出实时传出去（界面日志用）。"""
    import contextlib
    import importlib.util
    import io
    code_dir = Path(project_dir) / "运行代码"
    script = code_dir / "翻页获取数据.py"
    if not script.is_file():
        return {"ok": False, "how": "fail", "detail": "没有 翻页获取数据.py", "log": ""}
    buf = io.StringIO()
    writer = _TeeWriter(buf, on_output)
    old_path = list(sys.path)
    sys.path.insert(0, str(code_dir))
    sys.modules.pop("common", None)
    mod = None
    try:
        spec = importlib.util.spec_from_file_location("_selftest_collector", str(script))
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)
        # 2026-12-19：表单翻页（viaForm）自检跑两页（第 1 页搜索 + 第 2 页翻页），其余仍只跑第 1 页
        pg = getattr(mod, "PAGING", None) or {}
        two_pages = bool(pg.get("viaForm") and pg.get("action"))
        mod.END_PAGE = mod.START_PAGE + (1 if two_pages else 0)
        # 清掉上一次自检留下的 page-* / result.json，免得旧文件让这次自检误判通过
        try:
            _out0 = Path(getattr(mod, "OUTPUT_DIR", code_dir.parent / "响应数据"))
            if _out0.is_dir():
                for _old in list(_out0.glob("page-*")) + [_out0 / "result.json"]:
                    if _old.is_file():
                        _old.unlink()
        except Exception:
            pass
        with contextlib.redirect_stdout(writer), contextlib.redirect_stderr(writer):
            rc = mod.main()
    except Exception:
        return {"ok": False, "how": "fail", "detail": traceback.format_exc(limit=3), "log": buf.getvalue()}
    finally:
        sys.path[:] = old_path
    log = buf.getvalue()
    out_dir = Path(getattr(mod, "OUTPUT_DIR", code_dir.parent / "响应数据"))
    if rc == 0:
        jf = getattr(mod, "OUTPUT_FILE", out_dir / "result.json")
        try:
            if jf.exists():
                data = json.loads(jf.read_text(encoding="utf-8"))
                rows = data.get("rows") or []
                if rows:
                    res = {"ok": True, "how": "json", "detail": f"{len(rows)} 条", "log": log}
                    mpg = re.search(r"最大页数：\s*(\d+)", log)
                    if mpg:
                        res["maxPages"] = int(mpg.group(1))
                    return res
        except Exception:
            pass
        good = []
        probes = []
        try:
            def _collect(v, depth=0):
                if depth > 4:
                    return
                if isinstance(v, dict):
                    for x in v.values():
                        _collect(x, depth + 1)
                elif isinstance(v, list):
                    for x in v[:10]:
                        _collect(x, depth + 1)
                elif isinstance(v, str):
                    sv = v.strip()
                    if 1 < len(sv) <= 120 and sv[:1] not in "{[\"":
                        probes.append(sv)

            _collect(getattr(mod, "BODY_TEMPLATE", None))
        except Exception:
            probes = []
        for p in sorted(out_dir.glob("page-*")):
            try:
                t = p.read_text(encoding="utf-8", errors="replace")
            except Exception:
                continue
            if "$_ts" in t or "r='m'" in t or 'r="m"' in t:
                continue
            if len(t) <= 200:
                continue
            # 正文里有模板里的关键词（搜索词等），或页面够大 → 认为拿到了真内容；
            # 表单翻页的第 2 页是 AJAX 返回的结果片段（常常比较小），不按关键词过滤
            if probes and not any(x in t for x in probes) and len(t) < 50000:
                if not (two_pages and p.name == f"page-{mod.START_PAGE + 1}.html"):
                    continue
            good.append(p.name)
        if good:
            if two_pages:
                p1 = out_dir / f"page-{mod.START_PAGE}.html"
                p2 = out_dir / f"page-{mod.START_PAGE + 1}.html"
                if p1.name not in good or p2.name not in good:
                    tail = [ln for ln in log.strip().splitlines() if ln.strip()][-4:]
                    return {"ok": False, "how": "fail", "detail": "表单翻页自检没拿到两页：" + "；".join(tail), "log": log}
                try:
                    same = p1.read_text(encoding="utf-8", errors="replace").strip() == p2.read_text(encoding="utf-8", errors="replace").strip()
                except Exception:
                    same = False
                if same:
                    return {"ok": False, "how": "fail", "detail": "第 2 页和第 1 页内容一样（翻页没生效）", "log": log}
            return {"ok": True, "how": "html", "detail": "、".join(good), "log": log}
    tail = [ln for ln in log.strip().splitlines() if ln.strip()][-3:]
    detail = "；".join(tail) or f"退出码 {rc}"
    # 2026-12-19：接口返回业务校验错误（验证码失效/需要刷新等）时写明，免得误以为是生成器参数问题
    if any(k in log for k in ("验证码", "请刷新后重试", '"status":40001', '"status":10001', "验证码已失效")):
        detail += "（接口返回业务校验错误，可能需要图形验证码或有效会话，不是生成器参数问题）"
    return {"ok": False, "how": "fail", "detail": detail, "log": log}


def selftest_with_variants(project_dir: Path, on_output=None, cancel_event=None) -> dict:
    """自检；第 1 页失败时按情况处理：
    - 确定性失败（HTTP 400/404 等业务错误、页面找不到 r='m' 挑战脚本）或表单翻页（viaForm，BODY_KIND
      换 json/form/multipart 没意义）→ 直接返回，不白白重试；
    - 其它失败先原样重试一次；GET 接口不切换 BODY_KIND；
    - 其余再把 BODY_KIND 在 json / form / multipart 之间换着试一遍，成功就保留改动。
    on_output：实时输出回调；cancel_event：取消事件（界面点「取消自检」）。"""
    code_dir = Path(project_dir) / "运行代码"
    collect = code_dir / "翻页获取数据.py"
    common = code_dir / "common.py"

    def is_cancelled() -> bool:
        return bool(cancel_event is not None and cancel_event.is_set())

    def cancelled_result(base=None) -> dict:
        res = dict(base or {})
        res.update({"ok": False, "how": "fail", "detail": "已取消自检", "tried": []})
        return res

    def run_once() -> dict:
        try:
            return selftest(project_dir, on_output=on_output)
        except TypeError:
            # 兼容只接收 project_dir 的测试替身
            return selftest(project_dir)

    if is_cancelled():
        return cancelled_result()
    first = run_once()
    if first.get("ok"):
        return first
    if is_cancelled():
        return cancelled_result(first)
    if _selftest_failure_is_final(first):
        first["tried"] = []
        return first
    try:
        collect_text = collect.read_text(encoding="utf-8")
    except Exception:
        collect_text = ""
    if re.search(r"""['"]viaForm['"]\s*:\s*True""", collect_text):
        first["tried"] = []
        return first
    # 偶发失败（挑战轮抖动/限速）先原样再试一次
    if is_cancelled():
        return cancelled_result(first)
    retry = run_once()
    if retry.get("ok"):
        return retry
    first = retry
    if is_cancelled():
        return cancelled_result(first)
    if _selftest_failure_is_final(first):
        first["tried"] = []
        return first
    try:
        m = re.search(r'(?m)^BODY_KIND = "([^"]+)"', collect.read_text(encoding="utf-8"))
        current = m.group(1) if m else "json"
    except Exception:
        return first
    # 2026-12-19：GET 接口的参数在地址里，BODY_KIND 换 json/form/multipart 没意义（接口业务报错时别白试三个来回）
    try:
        mm = re.search(r'(?m)^HTTP_METHOD = "([^"]+)"', common.read_text(encoding="utf-8"))
        if mm and mm.group(1).upper() == "GET":
            first["tried"] = []
            return first
    except Exception:
        pass

    def set_kind(kind: str) -> None:
        for fp in (collect, common):
            if not fp.is_file():
                continue
            t = fp.read_text(encoding="utf-8")
            fp.write_text(re.sub(r'(?m)^BODY_KIND = .*$', f'BODY_KIND = "{kind}"', t, count=1), encoding="utf-8")

    tried = []
    for kind in ("json", "form", "multipart"):
        if kind == current:
            continue
        if is_cancelled():
            try:
                set_kind(current)
            except Exception:
                pass
            return cancelled_result(first)
        try:
            set_kind(kind)
            res = run_once()
            tried.append({"kind": kind, "ok": bool(res.get("ok")), "detail": res.get("detail", "")})
            if res.get("ok"):
                res["changed"] = kind
                res["tried"] = tried
                return res
            if _selftest_failure_is_final(res):
                break
        except Exception:
            continue
    try:
        set_kind(current)
    except Exception:
        pass
    first["tried"] = tried
    return first


# ───────────────────────── 界面 ─────────────────────────

from collector_ui import Window, create_root
from collector_ui.task import ScriptTask


def _saved_outputs(folder: Path) -> dict[Path, tuple[int, int, int]]:
    """只记录正式数据文件的版本，排除自检、上次运行留下的旧结果和临时文件。"""
    files = {}
    try:
        for path in folder.iterdir():
            if path.name != 'result.json' and not re.fullmatch(r'page-\d+\.(html|txt)', path.name):
                continue
            try:
                info = path.stat(follow_symlinks=False)
            except OSError:
                continue
            if stat.S_ISREG(info.st_mode):
                files[path] = (info.st_mtime_ns, info.st_ino, info.st_size)
    except OSError:
        pass
    return files


class App:
    def __init__(self, root: tk.Tk) -> None:
        self.root = root
        self.round_var = tk.StringVar()
        self.out_var = tk.StringVar()
        self._selected_export_dir = ''
        self._showing_scan_path = False
        self.start_var = tk.StringVar(value="1")
        self.end_var = tk.StringVar(value="")
        self.generated: Path | None = None
        self._scan_stop: threading.Event | None = None
        self._task: ScriptTask | None = None
        self._task_poll: str | None = None
        self._gen_busy = False
        self._gen_queue: Queue | None = None
        self._gen_poll: str | None = None
        self._gen_started = 0.0
        self._gen_cancel: threading.Event | None = None
        self.view = Window(self)
        self.text = self.view.text
        self.round_var.trace_add('write', self._export_dir_changed)
        self.root.bind('<Destroy>', self._on_destroy, add='+')

    def _on_destroy(self, event) -> None:
        if event.widget is not self.root:
            return
        self._cancel_scan()
        if self._task_poll is not None:
            self.root.after_cancel(self._task_poll)
            self._task_poll = None
        if self._gen_poll is not None:
            self.root.after_cancel(self._gen_poll)
            self._gen_poll = None
        if self._gen_cancel is not None:
            self._gen_cancel.set()
            self._gen_cancel = None
        self._gen_queue = None
        self._gen_busy = False
        if self._task is not None:
            self._task.close()
            self._task = None

    def log(self, s: str) -> None:
        self.text.insert("end", s + "\n"); self.text.see("end")

    def _export_dir_changed(self, *_) -> None:
        if self._showing_scan_path:
            return
        self._cancel_scan()
        folder = self.round_var.get().strip().strip('"')
        output = self.out_var.get().strip().strip('"')
        # 只更新默认值，保留用户另选的输出目录。
        if not output or output == self._selected_export_dir:
            self.out_var.set(folder)
        if folder != self._selected_export_dir:
            # 换了导出目录：结束页清空，等自检出新的最大页数后自动填入；旧项目的运行资格作废
            self.end_var.set("")
            self.generated = None
            self.view.set_runnable(False)
        self._selected_export_dir = folder

    def _show_scan_path(self, match: Path | None) -> None:
        # 只回显子目录；手选的根目录仍用于重新扫描和确定默认输出位置。
        shown = self._selected_export_dir
        if match is not None and match != Path(shown):
            shown = match.as_posix() if '/' in shown else str(match)
        if self.round_var.get() != shown:
            self._showing_scan_path = True
            try:
                self.round_var.set(shown)
            finally:
                self._showing_scan_path = False
        self.view.export_entry.icursor('end')
        self.view.export_entry.xview_moveto(1.0)

    def _cancel_scan(self, *_):
        if self._scan_stop is not None:
            self._scan_stop.set()

    def on_scan(self) -> None:
        if self._scan_stop is not None:
            self._cancel_scan()
            return
        raw = self._selected_export_dir
        if not raw:
            raw = filedialog.askdirectory(title='选择要扫描的目录（包含子目录）', mustexist=True)
            if not raw:
                return
            self.round_var.set(raw)
        folder = Path(raw)
        stop = self._scan_stop = threading.Event()
        result = Queue()
        self.view.scan_button.configure(text='停止')
        self.text.delete('1.0', 'end')
        self.log(f'正在扫描：{folder}')

        def collect():
            try:
                lines = file_overview(folder, stop)
                match = None if stop.is_set() else find_round_dir(folder)
                pf = []
                if match is not None and not stop.is_set():
                    try:
                        pf = preflight_lines(analyze_round(match))
                    except Exception:
                        pf = []
                result.put((lines, match, pf))
            except (OSError, ValueError):
                result.put((['无法读取所选目录，请检查路径和访问权限。'], None, []))

        def finish():
            try:
                lines, match, pf = result.get_nowait()
            except Empty:
                self.root.after(60, finish)
                return
            self._scan_stop = None
            self.view.scan_button.configure(text='扫描')
            if stop.is_set():
                self.log('扫描已停止。')
            else:
                self._show_scan_path(match)
                self.text.delete('1.0', 'end')
                body = '\n'.join(lines)
                if pf:
                    body = '\n'.join(pf) + '\n\n' + body
                self.text.insert('1.0', body)
                self.text.yview_moveto(0)

        threading.Thread(target=collect, daemon=True).start()
        self.root.after(60, finish)

    def on_pick(self) -> None:
        d = filedialog.askdirectory(title="选择导出目录（扫描时包含子目录）", mustexist=True)
        if d:
            self.round_var.set(d)

    def on_pick_out(self) -> None:
        d = filedialog.askdirectory(title="选输出目录（生成的采集项目放这里）")
        if d:
            self.out_var.set(d)

    def _round(self) -> Path | None:
        raw = self._selected_export_dir
        if not raw or not Path(raw).is_dir():
            self.log("还没有选择导出目录：先选一个导出目录（点「扫描」或「选择目录」）。")
            return None
        rd = find_round_dir(Path(raw))
        if rd is None:
            self.log("没找到导出的一轮：这个目录下面没有「导出这一轮」的文件"
                     "（round.json，和 412.html 或 seed.html）；确认导出已经完成，或者直接选到那一轮的目录。")
            return None
        if rd != Path(raw):
            self._show_scan_path(rd)
            self.log(f"在所选目录下找到导出的这一轮：{rd.name}")
        return rd

    def on_generate(self) -> None:
        if self._task is not None or self._gen_busy:
            return
        self.generated = None
        self.view.set_runnable(False)
        rd = self._round()
        if not rd:
            return
        out = self.out_var.get().strip().strip('"')
        if not out:
            out = str(rd)
            self.out_var.set(out)
        end_raw = self.end_var.get().strip()
        requested_end = 0
        if end_raw and end_raw not in ("0", "自动"):
            try:
                requested_end = int(end_raw)
            except ValueError:
                self.log("结束页格式不对：结束页请填正整数；留空或 0 表示默认抓最大页数。")
                return
            if requested_end < 1:
                requested_end = 0
        try:
            start_page = int(self.start_var.get())
        except ValueError:
            start_page = 1
        out_path = Path(out)

        # 2026-12-19：生成 + 现场自检放到后台线程，界面用 after 轮询队列，自检等网络/iv8 时窗口不再「未响应」。
        msg_q: Queue = Queue()
        cancel = threading.Event()
        self._gen_queue = msg_q
        self._gen_cancel = cancel
        self._gen_busy = True
        self._gen_started = time.monotonic()
        self.view.set_generating(True)

        def stream_selftest(text: str) -> None:
            msg_q.put(("selftest_log", text))

        def worker() -> None:
            try:
                if cancel.is_set():
                    return
                info = analyze_round(rd)
                if cancel.is_set():
                    return
                msg_q.put(("log", ""))
                for line in preflight_lines(info):
                    msg_q.put(("log", line))
                if cancel.is_set():
                    return
                r = generate(rd, out_path, start_page=start_page, end_page=requested_end, info=info)
                if cancel.is_set():
                    return
                msg_q.put(("generated", {
                    "outDir": r["outDir"], "method": r["info"]["httpMethod"], "apiUrl": r["info"]["apiUrl"],
                    "collectName": Path(r["collect"]).name, "commonName": Path(r["common"]).name,
                    "missing": r["missing"],
                }))
                if cancel.is_set():
                    return
                try:
                    st = selftest_with_variants(out_path, on_output=stream_selftest, cancel_event=cancel)
                except TypeError:
                    st = selftest_with_variants(out_path)
                except Exception:
                    st = {"ok": False, "detail": traceback.format_exc(limit=2)}
                if cancel.is_set():
                    return
                msg_q.put(("done", {"st": st, "out": str(out_path), "requested_end": requested_end}))
            except Exception as exc:  # noqa: BLE001
                if not cancel.is_set():
                    msg_q.put(("fail", {"msg": str(exc), "tb": traceback.format_exc(limit=3).rstrip()}))

        threading.Thread(target=worker, daemon=True).start()
        self._gen_poll = self.root.after(60, self._poll_generate)

    def _poll_generate(self) -> None:
        self._gen_poll = None
        q = self._gen_queue
        if q is None or not self._gen_busy:
            return
        try:
            while True:
                kind, payload = q.get_nowait()
                if kind == "log":
                    self.log(payload)
                elif kind == "selftest_log":
                    self.text.insert("end", payload)
                    self.text.see("end")
                elif kind == "generated":
                    self.log(f"已生成：{payload['outDir']}")
                    self.log(f"  采集的接口：{payload['method']} {payload['apiUrl']}")
                    self.log(f"  运行代码/{payload['collectName']}  ← 翻页配置在这（起始页/结束页/字段）")
                    self.log(f"  运行代码/{payload['commonName']}  ← 站点常量（UA / Cookie 名 / 接口）")
                    if payload["missing"]:
                        self.log("缺：" + "、".join(payload["missing"]) + " —— 生成后要手填（common.py 顶部）")
                    self.log("自检（第 1 页）：运行中…")
                elif kind == "done":
                    self._finish_generate(payload)
                    return
                elif kind == "fail":
                    self.log(f"生成失败：{payload['msg']}")
                    self.log(payload["tb"])
                    self._finish_generate(None)
                    return
        except Empty:
            pass
        if time.monotonic() - self._gen_started > 180.0:
            if self._gen_cancel is not None:
                self._gen_cancel.set()
                self._gen_cancel = None
            self._gen_queue = None
            self._gen_busy = False
            self.view.set_generating(False)
            self.view.set_runnable(False)
            self.log("自检运行超过 180 秒仍未结束，已停止等待（后台请求可能仍在进行）。"
                     "请检查网站/网络后重新点「生成采集代码」。")
            return
        self._gen_poll = self.root.after(60, self._poll_generate)

    def _cancel_generate(self) -> None:
        """界面点「取消自检」：立即结束等待并恢复操作；后台线程在下次检查取消标记时退出。"""
        if not self._gen_busy:
            return
        if self._gen_cancel is not None:
            self._gen_cancel.set()
            self._gen_cancel = None
        if self._gen_poll is not None:
            try:
                self.root.after_cancel(self._gen_poll)
            except Exception:
                pass
            self._gen_poll = None
        self._gen_queue = None
        self._gen_busy = False
        self.view.set_generating(False)
        self.view.set_runnable(False)
        self.log("已取消生成/自检。")

    def _finish_generate(self, payload: dict | None) -> None:
        self._gen_queue = None
        self._gen_cancel = None
        self._gen_busy = False
        self.view.set_generating(False)
        if not payload:
            self.view.set_runnable(False)
            return
        st = payload.get("st") or {}
        out = payload["out"]
        requested_end = int(payload.get("requested_end") or 0)
        warn_box = None
        if st.get("ok"):
            self.log(f"自检通过（{st.get('how')}）：{st.get('detail')}")
            if st.get("changed"):
                self.log(f"  自动换成了 BODY_KIND = {st['changed']}")
            max_pages = int(st.get("maxPages") or 0)
            if max_pages > 0:
                self.log(f"  该搜索条件最大页数：{max_pages} 页")
                if requested_end == 0:
                    set_project_end_page(Path(out), max_pages)
                    self.end_var.set(str(max_pages))
                    self.log(f"  结束页默认填入最大页数：{max_pages}（可修改）")
                elif requested_end > max_pages:
                    warn_box = (f"你填的结束页 {requested_end} 超过当前搜索条件最大页数 {max_pages}，"
                                f"实际最多只会抓到第 {max_pages} 页，到第 {max_pages} 页会自动停止。")
                    self.log("  提醒：" + warn_box)
                else:
                    self.log(f"  结束页：{requested_end}（最大页数 {max_pages}）")
            else:
                if requested_end == 0:
                    self.log("  未能从第 1 页推断最大页数，结束页按自动模式：抓完为止")
                else:
                    self.log(f"  结束页：{requested_end}（接口未返回总数，实际到空页自动停止）")
            tip = "自检通过：第 1 页能拿到数据。"
        else:
            self.log(f"自检失败：{st.get('detail')}")
            if st.get("tried"):
                self.log("  试过：" + "、".join(f"{t['kind']}(\u2713)" if t["ok"] else f"{t['kind']}(\u2717)" for t in st["tried"]))
            tip = "自检失败：第 1 页没拿到数据，看操作日志的最后几行。"
        if st.get("ok"):
            self.generated = Path(out)
            self.view.set_runnable(True)
            self.log(f"  {tip}")
            self.log("生成完成，可以点击「运行采集」。" + ("（注意上面的结束页提醒）" if warn_box else ""))
        else:
            self.view.set_runnable(False)
            self.log(f"  {tip}")
            self.log("生成完成，但自检未通过：「运行采集」按钮已禁用；请按日志修改后重新生成。")

    def on_run(self) -> None:
        if self._task is not None:
            return
        if not self.generated or not self.view.runnable:
            self.log("自检未通过，不能运行采集；请先重新生成并通过自检。")
            return
        code_dir = self.generated / "运行代码"
        script = code_dir / "翻页获取数据.py"
        if not script.exists():
            self.generated = None
            self.view.set_runnable(False)
            self.log(f"没有脚本：找不到 {script}，请重新生成。")
            return
        self._cancel_scan()
        self._result_dir = script.resolve().parent.parent / '响应数据'
        self._previous_outputs = _saved_outputs(self._result_dir)
        try:
            self._task = ScriptTask(script)
        except Exception as exc:
            self.log(f"采集启动失败：{exc}")
            return
        self.view.set_running(True)
        self.log("\n=== 开始运行采集 ===")
        self._task_poll = self.root.after(80, self._poll_task)

    def on_stop(self) -> None:
        if self._gen_busy:
            self._cancel_generate()
            return
        task = self._task
        if task is None or task.stopping:
            return
        try:
            if task.stop():
                self.view.set_running(True, stopping=True)
                self.log("正在停止采集…")
        except OSError as exc:
            self.log(f"停止采集失败：{exc}")

    def _poll_task(self) -> None:
        self._task_poll = None
        task = self._task
        if task is None:
            return
        text, code = task.poll()
        if text:
            self.text.insert('end', text)
            self.text.see('end')
        if code is None:
            self._task_poll = self.root.after(80, self._poll_task)
            return
        try:
            task.close()
        finally:
            self._task = None
            self.view.set_running(False)
        if self.text.get('end-2c', 'end-1c') != '\n':
            self.text.insert('end', '\n')
        self.log("采集已停止。已完成页的数据已保存，未完成的当前页不会保存。" if task.stopping else f"采集结束（退出码 {code}）")
        outputs = _saved_outputs(self._result_dir)
        changed = [p for p, version in outputs.items() if self._previous_outputs.get(p) != version]
        if changed:
            # 优先打开汇总文件；只有分页面文件时，打开最后保存的一页。
            path = max(changed, key=lambda p: (p.name == 'result.json', outputs[p][0]))
            self.view.show_result(path, lambda: self._open_result(path))

    def _open_result(self, path: Path) -> None:
        try:
            if not path.is_file() or path.is_symlink():
                self.view.hide_result()
                self.log(f'找不到保存的文件：{path}')
                return
            if sys.platform == 'win32':
                os.startfile(str(path))
            else:
                webbrowser.open(path.as_uri())
        except OSError as exc:
            self.log(f'打开文件失败：{exc}')


def main() -> None:
    root = create_root()
    App(root)
    root.mainloop()


def _cli(argv: list[str]) -> int | None:
    """命令行（给自测用；不带参数就是开界面）：--gen <导出目录> <输出目录>；--run <生成的项目目录>"""
    if not argv:
        return None
    if argv[0] == "--gen" and len(argv) >= 3:
        r = generate(Path(argv[1]), Path(argv[2]), start_page=1, end_page=0)
        print("gen ok ->", r["outDir"])
        print("api:", r["info"].get("httpMethod"), r["info"].get("apiUrl"))
        _pg = r["info"].get("paging") or {}
        print("paging:", {k: v for k, v in _pg.items() if k != "formFields"})
        print("missing:", r["missing"])
        st = selftest_with_variants(Path(argv[2]))
        print("selftest:", "ok" if st.get("ok") else "fail", "|", st.get("detail"))
        if st.get("changed"):
            print("  switched BODY_KIND ->", st["changed"])
        return 0
    if argv[0] == "--run" and len(argv) >= 2:
        code_dir = Path(argv[1]) / "运行代码"
        old = list(sys.path)
        sys.path.insert(0, str(code_dir))
        try:
            import runpy
            runpy.run_path(str(code_dir / "翻页获取数据.py"), run_name="__main__")
        finally:
            sys.path[:] = old
        return 0
    print("用法: --gen <导出目录> <输出目录> | --run <生成的项目目录>")
    return 2


if __name__ == "__main__":
    _rc = _cli(sys.argv[1:])
    if _rc is None:
        main()
    else:
        raise SystemExit(_rc)
