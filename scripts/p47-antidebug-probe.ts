/**
 * 2026-12-01 用户：「这个网站有无限 debug，导致面板直接卡死」。真实 Chrome 里核对「这里不再暂停」的做法：
 * 同一个本地页面挂两个调试会话——A 模拟 DevTools（不动，不点继续），B 模拟插件（暂停在 debugger 语句上就按
 * src/core/debugger-statement.ts 设条件为 false 的断点并继续运行）。页面每 30 ms 执行一次 Function("debugger")()
 * 和一次内联 debugger;。
 *
 * 期望：A 收到的暂停只在开头几次（每个位置、每种内容一次），之后页面一直跑（计数器在涨）；A 自己下的普通断点照常暂停。
 * 对照组（B 只继续、不设断点）：暂停一直不停。只访问 127.0.0.1 上的本地测试页。
 *
 * 2026-12-01 补记：这里只验证了定时触发的 debugger。递归生成 Function("debugger") 的反调试（obfuscator.io 的 debugProtection，
 * jianyu360）下按哈希给匿名脚本设断点会让页面卡死（scripts/p47-antidebug-cost-probe.ts），插件已改为：匿名脚本只继续运行、
 * 列入本会话的忽略列表并在风暴时提示用户在 DevTools 里也忽略匿名脚本；有 URL 的脚本仍设「这里不再暂停」。
 */
import { createServer } from 'node:http';
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { env } from 'node:process';
import { isDebuggerStatementAt, muteBreakpointParams } from '../src/core/debugger-statement.ts';

const CHROME = env.CHROME_PATH || 'C:/Users/Administrator/AppData/Local/Google/Chrome/Application/chrome.exe';
const PORT = 9466, HTTP = 8866;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const PAGE = `<!doctype html><meta charset="utf-8"><title>anti-debug</title><script>
window.__ticks = 0; setInterval(function () { window.__ticks++; }, 10);
function userWork(x) { var y = x + 1; return y; }
setInterval(function () { (function () {}).constructor('debu' + 'gger').call('action'); }, 30);
setInterval(function () {
  debugger;
  userWork(window.__ticks);
}, 30);
</script>`;

function connect(wsUrl: string): Promise<any> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl); let id = 0; const pending = new Map<number, any>(); const handlers: ((m: any) => void)[] = [];
    ws.onmessage = (ev: any) => { const m = JSON.parse(String(ev.data)); if (!m.id) { handlers.forEach((h) => h(m)); return; } const p = pending.get(m.id); if (p) { pending.delete(m.id); m.error ? p.reject(new Error(m.error.message)) : p.resolve(m.result); } };
    ws.onerror = () => reject(new Error('ws error'));
    ws.onopen = () => resolve({
      on(h: (m: any) => void) { handlers.push(h); },
      send(method: string, params: any = {}, sessionId?: string) { return new Promise((res, rej) => { const i = ++id; pending.set(i, { resolve: res, reject: rej }); const msg: any = { id: i, method, params }; if (sessionId) msg.sessionId = sessionId; ws.send(JSON.stringify(msg)); }); },
      close() { ws.close(); },
    });
  });
}

async function run(mute: boolean): Promise<any> {
  const server = createServer((_req, res) => { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(PAGE); });
  await new Promise<void>((r) => server.listen(HTTP, '127.0.0.1', r));
  const child = spawn(CHROME, ['--remote-debugging-port=' + PORT, '--user-data-dir=' + mkdtempSync((env.TEMP || '.') + '/ob-ad-'), '--no-first-run', '--no-default-browser-check', '--headless=new', '--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1', 'about:blank'], { stdio: 'ignore', windowsHide: true });
  const kill = () => { try { execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' }); } catch { /* gone */ } };
  try {
    let ver: any = null;
    for (let i = 0; i < 80 && !ver; i++) { try { ver = await (await fetch('http://127.0.0.1:' + PORT + '/json/version')).json(); } catch { await sleep(300); } }
    const b = await connect(ver.webSocketDebuggerUrl);
    const page: any = await b.send('Target.createTarget', { url: 'about:blank' });
    const A: string = ((await b.send('Target.attachToTarget', { targetId: page.targetId, flatten: true })) as any).sessionId; // 「DevTools」
    const B: string = ((await b.send('Target.attachToTarget', { targetId: page.targetId, flatten: true })) as any).sessionId; // 「插件」
    const meta = new Map<string, { hash: string; url: string; startLine: number; startColumn: number }>();
    const muted = new Set<string>();
    let pausesA = 0, pausesB = 0, mutes = 0, userBpHitsA = 0;
    let userBpId = '';
    b.on((m: any) => {
      if (m.method === 'Debugger.scriptParsed' && m.sessionId === B) meta.set(m.params.scriptId, { hash: m.params.hash, url: m.params.url, startLine: m.params.startLine, startColumn: m.params.startColumn });
      if (m.method === 'Debugger.paused' && m.sessionId === A) {
        pausesA++;
        if ((m.params.hitBreakpoints || []).includes(userBpId)) { userBpHitsA++; void b.send('Debugger.resume', {}, A); } // 「用户」看完断点后继续
      }
      if (m.method === 'Debugger.paused' && m.sessionId === B) {
        pausesB++;
        const loc = m.params.callFrames[0].location;
        void (async () => {
          const src: string = ((await b.send('Debugger.getScriptSource', { scriptId: loc.scriptId }, B)) as any).scriptSource;
          const md = meta.get(loc.scriptId);
          if (!isDebuggerStatementAt(src, loc.lineNumber, loc.columnNumber, md?.startLine ?? 0, md?.startColumn ?? 0)) return; // 不是 debugger 语句：交给「面板」（这里什么都不做）
          if (mute) {
            const p = muteBreakpointParams(loc, md);
            if (!muted.has(p.key)) { muted.add(p.key); mutes++; await b.send(p.method, p.params, B); }
          }
          await b.send('Debugger.resume', {}, B).catch(() => undefined);
        })();
      }
    });
    await b.send('Debugger.enable', {}, A);
    await b.send('Debugger.enable', {}, B);
    await b.send('Page.navigate', { url: 'http://127.0.0.1:' + HTTP + '/' }, A);
    await sleep(3000);
    const evalTicks = async () => ((await b.send('Runtime.evaluate', { expression: 'window.__ticks', returnByValue: true }, A)) as any)?.result?.value;
    const pausesAfterWarmup = pausesA;
    const ticks1 = await evalTicks();
    await sleep(2000);
    const ticks2 = await evalTicks();
    const steadyPauses = pausesA - pausesAfterWarmup;
    // 「用户」在 userWork 的 var y = x + 1 下普通断点：照常暂停
    const r: any = await b.send('Debugger.setBreakpointByUrl', { url: 'http://127.0.0.1:' + HTTP + '/', lineNumber: 2, columnNumber: 23 }, A);
    userBpId = r.breakpointId;
    await sleep(1500);
    await b.send('Debugger.removeBreakpoint', { breakpointId: userBpId }, A);
    return { mute, pausesA, pausesB, mutes, steadyPausesIn2s: steadyPauses, ticksMoved: typeof ticks1 === 'number' && typeof ticks2 === 'number' ? ticks2 - ticks1 : null, userBpHitsA };
  } finally {
    kill();
    server.close();
  }
}

const withMute = await run(true);
console.log('WITH-MUTE ' + JSON.stringify(withMute));
const control = await run(false);
console.log('CONTROL   ' + JSON.stringify(control));
const ok = withMute.steadyPausesIn2s === 0 && (withMute.ticksMoved ?? 0) > 50 && withMute.userBpHitsA > 0 && control.steadyPausesIn2s > 10;
console.log(ok ? 'PASS 设「这里不再暂停」后无限 debugger 不再暂停、页面照常运行、用户断点照常命中（对照组一直暂停）' : 'FAIL');
process.exit(ok ? 0 : 1);
