/**
 * 两栏代码：分块渲染、高亮、选词、搜索、对齐
 */
import { codeRendered, refreshBraceHighlight, revealLine, paneSelection, paneCodeText, paneShows, chunkFilled, paneRow } from '../code-reading.js';
import { lineStartOffsets } from '../../../core/generator.js';
import { highlightLines, highlightLinesFrom, unpackState, CODE_CHUNK_ROWS, HIGHLIGHT_MAX_LINES, HIGHLIGHT_START } from '../highlight.js';
import { codeOriginal, codeRecovered } from './dom.js';
import { esc } from './text.js';
import { session } from './session.js';
import { lineForOffset, markSandboxValues } from './semantic-store.js';
import { hideSelTip } from './selection.js';
import { inlineDecorators, placeInlineMarker } from './inline-values.js';
import { CHUNK_WATCH_MIN_ROWS, type ChunkFiller, HIGHLIGHT_MAX_CHARS, PROGRESSIVE_MIN_ROWS, chunkWatchers, codeRowHtml, fillers, openVisible, paneName, pauseLog, pendingPauseScroll, renderSeqOf, runInBackground } from './pause-rows.js';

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
  if (pre === codeRecovered && session.activeScript) markSandboxValues(session.activeScript);
}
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
export function renderCodeWithLineNumbers(pre: HTMLPreElement, code: string, fold?: { key: string; origins: number[] | null }, hl?: Uint8Array): void {
  // 重新生成出来的和正显示着的一字不差（断点停下时常见：新读到的值没有改变代码）：不重画，滚动位置、选区、折叠、搜索结果都不动
  if (paneShows(pre, code, fold)) { pauseLog(paneName(pre) + ' render: same'); return; }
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
  openVisible(pre);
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
let wordShown: MarkedWord | null = null;
/** 大文件里已经标过这个词的块。屏幕外的块（cv-off）先不标，靠近可见区时再标：单个字母在一栏里可能有几万处 */
let wordChunks = new WeakSet<Element>();
function clearSelHighlights(): void {
  wordShown = null;
  wordChunks = new WeakSet();
  (globalThis as any).CSS?.highlights?.delete(WORD_HL);
}
/**
 * part：选中的是一个词的一部分（headers 里的 hea），别的词里的 hea 也标（2026-12-25 用户：「我选中hea，其它hea就不出现阴影了，这个我要求也要出现阴影」）。
 * 选中的是整个词时照旧只标整个的（选中 u，不标 url 里的 u）
 */
export interface MarkedWord { word: string; part: boolean }
/** 前一个、后一个字符：选区边上还连着标识符字符的，选中的就是词的一部分。只有一个字符的不标：到处都是 */
export function markedWord(text: string, before: string, after: string): MarkedWord | null {
  const word = text.trim(), id = /[a-zA-Z0-9_$]/;
  if (!markableWord(word)) return null;
  const part = (!/^\s/.test(text) && id.test(before) && id.test(word[0])) || (!/\s$/.test(text) && id.test(after) && id.test(word[word.length - 1]));
  return part && word.length < 2 ? null : { word, part };
}
export function wordPattern({ word, part }: MarkedWord): RegExp {
  const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(part ? escaped : `(?<![a-zA-Z0-9_$])${escaped}(?![a-zA-Z0-9_$])`, 'g');
}
/** root 里 word 的每一处 */
function wordRangesIn(root: Node, marked: MarkedWord, out: AbstractRange[]): void {
  const { word } = marked, re = wordPattern(marked);
  // 同上：一个常见名字在两栏里可能出现上万次，用 StaticRange，不让之后每次 DOM 变动都去调整它们
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let tn = walker.nextNode() as Text | null; tn; tn = walker.nextNode() as Text | null) {
    const text = tn.data;
    if (text.indexOf(word) < 0) continue;
    re.lastIndex = 0;
    for (let m = re.exec(text); m; m = re.exec(text)) out.push(new StaticRange({ startContainer: tn, startOffset: m.index, endContainer: tn, endOffset: m.index + m[0].length }));
  }
}
function highlightWordInPre(pres: HTMLPreElement[], word: MarkedWord): void {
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
export function markableWord(word: string): boolean {
  return word.length > 0 && word.length <= 60 && !/\s/.test(word) && (word.length > 1 || /[A-Za-z_$]/.test(word));
}
// 监听选择变化
let selTimer: any = null;
export function watchWordSelection(): void {
  document.addEventListener('selectionchange', () => {
    clearTimeout(selTimer);
    selTimer = setTimeout(() => {
      clearSelHighlights();
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed) return;
      // 选区两边紧挨着的字符：同一个词在一个文本节点里
      const r = sel.getRangeAt(0), beside = (n: Node, i: number): string => (n.nodeType === Node.TEXT_NODE ? (n as Text).data[i] ?? '' : '');
      const word = markedWord(sel.toString(), beside(r.startContainer, r.startOffset - 1), beside(r.endContainer, r.endOffset));
      if (!word) return;
      // 在搜索框等输入框里选字不触发代码高亮（否则每次输入都要遍历两栏全部代码）
      const ae = document.activeElement as HTMLElement | null;
      if (ae && (ae.tagName === 'INPUT' || ae.tagName === 'TEXTAREA')) return;

      // 在两个代码面板中都高亮
      highlightWordInPre([codeOriginal, codeRecovered], word);
    }, 150);
  });
}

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
export const searchStates: Record<string, SearchState> = {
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
export const searchedQuery = new Map<string, string>();
/**
 * 按行搜索：只在每行的代码单元格里找（不含行号，也不会跨行误配），只改动有匹配的行。
 * 旧实现每次都对整栏的几万个文本节点建偏移表，每个匹配再从头扫一遍，输入时主线程被占满。
 */
/** reveal 为 false：只重新标出匹配、不滚动（代码栏重新渲染后恢复搜索高亮时用） */
export function doSearch(id: string, reveal = true): void {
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
export function sourceLayout(): boolean {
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
export function originsOf(pre: HTMLPreElement): number[] | null {
  const sc: any = session.activeScript;
  if (!sc) return null;
  if (pre === codeOriginal) return sc._formatted ? (sc._formattedOrigins ?? null) : lineStartOffsets(sc.source);
  return typeof sc.recovered === 'string' ? (sc._recoveredOrigins ?? null) : null;
}
/** 第 ln 行（或它下面最近一行有位置的）在原文里的偏移 */
export function rowOrigin(pre: HTMLPreElement, ln: number): number {
  const o = originsOf(pre);
  if (!o) return -1;
  for (let i = ln; i < Math.min(o.length, ln + 50); i++) if (o[i] >= 0) return o[i];
  return -1;
}
/** 把 to 栏里与原文偏移 origin 对应的那一行，放到离栏顶 dy 像素的地方；返回是否对上 */
export function alignPaneTo(to: HTMLPreElement, origin: number, dy: number): boolean {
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
  openVisible(to);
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
export function alignToSearch(): boolean {
  if (onePaneLayout()) return false;
  for (const pre of [codeOriginal, codeRecovered]) {
    const a = searchAnchor(pre);
    if (a) return alignPaneTo(pre === codeOriginal ? codeRecovered : codeOriginal, a.origin, a.dy);
  }
  return false;
}
/** 这一栏顶上第一行可见代码：原文偏移与它离栏顶的距离（正在搜索时取当前匹配所在行） */
export function paneAnchor(pre: HTMLPreElement): { origin: number; dy: number } | null {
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
export function clearSearch(id: string): void {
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
export function navigateSearch(id: string, dir: 'prev' | 'next'): void {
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
// / 快捷键打开搜索
// 2026-11-29 用户要求：两栏顶上的标题、搜索一行默认不显示；按 / 或 Ctrl+F 在正在看的那一栏右上角弹出搜索框，Esc 关闭
export let lastPane: 'original' | 'recovered' | null = null;
export function trackOriginalFocus(): void {
  codeOriginal.addEventListener('focus', () => { lastPane = 'original'; });
}
export function trackRecoveredFocus(): void {
  codeRecovered.addEventListener('focus', () => { lastPane = 'recovered'; });
}
export function closeSearchBox(id: string, refocus: boolean): void {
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
export function openSearchWithSelection(): boolean {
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
