# OB-Recover

面向 **Obfuscator.io（OB）/ jsjiami 类混淆** JavaScript 的静态 AST 还原工具，提供两种形态：

- **Chrome DevTools 扩展**：在真实页面里自动定位解码器、用断点在运行时捕获真实参数与返回值、验证后按 AST 节点精确替换，并给出原始/还原双栏对比与转换报告。
- **可复用的 Node 核心与 CLI**：纯静态的解析、解码、结构还原流水线，方便脚本化处理单个 JS 文件。

核心原则：**同样的调用文本出现在多个位置时，只替换经过验证的那个 AST 节点；宁可少替换，不可错替换。**

> 本项目仅用于学习研究和对已获授权的代码进行分析。

## 功能特性

- **解码器自动发现**：识别字符串数组、解码函数、别名与旋转/偏移等常见 OB 结构。
- **运行时捕获**：通过 `chrome.debugger` 在入口/return 断点读取真实参数与返回值，**不重新执行目标函数**。
- **结果验证**：`pending / verified / unstable / failed / insufficient` 五态；证据不足一律不进入替换。
- **AST 精确替换**：按唯一节点位置替换为字面量，带只读 dry-run 预检与拒绝原因统计。
- **结构还原变换**：字符串解码、代理函数内联、对象映射推断、成员访问静态化、常量折叠、十六进制数字还原、布尔还原、死代码/死解码器清理、控制流还原、标识符重命名。
- **DevTools 面板**：脚本列表、原始/还原双栏 diff、转换报告、捕获卡片、验证徽章、手动断点模式。
- **CLI**：无需浏览器即可对单个混淆文件跑完整静态流水线。

## 核心技术（自研）

下面这些都是本项目自己设计实现的通用规则，不针对某个网站写特例。共同的底线：**页面始终执行原始脚本**，插件只读页面状态（求值一律带 V8 的 `throwOnSideEffect`，读闭包只用 `Runtime.getProperties`），还原结果只出现在右栏；证明不了的调用保留原样并给出原因。

### 断点即解码

用户在 Sources 里给混淆脚本下普通断点，命中后插件自动分析暂停所在的函数，把能确认的解码值写到右栏对应位置，不用逐个悬停看值。值有三种来源，按可信度依次尝试：

1. **只读地读页面缓存**：解码函数把结果缓存在闭包里（如 `C = arguments; C[k] = x`）时，先静态证明缓存私有、写入的就是返回值、键是实参的单射、所有调用点的键覆盖全部实参，再经 `[[Scopes]]` 读出页面这次运行已经解码过的值，不执行页面任何代码。
2. **在暂停帧里求值**：在禁止副作用的前提下调用解码函数；V8 拒绝的（会写缓存、改写自身）交给沙箱，不当作失败。
3. **沙箱预解码**：见下文。沙箱值必须先与页面的值核对通过才采用。

### 调用点身份证明

每个调用点都要证明「只能指向这个解码函数」才会被替换：

- **别名链**：函数作用域内未被改写的 `var X = Y` 链（jsjiami / obfuscator.io 的业务调用几乎全经别名）。
- **自替换解码函数**：`function d(){ … return d = function(){…}, d(…) }` 第一次调用后换成内层函数，内外两层都认；调用全经局部别名、按名字数不到调用次数时，外层也列为候选。
- **包装函数**：obfuscator.io 4.x 的 `function sU(a,b,c,d){ return j(a - -0xb8, b) }`，可多层；逐层代入，算出解码函数实际收到的实参。
- **常量对象属性实参**：`d(o.k)`，其中 `o = { k: 0x2e4 }` 是只读常量对象（stringArrayCallsTransform），按属性值求值与核对。
- **绑定指纹探针**：断点处确认页面上这个名字指向的就是静态分析的那个函数（函数文本的长度与首尾）；页面改写了 `Function.prototype.toString`（伪装钩子的常见做法）时，改读函数的 `[[FunctionLocation]]`，按源码在那个位置的函数算指纹。

### 沙箱预解码

把字符串数组、解码函数和旋转数组的代码从脚本里**逐字**切出来（只在循环体开头插入计数保护，不重排格式，避开 self-defending 对 `toString()` 的格式检查），在隔离页面里算出全部调用点的值：

- 引用页面环境（`window`、`document`……）的代码一律不切；`Math.random` 一调用就抛错。
- 两个全新实例分别正序、倒序求值，同一调用两次结果不同说明解码函数有内部状态，全部作废。
- **信任来源**（任一满足且没有不一致）：与页面这次算出的值核对至少 3 个一致；或页面此刻的字符串数组与沙箱旋转后的数组摘要完全相同；或与页面缓存里已解码的值核对一致（缓存键只按形状推出时，缓存值只用来核对，不直接替换）。
- **解码函数在函数体里**（整段包在 `(function(){…})()` 里）：按位置找到所在函数体切出，外层变量与参数按外部引用拒绝。
- **页面输入沙箱**：字符串数组里夹着完整性校验（用脚本自身源码和 `window` 算出的值参与解码运算），整套切出必然失败时，只切解码函数本身，数组和那几个外层变量改用断点此刻从页面只读读出的值；这些值无法自证，只能靠页面值核对信任。

### 验证与预检

- 捕获结果分 `pending / verified / unstable / failed / insufficient` 五态；同参数多次观测一致，或单次观测满足全部静态条件才能进入替换。
- 解码函数读取的外部可变状态、辅助函数的副作用会拦截单次观测；**只在初始化时执行一次**的代码（只被自替换字符串数组函数第一次调用时调用的完整性校验）写的变量不算可变状态。
- 预检按 AST 节点位置逐个核对：调用文本相同但位置不同的调用分别判定，实参必须与记录一致。

### 还原视图

在只读的右栏生成可读代码：解码值替换、代理函数与对象映射内联（含 obfuscator.io transformObjectKeys 的 `W = {}` 加逐个赋值）、成员访问静态化、`\x`/`\u` 转义字符串写成明文、按代码结构与页面请求字段推测变量名、嵌套 `if` 按 Sources 的缩进分行；悬停右栏里选中的函数显示还原后的代码，对象一行一个键、键加粗。

### 动态脚本与反调试

- `eval` / `new Function` 执行的脚本（没有地址，DevTools 里是 `VM…`）：分析出解码函数时加进文件列表，断点停在里面时自动选中。
- 无限 `debugger`：本扩展的调试会话忽略匿名脚本，停在 `debugger` 语句上立刻恢复，短时间内大量出现时提示用户在 DevTools 里忽略匿名脚本；不对匿名脚本按哈希设静默断点（会让页面卡死）。

## 工作流程

用户的首要需求是**断点命中后自动解码**。用户已实测确认 M 行的效果。在 Sources 给选中的混淆 JS 下普通断点后，页面暂停时，插件会在右栏对应的调用位置显示能确认的值，例如 `_0x29ae5c(732, "APtb")` 解码为 `"Signature"`。左栏可对照原文，右栏可复制。[开发任务表「用户最初的要求」](docs/AI-WORKPLAN.md#用户最初的要求)

```text
目标脚本
   │
   ├─ Phase 1  字符串解码      detectDecoders → buildDecoderMappings → transformCalls
   ├─ Phase 2  结构还原        inlineProxyFunctions → inferObjectMappings → transformComputedToStatic
   ├─ Phase 3  运行时捕获      chrome.debugger 断点读取参数/返回值 → 验证 → 映射
   ├─ Phase 4  AST 自动替换    唯一节点定位 → dry-run → verified 替换 → 生成代码
   └─ Phase 5+ 语义/控制流还原（规划中）
```

扩展侧的捕获与验证完全复用 `src/core/` 的静态分析能力；`src/extension/debugger/capture-engine.ts` 通过注入的 `send` 与 `chrome.debugger` 解耦，便于用桩传输层做单元测试。

## 目录结构

```text
ob-recover/
├─ src/
│  ├─ core/                  # 解析、解码、验证、替换、生成（与浏览器无关）
│  │  ├─ parser.ts
│  │  ├─ decoder-discovery.ts
│  │  ├─ string-decoder.ts
│  │  ├─ mapping.ts
│  │  ├─ replacement-dryrun.ts
│  │  ├─ verified-replacer.ts
│  │  ├─ pipeline.ts
│  │  └─ transforms/         # 常量折叠、死代码、控制流、标识符重命名等
│  ├─ extension/             # MV3 DevTools 扩展
│  │  ├─ debugger/           # CDP 客户端、脚本收集、捕获引擎、手动捕获
│  │  ├─ devtools/           # DevTools 面板 UI
│  │  ├─ sandbox/            # 隔离沙箱页
│  │  └─ workers/            # 解码分析 Worker
│  └─ types/
├─ scripts/                  # CLI 与开发/验收脚本（真实浏览器 E2E、面板验收等）
├─ test/                     # vitest 单测、验收报告、真实 OB 样本与证据
├─ test-pages/               # 受控测试页面
├─ docs/                     # 各阶段设计、交接与验收文档
├─ dist/                     # 已构建扩展（可直接加载）
├─ vite.config.ts
└─ package.json
```

## 快速开始

### 环境

- Node.js 18+（开发时使用 Node 22/24）
- Chrome / Edge（Chromium 内核，支持 MV3 与 DevTools 扩展）

### 构建

```bash
npm install
npm run build      # 输出到 dist/
```

开发时可使用 `npm run dev` 监听构建。

### 加载扩展

1. 打开 `chrome://extensions`（Edge 为 `edge://extensions`），开启「开发者模式」。
2. 选择「加载已解压的扩展程序」，指向本仓库的 `dist/` 目录。
3. 打开目标页面，按 F12 打开 DevTools，切换到 **OB-Recover** 面板。
4. 选择脚本 → 发现解码器 → 开始捕获（命中断点时 DevTools 可能自动跳到 Sources，手动切回即可）→ 查看验证结果 → dry-run → 应用替换。

`dist/` 已随仓库提供，仅使用扩展时不必重新构建。

### CLI

```bash
npx tsx scripts/cli.ts <input.js> [output.js]
```

不指定输出路径时默认写出 `<input>.recovered.js`，并在终端打印解码器、映射数量、替换统计与前 20 条转换明细。

## 测试

```bash
npx vitest run
```

测试覆盖解析/解码/映射/替换安全、捕获引擎（桩 CDP 传输层）、面板逻辑与真实样本回放。`test/acceptance/` 下保留了各阶段的验收报告与证据（部分为真实浏览器运行产生）。

## 文档

| 文档 | 内容 |
| --- | --- |
| `docs/PHASE4-HANDOFF.md` | Phase 1–4 架构、状态与已知限制的完整交接 |
| `docs/PHASE4.6-P0-REVIEW.md` | P0 缺陷审查 |
| `docs/PHASE4.6.1-STABILITY-REPORT.md` | 运行时安全与稳定性修复报告 |
| `docs/MANUAL-MODE-QUICK-TEST.md` | 手动断点模式快速测试 |
| `docs/MANUAL-MODE-VERIFICATION.md` | 手动断点模式验证记录 |
| `docs/PHASE4.7-REAL-SITE-PLAN.md` | 真实网站验收计划与指标定义 |
| `docs/PHASE4.7-L1-QCCQCC-REPORT.md` | 真实站点 L1 验收报告 |
| `docs/PHASE4.7-*.md` | L1 排查、面板性能、离线连接等专题记录 |

## 当前进度与已知限制

- Phase 1–4 已完成；「断点即解码」是当前的主流程，开发记录与每一轮的验证命令见 [`docs/AI-WORKPLAN.md`](docs/AI-WORKPLAN.md)。
- 已在多个真实网站上按用户流程（真实 Chrome + 扩展 + DevTools，在 Sources 下断点）端到端验证：包括 obfuscator.io 4.x 包装函数、`eval` 执行的签名库、带完整性校验的反自动化脚本等形态，断点命中后自动应用的替换全部通过预检（0 拒绝）。真实网站的第三方脚本与线上运行记录不随仓库提供。
- 已知限制：遇到验证码页面不做绕过；右栏还保留完整性校验参与的算式（如 `-535 + zu`），没有折成常量；纯内置函数白名单为人工列定；`tsc` 在 `src/` 下仍有历史类型错误。
- 变量语义恢复、控制流还原已有部分实现（变量按页面请求字段命名、分支走向标注），仍在迭代。

## 免责声明

本项目仅用于学习、研究与安全分析。请仅在你拥有或已获得明确授权的代码与网站环境中使用；使用者需自行承担因不当使用产生的全部责任。
