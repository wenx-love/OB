// Q 行（2026-11-29）· 下了好几个断点：第一个断点还在自动分析时用户按继续，页面接着停在第二个断点。
// 真实 Chromium 验收（本地受控页，不访问网站）。运行：RUN_NO=… npx tsx scripts/p47-q-multi-bp-accept.ts
// 受控页 test-pages/multi-bp-case.*（scripts/make-multi-bp-case.mts 生成）：hpailist-2 归档的解码部分原文，
// 加 41 个加载时执行的生成函数（809 个取自归档的解码调用），再加 stepA、stepB 两个函数。
// 用户操作只有：连接、选脚本、在 Sources 的 stepA 与 stepB 各下一个普通断点、操作页面（调用 twoSteps）、
// 第一个断点命中后、面板还在分析时按继续（像连续按 F8）、第二个断点命中后不点任何按钮只看面板，最后继续运行。
// 预期：第二个断点也被自动分析：stepB 里 (475,"Yjs6") 只在第一个断点之后才执行，右栏自动出现它的值；
// 第一个断点所在函数的 "Signature" 也在右栏；两栏跳到第二个断点并标出；页面仍停在第二个断点；
// 断点跳转后滚动，两栏一样快（断点行在两栏里移动的距离相同）；继续运行后页面结果与 node:vm 里运行同一份脚本的结果一致。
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
const OUT = ROOT + '/test/acceptance/p47-q-multi-bp-run' + RUN_NO + '.json';
const CHROME = env.CHROME_PATH || 'C:/Users/Administrator/AppData/Local/Google/Chrome/Application/chrome.exe';
const PORT = 9496;
const HTTP = 8806;
const ORIGIN = 'http://127.0.0.1:' + HTTP;
const JS = ORIGIN + '/multi-bp-case.js';
const RESOLVER_RULES = 'MAP * ~NOTFOUND , EXCLUDE 127.0.0.1';
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const sha = (b: any) => createHash('sha256').update(b).digest('hex');
const SRC = readFileSync(ROOT + '/test-pages/multi-bp-case.js', 'utf8');
const LINES = SRC.split('\n');
const BP1_TEXT = 'var _0x6a2 = _0x51a0 + "|" + _0x6a1;';
const BP2_TEXT = 'var _0x6b2 = _0x51b0 + "|" + _0x6b1;';
const BP1 = LINES.findIndex((l) => l.trim() === BP1_TEXT);
const BP2 = LINES.findIndex((l) => l.trim() === BP2_TEXT);
const FE = 'devtools://devtools/bundled/';
const DM = `var sdk=await import('${FE}core/sdk/sdk.js');var tm=sdk.TargetManager.TargetManager.instance();var tg=tm.primaryPageTarget();var dm=tg&&tg.model(sdk.DebuggerModel.DebuggerModel);`;
const SHOW = (p: string) => `(async function(p){var m=await import('${FE}ui/legacy/legacy.js');var iv=m.InspectorView.InspectorView.instance();var id=iv.tabbedPane.tabIds().find(function(x){return x.indexOf(p)>=0});if(!id)return {error:'no tab '+p};await iv.showPanel(id);return {selected:iv.tabbedPane.selectedTabId}})(${JSON.stringify(p)})`;
const FE_STATE = `(async function(){${DM}var d=dm&&dm.debuggerPausedDetails();var top=d&&d.callFrames&&d.callFrames[0];var loc=top&&top.location();return {paused:!!(dm&&dm.isPaused()),top:top?{fn:top.functionName,line:loc.lineNumber,col:loc.columnNumber}:null}})()`;
const FE_RESUME = `(async function(){${DM}if(!dm)return {error:'no debugger model'};await dm.resume();return {ok:true}})()`;
const SET_BP = (url: string, line: number) => `(async function(url,line){var ws=await import('${FE}models/workspace/workspace.js');var u=ws.Workspace.WorkspaceImpl.instance().uiSourceCodes().find(function(x){return x.url()===url});if(!u)return {error:'uiSourceCode not found: '+url};var bpm=await import('${FE}models/breakpoints/breakpoints.js');var m=bpm.BreakpointManager.BreakpointManager.instance();var origin=(bpm.BreakpointManager.BreakpointOrigin||{}).USER_ACTION;await m.setBreakpoint(u,line,undefined,'',true,false,origin);return {ok:true}})(${JSON.stringify(url)},${line})`;
const PANES = `(function(){var rows=function(id){return [].map.call(document.querySelectorAll('#'+id+' .line-code'),function(e){return e.textContent}).join('\\n')};return {orig:rows('code-original'),rec:rows('code-recovered')}})()`;
const MARKS = `(() => { const one = (id) => { const pre = document.getElementById(id); const rows = pre.querySelectorAll('.code-row.pause-line'); const row = rows[0]; if (!row) return { count: 0 }; const pr = pre.getBoundingClientRect(); const rr = row.getBoundingClientRect(); return { count: rows.length, text: row.querySelector('.line-code').textContent.trim(), y: Math.round((rr.top - pr.top) * 10) / 10, visible: rr.top >= pr.top && rr.bottom <= pr.bottom, scrollTop: Math.round(pre.scrollTop) }; }; return { orig: one('code-original'), rec: one('code-recovered') }; })()`;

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
  if (BP1 < 0 || BP2 < 0) throw new Error('breakpoint lines not found');
  // 独立参考：在 node:vm 里运行同一份脚本
  const ref: any = {}; ref.window = ref;
  vm.createContext(ref);
  vm.runInContext(SRC, ref);
  const refResult = String(vm.runInContext('twoSteps()', ref));
  const out: any = { schema: 'ob-recover.q-multi-bp-accept/1', runNo: RUN_NO, startedAt: new Date().toISOString(), note: 'local controlled page (scripts/make-multi-bp-case.mts); no website access', dist: {}, page: sha(SRC), breakpoints: [BP1 + 1, BP2 + 1], vmReference: refResult, userActions: [], checks: [], steps: {} };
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
  const PROFILE = mkdtempSync((env.TEMP || ROOT) + '/ob-q-multi-bp-');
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

    // ① 用户：连接调试器，打开页面，选中目标脚本
    act('点「连接」');
    await pn(`document.getElementById('btn-rt-connect').click();1`);
    await until(async () => { const t = await pn(`document.getElementById('rt-debugger-status').textContent`); return typeof t === 'string' && t !== '未连接' && !/连接中/.test(t) ? t : null; }, 20000);
    act('打开受控页');
    await b.send('Page.navigate', { url: ORIGIN + '/multi-bp-case.html' }, pageSid);
    await until(async () => (await pn(`Array.from(document.querySelectorAll('#script-list li')).filter(li => li.title === ${JSON.stringify(JS)}).length`)) === 1 ? true : null, 20000);
    act('在脚本列表里选中 multi-bp-case.js');
    await pn(`(() => { const m = Array.from(document.querySelectorAll('#script-list li')).find(li => li.title === ${JSON.stringify(JS)}); if (m && !m.classList.contains('active')) m.click(); return 1; })()`);
    const analysed = await until(async () => { const r = await pn(`JSON.stringify(globalThis.__obRecoverPanel.resolveSelected())`); return typeof r === 'string' && /"kind":"ok"/.test(r) ? r : null; }, 60000, 500);
    check('选中脚本并完成静态分析', !!analysed, analysed);
    // 面板布局切到左右两栏（窄窗口默认可能是上下排列），便于看两栏同步
    for (let i = 0; i < 4; i++) {
      if ((await pn(`document.getElementById('code-panels').dataset.layout`)) === 'row') break;
      await pn(`[...document.querySelectorAll('input[name=layout-mode]')].find((r, i, a) => a[(a.findIndex((x) => x.checked) + 1) % a.length] === r).click();1`);
      await sleep(400);
    }

    // ② 用户：在 Sources 的 stepA、stepB 各下一个普通断点，操作页面
    act('在 Sources 第 ' + (BP1 + 1) + ' 行（stepA）和第 ' + (BP2 + 1) + ' 行（stepB）各下一个普通断点');
    out.steps.setBreakpoints = [await ev(dsid, SET_BP(JS, BP1)), await ev(dsid, SET_BP(JS, BP2))];
    await sleep(800);
    act('操作页面（调用 twoSteps）');
    await ev(pageSid, 'setTimeout(function () { window.twoSteps(); }, 0); 1', 5000);
    const p1 = await until(async () => { const s: any = await ev(dsid, FE_STATE, 5000); return s && s.paused && s.top && s.top.line === BP1 ? s : null; }, 15000, 100);
    check('页面停在第一个断点（stepA）', !!p1, p1);

    // ③ 用户：面板还在分析第一个断点时就按继续（像连续按 F8）
    await ev(dsid, SHOW('OB-Recover'));
    const BUSY = `({ busy: document.getElementById('btn-man-refresh').disabled, text: document.getElementById('man-result').textContent })`;
    let busy = await until(async () => { const r: any = await pn(BUSY); return r && r.busy === true ? r : null; }, 15000, 30);
    // RESUME_DELAY_MS：分析开始后再等一会儿才按继续（例如落在「验证与应用」阶段），覆盖不同的打断时机
    const delay = Number(env.RESUME_DELAY_MS || 0);
    if (busy && delay > 0) { await sleep(delay); busy = { ...(await pn(BUSY)), delayMs: delay }; if (busy && busy.busy !== true) busy = null; }
    out.steps.firstAnalysisWhenResumed = busy;
    act('面板还在分析第一个断点，在 Sources 点继续');
    await ev(dsid, FE_RESUME, 5000);
    check('按继续时第一个断点的自动分析还没结束（复现了「分析途中继续」）', !!busy && !String(busy.text).startsWith('断点命中后自动分析当前函数'), busy);
    const p2 = await until(async () => { const s: any = await ev(dsid, FE_STATE, 5000); return s && s.paused && s.top && s.top.line === BP2 ? s : null; }, 15000, 100);
    check('页面接着停在第二个断点（stepB）', !!p2, p2);
    // 暂停时 DevTools 会切到 Sources：像用户那样切回 OB-Recover 标签查看（这是查看，不是操作面板按钮）
    await ev(dsid, SHOW('OB-Recover'));
    await sleep(300);

    // ④ 之后用户不做任何操作，只看面板
    act('（不悬停、不点求值或应用按钮，只看面板）');
    const result = await until(async () => { const t = await pn(`document.getElementById('man-result').textContent`); return typeof t === 'string' && t.startsWith('断点命中后自动分析当前函数') && /_0x2c12\(475, "Yjs6"\)/.test(t) ? t : null; }, 40000, 300);
    out.steps.secondResult = result;
    if (!result) out.steps.secondResultActual = await pn(`document.getElementById('man-result').textContent`);
    check('第二个断点也被自动分析（无需点击）', !!result, String(result ?? out.steps.secondResultActual).slice(0, 600));
    check('第二个断点里的 (475,"Yjs6") 从缓存读到值', /✅ _0x2c12\(475, "Yjs6"\) → "/.test(String(result)), String(result).slice(0, 600));
    const panes = await until(async () => { const p: any = await pn(PANES); return p && typeof p.rec === 'string' && p.rec.split('\n').some((l: string) => /var _0x6b1 = "/.test(l)) ? p : null; }, 15000, 300);
    const lineOf = (text: string | undefined, key: string) => (text ? text.split('\n').find((l) => l.includes(key)) : undefined);
    const recB = lineOf(panes?.rec, 'var _0x6b1 =') ?? lineOf((await pn(PANES))?.rec, 'var _0x6b1 =');
    const recA = lineOf(panes?.rec, 'var _0x6a1 =') ?? lineOf((await pn(PANES))?.rec, 'var _0x6a1 =');
    const origB = lineOf(panes?.orig, 'var _0x6b1 =');
    out.steps.rightPane = { recA, recB, origB };
    check('右栏 stepB 自动显示解码值（第一个断点之后才执行的调用）', !!recB && /var _0x6b1 = "[^"]*";/.test(recB) && !recB.includes('_0x2c12(475'), recB);
    check('右栏 stepA 显示 "Signature"（第一个断点所在函数）', !!recA && recA.includes('var _0x6a1 = "Signature";'), recA);
    check('左栏保留原文 _0x2c12(475, "Yjs6")', !!origB && origB.includes('_0x2c12(475, "Yjs6")'), origB);
    const jump: any = await until(async () => { const j: any = await pn(MARKS); return j && j.orig && j.rec && j.orig.count === 1 && j.rec.count === 1 && j.orig.text === BP2_TEXT && j.rec.text === BP2_TEXT ? j : null; }, 10000, 300);
    out.steps.jump = jump ?? await pn(MARKS);
    check('两栏跳到第二个断点并标出（只标一行）', !!jump && jump.orig.visible && jump.rec.visible, out.steps.jump);
    const still: any = await ev(dsid, FE_STATE, 5000);
    check('自动分析之后页面仍停在第二个断点（何时继续由用户决定）', !!still && still.paused === true && still.top?.line === BP2, still);

    // ⑤ 断点跳转后用滚轮往回滚：两栏一样快（断点行在两栏里移动的距离相同）
    const syncPressed = await pn(`document.getElementById('btn-sync-scroll').getAttribute('aria-pressed')`);
    const wheel = async (sel: string, n: number, dy: number) => {
      const r: any = await pn(`(() => { const r = document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
      for (let i = 0; i < n; i++) { await b.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: r.x, y: r.y, deltaX: 0, deltaY: dy }, psid); await sleep(30); }
      await sleep(600);
    };
    const m0: any = await pn(MARKS);
    act('同步滚动开着，在左栏往回滚');
    await wheel('#code-original', 10, -120);
    const m1: any = await pn(MARKS);
    act('在右栏接着往回滚');
    await wheel('#code-recovered', 10, -120);
    const m2: any = await pn(MARKS);
    const d1 = m0?.orig && m1?.orig ? [Math.round((m1.orig.y - m0.orig.y) * 10) / 10, Math.round((m1.rec.y - m0.rec.y) * 10) / 10] : null;
    const d2 = m1?.orig && m2?.orig ? [Math.round((m2.orig.y - m1.orig.y) * 10) / 10, Math.round((m2.rec.y - m1.rec.y) * 10) / 10] : null;
    out.steps.scrollAfterJump = { syncPressed, m0, m1, m2, d1, d2 };
    check('断点跳转后滚左栏：断点行在两栏里移动的距离相同（相差 ≤ 2px）', syncPressed === 'true' && !!d1 && d1[0] > 500 && Math.abs(d1[0] - d1[1]) <= 2, { syncPressed, d1 });
    check('断点跳转后滚右栏：断点行在两栏里移动的距离相同（相差 ≤ 2px）', syncPressed === 'true' && !!d2 && d2[1] > 500 && Math.abs(d2[0] - d2[1]) <= 2, { syncPressed, d2 });
    if (env.SHOT_DIR) {
      const shot: any = await b.send('Page.captureScreenshot', { format: 'png' }, dsid);
      writeFileSync(env.SHOT_DIR + '/q-multi-bp-' + RUN_NO + '.png', Buffer.from(shot.data, 'base64'));
    }

    // ⑥ 用户：继续运行
    act('在 Sources 点继续运行');
    await ev(dsid, FE_RESUME, 5000);
    const res = await until(async () => { const r = await ev(pageSid, 'window.__twoResult', 3000); return typeof r === 'string' ? r : null; }, 10000);
    check('继续运行后页面结果与 node:vm 里运行同一份脚本一致（页面执行的仍是原始脚本）', res === refResult, { page: res, vm: refResult });
    const bValue = typeof res === 'string' ? res.split('#')[1]?.split('|')[1] : undefined;
    check('右栏 stepB 的值与页面运行时算出的值相同', !!recB && bValue !== undefined && recB.includes('var _0x6b1 = ' + JSON.stringify(bValue) + ';'), { recB, pageValue: bValue });
    const cleared = await until(async () => ((await pn(`document.querySelectorAll('.code-row.pause-line').length`)) === 0 ? true : null), 5000, 200);
    check('继续运行后断点行标记清除', cleared === true, cleared);
    out.steps.panelLog = await pn(`(() => { const el = document.getElementById('runtime-log'); return el ? el.textContent.slice(-3000) : null; })()`);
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
