/**
 * DevTools 入口 - 创建 OB-Recover 面板，和「源代码」面板侧栏里的「OB-Recover 记录」。
 *
 * 2026-12-07 用户（gdtv.cn）：「刷新后 DevTools 跳到 Sources 面板时，OB-Recover 是否有明显“继续/停止记录”入口」。
 * 记录着的时候页面停下、DevTools 切到「源代码」，OB-Recover 面板看不见了：侧栏写是谁停的，给「继续执行」「停止记录」。
 * 侧栏用同一个页面（devtools.html?pane=rec）。它和面板之间用 BroadcastChannel 传消息，按调试的标签页分开；
 * 操作由面板去做（面板连着后台）
 */
const REC_CHANNEL = 'ob-recover-rec';

/** 面板发来的记录状态（panel.ts 的 publishRecState） */
interface RecState {
  type: 'ob-rec-state';
  tabId: number;
  active: boolean;
  starting: boolean;
  /** 记录栏那一行字 */
  text: string;
  calls: number;
  /** 页面停着时：是谁停的（不是记录器的断点） */
  pause: string | null;
}

if (new URLSearchParams(location.search).get('pane') === 'rec') recPane();
else {
  chrome.devtools.panels.create('OB-Recover', 'icon16.png', 'panel.html', (panel) => {
    // 点到这个面板就自动连接（panel.ts 的 autoConnect）。第一次点到时面板还没加载好，它加载好自己连
    panel.onShown.addListener((w) => { (w as any).__obShown?.(); });
  });
  chrome.devtools.panels.sources?.createSidebarPane?.('OB-Recover 记录', (pane) => { pane.setPage('devtools.html?pane=rec'); });
}

function recPane(): void {
  const tabId = chrome.devtools.inspectedWindow.tabId;
  const ch = new BroadcastChannel(REC_CHANNEL);
  const style = document.createElement('style');
  style.textContent = 'body{margin:0;padding:6px 8px;font:12px/1.6 system-ui,"Microsoft YaHei",sans-serif;color:#24292f}'
    + '.line{margin:0 0 6px}.muted{color:#6e7781}.pause{color:#9a6700}'
    + 'button{font:inherit;padding:1px 10px;margin-right:6px;border:1px solid #c9d1d9;border-radius:4px;background:#fff;color:#1a56b8;cursor:pointer}'
    + 'button:hover{background:#e6eefb}'
    + '@media (prefers-color-scheme:dark){body{color:#e6edf3;background:#202124}.muted{color:#9aa0a6}.pause{color:#e3b341}button{background:#2d2e30;border-color:#5f6368;color:#8ab4f8}}';
  document.head.appendChild(style);
  const root = document.createElement('div');
  document.body.appendChild(root);
  let last: RecState | null = null;
  let heard = false;
  const line = (cls: string, text: string): HTMLElement => { const p = document.createElement('p'); p.className = 'line ' + cls; p.textContent = text; return p; };
  const button = (text: string, title: string, type: 'ob-rec-resume' | 'ob-rec-stop'): HTMLButtonElement => {
    const b = document.createElement('button');
    b.textContent = text;
    b.title = title;
    b.addEventListener('click', () => ch.postMessage({ type, tabId }));
    return b;
  };
  const render = (): void => {
    const s = last;
    if (!s) {
      root.replaceChildren(line('muted', heard ? '没在记录加密调用' : 'OB-Recover 面板还没打开过（没在记录加密调用）。记录器下的断点读完参数、返回值都会立刻继续，页面停着说明不是它停的'));
      return;
    }
    const out: HTMLElement[] = [line(s.active || s.starting ? '' : 'muted', s.text || (s.active ? '正在记录加密调用' : '没在记录加密调用'))];
    if (s.pause) out.push(line('pause', s.pause + '。记录器自己的断点读完参数、返回值会立刻继续'));
    const btns = document.createElement('p');
    btns.className = 'line';
    if (s.pause) btns.appendChild(button('继续执行', '让页面接着执行（同 F8）；断点还在，下次走到还会停', 'ob-rec-resume'));
    if (s.active) btns.appendChild(button('停止记录', '停止记录加密调用：撤掉记录器下的所有断点（加密函数、WASM 导出函数、浏览器自带的函数）', 'ob-rec-stop'));
    if (btns.childNodes.length) out.push(btns);
    if (s.active) out.push(line('muted', '回到 OB-Recover 面板看记录到的调用'));
    root.replaceChildren(...out);
  };
  ch.addEventListener('message', (e: MessageEvent) => {
    const d = e.data as RecState | null;
    if (!d || d.type !== 'ob-rec-state' || d.tabId !== tabId) return;
    heard = true;
    last = d;
    render();
  });
  // 刚打开、切回来时问一次（面板在就会答）
  const hello = (): void => ch.postMessage({ type: 'ob-rec-hello', tabId });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) hello(); });
  render();
  hello();
}
