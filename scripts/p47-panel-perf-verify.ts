import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import process from 'node:process';

// 在项目根目录运行。使用本地静态样本测量 DevTools 面板响应和目标脚本的 Worker 分析。
// 预加载向面板提供原始资源，compileScript 触发脚本发现，样本只供分析。
const ROOT = process.cwd();
const env = process.env;
const DIST = env.DIST_OVERRIDE || (ROOT + '/dist');
const samples = {
  synthetic: ['test/fixtures/p47-512kb-synthetic.js', '6a419264c85865c134c88ed52239eefd527fb2cbcb74ceb9af501d8e106ce207'],
  archive: ['test/fixtures/real-ob-sites/l1-qccqcc-hangzhou/run-20261110T1458Z/script.js', 'cc7a8127fa8a5d17289a953e11d82ff528fe9ea42276810c5f03371abf760daf'],
};
const sample: string = env.P47_SAMPLE || 'synthetic';
if (sample !== 'synthetic' && sample !== 'archive') throw new Error('P47_SAMPLE must be synthetic or archive');
const [fixturePath, expectedHash] = samples[sample];
const RUN_NO = String(env.RUN_NO || Date.now());
const LABEL = env.BUILD_LABEL || sample;
if (![RUN_NO, LABEL].every(x => /^[\w-]+$/.test(x))) throw new Error('Invalid run label');
const OUT = ROOT + '/test/acceptance/p47-panel-perf-' + LABEL + '-run' + RUN_NO + '.json';
const CHROME = env.CHROME_PATH || 'C:/Users/Administrator/AppData/Local/Google/Chrome/Application/chrome.exe';
const PORT = 9480;
const HTTP = 8790;
const HEADLESS = env.HEADLESS === '1';
const ANALYZE_WINDOW_MS = Number(env.ANALYZE_WINDOW_MS || 660000);
const PROBE_TIMEOUT_MS = 3000;
const GLOBAL_CAP_MS = ANALYZE_WINDOW_MS + 120000;
const RESOLVER_RULES = 'MAP * ~NOTFOUND , EXCLUDE 127.0.0.1';
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const sha = (b: any): string => createHash('sha256').update(b).digest('hex');
const short = (s: any, n = 300): string => String(s === undefined || s === null ? '' : s).slice(0, n);

const TARGET_URL = 'http://127.0.0.1:' + HTTP + '/app.js';
const HTML = `<!doctype html><meta charset="utf-8"><title>OB-Recover performance fixture</title><link rel="preload" as="script" href="/app.js">`;
const SHOW = `(async function(){var m=await import('devtools://devtools/bundled/ui/legacy/legacy.js');var iv=m.InspectorView.InspectorView.instance();var id=iv.tabbedPane.tabIds().find(function(x){return x.indexOf('OB-Recover')>=0});await iv.showPanel(id);return iv.tabbedPane.selectedTabId})()`;
const DEC = `(function(){var g=function(id){var e=document.getElementById(id);return e?e.textContent:null};return {total:g('dec-total'),analyzed:g('dec-analyzed'),candidates:g('dec-candidates'),high:g('dec-high'),calls:g('dec-calls'),cards:[].slice.call(document.querySelectorAll('#decoder-list .decoder-card')).length}})()`;
// 面板主线程滞后监测：100 ms 定时器，记录最大间隔与超 500 ms 的间隔
const LAG_INSTALL = `(function(){if(window.__lag)return 'already';var s={start:performance.now(),last:performance.now(),maxGap:0,ticks:0,gaps:[]};window.__lag=s;setInterval(function(){var n=performance.now();var g=n-s.last-100;s.last=n;s.ticks++;if(g>s.maxGap)s.maxGap=g;if(g>500&&s.gaps.length<80)s.gaps.push({at:Math.round(n-s.start),gap:Math.round(g)});},100);return 'installed'})()`;
const LAG_READ = `(function(){var s=window.__lag;if(!s)return {installed:false};return {installed:true,now:Math.round(performance.now()-s.start),ticks:s.ticks,maxGapMs:Math.round(s.maxGap),gapCount:s.gaps.length,gaps:s.gaps.slice(-20)}})()`;
const PANEL_RT = `(function(){var t0=performance.now();var x=0;for(var i=0;i<1000;i++)x+=i;return {ok:true,ms:Math.round((performance.now()-t0)*1000)/1000}})()`;
// 浏览器支持 longtask 时，记录面板主线程超过 50 ms 的任务。
const LONGTASK_INSTALL = `(function(){if(window.__lt)return 'already';window.__lt={supported:typeof PerformanceObserver!=='undefined'&&PerformanceObserver.supportedEntryTypes&&PerformanceObserver.supportedEntryTypes.indexOf('longtask')>=0,entries:[]};try{if(window.__lt.supported){var po=new PerformanceObserver(function(l){l.getEntries().forEach(function(e){if(window.__lt.entries.length<100)window.__lt.entries.push({start:Math.round(e.startTime),dur:Math.round(e.duration),name:e.name})})});po.observe({entryTypes:['longtask']});window.__lt.observer=po}}catch(e){window.__lt.error=String(e&&e.message?e.message:e)}return window.__lt.supported?'installed':'unsupported'})()`;
const LONGTASK_READ = `(function(){var s=window.__lt;if(!s)return {installed:false};return {installed:true,supported:s.supported,error:s.error||null,count:s.entries.length,maxMs:Math.max(0,Math.round(Math.max.apply(null,[0].concat(s.entries.map(function(e){return e.dur}))))),entries:s.entries.slice(-15)}})()`;
// 从扩展后台读取受控标签页的连接状态。
const SW_DIRECT = `new Promise(function(res){try{chrome.debugger.getTargets(function(ts){var t=ts.filter(function(x){return x.type==='page'&&String(x.url).indexOf('http://127.0.0.1:${HTTP}/')===0})[0];if(!t||typeof t.tabId!=='number'){res({noTab:true,count:ts.length});return}var g=globalThis.__obRecoverTest;res({tabId:t.tabId,status:g?g.getStatus(t.tabId):'no-hook'})})}catch(e){res({thrown:String(e&&e.message?e.message:e)})}})`;

function connect(wsUrl: string, onEvent?: (method: string, params: any, sessionId?: string) => void): Promise<any> {
  return new Promise<any>((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    let id = 0;
    const pending = new Map<number, any>();
    const failAll = (why: string): void => { for (const [i, p] of pending) { clearTimeout(p.timer); p.reject(new Error(why + ': ' + p.method)); pending.delete(i); } };
    ws.onmessage = (ev: any) => {
      const m = JSON.parse(String(ev.data));
      if (m.id) { const p = pending.get(m.id); if (p) { pending.delete(m.id); clearTimeout(p.timer); m.error ? p.reject(new Error(m.error.message)) : p.resolve(m.result); } return; }
      if (onEvent && m.method) { try { onEvent(m.method, m.params || {}, m.sessionId); } catch { /* ignore */ } }
    };
    ws.onerror = () => { reject(new Error('ws error')); failAll('ws error'); };
    ws.onclose = () => failAll('ws closed');
    ws.onopen = () => resolve({
      send(method: string, params: any = {}, sessionId?: string): Promise<any> {
        return new Promise<any>((res, rej) => {
          const i = ++id;
          const timer = setTimeout(() => { pending.delete(i); rej(new Error('CDP timeout: ' + method)); }, 20000);
          pending.set(i, { resolve: res, reject: rej, timer, method });
          const msg: any = { id: i, method, params };
          if (sessionId) msg.sessionId = sessionId;
          ws.send(JSON.stringify(msg));
        });
      },
      close(): void { ws.close(); },
    });
  });
}

async function main(): Promise<void> {
  mkdirSync(ROOT + '/test/acceptance', { recursive: true });
  if (existsSync(OUT)) { console.log('REFUSED: output exists: ' + OUT); process.exit(2); }
  const T0 = Date.now();
  const now = (): number => Date.now() - T0;
  const out: Record<string, any> = {
    schema: 'ob-recover.panel-perf/2',
    runNo: RUN_NO,
    buildLabel: LABEL,
    buildPath: DIST,
    startedAt: new Date(T0).toISOString(),
    note: 'local page only; every non-local host is unresolvable; observation only; no capture started, no real site touched',
    conditions: { headless: HEADLESS, resolverRules: RESOLVER_RULES, ports: { cdp: PORT, http: HTTP }, probeTimeoutMs: PROBE_TIMEOUT_MS, analyzeWindowMs: ANALYZE_WINDOW_MS },
    fixture: {},
    dist: {},
    steps: {},
  };
  const fixtureRaw = readFileSync(ROOT + '/' + fixturePath);
  out.fixture = { path: fixturePath, bytes: fixtureRaw.length, sha256: sha(fixtureRaw) };
  if (out.fixture.sha256 !== expectedHash) throw new Error('Fixture fingerprint mismatch');
  for (const f of ['background.js', 'devtools.js', 'panel.js', 'sandbox.js']) out.dist[f] = sha(readFileSync(DIST + '/' + f));
  const assets = (readdirSync(DIST + '/assets') as string[]).filter(file => /^decoder-analysis\.worker-[\w-]+\.js$/.test(file));
  if (assets.length !== 1) throw new Error('Expected one analysis Worker asset in the build');
  const workerPath = '/assets/' + assets[0];
  out.worker = { path: workerPath, sha256: sha(readFileSync(DIST + workerPath)), observedUrls: [] };
  let firstSave = true;
  const save = (): void => { writeFileSync(OUT, JSON.stringify(out, null, 2), { flag: firstSave ? 'wx' : 'w' }); firstSave = false; };
  save();

  for (const p of [PORT, HTTP]) {
    let busy = false;
    try { await fetch('http://127.0.0.1:' + p + '/json/version', { signal: AbortSignal.timeout(1000) }); busy = true; } catch { /* free */ }
    if (busy) { console.log('REFUSED: port ' + p + ' busy'); process.exit(2); }
  }

  const appBuf = fixtureRaw;
  const served: any[] = [];
  const server = createServer((req: any, res: any) => {
    const name = String(req.url || '/').split('?')[0];
    let body: Buffer | null = null;
    let type = 'text/plain';
    if (name === '/index.html' || name === '/') { body = Buffer.from(HTML, 'utf8'); type = 'text/html; charset=utf-8'; } else if (name === '/app.js') { body = appBuf; type = 'text/javascript'; }
    served.push({ at: now(), path: name, status: body ? 200 : 404, bytes: body ? body.length : 0 });
    res.writeHead(body ? 200 : 404, { 'Content-Type': type, 'Cache-Control': 'no-store' });
    res.end(body || 'nf');
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(HTTP, '127.0.0.1', resolve);
  }).catch(error => {
    out.fatal = 'Local fixture server: ' + String(error);
    out.finishedAt = new Date().toISOString();
    save();
    throw error;
  });

  const probes: any[] = [];
  const rtLogs: any[] = [];
  out.probes = probes;
  out.panelLog = rtLogs;
  const labels: Record<string, string> = {};
  let b: any = null;
  let psid = '';
  let swSid = '';
  const exceptions: any[] = [];
  out.exceptions = exceptions;

  const onEvent = (method: string, params: any, sessionId?: string): void => {
    const label = sessionId ? labels[sessionId] : undefined;
    // Chrome 155 不在全局目标发现里列出 DevTools 面板的专用 Worker；面板会话自动附加时由 attachedToTarget 报告实际 URL
    if (method === 'Target.targetCreated' || method === 'Target.targetInfoChanged' || method === 'Target.attachedToTarget') {
      const info = params.targetInfo;
      if (info?.type === 'worker' && info.url === 'chrome-extension://' + out.extensionId + workerPath &&
          !out.worker.observedUrls.includes(info.url)) out.worker.observedUrls.push(info.url);
    } else if (method === 'Runtime.exceptionThrown' && label) {
      const d = params.exceptionDetails || {};
      if (exceptions.length < 50) exceptions.push({ t: now(), session: label, text: short(d.text, 200), description: short(d.exception && d.exception.description, 400) });
    } else if (method === 'Runtime.consoleAPICalled' && label === 'panel') {
      const text = short((params.args || []).map((a: any) => (a.value !== undefined ? a.value : (a.description || a.type))).join(' '), 300);
      if (text.indexOf('分析') >= 0 || text.indexOf('脚本') >= 0) out.panelLog.push({ t: now(), type: params.type, text });
    }
  };

  const step = async (name: string, fn: () => Promise<any>): Promise<any> => {
    const t = now();
    let v: any;
    try { v = { ok: true, value: await fn() }; } catch (e: any) { v = { ok: false, error: short(e && e.message ? e.message : e) }; }
    out.steps[name] = { at: t, ms: now() - t, ...v };
    save();
    return out.steps[name];
  };

  const PROFILE = mkdtempSync((env.TEMP || env.TMP || ROOT) + '/ob-panel-perf-');
  out.conditions.profile = PROFILE;
  const args = ['--remote-debugging-port=' + PORT, '--user-data-dir=' + PROFILE, '--no-first-run', '--no-default-browser-check', '--disable-gpu', '--window-size=1600,1000', '--host-resolver-rules=' + RESOLVER_RULES];
  if (HEADLESS) args.push('--headless=new');
  args.push('--enable-unsafe-extension-debugging', 'about:blank');
  const child = spawn(CHROME, args, { stdio: 'ignore', windowsHide: true });
  child.on('error', (err: Error) => { out.launchError = err.message; });
  const killChrome = (): void => {
    if (!child.pid || child.exitCode !== null) return;
    try { execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }); } catch { /* already exited */ }
  };
  const watchdog = setTimeout(() => {
    out.abortedBy = 'global cap';
    try { save(); } catch { /* ignore */ }
    killChrome();
    process.exit(3);
  }, GLOBAL_CAP_MS);

  try {
    let ver: any = null;
    for (let i = 0; i < 80 && !ver; i++) {
      if (out.launchError || child.exitCode !== null) throw new Error(out.launchError || 'Browser exited with code ' + child.exitCode);
      try { ver = await (await fetch('http://127.0.0.1:' + PORT + '/json/version', { signal: AbortSignal.timeout(2000) })).json(); } catch { await sleep(300); }
    }
    if (!ver) throw new Error('chrome devtools port unreachable');
    out.chrome = ver.Browser;
    await sleep(800);
    b = await connect(ver.webSocketDebuggerUrl, onEvent);
    await b.send('Target.setDiscoverTargets', { discover: true });
    const extId: string = (await b.send('Extensions.loadUnpacked', { path: DIST })).id;
    out.extensionId = extId;
    await sleep(1500);
    // 顺序很关键：先建空白页 → 打开 DevTools → 连接调试器 → 才导航到目标页。
    // 后台连接完成后再解析目标脚本，使面板能收到本轮 script-discovered。
    const page: any = await b.send('Target.createTarget', { url: 'about:blank' });
    await sleep(800);
    const pageSid: string = (await b.send('Target.attachToTarget', { targetId: page.targetId, flatten: true })).sessionId;
    labels[pageSid] = 'page';
    await b.send('Page.enable', {}, pageSid);
    await b.send('Target.openDevTools', { targetId: page.targetId });
    await sleep(6000);

    const tg0: any = await b.send('Target.getTargets');
    const dt = tg0.targetInfos.find((t: any) => t.type === 'page' && String(t.url).startsWith('devtools://'));
    const dsid: string = (await b.send('Target.attachToTarget', { targetId: dt.targetId, flatten: true })).sessionId;
    labels[dsid] = 'devtools';
    await b.send('Runtime.evaluate', { expression: SHOW, awaitPromise: true, returnByValue: true }, dsid);
    await sleep(2500);

    const tg1: any = await b.send('Target.getTargets');
    const pt = tg1.targetInfos.find((t: any) => String(t.url).indexOf(extId + '/panel.html') >= 0);
    psid = (await b.send('Target.attachToTarget', { targetId: pt.targetId, flatten: true })).sessionId;
    labels[psid] = 'panel';
    const sw = tg1.targetInfos.find((t: any) => t.type === 'service_worker' && String(t.url).indexOf(extId + '/background.js') >= 0);
    if (sw) { swSid = (await b.send('Target.attachToTarget', { targetId: sw.targetId, flatten: true })).sessionId; labels[swSid] = 'sw'; }
    await b.send('Runtime.enable', {}, psid);
    await b.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true }, psid);
    if (swSid) await b.send('Runtime.enable', {}, swSid);

    const ev = async (sid: string, expr: string, awaitPromise = false): Promise<any> => {
      const r: any = await b.send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise }, sid);
      if (r.exceptionDetails) return { error: short(r.exceptionDetails.text) };
      return r.result.value;
    };
    const timed = async (name: string, fn: () => Promise<any>, ms = PROBE_TIMEOUT_MS): Promise<any> => {
      const t0 = Date.now();
      try {
        const r: any = await Promise.race([fn().then((v: any) => ({ v }), (e: any) => ({ err: short(e && e.message ? e.message : e) })), sleep(ms).then(() => ({ to: true }))]);
        const el = Date.now() - t0;
        if (r.to) return { name, ok: false, timeout: true, ms: el };
        if (r.err !== undefined) return { name, ok: false, error: r.err, ms: el };
        return { name, ok: true, ms: el, value: r.v };
      } catch (e: any) { return { name, ok: false, error: short(e && e.message ? e.message : e), ms: Date.now() - t0 }; }
    };

    await step('clickConnect', async () => {
      const r = await ev(psid, `document.getElementById('btn-rt-connect').click();1`, false);
      return { clicked: true, result: r };
    });
    // 等面板确认调试器连接后再导航到测试页。
    await step('waitConnected', async () => {
      const t0 = Date.now();
      let last: any = null;
      while (Date.now() - t0 < 45000) {
        await sleep(1000);
        const r = await timed('status', () => ev(psid, `(function(){var s=document.getElementById('rt-debugger-status');return s?s.textContent:null})()`), 5000);
        last = r;
        if (r.ok && String(r.value).indexOf('已连接') >= 0) return { status: r.value, ms: Date.now() - t0 };
      }
      return { status: last && last.value, ms: Date.now() - t0, note: 'connect status never showed connected' };
    });
    if (!out.steps.waitConnected.value?.status?.includes('已连接')) throw new Error('Panel debugger did not connect');
    const installProbe = readFileSync(ROOT + '/scripts/p47-panel-target-probe.js', 'utf8');
    const installed = await ev(psid, installProbe + '(' + JSON.stringify({ url: TARGET_URL, sha256: expectedHash }) + ')');
    if (installed !== true) throw new Error('Target observation could not be installed');
    await ev(psid, LAG_INSTALL);
    await ev(psid, LONGTASK_INSTALL);
    await step('navigateToHeavyPage', async () => {
      await b.send('Page.navigate', { url: 'http://127.0.0.1:' + HTTP + '/index.html' }, pageSid);
      let loaded = false;
      for (let i = 0; i < 60; i++) {
        if ((await ev(pageSid, `location.href === ${JSON.stringify('http://127.0.0.1:' + HTTP + '/index.html')} && document.readyState === 'complete'`)) === true) { loaded = true; break; }
        await sleep(200);
      }
      if (!loaded) throw new Error('Fixture document did not finish loading');
      await b.send('Runtime.enable', {}, pageSid);
      const compiled = await b.send('Runtime.compileScript', { expression: fixtureRaw.toString('utf8'), sourceURL: TARGET_URL, persistScript: true }, pageSid);
      if (!compiled.scriptId || compiled.exceptionDetails) throw new Error('Fixture did not compile');
      return { navigatedAt: now(), compiledScriptId: compiled.scriptId };
    });
    if (!out.steps.navigateToHeavyPage.ok) throw new Error(out.steps.navigateToHeavyPage.error);

    // 分析进行中：每 500 ms 采样面板往返、SW（面板无关）往返、页面往返与滞后读数
    const analyzeStart = now();
    let analysisDone = false;
    let lastDec: any = null;
    let target: any = null;
    const terminalErrors = ['failed', 'digest-error', 'version-mismatch', 'ambiguous', 'queue-full', 'timed-out', 'canceled', 'script-id-mismatch'];
    while (now() - analyzeStart < ANALYZE_WINDOW_MS) {
      const t = now();
      const [p, s, pg, lag] = await Promise.all([
        timed('panel', () => ev(psid, PANEL_RT)),
        swSid ? timed('sw', () => ev(swSid, 'Date.now()')) : Promise.resolve({ name: 'sw', ok: false, error: 'no sw' } as any),
        timed('page', () => ev(pageSid, '1+1')),
        timed('lag', () => ev(psid, LAG_READ), 2000),
      ]);
      const dec = await timed('dec', () => ev(psid, DEC), 2000);
      if (dec.ok) lastDec = dec.value;
      probes.push({
        t,
        panel: { ok: p.ok, ms: p.ms, timeout: !!p.timeout },
        sw: { ok: s.ok, ms: s.ms, timeout: !!s.timeout },
        page: { ok: pg.ok, ms: pg.ms, timeout: !!pg.timeout },
        lag: lag.ok && lag.value ? { maxGapMs: lag.value.maxGapMs, ticks: lag.value.ticks, gapCount: lag.value.gapCount } : null,
        dec: dec.ok ? dec.value : null,
      });
      const observation = await timed('target', () => ev(psid, 'globalThis.__p47TargetSample()'));
      if (observation.ok && observation.value?.status) {
        target = observation.value;
        if (target.status === 'committed') {
          analysisDone = target.requests[0].scriptId === out.steps.navigateToHeavyPage.value.compiledScriptId;
          if (!analysisDone) target.status = 'script-id-mismatch';
          break;
        }
        if (terminalErrors.includes(target.status)) break;
      }
      if (probes.length % 5 === 0) save();
      await sleep(500);
    }
    const task = target?.requests[0];
    out.analysis = {
      done: analysisDone,
      target,
      finalState: analysisDone ? 'committed' : (terminalErrors.includes(target?.status) ? target.status : 'observation-deadline'),
      observedQueueMs: task && target.discoveredAt != null ? Math.max(0, task.dispatchedAt - target.discoveredAt) : null,
      workerRoundTripMs: task?.receivedAt != null ? task.receivedAt - task.dispatchedAt : null,
      commitObservedAfterReplyMs: target?.committedAt != null && task?.receivedAt != null ? target.committedAt - task.receivedAt : null,
      windowMs: now() - analyzeStart,
      finalDecoderStats: lastDec,
      probeCount: probes.length,
      panelTimeouts: probes.filter((p: any) => p.panel.timeout).length,
      panelMaxMs: Math.max(0, ...probes.map((p: any) => p.panel.ms || 0)),
      swTimeouts: probes.filter((p: any) => p.sw.timeout).length,
      pageTimeouts: probes.filter((p: any) => p.page.timeout).length,
      pageMaxMs: Math.max(0, ...probes.map((p: any) => p.page.ms || 0)),
    };
    save();

    await step('finalLag', async () => await ev(psid, LAG_READ));
    await step('finalLongTasks', async () => await ev(psid, LONGTASK_READ));
    await step('finalDec', async () => await ev(psid, DEC));
    await step('swDirect', async () => (swSid ? await ev(swSid, SW_DIRECT, true) : { noSw: true }));
    const decAfter = out.steps.finalDec.value;
    out.verdict = {
      panelStayedResponsive: out.analysis.panelTimeouts === 0,
      candidatesFound: task?.reply?.candidates ?? null,
      allScriptsCandidates: decAfter ? Number(decAfter.candidates) : null,
      analysisCompleted: !!analysisDone,
      workerUrlVerified: out.worker.observedUrls.length === 1,
      note: 'Target success requires one matching Worker request, the exact source SHA-256, a successful reply and a ready panel selection for the same script ID. Queue and commit times are observed bounds.',
    };
  } catch (e: any) {
    out.fatal = short(e && e.message ? e.message : e, 500);
  } finally {
    clearTimeout(watchdog);
    try { if (b) b.close(); } catch { /* ignore */ }
    killChrome();
    try { server.close(); } catch { /* ignore */ }
    out.served = served;
    out.finishedAt = new Date().toISOString();
    try { save(); } catch { /* ignore */ }
  }
  console.log('done fatal=' + (out.fatal || 'none') + ' panelTimeouts=' + (out.analysis ? out.analysis.panelTimeouts : 'n/a') + ' candidates=' + (out.verdict ? out.verdict.candidatesFound : 'n/a') + ' out=' + OUT);
  if (!out.verdict?.analysisCompleted || !out.verdict.workerUrlVerified || out.fatal || out.abortedBy) throw new Error('Target analysis or its Worker asset was not verified: ' + OUT);
}

main().then(() => process.exit(0)).catch((e) => { console.error(e); process.exit(1); });
