# -*- coding: utf-8 -*-
"""翻页获取接口数据：JSON 响应存 ../响应数据/result.json（每抓到一页就原子更新一次，
中途停止也保留已完成页）；响应是 HTML 时同时保存 page-N.html，如果导出的第 1 页 HTML
认出了列表结构（HTML_SPEC），会按同一结构解析每条记录写入 result.json；认不出列表结构
或响应是纯文本时只按 page-N.html（或 page-N.txt）原样保存。由「生成采集器」生成。"""
import csv
import hashlib
import html as html_lib
import json
import random
import re
import sqlite3
import sys
import time
import urllib.parse
from pathlib import Path

from common import (API_MATCH, error_code, API_URL, EXTRA_HEADERS, FORM_CIPHER, HTTP_METHOD, PAGE_URL, REQUEST_TIMEOUT, RUNTIME_CONFIG, WRAPPED_XHR, api_headers, apply_extra_cookies, cipher_decrypt_response, cipher_encrypt_body, direct_fetch, document_headers, export_decrypted, finish_xhr_in_iv8,
                    get_token, get_token_async, html_form_list, http_get, http_post, is_full_html,
                    open_html_context, prepare_round, set_session_cookie, sync_ctx_cookies)

OUTPUT_DIR = Path(__file__).resolve().parent.parent / "响应数据"

# ==================== 配置区 ====================
START_PAGE = __START_PAGE__
END_PAGE = __END_PAGE__                      # 0 = 自动抓完全部页（到最大页数/空页自动停）；手改数字可限制最大页
RESUME = __RESUME__                     # True：result.json 没抓完（endPage 小于目标结束页）时从下一页继续；False：每次从头抓
MAX_PAGES = __MAX_PAGES__                   # 自动模式安全上限（防止接口异常时无限翻页）
TOTAL_PATH = ""                   # 可选手填：总数路径（如 "data.shopCount" 或 ["data","total"]）；留空自动识别
TOTAL_PAGES_PATH = ""             # 可选手填：总页数路径（如 "data.totalPages"）
PAGE_FIELD = ""                   # 可选手填：页码字段路径（覆盖 PAGING.page，如 "criteriaJson.pageIndex"）
PAGE_ZERO_BASED = None            # 可选手填：True=页码从 0 开始，False=从 1 开始，None=自动
PAGE_SIZE = __PAGE_SIZE__
PAGE_DELAY = 0.5                  # 每页间隔秒数（另有 0~0.5s 随机抖动）；被 WAF 限流时自动上调
PAGE_DELAY_MAX = 5.0              # 自适应测试时翻页间隔的上限（秒）
PAGE_DELAY_STEPS = (0.5, 1.0, 2.0, 4.0, 5.0)  # 限流后自动测试的间隔阶梯
WAF_RETRY_WAITS = (8, 16, 30)     # 收到 WAF 403/429 拦截后的等待重试秒数
SEARCH = ""
DEFAULTS = __DEFAULTS__
__CONFIG_NOTE__

OUTPUT_FILE = OUTPUT_DIR / "result.json"
OUTPUT_JSONL = OUTPUT_DIR / "result.jsonl"   # 每页追加写入（每行一条 JSON 记录）；result.json 仍是完整汇总
BODY_FIELDS = __BODY_FIELDS__
BODY_KIND = __BODY_KIND__
BODY_TEMPLATE = __BODY_TEMPLATE__
JSON_FIELDS = __JSON_FIELDS__
PAGING = __PAGING__
CAPTCHA = __CAPTCHA__
HTML_SPEC = __HTML_SPEC__
IMAGE_SPEC = __IMAGE_SPEC__

# ==================== 输出 / 去重 / 运维配置（可被 config.json 覆盖） ====================
OUTPUT_FORMATS = __OUTPUT_FORMATS__  # 可选：json/jsonl/csv/sqlite；result.json 总是写（断点续采依赖）
CSV_FILE = OUTPUT_DIR / "result.csv"
SQLITE_FILE = OUTPUT_DIR / "result.db"
DEDUPE_KEY = __DEDUPE_KEY__                  # 跨页去重字段（点号路径，如 "id"/"data.id"/"url"）；留空 JSON 接口不去重
CLEAN_HTML = __CLEAN_HTML__                # CSV/SQLite 输出时清洗字段里的 HTML 标签
RUN_FINGERPRINT = ""             # 运行配置指纹（用于断点续采校验，运行时自动算）

CONFIG_FILE = Path(__file__).resolve().parent / "config.json"
_cfg = RUNTIME_CONFIG or {}
if "startPage" in _cfg:
    START_PAGE = _cfg["startPage"]
if "endPage" in _cfg:
    END_PAGE = _cfg["endPage"]
if "pageSize" in _cfg:
    PAGE_SIZE = _cfg["pageSize"]
if "maxPages" in _cfg:
    MAX_PAGES = _cfg["maxPages"]
if MAX_PAGES <= 0:
    MAX_PAGES = 200
if "resume" in _cfg:
    RESUME = _cfg["resume"]
if "pageDelay" in _cfg:
    PAGE_DELAY = float(_cfg["pageDelay"])
if "pageDelayMax" in _cfg:
    PAGE_DELAY_MAX = float(_cfg["pageDelayMax"])
if "wafRetryWaits" in _cfg:
    WAF_RETRY_WAITS = tuple(_cfg["wafRetryWaits"])
if "pageDelaySteps" in _cfg:
    PAGE_DELAY_STEPS = tuple(float(x) for x in _cfg["pageDelaySteps"])
if "search" in _cfg:
    SEARCH = _cfg["search"]
if "defaults" in _cfg:
    DEFAULTS = _cfg["defaults"]
if "bodyKind" in _cfg:
    BODY_KIND = _cfg["bodyKind"]
if "bodyTemplate" in _cfg:
    BODY_TEMPLATE = _cfg["bodyTemplate"]
if "jsonFields" in _cfg:
    JSON_FIELDS = list(_cfg["jsonFields"])
if "paging" in _cfg:
    PAGING = _cfg["paging"]
if "captcha" in _cfg:
    CAPTCHA = _cfg["captcha"]
if "htmlSpec" in _cfg:
    HTML_SPEC = _cfg["htmlSpec"]
if "imageSpec" in _cfg:
    IMAGE_SPEC = _cfg["imageSpec"]
if "totalPath" in _cfg:
    TOTAL_PATH = _cfg["totalPath"]
if "totalPagesPath" in _cfg:
    TOTAL_PAGES_PATH = _cfg["totalPagesPath"]
if "pageField" in _cfg:
    PAGE_FIELD = _cfg["pageField"]
if "pageZeroBased" in _cfg:
    PAGE_ZERO_BASED = _cfg["pageZeroBased"]
if "outputFormats" in _cfg:
    OUTPUT_FORMATS = list(_cfg["outputFormats"])
if "dedupeKey" in _cfg:
    DEDUPE_KEY = _cfg["dedupeKey"]
if "cleanHtml" in _cfg:
    CLEAN_HTML = _cfg["cleanHtml"]

__HTML_LIB__


def _dig(obj, path):
    cur = obj
    for k in path:
        if isinstance(cur, list) and isinstance(k, int):
            cur = cur[k]
        else:
            cur = cur[k]
    return cur


def _set_path(obj, path, value):
    cur = obj
    for k in path[:-1]:
        if isinstance(cur, list) and isinstance(k, int):
            cur = cur[k]
        else:
            cur = cur[k]
    last = path[-1]
    if isinstance(cur, list) and isinstance(last, int):
        cur[last] = value
    else:
        cur[last] = value


def _parse_path(path):
    if isinstance(path, str):
        return [p for p in re.split(r"[.\[\]]+", path) if p != ""]
    return list(path or [])


def _dig_any(obj, path):
    if isinstance(path, str):
        if not path.strip():
            return None
        path = _parse_path(path)
    cur = obj
    for p in path or []:
        if isinstance(cur, dict):
            if p not in cur:
                return None
            cur = cur[p]
        elif isinstance(cur, list) and str(p).isdigit() and int(p) < len(cur):
            cur = cur[int(p)]
        else:
            return None
    return cur


def _effective_paging():
    pg = dict(PAGING or {})
    if PAGE_FIELD:
        pg["page"] = _parse_path(PAGE_FIELD)
        if not pg.get("mode"):
            pg["mode"] = "index"
    if PAGE_ZERO_BASED is not None:
        pg["zeroBased"] = bool(PAGE_ZERO_BASED)
    return pg


def build_body(page, page_size, cursor=None):
    """按导出样例的请求体模板改分页/搜索字段（page 从 START_PAGE 起）。

    分页字段路径在 PAGING 里（如 ["criteriaJson","pageIndex"]）；JSON_FIELDS 里的字段
    是嵌了 JSON 字符串的（如 criteriaJson），改完再转回字符串。
    """
    body = json.loads(json.dumps(BODY_TEMPLATE or {}))
    if isinstance(body, dict):
        for k, v in (DEFAULTS or {}).items():
            body.setdefault(k, v)
    size = int(page_size)
    pg = _effective_paging()
    if pg.get("page"):
        if pg.get("mode") == "offset":
            value = (page - 1) * size + int(pg.get("offsetBase") or 0)
        else:
            value = (page - 1) if pg.get("zeroBased") else page
        _set_path(body, pg["page"], value)
    if pg.get("size"):
        _set_path(body, pg["size"], size)
    if SEARCH and pg.get("search"):
        _set_path(body, pg["search"], SEARCH)
    if cursor is not None and pg.get("cursor"):
        try:
            _set_path(body, pg["cursor"], cursor)
        except Exception:
            pass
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


def build_page_request_url(page, page_size, total_count=None):
    """记录区间翻页（如 TRS jpage dataproxy.jsp）：按页面 jpage 的 groupSize 取一组记录
    （startrecord/endrecord/perpage 拼到 URL query，保护脚本会现场加密成动态参数）。
    目标页的数据再从这组记录里按页切片；没有 groupSize 时按页取。"""
    pg = _effective_paging()
    path_template = pg.get("urlPathTemplate")
    if isinstance(path_template, str) and "{page}" in path_template:
        try:
            page_i = int(page)
            if page_i > 0:
                sp = urllib.parse.urlsplit(API_URL)
                return urllib.parse.urlunsplit(sp._replace(path=path_template.replace("{page}", str(page_i))))
        except Exception:
            pass
    rr = pg.get("recordRange") if isinstance(pg.get("recordRange"), dict) else None
    if pg.get("mode") != "record_range" or not rr:
        return ""
    size = int(page_size or 0) or int(pg.get("perPage") or 0)
    if size <= 0:
        return ""
    group_size = int(pg.get("groupSize") or 1)
    page_i = int(page)
    if group_size > 1:
        group_id = (page_i - 1) // group_size + 1
        gp_start_page = (group_id - 1) * group_size + 1
        gp_end_page = group_id * group_size
        total_pages = pg.get("totalPages") or 0
        if total_pages:
            try:
                gp_end_page = min(gp_end_page, int(total_pages))
            except Exception:
                pass
        start = (gp_start_page - 1) * size + 1
        end = gp_end_page * size
    else:
        start = (page_i - 1) * size + 1
        end = page_i * size
    if isinstance(total_count, int) and total_count > 0:
        end = min(end, total_count)
    vals = [(str(rr.get("start") or "startrecord"), start),
            (str(rr.get("end") or "endrecord"), end),
            (str(rr.get("per") or "perpage"), size)]
    sp = urllib.parse.urlsplit(API_URL)
    _names = {x[0] for x in vals}
    q = [(k, v) for k, v in urllib.parse.parse_qsl(sp.query, keep_blank_values=True) if k not in _names]
    q.extend([(k, str(v)) for k, v in vals])
    return urllib.parse.urlunsplit(sp._replace(query=urllib.parse.urlencode(q)))


def api_target_url():
    """当前页实际请求地址：记录区间翻页由主循环设置 API_URL_OVERRIDE；否则用站点常量 API_URL。"""
    return globals().get("API_URL_OVERRIDE") or API_URL


def build_paging_body(fields, page, page_size):
    """表单翻页：用结果页里翻页表单的字段（含最新 __RequestVerificationToken 等），改页码/每页条数。"""
    body = dict(fields or {})
    pg = _effective_paging()
    size = int(page_size)
    if pg.get("page"):
        if pg.get("mode") == "offset":
            value = (page - 1) * size + int(pg.get("offsetBase") or 0)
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
    _eh_map = {}
    if isinstance(eh, dict):
        for k, v in eh.items():
            _put(k, v)
            _eh_map[str(k).lower()] = str(v)
    elif isinstance(eh, list):
        for k, v in eh:
            _put(k, v)
            _eh_map[str(k).lower()] = str(v)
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
        _put(str(ek), str(ev))
    # 2026-12-20：插件导出的点击请求头值（Authorization/EncryptAesKey/language 等），最后合并（优先于页面默认头）。
    # 2026-12-24：本次签名引擎算出的头（名字不限），以及页面 XHR 现场带上的 sign/timestamp，都不能用导出里的旧值覆盖。
    _signed = {str(k).lower() for k in (req.get("extraHeaders") or {})}
    for ek, ev in (EXTRA_HEADERS or {}).items():
        low = str(ek).lower()
        if low in _signed or (low in ("sign", "signature", "x-sign", "timestamp") and _eh_map.get(low)):
            continue
        _put(ek, ev)
    apply_extra_cookies(session)
    return url, headers


def _send_captured_http(session, req, url, headers):
    if req.get("method") == "GET":
        return http_get(session, url, headers=headers, timeout=REQUEST_TIMEOUT)
    if BODY_KIND == "multipart":
        for hk in list(headers):
            if hk.lower() == "content-type":
                del headers[hk]
        body_obj = req.get("body_obj") or {}
        files = {k: (None, v if isinstance(v, str) else json.dumps(v, ensure_ascii=False))
                 for k, v in (body_obj.items() if isinstance(body_obj, dict) else [])}
        return http_post(session, url, files=files, headers=headers, timeout=REQUEST_TIMEOUT)
    if BODY_KIND == "form":
        for hk in list(headers):
            if hk.lower() == "content-type":
                del headers[hk]
        headers["Content-Type"] = "application/x-www-form-urlencoded"
        return http_post(session, url, data=req["body"].encode("utf-8"), headers=headers, timeout=REQUEST_TIMEOUT)
    return http_post(session, url, data=(req["body"] if isinstance(req["body"], str) else json.dumps(req["body"])).encode("utf-8"),
                     headers=headers, timeout=REQUEST_TIMEOUT)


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
                     headers=_captcha_headers("prime", ref), timeout=REQUEST_TIMEOUT)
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
            rg = http_get(session, get_url0 + seed, headers=_captcha_headers("nav"), timeout=REQUEST_TIMEOUT)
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
                               headers=_captcha_headers("json", ref), timeout=REQUEST_TIMEOUT)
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

__PICKING_LIB__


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


def fetch_page_resp(session, ctx, body, referer, page_doc_url=None, paging_action=None, request_url=None, api_match=None):
    """发一页请求；导出件带解密函数时，返回的响应已经解密。"""
    resp = _send_page_request(session, ctx, body, referer, page_doc_url, paging_action, request_url, api_match)
    return export_decrypted(resp, paging_action or request_url or api_target_url())


def _send_page_request(session, ctx, body, referer, page_doc_url, paging_action, request_url, api_match):
    _target_url = request_url or api_target_url()
    if api_match is None:
        try:
            api_match = urllib.parse.urlsplit(_target_url).path or API_MATCH
        except Exception:
            api_match = API_MATCH
    if FORM_CIPHER:
        # 2026-12-23 psbc：请求明文模板用页面 SM4/SM2 加密成 chipherData/chipherKey，响应解回明文 JSON
        enc_body, cipher_key = cipher_encrypt_body(body, ctx)
        if ctx is None:
            resp = direct_fetch(session, enc_body, referer=(page_doc_url or referer),
                                api_url=(paging_action or _target_url))
        elif paging_action:
            req, _xid = get_token_async(ctx, enc_body, page_doc_url, api_url=paging_action, api_match=paging_action)
            resp = send_captured(session, req, urllib.parse.urljoin(page_doc_url, req["url"]))
        else:
            req, _xid = get_token_async(ctx, enc_body, referer, api_url=_target_url, api_match=api_match)
            resp = send_captured(session, req)
        return cipher_decrypt_response(resp, cipher_key, ctx)
    if ctx is None:
        # 纯加速乐站点：没有瑞数页面脚本改写 XHR，按模板直接发请求
        return direct_fetch(session, body, referer=(page_doc_url or referer),
                            api_url=(paging_action or _target_url))
    if paging_action:
        if WRAPPED_XHR:
            req, xid = get_token_async(ctx, body, page_doc_url, api_url=paging_action, api_match=paging_action)
            return send_captured_wrapped(session, ctx, req, urllib.parse.urljoin(page_doc_url, req["url"]), xid)
        req = get_token(ctx, body, page_doc_url, api_url=paging_action, api_match=paging_action)
        return send_captured(session, req, urllib.parse.urljoin(page_doc_url, req["url"]))
    if WRAPPED_XHR:
        req, xid = get_token_async(ctx, body, referer, api_url=_target_url, api_match=api_match)
        return send_captured_wrapped(session, ctx, req, None, xid)
    req = get_token(ctx, body, referer, api_url=_target_url, api_match=api_match)
    return send_captured(session, req)


def fetch_page_with_retry(session, ctx, body, referer, page_doc_url=None, paging_action=None, request_url=None, api_match=None):
    resp = fetch_page_resp(session, ctx, body, referer, page_doc_url, paging_action, request_url, api_match)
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
                resp = fetch_page_resp(session, ctx, body, referer, page_doc_url, paging_action, request_url, api_match)
            except Exception as exc:
                print("WAF 重试请求失败：", exc)
                break
            if not is_waf_block(resp):
                print(f"重试成功，后续翻页间隔使用 {get_page_delay():g} 秒")
                break
        if is_waf_block(resp):
            print("重试多次后仍被 WAF 拦截，建议稍后再跑或把 PAGE_DELAY_MAX 调大")
    return resp


def config_fingerprint():
    """运行配置指纹（v2）：对“实际生效”的请求体/分页/搜索/去重/HTML 结构做规范化后取哈希。
    用 build_body 在第 4 页探测一次，模板里会被覆盖的初始页码不改变指纹；DEFAULTS / PAGE_FIELD /
    PAGE_ZERO_BASED / DEDUPE_KEY 等实际影响结果的配置都会改变指纹。"""
    try:
        _probe_body = build_body(4, PAGE_SIZE, cursor="__CURSOR__")
    except Exception:
        _probe_body = BODY_TEMPLATE
    src = {"version": 2, "apiUrl": API_URL, "method": HTTP_METHOD, "bodyKind": BODY_KIND,
           "body": _probe_body, "jsonFields": JSON_FIELDS, "paging": _effective_paging(),
           "search": SEARCH, "pageSize": PAGE_SIZE, "htmlSpec": HTML_SPEC, "imageSpec": IMAGE_SPEC,
           "defaults": DEFAULTS, "dedupeKey": DEDUPE_KEY}
    try:
        raw = json.dumps(src, sort_keys=True, ensure_ascii=False, default=str)
    except Exception:
        raw = repr(src)
    return hashlib.sha1(raw.encode("utf-8")).hexdigest()[:16]


__WRITER_LIB__

# 本地结果存储：旧版接口仅负责从当前项目读取输出路径和偏好。
_STORE = ResultStore()
_CSV_HEADERS = _STORE.columns
_rebuild_formats = _STORE.rebuild
_count_check = count_state


def _clean_cell(val):
    return clean_cell(val, CLEAN_HTML)


def _flatten_row(row, prefix=""):
    return flatten_row(row, prefix, CLEAN_HTML)


def _sqlite_payloads(rows):
    return list(sqlite_payloads(rows, CLEAN_HTML))


def _export_paths():
    return {"jsonl": OUTPUT_JSONL, "csv": CSV_FILE, "sqlite": SQLITE_FILE}


def _save_formats(rows, selected=None, new_rows=None, reset=False):
    return _STORE.export(_export_paths(), rows, OUTPUT_FORMATS, CLEAN_HTML,
                         selected=selected, new_rows=new_rows, reset=reset)


def _write_jsonl_output(rows):
    return _save_formats(rows, ("jsonl",))


def _write_extra_outputs(rows):
    return _save_formats(rows, ("csv", "sqlite"))


def _write_derived_outputs(rows):
    return _save_formats(rows, reset=True)


def _append_derived_outputs(new_rows, all_rows):
    return _save_formats(all_rows, new_rows=new_rows)


def _row_dedupe_key(row):
    if not DEDUPE_KEY or not isinstance(row, dict):
        return None
    v = _dig_any(row, DEDUPE_KEY)
    if v is None or (isinstance(v, str) and not v.strip()):
        return None
    if isinstance(v, (dict, list)):
        return ("k", json.dumps(v, ensure_ascii=False, sort_keys=True))
    return ("k", str(v))


def _response_raw(resp):
    try:
        c = getattr(resp, "content", None)
        if isinstance(c, (bytes, bytearray)):
            return bytes(c)
    except Exception:
        pass
    return None


def _decode_resp_text(resp, raw=None):
    """响应文本兜底解码：requests 在 HTML 没写 charset 时会按 ISO-8859-1 解成乱码，
    这里按 <meta charset> / UTF-8 / GB18030 重新解码。"""
    enc = getattr(resp, "encoding", None)
    if raw is not None and (not enc or str(enc).lower() in ("iso-8859-1", "latin-1")):
        m = re.search(br'<meta[^>]+charset\s*=\s*["\']?\s*([\w-]+)', raw[:4096], re.I)
        if m:
            try:
                return raw.decode(m.group(1).decode("ascii", "ignore"), errors="replace")
            except Exception:
                pass
        for cand in ("utf-8-sig", "gb18030"):
            try:
                return raw.decode(cand)
            except Exception:
                continue
        return raw.decode("utf-8", errors="replace")
    try:
        return resp.text or ""
    except Exception:
        return ""


def _is_binary_resp(resp, ctype, raw):
    low = (ctype or "").lower()
    if any(x in low for x in ("protobuf", "octet-stream", "image/", "audio/", "video/", "application/pdf",
                              "application/zip", "application/wasm", "font/")):
        return True
    if raw is not None and b"\x00" in raw[:512] and not any(x in low for x in ("text/", "json", "xml", "javascript")):
        return True
    return False


_IMAGE_URL_RE = re.compile(r"\.(?:jpe?g|png|gif|webp|bmp|svg)(?:[?#]|$)", re.I)
_IMAGE_KEY_RE = re.compile(r"image|img|pic|picture|photo|cover|thumb", re.I)


def _runtime_image_urls(payload, spec):
    """从图片型 JSON 响应里取图片地址（优先 IMAGE_SPEC 的 urlPath，否则按字段名/后缀找）。"""
    urls = []
    path = (spec or {}).get("urlPath") if isinstance(spec, dict) else None
    if path:
        val = _dig_any(payload, path)
        if isinstance(val, str) and val.strip():
            urls = [val.strip()]
        elif isinstance(val, list):
            urls = [x.strip() for x in val if isinstance(x, str) and x.strip()]
    if urls:
        return urls

    def is_img(v):
        if not isinstance(v, str):
            return False
        s = v.strip()
        return bool(s and len(s) <= 2000 and _IMAGE_URL_RE.search(s) and s.startswith(("http://", "https://", "//", "/")))

    def walk(obj, depth=0):
        if depth > 5 or not isinstance(obj, dict):
            return
        for k, v in obj.items():
            kl = re.sub(r"[^a-z0-9]", "", str(k).lower())
            if isinstance(v, str) and is_img(v) and (_IMAGE_KEY_RE.search(kl) or _IMAGE_URL_RE.search(v)):
                urls.append(v.strip())
            elif isinstance(v, list):
                if v and all(is_img(x) for x in v) and _IMAGE_KEY_RE.search(kl):
                    urls.extend(x.strip() for x in v)
            elif isinstance(v, dict):
                walk(v, depth + 1)

    walk(payload)
    return list(dict.fromkeys(urls))


def _runtime_scalar_items(payload, spec):
    """图片页附带的标量记录列表（如学生 ID 数组），返回 (items, 字段名)。"""
    if not isinstance(spec, dict):
        spec = {}
    path = spec.get("itemsPath")
    field = spec.get("itemField")
    val = _dig_any(payload, path) if path else None
    if isinstance(val, list) and val and all(isinstance(x, (str, int, float)) and not isinstance(x, bool) for x in val):
        return val, field or "id"
    best = None

    def walk(obj, depth=0):
        nonlocal best
        if depth > 5 or not isinstance(obj, dict):
            return
        for k, v in obj.items():
            kl = re.sub(r"[^a-z0-9]", "", str(k).lower())
            if isinstance(v, list) and v and all(isinstance(x, (str, int, float)) and not isinstance(x, bool) for x in v):
                sc = 10 if kl in ("list", "ids", "idlist", "studentids", "items", "values") else 0
                cand = (sc, len(v), k, v)
                if best is None or cand[:2] > best[:2]:
                    best = cand
            elif isinstance(v, dict):
                walk(v, depth + 1)

    walk(payload)
    if best and best[0] >= 10:
        return list(best[3]), field or str(best[2])
    return [], field or "id"


def _image_ext_from_resp(data, ctype, url):
    if data:
        if data.startswith(b"\x89PNG\r\n\x1a\n"):
            return ".png"
        if data.startswith(b"\xff\xd8\xff"):
            return ".jpg"
        if data[:6] in (b"GIF87a", b"GIF89a"):
            return ".gif"
        if data[:4] == b"RIFF" and data[8:12] == b"WEBP":
            return ".webp"
        if data[:2] == b"BM":
            return ".bmp"
    ct = (ctype or "").lower()
    for mime, ext in (("image/png", ".png"), ("image/jpeg", ".jpg"), ("image/jpg", ".jpg"), ("image/gif", ".gif"),
                      ("image/webp", ".webp"), ("image/bmp", ".bmp"), ("image/svg+xml", ".svg")):
        if mime in ct:
            return ext
    path = urllib.parse.urlparse(str(url or "")).path.lower()
    m = re.search(r"\.(jpe?g|png|gif|webp|bmp|svg)$", path)
    if m:
        return "." + ("jpg" if m.group(1) == "jpeg" else m.group(1))
    return ".img"


def _download_runtime_image(session, image_url, page, suffix=""):
    """下载图片型接口返回的图片到 响应数据/images/；失败只提醒，保留 imageUrl 继续采集。"""
    full = urllib.parse.urljoin(API_URL or PAGE_URL, str(image_url))
    headers = {
        "User-Agent": api_headers(PAGE_URL).get("User-Agent", ""),
        "Accept": "image/avif,image/webp,image/apng,image/*,*/*;q=0.8",
        "Referer": PAGE_URL,
    }
    try:
        resp = http_get(session, full, headers=headers, timeout=REQUEST_TIMEOUT)
    except Exception as exc:
        print(f"提醒：第 {page} 页图片下载出错（{image_url}）：{exc}")
        return ""
    if getattr(resp, "status_code", 0) != 200:
        print(f"提醒：第 {page} 页图片下载失败（HTTP {getattr(resp, 'status_code', '?')}）：{image_url}")
        return ""
    data = _response_raw(resp)
    if not data:
        try:
            data = bytes(resp.content) if getattr(resp, "content", None) is not None else b""
        except Exception:
            data = b""
    if not data:
        print(f"提醒：第 {page} 页图片为空：{image_url}")
        return ""
    ext = _image_ext_from_resp(data, (getattr(resp, "headers", {}) or {}).get("content-type", ""), image_url)
    out_dir = OUTPUT_DIR / "images"
    out_dir.mkdir(parents=True, exist_ok=True)
    fname = f"page-{page}{suffix}{ext}"
    out_path = out_dir / fname
    tmp = out_path.with_name(out_path.name + ".tmp")
    tmp.write_bytes(data)
    tmp.replace(out_path)
    return f"images/{fname}"


def _build_image_rows(payload, page, spec, session):
    """图片型响应生成对象行：每条标量记录一行（如学生 ID），或每页一行，都带 imageUrl / imageFile。"""
    urls = _runtime_image_urls(payload, spec)
    if not urls:
        return []
    saved = []
    for i, u in enumerate(urls[:8]):
        suffix = "" if len(urls) == 1 else f"-{i + 1}"
        saved.append(_download_runtime_image(session, u, page, suffix))
    first_url = urls[0]
    first_file = saved[0] if saved else ""
    items, field = _runtime_scalar_items(payload, spec)
    rows = []
    if items:
        for it in items:
            row = {field: it, "page": page, "imageUrl": first_url, "imageFile": first_file}
            if len(urls) > 1:
                row["imageUrls"] = urls
                row["imageFiles"] = saved
            rows.append(row)
    else:
        row = {"page": page, "imageUrl": first_url, "imageFile": first_file}
        if len(urls) > 1:
            row["imageUrls"] = urls
            row["imageFiles"] = saved
        rows = [row]
    if first_file:
        print(f"第 {page} 页图片已保存：{first_file}（本页 {len(rows)} 条）")
    else:
        print(f"提醒：第 {page} 页图片未保存，已保留 imageUrl：{first_url}")
    return rows


def write_result(all_rows, total_count, last_page, next_cursor=None, completed=False,
                 new_rows=None, reset_derived=False, next_page_url=None, page_url=None, progress=None):
    metadata = {"totalCount": total_count, "startPage": START_PAGE, "endPage": int(last_page),
                "pageSize": PAGE_SIZE, "search": SEARCH, "completed": bool(completed), "nextCursor": next_cursor}
    if progress is not None:
        metadata.update(progress.metadata())
    if next_page_url is not None:
        metadata["nextPageUrl"] = next_page_url
    if page_url is not None:
        metadata["pageUrl"] = page_url
    if RUN_FINGERPRINT:
        metadata["configHash"] = RUN_FINGERPRINT
    state, errors = _STORE.commit(OUTPUT_FILE, _export_paths(), all_rows, metadata, OUTPUT_FORMATS, CLEAN_HTML,
                                  new_rows=new_rows, reset=reset_derived)
    if progress is not None and progress.status == "range_complete":
        print("提示：仅核对所选范围，不能据此确认全量条数。")
    elif state == "different":
        print(f"提醒：已保存 {len(all_rows)} 条，声明总数为 {total_count}。仅选择部分页时条数可能不同，请核对范围。")
    elif state == "equal":
        print("已保存行数与声明总数相同，仅核对数量，未核验逐条完整性。")
    elif state == "unknown":
        print("未获得有效总数，无法核对全量条数。")
    return errors


def _html_row_key(row):
    url = str(row.get("url") or "")
    title = str(row.get("title") or "")
    if url:
        return ("html", url, title)
    return ("html", "", title, str(row.get("date") or ""), str(row.get("summary") or ""))


SELFTEST_MODE = False
DATA_FAILURE = None
RUN_REPORT = {}   # 本次运行的状态（HTTP 状态、失败原因、写盘错误、总页数…），自检直接读


def _data_failure(code, page):
    global DATA_FAILURE
    message = f"第 {page} 页：{PAGE_ERRORS[code]}"
    DATA_FAILURE = {"ok": False, "how": "fail", "dataCode": code, "detail": message}
    print("数据核对失败：" + message)
    return 7


def main():
    global RUN_FINGERPRINT, DATA_FAILURE
    DATA_FAILURE = None
    RUN_REPORT.clear()
    RUN_FINGERPRINT = config_fingerprint()
    # ── 1) 配置校验：非法范围直接退出，不创建/覆盖任何输出 ──
    try:
        start_page_i = int(START_PAGE)
        end_page_i = int(END_PAGE or 0)
        page_size_i = int(PAGE_SIZE)
    except Exception:
        print("配置错误：startPage / endPage / pageSize 必须是整数")
        return 2
    if start_page_i < 1 or page_size_i <= 0 or (end_page_i and end_page_i < start_page_i):
        print(f"配置错误：startPage={start_page_i} endPage={end_page_i} pageSize={page_size_i}（要求 startPage>=1、pageSize>0、endPage==0 或 endPage>=startPage）")
        return 2
    try:
        max_pages_i = int(MAX_PAGES)
    except Exception:
        max_pages_i = 200
    if max_pages_i <= 0:
        max_pages_i = 200
    if max_pages_i != int(MAX_PAGES or 0):
        print(f"提示：maxPages={MAX_PAGES} 无效或表示不限制，已按默认安全上限 {max_pages_i} 处理")
    if end_page_i and max_pages_i < end_page_i - start_page_i + 1:
        # 2026-12-24：显式指定的结束页（如维普页面显示 250 页）不能被默认 200 页安全上限截断。
        max_pages_i = end_page_i - start_page_i + 1

    all_rows = []
    seen_row_keys = set()
    total_count = None
    html_files = []
    known_total = None
    resume_from = None
    output_errors = []
    RUN_REPORT["writeErrors"] = output_errors
    run_t0 = time.monotonic()
    pages_done = 0
    html_spec = HTML_SPEC if isinstance(HTML_SPEC, dict) and HTML_SPEC else None
    html_spec_checked = bool(html_spec)
    cursor_value = None
    _pg_eff = _effective_paging()
    _cursor_mode = bool(_pg_eff.get("cursor") and (_pg_eff.get("mode") == "cursor" or not _pg_eff.get("page")))
    _via_form_mode = bool(_pg_eff.get("viaForm") and _pg_eff.get("action"))
    pageable = bool(_pg_eff.get("page") or _cursor_mode or _via_form_mode or _pg_eff.get("mode") == "record_range")
    last_committed_page = start_page_i - 1
    derived_ready = False
    resume_next_url = ""
    resume_page_url = ""

    # ── 2) 断点续采：必须指纹、起始页、数据类型、游标都匹配；旧结果缺指纹不合并 ──
    if RESUME and OUTPUT_FILE.is_file():
        try:
            previous_stamp = file_stamp(OUTPUT_FILE)
            prev = load_checkpoint(OUTPUT_FILE)
            if not isinstance(prev, dict) or error_document(prev):
                raise ValueError("result.json 根不是对象")
            prows_raw = prev.get("rows")
            if not isinstance(prows_raw, list) or not all(isinstance(x, dict) for x in prows_raw):
                raise ValueError("rows 不是数组")
            if not valid_progress(prev, len(prows_raw)):
                prev = checkpoint_prefix(prev)
                if prev is None or _cursor_mode:
                    raise ValueError("保存进度不一致")
                backup = backup_checkpoint(OUTPUT_FILE, previous_stamp)
                print(f"提醒：已按实际页边界恢复截短的断点，原件已备份到 {backup.name}")
            if prev.get("countCheck") and prev["countCheck"] != count_state(
                    len(prows_raw), prev.get("totalCount"), prev.get("completed")):
                print("提醒：上次条数核对状态已过期，按当前实际记录重新核对。")
            prows = prows_raw
            pend = int(prev.get("endPage") or 0)
            ptotal = prev.get("totalCount")
            psize = int(prev.get("pageSize") or 0)
            psearch = prev.get("search") or ""
            pcfg = str(prev.get("configHash") or "")
            pstart = prev.get("startPage")
            pcompleted = bool(prev.get("completed"))
            target_end = end_page_i if end_page_i else 0
            if not target_end and ptotal and not prev.get("runStatus"):
                try:
                    target_end = (int(ptotal) + page_size_i - 1) // page_size_i
                except Exception:
                    target_end = 0
            no_resume = ""
            if not prows:
                no_resume = "上次没有已保存记录"
            elif _via_form_mode:
                no_resume = "表单翻页需要现场 token，不自动续采"
            elif not pcfg:
                no_resume = "旧结果缺少配置指纹（旧版本生成）"
            elif pcfg != RUN_FINGERPRINT:
                no_resume = "运行配置指纹与当前不一致（接口/请求模板/分页/搜索/去重改过）"
            elif pstart is None or int(pstart) != start_page_i:
                no_resume = "起始页与上次不同"
            elif psize != page_size_i or psearch != SEARCH:
                no_resume = "页大小或搜索词与上次不同"
            elif pend < start_page_i:
                no_resume = "上次结束页小于当前起始页"
            else:
                need_more = (not target_end) or (pend < target_end)
                if not target_end and pcompleted and prev.get("stopReason") != "requested_end":
                    need_more = False
                if not need_more:
                    no_resume = "上次结果已完成到目标范围"
                elif _cursor_mode:
                    saved_cur = prev.get("nextCursor")
                    if not isinstance(saved_cur, str) or not saved_cur:
                        no_resume = "游标任务缺少下一页游标"
                    else:
                        cursor_value = saved_cur
            if prev.get("runStatus") == "incomplete":
                print("提醒：上次未完成：" + PAGE_ERRORS[prev["stopReason"]])
            if no_resume:
                print(f"不续采（{no_resume}），从头开始抓")
            else:
                all_rows = prows
                resume_from = pend + 1
                total_count = _num_or_none(ptotal)
                known_total = total_count
                last_committed_page = pend
                if isinstance(prev.get("nextPageUrl"), str):
                    resume_next_url = prev.get("nextPageUrl").strip()
                if isinstance(prev.get("pageUrl"), str):
                    resume_page_url = prev.get("pageUrl").strip()
                for _r in all_rows:
                    seen_row_keys.add(_html_row_key(_r))
                    _dk = _row_dedupe_key(_r)
                    if _dk is not None:
                        seen_row_keys.add(_dk)
        except OSError:
            print("旧 result.json 无法安全读取或备份，已保留原文件。")
            return _data_failure("invalid_progress", start_page_i)
        except (TypeError, ValueError, OverflowError, RecursionError):
            try:
                backup = backup_checkpoint(OUTPUT_FILE, previous_stamp)
            except OSError:
                print("旧 result.json 备份失败，已停止并保留原文件。")
                return _data_failure("invalid_progress", start_page_i)
            print(f"读取旧 result.json 失败，原件已备份到 {backup.name}，不续采，从头开始抓。")
            all_rows, seen_row_keys = [], set()
            resume_from = total_count = known_total = cursor_value = None
            resume_next_url = resume_page_url = ""
            last_committed_page = start_page_i - 1
    if resume_next_url:
        resume_next_url = html_normalize_url(resume_next_url)
    if resume_page_url:
        resume_page_url = html_normalize_url(resume_page_url)
    if resume_from is not None and not resume_next_url and not _cursor_mode:
        # 静态 HTML 链接翻页续采：新结果从 nextPageUrl 直接续；旧结果没有该字段时，
        # 从上一页保存的 page-N.html 里找「下一页」链接（避免又从第 1 页重复抓）。
        _prev_html_path = OUTPUT_DIR / f"page-{resume_from - 1}.html"
        _prev_html_text = ""
        if (_prev_html_path.is_file() or resume_page_url) and ("runStatus" not in prev or not pageable):
            try:
                if _prev_html_path.is_file():
                    _prev_html_text = _prev_html_path.read_text(encoding="utf-8", errors="replace")
                _pl_prev = html_pagination_links(_prev_html_text, resume_page_url or API_URL) if _prev_html_text else {}
                _nx_prev = (_pl_prev or {}).get("next") or ""
                if _nx_prev:
                    resume_next_url = _nx_prev
                elif _prev_html_path.is_file():
                    print("上一页保存的 HTML 没有下一页链接，无法按链接续采，改为从头开始抓")
                    all_rows = []
                    seen_row_keys = set()
                    resume_from = None
                    total_count = None
                    known_total = None
                    last_committed_page = start_page_i - 1
                    derived_ready = False
            except Exception as exc:
                print("读取上一页保存的 HTML 续采失败，改为从头开始抓：", exc)
                all_rows = []
                seen_row_keys = set()
                resume_from = None
                total_count = None
                known_total = None
                last_committed_page = start_page_i - 1
                derived_ready = False
        if resume_from is not None and resume_next_url:
            print(f"按上一页保存的下一页链接续采：{resume_next_url}")
    first_page_this_run = resume_from if resume_from is not None else start_page_i
    progress = PageProgress(start_page_i, end_page_i, first_page_this_run + max_pages_i - 1,
                            sample=SELFTEST_MODE, key_path=DEDUPE_KEY)
    if resume_from is not None:
        if not progress.restore(prev):
            return _data_failure("invalid_progress", last_committed_page)
        # 校验主结果后才能重建派生文件。续采第一份新结果仍须与上次的实际记录比较。
        output_errors.extend(_write_derived_outputs(all_rows))
        derived_ready = True
        print(f"检测到未抓完的 result.json：已抓 {len(all_rows)} 条，到第 {last_committed_page} 页 → 从第 {resume_from} 页继续（RESUME=True）")

    def _log_page_stats(page, total_pages):
        nonlocal pages_done
        pages_done += 1
        page_elapsed = max(0.0, time.monotonic() - page_t0)
        run_elapsed = time.monotonic() - run_t0
        avg = run_elapsed / max(1, pages_done)
        tail = f"本页耗时 {page_elapsed:.2f}s（累计 {run_elapsed:.1f}s，已抓 {len(all_rows)} 条"
        target = int(total_pages) if total_pages else 0
        if end_page_i:
            target = min(target, end_page_i) if target else end_page_i
        if target and page < target:
            tail += f"，预计剩余约 {max(0.0, (target - page) * avg):.0f}s"
        print(tail + "）")

    checkpoint = {}

    def _observe_total(value, source, row_count, *, explicit=False):
        nonlocal total_count, known_total
        if type(value) is not int or value < 0:
            return
        if not explicit and value < row_count:
            print(f"提醒：{source}识别到的总数 {value} 小于本页条数 {row_count}，已忽略该总数")
            progress.warn(page, "ignored_total", actual=value, count=row_count)
            return
        if known_total is None:
            known_total = value
        elif value != known_total:
            print(f"提醒：第 {page} 页{source}总数 {value} 与之前 {known_total} 不一致，仍按 {known_total} 计算")
            progress.warn(page, "total_changed", expected=known_total, actual=value)
        total_count = known_total

    def _commit(new_rows):
        nonlocal derived_ready
        errs = write_result(all_rows, total_count, progress.last, progress=progress,
                            new_rows=new_rows, reset_derived=not derived_ready, **checkpoint)
        for e in errs:
            if e not in output_errors:
                output_errors.append(e)
            print("输出提交警告：", e)
        result_ok = not any(str(e).startswith("result.json") for e in errs)
        if result_ok:
            # 只有失败的格式需要从主结果重建，其他格式继续追加。
            derived_ready = True
        return result_ok

    def _stop(code):
        # 拒收当前页时，仅更新本轮已保存结果的状态，保留最后有效页及其下一页位置。
        progress.fail(code)
        if checkpoint and not _commit([]):
            return 6
        if SELFTEST_MODE:
            return _data_failure(code, page)
        if code == "repeated_pages":
            print("连续两页响应相同或整页均为重复记录，停止翻页。")
        print(f"提醒：第 {page} 页：{PAGE_ERRORS[code]}")
        if output_errors:
            return 6
        return 0 if all_rows else 5

    def _save_page(rows, *, pages=0, more=None, terminal="", problem="", can_page=pageable, linked=False,
                   next_cursor=None, next_page_url=None, page_url=None):
        nonlocal last_committed_page
        estimate = 0 if linked or _cursor_mode or not known_total else (known_total + page_size_i - 1) // page_size_i
        if not progress.accept(page, rows, total=total_count, pages=pages, more=more,
                               terminal=terminal, problem=problem, pageable=can_page, estimated_end=estimate):
            return _stop(progress.reason)
        if progress.duplicate_streak:
            print(f"提醒：第 {page} 页没有新增记录，已记录重复页，按分页依据继续核对。")
        all_rows.extend(rows)
        checkpoint.update(next_cursor=next_cursor, next_page_url=next_page_url, page_url=page_url)
        if not _commit(rows):
            return 6
        last_committed_page = progress.last
        print(f"已保存第 {page} 页进度：累计 {len(all_rows)} 条 -> {OUTPUT_FILE}")
        _log_page_stats(page, total_pages)
        if progress.status == "incomplete":
            if SELFTEST_MODE:
                return _data_failure(progress.reason, page)
            print("提醒：" + PAGE_ERRORS[progress.reason])
        return 0

    def _empty_page(explicit, pages=0, more=None):
        progress.empty(page, explicit=explicit, total=total_count, pages=pages, more=more)
        if explicit:
            print("列表结构有效，包含 0 条记录。")
            RUN_REPORT["emptyList"] = True
        if not progress.completed:
            return _stop(progress.reason)
        if not all_rows:
            return 5
        checkpoint.clear()
        return 0 if _commit([]) else 6

    with prepare_round() as r:
        ctx = r["ctx"]
        page_ctx = None
        session = r["session"]
        referer = resume_page_url or r["href"]
        paging_fields = None
        page_doc_url = API_URL
        result_page_url = API_URL
        try:
            page = first_page_this_run
            seen_cursors = {cursor_value} if cursor_value else set()
            # 静态 HTML 列表按页面上的「下一页/首页」链接翻页（2026-12-22 zbzx.lzjtu.edu.cn：4.htm 是第 2 页，链接在 HTML 里）
            static_page_url = resume_next_url
            static_link_mode = bool(resume_next_url)
            # 导出时可能停在中间页：先回到第 1 页；起始页大于 1 时再顺着「下一页」走过去
            static_head_done = resume_from is not None
            static_back_seen = set()
            static_head_lost = False
            static_skip = 0 if pageable or resume_from is not None else start_page_i - 1
            static_via_xhr = False
            static_visited = set()
            if resume_page_url:
                static_visited.add(resume_page_url.rstrip("/"))
            while True:
                page_t0 = time.monotonic()
                if end_page_i and page > end_page_i:
                    break
                if max_pages_i and page - first_page_this_run >= max_pages_i:
                    print(f"达到安全上限 {max_pages_i} 页，停止翻页")
                    break
                start = (page - 1) * page_size_i
                pg = _effective_paging()
                problem = ""
                via_form = bool(pg.get("viaForm") and pg.get("action"))
                resp = None
                if via_form and page == first_page_this_run and paging_fields is None:
                    # 表单翻页第 1 页：按浏览器提交 <form> 的样子做页面跳转 POST，拿回完整结果页
                    fresh = None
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
                                     headers=_doc_hdrs, timeout=REQUEST_TIMEOUT)
                    if not (resp.status_code == 200 and is_full_html(resp.text)
                            and (ctx is None or "r='m'" in resp.text or 'r="m"' in resp.text)):
                        print("返回的不是带保护脚本的完整页面，改用 iv8 XHR 提交")
                        resp = None
                    else:
                        result_page_url = target_url
                if resp is None:
                    if static_page_url:
                        sync_ctx_cookies(ctx, session)
                        print(f"\n=== 第 {page} 页，页面链接 {static_page_url} ===")
                        resp = None
                        if ctx is not None and not static_via_xhr:
                            _doc_hdrs = document_headers(referer)
                            for _ek, _ev in (EXTRA_HEADERS or {}).items():
                                _doc_hdrs[_ek] = _ev
                            try:
                                resp = http_get(session, static_page_url, headers=_doc_hdrs, timeout=REQUEST_TIMEOUT, allow_redirects=True)
                            except Exception as exc:
                                print("请求页面链接失败：", exc)
                                RUN_REPORT["reason"] = error_code(exc)
                                return 4
                            # 2026-12-23 www.acftu.org：瑞数保护页直接 GET 回来的链接和分页脚本还是加密的
                            # （datas-ts / href=javascript:void(0) / _$xx(...)）；改用 iv8 里页面自己发 XHR：
                            # 保护脚本会现加动态参数，服务器返回已解开的 HTML（真链接、字面量分页变量）。
                            if ('datas-ts' in resp.text
                                    or (re.search(r'href=["\']javascript:\s*void\(0\)', resp.text, re.I) and '$_' in resp.text)):
                                static_via_xhr = True
                        if static_via_xhr:
                            _static_path = urllib.parse.urlparse(static_page_url).path or API_MATCH
                            try:
                                resp = fetch_page_with_retry(session, ctx, {}, referer, request_url=static_page_url, api_match=_static_path)
                            except Exception as exc:
                                print("拿签名后的请求失败：", exc)
                                RUN_REPORT["reason"] = error_code(exc)
                                return 4
                        elif resp is None:
                            _doc_hdrs = document_headers(referer)
                            for _ek, _ev in (EXTRA_HEADERS or {}).items():
                                _doc_hdrs[_ek] = _ev
                            try:
                                resp = http_get(session, static_page_url, headers=_doc_hdrs, timeout=REQUEST_TIMEOUT, allow_redirects=True)
                            except Exception as exc:
                                print("请求页面链接失败：", exc)
                                RUN_REPORT["reason"] = error_code(exc)
                                return 4
                    elif via_form and paging_fields is not None and page > first_page_this_run:
                        body = build_paging_body(paging_fields, page, page_size_i)
                        print(f"\n=== 第 {page} 页，翻页接口 {pg.get('action')} ===")
                        try:
                            resp = fetch_page_with_retry(session, ctx, body, page_doc_url, paging_action=pg.get("action"))
                        except Exception as exc:
                            print("拿签名后的请求失败：", exc)
                            RUN_REPORT["reason"] = error_code(exc)
                            return 4
                    else:
                        _cur_arg = cursor_value if (_cursor_mode and page > start_page_i) else None
                        body = build_body(page, page_size_i, cursor=_cur_arg)
                        if pg.get("mode") == "cursor":
                            print(f"\n=== 第 {page} 页，cursor={str(_cur_arg or '')[:60]} ===")
                        else:
                            print(f"\n=== 第 {page} 页，start={start} ===")
                        try:
                            _req_url = build_page_request_url(page, page_size_i, known_total)
                            resp = fetch_page_with_retry(session, ctx, body, referer, request_url=_req_url)
                        except Exception as exc:
                            print("拿签名后的请求失败：", exc)
                            RUN_REPORT["reason"] = error_code(exc)
                            return 4
                if resp is not None and _needs_captcha(resp):
                    RUN_REPORT["captcha"] = True
                if resp is not None and _needs_captcha(resp) and CAPTCHA:
                    print("接口要求验证码，尝试自动识别…")
                    if solve_captcha(session, ctx=ctx, referer=referer):
                        try:
                            if via_form and paging_fields is not None and page > first_page_this_run:
                                resp = fetch_page_with_retry(session, ctx, body, page_doc_url, paging_action=pg.get("action"))
                            elif not via_form or page > first_page_this_run:
                                resp = fetch_page_with_retry(session, ctx, body, referer)
                        except Exception as exc:
                            print("验证码通过后重发失败：", exc)
                            RUN_REPORT["reason"] = error_code(exc)
                print("接口状态码：", resp.status_code)
                RUN_REPORT["httpStatus"] = resp.status_code
                if resp.status_code != 200:
                    print(resp.text[:300])
                    return 4
                ctype = (resp.headers.get("content-type") or "").lower()
                raw_body = _response_raw(resp)
                is_binary = _is_binary_resp(resp, ctype, raw_body)
                text_body = _decode_resp_text(resp, raw_body) if raw_body is not None else (getattr(resp, "text", "") or "")

                # ── 二进制响应：优先按明确 Content-Type / 原始字节识别，不进 JSON 进度 ──
                if is_binary:
                    out_page = OUTPUT_DIR / f"page-{page}.bin"
                    out_page.parent.mkdir(parents=True, exist_ok=True)
                    out_page.write_bytes(raw_body if raw_body is not None else text_body.encode("utf-8", errors="replace"))
                    print(f"响应是二进制（Content-Type: {ctype or '无'}）→ 存成 {out_page.name}")
                    html_files.append(out_page)
                    _log_page_stats(page, 0)
                    if last_committed_page >= start_page_i or all_rows:
                        print("二进制响应不并入 JSON 进度，停止翻页（已保留之前的 JSON 结果）")
                        if SELFTEST_MODE:
                            return _stop("no_list")
                        break
                    if SELFTEST_MODE:
                        return _stop("no_list")
                    if end_page_i and page < end_page_i:
                        page += 1
                        page_sleep()
                        continue
                    break

                looks_json = ("json" in ctype) or (text_body.lstrip()[:1] in ("{", "["))
                if not looks_json and ("<recordset" in text_body or "<datastore" in text_body) and "<record" in text_body:
                    # 2026-12-23 www.lanzhou.gov.cn（TRS jpage）：响应是 XML 记录集，<record> CDATA 里是 HTML 列表
                    out_page = OUTPUT_DIR / f"page-{page}.xml"
                    out_page.parent.mkdir(parents=True, exist_ok=True)
                    out_page.write_text(text_body, encoding="utf-8", errors="replace")
                    print(f"响应是 XML 记录集（Content-Type: {ctype or '无'}）→ 存成 {out_page.name}")
                    _has_rs_mark = "$_ts" in text_body or "r='m'" in text_body or 'r="m"' in text_body
                    html_files.append(out_page)
                    _xml_total = None
                    _mt = re.search(r"<totalrecord>\s*(\d+)", text_body)
                    if _mt:
                        _xml_total = int(_mt.group(1))
                    _xml_pages = 0
                    _mp = re.search(r"<totalpage>\s*(\d+)", text_body)
                    if _mp:
                        _xml_pages = int(_mp.group(1))
                    _all_recs = []
                    for _rm in re.finditer(r"<record>\s*(?:<!\[CDATA\[(.*?)\]\]>|(.*?))</record>", text_body, re.S):
                        _all_recs.append(_rm.group(1) if _rm.group(1) is not None else html_lib.unescape(_rm.group(2) or ""))
                    # 记录区间翻页（groupSize）：响应是一组记录，按当前页在组内的偏移切出本页
                    _range_start = 1
                    try:
                        _rr_cfg = (pg.get("recordRange") if isinstance(pg.get("recordRange"), dict) else {}) or {}
                        _sp_q = urllib.parse.parse_qs(urllib.parse.urlsplit(_req_url or "").query)
                        _sr_vals = _sp_q.get(str(_rr_cfg.get("start") or "startrecord")) or []
                        if _sr_vals and str(_sr_vals[0]).strip().isdigit():
                            _range_start = int(str(_sr_vals[0]).strip())
                    except Exception:
                        _range_start = 1
                    _rel = (page - 1) * page_size_i - (_range_start - 1)
                    if _rel < 0:
                        _rel = 0
                    _recs = _all_recs[_rel:_rel + page_size_i] if _range_start > 1 or len(_all_recs) > page_size_i else _all_recs
                    _combined = "<html><body><ul>" + "".join(_recs) + "</ul></body></html>"
                    if not html_spec:
                        try:
                            html_spec = infer_html_list_spec(_combined)
                        except Exception as exc:
                            html_spec = None
                            print("运行时 XML 记录 HTML 结构推断失败：", exc)
                        html_spec_checked = True
                    _xml_rows = []
                    if html_spec and _combined:
                        try:
                            _xml_rows = extract_html_rows(_combined, html_spec, PAGE_URL, deduplicate=False)
                        except Exception as exc:
                            print("XML 记录解析失败：", exc)
                    _observe_total(_xml_total, "XML", len(_xml_rows))
                    total_pages = _xml_pages or 0
                    if not total_pages and total_count and page_size_i:
                        try:
                            total_pages = (int(total_count) + page_size_i - 1) // page_size_i
                        except Exception:
                            total_pages = 0
                    if page == first_page_this_run:
                        print("totalCount：", total_count if total_count is not None else "未知")
                        if total_pages:
                            print("最大页数：", total_pages)
                            RUN_REPORT["maxPages"] = total_pages
                            if end_page_i and end_page_i > total_pages:
                                print(f"提醒：结束页 {end_page_i} 超过最大页数 {total_pages}，实际最多抓到第 {total_pages} 页")
                    if _has_rs_mark and not _xml_rows:
                        print("注意：这页里有瑞数挑战标记（$_ts / r='m'），可能是挑战页，不是业务数据")
                    if not _recs:
                        empty_set = not _all_recs and re.search(r"<recordset\b[^>]*(?:/>|>\s*</recordset>)", text_body, re.I)
                        rc = _empty_page(bool(empty_set), _xml_pages)
                        if rc:
                            return rc
                        break
                    if not _xml_rows:
                        return _stop("no_list")
                    if len(_xml_rows) != len(_recs):
                        print(f"提醒：XML 有 {len(_recs)} 条，实际提取 {len(_xml_rows)} 条，保留已提取的记录。")
                        progress.warn(page, "partial_parse", expected=len(_recs), actual=len(_xml_rows))
                    new_rows = []
                    for _row in _xml_rows:
                        _key = _html_row_key(_row)
                        if _key in seen_row_keys:
                            continue
                        seen_row_keys.add(_key)
                        new_rows.append(_row)
                    if len(new_rows) != len(_xml_rows):
                        print(f"本页条数：{len(new_rows)}（解析到 {len(_xml_rows)} 条，去掉与前面页重复的 {len(_xml_rows) - len(new_rows)} 条）")
                    else:
                        print("本页条数：", len(new_rows))
                    rc = _save_page(new_rows, pages=_xml_pages)
                    if rc:
                        return rc
                    if progress.stopped:
                        break
                    page += 1
                    page_sleep()
                    continue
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
                    out_page.write_text(text_body, encoding="utf-8", errors="replace")
                    print(f"响应不是 JSON（Content-Type: {ctype or '无'}）→ 存成 {out_page.name}")
                    _has_rs_mark = "$_ts" in text_body or "r='m'" in text_body or 'r="m"' in text_body
                    html_files.append(out_page)
                    if via_form and page == first_page_this_run and ext == "html" and is_full_html(text_body) and (ctx is None or "r='m'" in text_body or 'r="m"' in text_body):
                        paging_fields = find_paging_fields(text_body, pg.get("action"), (pg.get("page") or [None])[0])
                        page_doc_url = result_page_url if str(result_page_url).startswith("http") else urllib.parse.urljoin(referer, result_page_url)
                        if ctx is not None:
                            try:
                                page_ctx = open_html_context(session, text_body, page_doc_url)
                                ctx = page_ctx
                                print("已把结果页载入新的 iv8 上下文，后续翻页从这里发")
                            except Exception as exc:
                                print("载入结果页脚本上下文失败：", exc)
                    # HTML 列表：优先用导出/运行时推断的 HTML_SPEC；DOM 只解析一次
                    html_rows = []
                    html_total_raw = None
                    page_links = {}
                    page_count_hint = 0
                    current_doc_url = static_page_url or str(getattr(resp, "url", "") or "") or result_page_url or API_URL
                    if not str(current_doc_url).startswith("http"):
                        current_doc_url = urllib.parse.urljoin(referer or PAGE_URL, str(current_doc_url))
                    current_doc_url = html_normalize_url(current_doc_url)
                    if ext == "html":
                        page_doc_url = current_doc_url
                        doc_root = None
                        try:
                            doc_root = parse_html_dom(text_body)
                        except Exception:
                            doc_root = None
                        if not html_spec_checked:
                            html_spec_checked = True
                            try:
                                html_spec = infer_html_list_spec(text_body, root=doc_root)
                            except Exception as exc:
                                html_spec = None
                                print("运行时 HTML 列表结构推断失败：", exc)
                            if html_spec:
                                print("运行时从响应 HTML 自动识别到列表结构，本页及后续页按此解析")
                            else:
                                print("运行时未识别到 HTML 列表结构，仅保存原始页面")
                        if html_spec:
                            try:
                                html_rows = extract_html_rows(text_body, html_spec, current_doc_url, root=doc_root)
                            except Exception as exc:
                                html_rows = []
                                print("HTML 列表解析失败：", exc)
                            try:
                                html_total_raw = html_total_count(text_body, root=doc_root)
                            except Exception:
                                html_total_raw = None
                            try:
                                page_links = html_pagination_links(text_body, current_doc_url, root=doc_root)
                            except Exception:
                                page_links = {}
                            try:
                                page_count_hint = html_pagination_pages(text_body, current_doc_url, root=doc_root)
                            except Exception:
                                page_count_hint = 0
                    if _has_rs_mark and not html_rows:
                        # 正常业务页也可能带瑞数保护脚本（<script r='m'>$_ts=...）；已经解析出列表就不算挑战页
                        print("注意：这页里有瑞数挑战标记（$_ts / r='m'），可能是挑战页，不是业务数据")
                    if html_rows:
                        # 下载的那一页可能是中间页（4.htm 是 2/5）：先回到第 1 页再按链接顺序抓，避免漏掉前面的页
                        _first_link = (page_links or {}).get("first") or ""
                        _move_to = ""   # 非空：这一页只用来换位置，不入库
                        _here = current_doc_url.rstrip("/")
                        if ext == "html" and _first_link:
                            static_link_mode = True
                        if ext == "html" and not static_head_done:
                            # 带页码参数的接口本来就按页码请求，认不出首页链接时不沿链接往回走
                            _back = _first_link or ("" if pageable else (page_links or {}).get("back") or "")
                            if _back and _back.rstrip("/") != _here:
                                if _first_link:
                                    print(f"发现分页首页链接：{_first_link}，改为从首页开始按页面链接抓取")
                                    _move_to, static_head_done = _first_link, True
                                elif _back.rstrip("/") not in static_back_seen and len(static_back_seen) < max_pages_i:
                                    print(f"当前页不是第 1 页，按分页链接往回找：{_back}")
                                    static_back_seen.add(_here)
                                    _move_to = _back
                                else:
                                    static_head_lost = True
                            elif not pageable and not _first_link:
                                try:
                                    static_head_lost = html_pagination_current(text_body, current_doc_url, root=doc_root) > 1
                                except Exception:
                                    static_head_lost = False
                            if not _move_to:
                                static_head_done = True
                            if static_head_lost:
                                print("认不出回到第 1 页的链接，只能从当前页往后抓；要抓全请回到第 1 页重新导出")
                                progress.warn(page, "head_missing")
                                static_skip = 0
                        if not _move_to and static_skip > 0:
                            _next = (page_links or {}).get("next") or ""
                            if not _next or _next.rstrip("/") in static_visited or _next.rstrip("/") == _here:
                                print(f"按页面链接翻不到第 {start_page_i} 页，停止")
                                if html_files and html_files[-1] == out_page:
                                    html_files.pop()
                                break
                            static_visited.add(_here)
                            static_skip -= 1
                            _move_to = _next
                        if _move_to:
                            static_link_mode = True
                            static_page_url = _move_to
                            referer = current_doc_url
                            if html_files and html_files[-1] == out_page:
                                html_files.pop()
                            page_sleep()
                            continue
                        _observe_total(html_total_raw, "页面", len(html_rows))
                        total_pages = 0
                        if total_count and page_size_i:
                            try:
                                total_pages = (int(total_count) + page_size_i - 1) // page_size_i
                            except Exception:
                                total_pages = 0
                        if page_count_hint:
                            # 2026-12-22 www.chinadegrees.cn：没有「共 N 条」，但分页控件有 1..7 页码；
                            # 页面链接数比 totalCount 估算更准，也用于显示「最大页数」和自检回填结束页
                            total_pages = page_count_hint
                        if page == first_page_this_run:
                            print("totalCount：", total_count if total_count is not None else "未知")
                            if total_pages:
                                print("最大页数：", total_pages)
                                RUN_REPORT["maxPages"] = total_pages
                                if end_page_i and end_page_i > total_pages:
                                    print(f"提醒：结束页 {end_page_i} 超过最大页数 {total_pages}，实际最多抓到第 {total_pages} 页")
                        new_rows = []
                        for _row in html_rows:
                            _key = _html_row_key(_row)
                            if _key in seen_row_keys:
                                continue
                            seen_row_keys.add(_key)
                            new_rows.append(_row)
                        if len(new_rows) != len(html_rows):
                            print(f"本页条数：{len(new_rows)}（解析到 {len(html_rows)} 条，去掉与前面页重复的 {len(html_rows) - len(new_rows)} 条）")
                        else:
                            print("本页条数：", len(new_rows))
                        next_static_url = page_links.get("next") or ""
                        static_link_mode = bool(static_link_mode or static_page_url or next_static_url or static_head_lost)
                        static_terminal = ""
                        if next_static_url and (next_static_url.rstrip("/") == current_doc_url.rstrip("/")
                                                or next_static_url.rstrip("/") in static_visited):
                            _cur_page_hint = 0
                            if ext == "html":
                                try:
                                    _cur_page_hint = html_pagination_current(text_body, current_doc_url, root=doc_root)
                                except Exception:
                                    _cur_page_hint = 0
                            if page_count_hint and ((page >= page_count_hint)
                                                    or (_cur_page_hint and _cur_page_hint >= page_count_hint)):
                                # 2026-12-23 wwj.gansu.gov.cn / 2026-12-24 www.csc.edu.cn：末页的“下一页”按钮仍回指当前页，
                                # 同时页面明确声明总页数（或当前页控件已标到末页）。达到声明的末页按正常结束处理，不能误判循环。
                                static_terminal, next_static_url = "last_page", ""
                            else:
                                problem, next_static_url = "page_loop", ""
                        # 数字导航可能只展示部分页码。保留其下界，不用它截断可见的下一页。
                        # 没找到第 1 页时，这里的页号对不上站点页码，不能拿声明页数判矛盾
                        if (static_link_mode and not next_static_url and not static_terminal
                                and page_count_hint > page and not static_head_lost):
                            problem = problem or "end_conflict"
                        rc = _save_page(new_rows, pages=0 if static_link_mode else page_count_hint,
                                        more=True if next_static_url else None, problem=problem,
                                        terminal=static_terminal or ("no_next" if static_link_mode and not next_static_url else ""),
                                        can_page=static_link_mode or pageable, linked=static_link_mode,
                                        next_page_url=next_static_url, page_url=current_doc_url)
                        if rc:
                            return rc
                        if progress.stopped:
                            break
                        if next_static_url:
                            static_visited.add(current_doc_url.rstrip("/"))
                            static_page_url = next_static_url
                            referer = current_doc_url
                        page += 1
                        page_sleep()
                        continue
                    # 非结构化 HTML / 纯文本：不写 result.json；用户显式指定 endPage 时按范围翻，自动模式没有翻页依据就停
                    _log_page_stats(page, 0)
                    if all_rows:
                        print("响应不是可解析的结构化列表，停止翻页（已保留之前的 JSON 结果）")
                        if SELFTEST_MODE:
                            return _stop("no_list")
                        break
                    if SELFTEST_MODE and not pageable:
                        break
                    if end_page_i and page < end_page_i:
                        page += 1
                        page_sleep()
                        continue
                    if not end_page_i:
                        print("响应无法解析出列表且未指定结束页，停止翻页")
                    break

                # ── JSON 响应 ──
                try:
                    payload = resp.json()
                except Exception:
                    print("返回不是 JSON：", text_body[:200])
                    return 4
                proto_err = pick_protocol_error(payload)
                if proto_err or error_document(payload):
                    print("接口返回协议错误（按失败处理）")
                    return _stop("error_document") if SELFTEST_MODE else 4
                rows_all = pick_rows(payload)
                if not isinstance(rows_all, list):
                    rows_all = []
                _img_spec = IMAGE_SPEC if isinstance(IMAGE_SPEC, dict) else {}
                _img_urls = _runtime_image_urls(payload, _img_spec)
                _use_image = bool(_img_urls) and (_img_spec or not any(isinstance(x, dict) for x in rows_all))
                if _use_image:
                    rows_all = _build_image_rows(payload, page, _img_spec, session)
                else:
                    objects = [x for x in rows_all if isinstance(x, dict)]
                    skipped = len(rows_all) - len(objects)
                    if skipped:
                        print(f"提示：忽略 {skipped} 条非对象记录（本采集器只保存对象行）")
                        if not objects:
                            return _stop("invalid_row")
                        progress.warn(page, "filtered_rows", count=skipped)
                    rows_all = objects
                rows_raw = rows_all
                total_raw = pick_total_found(payload, rows_len=len(rows_raw))
                if TOTAL_PATH:
                    _tn = _num_or_none(_dig_any(payload, TOTAL_PATH))
                    if _tn is not None:
                        total_raw = _tn
                total_pages_meta = pick_total_pages(payload)
                if TOTAL_PAGES_PATH:
                    _pn = _num_or_none(_dig_any(payload, TOTAL_PAGES_PATH))
                    if _pn is not None:
                        total_pages_meta = _pn
                has_next = pick_has_next(payload)
                next_cursor = pick_cursor_value(payload) if _cursor_mode else None
                _observe_total(total_raw, "接口返回的", len(rows_raw), explicit=bool(TOTAL_PATH))
                # 声明页数优先。没有明确分页信号时保留按首次总数推算的上限。
                total_pages = total_pages_meta or progress.pages or 0
                if not total_pages and known_total:
                    total_pages = (known_total + page_size_i - 1) // page_size_i
                print("totalCount：", total_count if total_count is not None else "未知")
                if total_pages and page == first_page_this_run:
                    print("最大页数：", total_pages)
                    RUN_REPORT["maxPages"] = total_pages
                    if end_page_i and end_page_i > total_pages:
                        print(f"提醒：结束页 {end_page_i} 超过最大页数 {total_pages}，实际最多抓到第 {total_pages} 页")
                if not rows_raw:
                    rc = _empty_page(explicit_empty_list(payload), total_pages_meta or 0, has_next or bool(next_cursor))
                    if rc:
                        return rc
                    break
                rows = rows_raw
                if DEDUPE_KEY:
                    _filtered = []
                    for _row in rows_raw:
                        _dk = _row_dedupe_key(_row)
                        if _dk is not None and _dk in seen_row_keys:
                            continue
                        if _dk is not None:
                            seen_row_keys.add(_dk)
                        _filtered.append(_row)
                    if len(_filtered) != len(rows_raw):
                        print(f"去重：跳过 {len(rows_raw) - len(_filtered)} 条（dedupeKey={DEDUPE_KEY}）")
                    rows = _filtered
                print("本页条数：", len(rows))
                terminal = ""
                if has_next is False:
                    terminal = "last_page"
                    print("接口 hasNext/hasMore=false，停止翻页")
                elif _cursor_mode and not next_cursor:
                    if has_next or (total_pages_meta or progress.pages) > page:
                        problem = "missing_cursor"
                    else:
                        terminal = "cursor_end"
                        print("接口没有返回下一页游标，停止翻页")
                elif next_cursor:
                    if next_cursor in seen_cursors:
                        problem = "page_loop"
                    seen_cursors.add(next_cursor)
                rc = _save_page(rows, pages=total_pages_meta or 0, more=True if next_cursor else has_next,
                                terminal=terminal, problem=problem, next_cursor=next_cursor)
                if rc:
                    return rc
                if progress.stopped:
                    break
                cursor_value = next_cursor
                page += 1
                page_sleep()
        finally:
            if page_ctx is not None:
                try:
                    page_ctx.close()
                except Exception:
                    pass

    _run_elapsed = time.monotonic() - run_t0
    if html_files and not all_rows and last_committed_page < start_page_i:
        print("\n=== 汇总 ===")
        print("响应不是可解析的 JSON/HTML 列表，没有写 result.json（保留目录里原有结果文件，如有）")
        print("保存的 HTML/文本/二进制页：")
        for p in html_files:
            print("   ", p)
        print(f"总耗时：{_run_elapsed:.1f}s" + (f"，平均每页 {_run_elapsed / pages_done:.2f}s" if pages_done else ""))
        return 6 if output_errors else 0
    if html_files:
        print("\n原始 HTML/文本/二进制页已单独保存：")
        for p in html_files:
            print("   ", p)
    if last_committed_page >= start_page_i or all_rows:
        print("\n=== 汇总 ===")
        print("totalCount：", total_count)
        print("已抓取条数：", len(all_rows))
        if progress.status == "source_end":
            print("已从首页到达末页。")
        elif progress.status == "range_complete":
            print(f"已完成第 {start_page_i} 至 {progress.last} 页，未确认全量完整性。")
        elif not progress.completed:
            print("提醒：已保存可用记录，未确认全量完整性。")
        if progress.warnings:
            print(f"有 {len(progress.warnings)} 项分页提醒，详见 result.json 的 pageWarnings。")
        if OUTPUT_FILE.is_file():
            print("保存到：", OUTPUT_FILE)
        print(f"总耗时：{_run_elapsed:.1f}s" + (f"，平均每页 {_run_elapsed / pages_done:.2f}s" if pages_done else ""))
        if output_errors:
            print("派生输出曾发生写入错误：" + "；".join(output_errors))
            print("请关闭占用文件的程序后重新运行采集，失败的派生格式会从 result.json 重建。")
            return 6
        return 0
    print("\n=== 汇总 ===")
    print("没有成功保存任何页，保留原有结果文件")
    print(f"总耗时：{_run_elapsed:.1f}s")
    if output_errors:
        print("输出错误：" + "；".join(output_errors))
        return 6
    return 5


if __name__ == "__main__":
    raise SystemExit(main())
