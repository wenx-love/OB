// Phase 6 验收（2026-11-29）：断点处说明这一次调用走了哪个分支（结构确定，或在断点处只读地重求还原后的条件、证明变量没变过）。
// 条件写成真实站点那样：经对象映射里的代理函数比较，成员名本身是解码调用。真实 DevTools 中按用户流程：先连接，再打开页面，
// 在 Sources 的 var _0x3c30f0 = !![]; 下普通断点，不点面板按钮；两次触发分别走明文（else）与加密（if）分支。
// 检查：结果区的分支走向（位置、条件、条件变量在断点处的值）、两栏没走的行变暗、分支行尾写走向、断点之后的行不标、继续运行后清除、页面结果不变。
// 受控页 test-pages/branch-case（scripts/make-branch-case.mts 生成），本地服务器，不访问任何网站。
// 运行：RUN_NO=<编号> npx tsx scripts/p47-y-branch-accept.ts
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
const OUT = ROOT + '/test/acceptance/p47-y-branch-run' + RUN_NO + '.json';
const CHROME = env.CHROME_PATH || 'C:/Users/Administrator/AppData/Local/Google/Chrome/Application/chrome.exe';
const PORT = 9504;
const HTTP = 8814;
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
  { page: 'semantic-case', bpText: 'return { body: _0x7a, trace: _0x9d, key: _0x5a1 };', trigger: 'window.runS()', resultVar: 'window.__sResult', kind: 'fill', marker: '变量语义命名' },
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
  const out: any = { schema: 'ob-recover.branch-accept/1', runNo: RUN_NO, startedAt: new Date().toISOString(), note: 'local controlled pages; no website access', dist: {}, userActions: [], checks: [], steps: {} };
  for (const f of ['background.js', 'devtools.js', 'panel.js', 'sandbox.js']) out.dist[f] = sha(readFileSync(DIST + '/' + f));
  const save = () => writeFileSync(OUT, JSON.stringify(out, null, 2));
  const check = (name: string, pass: boolean, actual: any) => { out.checks.push({ name, pass, actual }); console.log((pass ? 'PASS ' : 'FAIL ') + name + ' ' + JSON.stringify(actual).slice(0, 420)); save(); };
  const act = (what: string) => { out.userActions.push({ t: new Date().toISOString(), what }); save(); };
  save();
  // 页面发出的业务请求：只记字段名与签名的形状（受控页的值，不是网站数据）
  const received: any[] = [];
  const server = createServer((req: any, res: any) => {
    const name = String(req.url || '/').split('?')[0].replace(/^\/+/, '');
    if (req.method === 'POST' && name === 'api/GetPageList') {
      let body = '';
      req.on('data', (c: any) => { body += c; });
      req.on('end', () => {
        let j: any = null;
        try { j = JSON.parse(body); } catch { /* keep null */ }
        received.push({ url: req.url, guest: req.headers['app-guestid'], trace: req.headers['x-trace'], json: j });
        res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify({ ok: true, keys: j ? Object.keys(j) : [] }));
      });
      return;
    }
    const file = ROOT + '/test-pages/' + name;
    if (!/^(branch-case)\.(html|js)$/.test(name) || !existsSync(file)) { res.writeHead(404); res.end('nf'); return; }
    res.writeHead(200, { 'Content-Type': name.endsWith('.js') ? 'text/javascript' : 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(readFileSync(file));
  });
  await new Promise<void>((r, j) => { server.once('error', j); server.listen(HTTP, '127.0.0.1', r); });
  const PROFILE = mkdtempSync((env.TEMP || ROOT) + '/ob-br-');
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

    {
      const page = 'branch-case';
      const JS = ORIGIN + '/' + page + '.js';
      const SRC = readFileSync(ROOT + '/test-pages/' + page + '.js', 'utf8');
      const BP = SRC.split('\n').findIndex((l) => l.trim() === 'var _0x3c30f0 = !![];');
      const ref: any = {}; ref.window = ref;
      vm.createContext(ref);
      vm.runInContext(SRC, ref);
      const refPlain = String(vm.runInContext('runB(false)', ref));
      const refEnc = String(vm.runInContext('runB(true)', ref));
      const st: any = { page, sha: sha(SRC), breakpointLine: BP + 1 };
      out.steps[page] = st;
      await ev(dsid, REMOVE_BPS);
      act('已连接；打开 ' + page + ' 并选中脚本');
      await b.send('Page.navigate', { url: ORIGIN + '/' + page + '.html' }, pageSid);
      await until(async () => (await pn("Array.from(document.querySelectorAll('#script-list li')).filter(li => li.title === " + JSON.stringify(JS) + ").length")) === 1 ? true : null, 20000);
      await pn("(() => { const m = Array.from(document.querySelectorAll('#script-list li')).find(li => li.title === " + JSON.stringify(JS) + "); if (m && !m.classList.contains('active')) m.click(); return 1; })()");
      const analysed = await until(async () => { const r = await pn('JSON.stringify(globalThis.__obRecoverPanel.resolveSelected())'); return typeof r === 'string' && /"kind":"ok"/.test(r) ? r : null; }, 60000, 500);
      check('选中脚本并完成静态分析', !!analysed && BP >= 0, { analysed, BP });
      act('在 Sources 第 ' + (BP + 1) + ' 行下普通断点');
      st.setBreakpoint = await ev(dsid, SET_BP(JS, BP));
      await sleep(800);
      // 两栏每一行：代码、是否变暗、行尾说明
      const ROWS = "(() => { const pick = (id) => [...document.querySelectorAll('#' + id + ' tr.code-row')].map((tr) => ({ code: (tr.querySelector('td.line-code')?.textContent || '').trim(), skip: tr.classList.contains('cov-skip'), tail: tr.querySelector('td.line-code')?.getAttribute('data-inline') || '' })); return { left: pick('code-original'), right: pick('code-recovered') }; })()";
      const runOnce = async (tag: string, trigger: string, want: { route: RegExp; logical: RegExp; dimRe: RegExp; litRe: RegExp }, refResult: string) => {
        // 清掉上一次断点的结果文字，下面只等这一次的分析
        await pn("(() => { const e = document.getElementById('man-result'); if (e) e.textContent = ''; return 1; })()");
        act(tag + '：操作页面（' + trigger + '）');
        await ev(pageSid, 'setTimeout(function () { ' + trigger + '; }, 0); 1', 5000);
        const p1 = await until(async () => { const s: any = await ev(dsid, FE_STATE, 5000); return s && s.paused && s.top && s.top.line === BP ? s : null; }, 15000, 200);
        check(tag + '：页面停在用户的断点上', !!p1, p1);
        await ev(dsid, SHOW('OB-Recover'));
        act(tag + '：（不点任何按钮，只看面板）');
        const result = await until(async () => { const t = await pn("document.getElementById('man-result').textContent"); return typeof t === 'string' && t.startsWith('断点命中后自动分析当前函数') && t.includes('分支走向') ? t : null; }, 40000, 400);
        const brLines = String(result ?? '').split('\n').filter((l) => /分支走向| if \(| logical /.test(l));
        st[tag] = { brLines, result };
        check(tag + '：结果区写明分支走向：原文位置、原文条件、走了哪边及依据（条件在断点处的值、变量此后没变过），以及条件里的变量在断点处的值', brLines.some((l) => /^ {2}L\d+:\d+ if \(!_0x2e25c3 && _0x27a7e9\[_0x28b023\(624, "rJMh"\)\]\(_0x33c494, 0\)\) → /.test(l) && want.route.test(l) && /条件里的变量（断点处的值）：/.test(l) && /_0x33c494 = 2/.test(l)), brLines);
        check(tag + '：当语句用的 && 也说明右边执行了没有', brLines.some((l) => / logical \(_0x2e25c3\) → /.test(l) && want.logical.test(l)), brLines);
        await sleep(600);
        const rows: any = await pn(ROWS);
        st[tag].rows = { left: rows.left.filter((r: any) => r.skip || r.tail.includes('⑂')).slice(0, 12), right: rows.right.filter((r: any) => r.skip || r.tail.includes('⑂')).slice(0, 12) };
        for (const side of ['left', 'right'] as const) {
          const list: any[] = rows[side];
          const ifRow = list.find((r) => /^if \(!_0x2e25c3 && /.test(r.code));
          const dim = list.find((r) => want.dimRe.test(r.code));
          const lit = list.find((r) => want.litRe.test(r.code));
          const after = list.find((r) => /^return \{/.test(r.code));
          check(tag + '：' + (side === 'left' ? '左栏' : '右栏') + '：if 行行尾写走向；这次没走的那一边变暗，走的那一边不暗；断点之后的 return 不标', !!ifRow && want.route.test(ifRow.tail) && ifRow.tail.startsWith('⑂ ') && !!dim && dim.skip && !!lit && !lit.skip && !!after && !after.skip, { ifRow, dim, lit, after });
        }
        const panes: any = await pn(PANES);
        check(tag + '：走向说明不进代码文本（复制、搜索拿到的仍是代码）', !String(panes?.rec ?? '').includes('⑂') && !String(panes?.orig ?? '').includes('⑂'), null);
        act(tag + '：在 Sources 点继续运行');
        await ev(dsid, FE_RESUME, 5000);
        const res = await until(async () => { const r = await ev(pageSid, 'window.__bResult', 3000); return typeof r === 'string' ? r : null; }, 10000);
        const cleared = await until(async () => { const n = await pn("document.querySelectorAll('tr.code-row.cov-skip, td.line-code[data-inline]').length"); return n === 0 ? 'cleared' : null; }, 5000, 200);
        check(tag + '：继续运行后变暗和行尾说明清除', cleared === 'cleared', cleared);
        check(tag + '：页面结果与 node:vm 运行原始脚本一致（页面执行的仍是原始脚本）', res === refResult, { page: res, vm: refResult });
        await ev(pageSid, 'window.__bResult = undefined; 1', 3000);
      };
      await runOnce('第一次（明文）', 'window.runB(false)', { route: /走了 else（条件里的 !_0x2e25c3 在断点处为 false，整个 && 条件因此为 false；它用到的变量此后没变过）/, logical: /&& 右边执行了（条件在断点处为 true/, dimRe: /JSON\.stringify\(/, litRe: /\.Ver = "2026\.10\.21\.1"/ }, refPlain);
      await runOnce('第二次（加密）', 'window.runB(true)', { route: /走了 if（条件在断点处为 true，条件里的变量此后没变过）/, logical: /&& 右边没执行（短路）（条件在断点处为 false/, dimRe: /\.Ver = "2026\.10\.21\.1"/, litRe: /JSON\.stringify\(/ }, refEnc);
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
