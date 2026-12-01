/**
 * 2026-12-01 jianyu360「还是不行」：页面里调用解码函数会重新赋值它自己（const _=l 抓住的是外层函数，每次调用都执行 l=function…），
 * V8 的 throwOnSideEffect 一律拒绝，插件读不到任何页面解码值，沙箱无法用运行时值核对。新的信任来源是「页面此刻的字符串数组
 * 与沙箱旋转后的数组相同」。这里在真实 Chrome（headless，只访问 127.0.0.1）里核对这条路上的每个前提：
 *   ① 断点停在 ES module 的函数里，按别名调用解码函数 x(1,"k") 被 V8 按副作用拒绝（与 jianyu360 相同）；
 *   ② 同一帧里只读求值字符串数组摘要 stateDigestExpression('C()') 允许，得到字符串；
 *   ③ 插件的沙箱程序（planSandboxProgram + buildSandboxCheck，逐字原文、含写在声明之前的旋转和 self-defending 格式自检）
 *      在另一个空白页里运行：摘要与 ② 相同、正序倒序一致、值等于页面自己算出的值。
 * 页面是自写的合成模块（结构仿 obfuscator.io：自替换数组函数、自替换解码函数、const _=l、声明之前的旋转、newState 格式自检），不含第三方代码。
 */
import { createServer } from 'node:http';
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { env } from 'node:process';
import { planSandboxProgram, buildSandboxCheck, stateDigestExpression } from '../src/core/sandbox-decode.ts';

const CHROME = env.CHROME_PATH || 'C:/Users/Administrator/AppData/Local/Google/Chrome/Application/chrome.exe';
const PORT = 9468, HTTP = 8868;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const STRS = Array.from({ length: 20 }, (_, i) => 's' + i);
const MODULE = [
  'const _=l;',
  // 旋转写在声明之前（声明会提升），与 jianyu360 相同；W(5,"q") 等于 "7sq" 时停（数组转到 s3 开头）
  '(function(n,x){const W=l,e=n();for(;[];)try{if(W(5,"q")===x)break;e.push(e.shift())}catch(o){e.push(e.shift())}})(C,"7sq");',
  'function C(){const n=' + JSON.stringify(STRS) + ';return C=function(){return n},C()}',
  // 解码：把数组项倒过来再接上 key；第一次用时做 newState 格式自检（原文是紧凑写法才通过，否则死循环里用 Math.random）
  'function l(n,x){const W=C();return l=function(e,o){e=e-1;let c=W[e];if(l.init===void 0){const d=function(){this.f=function(){return"newState"},this.r="\\\\w+ *\\\\(\\\\) *{\\\\w+ *[\'|\\"].+[\'|\\"];? *}"};if(!new RegExp(new d().r).test(new d().f.toString()))for(;;)Math.random();n=arguments,l.init=!![]}const r=e+W[0],f=n[r];if(f)return f;c=c.split("").reverse().join("")+o;n[r]=c;return c},l(n,x)}',
  'async function run(){const x=_;const a=x(1,"k"),b=x(6,"z");window.__truth=[a,b];await 0;debugger;return a+b}',
  'run();',
].join('\n');
const PAGE = '<!doctype html><meta charset="utf-8"><title>state probe</title><script type="module" src="/m.js"></script>';

function connect(wsUrl: string): Promise<any> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl); let id = 0; const pending = new Map<number, any>(); const handlers: ((m: any) => void)[] = [];
    ws.onmessage = (ev: any) => { const m = JSON.parse(String(ev.data)); if (!m.id) { handlers.forEach((h) => h(m)); return; } const p = pending.get(m.id); if (p) { pending.delete(m.id); p(m); } };
    ws.onerror = () => reject(new Error('ws error'));
    ws.onopen = () => resolve({
      on(h: (m: any) => void) { handlers.push(h); },
      send(method: string, params: any = {}, sessionId?: string): Promise<any> { return new Promise((res) => { const i = ++id; pending.set(i, res); ws.send(JSON.stringify({ id: i, method, params, ...(sessionId ? { sessionId } : {}) })); }); },
      close() { ws.close(); },
    });
  });
}

const server = createServer((req, res) => {
  if (req.url === '/m.js') { res.writeHead(200, { 'Content-Type': 'text/javascript' }); res.end(MODULE); return; }
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(PAGE);
});
await new Promise<void>((r) => server.listen(HTTP, '127.0.0.1', r));
const child = spawn(CHROME, ['--remote-debugging-port=' + PORT, '--user-data-dir=' + mkdtempSync((env.TEMP || '.') + '/ob-sp-'), '--headless=new', '--no-first-run', '--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1', 'about:blank'], { stdio: 'ignore', windowsHide: true });
const kill = () => { try { execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' }); } catch { /* gone */ } };
let ok = false;
try {
  let ver: any = null;
  for (let i = 0; i < 80 && !ver; i++) { try { ver = await (await fetch('http://127.0.0.1:' + PORT + '/json/version')).json(); } catch { await sleep(300); } }
  const b = await connect(ver.webSocketDebuggerUrl);
  const page = (await b.send('Target.createTarget', { url: 'about:blank' })).result.targetId;
  const S = (await b.send('Target.attachToTarget', { targetId: page, flatten: true })).result.sessionId;
  let pausedFrame: string | null = null;
  b.on((m: any) => { if (m.method === 'Debugger.paused' && m.sessionId === S) pausedFrame = m.params.callFrames[0].callFrameId; });
  await b.send('Debugger.enable', {}, S);
  await b.send('Page.navigate', { url: 'http://127.0.0.1:' + HTTP + '/' }, S);
  for (let i = 0; i < 50 && !pausedFrame; i++) await sleep(200);
  if (!pausedFrame) throw new Error('页面没有停在 debugger');
  const ev = (expression: string, extra: any = {}) => b.send('Debugger.evaluateOnCallFrame', { callFrameId: pausedFrame, expression, silent: true, throwOnSideEffect: true, ...extra }, S);
  const call = await ev('x(3,"k")');
  const blocked = !!call.result?.exceptionDetails && /side-effect/i.test(JSON.stringify(call.result.exceptionDetails));
  const dig = await ev(stateDigestExpression('C()'));
  const pageState = dig.result?.result?.type === 'string' ? dig.result.result.value : null;
  const truth = (await ev('window.__truth', { returnByValue: true })).result?.result?.value;
  await b.send('Debugger.resume', {}, S);

  const plan: any = planSandboxProgram(MODULE, 'l');
  if (!plan.ok) throw new Error('沙箱程序：' + plan.message);
  const blank = (await b.send('Target.createTarget', { url: 'about:blank' })).result.targetId;
  const S2 = (await b.send('Target.attachToTarget', { targetId: blank, flatten: true })).result.sessionId;
  const sb = await b.send('Runtime.evaluate', { expression: buildSandboxCheck(plan, ['l(1, "k")', 'l(6, "z")', 'l(3, "k")']), returnByValue: true }, S2);
  const out = sb.result?.result?.value ? JSON.parse(sb.result.result.value) : { error: JSON.stringify(sb.result?.exceptionDetails ?? sb).slice(0, 300) };

  const report = {
    '① 页面里按别名调用解码函数被 V8 按副作用拒绝': blocked,
    '② 同一帧里只读求值字符串数组摘要': pageState,
    '③ 沙箱摘要': out.state, '沙箱正序倒序不一致': out.orderDependent, '沙箱值': out.values, '页面自己算出的值': truth,
    '沙箱程序切出的语句': plan.statements.map((s: any) => s.kind),
  };
  console.log(JSON.stringify(report, null, 1));
  ok = blocked && typeof pageState === 'string' && pageState === out.state && out.orderDependent === 0
    && Array.isArray(truth) && out.values[0] === truth[0] && out.values[1] === truth[1] && typeof out.values[2] === 'string';
  b.close();
} finally {
  kill();
  server.close();
}
console.log(ok ? 'PASS 模块里按别名调用解码函数被拒；只读取到的页面字符串数组摘要与沙箱旋转后相同；沙箱值等于页面自己算出的值' : 'FAIL');
process.exit(ok ? 0 : 1);
