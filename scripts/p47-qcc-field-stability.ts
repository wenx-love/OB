// 2026-12-01 用户：「像 TimeStamp 这种时间戳，虽然可能第二次请求不变，但要拿这个页面的数据就得还原它的算法，不能变成定值；
// key、iv 这种是固定的就可以。分析这个网站，这些请求体哪些参数不变、哪些要变」。用户批准 7 个单位。
//
// qccqcc 杭州列表页：A 加载 → 下一页 ×2；B 同一浏览器重新加载 → 下一页 ×1；C 新访客（新的浏览器上下文）加载 → 下一页 ×1。
// 共 3 次页面加载 + 4 次点击 = 7 个单位（与 L1 运行器同一计数），结束时写入 budget-ledger.json。
// 只记录「同不同」：每个字段在各次观测里的值按出现顺序标成 v1、v2……（不写值、不写哈希），以及长度、字符类别、
// 是不是像时间戳（只记与当前时间差的量级）、它等于页面里哪个全局值（qccppm 的第几段、qccrkeys 的第几项、GuestId cookie）。
// 不保存任何值、cookie、请求头的值；请求头只记名字与同不同。不加载扩展，不执行页面以外的代码。
// 运行：RUN_ID=<编号> npx tsx scripts/p47-qcc-field-stability.ts
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { createHash, randomBytes } from 'node:crypto';
import process from 'node:process';

const ROOT = process.cwd();
const env = process.env;
const RUN_ID = String(env.RUN_ID || '');
if (!/^[a-z0-9-]+$/.test(RUN_ID)) { console.log('RUN_ID required'); process.exit(2); }
const SITE = ROOT + '/test/fixtures/real-ob-sites/l1-qccqcc-hangzhou';
const LEDGER = SITE + '/budget-ledger.json';
const OUT = SITE + '/run-20261128T0454Z/observed/field-stability.' + RUN_ID + '.json';
const CHROME = env.CHROME_PATH || 'C:/Users/Administrator/AppData/Local/Google/Chrome/Application/chrome.exe';
const PORT = 9561;
const TARGET = 'https://hangzhou.qccqcc.com/list.html?keyword=%E5%86%B2%E9%94%8B%E8%A1%A3';
const TARGET_HOST = 'hangzhou.qccqcc.com';
const API_HOST = 'newopenapiweb.17qcc.com';
const SCRIPT_URL = 'https://j.17qcc.com/combo?ajax-20&imglazy&pager-5&template-6&rollload&ajaxmethord-5&pluploadfull&qccer-1&hpaitop-5&hpailist-2';
const ARCHIVE = readFileSync(SITE + '/run-20261128T0454Z/script.js', 'utf8');
// 本次运行最多用多少单位（用户批准共 7 个；第一次运行 fs-20261201-01 用了 4 个，B 的加载在 Page.navigate 处超时）
const UNITS_APPROVED = Number(env.UNITS || 7);
// 每次访问：标签 + 点下一页的次数。页面加载时就会发出带全部正文字段的请求，只比较跨加载时不用点
const PLAN = String(env.PLAN || 'A2,B1,C1').split(',').map((x) => ({ label: x[0] as 'A' | 'B' | 'C' | 'D', clicks: Number(x.slice(1)) }));
const DQ = String.fromCharCode(34);
const nextCls = [...new Set([...ARCHIVE.matchAll(new RegExp('nextCls *: *' + DQ + '([A-Za-z0-9_-]+)' + DQ, 'g'))].map((m) => m[1]))];
const NEXT_CLS = nextCls.length === 1 ? nextCls[0] : null;
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const sha = (s: string | Buffer) => createHash('sha256').update(s).digest('hex');
const SALT = randomBytes(32);
const h = (s: string) => createHash('sha256').update(SALT).update(s).digest('hex');

const NEXT_PROBE = `(function(cls){var box=document.querySelector('#page');if(!box)return {found:false,why:'no #page'};var c=cls?[].slice.call(box.querySelectorAll('a.'+cls)):[];if(c.length!==1)return {found:false,why:'candidates '+c.length};var a=c[0];a.scrollIntoView({block:'center'});var r=a.getBoundingClientRect();var top=document.elementFromPoint(r.left+r.width/2,r.top+r.height/2);return {found:true,x:r.left+r.width/2,y:r.top+r.height/2,covered:!(top&&(top===a||a.contains(top))),disabled:a.classList.contains('disabled')}})(${JSON.stringify(NEXT_CLS)})`;
// 页面里的全局值：只读，值只进本进程内存
const READ_GLOBALS = `(function(){var o={};try{o.qccppm=typeof qccppm==='string'?qccppm:null}catch(e){o.qccppm=null}try{o.qccrkeys=Array.isArray(window.qccrkeys)?window.qccrkeys.map(function(x){return (typeof x==='string'||typeof x==='number')?String(x):null}):null}catch(e){o.qccrkeys=null}var m=document.cookie.match(/(?:^|;\\s*)GuestId=([^;]*)/);o.guest=m?decodeURIComponent(m[1]):null;o.ver=typeof window.QccJsWebVer==='string'?window.QccJsWebVer:null;return JSON.stringify(o)})()`;

function connect(wsUrl: string): Promise<any> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    let id = 0;
    const pending = new Map<number, any>();
    const listeners: ((m: any) => void)[] = [];
    ws.onmessage = (ev: any) => {
      const m = JSON.parse(String(ev.data));
      if (m.id) {
        const p = pending.get(m.id);
        if (p) { pending.delete(m.id); clearTimeout(p.timer); m.error ? p.reject(new Error(m.error.message)) : p.resolve(m.result); }
        return;
      }
      for (const f of listeners) { try { f(m); } catch { /* listener error */ } }
    };
    ws.onerror = () => reject(new Error('ws error'));
    ws.onopen = () => resolve({
      send(method: string, params: any = {}, sessionId?: string): Promise<any> {
        return new Promise((res, rej) => {
          const i = ++id;
          const timer = setTimeout(() => { pending.delete(i); rej(new Error('CDP timeout: ' + method)); }, method === 'Page.navigate' ? 60000 : 25000);
          pending.set(i, { resolve: res, reject: rej, timer });
          const msg: any = { id: i, method, params };
          if (sessionId) msg.sessionId = sessionId;
          ws.send(JSON.stringify(msg));
        });
      },
      on(f: (m: any) => void) { listeners.push(f); },
      close() { ws.close(); },
    });
  });
}

/** 值的形状（不含值） */
function shape(s: string): any {
  const cls = /^\d+$/.test(s) ? 'digits' : /^[0-9a-f]+$/i.test(s) ? 'hex' : /^[A-Za-z0-9+/]+=*$/.test(s) ? 'base64' : /^[A-Za-z0-9_.-]+$/.test(s) ? 'alnum' : 'other';
  let time: any = null;
  if (/^\d{10}$|^\d{13}$/.test(s)) {
    const ms = s.length === 10 ? Number(s) * 1000 : Number(s);
    const d = Math.abs(ms - Date.now()) / 1000;
    time = { unit: s.length === 10 ? 's' : 'ms', nearNow: d < 60 ? '<1min' : d < 3600 ? '<1h' : d < 86400 ? '<1d' : d < 30 * 86400 ? '<30d' : 'far' };
  }
  return { length: s.length, cls, time };
}

async function main(): Promise<void> {
  if (existsSync(OUT)) { console.log('REFUSED: output exists ' + OUT); process.exit(2); }
  const out: any = { schema: 'ob-recover.qcc-field-stability/1', runId: RUN_ID, startedAt: new Date().toISOString(), approved: 'user 2026-12-01: 批准 7 个单位（max 7 units）' + (env.APPROVED_NOTE ? '；' + env.APPROVED_NOTE : ''), recordsNoValues: true, budget: { pageLoads: 0, clicks: 0 }, visits: [], blockedNavigations: [], stop: null };
  const save = () => writeFileSync(OUT, JSON.stringify(out, null, 2));
  const stop = (gate: string, detail: any) => { out.stop = { gate, detail }; save(); throw new Error('STOP ' + gate); };
  const lg0 = JSON.parse(readFileSync(LEDGER, 'utf8'));
  if (!(Number(lg0.remaining) >= UNITS_APPROVED)) { console.log('budget insufficient'); process.exit(2); }
  out.budget.ledgerRemainingBefore = Number(lg0.remaining);
  save();

  // 值只在内存里：字段键 → 这一次观测的值
  const obs: { visit: string; idx: number; phase: string; kind: string; key: string; value: string }[] = [];
  const globalsOf = new Map<string, Map<string, string>>(); // visit → 全局值名 → 值

  const PROFILE = mkdtempSync((env.TEMP || ROOT) + '/ob-fieldstab-');
  const child = spawn(CHROME, ['--remote-debugging-port=' + PORT, '--user-data-dir=' + PROFILE, '--no-first-run', '--no-default-browser-check', '--window-size=1400,950',
    '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', '--disable-background-timer-throttling', 'about:blank'], { stdio: 'ignore', windowsHide: true });
  const kill = () => { if (child.pid && child.exitCode === null) { try { execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' }); } catch { /* gone */ } } };
  const finish = () => {
    out.finishedAt = new Date().toISOString();
    out.budget.unitsConsumed = out.budget.pageLoads + out.budget.clicks;
    if (out.budget.unitsConsumed > 0 && !out.budget.ledgerWritten) {
      const lg = JSON.parse(readFileSync(LEDGER, 'utf8'));
      lg.entries.push({ id: 'field-stability-' + RUN_ID, units: out.budget.unitsConsumed, source: 'written by scripts/p47-qcc-field-stability.ts at the end of the run from its own counters: pageLoads ' + out.budget.pageLoads + ', clicks ' + out.budget.clicks, recordedBy: 'runner', stop: out.stop ? out.stop.gate : null, evidenceFile: 'run-20261128T0454Z/observed/field-stability.' + RUN_ID + '.json', approvedBy: out.approved });
      lg.used = Number(lg.used) + out.budget.unitsConsumed;
      lg.remaining = Number(lg.budget) - lg.used;
      writeFileSync(LEDGER, JSON.stringify(lg, null, 2) + '\n');
      out.budget.ledgerWritten = true;
      out.budget.ledgerRemainingAfter = lg.remaining;
    }
    summarize();
    save();
  };
  const watchdog = setTimeout(() => { out.stop = out.stop ?? { gate: 'global-cap-9min' }; finish(); kill(); process.exit(3); }, 9 * 60000);

  /** 只写「同不同」：每个键的值按出现顺序标 v1、v2…；再归类刷新边界 */
  function summarize(): void {
    const byKey = new Map<string, typeof obs>();
    for (const o of obs) { const l = byKey.get(o.kind + ':' + o.key) ?? []; l.push(o); byKey.set(o.kind + ':' + o.key, l); }
    const fields: any[] = [];
    for (const [k, list] of byKey) {
      const labels = new Map<string, string>();
      const seen = list.map((o) => {
        const hv = h(o.value);
        if (!labels.has(hv)) labels.set(hv, 'v' + (labels.size + 1));
        return { at: o.visit + o.idx + (o.phase ? '/' + o.phase : ''), label: labels.get(hv) };
      });
      const lab = (pred: (o: (typeof list)[number]) => boolean) => [...new Set(list.filter(pred).map((o) => labels.get(h(o.value))))];
      const inA = lab((o) => o.visit === 'A');
      const a1 = list.find((o) => o.visit === 'A');
      const b1 = list.find((o) => o.visit === 'B');
      const c1 = list.find((o) => o.visit === 'C');
      const same = (x?: any, y?: any) => !!x && !!y && h(x.value) === h(y.value);
      // 每次加载里出现过的值（按访问分组）：任何一次加载里有两个以上的值就是逐请求变化；否则比较各次加载
      const visits = [...new Set(list.map((o) => o.visit))];
      const perVisit = visits.map((vl) => ({ visit: vl, values: lab((o) => o.visit === vl) }));
      const loadsSame = perVisit.every((x) => x.values.length === 1) && new Set(perVisit.map((x) => x.values[0])).size === 1;
      let boundary = 'unknown';
      if (perVisit.some((x) => x.values.length > 1)) boundary = 'per-request（同一次加载里各请求不同）';
      else if (visits.length >= 2 && !(a1 && b1)) boundary = loadsSame ? 'same-across-loads（' + visits.length + ' 次加载（' + visits.join('、') + '）都相同）' : 'differs-across-loads（同一次加载里不变，各次加载不同）';
      else if (inA.length > 1) boundary = 'per-request（同一次加载里各请求不同）';
      else if (a1 && b1 && !same(a1, b1)) boundary = 'per-page-load（同一次加载里不变，重新加载就变）';
      else if (a1 && b1 && c1 && !same(a1, c1)) boundary = 'per-visitor（同一访客重新加载不变，新访客不同）';
      else if (a1 && b1 && c1) boundary = 'stable（三次加载、两个访客都相同）';
      // 等于页面里哪个全局值（同一次加载里比）
      const equals = new Set<string>();
      for (const o of list) {
        const g = globalsOf.get(o.visit);
        if (!g) continue;
        for (const [name, v] of g) if (v === o.value && !(o.kind === 'global' && o.key === name)) equals.add(name);
      }
      fields.push({ key: k, observations: seen.length, labels: seen, boundary, shape: shape(list[0].value), equalsGlobal: [...equals].sort() });
    }
    out.fields = fields.sort((x, y) => x.key.localeCompare(y.key));
  }

  let b: any;
  try {
    let ver: any = null;
    for (let i = 0; i < 80 && !ver; i++) { try { ver = await (await fetch('http://127.0.0.1:' + PORT + '/json/version', { signal: AbortSignal.timeout(2000) })).json(); } catch { await sleep(300); } }
    if (!ver) stop('browser-unreachable', null);
    out.browser = ver.Browser;
    b = await connect(ver.webSocketDebuggerUrl);
    const ev = async (sid: string, expression: string, ms = 15000) => {
      const r: any = await Promise.race([b.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true, userGesture: true }, sid), sleep(ms).then(() => ({ timeout: true }))]);
      if (r.timeout) return { timeout: true };
      return r.exceptionDetails ? { error: r.exceptionDetails.text } : r.result.value;
    };
    const until = async (fn: () => Promise<any>, ms = 15000, stepMs = 300): Promise<any> => {
      const t0 = Date.now();
      while (Date.now() - t0 < ms) { let v: any = null; try { v = await fn(); } catch { v = null; } if (v) return v; await sleep(stepMs); }
      return null;
    };

    const visit = async (label: 'A' | 'B' | 'C' | 'D', contextId: string | undefined, clicks: number) => {
      const info: any = { label, newVisitor: !!contextId, document: null, apiRequests: [], clicks: [] };
      out.visits.push(info);
      const page = await b.send('Target.createTarget', { url: 'about:blank', ...(contextId ? { browserContextId: contextId } : {}) });
      const sid: string = (await b.send('Target.attachToTarget', { targetId: page.targetId, flatten: true })).sessionId;
      await b.send('Page.enable', {}, sid);
      await b.send('Network.enable', {}, sid);
      const ft = await b.send('Page.getFrameTree', {}, sid);
      const mainFrame = ft.frameTree.frame.id;
      await b.send('Fetch.enable', { patterns: [{ urlPattern: '*', resourceType: 'Document', requestStage: 'Request' }] }, sid);
      let reqIdx = 0;
      let phase = 'load';
      let scriptSha: string | null = null;
      b.on(async (m: any) => {
        if (m.sessionId !== sid) return;
        if (m.method === 'Fetch.requestPaused') {
          const u = String(m.params.request.url);
          let host = '';
          try { host = new URL(u).host; } catch { host = ''; }
          // 主框架只许打开目标页面；别的地方（登录页、跳转）一律中止
          if (m.params.frameId === mainFrame && host !== TARGET_HOST && !u.startsWith('about:')) {
            out.blockedNavigations.push({ visit: label, host });
            await b.send('Fetch.failRequest', { requestId: m.params.requestId, errorReason: 'Aborted' }, sid).catch(() => null);
          } else await b.send('Fetch.continueRequest', { requestId: m.params.requestId }, sid).catch(() => null);
          return;
        }
        if (m.method === 'Network.responseReceived' && m.params.response && String(m.params.response.url) === SCRIPT_URL && scriptSha === null) {
          scriptSha = '';
          setTimeout(async () => {
            try { const r = await b.send('Network.getResponseBody', { requestId: m.params.requestId }, sid); const body = r.base64Encoded ? Buffer.from(r.body, 'base64').toString('utf8') : r.body; scriptSha = sha(body); info.scriptEqualsArchive = scriptSha === sha(ARCHIVE); } catch { info.scriptEqualsArchive = 'unreadable'; }
          }, 1500);
          return;
        }
        if (m.method === 'Network.requestWillBeSent') {
          const r = m.params.request;
          let url: URL;
          try { url = new URL(String(r.url)); } catch { return; }
          if (url.host !== API_HOST || r.method !== 'POST') return;
          const idx = ++reqIdx;
          const rec: any = { idx, path: url.pathname, phase, headerNames: [], bodyFields: [] };
          info.apiRequests.push(rec);
          // 请求头：只记非通用的名字；值进内存比较
          for (const [k, v] of Object.entries(r.headers ?? {})) {
            const lk = k.toLowerCase();
            if (/^(accept|accept-language|content-type|user-agent|referer|origin|sec-|content-length)/.test(lk)) continue;
            rec.headerNames.push(lk);
            obs.push({ visit: label, idx, phase: rec.path.split('/').pop(), kind: 'header', key: lk, value: String(v) });
          }
          let body: string | null = typeof r.postData === 'string' ? r.postData : null;
          if (body === null && r.hasPostData) { try { body = (await b.send('Network.getRequestPostData', { requestId: m.params.requestId }, sid)).postData; } catch { body = null; } }
          let parsed: any = null;
          try { parsed = body ? JSON.parse(body) : null; } catch { parsed = null; }
          if (!parsed && body) { try { parsed = Object.fromEntries(new URLSearchParams(body)); } catch { parsed = null; } }
          rec.bodyKind = parsed ? (body && body.trim().startsWith('{') ? 'json' : 'form') : body ? 'other' : 'none';
          if (parsed && typeof parsed === 'object') {
            for (const [k, v] of Object.entries(parsed)) {
              rec.bodyFields.push(k);
              if (v === null || typeof v === 'object') continue;
              obs.push({ visit: label, idx, phase: rec.path.split('/').pop(), kind: 'body', key: k, value: String(v) });
            }
          }
          save();
        }
      });

      out.budget.pageLoads++;
      save();
      // 导航慢（第一次运行 B 在这里 25 秒没回应）：等 60 秒，超时也不算失败，由下面的文档检查决定
      const t0 = Date.now();
      const nav: any = await b.send('Page.navigate', { url: TARGET }, sid).catch((e: any) => ({ errorText: String(e.message) }));
      info.navigateMs = Date.now() - t0;
      if (nav.errorText && !/CDP timeout/.test(nav.errorText)) stop('navigation-failed-' + label, nav.errorText);
      if (nav.errorText) info.navigateNote = nav.errorText;
      const doc = await until(async () => { const r = await ev(sid, `JSON.stringify({host:location.host,path:location.pathname,ready:document.readyState})`, 5000); try { const j = JSON.parse(String(r)); return j.ready === 'complete' ? j : null; } catch { return null; } }, 60000, 1000);
      info.document = doc;
      save();
      if (!doc || doc.host !== TARGET_HOST || doc.path !== '/list.html') stop('not-target-document-' + label, doc);
      await sleep(2500);
      // 页面里的全局值（只读）
      let g: any = null;
      try { g = JSON.parse(String(await ev(sid, READ_GLOBALS))); } catch { g = null; }
      const gm = new Map<string, string>();
      if (g) {
        if (typeof g.qccppm === 'string') g.qccppm.split('|').forEach((x: string, i: number) => gm.set('qccppm[' + i + ']', x));
        if (Array.isArray(g.qccrkeys)) g.qccrkeys.forEach((x: string | null, i: number) => { if (typeof x === 'string') gm.set('qccrkeys[' + i + ']', x); });
        if (typeof g.guest === 'string') gm.set('cookie:GuestId', g.guest);
        if (typeof g.ver === 'string') gm.set('QccJsWebVer', g.ver);
      }
      globalsOf.set(label, gm);
      info.globals = { qccppmSegments: g && typeof g.qccppm === 'string' ? g.qccppm.split('|').length : null, qccrkeysLength: g && Array.isArray(g.qccrkeys) ? g.qccrkeys.length : null, guestCookie: !!(g && g.guest) };
      for (const [name, v] of gm) obs.push({ visit: label, idx: 0, phase: '', kind: 'global', key: name, value: v });
      save();

      for (let k = 1; k <= clicks; k++) {
        const np = await ev(sid, NEXT_PROBE);
        info.clicks.push({ k, probe: np && np.found ? { found: true, covered: np.covered, disabled: np.disabled } : np });
        if (!np || !np.found || np.covered || np.disabled) stop('next-button-unusable-' + label + k, np);
        const before = info.apiRequests.filter((r: any) => /GetPageList/.test(r.path)).length;
        phase = 'click' + k;
        out.budget.clicks++;
        save();
        for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) {
          try { await b.send('Input.dispatchMouseEvent', { type, x: np.x, y: np.y, button: 'left', clickCount: type === 'mouseMoved' ? 0 : 1 }, sid); } catch { /* recorded below */ }
        }
        const got = await until(async () => info.apiRequests.filter((r: any) => /GetPageList/.test(r.path)).length > before, 20000, 300);
        info.clicks[k - 1].getPageListSent = !!got;
        await sleep(2500);
      }
      await b.send('Target.closeTarget', { targetId: page.targetId }).catch(() => null);
    };

    if (PLAN.reduce((n, v) => n + 1 + v.clicks, 0) > UNITS_APPROVED) stop('plan-exceeds-approved-units', PLAN);
    out.plan = PLAN;
    // C、D：各自一个新的浏览器上下文（新访客，没有之前的 cookie）。同一访客第二次加载会被跳到 www.17qcc.com（fs-20261201-02），所以跨加载比较用两个新访客
    for (const v of PLAN) {
      const ctx = v.label === 'C' || v.label === 'D' ? await b.send('Target.createBrowserContext', {}) : null;
      if (out.visits.length) await sleep(5000);
      await visit(v.label, ctx ? ctx.browserContextId : undefined, v.clicks);
    }
  } catch (e: any) {
    if (!out.stop) out.stop = { gate: 'error', detail: String(e && e.message ? e.message : e) };
  } finally {
    clearTimeout(watchdog);
    finish();
    try { b?.close(); } catch { /* closed */ }
    kill();
    console.log('wrote ' + OUT + ' stop=' + JSON.stringify(out.stop) + ' units=' + out.budget.unitsConsumed);
  }
}
main();
