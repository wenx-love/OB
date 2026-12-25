# -*- coding: utf-8 -*-
"""本机导出样本：按域名取最新一份，重新导出后测试照样找得到。可用环境变量 RUISHU_SAMPLES 换样本目录。"""
import os
import re
from pathlib import Path

SAMPLES = Path(os.environ.get("RUISHU_SAMPLES") or r"D:\我的资料库\Desktop\瑞数测试")
_STAMP = re.compile(r"-\d{8}-\d{6}(?:-\d+)?$")


def host_of(name: str) -> str:
    """导出目录名去掉时间戳后的域名部分。"""
    return _STAMP.sub("", name)


def latest_samples() -> dict[str, Path]:
    """每个域名最新的一份导出目录。"""
    found = {}
    if SAMPLES.is_dir():
        for path in sorted(SAMPLES.iterdir(), key=lambda p: p.name):
            if (path / "round.json").is_file():
                found[host_of(path.name)] = path
    return found


def sample(host: str) -> Path:
    """host 最新的导出目录；一份都没有时返回不存在的路径，各测试原有的缺样本 SKIP 判断照常生效。"""
    return latest_samples().get(host) or SAMPLES / (host + "（没有导出件）")
