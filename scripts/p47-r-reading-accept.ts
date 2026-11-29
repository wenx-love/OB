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
    const crow: any = await pn(CHAR('code-recovered', out.steps['code-recovered'].find.doLine + 1, 12, false));
    await click(crow.x, crow.y);
    await pn(`(() => { const pre = document.getElementById('code-recovered'); const text = [...pre.querySelectorAll('.line-code')].map((e) => e.textContent).join('\\n'); globalThis.__obRecoverPanel.renderPaneForTest('recovered', text); return 1; })()`);
    await sleep(300);
    const sr1: any = await pn(SEARCH_STATE);
    out.steps.searchKeep = { sr0, sr1 };
    check('搜索后点代码、右栏重新渲染：搜索框仍开着，高亮数不变，不跳到第一个匹配', sr0.searching && sr0.marks > 0 && sr1.searching && sr1.marks === sr0.marks && Math.abs(sr1.top - sr0.top) <= 2, { sr0, sr1 });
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
