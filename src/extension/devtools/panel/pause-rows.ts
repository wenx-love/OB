/**
 * 断点所在行：标记、滚动、让出时间给用户操作
 */
import { revealLine, refreshGutterMarks, paneRow } from '../code-reading.js';
import { lineStartOffsets } from '../../../core/generator.js';
import { CODE_CHUNK_ROWS, HIGHLIGHT_MAX_LINES } from '../highlight.js';
import type { Script } from './types.js';
import { codeOriginal, codeRecovered } from './dom.js';
import { session } from './session.js';
import { lineForOffset } from './semantic-store.js';
import { markBreakpointRows } from './breakpoints.js';
import { decorateInline } from './inline-values.js';

// ── 断点位置：两栏跳到断点所在行 ──
export const isPauseScript = (script: Script | null): boolean =>
  !!session.pauseMark && !!script && script.url === session.pauseMark.url && script.source === session.pauseMark.source;
export function clearPauseRows(): void {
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
export const pendingPauseScroll = new Set<HTMLPreElement>();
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
export const pauseDebug: string[] = [];
export function pauseLog(msg: string): void {
  pauseDebug.push(Math.round(performance.now()) + ' ' + msg);
  if (pauseDebug.length > 60) pauseDebug.shift();
}
export const paneName = (pre: HTMLElement): string => (pre === codeOriginal ? 'L' : 'R');
export const pauseScrolled = new Map<HTMLPreElement, { seq: number; top: number }>();
function scrollToPauseRow(pre: HTMLPreElement, soft = false): void {
  const row = pre.querySelector<HTMLElement>('tr.code-row.pause-line');
  if (!row) { pauseLog(paneName(pre) + ' scroll: no marked row'); return; }
  if (pre.clientHeight === 0) { pendingPauseScroll.add(pre); pauseLog(paneName(pre) + ' scroll: hidden → pending'); waitPanelVisible(); return; }
  pendingPauseScroll.delete(pre);
  const last = pauseScrolled.get(pre);
  if (soft && last && last.seq === session.pauseSeq && Math.abs(pre.scrollTop - last.top) > 4) { pauseLog(paneName(pre) + ' scroll: user moved away → keep'); return; }
  scrollRowToCenter(pre, row);
  pauseScrolled.set(pre, { seq: session.pauseSeq, top: pre.scrollTop });
}
/**
 * 屏幕上看得见的几块马上打开（大文件的块先以 cv-off、ph 放进去，见 CHUNK_WATCH_MIN_ROWS、ChunkFiller）。
 * 2026-12-25 用户（mashangpa 第 9 题）：右栏更新时「闪一下代码区域」。IntersectionObserver 要等这一帧画完才通知，这一帧里看得见的地方全是空的
 */
export function openVisible(pre: HTMLPreElement): void {
  if (pre.clientHeight === 0 || !pre.querySelector('.code-chunk.cv-off')) return;
  const chunks = Array.from(pre.getElementsByClassName('code-chunk')), box = pre.getBoundingClientRect();
  // 块从上到下排着：二分找第一块下边露出来的
  let lo = 0, hi = chunks.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (chunks[mid].getBoundingClientRect().bottom > box.top) hi = mid; else lo = mid + 1; }
  for (let i = lo; i < chunks.length && chunks[i].getBoundingClientRect().top < box.bottom; i++) {
    if (chunks[i].classList.contains('ph')) paneRow(pre, i * CODE_CHUNK_ROWS);
    chunks[i].classList.remove('cv-off');
  }
}
/** 把某一行滚到这一栏中间（滚动期间暂停两栏同步） */
export function scrollRowToCenter(pre: HTMLPreElement, row: HTMLElement): void {
  const panels = document.getElementById('code-panels');
  if (panels) panels.dataset.syncHold = '1';
  const pr = pre.getBoundingClientRect();
  const rr = row.getBoundingClientRect();
  const before = pre.scrollTop;
  pre.scrollTop += (rr.top - pr.top) - (pre.clientHeight - rr.height) / 2;
  pre.scrollLeft = 0;
  openVisible(pre);
  pauseLog(paneName(pre) + ' scroll: h=' + pre.clientHeight + ' rowTop=' + Math.round(rr.top - pr.top) + ' rowH=' + Math.round(rr.height) + ' ' + Math.round(before) + '→' + Math.round(pre.scrollTop));
  // 两栏各自的滚动事件在下一帧派发，之后再恢复同步滚动
  if (panels) requestAnimationFrame(() => requestAnimationFrame(() => { delete panels.dataset.syncHold; }));
}
export const pauseResizeObserver = new ResizeObserver((entries) => {
  for (const e of entries) {
    const pre = e.target as HTMLPreElement;
    pauseLog(paneName(pre) + ' resize: h=' + pre.clientHeight + ' pending=' + pendingPauseScroll.has(pre) + ' mark=' + !!session.pauseMark + ' top=' + Math.round(pre.scrollTop));
    if (!session.pauseMark) { pendingPauseScroll.delete(pre); continue; }
    // 隐藏（面板切走、窄屏标签页切换）：显示回来时 Chrome 会把滚动位置清零，到时重新滚
    if (pre.clientHeight === 0) { if (pre.querySelector('tr.code-row.pause-line')) pendingPauseScroll.add(pre); continue; }
    if (pendingPauseScroll.has(pre)) scrollToPauseRow(pre);
  }
});
/** 当前显示的脚本若是断点所在脚本：在两栏标出断点行（scroll 时同时滚过去）。返回两栏各自是否标出 */
export function applyPauseMark(script: Script | null, scroll: boolean | 'soft'): { original: boolean; recovered: boolean } {
  clearPauseRows();
  markBreakpointRows(script);
  const none = { original: false, recovered: false };
  if (!session.pauseMark || !script || script !== session.activeScript || !isPauseScript(script)) return none;
  const offset = session.pauseMark.offset;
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
/** 超过这个规模的代码不加语法高亮（真实归档还原后约 9 千行、37 万字符，在范围内） */
/** 每一栏的渲染序号：后台上色发现这一栏已经重新渲染过就停下 */
export const renderSeqOf = new WeakMap<HTMLElement, number>();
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
export function trackUserInput(): void {
  {
    const mark = (): void => { lastUserInput = performance.now(); };
    for (const type of ['wheel', 'scroll', 'pointerdown', 'keydown', 'touchmove']) window.addEventListener(type, mark, { capture: true, passive: true });
    // 拖动（调整栏宽、拖选文字）：按着键移动才算；鼠标只是移过不算
    window.addEventListener('pointermove', (e) => { if ((e as PointerEvent).buttons) mark(); }, { capture: true, passive: true });
  }
}
/** step 做一小步，返回 false 表示全部做完；alive 返回 false 就停；onScreen 说这一栏现在看不看得见 */
export function runInBackground(onScreen: () => boolean, alive: () => boolean, step: () => boolean): void {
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
 * 2026-11-30 nhsa（3.4 MB）实测：content-visibility: auto 只跳过屏幕外的排版，样式仍按整栏几十万个元素计算，
 * 选脚本、还原时一次就要几百毫秒到一秒，面板卡住。超过这么多行的代码，屏幕外的块用 content-visibility: hidden（连样式都不算），
 * 进入可见区上下 2000px 时改成 auto，离开后再关上。占位高度不变，滚动位置不变。
 */
export const CHUNK_WATCH_MIN_ROWS = 3000;
export const chunkWatchers = new WeakMap<HTMLElement, IntersectionObserver>();
export const HIGHLIGHT_MAX_CHARS = 2_000_000;
/**
 * 大文件渐进渲染（2026-12-05 用户：「请求这里，我点这里左边的代码栏有点卡」——点加密字段的写入位置，跳到 qcc 的 common.6dbf1496.js，两栏各 10.6 万行）。
 * 实测卡在两栏整份重画：每栏一次插入几十万个元素，各 0.4～0.6 秒，之后还要排版；开着无障碍时（输入法等程序会让 Chrome 打开）还要乘好几倍。
 * 超过 PROGRESSIVE_MIN_ROWS 行的代码先只插入空的块（按行数占位，与填上后一样高：滚动条和每一行的位置都不变），立刻填上第一块；
 * 靠近可见区的块由 watchChunks 马上填，其余由后台上色（highlightLater）由近到远直接用带颜色的写法填。全部填完后与整份渲染的结果相同。
 * 填之前就要用到某一行时（跳转、断点行、光标、两栏对齐、搜索）先填它所在的块（code-reading 的 paneRow）；
 * 折叠样式与行尾说明在填的时候补上（fillChunk）
 */
export const PROGRESSIVE_MIN_ROWS = HIGHLIGHT_MAX_LINES;
export interface ChunkFiller {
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
export const fillers = new WeakMap<HTMLElement, ChunkFiller>();
export function codeRowHtml(i: number, gutterWidth: number, cell: string): string {
  return `<tr class="code-row" data-ln="${i}">` +
    `<td class="line-num">${String(i + 1).padStart(gutterWidth, ' ')}</td>` +
    `<td class="line-code">${cell}</td>` +
    `</tr>`;
}
