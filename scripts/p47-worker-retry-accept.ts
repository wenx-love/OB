// 任务 B：真实 DevTools 面板中的分析 Worker 故障与重试。
// 在项目根目录运行：RUN_NO=<编号> .\node_modules\.bin\tsx.cmd scripts/p47-worker-retry-accept.ts
//
// 判据全部在 Codex 写的探针 scripts/p47-panel-worker-retry-probe.js 里，本脚本只负责启动与收集：
//   1. scripts/p47-worker-retry-fixture.mjs 复制 dist/ 为一次性扩展：第一个分析 Worker 对受控脚本抛出原生错误，
//      之后的 Worker 加载未修改的生产文件；
//   2. 先让被检查页打开受控页，再打开 DevTools、切到 OB-Recover 面板（探针在面板 load 时运行，只对受控页生效）；
//   3. 读取面板中 #p47-worker-evidence 的结果，写入 test/acceptance/p47-worker-retry-run<RUN_NO>.json。
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import path from 'node:path';
import process from 'node:process';

const ROOT = process.cwd();
const env = process.env;
const RUN_NO = String(env.RUN_NO || Date.now());
if (!/^[\w-]+$/.test(RUN_NO)) throw new Error('Invalid RUN_NO');
const OUT = ROOT + '/test/acceptance/p47-worker-retry-run' + RUN_NO + '.json';
const CHROME = env.CHROME_PATH || 'C:/Users/Administrator/AppData/Local/Google/Chrome/Application/chrome.exe';
const PORT = 9483;
const HTTP = 8793;
const PAGE = 'http://127.0.0.1:' + HTTP + '/unified-view.html';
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
  const T0 = Date.now();
  const fixtureDir = path.join(mkdtempSync((env.TEMP || ROOT) + '/ob-worker-retry-'), 'fixture');
  const fx = JSON.parse(execFileSync(process.execPath, [ROOT + '/scripts/p47-worker-retry-fixture.mjs', fixtureDir], { encoding: 'utf8' }).trim().split('\n').pop()!);
  const out: any = {
    schema: 'ob-recover.worker-retry-accept/1', runNo: RUN_NO, startedAt: new Date(T0).toISOString(),
    note: 'local controlled page only; probe and pass criteria: scripts/p47-panel-worker-retry-probe.js (Codex)',
    dist: {} as Record<string, string>, productionWorker: fx.asset,
    probe: sha(readFileSync(ROOT + '/scripts/p47-panel-worker-retry-probe.js')),
    steps: [] as any[],
  };
  for (const f of ['background.js', 'devtools.js', 'panel.js', 'sandbox.js', 'assets/' + fx.asset]) out.dist[f] = sha(readFileSync(ROOT + '/dist/' + f));
  const save = () => writeFileSync(OUT, JSON.stringify(out, null, 2) + '\n');
  const log = (name: string, value: any) => { out.steps.push({ t: Date.now() - T0, name, value }); save(); };
  save();

  const server = createServer((req: any, res: any) => {
    const name = String(req.url || '/').split('?')[0].replace(/^\/+/, '');
    if (name !== 'unified-view.html' && name !== 'unified-view.js') { res.writeHead(404); res.end('nf'); return; }
    res.writeHead(200, { 'Content-Type': name.endsWith('.js') ? 'text/javascript' : 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(readFileSync(path.join(fixtureDir, name)));
  });
  await new Promise<void>((r, j) => { server.once('error', j); server.listen(HTTP, '127.0.0.1', r); });
  const PROFILE = mkdtempSync((env.TEMP || ROOT) + '/ob-worker-retry-profile-');
  const child = spawn(CHROME, ['--remote-debugging-port=' + PORT, '--user-data-dir=' + PROFILE, '--no-first-run', '--no-default-browser-check',
    '--disable-gpu', '--window-size=1600,1000', '--host-resolver-rules=' + RESOLVER_RULES, '--enable-unsafe-extension-debugging', 'about:blank'], { stdio: 'ignore', windowsHide: true });
  const kill = () => { if (child.pid && child.exitCode === null) { try { execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' }); } catch { /* gone */ } } };
  const watchdog = setTimeout(() => { out.abortedBy = 'global cap 4min'; save(); kill(); process.exit(3); }, 4 * 60000);
  let b: any;
  try {
    let ver: any = null;
    for (let i = 0; i < 80 && !ver; i++) {
      try { ver = await (await fetch('http://127.0.0.1:' + PORT + '/json/version', { signal: AbortSignal.timeout(2000) })).json(); } catch { await sleep(300); }
    }
    if (!ver) throw new Error('browser debug port unreachable');
    out.browser = ver.Browser;
    b = await connect(ver.webSocketDebuggerUrl);
    await b.send('Target.setDiscoverTargets', { discover: true });
    const extId: string = (await b.send('Extensions.loadUnpacked', { path: fx.extension })).id;
    await sleep(1500);
    const page = await b.send('Target.createTarget', { url: PAGE });
    await sleep(1500);
    await b.send('Target.openDevTools', { targetId: page.targetId });
    await sleep(6000);
    const tg0 = await b.send('Target.getTargets');
    const dt = tg0.targetInfos.find((t: any) => t.type === 'page' && String(t.url).startsWith('devtools://'));
    const dsid: string = (await b.send('Target.attachToTarget', { targetId: dt.targetId, flatten: true })).sessionId;
    log('show-panel', (await b.send('Runtime.evaluate', { expression: SHOW, awaitPromise: true, returnByValue: true }, dsid)).result?.value);
    await sleep(2500);
    const tg1 = await b.send('Target.getTargets');
    const pt = tg1.targetInfos.find((t: any) => String(t.url).indexOf(extId + '/panel.html') >= 0);
    if (!pt) throw new Error('panel target not found');
    const psid: string = (await b.send('Target.attachToTarget', { targetId: pt.targetId, flatten: true })).sessionId;
    const read = async () => (await b.send('Runtime.evaluate', { expression: `(document.getElementById('p47-worker-evidence')||{}).textContent||''`, returnByValue: true }, psid)).result.value as string;
    let evidence = '';
    for (const t = Date.now(); Date.now() - t < 90000 && !evidence; await sleep(500)) evidence = await read();
    if (!evidence) throw new Error('probe produced no evidence within 90s');
    out.result = JSON.parse(evidence);
    out.pass = out.result.pass === true;
  } catch (e: any) {
    out.fatal = String(e?.message || e);
    out.pass = false;
  } finally {
    clearTimeout(watchdog);
    out.finishedAt = new Date().toISOString();
    save();
    try { b?.close(); } catch { /* closed */ }
    server.close();
    kill();
  }
  console.log((out.pass ? 'PASS' : 'FAIL') + ' worker retry ' + JSON.stringify(out.fatal ?? { sourceHash: out.result?.sourceHash, ready: out.result?.ready, error: out.result?.error }));
  for (const r of out.result?.rows ?? []) console.log('  ' + JSON.stringify(r).slice(0, 300));
  console.log('wrote ' + OUT);
  process.exitCode = out.pass ? 0 : 1;
}

void main();
