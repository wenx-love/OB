// 交互体验验收（2026-11-29，用户反馈：分析时拖动面板不流畅、滚轮同步对不齐；要求测快速拖动）。
// 运行：RUN_NO=… npx tsx scripts/p47-ux-accept.ts
// 受控数据：hpailist-2 归档原文（本地服务，不访问网站），选中后点「还原」，两栏各约 9 千行。
// 检查：
//   拖动：抽屉高度、两栏分隔条，在文件开头与滚到文件中间两种状态下各做正常拖动与快速拖动，帧间隔 p95 ≤ 34ms；
//         快速拖动松手后尺寸正好落在最后的鼠标位置（参考线模式：松手才改尺寸）；
//   同步（2026-11-29 用户要求「两边速度一样」）：滚左栏或右栏时，每一帧两栏移动的距离相同（相差不超过 2px）；
//         关掉同步手动对齐、再打开同步并滚动，对好的那一行在两栏里仍在同一高度；快速滚轮时 p50 ≤ 17ms、p95 ≤ 50ms。
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { createServer } from 'node:http';
import process from 'node:process';
import { createHash } from 'node:crypto';
import { inflateSync } from 'node:zlib';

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

/** 最小的 PNG 解码（8 位、非隔行，灰度 / RGB / RGBA）：截图比较两栏像素用，返回 RGBA */
function decodePng(buf: Buffer): { width: number; height: number; data: Buffer } {
  let p = 8;
  let width = 0, height = 0, colorType = 6;
  const idat: Buffer[] = [];
  while (p < buf.length) {
    const len = buf.readUInt32BE(p);
    const type = buf.toString('ascii', p + 4, p + 8);
    const body = buf.subarray(p + 8, p + 8 + len);
    if (type === 'IHDR') { width = body.readUInt32BE(0); height = body.readUInt32BE(4); colorType = body[9]; }
    else if (type === 'IDAT') idat.push(body);
    else if (type === 'IEND') break;
    p += 12 + len;
  }
  const raw = inflateSync(Buffer.concat(idat));
  const bpp = colorType === 6 ? 4 : colorType === 2 ? 3 : 1;
  const stride = width * bpp;
  const px = Buffer.alloc(height * stride);
  for (let y = 0; y < height; y++) {
    const f = raw[y * (stride + 1)];
    const src = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    for (let i = 0; i < stride; i++) {
      const a = i >= bpp ? px[y * stride + i - bpp] : 0;
      const b = y > 0 ? px[(y - 1) * stride + i] : 0;
      const c = i >= bpp && y > 0 ? px[(y - 1) * stride + i - bpp] : 0;
      let v = src[i];
      if (f === 1) v += a; else if (f === 2) v += b; else if (f === 3) v += (a + b) >> 1;
      else if (f === 4) { const pp = a + b - c; const pa = Math.abs(pp - a), pb = Math.abs(pp - b), pc = Math.abs(pp - c); v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
      px[y * stride + i] = v & 255;
    }
  }
  const data = Buffer.alloc(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    if (bpp === 4) px.copy(data, i * 4, i * 4, i * 4 + 4);
    else if (bpp === 3) { data[i * 4] = px[i * 3]; data[i * 4 + 1] = px[i * 3 + 1]; data[i * 4 + 2] = px[i * 3 + 2]; data[i * 4 + 3] = 255; }
    else { data[i * 4] = data[i * 4 + 1] = data[i * 4 + 2] = px[i]; data[i * 4 + 3] = 255; }
  }
  return { width, height, data };
}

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
// 两栏速度：每一帧记下两栏的 scrollTop，看两栏从开始到每一帧移动的距离是否相同
const SPEED_START = `(() => { const L = document.getElementById('code-original'), R = document.getElementById('code-recovered'); window.__speed = [[L.scrollTop, R.scrollTop]]; window.__speedRec = true; const loop = () => { window.__speed.push([L.scrollTop, R.scrollTop]); if (window.__speedRec) requestAnimationFrame(loop); }; requestAnimationFrame(loop); return 1; })()`;
const SPEED_STOP = `(() => { window.__speedRec = false; const s = window.__speed; const [l0, r0] = s[0]; let maxDiff = 0; for (const [l, r] of s) maxDiff = Math.max(maxDiff, Math.abs((l - l0) - (r - r0))); const [l1, r1] = s[s.length - 1]; return { frames: s.length, dl: Math.round(l1 - l0), dr: Math.round(r1 - r0), maxDiff: Math.round(maxDiff * 10) / 10 }; })()`;
// 响应：每一帧记下两栏的位置，找出各自第一次、最后一次移动的帧；同时记下滚轮事件是否由面板接管（defaultPrevented）
const RESP_START = `(() => { const L = document.getElementById('code-original'), R = document.getElementById('code-recovered'); window.__resp = { l0: L.scrollTop, r0: R.scrollTop, frames: [], prevented: [] }; if (!window.__respHooked) { window.__respHooked = true; document.addEventListener('wheel', (e) => { if (window.__resp) window.__resp.prevented.push(e.defaultPrevented); }, { passive: true }); } window.__respRec = true; const loop = () => { if (!window.__resp) return; window.__resp.frames.push([L.scrollTop, R.scrollTop]); if (window.__respRec) requestAnimationFrame(loop); }; requestAnimationFrame(loop); return 1; })()`;
const RESP_STOP = `(() => { window.__respRec = false; const r = window.__resp; const f = r.frames; const first = (k, base) => f.findIndex((x) => Math.abs(x[k] - base) > 0.5); const lastMove = (k) => { let n = -1; for (let i = 1; i < f.length; i++) if (Math.abs(f[i][k] - f[i - 1][k]) > 0.5) n = i; return n; }; const out = { frames: f.length, firstL: first(0, r.l0), firstR: first(1, r.r0), lastL: lastMove(0), lastR: lastMove(1), wheels: r.prevented.length, prevented: r.prevented.filter(Boolean).length }; window.__resp = null; return out; })()`;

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
    '--window-size=1600,1000', '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', '--disable-background-timer-throttling', '--disable-features=CalculateNativeWinOcclusion', '--host-resolver-rules=' + RESOLVER_RULES, '--enable-unsafe-extension-debugging', 'about:blank'], { stdio: 'ignore', windowsHide: true });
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
      await pn(`[...document.querySelectorAll('input[name=layout-mode]')].find((r, i, a) => a[(a.findIndex((x) => x.checked) + 1) % a.length] === r).click();1`);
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

    // ①b 2026-11-30 用户：拖过分隔条后收起文件栏，最右边出现空白。收起 / 展开后两栏仍铺满编辑区，比例不变
    {
      const geo = `(() => { const c = document.getElementById('code-panels').getBoundingClientRect(), a = document.getElementById('panel-original').getBoundingClientRect(), b = document.getElementById('panel-recovered').getBoundingClientRect(); return { sidebar: document.getElementById('app').dataset.sidebar, gap: Math.round(c.right - b.right), ratio: a.width / (a.width + b.width) }; })()`;
      const g0: any = await pn(geo);
      await pn(`document.getElementById('btn-toggle-sidebar').click();1`);
      await sleep(500);
      const g1: any = await pn(geo);
      await pn(`document.getElementById('btn-toggle-sidebar').click();1`);
      await sleep(500);
      const g2: any = await pn(geo);
      out.steps['sidebar-toggle-after-split'] = { g0, g1, g2 };
      const fill = (g: any) => g && Math.abs(g.gap) <= 2 && Math.abs(g.ratio - g0.ratio) <= 0.02;
      check('拖过分隔条后收起、再展开文件栏：两栏仍铺满编辑区（右边没有空白），左右比例不变', g0.sidebar !== g1.sidebar && fill(g0) && fill(g1) && fill(g2), { g0, g1, g2 });
    }

    // ② 同步：两栏移动相同的距离（2026-11-29 用户要求：两边速度一样）
    const syncOn = async (on: boolean) => {
      const cur = await pn(`document.getElementById('btn-sync-scroll').getAttribute('aria-pressed')`);
      if ((cur === 'true') !== on) await pn(`document.getElementById('btn-sync-scroll').click();1`);
      await sleep(200);
    };
    await syncOn(true);
    const wheel = async (sel: string, n: number, dy: number, gap = 16) => {
      const r: any = await rect(sel);
      for (let i = 0; i < n; i++) { await b.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: r.x, y: r.y, deltaX: 0, deltaY: dy }, psid); await sleep(gap); }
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
    // 每 16ms 滚 240px 远快于人手，只记录；判定用接近真实的快速滚动（每 30ms 滚 120px）
    out.steps.wheelExtreme = wheelM;
    await pn(`document.getElementById('code-original').scrollTop = 0; 1`);
    await sleep(400);
    const wheelReal = await measure(async () => { const r: any = await rect('#code-original'); for (let i = 0; i < 50; i++) { await b.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: r.x, y: r.y, deltaX: 0, deltaY: 120 }, psid); await sleep(30); } await sleep(400); });
    out.steps.wheelReal = wheelReal;
    console.log('WHEEL real ' + JSON.stringify(wheelReal));
    // 两栏各约 9 千行同时滚动、同时绘制：大部分帧流畅，约 5% 的帧达到 2–3 个刷新周期。彻底解决要改成只渲染可见行（虚拟列表），留作后续
    check('同步开启时快速滚轮（每 30ms 滚 120px）：大部分帧流畅（p50 ≤ 17ms），偶发慢帧不超过 3 个刷新周期（p95 ≤ 50ms）', wheelReal.p50 <= 17 && wheelReal.p95 <= 50, { wheelReal, extreme: wheelM });
    // 速度：从文件中间开始（两栏都离两端很远），两栏起点故意错开（像断点跳转后各自对准断点行那样），逐帧比较移动距离
    const speedRun = async (sel: string, n: number, dy: number, gap: number) => { await pn(SPEED_START); await wheel(sel, n, dy, gap); return pn(SPEED_STOP); };
    await syncOn(false);
    await pn(`document.getElementById('code-original').scrollTop = 60000; document.getElementById('code-recovered').scrollTop = 64000; 1`);
    await sleep(500);
    await syncOn(true);
    // 响应：同步开启时滚轮由面板接管，两栏在同一帧开始动、同一帧停下（不再是鼠标下那一栏先动、另一栏追）
    const respRun = async (sel: string, n: number) => { await pn(RESP_START); await wheel(sel, n, 120, 30); return pn(RESP_STOP); };
    const r1: any = await respRun('#code-original', 3);
    const r2: any = await respRun('#code-recovered', 3);
    out.steps.response = { r1, r2 };
    check('同步开启时滚轮由面板接管（每个滚轮事件都 defaultPrevented），两栏在同一帧开始移动、同一帧停下', [r1, r2].every((r: any) => r && r.wheels > 0 && r.prevented === r.wheels && r.firstL >= 0 && r.firstL === r.firstR && r.lastL === r.lastR), { r1, r2 });
    await syncOn(false);
    const r3: any = await respRun('#code-original', 2);
    await syncOn(true);
    out.steps.responseOff = r3;
    check('同步关闭时滚轮交给浏览器原生滚动（不接管），只动鼠标下那一栏', !!r3 && r3.wheels > 0 && r3.prevented === 0 && r3.firstL >= 0 && r3.firstR === -1, r3);
    const s1: any = await speedRun('#code-original', 20, 120, 30);
    out.steps.speedLeft = s1;
    check('滚左栏：右栏每一帧移动的距离与左栏相同（相差 ≤ 2px）', !!s1 && s1.dl > 1000 && Math.abs(s1.dl - s1.dr) <= 2 && s1.maxDiff <= 2, s1);
    const s2: any = await speedRun('#code-recovered', 20, -120, 30);
    out.steps.speedRight = s2;
    check('滚右栏（往回滚）：左栏每一帧移动的距离与右栏相同（相差 ≤ 2px）', !!s2 && s2.dr < -1000 && Math.abs(s2.dl - s2.dr) <= 2 && s2.maxDiff <= 2, s2);
    const s3: any = await speedRun('#code-original', 30, 240, 16);
    out.steps.speedFast = s3;
    check('快速滚轮（每 16ms 滚 240px）两栏仍一样快（相差 ≤ 2px）', !!s3 && s3.dl > 3000 && Math.abs(s3.dl - s3.dr) <= 2 && s3.maxDiff <= 2, s3);
    // 用户的操作：关同步、把两栏手动对齐到同一行、再开同步并滚动：对好的那一行在两栏里一起移动，仍在同一高度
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
        L.scrollTop = i * lh - 200; R.scrollTop = rt.indexOf(s) * rh - 200;
        return { probe: s.slice(0, 80), left: i, right: rt.indexOf(s) };
      }
      return null;
    })()`);
    await sleep(500);
    await syncOn(true);
    const ROWY = (side: 'L' | 'R', n: number) => `(() => { const pre = document.getElementById(${JSON.stringify(side === 'L' ? 'code-original' : 'code-recovered')}); const row = pre.querySelectorAll('tr.code-row')[${n}]; return Math.round((row.getBoundingClientRect().top - pre.getBoundingClientRect().top) * 10) / 10; })()`;
    const y0 = manual ? [await pn(ROWY('L', manual.left)), await pn(ROWY('R', manual.right))] : null;
    const s4: any = await speedRun('#code-original', 12, 120, 30);
    const y1 = manual ? [await pn(ROWY('L', manual.left)), await pn(ROWY('R', manual.right))] : null;
    out.steps.manualAlign = { manual, y0, y1, s4 };
    check('关同步手动对齐后，再开同步滚动：对好的那一行在两栏里一起移动，仍在同一高度（相差 ≤ 2px）', !!manual && !!y0 && !!y1 && Math.abs(y0[0] - y0[1]) <= 2 && Math.abs(y1[0] - y1[1]) <= 2 && Math.abs(y1[0] - y0[0]) > 500, { manual, y0, y1, s4 });

    // ③ 慢慢滚（2026-11-29 用户反馈：鼠标一点点滑动时代码明显跟不上，滑快一点就没事）
    // 每隔 400ms 滚一小格：每一格之后，两栏在屏幕上都要已经移动（截两栏的图与上一格比较），
    // 并且逐帧记录：从滚轮事件到两栏开始移动隔了几帧、何时走完这一格的距离
    const SLOW_START = `(() => { const L = document.getElementById('code-original'), R = document.getElementById('code-recovered'); window.__slow = { ev: [], fr: [] }; if (!window.__slowHooked) { window.__slowHooked = true; document.addEventListener('wheel', (e) => { if (window.__slow) window.__slow.ev.push({ t: e.timeStamp, dy: e.deltaY }); }, { passive: true }); } window.__slowRec = true; const loop = (t) => { if (!window.__slow) return; window.__slow.fr.push([t, L.scrollTop, R.scrollTop]); if (window.__slowRec) requestAnimationFrame(loop); }; requestAnimationFrame(loop); return 1; })()`;
    // 每个滚轮事件：之后第一帧两栏各移动了多少、第几帧走完全部距离（相对事件之前那一帧的位置）
    const SLOW_STOP = `(() => { window.__slowRec = false; const s = window.__slow; window.__slow = null; const out = []; for (const e of s.ev) { const i0 = s.fr.findIndex((f) => f[0] >= e.t); if (i0 < 1) continue; const base = s.fr[i0 - 1]; let m = -1; for (let k = i0; k < s.fr.length; k++) if (s.fr[k][1] !== base[1] || s.fr[k][2] !== base[2]) { m = k; break; } if (m < 0) { out.push({ dy: e.dy, delay: -1 }); continue; } let done = -1; for (let k = m; k < s.fr.length; k++) if (Math.abs((s.fr[k][1] - base[1]) - e.dy) <= 1 && Math.abs((s.fr[k][2] - base[2]) - e.dy) <= 1) { done = k; break; } out.push({ dy: e.dy, delay: m - i0, firstL: Math.round((s.fr[m][1] - base[1]) * 10) / 10, firstR: Math.round((s.fr[m][2] - base[2]) * 10) / 10, doneMs: done < 0 ? -1 : Math.round(s.fr[done][0] - e.t) }); } return out; })()`;
    // 面板是 DevTools 里的子框架，截图只能对 DevTools 顶层窗口截：先找到面板 iframe 在 DevTools 窗口里的位置（穿过 shadow root）
    const frameAt: any = await ev(dsid, `(() => { const seen = []; const walk = (root) => { for (const el of root.querySelectorAll('*')) { if (el.tagName === 'IFRAME' && String(el.src).includes('/panel.html')) seen.push(el); if (el.shadowRoot) walk(el.shadowRoot); } }; walk(document); const f = seen.find((x) => x.getBoundingClientRect().width > 0); if (!f) return null; const r = f.getBoundingClientRect(); return { x: r.left, y: r.top }; })()`);
    out.steps.panelFrameAt = frameAt;
    const dpr: number = (await ev(dsid, 'window.devicePixelRatio')) || 1;
    // 截整个 DevTools 窗口，按设备像素裁出这一栏的一块，返回这块像素的摘要（带裁剪参数截图在这里会超时）
    const paneShot = async (id: string) => {
      const r: any = await pn(`(() => { const b = document.getElementById(${JSON.stringify(id)}).getBoundingClientRect(); return { x: b.left + 60, y: b.top + 4, w: Math.min(300, b.width - 80), h: Math.min(300, b.height - 8) }; })()`);
      const shot: any = await b.send('Page.captureScreenshot', { format: 'png' }, dsid);
      const img = decodePng(Buffer.from(shot.data, 'base64'));
      const x0 = Math.round(((frameAt?.x ?? 0) + r.x) * dpr), y0 = Math.round(((frameAt?.y ?? 0) + r.y) * dpr);
      const w = Math.round(r.w * dpr), h = Math.round(r.h * dpr);
      const hash = createHash('sha1');
      for (let y = y0; y < Math.min(img.height, y0 + h); y++) hash.update(img.data.subarray((y * img.width + x0) * 4, (y * img.width + Math.min(img.width, x0 + w)) * 4));
      return hash.digest('hex');
    };
    await syncOn(true);
    await pn(`document.getElementById('code-original').scrollTop = 40000; document.getElementById('code-recovered').scrollTop = 41000; 1`);
    await sleep(500);
    for (const [label, dy] of [['高精度滚轮（每格 20px）', 20], ['普通滚轮（每格 100px）', 100]] as Array<[string, number]>) {
      const r0: any = await pn(`document.getElementById('code-panels').getBoundingClientRect().top`);
      void r0;
      await pn(SLOW_START);
      const changed: boolean[] = [];
      let prevL = await paneShot('code-original');
      let prevR = await paneShot('code-recovered');
      const box: any = await pn(`(() => { const b = document.getElementById('code-recovered').getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; })()`);
      for (let n = 0; n < 5; n++) {
        await b.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: box.x, y: box.y, deltaX: 0, deltaY: dy }, psid);
        await sleep(400);
        const l = await paneShot('code-original');
        const rr = await paneShot('code-recovered');
        changed.push(l !== prevL && rr !== prevR);
        prevL = l; prevR = rr;
      }
      const per: any = await pn(SLOW_STOP);
      out.steps['slow-' + dy] = { changed, per };
      // delay：从事件之后的第一帧到两栏开始移动隔了几帧（浏览器派发滚轮事件本身约有 1 帧延迟）；first：开始移动的那一帧移动了多少
      const smallOk = dy < 50
        ? per.length === 5 && per.every((p: any) => p.delay >= 0 && p.delay <= 1 && Math.abs(p.firstL - dy) <= 1 && Math.abs(p.firstR - dy) <= 1)
        : per.length === 5 && per.every((p: any) => p.delay >= 0 && p.delay <= 1 && p.firstL >= dy * 0.3 && Math.abs(p.firstL - p.firstR) <= 1 && p.doneMs >= 0 && p.doneMs <= 250);
      check('慢慢滚 · ' + label + '：每一格之后两栏在屏幕上都已移动', changed.length === 5 && changed.every(Boolean), changed);
      check('慢慢滚 · ' + label + (dy < 50 ? '：两栏在同一帧开始移动，一开始就移动这一格的全部距离（跟手，不再慢慢追）' : '：两栏在同一帧开始移动，第一步就走三成以上，250ms 内走完'), smallOk, per);
    }

    // ④ 滚动刚停就操作：第一次单击大括号、第一次拖选复制都要立即生效
    const waitStill = async () => {
      // 两栏位置连续 3 帧不变就算停了（不额外等待）
      return pn(`new Promise((res) => { const L = document.getElementById('code-original'), R = document.getElementById('code-recovered'); let last = [L.scrollTop, R.scrollTop], same = 0, n = 0; const loop = () => { const cur = [L.scrollTop, R.scrollTop]; same = cur[0] === last[0] && cur[1] === last[1] ? same + 1 : 0; last = cur; if (same >= 3 || ++n > 300) res(n); else requestAnimationFrame(loop); }; requestAnimationFrame(loop); })`);
    };
    // 在左栏可视区里找一个看得见的 {（前面的拖动测试把右栏拖窄了），返回它在视口里的位置；找不到时带回这一栏的状态
    const VISIBLE_BRACE = `(() => { const pre = document.getElementById('code-original'); const pr = pre.getBoundingClientRect(); const g = pre.querySelector('.gutter-overlay'); const left = pr.left + 70; let visible = 0; for (const tr of pre.querySelectorAll('tr.code-row')) { const rr = tr.getBoundingClientRect(); if (rr.bottom < pr.top + 10 || rr.top > pr.bottom - 10) continue; visible++; const td = tr.cells[1]; const w = document.createTreeWalker(td, NodeFilter.SHOW_TEXT); let acc = 0; for (let n = w.nextNode(); n; n = w.nextNode()) { for (let j = 0; j < n.data.length; j++) { if (n.data[j] !== '{') continue; const r = document.createRange(); r.setStart(n, j); r.setEnd(n, j + 1); const b = r.getBoundingClientRect(); if (b.left > left && b.right < pr.right - 20 && b.top > pr.top + 10 && b.bottom < pr.bottom - 10) return { line: Number(tr.dataset.ln), col: acc + j, x: b.left + b.width * 0.3, y: (b.top + b.bottom) / 2 }; } acc += n.data.length; } } return { none: true, visible, pr: [pr.left, pr.top, pr.width, pr.height].map(Math.round), sl: pre.scrollLeft, st: pre.scrollTop }; })()`;
    const bx: any = await pn(`(() => { const b = document.getElementById('code-recovered').getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; })()`);
    // 先把左栏放到截图里那段 do { … }（行首附近就有 {），再往下滚 4 格、往上滚 4 格回来，停下的那一刻点
    await pn(`(() => { const pre = document.getElementById('code-original'); const rows = pre.querySelectorAll('tr.code-row'); for (let i = 1; i < rows.length; i++) { if (rows[i].cells[1].textContent.trim() === 'do {' && /_0x1dd75d = /.test(rows[i - 1].cells[1].textContent)) { const pr = pre.getBoundingClientRect(), rr = rows[i].getBoundingClientRect(); pre.scrollTop += (rr.top - pr.top) - 120; pre.scrollLeft = 0; return i; } } return -1; })()`);
    await sleep(400);
    for (let n = 0; n < 4; n++) { await b.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: bx.x, y: bx.y, deltaX: 0, deltaY: 100 }, psid); await sleep(30); }
    await waitStill();
    for (let n = 0; n < 4; n++) { await b.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: bx.x, y: bx.y, deltaX: 0, deltaY: -100 }, psid); await sleep(30); }
    await waitStill();
    const br: any = await pn(VISIBLE_BRACE);
    if (br && !br.none) {
      await b.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: br.x, y: br.y, buttons: 0 }, psid);
      await b.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: br.x, y: br.y, button: 'left', buttons: 1, clickCount: 1 }, psid);
      await b.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: br.x, y: br.y, button: 'left', buttons: 0, clickCount: 1 }, psid);
    }
    const afterClick: any = await pn(`new Promise((res) => requestAnimationFrame(() => res({ braces: globalThis.__obRecoverPanel.activeBraces(), caret: !!document.querySelector('#code-original .code-caret.on'), hl: CSS.highlights.get('ob-brace') ? [...CSS.highlights.get('ob-brace')].map((r) => r.toString()).join('') : '' })))`);
    out.steps.clickAfterScroll = { br, afterClick };
    check('滚动刚停（鼠标在右栏滚）就单击左栏的 {：第一次单击就高亮这对括号、出现光标', !!br && !!afterClick.braces && afterClick.braces.open[0] === br.line && afterClick.braces.open[1] === br.col && afterClick.hl === '{}' && afterClick.caret, { br, afterClick });
    for (let n = 0; n < 4; n++) { await b.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: bx.x, y: bx.y, deltaX: 0, deltaY: -100 }, psid); await sleep(30); }
    await waitStill();
    await pn(`(() => { window.__copied = null; if (!window.__copyHooked) { window.__copyHooked = true; window.addEventListener('copy', (e) => { window.__copied = e.clipboardData.getData('text/plain'); }); } return 1; })()`);
    const dr: any = await pn(`(() => { const pre = document.getElementById('code-recovered'); const pr = pre.getBoundingClientRect(); const rows = [...pre.querySelectorAll('tr.code-row')].filter((tr) => { const r = tr.getBoundingClientRect(); return r.top > pr.top + 10 && r.bottom < pr.bottom - 10 && tr.cells[1].textContent.trim().length > 3; }); const a = rows[0], z = rows[3]; if (!a || !z) return { none: true, rows: rows.length, pr: [pr.left, pr.top, pr.width, pr.height].map(Math.round) }; const ta = a.cells[1], tz = z.cells[1]; const ra = document.createRange(); ra.selectNodeContents(ta); const rz = document.createRange(); rz.selectNodeContents(tz); const ba = ra.getBoundingClientRect(), bz = rz.getBoundingClientRect(); const x0 = Math.max(ba.left + 1, pr.left + 70); return { from: Number(a.dataset.ln), to: Number(z.dataset.ln), x0, y0: (ba.top + ba.bottom) / 2, x1: Math.max(x0 + 10, Math.min(bz.right - 1, pr.right - 24)), y1: (bz.top + bz.bottom) / 2 }; })()`);
    if (dr && !dr.none) {
      await b.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: dr.x0, y: dr.y0, buttons: 0 }, psid);
      await b.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: dr.x0, y: dr.y0, button: 'left', buttons: 1, clickCount: 1 }, psid);
      for (let i = 1; i <= 6; i++) await b.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: dr.x0 + ((dr.x1 - dr.x0) * i) / 6, y: dr.y0 + ((dr.y1 - dr.y0) * i) / 6, button: 'left', buttons: 1 }, psid);
      await b.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: dr.x1, y: dr.y1, button: 'left', buttons: 0, clickCount: 1 }, psid);
      await b.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'c', code: 'KeyC', windowsVirtualKeyCode: 67, modifiers: 2, commands: ['copy'] }, psid);
      await b.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'c', code: 'KeyC', windowsVirtualKeyCode: 67, modifiers: 2 }, psid);
      await sleep(200);
    }
    const copied: any = await pn(`window.__copied`);
    const expectHead: any = dr ? await pn(`document.getElementById('code-recovered').querySelectorAll('tr.code-row')[${dr.from}].cells[1].textContent`) : null;
    out.steps.dragAfterScroll = { dr, copiedLines: typeof copied === 'string' ? copied.split('\n').length : null, copiedHead: typeof copied === 'string' ? copied.slice(0, 60) : copied };
    check('滚动刚停就拖选几行并 Ctrl+C：第一次拖选就选中并复制到这几行代码', !!dr && typeof copied === 'string' && copied.split('\n').length === dr.to - dr.from + 1 && copied.split('\n')[0].length > 0 && String(expectHead).includes(copied.split('\n')[0]), out.steps.dragAfterScroll);

    // ⑤ 横向滚动时行号列不抖（2026-11-29 用户反馈）：横向滚动进行中连续截图，
    // 行号那一列的像素每一张都相同（固定在左边），代码区在变（确实在横向滚动）
    const bands = async () => {
      const r: any = await pn(`(() => { const pre = document.getElementById('code-original'); const b = pre.getBoundingClientRect(); const g = pre.querySelector('.gutter-overlay'); const gw = g ? g.getBoundingClientRect().width : 50; return { x: b.left, y: b.top + 20, gw: Math.max(20, gw - 4), h: Math.min(400, b.height - 40), cx: b.left + gw + 40, cw: Math.min(300, b.width - gw - 60), sl: pre.scrollLeft }; })()`);
      const shot: any = await b.send('Page.captureScreenshot', { format: 'png' }, dsid);
      const img = decodePng(Buffer.from(shot.data, 'base64'));
      const crop = (cx: number, cw: number) => {
        const x0 = Math.round(((frameAt?.x ?? 0) + cx) * dpr), y0 = Math.round(((frameAt?.y ?? 0) + r.y) * dpr);
        const w = Math.round(cw * dpr), h = Math.round(r.h * dpr);
        const hh = createHash('sha1');
        for (let y = y0; y < Math.min(img.height, y0 + h); y++) hh.update(img.data.subarray((y * img.width + x0) * 4, (y * img.width + Math.min(img.width, x0 + w)) * 4));
        return hh.digest('hex').slice(0, 12);
      };
      return { gutter: crop(r.x + 1, r.gw), code: crop(r.cx, r.cw), sl: r.sl };
    };
    await pn(`document.getElementById('code-original').scrollLeft = 0; 1`);
    await sleep(300);
    await pn(`document.getElementById('code-original').scrollLeft = 40; 1`);
    await sleep(400);
    const hb: any = await pn(`(() => { const b = document.getElementById('code-original').getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; })()`);
    const shots: any[] = [await bands()];
    let sending = true;
    const sender = (async () => { for (let n = 0; n < 40 && sending; n++) { await b.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: hb.x, y: hb.y, deltaX: 60, deltaY: 0 }, psid); await sleep(35); } })();
    for (let n = 0; n < 8; n++) shots.push(await bands());
    sending = false;
    await sender;
    out.steps.hscroll = shots;
    const gutterSame = shots.every((s) => s.gutter === shots[0].gutter);
    const codeMoved = new Set(shots.map((s) => s.code)).size >= 4 && shots[shots.length - 1].sl > shots[0].sl + 200;
    check('横向滚动进行中连续截图：行号列每一张都相同（不抖），代码区在横向移动', gutterSame && codeMoved, { gutterSame, codeMoved, shots });
    // 大文件性能（2026-11-29 第 2 项：代码栏分块、屏幕外不渲染）：只用新旧构建都有的操作，便于前后对比。
    // 放在最后：搜索跳到匹配处会滚动面板所在的外层容器，放在截图检查之前会让截图的裁剪位置失准
    // 搜索：在右栏搜索框里直接触发搜索，计到排版完成
    const PERF = `(() => { const out = {}; const time = (f) => { const t0 = performance.now(); f(); document.body.getBoundingClientRect(); void document.getElementById('code-recovered').scrollHeight; return Math.round(performance.now() - t0); };
      const i = document.getElementById('search-recovered');
      for (const q of ['Si', 'function', 'Signature']) out['search:' + q] = time(() => { i.value = q; i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
      i.value = ''; i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      return out; })()`;
    const perf1: any = await pn(PERF);
    await sleep(500);
    const perf2: any = await pn(PERF);
    out.steps.bigFilePerf = { perf1, perf2 };
    console.log('PERF ' + JSON.stringify({ perf1, perf2 }));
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
