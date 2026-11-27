// 第二阶段「同一份还原视图」：真实 Chromium DevTools 面板验收。
// 在项目根目录运行：.\node_modules\.bin\tsx.cmd scripts/p47-unified-view-accept.ts
// 受控页 test-pages/unified-view.html：var sum = 1 + 2；run() 执行两处 dec(0x101)；later()、shadowed() 不执行。
// 检查：无证据时只有静态化简；有证据后视图同时有 3 和两处 "beta"，另两处保留原调用；
//       「还原」「应用已验证替换」的先后顺序不改变结果；转换报告的行列指向原文；原文不被修改。
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import process from 'node:process';

const ROOT = process.cwd();
const env = process.env;
const DIST = env.DIST_OVERRIDE || ROOT + '/dist';
const RUN_NO = String(env.RUN_NO || Date.now());
if (!/^[\w-]+$/.test(RUN_NO)) throw new Error('Invalid RUN_NO');
const OUT = ROOT + '/test/acceptance/p47-unified-view-run' + RUN_NO + '.json';
const CHROME = env.CHROME_PATH || 'C:/Users/Administrator/AppData/Local/Google/Chrome/Application/chrome.exe';
const PORT = 9482;
const HTTP = 8792;
const ORIGIN = 'http://127.0.0.1:' + HTTP;
const PAGE = ORIGIN + '/unified-view.html';
const FILE = 'unified-view.js';
const RESOLVER_RULES = 'MAP * ~NOTFOUND , EXCLUDE 127.0.0.1';
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const sha = (b: any) => createHash('sha256').update(b).digest('hex');
const SHOW = `(async function(){var m=await import('devtools://devtools/bundled/ui/legacy/legacy.js');var iv=m.InspectorView.InspectorView.instance();var id=iv.tabbedPane.tabIds().find(function(x){return x.indexOf('OB-Recover')>=0});await iv.showPanel(id);return iv.tabbedPane.selectedTabId})()`;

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

async function main(): Promise<void> {
  if (existsSync(OUT)) { console.log('REFUSED: output exists ' + OUT); process.exit(2); }
  const T0 = Date.now();
  const source = readFileSync(ROOT + '/test-pages/' + FILE, 'utf8');
  const out: any = {
    schema: 'ob-recover.unified-view-accept/1', runNo: RUN_NO, startedAt: new Date(T0).toISOString(),
    note: 'local controlled page only; non-local hosts unresolvable',
    dist: {} as Record<string, string>, page: { file: FILE, sha256: sha(source) }, steps: [] as any[], checks: [] as any[],
  };
  for (const f of ['background.js', 'devtools.js', 'panel.js', 'sandbox.js']) out.dist[f] = sha(readFileSync(DIST + '/' + f));
  const save = () => writeFileSync(OUT, JSON.stringify(out, null, 2));
  const log = (name: string, value: any) => { out.steps.push({ t: Date.now() - T0, name, value }); save(); };
  const check = (name: string, pass: boolean, actual: any) => {
    out.checks.push({ name, pass, actual });
    console.log((pass ? 'PASS ' : 'FAIL ') + name + ' ' + JSON.stringify(actual).slice(0, 260));
    save();
  };
  save();

  const server = createServer((req: any, res: any) => {
    const name = String(req.url || '/').split('?')[0].replace(/^\/+/, '');
    if (name !== 'unified-view.html' && name !== FILE) { res.writeHead(404); res.end('nf'); return; }
    res.writeHead(200, { 'Content-Type': name.endsWith('.js') ? 'text/javascript' : 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(readFileSync(ROOT + '/test-pages/' + name));
  });
  await new Promise<void>((r, j) => { server.once('error', j); server.listen(HTTP, '127.0.0.1', r); });
  const PROFILE = mkdtempSync((env.TEMP || ROOT) + '/ob-unified-view-');
  const child = spawn(CHROME, ['--remote-debugging-port=' + PORT, '--user-data-dir=' + PROFILE, '--no-first-run', '--no-default-browser-check',
    '--disable-gpu', '--window-size=1600,1000', '--host-resolver-rules=' + RESOLVER_RULES, '--enable-unsafe-extension-debugging', 'about:blank'], { stdio: 'ignore', windowsHide: true });
  const kill = () => { if (child.pid && child.exitCode === null) { try { execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' }); } catch { /* gone */ } } };
  const watchdog = setTimeout(() => { out.abortedBy = 'global cap 6min'; save(); kill(); process.exit(3); }, 6 * 60000);
  let b: any;
  try {
    let ver: any = null;
    for (let i = 0; i < 80 && !ver; i++) {
      try { ver = await (await fetch('http://127.0.0.1:' + PORT + '/json/version', { signal: AbortSignal.timeout(2000) })).json(); } catch { await sleep(300); }
    }
    if (!ver) throw new Error('browser debug port unreachable');
    out.browser = ver.Browser;
    b = await connect(ver.webSocketDebuggerUrl);
    await b.send('Target.setDiscoverTargets', { discover: true });
    const extId: string = (await b.send('Extensions.loadUnpacked', { path: DIST })).id;
    await sleep(1500);
    const page = await b.send('Target.createTarget', { url: 'about:blank' });
    await sleep(800);
    const pageSid: string = (await b.send('Target.attachToTarget', { targetId: page.targetId, flatten: true })).sessionId;
    await b.send('Page.enable', {}, pageSid);
    await b.send('Runtime.enable', {}, pageSid);
    await b.send('Target.openDevTools', { targetId: page.targetId });
    await sleep(6000);
    const tg0 = await b.send('Target.getTargets');
    const dt = tg0.targetInfos.find((t: any) => t.type === 'page' && String(t.url).startsWith('devtools://'));
    const dsid: string = (await b.send('Target.attachToTarget', { targetId: dt.targetId, flatten: true })).sessionId;
    await b.send('Runtime.evaluate', { expression: SHOW, awaitPromise: true, returnByValue: true }, dsid);
    await sleep(2500);
    const tg1 = await b.send('Target.getTargets');
    const pt = tg1.targetInfos.find((t: any) => String(t.url).indexOf(extId + '/panel.html') >= 0);
    const psid: string = (await b.send('Target.attachToTarget', { targetId: pt.targetId, flatten: true })).sessionId;
    await b.send('Runtime.enable', {}, psid);

    const ev = async (sid: string, expr: string): Promise<any> => {
      const r = await b.send('Runtime.evaluate', { expression: expr, returnByValue: true }, sid);
      if (r.exceptionDetails) throw new Error('eval: ' + (r.exceptionDetails.exception?.description || r.exceptionDetails.text));
      return r.result.value;
    };
    const panel = (expr: string) => ev(psid, expr);
    const text = (id: string): Promise<string> => panel(`(document.getElementById(${JSON.stringify(id)})||{}).textContent||''`);
    const click = (id: string) => panel(`document.getElementById(${JSON.stringify(id)}).click(),1`);
    const waitFor = async (what: string, fn: () => Promise<any>, ms: number) => {
      const t = Date.now();
      let last: any;
      while (Date.now() - t < ms) { last = await fn().catch((e) => ({ error: String(e.message || e) })); if (last && last.ok) return last; await sleep(300); }
      throw new Error('timeout waiting for ' + what + ': ' + JSON.stringify(last).slice(0, 300));
    };
    const select = () => panel(`(function(){var li=[].slice.call(document.querySelectorAll('#script-list li')).find(function(x){return x.title.endsWith('/${FILE}')});if(!li)return false;li.click();return true})()`);
    const waitSelectable = () => waitFor('selectable', async () => {
      if (!(await select())) return { ok: false };
      const r = await panel('globalThis.__obRecoverPanel.resolveSelected()');
      return { ok: r.kind === 'ok', r };
    }, 20000);
    // 右栏代码：逐行取代码单元格，去掉行号
    const viewCode = (): Promise<string> => panel(`(function(){var rows=[].slice.call(document.querySelectorAll('#code-recovered tr'));if(!rows.length)return document.getElementById('code-recovered').textContent;return rows.map(function(r){var c=r.querySelectorAll('td');return c.length?c[c.length-1].textContent:r.textContent}).join('\\n')})()`);
    const report = (): Promise<string[]> => panel(`[].slice.call(document.querySelectorAll('#transform-list .transform-item')).map(function(e){return e.textContent})`);
    const leftCode = (): Promise<string> => panel(`(function(){var rows=[].slice.call(document.querySelectorAll('#code-original tr'));return rows.map(function(r){var c=r.querySelectorAll('td');return c.length?c[c.length-1].textContent:r.textContent}).join('\\n')})()`);
    const clickRecover = async () => {
      const before = await text('status');
      await click('btn-recover');
      return waitFor('recover done', async () => {
        const st = await text('status');
        return { ok: st !== before && st.indexOf('正在') < 0 && (await panel(`!document.getElementById('btn-recover').disabled`)), st };
      }, 30000);
    };
    const clickApply = async () => {
      await panel(`document.getElementById('cap-apply-result').textContent=''`);
      await click('btn-cap-apply');
      return waitFor('apply done', async () => { const t = await text('cap-apply-result'); return { ok: t !== '' && t.indexOf('正在执行') < 0, t }; }, 30000);
    };
    const runBody = (code: string) => (/function run\(\) \{([\s\S]*?)\n\}/.exec(code) || [, ''])[1] as string;
    const count = (hay: string, needle: string) => hay.split(needle).length - 1;

    await click('btn-rt-connect');
    await waitFor('debugger connected', async () => ({ ok: (await text('rt-debugger-status')).indexOf('已连接') >= 0 }), 45000);
    await b.send('Page.navigate', { url: PAGE }, pageSid);
    await waitSelectable();

    // ① 无运行时证据：只有静态化简
    const st0 = await clickRecover();
    const v0 = await viewCode();
    log('static-only', { status: st0.st, code: v0, report: await report() });
    // 十六进制数字还原也是可证明的静态变换：保留下来的调用在视图里写作 dec(257)
    check('无证据时：1 + 2 已化简为 3，四处调用全部保留（参数写作 257）', v0.indexOf('var sum = 3;') >= 0 && count(v0, 'dec(257)') === 4 && v0.indexOf('"beta"') < 0, { sum3: v0.indexOf('var sum = 3;') >= 0, decCalls: count(v0, 'dec(257)') });

    // ② 取证：开始捕获 → 刷新 → 等 run() 执行 → 停止
    await click('btn-cap-start');
    await waitFor('capture active', async () => ({ ok: (await panel('globalThis.__obRecoverPanel.getCaptureTarget()'))?.active === true }), 15000);
    await b.send('Page.reload', { ignoreCache: true }, pageSid);
    await waitFor('run() executed', async () => ({ ok: (await ev(pageSid, `document.title`)) === 'done' }), 15000);
    await sleep(800);
    await click('btn-cap-stop');
    await waitFor('stopped', async () => ({ ok: (await panel('globalThis.__obRecoverPanel.getCaptureTarget()')).active === false }), 10000);
    await waitSelectable();

    // ③ 还原 → 应用 → 还原：三次视图必须一致
    const st1 = await clickRecover();
    const v1 = await viewCode();
    const r1 = await report();
    const ap = await clickApply();
    const v2 = await viewCode();
    const st3 = await clickRecover();
    const v3 = await viewCode();
    log('views', { st1: st1.st, v1, r1, apply: ap.t, v2, st3: st3.st, v3 });
    check('有证据后：视图同时含 var sum = 3 与 run() 里两处 "beta"', v1.indexOf('var sum = 3;') >= 0 && count(runBody(v1), '"beta"') === 2, { run: runBody(v1).trim() });
    check('未观测的 later() 与被遮蔽的 shadowed() 保留原调用（dec(257)）', count(v1, 'dec(257)') === 2 && /function later\(\) \{\s*return dec\(257\);/.test(v1) && /function shadowed\(\)[\s\S]*return dec\(257\);/.test(v1), { decCalls: count(v1, 'dec(257)') });
    check('还原 → 应用 → 还原 三次视图一致（顺序不覆盖）', v1 === v2 && v2 === v3, { same12: v1 === v2, same23: v2 === v3 });
    const lines = source.split('\n');
    const col = (ln: number, needle: string) => lines[ln - 1].indexOf(needle);
    const want = [`L8:${col(8, '1 + 2')}`, `L9:${col(9, 'dec(0x101)')}`, `L10:${col(10, 'dec(0x101)')}`];
    check('转换报告行列指向原文（静态 1 + 2、两处运行时替换）', want.every((w) => r1.some((x) => x.startsWith(w))) && r1.some((x) => x.startsWith(want[0]) && x.indexOf('静态') >= 0) && r1.some((x) => x.startsWith(want[1]) && x.indexOf('运行时') >= 0), { want, report: r1 });
    const left = await leftCode();
    check('左栏原文未被修改', count(left, 'dec(0x101)') === 4 && left.indexOf('1 + 2') >= 0, { decCalls: count(left, 'dec(0x101)') });
    check('应用报告：替换 2 / 2', /替换数量: 2 \/ 2/.test(ap.t), ap.t.slice(0, 160));

    out.summary = { total: out.checks.length, passed: out.checks.filter((c: any) => c.pass).length };
  } catch (e: any) {
    out.fatal = String(e && e.message ? e.message : e);
    console.log('FATAL ' + out.fatal);
  } finally {
    out.finishedAt = new Date().toISOString();
    save();
    clearTimeout(watchdog);
    try { b?.close(); } catch { /* ignore */ }
    kill();
    server.close();
  }
  console.log('wrote ' + OUT);
  process.exitCode = out.fatal || out.checks.some((c: any) => !c.pass) ? 1 : 0;
}

void main();
