/**
 * 跳到某一行、回到断点
 */
import { revealLine, paneLineAt, paneRow } from '../code-reading.js';
import { lineStartOffsets } from '../../../core/generator.js';
import type { ViewSpot } from '../../../core/pos-map.js';
import type { Script } from './types.js';
import { codeOriginal, codeRecovered, scriptListEl, statsOriginal } from './dom.js';
import { formatBytes, shortUrl } from './text.js';
import { rtLog, setStatus } from './log.js';
import { session } from './session.js';
import { discoveredScripts } from './script-store.js';
import { lineForOffset } from './semantic-store.js';
import { FMT_PREFETCH_MAX_CHARS, type FormatResult, callSandbox, fmtInFlight, fmtJobs, pumpFormatJobs, simpleFormat } from './format-worker.js';
import { clearLocate, ensurePaneVisible, markLocate } from './locate.js';
import { formattedPosOf, originalRangeInPane, selectionOriginalRange } from './selection.js';
import { applyPauseMark, clearPauseRows, isPauseScript, pauseLog, scrollRowToCenter } from './pause-rows.js';
import { renderCodeWithLineNumbers } from './code-panes.js';
import { lineNow } from './view-spots.js';

/** 定位到的那一行亮多久 */
const FLASH_MS = 2500;
let fmtUrgentSeq = 0;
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
    if (session.activeScript === script) {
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
    if (session.activeScript === script) {
      renderCodeWithLineNumbers(codeOriginal, simple);
      statsOriginal.textContent = `${formatBytes(simple.length)} (简单格式化)`;
    }
  }).finally(() => { if (fmtInFlight.get(script) === p) fmtInFlight.delete(script); });
  fmtInFlight.set(script, p);
}
/** 用户正在打开这个脚本：格式化原始代码（见 formatScript） */
export function formatOriginal(script: Script): void {
  formatScript(script, true);
}
/** 调用栈上的这几个脚本先在后台格式化好：点调用栈的一行时左栏不用再等（只排还没格式化、没在格式化的） */
export function prefetchFormat(list: Script[]): void {
  for (const sc of list) if (!(sc as any)._formatted && !fmtInFlight.has(sc) && sc.source.length <= FMT_PREFETCH_MAX_CHARS) formatScript(sc, false);
}
export function scriptLi(sc: Script): HTMLElement | undefined {
  const kids = Array.from(scriptListEl.children) as HTMLElement[];
  return kids.find((el) => (el as any).__obScript === sc) ?? (sc.url ? kids.find((el) => el.title === sc.url) : undefined);
}
function rightLineOf(sc: Script, offset: number, spot?: ViewSpot): number {
  if (typeof sc.recovered !== 'string') return -1;
  const line = spot ? lineNow(sc, spot) - 1 : -1;
  return line >= 0 ? line : lineForOffset((sc as any)._recoveredOrigins, offset);
}
/** 右栏重新生成的时候，刚定位的那一行还亮着：在新的一版里接着标出来 */
export function rejumpAfterView(sc: Script): void {
  const j = session.lastJump;
  if (!j?.shown || j.sc !== sc || j.seq !== session.jumpSeq || Date.now() - j.shown > FLASH_MS) return;
  flashRow(codeRecovered, rightLineOf(sc, j.offset, j.spot));
}
/** 把原文偏移在两栏里对应的行滚到中间，闪一下。spot：在还原后代码里是哪一处（不给就按原文位置找） */
export function revealOffset(sc: Script, offset: number, spot?: ViewSpot): { left: boolean; right: boolean } {
  const s: any = sc;
  const leftLine = s._formatted ? lineForOffset(s._formattedOrigins, offset) : lineForOffset(lineStartOffsets(sc.source), offset);
  const rightLine = rightLineOf(sc, offset, spot);
  if (session.lastJump?.sc === sc) session.lastJump.shown = Date.now();
  return { left: flashRow(codeOriginal, leftLine), right: flashRow(codeRecovered, rightLine) };
}
/** 正亮着的行 → 到时熄灭的计时器。同一行连着点两次，从最后一次算起 */
const flashing = new WeakMap<Element, ReturnType<typeof setTimeout>>();
export function flashRow(pre: HTMLPreElement, line: number, sticky = false): boolean {
  if (line < 0) return false;
  revealLine(pre, line);
  const row = paneRow(pre, line);
  if (!row) return false;
  pre.querySelectorAll('tr.code-row.jump-line').forEach((r) => r.classList.remove('jump-line'));
  row.classList.add('jump-line');
  scrollRowToCenter(pre, row);
  // sticky：一直高亮，直到在这一栏里点一下（两栏互相定位用）；否则闪 2.5 秒
  clearTimeout(flashing.get(row));
  if (!sticky) flashing.set(row, setTimeout(() => row.classList.remove('jump-line'), FLASH_MS));
  return true;
}
/**
 * 定位到函数定义：在别的脚本里就先切过去，等左栏换好再滚。返回不能跳的原因（能跳返回空字符串）。
 * 2026-12-02 用户（qccqcc）：「我点击跳转，为什么跳到原始混淆代码那边了，我再点击还原后代码竟然什么都没了」。
 * fromRight（在还原后代码里选的）：在还原后代码那栏显示；目标脚本还没有还原视图就先生成（与点「还原」相同），再滚过去
 */
/** 左栏刚换上格式化后的代码：最近一次定位就在这个脚本、之后没再点别的（2 分钟内）就把那一行再标出来，不让它回到第 1 行 */
function rejumpAfterFormat(sc: Script): void {
  const j = session.lastJump;
  if (!j || j.sc !== sc || j.seq !== session.jumpSeq || Date.now() - j.at > 120000) return;
  flashRow(codeOriginal, lineForOffset((sc as any)._formattedOrigins, j.offset), true);
}
// 2026-12-04 用户：「把回到断点这个按钮写在这里」（截图：底部标签栏右边）。原来在手动断点页的内容顶上，
// 只有切到那一页才看得到；放到标签栏右边、展开收起按钮前面，哪一页都能点，面板收起时也在
export const manBack = document.createElement('button');
export function updateBackToPause(): void { manBack.hidden = !session.pauseMark; }
/** 断点命中并分析完后调用：把帧位置（资源坐标）换成原文偏移，两栏跳过去 */
/** early：刚收到暂停时先标一次（分析完还会再来一次，说明的话留到那时再写） */
export function revealPause(frame: { scriptId: string; location: { lineNumber: number; columnNumber: number } }, early = false): void {
  const script = discoveredScripts.get(frame.scriptId);
  if (!script || !script.source) { session.pauseMark = null; clearPauseRows(); return; }
  // 内联脚本的帧位置相对整个文档：减去脚本起点
  const sl = script.startLine ?? 0;
  const sc = script.startColumn ?? 0;
  const line = frame.location.lineNumber - sl;
  const col = frame.location.lineNumber === sl ? frame.location.columnNumber - sc : frame.location.columnNumber;
  const starts = lineStartOffsets(script.source);
  if (line < 0 || line >= starts.length || col < 0) { session.pauseMark = null; clearPauseRows(); return; }
  session.pauseMark = { url: script.url, source: script.source, offset: starts[line] + col };
  updateBackToPause();
  pauseLog('reveal: Lh=' + codeOriginal.clientHeight + ' Rh=' + codeRecovered.clientHeight);
  // 搜索框开着时（用户正在看搜索结果）：只标出断点行，不自动跳过去，以免分析结束的那一刻把画面从搜索结果拉走
  const searching = !!document.querySelector('.code-panel.searching');
  const r = applyPauseMark(session.activeScript, searching ? false : early ? true : 'soft');
  if (early) return;
  if (searching) rtLog('info', '搜索框开着：断点行已标出，没有自动跳转（关掉搜索框后可在 Sources 里继续操作）');
  if (!isPauseScript(session.activeScript)) rtLog('info', '断点所在脚本不是当前选中的脚本，未跳转（选中它后会自动标出断点行）');
  else if (!r.original || !r.recovered) rtLog('info', '断点行：' + (r.original ? '' : '左栏未能定位；') + (r.recovered ? '' : '右栏未能定位（还没有还原视图或这一行没有对应位置）'));
}
export async function locateInOtherPane(from: HTMLPreElement): Promise<void> {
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
