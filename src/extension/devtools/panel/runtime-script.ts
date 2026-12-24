/**
 * 选中的脚本对应运行时的哪一份，要不要停下才能解码
 */
import { type CandidateDecoder } from '../../../core/decoder-discovery.js';
import type { DiscoveredScript } from '../../debugger/types.js';
import type { Script } from './types.js';
import { minConfSel } from './dom.js';
import { shortUrl } from './text.js';
import { rtLog } from './log.js';
import { session } from './session.js';
import { discoveredScripts, latestAnalysisTask } from './script-store.js';
import { allCaptures, retiredScriptIds } from './decoder-list.js';

/** 解码函数门槛（设置 → 手动断点；原来在 Capture 页）：默认只用高可信度，下一次断点起生效 */
const MIN_CONF_KEY = 'ob_recover_min_confidence';
export let minConfidence: 'high' | 'medium' = localStorage.getItem(MIN_CONF_KEY) === 'medium' ? 'medium' : 'high';
export function wireConfidenceSelect(): void {
  minConfSel?.addEventListener('change', () => {
    minConfidence = minConfSel!.value === 'medium' ? 'medium' : 'high';
    localStorage.setItem(MIN_CONF_KEY, minConfidence);
    rtLog('info', '解码函数门槛：' + (minConfidence === 'medium' ? '高和中等可信度' : '只用高可信度') + '（下一次断点起生效）');
  });
}
type RuntimeResolution =
  | { kind: 'ok'; runtime: DiscoveredScript }
  | { kind: 'none-selected' | 'missing' | 'ambiguous' | 'not-analyzed' | 'analysis-failed'; message: string };
/**
 * 面板左侧脚本只有 URL 和源码：在当前文档内仍然有效的运行时脚本里按「URL + 源码完全相等」唯一匹配。
 * 过期（已退役）、缺失、重名且源码相同都给出具体状态，不猜。验收脚本经 __obRecoverPanel.resolveSelected 读它
 */
export function resolveSelectedRuntimeScript(script: Script | null): RuntimeResolution {
  if (!script) return { kind: 'none-selected', message: '请先在「文件」列表里选一个脚本。' };
  const live = Array.from(discoveredScripts.values()).filter((d) => !retiredScriptIds.has(d.scriptId) && d.url === script.url);
  const same = live.filter((d) => d.source === script.source);
  if (same.length === 0) {
    const retired = Array.from(discoveredScripts.values()).some((d) => retiredScriptIds.has(d.scriptId) && d.url === script.url && d.source === script.source);
    return {
      kind: 'missing',
      message: retired
        ? `所选脚本 ${shortUrl(script.url)} 属于刷新前的旧文档，已过期。请等待新文档中的脚本被调试器发现后重新选择。`
        : live.length > 0
          ? `当前文档中 ${shortUrl(script.url)} 的运行时源码与所选内容不一致（同 URL 不同源码）。`
          : `调试器尚未在当前文档中看到 ${shortUrl(script.url)}。请确认已点「连接」（状态显示「已连接」），必要时刷新页面。`,
    };
  }
  if (same.length > 1) {
    return { kind: 'ambiguous', message: `当前文档中有 ${same.length} 个 URL 与源码都相同的脚本（${same.map((d) => d.scriptId).join('、')}），无法唯一确定。` };
  }
  const runtime = same[0];
  if (runtime.analysisError) return { kind: 'analysis-failed', message: `所选脚本 ${runtime.scriptId} 静态分析失败：${runtime.analysisError}。可点击刷新重新分析。` };
  if (!runtime.analyzed) {
    const t = latestAnalysisTask.get(runtime.scriptId);
    return { kind: 'not-analyzed', message: `所选脚本 ${runtime.scriptId} 尚未完成静态分析（${t ? t.status : '未提交'}）。` };
  }
  return { kind: 'ok', runtime };
}
/**
 * 2026-12-02 不下断点也能解码：调试器已连接、选中的脚本唯一对上当前文档里的运行时脚本时，让手动断点面板试一次
 * （解码函数在脚本顶层才行；页面正暂停、分析没完成、做过的脚本，面板那边直接跳过）
 */
export function tryDecodeWithoutPause(): void {
  try {
    if (session.rtStatus !== 'connected') return;
    const r = resolveSelectedRuntimeScript(session.activeScript);
    if (r.kind === 'ok') void session.manualPanel?.decodeWithoutPause(r.runtime.scriptId);
  } catch { /* 面板还在初始化 */ }
}
/**
 * 2026-12-06 nhsa（app.js 3.4 MB，字符串表混淆）：signData、appCode、x-tif-signature 这些名字在原文里是 a4_0x3a5d(0x1708) 这样的解码调用，
 * 原文里只在字符串数组里有一个 'signData'，找不到写它的代码；以前要用户在左侧选中它（不下断点解码）或下断点，字段溯源才找得到写入位置。
 * 能不能不下断点解码这个脚本：调试器连着、还没有解码值、对得上当前文档里的脚本、静态分析认出了解码函数（门槛与设置里的相同）。
 * 能：返回当前文档里的脚本编号
 */
export function decodableWithoutPause(sc: Script): { runtimeId: string } | { analyzing: DiscoveredScript } | null {
  if (!session.manualPanel || session.rtStatus !== 'connected' || allCaptures().some((c) => c.scriptUrl === sc.url)) return null;
  const r = resolveSelectedRuntimeScript(sc);
  // 2026-12-06 Fable 复核：页面刚加载完就点字段时，3.4 MB 的 app.js 静态分析还没做完，原来这里直接跳过（写入位置：没找到），
  // 几分钟后再点才解码。还没分析完的交回去，由调用方等它分析完再看（analyzing）
  if (r.kind === 'not-analyzed') {
    const d = Array.from(discoveredScripts.values()).find((x) => !retiredScriptIds.has(x.scriptId) && x.url === sc.url && x.source === sc.source);
    return d ? { analyzing: d } : null;
  }
  if (r.kind !== 'ok') return null;
  const cands = r.runtime.discoveryResult?.candidates ?? [];
  return cands.some((c: CandidateDecoder) => !!c.name && (c.confidence === 'high' || (minConfidence === 'medium' && c.confidence === 'medium'))) ? { runtimeId: r.runtime.scriptId } : null;
}
