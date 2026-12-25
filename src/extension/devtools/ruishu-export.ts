/**
 * 2026-12-07 用户（指令 B，docs/P47-RUISHU-NEXT-INSTRUCTION.md）：「瑞数」一节「导出这一轮」打开的窗口。
 * DevTools 面板是第三方 iframe，弹不出选目录的对话框（ob-recover-42 实测 Chrome 155：showDirectoryPicker 报
 * NotAllowedError: Third party iframes are not allowed to show a file picker）。面板用 window.open 打开这个扩展自己的顶层页面，
 * 用 postMessage 把这一轮（五个文件）交过来，用户在这里点按钮选目录、写文件。manifest 不加权限（不用 chrome.downloads）。
 * 42 号还测到：窗口不可见时 showDirectoryPicker 直接 AbortError，不弹对话框——只在用户点这里的按钮时调。
 * 写到 <所选目录>/<host>-<时间>/（2026-12-15 用户：不套 js_reverse_cache/ruishu/rounds 子了）。
 * 选过的目录记在这个页面的 IndexedDB 里，下次导出时再要一次写权限（浏览器会问）。不写扩展目录、不写临时目录，不发请求。
 * 写完把每个文件读回来核对字节数和 sha256
 * 2026-12-07 用户（cf 审查后的修复）：round.json 最后写，写坏了（中断、读回来对不上）删掉这个目录（低 5）；面板拼不成这一轮时清掉显示（低 6）；
 * 所选目录本身叫 js_reverse_cache 时曾提示在上一级运行（低 7，2026-12-15 起不再套子目录，直接写所选目录下，这条提示已经按新布局改）；
 * 种子写明来源，取自请求的提示「可能是陈旧值，复放可能失败」（中 2）；
 * 含凭据的文件都列出来（seed.html 也可能是，低 14）
 * 2026-12-08 用户（报告 8.10 第 1 条）：写盘交给 core/round-writer.ts——每一步限时 10 秒（2026-12-26 改成 30 秒），超时、出错、核对不上都删掉半截目录；
 * 写完自检五个文件齐全、sha256 与内存里的一致才报成功；关窗口、崩溃留下的半截目录（带标记文件）下次导出时删。正在写时关窗口，浏览器先问一声
 * 2026-12-09 用户：五个文件改成人能看懂的名字（core/round-target.ts 的 ROUND_FILE），文件表里照写盘的名字列；上面说的 seed.html 是原来的名字。
 * 同日（两段导出那张卡）：一个目录两段，文件数不固定；摘要里多写第 2 段（有没有、几个脚本、缺了为什么）和看到的请求数
 * 2026-12-17 用户：「我要如果有瑞数的都要有导出这一轮」：不是 412 的（先返回 404、202，或者第一次就返回 200 的）摘要里多写第 1 段自己的脚本；
 * 只有一段的是本来就一段，不说缺了什么；main.py 的那一行命令只给 412 的
 * 同日（导出件补三样）：摘要里多写一行接口样例几条
 * 2026-12-25 用户（截图批注）：「写到」改成地址输入框，目录名可以改（默认还是 <host>-<时间>）；「选择项目目录」挪到输入框右边
 */
import type { RoundExport } from '../../core/ruishu-round.js';
import { exportTarget, badDirName, credentialWarning, ROUND_FILE, ONE_PAGE } from '../../core/round-target.js';
import { writeRound, sweepHalfRounds, dirExists, withTimeout, withExportLock, STEP_MS, type WDir, type LockManagerLike } from '../../core/round-writer.js';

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

/** 用户在「写到」输入框里改过的目录名；没改过是 null，用面板给的 round.dir */
let typed: string | null = null;
const dirName = (): string => (typed ?? round?.dir ?? '').trim();

/** 「写到」一行、下面的提示、两个按钮能不能点。输入框里每改一下只重画这些，光标不跳 */
function renderTarget(): void {
  const why = round ? badDirName(dirName()) : null;
  $('root-name').textContent = (root ? root.name : '项目目录') + '/';
  const input = $('dir-name') as HTMLInputElement;
  input.disabled = !round || busy;
  input.setAttribute('aria-invalid', String(!!why));
  const hint = $('dir-hint');
  hint.className = why ? 'bad' : 'muted';
  hint.textContent = why ?? (round && !root ? '先选项目目录（例如 iv8 的 main.py 所在的目录），会写到它下面' : '');
  ($('btn-write') as HTMLButtonElement).disabled = !round || !root || busy || !!why;
  ($('btn-pick') as HTMLButtonElement).disabled = busy;
}

function render(): void {
  const s = $('summary');
  s.className = '';
  s.textContent = '';
  if (!round) {
    s.className = none ? 'bad' : 'muted';
    s.textContent = none ? '这一轮导不出来：' + none : '等面板把这一轮交过来……';
    $('notes').textContent = '';
    ($('files') as HTMLTableElement).hidden = true;
    ($('dir-name') as HTMLInputElement).value = '';
    renderTarget();
    return;
  }
  const j = round.json;
  const line = (k: string, v: string) => { const d = el('div', 'row'); d.append(el('span', 'muted', k + '：'), el('code', '', v)); s.append(d); };
  line('页面', j.url + '（返回 ' + j.status.stage1 + '）');
  line('抓到的时间', new Date(j.capturedAt).toLocaleString());
  // 第 1 段是不是 412；只有一段的（第一次就返回 200，没有接着自己重新打开）
  const is412 = j.status.stage1 === 412;
  const s2 = j.stage2, onePage = s2.state === 'missing' && s2.why === ONE_PAGE;
  line(j.status.stage1 === 200 ? '保护脚本' : '挑战 JS', j.challengeJs);
  const more = j.stage1.scripts.length - 1, lost = j.stage1.dropped?.length ?? 0;
  if (!is412 && (onePage || more || lost)) line('这一页别的脚本', more + ' 个' + (lost ? '，' + lost + ' 个没导出' : '') + (j.stage1.truncated ? '，超过上限，见 ' + ROUND_FILE.readme : ''));
  if (!onePage) line('第 2 段', s2.state === 'missing' ? '没有：' + s2.why + '（只导出第 1 段，' + ROUND_FILE.meta + ' 里 stage2.state 是 "missing"）'
    : s2.url + '（返回 200，' + s2.scripts.length + ' 个脚本' + (s2.dropped.length ? '，' + s2.dropped.length + ' 个没导出' : '') + (s2.truncated ? '，超过上限，见 ' + ROUND_FILE.readme : '') + '）');
  line(!is412 && s2.state === 'missing' ? '看到的请求' : '第 2 段看到的请求', j.observedRequests.length + ' 个（只有名字）');
  if (j.clickedRequest) line('点开的请求', j.clickedRequest.method + ' ' + j.clickedRequest.host + j.clickedRequest.path);
  const n = round.samples;
  if (n) line('接口样例', n.count ? n.count + ' 条请求体、响应体原文' + (n.count > n.first ? '（' + n.first + ' 个接口，' + (n.count - n.first) + ' 个有两条）' : '') + '，在 ' + ROUND_FILE.secret + ' 里' + (n.cut ? '，' + n.cut + ' 条没存全' : '') + (n.total > n.first ? '（返回 JSON 的接口共 ' + n.total + ' 个）' : '') : '没有');
  const a = round.analysis;
  if (a) line('签名和解密', a.signers || a.decrypts ? [a.signers ? a.signers + ' 个签名函数' : '', a.decrypts ? a.decrypts + ' 个解密函数' : ''].filter(Boolean).join('、') + '，在 ' + ROUND_FILE.secret + ' 里（含密钥）' : a.skipped?.length ? '没有带' : '没有带：先在面板里点开签名字段、加密的返回内容，再导出');
  for (const x of a?.skipped ?? []) line('没带的', x);
  line('入口', j.entry ?? (is412 ? '（没有，iv8 会跳过入口调用）' : '（没有，保护脚本自己启动）'));
  line('种子 Cookie', j.seedCookies.length ? j.seedCookies.map((c) => c.name + '（' + c.valueChars + ' 个字符，' + (c.source === 'request' ? '取自这次请求带的 Cookie' : is412 ? '取自 412 的 Set-Cookie' : '取自 Set-Cookie') + (c.accepted === false ? '，被浏览器拒收：已记录，复放时不使用' : '') + '）').join('、') : '（没有）');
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
  ($('dir-name') as HTMLInputElement).value = typed ?? round.dir;
  renderTarget();
}

function say(cls: string, text: string): HTMLElement {
  const d = el('div', 'row ' + cls, text);
  $('result').append(d);
  return d;
}

async function exportNow(): Promise<void> {
  const wanted = dirName();
  if (!round || !root || busy || badDirName(wanted)) return;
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
    const base = root;
    // 同一个浏览器里一次只让一个导出窗口清理、写（ob-recover-7a 第二轮 L2、L3）：拿不到锁不等，提示
    const got = await withExportLock((navigator as unknown as { locks?: LockManagerLike }).locks, async () => {
      let dir = base;
      for (const s of exportTarget(base.name, r.dir).subdirs) dir = await withTimeout(dir.getDirectoryHandle(s, { create: true }), STEP_MS, '打开目录 ' + s);
      // 上次关窗口、崩溃、超时删不掉留下的半截目录（带标记文件、写下超过 5 分钟的）：先删掉；5 分钟内的可能是另一个导出窗口正在写，不碰
      const swept = await sweepHalfRounds(dir as unknown as WDir);
      if (swept.removed.length) say('warn', '删掉了上次留下的半截目录：' + swept.removed.join('、'));
      if (swept.left.length) say('bad', '上次留下的半截目录删不掉：' + swept.left.join('、') + '，里面不是完整的一轮，别拿去复放');
      if (swept.busy.length) say('warn', swept.busy.join('、') + ' 带着 5 分钟内放下的标记，可能另一个导出窗口还在写，没碰；它要是半截的，5 分钟后再导出时会删');
      // 同名的目录已经有了（同一秒导出两次、填了用过的名字）：加 -2、-3，不覆盖已有的
      let name = wanted;
      // 查目录在不在也限时（ob-recover-7a 低 ⑤）：卡住时报「查目录 X 超过 30 秒没完成」
      for (let n = 2; await dirExists(dir as unknown as WDir, name); n++) name = wanted + '-' + n;
      const t = exportTarget(base.name, name);
      // round.json 最后写；每一步限时；超时、出错、读回来对不上、自检不过：删掉这个目录，不留半截的一轮
      // 2026-12-26 用户：「导出有点慢」。慢在每个 .js 写完后要等安全软件查过才算写好（实测每个几秒到十几秒，省不掉）：写的时候显示写好了几个
      const progress = say('muted', '');
      const show = (done: number): void => { progress.textContent = '正在写入：' + done + '/' + r.files.length + ' 个文件已写好。.js 文件要等安全软件查过，常要几秒到十几秒'; };
      show(0);
      const res = await writeRound(dir as unknown as WDir, name, r.files, STEP_MS, Date.now(), show);
      progress.remove();
      if (!res.ok) {
        // 没删掉时按目录现在的样子说（ob-recover-7a 低 ①：删标记那一步超时、后来又删成了，目录里就没有标记，下次不会自动删）
        const at = base.name + '/' + t.rel + '/';
        const left = res.removed ? '。已删掉这个目录，没留半截的一轮'
          : res.left === 'marked' ? '。这个目录没删掉：' + at + '，里面带着标记文件，是半截的一轮，别拿去复放；下次导出时（5 分钟以后）会删'
          : res.left === 'unmarked' ? '。这个目录没删掉：' + at + '，里面已经没有标记文件，是不是完整的一轮说不准（删它的那一步还没返回），别拿去复放；下次导出不会自动删，请手动删掉'
          : res.left === 'untouched' ? '。' + at + ' 没动'
          : '';
        say('bad', '导出失败：' + res.why
          + (res.timedOut ? '。可能是杀毒软件在扫刚写的文件（Windows Defender 的云查询不通时会这样），过一会儿再导出一次' : '') + left);
        return;
      }
      say('ok', '已写入 ' + base.name + '/' + t.rel + '/，' + r.files.length + ' 个文件，读回来核对字节数和 sha256 都一致；写完自检：' + r.files.length + ' 个文件都在、没有多的，sha256 与内存里的一致');
      say('warn', credentialWarning(r.files));
      if (r.json.status.stage1 === 412) {
        const cmd = el('div', 'row');
        cmd.append(el('span', 'muted', '在 ' + t.runIn + '里运行：'), el('code', '', t.cmd));
        $('result').append(cmd);
      }
    });
    if (!got) say('bad', '另一个导出窗口正在写一轮，这次没写：等它写完，再点「导出到这个目录」');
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
$('dir-name').addEventListener('input', () => { typed = ($('dir-name') as HTMLInputElement).value; renderTarget(); });
// 正在写时关窗口：浏览器先问一声（真关了，留下的目录带着标记文件，下次导出时删）
window.addEventListener('beforeunload', (e) => { if (busy) { e.preventDefault(); e.returnValue = ''; } });

// 只收打开这个窗口的面板发来的（同一个扩展）
window.addEventListener('message', (e: MessageEvent) => {
  if (e.origin !== location.origin || e.source !== window.opener) return;
  const d = e.data as { type?: string; round?: RoundExport; why?: string };
  if (d?.type !== 'ob-ruishu-export-round' && d?.type !== 'ob-ruishu-export-none') return;
  // 正在写上一轮：不换（换了会把写到一半的和新的一轮搅在一起）
  if (busy) { say('warn', '正在写上一轮，写完再在面板里点一次「导出这一轮」'); return; }
  // 换了一轮，目录名回到这一轮默认的；同一轮又交来一次时，改过的名字留着
  if (d.type === 'ob-ruishu-export-round' && d.round) { if (d.round.dir !== round?.dir) typed = null; round = d.round; none = null; }
  else { round = null; typed = null; none = d.why ?? '面板没给原因'; }
  $('result').textContent = '';
  render();
});

void (async () => {
  root = await loadRoot();
  render();
  // 告诉面板窗口好了，面板再把这一轮交过来（窗口已经开着、面板又点了一次导出时，页面会重新加载，再说一次）
  (window.opener as Window | null)?.postMessage({ type: 'ob-ruishu-export-ready' }, location.origin);
})();
