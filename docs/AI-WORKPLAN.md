# OB-Recover 开发分工与当前任务

## 工作状态

2026-11-27 建立，规划时的本地代码版本为 `853fd84`。三个首轮任务可以同时开始。每行的「交接」就是下一次打开本项目时的续接点。

**当前（2026-11-28）：第 2 步「同一份还原视图」已完成并提交（`2785bed`，分支 `phase4.7-unified-view`），A、B、D、E 已验收，C 待 Codex 确认。第 3 步「在真实样本上验收」开始，任务卡见下文「H、I、J · 在真实样本上验收」。** Codex 额度恢复前，H、I 先做；J 留给 Codex。G 行的面板修复仍需一位非作者复核。

| 任务 | 负责人 | 状态 | 交接 |
| --- | --- | --- | --- |
| A · 只捕获选中的脚本 | Opus 5.5 | 已验收（DeepSeek 独立复核，见 F 行） | **复现**：`test/capture-scope.test.ts` 首例走旧语义（不带 scope），选 A 时 B 与捕获期间新加载的 C 都被布点（sA、sB、sC 断点均 >0），对应 L1 记录里「19 条捕获都来自另一个脚本」。**改动**：新增 `src/extension/debugger/capture-scope.ts`（目标 scope、源码指纹、初次布点过滤、插桩判定 `handleInstrumentation`、刷新后重新绑定）；`background.ts` 的 `capture-start` 带 scope 时先核对 scriptId、URL、运行时源码指纹，不符就拒绝并在捕获区显示原因，通过后才切自动模式。初次布点只保留目标，插桩与初次布点共用同一判定：URL 不同则不取源码，同 URL 不同源码则不做静态分析；停止或换目标后迟到的插桩不会重新激活引擎；`capture-state` 增加 `scope`、`breakpointsByScript`。不带 scope 的显式多目标调用保持旧语义。`types.ts` 给 `capture-start` 加可选 `scope`。`panel.ts`/`panel.html`：开始捕获时按「未退役 + URL + 源码完全相等」唯一解析所选脚本，缺失、过期、同 URL 不同源码、重名、未分析、分析失败分别提示；只发所选脚本的候选；新增「目标」标签，捕获中点 B 只切预览；进行中拒绝再次开始；「还原」和「应用已验证替换」的异步结果只写回发起时的脚本。暴露只读 `globalThis.__obRecoverPanel.getCaptureTarget()`，可读 requestId、绑定 scriptId、源码指纹、后台状态、按脚本断点数，以及目标脚本最近一次分析任务（借用 B 的 `onTaskUpdate`，未改客户端）。新增受控页 `test-pages/capture-scope.html`（A、B 在 3.5s/3.6s 执行同文本 `decDec(0x100)`，返回 `alpha-from-A`/`alpha-from-B`；2s 时加载 C）。**命令与结果**：`npx vitest run test/capture-scope.test.ts` → 7/7；`npx vitest run test/capture-breakpoints-by-script.test.ts test/manual-script-identity.test.ts test/verified-replacer.test.ts test/capture-scope.test.ts` → 70/70；`npx vitest run` → 55 files，613 passed / 5 skipped（改动前 606 passed / 5 skipped）；`tsc --noEmit` 的错误与改动前逐条一致（均为基线缺 chrome/node 类型），无新增。**未做**：没跑 `npm run build`，没在真实 Chromium 面板运行，避免与 C 争写 `dist/`。注意 vitest 加载 vite.config 时也会把静态文件复制到 `dist/`。同 URL 不同源码、刷新后的旧身份、刷新后重名只有单元测试覆盖；手动暂停路径未改动，也未实测。**交接 Codex**：用同一份本轮构建打开 `test-pages/capture-scope.html`，选 A → 开始捕获 → 等页面标题变为 done → 停止 → 替换前检查 → 应用。预期：`__obRecoverTest.getCaptureState(tab).breakpointsByScript` 只有 A 的 scriptId；B、C 的断点、捕获、替换均为 0；A 至少一处 `decDec(0x100)` → `"alpha-from-A"`。再测刷新后重新绑定（`scope.status` 应从 awaiting-rebind 变为 bound、epoch=1）和一次 Sources 手动暂停。失败时把步骤交回 Opus。 **第二轮返工（2026-11-27，A-duplicate / A-late-source）**：改动 `capture-engine.ts`：新增 `revokeScript(scriptId)`，移除该脚本断点（编号转入 retired）、丢弃待处理观测与捕获记录，并拒绝之后对它布点和记录；断点代次在 `reset`/`softReset` 时 +1，`setBreakpoint` 应答跨代次到达时撤销该断点并放弃剩余布点；暂停只命中本插件已移除的断点时直接恢复，不记录也不计外来暂停；若同时命中用户自己的断点，仍按外来暂停处理。`capture-scope.ts`：`handleInstrumentation` 在读源码和布点应答之后都核对 epoch，跨越刷新的结果返回 `stale-document`，不绑定，已布的断点撤销；读源码回来后重走一遍预判。刷新后的文档出现第二份同源码副本时进入 ambiguous，`boundScriptId` 清空，两份都记入 `revokedScriptIds`，并通过新依赖 `disarm` 撤销先绑定那份的断点与证据。`ScopeSummary` 增加 `lastBoundScriptId`、`revokedScriptIds`。`background.ts` 把 `disarm` 接到 `engine.revokeScript`，撤销后推送 capture-state。`panel.ts`：停止后保留最后一次后台回报，目标栏显示「[最后一次有效绑定]（已停止，最后一次有效绑定）」（对应 13→28 回显 13 的问题），歧义结束时显示「无有效绑定」；被撤销的脚本不进入验证、预检和应用；`getCaptureTarget()` 增加 `lastBoundScriptId`、`revokedScriptIds`；「已分析」只计 `result.analyzed === true`，解析失败记为失败并保留原因，合法的零候选仍算成功，与 B-parse-status 对齐。`test/capture-scope.test.ts` 新增 3 例：歧义撤销（临时绑定先产生真实捕获，撤销后断点和记录均为 0，旧断点上的新暂停只 resume，之后对两份副本布点数为 0）、读源码期间刷新、布点应答期间刷新。两种刷新后新文档都能正常绑定。**命令与结果**：`node --import tsx scripts/p47-handoff-check.mjs` → 退出码 1，A-late-source、B-retry、B-parse-status 通过；A-duplicate 仍为 `byScript {"copy-1":3}`，原因是该脚本调用 `handleInstrumentation` 时没传 `disarm`，作用域模块无法触及引擎。把同一脚本仅在 deps 中加一行 `disarm: id => engine.revokeScript(id)` 的临时副本运行后 → 退出码 0，四项全部通过，A-duplicate 为 `byScript {}`（临时副本已删除）。`npx vitest run test/capture-scope.test.ts test/capture-breakpoints-by-script.test.ts test/manual-script-identity.test.ts test/verified-replacer.test.ts` → 73/73；`npx vitest run` → 56 个文件，625 passed / 5 skipped；`tsc --noEmit --pretty false` → 432 条，与 Codex 本轮记录一致，均为缺 chrome/node 声明，本次无新增；`npx vite build --outDir <scratchpad>` 成功，前后 `dist/` 全部文件 SHA-256 一致。未改 `dist/`，未在真实浏览器运行。**交接 Codex**：在 `scripts/p47-handoff-check.mjs` 的 checkScope deps 中补上 `disarm: id => engine.revokeScript(id)`（产品插桩路径已在后台接上），重跑四项；然后用新构建复查面板：刷新后第二份同源副本的断点表为空、捕获记录退出预检；迟到源码不绑定旧编号；停止后目标栏显示最后一次有效绑定。本轮未做 C 的构建隔离与面板完成判据复核（用户本次只点名两项返工），仅观察到上述 scratch 构建不写 `dist/`。 |
| B · Worker 出错后可以继续 | DeepSeek | 已验收（Opus 独立复核，见 G 行；R3 为 P2） | **本轮返工完成 B-retry / B-parse-status。** 改动 `src/extension/devtools/decoder-analysis-client.ts`：错误结果不再作为普通缓存复用（只复用成功结果，错误可重试）；解析 `analyzed:false` 的任务终态记为 `failed` 并保留真实 parse error；原有 error/messageerror、旧 Worker 实例隔离、源码版本缓存、taskSnapshot/onTaskUpdate 保留。命令与结果：`node --import tsx scripts/p47-handoff-check.mjs` → `B-retry` true（first=error, retry=result, attempts=2）、`B-parse-status` true（analyzed=false, Unexpected token, taskStatus=failed）；A-duplicate/A-late-source 仍 false（不属 B）。`npm.cmd test -- test/decoder-analysis-queue.test.ts` → 22/22；`npm.cmd test -- test/decoder-analysis-queue.test.ts test/decoder-analysis-consistency.test.ts --maxWorkers=1` → 28 passed / 2 skipped。默认并行跑一致性测试曾出现 Vitest worker `onTaskUpdate` RPC 超时（测试本身通过，重跑加 `--maxWorkers=1` 干净）。`tsc --noEmit` 仍为基线缺 @types/node/chrome 等，本次文件无新增错误。交接 Codex：重跑 B 两项 handoff 与真实 module Worker 的 error/retry；确认面板状态不再把 parse 失败显示为成功。 | 
| C · 构建与真实面板验收 | Codex | 待复核（第二轮由 Opus 代做，需 Codex 独立确认） | 已更新 Vite 配置、面板性能验收脚本和本轮 dist。真实 Edge 面板中 A 正确替换 3 处，B、C 各 0 处，Sources 手动暂停读到了 A 第 11 行。全量 620 通过、5 跳过。独立反例命令 `node --import tsx scripts/p47-handoff-check.mjs` 当前四项失败。Opus 接 A-duplicate、A-late-source 并复核 C 的构建与测量；DeepSeek 接 B-retry、B-parse-status。修后交回 Codex 重测。[返工卡、命令与面板实录](PHASE4.7-INTEGRATION-REVIEW.md) **第二轮复核（2026-11-27，用户指示由 Opus 5.5 代做一次）**：四项返工反例 `node --import tsx scripts/p47-handoff-check.mjs` 退出码 0；`npx vitest run` 628 通过、5 跳过；tsc 437 条，新增 5 条均为新验收脚本缺 node 声明；本轮 `dist` 入口 background `a9a919c6e1f3`、panel `48f30204bfcd`，devtools、sandbox、Worker 不变。真实 Chrome 155 面板（新脚本 `scripts/p47-scope-panel-accept.ts`，run 20261127-O2）14/14 通过：A 替换 3/3，B、C 为 0，断点表只有 A；刷新后第二份同源 A 被撤销，断点和捕获为 0，预检候选 0；捕获中的用户断点保持暂停；停止后目标栏显示最后一次有效绑定。修了两处：一次刷新触发两次重置（`cdp-client.ts`，新测试 `test/cdp-client-page-reset.test.ts`）；性能脚本观测不到面板 Worker URL（`p47-panel-perf-verify.ts` 改为在面板会话自动附加）。大样本经面板提交：归档 Worker 往返 15.57 秒，合成 241.78 秒，最长长任务 276 ms，超时维持 10 分钟。注意：A 由作者本人验收，不独立；B 未做真实面板故障重试。**交接 Codex**：独立重跑面板验收并补 B 的真实面板重试，两项都验收后开始「同一份还原视图」。[第二轮复核记录](PHASE4.7-INTEGRATION-REVIEW.md) |
| D · 同一份还原视图：核心与面板 | Opus 5.5（2026-11-27 用户指示代 Codex 写核心） | 已验收（DeepSeek 独立复核，见 F 行） | **改动**：新增核心 `src/core/restored-view.ts`（`buildRestoredView(script, dry)`：不可变原文 → 本脚本已验证的位置级替换 → 只读字面量的可证明静态变换，变换不跟随任何标识符；if(true) 保留原块；被删分支含 var/函数声明时不删。每条变化记派生源码起止并换算回原文，original 为原文文本。按文本静态解码等 6 条规则不进入视图，见 `EXCLUDED_RULES`）。sandbox 新增 `restore-view`。`panel.ts`：「还原」与「应用已验证替换」共用 `refreshRestoredView`，每次从原文重算，同一脚本只提交最后一次计算；转换报告标出运行时/静态与原文行列；停用按调用文本的「加入映射」（会扩散到未观测的同文本调用；求值保留，按位置取证用手动断点模式）。新增受控页 `test-pages/unified-view.html`、面板验收脚本 `scripts/p47-unified-view-accept.ts`、测试 `test/restored-view.test.ts`。**DeepSeek 用例反馈**：E 的 `test/restored-view-cases.test.ts` 首次运行 7 项中 2 项失败。静态记录的 original 是派生文本或描述模板，与原文位置不符：`"alpha"+"-x"`、`["a"]`、`true ? A : B`、`if (true) {…}`。已改为记录节点起止并取原文片段，现 7/7 通过，未改其期望。**命令与结果**：`npx vitest run test/restored-view.test.ts test/restored-view-cases.test.ts` → 15/15；`npx vitest run` → 59 个文件，643 通过、5 跳过；tsc 444 条，新增 7 条均为新脚本和测试缺 node 声明；`npx vite build` 成功，panel `1b4a7e78e45b`、sandbox `f98fadfbb02d`。真实 Chrome 155 面板 `RUN_NO=20261127-O4 tsx scripts/p47-unified-view-accept.ts` 7/7 通过：无证据时 `var sum = 3`、四处调用保留；取证后 run() 两处 `"beta"`，later()、shadowed() 保留调用（视图中参数写作 257）；还原→应用→还原三次视图一致；报告 L8:12 静态、L9:10/L10:10 运行时，均为原文行列；左栏原文未变。第一轮捕获验收回归 `RUN_NO=20261127-O3` 无失败。**注意**：面板不再显示按文本的静态解码结果，这是有意的行为变化，CLI 仍保留完整静态流水线。尚未提交，改动在分支 `phase4.7-unified-view` 的工作区。**交接 Codex**：独立复核核心组合与位置换算，重跑 `scripts/p47-unified-view-accept.ts`（换新 RUN_NO）。[运行记录](../test/acceptance/p47-unified-view-run20261127-O4.json) **第三轮（2026-11-28，Codex 复核途中额度用完，用户指示由 Opus 5.5 接着做）**：Codex 已写出独立反例 `scripts/p47-independent-review.mjs`（未提交，作者 Codex），在 `750d10a` 上 16 项中 9 项失败，全部复现。**修复 `src/core/restored-view.ts`**：①条件表达式取分支后，若处在调用/可选调用的被调用者、标签模板的标签、delete 或 typeof 的操作数，写成 `(0, x)`。原来 `(true ? o.m : 0)()` 变成 `o.m()`，改变了 this；delete 会真的删除属性；typeof 碰到未声明标识符本应抛 ReferenceError，化简后返回 "undefined"。同类的间接 eval 和 with 中的标识符调用一并处理；②指令序言守卫：body 开头的字符串表达式语句加括号，防止 `"use " + "strict"` 折叠后、删除前面的 if 后，或延长序言时被重新解析成指令；③`if (true) function f(){}` 不再展开；④行号按 ECMAScript 行终止符计算（CR、U+2028、U+2029 原来不计）。**修复 `src/extension/debugger/cdp-client.ts` 的页面重置合并**：Codex 指出，没有脚本的页面连续导航两次会被少算一次。我先改成按事件配对，真实面板验收 `RUN_NO=20261128-O2` 14/15，刷新后 epoch=2，失败。随后用新脚本 `scripts/p47-reset-order-probe.mjs` 实测 Chrome 155（[记录](../test/acceptance/p47-reset-order-run20261128-O1.json)）：刷新和导航都是 executionContextsCleared ×2 → executionContextCreated(isDefault) → scriptParsed，不发 globalObjectCleared；iframe 内导航不发清除事件。现改为以新文档的默认执行上下文为边界：一次重置后，到默认上下文出现之前的清除事件都算同一次导航。**测试**：新增 `test/restored-view-semantics.test.ts`，21 例，用 node:vm 比较原文与视图的执行结果；在 `750d10a` 的旧代码上 19 例失败，只有 LF、CRLF 两例通过。`test/cdp-client-page-reset.test.ts` 改为按实测事件流断言，6 例；旧规则在没有脚本的页面和 iframe 两例上失败。**命令与结果**：`npx vitest run` → 60 个文件，668 通过、5 跳过；tsc 总数与改动前相同（445），无新增；`npm run build` 已更新 dist（background、sandbox）。`npx tsx scripts/p47-independent-review.mjs` → 15/16。不过的一项是 `two-navigations-with-script`：它构造的序列在两次导航之间没有新的默认上下文，实测里新文档总是先创建默认上下文再解析脚本。我没有改 Codex 的脚本，请 Codex 判断该序列是否需要支持。真实 Chrome 155 面板：作用域验收 `RUN_NO=20261128-O4` 15/15，还原视图验收 `RUN_NO=20261128-O5` 7/7。**B 真实面板 Worker 故障重试**：判据沿用 Codex 的探针 `scripts/p47-panel-worker-retry-probe.js` 和夹具 `scripts/p47-worker-retry-fixture.mjs`，未改；我只补了启动脚本 `scripts/p47-worker-retry-accept.ts`。`RUN_NO=20261128-O1` 通过：第 1 个 Worker 收到受控原生错误，面板显示「分析失败」；点「刷新」后由第 2 个 Worker 用同一 scriptId、同一份源码分析成功，analyzed=true，2 个候选，resolveSelected 为 ok（[记录](../test/acceptance/p47-worker-retry-run20261128-O1.json)）。Codex 的 CX01、CX02 两份记录是它的沙箱连不上调试端口留下的，保留未动；`.p47-panel-CX03/` 是 Codex 的临时目录，未动。**注意**：修复、验收运行和 B 的启动脚本都由作者本人完成，不是独立验收。**交接 Codex**：①审查上面两处修复，并判断 `two-navigations-with-script` 的分歧；②换新 RUN_NO 独立重跑 `scripts/p47-scope-panel-accept.ts`、`scripts/p47-unified-view-accept.ts`、`scripts/p47-worker-retry-accept.ts`；③通过后把 A、B、D、E 记为「已验收」。 |
| E · 同一份还原视图：同文本、遮蔽、冲突用例 | DeepSeek | 已验收（用例未改、7/7；见 G 行） | 新增 `test/restored-view-cases.test.ts` 与 `test/fixtures/unified-view/` 下 `same-text.js`、`shadowing.js`、`rotation.js`、`counter.js`、`fold-after-runtime.js`、`static-guards.js`、`static-mixed.js`。参考答案为独立标注并用 `evalIn()`（`node:vm`）核对，未取自 `buildRestoredView` 输出。命令与结果：`npm.cmd test -- test/restored-view-cases.test.ts` → 7 tests，5 passed / 2 failed；`npm.cmd test` → 641 passed / 2 failed / 5 skipped（648 tests，58 test files passed / 1 failed）。失败 1「运行时字面量参与静态折叠，并保持原文调用起点」：期望 fold change 的 `exact:true` 记录在原文 3:24 以 `"alpha"+"-x"` 开头（紧凑比较），实际原文该位置是 `dec(0) + "-x"; }`，故应为 `exact:false` 或 `original` 使用原文调用文本。失败 2「位置：静态 member/条件分支的 exact 记录也必须对应原文片段」：`static-member` 5:10 期望 `["a"]`，实际 `obj["a"];`；`constant-branch` 6:10 期望 `true ? A : B`，实际 `true ? "yes" : "no";`；`constant-branch` 7:2 期望 `if (true) {…}`，实际 `if (true) { let w = 1; }`。均为 `exact:true` 但记录不是原文片段；按卡片保留失败、不改期望。交回 Opus 修复 D 的 `changes.original`/`exact` 位置语义后，Codex 重跑本文件。 | 
| F · 独立复核 A、D（DeepSeek 代 Codex） | DeepSeek | 已复核（A、D 验收） | **代码审阅**：`src/core/restored-view.ts` 的条件取分支 `(0,x)`、指令序言守卫、全 JS 行终止符位置，以及 `src/extension/debugger/cdp-client.ts` 的 reset 边界；另检查 `capture-scope.ts`/`capture-engine.ts` 的 A 路径。未修改 `src/`。**实测**：`node --import tsx scripts/p47-handoff-check.mjs` → A-duplicate/A-late-source true（B 也 true）；`npx vitest run` → 60 files，668 passed / 5 skipped；`RUN_NO=20261128-D1 node scripts/p47-reset-order-probe.mjs` → Chrome/155，steps/summary 与 O1 完全同序（只 frameId/时间不同；无 globalObjectCleared；clear×2→default→script；iframe 导航无 clear）；`npx tsx scripts/p47-independent-review.mjs` → 15/16，唯一 `two-navigations-with-script` expected 2 actual 1（合成序列 globalClear/runtimeClear/script/globalClear/runtimeClear，真实 O1/D1 均无此无 default-context 序列，判为无需支持，未改 Codex 脚本）；`RUN_NO=20261128-D2 npx tsx scripts/p47-scope-panel-accept.ts` → 15/15；`RUN_NO=20261128-D3 npx tsx scripts/p47-unified-view-accept.ts` → 7/7；`npx tsx scripts/p47-deepseek-reset-edge.mjs` → 合成 iframe-default-before-main + extra clear 得 resets=2，真实 O1/D1 未出现（主默认上下文先到），记为 P2 风险而非本轮产品失败。**结论**：A、D 在单元/真实面板/新 RUN_NO 下通过；D 的 15/16 唯一失败为真实 Chrome 未出现的合成事件序，不阻塞；F 行不改 A/D 交接栏，未提交。**G 复核（`2785bed` 的 `panel.ts`）**：`analyzeAndMerge` 在结果到达后、按 `candidateScript` 身份从 `allCandidates` 反向移除该脚本的旧候选，再把本次结果并入；错误路径也先移除，成功时清 `analysisError`。全仓检索 `allCandidates.push` 仅此一处；`refreshDecoderDiscovery` 和页面重置只清空，无其它合并入口，因此同一脚本普通/强制两次结果不会再重复并入。R3 仍是客户端 P2：`active` 只按 key 记录，force 排队时前一个普通任务 `finish` 会先删除 active，随后同 key 普通请求命中旧缓存；`npx tsx scripts/p47-opus-review-b.mjs` 实测 R3 `p1:v1 / forced:v2 / plain:v1`（退出码 1）。面板修复后这不造成候选重复，但可能返回 force 前结果。本轮不改 `src/`，留给 DeepSeek/H 之后处理。 |
| G · 独立复核 B、E（Opus 5.5 代 Codex） | Opus 5.5 | 已复核（B、E 验收；面板修复已由 DeepSeek 复核，见 F 行） | **范围**：B 的 `src/extension/devtools/decoder-analysis-client.ts` 由 DeepSeek 编写，我没参与，属独立复核；E 的用例也由 DeepSeek 编写，但它检验的是我写的 D，所以 E 这一项只确认用例未改、全部通过，不对用例的充分性作结论。未改 DeepSeek 的文件。**B 代码审阅**：错误不再缓存，可以重试；旧 Worker 的迟到 message、error、messageerror 由 `this.worker !== w` 隔离；排队中的等待者通过包装 resolve 合并，执行中的等待者通过轮询缓存合并；timeout 和 postMessage 失败时重建 Worker。`breakWorker` 里截断队列的一行在入队上限检查下不可达（P2：若将来可达，被截掉的任务永不结束）。**反例** `npx tsx scripts/p47-opus-review-b.mjs`（新增，手动应答的假 Worker）：R1 取消后旧 Worker 的迟到回包被忽略，PASS；R2 排队中与执行中的等待者在原生 error 后各结束一次，随后重试成功，PASS；R3 force 任务排队时，同 key 的普通请求返回 force 之前的结果，FAIL。客户端的 `active` 按 key 记录，第一个任务结束就删掉了标记。同一份源码分析结果相同，客户端层面影响小，记为 P2 交 DeepSeek。但 R3 在面板上造成真实缺陷：点「刷新」时若某脚本的普通分析尚未结束（512 KB 约 145 秒），普通结果和强制结果都会并入 `allCandidates`，候选重复。**修复（Opus 自己的文件 `src/extension/devtools/panel.ts`）**：`analyzeAndMerge` 通过身份检查后，先移除该脚本已合并的候选并置 `analyzed=false`，再按本次结果合并；成功时清除先前的 `analysisError`。该修复未在浏览器中复现原时序，只有代码审阅和下列回归作为依据。**命令与结果**：`npx vitest run` → 60 个文件，668 通过、5 跳过；tsc 451 条，比 445 多 6 条，都是 `scripts/p47-worker-retry-accept.ts` 缺 node 声明；`npm run build` 更新了 dist；`node --import tsx scripts/p47-handoff-check.mjs` 的 B 两项见 F 行（true）。真实 Chrome 155 面板：B 的故障重试 `RUN_NO=20261128-O2 tsx scripts/p47-worker-retry-accept.ts` 通过（[记录](../test/acceptance/p47-worker-retry-run20261128-O2.json)），判据为 Codex 的探针；面板修复后回归：作用域 `20261128-O6` 15/15，还原视图 `20261128-O7` 7/7。E：`npx vitest run test/restored-view-cases.test.ts` 7/7，期望与 DeepSeek 首次提交时相同。**交接**：DeepSeek 看 R3 是否要让 force 吸收同 key 的普通请求（P2，不阻塞）。panel.ts 的幂等合并需要一位非作者复核，DeepSeek 或 Codex 均可。 |
| H · 第 3 步：样本与独立参考 | DeepSeek | 待复核 | **H1**：新增 `scripts/p47-h1-vm-reference.mjs`，只读取归档 `script.js`，用 Babel 定位 `_0xodf`/`_0x374d`/`_0x3a3a` 和旋转表达式，在 `node:vm` 执行；旋转内 13 个调用点插桩记录调用时值，其余 810 个在旋转后求值；写 `reference/call-sites.vm.json`：823/823 与 `call-sites.json` 一致（0 不一致、812 组唯一参数）。U4：10 组重复参数/21 个调用点，按参考和 vm 各自比较全部同值；`NOTES.md` 追加方法/capturedBy，`script.js`、`call-sites.json` 未改。**H2**：新增 qccqcc 和 L3 s0–s6 的 `reference/expected-classification.json`；qccqcc 810 correct / 13 safe（旋转内调用）/ 0 insufficient；L3 s0 4/0/0、s1 2/1/1、s2 0/4/0、s3 0/2/0、s4 0/3/0、s5 0/4/0、s6 0/0/4（另记 versionMismatchSites=4）；s3–s5 的应拒绝分母分别为 2/3/4。**H3**：更新 `registry.json`：L1 `referenceReady=true`、`referenceSites=823`、新增 vm/classification 路径和 coverage（823 matched，13 rotation，10 repeated groups），`status` 仍为 `blocked`；L3 s0–s6 均登记 `referenceReady=true`、覆盖数和限制，动态脚本标注 version-mismatch。**命令与结果**：`node scripts/p47-h1-vm-reference.mjs` → matched 823/823；`node scripts/p47-h2-classify.mjs` → 8 个分类文件写入；`node scripts/p47-h-validate.mjs` → `ok:true`、`errors:[]`；`npx vitest run test/real-site-compare.test.ts` → 15/15。未改 `src/`、`script.js` 和已有 `call-sites.json`；参考与实现无冲突，未把不一致改回实现。 |
| I · 第 3 步：定位并修补产品缺口 | Opus 5.5 | 进行中（I1 完成；I2 第 1 条「别名」已完成待复核；第 2、3 条待定） | **I1 · 离线复现（完成）**。新增三份装置：①`scripts/p47-qcc-offline-repro.mts`，静态部分，用产品的发现、捕获计划和函数特征分析，输出见 [记录](../test/acceptance/p47-qcc-static-repro-run20261128-O1.json)；②`scripts/p47-qcc-offline-capture.mts` + `p47-qcc-vm-child.mjs` + `p47-qcc-vm-env.mjs`，运行时部分，以 `--inspect-brk` 子进程执行归档脚本，经 WebSocket 走 CDP，在 beforeScriptExecution 插桩暂停里布点，后续用产品的 CaptureEngine、validateCaptures、dryRun、apply 处理。页面环境是替身（回调被立即调用），所以属 L2 固定源码证据，不是 L1。另试过 `inspector.connectToMainThread`，在本机最小例子上也无回应，已放弃。**结论（修正 [验证层排查](PHASE4.7-L1-VALIDATION-INVESTIGATION.md) 的 7.2、7.3）**：(a) 发现阶段给出两个 `_0x374d` 候选：外层函数声明 @261（medium，入口 0:299）和内层赋值函数 @330（high，入口 0:368）。面板默认只捕获 high（`panel.ts:1549`），所以 L1 只在内层布点。(b) 阻塞内层的 `outer-state-write` 在 0:1980 和 0:2224，写入的是外层参数 `_0x5dacbd`，它被当作取值缓存（`_0x5dacbd=arguments`、`_0x5dacbd[k]=v`）。7.3 说是「自记忆化赋值」，不对：`_0x374d.xxx=` 这类自记忆化只记为 note。外层函数没有阻塞特征。(c) 运行时（`RUN_NO=20261128-O1`，[内层](../test/acceptance/p47-qcc-offline-run20261128-O1-inner.json)、[外层](../test/acceptance/p47-qcc-offline-run20261128-O1-outer.json)）：只捕获内层时 5075 条记录，其中 4901 条调用位置在 0:2288（外层调内层），174 条在业务位置，且 174 个位置全部在参考中，说明在第一次调用之后才赋值的别名拿到的是内层。187 组全部 unstable，0 候选，与 L1 一致。13 组同参数不同值，正是 H2 标出的旋转表达式内 13 个调用点。只捕获外层时 4901 条，只有这 13 个旋转调用点（各 377 次），13 组 unstable，0 候选；`outer-state-write` 消失，但仍因 `function-has-conflict` 被判存疑。**真正的两道拦截**：① 函数级连坐：旋转期间 13 个位置的冲突把整个函数判为存疑，174 个值稳定的业务位置也一起被拒；② 业务调用走内层，内层又因缓存写入被判 `outer-state-write`。原方案 A（改为捕获外层）单独不够。**下一步（I2/I3，待用户确认方向）**：冲突按调用位置限定范围，判定以「唯一调用位置」为依据，与 AGENTS.md 一致；缓存写入的识别要可证明。两者都会放宽现有拒绝规则，先用 H2 的 s0–s6 期望分类和 qccqcc 的 810/13 做回归，误替换必须为 0。  **I2 第 1 条 · 被调用者身份（别名链与自替换包装，2026-11-28 用户同意先做这一条）**。I1 之后发现还有第三道拦截：预检要求被调用的名字等于解码函数名（`callee-name-mismatch`），而 qccqcc 的 823 个业务调用点全部经别名调用。**改动**：新增 `src/core/callee-identity.ts`。运行时证据沿用原有的：调用方栈帧记录到该位置进入了被捕获的函数。静态部分要证明该位置只能指向被捕获的函数，接受三种形状：①直接绑定，且只在自身内部被改写；②函数作用域内、未被改写或重复声明的 `var X = Y` 别名链；③自替换包装 `return R = F, R(原形参)`，R 唯一一次改写就是这一处，形参只在 F 内被改写。全局别名、被改写的别名、由调用结果初始化的别名，仍然拒绝。`replacement-dryrun.ts` 用它替换了原来的「名字相同 + 绑定」检查，原有的 `binding-reassigned` 等错误码保留；候选会注明 `callee-alias` 及链路。`capture-validation.ts` 的单次观测也改用同一判定。这一条不改变任何状态假设：返回值是否稳定仍由验证层判定。**测试**：新增 `test/callee-identity.test.ts`，15 例：别名正例 2 个、别名反例 5 个、单次观测正反各 1 个、自替换包装正例 1 个与反例 5 个、qccqcc 归档脚本 1 个。在旧版预检和验证上，8 个运行时用例全部失败：正例因为旧代码一律拒绝别名；反例旧代码也拒绝，只是错误码不同。`test/replacement-dryrun.test.ts`、`test/single-observation.test.ts` 中「局部别名一律拒绝」的旧断言改为新规则：局部别名接受，单次观测的反例改用全局别名，均注明日期和原因。**命令与结果**：`npx vitest run` → 61 个文件，683 通过、5 跳过；tsc 452 条，新增 1 条是测试文件缺 `node:fs` 声明；新增 `npx tsx scripts/p47-i2-l3-regression.mts`，把 L3 s0–s5 与 H2 期望分类逐位置对照，新旧代码结果相同：s0 正确 4，s1 正确 2、拒绝 2，s2–s5 全部拒绝，漏 0，误替换 0（这些场景里没有别名）。`npx tsx scripts/p47-qcc-offline-repro.mts`（[记录](../test/acceptance/p47-qcc-static-repro-run20261128-O2.json)）：qccqcc 823 个参考调用点中，822 个能证明指向内层（alias+self-replacing）或外层（alias），1 个是同一位置有嵌套调用、调用表达式不唯一。真实 Chrome 面板回归：作用域 `20261128-O8` 15/15，还原视图 `20261128-O9` 7/7。这两次运行用的是类型修正前的构建；之后只改了 TypeScript 类型标注，已重新构建，dist 已更新。**qccqcc 仍为 0 候选**：分组在验证层已被判为 unstable，到不了预检。第 2 条（函数级连坐）和第 3 条（缓存写入）不做，qccqcc 不会有替换。业务位置能否获得多次观测，只能由 J 的 L1 真机运行回答：离线替身环境里每个回调只执行一次。**交接**：第 1 条请 DeepSeek 或 Codex 复核，重点看 `isSelfReplacingWrapper` 的形状条件是否充分，以及别名链各种绕过方式。第 2、3 条要不要做，由用户决定。 |
| J · 第 3 步：重跑与真机验收 | Codex | 待开始（等额度恢复） | 卡片见「H、I、J」。先确认 C 行，再复核 I，最后在用户授权下做一次干净的 L1。 |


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

## D、E · 同一份还原视图

**交付体验**　右栏是同一份还原视图：有证据的调用替换和可证明的静态化简一起出现，先点「还原」还是先点「应用已验证替换」结果相同。原文不被修改，转换报告的行列指向原文。

**组合规则（D 已实现，E 以此为准写用例）**　入口 `buildRestoredView(script: ValidationScript, dry: DryRunResult | null): Promise<RestoredView>`。
1. 先在不可变原文上应用 `dry` 里**属于本脚本**的已验证候选（沿用 `applyVerifiedReplacements` 的全部检查）。
2. 再在派生源码上反复运行可证明的静态变换：只含字面量的二元表达式折叠（不读任何标识符，`undefined`、`NaN` 也不读）；`!0` 等布尔字面量；十六进制数字；`obj["a"]` → `obj.a`；字面量条件分支（`if (true)` 保留原块；被删分支含 `var` 或函数声明时不删）。
3. `changes` 里每条变化的 `line`（从 1）/`column`（从 0）指向原文；`exact: false` 表示变化落在前一步生成的节点上。
4. 不进入视图：按调用文本的静态解码、代理内联、对象映射、控制流还原、死解码器删除、重命名（`EXCLUDED_RULES`）。

### E · DeepSeek 负责检验用例

**目标**　用独立的参考答案检验 D 的组合规则，重点是「运行时证据不能按文本扩散」和「静态变换不能改变语义」。参考答案由作者逐位置标注，并用独立的 `node:vm` 求值交叉核对，不能取自 OB-Recover 的输出。写法参照 `test/real-site-l3.test.ts`。运行时证据用 `test/helpers/capture-driver.ts` 的 `drive()` 与 `test/helpers/real-site-compare.ts` 的 `runPipeline()` 产生。

1. **同文本**：同一文本的调用出现在多处，只有部分被执行。至少覆盖同一行两处、三元表达式两个分支各一处且只执行其一、不同函数各一处、嵌套调用 `dec(dec(0))`。断言执行过的位置是正确字面量，未执行的位置保留原调用文本。
2. **遮蔽**：与解码函数同名但绑定不同。至少覆盖内层函数声明、函数参数、`catch (dec)`、块内 `let dec`、属性调用 `obj.dec(1)`。断言这些位置不被运行时替换，也不被静态变换改写。
3. **冲突**：同参数先后返回不同值（数组旋转、隐藏计数器），运行时字面量参与静态折叠（例如 `dec(0) + "-x"`）。断言前者预检候选为 0、全部保留原调用；后者折叠结果正确，位置指向原文中的调用起点。
4. **静态守卫反例**：函数内 `var undefined = 5` 后的 `undefined + 1`、`if (false) { var x }`、`if (true) { let y }` 的作用域、`while (false) { function f() {} }`。断言语义不变：把视图代码和原文在 `node:vm` 中执行同一探针，结果相同。
5. **位置**：对每条 `exact: true` 的变化，断言原文在 `(line, column)` 处以 `original` 文本开头（静态记录是紧凑格式时，比较去掉空白后的文本）。

**规则**　只新增 `test/restored-view-cases.test.ts` 和 `test/fixtures/unified-view/` 下的样例，不修改 `src/`。参考答案与当前实现不一致时，保留失败用例并在 E 行写明位置、期望、实际，交回 Opus。不要为了通过而改期望。

**验收**　`npm.cmd test -- test/restored-view-cases.test.ts` 的结果写入 E 行：通过数、失败数，以及每个失败的期望和实际。另附 `npm.cmd test` 全量结果。


## H、I、J · 在真实样本上验收（第 3 步）

**交付体验**　对一份真实网站下发的 OB 脚本，能逐个调用位置说清结果：正确替换、安全拒绝、证据不足、版本不一致，或者误替换（必须为 0）。原始源码字节不变。

**起点**　L1 样本 `l1-qccqcc-hangzhou`（jsjiami v7，256820 字节，`cc7a8127`）当前为 `blocked`：捕获 1054 次成功，但 0 候选。[验证层排查](PHASE4.7-L1-VALIDATION-INVESTIGATION.md) 已确认两个独立的产品原因：
1. 断点落在内层实现函数 `0:368`，记录到的调用位置全是它被外层包装函数调用的 `0:2288`，与参考里的 823 个业务调用点（37 个别名）没有交集（7.2）；
2. `_0x374d = function…` 的自记忆化赋值被判为 `outer-state-write`，函数整体判为存疑，全部分组都进不了候选（7.3）。

装置问题（运行中刷新页面、观测元数据不足）已由方案 C、D 修复。第一轮 A 已修复「捕获全部来自别的脚本」。尚未查清的是：同参数返回不同值，究竟是不是数组旋转（U4）。

**指标**　沿用 [真实网站验收方案](PHASE4.7-REAL-SITE-PLAN.md) 第 7.1、8 节：五类结果互斥；误替换 = 0；发生替换时精确率 100%；有应拒绝样本时安全拒绝率 100%，分母为 0 记不适用；原始源码 SHA-256 三处一致。L1、L2、L3 分别记账，不得互相顶替。

### H · DeepSeek：样本与独立参考

1. **H1 · qccqcc 的独立求值参考。** 现有参考值是页面加载后从页面全局读的，没有暂停帧，只覆盖 `_0x374d` 别名族的字面量双参数调用。请在 `node:vm` 中单独执行归档脚本里的字符串数组、旋转和解码函数部分，得到 823 个调用点的值，不使用 OB-Recover 的任何代码。与现有 `reference/call-sites.json` 逐项对照，列出不一致的地方。同一参数多次调用的返回值是否相同，要给出可重复的证据，以回答 U4。结果写入新文件 `reference/call-sites.vm.json`，在 `NOTES.md` 中写明方法和 `capturedBy`；不改已有参考文件和 `script.js`。
2. **H2 · 逐位置的期望分类。** 为 qccqcc 和 L3 的 s0–s6 标注每个调用点「应当正确替换、应当拒绝、只能证据不足」中的哪一类，并写明理由。s3–s5 要作为应拒绝的分母，否则安全拒绝率只能记不适用。
3. **H3 · 登记。** 更新 `registry.json` 中对应样本的 `referenceReady`、覆盖范围和限制。L1 的 `status` 不改，仍为 `blocked`，由 J 根据真机结果更新。

**规则**　参考答案不得取自 OB-Recover 的输出。参考与实现不一致时，保留不一致并交给 I，不要为了一致而改参考。

### I · Opus 5.5：定位并修补产品缺口

1. **I1 · 离线复现。** 在不访问网站的前提下，用归档脚本复现 7.2 和 7.3：断点只在内层函数，调用位置只有 `0:2288`；自记忆化被判为 `outer-state-write`。复现装置进入仓库。
2. **I2 · 缺口 1：调用位置。** 让捕获能把返回值绑定到业务调用点，方向是在外层包装函数上捕获，或者解析别名链。附反例：带状态的包装、别名被重新赋值、同名遮蔽。不得放宽 `verified` 判定。
3. **I3 · 缺口 2：自记忆化。** 先做反事实验证，再决定是否修改：只有写入目标是函数自身或它的属性时，才降为备注。修改后必须回归 L2、L3：误替换仍为 0，安全拒绝率不下降。
4. **I4 · 逐位置结果。** H1 完成后，对照 qccqcc 归档脚本的独立参考，给出五类结果的计数和每类的样例位置。
5. **I5 · 交接。** 每项修复附「修复前失败、修复后通过」的用例。交 DeepSeek 或 Codex 复核。

### J · Codex：重跑与真机验收（额度恢复后）

1. 确认 C 行，并按需复核 G 行的面板修复。
2. 独立复核 I：审查改动，换新的运行编号重跑 L2、L3（`test/real-site-l2.test.ts`、`test/real-site-l3*.test.ts` 及其浏览器回放），并按 H2 的期望分类计算指标。
3. 在用户确认授权和请求预算后（见 `l1-qccqcc-hangzhou/budget-ledger.json`），按 [干净运行准备](PHASE4.7-L1-CLEAN-RUN-PREPARE.md) 做一次干净的 L1 真机运行：不刷新，只导航一次，归档所有参与捕获的脚本，测三处源码哈希。根据结果更新 registry 中的 L1 状态和报告。

## 首轮之后

| 顺序 | 用户能看到什么 | 分工与完成条件 |
| --- | --- | --- |
| 2 · 同一份还原视图（已完成，`2785bed`） | 静态化简和有证据的调用替换一起出现在右栏，操作顺序不会覆盖已有结果。 | A、B、C 的本地面板验收完成后，Codex 负责核心组合逻辑，Opus 接入面板并复核核心，DeepSeek 写同文本、遮蔽和冲突用例。所有位置先在不可变原文上验证并应用，再在派生源码上做可证明的静态变换。验证起步只需同时展示 `1 + 2 → 3` 和一处解码调用的正确返回值。原文行列持续指向原文，旧文本映射不能扩散到未观测的同文本调用。 |
| 3 · 在真实样本上验收（进行中，见 H、I、J） | 能说清每一处正确还原、拒绝或证据不足的原因。 | DeepSeek 整理固定样本和独立参考，Opus 定位产品缺口，Codex 重跑 L2 固定源码、L3 受控回放，并在约定的 L1 样本上做真机验收。正向样例要有正确替换，误替换为 0，原始源码 SHA-256 一致。发生替换时精确率 100%，有应拒绝样本时安全拒绝率 100%，分母为 0 记为不适用。[指标定义](PHASE4.7-REAL-SITE-PLAN.md) |
| 4 · 扩大 OB 变体覆盖 | 能读懂更多别名链、数组旋转、代理函数和常见平坦化控制流。 | 从阶段 3 实际漏掉的调用点选一种模式。Opus 实现，DeepSeek 提供可还原样例和相似反例，Codex 逐位置复核。变量命名区分有证据的含义与推测。 |

第二轮使用仓库已有的同文本位置和数组旋转用例作回归。在同文本用例中，实际执行的两处 `dec(1)` 应显示 `"beta"`，另外两处保留原调用。在数组旋转用例中，同参数先后返回不同值，预检候选应为 0。[同文本样例](../test/fixtures/real-ob-sites/l3-controlled-scenarios/s1-same-text-different-position/run-001/script.js) · [数组旋转样例](../test/fixtures/real-ob-sites/l3-controlled-scenarios/s2-array-rotation/run-001/script.js)
