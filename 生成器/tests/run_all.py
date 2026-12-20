# -*- coding: utf-8 -*-
"""运行 tests/ 下全部 test_*.py（按文件名顺序；每个测试单独子进程，失败/超时/跳过分别汇总）。
用法：python tests/run_all.py [--skip-live]
  --skip-live：跳过需要现场网络的测试（test_item23.py 与 test_gs_html.py --selftest）；
               test_gs_html.py 的离线生成/编译部分仍会执行。
"""
import subprocess
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
LIVE_ONLY = {"test_item23.py"}
TEST_TIMEOUT = 240


def main() -> int:
    skip_live = "--skip-live" in sys.argv
    tests = sorted(p for p in HERE.glob("test_*.py"))
    passed = failed = timed_out = skipped = 0
    failed_names = []
    t_all = time.monotonic()
    for p in tests:
        cmds = []
        if p.name == "test_gs_html.py":
            cmds.append(([sys.executable, "-X", "utf8", str(p)] + ([] if skip_live else ["--selftest"]), p.name))
        elif p.name in LIVE_ONLY and skip_live:
            print(f"SKIP {p.name} (live，--skip-live)")
            skipped += 1
            continue
        else:
            cmds.append(([sys.executable, "-X", "utf8", str(p)], p.name))
        for cmd, label in cmds:
            t0 = time.monotonic()
            try:
                r = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                                   text=True, encoding="utf-8", errors="replace", timeout=TEST_TIMEOUT)
                ok = r.returncode == 0
                out = r.stdout or ""
            except subprocess.TimeoutExpired as exc:
                ok = False
                out = f"超时（>{TEST_TIMEOUT}s）" + (exc.stdout.decode("utf-8", "replace") if isinstance(exc.stdout, bytes) else (exc.stdout or ""))
                timed_out += 1
            dt = time.monotonic() - t0
            if ok:
                passed += 1
                print(f"PASS {label} ({dt:.1f}s)")
            else:
                failed += 1
                failed_names.append(label)
                print(f"FAIL {label} ({dt:.1f}s)")
                print(out[-2000:])
    print(f"\n{passed} passed, {failed} failed, {timed_out} timed_out, {skipped} skipped, {time.monotonic() - t_all:.1f}s")
    if failed_names:
        print("FAILED:", failed_names)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
