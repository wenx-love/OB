// M 行（2026-11-28）· 用户断点命中后自动显示解码值：hpailist-2 "Signature" 用例的真实 Chromium 验收（本地受控页，不访问网站）。
// 运行：RUN_NO=… npx tsx scripts/p47-m-signature-accept.ts
// 受控页 test-pages/signature-case.*：hpailist-2 新归档偏移 0–20828 的原文（字符串数组、旋转、自替换解码函数），
// 加仿 _0x12a8a3 的签名流程（控制流平坦化 while/switch，经别名 _0x29ae5c 调用）。
// 用户操作只有：选中脚本并连接调试器、在 Sources 的 case "5" 里 break 上方下普通断点、操作页面（调用 nextPage）。
// 断点命中后不点任何求值或应用按钮、不悬停，验收脚本只读取面板显示。
// 预期：右栏自动出现 new KJUR.crypto["Signature"]（或 .Signature）；左栏保留原调用；同函数里断点之后才执行的 (475,"Yjs6") 保留原调用；
// 自动分析后页面仍停在用户断点上（何时继续由用户决定）；继续运行后页面结果不受影响。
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
const OUT = ROOT + '/test/acceptance/p47-m-signature-run' + RUN_NO + '.json';
const CHROME = env.CHROME_PATH || 'C:/Users/Administrator/AppData/Local/Google/Chrome/Application/chrome.exe';
const PORT = 9490;
const HTTP = 8800;
const ORIGIN = 'http://127.0.0.1:' + HTTP;
const JS = ORIGIN + '/signature-case.js';
const RESOLVER_RULES = 'MAP * ~NOTFOUND , EXCLUDE 127.0.0.1';
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const sha = (b: any) => createHash('sha256').update(b).digest('hex');
const SRC = readFileSync(ROOT + '/test-pages/signature-case.js', 'utf8');
const BP_LINE = SRC.split('\n').findIndex((l) => l.includes('var _0x31841d = _0x5d5442.sign()'));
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
  if (BP_LINE < 0) throw new Error('breakpoint line not found');
  const out: any = { schema: 'ob-recover.m-signature-accept/1', runNo: RUN_NO, startedAt: new Date().toISOString(), note: 'local controlled page built from the hpailist-2 archive (run-20261128T0454Z, offsets 0-20828 verbatim) plus a signing flow modelled on _0x12a8a3; no website access', dist: {}, page: sha(SRC), breakpointLine: BP_LINE + 1, userActions: [], checks: [], steps: {} };
  for (const f of ['background.js', 'devtools.js', 'panel.js', 'sandbox.js']) out.dist[f] = sha(readFileSync(DIST + '/' + f));
  const save = () => writeFileSync(OUT, JSON.stringify(out, null, 2));
  const check = (name: string, pass: boolean, actual: any) => { out.checks.push({ name, pass, actual }); console.log((pass ? 'PASS ' : 'FAIL ') + name + ' ' + JSON.stringify(actual).slice(0, 400)); save(); };
  const act = (what: string) => { out.userActions.push({ t: new Date().toISOString(), what }); save(); };
  save();
  const server = createServer((req: any, res: any) => {
    const name = String(req.url || '/').split('?')[0].replace(/^\/+/, '');
    const file = ROOT + '/test-pages/' + name;
    if (!/^signature-case\.(html|js)$/.test(name) || !existsSync(file)) { res.writeHead(404); res.end('nf'); return; }
    res.writeHead(200, { 'Content-Type': name.endsWith('.js') ? 'text/javascript' : 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(readFileSync(file));
  });
  await new Promise<void>((r, j) => { server.once('error', j); server.listen(HTTP, '127.0.0.1', r); });
  const PROFILE = mkdtempSync((env.TEMP || ROOT) + '/ob-m-signature-');
  const child = spawn(CHROME, ['--remote-debugging-port=' + PORT, '--user-data-dir=' + PROFILE, '--no-first-run', '--no-default-browser-check',
    '--disable-gpu', '--window-size=1600,1000', '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', '--disable-background-timer-throttling', '--disable-features=CalculateNativeWinOcclusion', '--host-resolver-rules=' + RESOLVER_RULES, '--enable-unsafe-extension-debugging', 'about:blank'], { stdio: 'ignore', windowsHide: true });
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

    // ① 用户：连接调试器，打开页面，选中目标脚本
    act('点「连接」');
    await pn(`document.getElementById('btn-rt-connect').click();1`);
    await until(async () => { const t = await pn(`document.getElementById('rt-debugger-status').textContent`); return typeof t === 'string' && t !== '未连接' && !/连接中/.test(t) ? t : null; }, 20000);
    act('打开受控页');
    await b.send('Page.navigate', { url: ORIGIN + '/signature-case.html' }, pageSid);
    await until(async () => (await pn(`Array.from(document.querySelectorAll('#script-list li')).filter(li => li.title === ${JSON.stringify(JS)}).length`)) === 1 ? true : null, 20000);
    act('在脚本列表里选中 signature-case.js');
    await pn(`(() => { const m = Array.from(document.querySelectorAll('#script-list li')).find(li => li.title === ${JSON.stringify(JS)}); if (m && !m.classList.contains('active')) m.click(); return 1; })()`);
    const analysed = await until(async () => { const r = await pn(`JSON.stringify(globalThis.__obRecoverPanel.resolveSelected())`); return typeof r === 'string' && /"kind":"ok"/.test(r) ? r : null; }, 60000, 500);
    check('选中脚本并完成静态分析', !!analysed, analysed);
    const before = await pn(PANES);
    out.steps.rightPaneBefore = typeof before?.rec === 'string' ? before.rec.slice(-1200) : before;

    // ② 用户：在 Sources 的 case "5" 里 break 上方下普通断点，操作页面直到命中
    act('在 Sources 第 ' + (BP_LINE + 1) + ' 行（case "5" 里 break 上方）下普通断点');
    out.steps.setBreakpoint = await ev(dsid, SET_BP(JS, BP_LINE));
    await sleep(800);
    act('操作页面（触发签名流程 nextPage）');
    await ev(pageSid, 'setTimeout(function () { window.nextPage(); }, 0); 1', 5000);
    const paused = await until(async () => { const s: any = await ev(dsid, FE_STATE, 5000); return s && s.paused && s.top && s.top.line === BP_LINE ? s : null; }, 15000);
    check('页面停在用户自己的断点上', !!paused, paused);

    // ③ 之后用户不做任何操作：只读面板（必要时切回 OB-Recover 标签查看，这是查看，不是操作面板按钮）
    act('（不悬停、不点求值或应用按钮，只看面板）');
    await ev(dsid, SHOW('OB-Recover'));
    const result = await until(async () => { const t = await pn(`document.getElementById('man-result').textContent`); return typeof t === 'string' && t.startsWith('断点命中后自动分析当前函数') ? t : null; }, 30000, 500);
    out.steps.autoResult = result;
    check('断点命中后自动分析了当前函数（无需点击）', !!result, String(result).slice(0, 600));
    check('(732,"APtb") 从解码函数缓存读到 "Signature"', /✅ _0x29ae5c\(732, "APtb"\) → "Signature"/.test(String(result)), String(result).slice(0, 600));
    check('断点之后才执行的 (475,"Yjs6") 缓存里还没有，保留原调用', /⏳ _0x29ae5c\(475, "Yjs6"\)/.test(String(result)), String(result).slice(0, 600));
    const panes = await until(async () => { const p: any = await pn(PANES); return p && typeof p.rec === 'string' && /KJUR\.crypto(\["Signature"\]|\.Signature)/.test(p.rec) ? p : null; }, 15000, 500);
    const recLine = panes ? panes.rec.split('\n').find((l: string) => l.includes('KJUR.crypto')) : null;
    const origLine = panes ? panes.orig.split('\n').find((l: string) => l.includes('KJUR.crypto')) : null;
    out.steps.rightPaneSignatureLine = recLine;
    out.steps.leftPaneSignatureLine = origLine;
    check('右栏自动显示 new KJUR.crypto["Signature"]（或 .Signature）', !!recLine && /new KJUR\.crypto(\["Signature"\]|\.Signature)/.test(recLine), recLine);
    check('左栏保留原文 new KJUR.crypto[(_0x29ae5c(732, "APtb"))]', !!origLine && origLine.includes('_0x29ae5c(732, "APtb")'), origLine);
    const recNeg = panes ? panes.rec.split('\n').find((l: string) => l.includes('_0x4e7f01 =')) : null;
    check('右栏里 (475,"Yjs6") 仍是原调用（证据不足不替换）', !!recNeg && recNeg.includes('_0x29ae5c(475, "Yjs6")'), recNeg);
    const stillPaused: any = await ev(dsid, FE_STATE, 5000);
    check('自动分析之后页面仍停在用户断点上（何时继续由用户决定）', !!stillPaused && stillPaused.paused === true && stillPaused.top?.line === BP_LINE, stillPaused);

    // 界面检查：工具栏合并为一行，手动断点页的高级控件默认收起；可选截图（SHOT_DIR）
    // 像用户那样切到底部的「手动断点」页查看
    await pn(`(() => { const t = document.querySelector(".dock-tab[data-pane='manual']"); if (t) t.click(); return 1; })()`);
    await sleep(600);
    const ui: any = await pn(`(() => { const tb = document.getElementById('toolbar').getBoundingClientRect(); const rs = document.getElementById('rt-strip').getBoundingClientRect(); const adv = document.getElementById('man-advanced'); const vis = (id) => { const e = document.getElementById(id); return !!e && (typeof e.checkVisibility === 'function' ? e.checkVisibility() : e.getClientRects().length > 0); }; return { stripInsideToolbar: rs.top >= tb.top - 1 && rs.bottom <= tb.bottom + 1, pill: document.getElementById('rt-debugger-status').textContent, resumeShown: vis('btn-rt-resume'), connectShown: vis('btn-rt-connect'), disconnectShown: vis('btn-rt-disconnect'), advancedOpen: adv ? adv.open : null, evalShown: vis('btn-man-eval'), autoShown: vis('man-auto'), autoInSettings: !!document.getElementById('man-auto').closest('#settings'), autoChecked: document.getElementById('man-auto').checked }; })()`);
    out.steps.ui = ui;
    check('工具栏一行：调试器状态在工具栏里，显示「已暂停」，只露出「断开」和「恢复」', !!ui && ui.stripInsideToolbar && ui.pill === '已暂停' && ui.resumeShown && ui.disconnectShown && !ui.connectShown, ui);
    check('手动断点页：高级控件默认收起；「命中后自动解码」在设置页里、默认开启', !!ui && ui.advancedOpen === false && ui.evalShown === false && ui.autoShown === false && ui.autoInSettings === true && ui.autoChecked === true, ui);
    if (env.SHOT_DIR) {
      const shot: any = await b.send('Page.captureScreenshot', { format: 'png' }, dsid);
      writeFileSync(env.SHOT_DIR + '/m-signature-' + RUN_NO + '.png', Buffer.from(shot.data, 'base64'));
    }

    // 断点跳转：分析完后两栏自动跳到断点所在行并标出（用户不滚动、不搜索）
    const jump: any = await until(async () => {
      const j: any = await pn(`(() => { const one = (id) => { const pre = document.getElementById(id); const rows = pre.querySelectorAll('.code-row.pause-line'); const row = rows[0]; if (!row) return { count: 0 }; const pr = pre.getBoundingClientRect(); const rr = row.getBoundingClientRect(); return { count: rows.length, text: row.querySelector('.line-code').textContent.trim(), visible: rr.top >= pr.top && rr.bottom <= pr.bottom, scrollTop: Math.round(pre.scrollTop) }; }; return { orig: one('code-original'), rec: one('code-recovered') }; })()`);
      return j && j.orig && j.rec && j.orig.count === 1 && j.rec.count === 1 ? j : null;
    }, 10000, 300);
    out.steps.jump = jump;
    const BP_TEXT = 'var _0x31841d = _0x5d5442.sign() + "|" + _0x31598b;';
    check('分析完后左栏自动跳到断点行并标出', !!jump && jump.orig.text === BP_TEXT && jump.orig.visible === true && jump.orig.scrollTop > 0, jump && jump.orig);
    check('分析完后右栏（已替换、已按执行顺序展开）自动跳到同一条语句并标出', !!jump && jump.rec.text === BP_TEXT && jump.rec.visible === true && jump.rec.scrollTop > 0, jump && jump.rec);

    // 断点跳转后滚动（2026-11-29 用户反馈：两栏一起动但一个快一个慢，要两边速度一样）。
    // 右栏已按执行顺序展开，两栏行数不同；同步滚动时断点行在两栏里移动的距离应相同
    const MARKY = `(() => { const one = (id) => { const pre = document.getElementById(id); const row = pre.querySelector('.code-row.pause-line'); return row ? Math.round((row.getBoundingClientRect().top - pre.getBoundingClientRect().top) * 10) / 10 : null; }; return { orig: one('code-original'), rec: one('code-recovered'), rows: [document.querySelectorAll('#code-original .code-row').length, document.querySelectorAll('#code-recovered .code-row').length], layout: document.getElementById('code-panels').dataset.layout, sync: document.getElementById('btn-sync-scroll').getAttribute('aria-pressed') }; })()`;
    const wheelOn = async (sel: string, n: number, dy: number) => {
      const r: any = await pn(`(() => { const r = document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
      for (let i = 0; i < n; i++) { await b.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: r.x, y: r.y, deltaX: 0, deltaY: dy }, psid); await sleep(30); }
      await sleep(600);
    };
    const w0: any = await pn(MARKY);
    act('同步滚动开着，在左栏用滚轮往回滚');
    await wheelOn('#code-original', 8, -120);
    const w1: any = await pn(MARKY);
    act('在右栏用滚轮往下滚');
    await wheelOn('#code-recovered', 5, 120);
    const w2: any = await pn(MARKY);
    const dy = (a: any, c: any) => (a && c && a.orig !== null && c.orig !== null && a.rec !== null && c.rec !== null ? [Math.round((c.orig - a.orig) * 10) / 10, Math.round((c.rec - a.rec) * 10) / 10] : null);
    const sd1 = dy(w0, w1);
    const sd2 = dy(w1, w2);
    out.steps.scrollAfterJump = { w0, w1, w2, sd1, sd2 };
    check('断点跳转后滚左栏：断点行在两栏里移动的距离相同（两栏行数不同，相差 ≤ 2px）', !!sd1 && sd1[0] > 300 && Math.abs(sd1[0] - sd1[1]) <= 2, { sd1, rows: w0 && w0.rows, layout: w0 && w0.layout });
    check('断点跳转后滚右栏：断点行在两栏里移动的距离相同（相差 ≤ 2px）', !!sd2 && sd2[1] < -300 && Math.abs(sd2[0] - sd2[1]) <= 2, { sd2 });

    // ③b 用户：在右栏搜索框逐字输入 Signature，看能否定位到那一行（用户反馈：输入卡、显示 1/1 却没跳过去）
    // 2026-11-29：两栏顶上的搜索行默认隐藏，像用户那样在要搜的那一栏里按 / 弹出搜索框
    const slash = async () => {
      await b.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: '/', code: 'Slash', windowsVirtualKeyCode: 191 }, psid);
      await b.send('Input.dispatchKeyEvent', { type: 'keyUp', key: '/', code: 'Slash', windowsVirtualKeyCode: 191 }, psid);
      await sleep(150);
    };
    act('在右栏「还原后代码」按 / 弹出搜索框，逐字输入 Signature');
    await pn(`(() => { window.__longTasks = []; try { new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__longTasks.push(Math.round(e.duration)); }).observe({ type: 'longtask', buffered: false }); } catch (e) {} const pre = document.getElementById('code-recovered'); pre.scrollTop = 0; document.getElementById('search-recovered').value = ''; pre.focus({ preventScroll: true }); return 1; })()`);
    await slash();
    for (const ch of 'Signature') {
      await b.send('Input.insertText', { text: ch }, psid);
      await sleep(90);
    }
    await sleep(900);
    // 受控页的注释里也写着 Signature：像用户那样按回车跳到下一个，直到落在代码那一行（最多 5 次）
    for (let k = 0; k < 5; k++) {
      const onCode = await pn(`(() => { const c = document.querySelector('#code-recovered .search-highlight.current'); return !!c && /new KJUR\\.crypto\\.Signature/.test(c.closest('.line-code').textContent); })()`);
      if (onCode === true) break;
      await b.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 }, psid);
      await b.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 }, psid);
      await sleep(300);
    }
    const found: any = await pn(`(() => { const pre = document.getElementById('code-recovered'); const cur = pre.querySelector('.search-highlight.current'); const pr = pre.getBoundingClientRect(); const r = cur && cur.getBoundingClientRect(); return { value: document.getElementById('search-recovered').value, count: document.getElementById('search-count-recovered').textContent, line: cur ? cur.closest('.line-code').textContent : null, visible: !!r && r.top >= pr.top && r.bottom <= pr.bottom && r.left >= pr.left && r.right <= pr.right, scrollTop: pre.scrollTop, longTasks: window.__longTasks }; })()`);
    out.steps.search = found;
    check('右栏搜索 Signature 定位到自动解码的那一行，且滚进可视区', !!found && found.value === 'Signature' && /new KJUR\.crypto\.Signature/.test(String(found.line)) && found.visible === true && found.scrollTop > 0, found);
    const maxTask = Math.max(0, ...((found && found.longTasks) || []));
    check('逐字输入期间没有超过 200ms 的卡顿', maxTask < 200, { maxLongTaskMs: maxTask, longTasks: found && found.longTasks });
    // 大文件：把左栏的行复制到 3 万行以上（真实脚本格式化后的量级），再逐字输入，测最长卡顿
    // 超过 2 万行的代码面板不加语法高亮：复制前先去掉高亮片段，与真实超大脚本的显示一致
    // 2026-11-29（性能第 2 项）：代码栏改为分块渲染后，不再把行复制进第一张表（那样 3 万行会挤在同一块里，不像真实大文件）。
    // 改用面板的测试钩子按真实流程重新渲染：把左栏全文重复到 3 万行以上（超过 2 万行不加语法高亮，与真实超大脚本一致）
    const rows: any = await ev(psid, `(() => { const L = document.getElementById('code-original'); const lines = [...L.querySelectorAll('.line-code')].map((e) => e.textContent); const all = []; while (all.length < 30000) all.push(...lines); globalThis.__obRecoverPanel.renderPaneForTest('original', all.join('\\n')); window.__longTasks = []; document.getElementById('search-original').value = ''; L.focus({ preventScroll: true }); return L.querySelectorAll('tr.code-row').length; })()`, 60000);
    // 复制出的 3 万行要由浏览器处理一阵（实测改动前后的构建都会让输入命令停顿十几秒，与面板代码无关）。
    // 等浏览器对输入恢复正常响应（连续两次往返都很快）再开始打字，并从这里重新记录长任务：这一项测的是打字时的卡顿
    const settleT0 = Date.now();
    for (let quick = 0; quick < 2 && Date.now() - settleT0 < 90000;) {
      const t = Date.now();
      await b.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 5, y: 5 }, psid);
      quick = Date.now() - t < 100 ? quick + 1 : 0;
      await sleep(200);
    }
    out.steps.bigSettleMs = Date.now() - settleT0;
    await pn('window.__longTasks = []; 1');
    await slash();
    for (const ch of 'Signature') {
      await b.send('Input.insertText', { text: ch }, psid);
      await sleep(90);
    }
    await sleep(1500);
    const big: any = await ev(psid, `({ rows: ${Number(rows) || 0}, count: document.getElementById('search-count-original').textContent, longTasks: window.__longTasks })`, 60000);
    out.steps.bigSearch = big;
    const maxBig = Math.max(0, ...((big && big.longTasks) || []));
    check('3 万行以上时逐字输入，最长卡顿不超过 300ms，且有结果', maxBig < 300 && /^1\//.test(String(big && big.count)), { rows: big && big.rows, count: big && big.count, maxLongTaskMs: maxBig, longTasks: big && big.longTasks });

    // ④ 用户：继续运行
    act('在 Sources 点继续运行');
    await ev(dsid, FE_RESUME, 5000);
    const sig = await until(async () => { const r = await ev(pageSid, 'window.__signResult', 3000); return typeof r === 'string' ? r : null; }, 10000);
    check('继续运行后页面结果不受影响（页面执行的仍是原始脚本）', sig === 'sig:SHA256withRSA|page2|updateString', sig);
    const cleared = await until(async () => ((await pn(`document.querySelectorAll('.code-row.pause-line').length`)) === 0 ? true : null), 5000, 200);
    check('继续运行后断点行标记清除', cleared === true, cleared);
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
