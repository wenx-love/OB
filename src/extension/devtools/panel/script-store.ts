/**
 * 左侧的脚本列表：收着哪些脚本、搜索、匿名脚本、存取缓存用的键
 */
import { type CandidateDecoder } from '../../../core/decoder-discovery.js';
import { type ValidationScript } from '../../../core/capture-validation.js';
import { dryRunReplacements } from '../../../core/replacement-dryrun.js';
import { FileHistory, mountHistory, sourceText } from '../file-history.js';
import { type AnalysisTaskInfo } from '../decoder-analysis-client.js';
import { definesGlobalIn } from '../../../core/escaped-names.js';
import type { DiscoveredScript, ScriptParsedInfo } from '../../debugger/types.js';
import type { DocIdentity, Script } from './types.js';
import { inspectedTabId, readableBox, scriptCountEl, scriptListEl, scriptSearchEl } from './dom.js';
import { shortUrl } from './text.js';
import { setStatus } from './log.js';
import { session } from './session.js';

// Phase 2: Decoder Discovery 状态
export const discoveredScripts = new Map<string, DiscoveredScript>();
export const allCandidates: CandidateDecoder[] = [];
// Phase 3: 候选 -> 所属脚本（计算捕获计划需要 scriptId、url、源码）
export const candidateScript = new WeakMap<CandidateDecoder, DiscoveredScript>();
// Phase 4.7 性能修复：静态分析在 Worker 里执行，面板主线程只做记账与渲染。
// 分析函数本身未变（同一个 discoverDecoders），只是换了执行线程。
// 每个 scriptId 最近一次分析任务（请求编号、源码版本、状态、耗时），说明「分析还没完成」时给出当前状态
export const latestAnalysisTask = new Map<string, AnalysisTaskInfo>();
// 2026-12-07 内存预算（worker-budget.ts）：面板和它的 Worker 合用 4 GB。一个 4.7 MB 脚本的页面上点加密字段，
// 这个 Worker 分析完留下的 870 MB 垃圾闲着不回收，和找写入位置、解码、核对加密方式的几个 Worker 叠到 3.2～3.6 GB，再多一点面板就不回应。
// 所以：每个任务按源码大小报一个估计值，放行了才开始；别的活放不下时这个 Worker 闲着就关掉；队列空了几秒也关（下一个任务来了再开）
export const ANALYSIS_IDLE_MS = 5000;
/**
 * 2026-12-01 jianyu360：页面上的脚本超过队列上限（64）时，多出来的被拒（「分析队列已满」）后再也没人分析。
 * 记在这里，按发现顺序，队列空出位置就重排
 */
export const overflowWaiting = new Map<string, DiscoveredScript>();
/**
 * 2026-12-01 用户：「不单单是这个网站，如果类似的网站呢」。反调试、定时 eval 会反复生成内容完全相同的匿名脚本（可能超过 500 字符，后台按长度跳不过）。
 * 匿名脚本按内容只自动分析第一段；同样内容的后几段记下不排队，选中或断点停在里面时再按优先分析（bringAnalysisToFront）
 */
export const anonSourceFirst = new Map<string, string>();
export const fileHistory = new FileHistory();
export const scripts: Script[] = [];
export async function getCacheKey(): Promise<string> {
  return new Promise<string>((resolve) => {
    chrome.devtools.inspectedWindow.eval('location.origin', (result: any, exInfo: any) => {
      resolve('ob_recover_scripts_' + (exInfo?.isException ? 'unknown' : (result || 'unknown')));
    });
  });
}
/**
 * 2026-12-04 用户（mashangpa）：「这次的调用栈上没有是什么意思」。这次页面加载里每次暂停时调用栈上的位置与时间：
 * 字段溯源用它说明「发这次请求之前，断点停在过这个函数里」（请求拦截器这类回调发请求时已经返回，调用栈上看不到）
 */
export const pauseTrail: { time: number; frames: { scriptId: string; lineNumber: number; columnNumber: number }[] }[] = [];
export async function lastPickKey(): Promise<string> {
  return (await getCacheKey()).replace('ob_recover_scripts_', 'ob_recover_last_pick_');
}
export async function rememberPick(url: string): Promise<void> {
  try { await chrome.storage.local.set({ [await lastPickKey()]: { url, ts: Date.now() } }); } catch { /* 存不下也不影响使用 */ }
}
export async function lastPickedUrl(): Promise<string | null> {
  try {
    const key = await lastPickKey();
    const v = (await chrome.storage.local.get<Record<string, { url?: unknown } | undefined>>(key))[key];
    return v && typeof v.url === 'string' ? v.url : null;
  } catch { return null; }
}
/** 一行超过这么多字符就算「压缩过的长行」：原文排版很慢，等格式化结果 */
export const HUGE_LINE_CHARS = 20_000;
/** 超过这个大小的脚本：点了先显示「正在加载」，下一帧再渲染（2026-11-30 用户：「点击什么立刻响应，内容可以是正在加载」） */
export const DEFER_SELECT_BYTES = 500_000;
/**
 * 2026-11-30 nhsa：每次选脚本、重算都把 3.4 MB 源码、4 MB 还原结果和 14 万条转换记录写进 chrome.storage（主线程序列化，
 * 而且超过 10 MB 的默认上限）。大脚本只存源码，还原结果与转换记录不存（重新打开时点「还原」或下一次断点重新生成）；同一秒内多次只写一次
 */
const CACHE_MAX_RECOVERED_CHARS = 1_000_000;
const CACHE_MAX_TRANSFORMS = 5000;
let saveCacheTimer: number | null = null;
export function saveScriptsToCache(): Promise<void> {
  if (saveCacheTimer !== null) return Promise.resolve();
  return new Promise((resolve) => {
    saveCacheTimer = window.setTimeout(() => { saveCacheTimer = null; saveScriptsToCacheNow().catch(() => { /* 存不下不影响使用 */ }).finally(resolve); }, 1000);
  });
}
async function saveScriptsToCacheNow(): Promise<void> {
  const epoch = session.pageLoadId;
  const key = await getCacheKey();
  if (epoch !== session.pageLoadId || !session.documentIdentity) return;
  const data = scripts.filter((s) => !!s.url).map(s => {
    const small = (s.recovered ?? '').length <= CACHE_MAX_RECOVERED_CHARS && (s.transforms?.length ?? 0) <= CACHE_MAX_TRANSFORMS;
    return {
      url: s.url,
      source: s.source,
      size: s.size,
      recovered: small ? s.recovered ?? null : null,
      transforms: small ? s.transforms || null : null,
      stats: small ? s.stats || null : null,
    };
  });
  await chrome.storage.local.set({
    [key]: {
      scripts: data,
      timeOrigin: session.documentIdentity.timeOrigin,
      tabId: inspectedTabId,
      lastSelectedUrl: session.activeScript?.url || null,
      ts: Date.now(),
    },
  });
}

// ── 2026-12-02 用户：「文件可以搜索，搜索框放在文件这两个字的右边」──
// 按文件地址（列表项的 title，动态脚本是「VM 编号（动态执行）」）搜，不分大小写，空格分开的几个词都要出现；
// 搜索时数量显示成「匹配 / 全部」；新加进列表的文件同样按当前的词过滤（用户：不需要快捷键）
export const scriptEmptyEl = document.createElement('div');
const showHistory = mountHistory(scriptListEl, shortUrl);
function scriptMatches(li: HTMLElement, words: string[]): boolean {
  const hay = ((li.title || '') + ' ' + (li.textContent || '')).toLowerCase();
  return words.every((w) => hay.includes(w));
}
export function applyScriptFilter(): void {
  const words = (scriptSearchEl?.value ?? '').trim().toLowerCase().split(/\s+/).filter(Boolean);
  const items = Array.from(scriptListEl.children) as HTMLElement[];
  let shown = 0;
  for (const li of items) {
    const ok = words.length === 0 || scriptMatches(li, words);
    li.classList.toggle('search-hidden', !ok);
    if (ok) shown++;
  }
  scriptCountEl.textContent = words.length ? shown + '/' + items.length : String(items.length);
  const past = showHistory(fileHistory.files(), words);
  scriptEmptyEl.hidden = !words.length || shown + past > 0;
}
// Sandbox
export const sandboxEl = document.createElement('iframe');
export let sandboxReady = false;
/**
 * 2026-12-01：沙箱页加载好之前发过去的请求会丢（它还没开始听消息），面板会一直「处理中」到 5 分钟超时。
 * 验收里两次「第一次点还原右栏没出来」就是这个：刚打开面板、机器忙时点「还原」。所有请求等它报告就绪再发
 */
let sandboxReadyResolve: () => void = () => {};
export const sandboxReadyP = new Promise<void>((r) => { sandboxReadyResolve = r; });
export function listenSandboxReady(): void {
  window.addEventListener('message', (e) => {
    if (e.data && e.data.type === 'sandbox-ready' && e.source === sandboxEl.contentWindow) {
      sandboxReady = true;
      sandboxReadyResolve();
      setStatus('就绪');
    }
  });
}
/** onNavigated 已经报告、还没处理完的地址（按报告顺序） */
export const navPending: string[] = [];
export const navLog: Array<{ at: number; url: string; read: DocIdentity | null; recorded: DocIdentity | null; decision: 'same-document' | 'new-document' }> = [];
export function readDocumentIdentity(): Promise<DocIdentity | null> {
  return new Promise((resolve) => {
    try {
      chrome.devtools.inspectedWindow.eval('JSON.stringify([performance.timeOrigin, location.href])', (value: any, exInfo: any) => {
        if (exInfo || typeof value !== 'string') { resolve(null); return; }
        try {
          const [timeOrigin, href] = JSON.parse(value);
          resolve(typeof timeOrigin === 'number' && typeof href === 'string' ? { timeOrigin, href } : null);
        } catch { resolve(null); }
      });
    } catch {
      resolve(null);
    }
  });
}
// 补收面板启动前已加载的资源。不遍历 HAR，避免把 Network 保留的跨文档请求当作当前脚本。
export function getFileContent(entry: any): Promise<string | null> {
  return new Promise(resolve => {
    try {
      entry.getContent((body: unknown, encoding?: string) => resolve(sourceText(body, encoding)));
    } catch { resolve(null); }
  });
}
/** 后台没取源码的小匿名脚本（script-parsed 报的）：同样内容（CDP 的哈希）只记最新的一个 */
export const tinyParsed = new Map<string, { scriptId: string; length: number }>();
const TINY_PARSED_MAX = 4000;
/** 一次最多向后台要几个小匿名脚本的源码 */
export const TINY_FETCH_MAX = 200;
/** 向后台要来的小匿名脚本的源码（还没记成调试器看到的脚本；加进列表时才记） */
export const tinySource = new Map<string, string>();
/** 要过源码的小匿名脚本（要不到的不再要） */
export const tinyTried = new Set<string>();
/** 没有地址的脚本的 CDP 哈希：记录加密调用时在 eval 出来的脚本里按哈希下断点（同样的代码再 eval 一次也停得到） */
export const cdpHashOf = new Map<string, string>();
const CDP_HASH_MAX = 20000;
/** 不在列表里的脚本一次最多看几个、一共多少字符 */
export const UNLISTED_MAX = 300;
export const UNLISTED_CHARS = 20_000_000;
/** 不在列表里的脚本：按调试器的脚本编号给同一个 Script 对象（还没加进列表，adoptScript 加进去） */
const unlistedObj = new Map<string, Script>();
export const unlistedIdOf = new WeakMap<Script, string>();
/** 2026-12-15：这次加载解析过的脚本地址，和这次加载从什么时候开始（页面重置时清空、重记）：记录着的函数所在的脚本这个页面有没有加载（rec-gone.ts） */
export const docUrls = new Set<string>();
export function noteScriptParsed(info: ScriptParsedInfo): void {
  if (info.url) docUrls.add(info.url);
  if (info.url || info.scriptLanguage === 'WebAssembly') return;
  const id = String(info.scriptId);
  if (info.hash) { cdpHashOf.set(id, info.hash); if (cdpHashOf.size > CDP_HASH_MAX) cdpHashOf.delete(cdpHashOf.keys().next().value as string); }
  // 和后台判断不取源码的规则一样（background.ts 的 tiny）
  const tiny = typeof info.length === 'number' ? info.length < 500 : info.endLine === info.startLine && info.endColumn - info.startColumn < 500;
  if (!tiny) return;
  const key = (info.hash || id) + ':' + (info.length ?? '');
  tinyParsed.delete(key);
  tinyParsed.set(key, { scriptId: id, length: info.length ?? 0 });
  if (tinyParsed.size > TINY_PARSED_MAX) tinyParsed.delete(tinyParsed.keys().next().value as string);
}
export function forgetUnlisted(): void {
  tinyParsed.clear();
  tinySource.clear();
  tinyTried.clear();
  cdpHashOf.clear();
  unlistedObj.clear();
}
export const isInlineDiscovered = (d: DiscoveredScript): boolean => !!d.url && ((d.startLine ?? 0) > 0 || (d.startColumn ?? 0) > 0);
export function unlistedScriptOf(id: string, url: string, src: string, startLine: number, startColumn: number): Script {
  const kept = unlistedObj.get(id);
  if (kept && kept.source === src) return kept;
  const inline = !!url && (startLine > 0 || startColumn > 0);
  const sc: Script = { url, source: src, size: src.length, ...(url ? {} : { scriptId: id }), ...(inline ? { startLine, startColumn } : {}) };
  unlistedObj.set(id, sc);
  unlistedIdOf.set(sc, id);
  return sc;
}
/** 这段代码里定义了这几个全局函数之一（function X(…)、window.X = …、window['X'] = …、X = function …、var X = …、class X；window['…'] 里的名字可以写成转义字）。见 core/escaped-names */
export function definesGlobal(src: string, names: string[]): boolean { return definesGlobalIn(src, names); }
/** 页面 HTML 里的内联脚本（有地址，在文档里从第几行第几列开始） */
export function isInlineScript(sc: Script): boolean { return !!sc.url && ((sc.startLine ?? 0) > 0 || (sc.startColumn ?? 0) > 0); }
/** 脚本里的第几行（从 1 开始）在页面上是第几行：内联脚本加上它在文档里的起始行（和「源代码」面板里这个 HTML 的行号一样） */
export function pageLine(sc: Script, line: number): number { return isInlineScript(sc) ? line + (sc.startLine ?? 0) : line; }
export const CLEAR_SITE_LABEL = '清理这个网站的缓存';
/**
 * 同一份还原视图（src/core/restored-view.ts）：每次都从不可变原文重新计算
 * 「本脚本的已验证运行时替换 + 可证明的静态化简」。「还原」与「应用已验证替换」共用这里，
 * 先点哪个结果都相同，不会互相覆盖。按调用文本的静态解码不进入视图（会扩散到未观测的同文本调用）。
 */
export interface RuntimeForView {
  script: ValidationScript;
  dry: Awaited<ReturnType<typeof dryRunReplacements>> | null;
  /** 没有唯一对应的运行时脚本时说明原因；此时视图只含静态化简 */
  note: string;
}
export const viewSeqOf = new WeakMap<Script, number>();
/** 计算并提交视图；同一脚本只有最后一次发起的计算会被提交，切走的脚本只保存不渲染 */
/** 设置「可读名字」（2026-11-30，默认打开）：右栏把剩下的 _0x… 局部变量改成英文名；切换后重算当前脚本的还原视图 */
export const READABLE_KEY = 'ob_recover_readable_names';
export function readableNamesOn(): boolean { return readableBox ? readableBox.checked : true; }
/** 还原视图每次重算的记录（诊断用，只含时间、是否提交、是否出错与改名个数，最多 60 条） */
export const viewLog: { seq: number; url: string; t0: number; t1?: number; committed?: boolean; error?: string; renames?: number; plan?: number; reused?: boolean; key?: string; parts?: Record<string, string> }[] = [];
