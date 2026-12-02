/**
 * 2026-12-01 用户：「你能自己去真实的网站测试吗」（附 OB混淆实战手册.md：政采云、中国报告大厅、CNVD）。
 * 通用版的真实站点流程（由 p47-jianyu-live.ts 派生）：装了扩展的真实 Chrome + DevTools，打开页面 → 面板连接 → 选中目标脚本 →
 * 在 Sources 里给目标脚本某处（NEEDLE 文本的位置 + NEEDLE_SHIFT）下断点 → RELOAD=1 时重新加载页面让加载时就执行的代码命中 →
 * 读「手动断点」页的分析说明、右栏还原代码里剩下的解码形调用。
 * 线上访问：每次运行最多 MAX_LOADS 次页面加载，实际次数写进 test/fixtures/real-ob-sites/<SITE>/budget-ledger.json。
 * 不记录页面返回的数据、Cookie、请求头：只记录是否命中、计数、手动断点页的分析说明（25 个字符以上的字符串字面量脱敏）。
 * 运行：SITE=chinabgao PAGE_URL=https://… SCRIPT_TAIL=/media/dist/js/home.min.js NEEDLE='…' [NEEDLE_SHIFT=0] [RELOAD=1]
 *       RUN_NO=<编号> APPROVED_NOTE="<授权原话>" npx tsx scripts/p47-site-live.ts
 */
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import process from 'node:process';

const ROOT = process.cwd();
const env = process.env;
const RUN_NO = String(env.RUN_NO || Date.now());
const SITE = String(env.SITE || '');
const PAGE_URL = String(env.PAGE_URL || '');
const SCRIPT_TAIL = String(env.SCRIPT_TAIL || '');
const NEEDLE = String(env.NEEDLE || '');
const NEEDLE_SHIFT = Number(env.NEEDLE_SHIFT || 0);
const RELOAD = env.RELOAD === '1';
/** 探查模式：加载一次后等 EXPLORE_WAIT 秒，报告面板发现的脚本、DevTools 里文本含 MARK 的源码，然后结束 */
const EXPLORE = env.EXPLORE === '1';
const MARK = String(env.MARK || '');
/**
 * 动态脚本模式（政采云：OB 代码由 (0,eval) 执行，没有地址）：SCRIPT_TAIL 留空，按 NEEDLE 在 DevTools 里没有 http 地址的源码中找到它下断点；
 * 刷新后动态脚本是新的，断点不保留，所以不刷新，改为断点下好后在页面里执行 TRIGGER（由测试者给出、不发请求的表达式）让断点所在的代码运行
 */
const DYNAMIC = env.DYNAMIC === '1';
const TRIGGER = String(env.TRIGGER || '');
const SITE_HOST = (() => { try { return new URL(PAGE_URL).hostname.split('.').slice(-2).join('.'); } catch { return ''; } })();
const DIR = ROOT + '/test/fixtures/real-ob-sites/' + SITE;
const OUT = DIR + '/live-' + RUN_NO + '.json';
const LEDGER = DIR + '/budget-ledger.json';
const APPROVED = env.APPROVED_NOTE || '';
const MAX_LOADS = Number(env.MAX_LOADS || 2);
/** 解码形调用：被调用者是标识符、实参全是数字（可带负号、十六进制）或字符串字面量 */
const DECODER_SHAPED = /(?<![\w$.])[A-Za-z_$][\w$]*\(\s*-?(?:0x[0-9a-fA-F]+|\d+)\s*(?:,\s*(?:-?(?:0x[0-9a-fA-F]+|\d+)|'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*")\s*){0,4}\)/g;
const CHROME = env.CHROME_PATH || 'C:/Users/Administrator/AppData/Local/Google/Chrome/Application/chrome.exe';
const PORT = 9562;
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const FE = 'devtools://devtools/bundled/';
const DM = `var sdk=await import('${FE}core/sdk/sdk.js');var tm=sdk.TargetManager.TargetManager.instance();var dms=tm.models(sdk.DebuggerModel.DebuggerModel);`;
const SHOW = `(async function(){var m=await import('${FE}ui/legacy/legacy.js');var iv=m.InspectorView.InspectorView.instance();var id=iv.tabbedPane.tabIds().find(function(x){return x.indexOf('OB-Recover')>=0});await iv.showPanel(id);return 1})()`;
/** 任一 DebuggerModel（主页面、iframe）暂停时，顶帧的脚本与位置 */
const FE_STATE = `(async function(){${DM}for(var i=0;i<dms.length;i++){var dm=dms[i];if(!dm.isPaused())continue;var d=dm.debuggerPausedDetails();var top=d&&d.callFrames&&d.callFrames[0];if(!top)continue;var loc=top.location();var sc=loc.script();return {paused:true,url:sc?sc.sourceURL:null,line:loc.lineNumber,col:loc.columnNumber,fn:top.functionName}}return null})()`;
const FE_RESUME = `(async function(){${DM}for(var i=0;i<dms.length;i++){if(dms[i].isPaused())await dms[i].resume();}return 1})()`;
const SET_BP_AT = (tail: string, needle: string, shift = 0) => `(async function(tail,needle,shift){var ws=await import('${FE}models/workspace/workspace.js');var readText=async function(x){try{var c=await x.requestContentData();var t=c&&(c.text!==undefined?c.text:c.content);if(typeof t!=='string'){var cc=await x.requestContent();t=cc&&cc.content}return typeof t==='string'?t:null}catch(e){return null}};var u=null,text=null;if(tail){u=ws.Workspace.WorkspaceImpl.instance().uiSourceCodes().find(function(x){return x.url().endsWith(tail)});if(!u)return {error:'no uiSourceCode'};text=await readText(u)}else{var hits=[];for(const x of ws.Workspace.WorkspaceImpl.instance().uiSourceCodes()){if(/^https?:/.test(x.url()))continue;var tx=await readText(x);if(tx&&tx.indexOf(needle)>=0)hits.push({x:x,t:tx})}var vm=hits.filter(function(h){return /^debugger:/.test(h.x.url())});var schemes=hits.map(function(h){return (h.x.url().match(/^[a-z-]+:/)||['(none)'])[0]+h.t.length});if(vm.length)hits=vm;if(hits.length<1)return {error:'dynamic sources with needle: 0'};if(hits.length>1){var bpm0=await import('${FE}models/breakpoints/breakpoints.js');var extra=[];for(var k=1;k<hits.length;k++){var t2=hits[k].t;var c2=t2.indexOf(needle)+shift;var b2=t2.slice(0,c2);var l2=b2.split(String.fromCharCode(10)).length-1;var lc2=c2-(b2.lastIndexOf(String.fromCharCode(10))+1);await bpm0.BreakpointManager.BreakpointManager.instance().setBreakpoint(hits[k].x,l2,lc2,'',true,false,(bpm0.BreakpointManager.BreakpointOrigin||{}).USER_ACTION);extra.push(l2+':'+lc2)}}u=hits[0].x;text=hits[0].t}if(typeof text!=='string')return {error:'no content'};var col=text.indexOf(needle);if(col<0)return {error:'needle not found',len:text.length};col+=shift;var before=text.slice(0,col);var line=before.split(String.fromCharCode(10)).length-1;var lc=col-(before.lastIndexOf(String.fromCharCode(10))+1);var bpm=await import('${FE}models/breakpoints/breakpoints.js');await bpm.BreakpointManager.BreakpointManager.instance().setBreakpoint(u,line,lc,'',true,false,(bpm.BreakpointManager.BreakpointOrigin||{}).USER_ACTION);return {ok:true,url:u.url(),line:line,col:lc,offset:col,len:text.length,schemes:typeof schemes!=='undefined'?schemes:null,extra:typeof extra!=='undefined'?extra:null}})(${JSON.stringify(tail)},${JSON.stringify(needle)},${shift})`;
const RIGHT = `[].map.call(document.querySelectorAll('#code-recovered .line-code'), function (e) { return e.textContent; })`;
// 在某一栏里选中第一处 needle（模拟用户：松开鼠标后再动一下才算悬停），单栏布局时先切到那一栏
const SELECT_IN = (paneId: string, needle: string) => `(() => {
  const cp = document.getElementById('code-panels');
  const tab = '${paneId}' === 'code-recovered' ? 'recovered' : 'original';
  if (cp && cp.dataset.layout === 'tabs' && cp.dataset.active !== tab) document.querySelector(".ed-tab[data-target='" + tab + "']").click();
  const pre = document.getElementById('${paneId}');
  const want = ${JSON.stringify(needle)};
  for (const td of Array.from(pre.querySelectorAll('td.line-code'))) {
    const t = td.textContent || '';
    const i = t.indexOf(want);
    if (i < 0) continue;
    const j = i + want.length;
    const walker = document.createTreeWalker(td, NodeFilter.SHOW_TEXT);
    let pos = 0, sN = null, sO = 0, eN = null, eO = 0;
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const L = n.nodeValue.length;
      if (!sN && i < pos + L) { sN = n; sO = i - pos; }
      if (!eN && j <= pos + L) { eN = n; eO = j - pos; }
      pos += L;
      if (eN) break;
    }
    td.scrollIntoView({ block: 'center' });
    const r = document.createRange();
    r.setStart(sN, sO); r.setEnd(eN, eO);
    const sel = getSelection(); sel.removeAllRanges(); sel.addRange(r);
    const rc = r.getClientRects()[0];
    const x = rc.left + Math.min(rc.width / 2, 20), y = rc.top + rc.height / 2;
    pre.dispatchEvent(new MouseEvent('mouseup', { clientX: x, clientY: y, bubbles: true }));
    setTimeout(() => pre.dispatchEvent(new MouseEvent('mousemove', { clientX: x + 5, clientY: y, bubbles: true })), 50);
    return { x: Math.round(x + 5), y: Math.round(y), line: t.trim().slice(0, 80) };
  }
  return null;
})()`;
const TIP = `(() => { const el = document.querySelector('.sel-eval-tip'); if (!el || el.hidden) return null; return { body: (el.querySelector('.sel-eval-body, .sel-eval-code') || {}).textContent || '', buttons: Array.from(el.querySelectorAll('button')).map((b) => b.textContent) }; })()`;
const redact = (s: string): string => s.replace(/"(?:[^"\\]|\\.){25,}"/g, '"…"').replace(/'(?:[^'\\]|\\.){25,}'/g, "'…'");

function connect(wsUrl: string): Promise<any> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl); let id = 0; const pending = new Map<number, any>(); const handlers: ((m: any) => void)[] = [];
    ws.onmessage = (ev: any) => { const m = JSON.parse(String(ev.data)); if (!m.id) { handlers.forEach((h) => h(m)); return; } const p = pending.get(m.id); if (p) { pending.delete(m.id); m.error ? p.reject(new Error(m.error.message)) : p.resolve(m.result); } };
    ws.onerror = () => reject(new Error('ws error'));
    ws.onopen = () => resolve({ on(h: (m: any) => void) { handlers.push(h); }, send(method: string, params: any = {}, sessionId?: string) { return new Promise((res, rej) => { const i = ++id; const timer = setTimeout(() => { if (pending.has(i)) { pending.delete(i); rej(new Error('CDP timeout: ' + method)); } }, 60000); pending.set(i, { resolve: (v: any) => { clearTimeout(timer); res(v); }, reject: (e: any) => { clearTimeout(timer); rej(e); } }); const msg: any = { id: i, method, params }; if (sessionId) msg.sessionId = sessionId; ws.send(JSON.stringify(msg)); }); }, close() { ws.close(); } });
  });
}

async function main(): Promise<void> {
  if (!APPROVED || !SITE || !PAGE_URL || (!EXPLORE && ((!SCRIPT_TAIL && !DYNAMIC) || !NEEDLE))) { console.log('REFUSED: 需要 APPROVED_NOTE、SITE、PAGE_URL、SCRIPT_TAIL、NEEDLE'); process.exit(2); }
  if (existsSync(OUT)) { console.log('REFUSED: output exists'); process.exit(2); }
  const out: any = { runNo: RUN_NO, at: new Date().toISOString(), approved: APPROVED, site: SITE, page: PAGE_URL.split('?')[0], script: SCRIPT_TAIL, loads: 0, steps: {}, checks: [] };
  const save = () => writeFileSync(OUT, JSON.stringify(out, null, 2));
  const check = (name: string, pass: boolean, actual: any) => { out.checks.push({ name, pass, actual }); console.log((pass ? 'PASS ' : 'FAIL ') + name + ' ' + JSON.stringify(actual).slice(0, 400)); save(); };
  const child = spawn(CHROME, ['--remote-debugging-port=' + PORT, '--user-data-dir=' + mkdtempSync((env.TEMP || ROOT) + '/ob-site-live-'), '--no-first-run', '--no-default-browser-check', '--window-size=1400,900', '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', '--disable-background-timer-throttling', '--disable-features=CalculateNativeWinOcclusion', '--enable-unsafe-extension-debugging', 'about:blank'], { stdio: 'ignore', windowsHide: true });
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
    {
      b.on((m: any) => {
        if (m.sessionId !== pageSid) return;
        if (m.method === 'Runtime.exceptionThrown') pageErrors.push('exception: ' + String(m.params?.exceptionDetails?.exception?.description ?? m.params?.exceptionDetails?.text ?? '').slice(0, 300));
        if (m.method === 'Runtime.consoleAPICalled' && (m.params?.type === 'error' || m.params?.type === 'warning')) pageErrors.push('console.' + m.params.type + ': ' + (m.params.args || []).map((a: any) => String(a.value ?? a.description ?? '')).join(' ').slice(0, 300));
      });
      await b.send('Runtime.enable', {}, pageSid);
    }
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
    if (env.DEVTOOLS_SKIP_ANON === '1') {
      out.steps.devtoolsSkipAnon = await ev(dsid, `(async function(){var c=await import('${FE}core/common/common.js');var s=c.Settings.Settings.instance();var r={};for(var n of ['enable-ignore-listing','skip-anonymous-scripts']){try{var st=s.moduleSetting(n);st.set(true);r[n]=st.get()}catch(e){r[n]='missing: '+e.message}}return r})()`);
      console.log('DevTools 设置：' + JSON.stringify(out.steps.devtoolsSkipAnon));
    }
    await pn(`document.getElementById('btn-rt-connect').click();1`);
    const conn = await until(async () => { const t = await pn(`document.getElementById('rt-debugger-status').textContent`); return typeof t === 'string' && t !== '未连接' && !/连接中/.test(t) ? t : null; }, 20000);
    check('面板连接调试器', !!conn, conn);

    const load = async () => {
      if (out.loads >= MAX_LOADS) return false;
      out.loads++; save();
      await b.send('Page.navigate', { url: PAGE_URL }, pageSid);
      return true;
    };
    await load();
    if (EXPLORE) {
      await sleep(Number(env.EXPLORE_WAIT || 25) * 1000);
      const disc: any[] = (await pn(`JSON.stringify(globalThis.__obRecoverPanel.discovered())`).then((x: any) => JSON.parse(x))) || [];
      out.steps.discovered = disc.filter((d) => env.EXPLORE_ALL === '1' ? d.size > 300 : (d.ob || d.size > 50000)).map((d) => ({ ...d, url: String(d.url).split('?')[0] }));
      out.steps.uiSources = await ev(dsid, `(async function(mark){var ws=await import('${FE}models/workspace/workspace.js');var out=[];for(const u of ws.Workspace.WorkspaceImpl.instance().uiSourceCodes()){var url=u.url();if(!/^(debugger:|https?:)/.test(url))continue;var text=null;try{var c=await u.requestContentData();text=c&&(c.text!==undefined?c.text:c.content)}catch(e){text=null}if(typeof text!=='string')continue;if(mark&&text.indexOf(mark)<0)continue;out.push({url:url.split('?')[0],len:text.length})}return out.slice(0,40)})(${JSON.stringify(MARK)})`);
      out.steps.banner = await pn(`!document.getElementById('antidebug-banner').hidden`);
      out.steps.finalPage = await Promise.race([ev(pageSid, `({ path: location.pathname, title: document.title.slice(0, 40), scripts: document.scripts.length })`), new Promise((r) => setTimeout(() => r('timeout'), 5000))]);
      console.log('FINAL PAGE ' + JSON.stringify(out.steps.finalPage));
      out.steps.rtLogTail = await pn(`Array.from(document.querySelectorAll('.rt-log-entry')).slice(-25).map(e => e.textContent)`);
      console.log('DISCOVERED(ob or >50KB) ' + JSON.stringify(out.steps.discovered, null, 1).slice(0, 5000));
      console.log('UISOURCES with MARK ' + JSON.stringify(out.steps.uiSources));
      console.log('BANNER ' + out.steps.banner);
      return;
    }
    // 页面与 page_decrypt iframe 里的脚本出现在面板列表里
    const listed = DYNAMIC
      ? await until(async () => pn(`(() => { const li = Array.from(document.querySelectorAll('#script-list li')).find(li => /^VM\\d+（动态执行）$/.test(li.title || '')); return li ? li.title : null; })()`), 90000, 800)
      : await until(async () => pn(`(() => { const li = Array.from(document.querySelectorAll('#script-list li')).find(li => (li.title || '').endsWith(${JSON.stringify(SCRIPT_TAIL)})); return li ? li.title : null; })()`), 60000, 600);
    check('面板列出目标脚本 ' + (DYNAMIC ? '（动态执行的脚本）' : SCRIPT_TAIL), !!listed, listed);
    if (!listed) {
      // 诊断（只记资源地址，不记页面数据）：DevTools 看到的暂停位置、面板 Runtime 日志末尾、顶层地址（是否被转去登录）、各 frame 的地址、面板列出的本站脚本。
      // 页面主线程可能停住（暂停或死循环），对页面的求值加 5 秒上限
      out.steps.feState = await ev(dsid, FE_STATE);
      out.steps.rtLogTail = await pn(`Array.from(document.querySelectorAll('.rt-log-entry')).slice(-40).map(e => e.textContent)`);
      console.log('FE_STATE ' + JSON.stringify(out.steps.feState));
      console.log('RTLOG ' + JSON.stringify(out.steps.rtLogTail).slice(0, 4000));
      const withTimeout = <T,>(p: Promise<T>, ms: number): Promise<T | string> => Promise.race([p, new Promise<string>((r) => setTimeout(() => r('timeout ' + ms + 'ms'), ms))]);
      const href = await withTimeout(ev(pageSid, 'location.origin + location.pathname'), 5000);
      const tree: any = await withTimeout(b.send('Page.getFrameTree', {}, pageSid), 5000);
      const frames: string[] = [];
      const walk = (n: any) => { if (!n) return; frames.push(String(n.frame?.url ?? '').split('?')[0]); (n.childFrames || []).forEach(walk); };
      walk(tree?.frameTree);
      const titles = await pn(`Array.from(document.querySelectorAll('#script-list li')).map(li => li.title).filter(t => t.indexOf(${JSON.stringify(SITE_HOST)}) >= 0).map(t => t.split('?')[0]).slice(0, 150)`);
      out.steps.diag = { banner: await pn(`!document.getElementById('antidebug-banner').hidden`), href, frames, scriptCount: await pn(`document.querySelectorAll('#script-list li').length`), siteScripts: titles };
      console.log('DIAG ' + JSON.stringify(out.steps.diag).slice(0, 3000));
      return;
    }
    if (!DYNAMIC) await pn(`(() => { const li = Array.from(document.querySelectorAll('#script-list li')).find(li => (li.title || '').endsWith(${JSON.stringify(SCRIPT_TAIL)})); li.click(); return 1; })()`);
    const analyzed = DYNAMIC ? 'dynamic' : await until(async () => { const r = await pn(`JSON.stringify(globalThis.__obRecoverPanel.resolveSelected())`); return typeof r === 'string' && /"kind":"ok"/.test(r) ? r : null; }, 90000, 800);
    if (!DYNAMIC) check('选中脚本的静态分析完成', !!analyzed, analyzed ? 'ok' : await pn(`JSON.stringify(globalThis.__obRecoverPanel.resolveSelected())`));

    const bp: any = await until(async () => { const r: any = await ev(dsid, SET_BP_AT(SCRIPT_TAIL, NEEDLE, NEEDLE_SHIFT)); return r && r.ok ? r : null; }, 20000, 1000);
    check('在 Sources 里下断点', !!bp, bp ?? await ev(dsid, SET_BP_AT(SCRIPT_TAIL, NEEDLE, NEEDLE_SHIFT)));
    if (!bp) return;
    // 只认停在目标脚本、断点附近的暂停（页面自己的 debugger 语句由插件跳过）
    const atBp = async () => { const s: any = await ev(dsid, FE_STATE); return s && s.paused && (DYNAMIC ? !/^https?:/.test(String(s.url || '')) : String(s.url || '').endsWith(SCRIPT_TAIL)) && [bp.line, ...((bp.extra || []) as string[]).map((x) => Number(x.split(':')[0]))].includes(Number(s.line)) && (DYNAMIC || Math.abs(Number(s.col) - bp.col) < 2000) ? s : null; };
    if (DYNAMIC && TRIGGER) {
      // 在页面里异步执行触发表达式（马上返回；暂停时页面主线程停住，求值要等恢复）
      await ev(pageSid, 'setTimeout(function(){try{' + TRIGGER + '}catch(e){}},0);1');
      out.steps.trigger = TRIGGER;
    }
    let hit = RELOAD ? null : await until(atBp, 30000, 500);
    if (!hit && !DYNAMIC && await load()) hit = await until(atBp, 90000, 500);
    out.steps.pausedAt = hit;
    out.steps.banner = await pn(`!document.getElementById('antidebug-banner').hidden`);
    check('命中断点', !!hit, hit ?? await ev(dsid, FE_STATE));
    if (!hit) {
      out.steps.rtLogTail = await pn(`Array.from(document.querySelectorAll('.rt-log-entry')).slice(-30).map(e => e.textContent)`);
      console.log('PAGE ERRORS ' + JSON.stringify(pageErrors.slice(0, 20)));
      console.log('RTLOG ' + JSON.stringify(out.steps.rtLogTail).slice(0, 3000));
      return;
    }
    await ev(dsid, SHOW);
    // 结果要稳定 10 秒（页面上别的脚本分析完成时面板会重跑一轮，中途的结果不算）
    let lastText = '';
    let lastChange = Date.now();
    const done = await until(async () => {
      const t = await pn(`document.getElementById('man-result').textContent`);
      if (typeof t !== 'string') return null;
      if (t !== lastText) { lastText = t; lastChange = Date.now(); return null; }
      return /沙箱预解码|自动应用到右栏|变量语义命名/.test(t) && !/^断点命中，正在/.test(t) && Date.now() - lastChange >= 10000 ? t : null;
    }, 300000, 1000);
    const info = await pn(`document.getElementById('man-info').textContent`);
    const result: string = done ?? (await pn(`document.getElementById('man-result').textContent`)) ?? '';
    out.steps.info = redact(String(info));
    out.steps.result = result.split('\n').map(redact).filter((l: string) => l.trim()).slice(0, 120);
    check('自动分析结束', !!done, String(info).slice(0, 300));
    console.log('INFO ' + redact(String(info)).slice(0, 400));
    console.log('RESULT\n' + out.steps.result.filter((l: string) => !/^[✅❌⛔]/.test(l)).slice(0, 40).join('\n'));
    const ok = (result.match(/^✅/gm) || []).length;
    const bad = (result.match(/^❌/gm) || []).length;
    out.steps.counts = { evaluatedOk: ok, evaluatedFailed: bad, probeMismatch: (result.match(/probe-mismatch/g) || []).length };
    console.log('COUNTS ' + JSON.stringify(out.steps.counts));
    // 右栏：还原后的代码里还剩多少解码形调用（与左栏原文比）
    await sleep(3000);
    const rightLines: string[] = ((await pn(RIGHT)) as any) || [];
    const leftLines: string[] = ((await pn(`[].map.call(document.querySelectorAll('#code-original .line-code'), function (e) { return e.textContent; })`)) as any) || [];
    const shaped = (ls: string[]) => ls.reduce((n, l) => n + ((l.match(DECODER_SHAPED) || []).length), 0);
    const MEMBER_SHAPED = /(?<![\w$.])_0x[0-9a-f]+\(\s*_0x[0-9a-f]+\._0x[0-9a-f]+\s*\)/g;
    const shapedM = (ls: string[]) => ls.reduce((n, l) => n + ((l.match(MEMBER_SHAPED) || []).length), 0);
    out.steps.panes = { leftLines: leftLines.length, rightLines: rightLines.length, leftShaped: shaped(leftLines), rightShaped: shaped(rightLines), leftMemberShaped: shapedM(leftLines), rightMemberShaped: shapedM(rightLines) };
    if (DYNAMIC) {
      const active = await pn(`(() => { const li = document.querySelector('#script-list li.active'); return li ? li.title : null; })()`);
      out.steps.activeScript = active;
      check('断点命中后面板自动选中动态脚本', /^VM\d+（动态执行）$/.test(String(active || '')), active);
    }
    // 2026-12-02 湖南站：别名与常量对象都是短名（wI(fb.CS)），按形状数不准；面板报告的替换数也算（全部替换、0 拒绝）
    const applied = /替换数量: (\d+) \/ (\d+)/.exec(result);
    const rejectedN = /拒绝数量: (\d+)/.exec(result);
    out.steps.applied = applied ? { replaced: Number(applied[1]), of: Number(applied[2]), rejected: rejectedN ? Number(rejectedN[1]) : null } : null;
    const allApplied = !!applied && Number(applied[1]) > 0 && Number(applied[1]) === Number(applied[2]) && (!rejectedN || rejectedN[1] === '0');
    check('右栏有还原代码，解码形调用比原文少（或面板报告全部替换）', rightLines.length > 0 && (allApplied || out.steps.panes.rightShaped + out.steps.panes.rightMemberShaped < out.steps.panes.leftShaped + out.steps.panes.leftMemberShaped), { ...out.steps.panes, applied: out.steps.applied });
    await ev(dsid, FE_RESUME);
  } finally {
    save();
    kill();
    try {
      const led = existsSync(LEDGER) ? JSON.parse(readFileSync(LEDGER, 'utf8')) : { schema: 'ob-recover.l1-budget-ledger/2', siteId: SITE, unit: 'page navigation', budget: null, used: 0, entries: [] };
      led.entries.push({ id: 'live-' + RUN_NO, units: out.loads, approvedBy: APPROVED, recordedBy: 'scripts/p47-site-live.ts (runtime counter)', at: out.at, page: PAGE_URL.split('?')[0], evidenceFile: 'live-' + RUN_NO + '.json' });
      led.used = led.entries.reduce((s: number, e: any) => s + (Number(e.units) || 0), 0);
      writeFileSync(LEDGER, JSON.stringify(led, null, 2));
    } catch (e: any) { console.log('ledger write failed: ' + e.message); }
    console.log('loads used: ' + out.loads);
  }
}

main().then(() => process.exit(0), (e) => { console.error(e); process.exit(1); });
