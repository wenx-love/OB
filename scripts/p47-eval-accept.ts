// 第 3 项（2026-11-29）· eval("…") 字符串里的代码：真实 Chromium 验收（本地受控页 test-pages/eval-case.*，scripts/make-eval-case.mts 生成；不访问网站）。
// 运行：RUN_NO=… npx tsx scripts/p47-eval-accept.ts
// 用户在 stepE 下普通断点；断点命中后不点任何按钮，只看面板：
//   右栏两处 eval 调用原样保留，后面各有一段注释显示字符串里的代码；加载时执行过的 (871,")VuD") 从页面缓存读出 "setPublicKey"，
//   断点之后才执行的 (457,"cR92") 来自已核对的沙箱；左栏不变；继续运行后页面结果与 node:vm 一致。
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
const OUT = ROOT + '/test/acceptance/p47-eval-run' + RUN_NO + '.json';
const CHROME = env.CHROME_PATH || 'C:/Users/Administrator/AppData/Local/Google/Chrome/Application/chrome.exe';
const PORT = 9502;
const HTTP = 8812;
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
  { page: 'eval-case', bpText: 'var _0x9c3 = _0x9c1 + "|" + window.__pk;', trigger: 'window.runE()', resultVar: 'window.__eResult', kind: 'fill', marker: '_0x2d(732' },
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
  const out: any = { schema: 'ob-recover.eval-accept/1', runNo: RUN_NO, startedAt: new Date().toISOString(), note: 'local controlled pages; no website access', dist: {}, userActions: [], checks: [], steps: {} };
  for (const f of ['background.js', 'devtools.js', 'panel.js', 'sandbox.js']) out.dist[f] = sha(readFileSync(DIST + '/' + f));
  const save = () => writeFileSync(OUT, JSON.stringify(out, null, 2));
  const check = (name: string, pass: boolean, actual: any) => { out.checks.push({ name, pass, actual }); console.log((pass ? 'PASS ' : 'FAIL ') + name + ' ' + JSON.stringify(actual).slice(0, 420)); save(); };
  const act = (what: string) => { out.userActions.push({ t: new Date().toISOString(), what }); save(); };
  save();
  const server = createServer((req: any, res: any) => {
    const name = String(req.url || '/').split('?')[0].replace(/^\/+/, '');
    const file = ROOT + '/test-pages/' + name;
    if (!/^(eval-case)\.(html|js)$/.test(name) || !existsSync(file)) { res.writeHead(404); res.end('nf'); return; }
    res.writeHead(200, { 'Content-Type': name.endsWith('.js') ? 'text/javascript' : 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(readFileSync(file));
  });
  await new Promise<void>((r, j) => { server.once('error', j); server.listen(HTTP, '127.0.0.1', r); });
  const PROFILE = mkdtempSync((env.TEMP || ROOT) + '/ob-eval-');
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
      {
        const evLine = String(result ?? '').split('\n').find((l) => l.startsWith('eval 字符串里的解码调用')) ?? null;
        st.evalLine = evLine;
        const rec = String(panes?.rec ?? '');
        const orig = String(panes?.orig ?? '');
        st.rightEval = rec.split('\n').filter((l) => /eval|setPublicKey|_0x661125|_0x3e3ec9|xedRz/.test(l)).slice(0, 20);
        check('面板写明 eval 字符串里的解码调用：2 个，1 个从页面缓存读出，1 个来自已核对的沙箱', !!evLine && /2 个，1 个从页面缓存读出，1 个来自已核对的沙箱/.test(evLine), { evLine, sbLine });
        const EVAL1 = 'eval("var _0x3e3ec9 = _0x28f994;_0x4f6d27[_0x3e3ec9(871, \')VuD\')](_0x41fe9b);")';
        const EVAL2 = 'eval("var _0x661125 = _0x28f994; _0x661125(457, \'cR92\')")';
        check('右栏两处 eval 调用原样保留（字符串不变）', rec.includes(EVAL1) && rec.includes(EVAL2), st.rightEval);
        check('加载时执行过的 eval：注释里 (871,")VuD") 还原成 "setPublicKey"，注明来自页面缓存', /eval 执行的代码（还原 1 处解码调用：页面缓存 1）/.test(rec) && (rec.includes('_0x4f6d27["setPublicKey"](_0x41fe9b)') || rec.includes('_0x4f6d27.setPublicKey(_0x41fe9b)')), st.rightEval);
        check('断点之后才执行的 eval：注释里 (457,"cR92") 还原成沙箱值 "xedRz"，注明来自沙箱', /eval 执行的代码（还原 1 处解码调用：沙箱 1）/.test(rec) && rec.includes('"xedRz"'), st.rightEval);
        check('左栏原文里没有这些注释', !/eval 执行的代码/.test(orig), null);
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
