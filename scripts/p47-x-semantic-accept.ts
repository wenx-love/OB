// Phase 5 验收（2026-11-29）：变量语义命名。真实 DevTools 中用户在 Sources 下普通断点、继续运行，页面发出请求；
// 右栏把值与实际发出的请求字段完全相等的变量改成字段名（声明处注明原名与证据），证据不足的只加注释。
// 受控页 test-pages/semantic-case（scripts/make-semantic-case.mts 生成），本地服务器接收 POST /api/GetPageList，不访问任何网站。
// 运行：RUN_NO=<编号> npx tsx scripts/p47-x-semantic-accept.ts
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
const OUT = ROOT + '/test/acceptance/p47-x-semantic-run' + RUN_NO + '.json';
const CHROME = env.CHROME_PATH || 'C:/Users/Administrator/AppData/Local/Google/Chrome/Application/chrome.exe';
const PORT = 9503;
const HTTP = 8813;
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
  const out: any = { schema: 'ob-recover.semantic-accept/1', runNo: RUN_NO, startedAt: new Date().toISOString(), note: 'local controlled pages; no website access', dist: {}, userActions: [], checks: [], steps: {} };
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
    if (!/^(semantic-case)\.(html|js)$/.test(name) || !existsSync(file)) { res.writeHead(404); res.end('nf'); return; }
    res.writeHead(200, { 'Content-Type': name.endsWith('.js') ? 'text/javascript' : 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(readFileSync(file));
  });
  await new Promise<void>((r, j) => { server.once('error', j); server.listen(HTTP, '127.0.0.1', r); });
  const PROFILE = mkdtempSync((env.TEMP || ROOT) + '/ob-sem-');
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
      // 页面要 fetch：vm 里用桩记下要发出的正文，取签名作参考
      const ref: any = { Date: { now: () => 1795939200123 }, JSON, String, encodeURIComponent }; ref.window = ref;
      let refSent: any = null;
      ref.fetch = (url: string, init: any) => { refSent = { url, init }; return { then: () => ({ then: () => null }) }; };
      vm.createContext(ref);
      vm.runInContext(SRC, ref);
      vm.runInContext(sc.trigger.replace('window.', ''), ref);
      const refResult = refSent ? JSON.parse(refSent.init.body).Sign : null;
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
      check('面板写明断点处的变量值已留作对照（变量语义命名）', /变量语义命名：断点处 \d+ 个变量的值留作对照/.test(String(result ?? '')), String(result ?? '').split('\n').filter((l) => l.includes('变量语义命名')));
      const recBefore = String(panes?.rec ?? '');
      // 2026-11-29 用户：没有值的就语义转换。断点时按代码结构推测的名字马上出现（注明推测、未经请求核对）
      const recPaused = await until(async () => { const p: any = await pn(PANES); return p && /原名 _0xe1/.test(String(p.rec)) ? String(p.rec) : null; }, 15000, 300);
      const RP = String(recPaused ?? recBefore);
      st.rightPaused = RP.split('\n').filter((l) => /_0x4e|_0xe1|var token|var sign/.test(l)).slice(0, 8);
      check('断点时（请求还没发出）按代码结构推测：没走到的分支里 _0xe1 → token、_0x4e → sign，注释在行尾、写明推测、未经请求核对', /var token; \/\/ 原名 _0xe1，推测（按代码结构）：作为对象字段 Token 的值（断点处没有观测到它随请求发出，未经请求核对）$/m.test(RP) && /var sign = [^\n]*; \/\/ 原名 _0x4e，推测（按代码结构）：作为对象字段 Sign 的值/.test(RP), st.rightPaused);
      // 断点时两栏行尾显示变量此刻的值（生成内容，不在代码文本里）
      const inl: any = await pn(`(() => { const pick = (id) => [...document.querySelectorAll('#' + id + ' td.line-code[data-inline]')].map((td) => ({ code: td.textContent.trim().slice(0, 60), inline: td.getAttribute('data-inline') })); return { left: pick('code-original'), right: pick('code-recovered') }; })()`);
      st.inlinePaused = inl;
      const hasInl = (list: any[], codeRe: RegExp, valRe: RegExp) => Array.isArray(list) && list.some((x) => codeRe.test(x.code) && valRe.test(x.inline));
      check('断点时两栏在断点所在函数的行尾显示变量此刻的值（如 _0x8b = "unsent-…"、_0x2c = 时间戳；右栏改名后的 sign 也显示它的值）', hasInl(inl?.left, /var _0x8b = /, /_0x8b = "unsent-\d{13}"/) && hasInl(inl?.right, /var _0x8b = /, /_0x8b = "unsent-\d{13}", _0x2c = \d{13}/) && hasInl(inl?.right, /var sign /, /^sign = "q7Zp2LmN4xR8sT1v-\d{13}-Signature"/), { left: inl?.left?.slice(0, 4), right: inl?.right?.slice(0, 4) });
      const panesP: any = await pn(PANES);
      check('行尾的值不进代码文本（复制、搜索拿到的仍是代码）', !/unsent-\d{13}/.test(String(panesP?.rec ?? '')) && !/unsent-\d{13}/.test(String(panesP?.orig ?? '')), null);
      const still: any = await ev(dsid, FE_STATE, 5000);
      check(tag + '：分析之后页面仍停在断点上', !!still && still.paused === true && still.top?.line === BP, still);
      act(tag + '：在 Sources 点继续运行');
      await ev(dsid, FE_RESUME, 5000);
      const res = await until(async () => { const r = await ev(pageSid, sc.resultVar, 3000); return typeof r === 'string' ? r : null; }, 10000);
      const inlLeft: any = await until(async () => { const n = await pn(`document.querySelectorAll('td.line-code[data-inline]').length`); return n === 0 ? 'cleared' : null; }, 5000, 200);
      check('继续运行后行尾的值清除', inlLeft === 'cleared', inlLeft);
      const got = received[received.length - 1];
      const sign = got?.json?.Sign;
      const mask = (v: unknown) => String(v).replace(/\d{13}/, '<ts>');
      const shapeOk = typeof sign === 'string' && sign === 'q7Zp2LmN4xR8sT1v-' + got.json.TimesTamp + '-Signature' && mask(refResult) === mask(sign);
      check(tag + '：继续运行后页面照常发出 POST /api/GetPageList，签名的形状与 node:vm 里运行同一份脚本一致（页面执行的仍是原始脚本）', !!res && received.length === 1 && shapeOk, { res, keys: got?.json ? Object.keys(got.json) : null, signShape: mask(sign), vm: mask(refResult) });
      act(tag + '：（请求发出后不点任何按钮，只看右栏）');
      const rec = await until(async () => { const p: any = await pn(PANES); return p && /原名 _0x4e：值等于/.test(String(p.rec)) ? String(p.rec) : null; }, 20000, 400);
      const panes2: any = await pn(PANES);
      const R = String(rec ?? '');
      const lineOf = (re: RegExp) => R.split('\n').find((l) => re.test(l)) ?? null;
      st.right = ['_0x4e', '_0x7a', '_0xb0', '_0xe1', '_0x6f', '_0x2c', '_0x5a1', '_0x9d', '_0x1b', '_0x8b', '_0x3d'].map((n) => lineOf(new RegExp(n + '\\b')));
      check('请求发出后右栏自动更新：_0x4e 改名为 sign，原名和证据写在整行代码的最后', /var sign = _0x1b \+ "-" \+ timesTamp \+ "-" \+ _0x3d; \/\/ 原名 _0x4e：值等于 POST \/api\/GetPageList 的正文字段 Sign（\d+ 字符，1 次断点观测）$/m.test(R) && /Sign: sign,/.test(R), st.right);
      check('语义命名的注释都在行尾，声明中间没有块注释', !/\/\* (原名|推测|不改名|阅读名)/.test(R), null);
      check('对象变量 _0xb0 的 4 个字段与正文逐一相等 → requestBody；字符串 _0x7a 等于整段正文 → requestBody2，返回处也跟着改', /var requestBody = \{ \/\/ 原名 _0xb0：对象的 4 个字段与 POST \/api\/GetPageList 的正文字段逐一相等（1 次断点观测）$/m.test(R) && /var requestBody2 = JSON\.stringify\(requestBody\); \/\/ 原名 _0x7a：值等于 POST \/api\/GetPageList 的整段正文/.test(R) && /body: requestBody2,/.test(R), st.right);
      check('请求发出后线上证据取代结构推测：sign 的注释改成「值等于 … 正文字段 Sign」；没发出的 _0xe1 仍是按结构推测的 token', !/原名 _0x4e，推测/.test(R) && /var token; \/\/ 原名 _0xe1，推测（按代码结构）/.test(R), st.right);
      check('时间戳：实参 _0x2c 与 _0x6f 都以 TimesTamp 发出，分别叫 timesTamp、timesTamp2（同一行两个参数的注释在行尾用「；」隔开）', /function \(_0x1b, timesTamp\) \{ \/\/ 推测，不改名：值出现在 POST \/api\/GetPageList 的正文字段 Sign（1 次断点观测）；原名 _0x2c：值等于 POST \/api\/GetPageList 的正文字段 TimesTamp/.test(R) && /var timesTamp2 = String\(timesTamp\); \/\/ 原名 _0x6f/.test(R), st.right);
      check('闭包变量 _0x5a1 等于请求头 app-guestid：改名为 appGuestid，stepS 里的引用也跟着改', /var appGuestid = "k-7Hq2pZx9"; \/\/ 原名 _0x5a1：值等于 POST \/api\/GetPageList 的请求头 app-guestid/.test(R) && /key: appGuestid/.test(R), st.right);
      check('反例：_0x9d 同时等于查询参数 trace 和请求头 x-trace，不改名、行尾注释列出两处', /var _0x9d = "trace-" \+ timesTamp; \/\/ 不改名，值等于 POST \/api\/GetPageList 的(查询参数 trace|请求头 x-trace)；值等于 POST \/api\/GetPageList 的(查询参数 trace|请求头 x-trace)/.test(R), st.right);
      check('反例：实参 _0x1b 只是签名的一部分，标「推测，不改名」', /\(_0x1b, timesTamp\) \{ \/\/ 推测，不改名：值出现在 POST \/api\/GetPageList 的正文字段 Sign/.test(R), st.right);
      check('反例：没有发出的 _0x8b 不动；解码值 "Signature" 照常显示', /var _0x8b = "unsent-" \+ timesTamp;/.test(R) && /var _0x3d = "Signature";/.test(R), st.right);
      check('左栏原文没有改名和注释', !/原名 _0x|推测，不改名/.test(String(panes2?.orig ?? '')) && String(panes2?.orig ?? '').includes('var _0x4e = _0x1b + "-" + _0x2c + "-" + _0x3d;'), null);
      let parses = false;
      try { new vm.Script(R); parses = true; } catch { parses = false; }
      check('右栏代码可复制运行（语法有效）', parses, null);
      const state: any = await pn('JSON.stringify(globalThis.__obRecoverPanel.semanticState())');
      st.semanticState = typeof state === 'string' ? JSON.parse(state) : state;
      check('面板里的证据只有字段名、请求、长度和匹配方式，不含请求里的原值', typeof state === 'string' && typeof sign === 'string' && !state.includes(sign) && !state.includes('k-7Hq2pZx9') && state.includes('"field":"Sign"'), { snaps: st.semanticState?.snaps, wire: st.semanticState?.wire });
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
