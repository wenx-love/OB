// Record the order of page-reset related CDP events in real Chrome (reload, navigation, script-less pages, iframe navigation).
// The extension listens to the same events through chrome.debugger; cdp-client.ts decides page resets from this order.
// Usage: RUN_NO=<id> node scripts/p47-reset-order-probe.mjs   (CHROME_PATH overrides the Chrome binary)
import { spawn, execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { readFileSync, existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const env = process.env;
const RUN_NO = String(env.RUN_NO || Date.now());
if (!/^[\w-]+$/.test(RUN_NO)) throw new Error('Invalid RUN_NO');
const CHROME = env.CHROME_PATH || 'C:/Users/Administrator/AppData/Local/Google/Chrome/Application/chrome.exe';
const PORT = 9466, HTTP = 8795;
const OUT = ROOT + 'test/acceptance/p47-reset-order-run' + RUN_NO + '.json';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const extraPages = {
  'noscript.html': '<!doctype html><p>no script</p>',
  'frame-host.html': '<!doctype html><iframe id="f" src="frame-a.html"></iframe><script>var host = 1;</script>',
  'frame-a.html': '<!doctype html><script>var a = 1;</script>',
  'frame-b.html': '<!doctype html><script>var b = 1;</script>',
};
const server = createServer((req, res) => {
  const name = String(req.url).split('?')[0].replace(/^\/+/, '');
  if (extraPages[name]) { res.writeHead(200, { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' }); res.end(extraPages[name]); return; }
  const file = ROOT + 'test-pages/' + name;
  if (!/^capture-scope[\w-]*\.(html|js)$/.test(name) || !existsSync(file)) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { 'Content-Type': name.endsWith('.js') ? 'text/javascript' : 'text/html', 'Cache-Control': 'no-store' });
  res.end(readFileSync(file));
});
await new Promise((r) => server.listen(HTTP, '127.0.0.1', r));
const profile = mkdtempSync((env.TEMP || ROOT) + '/ob-reset-probe-');
const child = spawn(CHROME, ['--remote-debugging-port=' + PORT, '--user-data-dir=' + profile, '--no-first-run', '--no-default-browser-check', '--window-size=1000,700', 'about:blank'], { stdio: 'ignore', windowsHide: true });
const kill = () => { try { execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' }); } catch { /* gone */ } };

const out = { schema: 'ob-recover.reset-order-probe/1', runNo: RUN_NO, startedAt: new Date().toISOString(), browser: null, steps: [] };
try {
  let targets = [];
  for (let i = 0; i < 75; i++) {
    try { targets = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json(); if (targets.some((t) => t.type === 'page')) break; } catch { /* starting */ }
    await sleep(200);
  }
  out.browser = (await (await fetch(`http://127.0.0.1:${PORT}/json/version`)).json()).Browser;
  const page = targets.find((t) => t.type === 'page');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  let id = 0; const waits = new Map(); let events = [];
  const watched = ['Debugger.globalObjectCleared', 'Runtime.executionContextsCleared', 'Runtime.executionContextCreated', 'Debugger.scriptParsed'];
  ws.onmessage = (m) => {
    const d = JSON.parse(m.data);
    if (d.id && waits.has(d.id)) { waits.get(d.id)(d); waits.delete(d.id); return; }
    if (!watched.includes(d.method)) return;
    const e = { method: d.method };
    if (d.method === 'Debugger.scriptParsed') { e.file = d.params.url.split('/').pop() || '(inline)'; e.contextId = d.params.executionContextId; }
    if (d.method === 'Runtime.executionContextCreated') { e.contextId = d.params.context.id; e.isDefault = d.params.context.auxData?.isDefault; e.frameId = d.params.context.auxData?.frameId; }
    events.push(e);
  };
  const send = (method, params = {}) => new Promise((r) => { const i = ++id; waits.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
  await send('Page.enable'); await send('Debugger.enable'); await send('Runtime.enable');
  const base = `http://127.0.0.1:${HTTP}/`;
  const step = async (label, fn) => { await sleep(300); events = []; await fn(); await sleep(1500); out.steps.push({ label, events }); };
  await step('navigate about:blank -> capture-scope-review.html', () => send('Page.navigate', { url: base + 'capture-scope-review.html' }));
  await step('reload capture-scope-review.html', () => send('Page.reload', {}));
  await step('reload capture-scope-review.html ignoreCache', () => send('Page.reload', { ignoreCache: true }));
  await step('navigate -> noscript.html', () => send('Page.navigate', { url: base + 'noscript.html' }));
  await step('reload noscript.html', () => send('Page.reload', {}));
  await step('navigate -> frame-host.html', () => send('Page.navigate', { url: base + 'frame-host.html' }));
  await step('iframe navigates frame-a -> frame-b', () => send('Runtime.evaluate', { expression: "document.getElementById('f').src = 'frame-b.html'" }));
  await step('location.reload() from page', () => send('Runtime.evaluate', { expression: 'location.reload()' }));
  ws.close();
  // summary: per step, how many clear events, and whether a top-level default context followed
  out.summary = out.steps.map((s) => ({
    label: s.label,
    contextsCleared: s.events.filter((e) => e.method === 'Runtime.executionContextsCleared').length,
    globalObjectCleared: s.events.filter((e) => e.method === 'Debugger.globalObjectCleared').length,
    defaultContextsCreated: s.events.filter((e) => e.method === 'Runtime.executionContextCreated' && e.isDefault).length,
    order: s.events.map((e) => e.method.split('.')[1] + (e.file ? ':' + e.file : '') + (e.isDefault !== undefined ? ':default=' + e.isDefault : '')),
  }));
} catch (e) {
  out.fatal = String(e);
} finally {
  out.finishedAt = new Date().toISOString();
  writeFileSync(OUT, JSON.stringify(out, null, 2) + '\n');
  server.close();
  kill();
}
console.log(JSON.stringify({ browser: out.browser, fatal: out.fatal, summary: out.summary }, null, 1));
console.log('wrote ' + OUT);
