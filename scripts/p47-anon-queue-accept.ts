// NH negative cases for the analysis queue (no website access):
// 1. hundreds of multi-line anonymous scripts < 500 bytes each;
// 2. hundreds of identical long anonymous scripts > 500 bytes each;
// 3. target script loaded after a large library is already being analyzed.
// In every case the target script must be discovered, analyzed, and auto-decode
// the pause (right pane) without clicking a recovery button after the pause.
//
// Run: RUN_NO=<id> npx tsx scripts/p47-anon-queue-accept.ts
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { createServer } from 'node:http';
import process from 'node:process';

const ROOT = process.cwd();
const env = process.env;
const DIST = env.DIST_OVERRIDE || ROOT + '/dist';
const RUN_NO = String(env.RUN_NO || Date.now());
if (!/^[\w-]+$/.test(RUN_NO)) throw new Error('Invalid RUN_NO');
const OUT = ROOT + '/test/acceptance/p47-anon-queue-run' + RUN_NO + '.json';
const CHROME = env.CHROME_PATH || 'C:/Users/Administrator/AppData/Local/Google/Chrome/Application/chrome.exe';
const PORT = 9551, HTTP = 8851, ORIGIN = 'http://127.0.0.1:' + HTTP;
const TARGET_URL = ORIGIN + '/target.js';
const BIG_URL = ORIGIN + '/big-lib.js';
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const FE = 'devtools://devtools/bundled/';
const SHOW = `(async function(){var m=await import('${FE}ui/legacy/legacy.js');var iv=m.InspectorView.InspectorView.instance();var id=iv.tabbedPane.tabIds().find(function(x){return x.indexOf('OB-Recover')>=0});if(!id)return {error:'no tab'};await iv.showPanel(id);return {selected:iv.tabbedPane.selectedTabId}})()`;
const DM = `var sdk=await import('${FE}core/sdk/sdk.js');var tm=sdk.TargetManager.TargetManager.instance();var tg=tm.primaryPageTarget();var dm=tg&&tg.model(sdk.DebuggerModel.DebuggerModel);`;
const FE_STATE = `(async function(){${DM}var d=dm&&dm.debuggerPausedDetails();var top=d&&d.callFrames&&d.callFrames[0];var loc=top&&top.location();return {paused:!!(dm&&dm.isPaused()),fn:top?top.functionName:null,line:loc?loc.lineNumber:null}})()`;
const FE_RESUME = `(async function(){${DM}if(!dm)return {error:'no debugger model'};await dm.resume();return {ok:true}})()`;
const SET_BP = (url: string, line: number) => `(async function(url,line){var ws=await import('${FE}models/workspace/workspace.js');var u=ws.Workspace.WorkspaceImpl.instance().uiSourceCodes().find(function(x){return x.url()===url});if(!u)return {error:'uiSourceCode not found: '+url};var bpm=await import('${FE}models/breakpoints/breakpoints.js');var m=bpm.BreakpointManager.BreakpointManager.instance();var origin=(bpm.BreakpointManager.BreakpointOrigin||{}).USER_ACTION;await m.setBreakpoint(u,line,undefined,'',true,false,origin);return {ok:true}})(${JSON.stringify(url)},${line})`;
const REMOVE_BPS = `(async function(){var bpm=await import('${FE}models/breakpoints/breakpoints.js');var m=bpm.BreakpointManager.BreakpointManager.instance();for (const b of m.allBreakpointLocations()) { try { await b.breakpoint.remove(false); } catch (e) {} } return 1;})()`;
const PANES = `(function(){var rows=function(id){return [].map.call(document.querySelectorAll('#'+id+' .line-code'),function(e){return e.textContent}).join('\\n')};return {orig:rows('code-original'),rec:rows('code-recovered')}})()`;

const TARGET_SOURCE = [
  "var _0x3a1f = ['Signature', 'Document', 'License'];",
  'function _0x3b2e(_0x3c4d) {',
  '  return _0x3a1f[_0x3c4d - 0];',
  '}',
  'function runTarget() {',
  '  var a = _0x3b2e(0), b = _0x3b2e(1), c = _0x3b2e(2);',
  '  window.__targetResult = a;',
  '  return a + "|" + b + "|" + c;',
  '}',
  'window.runTarget = runTarget;',
  '',
].join('\n');
const TARGET_BP = TARGET_SOURCE.split('\n').findIndex((l) => l.includes('window.__targetResult = a;'));

function shortAnon(i: number): string {
  return "\n(function () {\n  var __n = " + i + ";\n  window.__shortAnon" + i + " = __n;\n})();\n";
}
const LONG_ANON = '\n/*' + 'x'.repeat(650) + '*/\nwindow.__longAnon = 1;\n';
function bigLibrary(): string {
  const p = ["var _0xbig = ['a', 'b', 'c'];\n"];
  for (let i = 0; i < 36000; i++) p.push('function _0xbig_' + i + '(q) { return _0xbig[q]; }\n');
  return p.join('');
}
const BIG_SOURCE = bigLibrary();

function pageHtml(mode: string): string {
  let body = '<p>queue negative ' + mode + '</p>\n';
  if (mode === 'short') {
    for (let i = 0; i < 160; i++) body += '<script>' + shortAnon(i) + '</script>\n';
  } else if (mode === 'long') {
    for (let i = 0; i < 160; i++) body += '<script>' + LONG_ANON + '</script>\n';
  } else {
    body += '<script src="/big-lib.js"></script>\n';
  }
  body += '<script src="/target.js"></script>\n<script>window.__queueReady = true;</script>';
  return '<!doctype html><meta charset="utf-8"><title>queue-' + mode + '</title><body>' + body + '</body>';
}

function connect(wsUrl: string): Promise<any> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl); let id = 0; const pending = new Map<number, any>();
    ws.onmessage = (ev: any) => {
      const m = JSON.parse(String(ev.data)); if (!m.id) return; const p = pending.get(m.id);
      if (p) { pending.delete(m.id); clearTimeout(p.timer); m.error ? p.reject(new Error(m.error.message)) : p.resolve(m.result); }
    };
    ws.onerror = () => reject(new Error('ws error'));
    ws.onopen = () => resolve({
      send(method: string, params: any = {}, sessionId?: string): Promise<any> {
        return new Promise((res, rej) => {
          const i = ++id; const timer = setTimeout(() => { pending.delete(i); rej(new Error('CDP timeout: ' + method)); }, 120000);
          pending.set(i, { resolve: res, reject: rej, timer });
          const msg: any = { id: i, method, params }; if (sessionId) msg.sessionId = sessionId; ws.send(JSON.stringify(msg));
        });
      },
      close() { ws.close(); },
    });
  });
}

async function main(): Promise<void> {
  if (existsSync(OUT)) { console.log('REFUSED: output exists ' + OUT); process.exit(2); }
  const out: any = { schema: 'ob-recover.anon-queue-accept/1', runNo: RUN_NO, startedAt: new Date().toISOString(), checks: [], steps: {} };
  const save = () => writeFileSync(OUT, JSON.stringify(out, null, 2));
  const check = (name: string, pass: boolean, actual: any) => { out.checks.push({ name, pass, actual }); console.log((pass ? 'PASS ' : 'FAIL ') + name + ' ' + JSON.stringify(actual).slice(0, 500)); save(); };
  const server = createServer((req: any, res: any) => {
    const url = String(req.url || '/');
    if (url.startsWith('/queue-') && url.endsWith('.html')) {
      const mode = url.slice(7, -5);
      const h = pageHtml(mode);
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(h); return;
    }
    if (url === '/target.js') { res.writeHead(200, { 'Content-Type': 'text/javascript', 'Cache-Control': 'no-store' }); res.end(TARGET_SOURCE); return; }
    if (url === '/big-lib.js') { res.writeHead(200, { 'Content-Type': 'text/javascript', 'Cache-Control': 'no-store' }); res.end(BIG_SOURCE); return; }
    res.writeHead(404); res.end('nf');
  });
  await new Promise<void>((r, j) => { server.once('error', j); server.listen(HTTP, '127.0.0.1', r); });
  const child = spawn(CHROME, ['--remote-debugging-port=' + PORT, '--user-data-dir=' + mkdtempSync((env.TEMP || ROOT) + '/ob-aq-'), '--no-first-run', '--no-default-browser-check', '--disable-gpu', '--window-size=1500,950', '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', '--disable-background-timer-throttling', '--disable-features=CalculateNativeWinOcclusion', '--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1', '--enable-unsafe-extension-debugging', 'about:blank'], { stdio: 'ignore', windowsHide: true });
  const kill = () => { try { execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' }); } catch { /* gone */ } };
  const watchdog = setTimeout(() => { out.abortedBy = 'global cap 12min'; save(); kill(); process.exit(3); }, 12 * 60 * 1000);
  let b: any;
  try {
    let ver: any = null;
    for (let i = 0; i < 80 && !ver; i++) { try { ver = await (await fetch('http://127.0.0.1:' + PORT + '/json/version', { signal: AbortSignal.timeout(2000) })).json(); } catch { await sleep(300); } }
    if (!ver) throw new Error('browser debug port unreachable');
    b = await connect(ver.webSocketDebuggerUrl);
    const extId: string = ((await b.send('Extensions.loadUnpacked', { path: DIST })) as any).id;
    await sleep(1500);
    const page: any = await b.send('Target.createTarget', { url: 'about:blank' });
    await sleep(800);
    const pageSid: string = ((await b.send('Target.attachToTarget', { targetId: page.targetId, flatten: true })) as any).sessionId;
    await b.send('Page.enable', {}, pageSid);
    await b.send('Target.openDevTools', { targetId: page.targetId });
    await sleep(6000);
    const dt = ((await b.send('Target.getTargets')) as any).targetInfos.find((x: any) => x.type === 'page' && String(x.url).startsWith('devtools://'));
    if (!dt) throw new Error('devtools target not found');
    const dsid: string = ((await b.send('Target.attachToTarget', { targetId: dt.targetId, flatten: true })) as any).sessionId;
    const ev = async (sid: string, expression: string, ms = 30000) => {
      const r: any = await Promise.race([b.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true, userGesture: true }, sid), sleep(ms).then(() => ({ timeout: true }))]);
      if (r.timeout) return { timeout: true };
      return r.exceptionDetails ? { error: r.exceptionDetails.text + ' ' + String(r.exceptionDetails.exception?.description ?? '').slice(0, 200) } : r.result.value;
    };
    const until = async (fn: () => Promise<any>, ms = 15000, stepMs = 300): Promise<any> => { const t0 = Date.now(); while (Date.now() - t0 < ms) { let v: any = null; try { v = await fn(); } catch { v = null; } if (v) return v; await sleep(stepMs); } return null; };
    await ev(dsid, SHOW);
    await sleep(2500);
    const pt = ((await b.send('Target.getTargets')) as any).targetInfos.find((x: any) => String(x.url).indexOf(extId + '/panel.html') >= 0);
    if (!pt) throw new Error('panel target not found');
    const psid: string = ((await b.send('Target.attachToTarget', { targetId: pt.targetId, flatten: true })) as any).sessionId;
    const pn = (expr: string) => ev(psid, expr, 30000);
    await pn(`document.getElementById('btn-rt-connect').click();1`);
    await until(async () => { const t = await pn(`document.getElementById('rt-debugger-status').textContent`); return typeof t === 'string' && t !== '未连接' && !/连接中/.test(t); }, 20000);

    for (const mode of ['short', 'long', 'big']) {
      const st: any = { mode, page: ORIGIN + '/queue-' + mode + '.html' };
      out.steps[mode] = st;
      await ev(dsid, REMOVE_BPS);
      await b.send('Page.navigate', { url: st.page }, pageSid);
      await until(async () => (await ev(pageSid, 'window.__queueReady === true', 3000)) === true ? true : null, 60000, 300);
      const targetLi = await until(async () => (await pn("Array.from(document.querySelectorAll('#script-list li')).find(li => li.title === " + JSON.stringify(TARGET_URL) + ") ? true : null")), 60000, 300);
      st.targetListed = !!targetLi;
      check(mode + ': 目标脚本出现在脚本列表', !!targetLi, { mode });
      if (!targetLi) continue;
      await pn("(() => { const m = Array.from(document.querySelectorAll('#script-list li')).find(li => li.title === " + JSON.stringify(TARGET_URL) + "); if (m && !m.classList.contains('active')) m.click(); return 1; })()");
      const selected = await until(async () => { const r = await pn('JSON.stringify(globalThis.__obRecoverPanel.resolveSelected())'); return typeof r === 'string' && /"kind":"ok"/.test(r) ? r : null; }, 30000, 500);
      st.selected = selected;
      const decoder = await until(async () => { const names = await pn("Array.from(document.querySelectorAll('#decoder-list .decoder-name')).map(x => x.textContent).join('|')"); return typeof names === 'string' && names.indexOf('_0x3b2e') >= 0 ? names : null; }, mode === 'big' ? 120000 : 45000, 500);
      st.decoder = decoder;
      check(mode + ': 目标脚本发现解码函数且分析完成', !!selected && !!decoder, { selected, decoder: decoder ? String(decoder).slice(0, 120) : null });
      // Build the right pane before the pause; the pause itself must update it.
      await pn("document.getElementById('btn-recover').click();1");
      await until(async () => (await pn("!document.getElementById('btn-recover').disabled")) === true ? true : null, 30000, 300);
      await sleep(600);
      st.setBreakpoint = await ev(dsid, SET_BP(TARGET_URL, TARGET_BP));
      await sleep(500);
      await ev(pageSid, 'setTimeout(function(){ window.runTarget(); }, 0); 1', 5000);
      const paused = await until(async () => { const s: any = await ev(dsid, FE_STATE, 5000); return s && s.paused ? s : null; }, 30000, 200);
      st.paused = paused;
      check(mode + ': 页面停在目标脚本的断点', !!paused && paused.fn === 'runTarget', paused);
      await ev(dsid, SHOW);
      const rec = await until(async () => { const p: any = await pn(PANES); const text = String(p?.rec ?? ''); return text.indexOf('Signature') >= 0 && text.indexOf('_0x3b2e(0)') < 0 ? text : null; }, 30000, 400);
      st.rec = rec ? rec.split('\n').filter((l: string) => l.indexOf('Signature') >= 0 || l.indexOf('_0x3b2e') >= 0).map((l: string) => l.trim().slice(0, 180)) : null;
      check(mode + ': 断点后右栏自动解码（未再点还原）', !!rec && String(rec).indexOf('_0x3b2e(0)') < 0, st.rec);
      await ev(dsid, FE_RESUME, 5000);
      const result = await until(async () => { const r = await ev(pageSid, 'window.__targetResult', 3000); return typeof r === 'string' ? r : null; }, 10000, 300);
      st.result = result;
      check(mode + ': 页面执行结果正确', result === 'Signature', result);
      await sleep(400);
    }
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
