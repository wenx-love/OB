/**
 * 页面里的脚本：开始捕获、按需取源码
 */
import { scriptResource } from '../file-history.js';
import type { DiscoveredScript } from '../../debugger/types.js';
import type { Script } from './types.js';
import { inspectedTabId, inspectedWindow } from './dom.js';
import { rtLog, setStatus } from './log.js';
import { session } from './session.js';
import { TINY_FETCH_MAX, anonSourceFirst, applyScriptFilter, cdpHashOf, discoveredScripts, fileHistory, getFileContent, navLog, navPending, readDocumentIdentity, scripts, tinyParsed, tinySource, tinyTried, unlistedIdOf } from './script-store.js';
import { retiredScriptIds, scheduleDecoderList } from './decoder-list.js';
import { recordWireRequest } from './restored-view.js';
import { addScript, analyzeAndMerge, carryOn, pausedScriptListed, resetForNewDocument } from './script-flow.js';
import { frameScriptOffset } from './field-origin.js';
import { revealPause } from './jump.js';
import { listChallengeScripts } from './requests.js';

// ── 脚本捕获 ──
export let navGate: Promise<void> = Promise.resolve();
/** 上一次 onNavigated 报告的地址（判断是否只改了 # 后面） */
let lastNavUrl: string | null = null;
function readFileContent(entry: any, url: string, epoch: string, requestBody?: Promise<string | null>): void {
  if (epoch !== session.pageLoadId || scripts.some(s => s.url === url)) return;
  const file = fileHistory.note(url);
  void (requestBody ?? getFileContent(entry)).then(async source => {
    if (!source) return;
    await navGate;
    if (epoch !== session.pageLoadId) {
      // Request 按请求取正文，Resource 可能按 URL 取到新版本，后者过期就丢弃。
      if (requestBody && fileHistory.late(file, source)) applyScriptFilter();
    } else if (!scripts.some(s => s.url === url)) addScript(url, source);
  });
}
export function collectCurrentResources(): void {
  const epoch = session.pageLoadId;
  inspectedWindow.getResources?.((resources: any[]) => {
    void navGate.then(() => {
      if (epoch !== session.pageLoadId) return;
      for (const r of resources ?? []) {
        if (scriptResource(r.url, r.type)) readFileContent(r, r.url, epoch);
      }
    });
  });
}
export function startScriptCapture(): void {
  if (chrome.devtools?.network) {
    navGate = readDocumentIdentity().then(id => { session.documentIdentity = id; });
    chrome.devtools.network.onRequestFinished.addListener((request: any) => {
      recordWireRequest(request);
      const url = request.request.url;
      const mime = request.response?.content?.mimeType || '';
      const isJS = mime.includes('javascript') || mime.includes('ecmascript') || scriptResource(url);
      if (!isJS) return;
      // 中间页可能立即跳转。先向 DevTools 取本次响应，归属与显示仍等待导航判定。
      const body = getFileContent(request);
      navGate.then(() => {
        if (session.documentIdentity && Date.parse(request.startedDateTime) + 1 < session.documentIdentity.timeOrigin) return;
        readFileContent(request, url, session.pageLoadId, body);
      });
    });

    chrome.devtools.network.onNavigated.addListener((url: string) => {
      navPending.push(url);
      navGate = navGate.then(async () => {
        // 这一次的地址出队；navPending 里剩下的是在它之后报告、还没处理的
        navPending.shift();
        // 重载时 DevTools 有时先报告去掉 # 的地址，此时新执行上下文还没建立。
        // 不能据此认定是同文档路由，否则会保留旧源码。
        let now = await readDocumentIdentity();
        for (const ms of [25, 100]) {
          if (now) break;
          await new Promise(r => setTimeout(r, ms));
          now = await readDocumentIdentity();
        }
        const recorded = session.documentIdentity;
        const previousUrl = lastNavUrl ?? recorded?.href;
        // 2026-11-30：页面刚加载完，Vue 路由马上把地址从 /big/ 改成 /big/#/（只改 # 后面）。那时还没记下文档身份（recorded 为 null），
        // 原规则按新文档处理，把刚收进来的脚本清掉了。只改 # 后面的地址变化是同一文档里的片段跳转（重新加载不会只改 # 后面）：
        // 没有记录可比时保留列表；有记录而 timeOrigin 不同，仍按新文档处理
        const noHash = (u: string) => u.split('#')[0];
        const hashOnly = lastNavUrl !== null && lastNavUrl !== url && noHash(lastNavUrl) === noHash(url);
        lastNavUrl = url;
        // 2026-12-05 mytokencap（Next.js）：页面加载后接连两次改地址（…/4/ → …/4，都是 replaceState，相隔 0.16 秒）。处理第一次时页面地址已经是第二次改完的，
        // 与这一次报告的地址不同，原规则按新文档处理：脚本列表清空重收，已经生成的还原视图全部作废（实测点字段时 6 个脚本又生成了一遍）。
        // 读到的地址等于后面已经报告、还没处理的某一次地址，而且文档的 timeOrigin 没变：是同一文档里接连的地址变化。
        // 后面那一次轮到时照原规则再判一次，真换了文档（timeOrigin 变了）仍然会清空重建
        const hrefReported = !!now && (now.href === url || navPending.includes(now.href));
        const same = (!!now && !!recorded && hrefReported && now.timeOrigin === recorded.timeOrigin)
          || (hashOnly && !!now && (!recorded || now.timeOrigin === recorded.timeOrigin));
        navLog.push({ at: Date.now(), url, read: now, recorded, decision: same ? 'same-document' : 'new-document' });
        if (navLog.length > 20) navLog.shift();
        if (same) {
          session.documentIdentity = now;
          setStatus('同一文档内的地址变化（pushState 或 hash），「文件」列表保留');
          return;
        }
        fileHistory.archive(previousUrl, url, scripts);
        session.documentIdentity = now && noHash(now.href) === noHash(url) ? now : null;
        resetForNewDocument();
        collectCurrentResources();
        // 2026-12-06 同花顺：挑战页重新打开同一页面后，它加载的脚本（返回时存下了源码）放回列表
        listChallengeScripts();
      });
    });
  }
}
/** 要来的小匿名脚本记成调试器看到的脚本（和后台送来的一样） */
function registerTiny(scriptId: string, src: string): DiscoveredScript {
  const lines = src.split('\n');
  const d: DiscoveredScript = { scriptId, url: '', startLine: 0, startColumn: 0, endLine: lines.length - 1, endColumn: lines[lines.length - 1].length, hash: '', isDynamic: true, source: src, analyzed: false };
  tinySource.delete(scriptId);
  handleScriptDiscovered(d);
  return d;
}
/** 向后台要一个后台没取源码的匿名脚本的源码。null：要不到（页面换了文档、调试器断开） */
async function tinySourceOf(scriptId: string): Promise<string | null> {
  const kept = tinySource.get(scriptId);
  if (kept) return kept;
  if (retiredScriptIds.has(scriptId) || session.rtStatus !== 'connected' || tinyTried.has(scriptId)) return null;
  tinyTried.add(scriptId);
  const epoch = session.pageLoadId;
  const src = await fetchScriptSource(scriptId);
  if (!src || epoch !== session.pageLoadId || retiredScriptIds.has(scriptId)) return null;
  tinySource.set(scriptId, src);
  return src;
}
/** 后台没取源码的小匿名脚本：新的先要，最多 TINY_FETCH_MAX 个（同样内容的只要一个）。false：用户已经点了别的 */
export async function fetchTinyScripts(alive: () => boolean): Promise<boolean> {
  const todo = [...tinyParsed.values()].reverse().filter((x) => !discoveredScripts.has(x.scriptId) && !tinySource.has(x.scriptId) && !tinyTried.has(x.scriptId)).slice(0, TINY_FETCH_MAX);
  for (let i = 0; i < todo.length; i += 6) {
    await Promise.all(todo.slice(i, i + 6).map((x) => tinySourceOf(x.scriptId)));
    if (!alive()) return false;
  }
  return true;
}
/** 不在列表里的脚本加进列表（已经有同样的条目时给那一个）。null：拿不到它的源码 */
export function adoptScript(sc: Script): Script | null {
  if (scripts.includes(sc)) return sc;
  const id = unlistedIdOf.get(sc);
  if (!id) return null;
  if (!discoveredScripts.has(id)) { const src = tinySource.get(id); if (!src) return null; registerTiny(id, src); }
  return pausedScriptListed(id);
}
/** 调用栈上（这次请求的、记录到的调用的、发请求前暂停时的）不在列表里的脚本加进列表：内联脚本、eval 出来的（源码后台没取的向后台要）。最多 40 个 */
export async function listFrameScripts(frames: { scriptId: string; url?: string; lineNumber: number; columnNumber: number }[], alive: () => boolean): Promise<void> {
  const todo: { id: string; noUrl: boolean }[] = [];
  for (const fr of frames) {
    const id = String(fr.scriptId ?? '');
    const url = typeof fr.url === 'string' ? fr.url : null;
    if (!id || todo.some((x) => x.id === id) || (url && !/^https?:/.test(url))) continue;
    if (frameScriptOffset(fr)) continue;
    todo.push({ id, noUrl: url === '' || (url === null && cdpHashOf.has(id)) });
    if (todo.length >= 40) break;
  }
  for (const x of todo) {
    let d = discoveredScripts.get(x.id);
    if ((!d || typeof d.source !== 'string' || !d.source) && x.noUrl) {
      const src = await tinySourceOf(x.id);
      if (!alive()) return;
      if (src && !discoveredScripts.get(x.id)?.source) d = registerTiny(x.id, src);
      else d = discoveredScripts.get(x.id);
    }
    if (d && typeof d.source === 'string' && d.source && d.source.length <= 3_000_000) pausedScriptListed(x.id);
  }
}
const srcWaiters = new Map<number, (source: string | null) => void>();
let srcSeq = 0;
/** 一个脚本的源码：面板没有的（eval 出来的不到 500 个字符的脚本，后台不取）向后台要 */
export function fetchScriptSource(scriptId: string): Promise<string | null> {
  return new Promise((resolve) => {
    if (!session.rtPort) { resolve(null); return; }
    const id = ++srcSeq;
    srcWaiters.set(id, resolve);
    window.setTimeout(() => { if (srcWaiters.delete(id)) resolve(null); }, 10_000);
    try { session.rtPort.postMessage({ type: 'debugger-get-source', tabId: inspectedTabId, scriptId, id }); } catch { srcWaiters.delete(id); resolve(null); }
  });
}
export function onScriptSourceResponse(msg: any): void {
  const g = srcWaiters.get(Number(msg.id));
  srcWaiters.delete(Number(msg.id));
  g?.(typeof msg.data?.source === 'string' && msg.data.source ? msg.data.source : null);
}
/**
 * 处理新发现的脚本（已获取源码）
 *
 * Phase 4.7：静态分析改为在 Worker 中异步执行。本函数不再阻塞主线程，
 * 记账、统计与渲染的代码与之前逐行一致，只是移到分析结果返回之后。
 */
export function handleScriptDiscovered(script: DiscoveredScript): void {
  discoveredScripts.set(script.scriptId, script);
  retiredScriptIds.delete(script.scriptId);
  rtLog('info', `发现脚本 [${script.scriptId}]: ${script.url || '(inline)'}`);

  // 找到对应的 Script 对象并同步字段
  const existingScript = scripts.find(s => s.url === script.url && s.source === script.source);
  if (existingScript) {
    existingScript.scriptId = script.scriptId;
    existingScript.startLine = script.startLine;
    existingScript.startColumn = script.startColumn;
  }

  if (!script.source) {
    rtLog('warn', `脚本 ${script.scriptId} 源码为空`);
    scheduleDecoderList();
    return;
  }

  // 停下时还没收到源码的（断点在页面加载途中命中）：收到了马上接着看它、标出断点行
  const top = session.rtPausedScriptId === script.scriptId ? session.rtPauseInfo?.callFrames?.[0]?.location : undefined;
  if (top && carryOn(script.scriptId)) revealPause({ scriptId: script.scriptId, location: { lineNumber: top.lineNumber ?? 0, columnNumber: top.columnNumber ?? 0 } }, true);
  const selected = !!session.activeScript && session.activeScript.url === script.url;
  // Network 取不到正文时，用当前调试会话实际解析的外部脚本补齐。内联片段不冒充整个文件。
  if (!existingScript && scriptResource(script.url) && !script.startLine && !script.startColumn) {
    void navGate.then(() => {
      if (discoveredScripts.get(script.scriptId) !== script || !script.source ||
          scripts.some(s => s.url === script.url)) return;
      addScript(script.url, script.source, script.scriptId);
    });
  }
  if (!script.url && !selected) {
    const first = anonSourceFirst.get(script.source);
    if (first !== undefined && first !== script.scriptId && discoveredScripts.has(first)) {
      session.anonDuplicates++;
      if (session.anonDuplicates === 1 || session.anonDuplicates % 100 === 0) rtLog('info', `匿名脚本 ${script.scriptId} 与脚本 ${first} 内容相同，不重复分析（已跳过 ${session.anonDuplicates} 段；选中或断点停在里面时再分析）`);
      scheduleDecoderList();
      return;
    }
    anonSourceFirst.set(script.source, script.scriptId);
  }
  // 静态分析（Worker 线程；同一 scriptId 只分析一次）；选中的脚本作为优先任务排到最前面（队列满也收下），不用等页面上其他脚本分析完
  void analyzeAndMerge(script, false, selected);
}
