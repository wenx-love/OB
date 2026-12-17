/**
 * 面板主脚本就绪之前的界面（2026-12-04 用户：「有时候打开一个网站按 F12 到 OB 面板点连接没反应，过一会重新点击才连接」）。
 *
 * 界面先画出来，主脚本（panel.js 连同语法分析库共 2.3 MB）读取、执行完才挂上按钮的处理。面板加载好会自己连接（2026-12-17，panel.ts 的
 * autoConnect）：这个小脚本排在主脚本前面、几乎立刻执行，先把状态显示成「连接中...」，按钮在这之前不能点
 */
const status = document.getElementById('rt-debugger-status');
if (status) { status.textContent = '连接中...'; status.className = 'rt-value rt-badge connecting'; }
const pill = document.getElementById('btn-rt-details');
if (pill) pill.dataset.state = 'connecting';
const btn = document.getElementById('btn-rt-connect') as HTMLButtonElement | null;
if (btn) btn.disabled = true;

export {};
