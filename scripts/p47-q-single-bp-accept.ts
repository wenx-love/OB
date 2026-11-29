// Q 行（2026-11-29）：只下一个断点的浏览器验收。
// 场景：stepA 命中后，面板还在自动分析时按继续；之后不再有新的断点。
// 预期：已取得的值仍应用到右栏，页面继续运行并结束；不会因为没有新暂停而丢失。
// 运行：RESUME_DELAY_MS=150 RUN_NO=20261129-D1 npx tsx scripts/p47-q-single-bp-accept.ts
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import vm from 'node:vm';
import process from 'node:process';

const ROOT = process.cwd();
const env = process.env;
const DIST = env.DIST_OVERRIDE || ROOT + '/dist';
const RUN_NO = String(env.RUN_NO || Date.now());
if (!/^[\w-]+$/.test(RUN_NO)) throw new Error('Invalid RUN_NO');
const OUT = ROOT + '/test/acceptance/p47-q-single-bp-run' + RUN_NO + '.json';
const CHROME = env.CHROME_PATH || 'C:/Users/Administrator/AppData/Local/Google/Chrome/Application/chrome.exe';
const PORT = 9497;
const HTTP = 8807;
const ORIGIN = 'http://127.0.0.1:' + HTTP;
const JS = ORIGIN + '/multi-bp-case.js';
const RESOLVER_RULES = 'MAP * ~NOTFOUND , EXCLUDE 127.0.0.1';
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const sha = (b: any) => createHash('sha256').update(b).digest('hex');
const SRC = readFileSync(ROOT + '/test-pages/multi-bp-case.js', 'utf8');
const LINES = SRC.split('\n');
const BP1_TEXT = 'var _0x6a2 = _0x51a0 + "|" + _0x6a1;';
const BP1 = LINES.findIndex((l) => l.trim() === BP1_TEXT);
const FE = 'devtools://devtools/bundled/';
const DM = `var sdk=await import('${FE}core/sdk/sdk.js');var tm=sdk.TargetManager.TargetManager.instance();var tg=tm.primaryPageTarget();var dm=tg&&tg.model(sdk.DebuggerModel.DebuggerModel);`;
const SHOW = (p: string) => `(async function(p){var m=await import('${FE}ui/legacy/legacy.js');var iv=m.InspectorView.InspectorView.instance();var id=iv.tabbedPane.tabIds().find(function(x){return x.indexOf(p)>=0});if(!id)return {error:'no tab '+p};await iv.showPanel(id);return {selected:iv.tabbedPane.selectedTabId}})(${JSON.stringify(p)})`;
const FE_STATE = `(async function(){${DM}var d=dm&&dm.debuggerPausedDetails();var top=d&&d.callFrames&&d.callFrames[0];var loc=top&&top.location();return {paused:!!(dm&&dm.isPaused()),top:top?{fn:top.functionName,line:loc.lineNumber,col:loc.columnNumber}:null}})()`;
const FE_RESUME = `(async function(){${DM}if(!dm)return {error:'no debugger model'};await dm.resume();return {ok:true}})()`;
const SET_BP = (url: string, line: number) => `(async function(url,line){var ws=await import('${FE}models/workspace/workspace.js');var u=ws.Workspace.WorkspaceImpl.instance().uiSourceCodes().find(function(x){return x.url()===url});if(!u)return {error:'uiSourceCode not found: '+url};var bpm=await import('${FE}models/breakpoints/breakpoints.js');var m=bpm.BreakpointManager.BreakpointManager.instance();var origin=(bpm.BreakpointManager.BreakpointOrigin||{}).USER_ACTION;await m.setBreakpoint(u,line,undefined,'',true,false,origin);return {ok:true}})(${JSON.stringify(url)},${line})`;
const PANES = `(function(){var rows=function(id){return [].map.call(document.querySelectorAll('#'+id+' .line-code'),function(e){return e.textContent}).join('\\n')};return {orig:rows('code-original'),rec:rows('code-recovered')}})()`;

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
  if (BP1 < 0) throw new Error('breakpoint line not found');
  const ref: any = {}; ref.window = ref;
  vm.createContext(ref);
  vm.runInContext(SRC, ref);
  const refResult = String(vm.runInContext('twoSteps()', ref));
  const out: any = { schema: 'ob-recover.q-single-bp-accept/1', runNo: RUN_NO, startedAt: new Date().toISOString(), note: 'one breakpoint only; resume while first analysis is running; no later pause', dist: {}, page: sha(SRC), breakpoints: [BP1 + 1], vmReference: refResult, userActions: [], checks: [], steps: {} };
  for (const f of ['background.js', 'devtools.js', 'panel.js', 'sandbox.js']) out.dist[f] = sha(readFileSync(DIST + '/' + f));
  const save = () => writeFileSync(OUT, JSON.stringify(out, null, 2));
  const check = (name: string, pass: boolean, actual: any) => { out.checks.push({ name, pass, actual }); console.log((pass ? 'PASS ' : 'FAIL ') + name + ' ' + JSON.stringify(actual).slice(0, 400)); save(); };
  const act = (what: string) => { out.userActions.push({ t: new Date().toISOString(), what }); save(); };
  save();
  const server = createServer((req: any, res: any) => {
    const name = String(req.url || '/').split('?')[0].replace(/^\/+/, '');
    const file = ROOT + '/test-pages/' + name;
    if (!/^multi-bp-case\.(html|js)$/.test(name) || !existsSync(file)) { res.writeHead(404); res.end('nf'); return; }
    res.writeHead(200, { 'Content-Type': name.endsWith('.js') ? 'text/javascript' : 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(readFileSync(file));
  });
  await new Promise<void>((r, j) => { server.once('error', j); server.listen(HTTP, '127.0.0.1', r); });
  const PROFILE = mkdtempSync((env.TEMP || ROOT) + '/ob-q-single-bp-');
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
    await b.send('Page.enable', {}, pageSid);
    await b.send('Target.openDevTools', { targetId: page.targetId });
    await sleep(6000);
    const tg0 = await b.send('Target.getTargets');
    const dt = tg0.targetInfos.find((t: any) => t.type === 'page' && String(t.url).startsWith('devtools://'));
    const dsid: string = (await b.send('Target.attachToTarget', { targetId: dt.targetId, flatten: true })).sessionId;
    const ev = async (sid: string, expression: string, ms = 15000) => {
      const r: any = await Promise.race([b.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true, userGesture: true }, sid), sleep(ms).then(() => ({ timeout: true }))]);
      if (r.timeout) return { timeout: true };
      return r.exceptionDetails ? { error: r.exceptionDetails.text + ' ' + String(r.exceptionDetails.exception?.description ?? '').slice(0, 200) } : r.result.value;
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
    const pn = (expr: string) => ev(psid, expr, 10000);

    act('点连接，打开受控页，选中 multi-bp-case.js');
    await pn(`document.getElementById('btn-rt-connect').click();1`);
    await until(async () => { const t = await pn(`document.getElementById('rt-debugger-status').textContent`); return typeof t === 'string' && t !== '未连接' && !/连接中/.test(t) ? t : null; }, 20000);
    await b.send('Page.navigate', { url: ORIGIN + '/multi-bp-case.html' }, pageSid);
    await until(async () => (await pn(`Array.from(document.querySelectorAll('#script-list li')).filter(li => li.title === ${JSON.stringify(JS)}).length`)) === 1 ? true : null, 20000);
    await pn(`(() => { const m = Array.from(document.querySelectorAll('#script-list li')).find(li => li.title === ${JSON.stringify(JS)}); if (m && !m.classList.contains('active')) m.click(); return 1; })()`);
    const analysed = await until(async () => { const r = await pn(`JSON.stringify(globalThis.__obRecoverPanel.resolveSelected())`); return typeof r === 'string' && /"kind":"ok"/.test(r) ? r : null; }, 60000, 500);
    check('选中脚本并完成静态分析', !!analysed, analysed);
    for (let i = 0; i < 4; i++) {
      if ((await pn(`document.getElementById('code-panels').dataset.layout`)) === 'row') break;
      await pn(`document.getElementById('btn-layout-mode').click();1`);
      await sleep(400);
    }

    act('只在 stepA 下一个普通断点');
    out.steps.setBreakpoint = await ev(dsid, SET_BP(JS, BP1));
    await sleep(800);
    act('执行 twoSteps（stepB 没有断点）');
    await ev(pageSid, 'setTimeout(function () { window.twoSteps(); }, 0); 1', 5000);
    const p1 = await until(async () => { const s: any = await ev(dsid, FE_STATE, 5000); return s && s.paused && s.top && s.top.line === BP1 ? s : null; }, 15000, 100);
    check('页面停在唯一断点 stepA', !!p1, p1);
    await ev(dsid, SHOW('OB-Recover'));
    const BUSY = `({ busy: document.getElementById('btn-man-refresh').disabled, text: document.getElementById('man-result').textContent })`;
    let busy = await until(async () => { const r: any = await pn(BUSY); return r && r.busy === true ? r : null; }, 15000, 30);
    const delay = Number(env.RESUME_DELAY_MS || 150);
    if (busy) { await sleep(delay); busy = { ...(await pn(BUSY)), delayMs: delay }; if (busy && busy.busy !== true) busy = null; }
    out.steps.analysisWhenResumed = busy;
    act('分析第一个断点时按继续；此后没有新断点');
    await ev(dsid, FE_RESUME, 5000);
    const finished = await until(async () => { const r = await ev(pageSid, 'window.__twoResult', 3000); return typeof r === 'string' ? r : null; }, 15000, 200);
    check('页面执行完成，没有第二个暂停', !!finished, finished);
    const stillPaused = await ev(dsid, FE_STATE, 5000);
    check('继续后页面不再暂停', stillPaused && stillPaused.paused === false, stillPaused);
    const result = await until(async () => { const t = await pn(`document.getElementById('man-result').textContent`); return typeof t === 'string' && t.includes('_0x2c11(732, "APtb")') && t.includes('Signature') ? t : null; }, 20000, 300);
    out.steps.result = result;
    check('已取得的值仍应用到右栏', !!result, String(result ?? '').slice(0, 600));
    const panes = await until(async () => { const p: any = await pn(PANES); return p && typeof p.rec === 'string' && p.rec.split('\n').some((l: string) => /var _0x6a1 = "Signature";/.test(l)) ? p : null; }, 15000, 300);
    const recA = panes ? panes.rec.split('\n').find((l: string) => l.includes('var _0x6a1 =')) : undefined;
    const origA = panes ? panes.orig.split('\n').find((l: string) => l.includes('_0x2c11(732, "APtb")')) : undefined;
    out.steps.rightPane = { recA, origA };
    check('右栏 stepA 显示 "Signature"', !!recA && recA.includes('var _0x6a1 = "Signature";'), recA);
    check('左栏保留原始调用', !!origA && origA.includes('_0x2c11(732, "APtb")'), origA);
    check('页面结果与 node:vm 参考一致', finished === refResult, { page: finished, vm: refResult });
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
