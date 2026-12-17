/**
 * Sandbox — 隔离执行 recover 引擎
 * MV3 sandbox 页面允许 eval/new Function
 */
import { recover, parseCode } from '../../core/pipeline.js';
import { generateCodeWithLineOrigins } from '../../core/generator.js';
import { applyVerifiedReplacements } from '../../core/verified-replacer.js';
import { buildRestoredViewFromParams } from '../../core/restored-view.js';
import { chunkStates } from '../devtools/highlight.js';
import type { DryRunResult } from '../../core/replacement-dryrun.js';
import type { ValidationScript } from '../../core/capture-validation.js';
import formatWorkerUrl from './format.worker.ts?worker&url';

/**
 * 在隔离 iframe 中执行代码。
 * 比直接 new Function 更安全——限制了全局作用域。
 */
async function sandboxEval(code: string): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const iframe = document.createElement('iframe');
    iframe.style.display = 'none';
    document.body.appendChild(iframe);

    try {
      const win = iframe.contentWindow as any;
      if (!win) throw new Error('Cannot access iframe contentWindow');

      // 注入安全的全局函数（解码器需要的）
      win.atob = atob;
      win.btoa = btoa;
      win.decodeURIComponent = decodeURIComponent;
      win.encodeURIComponent = encodeURIComponent;
      win.decodeURI = decodeURI;
      win.encodeURI = encodeURI;
      win.escape = escape;
      win.unescape = unescape;
      win.parseInt = parseInt;
      win.parseFloat = parseFloat;
      win.isNaN = isNaN;
      win.isFinite = isFinite;
      win.String = String;
      win.Number = Number;
      win.Boolean = Boolean;
      win.Array = Array;
      win.Object = Object;
      win.Math = Math;
      win.Date = Date;
      win.RegExp = RegExp;
      win.JSON = JSON;
      win.Map = Map;
      win.Set = Set;
      win.Error = Error;
      win.TypeError = TypeError;
      win.RangeError = RangeError;
      win.Uint8Array = Uint8Array;
      win.ArrayBuffer = ArrayBuffer;
      win.TextEncoder = TextEncoder;
      win.TextDecoder = TextDecoder;
      win.console = { log() {}, warn() {}, error() {}, info() {}, debug() {}, trace() {}, dir() {}, table() {} };

      const result = win.eval(code);
      resolve(result);
    } catch (err: any) {
      reject(err);
    } finally {
      document.body.removeChild(iframe);
    }
  });
}

/**
 * T 行：在一个全新的子 iframe 里执行一段代码，返回最后一个表达式的值。
 * 扩展的沙箱页是隔离来源，它建出的子 iframe 也是跨源的，不能直接读写 contentWindow（上面的 sandboxEval 因此在扩展里不可用）。
 * 这里改用 postMessage：子 iframe 里只有一小段「收到代码就执行、把结果发回」的脚本；每次求值一个新 iframe，用完即删，
 * 代码即使改坏了内置对象也影响不到沙箱页和插件。超时兜底（循环已插计数上限，正常到不了这里）。
 * later：代码的值是一个 Promise（async 函数的核对）：等它完成，由代码自己把结果发回
 */
function evalInFreshFrame(code: string, timeoutMs = 20000, later = false): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const frame = document.createElement('iframe');
    frame.style.display = 'none';
    const nonce = Math.random().toString(36).slice(2) + Date.now().toString(36);
    // srcdoc 继承父页（sandbox.html）的 CSP：下面这段内联脚本靠 manifest 沙箱 CSP 里它的 sha256 放行（没有 unsafe-inline），别删。
    // hash 是构建时从这里的原文算出来的（build/sandbox-csp.ts），改了脚本重新构建即可；test/sandbox-csp-hash.test.ts 会核对
    frame.srcdoc = '<!doctype html><meta charset="utf-8"><script>window.addEventListener("message",function(e){var d=e.data||{};var r;try{r={ok:true,value:(0,eval)(d.code)};}catch(err){r={ok:false,error:String(err&&err.message||err)};}e.source.postMessage({nonce:d.nonce,r:r},"*");});<\/script>';
    let timer = 0;
    const cleanup = (): void => { clearTimeout(timer); window.removeEventListener('message', onMsg); frame.remove(); };
    const onMsg = (e: MessageEvent): void => {
      if (e.source !== frame.contentWindow || !e.data || e.data.nonce !== nonce) return;
      // 下面那段脚本执行完就发一次：Promise 还没完成，等代码自己发的那次（执行时就报错的，照样在这里结束）
      if (later && !e.data.late && e.data.r && e.data.r.ok) return;
      cleanup();
      if (e.data.r && e.data.r.ok) resolve(e.data.r.value);
      else reject(new Error(e.data.r ? e.data.r.error : '沙箱没有返回结果'));
    };
    timer = window.setTimeout(() => { cleanup(); reject(new Error('沙箱执行超时（' + timeoutMs / 1000 + ' 秒）')); }, timeoutMs);
    window.addEventListener('message', onMsg);
    if (later) {
      const post = '(function (r) { parent.postMessage({ nonce: ' + JSON.stringify(nonce) + ', late: true, r: r }, "*"); })';
      code = '(function (post) { Promise.resolve(' + code + ').then(function (v) { post({ ok: true, value: v }); }, function (e) { post({ ok: false, error: String(e && e.message || e) }); }); })(' + post + ')';
    }
    frame.onload = () => frame.contentWindow?.postMessage({ nonce, code }, '*');
    document.body.appendChild(frame);
  });
}

window.addEventListener('message', async (event) => {
  const { method, params } = event.data || {};
  const port = event.ports?.[0];
  if (!port || !method) return;

  try {
    if (method === 'recover') {
      const opts: any = {
        useSandbox: true,
        sandboxEval,
        enableObjectMapping: true,
      };
      if (params.externalMappings) {
        opts.externalMappings = params.externalMappings;
      }
      const result = await recover(params.code, opts);
      port.postMessage({ result });
    } else if (method === 'format') {
      const ast = parseCode(params.code);
      // 同时给出每一行对应的原文偏移：断点命中后左栏据此跳到断点所在行
      const formatted = generateCodeWithLineOrigins(ast, params.code, { indent: '    ' });
      // posMap：[格式化后偏移, 原文偏移, …]，两栏互相定位时把左栏的选区准确对回原文（2026-12-01）
      port.postMessage({ result: { code: formatted.code, lineOrigins: formatted.lineOrigins, posMap: formatted.positions, hl: chunkStates(formatted.code) } });
    } else if (method === 'restore-view') {
      // 同一份还原视图：不可变原文 + 本脚本的已验证替换 + 可证明的静态变换
      const view = await buildRestoredViewFromParams(params);
      port.postMessage({ result: { ...view, hl: chunkStates(view.code) } });
    } else if (method === 'sandbox-decode') {
      // T 行：在一次性的隔离 iframe 里运行切出的解码代码（planSandboxProgram / buildSandboxEval 生成，循环已插计数上限），
      // 返回每个表达式的值（字符串、数字，其余为 null）。与被调试的页面完全隔离。
      const t0 = performance.now();
      const raw = await evalInFreshFrame(String(params.code));
      const parsed = typeof raw === 'string' ? JSON.parse(raw) : null;
      // buildSandboxEval 返回数组；buildSandboxCheck 返回 { values, state, hashes, orderDependent }（2026-12-01；hashes 2026-12-02：旋转后数组的逐项哈希）
      const values = Array.isArray(parsed) ? parsed : parsed && Array.isArray(parsed.values) ? parsed.values : null;
      if (!values) throw new Error('沙箱没有返回结果数组');
      const extra = parsed && !Array.isArray(parsed) ? { state: typeof parsed.state === 'string' ? parsed.state : null, hashes: typeof parsed.hashes === 'string' ? parsed.hashes : null, orderDependent: Number(parsed.orderDependent) || 0 } : {};
      port.postMessage({ result: { values, ms: Math.round(performance.now() - t0), ...extra } });
    } else if (method === 'export-run') {
      // 2026-12-02 路线第 4 项：在一次性的隔离 iframe 里运行导出函数的核对程序（buildExportCheck 生成：没读到值的页面名字都遮成 undefined，循环有上限）
      const raw = await evalInFreshFrame(String(params.code), params.later ? 8000 : undefined, params.later === true);
      port.postMessage({ result: typeof raw === 'string' ? JSON.parse(raw) : null });
    } else if (method === 'apply-verified') {
      // Phase 4: 应用已验证的替换
      // params: { dryRunResult: DryRunResult, script: ValidationScript }
      const dryRunResult = params.dryRunResult as DryRunResult;
      const script = params.script as ValidationScript;
      const result = await applyVerifiedReplacements(dryRunResult, script);
      port.postMessage({ result });
    } else {
      throw new Error(`Unknown method: ${method}`);
    }
  } catch (err: any) {
    port.postMessage({ error: err.message });
  }
});

window.parent.postMessage({ type: 'sandbox-ready' }, '*');

// 2026-12-07 gdtv：格式化原始代码放在这个进程里的一个 Worker 上（format.worker.ts），面板经这里交过去的端口直接和它说话，
// 不排在这个页面主线程上的还原视图后面。
// 这个页面是不透明来源：按扩展地址开不了 Worker，模块 Worker 从 blob 地址开也不行（Chrome：Refused to cross-origin redirects of the top-level worker script），
// 所以读出 Worker 的代码（打包成一个文件，没有 import / export），从 blob 地址开普通 Worker；manifest 的沙箱 CSP 里有 worker-src blob:。
// 开不了就不交端口，面板照旧发 format 到这里
void fetch(formatWorkerUrl).then((r) => r.text()).then((code) => {
  const fw = new Worker(URL.createObjectURL(new Blob([code], { type: 'text/javascript' })), { name: 'ob-recover-format' });
  fw.addEventListener('error', (e) => { console.warn('[OB-Recover] 格式化 Worker 出错：', e.message); });
  const ch = new MessageChannel();
  fw.postMessage({ port: ch.port1 }, [ch.port1]);
  window.parent.postMessage({ type: 'sandbox-format-port' }, '*', [ch.port2]);
}).catch((err: any) => {
  console.warn('[OB-Recover] 格式化 Worker 开不了：', err && err.message ? err.message : err);
});
