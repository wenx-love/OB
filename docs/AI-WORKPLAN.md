# OB-Recover 开发分工与当前任务

## 工作状态

2026-11-27 建立，规划时的本地代码版本为 `853fd84`。三个首轮任务可以同时开始。每行的「交接」就是下一次打开本项目时的续接点。

**当前先做返工。** Opus 和 DeepSeek 已交付首版。两位请先按姓名读取[本轮复核中的任务卡](PHASE4.7-INTEGRATION-REVIEW.md)，完成后把复现命令的结果补在自己原来的行里。

| 任务 | 负责人 | 状态 | 交接 |
| --- | --- | --- | --- |
| A · 只捕获选中的脚本 | Opus 5.5 | 待复核（第二轮返工已交付） | **复现**：`test/capture-scope.test.ts` 首例走旧语义（不带 scope），选 A 时 B 与捕获期间新加载的 C 都被布点（sA、sB、sC 断点均 >0），对应 L1 记录里「19 条捕获都来自另一个脚本」。**改动**：新增 `src/extension/debugger/capture-scope.ts`（目标 scope、源码指纹、初次布点过滤、插桩判定 `handleInstrumentation`、刷新后重新绑定）；`background.ts` 的 `capture-start` 带 scope 时先核对 scriptId、URL、运行时源码指纹，不符就拒绝并在捕获区显示原因，通过后才切自动模式。初次布点只保留目标，插桩与初次布点共用同一判定：URL 不同则不取源码，同 URL 不同源码则不做静态分析；停止或换目标后迟到的插桩不会重新激活引擎；`capture-state` 增加 `scope`、`breakpointsByScript`。不带 scope 的显式多目标调用保持旧语义。`types.ts` 给 `capture-start` 加可选 `scope`。`panel.ts`/`panel.html`：开始捕获时按「未退役 + URL + 源码完全相等」唯一解析所选脚本，缺失、过期、同 URL 不同源码、重名、未分析、分析失败分别提示；只发所选脚本的候选；新增「目标」标签，捕获中点 B 只切预览；进行中拒绝再次开始；「还原」和「应用已验证替换」的异步结果只写回发起时的脚本。暴露只读 `globalThis.__obRecoverPanel.getCaptureTarget()`，可读 requestId、绑定 scriptId、源码指纹、后台状态、按脚本断点数，以及目标脚本最近一次分析任务（借用 B 的 `onTaskUpdate`，未改客户端）。新增受控页 `test-pages/capture-scope.html`（A、B 在 3.5s/3.6s 执行同文本 `decDec(0x100)`，返回 `alpha-from-A`/`alpha-from-B`；2s 时加载 C）。**命令与结果**：`npx vitest run test/capture-scope.test.ts` → 7/7；`npx vitest run test/capture-breakpoints-by-script.test.ts test/manual-script-identity.test.ts test/verified-replacer.test.ts test/capture-scope.test.ts` → 70/70；`npx vitest run` → 55 files，613 passed / 5 skipped（改动前 606 passed / 5 skipped）；`tsc --noEmit` 的错误与改动前逐条一致（均为基线缺 chrome/node 类型），无新增。**未做**：没跑 `npm run build`，没在真实 Chromium 面板运行，避免与 C 争写 `dist/`。注意 vitest 加载 vite.config 时也会把静态文件复制到 `dist/`。同 URL 不同源码、刷新后的旧身份、刷新后重名只有单元测试覆盖；手动暂停路径未改动，也未实测。**交接 Codex**：用同一份本轮构建打开 `test-pages/capture-scope.html`，选 A → 开始捕获 → 等页面标题变为 done → 停止 → 替换前检查 → 应用。预期：`__obRecoverTest.getCaptureState(tab).breakpointsByScript` 只有 A 的 scriptId；B、C 的断点、捕获、替换均为 0；A 至少一处 `decDec(0x100)` → `"alpha-from-A"`。再测刷新后重新绑定（`scope.status` 应从 awaiting-rebind 变为 bound、epoch=1）和一次 Sources 手动暂停。失败时把步骤交回 Opus。 **第二轮返工（2026-11-27，A-duplicate / A-late-source）**：改动 `capture-engine.ts`：新增 `revokeScript(scriptId)`，移除该脚本断点（编号转入 retired）、丢弃待处理观测与捕获记录，并拒绝之后对它布点和记录；断点代次在 `reset`/`softReset` 时 +1，`setBreakpoint` 应答跨代次到达时撤销该断点并放弃剩余布点；暂停只命中本插件已移除的断点时直接恢复，不记录也不计外来暂停；若同时命中用户自己的断点，仍按外来暂停处理。`capture-scope.ts`：`handleInstrumentation` 在读源码和布点应答之后都核对 epoch，跨越刷新的结果返回 `stale-document`，不绑定，已布的断点撤销；读源码回来后重走一遍预判。刷新后的文档出现第二份同源码副本时进入 ambiguous，`boundScriptId` 清空，两份都记入 `revokedScriptIds`，并通过新依赖 `disarm` 撤销先绑定那份的断点与证据。`ScopeSummary` 增加 `lastBoundScriptId`、`revokedScriptIds`。`background.ts` 把 `disarm` 接到 `engine.revokeScript`，撤销后推送 capture-state。`panel.ts`：停止后保留最后一次后台回报，目标栏显示「[最后一次有效绑定]（已停止，最后一次有效绑定）」（对应 13→28 回显 13 的问题），歧义结束时显示「无有效绑定」；被撤销的脚本不进入验证、预检和应用；`getCaptureTarget()` 增加 `lastBoundScriptId`、`revokedScriptIds`；「已分析」只计 `result.analyzed === true`，解析失败记为失败并保留原因，合法的零候选仍算成功，与 B-parse-status 对齐。`test/capture-scope.test.ts` 新增 3 例：歧义撤销（临时绑定先产生真实捕获，撤销后断点和记录均为 0，旧断点上的新暂停只 resume，之后对两份副本布点数为 0）、读源码期间刷新、布点应答期间刷新。两种刷新后新文档都能正常绑定。**命令与结果**：`node --import tsx scripts/p47-handoff-check.mjs` → 退出码 1，A-late-source、B-retry、B-parse-status 通过；A-duplicate 仍为 `byScript {"copy-1":3}`，原因是该脚本调用 `handleInstrumentation` 时没传 `disarm`，作用域模块无法触及引擎。把同一脚本仅在 deps 中加一行 `disarm: id => engine.revokeScript(id)` 的临时副本运行后 → 退出码 0，四项全部通过，A-duplicate 为 `byScript {}`（临时副本已删除）。`npx vitest run test/capture-scope.test.ts test/capture-breakpoints-by-script.test.ts test/manual-script-identity.test.ts test/verified-replacer.test.ts` → 73/73；`npx vitest run` → 56 个文件，625 passed / 5 skipped；`tsc --noEmit --pretty false` → 432 条，与 Codex 本轮记录一致，均为缺 chrome/node 声明，本次无新增；`npx vite build --outDir <scratchpad>` 成功，前后 `dist/` 全部文件 SHA-256 一致。未改 `dist/`，未在真实浏览器运行。**交接 Codex**：在 `scripts/p47-handoff-check.mjs` 的 checkScope deps 中补上 `disarm: id => engine.revokeScript(id)`（产品插桩路径已在后台接上），重跑四项；然后用新构建复查面板：刷新后第二份同源副本的断点表为空、捕获记录退出预检；迟到源码不绑定旧编号；停止后目标栏显示最后一次有效绑定。本轮未做 C 的构建隔离与面板完成判据复核（用户本次只点名两项返工），仅观察到上述 scratch 构建不写 `dist/`。 |
| B · Worker 出错后可以继续 | DeepSeek | 待复核 | **本轮返工完成 B-retry / B-parse-status。** 改动 `src/extension/devtools/decoder-analysis-client.ts`：错误结果不再作为普通缓存复用（只复用成功结果，错误可重试）；解析 `analyzed:false` 的任务终态记为 `failed` 并保留真实 parse error；原有 error/messageerror、旧 Worker 实例隔离、源码版本缓存、taskSnapshot/onTaskUpdate 保留。命令与结果：`node --import tsx scripts/p47-handoff-check.mjs` → `B-retry` true（first=error, retry=result, attempts=2）、`B-parse-status` true（analyzed=false, Unexpected token, taskStatus=failed）；A-duplicate/A-late-source 仍 false（不属 B）。`npm.cmd test -- test/decoder-analysis-queue.test.ts` → 22/22；`npm.cmd test -- test/decoder-analysis-queue.test.ts test/decoder-analysis-consistency.test.ts --maxWorkers=1` → 28 passed / 2 skipped。默认并行跑一致性测试曾出现 Vitest worker `onTaskUpdate` RPC 超时（测试本身通过，重跑加 `--maxWorkers=1` 干净）。`tsc --noEmit` 仍为基线缺 @types/node/chrome 等，本次文件无新增错误。交接 Codex：重跑 B 两项 handoff 与真实 module Worker 的 error/retry；确认面板状态不再把 parse 失败显示为成功。 | 
| C · 构建与真实面板验收 | Codex | 待复核（第二轮由 Opus 代做，需 Codex 独立确认） | 已更新 Vite 配置、面板性能验收脚本和本轮 dist。真实 Edge 面板中 A 正确替换 3 处，B、C 各 0 处，Sources 手动暂停读到了 A 第 11 行。全量 620 通过、5 跳过。独立反例命令 `node --import tsx scripts/p47-handoff-check.mjs` 当前四项失败。Opus 接 A-duplicate、A-late-source 并复核 C 的构建与测量；DeepSeek 接 B-retry、B-parse-status。修后交回 Codex 重测。[返工卡、命令与面板实录](PHASE4.7-INTEGRATION-REVIEW.md) **第二轮复核（2026-11-27，用户指示由 Opus 5.5 代做一次）**：四项返工反例 `node --import tsx scripts/p47-handoff-check.mjs` 退出码 0；`npx vitest run` 628 通过、5 跳过；tsc 437 条，新增 5 条均为新验收脚本缺 node 声明；本轮 `dist` 入口 background `a9a919c6e1f3`、panel `48f30204bfcd`，devtools、sandbox、Worker 不变。真实 Chrome 155 面板（新脚本 `scripts/p47-scope-panel-accept.ts`，run 20261127-O2）14/14 通过：A 替换 3/3，B、C 为 0，断点表只有 A；刷新后第二份同源 A 被撤销，断点和捕获为 0，预检候选 0；捕获中的用户断点保持暂停；停止后目标栏显示最后一次有效绑定。修了两处：一次刷新触发两次重置（`cdp-client.ts`，新测试 `test/cdp-client-page-reset.test.ts`）；性能脚本观测不到面板 Worker URL（`p47-panel-perf-verify.ts` 改为在面板会话自动附加）。大样本经面板提交：归档 Worker 往返 15.57 秒，合成 241.78 秒，最长长任务 276 ms，超时维持 10 分钟。注意：A 由作者本人验收，不独立；B 未做真实面板故障重试。**交接 Codex**：独立重跑面板验收并补 B 的真实面板重试，两项都验收后开始「同一份还原视图」。[第二轮复核记录](PHASE4.7-INTEGRATION-REVIEW.md) |

开始时把自己的行更新为「进行中」。交付时改为「待复核」，在交接栏写入文件、复现命令、预期与实际结果。Codex 复核 A、B 的集成效果，Opus 复核 C 的构建与测量判据。复核通过后记为「已验收」。发现阻塞就写出具体失败和可继续的部分。每人只更新自己的行。首轮收尾时，Codex 按末尾路线更新这张表，让下一位接手者能直接找到新任务。

## 为什么从这三件事开始

- 一次真实页面验收记录了 19 条捕获，全部来自另一个脚本，目标 `hpailist-2` 为 0 条。面板的 `startRuntimeCapture()` 遍历所有候选，后台还会在新脚本执行前独立发现候选并布点。这两处都决定用户选中的范围。[L1 排查记录](PHASE4.7-L1-NEXT-PAGE-TRIGGER-INVESTIGATION.md)
- 分析客户端的 `onerror` 会终止 Worker 并处理排队项，当前执行项仍占据 `inflight`，要等到超时或取消才能释放。已有的部分错误用例使用普通消息回传错误，原生 Worker 事件需要单独覆盖。[客户端](../src/extension/devtools/decoder-analysis-client.ts) · [队列测试](../test/decoder-analysis-queue.test.ts)
- 面板性能脚本曾把全局计数连续稳定当作分析完成。独立运行 Worker 也绕过了面板选脚本与排队的过程。现在要能回答「这一次，用户选的这份源码有没有真的分析完成」。[面板性能脚本](../scripts/p47-panel-perf-verify.ts) · [直接运行 Worker 的脚本](../scripts/p47-worker-exec-verify.ts)

## A · Opus 5.5 负责选中脚本的捕获

**交付体验**　用户点选 A 并开始自动捕获，面板显示正在捕获 A。在有多个解码器的页面上，用户能从 A 得到一处可预检、可应用的真实结果。

1. 从 `selectScript()`、`startRuntimeCapture()` 追到后台的 `capture-start` 和 `onInstrumentation`。开始时用当前文档内有效的运行时脚本身份和完整源码确定目标。面板只有 URL 和源码时，要求唯一匹配。过期、缺失、重名且无法区分时，给出具体状态。
2. 把本次捕获目标传到后台。初次设置解码函数断点和新脚本执行前追加断点共用同一选择条件。对非目标脚本尽早跳过昂贵的分析。保留既有显式多目标调用方的语义，普通面板入口默认限定为所选脚本。
3. 一次捕获固定一个目标。捕获 A 时点 B 只切换预览，面板继续标明 A。停止后可启动 B。刷新或导航使旧请求和位置证据失效。只有在新文档能唯一辨认同一份源码时，才重新绑定并采集新证据。在异步分析或应用期间切换脚本，旧结果只归属原来的脚本。
4. 面板向 C 暴露本次目标的身份、请求编号和实际分析状态。B 若需增加可选的重试或优先参数，由 DeepSeek 维护客户端接口，Opus 接入面板。人工 Sources 断点仍由用户控制。

**验收**　在同一个本地页面让 A、B 都执行相同文本的解码调用并返回不同字符串，再于捕获期间加载另一份含解码函数的脚本。选 A 后，A 至少有一个经验证的正确替换，B 和新增非目标脚本的**解码函数断点、捕获记录、替换数均为 0**。分别测试同 URL 不同源码、刷新后的旧回包和手动暂停。可用 `getBreakpointsByScript()` 对照实际布点。

**负责文件**　[面板](../src/extension/devtools/panel.ts)、[后台](../src/extension/background.ts)、[消息类型](../src/extension/debugger/types.ts)，以及该交互所需的面板标记、受控页面和定向测试。[已有按脚本统计断点的测试](../test/capture-breakpoints-by-script.test.ts)

## B · DeepSeek 负责 Worker 生命周期

**交付体验**　一个分析任务崩溃、取消或排队失败后，用户能看到原因，随后仍能分析所选脚本。

1. 在现有队列测试里先重现原生 `error` 与 `messageerror`。分别覆盖发送时抛错、超时和取消。用可控事件或时钟验证每个请求及其等待者恰好结束一次，定时器和执行槽得到释放，下一个请求能运行。
2. 同一页面、同一脚本编号且源码完全相同时可以合并等待者。脚本编号复用但源码变化时重新分析。旧 Worker 的迟到回包和错误不能结束新任务。瞬时传输故障允许重试，源码解析失败保留真实原因。
3. 保持队列有界。队列满时要区分「尚未调度」和「分析已失败」。用超过现有容量 64 的用例证明，拥堵解除后选中的目标能重试或优先进入队列，且进度没有提前报告成功。
4. 与 A、C 共用同一份任务信息，至少能关联请求编号、脚本编号、源码版本、状态和实际分析耗时。保留 `analyze()` 现有调用方式和 `discoverDecoders()` 的识别结果。

**验收**　先让一个任务失败，再提交正常任务，后者能成功。同编号不同源码能得到各自的结果，合并请求的所有等待者均已结束。取消后的迟到消息不影响下一轮。交接中给出一个修复前失败、修复后通过的具体用例，以及相同输入下发现结果的对照。

**负责文件**　[Worker 客户端](../src/extension/devtools/decoder-analysis-client.ts)、[Worker 入口](../src/extension/workers/decoder-analysis.worker.ts)、[队列测试](../test/decoder-analysis-queue.test.ts)、[一致性测试](../test/decoder-analysis-consistency.test.ts)。

## C · Codex 负责构建、测量与集成验收

1. 建立可比较的基线。规划时读到 Node `v22.23.2`、Vite `6.4.5`。旧扩展四个入口的 SHA-256 前缀分别为 background `68d8055b0eee`、devtools `870b0b747d5b`、panel `accfac096ae0`、sandbox `2df0c21289c5`。旧 Worker 文件为 `assets/decoder-analysis.worker-CMwEr3ip.js`。从同一基线补记测试与类型检查的已有失败，保留已有工作区修改。
2. 本轮构建采用顶层 `worker.format = 'es'`，与面板现用的 module Worker 对齐。核实静态文件复制遵循实际构建目录，定向测试不会覆写已加载的扩展。历史配置的复制钩子写死了 `dist`，单独传 `--outDir` 不能隔离这部分写入。并行开发期间可在各自副本验证，或串行运行会写同一目录的命令。[Vite 配置](../vite.config.ts)
3. 从一次新构建确认 background、devtools、panel、sandbox 四个入口可加载，并从面板实际加载的 URL 核对 Worker 产物与哈希。将性能脚本的完成条件改为本次请求和所选脚本对应的 Worker 结果已被**面板接收并提交**，且分析确实成功。排队、超时、失败、取消以及别的脚本先完成均应单列。
4. A、B 可用后，用本地双脚本页，从「选 A → 开始捕获 → 触发 A、B → 停止 → 替换前检查 → 应用已验证替换」走正常面板入口。记录目标与非目标的断点、捕获、候选、替换和原始源码哈希，并操作一次 Sources 手动断点。失败时把可重现步骤交还相应负责人。
5. 分开测量归档真实脚本（256820 字节，哈希前缀 `cc7a8127`）和合成大脚本（512064 字节，`6a419264`）。分别记排队、Worker 执行、面板提交时间以及面板最长阻塞。直接运行 Worker 的结果可用作对照。根据实测确定超时。[归档样本](../test/fixtures/real-ob-sites/l1-qccqcc-hangzhou/run-20261110T1458Z/script.js) · [合成样本](../test/fixtures/p47-512kb-synthetic.js)

**验收**　报告列出本轮构建、样本、实际命令和结果。即使其他脚本持续成功，故意让目标失败也应报告目标失败。Node 回放、真实 Chromium 面板、真实网站验收分别记账。基线中的 L1 状态为 `blocked`。V10 的通过项属于阶段工具的静态检查。[L1 验收报告](PHASE4.7-L1-QCCQCC-REPORT.md) · [V10 范围](../phase4.7/V10/README.md)

### 本地命令

以下命令在项目根目录的 PowerShell 运行。前两组是定向回归。A、B 本轮新增的用例也要加入各自的交接命令。集成验收再运行全套，并给会产生证据文件的脚本分配新的运行编号或输出位置。

```powershell
npm.cmd test -- test/decoder-analysis-queue.test.ts
npm.cmd test -- test/capture-breakpoints-by-script.test.ts test/manual-script-identity.test.ts test/verified-replacer.test.ts
.\node_modules\.bin\tsc.cmd --noEmit
npm.cmd test
npm.cmd run build
```

## 首轮之后

| 顺序 | 用户能看到什么 | 分工与完成条件 |
| --- | --- | --- |
| 2 · 同一份还原视图 | 静态化简和有证据的调用替换一起出现在右栏，操作顺序不会覆盖已有结果。 | A、B、C 的本地面板验收完成后，Codex 负责核心组合逻辑，Opus 接入面板并复核核心，DeepSeek 写同文本、遮蔽和冲突用例。所有位置先在不可变原文上验证并应用，再在派生源码上做可证明的静态变换。验证起步只需同时展示 `1 + 2 → 3` 和一处解码调用的正确返回值。原文行列持续指向原文，旧文本映射不能扩散到未观测的同文本调用。 |
| 3 · 在真实样本上验收 | 能说清每一处正确还原、拒绝或证据不足的原因。 | DeepSeek 整理固定样本和独立参考，Opus 定位产品缺口，Codex 重跑 L2 固定源码、L3 受控回放，并在约定的 L1 样本上做真机验收。正向样例要有正确替换，误替换为 0，原始源码 SHA-256 一致。发生替换时精确率 100%，有应拒绝样本时安全拒绝率 100%，分母为 0 记为不适用。[指标定义](PHASE4.7-REAL-SITE-PLAN.md) |
| 4 · 扩大 OB 变体覆盖 | 能读懂更多别名链、数组旋转、代理函数和常见平坦化控制流。 | 从阶段 3 实际漏掉的调用点选一种模式。Opus 实现，DeepSeek 提供可还原样例和相似反例，Codex 逐位置复核。变量命名区分有证据的含义与推测。 |

第二轮使用仓库已有的同文本位置和数组旋转用例作回归。在同文本用例中，实际执行的两处 `dec(1)` 应显示 `"beta"`，另外两处保留原调用。在数组旋转用例中，同参数先后返回不同值，预检候选应为 0。[同文本样例](../test/fixtures/real-ob-sites/l3-controlled-scenarios/s1-same-text-different-position/run-001/script.js) · [数组旋转样例](../test/fixtures/real-ob-sites/l3-controlled-scenarios/s2-array-rotation/run-001/script.js)
