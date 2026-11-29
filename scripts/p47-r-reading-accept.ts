// R 行（2026-11-29）· 代码栏阅读体验的真实 Chromium 验收（本地服务，不访问网站）。
// 运行：RUN_NO=… npx tsx scripts/p47-r-reading-accept.ts
// 受控数据：hpailist-2 归档原文（与 p47-ux-accept 相同），选中后点「还原」，左栏为格式化后的原文，右栏为还原视图。
// 用户截图里的 `do { … } while (…)`（_0x426cac 里 else 分支）在两栏里各做一遍，全部用真实的鼠标、键盘事件：
//   ①单击 do 后的 `{`：它和 while 前的 `}` 一起高亮，只有连接它们的那根竖线变亮，光标竖线出现在点到的位置；
//   ②单击内部 if 的 `}`：高亮切换到这个 if，do 的竖线恢复淡色；
//   ③方向键：上移到 break; 一行高亮消失，下移回来高亮恢复，Shift+左 选中一个字符；
//   ④只读：在栏里打字、退格，代码不变；
//   ⑤拖选 do … while 几行并 Ctrl+C：剪贴板是显示的代码原文，不带行号。
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { createServer } from 'node:http';
import process from 'node:process';

const ROOT = process.cwd();
const env = process.env;
const DIST = env.DIST_OVERRIDE || ROOT + '/dist';
const RUN_NO = String(env.RUN_NO || Date.now());
if (!/^[\w-]+$/.test(RUN_NO)) throw new Error('Invalid RUN_NO');
const OUT = ROOT + '/test/acceptance/p47-r-reading-run' + RUN_NO + '.json';
const CHROME = env.CHROME_PATH || 'C:/Users/Administrator/AppData/Local/Google/Chrome/Application/chrome.exe';
const PORT = 9498;
const HTTP = 8808;
const ORIGIN = 'http://127.0.0.1:' + HTTP;
const JS = ORIGIN + '/big.js';
const ARCH = ROOT + '/test/fixtures/real-ob-sites/l1-qccqcc-hangzhou/run-20261128T0454Z/script.js';
const RESOLVER_RULES = 'MAP * ~NOTFOUND , EXCLUDE 127.0.0.1';
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const FE = 'devtools://devtools/bundled/';
const SHOW = (p: string) => `(async function(p){var m=await import('${FE}ui/legacy/legacy.js');var iv=m.InspectorView.InspectorView.instance();var id=iv.tabbedPane.tabIds().find(function(x){return x.indexOf(p)>=0});if(!id)return {error:'no tab '+p};await iv.showPanel(id);return {selected:iv.tabbedPane.selectedTabId}})(${JSON.stringify(p)})`;

function connect(wsUrl: string): Promise<any> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    let id = 0;
    const pending = new Map<number, any>();
    ws.onmessage = (ev: any) => {
      const m = JSON.parse(String(ev.data));
      if (!m.id) return;
      const p = pending.get(m.id);
      if (p) { pending.delete(m.id); clearTimeout(p.timer); m.error ? p.reject(new Error(m.error.message)) : p.resolve(m.result); }
    };
    ws.onerror = () => reject(new Error('ws error'));
    ws.onopen = () => resolve({
      send(method: string, params: any = {}, sessionId?: string): Promise<any> {
        return new Promise((res, rej) => {
          const i = ++id;
          const timer = setTimeout(() => { pending.delete(i); rej(new Error('CDP timeout: ' + method)); }, 60000);
          pending.set(i, { resolve: res, reject: rej, timer });
          const msg: any = { id: i, method, params };
          if (sessionId) msg.sessionId = sessionId;
          ws.send(JSON.stringify(msg));
        });
      },
      close() { ws.close(); },
    });
  });
}

// 在一栏里找截图那段：`var _0x1dd75d = …;` 下一行是 `do {`；返回 do 行、内层 if 行和各自括号的列
const FIND = (pane: string) => `(() => {
  const pre = document.getElementById(${JSON.stringify(pane)});
  const t = [...pre.querySelectorAll('tr.code-row')].map((r) => r.cells[1].textContent);
  for (let i = 1; i < t.length; i++) {
    if (t[i].trim() !== 'do {' || !/_0x1dd75d = /.test(t[i - 1])) continue;
    let k = -1, close = -1;
    for (let j = i + 1; j < Math.min(t.length, i + 30); j++) {
      if (k < 0 && /^\\s*if \\(/.test(t[j]) && t[j].trimEnd().endsWith('{')) k = j;
      if (/^\\s*} while \\(/.test(t[j])) { close = j; break; }
    }
    return { doLine: i, doCol: t[i].indexOf('{'), dCol: t[i].indexOf('d'), close, closeText: close >= 0 ? t[close].trim().slice(0, 30) : null, ifLine: k, ifOpenCol: k >= 0 ? t[k].lastIndexOf('{') : -1, ifCloseLine: k + 2, ifCloseText: t[k + 2], ifCloseCol: t[k + 2] ? t[k + 2].indexOf('}') : -1, mid: t[k + 1] && t[k + 1].trim(), rows: t.length };
  }
  return null;
})()`;
// 把某行滚进可视区，并返回该行第 col 个字符在面板视口里的矩形
const CHAR = (pane: string, line: number, col: number, scroll: boolean) => `(() => {
  const pre = document.getElementById(${JSON.stringify(pane)});
  const tr = pre.querySelectorAll('tr.code-row')[${line}];
  if (${scroll}) { const pr = pre.getBoundingClientRect(), rr = tr.getBoundingClientRect(); pre.scrollTop += (rr.top - pr.top) - pre.clientHeight / 2; pre.scrollLeft = 0; }
  const td = tr.cells[1];
  const w = document.createTreeWalker(td, NodeFilter.SHOW_TEXT);
  let acc = 0;
  for (let n = w.nextNode(); n; n = w.nextNode()) {
    if (${col} < acc + n.data.length) { const r = document.createRange(); r.setStart(n, ${col} - acc); r.setEnd(n, ${col} - acc + 1); const b = r.getBoundingClientRect(); return { ch: r.toString(), left: b.left, right: b.right, top: b.top, bottom: b.bottom, x: (b.left + b.right) / 2, y: (b.top + b.bottom) / 2 }; }
    acc += n.data.length;
  }
  return null;
})()`;
// 当前状态：高亮的括号、亮起的竖线、光标、选区
const STATE = (pane: string) => `(() => {
  const pre = document.getElementById(${JSON.stringify(pane)});
  const hl = CSS.highlights.get('ob-brace');
  const ranges = hl ? [...hl].map((r) => { const tr = r.startContainer.parentElement.closest('tr'); return { text: r.toString(), line: tr ? Number(tr.dataset.ln) : null, inPane: pre.contains(r.startContainer) }; }) : [];
  const act = [...document.querySelectorAll('.scope-guide.active')].map((g) => ({ inPane: pre.contains(g), from: Number(g.dataset.from), to: Number(g.dataset.to), left: Math.round(g.getBoundingClientRect().left * 10) / 10, color: getComputedStyle(g).backgroundColor }));
  const faint = pre.querySelectorAll('.scope-guide:not(.active)');
  const caret = pre.querySelector('.code-caret');
  const cr = caret ? caret.getBoundingClientRect() : null;
  const sel = getSelection();
  return { braces: globalThis.__obRecoverPanel.activeBraces(), ranges, active: act, faintCount: faint.length, faintColor: faint[0] ? getComputedStyle(faint[0]).backgroundColor : null, caret: caret && caret.classList.contains('on') ? { left: Math.round(cr.left * 10) / 10, top: Math.round(cr.top * 10) / 10, height: Math.round(cr.height * 10) / 10 } : null, focused: document.activeElement === pre, selText: sel.toString(), collapsed: sel.isCollapsed, cursor: getComputedStyle(pre.querySelector('.line-code')).cursor };
})()`;

async function main(): Promise<void> {
  if (existsSync(OUT)) { console.log('REFUSED: output exists ' + OUT); process.exit(2); }
  const out: any = { schema: 'ob-recover.r-reading-accept/1', runNo: RUN_NO, startedAt: new Date().toISOString(), checks: [], steps: {} };
  const save = () => writeFileSync(OUT, JSON.stringify(out, null, 2));
  const check = (name: string, pass: boolean, actual: any) => { out.checks.push({ name, pass, actual }); console.log((pass ? 'PASS ' : 'FAIL ') + name + ' ' + JSON.stringify(actual).slice(0, 300)); save(); };
  const server = createServer((req: any, res: any) => {
    const name = String(req.url || '/').split('?')[0].replace(/^\/+/, '');
    if (name === 'big.html') { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end('<!doctype html><meta charset="utf-8"><script src="big.js"></script>'); return; }
    if (name === 'big.js') { res.writeHead(200, { 'Content-Type': 'text/javascript' }); res.end(readFileSync(ARCH)); return; }
    // 「记住上次分析的文件」用的两脚本页（同一网站）
    if (name === 'pick.html') { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end('<!doctype html><meta charset="utf-8"><script src="pick-a.js"></script><script src="pick-b.js"></script>'); return; }
    if (name === 'pick-a.js' || name === 'pick-b.js') { res.writeHead(200, { 'Content-Type': 'text/javascript', 'Cache-Control': 'no-store' }); res.end('// ' + name + '\n' + 'var v_' + name.charAt(5) + ' = [' + Array.from({ length: 40 }, (_, i) => i).join(', ') + '];\nfunction f_' + name.charAt(5) + '() { return v_' + name.charAt(5) + '.length; }\n'); return; }
    res.writeHead(404); res.end('nf');
  });
  await new Promise<void>((r, j) => { server.once('error', j); server.listen(HTTP, '127.0.0.1', r); });
  const PROFILE = mkdtempSync((env.TEMP || ROOT) + '/ob-r-reading-');
  const child = spawn(CHROME, ['--remote-debugging-port=' + PORT, '--user-data-dir=' + PROFILE, '--no-first-run', '--no-default-browser-check',
    '--window-size=1600,1000', '--host-resolver-rules=' + RESOLVER_RULES, '--enable-unsafe-extension-debugging', 'about:blank'], { stdio: 'ignore', windowsHide: true });
  const kill = () => { if (child.pid && child.exitCode === null) { try { execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' }); } catch { /* gone */ } } };
  const watchdog = setTimeout(() => { out.abortedBy = 'global cap 8min'; save(); kill(); process.exit(3); }, 8 * 60000);
  let b: any;
  try {
    let ver: any = null;
    for (let i = 0; i < 80 && !ver; i++) { try { ver = await (await fetch('http://127.0.0.1:' + PORT + '/json/version', { signal: AbortSignal.timeout(2000) })).json(); } catch { await sleep(300); } }
    out.browser = ver.Browser;
    b = await connect(ver.webSocketDebuggerUrl);
    const extId: string = (await b.send('Extensions.loadUnpacked', { path: DIST })).id;
    await sleep(1500);
    const page = await b.send('Target.createTarget', { url: 'about:blank' });
    await sleep(800);
    const pageSid: string = (await b.send('Target.attachToTarget', { targetId: page.targetId, flatten: true })).sessionId;
    await b.send('Page.enable', {}, pageSid);
    await b.send('Target.openDevTools', { targetId: page.targetId });
    await sleep(6000);
    const tg0 = await b.send('Target.getTargets');
    const dt = tg0.targetInfos.find((t: any) => t.type === 'page' && String(t.url).startsWith('devtools://'));
    const dsid: string = (await b.send('Target.attachToTarget', { targetId: dt.targetId, flatten: true })).sessionId;
    const ev = async (sid: string, expression: string, ms = 60000) => {
      const r: any = await Promise.race([b.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true, userGesture: true }, sid), sleep(ms).then(() => ({ timeout: true }))]);
      if (r.timeout) return { timeout: true };
      return r.exceptionDetails ? { error: r.exceptionDetails.text + ' ' + String(r.exceptionDetails.exception?.description ?? '').slice(0, 300) } : r.result.value;
    };
    const until = async (fn: () => Promise<any>, ms = 15000, stepMs = 300): Promise<any> => {
      const t0 = Date.now();
      while (Date.now() - t0 < ms) { let v: any = null; try { v = await fn(); } catch { v = null; } if (v) return v; await sleep(stepMs); }
      return null;
    };
    await ev(dsid, SHOW('OB-Recover'));
    await sleep(2500);
    const tg1 = await b.send('Target.getTargets');
    const pt = tg1.targetInfos.find((t: any) => String(t.url).indexOf(extId + '/panel.html') >= 0);
    const psid: string = (await b.send('Target.attachToTarget', { targetId: pt.targetId, flatten: true })).sessionId;
    const pn = (expr: string) => ev(psid, expr);
    await pn(`document.getElementById('btn-rt-connect').click();1`);
    await sleep(3000);
    await b.send('Page.navigate', { url: ORIGIN + '/big.html' }, pageSid);
    await until(async () => (await pn(`Array.from(document.querySelectorAll('#script-list li')).filter(li => li.title === ${JSON.stringify(JS)}).length`)) === 1 ? true : null, 20000);
    await pn(`(() => { const m = Array.from(document.querySelectorAll('#script-list li')).find(li => li.title === ${JSON.stringify(JS)}); m.click(); return 1; })()`);
    await until(async () => { const r = await pn(`JSON.stringify(globalThis.__obRecoverPanel.resolveSelected())`); return typeof r === 'string' && /"kind":"ok"/.test(r) ? r : null; }, 90000, 500);
    await until(async () => (await pn(`!document.getElementById('btn-recover').disabled`)) === true ? true : null, 90000, 500);
    await pn(`document.getElementById('btn-recover').click();1`);
    await until(async () => { const n = await pn(`document.querySelectorAll('#code-recovered .line-code').length`); return typeof n === 'number' && n > 100 ? n : null; }, 120000, 1000);
    await until(async () => (await pn(`document.querySelectorAll('#code-original .line-code').length`)) > 1000 ? true : null, 60000, 500);
    await sleep(2000);
    for (let i = 0; i < 4; i++) {
      if ((await pn(`document.getElementById('code-panels').dataset.layout`)) === 'row') break;
      await pn(`[...document.querySelectorAll('input[name=layout-mode]')].find((r, i, a) => a[(a.findIndex((x) => x.checked) + 1) % a.length] === r).click();1`);
      await sleep(400);
    }
    out.steps.rows = await pn(`[document.querySelectorAll('#code-original .line-code').length, document.querySelectorAll('#code-recovered .line-code').length]`);
    // 剪贴板：在本模块的复制处理之后读出写入的文本
    await pn(`(() => { window.__copied = null; window.addEventListener('copy', (e) => { window.__copied = e.clipboardData.getData('text/plain'); }); return 1; })()`);

    const mouse = async (type: string, x: number, y: number, extra: any = {}) => b.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1, ...extra }, psid);
    const click = async (x: number, y: number) => { await mouse('mouseMoved', x, y, { buttons: 0 }); await mouse('mousePressed', x, y, { buttons: 1 }); await mouse('mouseReleased', x, y, { buttons: 0 }); await sleep(250); };
    const key = async (k: string, code: string, vk: number, modifiers = 0, commands?: string[]) => {
      await b.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: k, code, windowsVirtualKeyCode: vk, modifiers, ...(commands ? { commands } : {}) }, psid);
      await b.send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, windowsVirtualKeyCode: vk, modifiers }, psid);
      await sleep(150);
    };

    for (const pane of ['code-original', 'code-recovered']) {
      const name = pane === 'code-original' ? '左栏（源代码）' : '右栏（解混淆后）';
      const f: any = await pn(FIND(pane));
      out.steps[pane] = { find: f };
      check(name + '：找到截图里的 do { … } while 与内层 if', !!f && f.close > f.doLine && f.ifLine > f.doLine && f.mid === 'break;' && /^\s*}\s*$/.test(String(f.ifCloseText)), f);
      if (!f) continue;
      const st0: any = await pn(STATE(pane));
      check(name + '：鼠标在代码上是 I 形文本指针；有淡色作用域竖线', st0.cursor === 'text' && st0.faintCount > 100, { cursor: st0.cursor, faint: st0.faintCount, color: st0.faintColor });

      // ① 单击 do 后的 `{`（点在字符左半边）
      const ob: any = await pn(CHAR(pane, f.doLine, f.doCol, true));
      await sleep(300);
      const ob2: any = await pn(CHAR(pane, f.doLine, f.doCol, false));
      await click(ob2.left + (ob2.right - ob2.left) * 0.3, ob2.y);
      const s1: any = await pn(STATE(pane));
      const dChar: any = await pn(CHAR(pane, f.doLine, f.dCol, false));
      out.steps[pane].clickDo = { ob, ob2, s1, dChar };
      check(name + '：点 do 后的 {，它和 while 前的 } 一起高亮（只有这两个字符）',
        !!s1.braces && s1.braces.pane === pane && s1.braces.open[0] === f.doLine && s1.braces.open[1] === f.doCol && s1.braces.close[0] === f.close
        && s1.ranges.length === 2 && s1.ranges.every((r: any) => r.inPane) && s1.ranges.map((r: any) => r.text).join('') === '{}' && s1.ranges[1].line === f.close,
        { braces: s1.braces, ranges: s1.ranges, close: f.close, closeText: f.closeText });
      check(name + '：只有连接这对括号的竖线变亮（从 do 下一行到 while 上一行，位于 do 的缩进列）',
        s1.active.length === 1 && s1.active[0].inPane && s1.active[0].from === f.doLine + 1 && s1.active[0].to === f.close - 1 && Math.abs(s1.active[0].left - dChar.left) <= 3 && s1.active[0].color !== s1.faintColor,
        { active: s1.active, dLeft: dChar.left, faintColor: s1.faintColor });
      if (env.SHOT_DIR) {
        const shot: any = await b.send('Page.captureScreenshot', { format: 'png' }, dsid);
        writeFileSync(env.SHOT_DIR + '/r-reading-' + RUN_NO + '-' + pane + '.png', Buffer.from(shot.data, 'base64'));
      }
      check(name + '：点到的位置出现细竖线光标', !!s1.caret && s1.focused && s1.collapsed && Math.abs(s1.caret.left - ob2.left) <= 2 && s1.caret.height > 10, { caret: s1.caret, charLeft: ob2.left, focused: s1.focused });

      // ①b 搜索会把匹配处包成高亮片段（拆分文本节点）：括号高亮仍在原来的两个字符上；清空搜索后也一样
      const sid = pane === 'code-original' ? 'search-original' : 'search-recovered';
      const setSearch = async (v: string) => { await pn(`(() => { const i = document.getElementById(${JSON.stringify(sid)}); i.value = ${JSON.stringify(v)}; i.dispatchEvent(new Event('input', { bubbles: true })); return 1; })()`); await sleep(900); };
      const markCount = async () => pn(`document.getElementById(${JSON.stringify(pane)}).querySelectorAll('.search-highlight').length`);
      await setSearch('_0x1dd75d');
      const sS: any = await pn(STATE(pane));
      const marks = await markCount();
      await pn(CHAR(pane, f.doLine, f.doCol, true));
      await setSearch('');
      const sC: any = await pn(STATE(pane));
      out.steps[pane].search = { sS, marks, sC };
      check(name + '：搜索高亮拆分文本后，括号高亮仍在 do 的 { 与 while 前的 }；清空搜索后也一样',
        marks > 0 && [sS, sC].every((s: any) => s.ranges.length === 2 && s.ranges.map((r: any) => r.text).join('') === '{}' && s.ranges[0].line === f.doLine && s.ranges[1].line === f.close && s.active.length === 1 && s.active[0].from === f.doLine + 1),
        { marks, during: sS.ranges, after: sC.ranges });

      // ② 单击内部 if 的 `}`（点在字符右半边：光标落在 } 之后）
      const ib: any = await pn(CHAR(pane, f.ifCloseLine, f.ifCloseCol, false));
      await click(ib.left + (ib.right - ib.left) * 0.8, ib.y);
      const s2: any = await pn(STATE(pane));
      out.steps[pane].clickIf = { ib, s2 };
      check(name + '：再点内部 if 的 }，高亮切换到这个 if 的一对括号',
        !!s2.braces && s2.braces.open[0] === f.ifLine && s2.braces.open[1] === f.ifOpenCol && s2.braces.close[0] === f.ifCloseLine && s2.braces.close[1] === f.ifCloseCol && s2.ranges.length === 2 && s2.ranges.map((r: any) => r.text).join('') === '{}',
        { braces: s2.braces, ranges: s2.ranges, expect: [f.ifLine, f.ifOpenCol, f.ifCloseLine, f.ifCloseCol] });
      check(name + '：亮起的竖线换成 if 里的那一根（只覆盖 break; 一行），do 的竖线恢复淡色',
        s2.active.length === 1 && s2.active[0].from === f.ifLine + 1 && s2.active[0].to === f.ifLine + 1, s2.active);

      // ③ 方向键
      await key('ArrowUp', 'ArrowUp', 38);
      const s3: any = await pn(STATE(pane));
      await key('ArrowDown', 'ArrowDown', 40);
      const s4: any = await pn(STATE(pane));
      await key('ArrowLeft', 'ArrowLeft', 37, 8);
      const s5: any = await pn(STATE(pane));
      out.steps[pane].keys = { s3, s4, s5 };
      check(name + '：方向键上移一行，光标跟着上移、break; 一行没有括号，高亮消失', !!s3.caret && !!s2.caret && Math.abs((s2.caret.top - s3.caret.top) - s2.caret.height) <= 1.5 && s3.braces === null && s3.active.length === 0, { before: s2.caret, after: s3.caret, braces: s3.braces });
      check(name + '：方向键下移回到 }，高亮恢复', !!s4.caret && Math.abs(s4.caret.top - s2.caret.top) <= 1 && !!s4.braces && s4.braces.close[0] === f.ifCloseLine, { caret: s4.caret, braces: s4.braces });
      check(name + '：Shift+左 选中一个字符（} ）', s5.selText === '}' && !s5.collapsed && s5.caret === null, { selText: s5.selText });

      // ④ 只读：打字、退格、粘贴都不改代码
      const before: any = await pn(`document.getElementById(${JSON.stringify(pane)}).textContent.length`);
      await click(ib.left + (ib.right - ib.left) * 0.8, ib.y);
      await b.send('Input.insertText', { text: 'XYZ' }, psid);
      await key('Backspace', 'Backspace', 8);
      await key('Delete', 'Delete', 46);
      const after: any = await pn(`document.getElementById(${JSON.stringify(pane)}).textContent.length`);
      const lineAfter: any = await pn(`document.getElementById(${JSON.stringify(pane)}).querySelectorAll('tr.code-row')[${f.ifCloseLine}].cells[1].textContent`);
      check(name + '：只读：打字、退格、删除后代码不变', before === after && lineAfter === f.ifCloseText, { before, after, lineAfter });

      // ⑤ 拖选 do 行到 while 行，Ctrl+C
      const from: any = await pn(CHAR(pane, f.doLine, f.dCol, false));
      const wh: any = await pn(`(() => { const td = document.getElementById(${JSON.stringify(pane)}).querySelectorAll('tr.code-row')[${f.close}].cells[1]; const r = document.createRange(); r.selectNodeContents(td); const b = r.getBoundingClientRect(); const pr = document.getElementById(${JSON.stringify(pane)}).getBoundingClientRect(); return { right: Math.min(b.right, pr.right - 24), y: (b.top + b.bottom) / 2, text: td.textContent }; })()`);
      await mouse('mouseMoved', from.left + 0.5, from.y, { buttons: 0 });
      await mouse('mousePressed', from.left + 0.5, from.y, { buttons: 1 });
      for (let i = 1; i <= 8; i++) await mouse('mouseMoved', from.left + ((wh.right - 1 - from.left) * i) / 8, from.y + ((wh.y - from.y) * i) / 8, { buttons: 1 });
      await mouse('mouseReleased', wh.right - 1, wh.y, { buttons: 0 });
      await sleep(300);
      await pn(`window.__copied = null; 1`);
      await key('c', 'KeyC', 67, 2, ['copy']);
      const copied: any = await pn(`window.__copied`);
      const expectText: any = await pn(`(() => { const rows = document.getElementById(${JSON.stringify(pane)}).querySelectorAll('tr.code-row'); const out = []; for (let i = ${f.doLine}; i <= ${f.close}; i++) out.push(rows[i].cells[1].textContent); out[0] = out[0].slice(${f.dCol}); return out.join('\\n'); })()`);
      out.steps[pane].copy = { copied, expectText };
      const lastLen = String(wh.text).length;
      check(name + '：拖选 do … while 并 Ctrl+C，复制的是代码原文（含换行，不带行号）',
        typeof copied === 'string' && copied.startsWith('do {') && copied.includes('\n') && !/^\s*\d+\s/m.test(copied.split('\n')[1]) && expectText.startsWith(copied) && copied.split('\n').length === f.close - f.doLine + 1 && copied.length > 100 && lastLen > 0,
        { copiedHead: String(copied).slice(0, 80), copiedLen: String(copied).length, expectLen: String(expectText).length });
    }
    // 两栏各自独立：最后点过的是右栏，左栏不保留高亮
    const both: any = await pn(`({ ranges: CSS.highlights.get('ob-brace') ? [...CSS.highlights.get('ob-brace')].map((r) => r.startContainer.parentElement.closest('pre').id) : [], active: [...document.querySelectorAll('.scope-guide.active')].map((g) => g.closest('pre').id) })`);
    check('同一时间只有一对括号高亮（在最后点的那一栏）', both.active.length <= 1 && both.ranges.every((id: string) => id === 'code-recovered'), both);

    // ⑥ 两栏顶上的标题、搜索一行默认不显示；在右栏里按 / 弹出搜索框，输入后有结果，Esc 关闭并回到代码栏
    const hdr = async () => pn(`(() => { const v = (id) => { const h = document.getElementById(id).querySelector('.code-header'); const r = h.getBoundingClientRect(); return { shown: getComputedStyle(h).display !== 'none', w: Math.round(r.width), h: Math.round(r.height) }; }; return { orig: v('panel-original'), rec: v('panel-recovered'), active: document.activeElement && (document.activeElement.id || document.activeElement.tagName), q: document.getElementById('search-recovered').value, count: document.getElementById('search-count-recovered').textContent }; })()`);
    const h0: any = await hdr();
    const rIb: any = await pn(CHAR('code-recovered', out.steps['code-recovered'].find.doLine, out.steps['code-recovered'].find.dCol, true));
    await click(rIb.x, rIb.y);
    await key('/', 'Slash', 191);
    const h1: any = await hdr();
    for (const ch of '_0x1dd75d') { await b.send('Input.insertText', { text: ch }, psid); await sleep(40); }
    await sleep(900);
    const h2: any = await hdr();
    // 2026-11-29 用户反馈「搜索完之后点一下代码，高亮就没了」：断点分析结束等会重新渲染代码栏。搜索框开着时重新渲染后高亮应保留
    const SEARCH_STATE = `(() => ({ searching: document.getElementById('panel-recovered').classList.contains('searching'), marks: document.querySelectorAll('#code-recovered .search-highlight').length, count: document.getElementById('search-count-recovered').textContent, top: Math.round(document.getElementById('code-recovered').scrollTop) }))()`;
    const sr0: any = await pn(SEARCH_STATE);
    // 2026-11-29 用户澄清改进 4：点代码 = 关闭搜索（见 ⑧c）。这里只验证「代码栏自己重新渲染」时开着的搜索保留
    await pn(`(() => { const pre = document.getElementById('code-recovered'); const text = [...pre.querySelectorAll('.line-code')].map((e) => e.textContent).join('\\n'); globalThis.__obRecoverPanel.renderPaneForTest('recovered', text); return 1; })()`);
    await sleep(300);
    const sr1: any = await pn(SEARCH_STATE);
    out.steps.searchKeep = { sr0, sr1 };
    check('搜索框开着时右栏重新渲染（例如断点后刷新）：搜索框仍开着，高亮数不变，不跳到第一个匹配', sr0.searching && sr0.marks > 0 && sr1.searching && sr1.marks === sr0.marks && Math.abs(sr1.top - sr0.top) <= 2, { sr0, sr1 });
    // 回到搜索框（下一步按 Esc 关闭它）
    await pn(`document.getElementById('search-recovered').focus(); 1`);
    await key('Escape', 'Escape', 27);
    const h3: any = await hdr();
    out.steps.searchBox = { h0, h1, h2, h3 };
    check('两栏顶上的标题、搜索一行默认不显示', !h0.orig.shown && !h0.rec.shown, h0);
    check('在右栏按 / 弹出右栏的搜索框并获得焦点；输入后有结果；Esc 关闭并回到代码栏', h1.rec.shown && !h1.orig.shown && h1.active === 'search-recovered' && h2.q === '_0x1dd75d' && /^\d+\//.test(String(h2.count)) && !h3.rec.shown && h3.active === 'code-recovered', { h1, h2, h3 });

    // ⑦ 双击 function：只选中 function（不带后面的空格），选中为黄色；其他 function 灰色
    const fnPos: any = await pn(`(() => { const rows = document.getElementById('code-recovered').querySelectorAll('tr.code-row'); for (let i = ${out.steps['code-recovered'].find.doLine} - 1; i > 0; i--) { const t = rows[i].cells[1].textContent; const c = t.indexOf('function '); if (c >= 0) return { line: i, col: c }; } return null; })()`);
    const fr: any = fnPos ? await pn(CHAR('code-recovered', fnPos.line, fnPos.col + 3, true)) : null;
    if (fr) {
      await mouse('mouseMoved', fr.x, fr.y, { buttons: 0 });
      await mouse('mousePressed', fr.x, fr.y, { buttons: 1, clickCount: 1 });
      await mouse('mouseReleased', fr.x, fr.y, { buttons: 0, clickCount: 1 });
      await mouse('mousePressed', fr.x, fr.y, { buttons: 1, clickCount: 2 });
      await mouse('mouseReleased', fr.x, fr.y, { buttons: 0, clickCount: 2 });
      await sleep(500);
    }
    const dbl: any = await pn(`(() => { const sel = getSelection(); const hl = CSS.highlights.get('ob-word'); const td = document.getElementById('code-recovered').querySelector('.line-code'); return { sel: JSON.stringify(sel.toString()), others: hl ? hl.size : 0, otherTexts: hl ? [...new Set([...hl].map((r) => r.toString()))] : [], selColor: getComputedStyle(td, '::selection').backgroundColor, otherColor: (() => { for (const sh of document.styleSheets) { try { for (const r of sh.cssRules) if (r.selectorText === '::highlight(ob-word)') return r.style.backgroundColor; } catch (e) {} } return null; })() }; })()`);
    out.steps.doubleClick = { fnPos, dbl };
    check('双击 function 只选中 function 本身（不带后面的空格）', dbl.sel === '"function"', dbl);
    check('选中为黄色，文件里其他 function 标成灰色', /rgb\(255, 224, 102\)/.test(dbl.selColor) && dbl.others > 10 && dbl.otherTexts.length === 1 && dbl.otherTexts[0] === 'function' && /rgb\(223, 225, 229\)/.test(String(dbl.otherColor)), dbl);

    // ⑧ 上下排列时可以拖动分隔条
    let lay = '';
    for (let i = 0; i < 6 && lay !== 'col'; i++) { await pn(`[...document.querySelectorAll('input[name=layout-mode]')].find((r, i, a) => a[(a.findIndex((x) => x.checked) + 1) % a.length] === r).click();1`); await sleep(400); lay = await pn(`document.getElementById('code-panels').dataset.layout`); }
    const sp0: any = await pn(`(() => { const h = document.getElementById('resize-panels').getBoundingClientRect(); return { x: h.left + h.width / 2, y: h.top + h.height / 2, w: Math.round(h.width), hh: Math.round(h.height), cursor: getComputedStyle(document.getElementById('resize-panels')).cursor, top: Math.round(document.getElementById('panel-original').getBoundingClientRect().height), bottom: Math.round(document.getElementById('panel-recovered').getBoundingClientRect().height) }; })()`);
    await mouse('mouseMoved', sp0.x, sp0.y, { buttons: 0 });
    await mouse('mousePressed', sp0.x, sp0.y, { buttons: 1 });
    for (let i = 1; i <= 10; i++) await mouse('mouseMoved', sp0.x, sp0.y + 8 * i, { buttons: 1 });
    await mouse('mouseReleased', sp0.x, sp0.y + 80, { buttons: 0 });
    await sleep(500);
    const sp1: any = await pn(`({ top: Math.round(document.getElementById('panel-original').getBoundingClientRect().height), bottom: Math.round(document.getElementById('panel-recovered').getBoundingClientRect().height) })`);
    out.steps.colSplit = { lay, sp0, sp1 };
    check('上下排列时分隔条可见（横放、上下拖动指针），往下拖 80px 后上栏变高 80px、下栏变矮 80px', lay === 'col' && sp0.hh >= 4 && sp0.w > 100 && sp0.cursor === 'row-resize' && Math.abs(sp1.top - sp0.top - 80) <= 2 && Math.abs(sp0.bottom - sp1.bottom - 80) <= 2, { lay, sp0, sp1 });
    for (let i = 0; i < 6; i++) { if ((await pn(`document.getElementById('code-panels').dataset.layout`)) === 'row') break; await pn(`[...document.querySelectorAll('input[name=layout-mode]')].find((r, i, a) => a[(a.findIndex((x) => x.checked) + 1) % a.length] === r).click();1`); await sleep(300); }

    // ⑧b 2026-11-29 用户要求的界面：工具栏可收起、文件名截断可点开、状态不带对号、设置页
    const rectOf = (sel: string) => pn(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return null; const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, top: r.top, bottom: r.bottom, w: r.width, h: r.height, shown: getComputedStyle(e).display !== 'none' && r.width > 0 }; })()`);
    const tb0: any = await rectOf('#toolbar');
    const col: any = await rectOf('#btn-toolbar-collapse');
    await click(col.x, col.y);
    await sleep(300);
    const tb1: any = await rectOf('#toolbar');
    const peek0: any = await rectOf('#btn-toolbar-expand');
    // 鼠标移到顶端中间附近（箭头露出的那一小截下方一点）
    await mouse('mouseMoved', peek0.x, 12, { buttons: 0 });
    await sleep(400);
    const peek1: any = await rectOf('#btn-toolbar-expand');
    await click(peek1.x, peek1.y);
    await sleep(300);
    const tb2: any = await rectOf('#toolbar');
    out.steps.toolbarCollapse = { tb0, tb1, peek0, peek1, tb2 };
    check('工具栏中间的小箭头收起工具栏；收起后顶端只露出一小截箭头，鼠标靠近时滑下来，点它工具栏又出现', tb0.shown && !tb1.shown && peek0.top < 0 && peek0.bottom > 0 && peek1.top >= -0.5 && tb2.shown, out.steps.toolbarCollapse);
    // 窄尺寸（插件不到 700px 宽）下工具栏按原设计不显示文件名；DevTools 停靠在右侧，拉宽窗口也不会让插件变宽。
    // 这一步把插件的尺寸档位临时设为宽（lg），检查文件名的显示与点击，之后恢复
    const narrowGear: any = await rectOf('#btn-settings');
    const sizeBefore = await pn("(() => { const a = document.getElementById('app'); const v = a.dataset.size; a.dataset.size = 'lg'; return v; })()");
    await sleep(300);
    const fileInfo: any = await pn(`(() => { const b = document.getElementById('tb-file'); return { text: b.textContent, full: b.dataset.full, status: document.getElementById('status').textContent }; })()`);
    const fr0: any = await rectOf('#tb-file');
    await click(fr0.x, fr0.y);
    await sleep(200);
    const pop: any = await pn(`(() => { const p = document.getElementById('tb-file-full'); return { hidden: p.hidden, text: p.textContent }; })()`);
    await click(fr0.x, fr0.y + 200);
    await sleep(200);
    const pop2: any = await pn(`document.getElementById('tb-file-full').hidden`);
    await pn("document.getElementById('app').dataset.size = " + JSON.stringify(sizeBefore) + '; 1');
    await sleep(300);
    out.steps.fileName = { fileInfo, pop, pop2, narrowGear };
    check('窄尺寸下齿轮（设置入口）仍然可见', !!narrowGear && narrowGear.shown, narrowGear);
    check('工具栏显示文件名（最后一段路径），点击在下方弹出完整地址，点别处关闭；状态文字前面没有对号', !!fileInfo.full && fileInfo.full.endsWith(fileInfo.text) && pop.hidden === false && pop.text === fileInfo.full && pop2 === true && !/✅/.test(fileInfo.status), out.steps.fileName);
    const gear: any = await rectOf('#btn-settings');
    await click(gear.x, gear.y);
    await sleep(300);
    const st1: any = await pn(`(() => { const s = document.getElementById('settings').getBoundingClientRect(); const a = document.getElementById('app').getBoundingClientRect(); return { open: !document.getElementById('settings').hidden, covers: Math.abs(s.width - a.width) < 1 && Math.abs(s.height - a.height) < 1, auto: document.getElementById('man-auto').checked, oldButtons: ['btn-layout-mode', 'btn-man-clear', 'man-state'].filter((id) => document.getElementById(id)).length }; })()`);
    const colOpt: any = await rectOf('input[name=layout-mode][value=col]');
    await click(colOpt.x, colOpt.y);
    await sleep(400);
    const lay2: any = await pn(`document.getElementById('code-panels').dataset.layout`);
    await key('Escape', 'Escape', 27);
    await sleep(200);
    const st2: any = await pn(`document.getElementById('settings').hidden`);
    // 恢复左右排列，后面的步骤按左右布局
    await pn(`(() => { document.querySelector('input[name=layout-mode][value=row]').click(); return 1; })()`);
    await sleep(300);
    out.steps.settings = { st1, lay2, st2 };
    check('齿轮打开设置页并占满整个插件；里面选「上下」布局生效；「命中后自动解码」默认开启；Esc 关闭；原来的布局按钮、清空记录、状态标签都已去掉', st1.open && st1.covers && st1.auto === true && st1.oldButtons === 0 && lay2 === 'col' && st2 === true, out.steps.settings);

    // ⑧c 2026-11-29 用户改进 1–5：Ctrl+A 整栏选中、代码折叠、单栏切换对齐、搜索后点代码、搜索时另一栏跟随
    {
      const R = 'code-recovered';
      const L = 'code-original';
      const fr = out.steps[R].find;
      // ── 改进 1：Ctrl+A ──
      const ca: any = await pn(CHAR(R, fr.doLine, fr.dCol, true));
      await click(ca.x, ca.y);
      const t0 = Date.now();
      await key('a', 'KeyA', 65, 2);
      const a1: any = await pn("(() => { const td = document.querySelector('#code-recovered tr.code-row td.line-code'); const sel = getSelection(); return { pane: globalThis.__obRecoverPanel.allSelectedPane(), bg: getComputedStyle(td).backgroundColor, collapsed: sel.isCollapsed }; })()");
      const aMs = Date.now() - t0;
      const cp: any = await pn("(() => { const dt = new DataTransfer(); document.dispatchEvent(new ClipboardEvent('copy', { clipboardData: dt, bubbles: true, cancelable: true })); const want = [...document.querySelectorAll('#code-recovered .line-code')].map((e) => e.textContent).join('\\n'); const got = dt.getData('text/plain'); return { same: got === want, len: got.length, want: want.length }; })()");
      const cb: any = await pn(CHAR(R, fr.doLine + 1, 2, false));
      await click(cb.x, cb.y);
      const a2: any = await pn('globalThis.__obRecoverPanel.allSelectedPane()');
      out.steps.selectAll = { a1, aMs, cp, a2 };
      check('改进 1：Ctrl+A 立即整栏标成蓝灰色（不建真实选区，不触发整栏排版），复制得到整栏代码，点代码后取消', a1.pane === R && a1.bg === 'rgb(221, 227, 236)' && a1.collapsed === true && aMs < 1500 && cp.same && cp.len > 1000 && a2 === null, out.steps.selectAll);

      // ── 改进 2：折叠 ──
      const fsR: any = await pn("globalThis.__obRecoverPanel.foldState('recovered')");
      const fsL0: any = await pn("globalThis.__obRecoverPanel.foldState('original')");
      // 选断点附近一个至少隐藏 3 行的块
      const pick: any = await pn("(() => { const fs = globalThis.__obRecoverPanel.foldState('recovered'); const rows = document.querySelectorAll('#code-recovered tr.code-row'); for (const l of fs.foldable) { if (l < " + fr.doLine + " - 60) continue; const td = rows[l].querySelector('.line-code'); const lab = td.dataset.foldLabel || ''; const m = /⋯ (\\d+) 行/.exec(lab); if (m && +m[1] >= 3) return { line: l, n: +m[1], label: lab, text: td.textContent.trim().slice(0, 60) }; } return null; })()");
      const nm: any = pick ? await pn("(() => { const td = document.querySelectorAll('#code-recovered tr.code-row')[" + (pick ? pick.line : 0) + "].querySelector('td.line-num'); td.scrollIntoView({ block: 'center' }); const r = td.getBoundingClientRect(); return { x: r.left + 6, y: r.top + r.height / 2 }; })()") : null;
      if (nm) { await sleep(200); const nm2: any = await pn("(() => { const r = document.querySelectorAll('#code-recovered tr.code-row')[" + pick.line + "].querySelector('td.line-num').getBoundingClientRect(); return { x: r.left + 6, y: r.top + r.height / 2 }; })()"); await click(nm2.x, nm2.y); }
      const f1: any = pick ? await pn("(() => { const rows = document.querySelectorAll('#code-recovered tr.code-row'); const l = " + pick.line + "; let hid = 0; for (let i = l + 1; i <= l + " + pick.n + "; i++) if (getComputedStyle(rows[i]).display === 'none') hid++; const hdr = rows[l]; const after = getComputedStyle(hdr.querySelector('.line-code'), '::after').content; const next = rows[l + " + pick.n + " + 1]; const hr = hdr.getBoundingClientRect(); const nr = next ? next.getBoundingClientRect() : null; return { folded: hdr.classList.contains('folded'), hid, after, gap: nr ? Math.round(nr.top - hr.bottom) : null, state: globalThis.__obRecoverPanel.foldState('recovered').folded, left: globalThis.__obRecoverPanel.foldState('original').folded, text: [...document.querySelectorAll('#code-recovered .line-code')].map((e) => e.textContent).join('\\n').length }; })()") : null;
      // 折叠后的复制：拖选跨过折叠块的范围，复制结果仍含被折叠的行
      const cpFold: any = pick ? await pn("(() => { const rows = document.querySelectorAll('#code-recovered tr.code-row'); const l = " + pick.line + "; const a = rows[l].querySelector('.line-code'); const b = rows[l + " + pick.n + " + 1].querySelector('.line-code'); const r = document.createRange(); r.setStart(a, 0); r.setEnd(b, b.childNodes.length); const sel = getSelection(); sel.removeAllRanges(); sel.addRange(r); const dt = new DataTransfer(); document.dispatchEvent(new ClipboardEvent('copy', { clipboardData: dt, bubbles: true, cancelable: true })); const lines = dt.getData('text/plain').split('\\n').length; sel.removeAllRanges(); return { lines, want: " + pick.n + " + 2 }; })()") : null;
      out.steps.fold = { foldableR: fsR?.foldable?.length, foldableL: fsL0?.foldable?.length, pick, f1, cpFold };
      check('改进 2：所有跨行的 { } / [ ] 块可折叠（两栏都有）；点行号折叠后块内各行隐藏、下一行紧接在折叠行下面，行尾显示「⋯ N 行」；左栏不受影响（各折各的）；复制跨过折叠块的选区仍含被折叠的行', !!pick && fsR.foldable.length > 20 && fsL0.foldable.length > 20 && f1.folded && f1.hid === pick.n && /⋯ \d+ 行/.test(f1.after) && f1.gap !== null && Math.abs(f1.gap) <= 2 && f1.state.includes(pick.line) && f1.left.length === 0 && cpFold.lines === cpFold.want, out.steps.fold);
      // 用户：折叠后光标只能到 { 后面，复制不到整个函数。① 选到折叠行行尾再复制：延伸到被折叠的部分（含收尾的 }）
      const COPY = "(() => { const dt = new DataTransfer(); document.dispatchEvent(new ClipboardEvent('copy', { clipboardData: dt, bubbles: true, cancelable: true })); return dt.getData('text/plain'); })()";
      const BLOCK = pick ? String(await pn("(() => { const rows = document.querySelectorAll('#code-recovered tr.code-row'); const out = []; for (let i = " + pick.line + "; i <= " + pick.line + " + " + pick.n + "; i++) out.push(rows[i].querySelector('.line-code').textContent); out[0] = out[0].trimStart(); return out.join('\\n'); })()")) : '';
      const c1 = pick ? await pn("(() => { const td = document.querySelectorAll('#code-recovered tr.code-row')[" + pick.line + "].querySelector('.line-code'); const r = document.createRange(); const w = document.createTreeWalker(td, NodeFilter.SHOW_TEXT); let first = w.nextNode(), last = first; for (let n = first; n; n = w.nextNode()) last = n; const lead = first.data.length - first.data.trimStart().length; r.setStart(first, lead); r.setEnd(last, last.data.length); const s = getSelection(); s.removeAllRanges(); s.addRange(r); return 1; })()") : null;
      const copy1 = c1 ? String(await pn(COPY)) : '';
      // ② 点行尾的「⋯ N 行 }」：选中整个折叠块
      const lab: any = pick ? await pn("(() => { const pre = document.getElementById('code-recovered'); const td = document.querySelectorAll('#code-recovered tr.code-row')[" + pick.line + "].querySelector('.line-code'); const pr = pre.getBoundingClientRect(); pre.scrollTop += td.getBoundingClientRect().top - pr.top - 120; const r = document.createRange(); r.selectNodeContents(td); let rr = r.getBoundingClientRect(); if (rr.right + 60 > pr.right) { pre.scrollLeft += rr.right + 60 - pr.right + 20; rr = r.getBoundingClientRect(); } const tr = td.getBoundingClientRect(); return { x: rr.right + 25, y: tr.top + tr.height / 2 }; })()") : null;
      if (lab) { await b.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: lab.x, y: lab.y, buttons: 0 }, psid); await b.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: lab.x, y: lab.y, button: 'left', buttons: 1, clickCount: 1 }, psid); await b.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: lab.x, y: lab.y, button: 'left', buttons: 0, clickCount: 1 }, psid); await sleep(250); }
      const copy2 = lab ? String(await pn(COPY)) : '';
      await pn("(() => { getSelection().removeAllRanges(); document.getElementById('code-recovered').scrollLeft = 0; return 1; })()");
      out.steps.foldCopy = { lines: BLOCK.split('\n').length, last: BLOCK.split('\n').pop(), c1lines: copy1.split('\n').length, c2lines: copy2.split('\n').length, lab };
      check('用户反馈：折叠后选到折叠行行尾再复制，复制的是整个块（被折叠的部分和收尾的 } 都在）；点行尾「⋯ N 行 }」直接选中整个块，复制结果相同', !!pick && BLOCK.length > 0 && copy1 === BLOCK && copy2 === BLOCK && /^\s*}/.test(BLOCK.split('\n').pop() || ''), out.steps.foldCopy);
      // 键盘下移跳过折叠的行
      if (pick) {
        const hp: any = await pn(CHAR(R, pick.line, 0, false));
        await click(hp.x, hp.y);
        await key('ArrowDown', 'ArrowDown', 40);
        await sleep(150);
      }
      const kd: any = await pn("(() => { const s = getSelection(); const tr = s.focusNode && (s.focusNode.nodeType === 1 ? s.focusNode : s.focusNode.parentElement).closest('tr.code-row'); return tr ? Number(tr.dataset.ln) : null; })()");
      check('改进 2：折叠后按 ↓ 光标跳过被折叠的行', !!pick && kd === pick.line + pick.n + 1, { kd, want: pick && pick.line + pick.n + 1 });
      // 再点一次展开
      if (pick) { const nm3: any = await pn("(() => { const r = document.querySelectorAll('#code-recovered tr.code-row')[" + pick.line + "].querySelector('td.line-num').getBoundingClientRect(); return { x: r.left + 6, y: r.top + r.height / 2 }; })()"); await click(nm3.x, nm3.y); }
      const f2: any = pick ? await pn("(() => { const rows = document.querySelectorAll('#code-recovered tr.code-row'); let hid = 0; for (const r of rows) if (r.classList.contains('fold-hidden')) hid++; return { hid, folded: globalThis.__obRecoverPanel.foldState('recovered').folded }; })()") : null;
      check('改进 2：再点一次展开，所有行恢复', !!f2 && f2.hid === 0 && f2.folded.length === 0, f2);
      // 搜索跳到折叠块里的匹配：自动展开
      if (pick) { const nm4: any = await pn("(() => { const r = document.querySelectorAll('#code-recovered tr.code-row')[" + pick.line + "].querySelector('td.line-num').getBoundingClientRect(); return { x: r.left + 6, y: r.top + r.height / 2 }; })()"); await click(nm4.x, nm4.y); }
      const inner: any = pick ? await pn("(() => { const rows = document.querySelectorAll('#code-recovered tr.code-row'); for (let i = " + pick.line + " + 1; i <= " + pick.line + " + " + pick.n + "; i++) { const t = rows[i].querySelector('.line-code').textContent.trim(); if (t.length >= 12 && [...document.querySelectorAll('#code-recovered .line-code')].filter((e) => e.textContent.includes(t.slice(0, 40))).length === 1) return { line: i, text: t.slice(0, 40) }; } return null; })()") : null;
      if (inner) {
        const hc: any = await pn(CHAR(R, pick.line, 2, false));
        await click(hc.x, hc.y);
        await key('/', 'Slash', 191);
        await b.send('Input.insertText', { text: inner.text }, psid);
        await sleep(400);
        await key('Enter', 'Enter', 13);
        await sleep(500);
      }
      const rv: any = inner ? await pn("(() => { const which = document.getElementById('panel-recovered').classList.contains('searching') ? 'recovered' : document.getElementById('panel-original').classList.contains('searching') ? 'original' : 'none'; const tr = document.querySelectorAll('#code-recovered tr.code-row')[" + inner.line + "]; return { which, visible: getComputedStyle(tr).display !== 'none', folded: globalThis.__obRecoverPanel.foldState('recovered').folded }; })()") : null;
      await pn("document.getElementById('search-recovered').focus(); 1");
      await key('Escape', 'Escape', 27);
      out.steps.foldReveal = { inner, rv };
      check('改进 2：搜索跳到折叠块里的匹配时自动展开', !!rv && rv.visible && !rv.folded.includes(pick.line), out.steps.foldReveal);

      // 折叠记忆：同一栏重新渲染（例如断点分析后刷新右栏）后按原文位置恢复折叠
      const mem: any = await pn("(() => { const P = globalThis.__obRecoverPanel; const text = [...document.querySelectorAll('#code-recovered .line-code')].map((e) => e.textContent).join('\\n'); P.renderPaneForTest('recovered', text, 'acc|rec'); const l = P.foldState('recovered').foldable.find((x) => x > 100); const td = document.querySelectorAll('#code-recovered tr.code-row')[l].querySelector('td.line-num'); td.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 })); const before = P.foldState('recovered').folded; P.renderPaneForTest('recovered', text, 'acc|rec'); const after = P.foldState('recovered').folded; const hid = document.querySelectorAll('#code-recovered tr.fold-hidden').length; td.isConnected; const td2 = document.querySelectorAll('#code-recovered tr.code-row')[l].querySelector('td.line-num'); td2.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 })); return { l, before, after, hid, end: P.foldState('recovered').folded }; })()");
      out.steps.foldMemory = mem;
      check('改进 2：同一栏重新渲染后（例如断点后刷新右栏）折叠按原文位置恢复', mem.before.length === 1 && mem.before[0] === mem.l && mem.after.length === 1 && mem.after[0] === mem.l && mem.hid > 0 && mem.end.length === 0, mem);

      // ── 改进 4：左栏整句搜索后点代码：搜索框与高亮都在（并列与单栏两种布局） ──
      for (const mode of ['row', 'tabs']) {
        await pn("(() => { document.querySelector('input[name=layout-mode][value=" + mode + "]').click(); return 1; })()");
        await sleep(400);
        if (mode === 'tabs') { await pn("(() => { document.querySelector('.ed-tab[data-target=original]').click(); return 1; })()"); await sleep(400); }
        const fl = out.steps[L].find;
        const q = String(await pn("document.querySelectorAll('#code-original tr.code-row')[" + fl.doLine + " + 2].querySelector('.line-code').textContent.trim()")).slice(0, 30);
        const s1: any = await pn(CHAR(L, fl.doLine, fl.dCol, true));
        await click(s1.x, s1.y);
        await key('/', 'Slash', 191);
        await b.send('Input.insertText', { text: q }, psid);
        await sleep(300);
        await key('Enter', 'Enter', 13);
        await sleep(600);
        const ST = "(() => ({ searching: document.getElementById('panel-original').classList.contains('searching'), marks: document.querySelectorAll('#code-original .search-highlight').length, layout: document.getElementById('code-panels').dataset.layout + '/' + document.getElementById('code-panels').dataset.active }))()";
        const b4: any = await pn(ST);
        const s2: any = await pn(CHAR(L, fl.doLine + 1, 4, false));
        await click(s2.x, s2.y);
        await sleep(700);
        const af: any = await pn(ST);
        out.steps['searchClick_' + mode] = { q, b4, af };
        check('改进 4（' + (mode === 'row' ? '左右' : '单栏') + '）：左栏整句搜索后点代码别处，搜索框关闭、高亮清除（与 Esc 相同），仍显示左栏', b4.searching && b4.marks > 0 && !af.searching && af.marks === 0 && af.layout === b4.layout, out.steps['searchClick_' + mode]);
        await pn("document.getElementById('search-original').focus(); 1");
        await key('Escape', 'Escape', 27);
        await sleep(200);
      }

      // ── 改进 3：单栏、开同步：切到另一栏时显示同一段代码 ──
      await pn("(() => { document.querySelector('.ed-tab[data-target=original]').click(); return 1; })()");
      await sleep(300);
      await pn("(() => { const pre = document.getElementById('code-original'); pre.scrollTop = pre.scrollHeight * 0.6; return 1; })()");
      await sleep(400);
      const oTop = await pn("globalThis.__obRecoverPanel.rowOriginAt('original', 30)");
      const want3 = await pn("globalThis.__obRecoverPanel.mappedOrigin('recovered', " + oTop + ")");
      const tabRec: any = await pn("(() => { const r = document.querySelector('.ed-tab[data-target=recovered]').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()");
      await click(tabRec.x, tabRec.y);
      await sleep(500);
      const rTop = await pn("globalThis.__obRecoverPanel.rowOriginAt('recovered', 30)");
      const rScroll = await pn("Math.round(document.getElementById('code-recovered').scrollTop)");
      out.steps.tabsSync = { oTop, want3, rTop, rScroll };
      check('改进 3：单栏开同步，从原始切到还原时，还原栏顶上显示的就是原始栏顶上那段代码（按原文位置对齐）', typeof oTop === 'number' && oTop > 0 && rTop === want3 && rScroll > 0, out.steps.tabsSync);
      await pn("(() => { document.querySelector('input[name=layout-mode][value=row]').click(); return 1; })()");
      await sleep(400);

      // ── 改进 5：左右布局、开同步：在原始栏搜索，还原栏跳到解码后的同一位置 ──
      const fl5 = out.steps[L].find;
      const q5 = String(await pn("(() => { const rows = document.querySelectorAll('#code-original tr.code-row'); for (let i = rows.length - 40; i > rows.length / 2; i--) { const t = rows[i].querySelector('.line-code').textContent.trim(); if (t.length > 14 && [...document.querySelectorAll('#code-original .line-code')].filter((e) => e.textContent.includes(t.slice(0, 24))).length === 1) return t.slice(0, 24); } return ''; })()"));
      await pn("(() => { document.getElementById('code-original').scrollTop = 0; document.getElementById('code-recovered').scrollTop = 0; return 1; })()");
      await sleep(300);
      const s5: any = await pn(CHAR(L, fl5.doLine, fl5.dCol, true));
      await click(s5.x, s5.y);
      await key('/', 'Slash', 191);
      await b.send('Input.insertText', { text: q5 }, psid);
      await sleep(300);
      await key('Enter', 'Enter', 13);
      await sleep(700);
      const m5: any = await pn("(() => { const m = document.querySelector('#code-original .search-highlight.current'); const pre = document.getElementById('code-original'); const pr = pre.getBoundingClientRect(); const r = m.getBoundingClientRect(); return { dy: Math.round(r.top - pr.top + r.height / 2) }; })()");
      const lo = await pn("globalThis.__obRecoverPanel.rowOriginAt('original', " + m5.dy + ")");
      const want5 = await pn("globalThis.__obRecoverPanel.mappedOrigin('recovered', " + lo + ")");
      const ro = await pn("globalThis.__obRecoverPanel.rowOriginAt('recovered', " + m5.dy + ")");
      await pn("document.getElementById('search-original').focus(); 1");
      await key('Escape', 'Escape', 27);
      out.steps.searchSync = { q5, m5, lo, want5, ro };
      check('改进 5：开着同步时在原始栏搜索，还原栏跟着跳到解码后的同一段代码，与匹配行同高', !!q5 && typeof lo === 'number' && lo > 0 && ro === want5, out.steps.searchSync);

      // ── 用户反馈：搜索时忘了开同步，之后点「同步」再按回车，另一栏要跳到搜索的地方 ──
      {
        const sizeBefore = await pn("(() => { const a = document.getElementById('app'); const v = a.dataset.size; a.dataset.size = 'lg'; return v; })()");
        await sleep(300);
        const syncBtn = async () => pn("(() => { const b = document.getElementById('btn-sync-scroll'); const r = b.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, on: b.getAttribute('aria-pressed') === 'true', shown: r.width > 0 }; })()");
        let sb: any = await syncBtn();
        if (sb.on) { await click(sb.x, sb.y); sb = await syncBtn(); }
        const q6 = String(await pn("(() => { const rows = document.querySelectorAll('#code-original tr.code-row'); const out = []; for (let i = rows.length - 60; i > rows.length / 3 && out.length < 1; i--) { const t = rows[i].querySelector('.line-code').textContent.trim(); const k = t.slice(0, 18); if (t.length > 14 && /^[\w.(]/.test(t) && [...document.querySelectorAll('#code-original .line-code')].filter((e) => e.textContent.includes(k)).length >= 2) out.push(k); } return out[0] || ''; })()"));
        await pn("(() => { document.getElementById('code-original').scrollTop = 0; document.getElementById('code-recovered').scrollTop = 0; return 1; })()");
        await sleep(300);
        const fl6 = out.steps[L].find;
        const s6: any = await pn(CHAR(L, fl6.doLine, fl6.dCol, true));
        await click(s6.x, s6.y);
        await key('/', 'Slash', 191);
        await b.send('Input.insertText', { text: q6 }, psid);
        await sleep(300);
        await key('Enter', 'Enter', 13);
        await sleep(600);
        const MATCH = "(() => { const m = document.querySelector('#code-original .search-highlight.current'); const pre = document.getElementById('code-original'); const pr = pre.getBoundingClientRect(); const r = m.getBoundingClientRect(); return { dy: Math.round(r.top - pr.top + r.height / 2), count: document.getElementById('search-count-original').textContent }; })()";
        const m0: any = await pn(MATCH);
        const lo0 = await pn("globalThis.__obRecoverPanel.rowOriginAt('original', " + m0.dy + ")");
        const ro0 = await pn("globalThis.__obRecoverPanel.rowOriginAt('recovered', " + m0.dy + ")");
        const want0 = await pn("globalThis.__obRecoverPanel.mappedOrigin('recovered', " + lo0 + ")");
        // 想起来了：点「同步」
        sb = await syncBtn();
        await click(sb.x, sb.y);
        await sleep(400);
        const sbOn: any = await syncBtn();
        const focus1 = await pn('document.activeElement && document.activeElement.id');
        const ro1 = await pn("globalThis.__obRecoverPanel.rowOriginAt('recovered', " + m0.dy + ")");
        // 再按回车：下一个匹配，另一栏跟着
        await key('Enter', 'Enter', 13);
        await sleep(600);
        const m2: any = await pn(MATCH);
        const lo2 = await pn("globalThis.__obRecoverPanel.rowOriginAt('original', " + m2.dy + ")");
        const want2 = await pn("globalThis.__obRecoverPanel.mappedOrigin('recovered', " + lo2 + ")");
        const ro2 = await pn("globalThis.__obRecoverPanel.rowOriginAt('recovered', " + m2.dy + ")");
        const sbAfter: any = await syncBtn();
        await pn("document.getElementById('search-original').focus(); 1");
        await key('Escape', 'Escape', 27);
        await pn("document.getElementById('app').dataset.size = " + JSON.stringify(sizeBefore) + '; 1');
        await sleep(300);
        out.steps.syncLater = { q6, sbShown: sb.shown, m0, lo0, ro0, want0, sbOn: sbOn.on, focus1, ro1, m2, lo2, want2, ro2, syncStill: sbAfter.on };
        check('用户反馈：搜索时没开同步（另一栏不动），之后点「同步」：另一栏立即跳到匹配在还原代码里的位置，焦点仍在搜索框；再按回车到下一个匹配，另一栏跟着跳，同步仍开着', !!q6 && sb.shown && ro0 !== want0 && sbOn.on && focus1 === 'search-original' && ro1 === want0 && m2.count !== m0.count && ro2 === want2 && sbAfter.on, out.steps.syncLater);
      }
    }

    // ⑨ 同一个网站：选了第二个文件后刷新页面、再关掉重开 DevTools，都自动选中它（不是第一个）
    // 两个脚本到达的先后不固定：点选的是没被自动选中的那一个
    let PICK_B = ORIGIN + '/pick-b.js';
    const activeTitle = `(() => { const a = document.querySelector('#script-list li.active'); return a ? a.title : null; })()`;
    await b.send('Page.navigate', { url: ORIGIN + '/pick.html' }, pageSid);
    await until(async () => (await pn(`Array.from(document.querySelectorAll('#script-list li')).map((li) => li.title).filter((t) => /pick-[ab]\\.js$/.test(t)).length`)) === 2 ? true : null, 20000);
    const firstAuto = await pn(activeTitle);
    if (firstAuto === PICK_B) PICK_B = ORIGIN + '/pick-a.js';
    await pn(`(() => { const m = Array.from(document.querySelectorAll('#script-list li')).find((li) => li.title === ${JSON.stringify(PICK_B)}); m.click(); return 1; })()`);
    await sleep(800);
    await b.send('Page.navigate', { url: ORIGIN + '/pick.html' }, pageSid);
    const afterReload = await until(async () => { const t = await pn(activeTitle); const n = await pn(`document.querySelectorAll('#script-list li').length`); return n >= 2 && t ? t : null; }, 20000, 300);
    await sleep(1000);
    const afterReloadSettled = await pn(activeTitle);
    // 关掉 DevTools 再打开（新的面板实例）
    await b.send('Target.closeTarget', { targetId: dt.targetId });
    await sleep(1500);
    await b.send('Target.openDevTools', { targetId: page.targetId });
    await sleep(6000);
    const tg2 = await b.send('Target.getTargets');
    const dt2 = tg2.targetInfos.find((t: any) => t.type === 'page' && String(t.url).startsWith('devtools://'));
    const dsid2: string = (await b.send('Target.attachToTarget', { targetId: dt2.targetId, flatten: true })).sessionId;
    await ev(dsid2, SHOW('OB-Recover'));
    await sleep(2500);
    const tg3 = await b.send('Target.getTargets');
    const pt2 = tg3.targetInfos.find((t: any) => String(t.url).indexOf(extId + '/panel.html') >= 0);
    const psid2: string = (await b.send('Target.attachToTarget', { targetId: pt2.targetId, flatten: true })).sessionId;
    const reopened = await until(async () => { const t = await ev(psid2, activeTitle); return t ? t : null; }, 15000, 300);
    out.steps.rememberPick = { firstAuto, afterReload, afterReloadSettled, reopened };
    check('同一网站：刷新页面后自动选中上次分析的文件（不是自动选中的那一个）', !!firstAuto && firstAuto !== PICK_B && afterReloadSettled === PICK_B, { ...out.steps.rememberPick, picked: PICK_B });
    check('同一网站：关掉再打开 DevTools，插件仍选中上次分析的文件', reopened === PICK_B, { ...out.steps.rememberPick, picked: PICK_B });
  } catch (e: any) {
    out.fatal = String(e && e.message ? e.message : e);
    console.log('FATAL ' + out.fatal);
  } finally {
    clearTimeout(watchdog);
    try { b?.close(); } catch { /* ignore */ }
    kill();
    server.close();
    out.finishedAt = new Date().toISOString();
    save();
  }
  const failed = out.checks.filter((c: any) => !c.pass).length + (out.fatal ? 1 : 0);
  console.log('wrote ' + OUT + ' checks ' + out.checks.length + ' failed ' + failed);
  process.exit(failed === 0 ? 0 : 1);
}

main();
