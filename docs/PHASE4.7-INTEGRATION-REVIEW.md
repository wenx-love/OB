# OB-Recover 首轮集成复核与返工卡

2026-11-27，Codex 在本地工作区复核 Opus 5.5 的选中脚本捕获和 DeepSeek 的 Worker 生命周期。**正常捕获和手动暂停已在真实 Edge DevTools 通过。刷新时的脚本身份、Worker 重试与状态仍有四个可重复的失败。** 统一还原视图等这四项修复后再集成。

## Opus 5.5 本轮接手

在项目根目录运行 `node --import tsx scripts/p47-handoff-check.mjs`，查看名字以 `A-` 开头的两项。复现使用产品的 `CaptureEngine`、发现器、布点计划和作用域处理函数，传输层用可控的调试器应答。两个问题都发生在刷新后的身份判断。

| 复现项 | 实际观察 | 修复后的验收条件 |
| --- | --- | --- |
| `A-duplicate` | 刷新后让 `copy-1` 和 `copy-2` 依次提供相同 URL 和源码。状态变为 `ambiguous`，引擎仍登记着 `copy-1` 的 3 个断点。 | 一旦出现歧义，撤销已布的目标断点，并使该次临时绑定产生的证据退出预检和应用。用新的暂停验证无法再为这两份脚本增加可应用的证据。 |
| `A-late-source` | 在上一文档的源码读取尚未完成时再次刷新，再放行旧读取。新文档状态变为 `bound`，绑定 `previous-document`，并向调试器请求布点。测试传输层接受了 3 个。 | 迟到的读取不能绑定旧编号或请求布点。随后到达的新文档唯一匹配仍可正常绑定。覆盖读源码与布点应答期间的刷新。 |

修复入口在 `capture-scope.ts` 的 `handleInstrumentation` 和后台的 `onInstrumentation`、页面重置处理。另有一个面板显示问题可一并核对：同一个捕获请求从脚本 13 重新绑定到 28 后，停止时目标栏回显了 13，应用结果正确记录为 28。停止后的目标栏应能指明最后一次有效绑定。[捕获作用域](../src/extension/debugger/capture-scope.ts) · [后台](../src/extension/background.ts) · [面板](../src/extension/devtools/panel.ts)

修复完成后运行独立反例和 `npm.cmd test -- test/capture-scope.test.ts test/capture-breakpoints-by-script.test.ts test/manual-script-identity.test.ts test/verified-replacer.test.ts`，在 A 行记录结果，交回 Codex。Opus 同时复核本轮 C 的构建隔离和面板完成判据。[任务表](AI-WORKPLAN.md)

## DeepSeek 本轮接手

运行同一条 `node --import tsx scripts/p47-handoff-check.mjs`，查看 `B-` 开头的两项。此处使用真实客户端和分析器，独立控制 Worker 的事件与应答。

| 复现项 | 实际观察 | 修复后的验收条件 |
| --- | --- | --- |
| `B-retry` | A 的原生 `error` 结束后，以完全相同的脚本编号、URL 和源码再次调用普通 `analyze(job)`。两次结果都是错误，Worker 总共只收到 1 次请求。下一份不同的脚本可以继续处理。 | 第二次普通提交能发出新请求并成功。并发等待者各收到自己所等请求的结算结果。分别检验 `error`、`messageerror`、发送失败、超时和取消后的重试。区分面板已有的强制刷新路径。 |
| `B-parse-status` | 向真实发现器传入 `function {`，返回 `analyzed: false` 和 `Unexpected token (1:9)`，客户端最近任务却显示 `succeeded`。 | 保留解析原因，任务终态显示失败。合法的零候选结果仍应成功。Opus 负责将面板的「已分析」计数与该语义对齐。 |

重点查看客户端 `finish` 的缓存写入和状态判断，以及 `attachToActive` 如何结算合并请求。修复后运行独立反例和 `npm.cmd test -- test/decoder-analysis-queue.test.ts test/decoder-analysis-consistency.test.ts`，在 B 行留下结果，交回 Codex。[Worker 客户端](../src/extension/devtools/decoder-analysis-client.ts) · [队列测试](../test/decoder-analysis-queue.test.ts)

另外在 Edge 的独立测试页，用同一个客户端连接真实 module Worker，让首个任务抛出 `p47-fixture-native-error`。客户端收到原生错误，普通重试再次返回错误。任务记录只有请求 1 的「排队、运行、失败」，整个过程只创建过一个 Worker。这个浏览器反例也记录在本轮运行数据中。

## 真实 DevTools 面板实录

使用本轮 `dist`，在 Edge 中重新加载已安装的 OB-Recover 0.2.0，打开本地受控页，F12 进入 OB-Recover，点「连接」后刷新。A、B、C 都使用相同的调用文本，返回字符串可区分来源。[受控页](../test-pages/capture-scope.html)

| 操作 | 面板实际显示 |
| --- | --- |
| 选 A，点「开始捕获」 | 请求 `cap-mwypuqx1-1`，目标 `capture-scope-a.js [13]`，源码指纹 `c8ec042eb4c7e0c4`，3 个断点。 |
| 点 B 预览，刷新受控页，等待定时器 | 同一请求重新绑定 `capture-scope-a.js [28]`。面板显示正在捕获 A、当前预览其他脚本。共 3 个断点、3 次触发、3 次成功、0 次失败。两条汇总记录分别是参数 256 返回 `alpha-from-A` 两次，参数 257 返回 `beta-from-A` 一次。 |
| 停止，选 A，点「替换前检查」和「应用已验证替换」 | 预检 3 个位置、0 个拒绝，实际替换 3/3。脚本 28，第 11 行第 16、31、46 列。左栏保留三处 `decDec(...)`，右栏显示 `["alpha-from-A", "beta-from-A", "alpha-from-A"]`。 |
| 分别选 B、C，各点一次「应用已验证替换」 | 两份脚本各显示「当前脚本没有可替换的候选」，各应用 0 处。两条捕获记录的值均来自 A。 |
| 在 Sources 手动给 A 第 11 行下断点，刷新后切回插件 | Sources 显示 `runDec capture-scope-a.js:11`。插件的「读取暂停调用栈」读到 `#0 runDec @ capture-scope-a.js:11:15`，列出 3 个直接调用点，第一处为 `L11:16 decDec(0x100)`。读完仍处于暂停，移除该测试断点并按 F8 后恢复运行。 |

面板界面给出了断点总数，定向引擎测试核对了按脚本的断点表。真机这一轮没有导出后台的 `breakpointsByScript` 快照。受控页在 4.5 秒更新一次可见结果，C 在加载后另等 3.7 秒才运行，页面标题 `done` 早于 C 的调用。另用 Edge 加载相同三份脚本，在第 7.5 秒读取页面结果，C 已返回 `["alpha-from-C", "beta-from-C", "alpha-from-C"]`。复验时应等 C 实际触发，再停止捕获。

## 构建、回归与大样本

| 项目 | 本轮结果 |
| --- | --- |
| 基线 `853fd84`，Node v22.23.2 / Vite 6.4.5 | 独立副本中 `npm.cmd test` 为 599 通过、5 跳过。A+B 合并工作区为 613 通过、5 跳过。 |
| 当前工作区 | `npm.cmd test` 共 56 个测试文件，620 通过、5 跳过。新增 7 项验收探针测试包含「其他脚本连续成功、目标解析失败」。A/B 的 5 个定向测试文件共 89/89。独立返工检查退出码为 1，四项均可复现。 |
| 类型检查 | `.\node_modules\.bin\tsc.cmd --noEmit --pretty false` 退出 2。基线 441 条，A+B 为 442 条，当前为 432 条。基线缺少 Node 和 Chrome 声明。A 新测试的 `node:fs` 和 C 脚本显式导入的 `node:process` 各有一条缺少模块声明的诊断。 |
| 构建与隔离 | `npm.cmd run build` 成功。Vite 顶层按 ES 模块输出 Worker。另一个输出目录与正式 `dist` 的 17 个文件逐字节一致，静态文件与源码一致，四个入口的静态模块引用均可解析。两次隔离检查中，定向测试和指定其他输出目录的构建对正式产物的写入数均为 0。 |
| 扩展入口 SHA-256 前 12 位 | background `1f18463499db`，devtools `870b0b747d5b`，panel `8918e7e2c1dd`，sandbox `2df0c21289c5`。面板引用的文件是 `assets/decoder-analysis.worker-BQ2oO2m1.js`，SHA-256 前缀 `964362f24320`。 |

以下是独立 Worker 单次测量。Edge 158 使用构建产物的原始字节创建 module Worker，样本仅作为字符串交给分析器。Node 的线程运行同一产物，并与同参数的主线程直接调用逐项比较完整 JSON。往返时间包括通信和执行。

| 样本 | 字节 / SHA-256 前缀 | 函数 / 候选 | Edge Worker 往返 | Node Worker 往返 | Node 主线程直接分析 |
| --- | --- | --- | ---: | ---: | ---: |
| 归档脚本 | 256820 / `cc7a8127` | 804 / 251 | 16.255 秒 | 19.403 秒 | 20.931 秒 |
| 合成脚本 | 512064 / `6a419264` | 5893 / 983 | 211.060 秒 | 273.092 秒 | 269.394 秒 |

两份样本的 Node Worker 与主线程输出均完全一致。另用与 Edge 完全相同的脚本编号和 URL 在 Node 中直接分析，A、归档、合成三份样本的完整结果 JSON 均与浏览器返回值具有相同的 SHA-256。两份大样本经正常面板排队、提交和最长阻塞的耗时仍待测。自动化脚本访问 Edge 调试端口失败并以退出码 1 结束。这里保留现有 10 分钟超时，待取得面板测量后再调整。本轮真实网站 L1 仍为 `blocked`。[构建与运行数据](../test/acceptance/p47-c-integration-20261127.json) · [面板自动化运行记录](../test/acceptance/p47-panel-perf-archive-run20261127-C1.json)

## Codex 下次接手

1. 重新运行四项返工检查和全量测试。用修复后的同一份构建重走 A、B、C 面板流程，导出按脚本的断点表，并复查刷新后第二份同源副本、迟到源码和停止标签。
2. 在能连接本地 DevTools 调试端口的环境中，给两份大样本各分配新的运行编号。核对唯一 Worker 请求、源码 SHA-256、成功结果、面板已接收对应脚本、实际 Worker URL。分别记录排队观测、Worker 往返、收到应答至面板可读的时间、最长主线程阻塞，再补真实面板的 Worker 故障重试。验收脚本已为超时、取消、队列满、错误和观测期限耗尽分别记录状态。[性能脚本](../scripts/p47-panel-perf-verify.ts) · [完成条件回归测试](../test/p47-panel-target-probe.test.ts)
3. 正常捕获及上述返工都通过后，再接任务表的「同一份还原视图」。同一份不可变原文应能同时展示静态化简和已验证的运行时替换。

在项目根目录运行下列命令。PowerShell 中移除旧的 `RUN_NO` 后，性能脚本会自动为每次运行生成新的编号。

```powershell
node --import tsx scripts/p47-handoff-check.mjs
npm.cmd test -- test/p47-panel-target-probe.test.ts
npm.cmd test
npm.cmd run build
.\node_modules\.bin\tsc.cmd --noEmit --pretty false

$env:P47_SAMPLE = 'archive'
.\node_modules\.bin\tsx.cmd scripts/p47-panel-perf-verify.ts
$env:P47_SAMPLE = 'synthetic'
.\node_modules\.bin\tsx.cmd scripts/p47-panel-perf-verify.ts
```

## 第二轮复核（2026-11-27，用户指示由 Opus 5.5 代 Codex 执行一次）

**独立性说明**：任务 A 的产品代码由 Opus 编写，本轮 A 的面板验收也由 Opus 完成，不算独立复核。下面的结果可复现，但 A 仍应在 Codex 恢复后独立重跑一次 `scripts/p47-scope-panel-accept.ts` 再记为「已验收」。B 的结论只来自 Codex 的反例脚本和单元测试，真实面板的 Worker 故障重试本轮没有做。

Codex 中断前已完成的部分：`scripts/p47-handoff-check.mjs` 已补 `disarm: id => engine.revokeScript(id)`，在 `.p47-recheck-JjDyL7/` 留下一次全量测试（626 通过、5 跳过）和一次备用目录构建。本轮没有删除这个目录。

### 回归与构建

| 项目 | 结果 |
| --- | --- |
| `node --import tsx scripts/p47-handoff-check.mjs` | 退出码 0，A-duplicate、A-late-source、B-retry、B-parse-status 四项通过 |
| `npx vitest run` | 57 个文件，628 通过、5 跳过（含本轮新增 `test/cdp-client-page-reset.test.ts` 2 项） |
| `tsc --noEmit --pretty false` | 437 条，比本轮开始时的 432 条多 5 条，全部来自新验收脚本 `scripts/p47-scope-panel-accept.ts` 的 `node:*` 模块声明缺失。按消息去掉行列号后，其余与 432 条基线逐条一致 |
| `npx vite build`（正式 `dist`） | 成功。入口 SHA-256 前 12 位：background `a9a919c6e1f3`，devtools `870b0b747d5b`，panel `48f30204bfcd`，sandbox `2df0c21289c5`；Worker 仍为 `assets/decoder-analysis.worker-BQ2oO2m1.js`（`964362f24320`） |

### 本轮发现并修复的问题

1. **一次刷新触发两次页面重置**（`src/extension/debugger/cdp-client.ts`）。首次面板验收 `p47-scope-panel-run20261127-O1` 中，一次刷新让捕获目标的文档代次从 0 变为 2。原因是 `Debugger.globalObjectCleared` 和 `Runtime.executionContextsCleared` 各触发一次 `onReset`。这个问题在任务 A 之前就存在。任务 A 之后，第二次重置如果晚于新文档的首个脚本到达，会丢掉刚建立的有效绑定。修复方式：两次重置之间没有新的 `scriptParsed` 时只投递一次，断开时清除标记。新测试 `test/cdp-client-page-reset.test.ts` 在旧代码上失败（期望 1 次、实际 2 次；期望 2 次、实际 4 次），修复后通过。修复后的 O2 运行中代次为 1。
2. **性能脚本观测不到 Worker URL**（`scripts/p47-panel-perf-verify.ts`）。Chrome 155 的全局目标发现不会列出 DevTools 面板的专用 Worker，所以 `workerUrlVerified` 恒为 false。脚本只靠 `Target.targetCreated` 观测，现改为在面板会话上设置 `Target.setAutoAttach`，并接收 `Target.attachedToTarget`。归档样本 O1 因此失败，修复后 O2 观测到面板实际加载的 Worker URL，与构建产物一致。

### 真实 Chromium 面板：只捕获选中脚本

命令：`$env:RUN_NO='20261127-O2'; .\node_modules\.bin\tsx.cmd scripts/p47-scope-panel-accept.ts`。环境为 Chrome 155.0.8059.40，以 `Extensions.loadUnpacked` 加载本轮 `dist`，打开受控页 [capture-scope-review.html](../test-pages/capture-scope-review.html)，非本地主机一律无法解析。脚本经面板 DOM 点击按钮，经后台 `__obRecoverTest.getCaptureState()` 导出按脚本的断点表与捕获记录，14/14 项通过。[运行记录](../test/acceptance/p47-scope-panel-run20261127-O2.json)

| 场景 | 实际观察 |
| --- | --- |
| 1 正常流程：选 A → 开始 → 刷新 → 停止 → 预检 → 应用 | 请求 `cap-mwz358jz-1` 从脚本 56 重新绑定到 71，代次为 1。`breakpointsByScript` 为 `{"71":3}`。捕获 2 条，均来自 71：256→`alpha-from-A`，257→`beta-from-A`。停止后目标栏显示 `capture-scope-a.js [71]（已停止，最后一次有效绑定）`。A 替换 3/3，位置 11:16、11:31、11:46，右栏出现 `"alpha-from-A"`，左栏保留 `decDec(0x100)`。B、C 均为「当前脚本没有可替换的候选」 |
| 3 捕获中用户断点：另一调试客户端在 B 第 11 行下断点后刷新 | 页面在 `br:1:10:0:…/capture-scope-b.js` 暂停，3 秒内插件没有恢复。移除断点并恢复后，断点和捕获仍只在新的 A（144）上 |
| 2 刷新后同一标签页出现第二份 A：iframe 加载同 URL 同源码 | 第二份出现前，临时绑定 184 已有 2 条 A 的捕获。出现后状态为 `ambiguous`，`revokedScriptIds` 为 `["184","236"]`，断点表 `{}`，捕获记录为空，预检「可替换候选 0 个」。目标栏捕获中和停止后都显示「无有效绑定」 |

「读源码或布点应答期间刷新」（A-late-source）在真实浏览器里很难稳定制造时序，本轮只由单元测试与反例脚本覆盖。

### 大样本：经正常面板排队、提交

命令：`$env:P47_SAMPLE='archive'|'synthetic'; $env:RUN_NO=…; .\node_modules\.bin\tsx.cmd scripts/p47-panel-perf-verify.ts`。环境为 Chrome 155，本轮 `dist`。两份样本都满足：唯一一次 Worker 请求、源码 SHA-256 一致、成功应答、面板选中同一脚本编号并提交，面板实际加载的 Worker URL 与产物一致。

| 样本 | 字节 / SHA-256 前缀 | 目标候选 | 观测排队 | Worker 往返 | 应答至面板可读 | 面板探测最长 / 超时 | 长任务（>50 ms） |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 归档 | 256820 / `cc7a8127` | 251 | 359 ms | 15.57 秒 | 156 ms | 42 ms / 0 | 0 个 |
| 合成 | 512064 / `6a419264` | 983 | 138 ms | 241.78 秒 | 784 ms | 1149 ms / 0 | 6 个，最长 276 ms |

[归档运行记录](../test/acceptance/p47-panel-perf-archive-run20261127-O2.json) · [合成运行记录](../test/acceptance/p47-panel-perf-synthetic-run20261127-O1.json)

- **最长主线程阻塞**按长任务计，为 276 ms，出现在合成样本页面加载阶段。合成样本面板探测最慢的 1149 ms 也出现在这个阶段。脚本的「100 ms 定时器间隔」指标记到 19901 ms，但该指标在面板不可见时受 Chrome 定时器节流影响：间隔先稳定在约 900 ms，之后出现 20 秒的跳变，而同期长任务观测与 459 次面板求值都没有对应阻塞。所以这个数不能当作阻塞时间，建议以后用长任务和求值往返替代，或让面板保持可见。
- **超时**：合成样本 Worker 往返 241.8 秒，约为现有 10 分钟超时的 40%。维持 10 分钟。
- 真实网站 L1 本轮未触碰，仍为 `blocked`。

### 下一位接手

1. Codex 恢复后独立重跑 `scripts/p47-scope-panel-accept.ts`（换新 `RUN_NO`），确认后再把 A 记为「已验收」。补做真实面板的 Worker 故障重试，确认后把 B 记为「已验收」。
2. 两项都验收后开始「同一份还原视图」：Codex 写核心组合逻辑，Opus 接入面板，DeepSeek 写同文本、遮蔽和冲突用例。
