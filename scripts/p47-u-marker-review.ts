// U 行独立复核补充：断点标记在屏幕外分块中的定位。
// 运行：RUN_NO=20261129-U-marker npx tsx scripts/p47-u-marker-review.ts
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, existsSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import process from 'node:process';

const ROOT = process.cwd();
const env = process.env;
const DIST = env.DIST_OVERRIDE || ROOT + '/dist';
const RUN_NO = String(env.RUN_NO || Date.now());
if (!/^[\w-]+$/.test(RUN_NO)) throw new Error('Invalid RUN_NO');
const OUT = ROOT + '/test/acceptance/p47-u-marker-review-run' + RUN_NO + '.json';
const CHROME = env.CHROME_PATH || 'C:/Users/Administrator/AppData/Local/Google/Chrome/Application/chrome.exe';
const PORT = 9499;
const HTTP = 8809;
const ORIGIN = 'http://127.0.0.1:' + HTTP;
const JS = ORIGIN + '/u-chunk.js';
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const sha = (b: any) => createHash('sha256').update(b).digest('hex');
const FE = 'devtools://devtools/bundled/';
const SHOW = (p: string) => `(async function(p){var m=await import('${FE}ui/legacy/legacy.js');var iv=m.InspectorView.InspectorView.instance();var id=iv.tabbedPane.tabIds().find(function(x){return x.indexOf(p)>=0});if(!id)return {error:'no tab '+p};await iv.showPanel(id);return {selected:iv.tabbedPane.selectedTabId}})(${JSON.stringify(p)})`;
const DM = `var sdk=await import('${FE}core/sdk/sdk.js');var tm=sdk.TargetManager.TargetManager.instance();var tg=tm.primaryPageTarget();var dm=tg&&tg.model(sdk.DebuggerModel.DebuggerModel);`;
const FE_STATE = `(async function(){${DM}var d=dm&&dm.debuggerPausedDetails();var top=d&&d.callFrames&&d.callFrames[0];var loc=top&&top.location();return {paused:!!(dm&&dm.isPaused()),top:top?{fn:top.functionName,line:loc.lineNumber,col:loc.columnNumber}:null}})()`;
const FE_RESUME = `(async function(){${DM}if(!dm)return {error:'no debugger model'};await dm.resume();return {ok:true}})()`;
const SET_BP = (url: string, line: number) => `(async function(url,line){var ws=await import('${FE}models/workspace/workspace.js');var u=ws.Workspace.WorkspaceImpl.instance().uiSourceCodes().find(function(x){return x.url()===url});if(!u)return {error:'uiSourceCode not found: '+url};var bpm=await import('${FE}models/breakpoints/breakpoints.js');var m=bpm.BreakpointManager.BreakpointManager.instance();var origin=(bpm.BreakpointManager.BreakpointOrigin||{}).USER_ACTION;await m.setBreakpoint(u,line,undefined,'',true,false,origin);return {ok:true}})(${JSON.stringify(url)},${line})`;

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
          const timer = setTimeout(() => { pending.delete(i); rej(new Error('CDP timeout: ' + method)); }, 30000);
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

const LINES: string[] = [];
for (let i = 0; i < 850; i++) LINES.push('var v' + i + ' = ' + i + ';');
LINES.push('function trigger() {');
LINES.push('  return v849;');
LINES.push('}');
for (let i = 850; i < 1000; i++) LINES.push('var w' + i + ' = ' + i + ';');
const SCRIPT = LINES.join('\n');

async function main(): Promise<void> {
  if (existsSync(OUT)) { console.log('REFUSED: output exists ' + OUT); process.exit(2); }
  const out: any = { schema: 'ob-recover.u-marker-review/1', runNo: RUN_NO, startedAt: new Date().toISOString(), dist: {}, checks: [], steps: {} };
  for (const f of ['background.js', 'devtools.js', 'panel.js', 'sandbox.js']) out.dist[f] = sha(readFileSync(DIST + '/' + f));
  const save = () => writeFileSync(OUT, JSON.stringify(out, null, 2));
  const check = (name: string, pass: boolean, actual: any) => { out.checks.push({ name, pass, actual }); console.log((pass ? 'PASS ' : 'FAIL ') + name + ' ' + JSON.stringify(actual).slice(0, 500)); save(); };
  save();
  const server = createServer((req: any, res: any) => {
    const name = String(req.url || '/').split('?')[0].replace(/^\/+/, '');
    if (name === 'u-chunk.html') { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end('<!doctype html><meta charset="utf-8"><script src="/u-chunk.js"></script>'); return; }
    if (name === 'u-chunk.js') { res.writeHead(200, { 'Content-Type': 'text/javascript' }); res.end(SCRIPT); return; }
    res.writeHead(404); res.end('nf');
  });
  await new Promise<void>((r, j) => { server.once('error', j); server.listen(HTTP, '127.0.0.1', r); });
  const PROFILE = mkdtempSync((env.TEMP || ROOT) + '/ob-u-marker-');
  const child = spawn(CHROME, ['--remote-debugging-port=' + PORT, '--user-data-dir=' + PROFILE, '--no-first-run', '--no-default-browser-check',
    '--disable-gpu', '--window-size=1600,1000', '--enable-unsafe-extension-debugging', 'about:blank'], { stdio: 'ignore', windowsHide: true });
  const kill = () => { if (child.pid && child.exitCode === null) { try { execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' }); } catch { /* gone */ } } };
  const watchdog = setTimeout(() => { out.abortedBy = 'global cap 5min'; save(); kill(); process.exit(3); }, 5 * 60000);
  let b: any;
  try {
    let ver: any = null;
    for (let i = 0; i < 80 && !ver; i++) { try { ver = await (await fetch('http://127.0.0.1:' + PORT + '/json/version', { signal: AbortSignal.timeout(2000) })).json(); } catch { await sleep(300); } }
    if (!ver) throw new Error('browser debug port unreachable');
    b = await connect(ver.webSocketDebuggerUrl);
    const extId: string = (await b.send('Extensions.loadUnpacked', { path: DIST })).id;
    await sleep(1200);
    const page = await b.send('Target.createTarget', { url: 'about:blank' });
    await sleep(600);
    const pageSid: string = (await b.send('Target.attachToTarget', { targetId: page.targetId, flatten: true })).sessionId;
    await b.send('Page.enable', {}, pageSid);
    await b.send('Target.openDevTools', { targetId: page.targetId });
    await sleep(5000);
    const tg0 = await b.send('Target.getTargets');
    const dt = tg0.targetInfos.find((t: any) => t.type === 'page' && String(t.url).startsWith('devtools://'));
    if (!dt) throw new Error('devtools target not found');
    const dsid: string = (await b.send('Target.attachToTarget', { targetId: dt.targetId, flatten: true })).sessionId;
    const ev = async (sid: string, expression: string, ms = 30000) => {
      const r: any = await Promise.race([b.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true, userGesture: true }, sid), sleep(ms).then(() => ({ timeout: true }))]);
      if (r.timeout) return { timeout: true };
      return r.exceptionDetails ? { error: r.exceptionDetails.text + ' ' + String(r.exceptionDetails.exception?.description ?? '').slice(0, 200) } : r.result.value;
    };
    const until = async (fn: () => Promise<any>, ms = 20000, stepMs = 300): Promise<any> => {
      const t0 = Date.now();
      while (Date.now() - t0 < ms) { let v: any = null; try { v = await fn(); } catch { v = null; } if (v) return v; await sleep(stepMs); }
      return null;
    };
    await ev(dsid, SHOW('OB-Recover'));
    await sleep(2000);
    const pt: any = await until(async () => {
      const tg = await b.send('Target.getTargets');
      return tg.targetInfos.find((t: any) => String(t.url).indexOf(extId + '/panel.html') >= 0) || null;
    }, 15000, 300);
    if (!pt) throw new Error('panel target not found');
    const psid: string = (await b.send('Target.attachToTarget', { targetId: pt.targetId, flatten: true })).sessionId;
    const pn = (expr: string, ms = 15000) => ev(psid, expr, ms);
    await pn(`document.getElementById('btn-rt-connect').click();1`);
    await until(async () => { const t = await pn(`document.getElementById('rt-debugger-status').textContent`); return typeof t === 'string' && t !== '未连接' && !/连接中/.test(t) ? t : null; }, 20000);
    await b.send('Page.navigate', { url: ORIGIN + '/u-chunk.html' }, pageSid);
    await until(async () => (await pn(`Array.from(document.querySelectorAll('#script-list li')).filter(li => li.title === ${JSON.stringify(JS)}).length`)) === 1 ? true : null, 20000);
    await pn(`(() => { const m = Array.from(document.querySelectorAll('#script-list li')).find(li => li.title === ${JSON.stringify(JS)}); if (m && !m.classList.contains('active')) m.click(); return 1; })()`);
    const rendered = await until(async () => { const r: any = await pn(`({ rows: document.querySelectorAll('#code-original .code-row').length, chunks: document.querySelectorAll('#code-original .code-chunk').length, top: document.getElementById('code-original').scrollTop })`); return r && r.rows >= 1000 ? r : null; }, 30000, 500);
    out.steps.rendered = rendered;
    check('长脚本在左栏分块渲染，初始滚到文件开头', !!rendered && rendered.rows >= 1000 && rendered.chunks > 1, rendered);
    out.steps.showBeforePause = await ev(dsid, SHOW('OB-Recover'));
    await sleep(600);
    const bp = await ev(dsid, SET_BP(JS, 851));
    out.steps.setBreakpoint = bp;
    await sleep(500);
    const trigger = await ev(pageSid, 'setTimeout(function(){ window.trigger(); }, 0); 1', 5000);
    out.steps.trigger = trigger;
    const paused = await until(async () => { const s: any = await ev(dsid, FE_STATE, 5000); return s && s.paused && s.top && s.top.line === 851 ? s : null; }, 15000, 100);
    check('页面停在屏幕外分块里的断点（第 850 行）', !!paused, paused);
    const show2 = await ev(dsid, SHOW('OB-Recover'));
    await sleep(1000);
    out.steps.show2 = show2;
    out.steps.visiblePane = await pn(`({ oh: document.getElementById('code-original').clientHeight, rh: document.getElementById('code-recovered').clientHeight, active: document.activeElement && document.activeElement.id, tab: document.querySelector('#code-panels')?.dataset?.layout })`);
    await pn(`(function(){ const b=document.getElementById('btn-layout-mode'); if(b){ b.click(); setTimeout(function(){ b.click(); }, 100); } return 1; })()`);
    await sleep(600);
    const markRaw = await pn(`(() => { const pre = document.getElementById('code-original'); const row = pre.querySelector('tr.code-row.pause-line'); const pr = pre.getBoundingClientRect(); const rr = row && row.getBoundingClientRect(); return { line: row ? Number(row.dataset.ln) : null, visible: !!rr && rr.top >= pr.top && rr.bottom <= pr.bottom, scrollTop: Math.round(pre.scrollTop), chunks: pre.querySelectorAll('.code-chunk').length, rows: pre.querySelectorAll('tr.code-row').length, pause: globalThis.__obRecoverPanel?.getPauseDebug?.() }; })()`);
    out.steps.markRaw = markRaw;
    const mark = markRaw && markRaw.visible && markRaw.line === 851 ? markRaw : null;
    out.steps.mark = mark;
    check('断点标记出现在屏幕外的块中，并自动滚入可视区', !!mark && mark.line === 851 && mark.scrollTop > 0, mark);
  } catch (e: any) {
    out.fatal = String(e && e.message ? e.message : e);
    console.log('FATAL ' + out.fatal);
  } finally {
    clearTimeout(watchdog);
    try { await ev(dsid, FE_RESUME, 3000); } catch { /* ignore */ }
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
