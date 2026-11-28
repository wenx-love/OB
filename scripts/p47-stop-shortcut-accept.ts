// 2026-11-28 · 全局快捷键停止自动捕获的真实 Chromium 验收（用户实测反馈：捕获时 DevTools 一直跳回 Sources，进不了面板停止）。
// 在项目根目录运行：$env:RUN_NO='…'; .\node_modules\.bin\tsx.cmd scripts/p47-stop-shortcut-accept.ts
// 只访问本地受控页 test-pages/stop-shortcut.*：页面每 50 ms 连续调用解码函数，开始自动捕获后持续暂停。
// 系统按键无法经 CDP 模拟：这里核对 Chrome 已注册 stop-capture 命令及其快捷键，并调用与快捷键相同的处理函数 handleStopCommand。
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import process from 'node:process';

const ROOT = process.cwd();
const env = process.env;
const DIST = env.DIST_OVERRIDE || ROOT + '/dist';
const RUN_NO = String(env.RUN_NO || Date.now());
if (!/^[\w-]+$/.test(RUN_NO)) throw new Error('Invalid RUN_NO');
const OUT = ROOT + '/test/acceptance/p47-stop-shortcut-run' + RUN_NO + '.json';
const CHROME = env.CHROME_PATH || 'C:/Users/Administrator/AppData/Local/Google/Chrome/Application/chrome.exe';
const PORT = 9487;
const HTTP = 8797;
const ORIGIN = 'http://127.0.0.1:' + HTTP;
const JS = ORIGIN + '/stop-shortcut.js';
const RESOLVER_RULES = 'MAP * ~NOTFOUND , EXCLUDE 127.0.0.1';
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const sha = (b: any) => createHash('sha256').update(b).digest('hex');
const SHOW = `(async function(){var m=await import('devtools://devtools/bundled/ui/legacy/legacy.js');var iv=m.InspectorView.InspectorView.instance();var id=iv.tabbedPane.tabIds().find(function(x){return x.indexOf('OB-Recover')>=0});await iv.showPanel(id);return iv.tabbedPane.selectedTabId})()`;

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
          const timer = setTimeout(() => { pending.delete(i); rej(new Error('CDP timeout: ' + method)); }, 20000);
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

async function main(): Promise<void> {
  if (existsSync(OUT)) { console.log('REFUSED: output exists ' + OUT); process.exit(2); }
  const out: any = { schema: 'ob-recover.stop-shortcut-accept/1', runNo: RUN_NO, startedAt: new Date().toISOString(), note: 'local controlled page only', dist: {}, checks: [], steps: {} };
  for (const f of ['background.js', 'devtools.js', 'panel.js', 'sandbox.js', 'manifest.json']) out.dist[f] = sha(readFileSync(DIST + '/' + f));
  const save = () => writeFileSync(OUT, JSON.stringify(out, null, 2));
  const check = (name: string, pass: boolean, actual: any) => { out.checks.push({ name, pass, actual }); console.log((pass ? 'PASS ' : 'FAIL ') + name + ' ' + JSON.stringify(actual).slice(0, 300)); save(); };
  save();
  const server = createServer((req: any, res: any) => {
    const name = String(req.url || '/').split('?')[0].replace(/^\/+/, '');
    const file = ROOT + '/test-pages/' + name;
    if (!/^stop-shortcut\.(html|js)$/.test(name) || !existsSync(file)) { res.writeHead(404); res.end('nf'); return; }
    res.writeHead(200, { 'Content-Type': name.endsWith('.js') ? 'text/javascript' : 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(readFileSync(file));
  });
  await new Promise<void>((r, j) => { server.once('error', j); server.listen(HTTP, '127.0.0.1', r); });
  const PROFILE = mkdtempSync((env.TEMP || ROOT) + '/ob-stop-shortcut-');
  const child = spawn(CHROME, ['--remote-debugging-port=' + PORT, '--user-data-dir=' + PROFILE, '--no-first-run', '--no-default-browser-check',
    '--disable-gpu', '--window-size=1600,1000', '--host-resolver-rules=' + RESOLVER_RULES, '--enable-unsafe-extension-debugging', 'about:blank'], { stdio: 'ignore', windowsHide: true });
  const kill = () => { if (child.pid && child.exitCode === null) { try { execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' }); } catch { /* gone */ } } };
  const watchdog = setTimeout(() => { out.abortedBy = 'global cap 5min'; save(); kill(); process.exit(3); }, 5 * 60000);
  let b: any;
  try {
    let ver: any = null;
    for (let i = 0; i < 80 && !ver; i++) { try { ver = await (await fetch('http://127.0.0.1:' + PORT + '/json/version', { signal: AbortSignal.timeout(2000) })).json(); } catch { await sleep(300); } }
    if (!ver) throw new Error('browser debug port unreachable');
    out.browser = ver.Browser;
    b = await connect(ver.webSocketDebuggerUrl);
    const extId: string = (await b.send('Extensions.loadUnpacked', { path: DIST })).id;
    await sleep(1500);
    const page = await b.send('Target.createTarget', { url: 'about:blank' });
    await sleep(800);
    const pageSid: string = (await b.send('Target.attachToTarget', { targetId: page.targetId, flatten: true })).sessionId;
    await b.send('Target.openDevTools', { targetId: page.targetId });
    await sleep(6000);
    const ev = async (sid: string, expression: string, ms = 10000) => {
      const r: any = await Promise.race([b.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true, userGesture: true }, sid), sleep(ms).then(() => ({ timeout: true }))]);
      if (r.timeout) return { timeout: true };
      return r.exceptionDetails ? { error: r.exceptionDetails.text } : r.result.value;
    };
    const until = async (fn: () => Promise<any>, ms = 15000, stepMs = 300): Promise<any> => {
      const t0 = Date.now();
      while (Date.now() - t0 < ms) { let v: any = null; try { v = await fn(); } catch { v = null; } if (v) return v; await sleep(stepMs); }
      return null;
    };
    const tg0 = await b.send('Target.getTargets');
    const dt = tg0.targetInfos.find((t: any) => t.type === 'page' && String(t.url).startsWith('devtools://'));
    const dsid: string = (await b.send('Target.attachToTarget', { targetId: dt.targetId, flatten: true })).sessionId;
    await ev(dsid, SHOW);
    await sleep(2500);
    const tg1 = await b.send('Target.getTargets');
    const pt = tg1.targetInfos.find((t: any) => String(t.url).indexOf(extId + '/panel.html') >= 0);
    const psid: string = (await b.send('Target.attachToTarget', { targetId: pt.targetId, flatten: true })).sessionId;
    const sw = tg1.targetInfos.find((t: any) => t.type === 'service_worker' && String(t.url).indexOf(extId + '/background.js') >= 0);
    const swSid: string = (await b.send('Target.attachToTarget', { targetId: sw.targetId, flatten: true })).sessionId;
    const pn = (expr: string) => ev(psid, expr);

    // Chrome 已注册命令与快捷键
    const cmds = await ev(swSid, 'new Promise(function (r) { chrome.commands.getAll(r); })');
    const cmd = Array.isArray(cmds) ? cmds.find((c: any) => c.name === 'stop-capture') : null;
    out.steps.commands = cmds;
    check('Chrome 已注册 stop-capture 命令，并分配了快捷键', !!cmd && typeof cmd.shortcut === 'string' && cmd.shortcut.length > 0, cmd);
    const hint = await until(async () => { const t = await pn(`document.getElementById('cap-hint').textContent`); return typeof t === 'string' && cmd && t.includes(cmd.shortcut) ? t : null; }, 5000);
    check('面板捕获提示里显示实际生效的快捷键', !!hint, hint);

    // 连接、加载页面、选中脚本、开始自动捕获
    await pn(`document.getElementById('btn-rt-connect').click();1`);
    await until(async () => { const t = await pn(`document.getElementById('rt-debugger-status').textContent`); return typeof t === 'string' && t !== '未连接' && !/连接中/.test(t) ? t : null; }, 20000);
    await b.send('Page.navigate', { url: ORIGIN + '/stop-shortcut.html' }, pageSid);
    await until(async () => (await pn(`Array.from(document.querySelectorAll('#script-list li')).filter(li => li.title === ${JSON.stringify(JS)}).length`)) === 1 ? true : null, 20000);
    await pn(`(() => { const m = Array.from(document.querySelectorAll('#script-list li')).find(li => li.title === ${JSON.stringify(JS)}); if (m && !m.classList.contains('active')) m.click(); return 1; })()`);
    const analysed = await until(async () => { const r = await pn(`JSON.stringify(globalThis.__obRecoverPanel.resolveSelected())`); return typeof r === 'string' && /"kind":"ok"/.test(r) ? r : null; }, 30000, 500);
    check('选中脚本并完成静态分析', !!analysed, analysed);
    const tabId = await pn('chrome.devtools.inspectedWindow.tabId');
    await pn(`document.querySelector('.dock-tab[data-pane=capture]').click();1`);
    await pn(`document.getElementById('btn-cap-start').click();1`);
    const state = (full = false) => ev(swSid, `(function(){var s=globalThis.__obRecoverTest.getCaptureState(${tabId});return s?{active:s.active,breakpoints:s.breakpoints,hits:s.stats&&s.stats.hits,pauses:s.stats&&s.stats.pauses}:null})()`);
    const running = await until(async () => { const s: any = await state(); return s && s.active && s.breakpoints > 0 && s.hits > 50 ? s : null; }, 30000, 500);
    check('自动捕获在进行，页面在持续命中断点', !!running, running);

    // 与快捷键相同的处理
    const stopped = await ev(swSid, `globalThis.__obRecoverTest.handleStopCommand('stop-capture')`, 30000);
    out.steps.stoppedTabs = stopped;
    check('快捷键处理停止了这个标签页的捕获', Array.isArray(stopped) && stopped.includes(tabId), stopped);
    const after: any = await state();
    check('捕获已停止，扩展的断点全部移除', !!after && after.active === false && after.breakpoints === 0, after);
    await sleep(2000);
    const later: any = await state();
    check('停止后命中数不再增长（页面不再被暂停）', !!later && later.hits === after.hits, { after, later });
    const calls1 = await ev(pageSid, 'window.stopShortcutCalls', 5000);
    await sleep(1000);
    const calls2 = await ev(pageSid, 'window.stopShortcutCalls', 5000);
    check('页面恢复正常运行（业务循环继续，求值不再卡住）', typeof calls1 === 'number' && typeof calls2 === 'number' && calls2 > calls1, { calls1, calls2 });
    const panelState = await until(async () => { const t = await pn(`document.getElementById('cap-status').textContent`); return typeof t === 'string' && !/正在捕获/.test(t) ? t : null; }, 5000);
    check('面板状态同步为已停止', !!panelState, panelState);
    const logged = await pn(`document.getElementById('runtime-log').textContent.includes('已用快捷键停止自动捕获')`);
    check('面板日志里写明是快捷键停止的', logged === true, logged);
    const none = await ev(swSid, `globalThis.__obRecoverTest.handleStopCommand('stop-capture')`, 10000);
    check('没有进行中的捕获时再按一次快捷键，什么也不做', Array.isArray(none) && none.length === 0, none);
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
