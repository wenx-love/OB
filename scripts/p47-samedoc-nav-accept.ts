// J（Opus 代 Codex）· 面板在同文档导航后保留脚本列表的真实 Chromium 验收。
// 在项目根目录运行：$env:RUN_NO='…'; .\node_modules\.bin\tsx.cmd scripts/p47-samedoc-nav-accept.ts
// 起因：L1 j-20261128-04 点「下一页」是 history.pushState（同一文档），面板在 chrome.devtools.network.onNavigated 里清空了脚本列表，
// 运行器因此在面板内预检之前停止。只访问本地受控页（其他主机一律解析失败）。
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
const OUT = ROOT + '/test/acceptance/p47-samedoc-nav-run' + RUN_NO + '.json';
const CHROME = env.CHROME_PATH || 'C:/Users/Administrator/AppData/Local/Google/Chrome/Application/chrome.exe';
const PORT = 9484;
const HTTP = 8794;
const ORIGIN = 'http://127.0.0.1:' + HTTP;
const JS = ORIGIN + '/samedoc-nav.js';
const RESOLVER_RULES = 'MAP * ~NOTFOUND , EXCLUDE 127.0.0.1';
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const sha = (b: any) => createHash('sha256').update(b).digest('hex');
const SHOW = `(async function(){var m=await import('devtools://devtools/bundled/ui/legacy/legacy.js');var iv=m.InspectorView.InspectorView.instance();var id=iv.tabbedPane.tabIds().find(function(x){return x.indexOf('OB-Recover')>=0});await iv.showPanel(id);return iv.tabbedPane.selectedTabId})()`;
const LIST = `(() => { const rows = Array.from(document.querySelectorAll('#script-list li')); const m = rows.filter(li => li.title === ${JSON.stringify(JS)}); return { rows: rows.length, matches: m.length, active: m.length === 1 && m[0].classList.contains('active'), marked: m.length === 1 && m[0].dataset.accMark === '1' }; })()`;
const SELECT = `(() => { const m = Array.from(document.querySelectorAll('#script-list li')).find(li => li.title === ${JSON.stringify(JS)}); if (m && !m.classList.contains('active')) m.click(); return !!m; })()`;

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
  const out: any = { schema: 'ob-recover.samedoc-nav-accept/1', runNo: RUN_NO, startedAt: new Date().toISOString(), note: 'local controlled page only; non-local hosts unresolvable', dist: {}, checks: [] };
  for (const f of ['background.js', 'devtools.js', 'panel.js', 'sandbox.js']) out.dist[f] = sha(readFileSync(DIST + '/' + f));
  const save = () => writeFileSync(OUT, JSON.stringify(out, null, 2));
  const check = (name: string, pass: boolean, actual: any) => { out.checks.push({ name, pass, actual }); console.log((pass ? 'PASS ' : 'FAIL ') + name + ' ' + JSON.stringify(actual)); save(); };
  save();
  const server = createServer((req: any, res: any) => {
    const name = String(req.url || '/').split('?')[0].split('#')[0].replace(/^\/+/, '');
    const file = ROOT + '/test-pages/' + name;
    if (!/^samedoc-nav\.(html|js)$/.test(name) || !existsSync(file)) { res.writeHead(404); res.end('nf'); return; }
    res.writeHead(200, { 'Content-Type': name.endsWith('.js') ? 'text/javascript' : 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(readFileSync(file));
  });
  await new Promise<void>((r, j) => { server.once('error', j); server.listen(HTTP, '127.0.0.1', r); });
  const PROFILE = mkdtempSync((env.TEMP || ROOT) + '/ob-samedoc-accept-');
  const child = spawn(CHROME, ['--remote-debugging-port=' + PORT, '--user-data-dir=' + PROFILE, '--no-first-run', '--no-default-browser-check',
    '--disable-gpu', '--window-size=1600,1000', '--host-resolver-rules=' + RESOLVER_RULES, '--enable-unsafe-extension-debugging', 'about:blank'], { stdio: 'ignore', windowsHide: true });
  const kill = () => { if (child.pid && child.exitCode === null) { try { execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' }); } catch { /* gone */ } } };
  const watchdog = setTimeout(() => { out.abortedBy = 'global cap 4min'; save(); kill(); process.exit(3); }, 4 * 60000);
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
    await b.send('Page.enable', {}, pageSid);
    await b.send('Target.openDevTools', { targetId: page.targetId });
    await sleep(6000);
    const tg0 = await b.send('Target.getTargets');
    const dt = tg0.targetInfos.find((t: any) => t.type === 'page' && String(t.url).startsWith('devtools://'));
    const dsid: string = (await b.send('Target.attachToTarget', { targetId: dt.targetId, flatten: true })).sessionId;
    await b.send('Runtime.evaluate', { expression: SHOW, awaitPromise: true, returnByValue: true }, dsid);
    await sleep(2500);
    const tg1 = await b.send('Target.getTargets');
    const pt = tg1.targetInfos.find((t: any) => String(t.url).indexOf(extId + '/panel.html') >= 0);
    const psid: string = (await b.send('Target.attachToTarget', { targetId: pt.targetId, flatten: true })).sessionId;
    const ev = async (sid: string, expression: string) => { const r = await b.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, sid); return r.exceptionDetails ? { error: r.exceptionDetails.text } : r.result.value; };
    const waitList = async (pred: (x: any) => boolean, ms: number) => { const t0 = Date.now(); let x: any = null; while (Date.now() - t0 < ms) { x = await ev(psid, LIST); if (pred(x)) return x; await sleep(500); } return x; };

    await b.send('Page.navigate', { url: ORIGIN + '/samedoc-nav.html' }, pageSid);
    const loaded = await waitList((x) => x?.matches === 1, 20000);
    check('首次加载：脚本出现在列表里', loaded?.matches === 1, loaded);
    await ev(psid, SELECT);
    const selected = await ev(psid, LIST);
    check('选中目标脚本', selected?.active === true, selected);
    await ev(pageSid, `history.pushState({ page: 2 }, '', '?page=2'); location.href`);
    await sleep(3000);
    const afterPush = await ev(psid, LIST);
    check('pushState 之后：列表和选中都保留（同一文档，脚本没变）', afterPush?.matches === 1 && afterPush.active === true, afterPush);
    await ev(pageSid, `location.hash = 'p3'; location.href`);
    await sleep(3000);
    const afterHash = await ev(psid, LIST);
    check('修改 hash 之后：列表和选中都保留', afterHash?.matches === 1 && afterHash.active === true, afterHash);
    // 刷新前给旧的列表行打标记：刷新后如果还是同一个元素，说明列表没有按新文档重建
    await ev(psid, `(() => { const m = Array.from(document.querySelectorAll('#script-list li')).find(li => li.title === ${JSON.stringify(JS)}); if (m) m.dataset.accMark = '1'; return !!m; })()`);
    await b.send('Page.reload', { ignoreCache: true }, pageSid);
    const rebuilt = await waitList((x) => x?.matches === 1 && x.marked === false, 20000);
    check('真正刷新之后：列表按新文档重建（旧的列表行被清除，新文档的脚本重新进入）', rebuilt?.matches === 1 && rebuilt.marked === false, rebuilt);
    out.navigationLog = await ev(psid, 'globalThis.__obRecoverPanel.getNavigationLog()');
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
