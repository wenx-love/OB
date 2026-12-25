# 生成采集器回归测试

把之前散在 `TEMP\opencode` 里的回归脚本收进仓库，并固定真实导出样本做 `analyze_round/preflight` 回归。

## 运行

```powershell
# 仅测试本地数据层、生成器界面与项目保护；无需桌面案例、浏览器或网络
python tests/run_all.py --local-only

# 全部跑（含需要现场网络的 test_item23.py / test_gs_html.py --selftest）
python tests\run_all.py

# 只跑离线（跳过 LIVE 测试；test_gs_html.py 的离线生成/编译部分仍会执行）
python tests\run_all.py --skip-live
```

`run_all.py` 为每个脚本单独子进程并设置 240 秒超时，分别汇总 passed / failed / timed_out / skipped；新增测试尽量使用 `tempfile.TemporaryDirectory` 独立临时目录，不删除固定的 `TEMP\opencode` 目录。

## 本地数据与项目保护回归

`--local-only` 只发现 `test_local*.py`，使用 `fixtures/local/` 内的合成数据、临时数据库和项目文件。覆盖空列表、重复记录、页数矛盾、导出内容与排序差异，以及旧配置升级、写入失败回滚、保留其他窗口的修改。没有图形桌面时单独标记跳过窗口测试。

`test_local_writers.py` 覆盖单格式重建、多格式部分失败、主文件变动、空列表保护、CSV 新增列、追加失败回滚和自检诊断。Windows 文件占用测试直接持有临时 CSV 的文件句柄，不需要安装 Excel。

`test_local_integrity.py` 覆盖部分重叠、整页重复、断点恢复与备份、原始页正文比较，并用隔离的 Python 解释器验证内嵌写入模块和四种结果文件。已纳入 `--local-only`。

`test_local_components.py` 验证新旧配置读取、配置只读检查及脱敏、默认值隔离、原生 HTML 模块与旧入口输出一致，以及切换结果目录和复用同一目录时的状态重置。包含在 `--local-only` 中。

`test_local_static_head.py` 用合成的静态列表验证：从中间页导出时先回到第 1 页（页码 1 链接或「上一页」）、起始页按站点页码计、找不到第 1 页时不报抓全但不拦自检。包含在 `--local-only` 中。

`test_local_generate.py` 用合成导出件验证：有无页面签名函数时签名头怎么处理、登录凭据只进 `登录凭据.json`、旧项目 `config.json` 里的值迁移、现算的请求头不被旧值覆盖、一键运行脚本里的解释器路径。包含在 `--local-only` 中。

`test_local_contract5.py` 用合成导出件验证版本 5 的两条样例：实际在变的页码字段和起始值、第 1 页不带页码、只有在变的请求头算过期值。`test_local_export_analysis.py` 验证导出件带的签名和解密函数（用真实 iv8 跑生成出来的项目，不访问网络）：对照核对不过就不用、签名放回原位置、JSON/表单请求体和签名用的原文一致、随机值每次重新生成、响应解密、手配签名优先。两个都包含在 `--local-only` 中。

旧的站点回归脚本（如 `test_item23_runtime.py`、`test_round2_features.py`、`test_no_popup_run_gate.py` 等）依赖桌面 `瑞数测试/` 下的导出样本。`samples.py` 按站点名取最新一份（目录名尾部的时间戳不用写进测试），环境变量 `RUISHU_SAMPLES` 可改样本位置；样本目录或 `round.json` 缺失时会打印 `SKIP:` 并退出，不用通过的标记掩盖未执行，也不会把缺样本算作代码失败。

`test_url_path_paging.py` 使用成都政务公开样本，离线验证页码在 URL 路径中的分页 URL 生成、HTML 列表识别、`onclick` 详情链接与 4 页 39 条的全流程；样本缺失时明确 `SKIP`。

## 真实样本回归

- `samples_expected.json`：`D:\我的资料库\Desktop\瑞数测试` 下每个站点最新一份导出的 `analyze_round()` 关键字段 + `preflight_lines()` 快照；请求头、Cookie 和接口查询参数只记名字，不记值。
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
| `test_extra_headers.py` | `clickedRequestHeaders` → `登录凭据.json`、采集时合并与预判告警 |
| `test_item23.py` | 自检子进程 `--selftest`、独立临时输出隔离、超时强杀、实时日志（需现场网络 ouyeel 导出） |
| `test_item23_runtime.py` | 运行时：总数不一致提醒、totalPages/hasNext、断点续采、result.jsonl、游标翻页（每次从当前模板新生成到临时目录，离线 mock） |
| `test_gs_html.py` | 甘肃 SSR HTML 列表 `HTML_SPEC` 离线生成与断言（`--selftest` 才联网；自检临时目录不写正式 `响应数据`） |
| `test_round2_features.py` | 子进程 prepare、缓存、HTML 引擎、GraphQL/JSON-RPC、签名模板、config.json、CSV/SQLite、去重、指纹、耗时、UI 日志限行 |
| `test_review_fixes.py` | 独立审查 P0/P1/P2 回归：自检隔离、指纹/游标续采、非法范围/空页/重复停止、SQLite 替换与真实文件锁保护、HTML 反例、协议错误、二进制、配置原子校验/回滚、日志分块解码、JSON-RPC 数组参数、增量派生输出、iv8 步进轮询 |
| `test_ui_review_fixes.py` | 界面回归：运行前页码同步、结束页写失败禁用运行、生成中换目录取消旧任务、慢目录定位异步/选父目录、关窗同步终止子进程 |
| `test_eps_gen.py` | 太平保险瑞数 XHR 加密信封回归（离线） |
| `test_chsi_image_params.py` | 学信网保送生名单：瑞数加密 GET query 从 Vue 页面脚本还原参数、start 偏移分页、图片型 JSON 下载与 result.json 记录（离线 mock + 真实导出样本分析） |
| `test_stage2_referer.py` | www.fangdi.com.cn：瑞数第二段页面请求带浏览器导航/Referer 请求头（缺 Referer 会 302 到 /index.html），离线 mock |
| `test_static_html_links.py` | 静态 HTML 列表：zbzx.lzjtu.edu.cn（首页/下一页、可见「共45条」优先于隐藏 endnum=12、jQuery 改名 `j.min.js` 按内容签名跳过 iv8）、chinadegrees（父级 span 分页标记、1..7 页码）、cebbank（分页链接无 href 用 tagname/onclick、隐藏 totalpage=161）；离线 |
| `test_static_html_resume.py` | 静态 HTML 链接翻页断点续采：从保存的 nextPageUrl 续抓下一页，以及旧 result.json 缺 nextPageUrl 时从 page-N.html 找下一页链接；离线 mock |
| `test_body_sign.py` | 请求体签名（sign/timestamp）：从页面 JS 识别签名函数并生成 SIGN_JS，采集时签名字段写回 JSON body（整数时间戳保持 int），其余作请求头；离线 |
| `test_trs_jpage.py` | TRS jpage `dataproxy.jsp`（兰州）：无 JSON 样例时从 `param_77162` 还原表单模板、从内联 text/xml dataStore 推断 HTML_SPEC、识别 `startrecord/endrecord/perpage` 记录区间分页与 `perPage/groupSize/totalRecord/totalPages`，离线生成检查 |
| `test_ruishu_dynamic_url.py` | www.acftu.org（静态 HTML 列表）：瑞数动态参数加在页面地址（`?JBO7hFaq=...`）时从挑战/页面地址和接口字段中去掉；P 配对 cookie 等稳定后再取、第二段按保护脚本 netLog 重新打开的地址请求；页面解开后的 `pageCount/pageIndex/_sPageName/_sPageExt` 分页变量推出首页/下一页；离线 |
| `test_form_cipher.py` | 离线安全检查：加密表单预判（不联网、不泄露请求值）、缺脚本配置拒绝生成、页面脚本还原明文模板与公共默认字段、旧模板启动拦截、条数核对、TLS 安全策略与错误分类；仅使用临时合成数据 |
| `test_preflight.py` | 扫描/生成预判日志 + UI 流程（mock 自检，离线） |
| `test_no_popup_run_gate.py` | 无弹窗、自检通过才允许「运行采集」门禁（离线） |
| `test_generate_responsive.py` | 生成/自检后台线程不卡界面、取消/超时（离线） |
| `test_selftest_stream_skip_cancel.py` | 自检流式日志、确定性失败/viaForm 不重试、取消自检（离线） |
| `test_selftest_cleanup.py` | 临时文件落盘后取消、超时、子进程崩溃、重启清理和多窗口隔离（离线） |
| `test_ecp_maxpages.py` / `test_incremental_save.py` / `test_adaptive_delay.py` / `collector_stop_ui_check.py` / `test_js_tpl_extract.py` | 之前各功能的回归 |

> 注：样本默认位置是本机的 `D:\我的资料库\Desktop\瑞数测试`，部分测试仍写死仓库路径 `D:\我的资料库\Desktop\collector-repo`；生成的临时项目都在系统临时目录下按测试独立创建（不再删除固定的 `TEMP\opencode` 子目录），换机器时设 `RUISHU_SAMPLES` 并按需改仓库路径。
