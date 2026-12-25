# -*- coding: utf-8 -*-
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


class CollectError(RuntimeError):
    """带状态码的失败原因：自检按 code 决定要不要重试、给什么提示，不用从日志里找字样。"""

    def __init__(self, code, message):
        super().__init__(message)
        self.code = code


def error_code(exc):
    """异常对应的状态码：自己抛的带 code；网络库的异常按类型归类；认不出返回空串。"""
    if isinstance(exc, CollectError):
        return exc.code
    name = type(exc).__name__.lower()
    if "ssl" in name or "certificate" in name:
        return "tls"
    if "timeout" in name or "connection" in name or "proxy" in name:
        return "network"
    return ""


# ==================== 站点常量（生成时填的，可改） ====================
UA = __UA__
CHALLENGE_URL = __CHALLENGE_URL__
PAGE_URL = __PAGE_URL__
API_URL = __API_URL__
API_MATCH = __API_MATCH__
O_NAME = __O_NAME__
P_NAME = __P_NAME__
ENABLE_NAME = __ENABLE_NAME__
HTTP_METHOD = __HTTP_METHOD__
BODY_KIND = __BODY_KIND__
SIGN_MODE = __SIGN_MODE__
WRAPPED_XHR = __WRAPPED_XHR__   # True：页面保护脚本会加密请求体/响应体，用 iv8 XHR 往返加解密
FORM_CIPHER = __FORM_CIPHER__   # 2026-12-23 表单加密接口（如 psbc）：请求用页面 SM4/SM2 加密成密文字段，响应用同一随机 SM4 密钥解密
SIGN_BODY_FIELDS = __SIGN_BODY_FIELDS__   # 2026-12-23 请求体里的签名字段（如 sign、timestamp）：由页面签名函数算出后写回 body（保留数值类型）
HAS_RUISHU = __HAS_RUISHU__   # True：瑞数挑战；False：纯加速乐站点，过 521 后直接请求接口
EXTRA_HEADERS = {}               # 接口请求另外要带的请求头（登录/鉴权头等）；启动时从 登录凭据.json 读，代码里不存值
EXTRA_COOKIES = {}               # 同上的 Cookie（并进 session）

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


__SETTINGS_LIB__


__ANALYSIS_LIB__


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


def load_credentials():
    """导出时点开请求带的请求头和 Cookie（含登录信息）单独放在 登录凭据.json，分享项目前删掉它就行。"""
    path = Path(__file__).resolve().parent / "登录凭据.json"
    if not path.is_file():
        return {}, {}
    try:
        data = json.loads(path.read_text(encoding="utf-8-sig"))
        return tuple({str(k): str(v) for k, v in dict(data.get(name) or {}).items()}
                     for name in ("extraHeaders", "extraCookies"))
    except (OSError, ValueError, TypeError, AttributeError):
        print("读取 登录凭据.json 失败，本次不带导出的请求头和 Cookie。")
    return {}, {}


def load_export_analysis():
    """导出件带的签名、解密函数（生成时已用自带对照核对过）放在 导出分析.json。"""
    path = Path(__file__).resolve().parent / "导出分析.json"
    if not path.is_file():
        return [], []
    try:
        data = json.loads(path.read_text(encoding="utf-8-sig"))
        return list(data.get("signers") or []), list(data.get("decrypts") or [])
    except (OSError, ValueError, TypeError, AttributeError):
        print("读取 导出分析.json 失败，本次不用导出件带的签名和解密函数。")
    return [], []


EXTRA_HEADERS, EXTRA_COOKIES = load_credentials()
EXPORT_SIGNERS, EXPORT_DECRYPTS = load_export_analysis()
RUNTIME_CONFIG = load_runtime_config()
_cfg = RUNTIME_CONFIG
if "bodyKind" in _cfg:
    BODY_KIND = _cfg["bodyKind"]
if "extraHeaders" in _cfg:       # config.json 里手填的盖过凭据文件里的同名项
    EXTRA_HEADERS = {**EXTRA_HEADERS, **_cfg["extraHeaders"]}
if "extraCookies" in _cfg:
    EXTRA_COOKIES = {**EXTRA_COOKIES, **_cfg["extraCookies"]}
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
                    raise CollectError("tls_blocked", "TLS_POLICY_BLOCKED：对端未提供安全重协商，已停止连接。") from None
                if "CERTIFICATE_VERIFY_FAILED" in reason:
                    raise CollectError("tls_blocked", "TLS_POLICY_BLOCKED：证书验证失败，已停止连接。") from None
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
        raise CollectError("cipher_failed", "FORM_CIPHER 没有可加载的加解密脚本")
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
        raise CollectError("cipher_failed", "表单加密失败：页面 encryptData 不可用，内置 SM4/SM2 也没跑起来（%s）" % exc)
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
            raise CollectError("challenge_failed", "加速乐挑战未通过（试了 %d 轮）：%s" % (rounds, target))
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
    raise CollectError("no_challenge_script", "页面上没有找到 r='m' 的外链脚本")


# ==================== 第一步：412 + 第一段 JS ====================
def fetch_stage1():
    session = requests.Session()
    configure_session(session)
    resp = http_get(session, CHALLENGE_URL, timeout=REQUEST_TIMEOUT, allow_redirects=False)
    try:
        js_url = extract_rs_script(resp.text, CHALLENGE_URL)
    except RuntimeError:
        # 2026-12-20：别只说找不到脚本；把 HTTP 状态和响应开头写出来（常见是 400 空页面：被限流/封禁，或 CHALLENGE_URL 不对）
        raise CollectError("no_challenge_script", "页面上没有找到 r='m' 的外链脚本（挑战页 %s 返回 HTTP %s，响应 %d 字节：%r；可能被限流/封禁或地址不是挑战页）"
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
    # 2026-12-20：固定 sleep(600) 改成小步轮询，P 配对 cookie 一出现就继续。
    # 2026-12-23 www.acftu.org：P 会先写一个过渡值，脚本过一会儿（定时/再次打开页面）才换成最终值；
    # 原来第一次看到 P 就返回，拿过渡值去请求仍返回 412。看到 P 后再等它连续两次不变（约 120ms），最多等 1200ms。
    # 脚本准备重新打开页面时，netLog 里那次跳转带的 cookieHeader 是最准确的最终值，优先用它。
    waited = 0
    last_p = ""
    stable = 0
    while True:
        res = ctx.eval("""
            (function () {
                var entries = window.__iv8__.netLog.entries || [];
                return { cookie: document.cookie || '',
                         href: location.href,
                         entries: entries.map(function (e) { return { url: e.url, cookieHeader: e.cookieHeader || '' }; }) };
            })()
        """, to_py=True)
        cookies = cookie_dict(res.get("cookie"))
        p_value = ""
        for e in res.get("entries", []):
            ev = cookie_dict(e.get("cookieHeader")).get(P_NAME, "")
            if ev:
                p_value = ev
        if not p_value:
            p_value = cookies.get(P_NAME, "")
        if p_value:
            if p_value == last_p:
                stable += 1
            else:
                last_p = p_value
                stable = 0
            if stable >= 2:
                break
        if waited >= 1200:
            break
        ctx.eval("window.__iv8__.eventLoop.sleep(60)")
        waited += 60
    return p_value, cookies, res


def stage2_target_url(res):
    """第二段请求的地址：保护脚本会自己重新打开一个地址（netLog 里带 P cookie 的那次跳转；瑞数会把页面地址上
    旧的动态参数去掉/换掉，如 www.acftu.org 的 ?JBO7hFaq=<长串> 会回到不带它的页面地址）。没有记录时退回 PAGE_URL。"""
    page_host = (urllib.parse.urlparse(PAGE_URL).hostname or "").lower()
    for e in (res or {}).get("entries", []):
        u = str(e.get("url") or "")
        if not u.startswith(("http://", "https://")):
            continue
        if (urllib.parse.urlparse(u).hostname or "").lower() != page_host:
            continue
        if cookie_dict(e.get("cookieHeader")).get(P_NAME):
            return u
    return PAGE_URL


# ==================== 第二步：200 + 第 2 段脚本 ====================
def all_script_urls(html, base_url):
    """200 页面里所有外链脚本（按出现顺序，去重）。"""
    out = []
    for m in re.finditer(r"""<script[^>]+src=["']([^"']+)["']""", html, re.I):
        u = urllib.parse.urljoin(base_url, m.group(1))
        if u not in out:
            out.append(u)
    return out


def fetch_stage2(session, p_value, cookies, target_url=None):
    target_url = target_url or PAGE_URL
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
    resp2 = http_get(session, target_url, headers=_nav_headers, timeout=REQUEST_TIMEOUT, allow_redirects=False)
    urls = all_script_urls(resp2.text, target_url)
    # r='m' 那个排最前（瑞数保护脚本），其他脚本也带上 —— 签名逻辑不一定只在 r='m' 里
    try:
        rm = extract_rs_script(resp2.text, target_url)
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
            js = http_get(session, u, headers={"Accept": "*/*", "Referer": target_url},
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
            "js_status": 200 if resources else 0,
            "url": target_url, "final_url": str(getattr(resp2, "url", "") or target_url)}


def load_stage2(ctx, data2, base_url=None):
    """先载入 200 的 HTML（resources 不带脚本），再把脚本逐个 eval：
    单个脚本抛错（比如依赖被跳过的库）就跳过，不影响后面的；也避开一次性塞一大堆脚本。"""
    snapshot = {
        "baseURL": base_url or PAGE_URL,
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
            raise CollectError("challenge_page", "纯加速乐模式：打开页面返回 %s（%s）" % (resp.status_code, PAGE_URL))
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
            raise CollectError("no_pair_cookie", "iv8 没有生成配对 cookie（%s）" % P_NAME)
        # 2026-12-23 www.acftu.org：保护脚本在 netLog 里记录了它要重新打开的页面地址（去掉了旧的 ?JBO7hFaq=...），
        # 第二段按这个地址请求才返回 200；没有记录时还是 PAGE_URL。
        target_url = stage2_target_url(res)
        data2 = fetch_stage2(session, p_value, cookies, target_url=target_url)
        if data2["status"] != 200 and target_url != PAGE_URL:
            # 脚本记的跳转地址没成功时，退回页面原地址再试一次
            data2 = fetch_stage2(session, p_value, cookies, target_url=PAGE_URL)
        if data2["status"] != 200:
            raise CollectError("challenge_page", "带 P 请求仍返回 %s（这一轮没过或网站变了）" % data2["status"])
        load_stage2(ctx, data2, data2.get("url") or target_url)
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
               "p_value": p_value, "href": data2.get("final_url") or data2.get("url") or PAGE_URL,
               "defaults": defaults}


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


def _export_signed(ctx, body_obj, method, api_url):
    """导出件带的签名函数管这个接口时返回签好的结果，否则 None。config.json 里手配了签名时以手配的为准。"""
    if SIGN_ALGO or (SIGN_JS or "").strip() or not isinstance(body_obj, dict):
        return None
    full_url = urllib.parse.urljoin(PAGE_URL, api_url)
    signers = signer_match(EXPORT_SIGNERS, method, full_url)
    if not signers:
        return None
    try:
        signed = signer_apply(signers, method, full_url, body_obj, BODY_KIND)
    except Exception as exc:
        print("签名计算失败：", exc)
        return None
    if SIGN_MODE and not any(f["name"].lower() in ("sign", "signature", "x-sign")
                             for s in signers for f in s["fields"]):
        # 导出的函数没管 sign 头：页面自己的签名函数照旧算
        extra, _ = _apply_page_sign(ctx, dict(signed["params"]), method, full_url)
        signed["headers"] = {**extra, **signed["headers"]}
    return signed


def _sign_request(ctx, body_obj, method, api_url):
    """算签名。返回（请求头, 参数或请求体, 地址, GET 查询串, 指定写法的请求体原文或 None）。"""
    signed = _export_signed(ctx, body_obj, method, api_url)
    if signed:
        return signed["headers"], signed["params"], signed["url"], signed["query"], signed["body"]
    extra, body_obj = _apply_page_sign(ctx, body_obj, method, api_url)
    qs = urllib.parse.urlencode(body_obj, doseq=True) if (method == "GET" and isinstance(body_obj, dict)) else ""
    return extra, body_obj, api_url, qs, None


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
    extra, body_obj, api_url, qs, signed_body = _sign_request(ctx, body_obj, method, api_url)
    if isinstance(body_obj, dict):
        body_text = json.dumps(body_obj, ensure_ascii=False, separators=(",", ":"))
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
        if signed_body is not None:
            body_text = signed_body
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
        raise CollectError("xhr_not_captured", "iv8 没有捕获到接口 XHR（页面没改写它？看 API_MATCH 对不对）")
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


def export_decrypted(resp, url):
    """导出件带的解密函数管这个接口时，返回解密后的响应；否则原样返回。"""
    full_url = urllib.parse.urljoin(PAGE_URL, url)
    if not signer_match(EXPORT_DECRYPTS, HTTP_METHOD, full_url) or int(resp.status_code or 0) >= 400:
        return resp
    try:
        text = decrypt_apply(EXPORT_DECRYPTS, HTTP_METHOD, full_url, resp.text)
    except Exception as exc:
        print("响应解密失败，按原样处理：", exc)
        return resp
    return XhrResponse(resp.status_code, text, resp.headers)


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
                raise CollectError("decrypt_failed", "响应是加密的（%s 密文），但页面解密函数和内置算法都没解开" % df)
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
    extra, body_obj, api_url, qs, signed_body = _sign_request(ctx, body_obj, method, api_url)
    if isinstance(body_obj, dict):
        body_text = json.dumps(body_obj, ensure_ascii=False, separators=(",", ":"))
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
        if signed_body is not None:
            body_text = signed_body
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
        raise CollectError("xhr_not_captured", "iv8 没有捕获到接口 XHR（页面没改写它？看 API_MATCH 对不对）")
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
    unsigned = dict(body_obj) if isinstance(body_obj, dict) else body_obj
    _extra, body_obj, target, qs, signed_body = _sign_request(None, body_obj, method, target)
    for _sk, _sv in (_extra or {}).items():
        headers[str(_sk)] = str(_sv)
    if method == "GET":
        url = target + ((("&" if "?" in target else "?") + qs) if qs else "")
        return http_get(session, url, headers=headers, timeout=REQUEST_TIMEOUT)
    if BODY_KIND == "form":
        headers["Content-Type"] = "application/x-www-form-urlencoded"
        data = (signed_body if signed_body is not None
                else urllib.parse.urlencode(body_obj or {}, doseq=True)).encode("utf-8")
        return http_post(session, target, data=data, headers=headers, timeout=REQUEST_TIMEOUT)
    if BODY_KIND == "multipart":
        for hk in list(headers):
            if hk.lower() == "content-type":
                del headers[hk]
        files = {k: (None, v if isinstance(v, str) else json.dumps(v, ensure_ascii=False))
                 for k, v in (body_obj.items() if isinstance(body_obj, dict) else [])}
        return http_post(session, target, files=files, headers=headers, timeout=REQUEST_TIMEOUT)
    headers["Content-Type"] = "application/json"
    if signed_body is not None:
        data = signed_body.encode("utf-8")
    elif isinstance(body, str) and body_obj == unsigned:   # 签名没往请求体里写东西：原样发
        data = body.encode("utf-8")
    else:
        data = json.dumps(body_obj, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    return http_post(session, target, data=data, headers=headers, timeout=REQUEST_TIMEOUT)
