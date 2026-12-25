/**
 * 选脚本、收脚本、分析、应用已验证的替换
 */
import { lineStartOffsets } from '../../../core/generator.js';
import { type Atom } from '../../../core/field-verdict.js';
import { wasmStringTokens } from '../../../core/wasm-code.js';
import { DecoderAnalysisClient, QUEUE_FULL } from '../decoder-analysis-client.js';
import { panelBudget, estimateBytes, ANALYSIS_BYTES_PER_CHAR, type BudgetSlot } from '../worker-budget.js';
import type { DiscoveredScript } from '../../debugger/types.js';
import type { Script } from './types.js';
import { btnClearSite, btnCopyOriginal, btnCopyRecovered, btnRecover, clearSiteMsg, codeOriginal, codeRecovered, inspectedTabId, scriptCountEl, scriptListEl, statsOriginal, statsRecovered, transformCountEl, transformListEl } from './dom.js';
import { esc, fmtPos, formatBytes, longestLine, randomId, shortUrl } from './text.js';
import { rtLog, setStatus } from './log.js';
import { session } from './session.js';
import { ANALYSIS_IDLE_MS, CLEAR_SITE_LABEL, DEFER_SELECT_BYTES, HUGE_LINE_CHARS, allCandidates, applyScriptFilter, candidateScript, discoveredScripts, fileHistory, getCacheKey, lastPickKey, lastPickedUrl, latestAnalysisTask, overflowWaiting, pauseTrail, rememberPick, saveScriptsToCache, scripts } from './script-store.js';
import { allCaptures, currentValidationScripts, retiredScriptIds, scheduleDecoderList } from './decoder-list.js';
import { evalEvidenceByUrl, loadStoreKey } from './semantic-store.js';
import { clearSemanticEvidence } from './inline-values.js';
import { resolveSelectedRuntimeScript, tryDecodeWithoutPause } from './runtime-script.js';
import { applyPauseMark, pauseScrolled } from './pause-rows.js';
import { renderCodeWithLineNumbers } from './code-panes.js';
import { RECOVERED_EMPTY, RECOVERED_PENDING, clearViewCache, refreshRestoredView, renderRestoredView, scheduleSemanticRefresh, validateAndDryRun, viewInFlight } from './restored-view.js';
import { callRec, restoreRecordingDispatch, scanAheadSoon, wasmDataTokenCache, wasmMemTokens } from './recording-store.js';
import { formatOriginal, scriptLi } from './jump.js';

const analysisSlot: BudgetSlot = panelBudget.open('分析脚本的 Worker', () => analysisClient.dropIdleWorker());
export const analysisClient = new DecoderAnalysisClient({
  budget: {
    begin: (chars) => panelBudget.begin(analysisSlot, estimateBytes(chars, ANALYSIS_BYTES_PER_CHAR)),
    end: () => panelBudget.end(analysisSlot),
    released: () => panelBudget.released(analysisSlot),
    cancel: () => { panelBudget.cancel(analysisSlot); },
  },
  idleMs: ANALYSIS_IDLE_MS,
  onWorkerUnavailable: (reason) => {
    rtLog('error', `分析 Worker 不可用：${reason}`);
  },
  onTaskUpdate: (task) => {
    const prev = latestAnalysisTask.get(task.scriptId);
    if (!prev || task.requestId >= prev.requestId) latestAnalysisTask.set(task.scriptId, task);
    if (task.status !== 'queued' && task.status !== 'running' && overflowWaiting.size) scheduleOverflowPump();
  },
});
let overflowTimer = 0;
function scheduleOverflowPump(): void {
  if (overflowTimer) return;
  overflowTimer = window.setTimeout(() => {
    overflowTimer = 0;
    for (const [id, s] of Array.from(overflowWaiting)) {
      if (analysisClient.room() <= 0) break;
      overflowWaiting.delete(id);
      if (discoveredScripts.get(id) !== s || s.analyzed) continue;
      s.analysisError = undefined;
      void analyzeAndMerge(s, false);
    }
  }, 0);
}
/**
 * 选中的、断点停在的脚本排到分析队列最前面：在排队就挪到队首；正在分析就等它；没在队列里（被拒、失败、还没提交）就重新提交为优先任务。
 * 返回 true：已在分析或已排到最前面
 */
export function bringAnalysisToFront(scriptId: string): boolean {
  if (analysisClient.prioritize(scriptId, true) || analysisClient.isRunning(scriptId)) return true;
  const d = discoveredScripts.get(scriptId);
  if (!d || d.analyzed || !d.source) return false;
  overflowWaiting.delete(scriptId);
  d.analysisError = undefined;
  void analyzeAndMerge(d, false, true);
  return true;
}

// ── 脚本缓存 ──
// 2026-11-29 用户要求：同一个网站再打开插件时，自动选中上次分析的文件（不再总是第一个）。
// 只记用户亲手点选的文件（自动选中的第一个不算），按网站（location.origin）分别记。
let userPicked = false;
/** 页面刷新之前正看着的脚本（用户在新页面里点选了别的就不再记着，见 carryOn） */
let shownBefore: Script | null = null;
function pickScript(script: Script, li?: HTMLElement): void {
  userPicked = true;
  shownBefore = null;
  if (script.url) void rememberPick(script.url);
  selectScriptSoon(script, li);
}
export function selectScriptSoon(script: Script, li?: HTMLElement): void {
  if (script.size <= DEFER_SELECT_BYTES) { ++session.pickSeq; selectScript(script, li); return; }
  const seq = ++session.pickSeq;
  for (const el of scriptListEl.children) (el as HTMLElement).classList.toggle('active', el === li);
  codeOriginal.textContent = '正在加载 ' + shortUrl(script.url) + '（' + formatBytes(script.size) + '）…';
  codeRecovered.textContent = typeof script.recovered === 'string' ? '正在加载…' : '';
  setStatus('正在加载 ' + shortUrl(script.url) + ' …');
  // 先让这一帧画出来，再做重活；期间又点了别的脚本就只渲染最后一个
  // 2026-12-06 9d（易盾）：DevTools 的窗口没在画（被别的窗口挡着、自动化时切了前台）时没有动画帧，一直停在「正在加载…」：
  // 定时器兜底，先到的那个做，状态栏在加载完后写成脚本的名字
  let done = false;
  const go = (): void => {
    if (done) return;
    done = true;
    if (seq !== session.pickSeq) return;
    selectScript(script, li);
    if (seq === session.pickSeq) setStatus(shortUrl(script.url) + '（' + formatBytes(script.size) + '）');
  };
  requestAnimationFrame(() => setTimeout(go, 0));
  setTimeout(go, 120);
}
/** 新捕获到的脚本正是这个网站上次分析的文件，而用户这次还没点选过：自动选中它 */
async function restoreLastPick(script: Script, li: HTMLElement): Promise<void> {
  if (userPicked || session.activeScript === script) return;
  const url = await lastPickedUrl();
  if (url && url === script.url && !userPicked && scripts.includes(script)) {
    selectScriptSoon(script, li);
    setStatus('已选中这个网站上次分析的文件：' + shortUrl(url));
  }
}
export async function loadScriptsFromCache(): Promise<boolean> {
  const epoch = session.pageLoadId;
  const key = await getCacheKey();
  // 存的格式换过几次（以前直接存数组），下面逐项核对，这里不写死形状
  const result = await chrome.storage.local.get<Record<string, any>>(key);
  const cached = result[key];
  if (epoch !== session.pageLoadId || scripts.length || !session.documentIdentity ||
      cached?.timeOrigin !== session.documentIdentity.timeOrigin || cached.tabId !== inspectedTabId) return false;

  // 兼容新旧格式
  const arr = Array.isArray(cached) ? cached : cached.scripts;
  if (!arr || arr.length === 0) return false;
  if (cached.ts && Date.now() - cached.ts > 7 * 24 * 60 * 60 * 1000) return false;

  for (const item of arr) {
    const s: Script = {
      url: item.url,
      source: item.source,
      size: item.size || item.source?.length || 0,
      recovered: item.recovered ?? undefined,
      transforms: item.transforms || undefined,
      stats: item.stats || undefined,
    };
    scripts.push(s);
    const li = document.createElement('li');
    li.innerHTML = `<span class="script-name">${esc(shortUrl(s.url))}</span><span class="script-size">${formatBytes(s.size)}</span>`;
    li.title = s.url;
    li.addEventListener('click', () => pickScript(s, li));
    scriptListEl.appendChild(li);
  }
  scriptCountEl.textContent = String(scripts.length);

  // 选中上次选中的文件（优先用用户亲手点选的记录）
  const lastUrl = (await lastPickedUrl()) || cached.lastSelectedUrl;
  if (epoch !== session.pageLoadId || userPicked) return false;
  let target = scripts[0];
  if (lastUrl) {
    const found = scripts.find(s => s.url === lastUrl);
    if (found) target = found;
  }
  const allLi = scriptListEl.querySelectorAll('li');
  let targetLi: HTMLElement | undefined;
  allLi.forEach((li: any) => { if (li.title === target.url) targetLi = li; });
  selectScript(target, targetLi);
  setStatus(`缓存加载: ${scripts.length} 个脚本`);
  return true;
}
/**
 * DevTools 说页面换了文档。2026-12-25 用户（mashangpa 第 9 题，下好断点再刷新页面）：页面加载途中就停在断点上时，这个通知要到停下以后才来，
 * 原来连新页面刚读到的值一起清掉（行尾的黄色值没了，之后也不补）。旧页面读到的值在调试器的「页面重置」时就清了（handlePageReset），那以后读到的留着
 */
export function resetForNewDocument(): void {
  // 新的一次页面加载：跨加载比较定值用新的编号（之前加载里记下的哈希保留在存储里）
  session.pageLoadId = randomId();
  ++session.pickSeq;
  if (!session.evidenceFresh) { pauseTrail.length = 0; clearSemanticEvidence(); }
  session.evidenceFresh = false;
  shownBefore = session.activeScript ?? shownBefore;
  scripts.length = 0;
  session.activeScript = null;
  userPicked = false;
  scriptListEl.innerHTML = '';
  scriptCountEl.textContent = '0';
  applyScriptFilter();
  if (session.rtPausedScriptId && carryOn(session.rtPausedScriptId)) return;
  codeOriginal.textContent = '';
  codeRecovered.textContent = '';
  setStatus('页面已刷新，等待脚本...');
}
/**
 * 2026-12-25 用户（mashangpa 第 9 题，下好断点再刷新页面）：停下后「需要过几秒然后闪一下代码区域才出现」。刷新后列表清空，自动选中的是第一个收到的脚本，
 * 断点所在的那个要等整轮分析做完才切过去，右栏再从头生成，共五秒多。新页面停在刷新前正看着的同一份代码里（地址、源码都相同）：
 * 马上接着看它，格式化好的原始代码、还原后的代码都还用得上；还原后的代码里可能有上一次页面读到的值，等这一次的分析做完按新读到的更新。
 * 先停下后收到「页面已跳转」、先收到再停下，都走这里。返回是否接着看了
 */
export function carryOn(scriptId: string): boolean {
  const sc = shownBefore, at = discoveredScripts.get(scriptId);
  if (!sc || !at?.url || at.url !== sc.url || at.source !== sc.source) return false;
  shownBefore = null;
  const i = scripts.findIndex((s) => s.url === sc.url && s.source === sc.source);
  if (i >= 0 && scripts[i] === session.activeScript && typeof scripts[i].recovered === 'string') return false;
  userPicked = true;
  ++session.pickSeq;
  sc.scriptId = at.scriptId;
  sc.startLine = at.startLine;
  sc.startColumn = at.startColumn;
  let li = i >= 0 ? scriptLi(scripts[i]) : undefined;
  if (i >= 0) scripts[i] = sc;
  if (li) (li as any).__obScript = sc; else li = listScript(sc);
  selectScript(sc, li);
  scheduleSemanticRefresh(sc.url);
  setStatus('页面已刷新，停在断点上');
  return true;
}
/** 加进「文件」列表：列表里的一行 */
function listScript(script: Script, labelText?: string): HTMLLIElement {
  if (!scripts.includes(script)) scripts.push(script);
  scanAheadSoon();
  scriptCountEl.textContent = String(scripts.length);
  const li = document.createElement('li');
  // 2026-12-01 政采云：eval / new Function 动态执行的脚本没有地址，按 DevTools 的叫法显示成 VM 编号
  const label = labelText ?? (script.url ? shortUrl(script.url) : 'VM' + (script.scriptId ?? '?') + '（动态执行）');
  li.innerHTML = `<span class="script-name">${esc(label)}</span><span class="script-size">${formatBytes(script.source.length)}</span>`;
  li.title = script.url || label;
  (li as any).__obScript = script;
  li.addEventListener('click', () => pickScript((li as any).__obScript, li));
  scriptListEl.appendChild(li);
  return li;
}
export function addScript(url: string, source: string, dynamicId?: string, labelText?: string): Script {
  const script: Script = { url, source, size: source.length, ...(dynamicId ? { scriptId: dynamicId } : {}) };
  const li = listScript(script, labelText);

  // 第一个捕获到的脚本自动选中；大文件与手动点选一样先显示「正在加载」再渲染
  if (scripts.length === 1) selectScriptSoon(script, li);
  // 2026-12-04 DeepSeek 复核观察项（复现到了）：页面刷新的清理偶尔在断点选中 app.js 之后才到，列表清空重建，
  // 「第一个加进来的自动选中」选了 other.js。调试器正停在这个脚本里：选中它（断点位置优先于第一个文件、上次看的文件）
  if (session.rtPausedScriptId && session.activeScript !== script) {
    const d = discoveredScripts.get(session.rtPausedScriptId);
    if (d && d.url === url && d.source === source) { userPicked = true; selectScriptSoon(script, li); }
  }
  if (url) void restoreLastPick(script, li);
  setStatus(`捕获: ${url ? shortUrl(url) : '动态执行的脚本'}`);
  saveScriptsToCache();
  return script;
}
/**
 * 2026-12-01 政采云：OB 代码以字符串存在 webpack 模块里，运行时 (0,eval)(…) 执行，成了没有地址的动态脚本，文件列表（来自网络请求）里没有它，
 * 右栏也就没法显示。分析出高可信的解码函数、或断点停在里面时，把它加进列表（地址为空、按源码区分；不进脚本缓存，刷新后内容可能不同）
 */
function ensureDynamicListed(d: DiscoveredScript, paused = false): Script | null {
  // 2026-12-04 DeepSeek 复核问题 4b：断点就停在这段里时不论长短都加进列表（原来不到 200 字的不加，命中后右栏为空、没有选中的脚本）
  if (d.url || typeof d.source !== 'string' || (!paused && d.source.length < 200)) return null;
  const hit = scripts.find((s) => !s.url && s.source === d.source);
  if (hit) return hit;
  return addScript('', d.source, d.scriptId);
}
/**
 * 断点所在的脚本在文件列表里对应的条目（按地址与源码）。动态执行的脚本、列表里没有的有地址脚本（HTML 里的内联脚本，
 * 或网络里收到的内容与运行时不同）加进列表
 */
export function pausedScriptListed(scriptId: string): Script | null {
  const d = discoveredScripts.get(scriptId);
  if (!d || typeof d.source !== 'string') return null;
  if (!d.url) return ensureDynamicListed(d, true);
  const hit = scripts.find((s) => s.url === d.url && s.source === d.source);
  if (hit) return hit;
  const inline = (d.startLine ?? 0) > 0 || (d.startColumn ?? 0) > 0;
  const sc = addScript(d.url, d.source, undefined, shortUrl(d.url) + (inline ? '（内联脚本，第 ' + ((d.startLine ?? 0) + 1) + ' 行起）' : '（运行时）'));
  // 2026-12-04 DeepSeek 复核问题 4a：内联脚本记下在文档里的起始行列（断点位置、行号下断点按它换算）
  if (inline) { sc.startLine = d.startLine ?? 0; sc.startColumn = d.startColumn ?? 0; }
  return sc;
}

// ── 2026-12-15（6d，猿人学 match/1）：页面 HTML 里的内联脚本、eval / new Function 生成的脚本，用到时进「文件」列表 ──
// 原来它们只在断点停在里面、或认出高可信的解码函数时才加进列表；加密字段的写入位置、核对加密方式用的字面量和摘要常量、
// 记录加密调用往上找到的调用者，都只在列表里的脚本里找。请求代码写在页面的 <script> 里、或者是 eval 出来的时候，
// 面板写「这次请求调用栈上的脚本都不在「文件」列表里」。现在这几种用到时就加进列表：在这次请求（记录到的调用、发请求前的暂停）的调用栈上的；
// 定义了调用栈上的函数在发请求前调用的全局函数的；像是写了这个字段的。eval 出来的不到 500 个字符的脚本后台不取源码（background.ts 的 tiny），用到时再向后台要
/**
 * 断点命中、应用解码值之前：选中断点所在的脚本。
 * 2026-12-04 用户（mashangpa 第 8 题）：「清理了这个网站的缓存，已经点手动断点了，右边没有还原代码」——清理后刷新，列表自动选中的是
 * 第一个收到的脚本，断点处的值被应用到它上面（「当前脚本没有可替换的候选」），断点所在的 pagination8.js 右栏一直是「点击还原」。
 * 原来只对动态执行的脚本这样做；断点处的值一律应用到断点所在的脚本上（与 Sources 停下时跳到断点所在文件相同）
 */
export function selectPausedScript(scriptId: string): void {
  const sc = pausedScriptListed(scriptId);
  // 2026-12-04 DeepSeek 复核观察项：先点了 other.js、断点在 app.js 命中，偶尔最后选中的还是 other.js。新页面清理时「用户点选过」被清掉，
  // 自动恢复「上次分析的文件」（restoreLastPick，异步读存储）在断点选中 app.js 之后才读完，又切回 other.js。断点选中的脚本同样算用户的选择
  if (sc) userPicked = true;
  if (!sc || session.activeScript === sc) return;
  const d = discoveredScripts.get(scriptId);
  rtLog('info', d && !d.url ? '断点停在动态执行的脚本 VM' + scriptId + ' 里：已加进「文件」列表并选中' : '断点停在 ' + shortUrl(sc.url) + ' 里：已选中它，解码值应用到它的右栏');
  selectScriptSoon(sc, scriptLi(sc));
}
/**
 * 选中的脚本还没有右栏、而断点处已经为它取得过解码值（例如先停在断点、后来才点选它）：自动生成右栏，不用再点「还原」
 */
function restoreIfCaptured(script: Script): void {
  if (session.activeScript !== script || typeof script.recovered === 'string' || applying) return;
  const r = resolveSelectedRuntimeScript(script);
  if (r.kind !== 'ok') return;
  const id = r.runtime.scriptId;
  if (!allCaptures().some((c) => c.scriptId === id && c.captureStatus === 'success')) return;
  void applyVerified(script).then(() => {
    if (typeof script.recovered === 'string') rtLog('info', '这个脚本已有断点处取得的解码值：右栏已自动生成');
  }).catch(() => undefined);
}
export function selectScript(script: Script, li?: HTMLElement): void {
  session.activeScript = script;
  pauseScrolled.clear();
  setTimeout(() => session.vmPanel?.refresh(), 0);
  prioritizeActiveAnalysis();
  saveScriptsToCache();
  // 2026-12-02 不下断点也能解码：选中的脚本已分析完时马上试（没分析完的等分析完成时再试）
  setTimeout(() => {
    if (session.activeScript !== script) return;
    tryDecodeWithoutPause();
    if (callRec.active) restoreRecordingDispatch(script);
  }, 0);

  // 侧栏高亮。2026-12-06：从请求详情里点开的（挑战页、瑞数一节的「在「文件」列表里打开它」）没给行：按行上记的脚本找
  for (const el of scriptListEl.children) {
    (el as HTMLElement).classList.remove('active');
  }
  const row = li ?? (Array.from(scriptListEl.children).find((el) => (el as any).__obScript === script) as HTMLElement | undefined);
  if (row) row.classList.add('active');

  // 原始代码：已经格式化过的直接显示格式化结果（原来先渲染一遍原文再渲染格式化结果，大文件要多花一倍时间）；
  // 没有格式化结果时先显示原文，后台格式化
  if (!(script as any)._formatted) {
    const renderRaw = (): void => {
      renderCodeWithLineNumbers(codeOriginal, script.source, { key: script.url + '|orig-raw', origins: lineStartOffsets(script.source) });
      statsOriginal.textContent = formatBytes(script.size);
      applyPauseMark(script, true);
    };
    // 2026-11-30 nhsa：压缩过的大文件一行几百 KB，原文直接排版一次就要半秒以上，格式化结果紧接着又会替换它。
    // 这种文件先显示「正在格式化」，格式化（或失败后的简单格式化）完成再显示；15 秒还没有结果就退回显示原文。
    // 2026-12-05 qcc：不只是大文件。刷新页面后自动选中的 jquery（压缩版，不到 100 KB、一行 8 万多字）原文排版一次就占面板 0.5～0.9 秒
    // （本地同样一行 8.4 万字的压缩代码，画一帧 350～390 ms），随后又被格式化结果替换。有一行超过 HUGE_LINE_CHARS 的就等格式化结果，不论文件大小
    if (longestLine(script.source) > HUGE_LINE_CHARS) {
      codeOriginal.textContent = '正在格式化原始代码…（压缩过的代码，一行很长，格式化完成后显示）';
      statsOriginal.textContent = formatBytes(script.size) + '（格式化中）';
      setTimeout(() => { if (session.activeScript === script && !(script as any)._formatted) renderRaw(); }, 15000);
    } else renderRaw();
  }

  // 异步格式化原始代码（等 sandbox ready）
  if ((script as any)._formatted) {
    renderCodeWithLineNumbers(codeOriginal, (script as any)._formatted, { key: script.url + '|orig', origins: (script as any)._formattedOrigins ?? null }, (script as any)._formattedHl);
    statsOriginal.textContent = `${formatBytes((script as any)._formatted.length)} (已格式化)`;
    applyPauseMark(script, true);
  } else {
    formatOriginal(script);
  }

  // 还原代码
  if (typeof script.recovered === 'string') {
    renderRestoredView(script);
  } else {
    codeRecovered.textContent = viewInFlight.has(script) ? RECOVERED_PENDING : RECOVERED_EMPTY;
    statsRecovered.textContent = '';
    transformCountEl.textContent = '0';
    session.reportAll = []; session.reportView = []; session.reportWindowKey = ''; transformListEl.innerHTML = '';
    btnCopyRecovered.disabled = true;
    setTimeout(() => restoreIfCaptured(script), 0);
  }

  btnRecover.disabled = false;
  btnCopyOriginal.disabled = false;
}

// ── 设置页：清理这个网站的缓存（2026-11-30 用户要求） ──
// 插件为当前网站（location.origin）保存的：脚本列表与还原结果、上次选中的文件；以及这次会话里为它取得的解码值、断点值、请求证据。
// 不动浏览器自己的缓存与 Cookie，也不动其他网站的记录。点两次才执行（第一次只变成「再点一次确认」，4 秒后复原）。
let clearSiteArmed: ReturnType<typeof setTimeout> | null = null;
async function clearSiteCache(): Promise<string> {
  fileHistory.clear();
  shownBefore = null;
  applyScriptFilter();
  const keys = [await getCacheKey(), await lastPickKey(), await loadStoreKey()];
  await chrome.storage.local.remove(keys);
  session.loadStore = null;
  const origin = keys[0].replace('ob_recover_scripts_', '');
  // 这次会话里取得的值与证据
  clearSemanticEvidence();
  evalEvidenceByUrl.clear();
  session.manualPanel?.clearRecords();
  // 还原结果：脚本本身（页面当前加载的）保留，右栏回到未还原；按参数留着的还原视图也不再用
  clearViewCache();
  for (const s of scripts) {
    s.recovered = undefined; s.transforms = undefined; s.stats = undefined;
    for (const k of ['_recoveredOrigins', '_recoveredHl', '_semanticRenames', '_conditionTexts', '_cryptoConstants', '_fixedBindings']) delete (s as any)[k];
  }
  userPicked = false;
  // 2026-12-04：清理后马上按当前页面重新生成——停在断点上就重新分析这一处断点，没停就再试一次不下断点解码（selectScript 里会试）
  session.manualPanel?.rerun();
  if (session.activeScript) { ++session.pickSeq; selectScript(session.activeScript); }
  rtLog('info', '已清理 ' + origin + ' 的插件缓存');
  return '已清理 ' + origin + ' 的插件缓存：保存的脚本与还原结果、上次选中的文件，以及这次取得的解码值、断点值和请求证据。页面当前加载的脚本仍在「文件」列表里，正在按当前页面重新生成（停在断点上时重新分析这一处断点）。';
}
export function wireClearSiteButton(): void {
  btnClearSite?.addEventListener('click', async () => {
    if (!clearSiteArmed) {
      btnClearSite!.textContent = '再点一次确认清理';
      clearSiteArmed = setTimeout(() => { clearSiteArmed = null; btnClearSite!.textContent = CLEAR_SITE_LABEL; }, 4000);
      return;
    }
    clearTimeout(clearSiteArmed);
    clearSiteArmed = null;
    btnClearSite!.textContent = CLEAR_SITE_LABEL;
    btnClearSite!.disabled = true;
    try {
      const msg = await clearSiteCache();
      if (clearSiteMsg) { clearSiteMsg.textContent = msg; clearSiteMsg.hidden = false; }
    } catch (e: any) {
      if (clearSiteMsg) { clearSiteMsg.textContent = '清理失败：' + String(e && e.message ? e.message : e); clearSiteMsg.hidden = false; }
    } finally {
      btnClearSite!.disabled = false;
    }
  });
}
/** 回到断点：断点在别的脚本里就先切回去（切换后会自动标出并滚到断点行） */
export function backToPause(): boolean {
  const pm = session.pauseMark;
  if (!pm) return false;
  const sc = scripts.find((x) => x.url === pm.url && x.source === pm.source);
  if (!sc) return false;
  if (session.activeScript !== sc) selectScriptSoon(sc, scriptLi(sc));
  else applyPauseMark(sc, true);
  return true;
}
export function wasmDataSaltsFor(value: string): Atom[] {
  const mods = session.wasmPanel?.modules() ?? [];
  const out: Atom[] = [];
  const seen = new Set<string>();
  for (const m of mods) {
    const key = m.scriptId + '|' + m.bytes.length;
    let toks = wasmDataTokenCache.get(key);
    if (!toks) {
      try { toks = wasmStringTokens(m.bytes); } catch { toks = []; }
      wasmDataTokenCache.set(key, toks);
      if (wasmDataTokenCache.size > 16) wasmDataTokenCache.delete(wasmDataTokenCache.keys().next().value as string);
    }
    for (const t of toks) {
      if (t === value || seen.has(t) || wasmMemTokens.has(t)) continue;
      seen.add(t);
      out.push({ label: m.name + ' 数据里的串 ' + JSON.stringify(t), text: t, kind: 'salt' });
      if (out.length >= 160) return out;
    }
  }
  return out;
}
/** 2026-11-30：面板里选中的脚本优先分析（排在页面上其他脚本前面） */
function prioritizeActiveAnalysis(): void {
  if (!session.activeScript) return;
  for (const d of discoveredScripts.values()) if (d.url === session.activeScript.url && !d.analyzed) bringAnalysisToFront(d.scriptId);
}
/**
 * 取回分析结果并合并。结果回来时校验脚本身份，避免页面刷新后把旧结果写进新状态。
 */
export async function analyzeAndMerge(script: DiscoveredScript, force: boolean, priority = false): Promise<void> {
  const outcome = await analysisClient.analyze(
    { scriptId: script.scriptId, source: script.source as string, scriptUrl: script.url },
    { force, priority },
  );

  // 陈旧结果：脚本已被重置或被替换，丢弃
  if (discoveredScripts.get(script.scriptId) !== script) return;

  // 同一脚本的结果可能到达两次：点「刷新」时它的普通分析尚未结束，强制分析排在后面，两次都会走到这里。
  // 以最后到达的结果为准：先移除该脚本已合并的候选，避免候选（以及据此布下的断点）重复。
  for (let i = allCandidates.length - 1; i >= 0; i--) {
    if (candidateScript.get(allCandidates[i]) === script) allCandidates.splice(i, 1);
  }
  script.analyzed = false;

  if (outcome.kind === 'error') {
    // Worker 失败 / 超时 / 取消：显式失败，绝不标记为已分析
    script.analysisError = outcome.error;
    // 队列满被拒：记下，空出位置后自动重排（不算真正失败）
    if (outcome.error.startsWith(QUEUE_FULL)) {
      overflowWaiting.set(script.scriptId, script);
      rtLog('info', `脚本 ${script.scriptId} 分析队列已满，空出位置后自动分析`);
      scheduleDecoderList();
      return;
    }
    rtLog('error', `脚本 ${script.scriptId} 分析失败: ${outcome.error}`);
    scheduleDecoderList();
    return;
  }

  const result = outcome.result;
  script.discoveryResult = result;
  if (!script.url && Array.isArray(result?.candidates) && result.candidates.some((c: any) => c.confidence === 'high')) ensureDynamicListed(script);

  // 「已分析」只计成功的分析：解析失败（analyzed: false）记为失败并保留原因，合法的零候选仍算成功
  if (!result.analyzed) {
    script.analyzed = false;
    script.analysisError = result.error ?? '分析失败（未给出原因）';
    rtLog('error', `脚本 ${script.scriptId} 分析失败: ${result.error}`);
    scheduleDecoderList();
    return;
  }

  script.analyzed = true;
  script.analysisError = undefined; // 先到的那次若失败，以这次成功为准
  // 合并候选（沿用原有对象身份，candidateScript 仍在面板侧建立）
  for (const cand of result.candidates) {
    allCandidates.push(cand);
    candidateScript.set(cand, script);
  }

  rtLog('info', `分析完成: ${result.candidates.length} 个候选解码器`);
  scheduleDecoderList();
  // 断点停在这个脚本里、当时还没分析完：现在补上这次暂停的自动解码
  session.manualPanel?.onScriptAnalyzed(script.scriptId);
  // 2026-12-02 不下断点也能解码：分析完的正是选中的脚本
  tryDecodeWithoutPause();
}
/**
 * 刷新：重新分析所有已获取源码的脚本（强制重新分析，仍走同一队列）
 */
export async function refreshDecoderDiscovery(): Promise<void> {
  allCandidates.length = 0;
  scheduleDecoderList();
  for (const script of discoveredScripts.values()) {
    if (script.source) {
      script.analyzed = false;
      script.analysisError = undefined;
      await analyzeAndMerge(script, true);
    }
  }
  scheduleDecoderList();
  rtLog('info', '已刷新解码器发现列表');
}
/** 等一个脚本的静态分析做完（成功或失败），先把它排到分析队列最前面；最多等 limitMs。false：alive() 不再成立 */
export async function waitAnalyzed(d: DiscoveredScript, alive: () => boolean, limitMs = 90_000): Promise<boolean> {
  bringAnalysisToFront(d.scriptId);
  const t0 = Date.now();
  while (!d.analyzed && !d.analysisError && !retiredScriptIds.has(d.scriptId) && Date.now() - t0 < limitMs) {
    await new Promise((res) => setTimeout(res, 300));
    if (!alive()) return false;
  }
  return true;
}
/** 选中脚本在当前文档里对应的调试器脚本（按 URL 与源码；不要求静态分析完成） */
export function liveScriptOf(sc: Script): { d: any | null; why: string } {
  if (session.rtStatus !== 'connected') return { d: null, why: '先点「连接」' };
  const live = [...discoveredScripts.values()].filter((d) => !retiredScriptIds.has(d.scriptId) && d.url === sc.url && d.source === sc.source);
  if (live.length === 1) return { d: live[0], why: '' };
  return { d: null, why: live.length ? '当前文档里有 ' + live.length + ' 个 URL 与源码都相同的脚本，无法确定是哪一个' : '调试器还没在当前文档里看到这个脚本（必要时刷新页面）' };
}
// Phase 4: 应用已验证的替换（断点自动解码后调用）
let applying = false;
/** 正在应用时又要应用的脚本与等着结果的调用（见 applyVerified） */
const applyQueued: { target: Script; waiters: ((s: string) => void)[] }[] = [];
/** 对当前选中的脚本做一次验证、预检和位置级替换，返回结果说明 */
export async function applyVerified(target?: Script): Promise<string> {
  if (!target && !session.activeScript) return '没有选中的脚本，未自动应用';
  // 应用期间用户可能切换脚本：从这里起只使用发起时的脚本（断点处的值：断点所在的脚本）
  const script = target ?? session.activeScript!;
  // 上一次还没完成：原来这次直接不做。2026-12-05 p47-requests-check 的 3conline（时有时无）：选中脚本时页面里先求出 8 个值，
  // 选中时的自动生成（restoreIfCaptured）拿这 8 个值开始应用；还没做完，沙箱补出了 896 个调用，这次自动应用碰上「还没完成」被跳过，
  // 右栏一直只有那 8 个值。现在排在后面：当前这次做完，再按那时的全部取值做一次；同一个脚本排着的只做一次，几处等的拿同一个结果
  if (applying) {
    return new Promise<string>((resolve) => {
      const q = applyQueued.find((x) => x.target === script);
      if (q) q.waiters.push(resolve);
      else applyQueued.push({ target: script, waiters: [resolve] });
    });
  }
  applying = true;
  try {
    // 重新验证并执行 dry-run（不能复用过期结果）
    const tA0 = performance.now();
    const scripts = currentValidationScripts();
    const { dry: dryRunResult } = await validateAndDryRun(allCaptures(), scripts);
    const tA1 = performance.now();
    const tA2 = tA1;

    // script.scriptId 按 URL 回填，存在竞态，页面刷新后也会过期：这里在当前有效的已发现脚本里按 URL + 源码完全相等重新解析，恰好命中一个才继续，否则不做任何替换
    const resolvedScripts = scripts.filter((s) => s.url === script.url && s.source === script.source);
    if (resolvedScripts.length !== 1) {
      return resolvedScripts.length === 0
        ? '当前选中的脚本没有对应的运行时脚本（URL 与源码都相同的已发现脚本）：可能还没点「连接」、页面已刷新，或脚本内容与运行时不一致。不做任何替换，请点「连接」并刷新页面后重试。'
        : `当前选中的脚本对应 ${resolvedScripts.length} 个运行时脚本（URL 与源码都相同），无法唯一确定，不做任何替换。`;
    }
    script.scriptId = resolvedScripts[0].scriptId;
    script.startLine = resolvedScripts[0].startLine;
    script.startColumn = resolvedScripts[0].startColumn;

    // 找到当前脚本对应的候选
    const scriptCandidates = dryRunResult.candidates.filter((c) => c.scriptId === script.scriptId);
    const scriptRejections = dryRunResult.rejections.filter((r) => r.scriptId === script.scriptId);

    if (scriptCandidates.length === 0) {
      const lines: string[] = [`当前脚本没有可替换的候选（${scriptRejections.length} 个被拒绝）`];
      if (scriptRejections.length > 0) {
        lines.push('');
        lines.push('拒绝原因：');
        const reasonCounts = new Map<string, number>();
        for (const r of scriptRejections) {
          for (const reason of r.reasons) {
            reasonCounts.set(reason.code, (reasonCounts.get(reason.code) || 0) + 1);
          }
        }
        for (const [code, count] of reasonCounts.entries()) {
          lines.push(`  ${code}: ${count} 项`);
        }
      }
      return lines.join('\n');
    }

    // 准备 ValidationScript
    const validationScript = {
      scriptId: script.scriptId,
      source: script.source,
      url: script.url,
      startLine: script.startLine,
      startColumn: script.startColumn,
    };

    // 同一份还原视图：位置级替换与静态化简一起从原文重新计算（与「还原」按钮结果相同）
    const { view } = await refreshRestoredView(script, { script: validationScript, dry: dryRunResult, note: '' });
    rtLog('info', '应用耗时：验证与预检 ' + Math.round(tA1 - tA0) + 'ms（Worker 里），还原视图与渲染 ' + Math.round(performance.now() - tA2) + 'ms');
    const result = view.runtime;

    // 显示替换报告
    const lines: string[] = [
      `✅ Phase 4 位置级替换完成`,
      `脚本: ${shortUrl(script.url)} [${script.scriptId}]${session.activeScript === script ? '' : '（当前预览的是其他脚本）'}`,
      ``,
      `替换数量: ${result.applied.length} / ${scriptCandidates.length}`,
      `拒绝数量: ${result.rejected.length}`,
      ``,
    ];

    if (result.applied.length > 0) {
      lines.push('已替换：');
      for (const a of result.applied.slice(0, 10)) {
        lines.push(`  ${fmtPos(a.position)}: ${a.original} → ${a.replaced}`);
      }
      if (result.applied.length > 10) {
        lines.push(`  …还有 ${result.applied.length - 10} 处替换`);
      }
      lines.push('');
    }

    if (result.rejected.length > 0) {
      lines.push('拒绝原因：');
      const reasonCounts = new Map<string, number>();
      for (const r of result.rejected) {
        for (const reason of r.reasons) {
          reasonCounts.set(reason.code, (reasonCounts.get(reason.code) || 0) + 1);
        }
      }
      for (const [code, count] of reasonCounts.entries()) {
        lines.push(`  ${code}: ${count} 项`);
      }
      lines.push('');
      lines.push('被拒绝的调用（前5个）：');
      for (const r of result.rejected.slice(0, 5)) {
        const reason = r.reasons[0];
        lines.push(`  ${fmtPos(r.position)}: ${r.callText} — ${reason?.message || reason?.code}`);
      }
    }

    lines.push('');
    lines.push('注意：原始源码保持不变，替换结果仅用于查看和复制。');

    setStatus(`✅ 已替换 ${result.applied.length} 处`);
    saveScriptsToCache();
    return lines.join('\n');
  } catch (e: any) {
    setStatus(`❌ Phase 4 替换失败: ${e?.message ?? e}`);
    return `应用替换失败：${e?.message ?? e}`;
  } finally {
    applying = false;
    // 排着的下一个（同步发起，中间不会插进别的）
    const next = applyQueued.shift();
    if (next) {
      const done = (s: string): void => { for (const w of next.waiters) w(s); };
      applyVerified(next.target).then(done, (e: any) => done(`应用替换失败：${e?.message ?? e}`));
    }
  }
}
