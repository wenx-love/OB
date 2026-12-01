/**
 * 2026-12-01 jianyu360 本地副本（真实 page_decrypt 文件，127.0.0.1，不访问网站）：插件跳过 debugger 语句后页面主线程不再响应。
 * 比较几种做法下页面是否还能响应、每秒新建多少段脚本、暂停多少次。两个调试会话：A 模拟 DevTools（Debugger 开着，不动），
 * B 模拟插件。页面每 2 秒向 iframe 发一条 decrypt 消息；断点设在 message 处理函数里（A 下，模拟用户），统计命中次数。
 * 做法（STRATEGY）：
 *   mute      ：B 停在 debugger 语句上就按脚本哈希设条件为 false 的断点再继续（第二十四轮的做法）
 *   resume    ：B 只继续，不设断点
 *   none      ：B 不处理（只有 A，模拟没装插件）
 *   blackbox  ：A、B 都把匿名脚本加入忽略列表（setBlackboxPatterns skipAnonymous；A 相当于 DevTools 设置里勾选「忽略匿名脚本」），B 遇到漏网的再继续
 *   blackboxB ：只有 B 把匿名脚本加入忽略列表（V8 要求所有会话都忽略才跳过，预期无效）
 * PAGE=jianyu（默认，真实 page_decrypt 副本）| url-recursion（自写：有 URL 的脚本里 function p(n){debugger;p(n+1)} 递归到栈溢出）
 *     | anon-recursion（自写：递归里每一步 Function("debugger")()，与 obfuscator.io 的 debugProtection 相同）
 * 运行：STRATEGY=mute PAGE=jianyu npx tsx scripts/p47-antidebug-cost-probe.ts
 */
import { createServer } from 'node:http';
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { env } from 'node:process';
import { isDebuggerStatementAt, muteBreakpointParams } from '../src/core/debugger-statement.ts';

const STRATEGY = env.STRATEGY || 'mute';
const SECONDS = Number(env.SECONDS || 20);
const PAGE = env.PAGE || 'jianyu';
const CHROME = env.CHROME_PATH || 'C:/Users/Administrator/AppData/Local/Google/Chrome/Application/chrome.exe';
const PORT = 9471, HTTP = 8871;
const ARCHIVE = 'test/fixtures/real-ob-sites/jianyu360/run-20261201/';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const html = readFileSync(ARCHIVE + 'index.html', 'utf8')
  .replace(/<script src='https:\/\/cdn-common\.jianyu360\.com\/cdn\/lib\/jsencrypt\/[^']+'><\/script>/, '<script>window.JSEncrypt=function(){};JSEncrypt.prototype.setPrivateKey=function(){};JSEncrypt.prototype.decrypt=function(){return false};</script>')
  .replace(/<script\s+src="https:\/\/jysentry[^"]+"[^>]*><\/script>/, '');
const files: Record<string, string> = {
  '/page_decrypt/index.html': html,
  '/page_decrypt/main-cabdead5.js': readFileSync(ARCHIVE + 'script.js', 'utf8'),
  '/page_decrypt/decrypt-pre1-242b92b6.js': readFileSync(ARCHIVE + 'decrypt-pre1-242b92b6.js', 'utf8'),
  '/page_decrypt/decrypt-pre2-cdc17915.js': readFileSync(ARCHIVE + 'decrypt-pre2-cdc17915.js', 'utf8'),
  '/parent.html': '<!doctype html><meta charset="utf-8"><iframe id="f" src="/page_decrypt/index.html"></iframe><script>window.__acks=0;addEventListener("message",function(e){if(e.data&&e.data.type==="after-decrypt")window.__acks++});setInterval(function(){try{document.getElementById("f").contentWindow.postMessage({type:"decrypt",base64Key:"QUJD",cipherText:"QUJD",fromOrigin:"*"},"*")}catch(e){}},2000);</script>',
};

// 自写的递归反调试页（父页同样每 2 秒发消息；iframe 里先跑递归，再注册 message 处理函数，断点设在处理函数里）
const RECURSION_JS = PAGE === 'url-recursion'
  ? 'function p(n){debugger;p(n+1)}\ntry{p(0)}catch(e){}\n'
  : 'function p(n){(function(){}).constructor("debu"+"gger").call("action");p(n+1)}\ntry{p(0)}catch(e){}\n';
if (PAGE !== 'jianyu') {
  files['/page_decrypt/index.html'] = '<!doctype html><meta charset="utf-8"><script src="/page_decrypt/main-cabdead5.js"></script>';
  files['/page_decrypt/main-cabdead5.js'] = RECURSION_JS + 'addEventListener("message",async function(n){if(n.data.type!=="decrypt")return;var t=1;\nvar u=await J[x(724,"(0wh")](t);});var J={a:1};function x(){return "a"}\n';
}
function connect(wsUrl: string): Promise<any> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl); let id = 0; const pending = new Map<number, any>(); const handlers: ((m: any) => void)[] = [];
    ws.onmessage = (ev: any) => { const m = JSON.parse(String(ev.data)); if (!m.id) { handlers.forEach((h) => h(m)); return; } const p = pending.get(m.id); if (p) { pending.delete(m.id); p(m); } };
    ws.onerror = () => reject(new Error('ws error'));
    ws.onopen = () => resolve({
      on(h: (m: any) => void) { handlers.push(h); },
      send(method: string, params: any = {}, sessionId?: string, timeoutMs = 30000): Promise<any> { return new Promise((res) => { const i = ++id; const t = setTimeout(() => { if (pending.has(i)) { pending.delete(i); res({ timeout: true }); } }, timeoutMs); pending.set(i, (m: any) => { clearTimeout(t); res(m); }); ws.send(JSON.stringify({ id: i, method, params, ...(sessionId ? { sessionId } : {}) })); }); },
      close() { ws.close(); },
    });
  });
}

const server = createServer((req, res) => { const p = String(req.url || '/').split('?')[0]; const body = files[p]; if (body === undefined) { res.writeHead(404); res.end(); return; } res.writeHead(200, { 'Content-Type': p.endsWith('.js') ? 'text/javascript' : 'text/html; charset=utf-8' }); res.end(body); });
await new Promise<void>((r) => server.listen(HTTP, '127.0.0.1', r));
const child = spawn(CHROME, ['--remote-debugging-port=' + PORT, '--user-data-dir=' + mkdtempSync((env.TEMP || '.') + '/ob-adc-'), '--headless=new', '--no-first-run', '--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1', 'about:blank'], { stdio: 'ignore', windowsHide: true });
const kill = () => { try { execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' }); } catch { /* gone */ } };
try {
  let ver: any = null;
  for (let i = 0; i < 80 && !ver; i++) { try { ver = await (await fetch('http://127.0.0.1:' + PORT + '/json/version')).json(); } catch { await sleep(300); } }
  const b = await connect(ver.webSocketDebuggerUrl);
  const page = (await b.send('Target.createTarget', { url: 'about:blank' })).result.targetId;
  const A = (await b.send('Target.attachToTarget', { targetId: page, flatten: true })).result.sessionId;
  const B = (await b.send('Target.attachToTarget', { targetId: page, flatten: true })).result.sessionId;
  const C = (await b.send('Target.attachToTarget', { targetId: page, flatten: true })).result.sessionId; // 只用来测响应
  const meta = new Map<string, any>();
  const muted = new Set<string>();
  let parsedB = 0, pausesA = 0, pausesB = 0, userHits = 0, mutes = 0;
  let userBp = '';
  b.on((m: any) => {
    if (m.method === 'Debugger.scriptParsed' && m.sessionId === B) { parsedB++; meta.set(m.params.scriptId, m.params); }
    if (m.method === 'Debugger.paused' && m.sessionId === A) {
      pausesA++;
      if ((m.params.hitBreakpoints || []).includes(userBp)) { userHits++; void b.send('Debugger.resume', {}, A); }
    }
    if (m.method === 'Debugger.paused' && m.sessionId === B && STRATEGY !== 'none') {
      pausesB++;
      const loc = m.params.callFrames[0].location;
      void (async () => {
        const r = await b.send('Debugger.getScriptSource', { scriptId: loc.scriptId }, B);
        const md = meta.get(loc.scriptId);
        if (!isDebuggerStatementAt(r.result?.scriptSource ?? '', loc.lineNumber, loc.columnNumber, md?.startLine ?? 0, md?.startColumn ?? 0)) return;
        if (STRATEGY === 'mute') {
          const p = muteBreakpointParams(loc, { hash: md?.hash, url: md?.url });
          if (!muted.has(p.key)) { muted.add(p.key); mutes++; await b.send(p.method, p.params, B); }
        }
        await b.send('Debugger.resume', {}, B);
      })();
    }
  });
  await b.send('Debugger.enable', {}, A);
  await b.send('Debugger.enable', {}, B); // none 时也开着以便计数 scriptParsed（不处理暂停）
  if (STRATEGY === 'blackbox' || STRATEGY === 'blackboxB') {
    const rb = await b.send('Debugger.setBlackboxPatterns', { patterns: [], skipAnonymous: true }, B);
    if (rb.error) console.log('setBlackboxPatterns(B) error: ' + JSON.stringify(rb.error));
    if (STRATEGY === 'blackbox') { const ra = await b.send('Debugger.setBlackboxPatterns', { patterns: [], skipAnonymous: true }, A); if (ra.error) console.log('setBlackboxPatterns(A) error: ' + JSON.stringify(ra.error)); }
  }
  await b.send('Page.navigate', { url: 'http://127.0.0.1:' + HTTP + '/parent.html' }, C);
  await sleep(2500);
  // 「用户」在 message 处理函数里下断点（A 会话）
  const src = files['/page_decrypt/main-cabdead5.js'];
  const r = await b.send('Debugger.setBreakpointByUrl', { url: 'http://127.0.0.1:' + HTTP + '/page_decrypt/main-cabdead5.js', lineNumber: 0, columnNumber: src.indexOf('var u=await J[x(724') }, A);
  userBp = r.result?.breakpointId ?? '';
  const samples: number[] = [];
  let unresponsive = 0;
  const parsedAt0 = parsedB;
  const t0 = Date.now();
  while (Date.now() - t0 < SECONDS * 1000) {
    const s = Date.now();
    const e = await b.send('Runtime.evaluate', { expression: '1+1', returnByValue: true }, C, 2000);
    if (e.timeout) unresponsive++; else samples.push(Date.now() - s);
    await sleep(500);
  }
  const acks = await b.send('Runtime.evaluate', { expression: 'window.__acks', returnByValue: true }, C, 3000);
  samples.sort((x, y) => x - y);
  console.log(JSON.stringify({
    strategy: STRATEGY, page: PAGE, seconds: SECONDS,
    responsive: samples.length, unresponsive2s: unresponsive, medianMs: samples[Math.floor(samples.length / 2)] ?? null,
    scriptsParsedPerSec: Math.round((parsedB - parsedAt0) / SECONDS), pausesA, pausesB, mutes, userBreakpointHits: userHits,
    decryptReplies: acks.timeout ? 'timeout' : acks.result?.result?.value,
  }));
  b.close();
} finally { kill(); server.close(); }
process.exit(0);
