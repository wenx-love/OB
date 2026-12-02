/**
 * 2026-12-02 用户：「https://material.weiling.cn/h5/willing-third-party-js/v1/qrcode-custom-comp-v1.min.js 测试一下，还原后的结果是否真的还原了」。
 * 只用归档的脚本（test/fixtures/real-ob-sites/weiling-qrcode/run-20261202，见 FETCH.md）；浏览器不联网（只放行 127.0.0.1），第三方代码只在浏览器里运行。
 * A. 用户流程：装了扩展的真实 Chrome + DevTools，本地页加载脚本 → 面板连接、选中脚本 → Sources 里在 init 的第一条语句下普通断点 → 调用 init 命中 →
 *    等自动分析结束 → 点「复制还原」拿到右栏全文；读转换列表，把每个被替换的解码调用与页面自己的解码函数算出的值逐个比较。
 * B. 行为一致：同一个页面地址分别加载原文与右栏的还原代码，用同样的输入（记下每次属性读取的 Proxy、假的 XMLHttpRequest、记下的 console 与定时器）
 *    跑同样的步骤，逐条比较两份记录。
 * 运行：RUN_NO=<编号> npx tsx scripts/p47-weiling-verify.ts
 */
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { createServer } from 'node:http';
import process from 'node:process';
import { parseCode } from '../src/core/parser.js';

const ROOT = process.cwd();
const env = process.env;
const RUN_NO = String(env.RUN_NO || Date.now());
if (!/^[\w-]+$/.test(RUN_NO)) throw new Error('Invalid RUN_NO');
const DIR = ROOT + '/test/fixtures/real-ob-sites/weiling-qrcode';
const SRC_FILE = DIR + '/run-20261202/qrcode-custom-comp-v1.min.js';
const OUT = DIR + '/verify-' + RUN_NO + '.json';
const RESTORED_OUT = DIR + '/run-20261202/restored-' + RUN_NO + '.js';
const CHROME = env.CHROME_PATH || 'C:/Users/Administrator/AppData/Local/Google/Chrome/Application/chrome.exe';
const PORT = 9563;
const PORT_B = 9564;
const HTTP = 8871;
const ORIGIN = 'http://127.0.0.1:' + HTTP;
const TAIL = '/qrcode-custom-comp-v1.min.js';
/** init 的第一条语句（别名 _0x1a4623 已赋值） */
const NEEDLE = '_0x59c453[_0x1a4623(0x1f9)]?';
/** 页面里的解码函数（顶层函数声明，页面加载后可直接调用）：只用来取真值 */
const DECODER = '_0x4ba6';
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
// ── 以下与 scripts/p47-site-live.ts 相同 ──
const FE = 'devtools://devtools/bundled/';
const DM = `var sdk=await import('${FE}core/sdk/sdk.js');var tm=sdk.TargetManager.TargetManager.instance();var dms=tm.models(sdk.DebuggerModel.DebuggerModel);`;
const SHOW = `(async function(){var m=await import('${FE}ui/legacy/legacy.js');var iv=m.InspectorView.InspectorView.instance();var id=iv.tabbedPane.tabIds().find(function(x){return x.indexOf('OB-Recover')>=0});await iv.showPanel(id);return 1})()`;
/** 任一 DebuggerModel（主页面、iframe）暂停时，顶帧的脚本与位置 */
const FE_STATE = `(async function(){${DM}for(var i=0;i<dms.length;i++){var dm=dms[i];if(!dm.isPaused())continue;var d=dm.debuggerPausedDetails();var top=d&&d.callFrames&&d.callFrames[0];if(!top)continue;var loc=top.location();var sc=loc.script();return {paused:true,url:sc?sc.sourceURL:null,line:loc.lineNumber,col:loc.columnNumber,fn:top.functionName}}return null})()`;
const FE_RESUME = `(async function(){${DM}for(var i=0;i<dms.length;i++){if(dms[i].isPaused())await dms[i].resume();}return 1})()`;
const SET_BP_AT = (tail: string, needle: string, shift = 0) => `(async function(tail,needle,shift){var ws=await import('${FE}models/workspace/workspace.js');var readText=async function(x){try{var c=await x.requestContentData();var t=c&&(c.text!==undefined?c.text:c.content);if(typeof t!=='string'){var cc=await x.requestContent();t=cc&&cc.content}return typeof t==='string'?t:null}catch(e){return null}};var u=null,text=null;if(tail){u=ws.Workspace.WorkspaceImpl.instance().uiSourceCodes().find(function(x){return x.url().endsWith(tail)});if(!u)return {error:'no uiSourceCode'};text=await readText(u)}else{var hits=[];for(const x of ws.Workspace.WorkspaceImpl.instance().uiSourceCodes()){if(/^https?:/.test(x.url()))continue;var tx=await readText(x);if(tx&&tx.indexOf(needle)>=0)hits.push({x:x,t:tx})}var vm=hits.filter(function(h){return /^debugger:/.test(h.x.url())});var schemes=hits.map(function(h){return (h.x.url().match(/^[a-z-]+:/)||['(none)'])[0]+h.t.length});if(vm.length)hits=vm;if(hits.length<1)return {error:'dynamic sources with needle: 0'};if(hits.length>1){var bpm0=await import('${FE}models/breakpoints/breakpoints.js');var extra=[];for(var k=1;k<hits.length;k++){var t2=hits[k].t;var c2=t2.indexOf(needle)+shift;var b2=t2.slice(0,c2);var l2=b2.split(String.fromCharCode(10)).length-1;var lc2=c2-(b2.lastIndexOf(String.fromCharCode(10))+1);await bpm0.BreakpointManager.BreakpointManager.instance().setBreakpoint(hits[k].x,l2,lc2,'',true,false,(bpm0.BreakpointManager.BreakpointOrigin||{}).USER_ACTION);extra.push(l2+':'+lc2)}}u=hits[0].x;text=hits[0].t}if(typeof text!=='string')return {error:'no content'};var col=text.indexOf(needle);if(col<0)return {error:'needle not found',len:text.length};col+=shift;var before=text.slice(0,col);var line=before.split(String.fromCharCode(10)).length-1;var lc=col-(before.lastIndexOf(String.fromCharCode(10))+1);var bpm=await import('${FE}models/breakpoints/breakpoints.js');await bpm.BreakpointManager.BreakpointManager.instance().setBreakpoint(u,line,lc,'',true,false,(bpm.BreakpointManager.BreakpointOrigin||{}).USER_ACTION);return {ok:true,url:u.url(),line:line,col:lc,offset:col,len:text.length,schemes:typeof schemes!=='undefined'?schemes:null,extra:typeof extra!=='undefined'?extra:null}})(${JSON.stringify(tail)},${JSON.stringify(needle)},${shift})`;
function connect(wsUrl: string): Promise<any> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl); let id = 0; const pending = new Map<number, any>(); const handlers: ((m: any) => void)[] = [];
    ws.onmessage = (ev: any) => { const m = JSON.parse(String(ev.data)); if (!m.id) { handlers.forEach((h) => h(m)); return; } const p = pending.get(m.id); if (p) { pending.delete(m.id); m.error ? p.reject(new Error(m.error.message)) : p.resolve(m.result); } };
    ws.onerror = () => reject(new Error('ws error'));
    ws.onopen = () => resolve({ on(h: (m: any) => void) { handlers.push(h); }, send(method: string, params: any = {}, sessionId?: string) { return new Promise((res, rej) => { const i = ++id; const timer = setTimeout(() => { if (pending.has(i)) { pending.delete(i); rej(new Error('CDP timeout: ' + method)); } }, 60000); pending.set(i, { resolve: (v: any) => { clearTimeout(timer); res(v); }, reject: (e: any) => { clearTimeout(timer); rej(e); } }); const msg: any = { id: i, method, params }; if (sessionId) msg.sessionId = sessionId; ws.send(JSON.stringify(msg)); }); }, close() { ws.close(); } });
  });
}

const ORIGINAL = readFileSync(SRC_FILE, 'utf8');
let restored = '';
let variant: 'orig' | 'rest' | 'control' = 'orig';
/** 反向对照：还原代码里改掉一个解码出的字符串，比较必须发现不同（证明这个比较能抓到错误的还原） */
let control = '';

// ── B 的页面：记录器（在目标脚本之前加载）与驱动（之后加载）──
const STUB = String.raw`(function () {
  var T = window.__trace = [];
  var st = window.__st = window.setTimeout;
  function rec() { T.push([].slice.call(arguments)); }
  window.__rec = rec;
  function str(v) { try { return typeof v === 'string' ? v : v instanceof Event ? 'Event:' + v.type : JSON.stringify(v); } catch (e) { return String(v); } }
  var q = new URLSearchParams(location.search);
  var mode = q.get('mode') || 'truthy';
  window.__mode = mode;
  window.__magic = q.get('m');
  ['log', 'warn', 'error', 'info'].forEach(function (k) { console[k] = function () { rec('console.' + k, [].map.call(arguments, str)); }; });
  var ivs = window.__ivs = [];
  window.setInterval = function (fn, ms) { rec('setInterval', ms); ivs.push(fn); return 1000 + ivs.length; };
  window.clearInterval = function (id) { rec('clearInterval', str(id)); };
  window.setTimeout = function (fn, ms) { rec('setTimeout', ms === undefined ? 'undefined' : ms); return st(fn, ms); };
  var n = 0;
  function FakeXHR() { this.__id = ++n; this.readyState = 0; rec('xhr.new', this.__id); }
  FakeXHR.prototype.open = function (m, u) { rec('xhr.open', this.__id, m, u); this.readyState = 1; };
  FakeXHR.prototype.setRequestHeader = function (k, v) { rec('xhr.header', this.__id, k, v); };
  FakeXHR.prototype.getResponseHeader = function (k) { rec('xhr.getResponseHeader', this.__id, k); return mode === 'falsy' ? 'application/json' : 'application/x-www-form-urlencoded'; };
  FakeXHR.prototype.send = function (body) {
    var x = this;
    rec('xhr.send', x.__id, body === undefined ? 'undefined' : body, 'withCredentials=' + x.withCredentials, 'timeout=' + x.timeout);
    st(function () {
      x.readyState = 4; x.status = 200;
      x.responseText = x.response = JSON.stringify({ event_id: 'E' + x.__id, code: mode === 'magic' ? -1 : 200, data: { u: 'q' + x.__id } });
      rec('xhr.respond', x.__id, typeof x.onreadystatechange, typeof x.onload, typeof x.onerror);
      if (typeof x.onreadystatechange === 'function') x.onreadystatechange();
      if (typeof x.onload === 'function') x.onload({ type: 'load' });
    }, 5);
  };
  window.XMLHttpRequest = FakeXHR;
  // 选项、参数对象：每次读属性都记下属性名；值按模式给（truthy：'v_' + 名字；falsy：空串；magic：页面原文里比较用的那个字符串）
  window.__opts = function (label) {
    return new Proxy({}, {
      get: function (t, k) { if (typeof k !== 'string') return undefined; rec('get', label, k); return mode === 'falsy' ? '' : mode === 'magic' ? window.__magic : 'v_' + k; },
      has: function (t, k) { rec('has', label, String(k)); return true; },
      ownKeys: function () { rec('ownKeys', label); return []; },
    });
  };
})();`;
const DRIVE = String.raw`(async function () {
  var rec = window.__rec, st = window.__st;
  var wait = function (ms) { return new Promise(function (r) { st(r, ms); }); };
  var api = window.wlQrcodeCustomComp;
  rec('api', typeof api, api ? Object.keys(api).join(',') : '', api && api.init ? api.init.length : -1, api && api.getQrCodeUrl ? api.getQrCodeUrl.length : -1);
  try { api.init(window.__opts('initOptions')); } catch (e) { rec('throw.init', String(e)); }
  rec('after.init', String(window.weilingURL), String(window.weilingFlag), typeof window.onpopstate);
  await wait(50);
  for (var r = 0; r < 2; r++) for (var i = 0; i < window.__ivs.length; i++) { try { window.__ivs[i](); } catch (e) { rec('throw.interval', String(e)); } }
  await wait(50);
  try { api.getQrCodeUrl(window.__opts('qrParams'), function (res) { rec('qr.callback', JSON.stringify(res)); }); } catch (e) { rec('throw.qr', String(e)); }
  await wait(400);
  try { history.pushState({ p: 2 }, '', location.pathname + location.search + '#p2'); } catch (e) { rec('throw.push', String(e)); }
  await wait(50);
  try { if (typeof window.onpopstate === 'function') window.onpopstate({ type: 'popstate' }); } catch (e) { rec('throw.pop', String(e)); }
  await wait(50);
  rec('end', String(window.weilingURL), String(window.weilingFlag), location.hash);
  window.__done = true;
})();`;

function startServer(): ReturnType<typeof createServer> {
  const server = createServer((req, res) => {
    const u = new URL(req.url || '/', ORIGIN);
    const send = (type: string, body: string) => { res.writeHead(200, { 'content-type': type + '; charset=utf-8', 'cache-control': 'no-store' }); res.end(body); };
    if (u.pathname === '/index.html') return send('text/html', '<!doctype html><meta charset="utf-8"><title>wl verify</title><script>window.XMLHttpRequest=function(){return{open:function(){},send:function(){},setRequestHeader:function(){}}};</script><script src="' + TAIL + '"></script>');
    if (u.pathname === TAIL) return send('application/javascript', ORIGINAL);
    if (u.pathname === '/eq.html') return send('text/html', '<!doctype html><meta charset="utf-8"><title>eq</title><script src="/stub.js"></script><script src="/target.js"></script><script src="/drive.js"></script>');
    if (u.pathname === '/stub.js') return send('application/javascript', STUB);
    if (u.pathname === '/drive.js') return send('application/javascript', DRIVE);
    if (u.pathname === '/target.js') return send('application/javascript', variant === 'orig' ? ORIGINAL : variant === 'control' ? control : restored);
    res.writeHead(404); res.end();
  });
  server.listen(HTTP, '127.0.0.1');
  return server;
}

async function launch(port: number, headless: boolean): Promise<{ b: any; kill: () => void }> {
  const args = ['--remote-debugging-port=' + port, '--user-data-dir=' + mkdtempSync((env.TEMP || ROOT) + '/ob-wl-'), '--no-first-run', '--no-default-browser-check', '--window-size=1400,900',
    '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', '--disable-background-timer-throttling', '--disable-features=CalculateNativeWinOcclusion',
    '--enable-unsafe-extension-debugging', '--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1', ...(headless ? ['--headless=new'] : []), 'about:blank'];
  const child = spawn(CHROME, args, { stdio: 'ignore', windowsHide: true });
  const kill = () => { try { execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' }); } catch { /* gone */ } };
  let ver: any = null;
  for (let i = 0; i < 80 && !ver; i++) { try { ver = await (await fetch('http://127.0.0.1:' + port + '/json/version')).json(); } catch { await sleep(300); } }
  return { b: await connect(ver.webSocketDebuggerUrl), kill };
}

/** 右栏替换结果（JS 字面量的写法）→ 值；不是字符串、数字、布尔、undefined、null 字面量的返回 { notLiteral } */
function literalValue(code: string): unknown {
  const t = code.trim();
  if (/^"(?:[^"\\]|\\.)*"$/.test(t)) return JSON.parse(t);
  if (/^'(?:[^'\\]|\\.)*'$/.test(t)) return JSON.parse('"' + t.slice(1, -1).replace(/\\'/g, "'").replace(/"/g, '\\"') + '"');
  if (/^-?\d+(\.\d+)?$/.test(t)) return Number(t);
  if (t === 'true' || t === 'false') return t === 'true';
  if (t === 'undefined') return undefined;
  if (t === 'null') return null;
  return { notLiteral: t };
}

async function main(): Promise<void> {
  if (existsSync(OUT)) { console.log('REFUSED: output exists'); process.exit(2); }
  const out: any = { runNo: RUN_NO, at: new Date().toISOString(), source: { file: 'run-20261202/qrcode-custom-comp-v1.min.js', bytes: ORIGINAL.length }, steps: {}, checks: [] };
  const save = () => writeFileSync(OUT, JSON.stringify(out, null, 2));
  const check = (name: string, pass: boolean, actual: any) => { out.checks.push({ name, pass, actual }); console.log((pass ? 'PASS ' : 'FAIL ') + name + ' ' + JSON.stringify(actual).slice(0, 500)); save(); };
  const server = startServer();
  let A: { b: any; kill: () => void } | null = null;
  let B: { b: any; kill: () => void } | null = null;
  try {
    // ════════ A. 用户流程 ════════
    A = await launch(PORT, false);
    const b = A.b;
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
    const ev = async (sid: string, expression: string) => { const r: any = await b.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true, userGesture: true }, sid); return r.exceptionDetails ? { error: r.exceptionDetails.text + ' ' + JSON.stringify(r.exceptionDetails.exception?.description ?? '').slice(0, 200) } : r.result.value; };
    const until = async (fn: () => Promise<any>, ms: number, stepMs = 400) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { let v: any = null; try { v = await fn(); } catch { v = null; } if (v) return v; await sleep(stepMs); } return null; };
    await ev(dsid, SHOW);
    await sleep(2500);
    const pt = ((await b.send('Target.getTargets')) as any).targetInfos.find((x: any) => String(x.url).indexOf(extId + '/panel.html') >= 0);
    const psid: string = ((await b.send('Target.attachToTarget', { targetId: pt.targetId, flatten: true })) as any).sessionId;
    const pn = (e: string) => ev(psid, e);
    await pn(`document.getElementById('btn-rt-connect').click();1`);
    const conn = await until(async () => { const t = await pn(`document.getElementById('rt-debugger-status').textContent`); return typeof t === 'string' && t !== '未连接' && !/连接中/.test(t) ? t : null; }, 20000);
    check('面板连接调试器', !!conn, conn);
    await b.send('Page.navigate', { url: ORIGIN + '/index.html' }, pageSid);
    const listed = await until(async () => pn(`(() => { const li = Array.from(document.querySelectorAll('#script-list li')).find(li => (li.title || '').endsWith(${JSON.stringify(TAIL)})); return li ? li.title : null; })()`), 60000, 600);
    check('面板列出目标脚本', !!listed, listed);
    if (!listed) return;
    await pn(`(() => { const li = Array.from(document.querySelectorAll('#script-list li')).find(li => (li.title || '').endsWith(${JSON.stringify(TAIL)})); li.click(); return 1; })()`);
    const analyzed = await until(async () => { const r = await pn(`JSON.stringify(globalThis.__obRecoverPanel.resolveSelected())`); return typeof r === 'string' && /"kind":"ok"/.test(r) ? r : null; }, 90000, 800);
    check('选中脚本的静态分析完成', !!analyzed, analyzed ?? await pn(`JSON.stringify(globalThis.__obRecoverPanel.resolveSelected())`));
    const bp: any = await until(async () => { const r: any = await ev(dsid, SET_BP_AT(TAIL, NEEDLE, 0)); return r && r.ok ? r : null; }, 20000, 1000);
    check('在 Sources 里下断点（init 的第一条语句）', !!bp, bp);
    if (!bp) return;
    await ev(pageSid, `setTimeout(function(){ wlQrcodeCustomComp.init({ istest: 1, wl_id: 'x', wl_abbrev_name: 'n' }); }, 0); 1`);
    const hit = await until(async () => { const s: any = await ev(dsid, FE_STATE); return s && s.paused && String(s.url || '').endsWith(TAIL) ? s : null; }, 30000, 500);
    check('调用 init 时命中断点', !!hit, hit);
    if (!hit) return;
    await ev(dsid, SHOW);
    let lastText = '';
    let lastChange = Date.now();
    const done = await until(async () => {
      const t = await pn(`document.getElementById('man-result').textContent`);
      if (typeof t !== 'string') return null;
      if (t !== lastText) { lastText = t; lastChange = Date.now(); return null; }
      return /沙箱预解码|自动应用到右栏/.test(t) && !/^断点命中，正在/.test(t) && Date.now() - lastChange >= 6000 ? t : null;
    }, 180000, 1000);
    const result: string = done ?? (await pn(`document.getElementById('man-result').textContent`)) ?? '';
    out.steps.info = await pn(`document.getElementById('man-info').textContent`);
    out.steps.result = result.split('\n').filter((l: string) => l.trim()).slice(0, 80);
    check('自动分析结束', !!done, String(out.steps.info).slice(0, 300));
    const applied = /替换数量: (\d+) \/ (\d+)/.exec(result);
    const rejectedN = /拒绝数量: (\d+)/.exec(result);
    out.steps.applied = applied ? { replaced: Number(applied[1]), of: Number(applied[2]), rejected: rejectedN ? Number(rejectedN[1]) : null } : null;
    console.log('APPLIED ' + JSON.stringify(out.steps.applied));
    console.log('RESULT\n' + out.steps.result.filter((l: string) => !/^[✅]/.test(l)).slice(0, 30).join('\n'));
    await sleep(2000);
    // 用户的做法：点「复制还原」（剪贴板换成记录，拿到的就是用户会粘贴出来的全文）
    restored = await pn(`(async () => { let got = null; navigator.clipboard.writeText = async (t) => { got = t; }; document.getElementById('btn-copy-recovered').click(); for (let i = 0; i < 50 && got === null; i++) await new Promise((r) => setTimeout(r, 100)); return got; })()`) as any;
    check('点「复制还原」拿到右栏全文', typeof restored === 'string' && restored.length > 0, typeof restored === 'string' ? restored.length + ' 字' : restored);
    if (typeof restored !== 'string' || !restored) return;
    writeFileSync(RESTORED_OUT, restored);
    const transforms: any[] = await pn(`globalThis.__obRecoverPanel.transforms()`) as any;
    out.steps.transformKinds = transforms.reduce((m: any, t: any) => { const k = (t.kind || '(无)') + '/' + (t.rule || ''); m[k] = (m[k] || 0) + 1; return m; }, {});
    await ev(dsid, FE_RESUME);
    await sleep(1000);

    // 被替换的解码调用：页面自己的解码函数算出的值（别名都是「var 别名 = 解码函数」，参数相同则值相同）
    const CALL = /^([A-Za-z_$][\w$]*)\(\s*(0x[0-9a-fA-F]+|\d+)\s*\)$/;
    const decoderTs = transforms.filter((t) => CALL.test(t.original.trim()));
    const args = [...new Set(decoderTs.map((t) => Number(CALL.exec(t.original.trim())![2])))];
    const truth: Record<string, any> = await ev(pageSid, `(() => { const o = {}; for (const a of ${JSON.stringify(args)}) { try { o[a] = { v: ${DECODER}(a) }; } catch (e) { o[a] = { err: String(e) }; } } return o; })()`) as any;
    const mism: any[] = [];
    for (const t of decoderTs) {
      const a = Number(CALL.exec(t.original.trim())![2]);
      const want = truth[a];
      const got = literalValue(t.replaced);
      if (!want || 'err' in want || got !== want.v) mism.push({ at: 'L' + t.line + ':' + t.column, original: t.original, replaced: t.replaced, pageValue: want });
    }
    out.steps.values = { decoderCallsReplaced: decoderTs.length, distinctArgs: args.length, mismatches: mism };
    check('右栏每个替换掉的解码调用都等于页面自己算出的值', decoderTs.length > 0 && mism.length === 0, { replaced: decoderTs.length, distinctArgs: args.length, mismatches: mism.slice(0, 10) });

    // 原文里一共有多少解码调用；还原代码里还剩多少、剩在哪里
    const SHAPED = /(?<![\w$.])(_0x[0-9a-f]+)\(\s*(0x[0-9a-fA-F]+|\d+)\s*\)/g;
    const inOrig = [...ORIGINAL.matchAll(SHAPED)];
    const left = [...restored.matchAll(SHAPED)].map((m) => {
      const lineNo = restored.slice(0, m.index).split('\n').length;
      return { line: lineNo, text: restored.split('\n')[lineNo - 1].trim().slice(0, 120) };
    });
    out.steps.coverage = { decoderCallsInOriginal: inOrig.length, remainingInRestored: left.length, remaining: left.slice(0, 30) };
    console.log('COVERAGE ' + JSON.stringify(out.steps.coverage).slice(0, 1500));
    let parses = true;
    try { parseCode(restored); } catch (e: any) { parses = false; out.steps.parseError = String(e?.message ?? e); }
    check('还原代码是合法的 JavaScript', parses, parses ? 'ok' : out.steps.parseError);
    A.kill(); A = null;

    // ════════ B. 行为一致 ════════
    B = await launch(PORT_B, true);
    const bb = B.b;
    const tgt: any = await bb.send('Target.createTarget', { url: 'about:blank' });
    const sid: string = ((await bb.send('Target.attachToTarget', { targetId: tgt.targetId, flatten: true })) as any).sessionId;
    await bb.send('Page.enable', {}, sid);
    await bb.send('Runtime.enable', {}, sid);
    const errs: string[] = [];
    bb.on((m: any) => { if (m.sessionId === sid && m.method === 'Runtime.exceptionThrown') errs.push(String(m.params?.exceptionDetails?.exception?.description ?? m.params?.exceptionDetails?.text ?? '').slice(0, 300)); });
    const evB = async (expression: string) => { const r: any = await bb.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, sid); return r.exceptionDetails ? { error: r.exceptionDetails.text } : r.result.value; };
    // magic：原文里与选项比较的那个字符串（按页面自己的解码函数取，不用插件的结果）
    variant = 'orig';
    await bb.send('Page.navigate', { url: ORIGIN + '/eq.html?mode=probe' }, sid);
    await sleep(1500);
    const magic = await evB(`${DECODER}(0x1fb)`);
    out.steps.magic = typeof magic === 'string' ? '（' + magic.length + ' 个字符的字符串）' : magic;
    const runOnce = async (v: 'orig' | 'rest' | 'control', mode: string) => {
      variant = v;
      errs.length = 0;
      await bb.send('Page.navigate', { url: ORIGIN + '/eq.html?mode=' + mode + '&m=' + encodeURIComponent(String(magic)) }, sid);
      await sleep(300);
      const ok = await (async () => { for (let i = 0; i < 50; i++) { if (await evB('window.__done === true') === true) return true; await sleep(100); } return false; })();
      const trace = await evB('JSON.stringify(window.__trace)');
      const loaded = await evB(`(performance.getEntriesByType('resource').find((e) => e.name.endsWith('/target.js')) || {}).decodedBodySize`);
      return { ok, trace: typeof trace === 'string' ? JSON.parse(trace) : trace, errors: [...errs], loaded };
    };
    out.steps.behaviour = {};
    for (const mode of ['truthy', 'falsy', 'magic']) {
      const o = await runOnce('orig', mode);
      const r = await runOnce('rest', mode);
      const same = JSON.stringify(o.trace) === JSON.stringify(r.trace) && JSON.stringify(o.errors) === JSON.stringify(r.errors);
      let firstDiff: any = null;
      if (!same && Array.isArray(o.trace) && Array.isArray(r.trace)) {
        for (let i = 0; i < Math.max(o.trace.length, r.trace.length); i++) if (JSON.stringify(o.trace[i]) !== JSON.stringify(r.trace[i])) { firstDiff = { index: i, original: o.trace[i], restored: r.trace[i] }; break; }
      }
      const kinds = Array.isArray(o.trace) ? o.trace.reduce((m: any, e: any) => { m[e[0]] = (m[e[0]] || 0) + 1; return m; }, {}) : null;
      out.steps.behaviour[mode] = { loadedBytes: { original: o.loaded, restored: r.loaded }, originalFinished: o.ok, restoredFinished: r.ok, events: Array.isArray(o.trace) ? o.trace.length : null, kinds, originalErrors: o.errors, restoredErrors: r.errors, firstDiff };
      if (mode === 'truthy') out.steps.sampleTrace = o.trace;
      check('行为对照（' + mode + '）加载的确实是两份不同的代码', o.loaded === Buffer.byteLength(ORIGINAL) && r.loaded === Buffer.byteLength(restored), { original: o.loaded, restored: r.loaded, expect: [Buffer.byteLength(ORIGINAL), Buffer.byteLength(restored)] });
      check('行为一致（' + mode + '）：原文与还原代码的记录逐条相同', o.ok && r.ok && same, { events: out.steps.behaviour[mode].events, kinds, firstDiff, originalErrors: o.errors, restoredErrors: r.errors });
    }
    // 反向对照：把还原代码里的 "/marketing_track/track?corp_id=" 改一个字符，同样的比较必须报告不同
    const needle = '"/marketing_track/track?corp_id="';
    if (restored.includes(needle)) {
      control = restored.replace(needle, '"/marketing_track/trackX?corp_id="');
      const o = await runOnce('orig', 'truthy');
      const c = await runOnce('control', 'truthy');
      const same = JSON.stringify(o.trace) === JSON.stringify(c.trace);
      let firstDiff: any = null;
      for (let i = 0; i < Math.max(o.trace.length, c.trace.length); i++) if (JSON.stringify(o.trace[i]) !== JSON.stringify(c.trace[i])) { firstDiff = { index: i, original: o.trace[i], changed: c.trace[i] }; break; }
      check('反向对照：还原代码改错一个字符串时，比较能发现不同', !same && !!firstDiff, firstDiff);
    } else check('反向对照：还原代码里找到要改的字符串', false, needle);
  } catch (e: any) {
    out.fatal = String(e && e.stack ? e.stack : e);
    console.log('FATAL ' + out.fatal);
  } finally {
    save();
    A?.kill();
    B?.kill();
    server.close();
    const failed = out.checks.filter((c: any) => !c.pass).length + (out.fatal ? 1 : 0);
    console.log('wrote ' + OUT + ' checks ' + out.checks.length + ' failed ' + failed);
  }
}

main().then(() => process.exit(0), (e) => { console.error(e); process.exit(1); });
