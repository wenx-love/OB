// U 行独立复核：分块代码栏的跨块选区、复制和远块搜索跳转。
// 运行：RUN_NO=20261129-U-review npx tsx scripts/p47-u-chunk-review.ts
// 只做本地扩展面板操作，不访问网站。断点标记另由 p47-m-signature-accept 的 M-chunk 运行覆盖。
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import process from 'node:process';

const ROOT = process.cwd();
const env = process.env;
const DIST = env.DIST_OVERRIDE || ROOT + '/dist';
const RUN_NO = String(env.RUN_NO || Date.now());
if (!/^[\w-]+$/.test(RUN_NO)) throw new Error('Invalid RUN_NO');
const OUT = ROOT + '/test/acceptance/p47-u-chunk-review-run' + RUN_NO + '.json';
const CHROME = env.CHROME_PATH || 'C:/Users/Administrator/AppData/Local/Google/Chrome/Application/chrome.exe';
const PORT = 9498;
const FE = 'devtools://devtools/bundled/';
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const sha = (b: any) => createHash('sha256').update(b).digest('hex');
const SHOW = (p: string) => `(async function(p){var m=await import('${FE}ui/legacy/legacy.js');var iv=m.InspectorView.InspectorView.instance();var id=iv.tabbedPane.tabIds().find(function(x){return x.indexOf(p)>=0});if(!id)return {error:'no tab '+p};await iv.showPanel(id);return {selected:iv.tabbedPane.selectedTabId}})(${JSON.stringify(p)})`;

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
          const timer = setTimeout(() => { pending.delete(i); rej(new Error('CDP timeout: ' + method)); }, 30000);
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
  const out: any = { schema: 'ob-recover.u-chunk-review/1', runNo: RUN_NO, startedAt: new Date().toISOString(), dist: {}, checks: [], steps: {} };
  for (const f of ['background.js', 'devtools.js', 'panel.js', 'sandbox.js']) out.dist[f] = sha(readFileSync(DIST + '/' + f));
  const save = () => writeFileSync(OUT, JSON.stringify(out, null, 2));
  const check = (name: string, pass: boolean, actual: any) => { out.checks.push({ name, pass, actual }); console.log((pass ? 'PASS ' : 'FAIL ') + name + ' ' + JSON.stringify(actual).slice(0, 500)); save(); };
  save();
  const PROFILE = mkdtempSync((env.TEMP || ROOT) + '/ob-u-chunk-');
  const child = spawn(CHROME, ['--remote-debugging-port=' + PORT, '--user-data-dir=' + PROFILE, '--no-first-run', '--no-default-browser-check',
    '--disable-gpu', '--window-size=1600,1000', '--enable-unsafe-extension-debugging', 'about:blank'], { stdio: 'ignore', windowsHide: true });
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
    await sleep(1200);
    const page = await b.send('Target.createTarget', { url: 'about:blank' });
    await sleep(600);
    await b.send('Target.openDevTools', { targetId: page.targetId });
    await sleep(5000);
    const tg0 = await b.send('Target.getTargets');
    const dt = tg0.targetInfos.find((t: any) => t.type === 'page' && String(t.url).startsWith('devtools://'));
    if (!dt) throw new Error('devtools target not found');
    const dsid: string = (await b.send('Target.attachToTarget', { targetId: dt.targetId, flatten: true })).sessionId;
    const ev = async (sid: string, expression: string, ms = 30000) => {
      const r: any = await Promise.race([b.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true, userGesture: true }, sid), sleep(ms).then(() => ({ timeout: true }))]);
      if (r.timeout) return { timeout: true };
      return r.exceptionDetails ? { error: r.exceptionDetails.text + ' ' + String(r.exceptionDetails.exception?.description ?? '').slice(0, 200) } : r.result.value;
    };
    const until = async (fn: () => Promise<any>, ms = 20000, stepMs = 300): Promise<any> => {
      const t0 = Date.now();
      while (Date.now() - t0 < ms) { let v: any = null; try { v = await fn(); } catch { v = null; } if (v) return v; await sleep(stepMs); }
      return null;
    };
    await ev(dsid, SHOW('OB-Recover'));
    await sleep(2000);
    const pt: any = await until(async () => {
      const tg = await b.send('Target.getTargets');
      return tg.targetInfos.find((t: any) => String(t.url).indexOf(extId + '/panel.html') >= 0) || null;
    }, 15000, 300);
    if (!pt) throw new Error('panel target not found');
    const psid: string = (await b.send('Target.attachToTarget', { targetId: pt.targetId, flatten: true })).sessionId;
    const pn = (expr: string, ms = 15000) => ev(psid, expr, ms);
    await until(async () => (await pn(`typeof globalThis.__obRecoverPanel?.renderPaneForTest === 'function'`)) === true ? true : null, 15000);

    const lines: string[] = [];
    for (let i = 0; i < 1000; i++) lines.push('line ' + String(i).padStart(4, '0') + ' value-' + i + (i === 850 ? ' NEEDLE_FAR' : ''));
    const code = lines.join('\n');
    const renderMs = await pn(`globalThis.__obRecoverPanel.renderPaneForTest('recovered', ${JSON.stringify(code)})`, 60000);
    out.steps.renderMs = renderMs;
    const layout = await pn(`(() => { const pre = document.getElementById('code-recovered'); const row = pre.querySelector('tr.code-row[data-ln="850"]'); const rr = row && row.getBoundingClientRect(); return { rows: pre.querySelectorAll('tr.code-row').length, chunks: pre.querySelectorAll('.code-chunk').length, first: pre.querySelector('.code-chunk')?.getBoundingClientRect().height, scrollHeight: pre.scrollHeight, clientHeight: pre.clientHeight, row850: rr ? { top: rr.top, bottom: rr.bottom, height: rr.height } : null }; })()`);
    out.steps.layout = layout;
    check('分块渲染：1000 行切成多块且行 DOM 完整', layout && layout.rows === 1000 && layout.chunks === 5, layout);
    await pn(`(() => { window.__chunkCopy = null; if (!window.__chunkCopyHook) { window.__chunkCopyHook = true; window.addEventListener('copy', (e) => { window.__chunkCopy = e.clipboardData.getData('text/plain'); }); } return 1; })()`);

    // 选区从第 198 行跨到第 202 行，跨过一个分块边界。
    const sel = await pn(`(() => {
      const pre = document.getElementById('code-recovered');
      const rows = pre.querySelectorAll('tr.code-row');
      const a = rows[198].cells[1], b = rows[202].cells[1];
      const r = document.createRange();
      r.setStart(a, 0);
      r.setEnd(b, b.childNodes.length);
      const s = getSelection(); s.removeAllRanges(); s.addRange(r);
      return { from: Number(rows[198].dataset.ln), to: Number(rows[202].dataset.ln), text: s.toString(), chunks: pre.querySelectorAll('.code-chunk').length };
    })()`);
    out.steps.selection = sel;
    const expected = lines.slice(198, 203).join('\n');
    check('跨块选区包含 5 行且不丢内容', !!sel && sel.from === 198 && sel.to === 202 && sel.text === expected, { from: sel?.from, to: sel?.to, textHead: String(sel?.text).slice(0, 80) });
    const execCopy = await pn(`document.execCommand('copy')`);
    await sleep(250);
    const copied = await pn('window.__chunkCopy'); out.steps.execCopy = execCopy;
    out.steps.copied = copied;
    check('跨块选区 Ctrl+C 复制的是无行号的原文 5 行', copied === expected, { copiedHead: String(copied).slice(0, 120), expectedHead: expected.slice(0, 120) });

    // 远块搜索：目标在 850 行，初始视口看不到。
    const search = await pn(`(() => { const i = document.getElementById('search-recovered'); i.value = 'NEEDLE_FAR'; i.dispatchEvent(new Event('input', { bubbles: true })); i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); return 1; })()`, 15000);
    await sleep(800);
    const found = await pn(`(() => { const pre = document.getElementById('code-recovered'); const cur = pre.querySelector('.search-highlight.current'); const pr = pre.getBoundingClientRect(); const r = cur && cur.getBoundingClientRect(); return { count: document.getElementById('search-count-recovered').textContent, line: cur ? Number(cur.closest('tr.code-row').dataset.ln) : null, text: cur ? cur.textContent : null, visible: !!r && r.top >= pr.top && r.bottom <= pr.bottom, scrollTop: Math.round(pre.scrollTop), chunk: cur ? Number(cur.closest('.code-chunk').dataset.chunk) : null }; })()`);
    out.steps.search = { search, found };
    check('远块搜索跳转到第 850 行并滚入可视区', !!found && found.count && /^1\/1/.test(found.count) && found.line === 850 && found.text === 'NEEDLE_FAR' && found.visible === true && found.scrollTop > 0, found);
  } catch (e: any) {
    out.fatal = String(e && e.message ? e.message : e);
    console.log('FATAL ' + out.fatal);
  } finally {
    clearTimeout(watchdog);
    try { b?.close(); } catch { /* ignore */ }
    kill();
    out.finishedAt = new Date().toISOString();
    save();
  }
  const failed = out.checks.filter((c: any) => !c.pass).length + (out.fatal ? 1 : 0);
  console.log('wrote ' + OUT + ' checks ' + out.checks.length + ' failed ' + failed);
  process.exit(failed === 0 ? 0 : 1);
}

main();
