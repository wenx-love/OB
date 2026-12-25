/**
 * 选中表达式，鼠标停在上面显示此刻的值
 */
import { paneSelection } from '../code-reading.js';
import { structLines } from '../object-preview.js';
import type { SelectionRequest } from '../../../core/selection-eval.js';
import type { NativeFn } from '../../../core/native-repro.js';
import { codeOriginal, codeRecovered } from './dom.js';
import { rtLog } from './log.js';
import { session } from './session.js';
import { type FnLoc, decodedSpansOf, fnFormatCache, hideSelTip, mouseOnSelection, restoredFunctionText, selTip, selectionOriginalRange, tipPos } from './selection.js';
import { showCodeValue } from './inline-values.js';
import { reproduceAt, reproduceNativeAt } from './function-export.js';
import { jumpToFunction } from './code-links.js';

// ── 左栏选中表达式，鼠标停在上面显示此刻的值（2026-12-01 用户：「左边源代码选中后鼠标悬停在上面就能显示值，
// 比如 _0x27a7e9[_0x28b023(624, "rJMh")](_0x33c494, 0) 显示为 true」）。只在断点暂停时求：在暂停帧里只读求值（throwOnSideEffect），
// 已解码的调用先换成值；求什么、在哪一帧求见 selection-eval.ts。没暂停时不显示 ──
/** 暂停或继续一次加一：换了暂停，之前的结果作废 */
let selPauseGen = 0;
/** req：选区在原文里的查找范围；shown：选区在那一栏里的文字（右栏是还原后的名字）。「复现代码」据此找到这次调用。native：选中的是浏览器自带函数的一次调用 */
let selEval: { key: string; done: boolean; ok: boolean; text: string; fn?: FnLoc; native?: NativeFn; fnSource?: string; req?: SelectionRequest; shown?: string } | null = null;
/** 提示框的锚点（选区第一段与最后一段的位置）：内容变了（函数代码格式化完）重新摆放时用 */
let selAnchor: { first: DOMRect; last: DOMRect } | null = null;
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
function selectionRequest(): { key: string; req: SelectionRequest } | null {
  const sc = session.activeScript;
  if (!sc) return null;
  if (!paneSelection(codeOriginal)) {
    const rs = paneSelection(codeRecovered);
    if (!rs || rs.text.trim() === '' || rs.text.length > 4000) return null;
    const r = selectionOriginalRange(codeRecovered);
    if (!r || r.e <= r.s || r.e - r.s > 4000) return null;
    const req = { text: sc.source.slice(r.s, r.e), approxStart: r.s, windowStart: r.s, windowEnd: r.e, restored: true, ...(r.spots ? { spots: r.spots } : {}) };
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
  const sc = session.activeScript;
  const r = selectionRequest();
  if (!sc || !r || !session.manualPanel) { hideSelTip(); return; }
  if (selEval && selEval.key === r.key) { maybeShowSelTip(); return; }
  hideSelTip();
  // 2026-12-25 用户：「选中如果求不出的话，就不要显示“求值中...”，这里我根本没下断点怎么可能求得出」。有了结果才显示提示框，等的时候什么都不显示
  const mine = { key: r.key, done: false, ok: false, text: '', req: r.req, shown: (paneSelection(r.key.startsWith('R|') ? codeRecovered : codeOriginal)?.text ?? '').trim() } as NonNullable<typeof selEval>;
  selEval = mine;
  let res: { ok: boolean; text: string; functionLocation?: FnLoc; functionSource?: string; nativeCall?: NativeFn } | null = null;
  try {
    res = await session.manualPanel.evaluateSelection({ url: sc.url, source: sc.source, scriptId: sc.scriptId }, r.req, decodedSpansOf.get(sc) ?? []);
  } catch (e: any) {
    res = { ok: false, text: '求值失败：' + String(e?.message ?? e) };
  }
  if (selEval !== mine) return;
  // 没有断点（或读不到调用栈）：这次不算数，鼠标再动也不显示；之后停到断点上会重新求（selEvalPauseChanged）
  if (!res) { selEval = null; return; }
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
  mine.native = res.nativeCall;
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
  // 鼠标已经停在选区上就显示，没有就等它停上来
  maybeShowSelTip();
}
/** 提示框里的内容：只有值（不能求值时是原因）、复制、函数的「跳到定义」「复现代码」；浏览器自带函数的调用，值求不出来时也有「复现代码」 */
function renderSelTip(): void {
  if (!selEval?.done) return;
  let body: HTMLElement;
  const fnSrc = selEval.ok ? selEval.fnSource : undefined;
  // 2026-12-01：数组、对象（(7) ["0", …]、{url: …}）也按代码配色
  const isStruct = !fnSrc && selEval.ok && /^(\(\d+\) \[|\[|\{|[A-Za-z_$][\w$]* \{)/.test(selEval.text);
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
    body.className = 'sel-eval-body' + (selEval.ok ? '' : ' sel-eval-err');
    const t = selEval.text;
    body.textContent = t.length > 4000 ? t.slice(0, 4000) + '…' : t;
  }
  const kids: HTMLElement[] = [body];
  const native = !selEval.fn ? selEval.native : undefined;
  if (selEval.ok || native) {
    const bar = document.createElement('div');
    bar.className = 'sel-eval-actions';
    const copy = document.createElement('button');
    copy.className = 'btn btn-sm';
    copy.textContent = '复制';
    // 对象：复制与看到的一样，一行一个键
    const text = fnSrc ?? structLines(selEval.text);
    copy.addEventListener('click', () => { void navigator.clipboard.writeText(text).then(() => { copy.textContent = '已复制'; }, () => { copy.textContent = '复制失败'; }); });
    if (selEval.ok) bar.appendChild(copy);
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
    }
    if (fn || native) {
      // 2026-12-09 用户（知网登录，选中 md5(signatureold) 里的 md5 悬停）：「像这种对加密参数加密的函数这里能不能加个复现代码？」
      const rep = document.createElement('button');
      rep.className = 'btn btn-sm';
      rep.textContent = '复现代码';
      rep.title = '用断点时这次调用的输入，写出能在本地运行的代码';
      const snap = { req: selEval.req, shown: selEval.shown ?? '', sc: session.activeScript };
      rep.addEventListener('click', () => { hideSelTip(); void (fn ? reproduceAt({ ...snap, fn }) : reproduceNativeAt({ ...snap, native: native! })); });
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
  if (!selEval?.done || !selTip.hidden || !selArmed || !m || !mouseOnSelection(m.x, m.y)) return;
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
export function armSelectionEval(): void {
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
}
export function dropStaleSelectionEval(): void {
  document.addEventListener('selectionchange', () => {
    // 选区没了或换了：旧结果作废（新选区在松开鼠标后再求）；在提示框里选文字不算
    if (!selEval) return;
    const ds = window.getSelection();
    if (ds && ds.anchorNode && selTip.contains(ds.anchorNode)) return;
    const r = selectionRequest();
    if (!r || r.key !== selEval.key) { selEval = null; hideSelTip(); }
  });
}
export function selEvalPauseChanged(): void {
  selPauseGen++;
  selEval = null;
  hideSelTip();
  // 停在断点时已有选区：直接求
  if (paneSelection(codeOriginal) || paneSelection(codeRecovered)) scheduleSelEval();
}
