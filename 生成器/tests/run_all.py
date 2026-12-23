# -*- coding: utf-8 -*-
"""运行 tests/ 下全部 test_*.py（按文件名顺序；每个测试单独子进程，失败/超时/跳过分别汇总）。
用法：python tests/run_all.py [--local-only | --skip-live]
  --local-only：仅跑仓库自带样本的数据层和界面测试，不读桌面案例。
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
    if '--local-only' in sys.argv:
        import unittest
        suite = unittest.defaultTestLoader.discover(str(HERE), pattern='test_local*.py')
        if not suite.countTestCases():
            print('没有找到本地数据回归测试。', file=sys.stderr)
            return 2
        result = unittest.TextTestRunner(verbosity=2).run(suite)
        return 0 if result.wasSuccessful() and result.testsRun > len(result.skipped) else 1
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
            if ok and any(line.startswith('SKIP:') for line in out.splitlines()):
                skipped += 1
                print(f"SKIP {label} ({dt:.1f}s)  " + next(line for line in out.splitlines() if line.startswith('SKIP:')))
            elif ok:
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
