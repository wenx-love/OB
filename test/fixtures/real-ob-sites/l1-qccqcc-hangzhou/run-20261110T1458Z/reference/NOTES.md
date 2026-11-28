# L1 reference notes (qccqcc hangzhou)

- 来源：chrome-devtools-mcp 对专用 Chrome 155 的只读取证。js-reverse 半程**缺失**（headless 验收失败，用户决定记为缺失该半程），所以没有 initiator、没有暂停帧。
- 脚本字节：`script.js`，cc7a8127fa8a5d17289a953e11d82ff528fe9ea42276810c5f03371abf760daf，取自浏览器网络栈解码后的响应体，非原始压缩包。
- 参考值：静态分析（Babel）只给出调用点与字面量参数；值由页面自身全局解码器 `_0x374d` 在浏览器内求值得到，**不经任何 OB-Recover 代码**。
- 覆盖：823 个调用点 / 812 组唯一参数，全部为字符串返回值，0 缺失 0 异常。
- 已知局限：
  - 值是在页面加载完成后读取的，若解码器在运行中改变数组，早期调用的真实值可能不同（未观测到，但也未单独排除）。
  - 只收集了两个参数全为字面量的调用点；其它形态不在参考范围内。
  - CDN 按 User-Agent 变化，不同 UA 族可能拿到不同字节。
- 未写入：cookie、GuestId、请求密文、响应 Result。


## H1 独立 node:vm 参考（2026-11-28）

- capturedBy: deepseek-independent-node-vm
- 方法：只读取归档 `script.js`，用 Babel AST 定位 `_0xodf`、`_0x374d`、`_0x3a3a` 和旋转表达式；在 `node:vm` 中执行这些片段，不导入 OB-Recover 任何代码。旋转表达式内的 13 个调用点用 `__record` 记录调用时值；其余调用点在旋转完成后求值。
- 结果：`reference/call-sites.vm.json` 覆盖 823 个调用点（812 组唯一参数）；823/823 与 `reference/call-sites.json` 的 `returnValue` 一致，0 不一致、0 异常。源脚本 SHA-256 `cc7a8127fa8a5d17289a953e11d82ff528fe9ea42276810c5f03371abf760daf`。
- U4：参考中的 10 组重复参数（21 个调用点）在页面全局参考和独立 vm 中返回值均相同；没有观察到同参数不同返回值。这个结果只覆盖归档的 823 个调用点，不能证明其它状态下的旋转不存在；L3 `s2-array-rotation` 单独覆盖旋转。
- 本次未修改 `script.js` 和 `call-sites.json`；`call-sites.vm.json` 是新增的独立对照文件。
