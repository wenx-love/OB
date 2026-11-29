// S 行（2026-11-29）受控页验收：代理函数还原。
//
// 页面 test-pages/proxy-case（由 scripts/make-proxy-case.mts 从归档生成）。
// 用户流程：在 Sources 里对 `return {` 下普通断点，不点面板按钮，触发 runP()；
// 看右栏是否把动态方法名的代理调用还原成 !== / == / + / 调用，继续运行后页面结果
// 是否与 node:vm 运行同一份原始脚本一致。
//
// 运行：RUN_NO=<编号> npx tsx scripts/p47-s-proxy-accept.ts
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import vm from 'node:vm';
import process from 'node:process';

const ROOT = process.cwd();
const DIST = process.env.DIST_OVERRIDE || ROOT + '/dist';
const RUN_NO = String(process.env.RUN_NO || Date.now());
if (!/^[\w-]+$/.test(RUN_NO)) throw new Error('Invalid RUN_NO');
const OUT = ROOT + '/test/acceptance/p47-s-proxy-run' + RUN_NO + '.json';
const CHROME = process.env.CHROME_PATH || 'C:/Users/Administrator/AppData/Local/Google/Chrome/Application/chrome.exe';
const PORT = Number(process.env.DEBUG_PORT || 9513);
const HTTP = Number(process.env.HTTP_PORT || 8823);
const ORIGIN = 'http://127.0.0.1:' + HTTP;
const RESOLVER_RULES = 'MAP * ~NOTFOUND , EXCLUDE 127.0.0.1';
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const sha = (b: any) => createHash('sha256').update(b).digest('hex');
const FE = 'devtools://devtools/bundled/';
const DM = `var sdk=await import('${FE}core/sdk/sdk.js');var tm=sdk.TargetManager.TargetManager.instance();var tg=tm.primaryPageTarget();var dm=tg&&tg.model(sdk.DebuggerModel.DebuggerModel);`;
const SHOW = (p: string) => `(async function(p){var m=await import('${FE}ui/legacy/legacy.js');var iv=m.InspectorView.InspectorView.instance();var id=iv.tabbedPane.tabIds().find(function(x){return x.indexOf(p)>=0});if(!id)return {error:'no tab '+p};await iv.showPanel(id);return {selected:iv.tabbedPane.selectedTabId}})(${JSON.stringify(p)})`;
const FE_STATE = `(async function(){${DM}var d=dm&&dm.debuggerPausedDetails();var top=d&&d.callFrames&&d.callFrames[0];var loc=top&&top.location();return {paused:!!(dm&&dm.isPaused()),top:top?{fn:top.functionName,line:loc.lineNumber,col:loc.columnNumber}:null}})()`;
const FE_RESUME = `(async function(){${DM}if(!dm)return {error:'no debugger model'};await dm.resume();return {ok:true}})()`;
const SET_BP = (url: string, line: number) => `(async function(url,line){var ws=await import('${FE}models/workspace/workspace.js');var u=ws.Workspace.WorkspaceImpl.instance().uiSourceCodes().find(function(x){return x.url()===url});if(!u)return {error:'uiSourceCode not found: '+url};var bpm=await import('${FE}models/breakpoints/breakpoints.js');var m=bpm.BreakpointManager.BreakpointManager.instance();var origin=(bpm.BreakpointManager.BreakpointOrigin||{}).USER_ACTION;await m.setBreakpoint(u,line,undefined,'',true,false,origin);return {ok:true}})(${JSON.stringify(url)},${line})`;
const REMOVE_BPS = `(async function(){var bpm=await import('${FE}models/breakpoints/breakpoints.js');var m=bpm.BreakpointManager.BreakpointManager.instance();for (const b of m.allBreakpointLocations()) { try { await b.breakpoint.remove(false); } catch (e) {} } return 1;})()`;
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
  const SRC = readFileSync(ROOT + '/test-pages/proxy-case.js', 'utf8');
  const BP = SRC.split('\n').findIndex((l) => l.trim() === 'return {');
  if (BP < 0) throw new Error('breakpoint line not found');
  // 独立参考：同一份原始脚本在 node:vm 里执行。page 的 window 用同一个对象。
  const refCtx: any = { window: null, JSON, parseInt, String, Number, Math };
  refCtx.window = refCtx;
  vm.createContext(refCtx);
  vm.runInContext(SRC, refCtx);
  const vmResult = JSON.parse(vm.runInContext('runP()', refCtx));

  const out: any = {
    schema: 'ob-recover.s-proxy-accept/1', runNo: RUN_NO, startedAt: new Date().toISOString(),
    note: 'local controlled proxy page; no website access', dist: {}, userActions: [], checks: [], steps: {}, vmResult,
  };
  for (const f of ['background.js', 'devtools.js', 'panel.js', 'sandbox.js']) out.dist[f] = sha(readFileSync(DIST + '/' + f));
  const save = () => writeFileSync(OUT, JSON.stringify(out, null, 2));
  const check = (name: string, pass: boolean, actual: any) => { out.checks.push({ name, pass, actual }); console.log((pass ? 'PASS ' : 'FAIL ') + name + ' ' + JSON.stringify(actual).slice(0, 500)); save(); };
  const act = (what: string) => { out.userActions.push({ t: new Date().toISOString(), what }); save(); };
  save();

  const server = createServer((req: any, res: any) => {
    const name = String(req.url || '/').split('?')[0].replace(/^\/+/, '');
    if (!/^proxy-case\.(html|js)$/.test(name)) { res.writeHead(404); res.end('nf'); return; }
    res.writeHead(200, { 'Content-Type': name.endsWith('.js') ? 'text/javascript' : 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(readFileSync(ROOT + '/test-pages/' + name));
  });
  await new Promise<void>((r, j) => { server.once('error', j); server.listen(HTTP, '127.0.0.1', r); });
  const PROFILE = mkdtempSync((process.env.TEMP || ROOT) + '/ob-s-proxy-');
  const child = spawn(CHROME, ['--remote-debugging-port=' + PORT, '--user-data-dir=' + PROFILE, '--no-first-run', '--no-default-browser-check',
    '--disable-gpu', '--window-size=1600,1000', '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', '--disable-background-timer-throttling', '--disable-features=CalculateNativeWinOcclusion',
    '--host-resolver-rules=' + RESOLVER_RULES, '--enable-unsafe-extension-debugging', 'about:blank'], { stdio: 'ignore', windowsHide: true });
  const kill = () => { if (child.pid && child.exitCode === null) { try { execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' }); } catch { /* gone */ } } };
  const watchdog = setTimeout(() => { out.abortedBy = 'global cap 6min'; save(); kill(); process.exit(3); }, 6 * 60000);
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
    act('点「连接」');
    await pn(`document.getElementById('btn-rt-connect').click();1`);
    await until(async () => { const t = await pn(`document.getElementById('rt-debugger-status').textContent`); return typeof t === 'string' && !/未连接|连接中/.test(t) ? t : null; }, 20000);

    const JS = ORIGIN + '/proxy-case.js';
    act('打开 proxy-case，选中脚本');
    await b.send('Page.navigate', { url: ORIGIN + '/proxy-case.html' }, pageSid);
    await until(async () => (await pn(`Array.from(document.querySelectorAll('#script-list li')).filter(li => li.title === ${JSON.stringify(JS)}).length`)) === 1 ? true : null, 20000);
    await pn(`(() => { const m = Array.from(document.querySelectorAll('#script-list li')).find(li => li.title === ${JSON.stringify(JS)}); if (m && !m.classList.contains('active')) m.click(); return 1; })()`);
    const analysed = await until(async () => { const r = await pn(`JSON.stringify(globalThis.__obRecoverPanel.resolveSelected())`); return typeof r === 'string' && /"kind":"ok"/.test(r) ? r : null; }, 60000, 500);
    check('选中脚本并完成静态分析', !!analysed, { analysed, BP: BP + 1 });

    act('在 Sources 对 return { 行下普通断点，触发 runP()');
    out.steps.breakpoint = await ev(dsid, SET_BP(JS, BP));
    await sleep(800);
    await ev(pageSid, 'setTimeout(function () { window.runP(); }, 0); 1', 5000);
    const paused = await until(async () => { const s: any = await ev(dsid, FE_STATE, 5000); return s && s.paused && s.top && s.top.line === BP ? s : null; }, 15000, 200);
    check('页面停在用户断点（return { 行）', !!paused, paused);
    await ev(dsid, SHOW('OB-Recover'));
    act('不点面板按钮，只看右栏');
    const resultText = await until(async () => {
      const t = await pn(`document.getElementById('man-result').textContent`);
      return typeof t === 'string' && t.includes('断点命中后自动分析当前函数') ? t : null;
    }, 90000, 500);
    out.steps.autoResult = resultText;
    check('断点命中后自动分析完成', !!resultText, String(resultText ?? '').slice(0, 600));
    const sandboxLine = String(resultText ?? '').split('\n').find((l) => /沙箱/.test(l)) ?? null;
    out.steps.sandboxLine = sandboxLine;
    const panesP: any = await pn(PANES);
    const R0 = String(panesP?.rec ?? '');
    const restored = await until(async () => {
      const p: any = await pn(PANES);
      const r = String(p?.rec ?? '');
      return /proxyCmp:\s*"MEZsE"\s*!==\s*_0x4bb30e/.test(r) && /proxyEq:\s*_0x35f4f4\s*==\s*41/.test(r) && /proxySum:\s*_0x35f4f4\s*\+\s*1/.test(r) && /proxyCall:\s*parseInt\(\s*"42"\s*\)/.test(r) ? r : null;
    }, 60000, 500);
    const R = String(restored ?? '');
    out.steps.rightPaused = R.split('\n').filter((l) => /proxyCmp|proxyEq|proxySum|proxyCall/.test(l));
    check('右栏把动态方法名代理调用还原成 !== / == / + / parseInt 调用', !!restored, out.steps.rightPaused);
    const remaining = (R0 + '\n' + R).split('\n').filter((l) => /_0x27a7e9(?:\[|\s*\.)/.test(l) && /proxyCmp|proxyEq|proxySum|proxyCall/.test(l));
    out.steps.remainingProxy = remaining;
    check('右栏没有残留的代理调用（证据不足的位置单独记录）', remaining.length === 0 || /沙箱/.test(String(sandboxLine ?? '')), { remaining, sandboxLine });
    check('右栏代码语法有效', (() => { try { new vm.Script(R); return true; } catch { return false; } })(), null);

    act('在 Sources 点继续运行');
    await ev(dsid, FE_RESUME, 5000);
    const pageResultRaw = await until(async () => { const r = await ev(pageSid, 'window.__pResult', 3000); return typeof r === 'string' ? r : null; }, 15000, 200);
    let pageResult: any = null;
    try { pageResult = pageResultRaw ? JSON.parse(pageResultRaw) : null; } catch { pageResult = null; }
    out.steps.pageResult = pageResult;
    check('继续运行后页面结果与 node:vm 运行原始脚本一致', JSON.stringify(pageResult) === JSON.stringify(vmResult), { pageResult, vmResult });
    check('页面结果四个代理调用的值与参考一致', pageResult?.proxyCmp === false && pageResult?.proxyEq === true && pageResult?.proxySum === 42 && pageResult?.proxyCall === 42, pageResult);
    out.steps.checks = out.checks;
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
