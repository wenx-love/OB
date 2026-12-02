/**
 * 2026-12-02 用户：「继续做真实网站测试」（3conline plugin-locate）。通用的本地复现：只用归档的脚本（真实站点取一次、存在 test/fixtures/real-ob-sites/<SITE>/），
 * 浏览器不联网（只放行 127.0.0.1），第三方代码只在浏览器里运行。用户流程：装了扩展的真实 Chrome + DevTools，本地页加载脚本 →
 * 面板连接、选中脚本 → Sources 里在 NEEDLE 处下普通断点 → RELOAD=1 时刷新页面（加载时就执行的代码），否则在页面里执行 TRIGGER →
 * 命中后等自动分析结束 → 点「复制还原」拿到右栏全文；把转换列表里每个被替换的解码调用与页面自己的解码函数（DECODER，页面加载后可直接调用）
 * 算出的值逐个比较；数一数右栏还剩多少解码调用。
 * SERVE_PATH：页面里加载脚本用的路径（默认是文件名），可以与真实网站相同。
 * DECODER 可以不给（解码函数在闭包里、全局读不到）：只看替换数、拒绝数、剩余调用与能否解析。
 * 运行：SITE=3conline-locate FILE=run-20261202/plugin-locate.js NEEDLE='…' [NEEDLE_SHIFT=0] [RELOAD=1 | TRIGGER='…'] DECODER=a0_0x2b09 RUN_NO=<编号> npx tsx scripts/p47-local-verify.ts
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
const SITE = String(env.SITE || '');
const FILE = String(env.FILE || '');
if (!/^[\w.-]+$/.test(SITE) || !FILE || FILE.includes('..')) throw new Error('SITE / FILE');
const DIR = ROOT + '/test/fixtures/real-ob-sites/' + SITE;
const SRC_FILE = DIR + '/' + FILE;
const OUT = DIR + '/local-verify-' + RUN_NO + '.json';
const RESTORED_OUT = DIR + '/restored-' + RUN_NO + '.js';
const CHROME = env.CHROME_PATH || 'C:/Users/Administrator/AppData/Local/Google/Chrome/Application/chrome.exe';
const PORT = 9565;
const HTTP = 8872;
const ORIGIN = 'http://127.0.0.1:' + HTTP;
/** 页面里加载脚本的路径（默认是文件名）：可以和真实网站的路径一样（例如带逗号的合并脚本地址） */
const TAIL = String(env.SERVE_PATH || '/' + FILE.split('/').pop());
if (!TAIL.startsWith('/')) throw new Error('SERVE_PATH 要以 / 开头');
const NEEDLE = String(env.NEEDLE || '');
const NEEDLE_SHIFT = Number(env.NEEDLE_SHIFT || 0);
const RELOAD = env.RELOAD === '1';
const TRIGGER = String(env.TRIGGER || '');
/** 2026-12-02 不下断点也能解码：NO_BREAKPOINT=1 时不下断点、不触发，只选中脚本，等面板自己解码（解码函数在脚本顶层时） */
const NO_BREAKPOINT = env.NO_BREAKPOINT === '1';
const DECODER = String(env.DECODER || '');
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

/** 右栏替换结果（JS 字面量的写法）→ 值 */
function literalValue(code: string): unknown {
  const t = code.trim();
  if (/^"(?:[^"\\]|\\.)*"$/.test(t)) return JSON.parse(t);
  if (/^'(?:[^'\\]|\\.)*'$/.test(t)) return JSON.parse('"' + t.slice(1, -1).replace(/\\'/g, "'").replace(/(^|[^\\])"/g, '$1\\"') + '"');
  if (/^-?\d+(\.\d+)?$/.test(t)) return Number(t);
  if (t === 'true' || t === 'false') return t === 'true';
  if (t === 'undefined') return undefined;
  if (t === 'null') return null;
  return { notLiteral: t };
}
/** 原文里的字符串字面量（含 \x 转义）→ 值 */
function strLit(code: string): string | null {
  const t = code.trim();
  if (!/^(['"])(?:[^\\]|\\.)*\1$/.test(t)) return null;
  return t.slice(1, -1).replace(/\\x([0-9a-fA-F]{2})|\\u([0-9a-fA-F]{4})|\\(.)/g, (_m, h, u, c) => h ? String.fromCharCode(parseInt(h, 16)) : u ? String.fromCharCode(parseInt(u, 16)) : ({ n: '\n', r: '\r', t: '\t', b: '\b', f: '\f', v: '\v', '0': '\0' } as any)[c] ?? c);
}

async function main(): Promise<void> {
  if (!NO_BREAKPOINT && (!NEEDLE || (!RELOAD && !TRIGGER))) { console.log('REFUSED: 需要 NO_BREAKPOINT=1，或 NEEDLE + RELOAD=1 / TRIGGER'); process.exit(2); }
  if (existsSync(OUT)) { console.log('REFUSED: output exists'); process.exit(2); }
  const out: any = { runNo: RUN_NO, at: new Date().toISOString(), site: SITE, file: FILE, bytes: ORIGINAL.length, steps: {}, checks: [] };
  const save = () => writeFileSync(OUT, JSON.stringify(out, null, 2));
  const check = (name: string, pass: boolean, actual: any) => { out.checks.push({ name, pass, actual }); console.log((pass ? 'PASS ' : 'FAIL ') + name + ' ' + JSON.stringify(actual).slice(0, 500)); save(); };
  const server = createServer((req, res) => {
    const u = new URL(req.url || '/', ORIGIN);
    const send = (type: string, body: string) => { res.writeHead(200, { 'content-type': type + '; charset=utf-8', 'cache-control': 'no-store' }); res.end(body); };
    if (u.pathname === '/index.html') return send('text/html', '<!doctype html><meta charset="utf-8"><title>local verify</title><script src="' + TAIL + '"></script>');
    if (u.pathname === TAIL) return send('application/javascript', ORIGINAL);
    res.writeHead(404); res.end();
  });
  server.listen(HTTP, '127.0.0.1');
  const child = spawn(CHROME, ['--remote-debugging-port=' + PORT, '--user-data-dir=' + mkdtempSync((env.TEMP || ROOT) + '/ob-lv-'), '--no-first-run', '--no-default-browser-check', '--window-size=1400,900',
    '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', '--disable-background-timer-throttling', '--disable-features=CalculateNativeWinOcclusion',
    '--enable-unsafe-extension-debugging', '--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1', 'about:blank'], { stdio: 'ignore', windowsHide: true });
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
    const pageErrors: string[] = [];
    b.on((m: any) => { if (m.sessionId === pageSid && m.method === 'Runtime.exceptionThrown') pageErrors.push(String(m.params?.exceptionDetails?.exception?.description ?? m.params?.exceptionDetails?.text ?? '').slice(0, 300)); });
    await b.send('Runtime.enable', {}, pageSid);
    out.steps.pageErrors = pageErrors;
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
    const pick = `(() => { const li = Array.from(document.querySelectorAll('#script-list li')).find(li => (li.title || '').endsWith(${JSON.stringify(TAIL)})); if (!li) return null; li.click(); return li.title; })()`;
    const listed = await until(async () => pn(pick), 60000, 600);
    check('面板列出目标脚本', !!listed, listed);
    if (!listed) {
      out.steps.rtLogTail = await pn(`Array.from(document.querySelectorAll('.rt-log-entry')).slice(-30).map(e => e.textContent)`);
      out.steps.listed = await pn(`Array.from(document.querySelectorAll('#script-list li')).map(li => li.title)`);
      out.steps.feState = await ev(dsid, FE_STATE);
      out.steps.pageErrors = pageErrors.slice(0, 10);
      console.log('DIAG ' + JSON.stringify({ listed: out.steps.listed, fe: out.steps.feState, errors: out.steps.pageErrors, log: out.steps.rtLogTail }).slice(0, 3000));
      return;
    }
    const analyzed = await until(async () => { const r = await pn(`JSON.stringify(globalThis.__obRecoverPanel.resolveSelected())`); return typeof r === 'string' && /"kind":"ok"/.test(r) ? r : null; }, 120000, 800);
    check('选中脚本的静态分析完成', !!analyzed, analyzed ?? await pn(`JSON.stringify(globalThis.__obRecoverPanel.resolveSelected())`));
    if (!NO_BREAKPOINT) {
      const bp: any = await until(async () => { const r: any = await ev(dsid, SET_BP_AT(TAIL, NEEDLE, NEEDLE_SHIFT)); return r && r.ok ? r : null; }, 20000, 1000);
      check('在 Sources 里下断点', !!bp, bp);
      if (!bp) return;
      if (RELOAD) await b.send('Page.reload', { ignoreCache: true }, pageSid);
      else await ev(pageSid, 'setTimeout(function(){' + TRIGGER + '}, 0); 1');
      const hit = await until(async () => { const s: any = await ev(dsid, FE_STATE); return s && s.paused && String(s.url || '').endsWith(TAIL) ? s : null; }, 60000, 500);
      check('命中断点', !!hit, hit);
      if (!hit) return;
      if (RELOAD) await until(async () => pn(pick), 30000, 600);
    } else {
      // 整个过程中页面不能停下
      const st: any = await ev(dsid, FE_STATE);
      check('没有下断点，页面没有暂停', !(st && st.paused), st);
    }
    await ev(dsid, SHOW);
    let lastText = '';
    let lastChange = Date.now();
    const done = await until(async () => {
      const t = await pn(`document.getElementById('man-result').textContent`);
      if (typeof t !== 'string') return null;
      if (t !== lastText) { lastText = t; lastChange = Date.now(); return null; }
      return (NO_BREAKPOINT ? /^没有断点：/.test(t) && /自动应用到右栏|沙箱预解码/.test(t) && !/正在页面里只读核对/.test(t) : /沙箱预解码|自动应用到右栏/.test(t) && !/^断点命中，正在/.test(t)) && Date.now() - lastChange >= 8000 ? t : null;
    }, 240000, 1000);
    const result: string = done ?? (await pn(`document.getElementById('man-result').textContent`)) ?? '';
    out.steps.info = await pn(`document.getElementById('man-info').textContent`);
    out.steps.result = result.split('\n').filter((l: string) => l.trim()).slice(0, 80);
    out.steps.rtLogTail = await pn(`Array.from(document.querySelectorAll('.rt-log-entry')).slice(-30).map(e => e.textContent)`);
    check('自动分析结束', !!done, String(out.steps.info).slice(0, 300));
    console.log('INFO ' + String(out.steps.info).slice(0, 500));
    console.log('RESULT\n' + out.steps.result.filter((l: string) => !/^\s*\d+:\d+: /.test(l)).slice(0, 40).join('\n'));
    const applied = /替换数量: (\d+) \/ (\d+)/.exec(result);
    const rejectedN = /拒绝数量: (\d+)/.exec(result);
    out.steps.applied = applied ? { replaced: Number(applied[1]), of: Number(applied[2]), rejected: rejectedN ? Number(rejectedN[1]) : null } : null;
    await sleep(2000);
    const restored = await pn(`(async () => { let got = null; navigator.clipboard.writeText = async (t) => { got = t; }; document.getElementById('btn-copy-recovered').click(); for (let i = 0; i < 50 && got === null; i++) await new Promise((r) => setTimeout(r, 100)); return got; })()`) as any;
    check('点「复制还原」拿到右栏全文', typeof restored === 'string' && restored.length > 0, typeof restored === 'string' ? restored.length + ' 字' : restored);
    if (typeof restored !== 'string' || !restored) return;
    writeFileSync(RESTORED_OUT, restored);
    const transforms: any[] = await pn(`globalThis.__obRecoverPanel.transforms()`) as any;
    out.steps.transformKinds = transforms.reduce((m: any, t: any) => { const k = (t.kind || '(无)') + '/' + (t.rule || ''); m[k] = (m[k] || 0) + 1; return m; }, {});
    // 取页面真值前去掉断点再继续（断点在解码函数里时，继续执行会马上又停下）
    await ev(dsid, `(async function(){var r={removed:0};try{var bpm=await import('${FE}models/breakpoints/breakpoints.js');var m=bpm.BreakpointManager.BreakpointManager.instance();var list=typeof m.allBreakpointLocations==='function'?m.allBreakpointLocations().map(function(x){return x.breakpoint}):[];var seen=new Set();for(const b of list){if(seen.has(b))continue;seen.add(b);await b.remove(false);r.removed++}}catch(e){r.removeError=String(e)}try{var c=await import('${FE}core/common/common.js');c.Settings.Settings.instance().moduleSetting('breakpoints-active').set(false);r.inactive=true}catch(e){r.settingError=String(e)}${DM}for(var i=0;i<dms.length;i++){try{dms[i].setBreakpointsActive(false)}catch(e){}}return r})()`).then((r: any) => { out.steps.bpRemoval = r; console.log('BP REMOVAL ' + JSON.stringify(r)); });
    for (let i = 0; i < 20; i++) { await ev(dsid, FE_RESUME); await sleep(300); const st: any = await ev(dsid, FE_STATE); if (!st || !st.paused) break; if (i === 19) console.log('STILL PAUSED ' + JSON.stringify(st)); }
    await sleep(1500);
    // 被替换的解码调用：页面自己的解码函数算出的值（别名都是「var 别名 = 解码函数」，参数相同则值相同）
    const CALL = /^([A-Za-z_$][\w$]*)\(\s*(0x[0-9a-fA-F]+|\d+)\s*(?:,\s*('(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"))?\s*\)$/;
    const calls = transforms.filter((t) => t.kind === 'runtime' && CALL.test(String(t.original).trim())).map((t) => {
      const m = CALL.exec(String(t.original).trim())!;
      return { t, idx: Number(m[2]), key: m[3] !== undefined ? strLit(m[3]) : null };
    });
    const argsList = calls.map((c) => [c.idx, c.key]);
    // 解码函数在闭包里（全局读不到）时不给 DECODER：只看替换数、拒绝数、剩余调用与能否解析
    if (!DECODER) { out.steps.values = { skipped: '没有全局可调用的解码函数' }; console.log('VALUES skipped (no DECODER)'); }
    const truth: any[] = !DECODER ? [] : await ev(pageSid, `(() => ${JSON.stringify(argsList)}.map(([a, k]) => { try { return { v: k === null ? ${DECODER}(a) : ${DECODER}(a, k) }; } catch (e) { return { err: String(e) }; } }))()`) as any;
    const mism: any[] = [];
    if (DECODER) calls.forEach((c, i) => {
      const want = truth?.[i];
      const got = literalValue(c.t.replaced);
      if (!want || 'err' in want || got !== want.v) mism.push({ at: 'L' + c.t.line + ':' + c.t.column, original: String(c.t.original).slice(0, 60), replaced: String(c.t.replaced).slice(0, 60), pageValue: want });
    });
    if (DECODER) out.steps.values = { decoderCallsReplaced: calls.length, mismatches: mism.slice(0, 30), mismatchCount: mism.length };
    if (DECODER) check('右栏每个替换掉的解码调用都等于页面自己算出的值', calls.length > 0 && mism.length === 0, { replaced: calls.length, mismatches: mism.length, sample: mism.slice(0, 5) });
    // 右栏还剩多少解码形调用（数字或数字 + 字符串参数）
    const SHAPED = /(?<![\w$.])[A-Za-z_$][\w$]*\(\s*-?(?:0x[0-9a-fA-F]+|\d+)\s*(?:,\s*(?:'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"))?\s*\)/g;
    const leftShaped = (ORIGINAL.match(SHAPED) || []).length;
    const rightShaped = (restored.match(SHAPED) || []).length;
    out.steps.coverage = { leftShaped, rightShaped, applied: out.steps.applied };
    console.log('COVERAGE ' + JSON.stringify(out.steps.coverage));
    let parses = true;
    try { parseCode(restored); } catch (e: any) { parses = false; out.steps.parseError = String(e?.message ?? e); }
    check('还原代码是合法的 JavaScript', parses, parses ? 'ok' : out.steps.parseError);
    // 面板报告全部替换、0 拒绝；原文里「名字(数字…)」形状的调用够多时（至少 20 个），右栏剩下的还要少于 5%（湖南站的调用是 wI(fb.CS) 这种，数形状没意义）
    const ap = out.steps.applied;
    const allApplied = !!ap && ap.replaced > 0 && ap.replaced === ap.of && ap.rejected === 0;
    check('解码调用全部换掉（面板报告全部替换、0 拒绝' + (leftShaped >= 20 ? '，右栏剩余少于原文的 5%' : '') + '）', allApplied && (leftShaped < 20 || rightShaped < leftShaped * 0.05), out.steps.coverage);
  } catch (e: any) {
    out.fatal = String(e && e.stack ? e.stack : e);
    console.log('FATAL ' + out.fatal);
  } finally {
    save();
    kill();
    server.close();
    const failed = out.checks.filter((c: any) => !c.pass).length + (out.fatal ? 1 : 0);
    console.log('wrote ' + OUT + ' checks ' + out.checks.length + ' failed ' + failed);
  }
}

main().then(() => process.exit(0), (e) => { console.error(e); process.exit(1); });
