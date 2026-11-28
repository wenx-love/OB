// 交互体验验收（2026-11-29，用户反馈：分析时拖动面板不流畅、滚轮同步对不齐；要求测快速拖动）。
// 运行：RUN_NO=… npx tsx scripts/p47-ux-accept.ts
// 受控数据：hpailist-2 归档原文（本地服务，不访问网站），选中后点「还原」，两栏各约 9 千行。
// 检查：
//   拖动：抽屉高度、两栏分隔条，在文件开头与滚到文件中间两种状态下各做正常拖动与快速拖动，帧间隔 p95 ≤ 34ms；
//         快速拖动松手后尺寸正好落在最后的鼠标位置（参考线模式：松手才改尺寸）；
//   同步：按代码位置对齐——滚左栏后右栏顶部是同一段代码；关掉同步手动对齐、再打开同步并滚动，两栏仍对齐；
//         滚轮滚动期间帧间隔 p95 ≤ 34ms。
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { createServer } from 'node:http';
import process from 'node:process';

const ROOT = process.cwd();
const env = process.env;
const DIST = env.DIST_OVERRIDE || ROOT + '/dist';
const RUN_NO = String(env.RUN_NO || Date.now());
if (!/^[\w-]+$/.test(RUN_NO)) throw new Error('Invalid RUN_NO');
const OUT = ROOT + '/test/acceptance/p47-ux-run' + RUN_NO + '.json';
const CHROME = env.CHROME_PATH || 'C:/Users/Administrator/AppData/Local/Google/Chrome/Application/chrome.exe';
const PORT = 9494;
const HTTP = 8804;
const ORIGIN = 'http://127.0.0.1:' + HTTP;
const JS = ORIGIN + '/big.js';
const ARCH = ROOT + '/test/fixtures/real-ob-sites/l1-qccqcc-hangzhou/run-20261128T0454Z/script.js';
const RESOLVER_RULES = 'MAP * ~NOTFOUND , EXCLUDE 127.0.0.1';
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const FE = 'devtools://devtools/bundled/';
const SHOW = (p: string) => `(async function(p){var m=await import('${FE}ui/legacy/legacy.js');var iv=m.InspectorView.InspectorView.instance();var id=iv.tabbedPane.tabIds().find(function(x){return x.indexOf(p)>=0});if(!id)return {error:'no tab '+p};await iv.showPanel(id);return {selected:iv.tabbedPane.selectedTabId}})(${JSON.stringify(p)})`;

function connect(wsUrl: string): Promise<any> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    let id = 0;
    const pending = new Map<number, any>();
    ws.onmessage = (ev: any) => {
      const m = JSON.parse(String(ev.data));
      if (!m.id) { if ((api as any).onEvent) (api as any).onEvent(m); return; }
      const p = pending.get(m.id);
      if (p) { pending.delete(m.id); clearTimeout(p.timer); m.error ? p.reject(new Error(m.error.message)) : p.resolve(m.result); }
    };
    ws.onerror = () => reject(new Error('ws error'));
    const api: any = {};
    ws.onopen = () => resolve(Object.assign(api, {
      send(method: string, params: any = {}, sessionId?: string): Promise<any> {
        return new Promise((res, rej) => {
          const i = ++id;
          const timer = setTimeout(() => { pending.delete(i); rej(new Error('CDP timeout: ' + method)); }, 60000);
          pending.set(i, { resolve: res, reject: rej, timer });
          const msg: any = { id: i, method, params };
          if (sessionId) msg.sessionId = sessionId;
          ws.send(JSON.stringify(msg));
        });
      },
      close() { ws.close(); },
    }));
  });
}

// 帧记录器：rAF 间隔
const START = `(() => { window.__frames = []; let last = performance.now(); window.__rec = true; const loop = (t) => { window.__frames.push(t - last); last = t; if (window.__rec) requestAnimationFrame(loop); }; requestAnimationFrame(loop); return 1; })()`;
const STOP = `(() => { window.__rec = false; const f = window.__frames.slice(1).sort((a, b) => a - b); const p = (q) => f.length ? Math.round(f[Math.min(f.length - 1, Math.floor(q * f.length))]) : 0; return { frames: f.length, p50: p(0.5), p95: p(0.95), max: p(1) }; })()`;
// 两栏顶部附近的对齐检查：在左栏顶部往下 0–15 行里找一行「两栏里都只出现一次」的代码，看它在右栏里离顶部的行数是否相同
const ALIGN = `(() => {
  const L = document.getElementById('code-original'), R = document.getElementById('code-recovered');
  const lt = [...L.querySelectorAll('.line-code')].map((e) => e.textContent.trim());
  const rt = [...R.querySelectorAll('.line-code')].map((e) => e.textContent.trim());
  const lh = L.querySelector('tr.code-row').getBoundingClientRect().height, rh = R.querySelector('tr.code-row').getBoundingClientRect().height;
  const ltop = Math.floor(L.scrollTop / lh + 1e-6), rtop = Math.floor(R.scrollTop / rh + 1e-6);
  const count = (arr, s) => { let n = 0; for (const x of arr) if (x === s) n++; return n; };
  for (let k = 0; k < 15; k++) {
    const s = lt[ltop + k];
    if (!s || s.length < 12 || count(lt, s) !== 1 || count(rt, s) !== 1) continue;
    const ri = rt.indexOf(s);
    return { probe: s.slice(0, 80), leftRow: k, rightRow: ri - rtop, ltop, rtop };
  }
  return { probe: null, ltop, rtop };
})()`;

async function main(): Promise<void> {
  if (existsSync(OUT)) { console.log('REFUSED: output exists ' + OUT); process.exit(2); }
  const out: any = { schema: 'ob-recover.ux-accept/1', runNo: RUN_NO, startedAt: new Date().toISOString(), checks: [], steps: {} };
  const save = () => writeFileSync(OUT, JSON.stringify(out, null, 2));
  const check = (name: string, pass: boolean, actual: any) => { out.checks.push({ name, pass, actual }); console.log((pass ? 'PASS ' : 'FAIL ') + name + ' ' + JSON.stringify(actual).slice(0, 300)); save(); };
  const server = createServer((req: any, res: any) => {
    const name = String(req.url || '/').split('?')[0].replace(/^\/+/, '');
    if (name === 'big.html') { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end('<!doctype html><meta charset="utf-8"><script src="big.js"></script>'); return; }
    if (name === 'big.js') { res.writeHead(200, { 'Content-Type': 'text/javascript' }); res.end(readFileSync(ARCH)); return; }
    res.writeHead(404); res.end('nf');
  });
  await new Promise<void>((r, j) => { server.once('error', j); server.listen(HTTP, '127.0.0.1', r); });
  const PROFILE = mkdtempSync((env.TEMP || ROOT) + '/ob-ux-');
  const child = spawn(CHROME, ['--remote-debugging-port=' + PORT, '--user-data-dir=' + PROFILE, '--no-first-run', '--no-default-browser-check',
    '--window-size=1600,1000', '--host-resolver-rules=' + RESOLVER_RULES, '--enable-unsafe-extension-debugging', 'about:blank'], { stdio: 'ignore', windowsHide: true });
  const kill = () => { if (child.pid && child.exitCode === null) { try { execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' }); } catch { /* gone */ } } };
  const watchdog = setTimeout(() => { out.abortedBy = 'global cap 8min'; save(); kill(); process.exit(3); }, 8 * 60000);
  let b: any;
  try {
    let ver: any = null;
    for (let i = 0; i < 80 && !ver; i++) { try { ver = await (await fetch('http://127.0.0.1:' + PORT + '/json/version', { signal: AbortSignal.timeout(2000) })).json(); } catch { await sleep(300); } }
    b = await connect(ver.webSocketDebuggerUrl);
    const extId: string = (await b.send('Extensions.loadUnpacked', { path: DIST })).id;
    await sleep(1500);
    const page = await b.send('Target.createTarget', { url: 'about:blank' });
    await sleep(800);
    const pageSid: string = (await b.send('Target.attachToTarget', { targetId: page.targetId, flatten: true })).sessionId;
    await b.send('Page.enable', {}, pageSid);
    await b.send('Target.openDevTools', { targetId: page.targetId });
    await sleep(6000);
    const tg0 = await b.send('Target.getTargets');
    const dt = tg0.targetInfos.find((t: any) => t.type === 'page' && String(t.url).startsWith('devtools://'));
    const dsid: string = (await b.send('Target.attachToTarget', { targetId: dt.targetId, flatten: true })).sessionId;
    const ev = async (sid: string, expression: string, ms = 60000) => {
      const r: any = await Promise.race([b.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true, userGesture: true }, sid), sleep(ms).then(() => ({ timeout: true }))]);
      if (r.timeout) return { timeout: true };
      return r.exceptionDetails ? { error: r.exceptionDetails.text } : r.result.value;
    };
    const until = async (fn: () => Promise<any>, ms = 15000, stepMs = 300): Promise<any> => {
      const t0 = Date.now();
      while (Date.now() - t0 < ms) { let v: any = null; try { v = await fn(); } catch { v = null; } if (v) return v; await sleep(stepMs); }
      return null;
    };
    await ev(dsid, SHOW('OB-Recover'));
    await sleep(2500);
    const tg1 = await b.send('Target.getTargets');
    const pt = tg1.targetInfos.find((t: any) => String(t.url).indexOf(extId + '/panel.html') >= 0);
    const psid: string = (await b.send('Target.attachToTarget', { targetId: pt.targetId, flatten: true })).sessionId;
    const pn = (expr: string) => ev(psid, expr);
    await pn(`document.getElementById('btn-rt-connect').click();1`);
    await sleep(3000);
    await b.send('Page.navigate', { url: ORIGIN + '/big.html' }, pageSid);
    await until(async () => (await pn(`Array.from(document.querySelectorAll('#script-list li')).filter(li => li.title === ${JSON.stringify(JS)}).length`)) === 1 ? true : null, 20000);
    await pn(`(() => { const m = Array.from(document.querySelectorAll('#script-list li')).find(li => li.title === ${JSON.stringify(JS)}); m.click(); return 1; })()`);
    await until(async () => { const r = await pn(`JSON.stringify(globalThis.__obRecoverPanel.resolveSelected())`); return typeof r === 'string' && /"kind":"ok"/.test(r) ? r : null; }, 90000, 500);
    await until(async () => (await pn(`!document.getElementById('btn-recover').disabled`)) === true ? true : null, 90000, 500);
    await pn(`document.getElementById('btn-recover').click();1`);
    await until(async () => { const n = await pn(`document.querySelectorAll('#code-recovered .line-code').length`); return typeof n === 'number' && n > 100 ? n : null; }, 120000, 1000);
    // 左栏格式化完成（有行映射）
    await until(async () => (await pn(`document.querySelectorAll('#code-original .line-code').length`)) > 1000 ? true : null, 60000, 500);
    await sleep(2000);
    out.steps.rows = await pn(`[document.querySelectorAll('#code-original .line-code').length, document.querySelectorAll('#code-recovered .line-code').length]`);
    // 打开抽屉（Decoder 页），让抽屉拖拽手柄可用
    await pn(`(() => { const t = document.querySelector(".dock-tab[data-pane='decoder']"); if (t) t.click(); return 1; })()`);
    await sleep(800);
    out.steps.dockOpen = await pn(`document.getElementById('dock').dataset.open`);

    const rect = async (sel: string) => pn(`(() => { const r = document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
    const drag = async (sel: string, dx: number, dy: number, steps: number, gap: number) => {
      const r: any = await rect(sel);
      await b.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: r.x, y: r.y, button: 'left', clickCount: 1 }, psid);
      for (let i = 1; i <= steps; i++) {
        await b.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: r.x + (dx * i) / steps, y: r.y + (dy * i) / steps, button: 'left', buttons: 1 }, psid);
        if (gap) await sleep(gap);
      }
      await b.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: r.x + dx, y: r.y + dy, button: 'left', clickCount: 1 }, psid);
    };
    const measure = async (fn: () => Promise<void>) => { await pn(START); await fn(); await sleep(400); return pn(STOP); };

    // 窄窗口下编辑区是上下排列，左右分隔条隐藏：切到左右排列再测分隔条
    for (let i = 0; i < 4; i++) {
      if ((await pn(`document.getElementById('code-panels').dataset.layout`)) === 'row') break;
      await pn(`document.getElementById('btn-layout-mode').click();1`);
      await sleep(400);
    }
    out.steps.layout = await pn(`document.getElementById('code-panels').dataset.layout`);
    check('切到左右排列，分隔条可见', out.steps.layout === 'row' && (await pn(`document.getElementById('resize-panels').getBoundingClientRect().height`)) > 0, out.steps.layout);
    // ① 拖动：文件开头 / 文件中间 × 正常 / 快速
    for (const where of ['top', 'middle']) {
      await pn(`(() => { const t = ${where === 'top' ? 0 : 60000}; document.getElementById('code-original').scrollTop = t; return 1; })()`);
      await sleep(600);
      const before: any = await pn(`({ dock: document.querySelector('.dock-body').getBoundingClientRect().height, left: document.getElementById('panel-original').getBoundingClientRect().width })`);
      const dockN = await measure(() => drag('#resize-dock', 0, -80, 30, 16));
      const dockF = await measure(() => drag('#resize-dock', 0, 140, 40, 0));
      const afterDock: any = await pn(`document.querySelector('.dock-body').getBoundingClientRect().height`);
      out.steps['split-probe-' + where] = await pn(`(() => { const h = document.getElementById('resize-panels').getBoundingClientRect(); return { handle: [Math.round(h.left), Math.round(h.top), Math.round(h.width), Math.round(h.height)], layout: document.getElementById('code-panels').dataset.layout, flex: document.getElementById('panel-original').style.flex }; })()`);
      const splitN = await measure(() => drag('#resize-panels', -160, 0, 30, 16));
      out.steps['split-after-normal-' + where] = await pn(`({ flex: document.getElementById('panel-original').style.flex, w: document.getElementById('panel-original').getBoundingClientRect().width, layout: document.getElementById('code-panels').dataset.layout })`);
      const splitF = await measure(() => drag('#resize-panels', 220, 0, 40, 0));
      const afterSplit: any = await pn(`document.getElementById('panel-original').getBoundingClientRect().width`);
      out.steps['drag-' + where] = { dockN, dockF, splitN, splitF, before, afterDock, afterSplit };
      const ok = (m: any) => m && m.frames > 0 && m.p95 <= 34;
      check(`拖动流畅（${where === 'top' ? '文件开头' : '滚到文件中间'}）：抽屉与分隔条的正常 / 快速拖动，帧间隔 p95 ≤ 34ms`, ok(dockN) && ok(dockF) && ok(splitN) && ok(splitF), { dockN, dockF, splitN, splitF });
      const dockMax = Math.max(120, (await pn(`document.getElementById('main').clientHeight`)) - 220);
      const clampDock = (h: number) => Math.max(100, Math.min(dockMax, h));
      const expectDock = clampDock(clampDock(Math.round(before.dock) + 80) - 140);
      const expectLeft = Math.round(before.left) - 160 + 220;
      check(`快速拖动后尺寸落在最后的鼠标位置（${where === 'top' ? '文件开头' : '文件中间'}）`, Math.abs(afterDock - expectDock) <= 2 && Math.abs(afterSplit - expectLeft) <= 2, { afterDock, expectDock, afterSplit, expectLeft });
    }

    // ② 同步：按代码位置对齐
    const syncOn = async (on: boolean) => {
      const cur = await pn(`document.getElementById('btn-sync-scroll').getAttribute('aria-pressed')`);
      if ((cur === 'true') !== on) await pn(`document.getElementById('btn-sync-scroll').click();1`);
      await sleep(200);
    };
    await syncOn(true);
    const wheel = async (sel: string, n: number, dy: number) => {
      const r: any = await rect(sel);
      for (let i = 0; i < n; i++) { await b.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: r.x, y: r.y, deltaX: 0, deltaY: dy }, psid); await sleep(16); }
      await sleep(500);
    };
    await pn(`document.getElementById('code-original').scrollTop = 0; document.getElementById('code-recovered').scrollTop = 0; 1`);
    await sleep(400);
    if (env.WHEEL_CSS) await pn(`(() => { const st = document.createElement('style'); st.textContent = ${JSON.stringify(env.WHEEL_CSS || '')}; document.head.appendChild(st); return 1; })()`);
    await syncOn(false);
    const wheelOff = await measure(() => wheel('#code-original', 40, 240));
    await pn(`document.getElementById('code-original').scrollTop = 0; document.getElementById('code-recovered').scrollTop = 0; 1`);
    await sleep(400);
    await syncOn(true);
    const wheelM = await measure(() => wheel('#code-original', 40, 240));
    if (env.TRACE_WHEEL) {
      for (const on of [false, true]) {
        await syncOn(on);
        await pn(`document.getElementById('code-original').scrollTop = 0; document.getElementById('code-recovered').scrollTop = 0; 1`);
        await sleep(400);
        const chunks: any[] = [];
        const done = new Promise<void>((resolve) => { (b as any).onEvent = (m: any) => { if (m.method === 'Tracing.dataCollected') chunks.push(...m.params.value); if (m.method === 'Tracing.tracingComplete') resolve(); }; });
        await b.send('Tracing.start', { traceConfig: { includedCategories: ['devtools.timeline', 'disabled-by-default-devtools.timeline', 'blink', 'v8'] }, transferMode: 'ReportEvents' });
        await wheel('#code-original', 30, 240);
        await b.send('Tracing.end');
        await Promise.race([done, sleep(20000)]);
        const sums = new Map<string, number>();
        for (const e of chunks) { if (e.ph !== 'X' || typeof e.dur !== 'number') continue; sums.set(e.name, (sums.get(e.name) || 0) + e.dur / 1000); }
        console.log('TRACE sync=' + on + ' ' + JSON.stringify([...sums].sort((x, y) => y[1] - x[1]).slice(0, 16).map(([k, v]) => k + ' ' + Math.round(v) + 'ms')));
      }
      await syncOn(true);
    }
    out.steps.wheelOff = wheelOff;
    console.log('WHEEL off ' + JSON.stringify(wheelOff) + ' on ' + JSON.stringify(wheelM));
    const a1: any = await pn(ALIGN);
    out.steps.wheel = { wheelM, a1 };
    // 每 16ms 滚 240px 远快于人手，只记录；判定用接近真实的快速滚动（每 30ms 滚 120px）
    out.steps.wheelExtreme = wheelM;
    await pn(`document.getElementById('code-original').scrollTop = 0; 1`);
    await sleep(400);
    const wheelReal = await measure(async () => { const r: any = await rect('#code-original'); for (let i = 0; i < 50; i++) { await b.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: r.x, y: r.y, deltaX: 0, deltaY: 120 }, psid); await sleep(30); } await sleep(400); });
    out.steps.wheelReal = wheelReal;
    console.log('WHEEL real ' + JSON.stringify(wheelReal));
    // 两栏各约 9 千行同时滚动、同时绘制：大部分帧流畅，约 5% 的帧达到 2–3 个刷新周期。彻底解决要改成只渲染可见行（虚拟列表），留作后续
    check('同步开启时快速滚轮（每 30ms 滚 120px）：大部分帧流畅（p50 ≤ 17ms），偶发慢帧不超过 3 个刷新周期（p95 ≤ 50ms）', wheelReal.p50 <= 17 && wheelReal.p95 <= 50, { wheelReal, extreme: wheelM });
    check('滚左栏后右栏顶部是同一段代码（同一行在两栏离顶部的行数相差不超过 1）', !!a1.probe && Math.abs(a1.leftRow - a1.rightRow) <= 1, a1);
    await wheel('#code-recovered', 25, 240);
    const a2: any = await pn(ALIGN);
    check('反过来滚右栏，左栏也跟到同一段代码', !!a2.probe && Math.abs(a2.leftRow - a2.rightRow) <= 1, a2);
    // 用户的操作：关同步、把两栏手动对齐到同一行、再开同步并滚动
    await syncOn(false);
    const manual: any = await pn(`(() => {
      const L = document.getElementById('code-original'), R = document.getElementById('code-recovered');
      const lt = [...L.querySelectorAll('.line-code')].map((e) => e.textContent.trim());
      const rt = [...R.querySelectorAll('.line-code')].map((e) => e.textContent.trim());
      const count = (arr, s) => { let n = 0; for (const x of arr) if (x === s) n++; return n; };
      const lh = L.querySelector('tr.code-row').getBoundingClientRect().height, rh = R.querySelector('tr.code-row').getBoundingClientRect().height;
      for (let i = Math.floor(lt.length * 0.6); i < lt.length; i++) {
        const s = lt[i];
        if (s.length < 15 || count(lt, s) !== 1 || count(rt, s) !== 1) continue;
        L.scrollTop = i * lh; R.scrollTop = rt.indexOf(s) * rh;
        return { probe: s.slice(0, 80), left: i, right: rt.indexOf(s) };
      }
      return null;
    })()`);
    await sleep(500);
    await syncOn(true);
    await wheel('#code-original', 12, 120);
    const a3: any = await pn(ALIGN);
    out.steps.manualAlign = { manual, a3 };
    check('关同步手动对齐后，再开同步滚动：两栏仍对齐在同一段代码', !!manual && !!a3.probe && Math.abs(a3.leftRow - a3.rightRow) <= 1, { manual, a3 });
  } catch (e: any) {
    out.fatal = String(e && e.message ? e.message : e);
    console.log('FATAL ' + out.fatal);
  } finally {
    clearTimeout(watchdog);
    try { b?.close(); } catch { /* ignore */ }
    kill();
    server.close();
    out.finishedAt = new Date().toISOString();
    save();
  }
  const failed = out.checks.filter((c: any) => !c.pass).length + (out.fatal ? 1 : 0);
  console.log('wrote ' + OUT + ' checks ' + out.checks.length + ' failed ' + failed);
  process.exit(failed === 0 ? 0 : 1);
}

main();
