<div align="center">

<img src="screenshot.png" alt="生成采集器界面" width="780">

# 生成采集器

**把 OB-Recover 导出的瑞数 / 加速乐「一轮挑战」导出件，一键生成可直接翻页取数的 Python 采集项目**

![Python](https://img.shields.io/badge/Python-3.13-3776AB?logo=python&logoColor=white)
![Platform](https://img.shields.io/badge/Platform-Windows%20x64-0078D4)
![UI](https://img.shields.io/badge/UI-Tkinter-8bceff)
![Rules](https://img.shields.io/badge/规则-通用·无站点硬编码-2ea44f)

[Windows 可执行版](#windows-可执行版) · [源码运行](#源码运行) · [使用流程](#使用流程) · [支持能力](#支持能力) · [已知限制](#已知限制)

</div>

---

## 数据核对与派生文件重建（命令行）

`collector_data/parsers` 负责格式分派，`schema.py` 约定结果结构，`validation.py` 处理一致性检查，`storage.py` 限制文件读取，`preview.py` 组织核对数据。命令行在仓库根目录运行：

```powershell
python -m collector_data tests/fixtures/local/results.json
python -m collector_data --directory "项目目录/响应数据"
```

退出码：0 表示核对完成且没有错误，1 表示主结果有一致性错误或目录中的派生文件不一致、无法核对，2 表示无法读取主输入。单个输入文件上限 8 MiB。

### 从已有结果单独重建文件

已有完整 `result.json` 时，可单独重建派生文件（在仓库根目录运行，最后一个参数为结果目录）：

```powershell
python -m collector_data --rebuild csv "项目目录/响应数据"
python -m collector_data --rebuild jsonl --rebuild sqlite --keep-html "项目目录/响应数据"
```

- 按 `result.json` 内已保存的全部记录及其顺序重建，包括重复行。主结果可以是数组，或带顶层 `rows` 数组的对象。进度未完成时，只能恢复已经保存的部分。空列表、损坏的主结果和无法确定的记录结构不会触发覆盖。
- 只替换选中的 `result.jsonl`、`result.csv` 或 `result.db`，保留主结果和未选格式。每个文件分别提交；若替换失败，保留旧文件，其他格式可继续保存。
- 「清洗 HTML」默认开启，作用于 CSV 单元格和 SQLite 的检索列；JSONL 与 SQLite `data` 列保留原始记录。

重建命令退出码：`0` 全部选定格式已保存，`1` 至少一种格式未保存，`2` 输入或选项无效。仅核对时沿用 `--directory`。本地重建不需要运行原项目。

新生成项目与本地重建共用 `collector_data/writers/` 下的写入模块；CSV 的列展开和 HTML 清洗也与核对共用。主结果先提交，随后按格式更新。仅 CSV 增加新列时只重建 CSV。自检对已保存的结构化结果采用同一套条数、重复和字段检查规则；有重复会提示，有效空列表、解析错误、保存失败分别说明原因。

### 只读检查旧项目配置（源码版）

在仓库根目录运行，参数是现有 `config.json` 文件：

```powershell
python -m collector_data --check-config "项目目录/运行代码/config.json"
```

输出版本、页码范围、每页条数、输出格式和 HTML 清洗选项，不展示配置原文。返回 0 表示结构检查通过，2 表示文件或配置无效。检查只读，不执行项目目录中的代码。无版本号的文件按版本 1 读取，检查时不升级。

`collector_data/settings.py` 管理配置和本地输出默认值；`collector_data/html_engine/` 分别处理文档节点、记录、页码信息和列表推断；`collector_data/writers/store.py` 隔离输出任务的表头和待重建格式。`html_list.py` 保留旧的导入入口。

### 旧项目配置保护（源码版）

`project_files.py` 在改写运行文件前检查 `config.json`。无版本号或 `schemaVersion: 1` 视作旧格式，读取时不改文件，下次成功保存时标为版本 2。版本未知、JSON 破损、键重复、页码范围或输出格式无效时停止写入。报错不会打印配置原文。

重新生成时，运行目录内的配置和三个运行文件逐个原子替换。写入异常时，尽量按原始字节恢复已替换的文件；检测到被其他程序改写时保留对方的修改并提示。此保护不覆盖进程被强制结束、断电或多个文件的跨进程事务。

## 它做什么

读 **OB-Recover** 浏览器扩展导出的「一轮挑战」（瑞数或加速乐；`round.json`、`round.secret.json` 里的 `observedSamples`，reproContract 4 / 5），生成一套可以直接翻页取数的 Python 项目。

1. **分析导出件**：识别目标接口（`clickedRequest`）、请求 Content-Type、请求体模板（含嵌套 JSON 字符串字段；GET 接口取地址参数 `query`）、分页/搜索字段路径（`start` 偏移量 / `pageIndex` 0 起 / `currPage` / `pageSize` / `key_search` …）、嵌套 JSON 字段。
   - 请求体模板里没有分页字段时，从导出件 HTML 的 `<form>` 里找翻页表单（字段名按最后一段认，带点号的如 `pageModel.pageNum` 也认）：自动记下翻页接口、翻页字段和整套表单字段（`PAGING.action` / `PAGING.viaForm` / `PAGING.formFields`）。
   - 分页字段兜底：名字含 `page` 的数字字段（如 `fooPageCur`）也能认出来；`index` / `idx` 在无其它线索时按页码处理。
2. **生成采集项目**：

   ```
   运行代码/common.py        现场过挑战（瑞数 412/200 或加速乐 521）→ iv8 铸 cookie → 200 → 载入第 2 段脚本 →
                             在 iv8 里发 XHR，拿到被页面脚本加上瑞数参数的请求
   运行代码/翻页获取数据.py   翻页取数：JSON 响应 → 响应数据/result.json；
                             非 JSON（HTML/文本）响应 → page-N.html / page-N.txt；二进制 → page-N.bin
   运行代码/config.json       结构化配置（起始/结束页、分页、请求体、签名、输出格式、去重、超时代理等，改配置不用改代码）
   运行代码/一键运行.cmd      双击跑（用生成时的那个 Python，找不到再试 py -3.13 / python；exe 版生成的直接调用 exe）
   运行代码/登录凭据.json     导出件里带的 Authorization 等请求头值；分享项目前删掉它
   运行代码/导出分析.json     插件带出的签名、解密函数（导出件里有且核对通过才生成）
   源码文件/                  从导出件复制过来的 412.html / 200.html / 脚本
   响应数据/                  result.json / result.jsonl / result.csv / result.db（及 page-N.html/.txt/.bin）
   ```

3. **界面里直接跑**：不用另开命令行窗口；运行日志显示在「操作日志」。
4. **预判 + 生成后自检**：扫描和点「生成采集代码」时，先按导出件离线预判并写入操作日志（是否瑞数 XHR 加密信封、请求模板字段、分页字段和每页条数、验证码接口、页面签名、是否有样例、登录态请求头是否缺失等）；自检从配置的起始页开始、最多核对两页，并比较每页实际保存记录，检查重复页、总数变化和启用格式的落盘结果；运行时可识别的静态 HTML 翻页也会检查实际翻页。只有没有结构化主结果的旧式 HTML/文本项目才使用原始页面兜底，报告会注明未核验条数。失败时会把生成的 `BODY_KIND` 在 json / form / multipart 之间换着试，成功就保留改动；接口明确返回 400/401/404… 或页面没有保护脚本时直接判定失败，不再无意义重试。
5. **自测命令行**（可选）：`python 生成采集器.py --gen <导出目录> <输出目录>`、`python 生成采集器.py --run <生成的项目目录>`。

**加速乐支持**：导出件里有 `X-Via-JSL` 响应头、`__jsluid_*` / `__jsl_clearance_*` Cookie、`521` 状态，或 `challengeKind: "jiasule"` 就按加速乐处理；同时有 `r='m'` / `$_ts` / `challengeJs` 就是「加速乐外层 + 瑞数内层」。加速乐 521 的 JS 挑战由生成的 `common.py` 现场用 iv8 过（最多 6 轮，含 `go(...)` 延时写 cookie），不需要导出挑战脚本；纯加速乐站点过完挑战后直接请求接口（`ctx=None`），双层站过完外层再走瑞数。

## 界面说明

- 浅天蓝浅色主题，右上角可一键切换**深色模式**；按系统 DPI 自动选择 100%~250% 图标，适配 150% 缩放。
- **项目设置**：导出目录、输出目录（留空时与导出目录相同）、起始页、结束页（默认最大页数，可留空）。
- **操作日志**：实时显示扫描、自检、采集进度和汇总，保留最近约 3000 行。蓝色突出关键数字，绿色表示成功，橙色表示提醒，红色表示错误。
- **只看重点**（源码版）：收起文件清单和技术细节，将常规分页进度合并为一行，保留提醒、错误和结果路径。点击 **显示全部** 可恢复详情。
- **自检文件清理**（源码版）：自检结束、取消、超时或子进程崩溃后，由主进程清理临时输出和日志。整个程序异常退出时，下次启动会补清理有任务标记且已不再使用的工作区。正式的「响应数据」保留。
- 分析导出件、生成项目和自检都在**子进程/后台线程**执行，窗口保持可响应；生成中「停止采集」会变成 **「取消自检」**，点击后按钮显示「取消中…」并保持禁用，等子进程真正退出才恢复操作。
- 自检通过后 **运行采集** 才可点击；运行前会按界面里的起始页/结束页同步到 `config.json` 和脚本；运行中可点 **停止采集**，已完成的页都会保留。
- 目录查找、分析导出件、生成项目和自检都在后台线程/子进程执行；生成过程中切换导出/输出目录会取消旧任务；关闭窗口会同步终止正在跑的生成/自检子进程。
- 任务正常结束或手动停止后，日志里保存路径右侧会出现 **「打开」** 按钮：只打开本次新写入的结果，优先 `result.json`，其次最后保存的 `page-N.html` / `.txt` / `.bin`。

## Windows 可执行版

[`collector-generator-windows-x64.zip`](https://github.com/wenx-love/js-reverse-devtools/releases/download/generator-v2.1/collector-generator-windows-x64.zip)（约 250 MB）解压后得到 `生成采集器.exe` 整个目录，**不用装 Python**，64 位 Windows 直接双击运行（里面已带 Python 3.13、tkinter、iv8、requests、ddddocr/onnxruntime、RapidOCR）。

> 可执行版作为附件发布在 [Releases](https://github.com/wenx-love/js-reverse-devtools/releases)，仓库里不放 zip。

## 源码运行

**环境**

- **64 位 Windows** + **Python 3.13**（iv8 的原生扩展是 `cp313-win_amd64`）
- `pip install iv8==0.1.4 requests ddddocr rapidocr_onnxruntime`（ddddocr + RapidOCR 用于图形验证码多算法识别）
- tkinter（Python 自带）

> `iv8` 约 160 MB，是运行瑞数挑战脚本用的浏览器级 V8 环境。

**启动**：`python 生成采集器.py`，或者双击 `启动生成器.cmd`。

## 使用流程

1. 用 OB-Recover 扩展打开目标瑞数站。**导出前在面板里点开你要采集的那条接口请求**（它会被记进 `clickedRequest`）。
2. 点「导出这一轮」，选一个目录保存。
3. 启动本工具：`python 生成采集器.py`，或者双击 `启动生成器.cmd`。
4. 选导出目录 → 扫描 → **生成采集代码** → **运行采集**（界面填起始页；自检发现的最大页数可作为结束页建议；结束页也可以手动改小或改大，填写范围仅代表该范围已抓取，不代表全站已完整）。生成和自检信息只显示在操作日志里（不弹窗）；自检通过后 **运行采集** 按钮才可点击，自检不通过时按钮保持禁用。
5. 运行中可点击 **停止采集**。等日志显示「采集已停止」后，可在同一窗口重新运行。停止只丢掉正在请求的当前页：JSON 每抓到一页就会更新一次 `result.json`，HTML/文本每页抓到就写入 `page-N` 文件，所以已完成页的数据都会保留。
6. 结果在 `响应数据/`：
   - 可解析的 JSON 接口或可解析的 HTML 列表页：主进度 `result.json` 每页原子更新（中途停止保留已完成页）；派生输出按 `config.json` 的 `outputFormats` 生成：`result.jsonl`、`result.csv`（扁平化+清洗标签）、`result.db`（SQLite）
   - 普通 HTML / 纯文本响应：保存 `page-<页码>.html` / `.txt`，不写 `result.json`；二进制响应保存 `page-<页码>.bin`
   - 自检使用独立临时目录，不会读写或删除正式 `响应数据/` 里的任何文件

## 支持能力

| 能力 | 说明 |
| --- | --- |
| 瑞数 / 加速乐挑战 | 现场过 412/202/200 或 521，iv8 铸 cookie、载入第 2 段脚本并发 XHR；支持「加速乐外层 + 瑞数内层」双层 |
| 请求模板推导 | JSON / form / multipart / GraphQL（`variables` 内分页）/ JSON-RPC（`params` 内分页）；嵌套 JSON 字符串字段；GET `query`；页面 JS 里的 `JSON.stringify({...})`；隐藏 `input` / `<form>` 默认值 |
| 分页识别 | `page` / `pageIndex` / `pageNum` / `currPage` / `currentPage` / `pageNumber` / `start` / `offset` / `index` / `size` / `pageSize` / `limit` …；0 起与偏移量区分；名字含 `page` 的数字字段兜底；游标翻页 |
| 表单翻页 | 搜索表单 + 独立翻页接口：第 1 页按浏览器提交 `<form>` 跳转，结果页载入 iv8 上下文后第 2 页起用 XHR 翻页（自动从结果页表单猜搜索词） |
| 瑞数 XHR 加密信封 | 请求体/响应体被加密成 `随机字段=0...` 时走 iv8 XHR 往返，请求用加密正文，响应注回 XHR 解密回明文 |
| 签名引擎 | 接口要 `sign` / `timestamp` 时：`config.json` 的 `sign.algo` 可选内置模板（`md5_time_path` / `sha1_md5_time_path` / `md5_params_secret` / `hmac_sha256_params`），`sign.js` 可贴自定义 JS 函数（在 iv8 页面上下文执行），留空则沿用页面 `getSign` + `jsonMD5ToStr`。导出件里没有这两个函数时算不出签名，只能重放导出时的旧值，预判会提醒 |
| 图形验证码 | 自动识别 `getVerify` / `checkVerify` 流程：取图 → ddddocr 三模型 + RapidOCR + 多种预处理加权投票 → iv8 POST 校验 → 重写 Cookie → 重发 |
| HTML 列表页 | 导出/运行时自动推断通用列表结构（`HTML_SPEC`，支持标题非 `<a>`、纯文本标题、无 class 表格/列表行，跳过表头和导航）；无 charset 自动按 meta/UTF-8/GBK 解码；每页照存 `page-N.html` 同时解析写入 `result.json`（按 url+title 或标题+日期/摘要去重）；总数识别排除页码/总页数字段，页面可见「共 N 条」优先于弱语义隐藏 input；静态 HTML 分页按页面上的「首页 / 下一页」链接翻页（从首页开始，避免只抓到中间页；认不出首页时用分页条里的页码 1 或「上一页」往回找第 1 页，起始页按站点页码算，实在找不到第 1 页时结果标为未完成；分页标记写在父级 span 上也认；链接地址可来自 `href`、`tagname` 或 `onclick` 参数；总页数可从 1..N 页码、`totalpage` 属性或「当前页 / 总页数」识别并显示最大页数、供自检回填结束页） |
| 登录态请求头 | 读 `round.secret.json` 的 `clickedRequestHeaders`，写入 `运行代码/登录凭据.json`（不写进代码）；旧导出可手填 |
| 输出格式 | `result.json` 始终写（断点续采依据）；`outputFormats` 控制 `jsonl` / `csv`（扁平化字段 + 清洗 HTML 标签）/ `sqlite`（`result.db` records 表，含 title/url/date/data 列），关闭的格式会清理旧派生文件；支持 `dedupeKey` 跨页去重；派生写入失败会报告并返回非零退出码 |
| 断点续采 / 运维 | `configHash` 指纹覆盖实际生效请求体/分页/默认值/去重/搜索词（旧结果缺指纹或起始页不同不续采）；游标任务保存 `nextCursor`；每页/汇总输出耗时与预计剩余；`config.json` 可配 `pageDelay`、`requestTimeout`、`proxy`（留空直连、忽略环境代理）等；配置非法时整份拒绝使用默认值 |
| WAF 频率风控 | 403/429 等待重试（8/16/30s）并自适应上调翻页间隔（0.5 → 5s）；网络抖动 / SSL 错误自动重试 |
| 增量保存 | 每抓完一页原子更新 `result.json`（及 CSV/SQLite）；中途停止不丢已完成页 |
| 通用规则 | 没有内置任何站点特例（`KNOWN_SITES` 为空）；遇到新站问题只加通用规则 |

### 细分说明

- **加速乐**：导出件里有 `X-Via-JSL` 响应头、`__jsluid_*` / `__jsl_clearance_*` Cookie、`521` 状态，或 `challengeKind: "jiasule"` 就按加速乐处理。当前 OB-Recover 插件的「导出这一轮」只在瑞数页面显示，纯加速乐站的导出需要插件侧另补，不在本仓库；但生成器侧已能识别并现场过 521。
- **表单翻页（`PAGING.viaForm`）**：请求体模板里没有分页字段时，从导出件 HTML 的 `<form>` 里找翻页表单，字段名按最后一段认（带点号如 `pageModel.pageNum` 也认）。生成的项目第 1 页按浏览器提交 `<form>` 的方式做页面跳转 POST，拿到结果页后把结果页（含保护脚本）载入新的 iv8 上下文，后续翻页在结果页上下文里用 iv8 发 XHR（相对地址），由该页保护脚本给请求加瑞数参数。
- **没有样例时**（接口返回 HTML，或导出时停在首页）：请求体模板依次从页面隐藏 `input` 里的 JSON（如 `preSearchParamModelJson` → `searchParamModel`）、页面 `<form>` 的字段里找；完全没有可认的接口时用页面里的 POST 表单当接口；导出时的页面地址本身是 POST 接口时，挑战/加载页面改用站点根。
- **表单加密接口**：导出样例的请求体是 `chipherData=...&chipherKey=...`（或 `cipherData/cipherKey`）这类密文字段时，预判只读本地文件并提示；**生成时**（仅遇到加密表单时联网）从导出元数据记录的页面脚本地址取业务模块脚本与 SM2/SM4/加解密脚本，从业务脚本的 `parameter`/`data` 对象还原明文请求模板，从公共 ajax 封装的默认数据对象补全 `responseFormat/channel/version` 等字段，识别页面加密/解密包装函数与 SM2 公钥，写入生成项目 `common.py` 的 `FORM_CIPHER`。采集时在 iv8 里用页面自己的 `encryptData` 加密请求体、用本次随机 SM4 密钥的 `decryptData` 解密响应；页面函数不可用时退回内置 SM4/SM2。找不到加解密脚本配置时停止生成并提示；旧版含 `_CIPHER_STATE`/`_CompatSSLAdapter` 的项目需用新生成器重新生成。
- **瑞数 XHR 加密请求体 / 响应体**：部分站点的保护脚本会把请求体、响应体加密成 `随机字段=0...` 信封串（如 `1xMnGSpN=0...`），不是 JSON。生成器会从页面 JS 里的 `data: JSON.stringify({...})` 反推请求体结构（默认值取页面隐藏 input），并让生成的采集器走 iv8 XHR 往返。页面 JS 里找不到请求结构时仍需手改 `BODY_TEMPLATE`。
- **请求体签名（sign/timestamp）**：请求体里有 `sign`/`signature`（常带 `timestamp`）字段时，生成器会在页面 JS 里找返回这些字段的签名函数（如 `getKeyVal(data)`），写入 `config.json` 的 `sign.js` 和 `common.py` 的 `SIGN_BODY_FIELDS`；每页先去掉模板里的旧签名，再调用页面函数按当前页参数重新计算并写回 JSON body（`timestamp` 保持整数类型），其余返回值作为请求头。预判会显示识别到的签名字段和页面函数名。
- **准备会话时附带脚本超时**：第二段页面里除保护脚本（`r='m'`，照常重试）外的第三方统计/挂起脚本只给短超时且不重试，避免某个外部 JS 卡住整轮准备几十秒。
- **XML 记录集（TRS jpage `dataproxy.jsp`）**：没有 `observedSamples` 时，请求体从页面 JS 的对象字面量（如 `var param_77162 = {col:1,appid:'1',...}`，键覆盖点击请求的 `bodyNames`）还原，避免误用页面里无关搜索表单的字段；响应是 `<datastore><totalrecord>…<totalpage>…<record><![CDATA[<li>…HTML…</li>]]></record>` 时，从页面内联 `<script type="text/xml">` 初始 dataStore 推断 `HTML_SPEC`，原始响应存 `page-N.xml` 并解析记录写入 `result.json`；翻页从本地 JS 识别 URL query 参数（`startrecord/endrecord/perpage`），读取内联 `.jpage({perPage, groupSize, totalRecord, proxyUrl})`，按 `groupSize` 取一组记录后按当前页在组内切片，`<totalrecord>/<totalpage>` 作为总数/最大页数。
- **瑞数加密 GET query / 图片型 JSON（学信网保送生名单）**：抓包里 GET 只剩瑞数动态参数时，从页面脚本（`api.syncAjax(... params:{...})` / `$.ajax({data:{...}})`）反推原始参数，值取 Vue `data()` 的 return 对象、JS 变量或隐藏 input（如 `prizeId` / `ssdm` / `start`）；模板缺 `pageSize` 时从响应 `size` / `startOfNextPage` 推断每页条数。响应没有对象行、只有 `imageUrl` + 字符串 ID 数组时生成 `IMAGE_SPEC`：每页图片下载到 `响应数据/images/page-N.<扩展名>`，`result.json` 每条 ID 一行（`id` / `page` / `imageUrl` / `imageFile`）；`totalPage` 优先于 `pageCount`，支持 `nextPageAvailable` 停页。
- **图形验证码（可选自动识别）**：导出页面的脚本里能认出验证码接口（如 `verify/getVerify` + `verify/checkVerify` + `verifyInput`）时，生成的 `翻页获取数据.py` 会写 `CAPTCHA = {...}`；接口返回验证码/请刷新重试类错误（10001/40001 等）时自动取图 → 多算法识别投票 → POST 校验 → 重写页面脚本会写的 Cookie → 重发请求。识别算法：ddddocr 默认/old/beta 三个模型，灰度放大 / 最大对比通道 / Otsu 二值三种图像预处理，再加 RapidOCR 第二引擎；各结果按置信度加权投票（日志会打印 `验证码候选：...`），失败换新图重试（默认 4 次，可在 `CAPTCHA["tries"]` 里改）；认不出接口时 `CAPTCHA = {}` 不影响原流程。
- **服务端渲染的 HTML 列表页（没有 JSON 接口）**：如果数据请求就是页面文档本身（`GET 页面地址`，响应 `text/html`，没有业务 XHR），没有 `clickedRequest` 时生成器会从 `observedRequests` 里按「同站 + Document + 路径与页面一致 + 带分页参数（`pageNum`/`pageNo`/`page`/`start` 等）」自动认出接口，分页参数从页面地址的 query 取；随后从导出的第 1 页 HTML 自动推断通用列表结构（重复的记录容器 + 标题链接/日期/摘要/来源/栏目标签，不含站点专用规则），生成 `HTML_SPEC`。采集时每页仍保存 `page-N.html`，同时按 `HTML_SPEC` 解析每条记录（`title`、`url`、`date`、`source`、`category`、`summary`）写入 `result.json`（按 url+title 跨页去重），并从页面隐藏 input 或「相关结果 N 个 / 共 N 条」等文字里取总条数算最大页数。静态 HTML 分页（翻页链接在 HTML 里，如 `gcl.htm` / `4.htm` / `3.htm` 或 `class="Next"` / `rel="next"`）会按页面上的「首页」从第一页开始，再沿「下一页」链接逐页直接 GET，直到没有下一页链接；不会反复请求同一地址。断点续采时 `result.json` 会保存 `nextPageUrl`/`pageUrl`，直接从上一页的下一页链接继续（旧结果缺字段时也会从保存的 `page-N.html` 里找下一页链接），不会又从第 1 页重抓导致连续重复而停止。认不出列表结构或站点返回的不是列表页时，维持原行为：只存 `page-N.html` / `page-N.txt`，不写 `result.json`。
- **导出件带的分析结果（版本 5）**：同一接口有两条样例时，用两次请求里唯一在变的那个数字确认页码字段和起始值，两次都不一样的请求头在预判里点名。导出件带 `analysis`（插件面板里核对过的签名、解密函数）时，生成器先用它自带的对照在 iv8 里跑一遍，全部一致才写进 `运行代码/导出分析.json`：签名每页现算、不再重放旧值；响应先解密再解析。`config.json` 里手配了 `sign` 时以手配的为准。插件侧要点过签名字段（解密要点开过响应）才会带出，格式约定见 `docs/插件对接需求.md`。
- **接口要登录态/鉴权头**：插件会在 `round.secret.json` 里写 `clickedRequestHeaders`（点开请求的实际请求头值，如 `Authorization`、`EncryptAesKey`、`language`；不含 Cookie）；生成器读出来写进项目的 `运行代码/登录凭据.json`，采集时带上，`common.py`、脚本和 `config.json` 里不落值。手填的头放 `config.json` 的 `extraHeaders` / `extraCookies`，同名时盖过凭据文件，重新生成后保留。旧版生成器写在 `config.json` 里的值，重新生成时会挪进凭据文件。旧导出没有这个字段时，预判会提示「接口请求头里有登录/鉴权字段但导出件没有值」，可手填凭据文件；token 过期需重新导出或更新。分享项目前删掉 `登录凭据.json`，也别带上导出件的 `round.secret.json`。
- **结束页 / 最大页数**：界面结束页默认留空，生成时由第 1 页返回的 `totalCount / 每页条数` 自动算出最大页数并填入（如 5），用户可手动改小/改大；填的超过最大页数会提醒，采集时到最大页数或空页自动停止。生成的 `翻页获取数据.py` 里 `END_PAGE = 0` 表示自动抓完所有页（另有 `MAX_PAGES = 200` 安全上限），`result.json` 的 `endPage` 写实际最后一页。
- **翻页频率 / WAF 拦截**：翻页太快会被部分 WAF 按频率风控返回 403 HTML（不是接口业务错误）。生成的采集器默认每页间隔 `PAGE_DELAY = 0.5` 秒（另有 0~0.5s 随机抖动）；遇到 WAF 403/429 时按 `WAF_RETRY_WAITS = (8, 16, 30)` 等待重试，并自动把翻页间隔按 `PAGE_DELAY_STEPS = (0.5, 1.0, 2.0, 4.0, 5.0)` 逐级上调（上限 `PAGE_DELAY_MAX = 5.0` 秒）测试，重试成功后后续页面沿用新的间隔；可在 `翻页获取数据.py` 顶部调整。

## 已知限制

- **需要 `observedSamples`**（`reproContract` 4 及以上的导出）。老导出（reproContract 3 及以前）没有请求体/响应样例，无法自动推模板。
- **GET 接口**要样例里有 `query`（地址参数的原文）；query 被瑞数加密成动态参数时，会从页面脚本的参数对象（如 Vue `data()` + `syncAjax params`）尝试还原，还原不了的只拿得到参数名，用新版扩展重新导出一次或手改 `BODY_TEMPLATE`。
- 要采集的接口由导出时的 `clickedRequest` 决定；没点开接口时只能从 `observedRequests` 猜。
- 瑞数参数依赖页面脚本改写 XHR；iv8 **会跳过 `type=module` 脚本**，只靠 module 签名或页面逻辑的站可能跑不通。
- 分页字段靠样例里的名字推断；认不出时优先改生成项目的 `运行代码/config.json`（`paging`、`bodyTemplate`、`startPage`、`endPage`、`outputFormats`、`sign` 等；脚本里的同名常量仍兼容），也可直接改 `翻页获取数据.py` / `common.py`。
- **iv8 对某些页面脚本会原生崩溃**（已遇到：jQuery 触发 `NodeList::CreateFromNativeCollection - collection is null`，进程以 `0xC0000005` 退出，Python 捕获不到）。加载第 2 段脚本时会跳过常见大 UI 库（jquery / vue / element-ui / polyfill / react / angular / lodash / moment / echarts …）；除了 URL 名字，还会按脚本内容签名识别（例如站点把 jQuery 2.2.3 改名成 `j.min.js`，内容里有 `jQuery requires a window` 也会跳过）；别的脚本仍可能触发。
- **条数与分页核对**：`completed` 表示任务进度；`runStatus` 区分 `in_progress`（进行中）、`incomplete`（未完成）、`range_complete`（指定范围完成）和 `source_end`（从首页到末页）。`countCheck` 单独比较保存行数与声明总数：`pending`、`unknown`、`equal`、`different`。`pageCounts` 记录每页实际写入的行数；未开启去重时可包含重复行。`pageWarnings` 区分部分重叠、整页无新增、总数变化及被过滤记录。部分重叠只提醒；自检发现整页重复会报错，正式任务有后续页依据时仍可继续保留后面的新记录。条数相等不保证逐条完整。
- **HTTPS**：始终严格校验服务端证书和主机名。部分旧服务器未实现 RFC 5746 安全重协商，OpenSSL 3 初始握手会报 `UNSAFE_LEGACY_RENEGOTIATION_DISABLED`；生成的 `common.py` 会挂一个兼容适配器，仅打开 `OP_LEGACY_SERVER_CONNECT` 允许这类初始连接（与浏览器/curl 行为一致，不关闭证书校验）。证书验证失败仍会立即停止自检，不自动重试或降低安全级别。
- **业务签名**：若接口要页面自己算的 `sign`/`timestamp` 头，默认自动调用页面里的 `getSign` + `jsonMD5ToStr`；其他常见算法可在 `config.json` 的 `sign` 段配置 `algo` / `secret` / `header` / `timeHeader` / `pathHeader`，或用 `js` 填一段在页面上下文执行的 JS 函数（参数 `url, path, params, time, secret`，返回 headers 对象）。更复杂的签名（AES/RSA/瑞数外层参数）仍需按导出 JS 调整。
- **加速乐**：纯加速乐项目过完挑战直接请求接口（`ctx=None`），页面 JS 签名（`SIGN_MODE`）和瑞数 XHR 加密不适用；导出件要带接口样例才能自动认模板和分页。
- **分页/总数增强（2026-12-20）**：JSON 响应除了 totalCount 还支持 `totalPages/pageCount` 和 `hasNext/hasMore/isLast` 判断停止；同一轮里后一页的总数和第 1 页不一致会打提醒并仍按第 1 页计算（防认错字段）；请求模板里有 `nextCursor/scrollId/pageToken/searchAfter/cursor` 等字符串字段且没有页码字段时按游标翻页（把响应里的下一页游标填回该字段，没游标或 hasNext=false 停）。生成的 `翻页获取数据.py` 顶部可手填 `TOTAL_PATH`、`TOTAL_PAGES_PATH`、`PAGE_FIELD`、`PAGE_ZERO_BASED` 覆盖自动识别。
- **断点续采 / 数据完整性**：`RESUME = True`（默认）时，只有 `result.json` 带匹配的 `configHash`、`startPage` 一致、数据类型一致、且（游标模式下）保存了有效 `nextCursor` 才续采；旧结果缺指纹或配置/页码不一致会提示并从头抓。每次提交先原子写主结果，并保存页码、每页新增行数、已观察总页数和数据质量提示；可验证截短断点时保留原件备份后再续采，结构损坏或缺游标时保留原文件。首轮/续采/出现新列时全量重建 JSONL/CSV/SQLite，之后增量追加新行，失败格式保留旧文件并报告。非法范围、无效空首页和无可恢复断点不覆盖旧结果；`MAX_PAGES` 缺失或为 0 按 200 页安全上限，非结构化响应自动模式无翻页依据时只抓 1 页。
- **自检隔离与子进程**：界面点「生成采集代码」后，自检通过 `--selftest` 在独立子进程和临时输出目录中运行，不写/不删正式 `响应数据/`；结构化结果同时核对逐页新增数据和已启用格式。无主结果的原始页兜底会明确标记“未核验记录条数”。生成/自检的日志按位置增量 UTF-8 解码实时显示。取消时保持「取消中…」和按钮禁用，后台线程/子进程真正退出后才解锁；超时或关窗会终止活动子进程。
- **配置与界面同步**：`config.json` 先完整校验再一次性应用（任一字段非法整份回退默认并打印原因）；重新生成会保留已有运行参数（startPage/endPage/resume/dedupeKey/输出格式/签名/延迟等），结构模板和分页按新导出更新；界面改完起始/结束页点运行前会同步到 `config.json` 和脚本，写入失败会提示并禁用/阻止运行。
- 挑战轮约 **6 分钟**过期；生成的采集器每次运行都会现场重新拿一轮（瑞数 412/202 或加速乐 521 → cookie → 200）。
- 没有内置任何站点特例（`KNOWN_SITES` 为空）。

## 目录

```
生成采集器.py            主程序（界面 + 分析 + 生成 + 自检子进程入口）
templates.py             代码模板（COMMON_T / COLLECT_T / RUN_CMD_T / RUN_CMD_EXE_T）
html_list.py             通用 HTML 列表解析库（HTML_LIB，生成器和生成的采集脚本共用）
tests/                   回归测试（真实导出样本快照 + 各功能测试；见 tests/README.md）
collector_ui/            界面包（theme.py 浅色/深色主题、图标、任务子进程管理）
main.py                  读导出件用（round_file / load_round，兼容新旧文件名）
启动生成器.cmd            双击启动
screenshot.png           README 配图
```

## 许可

仅供学习与授权的安全测试使用。
