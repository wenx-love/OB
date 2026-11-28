// 2026-11-28 诊断：Chrome 自身的 V8 对手动求值（throwOnSideEffect）的判定，不经过扩展。
// 打开本地受控页 test-pages/manual-alias-obj.html，在 biz() 里设断点，暂停后在调用帧上求值若干表达式。
// 运行：.\node_modules\.bin\tsx.cmd scripts/p47-v8-sidefx-probe-chrome.ts
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, existsSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import process from 'node:process';

const ROOT = process.cwd();
const CHROME = process.env.CHROME_PATH || 'C:/Users/Administrator/AppData/Local/Google/Chrome/Application/chrome.exe';
const PORT = 9486, HTTP = 8796;
const BASE = process.env.PAGE || 'manual-alias-obj';
const SRC = readFileSync(ROOT + '/test-pages/' + BASE + '.js', 'utf8');
const BP_LINE = SRC.split('\n').findIndex((l) => l.includes('var r = al2('));
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

async function main() {
  const server = createServer((req: any, res: any) => {
    const name = String(req.url || '/').split('?')[0].replace(/^\/+/, '');
    const file = ROOT + '/test-pages/' + name;
    if (!/^manual-alias(-obj|-pure)?\.(html|js)$/.test(name) || !existsSync(file)) { res.writeHead(404); res.end('nf'); return; }
    res.writeHead(200, { 'Content-Type': name.endsWith('.js') ? 'text/javascript' : 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(readFileSync(file));
  });
  await new Promise<void>((r) => server.listen(HTTP, '127.0.0.1', r));
  const profile = mkdtempSync((process.env.TEMP || ROOT) + '/ob-sidefx-');
  const child = spawn(CHROME, ['--remote-debugging-port=' + PORT, '--user-data-dir=' + profile, '--no-first-run', '--no-default-browser-check', '--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1', 'about:blank'], { stdio: 'ignore', windowsHide: true });
  const out: any = { page: BASE, breakpointLine: BP_LINE + 1 };
  try {
    let ver: any = null;
    for (let i = 0; i < 80 && !ver; i++) { try { ver = await (await fetch('http://127.0.0.1:' + PORT + '/json/version')).json(); } catch { await sleep(300); } }
    out.browser = ver.Browser;
    const ws = new WebSocket(ver.webSocketDebuggerUrl);
    await new Promise((r) => (ws.onopen = r));
    let id = 0; const pend = new Map<number, any>(); let paused: any = null;
    ws.onmessage = (e: any) => { const m = JSON.parse(String(e.data)); if (m.id && pend.has(m.id)) { pend.get(m.id)(m.result ?? { error: m.error }); pend.delete(m.id); } if (m.method === 'Debugger.paused') paused = m.params; };
    const send = (method: string, params: any = {}, sessionId?: string) => new Promise<any>((r) => { const i = ++id; pend.set(i, r); ws.send(JSON.stringify({ id: i, method, params, sessionId })); });
    const tgt = await send('Target.createTarget', { url: 'about:blank' });
    const sid = (await send('Target.attachToTarget', { targetId: tgt.targetId, flatten: true })).sessionId;
    await send('Page.enable', {}, sid);
    await send('Runtime.enable', {}, sid);
    await send('Debugger.enable', {}, sid);
    await send('Page.navigate', { url: 'http://127.0.0.1:' + HTTP + '/' + BASE + '.html' }, sid);
    await sleep(2000);
    out.warm = (await send('Runtime.evaluate', { expression: 'window.manualAliasWarm', returnByValue: true }, sid)).result?.value;
    await send('Debugger.setBreakpointByUrl', { lineNumber: BP_LINE, url: 'http://127.0.0.1:' + HTTP + '/' + BASE + '.js' }, sid);
    await send('Runtime.evaluate', { expression: 'setTimeout(function () { window.__r = biz(); }, 0); 1' }, sid);
    for (let i = 0; i < 50 && !paused; i++) await sleep(100);
    out.pausedIn = paused?.callFrames?.[0]?.functionName;
    const fid = paused.callFrames[0].callFrameId;
    const fmt = (r: any) => r.exceptionDetails ? 'REJECTED ' + String(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text).split('\n')[0] : 'OK ' + JSON.stringify(r.result?.value);
    for (const expr of ['dec(1, "!")', 'al2(1, "!")', 'dec(3, "#")', 'dec.ready', '(function(){var o={};o.a=1;return o.a})()', '(function(f){return Function.prototype.toString.call(f).length})(dec)']) {
      out[expr] = fmt(await send('Debugger.evaluateOnCallFrame', { callFrameId: fid, expression: expr, throwOnSideEffect: true, returnByValue: true, silent: true }, sid));
    }
    await send('Debugger.resume', {}, sid);
    ws.close();
  } finally {
    try { execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' }); } catch { /* gone */ }
    server.close();
  }
  console.log(JSON.stringify(out, null, 1));
  writeFileSync(ROOT + '/test/acceptance/p47-v8-sidefx-chrome-' + BASE + '.json', JSON.stringify(out, null, 2));
}
main();
