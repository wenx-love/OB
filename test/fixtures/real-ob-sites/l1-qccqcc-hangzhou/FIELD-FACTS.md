# qccqcc 杭州列表页：请求字段的来源与变化（可复核的最小事实）

2026-12-01，用户：「分析这个网站，这些请求体哪些参数不变、哪些参数要变」。证据：`run-20261128T0454Z/script.js`（静态，解码后的还原视图）与
`run-20261128T0454Z/observed/field-stability.fs-20261201-0{1,2,3}.json`（`scripts/p47-qcc-field-stability.ts`，只记同不同、长度、字符类别，不记值）。

## 事实

1. 业务接口都是 `POST newopenapiweb.17qcc.com/api/services/app/*`（GetPageList、GetShopProductsAndShopsRankByMonthSale、GetCartCount），正文是 JSON，字段固定为 `KM, Ver, Content, Sign, RsaPubAes, IV, TimesTamp`。
2. **每个请求都不同**：`Content`（224 位十六进制；代码里是 CryptoJS AES 加密 JSON.stringify(业务参数)）、`Sign`（172 字符；代码里是对 Content 的签名函数，用 qccrkeys[5] 还原出的私钥——按代码推断，未单独核对算法）。同一次加载里 5 个请求 5 个值。
3. **同一次页面加载里不变**：`KM`、`Ver`、`IV`、`TimesTamp`、`RsaPubAes`，以及请求头 `app-guestid`、`app-version`、`data-version`、`data-label`、`qcc-pc-referer`。
4. 来源（代码与实测一致）：`IV` = 页面全局 `qccppm.split("|")[1]`；`TimesTamp` = `qccppm.split("|")[2]`；AES key = `qccppm.split("|")[0]`（不直接发送）；`KM` = `window.qccrkeys[1]`；`Ver` = `qccrkeys[7]`；请求头 `app-guestid` = cookie `GuestId`，`app-version` = `qccrkeys[0]`，`data-version` = `qccrkeys[7]`。
5. **`TimesTamp` 不是时间**：32 位十六进制，由服务器写在页面里（`qccppm` 第 3 段），JS 里没有算它的代码。要重放请求，按来源取：请求列表页 HTML，取出 `qccppm`。
6. `RsaPubAes` = `new JSEncrypt()` 设上由 `qccrkeys[6]` 还原出的公钥后加密 AES key（设公钥的方法名在 eval 字符串里、未解码，按 JSEncrypt 用法推断），每次页面加载在脚本初始化时算一次；JSEncrypt 是 PKCS#1 v1.5（带随机填充），同一个 key 每次加载结果也应不同（未实测跨加载）。
7. `qccppm`、`qccrkeys` 是页面提供的全局变量，脚本初始化（qccAjax 所在 IIFE）时读一次；`qccrkeys[5]`、`[6]` 是私钥、公钥文本的变形（848、216 字符），`[2..4]` 是还原它们用的数字参数。
8. 模式标志 `_0x2e25c3 = qccrkeys[0] == "1"`（实测 `qccrkeys[0]` 与 `qccrkeys[4]` 相同）；`_0x33c494 = 2` 是代码里的字面量。
9. 反爬：同一台机器匿名加载列表页一次后，几分钟内再加载（同一浏览器，甚至新的浏览器上下文）主框架被跳到 `www.17qcc.com`（fs-20261201-02、-03 被导航闸门中止）。**跨页面加载的变化没能实测**；以后的真机运行按「一次加载里取全」设计。
10. 线上 combo 脚本与 `run-20261128T0454Z/script.js` 逐字节相同（sha256 一致，fs-20261201-01）。

## 未知

- `qccppm` 三段、`qccrkeys` 各项在不同页面加载、不同访客之间是否变化（需要两次成功加载的同一次运行里比较）。
- `data-label`（10 位数字，离当前时间很远，不是当前时间戳）的来源。

## 对插件的结论（2026-12-01 起的规则，见 `src/core/value-source.ts`）

只看「这次读到什么」分不出哪些能写死：key、IV、TimesTamp 同一次加载里都不变、都来自页面。所以右栏只把**代码里的字面量算出的值**直接写成字面量；
**来自页面或运行环境的值**要在重新加载页面后读到同一个值才写；**名字或值像每次生成的**（TimesTamp、Sign、token……）不写。
