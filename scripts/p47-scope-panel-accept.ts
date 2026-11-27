// 任务 A / C：真实 Chromium DevTools 面板中的「只捕获选中脚本」验收。
// 在项目根目录运行：.\node_modules\.bin\tsx.cmd scripts/p47-scope-panel-accept.ts
// 只访问本地受控页（其他主机一律解析失败），走正常面板入口：选脚本 → 开始捕获 → 刷新 → 停止 → 预检 → 应用。
// 场景 1：A、B、C 同文本调用；选 A 后刷新，A 重新绑定，B、C 的断点 / 捕获 / 替换为 0，停止后目标栏回显最后一次有效绑定。
// 场景 2：刷新后同一标签页（iframe）再运行一份完全相同的 A：状态 ambiguous，临时绑定的断点与捕获被撤销，预检候选为 0。
// 场景 3：捕获进行中，另一调试客户端（相当于用户在 Sources 下的断点）命中 B：页面保持暂停，不被插件恢复。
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
const OUT = ROOT + '/test/acceptance/p47-scope-panel-run' + RUN_NO + '.json';
const CHROME = env.CHROME_PATH || 'C:/Users/Administrator/AppData/Local/Google/Chrome/Application/chrome.exe';
const PORT = 9481;
const HTTP = 8791;
const ORIGIN = 'http://127.0.0.1:' + HTTP;
const PAGE = ORIGIN + '/capture-scope-review.html';
const RESOLVER_RULES = 'MAP * ~NOTFOUND , EXCLUDE 127.0.0.1';
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const sha = (b: any) => createHash('sha256').update(b).digest('hex');
const SHOW = `(async function(){var m=await import('devtools://devtools/bundled/ui/legacy/legacy.js');var iv=m.InspectorView.InspectorView.instance();var id=iv.tabbedPane.tabIds().find(function(x){return x.indexOf('OB-Recover')>=0});await iv.showPanel(id);return iv.tabbedPane.selectedTabId})()`;

function connect(wsUrl: string, onEvent: (method: string, params: any, sessionId?: string) => void): Promise<any> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    let id = 0;
    const pending = new Map<number, any>();
    ws.onmessage = (ev: any) => {
      const m = JSON.parse(String(ev.data));
      if (m.id) {
        const p = pending.get(m.id);
        if (p) { pending.delete(m.id); clearTimeout(p.timer); m.error ? p.reject(new Error(m.error.message)) : p.resolve(m.result); }
        return;
      }
      if (m.method) { try { onEvent(m.method, m.params || {}, m.sessionId); } catch { /* ignore */ } }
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
  const out: any = {
    schema: 'ob-recover.scope-panel-accept/1',
    runNo: RUN_NO,
    startedAt: new Date(T0).toISOString(),
    note: 'local controlled page only; non-local hosts unresolvable',
    dist: {} as Record<string, string>,
    pages: {} as Record<string, string>,
    steps: [] as any[],
    checks: [] as { scenario: string; name: string; pass: boolean; actual: any }[],
  };
  for (const f of ['background.js', 'devtools.js', 'panel.js', 'sandbox.js']) out.dist[f] = sha(readFileSync(DIST + '/' + f));
  for (const f of ['capture-scope-review.html', 'capture-scope-a.js', 'capture-scope-b.js', 'capture-scope-c.js']) out.pages[f] = sha(readFileSync(ROOT + '/test-pages/' + f));
  const save = () => writeFileSync(OUT, JSON.stringify(out, null, 2));
  const log = (name: string, value: any) => { out.steps.push({ t: Date.now() - T0, name, value }); save(); };
  const check = (scenario: string, name: string, pass: boolean, actual: any) => {
    out.checks.push({ scenario, name, pass, actual });
    console.log((pass ? 'PASS ' : 'FAIL ') + scenario + ' · ' + name + ' ' + JSON.stringify(actual).slice(0, 240));
    save();
  };
  save();

  const server = createServer((req: any, res: any) => {
    const name = String(req.url || '/').split('?')[0].replace(/^\/+/, '');
    const file = ROOT + '/test-pages/' + name;
    if (!/^capture-scope[\w-]*\.(html|js)$/.test(name) || !existsSync(file)) { res.writeHead(404); res.end('nf'); return; }
    res.writeHead(200, { 'Content-Type': name.endsWith('.js') ? 'text/javascript' : 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(readFileSync(file));
  });
  await new Promise<void>((r, j) => { server.once('error', j); server.listen(HTTP, '127.0.0.1', r); });

  const PROFILE = mkdtempSync((env.TEMP || ROOT) + '/ob-scope-accept-');
  const child = spawn(CHROME, ['--remote-debugging-port=' + PORT, '--user-data-dir=' + PROFILE, '--no-first-run', '--no-default-browser-check',
    '--disable-gpu', '--window-size=1600,1000', '--host-resolver-rules=' + RESOLVER_RULES, '--enable-unsafe-extension-debugging', 'about:blank'], { stdio: 'ignore', windowsHide: true });
  const kill = () => { if (child.pid && child.exitCode === null) { try { execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' }); } catch { /* gone */ } } };
  const watchdog = setTimeout(() => { out.abortedBy = 'global cap 8min'; save(); kill(); process.exit(3); }, 8 * 60000);

  const paused: { t: number; session: string; hit: string[]; reason: string }[] = [];
  const resumed: { t: number; session: string }[] = [];
  const labels: Record<string, string> = {};
  let b: any;
  try {
    let ver: any = null;
    for (let i = 0; i < 80 && !ver; i++) {
      try { ver = await (await fetch('http://127.0.0.1:' + PORT + '/json/version', { signal: AbortSignal.timeout(2000) })).json(); } catch { await sleep(300); }
    }
    if (!ver) throw new Error('browser debug port unreachable');
    out.browser = ver.Browser;
    b = await connect(ver.webSocketDebuggerUrl, (method, params, sid) => {
      const label = sid ? labels[sid] : 'browser';
      if (method === 'Debugger.paused' && label === 'page') paused.push({ t: Date.now() - T0, session: label, hit: params.hitBreakpoints || [], reason: params.reason });
      if (method === 'Debugger.resumed' && label === 'page') resumed.push({ t: Date.now() - T0, session: label });
    });
    await b.send('Target.setDiscoverTargets', { discover: true });
    const extId: string = (await b.send('Extensions.loadUnpacked', { path: DIST })).id;
    out.extensionId = extId;
    await sleep(1500);
    const page = await b.send('Target.createTarget', { url: 'about:blank' });
    await sleep(800);
    const pageSid: string = (await b.send('Target.attachToTarget', { targetId: page.targetId, flatten: true })).sessionId;
    labels[pageSid] = 'page';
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
    const sw = tg1.targetInfos.find((t: any) => t.type === 'service_worker' && String(t.url).indexOf(extId + '/background.js') >= 0);
    const swSid: string = (await b.send('Target.attachToTarget', { targetId: sw.targetId, flatten: true })).sessionId;
    await b.send('Runtime.enable', {}, psid);
    await b.send('Runtime.enable', {}, swSid);

    const ev = async (sid: string, expr: string, awaitPromise = false): Promise<any> => {
      const r = await b.send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise }, sid);
      if (r.exceptionDetails) throw new Error('eval: ' + (r.exceptionDetails.exception?.description || r.exceptionDetails.text));
      return r.result.value;
    };
    const panel = (expr: string) => ev(psid, expr);
    const text = (id: string) => panel(`(document.getElementById(${JSON.stringify(id)})||{}).textContent||''`);
    const click = (id: string) => panel(`document.getElementById(${JSON.stringify(id)}).click(),1`);
    const waitFor = async (what: string, fn: () => Promise<any>, ms: number) => {
      const t = Date.now();
      let last: any;
      while (Date.now() - t < ms) { last = await fn().catch((e) => ({ error: String(e.message || e) })); if (last && last.ok) return last; await sleep(300); }
      throw new Error('timeout waiting for ' + what + ': ' + JSON.stringify(last).slice(0, 300));
    };
    const tabId = async (): Promise<number> => ev(swSid, `new Promise(function(res){chrome.debugger.getTargets(function(ts){var t=ts.filter(function(x){return x.type==='page'&&String(x.url).indexOf(${JSON.stringify(ORIGIN)})===0})[0];res(t?t.tabId:-1)})})`, true);
    const engineState = async () => ev(swSid, `(function(){var s=globalThis.__obRecoverTest.getCaptureState(${await tabId()});return s?{active:s.active,breakpointsByScript:s.breakpointsByScript,scope:s.scope,captures:s.captures.map(function(c){return {scriptId:c.scriptId,status:c.status,ret:c.returnValue&&c.returnValue.value,args:c.arguments&&c.arguments.map(function(a){return a.value})}})}:null})()`);
    const selectScript = (file: string) => panel(`(function(){var li=[].slice.call(document.querySelectorAll('#script-list li')).find(function(x){return x.title.endsWith('/${file}')});if(!li)return false;li.click();return true})()`);
    const pageResults = () => ev(pageSid, `JSON.stringify(Object.assign({}, window.__scopeResult||{}, (function(){var f=document.querySelector('iframe');var r=f&&f.contentWindow.__scopeResult;return r&&r.a?{secondA:r.a}:{}})()))`);
    const navigateFresh = async (how: 'navigate' | 'reload') => {
      if (how === 'navigate') await b.send('Page.navigate', { url: PAGE }, pageSid);
      else await b.send('Page.reload', { ignoreCache: true }, pageSid);
      await waitFor('page load', async () => ({ ok: (await ev(pageSid, `location.href===${JSON.stringify(PAGE)}&&document.readyState==='complete'`)) === true }), 15000);
    };
    const waitSelectable = (file: string) => waitFor('selectable ' + file, async () => {
      const selected = await selectScript(file);
      if (!selected) return { ok: false, why: 'not in list' };
      const r = await panel(`globalThis.__obRecoverPanel.resolveSelected()`);
      return { ok: r.kind === 'ok', r };
    }, 20000);
    const applyFor = async (file: string) => {
      await selectScript(file);
      await click('btn-cap-apply');
      const r = await waitFor('apply ' + file, async () => {
        const t = await text('cap-apply-result');
        return { ok: t !== '' && t.indexOf('正在执行') < 0, t };
      }, 20000);
      return { result: r.t as string, recovered: (await text('code-recovered')) as string };
    };

    // ── 连接 ──
    await click('btn-rt-connect');
    await waitFor('debugger connected', async () => ({ ok: String(await text('rt-debugger-status')).indexOf('已连接') >= 0 }), 45000);
    await navigateFresh('navigate');
    log('connected-and-loaded', { url: PAGE });

    // ══ 场景 1：正常捕获 + 刷新重新绑定 ══
    const S1 = '1-normal';
    await waitSelectable('capture-scope-a.js');
    await click('btn-cap-start');
    const started = await waitFor('capture active', async () => {
      const t = await panel('globalThis.__obRecoverPanel.getCaptureTarget()');
      return { ok: !!t && t.active, t };
    }, 15000);
    const firstId = started.t.scriptId;
    log('s1-started', started.t);
    await navigateFresh('reload');
    await waitFor('A/B/C executed', async () => {
      const r = JSON.parse(await pageResults());
      return { ok: !!(r.a && r.b && r.c), r };
    }, 15000);
    await sleep(800);
    const s1State = await engineState();
    const s1Target = await panel('globalThis.__obRecoverPanel.getCaptureTarget()');
    log('s1-after-reload', { engine: s1State, target: s1Target, page: JSON.parse(await pageResults()) });
    const boundId = s1State.scope?.scriptId;
    check(S1, '刷新后同一请求重新绑定到新 A', s1State.scope?.status === 'bound' && !!boundId && boundId !== firstId && s1State.scope?.epoch === 1 && s1State.scope?.requestId === started.t.requestId,
      { firstId, scope: s1State.scope && { status: s1State.scope.status, scriptId: boundId, epoch: s1State.scope.epoch, requestId: s1State.scope.requestId } });
    check(S1, '断点只在目标 A 上', Object.keys(s1State.breakpointsByScript).length === 1 && s1State.breakpointsByScript[boundId] > 0, s1State.breakpointsByScript);
    const s1Caps = s1State.captures as any[];
    check(S1, '捕获记录全部来自 A 且返回值是 A 的字符串', s1Caps.length > 0 && s1Caps.every((c) => c.scriptId === boundId && String(c.ret).endsWith('-from-A')),
      s1Caps.map((c) => c.scriptId + ':' + c.args + '→' + c.ret));
    await click('btn-cap-stop');
    await waitFor('stopped', async () => ({ ok: (await panel('globalThis.__obRecoverPanel.getCaptureTarget()')).active === false }), 10000);
    const s1Label = await text('cap-target');
    check(S1, '停止后目标栏回显最后一次有效绑定', s1Label.indexOf('[' + boundId + ']') >= 0 && s1Label.indexOf('最后一次有效绑定') >= 0, s1Label);
    await waitSelectable('capture-scope-a.js');
    await click('btn-cap-dryrun');
    const dry = await waitFor('dryrun', async () => { const t = await text('cap-dryrun'); return { ok: t !== '', t }; }, 15000);
    log('s1-dryrun', dry.t);
    const applyA = await applyFor('capture-scope-a.js');
    log('s1-apply-A', applyA);
    const m = /替换数量: (\d+) \/ (\d+)/.exec(applyA.result);
    check(S1, 'A 至少一处经验证替换，右栏出现 alpha-from-A', !!m && Number(m[1]) >= 1 && applyA.recovered.indexOf('"alpha-from-A"') >= 0, { counts: m && m.slice(1), excerpt: applyA.result.slice(0, 300) });
    const applyB = await applyFor('capture-scope-b.js');
    const applyC = await applyFor('capture-scope-c.js');
    log('s1-apply-BC', { applyB, applyC });
    check(S1, 'B、C 替换数为 0', /没有可替换的候选/.test(applyB.result) && /没有可替换的候选/.test(applyC.result), { B: applyB.result.slice(0, 120), C: applyC.result.slice(0, 120) });
    const leftA = await (async () => { await selectScript('capture-scope-a.js'); return text('code-original'); })();
    check(S1, '左栏原文保留原始调用', String(leftA).indexOf('decDec(0x100)') >= 0, String(leftA).slice(0, 80));

    // ══ 场景 3：捕获进行中，另一调试客户端的断点命中 B，页面必须保持暂停 ══
    const S3 = '3-foreign-pause';
    await click('btn-cap-clear');
    await waitSelectable('capture-scope-a.js');
    await click('btn-cap-start');
    await waitFor('capture active (s3)', async () => ({ ok: (await panel('globalThis.__obRecoverPanel.getCaptureTarget()'))?.active === true }), 15000);
    await b.send('Debugger.enable', {}, pageSid);
    // capture-scope-b.js 第 11 行（0 基 10）：runDec 内 var out = [...]
    const userBp = await b.send('Debugger.setBreakpointByUrl', { url: ORIGIN + '/capture-scope-b.js', lineNumber: 10, columnNumber: 0 }, pageSid);
    const pausedBefore = paused.length;
    await navigateFresh('reload').catch(() => undefined);
    const hitUser = await waitFor('user breakpoint pause', async () => {
      const p = paused.slice(pausedBefore).find((x) => x.hit.includes(userBp.breakpointId));
      return { ok: !!p, p };
    }, 15000).catch((e) => ({ ok: false, error: String(e.message) }));
    const resumedBefore = resumed.length;
    await sleep(3000);
    const stillPaused = resumed.length === resumedBefore;
    check(S3, '用户断点命中 B 后页面保持暂停 3 秒，未被插件恢复', !!(hitUser as any).ok && stillPaused, { hit: (hitUser as any).p ?? (hitUser as any).error, resumedDuring: resumed.length - resumedBefore });
    await b.send('Debugger.removeBreakpoint', { breakpointId: userBp.breakpointId }, pageSid);
    await b.send('Debugger.resume', {}, pageSid).catch(() => undefined);
    await b.send('Debugger.disable', {}, pageSid);
    await waitFor('A/B/C executed (s3)', async () => { const r = JSON.parse(await pageResults()); return { ok: !!(r.a && r.b && r.c), r }; }, 15000);
    await sleep(800);
    const s3State = await engineState();
    check(S3, '恢复后断点与捕获仍只在 A', Object.keys(s3State.breakpointsByScript).length === 1 && s3State.breakpointsByScript[s3State.scope?.scriptId] > 0 && s3State.captures.every((c: any) => c.scriptId === s3State.scope?.scriptId),
      { breakpointsByScript: s3State.breakpointsByScript, captures: s3State.captures.map((c: any) => c.scriptId + '→' + c.ret) });
    await click('btn-cap-stop');
    await waitFor('stopped (s3)', async () => ({ ok: (await panel('globalThis.__obRecoverPanel.getCaptureTarget()')).active === false }), 10000);

    // ══ 场景 2：刷新后同一标签页出现第二份完全相同的 A ══
    const S2 = '2-duplicate';
    await click('btn-cap-clear');
    await waitSelectable('capture-scope-a.js');
    await click('btn-cap-start');
    await waitFor('capture active (s2)', async () => ({ ok: (await panel('globalThis.__obRecoverPanel.getCaptureTarget()'))?.active === true }), 15000);
    await navigateFresh('reload');
    await waitFor('A executed (s2)', async () => { const r = JSON.parse(await pageResults()); return { ok: !!r.a, r }; }, 15000);
    await sleep(500);
    const before = await engineState();
    const tempId = before.scope?.scriptId;
    log('s2-before-duplicate', before);
    check(S2, '第二份出现前：临时绑定已产生 A 的证据', before.scope?.status === 'bound' && before.captures.some((c: any) => c.scriptId === tempId), { scope: before.scope?.status, tempId, captures: before.captures.length });
    await ev(pageSid, `document.getElementById('duplicate').click(),1`);
    await waitFor('second A executed', async () => { const r = JSON.parse(await pageResults()); return { ok: !!r.secondA, r }; }, 15000);
    await sleep(800);
    const after = await engineState();
    log('s2-after-duplicate', after);
    check(S2, '状态 ambiguous，两份都记为撤销', after.scope?.status === 'ambiguous' && after.scope?.scriptId === null && after.scope?.revokedScriptIds.includes(tempId) && after.scope?.revokedScriptIds.length === 2,
      { status: after.scope?.status, revoked: after.scope?.revokedScriptIds, tempId });
    check(S2, '撤销后断点表为空', Object.keys(after.breakpointsByScript).length === 0, after.breakpointsByScript);
    check(S2, '临时绑定的捕获记录已退出', after.captures.length === 0, after.captures);
    await sleep(300);
    const label2 = await text('cap-target');
    await click('btn-cap-stop');
    await waitFor('stopped (s2)', async () => ({ ok: (await panel('globalThis.__obRecoverPanel.getCaptureTarget()')).active === false }), 10000);
    const label2Stopped = await text('cap-target');
    await click('btn-cap-dryrun');
    const dry2 = await waitFor('dryrun (s2)', async () => { const t = await text('cap-dryrun'); return { ok: t !== '', t }; }, 15000);
    const cand2 = /可替换候选 (\d+) 个/.exec(dry2.t);
    check(S2, '预检候选为 0', !!cand2 && cand2[1] === '0', dry2.t.slice(0, 200));
    check(S2, '目标栏显示无有效绑定', label2Stopped.indexOf('无有效绑定') >= 0, { during: label2, stopped: label2Stopped });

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
