"""RS6 (瑞数) 挑战复放：iv8 铸 cookie，Python 持最终 egress。

导入安全：模块级不发起网络、不落盘、不读目标文件；一切动作在 solve()/replay() 内。

用法：
    python main.py --round js_reverse_cache/recon/ruishu-scan/rounds/189-cn
    python main.py --round ... --replay
"""
from __future__ import annotations

import argparse
import json
import re
from pathlib import Path
from urllib.parse import urljoin

ROUND_ENTRY_RE = re.compile(r"<script[^>]*r=['\"]m['\"][^>]*>\s*(_\$[A-Za-z0-9_]+)\s*\(\s*\)\s*;")
TITLE_RE = re.compile(r"<title[^>]*>(.*?)</title>", re.S | re.I)
CHALLENGE_RE = re.compile(r"[\\$]_ts\.(?:cd|nsd)")

# 一轮的目录里，同一份东西有三套名字（导出的命名改过两次）。三套都认，按顺序取第一个存在的：
#   ① 2026-12-09 夜（两段导出）：412.html / 412.headers.txt / 200.html / 001_*.js / round.json / round.secret.json
#   ② 2026-12-09 白天：412返回的HTML.html / 412返回头.txt / 挑战JS.js / 这一轮的说明.json / 种子Cookie值-含凭据.json
#   ③ 最早（自己抓的、头几批导出）：seed.html / seed.header / challenge.js / round.json / round.secret.json
# 对应关系只在这里写一次；值是文件名模板，带 * 的按数字前缀排序取第一个。
ROUND_FILE_ALIASES: dict[str, tuple[str, ...]] = {
    "html": ("412.html", "412返回的HTML.html", "seed.html", "521.html"),
    "header": ("412.headers.txt", "412返回头.txt", "seed.header", "seed.headers.txt"),
    "bundle": ("001_*.js", "挑战JS.js", "challenge.js"),
    "bundle_any": ("*.js", "挑战JS.js", "challenge.js"),
    "meta": ("round.json", "这一轮的说明.json"),
    "secret": ("round.secret.json", "种子Cookie值-含凭据.json"),
    "html2": ("200.html",),
}


def round_file(round_dir: Path, key: str) -> Path:
    """轮次目录里 key 对应的文件：按别名顺序找第一个存在的，支持 001_*.js 这种数字前缀通配。

    都找不到时返回第一个别名的路径（后面读取时按「文件不存在」报错），保持报错可读。
    """
    round_dir = Path(round_dir)
    for pattern in ROUND_FILE_ALIASES[key]:
        if "*" in pattern:
            hits = sorted(p for p in round_dir.glob(pattern) if p.is_file())
            if hits:
                return hits[0]
            continue
        path = round_dir / pattern
        if path.exists():
            return path
    first = ROUND_FILE_ALIASES[key][0]
    return round_dir / first.replace("*", "001_")


def classify(status: int, text: str) -> str:
    """区分 412 挑战壳 / 业务页 / 应用层跳转。

    已通过的 200 页面照样会内嵌 `$_ts`（下一轮 XHR 保护），所以存在性不代表失败；
    失败签名是 412，或没有 <title> 且只剩 `r='m'` 入口调用的挑战壳。
    """
    if status == 412:
        return "challenge"
    if 300 <= status < 400:
        return "redirect"
    title = TITLE_RE.search(text)
    shell = title is None and bool(ROUND_ENTRY_RE.search(text)) and len(text) < 4000
    return "business" if title and not shell else "challenge"


def seed_cookies_of(round_dir: Path, meta: dict) -> dict:
    """种子 cookie：优先种子Cookie值-含凭据.json（导出件的凭据分离格式），回落这一轮的说明.json。

    导出件把值单独放在种子Cookie值-含凭据.json，这一轮的说明.json 里只留 name/长度/摘要；
    早期自己抓的轮次值还在这一轮的说明.json 里，两条都要能用。

    2026-12-08 契约：这一轮的说明.json 的 seedCookies[] 可能带 accepted 字段。
    被浏览器拒收的（accepted=false）只作记录，**不进复放种子**——浏览器都收不下，
    iv8 里带上就是伪造环境；缺省视为 true。
    """
    def accepted(item: dict) -> bool:
        return item.get("accepted") is not False

    seed: dict[str, str] = {}
    for item in meta.get("seedCookies") or []:
        if isinstance(item, dict) and item.get("name") and item.get("value") and accepted(item):
            seed[item["name"]] = item["value"]
    secret_path = round_file(round_dir, "secret")
    if secret_path.exists():
        try:
            secret = json.loads(secret_path.read_text(encoding="utf-8-sig"))
        except (OSError, ValueError):
            secret = {}
        for item in secret.get("seedCookies") or []:
            if isinstance(item, dict) and item.get("name") and item.get("value") and accepted(item):
                seed[item["name"]] = item["value"]
    return seed


def load_round(round_dir: Path) -> dict:
    """读取一次完整挑战轮：seed HTML、挑战脚本、轮次元数据、入口函数名。"""
    round_dir = Path(round_dir)
    html = round_file(round_dir, "html").read_text(encoding="utf-8", errors="replace")
    bundle = round_file(round_dir, "bundle").read_text(encoding="utf-8", errors="replace")
    meta = json.loads(round_file(round_dir, "meta").read_text(encoding="utf-8-sig"))
    entry = ROUND_ENTRY_RE.search(html)
    bundle_url = meta.get("challengeJs") or urljoin(meta["url"], "/challenge.js")
    return {
        "dir": round_dir,
        "html": html,
        "bundle": bundle,
        "meta": meta,
        "entry": entry.group(1) if entry else None,
        "bundle_url": bundle_url,
        "seed_cookies": seed_cookies_of(round_dir, meta),
    }


def environment(url: str, ua: str) -> dict:
    scheme, _, rest = url.partition("://")
    host = rest.split("/")[0]
    path = "/" + rest.split("/", 1)[1] if "/" in rest else "/"
    return {
        "location": {
            "href": url, "origin": f"{scheme}://{host}", "protocol": f"{scheme}:",
            "host": host, "hostname": host.split(":")[0], "port": "",
            "pathname": path.split("?")[0], "search": "", "hash": "",
        },
        "navigator": {
            "userAgent": ua, "platform": "Win32", "language": "zh-CN",
            "languages": ["zh-CN", "zh", "en"], "hardwareConcurrency": 8,
            "deviceMemory": 8, "webdriver": False,
        },
        "screen": {"width": 1920, "height": 1080, "availWidth": 1920,
                   "availHeight": 1040, "colorDepth": 24},
    }


def solve(round_dir: Path) -> dict:
    """在 iv8 中复放 412 轮，返回铸出的 cookie。"""
    import iv8  # 局部导入：保持模块导入零副作用

    r = load_round(round_dir)
    meta = r["meta"]
    snapshot = {
        "baseURL": meta["url"],
        "html": r["html"],
        # resources.headers 必须是 [[name, value], ...] 数组对，传对象会抛错
        "resources": {r["bundle_url"]: {"body": r["bundle"], "status": 200,
                                        "headers": [["content-type", "application/javascript"]]}},
        "headers": [["content-type", "text/html; charset=utf-8"]],
    }
    with iv8.JSContext(environment=environment(meta["url"], meta["userAgent"])) as ctx:
        for name, value in r["seed_cookies"].items():
            ctx.eval(f"document.cookie = {json.dumps(f'{name}={value}')};")
        # 用快照加载整页：内联 $_ts 播种、meta nonce、脚本顺序都与真实页面一致
        ctx.eval("window.__iv8__.page.load(%s);" % json.dumps(snapshot), name="page.load")
        ctx.eval("window.__iv8__.eventLoop.drainMicrotasks()")
        ctx.eval("window.__iv8__.eventLoop.drain()")
        if r["entry"]:
            ctx.eval(f"{r['entry']}();", name="entry-call")
            ctx.eval("window.__iv8__.eventLoop.drainMicrotasks()")
            ctx.eval("window.__iv8__.eventLoop.drain()")
        raw = ctx.eval("document.cookie") or ""

    jar = {}
    for part in raw.split(";"):
        if "=" in part:
            key, value = part.strip().split("=", 1)
            jar[key] = value
    minted = {k: v for k, v in jar.items() if k not in r["seed_cookies"]}
    r["minted"] = minted
    r["entry_error"] = None
    return r


def replay(r: dict, timeout: float = 25.0) -> dict:
    """Python 持最终 egress：一次只读请求，判断语义成功。"""
    import requests

    meta = r["meta"]
    jar = dict(r["seed_cookies"])
    jar.update(r["minted"])
    headers = {
        "User-Agent": meta["userAgent"],
        "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
        "Referer": meta["url"],
        "Cookie": "; ".join(f"{k}={v}" for k, v in jar.items()),
    }
    resp = requests.get(meta["url"], headers=headers, timeout=timeout, allow_redirects=False)
    text = resp.text
    title = TITLE_RE.search(text)
    return {
        "status": resp.status_code,
        "bytes": len(resp.content),
        "content_type": resp.headers.get("Content-Type"),
        "ts_seed_embedded": bool(CHALLENGE_RE.search(text)),
        "verdict": classify(resp.status_code, text),
        "title": title.group(1).strip() if title else None,
        "body": resp.content,
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="RS6 challenge solve + optional replay")
    parser.add_argument("--round", required=True, help="captured round directory")
    parser.add_argument("--replay", action="store_true", help="send the single read-only replay")
    parser.add_argument("--save", action="store_true", help="save replay body next to the round")
    args = parser.parse_args(argv)

    r = solve(Path(args.round))
    print(f"target       : {r['meta']['url']}")
    print(f"entry        : {r['entry']}")
    print(f"seed cookies : {list(r['seed_cookies'])}")
    print("minted       : " + ", ".join(f"{k}(len={len(v)})" for k, v in r["minted"].items()))
    if not args.replay:
        return 0
    rr = replay(r)
    print(f"HTTP         : {rr['status']} bytes={rr['bytes']} ct={rr['content_type']}")
    print(f"verdict      : {rr['verdict']}  (ts_seed_embedded={rr['ts_seed_embedded']})")
    print(f"title        : {rr['title']}")
    if args.save:
        out = r["dir"] / "replay.html"
        out.write_bytes(rr["body"])
        print(f"saved        : {out}")
    return 0 if rr["verdict"] in {"business", "redirect"} else 1


if __name__ == "__main__":
    raise SystemExit(main())
