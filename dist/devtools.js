const REC_CHANNEL = "ob-recover-rec";
if (new URLSearchParams(location.search).get("pane") === "rec") recPane();
else {
  chrome.devtools.panels.create("OB-Recover", "icon16.png", "panel.html", (panel) => {
    panel.onShown.addListener((w) => {
      w.__obShown?.();
    });
  });
  chrome.devtools.panels.sources?.createSidebarPane?.("OB-Recover 记录", (pane) => {
    pane.setPage("devtools.html?pane=rec");
  });
}
function recPane() {
  const tabId = chrome.devtools.inspectedWindow.tabId;
  const ch = new BroadcastChannel(REC_CHANNEL);
  const style = document.createElement("style");
  style.textContent = 'body{margin:0;padding:6px 8px;font:12px/1.6 system-ui,"Microsoft YaHei",sans-serif;color:#24292f}.line{margin:0 0 6px}.muted{color:#6e7781}.pause{color:#9a6700}button{font:inherit;padding:1px 10px;margin-right:6px;border:1px solid #c9d1d9;border-radius:4px;background:#fff;color:#1a56b8;cursor:pointer}button:hover{background:#e6eefb}@media (prefers-color-scheme:dark){body{color:#e6edf3;background:#202124}.muted{color:#9aa0a6}.pause{color:#e3b341}button{background:#2d2e30;border-color:#5f6368;color:#8ab4f8}}';
  document.head.appendChild(style);
  const root = document.createElement("div");
  document.body.appendChild(root);
  let last = null;
  let heard = false;
  const line = (cls, text) => {
    const p = document.createElement("p");
    p.className = "line " + cls;
    p.textContent = text;
    return p;
  };
  const button = (text, title, type) => {
    const b = document.createElement("button");
    b.textContent = text;
    b.title = title;
    b.addEventListener("click", () => ch.postMessage({ type, tabId }));
    return b;
  };
  const render = () => {
    const s = last;
    if (!s) {
      root.replaceChildren(line("muted", heard ? "没在记录加密调用" : "OB-Recover 面板还没打开过（没在记录加密调用）。记录器下的断点读完参数、返回值都会立刻继续，页面停着说明不是它停的"));
      return;
    }
    const out = [line(s.active || s.starting ? "" : "muted", s.text || (s.active ? "正在记录加密调用" : "没在记录加密调用"))];
    if (s.pause) out.push(line("pause", s.pause + "。记录器自己的断点读完参数、返回值会立刻继续"));
    const btns = document.createElement("p");
    btns.className = "line";
    if (s.pause) btns.appendChild(button("继续执行", "让页面接着执行（同 F8）；断点还在，下次走到还会停", "ob-rec-resume"));
    if (s.active) btns.appendChild(button("停止记录", "停止记录加密调用：撤掉记录器下的所有断点（加密函数、WASM 导出函数、浏览器自带的函数）", "ob-rec-stop"));
    if (btns.childNodes.length) out.push(btns);
    if (s.active) out.push(line("muted", "回到 OB-Recover 面板看记录到的调用"));
    root.replaceChildren(...out);
  };
  ch.addEventListener("message", (e) => {
    const d = e.data;
    if (!d || d.type !== "ob-rec-state" || d.tabId !== tabId) return;
    heard = true;
    last = d;
    render();
  });
  const hello = () => ch.postMessage({ type: "ob-rec-hello", tabId });
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) hello();
  });
  render();
  hello();
}
