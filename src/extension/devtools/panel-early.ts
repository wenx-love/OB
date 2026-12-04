/**
 * 面板主脚本就绪之前的点击（2026-12-04 用户：「有时候打开一个网站按 F12 到 OB 面板点连接没反应，过一会重新点击才连接」）。
 *
 * 界面先画出来，「连接」按钮看得见、点得动；主脚本（panel.js 连同语法分析库共 2.3 MB）读取、执行完才给按钮挂上处理。
 * 实测这中间原来有约 1.8 秒（其中 1.7 秒在算一张常量表，已在 core/crypto-detect.ts 改掉，现在约 0.02～0.1 秒）：
 * 主脚本还在读取时点的「连接」直接落空；主脚本执行期间点的要等它执行完才处理，这之前界面没有任何变化。
 *
 * 这个小脚本排在主脚本前面、几乎立刻执行：记下这次点击，马上把状态显示成「连接中...」；
 * 主脚本就绪后看到这个记号就照着连接（panel.ts 里 btnRtConnect 的处理后面），之后的点击由按钮自己处理。
 */
const early: { ready: boolean; connect: boolean } = { ready: false, connect: false };
(window as any).__obEarly = early;

document.addEventListener('click', (e) => {
  if (early.ready) return;
  const t = e.target as Element | null;
  if (!t || typeof t.closest !== 'function' || !t.closest('#btn-rt-connect')) return;
  early.connect = true;
  const status = document.getElementById('rt-debugger-status');
  if (status) { status.textContent = '连接中...'; status.className = 'rt-value rt-badge connecting'; }
  const pill = document.getElementById('btn-rt-details');
  if (pill) pill.dataset.state = 'connecting';
  const btn = document.getElementById('btn-rt-connect') as HTMLButtonElement | null;
  if (btn) btn.disabled = true;
}, true);

export {};
