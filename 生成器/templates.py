# -*- coding: utf-8 -*-
"""生成采集器用的代码模板：COMMON_T（common.py）、COLLECT_T（翻页获取数据.py）、RUN_CMD_T（一键运行.cmd）。"""
import string

COMMON_T = string.Template(r'''# -*- coding: utf-8 -*-
"""挑战现场运行时（由「生成采集器」按导出件生成，可手改）。

HAS_RUISHU=True：现场 GET 412 → iv8 跑挑战脚本拿 P cookie → 带 P 请求 200 → 载入 200 页面和第 2 段脚本
→ 在 iv8 里发一次 XHR，捕获被页面 JS 改写后的请求（URL / 请求头 / Cookie），再交给 requests 发出。
遇到加速乐 521 会先用 iv8 过加速乐 JS 挑战（最多 6 轮）。
HAS_RUISHU=False：只有加速乐，过 521 后 ctx=None，采集器直接请求接口。
"""
import contextlib
import hashlib
import hmac
import html as html_lib
import json
import random
import re
import ssl
import time
import urllib.parse
from pathlib import Path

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
FORM_CIPHER = $FORM_CIPHER   # 2026-12-23 表单加密接口（如 psbc）：请求用页面 SM4/SM2 加密成密文字段，响应用同一随机 SM4 密钥解密
SIGN_BODY_FIELDS = $SIGN_BODY_FIELDS   # 2026-12-23 请求体里的签名字段（如 sign、timestamp）：由页面签名函数算出后写回 body（保留数值类型）
HAS_RUISHU = $HAS_RUISHU   # True：瑞数挑战；False：纯加速乐站点，过 521 后直接请求接口
EXTRA_HEADERS = $EXTRA_HEADERS   # 2026-12-20：导出的 clickedRequestHeaders（登录/鉴权头，采集时带上；可手改补登录态）
EXTRA_COOKIES = $EXTRA_COOKIES   # 同上里的 Cookie（并进 session）

# 2026-12-20：运行配置/签名引擎默认值（可被同目录 config.json 覆盖，不用改代码）
REQUEST_TIMEOUT = 30             # 单次网络请求超时（秒）
PROXY = ""                       # 可选代理，如 "http://127.0.0.1:7890"；留空直连（不读 HTTP(S)_PROXY 环境代理）
SIGN_ALGO = ""                   # 内置签名模板：md5_time_path / sha1_md5_time_path / md5_params_secret / hmac_sha256_params
SIGN_JS = ""                     # 自定义页面签名 JS 函数：function(url, path, params, time, secret) { return {sign: ...}; }
SIGN_SECRET = ""                 # 签名密钥
SIGN_HEADER = "sign"             # 签名请求头名
SIGN_TIME_HEADER = "timestamp"   # 时间戳请求头名（留空则不加；内置模板默认加毫秒时间戳）
SIGN_PATH_HEADER = ""            # 若接口要 url/path 头，填头名（如 "url"；留空则不加）
SIGN_EXTRA_HEADERS = {}          # 固定额外签名头（如 {"nsssjss": "..."}，一般不填）


$SETTINGS_LIB


_validate_runtime_config = validate_config


def load_runtime_config():
    path = Path(__file__).resolve().parent / "config.json"
    if not path.is_file():
        return {}
    try:
        return read_config_bytes(path.read_bytes(), normalized=True)
    except ConfigError as exc:
        print("读取 config.json 失败，使用脚本内默认配置：", exc)
    except OSError:
        print("读取 config.json 失败，使用脚本内默认配置：请检查文件权限。")
    return {}


RUNTIME_CONFIG = load_runtime_config()
_cfg = RUNTIME_CONFIG
if "bodyKind" in _cfg:
    BODY_KIND = _cfg["bodyKind"]
if "extraHeaders" in _cfg:
    EXTRA_HEADERS = _cfg["extraHeaders"]
if "extraCookies" in _cfg:
    EXTRA_COOKIES = _cfg["extraCookies"]
if "requestTimeout" in _cfg:
    REQUEST_TIMEOUT = max(1, int(_cfg["requestTimeout"] or 30))
if "proxy" in _cfg:
    PROXY = _cfg["proxy"]
_sign_cfg = _cfg.get("sign") or {}
if "algo" in _sign_cfg:
    SIGN_ALGO = _sign_cfg["algo"]
if "js" in _sign_cfg:
    SIGN_JS = _sign_cfg["js"]
if "secret" in _sign_cfg:
    SIGN_SECRET = _sign_cfg["secret"]
if "header" in _sign_cfg:
    SIGN_HEADER = _sign_cfg["header"] or "sign"
if "timeHeader" in _sign_cfg:
    SIGN_TIME_HEADER = _sign_cfg["timeHeader"]
if "pathHeader" in _sign_cfg:
    SIGN_PATH_HEADER = _sign_cfg["pathHeader"]
if "extraHeaders" in _sign_cfg:
    SIGN_EXTRA_HEADERS = _sign_cfg["extraHeaders"]


def _compat_ssl_context():
    """默认证书/主机名校验不变，只打开 OP_LEGACY_SERVER_CONNECT：
    部分旧服务器未实现 RFC 5746，OpenSSL 3 初始握手会报 UNSAFE_LEGACY_RENEGOTIATION_DISABLED；
    浏览器和 curl 也允许这类初始连接，证书验证保持严格（CERT_REQUIRED + 主机名检查）。"""
    ctx = ssl.create_default_context()
    ctx.check_hostname = True
    ctx.verify_mode = ssl.CERT_REQUIRED
    ctx.options |= getattr(ssl, "OP_LEGACY_SERVER_CONNECT", 0x4)
    return ctx


class _LegacyServerConnectAdapter(requests.adapters.HTTPAdapter):
    """只允许初始连接没有安全重协商扩展的旧服务器，不关闭证书/主机名校验。"""
    def init_poolmanager(self, *args, **kwargs):
        kwargs["ssl_context"] = _compat_ssl_context()
        return super().init_poolmanager(*args, **kwargs)

    def proxy_manager_for(self, proxy, **proxy_kwargs):
        proxy_kwargs["ssl_context"] = _compat_ssl_context()
        return super().proxy_manager_for(proxy, **proxy_kwargs)


def configure_session(session):
    """强制校验证书，兼容旧式服务器初始握手；仅使用显式配置的代理。"""
    session.headers.update(HEADERS)
    session.trust_env = False
    session.verify = True
    session.mount("https://", _LegacyServerConnectAdapter())
    if PROXY:
        session.proxies.update({"http": PROXY, "https": PROXY})
    else:
        session.proxies.clear()
    return session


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
            if isinstance(exc, requests.exceptions.SSLError):
                reason = str(exc).upper()
                if "UNSAFE_LEGACY_RENEGOTIATION_DISABLED" in reason:
                    raise RuntimeError("TLS_POLICY_BLOCKED：对端未提供安全重协商，已停止连接。") from None
                if "CERTIFICATE_VERIFY_FAILED" in reason:
                    raise RuntimeError("TLS_POLICY_BLOCKED：证书验证失败，已停止连接。") from None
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
# 2026-12-22 zbzx.lzjtu.edu.cn：网站把 jQuery 2.2.3 起名 j.min.js，URL 看不出是 jQuery，iv8 加载时
# NodeList::CreateFromNativeCollection 空集合访问冲突。按脚本内容里的库签名再认一遍，避免站点随便起名就崩。
SKIP_SCRIPT_CONTENT_RE = re.compile(
    r"(jQuery requires a window|jQuery JavaScript Library|jquery\.org/license|Vue\.js v\d|@license React|"
    r"react(?:-dom)?\.production\.min|lodash\.com|momentjs\.com|ECharts|Element\s*UI|element-ui|Zepto\.js|underscore\.js|AngularJS v)",
    re.I)


def should_skip_script(url, code=""):
    """iv8 里不要 eval 的脚本：URL 名字命中的大 UI 库，或内容头 20KB 里有库签名（如 j.min.js 实际是 jQuery）。"""
    if SKIP_SCRIPT_RE.search(url or ""):
        return True
    head = (code or "")[:20000]
    return bool(head and SKIP_SCRIPT_CONTENT_RE.search(head))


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


_FORM_CIPHER_RT = {"ctx": None, "source_ctx": None, "page_ok": False}
_FORM_CIPHER_SOURCES = {}
_JQ_SHIM = """
(function () {
  if (typeof window.$ === 'function' && typeof window.$.isArray === 'function') return;
  function jq() { return jq; }
  jq.isArray = Array.isArray || function (x) { return Object.prototype.toString.call(x) === '[object Array]'; };
  jq.each = function (obj, cb) {
    if (obj == null) return obj;
    if (typeof obj.length === 'number' && typeof obj !== 'function') {
      for (var i = 0; i < obj.length; i++) { if (cb.call(obj[i], i, obj[i]) === false) break; }
    } else {
      for (var k in obj) { if (Object.prototype.hasOwnProperty.call(obj, k) && cb.call(obj[k], k, obj[k]) === false) break; }
    }
    return obj;
  };
  jq.extend = function () {
    var t = arguments[0] || {};
    for (var i = 1; i < arguments.length; i++) { var s = arguments[i] || {}; for (var k in s) t[k] = s[k]; }
    return t;
  };
  jq.trim = function (s) { return s == null ? '' : String(s).replace(/^\\s+|\\s+$/g, ''); };
  jq.type = function (v) { return Array.isArray(v) ? 'array' : typeof v; };
  jq.parseJSON = function (s) { return JSON.parse(s); };
  jq.map = function (arr, cb) { var out = []; jq.each(arr, function (i, v) { out.push(cb(v, i)); }); return out; };
  window.jQuery = window.$ = jq;
})()
"""


def _cipher_ctx(ctx=None):
    """在 iv8 上下文里加载页面自己的加密/解密脚本（优先用页面 encryptData/decryptData；
    加载不到时才用内置 SM4/SM2 兜底）。优先复用瑞数 ctx；iv8 同一时刻不能开两个 JSContext。"""
    if ctx is None:
        if _FORM_CIPHER_RT["ctx"] is None:
            _FORM_CIPHER_RT["ctx"] = iv8.JSContext(environment=build_environment(PAGE_URL), config={"timezone": "Asia/Shanghai"})
        ctx = _FORM_CIPHER_RT["ctx"]
    if _FORM_CIPHER_RT["source_ctx"] is ctx:
        return ctx
    cfg = FORM_CIPHER or {}
    page_cfg = cfg.get("page") if isinstance(cfg.get("page"), dict) else {}
    urls = []
    for u in (page_cfg.get("scripts") or []):
        u = str(u or "")
        if u and u not in urls:
            urls.append(u)
    for u in (str(cfg.get("sm4Url") or ""), str(cfg.get("sm2Url") or "")):
        if u and u not in urls:
            urls.append(u)
    if not urls:
        raise RuntimeError("FORM_CIPHER 没有可加载的加解密脚本")
    sess = requests.Session()
    configure_session(sess)
    try:
        for u in urls:
            if u not in _FORM_CIPHER_SOURCES:
                _FORM_CIPHER_SOURCES[u] = http_get(sess, u, headers={"Accept": "*/*", "Referer": PAGE_URL}, timeout=REQUEST_TIMEOUT).text
    finally:
        try:
            sess.close()
        except Exception:
            pass
    try:
        ctx.eval(_JQ_SHIM)
    except Exception:
        pass
    for u in urls:
        try:
            ctx.eval(_FORM_CIPHER_SOURCES.get(u) or "")
        except Exception:
            pass
    page_ok = False
    if page_cfg.get("scripts"):
        efn = str(page_cfg.get("encryptFn") or "encryptData")
        dfn = str(page_cfg.get("decryptFn") or "decryptData")
        try:
            page_ok = bool(ctx.eval("typeof %s === 'function' && typeof %s === 'function'" % (efn, dfn)))
        except Exception:
            page_ok = False
    _FORM_CIPHER_RT["source_ctx"] = ctx
    _FORM_CIPHER_RT["page_ok"] = page_ok
    if page_ok:
        try:
            print("表单加密：使用页面自身的 %s/%s 加解密" % (
                page_cfg.get("encryptFn") or "encryptData", page_cfg.get("decryptFn") or "decryptData"))
        except Exception:
            pass
    return ctx


def cipher_serialize(data):
    """内置兜底：和页面 encryptData 一样把对象拼成 a=1&b=2（数组重复同名键；不 URL 编码；跳过 None/undefined）。"""
    parts = []
    if isinstance(data, dict):
        for k, v in data.items():
            if v is None:
                continue
            if isinstance(v, (list, tuple)):
                for x in v:
                    if x is not None:
                        parts.append("%s=%s" % (k, "true" if x is True else ("false" if x is False else x)))
            else:
                parts.append("%s=%s" % (k, "true" if v is True else ("false" if v is False else v)))
    return "&".join(parts)


def cipher_encrypt_body(data, ctx=None):
    """先用页面自己的 encryptData 加密（返回密文字段 + 本次密钥）；页面函数不可用时退回内置 SM4/SM2。
    返回 ({dataField: 密文, keyField: 加密后的密钥}, 明文密钥)。"""
    cfg = FORM_CIPHER or {}
    ctx = _cipher_ctx(ctx)
    page_cfg = cfg.get("page") if isinstance(cfg.get("page"), dict) else {}
    if _FORM_CIPHER_RT.get("page_ok") and page_cfg.get("scripts"):
        efn = str(page_cfg.get("encryptFn") or "encryptData")
        try:
            raw = ctx.eval("JSON.stringify((%s)(%s))" % (efn, json.dumps(data)))
            res = json.loads(raw) if isinstance(raw, str) and raw else None
        except Exception:
            res = None
        if isinstance(res, dict):
            df = str(page_cfg.get("dataField") or cfg.get("dataField") or "chipherData")
            kf = str(page_cfg.get("keyField") or cfg.get("keyField") or "chipherKey")
            if df in res and kf in res:
                key = ""
                for k, v in res.items():
                    if k not in (df, kf) and isinstance(v, str) and v:
                        key = v
                        break
                if key:
                    return {df: str(res[df]), kf: str(res[kf])}, key
    # 内置兜底：页面 SM4/SM2
    plain = cipher_serialize(data)
    key = "".join(random.choice("0123456789abcdef") for _ in range(32))
    try:
        cdata = ctx.eval("sm4.encrypt(%s, %s)" % (json.dumps(plain), json.dumps(key)))
        ckey = ctx.eval("sm2.doEncrypt(%s, %s)" % (json.dumps(key), json.dumps(str(cfg.get("pub") or ""))))
    except Exception as exc:
        raise RuntimeError("表单加密失败：页面 encryptData 不可用，内置 SM4/SM2 也没跑起来（%s）" % exc)
    return {str(cfg.get("dataField") or "chipherData"): str(cdata),
            str(cfg.get("keyField") or "chipherKey"): str(ckey)}, key


def cipher_decrypt_text(text, key, ctx=None):
    """先用页面自己的 decryptData 解密；不行再用内置 SM4 兜底；不是加密响应就原样返回。"""
    cfg = FORM_CIPHER or {}
    if not cfg or not key or not isinstance(text, str):
        return text
    try:
        obj = json.loads(text)
    except Exception:
        return text
    if not isinstance(obj, dict):
        return text
    data_field = str(cfg.get("dataField") or "chipherData")
    enc = obj.get(data_field)
    if not isinstance(enc, str) or not enc.strip():
        return text
    ctx = _cipher_ctx(ctx)
    page_cfg = cfg.get("page") if isinstance(cfg.get("page"), dict) else {}
    if _FORM_CIPHER_RT.get("page_ok") and page_cfg.get("scripts"):
        dfn = str(page_cfg.get("decryptFn") or "decryptData")
        attempts = [
            "(%s)(%s, %s)" % (dfn, json.dumps(obj), json.dumps(str(key))),
            "(%s)(%s, %s)" % (dfn, json.dumps(enc), json.dumps(str(key))),
            "(%s)(%s, %s)" % (dfn, json.dumps(text), json.dumps(str(key))),
        ]
        for call in attempts:
            try:
                raw = ctx.eval("JSON.stringify(%s)" % call)
                if not isinstance(raw, str) or not raw or raw == "undefined":
                    continue
                parsed = json.loads(raw)
                if isinstance(parsed, (dict, list)):
                    return json.dumps(parsed, ensure_ascii=False)
                if isinstance(parsed, str) and parsed.strip():
                    try:
                        again = json.loads(parsed)
                        if isinstance(again, (dict, list)):
                            return json.dumps(again, ensure_ascii=False)
                    except Exception:
                        pass
                    if parsed.strip()[:1] in "{[":
                        return parsed
            except Exception:
                continue
    try:
        plain = ctx.eval("sm4.decrypt(%s, %s)" % (json.dumps(enc), json.dumps(str(key))))
        if isinstance(plain, str) and plain.strip():
            return plain
    except Exception:
        pass
    return text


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
        resp = first_resp if first_resp is not None else http_get(session, target, timeout=REQUEST_TIMEOUT, allow_redirects=False)
        rounds = max(int(max_rounds), 1)
        for _ in range(rounds):
            if not _is_jiasule_challenge(resp):
                return resp
            cookie_text = _run_jiasule_page(resp.text, target, resp.headers)
            sync_cookies_text(session, cookie_text, domain=urllib.parse.urlparse(target).hostname)
            resp = http_get(session, target, timeout=REQUEST_TIMEOUT, allow_redirects=False)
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
    configure_session(session)
    resp = http_get(session, CHALLENGE_URL, timeout=REQUEST_TIMEOUT, allow_redirects=False)
    try:
        js_url = extract_rs_script(resp.text, CHALLENGE_URL)
    except RuntimeError:
        # 2026-12-20：别只说找不到脚本；把 HTTP 状态和响应开头写出来（常见是 400 空页面：被限流/封禁，或 CHALLENGE_URL 不对）
        raise RuntimeError("页面上没有找到 r='m' 的外链脚本（挑战页 %s 返回 HTTP %s，响应 %d 字节：%r；可能被限流/封禁或地址不是挑战页）"
                           % (CHALLENGE_URL, resp.status_code, len(resp.text), resp.text[:80]))
    js = http_get(session, js_url, headers={"Accept": "*/*", "Referer": CHALLENGE_URL}, timeout=REQUEST_TIMEOUT)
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
    # 2026-12-20：固定 sleep(600) 改成小步轮询，P 配对 cookie 一出现就继续（最多等 600ms）。
    waited = 0
    while True:
        if waited:
            ctx.eval("window.__iv8__.eventLoop.sleep(60)")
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
        if p_value or waited >= 600:
            break
        waited += 60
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
    # 2026-12-22 www.fangdi.com.cn：服务器要求第二段页面请求带 Referer（浏览器刷新/跳转都会带当前地址），
    # 不带会被 302 到 /index.html。补成浏览器导航/刷新时的请求头。
    _nav_headers = {
        "Referer": PAGE_URL,
        "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8",
        "Upgrade-Insecure-Requests": "1",
        "Sec-Fetch-Dest": "document", "Sec-Fetch-Mode": "navigate",
        "Sec-Fetch-Site": "same-origin", "Sec-Fetch-User": "?1",
    }
    resp2 = http_get(session, PAGE_URL, headers=_nav_headers, timeout=REQUEST_TIMEOUT, allow_redirects=False)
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
    for _ui, u in enumerate(urls[:30]):
        # iv8 加载某些大 UI 库会原生崩溃（实测 jQuery 触发 0xC0000005），这里先跳过；签名/瑞数参数不靠它们
        if should_skip_script(u):
            continue
        # 2026-12-23 www.nhc.gov.cn：第三方统计脚本（挂起/超时的域名）不能拖住整轮准备；
        # 保护脚本（第 1 个 r='m'）照常重试，其它附带脚本用短超时、不重试。
        _is_main = (_ui == 0)
        try:
            js = http_get(session, u, headers={"Accept": "*/*", "Referer": PAGE_URL},
                          timeout=(REQUEST_TIMEOUT if _is_main else min(REQUEST_TIMEOUT, 5)),
                          retries=(3 if _is_main else 1))
        except Exception:
            continue
        if js.status_code != 200:
            continue
        if should_skip_script(u, js.text):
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
        if should_skip_script(url, code):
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
    for _ui, u in enumerate(urls[:30]):
        if should_skip_script(u):
            continue
        _is_main = (_ui == 0)
        try:
            js = http_get(session, u, headers={"Accept": "*/*", "Referer": page_url},
                          timeout=(REQUEST_TIMEOUT if _is_main else min(REQUEST_TIMEOUT, 5)),
                          retries=(2 if _is_main else 1))
        except Exception:
            continue
        if js.status_code != 200:
            continue
        if should_skip_script(u, js.text):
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
        if should_skip_script(url, code):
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
        configure_session(session)
        apply_extra_cookies(session)
        resp = http_get(session, PAGE_URL, timeout=REQUEST_TIMEOUT, allow_redirects=True)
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
        # 2026-12-20：固定 sleep(1000) 改成轮询：页面自己发出的接口 XHR 出现后再等 300ms 就继续；
        # 没有接口 XHR 的 SSR 页面仍等满 1000ms，行为与原来一致。
        _waited, _hit_at = 0, None
        while _waited < 1000:
            ctx.eval("window.__iv8__.eventLoop.sleep(100)")
            _waited += 100
            if _hit_at is None and capture_xhr_entry(ctx, 0, API_MATCH):
                _hit_at = _waited
            if _hit_at is not None and _waited - _hit_at >= 300:
                break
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


def wait_for_xhr_entry(ctx, start_index=0, api_match=None, max_ms=900, step_ms=80):
    """小步推进 iv8 事件循环直到捕获到目标 XHR（或到上限）；替代固定 sleep，命中即返回。"""
    waited = 0
    while True:
        entry = capture_xhr_entry(ctx, start_index, api_match)
        if entry:
            return entry
        if waited >= max_ms:
            return None
        step = min(step_ms, max_ms - waited)
        try:
            ctx.eval("window.__iv8__.eventLoop.sleep(%d)" % step)
        except Exception:
            pass
        waited += step


def _sign_sorted_params(params):
    """把请求参数扁平化并按 key 排序成 k=v&k2=v2（给内置签名模板用）。"""
    if not isinstance(params, dict):
        return ""
    flat = {}

    def walk(prefix, val):
        if isinstance(val, dict):
            for k in sorted(val.keys(), key=lambda x: str(x)):
                walk((prefix + "." + str(k)) if prefix else str(k), val[k])
        elif isinstance(val, (list, tuple)):
            for i, x in enumerate(val):
                walk("%s.%d" % (prefix, i), x)
        else:
            if val is True:
                s = "true"
            elif val is False:
                s = "false"
            elif val is None:
                s = "null"
            elif isinstance(val, (dict, list)):
                s = json.dumps(val, ensure_ascii=False, separators=(",", ":"))
            else:
                s = str(val)
            flat[prefix] = s

    walk("", params)
    return "&".join("%s=%s" % (k, flat[k]) for k in sorted(flat.keys()))


def _sign_builtin(params, url=None, method=None):
    """内置签名模板（纯 Python，不依赖页面 JS；config.json 的 sign.algo 选择）。返回 None 表示未配置/未知算法。"""
    if not SIGN_ALGO:
        return None
    target = url or API_URL
    path = urllib.parse.urlparse(target).path or "/"
    t_ms = str(int(time.time() * 1000))
    secret = SIGN_SECRET or ""
    query = _sign_sorted_params(params if isinstance(params, dict) else {})
    algo = SIGN_ALGO.strip().lower()
    if algo == "md5_time_path":
        raw = "%s_%s_%s" % (t_ms, path, secret)
        sig = hashlib.md5(raw.encode("utf-8")).hexdigest()
    elif algo == "sha1_md5_time_path":
        raw = "%s_%s_%s" % (t_ms, path, secret)
        sig = hashlib.md5(hashlib.sha1(raw.encode("utf-8")).hexdigest().encode("utf-8")).hexdigest()
    elif algo == "md5_params_secret":
        raw = "%s%s%s" % (secret, query, secret)
        sig = hashlib.md5(raw.encode("utf-8")).hexdigest()
    elif algo == "hmac_sha256_params":
        msg = query if query else "%s_%s" % (t_ms, path)
        sig = hmac.new(secret.encode("utf-8"), msg.encode("utf-8"), hashlib.sha256).hexdigest()
    else:
        return None
    res = {SIGN_HEADER or "sign": sig}
    if SIGN_TIME_HEADER:
        res[SIGN_TIME_HEADER] = t_ms
    if SIGN_PATH_HEADER:
        res[SIGN_PATH_HEADER] = path
    for k, v in (SIGN_EXTRA_HEADERS or {}).items():
        res[str(k)] = str(v)
    return res


def _sign_js(ctx, params, url=None, method=None):
    """执行用户配置的 SIGN_JS 函数（在 iv8 页面上下文里，可调用页面自己的签名函数/CryptoJS）。"""
    if ctx is None or not (SIGN_JS or "").strip():
        return None
    target = url or API_URL
    path = urllib.parse.urlparse(target).path or "/"
    t_ms = str(int(time.time() * 1000))
    js_src = SIGN_JS.strip()
    if re.match(r"^(?:async\s+)?function\b", js_src) or "=>" in js_src or (js_src.startswith("(") and js_src.endswith(")")):
        fn_expr = "(%s)" % js_src
    else:
        # 允许直接写函数体（如 return {sign: hex_md5(...)};）
        fn_expr = "(new Function('url','path','params','time','secret', %s))" % json.dumps(js_src)
    ctx.expose({"url": target, "path": path, "params": params if isinstance(params, dict) else {},
                "time": t_ms, "secret": SIGN_SECRET or ""}, "signInput")
    out = ctx.eval("""
        (function () {
            var inp = window.__iv8__.data.signInput;
            var fn = %s;
            if (typeof fn !== 'function') return null;
            var out = fn(inp.url, inp.path, inp.params, inp.time, inp.secret, %s);
            if (out && typeof out.then === 'function') return null;
            return out;
        })()
    """ % (fn_expr, json.dumps(method or HTTP_METHOD)), to_py=True)
    if isinstance(out, dict):
        # 保留原始类型（如 timestamp 是数字）：请求头统一 str()，写回 JSON body 时保持数字类型
        return {str(k): v for k, v in out.items() if v is not None}
    if isinstance(out, str) and out:
        return {SIGN_HEADER or "sign": out}
    return None


def page_sign(ctx, params, url=None, method=None):
    """签名引擎：优先级 SIGN_ALGO（内置模板）> SIGN_JS（页面 JS 函数）> 旧全局 getSign/jsonMD5ToStr。
    返回要加到接口请求上的请求头字典。"""
    try:
        res = _sign_builtin(params, url=url, method=method)
        if res is not None:
            return res
        res = _sign_js(ctx, params, url=url, method=method)
        if res is not None:
            return res
    except Exception as exc:
        print("签名计算失败：", exc)
        return {}
    # 旧模式：有些站（药监这类）的接口要页面自己算的签名头 sign + timestamp：用页面 ajax.js 的 getSign/jsonMD5ToStr 算。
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


def _apply_page_sign(ctx, body_obj, method, api_url):
    """调用 page_sign；SIGN_BODY_FIELDS 里的字段写回 body_obj（保留类型），其余作为请求头返回。"""
    extra = {}
    if not isinstance(body_obj, dict):
        return extra, body_obj
    _bf = list(SIGN_BODY_FIELDS or [])
    sign_params = {k: v for k, v in body_obj.items() if k not in _bf} if _bf else body_obj
    try:
        signed = page_sign(ctx, sign_params, url=api_url, method=method) or {}
    except Exception as exc:
        print("签名计算失败：", exc)
        signed = {}
    for k, v in signed.items():
        if k in _bf:
            if isinstance(v, float) and v.is_integer():
                v = int(v)  # JS number 转过来可能是 1798008595367.0，写回 JSON 保持整数
            body_obj[k] = v
        else:
            extra[k] = v
    return extra, body_obj


def get_token(ctx, body, referer=PAGE_URL, api_url=None, api_match=None, form=False, method=None):
    """在 iv8 里发一次接口请求；页面 JS 改写后，netLog 里就是带签名的请求。body 可以是 dict 或 str。
    2026-12-19：api_url/api_match 可换（翻页接口和搜索提交不是同一个地址时用；相对地址按当前页面解析）；form=True 强制按表单编码发；method 可换 GET/POST。"""
    api_url = api_url or API_URL
    api_match = api_match or API_MATCH
    method = (method or HTTP_METHOD).upper()
    if isinstance(body, dict):
        body_obj = dict(body)
        body_text = json.dumps(body_obj, ensure_ascii=False, separators=(",", ":"))
    else:
        body_text = body if isinstance(body, str) else json.dumps(body, ensure_ascii=False)
        try:
            body_obj = json.loads(body_text)
        except Exception:
            body_obj = {}
    extra, body_obj = _apply_page_sign(ctx, body_obj, method, api_url)
    if isinstance(body_obj, dict):
        body_text = json.dumps(body_obj, ensure_ascii=False, separators=(",", ":"))
    qs = urllib.parse.urlencode(body_obj, doseq=True) if (method == "GET" and isinstance(body_obj, dict)) else ""
    url = api_url + ((("&" if "?" in api_url else "?") + qs) if qs else "")
    before = ctx.eval("window.__iv8__.netLog.entries.length")
    extra_pairs = [[str(k), str(v)] for k, v in extra.items()]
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
            })()
        """)
    entry = wait_for_xhr_entry(ctx, before, api_match, max_ms=900, step_ms=80)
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


def cipher_decrypt_response(resp, key, ctx=None):
    """表单加密接口：用本次请求的密钥把响应里的密文解成明文，包装成 XhrResponse。
    页面解密函数和内置算法都没解开时明确报错，不把密文当业务 JSON 继续（避免静默抓到 0 条）。"""
    if not FORM_CIPHER or not key:
        return resp
    text = getattr(resp, "text", "") or ""
    plain = cipher_decrypt_text(text, key, ctx)
    if plain == text:
        cfg = FORM_CIPHER or {}
        df = str(cfg.get("dataField") or "chipherData")
        try:
            obj = json.loads(text)
            enc = obj.get(df) if isinstance(obj, dict) else None
            if isinstance(enc, str) and len(enc.strip()) >= 32 and re.fullmatch(r"[0-9a-fA-F]+", enc.strip()):
                raise RuntimeError("响应是加密的（%s 密文），但页面解密函数和内置算法都没解开" % df)
        except RuntimeError:
            raise
        except Exception:
            pass
        return resp
    return XhrResponse(getattr(resp, "status_code", 0), plain, getattr(resp, "headers", None), getattr(resp, "encoding", None))


def get_token_async(ctx, body, referer=PAGE_URL, api_url=None, api_match=None, form=False, method=None):
    """和 get_token 一样在 iv8 里发起 XHR，但不推进事件循环：返回 (req, xhr_id)。
    加密站用：netLog 里的 body 是页面脚本加密后的正文；先把真实请求发出去，再把响应 add_resource
    注回同一个 XHR，让页面脚本把 responseText 解密成明文。"""
    api_url = api_url or API_URL
    api_match = api_match or API_MATCH
    method = (method or HTTP_METHOD).upper()
    if isinstance(body, dict):
        body_obj = dict(body)
        body_text = json.dumps(body_obj, ensure_ascii=False, separators=(",", ":"))
    else:
        body_text = body if isinstance(body, str) else json.dumps(body, ensure_ascii=False)
        try:
            body_obj = json.loads(body_text)
        except Exception:
            body_obj = {}
    extra, body_obj = _apply_page_sign(ctx, body_obj, method, api_url)
    if isinstance(body_obj, dict):
        body_text = json.dumps(body_obj, ensure_ascii=False, separators=(",", ":"))
    qs = urllib.parse.urlencode(body_obj, doseq=True) if (method == "GET" and isinstance(body_obj, dict)) else ""
    url = api_url + ((("&" if "?" in api_url else "?") + qs) if qs else "")
    before = ctx.eval("window.__iv8__.netLog.entries.length")
    extra_pairs = [[str(k), str(v)] for k, v in extra.items()]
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
    rec = None
    try:
        ctx.add_resource(url=req["url"], body=resp.text, status=resp.status_code, headers=dict(resp.headers))
        ctx.eval("window.__iv8__.eventLoop.drain()")
        _rec_js = """
            (function () {
                var r = (window.__iv8_xhrs || {})[%d];
                return r ? {done: r.done, status: r.status, text: r.text, error: r.error} : null;
            })()
        """ % int(xid)
        # 轮询页面脚本是否已把明文写回 XHR（最多 300ms，完成立即继续）
        _waited = 0
        while True:
            rec = ctx.eval(_rec_js, to_py=True)
            if isinstance(rec, dict) and rec.get("done") and isinstance(rec.get("text"), str) and rec.get("text") != "":
                break
            if _waited >= 300:
                break
            ctx.eval("window.__iv8__.eventLoop.sleep(50)")
            _waited += 50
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
    try:
        _extra, body_obj = _apply_page_sign(None, body_obj, method, target)
        for _sk, _sv in (_extra or {}).items():
            headers[str(_sk)] = str(_sv)
    except Exception:
        pass
    if method == "GET":
        qs = urllib.parse.urlencode(body_obj, doseq=True) if isinstance(body_obj, dict) else ""
        url = target + ((("&" if "?" in target else "?") + qs) if qs else "")
        return http_get(session, url, headers=headers, timeout=REQUEST_TIMEOUT)
    if BODY_KIND == "form":
        headers["Content-Type"] = "application/x-www-form-urlencoded"
        data = urllib.parse.urlencode(body_obj or {}, doseq=True).encode("utf-8")
        return http_post(session, target, data=data, headers=headers, timeout=REQUEST_TIMEOUT)
    if BODY_KIND == "multipart":
        for hk in list(headers):
            if hk.lower() == "content-type":
                del headers[hk]
        files = {k: (None, v if isinstance(v, str) else json.dumps(v, ensure_ascii=False))
                 for k, v in (body_obj.items() if isinstance(body_obj, dict) else [])}
        return http_post(session, target, files=files, headers=headers, timeout=REQUEST_TIMEOUT)
    headers["Content-Type"] = "application/json"
    if isinstance(body, str) and not SIGN_BODY_FIELDS:
        data = body.encode("utf-8")
    else:
        data = json.dumps(body_obj, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    return http_post(session, target, data=data, headers=headers, timeout=REQUEST_TIMEOUT)
''')

COLLECT_T = string.Template(r'''# -*- coding: utf-8 -*-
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

from common import (API_URL, EXTRA_HEADERS, FORM_CIPHER, HTTP_METHOD, PAGE_URL, REQUEST_TIMEOUT, RUNTIME_CONFIG, WRAPPED_XHR, api_headers, apply_extra_cookies, cipher_decrypt_response, cipher_encrypt_body, direct_fetch, document_headers, finish_xhr_in_iv8,
                    get_token, get_token_async, html_form_list, http_get, http_post, is_full_html,
                    open_html_context, prepare_round, set_session_cookie, sync_ctx_cookies)

OUTPUT_DIR = Path(__file__).resolve().parent.parent / "响应数据"

# ==================== 配置区 ====================
START_PAGE = $START_PAGE
END_PAGE = $END_PAGE                      # 0 = 自动抓完全部页（到最大页数/空页自动停）；手改数字可限制最大页
RESUME = $RESUME                     # True：result.json 没抓完（endPage 小于目标结束页）时从下一页继续；False：每次从头抓
MAX_PAGES = $MAX_PAGES                   # 自动模式安全上限（防止接口异常时无限翻页）
TOTAL_PATH = ""                   # 可选手填：总数路径（如 "data.shopCount" 或 ["data","total"]）；留空自动识别
TOTAL_PAGES_PATH = ""             # 可选手填：总页数路径（如 "data.totalPages"）
PAGE_FIELD = ""                   # 可选手填：页码字段路径（覆盖 PAGING.page，如 "criteriaJson.pageIndex"）
PAGE_ZERO_BASED = None            # 可选手填：True=页码从 0 开始，False=从 1 开始，None=自动
PAGE_SIZE = $PAGE_SIZE
PAGE_DELAY = 0.5                  # 每页间隔秒数（另有 0~0.5s 随机抖动）；被 WAF 限流时自动上调
PAGE_DELAY_MAX = 5.0              # 自适应测试时翻页间隔的上限（秒）
PAGE_DELAY_STEPS = (0.5, 1.0, 2.0, 4.0, 5.0)  # 限流后自动测试的间隔阶梯
WAF_RETRY_WAITS = (8, 16, 30)     # 收到 WAF 403/429 拦截后的等待重试秒数
SEARCH = ""
DEFAULTS = $DEFAULTS
$CONFIG_NOTE

OUTPUT_FILE = OUTPUT_DIR / "result.json"
OUTPUT_JSONL = OUTPUT_DIR / "result.jsonl"   # 每页追加写入（每行一条 JSON 记录）；result.json 仍是完整汇总
BODY_FIELDS = $BODY_FIELDS
BODY_KIND = $BODY_KIND
BODY_TEMPLATE = $BODY_TEMPLATE
JSON_FIELDS = $JSON_FIELDS
PAGING = $PAGING
CAPTCHA = $CAPTCHA
HTML_SPEC = $HTML_SPEC
IMAGE_SPEC = $IMAGE_SPEC

# ==================== 输出 / 去重 / 运维配置（可被 config.json 覆盖） ====================
OUTPUT_FORMATS = $OUTPUT_FORMATS  # 可选：json/jsonl/csv/sqlite；result.json 总是写（断点续采依赖）
CSV_FILE = OUTPUT_DIR / "result.csv"
SQLITE_FILE = OUTPUT_DIR / "result.db"
DEDUPE_KEY = $DEDUPE_KEY                  # 跨页去重字段（点号路径，如 "id"/"data.id"/"url"）；留空 JSON 接口不去重
CLEAN_HTML = $CLEAN_HTML                # CSV/SQLite 输出时清洗字段里的 HTML 标签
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

$HTML_LIB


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
        _put(str(ek), str(ev))
    # 2026-12-20：插件导出的点击请求头值（Authorization/EncryptAesKey/language 等），最后合并（优先于页面默认头）
    for ek, ev in (EXTRA_HEADERS or {}).items():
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

ROW_KEYS = ("rows", "list", "items", "records", "content", "result", "resultlist", "datas", "data", "root")


def pick_protocol_error(payload):
    """识别 GraphQL / JSON-RPC 的协议层错误对象（不能当正常数据行保存）。"""
    if not isinstance(payload, dict):
        return ""
    if isinstance(payload.get("errors"), list) and payload.get("errors"):
        data = payload.get("data")
        if data in (None, {}, []) or not isinstance(data, (dict, list)):
            first = payload["errors"][0]
            if isinstance(first, dict):
                return str(first.get("message") or first.get("error") or first)[:300]
            return str(first)[:300]
    if isinstance(payload.get("error"), dict):
        if payload.get("result") is None:
            err = payload["error"]
            return str(err.get("message") or err.get("code") or err)[:300]
    if payload.get("jsonrpc") and payload.get("error") is not None and payload.get("result") is None:
        return str(payload.get("error"))[:300]
    return ""


def pick_rows(payload):
    """递归找“行列表”：先看常见键名（可嵌套、可为 JSON 字符串），没有就取最大的带对象元素的 list。
    errors/error 分支不是业务数据，跳过。"""
    if isinstance(payload, list):
        return payload
    candidates = []

    def walk(obj, depth=0):
        if depth > 5 or not isinstance(obj, dict):
            return
        for k, v in obj.items():
            kl = str(k).lower()
            if kl in ("errors", "error"):
                continue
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
              "totalrows", "totalrecord", "totalrecords", "sumcount", "count",
              "totalnum", "totalnumber", "totalcnt", "totalhits", "totalresults",
              "turnpagetotalnum", "recordcount", "rowcount", "itemcount", "resultcount", "datacount",
              "listcount", "hits", "found", "numfound", "counttotal")
_TOTAL_KEY_PRIORITY = {k: i for i, k in enumerate(TOTAL_KEYS)}


def pick_total_found(payload, rows_len=None):
    """递归找总数（只走 dict，不进数组，免得把行里的 count 当总数）；找不到返回 None。
    按 TOTAL_KEYS 优先级选择（totalCount 优先于 count），不受 JSON 键顺序影响；
    标准键都没有时再对模糊字段打分，且数值不能小于本页条数。"""
    found = []

    def walk(obj, depth=0):
        if depth > 5 or not isinstance(obj, dict):
            return
        for k, v in obj.items():
            kl = re.sub(r"[^a-z0-9]", "", str(k).lower())
            if kl in _TOTAL_KEY_PRIORITY:
                num = None
                if isinstance(v, (int, float)) and not isinstance(v, bool):
                    num = int(v)
                elif isinstance(v, str) and re.sub(r"[,\s]", "", v).isdigit():
                    num = int(re.sub(r"[,\s]", "", v))
                if num is not None and num >= 0:
                    found.append((_TOTAL_KEY_PRIORITY[kl], depth, num))
            if isinstance(v, dict):
                walk(v, depth + 1)

    walk(payload)
    if found:
        found.sort(key=lambda x: (x[0], x[1], -x[2]))
        return found[0][2]
    fuzzy = []
    neg = re.compile(r"(page|pagesize|limit|perpage|offset|start|size|time|timestamp|date|status|code|level|type|ratio|rate|percent|weight|score|price|money|phone|mobile|tel|card|id|width|height|age|year|month|day)")
    core = re.compile(r"(total|count|hits|found|record|records|rows|result|results|num|number)")

    def walk2(obj, depth=0):
        if depth > 5 or not isinstance(obj, dict):
            return
        for k, v in obj.items():
            kl = re.sub(r"[^a-z0-9]", "", str(k).lower())
            num = None
            if isinstance(v, (int, float)) and not isinstance(v, bool):
                num = int(v)
            elif isinstance(v, str) and re.sub(r"[,\s]", "", v).isdigit():
                num = int(re.sub(r"[,\s]", "", v))
            if num is not None and num > 0 and core.search(kl) and not neg.search(kl):
                if rows_len is not None and num < rows_len:
                    continue
                sc = 0
                if kl in TOTAL_KEYS:
                    sc += 6
                if "total" in kl:
                    sc += 3
                if "count" in kl:
                    sc += 3
                if kl.endswith("count") or kl.startswith("count"):
                    sc += 1
                if any(x in kl for x in ("hits", "found", "record", "rows", "result")):
                    sc += 2
                if any(x in kl for x in ("num", "number")):
                    sc += 1
                if rows_len is not None and num > rows_len:
                    sc += 2
                if depth == 0:
                    sc += 1
                fuzzy.append((sc, num, kl))
            if isinstance(v, dict):
                walk2(v, depth + 1)

    walk2(payload)
    if not fuzzy:
        return None
    fuzzy.sort(key=lambda x: (-x[0], -x[1]))
    return fuzzy[0][1]


TOTAL_PAGE_KEYS = ("totalpages", "totalpage", "totalpagecount", "maxpage", "maxpages", "pagecount")
HAS_NEXT_KEYS = ("hasnext", "hasmore", "hasnextpage", "morepages", "hasnextrow", "nextpageavailable")
IS_LAST_KEYS = ("islast", "islastpage", "isend", "lastpage", "islastrow", "nopage")
CURSOR_OUT_KEYS = ("nextcursor", "next_cursor", "scrollid", "scroll_id", "searchafter", "pagetoken",
                   "nexttoken", "continuationtoken", "marker", "nextmark", "cursor")


def _num_or_none(v):
    if isinstance(v, bool):
        return None
    if isinstance(v, (int, float)):
        return int(v)
    if isinstance(v, str) and re.sub(r"[,\s]", "", v).isdigit():
        return int(re.sub(r"[,\s]", "", v))
    return None


def pick_total_pages(payload):
    """找总页数字段（totalPages / totalPage / pageCount / maxPage 等）；找不到返回 None。
    同时有 totalPage 和 pageCount 时优先 totalPage（有的接口 pageCount 表示每页条数）。"""
    prio = {k: i for i, k in enumerate(TOTAL_PAGE_KEYS)}
    found = []

    def walk(obj, depth=0):
        if depth > 5 or not isinstance(obj, dict):
            return
        for k, v in obj.items():
            kl = re.sub(r"[^a-z0-9]", "", str(k).lower())
            if kl in prio:
                n = _num_or_none(v)
                if n is not None and n > 0:
                    found.append((prio[kl], depth, n))
            if isinstance(v, dict):
                walk(v, depth + 1)

    walk(payload)
    if not found:
        return None
    found.sort()
    return found[0][2]


def pick_has_next(payload):
    """找 hasNext / hasMore / isLast 这类布尔翻页标志；返回 True / False / None（没找到）。"""
    def as_bool(v):
        if isinstance(v, bool):
            return v
        if isinstance(v, str) and v.strip().lower() in ("true", "false"):
            return v.strip().lower() == "true"
        if isinstance(v, (int, float)) and v in (0, 1):
            return bool(v)
        return None

    res = None

    def walk(obj, depth=0):
        nonlocal res
        if res is not None or depth > 5 or not isinstance(obj, dict):
            return
        for k, v in obj.items():
            kl = re.sub(r"[^a-z0-9]", "", str(k).lower())
            b = as_bool(v)
            if b is not None and kl in HAS_NEXT_KEYS:
                res = b
                return
            if b is not None and kl in IS_LAST_KEYS:
                res = not b
                return
            if isinstance(v, dict):
                walk(v, depth + 1)

    walk(payload)
    return res


def pick_cursor_value(payload):
    """从响应 JSON 里取下一页游标（nextCursor / scrollId / pageToken / searchAfter / cursor 等）；没有返回 None。"""
    order = {k: i for i, k in enumerate(CURSOR_OUT_KEYS)}
    found = []

    def walk(obj, depth=0):
        if depth > 5 or not isinstance(obj, dict):
            return
        for k, v in obj.items():
            kl = re.sub(r"[^a-z0-9]", "", str(k).lower())
            if kl in order and isinstance(v, (str, int)) and not isinstance(v, bool):
                sv = str(v).strip()
                if sv and sv.lower() not in ("0", "false", "null", "none"):
                    found.append((order[kl], sv))
            if isinstance(v, dict):
                walk(v, depth + 1)

    walk(payload)
    if not found:
        return None
    found.sort(key=lambda x: x[0])
    return found[0][1]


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


def fetch_page_resp(session, ctx, body, referer, page_doc_url=None, paging_action=None, request_url=None):
    _target_url = request_url or api_target_url()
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
            req, _xid = get_token_async(ctx, enc_body, referer, api_url=_target_url)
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
        req, xid = get_token_async(ctx, body, referer, api_url=_target_url)
        return send_captured_wrapped(session, ctx, req, None, xid)
    req = get_token(ctx, body, referer, api_url=_target_url)
    return send_captured(session, req)


def fetch_page_with_retry(session, ctx, body, referer, page_doc_url=None, paging_action=None, request_url=None):
    resp = fetch_page_resp(session, ctx, body, referer, page_doc_url, paging_action, request_url)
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
                resp = fetch_page_resp(session, ctx, body, referer, page_doc_url, paging_action, request_url)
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


$WRITER_LIB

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
    if v is None:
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
                 new_rows=None, reset_derived=False, next_page_url=None, page_url=None):
    metadata = {"totalCount": total_count, "startPage": START_PAGE, "endPage": int(last_page),
                "pageSize": PAGE_SIZE, "search": SEARCH, "completed": bool(completed), "nextCursor": next_cursor}
    if next_page_url is not None:
        metadata["nextPageUrl"] = next_page_url
    if page_url is not None:
        metadata["pageUrl"] = page_url
    if RUN_FINGERPRINT:
        metadata["configHash"] = RUN_FINGERPRINT
    state, errors = _STORE.commit(OUTPUT_FILE, _export_paths(), all_rows, metadata, OUTPUT_FORMATS, CLEAN_HTML,
                                  new_rows=new_rows, reset=reset_derived)
    if state == "different":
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


def _rows_signature(rows):
    try:
        raw = json.dumps(rows, ensure_ascii=False, sort_keys=True, default=str)
    except Exception:
        raw = repr(rows)
    return hashlib.sha1(raw.encode("utf-8")).hexdigest()


def main():
    global RUN_FINGERPRINT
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

    all_rows = []
    seen_row_keys = set()
    total_count = None
    html_files = []
    known_total = None
    resume_from = None
    output_errors = []
    run_t0 = time.monotonic()
    pages_done = 0
    html_spec = HTML_SPEC if isinstance(HTML_SPEC, dict) and HTML_SPEC else None
    html_spec_checked = bool(html_spec)
    cursor_value = None
    _pg_eff = _effective_paging()
    _cursor_mode = bool(_pg_eff.get("cursor") and (_pg_eff.get("mode") == "cursor" or not _pg_eff.get("page")))
    _via_form_mode = bool(_pg_eff.get("viaForm") and _pg_eff.get("action"))
    last_committed_page = start_page_i - 1
    derived_ready = False
    resume_next_url = ""
    resume_page_url = ""

    # ── 2) 断点续采：必须指纹、起始页、数据类型、游标都匹配；旧结果缺指纹不合并 ──
    if RESUME and OUTPUT_FILE.is_file():
        try:
            prev = json.loads(OUTPUT_FILE.read_text(encoding="utf-8"))
            if not isinstance(prev, dict):
                raise ValueError("result.json 根不是对象")
            prows_raw = prev.get("rows")
            if prows_raw is None:
                prows_raw = []
            if not isinstance(prows_raw, list):
                raise ValueError("rows 不是数组")
            prows = prows_raw
            pend = int(prev.get("endPage") or 0)
            ptotal = prev.get("totalCount")
            psize = int(prev.get("pageSize") or 0)
            psearch = prev.get("search") or ""
            pcfg = str(prev.get("configHash") or "")
            pstart = prev.get("startPage")
            pcompleted = bool(prev.get("completed"))
            target_end = end_page_i if end_page_i else 0
            if not target_end and ptotal:
                try:
                    target_end = (int(ptotal) + page_size_i - 1) // page_size_i
                except Exception:
                    target_end = 0
            no_resume = ""
            if not prows:
                no_resume = "上次没有已保存记录"
            elif _via_form_mode:
                no_resume = "表单翻页需要现场 token，不自动续采"
            elif not all(isinstance(x, dict) for x in prows):
                no_resume = "旧结果含非对象记录"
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
                if not target_end and pcompleted:
                    need_more = False
                if not need_more:
                    no_resume = "上次结果已完成到目标范围"
                elif _cursor_mode:
                    saved_cur = prev.get("nextCursor")
                    if not isinstance(saved_cur, str) or not saved_cur:
                        no_resume = "游标任务缺少下一页游标"
                    else:
                        cursor_value = saved_cur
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
                # 以主结果为准重建派生输出，避免上次中断时 JSONL/CSV/SQLite 停在半途；
                # 重建成功后续页只需增量追加本页新行。
                _resume_derived_errs = _write_derived_outputs(all_rows)
                output_errors.extend(_resume_derived_errs)
                derived_ready = True  # 各格式单独记录需重建状态
                print(f"检测到未抓完的 result.json：已抓 {len(all_rows)} 条，到第 {pend} 页 → 从第 {resume_from} 页继续（RESUME=True）")
        except Exception as exc:
            print("读取旧 result.json 失败，不续采，从头开始抓：", exc)
            all_rows = []
            resume_from = None
            total_count = None
            known_total = None
            cursor_value = None
            seen_row_keys = set()
            last_committed_page = start_page_i - 1
            derived_ready = False
    if resume_from is not None and not resume_next_url and not _cursor_mode:
        # 静态 HTML 链接翻页续采：新结果从 nextPageUrl 直接续；旧结果没有该字段时，
        # 从上一页保存的 page-N.html 里找「下一页」链接（避免又从第 1 页重复抓）。
        _prev_html_path = OUTPUT_DIR / f"page-{resume_from - 1}.html"
        _prev_html_text = ""
        if _prev_html_path.is_file() or resume_page_url:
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

    def _commit(next_cursor=None, completed=False, new_rows=None, next_page_url=None, page_url=None):
        nonlocal output_errors, last_committed_page, derived_ready
        reset_flag = not derived_ready
        errs = write_result(all_rows, total_count, last_committed_page,
                            next_cursor=next_cursor, completed=completed,
                            new_rows=new_rows, reset_derived=reset_flag,
                            next_page_url=next_page_url, page_url=page_url)
        for e in errs:
            if e not in output_errors:
                output_errors.append(e)
            print("输出提交警告：", e)
        result_ok = not any(str(e).startswith("result.json") for e in errs)
        if result_ok:
            # 只有失败的格式需要从主结果重建，其他格式继续追加。
            derived_ready = True
        return result_ok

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
            last_raw_sig = None
            consecutive_dup = 0
            # 静态 HTML 列表按页面上的「下一页/首页」链接翻页（2026-12-22 zbzx.lzjtu.edu.cn：4.htm 是第 2 页，链接在 HTML 里）
            static_page_url = resume_next_url
            static_link_mode = bool(resume_next_url)
            static_restarted = False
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
                        _doc_hdrs = document_headers(referer)
                        for _ek, _ev in (EXTRA_HEADERS or {}).items():
                            _doc_hdrs[_ek] = _ev
                        print(f"\n=== 第 {page} 页，页面链接 {static_page_url} ===")
                        try:
                            resp = http_get(session, static_page_url, headers=_doc_hdrs, timeout=REQUEST_TIMEOUT, allow_redirects=True)
                        except Exception as exc:
                            print("请求页面链接失败：", exc)
                            return 4
                    elif via_form and paging_fields is not None and page > first_page_this_run:
                        body = build_paging_body(paging_fields, page, page_size_i)
                        print(f"\n=== 第 {page} 页，翻页接口 {pg.get('action')} ===")
                        try:
                            resp = fetch_page_with_retry(session, ctx, body, page_doc_url, paging_action=pg.get("action"))
                        except Exception as exc:
                            print("拿签名后的请求失败：", exc)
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
                            return 4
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
                print("接口状态码：", resp.status_code)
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
                        break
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
                    if "$_ts" in text_body or "r='m'" in text_body or 'r="m"' in text_body:
                        print("注意：这页里有瑞数挑战标记（$_ts / r='m'），可能是挑战页，不是业务数据")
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
                            _xml_rows = extract_html_rows(_combined, html_spec, PAGE_URL)
                        except Exception as exc:
                            print("XML 记录解析失败：", exc)
                    _nt = _num_or_none(_xml_total)
                    if _nt is not None:
                        if known_total is None:
                            known_total = _nt
                        elif _nt != known_total:
                            print(f"提醒：第 {page} 页 XML 总数 {_nt} 与之前 {known_total} 不一致，仍按 {known_total} 计算")
                        total_count = known_total
                    else:
                        total_count = known_total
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
                            if end_page_i and end_page_i > total_pages:
                                print(f"提醒：结束页 {end_page_i} 超过最大页数 {total_pages}，实际最多抓到第 {total_pages} 页")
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
                    if new_rows:
                        consecutive_dup = 0
                    else:
                        consecutive_dup += 1
                        print(f"本页 {len(_xml_rows)} 条均与之前重复")
                    all_rows.extend(new_rows)
                    last_committed_page = page
                    stop_reason = ""
                    if not _recs:
                        stop_reason = "XML 记录集没有记录"
                    elif total_pages and page >= total_pages:
                        stop_reason = f"已到最大页数 {total_pages}（totalCount={total_count}，每页 {page_size_i} 条），停止翻页"
                    elif consecutive_dup >= 3:
                        stop_reason = "连续多页没有新数据，停止翻页"
                    elif not new_rows and not total_pages and not end_page_i:
                        stop_reason = "本页没有新数据，停止翻页"
                    completed_flag = (bool(stop_reason) or bool(end_page_i and page >= end_page_i)
                                      or bool(total_pages and page >= total_pages))
                    if not _commit(None, completed_flag, new_rows=new_rows):
                        return 4
                    print(f"已保存第 {page} 页进度：累计 {len(all_rows)} 条 -> {OUTPUT_FILE}")
                    _log_page_stats(page, total_pages)
                    if stop_reason:
                        print(stop_reason)
                        break
                    if end_page_i and page >= end_page_i:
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
                    if "$_ts" in text_body or "r='m'" in text_body or 'r="m"' in text_body:
                        print("注意：这页里有瑞数挑战标记（$_ts / r='m'），可能是挑战页，不是业务数据")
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
                    if html_rows:
                        # 下载的那一页可能是中间页（4.htm 是 2/5）：链接里有「首页」就从首页开始按链接顺序抓，避免漏掉前面的页
                        _first_link = (page_links or {}).get("first") or ""
                        if ext == "html" and _first_link:
                            static_link_mode = True
                            if (page == first_page_this_run and resume_from is None and not static_restarted
                                    and _first_link.rstrip("/") != current_doc_url.rstrip("/")):
                                print(f"发现分页首页链接：{_first_link}，改为从首页开始按页面链接抓取")
                                static_page_url = _first_link
                                static_restarted = True
                                if html_files and html_files[-1] == out_page:
                                    html_files.pop()
                                page_sleep()
                                continue
                        total_raw = html_total_raw
                        if total_raw is not None and total_raw < len(html_rows):
                            print(f"提醒：页面识别到的总数 {total_raw} 小于本页条数 {len(html_rows)}，已忽略该总数")
                            total_raw = None
                        if total_raw is not None:
                            if known_total is None:
                                known_total = total_raw
                            elif total_raw != known_total:
                                print(f"提醒：第 {page} 页页面总数 {total_raw} 与之前 {known_total} 不一致，仍按 {known_total} 计算")
                            total_count = known_total
                        else:
                            total_count = known_total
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
                        if new_rows:
                            consecutive_dup = 0
                        else:
                            consecutive_dup += 1
                            print(f"本页 {len(html_rows)} 条均与之前重复")
                        all_rows.extend(new_rows)
                        last_committed_page = page
                        stop_reason = ""
                        next_static_url = ""
                        _link_mode = bool(static_link_mode or static_page_url or (ext == "html" and (page_links or {}).get("next")))
                        if _link_mode:
                            static_link_mode = True
                            _next_link = (page_links or {}).get("next") or ""
                            _cur_norm = current_doc_url.rstrip("/")
                            _next_norm = _next_link.rstrip("/") if _next_link else ""
                            if not _next_link:
                                stop_reason = "页面没有下一页链接，已到最后一页"
                            elif _next_norm == _cur_norm or _next_norm in static_visited:
                                stop_reason = "下一页链接指回已抓过的页面，停止翻页"
                            elif end_page_i and page >= end_page_i:
                                stop_reason = ""
                                next_static_url = _next_link  # 保存下一页链接，续采时直接从这里开始
                            elif consecutive_dup >= 3:
                                stop_reason = "连续多页没有新数据，停止翻页"
                            else:
                                # 页面上的下一页链接最准；totalCount/pageSize 只用于显示，不提前截断
                                next_static_url = _next_link
                        else:
                            if total_pages > 0 and page >= total_pages:
                                stop_reason = f"已到最大页数 {total_pages}（totalCount={total_count}，每页 {page_size_i} 条），停止翻页"
                            elif end_page_i and page >= end_page_i:
                                stop_reason = ""
                            elif not new_rows:
                                if not total_pages and not end_page_i:
                                    stop_reason = "本页没有新数据，停止翻页"
                                elif consecutive_dup >= 3:
                                    stop_reason = "连续多页没有新数据，停止翻页"
                        completed_flag = (bool(stop_reason) or bool(end_page_i and page >= end_page_i)
                                          or (not _link_mode and total_pages > 0 and page >= total_pages))
                        if not _commit(None, completed_flag, new_rows=new_rows,
                                       next_page_url=next_static_url, page_url=current_doc_url):
                            return 4
                        print(f"已保存第 {page} 页进度：累计 {len(all_rows)} 条 -> {OUTPUT_FILE}")
                        _log_page_stats(page, total_pages)
                        if stop_reason:
                            print(stop_reason)
                            break
                        if end_page_i and page >= end_page_i:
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
                    if last_committed_page >= start_page_i or all_rows:
                        print("响应不是可解析的结构化列表，停止翻页（已保留之前的 JSON 结果）")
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
                if proto_err:
                    print("接口返回协议错误（按失败处理）：", proto_err)
                    return 4
                rows_all = pick_rows(payload)
                if not isinstance(rows_all, list):
                    rows_all = []
                _img_spec = IMAGE_SPEC if isinstance(IMAGE_SPEC, dict) else {}
                _img_urls = _runtime_image_urls(payload, _img_spec)
                _use_image = bool(_img_urls) and (_img_spec or not any(isinstance(x, dict) for x in rows_all))
                if _use_image:
                    rows_all = _build_image_rows(payload, page, _img_spec, session)
                else:
                    non_dict = [x for x in rows_all if not isinstance(x, dict)]
                    if non_dict:
                        print(f"提示：忽略 {len(non_dict)} 条非对象记录（本采集器只保存对象行）")
                        rows_all = [x for x in rows_all if isinstance(x, dict)]
                rows_raw = rows_all
                explicit_total = bool(TOTAL_PATH)
                total_raw = pick_total_found(payload, rows_len=len(rows_raw))
                if TOTAL_PATH:
                    _tn = _num_or_none(_dig_any(payload, TOTAL_PATH))
                    if _tn is not None:
                        total_raw = _tn
                if total_raw is not None and not explicit_total and total_raw < len(rows_raw):
                    print(f"提醒：返回的总数 {total_raw} 小于本页条数 {len(rows_raw)}，忽略该总数字段")
                    total_raw = None
                total_pages_meta = pick_total_pages(payload)
                if TOTAL_PAGES_PATH:
                    _pn = _num_or_none(_dig_any(payload, TOTAL_PAGES_PATH))
                    if _pn is not None:
                        total_pages_meta = _pn
                has_next = pick_has_next(payload)
                next_cursor = pick_cursor_value(payload) if _cursor_mode else None
                if total_raw is not None:
                    if known_total is None:
                        known_total = total_raw
                    elif total_raw != known_total:
                        print(f"提醒：第 {page} 页返回的总数 {total_raw} 与第 1 页 {known_total} 不一致（可能认错总数字段），仍按 {known_total} 计算")
                    total_count = known_total
                else:
                    total_count = known_total
                total_pages = 0
                if known_total and page_size_i:
                    try:
                        total_pages = (int(known_total) + page_size_i - 1) // page_size_i
                    except Exception:
                        total_pages = 0
                if not total_pages and total_pages_meta:
                    try:
                        total_pages = int(total_pages_meta)
                    except Exception:
                        total_pages = 0
                print("totalCount：", total_count if total_count is not None else "未知")
                if total_pages and page == first_page_this_run:
                    print("最大页数：", total_pages)
                    if end_page_i and end_page_i > total_pages:
                        print(f"提醒：结束页 {end_page_i} 超过最大页数 {total_pages}，实际最多抓到第 {total_pages} 页")
                raw_sig = _rows_signature(rows_raw)
                repeat_same = (page > first_page_this_run and raw_sig == last_raw_sig
                               and total_raw is None and total_pages_meta is None
                               and has_next is None and not _cursor_mode)
                if not rows_raw:
                    if explicit_empty_list(payload):
                        print("列表结构有效，包含 0 条记录。")
                    print("本页没有数据，停止翻页")
                    if last_committed_page >= start_page_i:
                        if _cursor_mode:
                            cursor_value = next_cursor or ""
                        if not _commit(cursor_value if _cursor_mode else None, True, new_rows=[]):
                            return 4
                    _log_page_stats(page, total_pages)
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
                if rows:
                    print("本页条数：", len(rows))
                    consecutive_dup = 0
                else:
                    print(f"本页 {len(rows_raw)} 条均与之前重复")
                    consecutive_dup += 1
                all_rows.extend(rows)
                last_committed_page = page
                if _cursor_mode:
                    cursor_value = next_cursor or ""
                stop_reason = ""
                if _cursor_mode and not next_cursor:
                    stop_reason = "接口没有返回下一页游标（cursor/scrollId/pageToken 等），停止翻页"
                elif has_next is False:
                    stop_reason = "接口 hasNext/hasMore=false，停止翻页"
                elif total_pages > 0 and page >= total_pages:
                    stop_reason = f"已到最大页数 {total_pages}（totalCount={known_total}，每页 {page_size_i} 条），停止翻页"
                elif repeat_same:
                    stop_reason = "连续两页响应相同且没有翻页依据，停止翻页"
                elif not rows and not total_pages and not end_page_i and consecutive_dup >= 2:
                    stop_reason = "连续多页没有新数据，停止翻页"
                end_reached = bool(end_page_i and page >= end_page_i)
                completed_flag = bool(stop_reason) or end_reached
                if not _commit(cursor_value if _cursor_mode else None, completed_flag, new_rows=rows):
                    return 4
                print(f"已保存第 {page} 页进度：累计 {len(all_rows)} 条 -> {OUTPUT_FILE}")
                _log_page_stats(page, total_pages)
                last_raw_sig = raw_sig
                if stop_reason:
                    print(stop_reason)
                    break
                if end_reached:
                    break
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
''')

RUN_CMD_T = r'''@echo off
chcp 65001 >nul
cd /d "%~dp0"
"C:\Users\Administrator\.conda\envs\py313\python.exe" -X utf8 翻页获取数据.py
echo.
pause
'''
