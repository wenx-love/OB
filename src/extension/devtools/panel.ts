/**
 * OB-Recover DevTools Panel
 *
 * 脚本捕获：chrome.devtools.network.onRequestFinished
 * 还原引擎：通过 MessageChannel 调用 sandbox iframe 内的 recover()
 * 展示：左侧脚本列表 + 右侧原始/还原双栏对比 + 底部转换报告
 * Phase 2: 自动发现 OB 解码函数（通过 CDP Debugger.scriptParsed）
 */
import { type CandidateDecoder, type DiscoveryResult } from '../../core/decoder-discovery.js';
import { codeRendered, activeBraces, refreshBraceHighlight, revealLine, foldState, allSelectedPane, paneSelection, paneCodeText, refreshGutterMarks, paneRanges, paneLineAt, chunkFilled, paneRow, paneFilledRow, paneLineCount } from './code-reading.js';
import { parseCode } from '../../core/parser.js';
import { parseStruct, arrayNeedsRows, structLines, structSummary, type StructParts } from './object-preview.js';
import './layout.js';
import type { DecoderCapture } from '../debugger/capture-types.js';
import { validateCaptures, type ValidationScript } from '../../core/capture-validation.js';
import { dryRunReplacements } from '../../core/replacement-dryrun.js';
import type { RestoredView } from '../../core/restored-view.js';
import { initManualPanel, type ManualPanel, type ClosureFn, type PromiseResult, type ResultPart } from './manual-panel.js';
import type { FinishOutcome } from '../debugger/finish-call.js';
import { initVmPanel } from './vm-panel.js';
import { initWasmPanel } from './wasm-panel.js';
import { recGoneOf, type RecGone } from './rec-gone.js';
import { buildCallReader } from '../../core/vm-trace.js';
import { getScriptAst } from '../../core/capture-validation.js';
import { FN_SOURCE_MAX } from '../debugger/capture-types.js';
import { lineStartOffsets } from '../../core/generator.js';
import { highlightLines, highlightLinesFrom, unpackState, CODE_CHUNK_ROWS, HIGHLIGHT_MAX_LINES, HIGHLIGHT_START } from './highlight.js';
import { startDrag } from './drag-shield.js';
import { FileHistory, mountHistory, scriptResource, sourceText } from './file-history.js';
import { recordFieldObservations, observedConstantFields, fieldValueText, type FieldObservation, type ObservedField } from '../../core/observed-fields.js';
import type { LoadStability } from '../../core/restored-view.js';
import type { GlobalValue, GlobalValueKind } from '../../core/page-globals.js';
import { mapRange } from '../../core/pos-map.js';
import { planFunctionExport, buildExportFile, buildExportCheck, missingExternals, exportFileName, BYTES_KEY, pageJsonExpression, type ExportValues, type ExportCase, type ExportExternal } from '../../core/function-export.js';
import { extractWireFields, requestLabel, matchPauseValues, planSemanticNames, type ResolvedPauseValue, type WireField, type NameEvidence, type StructuralItem } from '../../core/semantic-names.js';
import { fieldShapes, type FieldWriter, type RelatedWriter, type StackOffset, type WantedTarget } from '../../core/field-writers.js';
import type { ViewGain } from '../../core/view-gain.js';
import { standardVectorMatch, findingNote, type CryptoFinding } from '../../core/crypto-detect.js';
import { valueShape, digestsOfSize, requestAtoms, variantsFromFindings, variantMatches, jwtKeyAmong, keyLike, type Atom, type DigestKind } from '../../core/field-verdict.js';
import { uuidFits, uuidLayoutAfter, uuidLayoutText, uuidHowText, uuidKindText, uuidTitle, type UuidSource, type UuidGen, type UuidLayout } from '../../core/uuid-detect.js';
import { splitSecretFields, classifyFields, FIELD_KINDS, SECRET_GROUPS, groupOf, secretTag, jsonpCallback, jsonpParts } from '../../core/request-secrets.js';
import { openEnvelope, couldBeEnvelope, base64Tables, envelopeFieldShape } from '../../core/value-envelope.js';
import { classifyPayload, readablePlain, sha256Hex, type DecryptCandidate, type OutsideRef } from '../../core/response-decode.js';
import { isBinaryString, latin1Bytes, bytesString, base64ToBytes, hexDump, knownBinaryFormat, utf8TextOf, binaryFacts, bytesArgCode } from '../../core/binary-payload.js';
import { bodyFacts, rsaKeyFor, sameBytesWritten, type BodyFacts, type RsaModulus } from '../../core/body-facts.js';
import { rsaPublicPem } from '../../core/rsa-key.js';
import type { CryptoVectorResult } from '../../core/restored-view.js';
import { closureProbes, type DecryptSite } from '../../core/decrypt-sites.js';
import type { ChainResult, ChainRow } from '../../core/call-chain.js';
import { readsTarget, type HashCallSite } from '../../core/hash-place.js';
import type { BigCall, RsaVerdict } from '../../core/rsa-check.js';
import { parseSm2Cipher, sm2PointHex, type Sm2Cipher, type Sm2Verified, type Sm2KeySpot, type Sm2KeyUse, type Sm2SignMatch } from '../../core/sm2.js';
import { describeHit, cipherName, sourcesFromPage, encodingFacts, decodeOnly, PAGE_SECRETS_FN, type SecretSource, type CipherHit } from '../../core/cipher-search.js';
import type { RecordedCall, CallSearch, CallMatch, CallValue, TextPart, TraceFn, ComputedHeaderWrite, ValueAssign, ValueFlow, ValueReturn, ValuePass } from '../../core/crypto-calls.js';
import { subtleMatch, type SubtleHit } from '../../core/subtle-match.js';
import { longText, sameLong, type LongText } from '../../core/long-text.js';
import type { KeyUses } from '../../core/key-uses.js';
import { bytesForms, BINARY_OUTPUT } from '../../core/crypto-calls.js';
import { standardReproCode, reproName, classifyMissing, nodeReproFile, iv8ReproFile, libraryCallOf, libraryCallCode, recordedReturn, waitsForOthers, DOUBT } from '../../core/repro-code.js';
import { sameData, type CipherCall, type PageResult } from '../../core/cipher-call.js';
import { alsoText, cipherCallCode } from '../../core/cipher-code.js';
import type { SelectionRequest } from '../../core/selection-eval.js';
import { verifyPipeline, stepsOf, stepLines, type IrNode, type IrSample, type IrVerdict } from '../../core/algorithm-ir.js';
import { pageFromSearch, ruleLiterals, ruleVariants, worthSearchAgain, searchBudgetMs, type DigestVariant, type SearchResult } from '../../core/pipeline-search.js';
import { envelopePipeline } from '../../core/algorithm-synthesis.js';
import { settleByBtoa, settleRuleByBtoa, markSeen } from '../../core/btoa-settle.js';
import { settleByCode, mayReplaceBtoa, type WrittenExpr } from '../../core/btoa-source.js';
import { pythonCode, fetchCode, copyHeaders, responseIsJson, type CopyRequestIn } from '../../core/request-code.js';
import { pipelineFromCall, pipelineFromMatch, pipelineFormula, type DigestStd } from '../../core/digest-pipeline.js';
import type { DigestCall } from '../../core/digest-inputs.js';
import { applyPage, findRule, keepKnown, parseRules, putRule, rollback, samePipeline, sameScripts, scriptHash, setEnabled, ruleRun, type PageInput, type RuleRun, type RuleScript, type SiteRule } from '../../core/site-rules.js';
import { pieceOfReturn, pieceText, textPiece, bytesLabelText } from '../../core/param-chain.js';
import { exportedFunctions, functionExpr, evalExpr, exprText, functionJs, wasmCallGraph, dataHasText, type WExpr, type WasmFunc } from '../../core/wasm-code.js';
import { envelopeMaybe, envelopeText, seenText, type XorEnvelope, type EnvelopeSample, type EnvelopeRole, type HiddenString, type SeenPair, type SeenText } from '../../core/xor-envelope.js';
import type { EnvelopeWriter } from '../../core/envelope-writer.js';
import type { RecordScan, RsaOpened, XorLead } from '../../core/local-analysis.js';
import { glueImportUses, glueExportCalls, wasmBuilders, webpackModuleAt, type WasmBuilder, type GlueCall } from '../../core/wasm-glue.js';
import { wasmFrameUrl } from '../debugger/wasm-frames.js';
import { describeCall, type ProcCall } from '../../core/call-process.js';
import { runLocalJob, type VmInterpreterSpot, type LocalJob, type SitesResult, type CipherResult, type CryptoResult, type DigestResult, type FnAt, type RelatedResult, type FieldScan, type ExportStatic } from '../../core/local-analysis.js';
import { nodeDecryptCode } from '../../core/cipher-export.js';
import { valueLifecycle, neverChanged, sharedBlock, msTimestampParam, expiryText, type SharedBlock } from '../../core/value-history.js';
import { challengeFacts, lastEntryCall, type ChallengeFacts } from '../../core/challenge-page.js';
import { buildRound, type ChallengeRoundMeta, type RoundBundle, type RoundSample, type RoundStage2, type Stage2Script } from '../../core/ruishu-round.js';
import { observedRequest, type ObservedRequest } from '../../core/observed-request.js';
import { sampleOf } from '../../core/round-samples.js';
import { utf8Text } from '../../core/multipart.js';
import { ROUND_FILE, ONE_PAGE, PAGE_CAP_COUNT, PAGE_CAP_BYTES, STAGE2_CAP_COUNT, STAGE2_CAP_BYTES } from '../../core/round-target.js';
import { noHash } from '../../core/html-tags.js';
import { riverRoundOf, riverSteps, cookiePairOf, guardValue, type RiverPage, type RiverRound, type RiverStep } from './river-rounds.js';
import { DecoderAnalysisClient, QUEUE_FULL, type AnalysisTaskInfo } from './decoder-analysis-client.js';
import { panelBudget, PANEL_WORKER_LIMIT, setBudgetLog, estimateBytes, sourceChars, ANALYSIS_BYTES_PER_CHAR, LOCAL_BYTES_PER_CHAR, VIEW_BYTES_PER_CHAR, type BudgetSlot } from './worker-budget.js';
import { plainJson, candidatesKey } from '../../core/view-key.js';
import { plainFieldWrite, escapedFieldWrite, definesGlobalIn } from '../../core/escaped-names.js';

interface Script {
  url: string;
  source: string;
  size: number;
  recovered?: string;
  transforms?: any[];
  stats?: any;
  // Phase 4: 位置级替换需要的字段
  scriptId?: string;
  startLine?: number;
  startColumn?: number;
}

// Phase 2: Decoder Discovery 状态
const discoveredScripts = new Map<string, DiscoveredScript>();
const allCandidates: CandidateDecoder[] = [];
// Phase 3: 候选 -> 所属脚本（计算捕获计划需要 scriptId、url、源码）
const candidateScript = new WeakMap<CandidateDecoder, DiscoveredScript>();

// Phase 4.7 性能修复：静态分析在 Worker 里执行，面板主线程只做记账与渲染。
// 分析函数本身未变（同一个 discoverDecoders），只是换了执行线程。
// 每个 scriptId 最近一次分析任务（请求编号、源码版本、状态、耗时），说明「分析还没完成」时给出当前状态
const latestAnalysisTask = new Map<string, AnalysisTaskInfo>();
// 2026-12-07 内存预算（worker-budget.ts）：面板和它的 Worker 合用 4 GB。一个 4.7 MB 脚本的页面上点加密字段，
// 这个 Worker 分析完留下的 870 MB 垃圾闲着不回收，和找写入位置、解码、核对加密方式的几个 Worker 叠到 3.2～3.6 GB，再多一点面板就不回应。
// 所以：每个任务按源码大小报一个估计值，放行了才开始；别的活放不下时这个 Worker 闲着就关掉；队列空了几秒也关（下一个任务来了再开）
const ANALYSIS_IDLE_MS = 5000;
const analysisSlot: BudgetSlot = panelBudget.open('分析脚本的 Worker', () => analysisClient.dropIdleWorker());
const analysisClient = new DecoderAnalysisClient({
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
setBudgetLog((text) => rtLog('info', text));
/**
 * 2026-12-01 jianyu360：页面上的脚本超过队列上限（64）时，多出来的被拒（「分析队列已满」）后再也没人分析。
 * 记在这里，按发现顺序，队列空出位置就重排
 */
const overflowWaiting = new Map<string, DiscoveredScript>();
/**
 * 2026-12-01 用户：「不单单是这个网站，如果类似的网站呢」。反调试、定时 eval 会反复生成内容完全相同的匿名脚本（可能超过 500 字符，后台按长度跳不过）。
 * 匿名脚本按内容只自动分析第一段；同样内容的后几段记下不排队，选中或断点停在里面时再按优先分析（bringAnalysisToFront）
 */
const anonSourceFirst = new Map<string, string>();
let anonDuplicates = 0;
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
function bringAnalysisToFront(scriptId: string): boolean {
  if (analysisClient.prioritize(scriptId, true) || analysisClient.isRunning(scriptId)) return true;
  const d = discoveredScripts.get(scriptId);
  if (!d || d.analyzed || !d.source) return false;
  overflowWaiting.delete(scriptId);
  d.analysisError = undefined;
  void analyzeAndMerge(d, false, true);
  return true;
}

const fileHistory = new FileHistory();
const scripts: Script[] = [];
let activeScript: Script | null = null;

// ── 脚本缓存 ──

async function getCacheKey(): Promise<string> {
  return new Promise<string>((resolve) => {
    chrome.devtools.inspectedWindow.eval('location.origin', (result: any, exInfo: any) => {
      resolve('ob_recover_scripts_' + (exInfo?.isException ? 'unknown' : (result || 'unknown')));
    });
  });
}

// 2026-11-29 用户要求：同一个网站再打开插件时，自动选中上次分析的文件（不再总是第一个）。
// 只记用户亲手点选的文件（自动选中的第一个不算），按网站（location.origin）分别记。
let userPicked = false;
/** 调试器暂停时，调用栈顶所在的脚本编号（没暂停时为 null；addScript 用，声明在它前面） */
let rtPausedScriptId: string | null = null;
/**
 * 2026-12-04 用户（mashangpa）：「这次的调用栈上没有是什么意思」。这次页面加载里每次暂停时调用栈上的位置与时间：
 * 字段溯源用它说明「发这次请求之前，断点停在过这个函数里」（请求拦截器这类回调发请求时已经返回，调用栈上看不到）
 */
const pauseTrail: { time: number; frames: { scriptId: string; lineNumber: number; columnNumber: number }[] }[] = [];
async function lastPickKey(): Promise<string> {
  return (await getCacheKey()).replace('ob_recover_scripts_', 'ob_recover_last_pick_');
}
async function rememberPick(url: string): Promise<void> {
  try { await chrome.storage.local.set({ [await lastPickKey()]: { url, ts: Date.now() } }); } catch { /* 存不下也不影响使用 */ }
}
async function lastPickedUrl(): Promise<string | null> {
  try {
    const key = await lastPickKey();
    const v = (await chrome.storage.local.get(key))[key];
    return v && typeof v.url === 'string' ? v.url : null;
  } catch { return null; }
}
/** 一行超过这么多字符就算「压缩过的长行」：原文排版很慢，等格式化结果 */
const HUGE_LINE_CHARS = 20_000;
function longestLine(text: string): number {
  let max = 0;
  let from = 0;
  for (;;) {
    const i = text.indexOf('\n', from);
    const end = i < 0 ? text.length : i;
    if (end - from > max) max = end - from;
    if (i < 0) return max;
    from = i + 1;
  }
}
/** 超过这个大小的脚本：点了先显示「正在加载」，下一帧再渲染（2026-11-30 用户：「点击什么立刻响应，内容可以是正在加载」） */
const DEFER_SELECT_BYTES = 500_000;
let pickSeq = 0;
function pickScript(script: Script, li?: HTMLElement): void {
  userPicked = true;
  if (script.url) void rememberPick(script.url);
  selectScriptSoon(script, li);
}
function selectScriptSoon(script: Script, li?: HTMLElement): void {
  if (script.size <= DEFER_SELECT_BYTES) { ++pickSeq; selectScript(script, li); return; }
  const seq = ++pickSeq;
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
    if (seq !== pickSeq) return;
    selectScript(script, li);
    if (seq === pickSeq) setStatus(shortUrl(script.url) + '（' + formatBytes(script.size) + '）');
  };
  requestAnimationFrame(() => setTimeout(go, 0));
  setTimeout(go, 120);
}
/** 新捕获到的脚本正是这个网站上次分析的文件，而用户这次还没点选过：自动选中它 */
async function restoreLastPick(script: Script, li: HTMLElement): Promise<void> {
  if (userPicked || activeScript === script) return;
  const url = await lastPickedUrl();
  if (url && url === script.url && !userPicked && scripts.includes(script)) {
    selectScriptSoon(script, li);
    setStatus('已选中这个网站上次分析的文件：' + shortUrl(url));
  }
}

/**
 * 2026-11-30 nhsa：每次选脚本、重算都把 3.4 MB 源码、4 MB 还原结果和 14 万条转换记录写进 chrome.storage（主线程序列化，
 * 而且超过 10 MB 的默认上限）。大脚本只存源码，还原结果与转换记录不存（重新打开时点「还原」或下一次断点重新生成）；同一秒内多次只写一次
 */
const CACHE_MAX_RECOVERED_CHARS = 1_000_000;
const CACHE_MAX_TRANSFORMS = 5000;
let saveCacheTimer: number | null = null;
function saveScriptsToCache(): Promise<void> {
  if (saveCacheTimer !== null) return Promise.resolve();
  return new Promise((resolve) => {
    saveCacheTimer = window.setTimeout(() => { saveCacheTimer = null; saveScriptsToCacheNow().catch(() => { /* 存不下不影响使用 */ }).finally(resolve); }, 1000);
  });
}
async function saveScriptsToCacheNow(): Promise<void> {
  const epoch = pageLoadId;
  const key = await getCacheKey();
  if (epoch !== pageLoadId || !documentIdentity) return;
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
      timeOrigin: documentIdentity.timeOrigin,
      tabId: inspectedTabId,
      lastSelectedUrl: activeScript?.url || null,
      ts: Date.now(),
    },
  });
}

async function loadScriptsFromCache(): Promise<boolean> {
  const epoch = pageLoadId;
  const key = await getCacheKey();
  const result = await chrome.storage.local.get(key);
  const cached = result[key];
  if (epoch !== pageLoadId || scripts.length || !documentIdentity ||
      cached?.timeOrigin !== documentIdentity.timeOrigin || cached.tabId !== inspectedTabId) return false;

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
  if (epoch !== pageLoadId || userPicked) return false;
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

// DOM
const scriptListEl = document.getElementById('script-list') as HTMLUListElement;
const scriptCountEl = document.getElementById('script-count') as HTMLSpanElement;

// ── 2026-12-02 用户：「文件可以搜索，搜索框放在文件这两个字的右边」──
// 按文件地址（列表项的 title，动态脚本是「VM 编号（动态执行）」）搜，不分大小写，空格分开的几个词都要出现；
// 搜索时数量显示成「匹配 / 全部」；新加进列表的文件同样按当前的词过滤（用户：不需要快捷键）
const scriptSearchEl = document.getElementById('script-search') as HTMLInputElement | null;
const scriptEmptyEl = document.createElement('div');
scriptEmptyEl.className = 'script-empty';
scriptEmptyEl.textContent = '没有匹配的文件';
scriptEmptyEl.hidden = true;
scriptListEl.after(scriptEmptyEl);
const showHistory = mountHistory(scriptListEl, shortUrl);
function scriptMatches(li: HTMLElement, words: string[]): boolean {
  const hay = ((li.title || '') + ' ' + (li.textContent || '')).toLowerCase();
  return words.every((w) => hay.includes(w));
}
function applyScriptFilter(): void {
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
scriptSearchEl?.addEventListener('input', applyScriptFilter);
// 列表在别处增删（抓到新脚本、页面刷新清空、从缓存恢复）：重新按当前的词过滤，数量跟着改
new MutationObserver(() => applyScriptFilter()).observe(scriptListEl, { childList: true });
const btnRecover = document.getElementById('btn-recover') as HTMLButtonElement;
const btnCopyOriginal = document.getElementById('btn-copy-original') as HTMLButtonElement;
const btnCopyRecovered = document.getElementById('btn-copy-recovered') as HTMLButtonElement;
const statusEl = document.getElementById('status') as HTMLSpanElement;
const codeOriginal = document.getElementById('code-original') as HTMLPreElement;
const codeRecovered = document.getElementById('code-recovered') as HTMLPreElement;
// 右栏收起的长字符串（tk-long）：点一下展开 / 收起；拖选文字时不切换
codeRecovered.addEventListener('click', (e) => {
  const el = (e.target as Element | null)?.closest?.('.tk-long');
  if (!el || e.button !== 0) return;
  const sel = window.getSelection();
  if (sel && !sel.isCollapsed) return;
  el.classList.toggle('open');
});
const statsOriginal = document.getElementById('stats-original') as HTMLSpanElement;
const statsRecovered = document.getElementById('stats-recovered') as HTMLSpanElement;
const transformCountEl = document.getElementById('transform-count') as HTMLSpanElement;
const transformListEl = document.getElementById('transform-list') as HTMLDivElement;

// Sandbox
const sandboxEl = document.createElement('iframe');
sandboxEl.style.display = 'none';
sandboxEl.src = 'sandbox.html';
document.body.appendChild(sandboxEl);

let sandboxReady = false;
/**
 * 2026-12-01：沙箱页加载好之前发过去的请求会丢（它还没开始听消息），面板会一直「处理中」到 5 分钟超时。
 * 验收里两次「第一次点还原右栏没出来」就是这个：刚打开面板、机器忙时点「还原」。所有请求等它报告就绪再发
 */
let sandboxReadyResolve: () => void = () => {};
const sandboxReadyP = new Promise<void>((r) => { sandboxReadyResolve = r; });
window.addEventListener('message', (e) => {
  if (e.data && e.data.type === 'sandbox-ready' && e.source === sandboxEl.contentWindow) {
    sandboxReady = true;
    sandboxReadyResolve();
    setStatus('就绪');
  }
});

// ── 脚本捕获 ──

// 2026-11-28（L1 j-20261128-04）：onNavigated 在同一文档内的地址变化（history.pushState、hash）也会触发，
// 而 qccqcc 的「下一页」正是 pushState。文档和脚本都没变，旧代码却清空了列表和选中，运行器因此在面板内预检之前停止。
// 现在先读被检查页面的文档身份（performance.timeOrigin 与 location.href）。只有读取成功、location.href 等于 onNavigated 报告的新地址、
// 并且 timeOrigin 等于记录值时，才算同一文档、保留列表；其余情况（读不到、读到旧文档、timeOrigin 不同）一律按新文档清空。
// 只在初始化与导航时更新身份，避免旧文档的响应回调把新文档身份提前写进旧列表。
// 判定是异步的：判定完成之前到达的脚本先排在 navGate 之后，免得新文档的同 URL 脚本被当作旧列表里的重复项丢掉。
interface DocIdentity { timeOrigin: number; href: string }
let documentIdentity: DocIdentity | null = null;
let navGate: Promise<void> = Promise.resolve();
/** 上一次 onNavigated 报告的地址（判断是否只改了 # 后面） */
let lastNavUrl: string | null = null;
/** onNavigated 已经报告、还没处理完的地址（按报告顺序） */
const navPending: string[] = [];
const navLog: Array<{ at: number; url: string; read: DocIdentity | null; recorded: DocIdentity | null; decision: 'same-document' | 'new-document' }> = [];
function readDocumentIdentity(): Promise<DocIdentity | null> {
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
function resetForNewDocument(): void {
  // 新的一次页面加载：跨加载比较定值用新的编号（之前加载里记下的哈希保留在存储里）
  pageLoadId = randomId();
  ++pickSeq;
  pauseTrail.length = 0;
  clearSemanticEvidence();
  scripts.length = 0;
  activeScript = null;
  userPicked = false;
  scriptListEl.innerHTML = '';
  scriptCountEl.textContent = '0';
  applyScriptFilter();
  codeOriginal.textContent = '';
  codeRecovered.textContent = '';
  setStatus('页面已刷新，等待脚本...');
}

// 补收面板启动前已加载的资源。不遍历 HAR，避免把 Network 保留的跨文档请求当作当前脚本。
function getFileContent(entry: any): Promise<string | null> {
  return new Promise(resolve => {
    try {
      entry.getContent((body: unknown, encoding?: string) => resolve(sourceText(body, encoding)));
    } catch { resolve(null); }
  });
}

function readFileContent(entry: any, url: string, epoch: string, requestBody?: Promise<string | null>): void {
  if (epoch !== pageLoadId || scripts.some(s => s.url === url)) return;
  const file = fileHistory.note(url);
  void (requestBody ?? getFileContent(entry)).then(async source => {
    if (!source) return;
    await navGate;
    if (epoch !== pageLoadId) {
      // Request 按请求取正文，Resource 可能按 URL 取到新版本，后者过期就丢弃。
      if (requestBody && fileHistory.late(file, source)) applyScriptFilter();
    } else if (!scripts.some(s => s.url === url)) addScript(url, source);
  });
}

function collectCurrentResources(): void {
  const epoch = pageLoadId;
  inspectedWindow.getResources?.((resources: any[]) => {
    void navGate.then(() => {
      if (epoch !== pageLoadId) return;
      for (const r of resources ?? []) {
        if (scriptResource(r.url, r.type)) readFileContent(r, r.url, epoch);
      }
    });
  });
}

if (chrome.devtools?.network) {
  navGate = readDocumentIdentity().then(id => { documentIdentity = id; });
  chrome.devtools.network.onRequestFinished.addListener((request: any) => {
    recordWireRequest(request);
    const url = request.request.url;
    const mime = request.response?.content?.mimeType || '';
    const isJS = mime.includes('javascript') || mime.includes('ecmascript') || scriptResource(url);
    if (!isJS) return;
    // 中间页可能立即跳转。先向 DevTools 取本次响应，归属与显示仍等待导航判定。
    const body = getFileContent(request);
    navGate.then(() => {
      if (documentIdentity && Date.parse(request.startedDateTime) + 1 < documentIdentity.timeOrigin) return;
      readFileContent(request, url, pageLoadId, body);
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
      const recorded = documentIdentity;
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
        documentIdentity = now;
        setStatus('同一文档内的地址变化（pushState 或 hash），「文件」列表保留');
        return;
      }
      fileHistory.archive(previousUrl, url, scripts);
      documentIdentity = now && noHash(now.href) === noHash(url) ? now : null;
      resetForNewDocument();
      collectCurrentResources();
      // 2026-12-06 同花顺：挑战页重新打开同一页面后，它加载的脚本（返回时存下了源码）放回列表
      listChallengeScripts();
    });
  });
}

function addScript(url: string, source: string, dynamicId?: string, labelText?: string): Script {
  const script: Script = { url, source, size: source.length, ...(dynamicId ? { scriptId: dynamicId } : {}) };
  scripts.push(script);
  scanAheadSoon();
  scriptCountEl.textContent = String(scripts.length);

  const li = document.createElement('li');
  // 2026-12-01 政采云：eval / new Function 动态执行的脚本没有地址，按 DevTools 的叫法显示成 VM 编号
  const label = labelText ?? (url ? shortUrl(url) : 'VM' + (dynamicId ?? '?') + '（动态执行）');
  li.innerHTML = `<span class="script-name">${esc(label)}</span><span class="script-size">${formatBytes(source.length)}</span>`;
  li.title = url || label;
  (li as any).__obScript = script;
  li.addEventListener('click', () => pickScript(script, li));
  scriptListEl.appendChild(li);

  // 第一个捕获到的脚本自动选中；大文件与手动点选一样先显示「正在加载」再渲染
  if (scripts.length === 1) selectScriptSoon(script, li);
  // 2026-12-04 DeepSeek 复核观察项（复现到了）：页面刷新的清理偶尔在断点选中 app.js 之后才到，列表清空重建，
  // 「第一个加进来的自动选中」选了 other.js。调试器正停在这个脚本里：选中它（断点位置优先于第一个文件、上次看的文件）
  if (rtPausedScriptId && activeScript !== script) {
    const d = discoveredScripts.get(rtPausedScriptId);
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
function pausedScriptListed(scriptId: string): Script | null {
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
/** 后台没取源码的小匿名脚本（script-parsed 报的）：同样内容（CDP 的哈希）只记最新的一个 */
const tinyParsed = new Map<string, { scriptId: string; length: number }>();
const TINY_PARSED_MAX = 4000;
/** 一次最多向后台要几个小匿名脚本的源码 */
const TINY_FETCH_MAX = 200;
/** 向后台要来的小匿名脚本的源码（还没记成调试器看到的脚本；加进列表时才记） */
const tinySource = new Map<string, string>();
/** 要过源码的小匿名脚本（要不到的不再要） */
const tinyTried = new Set<string>();
/** 没有地址的脚本的 CDP 哈希：记录加密调用时在 eval 出来的脚本里按哈希下断点（同样的代码再 eval 一次也停得到） */
const cdpHashOf = new Map<string, string>();
const CDP_HASH_MAX = 20000;
/** 不在列表里的脚本一次最多看几个、一共多少字符 */
const UNLISTED_MAX = 300;
const UNLISTED_CHARS = 20_000_000;
/** 不在列表里的脚本：按调试器的脚本编号给同一个 Script 对象（还没加进列表，adoptScript 加进去） */
const unlistedObj = new Map<string, Script>();
const unlistedIdOf = new WeakMap<Script, string>();
/** 2026-12-15：这次加载解析过的脚本地址，和这次加载从什么时候开始（页面重置时清空、重记）：记录着的函数所在的脚本这个页面有没有加载（rec-gone.ts） */
const docUrls = new Set<string>();
let docStartedAt = 0;
function noteScriptParsed(info: ScriptParsedInfo): void {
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
function forgetUnlisted(): void {
  tinyParsed.clear();
  tinySource.clear();
  tinyTried.clear();
  cdpHashOf.clear();
  unlistedObj.clear();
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
  if (retiredScriptIds.has(scriptId) || rtStatus !== 'connected' || tinyTried.has(scriptId)) return null;
  tinyTried.add(scriptId);
  const epoch = pageLoadId;
  const src = await fetchScriptSource(scriptId);
  if (!src || epoch !== pageLoadId || retiredScriptIds.has(scriptId)) return null;
  tinySource.set(scriptId, src);
  return src;
}
/** 后台没取源码的小匿名脚本：新的先要，最多 TINY_FETCH_MAX 个（同样内容的只要一个）。false：用户已经点了别的 */
async function fetchTinyScripts(alive: () => boolean): Promise<boolean> {
  const todo = [...tinyParsed.values()].reverse().filter((x) => !discoveredScripts.has(x.scriptId) && !tinySource.has(x.scriptId) && !tinyTried.has(x.scriptId)).slice(0, TINY_FETCH_MAX);
  for (let i = 0; i < todo.length; i += 6) {
    await Promise.all(todo.slice(i, i + 6).map((x) => tinySourceOf(x.scriptId)));
    if (!alive()) return false;
  }
  return true;
}
const isInlineDiscovered = (d: DiscoveredScript): boolean => !!d.url && ((d.startLine ?? 0) > 0 || (d.startColumn ?? 0) > 0);
function unlistedScriptOf(id: string, url: string, src: string, startLine: number, startColumn: number): Script {
  const kept = unlistedObj.get(id);
  if (kept && kept.source === src) return kept;
  const inline = !!url && (startLine > 0 || startColumn > 0);
  const sc: Script = { url, source: src, size: src.length, ...(url ? {} : { scriptId: id }), ...(inline ? { startLine, startColumn } : {}) };
  unlistedObj.set(id, sc);
  unlistedIdOf.set(sc, id);
  return sc;
}
/**
 * 不在列表里、有源码的页面脚本：页面 HTML 里的内联脚本、eval / new Function 生成的（新的在前）。内容相同的只给一个。
 * similar：只差几个字面量的 eval 脚本（每次调用都 eval 一次的库）按长度和开头当成同一个，只给最新的
 */
function unlistedScripts(similar = false): Script[] {
  const out: Script[] = [];
  const seen = new Set<string>();
  // 这些脚本要在面板主线程上用正则粗筛：最多 UNLISTED_MAX 个、一共 UNLISTED_CHARS 个字符（新的在前）
  let chars = 0;
  const take = (id: string, url: string, src: string, startLine: number, startColumn: number): void => {
    if (out.length >= UNLISTED_MAX || chars + src.length > UNLISTED_CHARS) return;
    if (!src || src.length > 3_000_000 || scripts.some((s) => s.url === url && s.source === src)) return;
    const key = url + '\n' + src.length + '\n' + (similar && !url ? src.slice(0, 200) : src.slice(0, 200) + src.slice(-200) + src.length);
    if (seen.has(key)) return;
    seen.add(key);
    chars += src.length;
    out.push(unlistedScriptOf(id, url, src, startLine, startColumn));
  };
  const all = [...discoveredScripts.values()];
  for (let i = all.length - 1; i >= 0; i--) {
    const d = all[i];
    if (retiredScriptIds.has(d.scriptId) || typeof d.source !== 'string') continue;
    // 有地址、不是内联的（网络里收到的外部文件）不在这里管
    if (d.url && !isInlineDiscovered(d)) continue;
    take(d.scriptId, d.url, d.source, d.startLine ?? 0, d.startColumn ?? 0);
  }
  for (const [id, src] of [...tinySource].reverse()) if (!discoveredScripts.has(id) && !retiredScriptIds.has(id)) take(id, '', src, 0, 0);
  return out;
}
/** 不在列表里的脚本加进列表（已经有同样的条目时给那一个）。null：拿不到它的源码 */
function adoptScript(sc: Script): Script | null {
  if (scripts.includes(sc)) return sc;
  const id = unlistedIdOf.get(sc);
  if (!id) return null;
  if (!discoveredScripts.has(id)) { const src = tinySource.get(id); if (!src) return null; registerTiny(id, src); }
  return pausedScriptListed(id);
}
/** 调用栈上（这次请求的、记录到的调用的、发请求前暂停时的）不在列表里的脚本加进列表：内联脚本、eval 出来的（源码后台没取的向后台要）。最多 40 个 */
async function listFrameScripts(frames: { scriptId: string; url?: string; lineNumber: number; columnNumber: number }[], alive: () => boolean): Promise<void> {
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
/** 这段代码里定义了这几个全局函数之一（function X(…)、window.X = …、window['X'] = …、X = function …、var X = …、class X；window['…'] 里的名字可以写成转义字）。见 core/escaped-names */
function definesGlobal(src: string, names: string[]): boolean { return definesGlobalIn(src, names); }
/** 页面 HTML 里的内联脚本（有地址，在文档里从第几行第几列开始） */
function isInlineScript(sc: Script): boolean { return !!sc.url && ((sc.startLine ?? 0) > 0 || (sc.startColumn ?? 0) > 0); }
/** 脚本里的第几行（从 1 开始）在页面上是第几行：内联脚本加上它在文档里的起始行（和「源代码」面板里这个 HTML 的行号一样） */
function pageLine(sc: Script, line: number): number { return isInlineScript(sc) ? line + (sc.startLine ?? 0) : line; }
/**
 * 断点命中、应用解码值之前：选中断点所在的脚本。
 * 2026-12-04 用户（mashangpa 第 8 题）：「清理了这个网站的缓存，已经点手动断点了，右边没有还原代码」——清理后刷新，列表自动选中的是
 * 第一个收到的脚本，断点处的值被应用到它上面（「当前脚本没有可替换的候选」），断点所在的 pagination8.js 右栏一直是「点击还原」。
 * 原来只对动态执行的脚本这样做；断点处的值一律应用到断点所在的脚本上（与 Sources 停下时跳到断点所在文件相同）
 */
function selectPausedScript(scriptId: string): void {
  const sc = pausedScriptListed(scriptId);
  // 2026-12-04 DeepSeek 复核观察项：先点了 other.js、断点在 app.js 命中，偶尔最后选中的还是 other.js。新页面清理时「用户点选过」被清掉，
  // 自动恢复「上次分析的文件」（restoreLastPick，异步读存储）在断点选中 app.js 之后才读完，又切回 other.js。断点选中的脚本同样算用户的选择
  if (sc) userPicked = true;
  if (!sc || activeScript === sc) return;
  const d = discoveredScripts.get(scriptId);
  rtLog('info', d && !d.url ? '断点停在动态执行的脚本 VM' + scriptId + ' 里：已加进「文件」列表并选中' : '断点停在 ' + shortUrl(sc.url) + ' 里：已选中它，解码值应用到它的右栏');
  selectScriptSoon(sc, scriptLi(sc));
}

/**
 * 选中的脚本还没有右栏、而断点处已经为它取得过解码值（例如先停在断点、后来才点选它）：自动生成右栏，不用再点「还原」
 */
function restoreIfCaptured(script: Script): void {
  if (activeScript !== script || typeof script.recovered === 'string' || applying) return;
  const r = resolveSelectedRuntimeScript(script);
  if (r.kind !== 'ok') return;
  const id = r.runtime.scriptId;
  if (!allCaptures().some((c) => c.scriptId === id && c.captureStatus === 'success')) return;
  void applyVerified(script).then(() => {
    if (typeof script.recovered === 'string') rtLog('info', '这个脚本已有断点处取得的解码值：右栏已自动生成');
  }).catch(() => undefined);
}

function selectScript(script: Script, li?: HTMLElement): void {
  activeScript = script;
  pauseScrolled.clear();
  setTimeout(() => vmPanel?.refresh(), 0);
  prioritizeActiveAnalysis();
  saveScriptsToCache();
  // 2026-12-02 不下断点也能解码：选中的脚本已分析完时马上试（没分析完的等分析完成时再试）
  setTimeout(tryDecodeWithoutPause, 0);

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
      setTimeout(() => { if (activeScript === script && !(script as any)._formatted) renderRaw(); }, 15000);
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
    reportAll = []; reportView = []; reportWindowKey = ''; transformListEl.innerHTML = '';
    btnCopyRecovered.disabled = true;
    setTimeout(() => restoreIfCaptured(script), 0);
  }

  btnRecover.disabled = false;
  btnCopyOriginal.disabled = false;
}

// ── 设置页：清理这个网站的缓存（2026-11-30 用户要求） ──
// 插件为当前网站（location.origin）保存的：脚本列表与还原结果、上次选中的文件；以及这次会话里为它取得的解码值、断点值、请求证据。
// 不动浏览器自己的缓存与 Cookie，也不动其他网站的记录。点两次才执行（第一次只变成「再点一次确认」，4 秒后复原）。
const btnClearSite = document.getElementById('btn-clear-site-cache') as HTMLButtonElement | null;
const clearSiteMsg = document.getElementById('clear-site-cache-msg') as HTMLElement | null;
const CLEAR_SITE_LABEL = '清理这个网站的缓存';
let clearSiteArmed: ReturnType<typeof setTimeout> | null = null;
async function clearSiteCache(): Promise<string> {
  fileHistory.clear();
  applyScriptFilter();
  const keys = [await getCacheKey(), await lastPickKey(), await loadStoreKey()];
  await chrome.storage.local.remove(keys);
  loadStore = null;
  const origin = keys[0].replace('ob_recover_scripts_', '');
  // 这次会话里取得的值与证据
  clearSemanticEvidence();
  evalEvidenceByUrl.clear();
  manualPanel?.clearRecords();
  // 还原结果：脚本本身（页面当前加载的）保留，右栏回到未还原；按参数留着的还原视图也不再用
  clearViewCache();
  for (const s of scripts) {
    s.recovered = undefined; s.transforms = undefined; s.stats = undefined;
    for (const k of ['_recoveredOrigins', '_recoveredHl', '_semanticRenames', '_conditionTexts', '_cryptoConstants', '_fixedBindings']) delete (s as any)[k];
  }
  userPicked = false;
  // 2026-12-04：清理后马上按当前页面重新生成——停在断点上就重新分析这一处断点，没停就再试一次不下断点解码（selectScript 里会试）
  manualPanel?.rerun();
  if (activeScript) { ++pickSeq; selectScript(activeScript); }
  rtLog('info', '已清理 ' + origin + ' 的插件缓存');
  return '已清理 ' + origin + ' 的插件缓存：保存的脚本与还原结果、上次选中的文件，以及这次取得的解码值、断点值和请求证据。页面当前加载的脚本仍在「文件」列表里，正在按当前页面重新生成（停在断点上时重新分析这一处断点）。';
}
btnClearSite?.addEventListener('click', async () => {
  if (!clearSiteArmed) {
    btnClearSite.textContent = '再点一次确认清理';
    clearSiteArmed = setTimeout(() => { clearSiteArmed = null; btnClearSite.textContent = CLEAR_SITE_LABEL; }, 4000);
    return;
  }
  clearTimeout(clearSiteArmed);
  clearSiteArmed = null;
  btnClearSite.textContent = CLEAR_SITE_LABEL;
  btnClearSite.disabled = true;
  try {
    const msg = await clearSiteCache();
    if (clearSiteMsg) { clearSiteMsg.textContent = msg; clearSiteMsg.hidden = false; }
  } catch (e: any) {
    if (clearSiteMsg) { clearSiteMsg.textContent = '清理失败：' + String(e && e.message ? e.message : e); clearSiteMsg.hidden = false; }
  } finally {
    btnClearSite.disabled = false;
  }
});

// 只恢复同一文档的缓存。站点上次选中的文件仍由 restoreLastPick 单独记忆。
void navGate.then(async () => {
  const epoch = pageLoadId;
  try { if (!scripts.length) await loadScriptsFromCache(); } catch { /* 存储不可用仍补收 */ }
  if (epoch === pageLoadId) collectCurrentResources();
});

// ── 还原 ──

/**
 * 同一份还原视图（src/core/restored-view.ts）：每次都从不可变原文重新计算
 * 「本脚本的已验证运行时替换 + 可证明的静态化简」。「还原」与「应用已验证替换」共用这里，
 * 先点哪个结果都相同，不会互相覆盖。按调用文本的静态解码不进入视图（会扩散到未观测的同文本调用）。
 */
interface RuntimeForView {
  script: ValidationScript;
  dry: Awaited<ReturnType<typeof dryRunReplacements>> | null;
  /** 没有唯一对应的运行时脚本时说明原因；此时视图只含静态化简 */
  note: string;
}

/**
 * 2026-12-06 nhsa：验证解码值、预检替换要解析和遍历每个有解码值的脚本（3.4 MB 的 app.js 一次约 3 秒，一整段不响应，解析结果还留在面板里），
 * 原来在面板主线程上算。点加密字段时自动不下断点解码调用栈上的脚本以后，这一步跟着点字段走，改在 Worker 里算：
 * 同样的两个函数、同样的输入（全部解码值、当前文档的全部脚本），结果是普通数据。用的是不下断点解码规划调用的那个 Worker，
 * 规划时解析过的脚本、建过的位置索引接着用。Worker 用不了、出错、5 分钟没算完就照旧在这里算
 */
async function validateAndDryRun(captures: ReturnType<typeof allCaptures>, scripts: ValidationScript[]): Promise<{ report: ReturnType<typeof validateCaptures>; dry: Awaited<ReturnType<typeof dryRunReplacements>> }> {
  type Got = { report: ReturnType<typeof validateCaptures>; dry: Awaited<ReturnType<typeof dryRunReplacements>>; dryKeys?: Record<string, string> };
  let got: Got | null = null;
  try { got = (await manualPanel?.offThread<Got>({ op: 'validate-dry', captures, scripts }, 300_000)) ?? null; } catch { got = null; }
  if (got && got.dry && Array.isArray(got.dry.candidates)) {
    // 各脚本候选的摘要（Worker 里算好的）：生成还原视图时的缓存键不用在主线程上把几十 MB 的候选再写一遍 JSON
    if (got.dryKeys && typeof got.dryKeys === 'object') dryKeysOf.set(got.dry, got.dryKeys);
    return { report: got.report, dry: got.dry };
  }
  const report = validateCaptures(captures, scripts);
  return { report, dry: await dryRunReplacements(report, scripts) };
}

async function runtimeForView(script: Script): Promise<RuntimeForView> {
  const live = currentValidationScripts();
  const matches = live.filter((s) => s.url === script.url && s.source === script.source);
  if (matches.length !== 1) {
    return {
      script: { scriptId: '(无运行时脚本)', url: script.url, source: script.source },
      dry: null,
      note: matches.length === 0
        ? '没有对应的运行时脚本（URL 与源码都相同），视图只含静态化简'
        : `有 ${matches.length} 个 URL 与源码都相同的运行时脚本，无法唯一确定，视图只含静态化简`,
    };
  }
  const { dry } = await validateAndDryRun(allCaptures(), live);
  return { script: matches[0], dry, note: '' };
}

let viewSeq = 0;
const viewSeqOf = new WeakMap<Script, number>();

/** 计算并提交视图；同一脚本只有最后一次发起的计算会被提交，切走的脚本只保存不渲染 */
/** 设置「可读名字」（2026-11-30，默认打开）：右栏把剩下的 _0x… 局部变量改成英文名；切换后重算当前脚本的还原视图 */
const READABLE_KEY = 'ob_recover_readable_names';
const readableBox = document.getElementById('opt-readable-names') as HTMLInputElement | null;
if (readableBox) readableBox.checked = localStorage.getItem(READABLE_KEY) !== '0';
function readableNamesOn(): boolean { return readableBox ? readableBox.checked : true; }
readableBox?.addEventListener('change', () => {
  localStorage.setItem(READABLE_KEY, readableBox.checked ? '1' : '0');
  if (activeScript && typeof activeScript.recovered === 'string') void refreshRestoredView(activeScript).catch((e: any) => rtLog('warn', '切换可读名字后重算失败：' + String(e?.message ?? e)));
});

/** 还原视图每次重算的记录（诊断用，只含时间、是否提交、是否出错与改名个数，最多 60 条） */
const viewLog: { seq: number; url: string; t0: number; t1?: number; committed?: boolean; error?: string; renames?: number; plan?: number; reused?: boolean; key?: string; parts?: Record<string, string> }[] = [];

// ── 还原视图按参数复用（2026-12-05 qcc） ──
/**
 * qcc 上刷新页面后点一次字段，要把调用栈上几个 1～2 MB 脚本的还原视图重新生成一遍（实测 qccd 12～15 秒、vendor 7～9 秒），
 * 而这些脚本的地址和源码与刷新前完全相同。还原视图只由参数决定（buildRestoredViewFromParams 是参数的纯函数，沙箱页与 Worker 算出的一样），
 * 所以按参数的完整 SHA-256（整份参数，不抽样）把生成过的视图留着，页面刷新不清；参数完全相同就直接用，任何一项不同照旧重算。
 * 源码、试运行结果、eval 证据、改名计划、定值与全局值（连同跨加载的判定 stable / differs / unconfirmed）、可读名字设置、观测字段、
 * 摘要核对结果都在参数里：刷新后读到的值不同而撤回的定值，参数随之不同，不会用到旧视图。
 * 运行时脚本编号每次加载都不同：这个脚本自己没有运行时候选时，视图只在 scriptId 一项回显编号（运行时替换为空），键里不放编号，取出时换成这次的；
 * 有运行时候选时编号进键（候选按编号归属，换了加载就不会命中）。试运行结果里别的脚本的候选不进这个脚本的视图（buildRestoredView 按编号筛掉），也不进键。
 * 参数里有写不成 JSON 的值（Map、类型化数组、NaN、Date 等）时不复用。按估计大小设上限，超出时丢掉最久没用的；「清理这个网站的缓存」一并清掉
 */
const VIEW_CACHE_MAX_BYTES = 192 * 1024 * 1024;
const VIEW_CACHE_MAX_ENTRIES = 32;
const viewCache = new Map<string, { view: RestoredView; bytes: number }>();
let viewCacheBytes = 0;
const viewCacheStats = { hits: 0, misses: 0, skipped: 0 };
/** 估计一份视图占的内存（字节）：代码、行映射、位置映射和转换记录 */
function viewBytes(v: RestoredView): number {
  return v.code.length * 2 + (v.lineOrigins?.length ?? 0) * 8 + (v.posMap?.byteLength ?? 0) + (v.posExtend?.byteLength ?? 0) + (v.changes?.length ?? 0) * 300;
}
function fnv32(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193) >>> 0;
  return h.toString(16).padStart(8, '0');
}
/**
 * 预检结果里各脚本自己那些候选的摘要（core/view-key.ts 的 dryKeysByScript），由算出它们的 Worker 一起给回来（validateAndDryRun）；
 * 键是那一份预检结果对象本身
 */
const dryKeysOf = new WeakMap<object, Record<string, string>>();
/**
 * 源码的摘要：同一份源码只算一次（几次生成视图用的都是同一份）。键就是源码本身，留着它就留着那份源码：
 * 只留最近的 SOURCE_DIGEST_MAX 份（刷新后旧的源码不该因为这里一直占着内存；算一份 3.4 MB 的也只要几毫秒）
 */
const SOURCE_DIGEST_MAX = 4;
const sourceDigests = new Map<string, string>();
async function sourceDigest(src: string): Promise<string> {
  const got = sourceDigests.get(src);
  if (got) return got;
  const d = await sha256Hex(src);
  if (sourceDigests.size >= SOURCE_DIGEST_MAX) sourceDigests.delete(sourceDigests.keys().next().value as string);
  sourceDigests.set(src, d);
  return d;
}
/**
 * 视图参数的键；parts 是各项参数的摘要（诊断用：没命中时看是哪一项变了）。参数里有写不成 JSON 的值时返回 null（不复用）。
 * 2026-12-06 源码和候选只放摘要（见 core/view-key.ts）：nhsa 的 app.js 原来这一步在主线程上 927 ms
 */
async function viewCacheKey(params: { script: ValidationScript; dryRunResult: RuntimeForView['dry'] } & Record<string, unknown>): Promise<{ key: string; parts: Record<string, string> } | null> {
  const self = params.script.scriptId;
  const dry = params.dryRunResult;
  const own = dry ? dry.candidates.filter((c) => c.scriptId === self) : [];
  const pre = dry ? dryKeysOf.get(dry) : undefined;
  const ownKey = pre && (self in pre || own.length === 0) ? (pre[self] ?? await candidatesKey([])) : await candidatesKey(own);
  if (!ownKey) return null;
  const norm: Record<string, unknown> = {
    ...params,
    script: { ...params.script, scriptId: own.length ? self : '', source: 'sha256:' + await sourceDigest(params.script.source) },
    dryRunResult: 'sha256:' + ownKey,
  };
  const parts: Record<string, string> = {};
  const pieces: string[] = [];
  for (const k of Object.keys(norm)) {
    const s = plainJson(norm[k]);
    if (s === null) return null; // BigInt、循环引用、不是纯数据
    pieces.push(JSON.stringify(k) + ':' + s);
    parts[k] = s.length > 200_000 ? 'len ' + s.length : fnv32(s);
  }
  return { key: await sha256Hex('{' + pieces.join(',') + '}'), parts };
}
function viewCacheGet(key: string, scriptId: string): RestoredView | null {
  const e = viewCache.get(key);
  if (!e) return null;
  // 最近用过的排到最后（超出上限时从前面丢）
  viewCache.delete(key);
  viewCache.set(key, e);
  return e.view.scriptId === scriptId ? e.view : { ...e.view, scriptId };
}
function viewCachePut(key: string, view: RestoredView): void {
  const bytes = viewBytes(view);
  if (bytes > VIEW_CACHE_MAX_BYTES / 2) return;
  const old = viewCache.get(key);
  if (old) { viewCacheBytes -= old.bytes; viewCache.delete(key); }
  viewCache.set(key, { view, bytes });
  viewCacheBytes += bytes;
  for (const [k, e] of viewCache) {
    if (viewCacheBytes <= VIEW_CACHE_MAX_BYTES && viewCache.size <= VIEW_CACHE_MAX_ENTRIES) break;
    if (k === key) continue;
    viewCache.delete(k);
    viewCacheBytes -= e.bytes;
  }
}
function clearViewCache(): void {
  viewCache.clear();
  viewCacheBytes = 0;
}

/** 正在生成的还原视图（按脚本，不论是谁发起的；同一脚本先后发起了几次时记的是最后一次） */
const viewInFlight = new Map<Script, Promise<unknown>>();
/** 还原后代码那一栏没有视图时的提示：还没生成过；正在生成（跳到定义时先在原始代码里标出了位置，见 jumpToFunction） */
const RECOVERED_EMPTY = '点击 "还原" 按钮处理该脚本';
const RECOVERED_PENDING = '正在生成还原视图…（原始代码那一栏已经标出要看的位置，生成好了在这里再标一次）';
function refreshRestoredView(script: Script, rt?: RuntimeForView, pool = false): Promise<{ view: RestoredView; rt: RuntimeForView; committed: boolean }> {
  const p = refreshRestoredViewRun(script, rt, pool);
  viewInFlight.set(script, p);
  const done = (): void => { if (viewInFlight.get(script) === p) viewInFlight.delete(script); };
  p.then(done, done);
  return p;
}
async function refreshRestoredViewRun(script: Script, rt?: RuntimeForView, pool = false): Promise<{ view: RestoredView; rt: RuntimeForView; committed: boolean }> {
  const seq = ++viewSeq;
  viewSeqOf.set(script, seq);
  const logEntry: (typeof viewLog)[number] = { seq, url: script.url, t0: Date.now(), plan: semanticPlanFor(script.url).length };
  viewLog.push(logEntry);
  if (viewLog.length > 60) viewLog.shift();
  try {
    const r = await refreshRestoredViewInner(script, seq, rt, pool);
    logEntry.t1 = Date.now(); logEntry.committed = r.committed; logEntry.renames = r.view.semanticRenames?.length ?? 0;
    return r;
  } catch (e: any) {
    logEntry.t1 = Date.now(); logEntry.error = String(e && e.message ? e.message : e).slice(0, 200);
    throw e;
  }
}

/** 生成还原视图的参数：这个脚本的源码，和现在手里的全部运行时证据 */
function viewParams(script: Script, runtime: RuntimeForView, fixedUsed: ReturnType<typeof fixedValuesFor>) {
  return { script: runtime.script, dryRunResult: runtime.dry, evalEvidence: evalEvidenceByUrl.get(script.url) ?? [], semanticPlan: semanticPlanFor(script.url), fixedValues: fixedUsed, fixedGlobals: fixedGlobalsFor(script), readableNames: readableNamesOn(), observedFields: observedFieldsFor(script.url), cryptoVectors: cryptoVectorsFor(script) };
}
/** 正在后台先备着的还原视图（按参数的摘要，见 warmView） */
const viewWarming = new Map<string, Promise<RestoredView | null>>();
/**
 * 在后台把还原视图先算好、只放进 viewCache：不换右栏，列出来的行照旧按原文写行号。用户点了要看时，参数没变就直接用；
 * 中间又读到了新的值（参数变了）就照常重新生成
 */
async function warmView(script: Script): Promise<void> {
  if (typeof script.recovered === 'string' || viewInFlight.has(script)) return;
  const runtime = await runtimeForView(script);
  const params = viewParams(script, runtime, fixedValuesFor(script));
  const key = (await viewCacheKey(params).catch(() => null))?.key;
  if (!key || viewCache.has(key) || viewWarming.has(key) || typeof script.recovered === 'string' || viewInFlight.has(script)) return;
  const t0 = performance.now();
  const run = restoreViewInPool(params, script.source.length).then((view) => {
    viewCachePut(key, view);
    rtLog('info', '还原视图先在后台备好了：' + shortUrl(script.url) + '（' + Math.round(performance.now() - t0) + ' ms）');
    return view;
  }, () => null).finally(() => { viewWarming.delete(key); });
  viewWarming.set(key, run);
  await run;
}

async function refreshRestoredViewInner(script: Script, seq: number, rt?: RuntimeForView, pool = false): Promise<{ view: RestoredView; rt: RuntimeForView; committed: boolean }> {
  const runtime = rt ?? await runtimeForView(script);
  const fixedUsed = fixedValuesFor(script);
  // 第 3 项：断点时为 eval 字符串里的调用查到的值（页面缓存或已核对的沙箱），用于 eval 后面的注释
  const params = viewParams(script, runtime, fixedUsed);
  // 参数与之前生成过的某一次完全相同（例如刷新页面后、源码没变）：直接用那一次的视图（见 viewCache）
  const cacheKey = await viewCacheKey(params).catch(() => null);
  const logEntry = viewLog.find((x) => x.seq === seq);
  if (logEntry && cacheKey) { logEntry.key = cacheKey.key.slice(0, 12); logEntry.parts = cacheKey.parts; }
  // 正在后台备着的就是这一份：等它算完
  const warm = cacheKey ? await viewWarming.get(cacheKey.key) : null;
  const cached = cacheKey ? viewCacheGet(cacheKey.key, runtime.script.scriptId) ?? warm ?? null : null;
  if (cacheKey) viewCacheStats[cached ? 'hits' : 'misses']++; else viewCacheStats.skipped++;
  let view: RestoredView;
  if (cached) {
    view = cached;
    if (logEntry) logEntry.reused = true;
    rtLog('info', '还原视图与之前生成的那一次参数完全相同，直接用：' + shortUrl(script.url));
  } else if (pool) {
    // 几个脚本同时生成时在 Worker 池里算（见 restoreViewInPool）；不行就照旧在沙箱页里算
    const tPool = performance.now();
    try {
      view = await restoreViewInPool(params, script.source.length);
      rtLog('info', '还原视图已在后台生成：' + shortUrl(script.url) + '（' + Math.round(performance.now() - tPool) + ' ms）');
    } catch (err: any) {
      rtLog('info', '还原视图改在沙箱页里生成（' + String(err?.message ?? err) + '）：' + shortUrl(script.url));
      view = await callSandbox('restore-view', params);
    }
  } else view = await callSandbox('restore-view', params);
  if (cacheKey && !cached) viewCachePut(cacheKey.key, view);
  if (viewSeqOf.get(script) !== seq) { if (pool) rtLog('info', '还原视图没有采用（这个脚本又发起了一次生成）：' + shortUrl(script.url)); return { view, rt: runtime, committed: false }; }
  script.recovered = view.code;
  if (view.posMap) restoredPosOf.set(script, view.posMap);
  if (view.posExtend) restoredExtendOf.set(script, view.posExtend);
  decodedSpansOf.set(script, runtime.dry ? runtime.dry.candidates.filter((c) => c.scriptId === runtime.script.scriptId).map((c) => ({ start: c.start, end: c.end, text: c.replacement })) : []);
  (script as any)._recoveredOrigins = view.lineOrigins;
  (script as any)._recoveredHl = (view as { hl?: Uint8Array }).hl;
  (script as any)._semanticRenames = view.semanticRenames ?? [];
  (script as any)._conditionTexts = view.conditionTexts ?? {};
  (script as any)._cryptoConstants = view.cryptoConstants ?? [];
  (script as any)._fixedBindings = view.fixedBindings ?? [];
  // 2026-11-30 用户：行尾已显示 _0x528173 = "…"，右栏却没换。断点时先读到值，那时右栏还没解码，认不出它是 key 的来源，
  // 不在 cryptoConstants 里；解码后的这次视图认出来了，但给值用的是上一份名单。新名单里有已读到值、这次没给的定值时，再算一次
  // （第二次用的就是新名单，名单不再变，不会循环）
  const usedAt = new Set(fixedUsed.map((f) => f.declStart));
  if (fixedValuesFor(script).some((f) => !usedAt.has(f.declStart))) scheduleSemanticRefresh(script.url);
  script.transforms = view.changes;
  // 2026-12-04 路线第 6 项：认出的 JSVMP 解释器（「虚拟机」页列出、记录时用）
  (script as any)._interpreters = view.interpreters ?? [];
  if (activeScript === script) vmPanel?.refresh();
  script.stats = {
    runtime: view.runtime.applied.length, static: view.changes.length - view.runtime.applied.length,
    note: runtime.note, excludedRules: view.excludedRules, dispatchRejections: view.dispatchRejections, objectRejections: view.objectRejections, provenObjects: view.provenObjects,
  };
  saveScriptsToCache();
  if (activeScript === script) renderRestoredView(script);
  // 2026-12-02 路线第 3 项：名字像标准摘要的函数，在页面里用 "abc" 核对（结果交回来再生成一次，右栏那一行写明）
  if (view.hashCandidates?.length) void checkHashVectorsSoon(script, view.hashCandidates);
  return { view, rt: runtime, committed: true };
}

// ── 2026-12-02 路线第 3 项（docs/ROADMAP.md）：名字像标准摘要的函数用固定输入核对（Skill：crypto-patterns.md「Fixed-input validation loop」） ──
// 结果按脚本记下（页面刷新时清空）；这次没法调用的（闭包里的函数、没有暂停）不记，下次生成还原视图时再试
const cryptoVectorsBy = new Map<string, CryptoVectorResult[]>();
const hashCheckBusy = new Set<string>();
const cvKey = (s: Script): string => s.url + ':' + s.source.length;
function cryptoVectorsFor(s: Script): CryptoVectorResult[] { return cryptoVectorsBy.get(cvKey(s)) ?? []; }
async function checkHashVectorsSoon(script: Script, cands: RestoredView['hashCandidates']): Promise<void> {
  const key = cvKey(script);
  const todo = cands.filter((c) => !cryptoVectorsFor(script).some((h) => h.at === c.at && h.label === c.label));
  if (!manualPanel || todo.length === 0 || hashCheckBusy.has(key)) return;
  hashCheckBusy.add(key);
  try {
    const items = todo.map((c) => ({ ...c, name: c.expression ? null : (/^[\p{L}_$][\p{L}\p{N}_$]*/u.exec(script.source.slice(c.at, c.at + 200))?.[0] ?? null) }));
    // 调试器看到的这个脚本（与 resolveSelectedRuntimeScript 一样按 URL 与源码对，不用 Script 自己记的编号：从网络收进来的脚本没有）
    const live = [...discoveredScripts.values()].find((d) => !retiredScriptIds.has(d.scriptId) && d.url === script.url && d.source === script.source);
    const res = await manualPanel.checkHashVectors({ url: script.url, source: script.source, scriptId: live?.scriptId ?? script.scriptId }, items);
    const fresh = res.filter((r) => r.reason !== 'pending');
    if (fresh.length === 0) return;
    cryptoVectorsBy.set(key, [...cryptoVectorsFor(script), ...fresh]);
    for (const r of fresh) rtLog(r.result === 'different' ? 'warn' : 'info', '摘要核对：' + r.label + '("abc") ' + (r.result === 'standard' ? '与标准 ' + r.algo + ' 相同' : r.result === 'different' ? '= ' + r.got + '，与标准 ' + r.algo + ' 不同' : '没做成：' + r.reason));
    void refreshRestoredView(script);
  } finally {
    hashCheckBusy.delete(key);
  }
}

function renderRestoredView(script: Script): void {
  const st = script.stats ?? {};
  renderCodeWithLineNumbers(codeRecovered, script.recovered as string, { key: script.url + '|rec', origins: (script as any)._recoveredOrigins ?? null }, (script as any)._recoveredHl);
  markSandboxValues(script);
  decorateInline();
  statsRecovered.textContent = typeof st.runtime === 'number'
    ? `${formatBytes((script.recovered as string).length)} | 运行时替换 ${st.runtime} 处 · 静态化简 ${st.static} 处`
    : `${formatBytes((script.recovered as string).length)} | ${script.transforms?.length || 0} 次转换`;
  statsRecovered.title = st.excludedRules
    ? '未纳入视图的规则：\n' + st.excludedRules.map((r: any) => `${r.rule}：${r.reason}`).join('\n') + (st.note ? '\n\n' + st.note : '')
    : '';
  if (st.dispatchRejections?.length) {
    const reasons = st.dispatchRejections.map((r: RestoredView['dispatchRejections'][number]) =>
      `L${r.line}:${r.column} ${r.message}（${r.code}）`);
    statsRecovered.title += '\n\n保留原结构的调度循环：\n' + reasons.join('\n');
  }
  if (st.provenObjects?.length) {
    const first = st.provenObjects[0];
    statsRecovered.title += '\n\n已证明只读并替换的对象映射：' + st.provenObjects.map((p: RestoredView['provenObjects'][number]) => `${p.object}（L${p.line}）`).join('、')
      + '\n前提：' + first.assumptions.join('；');
  }
  if (st.objectRejections?.length) {
    const reasons = st.objectRejections.map((r: RestoredView['objectRejections'][number]) =>
      `L${r.line}:${r.column} ${r.object}：${r.message}（${r.code}）`);
    statsRecovered.title += '\n\n未替换的对象映射（证明不了只读）：\n' + reasons.join('\n');
  }
  showTransforms(script.transforms || []);
  btnCopyRecovered.disabled = false;
  applyPauseMark(script, 'soft');
}

btnRecover.addEventListener('click', async () => {
  if (!activeScript) return;
  // 异步期间用户可能切换了脚本：结果只归属发起时的脚本，切走后不渲染到别的脚本上
  const script = activeScript;
  btnRecover.disabled = true;
  btnRecover.textContent = '⏳ 处理中...';
  setStatus('正在生成还原视图...');
  const t0 = performance.now();
  try {
    const { view, rt, committed } = await refreshRestoredView(script);
    if (!committed) return;
    const runtimeN = view.runtime.applied.length;
    const head = activeScript === script ? '✅ 还原视图' : `✅ ${shortUrl(script.url)} 的还原视图已更新（当前显示的是其他脚本）`;
    setStatus(`${head} (${(performance.now() - t0).toFixed(0)}ms) — 运行时替换 ${runtimeN} 处，静态化简 ${view.changes.length - runtimeN} 处${rt.note ? '；' + rt.note : ''}`);
  } catch (err: any) {
    setStatus(`❌ ${shortUrl(script.url)} 还原失败: ${err.message}`);
    rtLog('warn', '还原失败：' + shortUrl(script.url) + '：' + String(err?.message ?? err));
    if (activeScript === script && typeof script.recovered !== 'string') codeRecovered.textContent = `错误:\n${err.message}`;
  } finally {
    btnRecover.disabled = false;
    btnRecover.textContent = '还原';
  }
});

// ── 复制 ──

btnCopyOriginal.addEventListener('click', () => {
  if (activeScript) {
    navigator.clipboard.writeText(activeScript.source);
    setStatus('✅ 已复制原始代码');
  }
});

btnCopyRecovered.addEventListener('click', async () => {
  if (typeof activeScript?.recovered !== 'string') return;
  try {
    await navigator.clipboard.writeText(activeScript.recovered);
    setStatus('✅ 已复制还原代码');
  } catch (err) {
    setStatus(`复制还原代码失败：${err instanceof Error ? err.message : String(err)}`);
  }
});

// ── 转换报告 ──

/**
 * 转换报告：只渲染看得见的行（2026-11-30 用户：「点击什么滑动什么立刻响应」）。
 * nhsa（3.4 MB）有约 2 万条转换，原来全部写进 DOM（12 万个元素），报告页每次显示 / 隐藏都要整体重排 3–4 秒，
 * 切底部页签时整个面板卡住（p47-perf-probe 的 trace：LayoutInvalidationTracking 里 transform-item 被重新加入排版 4 × 2 万次）。
 * 现在数据留在内存里，每行固定高度，滚动时只重绘屏幕上下各 30 行；搜索与范围筛选按数据做。
 */
const REPORT_ROW_H = 26;
const REPORT_OVERSCAN = 30;
interface ReportRow { loc: string; exact: boolean; tag: string; rule: string; orig: string; repl: string }
let reportAll: ReportRow[] = [];
let reportView: ReportRow[] = [];
const reportQueryEl = document.getElementById('report-filter') as HTMLInputElement | null;
const reportScopeEl = document.getElementById('report-scope') as HTMLSelectElement | null;
const reportShownEl = document.getElementById('report-shown') as HTMLElement | null;

function showTransforms(transforms: any[]): void {
  transformCountEl.textContent = String(transforms.length);
  reportAll = transforms.map((t) => {
    const loc = (t.line > 0 ? 'L' + t.line + ':' + t.column : '位置未知') + (t.exact === false ? '≈' : '');
    // 截取过长的文本防止撑爆布局
    const orig = t.original.length > 120 ? t.original.slice(0, 117) + '...' : t.original;
    const repl = t.replaced.length > 120 ? t.replaced.slice(0, 117) + '...' : t.replaced;
    return { loc, exact: t.exact !== false, tag: t.kind === 'runtime' ? '运行时' : t.kind === 'static' ? '静态' : '', rule: t.rule || '', orig, repl };
  });
  transformListEl.scrollTop = 0;
  applyReportFilter();
}

function applyReportFilter(): void {
  const q = (reportQueryEl?.value ?? '').trim().toLowerCase();
  const scope = reportScopeEl?.value ?? 'all';
  const text = (r: ReportRow): string => (scope === 'orig' ? r.orig : scope === 'new' ? r.repl : scope === 'loc' ? r.loc : r.loc + ' ' + r.tag + ' ' + r.orig + ' → ' + r.repl);
  reportView = q ? reportAll.filter((r) => text(r).toLowerCase().includes(q)) : reportAll;
  if (reportShownEl) reportShownEl.textContent = q ? '(显示 ' + reportView.length + '/' + reportAll.length + ')' : '';
  reportWindowKey = '';
  renderReportWindow();
}

function reportRowHtml(r: ReportRow): string {
  return '<div class="transform-item">' +
    '<span class="transform-loc" title="' + (r.exact ? '原文位置（行从 1、列从 0）' : '该变化落在前一步生成的节点上，位置取所在原文片段的起点') + '">' + esc(r.loc) + '</span>' +
    (r.tag ? '<span class="transform-kind" title="' + esc(r.rule) + '">' + r.tag + '</span>' : '') +
    '<code class="transform-orig" title="' + esc(r.orig) + '">' + esc(r.orig) + '</code>' +
    '<span class="transform-arrow">→</span>' +
    '<code class="transform-new" title="' + esc(r.repl) + '">' + esc(r.repl) + '</code>' +
  '</div>';
}

let reportWindowKey = '';
function renderReportWindow(): void {
  const n = reportView.length;
  if (n === 0) { transformListEl.innerHTML = ''; reportWindowKey = ''; return; }
  const h = transformListEl.clientHeight || 400;
  const top = transformListEl.scrollTop;
  const first = Math.max(0, Math.floor(top / REPORT_ROW_H) - REPORT_OVERSCAN);
  const last = Math.min(n, Math.ceil((top + h) / REPORT_ROW_H) + REPORT_OVERSCAN);
  const key = n + ':' + first + ':' + last;
  if (key === reportWindowKey && transformListEl.firstElementChild) return;
  reportWindowKey = key;
  let html = '';
  for (let i = first; i < last; i++) html += reportRowHtml(reportView[i]);
  transformListEl.innerHTML = '<div class="report-spacer" style="height:' + (n * REPORT_ROW_H) + 'px"><div class="report-window" style="transform:translateY(' + (first * REPORT_ROW_H) + 'px)">' + html + '</div></div>';
}

let reportScrollRaf = 0;
transformListEl.addEventListener('scroll', () => {
  if (reportScrollRaf) return;
  reportScrollRaf = requestAnimationFrame(() => { reportScrollRaf = 0; renderReportWindow(); });
});
// 报告页从隐藏变成显示、或抽屉改变高度时：按新高度补渲染
new ResizeObserver(() => { reportWindowKey = ''; renderReportWindow(); }).observe(transformListEl);
let reportFilterTimer: number | undefined;
reportQueryEl?.addEventListener('input', () => { window.clearTimeout(reportFilterTimer); reportFilterTimer = window.setTimeout(() => { transformListEl.scrollTop = 0; applyReportFilter(); }, 150); });
reportScopeEl?.addEventListener('change', () => { transformListEl.scrollTop = 0; applyReportFilter(); });

// ── 还原视图 Worker 池 ──
/**
 * 2026-12-05 用户：「选择一个加密字段…点击后显示正在生成…的还原视图…这里能不能快一点」。
 * 实测 mytokencap：点字段到列出写入位置 8.3 秒，其中 7 秒在等调用栈上 6 个脚本的还原视图——沙箱页只有一个线程，一个算完才算下一个
 * （0.4 + 1.8 + 1.6 + 0.7 + 3.3 + 0.5 秒），面板自己只忙 1.3 秒。
 * 这里开几个 Worker 同时算：同一个入口 buildRestoredViewFromParams、同样的参数，结果与沙箱页算的一样。
 * 只有「一次要好几个脚本的还原视图」的地方用它（字段溯源、返回内容找解密函数，见 ensureRestoredView）；点「还原」、断点自动应用仍走沙箱页。
 * Worker 不可用或出错时这一次改走沙箱页。闲置 VIEW_POOL_IDLE_MS 后关掉，不一直占着内存。
 *
 * 2026-12-05 qcc：调用栈上三个脚本 1.0、1.8、2.0 MB，三个 Worker 同时算，各占 400～870 MB 的 JS 堆，算完闲着的那 60 秒里也不放（实测闲着还占 551 + 808 MB）；
 * 加上面板别的线程，过了 Chrome 一个进程 4 GB 的上限，面板整个不再回应。所以：
 *  · 同时在算的脚本源码加起来不超过 VIEW_POOL_CHARS（只有一个在算时不管多大都算）；
 *  · 算过 VIEW_BIG_CHARS 以上脚本的 Worker 用完就关（它的堆整个还回去），下一个活开新的。
 */
const VIEW_POOL_MAX = Math.max(1, Math.min(6, (navigator.hardwareConcurrency || 4) - 1));
const VIEW_POOL_IDLE_MS = 60000;
const VIEW_JOB_TIMEOUT_MS = 300000;
// 实测一个 Worker 算的时候堆的最高点约是源码每个字符 450 字节（1.0 MB：420～590 MB；1.9 MB：810 MB；2.1 MB：870～900 MB）。
// 同时在算的按 1.9 GB 封顶：面板页面 0.3 GB、刷新后分析脚本的 Worker 0.5 GB、找写入位置的 Worker 0.2～0.6 GB 也在这 4 GB 里
const VIEW_POOL_CHARS = Math.floor(1900 * 1048576 / 450);
const VIEW_BIG_CHARS = 400_000;
interface ViewJob { params: unknown; chars: number; resolve: (v: RestoredView) => void; reject: (e: Error) => void }
interface ViewWorker { w: Worker; job: ViewJob | null; id: number; idleTimer: number | null; jobTimer: number | null; slot: BudgetSlot }
const viewWorkers: ViewWorker[] = [];
const viewJobs: ViewJob[] = [];
let viewPoolBroken = false;
let viewReqId = 0;
function dropViewWorker(vw: ViewWorker, why: string): void {
  const i = viewWorkers.indexOf(vw);
  if (i >= 0) viewWorkers.splice(i, 1);
  if (vw.idleTimer !== null) clearTimeout(vw.idleTimer);
  if (vw.jobTimer !== null) clearTimeout(vw.jobTimer);
  try { vw.w.terminate(); } catch { /* 已经结束 */ }
  panelBudget.close(vw.slot);
  const job = vw.job;
  vw.job = null;
  if (job) job.reject(new Error(why));
}
function pumpViewJobs(): void {
  while (viewJobs.length > 0) {
    // 正在算的加上这一个不超过上限的，排在最前面的那个；都超过就等有一个算完
    const busyChars = viewWorkers.reduce((n, x) => n + (x.job ? x.job.chars : 0), 0);
    const next = busyChars === 0 ? 0 : viewJobs.findIndex((x) => busyChars + x.chars <= VIEW_POOL_CHARS);
    if (next < 0) return;
    let vw = viewWorkers.find((x) => !x.job);
    if (!vw && viewWorkers.length < VIEW_POOL_MAX) {
      try {
        const w = new Worker(new URL('../workers/decoder-analysis.worker.ts', import.meta.url), { type: 'module', name: 'ob-view' });
        const made: ViewWorker = { w, job: null, id: 0, idleTimer: null, jobTimer: null, slot: null as unknown as BudgetSlot };
        // 内存预算（worker-budget.ts）：别的活放不下时，闲着的这个 Worker 关掉让出内存
        made.slot = panelBudget.open('还原视图的 Worker', () => { if (made.job) return false; dropViewWorker(made, '让出内存'); return true; });
        w.onmessage = (ev: MessageEvent) => {
          const d = ev.data;
          const job = made.job;
          if (!job || d?.id !== made.id) return;
          made.job = null;
          if (made.jobTimer !== null) { clearTimeout(made.jobTimer); made.jobTimer = null; }
          panelBudget.end(made.slot);
          if (d.ok && d.result) job.resolve(d.result as RestoredView);
          else job.reject(new Error(String(d.error ?? 'Worker 没有返回结果')));
          // 算过大脚本的：堆里留着几百 MB，关掉才还回去
          if (job.chars >= VIEW_BIG_CHARS) dropViewWorker(made, '用完');
          else made.idleTimer = window.setTimeout(() => { if (!made.job) dropViewWorker(made, '闲置'); }, VIEW_POOL_IDLE_MS);
          pumpViewJobs();
        };
        w.onerror = (e: ErrorEvent) => { dropViewWorker(made, 'Worker 出错：' + String(e?.message ?? '未知错误')); pumpViewJobs(); };
        viewWorkers.push(made);
        vw = made;
      } catch {
        // 一个 Worker 都开不了：以后都走沙箱页
        if (viewWorkers.length === 0) viewPoolBroken = true;
      }
    }
    if (viewPoolBroken) { for (const j of viewJobs.splice(0)) j.reject(new Error('还原视图 Worker 不可用')); return; }
    if (!vw) return; // 都在忙：有一个做完会再来
    const job = viewJobs.splice(next, 1)[0];
    const worker = vw;
    if (worker.idleTimer !== null) { clearTimeout(worker.idleTimer); worker.idleTimer = null; }
    worker.job = job;
    worker.id = ++viewReqId;
    // 内存预算放行了才开始算，计时也从那时起。等的时候这个 Worker 被关掉（出错）就不会放行：这个活已经在 dropViewWorker 里交代了
    void panelBudget.begin(worker.slot, estimateBytes(job.chars, VIEW_BYTES_PER_CHAR)).then(() => {
      if (worker.job !== job) { panelBudget.end(worker.slot); return; }
      worker.jobTimer = window.setTimeout(() => { dropViewWorker(worker, '还原视图超时 (' + VIEW_JOB_TIMEOUT_MS / 1000 + 's)'); pumpViewJobs(); }, VIEW_JOB_TIMEOUT_MS);
      try { worker.w.postMessage({ id: worker.id, op: 'restore-view', params: job.params }); } catch (e: any) { dropViewWorker(worker, '向 Worker 发送失败：' + String(e?.message ?? e)); }
    });
  }
}
function restoreViewInPool(params: unknown, chars: number): Promise<RestoredView> {
  if (viewPoolBroken || typeof Worker === 'undefined') return Promise.reject(new Error('还原视图 Worker 不可用'));
  return new Promise<RestoredView>((resolve, reject) => { viewJobs.push({ params, chars, resolve, reject }); pumpViewJobs(); });
}
/** 预先生成时失败过的脚本：不再自动重试（点字段时照常再试一次） */
const viewPrefetchFailed = new WeakSet<Script>();
/**
 * 没有还原视图就生成一个（在 Worker 池里，几个脚本能同时算）；已经在生成的等那一次。
 * 返回后 sc.recovered 可能仍然没有（生成失败）：调用的地方按没有还原视图处理
 */
async function ensureRestoredView(sc: Script): Promise<void> {
  // 这个脚本正在生成（不论是这里发起的、点「还原」还是断点自动应用发起的）就等那一次，不另外发起——后发起的会顶掉先发起的，
  // 用户点「还原」的那一次就白算了；没有在生成的才自己发起。等的那一次失败或者被顶掉了，再来一轮
  for (let i = 0; i < 4 && typeof sc.recovered !== 'string'; i++) {
    const running = viewInFlight.get(sc);
    if (running) await running.catch(() => undefined);
    else await refreshRestoredView(sc, undefined, true);
  }
}
/**
 * 几个脚本的还原视图一起生成：大的先开始。实测总时间由最大的那个脚本决定（5776-….js 一个就要 3.3 秒），
 * 它排在后面等 Worker 空出来的话，前面白等的时间都加在它头上
 */
function ensureRestoredViews(list: Script[]): void {
  for (const sc of [...list].sort((a, b) => b.source.length - a.source.length)) {
    if (typeof sc.recovered === 'string' || viewPrefetchFailed.has(sc)) continue;
    void ensureRestoredView(sc).catch(() => { viewPrefetchFailed.add(sc); });
  }
}
/**
 * 列出来可以点的一行（加密位置的调用栈、写入位置）：点了就要在还原后代码里定位，它的脚本的还原视图先在后台备好（warmView）
 * （2026-12-17 用户：「点加密位置的栈生成的还原代码……你看看速度能不能加快」）。绿色的那一行先做，别的最多再做 ROW_VIEW_MORE 个小一点的；
 * 太大的不先做（占内存，也占着别的活的时间），点了再生成
 */
const ROW_VIEW_STRONG_CHARS = 3_000_000;
const ROW_VIEW_CHARS = 800_000;
const ROW_VIEW_MORE = 3;
const rowViewWaiting = new Map<Script, boolean>();
let rowViewTimer: number | null = null;
function prefetchRowView(sc: Script, strong: boolean): void {
  if (typeof sc.recovered === 'string' || sc.source.length > (strong ? ROW_VIEW_STRONG_CHARS : ROW_VIEW_CHARS)) return;
  rowViewWaiting.set(sc, strong || rowViewWaiting.get(sc) === true);
  // 等这一批行都列出来：绿色的那一行不一定在最前
  rowViewTimer ??= window.setTimeout(() => {
    rowViewTimer = null;
    const all = [...rowViewWaiting];
    rowViewWaiting.clear();
    const first = all.filter((x) => x[1]).map((x) => x[0]), more = all.filter((x) => !x[1]).map((x) => x[0]).slice(0, ROW_VIEW_MORE);
    const make = (list: Script[]): Promise<unknown> => Promise.all(list.map((x) => warmView(x).catch(() => undefined)));
    void make(first).then(() => make(more));
  }, 150);
}
/**
 * 打开一个有加密字段的请求时：调用栈上已经有解码值的脚本，还原视图先在后台生成起来，点字段时就不用等或者少等（与字段溯源看的是同样几个脚本）。
 * 没有解码值的脚本不在这里生成：点字段时先在原文上看一遍（viewNeed），多数用不着还原视图。
 * 2026-12-06 chng：原来把调用栈上的脚本全生成一遍，2.4 MB 的打包文件一个就要 40 秒，里面既没有那个字段名、还原视图也变不出来
 */
function prefetchStackViews(r: NetworkRequestInfo): void {
  const seen = new Set<Script>();
  for (const fr of r.frames) {
    const at = frameScriptOffset(fr);
    if (at) seen.add(at.sc);
    if (seen.size >= PROV_SCRIPT_MAX) break;
  }
  const evidence = viewEvidenceCheck();
  const todo = [...seen].filter((sc) => typeof sc.recovered !== 'string' && !viewPrefetchFailed.has(sc) && !viewInFlight.has(sc) && !!evidence(sc));
  if (!todo.length) return;
  rtLog('info', '这个请求有加密字段：先在后台生成调用栈上 ' + todo.length + ' 个有解码值的脚本的还原视图（点字段时不用再等）');
  ensureRestoredViews(todo);
}
/**
 * 这个脚本的还原视图里有没有原文里没有的值（运行时证据）：断点或沙箱读到的解码值、定值、页面全局变量、对象字段值、名字的证据、eval 里的值。
 * 有：混淆的名字要在还原视图里才看得到，字段溯源等它；返回等它的原因（写在进度那一行里），没有时返回空字符串。
 * 没有：还原视图只剩静态变换，对找这个字段有没有帮助在原文上就能看出来（core/view-gain.ts）。
 * 解码值按脚本地址对：只会多算（同地址的另一份脚本），多算的后果只是照旧生成还原视图
 */
function viewEvidenceCheck(): (sc: Script) => string {
  const decoded = new Set<string>();
  for (const c of allCaptures()) decoded.add(c.scriptUrl);
  return (sc) => (decoded.has(sc.url) || evalEvidenceByUrl.get(sc.url)?.length ? '混淆的字段名要先解码'
    : constValuesByUrl.get(sc.url)?.size || globalValuesByUrl.get(sc.url)?.size || fieldObsByUrl.get(sc.url)?.size ? '断点读到的值要先代进去'
    : nameEvidenceByUrl.get(sc.url)?.size || structuralByUrl.get(sc.url)?.size ? '变量要先按断点的证据改名' : '');
}
/** 在原文上看出来的、要等还原视图的原因（进度那一行里写的） */
const VIEW_GAIN_TEXT: Record<Exclude<ViewGain, null>, string> = {
  wrappers: '控制流平坦化的包装函数要先内联',
  dispatch: '控制流平坦化的调度表要先展开',
  split: '拆开的字符串要先拼回去',
  numbers: '写成算式的数字要先算出来',
  key: '字段名是几段拼出来的，要先化简',
  query: '字段名是几段拼出来的，要先化简',
  'wrapper-arg': '字段名经包装函数传进去，要先内联',
  many: '在原文上看不出来，要先化简',
  deep: '在原文上看不出来，要先化简',
  strings: '字符串表里的名字要先解码',
};
/** 在原文上看过的结果（脚本 + 字段）：还原视图对找这个字段有没有帮助。原文里的写入位置记在 writersBy 里 */
const viewGainBy = new Map<string, ViewGain>();

// ── Sandbox 通信 ──

function callSandbox(method: string, params: any): Promise<any> {
  const ready = sandboxReady ? Promise.resolve() : Promise.race([sandboxReadyP, new Promise<void>((_, rej) => setTimeout(() => rej(new Error('沙箱页 20 秒内没有加载好（请关掉 DevTools 再打开）')), 20000))]);
  return ready.then(() => new Promise((resolve, reject) => {
    if (!sandboxEl.contentWindow) {
      reject(new Error('Sandbox not loaded'));
      return;
    }
    const ch = new MessageChannel();
    // 2026-11-30 nhsa：6 万处替换的还原视图在沙箱页里要算几十秒，60 秒上限会把结果丢掉；还原视图放宽到 5 分钟
    const limit = method === 'restore-view' || method === 'sandbox-decode' ? 300000 : 60000;
    const timer = setTimeout(() => reject(new Error('Sandbox 超时 (' + limit / 1000 + 's)')), limit);
    ch.port1.onmessage = (e) => {
      clearTimeout(timer);
      if (e.data.error) reject(new Error(e.data.error));
      else resolve(e.data.result);
    };
    sandboxEl.contentWindow!.postMessage({ method, params }, '*', [ch.port2]);
  }));
}

// ── 格式化原始代码 ──
// 2026-12-07 gdtv（用户：点请求详情里调用栈的一行，「左边的代码出现的好慢，改进」）：client_1bf3e7ba.js 4.7 MB、压成一行，
// 左栏要等格式化结果才显示。格式化本身约 2 秒，原来在沙箱页的主线程上做，排在还原视图后面（沙箱页按新的请求证据、摘要核对结果
// 重算大脚本的还原视图，一次十几秒），点了 18 秒才出来；15 秒时先退回显示原文（一行 4.7 MB，排版又占 2.7 秒），只能标到「第 2 行」，
// 格式化结果来了把标记冲掉、回到第 1 行。
// 现在沙箱页开一个格式化用的 Worker（format.worker.ts，在沙箱页的进程里），把通它的端口交给面板，面板直接在这个端口上请它格式化：
// 不排在沙箱页主线程的活后面，也不占面板进程的内存（面板和它的 Worker 共用 4 GB，gdtv 上点加密字段时已经到 3.5 GB）。
// 用户正在打开的排最前；同一个脚本正在格式化就等那一次，不再发第二次；请求详情里列出调用栈时，栈上的脚本先在后台格式化好。
// 端口还没交来、出错或超时时，用户打开的这一次改走沙箱页（与原来相同），后台的就不做了；解析不了的（沙箱页里也一样）直接用简单格式化
interface FormatResult { code: string; lineOrigins?: number[]; posMap?: Int32Array; /** 每块开头的高亮状态（highlight.ts 的 chunkStates） */ hl?: Uint8Array }
/** urgent：0 是后台预先格式化；用户打开的按先后编号，最后打开的先算 */
interface FmtJob { script: Script; urgent: number; resolve: (v: FormatResult) => void; reject: (e: Error) => void }
const FMT_TIMEOUT_MS = 120000;
const fmtJobs: FmtJob[] = [];
const fmtInFlight = new WeakMap<Script, Promise<void>>();
/** 沙箱页交来、接通格式化 Worker 的端口（Worker 回了 ready 才用） */
let fmtPort: MessagePort | null = null;
let fmtJob: FmtJob | null = null;
let fmtId = 0;
let fmtUrgentSeq = 0;
let fmtTimer: number | null = null;
window.addEventListener('message', (e) => {
  if (!e.data || e.data.type !== 'sandbox-format-port' || e.source !== sandboxEl.contentWindow || !e.ports[0]) return;
  const port = e.ports[0];
  port.onmessage = (ev: MessageEvent) => {
    const d = ev.data;
    if (d?.ready) { fmtPort = port; pumpFormatJobs(); return; }
    const job = fmtJob;
    if (!job || port !== fmtPort || d?.id !== fmtId) return;
    fmtJob = null;
    if (fmtTimer !== null) { clearTimeout(fmtTimer); fmtTimer = null; }
    if (d.ok && d.result && typeof d.result.code === 'string') job.resolve(d.result as FormatResult);
    else job.reject(Object.assign(new Error(String(d?.error ?? '格式化 Worker 没有返回结果')), { parse: d?.ok === false }));
    pumpFormatJobs();
  };
});
function pumpFormatJobs(): void {
  if (fmtJob || fmtJobs.length === 0) return;
  let next = 0;
  for (let i = 1; i < fmtJobs.length; i++) if (fmtJobs[i].urgent > fmtJobs[next].urgent) next = i;
  const job = fmtJobs.splice(next, 1)[0];
  const port = fmtPort;
  if (!port) { job.reject(new Error('格式化 Worker 还没接上')); pumpFormatJobs(); return; }
  fmtJob = job;
  const id = ++fmtId;
  fmtTimer = window.setTimeout(() => {
    // 没回音：这个端口不再用（沙箱页重新加载时会交来新的），这一次按失败处理
    fmtTimer = null;
    if (fmtJob !== job) return;
    fmtJob = null;
    if (fmtPort === port) fmtPort = null;
    job.reject(new Error('格式化超时 (' + FMT_TIMEOUT_MS / 1000 + 's)'));
    pumpFormatJobs();
  }, FMT_TIMEOUT_MS);
  try { port.postMessage({ id, source: job.script.source }); } catch (e: any) {
    if (fmtTimer !== null) { clearTimeout(fmtTimer); fmtTimer = null; }
    fmtJob = null;
    if (fmtPort === port) fmtPort = null;
    job.reject(new Error('发给格式化 Worker 失败：' + String(e?.message ?? e)));
    pumpFormatJobs();
  }
}
/**
 * 格式化原始代码，结果记在脚本上（_formatted、_formattedOrigins、formattedPosOf）；这个脚本正显示着就换上格式化结果。
 * urgent：用户正在打开它（选中脚本）；否则是后台预先格式化（prefetchFormat）
 */
function formatScript(script: Script, urgent: boolean): void {
  if ((script as any)._formatted) return;
  if (fmtInFlight.has(script)) {
    // 已经排着（后台的）：提到最前
    const j = urgent ? fmtJobs.find((x) => x.script === script) : undefined;
    if (j) j.urgent = ++fmtUrgentSeq;
    return;
  }
  const viaWorker = new Promise<FormatResult>((resolve, reject) => {
    fmtJobs.push({ script, urgent: urgent ? ++fmtUrgentSeq : 0, resolve, reject });
    pumpFormatJobs();
  });
  const p = viaWorker.catch((err: any) => {
    if (err?.parse) throw err; // 解析不了：沙箱页里也一样，不再算一遍
    // 后台的不改走沙箱页（不占它的主线程），留到用户打开时再格式化
    if (!urgent) throw Object.assign(new Error('后台格式化没做成：' + String(err?.message ?? err)), { skip: true });
    rtLog('info', '格式化改在沙箱页里做（' + String(err?.message ?? err) + '）：' + shortUrl(script.url));
    return callSandbox('format', { code: script.source }) as Promise<FormatResult>;
  }).then((res) => {
    (script as any)._formatted = res.code;
    (script as any)._formattedOrigins = Array.isArray(res.lineOrigins) ? res.lineOrigins : undefined;
    (script as any)._formattedHl = res.hl;
    if (res.posMap) formattedPosOf.set(script, res.posMap);
    if (activeScript === script) {
      renderCodeWithLineNumbers(codeOriginal, res.code, { key: script.url + '|orig', origins: (script as any)._formattedOrigins ?? null }, res.hl);
      statsOriginal.textContent = `${formatBytes(res.code.length)} (已格式化)`;
      applyPauseMark(script, true);
      rejumpAfterFormat(script);
    }
  }, (err: any) => {
    if (err?.skip) return;
    console.warn('[OB-Recover] Format failed, using simple format:', err?.message ?? err);
    // Babel 解析失败时用简单格式化（加换行缩进）
    const simple = simpleFormat(script.source);
    (script as any)._formatted = simple;
    if (activeScript === script) {
      renderCodeWithLineNumbers(codeOriginal, simple);
      statsOriginal.textContent = `${formatBytes(simple.length)} (简单格式化)`;
    }
  }).finally(() => { if (fmtInFlight.get(script) === p) fmtInFlight.delete(script); });
  fmtInFlight.set(script, p);
}
/** 用户正在打开这个脚本：格式化原始代码（见 formatScript） */
function formatOriginal(script: Script): void {
  formatScript(script, true);
}
/** 后台预先格式化的脚本最大多少字符：实测格式化时的堆约是源码每个字符 170 字节（4.95 M 字符约 835 MB，在沙箱页的进程里，那里同时可能在生成还原视图）；更大的等用户打开时再格式化 */
const FMT_PREFETCH_MAX_CHARS = 6_000_000;
/** 调用栈上的这几个脚本先在后台格式化好：点调用栈的一行时左栏不用再等（只排还没格式化、没在格式化的） */
function prefetchFormat(list: Script[]): void {
  for (const sc of list) if (!(sc as any)._formatted && !fmtInFlight.has(sc) && sc.source.length <= FMT_PREFETCH_MAX_CHARS) formatScript(sc, false);
}

/** 简单格式化：在 ; } { 后插入换行，加基本缩进 */
function simpleFormat(code: string): string {
  let result = '';
  let indent = 0;
  let inStr = false;
  let strCh = '';

  for (let i = 0; i < code.length; i++) {
    const ch = code[i];

    // 字符串内不处理
    if (inStr) {
      result += ch;
      if (ch === '\\' && i + 1 < code.length) { result += code[++i]; continue; }
      if (ch === strCh) inStr = false;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      inStr = true;
      strCh = ch;
      result += ch;
      continue;
    }

    if (ch === '{') {
      indent++;
      result += ' {\n' + '    '.repeat(indent);
      continue;
    }
    if (ch === '}') {
      indent = Math.max(0, indent - 1);
      result += '\n' + '    '.repeat(indent) + '}';
      // } 后如果不是 else/catch/finally 则换行
      const next = code.slice(i + 1, i + 10).trimStart();
      if (!next.startsWith('else') && !next.startsWith('catch') && !next.startsWith('finally') && !next.startsWith(',') && !next.startsWith(')') && !next.startsWith(';')) {
        result += '\n' + '    '.repeat(indent);
      }
      continue;
    }
    if (ch === ';') {
      result += ';\n' + '    '.repeat(indent);
      continue;
    }

    result += ch;
  }
  return result;
}

// ── 工具 ──

function setStatus(text: string): void {
  // 2026-11-29 用户要求：工具栏状态前面不要对号
  statusEl.textContent = text.replace(/^✅\s*/, '');
}

function shortUrl(url: string): string {
  try {
    const u = new URL(url);
    // 取文件名 + query 参数（combo 类 URL 靠 query 区分）
    const pathname = u.pathname;
    const filename = pathname.split('/').pop() || pathname;
    const query = u.search ? u.search.slice(0, 60) : '';
    const display = filename + query;
    return display.length > 80 ? display.slice(0, 77) + '...' : display;
  } catch {
    return url.length > 80 ? url.slice(0, 77) + '...' : url;
  }
}

function formatBytes(n: number): string {
  if (n < 1024) return n + ' B';
  if (n < 1048576) return (n / 1024).toFixed(1) + ' KB';
  return (n / 1048576).toFixed(1) + ' MB';
}

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

// ── 断点位置：两栏跳到断点所在行 ──

/** 当前断点位置：所在脚本（URL + 源码全文，与列表里的脚本按内容匹配）与原文偏移；执行恢复后清除 */
let pauseMark: { url: string; source: string; offset: number } | null = null;

const isPauseScript = (script: Script | null): boolean =>
  !!pauseMark && !!script && script.url === pauseMark.url && script.source === pauseMark.source;

/** 行映射里不晚于 offset 的最近一行（下标）；没有映射时为 -1 */
// ── T 行：右栏里来自沙箱预解码的值用虚线标出（CSS Custom Highlight，不改 DOM） ──
/** 第 3 项：每个脚本（按 URL）断点时为 eval 字符串里的调用查到的值 */
const evalEvidenceByUrl = new Map<string, any[]>();

// ── Phase 5：变量语义命名。断点处的变量值与页面实际发出的请求字段对照（只在内存里比较，证据只记字段名、请求和长度） ──
const MAX_SNAPS = 30;
const MAX_WIRE = 200;
let snapSeq = 0;
const pauseSnaps: { url: string; id: number; values: ResolvedPauseValue[] }[] = [];
const wireRequests: { label: string; fields: WireField[] }[] = [];
const nameEvidenceByUrl = new Map<string, Map<string, NameEvidence>>();
/** 按代码结构推测的名字（断点所在函数里的 { K: v } 与 X.K = v），按脚本 URL、声明位置记下 */
const structuralByUrl = new Map<string, Map<number, StructuralItem>>();
let semanticRefresh: ReturnType<typeof setTimeout> | null = null;

function clearSemanticEvidence(): void {
  fieldObsByUrl.clear();
  observedKeyByUrl.clear();
  pauseSnaps.length = 0;
  wireRequests.length = 0;
  nameEvidenceByUrl.clear();
  structuralByUrl.clear();
  inlinePause = null;
  branchPause = null;
  constValuesByUrl.clear();
  globalValuesByUrl.clear();
}

/** 新证据加入后返回新增条数 */
function addNameEvidence(url: string, list: NameEvidence[]): number {
  let m = nameEvidenceByUrl.get(url);
  if (!m) { m = new Map(); nameEvidenceByUrl.set(url, m); }
  let added = 0;
  for (const e of list) {
    const k = [e.declStart, e.pauseId, e.request, e.where, e.path, e.match].join('|');
    if (!m.has(k)) { m.set(k, e); added++; }
  }
  if (added > 0) scheduleSemanticRefresh(url);
  return added;
}

/**
 * 2026-11-30 真实站点实测（x-20261130-02）：这个脚本每次重算 4–7 秒；请求接连到达时，每条新证据都发起一次重算，
 * 新一轮会作废还没提交的上一轮，忙的页面上右栏迟迟不变（用户：「_0x1c0044 之前还原成 requestBody，怎么又没了」）。
 * 改为同一脚本同时只跑一轮：跑的过程中又有新证据，只记下「还要再算」，这一轮照常提交（右栏先更新），结束后再带上全部新证据算一轮。
 */
const semanticBusy = new Set<Script>();
const semanticAgain = new Set<Script>();
function runSemanticRefresh(sc: Script): void {
  if (semanticBusy.has(sc)) { semanticAgain.add(sc); return; }
  semanticBusy.add(sc);
  const t0 = Date.now();
  void refreshRestoredView(sc)
    .then((r) => { if (r.committed) rtLog('info', '按请求证据更新了右栏：' + (r.view.semanticRenames?.length ?? 0) + ' 个变量改了名（' + (Date.now() - t0) + 'ms）'); })
    // 出错不再静默：记到 Runtime 日志，下次刷新再算
    .catch((e: any) => { rtLog('warn', '变量命名的右栏刷新失败：' + String(e && e.message ? e.message : e)); })
    .finally(() => {
      semanticBusy.delete(sc);
      if (semanticAgain.delete(sc)) runSemanticRefresh(sc);
    });
}

function scheduleSemanticRefresh(url: string): void {
  if (semanticRefresh) clearTimeout(semanticRefresh);
  semanticRefresh = setTimeout(() => {
    semanticRefresh = null;
    // 只重算已经有还原视图的脚本；其余脚本下次打开时带上证据
    for (const sc of scripts) if (sc.url === url && sc.recovered) runSemanticRefresh(sc);
  }, 150);
}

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
function fixedDeclsOf(script: Script): Set<number> {
  const out = new Set<number>();
  for (const c of ((script as any)._cryptoConstants ?? []) as { declStart: number }[]) out.add(c.declStart);
  for (const d of fixedBindingsOf(script)) out.add(d.declStart);
  return out;
}
/** 来自页面（运行时输入）的定值：要跨页面加载比较 */
function pageFixedDeclsOf(script: Script): Set<number> {
  const out = new Set<number>();
  const src = new Map(fixedBindingsOf(script).map((b) => [b.declStart, b.source]));
  for (const d of fixedDeclsOf(script)) if (src.get(d) !== 'code') out.add(d);
  return out;
}
/**
 * 2026-12-04 用户（mashangpa 第 8 题）：「Gas 的值是 "headers"，为什么没有解出来？」页面全局变量（脚本里只有读取、没有声明，page-globals.ts）：
 * 断点时读到的值按脚本 URL、名字记下（整个页面期间保留）。同一次加载里两次读到不同的值记为 changed（撤回）；跨加载按「URL|源码长度|g:名字」比较
 */
const globalValuesByUrl = new Map<string, Map<string, { value: string; kind: GlobalValueKind; truncated: boolean; changed: boolean; from?: 'script' }>>();
function globalLoadKey(script: Script, name: string): string { return script.url + '|' + script.source.length + '|g:' + name; }
function fixedGlobalsFor(script: Script): { name: string; value: string; kind: GlobalValueKind; truncated: boolean; changed: boolean; loads: LoadStability; from?: 'script' }[] {
  const m = globalValuesByUrl.get(script.url);
  if (!m || !m.size) return [];
  return [...m].map(([name, g]) => ({ name, value: g.value, kind: g.kind, truncated: g.truncated, changed: g.changed, loads: loadStatus(globalLoadKey(script, name)), ...(g.from ? { from: g.from } : {}) }));
}
function recordGlobalValues(url: string, list: GlobalValue[], gone: string[] = []): void {
  let m = globalValuesByUrl.get(url);
  if (!m) { m = new Map(); globalValuesByUrl.set(url, m); }
  let fresh = false;
  // 2026-12-04 DeepSeek 复核问题 2：之前读到字符串，这次读到的是对象（或被删掉）：同样算两次读到的不同，撤回
  for (const name of gone) {
    const prev = m.get(name);
    if (prev && !prev.changed) { prev.changed = true; fresh = true; }
  }
  for (const v of list) {
    const prev = m.get(v.name);
    if (!prev) {
      if (m.size >= 2000) continue;
      m.set(v.name, { value: v.value, kind: v.kind, truncated: v.truncated, changed: false, ...(v.from ? { from: v.from } : {}) });
      if (!v.truncated) fresh = true;
    } else if (prev.value !== v.value || prev.kind !== v.kind) {
      // 同一次页面加载里读到不同的值：撤回、不再换（值留着最后读到的，供显示）
      if (!prev.changed) fresh = true;
      prev.changed = true;
      prev.value = v.value;
      prev.kind = v.kind;
      prev.truncated = v.truncated;
    }
  }
  if (fresh) scheduleSemanticRefresh(url);
  const sc = scripts.find((x) => x.url === url);
  if (sc) void noteLoads(sc, list.filter((v) => !v.truncated).map((v) => ({ key: globalLoadKey(sc, v.name), value: v.value }))).catch((e: any) => rtLog('warn', '跨页面加载比较页面全局变量失败：' + String(e?.message ?? e)));
}
function fixedValuesFor(script: Script): { declStart: number; value: string; kind: ConstKind; loads: LoadStability }[] {
  const m = constValuesByUrl.get(script.url);
  const fixed = fixedDeclsOf(script);
  if (!m || !fixed.size) return [];
  const out: { declStart: number; value: string; kind: ConstKind; loads: LoadStability }[] = [];
  for (const d of fixed) { const v = m.get(d); if (v && !v.truncated) out.push({ declStart: d, value: v.value, kind: v.kind, loads: loadStatus(loadKeyOf(script, d)) }); }
  return out;
}

// ── 跨页面加载比较定值（2026-12-01 用户：「TimeStamp 要还原算法，不能变成定值；key、iv 这种固定的可以」）──
// qccqcc 实测（scripts/p47-qcc-field-stability.ts）：key、IV、TimesTamp 都来自页面给的 qccppm，同一次加载里都不变，只看一次分不出哪些能写死。
// 来自页面的定值（value-source.ts 判断来源）：每次断点读到，按「脚本 URL|源码长度|声明位置」记下值的加盐哈希（不存值）和读到它的页面加载编号；
// 至少两次不同的加载读到同一个哈希 → stable，右栏才写成字面量；读到过不同的 → differs，不再换、声明后写明。
// 按网站存在 chrome.storage.local，「清理这个网站的缓存」一并清掉
type LoadRec = { h: string; loads: string[]; differs: boolean };
const randomId = () => Array.from(crypto.getRandomValues(new Uint8Array(8))).map((x) => x.toString(16).padStart(2, '0')).join('');
let pageLoadId = randomId();
let loadStore: { key: string; recs: Record<string, LoadRec> } | null = null;
let loadStoreSave: ReturnType<typeof setTimeout> | null = null;
let valueSalt: string | null = null;
async function loadStoreKey(): Promise<string> { return 'ob_recover_loads_' + (await getCacheKey()).replace('ob_recover_scripts_', ''); }
async function ensureLoadStore(): Promise<Record<string, LoadRec>> {
  const key = await loadStoreKey();
  if (loadStore && loadStore.key === key) return loadStore.recs;
  const got = await chrome.storage.local.get([key, 'ob_recover_value_salt']);
  valueSalt = typeof got.ob_recover_value_salt === 'string' ? got.ob_recover_value_salt : null;
  if (!valueSalt) { valueSalt = randomId() + randomId() + randomId() + randomId(); await chrome.storage.local.set({ ob_recover_value_salt: valueSalt }); }
  loadStore = { key, recs: (got[key] && typeof got[key] === 'object') ? got[key] : {} };
  return loadStore.recs;
}
async function hashValue(v: string): Promise<string> {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(valueSalt + '\u0000' + v));
  return Array.from(new Uint8Array(d)).slice(0, 16).map((x) => x.toString(16).padStart(2, '0')).join('');
}
function loadKeyOf(script: Script, declStart: number): string { return script.url + '|' + script.source.length + '|' + declStart; }
function loadStatus(key: string): LoadStability {
  const r = loadStore?.recs[key];
  if (!r) return 'unconfirmed';
  if (r.differs) return 'differs';
  return r.loads.length >= 2 ? 'stable' : 'unconfirmed';
}
/** 断点读到来自页面的定值：记下这次加载的哈希；结论变了（unconfirmed → stable / differs）时重算右栏 */
async function noteLoadValues(script: Script, list: { declStart: number; value: string; truncated: boolean }[]): Promise<void> {
  const want = pageFixedDeclsOf(script);
  await noteLoads(script, list.filter((v) => want.has(v.declStart) && !v.truncated).map((v) => ({ key: loadKeyOf(script, v.declStart), value: v.value })));
}
/** 按键记下这次页面加载读到的值的哈希（定值按声明位置，页面全局变量按名字）；结论变了时重算右栏 */
async function noteLoads(script: Script, vals: { key: string; value: string }[]): Promise<void> {
  if (!vals.length) return;
  // 「之前」取在读入存储之前：面板刚打开时右栏按 unconfirmed 算的，存储里已是 stable 的也要重算一次
  const befores = new Map(vals.map((v) => [v.key, loadStatus(v.key)]));
  const recs = await ensureLoadStore();
  let changed = false;
  for (const v of vals) {
    const key = v.key;
    const before = befores.get(key);
    const hv = await hashValue(v.value);
    const r = recs[key];
    if (!r) recs[key] = { h: hv, loads: [pageLoadId], differs: false };
    else if (r.h !== hv) { r.differs = true; r.h = hv; if (!r.loads.includes(pageLoadId)) r.loads.push(pageLoadId); }
    else if (!r.loads.includes(pageLoadId)) { r.loads.push(pageLoadId); if (r.loads.length > 5) r.loads.shift(); }
    if (loadStatus(key) !== before) changed = true;
  }
  const keys = Object.keys(recs);
  if (keys.length > 3000) for (const k of keys.slice(0, keys.length - 3000)) delete recs[k];
  if (loadStoreSave) clearTimeout(loadStoreSave);
  const store = loadStore;
  loadStoreSave = setTimeout(() => { loadStoreSave = null; if (store) void chrome.storage.local.set({ [store.key]: store.recs }); }, 800);
  if (changed) scheduleSemanticRefresh(script.url);
}

function semanticPlanFor(url: string) {
  const m = nameEvidenceByUrl.get(url);
  const st = structuralByUrl.get(url);
  if ((!m || m.size === 0) && (!st || st.size === 0)) return [];
  return planSemanticNames(m ? [...m.values()] : [], st ? [...st.values()] : []);
}

/** DevTools 网络记录里的 XHR / fetch（以及带正文的其他请求）：拆成字段，与已有的断点值对照 */
function recordWireRequest(entry: any): void {
  const req = entry && entry.request;
  if (!req || typeof req.url !== 'string' || !/^https?:/i.test(req.url)) return;
  const type = String(entry._resourceType || '').toLowerCase();
  if (!(type === 'xhr' || type === 'fetch' || (req.postData && req.postData.text))) return;
  const fields = extractWireFields(req);
  if (fields.length === 0) return;
  const label = requestLabel(req);
  wireRequests.push({ label, fields });
  if (wireRequests.length > MAX_WIRE) wireRequests.shift();
  for (const snap of pauseSnaps) addNameEvidence(snap.url, matchPauseValues(snap.id, snap.values, label, fields));
}

/** 断点处的变量值（manual-panel 已对到原文声明）：留作对照，并与已经发出的请求比一遍；返回新增的证据条数 */
/**
 * 对象字段的累计观测（observed-fields.ts）：按脚本 URL，跨多次暂停；页面刷新或清理缓存时清空。
 * 同一个字段在至少 2 次不同的暂停里读到同一个值（且从没读到别的值）时，右栏把读取换成常量（2026-11-30 用户：baseURL 这种定值自己定义一下）
 */
const fieldObsByUrl = new Map<string, Map<string, FieldObservation>>();
const observedKeyByUrl = new Map<string, string>();
function observedFieldsFor(url: string): ObservedField[] {
  if (!observedFieldsOn()) return [];
  const acc = fieldObsByUrl.get(url);
  return acc ? observedConstantFields(acc) : [];
}

/** 用户关掉过反调试提示：这个面板里不再自动弹出 */
let antidebugBannerClosed = false;
// 2026-12-06 jianyu360 实测：停过以后只继续不刷新，页面的进程照样占满 CPU、20 秒涨到 2 GB（页面按耗时发现自己被停过）；勾上设置再刷新才正常
document.getElementById('antidebug-hold-reload')?.addEventListener('click', () => {
  if (!rtPort || inspectedTabId === undefined) return;
  try { rtPort.postMessage({ type: 'debugger-resume', tabId: inspectedTabId }); } catch { /* 端口断了：刷新照做 */ }
  const hold = document.getElementById('antidebug-hold');
  if (hold) hold.hidden = true;
  setTimeout(() => { try { chrome.devtools.inspectedWindow.reload({}); } catch { /* 不在 DevTools 里（测试页）：没有可刷新的页面 */ } }, 200);
});
document.getElementById('antidebug-hold-resume')?.addEventListener('click', () => {
  if (!rtPort || inspectedTabId === undefined) return;
  try { rtPort.postMessage({ type: 'debugger-resume', tabId: inspectedTabId }); } catch { /* 端口断了：重新连接后页面会继续 */ }
});
document.getElementById('antidebug-banner-close')?.addEventListener('click', () => { const b = document.getElementById('antidebug-banner'); if (b) b.hidden = true; antidebugBannerClosed = true; });

/** 2026-12-01 设置「自动跳过页面里的 debugger 语句」（无限 debugger；默认打开）：连接时、切换时告诉后台 */
const SKIP_DEBUGGER_KEY = 'ob_recover_skip_debugger';
const skipDebuggerBox = document.getElementById('opt-skip-debugger') as HTMLInputElement | null;
if (skipDebuggerBox) skipDebuggerBox.checked = localStorage.getItem(SKIP_DEBUGGER_KEY) !== '0';
function sendSkipDebuggerSetting(): void {
  if (!rtPort) return;
  try { rtPort.postMessage({ type: 'debugger-set-skip-statements', tabId: inspectedTabId, enabled: skipDebuggerBox ? skipDebuggerBox.checked : true }); } catch { /* 端口已断开 */ }
}
skipDebuggerBox?.addEventListener('change', () => {
  localStorage.setItem(SKIP_DEBUGGER_KEY, skipDebuggerBox.checked ? '1' : '0');
  sendSkipDebuggerSetting();
  rtLog('info', skipDebuggerBox.checked ? '已打开：自动跳过页面里的 debugger 语句' : '已关闭：页面里的 debugger 语句照常暂停');
});

/** 设置「断点读到的字段值直接替换」（2026-11-30，默认打开）；切换后重算当前脚本的还原视图 */
const OBSERVED_KEY = 'ob_recover_observed_fields';
const observedBox = document.getElementById('opt-observed-fields') as HTMLInputElement | null;
if (observedBox) observedBox.checked = localStorage.getItem(OBSERVED_KEY) !== '0';
function observedFieldsOn(): boolean { return observedBox ? observedBox.checked : true; }
observedBox?.addEventListener('change', () => {
  localStorage.setItem(OBSERVED_KEY, observedBox.checked ? '1' : '0');
  observedKeyByUrl.clear();
  if (activeScript && typeof activeScript.recovered === 'string') void refreshRestoredView(activeScript).catch((e: any) => rtLog('warn', '切换字段值替换后重算失败：' + String(e?.message ?? e)));
});

function recordPauseValues(url: string, data: { values: ResolvedPauseValue[]; structural: StructuralItem[]; pause?: number; fieldValues?: ResolvedPauseValue[] }): number {
  if (typeof data.pause === 'number') {
    // 2026-11-30 用户：「config.method 的值是 post，第一次就能定下来，直接替换」。读到 1 次就在右栏直接替换，以后读到不同的值撤回；
    // Runtime 日志写明哪些字段换了、哪些撤回了（过程看得见）
    const fv = data.fieldValues ?? data.values;
    let acc = fieldObsByUrl.get(url);
    if (!acc) { acc = new Map(); fieldObsByUrl.set(url, acc); }
    const fkey = (f: { declStart: number; field: string }) => f.declStart + '|' + f.field;
    const before = new Map(observedConstantFields(acc).map((f) => [fkey(f), f]));
    recordFieldObservations(acc, data.pause, fv);
    const nowList = observedConstantFields(acc);
    const now = new Map(nowList.map((f) => [fkey(f), f]));
    // 读到的次数变了不重算（只有替换的字段或值变了才重算右栏）
    const key = nowList.map((f) => fkey(f) + '|' + f.kind + '|' + f.value).join(',');
    if (observedFieldsOn() && key !== (observedKeyByUrl.get(url) ?? '')) { observedKeyByUrl.set(url, key); scheduleSemanticRefresh(url); }
    if (observedFieldsOn()) {
      const nameAt = new Map<number, string>();
      for (const v of fv) nameAt.set(v.declStart, v.name);
      const label = (f: { declStart: number; field: string }) => (nameAt.get(f.declStart) ?? '?') + '.' + f.field;
      const added: string[] = [];
      const withdrawn: string[] = [];
      for (const [k, f] of now) if (!before.has(k) && nameAt.has(f.declStart)) added.push(label(f) + ' = ' + fieldValueText(f.value, f.kind, 40));
      for (const [k, f] of before) if (!now.has(k)) withdrawn.push(label(f));
      const list = (xs: string[]) => xs.slice(0, 6).join('、') + (xs.length > 6 ? ' 等 ' + xs.length + ' 个' : '');
      if (added.length) rtLog('info', '字段值：' + list(added) + ' 按断点读到的值在右栏直接替换（代码里写过这个字段、或对象可能被别处改写的除外，见转换报告；以后读到不同的值会撤回）');
      if (withdrawn.length) rtLog('info', '字段值：' + list(withdrawn) + ' 这次读到的值与之前不同，撤回替换，右栏恢复成读取');
    }
  }
  const values = data.values;
  let st = structuralByUrl.get(url);
  if (!st) { st = new Map(); structuralByUrl.set(url, st); }
  let newStructural = false;
  for (const x of data.structural) if (!st.has(x.declStart)) { st.set(x.declStart, x); newStructural = true; }
  if (newStructural) scheduleSemanticRefresh(url);
  const snap = { url, id: ++snapSeq, values };
  pauseSnaps.push(snap);
  if (pauseSnaps.length > MAX_SNAPS) pauseSnaps.shift();
  let n = 0;
  for (const w of wireRequests) n += addNameEvidence(url, matchPauseValues(snap.id, values, w.label, w.fields));
  return n;
}
const SANDBOX_HL = 'ob-sandbox';
function markSandboxValues(script: Script): void {
  const reg = (globalThis as any).CSS?.highlights;
  const HighlightCtor = (globalThis as any).Highlight;
  if (!reg || !HighlightCtor) return;
  const s: any = script;
  const caps = (manualPanel?.getCaptures() ?? []).filter((c) => c.manualSource === 'sandbox' && c.captureStatus === 'success' && c.scriptUrl === script.url);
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

function lineForOffset(origins: number[] | undefined, offset: number): number {
  if (!origins) return -1;
  let best = -1;
  let bestOff = -1;
  for (let i = 0; i < origins.length; i++) {
    const o = origins[i];
    if (o >= 0 && o <= offset && o > bestOff) { best = i; bestOff = o; }
  }
  return best;
}

// ── 断点时两栏行尾显示变量此刻的值（CSS ::after 画出，复制、搜索、光标都不受影响；继续运行后清除） ──
let inlinePause: { url: string; start: number; end: number; nested: [number, number][]; map: Map<string, string>; full: Map<string, string>; refs: Map<string, { objectId: string; pauseId: number }> } | null = null;
const INLINE_MAX = 6;
/**
 * Phase 6：断点所在函数这一次调用走了哪些分支（manual-panel 给出）。确定没走的块里的行变暗（class cov-skip），
 * 分支所在行的行尾写走向（与「此刻的值」一起放在 data-inline 里）。继续运行时清除
 */
let branchPause: { url: string; notes: { start: number; text: string }[]; dims: [number, number][] } | null = null;

// ── 定值（2026-11-29 用户：「_0x528173 不是定值吗？哪些是定值显示出来，太长用省略号，点一下上方出现完整的值」） ──
// 还原视图按加密库参数约定认出、且从未重新赋值的 key / iv / 密钥文本等（script._cryptoConstants）；
// 断点时读到一次值后整个页面期间都显示（定值不会变），在两栏里出现这个名字的每一行行尾。点行尾在上方弹出完整的值
type ConstKind = 'string' | 'number' | 'boolean';
const constValuesByUrl = new Map<string, Map<number, { value: string; kind: ConstKind; truncated: boolean }>>();
const CONST_SHORT = 28;
function constDisplay(v: { value: string; kind: ConstKind; truncated: boolean }): { short: string; full: string } {
  const full = v.kind === 'string' ? JSON.stringify(v.value) + (v.truncated ? '（读到的值被截断在 2000 字符）' : '') : v.value;
  const body = v.kind === 'string' ? JSON.stringify(v.value.length > CONST_SHORT ? v.value.slice(0, CONST_SHORT) : v.value) : v.value;
  const short = v.kind === 'string' && v.value.length > CONST_SHORT ? body.slice(0, -1) + '…"' : body;
  return { short, full };
}

/**
 * 2026-12-01 用户：「代码最后的黄色写在注释 // 原名… 的前面，点击黄色的那些值可以展开」。
 * 黄色说明不再用整行的 ::after（只能排在行尾、注释后面），改成在行尾 // 注释前面插一个空元素，文字用它的 ::before 画：
 * 元素里没有文字节点，复制、搜索、光标、行列换算都不受影响。行被重新上色（innerHTML 换掉）后由 placeInlineMarker 补回。
 * 点它弹出这一行每一项的完整值（可选中复制）。
 */
const inlineItemsOfTd = new WeakMap<Element, { name: string; full: string; ref?: { objectId: string; pauseId: number } }[]>();
function placeInlineMarker(td: Element): void {
  const text = td.getAttribute('data-inline');
  let m = td.querySelector(':scope > .inl') as HTMLElement | null;
  if (!text) { m?.remove(); return; }
  if (!m) { m = document.createElement('span'); m.className = 'inl'; m.title = '点开看完整的值'; }
  m.setAttribute('data-inline', text);
  // 行尾的 // 注释前面；整行只有注释、或注释后面还有代码时放在行尾
  let before: Node | null = null;
  const coms = td.querySelectorAll(':scope > .tk-com');
  const last = coms[coms.length - 1] as HTMLElement | undefined;
  if (last && (last.textContent || '').startsWith('//')) {
    let tail = true;
    for (let n = last.nextSibling; n; n = n.nextSibling) if (n !== m && (n.textContent || '').trim()) { tail = false; break; }
    let head = false;
    for (let n = td.firstChild; n && n !== last; n = n.nextSibling) if (n !== m && (n.textContent || '').trim()) { head = true; break; }
    if (tail && head) before = last;
  }
  if (m.parentNode !== td || m.nextSibling !== before) td.insertBefore(m, before);
}

/**
 * 行尾说明的逐行做法：decorateInline 每次按当时的状态给每栏生成一个，标完已有的行后留着。
 * 2026-12-05 大文件渐进渲染：之后才填上的块按它补上（见 fillChunk）
 */
const inlineDecorators = new WeakMap<HTMLPreElement, (row: HTMLTableRowElement) => void>();

function decorateInline(): void {
  for (const pre of [codeOriginal, codeRecovered]) {
    inlineDecorators.delete(pre);
    pre.querySelectorAll('td.line-code > .inl').forEach((m) => m.remove());
    pre.querySelectorAll('td.line-code[data-inline]').forEach((td) => td.removeAttribute('data-inline'));
    pre.querySelectorAll('tr.code-row.cov-skip').forEach((tr) => tr.classList.remove('cov-skip'));
  }
  const sc: any = activeScript;
  if (!sc) return;
  const ip = inlinePause && inlinePause.url === sc.url ? inlinePause : null;
  const bp = branchPause && branchPause.url === sc.url ? branchPause : null;
  // 已经读到值的定值
  const store = constValuesByUrl.get(sc.url);
  const consts = store ? ((sc._cryptoConstants ?? []) as { declStart: number; original: string; name: string }[]).map((c) => ({ ...c, v: store.get(c.declStart) })).filter((c) => !!c.v) : [];
  if (!ip && !bp && consts.length === 0) return;
  const inRange = (o: number) => !!ip && o >= ip.start && o < ip.end && !ip.nested.some(([x, y]) => o >= x && o < y);
  // 新名字 → 原名。可读名字会在不同函数里重复（item、config……）：同名的按声明位置排好，查的时候取这一行之前最近的那个声明
  const renameList = new Map<string, { original: string; declStart: number }[]>();
  for (const r of (sc._semanticRenames ?? []) as { original: string; renamedTo: string; declStart: number }[]) {
    const list = renameList.get(r.renamedTo) ?? [];
    list.push({ original: r.original, declStart: r.declStart });
    renameList.set(r.renamedTo, list);
  }
  for (const list of renameList.values()) list.sort((a, b) => a.declStart - b.declStart);
  let lineOrigin = -1;
  const renames = {
    get(name: string): string | undefined {
      const list = renameList.get(name);
      if (!list) return undefined;
      if (list.length === 1 || lineOrigin < 0) return list[0].original;
      let lo = 0, hi = list.length - 1, ans = 0;
      while (lo <= hi) { const mid = (lo + hi) >> 1; if (list[mid].declStart <= lineOrigin) { ans = mid; lo = mid + 1; } else hi = mid - 1; }
      return list[ans].original;
    },
  };
  const renamedOf = new Map<string, string>((sc._semanticRenames ?? []).map((r: any) => [r.original, r.renamedTo]));
  const panes: { pre: HTMLPreElement; origins: number[] | null; renames: { get(name: string): string | undefined } | null }[] = [
    { pre: codeOriginal, origins: sc._formatted ? sc._formattedOrigins : lineStartOffsets(sc.source), renames: null },
    { pre: codeRecovered, origins: typeof sc.recovered === 'string' ? sc._recoveredOrigins : null, renames },
  ];
  for (const { pre, origins, renames: rn } of panes) {
    if (!Array.isArray(origins)) continue;
    // 分支说明挂在分支语句起点所在的那一行
    const tails = new Map<number, string[]>();
    for (const n of bp?.notes ?? []) {
      const i = lineForOffset(origins, n.start);
      if (i < 0) continue;
      if (!tails.has(i)) tails.set(i, []);
      tails.get(i)!.push('⑂ ' + n.text);
    }
    const full = (name: string, short: string) => (ip ? ip.full.get(name) ?? short : short);
    // 这一栏里定值显示成什么名字（右栏改过名的用新名字）
    const cs = consts.map((c) => ({ shown: rn ? (renamedOf.get(c.original) ?? c.original) : c.original, original: c.original, d: constDisplay(c.v!) }));
    const decorate = (row: HTMLTableRowElement): void => {
      const ln = Number(row.dataset.ln);
      const o = origins[ln];
      lineOrigin = typeof o === 'number' ? o : -1;
      if (bp && o >= 0 && bp.dims.some(([x, y]) => o >= x && o < y)) row.classList.add('cov-skip');
      const parts: string[] = [...(tails.get(ln) ?? [])];
      const td = row.querySelector('td.line-code');
      if (!td) return;
      const raw = td.textContent || '';
      const needInline = ip && o >= 0 && inRange(o);
      const hasConst = cs.some((c) => raw.includes(c.shown));
      if (!needInline && !hasConst && parts.length === 0) return;
      // 注释和字符串里的名字不算
      const text = (needInline || hasConst) ? raw.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/g, '""').replace(/\/\/.*$/, '') : '';
      const used = new Set<string>();
      const shownConsts: { name: string; full: string; ref?: { objectId: string; pauseId: number } }[] = (tails.get(ln) ?? []).map((t) => ({ name: '分支', full: t.replace(/^⑂ /, '') }));
      if (hasConst) {
        for (const c of cs) {
          if (!new RegExp('(^|[^\\w$.])' + c.shown.replace(/\$/g, '\\$') + '(?![\\w$])').test(text)) continue;
          used.add(c.shown);
          parts.push(c.shown + ' = ' + c.d.short + '（定值）');
          shownConsts.push({ name: c.shown + (c.shown !== c.original ? '（原名 ' + c.original + '）' : ''), full: c.d.full });
        }
      }
      if (needInline) {
        let k = 0;
        // 对象字段：name.field（右栏解码后是点号写法），有断点时读到的字段值就显示
        for (const m of text.matchAll(/(^|[^\w$.])([A-Za-z_$][\w$]*)\.([A-Za-z_$][\w$]*)/g)) {
          const shown = m[2] + '.' + m[3];
          if (used.has(shown)) continue;
          const key = (rn?.get(m[2]) ?? m[2]) + '.' + m[3];
          const v = ip!.map.get(key);
          if (v === undefined) continue;
          used.add(shown);
          parts.push(shown + ' = ' + v);
          shownConsts.push({ name: shown, full: full(key, v) });
          if (++k >= INLINE_MAX) break;
        }
        for (const m of text.matchAll(/[A-Za-z_$][\w$]*/g)) {
          if (k >= INLINE_MAX) break;
          const shown = m[0];
          if (used.has(shown) || (m.index! > 0 && text[m.index! - 1] === '.')) continue;
          const key = rn?.get(shown) ?? shown;
          const v = ip!.map.get(key);
          if (v === undefined) continue;
          used.add(shown);
          parts.push(shown + ' = ' + v);
          const ref = ip!.refs.get(key);
          shownConsts.push({ name: shown + (key !== shown ? '（原名 ' + key + '）' : ''), full: full(key, v), ...(ref ? { ref } : {}) });
          if (++k >= INLINE_MAX) break;
        }
      }
      if (shownConsts.length) inlineItemsOfTd.set(td, shownConsts); else inlineItemsOfTd.delete(td);
      if (parts.length) { td.setAttribute('data-inline', parts.join(', ')); placeInlineMarker(td); }
    };
    inlineDecorators.set(pre, decorate);
    pre.querySelectorAll<HTMLTableRowElement>('tr.code-row').forEach(decorate);
  }
}

/**
 * 2026-12-01 用户：「点击黄色高亮显示的这些函数要用主题，然后前面的这些变量加粗，这样可以分清楚」。
 * 一行：变量名加粗（「（原名 …）」淡一点）＝ 值按代码栏配色；函数先按原样上色，格式化好了换成分行的写法
 */
function constRow(c: { name: string; full: string; ref?: { objectId: string; pauseId: number } }, onFull?: () => void): HTMLElement {
  const d = document.createElement('div');
  d.className = 'const-full-row';
  if (c.name === '分支') { d.textContent = '⑂ ' + c.full; return d; }
  const k = c.name.indexOf('（');
  const nm = document.createElement('b');
  nm.className = 'const-full-name';
  nm.textContent = k > 0 ? c.name.slice(0, k) : c.name;
  d.appendChild(nm);
  if (k > 0) { const o = document.createElement('span'); o.className = 'const-full-orig'; o.textContent = c.name.slice(k); d.appendChild(o); }
  d.appendChild(document.createTextNode(' = '));
  const val = document.createElement('span');
  val.className = 'const-full-val';
  showCodeValue(val, c.full, onFull);
  d.appendChild(val);
  // 2026-12-02 用户：点开行尾黄色的值，对象也要完整、不用省略号。断点时读到的是 V8 的预览；按对象句柄取完整写法（同一次暂停里有效）
  if (c.ref && manualPanel) {
    void manualPanel.fullObject(c.ref.objectId, c.ref.pauseId).then((t) => {
      if (t && val.isConnected) { showCodeValue(val, t, onFull); onFull?.(); }
    }).catch(() => { /* 取不到就留着预览 */ });
  }
  return d;
}
/**
 * 2026-12-01 用户：「对象改成一行就一个值，键加粗」。对象预览一行一个「键: 值」，键加粗，值按代码栏配色；
 * 长字符串折行时接着缩进（悬挂缩进），不和下一个键混在一起
 */
/** 一行：depth 层缩进（每层两格）；内容行折行时悬挂缩进两格，括号行与它所属的键对齐 */
function structRow(html: string, depth: number, brace: boolean): HTMLElement {
  const d = document.createElement('div');
  d.className = brace ? 'obj-brace' : 'obj-row';
  d.style.paddingLeft = (brace ? 2 * depth : 2 * depth + 2) + 'ch';
  d.style.textIndent = brace ? '0' : '-2ch';
  d.innerHTML = html;
  return d;
}
/**
 * 2026-12-02 用户：「悬停在上面时，对象的话能不能显示完整，不用省略号」。完整写法里有嵌套的对象和数组：
 * 每一层对象都一行一个键（键加粗），数组里有对象或数组时一行一个元素，只有简单值的数组留在一行。
 * 2026-12-02 用户：「对象里面的对象、数组这些显示的时候先收起来，点击才能查看」。最外层展开；里面的对象、数组（排得成多行的）
 * 先收成一行「▸ 键: {前几项, …}」，点一下展开（▾），再点收起；展开后里面的对象、数组同样先收着。
 * prefix 是这一层开头的「键: 」（HTML），suffix 是结尾的逗号；onResize 在展开、收起后调用（提示框重新摆放）。
 * 排不成多行（不是对象、简单数组）返回 false
 */
function structRows(text: string, depth: number, prefix: string, suffix: string, out: HTMLElement[], onResize?: () => void, collapsed = false): boolean {
  const st = parseStruct(text);
  if (!st || (st.kind === 'array' && !arrayNeedsRows(st))) return false;
  if (collapsed) { out.push(structNode(st, depth, prefix, suffix, onResize)); return true; }
  const [open, close] = st.kind === 'object' ? ['{', '}'] : ['[', ']'];
  out.push(structRow(prefix + esc((st.head ? st.head + ' ' : '') + open), depth, depth === 0 && prefix === ''));
  structChildren(st, depth, out, onResize);
  out.push(structRow(esc(close) + suffix, depth, true));
  return true;
}
/** 一层对象或数组的内容：一行一个键或元素，里面的对象、数组先收着 */
function structChildren(st: StructParts, depth: number, out: HTMLElement[], onResize?: () => void): void {
  const n = st.kind === 'object' ? st.entries.length : st.items.length;
  for (let i = 0; i < n; i++) {
    const comma = i < n - 1 || st.more ? ',' : '';
    const e = st.kind === 'object' ? st.entries[i] : null;
    const pre = e ? '<b class="obj-key">' + esc(e.key) + '</b>' + esc(e.sep) : '';
    const value = e ? e.value : (st as { items: string[] }).items[i];
    if (!structRows(value, depth + 1, pre, comma, out, onResize, true)) out.push(structRow(pre + highlightLines([value])[0] + comma, depth + 1, false));
  }
  if (st.more) out.push(structRow('…', depth + 1, false));
}
/** 收起的对象或数组：一行摘要，点一下展开成一行一个键（第一次展开时才排），再点收起 */
function structNode(st: StructParts, depth: number, prefix: string, suffix: string, onResize?: () => void): HTMLElement {
  const box = document.createElement('div');
  box.className = 'obj-node';
  const [open, close] = st.kind === 'object' ? ['{', '}'] : ['[', ']'];
  const collapsedHtml = '<span class="obj-toggle">▸</span>' + prefix + '<span class="obj-summary">' + highlightLines([structSummary(st)])[0] + '</span>' + suffix;
  const openHtml = '<span class="obj-toggle">▾</span>' + prefix + esc((st.head ? st.head + ' ' : '') + open);
  const head = structRow(collapsedHtml, depth, false);
  head.classList.add('obj-head');
  head.title = '点击展开';
  const kids = document.createElement('div');
  kids.className = 'obj-kids';
  kids.hidden = true;
  let built = false;
  // 按下时不挪动选区（悬停提示是按代码里的选区显示的）
  head.addEventListener('mousedown', (e) => e.preventDefault());
  head.addEventListener('click', (e) => {
    e.stopPropagation();
    const opening = kids.hidden;
    if (opening && !built) {
      const rows: HTMLElement[] = [];
      structChildren(st, depth, rows, onResize);
      rows.push(structRow(esc(close) + suffix, depth, true));
      kids.replaceChildren(...rows);
      built = true;
    }
    kids.hidden = !opening;
    head.innerHTML = opening ? openHtml : collapsedHtml;
    head.title = opening ? '点击收起' : '点击展开';
    box.classList.toggle('open', opening);
    onResize?.();
  });
  box.append(head, kids);
  return box;
}
/** 值按代码栏配色显示；对象一行一个键；是函数时（完整的，没被截断）在沙箱里格式化后换成分行的写法 */
function showCodeValue(el: HTMLElement, text: string, onFormatted?: () => void): void {
  const rows: HTMLElement[] = [];
  if (structRows(text, 0, '', '', rows, onFormatted)) { el.classList.add('obj-rows'); el.replaceChildren(...rows); return; }
  const show = (code: string) => { el.innerHTML = highlightLines(code.split('\n')).join('\n'); };
  const isFn = /^(async\s+)?function\b|^class\b|^\(?[\w$,\s]*\)?\s*=>/.test(text) && !text.endsWith('…');
  const hit = isFn ? fnFormatCache.get(text) : undefined;
  show(hit ?? text);
  if (!isFn || hit !== undefined) return;
  void callSandbox('format', { code: 'var __ob_fn__ = ' + text + ';' }).then((res: any) => {
    const c = String(res?.code ?? '');
    if (!c.startsWith('var __ob_fn__ = ')) { fnFormatCache.set(text, text); return; }
    const code = c.slice('var __ob_fn__ = '.length).replace(/;\s*$/, '');
    fnFormatCache.set(text, code);
    if (el.isConnected) { show(code); onFormatted?.(); }
  }).catch(() => { fnFormatCache.set(text, text); });
}

// 点行尾的定值说明：在这一行上方弹出完整的值（可选中复制）；点别处或 Esc 关闭
const constPop = document.createElement('div');
constPop.className = 'const-full';
constPop.hidden = true;
document.body.appendChild(constPop);
constPop.addEventListener('mousedown', (e) => e.stopPropagation());
document.addEventListener('mousedown', () => { constPop.hidden = true; });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') constPop.hidden = true; });
for (const pre of [codeOriginal, codeRecovered]) {
  // 按在黄色说明上不移动光标、不开始选中
  pre.addEventListener('mousedown', (e: MouseEvent) => { if ((e.target as Element | null)?.closest?.('.inl')) e.preventDefault(); });
  pre.addEventListener('click', (e: MouseEvent) => {
    const mk = (e.target as Element | null)?.closest?.('.inl') as HTMLElement | null;
    const td = mk?.closest('td.line-code');
    const list = td ? inlineItemsOfTd.get(td) : undefined;
    if (!mk || !td || !list || !list.length) return;
    const place = (): void => {
      const rr = mk.getBoundingClientRect();
      const w = Math.min(window.innerWidth - 16, 640);
      constPop.style.maxWidth = w + 'px';
      const ph = constPop.getBoundingClientRect().height;
      constPop.style.left = Math.max(8, Math.min(rr.left, window.innerWidth - w - 8)) + 'px';
      // 默认在这一行下面展开，下面放不下再放上面
      constPop.style.top = (rr.bottom + 4 + ph > window.innerHeight - 8 ? Math.max(8, rr.top - ph - 4) : rr.bottom + 4) + 'px';
    };
    // 取到完整写法后内容变高：重新摆放（弹框还开着时）
    constPop.replaceChildren(...list.map((c) => constRow(c, () => { if (!constPop.hidden) place(); })));
    constPop.hidden = false;
    place();
  });
}

// ── 左栏选中表达式，鼠标停在上面显示此刻的值（2026-12-01 用户：「左边源代码选中后鼠标悬停在上面就能显示值，
// 比如 _0x27a7e9[_0x28b023(624, "rJMh")](_0x33c494, 0) 显示为 true」）。只在断点暂停时求：在暂停帧里只读求值（throwOnSideEffect），
// 已解码的调用先换成值；求什么、在哪一帧求见 selection-eval.ts。没暂停时不显示 ──
/** 右栏用的已验证替换（原文 [start, end) → 值的写法），不写进缓存 */
const decodedSpansOf = new WeakMap<Script, { start: number; end: number; text: string }[]>();
/** 位置映射 [生成代码偏移, 原文偏移, …]：还原后代码（还原视图给出）、格式化后的原文（格式化时给出）。两栏互相定位用，不写进缓存 */
const restoredPosOf = new WeakMap<Script, Int32Array>();
const formattedPosOf = new WeakMap<Script, Int32Array>();
/** 还原视图里代入的值在原文里换掉的整段 [起点, 终点, …] */
const restoredExtendOf = new WeakMap<Script, Int32Array>();
/** 原文里解码调用的起点 → 终点（右栏的解码值对回整个调用） */
const decodedExtendCache = new WeakMap<object, Map<number, number>>();
function decodedExtendOf(sc: Script): Map<number, number> | undefined {
  const spans = decodedSpansOf.get(sc);
  const ext = restoredExtendOf.get(sc);
  const key: object | undefined = spans ?? ext;
  if (!key) return undefined;
  let m = decodedExtendCache.get(key);
  if (!m) {
    m = new Map((spans ?? []).map((x) => [x.start, x.end]));
    if (ext) for (let i = 0; i < ext.length; i += 2) if (!m.has(ext[i]) || m.get(ext[i])! < ext[i + 1]) m.set(ext[i], ext[i + 1]);
    decodedExtendCache.set(key, m);
  }
  return m;
}
const selTip = document.createElement('div');
selTip.className = 'sel-eval-tip';
selTip.hidden = true;
document.body.appendChild(selTip);
/** 暂停或继续一次加一：换了暂停，之前的结果作废 */
let selPauseGen = 0;
type FnLoc = { scriptId: string; lineNumber: number; columnNumber: number };
/** req：选区在原文里的查找范围；shown：选区在那一栏里的文字（右栏是还原后的名字）。「复现代码」据此找到这次调用 */
let selEval: { key: string; done: boolean; ok: boolean; text: string; fn?: FnLoc; fnSource?: string; req?: SelectionRequest; shown?: string } | null = null;
/** 提示框的锚点（选区第一段与最后一段的位置）：内容变了（函数代码格式化完）重新摆放时用 */
let selAnchor: { first: DOMRect; last: DOMRect } | null = null;
/** 设置「悬停显示位置」（2026-12-01 用户）：above 上方（默认）、below 下方、auto 哪边空间大放哪边 */
const TIP_POS_KEY = 'ob_recover_tip_pos';
const tipPosSel = document.getElementById('opt-tip-pos') as HTMLSelectElement | null;
if (tipPosSel) tipPosSel.value = localStorage.getItem(TIP_POS_KEY) || 'above';
tipPosSel?.addEventListener('change', () => localStorage.setItem(TIP_POS_KEY, tipPosSel.value));
function tipPos(): 'above' | 'below' | 'auto' { const v = tipPosSel?.value || localStorage.getItem(TIP_POS_KEY) || 'above'; return v === 'below' || v === 'auto' ? v : 'above'; }
/** 函数代码格式化后的结果（按源码缓存） */
const fnFormatCache = new Map<string, string>();
let selEvalTimer: ReturnType<typeof setTimeout> | null = null;
let selMouse: { x: number; y: number } | null = null;
/**
 * 2026-12-01 用户：「双击选择悬停在上面出现值，不要一双击选中就出现值」。选完（松开鼠标、Shift+方向键）之后鼠标要再动一下（离开松开处 4 像素以上）
 * 才算悬停，才显示；选完那一下即使鼠标正停在选区上也不显示
 */
let selArmed = false;
let selDoneAt: { x: number; y: number } | null = null;

/**
 * 选区换成原文里的查找范围。左栏：显示原文时是准确位置；显示格式化后的原文时，按行对应的原文偏移圈出范围。
 * 2026-12-01 用户：「在还原后的代码这里选中后悬停也要和原始代码那里一样」。右栏（解码、改过名）：按位置映射对回原文的那一段
 * （"post" → _0x37c213.method、config → _0x37c213），在暂停帧里求的是原文
 */
function selectionRequest(): { key: string; req: { text: string; approxStart: number; windowStart: number; windowEnd: number } } | null {
  const sc = activeScript;
  if (!sc) return null;
  if (!paneSelection(codeOriginal)) {
    const rs = paneSelection(codeRecovered);
    if (!rs || rs.text.trim() === '' || rs.text.length > 4000) return null;
    const r = selectionOriginalRange(codeRecovered);
    if (!r || r.e <= r.s || r.e - r.s > 4000) return null;
    const req = { text: sc.source.slice(r.s, r.e), approxStart: r.s, windowStart: r.s, windowEnd: r.e };
    return { key: 'R|' + sc.url + '|' + selPauseGen + '|' + r.s + '|' + r.e, req };
  }
  const sel = paneSelection(codeOriginal);
  if (!sel || sel.text.trim() === '' || sel.text.length > 4000) return null;
  const origins = sel.origins;
  if (!Array.isArray(origins)) return null;
  let req: { text: string; approxStart: number; windowStart: number; windowEnd: number };
  if (sel.code === sc.source) {
    const a = (origins[sel.from.line] ?? -1) + sel.from.col;
    const b = (origins[sel.to.line] ?? -1) + sel.to.col;
    if (a < 0 || b < a) return null;
    req = { text: sel.text, approxStart: a, windowStart: a, windowEnd: b };
  } else {
    let i = sel.from.line;
    while (i >= 0 && !(origins[i] >= 0)) i--;
    if (i < 0) return null;
    let j = sel.to.line + 1;
    while (j < origins.length && !(origins[j] >= 0)) j++;
    const ws = origins[i];
    const we = j < origins.length ? origins[j] : sc.source.length;
    // 原文压缩时空白很少：用这一行选区前面的非空白字符数估计选区在原文里的位置（同一行里有相同写法时取最近的）
    const before = sel.fromLineText.slice(0, sel.from.col).replace(/\s+/g, '').length;
    req = { text: sel.text, approxStart: ws + before, windowStart: ws, windowEnd: Math.max(we, ws + 1) };
  }
  return { key: sc.url + '|' + selPauseGen + '|' + req.windowStart + '|' + req.approxStart + '|' + req.text, req };
}

function scheduleSelEval(): void {
  if (selEvalTimer) clearTimeout(selEvalTimer);
  selEvalTimer = setTimeout(() => { selEvalTimer = null; void runSelEval(); }, 120);
}

async function runSelEval(): Promise<void> {
  const sc = activeScript;
  const r = selectionRequest();
  if (!sc || !r || !manualPanel) { hideSelTip(); return; }
  if (selEval && selEval.key === r.key) { maybeShowSelTip(); return; }
  hideSelTip();
  const mine = { key: r.key, done: false, ok: false, text: '', req: r.req, shown: (paneSelection(r.key.startsWith('R|') ? codeRecovered : codeOriginal)?.text ?? '').trim() } as NonNullable<typeof selEval>;
  selEval = mine;
  maybeShowSelTip();
  let res: { ok: boolean; text: string; functionLocation?: FnLoc; functionSource?: string } | null = null;
  try {
    res = await manualPanel.evaluateSelection({ url: sc.url, source: sc.source, scriptId: sc.scriptId }, r.req, decodedSpansOf.get(sc) ?? []);
  } catch (e: any) {
    res = { ok: false, text: '求值失败：' + String(e?.message ?? e) };
  }
  if (selEval !== mine) return;
  if (!res) { hideSelTip(); return; }
  mine.done = true;
  mine.ok = res.ok;
  mine.text = res.text;
  // 右栏里的名字是还原后起的（ciphertext），说明里用的是原文的名字（n）：两个都写上，免得对不上
  if (!res.ok && r.key.startsWith('R|')) {
    const shown = (paneSelection(codeRecovered)?.text ?? '').trim();
    const orig = r.req.text.trim();
    if (shown && shown !== orig && /^[A-Za-z_$][\w$]*$/.test(shown)) mine.text = mine.text.replace('变量 ' + orig + ' ', '变量 ' + orig + '（右栏里写作 ' + shown + '）');
  }
  mine.fn = res.functionLocation;
  mine.fnSource = (res as any).functionSource;
  // 2026-12-01 用户：在还原后的代码里选中 J.rsaDecrypt 悬停，显示的却是没还原的函数（跳到定义看到的是还原后的）。
  // 右栏的选区：换成右栏里还原后的同一个函数；对不上时仍显示页面给的原文
  if (r.key.startsWith('R|') && mine.fn && mine.fnSource) {
    const restored = restoredFunctionText(mine.fn, mine.fnSource);
    if (restored) {
      mine.fnSource = restored;
      fnFormatCache.set(restored, restored); // 已是右栏的排版（带「原名」注释），不再送去重新格式化
    }
  }
  // 已经显示着「求值中…」就原地换成结果（位置不动）；还没显示就等鼠标停到选区上
  if (!selTip.hidden) { renderSelTip(); positionSelTip(); } else maybeShowSelTip();
}

/** 右栏代码解析一次后缓存（只在页面给的函数文本被截断、要按语法树找函数结尾时用） */
let restoredAstCache: { code: string; ast: any } | null = null;

/**
 * 页面给的函数文本（Function.prototype.toString，原文）在右栏里对应的还原后函数。
 * 按函数位置在原文里找到这段文本（位置落在函数开头或参数处，取它之前最近的一处），用位置映射对到右栏；
 * 截出来的必须能当一个完整的函数（函数表达式或对象方法）解析，再去掉整体缩进。别的脚本、右栏不是当前的还原结果、对不上时返回 null
 */
function restoredFunctionText(loc: FnLoc, original: string): string | null {
  const sc = activeScript;
  if (!sc || typeof sc.recovered !== 'string' || !original) return null;
  const ds = discoveredScripts.get(loc.scriptId);
  if (!ds || ds.url !== sc.url || ds.source !== sc.source) return null;
  const sl = ds.startLine ?? 0;
  const scol = ds.startColumn ?? 0;
  const line = loc.lineNumber - sl;
  const col = loc.lineNumber === sl ? loc.columnNumber - scol : loc.columnNumber;
  const starts = lineStartOffsets(sc.source);
  if (line < 0 || line >= starts.length || col < 0) return null;
  const offset = starts[line] + col;
  const code = paneCodeText(codeRecovered);
  if (code === null || code !== sc.recovered) return null;
  const parses = (src: string): boolean => { try { parseCode(src); return true; } catch { return false; } };
  const wholeFunction = (text: string): boolean => parses('(' + text + ')') || parses('({' + text + '})');
  // 页面只给前 FN_SOURCE_MAX 个字符：截断时按开头找到起点，结尾从右栏的语法树里取
  const truncated = original.length >= FN_SOURCE_MAX;
  const needle = truncated ? original.slice(0, 200) : original;
  const s0 = sc.source.lastIndexOf(needle, offset);
  if (s0 < 0 || (!truncated && offset >= s0 + original.length)) return null;
  let start: number;
  let end: number;
  if (!truncated) {
    const m = originalRangeInPane(codeRecovered, sc, s0, s0 + original.length);
    if (!m || m.end <= m.start) return null;
    start = m.start;
    end = m.end;
  } else {
    const m = originalRangeInPane(codeRecovered, sc, s0, s0 + needle.length);
    if (!m) return null;
    if (!restoredAstCache || restoredAstCache.code !== code) {
      try { restoredAstCache = { code, ast: parseCode(code) }; } catch { return null; }
    }
    let found: any = null;
    const visit = (n: any): void => {
      if (found || !n || typeof n.type !== 'string') return;
      if (/Function|ObjectMethod|ClassMethod/.test(n.type) && n.start === m.start) { found = n; return; }
      for (const k of Object.keys(n)) {
        if (k === 'loc' || k === 'leadingComments' || k === 'trailingComments' || k === 'innerComments') continue;
        const v = n[k];
        if (Array.isArray(v)) { for (const x of v) if (x && typeof x === 'object' && x.start <= m.start && x.end > m.start) visit(x); }
        else if (v && typeof v === 'object' && v.start <= m.start && v.end > m.start) visit(v);
      }
    };
    visit(restoredAstCache.ast.program);
    if (!found) return null;
    start = found.start;
    end = found.end;
  }
  let text = code.slice(start, end).trim();
  if (!wholeFunction(text)) return null;
  // 去掉整体缩进：第一行之后每行减去函数起点所在行的缩进
  const lineStart = code.lastIndexOf('\n', start - 1) + 1;
  const indent = /^[ \t]*/.exec(code.slice(lineStart, start))?.[0] ?? '';
  if (indent) text = text.split('\n').map((l, i) => (i > 0 && l.startsWith(indent) ? l.slice(indent.length) : l)).join('\n');
  return text;
}

/** 鼠标在选区上 */
function mouseOnSelection(x: number, y: number): boolean {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return false;
  const range = sel.getRangeAt(0);
  if (!codeOriginal.contains(range.commonAncestorContainer) && !codeRecovered.contains(range.commonAncestorContainer)) return false;
  for (const rc of Array.from(range.getClientRects())) if (x >= rc.left - 2 && x <= rc.right + 2 && y >= rc.top - 2 && y <= rc.bottom + 2) return true;
  return false;
}

function hideSelTip(): void {
  selTip.hidden = true;
}

/** 提示框里的内容：只有值（不能求值时是原因）、复制、函数的「跳到定义」 */
function renderSelTip(): void {
  if (!selEval) return;
  let body: HTMLElement;
  const fnSrc = selEval.done && selEval.ok ? selEval.fnSource : undefined;
  // 2026-12-01：数组、对象（(7) ["0", …]、{url: …}）也按代码配色
  const isStruct = !fnSrc && selEval.done && selEval.ok && /^(\(\d+\) \[|\[|\{|[A-Za-z_$][\w$]* \{)/.test(selEval.text);
  if (isStruct) {
    body = document.createElement('pre');
    body.className = 'sel-eval-code sel-eval-struct';
    showCodeValue(body, selEval.text, positionSelTip);
  } else if (fnSrc) {
    // 2026-12-01 用户：悬停显示的是函数时，代码按代码栏的配色显示（先按原样上色，格式化好了再换成格式化的）
    body = document.createElement('pre');
    body.className = 'sel-eval-code';
    showCodeValue(body, fnSrc, positionSelTip);
  } else {
    body = document.createElement('div');
    body.className = 'sel-eval-body' + (selEval.done && !selEval.ok ? ' sel-eval-err' : '');
    const t = selEval.done ? selEval.text : '求值中…';
    body.textContent = t.length > 4000 ? t.slice(0, 4000) + '…' : t;
  }
  const kids: HTMLElement[] = [body];
  if (selEval.done && selEval.ok) {
    const bar = document.createElement('div');
    bar.className = 'sel-eval-actions';
    const copy = document.createElement('button');
    copy.className = 'btn btn-sm';
    copy.textContent = '复制';
    // 对象：复制与看到的一样，一行一个键
    const text = fnSrc ?? structLines(selEval.text);
    copy.addEventListener('click', () => { void navigator.clipboard.writeText(text).then(() => { copy.textContent = '已复制'; }, () => { copy.textContent = '复制失败'; }); });
    bar.appendChild(copy);
    const fn = selEval.fn;
    if (fn) {
      const go = document.createElement('button');
      go.className = 'btn btn-sm';
      go.textContent = '跳到定义';
      go.title = '在两栏里定位到这个函数的定义；点下方标签栏右边的「回到断点」回到断点位置';
      // 2026-12-02 用户（qccqcc）：在还原后代码里点跳到定义，却跳到了原始代码那栏。在哪一栏选的就在哪一栏显示定义
      const fromRight = !!selEval && selEval.key.startsWith('R|');
      go.addEventListener('click', () => { hideSelTip(); void jumpToFunction(fn, fromRight).then((why) => { if (why) rtLog('info', '跳到定义：' + why); }); });
      bar.appendChild(go);
      // 2026-12-09 用户（知网登录，选中 md5(signatureold) 里的 md5 悬停）：「像这种对加密参数加密的函数这里能不能加个复现代码？」
      const rep = document.createElement('button');
      rep.className = 'btn btn-sm';
      rep.textContent = '复现代码';
      rep.title = '用断点时这次调用的输入，写出能在本地运行的代码';
      const snap = { fn, req: selEval.req, shown: selEval.shown ?? '', sc: activeScript };
      rep.addEventListener('click', () => { hideSelTip(); void reproduceAt(snap); });
      bar.appendChild(rep);
    }
    kids.push(bar);
  }
  selTip.replaceChildren(...kids);
}

/**
 * 2026-12-01 用户：「选中鼠标悬停查看时，不要跟随光标移动，因为我可能要复制」「也不要出现『断点此刻的值（帧…）』这句话」。
 * 鼠标停到选区上时在选区下面显示，之后位置不动；可以把鼠标移进去选中文字复制，或点「复制」。
 * 点别处、按 Esc、换了选区、滚动这一栏、断点变了就关掉
 */
function maybeShowSelTip(): void {
  const m = selMouse;
  if (!selEval || !selTip.hidden || !selArmed || !m || !mouseOnSelection(m.x, m.y)) return;
  renderSelTip();
  const sel = window.getSelection();
  const rects = sel && sel.rangeCount ? Array.from(sel.getRangeAt(0).getClientRects()) : [];
  if (!rects.length) return;
  selAnchor = { first: rects[0], last: rects[rects.length - 1] };
  selTip.hidden = false;
  positionSelTip();
}

/** 按设置摆在选区上方 / 下方 / 空间大的一边；放不下就放另一边，都放不下贴着窗口边 */
function positionSelTip(): void {
  const a = selAnchor;
  if (!a || selTip.hidden) return;
  const w = Math.min(window.innerWidth - 16, 640);
  selTip.style.maxWidth = w + 'px';
  const tr = selTip.getBoundingClientRect();
  selTip.style.left = Math.max(8, Math.min(a.first.left, window.innerWidth - tr.width - 8)) + 'px';
  const h = tr.height;
  const aboveTop = a.first.top - h - 4;
  const belowTop = a.last.bottom + 4;
  const spaceAbove = a.first.top - 4 - 8;
  const spaceBelow = window.innerHeight - 8 - (a.last.bottom + 4);
  const mode = tipPos();
  let top: number;
  if (mode === 'auto') top = spaceAbove >= spaceBelow ? (h <= spaceAbove ? aboveTop : 8) : (h <= spaceBelow ? belowTop : Math.max(8, window.innerHeight - 8 - h));
  else if (mode === 'below') top = h <= spaceBelow ? belowTop : h <= spaceAbove ? aboveTop : Math.max(8, window.innerHeight - 8 - h);
  else top = h <= spaceAbove ? aboveTop : h <= spaceBelow ? belowTop : 8;
  selTip.style.top = Math.max(8, top) + 'px';
}

for (const pane of [codeOriginal, codeRecovered]) {
  pane.addEventListener('mouseup', (e) => { selArmed = false; selDoneAt = { x: e.clientX, y: e.clientY }; scheduleSelEval(); });
  pane.addEventListener('keyup', (e) => { if (e.shiftKey || e.key === 'Shift') { selArmed = false; selDoneAt = selMouse; scheduleSelEval(); } });
  pane.addEventListener('mousemove', (e) => {
    selMouse = { x: e.clientX, y: e.clientY };
    if (!selArmed && (!selDoneAt || Math.abs(e.clientX - selDoneAt.x) + Math.abs(e.clientY - selDoneAt.y) >= 4)) selArmed = true;
    if (selEval && selTip.hidden) maybeShowSelTip();
  });
  pane.addEventListener('mouseleave', () => { selMouse = null; });
  pane.addEventListener('scroll', hideSelTip, { passive: true });
}
// 点提示框外面：关掉（点在提示框里不关，好选中文字、点按钮）
document.addEventListener('mousedown', (e) => { if (!selTip.hidden && !selTip.contains(e.target as Node)) hideSelTip(); }, true);
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') hideSelTip(); });
document.addEventListener('selectionchange', () => {
  // 选区没了或换了：旧结果作废（新选区在松开鼠标后再求）；在提示框里选文字不算
  if (!selEval) return;
  const ds = window.getSelection();
  if (ds && ds.anchorNode && selTip.contains(ds.anchorNode)) return;
  const r = selectionRequest();
  if (!r || r.key !== selEval.key) { selEval = null; hideSelTip(); }
});
function selEvalPauseChanged(): void {
  selPauseGen++;
  selEval = null;
  hideSelTip();
  // 停在断点时已有选区：直接求
  if (paneSelection(codeOriginal) || paneSelection(codeRecovered)) scheduleSelEval();
}

// ── 跳到函数定义、回到断点（2026-12-01 用户：「悬停发现是个函数，点击一下就定位到那个函数那边，然后通过点击手动断点来回到断点的位置」）──
const waitUntil = async (fn: () => boolean, ms: number): Promise<boolean> => {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { if (fn()) return true; await new Promise((r) => setTimeout(r, 100)); }
  return fn();
};
function scriptLi(sc: Script): HTMLElement | undefined {
  const kids = Array.from(scriptListEl.children) as HTMLElement[];
  return kids.find((el) => (el as any).__obScript === sc) ?? (sc.url ? kids.find((el) => el.title === sc.url) : undefined);
}
/** 把原文偏移在两栏里对应的行滚到中间，闪一下 */
function revealOffset(sc: Script, offset: number): { left: boolean; right: boolean } {
  const s: any = sc;
  const leftLine = s._formatted ? lineForOffset(s._formattedOrigins, offset) : lineForOffset(lineStartOffsets(sc.source), offset);
  const rightLine = typeof sc.recovered === 'string' ? lineForOffset(s._recoveredOrigins, offset) : -1;
  return { left: flashRow(codeOriginal, leftLine), right: flashRow(codeRecovered, rightLine) };
}
function flashRow(pre: HTMLPreElement, line: number, sticky = false): boolean {
  if (line < 0) return false;
  revealLine(pre, line);
  const row = paneRow(pre, line);
  if (!row) return false;
  pre.querySelectorAll('tr.code-row.jump-line').forEach((r) => r.classList.remove('jump-line'));
  row.classList.add('jump-line');
  scrollRowToCenter(pre, row);
  // sticky：一直高亮，直到在这一栏里点一下（两栏互相定位用）；否则闪 2.5 秒
  if (!sticky) setTimeout(() => row.classList.remove('jump-line'), 2500);
  return true;
}
// 在代码栏里按下鼠标：清掉这一栏的定位高亮
for (const pre of [codeOriginal, codeRecovered]) {
  pre.addEventListener('mousedown', () => { pre.querySelectorAll('tr.code-row.jump-line').forEach((r) => r.classList.remove('jump-line')); clearLocate(pre); });
}
/**
 * 定位到函数定义：在别的脚本里就先切过去，等左栏换好再滚。返回不能跳的原因（能跳返回空字符串）。
 * 2026-12-02 用户（qccqcc）：「我点击跳转，为什么跳到原始混淆代码那边了，我再点击还原后代码竟然什么都没了」。
 * fromRight（在还原后代码里选的）：在还原后代码那栏显示；目标脚本还没有还原视图就先生成（与点「还原」相同），再滚过去
 */
/** 每次跳转加一：还原视图生成好之前用户又点了别的，前一次跳转就不再把代码栏拉回去 */
let jumpSeq = 0;
/** 最近一次定位的目标（原文偏移）：格式化结果晚到、把左栏换成格式化后的代码时再标一次（rejumpAfterFormat） */
let lastJump: { sc: Script; offset: number; seq: number; at: number } | null = null;
/** 左栏刚换上格式化后的代码：最近一次定位就在这个脚本、之后没再点别的（2 分钟内）就把那一行再标出来，不让它回到第 1 行 */
function rejumpAfterFormat(sc: Script): void {
  const j = lastJump;
  if (!j || j.sc !== sc || j.seq !== jumpSeq || Date.now() - j.at > 120000) return;
  flashRow(codeOriginal, lineForOffset((sc as any)._formattedOrigins, j.offset), true);
}
async function jumpToFunction(loc: FnLoc, fromRight = false): Promise<string> {
  const seq = ++jumpSeq;
  let ds = discoveredScripts.get(loc.scriptId);
  let sc = ds && typeof ds.source === 'string' ? scripts.find((x) => x.url === ds!.url && x.source === ds!.source) : scripts.find((x) => x.scriptId === loc.scriptId);
  // 2026-12-15：页面 HTML 里的内联脚本、eval 出来的脚本还不在列表里：加进去再定位（eval 出来的小脚本后台没取源码的，向后台要）
  if (!sc) {
    await listFrameScripts([{ scriptId: loc.scriptId, lineNumber: loc.lineNumber, columnNumber: loc.columnNumber }], () => seq === jumpSeq);
    if (seq !== jumpSeq) return '';
    ds = discoveredScripts.get(loc.scriptId);
    sc = ds && typeof ds.source === 'string' ? scripts.find((x) => x.url === ds!.url && x.source === ds!.source) : undefined;
  }
  if (!sc) return '这个函数所在的脚本不在「文件」列表里（可能是页面动态生成的代码）';
  const sl = ds?.startLine ?? sc.startLine ?? 0;
  const scol = ds?.startColumn ?? sc.startColumn ?? 0;
  const line = loc.lineNumber - sl;
  const col = loc.lineNumber === sl ? loc.columnNumber - scol : loc.columnNumber;
  const starts = lineStartOffsets(sc.source);
  if (line < 0 || line >= starts.length || col < 0) return '位置不在这个脚本里';
  const offset = starts[line] + col;
  lastJump = { sc, offset, seq, at: Date.now() };
  if (activeScript !== sc) {
    selectScriptSoon(sc, scriptLi(sc));
    const ok = await waitUntil(() => activeScript === sc && paneCodeText(codeOriginal) === ((sc as any)._formatted ?? sc.source), 20000);
    if (!ok) return '脚本还在加载，稍后再点一次';
  }
  if (fromRight && typeof sc.recovered !== 'string') {
    // 2026-12-06 用户（剑鱼标讯，点「解密位置：这里调用了解密」）：「等了好久了」「我点这里的时候一直显示不出来」。
    // 原来先等还原视图生成完才定位：还原视图在沙箱页里排在别的活后面（一个 970 KB 的脚本就要 15 秒），
    // 面板窄时只显示还原后代码那一栏，这段时间里只看得到「点击还原按钮」。现在先在原始代码里标出这一处（单栏时切到原始代码），
    // 还原视图在 Worker 池里生成（不排在沙箱页的活后面；已经在生成的就等那一次），好了再标到还原后代码里；期间又点了别的就不再拉回来
    await ensurePaneVisible(codeOriginal);
    const s: any = sc;
    flashRow(codeOriginal, s._formatted ? lineForOffset(s._formattedOrigins, offset) : lineForOffset(lineStartOffsets(sc.source), offset), true);
    if (activeScript === sc) codeRecovered.textContent = RECOVERED_PENDING;
    setStatus('原始代码里已标出这一处；正在生成 ' + shortUrl(sc.url) + ' 的还原视图，好了再标到还原后代码里…');
    try {
      await ensureRestoredView(sc);
    } catch (e: any) {
      rtLog('warn', '跳到定义：生成还原视图失败：' + String(e?.message ?? e));
    }
    if (seq !== jumpSeq || activeScript !== sc) return '';
    if (typeof sc.recovered !== 'string') {
      if (codeRecovered.textContent === RECOVERED_PENDING) codeRecovered.textContent = RECOVERED_EMPTY;
      setStatus('还原视图没有生成出来：原始代码里标出的就是这一处');
      return '';
    }
    const st = sc.stats ?? {};
    setStatus('✅ ' + shortUrl(sc.url) + ' 的还原视图（跳到定义时自动生成）' + (typeof st.runtime === 'number' ? '— 运行时替换 ' + st.runtime + ' 处，静态化简 ' + st.static + ' 处' : ''));
    await waitUntil(() => activeScript === sc && typeof sc.recovered === 'string' && paneCodeText(codeRecovered) === sc.recovered, 20000);
    if (seq !== jumpSeq || activeScript !== sc) return '';
  }
  const showRight = fromRight && typeof sc.recovered === 'string';
  await ensurePaneVisible(showRight ? codeRecovered : codeOriginal);
  const r = revealOffset(sc, offset);
  return (showRight ? r.right : r.left || r.right) ? '' : '没能在' + (showRight ? '还原后代码' : '两栏') + '里找到这一行';
}
/** 回到断点：断点在别的脚本里就先切回去（切换后会自动标出并滚到断点行） */
function backToPause(): boolean {
  const pm = pauseMark;
  if (!pm) return false;
  const sc = scripts.find((x) => x.url === pm.url && x.source === pm.source);
  if (!sc) return false;
  if (activeScript !== sc) selectScriptSoon(sc, scriptLi(sc));
  else applyPauseMark(sc, true);
  return true;
}
// 点下方的「手动断点」标签：断点暂停着就回到断点位置
document.querySelector(".dock-tab[data-pane='manual']")?.addEventListener('click', () => { backToPause(); });
// 2026-12-04 用户：「把回到断点这个按钮写在这里」（截图：底部标签栏右边）。原来在手动断点页的内容顶上，
// 只有切到那一页才看得到；放到标签栏右边、展开收起按钮前面，哪一页都能点，面板收起时也在
const manBack = document.createElement('button');
manBack.className = 'btn btn-sm man-back';
manBack.textContent = '⏸ 回到断点';
manBack.title = '两栏回到断点所在的行';
manBack.hidden = true;
manBack.addEventListener('click', () => { backToPause(); });
// 2026-12-04：停靠按钮（btn-dock-side）紧挨着展开收起按钮，「回到断点」放在它们前面
(document.getElementById('btn-dock-side') ?? document.getElementById('btn-dock-toggle'))?.before(manBack);
function updateBackToPause(): void { manBack.hidden = !pauseMark; }

// ── 2026-12-02 路线第 1 项（docs/ROADMAP.md）：从请求反查到代码 ──
// 页面脚本发出的请求（XHR、fetch、sendBeacon、脚本插入的 <script> 即 JSONP、脚本设置的图片地址）与发出时的调用栈
// （后台从 Network.requestWillBeSent 的 initiator.stack 取，不带请求体）。点一个请求列出调用栈：
// 最上面一帧是调用 send / fetch 的那一行（「发出请求」），往下第一处不在常见库里的是「业务代码」；点一帧在还原后代码里定位（没还原的先生成），
// 「Sources」在 DevTools 的源代码面板里打开这一行，用户在那里下断点（Skill：references/hook-techniques.md「Hooking order」）。
// 列表只在「请求」页显示时画，最多留最近 REQ_MAX 个（与 Decoder 页同样的做法，见 scheduleDecoderList）
const REQ_MAX = 300;
const requests: NetworkRequestInfo[] = [];
let reqSelected: string | null = null;
let reqDirty = false;
let reqTimer: number | null = null;
const reqListEl = document.getElementById('req-list') as HTMLDivElement | null;
const reqDetailEl = document.getElementById('req-detail') as HTMLDivElement | null;
const reqCountEl = document.getElementById('req-count');
const reqBadgeEl = document.getElementById('dock-req-badge');
const reqFilterEl = document.getElementById('req-filter') as HTMLInputElement | null;
// 2026-12-04 用户：请求列表和右边的详情之间「中间可以移动」。拖动分隔条改左栏宽度，记在 localStorage
// 2026-12-04 用户：「两栏宽度默认改成左边小右边大」。换一个键：以前拖动记下的宽度不再盖住新的默认
const REQ_SPLIT_KEY = 'ob_recover_req_split_v2';
const reqBodyEl = document.getElementById('req-body') as HTMLDivElement | null;
const reqListColEl = document.getElementById('req-list-col') as HTMLDivElement | null;
const reqSplitEl = document.getElementById('req-split') as HTMLDivElement | null;
{
  const saved = Number(localStorage.getItem(REQ_SPLIT_KEY));
  if (reqListColEl && Number.isFinite(saved) && saved >= 160) reqListColEl.style.width = saved + 'px';
}
reqSplitEl?.addEventListener('mousedown', (e: MouseEvent) => {
  if (e.button !== 0 || !reqBodyEl || !reqListColEl) return;
  e.preventDefault();
  // 2026-12-06 用户：「请求这里拖动两栏宽度会卡拖动不了」。原来每次鼠标移动都改左栏宽度（右边的详情整个重新排版），
  // 开始、结束时还改 body 的 user-select（两个代码栏十几万个元素重算样式）。改成和其它分隔条一样：拖动时只移动参考线，松手时才改宽度（drag-shield.ts）
  const box = reqBodyEl.getBoundingClientRect();
  const max = Math.max(160, reqBodyEl.clientWidth - 200);
  const widthAt = (ev: MouseEvent): number => Math.round(Math.min(max, Math.max(160, ev.clientX - box.left)));
  reqSplitEl.classList.add('dragging');
  startDrag(e, {
    cursor: 'col-resize',
    axis: 'x',
    guideAt: (ev) => box.left + widthAt(ev),
    commit: (ev) => {
      reqListColEl.style.width = widthAt(ev) + 'px';
      localStorage.setItem(REQ_SPLIT_KEY, String(widthAt(ev)));
    },
    onEnd: () => reqSplitEl.classList.remove('dragging'),
  });
});
// 2026-12-05 用户：请求列表「能不能像文件那样可以收起来」。标题栏右端 « 收起，左边只留一条窄栏（» 请求 N），点它展开；
// 收起与否记在 localStorage。收起时请求照常记录，个数照常更新
const REQ_LIST_CLOSED_KEY = 'ob_recover_req_list_closed';
const reqRailEl = document.getElementById('req-list-rail') as HTMLButtonElement | null;
const reqRailCountEl = document.getElementById('req-rail-count');
function setReqListOpen(open: boolean): void {
  if (!reqBodyEl) return;
  reqBodyEl.dataset.list = open ? 'open' : 'closed';
  if (reqRailEl) reqRailEl.hidden = open;
}
setReqListOpen(localStorage.getItem(REQ_LIST_CLOSED_KEY) !== '1');
document.getElementById('btn-req-collapse')?.addEventListener('click', () => { setReqListOpen(false); localStorage.setItem(REQ_LIST_CLOSED_KEY, '1'); });
reqRailEl?.addEventListener('click', () => { setReqListOpen(true); localStorage.removeItem(REQ_LIST_CLOSED_KEY); });
/** 常见库与框架的脚本：这些帧只标成「库」，不当作业务代码（只看地址，是推测） */
const LIB_URL = /(jquery|zepto|axios|vendors?[.~-]|polyfill|chunk-vendors|vue(\.runtime)?([.-]\w+)*\.js|react(-dom)?[.-]|lodash|underscore|sentry|gtag|analytics|\/hm\.js|umi\.|framework[.-])/i;
function reqPaneVisible(): boolean {
  const dock = document.getElementById('dock');
  const pane = document.querySelector('.dock-pane[data-pane=requests]') as HTMLElement | null;
  return !!dock && !!pane && !pane.hidden && dock.dataset.open === 'true';
}
/**
 * 2026-12-06 用户：「我觉的请求这里可以改一下，如果我要的请求不是XHR呢，所以在设置里全部、Fetch/XHR、文档、字体、套接字、Wasm，这些，
 * 默认勾选的是Fetch/XHR，你有想法你也可以自己改一下」。后台什么类型都转过来；列表按这里勾的类型列（和 DevTools 网络面板的分类一样）。
 * Fetch/XHR 也包括页面脚本发出的 JSONP（脚本插入的 <script>）、sendBeacon、EventSource——原来默认就列这些，接口请求常常是它们。
 * 只是列表里不列（记录照旧：字段溯源、同一接口的值仍按全部请求算），标签上的个数也按列出来的算；改了马上重画。
 * 取代原来的「不显示图片请求」（2026-12-04）：那时选了显示图片的，默认多勾上「图片」
 */
type ReqCat = 'xhr' | 'doc' | 'css' | 'js' | 'font' | 'img' | 'media' | 'manifest' | 'ws' | 'wasm' | 'other';
const REQ_CATS: { key: ReqCat; label: string; tip: string }[] = [
  { key: 'xhr', label: 'Fetch/XHR', tip: 'XHR、fetch，和页面脚本发出的 JSONP（脚本插入的 <script>）、sendBeacon、EventSource' },
  { key: 'doc', label: '文档', tip: '页面和 iframe 的 HTML' },
  { key: 'css', label: 'CSS', tip: '样式表' },
  { key: 'js', label: 'JS', tip: 'HTML 里写的脚本（页面脚本插入的 JSONP 算在 Fetch/XHR 里）' },
  { key: 'font', label: '字体', tip: '字体文件' },
  { key: 'img', label: '图片', tip: '图片（img、背景图、图片打点）' },
  { key: 'media', label: '媒体', tip: '音频、视频' },
  { key: 'manifest', label: '清单', tip: 'Web 应用清单（manifest）' },
  { key: 'ws', label: '套接字', tip: 'WebSocket 连接（建连接时的地址和调用栈）' },
  { key: 'wasm', label: 'Wasm', tip: '返回的是 WebAssembly 模块（application/wasm）' },
  { key: 'other', label: '其他', tip: '别的类型（预取、CORS 预检、文本轨道……）' },
];
const REQ_TYPES_KEY = 'ob_recover_request_types';
function reqCatOf(r: NetworkRequestInfo): ReqCat {
  const t = r.type;
  if (/wasm/i.test(r.mimeType ?? '')) return 'wasm';
  if (t === 'XHR' || t === 'Fetch' || t === 'Ping' || t === 'EventSource') return 'xhr';
  // 页面脚本插入的 <script>（JSONP）和脚本发出的别的请求：原来就列在这里
  if ((t === 'Script' || t === 'Other') && r.initiatorType === 'script' && r.frames.length) return 'xhr';
  if (t === 'Script') return 'js';
  if (t === 'Document') return 'doc';
  if (t === 'Stylesheet') return 'css';
  if (t === 'Font') return 'font';
  if (t === 'Image') return 'img';
  if (t === 'Media') return 'media';
  if (t === 'Manifest') return 'manifest';
  if (t === 'WebSocket') return 'ws';
  return 'other';
}
/** 勾了哪些类型。没设过：Fetch/XHR（原来选了显示图片的，再加上图片） */
function loadReqTypes(): Set<ReqCat> {
  try {
    const v = JSON.parse(localStorage.getItem(REQ_TYPES_KEY) ?? 'null');
    if (Array.isArray(v)) return new Set(v.filter((x): x is ReqCat => REQ_CATS.some((c) => c.key === x)));
  } catch { /* 用默认 */ }
  return new Set<ReqCat>(localStorage.getItem('ob_recover_hide_image_requests') === '0' ? ['xhr', 'img'] : ['xhr']);
}
const reqTypes = loadReqTypes();
const reqTypeBoxes = Array.from(document.querySelectorAll<HTMLInputElement>('#opt-req-types input[data-req-type]'));
function syncReqTypeBoxes(): void {
  for (const b of reqTypeBoxes) b.checked = b.dataset.reqType === 'all' ? REQ_CATS.every((c) => reqTypes.has(c.key)) : reqTypes.has(b.dataset.reqType as ReqCat);
}
syncReqTypeBoxes();
for (const b of reqTypeBoxes) {
  b.addEventListener('change', () => {
    const k = b.dataset.reqType as ReqCat | 'all';
    if (k === 'all') { reqTypes.clear(); if (b.checked) for (const c of REQ_CATS) reqTypes.add(c.key); }
    else if (b.checked) reqTypes.add(k); else reqTypes.delete(k);
    localStorage.setItem(REQ_TYPES_KEY, JSON.stringify([...reqTypes]));
    syncReqTypeBoxes();
    updateRequestCounts();
    renderRequestList();
  });
}
const shownCat = (r: NetworkRequestInfo): boolean => reqTypes.has(reqCatOf(r));
/** 列表里列出的请求（设置里勾了的类型） */
function listedRequests(): NetworkRequestInfo[] {
  return requests.filter(listedOne);
}
/**
 * 2026-12-06：每个返回用 Set-Cookie 设了哪些 Cookie（名字，区分大小写；值不要），按标签页记着，从连接调试器起，刷新页面也不清：
 * 文档、挑战页这种列表默认不列的返回也算。字段溯源里写「这个 Cookie 是服务器发的（HttpOnly，页面脚本读不到）」用它
 */
/** expires：Set-Cookie 写的过期时间（毫秒时间戳）；没写的是会话 Cookie */
interface CookieSetter { url: string; type: string; status: number; time: number; httpOnly: boolean; document: boolean; frameUrl?: string; expires?: number }
const cookieSetters = new Map<string, CookieSetter[]>();
function onSetCookie(ev: { url: string; resourceType: string; documentURL: string; status: number; cookies: { name: string; httpOnly: boolean; expires?: number }[] }): void {
  const time = Date.now();
  for (const c of ev.cookies) {
    const list = cookieSetters.get(c.name) ?? [];
    list.push({ url: ev.url, type: ev.resourceType, status: ev.status, time, httpOnly: c.httpOnly, document: ev.resourceType === 'Document', ...(ev.documentURL && ev.documentURL !== ev.url ? { frameUrl: ev.documentURL } : {}), ...(c.expires !== undefined ? { expires: c.expires } : {}) });
    if (list.length > 20) list.splice(0, list.length - 20);
    cookieSetters.set(c.name, list);
  }
  if (cookieSetters.size > 500) cookieSetters.delete(cookieSetters.keys().next().value as string);
}
/** 用 Set-Cookie 设过这个名字的每一个返回，最早的在前；没有就是空数组 */
function cookieSetBy(name: string): CookieSetter[] {
  return [...(cookieSetters.get(name) ?? [])].sort((a, b) => a.time - b.time);
}
/** 「有效期到 2036-12-03（约 10 年）」；会话 Cookie（没写过期时间）写「关掉浏览器就失效」 */
const cookieLifeText = (s: CookieSetter): string => (s.expires !== undefined ? '有效期' + expiryText(s.expires, s.time) : '没写过期时间，关掉浏览器就失效');
/**
 * 2026-12-06 华能电商（瑞数）：一个字段怎么变（每个请求都换 / 一次页面加载里不变、刷新后换）要和刷新前的请求比。
 * 刷新、跳转时把这次页面加载的请求留一份（最近 PAST_LOADS 次），只在比较字段的值时用；列表、调用栈都不用它们
 */
const PAST_LOADS = 3;
const pastLoads: NetworkRequestInfo[][] = [];
/**
 * 2026-12-06 华能电商（瑞数）：挑战页（返回 412、202 的文档）的 HTML，返回时就存下的（cdp-client 的 network-document-html：
 * 页面接着就重新打开，浏览器不再留它）。按 requestId，最多留 8 个。「瑞数」一节从里面取挑战 JS 的地址
 */
// 2026-12-06 同花顺：挑战页常用的状态码都存（401、403、412、429、503、202，见 cdp-client 的 CHALLENGE_STATUSES）；at：面板收到的时间
// 2026-12-07 指令 B：round：配对用的 loaderId、返回头、Set-Cookie 的值、请求时的 UA（cdp-client 在挑战页上给；只在「导出这一轮」时用）
// 2026-12-17：prev：它是前面一轮的第 2 段自己打开的（见 river-rounds.ts）
interface ChallengePage extends RiverPage { requestId: string; html: string; truncated?: boolean; facts: ChallengeFacts; at: number }
const challengePages = new Map<string, ChallengePage>();
/**
 * 2026-12-17 用户：「瑞数这里只有华能电子商务才有导出这一轮吗？我要如果有瑞数的都要有导出这一轮」。
 * 后台在 HTML 里认出是瑞数的页面（不看返回什么状态码），和返回 412 的；按 requestId，最多 24 个（页面里嵌的 iframe 也带瑞数时，一次打开就有好几个）。直接返回 200 的只放在这里：
 * 也放进 challengePages 的话，下一次打开就会被当成「挑战页之后重新打开的」
 */
const riverPages = new Map<string, ChallengePage>();
/**
 * 不是 412 的瑞数页面自己加载的脚本、看到的请求名、接口的请求体和响应体（2026-12-17），按 loaderId，「导出这一轮」时交给 buildRound。一次加载的脚本最多 20 MB；
 * 留最近 24 次、合起来 6000 万个字符，后面还留着第 2 段的先不扔（刷新之后导出的还是那一轮）
 */
const riverOwn = new Map<string, { scripts: Stage2Script[]; requests: ObservedRequest[]; samples: RoundSample[] }>();
/** 这次加载的那一份。脚本、请求比 HTML 先交来，文档自己就是第一个请求：HTML 到的时候一定已经有了 */
function riverOwnOf(loaderId: string): { scripts: Stage2Script[]; requests: ObservedRequest[]; samples: RoundSample[] } {
  let own = riverOwn.get(loaderId);
  if (!own) riverOwn.set(loaderId, (own = { scripts: [], requests: [], samples: [] }));
  const size = (): number => [...riverOwn.values()].reduce((n, o) => n + o.scripts.reduce((m, x) => m + (x.source?.length ?? 0), 0) + o.samples.reduce((m, x) => m + x.response.length, 0), 0);
  while (riverOwn.size > 1 && (riverOwn.size > 24 || size() > 60_000_000)) {
    const old = [...riverOwn.keys()].filter((k) => k !== loaderId);
    riverOwn.delete(old.find((k) => !roundStage2.has(k)) ?? old[0]);
  }
  return own;
}
function onRoundPage(ev: Extract<import('../debugger/types.js').DebuggerPanelMessage['event'], { kind: `round-page-${string}` }>): void {
  const own = riverOwnOf(ev.loaderId);
  if (ev.kind === 'round-page-script') putScript(own.scripts, ev);
  else if (ev.kind === 'round-page-sample') own.samples.push(ev.sample);
  else if (own.requests.length < 300) own.requests.push(ev.request);
}
/** 一段的脚本：同一个编号的换成新交来的（先说请求发出了，再给源码或没取的原因） */
function putScript(list: Stage2Script[], ev: { order: number; url: string; source?: string; dropped?: string; pending?: boolean }): void {
  const x = { order: ev.order, url: ev.url, ...(ev.source !== undefined ? { source: ev.source } : {}), ...(ev.dropped ? { dropped: ev.dropped } : {}), ...(ev.pending ? { pending: true } : {}) };
  const i = list.findIndex((y) => y.order === ev.order);
  if (i >= 0) list[i] = x; else list.push(x);
}
/** 2026-12-07 指令 B：挑战页加载的外链脚本，按 loaderId + '|' + 地址（导出这一轮时按 loaderId 配对），最多 32 个 */
const roundBundles = new Map<string, RoundBundle>();
/**
 * 2026-12-09 用户（瑞数导出改成两段）：412 之后同一次页面打开里接着那次加载（第 2 段：200 的 HTML、返回头、Cookie、它的脚本、请求名），
 * cdp-client 的 round-stage2-* 交来，按 412 文档的 loaderId 存，「导出这一轮」时交给 buildRound。脚本合起来可到 20 MB，只留最近 4 条
 */
const roundStage2 = new Map<string, RoundStage2>();
/** 第 2 段的事件：按 412 的 loaderId 找到那一条（loaderId 也要对上：同一个 412 后面只有一次接着的加载） */
function onRoundStage2(ev: Extract<import('../debugger/types.js').DebuggerPanelMessage['event'], { kind: `round-stage2-${string}` }>): void {
  if (ev.kind === 'round-stage2-start') {
    roundStage2.delete(ev.from);
    roundStage2.set(ev.from, { from: ev.from, loaderId: ev.loaderId, url: ev.url, linked: ev.linked, ...(ev.why ? { why: ev.why } : {}), initiatorType: ev.initiatorType, requestedAt: ev.requestedAt, scripts: [], requests: [], samples: [] });
    while (roundStage2.size > 4) roundStage2.delete(roundStage2.keys().next().value as string);
    return;
  }
  const s = roundStage2.get(ev.from);
  if (!s || s.loaderId !== ev.loaderId) return;
  if (ev.kind === 'round-stage2-doc') {
    s.doc = { status: ev.status, mimeType: ev.mimeType, ...(ev.url ? { url: ev.url } : {}), ...(ev.html !== undefined ? { html: ev.html } : {}), ...(ev.truncated ? { truncated: true } : {}), ...(ev.meta ? { meta: ev.meta } : {}), ...(ev.why ? { why: ev.why } : {}) };
  } else if (ev.kind === 'round-stage2-script') {
    putScript(s.scripts, ev);
  } else if (ev.kind === 'round-stage2-request') {
    if (s.requests.length < 300) s.requests.push(ev.request);
  } else if (ev.kind === 'round-stage2-sample') {
    s.samples!.push(ev.sample);
  }
}
// 2026-12-06 用户：「可以复制提取到的 JS」。412/202 文档加载它的脚本（挑战 JS、保护脚本）的源码，返回时就由 cdp-client 一起存下
// （network-challenge-script，按文档的 loaderId 配对，不按地址——chng 刷新后回到同一个地址）。页面重新打开后浏览器会丢掉这些脚本，
// 这里留着用于「复制源码」。按地址留，最多 8 个
const challengeScripts = new Map<string, { url: string; documentURL: string; status: number; source: string; truncated?: boolean; at: number }>();
/** 同一页面：来源 + 路径（不管查询参数和 #） */
const pageKeyOf = (u: string): string => { try { const x = new URL(u); return x.origin + x.pathname; } catch { return u.split(/[?#]/)[0]; } };
/**
 * 2026-12-06 同花顺（直接打开接口地址）：r 这个文档是挑战页之后重新打开的——同一页面（来源 + 路径）上一次打开返回了挑战页常用的状态码、
 * 存下了 HTML（challengePages），r 是那之后这个页面第一次打开（两分钟内）。不按网站、脚本的名字认。
 * 返回挑战页的那次请求和存下的内容；不是的给 null
 */
function challengeBefore(r: NetworkRequestInfo): { page: ChallengePage; req: NetworkRequestInfo } | null {
  if (r.type !== 'Document' || !challengePages.size || challengePages.has(r.requestId)) return null;
  const key = pageKeyOf(r.url);
  const docs = [...pastLoads.flat(), ...requests].filter((x) => x.type === 'Document' && pageKeyOf(x.url) === key).sort((a, b) => a.time - b.time);
  const at = docs.indexOf(r);
  const prev = at > 0 ? docs[at - 1] : undefined;
  const page = prev ? challengePages.get(prev.requestId) : undefined;
  // 挑战页要在页面里跑脚本（外链或内联）：没有脚本的 401、403 错误页，用户自己刷新一下不算
  return prev && page && (page.facts.scripts.length > 0 || page.facts.inline > 0) && r.time - prev.time < 120_000 ? { page, req: prev } : null;
}
/** r 属于抓到的哪一轮瑞数（见 river-rounds.ts） */
const riverRound = (r: NetworkRequestInfo): RiverRound<ChallengePage> | null => (riverPages.size ? riverRoundOf(r, [...riverPages.values()], roundStage2, riverAsStage2) : null);
/** 挑战页之后的壳页又打开的那一页（www.189.cn 的 /web/），当挑战页的第 2 段用：它的 HTML、脚本（r="m" 的那个在最前面）、看到的请求名 */
function riverAsStage2(p: ChallengePage): RoundStage2 | null {
  const id = p.round?.loaderId, own = id ? riverOwn.get(id) : undefined;
  if (!id || !own || !p.prev) return null;
  const rm = p.facts.scripts.find((s) => s.rm)?.url;
  const js = rm ? [...roundBundles.values()].filter((b) => b.loaderId === id && noHash(b.url) === noHash(rm)).pop() : undefined;
  const why = (x: Stage2Script): Stage2Script => (x.dropped === PAGE_CAP_COUNT ? { ...x, dropped: STAGE2_CAP_COUNT } : x.dropped === PAGE_CAP_BYTES ? { ...x, dropped: STAGE2_CAP_BYTES } : x);
  return {
    from: p.prev.loaderId, loaderId: id, url: p.url, linked: true, initiatorType: p.prev.initiatorType, requestedAt: p.prev.requestedAt,
    doc: { status: p.status, mimeType: 'text/html', html: p.html, url: p.url, ...(p.truncated ? { truncated: true } : {}), meta: p.round },
    scripts: [...(rm ? [{ order: 0, url: rm, ...(js ? { source: js.source, ...(js.truncated ? { truncated: true } : {}) } : {}) }] : []), ...own.scripts.map(why)], requests: own.requests, samples: own.samples,
  };
}
/** 这个文档就是瑞数的页面，或者是它接着自己重新打开的那一次（重定向之前的那几跳不算） */
function riverDoc(r: NetworkRequestInfo): boolean {
  if (r.type !== 'Document' || !riverPages.size) return false;
  const p = riverPages.get(r.requestId);
  if (p) return !!p.river && pageKeyOf(p.url) === pageKeyOf(r.url);
  const x = r.loaderId ? [...roundStage2.values()].find((s) => s.linked && s.loaderId === r.loaderId) : undefined;
  return !!x && pageKeyOf(x.doc?.url ?? x.url) === pageKeyOf(r.url) && [...riverPages.values()].some((y) => y.river && y.round?.loaderId === x.from);
}
/**
 * 列表里列不列：设置里勾了这一类，或者是挑战页之后重新打开的文档（不论勾没勾「文档」：直接打开接口地址时页面里没有别的请求）。
 * 2026-12-17：瑞数的页面也一样：页面里可能没有别的请求，得有一行能点开「瑞数」一节。它接着自己重新打开了的，列重新打开的那一次就够了
 * （带着 Cookie 刷新、直接返回 200 的那一页，riverRound 给的是前面抓到的那一轮，那不是它自己重新打开的，照样列）
 */
function listedOne(r: NetworkRequestInfo): boolean {
  if (shownCat(r)) return true;
  if (r.type !== 'Document') return false;
  if (challengeBefore(r)) return true;
  if (!riverDoc(r)) return false;
  const rd = riverRound(r);
  return !(rd?.page.requestId === r.requestId && rd.stage2?.linked);
}
/**
 * 2026-12-06 同花顺：挑战页加载的脚本放进脚本列表（源码是返回时存下的）。挑战页接着重新打开同一页面，浏览器丢掉了这些脚本，
 * 新文档里也没有它们（直接打开接口地址：200 的页面一个脚本都没有，列表原来是空的）。
 * 只在页面已经重新打开之后放（这次页面加载里有挑战页之后重新打开的文档，challengeBefore），只放那一个挑战页加载的，标上「挑战页加载的」；
 * 挑战页本身还在时它的脚本照常由网络请求收进列表。列表里已经有（地址、源码都相同）的不重复放
 */
function listChallengeScripts(): void {
  if (!challengeScripts.size) return;
  let c: ReturnType<typeof challengeBefore> = null;
  for (let i = requests.length - 1; i >= 0 && !c; i--) if (requests[i].type === 'Document') c = challengeBefore(requests[i]);
  if (!c) return;
  for (const s of challengeScripts.values()) {
    if (s.documentURL !== c.page.url || Math.abs(s.at - c.page.at) > 120_000) continue;
    if (!scripts.some((x) => x.url === s.url && x.source === s.source)) addScript(s.url, s.source, undefined, shortUrl(s.url) + '（挑战页加载的）');
  }
}
/** 复制一段文字到剪贴板的一行（瑞数、挑战页两节里复制 HTML、脚本地址和源码） */
function copyLine(label: string, get: () => string | null | undefined): HTMLElement {
  return actionLink(label, '复制到剪贴板', () => {
    const t = get();
    if (!t) { setStatus(label + '：没有内容'); return; }
    void navigator.clipboard.writeText(t).then(() => setStatus('✅ 已复制（' + t.length.toLocaleString() + ' 个字符）'), (e) => setStatus('复制失败：' + (e instanceof Error ? e.message : String(e))));
  });
}
/** 这个脚本的源码，用于「复制源码」：先用返回时存下的那一份（挑战页的脚本退休后调试器里就没有了），没有再取调试器里还在的 */
function scriptSourceOf(url: string): { text: string; truncated: boolean } | null {
  const cap = challengeScripts.get(url);
  if (cap) return { text: cap.source, truncated: !!cap.truncated };
  const d = [...discoveredScripts.values()].find((x) => x.url === url && typeof x.source === 'string');
  return d ? { text: String(d.source), truncated: false } : null;
}
/** 「复制地址」，拿得到源码时再加「复制源码」 */
function copyScript(url: string): HTMLElement[] {
  const src = scriptSourceOf(url);
  return [copyLine('复制地址', () => url), ...(src ? [copyLine('复制源码（' + src.text.length.toLocaleString() + ' 个字符' + (src.truncated ? '，只存了前面这些' : '') + '）', () => src.text)] : [])];
}
function archiveLoad(upTo?: NetworkRequestInfo): void {
  const at = upTo ? requests.indexOf(upTo) : -1;
  const list = (at >= 0 ? requests.slice(0, at) : requests.slice()).filter((x) => x.type !== 'Image' && x.type !== 'Font' && x.type !== 'Stylesheet' && x.type !== 'Media');
  if (!list.length) return;
  pastLoads.push(list);
  if (pastLoads.length > PAST_LOADS) pastLoads.splice(0, pastLoads.length - PAST_LOADS);
}
const hostOf = (u: string): string => { try { return new URL(u).host; } catch { return ''; } };
/** 和 f 是同一个字段：同一主机、同一位置（请求头不分大小写）、同一路径；整段正文只算同一接口的 */
function sameFieldIn(x: NetworkRequestInfo, r: NetworkRequestInfo, f: WireField): string[] {
  // 同一类请求才比：瑞数的脚本 Cookie 只在发接口请求前重写，文档和它加载的脚本、样式带的是同一个值，放在一起就看不出「每个请求都换」
  if (hostOf(x.url) !== hostOf(r.url) || reqCatOf(x) !== reqCatOf(r)) return [];
  if (f.where === 'raw-body' && requestLabel({ method: x.method, url: x.url }) !== requestLabel({ method: r.method, url: r.url })) return [];
  const name = f.where === 'header' ? f.path.toLowerCase() : f.path;
  return wireFieldsOf(x).filter((g) => g.where === f.where && (f.where === 'header' ? g.path.toLowerCase() : g.path) === name).map((g) => g.value);
}
/** 这个字段在这次页面加载里（到 r 为止，含 r 之后已发的）和之前几次页面加载里的值；cur 的第一个是 f 自己的值 */
/**
 * 2026-12-06 9d（易盾的 fp）：这次页面加载里 2 个以上的请求都带着同一个值——是加载页面时算好的，再发请求不会重算，
 * 记录加密调用时要刷新页面才记得到。提示里写「刷新页面」，不写「让页面再发一次请求」
 */
function sameThroughLoad(r: NetworkRequestInfo, f: WireField): 'load' | 'stored' | 'unchanged' | { cookie: string } | null {
  const h = fieldHistory(r, f);
  const k = valueLifecycle(h.cur, h.prev).kind;
  // 刷新前的页面加载里也是这个值：这次页面加载里只有一个请求带它也说得上（2026-12-07 93：酷狗刷新后的 dfid、易盾刷新后的 fp）
  if (k === 'constant') {
    // 就是某个 Cookie 的值：存在 Cookie 里，刷新只是读出来（9d 复核 R2、R4，酷狗的 kg_mid、kg_dfid）。写明删哪一个
    const c = f.where === 'cookie' ? f.field : requests.flatMap((x) => wireFieldsOf(x)).find((g) => g.where === 'cookie' && g.value === f.value)?.field;
    if (c) return { cookie: c };
    // 里面的毫秒时间戳刷新后也没变：重算会换时间，是存着读出来的（2026-12-07 93 实测易盾的 fp：刷新后整个值连同时间戳都和刷新前一样）
    // 整分钟（整点、整天）的时间戳不算：同一个钟头里刷新，重算出来也一样（9d 复核 K1）
    const st = valueShape(f.value, r.time).stamp;
    if (st && st.ms % 60000 !== 0) return 'stored';
    // 没有时间戳的（固定接口上不带时间的签名）：刷新可能重算，也可能是存着的
    return 'unchanged';
  }
  if (h.reqs < 2) return null;
  if (k !== 'per-load' && k !== 'per-load-unknown') return null;
  // 带着这个值的请求别的字段也都一样（轮询同一个接口、同一秒发两次）：可能是每次都重算、只是输入相同，不能说不会重算（9d 复核 R1）
  const others = new Set(requests.filter((x) => sameFieldIn(x, r, f).includes(f.value)).map((x) => wireFieldsOf(x)
    .filter((g) => !(g.where === f.where && g.path === f.path)).map((g) => g.where + ':' + g.path + '=' + g.value).sort().join('&')));
  if (others.size < 2) return null;
  return 'load';
}
/**
 * 2026-12-08 birdreport（刷新后第一个请求的 X-Captcha-Ticket：每个请求都换的值，刷新后第一个请求带的却是刷新前发过的那一个）：
 * 刷新前的页面加载里有请求带过一模一样的值——这次页面加载多半没有重算，是存着读出来的，记录不到算它的调用。
 * 这次页面加载里后来有请求换了新值的，指过去；没有的，说清掉本地存储再刷新。不是这种情况给 null
 */
function carriedOverText(r: NetworkRequestInfo, f: WireField): string | null {
  const h = fieldHistory(r, f);
  if (f.value.length < 8 || !h.prev.some((l) => l.includes(f.value))) return null;
  const seenBefore = new Set(h.prev.flat());
  const newer = requests.some((x) => x !== r && x.time > r.time && sameFieldIn(x, r, f).some((v) => v !== f.value && !seenBefore.has(v)));
  return '这个值刷新前的页面加载里就有请求带过（一模一样）：这次页面加载多半没有重算它，是存着读出来的，所以记录不到算它的调用'
    + (newer ? '。这次页面加载里后来的请求换了新值：点那个请求里的这个字段，看新值是怎么来的'
      : '。要看它是怎么来的：在 DevTools「应用」里清掉这个网站的 Local Storage、Session Storage、IndexedDB（存在那里的登录状态也会清掉），再刷新页面，再点新请求里的这个字段');
}
/** 这次页面加载没有算这个值：刷新前就有，而且是存着读出来的（Cookie 的值，或时间戳也没变） */
function keptFromBefore(r: NetworkRequestInfo, f: WireField): boolean {
  const w = sameThroughLoad(r, f);
  return w === 'stored' || (!!w && typeof w === 'object');
}
/** 记录加密调用时要怎么让页面重算这个值 */
function recomputeHint(r: NetworkRequestInfo, f: WireField): string {
  const w = sameThroughLoad(r, f);
  // 「这次页面加载里没变」只说可能（每次都变的 _=时间戳、请求号也会让别的字段不同；9d 复核 R3）；刷新页面在两种情况下都管用
  return w === 'load' ? '这个值在这次页面加载里没变，可能是加载页面时算好的：刷新页面（刷新也会让页面重发请求），再点新请求里的这个字段'
    : w === 'stored' ? '这个值刷新页面也不变，里面的时间戳也和刷新前一样（重算会换时间）：多半存在本地存储里，刷新只是读出来。在 DevTools「应用」里清掉这个网站的 Local Storage、Session Storage、IndexedDB（不用清 Cookie；存在那里的登录状态也会清掉），再刷新页面，再点新请求里的这个字段'
    : w === 'unchanged' ? '这个值刷新页面也不变：先刷新页面，再点新请求里的这个字段；还记录不到，多半存在本地存储里，在 DevTools「应用」里清掉这个网站的 Local Storage、Session Storage、IndexedDB（存在那里的登录状态也会清掉）再刷新页面'
    : w ? '这个值刷新页面也不变，就是 Cookie ' + w.cookie + ' 的值，刷新只是从 Cookie 里读出来：在浏览器里删掉 Cookie ' + w.cookie + '（DevTools「应用」→ Cookie）再刷新页面，再点新请求里的这个字段'
    : '让页面再发一次这个请求（重新搜索、翻页或刷新页面），再点新请求里的这个字段';
}
/** 同上，写在面板上的一句（为什么要这么做见 recomputeHint） */
function recomputeStep(r: NetworkRequestInfo, f: WireField): string {
  const w = sameThroughLoad(r, f);
  return (w === 'load' || w === 'unchanged' ? '刷新页面' : w === 'stored' ? '在 DevTools「应用」里清掉这个网站的本地存储，再刷新页面' : w ? '在浏览器里删掉 Cookie ' + w.cookie + '，再刷新页面' : '让页面再发一次') + '，再点新请求里的这个字段';
}
function fieldHistory(r: NetworkRequestInfo, f: WireField): { cur: string[]; reqs: number; apis: number; prev: string[][]; prevReqs: number } {
  // 一串重定向只算一个请求（spa14：/api/movie?… 被 301 到 /api/movie/?…，两次带着同一个 sign）：r 所在的那一串只留 r，别的只留最早那一次
  const rr = redirectRoot(r);
  const mine = requests.filter((x) => (x === r || (!redirectOf.has(x) && redirectRoot(x) !== rr)) && sameFieldIn(x, r, f).length > 0);
  const cur = [f.value, ...mine.flatMap((x) => (x === r ? sameFieldIn(x, r, f).filter((v, i, a) => !(v === f.value && a.indexOf(v) === i)) : sameFieldIn(x, r, f)))];
  const apis = new Set(mine.map((x) => requestLabel({ method: x.method, url: x.url }))).size;
  const past = pastLoads.map((l) => l.filter((x) => !redirectOf.has(x)).map((x) => sameFieldIn(x, r, f)).filter((v) => v.length > 0));
  return { cur, reqs: mine.length, apis, prev: past.map((l) => l.flat()), prevReqs: past.reduce((n, l) => n + l.length, 0) };
}
/** 三次都没变过（见 core/value-history.ts 的 neverChanged） */
function steadyField(r: NetworkRequestInfo, f: WireField): boolean {
  const h = fieldHistory(r, f);
  return neverChanged(f.value, h.cur, h.prev, h.reqs + h.prevReqs);
}
/**
 * 与这次请求里别的字段相同：同一个值带了几处（它是怎么来的另外查）；没有相同的是空串。
 * 2026-12-06 kugou：mid 与 query 参数 uuid、Cookie kg_mid 都相同，原来只写第一个（uuid），看不出它就是 Cookie 里的那个值
 */
function sameValueText(r: NetworkRequestInfo, f: WireField): string {
  const v = f.value;
  const twins = v.length >= 6 ? wireFieldsOf(r).filter((g) => !(g.where === f.where && g.path === f.path) && g.value === v) : [];
  if (!twins.length) return '';
  const at = twins.slice(0, 4).map((g) => (FIELD_WHERE[g.where] ?? '') + g.path).join('、');
  return '这个值与' + (/^[a-z]/i.test(at) ? ' ' : '') + at + (twins.length > 4 ? ' 等 ' + twins.length + ' 处' : '')
    + ' 的值完全相同（同一个值带了' + (twins.length === 1 ? '两' : ' ' + (twins.length + 1) + ' ') + '处）';
}
const WHERE_LABEL: Record<WireField['where'], string> = { query: '地址参数', header: '请求头', cookie: 'Cookie', body: '正文字段', form: '表单字段', 'raw-body': '正文' };
/** 值里各个值共有的那一段标出来（值不长，整个显示） */
function sharedView(value: string, b: SharedBlock): HTMLElement {
  const pre = document.createElement('pre');
  pre.className = 'req-body-text open';
  const mark = document.createElement('mark');
  mark.className = 'req-shared';
  mark.textContent = b.text;
  pre.append(value.slice(0, b.start), mark, value.slice(b.end));
  pre.title = '标出来的是各个值共有的那一段';
  return pre;
}
/**
 * 「怎么变」「共有的一段」：拿同一个字段在这次页面加载、刷新前几次页面加载里的值比出来的（只看实际发出的值，见 core/value-history.ts）。
 * 华能电商的 kbfJdf1e：每个请求都换，中间 60 多个字符在一次页面加载里都相同、刷新后换掉；Cookie S6J51OuUjLieP：页面脚本在每个请求之前重写
 * 2026-12-16 用户（截图圈出下面单独一行的「这个值与…的值完全相同」）：「这句话加到上面，上面那句的括号里的不要显示」「怎么变的如果三次都不变，就显示成绿色」：
 * same（sameValueText）接在「怎么变」这一行后面；还要怎么做才看得出来，改成悬停说明
 */
function valueChangeLines(r: NetworkRequestInfo, f: WireField, same: string): HTMLElement[] {
  const h = fieldHistory(r, f);
  const lc = valueLifecycle(h.cur, h.prev);
  const out: HTMLElement[] = [];
  const scope = '这次页面加载里 ' + h.reqs + ' 个请求' + (h.apis > 1 ? '（' + h.apis + ' 个接口）' : '') + '带了它';
  const prevN = (k: number): string => '刷新前的 ' + k + ' 次页面加载';
  // 页面脚本写的 Cookie（服务器没用 Set-Cookie 设过、带上的不是 HttpOnly）每个请求都换：是在发每个请求之前重写的
  const scriptCookie = f.where === 'cookie' && !cookieSetBy(f.field).length;
  const cls = steadyField(r, f) ? 'ok' : 'info';
  const say = (text: string, tip?: string): HTMLElement => provHead(cls, '怎么变', text + (same ? '，' + same : ''), tip ? { tip } : {});
  if (lc.kind === 'per-request') {
    out.push(say('每个请求都换新值'), provEvidence(scope + '，' + lc.n + ' 个值各不相同' + (lc.prevPerRequest ? '；' + prevN(lc.prevPerRequest) + '也是这样' : '')
      + (scriptCookie ? '。服务器没有用 Set-Cookie 设过它：是页面脚本在发每个请求之前重写的' : '')));
  } else if (lc.kind === 'per-load') {
    out.push(say('一次页面加载里不变，刷新后换了'), provEvidence(scope + '，都是这个值；' + prevN(lc.prevLoads) + '里' + (lc.prevSame ? '有 ' + lc.prevSame + ' 次相同、' + (lc.prevLoads - lc.prevSame) + ' 次不同' : '都是别的值')));
  } else if (lc.kind === 'constant') {
    out.push(say('刷新页面也不变'), provEvidence(scope + '，和' + prevN(lc.prevLoads) + '都是这个值'));
  } else if (lc.kind === 'per-load-unknown') {
    out.push(say('这次页面加载里不变', '刷新页面后再点这个字段，能看出它跟不跟着页面加载换'), provEvidence(scope + '，都是这个值'));
  } else if (lc.kind === 'mixed') {
    out.push(say('有的请求相同、有的不同'), provEvidence(scope + '，有 ' + lc.distinct + ' 个不同的值'));
  } else if (lc.kind === 'differs-from-prev') {
    out.push(say('和刷新前的值不同', '这次页面加载里只有这一个请求带它：让页面再发一次请求，能看出是每个请求都换还是跟着页面加载换'),
      provEvidence(prevN(lc.prevLoads) + '里各只有一个请求带它，值都和这次不同'));
  }
  if (lc.kind !== 'per-request' && lc.kind !== 'mixed') return out;
  const b = sharedBlock(h.cur);
  // 只写夹在中间的一段（瑞数 kbfJdf1e 的会话块）。从头开始的共同段多半是密文的第一块（同一把密钥、IV 加密开头相同的明文，d2 复核：qcc 的 Content），
  // 写出来像是会话标记，不写
  if (!b || b.start === 0 || b.end >= b.of) return out;
  const tail = b.of - b.end;
  out.push(provHead('info', '共有的一段', '第 ' + (b.start + 1) + '–' + b.end + ' 个字符（' + b.text.length + ' 个）在这次页面加载的 ' + new Set(h.cur).size + ' 个值里都相同'
    + (b.start || tail ? '，变的是' + [b.start ? '前 ' + b.start + ' 个' : '', tail ? '后 ' + tail + ' 个' : ''].filter(Boolean).join('和') + '字符' : '')));
  out.push(sharedView(f.value, b));
  const last = [...h.prev].reverse().find((p) => p.length > 0);
  if (last) {
    if (last.some((v) => v.includes(b.text))) out.push(provEvidence('刷新前的那次页面加载里也是这一段：刷新页面它也不变'));
    else {
      const pb = sharedBlock(last);
      out.push(provEvidence('刷新前的那次页面加载里' + (pb ? '共有的是另一段（' + quoteShort(pb.text) + '）' : '没有这一段') + '：这一段跟着页面加载换'));
    }
  }
  if (b.text.length >= 16) {
    const also = [...new Set(wireFieldsOf(r).filter((g) => !(g.where === f.where && g.path === f.path) && g.value.includes(b.text)).map((g) => WHERE_LABEL[g.where] + ' ' + g.path))];
    if (also.length) out.push(provEvidence('这次请求的' + also.slice(0, 4).join('、') + ' 里也有这一段'));
  }
  return out;
}
function updateRequestCounts(): void {
  const n = listedRequests().length;
  if (reqCountEl) reqCountEl.textContent = String(n);
  if (reqBadgeEl) reqBadgeEl.textContent = n ? String(n) : '';
  if (reqRailCountEl) reqRailCountEl.textContent = n ? String(n) : '';
}
function scheduleRequests(): void {
  reqDirty = true;
  if (reqTimer !== null) return;
  reqTimer = window.setTimeout(() => {
    reqTimer = null;
    updateRequestCounts();
    if (reqPaneVisible()) { reqDirty = false; renderRequestList(); }
  }, 300);
}
{
  const dock = document.getElementById('dock');
  if (dock) new MutationObserver(() => { if (reqDirty && reqPaneVisible()) { reqDirty = false; renderRequestList(); } })
    .observe(dock, { attributes: true, subtree: true, attributeFilter: ['data-open', 'data-pane', 'hidden'] });
}
reqFilterEl?.addEventListener('input', () => renderRequestList());
/** requestWillBeSentExtraInfo 可能比 requestWillBeSent 先到：Cookie 先存着，请求来了再挂上 */
const pendingCookies = new Map<string, { cookies: { name: string; value: string }[]; httpOnly?: string[]; headers?: { name: string; value: string }[]; httpOnlyAt?: number[] }>();
/** 2026-12-06：httpOnly：同时带上的 HttpOnly 的 Cookie 的名字（只有名字） */
/** 2026-12-10：headers：浏览器实际发出的请求头（右键复制成 Python / fetch 请求用；只有它时不重画详情） */
/** 2026-12-10：httpOnlyAt：HttpOnly 的在 Cookie 那一行里排第几（复制成 Python 时按浏览器的先后排） */
function onRequestCookies(requestId: string, cookies: { name: string; value: string }[], httpOnly?: string[], headers?: { name: string; value: string }[], httpOnlyAt?: number[]): void {
  // 重定向以后浏览器跟着发的那一次是同一个编号：前一次已经有自己的了，这一份是跟着发的那一次的（可能还没来，先存着）
  const r = [...requests].reverse().find((x) => x.requestId === requestId);
  if (r && !r.sentHeaders) { if (headers?.length) r.sentHeaders = headers; if (cookies.length) r.cookies = cookies; if (httpOnly?.length) { r.httpOnlyCookies = httpOnly; r.httpOnlyAt = httpOnlyAt; } if ((cookies.length || httpOnly?.length) && reqSelected === requestId) cookiesCameLate(r); return; }
  pendingCookies.set(requestId, { cookies, ...(httpOnly?.length ? { httpOnly } : {}), ...(headers?.length ? { headers } : {}), ...(httpOnlyAt?.length ? { httpOnlyAt } : {}) });
  if (pendingCookies.size > 200) pendingCookies.delete(pendingCookies.keys().next().value as string);
}
/**
 * 2026-12-06 用户（spa14.scrape.center）：「接口地址：https://spa14.scrape.center/api/movie/?limit=10&offset=0&sign=598859561 插件没有分析出来」。
 * 页面请求的是 /api/movie?…，服务器 301 到 /api/movie/?…，浏览器跟着又发一次（同一个 requestId）。跟着发的这一次没有调用栈（发起方是 other），
 * 在列表里排在最上面，用户点的就是它：原来点它的字段写「写入位置：找不到」，记录加密调用也追不到写它的函数。
 * 现在接到重定向之前的那一次上：没有调用栈的用那一次的调用栈；比较字段的值怎么变时，一串重定向只算一个请求
 */
const redirectOf = new WeakMap<NetworkRequestInfo, NetworkRequestInfo>();
/** 一串重定向里最早的那一次 */
function redirectRoot(r: NetworkRequestInfo): NetworkRequestInfo {
  let o = r;
  for (let k = 0; k < 16; k++) { const p = redirectOf.get(o); if (!p) break; o = p; }
  return o;
}
function onNetworkRequest(r: NetworkRequestInfo): void {
  const ck = pendingCookies.get(r.requestId);
  if (ck) { if (ck.cookies.length) r.cookies = ck.cookies; if (ck.httpOnly?.length) { r.httpOnlyCookies = ck.httpOnly; r.httpOnlyAt = ck.httpOnlyAt; } if (ck.headers?.length) r.sentHeaders = ck.headers; pendingCookies.delete(r.requestId); }
  if (r.redirectFrom) {
    const prev = [...requests].reverse().find((x) => x.requestId === r.requestId);
    if (prev) {
      redirectOf.set(r, prev);
      if (!r.frames.length && prev.frames.length) { r.frames = prev.frames; if (prev.initiatorType) r.initiatorType = prev.initiatorType; }
    }
  }
  requests.push(r);
  // 记录加密调用、往里追时：新请求里的值出现在哪个函数的返回值里，就接着往它里面追（接口那一类，和带正文的请求）
  if (callRec.active && (reqCatOf(r) === 'xhr' || r.postData !== undefined)) scheduleExpand();
  if (requests.length > REQ_MAX) {
    // 超出上限先删最早的、设置里没勾选列出的那类请求（图片、字体、样式这些多）：不把列着的接口请求挤掉
    const i = requests.findIndex((x) => !listedOne(x));
    if (i >= 0 && i < requests.length - 1) { requests.splice(i, 1); scheduleRequests(); return; }
    requests.splice(0, requests.length - REQ_MAX);
  }
  scheduleRequests();
}
/**
 * 页面刷新：旧请求的调用栈指向旧文档的脚本编号，清掉。keepFrom：这一个和它之后的留着（页面跳转时新文档自己的请求，见 handlePageReset）
 */
function clearRequests(keepFrom?: NetworkRequestInfo): void {
  const at = keepFrom ? requests.indexOf(keepFrom) : -1;
  const kept = at >= 0 ? requests.slice(at) : [];
  requests.length = 0;
  requests.push(...kept);
  pendingCookies.clear();
  reqSelected = null;
  // 2026-12-04 用户：右边不放提示字
  if (reqDetailEl) reqDetailEl.replaceChildren();
  scheduleRequests();
}
// 2026-12-05 用户：「点击请求这两个字清空请求」。列表上面的标题「请求 (N)」点一下：清空已经记下的请求和右边的详情；之后页面发出的请求照常记录
document.getElementById('req-title')?.addEventListener('click', () => {
  const n = requests.length;
  if (n === 0) return;
  clearRequests();
  updateRequestCounts();
  renderRequestList();
  rtLog('info', '已清空请求列表（' + n + ' 个）；之后页面发出的请求照常记录');
});
function reqEmpty(text: string): HTMLElement {
  const d = document.createElement('div');
  d.className = 'empty-state';
  d.textContent = text;
  return d;
}
/** 不是 XHR / fetch 的请求标出类型：JSONP 等脚本、图片打点、sendBeacon；2026-12-06 起还有文档、样式、字体、套接字、Wasm 这些 */
function reqTypeLabel(type: string, mimeType?: string): string {
  if (/wasm/i.test(mimeType ?? '')) return 'Wasm';
  return type === 'Script' ? '脚本' : type === 'Image' ? '图片' : type === 'Ping' ? 'Beacon' : type === 'EventSource' ? 'SSE' : type === 'Document' ? '文档' : type === 'Stylesheet' ? 'CSS'
    : type === 'Font' ? '字体' : type === 'Media' ? '媒体' : type === 'Manifest' ? '清单' : type === 'WebSocket' ? '套接字' : type === 'XHR' || type === 'Fetch' || !type ? '' : '其他';
}
function shortReqUrl(u: string): string {
  try { const x = new URL(u); return x.pathname + (x.search.length > 60 ? x.search.slice(0, 57) + '…' : x.search); } catch { return u; }
}
function renderRequestList(): void {
  if (!reqListEl) return;
  const words = (reqFilterEl?.value ?? '').trim().toLowerCase().split(/\s+/).filter(Boolean);
  const listed = listedRequests();
  const hidden = requests.length - listed.length;
  const shown = listed.filter((r) => words.every((w) => (r.method + ' ' + reqTypeLabel(r.type, r.mimeType) + ' ' + r.url).toLowerCase().includes(w))).reverse();
  // 有没列出的类型时在列表最下面说一声（点一下打开设置）
  const hiddenNote = (): HTMLElement[] => {
    if (!hidden) return [];
    const d = document.createElement('div');
    d.className = 'req-hidden-note';
    // 2026-12-05 用户：「（设置 → 请求）这几个字删掉」。去哪里改写在悬停说明里
    d.textContent = '已隐藏 ' + hidden + ' 个请求（这些类型没勾选）';
    d.title = '点这里打开设置（设置 → 请求 → 列出哪些类型的请求）';
    d.addEventListener('click', () => document.getElementById('btn-settings')?.click());
    return [d];
  };
  const want: HTMLElement[] = shown.length === 0
    ? [reqEmpty(listed.length ? '没有匹配的请求' : hidden ? '这里的请求的类型都没勾选，已隐藏' : !reqTypes.size ? '设置里没有勾选要列出的请求类型' : '连接后，页面发出的请求会列在这里（列哪些类型在设置里选，默认 Fetch/XHR）'), ...hiddenNote()]
    : [...shown.map(requestRow), ...hiddenNote()];
  // 2026-12-05 用户：「请求这里有点卡…点不了另一个请求…滚动也卡」。原来每来一个请求就把整个列表的行全部换成新的（页面轮询时几秒一次）：
  // 鼠标按下和松开之间赶上一次，这一下点击就没了（按下的那一行已经不在页面上）；滚到下面看时内容也跟着跳。
  // 现在每个请求的行只建一次，列表里只插入新来的、拿掉没有了的，原有的行不动——点击不会落空，浏览器也能按原有的行把滚动位置稳住
  let cur = reqListEl.firstElementChild;
  for (const el of want) {
    if (cur === el) { cur = cur.nextElementSibling; continue; }
    reqListEl.insertBefore(el, cur);
  }
  while (cur) { const next = cur.nextElementSibling; cur.remove(); cur = next; }
}
/** 瑞数的页面在列表里的标签 */
function riverTag(): HTMLElement {
  const k = document.createElement('span');
  k.className = 'req-kind river';
  k.textContent = '瑞数';
  k.title = '这一页有瑞数的防护（点开看「瑞数」一节、导出这一轮）';
  return k;
}
/** 一个请求在列表里的那一行：建一次一直用（见 renderRequestList） */
const reqRowOf = new WeakMap<NetworkRequestInfo, HTMLElement>();
function requestRow(r: NetworkRequestInfo): HTMLElement {
  let row = reqRowOf.get(r);
  if (!row) {
    const made = document.createElement('div');
    made.className = 'req-row';
    made.title = r.method + ' ' + r.url;
    const m = document.createElement('span');
    m.className = 'req-method m-' + r.method.toLowerCase().replace(/[^a-z]/g, '');
    m.textContent = r.method;
    const u = document.createElement('span');
    u.className = 'req-url';
    u.textContent = shortReqUrl(r.url);
    made.append(m);
    const kind = reqTypeLabel(r.type, r.mimeType);
    if (kind) { const k = document.createElement('span'); k.className = 'req-kind'; k.textContent = kind; made.append(k); }
    // 2026-12-06 同花顺：挑战页之后重新打开的文档（没勾「文档」也列出，标出来为什么列着）
    if (r.type === 'Document' && challengeBefore(r)) { const k = document.createElement('span'); k.className = 'req-kind'; k.textContent = '挑战后'; k.title = '打开这个地址时先返回了挑战页，这是之后重新打开的那一次（点开看挑战页）'; made.append(k); }
    else if (riverDoc(r)) made.append(riverTag());
    made.append(u);
    made.addEventListener('click', () => {
      reqSelected = r.requestId;
      reqListEl?.querySelectorAll('.req-row.active').forEach((x) => x.classList.remove('active'));
      made.classList.add('active');
      openedRead = null;
      renderRequestDetail(r);
      scanAheadWanted = true;
      scanAheadSoon();
    });
    // 2026-12-10 用户：右键「复制为 Python 请求」「复制为 fetch 请求」
    made.addEventListener('contextmenu', (e) => showRequestMenu(e, r));
    reqRowOf.set(r, made);
    row = made;
  }
  row.classList.toggle('active', r.requestId === reqSelected);
  return row;
}
// ── 2026-12-02 路线第 2 项（docs/ROADMAP.md）：字段溯源 ──
// 点请求里的一个字段：①同一接口记录到的值按形状分组（两种长度时可能有不止一条写入路径）；②断点时哪个变量的值就是它；
// ③在这次请求调用栈上的脚本（还原后代码，混淆的键已经解码）里找所有写这个字段的位置，按调用栈排出先后，标出调用栈上最后一次写入。
// Skill：references/multi-writer-field-playbook.md（每一类写入都要对到发请求时的调用栈；发出的值与调用栈比只在源码里找到的候选更可信）
let provSeq = 0;
/** 每个脚本里写某个字段的位置（在 Worker 里找；同一个页面上再点这个字段、点别的请求的同名字段，不重新找） */
const writersBy = new Map<string, FieldWriter[]>();
/**
 * 2026-12-06：一个请求拆出的字段记住（比较字段怎么变时，这次和刷新前几次页面加载的请求每点一次都要拆一遍，正文要解析 JSON）。
 * Cookie、请求头、正文、地址换了（Cookie 是后到的）就重新拆。拿到的数组不要改
 */
const wireKept = new WeakMap<NetworkRequestInfo, { url: string; headers: unknown; postData: unknown; cookies: unknown; fields: WireField[] }>();
function wireFieldsOf(r: NetworkRequestInfo): WireField[] {
  const k = wireKept.get(r);
  if (k && k.url === r.url && k.headers === r.headers && k.postData === r.postData && k.cookies === r.cookies) return k.fields;
  const fields = wireFieldsFresh(r);
  wireKept.set(r, { url: r.url, headers: r.headers, postData: r.postData, cookies: r.cookies, fields });
  return fields;
}
function wireFieldsFresh(r: NetworkRequestInfo): WireField[] {
  const ct = (r.headers ?? []).find((h) => h.name.toLowerCase() === 'content-type')?.value;
  const req = { method: r.method, url: r.url, headers: r.headers ?? [], ...(r.postData !== undefined ? { postData: { text: r.postData, ...(ct ? { mimeType: ct } : {}) } } : {}) };
  const cookies: WireField[] = (r.cookies ?? []).map((c) => ({ where: 'cookie', path: c.name, field: c.name, value: c.value }));
  const all = extractWireFields(req);
  // 2026-12-05 ccprec（honsanCloudAct）：整段请求体是密文（二进制、整段 Base64……），拆不出 JSON、表单字段。
  // 这时整段正文列成一个字段「(正文)」；拆得出字段的，整段不列（字段各自列）
  const split = all.some((f) => f.where === 'body' || f.where === 'form');
  const fields = all.flatMap((f): WireField[] => {
    if (f.where !== 'raw-body') return [f];
    if (split) return [];
    // 整段是 JSON 字符串（"…"）：看引号里面的
    let v = f.value;
    if (/^\s*"/.test(v)) { try { const s = JSON.parse(v); if (typeof s === 'string') v = s; } catch { /* 原样 */ } }
    return [{ ...f, value: v }];
  });
  return [...fields, ...cookies];
}
function provLine(cls: string, text: string): HTMLDivElement {
  const d = document.createElement('div');
  d.className = 'req-prov-line ' + cls;
  d.textContent = text;
  return d;
}
/**
 * 2026-12-05 用户：「加密字段这里界面优化一下，有点乱了，比如加密方式如果是确定的就不要写确定这两个字了，直接写加密方式就好了」。
 * 结论一行：小标题加粗（值、加密方式、加密位置、写入位置……），冒号后面直接是结论；核对不出来的照旧写「不确定」。
 * hint：跟在后面的灰色小字（怎么操作）；tip：悬停说明（在哪些脚本里找过之类的细节）。依据另起一行，用 provEvidence
 */
function provHead(cls: string, label: string, text: string, o: { hint?: string; tip?: string } = {}): HTMLDivElement {
  const d = document.createElement('div');
  d.className = 'req-prov-line ' + cls;
  d.dataset.role = 'head';
  const b = document.createElement('span');
  b.className = 'req-prov-label';
  b.textContent = label + (text ? '：' : '');
  d.append(b, text);
  if (o.hint) { const h = document.createElement('span'); h.className = 'req-prov-hint'; h.textContent = '（' + o.hint + '）'; d.appendChild(h); }
  if (o.tip) d.title = o.tip;
  return d;
}
/**
 * 结论的依据、查过什么：灰色小字。
 * 2026-12-06 用户（截图：「加密位置」下面的「依据：发这次请求之前 67 毫秒页面从这一处调用了……」，参数框下面的「依据：用上面的密钥在本地按标准 SM4-ECB 解……」）：
 * 「这些依据不用显示」。「依据：」开头的行都不显示（元素还在，核对脚本照样读得到）；别的灰色小字（怎么操作、重新打开页面会不会换……）照常显示。
 * 2026-12-07 用户（截图圈出「加密过程」下面的「「每次相同 / 每次不同」是和同一个函数的另外 2 次调用比出来的；每一步写的都是……」
 * 和「当密文解：8 个脚本里的 38 处加密调用附近的 12461 个字面量当密钥……试了 377205 种组合，都解不开」）：「这些不需要显示」。
 * 怎么比出来的、试了什么都没试出来的说明传 hide，同样不显示、元素还在
 */
function provEvidence(text: string, o: { hide?: boolean } = {}): HTMLDivElement {
  const d = provLine('info', text);
  d.dataset.role = 'ev';
  if (o.hide || text.startsWith('依据：')) d.style.display = 'none';
  return d;
}
/**
 * 2026-12-16 用户（截图圈出「加密方式：不确定」下面的「记录到 80 次加密调用……」和「值是 32 个字符……只凭长度定不了」）：「加密方式不确定的就写不确定就行了，不要下面的这么一大段话」。
 * 为什么定不了、查过什么：不显示，还留在那里（核对脚本要用）。下面显示的只有：记录到的加密过程、脚本里改过的摘要常量、
 * 开始记录的那一行，和开始记录之前发的请求的那一句（beforeRecLine）
 */
function whyUnsure(x: string | HTMLElement): HTMLElement {
  if (typeof x === 'string') return provEvidence(x, { hide: true });
  x.style.display = 'none';
  return x;
}
/** 正在记录，点的是开始记录之前发的请求：只写下一步怎么做，为什么放在悬停说明里 */
function beforeRecLine(step: string, tip: string): HTMLElement {
  const l = provLine('info', '这次请求是开始记录之前发的：' + step);
  l.title = tip;
  l.dataset.role = 'before';
  return l;
}
/** 点一下就定位（或开始记录）的行：悬停时加下划线 */
function provClick<T extends HTMLElement>(el: T, tip: string, onClick: () => void): T {
  el.style.cursor = 'pointer';
  el.dataset.link = '1';
  el.title = tip;
  el.addEventListener('click', onClick);
  return el;
}
/** 详情里的一节：标题 + 内容 */
function reqSection(title: string, tip?: string, count?: number): { box: HTMLElement; body: HTMLElement } {
  const box = document.createElement('section');
  box.className = 'req-section';
  const h = document.createElement('div');
  h.className = 'req-section-title';
  h.textContent = title;
  if (count !== undefined) { const c = document.createElement('span'); c.className = 'req-count'; c.textContent = String(count); h.appendChild(c); }
  if (tip) h.title = tip;
  const body = document.createElement('div');
  body.className = 'req-section-body';
  box.append(h, body);
  return { box, body };
}
/**
 * 2026-12-04 用户：「我只要加密的请求头、Cookie、请求参数、请求体，你分类一下」；去掉「字段（点一个，看是哪里写的）」。
 * 只列值看起来是页面算出来的字段（request-secrets.ts，按形状推测），分四组；其余的收在最后一行，点开才列
 */
function renderRequestFields(r: NetworkRequestInfo): HTMLElement {
  // 2026-12-07 用户（gdtv.cn）：签名、密钥、设备 ID、时间戳分开列（request-secrets.ts 的 classifyFields）；「加密字段」里只剩签名 / 摘要候选
  const kinds = classifyFields(wireFieldsOf(r), r.time);
  const split = { secret: kinds.secret, plain: kinds.plain };
  // 2026-12-06 易盾报告：JSONP 的回调名（返回内容开头调用的函数）不是加密字段，收进明文
  const jp = jsonpOfUrl(r.url);
  const isCallback = (f: WireField): boolean => !!jp && f.where === 'query' && f.path === jp.param && f.value === jp.name;
  // 原样写在页面的脚本里的值（易盾体验页的 id）：页面没有算，不是加密字段。16 个字符以上才算（短的可能碰巧出现），
  // 不看这个请求自己的返回内容和 JSONP 的返回内容（那是服务器给的、可能晚于这个请求）
  const isLiteral = (f: WireField): boolean => f.where !== 'cookie' && f.value.length >= 16 && f.value.length <= 512 && literalInScripts(f.value, r.url);
  const moved = split.secret.filter((x) => isCallback(x.f) || isLiteral(x.f));
  const secret = split.secret.filter((x) => !moved.includes(x));
  const plain = moved.length ? [...moved.map((x) => x.f), ...split.plain] : split.plain;
  // 同一接口的同一个字段只给一个标签（易盾：irToken 一次随机串、一次 Base64，cb 一次拼接（含Base64）、一次拼接（含随机串））：
  // 取这个接口最近各次请求里最多的那个，一样多时取说 Base64 的
  {
    const label = requestLabel({ method: r.method, url: r.url });
    const sibs = requests.filter((x) => x !== r && requestLabel({ method: x.method, url: x.url }) === label).slice(-20);
    if (sibs.length) for (const x of secret) {
      const count = new Map<string, number>([[x.tag, 1]]);
      for (const sb of sibs) for (const g of wireFieldsOf(sb)) {
        if (g.where !== x.f.where || g.path !== x.f.path) continue;
        const t = secretTag(g);
        if (t) count.set(t, (count.get(t) ?? 0) + 1);
      }
      x.tag = [...count].sort((a, b) => b[1] - a[1] || Number(b[0].includes('Base64')) - Number(a[0].includes('Base64')) || a[0].localeCompare(b[0]))[0][0];
    }
  }
  if (secret.length > 0) prefetchStackViews(r);
  const { box, body } = reqSection('加密字段', '签名、摘要候选：值看起来是页面算出来的字段（按值的样子挑出来的：摘要、密文、编码、签名、随机串；名字是 sign、token 这类的整数也算）。密钥候选、设备 ID、请求 ID、人机验证票据、时间戳另列一行。点一个看它的值、加密方式（核对不出来的写不确定）和写入位置', secret.length);
  const out = document.createElement('div');
  out.className = 'req-prov';
  const chipOf = (f: WireField, tag: string | null): HTMLButtonElement => {
    const b = document.createElement('button');
    b.className = 'req-field' + (tag ? '' : ' plain');
    b.dataset.field = f.where + ' ' + f.path;
    const n = document.createElement('span');
    n.className = 'req-field-name';
    n.textContent = f.path;
    b.appendChild(n);
    if (tag) { const w = document.createElement('span'); w.className = 'req-field-tag'; w.textContent = tag; b.appendChild(w); }
    const bin = f.where === 'raw-body' && isBinaryString(f.value);
    b.title = bin ? '二进制，' + f.value.length + ' 个字节（点开看十六进制）' : f.value.length > 300 ? f.value.slice(0, 300) + '…（共 ' + f.value.length + ' 个字符）' : f.value;
    b.addEventListener('click', () => {
      box.querySelectorAll('.req-field.active').forEach((x) => x.classList.remove('active'));
      b.classList.add('active');
      // 整段请求体：没有字段名可找写入位置，按密文找页面里的加解密函数
      void (f.where === 'raw-body' ? showBodyProvenance(r, f, out) : showFieldProvenance(r, f, out));
    });
    return b;
  };
  const groupsOf = (items: { f: WireField; tag: string | null }[], cls: string): HTMLElement[] => SECRET_GROUPS.flatMap((g) => {
    const list = items.filter((x) => groupOf(x.f.where) === g.key);
    if (!list.length) return [];
    const row = document.createElement('div');
    row.className = 'req-group ' + cls;
    const label = document.createElement('span');
    label.className = 'req-group-label';
    label.textContent = g.label;
    const chips = document.createElement('div');
    chips.className = 'req-field-list';
    for (const x of list.slice(0, 60)) chips.appendChild(chipOf(x.f, x.tag));
    if (list.length > 60) chips.appendChild(provLine('info', '……共 ' + list.length + ' 个，只列前 60 个'));
    row.append(label, chips);
    return [row];
  });
  // 2026-12-06 用户（spa14，截图）：「这里没有记录加密调用这个按钮我怎么点？」原来没有看起来加密的字段时不给这一行：
  // 按形状、名字挑会漏，点开的明文字段也要记录才定得了，按钮一直给
  body.appendChild(callRecBarEl());
  body.append(...groupsOf(secret, 'secret'));
  if (!secret.length) body.appendChild(provLine('info muted', '没有看起来加密的字段'));
  // 密钥候选、设备 ID、请求 ID、人机验证票据、时间戳：各一行，点开和加密字段一样看值、写入位置
  for (const k of FIELD_KINDS) {
    const list = kinds[k.key];
    if (!list.length) continue;
    const row = document.createElement('div');
    row.className = 'req-group kind';
    row.dataset.kind = k.key;
    const label = document.createElement('span');
    label.className = 'req-group-label';
    label.textContent = k.label;
    label.title = k.tip;
    const chips = document.createElement('div');
    chips.className = 'req-field-list';
    for (const x of list.slice(0, 30)) chips.appendChild(chipOf(x.f, x.tag));
    row.append(label, chips);
    body.appendChild(row);
  }
  if (r.postDataTruncated) body.appendChild(provLine('warn', r.postData !== undefined ? '正文太大，只拆了前 32 KB' : '正文太大，没有随请求记录下来'));
  if (plain.length) {
    // 按形状推测会漏：其余字段收起来，需要时点开
    const more = document.createElement('button');
    more.className = 'req-more';
    more.textContent = '其余 ' + plain.length + ' 个明文字段';
    let rows: HTMLElement[] | null = null;
    more.addEventListener('click', () => {
      if (rows) { rows.forEach((x) => x.remove()); rows = null; more.textContent = '其余 ' + plain.length + ' 个明文字段'; return; }
      rows = groupsOf(plain.map((f) => ({ f, tag: null })), 'plain');
      more.after(...rows);
      more.textContent = '收起明文字段';
    });
    body.appendChild(more);
  }
  body.appendChild(out);
  return box;
}
/** 请求头里写的 Content-Type（页面没写的是 null） */
function contentTypeOf(r: NetworkRequestInfo): string | null {
  return (r.headers ?? []).find((h) => h.name.toLowerCase() === 'content-type')?.value ?? null;
}
/** 像一段数据的文字（JSON、a=b&c=d）：密钥、盐不会写成这样 */
function dataText(s: string): boolean {
  if (/^\s*[{[]/.test(s)) { try { JSON.parse(s); return true; } catch { return false; } }
  return /^[^=&\s]+=[^&]*(?:&[^=&\s]+=[^&]*)+$/.test(s);
}
/**
 * 记录到的调用里返回了这次请求的整段正文的（加密它的那次调用，离发请求最近的一次）。
 * 只是换写法的不算（hex2b64：传给它的十六进制和返回的 Base64 是同一串字节；原样传进去又原样返回的也不算）：传给它的不是明文。
 * 2026-12-16：参数没有记全的（partial），返回时的变量里有一段数据的才算：别的看不出是不是只换写法，明文是哪一个也不知道
 */
function bodyProducer(r: NetworkRequestInfo): CallRecordRow | null {
  const body = (r.postData ?? '').trim();
  if (body.length < 16 || r.postDataTruncated) return null;
  let best: CallRecordRow | null = null;
  for (const c of cryptoCalls) {
    if (c.ret?.s !== body || c.time > r.time + 300 || (best && c.time <= best.time)) continue;
    // 它自己的变量不看：算出来的密文常常先放在变量里；参数最后放的就是返回的这段文字，也是它算出来的
    if (c.args.some((a) => a.frame === 0 && a.local !== 'own' && !(a.local && a.s === body) && ((a.s !== undefined && sameBytesWritten(a.s, body)) || (a.h !== undefined && sameBytesWritten(a.h, body))))) continue;
    if (c.partial && !c.args.some((a) => a.frame === 0 && a.s !== undefined && dataText(a.s))) continue;
    best = c;
  }
  return best;
}
/**
 * 2026-12-08 birdreport：正文是加密的，记录到了加密它的那次调用：传给它的字符串（它自己这一帧的）就是请求体加密前的明文。
 * 核对别的字段（sign = MD5(明文 + requestid + timestamp)）时当这次请求里的一个值；点的就是整段正文时不用
 */
function bodyPlainAtoms(r: NetworkRequestInfo, f: WireField): Atom[] {
  const made = f.where === 'raw-body' ? null : bodyProducer(r);
  if (!made) return [];
  const body = (r.postData ?? '').trim();
  // 返回时才读的里面，它自己的变量、可能改过的参数，像一段数据的才算（encrypt(o) 里的 data = JSON.stringify(o)），照实写是它里面的；参数没有记全的都这样看
  const loose = (a: CallValue): boolean => !!a.local || !!made.partial;
  return made.args.filter((a) => a.frame === 0 && a.s !== undefined && a.s.length >= 2 && a.s !== body && (!loose(a) || dataText(a.s)))
    .sort((a, b) => Number(!!a.local) - Number(!!b.local)).slice(0, 3)
    .map((a) => ({ label: '请求体加密前的明文（' + (a.local === 'own' ? made.label + ' 里的变量 ' + a.name : a.local ? made.label + ' 的参数 ' + a.name + '，返回时的值' : '传给 ' + made.label + ' 的 ' + a.name) + '）', text: a.s!, kind: 'whole' as const }));
}
/** 每个脚本里写着的 RSA 密钥的模（Worker 里找；按脚本留着，同一页上的请求都用） */
const rsaModuliBy = new Map<string, RsaModulus[]>();
interface BodyRsa { sc: Script; key: RsaModulus; blocks: number }
/** 每个请求的正文像不像用页面脚本里写着的 RSA 密钥加密的（点「(正文)」和点别的字段时共用） */
const bodyRsaBy = new WeakMap<NetworkRequestInfo, Promise<BodyRsa | null>>();
/**
 * 2026-12-08 birdreport：请求体像不像 RSA 加密的密文——解码后的字节数是页面脚本里写着的某把 RSA 密钥的模长的整数倍，
 * 每一段按整数都比模小（body-facts.ts 的 rsaKeyFor）。发这次请求的调用栈上的脚本在前。
 * 在「返回内容」那一节的 Worker 里找：换了请求时和那一节剩下的活一起取消（取消了的不留，下次再看）。
 * 那一节开始时会取消上一个请求剩下的活，所以要在它开始之后再调
 */
function bodyRsaOf(r: NetworkRequestInfo, bytes: Uint8Array): Promise<BodyRsa | null> {
  const had = bodyRsaBy.get(r);
  if (had) return had;
  const p = (async (): Promise<BodyRsa | null> => {
    const near: Script[] = [];
    for (const fr of r.frames) { const at = frameScriptOffset(fr); if (at && !near.includes(at.sc)) near.push(at.sc); }
    for (const sc of [...near, ...scripts.filter((s) => !near.includes(s))]) {
      if (sc.source.length > 3_000_000) continue;
      const k = codeKey(sc, false, sc.source);
      let keys = rsaModuliBy.get(k);
      if (!keys) {
        keys = await localJob<RsaModulus[]>({ job: 'rsa-moduli', code: sc.source }, 'resp');
        if (rsaModuliBy.size >= 256) rsaModuliBy.delete(rsaModuliBy.keys().next().value as string);
        rsaModuliBy.set(k, keys);
      }
      const hit = keys.length ? rsaKeyFor(bytes, keys) : null;
      if (hit) return { sc, ...hit };
    }
    return null;
  })();
  p.catch(() => { if (bodyRsaBy.get(r) === p) bodyRsaBy.delete(r); });
  bodyRsaBy.set(r, p);
  return p;
}
/** 正文解码后的字节数够不够像 RSA 密文的（至少 512 位的一段，整 32 字节）：才去和脚本里的密钥比 */
const rsaSized = (facts: BodyFacts): boolean => !!facts.bytes && facts.bytes.length >= 64 && facts.bytes.length % 32 === 0;
/** 浏览器、库都会带的请求头（看脚本和请求有没有关系时不算） */
const STD_HEADER = /^(accept|accept-[\w-]+|content-type|content-length|user-agent|referer|origin|host|connection|cache-control|pragma|sec-[\w-]+|x-requested-with|if-[\w-]+|range|dnt|priority|cookie|upgrade-insecure-requests)$/i;
/**
 * 写着这把密钥的脚本和这个请求有看得出的关系：在发这次请求的调用栈上，或者代码里带引号写着这个请求的自定义请求头名、地址路径的末尾两段。
 * 只凭模长、大小对得上的字节随机的也常常满足（rsaBlocks）：页面里有一把公钥、这个请求却是别的加密（长度碰巧一样）时，不说「公钥加密，无明文」
 */
function rsaTied(r: NetworkRequestInfo, sc: Script): boolean {
  if (r.frames.some((fr) => frameScriptOffset(fr)?.sc === sc)) return true;
  const src = sc.source;
  // 短的名字（sign、ts）在不相干的脚本里也常写着，不算
  const names = (r.headers ?? []).map((h) => h.name).filter((n) => n.length >= 6 && !STD_HEADER.test(n));
  if (names.some((n) => ['"', "'", '`'].some((q) => src.includes(q + n + q)))) return true;
  try {
    const tail = new URL(r.url).pathname.split('/').filter(Boolean).slice(-2).join('/');
    if (tail.length >= 6 && src.includes(tail)) return true;
  } catch { /* 地址解析不了 */ }
  return false;
}
/**
 * 2026-12-08 用户（birdreport）：「RSA 公钥密文不要尝试私钥解密，明确写“公钥加密，无明文”」。点「(正文)」、没有记录到加密它的调用时：
 * 像不像用页面脚本里写着的 RSA 密钥加密的（公钥加密的没有私钥解不开；页面里有对得上的私钥的，页面自己解得开，不这么说）。
 * 2026-12-17 用户（截图圈出请求详情里的「请求体」一节：Content-Type、长度、写法、正文）：「不要单独显示请求体」。那一节没有了，这几行挪到点「(正文)」的结果里
 */
async function bodyRsaLines(r: NetworkRequestInfo): Promise<HTMLElement[]> {
  if (r.postData === undefined || r.postDataTruncated) return [];
  const facts = bodyFacts(r.postData, contentTypeOf(r));
  if ((facts.kind !== 'value' && facts.kind !== 'binary') || !rsaSized(facts)) return [];
  const hit = await bodyRsaOf(r, facts.bytes!).catch(() => null);
  if (!hit || !rsaTied(r, hit.sc)) return [];
  const { sc, key, blocks } = hit, spot = codeSpot(sc, sc.source, key.start, false);
  return [provLink('info', '像 RSA 加密的密文：' + facts.bytes!.length + ' 个字节正好是 ' + (blocks > 1 ? blocks + ' 段 ' : '') + key.bits + ' 位 RSA 的密文；' + spot.text + '写着一把 ' + key.bits + ' 位的 RSA ' + (key.kind === 'public' ? '公钥' : '私钥') + '（点这里定位）', '在代码里定位这把密钥', spot.jump),
    provEvidence('依据：解码后的字节数是这把密钥的模长（' + ((key.bits + 7) >> 3) + ' 个字节）的整数倍，每一段按整数都比它的模小；随机的字节也常常这样，所以只说像'),
    ...(key.kind === 'public' ? [provHead('info', '明文', '公钥加密，无明文', { hint: '公钥加密的密文只有私钥解得开，插件不试着解；请求里也没有它的明文' })] : [])];
}
/**
 * 2026-12-08 用户（birdreport 的 sign）：请求体是 RSA 公钥加密的密文、请求里没有它的明文时，sign 写「无法确认，因为请求体是 RSA 公钥密文」，
 * 不按长度说是 MD5。记录到了加密请求体的调用（明文有了）的不写
 */
async function bodyRsaNote(r: NetworkRequestInfo, f: WireField): Promise<HTMLElement | null> {
  if (f.where === 'raw-body' || r.postData === undefined || r.postDataTruncated || bodyProducer(r)) return null;
  const facts = bodyFacts(r.postData, contentTypeOf(r));
  if ((facts.kind !== 'value' && facts.kind !== 'binary') || !rsaSized(facts)) return null;
  const hit = await bodyRsaOf(r, facts.bytes!).catch(() => null);
  if (!hit || hit.key.kind !== 'public' || !rsaTied(r, hit.sc)) return null;
  return provLine('info', '无法确认：请求体是 RSA 公钥加密的密文，请求里没有它的明文。这个值要是用请求体的明文算的，只凭这次请求核对不了' + (callRec.active ? '' : '；记录到加密请求体的那次调用就有明文了（点下面这一行开始记录）'));
}
/** 调用栈一帧所在的脚本（左侧列表里的）与它在原文里的偏移 */
function frameScriptOffset(fr: { scriptId: string; lineNumber: number; columnNumber: number }): { sc: Script; offset: number } | null {
  const ds = discoveredScripts.get(fr.scriptId);
  const sc = ds && typeof ds.source === 'string' ? scripts.find((x) => x.url === ds.url && x.source === ds.source) : scripts.find((x) => x.scriptId === fr.scriptId);
  if (!sc) return null;
  const sl = ds?.startLine ?? sc.startLine ?? 0;
  const line = fr.lineNumber - sl;
  const col = fr.lineNumber === sl ? fr.columnNumber - (ds?.startColumn ?? sc.startColumn ?? 0) : fr.columnNumber;
  const starts = lineStartsOfScript(sc);
  if (line < 0 || line >= starts.length || col < 0) return null;
  return { sc, offset: starts[line] + col };
}
/** 脚本每一行的起始位置。调用栈的每一帧都要用（一次请求详情几十帧，实测每次重算整份源码，一次详情约 30 毫秒）：每个脚本算一次，源码换了才重算 */
const lineStartsCache = new WeakMap<Script, { source: string; starts: number[] }>();
function lineStartsOfScript(sc: Script): number[] {
  const hit = lineStartsCache.get(sc);
  if (hit && hit.source === sc.source) return hit.starts;
  const starts = lineStartOffsets(sc.source);
  lineStartsCache.set(sc, { source: sc.source, starts });
  return starts;
}
const ROLE_TEXT: Record<RelatedWriter['role'], string> = {
  last: '调用栈上最后一次写入',
  'on-stack': '在调用栈上',
  branch: '在调用栈上的分支里（这次走没走要断点确认）',
  'called-before': '发请求前调用过',
  used: '写进的对象发请求前被用到',
  callback: '回调里写入',
  'after-call': '在发请求那一行之后（这次还没执行到）',
  // 2026-12-04 用户（mytokencap 的 code）：「为什么这里写发请求时不在调用栈上，是什么意思」。这一类只是没法从调用栈确认，不是说不是这里：把「未确认」写在前面
  elsewhere: '未确认是这次请求用的（发请求时不在调用栈上）',
};
/** 标签的悬停说明 */
const ROLE_TIP: Partial<Record<RelatedWriter['role'], string>> = {
  'called-before': '这一行所在的函数在发请求之前就执行完返回了，所以请求发出那一刻的调用栈上没有它；调用它的函数还在调用栈上，调完它才去发的请求。'
    + '隔了几层的写出中间经过的函数。标了「静态推断」的：有一层调用只是按名字对上的，或者在这次不一定走过的分支里，或者它是传给别的函数的回调。'
    + '要看它这次算出的值，在这一行下断点再发一次请求',
  used: '这一行把字段写进一个存起来的对象（页面加载时就算好的、几个函数共用的）。写它的代码发请求时早就执行完了，所以调用栈上没有它；'
    + '调用栈上的函数在发请求之前用到了这个对象。这是静态推断：用到这个对象不等于这次请求用了这个字段。'
    + '在这一行下断点再发一次请求确认（页面加载时执行的那种，要刷新页面才会停）',
  callback: '这一处所在的函数是传给别的函数的回调（请求拦截器、beforeSend 之类）。它在发请求之前被调用、改完就返回了，所以请求发出那一刻的调用栈上没有它；'
    + '是不是这次请求用的，在这一行下断点再发一次请求确认',
  elsewhere: '请求发出那一刻，浏览器记下的调用栈（从发出请求的那一行往上，含异步的上一段）里没有这一行所在的函数，也没看出调用栈上的函数在发请求之前调用过它。'
    + '这不是说不是这里：可能是更早调用过、已经返回的函数，也可能是别的请求用的。在这一行下断点再发一次请求确认',
};
/** 字段溯源一次最多在调用栈上的这么多个脚本里找（离发请求最近的在前；每个都要先有还原视图） */
const PROV_SCRIPT_MAX = 6;
/**
 * 调用栈上的脚本里没有确认的写入时，最多再看这么多个不在调用栈上的脚本：写这个字段的函数发请求前就返回了，
 * 它所在的脚本可能整个都不在调用栈上（单独的签名脚本、别的打包文件）。2026-12-04 用户：「我要的是针对所有网站」
 */
const PROV_EXTRA_MAX = 4;
/**
 * 这个脚本里像是有写这个字段的代码（name: / name = / "name", / &name=）：只用来挑要不要去看它。
 * 原文里字段名被混淆掉的，已经有还原视图时在还原后的代码里看。
 * 2026-12-15（猿人学 match/1）：键名写成转义字的（o['\x6d'] = …）也算，给 'escaped'；原来就认得的给 'plain'
 */
function fieldMention(sc: Script, field: string, ignoreCase: boolean): 'plain' | 'escaped' | null {
  const texts = typeof sc.recovered === 'string' ? [sc.source, sc.recovered] : [sc.source];
  if (texts.some((t) => plainFieldWrite(t, field, ignoreCase))) return 'plain';
  return texts.some((t) => escapedFieldWrite(t, field, ignoreCase)) ? 'escaped' : null;
}
function mayWriteField(sc: Script, field: string, ignoreCase: boolean): boolean { return fieldMention(sc, field, ignoreCase) !== null; }
/** 这个脚本里定义了调用栈上的函数调用到的模块（webpack 的模块号、import 的文件名）之一 */
function definesWanted(sc: Script, wanted: WantedTarget[]): boolean {
  const base = (u: string): string => u.replace(/[?#].*$/, '').replace(/^.*[\\/]/, '');
  const ids: string[] = [];
  for (const w of wanted) {
    if (w.kind === 'import') { if (base(sc.url) === base(w.source)) return true; }
    else ids.push(w.module.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  }
  if (!ids.length) return false;
  // 88077: function (n, t, r) {、88077: (n, t, r) => {、88077(n, t, r) {、"abc1": function
  return new RegExp('(?:^|[,{\\s])["\']?(?:' + ids.join('|') + ')["\']?\\s*(?::\\s*(?:function\\b|\\(|[A-Za-z_$][\\w$]*\\s*=>)|\\([\\w$,\\s]*\\)\\s*\\{)').test(sc.source);
}
/**
 * 页面的 HTML 文档：主页面和内嵌的页面，最多 4 个，按加载时的原文。用 DevTools 的资源接口读，不在页面里执行代码。
 * live：原文读不到，用的是页面现在的 HTML（DOM 序列化的结果）。行号对不上原文，页面脚本也可能改过 DOM，所以只认 liveHtmlHit 里的那几处。
 */
interface PageDoc { url: string; content: string; live?: boolean }
/** docs：读到了原文的文档；missing：DevTools 列出了、原文读不到的文档地址 */
let pageDocsKept: { docs: PageDoc[]; missing: string[] } | null = null;
function capturedDocuments(): Promise<{ docs: PageDoc[]; missing: string[] }> {
  if (pageDocsKept) return Promise.resolve(pageDocsKept);
  return new Promise((resolve) => {
    const docs: PageDoc[] = [];
    const missing: string[] = [];
    let done = false;
    // 读到了的留着：同一次页面加载里文档的原文不变（页面刷新、跳转时清掉）
    const finish = (): void => { if (!done) { done = true; const got = { docs, missing }; if (docs.length) pageDocsKept = got; resolve(got); } };
    setTimeout(finish, 6000);
    try {
      const iw: any = inspectedWindow;
      if (typeof iw.getResources !== 'function') { finish(); return; }
      iw.getResources((resources: any[]) => {
        const listed = (resources ?? []).filter((r) => r && r.type === 'document' && /^https?:/.test(String(r.url))).slice(0, 4);
        let left = listed.length;
        if (!left) { finish(); return; }
        for (const r of listed) {
          try {
            r.getContent((content: any, encoding: any) => {
              if (typeof content === 'string' && content.length > 0 && encoding !== 'base64' && content.length <= 5_000_000) docs.push({ url: String(r.url), content });
              else missing.push(String(r.url));
              if (--left === 0) finish();
            });
          } catch { missing.push(String(r.url)); if (--left === 0) finish(); }
        }
      });
    } catch { finish(); }
  });
}
/**
 * 2026-12-05 用户：36kr 登录请求体里的 nonce 是 HTML 内联脚本 window.__GATEWAY_SIGN__="…" 里的值，「为什么没有分析出来」。
 * 实测：页面先打开，过一阵才打开 DevTools、连接调试器，面板写了「不确定」。
 *   - 页面 HTML 的原文读不到，Chrome 报 "Resource was not cached"：DevTools 没看到页面加载，浏览器也没留原文。
 *   - 那段内联脚本只给全局变量赋值，跑完就被 V8 回收了，调试器的脚本列表里也没有它。
 * 所以主文档的原文读不到时，经调试器读页面现在的 HTML（DOM.getOuterHTML，不在页面里执行代码），标 live。
 */
/** 刚读过的页面现在的 HTML：同一次核对里会连着找几段值，几秒内不重读（页面刷新、跳转时清掉） */
let liveHtmlKept: { at: number; got: { url: string; html: string } | { error: string } } | null = null;
async function pageDocuments(): Promise<PageDoc[]> {
  const { docs, missing } = await capturedDocuments();
  if (docs.length && !missing.length) return docs;
  if (!manualPanel || rtStatus !== 'connected') return docs;
  if (!liveHtmlKept || Date.now() - liveHtmlKept.at > 3000) liveHtmlKept = { at: Date.now(), got: await manualPanel.liveHtml() };
  const live = liveHtmlKept.got;
  if ('error' in live || !live.html) return docs;
  // 读到了一部分原文（例如内嵌的页面）：主文档要是读不到原文的那个才用它现在的 HTML。
  // 读到了的原文里没有这个值，就不能再到现在的 HTML 里找：那里多出来的是页面脚本后来写进去的
  const noHash = (u: string): string => u.split('#')[0];
  if (docs.length && !missing.some((u) => noHash(u) === noHash(live.url))) return docs;
  return [...docs, { url: live.url, content: live.html, live: true }];
}
/**
 * 页面现在的 HTML（live）里，值写在哪。只认两处：没有 src 的 <script> 的正文，<meta> 标签。
 * 这两处页面脚本一般不会动；别处（属性、文字）的值可能是页面脚本后来写进 DOM 的，不能说是服务器给的
 */
/**
 * 2026-12-05 用户：「页面没有算，是页面 HTML 里的内联脚本写着的（www.qcc.com/web/search）」写简单一点，
 * 直接写通过服务器生成页面时写入 HTML 的内联脚本里。值在页面 HTML 里的几种说法都这样开头；
 * 后面那行不再重复「服务器生成页面时写进去的」
 */
const SERVER_HTML = '服务器生成页面时写进 HTML ';
const SERVER_HTML_NOTE = '页面原样带上（重新打开页面，服务器可能给一个新的）';
function liveHtmlHit(html: string, find: (code: string) => number): { where: string; code: string; at: number } | null {
  const re = /<script\b([^>]*)>([\s\S]*?)<\/script\s*>|<meta\b[^>]*>/gi;
  for (let m = re.exec(html); m; m = re.exec(html)) {
    if (m[2] !== undefined) {
      if (/\ssrc\s*=/i.test(m[1] ?? '')) continue;
      const at = find(m[2]);
      if (at >= 0) return { where: '内联脚本', code: m[2], at };
    } else {
      const at = find(m[0]);
      if (at >= 0) return { where: ' meta 标签', code: m[0], at };
    }
  }
  return null;
}
const FIELD_WHERE: Record<string, string> = { query: 'query 参数 ', body: '请求体字段 ', form: '表单字段 ', header: '请求头 ', cookie: 'Cookie ' };
/** 名字像摘要、签名的调用：它们附近的字面量可能是盐、密钥 */
const HASH_CALL = /^(md5|hex_?md5|sha1|sha256|sha512|sha3|sm3|hmac\w*|\w*hmac|sign\w*|\w*sign|signature|getSign\w*|digest|hash\w*)$/i;
/** 每个脚本里认出的摘要常量和名字像摘要的函数（在 Worker 里认；同一个页面上连着点几个字段，用的是同一批脚本） */
const cryptoBy = new Map<string, CryptoResult>();
/** 认出的、常量改过的摘要（按脚本分组）：重算记到的调用时也按改过的常量算 */
function modifiedFindings(): CryptoFinding[][] {
  return [...cryptoBy.values()].map((c) => c.findings.filter((x) => x.status === 'modified' && x.modified.length)).filter((x) => x.length);
}
async function cryptoOf(sc: Script, restored: boolean, code: string): Promise<CryptoResult | null> {
  const key = codeKey(sc, restored, code);
  let got = cryptoBy.get(key) ?? null;
  if (!got) {
    got = await localTry<CryptoResult>({ job: 'crypto', code }, 'field', '加密方式核对：分析 ' + shortUrl(sc.url) + ' 出错');
    if (got) { if (cryptoBy.size >= 24) cryptoBy.delete(cryptoBy.keys().next().value as string); cryptoBy.set(key, got); }
  }
  return got;
}
/** 标准摘要（MD5、SHA-1、SHA-256、SM3）开头两个常量的十六进制、十进制写法：原文里有其中之一的脚本才去找改过的常量 */
const DIGEST_MARK = /d76aa478|3614090360|680876936|e8c7b756|3905402710|389564586|5a827999|1518500249|6ed9eba1|1859775393|428a2f98|1116352408|71374491|1899447441|7380166f|1937774191|4914b2b9|1226093241|79cc4519|2043430169/i;
/** 每种摘要取一对常量（十六进制、十进制两种写法）：标准实现里两个都在，只剩一个的多半是改过的 */
const DIGEST_PAIRS: [RegExp, RegExp][] = [
  [/d76aa478|3614090360|680876936/i, /e8c7b756|3905402710|389564586/i], [/5a827999|1518500249/i, /6ed9eba1|1859775393/i],
  [/428a2f98|1116352408/i, /71374491|1899447441/i], [/7380166f|1937774191/i, /4914b2b9|1226093241/i],
];
/**
 * 加密字段的值是怎么来的。核对得出来的写「确定」和依据：与别的字段相同、用请求里的值在本地重算出了同样的摘要、
 * 原样写在脚本里、用脚本里的密钥在本地解开了、原样出现在更早的返回内容里；都核对不出来就写「不确定」和查过什么。
 * 返回 null：用户已经点了别的字段
 */
/**
 * 脚本里名字像标准摘要的函数用固定输入 "abc" 核对的结果。生成还原视图时已经核对过的直接用（cryptoVectorsFor）；
 * 没核对成的（函数在闭包里、从全局取不到）按定义位置找到页面里的函数对象，只读地调一次（V8 的只读检查不让过的记为没做成）
 */
const digestChecked = new Set<string>();
async function digestVectorsOf(sc: Script): Promise<CryptoVectorResult[]> {
  const have = cryptoVectorsFor(sc);
  if (!manualPanel || sc.source.length > 3_000_000 || digestChecked.has(cvKey(sc) + ':' + (liveScriptId(sc) ?? ''))) return have;
  try {
    const cr = await cryptoOf(sc, false, sc.source);
    if (!cr) return have;
    const cands = cr.cands.filter((c) => !have.some((h) => h.at === c.at && h.label === c.label && h.result !== 'failed')).slice(0, 12);
    const fns: ClosureFn[] = cands.map((c, i) => ({ key: 'h' + i, start: c.fn.start, end: c.fn.end, arity: c.fn.arity, names: c.fn.names }));
    if (!fns.length) return have;
    const r = await manualPanel.closureEval({ url: sc.url, source: sc.source, scriptId: liveScriptId(sc) }, fns, fns.map((x) => ({ id: x.key, target: x.key, expression: '__f(__v)', names: [], value: 'abc' })));
    if (!r || !r.success) return have;
    if (digestChecked.size >= 64) digestChecked.clear();
    digestChecked.add(cvKey(sc) + ':' + (liveScriptId(sc) ?? ''));
    const fresh: CryptoVectorResult[] = [];
    for (const x of r.results) {
      const c = cands[Number(x.id.slice(1))];
      if (!c || !x.ok || typeof x.value !== 'string') continue;
      fresh.push(standardVectorMatch(c.algo, x.value) ? { at: c.at, label: c.label, algo: c.algo, result: 'standard' } : { at: c.at, label: c.label, algo: c.algo, result: 'different', got: x.value.slice(0, 130) });
    }
    if (fresh.length) cryptoVectorsBy.set(cvKey(sc), [...have.filter((h) => !fresh.some((x) => x.at === h.at && x.label === h.label)), ...fresh]);
  } catch (err: any) { rtLog('warn', '摘要核对：' + shortUrl(sc.url) + ' 出错：' + String(err?.message ?? err)); }
  return cryptoVectorsFor(sc);
}
/** 页面的名字：域名加路径（不带参数） */
function pageName(url: string): string { try { const u = new URL(url); return u.host + u.pathname; } catch { return url; } }
interface FieldOrigin { lines: HTMLElement[]; settled: boolean; looked: number; pageDocs: number; otherScripts: number;
  /** 结论已经完整，不再找写入位置（空的值、JSONP 的回调名：写入位置只会列出不相干的同名键） */
  final?: boolean }
/** 秒数写成「3 秒」「5 分 2 秒」「2 小时 3 分」 */
function fmtSeconds(s: number): string {
  if (s < 60) return s + ' 秒';
  if (s < 3600) return Math.floor(s / 60) + ' 分' + (s % 60 ? ' ' + (s % 60) + ' 秒' : '');
  if (s < 86400 * 2) return Math.floor(s / 3600) + ' 小时' + (Math.floor(s / 60) % 60 ? ' ' + (Math.floor(s / 60) % 60) + ' 分' : '');
  return Math.floor(s / 86400) + ' 天';
}
/** literalInScripts 的结果（值 → 是否原样写在脚本里）；脚本列表变了就重来 */
const literalSeen = { key: '', hits: new Map<string, boolean>() };
/**
 * 这个值原样写在页面的脚本里（左侧列表里的脚本、页面 HTML 的内联脚本）：页面没有算。不看 except 这个地址的（请求自己的返回内容）、
 * JSONP 的返回内容（服务器给的）；一次最多看 12 MB 的原文
 */
function literalInScripts(v: string, except: string): boolean {
  const key = scripts.length + ':' + discoveredScripts.size;
  if (literalSeen.key !== key) { literalSeen.key = key; literalSeen.hits.clear(); }
  const memo = literalSeen.hits.get(v + '\n' + except);
  if (memo !== undefined) return memo;
  let budget = 12_000_000;
  let hit = false;
  const look = (url: string, src: string): boolean => {
    if (url === except || src.length > budget || urlCarries(url, v)) return false;
    budget -= src.length;
    return src.includes(v) && !jsonpCallback(url, src);
  };
  for (const sc of scripts) if (look(sc.url, sc.source)) { hit = true; break; }
  if (!hit) for (const x of discoveredScripts.values()) if (typeof x.source === 'string' && !retiredScriptIds.has(x.scriptId) && look(x.url, x.source)) { hit = true; break; }
  if (literalSeen.hits.size > 500) literalSeen.hits.clear();
  literalSeen.hits.set(v + '\n' + except, hit);
  return hit;
}
/** 这个地址的请求（JSONP）在 r 之前发过 */
function jsonpEarlier(url: string, r: NetworkRequestInfo, v: string): boolean { return requests.some((x) => x !== r && x.url === url && x.time <= r.time && !carries(x, v)); }
/**
 * 这个请求自己的地址、正文里带着这个值：它的返回内容里有这个值，是服务器原样带回来的，不是它给的（9d 复核 E1：页面算出 V、
 * 发 J(?token=V)、J 返回 cb({"token":"V"})，之后的请求带 V，原来说成服务器给的）
 */
function carries(x: NetworkRequestInfo, v: string): boolean {
  // 按字段比（9d 复核 C1–C4）：请求头、Cookie 里带着的也算；地址参数、表单、JSON 正文都是解码后的值，整段地址里碰巧有这一段不算。
  // 正文拆不出字段的（整段 raw-body）看它里面有没有
  // 字段里包着它的也算（地址参数里是一段 JSON、JSON 里套 JSON 字符串、Authorization: Bearer V；9d 复核 N1、N1c）；包着的要 12 个字符以上，
  // 免得短数字碰巧是另一个号码的一段（C4）。地址里没编码的 Base64（"?token=" + t，+ 被读成空格）按原样再看一遍（N2）
  const inside = (g: string): boolean => g === v || (v.length >= 12 && g.includes(v));
  return wireFieldsOf(x).some((g) => inside(g.value)) || urlCarries(x.url, v) || rawQueryValues(x.url).some(inside);
}
/** 地址参数的值只按 %xx 解码（+ 不当空格）：没编码的 Base64 原样拼进地址时，+ 还是 + */
function rawQueryValues(url: string): string[] {
  const q = url.indexOf('?');
  if (q < 0) return [];
  return url.slice(q + 1).split('#')[0].split('&').map((kv) => { const e = kv.indexOf('='); const raw = e < 0 ? '' : kv.slice(e + 1); try { return decodeURIComponent(raw); } catch { return raw; } });
}
/** 地址的路径里原样有这个值（/api/item/V），或有一个参数解码后就是它 */
function urlCarries(url: string, v: string): boolean {
  let u: URL;
  try { u = new URL(url); } catch { return url.includes(v); }
  if (v.length >= 12 && u.pathname.includes(v)) return true;
  let hit = false;
  u.searchParams.forEach((x) => { if (x === v) hit = true; });
  return hit;
}
/** 这个地址的返回内容是 JSONP（以脚本的形式在脚本列表里、或 DevTools 发现的脚本里）：回调参数和函数名；不是、或还没有返回内容时 null */
function jsonpOfUrl(url: string): { param: string; name: string } | null {
  const sc = scripts.find((x) => x.url === url);
  const src = sc?.source ?? [...discoveredScripts.values()].find((d) => d.url === url && typeof d.source === 'string')?.source;
  return typeof src === 'string' ? jsonpCallback(url, src) : null;
}
/**
 * 不用找写入位置就能确定的来源，先查（快，点开字段马上有结果）：与别的字段相同（只是事实）；原样写在脚本里、页面的 HTML 里；
 * 原样出现在更早的返回内容里。settled：来源已经确定，lines 里是结论。返回 null：用户已经点了别的字段
 */
async function fieldOriginLines(r: NetworkRequestInfo, f: WireField, alive: () => boolean, progress: (text: string) => void): Promise<FieldOrigin | null> {
  const out: HTMLElement[] = [];
  const v = f.value;
  const res: FieldOrigin = { lines: out, settled: false, looked: 0, pageDocs: 0, otherScripts: 0 };
  const settled = (): FieldOrigin => { res.settled = true; return res; };
  // ① 与这次请求里别的字段相同的：写在上面「怎么变」那里了（见 sameValueText），它是怎么来的接着查
  // 空的值（易盾的 token=）：没有可算的
  if (!v.trim()) {
    out.push(provHead('ok', '加密方式', '没有加密：这个字段是空的'));
    res.final = true;
    return settled();
  }
  // 2026-12-06 易盾报告：JSONP 的回调名（callback=__JSONP_x_3）。返回内容开头调用的就是这个函数：页面起的名字，不是加密
  const jp = f.where === 'query' ? jsonpOfUrl(r.url) : null;
  if (jp && f.path === jp.param && v === jp.name) {
    out.push(provHead('ok', '加密方式', '没有加密，是 JSONP 的回调函数名'));
    out.push(provLine('info', '这个请求的返回内容是一段脚本，开头调用的就是 ' + jp.name + '(…)：页面先定义这个函数，再用它接收返回的数据'));
    // 名字是 JSONP 库每次现起的；写入位置那几行只会是别的脚本里叫 callback 的键（易盾页面上是 DATracker 的）
    res.final = true;
    return settled();
  }
  // JWT：头部和载荷只是 Base64 编码，直接解出来；签名算法写在头部里（这些是值自己写明的，不是推测）
  const jwt = valueShape(v).jwt;
  if (jwt) {
    out.push(provLine('ok', '这是 JWT。头部和载荷只是 Base64 编码，没有加密；头部写明的签名算法是 ' + (jwt.alg || '（没写）') + (jwt.algName ? '（' + jwt.algName + '）' : '') + '，签名 ' + jwt.sig.length + ' 个字节'));
    out.push(provLine('info', '头部：'));
    out.push(bodyBlock(jwt.header, { plain: true }));
    out.push(provLine('info', '载荷：'));
    out.push(bodyBlock(jwt.payload, { plain: true }));
  } else {
    // 只是编码（十六进制、Base64，可能还压缩过），解开就是读得通的文本：没有加密
    const dec = decodeOnly(v);
    if (dec && (dec.text.trim().length >= 16 || /^[[{]/.test(dec.text.trim()))) {
      out.push(provHead('ok', '加密方式', '没有加密，只是编码（' + dec.steps.join(' → ') + '之后就是读得通的文本）'));
      out.push(bodyBlock(dec.text, { plain: true }));
      return settled();
    }
  }
  // 短的值要带着引号才算（8 来个字符的串在几 MB 的代码、返回内容里可能碰巧出现）
  const inCode = (code: string): number => {
    for (let at = code.indexOf(v); at >= 0; at = code.indexOf(v, at + 1)) {
      if (v.length >= 16 || (/["'`]/.test(code[at - 1] ?? '') && /["'`\\]/.test(code[at + v.length] ?? ''))) return at;
    }
    return -1;
  };
  // ② 原样写在脚本里、写在页面的 HTML 里：不是这次请求算出来的
  if (v.length >= 8) {
    // 这个值前后的一小段原文（依据）
    const around = (code: string, at: number): string => ((at > 60 ? '…' : '') + code.slice(Math.max(0, at - 60), at) + (v.length > 48 ? v.slice(0, 48) + '…' : v) + code.slice(at + v.length, at + v.length + 24) + (at + v.length + 24 < code.length ? '…' : '')).replace(/\s+/g, ' ');
    const lineOf = (code: string, at: number): number => code.slice(0, at).split('\n').length;
    for (const sc of scripts) {
      // 这次请求自己的返回内容（JSONP）给不出它的参数；地址里带着这个值的脚本是把它原样带回来的
      if (sc.url === r.url || urlCarries(sc.url, v)) continue;
      const restored = typeof sc.recovered === 'string' && !!restoredPosOf.get(sc);
      const at = inCode(sc.source);
      const rat = at < 0 && restored ? inCode(sc.recovered as string) : -1;
      if (at < 0 && rat < 0) continue;
      const spot = at >= 0 ? codeSpot(sc, sc.source, at, false) : codeSpot(sc, sc.recovered as string, rat, true);
      // 2026-12-06 易盾报告：getconf 的 JSONP 返回内容也在脚本列表里，dt 原来写成「写死在脚本里的常量」。JSONP 的返回内容是服务器给的数据
      if (at >= 0 && jsonpCallback(sc.url, sc.source)) {
        // 那次 JSONP 请求要在这次之前（之后的返回内容里有这个值，可能是把它原样带回来）
        if (!jsonpEarlier(sc.url, r, v)) continue;
        out.push(provClick(provHead('ok', '加密方式', '页面没有算，是更早的返回内容给的（' + requestLabel({ method: 'GET', url: sc.url }) + ' 的 JSONP 返回内容，点这里定位）'), '在返回内容里定位这个值', spot.jump));
        out.push(provEvidence('这个值原样出现在那次 JSONP 请求的返回内容里：是服务器给的，页面原样带上'));
        return settled();
      }
      // 2026-12-15：内联脚本、eval 出来的脚本现在也会进列表（用到时才加）：和下面不在列表里时写得一样（点了能定位）
      if (at >= 0 && (isInlineScript(sc) || !sc.url)) {
        const inline = isInlineScript(sc);
        out.push(provClick(provHead('ok', '加密方式', inline ? SERVER_HTML + '的内联脚本里（' + pageName(sc.url) + ' 第 ' + pageLine(sc, lineOf(sc.source, at)) + ' 行）'
          : '页面没有算，是页面运行时生成的一段脚本里写着的（eval 或 new Function 的代码）'), '在代码里定位这个值', spot.jump));
        out.push(provLine('info', '原文：' + around(sc.source, at)));
        if (inline) out.push(provEvidence(SERVER_HTML_NOTE));
        return settled();
      }
      out.push(provClick(provHead('ok', '加密方式', '页面没有算，是写死在脚本里的常量（' + spot.text + '，点这里定位）'), '在代码里定位这个值', spot.jump));
      return settled();
    }
    // 不在「文件」列表里的脚本：页面 HTML 里的内联脚本（服务器生成页面时写进去的值常在这里，例如 window.xxx = '…'）、运行时生成的脚本
    for (const d of discoveredScripts.values()) {
      if (retiredScriptIds.has(d.scriptId) || typeof d.source !== 'string' || d.source.length > 3_000_000 || scripts.some((sc) => sc.url === d.url && sc.source === d.source)) continue;
      if (d.url && (d.url === r.url || urlCarries(d.url, v))) continue;
      res.otherScripts++;
      const at = inCode(d.source);
      if (at < 0) continue;
      if (d.url && jsonpCallback(d.url, d.source)) {
        if (!jsonpEarlier(d.url, r, v)) continue;
        out.push(provHead('ok', '加密方式', '页面没有算，是更早的返回内容给的（' + requestLabel({ method: 'GET', url: d.url }) + '，JSONP）'));
        out.push(provEvidence('这个值原样出现在那次 JSONP 请求的返回内容里：是服务器给的，页面原样带上'));
        return settled();
      }
      const inline = !!d.url && (d.startLine > 0 || d.startColumn > 0);
      // 2026-12-05 用户：「页面没有算，是页面 HTML 里的内联脚本写着的」写简单一点，直接写服务器生成页面时写进 HTML 的内联脚本里
      out.push(provHead('ok', '加密方式', inline ? SERVER_HTML + '的内联脚本里（' + pageName(d.url) + ' 第 ' + (d.startLine + lineOf(d.source, at)) + ' 行）'
        : '页面没有算，是' + (d.url ? '脚本 ' + shortUrl(d.url) + ' 里写着的（第 ' + lineOf(d.source, at) + ' 行；这个脚本不在「文件」列表里）' : '页面运行时生成的一段脚本里写着的（eval 或 new Function 的代码）')));
      out.push(provLine('info', '原文：' + around(d.source, at)));
      if (inline) out.push(provEvidence(SERVER_HTML_NOTE));
      return settled();
    }
    // 页面的 HTML（不只是内联脚本：meta、隐藏的表单项、标签上的属性）
    progress('正在核对「' + f.path + '」的加密方式：看它是不是写在页面的 HTML 里…');
    const docs = await pageDocuments();
    if (!alive()) return null;
    res.pageDocs = docs.length;
    for (const d of docs) {
      if (d.live) {
        const hit = liveHtmlHit(d.content, inCode);
        if (!hit) continue;
        out.push(provHead('ok', '加密方式', SERVER_HTML + '的' + hit.where + '里（' + pageName(d.url) + '）'));
        out.push(provLine('info', '原文：' + around(hit.code, hit.at)));
        // 2026-12-05 用户：「页面 HTML 的原文浏览器没有留下……所以没有原文的行号」这句话不用说
        out.push(provEvidence(SERVER_HTML_NOTE));
        return settled();
      }
      const at = inCode(d.content);
      if (at < 0) continue;
      out.push(provHead('ok', '加密方式', SERVER_HTML + '里（' + pageName(d.url) + ' 第 ' + lineOf(d.content, at) + ' 行）'));
      out.push(provLine('info', '原文：' + around(d.content, at)));
      out.push(provEvidence(SERVER_HTML_NOTE));
      return settled();
    }
  }
  // ③ 原样出现在更早的返回内容里：服务器给的。空输入的摘要不算（e3b0c442…是空正文的 SHA-256，页面自己算；d41d8cd9…是空文件的 ETag，
  // 对象存储的列表返回里到处都是；9d 复核 S1）
  if (v.length >= 8 && manualPanel && !EMPTY_DIGESTS.has(v.toLowerCase()) && !EMPTY_DIGESTS.has(v)) {
    progress('正在核对「' + f.path + '」的加密方式：看它是不是更早的返回内容里给的…');
    const t0 = Date.now();
    const plainish = (x: NetworkRequestInfo): boolean => !/^(image|font|media|stylesheet)$/i.test(x.type) && !/^(image|font|video|audio)\//i.test(x.mimeType ?? '');
    const earlier = requests.filter((x) => x !== r && x.time <= r.time && plainish(x)).slice(-30).reverse();
    // 刷新前那次页面加载里的（2026-12-07 93，酷狗刷新后的 dfid：注册设备的 POST 只在第一次加载时发，之后从 Cookie kg_dfid 读）。
    // 浏览器多半已经不给那次的返回内容了，取不到就跳过
    const before = (pastLoads[pastLoads.length - 1] ?? []).filter(plainish).slice(-30).reverse();
    for (const [x, prior] of [...earlier.map((x) => [x, false] as const), ...before.map((x) => [x, true] as const)]) {
      if (Date.now() - t0 > 2500) break;
      if (carries(x, v)) continue;
      const got = await manualPanel.responseBody(x.requestId, x.url);
      if (!alive()) return null;
      if ('error' in got || got.base64Encoded) continue;
      res.looked++;
      if (inCode(got.body) < 0) continue;
      const label = requestLabel({ method: x.method, url: x.url });
      rememberServerGave(v, label, r);
      out.push(provHead('ok', '加密方式', '页面没有算，是' + (prior ? '刷新前那次页面加载里' : '') + '更早的返回内容给的（' + label + '）' + keptIn(r, f)));
      out.push(provEvidence('这个值原样出现在那次的返回内容里：是服务器给的，页面原样带上'));
      return settled();
    }
    // 刷新前点这个字段时已经查到是哪次返回内容给的：这次页面加载没有再发那个请求，值是存着读出来的。
    // 只认同一个网站、而且刷新前的请求里确实带过这个值的（9d 复核 S1）
    const g = serverGave.get(siteOfLoad(r) + ' ' + v);
    if (g && g.load !== pageLoadId && fieldHistory(r, f).prev.some((l) => l.includes(v))) {
      out.push(provHead('ok', '加密方式', '页面没有算，是刷新前那次页面加载里更早的返回内容给的（' + g.label + '）' + keptIn(r, f)));
      out.push(provEvidence('刷新前点这个字段时，这个值原样出现在那次的返回内容里；这次页面加载没有再发那个请求，是存着读出来的'));
      return settled();
    }
  }
  return res;
}
/** 值 → 原样给出它的那次返回内容（哪一次页面加载里的）：刷新后浏览器不再给刷新前的返回内容，靠这里记着的接上 */
const serverGave = new Map<string, { label: string; load: string }>();
function rememberServerGave(v: string, label: string, r: NetworkRequestInfo): void {
  const k = siteOfLoad(r) + ' ' + v;
  serverGave.delete(k);
  serverGave.set(k, { label, load: pageLoadId });
  if (serverGave.size > 500) serverGave.delete(serverGave.keys().next().value as string);
}
/** 这次页面加载的页面地址的来源（第一个页面文档请求的；没有就用这个请求的） */
function siteOfLoad(r: NetworkRequestInfo): string {
  const doc = requests.find((x) => x.type === 'Document');
  try { return new URL(doc?.url ?? r.url).origin; } catch { return ''; }
}
/** 空输入的 MD5、SHA-1、SHA-256、SM3（十六进制小写、Base64） */
const EMPTY_DIGESTS = new Set([
  'd41d8cd98f00b204e9800998ecf8427e', '1B2M2Y8AsgTpgAmY7PhCfg==', '1B2M2Y8AsgTpgAmY7PhCfg',
  'da39a3ee5e6b4b0d3255bfef95601890afd80709', '2jmj7l5rSw0yVb/vlWAYkK/YBwk=', '2jmj7l5rSw0yVb/vlWAYkK/YBwk',
  'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855', '47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU=', '47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU',
  '1ab21d8355cfa17f8e61194831e81a8f22bec8c728fefb747ed035eb5082aa2b', 'GrIdg1XPoX+OYRlIMegajyK+yMco/vt0ftA161CCqis=', 'GrIdg1XPoX+OYRlIMegajyK+yMco/vt0ftA161CCqis',
]);
/** 「，存在 Cookie X 里」：这个值也是某个 Cookie 的值（字段本身就是那个 Cookie 时不说） */
function keptIn(r: NetworkRequestInfo, f: WireField): string {
  const c = wireFieldsOf(r).find((g) => g.where === 'cookie' && g.value === f.value && !(f.where === 'cookie' && g.field === f.field));
  return c ? '，存在 Cookie ' + c.field + ' 里' : '';
}
/** 生成 UUID 的函数在哪个脚本的哪段代码里（还原后的代码，或原文） */
interface UuidAt { sc: Script; code: string; restored: boolean }
/** 写入位置调用的函数不在那个脚本里（全局函数在别的脚本里定义）：按调用时用的名字在别的脚本里找生成 UUID 的函数 */
async function uuidGenNamed(name: string, except: Script, alive: () => boolean): Promise<{ gen: UuidGen; at: UuidAt } | null> {
  const cands = scripts.filter((sc) => sc !== except && sc.source.length <= 3_000_000 && sc.source.includes(name) && /Math\.random|getRandomValues|randomUUID/.test(sc.source)).slice(0, 6);
  for (const sc of cands) {
    const restored = typeof sc.recovered === 'string' && !!restoredPosOf.get(sc);
    const code = restored ? (sc.recovered as string) : sc.source;
    const gens = await localTry<UuidGen[]>({ job: 'uuid-named', code, names: [name] }, 'field', '加密方式核对：在 ' + shortUrl(sc.url) + ' 里找 ' + name + ' 出错');
    if (!alive()) return null;
    if (gens?.length) return { gen: gens[0], at: { sc, code, restored } };
  }
  return null;
}
/**
 * 2026-12-05 用户（birdreport 的请求头 requestid）：「这个是UUID，插件没有问题能找到加密位置，就是我说一下这个是UUID你看看，
 * 让插件认识一下以后就说是UUID」。
 * 写进去的值是认得出的 UUID 生成函数给的（uuid-detect.ts：顺着变量、函数调用找到它），同一接口里这个字段的每一个值都符合它生成的格式：
 * 就是 UUID（随机的），不当摘要重算、不当密文解。返回空数组：不是；null：用户已经点了别的字段
 */
async function uuidVerdictLines(r: NetworkRequestInfo, f: WireField, prepared: { sc: Script; restored: boolean; code: string; writers: FieldWriter[] }[], alive: () => boolean, progress: (text: string) => void): Promise<HTMLElement[] | null> {
  const v = f.value.trim();
  // 只有 32 个十六进制字符（可以带连字符）的值可能是 UUID：别的不用去看代码
  // 随机 UUID 再取摘要的（md5(uuid())）：摘要输出的长度（MD5 32 个、SHA-1 40 个、SHA-224 56 个、SHA-256 / SM3 64 个、SHA-512 128 个）
  if (!/^[0-9a-fA-F-]+$/.test(v) || ![32, 40, 56, 64, 128].includes(v.replace(/-/g, '').length)) return [];
  const label = requestLabel({ method: r.method, url: r.url });
  const vals = [...new Set([v, ...requests.filter((x) => requestLabel({ method: x.method, url: x.url }) === label).flatMap((x) => wireFieldsOf(x).filter((g) => g.where === f.where && g.path === f.path).map((g) => g.value.trim()))])];
  for (const p of prepared.slice(0, 8)) {
    if (!p.writers.length) continue;
    progress('正在核对「' + f.path + '」的加密方式：看写进去的值是不是生成 UUID 的函数给的…');
    const got = await localTry<UuidSource[]>({ job: 'uuid-sources', code: p.code, offsets: p.writers.slice(0, 12).map((w) => w.start) }, 'field', '加密方式核对：在 ' + shortUrl(p.sc.url) + ' 里找生成 UUID 的函数出错');
    if (!alive()) return null;
    for (const s of got ?? []) {
      let gen = s.gen;
      let at: UuidAt = { sc: p.sc, code: p.code, restored: p.restored };
      if (!gen && s.unresolved) {
        const other = await uuidGenNamed(s.unresolved, p.sc, alive);
        if (!alive()) return null;
        if (other) { gen = other.gen; at = other.at; }
      }
      if (!gen) continue;
      // 生成的 UUID 又取了摘要：按摘要的输出（再转大小写的按转了之后的）核对
      if (s.hash) {
        const hashed = uuidLayoutAfter(digestHexLayout(s.hash.algo), s.transforms);
        if (hashed.length === null || !vals.every((x) => uuidFits(x, hashed))) continue;
        return hashedUuidLines(f, gen, s.hash, s, hashed, at, { sc: p.sc, code: p.code, restored: p.restored }, vals.length, alive);
      }
      // 生成之后又转了大小写、去掉了连字符的，按处理之后的格式核对；有一个值不符合就不是它直接给的
      const layout = uuidLayoutAfter(gen.layout, s.transforms);
      if (vals.every((x) => uuidFits(x, layout))) return uuidLines(gen, s, layout, at, vals.length);
    }
  }
  return [];
}
/** 摘要输出写成十六进制的格式（字节数按算法；认不出的算法长度为 null） */
function digestHexLayout(algo: string): UuidLayout {
  const bytes: Record<string, number> = { MD5: 16, 'SHA-1': 20, 'SHA-224': 28, 'SHA-256': 32, 'SHA-512': 64, SM3: 32 };
  return { length: bytes[algo] ? bytes[algo] * 2 : null, dashes: [], version: null, variant: null, same: [], letters: 'any' };
}
/**
 * 2026-12-06 用户（kugou：「mid 就是 kg_mid cookie 的值；如果没有 kg_mid，会先生成一个随机 GUID，再计算 MD5(GUID)，把它写入 kg_mid；
 * uuid 直接等于 mid」「这个插件好像没有显示」）。getKgMid 里 n = d.Guid()（随机 UUID），写进 Cookie kg_mid 的是 d.Md5(n)：
 * 值是 32 个十六进制字符，输入是随机的，重算不出来，原来写「不确定」。认出「随机 UUID 再取摘要」（uuid-detect.ts 的 hash）：
 * 加密方式写摘要算法和随机生成，生成 UUID 的函数、取摘要的函数（在页面里用固定输入核对过的写结果）、写之前先读同名 Cookie 的那一处都能点了定位
 */
async function hashedUuidLines(f: WireField, g: UuidGen, h: NonNullable<UuidSource['hash']>, s: UuidSource, layout: UuidLayout, at: UuidAt, hashAt: UuidAt, n: number, alive: () => boolean): Promise<HTMLElement[] | null> {
  // 取摘要的函数在页面里用固定输入 "abc" 核对的结果（与通用核对那几行是同一个结果，核对过的不再调）。
  // 核对是在原文上认的函数，位置是原文的偏移：h.fn 是还原后的代码里的位置时只按名字对
  const vectors = await digestVectorsOf(hashAt.sc);
  if (!alive()) return null;
  const cv = vectors.find((x) => x.result !== 'failed' && (x.label === h.name || (!hashAt.restored && !!h.fn && x.at >= h.fn.start - 64 && x.at <= h.fn.end)));
  const algo = cv?.result === 'different' ? '改过的 ' + h.algo : h.algo;
  const spot = codeSpot(at.sc, at.code, g.start, at.restored);
  const who = g.name || (g.how === 'randomUUID' ? 'crypto.randomUUID()' : '写入位置这里的代码');
  const out: HTMLElement[] = [
    provHead('ok', '加密方式', algo + '（输入是随机生成的 UUID）'),
    provLink('info', '生成 UUID 的是 ' + who + '（' + spot.text + '，点这里定位）' + (s.steps.length ? '：' + s.steps.join('，') : ''), '在代码里定位生成它的函数', spot.jump),
  ];
  if (h.fn) {
    const hs = codeSpot(hashAt.sc, hashAt.code, h.fn.start, hashAt.restored);
    out.push(provLink('info', '取 ' + h.algo + ' 的是 ' + h.name + '（' + hs.text + '，点这里定位）'
      + (cv ? '：在页面里用固定输入 "abc" 核对过，' + (cv.result === 'standard' ? '与标准 ' + cv.algo + ' 相同' : '结果与标准 ' + cv.algo + ' 不同') : ''), '在代码里定位这个函数', hs.jump));
  }
  if (s.cookieRead && f.where === 'cookie') {
    const rs = codeSpot(hashAt.sc, hashAt.code, s.cookieRead.start, hashAt.restored);
    // 条件原样写出来（d.IsEmpty(e)），不猜它是不是「为空」
    const cond = hashAt.code.slice(s.cookieRead.test.start, s.cookieRead.test.end).replace(/\s+/g, ' ');
    const test = cond.length <= 80 ? cond : cond.slice(0, 77) + '…';
    out.push(provLink('info', '写这个 Cookie 之前先读了它（' + rs.text + '，点这里定位），只在 if (' + test + ') ' + (s.cookieRead.branch === 'then' ? '成立' : '不成立') + '时生成、写入；其余时候用读到的值',
      '在代码里定位读它的地方', rs.jump));
  }
  // 取摘要之前对 UUID 做过的处理（md5(uuid().replace(/-/g, ''))）：照实写，摘要的输入是处理后的
  const inner = (h.inner ?? []).map((x) => (x === 'strip-dashes' ? '去掉连字符' : x === 'upper' ? '转成大写' : '转成小写'));
  out.push(provEvidence('依据：' + uuidHowText(g) + (inner.length ? '，' + inner.join('、') : '') + '，再用 ' + h.name + ' 取 ' + h.algo + '。' + (n > 1 ? '同一接口的 ' + n + ' 个值都符合' : '这个值符合') + ' ' + h.algo + ' 的输出：' + uuidLayoutText(layout)));
  out.push(provEvidence('它是随机生成的，不由请求里的别的值算出来' + (s.cookieRead ? '' : '：每次生成都不一样')));
  return out;
}
/**
 * 2026-12-06 kugou：请求参数 mid、uuid 与 Cookie kg_mid 是同一个值（随机 UUID 的 MD5，存在 Cookie 里，页面读出来带上）。
 * 字段自己的写入位置认不出（getKgMid 先读 Cookie，没有才生成）时：这个值与一个 Cookie 完全相同、那个 Cookie 的写入认得出是怎么来的，
 * 结论照搬那个 Cookie 的，并写明是同一个值。只看 Cookie（存着的值），不看别的请求参数（免得互相引用）
 */
async function cookieTwinLines(r: NetworkRequestInfo, f: WireField, alive: () => boolean, progress: (text: string) => void): Promise<HTMLElement[] | null> {
  if (f.where === 'cookie' || f.value.length < 16) return [];
  for (const c of wireFieldsOf(r).filter((g) => g.where === 'cookie' && g.value === f.value).slice(0, 2)) {
    const prep: { sc: Script; restored: boolean; code: string; writers: FieldWriter[] }[] = [];
    for (const sc of scripts.filter((x) => x.source.length <= 3_000_000 && x.source.includes(c.field)).slice(0, 8)) {
      // 点过这个 Cookie 的，原文里的写入位置已经有了（与字段溯源同一个键）
      const wk = codeKey(sc, false, sc.source) + ':cookie:' + c.field;
      let ws = writersBy.get(wk);
      if (!ws) {
        progress('正在核对「' + f.path + '」：它与 Cookie ' + c.field + ' 的值相同，看 ' + shortUrl(sc.url) + ' 里写这个 Cookie 的地方…');
        const scan = await localTry<FieldScan>({ job: 'field-scan', code: sc.source, field: c.field, header: false, cookie: true }, 'field', '加密方式核对：在 ' + shortUrl(sc.url) + ' 里找写 Cookie ' + c.field + ' 的地方出错');
        if (!alive()) return null;
        ws = scan?.writers ?? undefined;
      }
      if (ws?.length) prep.push({ sc, restored: false, code: sc.source, writers: ws });
    }
    if (!prep.length) continue;
    const lines = await uuidVerdictLines(r, c, prep, alive, progress);
    if (lines === null) return null;
    if (!lines.length) continue;
    const [head, ...rest] = lines;
    return [head, provLine('info', '这个值就是 Cookie ' + c.field + ' 的值（完全相同），下面是这个 Cookie 是怎么来的'), ...rest];
  }
  return [];
}
/** UUID 的结论：加密方式、生成它的函数（点了定位）、依据（怎么生成的、线上的值符合它生成的格式）、它是随机的 */
function uuidLines(g: UuidGen, s: UuidSource, layout: UuidLayout, at: UuidAt, n: number): HTMLElement[] {
  const spot = codeSpot(at.sc, at.code, g.start, at.restored);
  const who = g.name || (g.how === 'randomUUID' ? 'crypto.randomUUID()' : '写入位置这里的代码');
  const tr = s.transforms.map((x) => (x === 'upper' ? '转成大写' : x === 'lower' ? '转成小写' : '去掉连字符'));
  return [
    provHead('ok', '加密方式', uuidTitle(g, s.transforms)),
    provLink('info', '生成它的是 ' + who + '（' + spot.text + '，点这里定位）' + (s.steps.length ? '：' + s.steps.join('，') : ''), '在代码里定位生成它的函数', spot.jump),
    // randomUUID、uuid 库的写法本身已经说了是第 4 版，不再重复
    provEvidence('依据：' + uuidHowText(g) + (g.how === 'randomUUID' || g.how === 'bytes' ? '' : '——' + uuidKindText(g)) + (tr.length ? '；生成之后又' + tr.join('、') : '') + '。'
      + (n > 1 ? '同一接口的 ' + n + ' 个值都符合' : '这个值符合') + '这个格式：' + uuidLayoutText(layout)),
    ...(g.random ? [provEvidence('它是随机生成的，不由请求里的别的值算出来：每次请求都不一样')] : []),
  ];
}
/**
 * 来源没能直接确定的：用请求里的值在本地重算摘要、当密文在本地解；都核对不出来就写「不确定」和查过什么（origin 是 fieldOriginLines 的结果）
 */
async function fieldVerdictLines(r: NetworkRequestInfo, f: WireField, prepared: { sc: Script; restored: boolean; code: string; writers: FieldWriter[] }[], origin: FieldOrigin, recorded: RecordedVerdict | null, alive: () => boolean, progress: (text: string) => void, why: HTMLElement[] = [], wasm: WasmLead | null = null, found: FoundWriter[] = []): Promise<HTMLElement[] | null> {
  const out: HTMLElement[] = [...origin.lines];
  const v = f.value;
  const shape = valueShape(v);
  const fields = wireFieldsOf(r);
  // UUID（在④之前）：写进去的值是认得出的 UUID 生成函数给的、线上的值都符合它生成的格式——随机的，不用重算、不用解
  const uuid = await uuidVerdictLines(r, f, prepared, alive, progress);
  if (!alive() || uuid === null) return null;
  if (uuid.length) return [...out, ...uuid];
  // 与一个 Cookie 是同一个值、那个 Cookie 认得出是怎么来的（随机生成的 UUID、再取了摘要的）：结论照搬，写明是同一个值
  const twin = await cookieTwinLines(r, f, alive, progress);
  if (!alive() || twin === null) return null;
  if (twin.length) return [...out, ...twin];
  // 2026-12-07 gdtv 的 X-ITOUCHTV-Ca-Timestamp：整个值就是发这个请求那一刻的时间戳：没有加密；是 WASM 导出函数写的、它会读当前时间的，写明怎么读的
  const st = wholeStamp(v, r.time);
  if (st) return [...out, ...stampVerdictLines(st, r.time, wasm)];
  // 2026-12-07 gdtv 的 X-ITOUCHTV-Ca-Signature（用户：「不要在 Ca-Signature 上爆破标准摘要（275514 次）和标准密码（3310 种组合）」）：
  // JS 里没有写它的代码、页面里的 WASM 导出函数构造了请求头的，不在 JS 里重算、试解密。记录加密调用时记下了模块内存里的串的，
  // 只拿这些串当密钥、盐重算摘要和 HMAC（gdtv 的 HMAC 密钥就在那里），别的照旧不试
  const wasmOnly = !!wasm && !prepared.some((p) => p.writers.length);
  const mineMod = wasmOnly ? wasmModuleMatcher(wasm!.mod) : null;
  const memToks = mineMod ? [...wasmMemTokens.values()].filter((x) => mineMod(x.url)).length : 0;
  if (wasmOnly && !memToks) return [...out, ...wasmSignLines(r, f, wasm!, null)];
  // ④ 摘要：用这次请求里的值、写入位置和摘要调用附近的字面量，在本地按标准实现重算
  progress('正在核对「' + f.path + '」的加密方式：用请求里的值在本地重算…');
  await new Promise<void>((res) => setTimeout(res, 0));
  if (!alive()) return null;
  // 2026-12-08 birdreport：正文是加密的、记录到了加密它的调用时，它的明文也算这次请求里的值（排在整段的值最前，三段的拼法里用得上）
  const atoms = [...bodyPlainAtoms(r, f), ...requestAtoms(fields, { method: r.method, url: r.url, ...(r.postData !== undefined ? { postData: r.postData } : {}) }, f)];
  // 值像密文的，第 ⑤ 步多半要找脚本里加密的调用：重算摘要的时候就在另一个 Worker 里先找着（localDecrypt 取用）
  const cipherList = (): Script[] => [...prepared.map((p) => p.sc), ...scripts.filter((sc) => !prepared.some((p) => p.sc === sc) && sc.source.length <= 3_000_000)];
  let verifying = true;
  if (!wasmOnly && shape.bytes && shape.bytes.length >= 8) void pumpSites(siteJobs(cipherList(), 'encrypt'), 'encrypt', 'scan', () => verifying && alive(), true);
  const salts: Atom[] = [];
  /** 写入位置附近的整数字面量（第 5 步的搜索用） */
  const numLits: string[] = [];
  /** 字面量写在哪里（按它的文字记：重算在 Worker 里做，回来的是副本，不是这里的对象） */
  const saltAt = new Map<string, { sc: Script; code: string; at: number; restored: boolean }>();
  const variantsOf = new Map<Script, DigestKind[]>();
  const findingsOf = new Map<Script, CryptoFinding[]>();
  const allFindings: CryptoFinding[][] = [];
  const modified: { sc: Script; f: CryptoFinding }[] = [];
  const addFindings = (sc: Script, fs: CryptoFinding[]): void => {
    findingsOf.set(sc, fs);
    variantsOf.set(sc, variantsFromFindings(fs));
    if (fs.length) allFindings.push(fs);
    for (const x of fs) if (x.status === 'modified' && x.modified.length) modified.push({ sc, f: x });
  };
  for (const p of wasmOnly ? [] : prepared.slice(0, 8)) {
    const lits = await localTry<SecretSource[]>({ job: 'salts', code: p.code, offsets: p.writers.slice(0, 6).map((w) => w.start), hashCall: HASH_CALL.source }, 'field', '加密方式核对：分析 ' + shortUrl(p.sc.url) + ' 出错');
    if (!alive()) return null;
    for (const x of lits ?? []) {
      if (typeof x.text !== 'string' || x.text === v || salts.length >= 400) continue;
      salts.push({ label: x.from, text: x.text, kind: 'salt' });
      if (x.at !== undefined && !saltAt.has(x.text)) saltAt.set(x.text, { sc: p.sc, code: p.code, at: x.at, restored: p.restored });
    }
    // 2026-12-14（match/1）：写入位置附近的整数字面量（和只由数字算成的式子）：只交给第 5 步的搜索认「减去 / 加上的数」，不当盐
    const nums = await localTry<string[]>({ job: 'num-literals', code: p.code, offsets: p.writers.slice(0, 6).map((w) => w.start), hashCall: HASH_CALL.source }, 'field', '加密方式核对：分析 ' + shortUrl(p.sc.url) + ' 出错');
    if (!alive()) return null;
    for (const x of nums ?? []) if (numLits.length < 128 && !numLits.includes(x)) numLits.push(x);
    const cr = await cryptoOf(p.sc, p.restored, p.code);
    if (!alive()) return null;
    if (cr) addFindings(p.sc, cr.findings);
  }
  // 摘要的实现常常在单独的库里、不在调用栈上：原文里有标准摘要常量的脚本也看（最多 8 个；一对常量只剩一个的多半改过，排前面），找改过的常量
  // 2026-12-15（猿人学 match/1：md5 库每次调用都 eval 一次）：还不在列表里的内联脚本、eval 出来的脚本也看（只差几个字面量的只看最新的一份）
  const libs = (wasmOnly ? [] : [...scripts, ...(rtStatus === 'connected' ? unlistedScripts(true) : [])]).filter((sc) => !prepared.some((x) => x.sc === sc) && sc.source.length <= 3_000_000 && DIGEST_MARK.test(sc.source))
    .map((sc) => ({ sc, odd: DIGEST_PAIRS.some(([a, b]) => a.test(sc.source) !== b.test(sc.source)) }))
    .sort((a, b) => Number(b.odd) - Number(a.odd)).slice(0, 8).map((x) => x.sc);
  for (const sc of libs) {
    if (!cryptoBy.has(codeKey(sc, false, sc.source))) progress('正在核对「' + f.path + '」的加密方式：看 ' + scriptLabel(sc) + ' 里摘要算法的常量…');
    const cr = await cryptoOf(sc, false, sc.source);
    if (!alive()) return null;
    if (cr) addFindings(sc, cr.findings);
  }
  // 长一些、不像普通单词的字面量在前（更像密钥、盐）
  salts.sort((a, b) => Number(/^[a-z]+$/i.test(a.text) || a.text.length < 4) - Number(/^[a-z]+$/i.test(b.text) || b.text.length < 4));
  // 2026-12-07 gdtv.cn：记录加密调用时 WASM 导出函数返回那一刻内存里的片段，最像密钥的 60 个放在最前（脚本里的字面量照旧在后面）
  const wasmSalts: Atom[] = keyLike([...wasmMemTokens].filter(([t]) => t !== v).map(([t, x]) => ({ label: x.fn + ' 返回时内存里的串', text: t, kind: 'salt' as const }))).slice(0, 60);
  salts.unshift(...wasmSalts);
  if (shape.jwt) {
    verifying = false;
    const key = jwtKeyAmong(shape.jwt, salts);
    const at = key ? saltAt.get(key.text) : undefined;
    if (key) {
      out.push(provHead('ok', '加密方式', shape.jwt.algName + '，JWT 是页面自己签的（密钥 = ' + key.label + '，消息 = 头部.载荷）'));
      if (at) { const spot = codeSpot(at.sc, at.code, at.at, at.restored); out.push(provLink('info', key.label + ' 写在 ' + spot.text + '（点这里定位）', '在代码里定位这个字面量', spot.jump)); }
      out.push(provEvidence('依据：在本地重算出的签名与它的第三段一个字节不差'));
      return out;
    }
    out.push(provHead('warn', '加密方式（签名的密钥）', '不确定'));
    out.push(whyUnsure(/^HS/.test(shape.jwt.alg) ? '写入位置和摘要调用附近的 ' + salts.length + ' 个字面量当密钥都算不出这个签名：密钥不在脚本里（通常在服务器上，JWT 是服务器签发的）' : '头部写的是 ' + (shape.jwt.alg || '（没写）') + '，签名用的是私钥，页面里不会有'));
    return out;
  }
  // 2026-12-17 用户：「找找让用户等待的地方哪里可以变快」。第 ⑤½ 步搜算法步骤（下面的 searchLeadFor）要两三秒，和重算摘要、试密钥互不相干：
  // 在另一个 Worker 里同时开始；前面两步已经核对出来的就不要它的结果，停掉
  const smp = wasmOnly ? [] : fieldSamples(r, f);
  const leading = smp.length >= 2 ? searchLeadFor(f, smp, [...salts.map((x) => x.text), ...numLits], { findings: modified.map((x) => x.f) }, 'ahead') : null;
  // 前面就有了结果、不等它的时候，它出的错没有人接
  leading?.catch(() => undefined);
  const dg = await localTry<DigestResult>({ job: 'digest', value: v, atoms: [...atoms, ...salts], findings: allFindings, maxMs: 1500 }, 'field', '加密方式核对：重算摘要出错');
  if (!alive()) return null;
  if (dg && dg.match) {
    verifying = false;
    dropLocalJobs('ahead');
    const m = dg.match;
    out.push(provHead('ok', '加密方式', (m.hmac ? 'HMAC-' : '') + m.kindName + (m.changes ? '（不是标准的：常量改过，改的地方见下面）' : '（标准的）')));
    // 2026-12-10 用户（mashangpa 第 4 题）：标准摘要写成管线，公式、输入照管线写（代码里摘要调用的各段优先）；写不成的照原来的写法
    const dp = m.std ? await digestPipe(r, f, m.std, m.parts ?? [], prepared, alive) : null;
    if (!alive()) return null;
    out.push(provLine('info', '这个值 = ' + (dp?.formula ?? m.text)));
    // 2026-12-07 用户（截图：AES 的密钥框）：「其它的加密能不能也像AES这样，清楚一点，把加密相关参数的放一个框里包括要加密的消息什么的」。
    // 实际送进摘要的消息、HMAC 的密钥、WASM 内存里取到的盐放进一个框；各段的值、字面量写在哪照旧写在框下面
    const memOf = (t: string): string => { const w = wasmMemTokens.get(t); return w ? ' · ' + w.fn + ' 返回时在模块的内存里，脚本里没有' : ''; };
    const boxRows: ParamRow[] = [];
    if (m.message !== undefined) boxRows.push({ k: m.inner ? '里层的输入' : '消息', v: m.message, m: m.message.length + ' 个字符' });
    if (m.key !== undefined) boxRows.push({ k: '密钥', v: m.key, m: m.key.length + ' 个字符' + (m.atoms.find((a) => a.text === m.key) ? ' · ' + m.atoms.find((a) => a.text === m.key)!.label : '') + memOf(m.key) });
    for (const t of new Set(m.atoms.filter((a) => a.kind === 'salt' && a.text !== m.key && wasmMemTokens.has(a.text)).map((a) => a.text))) boxRows.push({ k: '盐', v: t, m: t.length + ' 个字符' + memOf(t) });
    if (boxRows.length) out.push(paramBox(boxRows));
    if (dp) out.push(...dp.inputs);
    else for (const x of m.values) out.push(provLine('info', '其中 ' + x));
    // 同一个字面量在前后各用一次（盐 + … + 盐）：写在哪只写一次（管线的输入里已经写了位置的不再写）
    const placed = new Set<string>(dp?.placed ?? []);
    for (const a of m.atoms) {
      const at = a.kind === 'salt' && !placed.has(a.text) ? saltAt.get(a.text) : undefined;
      if (!at) continue;
      placed.add(a.text);
      const spot = codeSpot(at.sc, at.code, at.at, at.restored);
      out.push(provLink('info', a.label + ' 写在 ' + spot.text + '（点这里定位）', '在代码里定位这个字面量', spot.jump));
    }
    for (const c of m.changes ?? []) out.push(provLine('warn', '与标准 ' + m.kindName.replace('改过的 ', '') + ' 不同的地方：' + c + '（别的都与标准相同：只换这几个常量就算出了线上的值）'));
    if (dp) out.push(...dp.pipe);
    out.push(provEvidence('依据：用这次请求里的值在本地' + (m.changes ? '按改过的常量' : '按标准实现') + '重算，结果与这个值一个字符不差'));
    return out;
  }
  if (wasmOnly) return [...out, ...wasmSignLines(r, f, wasm!, { tokens: salts.length, tried: dg?.tried ?? 0 })];
  // ⑤ 密文：脚本里加密调用附近的字面量、它闭包里的值当密钥，在本地按标准算法解开
  let cipher: LocalDecrypt | null = null;
  if (shape.bytes && shape.bytes.length >= 8) {
    cipher = await localDecrypt(v, cipherList(), new Set(), alive, progress, 'encrypt', Date.now() + 5000);
    verifying = false;
    if (!alive() || !cipher) return null;
    if (cipher.hit) {
      dropLocalJobs('ahead');
      const h = cipher.hit;
      const place = cipher.site ? await codePlaceRows(cipher.site.u, { start: cipher.site.site.start, end: cipher.site.site.end, fn: cipher.site.site.fn ? cipher.site.site.fn.label : '顶层' }, '加密', 'field', alive) : [];
      if (!place) return null;
      const det = localHitLines(cipher, '', !place.length);
      if (!(await withParamOrigins(h, det, r, f.where + ' ' + f.path, alive, f))) return null;
      out.push(...det, ...place);
      if (h.text !== null) { out.push(provHead('info', '解开后的明文', '', h.compressed ? { hint: '解密后还有一层 ' + h.compressed + ' 压缩，已经解压' } : {})); out.push(bodyBlock(h.text, { plain: true })); }
      return out;
    }
  }
  // 2026-12-14 未知自定义算法第 5 步（用户「做」）：标准的摘要、密文都核对不出来：用这一页带这个字段的几次请求搜一条能执行的管线
  // （core/pipeline-search.ts，在 Worker 里，有时间上限；常量、密钥、减去的数只从写入位置和摘要调用附近的字面量里认）。
  // 3 个以上请求全都逐字对上的：写成加密方式，有这一页分不出的地方也不写不确定（2026-12-15 用户：「能分析出来就不要写不确定」）；不到 3 个请求的：照旧写不确定，
  // 步骤和规则照写，下面照旧给记录加密调用的入口；有认不出的一段的：面板不写，只进证据包和简报
  if (smp.length >= 2) progress('正在核对「' + f.path + '」的加密方式：用这一页带它的 ' + smp.length + ' 个请求搜算法的步骤…');
  // 2026-12-14（match/1）：认出的、常量改过的摘要也交给搜索（摘要那一步按改过的常量试）
  let sl = await leading;
  if (!alive()) return null;
  // 2026-12-16 用户（match/12）：管线是从值里搜出来的，看不出 Base64 是谁转的；写它的代码里就是 btoa(…) 的标出来
  if (sl && !sl.verdict.unknown && sl.verdict.exact === sl.verdict.n) {
    const seen = await btoaInCode(sl, f, found, prepared, alive);
    if (!alive()) return null;
    if (seen) sl = leadWith(sl, seen);
  }
  const sw = sl && !sl.verdict.unknown && sl.verdict.exact === sl.verdict.n ? searchLeadLines(r, f, sl, writerScripts(prepared)) : null;
  if (sw?.settled) return [...out, ...sw.lines];
  // ⑥ 都核对不出来：写不确定；why：看得出原因的（在 JSVMP 解释器里算的），和下面的原因一样不显示（见 whyUnsure）
  const reasons = why.map(whyUnsure);
  if (sw) out.push(...sw.lines, ...reasons);
  else {
    out.push(provHead('warn', '加密方式', '不确定'), ...reasons);
  }
  // 2026-12-08 用户（birdreport 的 sign）：请求体是 RSA 公钥密文、没有明文时写明核对不了的原因
  const rsaNote = await bodyRsaNote(r, f);
  if (!alive()) return null;
  if (rsaNote) out.push(whyUnsure(rsaNote));
  // 记录加密调用：没记录过的给一个入口；记录过的写对的结果
  // 2026-12-05 用户：「已经触发3次了，还是不确定，这句话是不是得改一下，就不要说再发一次请求了吧」。
  // 这次请求是记录期间发的还对不上：再发也一样，照实写记录到了什么、差在哪；只有开始记录之前发的请求才说再发一次
  const during = callRec.startedAt > 0 && r.time >= callRec.startedAt && (callRec.active || !callRec.stoppedAt || r.time <= callRec.stoppedAt);
  // 看得出是在 JSVMP 解释器里算的（why）：不再写「记录到的调用里没有这个值、从写入位置往里追」（盯着浏览器自带的函数已经看到是解释器设的）
  if (recorded?.note && !why.length) out.push(whyUnsure(recorded.note));
  if (recorded?.process?.length) out.push(...recorded.process);
  // 只盯着浏览器自带的函数（没有记录着的加密函数）、或已经写了 JSVMP 的原因：不写「记录着的函数一次都没有被调用」
  const gone = during ? recGone(r) : null;
  if (recorded?.note || why.length || (during && callRec.points + callRec.seeds === 0)) { /* 已写，或没有可说的 */ } else if (gone?.n) {
    // 2026-12-15（6d，bilibili）：记录着的函数所在的脚本这个页面没有加载（刷新后加载的是另一版），它们这次根本不会被调用：不说「算它的函数不在记录着的函数里」
    out.push(...goneLines(gone, '算的'));
  } else if (during) {
    out.push(whyUnsure('这次请求是记录期间发的，记录着的 ' + (callRec.points + callRec.seeds) + ' 个函数一次都没有被调用：算它的函数不在记录着的函数里（名字被压缩了，或算法是页面自己写的），再发请求也一样。'
      + (callRec.seeds ? '已经在从写「' + callRec.seedField + '」的函数往里追，它们这次也没有被调用：这次请求走的不是找到的那个写入位置'
        : '停止记录后点「再记录」，会从这个字段的写入位置所在的函数往里追（要先在下面找到它的写入位置）')));
  }
  const again = recomputeHint(r, f);
  // 正在记录：开始记录之前发的请求只写下一步怎么做。记录期间发的不写，上面的记录状态条里有
  if (callRec.active) { if (!during) out.push(beforeRecLine(recomputeStep(r, f), again)); }
  // 2026-12-14 晚上用户：「改一下：遇到不确定的不要自动开启加密定位记录」（收回当天下午的「点到不确定的字段自动开始记录，最多3次」）：
  // 写出不确定时只给开始记录的入口，不自己开始
  else {
    out.push(actionLink('要确定它的加密位置和算法：点这里开始记录加密调用', '在脚本里认出的摘要、HMAC、加密、签名函数上记录页面的调用（只读，不改页面）。开始以后' + again, () => { void startCallRecording(); }));
  }
  // 2026-12-05 用户（截图圈出「查过的（没有一样能确定…）：」和「不是写死的常量（…里都没有这个值）…」）：「这些也不要」。
  // 没搜到、没找到的不写；值的形状上面「值」那一行已经写了，这里只在长度会让人误以为是某种摘要时才提醒
  const sized = shape.bytes ? digestsOfSize(shape.bytes.length) : [];
  if (sized.length) out.push(whyUnsure('值是 ' + shape.text + '：' + sized.join('、') + ' 的输出' + (shape.bytes!.length === 64 ? '、SM2 或 ECDSA 签名的 r ‖ s' : '') + '是这么长，但别的 ' + shape.bytes!.length * 8 + ' 位的值（截短的摘要、随机数、密文）也是，只凭长度定不了'));
  if (dg && dg.kinds.length) {
    // 2026-12-06 kugou：原来破折号后面只写「输入里有请求之外的东西……或者算法不是标准的」。那次是标准 MD5，输入全是请求里的值和脚本里的字面量，
    // 只是拼法（k=v 之间不加 &）没试过。算不出时三种都可能，照实都写
    out.push(provEvidence('重算摘要：用这次请求里的 ' + atoms.length + ' 个值' + (salts.length ? '、写入位置和摘要调用附近的 ' + salts.length + ' 个字面量' : '') + '，按 ' + dg.kinds.join('、')
      + '（连同 HMAC、套两层）的常见拼法在本地算了 ' + dg.tried + ' 次，没有一次算出这个值' + (dg.timedOut ? '（组合太多，没试完）' : '') + '——可能是拼法不在试过的这些里，也可能输入里有请求之外的东西（密钥、设备信息、别的接口给的值、随机数），或者算法不是标准的', { hide: true }));
  }
  // 2026-12-07 用户圈出「当密文解：……都解不开」：「这些不需要显示」。和上面的「重算摘要」一样是试过没试出来的，都不显示
  if (cipher) {
    out.push(provEvidence(cipher.used.length ? '当密文解：' + cipher.used.length + ' 个脚本里的 ' + cipher.siteCount + ' 处加密调用附近的 ' + cipher.literals + ' 个字面量' + (cipher.live ? '、加密函数闭包里读到的 ' + cipher.live + ' 个值' : '')
      + '当密钥，按标准的 AES / SM4 / 3DES / DES / RC4 试了 ' + cipher.tried + ' 种组合，都解不开' + (shape.bytes && shape.bytes.length <= 32 ? '（密文只有 ' + shape.bytes.length + ' 个字节：这么多组合里碰巧解出几个可见字符的不算，要填充和明文加起来的证据足够才算）' : '') : '当密文解：脚本里没找到写成 x.encrypt(…) 的加密调用，没有可以试的密钥', { hide: true }));
  }
  // 脚本里的摘要函数用固定输入核对过的结果；常量改过的，换掉常量后在本地算，看与页面的结果是不是相同
  const checked = [...new Set([...modified.map((x) => x.sc), ...prepared.map((x) => x.sc), ...libs])].slice(0, 8);
  // 2026-12-06 用户转来的易盾报告：fp 下面列了 DATracker（统计脚本）里的 sha1、hexMD5「与标准相同」，写这个字段的代码不在那个脚本里，
  // 与这个字段无关。与标准相同的只在写入位置所在的脚本里说；别的脚本只说改过的（与标准不同的）
  const own = new Set(prepared.filter((x) => x.writers.length).map((x) => x.sc));
  // 摘要在单独的库里（sign 写在 app.js、md5 在 md5.min.js）：写入位置所在的脚本里按名字调用了它的，也说（9d 复核）
  const calledByWriter = (name: string): boolean => prepared.some((x) => x.writers.length > 0 && new RegExp('(^|[^\\w$.])' + name.replace(/[$]/g, '\\$') + '\\s*\\(').test(x.code));
  for (const sc of checked) {
    progress('正在核对「' + f.path + '」的加密方式：' + scriptLabel(sc) + ' 里的摘要函数用固定输入核对（只读）…');
    const vectors = await digestVectorsOf(sc);
    if (!alive()) return null;
    for (const cv of vectors) {
      if (cv.result === 'failed' || (cv.result === 'standard' && !own.has(sc) && !calledByWriter(cv.label))) continue;
      const mine = (variantsOf.get(sc) ?? []).filter((k) => k.name === '改过的 ' + cv.algo);
      const hit = cv.result === 'different' && cv.got ? mine.find((k) => variantMatches(k, 'abc', cv.got!)) : undefined;
      const known = (findingsOf.get(sc) ?? []).some((x) => x.algo === cv.algo);
      const say = cv.result === 'standard' ? whyUnsure : (t: string): HTMLElement => provLine('warn', t);
      out.push(say(scriptLabel(sc) + ' 里的 ' + cv.label + ' 在页面里用固定输入 "abc" 核对过：'
        + (cv.result === 'standard' ? '与标准 ' + cv.algo + ' 相同（这个字段是不是它算的，要在写入位置下断点看）'
          : '结果是 ' + (cv.got ?? '') + '，与标准 ' + cv.algo + ' 不同。' + (hit ? '改的地方是：' + hit.changes!.join('；') + '——把标准实现的这几个常量换掉，本地算出的结果与页面的相同，别处没改'
            : mine.length ? '脚本里与标准不同的常量（' + mine.flatMap((k) => k.changes ?? []).slice(0, 4).join('；') + '）换进标准实现后，本地算出的结果与页面的仍然不同：别处也改了，改了哪里不确定'
              : known ? '脚本里认出的 ' + cv.algo + ' 常量都与标准相同，改的不是这些常量（移位、轮函数、填充或输出的写法），改了哪里不确定'
                : '脚本里没认出它的常量表（可能是运行时算出来的），改了哪里不确定'))));
    }
  }
  for (const x of modified.slice(0, 4)) {
    if (cryptoVectorsFor(x.sc).some((cv) => cv.algo === x.f.algo && cv.result !== 'failed')) continue;
    out.push(provLine('warn', scriptLabel(x.sc) + ' 里像 ' + x.f.algo + ' 的' + x.f.part + '有 ' + x.f.modified.length + ' 个与标准不同：' + x.f.modified.slice(0, 3).map((m) => '0x' + m.expected.toString(16).padStart(8, '0') + ' 写成了 0x' + m.found.toString(16).padStart(8, '0')).join('、')
      + '（没能在页面里用固定输入核对：改的是不是只有这几处不确定）'));
  }
  return out;
}
// ── 2026-12-05 记录加密调用 ──
// 用户：「你再看看研究一下，我的老师说这个函数本质上是HMAC 算法」「反正你自己结合Skill研究一下，我要所有的网站都能找到加密位置」。
// 只看请求和代码定不了的值（密钥是调用时现算的、字段的名字也是算出来的）：用户点「记录加密调用」，后台在脚本里认出的加密函数
// （core/crypto-calls.ts）的入口和返回处读参数、返回值、调用栈（debugger/call-recorder.ts：只读，读完立刻继续）。
// 之后点请求里的加密字段，拿记录到的调用去对：返回值就是这个值——加密位置确定；拿参数在本地按标准实现重算出这个值——算法、消息、密钥也确定。
// 认不出加密函数的网站（名字压缩了、算法是页面自己写的）：从最近看的那个字段的写入位置所在的函数开始记录，它调用的函数由后台在运行时求出来、
// 接着记录；哪一个的返回值出现在请求里，就接着往它里面追（onCallFound / expandOnPath）。最里面那个返回这个值的函数就是算出它的函数。
/** 这次页面加载里记录到的加密调用 */
const cryptoCalls: CallRecordRow[] = [];
const CRYPTO_CALLS_MAX = 3000;
/**
 * 2026-12-07 gdtv.cn：记录加密调用时，WASM 导出函数返回那一刻模块内存里像密钥的片段（call-recorder 读的）：文字 → 哪个导出函数。
 * 签名的 HMAC 密钥是模块解密后放在内存里的，脚本里没有；核对加密方式时当候选密钥。只在面板内存里，不存盘，换页面不清（同一个模块）
 */
const wasmMemTokens = new Map<string, { fn: string; time: number; /** 模块的地址（记录里 WASM 帧的地址） */ url: string }>();
const WASM_MEM_MAX = 30000;
function addWasmMem(row: CallRecordRow): void {
  for (const t of row.mem ?? []) if (!wasmMemTokens.has(t)) wasmMemTokens.set(t, { fn: row.label, time: row.time, url: row.frames[0]?.url ?? '' });
  // 最早的先丢
  for (const t of wasmMemTokens.keys()) { if (wasmMemTokens.size <= WASM_MEM_MAX) break; wasmMemTokens.delete(t); }
}
const CALL_POINTS_MAX = 160;
/** 往里追（页面自己写的算法）：最多几层、一共加多少个函数 */
const TRACE_DEPTH_MAX = 5;
const TRACE_POINTS_MAX = 160;
const callRec = { active: false, starting: false, points: 0, scripts: 0, seeds: 0, traced: 0,
  /** 2026-12-14 《加密位置从值出发》：按代码写法挑出的函数有几个设上了断点、往上找到了几个调用它们的函数 */
  shapes: 0, climbed: 0, seedField: '', startedAt: 0, stoppedAt: 0, note: '',
  /** 盯着的浏览器自带函数（写给人看的）；hooked：其中有页面在记录前就换掉了的（盯的是换上去的函数） */
  watching: '', hooked: '',
  /** 2026-12-06 spa14：记录着的 WASM 导出函数（写给人看的） */
  wasm: '' };
let callRecReply: ((data: any) => void) | null = null;
let callRecBar: HTMLElement | null = null;
/** 原文里像是有加密函数的脚本才去解析（CryptoJS 的属性名，摘要、加密、签名的名字，摘要的初始值和 HMAC 的填充常量） */
/**
 * 记录加密调用时在多大的脚本里找加密函数（在 Worker 里找）。2026-12-06 国家医保局：解返回内容的 SM4 在 3,442,270 个字符的
 * app.js（webpack 打包、混淆过）里，原来 300 万个字符以上的脚本不找，记录时一个也没下断点。实测在这个脚本里找一遍约 5 秒
 */
const ENTRY_SCAN_MAX = 8_000_000;
/**
 * 2026-12-18 用户（lark.yuekeyun.com 登录页：app.js 有 5,080,358 个字符，登录、RSA 加密都在里面）：原来只看 300 万个字符以内的脚本，记录时写 password 的函数
 * 一个也没下断点，记到的 encryptedString 也往外找不到交过来的那一帧（库和业务代码的模块边界、参数是哪一帧传来的、公钥写在哪都看不了），加密位置只能停在库里。
 * 只针对一个脚本的分析（写字段的函数、记到的调用所在的函数、它往外传值的那几帧、公钥的字面量）和找加密函数一样看到 ENTRY_SCAN_MAX；
 * 把每个脚本都扫一遍的（找库、找 SM2 公钥、找随机数……）照旧只看 300 万个字符以内的
 */
const ONE_SCRIPT_MAX = ENTRY_SCAN_MAX;
const CRYPTO_ENTRY_MARK = /_createHmacHelper|_createHelper|decrypt|decipher|mod_?pow|pow(?:er)?_?mod|mod_?exp|exp_?mod|powm|md5|sha_?(?:1|224|256|384|512)|sm3|hmac|encrypt|sign(?:ature)?\b|1732584193|67452301|1779033703|6a09e667|1937774191|7380166f|909522486|36363636/i;
/**
 * 2026-12-14 《加密位置从值出发》（用户：「能不能插件自己分析出加密位置，比如一个陌生的没见过的网站」）：记录时也在按代码写法挑出的
 * 做计算的函数上等着（shape-candidates.ts，不看名字），最多 SHAPE_POINTS_MAX 个；原文里一处位运算、字符转数字、进制转换都没有的脚本不用解析
 */
const SHAPE_POINTS_MAX = 80;
/**
 * 2026-12-18 用户（lark.yuekeyun.com 登录页，「我要的是所有网站通用」）：页面上还有好几个阿里的安全脚本（验证码、设备指纹、行为采集），里面混淆过的函数
 * 大多是循环里异或、取字符编码的写法，按写法挑出的 139 个函数里 135 个在它们里面；鼠标一动、一按键它们就调用，记录时页面十秒停了五百多次，点登录发不出请求。
 * 按写法挑的函数先从和这次请求有关的脚本里挑：写这个字段的函数所在的脚本、发这次请求的调用栈上的脚本。找到了写字段的函数时只从这些脚本里挑；
 * 没有时别的脚本每个最多挑 SHAPE_PER_SCRIPT 个（按分数），一共不超过 SHAPE_POINTS_MAX 个。认出的加密函数少时空出来的位置只给有关的脚本里的
 */
const SHAPE_PER_SCRIPT = 16;
const SHAPE_MARK = /\^|<<|>>|imul|charCodeAt|fromCharCode|toString\(\s*(?:2|16|32|36)\s*\)/;
/**
 * 2026-12-17 用户：「记录加密调用点击完要过一会才行……你看看速度能不能加快」。网易云登录后的页面 55 个脚本，点了以后要先把每个脚本分析完
 * （找加密函数、这些函数里调用了谁、按写法挑做计算的函数），一个接一个，11～17 秒才开始记录。现在：
 * 三样在一次解析里一起做（record-scan）；看请求的时候就在后台先分析（scanAhead），点的时候多半已经分析完了；
 * 还没分析的用两个 Worker 同时做。按内容记着（脚本没变，刷新页面后也不用重新分析）
 */
const SCAN_KEEP_MAX = 400;
const scanBy = new Map<string, RecordScan>();
const scanRunning = new Map<string, Promise<RecordScan | null>>();
const scanMarks = new WeakMap<Script, { entries: boolean; shapes: boolean; key: string }>();
/** 这个脚本要找什么（原文里没有加密函数的样子、也没有位运算之类的写法：不用解析，返回 null） */
function scanWants(sc: Script): { entries: boolean; shapes: boolean; key: string } | null {
  let m = scanMarks.get(sc);
  if (!m) {
    const small = sc.source.length <= ENTRY_SCAN_MAX, entries = small && CRYPTO_ENTRY_MARK.test(sc.source), shapes = small && SHAPE_MARK.test(sc.source);
    m = { entries, shapes, key: entries || shapes ? codeKey(sc, false, sc.source) : '' };
    scanMarks.set(sc, m);
  }
  return m.entries || m.shapes ? m : null;
}
/** 记录前的脚本分析。分析过的直接给；正在分析的等那一次；做不成返回 null（原因在日志里） */
function scanForRecord(sc: Script, owner: LocalOwner): Promise<RecordScan | null> {
  const m = scanWants(sc);
  if (!m) return Promise.resolve(null);
  const hit = scanBy.get(m.key);
  if (hit) return Promise.resolve(hit);
  const on = scanRunning.get(m.key);
  if (on) return on;
  const run = localTry<RecordScan>({ job: 'record-scan', code: sc.source, entries: m.entries, shapes: m.shapes }, owner, '记录加密调用：分析 ' + shortUrl(sc.url) + ' 出错').then((r) => {
    scanRunning.delete(m.key);
    if (r) {
      if (scanBy.size >= SCAN_KEEP_MAX) scanBy.delete(scanBy.keys().next().value as string);
      scanBy.set(m.key, r);
    }
    return r;
  });
  scanRunning.set(m.key, run);
  return run;
}
/** 后台先分析的脚本最大多少字符：再大的占内存太多（每个字符按 400 字节估），点了「记录加密调用」再分析 */
const SCAN_AHEAD_CHARS = 2_000_000;
const SCAN_AHEAD_WAIT_MS = 1500;
/** 放不下时最多等几次（每次 SCAN_AHEAD_WAIT_MS 的 3 倍）：不为先做这个把别的 Worker 留着的语法树挤掉 */
const SCAN_AHEAD_TRIES = 60;
/** 这次打开面板以后点过请求：之后新加载的脚本也先分析 */
let scanAheadWanted = false;
let scanAheadTimer: number | null = null;
let scanAheadOn = false;
const scanAheadFailed = new WeakSet<Script>();
/** 点过请求之后（接着可能要记录加密调用）：脚本不再增加 1.5 秒后，在后台一个一个先分析好。别的活在等内存、或者放不下时等着 */
function scanAheadSoon(): void {
  if (!scanAheadWanted || scanAheadOn) return;
  if (scanAheadTimer !== null) clearTimeout(scanAheadTimer);
  scanAheadTimer = window.setTimeout(() => { scanAheadTimer = null; void scanAhead(); }, SCAN_AHEAD_WAIT_MS);
}
async function scanAhead(): Promise<void> {
  if (scanAheadOn) return;
  scanAheadOn = true;
  try {
    for (let waited = 0; !callRec.starting; ) {
      const sc = scripts.find((x) => { const m = x.source.length <= SCAN_AHEAD_CHARS && !scanAheadFailed.has(x) ? scanWants(x) : null; return !!m && !scanBy.has(m.key) && !scanRunning.has(m.key); });
      if (!sc) break;
      const room = PANEL_WORKER_LIMIT - panelBudget.total() + localLanes.scan.slot.held;
      if (panelBudget.waiting() > 0 || estimateBytes(sc.source.length, LOCAL_BYTES_PER_CHAR) > room) {
        if (++waited > SCAN_AHEAD_TRIES) break;
        await new Promise((r) => setTimeout(r, SCAN_AHEAD_WAIT_MS * 3));
        continue;
      }
      if (!await scanForRecord(sc, 'scan')) scanAheadFailed.add(sc);
    }
  } finally {
    scanAheadOn = false;
    // 做完了就关掉这个 Worker，占的内存还回去
    const lane = localLanes.scan;
    if (!lane.running && !lane.queue.length) stopLocalWorker(lane);
  }
}
/** 记录着的每个函数（下标和后台的一样） */
interface RecPoint {
  label: string;
  kind: CallRecordPoint['kind'];
  ok: boolean;
  /** 往里追的层数：0 是起点（写字段的函数：它调用的函数直接加进来）；1 以上（名字像加密 / 签名的函数也算 1）要等返回值出现在请求里才接着往里；-1：认出的标准算法入口，不往里追 */
  depth: number;
  /** 它的返回值拿它自己的参数按标准算法重算得出来（或按标准算法解得开）：是标准算法，不用往它里面追 */
  standard?: string;
  /** 对上的是它返回时的变量（它自己的、改过的参数）：标准算法在它里面，算的不是传给它的参数 */
  inside?: boolean;
  /** 正在看它是不是标准算法 */
  checking?: boolean;
  key: string;
  armedAt: number;
  /** 它调用的函数：求出来几个是页面脚本里的 / 代码里列了几处 */
  resolved?: { found: number; tried: number };
  /** 求出来了、还没加进来记录的 */
  pending?: { key: string; point: CallRecordPoint }[];
  /** 已经在记录的、它调用的函数 */
  kids: number[];
  /** 它调用的函数里，所在脚本不在「文件」列表里（或对不上函数）的 */
  unlisted: number;
  muted?: 'hot' | 'nested' | 'dull' | 'deep' | 'heap';
  /** 2026-12-15：断点按这个地址下的（http(s) 脚本，和后台一样）：刷新后新文档里加载了同一个地址的脚本才放得上（rec-gone.ts） */
  url?: string;
}
const recPoints: RecPoint[] = [];
const recKeyTo = new Map<string, number>();
const recAdds = new Map<number, (data: any) => void>();
let recAddSeq = 0;
/** 往里追的起点：最近看的那个字段的写入位置（原文里的范围）。没找到按名字的写入时（名字是算出来的请求头），在 scan 的脚本里找名字是运行时算的请求头写入 */
/** pre：2026-12-06 同花顺，不用暂停就在它的闭包里求出来的、它调用的函数（开始记录时直接加进来，第一次请求就记得到） */
interface TraceSeed { sc: Script; start: number; end: number; pre?: CallRecordFound[]; chain?: ChainArm[] }
/** 值一路返回出来的一个函数（key：记录加密调用时它的那个点）和它调用的、在闭包里求出了定义位置的函数：记录时直接加进来 */
interface ChainArm { key: string; callees: CallRecordFound[] }
let traceSeedsFor: { field: string; header: boolean; seeds: TraceSeed[]; scan: Script[]; value?: string } | null = null;
/**
 * 2026-12-06 同花顺：在页面换上去的 XMLHttpRequest 方法里找到的写入位置（哪个字段、它的值、起点）。之后点的是同一个值的另一个字段
 * （Cookie v 和请求头 hexin-v 是同一个值），那个字段自己没有写入位置时也从这里往里追
 */
let hookSeedsKept: { field: string; value: string; seeds: TraceSeed[] } | null = null;
/** 一个函数在刷新前后都认得出来的记号（有地址的脚本按地址） */
const recKey = (sc: Script, d: DiscoveredScript, bodyStart: number): string => (/^https?:/.test(sc.url) ? sc.url : 'id:' + d.scriptId) + '#' + bodyStart;
/**
 * 2026-12-16：进去时没停到、返回时才记的那一次（late），in 是返回那一刻的，它里面的调用都排在它前面，看着像是在它外面调用的：算出值的函数标到外面一层，
 * 加密过程少一层，加密位置也标到外面一层。它不会停在半路：紧挨在它前面、调用栈从这一次经过的都是它里面的，in 挪到最早的那一次前面
 */
function settleIn(row: CallRecordRow): void {
  const at = row.frames[0]?.fn;
  let first: number | undefined;
  for (let i = cryptoCalls.length - 1; i >= 0; i--) {
    // 调用栈只留前 12 帧，留满了的看不出在不在里面：只往回看 5 秒
    const b = cryptoCalls[i], cut = b.frames.length >= 12;
    if (cut && row.time - b.time > 5000) break;
    // 这一次在 b 的调用栈里是第几帧：同一个函数，再往外每一层都停在同一处，层数也对得上（留满了的不比层数）
    const k = frameOfCall(b, row, 0), fn = b.frames[k]?.fn;
    const same = k >= 0 && (cut || b.frames.length - k === row.frames.length) && (!at || !fn || (at.lineNumber === fn.lineNumber && at.columnNumber === fn.columnNumber));
    // 第 0 帧：同一个函数从同一处调用的上一次（返回了，或者抛了异常），再往前的是那一次里面的
    if (same && k === 0) break;
    if (same) { if (b.in !== undefined && b.out !== undefined) first = Math.min(first ?? b.in, b.in); }
    // 不在它里面的：到头了
    else if (b.out !== undefined && !cut) break;
  }
  // 放在最早那一次和它前面那件事的中间（记录器给的 in、out 是整数）
  if (first !== undefined) { const before = Math.ceil(first) - 1; row.in = before + (first - before) / 2; }
}
/**
 * 2026-12-16：返回值没有记到的：async 函数返回的 Promise、太长的、没等到返回的（抛了异常；从 for…of、try/finally 里返回的，V8 在那里停不下来）。请求里的值可能就是它返回的，
 * 不说成「算它的函数没有记录」。返回了别的东西的（没有返回值、布尔、对象）不算
 */
const returnUnseen = (c: CallRecordRow): boolean => !c.ret && !(c.out !== undefined && (!c.note || /不是字符串或字节$/.test(c.note)));
/** 是哪几个函数（最多写三个），返回的是 Promise 的写出来 */
function unseenLabels(l: CallRecordRow[]): string {
  const names = [...new Set(l.map((c) => c.label + (/^返回的是 Promise/.test(c.note ?? '') ? '，返回的是 Promise' : '')))];
  return names.slice(0, 3).join('；') + (names.length > 3 ? ' 等 ' + names.length + ' 个' : '');
}
/** b 是在 a 执行期间被调用的 */
const nestedIn = (b: CallRecordRow, a: CallRecordRow): boolean => a.in !== undefined && a.out !== undefined && b.in !== undefined && b.out !== undefined && a.in < b.in && b.out < a.out && (!a.waits || ranIn(b, a, true));
/** ranIn 用到的：编号对回记录，求过的；记录多了几条就重新求 */
let ranKept: { n: number; last: CallRecordRow | undefined; bySeq: Map<number, CallRecordRow>; unseen: CallRecordRow[]; had: WeakMap<CallRecordRow, Map<number, boolean>> } = { n: -1, last: undefined, bySeq: new Map(), unseen: [], had: new WeakMap() };
/**
 * 2026-12-16：a 停在半路过（async 函数、生成器）：停着的时候页面在执行别的，先后说明不了 b 是在它里面调用的，要看 b 进去时的调用栈经过哪几次调用（记录器写的 under）。
 * async 函数停过以后接着执行，栈上只剩它自己，再往外的看它进去时的。sure：一定在里面，分不清是哪一次的，每一个都在 a 里面才算；不要求 sure 的：可能在里面
 */
function ranIn(b: CallRecordRow, a: CallRecordRow, sure: boolean): boolean {
  const n = cryptoCalls.length, last = cryptoCalls[n - 1];
  if (ranKept.n !== n || ranKept.last !== last) ranKept = { n, last, bySeq: new Map(cryptoCalls.map((c) => [c.seq, c])), unseen: cryptoCalls.filter((c) => c.unseen), had: new WeakMap() };
  const { bySeq, unseen, had } = ranKept, kept = had.get(a) ?? new Map<number, boolean>();
  had.set(a, kept);
  const at = (c: CallRecordRow): boolean => {
    const key = c.seq * 2 + Number(sure), known = kept.get(key);
    if (known !== undefined) return known;
    const through = (s: number): boolean => { if (s === a.seq) return true; const o = bySeq.get(s); return !!o && o.in !== undefined && o.in > a.in! && at(o); };
    // 开始记录以前就进去了、那时还没返回的：也可能是它
    const lost = (l: number[]): boolean => unseen.some((u) => u.point === bySeq.get(l.find((s) => bySeq.has(s)) ?? 0)?.point && (u.out ?? Infinity) > c.in!);
    const yes = (c.under ?? []).some((l) => (sure ? l.every(through) && !lost(l) : l.some(through)));
    kept.set(key, yes);
    return yes;
  };
  return at(b);
}
/** 又开始记录：上一次记录留下的调用整体挪到前面去（见 startCallRecording）。0 是没记着的一次，不动 */
function moveBack(shift: number): void {
  for (const c of cryptoCalls) { c.seq -= shift; if (c.in !== undefined) c.in -= shift; if (c.out !== undefined) c.out -= shift; if (c.under) c.under = c.under.map((l) => l.map((s) => (s ? s - shift : 0))); c.point = -1; }
}
/** 返回了同一个值的两次（签名、密文，不会碰巧一样）：b 可能在 a 里面的，就当在它里面 */
const mayNest = (b: CallRecordRow, a: CallRecordRow): boolean => nestedIn(b, a) || (!!a.waits && nestedIn(b, { ...a, waits: undefined }) && ranIn(b, a, false));
/** a 停在半路的时候进去的、分不清是不是在它里面的（同一个函数那时还有别的调用也没返回） */
const mixedUp = (a: CallRecordRow): CallRecordRow[] => (a.waits && a.in !== undefined && a.out !== undefined ? cryptoCalls.filter((b) => b.in !== undefined && a.in! < b.in && b.in < a.out! && ranIn(b, a, false) && !ranIn(b, a, true)) : []);
/**
 * 下断点的位置：有地址的按地址（刷新后 V8 在新加载的同一个脚本里重新放上）；2026-12-15 eval 出来的脚本按 CDP 的哈希（同样的代码再 eval 一次也停得到），都没有的按脚本编号
 */
function pointWhere(sc: Script, d: DiscoveredScript): { url: string } | { hash: string } | Record<string, never> {
  if (/^https?:/.test(sc.url)) return { url: sc.url };
  const hash = sc.url ? undefined : cdpHashOf.get(d.scriptId);
  return hash ? { hash } : {};
}
function tracedPoint(sc: Script, d: DiscoveredScript, fn: TraceFn, label: string): { key: string; point: CallRecordPoint } | null {
  const start = cdpPosOf(sc, fn.bodyStart, d), end = cdpPosOf(sc, fn.end, d);
  if (!start || !end) return null;
  return { key: recKey(sc, d, fn.bodyStart), point: { label, kind: 'traced', what: 'fn', scriptId: d.scriptId, ...pointWhere(sc, d), start, end, ...(fn.callees.length ? { resolve: fn.callees } : {}) } };
}

function onCallRecordResponse(msg: any): void {
  if (msg?.type === 'call-record-add-response' || msg?.type === 'call-record-open-response') {
    const g = recAdds.get(Number(msg.id));
    recAdds.delete(Number(msg.id));
    g?.(msg.data ?? null);
    return;
  }
  const f = callRecReply;
  callRecReply = null;
  f?.(msg?.data ?? null);
}
type CallRecordEvent = { kind: 'call-record-rows'; rows: CallRecordRow[] } | { kind: 'call-record-stopped'; reason: string; total: number }
  | { kind: 'call-record-found'; point: number; found: CallRecordFound[]; tried: number } | { kind: 'call-record-muted'; point: number; why: 'hot' | 'nested' | 'dull' | 'deep' | 'heap' }
  | { kind: 'call-record-climbed'; from: number; points: CallRecordClimbed[] };
function onCallRecordEvent(ev: CallRecordEvent): void {
  if (ev.kind === 'call-record-rows') {
    // 停在浏览器自带的函数上记到的（kind native / hook）另放：它们不是加密函数
    for (const row of ev.rows) {
      if (row.late) settleIn(row);
      (row.kind === 'prim' ? primCalls : row.kind === 'native' || row.kind === 'hook' ? nativeCalls : cryptoCalls).push(row);
    }
    if (primCalls.length > PRIM_CALLS_MAX) primCalls.splice(0, primCalls.length - PRIM_CALLS_MAX);
    for (const row of ev.rows) if (row.mem?.length) addWasmMem(row);
    // 2026-12-06 同花顺：停在浏览器自带的 setRequestHeader、document.cookie 的写入上，看到了是谁写的：没有起点的字段从它往里追
    for (const row of ev.rows) if (row.kind === 'native' && (row.what === 'set-header' || row.what === 'cookie')) void seedFromNative(row);
    if (cryptoCalls.length > CRYPTO_CALLS_MAX) cryptoCalls.splice(0, cryptoCalls.length - CRYPTO_CALLS_MAX);
    if (nativeCalls.length > NATIVE_CALLS_MAX) nativeCalls.splice(0, nativeCalls.length - NATIVE_CALLS_MAX);
    scheduleExpand();
  } else if (ev.kind === 'call-record-found') {
    void onCallFound(ev.point, ev.found, ev.tried);
    return;
  } else if (ev.kind === 'call-record-muted') {
    const m = recPoints[ev.point];
    if (m) m.muted = ev.why;
    return;
  } else if (ev.kind === 'call-record-climbed') {
    void onClimbed(ev.points);
    return;
  } else {
    callRec.active = false;
    callRec.stoppedAt = Date.now();
    callRec.note = '记录已停止（' + ev.reason + '）';
    for (const g of recAdds.values()) g(null);
    recAdds.clear();
    rtLog('info', '记录加密调用已停止（' + ev.reason + '），这一次共记录 ' + ev.total + ' 次调用');
    // 2026-12-15 点了「在这个页面上重新开始记录」：停下来了，接着开始（10 秒内没停下来的不算）
    const again = restartRecAt > 0 && Date.now() - restartRecAt < 10_000;
    restartRecAt = 0;
    if (again) void startCallRecording();
  }
  updateCallRecBar();
}
/**
 * 一个函数里调用的函数求出来了（后台在它第一次返回时求的）：对回各自的脚本，看是哪个函数、它又调用了谁。
 * 起点（写字段的函数）调用的直接加进来记录；再往里的先放着，等它的返回值在请求里出现了才接着加（expandOnPath）——不然一层层全加，记不过来
 */
async function onCallFound(index: number, found: CallRecordFound[], tried: number): Promise<void> {
  const meta = recPoints[index];
  if (!meta) return;
  meta.resolved = { found: found.length, tried };
  if (meta.depth < 0 || meta.depth >= TRACE_DEPTH_MAX || !found.length) return;
  // 2026-12-15：在页面 HTML 里的内联脚本、eval 出来的脚本里的，先加进「文件」列表
  await listFrameScripts(found, () => recPoints[index] === meta);
  if (recPoints[index] !== meta) return;
  const bySc = new Map<Script, { offset: number; expr: string }[]>();
  for (const fd of found) {
    const at = frameScriptOffset(fd);
    if (!at || at.sc.source.length > ONE_SCRIPT_MAX) { meta.unlisted++; continue; }
    const l = bySc.get(at.sc) ?? [];
    l.push({ offset: at.offset, expr: fd.expr });
    bySc.set(at.sc, l);
  }
  const pending: { key: string; point: CallRecordPoint }[] = [];
  for (const [sc, list] of bySc) {
    const d = runtimeOf(sc);
    if (!d) { meta.unlisted += list.length; continue; }
    const fns = await localTry<(TraceFn | null)[]>({ job: 'trace-fns', code: sc.source, at: list.map((x) => ({ offset: x.offset, mode: 'loc' as const })) }, 'rec', '记录加密调用：看 ' + shortUrl(sc.url) + ' 里的函数出错');
    if (recPoints[index] !== meta) return;
    list.forEach((x, k) => {
      const fn = fns?.[k] ?? null;
      if (!fn) { meta.unlisted++; return; }
      const tp = tracedPoint(sc, d, fn, '函数 ' + (fn.name || x.expr) + '（' + shortUrl(sc.url) + '）');
      if (!tp) return;
      const known = recKeyTo.get(tp.key);
      if (known !== undefined) { if (known !== index && !meta.kids.includes(known)) meta.kids.push(known); return; }
      if (!pending.some((p) => p.key === tp.key)) pending.push(tp);
    });
  }
  meta.pending = pending;
  if (meta.depth === 0) await armChildren(index);
  else scheduleExpand();
}
/**
 * 2026-12-14 《加密位置从值出发》：后台停在按写法挑出的函数里，往上找到了调用它的函数（已经在它们的返回处下了断点，下标是后台给的）。
 * 记成往里追的起点（第 0 层）：在代码里找到这个函数，把它调用的函数交给后台（call-record-resolve），它下一次停下时求出来，接着往里追（onCallFound）——
 * 调用完就返回、不在调用栈上的那一步（比如最后再做一次 Base64）也追得到
 */
async function onClimbed(points: CallRecordClimbed[]): Promise<void> {
  for (const c of points) {
    recPoints[c.index] = { label: c.label + (c.url ? '（' + shortUrl(c.url) + '）' : ''), kind: 'traced', ok: true, depth: 0, key: 'climb:' + c.index, armedAt: Date.now(), kids: [], unlisted: 0, ...(/^https?:/.test(c.url) ? { url: c.url } : {}) };
    callRec.climbed++;
  }
  updateCallRecBar();
  // 2026-12-15：调用者在页面 HTML 里的内联脚本、eval 出来的脚本里的，先加进「文件」列表（往里追要它的源码）
  await listFrameScripts(points.map((c) => ({ ...(c.fn ?? { scriptId: c.scriptId, lineNumber: c.lineNumber, columnNumber: c.columnNumber }), url: c.url })), () => true);
  for (const c of points) {
    const at = frameScriptOffset(c.fn ?? { scriptId: c.scriptId, lineNumber: c.lineNumber, columnNumber: c.columnNumber });
    if (!at || at.sc.source.length > ONE_SCRIPT_MAX) continue;
    const fns = await localTry<(TraceFn | null)[]>({ job: 'trace-fns', code: at.sc.source, at: [{ offset: at.offset, mode: c.fn ? 'loc' as const : 'write' as const }] }, 'rec', '记录加密调用：看 ' + shortUrl(at.sc.url) + ' 里的函数出错');
    const fn = fns?.[0];
    const meta = recPoints[c.index];
    if (!fn || !meta || meta.key !== 'climb:' + c.index) continue;
    meta.label = '调用它的函数 ' + (fn.name || '(匿名函数)') + '（' + shortUrl(at.sc.url) + '）';
    // 按函数体的位置记：往里追时加同一个函数，不再重复加
    const d = runtimeOf(at.sc);
    if (d) { const k = recKey(at.sc, d, fn.bodyStart); if (!recKeyTo.has(k)) { recKeyTo.set(k, c.index); meta.key = k; } }
    if (fn.callees.length && callRec.active && rtPort) { try { rtPort.postMessage({ type: 'call-record-resolve', tabId: inspectedTabId, point: c.index, resolve: fn.callees }); } catch { /* 后台断开时记录已经没了 */ } }
  }
}
/** 把一个函数调用的函数加进来记录 */
async function armChildren(index: number): Promise<void> {
  const meta = recPoints[index];
  const list = (meta?.pending ?? []).filter((k) => !recKeyTo.has(k.key));
  if (!meta || !meta.pending) return;
  // 别处已经加了的：直接算它调用的
  for (const k of meta.pending) { const known = recKeyTo.get(k.key); if (known !== undefined && known >= 0 && known !== index && !meta.kids.includes(known)) meta.kids.push(known); }
  meta.pending = undefined;
  const send = list.slice(0, Math.max(0, TRACE_POINTS_MAX - callRec.traced));
  if (!send.length || !callRec.active || !rtPort) return;
  for (const k of send) recKeyTo.set(k.key, -1);
  callRec.traced += send.length;
  const id = ++recAddSeq;
  const data = await new Promise<any>((resolve) => {
    recAdds.set(id, resolve);
    window.setTimeout(() => { if (recAdds.delete(id)) resolve(null); }, 30_000);
    try { rtPort!.postMessage({ type: 'call-record-add', tabId: inspectedTabId, id, points: send.map((k) => k.point) }); } catch { recAdds.delete(id); resolve(null); }
  });
  const base = Number(data?.base ?? -1);
  if (recPoints[index] !== meta) return;
  if (!data?.success || base < 0) {
    for (const k of send) if (recKeyTo.get(k.key) === -1) recKeyTo.delete(k.key);
    callRec.traced -= send.length;
    return;
  }
  send.forEach((k, j) => {
    const ok = !!data.points?.[j]?.ok;
    recPoints[base + j] = { label: k.point.label, kind: 'traced', ok, depth: meta.depth + 1, key: k.key, armedAt: Date.now(), kids: [], unlisted: 0, ...(k.point.url ? { url: k.point.url } : {}) };
    recKeyTo.set(k.key, base + j);
    meta.kids.push(base + j);
  });
  updateCallRecBar();
}
/**
 * 2026-12-06 同花顺：记录着的时候加几个往里追的起点（停在浏览器自带的函数上，看到了是哪个函数写的这个字段）。
 * 和开始时给的起点一样是第 0 层：它调用的函数第一次求出来就加进来
 */
async function armSeeds(list: { key: string; point: CallRecordPoint }[], field: string): Promise<void> {
  const send = list.filter((k) => !recKeyTo.has(k.key)).slice(0, Math.max(0, TRACE_POINTS_MAX - callRec.traced));
  if (!send.length || !callRec.active || !rtPort) return;
  for (const k of send) recKeyTo.set(k.key, -1);
  const id = ++recAddSeq;
  const data = await new Promise<any>((resolve) => {
    recAdds.set(id, resolve);
    window.setTimeout(() => { if (recAdds.delete(id)) resolve(null); }, 30_000);
    try { rtPort!.postMessage({ type: 'call-record-add', tabId: inspectedTabId, id, points: send.map((k) => k.point) }); } catch { recAdds.delete(id); resolve(null); }
  });
  const base = Number(data?.base ?? -1);
  if (!data?.success || base < 0) {
    for (const k of send) if (recKeyTo.get(k.key) === -1) recKeyTo.delete(k.key);
    return;
  }
  let ok = 0;
  send.forEach((k, j) => {
    const armed = !!data.points?.[j]?.ok;
    if (armed) ok++;
    recPoints[base + j] = { label: k.point.label, kind: 'traced', ok: armed, depth: 0, key: k.key, armedAt: Date.now(), kids: [], unlisted: 0, ...(k.point.url ? { url: k.point.url } : {}) };
    recKeyTo.set(k.key, base + j);
  });
  callRec.seeds += ok;
  if (ok && !callRec.seedField) callRec.seedField = field;
  updateCallRecBar();
  if (ok) rtLog('info', '记录加密调用：停在浏览器自带的函数上看到了写「' + field + '」的函数，从它往里追（' + send.map((k) => k.point.label).join('、') + '）');
}
/** 停在浏览器自带的函数上、已经看过要不要从它往里追的那一处（脚本、行、列） */
const nativeSeedAsked = new Set<string>();
/**
 * 2026-12-06 同花顺：停在浏览器自带的 setRequestHeader、document.cookie 的写入上（名字是盯着的那个），调用它的函数就是写这个字段的。
 * 这个字段没有可以开始追的写入位置时（名字是运行时算出来的），从这个函数往里追。写 Cookie 的常常是通用的 setCookie(名字, 值)：
 * 往上一帧（算出值、调用 setCookie 的函数）也加上
 */
async function seedFromNative(row: CallRecordRow): Promise<void> {
  if (!callRec.active) return;
  const named = row.args.find((a) => a.arg === 0 && a.s !== undefined)?.s;
  const field = row.what === 'cookie' ? (named && named.includes('=') ? named.slice(0, named.indexOf('=')).trim() : row.names?.length === 1 ? row.names[0] : '')
    : named ?? (row.names?.length === 1 ? row.names[0] : '');
  if (!field) return;
  const sf = traceSeedsFor;
  if (sf && sf.field.toLowerCase() === field.toLowerCase() && sf.seeds.length) return;
  await listFrameScripts(row.what === 'cookie' ? row.frames.slice(0, 2) : row.frames.slice(0, 1), () => callRec.active);
  for (const fr of row.what === 'cookie' ? row.frames.slice(0, 2) : row.frames.slice(0, 1)) {
    const at = frameScriptOffset(fr);
    if (!at || at.sc.source.length > ONE_SCRIPT_MAX) continue;
    const ask = fr.scriptId + ':' + fr.lineNumber + ':' + fr.columnNumber;
    if (nativeSeedAsked.has(ask)) continue;
    nativeSeedAsked.add(ask);
    const d = runtimeOf(at.sc);
    if (!d) continue;
    const fns = await localTry<(TraceFn | null)[]>({ job: 'trace-fns', code: at.sc.source, at: [{ offset: at.offset, mode: 'write' }] }, 'rec', '记录加密调用：分析 ' + shortUrl(at.sc.url) + ' 出错');
    const fn = fns?.[0];
    if (!fn || !callRec.active) continue;
    const tp = tracedPoint(at.sc, d, fn, '写「' + field + '」的函数 ' + (fn.name || '(匿名函数)') + '（' + shortUrl(at.sc.url) + '）');
    if (tp) await armSeeds([tp], field);
  }
}

/**
 * 2026-12-06 用户（同花顺 q.10jqka.com.cn 的 hexin-v）：「这个插件分析不出来，改进」。
 * chameleon 把 XMLHttpRequest.open 换成了自己的函数，hexin-v 是在换上去的函数里设的：this.setRequestHeader(Pn, c)，名字 Pn 运行时才解出来。
 * open 在 send 之前就返回了，发请求那一刻的调用栈上没有它：原来点 hexin-v 写「写入位置：没找到」，记录时也从 jQuery 的 send、ajax 开始追（追不到）。
 * 现在：问后台现在 XMLHttpRequest 的方法、fetch 是不是页面换上去的函数（定义位置）；在换上去的函数里找名字是运行时算出来的请求头写入；
 * 按定义位置找到页面里活着的这个函数，在它的闭包里只读地求名字和值（manualPanel.closureEval，不用暂停）：名字就是这个字段的，就是它的写入位置。
 * 值是一个变量的，按作用域列出它在哪几处得到值（c = W()、c = qn.update()），被调用的函数也在闭包里求出定义位置：记录时直接从它们记起
 */
const hooksAsks = new Map<number, (data: any) => void>();
let hooksSeq = 0;
/** 现在 XMLHttpRequest 的方法、fetch 里是页面换上去的函数的那几个（定义位置）。后台没答复：null */
function pageHooks(): Promise<CallRecordHooked[] | null> {
  if (!rtPort || rtStatus !== 'connected') return Promise.resolve(null);
  const id = ++hooksSeq;
  return new Promise((resolve) => {
    hooksAsks.set(id, (data) => resolve(data?.success && Array.isArray(data.hooks) ? data.hooks : null));
    window.setTimeout(() => { if (hooksAsks.delete(id)) resolve(null); }, 8000);
    try { rtPort!.postMessage({ type: 'call-record-hooks', tabId: inspectedTabId, id }); } catch { hooksAsks.delete(id); resolve(null); }
  });
}
const HOOK_TEXT: Record<string, string> = { 'XMLHttpRequest.prototype.open': 'XMLHttpRequest.open', 'XMLHttpRequest.prototype.send': 'XMLHttpRequest.send', 'XMLHttpRequest.prototype.setRequestHeader': 'XMLHttpRequest.setRequestHeader', fetch: 'fetch' };
/** 换上去的函数里的一处请求头写入，和在它的闭包里读到的名字、值；assigns：值那个变量在哪几处得到值（fn：被调用的函数的定义位置）；pre：它调用的函数 */
interface HookWrite {
  sc: Script; hook: CallRecordHooked; hookFn: TraceFn; w: ComputedHeaderWrite; nameText: string; valueText: string;
  name?: string; value?: string; assigns: (ValueAssign & { fn?: CallRecordFound })[]; pre: CallRecordFound[];
  /** 值从哪几个函数一层层返回出来（c = W() → W 返回 r = qn.update() → qn.update 返回 R() → …） */
  chain: FlowStep[];
}
const computedWritesBy = new Map<string, ComputedHeaderWrite[]>();
const JS_WORDS = new Set(['this', 'true', 'false', 'null', 'undefined', 'typeof', 'new', 'void', 'in', 'instanceof', 'delete', 'function', 'return', 'var', 'let', 'const', 'NaN', 'Infinity', 'arguments']);
/** a.b.c、a[0] 最前面那个名字 */
const rootOf = (e: string): string => /^[A-Za-z_$][\w$]*/.exec(e)?.[0] ?? '';
/** 表达式里读的名字（成员的属性名、字符串里的不算）：在闭包里求值时按名字传进去 */
function namesIn(expr: string): string[] {
  const bare = expr.replace(/(["'`])(?:\\.|(?!\1)[^\\])*\1/g, '""');
  return [...new Set((bare.match(/(?<![\w$.])[A-Za-z_$][\w$]*/g) ?? []).filter((x) => !JS_WORDS.has(x)))];
}
/**
 * 2026-12-06 同花顺：值往里一层层是从哪个函数返回出来的。每一层：按源码看它返回什么（value-flow），在它的闭包里只读地求出被调用的函数的定义位置，
 * 再看下一层（W 返回 r，r = qn.update() → qn.update 返回 R() → R 返回 Qn.encode(t) → …）。还在闭包里读它把这个值交出去时一起给的名字
 * （W 里 Wn.setCookie(On, r, …) 的 On 读出来是 "v"：写 Cookie v 的就是这一处）。callees：它调用的函数，记录时直接加进来
 */
interface FlowStep {
  sc: Script; at: number; label: string; key?: string;
  returns: ValueReturn[]; passes: (ValuePass & { read: (string | undefined)[] })[]; callees: CallRecordFound[];
  /** 返回值来自一个求出了定义位置的函数（还有下一层）；最后一层没有 */
  leads?: true;
}
/** 一路返回出来的函数按起点记住（同一个页面里函数不变；脚本重新加载后 scriptId 不同，自然是新的） */
const chainKept = new Map<string, FlowStep[]>();
async function valueChain(start: CallRecordFound[], alive: () => boolean): Promise<FlowStep[] | null> {
  const steps: FlowStep[] = [];
  if (!manualPanel) return steps;
  const mp = manualPanel;
  const ck = start.map((x) => x.scriptId + ':' + x.lineNumber + ':' + x.columnNumber).join('|');
  const kept = chainKept.get(ck);
  if (kept) return kept;
  const seen = new Set<string>();
  let level = start;
  for (let depth = 0; depth < 6 && level.length && steps.length < 8; depth++) {
    const next: CallRecordFound[] = [];
    for (const fd of level) {
      const k = fd.scriptId + ':' + fd.lineNumber + ':' + fd.columnNumber;
      if (seen.has(k) || steps.length >= 8) continue;
      seen.add(k);
      const at = frameScriptOffset(fd);
      if (!at || at.sc.source.length > ONE_SCRIPT_MAX) continue;
      const sc = at.sc;
      const what = '字段溯源：分析 ' + scriptLabel(sc) + ' 出错';
      const tf = ((await localTry<(TraceFn | null)[]>({ job: 'trace-fns', code: sc.source, at: [{ offset: at.offset, mode: 'loc' }] }, 'field', what)) ?? [null])[0];
      if (!alive()) return null;
      const vf = tf ? await localTry<ValueFlow | null>({ job: 'value-flow', code: sc.source, offset: at.offset }, 'field', what) : null;
      if (!alive()) return null;
      const fa = tf ? ((await localTry<(FnAt | null)[]>({ job: 'fn-ranges', code: sc.source, ranges: [{ start: tf.start, end: tf.end }] }, 'field', what)) ?? [null])[0] : null;
      if (!alive()) return null;
      if (!tf || !vf || !fa) continue;
      const own = new Set((await localTry<string[] | null>({ job: 'own-names', code: sc.source, offset: at.offset, mode: 'loc' }, 'field', what)) ?? []);
      if (!alive()) return null;
      // 它调用的函数、返回值来自的函数、交出去的调用里一起给的其它实参：一次在它的闭包里求完（它自己的变量求不到，不读同名的全局）
      const names = [...new Set([...vf.returns.map((x) => x.callee).filter((c): c is string => !!c), ...tf.callees])].filter((c) => !/^this\b/.test(c) && !own.has(rootOf(c))).slice(0, 16);
      const evals: { id: string; target: string; expression: string; names: string[]; want?: 'function' }[] = names.map((c, i) => ({ id: 'fn' + i, target: 'f', expression: c, names: namesIn(c), want: 'function' as const }));
      const passes = vf.passes.slice(0, 4).map((x) => ({ ...x, read: x.args.map((): string | undefined => undefined) }));
      passes.forEach((x, pi) => x.args.forEach((a, ai) => {
        if (ai === x.valueArg || ai > 3) return;
        const e = sc.source.slice(a.start, a.end);
        if (e.length > 80 || /^["'`\d]/.test(e) || /\bthis\b/.test(e) || namesIn(e).some((n) => own.has(n))) return;
        evals.push({ id: 'p' + pi + '_' + ai, target: 'f', expression: e, names: namesIn(e) });
      }));
      const r = evals.length ? await mp.closureEval({ url: sc.url, source: sc.source, scriptId: liveScriptId(sc) }, [{ key: 'f', start: fa.start, end: fa.end, arity: fa.arity, names: fa.names, deep: true }], evals) : null;
      if (!alive()) return null;
      const got = (id: string) => (r?.success ? r.results.find((y) => y.id === id) : undefined);
      const callees: CallRecordFound[] = [];
      names.forEach((c, i) => {
        const loc = got('fn' + i)?.functionLocation;
        if (!loc) return;
        const found: CallRecordFound = { expr: c, scriptId: loc.scriptId, lineNumber: loc.lineNumber, columnNumber: loc.columnNumber };
        callees.push(found);
        if (vf.returns.some((x) => x.callee === c)) next.push(found);
      });
      passes.forEach((x, pi) => x.args.forEach((_, ai) => { const v = got('p' + pi + '_' + ai); if (v?.ok && typeof v.value === 'string') x.read[ai] = v.value; }));
      const d = runtimeOf(sc);
      const leads = vf.returns.some((x) => x.callee && callees.some((c) => c.expr === x.callee));
      steps.push({ sc, at: at.offset, label: fd.expr, ...(d ? { key: recKey(sc, d, tf.bodyStart) } : {}), returns: vf.returns, passes, callees, ...(leads ? { leads: true as const } : {}) });
    }
    level = next;
  }
  if (chainKept.size >= 16) chainKept.delete(chainKept.keys().next().value as string);
  chainKept.set(ck, steps);
  return steps;
}
/** 页面换上去的 XMLHttpRequest 方法、fetch 里名字是运行时算出来的请求头写入，名字、值在闭包里读出来。null：用户已经点了别的 */
async function hookHeaderWriters(alive: () => boolean, progress: (text: string) => void): Promise<HookWrite[] | null> {
  if (!manualPanel) return [];
  const hooks = await pageHooks();
  if (!alive()) return null;
  if (!hooks?.length) return [];
  const bySc = new Map<Script, { hook: CallRecordHooked; offset: number }[]>();
  for (const h of hooks) {
    const at = frameScriptOffset(h);
    if (!at || at.sc.source.length > ONE_SCRIPT_MAX) continue;
    const l = bySc.get(at.sc) ?? [];
    l.push({ hook: h, offset: at.offset });
    bySc.set(at.sc, l);
  }
  const out: HookWrite[] = [];
  for (const [sc, list] of bySc) {
    progress('正在看页面换上去的 ' + list.map((x) => HOOK_TEXT[x.hook.name] ?? x.hook.name).join('、') + '（' + scriptLabel(sc) + '）…');
    const ck = codeKey(sc, false, sc.source);
    let writes = computedWritesBy.get(ck);
    if (!writes) {
      writes = (await localTry<ComputedHeaderWrite[]>({ job: 'computed-writes', code: sc.source }, 'field', '字段溯源：分析 ' + scriptLabel(sc) + ' 出错')) ?? [];
      if (!alive()) return null;
      if (computedWritesBy.size >= 32) computedWritesBy.delete(computedWritesBy.keys().next().value as string);
      computedWritesBy.set(ck, writes);
    }
    if (!writes.length) continue;
    const fns = await localTry<(TraceFn | null)[]>({ job: 'trace-fns', code: sc.source, at: list.map((x) => ({ offset: x.offset, mode: 'loc' as const })) }, 'field', '字段溯源：分析 ' + scriptLabel(sc) + ' 出错');
    if (!alive()) return null;
    list.forEach((x, k) => {
      const fn = fns?.[k];
      if (!fn) return;
      for (const w of writes!) {
        if (w.start < fn.start || w.end > fn.end || !w.name || !w.value || out.some((o) => o.sc === sc && o.w.start === w.start)) continue;
        out.push({ sc, hook: x.hook, hookFn: fn, w, nameText: sc.source.slice(w.name.start, w.name.end), valueText: sc.source.slice(w.value.start, w.value.end), assigns: [], pre: [], chain: [] });
      }
    });
  }
  for (const x of out.slice(0, 4)) {
    const sc = x.sc;
    const what = '字段溯源：分析 ' + scriptLabel(sc) + ' 出错';
    // 写入所在的那一层函数（换上去的函数本身，或它里面的回调）：在它的闭包里求名字、值，和给值的那几处调用的函数
    const wfn = ((await localTry<(TraceFn | null)[]>({ job: 'trace-fns', code: sc.source, at: [{ offset: x.w.start, end: x.w.end, mode: 'write' }] }, 'field', what)) ?? [null])[0];
    if (!alive()) return null;
    if (!wfn) continue;
    if (/^[A-Za-z_$][\w$]*$/.test(x.valueText)) x.assigns = (await localTry<ValueAssign[] | null>({ job: 'value-assigns', code: sc.source, offset: x.w.value!.start }, 'field', what)) ?? [];
    if (!alive()) return null;
    const fa = ((await localTry<(FnAt | null)[]>({ job: 'fn-ranges', code: sc.source, ranges: [{ start: wfn.start, end: wfn.end }] }, 'field', what)) ?? [null])[0];
    if (!alive()) return null;
    if (!fa) continue;
    // 写入所在的函数自己的变量不在闭包里求：求到的是外面同名的那个（压缩过的代码里一个字母的名字到处重用）
    const own = new Set((await localTry<string[] | null>({ job: 'own-names', code: sc.source, offset: x.w.start, mode: 'in' }, 'field', what)) ?? []);
    if (!alive()) return null;
    const ownIn = (e: string): boolean => namesIn(e).some((n) => own.has(n));
    // 名字、值、给值的那几处调用的函数、它调用的别的函数（记录时加进来）：一次求完。闭包里没有的名字不求（不读同名的全局）
    const callees = [...new Set([...x.assigns.map((a) => a.callee).filter((c): c is string => !!c), ...wfn.callees])].filter((c) => !/^this\b/.test(c) && !own.has(rootOf(c))).slice(0, 12);
    const evals: { id: string; target: string; expression: string; names: string[]; want?: 'function' }[] = [];
    if (!/\bthis\b/.test(x.nameText) && !ownIn(x.nameText)) evals.push({ id: 'name', target: 'w', expression: x.nameText, names: namesIn(x.nameText) });
    if (!/\bthis\b/.test(x.valueText) && !ownIn(x.valueText)) evals.push({ id: 'value', target: 'w', expression: x.valueText, names: namesIn(x.valueText) });
    callees.forEach((c, i) => evals.push({ id: 'fn' + i, target: 'w', expression: c, names: namesIn(c), want: 'function' }));
    const r = await manualPanel.closureEval({ url: sc.url, source: sc.source, scriptId: liveScriptId(sc) }, [{ key: 'w', start: fa.start, end: fa.end, arity: fa.arity, names: fa.names, deep: true }], evals);
    if (!alive()) return null;
    if (!r?.success) continue;
    const got = (id: string) => r.results.find((y) => y.id === id);
    const nm = got('name'), vl = got('value');
    if (nm?.ok && typeof nm.value === 'string') x.name = nm.value;
    if (vl?.ok && typeof vl.value === 'string') x.value = vl.value;
    callees.forEach((c, i) => {
      const loc = got('fn' + i)?.functionLocation;
      if (!loc) return;
      const found: CallRecordFound = { expr: c, scriptId: loc.scriptId, lineNumber: loc.lineNumber, columnNumber: loc.columnNumber };
      x.pre.push(found);
      for (const a of x.assigns) if (a.callee === c) a.fn = found;
    });
    // 值是从哪几个函数一层层返回出来的（不用暂停）；第三处以后的写入不看
    const starts = x.assigns.map((a) => a.fn).filter((v): v is CallRecordFound => !!v);
    if (starts.length && out.indexOf(x) < 2) {
      const ch = await valueChain(starts, alive);
      if (!alive()) return null;
      x.chain = ch ?? [];
    }
  }
  return out;
}
/** 这一层函数返回的东西、它把这个值交给了谁（读出来的名字）写成一句 */
function flowText(st: FlowStep): string {
  const ret = st.returns.map((x) => (x.via ? x.text + '（' + x.via + '）' : x.text + (x.args?.length ? '（' + x.args.join('，') + '）' : ''))).join(' 或 ');
  const pass = st.passes.filter((x) => x.read.some((v) => v !== undefined)).map((x) => x.text + '（'
    + x.args.map((a, i) => (x.read[i] !== undefined ? st.sc.source.slice(a.start, a.end) + ' 读出来是 ' + quoteShort(x.read[i]!) : '')).filter(Boolean).join('，') + '）');
  return '返回 ' + (ret || '的东西源码里看不出来') + (pass.length ? '；还把这个值交给了 ' + pass.join('、') : '');
}
function hookPosOf(sc: Script, off: number): string {
  const st = lineStartsOfScript(sc);
  let ln = 0;
  while (ln + 1 < st.length && st[ln + 1] <= off) ln++;
  return '第 ' + (ln + 1) + ' 行第 ' + (off - st[ln] + 1) + ' 列';
}
function hookJump(sc: Script, off: number): void {
  const d = runtimeOf(sc);
  const pos = d ? cdpPosOf(sc, off, d) : null;
  if (!d || !pos) { setStatus('这一处对不回页面里的脚本'); return; }
  void jumpToFunction({ scriptId: d.scriptId, lineNumber: pos.lineNumber, columnNumber: pos.columnNumber }, true).then((why) => { if (why) setStatus('定位：' + why); });
}
/** 一次调用写在方法名上（和 V8 停下的位置一样：a.setRequestHeader(…) 的 setRequestHeader） */
function callNameAt(src: string, start: number, end: number): number {
  const call = src.slice(start, Math.min(end, start + 200));
  const paren = call.indexOf('(');
  const dot = paren > 0 ? call.lastIndexOf('.', paren) : -1;
  return dot >= 0 ? start + dot + 1 : start;
}
/** 值一路返回出来的那几个函数写成几行（点一行定位到那个函数） */
function chainLines(x: HookWrite): HTMLElement[] {
  if (!x.chain.length) return [];
  const out: HTMLElement[] = [provLine('info', '这个值是从这几个函数一层层返回出来的（按源码和闭包里的值，没有暂停页面；点一行定位）：')];
  for (const st of x.chain) {
    out.push(provLink('info', st.label + '（' + scriptLabel(st.sc) + ' ' + hookPosOf(st.sc, st.at) + ' 开始）' + flowText(st), '在代码里定位 ' + st.label + ' 这个函数', () => hookJump(st.sc, st.at)));
  }
  return out;
}
/** 给记录加密调用的起点：写入所在的位置，和换上去的函数调用的、值一路返回出来的那几个函数 */
function hookSeedOf(x: HookWrite): TraceSeed {
  const chain = x.chain.filter((st) => st.key && st.callees.length && st.leads).map((st) => ({ key: st.key!, callees: st.callees }));
  return { sc: x.sc, start: x.w.start, end: x.w.end, ...(x.pre.length ? { pre: x.pre } : {}), ...(chain.length ? { chain } : {}) };
}
/** 在换上去的函数里找到的写入位置写成几行；起点给记录加密调用。名字都读出来了、没有一个是这个字段的：null */
function hookWriteLines(f: WireField, list: HookWrite[]): { lines: HTMLElement[]; seeds: TraceSeed[] } | null {
  const lc = f.field.toLowerCase();
  const hit = list.filter((x) => x.name !== undefined && x.name.toLowerCase() === lc);
  const use = hit.length ? hit : list.filter((x) => x.name === undefined);
  if (!use.length) return null;
  const posOf = hookPosOf;
  const jump = hookJump;
  const lines: HTMLElement[] = [];
  for (const x of use.slice(0, 3)) {
    const label = HOOK_TEXT[x.hook.name] ?? x.hook.name;
    const call = x.sc.source.slice(x.w.start, Math.min(x.w.end, x.w.start + 100));
    // 位置和 V8 停下的位置一样写：调用写在方法名上（a.setRequestHeader(…) 的 setRequestHeader），函数写它的定义位置（[[FunctionLocation]]）
    const writeAt = callNameAt(x.sc.source, x.w.start, x.w.end);
    const hookAt = frameScriptOffset(x.hook);
    const fnAt = hookAt && hookAt.sc === x.sc ? hookAt.offset : x.hookFn.start;
    lines.push(provHead(hit.length ? 'ok' : 'info', '写入位置', hit.length ? scriptLabel(x.sc) + ' ' + posOf(x.sc, writeAt) + ' · 页面换上去的 ' + label : '不确定'));
    const said = hit.length
      ? x.nameText + ' 读出来是 "' + x.name + '"' + (x.value === undefined ? '' : '，' + x.valueText + (x.value === f.value ? ' 读出来就是这次请求里的值' : ' 现在是 ' + quoteShort(x.value) + '（页面之后又发过请求，换成了新的值）'))
      : '名字是运行时算出来的，没读出来';
    lines.push(provLink(hit.length ? 'ok' : 'info', '页面把 ' + label + ' 换成了 ' + scriptLabel(x.sc) + ' 里的函数（' + posOf(x.sc, fnAt) + ' 开始）：它在 ' + call + ' 设请求头，' + said,
      '在代码里定位这一行', () => jump(x.sc, writeAt)));
    if (/\.open$/.test(label)) lines.push(provLine('info', label + ' 在 send 之前就返回了，所以发这次请求那一刻的调用栈上没有这个函数'));
    if (x.assigns.length) {
      lines.push(provLine('info', x.valueText + ' 在' + (x.assigns.length > 1 ? '这 ' + x.assigns.length + ' 处' : '这一处') + '得到值（点一行定位）：'));
      for (const a of x.assigns) {
        const at = a.fn ? frameScriptOffset(a.fn) : null;
        lines.push(provLink('info', a.text + (a.callee && at ? '：' + a.callee + ' 是 ' + scriptLabel(at.sc) + ' ' + posOf(at.sc, at.offset) + ' 开始的函数' : ''),
          at ? '在代码里定位 ' + a.callee + ' 这个函数' : '在代码里定位这一处', () => (at ? jump(at.sc, at.offset) : jump(x.sc, a.start))));
      }
    }
    lines.push(...chainLines(x));
  }
  return { lines, seeds: use.slice(0, 4).map(hookSeedOf) };
}
/**
 * 2026-12-06 同花顺：Cookie（v）的名字也是运行时算出来的，源码里按名字找不到。值一路返回出来的函数里有把这个值交出去、一起给的名字读出来就是这个 Cookie 的：
 * 那一处就是写它的调用（W 里 Wn.setCookie(On, r, …)，On 读出来是 "v"）。没有：null
 */
function hookCookieLines(f: WireField, list: HookWrite[]): { lines: HTMLElement[]; seeds: TraceSeed[] } | null {
  for (const x of list) {
    for (const st of x.chain) {
      for (const ps of st.passes) {
        const ni = ps.read.findIndex((v, i) => i !== ps.valueArg && v === f.field);
        if (ni < 0) continue;
        const label = HOOK_TEXT[x.hook.name] ?? x.hook.name;
        const at = callNameAt(st.sc.source, ps.start, ps.end);
        const nameText = st.sc.source.slice(ps.args[ni].start, ps.args[ni].end);
        const valText = st.sc.source.slice(ps.args[ps.valueArg].start, ps.args[ps.valueArg].end);
        const lines: HTMLElement[] = [provHead('ok', '写入位置', scriptLabel(st.sc) + ' ' + hookPosOf(st.sc, at) + ' · ' + st.label)];
        lines.push(provLink('ok', st.label + ' 在 ' + ps.text + ' 把它要返回的值 ' + valText + ' 和名字一起交出去：' + nameText + ' 读出来是 "' + f.field + '"',
          '在代码里定位这一行', () => hookJump(st.sc, at)));
        const from = x.assigns.filter((a) => a.callee).map((a) => a.text).join('、');
        lines.push(provLine('info', '页面把 ' + label + ' 换成了 ' + scriptLabel(x.sc) + ' 里的函数，每次发请求前在那里算这个值（' + (from || x.valueText) + '）'
          + (x.name ? '，同一个值也设成了请求头 ' + x.name : '') + '：这个 Cookie 是在发每个请求之前写的'));
        lines.push(...chainLines(x));
        return { lines, seeds: [hookSeedOf(x)] };
      }
    }
  }
  return null;
}
/** 最近的请求里的值（字段的值；看起来是算出来的字段名也算），用来看一个函数的返回值有没有出现在请求里 */
let recentValuesKept: { at: string; exact: Set<string>; lower: Set<string>; long: string[] } | null = null;
/** 一个请求里的值：每个请求只拆一次（页面加载时请求很多、正文可能很大，每来一个都把最近几十个重新拆一遍会把面板占住）；Cookie 后到的重拆 */
const requestValuesKept = new WeakMap<NetworkRequestInfo, { cookies: unknown; vals: string[] }>();
function requestValuesOf(r: NetworkRequestInfo): string[] {
  const kept = requestValuesKept.get(r);
  if (kept && kept.cookies === r.cookies) return kept.vals;
  const vals: string[] = [];
  for (const f of wireFieldsOf(r)) {
    if (vals.length >= 120) break;
    if (f.value.length >= 8 && f.value.length <= (f.where === 'raw-body' ? 262144 : 8192)) vals.push(f.value);
    if (/^[0-9a-f]{16,}$/i.test(f.field)) vals.push(f.field);
  }
  requestValuesKept.set(r, { cookies: r.cookies, vals });
  return vals;
}
let expandTimer = 0;
/** 攒 300 毫秒再看一次（记录、请求一批批地来） */
function scheduleExpand(): void {
  if (expandTimer || !callRec.active) return;
  expandTimer = window.setTimeout(() => { expandTimer = 0; expandOnPath(); }, 300);
}
function recentRequestValues(): { exact: Set<string>; lower: Set<string>; long: string[] } {
  const last = requests[requests.length - 1];
  const at = requests.length + ':' + (last?.requestId ?? '');
  if (recentValuesKept?.at === at) return recentValuesKept;
  const exact = new Set<string>();
  for (const r of requests.slice(-40)) for (const v of requestValuesOf(r)) exact.add(v);
  recentValuesKept = { at, exact, lower: new Set([...exact].map((v) => v.toLowerCase())), long: [...exact].filter((v) => v.length >= 16 && v.length <= 262144) };
  return recentValuesKept;
}
/** 记录到的一个返回值是不是请求里的值（相同、只差大小写、字节写成十六进制 / Base64 相同、一个是另一个的一段） */
function inRequests(ret: { s?: string; h?: string }, vals: { exact: Set<string>; lower: Set<string>; long: string[] }): boolean {
  // 整段二进制的请求体在请求里是每个字节一个字符的串（ccprec：加密函数返回 ArrayBuffer 直接当请求体发）；密文只是其中一段的也算
  if (typeof ret.h === 'string') {
    if (ret.h.length < 16) return false;
    if (bytesForms(ret.h).some((x) => vals.exact.has(x))) return true;
    const bin = bytesString(Uint8Array.from((ret.h.match(/../g) ?? []).map((x) => parseInt(x, 16))));
    return vals.exact.has(bin) || (bin.length >= 16 && vals.long.some((v) => v.length >= bin.length && v.includes(bin)));
  }
  const s = ret.s ?? '';
  if (s.length < 8) return false;
  if (vals.exact.has(s) || vals.lower.has(s.toLowerCase())) return true;
  // 2026-12-14 《加密位置从值出发》S1（七麦 analysis）：返回的是一串原始字节（每个字符一个字节），请求里是它的 Base64 / 十六进制
  if (s.length <= 65536 && !/[^\u0000-\u00ff]/.test(s) && bytesForms(Array.from(s, (ch) => ch.charCodeAt(0).toString(16).padStart(2, '0')).join('')).some((x) => vals.exact.has(x))) return true;
  return s.length >= 16 && s.length <= 200_000 && vals.long.some((v) => v.includes(s) || s.includes(v));
}
/**
 * 往里追到的函数里，返回值出现在请求里的：把它调用的函数也加进来记录。
 * 先看它是不是标准算法——拿它自己的参数在本地重算（摘要、HMAC）得出它的返回值，或拿参数当密钥按标准算法解得开它的返回值：
 * 是的话不往里追（里面是算法内部一轮一轮的函数，调用很多，追进去只会拖慢页面；算法已经定了）
 */
function expandOnPath(): void {
  if (!callRec.active) return;
  const waiting = recPoints.map((m, i) => ({ m, i })).filter((x) => x.m?.pending?.length && x.m.depth >= 1 && !x.m.checking && !x.m.standard);
  if (!waiting.length) return;
  const vals = recentRequestValues();
  // 2026-12-05 ccprec：密钥是另一个函数现算的（E 算出 16 个字节，传给 D 加密），它的返回值不在请求里，但它是「返回值进了请求的那次调用」的参数：
  // 这样的函数也在算这个值的路上，一样往里追。按值一层层往回找，最多 3 层
  const recent = cryptoCalls.slice(-400);
  const keyOf = (v: { s?: string; h?: string }): string => (v.h !== undefined ? 'h' + v.h.toLowerCase() : 's' + (v.s ?? ''));
  const fed = new Set<string>();
  const feeds = (c: CallRecordRow): void => { for (const a of c.args) if (a.frame === 0 && (a.s ?? a.h ?? '').length >= 16) fed.add(keyOf(a)); };
  const direct = new Set<CallRecordRow>(recent.filter((c) => c.ret && inRequests(c.ret, vals)));
  for (const c of direct) feeds(c);
  for (let round = 0; round < 3 && fed.size; round++) {
    const before = fed.size;
    for (const c of recent) if (c.ret && !direct.has(c) && fed.has(keyOf(c.ret))) { direct.add(c); feeds(c); }
    if (fed.size === before) break;
  }
  for (const { m, i } of waiting) {
    const row = cryptoCalls.filter((c) => c.point === i && c.ret).slice(-6).reverse().find((c) => direct.has(c) || inRequests(c.ret!, vals));
    if (!row) continue;
    m.checking = true;
    void (async () => {
      try {
        const own = row.args.filter((x) => x.frame === 0);
        const value = row.ret!.s ?? row.ret!.h ?? '';
        // 2026-12-14（match/1）：常量改过的摘要也算标准算法（认出的改过的常量交给重算）：是的话一样不往里追
        const got = own.length && value.length >= 8 ? await localTry<CallSearch>({ job: 'match-calls', value, calls: [{ id: row.seq, args: own }], findings: modifiedFindings(), maxMs: 1200, slice: false }, 'rec', '记录加密调用：核对 ' + m.label + ' 出错') : null;
        const hit = got?.matches.find((x) => x.how === 'recomputed');
        let std = hit?.kind ?? '', inside = [hit?.msg, hit?.key].some((k) => k !== undefined && !!own[k]?.local);
        if (!std && own.length && value.length >= 16) {
          const sources: SecretSource[] = own.filter((x) => (x.s ?? x.h ?? '').length <= 4096).map((x) => (x.s !== undefined ? { from: x.name, text: x.s, near: true } : { from: x.name, bytes: (x.h!.match(/../g) ?? []).map((y) => parseInt(y, 16)), near: true }));
          const cr = sources.length ? await localTry<CipherResult>({ job: 'cipher', value, sources, maxMs: 1200 }, 'rec', '记录加密调用：核对 ' + m.label + ' 出错') : null;
          if (cr?.hit) {
            const h = cr.hit, used = [h.key.source, h.iv?.source].filter((x): x is SecretSource => !!x).map((x) => x.from);
            std = cipherName(h);
            inside = own.some((x) => !!x.local && (used.includes(x.name) || (x.s !== undefined && x.s === h.text)));
          }
        }
        if (recPoints[i] !== m) return;
        if (std) { m.standard = std; m.inside = inside || undefined; m.pending = undefined; return; }
        await armChildren(i);
      } finally { m.checking = false; }
    })();
  }
}
/** 找出要记录的函数（认出的加密函数，加上最近看的那个字段的写入位置所在的函数），让后台在它们的入口和返回处开始记录 */
/** 记录时最多加几份不在脚本列表里、eval 出来的脚本（见 startCallRecording） */
const EVAL_PLAN_MAX = 3;
async function startCallRecording(): Promise<void> {
  if (callRec.starting || callRec.active) return;
  if (rtStatus !== 'connected' || !rtPort) { callRec.note = '要先点「连接」'; updateCallRecBar(); return; }
  callRec.starting = true;
  callRec.note = '';
  updateCallRecBar();
  try {
    interface Planned { point: CallRecordPoint; key: string; depth: number; pre?: CallRecordFound[]; chain?: ChainArm[]; score?: number; sc?: Script }
    const say = (text: string): void => { callRec.note = text; updateCallRecBar(); };
    // ① 往里追的起点：写这个字段的函数
    const sf = traceSeedsFor;
    const seedList: TraceSeed[] = [...(sf?.seeds ?? [])];
    let seedField = sf?.field ?? '';
    const kept = hookSeedsKept;
    if (sf && !seedList.length && kept && sf.value && kept.value === sf.value && kept.field !== sf.field) { seedList.push(...kept.seeds); seedField = kept.field; }
    if (sf && !seedList.length && sf.header) {
      for (const sc of sf.scan.filter((x) => x.source.length <= ONE_SCRIPT_MAX && /headers?\b|setRequestHeader/i.test(x.source)).slice(0, 6)) {
        say('正在 ' + shortUrl(sc.url) + ' 里找名字是运行时算出来的请求头写入…');
        const ws = await localTry<{ start: number; end: number }[]>({ job: 'computed-writes', code: sc.source }, 'rec', '记录加密调用：分析 ' + shortUrl(sc.url) + ' 出错');
        for (const w of ws ?? []) seedList.push({ sc, start: w.start, end: w.end });
      }
    }
    const seeds: Planned[] = [];
    const seedScs = new Set<Script>();
    const seedsBySc = new Map<Script, TraceSeed[]>();
    for (const s of seedList.slice(0, 24)) { const l = seedsBySc.get(s.sc) ?? []; l.push(s); seedsBySc.set(s.sc, l); }
    for (const [sc, list] of seedsBySc) {
      const d = runtimeOf(sc);
      if (!d || sc.source.length > ONE_SCRIPT_MAX) continue;
      say('正在看 ' + shortUrl(sc.url) + ' 里写「' + seedField + '」的函数…');
      const fns = await localTry<(TraceFn | null)[]>({ job: 'trace-fns', code: sc.source, at: list.map((s) => ({ offset: s.start, end: s.end, mode: 'write' as const })) }, 'rec', '记录加密调用：分析 ' + shortUrl(sc.url) + ' 出错');
      (fns ?? []).forEach((fn, k) => {
        if (!fn) return;
        const tp = tracedPoint(sc, d, fn, '写「' + seedField + '」的函数 ' + (fn.name || '(匿名函数)') + '（' + shortUrl(sc.url) + '）');
        const pre = list[k]?.pre, chain = list[k]?.chain;
        // 2026-12-10 第 4 步：写字段的函数执行期间也记它调用的浏览器自带函数（sort、join、btoa、Date……）
        if (tp && !seeds.some((x) => x.key === tp.key)) { seeds.push({ ...tp, point: { ...tp.point, prims: true }, depth: 0, ...(pre?.length ? { pre } : {}), ...(chain?.length ? { chain } : {}) }); seedScs.add(sc); }
      });
    }
    // ② 认出的加密函数
    const points: Planned[] = [];
    let withEntries = 0;
    const list = scripts.filter((sc) => !!runtimeOf(sc) && !!scanWants(sc));
    // 2026-12-18 用户（猿人学 match/1）：「记录加密调用必须能命中 eval 生成的自定义 MD5」。页面每次请求都重新 eval 一份（不在脚本列表里），
    // 只差几个字面量的按一份算，取最新的那份里的加密函数；后台停在 eval 那一处，跟进以后每次新 eval 出来的（call-recorder.ts 的 evalSites）
    for (const sc of unlistedScripts(true).filter((x) => !x.url && !!runtimeOf(x) && !!scanWants(x)?.entries).slice(0, EVAL_PLAN_MAX)) list.push(sc);
    const scans = new Map<Script, RecordScan>();
    const todo = list.filter((sc) => { const hit = scanBy.get(scanWants(sc)!.key); if (hit) scans.set(sc, hit); return !hit; }).sort((a, b) => b.source.length - a.source.length);
    if (todo.length) {
      // 还没分析过的：大的先开始，两个 Worker 同时做（内存放不下时 worker-budget.ts 让它们轮流）
      let next = 0, done = 0;
      const lane = async (owner: LocalOwner): Promise<void> => {
        while (next < todo.length) {
          const sc = todo[next++];
          say('正在找脚本里的加密函数（' + done + ' / ' + todo.length + '）：' + shortUrl(sc.url) + '…');
          const r = await scanForRecord(sc, owner);
          done++;
          if (r) scans.set(sc, r);
        }
      };
      await Promise.all([lane('rec'), lane('scan')]);
      if (!localLanes.scan.running && !localLanes.scan.queue.length) stopLocalWorker(localLanes.scan);
    }
    for (const sc of list) {
      const d = runtimeOf(sc), got = scans.get(sc);
      if (!d || !got) continue;
      const entries = got.entries;
      if (!entries.length) continue;
      withEntries++;
      // 名字像加密 / 签名的函数不一定是标准算法：它调用的函数也列出来，返回值对上了可以接着往里追
      const named = entries.filter((e) => e.kind === 'named');
      const inner = got.inner;
      for (const e of entries) {
        const start = cdpPosOf(sc, e.bodyStart, d), end = cdpPosOf(sc, e.end, d);
        if (!start || !end) continue;
        const fn = e.kind === 'named' ? inner[named.indexOf(e)] ?? null : null;
        const resolve = fn && fn.bodyStart === e.bodyStart && fn.callees.length ? { resolve: fn.callees } : {};
        points.push({ key: recKey(sc, d, e.bodyStart), depth: e.kind === 'named' ? 1 : -1, sc, point: { label: e.label + '（' + scriptLabel(sc) + '）', kind: e.kind, what: e.what, scriptId: d.scriptId, ...pointWhere(sc, d), start, end, ...resolve } });
      }
    }
    // ②b 2026-12-14 《加密位置从值出发》：按代码写法挑出的做计算的函数（不看名字）。停在它们里面时后台往上找调用者（call-recorder.ts 的 climb）
    const shapes: Planned[] = [];
    const knownKeys = new Set(points.map((x) => x.key));
    for (const sc of list) {
      const d = runtimeOf(sc);
      if (!d) continue;
      for (const c of scans.get(sc)?.shapes ?? []) {
        const k = recKey(sc, d, c.bodyStart);
        if (knownKeys.has(k)) continue;
        const start = cdpPosOf(sc, c.bodyStart, d), end = cdpPosOf(sc, c.end, d);
        if (!start || !end) continue;
        knownKeys.add(k);
        shapes.push({ key: k, depth: -1, score: c.score, sc, point: { label: c.label + '（' + scriptLabel(sc) + '）', kind: 'shape', what: 'fn', scriptId: d.scriptId, ...pointWhere(sc, d), start, end } });
      }
    }
    shapes.sort((a, b) => (b.score ?? 0) - (a.score ?? 0));
    // ③ 盯浏览器自带的函数：最近点的是请求参数、请求头、Cookie，源码里又没找到写它的位置（瑞数那种：页面换掉了 XMLHttpRequest 的方法，名字是运行时算的）
    const selReq = reqSelected ? requests.find((x) => x.requestId === reqSelected) : undefined;
    // 2026-12-07 gdtv.cn：选了请求、没点字段就开始记录时，原来认出了加密函数就不盯 setRequestHeader，签名头是谁写的一直是「没找到」。现在都盯
    const wf = watchFor ?? (selReq ? { field: '', watches: watchesFor(selReq) } : null);
    const watches: CallRecordWatch[] = wf && !(sf && sf.field === wf.field && sf.seeds.length) ? [...wf.watches] : [];
    // 有写字段的函数时 btoa 在它执行期间记（原语记录）；同一个函数上只能下一个断点，这里就不全局盯
    if (btoaWanted && !seeds.length && !watches.some((w) => w.what === 'btoa')) watches.push({ what: 'btoa' });
    // 2026-12-14 S5：浏览器自带的 crypto.subtle（加密、签名、摘要，和导入原始密钥）都盯：加密交给浏览器做的，脚本里挑不出加密函数
    // 2026-12-17 用户（剑鱼标讯）：解密也盯，收到的就是返回内容里那段密文的，调用它的那一行是解密位置
    for (const what of ['subtle-encrypt', 'subtle-decrypt', 'subtle-sign', 'subtle-digest', 'subtle-import'] as const) if (!watches.some((w) => w.what === what)) watches.push({ what });
    // 2026-12-06 spa14：页面里有 WASM 模块的，后台也在它们导出的函数上记录（脚本里没认出加密函数也开始）
    if (!points.length && !shapes.length && !seeds.length && !watches.length && !(wasmPanel?.count() ?? 0)) {
      callRec.note = !scripts.length ? '还没有脚本（先点「连接」，再打开页面）'
        : '在 ' + scripts.length + ' 个脚本里没认出加密函数（CryptoJS 的入口、名字像摘要 / 加密 / 签名的函数、含摘要常量的函数都没有）'
          + (sf ? '，「' + sf.field + '」也没找到可以开始追的写入位置' : '。先点一个加密字段：找到它的写入位置后再开始记录，会从写它的函数往里追');
      return;
    }
    // 写字段的函数在最前；CryptoJS 的入口、名字像的其次，算法内部的函数在后；太多时只留前面的
    const rank: Record<CallRecordPoint['kind'], number> = { traced: 0, helper: 1, named: 2, core: 3, shape: 4 };
    points.sort((a, b) => rank[a.point.kind] - rank[b.point.kind]);
    const seedKeys = new Set(seeds.map((x) => x.key));
    // 2026-12-14：按写法挑出的函数最多占 SHAPE_POINTS_MAX 个；认出的加密函数少时，空出来的位置给它们
    const entryList = points.filter((x) => !seedKeys.has(x.key));
    const shapeList = shapes.filter((x) => !seedKeys.has(x.key));
    // 2026-12-18 lark（见 SHAPE_PER_SCRIPT）：和这次请求有关的脚本：写字段的函数所在的、看字段时看过的调用栈上的、选中的请求调用栈上的
    const near = new Set<Script>([...seedScs, ...(sf?.scan ?? [])]);
    for (const fr of selReq?.frames ?? []) { const at = frameScriptOffset(fr); if (at) near.add(at.sc); }
    const nearShapes = shapeList.filter((x) => !!x.sc && near.has(x.sc));
    const perScript = new Map<Script | undefined, number>();
    const farShapes = seeds.length ? [] : shapeList.filter((x) => !(x.sc && near.has(x.sc)) && perScript.set(x.sc, (perScript.get(x.sc) ?? 0) + 1).get(x.sc)! <= SHAPE_PER_SCRIPT);
    const shapeOrder = [...nearShapes, ...farShapes];
    const room = Math.max(0, CALL_POINTS_MAX - seeds.length);
    let shapeTake = Math.min(shapeOrder.length, SHAPE_POINTS_MAX, room);
    const entryTake = Math.min(entryList.length, room - shapeTake);
    shapeTake = Math.max(shapeTake, Math.min(nearShapes.length, room - entryTake));
    const all = [...seeds, ...entryList.slice(0, entryTake), ...shapeOrder.slice(0, shapeTake)];
    const allCount = seeds.length + entryList.length + shapeList.length;
    const sent = all.slice(0, CALL_POINTS_MAX);
    // 2026-12-18 lark：和这次请求无关的脚本里的（见 CallRecordPoint.far）：用户正在按键、按鼠标时不停
    const plan: CallRecordPlan = { points: sent.map((x) => (near.size && x.sc && !near.has(x.sc) ? { ...x.point, far: true } : x.point)), maxRows: CRYPTO_CALLS_MAX, maxMs: 15 * 60_000, ...(watches.length ? { watches } : {}) };
    say(plan.points.length ? '正在 ' + plan.points.length + ' 个函数上下断点…' : watches.length ? '正在浏览器自带的 ' + watchText(watches) + ' 上下断点…' : '正在 WASM 导出函数上下断点…');
    const data = await new Promise<any>((resolve) => {
      callRecReply = resolve;
      window.setTimeout(() => { if (callRecReply === resolve) { callRecReply = null; resolve(null); } }, 30_000);
      try { rtPort!.postMessage({ type: 'call-record-start', tabId: inspectedTabId, plan }); } catch { callRecReply = null; resolve(null); }
    });
    const armed: { ok: boolean; error?: string }[] = Array.isArray(data?.points) ? data.points : [];
    const ok = armed.filter((x) => x.ok).length;
    const wArmed: { ok: boolean; native?: boolean; error?: string }[] = Array.isArray(data?.watches) ? data.watches : [];
    const wok = wArmed.filter((x) => x.ok).length;
    const wsArmed: { label: string; ok: boolean; error?: string }[] = Array.isArray(data?.wasm) ? data.wasm : [];
    const wsOk = wsArmed.filter((x) => x.ok);
    if (!data?.success || (ok === 0 && wok === 0 && wsOk.length === 0)) {
      callRec.note = '没能开始记录：' + (data?.error ?? armed.find((x) => x.error)?.error ?? wArmed.find((x) => x.error)?.error ?? wsArmed.find((x) => x.error)?.error ?? '后台没有答复');
      return;
    }
    // 新的一次记录，后台的编号（第几次调用、进出的先后、第几个函数）都从头来：上一次记录留下的调用整体挪到前面去，
    // 不然旧的调用会被当成是在新的调用执行期间发生的（过程里混进别的请求的调用），第几个函数也对到别的函数上
    const shift = cryptoCalls.reduce((m, c) => Math.max(m, c.seq, c.in ?? 0, c.out ?? 0), 0) + 1;
    moveBack(shift);
    recPoints.length = 0;
    recKeyTo.clear();
    nativeSeedAsked.clear();
    recentValuesKept = null;
    const now = Date.now();
    sent.forEach((x, i) => { recPoints.push({ label: x.point.label, kind: x.point.kind, ok: !!armed[i]?.ok, depth: x.depth, key: x.key, armedAt: now, kids: [], unlisted: 0, ...(x.point.url ? { url: x.point.url } : {}) }); recKeyTo.set(x.key, i); });
    const seedOk = sent.filter((x, i) => x.point.kind === 'traced' && armed[i]?.ok).length;
    const shapeOk = sent.filter((x, i) => x.point.kind === 'shape' && armed[i]?.ok).length;
    callRec.active = true;
    callRec.points = ok - seedOk - shapeOk;
    callRec.shapes = shapeOk;
    callRec.climbed = 0;
    callRec.seeds = seedOk;
    callRec.traced = 0;
    callRec.seedField = seedOk && sf ? seedField : '';
    callRec.scripts = withEntries;
    callRec.startedAt = now;
    callRec.stoppedAt = 0;
    callRec.note = '';
    // 后台按同样的次序一个个下（同一个函数只有一项）
    callRec.watching = watchText(watches.filter((_, i) => wArmed[i]?.ok));
    callRec.hooked = watches.filter((_, i) => wArmed[i]?.ok && wArmed[i]?.native === false).map((w) => WATCH_TEXT[w.what]).join('、');
    callRec.wasm = wsOk.length > 3 ? wsOk.length + ' 个 WASM 导出函数' : wsOk.map((x) => x.label).join('、');
    // 2026-12-06 同花顺：起点调用的函数已经在它的闭包里求出来了（找写入位置时）：现在就加进来，第一次请求就记得到它们的返回值
    // 值一路返回出来的那几个函数（W → qn.update → R → Qn.encode …）：它们的返回值就是请求里的值，不等返回值先出现在请求里，
    // 它们调用的函数也现在就加进来（按层次，上一层加上了才有下一层的点），第一次请求就记到最里面
    void (async () => {
      for (const [i, x] of sent.entries()) if (x.pre?.length && armed[i]?.ok) await onCallFound(i, x.pre, x.pre.length);
      for (const x of sent) {
        for (const st of x.chain ?? []) {
          if (!callRec.active) return;
          const idx = recKeyTo.get(st.key);
          if (idx === undefined || idx < 0 || !recPoints[idx]) continue;
          await onCallFound(idx, st.callees, st.callees.length);
          if (recPoints[idx]?.pending) await armChildren(idx);
        }
      }
    })();
    rtLog('info', '开始记录加密调用：' + (callRec.points ? '在 ' + withEntries + ' 个脚本的 ' + callRec.points + ' 个加密函数上' : '没认出加密函数') + (callRec.shapes ? '；在按代码写法挑出的 ' + callRec.shapes + ' 个函数上（停下时往上找调用它的函数）' : '') + (callRec.wasm ? '；在 ' + callRec.wasm + ' 上' : '')
      + (callRec.watching ? '；盯着浏览器自带的 ' + callRec.watching + (callRec.hooked ? '（' + callRec.hooked + ' 页面已经换成了自己的函数，盯的是换上去的那个；刷新页面后盯浏览器自带的）' : '') : '')
      + (seedOk ? '；从写「' + seedField + '」的 ' + seedOk + ' 个函数往里追' : '') + (ok < plan.points.length ? '（另外 ' + (plan.points.length - ok) + ' 个没设上断点）' : '')
      + (allCount > sent.length ? '（共 ' + allCount + ' 个，只记录前 ' + sent.length + ' 个）' : '') + '。让页面再发一次请求，再点新请求里的加密字段');
  } finally {
    callRec.starting = false;
    updateCallRecBar();
  }
}
function stopCallRecording(): void {
  try { rtPort?.postMessage({ type: 'call-record-stop', tabId: inspectedTabId }); } catch { /* 后台断开时记录已经没了 */ }
}
/** 2026-12-15「在这个页面上重新开始记录」：记录着的先停，后台答复停了（call-record-stopped）以后接着开始，按这个页面加载的脚本重新找函数 */
let restartRecAt = 0;
function restartCallRecording(): void {
  if (!callRec.active) { void startCallRecording(); return; }
  restartRecAt = Date.now();
  stopCallRecording();
}
/** 记录期间、这次加载之后发的请求：记录着的函数里，所在脚本这个页面没有加载的（rec-gone.ts）。之前发的（比如这次跳转的文档请求）是在旧页面里算的，不看 */
function recGone(r: { time: number }): RecGone {
  return r.time >= docStartedAt ? recGoneOf(recPoints, docUrls) : { n: 0, all: false, urls: [] };
}
/** 写出哪些脚本这个页面没有加载、所以看不出是谁算的；记录着时给重新开始记录的入口（停着时下面本来就有开始记录的入口） */
function goneLines(g: RecGone, verb: string): HTMLElement[] {
  const names = g.urls.slice(0, 3).map(shortUrl).join('、') + (g.urls.length > 3 ? ' 等 ' + g.urls.length + ' 个脚本' : '');
  const out: HTMLElement[] = [whyUnsure('这次请求是记录期间发的，但' + (g.all ? '记录着的 ' + g.n + ' 个函数都在 ' : '记录着的函数里有 ' + g.n + ' 个在 ') + names + ' 里，'
    + '这个页面（刷新或跳转后）没有加载' + (g.urls.length > 1 ? '这些脚本' : '它') + '：' + (g.all ? '它们这次不会被调用，看不出是谁' : '这些函数这次不会被调用，看不出是不是它们') + verb)];
  if (callRec.active) out.push(actionLink('点这里在这个页面上重新开始记录，再让页面发一次这个请求', '先停止记录，再在这个页面加载的脚本里重新找函数、下断点', restartCallRecording));
  return out;
}
/** 「加密字段」上面的一行：记录的状态和开关 */
function callRecBarEl(): HTMLElement {
  const bar = document.createElement('div');
  bar.className = 'req-rec-bar';
  callRecBar = bar;
  updateCallRecBar();
  return bar;
}
function updateCallRecBar(): void {
  const bar = callRecBar;
  if (!bar) { recBarText = callRec.active ? '正在记录加密调用，已记录 ' + cryptoCalls.length + ' 次' : callRec.starting ? (callRec.note || '正在找脚本里的加密函数…') : callRec.note; publishRecState(); return; }
  const text = document.createElement('span');
  text.className = 'req-rec-text';
  const btn = document.createElement('button');
  btn.className = 'req-rec-btn';
  btn.title = '在脚本里认出的摘要、HMAC、加密、签名函数，和最近看的那个字段的写入位置所在的函数（认不出加密函数时从它往里追）的入口和返回处下断点，页面调用它们时只读地读参数和返回值、立刻继续（不改页面里的任何东西）。'
    + '记录到的调用用来核对请求里的加密字段：返回值就是字段的值——加密位置确定；拿参数在本地重算出同样的值——算法、密钥也确定。'
    + '选了请求（或点过请求参数、请求头、Cookie 字段）时，还会停在浏览器自带的 XMLHttpRequest.open、fetch、setRequestHeader、document.cookie 的写入上，看是哪段代码调用的（页面换掉了这些方法时也看得出来）。'
    + '记录期间这些函数每调用一次页面会停一下再继续；浏览器不用缓存（让页面再发的请求都真的发到服务器）；你自己单步调试时先停止记录';
  const n = cryptoCalls.length;
  if (callRec.starting) {
    text.textContent = callRec.note || '正在找脚本里的加密函数…';
    bar.replaceChildren(text, ...(rtIsPaused && rtPauseInfo ? [pauseNotice(rtPauseInfo)] : []));
    recBarText = text.textContent;
    publishRecState();
    return;
  }
  if (callRec.active) {
    const tracedOk = recPoints.filter((m) => m.kind === 'traced' && m.depth >= 1 && m.ok).length;
    text.textContent = '正在记录加密调用（' + [callRec.points ? callRec.scripts + ' 个脚本里的 ' + callRec.points + ' 个加密函数' : '', callRec.shapes ? '按代码写法挑出的 ' + callRec.shapes + ' 个函数' + (callRec.climbed ? '，往上找到 ' + callRec.climbed + ' 个调用它们的函数' : '') : '', callRec.wasm, callRec.seeds ? '从写「' + callRec.seedField + '」的 ' + callRec.seeds + ' 个函数往里追' + (tracedOk ? '，已追到 ' + tracedOk + ' 个函数' : '') : ''].filter(Boolean).join('；')
      + (callRec.watching ? (callRec.points || callRec.seeds || callRec.shapes ? '；' : '') + '盯着浏览器自带的 ' + callRec.watching : '')
      + '），已记录 ' + n + ' 次' + (nativeCalls.length ? '，停在浏览器自带的函数上 ' + nativeCalls.length + ' 次' : '') + '。'
      + (callRec.hooked ? '页面已经把 ' + callRec.hooked + ' 换成了自己的函数：要看是哪段代码调用浏览器自带的那个，记录着的时候刷新页面。' : '')
      + '让页面再发一次请求（重新搜索、翻页或刷新页面），再点新请求里的加密字段；返回内容是加密的，点新的那条请求看「返回内容」。'
      // 2026-12-07 93：记录着的时候刷新页面，DevTools 会自己切到「源代码」面板
      + '刷新页面后 DevTools 可能自己切到「源代码」面板：切回 OB-Recover 再点；「源代码」右边栏的「OB-Recover 记录」标签页里也能继续执行、停止记录';
    btn.textContent = '停止记录';
    btn.addEventListener('click', stopCallRecording);
    // 页面停着：记录器自己的断点读完会立刻继续，交到面板的暂停都不是它的。写清是谁停的，给「继续执行」
    recBarText = '正在记录加密调用，已记录 ' + n + ' 次' + (nativeCalls.length ? '，停在浏览器自带的函数上 ' + nativeCalls.length + ' 次' : '');
    publishRecState();
    if (rtIsPaused && rtPauseInfo) { bar.replaceChildren(text, btn, pauseNotice(rtPauseInfo)); return; }
  } else {
    text.textContent = (n ? '已记录 ' + n + ' 次加密调用。' : '') + (nativeCalls.length ? '停在浏览器自带的函数上 ' + nativeCalls.length + ' 次。' : '') + (callRec.note ? callRec.note : n ? '' : '加密方式、加密位置核对不出来时：点右边开始记录，再让页面发一次请求');
    btn.textContent = n ? '再记录' : '记录加密调用';
    btn.addEventListener('click', () => { void startCallRecording(); });
    recBarText = text.textContent;
    publishRecState();
  }
  bar.replaceChildren(text, btn);
}

/**
 * 2026-12-07 用户（gdtv.cn）：「用户反馈记录后刷新会一直停住」「页面停留在非记录器断点时，是否显示暂停原因和“继续执行”按钮」。
 * 记录器自己的断点（加密函数、WASM 导出函数、浏览器自带的函数、刷新后留在 WASM 模块里的）由后台读完立刻继续，不会交到面板；
 * 交到面板的暂停按 reason 和断点说是谁停的。调试器只告诉插件自己下的断点（hitBreakpoints），在「源代码」里下的断点停下时是空的
 */
function pauseWhyText(info: DebuggerPausedInfo): string {
  const top = info.callFrames[0];
  const wasm = !!top && (/^\$/.test(top.functionName) || /^wasm:|^data:application\/wasm|\.wasm(?:[?#]|$)/i.test(top.url));
  const where = top ? (top.functionName && top.functionName !== '(anonymous)' ? top.functionName + '，' : '') + (wasm ? 'WASM 模块' : top.url ? shortUrl(top.url) : '没有地址的脚本') : '';
  const at = where ? '（' + where + '）' : '';
  const r = info.reason;
  if (r === 'exception' || r === 'promiseRejection') return '页面停在抛出异常的地方' + at + '：DevTools「源代码」里勾了「在出现异常时暂停」，不是记录器停的';
  if ((info.hitBreakpoints ?? []).length) return '这是你的断点，不是记录器断点：页面停在你在 OB-Recover 里下的断点上' + at;
  if (r === 'step') return '你在单步执行' + at + '，不是记录器停的';
  if (wasm) return '页面停在 WASM 里' + at + '，没有插件的断点：是你在「源代码」里下的断点，或者刷新前留在模块里、调试器已经认不出的断点，不是记录器在读';
  // 插件这条调试连接里，「源代码」里下的断点、按的暂停、XHR / DOM / 事件监听器断点和页面里的 debugger 语句都是 other（cf 在 Chrome 155 上实测）
  if (r === 'other') return '这是你的断点，不是记录器断点：你在「源代码」里下的断点（含 XHR、DOM、事件监听器断点）、按了暂停，或者页面里的 debugger 语句' + at;
  return '页面停着（' + r + '）' + at + '，不是记录器停的';
}
/** 「源代码」面板侧栏「OB-Recover 记录」（devtools.ts 的 recPane）：DevTools 切到「源代码」后也能继续执行、停止记录 */
const recChannel = typeof BroadcastChannel === 'function' ? new BroadcastChannel('ob-recover-rec') : null;
let recBarText = '';
function publishRecState(): void {
  if (!recChannel) return;
  const tabId = chrome.devtools.inspectedWindow.tabId;
  const pause = rtIsPaused && rtPauseInfo && (callRec.active || callRec.starting) ? pauseWhyText(rtPauseInfo) : null;
  try { recChannel.postMessage({ type: 'ob-rec-state', tabId, active: callRec.active, starting: callRec.starting, text: recBarText, calls: cryptoCalls.length, pause }); } catch { /* 面板正在关 */ }
}
recChannel?.addEventListener('message', (e: MessageEvent) => {
  const d = e.data as { type?: string; tabId?: number } | null;
  if (!d || d.tabId !== chrome.devtools.inspectedWindow.tabId) return;
  if (d.type === 'ob-rec-hello') publishRecState();
  else if (d.type === 'ob-rec-resume') { if (rtPort && rtIsPaused) rtPort.postMessage({ type: 'debugger-resume', tabId: chrome.devtools.inspectedWindow.tabId }); }
  else if (d.type === 'ob-rec-stop') { if (callRec.active) stopCallRecording(); }
});
function pauseNotice(info: DebuggerPausedInfo): HTMLElement {
  const row = document.createElement('div');
  row.className = 'req-rec-pause';
  const t = document.createElement('span');
  t.className = 'req-rec-text';
  t.textContent = pauseWhyText(info) + '。记录器自己的断点读完参数、返回值会立刻继续';
  const go = document.createElement('button');
  go.className = 'req-rec-btn';
  go.textContent = '继续执行';
  go.title = '让页面接着执行（同 DevTools 的 F8）；断点还在，下次走到还会停';
  go.addEventListener('click', () => { if (rtPort && rtIsPaused) rtPort.postMessage({ type: 'debugger-resume', tabId: inspectedTabId }); });
  row.append(t, go);
  return row;
}

// ── 2026-12-06 盯浏览器自带的函数（debugger/types.ts 的 CallRecordWatch）：请求参数、请求头、Cookie 是谁加的 ──
// 用户（华能电商 ec.chng.com.cn）：「瑞数也去了解一下」「这个案例有JSVMP」「你看看插件能不能弄这个了」。地址里的 kbfJdf1e、同名请求头、
// Cookie S6J51OuUjLieP 都不是业务代码写的，名字也是运行时算的，在源码里找不到写入位置：记录时停在浏览器自带的那几个函数上，看是谁调用的
/** 记录时停在浏览器自带的函数上记到的调用。不和加密调用放在一起：它们不是加密函数，帧里读到的地址、Cookie 不能当成加密的输入、输出去核对 */
const nativeCalls: CallRecordRow[] = [];
const NATIVE_CALLS_MAX = 400;
/** 最近点的请求参数、请求头、Cookie 字段所在请求要盯的函数（开始记录时用） */
let watchFor: { field: string; watches: CallRecordWatch[] } | null = null;
const WATCH_TEXT: Record<CallRecordWatch['what'], string> = { 'xhr-open': 'XMLHttpRequest.open', fetch: 'fetch', 'set-header': 'setRequestHeader', cookie: 'document.cookie 的写入', btoa: 'btoa',
  'subtle-encrypt': 'crypto.subtle', 'subtle-decrypt': 'crypto.subtle', 'subtle-sign': 'crypto.subtle', 'subtle-digest': 'crypto.subtle', 'subtle-import': 'crypto.subtle' };
/** 一个请求里值像加密的请求头、Cookie 盯着（只在写这几个名字时停）；open、fetch 都盯（看是谁调用的、XMLHttpRequest 的方法换没换）。同一个函数只给一项（后台按函数下断点） */
function watchesFor(r: NetworkRequestInfo): CallRecordWatch[] {
  // 只盯签名 / 摘要候选。2026-12-07 gdtv.cn 实测：密钥候选、设备 ID、时间戳也一起盯，页面加载时每个请求设 4 个头，
  // setRequestHeader 2 秒里停了 40 多次、被当成太频繁不再盯，后面的请求都没记到
  const secret = classifyFields(wireFieldsOf(r), r.time).secret.map((x) => x.f);
  const names = (where: WireField['where']): string[] => [...new Set(secret.filter((g) => g.where === where).map((g) => g.field))].slice(0, 12);
  // 2026-12-18 lark：open、fetch 带上这次请求的路径：别的地址（安全脚本定时上报的）在用户正在用页面时不停（call-recorder.ts 的 USER_IDLE）
  let path = '';
  try { path = new URL(r.url).pathname; } catch { path = ''; }
  // 页面给的可能是相对地址（idp/login、../idp/login）：去掉开头的斜杠再找；太短的（/a）不限
  const tail = path.replace(/^\/+/, '');
  const urls = tail.length >= 3 ? { urls: [tail] } : {};
  const out: CallRecordWatch[] = [{ what: 'xhr-open', ...urls }, { what: 'fetch', ...urls }];
  const hs = names('header'), cs = names('cookie');
  if (hs.length) out.push({ what: 'set-header', names: hs });
  if (cs.length) out.push({ what: 'cookie', names: cs });
  return out;
}
const watchText = (ws: CallRecordWatch[]): string => [...new Set(ws.map((w) => WATCH_TEXT[w.what] + (w.names?.length ? '（' + w.names.join('、') + '）' : '')))].join('、');

const srcWaiters = new Map<number, (source: string | null) => void>();
let srcSeq = 0;
/** 一个脚本的源码：面板没有的（eval 出来的不到 500 个字符的脚本，后台不取）向后台要 */
function fetchScriptSource(scriptId: string): Promise<string | null> {
  return new Promise((resolve) => {
    if (!rtPort) { resolve(null); return; }
    const id = ++srcSeq;
    srcWaiters.set(id, resolve);
    window.setTimeout(() => { if (srcWaiters.delete(id)) resolve(null); }, 10_000);
    try { rtPort.postMessage({ type: 'debugger-get-source', tabId: inspectedTabId, scriptId, id }); } catch { srcWaiters.delete(id); resolve(null); }
  });
}
function onScriptSourceResponse(msg: any): void {
  const g = srcWaiters.get(Number(msg.id));
  srcWaiters.delete(Number(msg.id));
  g?.(typeof msg.data?.source === 'string' && msg.data.source ? msg.data.source : null);
}

/** 认出的 JSVMP 解释器（按脚本编号和长度记住：同一份源码只分析一次） */
const vmSpotsBy = new Map<string, VmInterpreterSpot[]>();
/** 这一帧在不在认出的 JSVMP 解释器里（jsvmp.ts：循环里按字节码分发到一个个处理分支）。undefined：看不了（没有源码、分析出错） */
async function vmOfFrame(fr: CallRecordFrame, alive: () => boolean): Promise<VmInterpreterSpot | null | undefined> {
  const ds = discoveredScripts.get(fr.scriptId);
  let src: string | null = ds && typeof ds.source === 'string' && ds.source ? ds.source : null;
  if (src === null) { src = await fetchScriptSource(fr.scriptId); if (!alive()) return undefined; }
  if (!src || src.length > ENTRY_SCAN_MAX) return undefined;
  const key = fr.scriptId + ':' + src.length;
  let spots = vmSpotsBy.get(key);
  if (!spots) {
    const got = await localTry<VmInterpreterSpot[]>({ job: 'vm-interpreters', code: src }, 'field', 'JSVMP：分析 ' + (fr.url ? shortUrl(fr.url) : '没有地址的脚本') + ' 出错');
    if (!alive() || !got) return undefined;
    spots = got;
    if (vmSpotsBy.size >= 24) vmSpotsBy.delete(vmSpotsBy.keys().next().value as string);
    vmSpotsBy.set(key, spots);
  }
  const starts = lineStartOffsets(src);
  const sl = ds?.startLine ?? 0;
  const line = fr.lineNumber - sl;
  const col = fr.lineNumber === sl ? fr.columnNumber - (ds?.startColumn ?? 0) : fr.columnNumber;
  if (line < 0 || line >= starts.length || col < 0) return undefined;
  const off = starts[line] + col;
  // 2026-12-08 用户（D）：解释器函数套着解释器函数（瑞数 _$lG 里有 _$_Y，_$_Y 里有 _$$$）：包着这一帧的取最里面那个（起点最靠后的）
  let hit: VmInterpreterSpot | null = null;
  for (const s of spots) { const g = s.fn ?? s.loop; if (off >= g.start && off <= g.end && (!hit || g.start >= (hit.fn ?? hit.loop).start)) hit = s; }
  return hit;
}
const DISPATCH_TEXT: Record<VmInterpreterSpot['dispatch'], string> = { switch: 'switch 分发', table: '处理函数表分发', 'if-tree': 'if 判断树分发' };
/** 往下数的几帧（调用浏览器自带的函数的那一段）里第一个在 JSVMP 解释器里的：那一帧和解释器 */
async function vmBelow(c: CallRecordRow, upTo: number, alive: () => boolean): Promise<{ frame: number; spot: VmInterpreterSpot } | null | undefined> {
  for (let i = 0; i <= Math.min(upTo, 3, c.frames.length - 1); i++) {
    const s = await vmOfFrame(c.frames[i], alive);
    if (!alive()) return undefined;
    if (s) return { frame: i, spot: s };
  }
  return null;
}
function vmText(c: CallRecordRow, v: { frame: number; spot: VmInterpreterSpot }, did: string): string {
  const s = v.spot;
  return '帧 #' + v.frame + '（' + nativeFrameText(c.frames[v.frame]) + '）在一个 JSVMP 解释器里：函数 ' + (s.fnName || '(匿名函数)') + '，' + DISPATCH_TEXT[s.dispatch] + '，' + s.handlers + ' 个处理分支'
    + (s.programLength !== null ? '，字节码 ' + s.programLength + ' 个' : '，字节码运行时组装，长度未知') + '。' + did + '是解释器一条条执行字节码做的，算法不以源码的形式出现';
}
/** 一帧在哪：左侧列表里有这个脚本的照常写；没有的（eval 出来的）写「没有地址的脚本」和它有多大 */
function nativeFrameText(fr: CallRecordFrame): string {
  if (frameScriptOffset(fr)) return frameSpot(fr).text;
  const ds = discoveredScripts.get(fr.scriptId);
  const size = ds && typeof ds.source === 'string' && ds.source ? '，' + ds.source.length.toLocaleString() + ' 个字符' : '';
  return (fr.url ? shortUrl(fr.url) : '没有地址的脚本（eval 之类生成的' + size + '）') + ' 第 ' + (fr.lineNumber + 1) + ' 行第 ' + (fr.columnNumber + 1) + ' 列 · ' + (fr.functionName || '(匿名函数)');
}
function nativeFrameRow(fr: CallRecordFrame, tag: string, strong: boolean): HTMLElement {
  if (frameScriptOffset(fr)) return callFrameRow(fr, tag, strong);
  const row = document.createElement('div');
  row.className = 'req-writer' + (strong ? ' role-last' : '');
  const tg = document.createElement('span');
  tg.className = 'req-tag' + (strong ? '' : ' lib');
  tg.textContent = tag;
  const loc = document.createElement('span');
  loc.className = 'req-loc';
  loc.textContent = nativeFrameText(fr);
  row.append(tg, loc);
  row.title = '在 DevTools 的 Sources 里定位这一处';
  row.addEventListener('click', () => jumpToFrame(fr));
  return row;
}
/** 这一帧的函数是页面换上去的哪几个（停下时读的 XMLHttpRequest 的方法、fetch 的位置；同一段代码造出的几个函数位置相同） */
function hookedAs(c: CallRecordRow, fr: CallRecordFrame | undefined): string[] {
  if (!fr?.fn || !c.hooked?.length) return [];
  return c.hooked.filter((h) => h.scriptId === fr.scriptId && h.lineNumber === fr.fn!.lineNumber && h.columnNumber === fr.fn!.columnNumber).map((h) => h.name.replace('.prototype', ''));
}
const argStrings = (c: CallRecordRow, frame: number): string[] => c.args.filter((a) => a.frame === frame && a.name.startsWith('arguments[') && a.s !== undefined).map((a) => a.s!);
/** 地址里去掉一个参数：业务代码调用时传的应当就是它。raw：参数在地址里的原样（name=value） */
function withoutParam(url: string, name: string): { bare: string; raw: string } | null {
  const q = url.indexOf('?');
  if (q < 0) return null;
  const h = url.indexOf('#', q);
  const end = h < 0 ? url.length : h;
  const parts = url.slice(q + 1, end).split('&');
  const i = parts.findIndex((p) => { const k = p.split('=')[0]; try { return k === name || decodeURIComponent(k) === name; } catch { return k === name; } });
  if (i < 0) return null;
  const raw = parts[i];
  parts.splice(i, 1);
  return { bare: url.slice(0, q) + (parts.length ? '?' + parts.join('&') : '') + url.slice(end), raw };
}
/** s 就是这个地址（可以是相对地址） */
function sameUrl(s: string, full: string): boolean {
  if (s === full) return true;
  if (s.length < 4 || !full.endsWith(s)) return false;
  return s.startsWith('/') || full[full.length - s.length - 1] === '/';
}
interface NativeMatch {
  c: CallRecordRow;
  /** 收到的地址里还没有这个参数的那一帧（加上参数的函数）；-1 没找到 */
  adder: number;
  /** 页面换上去的 XMLHttpRequest 方法所在的帧（请求头、Cookie 时）；-1 不在 */
  hookedFrame: number;
  /** 写 Cookie：记到几次；其中有没有一次写的就是这次请求带的值 */
  count?: number;
  exact?: boolean;
  /** 地址参数：帧里读到了带着这个参数的完整地址（false：只读到去掉它的地址，按时间对上的这次请求的 open） */
  full?: boolean;
}
/** 地址参数：停在浏览器自带的 open / fetch 上、帧里有这次请求的完整地址的那一次；页面在记录前就换掉了方法时，停在换上去的函数入口、收到的就是去掉这个参数的地址的那一次 */
function matchQuery(r: NetworkRequestInfo, f: WireField): NativeMatch | null {
  const cut = withoutParam(r.url, f.field);
  if (!cut) return null;
  const full = (s: string): boolean => s.includes(cut.raw) || (f.value.length >= 8 && s.includes(f.value));
  const before = (c: CallRecordRow): boolean => c.time <= r.time + 1000 && r.time - c.time < 60_000;
  const adderOf = (c: CallRecordRow): number => {
    for (let i = 0; i < (c.read ?? 0); i++) { const as = argStrings(c, i); if (as.some((s) => sameUrl(s, cut.bare)) && !as.some(full)) return i; }
    return -1;
  };
  const natives = nativeCalls.filter((c) => c.kind === 'native' && (c.what === 'xhr-open' || c.what === 'fetch') && before(c)).sort((a, b) => b.time - a.time);
  // ① 帧里读到了这次请求的完整地址
  const nat = natives.find((c) => c.args.some((a) => a.s !== undefined && full(a.s)));
  if (nat) { const adder = adderOf(nat); return { c: nat, adder, hookedFrame: adder, full: true }; }
  // ② 只读到去掉这个参数的地址（华能电商：地址在解释器里拼好直接交给浏览器自带的 open，哪一帧里都读不到）：离这次请求最近的那一次。
  // XMLHttpRequest 的地址在 open 时就定了，发出去的地址里有这个参数，就是在那一帧的函数里、调用浏览器自带的 open 之前加的
  for (const c of natives) { if (c.time > r.time + 200) continue; const adder = adderOf(c); if (adder >= 0) return { c, adder, hookedFrame: adder, full: false }; }
  const hook = nativeCalls.filter((c) => c.kind === 'hook' && before(c) && argStrings(c, 0).some((s) => sameUrl(s, cut.bare))).sort((a, b) => b.time - a.time)[0];
  return hook ? { c: hook, adder: 0, hookedFrame: 0 } : null;
}
/** 这次请求的那一次 open / fetch（停在浏览器自带的上面）：帧里读到的地址就是它，或去掉某个地址参数后就是它；离这次请求最近的那一次 */
function openOf(r: NetworkRequestInfo): CallRecordRow | null {
  const forms = [r.url, ...wireFieldsOf(r).filter((g) => g.where === 'query').map((g) => withoutParam(r.url, g.field)?.bare).filter((x): x is string => !!x)];
  return nativeCalls.filter((c) => c.kind === 'native' && (c.what === 'xhr-open' || c.what === 'fetch') && c.time <= r.time + 1000 && r.time - c.time < 60_000)
    .sort((a, b) => b.time - a.time).find((c) => c.args.some((a) => a.s !== undefined && a.name.startsWith('arguments[') && forms.some((u) => sameUrl(a.s!, u)))) ?? null;
}
const firstHooked = (c: CallRecordRow, from: number): number => { for (let i = from; i < c.frames.length; i++) if (hookedAs(c, c.frames[i]).length) return i; return -1; };
/** 请求头：停在 setRequestHeader 上、帧里读到的值就是这次请求里的值的那一次（值相同才算：同名请求头设两次，发出去的是两个值连在一起） */
function matchHeader(r: NetworkRequestInfo, f: WireField): NativeMatch | null {
  if (f.value.length < 4) return null;
  const name = f.field.toLowerCase();
  // 一个请求里有几个像加密的请求头时一起盯（条件里有几个名字）：参数里读得到是哪个名字的，只算那个名字
  const argNamed = (x: CallRecordRow): string | null => { for (const a of x.args) if (typeof a.s === 'string' && (x.names ?? []).some((n) => n.toLowerCase() === a.s!.toLowerCase())) return a.s.toLowerCase(); return null; };
  const named = nativeCalls.filter((x) => x.what === 'set-header' && x.time <= r.time + 1000 && r.time - x.time < 60_000 && (x.names ?? []).some((n) => n.toLowerCase() === name) && (argNamed(x) ?? name) === name);
  const c = named.filter((x) => x.args.some((a) => a.s === f.value)).sort((a, b) => b.time - a.time)[0];
  if (c) return { c, adder: -1, hookedFrame: firstHooked(c, c.kind === 'hook' ? 1 : 0), exact: true };
  // 帧里没读到这个值：这次请求的 open（帧里有这次请求的完整地址的那一次）之后、发出之前，只有这一次设这个名字的请求头，就是它
  const open = openOf(r);
  if (!open) return null;
  // 没读完的（partial）、条件里又有几个名字的：不知道设的是哪一个，不算
  const between = named.filter((x) => x.time >= open.time && x.time <= r.time + 1000 && (!x.partial || x.names?.length === 1 || argNamed(x) !== null));
  return between.length === 1 ? { c: between[0], adder: -1, hookedFrame: firstHooked(between[0], between[0].kind === 'hook' ? 1 : 0), exact: false } : null;
}
/** Cookie：停在 document.cookie 的写入上、写的是这个名字的（条件里只有这一个名字，或帧里读到 "名字=…"） */
function matchCookie(r: NetworkRequestInfo, f: WireField): NativeMatch | null {
  const named = (c: CallRecordRow): boolean => (c.names?.length === 1 && c.names[0] === f.field) || c.args.some((a) => a.s !== undefined && a.s.startsWith(f.field + '='));
  const rows = nativeCalls.filter((c) => c.what === 'cookie' && c.time <= r.time + 1000 && named(c));
  if (!rows.length) return null;
  const has = (c: CallRecordRow): boolean => f.value.length >= 6 && c.args.some((a) => a.s !== undefined && (a.s === f.value || a.s.startsWith(f.field + '=' + f.value)));
  const exact = rows.filter(has).sort((a, b) => b.time - a.time)[0];
  const c = exact ?? rows.sort((a, b) => b.time - a.time)[0];
  return { c, adder: -1, hookedFrame: firstHooked(c, 0), count: rows.length, exact: !!exact };
}
/** 记到页面脚本写过的 Cookie 的名字 */
function scriptCookieNames(): string[] {
  const out = new Set<string>();
  for (const c of nativeCalls) {
    if (c.what !== 'cookie') continue;
    if (c.names?.length === 1) out.add(c.names[0]);
    else for (const n of c.names ?? []) if (c.args.some((a) => a.s !== undefined && a.s.startsWith(n + '='))) out.add(n);
  }
  return [...out];
}
/**
 * 瑞数（River Security）的标志里这次看到了哪些。Skill 的 river-security/PROVIDER.md：要有两个以上互相独立、实际看到的标志才算是它
 * （HTTP 412、$_ts.nsd / $_ts.cd、脚本写的 Cookie 和服务器发的 Cookie 成对、受保护的 XMLHttpRequest 改了地址或请求头……）。specific：其中瑞数特有的几个
 */
function riverMarkers(r: NetworkRequestInfo): { all: string[]; specific: number } {
  const out: string[] = [];
  let specific = 0;
  // 2026-12-17：后台存下的 HTML 里看到的（第一次就返回 200 的网站，不开始「记录加密调用」时原来只认得出 $_ts 一个标志，整节都不出）
  const page = riverRound(r)?.page;
  if (page?.river) { out.push('页面的 HTML 里有 r="m" 的外链脚本（' + shortUrl(page.url) + '）'); specific++; }
  const setters = [...cookieSetters.entries()].flatMap(([name, l]) => l.map((s) => ({ name, ...s })));
  const doc412 = setters.find((s) => s.status === 412 && s.document);
  // 刷新前的页面加载里的也算（412 的挑战页之后页面会自己重新打开文档，挑战页那次在刷新前）
  const req412 = doc412 ? null : [...requests, ...pastLoads.flat()].find((x) => x.type === 'Document' && x.status === 412);
  if (doc412) out.push('页面文档返回 412，同时用 Set-Cookie 发了 ' + doc412.name + '（' + shortUrl(doc412.url) + '）');
  else if (req412) out.push('页面文档返回 412（' + shortUrl(req412.url) + '）');
  const { ts, guard } = riverScripts();
  if (ts) { out.push('页面脚本给 $_ts.nsd / $_ts.cd 赋值（' + (ts.url ? shortUrl(ts.url) : '没有地址的脚本') + '）'); specific++; }
  else if (page?.river && page.facts.ts) { out.push('页面的 HTML 里给 $_ts 赋值'); specific++; }
  if (ts && guard.length) out.push('外链脚本 ' + shortUrl(guard[0].url) + ' 读 $_ts');
  const sent = cookiePairOf(r.httpOnlyCookies ?? [], (r.cookies ?? []).map((c) => c.name));
  if (sent) out.push('请求带的 Cookie ' + sent.server + ' 和 ' + sent.script + ' 成对（名字只差最后一个字符）');
  else for (const n of scriptCookieNames()) {
    const pair = [...cookieSetters.keys()].find((m) => m !== n && m.length === n.length && m.length >= 6 && m.slice(0, -1) === n.slice(0, -1));
    // 成对的 Cookie 自己写的防护也能照着起名（field-writers-06 复核：GUARDO / GUARDP），只算普通的标志
    if (pair) { out.push('页面脚本写的 Cookie ' + n + ' 和服务器用 Set-Cookie 发的 ' + pair + ' 成对（名字只差最后一个字符）'); break; }
  }
  const secret = splitSecretFields(wireFieldsOf(r)).secret.map((x) => x.f);
  const changed: string[] = [];
  for (const g of secret) {
    const m = g.where === 'query' ? matchQuery(r, g) : g.where === 'header' ? matchHeader(r, g) : null;
    if (m && m.hookedFrame >= 0 && hookedAs(m.c, m.c.frames[m.hookedFrame]).length) changed.push((g.where === 'query' ? '地址参数 ' : '请求头 ') + g.field);
  }
  if (changed.length) out.push('页面换上去的 XMLHttpRequest 方法给请求加了' + changed.join('、'));
  return { all: out, specific };
}
/** 给 $_ts.nsd / $_ts.cd 赋值的脚本（挑战页、业务页里的内联脚本）和读 $_ts 的外部脚本（保护脚本）。按脚本个数记住，不每次都扫一遍源码 */
let riverScriptsKept: { key: string; ts: { url: string } | null; guard: { url: string; size: number }[] } | null = null;
function riverScripts(): { ts: { url: string } | null; guard: { url: string; size: number }[] } {
  const all = [...discoveredScripts.values()];
  const key = all.length + ':' + (all[all.length - 1]?.scriptId ?? '');
  if (riverScriptsKept?.key === key) return riverScriptsKept;
  let ts: { url: string } | null = null;
  const guard: { url: string; size: number }[] = [];
  for (const d of all) {
    if (typeof d.source !== 'string' || d.source.length > 4_000_000) continue;
    if (!ts && /\$_ts\s*\.\s*(?:nsd|cd)\s*=/.test(d.source)) ts = { url: d.url };
    else if (d.url && !guard.some((g) => g.url === d.url) && /\$_ts\b/.test(d.source) && !/\$_ts\s*\.\s*(?:nsd|cd)\s*=/.test(d.source)) guard.push({ url: d.url, size: d.source.length });
  }
  riverScriptsKept = { key, ts, guard };
  return riverScriptsKept;
}
/** 第 n 步的标题和「干什么」「怎么做」两行（几步、怎么写见 river-rounds.ts 的 riverSteps） */
function riverStep(n: number, s: RiverStep): HTMLElement[] {
  const h = document.createElement('div');
  h.className = 'req-prov-line river-step';
  h.textContent = '第 ' + n + ' 步：' + s.title;
  const line = (label: string, text: string): HTMLElement => {
    const d = document.createElement('div');
    d.className = 'req-prov-line info river-sub';
    const b = document.createElement('span');
    b.className = 'req-prov-label';
    b.textContent = label + '：';
    d.append(b, text);
    return d;
  };
  return [h, line('干什么', s.what), line('怎么做', s.how)];
}
/**
 * 保护脚本给每个接口请求加的：每个接口请求都带、每个请求都换、值像它加的那种的地址参数和请求头（名字相同的放在一起；值是在哪：地址参数、请求头）。
 * 它只给发往这一页自己网站（host）的请求加：点开的是页面文档、别的网站的接口时（pro.ouyeel.com、gd.etax.chinatax.gov.cn，实测都没有），看这个网站最近的一个接口请求
 */
function riverAdded(r: NetworkRequestInfo, host: string): Map<string, string[]> {
  const xhrs = requests.filter((x) => hostOf(x.url) === host && reqCatOf(x) === 'xhr');
  const api = xhrs.includes(r) ? r : xhrs[xhrs.length - 1] ?? r;
  const added = new Map<string, string[]>(), fields = wireFieldsOf(api).filter((f) => guardValue(f.value));
  // 先看地址参数：请求头的名字不分大小写，两处都有的，名字照地址里的写（导出的 addedParams 要和地址里的对得上）
  for (const f of [...fields.filter((x) => x.where === 'query'), ...fields.filter((x) => x.where === 'header')]) {
    const h = fieldHistory(api, f);
    if (h.reqs < 2 || h.reqs < Math.min(xhrs.length, 3) || valueLifecycle(h.cur, []).kind !== 'per-request') continue;
    const name = [...added.keys()].find((n) => f.where === 'header' && n.toLowerCase() === f.field.toLowerCase()) ?? f.field;
    added.set(name, [...(added.get(name) ?? []), WHERE_LABEL[f.where]]);
  }
  return added;
}
/**
 * 2026-12-07 用户（指令 B，docs/P47-RUISHU-NEXT-INSTRUCTION.md）：「导出这一轮」。挑战页那次返回（HTML、返回头、Set-Cookie）
 * 和它响应体里 r="m" 的外链（同一个 loaderId 加载的）拼成五个文件（ruishu-round.ts），交给导出窗口写到用户选的目录，给 iv8 复放。
 * 不发请求，只导出已经抓到的那一轮；拼不成同一轮的不导出，状态栏写原因。
 * 面板是 DevTools 里的第三方 iframe，弹不出选目录的对话框（ob-recover-42 实测）：开一个扩展自己的窗口（ruishu-export.html），
 * 它加载完发 ready，这里再把这一轮交过去。manifest 不加权限
 */
let pendingRound: import('../../core/ruishu-round.js').RoundExport | null = null;
let exportWin: Window | null = null;
/** 向浏览器要点开的那一次的请求体、响应体，最多等这么久（毫秒） */
const OPENED_WAIT_MS = 1500;
/**
 * 2026-12-17 用户（导出件补请求体、响应体原文）：点开的这一次请求自己的。页面里翻页、搜索、换条件，是同一个接口又发了一次，后台一个接口只取最先的那一次。
 * 只读浏览器已经收到的，不发请求；取不到的（页面换了文档）给 null，样例用这个接口最先的那一次，导出时写明
 */
async function openedSample(r: NetworkRequestInfo): Promise<RoundSample | null> {
  if (!manualPanel) return null;
  const has = r.postData !== undefined || !!r.postDataTruncated;
  const [got, post] = await Promise.all([manualPanel.responseBody(r.requestId, r.url), has ? bpRequest({ type: 'network-get-post-data', netRequestId: r.requestId }) : null]);
  // 停着、浏览器还没交出来时，是从暂停的那一帧读的：太长的只读到一部分
  if ('error' in got || (got.via && got.truncated)) return null;
  const bytes = (s: string, base64: boolean): Uint8Array | null => (base64 ? base64ToBytes(s) : new TextEncoder().encode(s));
  const response = got.base64Encoded ? utf8Text(bytes(got.body, true) ?? new Uint8Array()) : got.body;
  // 面板自己存的正文最多 32 KB，二进制的还变了样：先用浏览器给的
  const body = !has ? null : post?.ok && typeof post.data?.postData === 'string' ? bytes(post.data.postData, !!post.data.base64Encoded) ?? undefined : r.postDataTruncated || isBinaryString(r.postData!) ? undefined : bytes(r.postData!, false)!;
  const sent = Number(r.sentHeaders?.find((h) => h.name.toLowerCase() === 'content-length')?.value);
  return response === null ? null : sampleOf({ id: r.requestId, order: 0, method: r.method, type: r.type, url: r.url, headers: r.headers ?? [], body, ...(sent > 0 ? { sentLength: sent } : {}), status: r.status ?? 0, responseType: r.mimeType ?? '', response });
}
/**
 * 点开接口请求、画出「导出这一轮」时就先读，点按钮时用现成的：只记最近点开的那一个。
 * 2026-12-17 datasearch.nmpa.gov.cn（反调试每秒新建一万多段脚本，浏览器一个来回要一秒多）：点的时候才读，等到 OPENED_WAIT_MS 还没回来，导出的是第 1 页的样例。
 * 没读到的（响应还没收完）不留着，下一次再读；在列表里再点它一次，重新读
 */
let openedRead: { id: string; sample: Promise<RoundSample | null> } | null = null;
function readOpened(r: NetworkRequestInfo): Promise<RoundSample | null> {
  if (openedRead?.id === r.requestId) return openedRead.sample;
  const mine = { id: r.requestId, sample: openedSample(r).catch(() => null) };
  openedRead = mine;
  void mine.sample.then((x) => { if (!x && openedRead === mine) openedRead = null; });
  return mine.sample;
}
/**
 * 2026-12-07 用户（cf 审查后的修复）：拼的时候出错写进状态栏（低 9：原来按钮像没反应）；拼不成时已经开着的导出窗口也清掉上一轮（低 6）；
 * 窗口开着就直接把这一轮交过去，不重新加载它（低 5：重新加载会打断正在写的那一轮）。
 * 2026-12-17 用户：「我要如果有瑞数的都要有导出这一轮」：rd 是点开的请求 from 所在的那一轮（没抓到是 null）；added：保护脚本给每个请求加的地址参数。
 * 点开的是接口请求时，把它的名字（不带值）也写进 round.json：「生成采集器」按它认要采的是哪个接口；它自己的请求体、响应体放进 round.secret.json 的样例
 */
async function exportRound(rd: RiverRound<ChallengePage> | null, from: NetworkRequestInfo, added: string[]): Promise<void> {
  let r: import('../../core/ruishu-round.js').RoundResult;
  try {
    if (!rd) r = { ok: false, why: '还没抓到这一页的 HTML 和脚本。刷新页面，等它加载完，再点一次「导出这一轮」' };
    else {
      // 2026-12-09 用户：第 2 段（同一次页面打开里接着那次加载）一起交过去；没抓到就只导第 1 段，round.json 写 stage2.state="missing" 和原因
      const { page, stage2 } = rd;
      const own = page.status !== 412 && page.round?.loaderId ? riverOwn.get(page.round.loaderId) ?? null : null;
      const clicked = reqCatOf(from) === 'xhr' ? observedRequest({ method: from.method, type: from.type, url: from.url, headers: from.headers ?? [], body: from.postData ?? null }) : null;
      // 点开的那一次后台存下了就用存的（不管是哪次打开里发的）；一条样例都没有的，它也不是返回 JSON 的。别的向浏览器要，不等太久：久了导出窗口会被当成弹窗拦下来
      const had = [...riverOwn.values(), ...roundStage2.values()].flatMap((x) => x.samples ?? []);
      const opened = !clicked || !had.length ? null : had.find((s) => s.id === from.requestId)
        ?? await Promise.race([readOpened(from), new Promise<null>((ok) => { setTimeout(() => ok(null), OPENED_WAIT_MS); })]);
      r = await buildRound({ url: page.url, status: page.status, html: page.html, truncated: page.truncated, meta: page.round ?? null, own }, [...roundBundles.values()], navigator.userAgent, stage2,
        { cookiePair: riverPair(from, rd), addedParams: added, clicked, opened: clicked && { id: from.requestId, loaderId: from.loaderId ?? '', sample: opened } });
    }
  } catch (e) {
    r = { ok: false, why: '拼这一轮时出错：' + (e instanceof Error ? e.message : String(e)) };
  }
  const open = !!exportWin && !exportWin.closed;
  if (!r.ok) {
    pendingRound = null;
    if (open) exportWin!.postMessage({ type: 'ob-ruishu-export-none', why: r.why }, location.origin);
    setStatus('导出这一轮：' + r.why);
    return;
  }
  pendingRound = r.round;
  if (open) {
    exportWin!.postMessage({ type: 'ob-ruishu-export-round', round: pendingRound }, location.origin);
    exportWin!.focus();
  } else {
    exportWin = window.open(chrome.runtime.getURL('ruishu-export.html'), 'ob-ruishu-export', 'popup,width=760,height=700');
    if (!exportWin) { pendingRound = null; setStatus('导出这一轮：浏览器没让打开导出窗口'); return; }
  }
  // 直接返回 200 的：服务器认了请求带的值，不是陈旧的
  const stale = r.round.json.status.stage1 !== 200 && r.round.json.seedCookies.some((c) => c.source === 'request');
  const s2 = r.round.json.stage2;
  setStatus('导出这一轮：在打开的窗口里选项目目录、点「导出到这个目录」' + (s2.state === 'missing' ? (s2.why === ONE_PAGE ? '' : '（只有第 1 段：' + s2.why + '）') : '（两段都有）') + (stale ? '（种子取自请求，可能是陈旧值，复放可能失败）' : ''));
}
// 种子 Cookie 的值只交给这里打开的那个导出窗口。窗口（重新）加载完来要：有这一轮就给，没有就告诉它
window.addEventListener('message', (e: MessageEvent) => {
  if (e.origin !== location.origin || (e.data as { type?: string })?.type !== 'ob-ruishu-export-ready' || !exportWin || e.source !== exportWin) return;
  exportWin.postMessage(pendingRound ? { type: 'ob-ruishu-export-round', round: pendingRound } : { type: 'ob-ruishu-export-none', why: '面板里没有要导出的一轮：在「瑞数」一节再点一次「导出这一轮」' }, location.origin);
});
/** 这一轮成对的 Cookie 叫什么：先看点开的这个请求带了哪些，再看同一个网站别的请求（后发的先看），最后看第 2 段的文档请求 */
function riverPair(r: NetworkRequestInfo, rd: RiverRound<ChallengePage> | null): { server: string; script: string } | null {
  const of = (x: NetworkRequestInfo): ReturnType<typeof cookiePairOf> => cookiePairOf(x.httpOnlyCookies ?? [], (x.cookies ?? []).map((c) => c.name));
  const host = hostOf(rd ? rd.page.url : r.url);
  const sent = rd?.stage2?.doc?.meta?.requestCookies ?? [];
  return of(r) ?? [...pastLoads.flat(), ...requests].reverse().filter((x) => hostOf(x.url) === host).map(of).find((p) => !!p)
    ?? cookiePairOf(sent.filter((c) => c.httpOnly).map((c) => c.name), sent.filter((c) => !c.httpOnly).map((c) => c.name));
}
/**
 * 2026-12-06 用户（华能电商 ec.chng.com.cn）读了自己整理的「瑞数 Cookie 与 Token 生成流程」后：「瑞数这里还是不太行……再去改进一下插件」。
 * 那份流程是三层：服务器发种子 Cookie（412 挑战页，HttpOnly）→ 保护脚本算出脚本 Cookie、页面重新打开 → 之后每个接口请求现算一个参数。
 * 认出是瑞数（riverMarkers：两个以上标志、至少一个是它特有的）时，在请求详情里把这次看到的每一层写出来，每一行都是这次实际看到的：
 * 挑战页和它发的 Cookie（有效期）、重新打开的文档（带毫秒时间戳的参数）、这次请求带的成对 Cookie、每个请求都加、每个请求都换的参数和请求头。
 * 2026-12-09 用户：「只要分析流程」「每一步要干什么，要怎么做，说清楚」——按四步排（river-rounds.ts）：每一步先写干什么、怎么做，
 * 再接这一步这次看到的；末尾的「复现」照旧。
 * 2026-12-14 用户（截图）：「复制地址、源码这些的都不要显示，复现也不要显示了，再把导出这一轮变成一个按钮放在最后面」
 * 2026-12-17 用户：「瑞数这里只有华能电子商务才有导出这一轮吗？我要如果有瑞数的都要有导出这一轮」：不再只认 412。后台在 HTML 里认出来的瑞数页面
 * （先返回 404、202 的，直接返回 200 的），它发的请求、同一个网站的请求都列这一节，最后都有「导出这一轮」
 */
function riverSection(r: NetworkRequestInfo): HTMLElement | null {
  if (!r.url.startsWith('http')) return null;
  const mk = riverMarkers(r);
  const mine = riverRound(r);
  if (!mine?.page.river && (mk.all.length < 2 || mk.specific < 1)) return null;
  // 按标志认出来、但不是瑞数的页面发的请求（页面里别的框架）：用现在打开着的那一页
  const rd = mine ?? [...requests].reverse().filter((x) => x.type === 'Document').map(riverRound).find((x) => !!x) ?? null;
  const sec = reqSection('瑞数（River Security）', '瑞数的分析流程：每一步干什么、怎么做，和这次看到的');
  // 这一轮的第一页（后台存下了 HTML 的）和它所在的网站
  const page = rd?.page;
  const host = hostOf(page ? page.url : r.documentURL ?? r.url);
  const loads = [...pastLoads, requests];
  const docs = loads.flat().filter((x) => x.type === 'Document' && hostOf(x.url) === host).sort((a, b) => a.time - b.time);
  const kids: HTMLElement[] = [];
  // 2026-12-09 用户：开头的三层结构表换成下面四步的分析流程（riverStep）。怎么认出来的不显示（怎么对上的不写），留在页面里
  kids.push(provEvidence('认出的依据（' + mk.all.length + ' 个互相独立的标志，其中 ' + mk.specific + ' 个是它特有的）：' + mk.all.join('；'), { hide: true }));
  const steps = riverSteps(page ? page.status : null, !!rd?.stage2?.linked);
  /** 这一步的标题和两行说明；这一轮没有这一步的（第一次就返回 200 的不重新打开）不写 */
  const step = (kind: RiverStep['kind']): HTMLElement[] => { const i = steps.findIndex((x) => x.kind === kind); return i < 0 ? [] : riverStep(i + 1, steps[i]); };
  /** 一步下面这次看到了东西时，在它们前面加一行「这次看到的」 */
  const seen = (from: number): void => { if (kids.slice(from).some((k) => k.style.display !== 'none')) kids.splice(from, 0, provLine('info river-seen', '这次看到的：')); };
  // ① 挑战页：412 的文档，和它用 Set-Cookie 发的 Cookie。2026-12-17：第一页不一定返回 412（404、202，或者直接返回 200），按实际的写
  const ch = page ? docs.filter((x) => x.requestId === page.requestId).pop() : docs.filter((x) => x.status === 412).pop();
  const got = page ? page.status : 412, direct = got === 200;
  const inPage = direct ? '这一页' : got + ' 页面';
  const pair = riverPair(r, rd);
  const seed = [...cookieSetters.entries()].map(([name, l]) => ({ name, s: l.filter((s) => s.document && s.status === got && hostOf(s.url) === host).pop() })).filter((x): x is { name: string; s: CookieSetter } => !!x.s)
    // 业务页面还会发别的 Cookie（登录、负载均衡）：只写成对的那一个
    .filter((x) => !direct || x.name === pair?.server);
  const rs = riverScripts();
  // 2026-12-06 用户：「这个案例插件显示瑞数的地方没有从 412 响应 HTML 里提取挑战 JS 地址，这些流程里重要的步骤能加上吗」。
  // 412 返回时就存下的 HTML（challengePages）：挑战 JS 的地址、$_ts、meta、入口函数（他整理的流程的阶段 1），HTML 原文放在后面
  const cf = page?.facts ?? null;
  const challengeJs = cf ? (cf.scripts.some((s) => s.rm) ? cf.scripts.filter((s) => s.rm) : cf.scripts).slice(0, 3) : [];
  /** 一个脚本：这次加载它的返回、调试器拿到的长度；在脚本列表里的，点一下打开 */
  const scriptHead = (label: string, url: string, what: string): HTMLElement => {
    const req = loads.flat().filter((x) => x.url === url).pop();
    const d = [...discoveredScripts.values()].find((x) => x.url === url && typeof x.source === 'string');
    const cap = challengeScripts.get(url);
    const sc = scripts.find((x) => x.url === url);
    // 退休后调试器里没有了，源码取存下来的那一份
    const len = d ? String(d.source).length : cap ? cap.source.length : null;
    const h = provHead('ok', label, url, { hint: [what, req?.status ? '返回 ' + req.status : cap ? '返回 ' + cap.status : '', len !== null ? len.toLocaleString() + ' 个字符' + (cap?.truncated && !d ? '，只存了前面这些' : '') : ''].filter(Boolean).join('，') });
    return sc ? provClick(h, '在「文件」列表里打开它', () => { ++pickSeq; selectScript(sc); }) : h;
  };
  /** 没有 412 时在「挑战页」下列过的保护脚本（第 3 步不再列） */
  const shownGuard: string[] = [];
  // ── 第 1 步：挑战页 ──
  kids.push(...step('open'));
  const o1 = kids.length;
  if (page || ch || seed.length) {
    const at = ch?.url ?? page?.url;
    kids.push(provHead('ok', direct ? '页面' : '挑战页', (at ? '打开 ' + shortUrl(at) : '页面文档') + (direct ? ' 直接返回 200' : ' 返回 ' + got) + (seed.length ? '，同时用 Set-Cookie 发了 ' + seed.map((x) => x.name + '（' + (x.s.httpOnly ? 'HttpOnly，' : '') + cookieLifeText(x.s) + '）').join('、') : '')));
    if (page && cf) {
      if (seed.some((x) => x.s.httpOnly)) kids.push(provEvidence('HttpOnly 的 Cookie 页面脚本读不到也改不了，只能由服务器发'));
      // 存下的几次挑战页里挑战 JS 的地址不一样：写出来（复现时地址要从当次的 HTML 里取）
      const seen = [...(direct ? riverPages : challengePages).values()].filter((p) => hostOf(p.url) === host && (!direct || (p.status === 200 && pageKeyOf(p.url) === pageKeyOf(page.url)))).map((p) => p.facts.scripts.filter((s) => s.rm).map((s) => s.url).join(' ')).filter(Boolean);
      const urls = new Set(seen);
      const times = seen.length + (direct ? ' 次打开' : ' 次挑战页');
      const differ = urls.size < 2 ? '' : urls.size === seen.length ? '，这 ' + times + '的地址都不同' : '，这 ' + times + '里有 ' + urls.size + ' 个不同的地址';
      // 2026-12-14 用户（截图圈出挑战 JS 下面的「复制地址」「复制源码」和 $_ts、meta 两行）：「这里全都不要显示」「复制地址、源码这些的都不要显示」。
      // 复制的几行不出（这一节里都不出，脚本和 HTML 在「导出这一轮」的目录里）；$_ts、meta 两行不显示（元素还在，核对脚本照样读得到）
      for (const s of challengeJs) kids.push(scriptHead(direct ? '保护脚本' : '挑战 JS', s.url, inPage + (s.rm ? '里 r="m" 的外链脚本' : '里的外链脚本') + differ));
      if (cf.ts) {
        const other = cf.ts.keys.filter((k) => k !== 'nsd' && k !== 'cd');
        kids.push(provEvidence('$_ts：' + [cf.ts.nsd !== null ? 'nsd = ' + cf.ts.nsd : '', cf.ts.cdChars !== null ? 'cd ' + cf.ts.cdChars.toLocaleString() + ' 个字符' : '', other.length ? '另外赋值了 ' + other.join('、') : ''].filter(Boolean).join('，') + '（' + inPage + '里的内联脚本赋值）', { hide: true }));
      }
      for (const m of cf.metas.filter((x) => x.rm).slice(0, 2)) kids.push(provEvidence('meta' + (m.id ? ' id="' + m.id + '"' : '') + ' r="m"：content ' + m.chars + ' 个字符', { hide: true }));
      // 2026-12-07 用户（指令 C 修 2）：入口按 HTML 里怎么调用的写；HTML 里没有调用的，写明由保护脚本自己启动
      kids.push(provLine('info', cf.entry
        ? '入口：' + inPage + (cf.entryHow === 'call' ? '调用 ' + cf.entry + '()（r="m" 的内联脚本里，不在末尾）' : '最后调用 ' + cf.entry + '()')
        : '入口：该页面由 bundle 自行启动（' + inPage + '里没有调用 _$xx()）'));
      if (page.html) {
        kids.push(provLine('info', (direct ? '这一页' : got + ' 返回') + '的 HTML（' + page.html.length.toLocaleString() + ' 个字符' + (page.truncated ? '，只存了前面这些' : '') + '，点开看全部）：'));
        kids.push(bodyBlock(page.html, { plain: true }));
      } else kids.push(provLine('warn', got + ' 的正文没取到（返回头到了，正文是空的）：刷新页面，等挑战页重新出现'));
      // 「导出这一轮」在这一节最后面（见末尾）
    } else if (rs.ts || rs.guard.length) kids.push(provEvidence('页面里的内联脚本给 $_ts.nsd / $_ts.cd 赋值' + (rs.guard.length ? '，保护脚本 ' + rs.guard.slice(0, 3).map((g) => shortUrl(g.url) + '（' + g.size.toLocaleString() + ' 个字符）').join('、') + '读它' : '')
      + '。HttpOnly 的 Cookie 页面脚本读不到也改不了，只能由服务器发'));
  } else if (rs.ts && rs.guard.length) {
    // 2026-12-07 用户（指令 C 修 2）：首访就返回 200 的瑞数页面没有 412 挑战页；HTML 里也没有调用 _$xx() 的，该页面由 bundle 自行启动。
    // 看这一页的内联脚本（调试器拿到的：地址是页面地址，不从第 0 行第 0 列开始）里有没有调用；不在面板主线程上解析保护脚本
    const doc = docs.filter((x) => x.status === 200).pop();
    const call = [...discoveredScripts.values()]
      .filter((d) => typeof d.source === 'string' && !d.isDynamic && (d.startLine > 0 || d.startColumn > 0) && hostOf(d.url) === host)
      .map((d) => lastEntryCall(String(d.source))).filter((x): x is string => !!x).pop();
    // 一个文档都没见过：点「连接」之前就打开了，返回过什么不知道
    kids.push(provHead('ok', '挑战页', (doc ? '没有 412：' + shortUrl(doc.url) + ' 直接返回 200' : '没看到，这一页在点「连接」之前就打开了') + '，$_ts 和保护脚本就在这一页里'));
    for (const g of rs.guard.slice(0, 2)) { kids.push(scriptHead('保护脚本', g.url, '读 $_ts 的外链脚本')); shownGuard.push(g.url); }
    kids.push(provLine('info', call ? '入口：这一页的内联脚本调用 ' + call + '()' : '入口：该页面由 bundle 自行启动（这一页的内联脚本里没有调用 _$xx()）'));
  }
  seen(o1);
  // 挑战页之后页面自己重新打开文档：地址里加了一个毫秒时间戳的参数
  const again = direct ? undefined : docs.filter((x) => !ch || x.time >= ch.time).map((x) => ({ x, ts: msTimestampParam(x.url, x.time) })).find((y) => y.ts && y.x !== ch);
  // 地址里没加时间戳的（etax.chinatax.gov.cn 重新打开的就是原来的地址）：后台记下的、接着的那次加载
  const next = !again && rd?.stage2?.linked ? rd.stage2 : null;
  // 重新打开的这一页的保护脚本（读 $_ts 的外链脚本；挑战页里的挑战 JS、上面没有 412 时列过的不再列）
  const known = new Set([...challengeJs.map((s) => s.url), ...shownGuard]);
  const guard2 = rs.guard.filter((g) => !known.has(g.url)).slice(0, 2);
  // 重新打开文档时带上的、服务器没有用 Set-Cookie 设过的 Cookie：挑战页上的脚本写的
  const written = again ? (again.x.cookies ?? []).filter((c) => !cookieSetBy(c.name).length).map((c) => c.name) : [];
  // ── 第 2 步：挑战 JS 算出配对的 Cookie ──
  kids.push(...step('cookie'));
  const o2 = kids.length;
  // 这次请求带的成对 Cookie：服务器发的（HttpOnly）和页面脚本写的，名字只差最后一个字符
  const httpOnly = r.httpOnlyCookies ?? [];
  const pairs = (r.cookies ?? []).map((c) => ({ c, o: httpOnly.find((n) => n !== c.name && n.length === c.name.length && n.length >= 6 && n.slice(0, -1) === c.name.slice(0, -1)) })).filter((p): p is { c: { name: string; value: string }; o: string } => !!p.o);
  for (const p of pairs.slice(0, 2)) {
    const f: WireField = { where: 'cookie', path: p.c.name, field: p.c.name, value: p.c.value };
    const lc = valueLifecycle(fieldHistory(r, f).cur, []);
    const os = cookieSetBy(p.o).pop();
    kids.push(provHead('ok', 'Cookie', p.o + '（服务器发的' + (os ? '，' + cookieLifeText(os) : '') + '）和 ' + p.c.name + '（页面脚本写的' + (lc.kind === 'per-request' ? '，每个请求都换新值' : '') + '）成对'));
    if (!cookieSetBy(p.c.name).length) kids.push(provEvidence(p.c.name + ' 服务器没有用 Set-Cookie 设过' + (lc.kind === 'per-request' ? '；这次页面加载的 ' + lc.n + ' 个请求带了 ' + lc.n + ' 个不同的值：发每个请求之前都重写了' : '')));
  }
  // 这次请求没带成对的（例如点的是挑战页那一次）：写重新打开页面时带上的、页面脚本写的那几个
  if (!pairs.length && !written.length && pair) {
    const os = cookieSetBy(pair.server).pop();
    kids.push(provHead('ok', 'Cookie', pair.server + '（服务器发的' + (os ? '，' + cookieLifeText(os) : '') + '）和 ' + pair.script + '（页面脚本写的）成对'));
  }
  if (!pairs.length && written.length) kids.push(provHead('ok', '页面脚本写的 Cookie', written.slice(0, 3).join('、') + '（重新打开页面时带上的，服务器没有用 Set-Cookie 设过）'));
  seen(o2);
  // ── 第 3 步：带上这对 Cookie 重新打开页面 ──
  kids.push(...step('again'));
  const o3 = kids.length;
  if (again?.ts) {
    kids.push(provHead('ok', '重新打开文档', shortUrl(again.x.url) + (again.x.status ? '，返回 ' + again.x.status : '')));
    for (const g of guard2) kids.push(scriptHead('这一页的保护脚本', g.url, '读 $_ts 的外链脚本'));
    kids.push(provEvidence('参数 ' + again.ts.name + ' 的值是毫秒时间戳（离发出这个请求 ' + Math.abs(again.ts.delta) + ' 毫秒）'));
  } else if (next) {
    kids.push(provHead('ok', direct ? '下一页' : '重新打开文档', next.via ? shortUrl(next.via[0]) + '，返回 200' : shortUrl(next.doc?.url ?? next.url) + (next.doc?.status ? '，返回 ' + next.doc.status : '')));
    if (!next.via) for (const g of guard2) kids.push(scriptHead('这一页的保护脚本', g.url, '读 $_ts 的外链脚本'));
  }
  // 页面自己又接着打开了别的页（www.189.cn：412 → 200 的壳页 → /web/）
  const via = rd?.stage2?.linked ? rd.stage2.via : undefined;
  if (via) {
    for (const u of [...via.slice(1), rd!.stage2!.doc?.url ?? rd!.stage2!.url]) kids.push(provHead('ok', '接着打开', shortUrl(u) + '，返回 200'));
    if (next) for (const g of guard2) kids.push(scriptHead('这一页的保护脚本', g.url, '读 $_ts 的外链脚本'));
  }
  seen(o3);
  // ── 第 4 步：第二段保护脚本给每个接口请求现算参数 ──
  kids.push(...step('api'));
  const o4 = kids.length;
  const added = riverAdded(r, host);
  if (added.size) {
    kids.push(provHead('ok', '每个请求都加', [...added].map(([n, w]) => n + '（' + w.join('、') + '）').join('、')));
    // 怎么往下看写在这一步的「怎么做」里
    kids.push(provEvidence('这次页面加载里发往 ' + host + ' 的接口请求都带着它，每个请求的值都不同'));
  }
  seen(o4);
  // 复现：看到了挑战页的 HTML 时按这次看到的顺序写（用户整理的流程第 7 节：挑战页 → 挑战 JS → 写 Cookie、重新打开 → 第二份保护脚本 → 每个请求现算）
  // 2026-12-06 用户决定保留这一节，照旧。2026-12-14 用户（截图圈出这一节）：「复现也不要显示了」——照旧写出来，不显示（元素还在，核对脚本照样读得到）
  const repeat: string[] = [];
  if (ch && page && !direct) {
    const w = written.slice(0, 2).join('、');
    repeat.push('请求 ' + ch.url + '：返回 ' + got + '，留下 HTML 和 Set-Cookie 发的 ' + (seed.map((x) => x.name).join('、') || 'Cookie'));
    if (challengeJs.length) repeat.push('用同一个会话下载 HTML 里的挑战 JS（地址从当次的 HTML 里取）');
    repeat.push('在浏览器或补环境里加载这页 HTML' + (challengeJs.length ? ' 和挑战 JS' : '') + (w ? '：' + (challengeJs.length ? '挑战 JS ' : '页面脚本') + '写出 Cookie ' + w : '') + (again?.ts ? (w ? '，' : '：') + '再打开带 ' + again.ts.name + '=<毫秒时间戳> 的地址' : ''));
    if (again?.ts) repeat.push('带上 ' + [...seed.map((x) => x.name), ...written.slice(0, 2)].join('、') + ' 请求这个地址' + (again.x.status ? '，返回 ' + again.x.status : '') + (guard2.length ? '，再加载这一页的保护脚本' : ''));
    if (added.size) repeat.push('之后的接口请求都在这个环境里发出：保护脚本给每个请求现算 ' + [...added.keys()].join('、') + '（每个请求都换，旧值不能再用），用它改过的地址、请求头和 Cookie 去发');
  }
  const repro: HTMLElement[] = [];
  if (repeat.length >= 3) {
    repro.push(provHead('info', '复现', '按这次看到的顺序'));
    repeat.forEach((s, i) => repro.push(provLine('info', (i + 1) + '. ' + s)));
  } else repro.push(provHead('info', '复现', '这些值由保护脚本在页面里现算（每个请求都换），要复现就让保护脚本为每个请求现算（浏览器或补环境执行），取它加上的参数、请求头和 Cookie；记下的旧值不当新请求的值用'));
  for (const e of repro) e.style.display = 'none';
  kids.push(...repro);
  // 2026-12-07 用户（指令 B）：这一轮（412 的 HTML 和返回头、它 r="m" 的外链、种子 Cookie）导出成一个目录，给 iv8 复放
  // 2026-12-09 用户（两段导出那张卡）：一个目录一次导完两段，文件名见 ROUND_FILE
  // 2026-12-14 用户：「再把导出这一轮变成一个按钮放在最后面」（原来是第 1 步里 412 的 HTML 下面一行蓝字）
  // 2026-12-17 用户：「我要如果有瑞数的都要有导出这一轮」：认出是瑞数就有这个按钮。这一页的 HTML 没抓到的（点「连接」之前就打开了），点了说怎么办
  if (reqCatOf(r) === 'xhr' && r.status) void readOpened(r);
  const btn = document.createElement('button');
  btn.className = 'btn btn-sm';
  btn.dataset.role = 'action';
  btn.textContent = '导出这一轮';
  btn.title = got === 412 ? '导出成一个目录：第 1 段 ' + ROUND_FILE.html + '、' + ROUND_FILE.header + '、001_<挑战 JS 的文件名>；第 2 段（同一次页面打开里接着来的 200）'
      + ROUND_FILE.html2 + '、' + ROUND_FILE.header2 + '、它加载的脚本（002_ 起）；索引 ' + ROUND_FILE.meta + '，' + ROUND_FILE.readme + ' 给人看，Cookie 的值单独放在 ' + ROUND_FILE.secret
      + '：python main.py --round <目录>'
    : '导出成一个目录：这一页的 ' + ROUND_FILE.seedHtml + '、' + ROUND_FILE.seedHeader + ' 和它加载的脚本（001_ 是 r="m" 的那个）' + (direct ? '' : '；接着来的 200 的 ' + ROUND_FILE.html2 + '、' + ROUND_FILE.header2 + ' 和它加载的脚本')
      + '；索引 ' + ROUND_FILE.meta + '，' + ROUND_FILE.readme + ' 给人看，Cookie 的值单独放在 ' + ROUND_FILE.secret;
  // 这一节画好之后页面又发了请求的，点的时候再看一次：画的时候可能只有一个，还看不出哪个参数是保护脚本加的
  btn.addEventListener('click', () => {
    const query = [...added, ...riverAdded(r, host)].filter(([, w]) => w.includes(WHERE_LABEL.query)).map(([n]) => n);
    void exportRound(rd, r, [...new Set(query)]);
  });
  const row = document.createElement('div');
  row.className = 'req-prov-line river-export';
  row.appendChild(btn);
  kids.push(row);
  sec.body.append(...kids);
  return sec.box;
}
/**
 * 2026-12-06 用户（同花顺，直接打开接口地址）：「这个插件分析不出来，改进」。服务器先返回 401 的页面，它加载保护脚本、写 Cookie，
 * 再打开同一个地址（这次是 200 的表格）；插件跟着清空了脚本和请求，什么都看不到。
 * 挑战页之后重新打开的文档（challengeBefore，不按网站、脚本的名字认）在详情里写：先后；挑战页加载的脚本（在脚本列表里打开、复制）；
 * 这次请求比挑战页那次多带的、这之间没有哪个返回用 Set-Cookie 设过的 Cookie（挑战页上的脚本写的）；挑战页的 HTML。
 * 认出是瑞数时由「瑞数」一节写，这一节不出
 */
function challengeSection(r: NetworkRequestInfo): HTMLElement | null {
  const c = challengeBefore(r);
  if (!c) return null;
  const { page, req } = c;
  const sec = reqSection('挑战页', '打开这个地址时先返回的那一页：它加载的脚本在页面里执行完，页面重新打开了这个地址');
  const kids: HTMLElement[] = [];
  // 挑战页的返回用 Set-Cookie 发的
  const seed = [...cookieSetters.entries()].filter(([, l]) => l.some((s) => s.document && s.url === page.url && s.status === page.status && s.time >= req.time - 1000 && s.time <= r.time)).map(([n]) => n);
  kids.push(provHead('ok', '挑战页', '打开 ' + shortUrl(page.url) + ' 先返回 ' + page.status + (seed.length ? '（同时用 Set-Cookie 发了 ' + seed.slice(0, 4).join('、') + '）' : '')
    + '，接着页面重新打开' + (r.url === page.url ? '同一个地址' : ' ' + shortUrl(r.url)) + (r.status ? '，这次返回 ' + r.status : '')));
  // 挑战页加载的外链脚本：HTML 里写着的，和返回时存下了源码的（页面脚本插进去的也在这里）
  const urls = [...new Set([...page.facts.scripts.map((s) => s.url), ...[...challengeScripts.values()].filter((s) => s.documentURL === page.url && Math.abs(s.at - page.at) < 120_000).map((s) => s.url)])];
  for (const url of urls.slice(0, 4)) {
    const src = scriptSourceOf(url);
    const h = provHead('ok', '挑战页加载的脚本', url, { hint: src ? src.text.length.toLocaleString() + ' 个字符' + (src.truncated ? '，只存了前面这些' : '') : '没有拿到源码' });
    kids.push(provClick(h, '在「文件」列表里打开它', () => {
      const s = scriptSourceOf(url);
      const sc = scripts.find((x) => x.url === url) ?? (s ? addScript(url, s.text, undefined, shortUrl(url) + '（挑战页加载的）') : null);
      if (sc) { ++pickSeq; selectScript(sc); } else setStatus('没有拿到这个脚本的源码');
    }));
    kids.push(...copyScript(url));
  }
  if (page.facts.inline) kids.push(provLine('info', 'HTML 里还有 ' + page.facts.inline + ' 段内联脚本（在下面的 HTML 里）'));
  // 这次请求比挑战页那次多带的 Cookie，这之间也没有哪个返回用 Set-Cookie 设过：挑战页上的脚本写的
  const had = new Set([...(req.cookies ?? []).map((x) => x.name), ...(req.httpOnlyCookies ?? [])]);
  const written = (r.cookies ?? []).filter((x) => !had.has(x.name) && !cookieSetBy(x.name).some((s) => s.time >= req.time - 1000 && s.time <= r.time + 1000)).map((x) => x.name);
  if (written.length) {
    kids.push(provHead('ok', 'Cookie', written.slice(0, 6).join('、') + ' 是挑战页上的脚本写的（这次请求带上了）'));
    kids.push(provEvidence('依据：挑战页那次请求还没有 ' + written.slice(0, 6).join('、') + '，这之间也没有哪个返回用 Set-Cookie 设过'));
  }
  kids.push(provLine('info', '挑战页返回的 HTML（' + page.html.length.toLocaleString() + ' 个字符' + (page.truncated ? '，只存了前面这些' : '') + '，点开看全部）：'));
  kids.push(bodyBlock(page.html, { plain: true }));
  kids.push(copyLine('复制挑战页的 HTML', () => page.html));
  sec.body.append(...kids);
  return sec.box;
}
/**
 * 请求参数、请求头、Cookie 是谁加的（记录时停在浏览器自带的函数上记到的），和 Cookie 是不是服务器发的。
 * lines：写在「写入位置」前面；why：加密方式写不确定的原因（在 JSVMP 解释器里）；found：有确定的结果（「写入位置 没找到」不再写）
 */
async function nativeFieldLines(r: NetworkRequestInfo, f: WireField, alive: () => boolean): Promise<{ lines: HTMLElement[]; why: HTMLElement[]; found: boolean } | null> {
  const lines: HTMLElement[] = [];
  const why: HTMLElement[] = [];
  let found = false;
  const stack = (c: CallRecordRow, tag: (i: number) => string, strong: (i: number) => boolean, top: number): void => {
    lines.push(provHead('info', '这一次的调用栈', '', { hint: '点一行定位；第 0 帧是' + (c.what === 'cookie' ? '写 document.cookie 的代码' : '调用浏览器自带的 ' + WATCH_TEXT[c.what as CallRecordWatch['what']] + ' 的代码') }));
    c.frames.slice(0, Math.max(6, top + 2)).forEach((fr, i) => lines.push(nativeFrameRow(fr, tag(i), strong(i))));
  };
  const hookedLine = (c: CallRecordRow, fr: CallRecordFrame): string => {
    const names = hookedAs(c, fr);
    const all = (c.hooked ?? []).filter((h) => h.scriptId === fr.scriptId && fr.fn && h.lineNumber === fr.fn.lineNumber && h.columnNumber === fr.fn.columnNumber);
    return '页面把 ' + names.join('、') + ' 换成了自己的函数（' + nativeFrameText({ ...fr, lineNumber: all[0]?.lineNumber ?? fr.lineNumber, columnNumber: all[0]?.columnNumber ?? fr.columnNumber }).replace(/ · .*$/, '') + ' 开始的函数' + (names.length > 1 ? '，这几个是同一段代码造出的函数' : '') + '）';
  };
  if (f.where === 'query') {
    const m = matchQuery(r, f);
    if (m && m.c.kind === 'native') {
      const c = m.c;
      const label = WATCH_TEXT[c.what as CallRecordWatch['what']];
      const hk = m.adder >= 0 ? hookedAs(c, c.frames[m.adder]) : [];
      found = true;
      if (m.adder >= 0) {
        lines.push(provHead('ok', '加上这个参数的位置', hk.length ? '页面换上去的 ' + hk[0] : nativeFrameText(c.frames[m.adder])));
        const caller = c.frames[m.adder + 1];
        lines.push(provLine('ok', (caller ? '调用它的代码（帧 #' + (m.adder + 1) + '，' + nativeFrameText(caller) + '）' : '调用它的代码') + '传的地址里还没有「' + f.field + '」，发出去的请求地址里有'
          + (m.full ? '（帧 #0 调用浏览器自带的 ' + label + ' 时，帧里读到的地址已经带着它）' : '（' + label + ' 的地址在调用时就定了）') + '：'
          + '这个参数是' + (hk.length ? '页面换上去的这个函数' : '帧 #' + m.adder + ' 的函数') + (m.adder > 0 ? '和它调用的函数' : '') + '在调用浏览器自带的 ' + label + ' 之前加的，不是调用它的代码加的'));
        if (hk.length) lines.push(provLine('info', hookedLine(c, c.frames[m.adder])));
      } else {
        lines.push(provHead('ok', '调用浏览器自带的 ' + label + ' 的位置', nativeFrameText(c.frames[0])));
        lines.push(provLine('info', '这一次调用时，帧里读到的地址已经带着「' + f.field + '」'));
      }
      const vm = await vmBelow(c, m.adder > 0 ? m.adder - 1 : 0, alive);
      if (vm === undefined && !alive()) return null;
      if (vm) {
        const t = vmText(c, vm, '把这个参数加进地址、调用 ' + label + ' ');
        why.push(provEvidence(t + '，加密方式核对不了'));
      }
      stack(c, (i) => (i === 0 ? '调用浏览器自带的 ' + label + '（地址里已经有这个参数）' : i === m.adder ? '加上参数' + (hk.length ? '：页面换上去的 ' + hk[0] : '') : i === m.adder + 1 ? '传的地址里还没有这个参数' : i < m.adder ? '加参数的函数里面' : '再往上 #' + i),
        (i) => i === m.adder || (m.adder < 0 && i === 0), m.adder + 1);
    } else if (m) {
      const c = m.c;
      const hk = hookedAs(c, c.frames[0]);
      found = true;
      lines.push(provHead('ok', '加上这个参数的位置', '页面换上去的 ' + (hk[0] ?? 'XMLHttpRequest 方法')));
      lines.push(provLine('ok', '调用它的代码（帧 #1' + (c.frames[1] ? '，' + nativeFrameText(c.frames[1]) : '') + '）传的地址里还没有「' + f.field + '」：这个参数是页面换上去的这个函数（或它调用的函数）加的，不是调用它的代码加的'));
      if (hk.length) lines.push(provLine('info', hookedLine(c, c.frames[0])));
      lines.push(provLine('info', '页面在开始记录之前就换掉了这个方法，浏览器自带的那个这次盯不到：记录着的时候刷新页面，再让页面发一次这个请求，能看到调用浏览器自带的 open 的那一处（在不在 JSVMP 解释器里要看那一处）'));
      stack(c, (i) => (i === 0 ? '页面换上去的函数（刚进入）' : i === 1 ? '传的地址里还没有这个参数' : '再往上 #' + i), (i) => i === 0, 1);
    }
  } else if (f.where === 'header') {
    const m = matchHeader(r, f);
    if (m) {
      const c = m.c;
      const k = m.hookedFrame;
      const at = c.kind === 'hook' ? 1 : 0;
      found = true;
      lines.push(provHead('ok', '设这个请求头的位置', nativeFrameText(c.frames[at] ?? c.frames[0])));
      // 2026-12-06 同花顺：调用处写的实参（this.setRequestHeader(Pn, c) 的 Pn、c，闭包里的也读得到）
      const va = c.args.find((a) => a.arg !== undefined && a.s === f.value);
      const na = c.args.find((a) => a.arg === 0 && a.s !== undefined && a.s.toLowerCase() === f.field.toLowerCase() && !/^["'`]/.test(a.name));
      lines.push(provLine('ok', '帧 #' + at + ' 调用' + (c.kind === 'hook' ? '页面换上去的' : '浏览器自带的') + ' setRequestHeader 设了「' + f.field + '」，'
        + (va ? '调用处写的 ' + (na ? na.name + '（读出来是 "' + na.s + '"）、' : '') + va.name + ' 读出来就是这次请求里的值'
          : m.exact ? '调用栈上读到的值就是这次请求里的值' : '这次请求的 open 之后、发出之前只有这一次设这个请求头（调用栈上没读到值）')));
      // 2026-12-07 用户（gdtv.cn）：「找到后显示“由哪个函数写入、在哪个请求前调用”」
      { const ms = r.time - c.time; lines.push(provLine('info', '在这次请求（' + r.method + ' ' + shortUrl(r.url) + '）发出' + (ms > 0 ? '前 ' + ms + ' 毫秒' : '之前') + '设的')); }
      if (k >= 0) {
        const hk = hookedAs(c, c.frames[k]);
        lines.push(provLine('ok', '这时在页面换上去的 ' + hk.join(' / ') + ' 里（帧 #' + k + '）' + (c.frames[k + 1] ? '：调用它的代码（帧 #' + (k + 1) + '，' + nativeFrameText(c.frames[k + 1]) + '）没有设这个请求头' : '')));
        lines.push(provLine('info', hookedLine(c, c.frames[k])));
      }
      const vm = await vmBelow(c, k > 0 ? k - 1 : at, alive);
      if (vm === undefined && !alive()) return null;
      if (vm) {
        const t = vmText(c, vm, '设这个请求头');
        why.push(provEvidence(t + '，加密方式核对不了'));
      }
      stack(c, (i) => (i === at ? '调用 setRequestHeader 设这个请求头' : i === k ? '页面换上去的 ' + hookedAs(c, c.frames[k]).join(' / ') : i === k + 1 && k >= 0 ? '调用的是换上去的函数' : i < at ? '页面换上去的 setRequestHeader（刚进入）' : '再往上 #' + i),
        (i) => i === at || i === k, Math.max(k + 1, at));
    }
  } else if (f.where === 'cookie') {
    const set = cookieSetBy(f.field);
    const last = set[set.length - 1];
    if (last) {
      found = true;
      lines.push(provHead('ok', 'Cookie 来源', '服务器用 Set-Cookie 发的'));
      lines.push(provEvidence(shortUrl(last.url) + ' 的响应（状态 ' + last.status + '，' + (last.document ? '文档请求' : last.type) + '）用 Set-Cookie 设的' + (set.length > 1 ? '（一共 ' + set.length + ' 个响应设过它）' : '')
        + '，' + cookieLifeText(last) + (last.httpOnly ? '，HttpOnly：页面脚本读不到也改不了' : '，页面脚本也能改写它')));
    }
    const m = matchCookie(r, f);
    if (m) {
      const c = m.c;
      const k = m.hookedFrame;
      found = true;
      lines.push(provHead('ok', '写这个 Cookie 的位置', nativeFrameText(c.frames[0])));
      lines.push(provLine('ok', '页面脚本写了「' + f.field + '」：记录期间停到 ' + m.count + ' 次浏览器自带的 document.cookie 写入（帧 #0 是写它的代码）' + (m.exact ? '，这次请求带的值就是其中一次写的' : '')));
      if (k >= 0) lines.push(provLine('info', '这一次是在页面换上去的 ' + hookedAs(c, c.frames[k]).join(' / ') + ' 里写的（帧 #' + k + '）'));
      const vm = await vmBelow(c, k > 0 ? k - 1 : 0, alive);
      if (vm === undefined && !alive()) return null;
      if (vm) {
        const t = vmText(c, vm, '写这个 Cookie ');
        why.push(provEvidence(t + '，加密方式核对不了'));
      }
      stack(c, (i) => (i === 0 ? '写 document.cookie' : i === k ? '页面换上去的 ' + hookedAs(c, c.frames[k]).join(' / ') : '再往上 #' + i), (i) => i === 0, Math.max(k, 0));
    }
  }
  if (f.where === 'query' || f.where === 'header' || f.where === 'cookie') {
    // 2026-12-06 field-writers-06 复核：412、换掉 XMLHttpRequest 的方法、解释器、成对的 Cookie，自己写的防护也会有；至少要有一个瑞数特有的（页面脚本里的 $_ts.nsd / cd）才写名字
    const mk = riverMarkers(r);
    // 依据和各层（挑战页、成对的 Cookie、每个请求都加的参数）写在请求详情的「瑞数」一节
    const at = riverRound(r)?.page;
    if (mk.all.length >= 2 && mk.specific >= 1 && (!at || hostOf(at.url) === hostOf(r.url))) lines.push(provLine('info', '这些做法与瑞数（River Security）的防护相符：依据和它的各层见这个请求的「瑞数（River Security）」一节'));
  }
  return { lines, why, found };
}

const quoteShort = (s: string): string => JSON.stringify(s.length > 60 ? s.slice(0, 60) + '…' : s);
const fmtAgo = (ms: number): string => (ms < 1000 ? Math.round(ms) + ' 毫秒' : (ms / 1000).toFixed(1) + ' 秒');
/**
 * 一个值原样写在哪。where：「原样写在脚本里（…，点这里定位）」「是服务器生成页面时写进 HTML 的内联脚本里的（… 第 N 行）」这样的一句；
 * excerpt：前后的一小段原文；html：写在页面的 HTML 里（服务器生成页面时写进去的）；code、at：在哪段原文的什么位置（几样写在同一处时合成一段原文）
 */
interface VerbatimPlace { where: string; excerpt: string; html: boolean; code: string; at: number; jump?: () => void }
/** 调用栈经过的脚本，按查找的先后：面板列出的脚本（sc，能定位），或只在调试器里见过的（d：内联、运行时生成的） */
type StackSources = { sc?: Script; d?: DiscoveredScript }[];
/**
 * 一个值是不是原样写在脚本、页面 HTML 里（短的值要带着引号才算）：写在哪。
 * stack：先按给的先后在这些脚本里找。2026-12-06 kugou：签名用的 32 位字面量在 infSign.min.js 的签名函数里，kguser.v2.min.js 里也有一个一样的，
 * 按脚本列表的先后找就写成了 kguser。拆一次调用的消息时传这次调用的调用栈经过的脚本（stackSources），写调用栈上的那一处
 */
async function verbatimPlace(v: string, stack: StackSources = []): Promise<VerbatimPlace | null> {
  if (v.length < 8) return null;
  const inCode = (code: string): number => {
    for (let at = code.indexOf(v); at >= 0; at = code.indexOf(v, at + 1)) {
      if (v.length >= 16 || (/["'`]/.test(code[at - 1] ?? '') && /["'`\\]/.test(code[at + v.length] ?? ''))) return at;
    }
    return -1;
  };
  const around = (code: string, at: number): string => ((at > 40 ? '…' : '') + code.slice(Math.max(0, at - 40), at) + (v.length > 40 ? v.slice(0, 40) + '…' : v) + code.slice(at + v.length, at + v.length + 16)).replace(/\s+/g, ' ');
  const lineOf = (code: string, at: number): number => code.slice(0, at).split('\n').length;
  const inScript = (sc: Script): VerbatimPlace | null => {
    const at = inCode(sc.source);
    if (at < 0) return null;
    const spot = codeSpot(sc, sc.source, at, false);
    return { where: '原样写在脚本里（' + spot.text + '，点这里定位）', excerpt: around(sc.source, at), html: false, code: sc.source, at, jump: spot.jump };
  };
  const inDiscovered = (d: DiscoveredScript): VerbatimPlace | null => {
    if (retiredScriptIds.has(d.scriptId) || typeof d.source !== 'string' || d.source.length > 3_000_000) return null;
    const at = inCode(d.source);
    if (at < 0) return null;
    const inline = !!d.url && (d.startLine > 0 || d.startColumn > 0);
    return { where: inline ? '是' + SERVER_HTML + '的内联脚本里的（' + pageName(d.url) + ' 第 ' + (d.startLine + lineOf(d.source, at)) + ' 行）' : d.url ? '原样写在脚本 ' + shortUrl(d.url) + ' 里' : '原样写在页面运行时生成的一段脚本里', excerpt: around(d.source, at), html: inline, code: d.source, at };
  };
  for (const s of stack) { const hit = s.sc ? inScript(s.sc) : s.d ? inDiscovered(s.d) : null; if (hit) return hit; }
  for (const sc of scripts) { const hit = inScript(sc); if (hit) return hit; }
  for (const d of discoveredScripts.values()) { const hit = inDiscovered(d); if (hit) return hit; }
  for (const d of await pageDocuments()) {
    if (d.live) {
      // 原文读不到，用的是页面现在的 HTML：只认内联脚本、meta 标签，没有原文的行号
      const hit = liveHtmlHit(d.content, inCode);
      if (hit) return { where: '是' + SERVER_HTML + '的' + hit.where + '里的（' + pageName(d.url) + '）', excerpt: around(hit.code, hit.at), html: true, code: hit.code, at: hit.at };
      continue;
    }
    const at = inCode(d.content);
    if (at >= 0) return { where: '是' + SERVER_HTML + '里的（' + pageName(d.url) + ' 第 ' + lineOf(d.content, at) + ' 行）', excerpt: around(d.content, at), html: true, code: d.content, at };
  }
  // 2026-12-06 nhsa：混淆过的脚本把字符串放在字符串数组里（还编了码），原文里找不到；已经有还原视图的，在还原后的代码里找
  for (const sc of scripts) {
    const rec = sc.recovered;
    if (typeof rec !== 'string' || !restoredPosOf.get(sc)) continue;
    const at = inCode(rec);
    if (at < 0) continue;
    const spot = codeSpot(sc, rec, at, true);
    return { where: '写在脚本里（' + spot.text + '，点这里定位）', excerpt: around(rec, at), html: false, code: rec, at, jump: spot.jump };
  }
  return null;
}
/** 同 verbatimPlace，写在哪和原文连成一句 */
async function verbatimSpot(v: string, stack?: StackSources): Promise<{ text: string; jump?: () => void } | null> {
  const p = await verbatimPlace(v, stack);
  return p ? { text: p.where + '：' + p.excerpt, jump: p.jump } : null;
}
/**
 * 一次调用的调用栈经过的脚本，拆它的消息时字面量按这个先后找：从第 1 帧（调用加密函数的那一层，消息多半在这里拼）往外，
 * 第 0 帧（加密函数自己，常在单独的库里）放最后
 */
function stackSources(c: CallRecordRow): StackSources {
  const out: StackSources = [];
  const seen = new Set<string>();
  for (const fr of [...c.frames.slice(1), ...c.frames.slice(0, 1)]) {
    if (seen.has(fr.scriptId)) continue;
    seen.add(fr.scriptId);
    const sc = frameScriptOffset(fr)?.sc;
    const d = discoveredScripts.get(fr.scriptId);
    if (sc) out.push({ sc });
    else if (d) out.push({ d });
  }
  return out;
}

/**
 * 2026-12-06 用户（qccqcc 列表页 GetPageList）：「请求体Content加密方式是没问题，但是iv和key……从HTML里来的，而且刷新一次就会变，插件没有分析出来」。
 * 解出密文之后，参数框里的密钥、IV 原来只写到加密（解密）调用时它在哪个变量里（外层变量、记录到的参数），不写这个值是哪来的、刷新后换不换。
 * 现在对密钥、IV（口令）各看三样，不认网站、变量名：
 *   ① 值原样写在哪：脚本、页面 HTML 的内联脚本、页面的 HTML（verbatimPlace）。代码里的字面量 localHitLines 已经写了行号，
 *      切出来、摘要出来的不是原样的值，这两种不找；
 *   ② 这次请求里有没有字段原样就是它（qccqcc 的 IV 同时作为请求体字段 IV 发出）；
 *   ③ 和刷新前那次页面加载里解同一个接口的同一部分时定下来的是不是同一个（只记在内存里，关掉面板就没了）。
 * ①② 接在参数框那一行后面；原文、刷新前后的比较写在框下面。
 * 「每次打开页面，服务器写进一个新的」只在两样都看到时写：刷新前后不同，而且这次的值原样写在页面的 HTML 里。
 * 只看到刷新前后不同时照实写不同：每个请求都换的密钥（随机生成、RSA 加密后发出去的那种）刷新前后也不同
 */
type ParamRole = '密钥' | 'IV' | '口令';
/** 「主机 接口 哪一部分 密钥/IV」→ 每次页面加载里定下来的值（十六进制）、是哪个请求的 */
const paramLoads = new Map<string, { load: string; req: string; hex: string }[]>();
const hexText = (b: ArrayLike<number>): string => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
/** 密钥、IV 在页面里可能的写法：来源本身的文字（十六进制、Base64 写的就是那段文字）；字节能当文本读的写文本，读不成的写成十六进制 */
function paramTexts(m: CipherHit['key']): string[] {
  const out: string[] = [];
  if (typeof m.source.text === 'string') out.push(m.source.text);
  const t = utf8TextOf(m.bytes);
  if (t !== null && /^[\x20-\x7e]+$/.test(t)) out.push(t);
  else out.push(hexText(m.bytes), hexText(m.bytes).toUpperCase());
  return [...new Set(out)].filter((s) => s.length >= 8);
}
/**
 * lines：刚排好的解密结论（里面有参数框）；r、part：解的是哪个请求的哪一部分（「body Content」「返回内容 (正文)」）；
 * f：解的是请求里的字段时给（刷新前没点过它，就拿刷新前那次页面加载里它的值来解）。
 * 参数框那几行后面接上来历，框下面加原文、刷新前后的比较。返回 false：中途换了请求
 */
async function withParamOrigins(h: CipherHit, lines: HTMLElement[], r: NetworkRequestInfo, part: string, alive: () => boolean, f?: WireField): Promise<boolean> {
  const box = lines.findIndex((x) => x.dataset.role === 'params');
  if (box < 0) return true;
  const rowOf = (role: ParamRole): HTMLElement | null => (Array.from(lines[box].children) as HTMLElement[]).find((x) => x.textContent?.startsWith(role + '：')) ?? null;
  // 和 localHitLines 一样：「，」只在整行连成一句话时用，框里不显示
  const note = (row: HTMLElement, text: string): void => {
    const comma = document.createElement('span');
    comma.className = 'px';
    comma.textContent = '，';
    const more = document.createElement('span');
    more.className = 'pm';
    more.textContent = text;
    (row.querySelector('.pv') ?? row).append(comma, more);
  };
  const roles: [ParamRole, CipherHit['key']][] = [[h.derived ? '口令' : '密钥', h.key]];
  if (h.iv && !h.derived && h.mode && h.mode !== 'ECB') roles.push(['IV', h.iv]);
  const fields = wireFieldsOf(r);
  let host = '';
  try { host = new URL(r.url).host; } catch { /* 不是网址 */ }
  const id = host + ' ' + requestLabel({ method: r.method, url: r.url }) + ' ' + part;
  const quotes: { role: ParamRole; place: VerbatimPlace; len: number }[] = [];
  const changed: ParamRole[] = [];
  const same: ParamRole[] = [];
  const perRequest: ParamRole[] = [];
  /** 这次请求里原样带着它的字段 */
  const twins = new Map<ParamRole, WireField>();
  /** ④ 是另一次记录到的调用的输出：那次调用写在框下面（密钥、IV 出自同一次调用的只写一次） */
  const chains: HTMLElement[] = [];
  const chainSeen = new Set<number>();
  let prevLoads = 0;
  for (const [role, m] of roles) {
    const row = rowOf(role);
    if (!row) continue;
    const s = m.source;
    const texts = role === '口令' ? [s.text ?? ''].filter((x) => x.length >= 8) : paramTexts(m);
    // ① 值原样写在哪
    if (s.at === undefined && !s.derived) {
      for (const t of texts) {
        const place = await verbatimPlace(t);
        if (!alive()) return false;
        if (!place) continue;
        note(row, place.where);
        if (place.jump) provClick(row, '在代码里定位这个值', place.jump);
        quotes.push({ role, place, len: t.length });
        break;
      }
    }
    // ② 这次请求里原样带着它的字段
    const twin = fields.find((g) => texts.includes(g.value));
    if (twin) { note(row, '也原样带在这次请求的' + (FIELD_WHERE[twin.where] ?? '') + twin.path + ' 里'); twins.set(role, twin); }
    // ④ 不是写在哪里的值：是不是另一次记录到的调用的输出（nhsa 的 SM4 密钥是另一次 SM4 加密的输出的前 16 个字符）
    if (s.at === undefined && !s.derived && role !== '口令' && !quotes.some((q) => q.role === role)) {
      const ch = await paramChain(texts, m.bytes, r, alive, chainSeen);
      if (ch === false) return false;
      if (ch) { note(row, ch.note); chains.push(...ch.lines); }
    }
    // ③ 记下这次页面加载里的值，和刷新前的比
    const key = id + ' ' + role;
    const hex = hexText(m.bytes);
    const seen = paramLoads.get(key) ?? [];
    if (!seen.some((x) => x.load === pageLoadId && x.req === r.requestId)) seen.push({ load: pageLoadId, req: r.requestId, hex });
    if (seen.length > 30) seen.splice(0, seen.length - 30);
    paramLoads.delete(key);
    paramLoads.set(key, seen);
    if (paramLoads.size > 300) paramLoads.delete(paramLoads.keys().next().value as string);
    if (seen.some((x) => x.load === pageLoadId && x.hex !== hex)) perRequest.push(role);
    const before = seen.filter((x) => x.load !== pageLoadId);
    if (!before.length) continue;
    prevLoads = Math.max(prevLoads, new Set(before.map((x) => x.load)).size);
    (before.every((x) => x.hex === hex) ? same : changed).push(role);
  }
  // 「密钥、IV 与……」：按框里的先后写，以 IV 结尾时后面空一格
  const names = (list: ParamRole[]): string => {
    const s = roles.map(([role]) => role).filter((role) => list.includes(role));
    return s.join('、') + (s[s.length - 1] === 'IV' ? ' ' : '');
  };
  // ③' 刷新前没解过这个字段：拿刷新前那次页面加载里这个接口带着这个字段的最后一个请求（pastLoads：刷新时留下的请求）。
  //   · 密钥、IV 也原样带在这次请求的别的字段里（qccqcc 的 IV 是请求体字段 IV）：直接比那个请求里的这个字段；
  //   · 再用这次的密钥（IV 换了的话用那个请求里的 IV）在本地解那个请求里这个字段的值：解得开就是同一把密钥；
  //     CBC 从第二个分组起解得开、开头一个分组不对：IV 换了；解不开：密钥换了。
  // 解不开时说得出是密钥换了的：IV 是对的（那个请求里的 IV、和这次相同的 IV）、没有 IV（ECB、RC4）、IV 有固定的规则（全 0、与密钥相同、带在密文开头），
  // 或者 CBC、明文是文本、有三个分组以上（第二个分组起与 IV 无关）。别的（CTR、GCM……）只能说密钥、IV 至少换了一个
  let either = false;
  const open = roles.map(([role]) => role).filter((role) => !same.includes(role) && !changed.includes(role));
  if (f && !h.derived && open.length) {
    const label = requestLabel({ method: r.method, url: r.url });
    const prev = [...pastLoads].reverse().map((l) => l.filter((x) => requestLabel({ method: x.method, url: x.url }) === label && sameFieldIn(x, r, f).length > 0)).find((l) => l.length);
    const px = prev?.[prev.length - 1];
    const pv = px ? sameFieldIn(px, r, f)[0] : undefined;
    if (px && pv !== undefined) {
      const n0 = same.length + changed.length;
      let prevIv: string | null = null;
      for (const role of open) {
        const t = twins.get(role);
        const was = t ? sameFieldIn(px, r, t)[0] : undefined;
        if (!t || was === undefined) continue;
        (was === t.value ? same : changed).push(role);
        if (role === 'IV' && was !== t.value) prevIv = was;
      }
      const left = open.filter((role) => !same.includes(role) && !changed.includes(role));
      // 密文一个字符不差：密钥、IV（和明文）都没换（换了密钥还得出同一段密文的可能小到不用考虑）
      if (pv === f.value) same.push(...left);
      else if (left.includes('密钥')) {
        const ivRight = (!h.iv && !h.ivUnknown) || prevIv !== null || same.includes('IV');
        const sources: SecretSource[] = [{ from: '这次的密钥', bytes: h.key.bytes, near: true },
          ...(prevIv !== null ? [{ from: '刷新前的 IV', text: prevIv, near: true }] : h.iv ? [{ from: '这次的 IV', bytes: h.iv.bytes, near: true }] : [])];
        const cr = await localTry<CipherResult>({ job: 'cipher', value: pv, sources, maxMs: 1500 }, 'field', '加密方式核对：用这次的密钥解刷新前的值出错');
        if (!alive()) return false;
        if (cr) {
          const got = cr.hit;
          const sameKey = !!got && hexText(got.key.bytes) === hexText(h.key.bytes);
          const blocks = (valueShape(pv).bytes?.length ?? 0) / (h.algo === 'AES' || h.algo === 'SM4' ? 16 : 8);
          const keyTells = ivRight || (h.mode === 'CBC' && h.text !== null && !h.compressed && blocks >= 3);
          if (sameKey) same.push('密钥');
          else if (!got && keyTells) changed.push('密钥');
          if (left.includes('IV') && got && sameKey && h.iv) {
            if (got.iv && hexText(got.iv.bytes) === hexText(h.iv.bytes) && !got.ivLikely) same.push('IV');
            else if (got.ivUnknown) changed.push('IV');
          }
          either = !got && !keyTells;
        }
      }
      if (same.length + changed.length > n0 || either) prevLoads = Math.max(prevLoads, 1);
    }
  }
  const extra: HTMLElement[] = [...chains];
  // 原文：写在同一处的（qccqcc 的密钥、IV 在同一行里）只写一次，从第一样前面截到最后一样后面
  const places = [...new Set(quotes.map((q) => q.place.where))];
  for (const w of places) {
    const qs = quotes.filter((q) => q.place.where === w);
    const p = qs[0].place;
    const start = Math.min(...qs.map((q) => q.place.at));
    const end = Math.max(...qs.map((q) => q.place.at + q.len));
    const excerpt = qs.length > 1 && qs.every((q) => q.place.code === p.code) && end - start <= 240
      ? ((start > 40 ? '…' : '') + p.code.slice(Math.max(0, start - 40), end + 16) + (end + 16 < p.code.length ? '…' : '')).replace(/\s+/g, ' ')
      : p.excerpt;
    extra.push(provLine('info', (places.length > 1 ? qs.map((q) => q.role).join('、') + ' 的' : '') + '原文：' + excerpt));
  }
  const inHtml = (role: ParamRole): boolean => quotes.some((q) => q.role === role && q.place.html);
  if (changed.length) {
    extra.push(provLine('info', '刷新前那次页面加载里的' + names(changed) + '与这次的不同' + (same.length ? '，' + names(same) + '相同' : '')
      + (!perRequest.length && changed.every(inHtml) ? '：是服务器生成页面时写进 HTML 的，每次打开页面换一个' : '')));
  } else if (same.length) {
    extra.push(provLine('info', names(same) + '与刷新前' + (prevLoads > 1 ? '的 ' + prevLoads + ' 次' : '那次') + '页面加载里的相同：刷新页面不换'));
  } else if (either) {
    extra.push(provLine('info', '刷新前那次页面加载里的' + names(open) + '至少有一个与这次的不同'));
  } else if (roles.some(([role]) => inHtml(role))) {
    extra.push(provEvidence('重新打开页面，服务器可能写进一个新的：刷新后再看一次，这里会写明换没换'));
  }
  if (perRequest.length) extra.push(provLine('info', '同一次页面加载里，另一个请求用的' + names(perRequest) + '与这个不同'));
  lines.splice(box + 1, 0, ...extra);
  return true;
}
/**
 * ④ 密钥、IV 不是写在哪里的值时：是不是另一次记录到的调用的输出（整个或一段，core/param-chain.ts）。
 * 2026-12-06 用户（国家医保局 nhsa 的 queryFixedHospital）：「你去看看插件能不能分析出来…如果插件不能分析请改进，记住我要的是所有网站都能分析」。
 * 那里 encData 的 SM4 密钥 "C3AE5873D08418DA" 是页面先用 SM4-ECB 加密一个写在脚本里的字符串（密钥是请求体字段 appCode 的前 16 个字符），
 * 输出写成十六进制取前 16 个字符；原来参数框里只写到「记录到的变量 …」。
 * 找到那次调用后在本地重算它：输出是密文的，拿它记录到的变量当密钥解（解得开就知道哪个是密钥、明文是什么）；是摘要的，拿变量重算。
 * note 接在参数框那一行后面；lines 写在框下面：那次调用（点了定位）、它的密钥和消息各是什么、从哪来的——这次请求里的字段或其中一段、
 * 写在脚本或页面里的值、又是更早一次调用的输出（再往前追一层）。seen：已经写过的调用（密钥、IV 出自同一次的只写一次）。
 * null：不是记录到的调用的输出；false：用户已经点了别的
 */
async function paramChain(texts: string[], bytes: Uint8Array, r: NetworkRequestInfo, alive: () => boolean, seen: Set<number>, depth = 0): Promise<{ note: string; lines: HTMLElement[] } | null | false> {
  const usable = cryptoCalls.filter((c) => c.ret && (typeof c.ret.s === 'string' || (typeof c.ret.h === 'string' && !c.ret.big)));
  if (!usable.length) return null;
  // 发这次请求之前的在前（离得最近的最先），之后的排在后面
  const before = usable.filter((c) => c.time <= r.time + 300).sort((a, b) => b.time - a.time || b.seq - a.seq);
  const after = usable.filter((c) => c.time > r.time + 300).sort((a, b) => a.time - b.time || a.seq - b.seq);
  const piece = pieceOfReturn({ texts, bytes }, [...before, ...after].map((c) => ({ id: c.seq, ret: c.ret })));
  if (!piece) return null;
  const c = usable.find((x) => x.seq === piece.id)!;
  const ret = c.ret!;
  const retText = typeof ret.s === 'string' ? ret.s : ret.h!;
  const shape = valueShape(retText);
  const fromOf = (a: CallValue): string => '变量 ' + a.name + (a.frame > 0 ? '（往上第 ' + a.frame + ' 帧）' : '');
  const bytesOfArg = (a: CallValue): Uint8Array => (a.s !== undefined ? new TextEncoder().encode(a.s) : Uint8Array.from((a.h!.match(/../g) ?? []).map((x) => parseInt(x, 16))));
  /** 那次调用的输入：密钥、IV、明文（消息） */
  const inputs: { role: string; bytes: Uint8Array; text: string | null }[] = [];
  let what = '';
  let cipher = false;
  // 输出是密文：记录到的变量当密钥在本地解
  const sources: SecretSource[] = c.args.filter((a) => (a.s ?? a.h ?? '').length >= 1 && (a.s ?? a.h ?? '').length <= 4096)
    .map((a) => (a.s !== undefined ? { from: fromOf(a), text: a.s, near: true } : { from: fromOf(a), bytes: bytesOfArg(a), near: true }));
  if (sources.length && shape.bytes && shape.bytes.length >= 8) {
    const cr = await localTry<CipherResult>({ job: 'cipher', value: retText, sources, maxMs: 1500 }, 'field', '密钥的来历：重算那次加密出错');
    if (!alive()) return false;
    const h = cr?.hit;
    if (h && !h.ivUnknown && !h.derived) {
      what = cipherName(h) + ' 加密';
      cipher = true;
      inputs.push({ role: '密钥', bytes: h.key.bytes, text: null });
      if (h.iv) inputs.push({ role: 'IV', bytes: h.iv.bytes, text: null });
      inputs.push({ role: '明文', bytes: h.plain, text: h.text });
    }
  }
  // 输出是摘要：拿记录到的变量重算
  if (!what && shape.bytes) {
    const search = await localTry<CallSearch>({ job: 'match-calls', value: retText, calls: [{ id: c.seq, args: c.args }], findings: [], maxMs: 1500, slice: false }, 'field', '密钥的来历：重算那次摘要出错');
    if (!alive()) return false;
    const m = search?.matches.find((x) => x.how === 'recomputed');
    if (m) {
      what = (m.hmac ? 'HMAC-' : '') + m.kind;
      const ka = m.key !== undefined ? c.args[m.key] : undefined;
      const ma = m.msg !== undefined ? c.args[m.msg] : undefined;
      if (ka) inputs.push({ role: '密钥', bytes: bytesOfArg(ka), text: ka.s ?? null });
      if (ma) inputs.push({ role: '消息', bytes: bytesOfArg(ma), text: ma.s ?? null });
    }
  }
  // 「是另一次 SM4-ECB 加密的输出的第 1～16 个字符」「是 MD5 的输出……」「是函数 getKey 的输出」
  const head = cipher ? '另一次 ' + what : what ? ' ' + what + ' ' : c.label + (/[A-Za-z0-9]$/.test(c.label) ? ' ' : '');
  const note = '是' + head + '的' + pieceText(piece);
  if (seen.has(c.seq)) return { note, lines: [] };
  seen.add(c.seq);
  const lines: HTMLElement[] = [];
  // 请求的时间和记录的时间不是同一个钟：差不到 300 毫秒的写「发这次请求时」，不写「之前 0 毫秒」
  const dt = r.time - c.time;
  const when = dt >= 300 ? '发这次请求之前 ' + fmtAgo(dt) : dt > -300 ? '发这次请求时' : '发这次请求之后 ' + fmtAgo(-dt);
  const fr = chainFrame(c, texts, bytes);
  const title = '那次' + (what ? ' ' + what : '调用') + '：' + c.label + '，' + when + (fr ? '（点这里定位）' : '');
  lines.push(fr ? provLink('info', title, '在代码里定位这次调用', () => jumpToFrame(fr)) : provLine('info', title));
  const whose = cipher ? '那次加密的' : what ? '那次 ' + what + ' 的' : '';
  for (const x of inputs) {
    const lab = bytesLabelText(x.bytes);
    // 明文是文本时写文本；密钥、IV 能读的写文字，读不了的写十六进制
    const shown = x.text !== null && x.text.length ? x.text : lab.text;
    const isHex = !(x.text !== null && x.text.length) && lab.hex;
    const where = await valueOrigin(shown, x.bytes, r, alive, seen, depth);
    if (where === false) return false;
    const text = whose + x.role + ' ' + (isHex ? '（十六进制）' + (shown.length > 64 ? shown.slice(0, 64) + '…' : shown) : quoteShort(shown)) + (where ? '：' + where.text : '');
    lines.push(where?.jump ? provLink('info', text, '在代码里定位这个值', where.jump) : provLine('info', text));
    if (where?.more) lines.push(...where.more);
  }
  return { note, lines };
}
/**
 * 那次调用的一个输入从哪来：这次请求里的字段（或其中一段）、写在脚本或页面里（verbatimPlace）、又是更早一次调用的输出（只再往前追一层）。
 * null：看不出来（不写）；false：用户已经点了别的
 */
async function valueOrigin(text: string, bytes: Uint8Array, r: NetworkRequestInfo, alive: () => boolean, seen: Set<number>, depth: number): Promise<{ text: string; jump?: () => void; more?: HTMLElement[] } | null | false> {
  for (const g of wireFieldsOf(r)) {
    const p = textPiece(g.value, text);
    if (p) return { text: '是这次请求的' + (FIELD_WHERE[g.where] ?? '') + g.path + (p.from === 0 && p.to === p.of ? '' : ' 的第 ' + (p.from + 1) + '～' + p.to + ' 个字符') };
  }
  const place = text.length >= 8 ? await verbatimPlace(text) : null;
  if (!alive()) return false;
  if (place) return { text: place.where, ...(place.jump ? { jump: place.jump } : {}) };
  if (depth >= 1) return null;
  const hex = hexText(bytes);
  const ch = await paramChain([...new Set([text, hex, hex.toUpperCase()])], bytes, r, alive, seen, depth + 1);
  if (ch === false) return false;
  return ch ? { text: ch.note, more: ch.lines } : null;
}
/**
 * 定位一次调用：调用栈上从加密函数往外，和用这个值的那次调用（参数里有这个值、时间离得最近的）开始不同的那一帧——
 * 两次都经过同一个加密函数、同一个包装函数时，从这一帧起才是各走各的（nhsa：派生密钥的那一处）。找不到用它的调用时，取调用加密函数的那一帧
 */
function chainFrame(c: CallRecordRow, texts: string[], bytes: Uint8Array): CallRecordFrame | null {
  if (!c.frames.length) return null;
  const hex = hexText(bytes);
  const users = cryptoCalls.filter((x) => x !== c && x.args.some((a) => (a.h !== undefined && a.h.toLowerCase() === hex) || (a.s !== undefined && texts.includes(a.s))));
  const user = users.sort((a, b) => Math.abs(a.time - c.time) - Math.abs(b.time - c.time))[0];
  const same = (a: CallRecordFrame, b: CallRecordFrame): boolean => a.scriptId === b.scriptId && a.lineNumber === b.lineNumber && a.columnNumber === b.columnNumber;
  let k = 0;
  if (user) while (k < c.frames.length && k < user.frames.length && same(c.frames[k], user.frames[k])) k++;
  return c.frames[Math.min(Math.max(1, k), c.frames.length - 1)];
}
/** 左侧列表里的脚本叫什么：没有地址的（eval、new Function 生成的）写明，不留空 */
const scriptLabel = (sc: Script): string => sc.url ? shortUrl(sc.url) + (isInlineScript(sc) ? '（内联脚本）' : '')
  : (sc.scriptId ? 'VM' + sc.scriptId + '（eval 之类生成的，' : '没有地址的脚本（eval 之类生成的，') + sc.source.length.toLocaleString() + ' 个字符）';
/** 记录到的一帧在哪：脚本、行（有还原视图的写还原后的行；压成一行的脚本写第几列）、函数名，和那一行的代码 */
function frameSpot(fr: CallRecordFrame): { text: string; code: string | null } {
  const fn = fr.functionName || '(匿名函数)';
  const at = frameScriptOffset(fr);
  // 2026-12-06 spa14：WASM 函数的帧：列号是模块里的字节位置，按 DevTools 的写法写成十六进制（Wasm.wasm 0xda）
  if (!at && /.wasm(?:[?#]|$)|^wasm:/i.test(fr.url)) return { text: shortUrl(fr.url) + ' 0x' + fr.columnNumber.toString(16) + ' · ' + fn, code: null };
  if (!at) return { text: (fr.url ? shortUrl(fr.url) : '没有地址的脚本') + ' 第 ' + (fr.lineNumber + 1) + ' 行 · ' + fn, code: null };
  const sc = at.sc;
  const pm = restoredPosOf.get(sc);
  const rec = typeof sc.recovered === 'string' && pm ? sc.recovered : null;
  const g = rec !== null ? mapRange(pm!, 'input-to-gen', at.offset, at.offset + 1, rec)?.start ?? -1 : -1;
  if (rec !== null && g >= 0) {
    let line = 1;
    for (let i = rec.indexOf('\n'); i >= 0 && i < g; i = rec.indexOf('\n', i + 1)) line++;
    const ls = rec.lastIndexOf('\n', g - 1) + 1;
    const le = rec.indexOf('\n', g);
    return { text: scriptLabel(sc) + ' 还原后第 ' + line + ' 行 · ' + fn, code: rec.slice(ls, le < 0 ? rec.length : le).trim().slice(0, 240) };
  }
  const starts = lineStartsOfScript(sc);
  const ln = lineForOffset(starts, at.offset);
  const ls = ln >= 0 ? starts[ln] : 0;
  const le = ln >= 0 && ln + 1 < starts.length ? starts[ln + 1] : sc.source.length;
  // 内联脚本的行号按页面（2026-12-15：内联脚本现在也会进列表；和写入位置那几行、「源代码」面板里 HTML 的行号一样）
  return { text: scriptLabel(sc) + ' 第 ' + pageLine(sc, ln + 1) + ' 行' + (le - ls > 500 ? '第 ' + (at.offset - ls + 1) + ' 列' : '') + ' · ' + fn, code: sc.source.slice(at.offset, at.offset + 160).replace(/\s+/g, ' ') };
}
const jumpToFrame = (fr: CallRecordFrame): void => {
  void jumpToFunction({ scriptId: fr.scriptId, lineNumber: fr.lineNumber, columnNumber: fr.columnNumber }, true).then((why) => { if (why) setStatus('定位：' + why); });
};
/** 记录到的一帧：在哪、那一行的代码；点了在代码里定位 */
function callFrameRow(fr: CallRecordFrame, tag: string, strong: boolean): HTMLElement {
  const row = document.createElement('div');
  row.className = 'req-writer' + (strong ? ' role-last' : '');
  const tg = document.createElement('span');
  tg.className = 'req-tag' + (strong ? '' : ' lib');
  tg.textContent = tag;
  const loc = document.createElement('span');
  loc.className = 'req-loc';
  const spot = frameSpot(fr);
  loc.textContent = spot.text;
  if (spot.code === null) {
    row.append(tg, loc);
    row.style.cursor = 'default';
    return row;
  }
  const code = document.createElement('code');
  code.className = 'req-writer-code';
  code.textContent = spot.code;
  row.append(tg, loc, code);
  row.title = '在代码里定位这一行';
  row.addEventListener('click', () => jumpToFrame(fr));
  const at = frameScriptOffset(fr);
  if (at) { prefetchFormat([at.sc]); prefetchRowView(at.sc, strong); }
  return row;
}
/** 一个值最早出现在哪一帧：从读到它的那一帧往上，局部变量里还有它的最外面一帧。null：读过的几帧里都有（更上面的没读，定不了） */
function outermostHolder(c: CallRecordRow, a: CallValue): { frame: number; names: string[] } | null {
  const same = (x: CallValue): boolean => (a.s !== undefined ? x.s === a.s : x.h !== undefined && x.h === a.h);
  const read = c.read ?? 1;
  let k = a.frame;
  while (k + 1 < read && c.args.some((x) => x.frame === k + 1 && same(x))) k++;
  if (k + 1 >= read && k + 1 < c.frames.length) return null;
  return { frame: k, names: c.args.filter((x) => x.frame === k && same(x)).map((x) => x.name.split('.')[0]) };
}
/**
 * 2026-12-18 用户（观鸟记录 birdreport 的 sign：加密位置标到了 jQuery 的 ajax 上，调用 MD5 的是下面一行网站自己的 beforeSend）：
 * outermostHolder 读到的几帧都拿着这个值、再往外的没读（按写法挑出的函数只读两帧，往上找到的函数只读自己那一帧）时，接着往外认：
 *  - 同一条调用栈上别的记录读到的帧照着用：c 在它执行期间发生、它的调用栈是 c 的外面几帧的（往上找到的函数），或者它在 c 执行期间发生、调用栈经过 c 的
 *  - 没人读的帧夹在两个拿着这个值的帧中间：是一层层传下来的
 *  - 再往外谁都没读的那一帧：看它调用里面那个函数的那一行交过去的是什么（call-pass.ts）：没改过的自己的参数，接着往外；函数里的变量，是在这个函数里给出的；现拼的式子，是在这一行给出的
 * 返回同 outermostHolder；看不出来的 null（照旧按库的边界标）；用户已经点了别的字段 undefined
 */
/**
 * 2026-12-18（8e 第二轮反例，种子 102 #205：L1 在循环里 x = x + i 以后才往下交，往外追到了 go 的 y，标成 go「在这个函数里」）：
 * 一帧（at）里拿着这个值的参数 name，到它往下调用为止一定没改过（param-same 是 same）才能顺着它往外追。第 0 帧是进函数时读的，不用看
 */
async function sameParam(at: NonNullable<ReturnType<typeof frameScriptOffset>>, name: string, owner: LocalOwner, word: string): Promise<boolean> {
  const r = await localTry<('same' | 'changed' | 'unknown')[]>({ job: 'param-same', code: at.sc.source, items: [{ at: at.offset, name }] }, owner, word + '位置：看参数改过没有出错');
  return r?.[0] === 'same';
}
async function holderBeyond(c: CallRecordRow, a: CallValue, owner: LocalOwner, word: string, alive: () => boolean): Promise<{ frame: number; names: string[] } | null | undefined> {
  const same = (x: CallValue): boolean => (a.s !== undefined ? x.s === a.s : x.h !== undefined && x.h === a.h);
  const read = c.read ?? 1;
  /** 每一帧读到的值：c 自己读的、同一条调用栈上别的记录读的；谁都没读的帧没有 */
  const seen = new Map<number, CallValue[]>();
  for (let j = 0; j < Math.min(read, c.frames.length); j++) seen.set(j, c.args.filter((x) => x.frame === j));
  for (const o of cryptoCalls) {
    if (o === c || !o.frames.length) continue;
    // o 的第 j 帧是 c 的第 j + shift 帧
    let shift: number | null = null;
    if (nestedIn(c, o)) { const d = frameOfCall(c, o, 1); if (d > 0) shift = d; }
    else if (nestedIn(o, c)) { const e = frameOfCall(o, c, 1); if (e > 0) shift = -e; }
    if (shift === null) continue;
    for (let j = Math.max(0, -shift); j < (o.read ?? 1) && j < o.frames.length; j++) {
      const at = j + shift;
      if (at < read || at >= c.frames.length) continue;
      const l = seen.get(at) ?? [];
      l.push(...o.args.filter((x) => x.frame === j).map((x) => ({ ...x, frame: at })));
      seen.set(at, l);
    }
  }
  const holds = (j: number): boolean | undefined => { const l = seen.get(j); return l ? l.some(same) : undefined; };
  const namesAt = (j: number): string[] => (seen.get(j) ?? []).filter(same).map((x) => x.name.split('.')[0]);
  let k = a.frame;
  while (k + 1 < c.frames.length) {
    const h = holds(k + 1);
    if (h === true) { k++; continue; }
    if (h === false) {
      const aK = frameScriptOffset(c.frames[k]), aN = frameScriptOffset(c.frames[k + 1]);
      if (!aK || aK.sc.source.length > ONE_SCRIPT_MAX) return null;
      const pk = (await localTry<(string[] | null)[]>({ job: 'fn-params', code: aK.sc.source, offsets: [aK.offset] }, owner, word + '位置：看参数出错'))?.[0] ?? null;
      if (!alive()) return undefined;
      if (!pk) return null;
      const ix = namesAt(k).map((n) => pk.indexOf(n)).find((i) => i >= 0);
      if (ix === undefined) break;
      // 参数在这一帧往下调用之前可能改过：停在这一帧，交给 callStackRows 按 param-same 认
      if (k >= 1) { const ok = await sameParam(aK, pk[ix], owner, word); if (!alive()) return undefined; if (!ok) break; }
      if (!aN || aN.sc.source.length > ONE_SCRIPT_MAX) return null;
      const ps2 = (await localTry<({ kind: string } | null)[]>({ job: 'call-pass', code: aN.sc.source, items: [{ at: aN.offset, index: ix }] }, owner, word + '位置：看调用的实参出错'))?.[0] ?? null;
      if (!alive()) return undefined;
      // 闭包、全局、对象的属性里的（读不到）：看不出来；现拼的、看不出是哪个实参的（展开、apply、回调）照旧停在这里
      if (ps2?.kind === 'made') return { frame: k + 1, names: [] };
      if (ps2 === null || ps2.kind === 'expr') break;
      return null;
    }
    let j = k + 2;
    while (j < c.frames.length && holds(j) === undefined) j++;
    if (j < c.frames.length && holds(j) === true) { k = j; continue; }
    const atK = frameScriptOffset(c.frames[k]), atN = frameScriptOffset(c.frames[k + 1]);
    if (!atK || !atN || atK.sc.source.length > ONE_SCRIPT_MAX || atN.sc.source.length > ONE_SCRIPT_MAX) return null;
    const ps = (await localTry<(string[] | null)[]>({ job: 'fn-params', code: atK.sc.source, offsets: [atK.offset] }, owner, word + '位置：看 ' + shortUrl(atK.sc.url) + ' 里函数的参数出错'))?.[0] ?? null;
    if (!alive()) return undefined;
    if (!ps) return null;
    const index = namesAt(k).map((n) => ps.indexOf(n)).find((i) => i >= 0);
    // 第 k 帧拿着它的是函数里的变量：在那个函数里给出的（调用的地方按「不是参数」标在第 k 帧）
    if (index === undefined) break;
    if (k >= 1) { const ok = await sameParam(atK, ps[index], owner, word); if (!alive()) return undefined; if (!ok) break; }
    const pass = (await localTry<({ kind: 'param' | 'local'; name: string } | { kind: 'expr' } | { kind: 'outer' } | { kind: 'made' } | null)[]>({ job: 'call-pass', code: atN.sc.source, items: [{ at: atN.offset, index }] }, owner, word + '位置：看 ' + shortUrl(atN.sc.url) + ' 里调用的实参出错'))?.[0] ?? null;
    if (!alive()) return undefined;
    if (!pass || pass.kind === 'outer') return null;
    if (pass.kind === 'param') { k++; seen.set(k, [{ ...a, name: pass.name, frame: k }]); continue; }
    if (pass.kind === 'local') return { frame: k + 1, names: [pass.name] };
    if (pass.kind === 'made') return { frame: k + 1, names: [] };
    break;
  }
  return { frame: k, names: namesAt(k) };
}
/** o（c 执行时也在执行的一次记录）是 c 的调用栈里从 from 往外的哪一帧：那一帧的函数就是 o 的函数（同一个脚本、同一个名字），再往外的调用者都与 o 记到的相同 */
function frameOfCall(c: CallRecordRow, o: CallRecordRow, from: number): number {
  const o0 = o.frames[0];
  if (!o0) return -1;
  const same = (a: CallRecordFrame, b: CallRecordFrame): boolean => a.scriptId === b.scriptId && a.lineNumber === b.lineNumber && a.columnNumber === b.columnNumber;
  for (let d = from; d < c.frames.length; d++) {
    const fr = c.frames[d];
    if (fr.scriptId !== o0.scriptId || fr.functionName !== o0.functionName) continue;
    // 两边记到的调用栈都只到前 12 帧：两边都有的那几帧要相同
    const n = Math.min(o.frames.length - 1, c.frames.length - d - 1);
    let ok = true;
    for (let k = 1; k <= n && ok; k++) ok = same(o.frames[k], c.frames[d + k]);
    if (ok) return d;
  }
  return -1;
}
/**
 * 2026-12-05 用户（qccqcc 搜索页的 Content）：「插件说加密位置：combo?font&config&encrypt… 还原后第 2778 行 · encrypt」，
 * 加密函数其实是页面的 _0x5c446b。记录到的是 CryptoJS 里按名字认出的 encrypt（SerializableCipher.encrypt），调用它的那一帧是
 * CryptoJS 的 AES.encrypt（也认出了、也返回这个值），_0x5c446b 在再往外一帧——原来按名字认出的函数都当成页面自己的，标了调用它的那一帧（还在库里）。
 * 这里数出 c 外面有几帧是这样一层层把同一个值传出来的加密函数：调用栈上从第 1 帧往外，各自是一次也返回了这个值、c 是在它执行期间
 * 发生的记录（outer，由里到外），并且不是往里追的页面函数（往里追的是页面自己写的：调用它的那一行就是加密位置；从里面的函数往上找到的也是，见 up）。
 * 中间夹着没记录的帧的，那几帧要和 c 在同一个脚本里（库里的内部函数）。加密位置在这几帧外面
 */
function libraryLayers(c: CallRecordRow, outer: CallRecordRow[]): number {
  if (c.kind === 'traced' || c.up || !c.frames[0]) return 0;
  let at = 0;
  for (const o of outer) {
    if (o.kind === 'traced' || o.up) break;
    const d = frameOfCall(c, o, at + 1);
    if (d < 0 || c.frames.slice(at + 1, d).some((fr) => fr.scriptId !== c.frames[0].scriptId)) break;
    at = d;
  }
  return at;
}
/**
 * 一次记录到的调用的调用栈，标出加密位置：消息、密钥是在哪一帧给出的——再往上的帧里已经没有这个值的那一层
 * （它在那一帧是参数：是调用它的那一行现拼的；不是参数：是那个函数里自己算的）。定不了时标第一个不在加密函数那个脚本里的帧。
 * through：c 外面有几帧是库里一层层把同一个值传出来的加密函数（libraryLayers）：这几帧都还在加密库里，加密位置在它们外面那一帧，不标在它们上面。
 * place：标出来的那一帧（标了几帧的取第一个——消息那一帧）；记录里没有调用栈时没有。
 * at（2026-12-17，返回内容的解密）：标在哪一帧、叫什么已经定了的。
 * 返回 null：用户已经点了别的字段
 */
interface StackMark { index: number; name: string; title: string; /** 第 0 帧是什么函数 */ self: string; /** 标着的那一行做了什么 */ here: string }
async function callStackRows(c: CallRecordRow, marks: { what: string; verb: string; value: CallValue }[], alive: () => boolean, produced = false, word: '加密' | '解密' = '加密', owner: LocalOwner = 'field', through = 0, at?: StackMark): Promise<{ rows: HTMLElement[]; place: CallRecordFrame | null } | null> {
  const out: HTMLElement[] = [];
  const first = c.frames[0];
  if (!first) return { rows: out, place: null };
  if (at) {
    out.push(provHead('info', at.title, '', { hint: '点一行在代码里定位' }));
    c.frames.slice(0, Math.max(10, at.index + 2)).forEach((fr, i) => out.push(callFrameRow(fr, i === at.index ? at.name + '：' + at.here : i === 0 ? at.self : i < at.index ? at.self.replace(/函数$/, '') + '库里的外层' : '再往上 #' + i, i === at.index)));
    return { rows: out, place: c.frames[at.index] ?? null };
  }
  const made: { what: string; verb: string; frame: number; inside: boolean }[] = [];
  for (const m of marks) {
    // 2026-12-16：返回时才读到的、它自己的变量：就是在这个函数里给出的，标准算法也是在它里面调用的。可能改过的参数定不了是哪里给出的
    if (m.value.local) { if (m.value.local === 'own' && !through) made.push({ what: m.what, verb: m.verb, frame: 0, inside: true }); continue; }
    let h = outermostHolder(c, m.value);
    // 2026-12-18 8e 的反例：读到的下一帧里没有这个值时，那一行交过去的不是现拼的（取属性、闭包、全局的名字、自己的变量、参数）就说不准是那一行拼的：不标，退回按库的边界
    if (h && h.frame + 1 < c.frames.length && h.frame + 1 < (c.read ?? 1)) {
      const aK = frameScriptOffset(c.frames[h.frame]), aN = frameScriptOffset(c.frames[h.frame + 1]);
      const pk = aK && aK.sc.source.length <= ONE_SCRIPT_MAX ? (await localTry<(string[] | null)[]>({ job: 'fn-params', code: aK.sc.source, offsets: [aK.offset] }, owner, word + '位置：看参数出错'))?.[0] ?? null : null;
      if (!alive()) return null;
      const ix = pk ? h.names.map((n) => pk.indexOf(n)).find((i) => i >= 0) : undefined;
      // 参数在这一帧往下调用之前可能改过：不看外面那一行，交给下面按 param-same 认
      let keep = ix !== undefined;
      if (keep && h.frame >= 1 && aK && pk) { keep = await sameParam(aK, pk[ix!], owner, word); if (!alive()) return null; }
      if (keep && ix !== undefined && aN && aN.sc.source.length <= ONE_SCRIPT_MAX) {
        const ps2 = (await localTry<({ kind: string } | null)[]>({ job: 'call-pass', code: aN.sc.source, items: [{ at: aN.offset, index: ix }] }, owner, word + '位置：看调用的实参出错'))?.[0] ?? null;
        if (!alive()) return null;
        // 那一行交过去的是那个函数在调用前写进对象属性的现拼的值（o.d = o.d + '#'; md5(o.d)）：标在那一帧，在那个函数里拼的
        if (ps2?.kind === 'made') h = { frame: h.frame + 1, names: [] };
        else if (ps2 && ps2.kind !== 'expr') continue;
      }
    }
    if (!h) {
      const b = await holderBeyond(c, m.value, owner, word, alive);
      if (b === undefined) return null;
      h = b;
    }
    if (!h) continue;
    let inside = false;
    if (h.frame >= 1) {
      // 这个值在这一帧是参数还是函数里的变量
      const at = frameScriptOffset(c.frames[h.frame]);
      const ps = at && at.sc.source.length <= ONE_SCRIPT_MAX ? await localTry<(string[] | null)[]>({ job: 'fn-params', code: at.sc.source, offsets: [at.offset] }, owner, word + '位置：看 ' + shortUrl(at.sc.url) + ' 里函数的参数出错') : null;
      if (!alive()) return null;
      const names = ps?.[0] ?? null;
      if (!names) continue;
      inside = !h.names.some((n) => names.includes(n));
      // 2026-12-18 8e 的反例（var y = G; return md5(y)）：拿着它的局部变量只是抄了参数、闭包和全局的名字、对象的属性的，不是在这个函数里拼的：不标，退回按库的边界
      const mine = [...new Set(h.names)];
      if (inside && at && mine.length) {
        const made = await localTry<('made' | 'copied' | 'unknown')[]>({ job: 'local-made', code: at.sc.source, items: mine.map((name) => ({ at: at.offset, name })) }, owner, word + '位置：看变量是不是在这里拼的出错');
        if (!alive()) return null;
        if (!made || !made.includes('made') || made.includes('unknown')) continue;
      }
      if (!inside && at) {
        const own = [...new Set(h.names.filter((n) => names.includes(n)))];
        // 2026-12-18 8e 的反例：参数在这次调用之前改过（function L3(x) { x = x + '#'; return md5(x); }）就不是外面那一行拼的：改过的标在这个函数里，看不出的不标
        const same = await localTry<('same' | 'changed' | 'unknown')[]>({ job: 'param-same', code: at.sc.source, items: own.map((name) => ({ at: at.offset, name })) }, owner, word + '位置：看参数改过没有出错');
        if (!alive()) return null;
        if (!same) continue;
        if (!same.includes('same')) { if (same.includes('changed')) inside = true; else continue; }
      }
    }
    const frame = inside ? h.frame : h.frame + 1;
    // 落在库里一层层传值的那几帧上的不标：加密位置在它们外面
    if (frame < c.frames.length && frame > through) made.push({ what: m.what, verb: m.verb, frame, inside });
  }
  // 往里追到的函数：调用它的那一帧就是加密位置；认出的库函数：第一个不在库那个脚本里的帧；库里一层层传出来的：它们外面那一帧
  // 2026-12-14：按写法挑出的函数（shape）可能在库里：和认出的库函数一样按库的边界找
  const libLike = !produced || c.kind === 'shape';
  let biz = through > 0 ? Math.min(through + 1, c.frames.length - 1) : !libLike ? -1 : c.frames.findIndex((fr, i) => i > 0 && (fr.url !== first.url || fr.scriptId !== first.scriptId));
  // 库和业务代码打包在同一个脚本里：第一个不在库那个模块里的帧
  if (biz < 0 && libLike && c.frames.length > 2) {
    const ats = c.frames.slice(0, 10).map((fr) => frameScriptOffset(fr));
    const sc0 = ats[0]?.sc;
    if (sc0 && sc0.source.length <= ONE_SCRIPT_MAX && ats.every((a) => !a || a.sc === sc0)) {
      const mods = await localTry<({ start: number; end: number } | null)[]>({ job: 'module-at', code: sc0.source, offsets: ats.map((a) => (a ? a.offset : -1)) }, owner, word + '位置：看 ' + shortUrl(sc0.url) + ' 里的模块出错');
      if (!alive()) return null;
      const m0 = mods?.[0];
      if (m0) biz = ats.findIndex((a, i) => i > 0 && !!a && (a.offset < m0.start || a.offset >= m0.end));
    }
  }
  if (biz < 0) biz = c.frames.length > 1 ? 1 : 0;
  const top = made.length ? Math.max(...made.map((x) => x.frame)) : biz;
  out.push(provHead('info', '这次' + word + '调用的调用栈', '', { hint: '点一行在代码里定位；' + word + '位置标在行上' }));
  c.frames.slice(0, Math.max(10, top + 2)).forEach((fr, i) => {
    const here = made.filter((x) => x.frame === i);
    const tag = here.length ? word + '位置：' + here.map((x) => x.what + (x.inside ? '在这个函数里' : '在这一行') + x.verb).join('，')
      : !made.length && i === biz ? (produced ? word + '位置：这里调用了它' : word + '位置：这里调用了' + word) : i === 0 ? (produced ? '算出这个值的函数' : word + '函数') : i < top ? (i < biz ? word + '库里的外层' : '原样传下去') : '再往上 #' + i;
    out.push(callFrameRow(fr, tag, here.length > 0 || (!made.length && i === biz)));
  });
  return { rows: out, place: c.frames[made.length ? made[0].frame : biz] ?? null };
}
/** 记录到的一个参数是怎么来的：与请求里的哪些值相同、是不是写死的；都不是就是调用时算出来的 */
/** 短的一段（"9527" 这种）是不是带着引号原样写在这次调用的调用栈前几帧所在的那几行代码里 */
function literalNear(c: CallRecordRow, text: string): string | null {
  if (text.length < 2 || text.length > 200) return null;
  for (let i = 0; i < Math.min(6, c.frames.length); i++) {
    const at = frameScriptOffset(c.frames[i]);
    if (!at) continue;
    const win = at.sc.source.slice(Math.max(0, at.offset - 600), at.offset + 600);
    if (['"', "'", '`'].some((q) => win.includes(q + text + q))) return '原样写在' + (i === 0 ? '这个函数' : '调用栈往上第 ' + i + ' 帧') + '那一处的代码里（' + shortUrl(at.sc.url) + ' · ' + (c.frames[i].functionName || '(匿名函数)') + '，见下面的调用栈）';
  }
  return null;
}
/** 一个值是不是别的记录到的函数返回的（往里追时连同记下来的）：离这次调用最近的那一次 */
function producedBy(text: string, c: CallRecordRow): CallRecordRow | null {
  if (text.length < 8) return null;
  let best: CallRecordRow | null = null;
  for (const x of cryptoCalls) {
    if (x === c || x.ret?.s !== text || x.time > c.time + 50) continue;
    if (!best || x.time > best.time || (x.time === best.time && x.seq > best.seq)) best = x;
  }
  return best;
}
/**
 * 2026-12-06 nhsa 的 signData：签名原文里的 data={…} 是 SM4 加密的明文按键排序、去掉空值、值写成字符串之后的 JSON。
 * 拆消息时拿来比的 JSON：请求体原文，和这次调用前后 10 秒内记录到的调用的参数里是 JSON 的（字节按 UTF-8 解开）
 */
function jsonSourcesNear(c: CallRecordRow, atoms: Atom[]): { label: string; text: string }[] {
  const out: { label: string; text: string }[] = atoms.filter((x) => x.kind === 'whole' && /^\s*[{[]/.test(x.text)).map((x) => ({ label: x.label, text: x.text }));
  const seen = new Set(out.map((x) => x.text));
  const dec = new TextDecoder('utf-8', { fatal: true });
  for (const o of cryptoCalls) {
    if (Math.abs(o.time - c.time) > 10_000 || out.length >= 24) continue;
    for (const a of o.args) {
      let text = a.s;
      if (text === undefined && a.h !== undefined && a.h.length <= 400_000 && /^(?:7b|5b)/i.test(a.h)) { try { text = dec.decode(new Uint8Array((a.h.match(/../g) ?? []).map((x) => parseInt(x, 16)))); } catch { text = undefined; } }
      if (!text || text.length > 200_000 || !/^\s*[{[]/.test(text) || seen.has(text)) continue;
      seen.add(text);
      out.push({ label: (o === c ? '这次调用' : a.local ? o.label + ' 里' : '传给 ' + o.label + ' ') + '的' + (a.h !== undefined ? '字节（按 UTF-8 解开）' : '值') + ' ' + a.name, text });
    }
  }
  return out;
}
/**
 * 记录到的一个参数（消息、密钥……）：参数框里的一行（值本身、长度、变量名），拼成它的式子（"appCode=" + 请求体字段 data.appCode + …），
 * 和框下面的说明（其中哪一段写在脚本里、是哪个函数返回的、其余是调用时算出来的）
 */
/** 字符串不是按 UTF-8 转成字节时补的话（每个字符一个字节；2026-12-14 match/1：每个字符两个字节） */
const bytesAsText = (as: string | undefined): string => (as === 'latin1' ? '，每个字符当一个字节' : as === 'utf16le' ? '，按 UTF-16 转成字节（每个字符两个字节，低位在前）' : '');
async function explainCallParam(what: string, a: CallValue, as: string | undefined, atoms: Atom[], alive: () => boolean, c: CallRecordRow): Promise<{ row: ParamRow; formula: string | null; notes: HTMLElement[] } | null> {
  const notes: HTMLElement[] = [];
  const named = what.startsWith('参数') ? '' : '变量 ' + a.name + (a.frame > 0 ? '（往上第 ' + a.frame + ' 帧）' : '');
  if (a.h !== undefined) return { row: { k: what, v: a.h, m: a.h.length / 2 + ' 个字节，十六进制' + (named ? ' · ' + named : '') }, formula: null, notes };
  const s = a.s ?? '';
  const parts = (await localTry<TextPart[]>({ job: 'explain-text', text: s, atoms: atoms.filter((x) => x.kind !== 'salt').map((x) => ({ label: x.label, text: x.text })), json: /[{[]/.test(s) ? jsonSourcesNear(c, atoms) : [] }, 'field', '加密方式核对：拆 ' + what + ' 出错')) ?? [{ text: s }];
  if (!alive()) return null;
  const labelled = parts.some((p) => p.label);
  // 「参数 t」后面接中文时空一格：参数 t 不在这次请求里
  const whatSp = /[!-~]$/.test(what) ? what + ' ' : what;
  const out = notes;
  // 对不上请求里的值的几段：是不是写死在脚本、页面里（先在这次调用的调用栈经过的脚本里找）
  let unknown = 0;
  const stack = stackSources(c);
  // 同一段出现两次（盐 + … + 盐）只写一次
  for (const p of [...new Map(parts.filter((x) => !x.label).map((x) => [x.text, x])).values()].slice(0, 4)) {
    const spot = p.text.length >= 8 ? await verbatimSpot(p.text, stack) : null;
    if (!alive()) return null;
    const whole = parts.length === 1 ? whatSp : '其中 ' + quoteShort(p.text) + ' ';
    const by = spot ? null : producedBy(p.text, c);
    const near = spot || by ? null : literalNear(c, p.text);
    if (spot) out.push(spot.jump ? provLink('info', '其中 ' + quoteShort(p.text) + ' ' + spot.text, '在代码里定位这个值', spot.jump) : provLine('info', '其中 ' + quoteShort(p.text) + ' ' + spot.text));
    else if (by) {
      // 运行时看到的：这个值是另一个记录到的函数返回的
      const own = by.args.filter((x) => x.frame === 0 && !x.local && x.s !== undefined).slice(0, 3);
      const fr = by.frames[0];
      out.push(provLink('ok', whole + '是 ' + by.label + ' 返回的（这次调用之前 ' + fmtAgo(Math.max(0, c.time - by.time)) + '，点这里定位）'
        + (own.length ? '；传给它的值' + (own.some((x) => x.held) ? '（对象的内容是返回时读的）' : '') + '：' + own.map((x) => x.name + ' = ' + quoteShort(x.s ?? '') + (atoms.find((t2) => t2.text === x.s) ? '（' + atoms.find((t2) => t2.text === x.s)!.label + '）' : '')).join('，') + (by.partial ? '（' + by.partial + '）' : '') : ''),
        '在代码里定位这个函数', () => { if (fr) void jumpToFunction({ scriptId: fr.scriptId, lineNumber: fr.lineNumber, columnNumber: fr.columnNumber }, true).then((why) => { if (why) setStatus('定位：' + why); }); }));
    } else if (near) out.push(provLine('info', '其中 ' + quoteShort(p.text) + ' ' + near));
    else if (p.text.length >= 8) unknown++;
  }
  if (unknown) {
    const pointed = !!outermostHolder(c, a);
    out.push(provLine('info', labelled || parts.length > 1 ? '其余对不上的部分不在这次请求里，也不是脚本或页面 HTML 里写死的值：是调用时算出来的'
      : whatSp + '不在这次请求里，也不是脚本或页面 HTML 里写死的值：是调用时算出来的' + (a.local ? '' : pointed ? '（怎么算的，看下面调用栈里标着「' + whatSp + '在…」的那一行）' : '（是从更上面的调用一路传下来的，看下面的调用栈）')));
  }
  return { row: { k: what, v: s, m: s.length + ' 个字符' + bytesAsText(as) + (named ? ' · ' + named : '') }, formula: labelled ? parts.map((p) => p.label ?? quoteShort(p.text)).join(' + ') : null, notes };
}
/** 同上，一个参数单独写：「消息（变量 x，N 个字符） = … + …」一行、值、说明（不在参数框里的地方用） */
async function explainCallValue(what: string, a: CallValue, as: string | undefined, atoms: Atom[], alive: () => boolean, c: CallRecordRow): Promise<HTMLElement[] | null> {
  const p = await explainCallParam(what, a, as, atoms, alive, c);
  if (!p) return null;
  const who = what.startsWith('参数') ? '（' : what === '变量 ' + a.name ? (a.frame > 0 ? '（往上第 ' + a.frame + ' 帧，' : '（') : '（变量 ' + a.name + (a.frame > 0 ? '，往上第 ' + a.frame + ' 帧' : '') + '，';
  if (a.h !== undefined) return [provLine('info', what + who + a.h.length / 2 + ' 个字节，下面是十六进制）：'), bodyBlock(a.h, { encoded: true })];
  const s = a.s ?? '';
  return [provLine('info', what + who + s.length + ' 个字符' + bytesAsText(as) + '）' + (p.formula ? ' = ' + p.formula : '：')), bodyBlock(s, { plain: true }), ...p.notes];
}
/** 几个参数放进一个框（extra：不是记录到的参数、另外算出来的，如由私钥算出的公钥），各自是怎么拼成的、说明写在框下面 */
function paramsBlock(ps: { row: ParamRow; formula: string | null; notes: HTMLElement[] }[], extra: ParamRow[] = []): HTMLElement[] {
  const out: HTMLElement[] = [paramBox([...ps.map((p) => p.row), ...extra])];
  for (const p of ps) {
    if (p.formula) out.push(provLine('info', p.row.k + ' = ' + p.formula));
    out.push(...p.notes);
  }
  return out;
}
interface RecordedVerdict { lines: HTMLElement[]; settled: boolean; note: string; nameComputed?: boolean; located?: boolean; process?: HTMLElement[];
  /**
   * lines 里「加密位置」这一段（标题、调用栈）从第几行起；没有这一段时没有。
   * 2026-12-08 用户：「加密方式要写在加密位置的前面」——这里没定下加密方式时，后面核对出来的加密方式插在这一行前面
   */
  placeAt?: number;
  /** 调用栈那几行从 lines 的第几行起（它前面是标题和传给它的值） */
  rowsAt?: number;
  /** 算出这个值的那次加密调用（上面写了它的调用栈）的各帧：写入位置在这些帧经过的地方的，就是这次的值的写入位置 */
  frames?: { scriptId: string; lineNumber: number; columnNumber: number }[] }
/**
 * 2026-12-05 用户（ccprec）：「就是那种不确定的加密方式能不能像这样写一下」「我要的是所有网站」。
 * 算法认不出来时，把这次调用里记录到的过程写出来：它先后调用了哪些函数、各自拿到什么、算出什么、最后的输出由哪几段组成。
 * 全是按这次调用里实际出现的值对出来的（core/call-process.ts），不读代码、不猜
 */
async function processLines(c: CallRecordRow, alive: () => boolean): Promise<HTMLElement[]> {
  // 各步的函数里有、或引用了哪些认得出的算法常量（AES 的 S 盒、MD5 的轮常量……）：按代码里变量的引用定的
  const constBy = new Map<Script, Map<number, string[]>>();
  const constsOf = async (sc: Script): Promise<Map<number, string[]>> => {
    let m = constBy.get(sc);
    if (m) return m;
    m = new Map();
    constBy.set(sc, m);
    if (sc.source.length > 3_000_000) return m;
    const cr = await cryptoOf(sc, false, sc.source);
    for (const f of cr?.findings ?? []) {
      // 只写定得下来的：整组常量都在（与标准相同，或认得出改了哪几个）；只找到一部分的（「像」）不写
      if (f.status === 'partial' || f.note) continue;
      const note = findingNote(f).replace(/^识别：/, '');
      for (const b of new Set([...(f.usedIn ?? []), ...(f.fn?.body !== undefined ? [f.fn.body] : [])])) { const a = m.get(b) ?? []; if (!a.includes(note) && a.length < 3) a.push(note); m.set(b, a); }
    }
    return m;
  };
  const usesBy = new Map<number, string>();
  const usesOf = async (row: CallRecordRow): Promise<void> => {
    const at = /#(\d+)$/.exec(recPoints[row.point]?.key ?? '');
    const sc = row.frames[0] ? frameScriptOffset(row.frames[0])?.sc : null;
    if (!at || !sc) return;
    const m = await constsOf(sc);
    const notes = m.get(Number(at[1])) ?? m.get(Number(at[1]) - 1) ?? [];
    if (notes.length) usesBy.set(row.point, '函数里用到 ' + notes.join('、'));
  };
  const seenPoints = new Set<number>();
  for (const x of [c, ...cryptoCalls.filter((y) => y.out !== undefined && nestedIn(y, c))]) {
    if (seenPoints.has(x.point) || seenPoints.size >= 40) continue;
    seenPoints.add(x.point);
    await usesOf(x);
    if (!alive()) return [];
  }
  const nameOf = (label: string): string => label.replace(/（[^（）]*）$/, '').replace(/（对外叫 [^（）]*）$/, '').replace(/^函数 /, '');
  const byId = new Map<number, CallRecordRow>();
  const tree = (top: CallRecordRow, depth: number): ProcCall => {
    byId.set(top.seq, top);
    const inside = depth < 3 ? cryptoCalls.filter((x) => x.out !== undefined && nestedIn(x, top)) : [];
    const direct = inside.filter((x) => !inside.some((o) => o !== x && nestedIn(x, o))).sort((a, b) => (a.in ?? 0) - (b.in ?? 0));
    const m = recPoints[top.point];
    const kidsMeta = (m?.kids ?? []).map((i) => recPoints[i]).filter((k): k is RecPoint => !!k);
    const hot = kidsMeta.filter((k) => k.muted === 'hot');
    // 2026-12-15（6d 的记录器：调用栈很深、页面内存涨多了也会撤掉猜的函数）：原因照实写，不说成调用太频繁
    const deepKids = kidsMeta.filter((k) => k.muted === 'deep');
    const heapKids = kidsMeta.filter((k) => k.muted === 'heap');
    const kidNames = (l: RecPoint[]): string => l.slice(0, 3).map((k) => nameOf(k.label)).join('、');
    const mutedText = [hot.length ? kidNames(hot) + ' 调用太频繁（在循环里），没有逐次记录' : '', deepKids.length ? kidNames(deepKids) + ' 停在很深的调用里，记过一次就不再记录' : '', heapKids.length ? kidNames(heapKids) + ' 因为页面内存涨多了，不再记录' : ''].filter(Boolean);
    // 它里面的情况：没有再调用页面函数（算法就写在它里面）、里面的函数调用太频繁没逐次记、里面的还没开始记录
    const state = depth === 0 ? '' : m?.standard && m.inside ? '里面用的是' + (/^[A-Za-z]/.test(m.standard) ? ' ' : '') + m.standard + '（标准的：拿它返回时的变量在本地重算过）' : m?.standard ? '是' + (/^[A-Za-z]/.test(m.standard) ? ' ' : '') + m.standard + '（标准的：拿它的参数在本地重算过）'
      : m?.resolved && m.resolved.found === 0 ? '它里面没有再调用页面自己的函数：怎么算的就写在这个函数里'
      : mutedText.length ? '它里面的 ' + mutedText.join('；')
      : kidsMeta.length && !direct.length && kidsMeta.some((k) => k.ok && k.armedAt > top.time) ? '它里面调用的函数是这次调用之后才开始记录的，页面再发一次请求后这里会接着往里写'
      // 只往结果用到了后面的函数里追（返回值进了请求，或传给了后面的步骤）：这个函数的结果没有原样用到，里面没有记录
      : m?.pending?.length ? '它里面还调用了 ' + m.pending.length + ' 个页面函数，没有往里记录（它的结果没有原样传给后面的步骤）' : '';
    const inner = [usesBy.get(top.point) ?? '', state].filter(Boolean).join('；');
    return {
      id: top.seq, name: nameOf(top.label),
      args: [...top.args.filter((a) => a.frame === 0 && !a.big && !a.local).map((a) => ({ name: a.name, ...(a.s !== undefined ? { s: a.s } : { h: a.h ?? '' }), ...(a.at !== undefined ? { at: a.at } : {}), ...(a.held ? { held: true } : {}) })), ...(top.lits ?? []).map((l) => ({ name: l.name, lit: l.text, at: l.at }))],
      ...(top.ret && !top.ret.big ? { ret: top.ret.s !== undefined ? { s: top.ret.s } : { h: top.ret.h ?? '' } } : {}), ...(top.note ? { note: top.note } : {}), ...(top.partial ? { partial: top.partial } : {}),
      ...(direct.length ? { kids: direct.slice(0, 60).map((x) => tree(x, depth + 1)) } : {}), ...(inner ? { inner } : {}),
    };
  };
  const top = tree(c, 0);
  if (!top.kids?.length) return [];
  const others = cryptoCalls.filter((x) => x.point === c.point && x !== c && x.out !== undefined).slice(-3).map((x) => tree(x, 0)).filter((x) => x.kids?.length);
  const src = frameScriptOffset(c.frames[0])?.sc.source ?? '';
  const proc = describeCall(top, others, (text) => text.length >= 2 && text.length <= 200 && (src.includes(JSON.stringify(text)) || src.includes("'" + text + "'")));
  if (!proc) return [];
  const out: HTMLElement[] = [provHead('info', '加密过程', nameOf(c.label), { hint: '这次调用里实际发生的，按先后；点一步在代码里定位' })];
  for (const x of proc.inputs) out.push(provLine('info', '输入：' + x));
  if (usesBy.has(c.point)) out.push(provLine('info', nameOf(c.label) + ' 自己的' + usesBy.get(c.point)));
  for (const st of proc.steps) {
    const row = byId.get(st.id);
    const fr = row?.frames[0];
    const line = provLink('info', st.n + '. ' + st.text, '在代码里定位这个函数', () => { if (fr) void jumpToFunction({ scriptId: fr.scriptId, lineNumber: fr.lineNumber, columnNumber: fr.columnNumber }, true).then((why) => { if (why) setStatus('定位：' + why); }); });
    line.dataset.role = 'step';
    if (st.depth > 0) line.style.paddingLeft = st.depth * 18 + 'px';
    out.push(line);
  }
  const mixed = mixedUp(c).length;
  if (mixed) out.push(provLine('info', '另有 ' + mixed + ' 次调用分不清是不是在这一次里面（它会停在半路，停着的时候也可能是它的另一次调用在执行），没有写进来'));
  if (proc.output) out.push(provLine(proc.outputComplete ? 'ok' : 'info', '输出：' + proc.output));
  else out.push(provLine('info', '输出：对不上上面任何一步的结果（最后一段是在这个函数自己里面算的，或者算它的函数没有记录到）'));
  const tail: string[] = [];
  if (proc.folded) tail.push('另有 ' + proc.folded + ' 次调用只是换写法（文字 ↔ 字节、十六进制、Base64、把几段接起来），已经并进上面各步');
  if (others.length) tail.push('「每次相同 / 每次不同」是和同一个函数的另外 ' + others.length + ' 次调用比出来的');
  tail.push('每一步写的都是这次调用里记录到的值，按值对出来的；函数里面具体怎么算，点那一步看代码');
  // 2026-12-07 用户圈出这一行：「这些不需要显示」
  out.push(provEvidence(tail.join('；'), { hide: true }));
  return out;
}
/** 往里追到哪了：算出这个值的函数里面调用的函数有没有也记录、有没有返回这个值的 */
function traceStatusLine(c: CallRecordRow): HTMLElement | null {
  const m = recPoints[c.point];
  if (!m || m.depth < 0 || m.standard) return null;
  const again = callRec.active ? '让页面再发一次请求，再点新请求里的这个字段，会接着往里追' : '记录已停止，点「再记录」接着追';
  if (m.pending?.length) return provLine('info', '往里追：它调用的 ' + m.pending.length + ' 个页面函数正在加进来记录；' + again);
  if (!m.resolved) return recPoints[c.point]?.kind === 'named' || m.kind === 'traced' ? provLine('info', '往里追：它调用了哪些函数，要等它下一次被调用时求；' + again) : null;
  // 2026-12-16：参数没有记全的那一次，值也可能是传给它的，没记下看不到
  const maybe = c.partial ? '；也可能是传给它的，参数没有记全' : '';
  if (m.resolved.found === 0) return provLine(maybe ? 'info' : 'ok', '它里面没有再调用页面自己的函数（代码里列出的 ' + m.resolved.tried + ' 处调用，运行时求出来都是浏览器自带的函数，或求不出来）：这个值最早是从这个函数里出来的（是它算的，或者它把手里的数据换成了这个写法——看它的代码和传给它的值）' + maybe);
  const kids = m.kids.map((i) => recPoints[i]).filter((k): k is RecPoint => !!k);
  if (!kids.length) return provLine('info', '它调用的 ' + m.resolved.found + ' 个页面函数没能加进来记录' + (m.unlisted ? '（' + m.unlisted + ' 个所在的脚本不在「文件」列表里，或对不上函数）' : m.depth >= TRACE_DEPTH_MAX ? '（已经往里追了 ' + m.depth + ' 层）' : '（记录的函数到了上限）') + '：再往里定不了');
  if (kids.some((k) => k.ok && k.armedAt > c.time)) return provLine('info', '往里追：它调用的 ' + kids.length + ' 个页面函数是这次调用之后才开始记录的；' + again);
  // 会停在半路的（async 函数、生成器）：不一定是从头记的，它里面调用的和别处调用的分不清
  if (c.partial && c.late === undefined) return provLine('info', '它调用的 ' + kids.length + ' 个页面函数也记录了。它会停在半路，这次不一定是从头记的，分不清哪几次是在它里面调用的：这个值是不是最早从它里面出来的，看不出来');
  // 它执行期间进去、没有记到返回值的：是它们算的话这里看不到
  const dark = cryptoCalls.filter((x) => x !== c && returnUnseen(x) && x.in !== undefined && c.in !== undefined && c.out !== undefined && x.in > c.in && (x.out ?? x.in) < c.out && (!c.waits || ranIn(x, c, false)));
  const mixed = mixedUp(c).length;
  const inside = cryptoCalls.filter((x) => nestedIn(x, c) || (x.out === undefined && dark.includes(x))).length;
  const hot = kids.filter((k) => k.muted === 'hot' || k.muted === 'dull');
  // 2026-12-15：调用栈很深、页面内存涨多了撤掉的也一样没有一直记录（是它们算的话这里看不到），原因照实写
  const deepKids = kids.filter((k) => k.muted === 'deep');
  const heapKids = kids.filter((k) => k.muted === 'heap');
  const failed = kids.filter((k) => !k.ok);
  const kidLabels = (l: RecPoint[]): string => l.slice(0, 3).map((k) => k.label).join('、');
  // 2026-12-15（7b 本地页：sign 里调用的 mix）：在认出的加密函数（CryptoJS 的入口、名字像加密 / 签名的）里面调用的、按代码写法挑出的函数，记录器不单独记
  // （call-recorder.ts 的 insideKnown：外面这一层已经记了参数和返回值）；在别的记录着的函数里面调用、已经撤掉了的（nested）也一样。没记到，不是没有返回这个值
  const inner = kids.filter((k) => k.muted === 'nested' || (!k.muted && k.kind === 'shape' && (m.kind === 'helper' || m.kind === 'named')));
  const unseen = [hot.length ? hot.length + ' 个调用太频繁或一直不返回字符串、没有一直记录（' + kidLabels(hot) + '）' : '', deepKids.length ? deepKids.length + ' 个停在很深的调用里，记过一次就不再记录（' + kidLabels(deepKids) + '）' : '', heapKids.length ? heapKids.length + ' 个因为页面内存涨多了不再记录（' + kidLabels(heapKids) + '）' : '',
    inner.length ? inner.length + ' 个在记录着的加密函数里面调用时不单独记录（外面那一层已经记了参数和返回值）（' + kidLabels(inner) + '）' : '',
    dark.length ? dark.length + ' 次没有记到返回值（' + unseenLabels(dark) + '）' : ''].filter(Boolean);
  return provLine(unseen.length || failed.length || m.unlisted || maybe ? 'info' : 'ok', '它调用的 ' + kids.length + ' 个页面函数也记录了（这次调用期间进了 ' + inside + ' 次' + (mixed ? '，另有 ' + mixed + ' 次分不清是不是' : '') + '），没有一个返回这个值：这个值最早是从这个函数里出来的（是它算的，或者它把手里的数据换成了这个写法——看它的代码和传给它的值）' + maybe
    + (unseen.length ? '；其中 ' + unseen.join('；') + '，是它们算的话这里看不到' : '')
    + (failed.length ? '；' + failed.length + ' 个没设上断点' : '') + (m.unlisted ? '；另有 ' + m.unlisted + ' 个所在的脚本不在「文件」列表里，没有记录' : ''));
}
/**
 * RSA：记录到的一次模幂在本地用大整数重算核对过了，请求里的值就是它的返回值。
 * 写算法和填充、模和指数、明文、公钥写在哪（脚本的字面量里、更早的返回内容里）、依据。返回 null：用户已经点了别的字段
 */
async function rsaLines(rsa: RsaVerdict, c: CallRecordRow, r: NetworkRequestInfo, when: string, alive: () => boolean): Promise<HTMLElement[] | null> {
  const out: HTMLElement[] = [];
  const pad = rsa.padding;
  const e = BigInt('0x' + rsa.e);
  const eBits = e.toString(2).length;
  // 指数和模差不多长：用的是私钥指数
  const priv = eBits > 64 || pad.kind === 'pkcs1-sig';
  const padText = pad.kind === 'pkcs1-enc' ? 'PKCS#1 v1.5 填充' : pad.kind === 'oaep' ? 'OAEP 填充（' + pad.hash + '，标签为空）' : pad.kind === 'pkcs1-sig' ? 'PKCS#1 v1.5 签名填充' + (pad.digest ? '（摘要是 ' + pad.digest + '）' : '') : '无填充';
  // 2026-12-18 用户（lark 登录页的 password）：标题写成「RSA 公钥加密，无填充（1024 位，e=65537）」：位数、公钥指数跟在填充后面（私钥运算的指数不是公钥，只写位数）
  const size = '（' + rsa.bits + ' 位' + (!priv && eBits <= 53 ? '，e=' + String(Number(e)) : '') + '）';
  out.push(pad.kind === 'unknown'
    ? provHead('warn', '加密方式', 'RSA ' + (priv ? '私钥运算' : '公钥加密') + '，填充不确定' + size)
    : provHead('ok', '加密方式', 'RSA ' + (priv ? '私钥运算（签名）' : '公钥加密') + '，' + padText + size + (rsa.reversed ? '（不是标准的：明文是倒过来放进去的）' : pad.kind === 'none' ? '' : '（标准的）'),
      pad.kind === 'none' ? { hint: '明文的字节直接当整数，没有补任何字节' } : {}));
  if (pad.kind === 'unknown') out.push(provEvidence('模幂是确定的（见下面的依据）；底数按模的长度写开，对不上 PKCS#1 v1.5、OAEP（SHA-1 / SHA-256，空标签），也不是直接的明文：填充是页面自己的，或用了别的摘要、带标签的 OAEP'));
  out.push(provLine('info', '这个值 = 底数^e mod n，写成 ' + rsa.output));
  // 2026-12-07 用户：要加密的明文、模、指数放进一个框（和 AES 的密钥框一样）
  const rsaRows: ParamRow[] = [];
  if (pad.kind !== 'unknown') {
    const t = rsa.text;
    rsaRows.push({ k: pad.kind === 'pkcs1-sig' ? '填充里的内容' : '明文', v: t ?? rsa.hex, m: (t !== null ? t.length + ' 个字符' : rsa.hex.length / 2 + ' 个字节，十六进制')
      + (pad.kind === 'pkcs1-sig' && pad.digest ? ' · ' + pad.digest + ' 摘要' : '') + (rsa.reversed ? ' · 填充里是倒着放的，这里已经正过来' : '') });
  }
  rsaRows.push({ k: '模 n', v: rsa.n, m: rsa.bits + ' 位，十六进制' });
  rsaRows.push({ k: '指数 e', v: eBits <= 53 ? String(Number(e)) : rsa.e, m: eBits <= 53 ? '十六进制 0x' + rsa.e : eBits + ' 位，十六进制' });
  // 2026-12-08 用户（passport.fang.com：公钥是更早的返回内容给的十六进制模、指数，原来只写了来源）：「和明文、指数、模这些放一块，写成PEM」。
  // 公钥加密的都写：写在脚本里的、返回内容给的、运行时拼的都一样，只用上面的模和指数（私钥运算的指数不是公钥，不写）
  if (!priv) rsaRows.push({ k: '公钥', v: rsaPublicPem(BigInt('0x' + rsa.n), e), m: 'PEM（SPKI），由上面的模 n、指数 e 写成', pre: true });
  out.push(paramBox(rsaRows));
  // 公钥（模）写在哪：调用栈上的脚本先找，再找别的脚本，再找更早的返回内容
  const onStack = c.frames.map((fr) => frameScriptOffset(fr)?.sc).filter((x): x is Script => !!x);
  const order = [...new Set([...onStack, ...scripts])].filter((sc) => sc.source.length <= ONE_SCRIPT_MAX).slice(0, 40);
  let keyLine: HTMLElement | null = null;
  for (const sc of order) {
    const spot = await localTry<{ start: number; end: number; how: 'der' | 'hex' } | null>({ job: 'rsa-key-spot', code: sc.source, n: rsa.n }, 'field', '加密方式核对：在 ' + shortUrl(sc.url) + ' 里找公钥出错');
    if (!alive()) return null;
    if (!spot) continue;
    const at = codeSpot(sc, sc.source, spot.start, false);
    keyLine = provLink('info', '公钥：写在 ' + at.text + ' 的字面量里（' + (spot.how === 'der' ? 'Base64 的公钥，解开后里面的模' : '十六进制的模，') + '与记录到的模相同；点这里定位）', '在代码里定位这个字面量', at.jump);
    break;
  }
  if (!keyLine && manualPanel) {
    const t0 = Date.now();
    const earlier = requests.filter((x) => x !== r && x.time <= r.time && !/^(image|font|media|stylesheet|script)$/i.test(x.type) && !/^(image|font|video|audio)\//i.test(x.mimeType ?? '')).slice(-30).reverse();
    for (const x of earlier) {
      if (Date.now() - t0 > 2500) break;
      const got = await manualPanel.responseBody(x.requestId, x.url);
      if (!alive()) return null;
      if ('error' in got || got.base64Encoded || got.body.length > 3_000_000) continue;
      const spot = await localTry<{ start: number; end: number; how: 'der' | 'hex' } | null>({ job: 'rsa-key-spot', code: got.body, n: rsa.n }, 'field', '加密方式核对：在返回内容里找公钥出错');
      if (!alive()) return null;
      if (spot) { keyLine = provLine('info', '公钥：是更早的返回内容给的（' + requestLabel({ method: x.method, url: x.url }) + '；' + (spot.how === 'der' ? '里面 Base64 的公钥解开后的模' : '里面十六进制的模') + '与记录到的模相同）'); break; }
    }
  }
  out.push(keyLine ?? provLine('info', '公钥：脚本的字面量和更早的返回内容里都没找到这个模（是运行时拼出来或算出来的）'));
  const shape = pad.kind === 'pkcs1-enc' ? '底数按模的长度写开是 00 02 + ' + pad.random + ' 个非零的随机字节 + 00 + 明文'
    : pad.kind === 'pkcs1-sig' ? '底数按模的长度写开是 00 01 + ' + pad.fill + ' 个 FF + 00 + 内容'
    : pad.kind === 'oaep' ? '底数按 OAEP 用 MGF1（' + pad.hash + '）解开，数据块开头是空标签的 ' + pad.hash + ' 摘要，后面是 00…01 + 明文'
    : pad.kind === 'none' ? '底数的字节直接就是明文' : '';
  out.push(provEvidence('依据：' + when + '页面调用了 ' + c.label + '。记录到的底数（' + rsa.names.base + '）、指数（' + rsa.names.e + '）、模（' + rsa.names.n + '）在本地用大整数重算 底数^e mod n，结果与它的返回值相同；返回值写成 ' + rsa.output + ' 就是这个值'
    + (shape ? '；' + shape : '') + (pad.kind === 'pkcs1-enc' || pad.kind === 'oaep' ? '。同样的明文每次的值都不同，是因为填充里有随机字节' : '')));
  return out;
}
// ── 2026-12-05 SM2（国密）公钥加密 ──
// 用户（知网登录 login.cnki.net 的 LoginPo，请求体的 pwd）：「请求体pwd插件分析不出来，你自己去学这些加密」。
// 只看值就认得出：C1 的 64 个字节在 SM2 曲线上（core/sm2.ts 的 parseSm2Cipher）——结论马上写，不用等找写入位置；
// C3、C2 谁在前、明文是什么只看值定不了：记录加密调用时记到了加密内部的 SM3 调用（输入里有 x2、y2），在本地核对出来（verifySm2）。
/** 各脚本里的 SM2 公钥（按脚本的内容记：同一批脚本连着点几个字段不用重找） */
const sm2KeysBy = new Map<string, Sm2KeySpot[]>();
/** 脚本里的一个 SM2 公钥：第一处写在哪（点了定位），它传给了哪些调用 */
interface Sm2KeyAt { key: string; text: string; jump?: () => void; uses: { name: string | null; text: string; at: string; jump?: () => void }[] }
/** 左侧列表里的脚本和内联、运行时生成的脚本里的 SM2 公钥（不同的公钥各取第一处，最多 4 个）。null：用户已经点了别的字段 */
async function sm2KeysInScripts(alive: () => boolean): Promise<Sm2KeyAt[] | null> {
  const out: Sm2KeyAt[] = [];
  const codes: { key: string; code: string; label: string; spot: (o: number) => { text: string; jump?: () => void } }[] = [];
  for (const sc of scripts) {
    if (sc.source.length > 3_000_000 || codes.length >= 80) continue;
    codes.push({ key: codeKey(sc, false, sc.source), code: sc.source, label: shortUrl(sc.url), spot: (o) => codeSpot(sc, sc.source, o, false) });
  }
  for (const d of discoveredScripts.values()) {
    if (codes.length >= 120 || retiredScriptIds.has(d.scriptId) || typeof d.source !== 'string' || d.source.length > 3_000_000 || scripts.some((sc) => sc.url === d.url && sc.source === d.source)) continue;
    const src = d.source;
    const inline = !!d.url && (d.startLine > 0 || d.startColumn > 0);
    codes.push({ key: 'd:' + d.scriptId + ':' + src.length, code: src, label: d.url ? pageName(d.url) : '运行时生成的脚本',
      spot: (o) => ({ text: (inline ? '页面 HTML 里的内联脚本（' + pageName(d.url) + ' 第 ' + (d.startLine + src.slice(0, o).split('\n').length) + ' 行）' : d.url ? shortUrl(d.url) + ' 第 ' + src.slice(0, o).split('\n').length + ' 行' : '页面运行时生成的一段脚本') }) });
  }
  // 找的活都在 Worker 里（主线程上连粗筛也不做：大脚本多的网站上，连着几十个脚本跑正则也会卡住面板）；一共最多送 60 MB
  let budget = 60_000_000;
  for (const c of codes) {
    let spots = sm2KeysBy.get(c.key);
    if (!spots) {
      if ((budget -= c.code.length) < 0) break;
      spots = (await localTry<Sm2KeySpot[]>({ job: 'sm2-keys', code: c.code }, 'field', '加密方式核对：在 ' + c.label + ' 里找 SM2 公钥出错')) ?? [];
      if (!alive()) return null;
      if (sm2KeysBy.size >= 200) sm2KeysBy.delete(sm2KeysBy.keys().next().value as string);
      sm2KeysBy.set(c.key, spots);
    }
    const fresh = spots.filter((s, i) => !out.some((k) => k.key === s.key) && spots!.findIndex((x) => x.key === s.key) === i).slice(0, 4 - out.length);
    if (!fresh.length) continue;
    const uses = (await localTry<Sm2KeyUse[][]>({ job: 'sm2-key-uses', code: c.code, starts: fresh.map((s) => s.start) }, 'field', '加密方式核对：看 ' + c.label + ' 里的公钥传给了谁出错')) ?? [];
    if (!alive()) return null;
    fresh.forEach((s, i) => {
      const at = c.spot(s.start);
      out.push({ key: s.key, text: at.text, ...(at.jump ? { jump: at.jump } : {}), uses: (uses[i] ?? []).map((u) => { const us = c.spot(u.start); return { name: u.name, text: u.text, at: us.text, ...(us.jump ? { jump: us.jump } : {}) }; }) });
    });
    if (out.length >= 4) break;
  }
  return out;
}
/** 记录到的一次调用的参数里（这一帧的在前）是 SM2 公钥的那一个：给出公钥和参数名 */
function sm2KeyInCall(c: CallRecordRow): { key: string; name: string } | null {
  for (const a of [...c.args].sort((x, y) => x.frame - y.frame)) {
    const k = a.s !== undefined ? sm2PointHex(a.s) : a.h !== undefined ? sm2PointHex(a.h) : null;
    if (k) return { key: k, name: a.name + (a.frame > 0 ? '（往上第 ' + a.frame + ' 帧）' : '') };
  }
  return null;
}
/**
 * SM2 的结论。ver：记录到的 SM3 调用核对出了先后和明文（call 是那次 SM3 调用，outer 是包着它的加密函数那一次）；没有时只写只看值能定的，
 * 先后写不确定，下面给开始记录的入口（note：记录过了、没核对成的原因）。返回 null：用户已经点了别的字段
 */
async function sm2VerdictLines(c: Sm2Cipher, ver: { v: Sm2Verified; call: CallRecordRow; outer: CallRecordRow | null; when: string } | null, note: string, during: boolean, alive: () => boolean, progress: (text: string) => void): Promise<HTMLElement[] | null> {
  const out: HTMLElement[] = [];
  const n = c.plainLen;
  const order = c.der ? 'C1C3C2' : ver?.v.order ?? null;
  const enc = c.encoding === 'Base64' ? ' Base64' : '十六进制';
  out.push(provHead('ok', '加密方式', 'SM2 公钥加密（国密）' + (order ? '，' + order + ' 排列' : '')));
  if (c.der) out.push(provLine('info', '这个值 = GM/T 0009 的 ASN.1（DER）写法 SEQUENCE { C1 的 x, C1 的 y, C3, C2 }，写成' + enc));
  else if (order) out.push(provLine('info', '这个值 = ' + (c.prefix04 ? '04 + ' : '') + (order === 'C1C2C3' ? 'C1 + C2 + C3' : 'C1 + C3 + C2') + '，写成' + enc));
  progress('正在核对 SM2 的公钥：在脚本里找 SM2 曲线上的点…');
  const keys = await sm2KeysInScripts(alive);
  if (!keys) return null;
  // 公钥：记录到的加密那次调用的参数里有的，就是这次用的；没有记录时脚本里只有一个的照实写「只有这一个」
  const used = ver ? sm2KeyInCall(ver.outer ?? ver.call) : null;
  const usedAt = used ? keys.find((k) => k.key === used.key) ?? null : null;
  const rows: (string | ParamRow)[] = [];
  const clicks: { prefix: string; jump: () => void }[] = [];
  // 2026-12-07 用户：要加密的明文也放进框里（核对出来的时候）
  if (ver) { const t = utf8TextOf(ver.v.plain); rows.push({ k: '明文', v: t ?? [...ver.v.plain].map((b) => (b < 16 ? '0' : '') + b.toString(16)).join(''), m: t !== null ? t.length + ' 个字符' : ver.v.plain.length + ' 个字节，十六进制' }); }
  if (used) {
    rows.push('公钥：65 字节，十六进制 ' + used.key + '——加密时传进去的（' + (ver!.outer ?? ver!.call).label + ' 的参数 ' + used.name + '）' + (usedAt ? '，写在 ' + usedAt.text + (usedAt.jump ? '（点这里定位）' : '') : '；脚本的字面量里没有它（是运行时拼出来的或从接口取的）'));
    if (usedAt?.jump) clicks.push({ prefix: '公钥：', jump: usedAt.jump });
  } else if (keys.length === 1) {
    rows.push('公钥：65 字节，十六进制 ' + keys[0].key + '——SM2 曲线上的点，写在 ' + keys[0].text + (keys[0].jump ? '（点这里定位）' : '') + '；脚本里只有这一个');
    if (keys[0].jump) clicks.push({ prefix: '公钥：', jump: keys[0].jump });
  } else {
    keys.forEach((k, i) => {
      rows.push('公钥 ' + (i + 1) + '：65 字节，十六进制 ' + k.key + '——SM2 曲线上的点，写在 ' + k.text + (k.jump ? '（点这里定位）' : ''));
      if (k.jump) clicks.push({ prefix: '公钥 ' + (i + 1) + '：', jump: k.jump });
    });
  }
  rows.push('C1：64 字节，十六进制 ' + c.x1 + c.y1 + '——曲线上的点 k·G' + (c.prefix04 ? '（04 后面的 64 个字节）' : ''));
  const tailHex = (from: number, to: number): string => [...c.tail.subarray(from, to)].map((b) => (b < 16 ? '0' : '') + b.toString(16)).join('');
  if (order) {
    const c3 = order === 'C1C3C2' ? [0, 32] : [n, n + 32];
    const c2 = order === 'C1C3C2' ? [32, 32 + n] : [0, n];
    const r2 = 'C2：' + n + ' 字节，十六进制 ' + tailHex(c2[0], c2[1]) + '——明文 ⊕ KDF(x2 ‖ y2)，和明文一样长';
    const r3 = 'C3：32 字节，十六进制 ' + tailHex(c3[0], c3[1]) + '——SM3(x2 ‖ 明文 ‖ y2)';
    rows.push(...(order === 'C1C2C3' ? [r2, r3] : [r3, r2]));
  } else rows.push('C3 和 C2：' + (32 + n) + ' 字节，十六进制 ' + tailHex(0, 32 + n) + '——32 个字节的 SM3 摘要 C3，和 ' + n + ' 个字节的 C2（和明文一样长）');
  const box = paramBox(rows);
  for (const k of clicks) {
    const row = (Array.from(box.children) as HTMLElement[]).find((x) => x.textContent?.startsWith(k.prefix));
    if (row) provClick(row, '在代码里定位这个公钥', k.jump);
  }
  out.push(box);
  if (!used && keys.length > 1) out.push(provLine('info', '脚本里有 ' + keys.length + ' 个 SM2 公钥（曲线上的点），这次用的是哪一个不确定'));
  // 公钥传给了谁：页面里调用加密的那一处（核对出来的，下面的调用栈里就是那一处，不再列）
  for (const k of (ver ? [] : keys).slice(0, 2)) {
    for (const u of k.uses.slice(0, 2)) {
      const text = (keys.length > 1 ? '公钥 ' + (keys.indexOf(k) + 1) : '这个公钥') + (u.name ? '（' + u.name + '）' : '') + '传给了 ' + u.text + '（' + u.at + (u.jump ? '，点这里定位' : '') + '）';
      out.push(u.jump ? provLink('info', text, '在代码里定位这一处调用', u.jump) : provLine('info', text));
    }
  }
  if (ver) {
    out.push(provEvidence('依据：' + ver.when + '页面调用了 ' + ver.call.label + '，记录到的输入' + (ver.v.from === 'c3' ? '是 x2 ‖ 明文 ‖ y2' : '以 x2 ‖ y2 开头') + '，(x2, y2) 在 SM2 曲线上。'
      + '用它在本地按标准的 KDF（SM3）算出 ' + n + ' 个字节的密钥流，与 C2 异或得出明文，再算 SM3(x2 ‖ 明文 ‖ y2)，与 C3 一个字节不差；C1 也在曲线上'));
    return out;
  }
  if (!c.der) out.push(provHead('warn', 'C3 和 C2 的先后', '不确定', { hint: '只看值分不出来：C3 是摘要，C2 是明文异或出来的，都像随机的字节；没有私钥，明文也解不开' }));
  if (note) out.push(provLine('info', note));
  else if (callRec.active) out.push(provLine('info', during ? '这次请求是记录期间发的，记录到的调用里没有 SM2 加密内部的 SM3 调用' : '正在记录加密调用：这次请求是开始记录之前发的。让页面再发一次这个请求，再点新请求里的这个字段'));
  else out.push(actionLink((c.der ? '要看到明文' : '要核对 C3 和 C2 的先后、看到明文') + '：点这里开始记录加密调用，然后让页面再发一次这个请求，再点新请求里的这个字段', '在脚本里认出的加密函数和它里面的 SM3 上记录页面的调用（只读，不改页面）', () => { void startCallRecording(); }));
  out.push(provEvidence('依据：' + (c.der ? 'ASN.1 里的 x、y' : c.prefix04 ? '04 后面的 64 个字节当坐标 (x, y)' : '开头的 64 个字节当坐标 (x, y)') + '，满足 SM2 推荐曲线的方程 y² = x³ + ax + b (mod p)。'
    + '随机的 64 个字节碰巧落在这条曲线上的机会约 2^-255，所以这是 SM2 加密的 C1 = k·G；k 是每次加密现取的随机数，同样的明文每次的值都不同'));
  return out;
}
/**
 * 拿记录到的加密调用对这个字段。settled：加密方式确定了（拿参数在本地重算出了这个值，或当密文用参数里的密钥解开了）。
 * 只有返回值对上的：加密位置确定，算法接着用别的办法核对。返回 null：用户已经点了别的字段
 */
/**
 * 2026-12-06 用户（spa14.scrape.center）：「接口地址：https://spa14.scrape.center/api/movie/?limit=10&offset=0&sign=598859561 插件没有分析出来，继续改进」。
 * sign 是 Wasm.wasm 的导出函数 encrypt(offset, 秒级时间戳) 的返回值（记录加密调用时在导出函数的入口读参数、出口读返回值）。这里写：
 *   - 参数各是什么：这次请求里的哪个字段（值相同的），或调用时的时间戳（秒、毫秒）；
 *   - 函数体是一串整数运算的（不分支、不调用、不读写内存，core/wasm-code.ts）：写成算式，拿这次调用的参数按 WASM 的规则重算，
 *     与这个值相同才写出来，并给出算得一样的 JS；
 *   - 函数体做不成算式的：写原因，参数、返回值照样写
 * 返回 null：用户已经点了别的字段
 */
async function wasmVerdictLines(c: CallRecordRow, v: string, r: NetworkRequestInfo, f: WireField, alive: () => boolean): Promise<{ lines: HTMLElement[]; settled: boolean; note: string } | null> {
  const out: HTMLElement[] = [];
  const fr = c.frames[0];
  const bytes = fr ? wasmPanel?.bytesOf(fr.scriptId, fr.url) ?? null : null;
  let fn: WasmFunc | undefined;
  let expr: WExpr | null = null;
  let why = '';
  if (bytes && fr) {
    try {
      fn = exportedFunctions(bytes).find((x) => x.entry === fr.columnNumber);
      if (fn) { const e = functionExpr(bytes, fn); if ('expr' in e) expr = e.expr; else why = e.why; }
      else why = '在模块里没对上这个函数';
    } catch (e: any) { why = '模块读不了（' + String(e?.message ?? e).slice(0, 80) + '）'; }
  } else why = '没拿到模块的字节';
  const name = fn?.name ?? /导出函数 (\S+?)（/.exec(c.label)?.[1] ?? 'WASM 函数';
  // 参数：函数自己这一帧读到的（入口时的前几个局部变量）
  const params = c.args.filter((a) => a.frame === 0 && a.s !== undefined).sort((a, b) => (a.at ?? 0) - (b.at ?? 0));
  const fields = wireFieldsOf(r);
  const idents = new Set<string>();
  const ident = (want: string, i: number): string => {
    let id = /^[A-Za-z_$][\w$]*$/.test(want) && !/^(?:var|let|const|function|return|new|this|class|if|else|for|while|do|in|of|typeof|void|delete)$/.test(want) ? want : String.fromCharCode(97 + (i % 26));
    while (idents.has(id)) id += '_';
    idents.add(id);
    return id;
  };
  // 这次请求里值相同的字段（不算这个字段自己）
  const sames = params.map((a) => fields.filter((g) => g !== f && g.value === a.s));
  // 2026-12-06 spa14 第 2 页（offset=10）：limit、offset 都是 10，原来取了第一个，算式写成 limit + …（错的）。
  // 值相同的字段不止一个：看调用处的代码，传进去的实参写进了哪个字段（arg-fields.ts，在 Worker 里）；分不出的写不确定
  const picked = new Map<number, WireField>();
  const amb = sames.map((s, i) => ({ i, names: [...new Set(s.map((g) => g.field))] })).filter((x) => sames[x.i].length > 1);
  const callerAt = amb.length && c.frames[1] ? frameScriptOffset(c.frames[1]) : null;
  if (callerAt) {
    const got = await localTry<(string | null)[]>({ job: 'arg-fields', code: callerAt.sc.source, at: callerAt.offset, args: amb.map((x) => ({ index: params[x.i].at ?? x.i, names: x.names })), argc: params.length }, 'field', '加密方式核对：看调用处的代码出错');
    if (!alive()) return null;
    got?.forEach((nm, k) => { const g = nm ? sames[amb[k].i].filter((x) => x.field === nm) : []; if (g.length === 1) picked.set(amb[k].i, g[0]); });
  }
  const pickedWhy: string[] = [];
  const roles = params.map((a, i) => {
    const t = a.s!;
    const same = sames[i];
    const g = picked.get(i) ?? (same.length === 1 ? same[0] : null);
    if (g) {
      const others = same.filter((x) => x !== g);
      if (others.length) pickedWhy.push('依据：参数 ' + (i + 1) + ' = ' + t + '，' + others.map((x) => WHERE_LABEL[x.where] + ' ' + x.path).join('、') + ' 也是这个值；调用处的代码把传进去的这个实参写进了 ' + g.path);
      return { label: g.path, line: '这次请求的' + WHERE_LABEL[g.where] + ' ' + g.path, id: ident(g.field, i) };
    }
    if (same.length) return { label: '参数 ' + (i + 1), line: '这次请求的' + same.map((x) => WHERE_LABEL[x.where] + ' ' + x.path).join('或') + '（几个都是这个值，不确定是哪个）', id: ident('', i) };
    // 调用时的时间戳
    const n = Number(t);
    if (/^\d{9,13}$/.test(t) && Number.isFinite(n)) {
      if (Math.abs(n * 1000 - c.time) <= 120_000) return { label: '时间戳（秒）', line: '调用时的时间，秒级时间戳（' + new Date(n * 1000).toLocaleString() + '）', id: ident('ts', i) };
      if (Math.abs(n - c.time) <= 120_000) return { label: '时间戳（毫秒）', line: '调用时的时间，毫秒级时间戳（' + new Date(n).toLocaleString() + '）', id: ident('ts', i) };
    }
    return { label: '参数 ' + (i + 1), line: '', id: ident('', i) };
  });
  let settled = false;
  if (expr) {
    let got: bigint | null = null;
    try { got = evalExpr(expr, params.map((a) => BigInt(a.s!))); } catch { got = null; }
    if (got !== null && /^-?\d+$/.test(v) && got === BigInt(v)) {
      const t = exprText(expr, roles.map((x) => x.label));
      out.push(provHead('ok', '加密方式', 'WASM 函数 ' + name + '（' + wasmModuleLabel(fr, c.label) + ' 导出的，整数运算）'));
      out.push(provLine('info', f.path + ' = ' + t.text + (t.notes.length ? '（' + t.notes.join('；') + '）' : '')));
      out.push(provEvidence('依据：拿这次调用的参数（' + params.map((a) => a.s).join('，') + '）按 WASM 的规则算这个函数体，结果 ' + got + ' 就是这个值'));
      settled = true;
    } else why = '函数体写成算式后，拿这次调用的参数重算对不上';
  }
  if (!settled) out.push(provLine('info', '这个值是 WASM 函数 ' + name + '（' + wasmModuleLabel(fr, c.label) + ' 导出的）的返回值' + (why ? '；函数体' + (why.startsWith('函数体') ? why.slice(3) : why) + '，没写成算式，要看算法到「WASM」页看这个函数' : '')));
  params.forEach((a, i) => out.push(provLine('info', '参数 ' + (i + 1) + ' = ' + a.s + (roles[i].line ? '：' + roles[i].line : ''))));
  for (const w of pickedWhy) out.push(provEvidence(w));
  if (settled && expr) {
    const js = functionJs(name, expr, roles.map((x) => x.id));
    if (js) { out.push(provLine('info', '写成 JS（与 WASM 算的一样）：')); out.push(bodyBlock(js, { plain: true })); }
  }
  return { lines: out, settled, note: settled ? '' : 'WASM 函数 ' + name + ' 的返回值就是这个值' + (why ? '；函数体' + (why.startsWith('函数体') ? why.slice(3) : why) + '，没写成算式' : '') };
}
const wasmModuleLabel = (fr: CallRecordFrame | undefined, label = ''): string => {
  const tail = fr ? fr.url.split(/[?#]/)[0].split('/').filter(Boolean).pop() ?? '' : '';
  if (fr && tail && !/^wasm:/.test(fr.url)) return tail;
  // 记录里的名字：WASM 导出函数 encrypt（Wasm.wasm）
  return /（([^（）]+)）$/.exec(label)?.[1] ?? 'WASM 模块';
};
/**
 * 2026-12-14 《加密位置从值出发》S5：页面把加密交给了浏览器自带的 crypto.subtle。记录到的 encrypt / sign / digest 和 importKey 的实参
 * （call-recorder.ts 的 subtleArgs）在本地按 WebCrypto 重算（core/subtle-match.ts），算出来的字节在这个值里才写：加密方式、密钥、IV、明文。
 * located：前面已经定了加密位置，这里只写加密方式；没定时加密位置是调用 crypto.subtle 的那一行。没对上：空数组；用户已经点了别的字段：null
 */
async function subtleVerdictLines(r: NetworkRequestInfo, f: WireField, located: boolean, alive: () => boolean): Promise<HTMLElement[] | null> {
  const rows = nativeCalls.filter((c) => typeof c.what === 'string' && c.what.startsWith('subtle-') && c.what !== 'subtle-decrypt' && c.time <= r.time + 300);
  if (!rows.some((c) => c.what !== 'subtle-import')) return [];
  const v = isBinaryString(f.value) ? f.value : f.value.trim();
  let hit: SubtleHit | null = null;
  try { hit = await subtleMatch(v, rows.map((c) => ({ seq: c.seq, time: c.time, what: String(c.what), args: c.args }))); } catch { hit = null; }
  if (!alive()) return null;
  if (!hit) return [];
  const call = rows.find((x) => x.seq === hit!.seq);
  const out: HTMLElement[] = [provHead('ok', '加密方式', hit.algo + '（浏览器自带的 crypto.subtle）')];
  const ps: ParamRow[] = [];
  if (hit.key) ps.push({ k: '密钥', v: hit.key, m: hit.key.length / 2 + ' 个字节，十六进制 · 页面用 crypto.subtle.importKey 导入的原始密钥' });
  if (hit.iv) ps.push({ k: 'IV', v: hit.iv, m: hit.iv.length / 2 + ' 个字节，十六进制' });
  if (hit.counter) ps.push({ k: 'counter', v: hit.counter, m: hit.counter.length / 2 + ' 个字节，十六进制' });
  if (hit.additionalData) ps.push({ k: '附加数据', v: hit.additionalData, m: hit.additionalData.length / 2 + ' 个字节，十六进制' });
  const bytes = Uint8Array.from((hit.data.match(/../g) ?? []).map((x) => parseInt(x, 16)));
  let text: string | null = null;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); if (/[\u0000-\u0008\u000e-\u001f]/.test(text)) text = null; } catch { text = null; }
  ps.push(text !== null ? { k: hit.algo.startsWith('AES') ? '明文' : '消息', v: text, m: bytes.length + ' 个字节，UTF-8' } : { k: hit.algo.startsWith('AES') ? '明文' : '消息', v: hit.data, m: bytes.length + ' 个字节，十六进制' });
  out.push(paramBox(ps));
  const enc = { base64: 'Base64', base64url: 'URL 写法的 Base64', hex: '十六进制', raw: '原始字节' }[hit.enc];
  const n = hit.out.length / 2;
  const head = hit.at > 0 ? '前 ' + hit.at + ' 个字节' + (hit.iv && hit.at === hit.iv.length / 2 && hit.prefix.endsWith(hit.iv) ? '就是 IV' : '是另外拼上的') + '，' : '';
  const sp = /^[A-Za-z]/.test(enc) ? ' ' : '';
  out.push(provLine('info', hit.whole ? '这个值就是 crypto.subtle 算出来的 ' + n + ' 个字节，写成' + sp + enc
    : '这个值是' + sp + enc + '：' + head + '从第 ' + (hit.at + 1) + ' 个字节起的 ' + n + ' 个字节是 crypto.subtle 算出来的' + (hit.algo === 'AES-GCM' ? '（密文连同 16 个字节的校验值）' : '')));
  if (!located && call?.frames[0]) {
    const what = String(call.what).replace('subtle-', '');
    // 2026-12-18 用户（截图圈出调用栈上面的「加密位置：…」）：「所有网站都不要这句话，我自己会点击下面的栈的」。第一行标绿的就是位置
    out.push(provHead('info', '这次加密调用的调用栈', '', { hint: '点一行在代码里定位；加密位置标在行上' }));
    call.frames.slice(0, 8).forEach((fr, i) => out.push(callFrameRow(fr, i === 0 ? '加密位置：这里调用了 crypto.subtle.' + what : '再往上 #' + i, i === 0)));
  }
  return out;
}
async function recordedVerdictLines(r: NetworkRequestInfo, f: WireField, alive: () => boolean, progress: (text: string) => void): Promise<RecordedVerdict | null> {
  const out: HTMLElement[] = [];
  const res: RecordedVerdict = { lines: out, settled: false, note: '' };
  if (!cryptoCalls.length) return res;
  progress('正在核对「' + f.path + '」的加密方式：对记录到的 ' + cryptoCalls.length + ' 次加密调用…');
  // 发这次请求之前的在前（离得最近的最先），之后的排在后面
  const byIdEarly = new Map(cryptoCalls.map((c) => [c.seq, c]));
  const before = cryptoCalls.filter((c) => c.time <= r.time + 300).sort((a, b) => b.time - a.time || b.seq - a.seq);
  const after = cryptoCalls.filter((c) => c.time > r.time + 300).sort((a, b) => a.time - b.time || a.seq - b.seq);
  // 加密函数入口上记到的在前（参数、返回值都是它自己的），算法内部的函数上记到的在后
  const inner = (c: CallRecordRow): number => Number(c.kind === 'core');
  const calls: RecordedCall[] = [...before, ...after].sort((a, b) => inner(a) - inner(b)).slice(0, 800).map((c) => ({ id: c.seq, args: c.args, ...(c.ret ? { ret: c.ret } : {}) }));
  // 重算只用加密函数自己这一帧读到的值（算法内部的函数：消息在调用它的那几层手里，连往上几帧的一起）；下标仍然对着 c.args
  for (const x of calls) { const row = byIdEarly.get(x.id); if (row && row.kind !== 'core') x.args = x.args.map((a) => (a.frame === 0 ? a : { name: a.name, frame: a.frame })); }
  const byId = new Map(cryptoCalls.map((c) => [c.seq, c]));
  const findings = [...cryptoBy.values()].map((c) => c.findings).filter((x) => x.length);
  // 二进制的值（整段请求体）：头尾的字节也是值的一部分，不去
  const v = isBinaryString(f.value) ? f.value : f.value.trim();
  const hexish = /^[0-9a-f]+$/i.test(v);
  const search = await localTry<CallSearch>({ job: 'match-calls', value: v, calls, findings, maxMs: 2500, slice: hexish && v.length % 2 === 0 && !digestsOfSize(v.length / 2).length }, 'field', '加密方式核对：对记录到的加密调用出错');
  if (!alive()) return null;
  // 2026-12-08 birdreport：消息里有请求体加密前的明文时，标成「请求体加密前的明文」（原来标的是碰巧读到它的那次调用的变量）
  const atoms = [...bodyPlainAtoms(r, f), ...requestAtoms(wireFieldsOf(r), { method: r.method, url: r.url, ...(r.postData !== undefined ? { postData: r.postData } : {}) }, f)];
  const when = (c: CallRecordRow): string => (c.time <= r.time + 300 ? '发这次请求之前 ' + fmtAgo(Math.max(0, r.time - c.time)) : '发这次请求之后 ' + fmtAgo(c.time - r.time) + '（同样的输入又算了一次）');
  const formula = (m: CallMatch, c: CallRecordRow): string => {
    const name = (m.hmac ? 'HMAC-' : '') + m.kind;
    const arg = (i: number | undefined): string => (i === undefined ? '' : '变量 ' + (c.args[i]?.name ?? '?'));
    return name + '(' + (m.hmac ? '密钥 = ' + arg(m.key) + '，消息 = ' + arg(m.msg) : arg(m.msg)) + ')' + (m.slice ? ' 的十六进制（共 ' + m.slice.of + ' 个字符）的第 ' + (m.slice.from + 1) + '～' + m.slice.to + ' 个字符' : '，写成' + (/^[A-Za-z]/.test(m.output ?? '') ? ' ' : '') + m.output);
  };
  /** 已经写过来历的密钥（字段的名字和值常常用同一个密钥） */
  const keysShown = new Set<string>();
  const inputs = async (m: CallMatch, c: CallRecordRow): Promise<boolean> => {
    const msg = m.msg !== undefined ? c.args[m.msg] : undefined;
    const key = m.key !== undefined ? c.args[m.key] : undefined;
    // 2026-12-07 用户：消息、密钥放进一个框（和 AES 的密钥框一样），怎么拼成的写在框下面
    const ps: { row: ParamRow; formula: string | null; notes: HTMLElement[] }[] = [];
    const extra: ParamRow[] = [];
    if (msg) { const p = await explainCallParam('消息', msg, m.msgAs, atoms, alive, c); if (!p) return false; ps.push(p); }
    const kt = key ? (key.s !== undefined ? 's' + key.s : 'h' + key.h) : '';
    if (key && keysShown.has(kt)) extra.push({ k: '密钥', v: key.s ?? key.h ?? '', m: '与上面的是同一个' });
    else if (key) { keysShown.add(kt); const p = await explainCallParam('密钥', key, m.keyAs, atoms, alive, c); if (!p) return false; ps.push(p); }
    if (ps.length || extra.length) out.push(...paramsBlock(ps, extra));
    for (const ch of m.changes ?? []) out.push(provLine('warn', '与标准 ' + (m.kind ?? '').replace('改过的 ', '') + ' 不同的地方：' + ch + '（别的都与标准相同：只换这几个常量就算出了线上的值）'));
    return true;
  };
  // 2026-12-05 SM2（知网登录的 pwd）：记录到了加密内部的 SM3 调用（输入里有曲线上的 x2、y2）：在本地核对出 C3、C2 的先后和明文
  const sm2c = parseSm2Cipher(v);
  let sm2v: { v: Sm2Verified; call: CallRecordRow; outer: CallRecordRow | null; when: string } | null = null;
  if (sm2c) {
    const seen = new Set<string>();
    const sm2In: string[] = [];
    const owners: CallRecordRow[] = [];
    for (const c of [...before, ...after].slice(0, 800)) {
      for (const a of c.args) {
        if (a.h === undefined || a.h.length < 128 || seen.has(a.h)) continue;
        seen.add(a.h);
        sm2In.push(a.h);
        owners.push(c);
      }
    }
    if (sm2In.length) progress('正在核对「' + f.path + '」：用记录到的 SM3 输入核对 SM2 的密文…');
    const got = sm2In.length ? await localTry<Sm2Verified | null>({ job: 'sm2-match', value: v, inputs: sm2In }, 'field', '加密方式核对：用记录到的 SM3 输入核对 SM2 的密文出错') : null;
    if (!alive()) return null;
    const call = got ? owners[got.index] : undefined;
    if (got && call) {
      // 包着这次 SM3 调用的加密函数那一次（参数里有明文、公钥，调用栈从它开始）：在它之前进去、那时还没返回的，离它最近的一层
      // （加密函数没有返回的断点时没有返回的时刻：取它之前最后进去的那一次）
      const outer = cryptoCalls.filter((x) => x !== call && x.what === 'cipher' && x.in !== undefined && call.in !== undefined && x.in < call.in && (x.out === undefined || call.in < x.out) && (!x.waits || ranIn(call, x, true)) && call.time - x.time < 5000)
        .sort((a, b) => (b.in ?? 0) - (a.in ?? 0))[0] ?? null;
      sm2v = { v: got, call, outer, when: when(call) };
    }
  }
  // 2026-12-06 nhsa 的 signData（sm-crypto 的 doSignature，私钥写在脚本里）：SM2 签名带随机数，每次都不同，拿参数重算比不上。
  // 只能验：记录到的调用里有私钥（算出公钥）或公钥的，用它对这次调用的各个参数验这个签名（core/sm2.ts 的 sm2SignMatch）
  let sm2s: { m: Sm2SignMatch; call: CallRecordRow } | null = null;
  const sigBytes = !sm2v ? valueShape(v).bytes : null;
  if (sigBytes && (sigBytes.length === 64 || (sigBytes[0] === 0x30 && sigBytes.length >= 8 && sigBytes.length <= 74))) {
    const keyish = (a: CallValue): boolean => { const t = (a.h ?? a.s ?? '').trim(); return /^(?:00)?[0-9a-fA-F]{64}$/.test(t) || /^(?:04)?[0-9a-fA-F]{128}$/.test(t); };
    const cand = [...before, ...after].filter((c) => !c.args.some((a) => a.big) && c.args.some(keyish)).sort((a, b) => Number(b.what === 'sign') - Number(a.what === 'sign')).slice(0, 200);
    if (cand.length) {
      progress('正在核对「' + f.path + '」：用记录到的密钥验 SM2 签名…');
      const sigCalls = cand.map((c) => ({ id: c.seq, args: c.args.map((a) => (a.s !== undefined ? { s: a.s } : a.h !== undefined ? { h: a.h } : {})) }));
      const got = await localTry<Sm2SignMatch | null>({ job: 'sm2-sign-match', value: v, calls: sigCalls, maxMs: 3000 }, 'field', '加密方式核对：验 SM2 签名出错');
      if (!alive()) return null;
      const call = got ? byId.get(got.id) : undefined;
      if (got && call) sm2s = { m: got, call };
    }
  }
  // 2026-12-16：发这次请求之前的里面，参数没有记全的（partial）有几次。对不上、重算不出的可能就是它们：不说没有记录到，也不说算法不标准。
  // 记到了返回值、返回的又不是这个值的，不是算它的那一次，不算在内（返回时才读变量的里面，没有记全的不少）；SM2 里面的 SM3 返回 32 个字节
  const missed = before.filter((c) => c.partial && !c.ret).length, gaps = sm2c ? before.filter((c) => c.partial && (!c.ret || (c.ret.h ?? c.ret.s ?? '').length === 64)).length : missed;
  const sm2Note = '记录到 ' + cryptoCalls.length + ' 次加密调用，' + (gaps ? '记下的参数里没有 SM2 加密内部的 SM3 的输入（' : '里面没有 SM2 加密内部的 SM3 调用（输入是 ') + 'x2 ‖ 明文 ‖ y2、或以 x2 ‖ y2 开头的那种）：C3 和 C2 的先后、明文核对不了'
    + (callRec.startedAt > r.time ? (sameThroughLoad(r, f) ? '。这次请求是开始记录之前发的：' + recomputeHint(r, f) : '。这次请求是开始记录之前发的：让页面再发一次，点新的那一次请求')
      : !callRec.active && callRec.stoppedAt && r.time > callRec.stoppedAt ? '。这次请求是停止记录之后发的：点记录期间发的那一次请求，或点「再记录」后让页面再发一次'
      : gaps ? '（发这次请求之前有 ' + gaps + ' 次调用的参数没有记全，SM3 的那次可能就在里面；也可能是页面里算 SM3 的函数没认出来，或没有记录到）' : '（页面里算 SM3 的函数没认出来，或没有记录到）');
  // RSA：记录到的模幂调用（底数、指数、模、返回值都是大整数）里，返回值就是这个值的那一次，在本地重算核对
  const bigCalls: BigCall[] = [...before, ...after].filter((c) => c.ret?.big && c.ret.h).slice(0, 200).map((c) => ({ id: c.seq, nums: c.args.filter((a) => a.big && a.h && a.frame === 0).map((a) => ({ name: a.name, hex: a.h! })), ret: c.ret!.h! }));
  // 同一次记录里读到的字符串（外面那层 encryptedString 收到的参数……）：底数正着、倒着都读得通时按它定方向（2026-12-07 网易云音乐）
  const recTexts = bigCalls.length ? [...new Set([...before, ...after].flatMap((c) => [...c.args.map((a) => a.s), c.ret?.s]).filter((s): s is string => typeof s === 'string' && s.length >= 1 && s.length <= 512))].slice(0, 400) : [];
  const rsa = bigCalls.length ? await localTry<RsaVerdict | null>({ job: 'rsa-match', value: v, calls: bigCalls, maxMs: 2000, texts: recTexts }, 'field', '加密方式核对：重算记录到的模幂出错') : null;
  if (!alive()) return null;
  const rsaCall = rsa ? byId.get(rsa.id) ?? null : null;
  const matches = search?.matches ?? [];
  const recomputed = matches.find((m) => m.how === 'recomputed');
  // 返回了这个值的调用里最里面的那一个：没有别的返回这个值的调用是在它执行期间发生的（外面几层只是把它传出来）
  // WASM 导出函数返回的是数：短的值（0、10 这种）碰巧相等的多，不算（2026-12-06 spa14）
  const returnedAll = matches.filter((m) => m.how !== 'recomputed').map((m) => ({ m, c: byId.get(m.id)! })).filter((x) => !!x.c && (x.c.kind !== 'wasm' || v.length >= 6));
  let innermost = returnedAll[0] ?? null;
  /** 外面几层：也返回了这个值、算出它的那次调用是在它们执行期间发生的（由里到外） */
  let outer: CallRecordRow[] = [];
  if (innermost) {
    const first = innermost.c;
    const root = returnedAll.filter((x) => x.c === first || mayNest(first, x.c)).sort((a, b) => (a.c.in ?? 0) - (b.c.in ?? 0))[0];
    const within = returnedAll.filter((x) => x.c === root.c || mayNest(x.c, root.c)).sort((a, b) => (a.c.out ?? 1e15) - (b.c.out ?? 1e15));
    innermost = within[0] ?? innermost;
    const me = innermost.c;
    outer = returnedAll.filter((x) => x.c !== me && mayNest(me, x.c)).map((x) => x.c).sort((a, b) => (b.in ?? 0) - (a.in ?? 0));
  }
  const returned = innermost?.m;
  let shown: CallRecordRow | null = null;
  let produced = false;
  /** 记录到的那次调用外面，库里一层层把同一个值传出来的加密函数有几帧（libraryLayers）：加密位置在它们外面 */
  let through = 0;
  /** 「加密位置」那个标题在 out 里的位置（-1：还没有这个标题，放在调用栈前面） */
  let placeAt = -1;
  const marksOf = (m: CallMatch, c: CallRecordRow): { what: string; verb: string; value: CallValue }[] => [
    ...(m.msg !== undefined && c.args[m.msg] ? [{ what: '消息', verb: '拼成', value: c.args[m.msg] }] : []),
    ...(m.key !== undefined && c.args[m.key] ? [{ what: '密钥', verb: '给出', value: c.args[m.key] }] : []),
  ];
  let shownMarks: { what: string; verb: string; value: CallValue }[] = [];
  if (sm2v && sm2c) {
    // SM2：加密位置是调用栈上第一个不在加密库里的帧（业务代码里调用加密的那一处）
    const l = await sm2VerdictLines(sm2c, sm2v, '', false, alive, progress);
    if (!l) return null;
    out.push(...l);
    shown = sm2v.outer ?? sm2v.call;
    res.settled = true;
    res.located = true;
  } else if (sm2s) {
    const { m, call: c } = sm2s;
    shown = c;
    const shape = valueShape(v);
    const hashText = m.hash === 'za' ? 'SM3withSM2：摘要 = SM3(Z ‖ 消息)，Z 由用户 ID 和公钥按标准算出' : m.hash === 'sm3' ? '摘要 = SM3(消息)，不带 Z 值' : '传进去的消息本身就是摘要';
    out.push(provHead('ok', '加密方式', 'SM2 签名（' + hashText + '）'));
    out.push(provLine('info', '这个值 = 用' + (m.keyKind === 'private' ? '私钥' : '公钥对应的私钥') + '对消息做的 SM2 签名：r、s 两个 32 字节的整数'
      + (m.der ? '按 DER 写' : '接在一起') + '，写成' + (shape.enc === 'base64' || shape.enc === 'base64url' ? ' Base64' : '十六进制')
      + '。签名里有随机数，同样的消息每次签出来都不同，所以不重算比对，用公钥验签'));
    // 2026-12-07 用户（截图：SM2 签名的几行）：消息、私钥、公钥、用户 ID 放进一个框（和 AES 的密钥框一样），消息怎么拼成的写在框下面
    const msgArg = c.args[m.msg];
    const keyArg = c.args[m.key];
    const ps: { row: ParamRow; formula: string | null; notes: HTMLElement[] }[] = [];
    if (msgArg) { const p = await explainCallParam('消息', msgArg, m.msgAs === 'utf8' ? undefined : m.msgAs, atoms, alive, c); if (!p) return null; ps.push(p); }
    if (keyArg) { const p = await explainCallParam(m.keyKind === 'private' ? '私钥' : '公钥', keyArg, undefined, atoms, alive, c); if (!p) return null; ps.push(p); }
    const extra: ParamRow[] = [];
    if (m.keyKind === 'private') extra.push({ k: '公钥', v: m.publicKey, m: m.publicKey.length / 2 + ' 个字节，十六进制 · 由私钥算出，验签用这个' });
    if (m.hash === 'za' && m.userId !== undefined) extra.push({ k: '用户 ID', v: m.userId, m: m.userId.length + ' 个字符 · 算 Z 值用的' + (m.userId === '1234567812345678' ? '（标准的默认值）' : '') });
    out.push(...paramsBlock(ps, extra));
    out.push(provEvidence('依据：' + when(c) + '页面调用了 ' + c.label + '，用记录到的' + (m.keyKind === 'private' ? '私钥算出公钥' : '公钥') + '，对记录到的消息按标准 SM2 验这个值，验签通过'
      + (returned && returned.id === c.seq ? '；它的返回值' + (returned.retAs === 'hex' ? '（十六进制写的）' : '') + '换成' + (returned.output ?? '') + '就是这个值' : '')
      + '——消息、密钥、算法有一样不对都验不过'));
    shownMarks = [...(msgArg ? [{ what: '消息', verb: '拼成', value: msgArg }] : []), ...(keyArg ? [{ what: m.keyKind === 'private' ? '私钥' : '公钥', verb: '给出', value: keyArg }] : [])];
    produced = c.kind === 'traced' || c.kind === 'named' || c.kind === 'shape';
    res.settled = true;
    res.located = true;
  } else if (recomputed) {
    const c = byId.get(recomputed.id)!;
    shown = c;
    const name = (recomputed.hmac ? 'HMAC-' : '') + recomputed.kind;
    out.push(provHead('ok', '加密方式', name + (recomputed.changes ? '（不是标准的：常量改过，改的地方见下面）' : '（标准的）')));
    out.push(provLine('info', '这个值 = ' + formula(recomputed, c)));
    if (!(await inputs(recomputed, c))) return null;
    out.push(provEvidence('依据：' + when(c) + '页面调用了 ' + c.label + '，拿当时记录到的参数在本地' + (recomputed.changes ? '按改过的常量' : '按标准实现') + '重算，' + (recomputed.slice ? '结果里取出来的一段与这个值一个字符不差' : '结果与这个值一个字符不差')));
    shownMarks = marksOf(recomputed, c);
    res.settled = true;
  } else if (rsa && rsaCall) {
    // 加密位置：模幂是库的最里面一层，调用栈上第一个不在库里的帧就是业务代码里调用加密的那一处
    shown = rsaCall;
    // 2026-12-08 birdreport：JSEncrypt 和调用它的 beforeSend 写在同一个脚本里，只按「第一个不在库那个脚本里的帧」标到了 jQuery 的 ajax。
    // 外面一层层也返回这个值的加密函数（RSAKey.encryptLong、JSEncrypt.encryptLong）是库里的几层，加密位置在它们外面那一帧（和别的加密一样，见 libraryLayers）
    through = libraryLayers(rsaCall, returnedAll.filter((x) => x.c !== rsaCall && mayNest(rsaCall, x.c)).map((x) => x.c).sort((a, b) => (b.in ?? 0) - (a.in ?? 0)));
    const l = await rsaLines(rsa, rsaCall, r, when(rsaCall), alive);
    if (!l) return null;
    out.push(...l);
    res.settled = rsa.padding.kind !== 'unknown';
    res.located = true;
    if (!res.settled) res.note = 'RSA 的模幂核对上了，填充对不上已知的几种';
  } else if (returned && byId.get(returned.id)?.kind === 'wasm') {
    // 2026-12-06 spa14：WASM 导出函数的返回值。加密位置是调用它的那一行（调用栈第 1 帧），算法看函数体
    const c = byId.get(returned.id)!;
    shown = c;
    placeAt = out.length;
    out.push(provHead('ok', '加密位置', c.label));
    const w = await wasmVerdictLines(c, v, r, f, alive);
    if (!w) return null;
    // 2026-12-08 用户：「加密方式要写在加密位置的前面」：函数体核对出了加密方式的，加密方式、算式、参数这几行挪到加密位置前面
    if (w.settled) { out.splice(placeAt, 0, ...w.lines); placeAt += w.lines.length; } else out.push(...w.lines);
    res.settled = w.settled;
    res.located = true;
    if (!w.settled) res.note = w.note;
  } else if (returned) {
    const c = byId.get(returned.id)!;
    shown = c;
    // 标题先写函数占着位置：调用栈看完之后换成标出来的那一帧
    placeAt = out.length;
    out.push(provHead('ok', '加密位置', c.label));
    out.push(provEvidence('依据：' + when(c) + (c.frames.length > 1 ? '页面从这一处调用了 ' : '页面调用了 ') + c.label + '，'
      + (returned.how === 'returned' ? '它的返回值就是这个值'
        // 整段请求体是二进制：它返回的字节原样发了出去
        : returned.how === 'returned-bytes' && returned.output === BINARY_OUTPUT ? '它返回的字节原样就是这段请求体'
        : returned.how === 'returned-bytes' && returned.retAs === 'raw' ? '它返回的是一串原始字节（每个字符一个字节），写成' + (/^[A-Za-z]/.test(returned.output ?? '') ? ' ' : '') + returned.output + '就是这个值'
        : returned.how === 'returned-bytes' && returned.retAs ? '它返回的是' + (returned.retAs === 'hex' ? '十六进制' : ' Base64 ') + '写的字节，换成' + (/^[A-Za-z]/.test(returned.output ?? '') ? ' ' : '') + returned.output + '就是这个值'
        : returned.how === 'returned-bytes' ? '它返回的字节写成' + (/^[A-Za-z]/.test(returned.output ?? '') ? ' ' : '') + returned.output + '就是这个值' : '这个值是它的返回值里的一段')));
    // 加密函数：记录到的参数当密钥，在本地按标准算法解开了，算法也就确定了
    const sources: SecretSource[] = c.args.filter((a) => (a.s ?? a.h ?? '').length <= 4096).map((a) => (a.s !== undefined ? { from: '记录到的变量 ' + a.name, text: a.s, near: true } : { from: '记录到的变量 ' + a.name, bytes: (a.h!.match(/../g) ?? []).map((x) => parseInt(x, 16)), near: true }));
    const shape = valueShape(v);
    if (c.what === 'cipher' && sources.length && shape.bytes && shape.bytes.length >= 8) {
      const cr = await localTry<CipherResult>({ job: 'cipher', value: v, sources, maxMs: 1500 }, 'field', '加密方式核对：用记录到的参数解密出错');
      if (!alive()) return null;
      if (cr?.hit) {
        const h = cr.hit;
        const m: HTMLElement[] = [provHead('ok', '加密方式', cipherName(h) + (h.padding && h.padding !== 'None' ? '，填充 ' + (h.padding === 'Zero' ? '补 0' : h.padding) : ''))];
        const det = hitDetails(h);
        if (!(await withParamOrigins(h, det, r, f.where + ' ' + f.path, alive, f))) return null;
        m.push(...det);
        if (h.text !== null) { m.push(provHead('info', '解开后的明文', '')); m.push(bodyBlock(h.text, { plain: true })); }
        // 2026-12-08 用户：「加密方式要写在加密位置的前面」：加密方式、密钥、解开后的明文这几行挪到加密位置前面
        out.splice(placeAt, 0, ...m);
        placeAt += m.length;
        res.settled = true;
      }
    }
    res.located = true;
    produced = c.kind === 'traced' || c.kind === 'named' || c.kind === 'shape';
    through = libraryLayers(c, outer);
    // 外面几层也返回这个值：传给它们的值（明文常常在外面一层手里）
    for (const o of outer.slice(0, 3)) {
      const own = o.args.filter((a) => a.frame === 0 && !a.local && a.s !== undefined && a.s.length >= 4).slice(0, 3);
      const fr = o.frames[0];
      const texts: string[] = [];
      for (const a of own) {
        const parts = (await localTry<TextPart[]>({ job: 'explain-text', text: a.s!, atoms: atoms.filter((x) => x.kind !== 'salt').map((x) => ({ label: x.label, text: x.text })) }, 'field', '加密方式核对：拆参数出错')) ?? [{ text: a.s! }];
        if (!alive()) return null;
        texts.push(a.name + ' = ' + quoteShort(a.s!) + (parts.some((x) => x.label) ? '（= ' + parts.map((x) => x.label ?? quoteShort(x.text)).join(' + ') + '）' : ''));
      }
      out.push(provLink('info', '往外一层：' + o.label + ' 也返回这个值（上面那次调用是在它执行期间发生的，点这里定位）' + (texts.length ? '；传给它的值' + (own.some((a) => a.held) ? '（对象的内容是返回时读的）' : '') + '：' + texts.join('，') + (o.partial ? '（' + o.partial + '）' : '') : ''),
        '在代码里定位这个函数', () => { if (fr) void jumpToFunction({ scriptId: fr.scriptId, lineNumber: fr.lineNumber, columnNumber: fr.columnNumber }, true).then((why) => { if (why) setStatus('定位：' + why); }); }));
    }
    // SM2 的密文：算法只看值就定了（结论在上面），这里只差 C3、C2 的先后和明文——不写「重算不出」「传给它的值」
    if (!res.settled && sm2c) res.note = sm2Note;
    else if (!res.settled) {
      // 重算用的是每一次调用的参数：这次调用自己的没有记全的写原因，别的写有几次
      const others = missed + new Set([...before, ...outer].filter((x) => x.partial && x.ret && returnedAll.some((y) => y.c === x))).size;
      const lack = c.partial ? '（' + c.partial + '，不能靠这个说算法不标准）' : others ? '（记录到的调用里有 ' + others + ' 次的参数没有记全，不能靠这个说算法不标准）' : '';
      res.note = (produced ? c.label + ' 不是认出的标准算法入口；' : '') + '拿这次调用的参数按标准的' + (search?.kinds.length ? ' ' + search.kinds.join('、') + '（连同 HMAC）' : '摘要') + '重算不出这个值' + (c.what === 'cipher' ? '，当密文用这些参数当密钥也解不开' : '')
        + (lack ? lack : produced ? '：算法是页面自己写的，或在标准算法外面又处理过（它的代码见下面「加密位置」里标着「算出这个值的函数」的那一行）' : '');
      // 过程从最外面那个也返回这个值的函数写起（往里追之后，最里面返回这个值的常常只是把几段接起来的那个函数）
      const procTop = outer.length ? outer[outer.length - 1] : c;
      if (produced) { try { res.process = await processLines(procTop, alive); if (!alive()) return null; } catch (e: any) { rtLog('warn', '写加密过程出错：' + String(e?.message ?? e)); } }
      if (res.process?.length) res.note = procTop.label + ' 不是认出的标准算法入口，拿记录到的参数按标准的' + (search?.kinds.length ? ' ' + search.kinds.join('、') + '（连同 HMAC）' : '摘要') + '重算不出这个值' + (c.what === 'cipher' || procTop.what === 'cipher' ? '，当密文用这些参数当密钥也解不开' : '') + (lack || '：叫不出它是哪种算法') + '。它这次是怎么算的，见下面的加密过程';
      // 2026-12-07 93（本地复现易盾的 fp）：返回这个值的函数这次只是读出存着的值（getFp 先读本地存储）：值和刷新前一样，时间戳也没变
      if (keptFromBefore(r, f)) res.note += '。这次的值和刷新前一样，这次调用可能只是读出存着的值，没有重算：' + recomputeHint(r, f);
      const st = traceStatusLine(c);
      // 有过程时：结论（这个值最早是从哪个函数里出来的）照写；「再发一次请求接着追」不写了，过程里哪一步还没追进去，那一步自己写着
      if (st && (!res.process?.length || /最早是从这个函数里出来的/.test(st.textContent ?? ''))) out.push(st);
      // 传给它的值（明文）：只列它自己这一帧的；与请求里的值相同的写出来
      const own = c.args.filter((a) => a.frame === 0 && !a.local);
      const list = (own.length || c.args.some((a) => a.local) ? own : c.args).slice(0, 6);
      // 返回时才读到的：它自己的变量、可能重新赋值过的参数另外列（见 CallRecordValue.local）；和返回值一样的不写
      const vars = c.args.filter((a) => a.local && !(a.s !== undefined ? a.s === c.ret?.s : a.h === c.ret?.h)).slice(0, Math.max(0, 6 - list.length));
      // 2026-12-16：它自己的一个也没记下时，列的是调用它的那几层里的变量，不说成传给它的，也不拿它们定加密位置
      const passed = c.partial && !own.length ? '变量 ' : '参数 ';
      out.push(provLine('info', list.length && passed === '变量 ' ? '这次调用传给它的值没有记到（' + c.partial + '）。调用它的那几层里的变量（' + list.length + ' 个）：' : list.length ? '这次调用传给它的值（' + list.length + ' 个' + (list.some((a) => a.held) ? '；对象的内容是返回时读的' : '') + (c.partial ? '；' + c.partial : '') + '）：' : c.partial ? '这次调用传给它的值没有记到（' + c.partial + '）' : '这次调用没有读到传给它的字符串或字节（参数是对象、数字，或没有参数）'));
      for (const a of [...list, ...vars]) {
        const word = a.local === 'own' ? '变量 ' : a.local ? '参数 ' : passed;
        if (a === vars[0]) out.push(provLine('info', vars.some((x) => x.local === 'changed') ? '它返回时的值（' + vars.length + ' 个；参数在函数里可能改过）：' : '它返回时的变量（' + vars.length + ' 个）：'));
        if (a.s !== undefined && a.s.length >= 4) {
          const l = await explainCallValue(word + a.name, a, undefined, atoms, alive, c);
          if (!l) return null;
          out.push(...l);
          if (word === '参数 ' && a.s.length >= 8 && shownMarks.length < 3) shownMarks.push({ what: '参数 ' + a.name + ' ', verb: '给出', value: a });
        } else {
          out.push(provLine('info', word + a.name + (a.frame > 0 ? '（往上第 ' + a.frame + ' 帧）' : '') + (a.h !== undefined ? '（' + a.h.length / 2 + ' 个字节，十六进制）' : '（' + (a.s ?? '').length + ' 个字符）') + '：'));
          out.push(bodyBlock(a.h ?? a.s ?? '', a.h !== undefined ? { encoded: true } : { plain: true }));
        }
      }
    }
  } else if (sm2c) res.note = sm2Note;
  else {
    const n = before.length;
    // 往里追的起点是不是这个字段（请求头的名字不分大小写）
    const seedIsThis = !!callRec.seedField && callRec.seedField.toLowerCase() === (f.where === 'header' ? f.path.toLowerCase() : f.path.toLowerCase());
    const carried = carriedOverText(r, f);
    // 参数记全了、返回值没有记到的：可能就是算它的那一次
    const unseen = before.filter((c) => !c.partial && returnUnseen(c));
    res.note = '记录到 ' + cryptoCalls.length + ' 次加密调用（发这次请求之前的 ' + n + ' 次' + (gaps ? '，其中 ' + gaps + ' 次的参数没有记全，也没有记到返回值' : '') + (unseen.length ? (gaps ? '，另有 ' : '，其中 ') + unseen.length + ' 次没有记到返回值' : '') + '）：' + (gaps || unseen.length ? '记到的返回值里没有这个值' : '没有哪一次的返回值是这个值') + (search?.kinds.length ? '，拿它们的参数按标准的 ' + search.kinds.join('、') + '（连同 HMAC）重算也算不出' : '')
      + (search?.timedOut ? '（调用太多，没对完）' : '') + (callRec.startedAt > r.time ? (sameThroughLoad(r, f) ? '。这次请求是开始记录之前发的：' + recomputeHint(r, f) : '。这次请求是开始记录之前发的：让页面再发一次，点新的那一次请求')
        : !callRec.active && callRec.stoppedAt && r.time > callRec.stoppedAt ? '。这次请求是停止记录之后发的，算它的那几次调用没有记录：点记录期间发的那一次请求，或点「再记录」后让页面再发一次'
        : keptFromBefore(r, f) ? '。' + recomputeHint(r, f)
        : carried ? '。' + carried
        : (gaps ? '。参数没有记全的' + (unseen.length ? '、没有记到返回值的（' + unseenLabels(unseen) + '）' : '') + '可能就是算它的那一次，不能靠重算不出说算法不标准；也可能算出来之后又处理过，或者算它的函数没有记录'
          : unseen.length ? '。没有记到返回值的可能就是算它的那一次（' + unseenLabels(unseen) + '）；也可能算出来之后又处理过，或者算它的函数没有记录' : '。算它的函数不在记录着的函数里（名字被压缩了、算法是页面自己写的），或者算出来之后又处理过')
          + (callRec.seeds && seedIsThis ? '；正在从写「' + callRec.seedField + '」的函数往里追（已追到 ' + recPoints.filter((m) => m.kind === 'traced' && m.depth >= 1 && m.ok).length + ' 个函数）：每发一次请求追深一层，' + (sameThroughLoad(r, f) ? recomputeHint(r, f) : '让页面再发一次，再点新请求里的这个字段')
            // 2026-12-08 birdreport：点的是 x-captcha-ticket，记录是从写 sign 的函数开始追的，原来照样说「正在从写「sign」的函数往里追」
            : callRec.seeds ? '；这次记录是从写「' + callRec.seedField + '」的函数往里追的，追不到这个字段' + (callRec.active ? '：要从这个字段追，先点「停止记录」，再点这个字段下面的「记录加密调用」' : '：点「再记录」会从这个字段的写入位置所在的函数往里追')
            : callRec.active ? '' : '；点「再记录」会从这个字段的写入位置所在的函数往里追'));
  }
  if (shown) {
    res.frames = shown.frames.map((x) => ({ scriptId: x.scriptId, lineNumber: x.lineNumber, columnNumber: x.columnNumber }));
    // 库里一层层传出来的：调用栈按认出的加密函数写（加密函数、加密库里的外层、这里调用了加密），不写「算出这个值的函数」
    // 2026-12-18 a0 复核 lark：库里调用它的那几层（encryptedString 调用 BarrettMu_powMod）原来写「加密函数内部」，读起来像在它里面，改成「加密库里的外层」
    const st = await callStackRows(shown, shownMarks, alive, produced && !through, '加密', 'field', through);
    if (!st) return null;
    // 2026-12-18 用户（截图圈出调用栈上面的「加密位置：…」）：「所有网站都不要这句话，我自己会点击下面的栈的」。调用栈里标绿的那一行就是位置，上面不再写；
    // 占着位置的标题留着、不显示（后面按 placeAt 往它前面插加密方式那几行）。调用栈里没有标出来的才写（同解密位置，见 decryptPlaceLines）
    if (st.place && placeAt >= 0) out[placeAt].style.display = 'none';
    // 没有标题的（只有一帧）：这一段从调用栈的第一行起
    if (placeAt < 0 && st.rows.length) placeAt = out.length;
    res.rowsAt = out.length;
    out.push(...st.rows);
  }
  if (placeAt >= 0) res.placeAt = placeAt;
  // 字段的名字也是算出来的（一串十六进制）：同样拿记录到的调用去对
  if (/^[0-9a-f]{16,}$/i.test(f.field) && !/[.[]/.test(f.path)) {
    const ns = await localTry<CallSearch>({ job: 'match-calls', value: f.field, calls, findings, maxMs: 2500, slice: true }, 'field', '加密方式核对：对字段的名字出错');
    if (!alive()) return null;
    const m = ns?.matches.find((x) => x.how === 'recomputed');
    const c = m ? byId.get(m.id) : undefined;
    if (m && c) {
      res.nameComputed = true;
      out.push(provLine('ok', '这个字段的名字「' + f.field + '」也是算出来的：' + formula(m, c) + '（' + when(c) + '的另一次调用，同样在本地重算核对过）'));
      if (!(await inputs(m, c))) return null;
      if (c !== shown) { const st = await callStackRows(c, marksOf(m, c), alive); if (!st) return null; out.push(...st.rows); }
    }
  }
  return res;
}

/** 各个脚本原文里换过顺序的 Base64 字母表（value-envelope.ts 的 base64Tables）：按脚本记着，源码换了重找。11 MB 的脚本找一遍十几毫秒 */
const base64TablesOf = new WeakMap<Script, { len: number; tables: { table: string; at: number }[] }>();
function scriptBase64Tables(): { sc: Script; table: string; at: number }[] {
  const out: { sc: Script; table: string; at: number }[] = [];
  for (const sc of scripts) {
    let c = base64TablesOf.get(sc);
    if (!c || c.len !== sc.source.length) { c = { len: sc.source.length, tables: base64Tables(sc.source) }; base64TablesOf.set(sc, c); }
    for (const x of c.tables) if (!out.some((y) => y.table === x.table)) out.push({ sc, table: x.table, at: x.at });
  }
  return out;
}
/**
 * 2026-12-07 用户（请求页四站实测）：值是「前缀 + Base64 包着的 JSON」（字母表可能是脚本里换过顺序的）时，整个值重算不出来，面板只写了「不确定」。
 * 把这一层拆开：前缀、用的哪张字母表（脚本里的点了定位）、里面每个字段的值和样子。只是解码，里面的字段怎么算的不在这里说
 */
function envelopeLines(value: string, near: number): HTMLElement[] {
  if (isBinaryString(value) || valueShape(value).jwt) return [];
  let env = openEnvelope(value);
  let at: { sc: Script; table: string; at: number } | null = null;
  // 标准的两种字母表解不开、去掉前缀后又全是 Base64 的字符：再试脚本里换过顺序的字母表
  if (!env && couldBeEnvelope(value)) {
    const found = scriptBase64Tables();
    if (found.length) env = openEnvelope(value, found.map((x) => x.table));
    at = env?.table ? found.find((x) => x.table === env!.table) ?? null : null;
  }
  if (!env) return [];
  const how = env.alphabet === 'standard' ? 'Base64' : env.alphabet === 'url' ? 'Base64（URL 写法）' : 'Base64（字母表换过顺序）';
  const total = env.fields.length + env.more;
  const out: HTMLElement[] = [provHead('info', '值的结构', (env.prefix ? '「' + env.prefix + '」后面是 ' : '整个值是 ') + how + ' 包着的一段 JSON，里面 ' + total + ' 个字段' + (env.more ? '（下面列前 ' + env.fields.length + ' 个）' : ''))];
  out[0].dataset.role = 'envelope';
  if (at) {
    const spot = codeSpot(at.sc, at.sc.source, at.at, false);
    out.push(provLink('info', '字母表 "' + at.table + '" 写在 ' + spot.text + '（点这里定位）', '在代码里定位这张字母表', spot.jump));
  }
  // 一个字段一行：名字、值（长的只留开头）、样子。字符串写成带引号的，和别的参数框一个排法
  const cut = (t: string): string => (t.length > 120 ? t.slice(0, 120) + '…' : t);
  out.push(paramBox(env.fields.map((x) => x.path + '：' + (x.type === 'string' ? JSON.stringify(cut(x.value)) : x.value) + '——' + envelopeFieldShape(x, near))));
  return out;
}

// ── 自定义编码的信封：分段明文 → 循环密钥逐字符异或 → Base64 ──
/**
 * 2026-12-07 用户（七麦 analysis：「加密方式：不确定」「写入位置：没找到」，按标准 AES / SM4 / 3DES / DES / RC4 试了 27055 种组合）：
 * 「这条的关键不是再试更多标准算法，而是让插件认识 @# 结构 + 固定 XOR + 伪 Base64 这一类自定义编码；七麦只是其中一个样本」。
 * 这一页里带这个字段的各个请求（不同接口）一起看：脚本里的字面量先各当一次密钥，再用接口路径当已知明文反推循环的密钥（core/xor-envelope.ts），
 * 解出来的明文分段认出各是什么，除了路径还有一段在请求里核对上了才认；认出来就不再试标准的摘要、密文。
 * 写入位置用解出来的东西回到脚本里找：时间那段减去的写死的数、用同一个密钥藏起来的字段名（core/envelope-writer.ts），
 * 拼字别名按作用域换回字面量（core/char-table.ts；换回后的代码只用来看拼之前有没有 .sort()，2026-12-09 起不显示）。都在本地分析的 Worker 里做（xor-lead）；只读值和源码，不执行页面的代码
 */
/**
 * raws：各个样本这个字段在地址里原样的写法（URL 编码过的；不在地址里的没有），验证管线最后一步 URL 编码用。
 * seen：明文（和密钥）是记录到的哪一次调用的参数，fn 是那个函数；known：解出来的明文和录到的对上了
 */
interface XorLeadView { env: XorEnvelope; samples: EnvelopeSample[]; raws: (string | undefined)[]; w: EnvelopeWriter | null; sc: Script | null; seen: (SeenText & { fn: string }) | null; known: boolean }
/** 地址里某个参数原样的写法（不解码）；没有这个参数时 undefined */
function rawQueryValue(url: string, name: string): string | undefined {
  const q = url.indexOf('?');
  if (q < 0) return undefined;
  for (const part of url.slice(q + 1).split('#')[0].split('&')) {
    const i = part.indexOf('=');
    const k = i < 0 ? part : part.slice(0, i);
    let dk = k;
    try { dk = decodeURIComponent(k.replace(/\+/g, ' ')); } catch { /* 原样 */ }
    if (dk === name) return i < 0 ? '' : part.slice(i + 1);
  }
  return undefined;
}
/** 一个请求当信封的样本：接口路径、地址里别的参数（按先后）、正文第一层的字段，都不含这个字段自己 */
function envelopeSampleOf(x: NetworkRequestInfo, f: WireField, value: string): (EnvelopeSample & { held?: number }) | null {
  let u: URL;
  try { u = new URL(x.url); } catch { return null; }
  const query: { name: string; value: string }[] = [];
  u.searchParams.forEach((v, k) => { if (!(f.where === 'query' && k === f.field)) query.push({ name: k, value: v }); });
  const body = wireFieldsOf(x).filter((g) => (g.where === 'form' || g.where === 'body') && !/[.[]/.test(g.path) && !(g.where === f.where && g.path === f.path)).map((g) => ({ name: g.path, value: g.value }));
  // 2026-12-18：发请求以前页面停着的毫秒数一起带上：认时间那一步先从差里去掉（core/held-time.ts；XOR 包里认时间戳的不用它）
  return { value, path: u.pathname, query, body, time: x.time, ...(x.held ? { held: x.held } : {}) };
}
async function xorLeadFor(r: NetworkRequestInfo, f: WireField): Promise<XorLeadView | null> {
  const v = f.value.trim();
  if (v.length < 12 || !/^[A-Za-z0-9+/_-]+={0,2}$/.test(v)) return null;
  const first = envelopeSampleOf(r, f, v);
  // 一定认不出的（十六进制、普通签名、Base64 的文字……）不把整页的脚本送去 Worker：不然每个加密字段一点下去都要等它被预算放行
  if (!first || !envelopeMaybe(first)) return null;
  const samples: EnvelopeSample[] = [first];
  const raw = (x: NetworkRequestInfo): string | undefined => (f.where === 'query' ? rawQueryValue(x.url, f.field) : undefined);
  const raws: (string | undefined)[] = [raw(r)];
  const seen = new Set([v]);
  for (const x of requests) {
    if (samples.length >= 12) break;
    if (x === r) continue;
    const val = sameFieldIn(x, r, f).map((s) => s.trim()).find((s) => !seen.has(s));
    if (!val) continue;
    const s = envelopeSampleOf(x, f, val);
    if (s) { samples.push(s); raws.push(raw(x)); seen.add(val); }
  }
  const pool = scripts.filter((sc) => sc.source.length <= 3_000_000);
  const onStack = new Set(r.frames.map((fr) => frameScriptOffset(fr)?.sc).filter((x): x is Script => !!x));
  // 2026-12-16 用户（七麦的登录页：这一页只有 4 个 /accountV1/login 请求，「加密方式：不确定」）：路径短、地址里没有参数时，单看这几个值，
  // 密钥有几位核对不到。记录加密调用时记到了算它的那次调用的（返回的是这个值，或它解开外层 Base64 的那串字符），把那次调用录到的
  // 和它一样长的串（明文）、短的串（密钥）一起交过去（xor-envelope.ts keyFromSeen）
  const outs = new Map<string, number>();
  for (const s of samples) { const t = envelopeText(s.value); if (t !== null) { outs.set(s.value.trim(), t.length); outs.set(t, t.length); } }
  const calls = cryptoCalls.filter((c) => c.ret?.s !== undefined && outs.has(c.ret.s));
  const told: SeenPair[] = calls.flatMap((c) => c.args.filter((a) => a.s !== undefined && (a.s.length === outs.get(c.ret!.s!) || (a.s.length >= 4 && a.s.length <= 256))).map((a) => ({ text: a.s!, out: c.ret!.s! })));
  const res = await localTry<XorLead | null>({ job: 'xor-lead', samples, field: f.field, scripts: pool.map((sc) => ({ code: sc.source, stack: onStack.has(sc) })), seen: told }, 'field', '自定义编码核对出错');
  if (!res) return null;
  const sc = res.writer ? pool[res.writer.script] ?? null : null;
  // 明文、密钥是哪个函数的哪个参数（只看函数自己的参数）
  const at = seenText(res.env, calls.map((c) => ({ id: c.seq, args: c.args.filter((a) => a.frame === 0 && a.s !== undefined).map((a) => ({ name: a.name, s: a.s! })) })));
  const call = at ? calls.find((c) => c.seq === at.id) : undefined;
  return { env: res.env, samples, raws, w: sc ? res.writer!.w : null, sc, known: told.some((x) => res.env.plains.includes(x.text)),
    seen: at && call ? { ...at, fn: call.frames[0]?.functionName ? '函数 ' + call.frames[0].functionName : call.label } : null };
}
/**
 * 2026-12-15 用户：「能分析出来就不要写不确定，分析不出来写不确定」。分析出来了：3 个以上的请求按管线算出的值全都和线上的逐字相同、
 * 没有认不出的一段。这一页分不出的地方（unsure：拼没拼进去、写死的还是算出来的、别的写法没搜完……）不再让面板写成没定，
 * 只留在本机规则里（以后的请求接着核对，对不上时规则那一行照实写）。请求不到 3 个的照旧写不确定
 */
function analyzed(v: IrVerdict): boolean { return v.confirmed || (!v.unknown && v.n >= 3 && v.exact === v.n); }
/**
 * 2026-12-09 用户（docs/OB-Recover-未知自定义算法分析开发流程.md，第 1 步）：认出的结构写成能执行的管线（core/algorithm-ir.ts、algorithm-synthesis.ts），
 * 用这一页带这个字段的各个请求逐字验证：3 个以上全部逐字相同才算定了；对不上的写出是第几步。
 * 时间那一步用这次解出的时间推回去的时钟（页面签名时的 Date.now() 拿不到）。每一步的依据放在悬停说明里，不另起一行
 */
/**
 * 2026-12-10 用户（mashangpa 第 4 题）：sign = MD5("tuling" + timestamp + pageNumber)。重算找到的「参数按名字排序、只把值连起来」
 * 在这一个请求上和它一样，但不是页面的算法。这里写成管线（core/digest-pipeline.ts）：
 *   - 先看代码：写这个字段的函数里摘要调用的各段（core/digest-inputs.ts），字面量写成常量、变量写成它作为哪个字段发出去；
 *   - 代码里读不出的，用重算找到的拼法，参数串拆成它的各个字段，「固定这几个还是全部参数排好」看不出来时记在 unsure 里。
 * 用同一接口带这个字段的各个请求逐字验证：3 个以上全对、没有看不出来的地方才算定了。规则照第 3 步存本机
 */
async function digestPipe(r: NetworkRequestInfo, f: WireField, std: DigestStd, parts: (Atom | { sep: string })[], prepared: { sc: Script; restored: boolean; code: string; writers: FieldWriter[] }[], alive: () => boolean): Promise<{ formula: string; inputs: HTMLElement[]; pipe: HTMLElement[]; placed: string[] } | null> {
  if (f.where !== 'query' && f.where !== 'body' && f.where !== 'form') return null;
  const v0 = f.value.trim();
  const first = envelopeSampleOf(r, f, v0);
  if (!first) return null;
  // 同一接口带这个字段的请求（值各不相同）
  const label = requestLabel({ method: r.method, url: r.url });
  const samples: IrSample[] = [first];
  const seen = new Set([v0]);
  for (const x of requests) {
    if (samples.length >= 12) break;
    if (x === r || requestLabel({ method: x.method, url: x.url }) !== label) continue;
    const val = sameFieldIn(x, r, f).map((t) => t.trim()).find((t) => !seen.has(t));
    if (!val) continue;
    const smp = envelopeSampleOf(x, f, val);
    if (smp) { samples.push(smp); seen.add(val); }
  }
  const has = (name: string): boolean => samples.every((smp) => [...smp.query, ...smp.body].some((q) => q.name === name));
  // ① 代码：写这个字段的函数里的摘要调用
  let code: { root: IrNode; v: ReturnType<typeof verifyPipeline>; call: DigestCall; p: (typeof prepared)[number] } | null = null;
  for (const p of prepared.slice(0, 8)) {
    if (code || !p.writers.length) continue;
    const calls = await localTry<DigestCall[]>({ job: 'digest-inputs', code: p.code, offsets: p.writers.slice(0, 6).map((w) => w.start), hashCall: HASH_CALL.source }, 'field', '加密方式核对：分析 ' + shortUrl(p.sc.url) + ' 出错');
    if (!alive()) return null;
    for (const call of calls ?? []) {
      const root = pipelineFromCall(call, std, has);
      if (!root) continue;
      const v = verifyPipeline(root, samples);
      if (v.exact === v.n) { code = { root, v, call, p }; break; }
    }
  }
  // ② 重算找到的拼法
  const root = code?.root ?? pipelineFromMatch(parts, std);
  if (!root) return null;
  const v = code?.v ?? verifyPipeline(root, samples);
  const formula = pipelineFormula(root);
  // 有对不上的请求就不用管线：照原来的写法（只说这一个请求重算对上的拼法），别的站点的显示不变
  if (!formula || v.exact < v.n) return null;
  const inputs: HTMLElement[] = [];
  if (code) {
    const { call, p } = code;
    const spot = (at: number) => codeSpot(p.sc, p.code, at, p.restored);
    const where = (call.fn?.name ? call.fn.name + ' 里' : '');
    const c0 = spot(call.at);
    inputs.push(provLink('info', '摘要调用：' + call.callee + '(…) 写在 ' + c0.text + (where ? '（' + where + '）' : '') + '（点这里定位）', '在代码里定位这次摘要调用', c0.jump));
    for (const part of call.parts) {
      if (part.kind === 'lit') { if (part.text) { const sp = spot(part.at); inputs.push(provLink('info', JSON.stringify(part.text) + '：字面量，写在 ' + sp.text + '（点这里定位）', '在代码里定位这个字面量', sp.jump)); } continue; }
      if (part.kind !== 'ref' || !part.field) continue;
      const val = [...first.query, ...first.body].find((q) => q.name === part.field)?.value;
      const fromText = part.source === 'param' ? (call.fn?.name ? call.fn.name + ' 的参数 ' : '函数的参数 ') + part.name
        : part.source === 'time' ? part.name + ' = ' + (part.init ?? '') + '（页面取时' + (val && /^\d{13}$/.test(val) ? (r.time >= Number(val) ? '；这次比发请求早 ' + (r.time - Number(val)) : '；这次比发请求晚 ' + (Number(val) - r.time)) + ' 毫秒' : '') + '）'
          : part.init ? part.name + ' = ' + part.init : '变量 ' + part.name;
      const sp = spot(part.fieldAt ?? part.at);
      inputs.push(provLink('info', part.field + '：' + fromText + '，作为' + (f.where === 'query' ? '地址参数 ' : '字段 ') + part.field + ' 发出' + (val !== undefined ? '（这次是 ' + JSON.stringify(val.length > 40 ? val.slice(0, 40) + '…' : val) + '）' : '') + '，写在 ' + sp.text + '（点这里定位）', '在代码里定位它', sp.jump));
    }
  } else {
    // 重算找到的拼法：各个字段这次的值
    const fieldsUsed = stepsOf(root).filter((n): n is Extract<IrNode, { op: 'field' }> => n.op === 'field').map((n) => n.name);
    const vals = [...new Set(fieldsUsed)].map((n) => n + ' = ' + JSON.stringify([...first.query, ...first.body].find((q) => q.name === n)?.value ?? ''));
    if (vals.length) inputs.push(provLine('info', '其中 ' + vals.join('、') + '（这次请求里的值）'));
  }
  const st = stepLines(root, samples);
  const pipe: HTMLElement[] = [];
  if (analyzed(v)) pipe.push(provHead('ok', '管线', st.steps.length + ' 步；这一页 ' + v.n + ' 个请求按它算出的值和线上的逐字相同'));
  // 没定的原因只剩请求不到 3 个（2026-12-15：这一页看不出来的写法不再算，见 analyzed）
  else pipe.push(provHead('info', '管线', st.steps.length + ' 步；这一页 ' + v.n + ' 个请求都对上了', { hint: (v.n < 3 ? '要 3 个以上的请求' : '有认不出的一段') + '。翻页、换条件，让页面多发几个带这个字段的请求，再点这个字段' }));
  pipe.push(stepsBox(st));
  const rl = ruleLines(f, r, { root, verdict: v, samples, scripts: code ? [{ url: code.p.sc.url, hash: scriptHash(code.p.sc.source) }] : [] });
  if (rl.head) pipe[0] = rl.head;
  pipe.push(...rl.lines);
  return { formula, inputs, pipe, placed: code ? code.call.parts.filter((x) => x.kind === 'lit').map((x) => (x as { text: string }).text) : [] };
}
function pipelineLines(lead: XorLeadView, f: WireField, r: NetworkRequestInfo): HTMLElement[] {
  const samples: IrSample[] = lead.samples.map((s, i) => (lead.raws[i] !== undefined ? { ...s, raw: lead.raws[i] } : s));
  // 密钥和上面参数框里写的一样：记录到它是哪个参数的照那个参数写；脚本自己用这个密钥藏了别的串的，按脚本的起点写
  const hid = lead.w?.hidden;
  const arg = lead.seen?.key;
  const key = arg ? { text: arg.text, shift: arg.shift, ev: '密钥是运行时算出来的，记录到的调用里，' + labelInText(lead.seen!.fn).trimStart() + '的参数 ' + arg.name + ' 就是它' } : hid ? { text: hid.canon, shift: hid.shift, ev: '密钥用各次请求的值和接口路径反推出来；脚本里用它藏了 ' + hid.found.length + ' 个串，起点照脚本' } : undefined;
  const p0 = envelopePipeline(lead.env, samples, { inQuery: f.where === 'query', sortedHint: !!lead.w && /\.sort\(\)/.test(lead.w.code), key });
  if (!p0) return [];
  // 2026-12-10 第 4 步：Base64 的写法这一页的值看不出来时，看记录加密调用记到的、交给浏览器自带 btoa 的串
  const st = settleByBtoa(p0.root, samples, p0.clocks, btoaArgs());
  const p = { ...p0, root: markSeen(st?.root ?? p0.root, samples, p0.clocks, btoaArgs()) };
  const v = verifyPipeline(p.root, samples, { clock: (_, i) => p.clocks[i], expect: (_, i) => p.expect[i] });
  // 2026-12-10 第 3 步：站点规则（本机）。核对过的存起来，以后打开接着核对、累积；存的那一版对不上的照实写
  const rl = ruleLines(f, r, { root: p.root, verdict: v, samples, scripts: lead.sc ? [{ url: lead.sc.url, hash: scriptHash(lead.sc.source) }] : [] });
  const { steps, no, lines } = stepLines(knownBy(rl.rule, p.root, v), samples, (_, i) => p.clocks[i]);
  const out: HTMLElement[] = [];
  if (v.unknown) out.push(provHead('warn', '管线', '有认不出的一段，还不能执行'));
  else if (analyzed(v)) out.push(provHead('ok', '管线', steps.length + ' 步；这一页 ' + v.n + ' 个请求按它算出的值和线上的逐字相同'));
  else if (v.exact === v.n) {
    // 没定的原因：请求不到 3 个（2026-12-15：这一页看不出来的写法不再算没定的原因，见 analyzed）
    out.push(provHead('info', '管线', steps.length + ' 步；这一页 ' + v.n + ' 个请求都对上了', { hint: '要 3 个以上的请求。翻页、换条件，让页面多发几个带这个字段的请求，再点这个字段' }));
  }
  else {
    const f0 = v.fails[0];
    out.push(provHead('warn', '管线', '这一页 ' + v.n + ' 个请求里 ' + (v.n - v.exact) + ' 个算出的值和线上的不一样' + (f0.at ? '：第 ' + no.get(f0.at) + ' 步对不上' : '')));
  }
  out.push(stepsBox({ steps, lines }));
  const pl = primLine(r);
  if (pl) out.push(pl);
  // Base64 的写法还没定：记录加密调用时也盯浏览器自带的 btoa（2026-12-15：不再单为它给记录的入口，这一页分不出的地方不写，见 analyzed）
  if (!st && v.unsure.some((u) => /Base64/.test(u))) btoaWanted = f.field;
  if (rl.head) out[0] = rl.head;
  out.push(...rl.lines);
  return out;
}
/**
 * 2026-12-10 未知自定义算法第 3 步（用户：「存成候选规则」）：站点规则只存本机（chrome.storage.local），不进仓库。
 * 匹配站点 + 字段；规则是管线 JSON，不存代码。逻辑在 core/site-rules.ts
 */
/** 2026-12-10 第 4 步：写字段的函数执行期间页面调用的浏览器自带函数（记录器的 PRIMS），按记录的先后 */
const primCalls: CallRecordRow[] = [];
const PRIM_CALLS_MAX = 600;
/**
 * 发这个请求之前最近那一次写字段的调用里页面调用的浏览器自带函数，按先后写成一行：sort → join("") → btoa("MQ==") → new Date → …
 * 连着的同一个函数合成一个（×N）；实参是字符串的写前 24 个字符。没记到时 null
 */
function primLine(r: NetworkRequestInfo): HTMLElement | null {
  const near = primCalls.filter((c) => c.time <= r.time + 1000 && r.time - c.time < 10_000);
  if (!near.length) return null;
  const last = near[near.length - 1].within;
  const group = near.filter((c) => c.within === last).sort((a, b) => a.seq - b.seq);
  const short = (s: string): string => JSON.stringify(s.length > 24 ? s.slice(0, 24) : s).replace(/"$/, s.length > 24 ? '…"' : '"');
  const one = (c: CallRecordRow): string => {
    const a = c.args.find((x) => x.frame === 0 && x.arg === 0 && typeof x.s === 'string');
    const how = c.what === 'sort' && c.argc === 0 ? '（没传比较函数：按字典序）' : c.what === 'random' ? '（随机数）' : '';
    return c.label + (a?.s !== undefined ? '(' + short(a.s) + ')' : '') + how;
  };
  const parts: { text: string; n: number }[] = [];
  for (const c of group) {
    const t = one(c), prev = parts[parts.length - 1];
    if (prev && prev.text.split('(')[0] === t.split('(')[0] && c.what !== 'btoa' && c.what !== 'atob' && c.what !== 'join') prev.n++;
    else parts.push({ text: t, n: 1 });
  }
  // 记录器同一次里一个函数记到 4 次就不再记（逐个字符的循环）
  const counts = new Map<string, number>();
  for (const c of group) counts.set(c.what, (counts.get(c.what) ?? 0) + 1);
  const capped = [...counts.values()].some((n) => n >= 4) ? '（同一个函数调用多的只记了前 4 次）' : '';
  return provLine('info', '写这个字段时页面调用的浏览器自带函数（按先后）：' + parts.map((p) => p.text + (p.n > 1 ? ' ×' + p.n : '')).join(' → ') + capped);
}
/** 记录加密调用时要不要也盯浏览器自带的 btoa（最近点的字段管线里有 Base64 的写法没定） */
let btoaWanted: string | null = null;
/** 记到的交给浏览器自带 btoa 的串（调用处的第一个实参；页面换掉了 btoa 的不算） */
function btoaArgs(): string[] {
  return [...nativeCalls.filter((c) => c.what === 'btoa' && c.kind === 'native'), ...primCalls.filter((c) => c.what === 'btoa' && c.note !== 'hook')].flatMap((c) => c.args.filter((a) => a.frame === 0 && a.arg === 0 && typeof a.s === 'string').map((a) => a.s!));
}
const RULES_KEY = 'obSiteRules';
let siteRules: SiteRule[] = [];
void (async () => { try { siteRules = parseRules((await chrome.storage.local.get(RULES_KEY))[RULES_KEY]); } catch { /* 读不到就当没有规则 */ } })();
function saveRules(): void { void chrome.storage.local.set({ [RULES_KEY]: siteRules }).catch(() => { /* 存不下：这次照常显示，下次没有规则 */ }); }
/** 这次打开面板已经算进规则的请求（按值）：同一页点两次不重复累积 */
const ruleCounted = new Map<string, Set<string>>();
/** 2026-12-14（独立复核 #8）：按站点、字段在哪（地址、正文、请求头……）、字段名分开数：同名的地址参数和请求头不混在一起 */
const countKey = (origin: string, f: WireField): string => origin + ' ' + f.where + ' ' + f.path;

/** 这一页用来核对规则的：这一页自己合成的管线（有的话）和它的核对结果、样本、写入的脚本 */
interface RulePage { root?: IrNode; verdict?: ReturnType<typeof verifyPipeline>; samples: IrSample[]; scripts: RuleScript[] }
/**
 * 规则那一行（和按钮）。head：规则累积下来定了、这一页单看没定时，换掉管线那一行。
 * run / ruleVerdict：存的那一版在这一页跑的结果（这一页没有自己的管线、或者和存的不一样时才跑）
 */
function ruleLines(f: WireField, r: NetworkRequestInfo, page: RulePage): { head?: HTMLElement; lines: HTMLElement[]; rule?: SiteRule; run?: RuleRun; ruleVerdict?: ReturnType<typeof verifyPipeline> } {
  let origin = '';
  try { origin = new URL(r.url).origin; } catch { return { lines: [] }; }
  const { samples, verdict: v } = page;
  const existing = findRule(siteRules, origin, f.where, f.path);
  // 存的那一版和这一页合成的不一样（或者这一页合成不出）：用存的跑一遍——用规则里的密钥把值解开、取出时间那一段推回这一页的运行时偏移
  let run: RuleRun | undefined;
  let ruleVerdict: ReturnType<typeof verifyPipeline> | undefined;
  if (existing?.enabled && (!page.root || !samePipeline(existing.pipeline, page.root))) {
    run = ruleRun(existing.pipeline, samples);
    const rv = verifyPipeline(run.root, samples, { clock: (_, i) => run!.clocks[i] });
    // 各请求推出的偏移差得比 limit 还多（毫秒的 2 秒、秒的 3 秒，只到整秒的毫秒也是 3 秒，和搜索认时间时一样）：时间那一步对不上这一页（规则的时间写法不对）
    ruleVerdict = run.skew > run.limit ? { ...rv, exact: 0 } : rv;
  }
  const counted = ruleCounted.get(countKey(origin, f)) ?? new Set<string>();
  const input: PageInput = {
    origin, field: { where: f.where, path: f.path }, ...(page.root && v ? { root: page.root, verdict: v } : {}), ...(ruleVerdict ? { ruleVerdict } : {}),
    endpoints: [...new Set(samples.map((s) => s.path))], scripts: page.scripts,
    fresh: samples.filter((s) => !counted.has(s.value)).length, now: Date.now(),
  };
  const { rule, change } = applyPage(existing, input);
  if (!rule) return { lines: [] };
  if (change !== 'failed' && change !== 'disabled') {
    siteRules = putRule(siteRules, rule);
    saveRules();
    for (const s of samples) counted.add(s.value);
    ruleCounted.set(countKey(origin, f), counted);
  }
  const tally = '累计 ' + rule.requests + ' 个请求（分 ' + rule.pages + ' 次核对）都对上了';
  const scriptsChanged = !!existing && change === 'updated' && existing.scripts.length > 0 && input.scripts.length > 0 && !existing.scripts.some((x) => input.scripts.some((y) => y.url === x.url && y.hash === x.hash));
  // 2026-12-15 用户：「能分析出来就不要写不确定」：存下来的规则都是 3 个以上请求逐字对上的（storable），候选的也照定了的写；
  // 候选只在本机里留着这一页分不出的地方，以后的请求接着核对（对不上时照实写「对不上」）
  const line = change === 'created'
    ? provHead('ok', '规则', '存在本机', { hint: '下次打开这个站点，点这个字段直接用它核对' })
    : change === 'verified' || change === 'promoted' ? provHead('ok', '规则', '本机第 ' + rule.version + ' 版，' + tally)
        : change === 'updated' ? provHead('warn', '规则', '本机存的第 ' + (rule.version - 1) + ' 版这一页对不上' + (scriptsChanged ? '（写它的脚本换了）' : '') + '，换成这一页的第 ' + rule.version + ' 版')
          : change === 'failed' ? provHead('warn', '规则', '本机存的第 ' + rule.version + ' 版这一页对不上', { hint: (ruleVerdict ? ruleVerdict.n - ruleVerdict.exact + ' 个请求按它算出的值和线上的不一样；' : '') + (page.root ? '这一页的值也没能合成出全都对上的管线，所以没有改存的规则' : '这一页的请求不够，合成不出新的管线，所以没有改存的规则') })
            : provHead('info', '规则', '本机存的这条已停用');
  // 2026-12-15 用户（截图圈出「规则：本机第 1 版，累计 7 个请求（分 4 次核对）都对上了」）：「规则就不用显示了」。
  // 这一行都不显示（元素还在，核对脚本照样读得到，同 provEvidence 的 hide）。这一页对不上、没有用它（failed）时按钮也不显示：
  // 上面没有一句说到规则，单独一个「停用这条规则」看不懂
  line.style.display = 'none';
  const row = provLine('info', '');
  row.style.display = change === 'failed' ? 'none' : 'flex';
  row.style.gap = '6px';
  const btn = (text: string, tip: string, on: () => void): HTMLButtonElement => {
    const b = document.createElement('button');
    b.className = 'btn btn-sm';
    b.textContent = text;
    b.title = tip;
    b.addEventListener('click', on);
    return b;
  };
  const put = (next: SiteRule, msg: string): void => { siteRules = putRule(siteRules, next); saveRules(); row.replaceChildren(document.createTextNode(msg)); };
  row.append(rule.enabled
    ? btn('停用这条规则', '以后点这个字段不再用、也不再更新这条规则（规则留着，可以再启用）', () => put(setEnabled(rule, false, Date.now()), '已停用：再点这个字段起不再用它'))
    : btn('启用这条规则', '再点这个字段起接着用、接着核对', () => put(setEnabled(rule, true, Date.now()), '已启用：再点这个字段起接着用')));
  const prev = rule.history[0];
  if (prev) row.append(btn('回滚到第 ' + prev.version + ' 版', '换回上一版的管线（这一版丢掉）', () => { const back = rollback(rule); if (back) put(back, '已回滚到第 ' + back.version + ' 版：再点这个字段起用它'); }));
  // 规则累积下来 3 个以上请求都对上了、这一页单看没定（这一页请求不到 3 个）：管线那一行照规则写（2026-12-15：候选的也算）
  const head = page.root && v && rule.enabled && !analyzed(v) && v.exact === v.n && !v.unknown && (change === 'verified' || change === 'promoted')
    ? provHead('ok', '管线', stepsOf(page.root).length + ' 步；这一页 ' + v.n + ' 个请求按它算出的值和线上的逐字相同') : undefined;
  return { ...(head ? { head } : {}), lines: [line, row], rule, ...(run ? { run } : {}), ...(ruleVerdict ? { ruleVerdict } : {}) };
}

/**
 * 2026-12-10 第 3 步：这一页合成不出管线（例如只有一个请求、反推不出密钥）、本机有这个站点这个字段的规则：直接用规则。
 * ok：这一页的请求按规则算出的值和线上的逐字相同（写出加密方式、管线、规则）；不 ok：只写规则那一行（照实写对不上），接着走原来的分析
 */
async function ruleOnlyLines(r: NetworkRequestInfo, f: WireField, alive: () => boolean = () => true): Promise<{ ok: boolean; lines: HTMLElement[]; shown?: RuleShown } | null> {
  let origin = '';
  try { origin = new URL(r.url).origin; } catch { return null; }
  const rule0 = findRule(siteRules, origin, f.where, f.path);
  if (!rule0?.enabled) return null;
  const samples = fieldSamples(r, f);
  if (!samples.length) return null;
  // 2026-12-10 第 4 步收尾：候选规则里 Base64 的写法还没定：和这一页合成出管线时一样，看记录加密调用记到的、交给浏览器自带 btoa 的串。
  // 定下来的管线当成这一页的管线交给规则那一行（和规则是同一条管线：规则照第 3 步升成定了）
  const b64Open = (u: string[]): boolean => u.some((x) => /Base64/.test(x));
  let page: RulePage = { samples, scripts: [] };
  if (rule0.status === 'candidate' && b64Open(rule0.unsure)) {
    const st = settleRuleByBtoa(rule0.pipeline, samples, btoaArgs());
    if (st) page = { root: st.root, verdict: st.verdict, samples, scripts: [] };
  }
  // 2026-12-14 第 5 步：候选规则里还有 Base64 写法之外、单看值就分得出的地方（参数名各次都一样、两种拼法一样、两个字段的值一样……）：
  // 用这一页的请求再搜一次。搜出来和规则是同一条管线的，当成这一页的管线交给规则那一行：这一页的值分得出的那处就定了（同第 3 步）。
  // 要靠脚本里的字面量才查得出的几句（needsScript）这一页查不了，照旧留着；密钥、减去的数照规则里的给（常量的值不给：写死的还是算出来的要看脚本）
  // 2026-12-14（独立复核 #1、#8）：这一页的请求都核对过了（同一页再点一次）：没有新的值，什么也定不下来，不再搜；
  // 等搜的时候用户点了别的字段：不再往下（不存规则、不改 btoa 盯的字段）
  const counted = ruleCounted.get(countKey(origin, f));
  if (!page.root && rule0.status === 'candidate' && worthSearchAgain(rule0.unsure) && samples.some((s) => !counted?.has(s.value))) {
    const sl = await searchLeadFor(f, samples, ruleLiterals(rule0.pipeline), { variants: ruleVariants(rule0.pipeline) });
    if (!alive()) return null;
    const pg = sl ? pageFromSearch(rule0, sl) : null;
    if (pg) page = { ...pg, samples, scripts: [] };
  }
  // 2026-12-16（match/12）：写法早就定了的规则，这一页记录到了那次 btoa：也当成这一页的管线，记进规则
  if (!page.root) {
    const run = ruleRun(rule0.pipeline, samples), root = markSeen(run.root, samples, run.clocks, btoaArgs());
    const v = root !== run.root && run.skew <= run.limit ? verifyPipeline(root, samples, { clock: (_, i) => run.clocks[i] }) : null;
    if (v && !v.unknown && v.exact === v.n) page = { root, verdict: v, samples, scripts: [] };
  }
  const rl = ruleLines(f, r, page);
  // 规则跑过一遍的（这一页没有定下来的管线，或者定下来的和规则不是同一条）照规则的写；否则照定下来的写
  const root0 = rl.run?.root ?? page.root, rv = rl.ruleVerdict ?? page.verdict, rule = rl.rule;
  if (!rv || !root0 || !rule) return null;
  if (rv.exact !== rv.n || rv.unknown) return { ok: false, lines: rl.lines };
  const p: Piped = { root: knownBy(rule, root0, rv), samples, clocks: (rl.run ?? ruleRun(rule.pipeline, samples)).clocks };
  const st = stepLines(p.root, samples, (_, i) => p.clocks[i]);
  // 2026-12-15 用户：「能分析出来就不要写不确定」：候选规则（存的时候 3 个以上请求逐字对上，只是有这一页分不出的地方）也照定了的写
  const cand = rule.status === 'candidate';
  const head = provHead('ok', '加密方式', '按本机存的规则（第 ' + rule.version + ' 版）算：' + st.steps.length + ' 步，这一页 ' + rv.n + ' 个请求算出的值和线上的逐字相同');
  // 2026-12-15：这些值都是按规则逐字算出来的（「同一字段有不止一种长度」那句看它，见 showFieldProvenance）
  explained.set(head, new Set(samples.map((s) => s.value)));
  const box = stepsBox(st), lines: HTMLElement[] = [head, box];
  const pl = primLine(r);
  if (pl) lines.push(pl);
  // 规则里 Base64 的写法还没定：记录加密调用时也盯浏览器自带的 btoa（同 pipelineLines）。写这个字段的函数这一页没找（没有合成），
  // 上次点别的字段留下的起点不用：btoa 在全局盯（2026-12-15：不再单为它给记录的入口，见 analyzed）
  if (cand && b64Open(rule.unsure)) {
    btoaWanted = f.field;
    if (traceSeedsFor && traceSeedsFor.field !== f.field) traceSeedsFor = null;
  }
  return { ok: true, lines: [...lines, ...rl.lines], shown: { p, head, box } };
}

// ── 2026-12-16 Base64 那一步是不是浏览器自带的 btoa 做的（core/btoa-source.ts、core/btoa-settle.ts） ──
/** 一条管线和它核对过的请求（clocks：和 verifyPipeline 用的一样） */
interface Piped { root: IrNode; samples: IrSample[]; clocks: (number | undefined)[] }
/** 按规则写出来的步骤：找到写入位置以后再从代码里看一遍、改写用 */
interface RuleShown { p: Piped; head: HTMLElement; box: HTMLElement }
/** 找到的一处写入，排好了先后的（showFieldProvenance）。rec：算出这个值的那次加密调用经过这一处写入（line），或发生在它所在的函数执行期间（fn） */
interface FoundWriter { sc: Script; scriptId: string; w: RelatedWriter; restored: boolean; offStack: boolean; pausedIn?: boolean; rec?: 'line' | 'fn' }
/** 步骤写进一个框；鼠标停在一步上看它是怎么知道的 */
function stepsBox(st: { steps: IrNode[]; lines: string[] }): HTMLElement {
  const box = paramBox(st.lines);
  Array.from(box.children).forEach((row, i) => { const ev = st.steps[i]?.ev; if (ev) (row as HTMLElement).title = ev; });
  return box;
}
/** 全都对上的、和规则是同一条的：这一页没看出来、规则里以前看出来了的（这一步是浏览器自带的 btoa）照规则的写 */
const knownBy = (rule: SiteRule | undefined, root: IrNode, v: IrVerdict): IrNode => (rule && !v.unknown && v.exact === v.n && samePipeline(root, rule.pipeline) ? keepKnown(root, rule.pipeline) : root);
/** 写这个字段的脚本（最多 3 个），和它内容的哈希 */
const writerScripts = (prepared: { sc: Script; writers: FieldWriter[] }[]): RuleScript[] => prepared.filter((p) => p.writers.length).slice(0, 3).map((p) => ({ url: p.sc.url, hash: scriptHash(p.sc.source) }));
/** 页面有没有把全局的 btoa 换成自己的函数（记录时看到的，或者脚本里写着的）：换掉了的不能说是浏览器自带的。看不了的脚本当成换了 */
const btoaSwaps = new WeakMap<Script, boolean>();
async function btoaReplaced(alive: () => boolean): Promise<boolean> {
  if (nativeCalls.some((c) => c.what === 'btoa' && c.kind === 'hook') || primCalls.some((c) => c.what === 'btoa' && c.note === 'hook')) return true;
  for (const sc of [...scripts, ...(rtStatus === 'connected' ? unlistedScripts(true) : [])]) {
    let yes = btoaSwaps.get(sc);
    if (yes === undefined) {
      yes = mayReplaceBtoa(sc.source) && (sc.source.length > 3_000_000 || ((await localTry<boolean>({ job: 'replaces-btoa', code: sc.source }, 'field', '核对加密方式：分析 ' + scriptLabel(sc) + ' 出错')) ?? true));
      if (!alive()) return true;
      btoaSwaps.set(sc, yes);
    }
    if (yes) return true;
  }
  return false;
}
/**
 * 2026-12-16 用户（猿人学 match/12，第 38 行 m: btoa("yuanrenxue" + page)）：「如果这一步实际由浏览器原生 btoa 完成……请在规则步骤或证据中写出
 * 『浏览器自带 btoa』，不要把它完全抹成通用 Base64」。管线（已经逐字对上的）里有 Base64 时，按排好的先后看写这个字段的代码：就是 btoa(…) 算的，
 * 返回标好的管线。这次的值是它写的就算；定不了是不是它写的，要写死的字（4 个以上）和各次的值都对得上，同一档里又没有别的写法。看不出来的：null
 */
async function btoaInCode(p: Piped, f: WireField, found: FoundWriter[], prepared: { sc: Script; code: string }[], alive: () => boolean): Promise<IrNode | null> {
  if (!stepsOf(p.root).some((n) => n.op === 'base64')) return null;
  const near = found.slice(0, 12), exprs = new Map<Script, (WrittenExpr | null)[]>();
  let hit: { root: IrNode; role: RelatedWriter['role'] } | null = null;
  for (const x of near) {
    const code = prepared.find((y) => y.sc === x.sc)?.code ?? x.sc.source, mine = near.filter((y) => y.sc === x.sc);
    let list = exprs.get(x.sc);
    if (!list) {
      list = (await localTry<(WrittenExpr | null)[]>({ job: 'written-exprs', code, spots: mine.map((y) => ({ start: y.w.start, end: y.w.end })), field: f.field, cookie: f.where === 'cookie' }, 'field', '字段溯源：分析 ' + scriptLabel(x.sc) + ' 出错')) ?? [];
      if (!alive()) return null;
      exprs.set(x.sc, list);
    }
    const e = list[mine.indexOf(x)], got = e ? settleByCode(p.root, p.samples, p.clocks, e, (at) => codeSpot(x.sc, code, at, x.restored).text) : null;
    const sure = x.rec === 'line' || x.w.role === 'last' || x.w.role === 'on-stack' || (x.w.role === 'called-before' && !!x.w.certain);
    if (got === 'other') { if (!hit || hit.role === x.w.role) return null; continue; }
    if (got && (sure || got.lits >= 4)) hit ??= { root: got.root, role: x.w.role };
    if (hit && sure) break;
  }
  return hit && !(await btoaReplaced(alive)) && alive() ? hit.root : null;
}
/**
 * 按规则写出来的步骤：写它的代码找到了，再从代码里看一遍，看出来的改写上面的步骤、记进规则（以前存的规则里没有这一项，用户机器上的多半就是这种）。
 * 写它的脚本换过了、代码里又看不出来的：以前看出来的不算了
 */
async function ruleStepsByCode(shown: RuleShown, r: NetworkRequestInfo, f: WireField, found: FoundWriter[], prepared: { sc: Script; code: string; writers: FieldWriter[] }[], alive: () => boolean): Promise<void> {
  const { p, head, box } = shown;
  let root = await btoaInCode(p, f, found, prepared, alive);
  if (!alive()) return;
  if (root) ruleLines(f, r, { root, verdict: verifyPipeline(root, p.samples, { clock: (_, i) => p.clocks[i] }), samples: p.samples, scripts: [] });
  else {
    const rule = findRule(siteRules, new URL(r.url).origin, f.where, f.path), now = writerScripts(prepared);
    if (!rule?.enabled || sameScripts(rule.scripts, now) || !stepsOf(p.root).some((n) => n.op === 'base64' && n.by)) return;
    const plain = (n: IrNode): IrNode => JSON.parse(JSON.stringify(n, (k, v) => (k === 'by' ? undefined : v))) as IrNode;
    root = plain(p.root);
    siteRules = putRule(siteRules, { ...rule, pipeline: plain(rule.pipeline) });
    saveRules();
  }
  const st = stepLines(root, p.samples, (_, i) => p.clocks[i]);
  box.replaceChildren(...Array.from(stepsBox(st).children));
}

// ── 2026-12-14 未知自定义算法第 5 步：超出已知结构的合成（core/pipeline-search.ts） ──
/** Base64 写法那两句（标准还是 URL 写法、带不带 =）：记到 btoa 就定得下来（btoa-settle.ts） */
const B64_STYLE = /Base64 是标准写法|Base64 带不带 =/;
interface SearchLead { root: IrNode; clocks: (number | undefined)[]; verdict: IrVerdict; samples: IrSample[]; cut: boolean }
/** 加密方式那一行 → 搜到的管线逐字算出来的值（全都对上时）：「同一字段有不止一种长度」那句里的值都在这里面，才去掉那句 */
const explained = new WeakMap<HTMLElement, Set<string>>();
/**
 * 这一页带这个字段的请求当样本：接口路径、地址里别的参数、正文第一层的字段，地址参数带原样的写法；值一样的只要一个，最多 12 个，r 在最前。
 * 同一个站点、同一类请求的都算（不同接口的也要：接口路径、参数不一样才看得出用的是哪些）
 */
function fieldSamples(r: NetworkRequestInfo, f: WireField): IrSample[] {
  const raw = (x: NetworkRequestInfo): string | undefined => (f.where === 'query' ? rawQueryValue(x.url, f.field) : undefined);
  const v0 = f.value.trim();
  const first = envelopeSampleOf(r, f, v0);
  if (!first) return [];
  const samples: IrSample[] = [{ ...first, ...(raw(r) !== undefined ? { raw: raw(r) } : {}) }];
  const seen = new Set([v0]);
  for (const x of requests) {
    if (samples.length >= 12) break;
    if (x === r) continue;
    const val = sameFieldIn(x, r, f).map((s) => s.trim()).find((s) => !seen.has(s));
    if (!val) continue;
    const s = envelopeSampleOf(x, f, val);
    if (s) { samples.push({ ...s, ...(raw(x) !== undefined ? { raw: raw(x) } : {}) }); seen.add(val); }
  }
  return samples;
}
/** 在 Worker 里搜（core/pipeline-search.ts）；少于 2 个不同的值不搜。consts：脚本里的字面量（常量、密钥、减去的数只从这里认） */
async function searchLeadFor(f: WireField, given: IrSample[], consts: string[], more: { findings?: CryptoFinding[]; variants?: DigestVariant[] } = {}, owner: LocalOwner = 'field'): Promise<SearchLead | null> {
  if (given.length < 2) return null;
  // 2026-12-14（独立复核 #1）：按发请求的先后排好再搜：点哪一个请求都是同一组样本、同样的先后，搜出来一样
  const samples = [...given].sort((a, b) => a.time - b.time || (a.value < b.value ? -1 : a.value > b.value ? 1 : 0));
  // 2026-12-15（match/1）：搜索的时间按字面量多少给（searchBudgetMs），不再固定 300 ms
  // 'ahead'：和试密钥同时跑，两边都会慢一点，多给三成时间，搜到的不比单独跑少
  const res = await localTry<SearchResult | null>({ job: 'pipeline-search', input: { samples, consts, budgetMs: Math.round(searchBudgetMs(consts.length) * (owner === 'ahead' ? 1.3 : 1)), btoaArgs: btoaArgs(), inQuery: f.where === 'query', ...(more.findings?.length ? { findings: more.findings } : {}), ...(more.variants?.length ? { variants: more.variants } : {}) } }, owner, '核对加密方式：搜算法的步骤出错');
  if (!res) return null;
  // Worker 送回来的是副本：这里再核对一遍（步骤编号、对不上的那一步按这里的节点）
  const verdict = verifyPipeline(res.root, samples, { clock: (_, i) => res.clocks[i] });
  const sl: SearchLead = { root: res.root, clocks: res.clocks, verdict, samples, cut: res.cut };
  // 2026-12-16（match/12）：全都对上的，记录加密调用时记到的 btoa 标在它做的那一步上
  return verdict.unknown || verdict.exact !== verdict.n ? sl : leadWith(sl, markSeen(sl.root, samples, sl.clocks, btoaArgs()));
}
/** 换成标过的管线（算法没变，只是多知道了一些），重新核对一遍 */
const leadWith = (sl: SearchLead, root: IrNode): SearchLead => (root === sl.root ? sl : { ...sl, root, verdict: verifyPipeline(root, sl.samples, { clock: (_, i) => sl.clocks[i] }) });
/**
 * 搜到的、全都逐字对上的管线写成加密方式：3 个以上的请求（或者本机规则累积下来 3 个以上）都对上了的直接写结论，
 * 有这一页分不出的地方也一样（2026-12-15 用户：「能分析出来就不要写不确定」，见 analyzed）；
 * 不到 3 个请求的：写不确定，原因是请求不够。步骤照写，规则照第 3 步存本机。
 * Base64 的写法没定时，记录加密调用也盯浏览器自带的 btoa（入口由调用的地方给）
 */
function searchLeadLines(r: NetworkRequestInfo, f: WireField, sl: SearchLead, scripts: RuleScript[]): { lines: HTMLElement[]; settled: boolean } {
  const { verdict: v, samples } = sl;
  const rl = ruleLines(f, r, { root: sl.root, verdict: v, samples, scripts });
  const p: Piped = { root: knownBy(rl.rule, sl.root, v), samples, clocks: sl.clocks };
  const st = stepLines(p.root, samples, (_, i) => p.clocks[i]);
  const settled = analyzed(v) || !!rl.head;
  let head: HTMLElement;
  if (settled) head = provHead('ok', '加密方式', '按下面 ' + st.steps.length + ' 步算：这一页 ' + v.n + ' 个请求算出的值和线上的逐字相同');
  else {
    // 调用前已经是全都逐字对上、没有认不出的：没定只会是请求不到 3 个
    head = provHead('warn', '加密方式', '不确定', { hint: '让页面多发几个带这个字段的请求，再点这个字段', tip: '这一页 ' + v.n + ' 个请求按下面的步骤算都和线上的逐字相同；要 3 个以上的请求。翻页、换条件、换个接口都会再发' });
    if (v.unsure.some((u) => B64_STYLE.test(u))) btoaWanted = f.field;
  }
  if (!v.unknown && v.exact === v.n) explained.set(head, new Set(samples.map((s) => s.value)));
  const lines: HTMLElement[] = [head, stepsBox(st)];
  const pl = primLine(r);
  if (pl) lines.push(pl);
  lines.push(...rl.lines);
  return { lines, settled };
}

/** 脚本里用同一个密钥藏起来的串：字段名、分隔符排在前面，最多列 6 个 */
function hiddenList(found: HiddenString[], field: string, sep: string | null): string {
  const rank = (t: string): number => (t === field ? 0 : t === sep ? 1 : 2);
  const texts = [...new Set(found.map((h) => h.text))].sort((a, b) => rank(a) - rank(b));
  return texts.slice(0, 6).map((t) => JSON.stringify(t) + (t === field ? '（就是这个字段名）' : t === sep ? '（分隔符）' : '')).join('、') + (texts.length > 6 ? ' 等 ' + texts.length + ' 个串' : '');
}
/** 明文的一段是什么（参数框里那一行的说明） */
function envelopeSegText(role: EnvelopeRole, lead: XorLeadView): string {
  switch (role.kind) {
    case 'path': return '接口路径';
    case 'fields-b64': {
      const where = role.withBody ? '地址参数和正文字段' : '地址里别的参数';
      // 这一页的值按字典序和照原来的先后拼出来一样（分不出）时，拼它的代码里有 .sort() 的照代码写
      const sorted = role.order === 'sorted' || (role.order === 'either' && !!lead.w && /\.sort\(\)/.test(lead.w.code));
      const order = sorted ? '按字典序排好' : role.order === 'given' ? '照原来的先后' : '';
      return role.names.length
        ? where + '（' + role.names.slice(0, 8).join('、') + (role.names.length > 8 ? ' 等 ' + role.names.length + ' 个' : '') + '）的值' + order + '拼起来（' + JSON.stringify(role.text.length > 60 ? role.text.slice(0, 60) + '…' : role.text) + '），再 Base64（UTF-8）'
        : '空：这个请求' + (role.withBody ? '' : '地址里') + '没有别的参数（有参数时是它们的值' + order + '拼起来再 Base64）';
    }
    case 'b64': return 'Base64，解开是 ' + JSON.stringify(role.text.length > 60 ? role.text.slice(0, 60) + '…' : role.text);
    case 'time-offset': return role.literal !== null
      ? '发请求的时间（毫秒）减去 ' + role.literal + '（脚本里写死的）' + (role.rest !== null && role.rest !== 0 ? '，再减去约 ' + role.rest + '（不是写死的数，各次请求都一样）' : '')
      : '发请求的时间（毫秒）减去约 ' + role.delta + '（各次请求都一样）';
    case 'stamp': return (role.lag > 3000 ? '时间戳，比发请求早约 ' + Math.round(role.lag / 1000) + ' 秒' : '发请求的时间') + '（' + role.unit + '时间戳）';
    case 'field': return '字段 ' + role.name + ' 的值';
    case 'const': return lead.samples.length > 1 ? '各次请求都一样的常量' : '常量';
    default: return '这一段认不出是什么';
  }
}
/** writeAt：「写入位置」那一行在 lines 里的位置（记录到的加密位置插在它前面） */
function xorLeadLines(r: NetworkRequestInfo, f: WireField, lead: XorLeadView): { lines: HTMLElement[]; writeAt: number } {
  const { env, w, sc, seen } = lead;
  const out: HTMLElement[] = [];
  const L = env.key.length;
  const segN = env.segs.length;
  // 2026-12-09 用户：「（不是 AES、MD5、HMAC 这类标准算法）」如果不是的话这句话就不用说——只写它是什么
  out.push(provHead('ok', '加密方式', '自定义编码：' + (env.sep ? '明文分 ' + segN + ' 段用 ' + JSON.stringify(env.sep) + ' 连起来，' : '') + '逐字符和 ' + L + ' 个字符的密钥循环异或，再 Base64'));
  // 密钥：脚本里有这个字面量的照它写；记录到它是哪个参数的照那个参数写；脚本自己用这个密钥藏了别的串的，按脚本的起点写；都没有就从明文第 1 个字符起写
  const canon = env.literal ? { text: env.literal.text, shift: env.literal.shift } : seen?.key ? { text: seen.key.text, shift: seen.key.shift } : w?.hidden ? { text: w.hidden.canon, shift: w.hidden.shift } : { text: env.key, shift: 0 };
  const idx = canon.shift ? '(i + ' + canon.shift + ') % ' + L : 'i % ' + L;
  out.push(provLine('info', '这个值 = Base64(明文 ⊕ 密钥)：明文第 i 个字符和密钥第 ' + idx + ' 个字符异或（i 从 0 数）。' + (env.utf8 ? '外层 Base64 是先 encodeURIComponent、再把 %XX 还原成字节的写法（等于 UTF-8 的 Base64）' : '')));
  // 2026-12-16：记录到的调用里有这个密钥的，来源写是哪个函数的哪个参数；只有一个接口的页面不写「不同接口」
  const from = lead.known ? '记录到的明文和值逐个字符异或得到'
    : '用这一页带它的各个请求' + (new Set(lead.samples.map((s) => s.path)).size > 1 ? '（不同接口）' : '') + '的值和接口路径反推出来';
  const hides = w?.hidden ? '。脚本里还用它异或藏了 ' + hiddenList(w.hidden.found, f.field, env.sep) : '';
  const keyFrom = env.literal ? '脚本里写着这个字面量'
    : seen?.key ? '脚本里没有直接写，是运行时算出来的；记录到的调用里，' + labelInText(seen.fn).trimStart() + '的参数 ' + seen.key.name + ' 就是它' + hides
    : w?.hidden ? '脚本里没有直接写，是运行时算出来的；' + from + hides
    : from + '；脚本里没有这个字面量';
  const rows = ['密钥：' + JSON.stringify(canon.text) + '——' + L + ' 个字符，' + keyFrom,
    '明文：' + JSON.stringify(env.plains[0] ?? '') + '——' + (env.plains[0] ?? '').length + ' 个字符' + (seen?.sample === 0 ? '，就是' + labelInText(seen.fn) + '的参数 ' + seen.plain : '')];
  env.segs.forEach((s, i) => rows.push('第 ' + (i + 1) + ' 段：' + JSON.stringify(s.text) + '——' + envelopeSegText(s.role, lead)));
  out.push(paramBox(rows));
  // 2026-12-09 用户（未知自定义算法，第 1 步）：写成能执行的管线，用这一页的各个请求逐字验证（接在加密方式后面、写入位置前面）
  out.push(...pipelineLines(lead, f, r));
  const writeAt = out.length;
  // 写入位置
  if (w && sc) {
    const spot = codeSpot(sc, sc.source, w.fnAt, false);
    const what = w.interceptor ? 'axios 请求拦截器（interceptors.request.use 注册的函数）' : w.callee ? '传给 ' + w.callee + ' 的函数' : '函数';
    out.push(provClick(provHead('ok', '写入位置', what + '——' + spot.text + (w.module ? '，webpack 模块 ' + w.module : '') + '（点这里定位）'), '在代码里定位这个函数', spot.jump));
    const by = [...new Set(w.anchors.map((a) => (a.kind === 'number' ? '写死的数 ' + a.text : a.kind === 'name' ? '字段名 ' + JSON.stringify(a.text) : '用同一个密钥藏起来的字段名 ' + JSON.stringify(a.text) + '（解出来是 ' + f.field + '）')))];
    out.push(provEvidence('依据：' + by.join('、') + ' 都在这个函数里', { hide: true }));
    // 2026-12-09 用户（七麦登录请求的截图）圈出「拼这个值的代码（字符表拼出来的名字已换回字面量）」和下面的代码：「这个也不要」。
    // 只留上面写入位置这一行，点它在代码里定位
  } else {
    out.push(provHead('warn', '写入位置', '不确定', { hint: '算法和明文是从这一页的值反推出来的；已加载的脚本里没找到拼它的代码（时间那段减去的数、字段名），或者找到的不止一处、分不出是哪一处' }));
  }
  // 输入
  const ins: string[] = [];
  const consts: string[] = [];
  for (const s of env.segs) {
    const k = s.role.kind;
    if (k === 'fields-b64' && s.role.kind === 'fields-b64') {
      const sorted = s.role.order === 'sorted' || (s.role.order === 'either' && !!w && /\.sort\(\)/.test(w.code));
      ins.push((s.role.withBody ? '别的地址参数和正文字段的值' : '别的地址参数的值') + (sorted ? '（按字典序拼接）' : ''));
    }
    else if (k === 'path') ins.push('接口路径');
    else if (k === 'time-offset' || k === 'stamp') ins.push('Date.now()');
    else if (k === 'field' && s.role.kind === 'field') ins.push('字段 ' + s.role.name);
    if (s.role.kind === 'time-offset' && s.role.literal !== null) consts.push(String(s.role.literal));
    if (k === 'const') consts.push(JSON.stringify(s.text));
  }
  if (env.sep) consts.push('分隔符 ' + JSON.stringify(env.sep));
  consts.push('密钥 ' + JSON.stringify(canon.text));
  out.push(provHead('info', '输入', [...new Set(ins)].join('、') + '；常量：' + consts.join('、')));
  return { lines: out, writeAt };
}
// ── WASM 写的字段 ──
// 2026-12-07 gdtv.cn（用户：X-ITOUCHTV-Ca-Timestamp「写入位置：没找到」，要写成「WASM 导出函数 a 返回的 Map 字段」、加密方式写
// 「WASM 内部 new Date().getTime()，毫秒时间戳」，Ca-Signature 不要在 JS 里爆破摘要；「最好是所有类似的网站都能分析出来，比如另一个网站是TimeStamp，也能分析出来」）。
// 请求头是 WASM 导出函数构造好、装在 Map 里返回给 JS 的，字段名在 WASM 里是加密的，JS 脚本里没有，按名字找写入位置找不到。
// 按页面里 WASM 模块的字节和 JS 胶水（core/wasm-code.ts、core/wasm-glue.ts，只读源码，不执行）：
//   - 哪个导出函数沿直接调用会构造 Map / 对象 / Headers 并往里写键值（或直接 setRequestHeader），会不会读当前时间；
//   - 胶水里调用它的地方（JS 调用点）、所在的 webpack 模块；记录过它的调用的，JS 里是谁调的（调用栈）；
//   - 这个字段是不是它写的：字段名写在模块的数据里，或记录加密调用时导出函数返回那一刻模块内存里有这个字段的值（任一次请求的）。
//     两样都没有时只是线索：写入位置写「不确定」，不当结论
interface WasmModuleFacts { builders: WasmBuilder[]; glue: Script; calls: GlueCall[] }
const wasmFactsBy = new Map<string, WasmModuleFacts>();
interface WasmLead { mod: { scriptId: string; url: string; name: string; bytes: Uint8Array }; b: WasmBuilder; glue: Script; calls: GlueCall[]; link: string | null }

function wasmModuleFacts(m: { scriptId: string; bytes: Uint8Array }): WasmModuleFacts | null {
  const key = m.scriptId + '|' + m.bytes.length;
  const had = wasmFactsBy.get(key);
  if (had) return had;
  try {
    const g = wasmCallGraph(m.bytes);
    // 胶水：导入的名字（wasm-bindgen 的名字带哈希，够长）出现得最多的脚本
    const names = [...new Set(g.importNames)].filter((n) => n.length >= 12 && /^[A-Za-z_$][\w$]*$/.test(n)).sort((a, b) => b.length - a.length);
    let glue: Script | null = null;
    let best = 0;
    for (const sc of names.length ? scripts : []) {
      if (!sc.source.includes(names[0]) && !(names[1] && sc.source.includes(names[1]))) continue;
      const n = names.filter((x) => sc.source.includes(x)).length;
      if (n > best) { best = n; glue = sc; }
    }
    // 胶水还没加载（或不在「文件」列表里）：不记，下次再找
    if (!glue) return null;
    const builders = wasmBuilders(g, glueImportUses(glue.source, g.importNames));
    const facts: WasmModuleFacts = { builders, glue, calls: builders.length ? glueExportCalls(glue.source, builders.map((b) => b.exportName)) : [] };
    wasmFactsBy.set(key, facts);
    if (wasmFactsBy.size > 16) wasmFactsBy.delete(wasmFactsBy.keys().next().value as string);
    return facts;
  } catch { return null; }
}

/** 记录里 WASM 帧的地址是不是这个模块（data: 地址在记录里只写了长度和摘要；页面里只有一个模块时不用比） */
function wasmModuleMatcher(m: { url: string }): (url: string) => boolean {
  if ((wasmPanel?.modules().length ?? 0) <= 1) return () => true;
  const short = wasmFrameUrl(m.url);
  return (url) => url === m.url || url === short;
}

/** JS 里找不到写这个字段的代码时：页面里构造请求头的 WASM 导出函数（只有一个说得清是哪个的才给） */
function wasmLeadFor(f: WireField): WasmLead | null {
  const mods = wasmPanel?.modules() ?? [];
  if (!mods.length) return null;
  // 同一个字段（同一处、同名）在各次请求里的值：够长、不会碰巧在内存里出现的
  const vals = [...new Set(requests.flatMap((x) => wireFieldsOf(x).filter((g) => g.where === f.where && g.path === f.path).map((g) => g.value)))].filter((v) => v.length >= 8).slice(-200);
  const leads: WasmLead[] = [];
  for (const m of mods) {
    const facts = wasmModuleFacts(m);
    if (!facts?.builders.length) continue;
    // 几个导出函数都会构造的：胶水里有调用点的那个；还分不出就不写
    const bs = facts.builders.length === 1 ? facts.builders : facts.builders.filter((b) => facts.calls.some((c) => c.exportName === b.exportName));
    if (bs.length !== 1) continue;
    let link: string | null = null;
    if (f.field.length >= 4 && dataHasText(m.bytes, f.field, f.where === 'header')) link = '字段名「' + f.field + '」写在这个模块的数据里';
    if (!link && vals.length) {
      const mine = wasmModuleMatcher(m);
      const toks = [...wasmMemTokens].filter(([, x]) => mine(x.url));
      let hit = toks.find(([t]) => vals.includes(t));
      if (!hit) hit = toks.find(([t]) => t.length > 8 && vals.some((v) => t.includes(v)));
      if (hit) {
        const v = vals.find((s) => hit![0] === s || hit![0].includes(s))!;
        link = '记录加密调用时，' + hit[1].fn + ' 返回那一刻模块的内存里有这个字段的值（' + (v === f.value ? '就是这次请求的值' : '同一字段另一次请求的值') + '）';
      }
    }
    leads.push({ mod: m, b: bs[0], glue: facts.glue, calls: facts.calls.filter((c) => c.exportName === bs[0].exportName), link });
  }
  // 确定写了它的模块只有一个就是它；都只是线索时，只有一个模块会构造才写
  const linked = leads.filter((x) => x.link);
  return linked.length === 1 ? linked[0] : linked.length === 0 && leads.length === 1 ? leads[0] : null;
}

function wasmWhere(w: WasmLead): string {
  return 'WASM 导出函数 ' + w.b.exportName + (w.b.container === 'setRequestHeader' ? ' 里调用 setRequestHeader 写的' : ' 返回的 ' + w.b.container + ' 里的字段');
}

/** JS 调用点（胶水里调用这个导出函数的地方）；记录过它的调用的，JS 里是谁调的（调用栈上胶水之外的几帧） */
function wasmCallRows(w: WasmLead): HTMLElement[] {
  const out: HTMLElement[] = [];
  for (const c of w.calls.slice(0, 2)) {
    const spot = codeSpot(w.glue, w.glue.source, c.at, false);
    out.push(provLink('info', 'JS 调用点：' + (c.fn?.label ? c.fn.label + '（' + c.fn.params + ' 个参数）' : '这里') + ' 调用导出函数 ' + c.exportName + '——' + spot.text + (c.module ? '，webpack 模块 ' + c.module : '') + '（点这里定位）', '在代码里定位这个调用', spot.jump));
  }
  const mine = wasmModuleMatcher(w.mod);
  const row = [...cryptoCalls].reverse().find((c) => c.kind === 'wasm' && c.label.includes('导出函数 ' + w.b.exportName + '（') && mine(c.frames[0]?.url ?? ''));
  let n = 0;
  for (const fr of row?.frames.slice(1) ?? []) {
    if (n >= 3) break;
    const at = frameScriptOffset(fr);
    // 胶水里那一帧（上面「JS 调用点」已经写了）不再列；刷新过的页面里同一个脚本是另一个对象，按地址比
    if (!at || at.sc === w.glue || (at.sc.url && at.sc.url === w.glue.url)) continue;
    n++;
    const spot = codeSpot(at.sc, at.sc.source, at.offset, false);
    const mod = webpackModuleAt(at.sc.source, at.offset);
    out.push(provLink('info', (n === 1 ? '记录到的调用方：' : '再往上：') + (fr.functionName || '（匿名函数）') + '——' + spot.text + (mod ? '，webpack 模块 ' + mod.id : '') + '（点这里定位）', '在代码里定位这一帧', spot.jump));
  }
  return out;
}

/** 写入位置：WASM 导出函数构造的请求头 */
function wasmWriterLines(r: NetworkRequestInfo, f: WireField, w: WasmLead): HTMLElement[] {
  const out: HTMLElement[] = [];
  if (w.link) out.push(provHead('info', '写入位置', wasmWhere(w)));
  else {
    out.push(provHead('warn', '写入位置', '不确定', { hint: 'JS 脚本里没有写「' + f.field + '」的代码。页面里的 WASM 模块（' + w.mod.name + '）的导出函数 ' + w.b.exportName
      + (w.b.container === 'setRequestHeader' ? ' 会直接调用 setRequestHeader' : ' 会构造一个 ' + w.b.container + ' 返回给 JS') + (w.b.clock ? '，还会读当前时间（' + w.b.clock + '）' : '')
      + '，可能是它写的' }));
  }
  out.push(...wasmCallRows(w));
  if (!w.link) {
    if (callRec.active) out.push(provLine('info', '正在记录加密调用：' + recomputeHint(r, f) + '。' + w.b.exportName + ' 返回时模块内存里有这个字段的值，就能确定是它写的'));
    else out.push(actionLink('要确定是不是它写的：点这里开始记录加密调用，然后' + recomputeHint(r, f) + '（' + w.b.exportName + ' 返回时模块内存里有这个字段的值，就是它写的）', '在脚本里认出的加密函数和 WASM 导出函数上记录页面的调用（只读，不改页面）', () => { void startCallRecording(); }));
  }
  if (w.link) out.push(provEvidence('依据：JS 脚本里没有写「' + f.field + '」的代码；' + w.link + '；' + w.b.exportName + ' 沿直接调用会经胶水的导入'
    + (w.b.container === 'setRequestHeader' ? '调用 setRequestHeader' : '构造 ' + w.b.container + '、往里写键值') + '，胶水把它的返回值交给 JS'));
  return out;
}

/** 整个值就是发请求那一刻的时间戳（13 位毫秒、10 位秒；与发这个请求的时间相差不到 3 秒） */
function wholeStamp(v: string, at: number): { ms: number; unit: '毫秒' | '秒级' } | null {
  const t = v.trim();
  const ms = /^1\d{12}$/.test(t) ? Number(t) : /^1\d{9}$/.test(t) ? Number(t) * 1000 : null;
  return ms !== null && at > 0 && Math.abs(at - ms) <= 3000 ? { ms, unit: t.length === 13 ? '毫秒' : '秒级' } : null;
}

/** 时间戳的加密方式（算法）和输入。写它的是 WASM 导出函数、沿直接调用会读当前时间的：写明在 WASM 里怎么读的 */
function stampVerdictLines(st: { ms: number; unit: string }, at: number, w: WasmLead | null): HTMLElement[] {
  const unit = st.unit + '时间戳';
  if (w?.link && w.b.clock) {
    return [
      provHead('ok', '加密方式', 'WASM 内部 ' + w.b.clock + '，' + unit),
      provLine('info', '输入：调用导出函数 ' + w.b.exportName + ' 那一刻的当前时间（经导入 ' + (w.b.clock === 'Date.now()' ? 'Date.now()' : 'new Date()、getTime()') + ' 取的），没有加密'),
      provEvidence('依据：值与发这个请求的时间相差 ' + Math.abs(at - st.ms) + ' 毫秒；' + w.b.exportName + ' 沿直接调用会调用胶水里做 ' + w.b.clock + ' 的导入；' + w.link),
    ];
  }
  return [provHead('ok', '加密方式', '没有加密：' + unit + '，就是发这个请求的时间'), provLine('info', '输入：发这个请求时的当前时间'),
    provEvidence('依据：值与发这个请求的时间相差 ' + Math.abs(at - st.ms) + ' 毫秒')];
}

/** WASM 写的签名一类的字段：不在 JS 里爆破。tried：拿记录到的模块内存里的串重算过的（没算出来） */
function wasmSignLines(r: NetworkRequestInfo, f: WireField, w: WasmLead, tried: { tokens: number; tried: number } | null): HTMLElement[] {
  const out: HTMLElement[] = [];
  const caller = w.calls[0]?.fn;
  if (w.link) {
    out.push(provHead('warn', '加密方式', '签名在 WASM 内部，无法从 JS 静态还原'));
    out.push(provLine('info', '输入：传给导出函数 ' + w.b.exportName + ' 的参数' + (caller?.label ? '（JS 调用点 ' + caller.label + ' 的 ' + caller.params + ' 个参数）' : '') + '；在 WASM 里怎么拼、用什么算法：不确定'));
  } else {
    out.push(provHead('warn', '加密方式', '不确定', { tip: 'JS 脚本里没有写这个字段的代码；页面里 WASM 模块的导出函数 ' + w.b.exportName + (w.b.container === 'setRequestHeader' ? ' 会直接调用 setRequestHeader' : ' 会构造 ' + w.b.container + ' 返回给 JS') + '，多半是在 WASM 里算的，所以没有在 JS 里重算摘要、试解密' }));
  }
  if (tried) out.push(provEvidence('重算：用 ' + w.b.exportName + ' 返回时模块内存里的 ' + tried.tokens + ' 个串当密钥、盐，按标准摘要和 HMAC 的常见拼法算了 ' + tried.tried + ' 次，没有算出这个值', { hide: true }));
  else if (!w.link) { /* 「开始记录」写在下面的写入位置里 */ }
  else if (callRec.active) out.push(provLine('info', '正在记录加密调用：' + recomputeHint(r, f)));
  else out.push(actionLink('要看 WASM 里用的密钥和拼出来的串：点这里开始记录加密调用，然后' + recomputeHint(r, f) + '（记下 ' + w.b.exportName + ' 返回时模块内存里的串，拿来按 HMAC、标准摘要重算）', '在脚本里认出的加密函数和 WASM 导出函数上记录页面的调用（只读，不改页面）', () => { void startCallRecording(); }));
  return out;
}

async function showFieldProvenance(r: NetworkRequestInfo, f: WireField, out: HTMLElement): Promise<void> {
  const seq = ++provSeq;
  dropLocalJobs('field');
  dropLocalJobs('ahead');
  out.replaceChildren(provLine('info', '正在找写「' + f.path + '」的位置…'));
  // 开始记录时据此盯浏览器自带的函数（这个请求里像加密的请求头、Cookie 和发请求的 open、fetch）
  if (f.where === 'query' || f.where === 'header' || f.where === 'cookie') watchFor = { field: f.field, watches: watchesFor(r) };
  const lines: HTMLElement[] = [];
  // ① 同一接口记录到的值
  // 2026-12-05 用户：「这里写的不好，地址就不用写了，把加密的结果显示出来；加密方式我不要推测的……我要确定的，不确定的就写着不确定，
  // 包括是魔改的算法也要确定是哪里魔改了」。开头不写接口地址，直接显示这个字段的值；加密方式在下面核对之后填进来（fieldVerdictLines）
  const label = requestLabel({ method: r.method, url: r.url });
  const vals = requests.filter((x) => requestLabel({ method: x.method, url: x.url }) === label).flatMap((x) => wireFieldsOf(x).filter((g) => g.where === f.where && g.path === f.path).map((g) => g.value));
  const shapes = fieldShapes(vals);
  // 带时间戳的：与发这个请求的时间比一比（时间戳是发请求时取的，就是每次都变的那一段）
  const vs = valueShape(f.value, r.time);
  const lag = vs.stamp ? Math.round((r.time - vs.stamp.ms) / 1000) : null;
  lines.push(provHead('info', '值', vs.text + (lag === null ? '' : Math.abs(lag) <= 2 ? '，就是发这个请求的时间' : lag > 0 ? '，比发这个请求早 ' + fmtSeconds(lag) : '，比发这个请求晚 ' + fmtSeconds(-lag))));
  const valueBox = bodyBlock(f.value, { encoded: true });
  lines.push(valueBox);
  // 2026-12-07 用户（请求页四站实测）：值是「前缀 + Base64 包着的 JSON」的，把这一层拆开
  lines.push(...envelopeLines(f.value, r.time));
  const distinct = [...new Set(vals)];
  // 2026-12-06 华能电商（瑞数）：怎么变（每个请求都换 / 一次页面加载里不变、刷新后换）、各个值共有的那一段
  const same = sameValueText(r, f), change = valueChangeLines(r, f, same);
  lines.push(...change);
  if (same && !change.length) lines.push(provLine('info', same));
  // 上面已经写了怎么变：同一接口的值只有一种形状时不再列（有几种长度时下面要提醒可能有几条写入路径，照旧列出来）
  if (vals.length > 1 && (!change.length || (distinct.length > 1 && shapes.length > 1))) {
    lines.push(provLine('info', distinct.length === 1 ? '同一接口的 ' + vals.length + ' 次请求里这个值都相同' : '同一接口的 ' + vals.length + ' 次请求里有 ' + distinct.length + ' 个不同的值（' + shapes.map((s) => s.shape + ' ×' + s.count).join('；') + '），另外的：'));
    for (const v of distinct.filter((v) => v !== f.value).slice(0, 3)) lines.push(bodyBlock(v, { encoded: true }));
  }
  let verdictAt = lines.length;
  // 值先显示出来；不用找写入位置就能确定的来源（写死在脚本或页面 HTML 里、更早的返回内容给的）马上查，确定了就写在值的下面
  out.replaceChildren(...lines, provLine('info', '正在核对「' + f.path + '」的加密方式…'));
  const origin = await fieldOriginLines(r, f, () => seq === provSeq, (text) => { if (seq === provSeq) out.replaceChildren(...lines, provLine('info', text)); });
  if (seq !== provSeq || !origin) return;
  if (origin.settled) lines.push(...origin.lines);
  if (origin.final) { out.replaceChildren(...lines); return; }
  /** 本机存的规则定下的加密方式那几行（这一页的请求按规则算出的值和线上的逐字相同）；没有用规则时 null */
  let byRule: HTMLElement[] | null = null;
  let ruleShown: RuleShown | undefined;
  // 2026-12-07 七麦 analysis：「分段明文 → 循环密钥异或 → Base64」这一类认出来了：算法、明文各段、写入位置、输入都写出来，
  // 不再试标准的摘要、密文（用户：「检测到 @# 结构后直接走自定义编码规则……不要 27055 种组合乱撞」）
  if (!origin.settled) {
    const xl = await xorLeadFor(r, f);
    if (seq !== provSeq) return;
    if (xl) {
      // 2026-12-10 第 4 步：记录加密调用时从拼这个值的函数开始（它执行期间记页面调用的浏览器自带函数）
      if (xl.w && xl.sc) traceSeedsFor = { field: f.field, header: f.where === 'header', seeds: [{ sc: xl.sc, start: xl.w.at, end: xl.w.at + 1 }], scan: [xl.sc], value: f.value };
      const xv = xorLeadLines(r, f, xl);
      const writeAt = lines.length + xv.writeAt;
      lines.push(...xv.lines); out.replaceChildren(...lines);
      // 2026-12-16：记录到算出这个值的那次调用的，加密位置（连同它的调用栈）照样列在写入位置前面。2026-12-15 用户说过按规则定下来的那种
      // 「怎么没有加密位置了？改进」，这里原来也是认出来就只写写入位置
      const rec = await recordedVerdictLines(r, f, () => seq === provSeq, () => { /* 上面已经写出来了，不写进度 */ });
      if (seq !== provSeq || rec?.placeAt === undefined) return;
      // 明文是它的哪个参数、密钥从哪来，上面的框里已经写了：传给它的值不再列一遍（那里按请求里的值对，还会说时间、分隔符「对不上」），只要标题和调用栈
      const brief = xl.seen?.sample === 0 && rec.rowsAt !== undefined;
      const place = brief ? [...rec.lines.slice(rec.placeAt, Math.min(rec.placeAt + 2, rec.rowsAt!)), ...rec.lines.slice(rec.rowsAt)] : rec.lines.slice(rec.placeAt);
      lines.splice(writeAt, 0, ...place); out.replaceChildren(...lines); return;
    }
    // 2026-12-10 第 3 步：这一页合成不出、本机有规则：用规则；对不上的照实写一行，接着走原来的分析。
    // 2026-12-15 用户（截图：按本机存的规则算出了加密方式，下面什么位置都没有）：「怎么没有加密位置了？改进」——原来用规则定下来就到此为止。
    // 现在当作定下来的加密方式（写在加密位置前面），下面照常写记录到的加密位置、找写入位置，和按这一页的请求算出来时一样
    const ro = await ruleOnlyLines(r, f, () => seq === provSeq);
    if (seq !== provSeq) return;
    if (ro?.ok) { byRule = ro.lines; ruleShown = ro.shown; lines.push(...ro.lines); out.replaceChildren(...lines); }
    else if (ro) lines.push(...ro.lines);
  }
  // 记录到的加密调用里有算出这个值的：马上写出来（加密位置、能重算的连算法一起），不用等找写入位置
  let recorded: RecordedVerdict | null = null;
  let sm2Settled = false;
  if (!origin.settled) {
    recorded = await recordedVerdictLines(r, f, () => seq === provSeq, (text) => { if (seq === provSeq) out.replaceChildren(...lines, provLine('info', text)); });
    if (seq !== provSeq || !recorded) return;
    // 加密方式已经按规则定了（上面那几行）：记录里只要加密位置这一段（placeAt 起），记录自己核对出的加密方式不再写一遍；当作定了，后面不再核对
    if (byRule) recorded = { ...recorded, settled: true, lines: recorded.placeAt !== undefined ? recorded.lines.slice(recorded.placeAt) : [], ...(recorded.placeAt !== undefined ? { placeAt: 0 } : {}) };
    // 2026-12-05 SM2（知网登录的 pwd）：记录里没核对出来的，只看值也认得出（C1 在 SM2 曲线上）：结论写在记录到的那几行（加密位置）前面，不用等找写入位置
    const sm2c = recorded.settled ? null : parseSm2Cipher(isBinaryString(f.value) ? '' : f.value);
    if (sm2c) {
      const during = callRec.startedAt > 0 && r.time >= callRec.startedAt && (callRec.active || !callRec.stoppedAt || r.time <= callRec.stoppedAt);
      const l = await sm2VerdictLines(sm2c, null, recorded.note, during, () => seq === provSeq, (text) => { if (seq === provSeq) out.replaceChildren(...lines, provLine('info', text)); });
      if (seq !== provSeq || !l) return;
      lines.push(...l);
      sm2Settled = true;
    }
    const recAt = lines.length;
    lines.push(...recorded.lines);
    // 2026-12-08 用户（截图：加密位置和它的调用栈排在前面，「加密方式：UUID（第 4 版，随机生成）」排在后面）：「加密方式要写在加密位置的前面」。
    // 记录到的这几行没定下加密方式时，后面核对出来的加密方式（定了的、不确定的）插在加密位置这一段前面
    verdictAt = recorded.placeAt !== undefined ? recAt + recorded.placeAt : lines.length;
  }
  // 2026-12-14 S5：加密交给了浏览器自带的 crypto.subtle：记录到的调用在本地按 WebCrypto 重算，算出来的字节在这个值里才算定了。
  // 前面已经定了加密位置的（按写法挑出的函数拼成了这个值），加密方式插在加密位置前面；没定的，连加密位置一起写
  if (!origin.settled && recorded && !recorded.settled && !sm2Settled) {
    const sl = await subtleVerdictLines(r, f, !!recorded.located, () => seq === provSeq);
    if (seq !== provSeq || !sl) return;
    if (sl.length) {
      if (recorded.located) { lines.splice(verdictAt, 0, ...sl); verdictAt += sl.length; } else lines.push(...sl);
      recorded.settled = true;
      recorded.located = true;
    }
  }
  const settledEarly = origin.settled || !!recorded?.settled || sm2Settled;
  const headEnd = lines.length;
  out.replaceChildren(...lines, provLine('info', '正在找写「' + f.path + '」的位置…'));
  // 2026-12-04 路线第 6 项：虚拟机记录里有这个值（例如签名在 btoa 的结果里）：点一下去「虚拟机」页，从那一条往回追
  const vmHits = f.value.length >= 4 ? vmPanel?.countMatches(f.value) ?? 0 : 0;
  if (vmHits > 0) {
    const l = provLine('ok', '虚拟机记录里有 ' + vmHits + ' 条含这个值：点这里查看、往回追');
    l.style.cursor = 'pointer';
    l.addEventListener('click', () => vmPanel?.search(f.value));
    lines.push(l);
  }
  // SM2 的密文：长度跟着明文变，DER 写法里 x、y 最高位是 1 时前面还要补一个 0——长度不同是这个缘故，不是有几条写入路径
  let lenWarn: HTMLElement | null = null;
  // 2026-12-15：按规则定下加密方式、规则把这些值都逐字算出来了的：长度不同是输入长短不同，不写这句（同最后按搜到的管线去掉它）
  const ruleEx = byRule?.map((h) => explained.get(h)).find((x) => !!x);
  if (new Set(shapes.map((s) => s.shape.split(' · ')[0])).size > 1 && !(ruleEx && vals.every((x) => ruleEx.has(x.trim()))) && ![...new Set(vals)].slice(0, 20).every((x) => !isBinaryString(x) && !!parseSm2Cipher(x.trim()))) {
    lenWarn = provLine('warn', '同一字段有不止一种长度：可能有不止一条写入路径（例如签名后又被包装函数改写、重试时换了值）。每一种都要对到实际发出的请求，再决定用哪一种');
    lines.push(lenWarn);
  }
  // ② 断点时变量的值
  for (const snap of pauseSnaps) {
    const sc = scripts.find((x) => x.url === snap.url);
    for (const e of matchPauseValues(snap.id, snap.values, label, [f])) {
      const ln = sc && e.declStart >= 0 ? sc.source.slice(0, e.declStart).split('\n').length : 0;
      const how = e.match === 'exact' ? '与它相同' : e.match === 'value-in-field' ? '是它的一部分' : '包含它';
      lines.push(provLine('ok', '断点时变量 ' + e.original + '（' + shortUrl(snap.url) + (ln ? ' 第 ' + ln + ' 行声明' : '') + '）的值' + how));
    }
  }
  // 记录时停在浏览器自带的函数上记到的：参数、请求头、Cookie 是谁加的（源码里找不到写入位置的那种），Cookie 是不是服务器发的
  const nat = f.where === 'query' || f.where === 'header' || f.where === 'cookie' ? await nativeFieldLines(r, f, () => seq === provSeq) : null;
  if (seq !== provSeq) return;
  if (nat?.lines.length) { lines.push(...nat.lines); out.replaceChildren(...lines, provLine('info', '正在找写「' + f.path + '」的位置…')); }
  // ③ 写入位置：这次请求调用栈上的脚本
  // 2026-12-15（6d，猿人学 match/1）：调用栈上不在「文件」列表里的脚本——页面 HTML 里的内联脚本、eval 出来的——先加进列表（下面只在列表里的脚本里找）
  if (rtStatus === 'connected') {
    await listFrameScripts([...r.frames, ...(recorded?.frames ?? []), ...pauseTrail.filter((p) => p.time <= r.time).flatMap((p) => p.frames)], () => seq === provSeq);
    if (seq !== provSeq) return;
  }
  const byScript = new Map<Script, { scriptId: string; stack: StackOffset[] }>();
  r.frames.forEach((fr, i) => {
    const at = frameScriptOffset(fr);
    if (!at) return;
    const e = byScript.get(at.sc) ?? { scriptId: fr.scriptId, stack: [] };
    e.stack.push({ frame: i, offset: at.offset });
    byScript.set(at.sc, e);
  });
  // 2026-12-06 Fable 复核（nhsa 的 x-tif-signature、encData）：请求拦截器里写的字段，发请求时调用栈上没有它（拦截器早就返回了），
  // 但上面记录到的、算出这个值的那次加密调用的调用栈经过它：这几帧在各脚本里的位置（原文偏移）
  const recAt = new Map<Script, number[]>();
  for (const fr of recorded?.frames ?? []) {
    const at = frameScriptOffset(fr);
    if (!at) continue;
    const list = recAt.get(at.sc) ?? [];
    list.push(at.offset);
    recAt.set(at.sc, list);
  }
  // 发这次请求之前的暂停：调用栈上各帧在各脚本里的位置（原文偏移）
  const pausedAt = new Map<Script, number[]>();
  for (const p of pauseTrail) {
    if (p.time > r.time) continue;
    for (const fr of p.frames) {
      const at = frameScriptOffset(fr);
      if (!at) continue;
      const list = pausedAt.get(at.sc) ?? [];
      list.push(at.offset);
      pausedAt.set(at.sc, list);
    }
  }
  interface Prep { sc: Script; scriptId: string; restored: boolean; code: string; stack: StackOffset[]; paused: number[]; rec: number[]; writers: FieldWriter[]; offStack: boolean }
  /**
   * 按调用栈分类时给每个脚本的名字（写在「在 某某 第几行调用」里）。2026-12-15：一个页面的几段内联脚本名字相同，带上起点分开，显示时换回名字和页面上的行号（见 callAtText）
   */
  const relLabel = (p: Prep): string => scriptLabel(p.sc) + (isInlineScript(p.sc) ? '@' + (p.sc.startLine ?? 0) + ':' + (p.sc.startColumn ?? 0) : '') + (p.restored ? ' 还原后' : ' ');
  /** 「在 某某 第几行」：内联脚本的行号按页面 */
  const callAtText = (label: string, line: number | undefined): string => {
    const p = prepared.find((x) => relLabel(x) === label);
    if (!p) return label + '第 ' + line + ' 行';
    return scriptLabel(p.sc) + (p.restored ? ' 还原后第 ' + line : ' 第 ' + pageLine(p.sc, line ?? 0)) + ' 行';
  };
  const prepared: Prep[] = [];
  const progress = (text: string): void => { out.replaceChildren(...lines.slice(0, headEnd), provLine('info', text)); };
  const keepWriters = (wk: string, ws: FieldWriter[]): void => { if (writersBy.size >= 64) writersBy.delete(writersBy.keys().next().value as string); writersBy.set(wk, ws); };
  // 2026-12-06 chng（瑞数）的 kbfJdf1e：第一次点等了 61 秒，41.7 秒在等 2.4 MB 的 chunk-vendors 的还原视图、8.6 秒在等 eval 生成的脚本的，
  // 这两个脚本里没有这个名字，还原视图也变不出来。还没有还原视图的脚本先看要不要等：有运行时证据的（解码值、断点读到的值）等；
  // 没有的在原文上看一遍（Worker 里，core/view-gain.ts）——还原视图的静态变换能让这个字段多出写入位置、或脚本做过控制流平坦化的才等，
  // 其余的直接在原文里找。原因写在进度那一行里
  let evidence = viewEvidenceCheck();
  const needs = new Map<Script, string>();
  /** 在原文上看一遍：等还原视图有没有帮助、不等的话写入位置在哪（都记下来）；没看成返回 undefined */
  const scanning = new Map<string, Promise<ViewGain | undefined>>();
  const scanField = (sc: Script, wk: string): Promise<ViewGain | undefined> => {
    const had = scanning.get(wk);
    if (had) return had;
    const run = localTry<FieldScan>({ job: 'field-scan', code: sc.source, field: f.field, header: f.where === 'header', cookie: f.where === 'cookie' }, 'field', '字段溯源：分析 ' + scriptLabel(sc) + ' 出错').then((scan) => {
      scanning.delete(wk);
      if (!scan) return undefined;
      if (viewGainBy.size >= 256) viewGainBy.delete(viewGainBy.keys().next().value as string);
      viewGainBy.set(wk, scan.gain);
      if (scan.writers) keepWriters(wk, scan.writers);
      return scan.gain;
    });
    scanning.set(wk, run);
    return run;
  };
  /** 还没有还原视图的脚本要等还原视图的原因；空字符串：不用等，在原文里找。null：用户已经点了别的字段 */
  const viewNeed = async (sc: Script): Promise<string | null> => {
    const known = needs.get(sc);
    if (known !== undefined) return known;
    let why = evidence(sc);
    if (!why) {
      const wk = codeKey(sc, false, sc.source) + ':' + f.where + ':' + f.field;
      let gain = viewGainBy.get(wk);
      if (gain === undefined) {
        progress('正在 ' + scriptLabel(sc) + ' 里找写「' + f.path + '」的位置…');
        gain = await scanField(sc, wk);
        if (seq !== provSeq) return null;
      }
      // 在原文上没看成（解析不了、超时）：照旧等还原视图
      why = gain === undefined ? '混淆的字段名要先解码' : gain ? VIEW_GAIN_TEXT[gain] : '';
      if (gain) rtLog('info', '字段溯源：' + scriptLabel(sc) + ' 要等还原视图（' + VIEW_GAIN_TEXT[gain] + '）');
    }
    needs.set(sc, why);
    return why;
  };
  /** 这几个脚本里要等还原视图的同时开始生成（各在自己的 Worker 里），下面按原来的顺序一个个取用。false：用户已经点了别的字段 */
  const startViews = async (list: Script[]): Promise<boolean> => {
    const todo = list.filter((sc) => typeof sc.recovered !== 'string');
    ensureRestoredViews(todo.filter((sc) => !!evidence(sc)));
    for (const sc of todo) {
      const why = await viewNeed(sc);
      if (why === null) return false;
      if (why) ensureRestoredViews([sc]);
    }
    return true;
  };
  /** 准备一个脚本（要的话等还原视图、写入位置；解析和查找在 Worker 里做）。false：用户已经点了别的字段，这一次作废 */
  /**
   * 2026-12-06 nhsa：原文里找不到写这个字段的代码、脚本里有认出的解码函数（字段名可能是编码的）：先不下断点解码它，
   * 有了解码值，还原视图里就有这个名字（evidence 变为真，照旧等还原视图）。一个 3–4 MB 的脚本要一分钟左右，所以按调用栈的顺序一个个来，
   * 前面的脚本里已经找到写入位置就不再解码后面的。false：用户已经点了别的字段
   */
  const decodeIfHidden = async (sc: Script): Promise<boolean> => {
    if (prepared.some((p) => p.writers.length > 0)) return true;
    let gate = decodableWithoutPause(sc);
    if (!gate) return true;
    const header = f.where === 'header';
    if (header ? sc.source.toLowerCase().includes(f.field.toLowerCase()) : sc.source.includes(f.field)) {
      const wk = codeKey(sc, false, sc.source) + ':' + f.where + ':' + f.field;
      let raw = writersBy.get(wk);
      if (!raw) {
        progress('正在 ' + scriptLabel(sc) + ' 里找写「' + f.path + '」的位置…');
        const got = await localTry<FieldWriter[]>({ job: 'field-writers', code: sc.source, field: f.field, header, cookie: f.where === 'cookie' }, 'field', '字段溯源：分析 ' + scriptLabel(sc) + ' 出错');
        if (seq !== provSeq) return false;
        if (!got) return true;
        keepWriters(wk, got);
        raw = got;
      }
      if (raw.length) return true;
    }
    // 静态分析还没做完：等它（看它有没有解码函数）
    if ('analyzing' in gate) {
      progress('正在等 ' + scriptLabel(sc) + ' 的静态分析做完（原文里找不到写「' + f.field + '」的代码，要看它有没有解码函数）…');
      if (!(await waitAnalyzed(gate.analyzing, () => seq === provSeq))) return false;
      gate = decodableWithoutPause(sc);
      if (!gate || 'analyzing' in gate) return true;
    }
    progress('正在解码 ' + scriptLabel(sc) + ' 里的字符串（原文里找不到写「' + f.field + '」的代码，名字可能是编码的；大的脚本要一分钟左右）…');
    const got = await decodeForField(sc, gate.runtimeId);
    if (seq !== provSeq) return false;
    if (got) { needs.delete(sc); evidence = viewEvidenceCheck(); }
    return true;
  };
  const prepare = async (sc: Script, scriptId: string, rawStack: StackOffset[], offStack: boolean): Promise<boolean> => {
    if (!(await decodeIfHidden(sc))) return false;
    if (typeof sc.recovered !== 'string') {
      const why = await viewNeed(sc);
      if (why === null) return false;
      if (why) {
        const others = [...viewInFlight.keys()].filter((x) => x !== sc).length;
        progress('正在生成 ' + scriptLabel(sc) + ' 的还原视图（' + why + (others ? '；另外 ' + others + ' 个脚本的也在生成或者排着' : '') + '）…');
        try { await ensureRestoredView(sc); } catch (err: any) { rtLog('warn', '字段溯源：生成还原视图失败：' + String(err?.message ?? err)); }
        if (seq !== provSeq) return false;
      }
    }
    const pm = restoredPosOf.get(sc);
    const restored = typeof sc.recovered === 'string' && !!pm;
    const code = restored ? (sc.recovered as string) : sc.source;
    const wk = codeKey(sc, restored, code) + ':' + f.where + ':' + f.field;
    let writers = writersBy.get(wk) ?? null;
    if (!writers) {
      progress('正在 ' + scriptLabel(sc) + ' 里找写「' + f.path + '」的位置…');
      writers = await localTry<FieldWriter[]>({ job: 'field-writers', code, field: f.field, header: f.where === 'header', cookie: f.where === 'cookie' }, 'field', '字段溯源：分析 ' + scriptLabel(sc) + ' 出错');
      if (seq !== provSeq) return false;
      // 解析不了的脚本不看（与原来相同）
      if (!writers) return true;
      keepWriters(wk, writers);
    }
    const stack = rawStack.map((s) => ({ frame: s.frame, offset: restored ? (mapRange(pm!, 'input-to-gen', s.offset, s.offset + 1, code)?.start ?? -1) : s.offset })).filter((s) => s.offset >= 0);
    const toView = (o: number): number => (restored ? (mapRange(pm!, 'input-to-gen', o, o + 1, code)?.start ?? -1) : o);
    const paused = (pausedAt.get(sc) ?? []).map(toView).filter((o) => o >= 0);
    const rec = (recAt.get(sc) ?? []).map(toView).filter((o) => o >= 0);
    prepared.push({ sc, scriptId, restored, code, stack, paused, rec, writers, offStack });
    return true;
  };
  // 要等还原视图的几个脚本同时生成（各在自己的 Worker 里），下面按原来的顺序一个个取用：结果与一个个生成时相同，只是不用一个等一个
  const firstScripts = [...byScript].slice(0, PROV_SCRIPT_MAX);
  if (!(await startViews(firstScripts.map(([sc]) => sc)))) return;
  /**
   * 不在看过的脚本里、原文（或已有的还原后代码）里像是写了这个字段的脚本。
   * 2026-12-15：还不在列表里的内联脚本、eval 出来的脚本也算（选中了才加进列表）
   */
  const candidateMentions = (): { sc: Script; escaped: boolean }[] => [...scripts, ...(rtStatus === 'connected' ? unlistedScripts() : [])]
    .filter((sc) => !prepared.some((p) => p.sc === sc)).map((sc) => ({ sc, m: fieldMention(sc, f.field, f.where === 'header') }))
    .filter((x) => x.m !== null).map((x) => ({ sc: x.sc, escaped: x.m === 'escaped' }));
  // 有要等还原视图的：等的时候分析字段的 Worker 闲着，先看一遍不在调用栈上、像是写了这个字段的脚本（调用栈上没有确认的写入时就要看它们，见下面的 candidates）
  const waitingViews = (): boolean => seq === provSeq && firstScripts.some(([sc]) => typeof sc.recovered !== 'string' && viewInFlight.has(sc));
  if (waitingViews()) void (async () => {
    for (const { sc } of candidateMentions().filter((x) => scripts.includes(x.sc) && !firstScripts.some(([y]) => y === x.sc)).slice(0, PROV_EXTRA_MAX)) {
      const wk = codeKey(sc, false, sc.source) + ':' + f.where + ':' + f.field;
      if (!waitingViews()) return;
      if (typeof sc.recovered !== 'string' && !viewGainBy.has(wk) && !evidence(sc)) await scanField(sc, wk);
    }
  })();
  for (const [sc, e] of firstScripts) if (!(await prepare(sc, e.scriptId, e.stack, false))) return;
  // 所有脚本放在一起对：写字段的函数和调用它的函数常常不在同一个文件里（写 code 的 k 在 8551，调用它的在 4678）
  /**
   * null：用户已经点了别的字段。
   * 看过的脚本里一处写入都没有时不做：没有要分类的，也没有要靠中间那一层接上的（这个活要给每个脚本建作用域，2.4 MB 的脚本一次几秒）。
   * wantTargets：一处写入都没有也做——候选的脚本比一次看的多，要靠「调用栈上的函数调用到的模块」排先后
   */
  const relate = async (wantTargets = false): Promise<RelatedResult | null> => {
    if (!wantTargets && prepared.every((p) => p.writers.length === 0)) return { related: prepared.map(() => []), wanted: [] };
    // 写入位置由 Worker 用它自己找出来的那一批（分类要靠对象本身找回语法树里的节点），这里只给代码和调用栈
    const list = prepared.map((p) => ({ label: relLabel(p), url: p.sc.url, code: p.code, stack: p.stack }));
    progress('正在按这次请求的调用栈核对找到的写入位置…');
    const got = await localTry<RelatedResult>({ job: 'relate-writers', scripts: list, field: f.field, header: f.where === 'header', cookie: f.where === 'cookie' }, 'field', '字段溯源：按调用栈给写入位置分类时出错');
    if (seq !== provSeq) return null;
    // 分类出错也要把找到的写入位置列出来（都按未确认），不能停在「正在找…」
    return got ?? { related: prepared.map((x) => x.writers.map((w) => ({ ...w, role: 'elsewhere' as const, frame: null }))), wanted: [] };
  };
  const candidates = (): Script[] => candidateMentions().map((x) => x.sc);
  let res: RelatedResult;
  { const got = await relate(byScript.size > 0 && prepared.every((p) => p.writers.length === 0) && candidates().length > PROV_EXTRA_MAX); if (!got) return; res = got; }
  // 调用栈上的脚本里没有确认的写入（在调用栈上的、发请求前调用过的）：写它的函数所在的脚本可能整个都不在调用栈上。
  // 先看原文里像是写了这个字段的脚本（调用栈上的函数调用到的模块所在的排前面）；还没有，再把调用到的模块所在的脚本找来接上中间那一层
  // 记录到的、算出这个值的那次加密调用经过的写入也算确认了（不用再去找不在调用栈上的脚本）
  const confirmed = (): boolean => res.related.some((ws, i) => ws.some((w) => w.role === 'last' || w.role === 'on-stack' || w.role === 'called-before'
    || !!prepared[i]?.rec.some((o) => o >= w.start && o <= w.end)));
  let extraLeft = PROV_EXTRA_MAX;
  let skipped = 0;
  if (byScript.size > 0 && !confirmed()) {
    // 调用栈上排在第 6 个之后、前面没看的脚本也在候选里（带着它自己的帧）
    const more = (sc: Script): Promise<boolean> => { const e = byScript.get(sc); return prepare(sc, e?.scriptId ?? liveScriptId(sc) ?? '', e?.stack ?? [], !e); };
    const rest = scripts.filter((sc) => !prepared.some((p) => p.sc === sc));
    const withField = candidateMentions();
    const rank = (sc: Script): number => (byScript.has(sc) ? 0 : res.wanted.length && definesWanted(sc, res.wanted) ? 1 : 2);
    // 2026-12-15：同一档里，只有键名写成转义字才认得出的排在原来就认得的后面（原来挑中的不被挤掉）
    const ranked = withField.map((x) => ({ sc: x.sc, r: rank(x.sc) * 2 + (x.escaped ? 1 : 0) })).sort((a, b) => a.r - b.r).map((x) => x.sc);
    skipped = Math.max(0, ranked.length - extraLeft);
    const pick = ranked.slice(0, extraLeft).map(adoptScript).filter((sc): sc is Script => !!sc);
    if (!(await startViews(pick))) return;
    for (const sc of pick) { if (!(await more(sc))) return; extraLeft--; }
    if (extraLeft < PROV_EXTRA_MAX) { const got = await relate(); if (!got) return; res = got; }
    if (!confirmed() && res.wanted.length && extraLeft > 0) {
      const bridges = rest.filter((sc) => !prepared.some((p) => p.sc === sc) && definesWanted(sc, res.wanted)).slice(0, Math.min(2, extraLeft));
      if (!(await startViews(bridges))) return;
      for (const sc of bridges) { if (!(await more(sc))) return; extraLeft--; }
      if (bridges.length) { const got = await relate(); if (!got) return; res = got; }
    }
  }
  // 2026-12-15（6d，猿人学 match/1）：调用栈上的函数在发请求之前调用的全局函数（window.reqm()、reqm()），看过的脚本里没有它的定义：
  // 定义它的脚本——列表里别的文件、页面里别的 <script>、eval 出来的——也拿来看。两段写在一个文件里时（c.html）这一处本来就找得到，
  // 页面把它们分成两段 <script>、或者 eval 出来时也要找得到。已经有确认的写入时只看像是写了这个字段的；最多再看 3 个
  if (byScript.size > 0 && rtStatus === 'connected') {
    let left = 3;
    for (let round = 0; round < 3 && left > 0 && res.globals?.length; round++) {
      const names = res.globals;
      const defined = (list: Script[]): Script[] => list.filter((sc) => !prepared.some((p) => p.sc === sc) && sc.source.length <= 3_000_000 && definesGlobal(sc.source, names));
      let defs = defined([...scripts, ...unlistedScripts()]);
      // 列表里和后台送来的脚本里都没有：可能在后台没取源码的小匿名脚本里（eval 出来的一个函数）
      if (!defs.length) {
        progress('正在找定义 ' + names.slice(0, 3).join('、') + ' 的脚本…');
        if (!(await fetchTinyScripts(() => seq === provSeq))) return;
        defs = defined(unlistedScripts());
      }
      const writes = (sc: Script): boolean => mayWriteField(sc, f.field, f.where === 'header');
      const strict = confirmed();
      const pick = defs.filter((sc) => !strict || writes(sc)).sort((a, b) => Number(writes(b)) - Number(writes(a)))
        .slice(0, Math.min(2, left)).map(adoptScript).filter((sc): sc is Script => !!sc && !prepared.some((p) => p.sc === sc));
      if (!pick.length) break;
      if (!(await startViews(pick))) return;
      for (const sc of pick) { if (!(await prepare(sc, liveScriptId(sc) ?? '', [], true))) return; left--; }
      const got = await relate();
      if (!got) return;
      res = got;
    }
  }
  if (seq !== provSeq) return;
  const verdictPending = settledEarly ? null : provLine('info', '正在核对「' + f.path + '」的加密方式…');
  if (verdictPending) lines.splice(verdictAt, 0, verdictPending);
  // 2026-12-18（match/1）：加密方式已经按规则定了的，真正算摘要的那一处也写在加密方式后面、写入位置上面（见 hashPlaceLines）。值是页面、脚本里写死的不写
  const hashSlot = settledEarly && !origin.settled && !recorded?.located ? document.createElement('div') : null;
  if (hashSlot) { hashSlot.hidden = true; lines.splice(verdictAt, 0, hashSlot); }
  const found: FoundWriter[] = [];
  prepared.forEach((p, i) => {
    for (const w of res.related[i]) {
      // 断点停在过这个函数里（所在函数里最内层的那一个）：这次页面加载里、发这次请求之前，它执行过
      const pausedIn = !!w.fn && p.paused.some((o) => o >= w.fn!.start && o <= w.fn!.end);
      // 算出这个值的那次加密调用经过这一处写入（line），或发生在它所在的函数执行期间（fn）
      const rec = p.rec.some((o) => o >= w.start && o <= w.end) ? 'line' as const : w.fn && p.rec.some((o) => o >= w.fn!.start && o <= w.fn!.end) ? 'fn' as const : null;
      found.push({ sc: p.sc, scriptId: p.scriptId, w, restored: p.restored, offStack: p.offStack, ...(pausedIn ? { pausedIn } : {}), ...(rec ? { rec } : {}) });
    }
  });
  // 每个脚本各自排出了一个「最后一次写入」：跨脚本只留离发请求最近（帧号最小）的那个，其余的就是在调用栈上
  const lasts = found.filter((x) => x.w.role === 'last').sort((a, b) => (a.w.frame ?? 99) - (b.w.frame ?? 99));
  for (const x of lasts.slice(1)) x.w = { ...x.w, role: 'on-stack' };
  const order: Record<RelatedWriter['role'], number> = { last: 0, 'on-stack': 1, branch: 2, 'called-before': 3, used: 4, callback: 5, 'after-call': 6, elsewhere: 7 };
  const recRank = (x: { rec?: 'line' | 'fn' }): number => (x.rec === 'line' ? 0 : x.rec === 'fn' ? 1 : 2);
  found.sort((a, b) => recRank(a) - recRank(b) || order[a.w.role] - order[b.w.role] || Number(!!b.pausedIn) - Number(!!a.pausedIn) || Number(!!b.w.certain) - Number(!!a.w.certain)
    || Number(a.offStack) - Number(b.offStack) || (a.w.through?.length ?? 0) - (b.w.through?.length ?? 0) || (a.w.frame ?? 99) - (b.w.frame ?? 99));
  // 往里追的起点（记录加密调用时用）：这个字段的写入位置，对回原文
  {
    const seeds: TraceSeed[] = [];
    for (const x of found.slice(0, 8)) {
      const pm = restoredPosOf.get(x.sc);
      const o = x.restored && pm ? mapRange(pm, 'gen-to-input', x.w.start, x.w.end, x.sc.source) : { start: x.w.start, end: x.w.end };
      if (o && o.start >= 0) seeds.push({ sc: x.sc, start: o.start, end: o.end });
    }
    traceSeedsFor = { field: f.field, header: f.where === 'header', seeds, scan: prepared.filter((x) => !x.offStack).map((x) => x.sc), value: f.value };
  }
  // 调用栈上的脚本比一次找的多时照实说：只找了离发请求最近的几个；另外看了不在调用栈上的脚本也照实说
  const extra = prepared.filter((p) => p.offStack).length;
  const onStack = prepared.length - extra;
  const searched = (byScript.size <= onStack ? '在这次请求调用栈上的 ' + byScript.size + ' 个脚本'
    : '这次请求调用栈上有 ' + byScript.size + ' 个脚本，在' + (onStack === PROV_SCRIPT_MAX ? '离发请求最近的 ' + PROV_SCRIPT_MAX + ' 个' : '其中 ' + onStack + ' 个'))
    + (extra ? '、另外 ' + extra + ' 个不在调用栈上的脚本' : '') + (skipped ? '（还有 ' + skipped + ' 个像是写了这个字段的脚本没看）' : '') + '里';
  // 2026-12-06 同花顺：请求头是在页面换上去的 XMLHttpRequest 方法、fetch 里设的（发请求那一刻的调用栈上没有它，名字是运行时算出来的）
  let hooked: { lines: HTMLElement[]; seeds: TraceSeed[] } | null = null;
  if (found.length === 0 && (f.where === 'header' || f.where === 'cookie') && !nat?.found && !recorded?.nameComputed && rtStatus === 'connected') {
    const hw = await hookHeaderWriters(() => seq === provSeq, progress);
    if (seq !== provSeq) return;
    hooked = hw?.length ? (f.where === 'cookie' ? hookCookieLines(f, hw) : hookWriteLines(f, hw)) : null;
    if (hooked?.seeds.length) {
      traceSeedsFor = { field: f.field, header: f.where === 'header', seeds: hooked.seeds, scan: traceSeedsFor?.scan ?? [], value: f.value };
      hookSeedsKept = { field: f.field, value: f.value, seeds: hooked.seeds };
    }
  }
  // 上面已经写了是谁加的（停在浏览器自带的函数上看到的）：源码里找不到的不再写
  // 2026-12-07 gdtv：JS 里没找到写它的代码：页面里的 WASM 导出函数构造了请求头的（确定是它写的，或只是线索）
  const wasm = found.length === 0 && !hooked ? wasmLeadFor(f) : null;
  if (hooked) lines.push(...hooked.lines);
  // 确定是 WASM 写的：浏览器自带的函数上看到的（谁调的 setRequestHeader）上面写了，这里写它是哪里来的；只是线索时，只在源码里找不到的时候写
  else if (wasm && (wasm.link || (!nat?.found && !recorded?.nameComputed))) lines.push(...wasmWriterLines(r, f, wasm));
  else if (byScript.size === 0) { if (!nat?.found) lines.push(provHead('warn', '写入位置', '找不到'), provEvidence('这次请求调用栈上的脚本都不在「文件」列表里')); }
  // 2026-12-05 用户：「这句话搜不到就不用写」——名字是运行时算出来的，上面已经写了；这里只指回上面的调用栈，不再解释搜不到
  else if (found.length === 0 && recorded?.nameComputed) lines.push(provHead('info', '写入位置', '见上面「加密位置」的调用栈'));
  else if (found.length === 0 && nat?.found) { /* 上面已经写了 */ }
  else if (found.length === 0) lines.push(provHead('warn', '写入位置', '没找到'), provEvidence(searched + '没找到写「' + f.field + '」的代码：字段名可能是运行时拼出来的、还没解码（在发请求的位置下断点，解码后再看），也可能是浏览器或别的脚本加的'
    + (f.where === 'query' || f.where === 'header' || f.where === 'cookie' ? '。开始记录加密调用、再刷新页面让它发一次这个请求：会停在浏览器自带的 ' + (f.where === 'query' ? 'XMLHttpRequest.open、fetch' : f.where === 'header' ? 'setRequestHeader' : 'document.cookie 的写入') + ' 上，看是哪段代码加的' : '')));
  else {
    lines.push(provHead('info', '写入位置', '', { tip: searched + '找' }));
    if (f.where === 'header' && !found.some((x) => x.w.toHeader)) {
      lines.push(provLine('warn', '没找到明确写进请求头的代码（x.headers[…]、headers: { … }、setRequestHeader…）：下面只是同名属性的写入，可能和这个请求头无关'));
    } else if (f.where === 'header' && found.length === 1) {
      lines.push(provEvidence((extra ? '找过的脚本里' : '调用栈上的脚本里') + '只有这一处把「' + f.field + '」写进请求头'));
    }
  }
  for (const x of found.slice(0, 40)) {
    const row = document.createElement('div');
    row.className = 'req-writer role-' + x.w.role;
    const tag = document.createElement('span');
    tag.className = 'req-tag' + (x.w.role === 'elsewhere' || x.w.role === 'after-call' ? ' lib' : '');
    // 发请求前调用过：是谁调用的（帧、函数；隔了几层时中间经过谁；在别的脚本里时写出脚本和行）、调用时用的名字（导出名、别名）；
    // 有一层没对到声明、或那次调用不一定走过的标「静态推断」。用到：是谁用到了哪个对象（都是静态推断）
    const calledBy = x.w.role === 'called-before'
      ? (x.w.certain ? '' : '（静态推断）') + '（帧 #' + x.w.frame + ' ' + (x.w.via || '(匿名函数)')
        + (x.w.through?.length ? '，经 ' + x.w.through.join(' → ') + ' 调到这里' : '')
        + (x.w.callScript ? '，在 ' + callAtText(x.w.callScript, x.w.callLine) : '') + (x.w.calledAs ? '，调用时用的名字是 ' + x.w.calledAs : '')
        + (x.w.callbackOf ? '，是它传给 ' + x.w.callbackOf + ' 的回调' : '') + '）'
      : x.w.role === 'used' ? '（静态推断）（帧 #' + x.w.frame + ' ' + (x.w.via || '(匿名函数)') + ' 用到了 ' + x.w.object + '）' : null;
    tag.textContent = ROLE_TEXT[x.w.role] + (calledBy !== null ? calledBy : x.w.role === 'callback' ? '（传给 ' + (x.w.via || '别的函数') + '，发请求前执行完已返回）'
      : x.w.frame !== null && x.w.role !== 'last' && x.w.role !== 'elsewhere' ? '（帧 #' + x.w.frame + (x.w.via ? ' ' + x.w.via : '') + '）' : x.w.role === 'last' ? '（帧 #' + x.w.frame + '）' : '');
    if (ROLE_TIP[x.w.role]) tag.title = ROLE_TIP[x.w.role]!;
    // 2026-12-18 用户（match/1 的 m）：分清拼接的位置和写进请求的位置（发请求前就执行完的、调用栈上的都写；只是同名的写入不写）
    if (x.w.value && x.w.role !== 'elsewhere' && x.w.role !== 'after-call') tag.textContent += x.w.value === 'join' ? ' · 拼接位置' : ' · 写入请求位置';
    if (x.rec === 'line' && x.w.role !== 'last' && x.w.role !== 'on-stack') {
      // 记录到的那次加密调用（返回值就是这个值）的调用栈经过这一行：这次的值就是这里写进去的，不再说「未确认」
      row.className = 'req-writer role-last';
      tag.classList.remove('lib');
      tag.textContent = '这次的值写在这里（算出它的那次加密调用经过这一行）';
      tag.title = '发请求那一刻的调用栈上没有这一行（请求拦截器之类，发请求之前就执行完返回了）；上面记录到的那次加密调用返回的正是这个值，它的调用栈经过这一行';
    } else if (x.rec === 'line' || x.rec === 'fn') {
      tag.classList.remove('lib');
      tag.textContent += x.rec === 'line' ? ' · 算出这个值的那次加密调用经过这一行' : ' · 算出这个值的那次加密调用发生在这个函数里';
    }
    if (x.pausedIn) {
      // 这次页面加载里、发这次请求之前断点停在过这个函数里：它确实执行过（是不是写给这次请求，看断点时的值）
      tag.classList.remove('lib');
      tag.textContent += ' · 发请求前断点停过这个函数';
    }
    const loc = document.createElement('span');
    loc.className = 'req-loc';
    // 原文压缩成一行时只写行号定不了位：把列也写出来
    const rawCol = x.restored ? 0 : x.w.start - (lineStartsOfScript(x.sc)[x.w.line - 1] ?? 0);
    loc.textContent = scriptLabel(x.sc) + (x.restored ? ' 还原后第 ' + x.w.line : ' 第 ' + pageLine(x.sc, x.w.line)) + ' 行' + (rawCol >= 200 ? '第 ' + (rawCol + 1) + ' 列' : '') + (x.w.fn ? ' · ' + (x.w.fn.name || '(匿名函数)') : ' · 顶层')
      // 2026-12-07 用户（请求页四站实测）：字段名先放进变量再写的（var R = "X-Sign"; r.headers[R] = …），写明这个变量是什么
      + (x.w.keyVar ? ' · 字段名写的是变量 ' + x.w.keyVar.name + '（声明时是 ' + JSON.stringify(x.w.keyVar.value) + '）' : '');
    const code = document.createElement('code');
    code.className = 'req-writer-code';
    code.textContent = x.w.text;
    row.append(tag, loc, code);
    row.title = '在还原后代码里定位这一行';
    prefetchRowView(x.sc, false);
    row.addEventListener('click', () => {
      const pm = restoredPosOf.get(x.sc);
      const o = x.restored && pm ? mapRange(pm, 'gen-to-input', x.w.start, x.w.start + 1, x.sc.source)?.start ?? -1 : x.w.start;
      if (o < 0) { setStatus('这一处对不回原文'); return; }
      const starts = lineStartOffsets(x.sc.source);
      let ln = 0;
      while (ln + 1 < starts.length && starts[ln + 1] <= o) ln++;
      const ds = discoveredScripts.get(x.scriptId);
      const sl = ds?.startLine ?? x.sc.startLine ?? 0;
      const col = o - starts[ln] + (ln === 0 ? (ds?.startColumn ?? x.sc.startColumn ?? 0) : 0);
      void jumpToFunction({ scriptId: x.scriptId, lineNumber: ln + sl, columnNumber: col }, true).then((why) => { if (why) setStatus('定位写入位置：' + why); });
    });
    lines.push(row);
  }
  if (found.length > 40) lines.push(provLine('info', '……共 ' + found.length + ' 处，只列前 40 处'));
  out.replaceChildren(...lines);
  // 2026-12-16（match/12）：加密方式是按规则写的：写它的代码找到了，Base64 是不是浏览器自带的 btoa 做的再看一遍
  if (ruleShown) await ruleStepsByCode(ruleShown, r, f, found, prepared, () => seq === provSeq);
  if (hashSlot && seq === provSeq) {
    const hp = await hashPlaceLines(r, f, found, prepared, () => seq === provSeq);
    if (seq !== provSeq) return;
    if (hp?.length) hashSlot.replaceWith(...hp);
  }
  // 写入位置已经显示出来；加密方式核对完再填到值的下面
  if (!verdictPending) return;
  const verdict = await fieldVerdictLines(r, f, prepared, origin, recorded, () => seq === provSeq, (text) => { if (seq === provSeq) verdictPending.textContent = text; }, nat?.why ?? [], wasm, found);
  if (seq !== provSeq || !verdict) return;
  // 2026-12-18 用户（match/1 的 m）：真正算摘要的那一处（eval 出来的 window.f = hex_md5(…)）也标出来，接在加密方式后面、写入位置上面。
  // 记录到的调用已经在调用栈里标出加密位置的（绿色那一行）不再写
  if (!recorded?.located) {
    const hp = await hashPlaceLines(r, f, found, prepared, () => seq === provSeq);
    if (seq !== provSeq || !hp) return;
    verdict.push(...hp);
  }
  // 2026-12-16 用户（写在截图的值旁边）：「如果不变而且分析不出来是什么加密就变成绿色」：三次都没变过、加密方式没定下来的，值是绿色的。
  // 2026-12-17 用户（app-guestid，5 个请求都是这个值，圈出「加密方式：不确定」）：「不变的话就不用说加密方式不确定」：
  // 这一行、和下面怎么做才能确定的几行（开始记录、再发一次）都不显示
  const unsure = verdict.filter((x) => x.dataset.role === 'head' && x.classList.contains('warn') && /^加密方式/.test(x.textContent ?? ''));
  if (unsure.length && steadyField(r, f)) {
    valueBox.classList.add('steady');
    for (const x of verdict) if ((unsure.includes(x) && /不确定/.test(x.textContent ?? '')) || x.dataset.role === 'action' || x.dataset.role === 'before') x.style.display = 'none';
  }
  verdictPending.replaceWith(...verdict);
  // 2026-12-14 第 5 步：搜到的管线把那句提醒里的每一个值（同一个请求里的第二个、别的站点同名接口的也算）都逐字算出来了：
  // 长度不同是输入长短不同，不是有几条写入路径（独立复核 #6：只看「全都对上」会把没搜到的值也算进去）
  const ex = verdict.map((h) => explained.get(h)).find((x) => !!x);
  if (lenWarn && ex && vals.every((x) => ex.has(x.trim()))) { lenWarn.remove(); lines.splice(lines.indexOf(lenWarn), 1); }
}

/** 摘要算法的十六进制输出有几个字符 */
const DIGEST_HEX_LEN: Record<string, number> = { MD5: 32, 'SHA-1': 40, 'RIPEMD-160': 40, 'SHA-224': 56, 'SHA-256': 64, SM3: 64, 'SHA-512': 128 };
/**
 * 2026-12-18 用户（猿人学 match/1：「插件不但要标出 request() 里 obj.m = ... 的拼接位置，还要沿 window.match1 追到 oo0O0 eval 出来的自定义 MD5 hex_md5/core_md5，
 * 把它标成真正的哈希/加密位置」）。这个值里有摘要的十六进制输出（MD5 的 32 个字符……），脚本里有含这种摘要常量的函数：
 * 从那个函数按调用关系往外，找到页面把消息交给摘要库的那一处（core/hash-place.ts），写成「哈希计算位置」：调用的那一行、含常量的函数，都能点。
 * 结果写进全局名字（window.f）、拼这个字段的函数里读了它的，写明是它拼进去的。改过常量的摘要找不到那一处时写「未定位」；标准的找不到不写（CryptoJS 这类库按调用关系找不到）
 */
async function hashPlaceLines(r: NetworkRequestInfo, f: WireField, found: FoundWriter[], prepared: { sc: Script; restored: boolean; code: string; writers: FieldWriter[] }[], alive: () => boolean): Promise<HTMLElement[] | null> {
  const runs = new Set((f.value.match(/[0-9a-f]{32,}|[0-9A-F]{32,}/g) ?? []).map((x) => x.length));
  if (![...runs].some((n) => Object.values(DIGEST_HEX_LEN).includes(n))) return [];
  // 和加密方式核对时看的同一批：写入位置所在的脚本，原文里有摘要常量的脚本（只差几个字面量的 eval 出来的只看最新的一份）
  // 不在列表里的（最新的在前）排在列表前面：每次请求重新 eval 一份的，列表里可能已经有旧的一份，只差几个字面量的只写最新的那一份
  const pool = [...prepared.map((p) => p.sc), ...(rtStatus === 'connected' ? unlistedScripts(true) : []), ...scripts];
  // 只差几个字面量的几份里留脚本编号最大的（最新 eval 的）
  const idOf = (sc: Script): number => Number(sc.scriptId ?? liveScriptId(sc) ?? 0) || 0;
  const newest = new Map<string, Script>();
  const lit = (src: string): string => src.replace(/(['"])(?:\\.|(?!\1)[^\\\n])*\1/g, '""').replace(/\d+/g, '0');
  const libs = pool.filter((sc, i) => pool.indexOf(sc) === i && sc.source.length <= 3_000_000 && DIGEST_MARK.test(sc.source))
    .filter((sc, _i, all) => { if (sc.url) return true; const k = lit(sc.source); if (!newest.has(k)) for (const x of all) if (!x.url && lit(x.source) === k && (!newest.has(k) || idOf(x) > idOf(newest.get(k)!))) newest.set(k, x); return newest.get(k) === sc; })
    .map((sc) => ({ sc, odd: DIGEST_PAIRS.some(([a, b]) => a.test(sc.source) !== b.test(sc.source)) }))
    .sort((a, b) => Number(b.odd) - Number(a.odd)).slice(0, 8).map((x) => x.sc);
  const hits: { sc: Script; fd: CryptoFinding; sites: HashCallSite[] }[] = [];
  for (const sc of libs) {
    const cr = await cryptoOf(sc, false, sc.source);
    if (!alive()) return null;
    const fds = (cr?.findings ?? []).filter((x) => x.fn && x.status !== 'partial' && runs.has(DIGEST_HEX_LEN[x.algo] ?? -1));
    // 同一个函数既有标准的一组又有改过的一组（match/1 的 core_md5）：按改过的算
    const byFn = new Map<number, CryptoFinding>();
    for (const x of fds) { const had = byFn.get(x.fn!.start); if (!had || (had.status !== 'modified' && x.status === 'modified')) byFn.set(x.fn!.start, x); }
    for (const fd of byFn.values()) {
      const sites = await localTry<HashCallSite[]>({ job: 'hash-calls', code: sc.source, offset: fd.fn!.body ?? fd.fn!.start + 1 }, 'field', '哈希计算位置：分析 ' + shortUrl(sc.url) + ' 出错');
      if (!alive()) return null;
      hits.push({ sc, fd, sites: sites ?? [] });
    }
  }
  const located = hits.filter((h) => h.sites.length);
  // 记录加密调用记到了这次请求之前、返回值就是值里这一段摘要的调用（每次重新 eval 的那一份里的也记得到，见 call-recorder.ts 的 evalSites）：连调用栈一起写
  const lens = Object.values(DIGEST_HEX_LEN);
  const rec = cryptoCalls.filter((c) => c.time <= r.time + 300 && typeof c.ret?.s === 'string' && lens.includes(c.ret.s.length) && runs.has(c.ret.s.length) && f.value.includes(c.ret.s))
    .sort((a, b) => Number(a.kind === 'core') - Number(b.kind === 'core') || b.time - a.time)[0];
  const recLines = (): HTMLElement[] => {
    if (!rec) return [];
    const name = rec.frames[0]?.functionName || rec.label.replace(/（.*$/, '');
    const arg = rec.args.find((a) => a.frame === 0 && typeof a.s === 'string')?.s;
    const call = name + '(' + (arg === undefined ? '…' : JSON.stringify(arg.length > 40 ? arg.slice(0, 40) + '…' : arg)) + ')';
    return [provLine('ok', '记录到的调用：' + call + ' 返回的 ' + rec.ret!.s!.length + ' 个字符就是值里的这一段'),
      ...rec.frames.slice(0, 5).map((fr, i) => callFrameRow(fr, i === 0 ? '这里算的摘要' : '再往上 #' + i, i === 0))];
  };
  if (!located.length) return rec ? [provHead('info', '哈希计算位置', ''), ...recLines()] : hits.some((h) => h.fd.status === 'modified') ? [provHead('warn', '真正哈希位置未定位', '')] : [];
  // 改过常量的排前面；最多写 2 个摘要函数
  located.sort((a, b) => Number(b.fd.status === 'modified') - Number(a.fd.status === 'modified'));
  const out: HTMLElement[] = [provHead('info', '哈希计算位置', '')];
  const row = (tagText: string, sc: Script, at: number, line: number, where: string, code: string): HTMLElement => {
    const el = document.createElement('div');
    el.className = 'req-writer role-last';
    const tag = document.createElement('span');
    tag.className = 'req-tag';
    tag.textContent = tagText;
    const loc = document.createElement('span');
    loc.className = 'req-loc';
    const col = at - (lineStartsOfScript(sc)[line - 1] ?? 0);
    loc.textContent = scriptLabel(sc) + ' 第 ' + pageLine(sc, line) + ' 行' + (col >= 200 ? '第 ' + (col + 1) + ' 列' : '') + ' · ' + where;
    const c = document.createElement('code');
    c.className = 'req-writer-code';
    c.textContent = code;
    el.append(tag, loc, c);
    el.title = '在源代码里定位这一行';
    const spot = codeSpot(sc, sc.source, at, false);
    el.addEventListener('click', spot.jump);
    return el;
  };
  for (const h of located.slice(0, 2)) {
    const algo = h.fd.status === 'modified' ? '改过常量的 ' + h.fd.algo : h.fd.algo;
    for (const s of h.sites) {
      // 结果写进的地方（window.f）在拼这个字段的函数里读到了
      const user = s.target ? found.find((x) => { const p = prepared.find((q) => q.sc === x.sc); return !!p && !!x.w.fn && readsTarget(p.code.slice(x.w.fn.start, x.w.fn.end), s.target!); }) : undefined;
      const tagText = '这里调用 ' + s.callee + '（' + algo + '）' + (s.target ? '，结果放进 ' + s.target : '') + (user ? '，' + (user.w.fn?.name || '(匿名函数)') + ' 拼「' + f.field + '」时用到它' : '');
      out.push(row(tagText, h.sc, s.start, s.line, s.fn ?? '顶层', s.text));
    }
    const fn = h.fd.fn!;
    const head = h.sc.source.slice(fn.start, Math.min(fn.end, fn.start + 120)).replace(/\s+/g, ' ');
    out.push(row(h.fd.status === 'modified' ? '改过的常量在这个函数里（' + h.fd.modified.length + ' 个和标准不同）' : '含 ' + h.fd.algo + ' 常量的函数', h.sc, fn.start, h.sc.source.slice(0, fn.start).split('\n').length, fn.name || '(匿名函数)', head + (fn.end - fn.start > 120 ? '…' : '')));
  }
  out.push(...recLines());
  return out;
}

/**
 * 2026-12-05 用户：「目标地址：https://www.ccprec.com/projectSecPage/#/cqzspl 接口地址：https://www.ccprec.com/honsanCloudAct 请求体和响应是加密的 插件没有解出来」。
 * 整段请求体是密文（二进制、整段 Base64……），没有字段名可以找写入位置。点「(正文)」：
 *   ① 值（二进制的写成十六进制）；
 *   ② 记录到的加密调用里返回了这段请求体的：加密位置、传给它的值（明文），和别的加密字段一样；
 *   ③ 只是编码的：在本地解码；
 *   ④ 在本地按标准算法解（脚本里加密调用附近的字面量、加密函数闭包里的值当密钥）；
 *   ⑤ 页面里的解密函数：请求体和返回内容常用同一套加解密（ccprec 的 { encrypt: A, decrypt: k }），用它解得出明文就是这段请求体的明文
 *      （页面自己的函数算的，算法照旧写不确定）；
 *   都不行写不确定。加密位置要记录到那次加密调用才确定：给记录加密调用的入口
 */
async function showBodyProvenance(r: NetworkRequestInfo, f: WireField, out: HTMLElement): Promise<void> {
  const seq = ++provSeq;
  dropLocalJobs('field');
  dropLocalJobs('ahead');
  const alive = (): boolean => seq === provSeq;
  const bin = isBinaryString(f.value);
  const bytes = bin ? latin1Bytes(f.value) : null;
  const lines: HTMLElement[] = [];
  lines.push(provHead('info', '值', bytes ? binaryFacts(bytes) : valueShape(f.value).text));
  lines.push(bodyBlock(bytes ? hexDump(bytes) : f.value, { encoded: true }));
  if (r.postDataTruncated) lines.push(provLine('warn', '正文超过 32 KB，这里只有前 32 KB：解出来的明文也只有前面一段，或者解不出来'));
  const progress = (text: string): void => { if (alive()) out.replaceChildren(...lines, provLine('info', text)); };
  progress('正在核对请求体…');
  // ② 记录到的加密调用里返回了这段请求体的
  const recorded = await recordedVerdictLines(r, f, alive, progress);
  if (!alive() || !recorded) return;
  const recAt = lines.length;
  lines.push(...recorded.lines);
  if (recorded.located) {
    // 2026-12-08 用户：「加密方式要写在加密位置的前面」：没定下加密方式的，「不确定」和它的说明、加密过程插在加密位置这一段前面
    if (!recorded.settled) lines.splice(recorded.placeAt !== undefined ? recAt + recorded.placeAt : lines.length, 0, provHead('warn', '加密方式', '不确定'), ...(recorded.note ? [whyUnsure(recorded.note)] : []), ...(recorded.process ?? []));
    out.replaceChildren(...lines);
    return;
  }
  // ③ 只是编码
  if (!bin) {
    const dec = decodeOnly(f.value.trim());
    if (dec) {
      lines.push(provHead('ok', '加密方式', '没有加密，只是编码（' + dec.steps.join(' → ') + '之后就是读得通的文本）'));
      lines.push(bodyBlock(dec.text, { plain: true }));
      out.replaceChildren(...lines);
      return;
    }
  }
  // 发这次请求的调用栈上的脚本在前
  const near: Script[] = [];
  for (const fr of r.frames) { const at = frameScriptOffset(fr); if (at && !near.includes(at.sc)) near.push(at.sc); }
  if (activeScript && !near.includes(activeScript)) near.push(activeScript);
  const others = scripts.filter((s) => !near.includes(s) && s.source.length <= 3_000_000);
  // ④ 本地按标准算法解
  const local = await localDecrypt(f.value, [...near.slice(0, 6), ...others], new Set(), alive, progress, 'encrypt', Date.now() + 5000);
  if (!alive() || !local) return;
  if (local.hit && !local.hit.ivUnknown) {
    const h = local.hit;
    const place = local.site ? await codePlaceRows(local.site.u, { start: local.site.site.start, end: local.site.site.end, fn: local.site.site.fn ? local.site.site.fn.label : '顶层' }, '加密', 'field', alive) : [];
    if (!alive() || !place) return;
    const det = localHitLines(local, '', !place.length);
    if (!(await withParamOrigins(h, det, r, f.where + ' ' + f.path, alive, f))) return;
    lines.push(...det, ...place);
    if (h.text !== null) { lines.push(provHead('info', '解开后的明文', '', h.compressed ? { hint: '解密后还有一层 ' + h.compressed + ' 压缩，已经解压' } : {})); lines.push(bodyBlock(h.text, { plain: true })); }
    out.replaceChildren(...lines);
    return;
  }
  // ⑤ 页面里的解密函数
  progress('正在找页面里的解密函数（请求体和返回内容常用同一套加解密）…');
  const cands = await decryptCandsIn(near, others, 'field', alive, progress);
  if (!alive() || !cands) return;
  const got = cands.length && f.value.length <= 512 * 1024 ? await tryDecryptCands(f.value, cands, 'field', alive, progress) : { hit: null, tries: [] as string[] };
  if (!alive() || !got) return;
  if (got.hit) {
    const h = got.hit;
    lines.push(provHead('ok', '明文', '', { hint: candHitHint(h, '请求体') }));
    lines.push(bodyBlock(plainTextOf(h.plain, h.json), { plain: true }));
    // 2026-12-07 用户圈出「当密文解：……都解不开」：「这些不需要显示」。试过没试出来的这里也不显示
    lines.push(provHead('warn', '加密方式', '不确定'), whyUnsure('上面的明文是页面自己的函数算出来的，由此看不出它用的是什么算法'));
    if (local.used.length) lines.push(provEvidence('在本地按标准的 AES / SM4 / 3DES / DES / RC4 试了 ' + local.tried + ' 种组合，都解不开', { hide: true }));
  } else {
    const rsa = await bodyRsaLines(r);
    if (!alive()) return;
    lines.push(provHead('warn', '加密方式', '不确定'), ...rsa);
    lines.push(provEvidence('没解出来。' + (local.used.length ? '在本地按标准的 AES / SM4 / 3DES / DES / RC4 试了 ' + local.tried + ' 种组合（' + local.siteCount + ' 处加密调用附近的 ' + local.literals + ' 个字面量' + (local.live ? '、加密函数闭包里的 ' + local.live + ' 个值' : '') + '当密钥），都解不开' : '脚本里没找到写成 x.encrypt(…) 的加密调用，没有可以在本地试的密钥')
      + '；' + (cands.length ? '页面里的解密函数试了 ' + Math.min(cands.length, 16) + ' 个，都没解出明文：' + got.tries.slice(0, 4).join('；') : '页面里没找到解密函数（名字像 decrypt，或里面调用了 x.decrypt(…)）'), { hide: true }));
  }
  // 加密位置：记录到那次加密调用才确定。和别的字段一样：这次请求是记录期间发的还对不上，再发也一样，不叫用户再发
  const during = callRec.startedAt > 0 && r.time >= callRec.startedAt && (callRec.active || !callRec.stoppedAt || r.time <= callRec.stoppedAt);
  if (recorded.note) lines.push(whyUnsure(recorded.note));
  else if (during && recGone(r).n) lines.push(...goneLines(recGone(r), '加密的'));
  else if (during) lines.push(whyUnsure('这次请求是记录期间发的，记录着的 ' + (callRec.points + callRec.seeds) + ' 个函数一次都没有被调用：加密它的函数不在记录着的函数里（名字被压缩了，或算法是页面自己写的），再发请求也一样'));
  if (callRec.active) { if (!during) lines.push(beforeRecLine('让页面再发一次，再点新请求里的「(正文)」', '重新搜索、翻页或刷新页面都会再发；记录到的那次加密调用就是加密位置')); }
  // 2026-12-14 晚上用户：「遇到不确定的不要自动开启加密定位记录」：只给开始记录的入口
  else lines.push(actionLink('要确定它的加密位置：点这里开始记录加密调用', '在脚本里认出的加密、解密、摘要、签名函数上记录页面的调用（只读，不改页面）。开始以后让页面再发一次这个请求（重新搜索、翻页或刷新页面），再点新请求里的「(正文)」', () => { void startCallRecording(); }));
  out.replaceChildren(...lines);
}

// ── 2026-12-03 路线第 8 项（docs/ROADMAP.md）：返回数据解密 ──
// 先固定原始返回内容的身份（状态、类型、长度、SHA-256），分出看起来加密的部分；再在调用栈上的脚本和当前脚本的还原后代码里找解密函数，
// 在页面里只读地对加密的部分各试一次（outsideRefFor 取到的必须就是这个函数），解出明文的显示在请求旁边，可以导出解密函数（第 4 项，带上这组输入输出核对）。
// Skill：references/response-decode-playbook.md（先固定原始内容；按层还原；别把「只是编码」当成加密）
let respSeq = 0;
/** 调试器看到的这个脚本的编号（按 URL 与源码对；从网络收进来的脚本自己没记） */
function liveScriptId(sc: Script): string | undefined {
  const live = [...discoveredScripts.values()].find((d) => !retiredScriptIds.has(d.scriptId) && d.url === sc.url && d.source === sc.source);
  return live?.scriptId ?? sc.scriptId;
}
/** 传给解密函数的一组输入（JSON 文本，buildExportCheck 用）：二进制的写成字节（ArrayBuffer 或 Uint8Array），别的是这个字符串 */
function decryptArgs(value: string, form: 'ArrayBuffer' | 'Uint8Array' | null): string {
  return form ? JSON.stringify([{ [BYTES_KEY]: form, v: Array.from(latin1Bytes(value)) }]) : JSON.stringify([value]);
}
/**
 * 页面里只读调用被拒绝时：切出这个解密函数（第 4 项），读它用到的页面里的值，在沙箱里解一次。
 * 2026-12-05 ccprec：二进制的密文按 ArrayBuffer 传（axios 的 responseType: 'arraybuffer' 交给处理函数的就是它），解出来的不像明文再按 Uint8Array 试一次。
 * args：解出明文的那组输入（导出解密函数时用它核对）
 */
async function decryptInSandbox(sc: Script, o: { start: number; end: number }, rStart: number | undefined, value: string, owner: LocalOwner = 'resp', alive?: () => boolean): Promise<{ out?: string; reason?: string; args?: string }> {
  if (typeof sc.recovered !== 'string') { try { await refreshRestoredView(sc); } catch { /* 下面说明 */ } }
  const pm = restoredPosOf.get(sc);
  if (typeof sc.recovered !== 'string' || !pm) return { reason: '没有还原视图' };
  const rs = rStart ?? mapRange(pm, 'input-to-gen', o.start, o.start + 1, sc.recovered)?.start;
  if (rs === undefined) return { reason: '在还原后代码里找不到这个函数' };
  const plan = await localTry<ReturnType<typeof planFunctionExport>>({ job: 'export-plan', code: sc.recovered, at: rs + 1 }, owner, '解密函数：切出它的代码出错');
  // 用户已经点了别的（这一类的 Worker 活被取消）：不再往下做（2026-12-06 nhsa：接着做的那一步在面板主线程上解析整个原文，2 秒）
  if (alive && !alive()) return { reason: '已经在看别的' };
  if (!plan) return { reason: '没能切出这个函数' };
  if (!plan.ok) return { reason: plan.message };
  const forms = isBinaryString(value) ? (['ArrayBuffer', 'Uint8Array'] as const) : [null];
  const { values, reasons } = await exportValuesFor(sc, plan, { args: decryptArgs(value, forms[0]), expected: 'null' }, owner, alive);
  if (alive && !alive()) return { reason: '已经在看别的' };
  // 没读到的页面里的值和原因（沙箱里报错时多半是缺了它们）
  const missing = missingExternals(plan, values).map((x) => x.name + (reasons.get(x.name) ? '：' + reasons.get(x.name) : ''));
  let last: { out?: string; reason?: string; args?: string } = { reason: '沙箱没有返回结果' };
  for (const form of forms) {
    const args = decryptArgs(value, form);
    const res: any = await callSandbox('export-run', { code: buildExportCheck(plan, values, [args]) });
    const r0 = Array.isArray(res) ? res[0] : null;
    if (!r0) { last = { reason: '沙箱没有返回结果' }; continue; }
    if (!r0.ok) { last = { reason: '沙箱里报错：' + String(r0.error).slice(0, 120) + (missing.length ? '（没读到页面里的 ' + missing.join('；') + '）' : '') }; continue; }
    last = { out: r0.value ?? 'undefined', args };
    let v: unknown;
    try { v = JSON.parse(last.out!); } catch { v = undefined; }
    if (readablePlain(typeof v === 'string' ? v : v !== undefined ? JSON.stringify(v) : '', value).readable) return last;
  }
  return last;
}

// ── 返回内容的显示 ──
/**
 * 2026-12-05 用户：「返回内容这里在设置里加一个格式化按钮默认格式化，而且默认用省略号，显示不下的就不显示，就不要滚动条了；
 * 如果是加密的就直接用省略号不要滚动条了」。
 *   - 设置 →「请求」→「返回内容格式化」（默认勾选）：是 JSON 时按缩进排好再显示，内容不变；取消勾选按原样显示；
 *   - 收起时（默认）最多显示几行，每行显示不下的截成省略号（样式做的），后面还有的用一行「…」表示；没有滚动条；
 *   - 整段是密文或编码（Base64、十六进制）的只显示一行，显示不下的截成省略号；
 *   - 点一下展开全部，再点收起。选中文字时的那一下不算。
 * 同一天用户试用后：「点省略号可以展开，我觉得可以在固定的框内展开，用滚动条滚动就行了，不要滚动外面的滚动条，这样太长了」。
 *   - 展开后内容在固定高度的框里（样式 .req-body-text.open 的 max-height），用框自己的滚动条看；滚到头不带着外面的面板一起滚；
 *   - 收起时仍然没有滚动条。点在滚动条上不算点击内容（不收起）。
 */
const FORMAT_RESP_KEY = 'ob_recover_format_response';
const formatRespBox = document.getElementById('opt-format-response') as HTMLInputElement | null;
if (formatRespBox) formatRespBox.checked = localStorage.getItem(FORMAT_RESP_KEY) !== '0';
function formatResponseOn(): boolean { return formatRespBox ? formatRespBox.checked : localStorage.getItem(FORMAT_RESP_KEY) !== '0'; }
/** 页面上的返回内容块：改了设置就地重画，不用重新读取、重新解密 */
const bodyBlocks = new Set<{ el: HTMLElement; render: () => void }>();
formatRespBox?.addEventListener('change', () => {
  localStorage.setItem(FORMAT_RESP_KEY, formatRespBox.checked ? '1' : '0');
  for (const b of [...bodyBlocks]) { if (b.el.isConnected) b.render(); else bodyBlocks.delete(b); }
});
/** 收起时最多显示的行数（解出的明文多给几行） */
const BODY_LINES = 12;
const BODY_LINES_PLAIN = 20;
/** 收起时每行最多放进页面的字符数（再长也显示不下）；展开后最多显示的字符数 */
const BODY_LINE_CHARS = 2000;
const BODY_OPEN_MAX = 200_000;
function bodyBlock(text: string, o: { plain?: boolean; encoded?: boolean } = {}): HTMLElement {
  const pre = document.createElement('pre');
  pre.className = 'req-body-text' + (o.plain ? ' plain' : '');
  let open = false;
  /** 排好的文本只算一次（返回内容可能有几 MB，展开、收起、改设置时不重新解析）；null：不是 JSON */
  let pretty: string | null | undefined;
  const render = (): void => {
    let shown = text;
    if (!o.encoded && formatResponseOn()) {
      if (pretty === undefined) {
        pretty = null;
        const s = text.trim();
        if (s.startsWith('{') || s.startsWith('[')) { try { pretty = JSON.stringify(JSON.parse(s), null, 2); } catch { /* 不是 JSON：按原样显示 */ } }
        else {
          // 2026-12-07 用户：JSONP（cb({...});）勾选了格式化也没排。回调的参数是 JSON 时排参数，开头、结尾原样留着
          const jp = jsonpParts(s);
          if (jp) pretty = jp.head.trimEnd() + JSON.stringify(jp.value, null, 2) + jp.tail.trimStart();
        }
      }
      if (pretty !== null) shown = pretty;
    }
    pre.classList.toggle('open', open);
    // 展开、收起、改设置后都从头看起
    pre.scrollTop = 0;
    if (open) {
      pre.textContent = shown.length > BODY_OPEN_MAX ? shown.slice(0, BODY_OPEN_MAX) + '\n…（其余 ' + (shown.length - BODY_OPEN_MAX) + ' 个字符没有显示）' : shown;
      pre.title = '在框里滚动查看全部；点一下内容收起';
      return;
    }
    const max = o.encoded ? 1 : o.plain ? BODY_LINES_PLAIN : BODY_LINES;
    // 只取要显示的那几行（返回内容可能有几 MB，不整段切开）
    const head: string[] = [];
    let at = 0;
    let more = false;
    while (head.length < max) {
      const nl = shown.indexOf('\n', at);
      const line = nl < 0 ? shown.slice(at, at + BODY_LINE_CHARS + 1) : shown.slice(at, Math.min(nl, at + BODY_LINE_CHARS + 1));
      head.push(line.length > BODY_LINE_CHARS ? line.slice(0, BODY_LINE_CHARS) + '…' : line);
      if (nl < 0) { at = shown.length; break; }
      at = nl + 1;
    }
    if (at < shown.length) more = true;
    pre.textContent = head.join('\n') + (more ? (o.encoded ? ' …' : '\n…') : '');
    pre.title = '显示不下的用省略号表示，点一下展开全部（共 ' + shown.length + ' 个字符）';
  };
  pre.addEventListener('click', (e) => {
    // 点在展开后的滚动条上：是在滚动，不是点内容
    if (e.target === pre && (e.offsetX >= pre.clientWidth || e.offsetY >= pre.clientHeight)) return;
    // 拖动选中文字（要复制）时的那一下不算
    const sel = window.getSelection();
    if (sel && !sel.isCollapsed && pre.contains(sel.anchorNode)) return;
    open = !open;
    render();
  });
  render();
  bodyBlocks.add({ el: pre, render });
  // 早先的请求详情已经换掉了：不留着它们的内容
  if (bodyBlocks.size > 8) for (const b of [...bodyBlocks]) if (!b.el.isConnected && b.el !== pre) bodyBlocks.delete(b);
  return pre;
}

// ── 2026-12-05 返回内容：不在页面里执行解密的那条路 ──
// 用户（swguancha 的返回内容）：「响应解密这里还得改进……我要的是所有网站都要能解出来」
// 「加密方式我不要推测的……我要确定的，不确定的就写着不确定」。
// 实测（真实 Chrome）：V8 的只读检查拒绝 CryptoJS 的全部入口，在页面里只读调用解密函数这条路对用 CryptoJS 的站点都走不通。
// 这里不执行页面的解密代码：在脚本里找解密的调用（decrypt-sites.ts），把它附近的字面量、它所在函数闭包里的值
// （manualPanel.closureEval：按定义位置找到页面里活着的函数对象，只读地读）当候选的密钥，用本地的标准实现去解（cipher-search.ts）。
// 解得出，算法、密钥、IV、填充就都是确定的；解不出再走原来的路（页面里只读调用、沙箱）。
interface LocalScript { sc: Script; restored: boolean; code: string; sites: DecryptSite[] }
interface LocalSite { u: LocalScript; site: DecryptSite }
interface LocalDecrypt {
  hit: CipherHit | null;
  /** 命中的密钥所在的那一处解密调用（闭包里读到的：就是那一处；字面量：同一个脚本里最像的一处） */
  site: LocalSite | null;
  used: LocalScript[];
  /** 找的是解密的调用（返回内容）还是加密的调用（请求里的字段） */
  kind: 'decrypt' | 'encrypt';
  /** 找到的解密（加密）调用一共几处 */
  siteCount: number;
  literals: number;
  live: number;
  keys: number;
  tried: number;
  notes: string[];
  /** 按定义位置找到函数后直接只读调用得到的返回值（页面自己的函数算的；算法不一定是标准的） */
  direct: { at: LocalSite; out: unknown } | null;
}
/** 已经分析过的（脚本 + 用的是原文还是还原后代码）：还原视图后来才生成的再看一次 */
function localKey(sc: Script, restored: boolean, code: string): string { return sc.url + ':' + code.length + (restored ? ':r' : ':o'); }
/** 按内容认一份代码（缓存分析结果用）：地址、长度，再加均匀取的 4096 个字符算的校验 */
function codeKey(sc: Script, restored: boolean, code: string): string {
  let h = 0;
  const step = Math.max(1, Math.floor(code.length / 4096));
  for (let i = 0; i < code.length; i += step) h = (Math.imul(h, 31) + code.charCodeAt(i)) | 0;
  return localKey(sc, restored, code) + ':' + h;
}

// ── 重的纯计算放到 Worker 里（core/local-analysis.ts）──
// 2026-12-05 用户：「我感觉请求这里有点卡，读取返回内容的时候是点不了另一个请求的，而且滚动也卡」。
// 实测（真实站点，840 KB 的业务脚本）：解析、找解密调用、收字面量、试密钥，点一次在面板主线程上连着算 2.9 秒，最长的一段 1.6 秒；
// 在页面里只读调用之前给每个候选走一遍语法树，一次 1.2～1.5 秒；点加密字段时解析脚本、找写入位置一段 0.2 秒。
// 这些都交给专用的 Worker，面板这边只等结果。返回内容、加密字段各用各的 Worker：点字段不用等返回内容那边算完，反过来也一样。
// 用户点了别的请求（别的字段）：这一类排着的活去掉；正在算的连 Worker 一起停掉（同步的计算中途停不下来），下一个活来了再开。
type LocalOwner = 'resp' | 'field' | 'rec' | 'scan' | 'ahead';
interface LocalPending { id: number; job: LocalJob; resolve: (v: any) => void; reject: (e: Error) => void }
/** admitted：正在算的这个活内存预算已经放行（发给了 Worker）；running 有了、admitted 还没有，就是在等放行 */
interface LocalLane { queue: LocalPending[]; running: LocalPending | null; worker: Worker | null; jobTimer: number | null; idleTimer: number | null; owner: LocalOwner; slot: BudgetSlot; admitted: boolean }
const LANE_LABEL: Record<LocalOwner, string> = { resp: '分析返回内容的 Worker', field: '分析加密字段的 Worker', rec: '分析记录到的加密调用的 Worker', scan: '记录前分析脚本的 Worker', ahead: '同时搜算法步骤的 Worker' };
const newLane = (owner: LocalOwner): LocalLane => {
  const lane: LocalLane = { queue: [], running: null, worker: null, jobTimer: null, idleTimer: null, owner, slot: null as unknown as BudgetSlot, admitted: false };
  // 内存预算（worker-budget.ts）：别的活放不下时，没有正在算的活的这个 Worker 关掉让出内存（里面留着的语法树下次重新解析）
  lane.slot = panelBudget.open(LANE_LABEL[owner], () => { if (lane.admitted) return false; stopLocalWorker(lane); return true; });
  return lane;
};
const localLanes: Record<LocalOwner, LocalLane> = { resp: newLane('resp'), field: newLane('field'), rec: newLane('rec'), scan: newLane('scan'), ahead: newLane('ahead') };
/** Worker 开不了（一个活都没做成就出错）：以后在面板的主线程上算，结果一样，只是算的时候界面会卡 */
let localWorkerBroken = false;
let localWorkerAnswered = false;
let localJobId = 0;
const LOCAL_JOB_TIMEOUT_MS = 30_000;
const LOCAL_IDLE_MS = 120_000;
const LOCAL_CANCELLED = '已取消';
function stopLocalWorker(lane: LocalLane): void {
  if (lane.jobTimer !== null) { clearTimeout(lane.jobTimer); lane.jobTimer = null; }
  if (lane.idleTimer !== null) { clearTimeout(lane.idleTimer); lane.idleTimer = null; }
  if (lane.worker) { try { lane.worker.terminate(); } catch { /* 已经结束 */ } lane.worker = null; }
  lane.admitted = false;
  panelBudget.released(lane.slot);
}
function failLocalRunning(lane: LocalLane, why: string): void {
  const p = lane.running;
  lane.running = null;
  // 还在等内存预算放行的：不等了，Worker 留着（里面的语法树还用得上）；正在算的：连 Worker 一起停掉
  if (p && !lane.admitted) panelBudget.cancel(lane.slot);
  else stopLocalWorker(lane);
  if (p) p.reject(new Error(why));
}
function pumpLocalJobs(lane: LocalLane): void {
  if (lane.running || !lane.queue.length) return;
  const p = lane.queue.shift()!;
  lane.running = p;
  if (lane.idleTimer !== null) { clearTimeout(lane.idleTimer); lane.idleTimer = null; }
  // 2026-12-07 内存预算放行了才开始（worker-budget.ts）：面板和它的 Worker 合用 4 GB，几个 Worker 的大活叠在一起占满了面板就不回应。
  // 按这个活要解析的源码大小估计；不带源码的（重算摘要、试密钥）按下限算
  void panelBudget.begin(lane.slot, estimateBytes(sourceChars(p.job), LOCAL_BYTES_PER_CHAR)).then(() => {
    // 等的时候用户点了别的（这个活已经取消）：把放行还回去
    if (lane.running !== p) { panelBudget.end(lane.slot); return; }
    lane.admitted = true;
    startLocalJob(lane, p);
  });
}
/** 开始算一个已经放行的活 */
function startLocalJob(lane: LocalLane, p: LocalPending): void {
  if (!localWorkerBroken && !lane.worker) {
    try {
      const w = new Worker(new URL('../workers/decoder-analysis.worker.ts', import.meta.url), { type: 'module', name: 'ob-local-' + lane.owner });
      w.onmessage = (ev: MessageEvent) => {
        const d = ev.data;
        const cur = lane.running;
        if (lane.worker !== w || !cur || d?.id !== cur.id) return;
        localWorkerAnswered = true;
        lane.running = null;
        lane.admitted = false;
        // 拿到结果的那段代码多半马上接着发下一个活：等它排上了再把放行还回去（endSoon），别的活要地方时不会把这个 Worker 白白关掉
        panelBudget.endSoon(lane.slot);
        if (lane.jobTimer !== null) { clearTimeout(lane.jobTimer); lane.jobTimer = null; }
        if (d.ok) cur.resolve(d.result);
        else cur.reject(new Error(String(d.error ?? 'Worker 没有返回结果')));
        // 闲了两分钟就关掉（里面留着几个脚本的语法树，占内存）
        if (!lane.queue.length) lane.idleTimer = window.setTimeout(() => { if (!lane.running && !lane.queue.length) stopLocalWorker(lane); }, LOCAL_IDLE_MS);
        pumpLocalJobs(lane);
      };
      w.onerror = (e: ErrorEvent) => {
        if (lane.worker !== w) return;
        const cur = lane.running;
        lane.running = null;
        stopLocalWorker(lane);
        if (!localWorkerAnswered) {
          localWorkerBroken = true;
          rtLog('warn', '本地分析的 Worker 开不了（' + String(e?.message ?? '未知错误') + '），改在面板的主线程上算');
          if (cur) lane.queue.unshift(cur);
        } else if (cur) cur.reject(new Error('Worker 出错：' + String(e?.message ?? '未知错误')));
        pumpLocalJobs(lane);
      };
      lane.worker = w;
    } catch { localWorkerBroken = true; }
  }
  if (localWorkerBroken || !lane.worker) {
    // 在主线程上算：先让出一次，进度的文字画得出来
    setTimeout(() => {
      if (lane.running !== p) return;
      lane.running = null;
      try { p.resolve(runLocalJob(p.job)); } catch (err: any) { p.reject(err instanceof Error ? err : new Error(String(err))); }
      lane.admitted = false;
      panelBudget.end(lane.slot);
      pumpLocalJobs(lane);
    }, 0);
    return;
  }
  lane.jobTimer = window.setTimeout(() => { failLocalRunning(lane, '超过 ' + LOCAL_JOB_TIMEOUT_MS / 1000 + ' 秒没算完'); pumpLocalJobs(lane); }, LOCAL_JOB_TIMEOUT_MS);
  try { lane.worker.postMessage({ id: p.id, op: 'local-analysis', params: p.job }); } catch (err: any) { failLocalRunning(lane, '向 Worker 发送失败：' + String(err?.message ?? err)); pumpLocalJobs(lane); }
}
function localJob<T>(job: LocalJob, owner: LocalOwner): Promise<T> {
  const lane = localLanes[owner];
  return new Promise<T>((resolve, reject) => { lane.queue.push({ id: ++localJobId, job, resolve, reject }); pumpLocalJobs(lane); });
}
/** 做不成（出错、超时、被取消）时返回 null；不是被取消的把原因记在日志里 */
async function localTry<T>(job: LocalJob, owner: LocalOwner, what: string): Promise<T | null> {
  try { return await localJob<T>(job, owner); } catch (err: any) {
    const m = String(err?.message ?? err);
    if (m !== LOCAL_CANCELLED) rtLog('warn', what + '：' + m);
    return null;
  }
}
/** 这一类的活不要了（用户点了别的请求、别的字段）：排着的去掉；正在算的连 Worker 一起停掉（同步的计算中途停不下来），下一个活来了再开 */
function dropLocalJobs(owner: LocalOwner): void {
  const lane = localLanes[owner];
  for (const p of lane.queue.splice(0)) p.reject(new Error(LOCAL_CANCELLED));
  if (lane.running) failLocalRunning(lane, LOCAL_CANCELLED);
}
/** 每个脚本里找到的加密 / 解密调用和它们附近的字面量：同一个页面上连着点几个请求、几个字段，用的是同一批脚本，不重新找 */
const sitesBy = new Map<string, SitesResult>();
/** 正在找的（同一份代码不找两遍） */
const sitesRunning = new Map<string, Promise<SitesResult | null>>();
interface SiteJob { sc: Script; restored: boolean; code: string; key: string; ck: string }
/** 这些脚本里原文像是有加密 / 解密调用的（有还原视图的用还原后的代码），按原来的先后 */
function siteJobs(list: Script[], kind: 'decrypt' | 'encrypt'): SiteJob[] {
  return list.flatMap((sc) => {
    const restored = typeof sc.recovered === 'string' && !!restoredPosOf.get(sc), code = restored ? (sc.recovered as string) : sc.source;
    if (code.length > 3_000_000 || !(kind === 'encrypt' ? /encrypt|encipher/i : /decrypt|decipher/i).test(code)) return [];
    return [{ sc, restored, code, key: localKey(sc, restored, code), ck: codeKey(sc, restored, code) + ':' + kind }];
  });
}
/** 一份代码里的加密 / 解密调用：找过的直接给，正在找的等它，没找过的在 owner 的 Worker 里找 */
function sitesOf(j: SiteJob, kind: 'decrypt' | 'encrypt', owner: LocalOwner): Promise<SitesResult | null> {
  const hit = sitesBy.get(j.ck);
  if (hit) return Promise.resolve(hit);
  const on = sitesRunning.get(j.ck);
  if (on) return on;
  const run = localTry<SitesResult>({ job: 'sites', code: j.code, kind }, owner, '本地' + (kind === 'encrypt' ? '加密' : '解密') + '核对：分析 ' + shortUrl(j.sc.url) + ' 出错').then((got) => {
    sitesRunning.delete(j.ck);
    if (got) { if (sitesBy.size >= 24) sitesBy.delete(sitesBy.keys().next().value as string); sitesBy.set(j.ck, got); }
    return got;
  });
  sitesRunning.set(j.ck, run);
  return run;
}
/**
 * 按先后一个个找，没人找过、没人正在找的才找（2026-12-17 用户：「找找让用户等待的地方哪里可以变快」）：要看的脚本有好几个时，
 * 自己的 Worker 和记录前分析脚本的 Worker 各拿各的，用的地方（localDecrypt）照旧按先后取结果。ahead：放得下才做，不挤掉别的 Worker
 */
const SITES_AHEAD_MAX = 10;
async function pumpSites(jobs: SiteJob[], kind: 'decrypt' | 'encrypt', owner: LocalOwner, on: () => boolean, ahead: boolean): Promise<void> {
  for (const j of jobs.slice(0, SITES_AHEAD_MAX)) {
    if (!on()) return;
    if (sitesBy.has(j.ck) || sitesRunning.has(j.ck)) continue;
    if (ahead && estimateBytes(j.code.length, LOCAL_BYTES_PER_CHAR) > PANEL_WORKER_LIMIT - panelBudget.total() + localLanes[owner].slot.held) return;
    await sitesOf(j, kind, owner);
  }
}
async function localDecrypt(value: string, list: Script[], skip: Set<string>, alive: () => boolean, progress: (text: string) => void, kind: 'decrypt' | 'encrypt' = 'decrypt', deadline = Infinity): Promise<LocalDecrypt | null> {
  const word = kind === 'encrypt' ? '加密' : '解密';
  const owner: LocalOwner = kind === 'encrypt' ? 'field' : 'resp';
  const res: LocalDecrypt = { hit: null, site: null, used: [], kind, siteCount: 0, literals: 0, live: 0, keys: 0, tried: 0, notes: [], direct: null };
  const literals: SecretSource[] = [];
  // deadline：请求里的字段点一下就要有结果，整个过程有时间上限；返回内容不限（每一步自己有上限）
  const left = (ms: number): number => Math.max(200, Math.min(ms, deadline - Date.now()));
  const jobs = siteJobs(list, kind).filter((j) => !skip.has(j.key));
  let looking = true;
  const on = (): boolean => looking && alive() && Date.now() <= deadline;
  void pumpSites(jobs, kind, owner, on, false);
  if (jobs.length > 1) void pumpSites(jobs, kind, 'scan', on, true);
  for (const j of jobs) {
    if (res.used.length >= 8 || Date.now() > deadline) break;
    const { sc, restored, code } = j;
    if (skip.has(j.key)) continue;
    skip.add(j.key);
    if (!sitesBy.has(j.ck)) progress('正在 ' + shortUrl(sc.url) + ' 里找' + word + '的调用…');
    const got = await sitesOf(j, kind, owner);
    if (!alive()) { looking = false; return null; }
    if (!got?.sites.length) continue;
    const idx = res.used.length;
    res.used.push({ sc, restored, code, sites: got.sites });
    res.siteCount += got.sites.length;
    for (const l of got.literals) literals.push({ ...l, script: String(idx) });
  }
  looking = false;
  if (!res.used.length) return res;
  res.literals = literals.length;
  const count = (s: CipherResult): void => { res.tried += s.stats.tried; res.keys = Math.max(res.keys, s.stats.keys + s.stats.passphrases); };
  progress('正在用脚本里的 ' + literals.length + ' 个字面量当密钥，在本地按标准算法试…');
  const first = await localTry<CipherResult>({ job: 'cipher', value, sources: literals, maxMs: left(3000) }, owner, '本地' + word + '核对：试密钥出错');
  if (!alive()) return null;
  if (first) count(first);
  let hit = first ? first.hit : null;
  // 字面量解不出（密钥是算出来的、拼出来的）：读解密调用所在函数闭包里的值
  const live: SecretSource[] = [];
  if ((!hit || hit.ivUnknown) && manualPanel) {
    let asked = 0;
    for (let ui = 0; ui < res.used.length && asked < 3 && Date.now() <= deadline; ui++) {
      const u = res.used[ui];
      const fns: ClosureFn[] = [];
      const kept: { s: DecryptSite; si: number; fallback: string[] }[] = [];
      const picked = u.sites.map((s, si) => ({ s, si })).filter((x) => x.s.fn && x.s.score >= 3).slice(0, 8);
      if (!picked.length) continue;
      // 每一处：它所在的函数，后面跟着包着它的外层函数
      const flat: FnAt[] = picked.flatMap((x) => [x.s.fn!, ...x.s.fn!.outer]);
      let raw: (FnAt | null)[] = flat;
      if (u.restored) {
        // 在还原后的代码里找到的：对回原文，取范围最接近的那个函数（页面里的函数对象是按原文的源码找的）
        const back = flat.map((fn) => mapRange(restoredPosOf.get(u.sc)!, 'gen-to-input', fn.start, fn.end, u.sc.source));
        const asks = back.filter((o): o is NonNullable<typeof o> => !!o).map((o) => ({ start: o.start, end: o.end }));
        const got = asks.length ? await localTry<(FnAt | null)[]>({ job: 'fn-ranges', code: u.sc.source, ranges: asks }, owner, '本地' + word + '核对：分析 ' + shortUrl(u.sc.url) + ' 出错') : [];
        if (!alive()) return null;
        if (!got) continue;
        let k = 0;
        raw = back.map((o) => (o ? got[k++] ?? null : null));
      }
      let at = 0;
      for (const x of picked) {
        const mine = raw.slice(at, at + 1 + x.s.fn!.outer.length);
        at += mine.length;
        if (kept.length >= 4) continue;
        const fn = mine[0];
        const i = kept.length;
        const deep = x.s.score >= 6 ? { deep: true } : {};
        if (fn) fns.push({ key: 'f' + i, start: fn.start, end: fn.end, arity: fn.arity, names: fn.names, ...deep });
        // 包着它的外层函数：解密调用写在调用时才创建的匿名函数里时，页面里常驻的是外层的函数，闭包变量从它那里读
        const fallback: string[] = [];
        mine.slice(1).forEach((of, j) => {
          if (!of) return;
          fns.push({ key: 'f' + i + 'o' + j, start: of.start, end: of.end, arity: of.arity, names: of.names, ...deep });
          fallback.push('f' + i + 'o' + j);
        });
        if (!fn && !fallback.length) continue;
        kept.push({ s: x.s, si: x.si, fallback });
      }
      if (!fns.length) continue;
      const probes = kept.flatMap((k, i) => closureProbes(k.s, PAGE_SECRETS_FN).map((p) => ({ ...p, target: 'f' + i, fallback: k.fallback, id: 'f' + i + ':' + p.id, tag: ui + '#' + k.si })));
      // 二进制的密文按 ArrayBuffer 传（页面里先按长度建好再逐个写进去：V8 的只读检查不让用数组直接构造）
      const binArg = isBinaryString(value) ? Array.from(latin1Bytes(value)) : null;
      const calls = kept.flatMap((k, i) => (kind === 'decrypt' && k.s.fn!.params === 1 && value.length <= 512 * 1024
        ? [{ id: 'f' + i + ':direct', target: 'f' + i, expression: binArg ? '__f(' + bytesArgCode('ArrayBuffer', '__v') + ')' : '__f(__v)', names: [] as string[], value: binArg ?? value }] : []));
      progress('正在读 ' + shortUrl(u.sc.url) + ' 里' + word + '函数闭包里的值（只读）…');
      const r = await manualPanel.closureEval({ url: u.sc.url, source: u.sc.source, scriptId: liveScriptId(u.sc) }, fns, [...probes.map((p) => ({ id: p.id, target: p.target, fallback: p.fallback, expression: p.expression, names: p.names })), ...calls]);
      if (!alive()) return null;
      if (!r) continue;
      asked++;
      if (!r.success) { res.notes.push(shortUrl(u.sc.url) + '：' + (r.error ?? '读不到闭包')); continue; }
      kept.forEach((k, i) => { if ((r.targets['f' + i]?.found ?? 0) === 0 && !k.fallback.some((key) => (r.targets[key]?.found ?? 0) > 0)) res.notes.push(shortUrl(u.sc.url) + ' 的 ' + k.s.fn!.label + '：页面里没找到这个函数对象（还没执行到，或页面换过它的源码文字）'); });
      let got = 0;
      for (const x of r.results) {
        const p = probes.find((y) => y.id === x.id);
        if (p) { if (x.ok) for (const s of sourcesFromPage(x.value, p.what)) { live.push({ ...s, script: p.tag }); got++; } continue; }
        const i = Number(/^f(\d+):direct$/.exec(x.id)?.[1] ?? -1);
        if (x.ok && kept[i] && !res.direct && x.value != null) res.direct = { at: { u, site: kept[i].s }, out: x.value };
      }
      if (!got) continue;
      progress('正在用' + word + '函数闭包里读到的 ' + live.length + ' 个值当密钥，在本地按标准算法试…');
      const again = await localTry<CipherResult>({ job: 'cipher', value, sources: [...live, ...literals], maxMs: left(3000) }, owner, '本地' + word + '核对：试密钥出错');
      if (!alive()) return null;
      if (!again) continue;
      count(again);
      if (again.hit && (!again.hit.ivUnknown || !hit)) hit = again.hit;
      if (hit && !hit.ivUnknown) break;
    }
  }
  res.live = live.length;
  res.hit = hit;
  if (hit) {
    const [ui, si] = String(hit.key.source.script ?? '').split('#');
    const u = res.used[Number(ui)];
    // 密钥是写在脚本里的：排在最前面的那处解密调用。写着 RSA、SM2 的用不到它（解开密文的是对称算法）
    const at = !u ? undefined : si !== undefined ? u.sites[Number(si)] : kind === 'decrypt' ? u.sites.find((x) => x.cipher || !ASYM_CALL.test(x.callee)) : u.sites[0];
    if (at) res.site = { u, site: at };
  }
  return res;
}
/** 代码里一个位置的说明与定位：脚本名、第几行；点了在代码栏里定位（restored：位置是还原后代码里的） */
function codeSpot(sc: Script, code: string, offset: number, restored: boolean): { text: string; jump: () => void } {
  const line = code.slice(0, offset).split('\n').length;
  return {
    text: (sc.url && !isInlineScript(sc) ? shortUrl(sc.url) : scriptLabel(sc)) + (restored ? ' 还原后第 ' + line : ' 第 ' + pageLine(sc, line)) + ' 行',
    jump: () => {
      const pm = restoredPosOf.get(sc);
      const o = restored && pm ? mapRange(pm, 'gen-to-input', offset, offset + 1, sc.source)?.start ?? -1 : offset;
      if (o < 0) { setStatus('这一处对不回原文'); return; }
      const starts = lineStartOffsets(sc.source);
      let ln = 0;
      while (ln + 1 < starts.length && starts[ln + 1] <= o) ln++;
      const scriptId = liveScriptId(sc) ?? '';
      const ds = discoveredScripts.get(scriptId);
      const col = o - starts[ln] + (ln === 0 ? (ds?.startColumn ?? sc.startColumn ?? 0) : 0);
      void jumpToFunction({ scriptId, lineNumber: ln + (ds?.startLine ?? sc.startLine ?? 0), columnNumber: col }, true).then((why) => { if (why) setStatus('定位：' + why); });
    },
  };
}
/** 一行可以点的说明 */
function provLink(cls: string, text: string, tip: string, onClick: () => void): HTMLDivElement {
  return provClick(provLine(cls, text), tip, onClick);
}
/** 要用户动手的一行（开始记录加密调用）：一直是蓝色 */
function actionLink(text: string, tip: string, onClick: () => void): HTMLDivElement {
  const l = provLink('info', text, tip, onClick);
  l.dataset.role = 'action';
  return l;
}
/**
 * 解开密文后的细节（describeHit）。2026-12-05 用户嫌乱：密文的长度、填充在开头和结论里已经写了，不再重复（Salted__ 那种要说明的除外）；依据用灰色小字、放在最后
 */
function hitDetails(h: CipherHit): HTMLElement[] {
  const rows: string[] = [];
  let ev: HTMLElement | null = null;
  for (const d of describeHit(h)) {
    if (d.startsWith('密文：') && !h.derived) continue;
    if (d.startsWith('填充：') && h.padding && h.padding !== 'None') continue;
    if (d.startsWith('依据：')) ev = provEvidence(d); else rows.push(d);
  }
  const out: HTMLElement[] = rows.length ? [paramBox(rows)] : [];
  if (ev) out.push(ev);
  return out;
}
/** 参数框里的一行，值原样写（不加引号、不转义）：k 名字，v 值本身，m 下面的小字（长度、变量名、来历） */
/** pre：值里的换行照原样显示、照原样复制（PEM） */
interface ParamRow { k: string; v: string; m: string; pre?: boolean }
/**
 * 2026-12-05 用户（截图：密钥、IV 两行）：「如果是有密钥、IV这种能不能像上面这样有个框把他们一起写进去」。
 * 参数（密钥、IV、口令、盐……）放进一个框，一个参数一行：左边是名字，右边上面是值本身（等宽字体），下面一行小字是长度、十六进制、来历。
 * 每一行的文字和原来那一行一样（「密钥：32 字节，"…"（十六进制 …）——记录到的变量 c」），只是分了几段、换了排法。
 * 2026-12-07 用户（截图：AES 的密钥框、SM2 签名的几行）：「其它的加密能不能也像AES这样，清楚一点，把加密相关参数的放一个框里包括要加密的消息什么的」。
 * 也收 ParamRow（消息、私钥、公钥、用户 ID 这类值原样写的）；值超过 600 个字符的先显示前面一段，点一下展开
 */
function paramBox(lines: (string | ParamRow)[]): HTMLDivElement {
  const box = document.createElement('div');
  box.className = 'req-params';
  box.dataset.role = 'params';
  const span = (cls: string, text: string): HTMLSpanElement => { const x = document.createElement('span'); x.className = cls; x.textContent = text; return x; };
  for (const line of lines) {
    const row = provLine('info', '');
    row.dataset.role = 'param';
    if (typeof line !== 'string') {
      row.append(span('pk', line.k + '：'));
      const val = span('pv', '');
      const full = line.v.length > 20_000 ? line.v.slice(0, 20_000) + '…（共 ' + line.v.length + ' 个字符）' : line.v;
      // 换行要照原样的（PEM）整段显示：8192 位的公钥写成 PEM 也不到 1500 个字符
      const cap = line.pre ? 4000 : 600;
      const pt = span('pt' + (line.pre ? ' ml' : ''), full.length > cap ? full.slice(0, cap) + '…' : full);
      if (full.length > cap) {
        let open = false;
        pt.title = '共 ' + line.v.length + ' 个字符：点一下展开 / 收起';
        pt.style.cursor = 'pointer';
        pt.addEventListener('click', () => { open = !open; pt.textContent = open ? full : full.slice(0, cap) + '…'; });
      }
      val.append(pt, span('pm', line.m));
      row.append(val);
      box.append(row);
      continue;
    }
    const cut = line.indexOf('：');
    const label = cut > 0 && cut <= 12 ? line.slice(0, cut + 1) : '';
    const rest = line.slice(label.length);
    if (label) row.append(span('pk', label));
    const val = span('pv', '');
    // 「32 字节，"文字"（十六进制 …）——来历」/「16 字节，十六进制 …——来历」：值本身单独一行，别的是下面的小字
    // px：只为连成一句话用的标点（逗号、括号），分开排之后不显示
    const m = /^(\d+ 字节)，("(?:[^"\\]|\\.)*")（(十六进制 [0-9a-f]+)）([\s\S]*)$/.exec(rest);
    const hex = m ? null : /^(\d+ 字节)，(十六进制) ([0-9a-f]+)([\s\S]*)$/.exec(rest);
    const quoted = /^("(?:[^"\\]|\\.)*")(——[\s\S]*)$/.exec(rest);
    if (m) val.append(span('pm', m[1]), span('px', '，'), span('pt', m[2]), span('px', '（'), span('pm', m[3]), span('px', '）'), span('pm', m[4]));
    else if (hex) val.append(span('pm', hex[1]), span('px', '，'), span('pm', hex[2]), span('px', ' '), span('pt', hex[3]), span('pm', hex[4]));
    else if (quoted) val.append(span('pt', quoted[1]), span('pm', quoted[2]));
    else val.append(span('pn', rest));
    row.append(val);
    box.append(row);
  }
  return box;
}
/** 本地解出来之后：结论、密钥和 IV、它们写在哪、页面里解它的地方、依据。path：返回内容里解开的是哪一部分（加密字段里不写） */
function localHitLines(local: LocalDecrypt, path: string, withSite = true): HTMLElement[] {
  const h = local.hit!;
  const out: HTMLElement[] = [];
  out.push(provHead('ok', '加密方式' + (path && path !== '(正文)' ? '（' + path + '）' : ''), cipherName(h) + (h.padding && h.padding !== 'None' ? '，填充 ' + (h.padding === 'Zero' ? '补 0' : h.padding) : '')
    + (h.ivUnknown ? '（IV 没找到，明文少开头的一个分组）' : '')));
  const det = hitDetails(h);
  const ev = det.filter((x) => x.dataset.role === 'ev');
  out.push(...det.filter((x) => x.dataset.role !== 'ev'));
  // 密钥、IV 是字面量时：写在哪一行，点了定位
  for (const [what, m] of [['密钥', h.key], ['IV', h.iv]] as const) {
    const s = m?.source;
    const [ui, si] = String(s?.script ?? '').split('#');
    const u = local.used[Number(ui)];
    if (!s || !u || si !== undefined || s.at === undefined) continue;
    const spot = codeSpot(u.sc, u.code, s.at, u.restored);
    const line = out.flatMap((x) => (x.dataset.role === 'params' ? Array.from(x.children) as HTMLElement[] : [x])).find((x) => x.dataset.role !== 'head' && x.textContent?.startsWith(what + '：'));
    if (line) {
      const more = document.createElement('span');
      more.className = 'pm';
      more.textContent = '写在 ' + spot.text + '（点这里定位）';
      const comma = document.createElement('span');
      comma.className = 'px';
      comma.textContent = '，';
      (line.querySelector('.pv') ?? line).append(comma, more);
      provClick(line, '在代码里定位这个字面量', spot.jump);
    }
    else out.push(provLink('info', what + ' 写在 ' + spot.text + '（点这里定位）', '在代码里定位这个字面量', spot.jump));
  }
  if (local.site && withSite) {
    const { u, site } = local.site;
    const spot = codeSpot(u.sc, u.code, site.start, u.restored);
    out.push(provLink('info', '页面里的' + (local.kind === 'encrypt' ? '加密' : '解密') + '调用：' + spot.text + (site.fn ? ' · ' + site.fn.label : ' · 顶层') + '：' + site.callee + '(' + site.args.map((a) => (a.text.length > 40 ? a.text.slice(0, 40) + '…' : a.text)).join(', ') + ')（点这里定位）',
      '在代码里定位这一处调用', spot.jump));
  }
  out.push(...ev);
  return out;
}

/** 一段密文在记录里的样子：原文；解码后的字节（参数是 ArrayBuffer、Uint8Array 的记成十六进制，最多 64 KB，这里多留一点）；太长没记原文的那种（long-text.ts） */
interface CipherLook { value: string; n: number; hex: string; long: LongText }
const READ_CAP = 65_536;
function cipherLook(value: string): CipherLook {
  const bytes = isBinaryString(value) ? latin1Bytes(value) : valueShape(value).bytes, n = bytes && bytes.length >= 16 ? bytes.length : 0;
  return { value, n, hex: n ? hexText(Uint8Array.from(bytes!.slice(0, READ_CAP + 64))) : '', long: longText(value) };
}
const looksSame = (a: CallValue, k: CipherLook): boolean => a.s === k.value || (k.n > 0 && a.h !== undefined && a.h === k.hex.slice(0, 2 * Math.min(k.n, READ_CAP)));
/** 这次调用的哪个变量拿着它：最里面那一帧的 */
function heldIn(c: CallRecordRow, k: CipherLook): CallValue | null {
  let best: CallValue | null = null;
  for (const a of c.args) if ((!best || a.frame < best.frame) && looksSame(a, k)) best = a;
  for (const a of c.longs ?? []) if ((!best || a.frame < best.frame) && sameLong(a, k.long)) best = { name: a.name, frame: a.frame, s: k.value, ...(a.at !== undefined ? { at: a.at } : {}), ...(a.local ? { local: a.local } : {}) };
  return best;
}
/** 页面把这段密文交给了浏览器自带的 crypto.subtle.decrypt：收到的字节是密文解码后的一段（前面可以有 IV、计数器，后面可以有校验值，各不超过 64 个字节） */
function subtleHeld(c: CallRecordRow, k: CipherLook): CallValue | null {
  return c.args.find((a) => {
    if (a.arg !== 2 || a.h === undefined || a.h.length < 32 || !k.n) return false;
    const at = k.hex.indexOf(a.h), n = a.h.length / 2;
    return at >= 0 && at % 2 === 0 && at <= 128 && (n === READ_CAP || at / 2 + n >= k.n - 64);
  }) ?? null;
}
/**
 * 解这段密文的那一次调用。how：
 *   own 密文是它自己的参数（解密函数，或返回了明文的）；subtle 浏览器自带的 crypto.subtle.decrypt 收到了它；plain 它返回的就是明文；
 *   key 解密函数，收到了解出来用的那把密钥；part 密文是它的参数，但只知道它拿着（Base64 解码之类）；outer 解密函数，密文只在调用它的那几层的变量里看到。
 * layers：外面几层也拿着这段密文的解密函数（由里到外）
 */
interface DecryptCall { c: CallRecordRow; arg: CallValue; via?: CallRecordRow; layers: CallRecordRow[]; how: 'own' | 'subtle' | 'plain' | 'key' | 'part' | 'outer' }
/** 已经知道的：返回内容里别的加密的部分；解开了的话，那把密钥、明文；open：还没返回的那几次 */
interface DecryptClues { others?: string[]; isKey?: (v: { s?: string; h?: string } | undefined) => boolean; plain?: string | null; open?: CallRecordRow[] }
/**
 * 记录到的调用里，解这段密文的那一次（记录加密调用时，解密函数的调用也记了）：它的调用栈就是这次返回内容的解密位置。
 * 发这次请求之后最早的那一次；它里面还有拿着这段密文的解密函数的，取最里面的一层（调用栈最全）。
 * 2026-12-16：解密入口那一次的参数没有记全（partial，密文那个没记下）时，拿着密文的只剩它里面做 Base64 解码的函数：取外面的解密入口，via 是里面拿着密文的那一次。
 * 2026-12-17 用户（剑鱼标讯 searchList：t = J.rsaDecrypt(o, q.privateKey) 先解出密钥，再 await J.AESDecrypt(c, t)，两处写在同一个函数里）：
 * 「解密位置标成了 RSA 解密钥的调用处」。解密钥的那次，调用它的那一层里也有变量 c，原来只要哪一层有就算。现在密文是它自己参数的优先；只在外面几层看到的，
 * 它解的是别的部分、返回的就是密钥的不算。
 * 页面把密文转交给隐藏的 iframe 去解的（剑鱼）：转交的那个函数（decryptInFrame(secretKey, data)）和 iframe 里真正解的那个，密文都是自己的参数。取看得出真的在解的：
 * 返回了明文的、拿着那把密钥的、密钥就是在它里面算出来的、浏览器自带的 decrypt 是在它里面收到密文的；都看不出来才取最早的
 */
function recordedDecryptCall(value: string, r: NetworkRequestInfo, o: DecryptClues = {}): DecryptCall | null {
  if (value.length < 16) return null;
  const k = cipherLook(value), others = (o.others ?? []).map(cipherLook), rows = o.open?.length ? [...cryptoCalls, ...o.open] : cryptoCalls;
  const isKey = (v: CallRecordRow['ret']): boolean => !!v && !v.big && !!o.isKey?.(v);
  const plainHex = typeof o.plain === 'string' ? hexText(new TextEncoder().encode(o.plain)) : null;
  const gave = (c: CallRecordRow): boolean => !!c.ret && !isKey(c.ret) && (typeof o.plain === 'string' ? c.ret.s === o.plain || (c.ret.h !== undefined && c.ret.h === plainHex) : c.ret.s !== undefined && readablePlain(c.ret.s, value).readable);
  /** 第 0 帧到第 frame 帧里有返回内容里别的加密的部分 */
  const other = (c: CallRecordRow, frame: number): boolean => others.some((x) => { const a = heldIn(c, x); return !!a && a.frame <= frame; });
  const soon = (c: CallRecordRow): boolean => c.time >= r.time - 50 && c.time <= r.time + 120_000;
  type Hit = { c: CallRecordRow; arg: CallValue };
  const subtle = nativeCalls.flatMap((c): Hit[] => { const arg = c.what === 'subtle-decrypt' ? subtleHeld(c, k) : null; return arg ? [{ c, arg }] : []; });
  const keyMade = o.isKey ? rows.filter((c) => soon(c) && isKey(c.ret)) : [];
  const inScript = (c: CallRecordRow, of: CallRecordRow): boolean => c.frames.some((fr) => fr.scriptId === of.frames[0]?.scriptId);
  const weight = (c: CallRecordRow): number => (gave(c) ? 4 : 0) + (c.args.some((a) => a.frame === 0 && isKey(a)) || keyMade.some((x) => nestedIn(x, c)) ? 2 : 0)
    + (subtle.some((x) => nestedIn(x.c, c)) ? 2 : subtle.some((x) => inScript(x.c, c)) ? 1 : 0);
  /** 它和里外几层一起看 */
  const weightOf = (x: Hit, list: Hit[]): number => Math.max(...list.filter((y) => y.c === x.c || nestedIn(y.c, x.c) || nestedIn(x.c, y.c)).map((y) => weight(y.c)));
  const pick = (list: Hit[], how: DecryptCall['how']): DecryptCall | null => {
    const at = new Map(how === 'own' ? list.map((x) => [x, weightOf(x, list)] as const) : []);
    const later = list.filter((x) => x.c.time >= r.time - 50).sort((a, b) => (at.get(b) ?? 0) - (at.get(a) ?? 0) || a.c.time - b.c.time || (a.c.in ?? 0) - (b.c.in ?? 0));
    const first = later[0] ?? list.slice().sort((a, b) => b.c.time - a.c.time)[0];
    if (!first) return null;
    const deep = (a: Hit, b: Hit): number => Number(b.c.what === 'decipher') - Number(a.c.what === 'decipher') || (b.c.in ?? 0) - (a.c.in ?? 0);
    const best = list.filter((x) => x === first || nestedIn(x.c, first.c)).sort(deep)[0];
    return { ...best, how, layers: list.map((x) => x.c).filter((c) => c !== best.c && nestedIn(best.c, c)).sort((a, b) => (b.in ?? 0) - (a.in ?? 0)) };
  };
  const held = rows.flatMap((c): Hit[] => { const arg = heldIn(c, k); return arg ? [{ c, arg }] : []; });
  // 摘要、签名函数收到密文是拿它验签，不是解密
  const own = held.filter((x) => x.arg.frame === 0 && !/^(?:digest|hmac|sign)$/.test(x.c.what ?? '') && !isKey(x.c.ret));
  const sure = own.filter((x) => x.c.what === 'decipher' || gave(x.c)), mine = pick(sure, 'own'), native = pick(subtle, 'subtle');
  // 密文是在别处交给浏览器自带的 decrypt 的，这个函数又看不出在解：它只是转交
  if (mine && (!native || native.c.time < r.time - 50 || weightOf(mine, sure) > 0)) return mine;
  if (native ?? mine) return native ?? mine;
  const deciphers = rows.filter((c) => c.what === 'decipher' && soon(c) && !isKey(c.ret) && !other(c, 0));
  if (typeof o.plain === 'string') {
    const gives = pick(deciphers.filter(gave).map((c) => ({ c, arg: { name: '返回值', frame: 0, ...c.ret } })), 'plain');
    if (gives) return gives;
  }
  const keyed = o.isKey ? pick(deciphers.flatMap((c): Hit[] => { const arg = c.args.find((a) => a.frame === 0 && o.isKey!(a)); return arg ? [{ c, arg }] : []; }), 'key') : null;
  if (keyed) return keyed;
  const part = pick(own, 'part');
  if (part) {
    const entry = cryptoCalls.filter((x) => x.partial && x.what === 'decipher' && nestedIn(part.c, x)).sort((a, b) => (b.in ?? 0) - (a.in ?? 0))[0];
    return entry ? { c: entry, arg: part.arg, via: part.c, layers: [], how: 'part' } : part;
  }
  return pick(held.filter((x) => x.arg.frame > 0 && x.c.what === 'decipher' && !isKey(x.c.ret) && !other(x.c, x.arg.frame)), 'outer');
}
/** 问后台：进去了还没返回的调用里，哪几次拿着这段密文（async 函数停在 await 的、返回时分不清是哪一次的，要到停止记录才交过来） */
function openCallsWith(value: string): Promise<CallRecordRow[]> {
  const port = rtPort;
  if (!port) return Promise.resolve([]);
  const k = cipherLook(value), id = ++recAddSeq;
  return new Promise((resolve) => {
    const done = (data: any): void => { recAdds.delete(id); resolve(Array.isArray(data) ? data : []); };
    recAdds.set(id, done);
    window.setTimeout(() => { if (recAdds.has(id)) done(null); }, 3000);
    try { port.postMessage({ type: 'call-record-open', tabId: inspectedTabId, id, find: { ...k.long, ...(k.n ? { hex: k.hex.slice(0, 2 * Math.min(k.n, 256)) } : {}) } }); } catch { done(null); }
  });
}
/** 已经返回的里面没有密文是它自己参数的，再问还没返回的。null：没有，或者用户已经点了别的 */
async function findDecryptCall(value: string, r: NetworkRequestInfo, o: DecryptClues, alive: () => boolean): Promise<DecryptCall | null> {
  const d = recordedDecryptCall(value, r, o);
  if (d?.how === 'own' || value.length < 16 || !callRec.active) return d;
  const open = await openCallsWith(value);
  if (!alive()) return null;
  // 等的时候可能又记到了几条：重新找
  return recordedDecryptCall(value, r, { ...o, open });
}
/** 加密库自己的文件（crypto-js.min.js、jsencrypt.min.js、aes.js），只看文件名；打包在一起的，看那个模块里有没有库里才有的写法 */
const CRYPTO_FILE = /(?:crypt|cipher|jsbn|asn1|forge|sjcl|(?:^|[^a-z])(?:aes|des|rsa|md5|sha\d*|sm[234])(?:[^a-z]|$))[^/]*\.js$/i;
const CRYPTO_LIB_CODE = /_createHelper|_doCryptBlock|_doProcessBlock|SerializableCipher|bnpModPow|doPrivate|setPrivateKey/;
/**
 * 这次解密（由里到外是 layers 那几层），业务代码在调用栈的第几帧。解密函数在库自己的文件里的：第一个不在库里的帧；和业务代码在同一个脚本里的：库的模块外面的第一帧，
 * 没有模块、就是页面自己写的解密函数的：调用它的那一帧——再往外第一个别的脚本常常是框架（axios、jQuery 的回调），不是解密位置。
 * outer：取外面几层之外的（密钥：rsaDecrypt 里面调用 JSEncrypt 的 decrypt，取调用 rsaDecrypt 的那一处）。null：用户已经点了别的
 */
async function decryptCallerAt(c: CallRecordRow, layers: CallRecordRow[], alive: () => boolean, outer = false): Promise<number | null> {
  const f0 = c.frames[0], last = c.frames.length - 1;
  if (last < 1) return 0;
  const through = libraryLayers(c, layers), next = Math.min(through + 1, last);
  if (outer && through > 0) return next;
  const file = c.frames.findIndex((fr, i) => i > 0 && (fr.url !== f0.url || fr.scriptId !== f0.scriptId));
  if (file > 0 && file <= next) return file;
  if (file > 0 && !LIB_URL.test(c.frames[file].url) && (LIB_URL.test(f0.url) || CRYPTO_FILE.test(f0.url.split(/[?#]/)[0].split('/').pop() ?? ''))) return file;
  const ats = c.frames.slice(0, file > 0 ? file : 10).map((fr) => frameScriptOffset(fr)), sc = ats[0]?.sc;
  if (ats.length > 2 && sc && sc.source.length <= ONE_SCRIPT_MAX && CRYPTO_LIB_CODE.test(sc.source)) {
    const mods = await localTry<({ start: number; end: number } | null)[]>({ job: 'module-at', code: sc.source, offsets: ats.map((a) => (a ? a.offset : -1)) }, 'resp', '解密位置：看 ' + shortUrl(sc.url) + ' 里的模块出错');
    if (!alive()) return null;
    const m = mods?.[0], out = m && CRYPTO_LIB_CODE.test(sc.source.slice(m.start, m.end)) ? ats.findIndex((a, i) => i > 0 && !!a && (a.offset < m.start || a.offset >= m.end)) : -1;
    if (out > 0) return out;
  }
  return next;
}
/**
 * 解密位置的几行：依据、调用栈。name：「解密位置」「data 解密位置」；title：调用栈那一行叫什么。null：用户已经点了别的。
 * 2026-12-17 用户（截图圈出「data 解密位置：…」「密钥解密位置：…」两行）：「不需要写，我自己会点击绿色的栈」。调用栈里标绿的那一行就是位置，上面不再写一遍；
 * 没有调用栈可标的才写
 */
async function decryptPlaceLines(d: DecryptCall, r: NetworkRequestInfo, name: string, title: string, alive: () => boolean): Promise<HTMLElement[] | null> {
  const { c, arg, via, how } = d, native = how === 'subtle';
  const index = native ? 0 : await decryptCallerAt(c, d.layers, alive);
  if (index === null) return null;
  const st = await callStackRows(c, [], alive, false, '解密', 'resp', 0, { index, name, title, self: '解密函数', here: native ? '这里调用了 crypto.subtle.decrypt' : index ? '这里调用了解密' : '解密函数' });
  if (!st) return null;
  const from = !!st.place && (native || index > 0);
  const held = how === 'plain' ? '它返回的就是这段明文' : (via ? '它里面的 ' + via.label + ' 收到的' : arg.local ? '它里面的' : arg.frame === 0 ? '传给它的' : '调用它的那几层里的') + '变量 ' + arg.name + (how === 'key' ? ' 就是解这段密文的密钥' : ' 就是这段密文' + (arg.s === undefined ? '（解码后的字节）' : ''));
  return [...(st.place ? [] : [provHead('ok', name, c.label)]),
    provEvidence('依据：' + (c.time >= r.time - 50 ? '发这次请求之后 ' + fmtAgo(Math.max(0, c.time - r.time)) : '更早的一次请求返回过同样的密文，那时') + (from ? '页面从这一处调用了 ' : '页面调用了 ') + c.label + '，' + held), ...st.rows];
}
/**
 * 2026-12-17 用户（剑鱼标讯）：「请拆成两层分别显示：密钥解密位置、data 解密位置」。解出来用的密钥出自哪次调用：解密函数算出来的是「密钥解密位置」；
 * 摘要之类算出来的是「密钥生成位置」；只看到它被当参数传的是「密钥使用位置」。index：标在调用栈的哪一帧，没有记录到 data 的解密调用时从那里按代码往后找
 */
async function keyPlaceLines(key: RecordedKeyHit, r: NetworkRequestInfo, isKey: NonNullable<DecryptClues['isKey']>, unlocked: boolean, alive: () => boolean): Promise<{ lines: HTMLElement[]; index: number } | null> {
  const c = key.row, made = key.role === 'ret';
  const outer = made ? cryptoCalls.filter((x) => x !== c && !!x.ret && !x.ret.big && isKey(x.ret) && nestedIn(c, x)).sort((a, b) => (b.in ?? 0) - (a.in ?? 0)) : [];
  const index = await decryptCallerAt(c, outer, alive, true);
  if (index === null) return null;
  const word = unlocked ? ['密钥解密位置', '解密密钥的调用栈', '解密函数', '这里调用了解密'] : made ? ['密钥生成位置', '算出密钥的调用栈', '算出密钥的函数', '这里调用了它'] : ['密钥使用位置', '用到密钥的调用栈', '收到密钥的函数', '这里调用了它'];
  const st = await callStackRows(c, [], alive, false, '解密', 'resp', 0, { index, name: word[0], title: word[1], self: word[2], here: index ? word[3] : word[2] });
  if (!st) return null;
  const from = !!st.place && index > 0;
  return { index, lines: [...(st.place ? [] : [provHead('ok', word[0], c.label)]),
    provEvidence('依据：发这次请求之后 ' + fmtAgo(Math.max(0, c.time - r.time)) + (from ? '页面从这一处调用了 ' : '页面调用了 ') + c.label + '，' + (made ? '它的返回值' : '传给它的值') + '就是解这段密文的密钥'), ...st.rows] };
}
/**
 * 没有记录到拿着密文的那次调用：从算出密钥的那一处（调用栈的第 from 帧）往后看代码，密钥交给了谁（core/key-uses.ts）；这个函数把密钥返回出去了的，到调用它的那一层接着看。
 * 没找到：空数组；用户已经点了别的：null
 */
async function staticDecryptPlace(c: CallRecordRow, from: number, value: string, name: string, alive: () => boolean): Promise<HTMLElement[] | null> {
  const k = cipherLook(value);
  for (let i = from; i > 0 && i < c.frames.length && i < from + 3; i++) {
    const at = frameScriptOffset(c.frames[i]);
    if (!at || at.sc.source.length > ONE_SCRIPT_MAX) break;
    const holds = [...c.args.filter((a) => a.frame === i && looksSame(a, k)), ...(c.longs ?? []).filter((a) => a.frame === i && sameLong(a, k.long))].map((a) => a.name.split('.')[0]);
    const u = await localTry<KeyUses>({ job: 'key-uses', code: at.sc.source, at: at.offset, holds: [...new Set(holds)] }, 'resp', '解密位置：分析 ' + shortUrl(at.sc.url) + ' 出错');
    if (!alive()) return null;
    if (!u) break;
    if (u.uses.length) return keyUseRows({ sc: at.sc, code: at.sc.source, restored: false }, u.uses, name);
    if (!u.returned) break;
  }
  return [];
}
/** 按代码找到的、拿着密钥的几处调用（data：看得出是拿它解密文的） */
function keyUseRows(src: CodeSrc, uses: KeyUses['uses'], name: string): HTMLElement[] {
  return [provHead('info', name, '', { hint: '没有记录到这次调用，按代码找到的；点一行定位', tip: '从算出密钥的那一处往后看：代码里把密钥交给了哪几处调用' }),
    ...uses.map((x) => codeRow(src, x.start, x.end, x.data ? name + '：这里调用了解密' : '拿着密钥的调用', x.fn ?? '不在函数里（加载时执行）', x.data))];
}
/** 调用的写法里写明了是非对称的：J.rsaDecrypt(…)、sm2.doDecrypt(…)、privateDecrypt(…) */
const ASYM_CALL = /rsa|sm2|jsencrypt|privateDecrypt/i;
/**
 * 一次都没有记录时（localDecrypt）：at 是「在它附近读到了这把密钥」的那处解密调用，不一定就是解密文的。剑鱼标讯的密钥从 q.plainKey 读到，
 * 离得最近的是 t = J.rsaDecrypt(o, q.privateKey)——它解出来的是密钥。解开密文的是对称算法，所以写着 RSA、SM2 的不是解密文的；
 * 结果又交给了另一处解密调用的也不是。uses：密钥交给了哪几处；key：看得出它解出来的就是这把密钥（交给了另一处解密调用，或者存进了读到密钥的那个变量 from）。
 * 不是这样的：null；用户已经点了别的：undefined。many：返回内容里不止一个加密的部分
 */
async function keySiteUses(at: LocalSite, from: string, many: boolean, alive: () => boolean): Promise<{ uses: KeyUses['uses']; key: boolean } | null | undefined> {
  const { u, site } = at, asym = !site.cipher && ASYM_CALL.test(site.callee);
  if (site.cipher || (!asym && !many) || u.code.length > ONE_SCRIPT_MAX) return null;
  const what = '解密位置：分析 ' + shortUrl(u.sc.url) + ' 出错';
  const found: KeyUses['uses'] = [], stored: string[] = [];
  const look = async (offset: number): Promise<KeyUses | null> => {
    const k = await localTry<KeyUses>({ job: 'key-uses', code: u.code, at: offset, holds: [] }, 'resp', what);
    for (const x of k?.uses ?? []) if (!found.some((y) => y.start === x.start)) found.push(x);
    stored.push(...(k?.stored ?? []));
    return k;
  };
  const first = await look(site.start);
  if (!alive()) return undefined;
  // 包着它的函数把结果返回出去了：到调用这个函数的地方接着看
  if (!found.length && first?.returned) {
    const chain = await localTry<ChainResult>({ job: 'call-chain', code: u.code, offset: site.start }, 'resp', what);
    if (!alive()) return undefined;
    for (const row of (chain?.rows ?? []).filter((x) => x.depth === 1 && (x.how === 'call' || x.how === 'byname')).slice(0, 4)) { await look(row.start); if (!alive()) return undefined; }
  }
  const sure = found.filter((x) => u.sites.some((y) => y.start === x.start && y.start !== site.start && !ASYM_CALL.test(y.callee))).map((x) => ({ ...x, data: true }));
  if (sure.length) return { uses: sure, key: true };
  const key = stored.some((x) => from.endsWith(' ' + x));
  return asym ? { uses: key ? found : [], key } : null;
}
/** 解出来用的那把密钥：记录里的一个值是不是它 */
function keyTester(h: CipherHit): (v: { s?: string; h?: string } | undefined) => boolean {
  const hex = hexText(h.key.bytes), text = h.key.source.text, asText = h.key.how === 'UTF-8 文本' ? new TextDecoder().decode(h.key.bytes) : undefined;
  return (v) => !!v && ((v.s !== undefined && v.s.length >= 8 && (v.s === text || v.s === asText)) || (v.h !== undefined && v.h === hex));
}
/**
 * 2026-12-06 用户（jianyu360 searchList）：返回 { antiEncrypt: 1, data, secretKey }——secretKey 是 RSA 密文，页面用私钥解出 16 个字符，
 * 再拿它当 AES-CTR 的密钥解 data（解密在隐藏的同源 iframe 里，AES 用的是浏览器自带的 crypto.subtle）。「插件分析不出来…我要的是所有网站都能解出来」。
 * 这种密钥是收到返回内容之后页面才算出来的，脚本里、闭包里都没有；但算它的那次调用（这里是 JSEncrypt 的 decrypt）记录到了。
 * 做法（不认站点、不认函数名）：发这次请求之后记录到的调用里出现过的值（返回值、参数）逐个当密钥，在本地按标准算法解；
 * 解出整段读得通的文本才算（和别的本地核对同一个标准），结论里写明这把密钥是哪次调用的返回值（或参数）。
 */
/** 把调用的名字放进一句话里：名字两头是汉字、括号的不加空格（「函数 decrypt（jsencrypt.min.js）」） */
const labelInText = (label: string): string => (/^[\u4e00-\u9fff]/.test(label) ? '' : ' ') + label + (/[\u4e00-\u9fff）]$/.test(label) ? '' : ' ');
/**
 * 解出来用的那把密钥是不是发这次请求之后记录到的某次调用的返回值（jianyu360 真实站点：密钥作为参数传给了 AESDecrypt，
 * 而它是 JSEncrypt 的 decrypt 刚算出来的）。是：返回最早返回它的那一次
 */
function keyOrigin(h: CipherHit, r: NetworkRequestInfo): RecordedKeyHit | null {
  const isKey = keyTester(h);
  const row = cryptoCalls.filter((c) => c.time >= r.time - 50 && c.time <= r.time + 120_000 && c.ret && !c.ret.big && isKey(c.ret))
    .sort((a, b) => (a.out ?? a.in ?? 0) - (b.out ?? b.in ?? 0) || a.time - b.time)[0];
  return row ? { hit: h, row, role: 'ret' } : null;
}
interface RecordedKeyHit {
  hit: CipherHit;
  /** 密钥出自哪次调用 */
  row: CallRecordRow;
  role: 'ret' | 'arg';
}
async function recordedKeyDecrypt(value: string, r: NetworkRequestInfo, alive: () => boolean): Promise<RecordedKeyHit | null> {
  const rows = cryptoCalls.filter((c) => c.time >= r.time - 50 && c.time <= r.time + 120_000).sort((a, b) => a.time - b.time || a.seq - b.seq);
  if (!rows.length) return null;
  const seen = new Set<string>();
  const cands: { src: SecretSource; row: CallRecordRow; role: 'ret' | 'arg' }[] = [];
  const add = (row: CallRecordRow, role: 'ret' | 'arg', name: string, v: { s?: string; h?: string; big?: boolean; local?: string }): void => {
    if (v.big || cands.length >= 80) return;
    const lab = labelInText(row.label);
    const from = role === 'ret' ? '记录到的' + lab + '这次的返回值' : '记录到的变量 ' + name + (v.local ? '（' + lab.trim() + ' 里的）' : '（传给' + lab + '的）');
    if (v.s !== undefined) {
      if (v.s.length < 8 || v.s.length > 128 || v.s === value || seen.has('s' + v.s)) return;
      seen.add('s' + v.s);
      cands.push({ src: { from, text: v.s, near: true }, row, role });
    } else if (v.h !== undefined) {
      const n = v.h.length / 2;
      if (![8, 16, 24, 32].includes(n) || seen.has('h' + v.h)) return;
      seen.add('h' + v.h);
      cands.push({ src: { from, bytes: (v.h.match(/../g) ?? []).map((x) => parseInt(x, 16)), near: true }, row, role });
    }
  };
  // 返回值在前：同一个值既是某次调用算出来的、又传给了后面的调用时，说它是算出来的那一次
  for (const c of rows) if (c.ret) add(c, 'ret', '', c.ret);
  for (const c of rows) for (const a of c.args) add(c, 'arg', a.name, a);
  if (!cands.length) return null;
  const cr = await localTry<CipherResult>({ job: 'cipher', value, sources: cands.map((x) => x.src), maxMs: 3000 }, 'resp', '返回数据解密：用记录到的值当密钥解出错');
  if (!alive()) return null;
  const h = cr?.hit;
  if (!h || h.ivUnknown || h.text === null) return null;
  const k = h.key.source;
  const hex = Array.from(h.key.bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  const hit = cands.find((x) => x.src.from === k.from && (k.text !== undefined ? x.src.text === k.text : true))
    ?? cands.find((x) => (x.src.text !== undefined && x.src.text === k.text) || (x.src.bytes !== undefined && Array.from(x.src.bytes as number[], (b) => b.toString(16).padStart(2, '0')).join('') === hex));
  return hit ? { hit: h, row: hit.row, role: hit.role } : null;
}
/**
 * 2026-12-17 用户：「RSA 这里怎么没有像上面那个 AES 加密一样，有密钥、iv、填充这样的表格」。和 AES 的框一样，一个参数一行。
 * 2026-12-18 用户（两张截图都是 RSA）：「第二张写的啥？RSA没有IV你为什么要显示？」：IV 那一行去掉；和请求里 RSA 的框一样，解出来的明文写在第一行
 */
function rsaKeyBox(rsa: RsaOpened, texts: [string, string][], plain: ParamRow): HTMLDivElement {
  const k = rsa.key, what = k?.kind === 'public' ? '公钥' : '私钥', rows: (string | ParamRow)[] = [plain], pad = rsa.padding, size = (rsa.bits + 7) >> 3;
  const own = k?.text ? texts[k.text.index] : undefined;
  if (k && own) rows.push({ k: what, v: own[0].replace(/\\r/g, '').replace(/\\n/g, '\n').trim(), m: rsa.bits + ' 位 · ' + k.text!.format + (k.text!.armored ? '' : '，只有 Base64 正文') + ' · ' + own[1], pre: true });
  else if (k?.pem) rows.push({ k: what, v: k.pem, m: rsa.bits + ' 位 · PEM（' + (k.kind === 'public' ? 'SPKI' : 'PKCS#8') + '），由页面解密时用的' + (rsa.crt ? '两个素数和指数' : '模和指数') + '写成', pre: true });
  else if (k) rows.push({ k: '模 n', v: k.n, m: rsa.bits + ' 位，十六进制' }, ...(k.exp ? [{ k: '私钥指数 d', v: k.exp, m: '十六进制' }] : []));
  rows.push('填充：' + (pad.kind === 'pkcs1-enc' ? 'PKCS#1 v1.5（密钥前面补 00 02、' + pad.random + ' 个随机字节和一个 00，凑满 ' + size + ' 个字节）' : pad.kind === 'oaep' ? 'OAEP（' + pad.hash + '，标签为空）'
    : pad.kind === 'pkcs1-sig' ? 'PKCS#1 v1.5 签名填充（密钥前面补 00 01、一串 FF 和一个 00，凑满 ' + size + ' 个字节）' : '无填充'));
  return paramBox(rows);
}
/**
 * 返回内容里另一个加密的部分（jianyu360 的 secretKey）解开就是上面那把密钥：发这次请求之后记录到的模幂调用（私钥运算）在本地重算核对。
 * 对上了：写明是 RSA、多少位、什么填充、依据。对不上：只写记录到的事实（哪次调用拿它算出了密钥），算法写不确定
 */
async function keyLayerLines(e: { path: string; value: string }, key: RecordedKeyHit, r: NetworkRequestInfo, alive: () => boolean, of = ''): Promise<HTMLElement[] | null> {
  const keyHex = Array.from(key.hit.key.bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  const keyText = key.hit.key.source.text;
  const pows = cryptoCalls.filter((c) => c.time >= r.time - 50 && c.time <= r.time + 120_000 && c.ret?.big && c.ret.h);
  const bigCalls: BigCall[] = pows.slice(0, 200).map((c) => ({ id: c.seq, nums: c.args.filter((a) => a.big && a.h && a.frame === 0).map((a) => ({ name: a.name, hex: a.h! })), ret: c.ret!.h! }));
  // 页面把私钥当文字传过的（rsaDecrypt(密文, 私钥)、setPrivateKey(私钥)）：照那段文字写
  const texts = new Map<string, string>(), isPem = /^(?:-----BEGIN |[\s"']*MI[A-Za-z0-9+/\s\\]+={0,2})/;
  const held = bigCalls.length ? cryptoCalls.filter((c) => c.time <= r.time + 120_000).flatMap((c) => c.args.filter((a) => a.s !== undefined && a.s.length >= 200 && a.s.length <= 20_000 && a.s !== e.value && isPem.test(a.s)).map((a) => ({ c, a }))) : [];
  // 同一段文字好几层都拿着：写真正收到它的那个函数（它自己的参数）；只在外面几层的变量里看到的，写是哪个函数里的
  for (const { c, a } of held.sort((x, y) => x.a.frame - y.a.frame)) {
    if (texts.size >= 40 || texts.has(a.s!)) continue;
    const fr = c.frames[a.frame];
    texts.set(a.s!, '记录到的变量 ' + a.name + (a.frame === 0 && !a.local ? '（传给' + labelInText(c.label) + '的）' : '（' + (a.frame && fr ? '函数 ' + (fr.functionName || '(匿名函数)') + '（' + shortUrl(fr.url) + '）' : c.label) + ' 里的）'));
  }
  const rsa = bigCalls.length ? await localTry<RsaOpened | null>({ job: 'rsa-decrypt-calls', value: e.value, calls: bigCalls, maxMs: 2000, texts: [...texts.keys()] }, 'resp', '返回数据解密：重算记录到的模幂出错') : null;
  if (!alive()) return null;
  const facts = encodingFacts(e.value);
  if (rsa && (rsa.hex === keyHex || (keyText !== undefined && rsa.text === keyText))) {
    const pad = rsa.padding;
    const padText = (pad.kind === 'pkcs1-enc' ? 'PKCS#1 v1.5 填充' : pad.kind === 'oaep' ? 'OAEP 填充（' + pad.hash + '，标签为空）' : pad.kind === 'pkcs1-sig' ? 'PKCS#1 v1.5 签名填充' : '无填充') + '（' + rsa.bits + ' 位）';
    const shape = pad.kind === 'pkcs1-enc' ? '00 02 + ' + pad.random + ' 个非零的随机字节 + 00 + ' + rsa.hex.length / 2 + ' 个字节' : pad.kind === 'oaep' ? 'OAEP 的块（用 MGF1 解开掩码，标签的摘要对得上），里面是 ' + rsa.hex.length / 2 + ' 个字节' : '';
    const used = rsa.ids.map((id) => pows.find((c) => c.seq === id)).filter((c): c is CallRecordRow => !!c);
    const label = used[0]?.label ?? '模幂函数';
    return [
      // 写法和请求里的 RSA 一样（rsaLines）：页面用私钥解开的，是公钥加密的；用公钥解开的，是私钥运算的
      provHead('ok', '加密方式（' + e.path + '）', 'RSA ' + (rsa.key?.kind === 'public' ? '私钥运算' : '公钥加密') + '，' + padText + (pad.kind === 'none' ? '' : '（标准的）')),
      provLine('info', '页面用' + (rsa.key?.kind === 'public' ? '公' : '私') + '钥把 ' + e.path + ' 解开，解出来的就是解' + (of === '(正文)' ? '返回内容' : of ? ' ' + of + ' ' : '') + '用的 ' + cipherName(key.hit) + ' 密钥'),
      rsaKeyBox(rsa, [...texts], { k: '明文', v: keyText ?? keyHex, m: keyText !== undefined ? keyText.length + ' 个字符' : keyHex.length / 2 + ' 个字节，十六进制' }),
      provEvidence('依据：把 ' + e.path + '（' + facts + '）当成一个整数，用发这次请求之后记录到的 ' + rsa.ids.length + ' 次模幂调用（' + label + '）的指数和模在本地重算，结果和页面那' + (rsa.crt ? '两' : '一') + '次算出来的一样'
        + (rsa.crt ? '；这两次的模是两个素数，相乘正好 ' + rsa.bits + ' 位——私钥按中国剩余定理分成两半算，合起来' : '；算出来') + '是 ' + (shape || '明文') + '，这 ' + rsa.hex.length / 2 + ' 个字节就是上面的密钥'),
    ];
  }
  // 记录到了拿它算出密钥的那次调用，但里面没有能重算的模幂：照实写
  const arg = key.role === 'ret' ? key.row.args.find((a) => a.s === e.value) : undefined;
  if (arg) {
    return [
      provHead('warn', '加密方式（' + e.path + '）', '不确定'),
      provEvidence('记录到的事实：' + key.row.label + ' 这次拿 ' + e.path + '（变量 ' + arg.name + '）算出了上面那把密钥'),
      whyUnsure('它里面没有记录到可以在本地重算核对的运算，由此定不了它用的是什么算法'),
    ];
  }
  return null;
}
/** 没有记录到这次调用时：怎么把解密位置确定下来 */
function recordHintLine(): HTMLElement {
  const again = '让页面再发一次这个请求（重新搜索、翻页或刷新页面），再点新的那条请求';
  if (!callRec.active) return actionLink('要确定这次返回内容实际经过的是哪几层：点这里开始记录加密、解密调用', '在脚本里认出的加密、解密、摘要、签名函数上记录页面的调用（只读，不改页面）。开始以后' + again, () => { void startCallRecording(); });
  const l = provLine('info', '正在记录加密、解密调用：让页面再发一次这个请求，再点新的那条请求');
  l.title = again + '：记录到的那次解密调用的调用栈就是确定的解密位置';
  return l;
}

// ── 2026-12-05 解密位置：和加密字段的「加密位置」一样，一行一处、点了定位 ──
// 用户（swguancha 的返回内容）：「响应这里，如果响应是加密的，也要写解密位置与加密字段那里一样」；
// 老师给的解密位置是两层：f（里面调用 AES.decrypt）和 d（var e = f(t.data)）。
// 这里没有记录到这次调用，写的是脚本里写着的调用关系（call-chain.ts）：解密调用所在的函数、调用它的地方、再往外；
// 有几处调用的都列出来，这次经过的是哪一处照实说看不出来
interface CodeSrc { sc: Script; code: string; restored: boolean }
function codeRow(src: CodeSrc, start: number, end: number, tag: string, where: string, strong: boolean): HTMLElement {
  const row = document.createElement('div');
  row.className = 'req-writer' + (strong ? ' role-last' : '');
  const tg = document.createElement('span');
  tg.className = 'req-tag' + (strong ? '' : ' lib');
  tg.textContent = tag;
  const loc = document.createElement('span');
  loc.className = 'req-loc';
  const spot = codeSpot(src.sc, src.code, start, src.restored);
  const ls = src.code.lastIndexOf('\n', start - 1) + 1;
  const le = src.code.indexOf('\n', start);
  loc.textContent = spot.text + ((le < 0 ? src.code.length : le) - ls > 500 ? '第 ' + (start - ls + 1) + ' 列' : '') + ' · ' + where;
  const code = document.createElement('code');
  code.className = 'req-writer-code';
  code.textContent = src.code.slice(start, Math.min(end, start + 200)).replace(/\s+/g, ' ');
  row.append(tg, loc, code);
  row.title = '在代码里定位这一行';
  row.addEventListener('click', spot.jump);
  return row;
}
/**
 * at：解密（加密）的调用，或解出明文的那个函数（isCall 为假）。返回空：不在函数里、没分析成（照原来的写一行）；
 * 返回 null：用户已经点了别的
 */
async function codePlaceRows(src: CodeSrc, at: { start: number; end: number; fn: string }, word: '解密' | '加密', owner: LocalOwner, alive: () => boolean, isCall = true, name = word + '位置'): Promise<HTMLElement[] | null> {
  if (src.code.length > ONE_SCRIPT_MAX) return [];
  const res = await localTry<ChainResult>({ job: 'call-chain', code: src.code, offset: at.start }, owner, word + '位置：分析 ' + shortUrl(src.sc.url) + ' 出错');
  if (!alive()) return null;
  if (!res || !res.rows.length) return [];
  const all: { src: CodeSrc; row: ChainRow }[] = res.rows.map((row) => ({ src, row }));
  // 导出到别的模块的：引入它的模块可以在别的脚本里（按模块编号先粗筛，最多再看 4 个脚本）
  if (res.imports.length) {
    const mentions = (text: string): boolean => res.imports.some((w) => (typeof w.id === 'number' ? text.includes('(' + w.id + ')') && /webpack/i.test(text) : text.includes('"' + w.id + '"') || text.includes("'" + w.id + "'")));
    let n = 0;
    for (const sc of scripts) {
      if (sc === src.sc || sc.source.length > 3_000_000 || !mentions(sc.source)) continue;
      if (++n > 4) break;
      const more = await localTry<ChainResult>({ job: 'call-chain', code: sc.source, imports: res.imports }, owner, word + '位置：分析 ' + shortUrl(sc.url) + ' 出错');
      if (!alive()) return null;
      for (const row of more?.rows ?? []) all.push({ src: { sc, code: sc.source, restored: false }, row });
    }
  }
  // 导出的那一行：找到了引入它、调用它的地方就不用写
  const ek = (row: ChainRow): string => (row.exported ? row.exported.id + '\n' + row.exported.name : '');
  const called = new Set(all.filter((x) => x.row.how !== 'export' && x.row.exported).map((x) => ek(x.row)));
  const list = all.filter((x) => x.row.how !== 'export' || !called.has(ek(x.row))).sort((a, b) => a.row.depth - b.row.depth);
  const out: HTMLElement[] = [provHead('info', name, '', { hint: '点一行在代码里定位', tip: '脚本里写着的调用关系：' + word + '调用所在的函数、调用它的地方、再往外' })];
  for (const { src: s, row } of list) {
    if (row.how === 'fn') { out.push(codeRow(src, at.start, at.end, name + '：' + (isCall ? '这里调用了' + word : '解出明文的函数'), at.fn, true)); continue; }
    const where = (row.fn ?? '不在函数里（加载时执行）') + (row.passedTo ? (row.how === 'callback' ? '——' + row.callee + ' 是传给 ' : '——它是传给 ') + row.passedTo + ' 的回调' : '');
    const tag = row.how === 'call' ? '调用 ' + row.callee
      : row.how === 'callback' ? row.callee + ' 是回调'
      : row.how === 'byname' ? '按名字找的 x.' + row.callee + '(…)'
      : row.how === 'export' ? row.callee + ' 从这里导出'
      : row.callee + ' 被当值传出去';
    out.push(codeRow(s, row.start, row.end, tag, where + (row.how === 'export' ? '（模块 ' + row.exported!.id + ' 的 ' + row.exported!.name + '；引入它的地方没找到）' : ''), false));
  }
  // 照实说：哪个函数有几处调用（这次经过哪一处，脚本里看不出来）、哪些没列全、哪些是按名字找的
  const notes: string[] = [];
  const groups = new Map<string, { n: number; total: number; byname: boolean }>();
  for (const { row } of list) {
    if (row.how !== 'call' && row.how !== 'byname') continue;
    const g = groups.get(row.depth + '\n' + row.callee) ?? { n: 0, total: 0, byname: row.how === 'byname' };
    g.n++;
    g.total += row.exported ? 0 : row.total;
    groups.set(row.depth + '\n' + row.callee, g);
  }
  for (const [k, g] of groups) {
    const name = k.split('\n')[1];
    if (g.byname) notes.push(name + ' 是对象的属性，谁调用它按作用域定不了：上面是写成 x.' + name + '(…) 的调用，同名的别的函数的调用也在里面');
    else if (g.n > 1 || g.total > g.n) notes.push(name + ' 有 ' + Math.max(g.n, g.total) + ' 处调用' + (g.total > g.n ? '（只列了 ' + g.n + ' 处）' : ''));
  }
  if (notes.length) out.push(provEvidence(notes.slice(0, 4).join('；') + (notes.some((x) => / 处调用/.test(x)) ? '。有几处调用的：这次经过的是哪一处，脚本里看不出来' : '')));
  return out;
}

function renderResponseSection(r: NetworkRequestInfo): HTMLElement {
  const { box, body } = reqSection('返回内容', '原始返回内容；加密的先用脚本里、解密函数闭包里找到的密钥在本地按标准算法解，解不出再在页面里找解密函数解一次');
  box.classList.add('req-resp');
  const out = document.createElement('div');
  out.className = 'req-prov';
  body.appendChild(out);
  void showResponse(r, out);
  return box;
}
/**
 * 看过的请求的结果留着（最近 20 个）：再点同一个请求马上显示，不重新读取、重新解（2026-12-05 实测：每点一次都从头再来一遍）。
 * final：结果不会再变（普通内容、只是编码、本地确定了算法和密钥）；别的（没解出来、明文是页面的函数算的）在 world 变了之后重新来：
 * 多了脚本、多了还原视图、停过断点、换了当前脚本，都可能让原来解不出的解得出
 */
const respDone = new Map<string, { r: NetworkRequestInfo; lines: HTMLElement[]; final: boolean; world: string; enc: boolean }>();
/** 返回内容是加密的：这条请求的详情里要有「记录加密调用」那一行（「加密字段」那一节里一直有；这里是兜底），补在这一节里 */
function ensureRecBar(out: HTMLElement): void {
  // 等这条请求的详情放到页面上再看：正在画的时候，上一条请求的那一行还在页面上
  setTimeout(() => { if (out.isConnected && !(callRecBar && callRecBar.isConnected)) out.before(callRecBarEl()); }, 0);
}
function respWorld(r: NetworkRequestInfo): string {
  // 这次请求之后又记到了调用：可能就是解密的那一次
  const seen = [cryptoCalls, nativeCalls].reduce((n, l) => n + l.reduce((m, c) => m + Number(c.time >= r.time - 50 && c.time <= r.time + 120_000), 0), 0);
  return seen + ':' + scripts.length + ':' + scripts.reduce((n, sc) => n + (typeof sc.recovered === 'string' ? 1 : 0), 0) + ':' + pauseSnaps.length + ':' + (activeScript ? activeScript.url : '');
}
// 改了「返回内容格式化」：留着的块不在页面上，不会跟着重画，不留了
formatRespBox?.addEventListener('change', () => respDone.clear());
/** 每个脚本里解密函数的候选、候选从外面怎么取到（在 Worker 里算，按脚本留着） */
const candsBy = new Map<string, DecryptCandidate[]>();
const refsBy = new Map<string, OutsideRef>();
/** 解密函数的一个候选：在哪个脚本、原文里的范围（rStart：还原后代码里的起点） */
interface CandAt { sc: Script; c: DecryptCandidate; o: { start: number; end: number }; rStart?: number; near?: boolean }
/** 页面里的函数解出了明文。out：结果的 JSON 文本；args：传给它的那组输入（JSON 文本，导出时核对用） */
interface CandHit extends CandAt { out: string; plain: string; json?: unknown; where: string; ref: string; source: 'page' | 'sandbox'; args: string }
/** 解出的明文：是 JSON 时交给 bodyBlock 按设置排版（解密函数直接返回对象时没有原文，按 JSON 写出来；返回的是 JSON 文本时用它的原文） */
function plainTextOf(plain: string, json: unknown): string {
  if (json === undefined) return plain;
  try { JSON.parse(plain); return plain; } catch { return JSON.stringify(json); }
}
/** 明文是怎么得到的（「明文」后面的灰色小字） */
function candHitHint(h: CandHit, path: string): string {
  // 字段名（data）前后空一格，「请求体」「返回内容」不空
  const p = /^[\x21-\x7e]/.test(path) ? ' ' + path + ' ' : path;
  return h.source === 'page'
    ? '页面里用 ' + h.ref + ' 解' + p + '得到（' + h.where + '）；' + shortUrl(h.sc.url) + ' · ' + h.c.why
    : '用 ' + h.ref + ' 在沙箱里解' + p + '得到（页面里只读调用被 V8 拒绝：切出了它和它依赖的代码，它用到的页面里的值已读取）；' + shortUrl(h.sc.url) + ' · ' + h.c.why;
}
/**
 * 调用栈上的脚本（先生成还原视图：混淆的名字、字符串已经解码）和别的脚本里，解密函数的候选。
 * 2026-12-05 ccprec：调用栈上最先的是库（axios、CryptoJS 所在的 chunk-vendors），它里面名字像 decrypt 的函数多，原来按脚本先后取满 16 个就停，
 * 页面自己的解密函数排不进来。现在各脚本的候选放在一起排：名字像解密的在前，只收一个参数的在前（解返回内容的函数只收这一段；库里的 decrypt 收好几个），再按脚本先后。
 * null：用户已经点了别的
 */
async function decryptCandsIn(near: Script[], others: Script[], owner: LocalOwner, alive: () => boolean, progress: (text: string) => void): Promise<CandAt[] | null> {
  const cands: (CandAt & { order: number })[] = [];
  const nearN = Math.min(near.length, 6);
  const list = [...near.slice(0, nearN), ...others];
  // 2026-12-06 nhsa（返回内容加密，记录之前）：原来调用栈上的脚本一律先等还原视图，一个等完再开始下一个（app.js 32 秒，再等另一个 17 秒）；
  // 普通的打包文件（chng 的 2.4 MB chunk-vendors）也等，而名字在原文里本来就看得到。与点字段时一样：有运行时证据（解码值、断点读到的值）的等；
  // 没有的在原文上看一遍（Worker 里，core/view-gain.ts）：还原视图能让 decrypt、decode 这类名字多出来（字符串表里的名字、拼出来的键、
  // 控制流平坦化……）才等。要等的先一起开始生成（大的先开始），再按顺序等
  const evidence = viewEvidenceCheck();
  const needView = new Map<Script, string>();
  for (const sc of near.slice(0, nearN)) {
    if (typeof sc.recovered === 'string') continue;
    let why = evidence(sc);
    if (!why) {
      const gk = codeKey(sc, false, sc.source) + ':decrypt-names';
      let gain = viewGainBy.get(gk);
      if (gain === undefined) {
        progress('正在看 ' + scriptLabel(sc) + ' 要不要先生成还原视图…');
        // 在原文上没看成（解析不了、超时）：照旧等还原视图
        try { gain = await localJob<ViewGain>({ job: 'view-gain', code: sc.source, names: ['decrypt', 'decipher', 'decode'] }, owner); } catch (err: any) {
          if (String(err?.message ?? err) === LOCAL_CANCELLED) return null;
          rtLog('warn', '找解密函数：分析 ' + scriptLabel(sc) + ' 出错：' + String(err?.message ?? err));
          gain = 'many';
        }
        if (!alive()) return null;
        if (viewGainBy.size >= 256) viewGainBy.delete(viewGainBy.keys().next().value as string);
        viewGainBy.set(gk, gain);
      }
      why = gain ? VIEW_GAIN_TEXT[gain] : '';
    }
    if (why) { needView.set(sc, why); ensureRestoredViews([sc]); }
  }
  for (let i = 0; i < list.length && cands.length < 48; i++) {
    const sc = list[i];
    const why = needView.get(sc);
    if (why && typeof sc.recovered !== 'string') {
      progress('正在生成 ' + scriptLabel(sc) + ' 的还原视图（' + why + '）…');
      try { await ensureRestoredView(sc); } catch (err: any) { rtLog('warn', '找解密函数：生成还原视图失败：' + String(err?.message ?? err)); }
      if (!alive()) return null;
    }
    const pm = restoredPosOf.get(sc);
    const restored = typeof sc.recovered === 'string' && !!pm;
    const code = restored ? (sc.recovered as string) : sc.source;
    // 候选是名字像解密的函数、里面调用了 .decrypt 的函数：代码里连这些字样都没有的不用看
    if (!/de(crypt|cipher|code)|unseal|unpack|解密/i.test(code)) continue;
    const ck = codeKey(sc, restored, code);
    let found = candsBy.get(ck) ?? null;
    if (!found) {
      progress('正在 ' + scriptLabel(sc) + ' 里找解密函数…');
      found = await localTry<DecryptCandidate[]>({ job: 'decrypt-cands', code }, owner, '找解密函数：分析 ' + scriptLabel(sc) + ' 出错');
      if (!alive()) return null;
      if (!found) continue;
      if (candsBy.size >= 48) candsBy.delete(candsBy.keys().next().value as string);
      candsBy.set(ck, found);
    }
    for (const c of found) {
      const o = restored ? mapRange(pm!, 'gen-to-input', c.start, c.end, sc.source) : { start: c.start, end: c.end };
      if (o) cands.push({ sc, c, o, ...(restored ? { rStart: c.start } : {}), near: i < nearN, order: i });
    }
  }
  // 调用栈上的脚本里的在前（nhsa：不在调用栈上的地图 SDK 里名字像 decode 的函数排在前面，试它们花了 20 秒）；同一组里名字像解密的、只收一个参数的在前
  cands.sort((a, b) => Number(a.order >= nearN) - Number(b.order >= nearN) || a.c.rank - b.c.rank || Number(a.c.params !== 1) - Number(b.c.params !== 1) || a.order - b.order || a.c.start - b.c.start);
  return cands.slice(0, 16).map(({ order: _, ...x }) => x);
}
/** 从外面取不到的函数（模块里的局部函数）：按定义位置找到页面里的函数对象，只读地调用一次。out：结果的 JSON 文本 */
async function callByLocation(x: CandAt, value: string, owner: LocalOwner, alive: () => boolean, known?: FnAt | null): Promise<{ out?: string; reason: string }> {
  if (!manualPanel) return { reason: '没有连接调试器' };
  const sc = x.sc;
  let fn = known;
  if (fn === undefined) {
    const fa = await localTry<(FnAt | null)[]>({ job: 'fn-ranges', code: sc.source, ranges: [{ start: x.o.start, end: x.o.end }] }, owner, '找解密函数：分析 ' + shortUrl(sc.url) + ' 出错');
    if (!alive()) return { reason: '已经在看别的' };
    fn = fa?.[0];
  }
  if (!fn) return { reason: '原文里对不上这个函数' };
  const bin = isBinaryString(value);
  const r = await manualPanel.closureEval({ url: sc.url, source: sc.source, scriptId: liveScriptId(sc) }, [{ key: 'f', start: fn.start, end: fn.end, arity: fn.arity, names: fn.names, deep: true }],
    [{ id: 'call', target: 'f', expression: pageJsonExpression(bin ? '__f(' + bytesArgCode('ArrayBuffer', '__v') + ')' : '__f(__v)'), names: [], value: bin ? Array.from(latin1Bytes(value)) : value }]);
  if (!r || !r.success) return { reason: '页面里按定义位置找函数失败' + (r?.error ? '：' + r.error : '') };
  if ((r.targets.f?.found ?? 0) === 0) return { reason: '页面里没找到这个函数对象（还没执行到，或页面换过它的源码文字）' };
  const res = r.results.find((y) => y.id === 'call');
  if (res?.ok && typeof res.value === 'string') return { out: res.value, reason: '' };
  if (res?.sideEffect) return { reason: '页面里只读调用被 V8 拒绝（它认为可能有副作用）' };
  return { reason: /ob-not-data/.test(res?.error ?? '') ? '结果不是纯数据' : '页面里调用它出错：' + (res?.error ?? '没有结果').slice(0, 120) };
}
/**
 * 逐个用候选解 value（cands 已排好，最多 16 个），第一个解出明文的为准。null：用户已经点了别的。
 *   - 从外面取得到的，在页面里按这个写法只读调用（tryDecrypt）；
 *   - 取不到的（模块里的局部函数）：按定义位置找到页面里的函数对象再只读调用；
 *   - V8 的只读检查不让调用的：切出这个函数和它依赖的代码，读它用到的页面里的值，在沙箱里解（最多 4 个候选走这一步）。
 * 二进制的 value（每个字符一个字节）按 ArrayBuffer 传：axios 的 responseType: 'arraybuffer' 交给处理函数的就是它
 */
async function tryDecryptCands(value: string, cands: CandAt[], owner: LocalOwner, alive: () => boolean, progress: (text: string) => void): Promise<{ hit: CandHit | null; tries: string[] } | null> {
  if (!manualPanel) return { hit: null, tries: ['没有连接调试器'] };
  const bin = isBinaryString(value);
  const argCode = bin ? bytesArgCode('ArrayBuffer', JSON.stringify(Array.from(latin1Bytes(value)))) : undefined;
  const tries: string[] = [];
  let sandboxLeft = 4;
  const byScript = new Map<Script, CandAt[]>();
  for (const x of cands.slice(0, 16)) byScript.set(x.sc, [...(byScript.get(x.sc) ?? []), x]);
  for (const [sc, list] of byScript) {
    // 每个候选从函数外面怎么取到（原文里的写法），在 Worker 里一遍算完，按脚本留着
    const rk = codeKey(sc, false, sc.source);
    const need = list.filter((x) => !refsBy.has(rk + ':' + x.o.start + ':' + x.o.end));
    if (need.length) {
      const refs = await localTry<OutsideRef[]>({ job: 'outside-refs', code: sc.source, items: need.map((x) => ({ start: x.o.start, end: x.o.end })) }, owner, '找解密函数：分析 ' + shortUrl(sc.url) + ' 出错');
      if (!alive()) return null;
      if (!refs) { for (const x of list) tries.push(x.c.label + '：没能分析它所在的脚本'); continue; }
      if (refsBy.size >= 400) refsBy.clear();
      need.forEach((x, i) => refsBy.set(rk + ':' + x.o.start + ':' + x.o.end, refs[i]));
    }
    progress('正在页面里试 ' + shortUrl(sc.url) + ' 里的解密函数（只读）…');
    // 2026-12-06 国家医保局（nhsa）：沙箱里解 doDecrypt 超时抛出来，没人接，「返回内容」一直停在「正在沙箱里解…」。
    // 每一步出错都只算这个候选没做成（写进原因），接着试下一个，最后照样写结论
    let res: Awaited<ReturnType<typeof manualPanel.tryDecrypt>>;
    try { res = await manualPanel.tryDecrypt({ url: sc.url, source: sc.source, scriptId: liveScriptId(sc) }, list.map((x) => ({ label: x.c.label, start: x.o.start, end: x.o.end, ...refsBy.get(rk + ':' + x.o.start + ':' + x.o.end)! })), value, alive, argCode); } catch (e) {
      if (!alive()) return null;
      for (const x of list) tries.push(x.c.label + '：页面里调用出错：' + errText(e));
      continue;
    }
    if (!alive()) return null;
    // 2026-12-06 nhsa：按定义位置找函数，每个候选都把 3.4 MB 的原文解析一遍（一次 0.8 秒）。同一个脚本里要找的一次找完
    const unreach = list.filter((_, i) => res[i] && res[i].out === undefined && res[i].unreachable);
    const fnOf = new Map<CandAt, FnAt | null>();
    if (unreach.length > 1) {
      const fa = await localTry<(FnAt | null)[]>({ job: 'fn-ranges', code: sc.source, ranges: unreach.map((x) => ({ start: x.o.start, end: x.o.end })) }, owner, '找解密函数：分析 ' + shortUrl(sc.url) + ' 出错');
      if (!alive()) return null;
      if (fa) unreach.forEach((x, i) => fnOf.set(x, fa[i] ?? null));
    }
    for (let i = 0; i < res.length; i++) {
      const t = res[i];
      const x = list[i];
      let source: 'page' | 'sandbox' = 'page';
      let args = decryptArgs(value, bin ? 'ArrayBuffer' : null);
      // 2026-12-05 ccprec：解密函数 k 是 webpack 模块里的局部函数，没有暂停时从外面取不到：按定义位置找到它再调用
      if (t.out === undefined && t.unreachable) {
        progress('正在按定义位置找页面里的 ' + x.c.label + '，只读地调用它…');
        let d: { out?: string; reason: string };
        try { d = await callByLocation(x, value, owner, alive, fnOf.has(x) ? fnOf.get(x) : undefined); } catch (e) { d = { reason: '按定义位置调用出错：' + errText(e) }; }
        if (!alive()) return null;
        if (d.out !== undefined) { t.out = d.out; t.where = '按定义位置找到页面里的这个函数'; }
        else t.reason = d.reason;
      }
      // 页面里的只读调用被 V8 拒绝（atob 这类浏览器自带函数、用数组构造 Uint8Array……它确认不了）：在沙箱里用导出的这个函数解
      // 收两个以上参数的（库里的 decrypt(密文, 密钥, …)）只拿这段密文在沙箱里也解不了：不切（nhsa：doDecrypt、decodeDer 各花 3～4 秒）
      if (t.out === undefined && /副作用/.test(t.reason ?? '') && x.c.params > 1) t.reason = (t.reason ?? '') + '；它收 ' + x.c.params + ' 个参数，只有这段密文解不了，不在沙箱里试';
      // 沙箱要切出函数和它依赖的代码，慢（nhsa：地图 SDK 里的 decodeStyleList 一个就 14 秒）：只给调用栈上的脚本里的候选
      else if (t.out === undefined && /副作用/.test(t.reason ?? '') && x.near === false) t.reason = (t.reason ?? '') + '；它不在发这个请求的调用栈上的脚本里，不在沙箱里试';
      else if (t.out === undefined && /副作用/.test(t.reason ?? '') && sandboxLeft > 0) {
        sandboxLeft--;
        progress('正在沙箱里解：页面里只读调用 ' + x.c.label + ' 被 V8 拒绝，切出它和它依赖的代码、读它用到的页面里的值…');
        let sb: { out?: string; reason?: string; args?: string };
        try { sb = await decryptInSandbox(sc, x.o, x.rStart, value, owner, alive); } catch (e) { sb = { reason: errText(e) }; }
        if (!alive()) return null;
        if (sb.out !== undefined) { t.out = sb.out; t.where = '沙箱'; source = 'sandbox'; if (sb.args) args = sb.args; }
        else t.reason = (t.reason ?? '') + '；沙箱里也没解成：' + sb.reason;
      }
      if (t.out === undefined) { tries.push(x.c.label + '：' + (t.reason ?? '没做成')); continue; }
      let v: unknown;
      try { v = JSON.parse(t.out); } catch { v = undefined; }
      const plain = typeof v === 'string' ? v : v !== undefined ? JSON.stringify(v) : '';
      const rd = readablePlain(plain, value);
      if (!rd.readable) { tries.push(x.c.label + '：解出来的不像明文' + (source === 'sandbox' ? '（沙箱）' : '')); continue; }
      return { hit: { sc, c: x.c, o: x.o, rStart: x.rStart, out: t.out, plain, json: typeof v === 'string' ? rd.json : v, where: t.where ?? '', ref: t.ref ?? x.c.label, source, args }, tries };
    }
  }
  return { hit: null, tries };
}
/** 出错的原因：第一行，最多 160 个字符 */
function errText(e: unknown): string {
  return String((e as any)?.message ?? e).split('\n')[0].slice(0, 160);
}
/**
 * 2026-12-06 用户（国家医保局 fuwu.nhsa.gov.cn 的 queryFixedHospital）：「这个案例的响应也是加密的，插件解不出来，改进」。
 * 分析返回内容的某一步抛了错没人接时，这一节一直停在最后那行「正在…」（实测停在「正在沙箱里解…」，7 分钟没动）。
 * 出错时把那一行换成出错的原因（已经写出来的照旧），记录加密调用的入口照样给
 */
async function showResponse(r: NetworkRequestInfo, out: HTMLElement): Promise<void> {
  const mine = respSeq + 1;
  try { await showResponseIn(r, out); } catch (e) {
    if (respSeq !== mine) return;
    rtLog('warn', '返回内容：分析出错：' + errText(e));
    // 进度那一行下面可能还有「点这里开始记录」那一行：按文字找进度那一行
    for (const el of Array.from(out.children)) if (/^正在(?!记录)/.test(el.textContent ?? '')) el.remove();
    out.append(provLine('warn', '分析返回内容时出错，没做完：' + errText(e)));
    ensureRecBar(out);
  }
}
async function showResponseIn(r: NetworkRequestInfo, out: HTMLElement): Promise<void> {
  const seq = ++respSeq;
  // 上一个请求还在算的不要了（Worker 空出来给这一个）
  dropLocalJobs('resp');
  const doneKey = r.requestId + '\n' + r.url;
  // 请求列表清空过：留着的结果对应的请求已经不在了，放掉
  for (const [k, d] of respDone) if (!requests.includes(d.r)) respDone.delete(k);
  const done = respDone.get(doneKey);
  if (done && (done.final || done.world === respWorld(r))) { out.replaceChildren(...done.lines); if (done.enc) ensureRecBar(out); return; }
  if (!manualPanel) { out.replaceChildren(provLine('warn', '没有连接调试器')); return; }
  out.replaceChildren(provLine('info', '正在读取返回内容…'));
  let got = await manualPanel.responseBody(r.requestId, r.url);
  if (seq !== respSeq) return;
  // 刚发出的请求还没收完时读不到（真实站点上点得快就会遇到）：等一等自己再读，不用再点一次；老的请求读不到就是读不到，不等
  for (const wait of [800, 1500, 2500, 3500]) {
    if (!('error' in got) || !/No data found|No resource with given identifier/i.test(got.error) || Date.now() - r.time > 60_000) break;
    out.replaceChildren(provLine('info', '正在等返回内容（请求还没收完）…'));
    await new Promise<void>((res) => setTimeout(res, wait));
    if (seq !== respSeq) return;
    got = await manualPanel.responseBody(r.requestId, r.url);
    if (seq !== respSeq) return;
  }
  if ('error' in got) { out.replaceChildren(provLine('warn', '读不到返回内容：' + got.error.split('\n')[0].slice(0, 160) + '（请求还没完成；XHR 要等处理函数执行完浏览器才交出，停在处理函数里时继续执行后再看；或者浏览器已经丢掉了较早的返回内容）')); return; }
  const lines: HTMLElement[] = [];
  /** 认出了加密的部分（不只是编码） */
  let enc = false;
  /** 这次的结果：显示出来并留着 */
  const finish = (final: boolean, ...extra: HTMLElement[]): void => {
    const all = [...lines, ...extra];
    out.replaceChildren(...all);
    respDone.delete(doneKey);
    if (respDone.size >= 20) respDone.delete(respDone.keys().next().value as string);
    respDone.set(doneKey, { r, lines: all, final, world: respWorld(r), enc });
  };
  // 2026-12-05 ccprec（honsanCloudAct）：返回内容是二进制密文（开头是 "HS_CRYPT_V3"），调试协议给的是 Base64。
  // 原来二进制一律写成「图片、压缩包、protobuf 等，不在这里解」。现在：认得出的文件格式（图片、字体、压缩包……）不解；
  // 能按 UTF-8 读通的当文本；其余的当二进制密文（每个字节写成一个字符），和文本的密文一样找页面里解它的函数
  let body = got.body;
  let bin: Uint8Array | null = null;
  let fmt: string | null = null;
  if (got.base64Encoded) {
    bin = base64ToBytes(got.body);
    fmt = bin ? knownBinaryFormat(bin, r.mimeType ?? '') : null;
    const text = bin && !fmt ? utf8TextOf(bin) : null;
    if (text !== null) { body = text; bin = null; }
  }
  const sha = await sha256Hex(bin ?? body);
  if (seq !== respSeq) return;
  lines.push(provLine('info', [r.status ? '状态 ' + r.status : '', r.mimeType || '', (bin ? '二进制 ' + bin.length + ' 个字节' : body.length + ' 个字符') + (got.truncated ? '（只取了前 2 MB）' : ''), 'SHA-256 ' + sha.slice(0, 16) + '…'].filter(Boolean).join(' · ')));
  if (got.via) lines.push(provLine('info', '返回内容：' + got.via));
  if (got.base64Encoded && !bin && body === got.body) { lines.push(provLine('warn', '二进制内容，调试器给的 Base64 解不开')); finish(true); return; }
  if (fmt) { lines.push(provLine('info', '二进制内容：' + fmt + '，不是密文，不在这里解')); finish(true); return; }
  let info: ReturnType<typeof classifyPayload>;
  if (bin) {
    lines.push(bodyBlock(hexDump(bin), { encoded: true }));
    info = { kind: 'encoded', encoded: [{ path: '(正文)', value: bytesString(bin), guess: '二进制' }] };
    // 只写看得出来的事实（多少字节、开头的格式标记），不由此猜算法
    lines.push(provLine('warn', '看起来加密过：' + binaryFacts(bin)));
  } else {
    info = classifyPayload(body);
    if (info.kind !== 'empty') lines.push(bodyBlock(body, { encoded: info.kind === 'encoded' }));
    if (info.encoded.length === 0) {
      lines.push(provLine('info', info.kind === 'json' ? '是普通 JSON，没有看起来加密的字段' : info.kind === 'empty' ? '返回内容是空的' : '是普通文本'));
      finish(true);
      return;
    }
    // 只写看得出来的事实（怎么编码的、解码后多少字节），不按长度猜算法：算法要解出来了才算数
    lines.push(provLine('warn', '看起来加密或编码过的部分：' + info.encoded.slice(0, 4).map((e) => e.path + '（' + encodingFacts(e.value) + '）').join('；')));
  }
  out.replaceChildren(...lines, provLine('info', '正在找页面里的解密函数…'));
  // 解密函数的候选：调用栈上的脚本 + 当前选中的脚本，在还原后代码里找（混淆的名字已经解码）
  const near: Script[] = [];
  for (const fr of r.frames) { const at = frameScriptOffset(fr); if (at && !near.includes(at.sc)) near.push(at.sc); }
  if (activeScript && !near.includes(activeScript)) near.push(activeScript);
  const others = scripts.filter((s) => !near.includes(s) && s.source.length <= 3_000_000);
  // 对最长的那一段解
  const value = info.encoded[0].value;
  // 断点时页面算出的明文与解出来的配对
  const pairLines = (plain: string, json: unknown, note: string): { lines: HTMLElement[]; paired: string | null } => {
    const res: HTMLElement[] = [];
    let paired: string | null = null;
    for (const snap of pauseSnaps) {
      const sc = scripts.find((x) => x.url === snap.url);
      for (const v of snap.values) {
        const same = v.fields && json && typeof json === 'object' && !Array.isArray(json)
          ? Object.keys(v.fields).length >= 2 && Object.entries(v.fields).every(([k, x]) => String((json as any)[k]) === x)
          : !v.truncated && v.value === plain;
        if (!same) continue;
        const ln = sc && v.declStart >= 0 ? sc.source.slice(0, v.declStart).split('\n').length : 0;
        res.push(provLine('ok', '断点时变量 ' + v.name + '（' + shortUrl(snap.url) + (ln ? ' 第 ' + ln + ' 行声明' : '') + '）的值就是这段明文' + note));
        if (!paired && !v.fields) paired = '断点时变量 ' + v.name;
      }
    }
    return { lines: res, paired };
  };
  // ① 不在页面里执行解密：脚本里、解密函数闭包里找到的密钥，在本地按标准算法解
  const localSeen = new Set<string>();
  // 2026-12-06 nhsa：记录之前在页面里找解密函数要很久，找不到的最后才写「点这里开始记录」。认出是加密的之后，记录的入口就放在进度那一行下面
  let hint: { el: HTMLElement; active: boolean } | null = null;
  const progress = (text: string): void => {
    if (seq !== respSeq) return;
    if (enc && !rec && (!hint || hint.active !== callRec.active)) hint = { el: recordHintLine(), active: callRec.active };
    out.replaceChildren(...lines, provLine('info', text), ...(enc && !rec && hint ? [hint.el] : []));
  };
  const alive = (): boolean => seq === respSeq;
  /** 返回内容里别的加密的部分（剑鱼标讯的 secretKey） */
  const rest = info.encoded.slice(1).map((e) => e.value);
  /** 记录到了解这段密文的那次调用：解密位置用它的调用栈（确定的），不用按脚本里的调用关系找 */
  let rec: DecryptCall | null = null;
  const recPlace = async (): Promise<HTMLElement[] | null> => (rec ? decryptPlaceLines(rec, r, '解密位置', '这次解密调用的调用栈', alive) : []);
  /** 密钥是记录到的某次调用算出来的（recordedKeyDecrypt） */
  let recKey: RecordedKeyHit | null = null;
  const showLocal = async (local: LocalDecrypt): Promise<void> => {
    const h = local.hit!;
    // 密钥是记录到的某次调用刚算出来的：写明是哪一次（后面据此说明返回内容里另一个加密的部分）
    if (!recKey && cryptoCalls.length) {
      recKey = keyOrigin(h, r);
      if (recKey && !/返回值$/.test(h.key.source.from)) h.key.source.from += '，它就是' + labelInText(recKey.row.label) + '这次的返回值';
    }
    progress('解出来了（' + cipherName(h) + '），正在按调用关系找解密位置…');
    const part = info.encoded[0].path, isKey = keyTester(h);
    const call = await findDecryptCall(value, r, { others: rest, isKey, plain: h.text }, alive);
    if (!alive()) return;
    // 解开就是上面那把密钥的那一部分（另一层：RSA 密文里放着对称密钥）
    const layers = new Map<string, HTMLElement[]>();
    for (const e of recKey ? info.encoded.slice(1, 4) : []) { const l = await keyLayerLines(e, recKey!, r, alive, part); if (!alive()) return; if (l) layers.set(e.path, l); }
    // 2026-12-17 用户（剑鱼标讯）：密钥也是解密算出来的，两层的位置分开写；没有记录到解 data 的那次调用时，不拿算出密钥的那一处顶替
    const unlocked = !!recKey && recKey.role === 'ret' && (recKey.row.what === 'decipher' || recKey.row.what === 'modpow' || layers.size > 0);
    const key = recKey && (unlocked || !call) ? await keyPlaceLines(recKey, r, isKey, unlocked, alive) : null;
    if (!alive()) return;
    // 没有记录到的：按代码找到的那一处解出来的是不是密钥
    const keySite = !call && local.site ? await keySiteUses(local.site, h.key.source.from, rest.length > 0, alive) : null;
    if (!alive() || keySite === undefined) return;
    const of = part === '(正文)' ? '返回内容' : part + ' ', name = key || keySite ? of + '解密位置' : '解密位置';
    const siteRows = (title: string): Promise<HTMLElement[] | null> => { const { u, site } = local.site!; return codePlaceRows(u, { start: site.start, end: site.end, fn: site.fn ? site.fn.label : '顶层' }, '解密', 'resp', alive, true, title); };
    let place = call ? await decryptPlaceLines(call, r, name, key ? '解密 ' + (part === '(正文)' ? '返回内容' : part) + ' 的调用栈' : '这次解密调用的调用栈', alive)
      : keySite ? (keySite.uses.length ? keyUseRows(local.site!.u, keySite.uses, name) : []) : local.site ? await siteRows(name) : [];
    if (place && !place.length && key) place = await staticDecryptPlace(recKey!.row, key.index, value, name, alive);
    if (!alive() || !place) return;
    // 密钥那一层：记录到的在前；没有记录到的，按代码找到的那一处
    const keyRows = key ? key.lines : keySite?.key ? await siteRows('密钥解密位置') : [];
    if (!alive() || !keyRows) return;
    const det = localHitLines(local, part, !place.length && !keySite);
    if (!(await withParamOrigins(h, det, r, '返回内容 ' + part, alive))) return;
    if ((key || keySite) && !place.length) place = [provLine('warn', name + '未确定'), provEvidence('没有记录到拿着这段密文的调用，从算出密钥的那一处往后，代码里也没看出把密钥交给了谁', { hide: true })];
    lines.push(...det, ...place);
    if (!call) lines.push(recordHintLine());
    if (key) lines.push(...[...layers.values()].flat());
    lines.push(...keyRows);
    if (h.text !== null) {
      lines.push(provHead('info', '明文', '', h.compressed ? { hint: '解密后还有一层 ' + h.compressed + ' 压缩，已经解压' } : {}));
      lines.push(bodyBlock(h.text, { plain: true }));
      let json: unknown;
      try { json = JSON.parse(h.text); } catch { json = undefined; }
      lines.push(...pairLines(h.text, json, '：本地解出的与页面一致').lines);
    } else {
      lines.push(provLine('info', '明文不是文本（' + (h.inflated ?? h.plain).length + ' 字节的二进制' + (h.compressed ? '，解密后还有一层 ' + h.compressed + ' 压缩，已经解压' : '') + '）：开头 ' + Array.from((h.inflated ?? h.plain).subarray(0, 24), (b) => b.toString(16).padStart(2, '0')).join(' ')));
    }
    // 其余加密的部分用同一把密钥解
    const again: SecretSource[] = [{ from: h.key.source.from, bytes: h.key.bytes, near: true }, ...(h.derived && h.key.source.text ? [{ from: h.key.source.from, text: h.key.source.text, near: true }] : []), ...(h.iv ? [{ from: h.iv.source.from, bytes: h.iv.bytes, near: true }] : [])];
    for (const e of info.encoded.slice(1, 4)) {
      // 这一部分解开就是上面那把密钥的：已经有说法了
      const layer = layers.get(e.path);
      if (layer) { if (!key) lines.push(...layer); continue; }
      const x = (await localTry<CipherResult>({ job: 'cipher', value: e.value, sources: again, maxMs: 500 }, 'resp', '返回数据解密：试密钥出错'))?.hit ?? null;
      if (seq !== respSeq) return;
      if (x && x.text !== null && cipherName(x) === cipherName(h)) { lines.push(provLine('ok', e.path + ' 用同一把密钥解出来（' + cipherName(x) + '）：')); lines.push(bodyBlock(x.text, { plain: true })); }
      else lines.push(provLine('warn', e.path + ' 用这把密钥解不出来：不确定它是怎么来的'));
    }
    const btn = document.createElement('button');
    btn.className = 'btn btn-sm';
    btn.textContent = '导出解密代码';
    btn.title = '导出一个能单独运行的 Node.js 文件（用 crypto-js，SM4 用 sm-crypto）：密文就写在代码里的 data，算法、密钥、IV 就是上面确定下来的这些，不依赖页面里的代码';
    btn.addEventListener('click', () => {
      const path = info.encoded[0].path;
      const ex = nodeDecryptCode(h, requestLabel({ method: r.method, url: r.url }) + ' 的返回内容' + (path === '(正文)' ? '' : ' 里的 ' + path), { value, path, quoted: !bin && path === '(正文)' && body.trim().startsWith('"') });
      if (ex.unsupported) { showExport('导出解密代码', [{ kind: 'warn', text: ex.unsupported }], null); return; }
      showExport('导出解密代码', [{ kind: 'ok', text: cipherName(h) + '：已经用这段代码用的算法、密钥在本地解出了这次的返回内容' }], { name: ex.name, text: ex.text });
    });
    lines.push(btn);
    if (local.notes.length) lines.push(provLine('info', local.notes.slice(0, 4).join('；')));
    // IV 没找到的（明文少开头一个分组）以后还可能补得上；解密位置不是记录到的，以后可能记到
    finish(!h.ivUnknown && (call ? /^(?:own|subtle|plain)$/.test(call.how) || !callRec.active : !key && !callRec.active));
  };
  /** 本地没解出来时照实说试过什么 */
  const localNote = (ls: LocalDecrypt[]): string => {
    const sum = (f: (l: LocalDecrypt) => number): number => ls.reduce((n, l) => n + f(l), 0);
    const notes = ls.flatMap((l) => l.notes);
    if (!sum((l) => l.used.length)) return '脚本里没找到写成 x.decrypt(…) 的解密调用，没有可以在本地试的密钥';
    return '在本地按标准的 AES / SM4 / 3DES / DES / RC4 试过：' + sum((l) => l.used.length) + ' 个脚本里的 ' + sum((l) => l.siteCount) + ' 处解密调用附近的 ' + sum((l) => l.literals) + ' 个字面量'
      + (sum((l) => l.live) ? '、解密函数闭包里读到的 ' + sum((l) => l.live) + ' 个值' : '') + '，' + sum((l) => l.tried) + ' 种组合都解不出（密钥是调用时才算出来的，或者算法不是标准的）' + (notes.length ? '；' + notes.slice(0, 3).join('；') : '');
  };
  // 只是编码、没有加密的（Base64、十六进制，可以再有一层压缩）：在本地解码就是明文
  // 大的在 Worker 里解（解码、解压几 MB 的内容要几十毫秒）
  let dec: ReturnType<typeof decodeOnly>;
  // 二进制的不是 Base64、十六进制这类编码
  if (bin) dec = null;
  else if (value.length <= 100_000) dec = decodeOnly(value);
  else {
    try { dec = await localJob<ReturnType<typeof decodeOnly>>({ job: 'decode-only', value }, 'resp'); } catch { if (seq !== respSeq) return; dec = decodeOnly(value); }
    if (seq !== respSeq) return;
  }
  if (dec) {
    lines.push(provHead('ok', '加密方式' + (info.encoded[0].path !== '(正文)' ? '（' + info.encoded[0].path + '）' : ''), '没有加密，只是编码（' + dec.steps.join(' → ') + '之后就是读得通的文本）'));
    lines.push(bodyBlock(dec.text, { plain: true }));
    let json: unknown;
    try { json = JSON.parse(dec.text); } catch { json = undefined; }
    lines.push(...pairLines(dec.text, json, '：本地解码的与页面一致').lines);
    finish(true);
    return;
  }
  enc = true;
  ensureRecBar(out);
  rec = await findDecryptCall(value, r, { others: rest }, alive);
  if (!alive()) return;
  /** 记录到的那次解密调用返回的明文（页面自己的解密函数这次算出来的） */
  let recPlain: { text: string; json?: unknown; label: string } | null = null;
  if (rec) {
    const { c, arg } = rec;
    // 这次调用里记录到的别的参数当密钥：密钥是调用时才算出来的也在这里
    const sources: SecretSource[] = c.args.filter((a) => a !== arg && (a.s ?? a.h ?? '').length >= 1 && (a.s ?? a.h ?? '').length <= 4096)
      .map((a) => (a.s !== undefined ? { from: '记录到的变量 ' + a.name, text: a.s, near: true } : { from: '记录到的变量 ' + a.name, bytes: (a.h!.match(/../g) ?? []).map((x) => parseInt(x, 16)), near: true }));
    if (sources.length) {
      progress('正在用记录到的那次解密调用的参数当密钥，在本地按标准算法解…');
      const cr = await localTry<CipherResult>({ job: 'cipher', value, sources, maxMs: 2000 }, 'resp', '返回数据解密：用记录到的参数解密出错');
      if (seq !== respSeq) return;
      if (cr?.hit && !cr.hit.ivUnknown) { await showLocal({ hit: cr.hit, site: null, used: [], kind: 'decrypt', siteCount: 0, literals: 0, live: 0, keys: 0, tried: 0, notes: [], direct: null }); return; }
    }
    // 2026-12-05 ccprec：它返回的就是明文（记录时读到的返回值），算法是页面自己写的也不要紧
    const rs = c.ret?.s;
    const rd = typeof rs === 'string' ? readablePlain(rs, value) : null;
    if (rs !== undefined && rd?.readable) recPlain = { text: rs, json: rd.json, label: c.label };
  }
  // 密钥是收到返回内容之后页面才算出来的（jianyu360：RSA 私钥解出 AES 的密钥）：记录到的调用里出现过的值逐个当密钥试
  if (cryptoCalls.length) {
    progress('正在用发这次请求之后记录到的调用里的值当密钥，在本地按标准算法解…');
    recKey = await recordedKeyDecrypt(value, r, () => seq === respSeq);
    if (seq !== respSeq) return;
    if (recKey) {
      await showLocal({ hit: recKey.hit, site: null, used: [], kind: 'decrypt', siteCount: 0, literals: 0, live: 0, keys: 0, tried: 0, notes: [], direct: null });
      return;
    }
  }
  const local = await localDecrypt(value, [...near.slice(0, 6), ...others], localSeen, () => seq === respSeq, progress);
  if (seq !== respSeq || !local) return;
  if (local.hit && !local.hit.ivUnknown) { await showLocal(local); return; }
  if (recPlain) {
    lines.push(provHead('ok', '明文', '', { hint: '记录到的这次解密调用（' + recPlain.label + '）返回的' }));
    lines.push(bodyBlock(plainTextOf(recPlain.text, recPlain.json), { plain: true }));
    lines.push(provHead('warn', '加密方式', '不确定'), whyUnsure('上面的明文是页面自己的解密函数这次返回的，由此看不出它用的是什么算法'), provEvidence(localNote([local]), { hide: true }));
    const place = await recPlace();
    if (!alive() || !place) return;
    lines.push(...place, ...pairLines(recPlain.text, recPlain.json, '').lines);
    finish(false);
    return;
  }
  progress('正在找页面里的解密函数…');
  const cands = await decryptCandsIn(near, others, 'resp', () => seq === respSeq, progress);
  if (seq !== respSeq || !cands) return;
  // 调用栈上的脚本这时有了还原视图（混淆掉的名字、字符串已经解码）：在还原后的代码里再找一次解密调用，再在本地试一次
  const more = await localDecrypt(value, near.slice(0, 6), localSeen, () => seq === respSeq, progress);
  if (seq !== respSeq || !more) return;
  if (more.hit && !more.hit.ivUnknown) { await showLocal(more); return; }
  const locals = [local, more];
  // 算法、密钥确定了但 IV 没找到的（明文少开头的一个分组）：页面里的函数也解不出时用它
  const partial = locals.find((l) => l.hit) ?? null;
  const direct = local.direct ?? more.direct;
  if (cands.length === 0 && !direct) {
    if (partial) { await showLocal(partial); return; }
    finish(false, provHead('warn', '加密方式', '不确定'), provEvidence('没解出来。' + localNote(locals) + '。在调用栈上的脚本和当前脚本里也没找到解密函数（名字像 decrypt / decode，或里面调用了 AES.decrypt 一类的函数）', { hide: true }),
      provEvidence('可以在处理返回内容的地方下断点，看是哪个函数把它变成明文的'));
    return;
  }
  // 对最长的那一段逐个试（最多 16 个候选），第一个解出明文的为准
  if (value.length > 512 * 1024) {
    if (partial) { await showLocal(partial); return; }
    finish(false, provLine('warn', '加密的部分太大（超过 512 KB），不在页面里试。' + localNote(locals)));
    return;
  }
  const tries: string[] = [];
  let hit: CandHit | null = null;
  // 解密调用所在的函数：按定义位置找到页面里的函数对象后直接只读调用过了（闭包里的函数从全局取不到，这样才够得着）
  if (direct && direct.at.site.fn) {
    const { u, site } = direct.at;
    const fn = site.fn!;
    const v = direct.out;
    const plain = typeof v === 'string' ? v : JSON.stringify(v);
    const rd = readablePlain(plain, value);
    const o = u.restored ? mapRange(restoredPosOf.get(u.sc)!, 'gen-to-input', fn.start, fn.end, u.sc.source) : { start: fn.start, end: fn.end };
    if (rd.readable && o) {
      hit = { sc: u.sc, c: { label: fn.label, at: fn.start, start: fn.start, end: fn.end, why: '里面调用了 ' + site.callee, rank: 1, params: fn.params }, o, ...(u.restored ? { rStart: fn.start } : {}), out: JSON.stringify(v), plain, json: typeof v === 'string' ? rd.json : v, where: '按定义位置找到页面里的这个函数', ref: fn.label, source: 'page', args: decryptArgs(value, bin ? 'ArrayBuffer' : null) };
    } else tries.push(fn.label + '：解出来的不像明文');
  }
  if (!hit) {
    const got = await tryDecryptCands(value, cands, 'resp', () => seq === respSeq, progress);
    if (seq !== respSeq || !got) return;
    hit = got.hit;
    tries.push(...got.tries);
  }
  if (!hit) {
    if (partial) { await showLocal(partial); return; }
    const place = rec ? await recPlace() : [recordHintLine()];
    if (!alive() || !place) return;
    finish(false, provHead('warn', '加密方式', '不确定'), provEvidence('没解出来。' + localNote(locals) + '。页面里的函数试了 ' + Math.min(cands.length, 16) + ' 个候选，都没解出明文：' + tries.slice(0, 6).join('；'), { hide: true }), ...place);
    return;
  }
  const h = hit as NonNullable<typeof hit>;
  lines.push(provHead('ok', '明文', '', { hint: candHitHint(h, info.encoded[0].path === '(正文)' ? '返回内容' : info.encoded[0].path) }));
  lines.push(bodyBlock(plainTextOf(h.plain, h.json), { plain: true }));
  // 加密方式：明文是页面自己的函数算出来的，这说明不了它用的是什么算法。本地确定了算法和密钥（只差 IV）的照实写，否则写不确定
  if (partial) {
    const det = localHitLines(partial, info.encoded[0].path);
    if (!(await withParamOrigins(partial.hit!, det, r, '返回内容 ' + info.encoded[0].path, () => seq === respSeq))) return;
    lines.push(...det);
  }
  else lines.push(provHead('warn', '加密方式', '不确定'), whyUnsure('上面的明文是页面自己的函数算出来的，由此看不出它用的是什么算法'), provEvidence(localNote(locals), { hide: true }));
  const place = rec ? await recPlace() : await codePlaceRows({ sc: h.sc, code: h.sc.source, restored: false }, { start: h.o.start, end: h.o.end, fn: h.c.label }, '解密', 'resp', () => seq === respSeq, false);
  if (seq !== respSeq || !place) return;
  lines.push(...place);
  if (!rec) lines.push(recordHintLine());
  // 与断点时的值配对（页面在断点时算出的明文：沙箱算的结果由它核对）
  const pairs = pairLines(h.plain, h.json, h.source === 'sandbox' ? '：沙箱解出的与页面一致' : '');
  lines.push(...pairs.lines);
  const paired = pairs.paired;
  const btn = document.createElement('button');
  btn.className = 'btn btn-sm';
  btn.textContent = '导出解密函数';
  btn.title = '导出 ' + h.ref + ' 和它依赖的代码；用这次的返回内容和页面解出的明文核对';
  btn.addEventListener('click', () => {
    void (async () => {
      // 候选是在原文里找到的（这个脚本还没有还原视图）：先生成，再按位置映射找到还原后代码里的这个函数
      if (typeof h.sc.recovered !== 'string') {
        setStatus('正在生成 ' + shortUrl(h.sc.url) + ' 的还原视图…');
        try { await refreshRestoredView(h.sc); } catch (err: any) { setStatus('生成还原视图失败：' + String(err?.message ?? err)); return; }
      }
      const pm = restoredPosOf.get(h.sc);
      const rs = h.rStart ?? (pm && typeof h.sc.recovered === 'string' ? mapRange(pm, 'input-to-gen', h.o.start, h.o.start + 1, h.sc.recovered)?.start : undefined);
      if (rs === undefined || typeof h.sc.recovered !== 'string') { setStatus('在还原后代码里找不到这个函数'); return; }
      void exportFunctionAt(h.sc, rs + 1, { args: h.args, expected: h.out, source: h.source === 'page' ? 'page' : paired ? 'pause' : 'sandbox', ...(paired ? { note: paired } : {}) });
    })();
  });
  lines.push(btn);
  if (tries.length) lines.push(provLine('info', '其他候选：' + tries.slice(0, 6).join('；')));
  finish(false);
}

/** 详情里跟着 Cookie 变的几块：「加密字段」那一节（fields）；带上的 HttpOnly 的 Cookie、瑞数或挑战页（extra）。next：它们后面的「返回内容」 */
let detailParts: { r: NetworkRequestInfo; fields: HTMLElement; extra: HTMLElement[]; next: HTMLElement } | null = null;
function cookieParts(r: NetworkRequestInfo): HTMLElement[] {
  const kids: HTMLElement[] = [];
  // 2026-12-06（公安部 app.mps.gov.cn 的 JSONP、瑞数的 412 挑战页）：带上的 HttpOnly 的 Cookie 不当字段列（2026-12-04 用户只要页面能算的），
  // 在这里写一行：它们只能由服务器用 Set-Cookie 设，页面脚本读不到也改不了；见到了设它的响应就写是哪个
  if (r.httpOnlyCookies?.length) {
    const names = r.httpOnlyCookies.slice(0, 12).map((n) => { const by = cookieSetBy(n); const last = by[by.length - 1]; return n + (last ? '（' + shortUrl(last.url) + ' 的响应设的，' + cookieLifeText(last) + '）' : ''); });
    kids.push(provLine('info', '另外带了 ' + r.httpOnlyCookies.length + ' 个 HttpOnly 的 Cookie：' + names.join('、') + (r.httpOnlyCookies.length > 12 ? ' 等' : '')
      + '。HttpOnly 的 Cookie 只能由服务器用 Set-Cookie 设，页面脚本读不到也改不了，不是页面算出来的'));
  }
  // 2026-12-06 华能电商：认出是瑞数时，把这次看到的各层写成一节
  const river = riverSection(r);
  if (river) kids.push(river);
  else {
    // 2026-12-06 同花顺：挑战页之后重新打开的文档，写挑战页（瑞数那一节已经写了的不再写）
    const chal = challengeSection(r);
    if (chal) kids.push(chal);
  }
  return kids;
}
/**
 * 选中的这个请求的 Cookie 晚到了（要先发 CORS 预检的，等预检回来才有）：只重画跟着 Cookie 变的几块，别的不动；点开着的字段照样开着，
 * 重新分析一遍（Cookie 的值也是拼签名的材料，前面那一遍没有它）。
 * 2026-12-16 携程实测：点开 signature 以后 0.3 秒 Cookie 才到。原来整个详情重画，点开的字段没有了，分析还在往拿掉的那一块里写：
 * 面板上什么都不出来，要再点一次（和有没有在记录加密调用无关）
 */
function cookiesCameLate(r: NetworkRequestInfo): void {
  const was = detailParts;
  // 看着的是同一串重定向里的另一次：和它无关
  if (was?.r !== r) return;
  const chips = (box: HTMLElement, of?: string): HTMLElement[] => Array.from(box.querySelectorAll<HTMLElement>('.req-field')).filter((b) => of === undefined || b.dataset.field === of);
  // 同名的有几个时，按是第几个认
  const open = chips(was.fields).find((b) => b.classList.contains('active')), nth = open ? chips(was.fields, open.dataset.field).indexOf(open) : -1;
  const unfolded = !!was.fields.querySelector('.req-group.plain');
  const fields = renderRequestFields(r), extra = cookieParts(r);
  was.fields.replaceWith(fields);
  for (const x of was.extra) x.remove();
  was.next.before(...extra);
  detailParts = { ...was, fields, extra };
  const again = (): HTMLElement | undefined => (open ? chips(fields, open.dataset.field)[nth] : undefined);
  // 「其余明文字段」原来展开着的照样展开；点开的字段收在里面的也展开
  if (unfolded || (open && !again())) fields.querySelector<HTMLElement>('.req-more')?.click();
  again()?.click();
}

function renderRequestDetail(r: NetworkRequestInfo): void {
  if (!reqDetailEl) return;
  const kids: HTMLElement[] = [];
  const head = document.createElement('div');
  head.className = 'req-head';
  const mb = document.createElement('span');
  mb.className = 'req-badge method m-' + r.method.toLowerCase();
  mb.textContent = r.method;
  head.appendChild(mb);
  if (reqTypeLabel(r.type, r.mimeType)) { const k = document.createElement('span'); k.className = 'req-badge kind'; k.textContent = reqTypeLabel(r.type, r.mimeType); head.appendChild(k); }
  const hu = document.createElement('span');
  hu.className = 'req-head-url';
  hu.textContent = r.url;
  head.appendChild(hu);
  if (r.status) { const st = document.createElement('span'); st.className = 'req-badge status s' + String(r.status)[0]; st.textContent = String(r.status); head.appendChild(st); }
  kids.push(head);
  // 2026-12-06 同花顺：翻回看过的一页（max-age=60 之内），浏览器直接拿缓存里的返回：请求没发出去，所以字段里没有 Cookie
  if (r.cached) kids.push(provLine('warn', '这次的返回是浏览器缓存里的：请求没有发到服务器，也没带 Cookie' + (callRec.active ? '' : '。记录加密调用时浏览器不用缓存，那时让页面再发的请求会真的发出去')));
  // 2026-12-02 路线第 2 项：请求里的字段，点一个看是哪里写的
  const fields = renderRequestFields(r);
  kids.push(fields);
  const extra = cookieParts(r);
  kids.push(...extra);
  // 2026-12-03 路线第 8 项：返回内容，看不懂时用页面里的解密函数解一次
  const response = renderResponseSection(r);
  kids.push(response);
  detailParts = { r, fields, extra, next: response };
  const stack = reqSection('调用栈', '点一帧在还原后代码里定位；「Sources」在源代码面板里打开这一行，在那里下断点，下次发这个请求时停下，插件会解码那个函数', r.frames.length || undefined);
  kids.push(stack.box);
  // 重定向之后浏览器跟着发的：调用栈是重定向之前那一次的
  const redirFrom = redirectOf.get(r);
  if (redirFrom && r.redirectFrom) stack.body.appendChild(provLine('info', '服务器把 ' + shortReqUrl(redirFrom.url) + ' 重定向（' + r.redirectFrom.status + '）到这里，这一次是浏览器跟着发的' + (r.frames.length ? '：下面是重定向之前那一次的调用栈' : '')));
  if (r.frames.length === 0) {
    stack.body.appendChild(provLine('info muted', '没有调用栈：不是页面脚本发出的，或在点「连接」之前就发出了'));
    reqDetailEl.replaceChildren(...kids);
    return;
  }
  const stackKids: HTMLElement[] = [];
  const biz = r.frames.findIndex((fr) => !!fr.url && !LIB_URL.test(fr.url));
  r.frames.forEach((fr, i) => {
    if (fr.async) {
      const a = document.createElement('div');
      a.className = 'req-async';
      a.textContent = '—— 异步（' + fr.async + '）之前 ——';
      stackKids.push(a);
    }
    const row = document.createElement('div');
    row.className = 'req-frame';
    const tags: [string, string][] = [];
    if (i === 0) tags.push(['发出请求', 'req-tag']);
    if (i === biz) tags.push(['业务代码', 'req-tag']);
    if (fr.url && LIB_URL.test(fr.url)) tags.push(['库', 'req-tag lib']);
    for (const [t, c] of tags) { const sp = document.createElement('span'); sp.className = c; sp.textContent = t; row.appendChild(sp); }
    const fn = document.createElement('span');
    fn.className = 'req-fn';
    fn.textContent = fr.functionName || '(匿名)';
    const loc = document.createElement('span');
    loc.className = 'req-loc';
    loc.textContent = (fr.url ? shortUrl(fr.url) : 'VM' + fr.scriptId) + ':' + (fr.lineNumber + 1) + ':' + (fr.columnNumber + 1);
    loc.title = fr.url;
    row.append(fn, loc);
    row.title = '在还原后代码里定位这一行';
    row.addEventListener('click', () => {
      void jumpToFunction({ scriptId: fr.scriptId, lineNumber: fr.lineNumber, columnNumber: fr.columnNumber }, true).then((why) => {
        if (why) { setStatus('定位请求的调用栈：' + why); rtLog('info', '定位请求的调用栈：' + why); }
      });
    });
    if (fr.url) {
      const src = document.createElement('button');
      src.className = 'btn btn-sm req-src';
      src.textContent = 'Sources';
      src.title = '在 DevTools 的源代码面板里打开这一行（在那里下断点）';
      src.addEventListener('click', (e) => {
        e.stopPropagation();
        chrome.devtools.panels.openResource(fr.url, fr.lineNumber, fr.columnNumber, () => setStatus('已在「源代码」面板打开 ' + shortUrl(fr.url) + ':' + (fr.lineNumber + 1) + '，可以在这里下断点'));
      });
      row.appendChild(src);
    }
    stackKids.push(row);
  });
  stack.body.append(...stackKids);
  reqDetailEl.replaceChildren(...kids);
}

function clearPauseRows(): void {
  for (const pre of [codeOriginal, codeRecovered]) {
    pre.querySelectorAll('.code-row.pause-line').forEach((r) => r.classList.remove('pause-line'));
    refreshGutterMarks(pre);
  }
}

/** 标出某一栏的第 lineIdx 行；scroll 时把它滚到这一栏的中间 */
function markPauseRow(pre: HTMLPreElement, lineIdx: number, scroll: boolean | 'soft'): boolean {
  if (lineIdx < 0) return false;
  revealLine(pre, lineIdx);
  const row = paneRow(pre, lineIdx);
  if (!row) return false;
  row.classList.add('pause-line');
  refreshGutterMarks(pre);
  if (scroll) scrollToPauseRow(pre, scroll === 'soft');
  return true;
}

/**
 * 待滚到断点行的栏。断点命中时 DevTools 会切到「源代码」面板，本面板被隐藏（代码栏高度为 0），
 * 这时滚动无效；栏重新显示时 Chrome 还会把滚动位置清零。所以隐藏时只记下，重新显示时再滚（见下方 ResizeObserver）。
 */
const pendingPauseScroll = new Set<HTMLPreElement>();
/**
 * 2026-11-29（DeepSeek 复核 U 行发现）：暂停时面板被隐藏（DevTools 切到了 Sources），两栏高度为 0，滚动挂起等显示出来再做。
 * 只靠尺寸监听器不够：面板隐藏期间整个页面不渲染，监听器从没观察到高度 0，切回来时高度与隐藏前相同，它不会回调，挂起的滚动就一直不做。
 * 这里另外排一个下一帧回调：隐藏期间浏览器不执行它，面板一显示就执行，此时高度已恢复，再滚到断点行
 */
let visibleWait = 0;
function waitPanelVisible(): void {
  if (visibleWait) return;
  const tick = (): void => {
    visibleWait = 0;
    pauseLog('visible-wait tick: pending=' + pendingPauseScroll.size + ' Lh=' + codeOriginal.clientHeight);
    if (pendingPauseScroll.size === 0) return;
    let still = false;
    // 整个面板都看不见才接着等。另一栏看得见时，这一栏是被布局收起来的（单栏切到了另一栏、源码布局没有原始代码栏）：
    // 它显示出来时尺寸监听器会滚，不用每一帧都来看
    const panelHidden = codeOriginal.clientHeight === 0 && codeRecovered.clientHeight === 0;
    for (const pre of [...pendingPauseScroll]) {
      if (pre.clientHeight > 0) { pauseLog(paneName(pre) + ' visible again → scroll'); scrollToPauseRow(pre); } else if (panelHidden) still = true;
    }
    if (still) visibleWait = requestAnimationFrame(tick);
  };
  visibleWait = requestAnimationFrame(tick);
  pauseLog('visible-wait scheduled');
}

/** 把这一栏里已标出的断点行滚到中间；栏不可见时记为待滚动 */
/** 断点跳转的诊断记录（只读，供验收与排查；最多 60 条） */
const pauseDebug: string[] = [];
function pauseLog(msg: string): void {
  pauseDebug.push(Math.round(performance.now()) + ' ' + msg);
  if (pauseDebug.length > 60) pauseDebug.shift();
}
const paneName = (pre: HTMLElement): string => (pre === codeOriginal ? 'L' : 'R');

/**
 * 这次暂停里每一栏上一次由插件滚到断点行之后停在哪。2026-12-05 起断点行一暂停就标出、跳过去，分析和右栏重算在后面做：
 * 用户这期间自己滚开去看别处时，之后的重新标记（右栏重算、分析结束）不再把画面拉回断点行（soft）
 */
let pauseSeq = 0;
const pauseScrolled = new Map<HTMLPreElement, { seq: number; top: number }>();

function scrollToPauseRow(pre: HTMLPreElement, soft = false): void {
  const row = pre.querySelector<HTMLElement>('tr.code-row.pause-line');
  if (!row) { pauseLog(paneName(pre) + ' scroll: no marked row'); return; }
  if (pre.clientHeight === 0) { pendingPauseScroll.add(pre); pauseLog(paneName(pre) + ' scroll: hidden → pending'); waitPanelVisible(); return; }
  pendingPauseScroll.delete(pre);
  const last = pauseScrolled.get(pre);
  if (soft && last && last.seq === pauseSeq && Math.abs(pre.scrollTop - last.top) > 4) { pauseLog(paneName(pre) + ' scroll: user moved away → keep'); return; }
  scrollRowToCenter(pre, row);
  pauseScrolled.set(pre, { seq: pauseSeq, top: pre.scrollTop });
}

/** 把某一行滚到这一栏中间（滚动期间暂停两栏同步） */
function scrollRowToCenter(pre: HTMLPreElement, row: HTMLElement): void {
  const panels = document.getElementById('code-panels');
  if (panels) panels.dataset.syncHold = '1';
  const pr = pre.getBoundingClientRect();
  const rr = row.getBoundingClientRect();
  const before = pre.scrollTop;
  pre.scrollTop += (rr.top - pr.top) - (pre.clientHeight - rr.height) / 2;
  pre.scrollLeft = 0;
  pauseLog(paneName(pre) + ' scroll: h=' + pre.clientHeight + ' rowTop=' + Math.round(rr.top - pr.top) + ' rowH=' + Math.round(rr.height) + ' ' + Math.round(before) + '→' + Math.round(pre.scrollTop));
  // 两栏各自的滚动事件在下一帧派发，之后再恢复同步滚动
  if (panels) requestAnimationFrame(() => requestAnimationFrame(() => { delete panels.dataset.syncHold; }));
}

const pauseResizeObserver = new ResizeObserver((entries) => {
  for (const e of entries) {
    const pre = e.target as HTMLPreElement;
    pauseLog(paneName(pre) + ' resize: h=' + pre.clientHeight + ' pending=' + pendingPauseScroll.has(pre) + ' mark=' + !!pauseMark + ' top=' + Math.round(pre.scrollTop));
    if (!pauseMark) { pendingPauseScroll.delete(pre); continue; }
    // 隐藏（面板切走、窄屏标签页切换）：显示回来时 Chrome 会把滚动位置清零，到时重新滚
    if (pre.clientHeight === 0) { if (pre.querySelector('tr.code-row.pause-line')) pendingPauseScroll.add(pre); continue; }
    if (pendingPauseScroll.has(pre)) scrollToPauseRow(pre);
  }
});
pauseResizeObserver.observe(codeOriginal);
pauseResizeObserver.observe(codeRecovered);

/** 当前显示的脚本若是断点所在脚本：在两栏标出断点行（scroll 时同时滚过去）。返回两栏各自是否标出 */
function applyPauseMark(script: Script | null, scroll: boolean | 'soft'): { original: boolean; recovered: boolean } {
  clearPauseRows();
  markBreakpointRows(script);
  const none = { original: false, recovered: false };
  if (!pauseMark || !script || script !== activeScript || !isPauseScript(script)) return none;
  const offset = pauseMark.offset;
  // 左栏：格式化后的代码按行映射找；还显示原文时直接按原文行号
  const s: any = script;
  let leftLine = -1;
  if (s._formatted) leftLine = lineForOffset(s._formattedOrigins, offset);
  else leftLine = lineForOffset(lineStartOffsets(script.source), offset);
  const rightLine = typeof script.recovered === 'string' ? lineForOffset(s._recoveredOrigins, offset) : -1;
  const marked = { original: markPauseRow(codeOriginal, leftLine, scroll), recovered: markPauseRow(codeRecovered, rightLine, scroll) };
  decorateInline();
  return marked;
}

/** 断点命中并分析完后调用：把帧位置（资源坐标）换成原文偏移，两栏跳过去 */
/** early：刚收到暂停时先标一次（分析完还会再来一次，说明的话留到那时再写） */
function revealPause(frame: { scriptId: string; location: { lineNumber: number; columnNumber: number } }, early = false): void {
  const script = discoveredScripts.get(frame.scriptId);
  if (!script || !script.source) { pauseMark = null; clearPauseRows(); return; }
  // 内联脚本的帧位置相对整个文档：减去脚本起点
  const sl = script.startLine ?? 0;
  const sc = script.startColumn ?? 0;
  const line = frame.location.lineNumber - sl;
  const col = frame.location.lineNumber === sl ? frame.location.columnNumber - sc : frame.location.columnNumber;
  const starts = lineStartOffsets(script.source);
  if (line < 0 || line >= starts.length || col < 0) { pauseMark = null; clearPauseRows(); return; }
  pauseMark = { url: script.url, source: script.source, offset: starts[line] + col };
  updateBackToPause();
  pauseLog('reveal: Lh=' + codeOriginal.clientHeight + ' Rh=' + codeRecovered.clientHeight);
  // 搜索框开着时（用户正在看搜索结果）：只标出断点行，不自动跳过去，以免分析结束的那一刻把画面从搜索结果拉走
  const searching = !!document.querySelector('.code-panel.searching');
  const r = applyPauseMark(activeScript, searching ? false : early ? true : 'soft');
  if (early) return;
  if (searching) rtLog('info', '搜索框开着：断点行已标出，没有自动跳转（关掉搜索框后可在 Sources 里继续操作）');
  if (!isPauseScript(activeScript)) rtLog('info', '断点所在脚本不是当前选中的脚本，未跳转（选中它后会自动标出断点行）');
  else if (!r.original || !r.recovered) rtLog('info', '断点行：' + (r.original ? '' : '左栏未能定位；') + (r.recovered ? '' : '右栏未能定位（还没有还原视图或这一行没有对应位置）'));
}

/** 超过这个规模的代码不加语法高亮（真实归档还原后约 9 千行、37 万字符，在范围内） */
/** 每一栏的渲染序号：后台上色发现这一栏已经重新渲染过就停下 */
const renderSeqOf = new WeakMap<HTMLElement, number>();

/**
 * 后台任务给用户的操作让路（2026-12-04 用户：「刚分析完的话滚动代码、调整宽度等会卡，过一会就好了」）。
 * 实测 3.4 MB 的脚本：后台上色原来一片 30ms、一片接一片地占着主线程十几秒，这期间滚动、拖动分隔条都要等它。现在：
 *   - 用户操作（滚轮、滚动、按下、拖动、按键）后 BG_QUIET_MS 内不干活；
 *   - 每片最多 BG_SLICE_MS，有输入在排队就提前让出；片与片之间等浏览器空闲（requestIdleCallback）；
 *   - 面板不在屏幕上（用户在 Sources 里）时没有操作要让，按 30ms 一片连着做。
 */
const BG_QUIET_MS = 250;
const BG_SLICE_MS = 10;
let lastUserInput = 0;
{
  const mark = (): void => { lastUserInput = performance.now(); };
  for (const type of ['wheel', 'scroll', 'pointerdown', 'keydown', 'touchmove']) window.addEventListener(type, mark, { capture: true, passive: true });
  // 拖动（调整栏宽、拖选文字）：按着键移动才算；鼠标只是移过不算
  window.addEventListener('pointermove', (e) => { if ((e as PointerEvent).buttons) mark(); }, { capture: true, passive: true });
}
/** step 做一小步，返回 false 表示全部做完；alive 返回 false 就停；onScreen 说这一栏现在看不看得见 */
function runInBackground(onScreen: () => boolean, alive: () => boolean, step: () => boolean): void {
  const inputPending = (): boolean => {
    try { return !!(navigator as any).scheduling?.isInputPending?.({ includeContinuous: true }); } catch { return false; }
  };
  const tick = (): void => {
    if (!alive()) return;
    const vis = onScreen();
    if (vis) {
      const quiet = performance.now() - lastUserInput;
      if (quiet < BG_QUIET_MS) { setTimeout(tick, BG_QUIET_MS - quiet + 20); return; }
    }
    const t0 = performance.now();
    const budget = vis ? BG_SLICE_MS : 30;
    let more = true;
    while (more && performance.now() - t0 < budget && !(vis && inputPending())) more = step();
    if (!more) return;
    if (vis && typeof requestIdleCallback === 'function') requestIdleCallback(tick, { timeout: 500 });
    else setTimeout(tick, 0);
  };
  setTimeout(tick, 0);
}

/**
 * 大文件后台分批上色（2026-11-30）：先按块（CODE_CHUNK_ROWS 行）从头到尾算出带颜色的 HTML（高亮有跨行状态，必须按顺序算），
 * 再把每块的代码格换成带颜色的写法（只换 td 里面，行与格子元素不变；文字逐字不变），离当前可见区最近的块先换（滚动后跟着变）。
 * 换完后重新标出依赖文字节点的高亮：打开着的搜索、沙箱值的虚线。期间这一栏重新渲染了就作废。
 * 让路规则见 runInBackground。
 *
 * 2026-12-04 实测（3.4 MB、两栏各 8.4 万行）：原来这一步自己占 12～16 秒。大头不是换 HTML，而是循环里用了「活的」元素集合
 * （getElementsByClassName）：每改一行，集合就作废，下一次按下标取要从头再数一遍——块越靠后数得越多。改成开始时取一次静态快照。
 */
function highlightLater(pre: HTMLPreElement, lines: string[], seq: number): void {
  const live = (): boolean => renderSeqOf.get(pre) === seq && pre.isConnected;
  const nChunks = Math.ceil(lines.length / CODE_CHUNK_ROWS);
  // 2026-12-05 渐进渲染的栏（见 ChunkFiller）：算好的颜色放进 filler.colored，还没填上的块填的时候直接用带颜色的写法（不用先填无色的再换）
  const f = fillers.get(pre);
  const filler = f && f.seq === seq ? f : null;
  const html: (string[] | undefined)[] = filler ? filler.colored : new Array(nChunks);
  const hasColor = filler ? filler.hasColor : new Uint8Array(nChunks);
  let state = HIGHLIGHT_START;
  // 每块开头的状态都有了：填的时候直接带颜色（fillChunk），不用先从头算一遍
  let c = filler?.states ? nChunks : 0;
  /** 各块的元素（静态快照）；算完颜色后取 */
  let chunkEls: Element[] | null = null;
  let rowH = 20;
  /** 当前滚动位置：在滚动事件里记（上色的片里不读，免得逼浏览器当场排版） */
  let top = 0;
  const onScroll = (): void => { top = pre.scrollTop; };
  const done = new Uint8Array(nChunks);
  let left = nChunks;
  /** 离当前可见区最近、还没上色的块 */
  const nearest = (): number => {
    const here = Math.max(0, Math.min(nChunks - 1, Math.floor(top / rowH / CODE_CHUNK_ROWS)));
    for (let d = 0; d < nChunks; d++) {
      if (here - d >= 0 && !done[here - d]) return here - d;
      if (here + d < nChunks && !done[here + d]) return here + d;
    }
    return -1;
  };
  const finish = (): void => {
    pre.removeEventListener('scroll', onScroll);
    refreshTextMarks(pre);
  };
  const step = (): boolean => {
    if (c < nChunks) {
      const r = highlightLinesFrom(lines.slice(c * CODE_CHUNK_ROWS, (c + 1) * CODE_CHUNK_ROWS), state);
      html[c] = r.html;
      state = r.state;
      c++;
      return true;
    }
    if (!chunkEls) {
      chunkEls = filler ? filler.chunks : Array.from(pre.getElementsByClassName('code-chunk'));
      rowH = (pre.querySelector('tr.code-row') as HTMLElement | null)?.offsetHeight || 20;
      top = pre.scrollTop;
      pre.addEventListener('scroll', onScroll, { passive: true });
    }
    const ci = left > 0 ? nearest() : -1;
    if (ci < 0) { finish(); return false; }
    done[ci] = 1;
    left--;
    if (filler && !filler.filled[ci]) {
      // 渐进渲染还没填上的块：直接用带颜色的写法填
      fillChunk(pre, filler, ci);
    } else if (!hasColor[ci]) {
      const h = html[ci];
      const tds = chunkEls[ci]?.querySelectorAll('.line-code');
      if (tds && h) {
        for (let j = 0; j < tds.length && j < h.length; j++) {
          const td = tds[j] as HTMLElement;
          td.innerHTML = h[j];
          if (td.hasAttribute('data-inline')) placeInlineMarker(td);
        }
        addWordMarks(chunkEls[ci]);
      }
      hasColor[ci] = 1;
    }
    html[ci] = undefined; // 用完就放掉，不一直占着内存
    if (left === 0) { finish(); return false; }
    return true;
  };
  runInBackground(
    () => pre.clientHeight > 0,
    () => { if (live()) return true; pre.removeEventListener('scroll', onScroll); return false; },
    step,
  );
}

/**
 * 后台上色做完（大文件渐进渲染的栏也就全部填上了）：重新标出依赖文字节点的高亮——打开着的搜索、沙箱值的虚线。
 * 双击选中的词是每换一块就补标那一块（addWordMarks），这里不用整栏重标
 */
function refreshTextMarks(pre: HTMLPreElement): void {
  try {
    for (const [id, st] of Object.entries(searchStates)) {
      if (st.pre === pre && st.input.value && st.input.closest('.code-panel')?.classList.contains('searching')) doSearch(id, false);
    }
  } catch { /* 搜索状态尚未建立 */ }
  if (pre === codeRecovered && activeScript) markSandboxValues(activeScript);
}

/**
 * 2026-11-30 nhsa（3.4 MB）实测：content-visibility: auto 只跳过屏幕外的排版，样式仍按整栏几十万个元素计算，
 * 选脚本、还原时一次就要几百毫秒到一秒，面板卡住。超过这么多行的代码，屏幕外的块用 content-visibility: hidden（连样式都不算），
 * 进入可见区上下 2000px 时改成 auto，离开后再关上。占位高度不变，滚动位置不变。
 */
const CHUNK_WATCH_MIN_ROWS = 3000;
const chunkWatchers = new WeakMap<HTMLElement, IntersectionObserver>();
function watchChunks(pre: HTMLPreElement): void {
  chunkWatchers.get(pre)?.disconnect();
  const io = new IntersectionObserver((entries) => {
    const f = fillers.get(pre);
    for (const e of entries) {
      const el = e.target as HTMLElement;
      // 渐进渲染还没填上的块：靠近可见区就填上
      if (e.isIntersecting && f && el.classList.contains('ph')) {
        const ci = Number(el.dataset.c);
        if (f.chunks[ci] === el) fillChunk(pre, f, ci);
      }
      el.classList.toggle('cv-off', !e.isIntersecting);
      if (e.isIntersecting && !wordChunks.has(el)) addWordMarks(el);
    }
  }, { root: pre, rootMargin: '2000px 0px 2000px 0px' });
  for (const c of Array.from(pre.getElementsByClassName('code-chunk'))) io.observe(c);
  chunkWatchers.set(pre, io);
}
const HIGHLIGHT_MAX_CHARS = 2_000_000;

/**
 * 大文件渐进渲染（2026-12-05 用户：「请求这里，我点这里左边的代码栏有点卡」——点加密字段的写入位置，跳到 qcc 的 common.6dbf1496.js，两栏各 10.6 万行）。
 * 实测卡在两栏整份重画：每栏一次插入几十万个元素，各 0.4～0.6 秒，之后还要排版；开着无障碍时（输入法等程序会让 Chrome 打开）还要乘好几倍。
 * 超过 PROGRESSIVE_MIN_ROWS 行的代码先只插入空的块（按行数占位，与填上后一样高：滚动条和每一行的位置都不变），立刻填上第一块；
 * 靠近可见区的块由 watchChunks 马上填，其余由后台上色（highlightLater）由近到远直接用带颜色的写法填。全部填完后与整份渲染的结果相同。
 * 填之前就要用到某一行时（跳转、断点行、光标、两栏对齐、搜索）先填它所在的块（code-reading 的 paneRow）；
 * 折叠样式与行尾说明在填的时候补上（fillChunk）
 */
const PROGRESSIVE_MIN_ROWS = HIGHLIGHT_MAX_LINES;
interface ChunkFiller {
  /** 这一栏的渲染序号（renderSeqOf） */
  seq: number;
  lines: string[];
  gutterWidth: number;
  /** 各块元素，按块号 */
  chunks: HTMLElement[];
  filled: Uint8Array;
  /** 后台上色已经算好、还没用上的块（填的时候直接用） */
  colored: (string[] | undefined)[];
  /** 已经是带颜色写法的块 */
  hasColor: Uint8Array;
  /** 每块开头的高亮状态（Worker 算好的）：有它，填的时候直接带颜色，不用等前面的都算完 */
  states: Uint8Array | null;
}
const fillers = new WeakMap<HTMLElement, ChunkFiller>();

function codeRowHtml(i: number, gutterWidth: number, cell: string): string {
  return `<tr class="code-row" data-ln="${i}">` +
    `<td class="line-num">${String(i + 1).padStart(gutterWidth, ' ')}</td>` +
    `<td class="line-code">${cell}</td>` +
    `</tr>`;
}

/** 把第 ci 块的行填进去（已经填过、或这一栏已经重新渲染过就不做） */
function fillChunk(pre: HTMLPreElement, f: ChunkFiller, ci: number): void {
  if (f.filled[ci] || fillers.get(pre) !== f) return;
  const chunk = f.chunks[ci];
  if (!chunk || chunk.parentNode !== pre) return;
  const c = ci * CODE_CHUNK_ROWS;
  const n = Math.min(CODE_CHUNK_ROWS, f.lines.length - c);
  const col = f.colored[ci] ?? (f.states ? highlightLinesFrom(f.lines.slice(c, c + n), unpackState(f.states[ci])).html : undefined);
  let html = '<table class="code-table"><tbody>';
  for (let i = c; i < c + n; i++) html += codeRowHtml(i, f.gutterWidth, col ? col[i - c] : esc(f.lines[i]));
  chunk.innerHTML = html + '</tbody></table>';
  chunk.classList.remove('ph');
  f.filled[ci] = 1;
  if (col) { f.colored[ci] = undefined; f.hasColor[ci] = 1; }
  // 这一块的行补上折叠样式、行尾说明、双击选中的词（断点行、跳转行是先用 paneRow 填上再标的，不用补）
  chunkFilled(pre, ci);
  const dec = inlineDecorators.get(pre);
  if (dec) {
    const rows = (chunk.firstElementChild as HTMLTableElement).tBodies[0].rows;
    for (let k = 0; k < rows.length; k++) dec(rows[k]);
  }
  addWordMarks(chunk);
}

function renderCodeWithLineNumbers(pre: HTMLPreElement, code: string, fold?: { key: string; origins: number[] | null }, hl?: Uint8Array): void {
  // 重新渲染后旧的搜索高亮已不在页面上
  try { for (const st of Object.values(searchStates)) if (st.pre === pre) { st.matches = []; st.marks = []; st.current = -1; } } catch { /* 模块初始化期间 searchStates 尚未声明 */ }
  pauseLog(paneName(pre) + ' render: h=' + pre.clientHeight + ' top=' + Math.round(pre.scrollTop));
  const lines = code.split('\n');
  const gutterWidth = String(lines.length).length;
  // 语法高亮：只包标签、不改字符（textContent 与原行逐字相同）。超大的代码不加高亮：片段太多会让渲染、布局和搜索变卡
  // 2026-11-30 用户：「JS 文件代码的主题都没了（没有颜色）」。超大的代码先不带颜色显示，渲染完在后台分批上色（见 highlightLater）
  const small = lines.length <= HIGHLIGHT_MAX_LINES && code.length <= HIGHLIGHT_MAX_CHARS;
  const hlSeq = (renderSeqOf.get(pre) ?? 0) + 1;
  renderSeqOf.set(pre, hlSeq);
  // 这一栏原来的行尾说明作废（新内容由之后的 decorateInline 重新标）
  inlineDecorators.delete(pre);
  // 2026-11-29（性能第 2 项）：每 CODE_CHUNK_ROWS 行一块，每块外面一层 content-visibility: auto（见 panel-layout.css 的 .code-chunk）。
  // 屏幕外的块由浏览器跳过排版、绘制和命中测试。
  // 占位高度按行数给出（行高 1.6em），跳过的块与渲染出来时一样高，滚动条和每一行的位置都不变
  // 每块各自一张表，宽度只由自己的行决定，屏幕外的块也不计入可滚动宽度：在短行区域就无法横向滚动，
  // 上下滚过长短不一的区域时横向位置还会跳。所以每块的最小宽度设为全文最长一行的宽度（等宽字体按字符数算，制表符按 2 列），
  // 与不分块时整张表一样宽
  let maxCols = 0;
  for (const l of lines) {
    let cols = 0;
    for (let k = 0; k < l.length; k++) { const ch = l.charCodeAt(k); cols += ch === 9 ? 2 - (cols % 2) : ch > 0x2e7f ? 2 : 1; }
    if (cols > maxCols) maxCols = cols;
  }
  // 行号格：左右内边距 8 + 12 与 1px 右边框；代码格：左右内边距各 16
  pre.style.setProperty('--code-min-w', `calc(${gutterWidth}ch + 21px + ${maxCols}ch + 32px)`);
  const big = lines.length > CHUNK_WATCH_MIN_ROWS;
  if (lines.length > PROGRESSIVE_MIN_ROWS) {
    // 渐进渲染（见 ChunkFiller）：先只插入空的块，cv-off 与 ph 都是 content-visibility: hidden，高度按行数占位
    const nChunks = Math.ceil(lines.length / CODE_CHUNK_ROWS);
    let html = '';
    for (let ci = 0; ci < nChunks; ci++) {
      const n = Math.min(CODE_CHUNK_ROWS, lines.length - ci * CODE_CHUNK_ROWS);
      html += `<div class="code-chunk cv-off ph" data-c="${ci}" style="contain-intrinsic-block-size:auto calc(${n} * 1.6em)"></div>`;
    }
    pre.innerHTML = html;
    const chunks = Array.from(pre.children) as HTMLElement[];
    const f: ChunkFiller = { seq: hlSeq, lines, gutterWidth, chunks, filled: new Uint8Array(nChunks), colored: new Array(nChunks), hasColor: new Uint8Array(nChunks), states: hl?.length === nChunks ? hl : null };
    fillers.set(pre, f);
    watchChunks(pre);
    // R 行：作用域竖线、括号配对、只读光标都按这一栏显示的代码计算；按行号取行时先填它所在的块
    codeRendered(pre, code, fold, { chunks, per: CODE_CHUNK_ROWS, fill: (ci) => fillChunk(pre, f, ci) });
    // 第一块立刻填上（跳到别的脚本时等的是「这一栏有行了」；量行高也从第一行量起）
    fillChunk(pre, f, 0);
  } else {
    fillers.delete(pre);
    const hl = small ? highlightLines(lines) : lines.map(esc);
    let html = '';
    for (let c = 0; c < lines.length; c += CODE_CHUNK_ROWS) {
      const n = Math.min(CODE_CHUNK_ROWS, lines.length - c);
      // 2026-11-30：大文件的块先以 cv-off（content-visibility: hidden）插入，浏览器连样式都不算；靠近可见区时由 watchChunks 打开
      html += `<div class="code-chunk${big ? ' cv-off' : ''}" style="contain-intrinsic-block-size:auto calc(${n} * 1.6em)"><table class="code-table"><tbody>`;
      for (let i = c; i < c + n; i++) html += codeRowHtml(i, gutterWidth, hl[i]);
      html += '</tbody></table></div>';
    }
    pre.innerHTML = html;
    if (big) watchChunks(pre);
    // R 行：作用域竖线、括号配对、只读光标都按这一栏显示的代码计算
    codeRendered(pre, code, fold);
  }
  if (!small) highlightLater(pre, lines, hlSeq);
  // 2026-11-29 用户反馈「搜索完之后点一下代码，高亮就没了」：断点分析结束、左栏格式化完成等都会重新渲染代码栏，搜索高亮随之清掉。
  // 这一栏的搜索框还开着时，按原来的搜索词在后台重新标出（不跳到第一个匹配，不打断正在看的位置）
  try {
    for (const [id, st] of Object.entries(searchStates)) {
      if (st.pre === pre && st.input.value && st.input.closest('.code-panel')?.classList.contains('searching')) doSearch(id, false);
    }
  } catch { /* 模块初始化期间 searchStates 尚未声明 */ }
}

// ── 选中一个词时标出同名的地方 ──

// 选中一个词时，两栏里同一个词的其他出现处标成灰底（选中的那一处本身是黄色选区）。
// 用 CSS Custom Highlight，不改 DOM：以前把每处都包进 span，会拆掉选区所在的文本节点，也要在近万行里改 DOM
const WORD_HL = 'ob-word';
/**
 * 现在标着的词。2026-12-05：大文件渐进渲染之后才填上的块、后台上色换掉文字的块，只给这一块补上标记（addWordMarks）；
 * 不在上色结束时整栏重标（qcc 两栏各 10.6 万行，整栏重标一次要 0.4～0.6 秒）
 */
let wordShown: string | null = null;
/** 大文件里已经标过这个词的块。屏幕外的块（cv-off）先不标，靠近可见区时再标：单个字母在一栏里可能有几万处 */
let wordChunks = new WeakSet<Element>();

function clearSelHighlights(): void {
  wordShown = null;
  wordChunks = new WeakSet();
  (globalThis as any).CSS?.highlights?.delete(WORD_HL);
}

/** root 里 word 的每一处（前后不是标识符字符） */
function wordRangesIn(root: Node, word: string, out: AbstractRange[]): void {
  const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`(?<![a-zA-Z0-9_$])${escaped}(?![a-zA-Z0-9_$])`, 'g');
  // 同上：一个常见名字在两栏里可能出现上万次，用 StaticRange，不让之后每次 DOM 变动都去调整它们
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let tn = walker.nextNode() as Text | null; tn; tn = walker.nextNode() as Text | null) {
    const text = tn.data;
    if (text.indexOf(word) < 0) continue;
    re.lastIndex = 0;
    for (let m = re.exec(text); m; m = re.exec(text)) out.push(new StaticRange({ startContainer: tn, startOffset: m.index, endContainer: tn, endOffset: m.index + m[0].length }));
  }
}

function highlightWordInPre(pres: HTMLPreElement[], word: string): void {
  const reg = (globalThis as any).CSS?.highlights;
  const HighlightCtor = (globalThis as any).Highlight;
  if (!reg || !HighlightCtor) return;
  wordShown = word;
  const ranges: AbstractRange[] = [];
  for (const pre of pres) {
    const chunks = pre.getElementsByClassName('code-chunk');
    if (!chunks.length) { wordRangesIn(pre, word, ranges); continue; }
    for (const c of chunks) if (!c.classList.contains('cv-off')) { wordChunks.add(c); wordRangesIn(c, word, ranges); }
  }
  // 一处都没有也登记上：之后填上的块里有的话补进来
  const h = new HighlightCtor();
  for (const r of ranges) h.add(r);
  reg.set(WORD_HL, h);
}

/** 代码栏的一块刚填上、换了文字（上色）、或靠近了可见区：选中的词还标着时，这一块里的也标上 */
function addWordMarks(el: Element): void {
  if (!wordShown) return;
  const h = (globalThis as any).CSS?.highlights?.get(WORD_HL);
  if (!h) return;
  // 还在屏幕外的：等靠近可见区时再标（换了文字的，原来标的已经作废）
  if (el.classList.contains('cv-off')) { wordChunks.delete(el); return; }
  wordChunks.add(el);
  const ranges: AbstractRange[] = [];
  wordRangesIn(el, wordShown, ranges);
  for (const r of ranges) h.add(r);
}

/** 选中的是不是一个词。单个字符只认能当变量名的（2026-12-17 用户：选中 u，另一个 u 没有阴影）；标点、数字、单个汉字不标 */
function markableWord(word: string): boolean {
  return word.length > 0 && word.length <= 60 && !/\s/.test(word) && (word.length > 1 || /[A-Za-z_$]/.test(word));
}

// 监听选择变化
let selTimer: any = null;
document.addEventListener('selectionchange', () => {
  clearTimeout(selTimer);
  selTimer = setTimeout(() => {
    clearSelHighlights();
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed) return;
    const word = sel.toString().trim();
    if (!markableWord(word)) return;
    // 在搜索框等输入框里选字不触发代码高亮（否则每次输入都要遍历两栏全部代码）
    const ae = document.activeElement as HTMLElement | null;
    if (ae && (ae.tagName === 'INPUT' || ae.tagName === 'TEXTAREA')) return;

    // 在两个代码面板中都高亮
    highlightWordInPre([codeOriginal, codeRecovered], word);
  }, 150);
});

// ── 代码搜索 ──

interface SearchState {
  input: HTMLInputElement;
  countEl: HTMLSpanElement;
  pre: HTMLPreElement;
  matches: HTMLElement[];
  /** 全部高亮片段（一个匹配跨越几个语法高亮片段时会分成几段；清除时用） */
  marks: HTMLElement[];
  current: number;
  /** 全部匹配数（高亮数有上限） */
  total: number;
}

const searchStates: Record<string, SearchState> = {
  original: {
    input: document.getElementById('search-original') as HTMLInputElement,
    countEl: document.getElementById('search-count-original') as HTMLSpanElement,
    pre: codeOriginal,
    matches: [],
    marks: [],
    current: -1,
    total: 0,
  },
  recovered: {
    input: document.getElementById('search-recovered') as HTMLInputElement,
    countEl: document.getElementById('search-count-recovered') as HTMLSpanElement,
    pre: codeRecovered,
    matches: [],
    marks: [],
    current: -1,
    total: 0,
  },
};

/** 最多插入这么多个高亮（其余只计数）：避免短词在大文件里产生上万个 DOM 节点 */
const MAX_SEARCH_MARKS = 2000;
/** 当前高亮对应的搜索词（输入后立即按回车时，词已变而高亮还是旧的） */
const searchedQuery = new Map<string, string>();

/**
 * 按行搜索：只在每行的代码单元格里找（不含行号，也不会跨行误配），只改动有匹配的行。
 * 旧实现每次都对整栏的几万个文本节点建偏移表，每个匹配再从头扫一遍，输入时主线程被占满。
 */
/** reveal 为 false：只重新标出匹配、不滚动（代码栏重新渲染后恢复搜索高亮时用） */
function doSearch(id: string, reveal = true): void {
  const state = searchStates[id];
  clearSearch(id);
  const query = state.input.value;
  searchedQuery.set(id, query);
  if (!query) { state.countEl.textContent = ''; return; }
  const lowerQ = query.toLowerCase();
  let total = 0;
  // 2026-12-05：按这一栏的代码逐行找（大文件渐进渲染时还没填上的块也算进去），有匹配要标的行才取行元素（先填上它所在的块）。
  // 每行的代码格文字与这一行代码逐字相同（行尾说明 .inl 是空元素）
  const code = paneCodeText(state.pre);
  const lineTexts = code !== null ? code.split('\n') : null;
  const cells = lineTexts ? null : state.pre.querySelectorAll<HTMLElement>('.line-code');
  const nCells = lineTexts ? lineTexts.length : cells!.length;
  for (let ci = 0; ci < nCells; ci++) {
    const text = lineTexts ? lineTexts[ci] : (cells![ci].textContent || '');
    const lower = text.toLowerCase();
    // 个别字符转小写后长度会变：这一行改用区分大小写的匹配，保证下标与原文一致
    const hay = lower.length === text.length ? lower : text;
    const needle = lower.length === text.length ? lowerQ : query;
    let idx = hay.indexOf(needle);
    if (idx < 0) continue;
    const positions: number[] = [];
    while (idx !== -1) {
      positions.push(idx);
      idx = hay.indexOf(needle, idx + needle.length);
    }
    total += positions.length;
    if (state.matches.length >= MAX_SEARCH_MARKS) continue;
    const cell = lineTexts ? (paneRow(state.pre, ci)?.cells[1] as HTMLElement | undefined) : cells![ci];
    if (!cell) continue;
    const take = positions.slice(0, MAX_SEARCH_MARKS - state.matches.length);
    // 在文本节点上切分并包上高亮，保留语法高亮的片段。从后往前处理：切分只影响被切的节点及其后面，前面的偏移不变
    const nodes: Text[] = [];
    const starts: number[] = [];
    const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
    let off = 0;
    for (let tn = walker.nextNode() as Text | null; tn; tn = walker.nextNode() as Text | null) { nodes.push(tn); starts.push(off); off += tn.length; }
    const firsts: HTMLElement[] = [];
    for (let pi = take.length - 1; pi >= 0; pi--) {
      const p = take[pi];
      const end = p + needle.length;
      let first: HTMLElement | null = null;
      for (let ni = nodes.length - 1; ni >= 0; ni--) {
        const ns = starts[ni];
        const ne = ns + nodes[ni].length;
        const a = Math.max(p, ns) - ns;
        const b = Math.min(end, ne) - ns;
        if (a >= b) continue;
        let mid = nodes[ni];
        if (b < mid.length) mid.splitText(b);
        if (a > 0) mid = mid.splitText(a);
        const mark = document.createElement('span');
        mark.className = 'search-highlight';
        mid.parentNode!.replaceChild(mark, mid);
        mark.appendChild(mid);
        state.marks.push(mark);
        first = mark; // 从后往前，最后得到的是这个匹配的第一段
      }
      if (first) firsts.push(first);
    }
    state.matches.push(...firsts.reverse());
  }
  // 拆分了文本节点：括号高亮按偏移重建
  refreshBraceHighlight();
  state.total = total;
  if (state.matches.length === 0) {
    state.countEl.textContent = '无结果';
    return;
  }
  state.current = 0;
  state.matches[0].classList.add('current');
  if (reveal) revealMatch(state.matches[0]);
  renderSearchCount(state);
}

function renderSearchCount(state: SearchState): void {
  state.countEl.textContent = state.total > state.matches.length
    ? `${state.current + 1}/${state.matches.length}+（共 ${state.total}）`
    : `${state.current + 1}/${state.matches.length}`;
}

/** 只显示一栏的布局（单栏、源码）：另一栏看不见，不用把它对过去 */
function onePaneLayout(): boolean {
  const l = document.getElementById('code-panels')?.dataset.layout;
  return l === 'tabs' || l === 'source';
}
/** 源码布局（设置 → 编辑器布局 → 源码）：只有还原后代码这一栏，原始混淆代码那一栏不显示 */
function sourceLayout(): boolean {
  return document.getElementById('code-panels')?.dataset.layout === 'source';
}

/** 立即跳到匹配处（不用平滑滚动：跨几万行的平滑动画很慢，也容易被同步滚动打断） */
function revealMatch(mark: HTMLElement): void {
  const pre = mark.closest('pre') as HTMLPreElement | null;
  const row = mark.closest('tr.code-row') as HTMLElement | null;
  if (pre && row) revealLine(pre, Number(row.dataset.ln));
  mark.scrollIntoView({ block: 'center', inline: 'center', behavior: 'auto' });
  // 2026-11-29 用户改进 5：开着同步时，另一栏跳到同一段代码（还原后的对应位置），与匹配行放在同样的高度
  if (pre && row && syncOn() && !onePaneLayout()) {
    const other = pre === codeOriginal ? codeRecovered : codeOriginal;
    const pr = pre.getBoundingClientRect();
    alignPaneTo(other, rowOrigin(pre, Number(row.dataset.ln)), row.getBoundingClientRect().top - pr.top);
  }
}

// ── 把另一栏对到同一段代码（改进 3：单栏切换时；改进 5：搜索跳转时） ──

function syncOn(): boolean {
  return document.getElementById('btn-sync-scroll')?.getAttribute('aria-pressed') === 'true';
}

/** 这一栏每行对应的原文偏移 */
function originsOf(pre: HTMLPreElement): number[] | null {
  const sc: any = activeScript;
  if (!sc) return null;
  if (pre === codeOriginal) return sc._formatted ? (sc._formattedOrigins ?? null) : lineStartOffsets(sc.source);
  return typeof sc.recovered === 'string' ? (sc._recoveredOrigins ?? null) : null;
}

/** 第 ln 行（或它下面最近一行有位置的）在原文里的偏移 */
function rowOrigin(pre: HTMLPreElement, ln: number): number {
  const o = originsOf(pre);
  if (!o) return -1;
  for (let i = ln; i < Math.min(o.length, ln + 50); i++) if (o[i] >= 0) return o[i];
  return -1;
}

/** 把 to 栏里与原文偏移 origin 对应的那一行，放到离栏顶 dy 像素的地方；返回是否对上 */
function alignPaneTo(to: HTMLPreElement, origin: number, dy: number): boolean {
  if (origin < 0 || to.clientHeight === 0 || pendingPauseScroll.has(to)) return false;
  const o = originsOf(to);
  const i = o ? lineForOffset(o, origin) : -1;
  if (i < 0) return false;
  revealLine(to, i);
  const row = paneRow(to, i);
  if (!row) return false;
  const panels = document.getElementById('code-panels');
  if (panels) panels.dataset.syncHold = '1';
  const pr = to.getBoundingClientRect();
  to.scrollTop += (row.getBoundingClientRect().top - pr.top) - dy;
  // 两栏各自的滚动事件在下一帧派发，之后再恢复同步滚动
  if (panels) requestAnimationFrame(() => requestAnimationFrame(() => { delete panels.dataset.syncHold; }));
  return true;
}

/** 这一栏正在搜索、当前匹配在屏幕上时：匹配所在行（原文偏移与它离栏顶的距离） */
function searchAnchor(pre: HTMLPreElement): { origin: number; dy: number } | null {
  if (pre.clientHeight === 0) return null;
  for (const st of Object.values(searchStates)) {
    if (st.pre !== pre || !st.input.closest('.code-panel')?.classList.contains('searching')) continue;
    const m = st.matches[st.current];
    const row = m && m.isConnected ? (m.closest('tr.code-row') as HTMLElement | null) : null;
    if (!row) continue;
    const pr = pre.getBoundingClientRect();
    const dy = row.getBoundingClientRect().top - pr.top;
    if (dy < 0 || dy > pre.clientHeight) continue;
    const origin = rowOrigin(pre, Number(row.dataset.ln));
    if (origin >= 0) return { origin, dy };
  }
  return null;
}

/** 搜索结果在屏幕上时把另一栏对到它（打开同步时调用）；返回是否对上 */
function alignToSearch(): boolean {
  if (onePaneLayout()) return false;
  for (const pre of [codeOriginal, codeRecovered]) {
    const a = searchAnchor(pre);
    if (a) return alignPaneTo(pre === codeOriginal ? codeRecovered : codeOriginal, a.origin, a.dy);
  }
  return false;
}
(globalThis as any).__obAlignToSearch = alignToSearch;

/** 这一栏顶上第一行可见代码：原文偏移与它离栏顶的距离（正在搜索时取当前匹配所在行） */
function paneAnchor(pre: HTMLPreElement): { origin: number; dy: number } | null {
  if (pre.clientHeight === 0) return null;
  const sa = searchAnchor(pre);
  if (sa) return sa;
  const pr = pre.getBoundingClientRect();
  const x = pr.left + Math.min(pr.width / 2, 120);
  for (let y = pr.top + 2; y < pr.top + Math.min(pr.height, 200); y += 6) {
    const row = document.elementsFromPoint(x, y).map((e) => e.closest('tr.code-row')).find((r) => !!r && pre.contains(r)) as HTMLElement | undefined;
    if (!row) continue;
    const origin = rowOrigin(pre, Number(row.dataset.ln));
    if (origin < 0) continue;
    return { origin, dy: row.getBoundingClientRect().top - pr.top };
  }
  return null;
}
// layout.ts 在单栏切换前后调用（同步开启时，切过去的那一栏显示同一段代码）
(globalThis as any).__obPaneAnchor = paneAnchor;
(globalThis as any).__obPaneAlign = (to: HTMLPreElement, a: { origin: number; dy: number }) => alignPaneTo(to, a.origin, a.dy);

function clearSearch(id: string): void {
  const state = searchStates[id];
  state.total = 0;
  if (state.marks.length === 0) { state.matches = []; state.current = -1; return; }
  // 还原：用文本替换高亮片段，语法高亮的片段保留（代码栏重新渲染后旧高亮已不在页面上，跳过即可）
  // 拆掉高亮外壳、保留里面原来的文本节点（不新建文本节点）：点代码关闭搜索时，浏览器正要把光标放进被点的那个文本节点，
  // 换成新节点会让这次点击的光标和括号高亮丢失；合并相邻文本节点时选区随之调整（live range）
  for (const mark of state.marks) {
    const parent = mark.parentNode;
    if (parent && mark.isConnected) {
      while (mark.firstChild) parent.insertBefore(mark.firstChild, mark);
      parent.removeChild(mark);
      parent.normalize();
    }
  }
  state.matches = [];
  state.marks = [];
  state.current = -1;
  refreshBraceHighlight();
}

function navigateSearch(id: string, dir: 'prev' | 'next'): void {
  const state = searchStates[id];
  // 代码栏重新渲染过（例如断点命中后自动应用刷新了右栏）：旧高亮已失效，按当前内容重新搜索
  if (state.matches.length > 0 && !state.matches[0].isConnected) { doSearch(id); return; }
  if (state.matches.length === 0) return;
  state.matches[state.current]?.classList.remove('current');
  if (dir === 'next') {
    state.current = (state.current + 1) % state.matches.length;
  } else {
    state.current = (state.current - 1 + state.matches.length) % state.matches.length;
  }
  state.matches[state.current].classList.add('current');
  revealMatch(state.matches[state.current]);
  renderSearchCount(state);
}

// 绑定事件
for (const [id, state] of Object.entries(searchStates)) {
  let timer: any;
  // 输入法组字期间（拼音还没选定）不搜索：每一步都改代码栏、滚动，会和输入法抢主线程，打字断断续续
  state.input.addEventListener('input', (e: Event) => {
    clearTimeout(timer);
    if ((e as InputEvent).isComposing) return;
    // 超过 2 万行的大文件里只输入了 1 个字符时不自动搜索（单个字母有成千上万处匹配，一次要卡几百毫秒到一秒多）；
    // 先清掉上一次的结果，按回车仍会搜
    const v = state.input.value;
    if (v.length === 1 && paneLineCount(state.pre) > 20000) {
      clearSearch(id);
      searchedQuery.delete(id);
      state.countEl.textContent = '';
      return;
    }
    timer = setTimeout(() => doSearch(id), 250);
  });
  state.input.addEventListener('compositionend', () => {
    clearTimeout(timer);
    timer = setTimeout(() => doSearch(id), 250);
  });
  state.input.addEventListener('keydown', (e: KeyboardEvent) => {
    if (e.key === 'Enter') {
      if (e.isComposing) return;
      e.preventDefault();
      clearTimeout(timer);
      if (state.matches.length === 0 || !state.matches[0].isConnected || searchedQuery.get(id) !== state.input.value) doSearch(id);
      else navigateSearch(id, e.shiftKey ? 'prev' : 'next');
    }
    if (e.key === 'Escape') {
      state.input.value = '';
      clearSearch(id);
      state.countEl.textContent = '';
      // Esc 只用来关搜索框：不让它再传给 DevTools（DevTools 会用 Esc 开关控制台抽屉、把焦点带走）
      e.preventDefault();
      e.stopPropagation();
      state.input.blur();
      closeSearchBox(id, true);
    }
  });
}

// 2026-11-29 用户改进 4：搜索之后点一下代码（任何一栏、任何一行），搜索框关闭、高亮清除，与按 Esc 相同（焦点留在点到的代码上）。
// 只看点在代码行上的：拖滚动条、点空白处不算。代码栏自己重新渲染（例如断点后刷新右栏）不关闭，仍按原词重新标出
// 用文档级的捕获监听（不在代码栏上再挂一个 mousedown：实测会让「滚动刚停就单击」的第一次单击丢掉光标）
{
  document.addEventListener('mousedown', (e: MouseEvent) => {
    const row = (e.target as Element | null)?.closest?.('tr.code-row');
    if (e.button !== 0 || !row || !(codeOriginal.contains(row) || codeRecovered.contains(row))) return;
    for (const [id, st] of Object.entries(searchStates)) {
      if (!st.input.closest('.code-panel')?.classList.contains('searching')) continue;
      st.input.value = '';
      clearSearch(id);
      searchedQuery.delete(id);
      st.countEl.textContent = '';
      closeSearchBox(id, false);
    }
  }, true);
}

// 导航按钮
document.querySelectorAll('.search-nav').forEach((btn) => {
  btn.addEventListener('click', () => {
    const target = (btn as HTMLElement).dataset.target!;
    const dir = (btn as HTMLElement).dataset.dir as 'prev' | 'next';
    navigateSearch(target, dir);
  });
});

// / 快捷键打开搜索
// 2026-11-29 用户要求：两栏顶上的标题、搜索一行默认不显示；按 / 或 Ctrl+F 在正在看的那一栏右上角弹出搜索框，Esc 关闭
let lastPane: 'original' | 'recovered' | null = null;
codeOriginal.addEventListener('focus', () => { lastPane = 'original'; });
codeRecovered.addEventListener('focus', () => { lastPane = 'recovered'; });
function openSearch(): void {
  const recoveredVisible = codeRecovered.textContent && codeRecovered.textContent !== RECOVERED_EMPTY && codeRecovered.textContent !== RECOVERED_PENDING;
  let id = lastPane ?? (recoveredVisible ? 'recovered' : 'original');
  // 那一栏看不见（单栏切到了另一栏、源码布局没有原始代码栏）：在看得见的那一栏里搜
  if (searchStates[id].pre.clientHeight === 0 && searchStates[id === 'recovered' ? 'original' : 'recovered'].pre.clientHeight > 0) id = id === 'recovered' ? 'original' : 'recovered';
  const other = id === 'recovered' ? 'original' : 'recovered';
  closeSearchBox(other, false);
  const target = searchStates[id];
  target.input.closest('.code-panel')?.classList.add('searching');
  target.input.focus();
  target.input.select();
}
function closeSearchBox(id: string, refocus: boolean): void {
  const state = searchStates[id];
  const panel = state.input.closest('.code-panel');
  if (!panel || !panel.classList.contains('searching')) return;
  panel.classList.remove('searching');
  if (refocus) setTimeout(() => state.pre.focus({ preventScroll: true }), 0);
}
/**
 * 2026-12-01 用户：「选中后按 / 就自动搜索选中的，然后不要立刻跳到第一个值」。
 * 代码栏里有选中的文字（一行以内、不超过 200 个字符）时，按 / 或 Ctrl+F：在选区所在的那一栏打开搜索框、填入选中的文字，
 * 标出全部匹配但不滚动；当前匹配定为选中的这一处（计数显示它是第几个），回车从它往后找。返回是否这样处理了
 */
function openSearchWithSelection(): boolean {
  for (const [id, pre] of [['original', codeOriginal], ['recovered', codeRecovered]] as const) {
    const sel = paneSelection(pre);
    if (!sel) continue;
    const text = sel.text;
    if (!text.trim() || text.includes('\n') || text.length > 200) return false;
    closeSearchBox(id === 'recovered' ? 'original' : 'recovered', false);
    const st = searchStates[id];
    st.input.closest('.code-panel')?.classList.add('searching');
    st.input.value = text;
    lastPane = id;
    hideSelTip();
    doSearch(id, false);
    const at = matchAtPosition(st, sel.from.line, sel.from.col);
    if (at >= 0 && at !== st.current) {
      st.matches[st.current]?.classList.remove('current');
      st.current = at;
      st.matches[at].classList.add('current');
      renderSearchCount(st);
    }
    st.input.focus({ preventScroll: true });
    st.input.select();
    return true;
  }
  return false;
}
/** 第 line 行第 col 列开始的那个匹配；没有就取它后面的第一个 */
function matchAtPosition(st: SearchState, line: number, col: number): number {
  let after = -1;
  for (let i = 0; i < st.matches.length; i++) {
    const m = st.matches[i];
    const row = m.closest('tr.code-row') as HTMLTableRowElement | null;
    if (!row) continue;
    const ln = Number(row.dataset.ln);
    if (ln < line) continue;
    const td = row.cells[1];
    const r = document.createRange();
    r.setStart(td, 0);
    r.setEnd(m, 0);
    const c = r.toString().length;
    if (ln === line && c === col) return i;
    if (after < 0 && (ln > line || c > col)) after = i;
  }
  return after;
}
document.addEventListener('keydown', (e: KeyboardEvent) => {
  const isSlash = e.key === '/' && !e.ctrlKey && !e.metaKey && !e.altKey;
  const isFind = (e.ctrlKey || e.metaKey) && (e.key === 'f' || e.key === 'F');
  if (!isSlash && !isFind) return;
  const tag = (e.target as HTMLElement)?.tagName;
  if (isSlash && (tag === 'INPUT' || tag === 'TEXTAREA')) return;
  e.preventDefault();
  if (!openSearchWithSelection()) openSearch();
});

// ── 拖拽调节区域大小 ──

function setupResize(
  handle: HTMLElement,
  getTarget: () => HTMLElement,
  direction: 'width' | 'flex',
  min: number,
  max: number,
  siblingEl?: HTMLElement,
): void {
  let startX = 0;
  let startSize = 0;
  let siblingStartSize = 0;

  handle.addEventListener('mousedown', (e: MouseEvent) => {
    e.preventDefault();
    // 两栏上下排列时（编辑区 data-layout=col）分隔条横放，按纵向拖动改两栏高度
    const vert = !!siblingEl && handle.parentElement?.dataset.layout === 'col';
    const pos = (ev: MouseEvent): number => (vert ? ev.clientY : ev.clientX);
    const lo = vert ? 90 : min;
    startX = pos(e);
    const target = getTarget();
    startSize = vert ? target.getBoundingClientRect().height : target.getBoundingClientRect().width;
    if (siblingEl) siblingStartSize = vert ? siblingEl.getBoundingClientRect().height : siblingEl.getBoundingClientRect().width;
    handle.classList.add('dragging');

    const total = startSize + siblingStartSize;
    // 两栏模式下另一栏也至少保留最小尺寸
    const sizeAt = (ev: MouseEvent): number => {
      const upper = siblingEl ? Math.min(max, total - lo) : max;
      return Math.max(lo, Math.min(upper, startSize + (pos(ev) - startX)));
    };
    // 拖动时只移动参考线，松手时才改尺寸（见 drag-shield.ts）
    startDrag(e, {
      cursor: vert ? 'row-resize' : 'col-resize',
      axis: vert ? 'y' : 'x',
      guideAt: (ev) => startX + (sizeAt(ev) - startSize),
      commit: (ev) => {
        const newSize = sizeAt(ev);
        if (direction === 'width') {
          target.style.width = newSize + 'px';
        } else if (siblingEl) {
          // 按比例记住两栏的分配（flex-grow 取像素值、基准 0）：文件栏收起/展开、窗口变宽变窄时两栏按同一比例伸缩，
          // 不会在右边留出空白（2026-11-30 用户：文件栏收起后最右边出现空白，原来是两栏固定像素宽）
          target.style.flex = `${newSize} 1 0px`;
          siblingEl.style.flex = `${total - newSize} 1 0px`;
        }
      },
      onEnd: () => handle.classList.remove('dragging'),
    });
  });
}

// 侧栏拖拽
const sidebarEl = document.getElementById('sidebar') as HTMLElement;
const resizeSidebar = document.getElementById('resize-sidebar') as HTMLElement;
setupResize(resizeSidebar, () => sidebarEl, 'width', 120, 600);

// 面板间拖拽
const panelOriginal = document.getElementById('panel-original') as HTMLElement;
const panelRecovered = document.getElementById('panel-recovered') as HTMLElement;
const resizePanels = document.getElementById('resize-panels') as HTMLElement;
setupResize(resizePanels, () => panelOriginal, 'flex', 100, 2000, panelRecovered);

// 转换报告改为底部抽屉（#dock），高度与折叠由 layout.ts 管理

// ── 右键菜单：定位到源代码、复制（2026-12-01 用户：「选中后右键不要出现求值选中表达式，改成『定位到源代码』，源代码跳到最中间方便查看，
// 包括原始代码这里也一样」）。原来的「求值选中表达式」用 inspectedWindow.eval 在页面里直接 eval 选中的文字（有副作用），已去掉；
// 只读地看值用「选中后鼠标停在上面」（断点暂停时，throwOnSideEffect）。
// 「源代码」是 DevTools 的 Sources 面板：选中的位置换成原文里的偏移，用 chrome.devtools.panels.openResource 在那里打开并滚过去 ──

const contextMenu = document.getElementById('context-menu') as HTMLElement;
const ctxLocate = document.getElementById('ctx-locate') as HTMLElement;
const ctxCopy = document.getElementById('ctx-copy') as HTMLElement;
const ctxToRecovered = document.getElementById('ctx-to-recovered') as HTMLElement;
const ctxToOriginal = document.getElementById('ctx-to-original') as HTMLElement;
let ctxPane: HTMLPreElement | null = null;

codeOriginal.addEventListener('contextmenu', handleContextMenu);
codeRecovered.addEventListener('contextmenu', handleContextMenu);

function handleContextMenu(e: MouseEvent): void {
  const pre = e.currentTarget as HTMLPreElement;
  ctxCopyPython.hidden = ctxCopyFetch.hidden = true;
  ctxReq = null;
  // 2026-12-04 用户：「右键行号可以选择放开断点和下断点」
  const ln = activeScript ? gutterLineAt(pre, e) : -1;
  ctxBpSet.hidden = ctxBpRemove.hidden = ln < 0;
  if (ln >= 0 && activeScript) {
    e.preventDefault();
    ctxPane = pre;
    ctxBpLine = ln;
    hideSelTip();
    for (const it of [ctxLocate, ctxToRecovered, ctxToOriginal, ctxCopy]) it.hidden = true;
    const has = bpsOnPaneLine(pre, activeScript, ln).length > 0;
    const off = paneLineOffset(pre, activeScript, ln);
    ctxBpSet.textContent = '● 下断点（第 ' + (ln + 1) + ' 行）';
    ctxBpSet.classList.toggle('disabled', has || off < 0);
    ctxBpSet.title = off < 0 ? '这一行没有对应的原文位置（例如插件加的注释），换一行下断点' : has ? '这一行已经有插件下的断点' : '在这一行下断点：页面运行到这里时暂停，插件自动分析这一处。断点下在插件自己的调试会话里，DevTools「源代码」的断点列表里看不到';
    // 2026-12-04 用户：「我在源代码面板下的断点 OB 面板为什么不能放开？」那是 DevTools 自己的调试连接下的断点，
    // 插件的连接看不到也删不掉（Chrome 不给扩展这个接口）。这一行没有插件下的断点时，改为在「源代码」里打开这一行去放开
    const toSources = !has && !!activeScript.url && /^(https?|file):/i.test(activeScript.url) && off >= 0;
    ctxBpRemoveMode = has ? 'own' : toSources ? 'sources' : 'none';
    ctxBpRemove.textContent = has ? '○ 放开断点' : '○ 放开断点（在「源代码」里放开）';
    ctxBpRemove.title = has ? '放开这一行上由插件下的断点'
      : '「源代码」面板下的断点属于 DevTools 自己的调试连接，插件看不到也删不掉。点这里在「源代码」里打开这一行，点行号上的蓝色标记放开（Ctrl+F8 停用全部断点）';
    ctxBpRemove.classList.toggle('disabled', ctxBpRemoveMode === 'none');
    showContextMenuAt(e);
    return;
  }
  ctxLocate.hidden = ctxCopy.hidden = false;
  const sel = paneSelection(pre);
  // 没有选中文字：用浏览器自己的菜单
  if (!sel || !sel.text.trim()) { contextMenu.classList.remove('visible'); ctxPane = null; return; }
  e.preventDefault();
  ctxPane = pre;
  hideSelTip();
  // 2026-12-01 用户：左栏多一项「定位到还原后代码」，右栏多一项「定位到原始代码」
  ctxToRecovered.hidden = pre !== codeOriginal;
  // 源码布局没有原始代码那一栏，不给这一项
  ctxToOriginal.hidden = pre !== codeRecovered || sourceLayout();
  ctxToRecovered.classList.toggle('disabled', !(activeScript && typeof activeScript.recovered === 'string'));
  showContextMenuAt(e);
}
function showContextMenuAt(e: MouseEvent): void {
  contextMenu.classList.add('visible');
  const w = contextMenu.offsetWidth || 160;
  const h = contextMenu.offsetHeight || 60;
  contextMenu.style.left = Math.min(e.clientX, window.innerWidth - w - 4) + 'px';
  contextMenu.style.top = Math.min(e.clientY, window.innerHeight - h - 4) + 'px';
}

// ── 2026-12-04 用户：「右键行号可以选择放开断点和下断点」 ──
// 断点下在插件自己的调试会话里：命中时和在「源代码」里下的断点一样暂停，手动断点流程自动分析这一处。
// 有地址的脚本按地址下（刷新页面后 V8 在新脚本里重新放上），没有地址的按内容哈希；位置用原文的行列（内联脚本加上它在文档里的起点）。
// 两栏都能下：左栏（原文或格式化后）、右栏（还原后）按这一行对应的原文位置。行号上的蓝色标签标出插件下的断点
const ctxBpSet = document.getElementById('ctx-bp-set') as HTMLElement;
const ctxBpRemove = document.getElementById('ctx-bp-remove') as HTMLElement;
let ctxBpLine = -1;
let ctxBpRemoveMode: 'own' | 'sources' | 'none' = 'none';
interface UserBreakpoint { id: string; url: string; scriptHash: string; scriptId: string; lineNumber: number; columnNumber: number }
const userBreakpoints: UserBreakpoint[] = [];
let bpReqSeq = 0;
const bpPending = new Map<number, (r: { ok: boolean; data?: any; error?: string }) => void>();
function bpRequest(cmd: Record<string, unknown>): Promise<{ ok: boolean; data?: any; error?: string }> {
  return new Promise((resolve) => {
    const port = rtPort;
    if (!port) { resolve({ ok: false, error: '和后台的连接断了，稍后再试' }); return; }
    const requestId = ++bpReqSeq;
    const timer = setTimeout(() => { bpPending.delete(requestId); resolve({ ok: false, error: '后台没有回应' }); }, 8000);
    bpPending.set(requestId, (r) => { clearTimeout(timer); bpPending.delete(requestId); resolve(r); });
    try { port.postMessage({ ...cmd, tabId: inspectedTabId, requestId }); } catch { clearTimeout(timer); bpPending.delete(requestId); resolve({ ok: false, error: '和后台的连接断了，稍后再试' }); }
  });
}
/** 右键点在行号上：返回这一栏的行（0 起）；不在行号上返回 -1。横向滚开时行号是贴在左边的覆盖层（不接收鼠标），按横坐标判断 */
function gutterLineAt(pre: HTMLPreElement, e: MouseEvent): number {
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
function paneLineOffset(pre: HTMLPreElement, sc: Script, ln: number): number {
  const origins = paneOrigins(pre, sc);
  if (!origins) return -1;
  for (let i = ln; i < Math.min(origins.length, ln + 8); i++) if (origins[i] >= 0) return origins[i];
  return -1;
}
function runtimeOf(sc: Script): DiscoveredScript | undefined {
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
function bpsOnPaneLine(pre: HTMLPreElement, sc: Script, ln: number): UserBreakpoint[] {
  const origins = paneOrigins(pre, sc);
  if (!origins || !userBreakpoints.length) return [];
  const d = runtimeOf(sc);
  const starts = lineStartOffsets(sc.source);
  return userBreakpoints.filter((b) => { const off = bpOffset(sc, b, d, starts); return off >= 0 && lineForOffset(origins, off) === ln; });
}
/** 两栏行号上标出插件下的断点（代码栏重新渲染后由 applyPauseMark 调用） */
function markBreakpointRows(script: Script | null): void {
  for (const pre of [codeOriginal, codeRecovered]) pre.querySelectorAll('tr.code-row.bp-line').forEach((r) => r.classList.remove('bp-line'));
  if (script && script === activeScript && userBreakpoints.length) {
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
function cdpPosOf(sc: Script, off: number, d: DiscoveredScript | undefined): { lineNumber: number; columnNumber: number } | null {
  const starts = lineStartOffsets(sc.source);
  const line = lineForOffset(starts, off);
  if (line < 0) return null;
  const col = off - starts[line];
  return { lineNumber: line + (d?.startLine ?? sc.startLine ?? 0), columnNumber: line === 0 ? col + (d?.startColumn ?? sc.startColumn ?? 0) : col };
}
/** 「源代码」面板下的断点插件放不开：在那里打开这一行 */
function openLineInSources(pre: HTMLPreElement | null, ln: number): void {
  const sc = activeScript;
  if (!pre || !sc || ln < 0 || !sc.url) return;
  const off = paneLineOffset(pre, sc, ln);
  const pos = off >= 0 ? cdpPosOf(sc, off, runtimeOf(sc)) : null;
  if (!pos) return;
  chrome.devtools.panels.openResource(sc.url, pos.lineNumber, pos.columnNumber, () => setStatus('已在「源代码」面板打开 ' + shortUrl(sc.url) + ' 第 ' + (pos.lineNumber + 1) + ' 行：点行号上的蓝色标记放开断点（Ctrl+F8 停用全部断点）。那里下的断点属于 DevTools 自己，插件放不开'));
}
async function setBreakpointAtLine(pre: HTMLPreElement | null, ln: number): Promise<void> {
  const sc = activeScript;
  if (!pre || !sc || ln < 0) return;
  const off = paneLineOffset(pre, sc, ln);
  if (off < 0) { setStatus('这一行没有对应的原文位置（例如插件加的注释），换一行下断点'); return; }
  if (rtStatus !== 'connected') { setStatus('未连接：先点「连接」再下断点'); return; }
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
  markBreakpointRows(activeScript);
  setStatus('已下断点：' + where + '。页面运行到这里会暂停，插件自动分析这一处（这个断点在「源代码」的断点列表里看不到，右键行号放开）');
  rtLog('info', '已下断点：' + where + (byUrl ? '（按地址，刷新页面后仍有效）' : ch ? '（按脚本内容）' : '（按脚本编号）'));
}
async function removeBreakpointsAtLine(pre: HTMLPreElement | null, ln: number): Promise<void> {
  const sc = activeScript;
  if (!pre || !sc || ln < 0) return;
  const list = bpsOnPaneLine(pre, sc, ln);
  if (!list.length) return;
  // 2026-12-04 用户：「OB 面板下的断点跳到了，右键放开这个断点，为什么页面没有继续执行？」删断点本身不会恢复执行
  // （Chrome「源代码」里也一样）。放开的正是这次停住的断点时，放开后接着继续执行
  const wasHit = rtIsPaused && list.some((b) => rtHitBreakpoints.includes(b.id));
  pauseLog('remove-bp: start n=' + list.length + ' wasHit=' + wasHit);
  for (const b of list) {
    const r = await bpRequest({ type: 'debugger-remove-breakpoint', breakpointId: b.id });
    // 调试器断开过时断点已经不在了：同样从列表里去掉
    const i = userBreakpoints.indexOf(b);
    if (i >= 0) userBreakpoints.splice(i, 1);
    if (!r.ok) rtLog('warn', '放开断点时后台报错（断点可能已经不在了）：' + r.error);
  }
  pauseLog('remove-bp: removed');
  markBreakpointRows(activeScript);
  const where = (sc.url ? shortUrl(sc.url) : '动态脚本') + ' 第 ' + (ln + 1) + ' 行的断点';
  if (wasHit && rtIsPaused && rtPort) {
    rtPort.postMessage({ type: 'debugger-resume', tabId: inspectedTabId });
    setStatus('已放开 ' + where + '，页面继续执行');
  } else setStatus('已放开 ' + where);
}
ctxBpSet.addEventListener('click', () => { contextMenu.classList.remove('visible'); void setBreakpointAtLine(ctxPane, ctxBpLine); });
ctxBpRemove.addEventListener('click', () => {
  contextMenu.classList.remove('visible');
  if (ctxBpRemoveMode === 'sources') openLineInSources(ctxPane, ctxBpLine);
  else void removeBreakpointsAtLine(ctxPane, ctxBpLine);
});
// ── 2026-12-10 用户（截图：左边的「请求」列表）：「右键请求，可以选择复制 Python 请求或者复制 Fetch 发请求（按钮名字你自己取一下）」 ──
// 写法在 core/request-code.ts（Python 照用户给的例子）。请求头用浏览器实际发出的（后台从 requestWillBeSentExtraInfo 交来）补上发请求时知道的；
// Cookie：面板记着的（不含 HttpOnly 的值）加上点复制时向后台要的这个地址现在的 HttpOnly 的（只放进复制的代码，不存）；没连接取不到的写成注释
const ctxCopyPython = document.getElementById('ctx-copy-python') as HTMLElement;
const ctxCopyFetch = document.getElementById('ctx-copy-fetch') as HTMLElement;
let ctxReq: NetworkRequestInfo | null = null;
function showRequestMenu(e: MouseEvent, r: NetworkRequestInfo): void {
  // 套接字不是一次请求：用浏览器自己的菜单
  if (r.type === 'WebSocket') return;
  e.preventDefault();
  ctxReq = r;
  ctxPane = null;
  hideSelTip();
  for (const it of [ctxLocate, ctxToRecovered, ctxToOriginal, ctxCopy, ctxBpSet, ctxBpRemove]) it.hidden = true;
  ctxCopyPython.hidden = ctxCopyFetch.hidden = false;
  showContextMenuAt(e);
}
/** 复制要用的：方法、地址、请求头、Cookie、正文。withCookies：要 HttpOnly 的 Cookie 的值（向后台要） */
async function copyInputOf(r: NetworkRequestInfo, withCookies: boolean): Promise<CopyRequestIn> {
  const plain = r.cookies ?? [];
  let cookies = [...plain];
  const missing: string[] = [];
  const httpOnly = r.httpOnlyCookies ?? [];
  if (withCookies && httpOnly.length) {
    const got = rtStatus === 'connected' ? await bpRequest({ type: 'network-get-cookies', url: r.url }) : null;
    const jar: { name: string; value: string; httpOnly?: boolean }[] = got?.ok && Array.isArray(got.data?.cookies) ? got.data.cookies : [];
    // 同名的 HttpOnly Cookie（不同路径上的）：第 k 个对 Cookie 罐里第 k 个同名的 HttpOnly 的（后台已按路径长的在前排，同浏览器那一行）
    const seen = new Map<string, number>();
    const vals = httpOnly.map((n) => {
      const k = seen.get(n) ?? 0;
      seen.set(n, k + 1);
      const c = jar.filter((x) => x.name === n && x.httpOnly !== false)[k];
      if (!c) missing.push(n);
      return c ? { name: n, value: c.value } : null;
    });
    // 按浏览器那一行的先后排（httpOnlyAt：HttpOnly 的排第几）；对不上（旧的记录、超过 60 个）时 HttpOnly 的放最后
    const at = r.httpOnlyAt;
    const total = plain.length + httpOnly.length;
    if (at && at.length === httpOnly.length && new Set(at).size === at.length && at.every((i) => i >= 0 && i < total)) {
      const slot = new Map(at.map((i, k) => [i, k] as [number, number]));
      cookies = [];
      for (let i = 0, p = 0; i < total; i++) {
        const k = slot.get(i);
        if (k === undefined) cookies.push(plain[p++]);
        else if (vals[k]) cookies.push(vals[k]!);
      }
    } else {
      for (const v of vals) if (v) cookies.push(v);
    }
  }
  // 正文超过 32 KB 时面板只存了前一部分（或者没存）：向浏览器要整个正文
  let body = r.postData, truncated = !!r.postDataTruncated;
  if (truncated && rtStatus === 'connected') {
    const got = await bpRequest({ type: 'network-get-post-data', netRequestId: r.requestId });
    if (got.ok && typeof got.data?.postData === 'string') { body = got.data.base64Encoded ? bodyFromBase64(got.data.postData) : got.data.postData; truncated = false; }
  }
  // 2026-12-18 用户：「自己判断响应是不是JSON，如果是就.json如果不是代码就.text」：按返回内容判断（取不到的按 Content-Type）
  let resp: string | null = null;
  if (manualPanel) {
    const got = await manualPanel.responseBody(r.requestId, r.url).catch(() => null);
    if (got && !('error' in got) && !got.truncated) resp = got.base64Encoded ? bodyFromBase64(got.body) : got.body;
  }
  return {
    method: r.method, url: r.url, headers: copyHeaders(r.sentHeaders, r.headers), cookies, ...(missing.length ? { cookiesWithoutValue: missing } : {}),
    ...(body !== undefined ? { body, binary: isBinaryString(body) } : {}), ...(truncated ? { truncated: true } : {}),
    responseJson: responseIsJson(resp, r.mimeType),
  };
}
/** Base64 的正文：是 UTF-8 的文本时解成文本，不然每个字节一个字符（同后台的 postBodyOf） */
function bodyFromBase64(b64: string): string {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  try { return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes); } catch { return bin; }
}
async function copyRequestAs(kind: 'python' | 'fetch'): Promise<void> {
  contextMenu.classList.remove('visible');
  const r = ctxReq;
  ctxReq = null;
  if (!r) return;
  const input = await copyInputOf(r, kind === 'python');
  const text = kind === 'python' ? pythonCode(input) : fetchCode(input);
  const what = kind === 'python' ? 'Python 请求' : 'fetch 请求';
  const miss = (input.cookiesWithoutValue?.length ? '；' + input.cookiesWithoutValue.length + ' 个 HttpOnly 的 Cookie 没取到值（没连接），写成了注释' : '')
    + (input.truncated ? '；正文太大，浏览器那里取不到整个的：代码里注明了' : '');
  try {
    await navigator.clipboard.writeText(text);
    setStatus('✅ 已复制为 ' + what + '（' + text.length.toLocaleString() + ' 个字符）' + miss);
  } catch (e: any) {
    setStatus('复制失败：' + String(e?.message ?? e));
  }
}
ctxCopyPython.addEventListener('click', () => { void copyRequestAs('python'); });
ctxCopyFetch.addEventListener('click', () => { void copyRequestAs('fetch'); });
// 点菜单时不让选区丢掉（复制、定位都要用到选区）
contextMenu.addEventListener('mousedown', (e) => e.preventDefault());
document.addEventListener('click', () => { contextMenu.classList.remove('visible'); });
document.addEventListener('keydown', (e: KeyboardEvent) => { if (e.key === 'Escape') contextMenu.classList.remove('visible'); });

/** 原文 [ws, we) 里「去掉空白后与 text 相同」的那一段的起点，多处时取离 near 最近的；找不到返回 -1（格式化只改空白，能精确对上） */
function strippedFind(source: string, ws: number, we: number, text: string, near: number): number {
  const want = text.replace(/\s+/g, '');
  if (!want) return -1;
  const idx: number[] = [];
  let stripped = '';
  const end = Math.min(source.length, we);
  for (let i = Math.max(0, ws); i < end; i++) {
    const c = source.charCodeAt(i);
    if (c === 32 || c === 9 || c === 10 || c === 13) continue;
    stripped += source[i];
    idx.push(i);
  }
  let best = -1;
  let bestD = Infinity;
  for (let p = stripped.indexOf(want); p >= 0; p = stripped.indexOf(want, p + 1)) {
    const d = Math.abs(idx[p] - near);
    if (d < bestD) { bestD = d; best = idx[p]; }
  }
  return best;
}

/**
 * 选区起点在原文里的偏移。左栏显示原文：准确位置；左栏显示格式化后的原文：在这几行对应的原文范围里去掉空白比对（准确）。
 * 右栏（还原后代码，解码、改名后文字不同）：先同样比对，对不上就取这一行对应的原文位置（行级）
 */
function selectionToOriginal(pre: HTMLPreElement): { sc: Script; offset: number; exact: boolean } | null {
  const sc = activeScript;
  if (!sc) return null;
  const sel = paneSelection(pre);
  if (!sel || !sel.text.trim()) return null;
  const origins = sel.origins;
  if (!Array.isArray(origins)) return null;
  const lead = sel.text.length - sel.text.trimStart().length;
  if (pre === codeOriginal && sel.code === sc.source) {
    const o = (origins[sel.from.line] ?? -1) + sel.from.col;
    return o >= 0 ? { sc, offset: o + lead, exact: true } : null;
  }
  let i = sel.from.line;
  while (i >= 0 && !(origins[i] >= 0)) i--;
  if (i < 0) return null;
  let j = sel.to.line + 1;
  while (j < origins.length && !(origins[j] >= 0)) j++;
  const ws = origins[i];
  const we = Math.min(Math.max(j < origins.length ? origins[j] : sc.source.length, ws + 1), ws + 200000);
  const near = pre === codeOriginal && i === sel.from.line ? ws + sel.fromLineText.slice(0, sel.from.col).replace(/\s+/g, '').length : ws;
  const hit = strippedFind(sc.source, ws, we, sel.text, near);
  return hit >= 0 ? { sc, offset: hit, exact: true } : { sc, offset: near, exact: false };
}

/**
 * 2026-12-01：选区在原文里的范围 [s, e)。左栏显示原文：就是选区；格式化后的原文、右栏：按位置映射（posMap）对回原文——
 * 选区里每个有位置的记号对回原文，取最前到最后一个记号的末尾、补齐括号；右栏的解码值对回整个解码调用。没有映射时退回按文字比对
 */
function selectionOriginalRange(pre: HTMLPreElement): { sc: Script; s: number; e: number; exact: boolean } | null {
  const sc = activeScript;
  if (!sc) return null;
  const sel = paneSelection(pre);
  if (!sel || !sel.text.trim()) return null;
  const lead = sel.text.length - sel.text.trimStart().length;
  const trail = sel.text.length - sel.text.trimEnd().length;
  const fs0 = sel.fromOffset + lead;
  const fe0 = sel.toOffset - trail;
  if (pre === codeOriginal && sel.code === sc.source) return { sc, s: fs0, e: fe0, exact: true };
  const pm = pre === codeOriginal ? formattedPosOf.get(sc) : restoredPosOf.get(sc);
  const current = pre === codeOriginal ? sel.code === (sc as any)._formatted : sel.code === sc.recovered;
  if (pm && current) {
    const r = mapRange(pm, 'gen-to-input', fs0, fe0, sc.source, pre === codeRecovered ? decodedExtendOf(sc) : undefined);
    if (r) return { sc, s: r.start, e: r.end, exact: r.exact };
  }
  const o = selectionToOriginal(pre);
  return o ? { sc, s: o.offset, e: o.offset + Math.max(1, fe0 - fs0), exact: false } : null;
}

/** 原文 [s, e) 在某一栏代码里的范围（左栏显示原文时就是它；否则按这一栏的位置映射）；对不上返回 null */
function originalRangeInPane(to: HTMLPreElement, sc: Script, s: number, e: number): { start: number; end: number; exact: boolean } | null {
  const code = paneCodeText(to);
  if (code === null) return null;
  if (to === codeOriginal && code === sc.source) return { start: s, end: e, exact: true };
  const pm = to === codeOriginal ? formattedPosOf.get(sc) : restoredPosOf.get(sc);
  const current = to === codeOriginal ? code === (sc as any)._formatted : code === sc.recovered;
  if (!pm || !current) return null;
  return mapRange(pm, 'input-to-gen', s, e, code);
}

/** 两栏互相定位：把对上的那一段高亮（黄色，点这一栏时消失），横向看不到时滚到中间 */
const LOCATE_HL = 'ob-locate';
let locatePane: HTMLPreElement | null = null;
function markLocate(pre: HTMLPreElement, start: number, end: number): boolean {
  const reg = (globalThis as any).CSS?.highlights;
  const HighlightCtor = (globalThis as any).Highlight;
  const ranges = paneRanges(pre, start, end);
  if (!ranges.length) return false;
  if (reg && HighlightCtor) {
    reg.set(LOCATE_HL, new HighlightCtor(...ranges.map((r) => new StaticRange({ startContainer: r.startContainer, startOffset: r.startOffset, endContainer: r.endContainer, endOffset: r.endOffset }))));
    locatePane = pre;
  }
  const rect = ranges[0].getBoundingClientRect();
  const pr = pre.getBoundingClientRect();
  const gutter = (pre.querySelector('td.line-num') as HTMLElement | null)?.getBoundingClientRect().width ?? 0;
  const left = pr.left + gutter;
  if (rect.width > 0 && (rect.left < left || rect.right > pr.left + pre.clientWidth)) {
    pre.scrollLeft += (rect.left + rect.width / 2) - (left + (pre.clientWidth - gutter) / 2);
  }
  return true;
}
function clearLocate(pre?: HTMLPreElement): void {
  if (pre && locatePane !== pre) return;
  (globalThis as any).CSS?.highlights?.delete(LOCATE_HL);
  locatePane = null;
}

/** 在 DevTools 的「源代码」面板里打开脚本并滚到这个原文偏移（行号、列号从 0 开始；内联脚本加上它在页面里的起点） */
function openInSources(sc: Script, offset: number, exact: boolean): void {
  const starts = lineStartOffsets(sc.source);
  let lo = 0;
  let hi = starts.length - 1;
  while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (starts[mid] <= offset) lo = mid; else hi = mid - 1; }
  const line = lo;
  const col = Math.max(0, offset - starts[lo]);
  const sl = sc.startLine ?? 0;
  const scol = sc.startColumn ?? 0;
  const docLine = sl + line;
  const docCol = line === 0 ? scol + col : col;
  if (!sc.url) {
    setStatus('这段代码是动态执行的（没有 URL），「源代码」面板里没有对应的文件');
    rtLog('info', '定位到源代码：这段脚本没有 URL（eval 等动态执行的代码），打不开');
    return;
  }
  chrome.devtools.panels.openResource(sc.url, docLine, docCol, () => {
    const where = shortUrl(sc.url) + ':' + (docLine + 1) + ':' + (docCol + 1);
    setStatus('已在「源代码」面板定位到 ' + where + (exact ? '' : '（这一行对应的位置）'));
    rtLog('info', '定位到源代码：' + where + (exact ? '' : '（右栏这段解码或改过名，按这一行对应的原文位置定位）'));
  });
}

ctxLocate.addEventListener('click', () => {
  contextMenu.classList.remove('visible');
  const pre = ctxPane;
  if (!pre) return;
  const r = selectionOriginalRange(pre);
  if (!r) { setStatus('没能把选中的位置对应到原文'); return; }
  openInSources(r.sc, r.s, r.exact);
});
/**
 * 两栏之间互相定位（2026-12-01 用户）：选区起点换成原文偏移（selectionToOriginal），再按目标栏的「行 → 原文偏移」表找到那一行，
 * 滚到中间、整行高亮（点这一栏时消失）；选中的文字在那一行（或往下几行）里出现时，把它选中，看得出对上的是哪一段
 */
/**
 * 单栏布局（两栏放不下时只显示一栏、上面有标签切换）里目标栏可能看不见：先切过去，等两帧让布局与切换自带的对齐做完，再定位。
 * 2026-12-01 验收：面板窄时「定位到还原后代码」把行高亮了、却停在原始代码那一栏
 */
async function ensurePaneVisible(pre: HTMLPreElement): Promise<void> {
  const panels = document.getElementById('code-panels');
  if (!panels || pre.clientHeight > 0) return;
  const id = pre === codeOriginal ? 'original' : 'recovered';
  if (panels.dataset.layout === 'tabs') (document.querySelector(`.ed-tab[data-target='${id}']`) as HTMLElement | null)?.click();
  // 2026-12-07 93（记录着加密调用时刷新页面）：DevTools 自己切到了「源代码」面板，OB-Recover 没在显示，动画帧一直不来，
  // 点写入位置一直停在这里。定时器兜底，先到的那个结束等待
  // 面板没在显示（高度是 0）就接着等：滚动要有布局，用户切回来时帧会来；显示着却没有帧（自动化的窗口没在画）时由定时器结束（9d 复核）
  await new Promise<void>((r) => {
    requestAnimationFrame(() => requestAnimationFrame(() => r()));
    const t = (): void => { if (pre.clientHeight > 0) r(); else setTimeout(t, 150); };
    setTimeout(t, 150);
  });
}

async function locateInOtherPane(from: HTMLPreElement): Promise<void> {
  const r = selectionOriginalRange(from);
  if (!r) { setStatus('没能把选中的位置对应到原文'); return; }
  const sc = r.sc as any;
  const to = from === codeOriginal ? codeRecovered : codeOriginal;
  const toName = to === codeRecovered ? '还原后代码' : '原始代码';
  if (to === codeRecovered && typeof sc.recovered !== 'string') { setStatus('还没有还原后的代码：先点「还原」或在断点处自动解码'); return; }
  await ensurePaneVisible(to);
  // 2026-12-01 用户：「定位到的代码一整行蓝色亮一下做的很好，然后高亮一下选中的解码或者原始代码的位置并显示在中间」
  const range = originalRangeInPane(to, r.sc, r.s, r.e);
  let line = range ? paneLineAt(to, range.start) : -1;
  if (line < 0) line = to === codeRecovered ? lineForOffset(sc._recoveredOrigins, r.s) : sc._formatted ? lineForOffset(sc._formattedOrigins, r.s) : lineForOffset(lineStartOffsets(sc.source), r.s);
  if (line < 0 || !flashRow(to, line, true)) { setStatus('没能在' + toName + '里找到对应的行'); return; }
  clearLocate();
  const marked = !!range && markLocate(to, range.start, range.end);
  setStatus('已在' + toName + '定位到第 ' + (line + 1) + ' 行' + (marked ? (r.exact && range!.exact ? '，对应的代码已高亮' : '，高亮的是包含它的那一段') : '（按这一行对应的原文位置）'));
}
ctxToRecovered.addEventListener('click', () => {
  contextMenu.classList.remove('visible');
  if (ctxPane === codeOriginal && !ctxToRecovered.classList.contains('disabled')) void locateInOtherPane(codeOriginal);
});
ctxToOriginal.addEventListener('click', () => {
  contextMenu.classList.remove('visible');
  if (ctxPane === codeRecovered) void locateInOtherPane(codeRecovered);
});

// 2026-12-15 用户：「用以前的」——右键菜单不再有「导出这个函数」；切函数（exportFunctionAt）仍给「导出解密函数」按钮用

// ── 2026-12-02 路线第 4 项（docs/ROADMAP.md）：导出这个函数，用断点读到的输入输出核对 ──
// 切出（function-export.ts）→ 对回原文 → 暂停时在这个函数的帧里读输入与外部名字的值、页面里只读调用得到结果（manual-panel.exportProbe）
// → 沙箱里运行导出的代码（没读到值的页面名字遮成 undefined）→ 结果相同才算通过
const exportDialog = document.getElementById('export-dialog') as HTMLDivElement;
const exportTitle = document.getElementById('export-title') as HTMLElement;
const exportStatus = document.getElementById('export-status') as HTMLDivElement;
const exportCode = document.getElementById('export-code') as HTMLPreElement;
let exportFile: { name: string; text: string } | null = null;
let exportSeq = 0;
type ExportLine = { kind: 'ok' | 'bad' | 'warn' | 'info'; text: string };
function showExport(title: string, lines: ExportLine[], file: { name: string; text: string } | null): void {
  exportTitle.textContent = title;
  exportStatus.replaceChildren(...lines.map((l) => { const d = document.createElement('div'); d.className = l.kind; d.textContent = l.text; return d; }));
  exportFile = file;
  exportCode.textContent = file ? file.text : '';
  (document.getElementById('export-copy') as HTMLButtonElement).disabled = !file;
  (document.getElementById('export-download') as HTMLButtonElement).disabled = !file;
  exportDialog.hidden = false;
}
/** 关掉对话框：正在做的都不要了，也不再等页面走完那一句 */
function closeExport(): void {
  exportDialog.hidden = true;
  exportSeq++;
  manualPanel?.cancelFinish();
}
document.getElementById('export-close')!.addEventListener('click', closeExport);
exportDialog.addEventListener('mousedown', (e) => { if (e.target === exportDialog) closeExport(); });
document.getElementById('export-copy')!.addEventListener('click', () => {
  if (!exportFile) return;
  void navigator.clipboard.writeText(exportFile.text).then(() => setStatus('已复制导出的文件'), () => {
    const r = document.createRange();
    r.selectNodeContents(exportCode);
    const s = window.getSelection();
    s?.removeAllRanges();
    s?.addRange(r);
    document.execCommand('copy');
    setStatus('已复制导出的文件');
  });
});
document.getElementById('export-download')!.addEventListener('click', () => {
  if (!exportFile) return;
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([exportFile.text], { type: 'text/javascript' }));
  a.download = exportFile.name;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
});
function describeExternal(x: ExportExternal): string {
  return x.uses.length && x.uses[0] !== x.name ? x.name + '（' + x.uses.join('、') + '）' : x.name;
}
/** 导出时已知的一组输入输出与它的来源：page 页面里只读调用算的；pause 断点时变量的值；sandbox 沙箱里算的（没在页面里核对过） */
type KnownCase = { args: string; expected: string; source: 'page' | 'pause' | 'sandbox'; note?: string };

/** 导出函数要用的页面里的值：右栏函数与外部名字对回原文（取原名），再在页面里只读地读 */
async function exportValuesFor(sc: Script, plan: Extract<ReturnType<typeof planFunctionExport>, { ok: true }>, known?: { args: string; expected: string | null }, owner: LocalOwner = 'field', alive?: () => boolean) {
  const pm = restoredPosOf.get(sc);
  const fnR = pm ? mapRange(pm, 'gen-to-input', plan.target.start, plan.target.end, sc.source) : null;
  // 外部名字在页面里的原名：右栏改过名的，按声明位置对回原文取那里的名字
  const origOf = (x: ExportExternal): string => {
    if (x.kind === 'global' || !pm || x.declStart < 0) return x.name;
    const r = mapRange(pm, 'gen-to-input', x.declStart, x.declStart + 1, sc.source);
    const m = r ? /^[\p{L}_$][\p{L}\p{N}_$]*/u.exec(sc.source.slice(r.start, r.start + 200)) : null;
    return m ? m[0] : x.name;
  };
  const reads = plan.externals.map((x) => ({ x, orig: origOf(x) }));
  // 2026-12-03 路线第 8 项：known 是返回内容与解出的明文（导出解密函数时），没有暂停在这个函数里也能核对
  // 2026-12-06 nhsa（8d 实测）：没有暂停时 exportProbe 每次在面板主线程上解析整个原文（3.4 MB，一次 1.5～1.8 秒）。要在原文上看的几样先在 Worker 里看好
  const pre = fnR && manualPanel ? await localTry<ExportStatic>({ job: 'export-static', code: sc.source, start: fnR.start, end: fnR.end }, owner, '导出函数：分析 ' + shortUrl(sc.url) + ' 出错') : null;
  // 要这些值的那次分析已经不要了（Worker 活被取消）：不在页面里读，也不退回主线程上解析
  if (alive && !alive()) return { fnR, probe: null, values: {} as ExportValues, reasons: new Map<string, string>() };
  const probe = fnR && manualPanel ? await manualPanel.exportProbe({ url: sc.url, source: sc.source, scriptId: liveScriptId(sc) }, fnR.start, fnR.end, reads.map((r) => ({ name: r.orig, kind: r.x.kind })), known, pre) : null;
  const values: ExportValues = {};
  const reasons = new Map<string, string>();
  for (const r of reads) {
    const v = probe?.values[r.orig];
    if (v && 'json' in v) values[r.x.name] = v.json;
    else if (v) reasons.set(r.x.name, v.reason);
  }
  return { fnR, probe, values, reasons };
}

async function exportFunctionAt(sc: Script, offset: number, known?: KnownCase): Promise<void> {
  const seq = ++exportSeq;
  const code = sc.recovered as string;
  const plan = planFunctionExport(code, offset);
  if (!plan.ok) { showExport('导出函数', [{ kind: 'bad', text: plan.message }], null); return; }
  const title = '导出 ' + plan.target.label;
  showExport(title, [{ kind: 'info', text: '正在切出代码、读取断点时的值…' }], null);
  const { fnR, probe, values, reasons } = await exportValuesFor(sc, plan, known);
  if (seq !== exportSeq) return;
  const cases: ExportCase[] = probe && probe.args !== null ? [{ args: probe.args, ...(probe.expected !== null ? { expected: probe.expected } : {}) }] : [];
  const line = fnR ? sc.source.slice(0, fnR.start).split('\n').length : 0;
  const text = buildExportFile(plan, values, cases, sc.url + (line ? ' 第 ' + line + ' 行' : ''));
  const file = { name: exportFileName(plan), text };
  const lines: ExportLine[] = [];
  const deps = plan.pieces.filter((p) => p.name !== plan.target.label && p.name !== plan.target.methodKey).map((p) => p.name);
  lines.push({ kind: 'info', text: '切出 ' + plan.pieces.length + ' 段代码' + (deps.length ? '（依赖：' + deps.slice(0, 12).join('、') + (deps.length > 12 ? ' 等' : '') + '）' : '') + (plan.renamed.length ? '；同名改名：' + plan.renamed.map((r) => r.from + ' → ' + r.to).join('、') : '') });
  const got = plan.externals.filter((x) => x.name in values);
  if (got.length) lines.push({ kind: 'info', text: '断点时页面里的值写进了文件：' + got.map((x) => x.name).join('、') });
  const missing = missingExternals(plan, values);
  if (missing.length) lines.push({ kind: 'warn', text: '缺页面环境，导出的代码还不能单独运行：' + missing.map((x) => describeExternal(x) + (reasons.has(x.name) ? '——' + reasons.get(x.name) : '')).join('；') });
  if (!fnR) lines.push({ kind: 'warn', text: '右栏这段对不回原文，没法在页面里读值核对' });
  else if (!probe) lines.push({ kind: 'warn', text: '没有暂停：在这个函数里下断点，停下后再导出，插件会读这次调用的输入、在页面里算出结果来核对' });
  else {
    if (probe.argsError) lines.push({ kind: 'warn', text: probe.argsError });
    if (probe.expectedError) lines.push({ kind: 'warn', text: probe.expectedError });
  }
  if (probe && probe.args !== null && probe.expected !== null) {
    try {
      const res: any = await callSandbox('export-run', { code: buildExportCheck(plan, values, [probe.args]) });
      if (seq !== exportSeq) return;
      const r0 = Array.isArray(res) ? res[0] : null;
      if (!r0) lines.push({ kind: 'bad', text: '沙箱没有返回结果' });
      else if (!r0.ok) lines.push({ kind: 'bad', text: '❌ 导出的代码在沙箱里报错：' + String(r0.error).slice(0, 200) + (missing.length ? '（缺的页面环境见上）' : '') });
      else if ((r0.value ?? 'undefined') === probe.expected && known?.source === 'sandbox') lines.push({ kind: 'warn', text: '这组输入输出是沙箱算的（页面里只读调用解密函数被 V8 拒绝，例如用了 atob），不是页面算的：这里只说明导出的文件能单独算出同样的结果。在处理返回的地方下断点，断点时的变量与这段明文一致时，才算与页面核对过' });
      else if ((r0.value ?? 'undefined') === probe.expected && known?.source === 'pause') lines.push({ kind: 'ok', text: '✅ 核对通过：' + (known.note ?? '断点时的变量') + '（页面算出的明文）与导出的代码在沙箱里算出的结果一致' });
      else if ((r0.value ?? 'undefined') === probe.expected) lines.push({ kind: 'ok', text: '✅ 核对通过：' + (probe.frame ?? '') + ' 这次调用的输入，导出的代码在沙箱里算出的结果与页面一致' });
      else lines.push({ kind: 'bad', text: '❌ 结果不一致：页面 ' + probe.expected.slice(0, 120) + '，导出的代码 ' + String(r0.value).slice(0, 120) });
    } catch (e: any) {
      lines.push({ kind: 'bad', text: '沙箱运行失败：' + String(e?.message ?? e) });
    }
  }
  showExport(title, lines, file);
  rtLog('info', title + '：' + lines.map((l) => l.text).join(' / '));
}

/**
 * 2026-12-09 用户（知网登录：断点停在 var signature = md5(signatureold) 这一行，选中 md5 悬停，提示框里函数代码下面圈了一个空位写「复现代码」）：
 * 「像这种对加密参数加密的函数这里能不能加个复现代码？如果需要补环境的话用iv8，你默认我本地有crypto-js、npm install jsencrypt这些库」。
 * ① 断点处这次调用的输入、页面只读调用一次算出的结果（manualPanel.evaluateCall）；
 * ② 拿输入在本地按标准算法重算出了页面的结果（Worker 里的 matchCalls）：照用户自己的复现.js 用 crypto-js / sm-crypto 写（repro-code.ts）；
 * ③ 不是标准算法：切出页面里这个函数和它依赖的代码（同「导出这个函数」），页面加载的 crypto-js、jsencrypt、sm-crypto 换成 require，
 *    还缺浏览器环境的写成 iv8 的 Python 脚本；只用纯 JS 的在沙箱里用同一组输入跑一次，和页面算出的比。
 * 2026-12-16 用户（剑鱼标讯 await J.AESDecrypt(c, t)）：这次调用返回的是 Promise 的，① 等它完成（awaitedResult）；标准的加密、解密（AES-CTR……）看值认出来，
 * 写成 Node 里直接能跑的；③ 里 async 的函数要等它完成，靠 iframe、Worker 算的不给跑不了的代码
 */

/**
 * 这次调用返回的是 Promise：页面停着时不会完成。让页面自己把这一句走完（不另外再调用一次），停在后一句，读它 await 得到的。
 * doubt：拿到了，没能认定是这组输入的结果，为什么；moved：页面因此走到了哪；unheard：没有拿到结果的原因；threw：这次调用抛的异常；
 * again：点的时候读到的输入不是这次调用的，要重新点
 */
async function awaitedResult(p: PromiseResult, title: string, seq: number): Promise<{ json: string | null; doubt: string; moved: string; unheard: string; threw?: string; again?: string }> {
  if (p.at === 'ready') return { json: p.json, doubt: p.doubt, moved: '', unheard: '' };
  if (p.at === 'no') return { json: null, doubt: '', moved: '', unheard: p.reason };
  // 继续以后可能马上又停在用户别的断点上：看停的是不是点的时候那一次
  const first = rtPauseInfo;
  let shown = '';
  const say = (): void => {
    const text = rtIsPaused && rtPauseInfo !== first ? '页面停在了别的断点上：让它继续运行，走完这一句以后接着复现' : '它返回的是 Promise，页面停着时不会完成。正在让页面把这一句走完，读它 await 得到的结果…';
    if (text === shown || seq !== exportSeq) return;
    shown = text;
    showExport(title, [{ kind: 'info', text }], null);
  };
  say();
  const tick = window.setInterval(say, 300);
  let o: FinishOutcome;
  try { o = await manualPanel!.finishCall(p.ticket); } finally { window.clearInterval(tick); }
  const paused = 'paused' in o && o.paused;
  // 结果先到，这次停随后才交给面板：等它来，后面要在停着的帧里读值
  for (let i = 0; paused && i < 40 && !rtIsPaused; i++) await new Promise((r) => setTimeout(r, 50));
  // 页面一停下，DevTools 自己就切到「源代码」，盖住这个对话框；插件切不回来（ExtensionPanel.show 只在用户点 DevTools 里的链接时有效，Chrome 159 实测）。写一句，用户回来时看得到为什么
  const front = '（DevTools 因此切到了「源代码」）';
  if (o.status === 'changed') return { json: null, doubt: '', moved: '', unheard: '', again: '页面走到这次调用时，参数和点的时候不一样了（断点以后又改过，或者是另一次调用）。页面现在停在它上面' + front + '：重新选中它，再点「复现代码」，就用现在的参数' };
  const moved = o.status === 'gone' ? '' : o.status === 'skipped' ? '页面停在了后面' + front : paused ? '页面已经走完这一句，停在它后面' + front : '页面已经继续运行';
  if (o.status === 'value') return { json: o.json, doubt: o.sure ? '' : p.ticket.spec.loose || '这个函数可能同时在跑几次', moved, unheard: '' };
  return { json: null, doubt: '', moved, ...(o.status === 'threw' ? { threw: o.text } : {}), unheard: o.status === 'threw' ? '这次调用抛了异常' + (o.text ? '：' + o.text : '') + (o.sure ? '' : DOUBT) : o.status === 'skipped' ? '页面走过去了，这次没有调用它（条件不成立，或者用了别的值）'
    : o.status === 'timeout' ? (o.called ? '页面运行了 15 秒，这一句还没有走完（也可能抛了异常）' : '页面运行了 15 秒，没有用断点时的输入走到这次调用') : o.reason };
}
/** 读到的只是结果的一部分时（(await f()).data、const { data } = await f()、JSON.parse(await f())）：从整个结果里取同样的一部分 */
function partOf(whole: unknown, part: ResultPart): unknown {
  let v: any = whole;
  for (const k of part.path) v = v?.[k];
  if (part.parsed) { try { v = JSON.parse(v); } catch { return undefined; } }
  return part.keys && v && typeof v === 'object' ? Object.fromEntries(part.keys.map((k) => [k, v[k]])) : v;
}

async function reproduceAt(s: { fn: FnLoc; req?: SelectionRequest; shown: string; sc: Script | null }): Promise<void> {
  const seq = ++exportSeq;
  const sc = s.sc;
  const named = /^[A-Za-z_$][\w$]*(\.[A-Za-z_$][\w$]*)*$/.test(s.shown) ? s.shown : '';
  const title = '复现 ' + (named || '这个函数');
  showExport(title, [{ kind: 'info', text: '正在读断点时这次调用的输入…' }], null);
  // ① 这次调用
  const call = sc && s.req && manualPanel ? await manualPanel.evaluateCall({ url: sc.url, source: sc.source, scriptId: sc.scriptId }, s.req, decodedSpansOf.get(sc) ?? []) : null;
  if (seq !== exportSeq) return;
  const lineIn = (src: string, offset: number): number => src.slice(0, Math.max(0, offset)).split('\n').length;
  const callAt = sc && s.req ? shortUrl(sc.url) + ' 第 ' + lineIn(sc.source, s.req.approxStart) + ' 行' : '';
  const ds = discoveredScripts.get(s.fn.scriptId);
  const fsc = ds && typeof ds.source === 'string' ? scripts.find((x) => x.url === ds.url && x.source === ds.source) : scripts.find((x) => x.scriptId === s.fn.scriptId);
  const sl = ds?.startLine ?? fsc?.startLine ?? 0;
  const fnAt = fsc ? shortUrl(fsc.url) + ' 第 ' + (s.fn.lineNumber - sl + 1) + ' 行' : '';
  let args: unknown[] | null = null;
  let expected: unknown;
  let haveExpected = false;
  if (call && call.ok) { try { const v = call.args !== null ? JSON.parse(call.args) : null; if (Array.isArray(v)) args = v; } catch { /* 读到的不是 JSON */ } }
  // 页面算出的结果：只读调用一次；V8 不让（用了 btoa、随机数……）时，用「记录加密调用」记到的同一个函数、同样输入的那次调用的返回值
  let expectedJson: string | null = call && call.ok ? call.expected : null;
  let fromRecord = false, noRecord = '';
  // 返回的是 Promise：等它完成。只读到一部分的，照函数返回的样子写成整个（JSON.parse 过的写不回原文）
  const promise = call && call.ok ? call.promise : null, part: ResultPart = promise && promise.at !== 'no' ? promise.part : { path: [], parsed: false };
  let got: PageResult | null = null, doubt = '', moved = '', unheard = '', threw: string | undefined;
  if (promise) {
    const r = await awaitedResult(promise, title, seq);
    if (seq !== exportSeq) return;
    if (r.again) { showExport(title, [{ kind: 'warn', text: r.again }], null); return; }
    // doubt：读到的没能核对出是断点时这一次的。本地算得出一样的就是同样的输入；没有算、算出来不一样的，照实写
    ({ doubt, moved, unheard, threw } = r);
    if (r.json !== null && r.json !== 'undefined') {
      const value: unknown = JSON.parse(r.json);
      got = { value, ...part };
      expectedJson = part.parsed ? null : JSON.stringify([...part.path].reverse().reduce<unknown>((v, k) => ({ [k]: v }), value));
    } else expectedJson = part.path.length || part.parsed ? null : r.json;
  }
  // 返回 Promise 的：没等到结果、又不是抛了异常的，也看记录里有没有同一次；记录里只有文字，只读到一部分的对不上
  if (sc && call && call.ok && args && expectedJson === null && (!promise || (!got && threw === undefined && !part.path.length && !part.parsed))) {
    const { site, argTexts } = call, at = frameScriptOffset(s.fn);
    const ps = at ? await localTry<(string[] | null)[]>({ job: 'fn-params', code: at.sc.source, offsets: [at.offset] }, 'field', '复现代码：看函数的参数出错') : null;
    if (seq !== exportSeq) return;
    const rec = recordedReturn(cryptoCalls, s.fn, { args, argTexts, params: ps?.[0] ?? null, awaited: !!promise,
      here: (fr) => { const c = frameScriptOffset(fr); return !!c && !!site && c.sc.url === sc.url && c.sc.source === sc.source && c.offset >= site.from && c.offset < site.to; } });
    if ('json' in rec) { expectedJson = rec.json; fromRecord = true; if (promise) { got = { value: JSON.parse(rec.json) }; unheard = ''; } } else noRecord = '。' + rec.no;
  }
  if (expectedJson !== null && expectedJson !== 'undefined') { try { expected = JSON.parse(expectedJson); haveExpected = true; } catch { /* 同上 */ } }
  const callee = named || (call && call.ok ? call.callee : '');
  const whose = fromRecord ? '「记录加密调用」记到的那次调用（输入和断点时这次相同）' : '断点时这次调用的输入';
  const by = promise ? '页面 await 得到的' : '页面算出的', movedLine: ExportLine[] = moved ? [{ kind: 'info', text: moved }] : [];
  // ② 标准算法
  if (call && call.ok && args && haveExpected && typeof expected === 'string' && expected.length >= 8 && !part.path.length) {
    const a = args;
    const rc: RecordedCall = { id: 0, args: a.map((v, i) => ({ name: call.argTexts[i] ?? 'arg' + (i + 1), frame: 0, ...(typeof v === 'string' ? { s: v } : {}) })), ret: { s: expected } };
    const search = await localTry<CallSearch>({ job: 'match-calls', value: expected, calls: [rc], findings: [], maxMs: 1500, slice: false }, 'field', '复现代码：按标准算法核对出错');
    if (seq !== exportSeq) return;
    const m = search?.matches.find((x) => x.how === 'recomputed');
    const std = m ? standardReproCode(m, { callee, args: a.map((v, i) => ({ text: call.argTexts[i] ?? '', value: v })), expected, awaited: !!promise, fnAt, callAt }) : null;
    if (std) {
      showExport(title, [{ kind: 'ok', text: '✅ 标准 ' + std.algo + '：' + whose + '，在本地算出的和' + by + '一样' }, ...movedLine], { name: reproName(callee) + '.js', text: std.code });
      rtLog('info', title + '：标准 ' + std.algo);
      return;
    }
  }
  // ②b 页面调用的就是库自己的函数（sm-crypto 的 sm2.doEncrypt）：照用户的复现.js 用 require 写，不切库的内部（切出来缺打包时的模块加载函数）
  const lc = call && call.ok && args ? libraryCallOf(callee || call.callee, call.calleeKeys, args) : null;
  if (lc && call && call.ok && args) {
    const a = args;
    const code = libraryCallCode(lc, { callee: callee || call.callee, args: a.map((v, i) => ({ text: call.argTexts[i] ?? '', value: v })), expected: expectedJson, fnAt, callAt });
    showExport(title, [{ kind: 'info', text: lc.what + "：写成 require('sm-crypto')，输入照断点时这次的" + (lc.random ? '；每次带随机数，结果每次都不同，没法和页面算出的逐字比' : '；插件里没有 sm-crypto，没有核对') }], { name: lc.method + '.js', text: code });
    rtLog('info', title + '：' + lc.what);
    return;
  }
  // ②c 标准的加密、解密（AES、3DES、SM4……）：看这次调用的值认，不看函数叫什么（cipher-call.ts）。密钥写死在代码里的，切出来以后带上代码里的值再认一次
  const cipherOf = async (pieces?: string[], values?: ExportValues): Promise<CipherCall | null> => (call && call.ok && args
    ? localTry<CipherCall | null>({ job: 'cipher-call', args, got: got ?? (haveExpected ? { value: expected } : null), maxMs: 4000, ...(pieces ? { pieces, values } : {}) }, 'field', '复现代码：按标准的加密、解密核对出错') : null);
  const showCipher = (m: CipherCall): void => {
    if (!call || !call.ok || !args) return;
    // 浏览器自带的 crypto.subtle 都返回 Promise：写 Node 自带的 crypto；别的照用户的习惯写 crypto-js
    const { code } = cipherCallCode(m, { callee, args: args.map((v, i) => ({ text: call.argTexts[i] ?? '', value: v })), expected: expectedJson, awaited: !!promise, doubt: !!doubt && !m.same, fnAt, callAt }, promise ? 'crypto' : 'crypto-js');
    const line: ExportLine = m.same ? { kind: 'ok', text: '✅ 标准 ' + m.name + '：' + whose + '，在本地' + (m.op === 'decrypt' ? '解' : '算') + '出的和' + by + '一样' + alsoText(m) }
      : { kind: 'warn', text: '按标准 ' + m.name + ' 能解出读得通的文字，' + (m.same === null ? '没有拿到页面的结果，没有和页面核对' + (unheard ? '：' + unheard + noRecord : '') : '但和' + by + '不一样：页面返回以前还处理过' + (doubt ? '，或者读到的不是断点时这一次' : '')) };
    showExport(title, [line, ...movedLine], { name: reproName(callee, m.op) + '.js', text: code });
    rtLog('info', title + '：' + line.text);
  };
  const cipher = await cipherOf();
  if (seq !== exportSeq) return;
  // 只有一个分组的流式模式，几种算出来一样：有还原后的代码时，按代码里写的定
  if (cipher && cipher.same !== false && !(cipher.also && typeof fsc?.recovered === 'string')) { showCipher(cipher); return; }
  // ③ 切出页面的代码
  const lines: ExportLine[] = [...movedLine];
  if (!call) lines.push({ kind: 'warn', text: '没有暂停，读不到这次调用的输入' });
  else if (!call.ok) lines.push({ kind: 'warn', text: call.reason });
  else if (call.args === null) lines.push({ kind: 'warn', text: '这次调用的输入读不成纯数据：' + (call.argsReason ?? '') });
  else if (promise) { if (unheard) lines.push({ kind: 'warn', text: '没有拿到页面这次的结果：' + unheard + noRecord }); }
  else if (fromRecord) lines.push({ kind: 'info', text: '页面里不让只读调用它：页面算出的结果取自' + whose });
  else if (call.expected === null) lines.push({ kind: 'warn', text: /副作用/.test(call.expectedReason ?? '') ? 'V8 的只读检查没让调用这个函数（里面有它确认不了安全的写法）；插件不在页面里执行可能有副作用的代码' + noRecord : '页面里调用它没有得到纯数据结果：' + (call.expectedReason ?? '') });
  if (!fsc) { showExport(title, [...lines, { kind: 'bad', text: '这个函数所在的脚本不在「文件」列表里（可能是页面动态生成的代码），切不出它的代码' }], null); return; }
  const line = s.fn.lineNumber - sl;
  const col = s.fn.lineNumber === sl ? s.fn.columnNumber - (ds?.startColumn ?? fsc.startColumn ?? 0) : s.fn.columnNumber;
  const starts = lineStartOffsets(fsc.source);
  if (line < 0 || line >= starts.length || col < 0) { showExport(title, [...lines, { kind: 'bad', text: '函数的位置不在这个脚本里' }], null); return; }
  const offset = starts[line] + col;
  if (typeof fsc.recovered !== 'string') {
    showExport(title, [...lines, { kind: 'info', text: '正在生成 ' + shortUrl(fsc.url) + ' 的还原视图，再从里面切出这个函数…' }], null);
    try { await ensureRestoredView(fsc); } catch (e: any) { rtLog('warn', '复现代码：生成还原视图失败：' + String(e?.message ?? e)); }
    if (seq !== exportSeq) return;
  }
  const pm = restoredPosOf.get(fsc);
  const rs = pm && typeof fsc.recovered === 'string' ? mapRange(pm, 'input-to-gen', offset, offset + 1, fsc.recovered)?.start : undefined;
  if (rs === undefined || typeof fsc.recovered !== 'string') { showExport(title, [...lines, { kind: 'bad', text: '在还原后代码里找不到这个函数' }], null); return; }
  showExport(title, [...lines, { kind: 'info', text: '正在切出这个函数和它依赖的代码…' }], null);
  const plan = await localTry<ReturnType<typeof planFunctionExport>>({ job: 'export-plan', code: fsc.recovered, at: rs + 1 }, 'field', '复现代码：切出它的代码出错');
  if (seq !== exportSeq) return;
  if (!plan) { showExport(title, [...lines, { kind: 'bad', text: '没能切出这个函数' }], null); return; }
  if (!plan.ok) { showExport(title, [...lines, { kind: 'bad', text: plan.message }], null); return; }
  // 读到了输入就交给它（页面算出的结果没有也一样）：不在这个函数自己的帧里时，按定义位置找到页面里的这个函数，在它的闭包里读外层的值
  const known = call && call.ok && call.args !== null ? { args: call.args, expected: expectedJson } : undefined;
  const { probe, values, reasons } = await exportValuesFor(fsc, plan, known, 'field', () => seq === exportSeq);
  if (seq !== exportSeq) return;
  // 页面里没能只读调用它（例如用了 btoa、atob，V8 不让）、也没有记录到的：读到的输入照样写进文件
  const c: ExportCase | null = known ? { args: known.args, ...(known.expected !== null ? { expected: known.expected, ...(doubt ? { doubt: true } : {}) } : {}) }
    : probe && probe.args !== null ? { args: probe.args, ...(probe.expected !== null ? { expected: probe.expected } : {}) } : null;
  const again = !cipher || cipher.also || cipher.same === false ? await cipherOf(plan.pieces.map((p) => p.code), values) : null;
  if (seq !== exportSeq) return;
  if (again && again.same !== false) { showCipher(again); return; }
  if (cipher && cipher.same !== false) { showCipher(cipher); return; }
  const later = !!promise || !!plan.target.async, half = again ?? cipher;
  const waits = later ? waitsForOthers(plan) : null;
  if (waits) {
    if (half) { showCipher(half); return; }
    const there = waits === 'iframe' ? '隐藏的 iframe ' : waits === '别的窗口' ? waits : ' ' + waits + ' ';
    showExport(title, [...lines, { kind: 'bad', text: '这个函数自己不算：它把数据发给' + there.trimEnd() + '，等那边算完发回来。单独切出来只会一直等，没有生成代码。在' + there + '里真正计算的那个函数上下断点，停下后再点「复现代码」' }], null);
    rtLog('info', title + '：要靠' + there + '发回结果');
    return;
  }
  const kinds = classifyMissing(plan, values);
  const head = ['复现 ' + plan.target.label + (fnAt ? '（页面里的函数在 ' + fnAt + '）' : '')];
  const libText = [...new Set(kinds.libs.map((l) => l.lib))].join('、');
  // r(0)、r(4) 这样按编号加载模块的：说清它是什么，不只说「不是纯数据」
  const missingText = (x: ExportExternal): string => {
    const ids = kinds.loaders.get(x.name);
    if (ids) return x.name + '（打包时的模块加载函数：' + ids.slice(0, 3).map((i) => x.name + '(' + i + ')').join('、') + (ids.length > 3 ? ' 等' : '') + ' 是同一个脚本里打包进来的模块）';
    return describeExternal(x) + (reasons.has(x.name) ? '——' + reasons.get(x.name) : '');
  };
  let file: { name: string; text: string }, checked = false;
  if (half && (kinds.other.length || kinds.browser.length)) { showCipher(half); return; }
  if (kinds.browser.length && kinds.node.some((x) => x.subtle)) {
    showExport(title, [...lines, { kind: 'bad', text: '它同时要用 crypto.subtle 和浏览器环境（' + kinds.browser.map((x) => describeExternal(x)).join('、') + '）：Node 里没有后一样，iv8 的说明里没有前一样，单独切出来跑不了，没有生成代码' }], null);
    return;
  }
  if (kinds.other.length) {
    lines.push({ kind: 'warn', text: '还缺页面里的 ' + kinds.other.map(missingText).join('；') + '：这段代码还不能单独运行' });
    file = { name: exportFileName(plan), text: nodeReproFile(plan, values, kinds, c, [...head, '还缺页面里的 ' + kinds.other.map((x) => x.name).join('、') + '，补上之前运行会报错'], later) };
  } else if (kinds.browser.length) {
    const page = call && call.ok && call.page ? call.page : { url: sc?.url ?? fsc.url, userAgent: navigator.userAgent };
    lines.push({ kind: 'info', text: '用到了浏览器环境（' + kinds.browser.map((x) => describeExternal(x)).join('、') + '）：写成 iv8 的 Python 脚本' + (libText ? '，' + libText + ' 从本地 node_modules 读' : '') + '。插件里跑不了 iv8，没有核对' });
    file = { name: plan.target.label.replace(/[^\w$.-]+/g, '_') + '.py', text: iv8ReproFile(plan, values, kinds, c, page, head, later) };
  } else {
    file = { name: exportFileName(plan), text: nodeReproFile(plan, values, kinds, c, head, later) };
    if (kinds.libs.length) lines.push({ kind: 'info', text: '用到了 ' + libText + '：写成了 require，本地装好就能运行；插件里没有这些库，没有核对' });
    else if (c) {
      try {
        const run = async (): Promise<any> => { const res: any = await callSandbox('export-run', { code: buildExportCheck(plan, values, [c.args], { later, node: kinds.node }), later }); return Array.isArray(res) ? res[0] : null; };
        const r0 = await run();
        if (seq !== exportSeq) return;
        const out = r0 ? String(r0.value ?? 'undefined') : '';
        // 页面的结果只读到一部分的，比同样的一部分
        const same = got && r0?.ok ? sameData(out === 'undefined' ? undefined : partOf(JSON.parse(out), part), got.value) : out === c.expected, known = !!got || c.expected !== undefined;
        if (!r0) lines.push({ kind: 'bad', text: '沙箱没有返回结果' });
        else if (!r0.ok && threw && String(r0.error).includes(threw.split('\n')[0])) lines.push({ kind: 'ok', text: '✅ 切出的代码用同样的输入，在沙箱里抛出同样的异常' });
        else if (!r0.ok) lines.push({ kind: 'bad', text: '❌ 切出的代码在沙箱里报错：' + String(r0.error).slice(0, 200) });
        else if (!known) lines.push({ kind: 'info', text: '切出的代码在沙箱里用断点时这次的输入算出：' + out.slice(0, 200) + (promise ? '（没有和页面核对）' : '（页面里没能调用它，没有和页面核对）') });
        else if (same) {
          lines.push({ kind: 'ok', text: '✅ ' + whose + '，切出的代码在沙箱里算出的和' + by + '一样' });
          if (doubt) { checked = true; file.text = nodeReproFile(plan, values, kinds, { args: c.args, expected: c.expected }, head, later); }
        }
        else {
          // 记录到的那次，V8 不让只读调用：常常是带随机数的。同样的输入再算一次，自己就不一样的不说成不一致
          const r1 = fromRecord || promise ? await run() : null;
          if (seq !== exportSeq) return;
          if (r1?.ok && String(r1.value ?? 'undefined') !== out) lines.push({ kind: 'info', text: '切出的代码用同样的输入，每次算出的都不一样（带随机数），没法和页面算出的逐字比。这一次算出：' + out.slice(0, 200) });
          else lines.push({ kind: 'bad', text: '❌ 结果不一致：页面 ' + (got ? JSON.stringify(got.value) : c.expected!).slice(0, 120) + '，切出的代码 ' + out.slice(0, 120) + (fromRecord ? '（页面的是记到的那一次的：它用到的变量后来变过，也会不一样）' : '') });
        }
      } catch (e: any) {
        lines.push({ kind: 'bad', text: '沙箱运行失败：' + String(e?.message ?? e) });
      }
    }
  }
  if (doubt && !checked) lines.push({ kind: 'warn', text: '没能认定页面 await 得到的是不是断点时这一次：' + doubt });
  showExport(title, lines, file);
  rtLog('info', title + '：' + lines.map((l) => l.text).join(' / '));
}

ctxCopy.addEventListener('click', () => {
  contextMenu.classList.remove('visible');
  // 走代码栏自己的复制（按显示的代码文本，不带行号；折叠的部分一并复制）
  document.execCommand('copy');
});

// ─────────────────────────────────────────────────────────────
// Runtime Analysis 模块
// 通过 chrome.runtime.connect 与 Background Service Worker 通信
// Background 负责 chrome.debugger API；Panel 只发命令、收事件
// ─────────────────────────────────────────────────────────────

import type {
  DebuggerPanelMessage,
  DebuggerConnectionStatus,
  DebuggerPausedInfo,
  DiscoveredScript,
  NetworkRequestInfo,
  CallRecordRow, CallRecordFound, CallRecordHooked, CallRecordClimbed,
  CallRecordPlan,
  CallRecordPoint,
  CallRecordFrame,
  CallRecordWatch,
  ScriptParsedInfo,
} from '../debugger/types.js';

// ── DOM refs ──
const rtTabIdEl        = document.getElementById('rt-tab-id')          as HTMLSpanElement;
const rtDebuggerEl     = document.getElementById('rt-debugger-status')  as HTMLSpanElement;
const rtRuntimeEl      = document.getElementById('rt-runtime-status')   as HTMLSpanElement;
const rtPauseEl        = document.getElementById('rt-pause-status')     as HTMLSpanElement;
const rtScriptIdEl     = document.getElementById('rt-script-id')        as HTMLSpanElement;
const rtFunctionEl     = document.getElementById('rt-function-name')    as HTMLSpanElement;
const rtLocationEl     = document.getElementById('rt-location')         as HTMLSpanElement;
const rtLogEl          = document.getElementById('runtime-log')         as HTMLDivElement;

const btnRtConnect     = document.getElementById('btn-rt-connect')     as HTMLButtonElement;
const btnRtDisconnect  = document.getElementById('btn-rt-disconnect')  as HTMLButtonElement;
const btnRtResume      = document.getElementById('btn-rt-resume')      as HTMLButtonElement;
const btnRtClear       = document.getElementById('btn-rt-clear')       as HTMLButtonElement;

// ── State ──
const inspectedWindow = chrome.devtools.inspectedWindow;
const inspectedTabId = inspectedWindow.tabId;
let rtPort: chrome.runtime.Port | null = null;
let vmPanel: ReturnType<typeof initVmPanel> | null = null;
let wasmPanel: ReturnType<typeof initWasmPanel> | null = null;
let rtStatus: DebuggerConnectionStatus = 'disconnected';
let rtRuntimeEnabled = false;
let rtIsPaused = false;
/** 这次暂停命中的插件断点（Debugger.paused 的 hitBreakpoints；只含插件这条调试连接下的断点） */
let rtHitBreakpoints: string[] = [];
/** 这次暂停（记录加密调用时，记录栏和「源代码」侧栏据此说是谁停的） */
let rtPauseInfo: DebuggerPausedInfo | null = null;

/** 用户点了「连接」、还没连上（见下面 requestConnect 的说明）。connectPort 里要读，声明在第一次调用它之前 */
let connectWanted = false;
/** 后台答复过这次连接请求（开始连接、已连接或出错） */
let connectAcked = false;
let connectTimer: number | null = null;
/** 用户自己断开了（点「断开」，或在 Chrome 的提示条上点「取消」）：不再自动连，点「连接」再连（见 autoConnect） */
let connectOff = false;

// ── 初始化：连接到 Background ──
rtTabIdEl.textContent = String(inspectedTabId);
connectPort();

function connectPort(): void {
  if (rtPort) {
    try { rtPort.disconnect(); } catch { /* ignore */ }
    rtPort = null;
  }

  rtPort = chrome.runtime.connect({ name: `ob-recover-panel-${inspectedTabId}` });

  rtPort.onMessage.addListener((msg: any) => {
    if (msg.type === 'debugger-event') {
      handleDebuggerEvent(msg as DebuggerPanelMessage);
    } else if (msg.type === 'breakpoint-response') {
      bpPending.get(Number(msg.requestId))?.({ ok: !!msg.ok, data: msg.data, error: msg.error });
    } else if (msg.type === 'pong') {
      // keep-alive confirmed
    } else if (typeof msg.type === 'string' && (msg.type.startsWith('manual-capture-') || msg.type.startsWith('network-')) && msg.type.endsWith('-response')) {
      manualPanel?.handleResponse(msg);
    } else if (typeof msg.type === 'string' && msg.type.startsWith('vm-trace-') && msg.type.endsWith('-response')) {
      vmPanel?.handleResponse(msg);
    } else if (msg.type === 'call-record-start-response' || msg.type === 'call-record-add-response' || msg.type === 'call-record-open-response') {
      onCallRecordResponse(msg);
    } else if (msg.type === 'call-record-hooks-response') {
      const g = hooksAsks.get(Number(msg.id));
      hooksAsks.delete(Number(msg.id));
      g?.(msg.data ?? null);
    } else if (msg.type === 'get-source-response' && typeof msg.id === 'number') {
      onScriptSourceResponse(msg);
    }
  });

  const port = rtPort;
  rtPort.onDisconnect.addListener(() => {
    // 已经换了新的连接：这是旧连接迟到的断开通知，不能把新连接清掉
    if (rtPort !== port) return;
    // Service Worker 被终止：重连。用户正等着连接时马上重连，否则 1 秒后
    rtPort = null;
    // 后台没了，它下的记录用的断点也没了
    if (callRec.active) { callRec.active = false; callRec.note = '记录已停止（后台断开了）'; updateCallRecBar(); }
    rtLog('warn', 'Background 已断开，正在重连...');
    setTimeout(connectPort, connectWanted ? 50 : 1000);
  });

  // 获取当前状态
  rtPort.postMessage({ type: 'debugger-get-status', tabId: inspectedTabId });
  // 用户点了「连接」、请求还没得到后台的答复（当时连接断着，或请求发给了正在关闭的后台）：连上后补发
  if (connectWanted) rtPort.postMessage({ type: 'debugger-connect', tabId: inspectedTabId });
}

/**
 * 2026-12-04 用户：「有时候打开一个网站按 F12 到 OB 面板点连接没反应，过一会重新点击才连接」。实测与读代码找到三处会丢掉这次点击：
 *   ① 面板界面约 0.14 秒就画出来，主脚本原来约 1.9 秒才执行完、挂上按钮的处理（1.7 秒在算常量表，已在 core/crypto-detect.ts 改掉）：
 *      这中间点了要么落空、要么等到执行完才处理，界面没有反应（见 panel-early.ts）；
 *   ② 后台（Service Worker）闲置 30 秒被 Chrome 关掉，面板 1 秒后才重连，这 1 秒里点「连接」只重连、不发连接请求；
 *   ③ 请求发给了正在关闭的后台，没有人答复。
 * 现在：点了立刻显示「连接中...」；请求记着，连接断了重连后补发；3 秒没有答复再发（最多 3 次），仍没有答复就报错并说明怎么办。
 * 面板开着时每 20 秒给后台发一次消息，后台不再因为闲置被关掉。
 * （connectWanted 等三个变量声明在上面第一次调用 connectPort 之前。）
 */
function sendConnect(): void {
  if (!rtPort) { connectPort(); return; } // 连上后由 connectPort 补发
  try { rtPort.postMessage({ type: 'debugger-connect', tabId: inspectedTabId }); } catch { rtPort = null; connectPort(); }
}
function requestConnect(): void {
  if (rtStatus === 'connected') return;
  connectWanted = true;
  connectAcked = false;
  rtStatus = 'connecting';
  updateRtStatusUI();
  rtLog('info', `正在连接 tab ${inspectedTabId}...`);
  sendConnect();
  if (connectTimer !== null) clearTimeout(connectTimer);
  let tries = 0;
  let toldBusy = false;
  const check = (): void => {
    connectTimer = null;
    if (!connectWanted) return;
    if (connectAcked) {
      // 后台已经在连：等页面答复，不重发（重发会和正在进行的连接冲突）
      if (!toldBusy) { toldBusy = true; rtLog('warn', '已发出连接，页面还没有答复：页面可能正忙（在执行很长的脚本）。连上后这里会显示「已连接」'); }
      connectTimer = window.setTimeout(check, 5000);
      return;
    }
    if (tries < 3) {
      tries++;
      rtLog('warn', `后台还没有答复，再发一次连接请求（第 ${tries} 次）`);
      sendConnect();
      connectTimer = window.setTimeout(check, 3000);
      return;
    }
    connectWanted = false;
    rtStatus = 'error';
    updateRtStatusUI();
    rtLog('error', '连接没有成功：后台一直没有答复。请再点一次「连接」；还不行就关掉 DevTools 重新打开');
    setStatus('连接没有成功：后台没有答复，请再点一次「连接」');
  };
  connectTimer = window.setTimeout(check, 3000);
}
/**
 * 2026-12-17 用户：「点到OB这个面板自动连接」。面板这一页第一次点到它时才加载，加载好就连；以后再点到它（devtools.ts 的 onShown），断着的也连上
 */
function autoConnect(): void {
  if (connectOff || rtStatus === 'connected' || rtStatus === 'connecting') return;
  requestConnect();
}
(window as any).__obShown = autoConnect;
// 保活：给后台发消息会重置它的闲置计时（Chrome 闲置 30 秒关掉 Service Worker，关掉后要重连，状态也要重新取）
setInterval(() => { try { rtPort?.postMessage({ type: 'ping' }); } catch { /* 断了由 onDisconnect 重连 */ } }, 20000);

// 面板关闭：终止分析 Worker，拒绝全部在飞行与排队任务
window.addEventListener('unload', () => { analysisClient.dispose(); });

// ── 事件处理 ──
function handleDebuggerEvent(msg: DebuggerPanelMessage): void {
  const ev = msg.event;

  switch (ev.kind) {
    case 'status-changed': {
      if (connectWanted) {
        // 点了「连接」、后台还没开始连：这是（重）连上后台时报来的旧状态，界面保持「连接中...」
        if (ev.status === 'disconnected' && !ev.error) break;
        connectAcked = true;
        if (ev.status !== 'connecting') { connectWanted = false; if (connectTimer !== null) { clearTimeout(connectTimer); connectTimer = null; } }
      }
      rtStatus = ev.status;
      rtRuntimeEnabled = (ev.status === 'connected');
      if (ev.status === 'disconnected' && ev.error === 'canceled_by_user') connectOff = true;
      // 断点下在插件的调试会话里：会话断开，断点也就没了
      if (ev.status !== 'connected' && userBreakpoints.length) { userBreakpoints.length = 0; markBreakpointRows(activeScript); }
      if (ev.status === 'connected') sendSkipDebuggerSetting();
      updateRtStatusUI();
      if (ev.error) rtLog('error', `状态: ${ev.status} — ${ev.error}`);
      else          rtLog('info', `状态: ${ev.status}`);
      break;
    }

    case 'paused': {
      rtIsPaused = true;
      rtHitBreakpoints = Array.isArray(ev.info?.hitBreakpoints) ? ev.info.hitBreakpoints : [];
      rtPausedScriptId = ev.info?.callFrames?.[0]?.location?.scriptId ?? null;
      rtPauseInfo = ev.info ?? null;
      if (callRec.active || callRec.starting) updateCallRecBar();
      if (Array.isArray(ev.info?.callFrames)) {
        pauseTrail.push({ time: Date.now(), frames: ev.info.callFrames.slice(0, 16).map((f: any) => ({ scriptId: String(f.location?.scriptId ?? ''), lineNumber: f.location?.lineNumber ?? 0, columnNumber: f.location?.columnNumber ?? 0 })) });
        if (pauseTrail.length > 300) pauseTrail.splice(0, pauseTrail.length - 300);
      }
      pauseLog('event: paused');
      pauseSeq++;
      updateRtPauseUI(ev.info);
      // 2026-12-05 用户：「第二个断点过了好一会才有紫色高亮」。收到暂停就先标出断点行、跳过去；分析完、右栏重算之后会再标一次
      { const top = ev.info?.callFrames?.[0]; if (top?.location?.scriptId) revealPause({ scriptId: String(top.location.scriptId), location: { lineNumber: top.location.lineNumber ?? 0, columnNumber: top.location.columnNumber ?? 0 } }, true); }
      manualPanel?.onPaused(ev.info);
      selEvalPauseChanged();
      break;
    }

    case 'resumed': {
      pauseLog('event: resumed');
      rtIsPaused = false;
      rtHitBreakpoints = [];
      rtPausedScriptId = null;
      rtPauseInfo = null;
      if (callRec.active || callRec.starting) updateCallRecBar();
      rtPauseEl.textContent = '运行中';
      rtPauseEl.className = 'rt-value rt-badge running';
      rtScriptIdEl.textContent = '—';
      rtFunctionEl.textContent = '—';
      rtLocationEl.textContent = '—';
      btnRtResume.disabled = true;
      btnRtResume.hidden = true;
      updateRtStatusUI();
      rtLog('event', '▶ 执行已恢复');
      manualPanel?.onResumed();
      selEvalPauseChanged();
      break;
    }

    case 'call-finished': {
      manualPanel?.onCallFinished(ev.id, ev.outcome);
      break;
    }

    case 'script-parsed': {
      noteScriptParsed(ev.info);
      const url = ev.info.url ? ev.info.url.split('/').pop() || ev.info.url : '(inline)';
      rtLog('event', `脚本已解析: [${ev.info.scriptId}] ${url}`);
      break;
    }

    case 'context-created': {
      rtRuntimeEnabled = true;
      rtRuntimeEl.textContent = '已启用';
      rtRuntimeEl.className = 'rt-value rt-badge enabled';
      rtLog('event', `执行上下文已创建: ${ev.context?.origin || ''}`);
      break;
    }

    case 'log': {
      rtLog(ev.level, ev.message);
      break;
    }

    case 'antidebug-anonymous': {
      // 2026-12-04（mashangpa 第 8 题）：第一次就提示，不等到风暴（定时器每秒一次的达不到风暴的门槛，但 DevTools 每秒都会停一下）
      rtLog('warn', '页面在用 Function / eval 生成的匿名脚本执行 debugger（反调试）。插件每次停一下立刻继续，定时出现的会按内容设为不再暂停；要完全不停，请在 DevTools 设置 → 忽略列表 → 勾选「来自 eval 或控制台的匿名脚本」');
      const banner = document.getElementById('antidebug-banner');
      if (banner && !antidebugBannerClosed) banner.hidden = false;
      break;
    }

    case 'antidebug-hold': {
      // 2026-12-06 jianyu360：风暴停不下来，后台没有再让页面继续（见 cdp-client.ts 的 HOLD_COUNT）。显示怎么办，和一个继续的按钮
      const hold = document.getElementById('antidebug-hold');
      const cnt = document.getElementById('antidebug-hold-count');
      if (cnt) cnt.textContent = ev.seconds + ' 秒内 ' + ev.count + ' 次' + (ev.recursion ? '，是递归生成的' : '');
      if (hold) hold.hidden = false;
      const banner = document.getElementById('antidebug-banner');
      if (banner) banner.hidden = true;
      break;
    }

    case 'antidebug-released': {
      const hold = document.getElementById('antidebug-hold');
      if (hold) hold.hidden = true;
      break;
    }

    case 'script-flood': {
      // 2026-12-18 用户（datasearch.nmpa.gov.cn）：「停收」。插件这个会话的 Debugger 关了，下的断点随它没了；刷新、跳转后重新打开（见 page-reset）
      rtLog('warn', '主页面 ' + ev.seconds + ' 秒内新建了 ' + ev.count + ' 段很短的匿名脚本（反调试），插件停收了脚本通知；刷新页面后重新开始');
      const flood = document.getElementById('script-flood');
      if (flood) flood.hidden = false;
      for (const id of ['antidebug-banner', 'antidebug-hold']) { const b = document.getElementById(id); if (b) b.hidden = true; }
      if (userBreakpoints.length) { userBreakpoints.length = 0; markBreakpointRows(activeScript); }
      break;
    }

    case 'antidebug-storm': {
      // 2026-12-01：反调试风暴。插件已忽略匿名脚本，DevTools 那边要用户勾选一次（扩展改不了 DevTools 的设置）
      rtLog('warn', `页面在 ${ev.seconds} 秒内 ${ev.count} 次执行匿名脚本里的 debugger（反调试）。请在 DevTools 设置 → 忽略列表 → 勾选「来自 eval 或控制台的匿名脚本」，然后刷新页面`);
      const banner = document.getElementById('antidebug-banner');
      if (banner) banner.hidden = false;
      break;
    }

    case 'script-discovered': {
      // Phase 2: 新脚本已获取源码
      handleScriptDiscovered(ev.script);
      break;
    }

    case 'network-request': {
      onNetworkRequest(ev.request);
      break;
    }

    case 'network-request-extra': {
      onRequestCookies(ev.requestId, ev.cookies, ev.httpOnly, ev.headers, ev.httpOnlyAt);
      break;
    }

    case 'network-response': {
      // 2026-12-03 路线第 8 项：返回头到了，记下状态码与类型（重定向时同一个 requestId 有几次：返回头是最后那一次的）
      const r = [...requests].reverse().find((x) => x.requestId === ev.requestId);
      if (r) {
        const was = reqCatOf(r);
        r.status = ev.status; r.mimeType = ev.mimeType;
        if (ev.cached) r.cached = true;
        // 返回的是 WebAssembly 模块：类型变成 Wasm，列表按勾选的类型重画
        if (reqCatOf(r) !== was) { reqRowOf.delete(r); scheduleRequests(); }
      }
      break;
    }

    case 'network-set-cookie': {
      onSetCookie(ev);
      break;
    }

    case 'network-document-html': {
      // 只读一遍 HTML，「瑞数」一节每次显示都用这一份（直接返回 200 的业务页面可能很长，用到时才读）
      let facts: ChallengeFacts | null = null;
      const page: ChallengePage = { requestId: ev.requestId, url: ev.url, status: ev.status, html: ev.html, ...(ev.truncated ? { truncated: true } : {}), get facts() { return (facts ??= challengeFacts(ev.html, ev.url)); }, at: Date.now(), round: ev.round ?? null, ...(ev.river ? { river: true } : {}), ...(ev.prev ? { prev: ev.prev } : {}) };
      const keep = (m: Map<string, ChallengePage>, max: number): void => { m.delete(ev.requestId); m.set(ev.requestId, page); while (m.size > max) m.delete(m.keys().next().value as string); };
      if (ev.status !== 200) keep(challengePages, 8);
      if (ev.river || ev.status === 412) keep(riverPages, 24);
      // 挑战页之后重新打开的文档、瑞数的页面要列出来（listedOne）。看过 HTML 才认得出，这一行可能已经有了：补上标签
      if (ev.river) for (const x of requests) {
        const row = x.requestId === ev.requestId && riverDoc(x) ? reqRowOf.get(x) : undefined;
        if (row && !row.querySelector('.river') && !challengeBefore(x)) row.querySelector('.req-url')?.before(riverTag());
      }
      scheduleRequests();
      break;
    }

    case 'round-stage2-start':
    case 'round-stage2-doc':
    case 'round-stage2-script':
    case 'round-stage2-request':
    case 'round-stage2-sample': {
      onRoundStage2(ev);
      // 第一页接着重新打开了：列表改成列重新打开的那一次
      if (ev.kind === 'round-stage2-start' || ev.kind === 'round-stage2-doc') scheduleRequests();
      break;
    }

    case 'round-page-script':
    case 'round-page-request':
    case 'round-page-sample': {
      onRoundPage(ev);
      break;
    }

    case 'network-challenge-script': {
      challengeScripts.delete(ev.url);
      challengeScripts.set(ev.url, { url: ev.url, documentURL: ev.documentURL, status: ev.status, source: ev.source, ...(ev.truncated ? { truncated: true } : {}), at: Date.now() });
      while (challengeScripts.size > 8) challengeScripts.delete(challengeScripts.keys().next().value as string);
      // 2026-12-07 指令 B：按「这一次加载 + 地址」再留一份，导出这一轮时和挑战页按 loaderId 配对（同一个地址的后一轮不会顶掉前一轮）
      if (ev.loaderId) {
        roundBundles.set(ev.loaderId + '|' + ev.url, { url: ev.url, loaderId: ev.loaderId, source: ev.source, ...(ev.truncated ? { truncated: true } : {}) });
        while (roundBundles.size > 32) roundBundles.delete(roundBundles.keys().next().value as string);
      }
      listChallengeScripts();
      break;
    }

    case 'page-reset': {
      // 停收脚本通知的，页面换了就重新收（cdp-client.ts 的 resumeScriptNotices）；断开了也不再显示
      { const flood = document.getElementById('script-flood'); if (flood) flood.hidden = true; }
      handlePageReset(ev.reason);
      break;
    }

    case 'manual-capture': {
      manualPanel?.onRecord(ev.record);
      break;
    }

    // 2026-12-04 路线第 6 项：虚拟机记录
    case 'vm-trace-rows':
    case 'vm-trace-need-reader':
    case 'vm-trace-stopped': {
      vmPanel?.onEvent(ev);
      break;
    }

    // 2026-12-05 记录加密调用
    case 'call-record-rows':
    case 'call-record-found':
    case 'call-record-muted':
    case 'call-record-climbed':
    case 'call-record-stopped': {
      onCallRecordEvent(ev);
      break;
    }

    // 2026-12-04 路线第 7 项：页面编译了一个 WASM 模块
    case 'wasm-module': {
      void wasmPanel?.onModule(ev);
      break;
    }
  }
}

function updateRtStatusUI(): void {
  const labels: Record<DebuggerConnectionStatus, string> = {
    disconnected: '未连接',
    connecting:   '连接中...',
    connected:    '已连接',
    error:        '错误',
  };
  rtDebuggerEl.textContent = labels[rtStatus] || rtStatus;
  rtDebuggerEl.className = `rt-value rt-badge ${rtStatus}`;

  const isConnected = rtStatus === 'connected';
  btnRtConnect.disabled    = isConnected || rtStatus === 'connecting';
  btnRtDisconnect.disabled = !isConnected;
  // 工具栏只显示当前能用的那个：未连接时「连接」，已连接时「断开」
  btnRtConnect.hidden    = isConnected;
  btnRtDisconnect.hidden = !isConnected;

  if (isConnected) {
    rtRuntimeEl.textContent = '已启用';
    rtRuntimeEl.className   = 'rt-value rt-badge enabled';
  } else {
    rtRuntimeEl.textContent = '—';
    rtRuntimeEl.className   = 'rt-value rt-badge';
    rtIsPaused = false;
    rtPauseInfo = null;
    updateCallRecBar();
    manualPanel?.onResumed();
    rtPauseEl.textContent = '—';
    rtPauseEl.className = 'rt-value rt-badge';
    btnRtResume.disabled = true;
    btnRtResume.hidden = true;
  }
  renderRtPill();
}

/** 工具栏的调试器状态标签：未连接 / 连接中 / 已连接 / 已暂停 合成一个 */
function renderRtPill(): void {
  const pill = document.getElementById('btn-rt-details');
  if (!pill) return;
  const paused = rtStatus === 'connected' && rtIsPaused;
  pill.dataset.state = paused ? 'paused' : rtStatus;
  if (paused) {
    rtDebuggerEl.textContent = '已暂停';
    rtDebuggerEl.className = 'rt-value rt-badge paused';
  }
  pill.title = (paused ? rtPauseEl.textContent : rtDebuggerEl.textContent) + '（点击展开详情：Script ID / 函数 / 位置 / 日志）';
}

function updateRtPauseUI(info: DebuggerPausedInfo): void {
  rtPauseEl.textContent = `已暂停 (${info.reason})`;
  rtPauseEl.className = 'rt-value rt-badge paused';

  const topFrame = info.callFrames[0];
  if (topFrame) {
    rtScriptIdEl.textContent = topFrame.location.scriptId || '—';
    rtFunctionEl.textContent = topFrame.functionName || '(anonymous)';
    rtLocationEl.textContent =
      `L${(topFrame.location.lineNumber + 1)}:C${topFrame.location.columnNumber}`;
  }

  btnRtResume.disabled = false;
  btnRtResume.hidden = false;
  renderRtPill();

  // 打印调用栈
  rtLog('paused', `⏸ 已暂停 (${info.reason})`);
  info.callFrames.forEach((cf, i) => {
    const fn = cf.functionName || '(anonymous)';
    const loc = `L${cf.location.lineNumber + 1}:C${cf.location.columnNumber}`;
    const url = cf.url ? cf.url.split('/').pop() || cf.url : `script:${cf.location.scriptId}`;
    rtLog('info', `  ${i === 0 ? '▶' : ' '} ${fn} @ ${url} ${loc}`);
  });
}

// ── 按钮事件 ──
btnRtConnect.addEventListener('click', () => { connectOff = false; requestConnect(); });
// 等这个脚本整个执行完再连：现在就调，requestConnect 会用到下面还没初始化的变量（实测抛 ReferenceError，整个面板脚本停在这里）
setTimeout(autoConnect, 0);

btnRtDisconnect.addEventListener('click', () => {
  connectOff = true;
  if (!rtPort) return;
  rtPort.postMessage({ type: 'debugger-disconnect', tabId: inspectedTabId });
});

btnRtResume.addEventListener('click', () => {
  if (!rtPort || !rtIsPaused) return;
  rtPort.postMessage({ type: 'debugger-resume', tabId: inspectedTabId });
});

btnRtClear.addEventListener('click', () => {
  rtLogEl.innerHTML = '';
});

// ── 日志工具 ──
function rtLog(level: 'info' | 'warn' | 'error' | 'paused' | 'event', message: string): void {
  const now = new Date();
  const time = `${String(now.getHours()).padStart(2, '0')}:` +
               `${String(now.getMinutes()).padStart(2, '0')}:` +
               `${String(now.getSeconds()).padStart(2, '0')}`;

  const entry = document.createElement('div');
  entry.className = `rt-log-entry ${level}`;
  entry.innerHTML =
    `<span class="rt-time">${time}</span>` +
    `<span class="rt-msg">${esc(message)}</span>`;

  rtLogEl.appendChild(entry);

  // 保留最多 300 条
  while (rtLogEl.children.length > 300) {
    rtLogEl.removeChild(rtLogEl.firstChild!);
  }

  // 滚动到底部
  rtLogEl.scrollTop = rtLogEl.scrollHeight;
}

// ═══════════════════════════════════════════════════════════════════════════
// Phase 2: Decoder Discovery
// ═══════════════════════════════════════════════════════════════════════════

const decTotalEl      = document.getElementById('dec-total')      as HTMLSpanElement;
const decAnalyzedEl   = document.getElementById('dec-analyzed')   as HTMLSpanElement;
const decCandidatesEl = document.getElementById('dec-candidates') as HTMLSpanElement;
const decHighEl       = document.getElementById('dec-high')       as HTMLSpanElement;
const decCallsEl      = document.getElementById('dec-calls')      as HTMLSpanElement;
const decoderListEl   = document.getElementById('decoder-list')   as HTMLDivElement;
const btnRefreshEl    = document.getElementById('btn-refresh-discovery') as HTMLButtonElement;

btnRefreshEl.addEventListener('click', () => { void refreshDecoderDiscovery(); });

/**
 * 处理新发现的脚本（已获取源码）
 *
 * Phase 4.7：静态分析改为在 Worker 中异步执行。本函数不再阻塞主线程，
 * 记账、统计与渲染的代码与之前逐行一致，只是移到分析结果返回之后。
 */
function handleScriptDiscovered(script: DiscoveredScript): void {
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

  const selected = !!activeScript && activeScript.url === script.url;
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
      anonDuplicates++;
      if (anonDuplicates === 1 || anonDuplicates % 100 === 0) rtLog('info', `匿名脚本 ${script.scriptId} 与脚本 ${first} 内容相同，不重复分析（已跳过 ${anonDuplicates} 段；选中或断点停在里面时再分析）`);
      scheduleDecoderList();
      return;
    }
    anonSourceFirst.set(script.source, script.scriptId);
  }
  // 静态分析（Worker 线程；同一 scriptId 只分析一次）；选中的脚本作为优先任务排到最前面（队列满也收下），不用等页面上其他脚本分析完
  void analyzeAndMerge(script, false, selected);
}

/** 2026-11-30：面板里选中的脚本优先分析（排在页面上其他脚本前面） */
function prioritizeActiveAnalysis(): void {
  if (!activeScript) return;
  for (const d of discoveredScripts.values()) if (d.url === activeScript.url && !d.analyzed) bringAnalysisToFront(d.scriptId);
}

/**
 * 取回分析结果并合并。结果回来时校验脚本身份，避免页面刷新后把旧结果写进新状态。
 */
async function analyzeAndMerge(script: DiscoveredScript, force: boolean, priority = false): Promise<void> {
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
  manualPanel?.onScriptAnalyzed(script.scriptId);
  // 2026-12-02 不下断点也能解码：分析完的正是选中的脚本
  tryDecodeWithoutPause();
}

/**
 * 2026-12-02 用户：「剑鱼标讯这个案例我下断点解析完后有点卡」。真实网站实测：页面的反调试不停生成匿名脚本，每个分析完都把 Decoder 页的
 * 候选列表整张重建（几百张卡片、十几万个节点），Decoder 页没打开也建：暂停中空闲 8 秒里 4.2 秒在重建它，滚动右栏时单次卡顿到 748ms。
 * 改为：分析完只记下「要更新」，统计最多每 800ms 更新一次；列表只在 Decoder 页显示时画（打开它时补画），最多列 DECODER_LIST_MAX 个候选，
 * 卡片的详情（识别依据、依赖、调用位置）点开时才生成
 */
let decoderDirty = false;
let decoderTimer: number | null = null;
const DECODER_LIST_MAX = 200;
function decoderPaneVisible(): boolean {
  const dock = document.getElementById('dock');
  const pane = document.querySelector('.dock-pane[data-pane=decoder]') as HTMLElement | null;
  return !!dock && !!pane && !pane.hidden && dock.dataset.open === 'true';
}
function scheduleDecoderList(): void {
  decoderDirty = true;
  if (decoderTimer !== null) return;
  decoderTimer = window.setTimeout(() => {
    decoderTimer = null;
    updateDecoderStats();
    if (decoderPaneVisible()) { decoderDirty = false; renderDecoderList(); }
  }, 800);
}
{
  const dock = document.getElementById('dock');
  // 打开底部面板、切到 Decoder 页：有没画的更新就马上画
  if (dock) new MutationObserver(() => { if (decoderDirty && decoderPaneVisible()) { decoderDirty = false; updateDecoderStats(); renderDecoderList(); } })
    .observe(dock, { attributes: true, subtree: true, attributeFilter: ['data-open', 'data-pane', 'hidden'] });
}

/**
 * 更新统计信息
 */
function updateDecoderStats(): void {
  const analyzed = Array.from(discoveredScripts.values()).filter(s => s.analyzed).length;
  const high = allCandidates.filter(c => c.confidence === 'high').length;
  const totalCalls = allCandidates.reduce((sum, c) => sum + (c.callSitesTotal ?? c.callSites.length), 0);

  decTotalEl.textContent = String(discoveredScripts.size);
  decAnalyzedEl.textContent = String(analyzed);
  decCandidatesEl.textContent = String(allCandidates.length);
  decHighEl.textContent = String(high);
  decCallsEl.textContent = String(totalCalls);
}

/**
 * 渲染候选解码器列表
 */
function renderDecoderList(): void {
  decoderListEl.innerHTML = '';

  if (allCandidates.length === 0) {
    decoderListEl.innerHTML = '<div class="empty-state">未发现候选解码函数</div>';
    return;
  }

  // 按置信度排序
  const sorted = [...allCandidates].sort((a, b) => {
    const order = { high: 3, medium: 2, low: 1 };
    return order[b.confidence] - order[a.confidence];
  });

  for (const cand of sorted.slice(0, DECODER_LIST_MAX)) {
    const card = document.createElement('div');
    card.className = 'decoder-card';

    const header = document.createElement('div');
    header.className = 'decoder-card-header';
    let built = false;
    header.onclick = () => {
      if (!built) { card.appendChild(decoderCardBody(cand)); built = true; }
      card.classList.toggle('open');
    };

    const left = document.createElement('div');
    left.className = 'decoder-card-left';

    const name = document.createElement('span');
    name.className = 'decoder-name';
    name.textContent = cand.name || '(anonymous)';

    const badges = document.createElement('div');
    badges.className = 'decoder-badges';

    const confBadge = document.createElement('span');
    confBadge.className = `decoder-badge ${cand.confidence}`;
    confBadge.textContent = cand.confidence;

    const callBadge = document.createElement('span');
    callBadge.className = 'decoder-badge';
    callBadge.textContent = `${cand.callCount} calls`;
    callBadge.style.background = '#3a3a5a';
    callBadge.style.color = '#a0a0e0';

    badges.appendChild(confBadge);
    badges.appendChild(callBadge);

    left.appendChild(name);
    left.appendChild(badges);

    const toggle = document.createElement('span');
    toggle.className = 'decoder-toggle';
    toggle.textContent = '▶';

    header.appendChild(left);
    header.appendChild(toggle);

    card.appendChild(header);
    decoderListEl.appendChild(card);
  }
  if (sorted.length > DECODER_LIST_MAX) {
    const more = document.createElement('div');
    more.className = 'empty-state';
    more.textContent = '只列出可信度最高的 ' + DECODER_LIST_MAX + ' 个，还有 ' + (sorted.length - DECODER_LIST_MAX) + ' 个候选没有列出';
    decoderListEl.appendChild(more);
  }
}

/** 一张候选卡片的详情（点开时才生成） */
function decoderCardBody(cand: CandidateDecoder): HTMLElement {
    const body = document.createElement('div');
    body.className = 'decoder-card-body';

    // 基本信息
    body.innerHTML += `
      <div class="decoder-info-row"><strong>类型:</strong> ${cand.kind}</div>
      <div class="decoder-info-row"><strong>参数:</strong> ${cand.paramCount} (${cand.paramNames.join(', ')})</div>
      <div class="decoder-info-row"><strong>位置:</strong> ${cand.location.startLine}:${cand.location.startColumn}</div>
    `;

    // 证据
    if (cand.evidence.length > 0) {
      const evSection = document.createElement('div');
      evSection.className = 'decoder-evidence';
      evSection.innerHTML = '<div class="decoder-evidence-title">识别依据:</div>';
      const evList = document.createElement('ul');
      evList.className = 'evidence-list';
      for (const ev of cand.evidence) {
        const li = document.createElement('li');
        li.textContent = ev;
        evList.appendChild(li);
      }
      evSection.appendChild(evList);
      body.appendChild(evSection);
    }

    // 依赖
    if (cand.dependencies.length > 0) {
      const depsSection = document.createElement('div');
      depsSection.className = 'decoder-deps';
      depsSection.innerHTML = '<div class="decoder-evidence-title">依赖:</div>';
      for (const dep of cand.dependencies) {
        const depItem = document.createElement('div');
        depItem.className = 'dep-item';
        depItem.innerHTML = `<code>${dep.name}</code> — ${dep.description}`;
        depsSection.appendChild(depItem);
      }
      body.appendChild(depsSection);
    }

    // 调用位置（最多显示 5 个；分析结果里每个候选也只带前 5 个，总数是 callSitesTotal）
    const callTotal = cand.callSitesTotal ?? cand.callSites.length;
    if (cand.callSites.length > 0) {
      const callsSection = document.createElement('div');
      callsSection.className = 'decoder-calls';
      callsSection.innerHTML = `<div class="decoder-evidence-title">调用位置 (${callTotal}):</div>`;
      const limit = Math.min(5, cand.callSites.length);
      for (let i = 0; i < limit; i++) {
        const site = cand.callSites[i];
        const callItem = document.createElement('div');
        callItem.className = 'call-item';
        callItem.innerHTML = `${site.location.startLine}:${site.location.startColumn} — <code>${site.callText}</code>`;
        callsSection.appendChild(callItem);
      }
      if (callTotal > limit) {
        callsSection.innerHTML += `<div class="call-item" style="color:#606060">... 还有 ${callTotal - limit} 个</div>`;
      }
      body.appendChild(callsSection);
    }
    return body;
}

/**
 * 刷新：重新分析所有已获取源码的脚本（强制重新分析，仍走同一队列）
 */
async function refreshDecoderDiscovery(): Promise<void> {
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

// ═══════════════════════════════════════════════════════════════════════════
// 断点取得的解码值：Phase 3.2 验证 + Phase 4 位置级替换
// 2026-12-02 用户：「capture这个模块我感觉用不到，能不能不要了」——Capture 页（自动捕获）已去掉。
// 手动断点面板取得的值照常经过验证、预检，按位置替换进右栏；页面传来的值一律视为不可信：只用 textContent 渲染，绝不用 innerHTML
// ═══════════════════════════════════════════════════════════════════════════

// 页面刷新后，刷新前发现的脚本不再是「当前脚本」：这些 scriptId 上的旧记录会被判为 stale-script
const retiredScriptIds = new Set<string>();

function currentValidationScripts(): ValidationScript[] {
  const out: ValidationScript[] = [];
  for (const s of discoveredScripts.values()) {
    if (!s.source || retiredScriptIds.has(s.scriptId)) continue;
    out.push({ scriptId: s.scriptId, source: s.source, url: s.url, startLine: s.startLine, startColumn: s.startColumn });
  }
  return out;
}

// Phase 4.5：手动断点模式的求值记录（解码值、页面缓存、沙箱）
let manualPanel: ManualPanel | null = null;
function allCaptures(): DecoderCapture[] {
  return manualPanel ? manualPanel.getCaptures() : [];
}

/** 解码函数门槛（设置 → 手动断点；原来在 Capture 页）：默认只用高可信度，下一次断点起生效 */
const MIN_CONF_KEY = 'ob_recover_min_confidence';
const minConfSel = document.getElementById('opt-min-confidence') as HTMLSelectElement | null;
let minConfidence: 'high' | 'medium' = localStorage.getItem(MIN_CONF_KEY) === 'medium' ? 'medium' : 'high';
if (minConfSel) minConfSel.value = minConfidence;
minConfSel?.addEventListener('change', () => {
  minConfidence = minConfSel.value === 'medium' ? 'medium' : 'high';
  localStorage.setItem(MIN_CONF_KEY, minConfidence);
  rtLog('info', '解码函数门槛：' + (minConfidence === 'medium' ? '高和中等可信度' : '只用高可信度') + '（下一次断点起生效）');
});

type RuntimeResolution =
  | { kind: 'ok'; runtime: DiscoveredScript }
  | { kind: 'none-selected' | 'missing' | 'ambiguous' | 'not-analyzed' | 'analysis-failed'; message: string };

/**
 * 面板左侧脚本只有 URL 和源码：在当前文档内仍然有效的运行时脚本里按「URL + 源码完全相等」唯一匹配。
 * 过期（已退役）、缺失、重名且源码相同都给出具体状态，不猜。验收脚本经 __obRecoverPanel.resolveSelected 读它
 */
function resolveSelectedRuntimeScript(script: Script | null): RuntimeResolution {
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
function tryDecodeWithoutPause(): void {
  try {
    if (rtStatus !== 'connected') return;
    const r = resolveSelectedRuntimeScript(activeScript);
    if (r.kind === 'ok') void manualPanel?.decodeWithoutPause(r.runtime.scriptId);
  } catch { /* 面板还在初始化 */ }
}

/**
 * 2026-12-06 nhsa（app.js 3.4 MB，字符串表混淆）：signData、appCode、x-tif-signature 这些名字在原文里是 a4_0x3a5d(0x1708) 这样的解码调用，
 * 原文里只在字符串数组里有一个 'signData'，找不到写它的代码；以前要用户在左侧选中它（不下断点解码）或下断点，字段溯源才找得到写入位置。
 * 能不能不下断点解码这个脚本：调试器连着、还没有解码值、对得上当前文档里的脚本、静态分析认出了解码函数（门槛与设置里的相同）。
 * 能：返回当前文档里的脚本编号
 */
function decodableWithoutPause(sc: Script): { runtimeId: string } | { analyzing: DiscoveredScript } | null {
  if (!manualPanel || rtStatus !== 'connected' || allCaptures().some((c) => c.scriptUrl === sc.url)) return null;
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
/** 等一个脚本的静态分析做完（成功或失败），先把它排到分析队列最前面；最多等 limitMs。false：alive() 不再成立 */
async function waitAnalyzed(d: DiscoveredScript, alive: () => boolean, limitMs = 90_000): Promise<boolean> {
  bringAnalysisToFront(d.scriptId);
  const t0 = Date.now();
  while (!d.analyzed && !d.analysisError && !retiredScriptIds.has(d.scriptId) && Date.now() - t0 < limitMs) {
    await new Promise((res) => setTimeout(res, 300));
    if (!alive()) return false;
  }
  return true;
}
/**
 * 不下断点解码一个脚本（与选中它时同一条路：页面里只读核对、沙箱补出全部调用、应用到右栏），等它做完；返回解出的值的个数。
 * 解码函数不在脚本顶层（读不到）、页面正暂停、自动解码关着时什么也不做，和原来一样
 */
async function decodeForField(sc: Script, runtimeId: string): Promise<number> {
  const t0 = performance.now();
  await manualPanel!.decodeWithoutPause(runtimeId);
  const got = allCaptures().filter((c) => c.scriptUrl === sc.url).length;
  if (got) rtLog('info', '字段溯源：不下断点解码 ' + scriptLabel(sc) + '，' + got + ' 个值，' + Math.round(performance.now() - t0) + ' ms');
  return got;
}

/** 页面刷新或跳转：旧 scriptId 全部失效，在飞行与排队的分析任务作废，候选等新文档的脚本重新发现（调试器断开不用处理：后台已记日志） */
function handlePageReset(reason: string): void {
  if (!reason.startsWith('page')) return;
  docUrls.clear();
  docStartedAt = Date.now();
  for (let i = userBreakpoints.length - 1; i >= 0; i--) if (!userBreakpoints[i].url && !userBreakpoints[i].scriptHash) userBreakpoints.splice(i, 1);
  rtLog('warn', '页面已刷新或跳转：刷新前的脚本编号作废，等新文档的脚本重新发现');
  // 2026-12-06：这次跳转的文档请求在页面重置之前就发出了：它（和它之后发的）留着，列表勾了「文档」时要有它
  let doc: NetworkRequestInfo | undefined;
  for (let i = requests.length - 1; i >= 0 && !doc; i--) if (requests[i].type === 'Document') doc = requests[i];
  const keep = doc && Date.now() - doc.time < 30_000 ? doc : undefined;
  // 字段怎么变（每个请求都换、跟着页面加载换）要和刷新前的值比：这次页面加载的请求留一份
  archiveLoad(keep);
  clearRequests(keep);
  cryptoCalls.length = 0;
  nativeCalls.length = 0;
  primCalls.length = 0;
  // 记录着时刷新：新文档里在页面的脚本之前就盯上了浏览器自带的函数，「页面已经换掉了」不再成立
  if (callRec.active) callRec.hooked = '';
  recentValuesKept = null;
  pageDocsKept = null;
  liveHtmlKept = null;
  updateCallRecBar();
  // 页面换了文档：摘要核对的结果（页面加载的 CryptoJS 可能不同）重新做
  cryptoVectorsBy.clear();
  for (const id of discoveredScripts.keys()) retiredScriptIds.add(id);
  forgetUnlisted();
  manualPanel?.onPageReset();
  vmPanel?.onPageReset();
  wasmPanel?.onPageReset();
  analysisClient.cancelAll('页面已刷新，分析任务已取消');
  discoveredScripts.clear();
  overflowWaiting.clear();
  anonSourceFirst.clear();
  anonDuplicates = 0;
  allCandidates.length = 0;
  scheduleDecoderList();
}

// ── 2026-12-04 路线第 6 项：「虚拟机」页 ──
/** 选中脚本在当前文档里对应的调试器脚本（按 URL 与源码；不要求静态分析完成） */
function liveScriptOf(sc: Script): { d: any | null; why: string } {
  if (rtStatus !== 'connected') return { d: null, why: '先点「连接」' };
  const live = [...discoveredScripts.values()].filter((d) => !retiredScriptIds.has(d.scriptId) && d.url === sc.url && d.source === sc.source);
  if (live.length === 1) return { d: live[0], why: '' };
  return { d: null, why: live.length ? '当前文档里有 ' + live.length + ' 个 URL 与源码都相同的脚本，无法确定是哪一个' : '调试器还没在当前文档里看到这个脚本（必要时刷新页面）' };
}
vmPanel = initVmPanel({
  tabId: inspectedTabId,
  getPort: () => rtPort,
  selected: () => {
    const sc = activeScript;
    if (!sc) return null;
    const { d, why } = liveScriptOf(sc);
    return { name: shortUrl(sc.url), runtimeId: d ? d.scriptId : null, why, interpreters: (sc as any)._interpreters ?? [], startLine: d?.startLine ?? 0, startColumn: d?.startColumn ?? 0, noView: typeof sc.recovered !== 'string' };
  },
  reader: (req) => {
    const ds = discoveredScripts.get(req.scriptId);
    if (!ds || typeof ds.source !== 'string') return { error: '面板没有这个脚本的源码（脚本 ' + req.scriptId + '）' };
    const sl = ds.startLine ?? 0, scol = ds.startColumn ?? 0;
    const line = req.lineNumber - sl;
    const col = line === 0 ? req.columnNumber - scol : req.columnNumber;
    const starts = lineStartOffsets(ds.source);
    if (line < 0 || line >= starts.length || col < 0) return { error: '位置不在这个脚本里' };
    const { ast } = getScriptAst({ scriptId: ds.scriptId, source: ds.source, url: ds.url, startLine: sl, startColumn: scol });
    if (!ast) return { error: '脚本源码解析不了' };
    const sc: any = scripts.find((x) => x.url === ds.url && x.source === ds.source);
    const r = buildCallReader(ds.source, ast as any, starts[line] + col, sc?._interpreters ?? []);
    return 'error' in r ? r : { expr: r.expr, resultExpr: r.resultExpr, parts: r.parts };
  },
  jump: (loc) => jumpToFunction(loc, true),
  showPane: () => { (document.querySelector('.dock-tab[data-pane="vm"]') as HTMLElement | null)?.click(); },
  log: (level, message) => rtLog(level, message),
  wasmName: (sid) => wasmPanel?.shortName(sid) ?? 'wasm#' + sid,
  onWasmRows: () => wasmPanel?.refresh(),
});
// 2026-12-04 路线第 7 项：「WASM」页
wasmPanel = initWasmPanel({
  calls: (sid) => vmPanel?.wasmCalls(sid) ?? [],
  showVmPane: () => { (document.querySelector('.dock-tab[data-pane="vm"]') as HTMLElement | null)?.click(); },
  log: (level, message) => rtLog(level, message),
});

manualPanel = initManualPanel({
  tabId: inspectedTabId,
  prioritizeAnalysis: (scriptId) => bringAnalysisToFront(scriptId),
  getPort: () => rtPort,
  getScript: (id) => discoveredScripts.get(id),
  isRetired: (id) => retiredScriptIds.has(id),
  getMinConfidence: () => minConfidence,
  log: (level, message) => rtLog(level, message),
  // M 行：验证、预检、位置级替换（脚本身份、源码版本、当前绑定、唯一调用位置的核对都在 applyVerified 里），完成后返回结果说明
  revealPause: (frame) => revealPause(frame),
  clearPause: () => { pauseMark = null; updateBackToPause(); pendingPauseScroll.clear(); clearPauseRows(); inlinePause = null; branchPause = null; decorateInline(); },
  // Phase 6：这次走了哪些分支
  showBranches: (url, info) => { branchPause = { url, ...info }; decorateInline(); },
  getConditionTexts: (url) => { const sc: any = scripts.find((x) => x.url === url && (x as any)._conditionTexts); return new Map(Object.entries(sc?._conditionTexts ?? {})); },
  // 第 3 项：断点时为 eval 字符串里的调用查到的值，按脚本 URL 记下，构建还原视图时带上
  setEvalEvidence: (url, list) => { evalEvidenceByUrl.set(url, list); },
  // Phase 5：断点处的变量值，与页面发出的请求对照
  setPauseValues: (url, data) => recordPauseValues(url, data),
  // 定值：断点处读到的值按声明位置记下（整个页面期间保留），只显示还原视图认出的加密相关定值
  setConstValues: (url, list) => {
    let m = constValuesByUrl.get(url);
    if (!m) { m = new Map(); constValuesByUrl.set(url, m); }
    // 新读到某个定值时，重算还原视图把读取处换成值（用户：「定值能直接替换掉吗」；2026-12-01 起包括所有代码证明不变的变量）
    const sc: any = scripts.find((x) => x.url === url && ((x as any)._cryptoConstants || (x as any)._fixedBindings));
    const fixedAt = sc ? fixedDeclsOf(sc) : new Set<number>();
    let fresh = false;
    for (const v of list) {
      if (fixedAt.has(v.declStart) && !v.truncated && m.get(v.declStart)?.value !== v.value) fresh = true;
      if (m.size < 5000 || m.has(v.declStart)) m.set(v.declStart, { value: v.value, kind: v.kind, truncated: v.truncated });
    }
    decorateInline();
    if (fresh) scheduleSemanticRefresh(url);
    if (sc) void noteLoadValues(sc, list).catch((e: any) => rtLog('warn', '跨页面加载比较定值失败：' + String(e?.message ?? e)));
  },
  // 2026-12-04 页面全局变量（Gas = "headers"……）：断点时读到的值，还原视图把读取处换成值
  setGlobalValues: (url, list, gone) => recordGlobalValues(url, list, gone),
  // 断点时两栏行尾显示变量此刻的值
  showPauseValues: (url, info) => {
    inlinePause = { url, start: info.start, end: info.end, nested: info.nested, map: new Map(info.values.map((v) => [v.name, v.text])), full: new Map(info.values.map((v) => [v.name, v.full ?? v.text])),
      refs: new Map(info.values.filter((v) => v.objectId && typeof v.pauseId === 'number').map((v) => [v.name, { objectId: v.objectId!, pauseId: v.pauseId! }])) };
    pauseLog('inline values: ' + info.values.length);
    decorateInline();
  },
  // T 行：沙箱预解码在扩展的沙箱页里执行（与被调试页面隔离）
  sandboxDecode: (code) => callSandbox('sandbox-decode', { code }),
  selectPausedScript: (scriptId) => selectPausedScript(scriptId),
  showPausedScript: async (scriptId) => {
    const sc = pausedScriptListed(scriptId);
    if (!sc) return;
    selectPausedScript(scriptId);
    if (typeof sc.recovered === 'string') return;
    try { await refreshRestoredView(sc); } catch (e: any) { rtLog('warn', '生成断点所在脚本的右栏失败：' + String(e?.message ?? e)); }
  },
  autoApply: (scriptId) => applyVerified(scriptId ? pausedScriptListed(scriptId) ?? undefined : undefined),
});

(globalThis as any).__obRecoverPanel = {
  // 2026-12-06：每个 Cookie 名字是哪些返回用 Set-Cookie 设的（cookieSetBy 的全部内容，给核对脚本看）
  setCookieNames: () => Object.fromEntries([...cookieSetters.keys()].map((k) => [k, cookieSetBy(k)])),
  // 列表现在列哪些类型（设置里勾的），每个请求算哪一类
  requestTypes: () => ({ shown: [...reqTypes], cats: requests.map((r) => ({ url: r.url.slice(0, 160), type: r.type, cat: reqCatOf(r), initiator: r.initiatorType ?? '', ...(r.held ? { held: r.held } : {}), ...(r.stops?.length ? { stops: r.stops } : {}) })) }),
  // 记录加密调用：状态与每次调用的概况（只含函数、时间、读用了多久、各有几个值，不含值本身）
  /** 核对用：最新一条地址里有 pat 的请求、它的参数 name，和每次停在 open / fetch 上时各帧的字符串对不对得上（只有是非和长度，没有值） */
  nativeProbe: (pat: string, name: string) => {
    const r = [...requests].reverse().find((x) => x.url.includes(pat));
    if (!r) return null;
    const cut = withoutParam(r.url, name);
    const f = wireFieldsOf(r).find((g) => g.where === 'query' && g.field === name);
    return { reqTime: r.time % 100000, cut: !!cut, rawLen: cut?.raw.length ?? 0, valueLen: f?.value.length ?? 0, rows: nativeCalls.filter((c) => c.what === 'xhr-open' || c.what === 'fetch').map((c) => ({ kind: c.kind, t: c.time % 100000, frames: c.frames.slice(0, 8).map((_, i) => {
      const all = c.args.filter((x) => x.frame === i && x.s !== undefined).map((x) => x.s!);
      const args = argStrings(c, i);
      return { i, n: all.length, args: args.length, name: all.some((x) => x.includes(name + '=')), raw: !!cut && all.some((x) => x.includes(cut.raw)), value: !!f && f.value.length >= 8 && all.some((x) => x.includes(f.value)), bare: !!cut && args.some((x) => sameUrl(x, cut.bare)), path: all.some((x) => x.includes(new URL(r.url).pathname)), lens: all.map((x) => x.length).slice(0, 8) };
    }) })) };
  },
  /** 停在浏览器自带的函数上记到的调用（只有形状：帧数、读到几个字符串、换掉了几个方法、条件里的名字） */
  primCalls: () => primCalls.map((c) => ({ what: c.what, label: c.label, within: c.within, argc: c.argc, strings: c.args.length, paused: c.paused ?? 0 })),
  nativeCalls: () => nativeCalls.map((c) => ({ kind: c.kind, what: c.what, time: c.time, frames: c.frames.length, top: c.frames.slice(0, 4).map((f) => (f.url ? 'url' : 'nourl') + ':' + (f.functionName || '(anon)').length), read: c.read ?? 0, strings: c.args.length, hooked: c.hooked?.length ?? 0, names: c.names ?? [], paused: c.paused ?? 0 })),
  callRecordState: () => ({ ...callRec, trace: recPoints.map((m, i) => ({ i, label: m.label, kind: m.kind, ok: m.ok, depth: m.depth, standard: m.standard ?? null, resolved: m.resolved ?? null, pending: m.pending?.length ?? 0, kids: m.kids, unlisted: m.unlisted, muted: m.muted ?? null })), calls: cryptoCalls.map((c) => ({ seq: c.seq, time: c.time, point: c.point, in: c.in ?? 0, out: c.out ?? 0, label: c.label, kind: c.kind, what: c.what, frames: c.frames.length, read: c.read ?? 0, args: c.args.length, ret: c.ret ? (c.ret.s !== undefined ? 's' + c.ret.s.length : 'h' + (c.ret.h ?? '').length) : null, note: c.note ?? null, paused: c.paused ?? 0 })) }),
  // Phase 5：当前的命名证据与计划（只含字段名、请求、长度与匹配方式，不含原值）
  semanticState: () => ({ snaps: pauseSnaps.length, wire: wireRequests.length, structural: [...structuralByUrl].map(([url, m]) => ({ url, list: [...m.values()] })), evidence: [...nameEvidenceByUrl].map(([url, m]) => ({ url, list: [...m.values()] })), plans: [...nameEvidenceByUrl.keys()].map((url) => ({ url, plan: semanticPlanFor(url) })) }),
  /**
   * 2026-11-30 诊断（用户：真实站点 _0x1c0044 不再改名 requestBody）：断点快照与记下的请求的形状，以及对象字段与请求正文顶层字段是否逐一相等。
   * 只返回变量名、字段名、长度与布尔结果，不返回任何值（真实站点的值不离开面板）。
   */
  /** 2026-12-01 诊断：CDP 发现的脚本摘要（编号、地址、大小、是否动态、分析状态、候选数、看起来是否 OB 混淆；不含源码内容） */
  discovered: () => [...discoveredScripts.values()].map((d) => ({
    scriptId: d.scriptId, url: d.url, size: d.source ? d.source.length : 0, dynamic: d.isDynamic, analyzed: d.analyzed,
    error: d.analysisError ?? null, candidates: d.discoveryResult?.candidates?.length ?? null,
    ob: !!d.source && /_0x[0-9a-f]{4,}\(/.test(d.source.slice(0, 200000)), inList: scripts.some((s) => s.url === d.url && s.source === d.source),
  })),
  /** 验收用：某一栏的选区（paneSelection 的结果摘要） */
  paneSel: (w: string) => { const s2 = paneSelection(w === 'recovered' ? codeRecovered : codeOriginal); return s2 ? { text: s2.text.slice(0, 30), from: s2.from, to: s2.to } : null; },
  semanticDebug: () => {
    const top = (w: { fields: WireField[] }) => new Map(w.fields.filter((f) => (f.where === 'body' || f.where === 'form') && f.path === f.field).map((f) => [f.field, f.value]));
    return {
      snaps: pauseSnaps.map((s) => ({ id: s.id, url: s.url, vars: s.values.map((v) => ({ name: v.name, scope: v.scope, declStart: v.declStart, len: v.value.length, truncated: !!v.truncated, fields: v.fields ? Object.keys(v.fields) : undefined })) })),
      wire: wireRequests.map((w) => ({ label: w.label, fields: w.fields.map((f) => ({ where: f.where, path: f.path, len: f.value.length })) })),
      compare: pauseSnaps.flatMap((s) => s.values.filter((v) => v.fields).flatMap((v) => wireRequests.map((w) => {
        const t = top(w);
        return { snap: s.id, name: v.name, request: w.label, fields: Object.entries(v.fields!).map(([k, x]) => ({ k, inWire: t.has(k), equal: t.get(k) === x, len: x.length, wireLen: t.has(k) ? t.get(k)!.length : null })) };
      }))),
      scalarHits: pauseSnaps.flatMap((s) => s.values.filter((v) => !v.fields && v.value.length >= 8).flatMap((v) => wireRequests.flatMap((w) => w.fields.filter((f) => f.value === v.value).map((f) => ({ snap: s.id, name: v.name, request: w.label, where: f.where, path: f.path }))))),
    };
  },
  /** 还原视图每次重算的记录（诊断用） */
  viewLog: () => viewLog.map((x) => ({ ...x })),
  /** 按参数留着的还原视图：条数、估计字节数、命中 / 没命中 / 参数写不成 JSON 而没复用的次数（只读） */
  viewCacheState: () => ({ entries: viewCache.size, bytes: viewCacheBytes, ...viewCacheStats }),
  /** 断点跳转的诊断记录（只读） */
  getPauseDebug() { return [...pauseDebug]; },
  /** R 行：当前高亮的一对大括号（只读，供验收） */
  activeBraces,
  /** 改进 2：某一栏可折叠 / 已折叠的行（只读，供验收） */
  foldState: (which: 'original' | 'recovered') => foldState(which === 'original' ? codeOriginal : codeRecovered),
  /** 改进 1：处于 Ctrl+A 整栏选中的栏 */
  allSelectedPane,
  /** 定值：当前脚本认出的加密相关定值与已读到的值（只读，供验收） */
  constState: () => { const sc: any = activeScript; const m = sc ? constValuesByUrl.get(sc.url) : null; return { consts: sc?._cryptoConstants ?? [], known: (sc?._cryptoConstants ?? []).filter((c: any) => m?.has(c.declStart)).length }; },
  /** 改进 3、5：某一栏里离栏顶 dy 像素处那一行的原文偏移（只读，供验收） */
  rowOriginAt(which: 'original' | 'recovered', dy: number): number {
    const pre = which === 'original' ? codeOriginal : codeRecovered;
    const pr = pre.getBoundingClientRect();
    const row = document.elementsFromPoint(pr.left + Math.min(pr.width / 2, 120), pr.top + dy).map((e) => e.closest('tr.code-row')).find((r) => !!r && pre.contains(r)) as HTMLElement | undefined;
    return row ? rowOrigin(pre, Number(row.dataset.ln)) : -1;
  },
  /** 改进 3、5：另一栏里与原文偏移 origin 对应的行（与对齐用的是同一个映射） */
  mappedOrigin(which: 'original' | 'recovered', origin: number): number {
    const pre = which === 'original' ? codeOriginal : codeRecovered;
    const o = originsOf(pre);
    const i = o ? lineForOffset(o, origin) : -1;
    return i >= 0 ? rowOrigin(pre, i) : -1;
  },
  /** 验收用：按正常流程把一段代码渲染进左栏或右栏（例如把大文件重复到 3 万行测搜索），返回渲染耗时（含排版） */
  renderPaneForTest(which: 'original' | 'recovered', code: string, foldKey?: string): number {
    const pre = which === 'original' ? codeOriginal : codeRecovered;
    const t0 = performance.now();
    renderCodeWithLineNumbers(pre, code, foldKey ? { key: foldKey, origins: lineStartOffsets(code) } : undefined);
    pre.getBoundingClientRect();
    void pre.scrollHeight;
    return Math.round(performance.now() - t0);
  },
  /** 只读：对当前全部观测做一次验证与预检，返回候选数与拒绝原因计数（供验收与排查，不应用任何替换） */
  async dryRunSummary() {
    const scripts = currentValidationScripts();
    const caps = allCaptures();
    const { report, dry } = await validateAndDryRun(caps, scripts);
    const codes: Record<string, number> = {};
    const samples: string[] = [];
    for (const r of dry.rejections) for (const x of r.reasons) { codes[x.code] = (codes[x.code] || 0) + 1; if (samples.length < 8) samples.push(x.code + ': ' + String((r as any).callText ?? '') + ' — ' + x.message); }
    return { captures: caps.length, groups: report.summary.groups, byStatus: report.summary.byStatus, candidates: dry.candidates.length, rejections: dry.rejections.length, codes, samples };
  },
  /** 最近 20 次 onNavigated 的文档身份判定（只读，供验收与排查） */
  getNavigationLog() {
    return navLog.map((e) => ({ ...e }));
  },
  /** 验收用（只读）：当前脚本还原视图的全部转换（种类、原文、替换结果、行列），与转换报告同源、不截断 */
  transforms: () => (activeScript?.transforms ?? []).map((t: any) => ({ kind: t.kind ?? '', rule: t.rule ?? '', original: String(t.original), replaced: String(t.replaced), line: t.line, column: t.column })),
  /** 选中的脚本是否已唯一对上当前文档的运行时脚本、静态分析是否完成（验收脚本等它就绪） */
  resolveSelected() {
    const r = resolveSelectedRuntimeScript(activeScript);
    return r.kind === 'ok' ? { kind: 'ok', scriptId: r.runtime.scriptId } : r;
  },
};

function fmtPos(p: { lineNumber: number; columnNumber: number }): string {
  return p.lineNumber < 0 ? '未知' : `${p.lineNumber + 1}:${p.columnNumber + 1}`;
}

// Phase 4: 应用已验证的替换（断点自动解码后调用）
let applying = false;
/** 正在应用时又要应用的脚本与等着结果的调用（见 applyVerified） */
const applyQueued: { target: Script; waiters: ((s: string) => void)[] }[] = [];
/** 对当前选中的脚本做一次验证、预检和位置级替换，返回结果说明 */
async function applyVerified(target?: Script): Promise<string> {
  if (!target && !activeScript) return '没有选中的脚本，未自动应用';
  // 应用期间用户可能切换脚本：从这里起只使用发起时的脚本（断点处的值：断点所在的脚本）
  const script = target ?? activeScript!;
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
      `脚本: ${shortUrl(script.url)} [${script.scriptId}]${activeScript === script ? '' : '（当前预览的是其他脚本）'}`,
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
