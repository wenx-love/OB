# 生成采集器回归测试

把之前散在 `TEMP\opencode` 里的回归脚本收进仓库，并固定真实导出样本做 `analyze_round/preflight` 回归。

## 运行

```powershell
# 全部跑（含需要现场网络的 test_item23.py / test_gs_html.py --selftest）
python tests\run_all.py

# 只跑离线（跳过 LIVE 测试；test_gs_html.py 的离线生成/编译部分仍会执行）
python tests\run_all.py --skip-live
```

`run_all.py` 为每个脚本单独子进程并设置 240 秒超时，分别汇总 passed / failed / timed_out / skipped；新增测试尽量使用 `tempfile.TemporaryDirectory` 独立临时目录，不删除固定的 `TEMP\opencode` 目录。

## 真实样本回归

- `samples_expected.json`：`D:\我的资料库\Desktop\瑞数测试` 下每个导出件的 `analyze_round()` 关键字段 + `preflight_lines()` 快照。
- `test_samples_regression.py`：逐个样本比对快照；若一个样本目录都找不到会明确 `SKIP` 并退出，不再打印虚假 PASSED。
- 导出新样本或**有意**修改识别规则后，重生成快照并核对差异：

```powershell
python tests\make_samples_snapshot.py
```

## 脚本说明

| 脚本 | 内容 |
|---|---|
| `test_samples_regression.py` | 真实导出样本 analyze/preflight 快照回归 + 自检失败提示分类 |
| `test_fuzzy_page.py` | 分页字段识别：精确键 / 含 page 兜底 / 排除 pageSize/totalPage；真实导出分页回归 |
| `test_total_fuzzy.py` | 总数打分识别（shopCount / totalPages 排除 / 小于 rows 排除 / 嵌套路径） |
| `test_extra_headers.py` | `clickedRequestHeaders` → `EXTRA_HEADERS`/`EXTRA_COOKIES` 合并与预判告警 |
| `test_item23.py` | 自检子进程 `--selftest`、独立临时输出隔离、超时强杀、实时日志（需现场网络 ouyeel 导出） |
| `test_item23_runtime.py` | 运行时：总数不一致提醒、totalPages/hasNext、断点续采、result.jsonl、游标翻页（每次从当前模板新生成到临时目录，离线 mock） |
| `test_gs_html.py` | 甘肃 SSR HTML 列表 `HTML_SPEC` 离线生成与断言（`--selftest` 才联网；自检临时目录不写正式 `响应数据`） |
| `test_round2_features.py` | 子进程 prepare、缓存、HTML 引擎、GraphQL/JSON-RPC、签名模板、config.json、CSV/SQLite、去重、指纹、耗时、UI 日志限行 |
| `test_review_fixes.py` | 独立审查 P0/P1/P2 回归：自检隔离、指纹/游标续采、非法范围/空页/重复停止、SQLite 替换与真实文件锁保护、HTML 反例、协议错误、二进制、配置原子校验/回滚、日志分块解码、JSON-RPC 数组参数、增量派生输出、iv8 步进轮询 |
| `test_ui_review_fixes.py` | 界面回归：运行前页码同步、结束页写失败禁用运行、生成中换目录取消旧任务、慢目录定位异步/选父目录、关窗同步终止子进程 |
| `test_eps_gen.py` | 太平保险瑞数 XHR 加密信封回归（离线） |
| `test_preflight.py` | 扫描/生成预判日志 + UI 流程（mock 自检，离线） |
| `test_no_popup_run_gate.py` | 无弹窗、自检通过才允许「运行采集」门禁（离线） |
| `test_generate_responsive.py` | 生成/自检后台线程不卡界面、取消/超时（离线） |
| `test_selftest_stream_skip_cancel.py` | 自检流式日志、确定性失败/viaForm 不重试、取消自检（离线） |
| `test_ecp_maxpages.py` / `test_incremental_save.py` / `test_adaptive_delay.py` / `collector_stop_ui_check.py` / `test_js_tpl_extract.py` | 之前各功能的回归 |

> 注：测试里沿用本机样本路径 `D:\我的资料库\Desktop\瑞数测试` 和仓库路径 `D:\我的资料库\Desktop\collector-repo`；生成的临时项目都在系统临时目录下按测试独立创建（不再删除固定的 `TEMP\opencode` 子目录），换机器时按需改样本/仓库路径。
