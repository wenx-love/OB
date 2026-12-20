# -*- coding: utf-8 -*-
"""从 D:\\我的资料库\\Desktop\\瑞数测试 下的真实导出件生成 analyze_round/preflight 回归快照（tests/samples_expected.json）。

用法：python tests/make_samples_snapshot.py
换了新导出样本或有意改动识别规则后重新生成快照并核对差异。
"""
import importlib.util
import json
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO = HERE.parent
SAMPLES = Path(r"D:\我的资料库\Desktop\瑞数测试")
EXPECTED = HERE / "samples_expected.json"


def load_gen():
    sys.path.insert(0, str(REPO))
    spec = importlib.util.spec_from_file_location("gen", str(REPO / "生成采集器.py"))
    g = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(g)
    return g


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
        "apiUrl": info.get("apiUrl"),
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
        "extraHeaders": info.get("extraHeaders"),
        "extraCookies": info.get("extraCookies"),
        "preflight": g.preflight_lines(info),
    }


def main() -> None:
    g = load_gen()
    out = {}
    if SAMPLES.is_dir():
        for sub in sorted(SAMPLES.iterdir()):
            if sub.is_dir() and (sub / "round.json").is_file():
                out[sub.name] = snapshot(g, sub)
    EXPECTED.write_text(json.dumps(out, ensure_ascii=False, indent=1), encoding="utf-8")
    print(f"wrote {EXPECTED} ({len(out)} samples)")


if __name__ == "__main__":
    main()
