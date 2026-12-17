/**
 * Phase 4.7 面板性能修复 — Decoder Discovery Worker
 *
 * 只做一件事：在 Worker 线程里调用**同一个** discoverDecoders。
 * 不重写识别规则、不裁剪源码、不改变返回结构：本文件不含任何分析逻辑。
 *
 * 输入：{ id, source, scriptId, scriptUrl }
 * 输出：{ id, ok: true, result: DiscoveryResult }
 *       { id, ok: false, error: string }          // Worker 内部异常（非分析失败）
 *
 * 注意：discoverDecoders 自己用 analyzed:false + error 表达「分析失败」，
 * 那是合法结果，按 ok:true 原样回传，不做任何包装或降级。
 *
 * 2026-12-05 qcc（刷新页面时面板主线程收分析结果一次卡 0.3～0.8 秒）：回传的是 discoveryForPanel 的结果——
 * 候选不变，每个候选的调用位置只带前 5 处（原来的个数在 callSitesTotal），函数表只带个数。
 *
 * 2026-12-04（用户：「刚分析完的话滚动代码、调整宽度等会卡」）：带 op 的请求是「不下断点解码」之前的静态规划，
 * 原来在面板主线程上算（3.4 MB 的脚本连续占 5 秒）。同样只是调用同一个函数、原样回传结果（普通数据）：
 *   { id, op: 'sandbox-plan', source, rootName, at? }  → planSandboxProgram 的返回值
 *   { id, op: 'call-sites', script, ownerStart }        → { entry, sites }（computeCapturePlan + collectDecoderCallSites）
 * 这两种请求由 manual-panel 自己开的一个 Worker 实例处理，不占分析任务的队列。没有 op 的请求与原来完全一样。
 *
 * 2026-12-05（用户：点加密字段后「正在生成…的还原视图」能不能快一点）：
 *   { id, op: 'restore-view', params }  → buildRestoredViewFromParams(params)，与沙箱页的 restore-view 是同一个入口
 * 面板一次要好几个脚本的还原视图时开几个实例同时算（panel.ts 的 restoreViewInPool）。
 *
 * 2026-12-05（用户：「读取返回内容的时候是点不了另一个请求的，而且滚动也卡」）：
 *   { id, op: 'local-analysis', params }  → runLocalJob(params)：返回内容本地解密、加密字段核对里重的纯计算
 * （解析脚本找加密 / 解密的调用、在本地试密钥、重算摘要），由 panel.ts 自己开的一个实例处理（localJob）。
 *
 * 2026-12-06 nhsa（点加密字段时自动不下断点解码调用栈上的脚本）：
 *   { id, op: 'global-names', source }  → { names: freeGlobalReads(...) }：脚本里只读不声明的全局名字（页面全局变量）。
 * 原来在面板主线程上解析整个脚本（3.4 MB 要几秒），解析结果还一直留在面板里（几百 MB）；只要名字，在这里算完只交回名字
 *   { id, op: 'manual-plan', script, entry, name, call }  → planManualCapture 的返回值（不下断点解码时页面里求值的那几个调用）
 *   { id, op: 'manual-plans', script, items: [{ entry, name, call }] }  → 其中规划成功的那些（按原顺序），不下断点解码时沙箱补出的全部调用
 *   { id, op: 'validate-dry', captures, scripts }  → { report, dry, dryKeys }：validateCaptures + dryRunReplacements（应用解码值、生成还原视图之前）；
 *     dryKeys：各脚本候选的摘要（还原视图的缓存键用，core/view-key.ts）
 * 后两种原来也在面板主线程上解析、遍历整个脚本（nhsa 的 app.js：规划 2.7 秒、验证与预检 3 秒，各是一整段不响应）
 */
import { discoverDecoders, discoveryForPanel, type DiscoveryResult } from '../../core/decoder-discovery.js';
import { planSandboxProgram } from '../../core/sandbox-decode.js';
import { computeCapturePlan, type CdpPosition } from '../../core/capture-plan.js';
import { collectDecoderCallSites, planManualCapture } from '../../core/manual-capture-convert.js';
import { getScriptAst, validateCaptures, type ValidationScript } from '../../core/capture-validation.js';
import { dryRunReplacements } from '../../core/replacement-dryrun.js';
import { dryKeysByScript } from '../../core/view-key.js';
import { buildRestoredViewFromParams } from '../../core/restored-view.js';
import { chunkStates } from '../devtools/highlight.js';
import { runLocalJob, type LocalJob } from '../../core/local-analysis.js';
import { parseCode } from '../../core/parser.js';
import { freeGlobalReads } from '../../core/page-globals.js';

interface AnalysisRequest {
  id: number;
  source: string;
  scriptId?: string;
  scriptUrl?: string;
  op?: 'sandbox-plan' | 'call-sites' | 'restore-view' | 'local-analysis' | 'global-names' | 'manual-plan' | 'manual-plans' | 'validate-dry';
  params?: unknown;
  rootName?: string;
  at?: number;
  script?: ValidationScript;
  ownerStart?: number;
}

interface AnalysisResponse {
  id: number;
  ok: boolean;
  result?: unknown;
  error?: string;
}

self.onmessage = (ev: MessageEvent<AnalysisRequest>) => {
  const req = ev.data;
  const id = req?.id;
  if (typeof id !== 'number') return;

  try {
    if (req.op === 'sandbox-plan') {
      (self as any).postMessage({ id, ok: true, result: planSandboxProgram(req.source, String(req.rootName), req.at) } as AnalysisResponse);
      return;
    }
    if (req.op === 'local-analysis') {
      (self as any).postMessage({ id, ok: true, result: runLocalJob(req.params as LocalJob) } as AnalysisResponse);
      return;
    }
    if (req.op === 'restore-view') {
      buildRestoredViewFromParams(req.params).then(
        (view) => { (self as any).postMessage({ id, ok: true, result: { ...view, hl: chunkStates(view.code) } } as AnalysisResponse); },
        (err: any) => { (self as any).postMessage({ id, ok: false, error: err && err.message ? err.message : String(err) } as AnalysisResponse); },
      );
      return;
    }
    if (req.op === 'manual-plan') {
      const r = req as any;
      (self as any).postMessage({ id, ok: true, result: planManualCapture(r.script, r.entry, String(r.name), r.call) } as AnalysisResponse);
      return;
    }
    if (req.op === 'manual-plans') {
      const r = req as any;
      const ok: unknown[] = [];
      for (const it of r.items as { entry: CdpPosition; name: string; call: CdpPosition }[]) {
        const pl = planManualCapture(r.script, it.entry, String(it.name), it.call);
        if (pl.ok) ok.push(pl);
      }
      (self as any).postMessage({ id, ok: true, result: ok } as AnalysisResponse);
      return;
    }
    if (req.op === 'validate-dry') {
      const r = req as any;
      const report = validateCaptures(r.captures, r.scripts);
      dryRunReplacements(report, r.scripts).then(
        async (dry) => {
          const dryKeys = await dryKeysByScript(dry).catch(() => undefined);
          (self as any).postMessage({ id, ok: true, result: { report, dry, dryKeys } } as AnalysisResponse);
        },
        (err: any) => { (self as any).postMessage({ id, ok: false, error: err && err.message ? err.message : String(err) } as AnalysisResponse); },
      );
      return;
    }
    if (req.op === 'global-names') {
      // 与 manual-panel 的 readPageGlobals 相同：解析不了就没有名字
      let names: string[] = [];
      try { names = freeGlobalReads(parseCode(req.source) as any); } catch { names = []; }
      (self as any).postMessage({ id, ok: true, result: { names } } as AnalysisResponse);
      return;
    }
    if (req.op === 'call-sites') {
      // 与 manual-panel 的 sitesOf 相同：入口算不出来（不支持、出错）就没有调用点
      const script = req.script as ValidationScript;
      let entry: CdpPosition | undefined;
      try {
        // 与下面找调用点用同一份解析结果，少解析一遍
        const plan = computeCapturePlan(script.source, Number(req.ownerStart), getScriptAst(script).ast ?? undefined);
        if (plan.supported && plan.entry) entry = plan.entry;
      } catch {
        entry = undefined;
      }
      (self as any).postMessage({ id, ok: true, result: { entry, sites: entry ? collectDecoderCallSites(script, entry) : [] } } as AnalysisResponse);
      return;
    }
    // 与面板此前完全相同的调用：同一函数、同一参数顺序、同一源码；交回去的只是面板用得到的部分（见 discoveryForPanel）
    const result: DiscoveryResult = discoveryForPanel(discoverDecoders(req.source, req.scriptId, req.scriptUrl));
    const msg: AnalysisResponse = { id, ok: true, result };
    (self as any).postMessage(msg);
  } catch (err: any) {
    const msg: AnalysisResponse = { id, ok: false, error: err && err.message ? err.message : String(err) };
    (self as any).postMessage(msg);
  }
};
