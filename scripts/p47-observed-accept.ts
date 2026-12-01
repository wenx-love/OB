// 2026-11-30：按观测当作定值的字段（observed-fields.ts）在真实 DevTools 里走一遍：本地页 test-pages/observed-case（axios 形状），
// 选脚本 → 点「还原」→ 在 dispatch 里下断点 → 点 go 三次（各命中一次）
// 第 1 次命中就把 baseURL、method 等直接换成值；第 3 次 method 变成 get 时撤回 method。长字符串收起成省略号。不访问任何网站。
// 运行：RUN_NO=<编号> npx tsx scripts/p47-observed-accept.ts
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { createServer } from 'node:http';
import process from 'node:process';

const ROOT = process.cwd();
const env = process.env;
const RUN_NO = String(env.RUN_NO || Date.now());
const OUT = ROOT + '/test/acceptance/p47-observed-run' + RUN_NO + '.json';
const CHROME = env.CHROME_PATH || 'C:/Users/Administrator/AppData/Local/Google/Chrome/Application/chrome.exe';
const PORT = 9541, HTTP = 8841, ORIGIN = 'http://127.0.0.1:' + HTTP;
const JS = ORIGIN + '/observed-case.js';
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const FE = 'devtools://devtools/bundled/';
const DM = `var sdk=await import('${FE}core/sdk/sdk.js');var tm=sdk.TargetManager.TargetManager.instance();var tg=tm.primaryPageTarget();var dm=tg&&tg.model(sdk.DebuggerModel.DebuggerModel);`;
const SHOW = `(async function(){var m=await import('${FE}ui/legacy/legacy.js');var iv=m.InspectorView.InspectorView.instance();var id=iv.tabbedPane.tabIds().find(function(x){return x.indexOf('OB-Recover')>=0});await iv.showPanel(id);return 1})()`;
const FE_STATE = `(async function(){${DM}var d=dm&&dm.debuggerPausedDetails();var top=d&&d.callFrames&&d.callFrames[0];return {paused:!!(dm&&dm.isPaused()),fn:top?top.functionName:null}})()`;
const FE_RESUME = `(async function(){${DM}await dm.resume();return 1})()`;
const SET_BP = (url: string, line: number) => `(async function(url,line){var ws=await import('${FE}models/workspace/workspace.js');var u=ws.Workspace.WorkspaceImpl.instance().uiSourceCodes().find(function(x){return x.url()===url});if(!u)return {error:'no uiSourceCode'};var bpm=await import('${FE}models/breakpoints/breakpoints.js');await bpm.BreakpointManager.BreakpointManager.instance().setBreakpoint(u,line,undefined,'',true,false,(bpm.BreakpointManager.BreakpointOrigin||{}).USER_ACTION);return {ok:true}})(${JSON.stringify(url)},${line})`;
const SHOW_PANE = (paneId: string) => `(() => { const cp = document.getElementById('code-panels'); const id = '${paneId}' === 'code-recovered' ? 'recovered' : 'original'; if (cp.dataset.layout === 'tabs' && cp.dataset.active !== id) document.querySelector(".ed-tab[data-target='" + id + "']").click(); return cp.dataset.layout + '/' + cp.dataset.active; })()`;
const SELECT_IN = (paneId: string, needle: string) => SELECT_LEFT(needle).replace("'#code-original td.line-code'", "'#" + paneId + " td.line-code'").replace("getElementById('code-original')", "getElementById('" + paneId + "')");
const SELECT_LEFT = (needle: string) => `(() => {
  const want = ${JSON.stringify(needle)};
  const tds = Array.from(document.querySelectorAll('#code-original td.line-code'));
  for (const td of tds) {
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
    r.setStart(sN, sO);
    r.setEnd(eN, eO);
    const sel = getSelection();
    sel.removeAllRanges();
    sel.addRange(r);
    const rc = r.getClientRects()[0];
    const x = rc.left + Math.min(rc.width / 2, 20), y = rc.top + rc.height / 2;
    const pre = document.getElementById('code-original');
    pre.dispatchEvent(new MouseEvent('mouseup', { clientX: x, clientY: y, bubbles: true }));
    // 2026-12-01 用户：选完那一下不显示，鼠标再动一下（悬停）才显示
    setTimeout(() => pre.dispatchEvent(new MouseEvent('mousemove', { clientX: x + 5, clientY: y, bubbles: true })), 50);
    return { x: Math.round(x + 5), y: Math.round(y) };
  }
  return null;
})()`;
const TIP = `(() => { const el = document.querySelector('.sel-eval-tip'); if (!el || el.hidden) return null; const r = el.getBoundingClientRect(); const s = getSelection(); const sr = s && s.rangeCount ? s.getRangeAt(0).getBoundingClientRect() : null; return { text: el.textContent || '', body: (el.querySelector('.sel-eval-body, .sel-eval-code') || {}).textContent || '', buttons: Array.from(el.querySelectorAll('button')).map((b) => b.textContent), left: Math.round(r.left), top: Math.round(r.top), bottom: Math.round(r.bottom), selTop: sr ? Math.round(sr.top) : null, selBottom: sr ? Math.round(sr.bottom) : null, codeKw: el.querySelectorAll('pre.sel-eval-code .tk-kw').length }; })()`;
const SET_TIP_POS = (v: string) => `(() => { const s = document.getElementById('opt-tip-pos'); s.value = '${v}'; s.dispatchEvent(new Event('change')); return s.value; })()`;
const LOCATE_TEXT = `(() => { const h = CSS.highlights.get('ob-locate'); if (!h) return null; return Array.from(h).map((sr) => { const r = document.createRange(); r.setStart(sr.startContainer, sr.startOffset); r.setEnd(sr.endContainer, sr.endOffset); return r.toString(); }).join('\\n'); })()`;
const SOURCES_AT = `(async function(){var m=await import('${FE}ui/legacy/legacy.js');var iv=m.InspectorView.InspectorView.instance();var tab=iv.tabbedPane.selectedTabId;var sp=await import('${FE}panels/sources/sources.js');var panel=sp.SourcesPanel.SourcesPanel.instance();var frame=null;try{var sv=typeof panel.sourcesView==='function'?panel.sourcesView():panel.sourcesViewInternal;frame=sv&&sv.currentSourceFrame?sv.currentSourceFrame():null}catch(e){}var url=null,line=null,col=null,err=null;try{url=frame.uiSourceCode().url()}catch(e){err='url:'+e.message}try{var ed=frame.textEditor;var st=ed.state;var pos=st.selection.main.head;var ln=st.doc.lineAt(pos);line=ln.number-1;col=pos-ln.from;var view=ed.editor||ed;var c=view.coordsAtPos(pos);var r=view.scrollDOM.getBoundingClientRect();var ratio=c?Math.round((c.top-r.top)/r.height*100)/100:null}catch(e){err=(err?err+' ':'')+'pos:'+e.message}return {tab:tab,url:url,line:line,col:col,ratio:typeof ratio==='number'?ratio:null,err:err}})()`;
const RIGHT = `[].map.call(document.querySelectorAll('#code-recovered .line-code'), function (e) { return e.textContent; })`;

function connect(wsUrl: string): Promise<any> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl); let id = 0; const pending = new Map<number, any>();
    ws.onmessage = (ev: any) => { const m = JSON.parse(String(ev.data)); if (!m.id) return; const p = pending.get(m.id); if (p) { pending.delete(m.id); m.error ? p.reject(new Error(m.error.message)) : p.resolve(m.result); } };
    ws.onerror = () => reject(new Error('ws error'));
    ws.onopen = () => resolve({ send(method: string, params: any = {}, sessionId?: string) { return new Promise((res, rej) => { const i = ++id; const timer = setTimeout(() => { if (pending.has(i)) { pending.delete(i); rej(new Error("CDP timeout: " + method)); } }, 30000); pending.set(i, { resolve: (v: any) => { clearTimeout(timer); res(v); }, reject: (e: any) => { clearTimeout(timer); rej(e); } }); const msg: any = { id: i, method, params }; if (sessionId) msg.sessionId = sessionId; ws.send(JSON.stringify(msg)); }); }, close() { ws.close(); } });
  });
}

async function main(): Promise<void> {
  if (existsSync(OUT)) { console.log('REFUSED: output exists'); process.exit(2); }
  const out: any = { runNo: RUN_NO, checks: [], steps: {} };
  const save = () => writeFileSync(OUT, JSON.stringify(out, null, 2));
  const mark = (step: string) => { out.lastStep = step; save(); };
  const check = (name: string, pass: boolean, actual: any) => { out.checks.push({ name, pass, actual }); console.log((pass ? 'PASS ' : 'FAIL ') + name + ' ' + JSON.stringify(actual).slice(0, 600)); save(); };
  const server = createServer((req: any, res: any) => {
    const name = String(req.url || '/').split('?')[0].replace(/^\/+/, '');
    const file = ROOT + '/test-pages/' + name;
    if (!/^observed-case\.(html|js)$/.test(name) || !existsSync(file)) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'Content-Type': name.endsWith('.js') ? 'text/javascript' : 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(readFileSync(file));
  });
  await new Promise<void>((r) => server.listen(HTTP, '127.0.0.1', r));
  const child = spawn(CHROME, ['--remote-debugging-port=' + PORT, '--user-data-dir=' + mkdtempSync((env.TEMP || ROOT) + '/ob-obs-'), '--no-first-run', '--no-default-browser-check', '--window-size=1400,900', '--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1', '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', '--disable-background-timer-throttling', '--disable-features=CalculateNativeWinOcclusion', '--enable-unsafe-extension-debugging', 'about:blank'], { stdio: 'ignore', windowsHide: true });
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
    await b.send('Target.openDevTools', { targetId: page.targetId });
    await sleep(6000);
    const dt = ((await b.send('Target.getTargets')) as any).targetInfos.find((x: any) => x.type === 'page' && String(x.url).startsWith('devtools://'));
    const dsid: string = ((await b.send('Target.attachToTarget', { targetId: dt.targetId, flatten: true })) as any).sessionId;
    const ev = async (sid: string, expression: string) => { const r: any = await b.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true, userGesture: true }, sid); return r.exceptionDetails ? { error: r.exceptionDetails.text } : r.result.value; };
    const until = async (fn: () => Promise<any>, ms: number, stepMs = 300) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { let v: any = null; try { v = await fn(); } catch { v = null; } if (v) return v; await sleep(stepMs); } return null; };
    mark('show-panel');
    await ev(dsid, SHOW);
    await sleep(2500);
    const pt = ((await b.send('Target.getTargets')) as any).targetInfos.find((x: any) => String(x.url).indexOf(extId + '/panel.html') >= 0);
    const psid: string = ((await b.send('Target.attachToTarget', { targetId: pt.targetId, flatten: true })) as any).sessionId;
    const pn = (e: string) => ev(psid, e);
    mark('connect');
    await pn(`document.getElementById('btn-rt-connect').click();1`);
    await until(async () => { const t = await pn(`document.getElementById('rt-debugger-status').textContent`); return typeof t === 'string' && t !== '未连接' && !/连接中/.test(t); }, 20000);
    mark('navigate');
    await b.send('Page.navigate', { url: ORIGIN + '/observed-case.html' }, pageSid);
    await until(async () => (await pn(`Array.from(document.querySelectorAll('#script-list li')).filter(li => li.title === ${JSON.stringify(JS)}).length`)) === 1, 20000);
    await pn(`(() => { const m = Array.from(document.querySelectorAll('#script-list li')).find(li => li.title === ${JSON.stringify(JS)}); m.click(); return 1; })()`);
    await until(async () => { const r = await pn(`JSON.stringify(globalThis.__obRecoverPanel.resolveSelected())`); return typeof r === 'string' && /"kind":"ok"/.test(r); }, 30000);
    await pn(`document.getElementById('btn-recover').click();1`);
    const rec = await until(async () => { const r: any = await pn(RIGHT); return Array.isArray(r) && r.some((l: string) => /dispatch/.test(l)) ? r : null; }, 30000);
    check('点「还原」后右栏有代码', !!rec, rec ? rec.length : null);
    const SRC = readFileSync(ROOT + '/test-pages/observed-case.js', 'utf8');
    const bpLine = SRC.split('\n').findIndex((l) => l.includes('var full = '));
    out.steps.bp = await ev(dsid, SET_BP(JS, bpLine));
    await sleep(800);
    // 2026-12-01：模拟鼠标（Input.dispatchMouseEvent）偶尔到不了页面（诊断：按钮就在点击处、断点在、但点击处理函数没跑）。
    // 改成在页面里排一个 click：求值立刻返回，点击在下一轮执行、停在断点上，不会让这次求值等断点
    const clickGo = async () => { b.send('Runtime.evaluate', { expression: "setTimeout(function () { document.getElementById('go').click(); }, 0)" }, pageSid).catch(() => null); };
    const BASE_LIT = /"https:\/\/api\.example\.cn\/ebus\/fuwu\/api" \+ \w+\.url/;
    // 第 1 次命中时 url 也换成这次读到的值（测试页的函数里没写 url），第 2 次 url 不同就撤回
    // 2026-12-01 起两个字面量相加会再折叠成一个字符串（substitute-fold.ts）
    const BASE_FIRST = /var full = "https:\/\/api\.example\.cn\/ebus\/fuwu\/api\/nthl\/api\/q1";/;
    // 第 1、2 次 method 是 post，第 3 次是 get
    for (let k = 1; k <= 3; k++) {
      await clickGo();
      const p = await until(async () => { const s: any = await ev(dsid, FE_STATE); return s && s.paused ? s : null; }, 15000);
      check('第 ' + k + ' 次命中断点', !!p, p);
      if (!p) {
        // 没停下来：记下点击有没有触发页面代码、点到的是什么、断点在哪里（2026-12-01 补齐文件后两次复现）
        out.steps['diag' + k] = await ev(pageSid, `JSON.stringify({ last: window.__last ? String(window.__last[0]).slice(0, 40) : null, under: (document.elementFromPoint(80, 80) || {}).id || null, go: document.getElementById('go').getBoundingClientRect().toJSON(), scrollY: window.scrollY })`);
        out.steps['bpState' + k] = await ev(dsid, `(async function(){var bpm=await import('${FE}models/breakpoints/breakpoints.js');var m=bpm.BreakpointManager.BreakpointManager.instance();return m.allBreakpointLocations().map(function(b){return {url:b.uiLocation.uiSourceCode.url(),line:b.uiLocation.lineNumber,col:b.uiLocation.columnNumber,enabled:b.breakpoint.enabled()}})})()`);
        save();
        console.log('DIAG', JSON.stringify(out.steps['diag' + k]), JSON.stringify(out.steps['bpState' + k]));
        break;
      }
      await ev(dsid, SHOW);
      if (k === 1) {
        // 第一次命中就直接替换：baseURL、method、timeout、url 都换成这次读到的值（函数里没写它们）
        const right = await until(async () => { const r: any = await pn(RIGHT); return Array.isArray(r) && r.some((l: string) => BASE_FIRST.test(l)) && r.some((l: string) => /"post"/.test(l)) ? r : null; }, 20000, 400);
        const lines: any = right ?? (await pn(RIGHT));
        out.steps.right1 = lines;
        check('第 1 次命中后右栏：baseURL、method 直接换成值，函数开头有注释', !!right && lines.some((l: string) => /断点读到的值，已直接替换/.test(l)), lines.filter((l: string) => /api\.example|"post"|断点读到|method/.test(l)).map((l: string) => l.slice(0, 200)));
        out.steps.long = await pn(`(() => { const el = document.querySelector('#code-recovered .tk-long'); if (!el) return null; return { text: el.textContent.length, clipped: el.scrollWidth > el.clientWidth + 1, width: el.clientWidth }; })()`);
        check('120 个字符的 remark 在右栏收起成省略号（DOM 里文本完整）', !!out.steps.long && out.steps.long.clipped && out.steps.long.text >= 121, out.steps.long);
        // 2026-12-01：IIFE 顶部只赋值一次。_0x33c494 = 2 是代码里的字面量 → 直接换；_0x2e25c3 由 location.protocol 算出（运行时输入）→
        // 第一次加载不换、声明后写明，条件化简成 if (!_0x2e25c3)；重新加载页面后读到同一个值才换（见下面「重新加载」）
        // 2026-12-01 用户选「第一次命中就直接替换，错了再撤回」：来自页面的 _0x2e25c3 第一次断点就换，条件折成 if (true)，声明后写明会撤回
        const rightIf = await until(async () => { const r: any = await pn(RIGHT); return Array.isArray(r) && r.some((l: string) => /if \(true\) \{/.test(l)) && r.some((l: string) => /来自页面提供的 location\.protocol：按断点读到的值直接替换/.test(l)) ? r : null; }, 20000, 400);
        check('第一次加载：来自页面的 _0x2e25c3 第一次断点就换成值、条件折成 if (true)，声明后写明会撤回', !!rightIf, ((rightIf ?? (await pn(RIGHT))) as string[]).filter((l: string) => /if \(|_0x2e25c3|_0x33c494/.test(l)).map((l: string) => l.slice(0, 200)));
        // 2026-12-01：左栏选中表达式、鼠标停在上面显示此刻的值
        // 2026-12-01 用户：数组、对象也显示内容（只要值）
        await pn(SHOW_PANE('code-original'));
        const arrInline = await pn("(() => { const td = Array.from(document.querySelectorAll('#code-original td.line-code')).find((x) => (x.textContent || '').indexOf('window.__order = _0x554df5.length') >= 0); return td ? td.getAttribute('data-inline') : null; })()");
        check('数组在行尾显示内容：(7) ["0", "2", …]', typeof arrInline === 'string' && arrInline.indexOf('_0x554df5 = (7) ["0", "2", "4", "3", "5", "1", "6"]') >= 0, arrInline);
        // 数组：整段相同；对象：开头相同（后面还有 remark、timeout）
        for (const [needle, wantStart] of [['_0x554df5', '(7) ["0", "2", "4", "3", "5", "1", "6"]'], ['_0x37c213', '{baseURL: "https://api.example.cn/ebus/fuwu/api", url: "/nthl/api/q1", method: "post"']] as [string, string][]) {
          const want = { test: (b: string) => (needle === '_0x554df5' ? b === wantStart : b.startsWith(wantStart)) };
          await pn(`(() => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); return 1; })()`);
          const at = await pn(SELECT_LEFT(needle));
          const tip = await until(async () => { const tt: any = await pn(TIP); return tt && !/求值中/.test(tt.body) ? tt : null; }, 15000, 300);
          const themed = await pn("document.querySelectorAll('.sel-eval-tip pre.sel-eval-struct span[class^=tk-]').length");
          check('悬停显示' + (needle === '_0x554df5' ? '数组' : '对象') + '的内容并按代码配色（「' + needle + '」）', !!tip && want.test(tip.body) && Number(themed) > 0, { at, body: tip && tip.body.slice(0, 160), themed });
        }
        await pn(`(() => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); return 1; })()`);
        // 2026-12-01 用户：双击选中那一下不出现值，鼠标再停到上面（动一下）才出现
        await pn(SHOW_PANE('code-original'));
        const still: any = await pn(`(() => { const pre = document.getElementById('code-original'); const td = Array.from(pre.querySelectorAll('td.line-code')).find((x) => (x.textContent || '').indexOf('var tag = _0x37c213.method') >= 0); if (!td) return null; td.scrollIntoView({ block: 'center' }); const t = td.textContent || ''; const i = t.indexOf('tag'); const w = document.createTreeWalker(td, NodeFilter.SHOW_TEXT); let pos = 0, sN = null, sO = 0, eN = null, eO = 0; for (let n = w.nextNode(); n; n = w.nextNode()) { const L = n.nodeValue.length; if (!sN && i < pos + L) { sN = n; sO = i - pos; } if (!eN && i + 3 <= pos + L) { eN = n; eO = i + 3 - pos; } pos += L; if (eN) break; } const r = document.createRange(); r.setStart(sN, sO); r.setEnd(eN, eO); const s = getSelection(); s.removeAllRanges(); s.addRange(r); const rc = r.getClientRects()[0]; const x = rc.left + 2, y = rc.top + rc.height / 2; pre.dispatchEvent(new MouseEvent('mousemove', { clientX: x, clientY: y, bubbles: true })); pre.dispatchEvent(new MouseEvent('mouseup', { clientX: x, clientY: y, bubbles: true })); return { x, y }; })()`);
        await sleep(2500);
        const noTip = await pn(TIP);
        await pn(`(() => { const pre = document.getElementById('code-original'); pre.dispatchEvent(new MouseEvent('mousemove', { clientX: ${still ? still.x + 6 : 0}, clientY: ${still ? still.y : 0}, bubbles: true })); return 1; })()`);
        const yesTip = await until(async () => { const tt: any = await pn(TIP); return tt && !/求值中/.test(tt.body) ? tt : null; }, 10000, 300);
        check('双击（松开）选中那一下不显示值，鼠标再动一下才显示', !!still && noTip === null && !!yesTip, { noTip, yesTip: yesTip && yesTip.body });
        await pn(`(() => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); return 1; })()`);
        let tipRound = 0;
        for (const [needle, want] of [['!_0x2e25c3 && _0x33c494 != 0', /^true$/], ['_0x37c213.baseURL + _0x37c213.url', /^"https:\/\/api\.example\.cn\/ebus\/fuwu\/api\/nthl\/api\/q1"$/]] as [string, RegExp][]) {
          // 2026-12-01 用户：设置里悬停位置上方（默认）/ 下方 / 自动。第一个用默认（上方），第二个改成下方
          const mode = tipRound++ === 0 ? 'above' : 'below';
          await pn(SET_TIP_POS(mode));
          await pn(`(() => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); return 1; })()`);
          const at = await pn(SELECT_LEFT(needle));
          const tip = await until(async () => { const t: any = await pn(TIP); return t && !/求值中/.test(t.body) ? t : null; }, 15000, 300);
          check('左栏选中「' + needle + '」后鼠标停在上面显示值（只有值，没有「断点此刻的值（帧…）」）', !!tip && want.test(tip.body) && !/断点此刻的值|帧 #/.test(tip.text) && tip.buttons.includes('复制'), { at, tip });
          // 2026-12-01 用户：不要跟随光标移动（要复制）。鼠标在选区上移动，提示框位置不变
          const moved: any = await pn(`(() => { const pre = document.getElementById('code-original'); pre.dispatchEvent(new MouseEvent('mousemove', { clientX: ${at.x + 6}, clientY: ${at.y + 1}, bubbles: true })); return 1; })()`);
          const tip2: any = await pn(TIP);
          check('提示框不跟随鼠标移动（「' + needle + '」）', !!moved && !!tip2 && tip2.left === tip.left && tip2.top === tip.top, { before: tip && { left: tip.left, top: tip.top }, after: tip2 && { left: tip2.left, top: tip2.top } });
          check('悬停显示位置：' + (mode === 'above' ? '上方（默认）' : '下方') + '（「' + needle + '」）', !!tip && (mode === 'above' ? tip.bottom <= tip.selTop + 1 : tip.top >= tip.selBottom - 1), tip && { mode, top: tip.top, bottom: tip.bottom, selTop: tip.selTop, selBottom: tip.selBottom });
        }
        // 2026-12-01 用户：「代码最后的黄色写在注释 // 原名… 的前面，点击黄色的那些值可以展开」
        const inl: any = await pn(`(() => {
          const rows = Array.from(document.querySelectorAll('#code-original td.line-code, #code-recovered td.line-code')).filter((td) => td.querySelector(':scope > .inl') && td.querySelector(':scope > .tk-com'));
          const before = rows.filter((td) => { const m = td.querySelector(':scope > .inl'); const cs = td.querySelectorAll(':scope > .tk-com'); const c = cs[cs.length - 1]; const head = (td.textContent || '').slice(0, (td.textContent || '').lastIndexOf(c.textContent || '')).trim(); return !head || !!(m.compareDocumentPosition(c) & Node.DOCUMENT_POSITION_FOLLOWING); });
          const sample = rows.find((td) => (td.textContent || '').trim().indexOf('//') > 0);
          return { rows: rows.length, ok: before.length, sample: sample ? Array.from(sample.childNodes).map((n) => n.nodeType === 1 && n.classList.contains('inl') ? '[黄色:' + n.getAttribute('data-inline').slice(0, 30) + ']' : (n.textContent || '')).join('').slice(0, 200) : null };
        })()`);
        check('黄色说明写在行尾 // 注释前面（两栏）', inl && inl.rows > 0 && inl.ok === inl.rows, inl);
        // 2026-12-01 用户：横向滚动后行号那一列的断点紫色高亮不要消失
        for (const paneId of ['code-original', 'code-recovered']) {
          await pn(`(() => { const pre = document.getElementById('${paneId}'); const row = pre.querySelector('tr.code-row.pause-line'); if (row) row.scrollIntoView({ block: 'center' }); pre.scrollLeft = 400; return pre.scrollLeft; })()`);
          await sleep(500);
          const gm: any = await pn(`(() => {
            const pre = document.getElementById('${paneId}');
            const row = pre.querySelector('tr.code-row.pause-line');
            const ov = pre.querySelector('.gutter-overlay');
            const mk = pre.querySelector('.gutter-marks .gm-pause');
            if (!row) return { row: false };
            const rr = row.getBoundingClientRect();
            const mr = mk ? mk.getBoundingClientRect() : null;
            const res = { scrollLeft: pre.scrollLeft, overlayVisible: !!ov && getComputedStyle(ov).visibility === 'visible', mark: !!mk, dTop: mr ? Math.round(mr.top - rr.top) : null, markLeft: mr ? Math.round(mr.left - pre.getBoundingClientRect().left) : null, bg: mk ? getComputedStyle(mk).backgroundColor : null, text: mk ? mk.textContent.trim() : null, ln: Number(row.dataset.ln) + 1 };
            pre.scrollLeft = 0;
            return res;
          })()`);
          check('横向滚动后贴边行号上仍有断点紫色高亮（' + paneId + '）', !!gm && gm.scrollLeft > 0 && gm.overlayVisible && gm.mark && Math.abs(gm.dTop) <= 2 && gm.markLeft <= 2 && /246, 231, 248/.test(String(gm.bg)) && Number(gm.text) === gm.ln, gm);
        }
        const exp: any = await pn(`(() => {
          const td = Array.from(document.querySelectorAll('#code-original td.line-code')).find((x) => (x.getAttribute('data-inline') || '').indexOf('.remark') >= 0);
          if (!td) return null;
          const m = td.querySelector(':scope > .inl');
          if (!m) return { noMarker: true };
          m.scrollIntoView({ block: 'center' });
          m.dispatchEvent(new MouseEvent('click', { bubbles: true }));
          const pop = document.querySelector('.const-full');
          const shown = td.getAttribute('data-inline');
          const text = pop && !pop.hidden ? pop.textContent : null;
          return { yellowHasFull: shown.indexOf('TTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTT') >= 0, popupHasFull: !!text && text.indexOf('TTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTT') >= 0, popupLines: pop ? pop.children.length : 0, boldNames: pop ? pop.querySelectorAll('b.const-full-name').length : 0, themedStr: pop ? pop.querySelectorAll('.const-full-val .tk-str').length : 0 };
        })()`);
        check('点左栏黄色说明展开完整的值（行尾只显示前 40 个字符），变量名加粗、值按代码栏配色', !!exp && exp.popupHasFull && !exp.yellowHasFull && exp.boldNames === exp.popupLines && exp.themedStr > 0, exp);
        // 2026-12-01 用户：在还原后的代码这里选中后悬停也要和原始代码那里一样（右栏的 "post" 对回原文 _0x37c213.method 求值）
        await pn(`(() => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); return 1; })()`);
        await pn(SHOW_PANE('code-recovered'));
        await sleep(200);
        const rAt: any = await pn(`(() => { const pre = document.getElementById('code-recovered'); const td = Array.from(pre.querySelectorAll('td.line-code')).find((x) => (x.textContent || '').trim().startsWith('var tag = "post"')); if (!td) return null; const t = td.textContent || ''; const i = t.indexOf('"post"'); const w = document.createTreeWalker(td, NodeFilter.SHOW_TEXT); let pos = 0, sN = null, sO = 0, eN = null, eO = 0; for (let n = w.nextNode(); n; n = w.nextNode()) { const L = n.nodeValue.length; if (!sN && i < pos + L) { sN = n; sO = i - pos; } if (!eN && i + 6 <= pos + L) { eN = n; eO = i + 6 - pos; } pos += L; if (eN) break; } td.scrollIntoView({ block: 'center' }); const r = document.createRange(); r.setStart(sN, sO); r.setEnd(eN, eO); const s = getSelection(); s.removeAllRanges(); s.addRange(r); const rc = r.getClientRects()[0]; const x = rc.left + 3, y = rc.top + rc.height / 2; pre.dispatchEvent(new MouseEvent('mouseup', { clientX: x, clientY: y, bubbles: true })); setTimeout(() => pre.dispatchEvent(new MouseEvent('mousemove', { clientX: x + 5, clientY: y, bubbles: true })), 50); return { x: Math.round(x + 5), y: Math.round(y) }; })()`);
        const rTip = await until(async () => { const tt: any = await pn(TIP); return tt && !/求值中/.test(tt.body) ? tt : null; }, 15000, 300);
        check('右栏选中 "post" 悬停：对回原文 _0x37c213.method 求值，显示 "post"', !!rTip && rTip.body === '"post"', { rAt, rTip });
        // 2026-12-01 用户：悬停发现是函数，点一下定位到那个函数；点「手动断点」回到断点
        await pn(SET_TIP_POS('above'));
        await pn(`(() => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); return 1; })()`);
        const atFn = await pn(SELECT_LEFT('dispatch'));
        const fnTip = await until(async () => { const t: any = await pn(TIP); return t && !/求值中/.test(t.body) ? t : null; }, 15000, 300);
        check('选中函数名：提示框给出「跳到定义」，函数代码按代码栏配色显示', !!fnTip && fnTip.buttons.includes('跳到定义') && /function/.test(fnTip.body) && fnTip.codeKw > 0, { atFn, fnTip: fnTip && { body: fnTip.body.slice(0, 80), buttons: fnTip.buttons, codeKw: fnTip.codeKw } });
        await pn(`(() => { const b = Array.from(document.querySelectorAll('.sel-eval-tip button')).find((x) => x.textContent === '跳到定义'); if (b) b.click(); return !!b; })()`);
        const jumped = await until(async () => { const r: any = await pn(`(() => { const row = document.querySelector('#code-original tr.code-row.jump-line'); return row ? row.textContent.slice(0, 80) : null; })()`); return r; }, 10000, 200);
        check('点「跳到定义」后左栏定位到函数定义那一行（闪一下）', typeof jumped === 'string' && /function \(_0x37c213\)/.test(jumped), jumped);
        // 先把左栏滚到别处，再点「手动断点」标签
        await pn(`(() => { const pre = document.getElementById('code-original'); pre.scrollTop = pre.scrollHeight; return 1; })()`);
        await sleep(300);
        await pn(`(() => { const t = document.querySelector(".dock-tab[data-pane='manual']"); t.click(); return 1; })()`);
        await sleep(600);
        const back: any = await pn(`(() => { const pre = document.getElementById('code-original'); const row = pre.querySelector('tr.code-row.pause-line'); if (!row) return { row: false }; const pr = pre.getBoundingClientRect(); const rr = row.getBoundingClientRect(); const btn = document.querySelector('.man-back'); return { row: true, visible: rr.top >= pr.top && rr.bottom <= pr.bottom, text: row.textContent.slice(0, 60), backButton: !!btn && !btn.hidden }; })()`);
        check('点「手动断点」回到断点所在的行（左栏可见），手动断点页有「回到断点」', !!back && back.row && back.visible && back.backButton, back);
        // 2026-12-01 用户：右键不要「求值选中表达式」，改成「定位到源代码」，源代码跳到中间；两栏都一样
        const SRC_LINES = SRC.split('\n');
        const expectLine = (needle: string) => SRC_LINES.findIndex((l) => l.includes(needle));
        for (const [paneId, needle, origNeedle, exactCol] of [['code-original', '_0x37c213.baseURL + _0x37c213.url', '_0x37c213.baseURL + _0x37c213.url', true], ['code-recovered', 'if (!val)', 'if (!_0x2e25c3 && _0x33c494 != 0)', false]] as [string, string, string, boolean][]) {
          await ev(dsid, SHOW);
          await sleep(400);
          await pn(SHOW_PANE(paneId));
          await sleep(200);
          // 右栏这个条件里的变量名随可读名字的规则变（val → flag……）：按实际显示的 if (!名字) 选
          const realNeedle = needle === 'if (!val)' ? String(await pn(`(() => { const td = Array.from(document.querySelectorAll('#code-recovered td.line-code')).find((x) => /^if \\((true|!\\w+)\\) \\{/.test((x.textContent || '').trim())); const m = td && /if \\((true|!\\w+)\\)/.exec(td.textContent || ''); return m ? m[0] : ''; })()`)) : needle;
          const at: any = await pn(SELECT_IN(paneId, realNeedle));
          const menu: any = await pn(`(() => { const pre = document.getElementById('${paneId}'); pre.dispatchEvent(new MouseEvent('contextmenu', { clientX: ${at ? at.x : 0}, clientY: ${at ? at.y : 0}, bubbles: true, cancelable: true })); const m = document.getElementById('context-menu'); return { visible: m.classList.contains('visible'), items: Array.from(m.querySelectorAll('.context-item')).filter((x) => !x.hidden).map((x) => x.textContent), diag: (() => { const pre = document.getElementById('code-recovered'); const s = getSelection(); const cp = document.getElementById('code-panels'); return { h: pre.clientHeight, layout: cp.dataset.layout, active: cp.dataset.active, inPre: !!(s && s.anchorNode && pre.contains(s.anchorNode)), selText: s ? s.toString().slice(0, 30) : null, ps: (globalThis.__obRecoverPanel && globalThis.__obRecoverPanel.paneSel) ? globalThis.__obRecoverPanel.paneSel('recovered') : 'n/a' }; })() }; })()`);
          check('右键菜单（' + paneId + '）：只有「定位到源代码」「复制」，没有「求值」', !!menu && menu.visible && menu.items.some((x: string) => /定位到源代码/.test(x)) && !menu.items.some((x: string) => /求值/.test(x)), menu);
          const selBefore = await pn(`JSON.stringify(globalThis.__obRecoverPanel.paneSel('${paneId === 'code-recovered' ? 'recovered' : 'original'}'))`);
          await pn(`(() => { document.getElementById('ctx-locate').click(); return 1; })()`);
          const statusAfter = await pn(`(document.getElementById('status') || document.querySelector('.status') || {}).textContent || ''`);
          const want = { line: expectLine(origNeedle), col: SRC_LINES[expectLine(origNeedle)].indexOf(exactCol ? origNeedle : origNeedle.trim()) };
          const got: any = await until(async () => { const r: any = await ev(dsid, SOURCES_AT); return r && r.tab === 'sources' && r.url === JS && typeof r.line === 'number' ? r : null; }, 15000, 300);
          const lineOk = !!got && got.line === want.line;
          // 2026-12-01 用户：源代码跳到最中间方便查看。目标行在编辑器可见区域的纵向位置（0 顶部、1 底部）
          const centered = !!got && typeof got.ratio === 'number' && got.ratio > 0.3 && got.ratio < 0.7;
          const colOk = !exactCol || (!!got && got.col === want.col);
          check('「定位到源代码」（' + paneId + '）：切到「源代码」面板、打开这个脚本、光标在原文对应的行' + (exactCol ? '列' : '') + '，且在面板中间', lineOk && colOk && centered, { want, got: got ?? await ev(dsid, SOURCES_AT), selBefore, statusAfter });
        }
        await ev(dsid, SHOW);
        // 从「源代码」面板切回来：等两栏真正显示出来（负载高时 400ms 不够，两栏高度还是 0）
        await until(async () => (await pn("document.getElementById('code-panels').clientHeight > 0")) === true, 10000, 200);
        // 2026-12-01 用户：左栏右键「定位到还原后代码」、右栏右键「定位到原始代码」：目标行高亮并在中间
        for (const [fromId, toId, needle, item, wantRow, wantSel] of [
          ['code-original', 'code-recovered', '_0x37c213.baseURL + _0x37c213.url', 'ctx-to-recovered', /var full = /, '"https://api.example.cn/ebus/fuwu/api/nthl/api/q1"'],
          ['code-recovered', 'code-original', 'var tag', 'ctx-to-original', /var tag = _0x37c213\.method;/, 'var tag'],
          ['code-recovered', 'code-original', 'TAG_POST', 'ctx-to-original', /var tag = _0x37c213\.method;/, '_0x37c213.method'],
        ] as [string, string, string, string, RegExp, string | null][]) {
          // TAG_POST：右栏 var tag = "post"; 这一行里的 "post"（断点读到的值换上去的），定位到原文应高亮 _0x37c213.method
          await pn(SHOW_PANE(fromId));
          await sleep(200);
          const at: any = needle === 'TAG_POST'
            ? await pn(`(() => { const pre = document.getElementById('code-recovered'); const td = Array.from(pre.querySelectorAll('td.line-code')).find((x) => (x.textContent || '').trim().startsWith('var tag = "post"')); if (!td) return null; const t = td.textContent || ''; const i = t.indexOf('"post"'); const w = document.createTreeWalker(td, NodeFilter.SHOW_TEXT); let pos = 0, sN = null, sO = 0, eN = null, eO = 0; for (let n = w.nextNode(); n; n = w.nextNode()) { const L = n.nodeValue.length; if (!sN && i < pos + L) { sN = n; sO = i - pos; } if (!eN && i + 6 <= pos + L) { eN = n; eO = i + 6 - pos; } pos += L; if (eN) break; } td.scrollIntoView({ block: 'center' }); const r = document.createRange(); r.setStart(sN, sO); r.setEnd(eN, eO); const s = getSelection(); s.removeAllRanges(); s.addRange(r); const rc = r.getClientRects()[0]; return { x: Math.round(rc.left + 2), y: Math.round(rc.top + rc.height / 2) }; })()`)
            : await pn(SELECT_IN(fromId, needle));
          await pn(`(() => { const pre = document.getElementById('${toId}'); pre.scrollTop = 0; return 1; })()`);
          const menu: any = await pn(`(() => { const pre = document.getElementById('${fromId}'); pre.dispatchEvent(new MouseEvent('contextmenu', { clientX: ${at ? at.x : 0}, clientY: ${at ? at.y : 0}, bubbles: true, cancelable: true })); const m = document.getElementById('context-menu'); return Array.from(m.querySelectorAll('.context-item')).filter((x) => !x.hidden).map((x) => x.textContent); })()`);
          await pn(`(() => { document.getElementById('${item}').click(); return 1; })()`);
          await sleep(500);
          const res: any = await pn(`(() => {
            const pre = document.getElementById('${toId}');
            const row = pre.querySelector('tr.code-row.jump-line');
            if (!row) return { row: null };
            const pr = pre.getBoundingClientRect(); const rr = row.getBoundingClientRect();
            const ratio = Math.round(((rr.top + rr.height / 2) - pr.top) / pre.clientHeight * 100) / 100;
            const sel = getSelection();
            return { row: (row.cells[1].textContent || '').trim().slice(0, 80), ratio, layout: document.getElementById('code-panels').dataset.layout, active: document.getElementById('code-panels').dataset.active };
          })()`);
          const hl = await pn(LOCATE_TEXT);
          const oneItem = fromId === 'code-original' ? menu.some((x: string) => /定位到还原后代码/.test(x)) && !menu.some((x: string) => /定位到原始代码/.test(x)) : menu.some((x: string) => /定位到原始代码/.test(x)) && !menu.some((x: string) => /定位到还原后代码/.test(x));
          check('右键「' + (fromId === 'code-original' ? '定位到还原后代码' : '定位到原始代码') + '」（' + needle + '）：对应行蓝色、在中间，对上的那一段黄色高亮「' + wantSel + '」', oneItem && !!res && typeof res.row === 'string' && wantRow.test(res.row) && res.ratio > 0.3 && res.ratio < 0.7 && hl === wantSel, { menu, res, hl });
        }
        // 2026-12-01 用户：代码收起来之后点省略号可以展开
        const fold: any = await pn(`(() => {
          const pre = document.getElementById('code-original');
          const tr = Array.from(pre.querySelectorAll('tr.code-row.foldable')).find((x) => (x.textContent || '').indexOf('var dispatch = function') >= 0);
          if (!tr) return { row: false };
          tr.scrollIntoView({ block: 'center' });
          const num = tr.cells[0];
          num.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 }));
          const folded = tr.classList.contains('folded');
          const td = tr.cells[1];
          const r = document.createRange(); r.selectNodeContents(td);
          const rr = r.getBoundingClientRect();
          td.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0, clientX: rr.right + 30, clientY: rr.top + rr.height / 2 }));
          return { row: true, foldedAfterGutterClick: folded, foldedAfterLabelClick: tr.classList.contains('folded') };
        })()`);
        check('折叠后点行尾的「⋯ N 行」展开', !!fold && fold.row && fold.foldedAfterGutterClick && !fold.foldedAfterLabelClick, fold);
        // 2026-12-01 用户：点击括号前或后有阴影，() [] 也一样
        const paren: any = await pn(`(() => {
          const pre = document.getElementById('code-original');
          const td = Array.from(pre.querySelectorAll('td.line-code')).find((x) => (x.textContent || '').indexOf('var dispatch = function (_0x37c213) {') >= 0);
          if (!td) return null;
          td.scrollIntoView({ block: 'center' });
          const t = td.textContent || '';
          const i = t.indexOf('function (') + 'function ('.length;
          const w = document.createTreeWalker(td, NodeFilter.SHOW_TEXT);
          let pos = 0; let node = null; let off = 0;
          for (let n = w.nextNode(); n; n = w.nextNode()) { const L = n.nodeValue.length; if (i <= pos + L) { node = n; off = i - pos; break; } pos += L; }
          pre.focus();
          const s = getSelection(); s.removeAllRanges(); const r = document.createRange(); r.setStart(node, off); r.collapse(true); s.addRange(r);
          return 1;
        })()`);
        await sleep(300);
        const braces: any = await pn(`(() => { const h = CSS.highlights.get('ob-brace'); if (!h) return null; return Array.from(h).map((sr) => { const r = document.createRange(); r.setStart(sr.startContainer, sr.startOffset); r.setEnd(sr.endContainer, sr.endOffset); return r.toString(); }); })()`);
        check('光标紧挨着 ( 时，( 与配对的 ) 都有阴影', !!paren && Array.isArray(braces) && braces.length === 2 && braces[0] === '(' && braces[1] === ')', braces);
        // 2026-12-01 用户：选中后按 / 自动搜索选中的，不要立刻跳到第一个
        const slash: any = await pn(`(() => {
          const word = '_0x37c213';
          const pre = document.getElementById('code-original');
          const tds = Array.from(pre.querySelectorAll('td.line-code')).filter((td) => (td.textContent || '').indexOf(word + '.') >= 0);
          const td = tds[tds.length - 1];
          td.scrollIntoView({ block: 'center' });
          const t = td.textContent || '';
          const i = t.lastIndexOf(word);
          const w = document.createTreeWalker(td, NodeFilter.SHOW_TEXT);
          let pos = 0, sN = null, sO = 0, eN = null, eO = 0;
          for (let n = w.nextNode(); n; n = w.nextNode()) { const L = n.nodeValue.length; if (!sN && i < pos + L) { sN = n; sO = i - pos; } if (!eN && i + word.length <= pos + L) { eN = n; eO = i + word.length - pos; } pos += L; if (eN) break; }
          const r = document.createRange(); r.setStart(sN, sO); r.setEnd(eN, eO);
          const sel = getSelection(); sel.removeAllRanges(); sel.addRange(r);
          const before = pre.scrollTop;
          pre.dispatchEvent(new KeyboardEvent('keydown', { key: '/', bubbles: true, cancelable: true }));
          const input = document.getElementById('search-original');
          const res = { value: input.value, searching: !!input.closest('.code-panel.searching'), count: document.getElementById('search-count-original').textContent, scrolled: pre.scrollTop !== before, focusInInput: document.activeElement === input };
          input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
          return res;
        })()`);
        const cm = /^(\d+)\/(\d+)/.exec(String(slash && slash.count));
        check('选中后按 /：搜索框填入选中的文字，当前匹配是选中的那一处（不是第一处），不滚动', !!slash && slash.value === '_0x37c213' && slash.searching && !!cm && Number(cm[1]) === Number(cm[2]) && Number(cm[2]) > 1 && !slash.scrolled && slash.focusInInput, slash);
      }
      if (k === 3) {
        // method 读到 get，与前两次不同：撤回，右栏恢复成读取；baseURL 仍是值
        const right = await until(async () => { const r: any = await pn(RIGHT); return Array.isArray(r) && r.some((l: string) => /\w+\.method/.test(l.replace(/\/\/.*$/, ''))) ? r : null; }, 20000, 400);
        const lines: any = right ?? (await pn(RIGHT));
        out.steps.right3 = lines;
        check('第 3 次 method 变成 get：method 撤回成读取，baseURL 仍直接替换', !!right && lines.some((l: string) => BASE_LIT.test(l)) && !lines.some((l: string) => /"post"/.test(l.replace(/\/\/.*$/, ''))), lines.filter((l: string) => /api\.example|method|"post"|"get"/.test(l)).map((l: string) => l.slice(0, 200)));
      }
      await sleep(1500);
      await ev(dsid, FE_RESUME);
      await sleep(1000);
    }
    // ── 重新加载页面：同一个值在第二次加载里又读到 → 跨加载确认（面板只存加盐哈希），_0x2e25c3 换成值，条件折成 if (true) ──
    await b.send('Page.navigate', { url: ORIGIN + '/observed-case.html' }, pageSid);
    await until(async () => (await pn(`Array.from(document.querySelectorAll('#script-list li')).filter(li => li.title === ${JSON.stringify(JS)}).length`)) === 1, 20000);
    await pn(`(() => { const m = Array.from(document.querySelectorAll('#script-list li')).find(li => li.title === ${JSON.stringify(JS)}); m.click(); return 1; })()`);
    await until(async () => { const r = await pn(`JSON.stringify(globalThis.__obRecoverPanel.resolveSelected())`); return typeof r === 'string' && /"kind":"ok"/.test(r); }, 30000);
    await pn(`document.getElementById('btn-recover').click();1`);
    await until(async () => { const r: any = await pn(RIGHT); return Array.isArray(r) && r.some((l: string) => /dispatch/.test(l)) ? r : null; }, 30000);
    await sleep(800);
    await clickGo();
    const p2 = await until(async () => { const s2: any = await ev(dsid, FE_STATE); return s2 && s2.paused ? s2 : null; }, 15000);
    check('重新加载后命中断点', !!p2, p2);
    await ev(dsid, SHOW);
    const rightTrue = await until(async () => { const r: any = await pn(RIGHT); return Array.isArray(r) && r.some((l: string) => /if \(true\) \{/.test(l)) ? r : null; }, 20000, 400);
    check('重新加载后同一个值又读到：_0x2e25c3 换成值，条件折成 if (true)', !!rightTrue, ((rightTrue ?? (await pn(RIGHT))) as string[]).filter((l: string) => /if \(|_0x2e25c3/.test(l)).map((l: string) => l.slice(0, 200)));
    await ev(dsid, FE_RESUME);
    out.steps.log = await pn(`[].slice.call(document.querySelectorAll('#runtime-log .rt-log-entry')).slice(-80).map(function (e) { return e.textContent.slice(0, 160); })`);
    save();
    b.close();
  } catch (e: any) {
    out.error = String(e?.message ?? e); save();
  } finally {
    kill(); server.close();
    console.log('wrote ' + OUT);
  }
}
main();
