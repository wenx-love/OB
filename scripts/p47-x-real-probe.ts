// 2026-11-30 诊断（用户：真实站点在 _0x45d93a 的 var _0x3c30f0 = !![]; 下断点，继续运行、请求发出后 _0x1c0044 没有改名 requestBody，
// sign 的注释也说「断点处没有观测到它随请求发出」；受控页的 X 验收仍 21/21）。
// 照用户的操作走一遍：真实扩展、独立的浏览器配置、真实 DevTools；在同一处下断点，点一次「下一页」，断点命中后不点面板按钮，
// 读面板记下的断点快照与请求的「形状」，继续运行，看右栏是否改名。
//
// MODE=local（默认）：本地仿真页 test-pages/probe-case（单行脚本、#page 下一页按钮、XHR POST 同名字段），不访问网站，用来先验证本脚本的机械部分。
// MODE=live：qccqcc 杭州列表页。预算：1 次页面加载 + 1 次翻页点击 = 2 个单位（与 L1 运行器同一计数），结束时写入 budget-ledger.json。
//   不重载、不重试、不重放接口。只记录变量名、字段名、长度、是否相等与右栏的改名结果；不记录任何值、cookie、请求头或正文。
//
// 运行：RUN_ID=<新编号> [MODE=live] npx tsx scripts/p47-x-real-probe.ts
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import process from 'node:process';

const ROOT = process.cwd();
const env = process.env;
const MODE = env.MODE === 'live' ? 'live' : 'local';
const RUN_ID = String(env.RUN_ID || '');
if (!/^[\w-]{1,48}$/.test(RUN_ID)) throw new Error('Set RUN_ID');
const DIST = ROOT + '/dist';
const SITE = ROOT + '/test/fixtures/real-ob-sites/l1-qccqcc-hangzhou';
const LEDGER = SITE + '/budget-ledger.json';
const OUT = MODE === 'live' ? SITE + '/run-20261128T0454Z/observed/x-probe.' + RUN_ID + '.json' : ROOT + '/test/acceptance/p47-x-real-probe-local-' + RUN_ID + '.json';
const CHROME = env.CHROME_PATH || 'C:/Users/Administrator/AppData/Local/Google/Chrome/Application/chrome.exe';
const PORT = 9512;
const HTTP = 8817;
const LOCAL_ORIGIN = 'http://127.0.0.1:' + HTTP;
const TARGET = MODE === 'live' ? 'https://hangzhou.qccqcc.com/list.html?keyword=%E5%86%B2%E9%94%8B%E8%A1%A3' : LOCAL_ORIGIN + '/probe-case.html';
const TARGET_HOST = MODE === 'live' ? 'hangzhou.qccqcc.com' : '127.0.0.1:' + HTTP;
const SCRIPT_URL = MODE === 'live' ? 'https://j.17qcc.com/combo?ajax-20&imglazy&pager-5&template-6&rollload&ajaxmethord-5&pluploadfull&qccer-1&hpaitop-5&hpailist-2' : LOCAL_ORIGIN + '/probe-case.js';
const BP_TEXT = 'var _0x3c30f0=!![];';
const ARCHIVE = readFileSync(SITE + '/run-20261128T0454Z/script.js', 'utf8');
const DQ = String.fromCharCode(34);
const nextCls = [...new Set([...ARCHIVE.matchAll(new RegExp('nextCls *: *' + DQ + '([A-Za-z0-9_-]+)' + DQ, 'g'))].map((m) => m[1]))];
const NEXT_CLS = nextCls.length === 1 ? nextCls[0] : null;
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const sha = (s: string | Buffer) => createHash('sha256').update(s).digest('hex');
const FE = 'devtools://devtools/bundled/';
const DM = `var sdk=await import('${FE}core/sdk/sdk.js');var tm=sdk.TargetManager.TargetManager.instance();var tg=tm.primaryPageTarget();var dm=tg&&tg.model(sdk.DebuggerModel.DebuggerModel);`;
const SHOW = `(async function(){var m=await import('${FE}ui/legacy/legacy.js');var iv=m.InspectorView.InspectorView.instance();var id=iv.tabbedPane.tabIds().find(function(x){return x.indexOf('OB-Recover')>=0});if(!id)return {error:'no tab'};await iv.showPanel(id);return {selected:iv.tabbedPane.selectedTabId}})()`;
const FE_STATE = `(async function(){${DM}var d=dm&&dm.debuggerPausedDetails();var top=d&&d.callFrames&&d.callFrames[0];var loc=top&&top.location();return {paused:!!(dm&&dm.isPaused()),top:top?{fn:top.functionName,line:loc.lineNumber,col:loc.columnNumber}:null}})()`;
const FE_RESUME = `(async function(){${DM}if(!dm)return {error:'no debugger model'};await dm.resume();return {ok:true}})()`;
// 按源码文本定位断点（单行脚本要按列下断点）；只返回位置、出现次数与源码哈希，不返回源码
const SET_BP = (url: string, text: string) => `(async function(url,text){var ws=await import('${FE}models/workspace/workspace.js');var u=ws.Workspace.WorkspaceImpl.instance().uiSourceCodes().find(function(x){return x.url()===url});if(!u)return {error:'uiSourceCode not found'};var c=await u.requestContentData();var s=c&&(c.text!==undefined?c.text:c.content);if(typeof s!=='string'){var r=await u.requestContent();s=r&&r.content;}if(typeof s!=='string')return {error:'no content'};var i=s.indexOf(text);var count=s.split(text).length-1;if(i<0)return {error:'text not found',count:count,len:s.length};var before=s.slice(0,i).split('\\n');var line=before.length-1;var col=before[before.length-1].length;var bpm=await import('${FE}models/breakpoints/breakpoints.js');var m=bpm.BreakpointManager.BreakpointManager.instance();var origin=(bpm.BreakpointManager.BreakpointOrigin||{}).USER_ACTION;await m.setBreakpoint(u,line,col,'',true,false,origin);var h=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(s)))).map(function(b){return b.toString(16).padStart(2,'0')}).join('');return {ok:true,line:line,col:col,offset:i,count:count,len:s.length,sha256:h}})(${JSON.stringify(url)},${JSON.stringify(text)})`;
const REMOVE_BPS = `(async function(){var bpm=await import('${FE}models/breakpoints/breakpoints.js');var m=bpm.BreakpointManager.BreakpointManager.instance();for (const b of m.allBreakpointLocations()) { try { await b.breakpoint.remove(false); } catch (e) {} } return 1;})()`;
const NEXT_PROBE = `(function(cls){var box=document.querySelector('#page');if(!box)return {found:false,why:'no #page'};var c=cls?[].slice.call(box.querySelectorAll('a.'+cls)):[];if(c.length!==1)return {found:false,why:'candidates '+c.length};var a=c[0];a.scrollIntoView({block:'center'});var r=a.getBoundingClientRect();var top=document.elementFromPoint(r.left+r.width/2,r.top+r.height/2);return {found:true,x:r.left+r.width/2,y:r.top+r.height/2,covered:!(top&&(top===a||a.contains(top))),disabled:a.classList.contains('disabled')}})(${JSON.stringify(NEXT_CLS)})`;
// 右栏：只取目标变量所在行的「代码去掉字符串字面量」与行尾注释（注释里是原名、字段名、长度，没有值）
const RIGHT_LINES = `(function(){var rows=[].map.call(document.querySelectorAll('#code-recovered .line-code'),function(e){return e.textContent});var strip=function(l){return l.replace(/"(?:[^"\\\\]|\\\\.)*"/g,'"…"').replace(/'(?:[^'\\\\]|\\\\.)*'/g,"'…'")};var want=[/_0x1c0044\\b/,/\\brequestBody\\d*\\b/,/原名 _0x3904ec/,/原名 _0x1c0044/,/原名 _0x35f4f4/];return rows.filter(function(l){return want.some(function(r){return r.test(l)})}).slice(0,20).map(strip)})()`;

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
          const timer = setTimeout(() => { pending.delete(i); rej(new Error('CDP timeout: ' + method)); }, 25000);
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
  const out: any = { schema: 'ob-recover.x-real-probe/1', runId: RUN_ID, mode: MODE, startedAt: new Date().toISOString(), nextCls: NEXT_CLS, dist: {}, budget: { pageLoads: 0, clicks: 0 }, steps: {}, stop: null };
  for (const f of ['background.js', 'devtools.js', 'panel.js', 'sandbox.js']) out.dist[f] = sha(readFileSync(DIST + '/' + f)).slice(0, 12);
  const save = () => writeFileSync(OUT, JSON.stringify(out, null, 2));
  const step = (k: string, v: any) => { out.steps[k] = v; console.log(k + ' ' + JSON.stringify(v).slice(0, 600)); save(); };
  const stop = (gate: string, detail: any) => { out.stop = { gate, detail }; save(); throw new Error('STOP ' + gate); };
  let ledgerRemaining: number | null = null;
  if (MODE === 'live') {
    const lg = JSON.parse(readFileSync(LEDGER, 'utf8'));
    ledgerRemaining = Number(lg.remaining);
    if (!(ledgerRemaining >= 2)) throw new Error('budget insufficient');
    out.budget.ledgerRemainingBefore = ledgerRemaining;
  }
  save();

  let server: any = null;
  if (MODE === 'local') {
    server = createServer((req: any, res: any) => {
      const name = String(req.url || '/').split('?')[0].replace(/^\/+/, '');
      if (req.method === 'POST') { req.on('data', () => {}); req.on('end', () => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end('{"Result":"ok"}'); }); return; }
      const file = ROOT + '/test-pages/' + name;
      if (!/^probe-case\.(html|js)$/.test(name) || !existsSync(file)) { res.writeHead(404); res.end('nf'); return; }
      res.writeHead(200, { 'Content-Type': name.endsWith('.js') ? 'text/javascript' : 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(readFileSync(file));
    });
    await new Promise<void>((r, j) => { server.once('error', j); server.listen(HTTP, '127.0.0.1', r); });
  }
  const PROFILE = mkdtempSync((env.TEMP || ROOT) + '/ob-xprobe-');
  const args = ['--remote-debugging-port=' + PORT, '--user-data-dir=' + PROFILE, '--no-first-run', '--no-default-browser-check', '--window-size=1600,1000',
    '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', '--disable-background-timer-throttling', '--disable-features=CalculateNativeWinOcclusion', '--enable-unsafe-extension-debugging'];
  if (MODE === 'local') args.push('--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1');
  args.push('about:blank');
  const child = spawn(CHROME, args, { stdio: 'ignore', windowsHide: true });
  const kill = () => { if (child.pid && child.exitCode === null) { try { execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' }); } catch { /* gone */ } } };
  const watchdog = setTimeout(() => { out.stop = out.stop ?? { gate: 'global-cap-8min' }; finish(); kill(); process.exit(3); }, 8 * 60000);
  const finish = () => {
    out.finishedAt = new Date().toISOString();
    out.budget.unitsConsumed = out.budget.pageLoads + out.budget.clicks;
    if (MODE === 'live' && out.budget.unitsConsumed > 0 && !out.budget.ledgerWritten) {
      const lg = JSON.parse(readFileSync(LEDGER, 'utf8'));
      lg.entries.push({ id: 'x-probe-' + RUN_ID, units: out.budget.unitsConsumed, source: 'written by scripts/p47-x-real-probe.ts at the end of the run from its own counters: pageLoads ' + out.budget.pageLoads + ', clicks ' + out.budget.clicks, recordedBy: 'runner', stop: out.stop ? out.stop.gate : null, evidenceFile: 'run-20261128T0454Z/observed/x-probe.' + RUN_ID + '.json', approvedBy: 'user 2026-11-30: 同意授权 (max 2 units)' });
      lg.used = Number(lg.used) + out.budget.unitsConsumed;
      lg.remaining = Number(lg.budget) - lg.used;
      writeFileSync(LEDGER, JSON.stringify(lg, null, 2) + '\n');
      out.budget.ledgerWritten = true;
      out.budget.ledgerRemainingAfter = lg.remaining;
    }
    save();
  };
  let b: any;
  try {
    let ver: any = null;
    for (let i = 0; i < 80 && !ver; i++) { try { ver = await (await fetch('http://127.0.0.1:' + PORT + '/json/version', { signal: AbortSignal.timeout(2000) })).json(); } catch { await sleep(300); } }
    if (!ver) stop('browser-unreachable', null);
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
    if (!dt) stop('devtools-missing', null);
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
    await ev(dsid, SHOW);
    await sleep(2500);
    const tg1 = await b.send('Target.getTargets');
    const pt = tg1.targetInfos.find((t: any) => String(t.url).indexOf(extId + '/panel.html') >= 0);
    if (!pt) stop('panel-missing', null);
    const psid: string = (await b.send('Target.attachToTarget', { targetId: pt.targetId, flatten: true })).sessionId;
    const pn = (expr: string, ms = 10000) => ev(psid, expr, ms);
    await pn(`document.getElementById('btn-rt-connect').click();1`);
    const conn = await until(async () => { const t = await pn(`document.getElementById('rt-debugger-status').textContent`); return typeof t === 'string' && t !== '未连接' && !/连接中/.test(t) ? t : null; }, 20000);
    step('connect', conn);
    if (!conn) stop('connect-timeout', null);

    // ── 唯一的一次页面加载 ──
    out.budget.pageLoads = 1;
    save();
    const nav = await b.send('Page.navigate', { url: TARGET }, pageSid);
    if (nav.errorText) stop('navigation-failed', nav.errorText);
    const doc = await until(async () => { const r = await ev(pageSid, `JSON.stringify({host:location.host,path:location.pathname,ready:document.readyState})`, 5000); try { const j = JSON.parse(String(r)); return j.ready === 'complete' ? j : null; } catch { return null; } }, 60000, 1000);
    step('document', doc);
    if (!doc || doc.host !== TARGET_HOST || /login/i.test(doc.path)) stop('not-target-document', doc);

    // ── 选中脚本、等静态分析 ──
    const listed = await until(async () => (await pn(`Array.from(document.querySelectorAll('#script-list li')).filter(li => li.title === ${JSON.stringify(SCRIPT_URL)}).length`)) === 1 ? true : null, 60000, 1000);
    if (!listed) stop('script-not-listed', await pn(`Array.from(document.querySelectorAll('#script-list li')).length`));
    await pn(`(() => { const m = Array.from(document.querySelectorAll('#script-list li')).find(li => li.title === ${JSON.stringify(SCRIPT_URL)}); if (m && !m.classList.contains('active')) m.click(); return 1; })()`);
    const analysed = await until(async () => { const r = await pn(`JSON.stringify(globalThis.__obRecoverPanel.resolveSelected())`); return typeof r === 'string' && /"kind":"ok"/.test(r) ? 'ok' : null; }, 180000, 1000);
    step('analysed', analysed);
    if (!analysed) stop('analysis-timeout', null);

    // ── 用户的断点 ──
    await ev(dsid, REMOVE_BPS);
    const bp = await ev(dsid, SET_BP(SCRIPT_URL, BP_TEXT));
    step('breakpoint', { ...bp, archiveSha256Prefix: sha(ARCHIVE).slice(0, 16), liveEqualsArchive: bp && bp.sha256 === sha(ARCHIVE) });
    if (!bp || !bp.ok || bp.count !== 1) stop('breakpoint-failed', bp);
    await sleep(1000);

    // ── 唯一的一次翻页点击 ──
    const np = await ev(pageSid, NEXT_PROBE);
    step('nextButton', np);
    if (!np || !np.found || np.covered || np.disabled) stop('next-button-unusable', np);
    out.budget.clicks = 1;
    save();
    for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) {
      try { await b.send('Input.dispatchMouseEvent', { type, x: np.x, y: np.y, button: 'left', clickCount: type === 'mouseMoved' ? 0 : 1 }, pageSid); } catch (e: any) { step('click-' + type, String(e.message)); }
    }
    const paused = await until(async () => { const s: any = await ev(dsid, FE_STATE, 5000); return s && s.paused && s.top && s.top.line === bp.line && s.top.col >= bp.col && s.top.col < bp.col + BP_TEXT.length ? s : null; }, 30000, 300);
    step('paused', paused ?? await ev(dsid, FE_STATE, 5000));
    if (!paused) stop('not-paused-at-breakpoint', null);

    // ── 断点命中后不点任何按钮，等面板自动分析 ──
    await ev(dsid, SHOW);
    const result = await until(async () => { const t = await pn(`document.getElementById('man-result').textContent`); return typeof t === 'string' && t.startsWith('断点命中后自动分析当前函数') ? t : null; }, 120000, 1000);
    const resultLines = String(result ?? '').split('\n');
    step('autoAnalysis', { done: !!result, semanticLine: resultLines.find((l) => l.includes('变量语义命名')) ?? null, headline: resultLines[0] ?? null });
    await sleep(2000);
    step('atPause', await pn(`JSON.stringify(globalThis.__obRecoverPanel.semanticDebug())`, 20000).then((s: any) => { try { return JSON.parse(s); } catch { return s; } }));
    step('rightAtPause', await pn(RIGHT_LINES));

    // ── 继续运行，请求发出 ──
    await ev(dsid, REMOVE_BPS);
    await ev(dsid, FE_RESUME);
    const wired = await until(async () => { const s: any = await pn(`globalThis.__obRecoverPanel.semanticDebug().wire.length`); return typeof s === 'number' && s > 0 ? s : null; }, 30000, 500);
    step('wireCount', wired);
    // 等右栏改名，最多 90 秒；同时记下这段时间里还原视图的每次重算（开始、结束、是否提交、出错、改名个数）
    const tResume = Date.now();
    const renamed = await until(async () => { const r: any = await pn(RIGHT_LINES); return Array.isArray(r) && r.some((l: string) => /requestBody/.test(l)) ? Date.now() - tResume : null; }, 90000, 1000);
    step('renamedAfterMs', renamed);
    step('viewLog', await pn(`globalThis.__obRecoverPanel.viewLog().map(function (x) { return { seq: x.seq, ms: x.t1 ? x.t1 - x.t0 : null, sinceResume: x.t0 - ${tResume}, committed: x.committed, error: x.error, renames: x.renames, plan: x.plan }; })`));
    step('runtimeLogWarn', await pn(`[].slice.call(document.querySelectorAll('#runtime-log .rt-log-entry')).map(function (e) { return e.textContent; }).filter(function (t) { return /刷新失败|自动应用|应用耗时/.test(t); }).slice(-12).map(function (t) { return t.slice(0, 160); })`));
    step('afterRequest', await pn(`JSON.stringify(globalThis.__obRecoverPanel.semanticDebug())`, 20000).then((s: any) => { try { return JSON.parse(s); } catch { return s; } }));
    const st: any = await pn(`JSON.stringify(globalThis.__obRecoverPanel.semanticState())`, 20000);
    let sj: any = null; try { sj = JSON.parse(st); } catch { sj = st; }
    step('evidence', sj && sj.evidence ? sj.evidence.map((e: any) => ({ url: e.url, list: e.list.map((x: any) => ({ original: x.original, where: x.where, path: x.path, request: x.request, match: x.match })) })) : sj);
    step('plan', sj && sj.plans ? sj.plans.map((p: any) => ({ url: p.url, plan: p.plan.map((x: any) => ({ original: x.original, status: x.status, name: x.name })) })) : null);
    let right: any = await pn(RIGHT_LINES);
    if (Array.isArray(right) && right.length === 0) {
      // 右栏还没生成（没有解码调用时不会自动应用）：点「还原」，只在面板里计算，不访问页面
      await pn(`(() => { const b = document.getElementById('btn-recover'); if (b && !b.disabled) b.click(); return 1; })()`);
      right = await until(async () => { const r = await pn(RIGHT_LINES); return Array.isArray(r) && r.length ? r : null; }, 60000, 1000);
      out.rightNeededRecoverClick = true;
    }
    step('rightAfterRequest', right);
  } catch (e: any) {
    if (!out.stop) out.stop = { gate: 'error', detail: String(e && e.message ? e.message : e) };
  } finally {
    clearTimeout(watchdog);
    finish();
    try { b?.close(); } catch { /* closed */ }
    kill();
    server?.close();
    console.log('wrote ' + OUT + ' stop=' + JSON.stringify(out.stop));
  }
}
main();
