// 2026-11-30：沙箱切出的解码代码算出的值，与页面里真实运行的解码函数逐个比较（都在浏览器里执行，不在 Node 里运行下载的代码）。
// 页面标签：本地页面加载归档脚本（网络全屏蔽，离开本地的顶层导航中止），在页面里对 N 个调用点求值，作为运行时真值；
// 空白标签：只执行 planSandboxProgram 切出的程序，对同样的调用求值。
// 运行：RUN_NO=<编号> [SCRIPT=路径] [ROOT_NAME=a4_0x3a5d] [N=300] npx tsx scripts/p47-sandbox-crosscheck.ts
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { createServer } from 'node:http';
import process from 'node:process';
import { parseCode } from '../src/core/parser.ts';
import { discoverDecoders } from '../src/core/decoder-discovery.ts';
import { computeCapturePlan } from '../src/core/capture-plan.ts';
import { collectDecoderCallSites, planManualCapture } from '../src/core/manual-capture-convert.ts';
import { planSandboxProgram, buildSandboxEval } from '../src/core/sandbox-decode.ts';

const ROOT = process.cwd();
const env = process.env;
const RUN_NO = String(env.RUN_NO || Date.now());
const SCRIPT = env.SCRIPT || ROOT + '/test/fixtures/real-ob-sites/nhsa-fuwu/run-20261130T0531Z/script.js';
const ROOT_NAME = env.ROOT_NAME || 'a4_0x3a5d';
const N = Number(env.N || 300);
const OUT = ROOT + '/test/acceptance/p47-sandbox-crosscheck-' + RUN_NO + '.json';
const CHROME = env.CHROME_PATH || 'C:/Users/Administrator/AppData/Local/Google/Chrome/Application/chrome.exe';
const PORT = 9531, HTTP = 8831, ORIGIN = 'http://127.0.0.1:' + HTTP;
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

const source = readFileSync(SCRIPT, 'utf8');
const vs = { scriptId: 's1', source, url: 'u', startLine: 0, startColumn: 0 };
const ast = parseCode(source);
const cand = discoverDecoders(source, 's1', 'u').candidates.find((c: any) => c.name === ROOT_NAME && c.confidence === 'high');
if (!cand) throw new Error('decoder not found');
const entry = computeCapturePlan(source, cand.location.start, ast).entry!;
const sites = collectDecoderCallSites(vs, entry);
const plan: any = planSandboxProgram(source, ROOT_NAME);
if (!plan.ok) throw new Error('sandbox plan: ' + plan.message);
const inSetup = (start: number) => plan.statements.some((s: any) => start >= s.start && start < s.end);
const biz = sites.filter((s: any) => !inSetup(s.start));
// 均匀抽样 N 个业务调用点，表达式用根名字加原文实参（与面板相同）
const step = Math.max(1, Math.floor(biz.length / N));
const exprs: string[] = [];
for (let i = 0; i < biz.length && exprs.length < N; i += step) {
  const p: any = planManualCapture(vs, entry, ROOT_NAME, biz[i].call);
  if (p.ok) exprs.push(p.expression);
}

function connect(wsUrl: string): Promise<any> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl); let id = 0; const pending = new Map<number, any>(); const listeners: any[] = [];
    ws.onmessage = (ev: any) => { const m = JSON.parse(String(ev.data)); if (!m.id) { for (const f of listeners) f(m); return; } const p = pending.get(m.id); if (p) { pending.delete(m.id); m.error ? p.reject(new Error(m.error.message)) : p.resolve(m.result); } };
    ws.onerror = () => reject(new Error('ws error'));
    ws.onopen = () => resolve({ send(method: string, params: any = {}, sessionId?: string) { return new Promise((res, rej) => { const i = ++id; pending.set(i, { resolve: res, reject: rej }); const msg: any = { id: i, method, params }; if (sessionId) msg.sessionId = sessionId; ws.send(JSON.stringify(msg)); }); }, on(f: any) { listeners.push(f); }, close() { ws.close(); } });
  });
}

async function main(): Promise<void> {
  const out: any = { runNo: RUN_NO, script: SCRIPT.replace(ROOT + '/', ''), rootName: ROOT_NAME, callSites: sites.length, business: biz.length, sampled: exprs.length, sandboxStatements: plan.statements.map((s: any) => [s.start, s.end, s.kind]) };
  const body = readFileSync(SCRIPT);
  const server = createServer((req: any, res: any) => {
    const name = String(req.url || '/').split('?')[0];
    if (name === '/big/app.js') { res.writeHead(200, { 'Content-Type': 'text/javascript' }); res.end(body); return; }
    if (name === '/big/') { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end('<!doctype html><meta charset="utf-8"><div id="app"></div><script src="/big/app.js"></script>'); return; }
    res.writeHead(404); res.end();
  });
  await new Promise<void>((r) => server.listen(HTTP, '127.0.0.1', r));
  const child = spawn(CHROME, ['--remote-debugging-port=' + PORT, '--user-data-dir=' + mkdtempSync((env.TEMP || ROOT) + '/ob-sbx-'), '--no-first-run', '--headless=new', '--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1', 'about:blank'], { stdio: 'ignore', windowsHide: true });
  const kill = () => { try { execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' }); } catch { /* gone */ } };
  try {
    let ver: any = null;
    for (let i = 0; i < 80 && !ver; i++) { try { ver = await (await fetch('http://127.0.0.1:' + PORT + '/json/version')).json(); } catch { await sleep(300); } }
    const b = await connect(ver.webSocketDebuggerUrl);
    const open = async (url: string) => { const t: any = await b.send('Target.createTarget', { url: 'about:blank' }); const sid: string = ((await b.send('Target.attachToTarget', { targetId: t.targetId, flatten: true })) as any).sessionId; await b.send('Page.enable', {}, sid); return sid; };
    const evalIn = async (sid: string, expression: string) => { const r: any = await b.send('Runtime.evaluate', { expression, returnByValue: true }, sid); return r.exceptionDetails ? { error: r.exceptionDetails.text + ' ' + (r.exceptionDetails.exception?.description ?? '').slice(0, 200) } : r.result.value; };
    // 页面：真实运行
    const pageSid = await open('about:blank');
    b.on((m: any) => { if (m.method === 'Fetch.requestPaused' && m.sessionId === pageSid) { const u = String(m.params.request.url); void b.send(u.startsWith(ORIGIN) ? 'Fetch.continueRequest' : 'Fetch.failRequest', u.startsWith(ORIGIN) ? { requestId: m.params.requestId } : { requestId: m.params.requestId, errorReason: 'Aborted' }, pageSid).catch(() => null); } });
    await b.send('Fetch.enable', { patterns: [{ urlPattern: '*', resourceType: 'Document', requestStage: 'Request' }] }, pageSid);
    await b.send('Page.navigate', { url: ORIGIN + '/big/' }, pageSid);
    await sleep(8000);
    const listJs = '[' + exprs.join(',') + ']';
    const truth = await evalIn(pageSid, `(function(){ try { return JSON.stringify(${listJs}); } catch (e) { return 'ERR ' + e; } })()`);
    // 空白标签：只跑切出的程序
    const sbxSid = await open('about:blank');
    const sbx = await evalIn(sbxSid, buildSandboxEval(plan, exprs));
    const t: any[] = typeof truth === 'string' && truth.startsWith('[') ? JSON.parse(truth) : null;
    const v: any[] = typeof sbx === 'string' && sbx.startsWith('[') ? JSON.parse(sbx) : null;
    out.truthError = t ? null : truth;
    out.sandboxError = v ? null : sbx;
    if (t && v) {
      let same = 0; const diff: any[] = [];
      exprs.forEach((e, i) => { if (t[i] === v[i]) same++; else if (diff.length < 8) diff.push({ expr: e, page: String(t[i]).slice(0, 40), sandbox: String(v[i]).slice(0, 40) }); });
      out.compare = { same, total: exprs.length, diff };
    }
    b.close();
  } finally {
    kill(); server.close();
    writeFileSync(OUT, JSON.stringify(out, null, 2));
    console.log(JSON.stringify(out, null, 1).slice(0, 2000));
  }
}
main();
