/**
 * 行号上的断点：位置换算、下断点、标记
 */
import { refreshGutterMarks, paneRow } from '../code-reading.js';
import { lineStartOffsets } from '../../../core/generator.js';
import type { DiscoveredScript } from '../../debugger/types.js';
import type { Script } from './types.js';
import { codeOriginal, codeRecovered, inspectedTabId } from './dom.js';
import { shortUrl } from './text.js';
import { rtLog, setStatus } from './log.js';
import { session } from './session.js';
import { cdpHashOf, discoveredScripts } from './script-store.js';
import { retiredScriptIds } from './decoder-list.js';
import { lineForOffset } from './semantic-store.js';

// ── 2026-12-04 用户：「右键行号可以选择放开断点和下断点」 ──
// 断点下在插件自己的调试会话里：命中时和在「源代码」里下的断点一样暂停，手动断点流程自动分析这一处。
// 有地址的脚本按地址下（刷新页面后 V8 在新脚本里重新放上），没有地址的按内容哈希；位置用原文的行列（内联脚本加上它在文档里的起点）。
// 两栏都能下：左栏（原文或格式化后）、右栏（还原后）按这一行对应的原文位置。行号上的蓝色标签标出插件下的断点
interface UserBreakpoint { id: string; url: string; scriptHash: string; scriptId: string; lineNumber: number; columnNumber: number }
export const userBreakpoints: UserBreakpoint[] = [];
let bpReqSeq = 0;
export const bpPending = new Map<number, (r: { ok: boolean; data?: any; error?: string }) => void>();
export function bpRequest(cmd: Record<string, unknown>): Promise<{ ok: boolean; data?: any; error?: string }> {
  return new Promise((resolve) => {
    const port = session.rtPort;
    if (!port) { resolve({ ok: false, error: '和后台的连接断了，稍后再试' }); return; }
    const requestId = ++bpReqSeq;
    const timer = setTimeout(() => { bpPending.delete(requestId); resolve({ ok: false, error: '后台没有回应' }); }, 8000);
    bpPending.set(requestId, (r) => { clearTimeout(timer); bpPending.delete(requestId); resolve(r); });
    try { port.postMessage({ ...cmd, tabId: inspectedTabId, requestId }); } catch { clearTimeout(timer); bpPending.delete(requestId); resolve({ ok: false, error: '和后台的连接断了，稍后再试' }); }
  });
}
/** 右键点在行号上：返回这一栏的行（0 起）；不在行号上返回 -1。横向滚开时行号是贴在左边的覆盖层（不接收鼠标），按横坐标判断 */
export function gutterLineAt(pre: HTMLPreElement, e: MouseEvent): number {
  const target = e.target as Element | null;
  const row = target?.closest?.('tr.code-row') as HTMLElement | null;
  if (!row || !pre.contains(row)) return -1;
  if (!target?.closest?.('td.line-num')) {
    const cell = row.querySelector('td.line-num') as HTMLElement | null;
    const gw = cell ? cell.getBoundingClientRect().width : 0;
    if (!gw || e.clientX - pre.getBoundingClientRect().left > gw) return -1;
  }
  const ln = Number(row.dataset.ln);
  return Number.isInteger(ln) && ln >= 0 ? ln : -1;
}
/** 这一栏每一行对应的原文偏移（与断点行标记同一套映射） */
function paneOrigins(pre: HTMLPreElement, sc: Script): number[] | undefined {
  const s: any = sc;
  if (pre === codeOriginal) return s._formatted ? s._formattedOrigins : lineStartOffsets(sc.source);
  return typeof sc.recovered === 'string' ? s._recoveredOrigins : undefined;
}
/** 这一栏第 ln 行对应的原文偏移；插件加的注释行等没有位置的，取后面最近的有位置的行 */
export function paneLineOffset(pre: HTMLPreElement, sc: Script, ln: number): number {
  const origins = paneOrigins(pre, sc);
  if (!origins) return -1;
  for (let i = ln; i < Math.min(origins.length, ln + 8); i++) if (origins[i] >= 0) return origins[i];
  return -1;
}
export function runtimeOf(sc: Script): DiscoveredScript | undefined {
  return [...discoveredScripts.values()].find((d) => !retiredScriptIds.has(d.scriptId) && d.url === sc.url && d.source === sc.source);
}
/** 断点在这个脚本原文里的偏移；不属于这个脚本返回 -1 */
function bpOffset(sc: Script, b: UserBreakpoint, d: DiscoveredScript | undefined, starts: number[]): number {
  if (b.url ? b.url !== sc.url : b.scriptHash ? !d || cdpHashOf.get(d.scriptId) !== b.scriptHash : !d || d.scriptId !== b.scriptId) return -1;
  const sl = d?.startLine ?? sc.startLine ?? 0;
  const scol = d?.startColumn ?? sc.startColumn ?? 0;
  const rl = b.lineNumber - sl;
  if (rl < 0 || rl >= starts.length) return -1;
  const rc = rl === 0 ? b.columnNumber - scol : b.columnNumber;
  return rc < 0 ? -1 : Math.min(sc.source.length, starts[rl] + rc);
}
export function bpsOnPaneLine(pre: HTMLPreElement, sc: Script, ln: number): UserBreakpoint[] {
  const origins = paneOrigins(pre, sc);
  if (!origins || !userBreakpoints.length) return [];
  const d = runtimeOf(sc);
  const starts = lineStartOffsets(sc.source);
  return userBreakpoints.filter((b) => { const off = bpOffset(sc, b, d, starts); return off >= 0 && lineForOffset(origins, off) === ln; });
}
/** 两栏行号上标出插件下的断点（代码栏重新渲染后由 applyPauseMark 调用） */
export function markBreakpointRows(script: Script | null): void {
  for (const pre of [codeOriginal, codeRecovered]) pre.querySelectorAll('tr.code-row.bp-line').forEach((r) => r.classList.remove('bp-line'));
  if (script && script === session.activeScript && userBreakpoints.length) {
    const d = runtimeOf(script);
    const starts = lineStartOffsets(script.source);
    const offs = userBreakpoints.map((b) => bpOffset(script, b, d, starts)).filter((o) => o >= 0);
    for (const pre of [codeOriginal, codeRecovered]) {
      const origins = paneOrigins(pre, script);
      if (!origins) continue;
      for (const off of offs) {
        const ln = lineForOffset(origins, off);
        if (ln >= 0) paneRow(pre, ln)?.classList.add('bp-line');
      }
    }
  }
  refreshGutterMarks(codeOriginal);
  refreshGutterMarks(codeRecovered);
}
/** 原文偏移 → CDP 的行列（内联脚本加上它在文档里的起点） */
export function cdpPosOf(sc: Script, off: number, d: DiscoveredScript | undefined): { lineNumber: number; columnNumber: number } | null {
  const starts = lineStartOffsets(sc.source);
  const line = lineForOffset(starts, off);
  if (line < 0) return null;
  const col = off - starts[line];
  return { lineNumber: line + (d?.startLine ?? sc.startLine ?? 0), columnNumber: line === 0 ? col + (d?.startColumn ?? sc.startColumn ?? 0) : col };
}
/** 「源代码」面板下的断点插件放不开：在那里打开这一行 */
export function openLineInSources(pre: HTMLPreElement | null, ln: number): void {
  const sc = session.activeScript;
  if (!pre || !sc || ln < 0 || !sc.url) return;
  const off = paneLineOffset(pre, sc, ln);
  const pos = off >= 0 ? cdpPosOf(sc, off, runtimeOf(sc)) : null;
  if (!pos) return;
  chrome.devtools.panels.openResource(sc.url, pos.lineNumber, pos.columnNumber, () => setStatus('已在「源代码」面板打开 ' + shortUrl(sc.url) + ' 第 ' + (pos.lineNumber + 1) + ' 行：点行号上的蓝色标记放开断点（Ctrl+F8 停用全部断点）。那里下的断点属于 DevTools 自己，插件放不开'));
}
export async function setBreakpointAtLine(pre: HTMLPreElement | null, ln: number): Promise<void> {
  const sc = session.activeScript;
  if (!pre || !sc || ln < 0) return;
  const off = paneLineOffset(pre, sc, ln);
  if (off < 0) { setStatus('这一行没有对应的原文位置（例如插件加的注释），换一行下断点'); return; }
  if (session.rtStatus !== 'connected') { setStatus('未连接：先点「连接」再下断点'); return; }
  const d = runtimeOf(sc);
  const pos = cdpPosOf(sc, off, d);
  if (!pos) return;
  const { lineNumber, columnNumber } = pos;
  const byUrl = !!sc.url && /^(https?|file):/i.test(sc.url);
  if (!byUrl && !d) { setStatus('这个脚本不在当前页面里（刷新前的旧文件或历史记录），下不了断点'); return; }
  // 2026-12-15：没有地址的按 CDP 的哈希下（脚本 d.hash 是后台自己算的，不是 CDP 的哈希：原来按它下的断点放不上、停不住）；没有就按脚本编号
  const ch = !byUrl && d ? cdpHashOf.get(d.scriptId) : undefined;
  const target = byUrl ? { url: sc.url } : ch ? { scriptHash: ch } : { scriptId: d!.scriptId };
  const r = await bpRequest({ type: 'debugger-set-breakpoint', ...target, lineNumber, columnNumber });
  const where = (sc.url ? shortUrl(sc.url) : '动态脚本') + ' 第 ' + (ln + 1) + ' 行';
  if (!r.ok || !r.data?.breakpointId) {
    const why = String(r.error ?? '没有返回断点编号');
    setStatus(/already exists/i.test(why) ? '这一处已经有插件下的断点了' : '下断点失败：' + why);
    if (!/already exists/i.test(why)) rtLog('warn', '下断点失败（' + where + '）：' + why);
    return;
  }
  // V8 实际放下的位置（同一行或后面最近的可暂停处）；按地址下时可能落在同地址的别的脚本里，那时用要求的位置标
  const loc = r.data.location && (!d || r.data.location.scriptId === d.scriptId) ? r.data.location : null;
  userBreakpoints.push({ id: String(r.data.breakpointId), url: byUrl ? sc.url : '', scriptHash: ch ?? '', scriptId: d?.scriptId ?? '', lineNumber: loc ? loc.lineNumber : lineNumber, columnNumber: loc ? loc.columnNumber : columnNumber });
  markBreakpointRows(session.activeScript);
  setStatus('已下断点：' + where + '。页面运行到这里会暂停，插件自动分析这一处（这个断点在「源代码」的断点列表里看不到，右键行号放开）');
  rtLog('info', '已下断点：' + where + (byUrl ? '（按地址，刷新页面后仍有效）' : ch ? '（按脚本内容）' : '（按脚本编号）'));
}
