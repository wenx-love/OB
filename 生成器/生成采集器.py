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

import codecs
import html as html_lib
import inspect
import json
import os
import re
import shutil
import stat
import string
import subprocess
import sys
import tempfile
import threading
import time
import traceback
import webbrowser
from datetime import datetime
from pathlib import Path
from queue import Empty, Queue
from urllib.parse import parse_qs, parse_qsl, urlencode, urljoin, urlsplit

import tkinter as tk
from tkinter import filedialog

HERE = Path(__file__).resolve().parent
if not getattr(sys, "frozen", False):
    if (HERE / "main.py").exists() and str(HERE) not in sys.path:
        sys.path.insert(0, str(HERE))
from selftest_temp import cleanup_stale_selftests, selftest_workspace
from project_files import ProjectError, SettingsSnapshot, write_text_atomic as _write_text_atomic
from collector_data.diagnostics import inspect_raw_pages, inspect_saved_result, output_failure, report_failure, data_failure_tip, data_warnings
from collector_data.writers.standalone import writer_source
from collector_data.settings import local_options
from collector_data.components import export_analysis_source, runtime_part, settings_source
from collector_data.export_analysis import decrypt_apply, decrypt_check, signer_check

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


_TEXT_CACHE: dict = {}
_TEXT_CACHE_MAX = 80
_JS_BLOB_CACHE: dict = {}


def _round_js_blob(round_dir: Path, max_per_file: int | None = None) -> str:
    """把导出目录里全部 *.js 拼成一个字符串（按 文件列表+mtime+size 缓存；analyze_round 多处扫描 JS 复用）。"""
    try:
        entries = []
        for jp in sorted(Path(round_dir).glob("*.js")):
            try:
                st = jp.stat()
            except OSError:
                continue
            entries.append((jp.name, st.st_mtime_ns, st.st_size, getattr(st, "st_ino", 0),
                            getattr(st, "st_ctime_ns", 0), jp))
        key = (str(Path(round_dir).resolve()), max_per_file,
               tuple((a, b, c, d, e) for a, b, c, d, e, _ in entries))
        hit = _JS_BLOB_CACHE.get(key)
        if hit is not None:
            return hit
        parts = []
        for _, _, _, _, _, jp in entries:
            text = _read_text_cached(jp)
            if text is None:
                # 任意文件读取失败时不缓存半成品，等权限/占用恢复后下次可重试
                return ""
            if max_per_file:
                text = text[:int(max_per_file)]
            if text:
                parts.append(text)
        blob = "\n".join(parts)
        if len(_JS_BLOB_CACHE) >= 8:
            _JS_BLOB_CACHE.clear()
        _JS_BLOB_CACHE[key] = blob
        return blob
    except Exception:
        return ""


def _read_text_cached(path) -> str | None:
    """读文本文件（按 路径+mtime+size 缓存）；读取失败返回 None 且不写缓存。"""
    try:
        p = Path(path)
        if not p.is_file():
            return None
        st = p.stat()
        key = (str(p), st.st_mtime_ns, st.st_size, getattr(st, "st_ino", 0), getattr(st, "st_ctime_ns", 0))
        hit = _TEXT_CACHE.get(key)
        if hit is not None:
            return hit
        text = p.read_text(encoding="utf-8", errors="replace")
        if len(_TEXT_CACHE) >= _TEXT_CACHE_MAX:
            _TEXT_CACHE.clear()
        _TEXT_CACHE[key] = text
        return text
    except Exception:
        return None


def _read_text_if_exists(path) -> str:
    """读文本文件（存在则返回内容，失败/不存在返回空串）。"""
    value = _read_text_cached(path)
    return value if value is not None else ""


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


def find_round_dir(folder: Path, stop_event: threading.Event | None = None) -> Path | None:
    """给的是项目目录（导出的那一轮在它下面）时，找出下面最新的一轮；本身是一轮就直接返回。

    2026-12-15 用户：导出改成直接放所选目录下之后，选中的往往是项目目录（如「瑞数测试」），
    一轮在它子目录里（如 ec.chng.com.cn-20261215-175821）—— 生成时要自己往下找。
    2026-12-20：增加 stop_event，供后台线程在用户取消/切换目录时尽快中止遍历。
    """
    folder = Path(folder)
    html_names = ("412.html", "412返回的HTML.html", "seed.html", "521.html")
    meta_names = ("round.json", "这一轮的说明.json")

    def stopped() -> bool:
        return bool(stop_event is not None and stop_event.is_set())

    def is_round(p: Path) -> bool:
        return any((p / n).is_file() for n in meta_names) and any((p / n).is_file() for n in html_names)

    if is_round(folder):
        return folder
    found: list[Path] = []
    for root, dirs, _files in os.walk(folder):
        if stopped():
            return None
        cur = Path(root)
        try:
            if is_round(cur):
                found.append(cur)
                dirs[:] = []
                continue
        except OSError:
            continue
        dirs[:] = [d for d in dirs if not d.startswith('.')]
    if stopped():
        return None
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


def strip_dynamic_url_params(raw_url: str, names=None) -> str:
    """去掉地址里保护脚本现加的动态参数（名字在 names 里，或值像动态 token），其余参数原文保留。
    瑞数的动态参数也可能加在页面地址本身（如 www.acftu.org 的 ?JBO7hFaq=<130 字符>）：导出件里插件没有 XHR
    可以对照时 addedParams 为空，但拿这个旧值重新过挑战后页面会跳回不带它的地址，带旧值请求仍是 412。"""
    from urllib.parse import unquote_plus, urlunsplit
    sp = urlsplit(raw_url)
    if not sp.query:
        return raw_url
    skip = {str(x) for x in (names or ())}
    kept = []
    dropped = False
    for part in sp.query.split("&"):
        if not part:
            continue
        name, _, value = part.partition("=")
        key = unquote_plus(name)
        val = unquote_plus(value)
        if key in skip or looks_dynamic_token(val):
            dropped = True
            continue
        kept.append(part)
    if not dropped:
        return raw_url
    return urlunsplit((sp.scheme, sp.netloc, sp.path, "&".join(kept), sp.fragment))


# 分页/搜索参数名（不区分大小写；带点号的字段按最后一段认）
PAGE_KEYS = {"pageindex", "pageno", "pagenum", "page", "pageidx", "currpage", "currentpage", "pagenumber"}
OFFSET_KEYS = {"start", "offset", "begin", "from"}
# 2026-12-23 psbc：turnPageBeginPos 是「从第几条开始」的 1 起偏移（第 1 页=1，第 2 页=1+每页条数）
OFFSET_BASE1_KEYS = {"turnpagebeginpos"}
AMBIG_PAGE_KEYS = {"index", "idx"}  # 模糊名字，只在没有任何明确页码/偏移字段时才当页码
SIZE_KEYS = {"limit", "pagesize", "size", "rows", "perpage", "rowsperpage", "turnpageshownum"}
SEARCH_KEYS = {"search", "keyword", "keywords", "key", "q", "key_search", "keysearch", "query", "searchvalue"}
CURSOR_KEYS = {"cursor", "nextcursor", "scrollid", "searchafter", "pagetoken", "nexttoken", "continuationtoken", "marker", "nextmark"}

# 插件导出格式版本（round.json 的 reproContract）。约定见 docs/插件对接需求.md
SUPPORTED_CONTRACT = 5
PAGE_SHORT_KEYS = {"p", "pn", "pg", "cp", "pi", "cur", "curr", "current"}  # 只在两条样例确实在变时才当页码


def _sample_request(sample: dict, part: str, skip=()) -> dict:
    """一条样例实际发出的参数（part 是 query 或 body），嵌套对象和 JSON 字符串展开成 {路径: 值}。"""
    out: dict = {}

    def walk(value, path):
        if isinstance(value, str) and value.strip()[:1] in "{[":
            try:
                value = json.loads(value)
            except ValueError:
                pass
        if isinstance(value, dict):
            for k, v in value.items():
                walk(v, path + (k,))
        elif isinstance(value, list):
            for i, v in enumerate(value):
                walk(v, path + (i,))
        elif path:
            out[path] = value

    if part == "query":
        walk(query_fields(str(sample.get("query") or ""), skip), ())
    else:
        raw = str(sample.get("body") or "").strip()
        try:
            walk(json.loads(raw), ())
        except ValueError:
            walk(dict(parse_qsl(raw, keep_blank_values=True)), ())
    return out


def _diff_paging(first: dict, second: dict):
    """两次请求里唯一在变的页码/偏移字段：(路径, 第一条的值, 第二条的值, "index"/"offset")；认不准返回 None。"""
    def number(v):
        if isinstance(v, str) and re.fullmatch(r"\d{1,7}", v.strip()):
            return int(v)
        return v if type(v) is int and 0 <= v < 10**7 else None

    sizes = {number(v) for p, v in first.items() if str(p[-1]).lower() in SIZE_KEYS} - {None}
    page_names = PAGE_KEYS | OFFSET_KEYS | OFFSET_BASE1_KEYS | AMBIG_PAGE_KEYS | PAGE_SHORT_KEYS
    found = []
    for path in set(first) | set(second):
        name = str(path[-1]).lower()
        # id 结尾的是编号：两条样例常常只是打开了两篇不同的内容
        if name in SIZE_KEYS or re.search(r"sign|time|stamp|nonce|rand|token|^_|id$", name):
            continue
        a, b = number(first.get(path)), number(second.get(path))
        pagey = name in page_names or "page" in name
        if path not in first or path not in second:
            if pagey and (a is None) != (b is None):   # 第 1 页常常不带页码：只认名字像页码的
                found.append((path, a, b))
        elif a is not None and b is not None and a != b:
            # 名字不像页码的，只认正好差一页条数的偏移量（切换分类之类的数字也会变）
            if pagey or abs(a - b) in sizes:
                found.append((path, a, b))
    if len(found) != 1:
        return None
    path, a, b = found[0]
    name = str(path[-1]).lower()
    offset = name in OFFSET_KEYS | OFFSET_BASE1_KEYS or (
        name not in PAGE_KEYS and a is not None and b is not None and abs(a - b) > 1 and abs(a - b) in sizes)
    return path, a, b, "offset" if offset else "index"


def _set_default_path(obj, path, value) -> bool:
    """模板里缺这个字段时补上（第 1 页不带页码的接口）；上层结构对不上返回 False。"""
    for key in path[:-1]:
        if isinstance(obj, dict) and key in obj:
            obj = obj[key]
        elif isinstance(obj, list) and isinstance(key, int) and key < len(obj):
            obj = obj[key]
        else:
            return False
    if isinstance(obj, dict):
        obj.setdefault(path[-1], value)
        return True
    return isinstance(obj, list) and isinstance(path[-1], int) and path[-1] < len(obj)


def _header_values(sample) -> dict:
    return {str(h["name"]).lower(): str(h.get("value") or "")
            for h in ((sample or {}).get("headers") or []) if isinstance(h, dict) and h.get("name")}


def _last_name(name) -> str:
    return str(name).split(".")[-1].lower()


# ───────────────────────── 通用 HTML 列表解析（服务端渲染页面） ─────────────────────────
from html_list import (html_source, extract_html_rows, html_pagination_pages,
                       html_total_count, infer_html_list_spec)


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
            htext = _read_text_if_exists(hp)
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
                texts.append(_read_text_if_exists(hp))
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


def _inline_js_param_template(round_dir: Path, meta: dict, body_fields: list):
    """没样例时从页面内联/外链 JS 的对象字面量还原请求体（如 TRS jpage 的
    `var param_77162 = {col:1,appid:'1',webid:1,...}`）：要求键覆盖点击请求的 bodyNames。"""
    want = [str(b) for b in (body_fields or []) if b]
    if not want:
        return None
    want_low = {w.lower() for w in want}
    best = None
    for _name, txt in _page_script_sources(round_dir, meta):
        if not txt or len(txt) > 3_000_000:
            continue
        for m in re.finditer(r"\b(?:var|let|const)\s+([A-Za-z_$][\w$]*)\s*=\s*\{", txt):
            brace = m.end() - 1
            try:
                shape, _end = _parse_js_object_literal(txt, brace)
            except Exception:
                continue
            if not isinstance(shape, dict) or not shape:
                continue
            resolved = {}
            for k, v in shape.items():
                if isinstance(v, tuple):
                    if v and v[0] == "lit":
                        resolved[str(k)] = v[1]
                    else:
                        resolved[str(k)] = ""
                elif isinstance(v, (str, int, float, bool)) or v is None:
                    resolved[str(k)] = v
                else:
                    resolved[str(k)] = ""
            low_keys = {k.lower() for k in resolved}
            if not want_low.issubset(low_keys):
                continue
            score = len(want_low) * 2 + (5 if m.group(1).lower().startswith(("param", "ajax", "data")) else 0)
            if best is None or score > best[0]:
                best = (score, resolved)
    return best[1] if best else None


def _detect_record_range_params(round_dir: Path, meta: dict, first_page_html: str, api_path: str):
    """TRS jpage 一类记录区间翻页：从本地 JS 里找 `url: proxyUrl + "?startrecord="+...+"&endrecord="+...+"&perpage="+...`
    的 query 参数名，并从页面内联 `.jpage({... perPage:20, groupSize:3, proxyUrl:'...' ...})` 取每页条数/组大小。"""
    names = None
    for _name, txt in _page_script_sources(round_dir, meta):
        if not isinstance(txt, str) or not txt or len(txt) > 3_000_000:
            continue
        m = re.search(
            r"""["']\?([A-Za-z_][\w]*)=["']\s*\+\s*[^+]{1,120}\+\s*["']&([A-Za-z_][\w]*)=["']\s*\+\s*[^+]{1,120}\+\s*["']&([A-Za-z_][\w]*)=["']""",
            txt)
        if m:
            names = [m.group(1), m.group(2), m.group(3)]
            break
    if not names or not isinstance(first_page_html, str) or not first_page_html:
        return None
    per_page, group_size, proxy_url, total_record = 0, 0, "", 0
    for m in re.finditer(r"\.jpage\s*\(\s*\{", first_page_html):
        i = m.end() - 1
        depth, j = 0, i
        end_lim = min(len(first_page_html), i + 4000)
        while j < end_lim:
            ch = first_page_html[j]
            if ch == "{":
                depth += 1
            elif ch == "}":
                depth -= 1
                if depth == 0:
                    break
            j += 1
        chunk = first_page_html[i:j + 1]
        if "proxyUrl" not in chunk:
            continue
        pm = re.search(r"\bperPage\s*:\s*(\d+)", chunk)
        gm = re.search(r"\bgroupSize\s*:\s*[\"']?(\d+)", chunk)
        um = re.search(r"\bproxyUrl\s*:\s*[\"']([^\"']+)", chunk)
        tm = re.search(r"\btotalRecord\s*:\s*(\d+)", chunk)
        # 页面通常有两处配置：函数里模板配置（totalRecord:1000）和首次初始化（带 dataStore、真实总条数），优先后者
        is_init = ("dataStore" in chunk)
        if pm and (is_init or not per_page):
            per_page = int(pm.group(1))
        if gm and (is_init or not group_size):
            group_size = int(gm.group(1))
        if um and (is_init or not proxy_url):
            proxy_url = um.group(1)
        if tm and (is_init or not total_record):
            total_record = int(tm.group(1))
        if is_init:
            break
    if proxy_url:
        pp = urlsplit(urljoin(str(meta.get("url") or ""), proxy_url)).path.rstrip("/")
        if api_path and pp and pp != api_path.rstrip("/"):
            return None
    elif api_path:
        # 内联配置没写 proxyUrl 时不启用，避免误判普通站点
        return None
    if not per_page:
        return None
    return {"names": names, "perPage": per_page, "groupSize": group_size or 1,
            "proxyUrl": proxy_url, "totalRecord": total_record}


def _detect_xml_recordset(first_page_html: str, sample):
    """响应是 XML（<datastore><recordset><record><![CDATA[<li>...HTML...</li>]]></record>）：
    从页面内联 <script type="text/xml"> 的初始 dataStore（或样例 response）取 record 里的 HTML，
    拼成 <ul> 交给通用 HTML 列表推断，并读 <totalrecord>/<totalpage>。"""
    xml_text = ""
    if isinstance(first_page_html, str) and first_page_html:
        for m in re.finditer(r"<script[^>]*type\s*=\s*[\"']text/xml[\"'][^>]*>(.*?)</script>", first_page_html, re.S | re.I):
            if "<record" in m.group(1):
                xml_text = m.group(1)
                break
    if not xml_text and isinstance(sample, dict) and isinstance(sample.get("response"), str):
        r = sample["response"]
        if "<record" in r and ("<recordset" in r or "<datastore" in r):
            xml_text = r
    if not xml_text or "<record" not in xml_text:
        return None
    recs = []
    for rm in re.finditer(r"<record>\s*(?:<!\[CDATA\[(.*?)\]\]>|(.*?))</record>", xml_text, re.S):
        recs.append(rm.group(1) if rm.group(1) is not None else html_lib.unescape(rm.group(2) or ""))
    if not recs:
        return None
    combined = "<html><body><ul>" + "".join(recs) + "</ul></body></html>"
    try:
        spec = infer_html_list_spec(combined)
        rows = extract_html_rows(combined, spec, "")
    except Exception:
        return None
    # base_url 为空时 url 保持原样；这里只用来验证 spec 能抽出多条记录
    if not spec or len(rows) < 2:
        return None
    total = pages = None
    mt = re.search(r"<totalrecord>\s*(\d+)", xml_text)
    mp = re.search(r"<totalpage>\s*(\d+)", xml_text)
    if mt:
        total = int(mt.group(1))
    if mp:
        pages = int(mp.group(1))
    return {"spec": spec, "total": total, "pages": pages or 0, "records": len(recs), "rows": len(rows)}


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


def body_template_from_js(round_dir: Path, meta: dict, api_path: str, extra_sources=None):
    """瑞数 XHR 加密站：样例请求体是加密串，读不出 JSON 模板 →
    在页面 HTML/JS 里找发给这个接口的 data: JSON.stringify({...}) / parameter: {...} 等参数对象，
    结构照抄，默认值取页面隐藏 input。extra_sources 是生成时现场取到的页面脚本 [(name, text)]。"""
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
                sources.append((name, _read_text_if_exists(p)))
            except Exception:
                pass
    try:
        for p in sorted(round_dir.iterdir()):
            if p.is_file() and p.suffix.lower() in (".js", ".mjs"):
                try:
                    sources.append((p.name, _read_text_if_exists(p)))
                except Exception:
                    pass
    except Exception:
        pass
    for _name, _txt in (extra_sources or []):
        if isinstance(_txt, str) and _txt:
            sources.append((str(_name or "remote.js"), _txt))
    api_tail = api_path.rsplit("/", 1)[-1]
    for _name, txt in sources:
        if api_path in txt:
            needle = api_path
        elif api_tail and api_tail in txt:
            needle = api_tail
        else:
            continue
        js_vars = _js_var_defaults(txt)
        for m in re.finditer(re.escape(needle), txt):
            start = max(0, m.start() - 600)
            end = min(len(txt), m.end() + 3200)
            chunk = txt[start:end]
            for dm in re.finditer(r'(?:data|parameter|params|query|formData)\s*:\s*(?:JSON\.stringify\s*\(\s*)?\{', chunk):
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


def _page_script_sources(round_dir: Path, meta: dict) -> list:
    """导出件里的页面 HTML 与 JS 源码（按文件名去重）。"""
    out = []
    seen = set()
    stage2 = meta.get("stage2") if isinstance(meta.get("stage2"), dict) else {}
    names = [stage2.get("html") or "", "200.html", "200返回的HTML.html", "seed.html", "412.html"]
    try:
        names += sorted(p.name for p in Path(round_dir).iterdir() if p.is_file() and p.suffix.lower() in (".html", ".htm"))
    except Exception:
        pass
    for name in names:
        if not name or name in seen:
            continue
        seen.add(name)
        p = Path(round_dir) / name
        if p.is_file():
            txt = _read_text_if_exists(p)
            if txt:
                out.append((name, txt))
    try:
        for p in sorted(Path(round_dir).iterdir()):
            if p.is_file() and p.suffix.lower() in (".js", ".mjs") and p.name not in seen:
                seen.add(p.name)
                txt = _read_text_if_exists(p)
                if txt:
                    out.append((p.name, txt))
    except Exception:
        pass
    return out


def _flatten_js_defaults(obj, prefix="", out=None) -> dict:
    if out is None:
        out = {}
    for k, v in obj.items():
        path = f"{prefix}.{k}" if prefix else str(k)
        if isinstance(v, dict):
            _flatten_js_defaults(v, path, out)
            continue
        if isinstance(v, tuple):
            if v and v[0] == "lit":
                val = v[1]
            else:
                continue
        elif isinstance(v, (str, int, float, bool)) or v is None:
            val = v
        else:
            continue
        out[path] = val
        out.setdefault(str(k), val)
        out.setdefault(path.split(".")[-1], val)
    return out


def _vue_data_defaults(src: str) -> dict:
    """Vue 的 data() / data: function() 里 return 的初始数据（如 prizeId、ssdm、start）。"""
    out = {}
    for m in re.finditer(r"\bdata\s*:\s*function\s*\([^)]*\)\s*\{|\bdata\s*\(\s*\)\s*\{", src):
        chunk = src[m.end():m.end() + 6000]
        rm = re.search(r"\breturn\s*\{", chunk)
        if not rm or rm.start() > 3000:
            continue
        brace = m.end() + rm.end() - 1
        try:
            obj, _ = _parse_js_object_literal(src, brace)
        except Exception:
            continue
        if isinstance(obj, dict) and obj:
            for k, v in _flatten_js_defaults(obj).items():
                out.setdefault(k, v)
    if not out:
        for m in re.finditer(r"\bdata\s*:\s*\{", src):
            brace = m.end() - 1
            try:
                obj, _ = _parse_js_object_literal(src, brace)
            except Exception:
                continue
            if isinstance(obj, dict) and obj:
                for k, v in _flatten_js_defaults(obj).items():
                    out.setdefault(k, v)
                break
    return out


def _sent_without_params(meta: dict, api_path: str) -> bool:
    """这个接口抓到过、而且每次都没带任何地址参数：没有什么被加密，不能去页面脚本里找参数。

    2026-12-25 jsph：点开的是静态列表页本身，却套上了页面里搜索组件的 keyWord、token。
    """
    seen = [r for r in meta.get("observedRequests") or [] if isinstance(r, dict) and r.get("path") == api_path
            and str(r.get("method") or "").upper() == "GET" and "paramNames" in r]
    return bool(seen) and not any(r["paramNames"] for r in seen)


def _resolve_param_shape(shape, inputs: dict, js_vars: dict, vue_defaults: dict) -> dict:
    """把 JS 参数对象里的 this.xxx / _this.xxx 换成页面初始数据或隐藏 input 的值。"""
    def lookup(raw: str, key: str):
        s = raw.strip()
        while s.startswith("(") and s.endswith(")"):
            s = s[1:-1].strip()
        for pref in ("_this.", "this.", "self.", "that.", "vm.", "_vm."):
            if s.startswith(pref):
                s = s[len(pref):]
                break
        last = s.split(".")[-1]
        for cand in (s, last):
            if cand in vue_defaults:
                return True, vue_defaults[cand]
        for cand in (s, last):
            if cand in js_vars:
                return True, js_vars[cand]
        for cand in (last.lower(), str(key).lower()):
            if cand in inputs:
                return True, inputs[cand]
        if s in ("undefined", "null"):
            return True, ""
        return False, ""

    def walk(obj):
        dst = {}
        for k, v in obj.items():
            if isinstance(v, dict):
                dst[k] = walk(v)
            elif isinstance(v, tuple):
                if v[0] == "lit":
                    dst[k] = v[1]
                elif v[0] == "expr":
                    ok, val = lookup(str(v[1]), str(k))
                    dst[k] = val if ok else ""
                else:
                    dst[k] = ""
            elif isinstance(v, (str, int, float, bool)) or v is None:
                dst[k] = v
            else:
                dst[k] = ""
        return dst

    return walk(shape)


def params_template_from_js(round_dir: Path, meta: dict, api_path: str):
    """GET 接口的 query 被瑞数等加密成动态参数时，从页面脚本的参数对象反推原始字段和默认值。

    例：api.syncAjax('get', '/wap/.../liststuinfo', { params: { prizeId: _this.prizeId, ssdm: _this.ssdm, start: _this.start } })
    初始值取同页面 Vue data() 的 return 对象、JS 变量或隐藏 input。
    """
    if not api_path:
        return None
    inputs = _html_input_defaults(round_dir, meta)
    api_leaf = api_path.rstrip("/").rsplit("/", 1)[-1]
    for _name, txt in _page_script_sources(round_dir, meta):
        if api_path in txt:
            hits = list(re.finditer(re.escape(api_path), txt))
        elif api_leaf and len(api_leaf) >= 3:
            # 2026-12-24 zxgk：页面用 base + '/getPage' 拼接口地址，脚本里只出现最后一段；
            # 匹配引号里的路径片段，避免把 unwrapGetPagePayload 这类同名函数当接口位置。
            leaf_pat = re.compile(r"""(['"`])(?:[^'"`\s]*/)?%s(?:[?#][^'"`\s]*)?\1""" % re.escape(api_leaf))
            hits = list(leaf_pat.finditer(txt))
        else:
            hits = []
        if not hits:
            continue
        js_vars = _js_var_defaults(txt)
        vue_defaults = _vue_data_defaults(txt)
        for m in hits:
            w0 = max(0, m.start() - 400)
            w1 = min(len(txt), m.end() + 3200)
            chunk = txt[w0:w1]
            cands = []
            for pm in re.finditer(r"(?<![\w$])(params|query|data|body)\s*:\s*(?:JSON\.stringify\s*\(\s*)?\{", chunk):
                brace = w0 + pm.end() - 1
                dist = abs(brace - m.end())
                cands.append((0 if pm.group(1) in ("params", "query") else 1, dist, brace))
            for _pref, _dist, brace in sorted(cands):
                try:
                    shape, _ = _parse_js_object_literal(txt, brace)
                except Exception:
                    continue
                if not isinstance(shape, dict) or not shape:
                    continue
                tpl = _resolve_param_shape(shape, inputs, js_vars, vue_defaults)
                if not isinstance(tpl, dict) or not tpl:
                    continue
                if any(v not in ("", None) for v in tpl.values()) or any(
                        str(k).lower() in (PAGE_KEYS | OFFSET_KEYS | SIZE_KEYS | SEARCH_KEYS) for k in tpl):
                    return tpl
    return None


_IMAGE_EXT_RE = re.compile(r"\.(?:jpe?g|png|gif|webp|bmp|svg)(?:[?#]|$)", re.I)
_IMAGE_KEY_RE = re.compile(r"image|img|pic|picture|photo|cover|thumb", re.I)


def _looks_image_url(v) -> bool:
    if not isinstance(v, str):
        return False
    s = v.strip()
    if not s or len(s) > 2000 or s[:1] in "{[<":
        return False
    if s.startswith("data:image/"):
        return True
    if not s.startswith(("http://", "https://", "//", "/")):
        return False
    return bool(_IMAGE_EXT_RE.search(s))


def _has_object_rows(obj) -> bool:
    """响应里有没有对象行列表（如 data/list/rows 里是 dict）。"""
    found = False

    def walk(x, depth=0):
        nonlocal found
        if found or depth > 6:
            return
        if isinstance(x, list):
            if any(isinstance(i, dict) for i in x):
                found = True
                return
            for i in x[:8]:
                walk(i, depth + 1)
        elif isinstance(x, dict):
            for k, v in x.items():
                if str(k).lower() in ("errors", "error"):
                    continue
                walk(v, depth + 1)

    walk(obj)
    return found


def _detect_image_spec(resp_obj) -> dict | None:
    """识别「每页返回名单图片 + ID 列表」的 JSON（如学信网公示名单）。"""
    if not isinstance(resp_obj, dict) or _has_object_rows(resp_obj):
        return None
    images, scalars = [], []

    def walk(obj, prefix, depth):
        if depth > 5 or not isinstance(obj, dict):
            return
        for k, v in obj.items():
            kl = re.sub(r"[^a-z0-9]", "", str(k).lower())
            path = prefix + [k]
            if isinstance(v, str):
                if _looks_image_url(v) and (_IMAGE_KEY_RE.search(kl) or _IMAGE_EXT_RE.search(v)):
                    sc = 10 if kl in ("imageurl", "imgurl", "picurl", "image", "img", "picture", "coverurl") else 5
                    images.append((sc, -depth, path, v))
            elif isinstance(v, list):
                if v and all(isinstance(x, (str, int, float)) and not isinstance(x, bool) for x in v):
                    sc = 10 if kl in ("list", "ids", "idlist", "items", "values", "studentids") else 0
                    if all(str(x).isdigit() for x in v):
                        sc += 2
                    if all(isinstance(x, str) for x in v):
                        sc += 1
                    scalars.append((sc, len(v), -depth, path, list(v), kl))
                elif v and all(isinstance(x, str) and _looks_image_url(x) for x in v) and _IMAGE_KEY_RE.search(kl):
                    images.append((8, -depth, path, list(v)))
            elif isinstance(v, dict):
                walk(v, path, depth + 1)

    walk(resp_obj, [], 0)
    if not images:
        return None
    images.sort(key=lambda it: (it[0], it[1]), reverse=True)
    spec = {"kind": "image", "urlPath": images[0][2]}
    if isinstance(images[0][3], list):
        spec["multiple"] = True
    if scalars:
        scalars.sort(key=lambda it: (it[0], it[1], it[2]), reverse=True)
        sc, ln, _nd, spath, items, kl = scalars[0]
        if sc >= 10 or sc >= 2:
            numeric_ids = all(str(x).isdigit() for x in items)
            field = "id" if (kl in ("list", "ids", "idlist", "studentids") and numeric_ids) else str(spath[-1])
            spec["itemsPath"] = spath
            spec["itemField"] = field
            spec["itemCount"] = len(items)
    return spec


def _find_number_by_keys(obj, keys, depth=0):
    """按 keys 的优先级在嵌套 dict 里找第一个数字（字符串数字也算）。"""
    prio = {k: i for i, k in enumerate(keys)}
    found = []

    def walk(x, d):
        if d > 6 or not isinstance(x, dict):
            return
        for k, v in x.items():
            kl = re.sub(r"[^a-z0-9]", "", str(k).lower())
            if kl in prio:
                num = None
                if isinstance(v, (int, float)) and not isinstance(v, bool):
                    num = int(v)
                elif isinstance(v, str) and re.fullmatch(r"-?\d+", v.strip()):
                    num = int(v.strip())
                if num is not None:
                    found.append((prio[kl], d, num))
            if isinstance(v, dict):
                walk(v, d + 1)

    walk(obj, depth)
    if not found:
        return None
    found.sort()
    return found[0][2]


def _dig_path(obj, path):
    cur = obj
    for k in path or []:
        if isinstance(cur, dict) and k in cur:
            cur = cur[k]
        elif isinstance(cur, list) and isinstance(k, int) and 0 <= k < len(cur):
            cur = cur[k]
        else:
            return None
    return cur


def _detect_form_cipher(body_kind: str, body_template, resp_obj):
    """仅标记不支持的加密表单。即使响应样本丢失，也不能把已知的密文当成普通表单。"""
    if body_kind != "form" or not isinstance(body_template, dict):
        return None
    fields = {str(k).lower(): k for k in body_template}
    for stem in ("cipher", "chipher", "encrypted"):
        if stem + "data" in fields and stem + "key" in fields:
            return {"dataField": fields[stem + "data"], "keyField": fields[stem + "key"]}
    if not isinstance(resp_obj, dict):
        return None

    def _hexval(v):
        return isinstance(v, str) and len(v.strip()) >= 32 and bool(re.fullmatch(r"[0-9a-fA-F]+", v.strip()))
    req_hex = [k for k, v in body_template.items() if _hexval(v)]
    if len(req_hex) < 2:
        return None
    resp_hex = [k for k, v in resp_obj.items() if _hexval(v)]
    common = [k for k in resp_hex if k in body_template]
    if len(common) != 1:
        return None
    data_field = common[0]
    key_field = next((k for k in req_hex if k != data_field), "")
    if not key_field or not re.search(r"chiphe|ciphe|crypt|enc", (str(data_field) + str(key_field)).lower()):
        return None
    return {"dataField": str(data_field), "keyField": str(key_field)}


def _export_defines_signer(round_dir: Path, meta: dict) -> bool:
    """导出件的页面脚本里有没有运行时默认签名要用的 getSign 和 jsonMD5ToStr（药监这类站的 ajax.js）。"""
    texts = [text for _name, text in _page_script_sources(round_dir, meta)]
    return all(
        any(re.search(rf"\bfunction\s+{name}\s*\(|\b{name}\s*[=:]\s*(?:async\s+)?(?:function\b|\()", t) for t in texts)
        for name in ("getSign", "jsonMD5ToStr"))


def _detect_body_sign(round_dir: Path, meta: dict, body_template):
    """请求体里有 sign/signature（及 timestamp）字段时，在页面 JS 里找返回这些字段的签名函数
    （如 function getKeyVal(data){... return {"sign": Encrypt(...), "timestamp": ...};}），
    生成 SIGN_JS 包装函数 + 签名字段列表，采集时每页调用页面函数重新计算，保留 timestamp 数值类型。"""
    if not isinstance(body_template, dict) or not body_template:
        return None
    sign_key = next((str(k) for k in body_template if re.search(r"sign|signature", str(k), re.I)), None)
    if not sign_key:
        return None
    time_key = next((str(k) for k in body_template if re.search(r"timestamp|^time$|^ts$", str(k), re.I)), None)
    want = [sign_key] + ([time_key] if time_key else [])
    best = None
    for _name, txt in _page_script_sources(round_dir, meta):
        if not txt or len(txt) > 3_000_000:
            continue
        low = txt.lower()
        if not any(w.lower() in low for w in want):
            continue
        for fm in re.finditer(r"function\s+([A-Za-z_$][\w$]*)\s*\(([^)]*)\)\s*\{", txt):
            fn = fm.group(1)
            i = fm.end() - 1
            depth, j = 0, i
            end_lim = min(len(txt), i + 30000)
            while j < end_lim:
                ch = txt[j]
                if ch == "{":
                    depth += 1
                elif ch == "}":
                    depth -= 1
                    if depth == 0:
                        break
                j += 1
            body = txt[i:j + 1]
            for rm in re.finditer(r"return\s*\{([^{}]{0,1200})\}", body, re.S):
                inner = rm.group(1)
                keys = {km.group(1).lower() for km in re.finditer(r"""["']?([A-Za-z_$][\w$]*)["']?\s*:""", inner)}
                if not all(w.lower() in keys for w in want):
                    continue
                score = 0
                if re.search(r"json\.stringify|object\.keys|\.sort\s*\(", body, re.I):
                    score += 3
                if re.search(r"encrypt|cryptojs|aes|md5|sha|hmac", body, re.I):
                    score += 2
                if re.search(r"encrypt|cryptojs|aes|md5|sha|hmac", txt, re.I):
                    score += 1
                if fn.lower() in ("sign", "getsign", "getkeyval", "makesign", "signature"):
                    score += 2
                if re.search(r"timestamp", body, re.I):
                    score += 1
                if not best or score > best[0]:
                    best = (score, fn)
    if not best:
        return None
    fn = best[1]
    return {
        "fields": want, "fn": fn,
        "js": "function(url, path, params, time, secret) { return (typeof %s === 'function') ? %s(params) : null; }" % (fn, fn),
    }


_ENCRYPTED_FORM_MESSAGE = (
    "检测到表单加密接口，但导出件/页面脚本里找不到加解密配置（encryptData/decryptData 与 SM2/SM4 脚本），无法生成。"
)


class UnsupportedFormError(ValueError):
    """检测到表单加密但缺少必要的页面加解密脚本配置。"""


def _meta_script_urls(meta: dict) -> list:
    """从导出元数据收集所有页面脚本 URL（保留带 ?v= 版本参数的完整地址，按 scheme+host+path 去重）。"""
    urls, index = [], {}

    def add(u):
        if not isinstance(u, str):
            return
        u = u.strip()
        if not u.startswith(("http://", "https://")):
            return
        sp = urlsplit(u)
        key = (sp.scheme, sp.netloc, sp.path)
        if key in index:
            if len(u) > len(urls[index[key]]):
                urls[index[key]] = u
            return
        index[key] = len(urls)
        urls.append(u)

    for part in ("stage2", "stage1"):
        st = meta.get(part) if isinstance(meta.get(part), dict) else {}
        for key in ("scripts", "dropped"):
            for x in (st.get(key) or []):
                if isinstance(x, dict):
                    add(x.get("url"))
                elif isinstance(x, str):
                    add(x)
    page_scheme = "https" if str(meta.get("url") or "").startswith("https://") else "http"
    for r in (meta.get("observedRequests") or []):
        if not isinstance(r, dict):
            continue
        host = str(r.get("host") or "")
        path = str(r.get("path") or "")
        if host and path:
            scheme = "http" if host.endswith(":80") else page_scheme
            add(f"{scheme}://{host}{path}")
    return urls


def _base_ajax_defaults_from_js(round_dir: Path, meta: dict, extra_sources=None) -> dict:
    """从页面 JS 的公共 ajax 封装里找默认请求数据对象（如 var r={responseFormat:"JSON",...};
    后续 extend(data, r) 合并进请求 data）。解析出字面量和能从脚本常量表找到的成员表达式值。"""
    sources = list(_page_script_sources(round_dir, meta))
    for name, txt in (extra_sources or []):
        if isinstance(txt, str) and txt:
            sources.append((str(name or "remote.js"), txt))
    best = (0, {})
    for _name, txt in sources:
        if not txt or len(txt) > 3_000_000:
            continue
        for m in re.finditer(r"\b(?:var|let|const)\s+([A-Za-z_$][\w$]*)\s*=\s*\{", txt):
            var = m.group(1)
            brace = m.end() - 1
            try:
                obj, end = _parse_js_object_literal(txt, brace)
            except Exception:
                continue
            if not isinstance(obj, dict) or len(obj) < 3:
                continue
            tail = txt[end:end + 8000]
            if not re.search(r"extend\s*\([^;)]{0,300}\bdata\b[^;)]{0,120},\s*" + re.escape(var) + r"\s*\)", tail):
                continue
            if not all(isinstance(v, tuple) and v and v[0] in ("lit", "expr") for v in obj.values()):
                continue
            resolved, lit_count = {}, 0
            for k, v in obj.items():
                if v[0] == "lit":
                    resolved[str(k)] = v[1]
                    lit_count += 1
                    continue
                expr = str(v[1] or "")
                prop = re.split(r"[.\[\]]+", expr)[-1] if expr else ""
                if not prop:
                    continue
                pm = re.search(r"(?<![\w$])" + re.escape(prop) + r"\s*:\s*['\"]([^'\"]*)['\"]", txt)
                if not pm:
                    pm = re.search(r"(?<![\w$])" + re.escape(prop) + r"\s*=\s*['\"]([^'\"]*)['\"]", txt)
                if pm:
                    resolved[str(k)] = pm.group(1)
            nonempty = sum(1 for v in resolved.values() if isinstance(v, str) and v)
            score = len(resolved) * 2 + nonempty * 3
            if lit_count >= 1 and nonempty >= 1 and len(resolved) >= 3 and score > best[0]:
                best = (score, resolved)
    return best[1] if best else {}


def _fetch_form_cipher_assets(round_dir: Path, info: dict):
    """表单加密接口：生成时现场取页面加解密脚本与接口所在业务脚本（只在遇到加密表单时联网）。
    返回 (extra_sources, cipher_cfg)；cipher_cfg 包含 dataField/keyField/pub/sm2Url/sm4Url/page 配置。"""
    import ssl as _ssl
    import requests as _requests
    meta = info.get("meta") if isinstance(info.get("meta"), dict) else {}
    fc = info.get("formCipher") if isinstance(info.get("formCipher"), dict) else {}
    df = str(fc.get("dataField") or "")
    kf = str(fc.get("keyField") or "")
    if not df or not kf:
        return [], None
    urls = _meta_script_urls(meta)
    api_path = str(info.get("apiPath") or "")
    api_tail = api_path.rsplit("/", 1)[-1]
    stem = api_tail.rsplit(".", 1)[0]
    words = [w.lower() for w in re.findall(r"[A-Z]?[a-z]+|\d+", stem) if len(w) >= 2]
    crypto_re = re.compile(r"(?:^|[/_.-])(sm2|sm3|sm4|smutils|smcrypto|encrypt|decrypt|cipher)(?:$|[/_.?&-])", re.I)
    crypto_cands = []
    body_scored = []
    for u in urls:
        sp = urlsplit(u)
        path = sp.path or ""
        if not path.lower().endswith((".js", ".mjs")):
            continue
        base = path.rsplit("/", 1)[-1].lower()
        if crypto_re.search(path):
            crypto_cands.append(u)
        sc = sum(1 for w in words if w in base)
        if api_tail and api_tail.lower() in u.lower():
            sc += 5
        if sc > 0:
            body_scored.append((sc, u))
    body_scored.sort(key=lambda x: -x[0])
    top_sc = body_scored[0][0] if body_scored else 0
    if top_sc >= 2:
        body_pick = [u for sc, u in body_scored if sc >= max(2, top_sc * 0.6)][:3]
    else:
        body_pick = [u for _sc, u in body_scored[:3]]
    cands = []
    for u in crypto_cands[:8] + body_pick:
        if u not in cands:
            cands.append(u)
    if not cands:
        return [], None
    ua = str(info.get("userAgent") or "") or "Mozilla/5.0"
    page_url = str(info.get("pageUrl") or meta.get("url") or "")
    sess = _requests.Session()
    sess.trust_env = False
    sess.verify = True
    try:
        ctx = _ssl.create_default_context()
        ctx.check_hostname = True
        ctx.verify_mode = _ssl.CERT_REQUIRED
        if hasattr(_ssl, "OP_LEGACY_SERVER_CONNECT"):
            ctx.options |= _ssl.OP_LEGACY_SERVER_CONNECT

        class _CompatAdapter(_requests.adapters.HTTPAdapter):
            def init_poolmanager(self, *a, **kw):
                kw["ssl_context"] = ctx
                return super().init_poolmanager(*a, **kw)

            def proxy_manager_for(self, proxy, **kw):
                kw["ssl_context"] = ctx
                return super().proxy_manager_for(proxy, **kw)

        sess.mount("https://", _CompatAdapter())
    except Exception:
        pass
    fetched = []
    try:
        for u in cands:
            try:
                r = sess.get(u, headers={"User-Agent": ua, "Accept": "*/*", "Referer": page_url}, timeout=15)
                if r.status_code != 200 or len(r.content) > 5 * 1024 * 1024:
                    continue
                fetched.append((u, r.text))
            except Exception:
                continue
    finally:
        try:
            sess.close()
        except Exception:
            pass
    if not fetched:
        return [], None
    # 找出定义 encryptData/decryptData 的脚本：选函数体里出现密文字段/密钥字段的外层包装函数
    def _pick_cipher_fns(txt):
        fns = []
        for fm in re.finditer(r"function\s+([A-Za-z_$][\w$]*)\s*\([^)]*\)\s*\{", txt):
            i = fm.end() - 1
            depth = 0
            j = i
            while j < len(txt):
                ch = txt[j]
                if ch == "{":
                    depth += 1
                elif ch == "}":
                    depth -= 1
                    if depth == 0:
                        break
                j += 1
            body = txt[i:j + 1]
            fns.append((fm.group(1), body))
        ein = [n for n, b in fns if "encrypt" in n.lower() and df in b and kf in b]
        din = [n for n, b in fns if "decrypt" in n.lower() and df in b]
        if not ein:
            ein = [n for n, _b in fns if "encrypt" in n.lower()]
        if not din:
            din = [n for n, _b in fns if "decrypt" in n.lower()]
        e = next((n for n in ein if n.lower() in ("encryptdata", "encrypt")), ein[0] if ein else "")
        d = next((n for n in din if n.lower() in ("decryptdata", "decrypt")), din[0] if din else "")
        return e, d

    enc_script_url, enc_text, enc_fn, dec_fn = "", "", "", ""
    for u, txt in fetched:
        e, d = _pick_cipher_fns(txt)
        if e and d:
            enc_script_url, enc_text = u, txt
            enc_fn, dec_fn = e, d
            break
    if not enc_text:
        # 本地导出的 JS 里可能已经有加解密脚本；找出对应 URL（若有）
        for jp in sorted(Path(round_dir).glob("*.js")):
            try:
                txt = _read_text_if_exists(jp)
            except Exception:
                continue
            e, d = _pick_cipher_fns(txt)
            if e and d:
                enc_fn, dec_fn, enc_text = e, d, txt
                st2 = meta.get("stage2") if isinstance(meta.get("stage2"), dict) else {}
                for x in (st2.get("scripts") or []) + (st2.get("dropped") or []) + (meta.get("observedRequests") or []):
                    if isinstance(x, dict):
                        fn = str(x.get("file") or "")
                        u = str(x.get("url") or "")
                        if fn == jp.name and u.startswith(("http://", "https://")):
                            enc_script_url = u
                            break
                        if not u and str(x.get("path") or "").endswith("/" + jp.name):
                            host = str(x.get("host") or "")
                            if host:
                                enc_script_url = f"{page_url.split('://')[0]}://{host}{x.get('path')}"
                                break
                if enc_script_url:
                    break
    if not enc_fn or not dec_fn:
        return fetched, None

    def _pick_sm(n):
        for u in urls:
            base = (urlsplit(u).path or "").rsplit("/", 1)[-1].lower()
            if re.search(r"(?:^|[._-])" + n + r"(?:[._-]|$)", base):
                return u
        return ""

    sm2_url, sm4_url = _pick_sm("sm2"), _pick_sm("sm4")
    pub = ""
    for _u, txt in fetched:
        m = re.search(r"(?:remoteConfigSignature|pub(?:lic)?[_A-Za-z]*key|pubkey|publicKey)\s*=\s*['\"]([0-9a-fA-F]{60,140})['\"]", txt, re.I)
        if m:
            pub = m.group(1)
            break
    scripts = []
    for u in (sm2_url, sm4_url, enc_script_url):
        if u and u not in scripts:
            scripts.append(u)
    if not scripts:
        return fetched, None
    cfg = {
        "dataField": df, "keyField": kf, "pub": pub,
        "sm4Url": sm4_url, "sm2Url": sm2_url,
        "page": {
            "scripts": scripts, "encryptFn": enc_fn, "decryptFn": dec_fn,
            "dataField": df, "keyField": kf,
        },
    }
    return fetched, cfg


def _project_safety_error(code_dir: Path) -> str:
    """只读检查旧版生成模板；在导入、自检和启动代码之前调用。"""
    try:
        SettingsSnapshot.load(Path(code_dir) / 'config.json')
    except ProjectError as exc:
        return str(exc)
    common = Path(code_dir) / "common.py"
    try:
        source = common.read_bytes()
    except FileNotFoundError:
        return ""  # 单文件项目没有公共模块
    except OSError:
        return "无法读取项目的 common.py，已停止运行。请检查文件权限。"
    # _CompatSSLAdapter 是 2026-12-22 之前的旧模板名；新模板用 _LegacyServerConnectAdapter
    # （严格校验证书 + 只允许旧服务器初始握手）。不安全的证书关闭标志仍然拦截。
    if (b"_CompatSSLAdapter" in source or b"_CIPHER_STATE" in source or b"CERT_NONE" in source
            or b"check_hostname = False" in source or re.search(rb"verify\s*=\s*False", source)):
        return "该项目使用旧版 TLS 或远程脚本模板，已停止运行。请使用更新后的生成器重新生成。"
    return ""


def _tls_policy_error(text: str) -> bool:
    return any(x in text.upper() for x in ("UNSAFE_LEGACY_RENEGOTIATION_DISABLED", "CERTIFICATE_VERIFY_FAILED", "TLS_POLICY_BLOCKED"))


def _cookie_names(has_ruishu, meta, secret):
    """种子 cookie 名和瑞数的 O/P/enable 配对名。"""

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
    return enable_name, o_name, p_name


def _pick_interface(known, meta, round_dir, secret, url):
    """要采集哪个接口：地址、方法、字段名、匹配串、来源。"""
    # 请求线索：observedRequests（两段导出的索引）优先，老导出回落 KNOWN_SITES
    observed = [r for r in (meta.get("observedRequests") or []) if isinstance(r, dict)]
    # 本站的排前面：瑞数只改发给本站的请求，别的网站的（统计之类）不是业务接口
    page_host = urlsplit(url).netloc
    observed.sort(key=lambda r: (r.get("host") or page_host) != page_host)
    # 保护脚本给每个请求加的参数（导出件里有名字）：发请求时它自己会加，不算接口的字段
    added = {str(x) for x in (meta.get("addedParams") or [])}
    # 2026-12-23 www.acftu.org：动态参数加在页面地址本身（?JBO7hFaq=<长串>），导出件没有 XHR 可对照时
    # addedParams 里没有它；值像动态 token 的地址参数同样不算业务字段，生成挑战/页面地址时要去掉。
    from urllib.parse import parse_qsl as _parse_qsl
    for _k, _v in _parse_qsl(urlsplit(url).query, keep_blank_values=True):
        if looks_dynamic_token(_v):
            added.add(_k)
    api_path, body_fields, api_match, api_host = "", [], "", page_host
    http_method = "POST"
    api_origin = ""  # clicked / observed / post / known / observed_get / page_url / form
    # 2026-12-17：导出时点开的是哪个接口，就用哪个。没记的（老导出，或者点开的是页面那一行）：内置表里写了的接口这次看到了，就用它
    # （华能电商首页先发 saveClickCount，按下面「第一个带正文的 POST」会认错）
    clicked = meta.get("clickedRequest")
    chosen = clicked if isinstance(clicked, dict) and clicked.get("path") else None
    if chosen is not None:
        api_origin = "clicked"
    # 2026-12-24 zxgk：点开的是页面文档（如 secondPage.html?system=..&page=2），但同站 XHR 样例已经返回
    # 带总数/列表的 JSON，说明页面只是壳、真正数据在 XHR 里；优先采用该 XHR，避免把静态页面当数据接口。
    if chosen is not None and str(chosen.get("type") or "").lower() == "document":
        _raw_samples = [x for x in (secret.get("observedSamples") or []) if isinstance(x, dict)]
        _best_xhr = None
        for _xs in _raw_samples:
            _xspath = str(_xs.get("path") or "")
            if not _xspath or _xspath == str(chosen.get("path") or ""):
                continue
            _xsmethod = str(_xs.get("method") or "GET").upper()
            _xrct = str(_xs.get("responseContentType") or "").lower()
            _xrtext = _xs.get("response")
            if "json" not in _xrct and not str(_xrtext or "").lstrip().startswith(("{", "[")):
                continue
            try:
                _xsobj = json.loads(_xrtext)
            except Exception:
                continue
            if not _has_object_rows(_xsobj):
                continue
            _xsreq = next((r for r in observed
                           if (r.get("path") or "") == _xspath
                           and str(r.get("method") or "").upper() == _xsmethod
                           and str(r.get("type") or "").lower() in ("xhr", "fetch")), None)
            if _xsreq is None:
                continue
            _xkeys = set()

            def _collect_sample_keys(x, _d=0):
                if _d > 5 or not isinstance(x, dict):
                    return
                for _k, _v in x.items():
                    _xkeys.add(re.sub(r"[^a-z0-9]", "", str(_k).lower()))
                    if isinstance(_v, dict):
                        _collect_sample_keys(_v, _d + 1)

            _collect_sample_keys(_xsobj)
            _xsc = 0.0
            _xsc += sum(2.0 for _k in _xkeys if _k in (
                "total", "totalcount", "totalsize", "totalrecords", "totalrecord",
                "recordcount", "totalnum", "rowcount", "itemcount"))
            _xsc += sum(1.5 for _k in _xkeys if _k in (
                "pagesize", "pagecount", "totalpages", "totalpage", "currentpage",
                "pagination", "paging", "page", "pagenum", "limit"))
            if _xkeys & {"result", "list", "rows", "records", "items"}:
                _xsc += 1.0
            if _xsmethod == "GET":
                _xsc += 0.2
            # 至少要像分页数据接口（有总数或分页字段），避免切到无关的侧栏 JSON 列表
            if _xsc >= 3.0 and (_best_xhr is None or _xsc > _best_xhr[0]):
                _best_xhr = (_xsc, _xsreq)
        if _best_xhr is not None:
            chosen = _best_xhr[1]
            api_origin = "observed_json"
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
        pq = query_fields(strip_dynamic_url_params(url, added).query, added)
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
    page_url = strip_dynamic_url_params(url, added)
    _pu = urlsplit(url)
    _non_get_paths = set()
    if api_path and http_method != "GET":
        _non_get_paths.add(api_path.rstrip("/"))
    for _r in observed:
        if str(_r.get("method") or "").upper() != "GET" and _r.get("path"):
            _non_get_paths.add(str(_r["path"]).split("?")[0].rstrip("/"))
    if _non_get_paths and _pu.path.rstrip("/") in _non_get_paths:
        page_url = f"{_pu.scheme}://{_pu.netloc}/"
    return (added, api_host, api_match, api_origin, api_path, body_fields, chosen, clicked, form_api, http_method,
            observed, page_url)


def _page_sign_mode(api_path, chosen, has_ruishu, http_method, meta, observed, round_dir):
    """接口带不带 sign 头、页面里有没有现成的签名函数。"""
    # 2026-12-18：接口带 sign 头（页面 ajax.js 用 MD5+secret 自己算的，如药监）→ 需要走 SIGN_MODE
    sign_mode = False
    hdr_src = chosen if isinstance(chosen, dict) and chosen.get("headerNames") else None
    if hdr_src is None:
        hdr_src = next((r for r in observed
                        if (r.get("path") or "") == api_path and (r.get("method") or "").upper() == http_method), None)
    if hdr_src:
        hnames = {str(h).lower() for h in (hdr_src.get("headerNames") or [])}
        sign_mode = bool(hnames & {"sign", "signature", "x-sign"})
    # 有 sign 头不等于页面有现成的签名函数：两个函数都在导出件里，采集时才算得出来
    signer_found = sign_mode and has_ruishu and _export_defines_signer(round_dir, meta)
    return sign_mode, signer_found


def _pick_samples(api_path, http_method, secret):
    """做模板的样例，以及同一接口用来对比的第二条。"""
    # ── 从 observedSamples 拿请求体模板、Content-Type、响应样例（reproContract 4）──
    samples = [x for x in (secret.get("observedSamples") or []) if isinstance(x, dict)]
    sample = None
    for x in samples:
        if (x.get("path") or "") == api_path and (x.get("method") or "").upper() == http_method:
            sample = x
            break
    if sample is None:
        sample = next((x for x in samples if (x.get("path") or "") == api_path), None)
    # 版本 5 起同一接口可以有两条：用点开的那条做模板，另一条拿来对比出分页字段和每次在变的请求头
    pair = None
    if sample is not None:
        same = [x for x in samples if (x.get("path") or "") == (sample.get("path") or "")
                and (x.get("method") or "").upper() == (sample.get("method") or "").upper()]
        sample = next((x for x in same if x.get("opened")), sample)
        pair = next((x for x in same if x is not sample), None)
    return pair, sample, samples


def _exported_analysis(api_path, http_method, sample, secret):
    """导出件带的分析结果；核对通过的解密函数先用上，后面认分页和总数要看明文。"""
    # 导出件带的分析结果（约定见 docs/插件对接需求.md）。解密函数先用上：下面认分页、总数要看明文响应
    analysis = secret.get("analysis") if isinstance(secret.get("analysis"), dict) else {}

    def _analysis_for_api(kind):
        items = analysis.get(kind) if isinstance(analysis.get(kind), list) else []
        here, elsewhere = [], []
        for entry in items:
            endpoint = entry.get("endpoint") if isinstance(entry, dict) else None
            if not isinstance(endpoint, dict):
                continue
            if str(endpoint.get("method") or "").upper() == http_method and endpoint.get("path") == api_path:
                here.append(entry)
            else:
                elsewhere.append(f"{endpoint.get('method')} {endpoint.get('path')}")
        return here, elsewhere

    export_decrypts, decrypt_problems = [], []
    for entry in _analysis_for_api("decrypts")[0]:
        reason = decrypt_check(entry)
        if reason:
            decrypt_problems.append(reason)
        else:
            export_decrypts.append(entry)
    if export_decrypts and sample and isinstance(sample.get("response"), str):
        try:
            sample = {**sample, "response": decrypt_apply(export_decrypts, http_method, api_path, sample["response"])}
        except Exception as exc:  # 函数来自导出件
            decrypt_problems.append(f"解不开样例响应：{str(exc)[:120]}")
            export_decrypts = []
    return _analysis_for_api, decrypt_problems, export_decrypts, sample


def _request_template(added, api_path, body_fields, chosen, extra_sources, form_api, http_method, meta, observed,
                      page_url, round_dir, sample, url, why):
    """请求体格式和请求参数模板。"""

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

    def _note(source):
        if body_template is not None:
            why.setdefault("请求参数", source)

    raw_body = sample.get("body") if sample else None
    if isinstance(raw_body, str) and raw_body.strip():
        txt = raw_body.strip()
        try:
            obj = json.loads(txt)
            if isinstance(obj, (dict, list)):
                body_template = obj
        except Exception:
            if body_kind == "form":
                body_template = {k: v for k, v in parse_qsl(txt, keep_blank_values=True)}
    _note("导出的请求样例")

    # GET 接口的参数在地址里：样例的 query 是地址「?」后面的原文，瑞数加的那个导出时已经去掉（2026-12-17 以前的导出没有这一项）
    # 2026-12-19：有的站保护脚本把业务参数整个加密成一个长动态参数（如 creditchina 的 rcwCQitg），样例里只剩这一串：
    # 先去掉这种动态参数；模板空了就从页面脚本的参数对象还原（瑞数加密 query），再退到页面地址上的查询参数（搜索条件在地址里的站）。
    params_from = ""
    if body_template is None and http_method == "GET" and sample and isinstance(sample.get("query"), str):
        qf = query_fields(sample["query"], added)
        qf = {k: v for k, v in qf.items() if not looks_dynamic_token(v)}
        body_template = qf or None
        _note("导出的请求样例")
    if body_template is None and http_method == "GET" and api_path and not _sent_without_params(meta, api_path):
        js_params = params_template_from_js(round_dir, meta, api_path)
        if isinstance(js_params, dict) and js_params:
            body_template = js_params
            params_from = "js"
            _note("页面脚本里的参数（推测）")
    if body_template is None and http_method == "GET" and url:
        pq = query_fields(urlsplit(page_url).query, added)
        pq = {k: v for k, v in pq.items() if not looks_dynamic_token(v)}
        if pq:
            body_template = pq
            _note("页面地址上的参数")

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
                htext = _read_text_if_exists(hp)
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
        _note("页面隐藏字段（推测）")

    # 2026-12-23：没样例时先找页面 JS 里的请求参数对象（如 var param_77162 = {col:1,...}），键要覆盖 bodyNames；
    # 找不到再用页面表单（避免把无关搜索表单的 5 个字段当成接口模板）。
    if body_template is None and body_fields and api_path:
        js_param_tpl = _inline_js_param_template(round_dir, meta, body_fields)
        if isinstance(js_param_tpl, dict) and js_param_tpl:
            body_template = js_param_tpl
            _note("页面脚本里的参数对象（推测）")
    # 没有样例、页面里也没有同名 hidden JSON → 用页面表单（action 对得上 / 字段重叠）组请求体
    if body_template is None and body_fields and api_path:
        form_tpl = form_template_from_html(round_dir, meta, api_path, body_fields)
        if form_tpl:
            body_template = form_tpl
            _note("页面表单（推测）")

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
            _note("从页面脚本反推（推测）")

    resp_obj = None
    if sample and isinstance(sample.get("response"), str):
        try:
            resp_obj = json.loads(sample["response"])
        except Exception:
            resp_obj = None

    # 表单加密接口（如 psbc）：样例里的密文字段不是业务字段；明文请求模板从页面业务 JS 还原，
    # 公共 ajax 默认字段从页面公共 JS 的默认数据对象补全。
    form_cipher = _detect_form_cipher(body_kind, body_template, resp_obj)
    if not form_cipher and body_fields:
        form_cipher = _detect_form_cipher(body_kind, {k: None for k in body_fields if isinstance(k, str)}, None)
    if form_cipher:
        body_template, body_fields, resp_obj = None, [], None
        why.pop("请求参数", None)
        if api_path:
            js_tpl = body_template_from_js(round_dir, meta, api_path, extra_sources=extra_sources)
            if isinstance(js_tpl, dict) and js_tpl:
                base_tpl = _base_ajax_defaults_from_js(round_dir, meta, extra_sources)
                merged = dict(base_tpl) if isinstance(base_tpl, dict) else {}
                merged.update(js_tpl)
                body_template = merged
                body_fields = list(merged.keys())
                _note("页面脚本里还原的明文请求（推测）")

    # 2026-12-24 zxgk：GET 参数模板从页面脚本还原时（base + '/getPage' 的 data:{system,page}），
    # 变量初始值可能只是空或 0 占位；页面地址上的同名非动态参数才是当前真实值（system=zxzx&page=2），
    # 用它补全模板，既能带对固定筛选条件，也能让页码按 1 起而非误判成 0 起。
    if http_method == "GET" and isinstance(body_template, dict) and body_template and page_url:
        try:
            _url_q = query_fields(urlsplit(page_url).query, added)
        except Exception:
            _url_q = {}
        for _qk, _qv in _url_q.items():
            if _qk in body_template and not looks_dynamic_token(str(_qv)):
                body_template[_qk] = _qv
    return (body_fields, body_kind, body_template, ct, form_cipher, params_from, request_wrapped, resp_obj,
            response_wrapped, wrapped_xhr)


def _paging_from_template(added, body_template, http_method, pair, sample, why):
    """在请求模板里认页码、每页条数、搜索词；两条样例对比的结果优先。"""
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
    cursor_page = []  # [(路径, 名字)]：请求模板里像游标/翻页 token 的字符串字段（nextCursor/scrollId/searchAfter 等）
    page_cands = []  # [(优先级, 路径, mode, zeroBased, 额外字段)]：多个同名 page 字段时选更具体的
    size_cands = []  # [(优先级, 路径, 名字)]

    def _find_paging(obj, prefix):
        if isinstance(obj, dict):
            _keys_lower = {str(k).lower() for k in obj.keys()}
            _is_graphql = ("query" in _keys_lower and ("variables" in _keys_lower or "operationname" in _keys_lower))
            _is_rpc = ("jsonrpc" in _keys_lower) or ({"method", "params", "id"}.issubset(_keys_lower))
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
                if num:
                    if kl in PAGE_KEYS:
                        # 2026-12-24 欧冶宝华：同时有顶层 page 和嵌套 searchRequestVo.pageNum 时，
                        # 带 num/no/index 的字段或嵌套请求对象里的分页字段更具体，优先于泛化的 page。
                        _psc = (2 if kl != "page" else 1) + (1 if prefix else 0)
                        page_cands.append((_psc, prefix + [k], "index", vnum == 0, {}))
                    elif kl in OFFSET_KEYS:
                        page_cands.append((2 + (1 if prefix else 0), prefix + [k], "offset", True, {}))
                    elif kl in OFFSET_BASE1_KEYS:
                        page_cands.append((2 + (1 if prefix else 0), prefix + [k], "offset", True, {"offsetBase": 1}))
                    elif kl in AMBIG_PAGE_KEYS and not ambig_page:
                        ambig_page.append((prefix + [k], vnum))
                    elif "page" in kl and not re.search(r"size|limit|count|total|rows|perpage|length|sum|pages", kl):
                        # 2026-12-20：找不到标准分页字段时的兜底——名字里带 page 的数字字段（排除 pageSize/totalPage/pageCount 等）
                        fuzzy_page.append((prefix + [k], vnum, kl))
                    if kl in SIZE_KEYS:
                        _ssc = (2 if kl in ("pagesize", "perpage", "rowsperpage") else 1) + (1 if prefix else 0)
                        size_cands.append((_ssc, prefix + [k], kl))
                if paging["search"] is None and kl in SEARCH_KEYS and not isinstance(v, (dict, list)):
                    _skip_search = False
                    if not prefix and _is_graphql and kl in ("query", "operationname", "variables"):
                        _skip_search = True
                    if not prefix and _is_rpc and kl in ("jsonrpc", "method", "params", "id"):
                        _skip_search = True
                    if kl == "query" and isinstance(v, str) and (
                            "{" in v or v.lstrip().startswith(("query ", "mutation ", "subscription "))):
                        _skip_search = True
                    if not _skip_search:
                        paging["search"] = prefix + [k]
                if isinstance(v, str) and kl.replace("_", "") in CURSOR_KEYS:
                    cursor_page.append((prefix + [k], kl.replace("_", "")))
                if isinstance(v, dict):
                    _find_paging(v, prefix + [k])
                elif isinstance(v, list):
                    for _i, _item in enumerate(v):
                        if isinstance(_item, dict):
                            _find_paging(_item, prefix + [k, _i])

    if isinstance(body_template, dict):
        _find_paging(body_template, [])
    elif isinstance(body_template, list):
        for _i, _item in enumerate(body_template):
            if isinstance(_item, dict):
                _find_paging(_item, [_i])
    if page_cands:
        _pbest = max(range(len(page_cands)), key=lambda i: (page_cands[i][0], -i))
        _psc, _ppath, _pmode, _pzero, _pextra = page_cands[_pbest]
        paging["page"] = _ppath
        paging["mode"] = _pmode
        paging["zeroBased"] = _pzero
        paging.update(_pextra)
        why["分页"] = "请求里的字段名"
    if size_cands:
        _pprefix = (paging.get("page") or [])[:-1]
        _spool = [it for it in size_cands if _pprefix and it[1][:-1] == _pprefix] or size_cands
        _sbest = max(range(len(_spool)), key=lambda i: (_spool[i][0], -i))
        paging["size"] = _spool[_sbest][1]

    # 两条样例对比出来的分页字段是实证，盖过按名字猜的。采集器只改 GET 的地址参数或其他方法的请求体，只比这一部分
    pair_paging = None
    if pair is not None and (body_template is None or isinstance(body_template, dict)):
        _part = "query" if http_method == "GET" else "body"
        _found = _diff_paging(_sample_request(sample, _part, added), _sample_request(pair, _part, added))
        if _found:
            _path, _va, _vb, _mode = _found
            _tpl = {} if body_template is None else body_template
            if _set_default_path(_tpl, list(_path), _va if _va is not None else _vb):
                body_template = _tpl
                _values = [v for v in (_va, _vb) if v is not None]
                if paging["page"] != list(_path):
                    paging.pop("offsetBase", None)
                paging["page"] = list(_path)
                paging["mode"] = _mode
                # 只有一次带页码、且值是 1：不带的那次是第 1 页，页码从 0 起
                paging["zeroBased"] = _mode == "offset" or min(_values) == 0 or _values == [1]
                if str(_path[-1]).lower() in OFFSET_BASE1_KEYS:
                    paging["offsetBase"] = 1
                why["分页"] = "两条样例对比"
                pair_paging = {"path": list(_path), "values": [_va, _vb]}
    return ambig_page, body_template, cursor_page, fuzzy_page, json_fields, paging, pair_paging


def _paging_elsewhere(ambig_page, api_path, body_template, cursor_page, form_cipher, fuzzy_page, http_method, meta,
                      observed, paging, params_from, resp_obj, round_dir, why):
    """请求模板里认不出时，从响应回显、页面地址、页面表单、游标里找分页。"""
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
                    why["分页"] = "响应里回显的页码"
                    break
        if paging["size"] is None and isinstance(body_template, dict):
            for k in ("limit", "pageSize", "size"):
                if isinstance(resp_obj.get(k), (int, float)) and not isinstance(resp_obj.get(k), bool):
                    body_template.setdefault(k, resp_obj[k])
                    paging["size"] = [k]
                    break

    # 2026-12-24 cnipa：POST 搜索请求体本身不带页码，但响应在嵌套对象里回显了分页信息
    # （如 t.pagination = {page:1, limit:10, totalCount:...}）；递归找「页码键 + 每页条数键」同处一个
    # 对象的回显，按响应字段名补进请求模板对应容器（pagination/pageInfo 等）顶层或顶层字段。
    if paging["page"] is None and isinstance(resp_obj, dict) and isinstance(body_template, dict):
        def _echo_num(v):
            if isinstance(v, bool) or v is None:
                return None
            if isinstance(v, (int, float)):
                return int(v)
            if isinstance(v, str) and re.fullmatch(r"-?\d+", v.strip()):
                return int(v.strip())
            return None

        _pe_cands = []
        _page_name_rank = {k: i for i, k in enumerate(
            ("page", "pagenum", "pageno", "pagenumber", "currentpage", "currpage", "pageindex", "pageidx"))}
        _size_name_rank = {k: i for i, k in enumerate(
            ("limit", "pagesize", "perpage", "rowsperpage", "size", "rows"))}

        def _walk_pagination_echo(x, prefix, depth):
            if depth > 5 or not isinstance(x, dict):
                return
            _ph, _oh, _sh = [], [], []
            for _k, _v in x.items():
                _kn = re.sub(r"[^a-z0-9]", "", str(_k).lower())
                _n = _echo_num(_v)
                if _n is None:
                    continue
                if _kn in PAGE_KEYS:
                    _ph.append((_k, _kn, _n))
                elif _kn in OFFSET_KEYS:
                    _oh.append((_k, _kn, _n))
                elif _kn in OFFSET_BASE1_KEYS:
                    _oh.append((_k, _kn, _n))
                if _kn in SIZE_KEYS:
                    _sh.append((_k, _kn, _n))
            if _sh and (_ph or _oh):
                _ctx = ""
                if prefix:
                    _ctx = re.sub(r"[^a-z0-9]", "", str(prefix[-1]).lower())
                _sc = 0.0
                if any(tok in _ctx for tok in ("pagination", "paging", "pageinfo", "page")):
                    _sc += 8.0
                if _ph:
                    _sc += 4.0
                    _sc += 1.0 if any(it[1] in _page_name_rank for it in _ph) else 0.0
                elif _oh:
                    _sc += 2.0
                _sc -= depth * 0.25
                _best_page = sorted(_ph, key=lambda it: (_page_name_rank.get(it[1], 9), -it[2]))[0] if _ph else None
                _best_off = sorted(_oh, key=lambda it: (0 if it[1] in OFFSET_BASE1_KEYS else 1, -it[2]))[0] if _oh else None
                _best_size = sorted(_sh, key=lambda it: (_size_name_rank.get(it[1], 9), -it[2]))[0]
                _pe_cands.append((_sc, prefix, _best_page, _best_off, _best_size))
            for _k, _v in x.items():
                if isinstance(_v, dict):
                    _walk_pagination_echo(_v, prefix + [_k], depth + 1)

        _walk_pagination_echo(resp_obj, [], 0)
        if _pe_cands:
            _pe_cands.sort(key=lambda it: -it[0])
            _wsc, _wprefix, _wpage, _woff, _wsize = _pe_cands[0]
            _wctx_key = ""
            if _wprefix:
                _ctx_last = str(_wprefix[-1])
                _ctx_norm = re.sub(r"[^a-z0-9]", "", _ctx_last.lower())
                if any(tok in _ctx_norm for tok in ("pagination", "paging", "pageinfo")) or _ctx_norm == "page":
                    _wctx_key = _ctx_last
            _wtgt = body_template
            _wbase = []
            if _wctx_key and isinstance(body_template.get(_wctx_key), dict):
                _wtgt = body_template[_wctx_key]
                _wbase = [_wctx_key]
            elif _wctx_key and _wctx_key not in body_template:
                _wtgt = {}
                body_template[_wctx_key] = _wtgt
                _wbase = [_wctx_key]
            if _wpage:
                _wpk, _wpnorm, _wpv = _wpage
                _wmode, _wzero, _wextra = "index", (_wpv == 0), {}
            else:
                _wpk, _wpnorm, _wpv = _woff
                _wmode = "offset"
                if _wpnorm in OFFSET_BASE1_KEYS:
                    _wzero, _wextra = True, {"offsetBase": 1}
                else:
                    _wzero, _wextra = (_wpv == 0), {}
            _wsk, _wsnorm, _wsv = _wsize
            if _wsv > 0:
                _wtgt.setdefault(_wpk, _wpv)
                _wtgt.setdefault(_wsk, _wsv)
                paging["page"] = _wbase + [_wpk]
                paging["mode"] = _wmode
                paging["zeroBased"] = _wzero
                paging.update(_wextra)
                paging["size"] = _wbase + [_wsk]
                why["分页"] = "响应里回显的分页信息"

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
                why["分页"] = "响应里回显的页码"
        if paging["size"] is None and paging["page"] and params_from != "js":
            js_blob = ""
            try:
                js_blob = _round_js_blob(round_dir, 400000)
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
    if paging["page"] is None and not form_cipher:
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
            why["分页"] = "页面里的翻页表单"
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
        why["分页"] = "名字里带 page 的字段（推测）"
    # 2026-12-20：没有页码字段、但请求模板里有 nextCursor/scrollId/pageToken/searchAfter 这类游标字段时，
    # 走游标翻页：每页把响应里的下一页游标填回该字段（响应里没游标或 hasNext=false 时停）。
    if paging["page"] is None and cursor_page:
        _cur_order = {"nextcursor": 0, "scrollid": 1, "pagetoken": 2, "searchafter": 3,
                      "nexttoken": 4, "continuationtoken": 5, "nextmark": 6, "marker": 7, "cursor": 8}
        cursor_page.sort(key=lambda it: _cur_order.get(str(it[1]).replace("_", ""), 9))
        paging["cursor"] = cursor_page[0][0]
        paging["mode"] = "cursor"
        why["分页"] = "请求里的游标字段"
    # 2026-12-19：请求体里没有明确页码字段、只有 index 这类模糊名字时（如 ecp.sgcc.com.cn 的
    # {"index":2,"size":20}，响应里 rownum 从 21 开始说明 index 是 1 起的页码），没有其它页码线索才用它；
    # 像 creditchina 同时有 index 和 page 时，明确的 page 优先，不会被 index 抢走。
    if paging["page"] is None and not paging.get("cursor") and ambig_page:
        _path, _val = ambig_page[0]
        paging["page"] = _path
        paging["mode"] = "index"
        paging["zeroBased"] = (_val == 0)
        why["分页"] = "index 这类含义不明的字段名（推测）"
    return body_template


def _finish_template(body_fields, body_template, meta, paging, resp_obj, round_dir):
    """收尾：字段名、请求体签名、图片型响应、每页条数推断。"""
    if body_template is None:
        body_template = {}
    if isinstance(body_template, dict) and body_template:
        body_fields = list(body_template.keys())
    body_sign = _detect_body_sign(round_dir, meta, body_template) if isinstance(body_template, dict) and body_template else None

    # 2026-12-22：图片型 JSON（每页返回名单图片 + 字符串 ID 列表，如学信网公示名单）
    image_spec = _detect_image_spec(resp_obj) if isinstance(resp_obj, dict) else None
    image_total = image_item_count = 0
    if isinstance(resp_obj, dict):
        image_total = _find_number_by_keys(resp_obj, ("totalcount", "total", "totalrecords", "recordcount", "totalnum", "sumcount")) or 0
        if image_spec:
            image_item_count = int(image_spec.get("itemCount") or 0)
    else:
        image_spec = None

    # 2026-12-22：模板里没有 pageSize 字段时，从响应推断每页条数（size/pageSize/pageCount 等），
    # 供 offset 分页计算 start、以及 totalCount → 最大页数。只在本站模板缺 size 字段时启用，避免改动已有站点默认值。
    page_size_inferred = 0
    if isinstance(body_template, dict) and paging.get("page") and not paging.get("size") and isinstance(resp_obj, dict):
        ps = _find_number_by_keys(resp_obj, ("pagesize", "perpage", "rowsperpage", "size", "limit"))
        if ps and ps > 0:
            page_size_inferred = ps
        elif paging.get("mode") == "offset":
            cur = _dig_path(body_template, paging.get("page"))
            nxt = _find_number_by_keys(resp_obj, ("startofnextpage", "startofnext"))
            if isinstance(cur, (int, float)) and isinstance(nxt, (int, float)) and nxt > cur:
                page_size_inferred = int(nxt - cur)
        if not page_size_inferred and image_item_count:
            page_size_inferred = image_item_count
    return body_fields, body_sign, body_template, image_item_count, image_spec, image_total, page_size_inferred


def _html_list(api_path, body_template, chosen, form_cipher, http_method, meta, page_size_inferred, page_url,
               paging, round_dir, sample, url, why):
    """接口返回的是网页时：路径翻页、列表结构、XML 记录集。"""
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
                first_page_html = _read_text_if_exists(_hp)
            except Exception:
                first_page_html = ""
            if first_page_html:
                break
    resp_is_html = False
    if api_path:
        if isinstance(chosen, dict) and str(chosen.get("type") or "").lower() == "document":
            resp_is_html = True
        if not form_cipher and isinstance(sample, dict) and "html" in str(sample.get("responseContentType") or "").lower():
            resp_is_html = True
        if not resp_is_html and not sample and http_method == "GET" and \
                (urlsplit(url).path or "").rstrip("/") == api_path.rstrip("/"):
            # 页面即接口：没有 JSON 样例，数据请求就是当前页面 URL 的 GET 请求
            resp_is_html = True
    # 2026-12-24 www.chengdu.gov.cn：页码在 URL 路径里（column-index-2.shtml?page=2），
    # 只在 query 里替换 page 会反复拿到同一页；从当前页码和路径里同名数字推出路径模板。
    if (resp_is_html and http_method == "GET" and isinstance(body_template, dict)
            and paging.get("page") and not paging.get("cursor") and paging.get("mode") == "index"
            and not paging.get("viaForm") and api_path):
        _path_page = _dig_path(body_template, paging.get("page"))
        if isinstance(_path_page, bool):
            _path_page = None
        elif isinstance(_path_page, (int, float)):
            _path_page = int(_path_page)
        elif isinstance(_path_page, str) and _path_page.strip().lstrip("-").isdigit():
            _path_page = int(_path_page.strip())
        else:
            _path_page = None
        if _path_page is not None and paging.get("zeroBased"):
            _path_page += 1
        if _path_page is not None and _path_page > 0:
            _path_hits = list(re.finditer(r"(?<![0-9])" + str(_path_page) + r"(?![0-9])", api_path))
            if _path_hits:
                _path_hit = _path_hits[-1]
                paging["urlPathTemplate"] = (api_path[:_path_hit.start()] + "{page}"
                                             + api_path[_path_hit.end():])
                why["分页"] = "地址路径和参数里的页码（推测）"

    html_spec, html_total, html_pages = None, None, 0
    if resp_is_html and first_page_html:
        try:
            html_spec = infer_html_list_spec(first_page_html)
        except Exception:
            html_spec = None
        try:
            html_total = html_total_count(first_page_html)
        except Exception:
            html_total = None
        try:
            html_pages = html_pagination_pages(first_page_html, page_url)
        except Exception:
            html_pages = 0

    # 2026-12-23：XML 记录集响应（如兰州 TRS jpage dataproxy.jsp）：页面内联 text/xml dataStore 里有初始记录，
    # 用 record 里的 HTML 推断 HTML_SPEC；翻页参数在 URL query（startrecord/endrecord/perpage）。
    xml_rec = _detect_xml_recordset(first_page_html, sample)
    if xml_rec:
        html_spec = xml_rec["spec"]
        if xml_rec.get("total") is not None:
            html_total = xml_rec["total"]
        html_pages = xml_rec.get("pages") or 0
        _rr = _detect_record_range_params(round_dir, meta, first_page_html, api_path)
        if _rr:
            paging["page"] = None
            paging["size"] = None
            paging["mode"] = "record_range"
            why["分页"] = "XML 记录集页面的翻页参数"
            paging["zeroBased"] = False
            paging["recordRange"] = {"start": _rr["names"][0], "end": _rr["names"][1], "per": _rr["names"][2]}
            paging["perPage"] = _rr["perPage"]
            if _rr.get("groupSize"):
                paging["groupSize"] = _rr["groupSize"]
            _xr_total = xml_rec.get("total") if xml_rec.get("total") is not None else (_rr.get("totalRecord") or None)
            if _xr_total is not None:
                html_total = _xr_total
                paging["totalRecord"] = _xr_total
                _xr_pages = xml_rec.get("pages") or 0
                if not _xr_pages and _rr["perPage"]:
                    _xr_pages = (int(_xr_total) + _rr["perPage"] - 1) // _rr["perPage"]
                if _xr_pages:
                    html_pages = _xr_pages
                    paging["totalPages"] = _xr_pages
            elif xml_rec.get("pages"):
                html_pages = xml_rec["pages"]
                paging["totalPages"] = xml_rec["pages"]
            page_size_inferred = _rr["perPage"]
    return html_pages, html_spec, html_total, page_size_inferred


def _captured_headers(meta, secret, signer_found):
    """导出时实际带的请求头里，哪些采集时要带上。"""
    # 2026-12-20：插件导出的「点开请求的实际请求头值」（round.secret.json 的 clickedRequestHeaders，仅 secret 文件）：
    # 用于登录态/鉴权接口（Authorization、EncryptAesKey、language、自定义签名头等）；生成时写进
    # 运行代码/登录凭据.json（不进代码和 config.json），采集时读出来带上（Cookie 拆开并进 session）。也可手改那个文件补值。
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
    # 保护脚本给每个请求现加的动态参数（round.json 的 addedParams）同名头也是现场现算的；
    # 导出里记下的旧值不能在采集时静态覆盖新值（瑞数等页面会 400），交给 iv8/页面脚本重新生成。
    _added_dynamic = {str(x).strip().lower() for x in (meta.get("addedParams") or []) if str(x).strip()}
    for _nm, _val in _hdr_pairs:
        _nl = _nm.strip().lower()
        if not _nl or _nl.startswith(":") or _nl.startswith("sec-"):
            continue
        if _nl in _added_dynamic:
            continue
        # 2026-12-24 药监：sign/timestamp 由页面脚本现场计算，导出里的旧值不能带上覆盖新签名。
        # 只有导出件里确实有那两个签名函数才丢（zfcg.jxf 有 sign 头但页面没有它们，丢了就一个签名都发不出去）。
        if signer_found and _nl in {"sign", "signature", "x-sign", "timestamp"}:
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
    return extra_cookies, extra_headers


def _request_signing(_analysis_for_api, added, body_kind, body_sign, body_template, clicked, extra_headers,
                     http_method, pair, sample, signer_found):
    """导出件带的签名函数；认不出算法、只能带旧值的请求头。"""
    # 导出件带的签名函数：接口对得上、自带对照全部算对才用
    export_signers, signer_problems, api_query = [], [], ""
    here_signers, other_signers = _analysis_for_api("signers")
    for entry in here_signers:
        reason = signer_check(entry)
        if not reason and http_method != "GET" and entry.get("body") and entry["body"] != body_kind:
            reason = f"它按 {entry['body']} 请求体签名，接口是 {body_kind}"
        if reason:
            signer_problems.append(reason)
        else:
            export_signers.append(entry)
    signed_fields = [f for s in export_signers for f in s["fields"]]
    signed_headers = {str(f["name"]).lower() for f in signed_fields if f["at"] == "header"}
    heuristic_sign_js = (body_sign or {}).get("js") or ""
    if export_signers:
        body_sign = None  # 按页面猜的请求体签名让位给核对过的
        extra_headers = {k: v for k, v in extra_headers.items() if k.lower() not in signed_headers}
        signed_params = {f["name"] for f in signed_fields if f["at"] != "header"}
        sample_query = str((sample or {}).get("query") or "")
        if http_method == "GET" and isinstance(body_template, dict):
            # 很长的签名值会被当成动态参数滤掉：按样例里原来的位置把键放回去，采集时填现算的值
            order = list(query_fields(sample_query, added))
            missing = (signed_params & set(order)) - set(body_template)
            if missing:
                keys = [k for k in order if k in body_template or k in missing]
                keys += [k for k in body_template if k not in order]
                body_template = {k: body_template.get(k, "") for k in keys}
        elif http_method != "GET" and sample_query:
            api_query = urlencode([(k, v) for k, v in parse_qsl(sample_query, keep_blank_values=True)
                                   if k not in added and k not in signed_params and not looks_dynamic_token(v)])
    # 认不出算法的签名类请求头只能带导出那一刻的旧值（整组带上，别一半丢一半留），预判里要说清楚
    changed_headers, fixed_headers = set(), set()
    if pair is not None:
        _h1, _h2 = _header_values(sample), _header_values(pair)
        for _n in _h1.keys() & _h2.keys():
            (changed_headers if _h1[_n] != _h2[_n] else fixed_headers).add(_n)
    stale_sign_headers = []
    if not signer_found:
        _signish = [k for k in extra_headers if re.search(r"sign|nsssjss", k, re.I)]
        if changed_headers or fixed_headers:
            # 有两次请求的头可比：看实际在不在变，两次一样的不算过期值
            stale_sign_headers = [k for k in extra_headers if k.lower() in changed_headers
                                  or (k in _signish and k.lower() not in fixed_headers)]
        elif _signish:
            stale_sign_headers = _signish + [k for k in extra_headers if k.lower() in ("time", "timestamp", "nonce")]
    clicked_hdr_names = []
    if isinstance(clicked, dict):
        clicked_hdr_names = [str(x) for x in (clicked.get("headerNames") or [])]
    _covered_hdrs = {k.lower() for k in extra_headers} | signed_headers
    missing_auth_headers = [h for h in clicked_hdr_names
                            if re.search(r"authorization|auth-|token|encryptaeskey", h, re.I) and h.lower() not in _covered_hdrs]
    return (api_query, body_sign, body_template, changed_headers, export_signers, extra_headers, heuristic_sign_js,
            missing_auth_headers, other_signers, signed_fields, signer_problems, stale_sign_headers)


def _detect_captcha(api_host, api_path, round_dir, url):
    """页面脚本里有没有图形验证码接口。"""
    # 2026-12-19：页面脚本里认出图形验证码接口（verify/getVerify + verify/checkVerify + verifyInput 之类）。
    # 生成的项目碰到接口要求验证码时用 ddddocr 自动识别提交；其它站点认不出就留空，不影响原流程。
    captcha = {}
    try:
        js_all = _round_js_blob(round_dir)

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
                        scan_blob += "\n" + _read_text_if_exists(hp)[:400000]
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
    return captcha


# 接口是怎么定下来的（analyze_round 里的 api_origin）；带“推测”的，预判会提醒核对
INTERFACE_EVIDENCE = {
    "clicked": "导出时点开的请求",
    "observed_json": "点开的是网页本身，改用同一页面返回数据的请求（推测）",
    "observed": "内置站点表指定的请求",
    "known": "内置站点表",
    "post": "抓到的第一个带正文的 POST（推测）",
    "observed_get": "按分页参数从抓到的请求里挑的（推测）",
    "page_url": "页面地址本身（推测）",
    "form": "页面里的表单（推测）",
}


def analyze_round(round_dir: Path, extra_sources=None) -> dict:
    """读导出的这一轮，抽出生成采集器需要的全部信息。
    extra_sources 仅由 generate 在表单加密接口现场取到页面脚本后传入，用于还原明文请求模板和公共默认字段。"""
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
    why = {}  # 各步骤记下凭什么这么判断，预判里列出来
    enable_name, o_name, p_name = _cookie_names(has_ruishu, meta, secret)
    (added, api_host, api_match, api_origin, api_path, body_fields, chosen, clicked, form_api, http_method,
     observed, page_url) = _pick_interface(known, meta, round_dir, secret, url)
    sign_mode, signer_found = _page_sign_mode(api_path, chosen, has_ruishu, http_method, meta, observed, round_dir)
    pair, sample, samples = _pick_samples(api_path, http_method, secret)
    (_analysis_for_api, decrypt_problems, export_decrypts, sample) = _exported_analysis(
        api_path, http_method, sample, secret)
    (body_fields, body_kind, body_template, ct, form_cipher, params_from, request_wrapped, resp_obj,
     response_wrapped, wrapped_xhr) = _request_template(
        added, api_path, body_fields, chosen, extra_sources, form_api, http_method, meta, observed, page_url,
        round_dir, sample, url, why)
    (ambig_page, body_template, cursor_page, fuzzy_page, json_fields, paging, pair_paging) = _paging_from_template(
        added, body_template, http_method, pair, sample, why)
    body_template = _paging_elsewhere(ambig_page, api_path, body_template, cursor_page, form_cipher, fuzzy_page,
                                      http_method, meta, observed, paging, params_from, resp_obj, round_dir, why)
    (body_fields, body_sign, body_template, image_item_count, image_spec, image_total, page_size_inferred) = _finish_template(
        body_fields, body_template, meta, paging, resp_obj, round_dir)
    (html_pages, html_spec, html_total, page_size_inferred) = _html_list(
        api_path, body_template, chosen, form_cipher, http_method, meta, page_size_inferred, page_url, paging,
        round_dir, sample, url, why)
    extra_cookies, extra_headers = _captured_headers(meta, secret, signer_found)
    (api_query, body_sign, body_template, changed_headers, export_signers, extra_headers, heuristic_sign_js,
     missing_auth_headers, other_signers, signed_fields, signer_problems, stale_sign_headers) = _request_signing(
        _analysis_for_api, added, body_kind, body_sign, body_template, clicked, extra_headers, http_method, pair,
        sample, signer_found)
    captcha = _detect_captcha(api_host, api_path, round_dir, url)
    # 第 1/2 段脚本文件的真实名字（给 源码文件/ 用）
    files = sorted(p.name for p in round_dir.iterdir() if p.is_file())
    scripts = [n for n in files if re.match(r"^\d{3}_.*\.m?js$", n, re.I)]
    if api_origin in INTERFACE_EVIDENCE:
        why["接口"] = INTERFACE_EVIDENCE[api_origin]
    if not body_template:
        why.pop("请求参数", None)
    if not (paging.get("page") or paging.get("cursor") or paging.get("mode") == "record_range"):
        why.pop("分页", None)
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
        "apiUrl": (f"{urlsplit(url).scheme}://{api_host}{api_path}" + (f"?{api_query}" if api_query else "")
                   if api_path else ""),
        "bodyFields": body_fields,
        "httpMethod": http_method,
        "signMode": sign_mode,
        "contentType": ct,
        "bodyKind": body_kind,
        "bodyTemplate": body_template,
        "paramsFrom": params_from,
        "jsonFields": json_fields,
        "paging": paging,
        "pageSize": page_size_inferred or 0,
        "imageSpec": image_spec or None,
        "imageTotal": image_total or 0,
        "imageItemCount": image_item_count or 0,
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
        "formCipher": form_cipher,
        "bodySign": body_sign,
        "signBodyFields": (body_sign or {}).get("fields") or [],
        "signJs": (body_sign or {}).get("js") or "",
        "wrappedRequest": bool(request_wrapped),
        "wrappedResponse": bool(response_wrapped),
        "apiFrom": api_origin,
        "evidence": {k: why[k] for k in ("接口", "请求参数", "分页") if k in why},
        "htmlSpec": html_spec,
        "htmlTotal": html_total,
        "htmlPages": html_pages,
        "extraHeaders": extra_headers,
        "extraCookies": extra_cookies,
        "signerFound": signer_found,
        "staleSignHeaders": stale_sign_headers,
        "changedHeaders": [k for k in extra_headers if k.lower() in changed_headers],
        "pairPaging": pair_paging,
        "exportSigners": [{k: s[k] for k in ("endpoint", "fields", "js", "body") if s.get(k)} for s in export_signers],
        "signerTests": sum(len(s["tests"]) for s in export_signers),
        "signerUnsure": [str(x) for s in export_signers for x in (s.get("unsure") or [])],
        "signerProblems": signer_problems,
        "exportDecrypts": [{k: d[k] for k in ("endpoint", "input", "js") if d.get(k)} for d in export_decrypts],
        "decryptProblems": decrypt_problems,
        "otherSigners": other_signers,
        "signCoveredByExport": any(str(f["name"]).lower() in ("sign", "signature", "x-sign") for f in signed_fields),
        "heuristicSignJs": heuristic_sign_js,
        "contract": int(meta["reproContract"]) if str(meta.get("reproContract") or "").isdigit() else 0,
        "missingAuthHeaders": missing_auth_headers,
        "challengeKind": challenge["kind"],
        "hasJiasule": challenge["hasJiasule"],
        "hasRuishu": challenge["hasRuishu"],
    }


# ───────────────────────── 模板（在 templates.py） ─────────────────────────
from templates import COMMON_T, COLLECT_T, RUN_CMD_T, RUN_CMD_EXE_T
def q(s: str) -> str:
    return json.dumps(s, ensure_ascii=False)


def preflight_lines(info: dict) -> list[str]:
    """根据导出件的离线分析结果给出生成前预判（只读导出件，不发网络请求）。"""
    out = []
    if (info.get("contract") or 0) > SUPPORTED_CONTRACT:
        out.append(f"预判：导出件版本是 {info['contract']}，比生成器支持的 {SUPPORTED_CONTRACT} 新，"
                   "新增的内容可能认不出；请更新生成器。")
    if info.get("formCipher"):
        fc = info.get("formCipher") or {}
        if fc.get("page"):
            out.append(f"预判：表单加密接口（{fc.get('dataField')}/{fc.get('keyField')}），已找到页面加解密脚本，"
                       f"采集时用页面 {fc.get('page', {}).get('encryptFn', 'encryptData')}/{fc.get('page', {}).get('decryptFn', 'decryptData')} 加解密请求和响应。")
        else:
            out.append(f"预判：检测到表单加密接口（{fc.get('dataField')}/{fc.get('keyField')}），"
                       "生成时会联网获取页面业务脚本与 SM2/SM4 加解密脚本，还原明文请求模板。")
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
        if method == "GET" and not fields and not info.get("htmlSpec"):
            out.append("预判：GET 接口没有可用参数模板，可能需要重新导出带 query 的样例。")
        if info.get("paramsFrom") == "js" and fields:
            shown = "、".join(str(x) for x in fields[:8]) + ("…" if len(fields) > 8 else "")
            out.append(f"预判：接口参数在抓包里被加密，已从页面脚本还原请求参数（{shown}）。")
    if paging.get("mode") == "record_range":
        _rr = paging.get("recordRange") or {}
        desc = (f"预判：响应是 XML 记录集（record 里是 HTML 列表），翻页走 URL 参数 "
                f"{_rr.get('start')}/{_rr.get('end')}/{_rr.get('per')}，每页 {paging.get('perPage')} 条")
        if paging.get("totalRecord"):
            desc += f"，共 {paging.get('totalRecord')} 条 / {paging.get('totalPages') or '?'} 页"
        out.append(desc + "。")
    elif paging.get("viaForm"):
        act = paging.get("action") or ""
        p1 = paging.get("pageAction") or ""
        if p1 and p1.rstrip("/") != act.rstrip("/"):
            out.append(f"预判：识别到表单翻页（第 1 页提交 {p1}，翻页走 {act}），自检最多核对 2 页。")
        else:
            out.append(f"预判：识别到表单翻页（{act}），自检最多核对 2 页。" if act else "预判：识别到表单翻页，自检最多核对 2 页。")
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
    elif paging.get("cursor"):
        def _path_txt2(p):
            return ".".join(str(x) for x in p) if isinstance(p, (list, tuple)) else str(p)
        out.append(f"预判：识别到游标翻页（请求字段 {_path_txt2(paging.get('cursor'))}），采集时把响应里的下一页游标填回该字段。")
    else:
        if info.get("htmlSpec"):
            if (info.get("htmlPages") or 0) or info.get("htmlTotal"):
                out.append("预判：分页在页面链接里（没有接口分页字段），采集时按页面上的首页/下一页链接翻页（导出时停在中间页会先回到第 1 页）。")
            else:
                out.append("预判：没识别出接口分页字段（PAGING.page 为空）；静态 HTML 列表页会按页面上的首页/下一页链接翻页（停在中间页会先回到第 1 页），找不到链接时只抓导出时那一页。")
        else:
            out.append("预判：没识别出分页字段（PAGING.page 为空），可能只能抓到第 1 页，需要手改 BODY_TEMPLATE/PAGING。")
    if info.get("imageSpec"):
        spec = info.get("imageSpec") or {}
        item_field = str(spec.get("itemField") or "ID")
        item_disp = "ID" if item_field.lower() == "id" else item_field
        txt = "预判：响应是图片型数据（每页返回名单图片"
        if spec.get("itemsPath"):
            txt += f"，并带 {info.get('imageItemCount') or spec.get('itemCount') or 0} 个 {item_disp}"
        txt += "）；采集时会下载图片到 响应数据/images/，并在 result.json 记录图片路径、URL"
        if spec.get("itemsPath"):
            txt += f" 和每页 {item_disp} 记录"
        out.append(txt + "。")
        total = info.get("imageTotal") or 0
        if total:
            sz = _template_page_size(info) or 0
            if sz:
                out.append(f"预判：响应里识别到总条数 {total}（每页 {sz} 条 → 最大页数 {(int(total) + sz - 1) // sz}）。")
            else:
                out.append(f"预判：响应里识别到总条数 {total}。")
    if info.get("apiFrom") == "observed_get":
        out.append(f"预判：没有点开的接口，按导出件里观察到的页面请求认出数据接口（GET {info.get('apiPath', '')}）。")
    if info.get("htmlSpec"):
        spec = info.get("htmlSpec") or {}
        names = ["title", "url"] + [k for k in ("date", "source", "category", "summary")
                                    if spec.get("label" if k == "category" else k)]
        if (info.get("paging") or {}).get("mode") == "record_range":
            out.append("预判：XML 记录集 record 内的 HTML 列表已识别（每条提取 " + "、".join(names) + "），解析结果写入 result.json。")
        else:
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
        try:
            _html_pages = int(info.get("htmlPages") or 0)
        except Exception:
            _html_pages = 0
        if _html_pages:
            out.append(f"预判：页面分页控件显示最大页数 {_html_pages}。")
    if info.get("extraHeaders"):
        _eh_names = "、".join(list((info.get("extraHeaders") or {}).keys())[:8])
        out.append(f"预判：已从导出件读取 {len(info['extraHeaders'])} 个请求头值（{_eh_names}），采集时会带上。")
    if info.get("missingAuthHeaders"):
        _miss = "、".join((info.get("missingAuthHeaders") or [])[:6])
        out.append(f"预判：接口请求头里有登录/鉴权字段（{_miss}），但导出件没有它们的值；采集会缺少登录态（401/跳登录）。"
                   f"可让插件导出请求头值（round.secret.json 的 clickedRequestHeaders），或手填到生成项目的 运行代码/{CREDENTIALS_NAME}。")
    if info.get("exportSigners"):
        _names = "、".join(str(f["name"]) for s in info["exportSigners"] for f in s["fields"])
        out.append(f"预判：导出件带签名函数（{_names}），自带的 {info.get('signerTests')} 组对照全部算对，采集时每次现算。")
        if info.get("signerUnsure"):
            out.append("预判：插件对这个签名函数有保留：" + "；".join(info["signerUnsure"][:4]) + "。")
    if info.get("signerProblems"):
        out.append(f"预判：导出件带的签名函数没通过核对（{info['signerProblems'][0]}），没有使用。")
    if info.get("otherSigners") and not info.get("exportSigners") and not info.get("signerProblems"):
        out.append("预判：导出件里的签名函数是别的接口的（" + "、".join(info["otherSigners"][:3])
                   + "），没有用在要采集的接口上。")
    if info.get("exportDecrypts"):
        out.append("预判：导出件带解密函数，自带对照全部解对，响应会先解密再解析。")
    if info.get("decryptProblems"):
        out.append(f"预判：导出件带的解密函数没通过核对（{info['decryptProblems'][0]}），没有使用。")
    if info.get("signMode") and not info.get("signCoveredByExport"):
        if info.get("signerFound"):
            out.append("预判：接口要页面签名（getSign/jsonMD5ToStr），采集器会自动调用页面函数算签名。")
        elif not info.get("staleSignHeaders"):
            out.append("预判：接口要 sign 请求头，但导出件里认不出算法、也没有它的值，接口很可能请求失败。"
                       "可在 运行代码/config.json 的 sign 段补 js 或 algo。")
    if info.get("pairPaging"):
        _pp = info["pairPaging"]
        _field = ".".join(str(x) for x in _pp["path"])
        _seen = "、".join("没带" if v is None else str(v) for v in _pp["values"])
        out.append(f"预判：对比两条样例确认分页字段是 {_field}（两次请求分别是 {_seen}）。")
    if info.get("staleSignHeaders"):
        _names = "、".join(info["staleSignHeaders"][:6])
        _what = ("这些请求头每次请求都在变" if set(info["staleSignHeaders"]) <= set(info.get("changedHeaders") or [])
                 else "接口带签名类请求头")
        out.append(f"预判：{_what}（{_names}），导出件里认不出算法，采集时只能带导出那一刻的旧值，"
                   "服务器要是核对时效或请求内容（比如翻到别的页），请求会失败。"
                   "导出前在插件面板里点开这些字段、认出算法就能带出；也可以在 运行代码/config.json 的 sign 段补 js 或 algo。")
        _computed = [str(f["name"]) for s in info.get("exportSigners") or [] for f in s["fields"]
                     if f["at"] == "header"]
        if _computed:
            out.append(f"预判：{'、'.join(_computed)} 由签名函数现算，{_names} 还是旧值，两边可能对不上；"
                       "服务器要是核对它们是否配套，请求会直接失败。")
    _bs = info.get("bodySign")
    if isinstance(_bs, dict) and _bs.get("fn"):
        out.append(f"预判：请求体里有签名字段（{'、'.join(_bs.get('fields') or [])}），"
                   f"采集时会调用页面函数 {_bs.get('fn')} 为每次请求重新计算签名/时间戳。")
    if info.get("captcha"):
        out.append("预判：识别到图形验证码接口，采集时会尝试多算法识别投票校验。")
    if not info.get("hasSamples"):
        out.append("预判：没有 observedSamples 请求/响应样例，模板和分页主要靠页面/表单推断，可能不准。")
    evidence = info.get("evidence") or {}
    if evidence:
        line = "预判：判断依据 —— " + "；".join(f"{k}：{v}" for k, v in evidence.items()) + "。"
        if any("推测" in v for v in evidence.values()):
            line += ("带“推测”的和网页对不上时：参数、分页在 运行代码/config.json 里改（重新生成会按导出件覆盖）；"
                     "接口不对要在插件里点开正确的请求重新导出。")
        out.append(line)
    return out


def _template_page_size(info: dict) -> int:
    """样例请求体里的每页条数（PAGING.size 路径 或顶层 limit/pageSize/size）；拿不到返回 0。"""
    tpl = info.get("bodyTemplate") or {}
    path = (info.get("paging") or {}).get("size")

    def dig(obj, keys):
        cur = obj
        for k in keys or []:
            if isinstance(cur, dict):
                if k not in cur:
                    return None
                cur = cur[k]
            elif isinstance(cur, list) and isinstance(k, int) and 0 <= k < len(cur):
                cur = cur[k]
            else:
                return None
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
    v = _num(info.get("pageSize"))
    if v and v > 0:
        return v
    return 0


def set_project_end_page(project_dir: Path, end_page: int) -> bool:
    """同步结束页到脚本默认值和 config.json；写失败返回 False（不吞异常、不假装成功）。"""
    return set_project_pages(project_dir, None, end_page)


def set_project_pages(project_dir: Path, start_page: int | None, end_page: int) -> bool:
    """同步起始页/结束页到 翻页获取数据.py 与 config.json；任一写入失败返回 False。"""
    code_dir = Path(project_dir) / "运行代码"
    p = code_dir / "翻页获取数据.py"
    try:
        settings = SettingsSnapshot.load(code_dir / 'config.json')
        changes = {}
        updates = {'endPage': int(end_page)}
        if start_page is not None:
            updates['startPage'] = int(start_page)
        _start = int(updates.get('startPage', settings.values.get('startPage') or 1))
        _end = int(end_page)
        _needed = _end - _start + 1 if _end >= _start else 0
        try:
            _old_max = int(settings.values.get('maxPages') or 200)
        except (TypeError, ValueError):
            _old_max = 0
        if _needed > 0 and _old_max < _needed:
            updates['maxPages'] = _needed
        if p.is_file():
            t = p.read_text(encoding="utf-8")
            t2 = t
            if start_page is not None:
                t2 = re.sub(r"(?m)^START_PAGE = .*$", f"START_PAGE = {int(start_page)}", t2, count=1)
            t2 = re.sub(r"(?m)^END_PAGE = .*$",
                        f"END_PAGE = {int(end_page)}  # 0 = 自动抓完全部页；默认填最大页数，可手改",
                        t2, count=1)
            if 'maxPages' in updates:
                t2 = re.sub(r"(?m)^MAX_PAGES = .*$",
                            f"MAX_PAGES = {int(updates['maxPages'])}  # 自动模式安全上限（防止接口异常时无限翻页）",
                            t2, count=1)
            if t2 != t:
                changes[p] = t2
        settings.save(updates if settings.original is not None else None, changes, writer=_write_text_atomic)
        return True
    except (ProjectError, OSError, TypeError, ValueError):
        return False


CREDENTIALS_NAME = "登录凭据.json"
ANALYSIS_NAME = "导出分析.json"   # 导出件带的签名、解密函数（生成时已用自带对照核对过）


def _read_credentials(path: Path) -> dict | None:
    """项目里已有的 登录凭据.json；没有返回 None。读不懂就报错，别把手改过的内容覆盖掉。"""
    if not path.is_file():
        return None
    try:
        data = json.loads(path.read_text(encoding="utf-8-sig"))
        return {"site": str(data.get("site") or ""),
                "extraHeaders": dict(data.get("extraHeaders") or {}),
                "extraCookies": dict(data.get("extraCookies") or {})}
    except (OSError, ValueError, TypeError, AttributeError):
        raise ProjectError(f"{path.name} 读不懂（不是合法 JSON），请修好或删掉后再生成。") from None


def _split_credentials(info: dict, existing_cfg: dict, old: dict | None) -> tuple[dict, dict, dict]:
    """登录请求头和 Cookie 只进 登录凭据.json；config.json 里的同名两项留给用户手填。
    返回（凭据文件内容, config.extraHeaders, config.extraCookies）。"""
    site = urlsplit(urljoin(info.get("pageUrl") or "", info.get("apiUrl") or "")).hostname or ""
    headers = dict(info.get("extraHeaders") or {})
    cookies = dict(info.get("extraCookies") or {})
    cfg_headers = dict(existing_cfg.get("extraHeaders") or {})
    cfg_cookies = dict(existing_cfg.get("extraCookies") or {})
    if old is None:
        # 旧版生成的项目把值写在 config.json 里：整体搬进凭据文件
        old = {"extraHeaders": cfg_headers, "extraCookies": cfg_cookies}
        cfg_headers, cfg_cookies = {}, {}
    elif old["site"] and old["site"] != site:
        old, cfg_headers, cfg_cookies = {}, {}, {}   # 同一个输出目录换了站点，旧站的登录信息不带过去
    credentials = {
        "说明": "导出时点开的请求带的请求头和 Cookie（含登录信息）。分享项目前删掉这个文件。",
        "site": site,
        "extraHeaders": headers or old.get("extraHeaders") or {},
        "extraCookies": cookies or old.get("extraCookies") or {},
    }
    fresh = {str(k).lower() for k in headers}
    return (credentials,
            {k: v for k, v in cfg_headers.items() if k.lower() not in fresh},
            {k: v for k, v in cfg_cookies.items() if k not in cookies})


def run_cmd_text() -> str:
    """一键运行.cmd：记下生成时用的解释器（打包版记 exe 本身），不写死某台机器的路径。"""
    exe = Path(sys.executable)
    if getattr(sys, "frozen", False):
        return RUN_CMD_EXE_T.substitute(APP=str(exe).replace("%", "%%"))
    if exe.name.lower() == "pythonw.exe":
        exe = exe.with_name("python.exe")   # 界面常用 pythonw 启动；批处理里要看得到输出
    return RUN_CMD_T.substitute(PYTHON=str(exe).replace("%", "%%"))


def generate(round_dir: Path, out_dir: Path, *, start_page=1, end_page=0, page_size=None, info=None) -> dict:
    settings = SettingsSnapshot.load(Path(out_dir) / '运行代码' / 'config.json')
    info = info if info is not None else analyze_round(round_dir)
    _fc_raw = info.get("formCipher") if isinstance(info.get("formCipher"), dict) else None
    if _fc_raw is None and _detect_form_cipher(info.get("bodyKind"), info.get("bodyTemplate"), None):
        _fc_raw = _detect_form_cipher(info.get("bodyKind"), info.get("bodyTemplate"), None)
    if _fc_raw and not _fc_raw.get("page"):
        # 表单加密接口：生成时现场取页面业务脚本/加解密脚本，还原明文模板 + FORM_CIPHER 配置
        _extra, _ccfg = _fetch_form_cipher_assets(Path(round_dir), info)
        if not _ccfg:
            raise UnsupportedFormError(_ENCRYPTED_FORM_MESSAGE)
        _info2 = analyze_round(Path(round_dir), extra_sources=_extra)
        _fc = dict(_info2.get("formCipher") or _fc_raw)
        _fc.update(_ccfg)
        _info2["formCipher"] = _fc
        info = _info2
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

    options = local_options(settings.values, start_page=int(start_page), end_page=int(end_page),
                            page_size=int(page_size))
    if options.get('endPage'):
        _need_pages = int(options['endPage']) - int(options['startPage']) + 1
        if _need_pages > int(options.get('maxPages') or 0):
            options['maxPages'] = _need_pages
    common_text = COMMON_T.safe_substitute(
        SETTINGS_LIB=settings_source(), ANALYSIS_LIB=export_analysis_source(),
        UA=q(info["userAgent"]), CHALLENGE_URL=q(info["challengeUrl"]), PAGE_URL=q(info["pageUrl"]),
        API_URL=q(info["apiUrl"]), API_MATCH=q(info["apiMatch"]), O_NAME=q(info["oName"]),
        P_NAME=q(info["pName"]), ENABLE_NAME=q(info["enableName"]),
        HTTP_METHOD=q(info.get("httpMethod") or "POST"), BODY_KIND=q(info.get("bodyKind") or "json"),
        SIGN_MODE=repr(bool(info.get("signMode"))), WRAPPED_XHR=repr(bool(info.get("wrappedXhr"))),
        FORM_CIPHER=repr(dict(info.get("formCipher") or {})),
        SIGN_BODY_FIELDS=repr(list(info.get("signBodyFields") or [])),
        HAS_RUISHU=repr(bool(info.get("hasRuishu", True))),
    )

    config_note = "# 固定值（type 等）：从导出件没读到就填这里\n# 接口字段：" + "、".join(body_fields)
    collect_text = COLLECT_T.safe_substitute(
        START_PAGE=options['startPage'], END_PAGE=options['endPage'], PAGE_SIZE=options['pageSize'],
        RESUME=repr(options['resume']), MAX_PAGES=options['maxPages'],
        OUTPUT_FORMATS=repr(options['outputFormats']), CLEAN_HTML=repr(options['cleanHtml']),
        DEDUPE_KEY=repr(options['dedupeKey']), DEFAULTS=repr(defaults),
        CONFIG_NOTE=config_note, BODY_FIELDS=json.dumps(body_fields, ensure_ascii=False),
        BODY_KIND=q(info.get("bodyKind") or "json"),
        BODY_TEMPLATE=repr(info.get("bodyTemplate") or {}),
        JSON_FIELDS=repr(info.get("jsonFields") or []),
        PAGING=repr(info.get("paging") or {}),
        CAPTCHA=repr(info.get("captcha") or {}),
        HTML_SPEC=repr(info.get("htmlSpec") or {}),
        IMAGE_SPEC=repr(info.get("imageSpec") or {}),
        HTML_LIB=html_source(), WRITER_LIB=writer_source(), PICKING_LIB=runtime_part("picking"),
    )

    # 2026-12-20：结构化配置 config.json（运行代码/common.py 与 翻页获取数据.py 启动时读取覆盖代码默认值）
    sign_cfg = {
        "algo": "", "js": str(info.get("signJs") or ""), "secret": "", "header": "sign",
        "timeHeader": "timestamp", "pathHeader": "", "extraHeaders": {},
    }
    existing_cfg = settings.values
    credentials_path = code_dir / CREDENTIALS_NAME
    credentials, cfg_headers, cfg_cookies = _split_credentials(info, existing_cfg, _read_credentials(credentials_path))
    config = {
        **options,
        "pageDelay": 0.5, "pageDelayMax": 5.0,
        "wafRetryWaits": [8, 16, 30], "pageDelaySteps": [0.5, 1.0, 2.0, 4.0, 5.0],
        "search": "", "defaults": defaults,
        "bodyKind": info.get("bodyKind") or "json",
        "bodyTemplate": info.get("bodyTemplate") or {},
        "jsonFields": info.get("jsonFields") or [],
        "paging": info.get("paging") or {},
        "captcha": info.get("captcha") or {},
        "htmlSpec": info.get("htmlSpec") or {},
        "imageSpec": info.get("imageSpec") or {},
        "totalPath": "", "totalPagesPath": "", "pageField": "", "pageZeroBased": None,
        "requestTimeout": 30, "proxy": "",
        "extraHeaders": cfg_headers,
        "extraCookies": cfg_cookies,
        "sign": sign_cfg,
    }
    if settings.original is not None:
        # 重新生成：结构模板/分页按新导出更新；用户运行参数尽量保留（界面可通过结束页同步再改）
        for _pk in ("pageDelay", "pageDelayMax",
                    "wafRetryWaits", "pageDelaySteps", "search", "totalPath", "totalPagesPath",
                    "pageField", "pageZeroBased",
                    "requestTimeout", "proxy", "bodyKind"):
            if _pk in existing_cfg:
                config[_pk] = existing_cfg[_pk]
        if isinstance(existing_cfg.get("sign"), dict):
            _es = existing_cfg["sign"]
            if info.get("exportSigners") and _es.get("js") and _es.get("js") == info.get("heuristicSignJs"):
                _es = {**_es, "js": ""}  # 上一版按页面猜的签名函数，让位给核对过的
            for _sk2 in ("header", "timeHeader", "pathHeader", "extraHeaders"):
                if _sk2 in _es:
                    config["sign"][_sk2] = _es[_sk2]
            if any(str(_es.get(_sk3) or "").strip() for _sk3 in ("algo", "js", "secret")):
                for _sk3 in ("algo", "js", "secret"):
                    if _sk3 in _es:
                        config["sign"][_sk3] = _es[_sk3]
    project_files = {
        code_dir / 'common.py': common_text,
        code_dir / '翻页获取数据.py': collect_text,
        code_dir / '一键运行.cmd': run_cmd_text(),
        credentials_path: json.dumps(credentials, ensure_ascii=False, indent=2),
    }
    analysis_path = code_dir / ANALYSIS_NAME
    signers, decrypts = info.get("exportSigners") or [], info.get("exportDecrypts") or []
    if signers or decrypts:
        project_files[analysis_path] = json.dumps({"signers": signers, "decrypts": decrypts},
                                                  ensure_ascii=False, indent=2)
    settings.save(config, project_files, writer=_write_text_atomic)
    if not (signers or decrypts):
        analysis_path.unlink(missing_ok=True)   # 按这次的导出件来，别用上一份的函数
    # 2026-12-24：重新生成可能在同一秒内写入同长度的 common.py/翻页脚本，
    # 运行时若命中旧 __pycache__ 会执行上一版代码；生成后清掉项目字节码缓存。
    shutil.rmtree(code_dir / "__pycache__", ignore_errors=True)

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


# 原样重试、换请求体格式都不会成功的失败
FINAL_REASONS = frozenset({"tls_blocked", "no_challenge_script"})
FINAL_HTTP_STATUS = frozenset({400, 401, 404, 405, 406, 410, 422})


def _selftest_failure_is_final(st: dict) -> bool:
    """非瞬时/无意义的失败：重试或切换 BODY_KIND 都不太可能成功，直接返回省得白等。"""
    if st.get("dataCode") and not st.get("ok"):
        return True  # 数据或文件层的确定性失败
    if st.get("blocked") or _tls_policy_error(str(st.get("detail")) + " " + str(st.get("log"))):
        return True
    if st.get("structured"):
        return st.get("reason") in FINAL_REASONS or st.get("httpStatus") in FINAL_HTTP_STATUS
    # 旧项目没有结构化状态，只能看日志字样
    text = "\n".join(str(st.get(k) or "") for k in ("detail", "log"))
    if re.search(r"接口状态码：\s*(?:400|401|404|405|406|410|422)\b", text):
        return True
    return "页面上没有找到" in text and ("r='m'" in text or 'r="m"' in text or "外链脚本" in text)


def selftest(project_dir: Path, on_output=None, *, temp_parent: Path | None = None) -> dict:
    """生成后自检：从指定起始页开始，在临时输出目录中最多核对两页。
    绝不在正式「响应数据」目录里读写/删除任何文件；成功、失败、取消、重试都不污染正式结果。"""
    with selftest_workspace(temp_parent) as tmp_root:
        return _selftest_in_dir(project_dir, tmp_root, on_output)


def _selftest_in_dir(project_dir: Path, tmp_root: Path, on_output) -> dict:
    state = {}   # 运行代码给的状态和项目事实，跟结果一起返回
    result = _selftest_run(project_dir, tmp_root, on_output, state)
    return {**result, **state}


def _selftest_run(project_dir: Path, tmp_root: Path, on_output, state: dict) -> dict:
    import contextlib
    import importlib.util
    import io
    code_dir = Path(project_dir) / "运行代码"
    script = code_dir / "翻页获取数据.py"
    if not script.is_file():
        return {"ok": False, "how": "fail", "detail": "没有 翻页获取数据.py", "log": ""}
    blocked = _project_safety_error(code_dir)
    if blocked:
        return {"ok": False, "how": "fail", "detail": blocked, "log": "", "blocked": True}
    buf = io.StringIO()
    writer = _TeeWriter(buf, on_output)
    old_path = list(sys.path)
    selftest_out = tmp_root / "响应数据"
    selftest_out.mkdir(parents=True, exist_ok=True)
    mod = None
    try:
        sys.path.insert(0, str(code_dir))
        sys.modules.pop("common", None)
        try:
            # 自检每次在独立临时目录运行；脚本可能是同一秒内重写的同长度文件，
            # 先移除可能过期的字节码缓存，避免调试/测试读取上一版脚本。
            for _src in (script, code_dir / "common.py"):
                try:
                    if _src.is_file():
                        _pyc = Path(importlib.util.cache_from_source(str(_src)))
                        if _pyc.is_file():
                            _pyc.unlink()
                except Exception:
                    pass
            spec = importlib.util.spec_from_file_location("_selftest_collector", str(script))
            mod = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(mod)
            # 新项目运行时可能从第一页识别出分页；单页、已到末页时由脚本提前结束。
            has_progress = hasattr(mod, "SELFTEST_MODE")
            pg = getattr(mod, "PAGING", None) or {}
            via_form = bool(pg.get("viaForm") and pg.get("action"))
            state["facts"] = {"viaForm": via_form, "method": str(getattr(mod, "HTTP_METHOD", "") or "").upper(),
                              "bodyKind": str(getattr(mod, "BODY_KIND", "") or "")}
            check_pair = has_progress or via_form
            start = int(mod.START_PAGE)
            end = int(getattr(mod, "END_PAGE", 0) or 0)
            limit = int(getattr(mod, "MAX_PAGES", 0) or 0)
            sample_end = start + int(bool(check_pair) and limit != 1)
            if end:
                sample_end = min(sample_end, end)
            mod.SELFTEST_MODE = True
            mod.OUTPUT_DIR = selftest_out
            mod.OUTPUT_FILE = selftest_out / "result.json"
            mod.OUTPUT_JSONL = selftest_out / "result.jsonl"
            if hasattr(mod, "CSV_FILE"):
                mod.CSV_FILE = selftest_out / "result.csv"
            if hasattr(mod, "SQLITE_FILE"):
                mod.SQLITE_FILE = selftest_out / "result.db"
            mod.RESUME = False
            mod.END_PAGE = sample_end
            with contextlib.redirect_stdout(writer), contextlib.redirect_stderr(writer):
                rc = mod.main()
        except Exception as exc:
            if hasattr(mod, "RUN_REPORT"):
                state.update(_report_state(mod.RUN_REPORT), reason=mod.error_code(exc) if hasattr(mod, "error_code") else "")
            return {"ok": False, "how": "fail", "detail": traceback.format_exc(limit=3), "log": buf.getvalue()}
        log = buf.getvalue()
        out_dir = selftest_out
        report = getattr(mod, "RUN_REPORT", None)   # 旧项目没有
        if report is not None:
            state.update(_report_state(report))
        failure = output_failure(log, rc) if report is None else report_failure(report, rc)
        if failure:
            return {**failure, "log": log}
        if rc == 7:
            failure = getattr(mod, "DATA_FAILURE", None) or {}
            return {"ok": False, "how": "fail", "dataCode": failure.get("dataCode", "invalid_progress"),
                    "detail": failure.get("detail", "数据核对未通过。"), "log": log}
        if rc == 0:
            jf = out_dir / "result.json"
            if jf.exists():
                res = inspect_saved_result(jf, expected_range=(start, sample_end), require_progress=has_progress,
                                           key_path=getattr(mod, "DEDUPE_KEY", "") or "",
                                           formats=getattr(mod, "OUTPUT_FORMATS", ()) or ())
                if (res.get("ok") and not has_progress and via_form and sample_end > start
                        and all((out_dir / f"page-{n}.html").is_file() for n in (start, sample_end))):
                    pair = inspect_raw_pages(out_dir, start, sample_end, legacy_pair=True)
                    if not pair["ok"]:
                        return {**pair, "log": log}
                    res["detail"] += "，已核对两页 HTML 不同"
            else:
                # 仅在脚本正常退出且没有主结果时启用原始页兜底。显式空列表或坏 JSON 不能被掩盖。
                raw_end = sample_end if via_form or pg.get("page") or pg.get("cursor") else start
                res = inspect_raw_pages(out_dir, start, raw_end, body=getattr(mod, "BODY_TEMPLATE", None), form=via_form)
            if res.get("ok") and not res.get("maxPages"):
                if report is None:
                    match = re.search(r"(?m)^最大页数：\s*(\d{1,12})\s*$", log)
                    pages = int(match[1]) if match else 0
                else:
                    pages = int(report.get("maxPages") or 0)
                if pages and pages >= (res.get("endPage") or start):
                    res["maxPages"] = pages
            return {**res, "log": log}
        tail = [ln for ln in log.strip().splitlines() if ln.strip()][-3:]
        detail = "；".join(tail) or f"退出码 {rc}"
        if state.get("captcha") or any(
                k in log for k in ("验证码", "请刷新后重试", '"status":40001', '"status":10001', "验证码已失效")):
            detail += "（接口返回业务校验错误，可能需要图形验证码或有效会话，不是生成器参数问题）"
        return {"ok": False, "how": "fail", "detail": detail, "log": log}
    finally:
        sys.path[:] = old_path
        try:
            sys.modules.pop("common", None)
        except Exception:
            pass


def _report_state(report: dict) -> dict:
    """运行代码的状态里，决定要不要重试、给什么提示的那几项。"""
    state = {"structured": True}
    for key in ("reason", "httpStatus", "captcha"):
        if report.get(key):
            state[key] = report[key]
    return state


def selftest_with_variants(project_dir: Path, on_output=None, cancel_event=None, *, temp_parent: Path | None = None) -> dict:
    """自检；第 1 页失败时按情况尝试 BODY_KIND 变体。
    变体只改 config.json（运行代码从它读 bodyKind）；失败、取消、异常都恢复原样，只有确认成功才保留改动。"""
    cfg_path = Path(project_dir) / "运行代码" / "config.json"

    def is_cancelled() -> bool:
        return bool(cancel_event is not None and cancel_event.is_set())

    def cancelled_result(base=None) -> dict:
        res = dict(base or {})
        res.update({"ok": False, "how": "fail", "detail": "已取消自检", "tried": []})
        return res

    def run_once() -> dict:
        fn = selftest
        if temp_parent is not None:
            return fn(project_dir, on_output=on_output, temp_parent=temp_parent)
        try:
            sig = inspect.signature(fn)
            params = sig.parameters
            accepts = ("on_output" in params) or any(p.kind == p.VAR_KEYWORD for p in params.values())
        except Exception:
            accepts = True
        return fn(project_dir, on_output=on_output) if accepts else fn(project_dir)

    def read_config() -> dict:
        try:
            cfg = json.loads(cfg_path.read_text(encoding="utf-8"))
        except Exception:
            return {}
        return cfg if isinstance(cfg, dict) else {}

    original = cfg_path.read_bytes() if cfg_path.is_file() else None

    def restore_config() -> None:
        try:
            if original is not None and cfg_path.read_bytes() != original:
                cfg_path.write_bytes(original)
        except Exception:
            pass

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
    paging = read_config().get("paging")
    via_form = bool((first.get("facts") or {}).get("viaForm")
                    or isinstance(paging, dict) and paging.get("viaForm") and paging.get("action"))
    if via_form:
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
    facts = first.get("facts") or {}
    # GET 接口的参数在地址里，换 BODY_KIND 没意义；很早以前生成的项目没有 config.json，没地方改
    if facts.get("method") == "GET" or original is None:
        first["tried"] = []
        return first
    current = read_config().get("bodyKind") or facts.get("bodyKind") or "json"

    def set_kind(kind: str) -> None:
        cfg = json.loads(cfg_path.read_text(encoding="utf-8"))
        if not isinstance(cfg, dict):
            raise ValueError("config.json 根不是对象")
        cfg["bodyKind"] = kind
        _write_text_atomic(cfg_path, json.dumps(cfg, ensure_ascii=False, indent=2))

    tried = []
    for kind in ("json", "form", "multipart"):
        if kind == current:
            continue
        if is_cancelled():
            restore_config()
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
    restore_config()
    first["tried"] = tried
    return first


SELFTEST_TIPS = {
    "auth": ("自检失败：接口需要登录态（401/跳登录）。请确认导出时已登录并让插件导出请求头值（round.secret.json 的 "
             f"clickedRequestHeaders），或手填到 运行代码/{CREDENTIALS_NAME} 的 extraHeaders"
             "（如 \"Authorization\": \"Bearer ...\"）后重试。"),
    "captcha": "自检失败：接口要求图形验证码或业务校验。看日志里的验证码提示，可稍后重试或手改 CAPTCHA 配置。",
    "waf": "自检失败：被 WAF/限流拦截（403/429）。稍等一会儿再生成，或把 运行代码/config.json 里的 pageDelay / pageDelayMax 调大后重试。",
    "no_challenge_script": ("自检失败：挑战页/页面没找到 r='m' 保护脚本。看日志里的 HTTP 状态：400/空页面常见于被限流、"
                            "CHALLENGE_URL/PAGE_URL 不对；稍后重试或检查 common.py 的 CHALLENGE_URL / PAGE_URL。"),
    "challenge_page": "自检失败：挑战/加载页面没返回 200 完整页面。检查 common.py 的 CHALLENGE_URL / PAGE_URL，或稍后重试。",
    "http_400": "自检失败：接口返回 HTTP 400（参数/表单字段或 token 可能过期，也可能站点限流）。看日志里的接口返回；可重新导出最新一轮再生成。",
    "xhr_not_captured": ("自检失败：页面脚本没改写/没捕获到目标 XHR。确认 common.py 的 API_URL/API_MATCH 与页面请求一致，"
                         "或重新导出并点开要采集的接口。"),
    "network": "自检失败：网络连接超时/SSLError。检查网络或代理后重试。",
}


def _tip_reason(st: dict, text: str) -> str:
    """失败归到哪一类提示。先看运行代码给的状态，再看日志和返回内容里的字样。"""
    status, reason = st.get("httpStatus"), st.get("reason")
    if status == 401:
        return "auth"
    if st.get("captcha"):
        return "captcha"
    if status in (403, 429):
        return "waf"
    if reason in ("network", "tls"):
        return "network"
    if reason in SELFTEST_TIPS:
        return reason
    if status == 400:
        return "http_400"
    old = not st.get("structured")   # 旧项目只有日志，状态码也只能从字样认
    if any(k in text for k in ("sso.", "登录状态", "未登录", "Unauthorized")) or "authorization" in text.lower() \
            or old and "401" in text:
        return "auth"
    if "验证码" in text:
        return "captcha"
    if any(k in text for k in ("创宇盾", "WAF", "限流", "Too Many Requests", "访问被拦截")) \
            or old and ("403" in text or "429" in text):
        return "waf"
    if "页面上没有找到" in text and ("r='m'" in text or 'r="m"' in text or "外链脚本" in text):
        return "no_challenge_script"
    if "带 P 请求仍返回" in text or "返回的不是带保护脚本的完整页面" in text:
        return "challenge_page"
    if old and ("接口状态码： 400" in text or "接口状态码：400" in text):
        return "http_400"
    if "拿签名后的请求失败" in text or "没有捕获到接口 XHR" in text:
        return "xhr_not_captured"
    if any(k in text for k in ("超时", "Timeout", "SSLError", "ConnectionError")):
        return "network"
    return ""


def selftest_failure_tip(st: dict) -> str:
    """自检失败后给可操作的下一步提示（界面最后一行）。"""
    if st.get("blocked"):
        return str(st.get("detail") or "项目安全检查未通过。")
    if st.get("dataCode"):
        return data_failure_tip(st["dataCode"])
    text = "\n".join(str(st.get(k) or "") for k in ("detail", "log"))
    if _tls_policy_error(text):
        return "自检失败：TLS 安全校验未通过。请检查证书链或联系服务方更新 TLS 配置。"
    return SELFTEST_TIPS.get(_tip_reason(st, text)) or (
        f"自检失败：看操作日志最后几行；按提示检查 common.py 的 CHALLENGE_URL / API_URL 和 {CREDENTIALS_NAME}，或重新导出后再生成。")


_REAL_ANALYZE_ROUND = analyze_round
_REAL_GENERATE = generate
_REAL_SELFTEST_WITH_VARIANTS = selftest_with_variants



def _kill_proc(proc) -> None:
    if proc is None:
        return
    try:
        if proc.poll() is None:
            try:
                proc.terminate()
                proc.wait(timeout=2)
            except Exception:
                proc.kill()
                try:
                    proc.wait(timeout=2)
                except Exception:
                    pass
        else:
            try:
                proc.wait(timeout=0)
            except Exception:
                pass
    except Exception:
        try:
            proc.kill()
            try:
                proc.wait(timeout=2)
            except Exception:
                pass
        except Exception:
            pass


class _LogTailReader:
    """按位置增量读取子进程日志文件；增量 UTF-8 解码，跨分块的中文字符不会变乱码。"""

    def __init__(self, path: Path, on_output=None):
        self.path = Path(path)
        self.on_output = on_output
        self.pos = 0
        self.decoder = codecs.getincrementaldecoder("utf-8")("replace")
        self.finalized = False

    def _emit(self, text: str) -> None:
        if text and self.on_output:
            try:
                self.on_output(text)
            except Exception:
                pass

    def drain(self, final: bool = False) -> None:
        try:
            if self.path.is_file():
                with open(self.path, "rb") as fh:
                    fh.seek(self.pos)
                    data = fh.read()
                if data:
                    self.pos += len(data)
                    self._emit(self.decoder.decode(data, final=False))
            if final and not self.finalized:
                self.finalized = True
                self._emit(self.decoder.decode(b"", final=True))
        except Exception:
            pass


def _run_prepare_subprocess(round_dir: Path, out_dir: Path, start_page: int, end_page: int,
                            on_output=None, cancel_event=None, timeout=120, on_proc=None) -> dict:
    """分析导出目录 + 生成采集项目放到子进程（--prepare）里跑；日志增量流转给界面。
    on_proc(proc)：启动后通知调用方活动进程句柄（窗口关闭/取消时可同步终止）；结束时回调 None。"""
    td = Path(tempfile.mkdtemp(prefix="collector-prepare-"))
    result_f = td / "result.json"
    log_f = td / "prepare.log"
    if getattr(sys, "frozen", False):
        cmd = [sys.executable]
    else:
        cmd = [sys.executable, "-X", "utf8", str(Path(__file__).resolve())]
    cmd += ["--prepare", str(round_dir), str(out_dir), str(int(start_page)), str(int(end_page)),
            str(result_f), str(log_f)]
    creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0) if os.name == "nt" else 0
    proc = None

    def _report(p):
        if on_proc is not None:
            try:
                on_proc(p)
            except Exception:
                pass

    try:
        proc = subprocess.Popen(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, creationflags=creationflags)
        _report(proc)
        reader = _LogTailReader(log_f, on_output)
        t0 = time.monotonic()
        while True:
            if cancel_event is not None and cancel_event.is_set():
                _kill_proc(proc)
                reader.drain(final=True)
                return {"ok": False, "error": "已取消生成", "tb": "", "cancelled": True}
            if timeout and time.monotonic() - t0 > timeout:
                _kill_proc(proc)
                reader.drain(final=True)
                return {"ok": False, "error": f"分析/生成超过 {int(timeout)} 秒，已终止", "tb": ""}
            reader.drain()
            rc = proc.poll()
            if rc is not None:
                reader.drain(final=True)
                break
            time.sleep(0.06)
        payload = None
        if result_f.is_file():
            try:
                payload = json.loads(result_f.read_text(encoding="utf-8"))
            except Exception:
                payload = None
        if isinstance(payload, dict):
            if rc != 0 and payload.get("ok"):
                return {"ok": False, "error": f"分析/生成子进程退出码 {rc} 但结果标记成功，按失败处理", "tb": ""}
            return payload
        return {"ok": False, "error": f"分析/生成子进程异常退出（退出码 {rc}）", "tb": ""}
    except Exception as exc:  # noqa: BLE001
        if proc is not None:
            _kill_proc(proc)
        return {"ok": False, "error": f"启动分析/生成子进程失败：{exc}", "tb": ""}
    finally:
        _report(None)
        try:
            shutil.rmtree(td, ignore_errors=True)
        except Exception:
            pass


def _run_selftest_subprocess(project_dir: Path, on_output=None, cancel_event=None, timeout=None, on_proc=None) -> dict:
    """自检放到子进程（--selftest）里跑：日志增量读取实时转给界面，取消/超时可终止子进程。"""
    with selftest_workspace() as td:
        return _run_selftest_worker(project_dir, td, on_output, cancel_event, timeout, on_proc)


def _run_selftest_worker(project_dir: Path, td: Path, on_output, cancel_event, timeout, on_proc) -> dict:
    result_f = td / "result.json"
    log_f = td / "selftest.log"
    if getattr(sys, "frozen", False):
        cmd = [sys.executable]
    else:
        cmd = [sys.executable, "-X", "utf8", str(Path(__file__).resolve())]
    cmd += ["--selftest", str(project_dir), str(result_f), str(log_f), "--managed-temp"]
    creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0) if os.name == "nt" else 0
    proc = None

    def _report(p):
        if on_proc is not None:
            try:
                on_proc(p)
            except Exception:
                pass

    def _fail(detail):
        return {"ok": False, "how": "fail", "detail": detail, "log": "", "tried": []}

    try:
        proc = subprocess.Popen(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, creationflags=creationflags)
        _report(proc)
        reader = _LogTailReader(log_f, on_output)
        t0 = time.monotonic()
        while True:
            if cancel_event is not None and cancel_event.is_set():
                _kill_proc(proc)
                reader.drain(final=True)
                return _fail("已取消自检")
            if timeout and time.monotonic() - t0 > timeout:
                _kill_proc(proc)
                reader.drain(final=True)
                return _fail(f"自检超过 {int(timeout)} 秒，已终止")
            reader.drain()
            rc = proc.poll()
            if rc is not None:
                reader.drain(final=True)
                break
            time.sleep(0.08)
        payload = None
        if result_f.is_file():
            try:
                payload = json.loads(result_f.read_text(encoding="utf-8"))
            except Exception:
                payload = None
        if isinstance(payload, dict):
            if rc != 0 and payload.get("ok"):
                return _fail(f"自检子进程退出码 {rc} 但结果标记成功，按失败处理")
            return payload
        return _fail(f"自检子进程异常退出（退出码 {rc}）")
    except Exception as exc:  # noqa: BLE001
        if proc is not None:
            _kill_proc(proc)
        return _fail(f"启动自检子进程失败：{exc}")
    finally:
        _report(None)


# ───────────────────────── 界面 ─────────────────────────

from collector_ui import Window, create_root
from collector_ui.task import ScriptTask


def _saved_outputs(folder: Path) -> dict[Path, tuple[int, int, int]]:
    """只记录正式数据文件的版本，排除自检、上次运行留下的旧结果和临时文件。"""
    files = {}
    try:
        for path in folder.iterdir():
            if path.name != 'result.json' and not re.fullmatch(r'page-\d+\.(html|txt|bin)', path.name):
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
    _SELECT_EXPORT = "还没有选择导出目录。请点击「选择目录」或「扫描」。"
    _MISSING_EXPORT = "未找到完整的导出文件。请确认目录中有 round.json，以及 412.html 或 seed.html。"
    _INVALID_START = "起始页格式不对。请填写大于或等于 1 的整数。"
    _INVALID_END = "结束页格式不对。请填写正整数，留空或填 0 则自动确定结束页。"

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
        self._gen_thread: threading.Thread | None = None
        self._gen_queue: Queue | None = None
        self._gen_poll: str | None = None
        self._gen_started = 0.0
        self._gen_cancel: threading.Event | None = None
        self._gen_token = 0
        self._gen_cancelling = False
        self._gen_cancel_started = 0.0
        self._gen_timeout_noted = False
        self._gen_snapshot: dict | None = None
        self._generated_start = 1
        self._generated_end = 0
        self._active_proc = None
        self._proc_lock = threading.Lock()
        self._closing = False
        self.view = Window(self)
        self.text = self.view.text
        self.round_var.trace_add('write', self._export_dir_changed)
        self.root.bind('<Destroy>', self._on_destroy, add='+')

    def _set_active_proc(self, proc) -> None:
        """记录当前生成/自检子进程；窗口已关闭时新发现的子进程立刻终止。"""
        if self._closing and proc is not None:
            _kill_proc(proc)
            return
        with self._proc_lock:
            self._active_proc = proc
        if self._closing and proc is not None:
            with self._proc_lock:
                if self._active_proc is proc:
                    self._active_proc = None
            _kill_proc(proc)

    def _kill_active_proc(self) -> None:
        with self._proc_lock:
            proc = self._active_proc
            self._active_proc = None
        if proc is not None:
            _kill_proc(proc)

    def _on_destroy(self, event) -> None:
        if event.widget is not self.root:
            return
        self._closing = True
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
        self._kill_active_proc()
        # 关窗后主线程即将退出，给后台线程时间回收已终止子进程的临时文件。
        if self._gen_thread is not None and self._gen_thread.is_alive():
            self._gen_thread.join(timeout=0.5)
        self._gen_queue = None
        self._gen_busy = False
        if self._task is not None:
            self._task.close()
            self._task = None

    def log(self, s: str, tag: str = '') -> None:
        self.view.append_log(s.rstrip('\r\n') + '\n', tag=tag)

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
            if self._gen_busy and not self._gen_cancelling and not self._closing:
                self._cancel_generate("导出目录已变更，正在取消旧任务…")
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
        self.log(f'正在扫描：{folder}', 'section')

        def collect():
            try:
                lines = file_overview(folder, stop)
                match = None if stop.is_set() else find_round_dir(folder, stop_event=stop)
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
                self.log('扫描已停止。', 'warning')
            else:
                self._show_scan_path(match)
                self.text.delete('1.0', 'end')
                self.log('扫描结果', 'section')
                self.view.append_log('\n'.join(pf + lines) + '\n')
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
            self.log(self._SELECT_EXPORT, 'warning')
            return None
        rd = find_round_dir(Path(raw))
        if rd is None:
            self.log(self._MISSING_EXPORT, 'error')
            return None
        if rd != Path(raw):
            self._show_scan_path(rd)
            self.log(f"在所选目录下找到导出的这一轮：{rd.name}", 'detail')
        return rd


    def on_generate(self) -> None:
        if self._task is not None or self._gen_busy or self._closing:
            return
        self.generated = None
        self.view.set_runnable(False)
        raw_dir = self._selected_export_dir
        if not raw_dir or not Path(raw_dir).is_dir():
            self.log(self._SELECT_EXPORT, 'warning')
            return
        raw_path = Path(raw_dir)
        out_raw = self.out_var.get().strip().strip('"')
        end_raw = self.end_var.get().strip()
        requested_end = 0
        if end_raw and end_raw not in ("0", "自动"):
            try:
                requested_end = int(end_raw)
            except ValueError:
                self.log(self._INVALID_END, 'warning')
                return
            if requested_end < 1:
                requested_end = 0
        try:
            start_page = int(self.start_var.get())
        except ValueError:
            start_page = 1
        if start_page < 1:
            self.log(self._INVALID_START, 'warning')
            return

        self._gen_token += 1
        token = self._gen_token
        snapshot = {"token": token, "round": str(raw_path), "out": out_raw,
                    "ui_round": self.round_var.get().strip().strip('"') or str(raw_path),
                    "start": start_page, "end": requested_end}
        msg_q: Queue = Queue()
        cancel = threading.Event()
        self._gen_queue = msg_q
        self._gen_cancel = cancel
        self._gen_busy = True
        self._gen_cancelling = False
        self._gen_cancel_started = 0.0
        self._gen_timeout_noted = False
        self._gen_snapshot = snapshot
        self._gen_started = time.monotonic()
        self.view.set_generating(True)
        self.log('生成采集代码', 'section')

        def stream_selftest(text: str) -> None:
            msg_q.put(("selftest_log", text))

        def stream_prepare(text: str) -> None:
            msg_q.put(("prepare_log", text))

        def cancelled():
            return cancel.is_set() or self._closing

        def post_cancelled():
            msg_q.put(("cancelled", {"token": token}))

        def worker() -> None:
            try:
                if cancelled():
                    post_cancelled()
                    return
                # 2026-12-20：目录定位也放到后台线程（大目录遍历不占 UI 主线程），并可随取消中止。
                rd = find_round_dir(raw_path, stop_event=cancel)
                if cancelled():
                    post_cancelled()
                    return
                if rd is None:
                    msg_q.put(("fail", {"token": token,
                                        "msg": self._MISSING_EXPORT,
                                        "tb": ""}))
                    return
                out_path = Path(out_raw) if out_raw else rd
                msg_q.put(("resolved", {"token": token, "round": str(rd), "out": str(out_path),
                                        "need_show": rd != raw_path, "need_set_out": not out_raw}))
                if cancelled():
                    post_cancelled()
                    return
                # 真实运行时：分析+生成走子进程；测试替身替换 analyze_round/generate 时仍走进程内。
                if analyze_round is _REAL_ANALYZE_ROUND and generate is _REAL_GENERATE:
                    prep = _run_prepare_subprocess(rd, out_path, start_page, requested_end,
                                                   on_output=stream_prepare, cancel_event=cancel, timeout=120,
                                                   on_proc=self._set_active_proc)
                    if cancelled():
                        post_cancelled()
                        return
                    if not prep.get("ok"):
                        msg_q.put(("fail", {"token": token, "msg": prep.get("error") or "生成失败",
                                            "tb": prep.get("tb") or prep.get("error") or ""}))
                        return
                    payload = dict(prep.get("generated") or {})
                else:
                    info = analyze_round(rd)
                    if cancelled():
                        post_cancelled()
                        return
                    for line in preflight_lines(info):
                        stream_prepare(line + '\n')
                    if cancelled():
                        post_cancelled()
                        return
                    r = generate(rd, out_path, start_page=start_page, end_page=requested_end, info=info)
                    if cancelled():
                        post_cancelled()
                        return
                    payload = {
                        "outDir": r["outDir"], "method": r["info"]["httpMethod"], "apiUrl": r["info"]["apiUrl"],
                        "collectName": Path(r["collect"]).name, "commonName": Path(r["common"]).name,
                        "missing": r["missing"],
                    }
                payload["token"] = token
                payload["startPage"] = start_page
                payload["requestedEnd"] = requested_end
                payload["outDir"] = payload.get("outDir") or str(out_path)
                msg_q.put(("generated", payload))
                if cancelled():
                    post_cancelled()
                    return
                try:
                    if selftest_with_variants is not _REAL_SELFTEST_WITH_VARIANTS:
                        # 测试里替换了 selftest_with_variants：按函数签名传参，进程内跑替身
                        fn = selftest_with_variants
                        try:
                            sig = inspect.signature(fn)
                            params = sig.parameters
                            var_kw = any(p.kind == p.VAR_KEYWORD for p in params.values())
                            kwargs = {}
                            if "on_output" in params or var_kw:
                                kwargs["on_output"] = stream_selftest
                            if "cancel_event" in params or var_kw:
                                kwargs["cancel_event"] = cancel
                        except Exception:
                            kwargs = {"on_output": stream_selftest, "cancel_event": cancel}
                        st = fn(out_path, **kwargs)
                    else:
                        st = _run_selftest_subprocess(out_path, on_output=stream_selftest, cancel_event=cancel,
                                                      on_proc=self._set_active_proc)
                except Exception:
                    st = {"ok": False, "detail": traceback.format_exc(limit=2)}
                if cancelled():
                    post_cancelled()
                    return
                msg_q.put(("done", {"token": token, "st": st, "out": str(out_path),
                                    "requested_end": requested_end, "start_page": start_page}))
            except Exception as exc:  # noqa: BLE001
                if cancelled():
                    post_cancelled()
                else:
                    msg_q.put(("fail", {"token": token, "msg": str(exc),
                                        "tb": traceback.format_exc(limit=3).rstrip()}))

        self._gen_thread = threading.Thread(target=worker, daemon=True)
        self._gen_thread.start()
        self._gen_poll = self.root.after(60, self._poll_generate)

    def _poll_generate(self) -> None:
        self._gen_poll = None
        q = self._gen_queue
        if q is None or not self._gen_busy:
            return
        try:
            while True:
                kind, payload = q.get_nowait()
                if kind in ("prepare_log", "selftest_log"):
                    self.view.append_log(payload)
                elif kind == "resolved":
                    if payload.get("token") != self._gen_token:
                        continue
                    if self._gen_snapshot is not None:
                        self._gen_snapshot["round"] = payload["round"]
                        self._gen_snapshot["out"] = payload["out"]
                    if payload.get("need_show"):
                        self._show_scan_path(Path(payload["round"]))
                        self.log(f"在所选目录下找到导出的这一轮：{Path(payload['round']).name}", 'detail')
                        if self._gen_snapshot is not None:
                            self._gen_snapshot["ui_round"] = self.round_var.get().strip().strip('"')
                    if payload.get("need_set_out") and not self.out_var.get().strip():
                        self.out_var.set(payload["out"])
                elif kind == "generated":
                    if payload.get("token") != self._gen_token:
                        continue
                    self.log(f"输出目录：{payload['outDir']}")
                    self.log(f"采集接口：{payload['method']} {payload['apiUrl']}", 'detail')
                    self.log(f"翻页配置：运行代码/{payload['collectName']} 或 config.json", 'detail')
                    self.log(f"站点配置：运行代码/{payload['commonName']}", 'detail')
                    if payload["missing"]:
                        self.log("缺少配置：" + "、".join(payload["missing"]) + "。请在 common.py 顶部补充。", 'warning')
                    self.log("自检（第 1 页）：运行中…（最多核对两页）", 'section')
                elif kind == "done":
                    if payload.get("token") != self._gen_token:
                        continue
                    self._finish_generate(payload)
                    return
                elif kind == "cancelled":
                    if payload.get("token") != self._gen_token:
                        continue
                    self._finish_generate(None, cancelled=True)
                    return
                elif kind == "fail":
                    if payload.get("token") != self._gen_token:
                        continue
                    self.log(f"生成失败：{payload['msg']}", 'error')
                    if payload.get("tb") and payload["tb"] != payload["msg"]:
                        self.log(payload["tb"], 'detail')
                    self._finish_generate(None)
                    return
        except Empty:
            pass
        now = time.monotonic()
        if not self._gen_cancelling and now - self._gen_started > 180.0:
            self._gen_timeout_noted = True
            self._cancel_generate("自检运行超过 180 秒仍未结束，正在请求停止…")
        elif self._gen_cancelling and now - self._gen_cancel_started > 5.0:
            self._kill_active_proc()
            self.log("后台任务未在 5 秒内退出。已终止子进程，界面不再等待。", 'warning')
            self._finish_generate(None, cancelled=True, already_logged=True)
            return
        self._gen_poll = self.root.after(60, self._poll_generate)

    def _cancel_generate(self, reason: str | None = None) -> None:
        """请求取消：保持生成中状态并禁用按钮，等后台线程/子进程真正退出后再解锁，避免新旧任务重叠。"""
        if not self._gen_busy or self._gen_cancelling:
            return
        self._gen_cancelling = True
        self._gen_cancel_started = time.monotonic()
        if self._gen_cancel is not None:
            self._gen_cancel.set()
        self.view.set_generating_cancelling(True)
        if self._gen_poll is None:
            self._gen_poll = self.root.after(60, self._poll_generate)
        self.log(reason or "正在取消生成/自检…", 'warning')

    def _finish_generate(self, payload: dict | None, cancelled: bool = False, already_logged: bool = False) -> None:
        self._gen_queue = None
        self._gen_cancel = None
        self._gen_busy = False
        self._gen_cancelling = False
        self._gen_cancel_started = 0.0
        snap = self._gen_snapshot
        self._gen_snapshot = None
        self.view.set_generating(False)
        if cancelled:
            self.generated = None
            self.view.set_runnable(False)
            if not already_logged:
                self.log("已取消生成/自检。", 'warning')
            return
        if not payload:
            self.view.set_runnable(False)
            return
        if snap:
            if payload.get("token") != snap.get("token"):
                self.log("任务编号已变更，已忽略旧任务结果。", 'warning')
                self.generated = None
                self.view.set_runnable(False)
                return
            cur_round = self.round_var.get().strip().strip('"')
            cur_out = self.out_var.get().strip().strip('"')
            if cur_round and snap.get("ui_round") and Path(cur_round) != Path(snap["ui_round"]):
                self.log("导出目录已变更，已忽略旧任务结果。", 'warning')
                self.generated = None
                self.view.set_runnable(False)
                return
            if cur_out and Path(cur_out) != Path(snap["out"]):
                self.log("输出目录已变更，已忽略旧任务结果。", 'warning')
                self.generated = None
                self.view.set_runnable(False)
                return
        st = payload.get("st") or {}
        out = payload["out"]
        requested_end = int(payload.get("requested_end") or 0)
        start_page = int(payload.get("start_page") or (snap or {}).get("start") or 1)
        sync_failed = False
        for message in data_warnings(st):
            self.log("自检提醒：" + message, 'warning')
        if st.get("ok"):
            self.log(f"自检通过（{st.get('how')}）：{st.get('detail')}（仅验证样本，未核验全量完整性）", 'success')
            if st.get("changed"):
                self.log(f"请求格式已切换：BODY_KIND = {st['changed']}", 'detail')
            max_pages = int(st.get("maxPages") or 0)
            if max_pages > 0:
                if requested_end == 0:
                    if set_project_end_page(Path(out), max_pages):
                        self.end_var.set(str(max_pages))
                        self.log(f"结束页：{max_pages}（已按最大页数填写，可修改）", 'value')
                    else:
                        sync_failed = True
                        self.log(f"结束页同步失败：无法将最大页数 {max_pages} 写入 config.json 或脚本。", 'error')
                elif requested_end > max_pages:
                    self.log(f"提醒：结束页 {requested_end} 超过最大页数 {max_pages}。采集将在最后一页自动停止。", 'warning')
                else:
                    self.log(f"结束页：{requested_end}（最大页数 {max_pages}）", 'value')
            else:
                if requested_end == 0:
                    self.log("未能确定最大页数，结束页已设为自动。", 'warning')
                else:
                    self.log(f"结束页：{requested_end}（总页数未知，遇到空页会提前停止）", 'value')
            self._generated_start = start_page
            self._generated_end = (max_pages if (requested_end == 0 and max_pages > 0 and not sync_failed)
                                   else (requested_end if requested_end else 0))
        else:
            detail = str(st.get('detail') or '未返回自检结果。').rstrip()
            if detail.startswith('Traceback (') and '\n' in detail:
                trace, _, detail = detail.rpartition('\n')
                self.log(trace, 'detail')
            self.log(f"自检失败：{detail}", 'error')
            if st.get("tried"):
                self.log("试过：" + "、".join(f"{t['kind']}(\u2713)" if t["ok"] else f"{t['kind']}(\u2717)" for t in st["tried"]), 'detail')
            self.log("提示：" + selftest_failure_tip(st).removeprefix("自检失败："))
        if st.get("ok") and not sync_failed:
            self.generated = Path(out)
            self.view.set_runnable(True)
            self.log("生成完成，可以点击「运行采集」。", 'success')
        elif st.get("ok") and sync_failed:
            self.generated = None
            self.view.set_runnable(False)
            self.log("「运行采集」已禁用。请检查文件写入权限后重新生成。", 'error')
        else:
            self.view.set_runnable(False)
            self.log("自检未通过，「运行采集」已禁用。请按提示调整后重新生成。", 'error')

    def on_run(self) -> None:
        if self._task is not None:
            return
        if not self.generated or not self.view.runnable:
            self.log("自检未通过，不能运行采集。请先重新生成并通过自检。", 'warning')
            return
        code_dir = self.generated / "运行代码"
        script = code_dir / "翻页获取数据.py"
        if not script.exists():
            self.generated = None
            self.view.set_runnable(False)
            self.log(f"找不到采集脚本，请重新生成。\n脚本路径：{script}", 'error')
            return
        blocked = _project_safety_error(code_dir)
        if blocked:
            self.generated = None
            self.view.set_runnable(False)
            self.log(blocked, 'error')
            return
        # 运行前按界面输入统一校验并同步起始页/结束页（生成后改过输入框也生效）
        try:
            start_page = int(self.start_var.get() or 1)
        except ValueError:
            self.log(self._INVALID_START, 'warning')
            return
        end_raw = self.end_var.get().strip()
        end_page = 0
        if end_raw and end_raw not in ("0", "自动"):
            try:
                end_page = int(end_raw)
            except ValueError:
                self.log(self._INVALID_END, 'warning')
                return
            if end_page < 0:
                end_page = 0
        if start_page < 1 or (end_page and end_page < start_page):
            self.log(self._INVALID_START if start_page < 1 else
                     f"页码范围不对。结束页 {end_page} 不能小于起始页 {start_page}。", 'warning')
            return
        if start_page != self._generated_start or end_page != self._generated_end:
            if not set_project_pages(self.generated, start_page, end_page):
                self.log("页码同步失败，未启动采集。请检查 config.json 和脚本的写入权限。", 'error')
                return
            self._generated_start = start_page
            self._generated_end = end_page
            self.log(f"已按界面输入同步页码：起始页 {start_page}，结束页 {end_page or '自动'}。", 'detail')
        self._cancel_scan()
        self._result_dir = script.resolve().parent.parent / '响应数据'
        self._previous_outputs = _saved_outputs(self._result_dir)
        try:
            self._task = ScriptTask(script)
        except Exception as exc:
            self.log(f"采集启动失败：{exc}", 'error')
            return
        self.view.set_running(True)
        # 有旧结果时，等脚本校验断点后再显示本次实际起始页。
        first = '' if (self._result_dir / 'result.json') in self._previous_outputs else f'起始页：{start_page}    '
        self.log(f"开始运行采集    {first}结束页：{end_page or '自动'}", 'section')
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
                self.log("正在停止采集…", 'warning')
        except OSError as exc:
            self.log(f"停止采集失败：{exc}", 'error')

    def _poll_task(self) -> None:
        self._task_poll = None
        task = self._task
        if task is None:
            return
        text, code = task.poll()
        if text:
            self.view.append_log(text)
        if code is None:
            self._task_poll = self.root.after(80, self._poll_task)
            return
        try:
            task.close()
        finally:
            self._task = None
            self.view.set_running(False)
        if task.stopping:
            self.log("采集已停止。已完成的页面会保留，当前未完成的页面不会保存。", 'warning')
        elif code == 0:
            self.log("采集结束（退出码 0）。", 'success')
        elif code == 7:
            self.log("数据核对未通过（退出码 7）。请查看上方页码和停止原因。", 'error')
        else:
            self.log(f"采集结束（退出码 {code}）。任务异常退出，请查看上方错误信息。", 'error')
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
                self.log(f'找不到保存的文件：{path}', 'error')
                return
            if sys.platform == 'win32':
                os.startfile(str(path))
            else:
                webbrowser.open(path.as_uri())
        except OSError as exc:
            self.log(f'打开文件失败：{exc}', 'error')


def main() -> None:
    threading.Thread(target=cleanup_stale_selftests, daemon=True).start()
    root = create_root()
    App(root)
    root.mainloop()


def _ensure_console() -> None:
    """打包版（窗口程序）和 pythonw 没有标准输出：从 一键运行.cmd 启动时接到那个控制台上，采集日志才看得见。"""
    if os.name != "nt" or (sys.stdout is not None and sys.stderr is not None):
        return
    import ctypes
    kernel32 = ctypes.windll.kernel32
    if not kernel32.AttachConsole(-1):      # -1：父进程的控制台
        kernel32.AllocConsole()
    kernel32.SetConsoleOutputCP(65001)
    try:
        sys.stdout = sys.stderr = open("CONOUT$", "w", encoding="utf-8", errors="replace", buffering=1)
    except OSError:
        pass


def _cli(argv: list[str]) -> int | None:
    """命令行（给自测用；不带参数就是开界面）：--gen <导出目录> <输出目录>；--run <生成的项目目录>"""
    if not argv:
        return None
    if argv[0] == "--prepare" and len(argv) >= 7:
        # 子进程分析+生成入口：--prepare <导出目录> <输出目录> <起始页> <结束页> <结果JSON> <日志文件>
        rd, out_dir = Path(argv[1]), Path(argv[2])
        try:
            start_page = int(argv[3] or 1)
        except ValueError:
            start_page = 1
        try:
            end_page = int(argv[4] or 0)
        except ValueError:
            end_page = 0
        result_path, log_path = Path(argv[5]), Path(argv[6])
        log_fp = None
        try:
            log_fp = open(log_path, "w", encoding="utf-8")
        except Exception:
            log_fp = None

        def _emit(line):
            if log_fp is not None:
                try:
                    log_fp.write(line + "\n")
                    log_fp.flush()
                except Exception:
                    pass

        try:
            _emit("")
            info = analyze_round(rd)
            for line in preflight_lines(info):
                _emit(line)
            r = generate(rd, out_dir, start_page=start_page, end_page=end_page, info=info)
            payload = {
                "ok": True,
                "generated": {
                    "outDir": r["outDir"], "method": r["info"]["httpMethod"], "apiUrl": r["info"]["apiUrl"],
                    "collectName": Path(r["collect"]).name, "commonName": Path(r["common"]).name,
                    "missing": r["missing"],
                },
            }
        except UnsupportedFormError as exc:
            payload = {"ok": False, "blocked": True, "error": str(exc)}
        except Exception as exc:  # noqa: BLE001
            payload = {"ok": False, "error": str(exc), "tb": traceback.format_exc(limit=3).rstrip()}
        write_ok = True
        try:
            result_path.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
        except Exception as exc:
            write_ok = False
            if log_fp is not None:
                try:
                    log_fp.write(f"\n写结果文件失败：{exc}\n")
                    log_fp.flush()
                except Exception:
                    pass
        finally:
            if log_fp is not None:
                try:
                    log_fp.close()
                except Exception:
                    pass
        return 0 if (payload.get("ok") and write_ok) else 1
    if argv[0] == "--gen" and len(argv) >= 3:
        cleanup_stale_selftests()
        try:
            r = generate(Path(argv[1]), Path(argv[2]), start_page=1, end_page=0)
        except UnsupportedFormError as exc:
            print(str(exc))
            return 2
        print("gen ok ->", r["outDir"])
        print("api:", r["info"].get("httpMethod"), r["info"].get("apiUrl"))
        _pg = r["info"].get("paging") or {}
        print("paging:", {k: v for k, v in _pg.items() if k != "formFields"})
        print("missing:", r["missing"])
        st = selftest_with_variants(Path(argv[2]))
        print("selftest:", "ok" if st.get("ok") else "fail", "|", st.get("detail"))
        for message in data_warnings(st):
            print("自检提醒：" + message)
        if st.get("changed"):
            print("  switched BODY_KIND ->", st["changed"])
        return 0 if st.get("ok") else 1
    if argv[0] == "--selftest" and len(argv) >= 3:
        # 仅主进程显式指定托管时，才把自检临时输出放进其工作区。
        project_dir = Path(argv[1])
        result_path = Path(argv[2])
        temp_parent = result_path.parent if argv[4:] == ['--managed-temp'] else None
        if temp_parent is None:
            cleanup_stale_selftests()
        log_fp = None
        if len(argv) >= 4:
            try:
                log_fp = open(argv[3], "w", encoding="utf-8")
            except Exception:
                log_fp = None

        def _emit(text):
            if log_fp is not None:
                try:
                    log_fp.write(text)
                    log_fp.flush()
                except Exception:
                    pass

        try:
            st = selftest_with_variants(project_dir, on_output=_emit, temp_parent=temp_parent)
        except Exception:
            st = {"ok": False, "how": "fail", "detail": traceback.format_exc(limit=3), "log": ""}
        write_ok = True
        try:
            result_path.write_text(json.dumps(st, ensure_ascii=False), encoding="utf-8")
        except Exception as exc:
            write_ok = False
            if log_fp is not None:
                try:
                    log_fp.write(f"\n写结果文件失败：{exc}\n")
                    log_fp.flush()
                except Exception:
                    pass
        finally:
            if log_fp is not None:
                try:
                    log_fp.close()
                except Exception:
                    pass
        if not write_ok:
            return 2
        return 0 if st.get("ok") else 1
    if argv[0] == "--run" and len(argv) >= 2:
        _ensure_console()
        code_dir = Path(argv[1]) / "运行代码"
        blocked = _project_safety_error(code_dir)
        if blocked:
            print(blocked)
            return 2
        old = list(sys.path)
        sys.path.insert(0, str(code_dir))
        try:
            import runpy
            runpy.run_path(str(code_dir / "翻页获取数据.py"), run_name="__main__")
        finally:
            sys.path[:] = old
        return 0
    print("用法: --gen <导出目录> <输出目录> | --prepare <导出目录> <输出目录> <起始页> <结束页> <结果JSON> <日志文件> | --selftest <项目目录> <结果JSON> [日志文件] | --run <生成的项目目录>")
    return 2


if __name__ == "__main__":
    _rc = _cli(sys.argv[1:])
    if _rc is None:
        main()
    else:
        raise SystemExit(_rc)
