/**
 * 断点快照、跨加载比较、观测到的字段：给变量命名用的证据
 */
import { paneFilledRow, paneLineCount } from '../code-reading.js';
import { lineStartOffsets } from '../../../core/generator.js';
import { observedConstantFields, type FieldObservation, type ObservedField } from '../../../core/observed-fields.js';
import type { LoadStability } from '../../../core/restored-view.js';
import type { GlobalValueKind } from '../../../core/page-globals.js';
import { planSemanticNames, type ResolvedPauseValue, type WireField, type NameEvidence, type StructuralItem } from '../../../core/semantic-names.js';
import type { LoadRec, Script } from './types.js';
import { codeRecovered, inspectedTabId, observedBox, skipDebuggerBox } from './dom.js';
import { randomId } from './text.js';
import { session } from './session.js';
import { getCacheKey } from './script-store.js';

// ── T 行：右栏里来自沙箱预解码的值用虚线标出（CSS Custom Highlight，不改 DOM） ──
/** 行映射里不晚于 offset 的最近一行（下标）；没有映射时为 -1 */
/** 第 3 项：每个脚本（按 URL）断点时为 eval 字符串里的调用查到的值 */
export const evalEvidenceByUrl = new Map<string, any[]>();
export const MAX_SNAPS = 30;
export const MAX_WIRE = 200;
export const pauseSnaps: { url: string; id: number; values: ResolvedPauseValue[] }[] = [];
export const wireRequests: { label: string; fields: WireField[] }[] = [];
export const nameEvidenceByUrl = new Map<string, Map<string, NameEvidence>>();
/** 按代码结构推测的名字（断点所在函数里的 { K: v } 与 X.K = v），按脚本 URL、声明位置记下 */
export const structuralByUrl = new Map<string, Map<number, StructuralItem>>();
/**
 * 2026-11-30 真实站点实测（x-20261130-02）：这个脚本每次重算 4–7 秒；请求接连到达时，每条新证据都发起一次重算，
 * 新一轮会作废还没提交的上一轮，忙的页面上右栏迟迟不变（用户：「_0x1c0044 之前还原成 requestBody，怎么又没了」）。
 * 改为同一脚本同时只跑一轮：跑的过程中又有新证据，只记下「还要再算」，这一轮照常提交（右栏先更新），结束后再带上全部新证据算一轮。
 */
export const semanticBusy = new Set<Script>();
export const semanticAgain = new Set<Script>();
/**
 * 已读到值的定值（交给还原视图把读取处换成值；被截断的不换）。2026-12-01 起不只加密相关的：还原视图证明整个页面期间不变的变量
 * （script._fixedBindings，只赋值一次、在只执行一次的 IIFE 里）都算，例如 qccqcc 的 _0x2e25c3 = false、_0x33c494 = 2，
 * 换成值后 if (!false && 2 != 0) 折成 if (true)
 */
type FixedBinding = { declStart: number; source: 'code' | 'page'; input?: string };
function fixedBindingsOf(script: Script): FixedBinding[] {
  // 旧缓存里可能还是数字列表（只有声明位置）：按来源未知处理，当作来自页面
  return (((script as any)._fixedBindings ?? []) as (FixedBinding | number)[]).map((x) => (typeof x === 'number' ? { declStart: x, source: 'page' as const } : x));
}
export function fixedDeclsOf(script: Script): Set<number> {
  const out = new Set<number>();
  for (const c of ((script as any)._cryptoConstants ?? []) as { declStart: number }[]) out.add(c.declStart);
  for (const d of fixedBindingsOf(script)) out.add(d.declStart);
  return out;
}
/** 来自页面（运行时输入）的定值：要跨页面加载比较 */
export function pageFixedDeclsOf(script: Script): Set<number> {
  const out = new Set<number>();
  const src = new Map(fixedBindingsOf(script).map((b) => [b.declStart, b.source]));
  for (const d of fixedDeclsOf(script)) if (src.get(d) !== 'code') out.add(d);
  return out;
}
/**
 * 2026-12-04 用户（mashangpa 第 8 题）：「Gas 的值是 "headers"，为什么没有解出来？」页面全局变量（脚本里只有读取、没有声明，page-globals.ts）：
 * 断点时读到的值按脚本 URL、名字记下（整个页面期间保留）。同一次加载里两次读到不同的值记为 changed（撤回）；跨加载按「URL|源码长度|g:名字」比较
 */
export const globalValuesByUrl = new Map<string, Map<string, { value: string; kind: GlobalValueKind; truncated: boolean; changed: boolean; from?: 'script' }>>();
export function globalLoadKey(script: Script, name: string): string { return script.url + '|' + script.source.length + '|g:' + name; }
export function fixedGlobalsFor(script: Script): { name: string; value: string; kind: GlobalValueKind; truncated: boolean; changed: boolean; loads: LoadStability; from?: 'script' }[] {
  const m = globalValuesByUrl.get(script.url);
  if (!m || !m.size) return [];
  return [...m].map(([name, g]) => ({ name, value: g.value, kind: g.kind, truncated: g.truncated, changed: g.changed, loads: loadStatus(globalLoadKey(script, name)), ...(g.from ? { from: g.from } : {}) }));
}

// ── 跨页面加载比较定值（2026-12-01 用户：「TimeStamp 要还原算法，不能变成定值；key、iv 这种固定的可以」）──
// qccqcc 实测（scripts/p47-qcc-field-stability.ts）：key、IV、TimesTamp 都来自页面给的 qccppm，同一次加载里都不变，只看一次分不出哪些能写死。
// 来自页面的定值（value-source.ts 判断来源）：每次断点读到，按「脚本 URL|源码长度|声明位置」记下值的加盐哈希（不存值）和读到它的页面加载编号；
// 至少两次不同的加载读到同一个哈希 → stable，右栏才写成字面量；读到过不同的 → differs，不再换、声明后写明。
// 按网站存在 chrome.storage.local，「清理这个网站的缓存」一并清掉
let valueSalt: string | null = null;
export async function loadStoreKey(): Promise<string> { return 'ob_recover_loads_' + (await getCacheKey()).replace('ob_recover_scripts_', ''); }
export async function ensureLoadStore(): Promise<Record<string, LoadRec>> {
  const key = await loadStoreKey();
  if (session.loadStore && session.loadStore.key === key) return session.loadStore.recs;
  const got = await chrome.storage.local.get([key, 'ob_recover_value_salt']);
  valueSalt = typeof got.ob_recover_value_salt === 'string' ? got.ob_recover_value_salt : null;
  if (!valueSalt) { valueSalt = randomId() + randomId() + randomId() + randomId(); await chrome.storage.local.set({ ob_recover_value_salt: valueSalt }); }
  session.loadStore = { key, recs: (got[key] && typeof got[key] === 'object') ? got[key] as Record<string, LoadRec> : {} };
  return session.loadStore.recs;
}
export async function hashValue(v: string): Promise<string> {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(valueSalt + '\u0000' + v));
  return Array.from(new Uint8Array(d)).slice(0, 16).map((x) => x.toString(16).padStart(2, '0')).join('');
}
export function loadKeyOf(script: Script, declStart: number): string { return script.url + '|' + script.source.length + '|' + declStart; }
export function loadStatus(key: string): LoadStability {
  const r = session.loadStore?.recs[key];
  if (!r) return 'unconfirmed';
  if (r.differs) return 'differs';
  return r.loads.length >= 2 ? 'stable' : 'unconfirmed';
}
export function semanticPlanFor(url: string) {
  const m = nameEvidenceByUrl.get(url);
  const st = structuralByUrl.get(url);
  if ((!m || m.size === 0) && (!st || st.size === 0)) return [];
  return planSemanticNames(m ? [...m.values()] : [], st ? [...st.values()] : []);
}
/** 断点处的变量值（manual-panel 已对到原文声明）：留作对照，并与已经发出的请求比一遍；返回新增的证据条数 */
/**
 * 对象字段的累计观测（observed-fields.ts）：按脚本 URL，跨多次暂停；页面刷新或清理缓存时清空。
 * 同一个字段在至少 2 次不同的暂停里读到同一个值（且从没读到别的值）时，右栏把读取换成常量（2026-11-30 用户：baseURL 这种定值自己定义一下）
 */
export const fieldObsByUrl = new Map<string, Map<string, FieldObservation>>();
export const observedKeyByUrl = new Map<string, string>();
export function observedFieldsFor(url: string): ObservedField[] {
  if (!observedFieldsOn()) return [];
  const acc = fieldObsByUrl.get(url);
  return acc ? observedConstantFields(acc) : [];
}
/** 用户关掉过反调试提示：这个面板里不再自动弹出 */
export let antidebugBannerClosed = false;
export function wireAntidebugClose(): void {
  document.getElementById('antidebug-banner-close')?.addEventListener('click', () => { const b = document.getElementById('antidebug-banner'); if (b) b.hidden = true; antidebugBannerClosed = true; });
}
/** 2026-12-01 设置「自动跳过页面里的 debugger 语句」（无限 debugger；默认打开）：连接时、切换时告诉后台 */
export const SKIP_DEBUGGER_KEY = 'ob_recover_skip_debugger';
export function sendSkipDebuggerSetting(): void {
  if (!session.rtPort) return;
  try { session.rtPort.postMessage({ type: 'debugger-set-skip-statements', tabId: inspectedTabId, enabled: skipDebuggerBox ? skipDebuggerBox.checked : true }); } catch { /* 端口已断开 */ }
}
/** 设置「断点读到的字段值直接替换」（2026-11-30，默认打开）；切换后重算当前脚本的还原视图 */
export const OBSERVED_KEY = 'ob_recover_observed_fields';
export function observedFieldsOn(): boolean { return observedBox ? observedBox.checked : true; }
const SANDBOX_HL = 'ob-sandbox';
export function markSandboxValues(script: Script): void {
  const reg = (globalThis as any).CSS?.highlights;
  const HighlightCtor = (globalThis as any).Highlight;
  if (!reg || !HighlightCtor) return;
  const s: any = script;
  const caps = (session.manualPanel?.getCaptures() ?? []).filter((c) => c.manualSource === 'sandbox' && c.captureStatus === 'success' && c.scriptUrl === script.url);
  // 按行号取行。2026-12-05 大文件渐进渲染：还没填上的行先跳过，全部填完后（highlightLater 结束时）再标一次
  const nLines = paneLineCount(codeRecovered);
  if (caps.length === 0 || nLines === 0 || !codeRecovered.querySelector('tr.code-row') || !Array.isArray(s._recoveredOrigins)) { reg.delete(SANDBOX_HL); return; }
  // 原文偏移 → 右栏行：按偏移排好序后二分（与 lineForOffset 同一规则：不超过该偏移的最大原文偏移、同偏移取最前面的行）
  const origins: number[] = s._recoveredOrigins;
  const idx: Array<[number, number]> = [];
  origins.forEach((o, i) => { if (o >= 0) idx.push([o, i]); });
  idx.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const firstOf: Array<[number, number]> = [];
  for (const pair of idx) if (!firstOf.length || firstOf[firstOf.length - 1][0] !== pair[0]) firstOf.push(pair);
  const lineAt = (off: number): number => {
    let lo = 0, hi = firstOf.length - 1, best = -1;
    while (lo <= hi) { const mid = (lo + hi) >> 1; if (firstOf[mid][0] <= off) { best = firstOf[mid][1]; lo = mid + 1; } else hi = mid - 1; }
    return best;
  };
  const starts = lineStartOffsets(script.source);
  // 2026-11-30 nhsa 实测：6 万处沙箱值各一个活动 Range 注册在 CSS 高亮里，文档里任何节点变动浏览器都要逐个调整这些 Range：
  // 后台上色每换 200 行要 0.37 秒，分析完成后点一下页签也要 0.36 秒。改用 StaticRange（不随 DOM 变动调整），DOM 变了就重新标一次
  const ranges: AbstractRange[] = [];
  const findIn = (td: HTMLTableCellElement, needle: string): AbstractRange[] => {
    const nodes: Text[] = [];
    const w = document.createTreeWalker(td, NodeFilter.SHOW_TEXT);
    for (let n = w.nextNode() as Text | null; n; n = w.nextNode() as Text | null) nodes.push(n);
    const text = nodes.map((n) => n.data).join('');
    const out: AbstractRange[] = [];
    for (let at = text.indexOf(needle); at >= 0; at = text.indexOf(needle, at + needle.length)) {
      let acc = 0;
      let sn: Text | null = null, so = 0, en: Text | null = null, eo = 0;
      for (const n of nodes) {
        const len = n.data.length;
        if (!sn && at < acc + len) { sn = n; so = at - acc; }
        if (sn && at + needle.length <= acc + len) { en = n; eo = at + needle.length - acc; break; }
        acc += len;
      }
      if (sn && en) out.push(new StaticRange({ startContainer: sn, startOffset: so, endContainer: en, endOffset: eo }));
    }
    return out;
  };
  for (const c of caps) {
    const off = (starts[c.callLocation.lineNumber] ?? -1) + c.callLocation.columnNumber;
    if (off < 0) continue;
    const line = lineAt(off);
    if (line < 0) continue;
    const v = c.returnValue;
    if (!v) continue;
    const lit = v.type === 'string' ? JSON.stringify(v.value) : String(v.value);
    for (let l = line; l < Math.min(nLines, line + 3); l++) {
      const row = paneFilledRow(codeRecovered, l);
      if (!row || !row.cells[1]) break;
      const found = findIn(row.cells[1] as HTMLTableCellElement, lit);
      if (found.length) { for (const f of found) ranges.push(f); break; }
    }
  }
  if (ranges.length) { const h = new HighlightCtor(); for (const r of ranges) h.add(r); reg.set(SANDBOX_HL, h); }
  else reg.delete(SANDBOX_HL);
}
export function lineForOffset(origins: number[] | undefined, offset: number): number {
  if (!origins) return -1;
  let best = -1;
  let bestOff = -1;
  for (let i = 0; i < origins.length; i++) {
    const o = origins[i];
    if (o >= 0 && o <= offset && o > bestOff) { best = i; bestOff = o; }
  }
  return best;
}
