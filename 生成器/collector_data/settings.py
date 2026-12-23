"""项目配置约定。仅读取 JSON 值；校验错误只包含字段名和位置。"""
import json
import math


SCHEMA_VERSION = 2
PAGE_LIMITS = {'startPage': 1, 'endPage': 0, 'pageSize': 1, 'maxPages': 0}
DEFAULT_FORMATS = ('json', 'jsonl', 'csv', 'sqlite')
LOCAL_DEFAULTS = {'startPage': 1, 'endPage': 0, 'pageSize': 10, 'maxPages': 200,
                  'resume': True, 'dedupeKey': '', 'cleanHtml': True}


class ConfigError(ValueError):
    """可直接显示的配置诊断。"""


def _valid_number(value, minimum):
    try:
        return type(value) in (int, float) and math.isfinite(value) and value >= minimum
    except OverflowError:
        return False


def _object(pairs):
    result = dict(pairs)
    if len(result) != len(pairs):
        raise ConfigError('config.json 有重复字段，请先消除歧义。')
    return result


def _finite(value):
    number = float(value)
    if not math.isfinite(number):
        raise ConfigError('config.json 含有非有限数值。')
    return number


def validate_config(raw):
    """校验全部已知字段；返回副本，旧版自定义字段按原样保留。"""
    if not isinstance(raw, dict):
        raise ConfigError('config.json 的根节点必须是对象。')
    version = raw.get('schemaVersion', 1)
    if type(version) is not int or version not in (1, SCHEMA_VERSION):
        raise ConfigError('config.json 版本不受支持，请用匹配的版本打开。')
    out = dict(raw)
    for key, minimum in PAGE_LIMITS.items():
        if key in raw and (type(raw[key]) is not int or raw[key] < minimum):
            raise ConfigError(f'{key} 必须是大于等于 {minimum} 的整数。')
    if raw.get('endPage') and raw['endPage'] < raw.get('startPage', 1):
        raise ConfigError('结束页不能小于起始页。')

    def _num(key, minimum=0):
        v = raw[key]
        if not _valid_number(v, minimum):
            raise ConfigError(f"{key} 必须是不小于 {minimum} 的数字")
        out[key] = v

    def _bool(key):
        v = raw[key]
        if not isinstance(v, bool):
            raise ConfigError(f"{key} 必须是 true/false")
        out[key] = v

    def _str(key):
        v = raw[key]
        if not isinstance(v, str):
            raise ConfigError(f"{key} 必须是字符串")
        out[key] = v

    def _dict(key):
        v = raw[key]
        if not isinstance(v, dict):
            raise ConfigError(f"{key} 必须是对象")
        out[key] = v

    for k in ("resume", "cleanHtml"):
        if k in raw:
            _bool(k)
    for k in ("pageDelay", "pageDelayMax"):
        if k in raw:
            _num(k, 0)
    for k in ("wafRetryWaits", "pageDelaySteps"):
        if k in raw:
            v = raw[k]
            if not isinstance(v, list) or (k == "pageDelaySteps" and not v):
                raise ConfigError(f"{k} 必须是数字列表")
            for x in v:
                if not _valid_number(x, 0):
                    raise ConfigError(f"{k} 必须是非负数字列表")
            out[k] = list(v)
    for k in ("search", "dedupeKey", "proxy"):
        if k in raw:
            _str(k)
    for k in ("defaults", "paging", "captcha", "htmlSpec", "imageSpec"):
        if k in raw:
            _dict(k)
    if "bodyKind" in raw:
        v = raw["bodyKind"]
        if not isinstance(v, str) or v not in ("json", "form", "multipart"):
            raise ConfigError("bodyKind 只能是 json/form/multipart")
        out["bodyKind"] = v
    if "bodyTemplate" in raw:
        v = raw["bodyTemplate"]
        if not isinstance(v, (dict, list)):
            raise ConfigError("bodyTemplate 必须是对象或数组")
        out["bodyTemplate"] = v
    if "jsonFields" in raw:
        v = raw["jsonFields"]
        if not isinstance(v, list):
            raise ConfigError("jsonFields 必须是数组")
        out["jsonFields"] = v
    for k in ("totalPath", "totalPagesPath", "pageField"):
        if k in raw:
            v = raw[k]
            if not isinstance(v, (str, list)):
                raise ConfigError(f"{k} 必须是字符串或路径数组")
            out[k] = v
    if "pageZeroBased" in raw:
        v = raw["pageZeroBased"]
        if v is not None and not isinstance(v, bool):
            raise ConfigError("pageZeroBased 必须是 true/false/null")
        out["pageZeroBased"] = v
    if "outputFormats" in raw:
        v = raw["outputFormats"]
        if not isinstance(v, list) or any(not isinstance(x, str) or x.lower() not in DEFAULT_FORMATS for x in v):
            raise ConfigError("outputFormats 只能是 json/jsonl/csv/sqlite 组成的数组")
        out["outputFormats"] = list(dict.fromkeys(x.lower() for x in v))
    if "requestTimeout" in raw:
        _num("requestTimeout", 1)
    for k in ("extraHeaders", "extraCookies"):
        if k in raw:
            v = raw[k]
            if not isinstance(v, dict):
                raise ConfigError(f"{k} 必须是对象")
            out[k] = {str(a): str(b) for a, b in v.items()}
    if "sign" in raw:
        v = raw["sign"]
        if not isinstance(v, dict):
            raise ConfigError("sign 必须是对象")
        sc = dict(v)
        for sk in ("algo", "js", "secret", "header", "timeHeader", "pathHeader"):
            if sk in v:
                if not isinstance(v[sk], str):
                    raise ConfigError(f"sign.{sk} 必须是字符串")
                sc[sk] = v[sk]
        if "extraHeaders" in v:
            if not isinstance(v["extraHeaders"], dict):
                raise ConfigError("sign.extraHeaders 必须是对象")
            sc["extraHeaders"] = {str(a): str(b) for a, b in v["extraHeaders"].items()}
        out["sign"] = sc
    return out


def read_config_bytes(raw, *, normalized=False):
    """默认保留文件原值供无损读写；调用方可显式获取校验后的运行值。"""
    try:
        value = json.loads(raw.decode('utf-8-sig'), object_pairs_hook=_object,
                           parse_constant=_finite, parse_float=_finite)
    except ConfigError:
        raise
    except json.JSONDecodeError as exc:
        raise ConfigError(f'已有 config.json 无法解析：第 {exc.lineno} 行，第 {exc.colno} 列。') from None
    except (ValueError, RecursionError, OverflowError):
        raise ConfigError('已有 config.json 无法解析，请检查 UTF-8 编码和数据格式。') from None
    checked = validate_config(value)
    return checked if normalized else value


def local_options(existing, *, start_page=None, end_page=None, page_size=None):
    """读取已有用户偏好。每页条数来自当前项目结构，0 结束页表示自动。"""
    options = dict(LOCAL_DEFAULTS, outputFormats=list(DEFAULT_FORMATS))
    for key, value in [('startPage', start_page), ('endPage', end_page), ('pageSize', page_size)]:
        if value is not None:
            options[key] = value
    options.update({k: existing[k] for k in options if k in existing and k != 'pageSize'})
    return validate_config(options)


def config_summary(raw):
    """只报告校验后的版本和本地输出偏好，不输出用户自定义字段或原文。"""
    values = read_config_bytes(raw, normalized=True)
    options = local_options(values, page_size=values.get('pageSize'))
    version = values.get('schemaVersion', 1)
    version_label = '兼容旧版' if version < SCHEMA_VERSION else '当前版本'
    formats = ['JSON', *(fmt.upper() if fmt != 'sqlite' else 'SQLite'
                         for fmt in options['outputFormats'] if fmt != 'json')]
    end = options['endPage'] or '自动'
    return (f'配置检查通过：版本 {version}（{version_label}）。',
            f"页码范围：{options['startPage']} → {end}，每页 {options['pageSize']} 条。",
            '输出格式：' + '、'.join(formats) + '。',
            '清洗 HTML：' + ('开启' if options['cleanHtml'] else '关闭') + '。')
