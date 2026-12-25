"""导出件带的分析结果：签名函数和解密函数（约定见 docs/插件对接需求.md）。

生成时用它核对函数自带的对照，采集时现算；生成器和生成的项目用同一份代码。
"""
import json
import time
import urllib.parse


def signer_string(value):
    """参数值按页面 JS 的写法转成字符串。"""
    if value is None:
        return ""
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, float) and value.is_integer():
        return str(int(value))
    if isinstance(value, (dict, list)):
        return json.dumps(value, ensure_ascii=False, separators=(",", ":"))
    return str(value)


def signer_encode(value):
    """和 encodeURIComponent 一样编码。"""
    return urllib.parse.quote(signer_string(value), safe="!'()*")


def signer_query(params):
    """名=值 用 & 连接（encodeURIComponent），数组重复键名。"""
    return "&".join(signer_encode(k) + "=" + signer_encode(x)
                    for k, v in params.items() for x in (v if isinstance(v, list) else [v]))


def signer_form(params):
    """表单请求体：同上，空格写成 +（jQuery 的写法）。"""
    return signer_query(params).replace("%20", "+")


def signer_run(expression, data):
    """在单开的空白 iv8 环境里算一个 JS 表达式（inp 是传进去的数据），结果按 JSON 带回来。

    环境用完立刻关：iv8 的环境只能后进先出，长期挂着会让页面环境用不了。
    """
    import iv8
    with iv8.JSContext(config={"timezone": "Asia/Shanghai"}) as ctx:
        ctx.expose({"text": json.dumps(data, ensure_ascii=False)}, "signerInput")
        out = json.loads(ctx.eval(
            "(function () { var inp = JSON.parse(window.__iv8__.data.signerInput.text);\n"
            "try { return JSON.stringify({ok: %s\n}); } catch (e) { return JSON.stringify({error: String(e)}); } })()"
            % expression, to_py=True))
    if "ok" not in out:
        raise RuntimeError(out.get("error") or "没有返回值")
    return out["ok"]


def signer_match(items, method, url):
    path = urllib.parse.urlsplit(url).path or "/"
    return [x for x in items or []
            if str(x["endpoint"]["method"]).upper() == method.upper() and x["endpoint"]["path"] == path]


def signer_call(js, url, params, time_ms, method):
    data = {"url": url, "path": urllib.parse.urlsplit(url).path or "/", "params": params,
            "time": time_ms, "method": method}
    return signer_run("(%s\n)(inp.url, inp.path, inp.params, inp.time, '', inp.method)" % js.strip().rstrip(";"),
                      data)


def decrypt_call(js, value):
    return signer_run("(%s\n)(inp.value)" % js.strip().rstrip(";"), {"value": value})


def _common_problem(item):
    if not isinstance(item, dict):
        return "格式不对"
    endpoint = item.get("endpoint")
    if not (isinstance(endpoint, dict) and endpoint.get("method") and endpoint.get("path")):
        return "没写是哪个接口"
    if not (isinstance(item.get("js"), str) and item["js"].strip()):
        return "没有函数代码"
    if not (isinstance(item.get("tests"), list) and item["tests"]):
        return "没有对照，没法核对"
    return None


def signer_check(signer):
    """结构没问题、自带对照全部算对时返回 None，否则返回原因。"""
    problem = _common_problem(signer)
    if problem:
        return problem
    fields = signer.get("fields")
    if not (isinstance(fields, list) and fields
            and all(isinstance(f, dict) and f.get("name") and f.get("at") in ("header", "query", "body")
                    for f in fields)):
        return "字段说明不对"
    if signer.get("body") not in (None, "", "json", "form"):
        return "请求体写法认不出"
    try:
        for number, test in enumerate(signer["tests"], 1):
            out = signer_call(signer["js"], str(test.get("url") or ""), test.get("params") or {},
                              str(test.get("time") or ""),
                              str(test.get("method") or signer["endpoint"]["method"]).upper())
            expect = test.get("expect") or {}
            for field in fields:
                name = field["name"]
                got = out.get(name) if isinstance(out, dict) else None
                want = expect.get(name)
                if got is None or got != want or isinstance(got, bool) != isinstance(want, bool):
                    return f"第 {number} 组对照里 {name} 算得不一样"
    except Exception as exc:  # 函数来自导出件，任何出错都当作不能用
        return f"运行出错：{str(exc)[:160]}"
    return None


def decrypt_check(item):
    """结构没问题、自带对照全部解对时返回 None，否则返回原因。"""
    problem = _common_problem(item)
    if problem:
        return problem
    if not isinstance(item.get("input") or "", str):
        return "密文位置认不出"
    try:
        for number, test in enumerate(item["tests"], 1):
            want = test.get("expect")
            if want is None or decrypt_call(item["js"], test.get("input")) != want:
                return f"第 {number} 组对照解出来不一样"
    except Exception as exc:
        return f"运行出错：{str(exc)[:160]}"
    return None


def signer_apply(signers, method, url, body, body_kind, time_ms=None):
    """算签名并放进请求。

    返回 headers（要加的请求头）、params（GET 的查询参数 / 其他方法的请求体，签名字段已按原位置放回）、
    url、query（GET 要拼到地址上的整串）、body（签名函数指定了请求体写法时的原文，否则 None）。
    """
    method = method.upper()
    as_text = method == "GET" or body_kind == "form"   # 地址参数和表单里的值发出去都是字符串
    if as_text:
        params = {k: [signer_string(x) for x in v] if isinstance(v, list) else signer_string(v)
                  for k, v in body.items()}
    else:
        params = dict(body)
    places = ("query", "body") if method == "GET" else ("body",)
    skip = {f["name"] for s in signers for f in s["fields"] if f["at"] in places}
    sent = {k: v for k, v in params.items() if k not in skip}
    base = url
    if method == "GET":
        base = url.split("?", 1)[0]
        fixed = dict(urllib.parse.parse_qsl(urllib.parse.urlsplit(url).query, keep_blank_values=True))
        sent = {**fixed, **sent}
    time_ms = time_ms or str(int(time.time() * 1000))
    headers, extra_query = {}, []
    for signer in signers:
        out = signer_call(signer["js"], base, sent, time_ms, method)
        for field in signer["fields"]:
            name = field["name"]
            value = out.get(name) if isinstance(out, dict) else None
            if value is None:
                raise RuntimeError(f"签名函数没返回 {name}")
            if field["at"] == "header":
                headers[name] = signer_string(value)
            elif field["at"] in places:
                params[name] = signer_string(value) if as_text else value
            else:  # POST 接口放在地址上的字段
                extra_query.append(signer_encode(name) + "=" + signer_encode(value))
    if extra_query:
        url += ("&" if "?" in url else "?") + "&".join(extra_query)
    style = next((s["body"] for s in signers if s.get("body")), None)
    text = None
    if method != "GET":
        if style == "json" and body_kind == "json":
            text = signer_run("JSON.stringify(inp)", params)
        elif style == "form" and body_kind == "form":
            text = signer_form(params)
    return {"headers": headers, "params": params, "url": url,
            "query": signer_query(params) if method == "GET" else "", "body": text}


def decrypt_apply(items, method, url, text):
    """按约定解开响应里的密文，返回解密后的响应原文。密文字段不在（比如报错信息）时原样保留。"""
    for item in signer_match(items, method, url):
        where = item.get("input") or ""
        if not where:
            plain = decrypt_call(item["js"], text)
            text = plain if isinstance(plain, str) else json.dumps(plain, ensure_ascii=False)
            continue
        data = json.loads(text)
        try:
            holder, key = data, None
            for part in where.split("."):
                if key is not None:
                    holder = holder[key]
                key = int(part) if isinstance(holder, list) else part
            value = holder[key]
        except (KeyError, IndexError, TypeError, ValueError):
            continue
        if not isinstance(value, str) or not value:
            continue
        plain = decrypt_call(item["js"], value)
        if isinstance(plain, str):
            try:
                plain = json.loads(plain)
            except ValueError:
                pass
        holder[key] = plain
        text = json.dumps(data, ensure_ascii=False)
    return text
