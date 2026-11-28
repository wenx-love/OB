# Phase 4.7 L1：qccqcc 杭州站真实网站验收报告

日期：2026-11-10　项目：`D:/Projects/ob-recover`　样本：`l1-qccqcc-hangzhou`　run：`20261110T1458Z`

**结论：`blocked`（未通过，且不是"零替换即安全"的通过）。** OB-Recover 在这份真实脚本上完成了大规模运行时捕获（1056 次成功的解码器返回），但验证层把**所有**候选组判为不可用，dry-run 0 候选、应用 0 替换。因此硬性条件中的 Source Integrity 未能测量，Precision 与 Safe Rejection Rate 分母为 0 记 `n/a`，Recall = 0。**不得据此判定 Phase 4.7 通过。**

## 1. 目标与授权

| 项 | 值 |
|---|---|
| 页面 | `https://hangzhou.qccqcc.com/list.html?keyword=%E5%86%B2%E9%94%8B%E8%A1%A3` |
| 接口 | `https://newopenapiweb.17qcc.com/api/services/app/SearchFactory/GetPageList`（POST，匿名，`app-is-login: 0`） |
| 触发脚本 | `https://j.17qcc.com/combo?ajax-20&imglazy&pager-5&template-6&rollload&ajaxmethord-5&pluploadfull&qccer-1&hpaitop-5&hpailist-2`（用户给的名称被截断，完整尾部是 `hpailist-2`） |
| 授权 | 用户确认**有权测试**，**匿名访问**（无登录、无账号态） |
| 动作类别 | 只读；`GetPageList` 是列表查询，未做任何业务提交 |

## 2. 环境限制（先于结论）

**headless 被站点拒绝。** 同一台机器、同样的 Chrome 155、全新 profile、不带扩展，headless 导航返回 **`403 Forbidden`**（`js_reverse_cache/recon/headless-probe.json`）；有窗口的 Chrome 正常返回「杭州服装_服装批发」。

因此：

- 仓库原有入口 `scripts/devtools-real-ob-e2e.ts` 写死 `--headless=new`，**在本站不可用**（它也确实失败了：`chrome-error://chromewebdata/`，0 捕获）。
- 本次 L1 阶段的 B 改用**有窗口**专用 Chrome，扩展与面板流程完全不变。这不是降低标准，而是站点本身的分发条件。

## 3. 阶段 A：独立参考（Skill）

### 3.1 脚本归档

| 项 | 值 |
|---|---|
| 字节数 | 256820 |
| SHA-256 | `cc7a8127fa8a5d17289a953e11d82ff528fe9ea42276810c5f03371abf760daf` |
| 格式 | 无 BOM、无 CR、单行 |
| 混淆器 | `jsjiami.com.v7`（标记变量 `_0xodf`） |
| 业务锚点 | `QccJsWebVer = 2026.10.21.1`、`SearchFactory/GetPageList`、`GetEncryptedAccessToken` |

脚本同时含 `RsaPubAes`、`TimesTamp`、`Sign`，确认它就是生成该接口请求体七字段的那份脚本。

### 3.2 参考值如何独立产生

1. **静态**（Babel，不 import 任何 OB-Recover 代码）：解析顶层 `var X = <别名|_0x374d>` 链，确认 37 个别名最终都指向全局解码器 `_0x374d`；收集**两个参数全为字面量**的调用点。
2. **运行时**：在页面里用 `window._0x374d(a, b)` 求值。这是页面自己的纯解码函数，返回的是页面真实值。
3. 全程不使用 OB-Recover 的任何输出，也不用 `expected.js`。

结果：**823 个调用点 / 812 组唯一参数，全部返回字符串，0 缺失、0 异常。**

### 3.3 参考侧的已知局限

- js-reverse 半程**缺失**（headless 验收失败，用户决定记为缺失）：没有 initiator、没有暂停帧。
- 值是在页面加载完成后读取的；若解码器在运行中改变数组，早期调用的真实值可能不同（未观测到，也未单独排除）。
- 只覆盖两参数全字面量的调用点。
- CDN 按 `User-Agent` 变化，不同 UA 族可能收到不同字节。

## 4. 阶段 B：OB-Recover 独立运行

有窗口专用 profile，加载真实 `dist`（四个入口哈希与第 1 步基线一致），程序化点击面板（非手动鼠标）。

| 指标 | 值 |
|---|---|
| 设置断点 | 423 |
| 命中 | 1339 |
| 暂停 | 8003 |
| 成功 | 1333 |
| 失败 | 6 |
| 强制恢复 | 0 |
| 外来暂停 | 2 |
| 捕获记录 | 1059（`_0x374d` 1056 条 success，`Callbacks` 3 条 capture-failed） |

**捕获本身是成功的**，规模也不小。问题出在验证：

| 阶段 | 结果 |
|---|---|
| dry-run | **0 个可替换候选**，拒绝 30 项 |
| 拒绝码 | `status-failed` 17、`status-unstable` 13 |
| 应用 | **0 替换**，面板提示「当前脚本没有可替换的候选」 |

### 4.1 观察到的异常信息（未定根因）

面板记录过：`entry breakpoint did not land inside the function body (top frame is not the target function)`。

**假设（未证实）**：若入口断点落在目标函数之外，记录的返回值可能来自错误的栈帧，于是同一组参数看起来"返回值不稳定"，进而被 `status-unstable` 全组拒绝。**这不是已确认的根因，也没有做任何产品侧改动。**

## 5. 五类分类与指标

参考的 823 个位置**全部是可确定的**（有真实返回值），因此负样本分母为 0。

| 类别 | 计数 |
|---|---|
| `correct-replacement` | 0 |
| `false-replacement` | 0（空洞：根本没有发生替换） |
| `safe-rejection` | 0 |
| `insufficient-evidence` | **823** |
| `version-mismatch` | 0 |

| 指标 | 值 | 说明 |
|---|---|---|
| Precision | `n/a` | 分母 0（无替换） |
| Recall | **0** | 823 个可确定位置一个都没还原 |
| False Replacement | 0 | **不得**当作正确性证据 |
| Unresolved | 823（ratio 1.0） | |
| Safe Rejection Rate | `n/a` | 负样本分母 0 |
| Source Integrity | **未测量** | 见 5.1 |
| Business Parity | `not-evaluated` | 没有还原产物可对照 |

### 5.1 为什么 Source Integrity 记为"未测量"

运行中途重试过一次刷新，`scriptId` 随新文档变化。读到的 `scriptId 200` 返回 **0 字符 / 0 字节**（空字符串的 SHA-256 `e3b0c442…`）。这与"读取了过期 scriptId"一致，**不能**当成产品缺陷，也不能当成源码未变的证据。

**要测这一条，需要一次不重试、不换文档的干净运行**，在应用前后各读一次同一 `scriptId`。

## 6. 失败与未验证项（逐条）

| 项 | 状态 | 说明 |
|---|---|---|
| headless 加载目标页 | **失败** | 站点返回 403（有窗口正常） |
| `devtools-real-ob-e2e.ts` 默认入口 | **失败** | 依赖 headless，落在 `chrome-error`，0 捕获 |
| 运行时捕获 | **通过** | 1056 次成功返回 |
| 验证 / dry-run | **失败** | 0 候选，30 项拒绝 |
| 位置级替换 | **未发生** | 无候选 |
| Source Integrity | **未测量** | 过期 scriptId |
| Business Parity | **未评估** | 无还原产物 |
| js-reverse 半程 | **缺失** | headless 验收失败，用户决定记为缺失 |
| 页面卡死 | **观察到一次** | 第 1 次尝试中页面在捕获期间停止响应；与 Phase 3 挂起同类症状，**不声称已修复或已定位** |

**测试装置自身的失误（如实记录，均已归档）：**

1. 第 1 次：快照取得太早（页面短暂无响应），看到 0 命中 → `raw-run.attempt1-early-snapshot.json`
2. 第 2 次：在暂停状态下刷新，落到 `chrome-error` → `raw-run.attempt2-reload-error.json`
3. 第 3 次：标签停在 `about:blank`，Discovery 无脚本，捕获启动被拒 → `raw-run.attempt3-blank-tab-no-candidates.json`
4. 第 4 次：先加载目标页 → 连接 → 开始捕获 → 刷新（有界重试一次）→ 得到上表数据

## 7. 预算与资源

- 请求预算 100，已用 13（各次导航），剩余 87；Provider 主动重放业务接口 **0 次**。
- 所有证据写在 `test/fixtures/real-ob-sites/l1-qccqcc-hangzhou/` 下；`src/` 未改。
- 未写入：cookie、GuestId、请求密文、响应 `Result`。

## 8. 结论与下一步（需你决定）

**L1 未通过，判 `blocked`。** 阻断点不是安全策略，而是**验证层在这份真实 jsjiami v7 语言包上一个候选都没放行**。

要推进，需要一步**干净的单次导航运行**（不重试、不换文档），以取得：

1. 同一 `scriptId` 在应用前后的源码哈希（补齐 Source Integrity）；
2. 验证层拒绝的完整分组明细，用于定位"同参不同值"到底来自真实不稳定还是错误的返回值读取。

在此之前，**Phase 4.7 不能判定通过**，也不能用"误替换 0"来替代结论。

---

**证据索引**

- 归档：`run-20261110T1458Z/script.js`、`script.sha256`
- 参考：`run-20261110T1458Z/reference/{call-sites,decoders,business}.json`、`NOTES.md`
- 观测：`run-20261110T1458Z/observed/raw-run.json`、`outcome.json`、三个归档尝试
- 403 证据：`js_reverse_cache/recon/headless-probe.json`
- 运行器：`scripts/p47-l1-ob-run.ts`

## 9. 2026-11-28 单次真机验收 · J

**L1 保持 `blocked`。** 本轮运行号为 `j-20261128-01`，目的是测量翻到下一页时，810 个业务调用位置各有几次真实观测，以及同一位置的返回值是否一致。运行器启动了一次。在目标页面导航之前，本机 Chrome 进程退出，DevTools 端口返回 `connect EACCES 127.0.0.1:9470`，子进程退出码为 `3221225506`。运行器据此在 `chrome-not-reachable` 停止。

| 指标 | 本次结果 |
| --- | --- |
| 目标站导航、翻页点击、业务请求重放 | 0、0、0 |
| 预算 | 授权上限 2，消耗 0，账本余额 83。零消耗时运行器保留原账本 |
| 两次及以上且返回一致的业务位置 | 未测 |
| 仅一次的业务位置 | 未测 |
| 出现冲突的位置、逐位置与参考值的差异 | 未测 |
| 验证分组、预检候选、应用替换数 | 均未运行 |
| 在线源码 SHA-256（捕获前、点击后、应用后） | 三处均未测 |

原始记录中 `captureStarted=false`，导航列表为空，7 份旧原始记录的前后哈希逐份一致。归档脚本的参考 SHA-256 为 `cc7a8127fa8a5d17289a953e11d82ff528fe9ea42276810c5f03371abf760daf`。本节的未测项在机器记录中使用 `null`。[本次原始记录](../test/fixtures/real-ob-sites/l1-qccqcc-hangzhou/run-20261110T1458Z/observed/raw-run.j-20261128-01.json) · [离线统计](../test/acceptance/p47-j-l1-sites-j-20261128-01.json)

运行命令为 `$env:RUN_ID='j-20261128-01'` 后执行 `.\node_modules\.bin\tsx.cmd scripts/p47-l1-ob-run.ts`。运行器在空白页先打开真实面板，等网络列表收到目标脚本后，按完整 URL 唯一选择 `hpailist-2`。捕获前要求面板解析的运行时 ID、源码版本及 `high` 门槛匹配；翻页前还要求后台仅在该 ID 上布点。此次在上述步骤前停止，按授权结束。[运行器](../scripts/p47-l1-ob-run.ts)

离线命令为 `node scripts/p47-l1-observation-summary.mjs j-20261128-01`。统计读取内层 `_0x374d` 入口 `0:368` 的自动捕获，逐条取 `observations[].callLocation`。现有格式按类型化参数、状态、返回值合并记录，故每条观测从所属记录取同一个返回值。同一位置可出现在多条不同返回值的记录里。脚本同时核对位置、实参和参考值，将 13 处旋转初始化单列，并标记失败、截断与证据缺失。[逐位置统计脚本](../scripts/p47-l1-observation-summary.mjs)

I1 在归档脚本上复现过 0 候选。验证层将函数内的冲突扩展到其他位置，也将内层解码器对外部缓存的写入标为 `outer-state-write`。这解释了现有产品阻塞。本次连接在采集前结束，真实业务位置的重复率仍未知，I2 第 2、3 条仍待用户决定。[验证层调查](PHASE4.7-L1-VALIDATION-INVESTIGATION.md) · [任务 I、J、K](AI-WORKPLAN.md)

## 10. 2026-11-28 单次真机验收 · J 第二次启动（Opus 代 Codex）

**L1 保持 `blocked`，新的拦截原因是版本不一致。** Codex 的 `j-20261128-01` 在本机 Chrome 启动前停止，未访问网站，消耗 0。用户随后让 Opus 接手 J。本次沿用同一授权：一次运行，最多 2 个单位。运行号为 `j-20261128-02`，运行器与第 9 节相同，未改动。目标页正常加载，没有跳转登录页。面板连接用时 1 秒，discovery 完成。后台脚本列表中，目标 URL 唯一，`scriptId` 为 16，共 108 个脚本。读取在线源码后，哈希与归档不一致。运行器在开始捕获和点击之前，按 `version-mismatch` 停止，没有重试。

| 项 | 在线（2026-11-28） | 归档（2026-11-10） |
| --- | --- | --- |
| SHA-256 | `474a639f2432a1824dacc89498f0c397260f2a11e085535035b60fa326132b91` | `cc7a8127fa8a5d17289a953e11d82ff528fe9ea42276810c5f03371abf760daf` |
| 字符数 / 字节数 | 255976 / 256819 | 255977 / 256820 |

| 指标 | 本次结果 |
| --- | --- |
| 目标站导航、翻页点击、业务请求重放 | 1、0、0 |
| 预算 | 消耗 1，台账余额 82，由运行器写入 |
| 业务位置的观测次数、与参考值的对照 | 未测：捕获未开始 |
| 验证分组、预检候选、应用替换数 | 未运行 |
| 在线源码 SHA-256 | 捕获前 `474a639f…`，点击后与应用后未测 |
| 既有原始记录 | 前后哈希逐份一致 |

**含义**　归档参考对在线页面不再适用，包括 H1 的 823 个位置、H2 的期望分类和 I1 的离线复现。脚本只有一行，所有位置都是 `0:列`，少一个字符，其后的列号就整体偏移。在线脚本比归档少一个 ASCII 字符。脚本以服务端生成的设置开头，例如 `window.QccJsWebInfo="read default WebSettings";window.QccJsWebVer="2026.10.21.1";…`。同页另一个 combo 脚本带有 `t=20261125`，可能是站点在 11 月 25 日发布了新版本。差异究竟是站点更新还是每次请求都会变的内容，本次无法判断：运行器只保存哈希，不保存在线源码。以上均为线索，不是结论。

**下一步需要用户决定**　有两个选项：一是在版本不一致时保存在线脚本，形成新的归档版本，由 DeepSeek 按 H1 方法重建独立参考，再做一次测量；二是 L1 到此为止。第一种做法要修改运行器的记录范围，还要再消耗预算。

运行命令：`$env:RUN_ID='j-20261128-02'` 后执行 `.\node_modules\.bin\tsx.cmd scripts/p47-l1-ob-run.ts`。离线统计：`node scripts/p47-l1-observation-summary.mjs j-20261128-02 test/acceptance/p47-j-l1-sites-j-20261128-02.json`，结果为 `not-measured`。[本次原始记录](../test/fixtures/real-ob-sites/l1-qccqcc-hangzhou/run-20261110T1458Z/observed/raw-run.j-20261128-02.json) · [离线统计](../test/acceptance/p47-j-l1-sites-j-20261128-02.json) · [预算台账](../test/fixtures/real-ob-sites/l1-qccqcc-hangzhou/budget-ledger.json)

## 11. 2026-11-28 新版本归档与第三次启动 · J（Opus 代 Codex）

**L1 保持 `blocked`：数据因本机关机丢失。** 用户在第 10 节后选择 A：版本不一致时，把在线脚本存为新的归档版本，并继续测量。运行器为此增加了可选开关 `ARCHIVE_ON_MISMATCH=1`，默认行为不变，仍在不一致时停止（提交 `92302c3`）。运行号为 `j-20261128-03`。

**新版本**　在线哈希仍为 `474a639f…`。它与第 10 节相隔约 24 分钟，两次页面加载、两个不同的 `scriptId`（16、13），哈希相同，说明不是每次请求都会变的内容。与 2026-11-10 的归档相比，只有服务端生成的版本串不同：`QccJsWebVer` 由 `2026.10.21.1` 改为 `2026.11.4.1`，位于偏移 73–76。其余 255900 个字符逐字相同，包括全部混淆代码。因此新版本中每个调用点的列号都是旧列号减 1，内层 `_0x374d` 的入口由 `0:368` 变为 `0:367`。新版本已独占写入 `run-20261128T0454Z/`：`script.js`、`script.sha256` 和 `capture.json`。`capture.json` 记录 UA、来源和与旧版的差异长度，不含差异文本。差异经人工核对，只是版本号，没有每次请求都会变的内容。

**运行经过**　目标页加载正常，九项点击前闸门全部通过。捕获绑定到 `scriptId` 13，共 101 个断点，只在目标脚本上。唯一一次真实点击产生了预期的同文档翻页，`navigatedWithinDocument` 为 1。其中 `mouseReleased` 指令本身在 25 秒后超时，可能是页面在捕获断点上暂停所致，没有重试。随后，运行器在等待下一页响应时，本机关机。捕获记录只在那个 Chrome 的内存里，还没来得及读出，所以没有任何观测数据。运行器也没来得及写台账，由 Opus 按原始记录里运行器自己的计数补记：页面加载 1、点击 1，共 2 个单位，余额 80，记账方式注明为 `opus-from-raw-counters`。原始记录没有改动，其中 `stop` 为空；7 份旧原始记录前后一致。

| 指标 | 本次结果 |
| --- | --- |
| 导航、点击、业务请求重放 | 1、1、0 |
| 预算 | 消耗 2，余额 80 |
| 业务位置观测次数、与参考对照、验证、预检、应用 | 未测：数据随关机丢失 |
| 在线源码 SHA-256 | 捕获前 `474a639f…`，等于新归档；点击后与应用后未测 |

**下一步**　①DeepSeek 按 H1/H2 的方法，为 `run-20261128T0454Z` 独立重建参考与期望分类。可预期的交叉核对是：823 个位置的列号整体减 1，值不变。②经用户授权后，用 `ARCHIVE_RUN=run-20261128T0454Z` 再跑一次，最多 2 个单位。这次运行以新归档为准，不再归档。离线统计用 `ARCHIVE_RUN=run-20261128T0454Z node scripts/p47-l1-observation-summary.mjs <RUN_ID>`，统计脚本已改为从所属归档推导解码器入口。[原始记录](../test/fixtures/real-ob-sites/l1-qccqcc-hangzhou/run-20261110T1458Z/observed/raw-run.j-20261128-03.json) · [新归档](../test/fixtures/real-ob-sites/l1-qccqcc-hangzhou/run-20261128T0454Z/capture.json) · [离线统计](../test/acceptance/p47-j-l1-sites-j-20261128-03.json)

## 12. 2026-11-28 第四次启动：第一份 L1 业务位置数据 · J（Opus 代 Codex）

**L1 仍为 `blocked`，原因已收窄为一条：内层解码器的取值缓存写入。** 运行号为 `j-20261128-04`，以新归档 `run-20261128T0454Z` 为准，用户授权最多 2 个单位。DeepSeek 已为新归档独立重建参考，见 `scripts/p47-h1-new-qcc-reference.mjs`：823 个位置，810 应替换、13 应拒绝；与旧参考逐项对照，列号整体减 1，值和调用文本 823/823 相同。

**运行经过**　页面加载 1 次，在线哈希等于新归档。九项点击前闸门全部通过。捕获绑定到 `scriptId` 19，共 101 个断点。唯一一次点击产生了预期的同文档翻页。`mouseReleased` 本身又在 25 秒后超时。60 秒内没有等到 GetPageList 完成：页面在捕获断点上共暂停 10370 次，下一页没来得及渲染完。读完捕获记录、点击后的源码哈希也核对完之后，面板的脚本列表变成了空的（`matches: 0`），运行器在 `panel-selection-mismatch` 停止，面板内的预检和应用没有执行。随后停止捕获，读到面板的验证计数。消耗 2 个单位，由运行器写入台账，余额 78。旧原始记录前后一致。

| 指标（810 个业务位置） | 结果 |
| --- | --- |
| 捕获窗口内执行到的位置 | 90，其余 720 个这次没有执行 |
| 2 次及以上、返回值一致 | 27 |
| 仅 1 次 | 63 |
| 同一位置出现不同返回值 | 0 |
| 与独立参考对照 | 90/90 一致，0 不一致 |
| 13 个旋转位置 | 0 次观测：旋转在页面加载时完成，早于捕获 |
| 记录完整性 | `partial`：2 条记录的观测列表被截断，缺 272 条位置信息；引擎没有丢弃记录 |
| 在线源码 SHA-256 | 捕获前、点击后都是 `474a639f…`；应用后未读，因为面板步骤停在预检之前 |

**产品判定（面板计数，并用产品代码离线重算）**　面板停止捕获后的验证计数是 89 组：0 已验证、89 不稳定。离线命令为 `ARCHIVE_RUN=run-20261128T0454Z npx tsx scripts/p47-j-l1-offline-validate.mts j-20261128-04`，用同一批 89 条真实捕获记录重算，结果相同：89 组全部是 `dependency-suspected`，原因都是内层 `_0x374d` 写入外层形参 `_0x5dacbd`，即取值缓存。预检候选 0。没有出现 `function-has-conflict`。

**这次数据对 I2 第 2、3 条的含义**　第 2 条（冲突按调用位置限定范围）在本次捕获窗口里用不上：捕获从页面加载之后开始，旋转调用不在窗口内。第 3 条（可证明地识别缓存写入）是现在唯一的拦截。若这条成立，27 个多次一致观测的位置可以进入候选，它们的值与独立参考全部一致；63 个单次观测的位置还要另走单次观测的严格检查。是否做第 3 条，由用户决定。

[原始记录](../test/fixtures/real-ob-sites/l1-qccqcc-hangzhou/run-20261128T0454Z/observed/raw-run.j-20261128-04.json) · [逐位置统计](../test/acceptance/p47-j-l1-sites-j-20261128-04.json) · [离线判定](../test/acceptance/p47-j-l1-offline-validate-j-20261128-04.json)

## 13. 2026-11-28 I2 第 3 条（私有取值缓存）与离线重算 · J（Opus 代 Codex）

**用户选 A：做第 3 条，范围收窄。** 新增 `src/core/private-cache.ts`，接入点只有验证层的 `getFunctionInfo`。内层解码函数写入外层包装的形参 `_0x5dacbd` 时，只有下列条件全部成立，这两处写入才由阻塞降为备注：

- 包装是可证明的自替换包装。
- 缓存只以 `C = arguments | {} | []`、`L = C[K]`、`C[K] = X` 三种形式出现在解码函数本身里，此外只出现在包装末尾的委托实参中。
- 键 K 是 `P`、`P + E` 或 `E + P`。其中 P 是形参，最多在顶层被 `P = P ± 数字` 调整一次；E 是字面量，或 `A[数字]`，A 是包装的局部变量。
- 写入缓存的就是返回值，命中时把读出的值作为返回值。
- 解码函数及其全部别名只以三种方式出现：别名声明、全部实参都是字面量的直接调用、包装自身内部；字面量 eval 里的调用一并计入。
- 键对应的实参位置上，同一个值总是配同一组其余实参，且类型一致。

jsjiami 的缓存键只含第一个参数，正是最后一条保证了它不会把参数不同的调用答成同一个值。qccqcc 两个归档都满足：825 个调用点，其中 2 个在字面量 eval 里；812 个不同的首参，各自只配一个第二参。

**已知局限**　与 I2 第 1 条相同。其他脚本、间接 eval，以及别处内容无法读取的 eval 可以调用全局的 `_0x374d`；字符串数组在旋转期间的修改，属于确定性的初始化。这些仍由运行时的同参数一致观测把关。

**结果（离线，不访问网站）**

| 数据 | 改动前 | 改动后 |
| --- | --- | --- |
| L1 `j-20261128-04` 的 89 条真实捕获记录 | 89 组全部 `dependency-suspected`，候选 0 | 89 组全部 verified：26 组多次一致观测，63 组走既有的单次观测严格检查；候选 90 |
| 候选对照 DeepSeek 的独立参考 | — | 90/90 正确，误替换 0 |
| L2 离线捕获（归档源码，从页面加载开始捕获） | 187 组全部不稳定 | 174 个业务组 verified，13 个旋转组仍是同参不同值；候选仍为 0 |
| L3 s0–s5 | 误替换 0 | 不变，误替换 0，应拒绝的全部拒绝 |

L2 的候选仍为 0，是因为它从页面加载开始捕获：13 个旋转冲突让整个函数被判为存疑（`function-has-conflict`），这正是第 2 条要处理的情况。L1 的捕获在页面加载之后才开始，不受影响。

**面板修复**　L1 第四次运行之所以停在面板内预检之前，是因为面板在 `chrome.devtools.network.onNavigated` 里清空了脚本列表。这个事件在同一文档内的 `pushState` 和 hash 变化时也会触发，而 qccqcc 的「下一页」就是 pushState。现在先读文档身份：读取成功、`location.href` 等于新地址，并且 `timeOrigin` 等于记录值，才保留列表；其余情况都按新文档清空。在判定完成之前到达的脚本，排在判定之后处理。新增受控页 `test-pages/samedoc-nav.*` 和验收脚本 `scripts/p47-samedoc-nav-accept.ts`：旧构建 `20261128-O1` 有 2 项失败，复现了问题；修复后的 `20261128-O3` 5/5 通过。中间一版只比较 timeOrigin，即 `O2`，因为首次读取发生在导航途中而失败，这次运行的记录保留。导航日志显示，真正刷新时身份读取返回空，于是走清空分支。残留风险：真正刷新时，如果读取恰好拿到旧文档、地址又相同，列表会被误保留。这只影响列表显示；捕获目标仍由后台按运行时身份和源码重新解析。

[离线重算](../test/acceptance/p47-j-l1-offline-validate-j-20261128-04-rule3.json) · [同文档导航验收](../test/acceptance/p47-samedoc-nav-run20261128-O3.json)

## 14. 2026-11-28 第 3 条第二轮（K 行第四轮反例）与仍需用户确认的前提

DeepSeek 在 `test/callee-identity-review-builtin.test.ts` 和 `test/private-cache-review.test.ts` 给出 9 个反例，全部已修。

- **内置对象**：能拿来改写内置对象的值，一旦被当作值使用，就按可能改写处理，例如 `const A = Array`、`const d = Object.defineProperty`、把 `Array.prototype` 作为实参传出。这类值包括内置对象本身、某个 `.prototype`、能改写别的对象的函数，以及含计算属性的链。字面量 eval 里出现内置对象名，同样按可能改写处理。`Array.isArray || …`、`if (Array.prototype.indexOf)` 这类特性检测照常放行，qccqcc 因此没有误报。
- **缓存证明**：
  - 字符串数组在包装和解码函数里只能被读取。
  - 键的单射按元素精确判定：没有元素等于「若干位数字 + 另一个元素」（`E + P` 时为另一个元素加若干位数字），元素非空、互不相同，键对应的实参全是整数。
  - 返回形状严格匹配 `return !L ? (…, C[K] = X) : X = L, X`。
  - eval 改写别名、别名出现在 with 里，证明都失败。

**仍需用户确认的前提（无法静态证明，已写入每个证明的 `assumptions`）**　qccqcc 的字符串数组在包装之外还会被改动：辅助函数 `_0x3a3a` 被交给加载时的旋转代码，旋转用拼接出来的方法名调用 shift、push、unshift；数组第一个元素的来源变量 `_0xodf` 在初始化之后被改成 `9037`。缓存证明成立的前提是：数组只在辅助函数第一次调用时创建一次，之后只被轮换、不写入新值。实际执行确实如此，旋转只是把元素移到另一端，并且在页面加载时就已完成；但静态检查证明不了这一点。不接受这个前提，qccqcc 就没有替换。

**回归**　`npx vitest run` → 67 个文件，767 通过、5 跳过、0 失败；L3 s0–s5 误替换 0；L1 `j-20261128-04` 离线重算仍为 89 组 verified、90 个候选，与独立参考 90/90 一致（[记录](../test/acceptance/p47-j-l1-offline-validate-j-20261128-04-rule3b.json)）；真实 Chrome 155：作用域 `O16` 15/15、还原视图 `O17` 7/7、同文档导航 `O4` 5/5。dist：panel `7c2b939c4cee`、sandbox `683cc0c9a47a`。

## 15. 2026-11-28 第五次启动（用户选 A：接受数组前提）与预检性能修复 · J（Opus 代 Codex）

**运行 `j-20261128-05`**　用户接受了第 14 节的数组前提，授权最多 2 个单位。本次以新归档为准。

- 九项闸门全部通过；捕获绑定到 `scriptId` 17；点击产生了预期的同文档翻页。
- 面板修复生效：翻页后脚本列表仍在，选中核对通过。
- 第 3 条在真实面板里生效：停止捕获时面板计数为 **89 组全部 verified，0 不稳定**；第四次运行时这里是 89 组全部不稳定。
- 卡在面板内预检：点击「替换前检查」后面板 25 秒没有响应，运行器停于 `dryRun`，没有重试。应用替换与应用后的源码哈希因此未测。
- 消耗 2 个单位，由运行器写入台账，余额 76。
- 离线统计与第四次一致：执行到 90 个业务位置，27 个多次一致、63 个仅一次、0 冲突，与独立参考 90/90 一致。

**原因与修复（`src/core/ast-locate.ts`）**　预检对每个分组遍历一次全树，查找入口位置对应的函数；对每个调用位置也遍历一次全树。验证阶段同样如此。256 KB 的脚本，89 组加 90 个位置，在 Node 里验证 3341 ms、预检 4433 ms，面板主线程更慢，超过了 25 秒。以前 L1 的分组都在验证阶段被拒，走不到这条路径。现在改为每棵 AST 只遍历一次，建立位置索引：验证 380 ms、预检 105 ms，结果不变，仍是 90 个候选，与参考 90/90 一致。索引按 AST 对象缓存，前提是调用方不修改传入的 AST：现有调用方用的都是 `getScriptAst` 的只读缓存树，`verified-replacer` 在源码文本上替换后另行解析。

**K 行第五轮的 8 个反例（已修）**

- 内置对象：`this.Array`、`window.window.Array`、`(0, globalThis).Array` 现在都识别为全局内置对象。
- 字符串数组：
  - 只认确定是读取的上下文，解构赋值写入会被拒绝。
  - 只收集辅助函数实际返回的可证明数组里的元素。
  - 元素变量按初值加全部字面量赋值计算可能取值，声明之前不得有任何调用。qccqcc 的 `_0xodf` 按 `"jsjiami.com.v7"` 和 `9037` 两个取值检查，比原来「只取初值」更严格；数字取值另有单射规则。
- eval 代码里声明了与别名同名的名字时，证明失败。
- 解码函数里只能在 `C = arguments` 一处使用 arguments。

**回归**　`npx vitest run` → 67 个文件，775 通过、5 跳过、0 失败；L3 误替换 0；qccqcc 822/823；真实 Chrome 155：作用域 `O20` 15/15、还原视图 `O21` 7/7、同文档导航 `O6` 5/5。dist：panel `29507def86d2`、sandbox `88faf8ea7c2b`。[原始记录](../test/fixtures/real-ob-sites/l1-qccqcc-hangzhou/run-20261128T0454Z/observed/raw-run.j-20261128-05.json) · [逐位置统计](../test/acceptance/p47-j-l1-sites-j-20261128-05.json) · [离线判定](../test/acceptance/p47-j-l1-offline-validate-j-20261128-05.json)

## 16. 2026-11-28 K 行第六轮（`b266dd2` 复核）

DeepSeek 新增 7 例，其中 6 例确实能绕过，已修复；1 例是测试夹具本身的问题。

- 内置对象，4 例：先把全局对象存进别名再访问内置对象（`const g = window / this / globalThis; g.Array.prototype.concat = …`），以及宽松模式普通函数里的 `this`。不追踪别名，改为：根不是可识别的全局对象时，只要成员链上出现内置对象名（`.Array`、`.Object`、`.Symbol`、`.Function`、`.Reflect`），就从那一段起按内置对象处理。qccqcc 里没有这样的属性名，不受影响。
- 缓存证明，3 例：
  - 辅助函数只认唯一一条 return。
  - 元素变量声明之前的顶层语句，从「没有调用」改为白名单：函数声明、空语句、初值为字面量的 var、「名字或成员 = 字面量」的赋值。可选调用、getter、valueOf 因此都进不来。
  - 缓存对象是 arguments 时，按全部字面量实参算出所有数字键，只要有键落在 `[0, 委托实参个数)`，就会读到第一次调用的实参，判为失败。
  - 另外，键对应的实参必须是数字，键里拼接的字面量只能是数字或字符串。
- **夹具问题**：「arguments as the cache object with a numeric key」一例给夹具传了 `key: 'i'`，但 `test/private-cache-review.test.ts` 的 `fixture` 没有 `key` 选项，实际测的是默认的 `i + e`。这时键是 `"0s0"` 这类字符串，不会读到 arguments 的下标，所以证明成立是正确的。它想测的 `key = i` 情形，已用 `test/private-cache.test.ts` 的同名用例验证会被拒绝。原测试按规则未改，请 DeepSeek 给夹具补上 `key` 选项。

**回归**　`npx vitest run` → 783 通过、5 跳过，1 失败，即上述夹具问题；L3 误替换 0；L1 `j-20261128-05` 离线重算 89 组 verified、90 个候选，与独立参考 90/90 一致；qccqcc 822/823；验证 377 ms、预检 107 ms；真实 Chrome 155：`O22` 15/15、`O23` 7/7、同文档导航 `O7` 5/5。dist：panel `3ea95cab51f1`、sandbox `1b009b5fc242`。
