# -*- coding: utf-8 -*-
"""从 D:\\我的资料库\\Desktop\\瑞数测试 下的真实导出件生成 analyze_round/preflight 回归快照（tests/samples_expected.json）。

用法：python tests/make_samples_snapshot.py
换了新导出样本或有意改动识别规则后重新生成快照并核对差异。
每个域名取最新一份导出。快照进 git，所以请求头、Cookie、地址查询参数只记名字不记值。
"""
import importlib.util
import json
import sys
from pathlib import Path
from urllib.parse import urlsplit, urlunsplit

HERE = Path(__file__).resolve().parent
REPO = HERE.parent
sys.path.insert(0, str(HERE))
from samples import latest_samples  # noqa: E402

EXPECTED = HERE / "samples_expected.json"


def load_gen():
    sys.path.insert(0, str(REPO))
    spec = importlib.util.spec_from_file_location("gen", str(REPO / "生成采集器.py"))
    g = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(g)
    return g


def _url_names_only(url):
    """地址里的查询参数只留名字：值里可能带令牌。"""
    if not url:
        return url
    parts = urlsplit(url)
    names = [item.split("=", 1)[0] for item in parts.query.split("&") if item]
    return urlunsplit(parts._replace(query="&".join(names)))


def snapshot(g, rd: Path) -> dict:
    try:
        info = g.analyze_round(rd)
    except Exception as exc:  # noqa: BLE001
        return {"error": type(exc).__name__ + ": " + str(exc)}
    pg = info.get("paging") or {}
    paging_brief = {k: pg.get(k) for k in ("page", "size", "search", "mode", "zeroBased", "action",
                                            "viaForm", "pageAction", "searchHint", "cursor") if k in pg}
    return {
        "apiPath": info.get("apiPath"),
        "apiUrl": _url_names_only(info.get("apiUrl")),
        "apiMatch": info.get("apiMatch"),
        "httpMethod": info.get("httpMethod"),
        "apiFrom": info.get("apiFrom"),
        "oName": info.get("oName"),
        "pName": info.get("pName"),
        "enableName": info.get("enableName"),
        "bodyKind": info.get("bodyKind"),
        "contentType": info.get("contentType"),
        "bodyFields": info.get("bodyFields"),
        "paging": paging_brief,
        "signMode": info.get("signMode"),
        "wrappedXhr": info.get("wrappedXhr"),
        "wrappedRequest": info.get("wrappedRequest"),
        "wrappedResponse": info.get("wrappedResponse"),
        "hasSamples": info.get("hasSamples"),
        "htmlSpec": info.get("htmlSpec"),
        "htmlTotal": info.get("htmlTotal"),
        "missingAuthHeaders": info.get("missingAuthHeaders"),
        "extraHeaderNames": sorted(info.get("extraHeaders") or {}),
        "extraCookieNames": sorted(info.get("extraCookies") or {}),
        "preflight": g.preflight_lines(info),
    }


def main() -> None:
    g = load_gen()
    out = {host: snapshot(g, path) for host, path in sorted(latest_samples().items())}
    EXPECTED.write_text(json.dumps(out, ensure_ascii=False, indent=1), encoding="utf-8")
    print(f"wrote {EXPECTED} ({len(out)} samples)")


if __name__ == "__main__":
    main()
