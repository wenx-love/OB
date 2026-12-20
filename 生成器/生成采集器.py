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
import html.parser  # noqa: F401  静态导入：HTML_LIB 是在运行期 exec 的，打包时要靠这里把 html.parser 带进 exe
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


# 分页/搜索参数名（不区分大小写；带点号的字段按最后一段认）
PAGE_KEYS = {"pageindex", "pageno", "pagenum", "page", "pageidx", "currpage", "currentpage", "pagenumber"}
OFFSET_KEYS = {"start", "offset", "begin", "from"}
AMBIG_PAGE_KEYS = {"index", "idx"}  # 模糊名字，只在没有任何明确页码/偏移字段时才当页码
SIZE_KEYS = {"limit", "pagesize", "size", "rows", "perpage", "rowsperpage"}
SEARCH_KEYS = {"search", "keyword", "keywords", "key", "q", "key_search", "keysearch", "query", "searchvalue"}
CURSOR_KEYS = {"cursor", "nextcursor", "scrollid", "searchafter", "pagetoken", "nexttoken", "continuationtoken", "marker", "nextmark"}


def _last_name(name) -> str:
    return str(name).split(".")[-1].lower()


# ───────────────────────── 通用 HTML 列表解析（服务端渲染页面） ─────────────────────────
# 2026-12-19：HTML 列表解析库在 html_list.py（HTML_LIB 源码字符串：生成器 exec 定义函数，同时嵌入生成的采集脚本）。
from html_list import HTML_LIB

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
    cursor_page = []  # [(路径, 名字)]：请求模板里像游标/翻页 token 的字符串字段（nextCursor/scrollId/searchAfter 等）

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
    # 2026-12-20：没有页码字段、但请求模板里有 nextCursor/scrollId/pageToken/searchAfter 这类游标字段时，
    # 走游标翻页：每页把响应里的下一页游标填回该字段（响应里没游标或 hasNext=false 时停）。
    if paging["page"] is None and cursor_page:
        _cur_order = {"nextcursor": 0, "scrollid": 1, "pagetoken": 2, "searchafter": 3,
                      "nexttoken": 4, "continuationtoken": 5, "nextmark": 6, "marker": 7, "cursor": 8}
        cursor_page.sort(key=lambda it: _cur_order.get(str(it[1]).replace("_", ""), 9))
        paging["cursor"] = cursor_page[0][0]
        paging["mode"] = "cursor"
    # 2026-12-19：请求体里没有明确页码字段、只有 index 这类模糊名字时（如 ecp.sgcc.com.cn 的
    # {"index":2,"size":20}，响应里 rownum 从 21 开始说明 index 是 1 起的页码），没有其它页码线索才用它；
    # 像 creditchina 同时有 index 和 page 时，明确的 page 优先，不会被 index 抢走。
    if paging["page"] is None and not paging.get("cursor") and ambig_page:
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
                first_page_html = _read_text_if_exists(_hp)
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


# ───────────────────────── 模板（在 templates.py） ─────────────────────────
from templates import COMMON_T, COLLECT_T, RUN_CMD_T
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
    elif paging.get("cursor"):
        def _path_txt2(p):
            return ".".join(str(x) for x in p) if isinstance(p, (list, tuple)) else str(p)
        out.append(f"预判：识别到游标翻页（请求字段 {_path_txt2(paging.get('cursor'))}），采集时把响应里的下一页游标填回该字段。")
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
    return 0


def _write_text_atomic(path: Path, text: str) -> None:
    path = Path(path)
    tmp = path.with_name(path.name + ".tmp")
    tmp.write_text(text, encoding="utf-8")
    tmp.replace(path)


def _write_json_atomic(path: Path, obj) -> None:
    _write_text_atomic(path, json.dumps(obj, ensure_ascii=False, indent=2, default=str))


def _update_project_config(project_dir: Path, updates: dict) -> bool:
    cfg_path = Path(project_dir) / "运行代码" / "config.json"
    if not cfg_path.is_file():
        return True
    try:
        cfg = json.loads(cfg_path.read_text(encoding="utf-8"))
        if not isinstance(cfg, dict):
            return False
        cfg.update(updates)
        _write_json_atomic(cfg_path, cfg)
        return True
    except Exception:
        try:
            tmp = cfg_path.with_name(cfg_path.name + ".tmp")
            if tmp.exists():
                tmp.unlink()
        except Exception:
            pass
        return False


def set_project_end_page(project_dir: Path, end_page: int) -> bool:
    """同步结束页到脚本默认值和 config.json；写失败返回 False（不吞异常、不假装成功）。"""
    return set_project_pages(project_dir, None, end_page)


def set_project_pages(project_dir: Path, start_page: int | None, end_page: int) -> bool:
    """同步起始页/结束页到 翻页获取数据.py 与 config.json；任一写入失败返回 False。"""
    code_dir = Path(project_dir) / "运行代码"
    p = code_dir / "翻页获取数据.py"
    old_script_text = None
    try:
        if p.is_file():
            old_script_text = t = p.read_text(encoding="utf-8")
            t2 = t
            if start_page is not None:
                t2 = re.sub(r"(?m)^START_PAGE = .*$", f"START_PAGE = {int(start_page)}", t2, count=1)
            t2 = re.sub(r"(?m)^END_PAGE = .*$",
                        f"END_PAGE = {int(end_page)}  # 0 = 自动抓完全部页；默认填最大页数，可手改",
                        t2, count=1)
            if t2 != t:
                _write_text_atomic(p, t2)
    except Exception:
        try:
            tmp = p.with_name(p.name + ".tmp")
            if tmp.exists():
                tmp.unlink()
        except Exception:
            pass
        if old_script_text is not None:
            try:
                p.write_text(old_script_text, encoding="utf-8")
            except Exception:
                pass
        return False
    updates = {"endPage": int(end_page)}
    if start_page is not None:
        updates["startPage"] = int(start_page)
    ok_cfg = _update_project_config(project_dir, updates)
    if not ok_cfg and old_script_text is not None:
        # config 写入失败时回滚脚本，避免脚本与 config.json 各说各话
        try:
            p.write_text(old_script_text, encoding="utf-8")
        except Exception:
            pass
    return ok_cfg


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

    # 2026-12-20：结构化配置 config.json（运行代码/common.py 与 翻页获取数据.py 启动时读取覆盖代码默认值）
    sign_cfg = {
        "algo": "", "js": "", "secret": "", "header": "sign",
        "timeHeader": "timestamp", "pathHeader": "", "extraHeaders": {},
    }
    config = {
        "startPage": int(start_page), "endPage": int(end_page), "pageSize": int(page_size),
        "maxPages": 200, "resume": True,
        "pageDelay": 0.5, "pageDelayMax": 5.0,
        "wafRetryWaits": [8, 16, 30], "pageDelaySteps": [0.5, 1.0, 2.0, 4.0, 5.0],
        "search": "", "defaults": defaults,
        "bodyKind": info.get("bodyKind") or "json",
        "bodyTemplate": info.get("bodyTemplate") or {},
        "jsonFields": info.get("jsonFields") or [],
        "paging": info.get("paging") or {},
        "captcha": info.get("captcha") or {},
        "htmlSpec": info.get("htmlSpec") or {},
        "totalPath": "", "totalPagesPath": "", "pageField": "", "pageZeroBased": None,
        "outputFormats": ["json", "jsonl", "csv", "sqlite"],
        "dedupeKey": "", "cleanHtml": True,
        "requestTimeout": 30, "proxy": "",
        "extraHeaders": dict(info.get("extraHeaders") or {}),
        "extraCookies": dict(info.get("extraCookies") or {}),
        "sign": sign_cfg,
    }
    cfg_path = code_dir / "config.json"
    existing_cfg = {}
    if cfg_path.is_file():
        try:
            existing_cfg = json.loads(cfg_path.read_text(encoding="utf-8"))
            if not isinstance(existing_cfg, dict):
                raise ValueError("根不是对象")
        except Exception as exc:
            raise RuntimeError(f"已有 config.json 无法解析，请先修复或删除后再生成：{exc}") from exc
        # 重新生成：结构模板/分页按新导出更新；用户运行参数尽量保留（界面可通过结束页同步再改）
        for _pk in ("startPage", "endPage", "maxPages", "resume", "pageDelay", "pageDelayMax",
                    "wafRetryWaits", "pageDelaySteps", "search", "totalPath", "totalPagesPath",
                    "pageField", "pageZeroBased", "outputFormats", "dedupeKey", "cleanHtml",
                    "requestTimeout", "proxy", "extraHeaders", "extraCookies", "sign", "bodyKind"):
            if _pk in existing_cfg:
                config[_pk] = existing_cfg[_pk]
        if info.get("extraHeaders"):
            config["extraHeaders"] = dict(info.get("extraHeaders") or {})
        if info.get("extraCookies"):
            config["extraCookies"] = dict(info.get("extraCookies") or {})
    try:
        _write_text_atomic(cfg_path, json.dumps(config, ensure_ascii=False, indent=2, default=str))
    except Exception as exc:
        raise RuntimeError(f"写 config.json 失败：{exc}") from exc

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
    """生成后自检：把生成的采集器在独立临时输出目录里跑第 1 页（viaForm 跑 2 页）。
    绝不在正式「响应数据」目录里读写/删除任何文件；成功、失败、取消、重试都不污染正式结果。"""
    import contextlib
    import importlib.util
    import io
    import tempfile
    code_dir = Path(project_dir) / "运行代码"
    script = code_dir / "翻页获取数据.py"
    if not script.is_file():
        return {"ok": False, "how": "fail", "detail": "没有 翻页获取数据.py", "log": ""}
    buf = io.StringIO()
    writer = _TeeWriter(buf, on_output)
    old_path = list(sys.path)
    tmp_root = Path(tempfile.mkdtemp(prefix="collector-selftest-out-"))
    selftest_out = tmp_root / "响应数据"
    selftest_out.mkdir(parents=True, exist_ok=True)
    mod = None
    try:
        sys.path.insert(0, str(code_dir))
        sys.modules.pop("common", None)
        try:
            spec = importlib.util.spec_from_file_location("_selftest_collector", str(script))
            mod = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(mod)
            pg = getattr(mod, "PAGING", None) or {}
            two_pages = bool(pg.get("viaForm") and pg.get("action"))
            mod.OUTPUT_DIR = selftest_out
            mod.OUTPUT_FILE = selftest_out / "result.json"
            mod.OUTPUT_JSONL = selftest_out / "result.jsonl"
            if hasattr(mod, "CSV_FILE"):
                mod.CSV_FILE = selftest_out / "result.csv"
            if hasattr(mod, "SQLITE_FILE"):
                mod.SQLITE_FILE = selftest_out / "result.db"
            mod.RESUME = False
            mod.END_PAGE = mod.START_PAGE + (1 if two_pages else 0)
            with contextlib.redirect_stdout(writer), contextlib.redirect_stderr(writer):
                rc = mod.main()
        except Exception:
            return {"ok": False, "how": "fail", "detail": traceback.format_exc(limit=3), "log": buf.getvalue()}
        log = buf.getvalue()
        out_dir = selftest_out
        if rc == 0:
            jf = getattr(mod, "OUTPUT_FILE", out_dir / "result.json")
            try:
                if jf.exists():
                    data = json.loads(jf.read_text(encoding="utf-8"))
                    rows = data.get("rows") or []
                    if rows:
                        if two_pages:
                            actual_end = int(data.get("endPage") or 0)
                            expected_end = int(mod.START_PAGE) + 1
                            if actual_end < expected_end:
                                tail = [ln for ln in log.strip().splitlines() if ln.strip()][-4:]
                                return {"ok": False, "how": "fail",
                                        "detail": f"表单翻页自检没跑完两页（endPage={actual_end}，期望至少 {expected_end}）：" + "；".join(tail),
                                        "log": log}
                            p1 = out_dir / f"page-{mod.START_PAGE}.html"
                            p2 = out_dir / f"page-{mod.START_PAGE + 1}.html"
                            if p1.exists() and p2.exists():
                                try:
                                    same = p1.read_text(encoding="utf-8", errors="replace").strip() == p2.read_text(encoding="utf-8", errors="replace").strip()
                                except Exception:
                                    same = False
                                if same:
                                    return {"ok": False, "how": "fail", "detail": "第 2 页和第 1 页内容一样（翻页没生效）", "log": log}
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
                if p.suffix.lower() not in (".html", ".txt"):
                    continue
                try:
                    t = p.read_text(encoding="utf-8", errors="replace")
                except Exception:
                    continue
                if "$_ts" in t or "r='m'" in t or 'r="m"' in t:
                    continue
                if len(t) <= 200:
                    continue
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
        if any(k in log for k in ("验证码", "请刷新后重试", '"status":40001', '"status":10001', "验证码已失效")):
            detail += "（接口返回业务校验错误，可能需要图形验证码或有效会话，不是生成器参数问题）"
        return {"ok": False, "how": "fail", "detail": detail, "log": log}
    finally:
        sys.path[:] = old_path
        try:
            sys.modules.pop("common", None)
        except Exception:
            pass
        try:
            shutil.rmtree(tmp_root, ignore_errors=True)
        except Exception:
            pass


def selftest_with_variants(project_dir: Path, on_output=None, cancel_event=None) -> dict:
    """自检；第 1 页失败时按情况尝试 BODY_KIND 变体。
    变体试验先快照 collect/common/config 三个文件；失败、取消、异常都恢复原样，只有确认成功才保留改动。"""
    code_dir = Path(project_dir) / "运行代码"
    collect = code_dir / "翻页获取数据.py"
    common = code_dir / "common.py"
    cfg_path = code_dir / "config.json"

    def is_cancelled() -> bool:
        return bool(cancel_event is not None and cancel_event.is_set())

    def cancelled_result(base=None) -> dict:
        res = dict(base or {})
        res.update({"ok": False, "how": "fail", "detail": "已取消自检", "tried": []})
        return res

    def run_once() -> dict:
        fn = selftest
        try:
            sig = inspect.signature(fn)
            params = sig.parameters
            accepts = ("on_output" in params) or any(p.kind == p.VAR_KEYWORD for p in params.values())
        except Exception:
            accepts = True
        return fn(project_dir, on_output=on_output) if accepts else fn(project_dir)

    snapshots = {}
    for fp in (collect, common, cfg_path):
        if fp.is_file():
            try:
                snapshots[fp] = fp.read_bytes()
            except Exception:
                pass

    def restore_snapshots() -> None:
        for fp, data in snapshots.items():
            try:
                if fp.read_bytes() != data:
                    fp.write_bytes(data)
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
    try:
        collect_text = collect.read_text(encoding="utf-8")
    except Exception:
        collect_text = ""
    via_form = bool(re.search(r"""['"]viaForm['"]\s*:\s*True""", collect_text))
    if not via_form and cfg_path.is_file():
        try:
            _cfg0 = json.loads(cfg_path.read_text(encoding="utf-8"))
            _pg0 = _cfg0.get("paging") if isinstance(_cfg0, dict) else None
            if isinstance(_pg0, dict) and _pg0.get("viaForm") and _pg0.get("action"):
                via_form = True
        except Exception:
            pass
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
    current = ""
    try:
        if cfg_path.is_file():
            _cfg_cur = json.loads(cfg_path.read_text(encoding="utf-8"))
            if isinstance(_cfg_cur, dict) and _cfg_cur.get("bodyKind") in ("json", "form", "multipart"):
                current = str(_cfg_cur["bodyKind"])
    except Exception:
        current = ""
    if not current:
        try:
            m = re.search(r'(?m)^BODY_KIND = "([^"]+)"', collect.read_text(encoding="utf-8"))
            current = m.group(1) if m else "json"
        except Exception:
            return first
    # GET 接口的参数在地址里，换 BODY_KIND 没意义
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
        if cfg_path.is_file():
            cfg = json.loads(cfg_path.read_text(encoding="utf-8"))
            if not isinstance(cfg, dict):
                raise ValueError("config.json 根不是对象")
            cfg["bodyKind"] = kind
            cfg_path.write_text(json.dumps(cfg, ensure_ascii=False, indent=2), encoding="utf-8")

    tried = []
    for kind in ("json", "form", "multipart"):
        if kind == current:
            continue
        if is_cancelled():
            restore_snapshots()
            return cancelled_result(first)
        try:
            set_kind(kind)
            res = run_once()
            tried.append({"kind": kind, "ok": bool(res.get("ok")), "detail": res.get("detail", "")})
            if res.get("ok"):
                # 确认 config.json 和脚本都已是 kind；成功则保留
                res["changed"] = kind
                res["tried"] = tried
                return res
            if _selftest_failure_is_final(res):
                break
        except Exception:
            continue
    restore_snapshots()
    first["tried"] = tried
    return first

def selftest_failure_tip(st: dict) -> str:
    """自检失败后给可操作的下一步提示（界面最后一行）。"""
    text = "\n".join(str(st.get(k) or "") for k in ("detail", "log"))
    low = text.lower()
    if any(k in text for k in ("401", "sso.", "登录状态", "未登录", "Unauthorized")) or "authorization" in low:
        return ("自检失败：接口需要登录态（401/跳登录）。请确认导出时已登录并让插件导出请求头值（round.secret.json 的 "
                "clickedRequestHeaders），或在生成的 common.py 里手填 EXTRA_HEADERS（如 \"Authorization\": \"Bearer ...\"）后重试。")
    if "验证码" in text:
        return "自检失败：接口要求图形验证码或业务校验。看日志里的验证码提示，可稍后重试或手改 CAPTCHA 配置。"
    if any(k in text for k in ("403", "429", "创宇盾", "WAF", "限流", "Too Many Requests", "访问被拦截")):
        return "自检失败：被 WAF/限流拦截（403/429）。稍等一会儿再生成，或把翻页获取数据.py 里的 PAGE_DELAY / PAGE_DELAY_MAX 调大后重试。"
    if "页面上没有找到" in text and ("r='m'" in text or 'r="m"' in text or "外链脚本" in text):
        return ("自检失败：挑战页/页面没找到 r='m' 保护脚本。看日志里的 HTTP 状态：400/空页面常见于被限流、CHALLENGE_URL/PAGE_URL 不对；"
                "稍后重试或检查 common.py 的 CHALLENGE_URL / PAGE_URL。")
    if "带 P 请求仍返回" in text or "返回的不是带保护脚本的完整页面" in text:
        return "自检失败：挑战/加载页面没返回 200 完整页面。检查 common.py 的 CHALLENGE_URL / PAGE_URL，或稍后重试。"
    if "接口状态码： 400" in text or "接口状态码：400" in text:
        return "自检失败：接口返回 HTTP 400（参数/表单字段或 token 可能过期，也可能站点限流）。看日志里的接口返回；可重新导出最新一轮再生成。"
    if "拿签名后的请求失败" in text or "没有捕获到接口 XHR" in text:
        return "自检失败：页面脚本没改写/没捕获到目标 XHR。确认 common.py 的 API_URL/API_MATCH 与页面请求一致，或重新导出并点开要采集的接口。"
    if "超时" in text or "Timeout" in text or "SSLError" in text or "ConnectionError" in text:
        return "自检失败：网络连接超时/SSLError。检查网络或代理后重试。"
    return "自检失败：看操作日志最后几行；按提示检查 common.py 的 CHALLENGE_URL / API_URL / EXTRA_HEADERS，或重新导出后再生成。"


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
    td = Path(tempfile.mkdtemp(prefix="collector-selftest-"))
    result_f = td / "result.json"
    log_f = td / "selftest.log"
    if getattr(sys, "frozen", False):
        cmd = [sys.executable]
    else:
        cmd = [sys.executable, "-X", "utf8", str(Path(__file__).resolve())]
    cmd += ["--selftest", str(project_dir), str(result_f), str(log_f)]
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
        try:
            shutil.rmtree(td, ignore_errors=True)
        except Exception:
            pass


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
        self._gen_queue = None
        self._gen_busy = False
        if self._task is not None:
            self._task.close()
            self._task = None

    def log(self, s: str) -> None:
        self.view.append_log(s + '\n')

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
        self.log(f'正在扫描：{folder}')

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
        if self._task is not None or self._gen_busy or self._closing:
            return
        self.generated = None
        self.view.set_runnable(False)
        raw_dir = self._selected_export_dir
        if not raw_dir or not Path(raw_dir).is_dir():
            self.log("还没有选择导出目录：先选一个导出目录（点「扫描」或「选择目录」）。")
            return
        raw_path = Path(raw_dir)
        out_raw = self.out_var.get().strip().strip('"')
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
        if start_page < 1:
            self.log("起始页格式不对：起始页请填大于等于 1 的整数。")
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
                                        "msg": "没找到导出的一轮：这个目录下面没有「导出这一轮」的文件"
                                               "（round.json，和 412.html 或 seed.html）；确认导出已经完成，或者直接选到那一轮的目录。",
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
                    msg_q.put(("log", ""))
                    for line in preflight_lines(info):
                        msg_q.put(("log", line))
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
                elif kind in ("prepare_log", "selftest_log"):
                    self.view.append_log(payload)
                elif kind == "resolved":
                    if payload.get("token") != self._gen_token:
                        continue
                    if self._gen_snapshot is not None:
                        self._gen_snapshot["round"] = payload["round"]
                        self._gen_snapshot["out"] = payload["out"]
                    if payload.get("need_show"):
                        self._show_scan_path(Path(payload["round"]))
                        self.log(f"在所选目录下找到导出的这一轮：{Path(payload['round']).name}")
                        if self._gen_snapshot is not None:
                            self._gen_snapshot["ui_round"] = self.round_var.get().strip().strip('"')
                    if payload.get("need_set_out") and not self.out_var.get().strip():
                        self.out_var.set(payload["out"])
                elif kind == "generated":
                    if payload.get("token") != self._gen_token:
                        continue
                    self.log(f"已生成：{payload['outDir']}")
                    self.log(f"  采集的接口：{payload['method']} {payload['apiUrl']}")
                    self.log(f"  运行代码/{payload['collectName']}  ← 翻页配置在这（起始页/结束页/字段；也可改 config.json）")
                    self.log(f"  运行代码/{payload['commonName']}  ← 站点常量（UA / Cookie 名 / 接口）")
                    if payload["missing"]:
                        self.log("缺：" + "、".join(payload["missing"]) + " —— 生成后要手填（common.py 顶部）")
                    self.log("自检（第 1 页）：运行中…")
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
                    self.log(f"生成失败：{payload['msg']}")
                    if payload.get("tb"):
                        self.log(payload["tb"])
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
            self.log("取消后后台任务未在 5 秒内退出，已强制解除界面等待（子进程已终止）。")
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
        self.log(reason or "正在取消生成/自检…")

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
                self.log("已取消生成/自检。")
            return
        if not payload:
            self.view.set_runnable(False)
            return
        if snap:
            if payload.get("token") != snap.get("token"):
                self.log("任务结果已过期（任务编号不一致），已忽略。")
                self.generated = None
                self.view.set_runnable(False)
                return
            cur_round = self.round_var.get().strip().strip('"')
            cur_out = self.out_var.get().strip().strip('"')
            if cur_round and snap.get("ui_round") and Path(cur_round) != Path(snap["ui_round"]):
                self.log("导出目录已变更，忽略旧任务结果。")
                self.generated = None
                self.view.set_runnable(False)
                return
            if cur_out and Path(cur_out) != Path(snap["out"]):
                self.log("输出目录已变更，忽略旧任务结果。")
                self.generated = None
                self.view.set_runnable(False)
                return
        st = payload.get("st") or {}
        out = payload["out"]
        requested_end = int(payload.get("requested_end") or 0)
        start_page = int(payload.get("start_page") or (snap or {}).get("start") or 1)
        warn_box = None
        sync_failed = False
        if st.get("ok"):
            self.log(f"自检通过（{st.get('how')}）：{st.get('detail')}")
            if st.get("changed"):
                self.log(f"  自动换成了 BODY_KIND = {st['changed']}")
            max_pages = int(st.get("maxPages") or 0)
            if max_pages > 0:
                self.log(f"  该搜索条件最大页数：{max_pages} 页")
                if requested_end == 0:
                    if set_project_end_page(Path(out), max_pages):
                        self.end_var.set(str(max_pages))
                        self.log(f"  结束页默认填入最大页数：{max_pages}（可修改）")
                    else:
                        sync_failed = True
                        self.log("  结束页同步失败：config.json 或脚本不可写，未把结束页写入最大页数；「运行采集」已禁用。")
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
            self._generated_start = start_page
            self._generated_end = (max_pages if (requested_end == 0 and max_pages > 0 and not sync_failed)
                                   else (requested_end if requested_end else 0))
        else:
            self.log(f"自检失败：{st.get('detail')}")
            if st.get("tried"):
                self.log("  试过：" + "、".join(f"{t['kind']}(\u2713)" if t["ok"] else f"{t['kind']}(\u2717)" for t in st["tried"]))
            tip = selftest_failure_tip(st)
        if st.get("ok") and not sync_failed:
            self.generated = Path(out)
            self.view.set_runnable(True)
            self.log(f"  {tip}")
            self.log("生成完成，可以点击「运行采集」。" + ("（注意上面的结束页提醒）" if warn_box else ""))
        elif st.get("ok") and sync_failed:
            self.generated = None
            self.view.set_runnable(False)
            self.log("生成完成，但结束页配置写入失败：「运行采集」按钮已禁用；请修复文件权限或手动修改 config.json/脚本后重新生成。")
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
        # 运行前按界面输入统一校验并同步起始页/结束页（生成后改过输入框也生效）
        try:
            start_page = int(self.start_var.get() or 1)
        except ValueError:
            self.log("起始页格式不对：起始页请填大于等于 1 的整数，未启动采集。")
            return
        end_raw = self.end_var.get().strip()
        end_page = 0
        if end_raw and end_raw not in ("0", "自动"):
            try:
                end_page = int(end_raw)
            except ValueError:
                self.log("结束页格式不对：结束页请填正整数，留空或 0 表示自动，未启动采集。")
                return
            if end_page < 0:
                end_page = 0
        if start_page < 1 or (end_page and end_page < start_page):
            self.log(f"页码范围不对：起始页 {start_page}，结束页 {end_page}（结束页需为 0 或不小于起始页），未启动采集。")
            return
        if start_page != self._generated_start or end_page != self._generated_end:
            if not set_project_pages(self.generated, start_page, end_page):
                self.log("同步起始页/结束页失败：config.json 或脚本不可写，未启动采集。")
                return
            self._generated_start = start_page
            self._generated_end = end_page
            self.log(f"已按界面输入同步页码：起始页 {start_page}，结束页 {end_page if end_page else '自动'}")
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
            self.view.append_log(text)
        if code is None:
            self._task_poll = self.root.after(80, self._poll_task)
            return
        try:
            task.close()
        finally:
            self._task = None
            self.view.set_running(False)
        if self.text.get('end-2c', 'end-1c') != '\n':
            self.view.append_log('\n')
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
        return 0 if st.get("ok") else 1
    if argv[0] == "--selftest" and len(argv) >= 3:
        # 子进程自检入口：--selftest <项目目录> <结果JSON> [日志文件]
        project_dir = Path(argv[1])
        result_path = Path(argv[2])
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
            st = selftest_with_variants(project_dir, on_output=_emit)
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
        code_dir = Path(argv[1]) / "运行代码"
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
