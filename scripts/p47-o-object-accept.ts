// O 行（2026-11-28）· 只读对象映射：真实 _0x12a8a3 在右栏按执行顺序展开、包装函数内联的 Chromium 验收（本地受控页，不访问网站）。
// 运行：RUN_NO=… npx tsx scripts/p47-o-object-accept.ts（受控页由 scripts/make-object-dispatch-case.mts 生成）
// 受控页 test-pages/object-dispatch-case.*：hpailist-2 新归档的解码部分、外层 IIFE 第一条语句（对象映射 _0x27a7e9，319 个属性）
// 与签名函数 _0x12a8a3 均为原文，其余是本地运行用的桩。
// 用户操作只有：连接、选中脚本、在 Sources 里 _0x12a8a3 的 case "6"（return _0x31841d;，即 break 上方）下普通断点、操作页面。
// 断点命中后不点任何按钮、不悬停，验收脚本只读取面板显示。
// 预期：断点处自动读到 _0x12a8a3 里各解码调用的值；右栏经运行时替换 → 只读对象证明 → 调度展开，
// _0x12a8a3 从上到下按 0|2|4|3|5|1|6 排列、包装函数内联；左栏保留原文；两栏跳到断点行；继续运行后页面结果不变。
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import process from 'node:process';
import vm from 'node:vm';

const ROOT = process.cwd();
const env = process.env;
const DIST = env.DIST_OVERRIDE || ROOT + '/dist';
const RUN_NO = String(env.RUN_NO || Date.now());
if (!/^[\w-]+$/.test(RUN_NO)) throw new Error('Invalid RUN_NO');
// PAGE=many-calls-case：规模受控页（scripts/make-many-calls-case.mts 生成），另外检查脚本其他位置的缓存读取
const PAGE = env.PAGE || 'object-dispatch-case';
if (!/^[\w-]+$/.test(PAGE)) throw new Error('Invalid PAGE');
const SCALE = PAGE === 'many-calls-case';
const OUT = ROOT + '/test/acceptance/p47-o-object' + (SCALE ? '-scale' : '') + '-run' + RUN_NO + '.json';
const CHROME = env.CHROME_PATH || 'C:/Users/Administrator/AppData/Local/Google/Chrome/Application/chrome.exe';
const PORT = 9492;
const HTTP = 8802;
const ORIGIN = 'http://127.0.0.1:' + HTTP;
const JS = ORIGIN + '/' + PAGE + '.js';
const RESOLVER_RULES = 'MAP * ~NOTFOUND , EXCLUDE 127.0.0.1';
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const sha = (b: any) => createHash('sha256').update(b).digest('hex');
const SRC = readFileSync(ROOT + '/test-pages/' + PAGE + '.js', 'utf8');
const SRC_LINES = SRC.split('\n');
const BP_LINE = SRC_LINES.findIndex((l) => l.includes('case"6":return _0x31841d;'));
const BP_COL = BP_LINE >= 0 ? SRC_LINES[BP_LINE].indexOf('return _0x31841d;') : -1;
const EXPECTED_RESULT = 'b64(sig[SHA1withRSA|key(PEM)|page2])~2~3~4~2~3~4';
const FE = 'devtools://devtools/bundled/';
const DM = `var sdk=await import('${FE}core/sdk/sdk.js');var tm=sdk.TargetManager.TargetManager.instance();var tg=tm.primaryPageTarget();var dm=tg&&tg.model(sdk.DebuggerModel.DebuggerModel);`;
const SHOW = (p: string) => `(async function(p){var m=await import('${FE}ui/legacy/legacy.js');var iv=m.InspectorView.InspectorView.instance();var id=iv.tabbedPane.tabIds().find(function(x){return x.indexOf(p)>=0});if(!id)return {error:'no tab '+p};await iv.showPanel(id);return {selected:iv.tabbedPane.selectedTabId}})(${JSON.stringify(p)})`;
const FE_STATE = `(async function(){${DM}var d=dm&&dm.debuggerPausedDetails();var top=d&&d.callFrames&&d.callFrames[0];var loc=top&&top.location();return {paused:!!(dm&&dm.isPaused()),top:top?{fn:top.functionName,line:loc.lineNumber,col:loc.columnNumber}:null}})()`;
const FE_RESUME = `(async function(){${DM}if(!dm)return {error:'no debugger model'};await dm.resume();return {ok:true}})()`;
const SET_BP = (url: string, line: number, col: number) => `(async function(url,line,col){var ws=await import('${FE}models/workspace/workspace.js');var u=ws.Workspace.WorkspaceImpl.instance().uiSourceCodes().find(function(x){return x.url()===url});if(!u)return {error:'uiSourceCode not found: '+url};var bpm=await import('${FE}models/breakpoints/breakpoints.js');var m=bpm.BreakpointManager.BreakpointManager.instance();var origin=(bpm.BreakpointManager.BreakpointOrigin||{}).USER_ACTION;await m.setBreakpoint(u,line,col,'',true,false,origin);return {ok:true}})(${JSON.stringify(url)},${line},${col})`;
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

/** 右栏里 _0x12a8a3 的函数体（到 window.nextPage 之前） */
function fnRegion(rec: string): string {
  const a = rec.indexOf('var _0x12a8a3 = function');
  // 规模页在 _0x12a8a3 之后插入了生成函数 gen0…：截到最先出现的那个
  const ends = ['var gen0 = function', 'window.nextPage'].map((x) => rec.indexOf(x, a)).filter((i) => i > a);
  const b = ends.length ? Math.min(...ends) : -1;
  return a >= 0 && b > a ? rec.slice(a, b) : '';
}

async function main(): Promise<void> {
  if (existsSync(OUT)) { console.log('REFUSED: output exists ' + OUT); process.exit(2); }
  if (BP_LINE < 0 || BP_COL < 0) throw new Error('breakpoint location not found');
  const out: any = { schema: 'ob-recover.o-object-accept/1', runNo: RUN_NO, startedAt: new Date().toISOString(), note: 'local controlled page: hpailist-2 archive (run-20261128T0454Z) decoder prefix, the outer IIFE first statement (_0x27a7e9, 319 properties) and _0x12a8a3 verbatim, plus local stubs; no website access', dist: {}, page: sha(SRC), breakpoint: { line: BP_LINE + 1, column: BP_COL }, userActions: [], checks: [], steps: {} };
  for (const f of ['background.js', 'devtools.js', 'panel.js', 'sandbox.js']) out.dist[f] = sha(readFileSync(DIST + '/' + f));
  const save = () => writeFileSync(OUT, JSON.stringify(out, null, 2));
  const check = (name: string, pass: boolean, actual: any) => { out.checks.push({ name, pass, actual }); console.log((pass ? 'PASS ' : 'FAIL ') + name + ' ' + JSON.stringify(actual).slice(0, 400)); save(); };
  const act = (what: string) => { out.userActions.push({ t: new Date().toISOString(), what }); save(); };
  save();
  const server = createServer((req: any, res: any) => {
    const name = String(req.url || '/').split('?')[0].replace(/^\/+/, '');
    const file = ROOT + '/test-pages/' + name;
    if ((name !== PAGE + '.html' && name !== PAGE + '.js') || !existsSync(file)) { res.writeHead(404); res.end('nf'); return; }
    res.writeHead(200, { 'Content-Type': name.endsWith('.js') ? 'text/javascript' : 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(readFileSync(file));
  });
  await new Promise<void>((r, j) => { server.once('error', j); server.listen(HTTP, '127.0.0.1', r); });
  const PROFILE = mkdtempSync((env.TEMP || ROOT) + '/ob-o-object-');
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
    await b.send('Page.navigate', { url: ORIGIN + '/' + PAGE + '.html' }, pageSid);
    await until(async () => (await pn(`Array.from(document.querySelectorAll('#script-list li')).filter(li => li.title === ${JSON.stringify(JS)}).length`)) === 1 ? true : null, 20000);
    act('在脚本列表里选中 ' + PAGE + '.js');
    await pn(`(() => { const m = Array.from(document.querySelectorAll('#script-list li')).find(li => li.title === ${JSON.stringify(JS)}); if (m && !m.classList.contains('active')) m.click(); return 1; })()`);
    const analysed = await until(async () => { const r = await pn(`JSON.stringify(globalThis.__obRecoverPanel.resolveSelected())`); return typeof r === 'string' && /"kind":"ok"/.test(r) ? r : null; }, 60000, 500);
    check('选中脚本并完成静态分析', !!analysed, analysed);

    // ② 用户：在 Sources 里 _0x12a8a3 的 case "6"（break 上方）下普通断点，操作页面直到命中
    act('在 Sources 第 ' + (BP_LINE + 1) + ' 行第 ' + BP_COL + ' 列（_0x12a8a3 的 case "6"：return _0x31841d;）下普通断点');
    out.steps.setBreakpoint = await ev(dsid, SET_BP(JS, BP_LINE, BP_COL));
    await sleep(800);
    act('操作页面（触发签名流程 nextPage）');
    await ev(pageSid, 'setTimeout(function () { window.nextPage(); }, 0); 1', 5000);
    const paused = await until(async () => { const s: any = await ev(dsid, FE_STATE, 5000); return s && s.paused && s.top && s.top.line === BP_LINE ? s : null; }, 15000);
    check('页面停在用户自己的断点上（_0x12a8a3 的 return _0x31841d;）', !!paused && paused.top.fn === '_0x12a8a3' && paused.top.col === BP_COL, paused);

    // ③ 之后用户不做任何操作，只看面板
    act('（不悬停、不点任何按钮，只看面板）');
    const tPaused = Date.now();
    // 断点命中时 DevTools 会切到「源代码」面板：OB-Recover 面板此时是隐藏的，分析在后台完成
    const result = await until(async () => { const t = await pn(`document.getElementById('man-result').textContent`); return typeof t === 'string' && t.startsWith('断点命中后自动分析当前函数') ? t : null; }, 60000, 500);
    out.steps.autoResult = result;
    out.steps.panelWhileHidden = await pn(`({ recoveredHeight: document.getElementById('code-recovered').clientHeight, devtoolsPanel: null })`);
    out.steps.devtoolsPanelAtResult = await ev(dsid, `(async function(){var m=await import('${FE}ui/legacy/legacy.js');return m.InspectorView.InspectorView.instance().tabbedPane.selectedTabId})()`);
    // 用户看完「源代码」后切回 OB-Recover
    act('切回 OB-Recover 面板查看');
    await ev(dsid, SHOW('OB-Recover'));
    await sleep(800);
    out.steps.analysisMs = Date.now() - tPaused;
    const dep = /对象映射（_0x27a7e9）：([0-9]+) 个解码调用，([0-9]+) 个从缓存读出/.exec(String(result));
    check('断点所在函数用到的对象映射 _0x27a7e9：字面量里的解码调用全部从缓存读出（只读，不求值）', !!dep && Number(dep[1]) >= 160 && dep[1] === dep[2], { dep: dep && dep.slice(1), analysisMs: out.steps.analysisMs });
    // 真实源码是压缩过的：调用文本里逗号后没有空格
    const okKeys = ['(807,"9YoY") → "vcXIS"', '(643,"SSOs") → "split"', '(795,"yBNh") → "iIBYf"', '(732,"APtb") → "Signature"', '(475,"Yjs6") → "updateString"', '(403,"oSVl") → "init"'];
    const missing = okKeys.filter((k) => !String(result).includes('✅ _0x29ae5c' + k));
    check('断点命中后自动读到 _0x12a8a3 里的解码值（含对象映射的键 vcXIS、iIBYf）', !!result && missing.length === 0, { missing, result: String(result).slice(0, 900) });

    const panes = await until(async () => { const p: any = await pn(PANES); return p && typeof p.rec === 'string' && !/switch \(/.test(fnRegion(p.rec)) && fnRegion(p.rec) ? p : null; }, 30000, 500);
    const fn = panes ? fnRegion(panes.rec) : '';
    out.steps.rightPaneFunction = fn;
    const order = ['KEYUTIL.getKey(_0x1f3a57)', 'new KJUR.crypto.Signature(', '_0x5d5442.init(_0x530a75)', '_0x5d5442.updateString(_0x31598b)', 'hextob64(_0x5d5442.sign())', 'parseInt(_0x734831) > 0', 'return _0x31841d;'];
    const idx = order.map((s) => fn.indexOf(s));
    check('右栏 _0x12a8a3 已按执行顺序 0|2|4|3|5|1|6 展开（没有 switch，语句从上到下）', !!fn && !/switch \(/.test(fn) && idx.every((v) => v >= 0) && idx.every((v, i) => i === 0 || v > idx[i - 1]), { idx, fn: fn.slice(0, 1500) });
    check('右栏里对象映射的字面量值也已替换：alg: "SHA1withRSA"，_0x12a8a3 里不再出现 _0x27a7e9', fn.includes('alg: "SHA1withRSA"') && !fn.includes('_0x27a7e9'), fn.slice(0, 600));
    check('右栏包装函数已内联（_0x27a7e9.ULCFg(_0x27a7e9.iIBYf(parseInt, x), 0) → parseInt(x) > 0；hextob64(…) 直接调用）', fn.includes('parseInt(_0x734831) > 0') && fn.includes('var _0x31841d = hextob64(_0x5d5442.sign());') && !/_0x27a7e9\.(ULCFg|iIBYf|vGQGG|CNBgI)/.test(fn), fn.slice(0, 1500));
    const origHasRaw = !!panes && panes.orig.includes('_0x27a7e9[_0x29ae5c(807, "9YoY")]');
    check('左栏保留原文 _0x27a7e9[_0x29ae5c(807, "9YoY")]', origHasRaw, origHasRaw);
    const tip = await pn(`document.getElementById('stats-recovered').title`);
    out.steps.statsTitle = tip;
    if (SCALE) {
      out.steps.dryRun = await ev(psid, `globalThis.__obRecoverPanel.dryRunSummary()`, 60000);
      const logText = String(await pn(`document.getElementById('runtime-log').textContent`));
      out.steps.timing = [(logText.match(/自动分析耗时：.*?验证与应用 [0-9]+ms/g) || []).slice(-1)[0] || null, (logText.match(/应用耗时：.*?还原视图与渲染 [0-9]+ms/g) || []).slice(-1)[0] || null];
      console.log('TIMING ' + out.steps.timing);
      console.log('DRYRUN ' + JSON.stringify(out.steps.dryRun).slice(0, 1500));
      // 预期：页面加载与签名流程里已执行过的解码调用的第一个实参（jsjiami 的缓存键只取决于它）
      const callRe = /_0x[0-9a-f]{3,6}\(([0-9]+),"/g;
      const nsIn = (text: string) => { const out: number[] = []; let mm: RegExpExecArray | null; callRe.lastIndex = 0; while ((mm = callRe.exec(text))) out.push(Number(mm[1])); return out; };
      const genLines = SRC_LINES.filter((l) => /^ {2}var gen[0-9]+ = function/.test(l));
      const genIndex = (l: string) => Number(/var gen([0-9]+) =/.exec(l)![1]);
      const executedText = SRC_LINES[0] + SRC_LINES.filter((l) => l.includes('_0x27a7e9={') || l.includes('var _0x12a8a3 = ')).join('') + genLines.filter((l) => genIndex(l) % 2 === 0).join('');
      const executedN = new Set(nsIn(executedText));
      const expectedLeft = genLines.map((l) => nsIn(l).filter((n) => !executedN.has(n)).length);
      const restExpectedOk = (() => { let ok = 0; for (const l of genLines) for (const n of nsIn(l)) if (executedN.has(n)) ok++; return ok; })();
      out.steps.expected = { executedDistinctN: executedN.size, expectedLeft, restExpectedOkFromGens: restExpectedOk };
      const restM = /脚本其他位置：([0-9]+) 个解码调用，([0-9]+) 个页面已解码过（从缓存读出）(，([0-9]+) 个还没执行过)?/.exec(String(result));
      const applyM = /替换数量: ([0-9]+) \/ ([0-9]+)/.exec(String(result));
      out.steps.scale = { rest: restM && restM.slice(1), apply: applyM && applyM.slice(1), analysisMs: out.steps.analysisMs };
      check('规模页：脚本其他位置的解码调用全部有结论（从缓存读出 + 还没执行过 = 总数，没有失败），读出的不少于 400 个', !!restM && Number(restM[2]) + Number(restM[4] || 0) === Number(restM[1]) && Number(restM[2]) >= 400 && !/个失败/.test(String(result).split('脚本其他位置')[1] || ''), { ...out.steps.scale, expected: out.steps.expected });
      check('规模页：一次断点自动应用了 600 处以上替换，分析总耗时不超过 20 秒', !!applyM && Number(applyM[1]) >= 600 && out.steps.analysisMs < 20000, out.steps.scale);
      const rec = panes ? panes.rec : '';
      const region = (i: number) => { const a = rec.indexOf('var gen' + i + ' = function'); const b = rec.indexOf('var gen' + (i + 1) + ' = function', a); return a >= 0 ? rec.slice(a, b > a ? b : a + 4000) : ''; };
      const alias = (i: number) => '_0xa' + (1000 + i).toString(16) + '(';
      const actualLeft = genLines.map((l) => { const i = genIndex(l); return region(i).split(alias(i)).length - 1; });
      const mismatch = actualLeft.map((n, k) => (n === expectedLeft[k] ? null : { gen: genIndex(genLines[k]), expected: expectedLeft[k], actual: n })).filter(Boolean);
      // 2026-11-29（T 行）：没执行过的调用由沙箱预解码补出（先与运行时值核对一致），不再保留原样。
      // 预期：每个生成函数里剩下的原调用为 0；右栏这个函数里的值与 node:vm 独立运行同一个函数的结果逐个相同；沙箱补出的值用虚线标出
      const totalExpectedLeft = expectedLeft.reduce((x, y) => x + y, 0);
      const ref: any = {}; ref.window = ref;
      vm.createContext(ref);
      vm.runInContext(SRC, ref);
      const litsOf = (text: string): string[] => { const out: string[] = []; const re = /"((?:[^"\\]|\\.)*)"/g; let mm: RegExpExecArray | null; while ((mm = re.exec(text))) out.push(JSON.parse('"' + mm[1] + '"')); return out; };
      const valueMismatch: any[] = [];
      for (const l of genLines) {
        const i = genIndex(l);
        // 生成函数在页面的立即执行函数里，vm 的全局拿不到：直接用顶层解码函数 _0x374d 逐个算这个函数里每个调用的值
        const want: string[] = [];
        const cre = /_0x[0-9a-f]{3,6}\(([0-9]+),("(?:[^"\\]|\\.)*")\)/g;
        let cm: RegExpExecArray | null;
        while ((cm = cre.exec(l))) want.push(ref._0x374d(Number(cm[1]), JSON.parse(cm[2])));
        const got = litsOf(region(i).slice(region(i).indexOf('return')));
        if (JSON.stringify(got.slice(0, want.length)) !== JSON.stringify(want)) valueMismatch.push({ gen: i, want: want.slice(0, 3), got: got.slice(0, 3) });
      }
      const sbMarks: any = await pn(`(() => { const h = CSS.highlights.get('ob-sandbox'); return h ? h.size : 0; })()`);
      out.steps.sandboxFill = { totalExpectedLeft, totalActualLeft: actualLeft.reduce((x, y) => x + y, 0), valueMismatch: valueMismatch.slice(0, 5), sbMarks };
      check('规模页：没执行过的调用由沙箱补出（剩余原调用 0），右栏每个生成函数的值与 node:vm 独立运行结果逐个相同，沙箱值都用虚线标出', genLines.length > 0 && actualLeft.every((n) => n === 0) && valueMismatch.length === 0 && Number(sbMarks) >= totalExpectedLeft, out.steps.sandboxFill);
    }
    check('右栏统计提示里 _0x27a7e9 不在「未替换的对象映射」中（已证明只读）', typeof tip === 'string' && !/未替换的对象映射[\s\S]*_0x27a7e9/.test(tip), String(tip).slice(-600));

    // 断点跳转：两栏都停在 return _0x31841d;
    await pn(`(() => { const t = document.querySelector(".dock-tab[data-pane='manual']"); if (t) t.click(); return 1; })()`);
    // 轮询到两栏都已滚到断点行（面板刚显示或布局刚变化时，ResizeObserver 回调要等下一次渲染才执行，
    // 在那之前采样会读到尚未滚动的 0；超时仍未到位才算失败，并保留最后一次采样）
    let lastJump: any = null;
    const jump0: any = await until(async () => {
      const j: any = await pn(`(() => { const one = (id) => { const pre = document.getElementById(id); const rows = pre.querySelectorAll('.code-row.pause-line'); const row = rows[0]; if (!row) return { count: 0 }; const pr = pre.getBoundingClientRect(); const rr = row.getBoundingClientRect(); return { count: rows.length, text: row.querySelector('.line-code').textContent.trim(), paneHeight: Math.round(pr.height), rowHeight: Math.round(rr.height), scrollTop: Math.round(pre.scrollTop), visible: pr.height > 0 && rr.height > 0 && rr.top >= pr.top && rr.bottom <= pr.bottom }; }; return { orig: one('code-original'), rec: one('code-recovered') }; })()`);
      lastJump = j;
      return j && j.orig && j.rec && j.orig.count === 1 && j.rec.count === 1 && j.orig.visible && j.rec.visible && j.orig.scrollTop > 0 && j.rec.scrollTop > 0 ? j : null;
    }, 10000, 300);
    const jump: any = jump0 ?? lastJump;
    out.steps.jump = jump;
    out.steps.pauseDebug = await pn(`globalThis.__obRecoverPanel.getPauseDebug()`);
    check('切回 OB-Recover 后两栏都停在断点所在语句 return _0x31841d; 并标出（真实几何：行在可视区内，且已滚离文件开头）', !!jump && /return _0x31841d;$/.test(jump.orig.text) && jump.rec.text === 'return _0x31841d;' && jump.orig.visible && jump.rec.visible && jump.orig.scrollTop > 0 && jump.rec.scrollTop > 0, { jump, hidden: out.steps.panelWhileHidden, devtoolsPanelAtResult: out.steps.devtoolsPanelAtResult });
    if (env.SHOT_DIR) {
      await ev(dsid, SHOW('OB-Recover'));
      await sleep(800);
      const shot: any = await b.send('Page.captureScreenshot', { format: 'png' }, dsid);
      writeFileSync(env.SHOT_DIR + '/o-object-' + RUN_NO + '.png', Buffer.from(shot.data, 'base64'));
    }
    const stillPaused: any = await ev(dsid, FE_STATE, 5000);
    check('自动分析之后页面仍停在用户断点上', !!stillPaused && stillPaused.paused === true && stillPaused.top?.line === BP_LINE, stillPaused);

    // ④ 用户：继续运行
    act('在 Sources 点继续运行');
    await ev(dsid, FE_RESUME, 5000);
    const sig = await until(async () => { const r = await ev(pageSid, 'window.__signResult', 3000); return typeof r === 'string' ? r : null; }, 10000);
    check('继续运行后页面结果不受影响（页面执行的仍是原始脚本）', sig === EXPECTED_RESULT, sig);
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
