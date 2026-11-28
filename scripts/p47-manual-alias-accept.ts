// 2026-11-28 · 手动断点模式支持别名调用的真实 Chromium 验收（用户在真实网站上反馈：jsjiami 的调用全经别名，手动模式列不出调用点）。
// 在项目根目录运行：$env:RUN_NO='…'; .\node_modules\.bin\tsx.cmd scripts/p47-manual-alias-accept.ts
// 只访问本地受控页 test-pages/manual-alias.*（其他主机一律解析失败）。断点经真实 DevTools 前端的 BreakpointManager 设置，扩展不设任何断点。
// 三种模式（环境变量 CACHE）：
//   arguments（默认，jsjiami v7 原样，缓存是 arguments）与 object（缓存是 {}）：Chrome 155 的 V8 拒绝任何含缓存写入的解码函数调用，
//     即使这次命中缓存、走不到写入语句（Node 22 的 V8 对 object 版命中缓存时放行，Chrome 不放行；见 scripts/p47-v8-sidefx-probe-chrome.ts），
//     所以三个调用点都记为证据不足；
//   pure（内层函数不带缓存）：三个调用点都求值成功，用来确认别名列表、按根名字求值、函数指纹探针这条路径在真实 Chrome 里可用。
// 两种模式都检查：biz 里的 3 个别名调用排在最前（★），继续运行后页面结果不受影响。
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
const CACHE = env.CACHE === 'object' ? 'object' : env.CACHE === 'pure' ? 'pure' : 'arguments';
const BASE = CACHE === 'object' ? 'manual-alias-obj' : CACHE === 'pure' ? 'manual-alias-pure' : 'manual-alias';
const OUT = ROOT + '/test/acceptance/p47-manual-alias-' + CACHE + '-run' + RUN_NO + '.json';
const CHROME = env.CHROME_PATH || 'C:/Users/Administrator/AppData/Local/Google/Chrome/Application/chrome.exe';
const PORT = 9485;
const HTTP = 8795;
const ORIGIN = 'http://127.0.0.1:' + HTTP;
const JS = ORIGIN + '/' + BASE + '.js';
const RESOLVER_RULES = 'MAP * ~NOTFOUND , EXCLUDE 127.0.0.1';
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const sha = (b: any) => createHash('sha256').update(b).digest('hex');
const SRC = readFileSync(ROOT + '/test-pages/' + BASE + '.js', 'utf8');
const BP_LINE = SRC.split('\n').findIndex((l) => l.includes('var r = al2('));
const FE = 'devtools://devtools/bundled/';
const DM = `var sdk=await import('${FE}core/sdk/sdk.js');var tm=sdk.TargetManager.TargetManager.instance();var tg=tm.primaryPageTarget();var dm=tg&&tg.model(sdk.DebuggerModel.DebuggerModel);`;
const SHOW = (p: string) => `(async function(p){var m=await import('${FE}ui/legacy/legacy.js');var iv=m.InspectorView.InspectorView.instance();var id=iv.tabbedPane.tabIds().find(function(x){return x.indexOf(p)>=0});if(!id)return {error:'no tab '+p};await iv.showPanel(id);return {selected:iv.tabbedPane.selectedTabId}})(${JSON.stringify(p)})`;
const FE_STATE = `(async function(){${DM}var d=dm&&dm.debuggerPausedDetails();var top=d&&d.callFrames&&d.callFrames[0];var loc=top&&top.location();return {paused:!!(dm&&dm.isPaused()),top:top?{fn:top.functionName,line:loc.lineNumber,col:loc.columnNumber}:null}})()`;
const FE_RESUME = `(async function(){${DM}if(!dm)return {error:'no debugger model'};await dm.resume();return {ok:true}})()`;
const SET_BP = (url: string, line: number) => `(async function(url,line){var ws=await import('${FE}models/workspace/workspace.js');var u=ws.Workspace.WorkspaceImpl.instance().uiSourceCodes().find(function(x){return x.url()===url});if(!u)return {error:'uiSourceCode not found: '+url};var bpm=await import('${FE}models/breakpoints/breakpoints.js');var m=bpm.BreakpointManager.BreakpointManager.instance();var origin=(bpm.BreakpointManager.BreakpointOrigin||{}).USER_ACTION;await m.setBreakpoint(u,line,undefined,'',true,false,origin);return {ok:true}})(${JSON.stringify(url)},${line})`;
const PANEL = (expr: string) => `(() => { ${expr} })()`;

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
  if (BP_LINE < 0) throw new Error('breakpoint line not found in test page');
  const out: any = { schema: 'ob-recover.manual-alias-accept/1', runNo: RUN_NO, cache: CACHE, startedAt: new Date().toISOString(), note: 'local controlled page only; breakpoint set by the real DevTools frontend; the extension sets none', dist: {}, page: sha(SRC), breakpointLine: BP_LINE + 1, checks: [], steps: {} };
  for (const f of ['background.js', 'devtools.js', 'panel.js', 'sandbox.js']) out.dist[f] = sha(readFileSync(DIST + '/' + f));
  const save = () => writeFileSync(OUT, JSON.stringify(out, null, 2));
  const check = (name: string, pass: boolean, actual: any) => { out.checks.push({ name, pass, actual }); console.log((pass ? 'PASS ' : 'FAIL ') + name + ' ' + JSON.stringify(actual).slice(0, 400)); save(); };
  save();
  const server = createServer((req: any, res: any) => {
    const name = String(req.url || '/').split('?')[0].replace(/^\/+/, '');
    const file = ROOT + '/test-pages/' + name;
    if (!/^manual-alias(-obj|-pure)?\.(html|js)$/.test(name) || !existsSync(file)) { res.writeHead(404); res.end('nf'); return; }
    res.writeHead(200, { 'Content-Type': name.endsWith('.js') ? 'text/javascript' : 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(readFileSync(file));
  });
  await new Promise<void>((r, j) => { server.once('error', j); server.listen(HTTP, '127.0.0.1', r); });
  const PROFILE = mkdtempSync((env.TEMP || ROOT) + '/ob-manual-alias-');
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

    // 连接、加载页面、选中脚本、等分析完成
    await pn(`document.getElementById('btn-rt-connect').click();1`);
    out.steps.connected = await until(async () => { const t = await pn(`document.getElementById('rt-debugger-status').textContent`); return typeof t === 'string' && t !== '未连接' && !/连接中/.test(t) ? t : null; }, 20000);
    await b.send('Page.navigate', { url: ORIGIN + '/' + BASE + '.html' }, pageSid);
    const row = await until(async () => (await pn(`Array.from(document.querySelectorAll('#script-list li')).filter(li => li.title === ${JSON.stringify(JS)}).length`)) === 1 ? true : null, 20000);
    check('受控页脚本出现在列表里', row === true, row);
    await pn(`(() => { const m = Array.from(document.querySelectorAll('#script-list li')).find(li => li.title === ${JSON.stringify(JS)}); if (m && !m.classList.contains('active')) m.click(); return 1; })()`);
    const analysed = await until(async () => { const r = await pn(`JSON.stringify(globalThis.__obRecoverPanel.resolveSelected())`); return typeof r === 'string' && /"kind":"ok"/.test(r) ? r : null; }, 30000, 500);
    check('选中脚本并完成静态分析', !!analysed, analysed);
    const warm = await ev(pageSid, 'window.manualAliasWarm', 5000);
    check('页面加载时 warm() 已解码 (1,"!") 与 (2,"?")', warm === 'beta!gamma?', warm);

    // 真实 DevTools 断点：biz() 里 var r = al2(...) 这一行；调用 biz()，等暂停
    out.steps.setBreakpoint = await ev(dsid, SET_BP(JS, BP_LINE));
    await sleep(800);
    await ev(pageSid, 'setTimeout(function () { window.__bizResult = biz(); }, 0); 1', 5000);
    const pausedState = await until(async () => { const s: any = await ev(dsid, FE_STATE, 5000); return s && s.paused && s.top && s.top.line === BP_LINE ? s : null; }, 15000);
    check('页面停在 biz() 的断点上（DevTools 自己的断点）', !!pausedState, pausedState);

    // 回到 OB-Recover 的手动断点页
    await ev(dsid, SHOW('OB-Recover'));
    await sleep(1000);
    await pn(`document.querySelector('.dock-tab[data-pane=manual]').click();1`);
    await sleep(300);
    await pn(`document.getElementById('btn-man-refresh').click();1`);
    const frames = await until(async () => { const n = await pn(`document.getElementById('man-frame').options.length`); return typeof n === 'number' && n > 0 ? n : null; }, 10000);
    check('读取到暂停调用栈', typeof frames === 'number' && frames > 0, frames);
    const options = await pn(`Array.from(document.getElementById('man-callsite').options).map(o => o.textContent)`);
    const info = await pn(`document.getElementById('man-info').textContent`);
    out.steps.callSites = { options, info };
    const top3 = Array.isArray(options) ? options.slice(0, 3) : [];
    const wantTexts = ['al2(1, "!")', 'al(2, "?")', 'al(3, "#")'];
    check('biz 里的 3 个别名调用都在列表最前，带 ★ 和（别名）', top3.length === 3 && wantTexts.every((w) => top3.some((o: string) => o.startsWith('★') && o.includes(w) && o.includes('（别名）'))), { top3, info });
    // warm() 里的别名 w 被重新赋值（w = dec），证明不了只指向解码函数，不应列出
    check('warm() 里被改写的别名 w 的调用不列出（证明不了）', Array.isArray(options) && options.length === 3 && !options.some((o: string) => o.includes('  w(')), options);

    const evalAllEnabled = await pn(`!document.getElementById('btn-man-eval-all').disabled`);
    check('「求值当前函数里的全部调用点」可点', evalAllEnabled === true, evalAllEnabled);
    await pn(`document.getElementById('btn-man-eval-all').click();1`);
    const result = await until(async () => { const t = await pn(`document.getElementById('man-result').textContent`); return typeof t === 'string' && t.startsWith('暂停所在函数里的') ? t : null; }, 20000);
    out.steps.evalAll = result;
    const text = String(result ?? '');
    if (CACHE === 'pure') {
      check('纯解码函数：al2(1,"!") 按根名字 dec 求值得到 "beta!"', /✅ al2\(1, "!"\) → "beta!"/.test(text), text);
      check('纯解码函数：al(2,"?") 得到 "gamma?"', /✅ al\(2, "\?"\) → "gamma\?"/.test(text), text);
      check('纯解码函数：从没调用过的 al(3,"#") 也能求值，得到 "delta#"', /✅ al\(3, "#"\) → "delta#"/.test(text), text);
    } else {
      check('含缓存写入的解码函数（' + CACHE + '）：三个调用点都被 Chrome 的 V8 以副作用拒绝，记为证据不足', ['al2\\(1, "!"\\)', 'al\\(2, "\\?"\\)', 'al\\(3, "#"\\)'].every((p) => new RegExp('⛔ ' + p + '：证据不足').test(text)), text);
    }

    // 继续运行：页面结果不受手动求值影响
    await ev(dsid, FE_RESUME, 5000);
    const biz = await until(async () => { const r = await ev(pageSid, 'window.__bizResult', 3000); return typeof r === 'string' ? r : null; }, 10000);
    check('继续运行后 biz() 的结果正确（手动求值没有改变页面状态）', biz === 'beta!|gamma?|delta#', biz);

    // 两个手动观测进入验证：Capture 页的替换前检查
    await pn(`document.querySelector('.dock-tab[data-pane=capture]').click();1`);
    await pn(`document.getElementById('btn-cap-dryrun').click();1`);
    const dry = await until(async () => { const t = await pn(`(() => { const d = document.getElementById('cap-dryrun'); return d.hidden ? null : d.textContent; })()`); return typeof t === 'string' && /可替换候选/.test(t) ? t : null; }, 15000);
    out.steps.dryRun = dry;
    console.log('INFO dry-run after manual evaluation: ' + String(dry).slice(0, 300));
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
