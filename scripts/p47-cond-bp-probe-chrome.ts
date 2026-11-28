// 2026-11-28 诊断：Chrome 里断点条件读取 new Error().stack 是否可行，调用者位置与 callFrames[1] 是否一致。
// 为「同一调用点观测够了就不再暂停」做准备。只访问内联的 data: 页面，不加载扩展。
// 运行：.\node_modules\.bin\tsx.cmd scripts/p47-cond-bp-probe-chrome.ts
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import process from 'node:process';

const ROOT = process.cwd();
const CHROME = process.env.CHROME_PATH || 'C:/Users/Administrator/AppData/Local/Google/Chrome/Application/chrome.exe';
const PORT = 9488;
const NL = String.fromCharCode(10);
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const JS = [
  'function dec(i) {',
  '  return ["a", "b", "c"][i];',
  '}',
  'function biz() {',
  '  var al = dec;',
  '  return al(1) + "|" + dec(2);',
  '}',
  'window.calls = 0;',
  'setInterval(function () { biz(); window.calls++; }, 100);',
  '//# sourceURL=http://probe.local/probe.js',
].join(NL);

async function main() {
  const profile = mkdtempSync((process.env.TEMP || ROOT) + '/ob-condbp-');
  const child = spawn(CHROME, ['--remote-debugging-port=' + PORT, '--user-data-dir=' + profile, '--no-first-run', '--no-default-browser-check', 'about:blank'], { stdio: 'ignore', windowsHide: true });
  const out: any = {};
  try {
    let ver: any = null;
    for (let i = 0; i < 80 && !ver; i++) { try { ver = await (await fetch('http://127.0.0.1:' + PORT + '/json/version')).json(); } catch { await sleep(300); } }
    out.browser = ver.Browser;
    const ws = new WebSocket(ver.webSocketDebuggerUrl);
    await new Promise((r) => (ws.onopen = r));
    let id = 0; const pend = new Map<number, any>(); const pauses: any[] = []; let scriptId = ''; let onPause: any = null; let sid = '';
    const send = (method: string, params: any = {}) => new Promise<any>((r) => { const i = ++id; pend.set(i, r); ws.send(JSON.stringify({ id: i, method, params, sessionId: sid || undefined })); });
    ws.onmessage = (e: any) => {
      const m = JSON.parse(String(e.data));
      if (m.id && pend.has(m.id)) { pend.get(m.id)(m.result ?? { error: m.error }); pend.delete(m.id); }
      if (m.method === 'Debugger.paused') { pauses.push(m.params); if (onPause) onPause(m.params); else send('Debugger.resume'); }
      if (m.method === 'Debugger.scriptParsed' && m.params.url === 'http://probe.local/probe.js') scriptId = m.params.scriptId;
    };
    const tgt = await send('Target.createTarget', { url: 'about:blank' });
    sid = (await send('Target.attachToTarget', { targetId: tgt.targetId, flatten: true })).sessionId;
    await send('Runtime.enable');
    await send('Debugger.enable');
    await send('Runtime.evaluate', { expression: JS });
    for (let i = 0; i < 30 && !scriptId; i++) await sleep(100);
    out.scriptId = scriptId;
    // the stack seen from inside the paused frame
    const bp0 = await send('Debugger.setBreakpoint', { location: { scriptId, lineNumber: 1, columnNumber: 2 } });
    out.stackFromFrame = await new Promise((resolve) => {
      onPause = async (p: any) => {
        onPause = null;
        const r = await send('Debugger.evaluateOnCallFrame', { callFrameId: p.callFrames[0].callFrameId, expression: 'String(new Error().stack)', returnByValue: true });
        resolve({ stack: String(r.result?.value).split(NL).slice(0, 5), callFrames: p.callFrames.slice(0, 3).map((f: any) => f.functionName + '@' + f.location.lineNumber + ':' + f.location.columnNumber) });
        send('Debugger.resume');
      };
    });
    await send('Debugger.removeBreakpoint', { breakpointId: bp0.breakpointId });
    const conds: Record<string, string> = {
      always: 'true',
      never: 'false',
      // skip the call made at line 6 col 23 (1-based) = callFrames[1] 5:22 for dec(2)
      skipSecondCall: 'String(new Error().stack).indexOf("probe.js:6:24") < 0',
    };
    for (const [name, cond] of Object.entries(conds)) {
      pauses.length = 0;
      const bp = await send('Debugger.setBreakpoint', { location: { scriptId, lineNumber: 1, columnNumber: 2 }, condition: cond });
      await sleep(1000);
      await send('Debugger.removeBreakpoint', { breakpointId: bp.breakpointId });
      const callers: Record<string, number> = {};
      for (const p of pauses) { const k = p.callFrames[1].location.lineNumber + ':' + p.callFrames[1].location.columnNumber; callers[k] = (callers[k] || 0) + 1; }
      out[name] = { pauses: pauses.length, callers };
    }
    out.pageCalls = (await send('Runtime.evaluate', { expression: 'window.calls', returnByValue: true })).result?.value;
    ws.close();
  } finally {
    try { execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' }); } catch { /* gone */ }
  }
  console.log(JSON.stringify(out, null, 1));
  writeFileSync(ROOT + '/test/acceptance/p47-cond-bp-probe-chrome.json', JSON.stringify(out, null, 2));
}
main();
