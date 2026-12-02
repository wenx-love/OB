/**
 * 2026-12-01 用户：「还是不行，你能自己测试一下吗」（jianyu360）。用装了扩展的真实 Chrome + DevTools 走一遍用户的流程：
 * 打开页面 → OB-Recover 面板连接 → 选 main-cabdead5.js → 在 Sources 里给 var u=await J[x(724,"(0wh")](c,t) 下断点 →
 * 页面收到搜索结果、把密文交给 page_decrypt 里的这段 message 处理函数时命中 → 读「手动断点」页的分析说明和右栏。
 *
 * 线上访问：用户这句话即授权；每次运行最多 MAX_LOADS 次页面加载（默认 2），实际次数写进 budget-ledger.json。
 * 不记录页面返回的数据、Cookie、请求头：只记录是否命中、计数、手动断点页的分析说明（25 个字符以上的字符串字面量脱敏）、
 * 右栏里是否出现解码后的成员名（AESDecrypt、rsaDecrypt 等代码里的名字）。
 * 运行：RUN_NO=<编号> APPROVED_NOTE="<授权原话>" npx tsx scripts/p47-jianyu-live.ts
 *
 * LOCAL=1：不访问网站。用归档的 page_decrypt 文件（index.html、main-cabdead5.js、decrypt-pre1/2，见 run-20261201/FETCH.md）
 * 在 127.0.0.1 起一个同样路径的副本（jsencrypt 换成只有 setPrivateKey、decrypt 的替身，去掉外部的错误上报脚本），
 * 父页每 2 秒向 iframe 发一条 {type:"decrypt", base64Key, cipherText}（假数据）——与站点主页面交给它解密时同一个入口，
 * 断点所在行在 AES 解密调用之前，解不开也会停下。其余步骤与线上相同；Chrome 只能访问 127.0.0.1。
 * DEVTOOLS_SKIP_ANON=1：先在 DevTools 设置里勾选「忽略列表 → 来自 eval 或控制台的匿名脚本」（模拟用户照插件提示操作）；
 * 不勾选时页面启动的反调试风暴会让页面几乎走不动，这时检查插件是否弹出提示横幅。
 */
import { createServer } from 'node:http';
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import process from 'node:process';

const ROOT = process.cwd();
const env = process.env;
const RUN_NO = String(env.RUN_NO || Date.now());
const DIR = ROOT + '/test/fixtures/real-ob-sites/jianyu360';
const LOCAL = env.LOCAL === '1';
const OUT = DIR + (LOCAL ? '/local-' : '/live-') + RUN_NO + '.json';
const LEDGER = DIR + '/budget-ledger.json';
const APPROVED = env.APPROVED_NOTE || '';
const MAX_LOADS = Number(env.MAX_LOADS || 2);
const HTTP = 8869;
const PAGE_URL = LOCAL ? 'http://127.0.0.1:' + HTTP + '/parent.html' : 'https://www.jianyu360.cn/jylab/supsearch/index.html?searchGroup=1';
const ARCHIVE = DIR + '/run-20261201/';
/** 本地副本：路径与站点相同 */
function localServer() {
  const html = readFileSync(ARCHIVE + 'index.html', 'utf8')
    .replace(/<script src='https:\/\/cdn-common\.jianyu360\.com\/cdn\/lib\/jsencrypt\/[^']+'><\/script>/, '<script>window.JSEncrypt=function(){};JSEncrypt.prototype.setPrivateKey=function(){};JSEncrypt.prototype.decrypt=function(){return false};</script>')
    .replace(/<script\s+src="https:\/\/jysentry[^"]+"[^>]*><\/script>/, '');
  const files: Record<string, string> = {
    '/page_decrypt/index.html': html,
    '/page_decrypt/main-cabdead5.js': readFileSync(ARCHIVE + 'script.js', 'utf8'),
    '/page_decrypt/decrypt-pre1-242b92b6.js': readFileSync(ARCHIVE + 'decrypt-pre1-242b92b6.js', 'utf8'),
    '/page_decrypt/decrypt-pre2-cdc17915.js': readFileSync(ARCHIVE + 'decrypt-pre2-cdc17915.js', 'utf8'),
    '/parent.html': '<!doctype html><meta charset="utf-8"><title>page_decrypt local</title><iframe id="f" src="/page_decrypt/index.html" style="width:600px;height:200px"></iframe>' +
      '<script>setInterval(function(){try{document.getElementById("f").contentWindow.postMessage({type:"decrypt",base64Key:"QUJD".repeat(100),cipherText:"QUJDREVGR0hJSktMTU5PUFFSU1RVVldY",fromOrigin:"*",f1:1,f2:2,f3:3,meta:{a:1,list:[1,2,{c:3}]}},"*")}catch(e){}},2000);</script>',
  };
  return createServer((req, res) => {
    const p = String(req.url || '/').split('?')[0];
    const body = files[p];
    if (body === undefined) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'Content-Type': p.endsWith('.js') ? 'text/javascript' : 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(body);
  });
}
const SCRIPT_TAIL = '/page_decrypt/main-cabdead5.js';
const NEEDLE = 'var u=await J[x(724';
const CHROME = env.CHROME_PATH || 'C:/Users/Administrator/AppData/Local/Google/Chrome/Application/chrome.exe';
const PORT = 9561;
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const FE = 'devtools://devtools/bundled/';
const DM = `var sdk=await import('${FE}core/sdk/sdk.js');var tm=sdk.TargetManager.TargetManager.instance();var dms=tm.models(sdk.DebuggerModel.DebuggerModel);`;
const SHOW = `(async function(){var m=await import('${FE}ui/legacy/legacy.js');var iv=m.InspectorView.InspectorView.instance();var id=iv.tabbedPane.tabIds().find(function(x){return x.indexOf('OB-Recover')>=0});await iv.showPanel(id);return 1})()`;
/** 任一 DebuggerModel（主页面、iframe）暂停时，顶帧的脚本与位置 */
const FE_STATE = `(async function(){${DM}for(var i=0;i<dms.length;i++){var dm=dms[i];if(!dm.isPaused())continue;var d=dm.debuggerPausedDetails();var top=d&&d.callFrames&&d.callFrames[0];if(!top)continue;var loc=top.location();var sc=loc.script();return {paused:true,url:sc?sc.sourceURL:null,line:loc.lineNumber,col:loc.columnNumber,fn:top.functionName}}return null})()`;
const FE_RESUME = `(async function(){${DM}for(var i=0;i<dms.length;i++){if(dms[i].isPaused())await dms[i].resume();}return 1})()`;
const SET_BP_AT = (tail: string, needle: string) => `(async function(tail,needle){var ws=await import('${FE}models/workspace/workspace.js');var u=ws.Workspace.WorkspaceImpl.instance().uiSourceCodes().find(function(x){return x.url().endsWith(tail)});if(!u)return {error:'no uiSourceCode'};var c=await u.requestContentData();var text=c&&(c.text!==undefined?c.text:c.content);if(typeof text!=='string'){var cc=await u.requestContent();text=cc&&cc.content}if(typeof text!=='string')return {error:'no content'};var col=text.indexOf(needle);if(col<0)return {error:'needle not found',len:text.length};var bpm=await import('${FE}models/breakpoints/breakpoints.js');await bpm.BreakpointManager.BreakpointManager.instance().setBreakpoint(u,0,col,'',true,false,(bpm.BreakpointManager.BreakpointOrigin||{}).USER_ACTION);return {ok:true,url:u.url(),col:col,len:text.length}})(${JSON.stringify(tail)},${JSON.stringify(needle)})`;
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
  if (!APPROVED && !LOCAL) { console.log('REFUSED: APPROVED_NOTE 必填（用户授权原话）'); process.exit(2); }
  const server = LOCAL ? localServer() : null;
  if (server) await new Promise<void>((r) => server.listen(HTTP, '127.0.0.1', r));
  if (existsSync(OUT)) { console.log('REFUSED: output exists'); process.exit(2); }
  const out: any = { runNo: RUN_NO, at: new Date().toISOString(), approved: APPROVED, loads: 0, steps: {}, checks: [] };
  const save = () => writeFileSync(OUT, JSON.stringify(out, null, 2));
  const check = (name: string, pass: boolean, actual: any) => { out.checks.push({ name, pass, actual }); console.log((pass ? 'PASS ' : 'FAIL ') + name + ' ' + JSON.stringify(actual).slice(0, 400)); save(); };
  const child = spawn(CHROME, ['--remote-debugging-port=' + PORT, '--user-data-dir=' + mkdtempSync((env.TEMP || ROOT) + '/ob-jy-live-'), '--no-first-run', '--no-default-browser-check', '--window-size=1400,900', '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', '--disable-background-timer-throttling', '--disable-features=CalculateNativeWinOcclusion', '--enable-unsafe-extension-debugging', ...(LOCAL ? ['--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1'] : []), 'about:blank'], { stdio: 'ignore', windowsHide: true });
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
    if (LOCAL) {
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
    // 页面与 page_decrypt iframe 里的脚本出现在面板列表里
    const listed = await until(async () => pn(`(() => { const li = Array.from(document.querySelectorAll('#script-list li')).find(li => (li.title || '').endsWith(${JSON.stringify(SCRIPT_TAIL)})); return li ? li.title : null; })()`), 60000, 600);
    check('面板列出 main-cabdead5.js', !!listed, listed);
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
      const titles = await pn(`Array.from(document.querySelectorAll('#script-list li')).map(li => li.title).filter(t => /jianyu360/.test(t)).map(t => t.split('?')[0]).slice(0, 150)`);
      out.steps.diag = { href, frames, scriptCount: await pn(`document.querySelectorAll('#script-list li').length`), jianyuScripts: titles };
      console.log('DIAG ' + JSON.stringify(out.steps.diag).slice(0, 3000));
      return;
    }
    await pn(`(() => { const li = Array.from(document.querySelectorAll('#script-list li')).find(li => (li.title || '').endsWith(${JSON.stringify(SCRIPT_TAIL)})); li.click(); return 1; })()`);
    const analyzed = await until(async () => { const r = await pn(`JSON.stringify(globalThis.__obRecoverPanel.resolveSelected())`); return typeof r === 'string' && /"kind":"ok"/.test(r) ? r : null; }, 90000, 800);
    check('选中脚本的静态分析完成', !!analyzed, analyzed ? 'ok' : await pn(`JSON.stringify(globalThis.__obRecoverPanel.resolveSelected())`));

    const bp: any = await until(async () => { const r: any = await ev(dsid, SET_BP_AT(SCRIPT_TAIL, NEEDLE)); return r && r.ok ? r : null; }, 20000, 1000);
    check('在 Sources 里下断点（var u=await J[x(724,…)]）', !!bp, bp ?? await ev(dsid, SET_BP_AT(SCRIPT_TAIL, NEEDLE)));
    if (!bp) return;
    // 只认停在这个函数里的暂停（页面自己的 debugger 语句由插件跳过；万一 DevTools 先显示了，也不当成断点）
    const atBp = async () => { const s: any = await ev(dsid, FE_STATE); return s && s.paused && String(s.url || '').endsWith(SCRIPT_TAIL) && Math.abs(Number(s.col) - bp.col) < 600 ? s : null; };
    let hit = await until(atBp, 30000, 500);
    if (!hit && await load()) hit = await until(atBp, 90000, 500);
    out.steps.pausedAt = hit;
    out.steps.banner = await pn(`!document.getElementById('antidebug-banner').hidden`);
    console.log('反调试提示横幅显示：' + out.steps.banner);
    check('页面收到搜索结果时命中断点', !!hit, hit ?? await ev(dsid, FE_STATE));
    if (!hit) {
      out.steps.rtLogTail = await pn(`Array.from(document.querySelectorAll('.rt-log-entry')).slice(-30).map(e => e.textContent)`);
      if (LOCAL) out.steps.iframe = await Promise.race([ev(pageSid, `(() => { const w = document.getElementById('f').contentWindow; return { modern: w.__vite_is_modern_browser === true, pk: typeof w.__pkContent, jse: typeof w.JSEncrypt, href: w.location.pathname }; })()`), sleep(5000).then(() => 'timeout')]);
      console.log('PAGE ERRORS ' + JSON.stringify(pageErrors.slice(0, 20)));
      console.log('IFRAME ' + JSON.stringify(out.steps.iframe));
      console.log('RTLOG ' + JSON.stringify(out.steps.rtLogTail).slice(0, 3000));
      return;
    }
    await ev(dsid, SHOW);
    // 等自动分析结束：手动断点页出现沙箱、分支或变量命名这几行之一，且不再是「正在…」
    const done = await until(async () => { const t = await pn(`document.getElementById('man-result').textContent`); return typeof t === 'string' && /沙箱预解码|分支走向|变量语义命名/.test(t) && !/^断点命中，正在/.test(t) ? t : null; }, 180000, 1000);
    const info = await pn(`document.getElementById('man-info').textContent`);
    const result: string = done ?? (await pn(`document.getElementById('man-result').textContent`)) ?? '';
    out.steps.info = redact(String(info));
    out.steps.result = result.split('\n').map(redact).filter((l: string) => l.trim()).slice(0, 80);
    const probeMismatch = (result.match(/probe-mismatch/g) || []).length;
    const filledM = /沙箱预解码（\w+）：(.*?)补出 (\d+) 个调用/.exec(result);
    check('自动分析结束', !!done, String(info).slice(0, 200));
    check('没有 probe-mismatch', probeMismatch === 0, probeMismatch);
    check('沙箱按页面字符串数组核对通过并补出调用', !!filledM && Number(filledM[2]) > 0, filledM ? filledM[0] : result.split('\n').filter((l: string) => /沙箱/.test(l)).map(redact));
    const right: any = await until(async () => { const r: any = await pn(RIGHT); return Array.isArray(r) && r.some((l: string) => /AESDecrypt/.test(l)) ? r : null; }, 120000, 1000);
    const lines: string[] = Array.isArray(right) ? right : ((await pn(RIGHT)) as any) || [];
    const has = (re: RegExp) => lines.some((l) => re.test(l));
    out.steps.right = { lines: lines.length, AESDecrypt: has(/\.AESDecrypt\(|\["AESDecrypt"\]/), rsaDecrypt: has(/\.rsaDecrypt\(|\["rsaDecrypt"\]/), sendPostMessage: has(/sendPostMe/), plainKey: has(/plainKey/), stillX724: has(/x\(724, "\(0wh"\)/) };
    // 本地副本（假数据）才保存几行还原代码作对照；线上只记是否出现
    if (LOCAL) out.steps.rightExcerpt = lines.filter((l) => /rsaDecrypt|AESDecrypt|sendPostMessage|addEventListener/.test(l)).slice(0, 12).map((l) => l.slice(0, 200));
    check('右栏出还原代码：J.AESDecrypt、J.rsaDecrypt 等解码后的名字', !!right && out.steps.right.rsaDecrypt && !out.steps.right.stillX724, out.steps.right);
    // 2026-12-01 用户：e.tQHiX 等对象映射没解出来、两个 if 挤在一行
    const guardType = has(/if \(n\.data\.type !== "decrypt"\) return/);
    const guardSource = has(/if \(window === n\.source\) return/);
    const sameLineIf = lines.filter((l) => /\) if \(/.test(l)).length;
    out.steps.objectMap = { guardType, guardSource, sameLineIf, stillETQHiX: has(/e\.tQHiX/) };
    if (LOCAL) out.steps.handlerExcerpt = lines.filter((l) => /n\.data\.type|window === n\.source|base64Key|cipherText/.test(l)).slice(0, 8).map((l) => l.slice(0, 160));
    check('对象映射内联、守卫条件还原：if (n.data.type !== "decrypt") return; / if (window === n.source) return …', guardType && guardSource && !out.steps.objectMap.stillETQHiX, out.steps.objectMap);
    check('没有两个 if 挤在同一行', sameLineIf === 0, sameLineIf);
    // 2026-12-01 用户：右栏选中 J.rsaDecrypt 悬停，显示的是没还原的函数（跳到定义看到的是还原后的）
    const selAt = await pn(SELECT_IN('code-recovered', 'J.rsaDecrypt'));
    const tip: any = await until(async () => { const tt: any = await pn(TIP); return tt && tt.body && !/求值中/.test(tt.body) ? tt : null; }, 20000, 400);
    out.steps.hoverRsa = tip ? { restored: /setPrivateKey/.test(tip.body), obfuscated: /W\(\d+,/.test(tip.body), lines: tip.body.split('\n').length, head: LOCAL ? tip.body.split('\n').slice(0, 6) : undefined, buttons: tip.buttons } : { selAt };
    check('右栏选中 J.rsaDecrypt 悬停：显示还原后的函数（与跳到定义一致）', !!tip && out.steps.hoverRsa.restored && !out.steps.hoverRsa.obfuscated, out.steps.hoverRsa);
    // 2026-12-01 用户：「对象改成一行就一个值，键加粗」。先点别处关掉上一个提示框，再选中 n.data 悬停
    await pn(`(() => { document.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })); getSelection().removeAllRanges(); return 1; })()`);
    await new Promise((r) => setTimeout(r, 400));
    const selObj = await pn(SELECT_IN('code-recovered', 'n.data'));
    const OBJ_TIP = `(() => { const el = document.querySelector('.sel-eval-tip'); if (!el || el.hidden) return null; const rows = el.querySelectorAll('.obj-row'); if (!rows.length) { const b = el.querySelector('.sel-eval-body, .sel-eval-code'); return b && !/求值中/.test(b.textContent || '') ? { rows: 0, text: (b.textContent || '').slice(0, 80) } : null; } const keys = Array.from(el.querySelectorAll('b.obj-key')).map((b) => b.textContent); const bold = getComputedStyle(el.querySelector('b.obj-key')).fontWeight; const tops = Array.from(rows).map((r) => Math.round(r.getBoundingClientRect().top)); const txt = el.textContent || ''; const m = /base64Key: "([^"]*)"/.exec(txt); return { rows: rows.length, keys, bold, distinctTops: new Set(tops).size, ellipsis: txt.indexOf('…') >= 0, base64KeyLen: m ? m[1].length : -1, nestedList: /list: \\(3\\) \\[/.test(txt) }; })()`;
    const objTip: any = await until(async () => pn(OBJ_TIP), 20000, 400);
    out.steps.hoverObject = objTip ?? { selObj };
    check('右栏选中对象（n.data）悬停：完整显示，没有省略号（长字符串完整、超过 5 个键、嵌套对象展开）', !!objTip && objTip.ellipsis === false && objTip.base64KeyLen === 400 && objTip.nestedList === true, objTip);
    check('右栏选中对象（n.data）悬停：一行一个键、键加粗', !!objTip && objTip.rows >= 2 && objTip.keys.includes('base64Key') && Number(objTip.bold) >= 600 && objTip.distinctTops === objTip.rows, out.steps.hoverObject);
    // 2026-12-02 用户：形参 BS 悬停显示的是别处的同名变量。rsaDecrypt 的形参 ciphertext 原名 n，断点所在的消息处理函数里也有 n（事件对象）
    await pn(`(() => { document.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })); getSelection().removeAllRanges(); return 1; })()`);
    await new Promise((r) => setTimeout(r, 400));
    const selParam = await pn(SELECT_IN('code-recovered', 'ciphertext'));
    const paramTip: any = await until(async () => { const tt: any = await pn(TIP); return tt && tt.body && !/求值中/.test(tt.body) ? tt : null; }, 20000, 400);
    out.steps.hoverParam = paramTip ? { line: selParam?.line, body: String(paramTip.body).slice(0, 200) } : { selParam };
    check('右栏选中没在执行的函数的形参（ciphertext，原名 n）：不拿断点处的同名变量充数，说明原因', !!paramTip && /没在执行/.test(paramTip.body) && /另一个同名变量/.test(paramTip.body) && /右栏里写作 ciphertext/.test(paramTip.body), out.steps.hoverParam);
    // 2026-12-02 用户：点开行尾黄色的值，对象也要完整、不用省略号。点 J（加密库对象）那一行的黄色说明，看弹框里 J 这一项
    await pn(`(() => { document.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })); getSelection().removeAllRanges(); return 1; })()`);
    const clickInl = await pn(`(() => { const tds = Array.from(document.querySelectorAll('#code-recovered td.line-code')); const td = tds.find((x) => /(^|, )J = /.test(x.getAttribute('data-inline') || '')); if (!td) return null; td.scrollIntoView({ block: 'center' }); const mk = td.querySelector('.inl'); if (!mk) return 'no-marker'; mk.dispatchEvent(new MouseEvent('click', { bubbles: true })); return (td.getAttribute('data-inline') || '').slice(0, 160); })()`);
    const INL_J = `(() => { const pop = document.querySelector('.const-full'); if (!pop || pop.hidden) return null; const row = Array.from(pop.querySelectorAll('.const-full-row')).find((r) => (r.querySelector('.const-full-name') || {}).textContent === 'J'); if (!row) return { noJ: true, names: Array.from(pop.querySelectorAll('.const-full-name')).map((b) => b.textContent).slice(0, 12) }; const keys = Array.from(row.querySelectorAll('b.obj-key')).map((b) => b.textContent); return { rows: row.querySelectorAll('.obj-row').length, keys: keys.slice(0, 20), keyCount: keys.length, ellipsis: (row.textContent || '').indexOf('…') >= 0 }; })()`;
    const inlJ: any = await until(async () => { const v: any = await pn(INL_J); return v && (v.noJ || (v.keyCount > 0 && !v.ellipsis)) ? v : null; }, 15000, 400) ?? await pn(INL_J);
    out.steps.inlineFull = { clicked: clickInl, j: inlJ };
    check('点开行尾黄色的值：对象 J 完整显示（一行一个键、没有省略号）', !!inlJ && !inlJ.noJ && inlJ.keyCount >= 2 && inlJ.ellipsis === false, out.steps.inlineFull);
    await ev(dsid, FE_RESUME);
  } finally {
    save();
    kill();
    server?.close();
    // 记账：本次实际页面加载次数（本地副本不访问网站，不记账）
    if (!LOCAL) try {
      const led = existsSync(LEDGER) ? JSON.parse(readFileSync(LEDGER, 'utf8')) : { schema: 'ob-recover.l1-budget-ledger/2', siteId: 'jianyu360', unit: 'page navigation', budget: null, used: 0, entries: [] };
      led.entries.push({ id: 'live-' + RUN_NO, units: out.loads, approvedBy: APPROVED, recordedBy: 'scripts/p47-jianyu-live.ts (runtime counter)', at: out.at, evidenceFile: 'live-' + RUN_NO + '.json' });
      led.used = led.entries.reduce((s: number, e: any) => s + (Number(e.units) || 0), 0);
      writeFileSync(LEDGER, JSON.stringify(led, null, 2));
    } catch (e: any) { console.log('ledger write failed: ' + e.message); }
    console.log('loads used: ' + out.loads);
  }
}

main().then(() => process.exit(0), (e) => { console.error(e); process.exit(1); });
