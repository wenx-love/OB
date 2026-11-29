/**
 * R 行：代码栏的阅读体验（「源代码」与「解混淆后代码」两栏都用）。
 *
 * - 只读：不用 contenteditable（那样要拦截输入法、拖放、剪切等各种编辑途径），而是在普通文本上用浏览器自己的选区。
 *   单击得到折叠的选区，本模块在那里画一条细竖线光标；方向键、Home/End、PageUp/PageDown（可加 Shift 扩选）由本模块移动选区。
 *   拖选、双击选词仍是浏览器的原生行为；复制时按显示的代码文本输出（不带行号）。
 * - 作用域竖线：按这一栏当前显示的代码扫描大括号（字符串、注释、正则、模板文字里的不算），
 *   每个跨行代码块在 `{` 所在行的缩进列画一条淡色竖线。整栏只有一个覆盖层，每个代码块一个元素，不给每一行加东西。
 * - 括号高亮：光标紧挨着一个已配对的 `{` 或 `}` 时，两个括号字符用 CSS Custom Highlight 着色（不改 DOM），
 *   这对括号之间的竖线加深。只有一对是当前的，换一对时上一对恢复。
 */
import { findBracePairs, lineStarts, scopeGuides } from '../../core/brace-scopes.js';

interface PaneState {
  pre: HTMLPreElement;
  code: string | null;
  starts: number[];
  /** 括号偏移 → 配对括号的偏移 */
  partner: Map<number, number>;
  /** `{` 的偏移 → 它的竖线元素（相邻行的代码块没有竖线） */
  guideOf: Map<number, HTMLElement>;
  layer: HTMLDivElement | null;
  /** 全部行（按行号）：代码分块渲染后不在同一个 tbody 里 */
  rows: HTMLTableRowElement[] | null;
  /** 横向滚开时贴在左边的行号覆盖层（整栏一个元素，代替近万个 sticky 行号格子） */
  gutter: HTMLDivElement | null;
  caret: HTMLDivElement | null;
  /** 行高（按首尾两行的位置平均，避免逐行累加的取整误差）与代码文字起点 */
  rh: number;
  ox: number;
  measured: boolean;
  /** 上下移动时保持的目标列 */
  goalCol: number | null;
}

const HL = 'ob-brace';
const states = new Map<HTMLPreElement, PaneState>();
let active: { st: PaneState; open: number; close: number } | null = null;
/** 键盘移动后预期的光标位置：选区变成别的位置（鼠标点击）时清掉上下移动的目标列 */
let expected: { st: PaneState; line: number; col: number } | null = null;
let listening = false;

function stateOf(pre: HTMLPreElement): PaneState {
  let st = states.get(pre);
  if (st) return st;
  st = { pre, code: null, starts: [0], partner: new Map(), guideOf: new Map(), layer: null, rows: null, gutter: null, caret: null, rh: 0, ox: 0, measured: false, goalCol: null };
  states.set(pre, st);
  pre.tabIndex = 0;
  pre.addEventListener('keydown', (e) => onKey(st!, e));
  pre.addEventListener('dblclick', () => trimWordSelection(st!));
  pre.addEventListener('focus', refreshCaret);
  pre.addEventListener('scroll', () => syncGutter(st!), { passive: true });
  pre.addEventListener('blur', refreshCaret);
  new ResizeObserver(() => { if (st!.code !== null) { measure(st!); refreshCaret(); } }).observe(pre);
  // 整栏内容被换掉（例如换成「点击还原」的提示文字）：清掉这一栏的状态。只看直接子节点：
  // 观察整棵子树的代价太大（搜索、选词高亮一次会改动上万个文本节点），那些改动由调用方用 refreshBraceHighlight() 通知
  new MutationObserver(() => {
    if (st!.code !== null && !pre.querySelector(':scope > .code-chunk, :scope > .code-table')) reset(st!);
  }).observe(pre, { childList: true });
  if (!listening) {
    listening = true;
    document.addEventListener('selectionchange', onSelectionChange);
    document.addEventListener('copy', onCopy);
  }
  return st;
}

function reset(st: PaneState): void {
  st.code = null;
  st.partner.clear();
  st.guideOf.clear();
  st.layer = null;
  st.gutter = null;
  st.caret = null;
  if (active && active.st === st) setActive(null);
}

/** 代码栏重新渲染后调用：code 是这一栏显示的完整文本（每行一个 tr，与 code.split('\n') 一一对应） */
export function codeRendered(pre: HTMLPreElement, code: string): void {
  const st = stateOf(pre);
  if (active && active.st === st) active = null;
  st.code = code;
  st.rows = null;
  st.starts = lineStarts(code);
  st.partner.clear();
  st.guideOf.clear();
  st.goalCol = null;
  const pairs = findBracePairs(code);
  for (const p of pairs) { st.partner.set(p.open, p.close); st.partner.set(p.close, p.open); }
  const tab = parseInt(getComputedStyle(pre).tabSize, 10) || 2;
  const guides = scopeGuides(code, pairs, st.starts, tab);
  const layer = document.createElement('div');
  layer.className = 'scope-guides';
  layer.setAttribute('aria-hidden', 'true');
  let html = '';
  for (const g of guides) {
    html += `<div class="scope-guide" data-from="${g.fromLine}" data-to="${g.toLine}" style="top:calc(var(--rh) * ${g.fromLine});height:calc(var(--rh) * ${g.toLine - g.fromLine + 1});left:calc(var(--ox) + ${g.col}ch)"></div>`;
  }
  layer.innerHTML = html;
  guides.forEach((g, i) => st.guideOf.set(pairs[g.pair].open, layer.children[i] as HTMLElement));
  const caret = document.createElement('div');
  caret.className = 'code-caret';
  caret.setAttribute('aria-hidden', 'true');
  // 行号覆盖层：与表格里的行号同样的文字与对齐，平时隐藏，横向滚开时贴在左边
  const gutter = document.createElement('div');
  gutter.className = 'gutter-overlay';
  gutter.setAttribute('aria-hidden', 'true');
  const nLines = st.starts.length;
  const gw = String(nLines).length;
  const nums: string[] = new Array(nLines);
  for (let i = 0; i < nLines; i++) nums[i] = String(i + 1).padStart(gw, ' ');
  gutter.textContent = nums.join('\n');
  // 横向滚开时由浏览器把它固定在左边：外面包一个高度为 0、position: sticky; left: 0 的元素，放在表格前面。
  // 2026-11-29 用户反馈：以前在 scroll 事件里用 transform 跟着移动，横向滚动由浏览器直接平滑处理、脚本总晚一帧，行号列抖动。
  // 整栏只有这一个 sticky 元素，开销可以忽略（以前慢的是近万个各自 sticky 的行号格子）
  const pin = document.createElement('div');
  pin.className = 'gutter-pin';
  pin.appendChild(gutter);
  pre.insertBefore(pin, pre.firstChild);
  pre.append(layer, caret);
  st.gutter = gutter;
  st.layer = layer;
  st.caret = caret;
  st.measured = false;
  measure(st);
  setActive(null);
  refreshCaret();
}

/** 量出行高和代码文字起点，写到覆盖层上；栏被隐藏时等显示出来（ResizeObserver）再量 */
function measure(st: PaneState): void {
  const { pre, layer } = st;
  if (!layer || pre.clientHeight === 0) return;
  const rows = pre.querySelectorAll<HTMLTableRowElement>('tr.code-row');
  if (rows.length === 0) return;
  const first = rows[0];
  const last = rows[rows.length - 1];
  const td = first.cells[1];
  if (!td) return;
  const pr = pre.getBoundingClientRect();
  const fr = first.getBoundingClientRect();
  const lr = last.getBoundingClientRect();
  const rh = rows.length > 1 ? (lr.top - fr.top) / (rows.length - 1) : fr.height;
  const padL = parseFloat(getComputedStyle(td).paddingLeft) || 0;
  st.rh = rh;
  st.ox = td.getBoundingClientRect().left - pr.left - pre.clientLeft + pre.scrollLeft + padL;
  layer.style.top = (fr.top - pr.top - pre.clientTop + pre.scrollTop) + 'px';
  layer.style.setProperty('--rh', rh + 'px');
  layer.style.setProperty('--ox', st.ox + 'px');
  if (st.gutter) {
    const pinTop = st.gutter.parentElement ? st.gutter.parentElement.getBoundingClientRect().top : pr.top;
    st.gutter.style.top = (fr.top - pinTop) + 'px';
    st.gutter.style.lineHeight = rh + 'px';
    st.gutter.style.width = first.cells[0].getBoundingClientRect().width + 'px';
    syncGutter(st);
  }
  st.measured = true;
}

function syncGutter(st: PaneState): void {
  const g = st.gutter;
  if (!g) return;
  // 位置由外层 sticky 元素负责；这里只在越过最左边时切换 visibility（不切 display：那会让整栏重排、重建无障碍树）
  const on = st.pre.scrollLeft > 0;
  if (on !== (g.dataset.on === '1')) {
    g.dataset.on = on ? '1' : '0';
    g.style.visibility = on ? 'visible' : 'hidden';
  }
}

// ── 位置换算：DOM 位置 ↔（行，列） ──

function rowOf(st: PaneState, line: number): HTMLTableRowElement | null {
  // 代码分块渲染（每块一张表）：渲染时记下全部行，按行号直接取
  if (!st.rows || st.rows.length === 0 || !st.rows[0].isConnected) st.rows = Array.from(st.pre.querySelectorAll<HTMLTableRowElement>('tr.code-row'));
  const tr = st.rows[line];
  return tr && Number(tr.dataset.ln) === line ? tr : (st.pre.querySelector(`tr.code-row[data-ln="${line}"]`) as HTMLTableRowElement | null);
}

function lineEnd(st: PaneState, line: number): number {
  return line + 1 < st.starts.length ? st.starts[line + 1] - 1 : st.code!.length;
}
const lineLen = (st: PaneState, line: number): number => lineEnd(st, line) - st.starts[line];

function posFromDom(st: PaneState, node: Node | null, offset: number): { line: number; col: number } | null {
  if (!node || st.code === null || !st.pre.contains(node)) return null;
  const el = node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement;
  if (!el) return null;
  let tr = el.closest('tr.code-row') as HTMLTableRowElement | null;
  if (!tr) {
    // 选区端点落在两块之间（分块容器或表格上）：取这一块的第一行或最后一行
    if (el.classList.contains('code-chunk') || el.tagName === 'TABLE') {
      const rs = el.querySelectorAll<HTMLTableRowElement>('tr.code-row');
      if (rs.length === 0) return null;
      const atEnd = offset >= el.childNodes.length;
      const r = atEnd ? rs[rs.length - 1] : rs[0];
      const line = Number(r.dataset.ln);
      return atEnd ? { line, col: lineLen(st, line) } : { line, col: 0 };
    }
    // 选区端点落在 tbody 上：offset 指向第几个子节点
    if (el.tagName === 'TBODY') {
      const rows = (el as HTMLTableSectionElement).rows;
      const r = rows[Math.min(offset, rows.length - 1)];
      if (!r) return null;
      const line = Number(r.dataset.ln);
      return offset >= rows.length ? { line, col: lineLen(st, line) } : { line, col: 0 };
    }
    return null;
  }
  const line = Number(tr.dataset.ln);
  const td = tr.cells[1];
  if (!td || !td.contains(node)) {
    // 行号格里，或 tr 本身：行首 / 行尾
    if (node === tr && offset >= 2) return { line, col: lineLen(st, line) };
    return { line, col: 0 };
  }
  const r = document.createRange();
  r.setStart(td, 0);
  r.setEnd(node, offset);
  return { line, col: r.toString().length };
}

function domFromPos(st: PaneState, line: number, col: number): { node: Node; offset: number } | null {
  const tr = rowOf(st, line);
  const td = tr?.cells[1];
  if (!td) return null;
  const w = document.createTreeWalker(td, NodeFilter.SHOW_TEXT);
  let acc = 0;
  let last: Text | null = null;
  for (let t = w.nextNode() as Text | null; t; t = w.nextNode() as Text | null) {
    const len = t.data.length;
    if (col <= acc + len) return { node: t, offset: col - acc };
    acc += len;
    last = t;
  }
  return last ? { node: last, offset: last.data.length } : { node: td, offset: td.childNodes.length };
}

function charRange(st: PaneState, line: number, col: number): Range | null {
  const a = domFromPos(st, line, col);
  const b = domFromPos(st, line, col + 1);
  if (!a || !b) return null;
  // 字符刚好在两个文本节点的交界：起点放到后一个节点的开头
  const r = document.createRange();
  if (a.node !== b.node && a.node.nodeType === Node.TEXT_NODE && a.offset === (a.node as Text).data.length) {
    r.setStart(b.node, b.offset - 1);
  } else {
    r.setStart(a.node, a.offset);
  }
  r.setEnd(b.node, b.offset);
  return r;
}

// ── 光标 ──

function caretBox(st: PaneState, line: number, col: number): { x: number; y: number } | null {
  const tr = rowOf(st, line);
  if (!tr) return null;
  const pr = st.pre.getBoundingClientRect();
  let x = st.ox;
  if (col > 0) {
    const r = charRange(st, line, col - 1);
    const rect = r ? r.getBoundingClientRect() : null;
    if (rect && (rect.width > 0 || rect.right > 0)) x = rect.right - pr.left - st.pre.clientLeft + st.pre.scrollLeft;
  }
  const y = tr.getBoundingClientRect().top - pr.top - st.pre.clientTop + st.pre.scrollTop;
  return { x, y };
}

function refreshCaret(): void {
  const sel = window.getSelection();
  for (const st of states.values()) {
    if (!st.caret) continue;
    let show = false;
    if (sel && sel.rangeCount > 0 && sel.isCollapsed && document.activeElement === st.pre) {
      const p = posFromDom(st, sel.focusNode, sel.focusOffset);
      if (p) {
        if (!st.measured) measure(st);
        const box = caretBox(st, p.line, p.col);
        if (box) {
          show = true;
          const c = st.caret;
          c.style.left = Math.round(box.x) - 1 + 'px';
          c.style.top = box.y + 'px';
          c.style.height = (st.rh || 20) + 'px';
          // 光标移动后重新开始闪烁（移动时总是可见）
          c.classList.remove('on');
          void c.offsetWidth;
        }
      }
    }
    st.caret.classList.toggle('on', show);
  }
}

// ── 括号高亮 ──

let reapplyQueued = false;
/** 搜索、选词高亮拆分或合并了代码栏的文本节点之后调用：括号高亮按偏移重新建 Range */
export function refreshBraceHighlight(): void {
  if (active) queueReapply();
}

function queueReapply(): void {
  if (reapplyQueued) return;
  reapplyQueued = true;
  requestAnimationFrame(() => { reapplyQueued = false; paintActive(); });
}

function paintActive(): void {
  const reg = (globalThis as any).CSS?.highlights;
  const HighlightCtor = (globalThis as any).Highlight;
  if (!reg || !HighlightCtor) return;
  if (!active || active.st.code === null) { reg.delete(HL); return; }
  const { st, open, close } = active;
  const ranges: Range[] = [];
  for (const off of [open, close]) {
    const line = lineAtOffset(st, off);
    const r = charRange(st, line, off - st.starts[line]);
    if (r) ranges.push(r);
  }
  reg.set(HL, new HighlightCtor(...ranges));
}

function lineAtOffset(st: PaneState, off: number): number {
  let lo = 0;
  let hi = st.starts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (st.starts[mid] <= off) lo = mid; else hi = mid - 1;
  }
  return lo;
}

function setActive(next: { st: PaneState; open: number; close: number } | null): void {
  if (active && next && active.st === next.st && active.open === next.open) return;
  if (active) active.st.guideOf.get(active.open)?.classList.remove('active');
  active = next;
  if (active) active.st.guideOf.get(active.open)?.classList.add('active');
  paintActive();
}

/** 光标紧挨着的已配对大括号：先看光标右边的字符，再看左边的 */
function braceAt(st: PaneState, line: number, col: number): { open: number; close: number } | null {
  const code = st.code!;
  const base = st.starts[line];
  for (const c of [col, col - 1]) {
    if (c < 0 || c >= lineLen(st, line)) continue;
    const off = base + c;
    const ch = code.charCodeAt(off);
    if (ch !== 123 && ch !== 125) continue;
    const other = st.partner.get(off);
    if (other === undefined) continue;
    return ch === 123 ? { open: off, close: other } : { open: other, close: off };
  }
  return null;
}

function onSelectionChange(): void {
  const sel = window.getSelection();
  let st: PaneState | null = null;
  if (sel && sel.rangeCount > 0) for (const s of states.values()) if (s.code !== null && sel.focusNode && s.pre.contains(sel.focusNode)) st = s;
  if (st && sel && sel.isCollapsed) {
    const p = posFromDom(st, sel.focusNode, sel.focusOffset);
    if (p) {
      if (!expected || expected.st !== st || expected.line !== p.line || expected.col !== p.col) st.goalCol = null;
      expected = null;
      const b = braceAt(st, p.line, p.col);
      setActive(b ? { st, ...b } : null);
    }
  }
  refreshCaret();
}

// ── 键盘 ──

const isWord = (c: string): boolean => /[\w$À-￿]/.test(c);

function onKey(st: PaneState, e: KeyboardEvent): void {
  if (st.code === null) return;
  const sel = window.getSelection();
  if (!sel) return;
  const mod = e.ctrlKey || e.metaKey;
  const last = st.starts.length - 1;
  if (mod && (e.key === 'a' || e.key === 'A')) {
    const a = domFromPos(st, 0, 0);
    const b = domFromPos(st, last, lineLen(st, last));
    if (a && b) { sel.setBaseAndExtent(a.node, a.offset, b.node, b.offset); e.preventDefault(); }
    return;
  }
  const keys = ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown'];
  if (!keys.includes(e.key) || e.altKey) return;
  const cur = sel.rangeCount > 0 ? posFromDom(st, sel.focusNode, sel.focusOffset) : null;
  if (!cur) return; // 光标不在这一栏：保留浏览器默认的滚动
  e.preventDefault();
  const shift = e.shiftKey;
  let { line, col } = cur;
  // 有选中范围、不按 Shift 时左右键先收拢到范围的起点或终点
  if (!shift && !sel.isCollapsed && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
    const r = sel.getRangeAt(0);
    const edge = e.key === 'ArrowLeft' ? posFromDom(st, r.startContainer, r.startOffset) : posFromDom(st, r.endContainer, r.endOffset);
    if (edge) ({ line, col } = edge);
  } else {
    const text = st.code.slice(st.starts[line], lineEnd(st, line));
    const vertical = e.key === 'ArrowUp' || e.key === 'ArrowDown' || e.key === 'PageUp' || e.key === 'PageDown';
    if (vertical) {
      const goal = st.goalCol ?? col;
      const page = Math.max(1, Math.floor(st.pre.clientHeight / (st.rh || 20)) - 1);
      const step = e.key === 'ArrowUp' ? -1 : e.key === 'ArrowDown' ? 1 : e.key === 'PageUp' ? -page : page;
      line = Math.max(0, Math.min(last, line + step));
      col = Math.min(goal, lineLen(st, line));
      st.goalCol = goal;
    } else {
      st.goalCol = null;
      if (e.key === 'ArrowLeft') {
        if (col === 0) { if (line > 0) { line--; col = lineLen(st, line); } }
        else if (mod) { let c = col; while (c > 0 && !isWord(text[c - 1])) c--; while (c > 0 && isWord(text[c - 1])) c--; col = c; }
        else col--;
      } else if (e.key === 'ArrowRight') {
        if (col >= text.length) { if (line < last) { line++; col = 0; } }
        else if (mod) { let c = col; while (c < text.length && !isWord(text[c])) c++; while (c < text.length && isWord(text[c])) c++; col = c; }
        else col++;
      } else if (e.key === 'Home') {
        if (mod) { line = 0; col = 0; }
        else { const first = text.length - text.trimStart().length; col = col === first ? 0 : first; }
      } else if (e.key === 'End') {
        if (mod) { line = last; col = lineLen(st, last); }
        else col = text.length;
      }
    }
  }
  const to = domFromPos(st, line, col);
  if (!to) return;
  expected = { st, line, col };
  if (shift && sel.anchorNode && st.pre.contains(sel.anchorNode)) sel.setBaseAndExtent(sel.anchorNode, sel.anchorOffset, to.node, to.offset);
  else sel.collapse(to.node, to.offset);
  ensureVisible(st, line, col);
}

function ensureVisible(st: PaneState, line: number, col: number): void {
  const box = caretBox(st, line, col);
  if (!box) return;
  const pre = st.pre;
  const rh = st.rh || 20;
  if (box.y < pre.scrollTop) pre.scrollTop = box.y;
  else if (box.y + rh > pre.scrollTop + pre.clientHeight) pre.scrollTop = box.y + rh - pre.clientHeight;
  // 左边有固定的行号栏：光标要落在行号栏右边
  const gutter = Math.max(0, st.ox - 16);
  if (box.x < pre.scrollLeft + gutter + 8) pre.scrollLeft = Math.max(0, box.x - gutter - 40);
  else if (box.x > pre.scrollLeft + pre.clientWidth - 8) pre.scrollLeft = box.x - pre.clientWidth + 40;
}

// ── 双击选词：Windows 上浏览器会把词后面的空格一起选上（「智能选择」），这里收回到词本身 ──

function trimWordSelection(st: PaneState): void {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0 || sel.isCollapsed || st.code === null) return;
  const r = sel.getRangeAt(0);
  const a = posFromDom(st, r.startContainer, r.startOffset);
  const b = posFromDom(st, r.endContainer, r.endOffset);
  if (!a || !b || a.line !== b.line) return;
  const text = st.code.slice(st.starts[a.line] + a.col, st.starts[b.line] + b.col);
  const lead = text.length - text.trimStart().length;
  const trail = text.length - text.trimEnd().length;
  if ((lead === 0 && trail === 0) || lead + trail >= text.length) return;
  const s = domFromPos(st, a.line, a.col + lead);
  const e = domFromPos(st, b.line, b.col - trail);
  if (s && e) sel.setBaseAndExtent(s.node, s.offset, e.node, e.offset);
}

// ── 复制：按显示的代码文本输出，不带行号，行与行之间用换行 ──

function onCopy(e: ClipboardEvent): void {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0 || sel.isCollapsed || !e.clipboardData) return;
  const r = sel.getRangeAt(0);
  for (const st of states.values()) {
    if (st.code === null || !st.pre.contains(r.startContainer) || !st.pre.contains(r.endContainer)) continue;
    const a = posFromDom(st, r.startContainer, r.startOffset);
    const b = posFromDom(st, r.endContainer, r.endOffset);
    if (!a || !b) return;
    const from = st.starts[a.line] + Math.min(a.col, lineLen(st, a.line));
    const to = st.starts[b.line] + Math.min(b.col, lineLen(st, b.line));
    e.clipboardData.setData('text/plain', st.code.slice(from, to));
    e.preventDefault();
    return;
  }
}

/** 验收与调试用：当前高亮的一对括号所在的行列 */
export function activeBraces(): { pane: string; open: [number, number]; close: [number, number] } | null {
  if (!active) return null;
  const { st, open, close } = active;
  const lo = lineAtOffset(st, open);
  const lc = lineAtOffset(st, close);
  return { pane: st.pre.id, open: [lo, open - st.starts[lo]], close: [lc, close - st.starts[lc]] };
}
