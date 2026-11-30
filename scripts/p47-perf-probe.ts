// 2026-11-30 用户：「面板好像会卡，我的要求就是点击什么滑动什么立刻响应，内容可以是正在加载」。
// 测量面板主线程在每个操作里被占住多久：真实扩展、真实 DevTools，本地页面加载一个大脚本（默认 nhsa 归档 3.4 MB，网络全部屏蔽，不访问网站）。
// 面板里装 PerformanceObserver('longtask') 与 rAF 帧间隔记录；每一步记下：最长阻塞、超过 50ms 的阻塞总和、最长帧间隔，以及点击到下一帧的延迟。
// 运行：RUN_NO=<编号> [SCRIPT=路径] npx tsx scripts/p47-perf-probe.ts
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import process from 'node:process';

const ROOT = process.cwd();
const env = process.env;
const RUN_NO = String(env.RUN_NO || Date.now());
if (!/^[\w-]+$/.test(RUN_NO)) throw new Error('Invalid RUN_NO');
const DIST = ROOT + '/dist';
const SCRIPT = env.SCRIPT || ROOT + '/test/fixtures/real-ob-sites/nhsa-fuwu/run-20261130T0531Z/script.js';
const OUT = ROOT + '/test/acceptance/p47-perf-run' + RUN_NO + '.json';
const CHROME = env.CHROME_PATH || 'C:/Users/Administrator/AppData/Local/Google/Chrome/Application/chrome.exe';
const PORT = 9521;
const HTTP = 8821;
const ORIGIN = 'http://127.0.0.1:' + HTTP;
const JS_URL = ORIGIN + '/big/app.js';
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const sha = (b: any) => createHash('sha256').update(b).digest('hex');
const FE = 'devtools://devtools/bundled/';
const SHOW = `(async function(){var m=await import('${FE}ui/legacy/legacy.js');var iv=m.InspectorView.InspectorView.instance();var id=iv.tabbedPane.tabIds().find(function(x){return x.indexOf('OB-Recover')>=0});if(!id)return {error:'no tab'};await iv.showPanel(id);return 1})()`;

// 面板里的计时器：longtask 与帧间隔，按「标记」分段
const INSTALL = `(() => {
  if (globalThis.__perf) return 1;
  const P = globalThis.__perf = { mark: 'init', tasks: [], frames: [], last: performance.now() };
  try { new PerformanceObserver((l) => { for (const e of l.getEntries()) P.tasks.push({ mark: P.mark, t: e.startTime, d: e.duration }); }).observe({ type: 'longtask', buffered: true }); } catch (e) { P.noLongtask = String(e); }
  const tick = (now) => { P.frames.push({ mark: P.mark, gap: now - P.last }); P.last = now; if (P.frames.length > 20000) P.frames.splice(0, 5000); requestAnimationFrame(tick); };
  requestAnimationFrame(tick);
  return 1;
})()`;
const SET_BP_TEXT = (url: string, text: string) => `(async function(url,text){var ws=await import('${FE}models/workspace/workspace.js');var u=ws.Workspace.WorkspaceImpl.instance().uiSourceCodes().find(function(x){return x.url()===url});if(!u)return {error:'uiSourceCode not found'};var c=await u.requestContentData();var s=c&&(c.text!==undefined?c.text:c.content);if(typeof s!=='string'){var r=await u.requestContent();s=r&&r.content;}var i=s.indexOf(text);if(i<0)return {error:'text not found'};var before=s.slice(0,i).split(String.fromCharCode(10));var line=before.length-1;var col=before[before.length-1].length;var bpm=await import('${FE}models/breakpoints/breakpoints.js');var m=bpm.BreakpointManager.BreakpointManager.instance();await m.setBreakpoint(u,line,col,'',true,false,(bpm.BreakpointManager.BreakpointOrigin||{}).USER_ACTION);return {ok:true,line:line,col:col}})(${JSON.stringify(url)},${JSON.stringify(text)})`;
const DM = `var sdk=await import('${FE}core/sdk/sdk.js');var tm=sdk.TargetManager.TargetManager.instance();var tg=tm.primaryPageTarget();var dm=tg&&tg.model(sdk.DebuggerModel.DebuggerModel);`;
const FE_STATE = `(async function(){${DM}var d=dm&&dm.debuggerPausedDetails();var top=d&&d.callFrames&&d.callFrames[0];var loc=top&&top.location();return {paused:!!(dm&&dm.isPaused()),top:top?{fn:top.functionName,line:loc.lineNumber,col:loc.columnNumber}:null}})()`;
const MARK = (m: string) => `(() => { globalThis.__perf.mark = ${JSON.stringify(m)}; return 1; })()`;
const SUMMARY = `(() => { const P = globalThis.__perf; const by = {}; for (const x of P.tasks) { const s = by[x.mark] ??= { tasks: 0, longest: 0, blockedMs: 0, maxFrameGap: 0, frames: 0 }; s.tasks++; s.longest = Math.max(s.longest, Math.round(x.d)); s.blockedMs += Math.round(x.d); } for (const f of P.frames) { const s = by[f.mark] ??= { tasks: 0, longest: 0, blockedMs: 0, maxFrameGap: 0, frames: 0 }; s.frames++; s.maxFrameGap = Math.max(s.maxFrameGap, Math.round(f.gap)); } return by; })()`;
// 点击到下一帧：在面板里点，记到下一个 rAF 的时间（主线程被占住时会很长）
const CLICK_LATENCY = (sel: string) => `new Promise((res) => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) { res({ error: 'no ' + ${JSON.stringify(sel)} }); return; } const t0 = performance.now(); el.click(); requestAnimationFrame(() => res({ ms: Math.round(performance.now() - t0) })); })`;

function connect(wsUrl: string): Promise<any> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    let id = 0;
    const pending = new Map<number, any>();
    const listeners: ((m: any) => void)[] = [];
    ws.onmessage = (ev: any) => { const m = JSON.parse(String(ev.data)); if (!m.id) { for (const f of listeners) f(m); return; } const p = pending.get(m.id); if (p) { pending.delete(m.id); clearTimeout(p.timer); m.error ? p.reject(new Error(m.error.message)) : p.resolve(m.result); } };
    ws.onerror = () => reject(new Error('ws error'));
    ws.onopen = () => resolve({
      send(method: string, params: any = {}, sessionId?: string): Promise<any> {
        return new Promise((res, rej) => {
          const i = ++id;
          const timer = setTimeout(() => { pending.delete(i); rej(new Error('CDP timeout: ' + method)); }, 120000);
          pending.set(i, { resolve: res, reject: rej, timer });
          const msg: any = { id: i, method, params };
          if (sessionId) msg.sessionId = sessionId;
          ws.send(JSON.stringify(msg));
        });
      },
      on(f: (m: any) => void) { listeners.push(f); },
      close() { ws.close(); },
    });
  });
}

async function main(): Promise<void> {
  if (existsSync(OUT)) { console.log('REFUSED: output exists ' + OUT); process.exit(2); }
  const body = readFileSync(SCRIPT);
  const out: any = { schema: 'ob-recover.perf-probe/1', runNo: RUN_NO, script: { path: SCRIPT.replace(ROOT + '/', ''), bytes: body.length, sha256: sha(body).slice(0, 16) }, dist: {}, steps: {} };
  for (const f of ['panel.js', 'sandbox.js']) out.dist[f] = sha(readFileSync(DIST + '/' + f)).slice(0, 12);
  const save = () => writeFileSync(OUT, JSON.stringify(out, null, 2));
  const step = (k: string, v: any) => { out.steps[k] = v; console.log(k + ' ' + JSON.stringify(v).slice(0, 400)); save(); };
  const server = createServer((req: any, res: any) => {
    const name = String(req.url || '/').split('?')[0];
    if (name === '/big/app.js') { res.writeHead(200, { 'Content-Type': 'text/javascript', 'Cache-Control': 'no-store' }); res.end(body); return; }
    if (name === '/big/' || name === '/big/index.html') { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end('<!doctype html><meta charset="utf-8"><title>perf</title><div id="app"></div><script src="/big/app.js"></script>'); return; }
    res.writeHead(404); res.end('nf');
  });
  await new Promise<void>((r, j) => { server.once('error', j); server.listen(HTTP, '127.0.0.1', r); });
  const PROFILE = mkdtempSync((env.TEMP || ROOT) + '/ob-perf-');
  const child = spawn(CHROME, ['--remote-debugging-port=' + PORT, '--user-data-dir=' + PROFILE, '--no-first-run', '--no-default-browser-check', '--window-size=1600,1000',
    '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', '--disable-background-timer-throttling', '--disable-features=CalculateNativeWinOcclusion',
    '--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1', '--enable-unsafe-extension-debugging', 'about:blank'], { stdio: 'ignore', windowsHide: true });
  const kill = () => { if (child.pid && child.exitCode === null) { try { execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' }); } catch { /* gone */ } } };
  const watchdog = setTimeout(() => { out.abortedBy = 'global cap 15min'; save(); kill(); process.exit(3); }, 15 * 60000);
  let b: any;
  try {
    let ver: any = null;
    for (let i = 0; i < 80 && !ver; i++) { try { ver = await (await fetch('http://127.0.0.1:' + PORT + '/json/version', { signal: AbortSignal.timeout(2000) })).json(); } catch { await sleep(300); } }
    b = await connect(ver.webSocketDebuggerUrl);
    out.browser = ver.Browser;
    const extId: string = (await b.send('Extensions.loadUnpacked', { path: DIST })).id;
    await sleep(1500);
    const page = await b.send('Target.createTarget', { url: 'about:blank' });
    await sleep(800);
    const pageSid: string = (await b.send('Target.attachToTarget', { targetId: page.targetId, flatten: true })).sessionId;
    await b.send('Page.enable', {}, pageSid);
    // 页面里的应用不在自己的域名上会跳去登录页（nhsa：sso/loginTrust）。离开本地页面的顶层导航一律中止（ERR_ABORTED 的导航不提交，页面和脚本留在原处）
    out.abortedNavigations = [];
    b.on((m: any) => {
      if (m.method !== 'Fetch.requestPaused' || m.sessionId !== pageSid) return;
      const u = String(m.params.request.url);
      if (u.startsWith(ORIGIN)) void b.send('Fetch.continueRequest', { requestId: m.params.requestId }, pageSid).catch(() => null);
      else { out.abortedNavigations.push(u.split('?')[0]); void b.send('Fetch.failRequest', { requestId: m.params.requestId, errorReason: 'Aborted' }, pageSid).catch(() => null); }
    });
    await b.send('Fetch.enable', { patterns: [{ urlPattern: '*', resourceType: 'Document', requestStage: 'Request' }] }, pageSid);
    await b.send('Target.openDevTools', { targetId: page.targetId });
    await sleep(6000);
    const dt = (await b.send('Target.getTargets')).targetInfos.find((t: any) => t.type === 'page' && String(t.url).startsWith('devtools://'));
    const dsid: string = (await b.send('Target.attachToTarget', { targetId: dt.targetId, flatten: true })).sessionId;
    const ev = async (sid: string, expression: string, ms = 60000) => {
      const r: any = await Promise.race([b.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true, userGesture: true }, sid), sleep(ms).then(() => ({ timeout: true }))]);
      if (r.timeout) return { timeout: true };
      return r.exceptionDetails ? { error: r.exceptionDetails.text + ' ' + String(r.exceptionDetails.exception?.description ?? '').slice(0, 200) } : r.result.value;
    };
    const until = async (fn: () => Promise<any>, ms: number, stepMs = 500): Promise<any> => { const t0 = Date.now(); while (Date.now() - t0 < ms) { let v: any = null; try { v = await fn(); } catch { v = null; } if (v) return v; await sleep(stepMs); } return null; };
    await ev(dsid, SHOW);
    await sleep(2500);
    const pt = (await b.send('Target.getTargets')).targetInfos.find((t: any) => String(t.url).indexOf(extId + '/panel.html') >= 0);
    const psid: string = (await b.send('Target.attachToTarget', { targetId: pt.targetId, flatten: true })).sessionId;
    const pn = (expr: string, ms = 60000) => ev(psid, expr, ms);
    await pn(INSTALL);
    // 面板没在忙时，点击到下一帧应在 50ms 内；忙时这里会排队
    const probeClick = async (label: string) => { const r = await pn(CLICK_LATENCY('.dock-tab[data-pane=runtime]'), 120000); return { label, ...r }; };
    const clicks: any[] = [];
    const PROF = env.PROFILE_PHASES ? env.PROFILE_PHASES.split(',') : [];
    const phase = async (name: string, action: () => Promise<any>, waitFor: () => Promise<any>, ms: number) => {
      await pn(MARK(name));
      const TRACE = env.TRACE_PHASE === name;
      const traceEvents: any[] = [];
      if (TRACE) { b.on((m: any) => { if (m.method === 'Tracing.dataCollected') traceEvents.push(...m.params.value); }); await b.send('Tracing.start', { transferMode: 'ReportEvents', traceConfig: { includedCategories: ['devtools.timeline', 'disabled-by-default-devtools.timeline', 'disabled-by-default-devtools.timeline.invalidationTracking', 'disabled-by-default-devtools.timeline.stack', 'blink', 'v8.execute'], recordMode: 'recordAsMuchAsPossible' } }); }
      if (PROF.includes(name)) { await b.send('Profiler.enable', {}, psid); await b.send('Profiler.setSamplingInterval', { interval: 500 }, psid); await b.send('Profiler.start', {}, psid); }
      const t0 = Date.now();
      const a = await action();
      // 进行中每 700ms 点一次底部页签，量点击到下一帧的延迟
      let done: any = null;
      const t1 = Date.now();
      while (Date.now() - t1 < ms) {
        clicks.push({ phase: name, ...(await probeClick(name)) });
        done = await waitFor().catch(() => null);
        if (done) break;
        await sleep(700);
      }
      const diag = done ? undefined : await pn(`({ list: Array.from(document.querySelectorAll('#script-list li')).map(li => li.title).slice(0, 20), status: (document.getElementById('status') || {}).textContent, nav: globalThis.__obRecoverPanel.getNavigationLog().map(e => ({ at: e.at, url: e.url, decision: e.decision, read: e.read && e.read.href, recorded: e.recorded && e.recorded.href })), log: [].slice.call(document.querySelectorAll('#runtime-log .rt-log-entry')).slice(-30).map(e => e.textContent.slice(0, 160)) })`, 10000);
      if (TRACE) {
        const ended = new Promise<void>((r) => b.on((m: any) => { if (m.method === 'Tracing.tracingComplete') r(); }));
        await b.send('Tracing.end');
        await Promise.race([ended, sleep(30000)]);
        // 只留主要的渲染事件，按时长排序
        const keep = traceEvents.filter((e) => e.ph === 'X' && e.dur > 20000 && /Layout|UpdateLayoutTree|RecalcStyle|Paint|PrePaint|Layerize|FunctionCall|EventDispatch|TimerFire|FireAnimationFrame|ParseHTML|Commit/.test(e.name));
        out.trace = keep.sort((x, y) => y.dur - x.dur).slice(0, 40).map((e) => ({ name: e.name, ms: Math.round(e.dur / 1000), ts: e.ts, pid: e.pid, tid: e.tid, args: JSON.stringify(e.args || {}).slice(0, 300) }));
        // 无效化的原因与触发它的 JS 栈顶：按「原因 + 栈顶函数」汇总
        const inv: Record<string, number> = {};
        for (const e of traceEvents) {
          if (!/InvalidationTracking/.test(e.name)) continue;
          const d = e.args?.data ?? {};
          const st = d.stackTrace?.[0];
          const k = e.name + ' | ' + (d.reason ?? d.invalidationSet?.[0]?.id ?? '') + ' | ' + (st ? st.functionName + '@' + String(st.url).split('/').pop() + ':' + st.lineNumber : 'no-js-stack') + ' | ' + String(d.nodeName ?? '').slice(0, 40);
          inv[k] = (inv[k] || 0) + 1;
        }
        // 强制同步排版：UpdateLayoutTree / Layout 带 JS 栈的，按栈上前三个函数汇总耗时
        const forced: Record<string, { n: number; ms: number }> = {};
        for (const e of traceEvents) {
          if (e.ph !== 'X' || !/^(UpdateLayoutTree|Layout)$/.test(e.name)) continue;
          const st = e.args?.beginData?.stackTrace;
          if (!st || !st.length) continue;
          const k = e.name + ' ← ' + st.slice(0, 3).map((f: any) => (f.functionName || '(anon)') + ':' + f.lineNumber).join(' ← ');
          const x = forced[k] ??= { n: 0, ms: 0 }; x.n++; x.ms += Math.round(e.dur / 1000);
        }
        out.forced = Object.entries(forced).sort((x, y) => y[1].ms - x[1].ms).slice(0, 25);
        out.invalidations = Object.entries(inv).sort((a, b) => b[1] - a[1]).slice(0, 40);
        // 每个长任务里的 JS 顶层调用（函数名 + 文件:行）
        const longTasks = traceEvents.filter((e) => e.ph === 'X' && e.name === 'RunTask' && e.dur > 500000);
        out.longTaskCalls = longTasks.map((lt) => ({ ms: Math.round(lt.dur / 1000), calls: traceEvents.filter((e) => e.ph === 'X' && e.tid === lt.tid && e.ts >= lt.ts && e.ts <= lt.ts + lt.dur && /FunctionCall|TimerFire|FireAnimationFrame|EventDispatch|FireIdleCallback|v8.callFunction/.test(e.name)).slice(0, 12).map((e) => e.name + ' ' + Math.round(e.dur / 1000) + 'ms ' + JSON.stringify(e.args?.data ?? {}).slice(0, 160)) }));
      }
      if (PROF.includes(name)) { const pr = await b.send('Profiler.stop', {}, psid); writeFileSync(OUT.replace(/.json$/, '.' + name + '.cpuprofile'), JSON.stringify(pr.profile)); }
      step('phase:' + name, { action: a, done: !!done, wallMs: Date.now() - t0, diag });
      if (!done && name !== 'scroll' && name !== 'tabs') throw new Error('phase ' + name + ' did not finish');
    };

    await pn(MARK('connect'));
    await pn(`document.getElementById('btn-rt-connect').click();1`);
    await until(async () => { const t = await pn(`document.getElementById('rt-debugger-status').textContent`); return typeof t === 'string' && t !== '未连接' && !/连接中/.test(t) ? t : null; }, 30000);
    await phase('load-page', () => b.send('Page.navigate', { url: ORIGIN + '/big/' }, pageSid),
      async () => (await pn(`Array.from(document.querySelectorAll('#script-list li')).filter(li => li.title === ${JSON.stringify(JS_URL)}).length`, 5000)) === 1, 60000);
    await phase('select-and-analyze', () => pn(`(() => { const m = Array.from(document.querySelectorAll('#script-list li')).find(li => li.title === ${JSON.stringify(JS_URL)}); m.click(); return 1; })()`),
      async () => { const r = await pn(`JSON.stringify(globalThis.__obRecoverPanel.resolveSelected())`, 5000); return typeof r === 'string' && /"kind":"ok"/.test(r); }, 300000);
    await phase('recover', () => pn(`document.getElementById('btn-recover').click();1`),
      async () => { const t = await pn(`document.getElementById('btn-recover').textContent`, 5000); return t === '还原' && (await pn(`document.querySelectorAll('#code-recovered .line-code').length`, 5000)) > 100; }, 300000);
    await phase('scroll', async () => {
      const r: any = await pn(`(() => { const e = document.getElementById('code-original').getBoundingClientRect(); return { x: e.x + e.width / 2, y: e.y + e.height / 2 }; })()`);
      for (let i = 0; i < 40; i++) { await b.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: r.x, y: r.y, deltaX: 0, deltaY: 400 }, dsid).catch(() => null); await sleep(30); }
      return 1;
    }, async () => true, 3000);
    await phase('tabs', async () => { await pn(`(() => { const P = globalThis.__perf; P.mut = []; const code = (n) => !!(n.closest && n.closest('#code-original, #code-recovered')); new MutationObserver((l) => { for (const m of l) { if (code(m.target)) continue; const t = m.target; P.mut.push({ mark: P.mark, el: (t.id ? '#' + t.id : t.tagName.toLowerCase() + (t.className && typeof t.className === 'string' ? '.' + t.className.split(' ').join('.') : '')), attr: m.attributeName, old: String(m.oldValue).slice(0, 60), now: String(t.getAttribute(m.attributeName)).slice(0, 60) }); } }).observe(document.body, { subtree: true, attributes: true, attributeOldValue: true }); return 1; })()`);
      for (const p of ['decoder', 'capture', 'manual', 'report', 'runtime', 'report', 'decoder']) { await pn(MARK('tab-' + p)); clicks.push({ phase: 'tabs', tab: p, ...(await pn(CLICK_LATENCY('.dock-tab[data-pane=' + p + ']'), 120000)) }); await sleep(1500); } return 1; }, async () => true, 1000);
    // 实验：开关底部抽屉的耗时。V0 现状；V2 屏幕外的块改成 content-visibility: hidden（不管无障碍是否开启都完全跳过）
    const toggleMs = async (label: string) => { const r: any[] = []; for (let i = 0; i < 4; i++) { await pn(MARK(label + '-' + i)); const t: any = await pn(`new Promise((res) => { const t0 = performance.now(); document.getElementById('btn-dock-toggle').click(); requestAnimationFrame(() => setTimeout(() => res(Math.round(performance.now() - t0)), 0)); })`, 120000); r.push(t); await sleep(800); } return r; };
    step('exp-a11y', await pn(`(() => { try { return { axEnabled: !!(window.chrome && 1) }; } catch (e) { return String(e); } })()`));
    const tabMs = async (label: string) => { const r: any = {}; for (const t of ['decoder', 'runtime', 'capture', 'decoder', 'runtime']) { await pn(MARK(label + '-' + t)); const v: any = await pn(`new Promise((res) => { const t0 = performance.now(); document.querySelector('.dock-tab[data-pane=${t}]').click(); requestAnimationFrame(() => setTimeout(() => res(Math.round(performance.now() - t0)), 0)); })`, 120000); (r[t] ??= []).push(v); await sleep(800); } return r; };
    step('exp-V0', await toggleMs('V0'));
    step('exp-V0-tabs', await tabMs('V0t'));
    await pn(`(() => { const vis = (el) => { const r = el.getBoundingClientRect(); const p = el.closest('.code-panel').getBoundingClientRect(); return r.bottom > p.top - 2000 && r.top < p.bottom + 2000; }; let h = 0; for (const c of document.querySelectorAll('.code-chunk')) { if (!vis(c)) { c.style.contentVisibility = 'hidden'; h++; } } return h; })()`);
    step('exp-V2', await toggleMs('V2'));
    step('exp-V2-tabs', await tabMs('V2t'));
    step('domStats', await pn(`(() => { const all = document.getElementsByTagName('*').length; const per = {}; for (const id of ['code-original', 'code-recovered']) { const pre = document.getElementById(id); if (!pre) continue; const q = (sel) => pre.querySelectorAll(sel).length; per[id] = { total: pre.getElementsByTagName('*').length, chunks: q('.code-chunk'), chunksOff: q('.code-chunk.cv-off'), rows: q('tr.code-row'), tokens: q('td.line-code *'), layer: (pre.querySelector('.scope-layer, .code-layer') || { getElementsByTagName: () => [] }).getElementsByTagName('*').length, gutter: (pre.querySelector('.gutter-pin') || { getElementsByTagName: () => [] }).getElementsByTagName('*').length, otherDirect: [...pre.children].map((c) => c.className + ':' + c.getElementsByTagName('*').length).filter((x) => !x.startsWith('code-chunk')).slice(0, 6) }; } return { all, per }; })()`));
    if (env.BP_TEXT) {
      // 断点：在大脚本里按文本下断点，重载本地页面（不访问网站），等断点命中后的自动分析
      step('bp-set', await ev(dsid, SET_BP_TEXT(JS_URL, env.BP_TEXT), 60000));
      await pn(MARK('bp-reload'));
      const tR = Date.now();
      await b.send('Page.reload', {}, pageSid);
      const paused = await until(async () => { const st: any = await ev(dsid, FE_STATE, 5000); return st && st.paused ? st : null; }, 120000, 500);
      step('bp-paused', { paused, ms: Date.now() - tR });
      await ev(dsid, SHOW);
      await pn(MARK('bp-analyse'));
      if (env.PROFILE_BP === '1') { await b.send('Profiler.enable', {}, psid); await b.send('Profiler.setSamplingInterval', { interval: 1000 }, psid); await b.send('Profiler.start', {}, psid); }
      const tA = Date.now();
      const res = await until(async () => { const t = await pn(`document.getElementById('man-result').textContent`, 10000); return typeof t === 'string' && t.startsWith('断点命中后自动分析当前函数') ? t : null; }, 300000, 1000);
      const lines = String(res ?? '').split(String.fromCharCode(10));
      if (env.PROFILE_BP === '1') { const pr: any = await b.send('Profiler.stop', {}, psid); writeFileSync(OUT.replace(/.json$/, '.bp.cpuprofile'), JSON.stringify(pr.profile)); }
      step('bp-result', { ms: Date.now() - tA, head: lines[0], summary: lines.filter((l) => /^(脚本其他位置|沙箱|断点所在函数用到的|eval|自动应用|替换数量|拒绝数量|变量语义|自动分析)/.test(l) || /沙箱|超时|失败/.test(l)).slice(0, 30), firstLines: lines.slice(1, 8) });
      await sleep(5000);
      step('bp-right', await pn(`(() => { const t = [].map.call(document.querySelectorAll('#code-recovered .line-code'), (e) => e.textContent).join(String.fromCharCode(10)); const m = t.match(new RegExp('_0x[0-9a-f]+[(](?:0x[0-9a-f]+|[0-9]+)[)]', 'g')) || []; return { lines: t.split(String.fromCharCode(10)).length, decoderLikeLeft: m.length, sample: m.slice(0, 5) }; })()`, 60000));
      step('bp-log', await pn(`[].slice.call(document.querySelectorAll('#runtime-log .rt-log-entry')).slice(-25).map((e) => e.textContent.slice(0, 200))`));
      step('bp-timing', await pn(`[].slice.call(document.querySelectorAll('#runtime-log .rt-log-entry')).map((e) => e.textContent).filter((t) => /自动分析耗时|沙箱预解码|应用耗时|按请求证据|刷新失败|超时/.test(t)).slice(-8).map((t) => t.slice(0, 260))`));
      // 分析完成之后的 20 秒：每 2 秒点一次底部页签，记点击到下一帧的延迟与长任务
      await pn(MARK('post-apply'));
      const postTrace = env.TRACE_POST === '1';
      const postEvents: any[] = [];
      if (postTrace) { b.on((m: any) => { if (m.method === 'Tracing.dataCollected') postEvents.push(...m.params.value); }); await b.send('Tracing.start', { transferMode: 'ReportEvents', traceConfig: { includedCategories: ['devtools.timeline', 'disabled-by-default-devtools.timeline', 'disabled-by-default-devtools.timeline.invalidationTracking', 'disabled-by-default-devtools.timeline.stack', 'blink', 'v8.execute'], recordMode: 'recordAsMuchAsPossible' } }); }
      const post: any[] = [];
      for (let i = 0; i < 10; i++) { const tab = ['runtime', 'manual', 'report', 'decoder', 'capture'][i % 5]; post.push({ tab, ...(await pn(CLICK_LATENCY('.dock-tab[data-pane=' + tab + ']'), 120000)) }); await sleep(2000); }
      step('post-apply-clicks', post);
      if (postTrace) {
        const ended = new Promise<void>((r) => b.on((m: any) => { if (m.method === 'Tracing.tracingComplete') r(); }));
        await b.send('Tracing.end');
        await Promise.race([ended, sleep(30000)]);
        const big = postEvents.filter((e) => e.ph === 'X' && e.dur > 30000 && /Layout|UpdateLayoutTree|Paint|PrePaint|FunctionCall|EventDispatch|TimerFire|FireAnimationFrame|HitTest|IntersectionObserver|ResizeObserver|UpdateLayer|Layerize|Commit|ParseHTML|v8.callFunction|RunMicrotasks/.test(e.name));
        const agg: Record<string, { n: number; ms: number }> = {};
        for (const e of big) { const k = e.name + ' ' + JSON.stringify(e.args?.data?.functionName ?? e.args?.beginData?.stackTrace?.[0]?.functionName ?? e.args?.data?.type ?? '').slice(0, 60); const x = agg[k] ??= { n: 0, ms: 0 }; x.n++; x.ms += Math.round(e.dur / 1000); }
        out.postTrace = Object.entries(agg).sort((x, y) => y[1].ms - x[1].ms).slice(0, 25);
        const forced: Record<string, { n: number; ms: number }> = {};
        for (const e of postEvents) { if (e.ph !== 'X' || !/^(UpdateLayoutTree|Layout)$/.test(e.name)) continue; const st = e.args?.beginData?.stackTrace; const k = e.name + ' ← ' + (st && st.length ? st.slice(0, 3).map((f: any) => (f.functionName || '(anon)') + ':' + f.lineNumber).join(' ← ') : 'no-js') + ' dirty=' + (e.args?.beginData?.dirtyObjects ?? e.args?.beginData?.elementCount ?? ''); const x = forced[k] ??= { n: 0, ms: 0 }; x.n++; x.ms += Math.round(e.dur / 1000); }
        out.postForced = Object.entries(forced).sort((x, y) => y[1].ms - x[1].ms).slice(0, 15);
        save();
      }
      step('bp-axios', await pn(`(() => { const rows = [].map.call(document.querySelectorAll('#code-recovered .line-code'), (e) => e.textContent); const i = rows.findIndex((l) => l.includes('.baseURL &&')); return i < 0 ? null : rows.slice(Math.max(0, i - 2), i + 16); })()`, 60000));
      step('bp-right-after', await pn(`(() => { const t = [].map.call(document.querySelectorAll('#code-recovered .line-code'), (e) => e.textContent).join(String.fromCharCode(10)); const m = t.match(new RegExp('_0x[0-9a-f]+[(](?:0x[0-9a-f]+|[0-9]+)[)]', 'g')) || []; return { lines: t.split(String.fromCharCode(10)).length, decoderLikeLeft: m.length, sample: m.slice(0, 5) }; })()`, 60000));
    }
    step('clicks', clicks);
    step('summary', await pn(SUMMARY));
    step('mutations', await pn(`globalThis.__perf.mut ? globalThis.__perf.mut.slice(0, 200) : null`));
  } catch (e: any) {
    out.error = String(e && e.message ? e.message : e);
  } finally {
    clearTimeout(watchdog);
    save();
    try { b?.close(); } catch { /* closed */ }
    kill();
    server.close();
    console.log('wrote ' + OUT + (out.error ? ' error=' + out.error : ''));
  }
}
main();
