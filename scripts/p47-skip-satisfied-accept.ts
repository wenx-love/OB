// 2026-11-28 · 「同一调用点观测够了就不再暂停」的真实 Chromium 验收（用户实测：翻一页就有几千次暂停，越来越卡）。
// 在项目根目录运行：RUN_NO=… npx tsx scripts/p47-skip-satisfied-accept.ts
// 受控页 test-pages/stop-shortcut.*：每 50 ms 连续调用 20 次 biz()，biz 里经别名调用解码函数 3 次。
// 预期：3 个调用点各观测 5 次（引擎默认 satisfiedObservations）后断点改为条件断点，暂停次数停止增长，页面照常运行；记录与替换前检查正常。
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
const OUT = ROOT + '/test/acceptance/p47-skip-satisfied-run' + RUN_NO + '.json';
const CHROME = env.CHROME_PATH || 'C:/Users/Administrator/AppData/Local/Google/Chrome/Application/chrome.exe';
const PORT = 9489;
const HTTP = 8799;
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
  const out: any = { schema: 'ob-recover.skip-satisfied-accept/1', runNo: RUN_NO, startedAt: new Date().toISOString(), note: 'local controlled page only', dist: {}, checks: [], steps: {} };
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

    // 观测够了之后暂停次数应当停止增长，页面继续运行
    const fullState = () => ev(swSid, `(function(){var s=globalThis.__obRecoverTest.getCaptureState(${tabId});return s?{active:s.active,breakpoints:s.breakpoints,hits:s.stats.hits,pauses:s.stats.pauses,satisfiedSites:s.stats.satisfiedSites||0,records:s.captures.filter(function(c){return c.captureStatus==='success'}).map(function(c){return {args:c.arguments.map(function(a){return a.value}),ret:c.returnValue&&c.returnValue.value,count:c.count,locations:c.callLocations.length}})}:null})()`);
    const settled = await until(async () => { const s: any = await fullState(); return s && s.satisfiedSites >= 3 ? s : null; }, 60000, 1000);
    check('biz 里 3 个调用点都观测够（各 5 次一致），改成了条件断点', !!settled && settled.satisfiedSites >= 3 && settled.breakpoints > 0, settled && { satisfiedSites: settled.satisfiedSites, breakpoints: settled.breakpoints, hits: settled.hits, pauses: settled.pauses });
    await sleep(1500);
    const s1: any = await fullState();
    const c1 = await ev(pageSid, 'window.stopShortcutCalls', 5000);
    await sleep(3000);
    const s2: any = await fullState();
    const c2 = await ev(pageSid, 'window.stopShortcutCalls', 5000);
    out.steps.window = { s1: s1 && { hits: s1.hits, pauses: s1.pauses }, s2: s2 && { hits: s2.hits, pauses: s2.pauses }, c1, c2 };
    check('之后 3 秒里暂停次数不再增长', !!s1 && !!s2 && s2.pauses === s1.pauses, out.steps.window);
    check('页面照常运行：3 秒里业务循环继续调用解码函数', typeof c1 === 'number' && typeof c2 === 'number' && c2 - c1 > 100, { c1, c2 });
    const recs = s2 ? s2.records : [];
    out.steps.records = recs;
    const byArgs = (a: number, k: string) => recs.find((r: any) => r.args[0] === a && r.args[1] === k);
    check('三个调用点各有至少 5 次一致观测的记录（判定够了到断点重设完成之间还会多观测几次）', [byArgs(1, '!'), byArgs(2, '?'), byArgs(3, '#')].every((r: any) => r && r.count >= 5), recs);
    check('捕获仍在进行（只是不再为观测够的调用点暂停）', !!s2 && s2.active === true, s2 && { active: s2.active });
    await pn(`document.getElementById('btn-cap-stop').click();1`);
    await sleep(1500);
    await pn(`document.getElementById('btn-cap-dryrun').click();1`);
    const dry = await until(async () => { const t = await pn(`(() => { const d = document.getElementById('cap-dryrun'); return d.hidden ? null : d.textContent; })()`); return typeof t === 'string' && /可替换候选/.test(t) ? t : null; }, 20000);
    out.steps.dryRun = dry;
    console.log('INFO dry-run: ' + String(dry).slice(0, 300));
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
