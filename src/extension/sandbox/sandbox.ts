/**
 * Sandbox — 隔离执行 recover 引擎
 * MV3 sandbox 页面允许 eval/new Function
 */
import { recover, parseCode } from '../../core/pipeline.js';
import { generateCodeWithLineOrigins } from '../../core/generator.js';
import { applyVerifiedReplacements } from '../../core/verified-replacer.js';
import { buildRestoredView } from '../../core/restored-view.js';
import type { DryRunResult } from '../../core/replacement-dryrun.js';
import type { ValidationScript } from '../../core/capture-validation.js';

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
 */
function evalInFreshFrame(code: string, timeoutMs = 20000): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const frame = document.createElement('iframe');
    frame.style.display = 'none';
    const nonce = Math.random().toString(36).slice(2) + Date.now().toString(36);
    frame.srcdoc = '<!doctype html><meta charset="utf-8"><script>window.addEventListener("message",function(e){var d=e.data||{};var r;try{r={ok:true,value:(0,eval)(d.code)};}catch(err){r={ok:false,error:String(err&&err.message||err)};}e.source.postMessage({nonce:d.nonce,r:r},"*");});<\/script>';
    let timer = 0;
    const cleanup = (): void => { clearTimeout(timer); window.removeEventListener('message', onMsg); frame.remove(); };
    const onMsg = (e: MessageEvent): void => {
      if (e.source !== frame.contentWindow || !e.data || e.data.nonce !== nonce) return;
      cleanup();
      if (e.data.r && e.data.r.ok) resolve(e.data.r.value);
      else reject(new Error(e.data.r ? e.data.r.error : '沙箱没有返回结果'));
    };
    timer = window.setTimeout(() => { cleanup(); reject(new Error('沙箱执行超时（' + timeoutMs / 1000 + ' 秒）')); }, timeoutMs);
    window.addEventListener('message', onMsg);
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
      port.postMessage({ result: { code: formatted.code, lineOrigins: formatted.lineOrigins, posMap: formatted.positions } });
    } else if (method === 'restore-view') {
      // 同一份还原视图：不可变原文 + 本脚本的已验证替换 + 可证明的静态变换
      const view = await buildRestoredView(params.script as ValidationScript, (params.dryRunResult ?? null) as DryRunResult | null, { evalEvidence: Array.isArray(params.evalEvidence) ? params.evalEvidence : [], semanticPlan: Array.isArray(params.semanticPlan) ? params.semanticPlan : [], fixedValues: Array.isArray(params.fixedValues) ? params.fixedValues : [], fixedGlobals: Array.isArray(params.fixedGlobals) ? params.fixedGlobals : [], readableNames: params.readableNames === true, observedFields: Array.isArray(params.observedFields) ? params.observedFields : [], cryptoVectors: Array.isArray(params.cryptoVectors) ? params.cryptoVectors : [] });
      port.postMessage({ result: view });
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
      const raw = await evalInFreshFrame(String(params.code));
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
