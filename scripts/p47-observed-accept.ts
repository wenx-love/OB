// 2026-11-30：按观测当作定值的字段（observed-fields.ts）在真实 DevTools 里走一遍：本地页 test-pages/observed-case（axios 形状），
// 选脚本 → 点「还原」→ 在 dispatch 里下断点 → 点 go（第 1 次命中）→ 继续 → 再点 go（第 2 次命中，url 不同、baseURL 相同）
// → 右栏函数开头应出现 const BASE_URL，url 仍是读取。不访问任何网站。
// 运行：RUN_NO=<编号> npx tsx scripts/p47-observed-accept.ts
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { createServer } from 'node:http';
import process from 'node:process';

const ROOT = process.cwd();
const env = process.env;
const RUN_NO = String(env.RUN_NO || Date.now());
const OUT = ROOT + '/test/acceptance/p47-observed-run' + RUN_NO + '.json';
const CHROME = env.CHROME_PATH || 'C:/Users/Administrator/AppData/Local/Google/Chrome/Application/chrome.exe';
const PORT = 9541, HTTP = 8841, ORIGIN = 'http://127.0.0.1:' + HTTP;
const JS = ORIGIN + '/observed-case.js';
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const FE = 'devtools://devtools/bundled/';
const DM = `var sdk=await import('${FE}core/sdk/sdk.js');var tm=sdk.TargetManager.TargetManager.instance();var tg=tm.primaryPageTarget();var dm=tg&&tg.model(sdk.DebuggerModel.DebuggerModel);`;
const SHOW = `(async function(){var m=await import('${FE}ui/legacy/legacy.js');var iv=m.InspectorView.InspectorView.instance();var id=iv.tabbedPane.tabIds().find(function(x){return x.indexOf('OB-Recover')>=0});await iv.showPanel(id);return 1})()`;
const FE_STATE = `(async function(){${DM}var d=dm&&dm.debuggerPausedDetails();var top=d&&d.callFrames&&d.callFrames[0];return {paused:!!(dm&&dm.isPaused()),fn:top?top.functionName:null}})()`;
const FE_RESUME = `(async function(){${DM}await dm.resume();return 1})()`;
const SET_BP = (url: string, line: number) => `(async function(url,line){var ws=await import('${FE}models/workspace/workspace.js');var u=ws.Workspace.WorkspaceImpl.instance().uiSourceCodes().find(function(x){return x.url()===url});if(!u)return {error:'no uiSourceCode'};var bpm=await import('${FE}models/breakpoints/breakpoints.js');await bpm.BreakpointManager.BreakpointManager.instance().setBreakpoint(u,line,undefined,'',true,false,(bpm.BreakpointManager.BreakpointOrigin||{}).USER_ACTION);return {ok:true}})(${JSON.stringify(url)},${line})`;
const RIGHT = `[].map.call(document.querySelectorAll('#code-recovered .line-code'), function (e) { return e.textContent; })`;

function connect(wsUrl: string): Promise<any> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl); let id = 0; const pending = new Map<number, any>();
    ws.onmessage = (ev: any) => { const m = JSON.parse(String(ev.data)); if (!m.id) return; const p = pending.get(m.id); if (p) { pending.delete(m.id); m.error ? p.reject(new Error(m.error.message)) : p.resolve(m.result); } };
    ws.onerror = () => reject(new Error('ws error'));
    ws.onopen = () => resolve({ send(method: string, params: any = {}, sessionId?: string) { return new Promise((res, rej) => { const i = ++id; pending.set(i, { resolve: res, reject: rej }); const msg: any = { id: i, method, params }; if (sessionId) msg.sessionId = sessionId; ws.send(JSON.stringify(msg)); }); }, close() { ws.close(); } });
  });
}

async function main(): Promise<void> {
  if (existsSync(OUT)) { console.log('REFUSED: output exists'); process.exit(2); }
  const out: any = { runNo: RUN_NO, checks: [], steps: {} };
  const save = () => writeFileSync(OUT, JSON.stringify(out, null, 2));
  const check = (name: string, pass: boolean, actual: any) => { out.checks.push({ name, pass, actual }); console.log((pass ? 'PASS ' : 'FAIL ') + name + ' ' + JSON.stringify(actual).slice(0, 600)); save(); };
  const server = createServer((req: any, res: any) => {
    const name = String(req.url || '/').split('?')[0].replace(/^\/+/, '');
    const file = ROOT + '/test-pages/' + name;
    if (!/^observed-case\.(html|js)$/.test(name) || !existsSync(file)) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'Content-Type': name.endsWith('.js') ? 'text/javascript' : 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(readFileSync(file));
  });
  await new Promise<void>((r) => server.listen(HTTP, '127.0.0.1', r));
  const child = spawn(CHROME, ['--remote-debugging-port=' + PORT, '--user-data-dir=' + mkdtempSync((env.TEMP || ROOT) + '/ob-obs-'), '--no-first-run', '--no-default-browser-check', '--window-size=1400,900', '--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1', '--enable-unsafe-extension-debugging', 'about:blank'], { stdio: 'ignore', windowsHide: true });
  const kill = () => { try { execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' }); } catch { /* gone */ } };
  try {
    let ver: any = null;
    for (let i = 0; i < 80 && !ver; i++) { try { ver = await (await fetch('http://127.0.0.1:' + PORT + '/json/version')).json(); } catch { await sleep(300); } }
    const b = await connect(ver.webSocketDebuggerUrl);
    const extId: string = ((await b.send('Extensions.loadUnpacked', { path: ROOT + '/dist' })) as any).id;
    await sleep(1500);
    const page: any = await b.send('Target.createTarget', { url: 'about:blank' });
    await sleep(800);
    const pageSid: string = ((await b.send('Target.attachToTarget', { targetId: page.targetId, flatten: true })) as any).sessionId;
    await b.send('Page.enable', {}, pageSid);
    await b.send('Target.openDevTools', { targetId: page.targetId });
    await sleep(6000);
    const dt = ((await b.send('Target.getTargets')) as any).targetInfos.find((x: any) => x.type === 'page' && String(x.url).startsWith('devtools://'));
    const dsid: string = ((await b.send('Target.attachToTarget', { targetId: dt.targetId, flatten: true })) as any).sessionId;
    const ev = async (sid: string, expression: string) => { const r: any = await b.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true, userGesture: true }, sid); return r.exceptionDetails ? { error: r.exceptionDetails.text } : r.result.value; };
    const until = async (fn: () => Promise<any>, ms: number, stepMs = 300) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { let v: any = null; try { v = await fn(); } catch { v = null; } if (v) return v; await sleep(stepMs); } return null; };
    await ev(dsid, SHOW);
    await sleep(2500);
    const pt = ((await b.send('Target.getTargets')) as any).targetInfos.find((x: any) => String(x.url).indexOf(extId + '/panel.html') >= 0);
    const psid: string = ((await b.send('Target.attachToTarget', { targetId: pt.targetId, flatten: true })) as any).sessionId;
    const pn = (e: string) => ev(psid, e);
    await pn(`document.getElementById('btn-rt-connect').click();1`);
    await until(async () => { const t = await pn(`document.getElementById('rt-debugger-status').textContent`); return typeof t === 'string' && t !== '未连接' && !/连接中/.test(t); }, 20000);
    await b.send('Page.navigate', { url: ORIGIN + '/observed-case.html' }, pageSid);
    await until(async () => (await pn(`Array.from(document.querySelectorAll('#script-list li')).filter(li => li.title === ${JSON.stringify(JS)}).length`)) === 1, 20000);
    await pn(`(() => { const m = Array.from(document.querySelectorAll('#script-list li')).find(li => li.title === ${JSON.stringify(JS)}); m.click(); return 1; })()`);
    await until(async () => { const r = await pn(`JSON.stringify(globalThis.__obRecoverPanel.resolveSelected())`); return typeof r === 'string' && /"kind":"ok"/.test(r); }, 30000);
    await pn(`document.getElementById('btn-recover').click();1`);
    const rec = await until(async () => { const r: any = await pn(RIGHT); return Array.isArray(r) && r.some((l: string) => /dispatch/.test(l)) ? r : null; }, 30000);
    check('点「还原」后右栏有代码', !!rec, rec ? rec.length : null);
    const SRC = readFileSync(ROOT + '/test-pages/observed-case.js', 'utf8');
    const bpLine = SRC.split('\n').findIndex((l) => l.includes('var full = '));
    out.steps.bp = await ev(dsid, SET_BP(JS, bpLine));
    await sleep(800);
    const clickGo = async () => { for (const type of ['mousePressed', 'mouseReleased']) b.send('Input.dispatchMouseEvent', { type, x: 80, y: 80, button: 'left', clickCount: 1 }, pageSid).catch(() => null); };
    for (let k = 1; k <= 2; k++) {
      await clickGo();
      const p = await until(async () => { const s: any = await ev(dsid, FE_STATE); return s && s.paused ? s : null; }, 15000);
      check('第 ' + k + ' 次命中断点', !!p, p);
      await ev(dsid, SHOW);
      await sleep(4000);
      out.steps['inline' + k] = await pn(`[].slice.call(document.querySelectorAll('#code-recovered td.line-code[data-inline]')).map(function (td) { return td.getAttribute('data-inline'); })`);
      out.steps['obs' + k] = await pn(`JSON.stringify(globalThis.__obRecoverPanel.semanticDebug().snaps.length)`);
      if (k === 2) {
        const right = await until(async () => { const r: any = await pn(RIGHT); return Array.isArray(r) && r.some((l: string) => /const BASE_URL/.test(l)) ? r : null; }, 20000, 500);
        const lines: any = right ?? (await pn(RIGHT));
        out.steps.right = lines;
        check('第 2 次命中后右栏函数开头出现 const BASE_URL，baseURL 的读取换成常量，url 仍是读取', !!right && lines.some((l: string) => /BASE_URL \+ \w+\.url/.test(l)), lines.filter((l: string) => /BASE_URL|\.url|baseURL/.test(l)));
      }
      await ev(dsid, FE_RESUME);
      await sleep(1000);
    }
    out.steps.log = await pn(`[].slice.call(document.querySelectorAll('#runtime-log .rt-log-entry')).slice(-15).map(function (e) { return e.textContent.slice(0, 160); })`);
    save();
    b.close();
  } catch (e: any) {
    out.error = String(e?.message ?? e); save();
  } finally {
    kill(); server.close();
    console.log('wrote ' + OUT);
  }
}
main();
