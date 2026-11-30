// 定值显示验收（2026-11-29 用户：「_0x528173 不是定值吗？哪些是定值显示出来，太长用省略号，点一下上方出现完整的值」）。
// 真实 DevTools：在受控页 crypto-case（仿 qccqcc 解密函数 _0x2a5b01）的 return 一行下普通断点，不点面板按钮；
// 检查两栏出现 key / iv 文本的每一行行尾显示「= 值（定值）」，长的用省略号；点行尾在上方弹出完整值；继续运行后仍显示；页面结果不变。
// 运行：RUN_NO=<编号> npx tsx scripts/p47-k-const-accept.ts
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
const OUT = ROOT + '/test/acceptance/p47-k-const-run' + RUN_NO + '.json';
const CHROME = env.CHROME_PATH || 'C:/Users/Administrator/AppData/Local/Google/Chrome/Application/chrome.exe';
const PORT = 9505;
const HTTP = 8815;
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
  const out: any = { schema: 'ob-recover.const-accept/1', runNo: RUN_NO, startedAt: new Date().toISOString(), note: 'local controlled pages; no website access', dist: {}, userActions: [], checks: [], steps: {} };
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
    if (!/^(crypto-case|crypto-obf-case)\.(html|js)$/.test(name) || !existsSync(file)) { res.writeHead(404); res.end('nf'); return; }
    res.writeHead(200, { 'Content-Type': name.endsWith('.js') ? 'text/javascript' : 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(readFileSync(file));
  });
  await new Promise<void>((r, j) => { server.once('error', j); server.listen(HTTP, '127.0.0.1', r); });
  const PROFILE = mkdtempSync((env.TEMP || ROOT) + '/ob-kc-');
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
      const page = 'crypto-case';
      const JS = ORIGIN + '/' + page + '.js';
      const SRC = readFileSync(ROOT + '/test-pages/' + page + '.js', 'utf8');
      const BP = SRC.split('\n').findIndex((l) => l.trim() === 'return _0x23c803.toString(CryptoJS.enc.Utf8);');
      const ref: any = {}; ref.window = ref;
      vm.createContext(ref);
      vm.runInContext(SRC, ref);
      const refResult = String(vm.runInContext('runC()', ref));
      const st: any = { page, sha: sha(SRC), breakpointLine: BP + 1 };
      out.steps[page] = st;
      await ev(dsid, REMOVE_BPS);
      act('已连接；打开 ' + page + ' 并选中脚本');
      await b.send('Page.navigate', { url: ORIGIN + '/' + page + '.html' }, pageSid);
      await until(async () => (await pn("Array.from(document.querySelectorAll('#script-list li')).filter(li => li.title === " + JSON.stringify(JS) + ").length")) === 1 ? true : null, 20000);
      await pn("(() => { const m = Array.from(document.querySelectorAll('#script-list li')).find(li => li.title === " + JSON.stringify(JS) + "); if (m && !m.classList.contains('active')) m.click(); return 1; })()");
      const analysed = await until(async () => { const r = await pn('JSON.stringify(globalThis.__obRecoverPanel.resolveSelected())'); return typeof r === 'string' && /"kind":"ok"/.test(r) ? r : null; }, 60000, 500);
      // 这个受控页没有混淆解码器，断点不会自动应用：按用户操作点「还原」生成右栏
      act('点「还原」');
      await until(async () => (await pn("!document.getElementById('btn-recover').disabled")) === true ? true : null, 20000, 300);
      const rb: any = await pn("(() => { const r = document.getElementById('btn-recover').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()");
      await b.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: rb.x, y: rb.y, button: 'left', buttons: 1, clickCount: 1 }, psid);
      await b.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: rb.x, y: rb.y, button: 'left', buttons: 0, clickCount: 1 }, psid);
      const cs0: any = await until(async () => { const r: any = await pn('globalThis.__obRecoverPanel.constState()'); return r && r.consts.length ? r : null; }, 20000, 400);
      check('选中脚本后还原视图认出加密相关的定值（key 文本、iv 文本），断点前还没有值', !!analysed && BP >= 0 && !!cs0 && cs0.consts.some((c: any) => c.original === '_0x528173' && c.name === 'keyText') && cs0.consts.some((c: any) => c.original === '_0x33afe2' && c.name === 'ivText') && cs0.known === 0, { analysed, cs0 });
      act('在 Sources 第 ' + (BP + 1) + ' 行下普通断点，操作页面');
      st.setBreakpoint = await ev(dsid, SET_BP(JS, BP));
      await sleep(800);
      await ev(pageSid, 'setTimeout(function () { window.runC(); }, 0); 1', 5000);
      const p1 = await until(async () => { const s: any = await ev(dsid, FE_STATE, 5000); return s && s.paused && s.top && s.top.line === BP ? s : null; }, 15000, 200);
      check('页面停在用户的断点上', !!p1, p1);
      await ev(dsid, SHOW('OB-Recover'));
      act('（不点任何按钮，只看面板）');
      const TAILS = "(() => { const pick = (id) => [...document.querySelectorAll('#' + id + ' td.line-code[data-inline]')].map((td) => ({ code: td.textContent.trim().slice(0, 70), tail: td.getAttribute('data-inline') })).filter((x) => x.tail.includes('（定值）')); return { left: pick('code-original'), right: pick('code-recovered') }; })()";
      const t1: any = await until(async () => { const r: any = await pn(TAILS); return r && r.right.length >= 2 && r.left.length >= 2 ? r : null; }, 20000, 400);
      st.paused = t1;
      const KEY = 'k16-fixed-key-from-config-0123456789';
      const keyShort = JSON.stringify(KEY.slice(0, 28)).slice(0, -1) + '…"';
      const has = (list: any[], codeRe: RegExp, tail: string) => Array.isArray(list) && list.some((x) => codeRe.test(x.code) && x.tail.includes(tail));
      check('断点时两栏的定值显示：右栏声明行行尾 keyText = 值（太长用省略号），左栏出现 _0x528173 的行行尾都显示', !!t1 && has(t1.right, /^var keyText = /, 'keyText = ' + keyShort + '（定值）') && has(t1.left, /_0x528173 = \[/, '_0x528173 = ' + keyShort + '（定值）') && has(t1.left, /CryptoJS\.enc\.Utf8\.parse\(_0x528173\)/, '_0x528173 = ' + keyShort + '（定值）'), t1);
      // 用户：「定值能直接替换掉吗」——右栏读取定值的地方直接换成值（断点读到值后右栏重算）
      const recFixed: any = await until(async () => { const pz: any = await pn(PANES); const r = String(pz?.rec ?? ''); return r.includes('CryptoJS.enc.Utf8.parse(' + JSON.stringify(KEY) + ')') ? r : null; }, 15000, 400);
      const R0 = String(recFixed ?? '');
      st.replaced = R0.split('\n').filter((l) => /Utf8\.parse\(|var keyText|ivText =/.test(l)).map((l) => l.trim().slice(0, 140));
      check('右栏把读取定值的地方直接换成值（parse("k16-…") 与 parse("iv16-…")），声明 var keyText = … 保留', !!recFixed && R0.includes('CryptoJS.enc.Utf8.parse("iv16-fixed-iv-xx")') && /var keyText = \["k16-fixed-key"/.test(R0) && !/parse\(keyText\)|parse\(ivText\)/.test(R0), st.replaced);
      check('短的定值（iv 文本 16 个字符）完整显示，不加省略号', !!t1 && has(t1.right, /^ivText = /, 'ivText = "iv16-fixed-iv-xx"（定值）'), t1 && t1.right);
      // 点右栏 key 那一行行尾的说明：上方弹出完整值
      // 等断点分析结束（结束时会把两栏跳回断点行、横向滚回最左），再把那一行放进可视区（直接设滚动位置，不用 scrollIntoView 触发同步），量完立刻点
      await sleep(1500);
      const pos: any = await pn("(() => { const td = [...document.querySelectorAll('#code-recovered td.line-code[data-inline]')].find((t) => /^\\s*var keyText = /.test(t.textContent)); const pre = document.getElementById('code-recovered'); const pr = pre.getBoundingClientRect(); pre.scrollTop += td.getBoundingClientRect().top - pr.top - 120; const r = document.createRange(); r.selectNodeContents(td); let rr = r.getBoundingClientRect(); if (rr.right + 80 > pr.right) { pre.scrollLeft += rr.right + 80 - pr.right + 20; rr = r.getBoundingClientRect(); } const tr = td.getBoundingClientRect(); return { x: rr.right + 30, y: tr.top + tr.height / 2, rowTop: tr.top }; })()");

      await b.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: pos.x, y: pos.y, buttons: 0 }, psid);
      await b.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: pos.x, y: pos.y, button: 'left', buttons: 1, clickCount: 1 }, psid);
      await b.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: pos.x, y: pos.y, button: 'left', buttons: 0, clickCount: 1 }, psid);
      await sleep(300);
      const pop: any = await pn("(() => { const p = document.querySelector('.const-full'); const r = p.getBoundingClientRect(); return { hidden: p.hidden, text: p.textContent, bottom: r.bottom }; })()");
      st.popup = { pos, pop };
      check('点行尾的定值说明，在这一行上方弹出完整的值（含原名）', !pop.hidden && pop.text.includes('keyText（原名 _0x528173） = ' + JSON.stringify(KEY)) && pop.bottom <= pos.rowTop + 1, st.popup);
      await b.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: pos.x - 300, y: pos.y + 60, button: 'left', buttons: 1, clickCount: 1 }, psid);
      await b.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: pos.x - 300, y: pos.y + 60, button: 'left', buttons: 0, clickCount: 1 }, psid);
      await sleep(200);
      check('点别处关闭弹出的完整值', await pn("document.querySelector('.const-full').hidden") === true, null);
      const panes: any = await pn(PANES);
      check('定值说明不进代码文本（复制、搜索拿到的仍是代码）', !String(panes?.rec ?? '').includes('（定值）') && !String(panes?.orig ?? '').includes('（定值）'), null);
      act('在 Sources 点继续运行');
      await ev(dsid, FE_RESUME, 5000);
      const res = await until(async () => { const r = await ev(pageSid, 'window.__cResult', 3000); return typeof r === 'string' ? r : null; }, 10000);
      await sleep(600);
      const t2: any = await pn(TAILS);
      st.resumed = t2;
      check('继续运行后定值仍显示（定值在整个页面期间不变），右栏仍是换成值的写法', !!t2 && has(t2.right, /^var keyText = /, 'keyText = ' + keyShort + '（定值）') && has(t2.left, /CryptoJS\.enc\.Utf8\.parse\(_0x528173\)/, '（定值）') && String((await pn(PANES))?.rec ?? '').includes('CryptoJS.enc.Utf8.parse(' + JSON.stringify(KEY) + ')'), t2);
      check('页面结果与 node:vm 运行原始脚本一致（页面执行的仍是原始脚本）', res === refResult, { page: res, vm: refResult });
    }

    {
      // User 2026-11-30: the CryptoJS member chain itself is obfuscated, so the
      // fixed key/iv names are not visible until the decoder calls are replaced.
      // The breakpoint must show the values without clicking the recover button.
      const page = 'crypto-obf-case';
      const JS = ORIGIN + '/' + page + '.js';
      const SRC = readFileSync(ROOT + '/test-pages/' + page + '.js', 'utf8');
      const BP = SRC.split('\n').findIndex((l) => l.trim() === 'return _0x23c803.toString(CryptoJS.enc.Utf8);');
      const ref: any = {}; ref.window = ref;
      vm.createContext(ref);
      vm.runInContext(SRC, ref);
      const refResult = String(vm.runInContext('runC()', ref));
      const st: any = { page, sha: sha(SRC), breakpointLine: BP + 1 };
      out.steps[page] = st;
      await ev(dsid, REMOVE_BPS);
      act('打开混淆的加密库受控页 ' + page + ' 并选中脚本');
      await b.send('Page.navigate', { url: ORIGIN + '/' + page + '.html' }, pageSid);
      await until(async () => (await pn("Array.from(document.querySelectorAll('#script-list li')).filter(li => li.title === " + JSON.stringify(JS) + ").length")) === 1 ? true : null, 20000);
      await pn("(() => { const m = Array.from(document.querySelectorAll('#script-list li')).find(li => li.title === " + JSON.stringify(JS) + "); if (m && !m.classList.contains('active')) m.click(); return 1; })()");
      const analysed = await until(async () => { const r = await pn('JSON.stringify(globalThis.__obRecoverPanel.resolveSelected())'); return typeof r === 'string' && /"kind":"ok"/.test(r) ? r : null; }, 60000, 500);
      const decoded = await until(async () => {
        const names = await pn("Array.from(document.querySelectorAll('#decoder-list .decoder-name')).map((x) => x.textContent).join('|')");
        return typeof names === 'string' && names.indexOf('_0x3b2e') >= 0 ? names : null;
      }, 30000, 400);
      check('混淆的加密库受控页识别出字符串解码函数 _0x3b2e', !!analysed && !!decoded, { analysed, decoded });
      // Build the right pane before the breakpoint, as in the user's report: the
      // breakpoint itself must update it without another button click.
      act('先点还原生成右栏（断点后不再点按钮）');
      await until(async () => (await pn("!document.getElementById('btn-recover').disabled")) === true ? true : null, 20000, 300);
      const rb0: any = await pn("(() => { const r = document.getElementById('btn-recover').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()");
      await b.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: rb0.x, y: rb0.y, button: 'left', buttons: 1, clickCount: 1 }, psid);
      await b.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: rb0.x, y: rb0.y, button: 'left', buttons: 0, clickCount: 1 }, psid);
      const csBefore: any = await until(async () => { const r: any = await pn('globalThis.__obRecoverPanel.constState()'); return r && Array.isArray(r.consts) ? r : null; }, 20000, 400);
      st.before = { consts: csBefore };
      act('在 Sources 第 ' + (BP + 1) + ' 行下普通断点，操作页面（断点后不点还原）');
      st.setBreakpoint = await ev(dsid, SET_BP(JS, BP));
      await sleep(800);
      await ev(pageSid, 'setTimeout(function () { window.runC(); }, 0); 1', 5000);
      const p2 = await until(async () => { const s: any = await ev(dsid, FE_STATE, 5000); return s && s.paused && s.top && s.top.line === BP ? s : null; }, 15000, 200);
      check('混淆页停在用户的断点上', !!p2, p2);
      await ev(dsid, SHOW('OB-Recover'));
      await sleep(2500);
      const diag = await pn("({ info: document.getElementById('man-info')?.textContent, mode: document.getElementById('man-mode')?.value, auto: document.getElementById('man-auto')?.checked, cap: document.getElementById('cap-status')?.textContent, capActive: !document.getElementById('btn-cap-stop')?.disabled, consts: globalThis.__obRecoverPanel?.constState?.(), result: document.getElementById('man-result')?.textContent?.slice(0, 1200), records: document.getElementById('man-records')?.textContent?.slice(0, 800), rec: (document.getElementById('code-recovered')?.textContent || '').slice(0, 240) })");
      st.diag = diag;
      console.log('DIAG crypto-obf-case ' + JSON.stringify(diag).slice(0, 1000));
      act('断点命中后不点还原按钮，等右栏自动刷新');
      const KEY = 'k16-fixed-key-from-config-0123456789';
      const IV = 'iv16-fixed-iv-xx';
      const rec = await until(async () => {
        const pz: any = await pn(PANES);
        const text = String(pz?.rec ?? '');
        return text.indexOf('parse(' + JSON.stringify(KEY) + ')') >= 0 && text.indexOf('parse(' + JSON.stringify(IV) + ')') >= 0 ? text : null;
      }, 30000, 500);
      const R = String(rec ?? '');
      st.auto = { replaced: R.split('\n').filter((l) => /parse\(|keyText|ivText/.test(l)).map((l) => l.trim().slice(0, 160)) };
      check('不点还原按钮，断点命中后右栏自动把混淆的 CryptoJS 调用换成值（key / iv）', !!rec && R.indexOf('parse(' + JSON.stringify(KEY) + ')') >= 0 && R.indexOf('parse(' + JSON.stringify(IV) + ')') >= 0 && R.indexOf('parse(_0x528173)') < 0 && R.indexOf('parse(_0x33afe2)') < 0, st.auto);
      const t2: any = await pn("(() => { const pick = (id) => [...document.querySelectorAll('#' + id + ' td.line-code[data-inline]')].map((td) => ({ code: td.textContent.trim().slice(0, 70), tail: td.getAttribute('data-inline') })).filter((x) => x.tail.includes('（定值）')); return { left: pick('code-original'), right: pick('code-recovered') }; })()");
      st.paused = t2;
      check('混淆页断点时两栏的定值说明仍在', !!t2 && Array.isArray(t2.right) && t2.right.length >= 2 && Array.isArray(t2.left) && t2.left.length >= 2, t2);
      act('继续运行，检查页面结果');
      await ev(dsid, FE_RESUME, 5000);
      const res = await until(async () => { const r = await ev(pageSid, 'window.__cResult', 3000); return typeof r === 'string' ? r : null; }, 10000);
      check('混淆页页面结果与 node:vm 原始脚本一致', res === refResult, { page: res, vm: refResult });
    }

    {
      // 2026-11-30 setting page: clearing this site's cache must survive the
      // 1-second delayed save and must leave other origins' keys untouched.
      const page = 'crypto-obf-case';
      const JS = ORIGIN + '/' + page + '.js';
      const SRC = readFileSync(ROOT + '/test-pages/' + page + '.js', 'utf8');
      const BP = SRC.split('\n').findIndex((l) => l.trim() === 'return _0x23c803.toString(CryptoJS.enc.Utf8);');
      const storage = async () => await pn("new Promise(function (resolve) { chrome.storage.local.get(null, function (v) { resolve(v); }); })");
      const other = 'http://cache-other.test:9999';
      const otherKey = 'ob_recover_scripts_' + other;
      const pickOther = 'ob_recover_last_pick_' + other;
      const currentPick = 'ob_recover_last_pick_' + ORIGIN;
      await pn("new Promise(function (resolve) { chrome.storage.local.set({ " + JSON.stringify(otherKey) + ": { scripts: [{ url: 'other' }], ts: Date.now() }, " + JSON.stringify(pickOther) + ": { url: 'other', ts: Date.now() }, " + JSON.stringify(currentPick) + ": { url: " + JSON.stringify(JS) + ", ts: Date.now() } }, function () { resolve(1); }); })");
      await sleep(2200);
      const before: any = await storage();
      const currentKeys = Object.keys(before).filter((k: string) => /ob_recover_(scripts|last_pick)_http:\/\/127\.0\.0\.1:8815$/.test(k));
      const msgBefore = await pn("document.getElementById('code-recovered')?.textContent || ''");
      act('点一次清理按钮（应只进入确认态）');
      await pn("document.getElementById('btn-clear-site-cache').click();1");
      const label1 = await pn("document.getElementById('btn-clear-site-cache').textContent");
      const afterOne: any = await storage();
      check('清理按钮第一次只进入确认态，缓存键仍存在', label1 === '再点一次确认清理' && currentKeys.length === 2 && currentKeys.every((k: string) => Object.prototype.hasOwnProperty.call(afterOne, k)), { label1, currentKeys, keys: Object.keys(afterOne).filter((k: string) => k.indexOf('127.0.0.1:8815') >= 0) });
      act('再点一次确认清理');
      await pn("document.getElementById('btn-clear-site-cache').click();1");
      await until(async () => (await pn("document.getElementById('btn-clear-site-cache').disabled")) === false ? true : null, 15000, 250);
      const afterTwo: any = await storage();
      const label2 = await pn("document.getElementById('btn-clear-site-cache').textContent");
      const msg: any = await pn("({ hidden: document.getElementById('clear-site-cache-msg')?.hidden, text: document.getElementById('clear-site-cache-msg')?.textContent })");
      const recAfter: any = await pn("document.getElementById('code-recovered')?.textContent || ''");
      check('第二次确认后当前网站的两个缓存键消失', label2 === '清理这个网站的缓存' && currentKeys.length === 2 && currentKeys.every((k: string) => !Object.prototype.hasOwnProperty.call(afterTwo, k)) && !msg.hidden, { label2, currentKeys, msg, keys: Object.keys(afterTwo).filter((k: string) => k.indexOf('127.0.0.1:8815') >= 0) });
      check('其他网站的缓存键保留', Object.prototype.hasOwnProperty.call(afterTwo, otherKey) && Object.prototype.hasOwnProperty.call(afterTwo, pickOther), Object.keys(afterTwo).filter((k: string) => k.indexOf('cache-other.test') >= 0));
      check('清理后右栏回到未还原状态，页面脚本仍在列表', /还原/.test(String(recAfter)) && !!msgBefore, { recAfter: String(recAfter).slice(0, 120), msgBefore: String(msgBefore).slice(0, 80) });
      await sleep(1600);
      const afterLate: any = await storage();
      check('清理后 1.6 秒不会因延迟保存重新写回当前网站缓存', currentKeys.every((k: string) => !Object.prototype.hasOwnProperty.call(afterLate, k)), { keys: Object.keys(afterLate).filter((k: string) => k.indexOf('127.0.0.1:8815') >= 0) });
      act('清理后重新下断点，检查当前页面还能重新解码');
      await ev(dsid, REMOVE_BPS);
      {
        const st: any = { page, breakpointLine: BP + 1 }; out.steps[page + '-after-clear'] = st;
        st.setBreakpoint = await ev(dsid, SET_BP(JS, BP));
        await sleep(800);
        await ev(pageSid, 'setTimeout(function () { window.runC(); }, 0); 1', 5000);
        const p3 = await until(async () => { const s: any = await ev(dsid, FE_STATE, 5000); return s && s.paused && s.top && s.top.line === BP ? s : null; }, 15000, 200);
        st.paused = p3;
        const rec: any = await until(async () => { const pz: any = await pn(PANES); const t = String(pz?.rec ?? ''); return t.indexOf('parse("k16-fixed-key-from-config-0123456789")') >= 0 ? t : null; }, 30000, 500);
        check('清理后再下断点仍能自动解码右栏', !!p3 && !!rec && String(rec).indexOf('parse("iv16-fixed-iv-xx")') >= 0, { paused: p3, hasKey: !!rec });
        await ev(dsid, FE_RESUME, 5000);
      }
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
