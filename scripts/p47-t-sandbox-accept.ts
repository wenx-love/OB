// T 行（2026-11-29）· 沙箱预解码断点时还没执行到的调用：真实 Chromium 验收（本地受控页，不访问网站）。
// 运行：RUN_NO=… npx tsx scripts/p47-t-sandbox-accept.ts
// 正例 signature-case：case "5" 的 break 上方下断点。(475,"Yjs6") 在断点之后才执行，页面缓存里没有；
//   沙箱只运行切出的解码代码，先与断点时读到的运行时值核对一致，再补出它 → 右栏显示 "updateString" 并用虚线标出，左栏保留原文，页面结果不变。
// 反例 sandbox-mismatch-case：业务代码运行时把字符串数组再旋转一次，之后页面解出的值与沙箱不同 →
//   核对发现不一致，沙箱值整体作废，(475,"Yjs6") 保留原调用；页面结果不变。
// 用户操作只有：连接、选脚本、在 Sources 下普通断点、操作页面；断点命中后不点任何按钮，只看面板。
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
const OUT = ROOT + '/test/acceptance/p47-t-sandbox-run' + RUN_NO + '.json';
const CHROME = env.CHROME_PATH || 'C:/Users/Administrator/AppData/Local/Google/Chrome/Application/chrome.exe';
const PORT = 9500;
const HTTP = 8810;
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
const SANDBOX_MARKS = `(() => { const h = CSS.highlights.get('ob-sandbox'); return h ? [...h].map((r) => r.toString()) : []; })()`;

interface Scenario { page: string; bpText: string; trigger: string; resultVar: string; kind: 'fill' | 'too-few' | 'mismatch'; marker: string }
const SCENARIOS: Scenario[] = [
  // 正例：加载时执行了 800 多个归档里的解码调用，核对用的运行时值充足；断点在 stepA，stepB 的 (475,"Yjs6") 还没执行
  { page: 'multi-bp-case', bpText: 'var _0x6a2 = _0x51a0 + "|" + _0x6a1;', trigger: 'window.twoSteps()', resultVar: 'window.__twoResult', kind: 'fill', marker: '_0x2c11(732' },
  // 小页：断点前只解码过两个业务调用，核对用的运行时值不足 3 个，不采用沙箱
  { page: 'signature-case', bpText: 'var _0x31841d = _0x5d5442.sign() + "|" + _0x31598b;', trigger: 'window.nextPage()', resultVar: 'window.__signResult', kind: 'too-few', marker: '_0x29ae5c(732' },
  // 反例：业务代码运行时再旋转一次字符串数组，之后页面解出的值与沙箱不同
  { page: 'sandbox-mismatch-case', bpText: 'var _0x7b2 = _0x5c1 + "|" + _0x7b1;', trigger: 'window.stepRun()', resultVar: 'window.__stepResult', kind: 'mismatch', marker: '_0x2c(457' },
];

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
  const out: any = { schema: 'ob-recover.t-sandbox-accept/1', runNo: RUN_NO, startedAt: new Date().toISOString(), note: 'local controlled pages; no website access', dist: {}, userActions: [], checks: [], steps: {} };
  for (const f of ['background.js', 'devtools.js', 'panel.js', 'sandbox.js']) out.dist[f] = sha(readFileSync(DIST + '/' + f));
  const save = () => writeFileSync(OUT, JSON.stringify(out, null, 2));
  const check = (name: string, pass: boolean, actual: any) => { out.checks.push({ name, pass, actual }); console.log((pass ? 'PASS ' : 'FAIL ') + name + ' ' + JSON.stringify(actual).slice(0, 420)); save(); };
  const act = (what: string) => { out.userActions.push({ t: new Date().toISOString(), what }); save(); };
  save();
  const server = createServer((req: any, res: any) => {
    const name = String(req.url || '/').split('?')[0].replace(/^\/+/, '');
    const file = ROOT + '/test-pages/' + name;
    if (!/^(signature-case|sandbox-mismatch-case|multi-bp-case)\.(html|js)$/.test(name) || !existsSync(file)) { res.writeHead(404); res.end('nf'); return; }
    res.writeHead(200, { 'Content-Type': name.endsWith('.js') ? 'text/javascript' : 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(readFileSync(file));
  });
  await new Promise<void>((r, j) => { server.once('error', j); server.listen(HTTP, '127.0.0.1', r); });
  const PROFILE = mkdtempSync((env.TEMP || ROOT) + '/ob-t-sandbox-');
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
    await until(async () => { const t = await pn(`document.getElementById('rt-debugger-status').textContent`); return typeof t === 'string' && t !== '未连接' && !/连接中/.test(t) ? t : null; }, 20000);

    for (const sc of SCENARIOS) {
      const tag = sc.kind === 'fill' ? '正例' : sc.kind === 'too-few' ? '小页' : '反例';
      const JS = ORIGIN + '/' + sc.page + '.js';
      const SRC = readFileSync(ROOT + '/test-pages/' + sc.page + '.js', 'utf8');
      const BP = SRC.split('\n').findIndex((l) => l.trim() === sc.bpText);
      // 独立参考：在 node:vm 里运行同一份脚本得到页面结果
      const ref: any = {}; ref.window = ref;
      vm.createContext(ref);
      vm.runInContext(SRC, ref);
      const refResult = String(vm.runInContext(sc.trigger.replace('window.', ''), ref));
      const st: any = { page: sc.page, sha: sha(SRC), breakpointLine: BP + 1, vmReference: refResult };
      out.steps[sc.page] = st;
      await ev(dsid, REMOVE_BPS);
      act(tag + '：打开 ' + sc.page + ' 并选中脚本');
      await b.send('Page.navigate', { url: ORIGIN + '/' + sc.page + '.html' }, pageSid);
      await until(async () => (await pn(`Array.from(document.querySelectorAll('#script-list li')).filter(li => li.title === ${JSON.stringify(JS)}).length`)) === 1 ? true : null, 20000);
      await pn(`(() => { const m = Array.from(document.querySelectorAll('#script-list li')).find(li => li.title === ${JSON.stringify(JS)}); if (m && !m.classList.contains('active')) m.click(); return 1; })()`);
      const analysed = await until(async () => { const r = await pn(`JSON.stringify(globalThis.__obRecoverPanel.resolveSelected())`); return typeof r === 'string' && /"kind":"ok"/.test(r) ? r : null; }, 60000, 500);
      check(tag + '：选中脚本并完成静态分析', !!analysed && BP >= 0, { analysed, BP });
      act(tag + '：在 Sources 第 ' + (BP + 1) + ' 行下普通断点，操作页面');
      st.setBreakpoint = await ev(dsid, SET_BP(JS, BP));
      await sleep(800);
      await ev(pageSid, 'setTimeout(function () { ' + sc.trigger + '; }, 0); 1', 5000);
      const p1 = await until(async () => { const s: any = await ev(dsid, FE_STATE, 5000); return s && s.paused && s.top && s.top.line === BP ? s : null; }, 15000, 200);
      check(tag + '：页面停在用户的断点上', !!p1, p1);
      await ev(dsid, SHOW('OB-Recover'));
      act(tag + '：（不点任何按钮，只看面板）');
      const result = await until(async () => { const t = await pn(`document.getElementById('man-result').textContent`); return typeof t === 'string' && t.startsWith('断点命中后自动分析当前函数') && t.includes(sc.marker) ? t : null; }, 40000, 400);
      st.result = result;
      const sbLine = String(result ?? '').split('\n').find((l) => l.startsWith('沙箱预解码')) ?? null;
      st.sandboxLine = sbLine;
      await sleep(800);
      const panes: any = await pn(PANES);
      const marks: any = await pn(SANDBOX_MARKS);
      const lineOf = (text: string | undefined, key: string) => (text ? text.split('\n').find((l) => l.includes(key)) : undefined);
      if (sc.kind === 'fill') {
        const rec = lineOf(panes?.rec, 'var _0x6b1 =');
        const orig = lineOf(panes?.orig, 'var _0x6b1 =');
        const recA = lineOf(panes?.rec, 'var _0x6a1 =');
        st.right = rec; st.left = orig; st.rightA = recA; st.marks = marks;
        const m = /与 (\d+) 个运行时值核对一致，补出 (\d+) 个/.exec(String(sbLine));
        check('正例：沙箱预解码与运行时值核对一致（至少 3 个），补出还没执行过的调用', !!m && Number(m[1]) >= 3 && Number(m[2]) >= 1, sbLine);
        check('正例：断点之后才执行的 stepB 里 (475,"Yjs6") 在右栏显示 "updateString"', !!rec && rec.includes('var _0x6b1 = "updateString";'), rec);
        check('正例：这个值用虚线标出（来自沙箱）', Array.isArray(marks) && marks.includes('"updateString"'), marks);
        // 旋转数组的立即执行语句里的调用：旋转过程中每一圈返回不同的值，沙箱不补（只补业务代码里的调用）
        check('正例：只有业务代码里的调用来自沙箱；解码代码本身（旋转数组）里的调用不补，面板写明', Array.isArray(marks) && marks.length === 1 && /解码代码本身里的 \d+ 个不补/.test(String(sbLine)), { marks, sbLine });
        check('正例：左栏保留原调用 _0x2c12(475, "Yjs6")', !!orig && orig.includes('_0x2c12(475, "Yjs6")'), orig);
        check('正例：页面缓存里读到的 "Signature" 照常显示，且不标虚线（不是沙箱值）', !!recA && recA.includes('var _0x6a1 = "Signature";') && !marks.includes('"Signature"'), { recA, marks });
      } else if (sc.kind === 'too-few') {
        const rec = lineOf(panes?.rec, '_0x4e7f01 =');
        st.right = rec; st.marks = marks;
        check('小页：核对用的运行时值不足 3 个，不采用沙箱（面板写明原因）', !!sbLine && /沙箱预解码没有采用/.test(sbLine) && /至少要 3 个/.test(sbLine), sbLine);
        check('小页：(475,"Yjs6") 在右栏保留原调用，没有沙箱标记', !!rec && rec.includes('_0x29ae5c(475, "Yjs6")') && Array.isArray(marks) && marks.length === 0, { rec, marks });
      } else {
        const rec = lineOf(panes?.rec, 'var _0x7b3 =');
        st.right = rec; st.marks = marks;
        check('反例：沙箱值与运行时值核对不一致，整体作废（面板写明不一致的例子）', !!sbLine && /沙箱预解码不可信/.test(sbLine) && /个不一致/.test(sbLine), sbLine);
        check('反例：(475,"Yjs6") 在右栏保留原调用', !!rec && rec.includes('_0x2c(475, "Yjs6")'), rec);
        check('反例：右栏没有任何沙箱标记', Array.isArray(marks) && marks.length === 0, marks);
      }
      const still: any = await ev(dsid, FE_STATE, 5000);
      check(tag + '：分析之后页面仍停在断点上', !!still && still.paused === true && still.top?.line === BP, still);
      act(tag + '：在 Sources 点继续运行');
      await ev(dsid, FE_RESUME, 5000);
      const res = await until(async () => { const r = await ev(pageSid, sc.resultVar, 3000); return typeof r === 'string' ? r : null; }, 10000);
      check(tag + '：继续运行后页面结果与 node:vm 里运行同一份脚本一致（页面执行的仍是原始脚本）', res === refResult, { page: res, vm: refResult });
    }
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
