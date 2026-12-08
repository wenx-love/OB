/**
 * 2026-12-07 用户（指令 B，docs/P47-RUISHU-NEXT-INSTRUCTION.md）：「瑞数」一节「导出这一轮」打开的窗口。
 * DevTools 面板是第三方 iframe，弹不出选目录的对话框（ob-recover-42 实测 Chrome 155：showDirectoryPicker 报
 * NotAllowedError: Third party iframes are not allowed to show a file picker）。面板用 window.open 打开这个扩展自己的顶层页面，
 * 用 postMessage 把这一轮（五个文件）交过来，用户在这里点按钮选目录、写文件。manifest 不加权限（不用 chrome.downloads）。
 * 42 号还测到：窗口不可见时 showDirectoryPicker 直接 AbortError，不弹对话框——只在用户点这里的按钮时调。
 * 写到 <所选目录>/js_reverse_cache/ruishu/rounds/<host>-<时间>/（所选目录本身就叫 js_reverse_cache 时写到它下面的 ruishu/rounds/…）。
 * 选过的目录记在这个页面的 IndexedDB 里，下次导出时再要一次写权限（浏览器会问）。不写扩展目录、不写临时目录，不发请求。
 * 写完把每个文件读回来核对字节数和 sha256
 * 2026-12-07 用户（cf 审查后的修复）：round.json 最后写，写坏了（中断、读回来对不上）删掉这个目录（低 5）；面板拼不成这一轮时清掉显示（低 6）；
 * 所选目录本身叫 js_reverse_cache 时提示在上一级运行（低 7）；种子写明来源，取自请求的提示「可能是陈旧值，复放可能失败」（中 2）；
 * 含凭据的文件都列出来（seed.html 也可能是，低 14）
 */
import type { RoundExport, RoundFile } from '../../core/ruishu-round.js';
import { exportTarget, writeOrder, credentialWarning } from '../../core/round-target.js';

let round: RoundExport | null = null;
let root: FileSystemDirectoryHandle | null = null;
let busy = false;

const $ = (id: string): HTMLElement => document.getElementById(id)!;
const el = (tag: string, cls?: string, text?: string): HTMLElement => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
};
const hex = (buf: ArrayBuffer): string => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');

// ── 选过的目录：存在这个页面的 IndexedDB 里（目录句柄可以存，权限下次再要） ──
const DB = 'ob-ruishu-export', STORE = 'kv', KEY = 'root';
function db(): Promise<IDBDatabase> {
  return new Promise((ok, bad) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE);
    r.onsuccess = () => ok(r.result);
    r.onerror = () => bad(r.error);
  });
}
async function loadRoot(): Promise<FileSystemDirectoryHandle | null> {
  try {
    const d = await db();
    return await new Promise((ok) => {
      const q = d.transaction(STORE).objectStore(STORE).get(KEY);
      q.onsuccess = () => ok((q.result as FileSystemDirectoryHandle) ?? null);
      q.onerror = () => ok(null);
    });
  } catch { return null; }
}
async function saveRoot(h: FileSystemDirectoryHandle): Promise<void> {
  const d = await db();
  await new Promise<void>((ok, bad) => {
    const t = d.transaction(STORE, 'readwrite');
    t.objectStore(STORE).put(h, KEY);
    t.oncomplete = () => ok();
    t.onerror = () => bad(t.error);
  });
}

/** 面板拼不成这一轮时给的原因（窗口里清掉上一轮，写这个） */
let none: string | null = null;

function render(): void {
  const s = $('summary');
  s.className = '';
  s.textContent = '';
  if (!round) {
    s.className = none ? 'bad' : 'muted';
    s.textContent = none ? '这一轮导不出来：' + none : '等面板把这一轮交过来……';
    $('notes').textContent = '';
    ($('files') as HTMLTableElement).hidden = true;
    $('target').textContent = '';
    ($('btn-write') as HTMLButtonElement).disabled = true;
    ($('btn-pick') as HTMLButtonElement).disabled = busy;
    return;
  }
  const j = round.json;
  const line = (k: string, v: string) => { const d = el('div', 'row'); d.append(el('span', 'muted', k + '：'), el('code', '', v)); s.append(d); };
  line('页面', j.url + '（返回 ' + j.status + '）');
  line('抓到的时间', new Date(j.capturedAt).toLocaleString());
  line('挑战 JS', j.challengeJs);
  line('入口', j.entry ?? '（没有，iv8 会跳过入口调用）');
  line('种子 Cookie', j.seedCookies.length ? j.seedCookies.map((c) => c.name + '（' + c.valueChars + ' 个字符，' + (c.source === 'request' ? '取自这次请求带的 Cookie' : '取自 412 的 Set-Cookie') + (c.accepted === false ? '，被浏览器拒收：已记录，复放时不使用' : '') + '）').join('、') : '（没有）');
  const notes = $('notes');
  notes.textContent = '';
  for (const n of round.notes) notes.append(el('div', 'row ' + (n.startsWith('种子取自请求') ? 'bad' : 'warn'), n));
  const table = $('files') as HTMLTableElement;
  const body = table.tBodies[0];
  body.textContent = '';
  for (const f of round.files) {
    const tr = document.createElement('tr');
    const tag = el('td');
    if (f.secret) tag.append(el('span', 'tag', '含凭据'));
    tr.append(el('td', '', f.name), el('td', 'num', f.bytes.toLocaleString()), Object.assign(el('td'), { title: f.sha256 }), tag);
    (tr.children[2] as HTMLElement).append(el('code', '', f.sha256.slice(0, 16) + '…'));
    body.append(tr);
  }
  table.hidden = false;
  const t = $('target');
  t.textContent = '';
  if (root) t.append(el('span', 'muted', '写到：'), el('code', '', root.name + '/' + exportTarget(root.name, round.dir).rel + '/'));
  else t.append(el('span', 'muted', '先选项目目录（例如 iv8 的 main.py 所在的目录）。会写到它下面的 js_reverse_cache/ruishu/rounds/' + round.dir + '/'));
  ($('btn-write') as HTMLButtonElement).disabled = !root || busy;
  ($('btn-pick') as HTMLButtonElement).disabled = busy;
}

function say(cls: string, text: string): HTMLElement {
  const d = el('div', 'row ' + cls, text);
  $('result').append(d);
  return d;
}

async function exists(dir: FileSystemDirectoryHandle, name: string): Promise<boolean> {
  try { await dir.getDirectoryHandle(name); return true; } catch { return false; }
}

/** 写一个文件，读回来核对字节数和 sha256 */
async function writeFile(dir: FileSystemDirectoryHandle, f: RoundFile): Promise<boolean> {
  const fh = await dir.getFileHandle(f.name, { create: true });
  const w = await (fh as any).createWritable();
  await w.write(f.text);
  await w.close();
  const buf = await (await fh.getFile()).arrayBuffer();
  return buf.byteLength === f.bytes && hex(await crypto.subtle.digest('SHA-256', buf)) === f.sha256;
}

async function exportNow(): Promise<void> {
  if (!round || !root || busy) return;
  busy = true;
  render();
  $('result').textContent = '';
  try {
    // 写权限：这次会话里还没有就要一次（在点按钮的这一下里要，浏览器会问）
    const h: any = root;
    if ((await h.queryPermission({ mode: 'readwrite' })) !== 'granted' && (await h.requestPermission({ mode: 'readwrite' })) !== 'granted') {
      say('bad', '没有得到这个目录的写权限，没写');
      return;
    }
    const r = round;
    let dir = root;
    for (const s of exportTarget(root.name, r.dir).subdirs) dir = await dir.getDirectoryHandle(s, { create: true });
    // 同一秒导出两次：目录名加 -2、-3，不覆盖已有的
    let name = r.dir;
    for (let n = 2; await exists(dir, name); n++) name = r.dir + '-' + n;
    const out = await dir.getDirectoryHandle(name, { create: true });
    const t = exportTarget(root.name, name);
    // round.json 最后写；中途出错、读回来对不上：删掉这个目录，不留半截的一轮
    const bad: string[] = [];
    let err: unknown = null;
    try {
      for (const f of writeOrder(r.files)) if (!(await writeFile(out, f))) { bad.push(f.name); break; }
    } catch (e) { err = e; }
    if (err || bad.length) {
      const gone = await dir.removeEntry(name, { recursive: true }).then(() => true, () => false);
      say('bad', (err ? '写的时候出错：' + (err instanceof Error ? err.message : String(err)) : '写完读回来核对不上：' + bad.join('、'))
        + (gone ? '。已删掉这个目录，没留半截的一轮' : '。这个目录没删掉：' + root.name + '/' + t.rel + '/，里面是半截的一轮，别拿去复放'));
      return;
    }
    say('ok', '已写入 ' + root.name + '/' + t.rel + '/，' + r.files.length + ' 个文件，读回来核对字节数和 sha256 都一致');
    say('warn', credentialWarning(r.files));
    const cmd = el('div', 'row');
    cmd.append(el('span', 'muted', '在 ' + t.runIn + '里运行：'), el('code', '', t.cmd));
    $('result').append(cmd);
  } catch (e) {
    say('bad', '导出失败：' + (e instanceof Error ? e.message : String(e)));
  } finally {
    busy = false;
    render();
  }
}

$('btn-pick').addEventListener('click', async () => {
  try {
    const picker = (window as any).showDirectoryPicker;
    if (typeof picker !== 'function') { say('bad', '这个浏览器不支持选目录（showDirectoryPicker）'); return; }
    root = await picker({ id: 'ob-ruishu-rounds', mode: 'readwrite' });
    await saveRoot(root!);
    render();
  } catch (e) {
    // 用户在对话框里点了取消：AbortError，不算出错
    if (!(e instanceof DOMException && e.name === 'AbortError')) say('bad', '选目录失败：' + (e instanceof Error ? e.message : String(e)));
  }
});
$('btn-write').addEventListener('click', () => { void exportNow(); });

// 只收打开这个窗口的面板发来的（同一个扩展）
window.addEventListener('message', (e: MessageEvent) => {
  if (e.origin !== location.origin || e.source !== window.opener) return;
  const d = e.data as { type?: string; round?: RoundExport; why?: string };
  if (d?.type !== 'ob-ruishu-export-round' && d?.type !== 'ob-ruishu-export-none') return;
  // 正在写上一轮：不换（换了会把写到一半的和新的一轮搅在一起）
  if (busy) { say('warn', '正在写上一轮，写完再在面板里点一次「导出这一轮」'); return; }
  if (d.type === 'ob-ruishu-export-round' && d.round) { round = d.round; none = null; }
  else { round = null; none = d.why ?? '面板没给原因'; }
  $('result').textContent = '';
  render();
});

void (async () => {
  root = await loadRoot();
  render();
  // 告诉面板窗口好了，面板再把这一轮交过来（窗口已经开着、面板又点了一次导出时，页面会重新加载，再说一次）
  (window.opener as Window | null)?.postMessage({ type: 'ob-ruishu-export-ready' }, location.origin);
})();
