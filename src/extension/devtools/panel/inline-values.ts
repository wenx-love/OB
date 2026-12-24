/**
 * 断点时行尾的值、定值，点开看完整内容
 */
import { parseStruct, arrayNeedsRows, structSummary, type StructParts } from '../object-preview.js';
import { lineStartOffsets } from '../../../core/generator.js';
import { highlightLines } from '../highlight.js';
import type { LoadStability } from '../../../core/restored-view.js';
import type { Script } from './types.js';
import { codeOriginal, codeRecovered } from './dom.js';
import { esc } from './text.js';
import { session } from './session.js';
import { fieldObsByUrl, fixedDeclsOf, globalValuesByUrl, lineForOffset, loadKeyOf, loadStatus, nameEvidenceByUrl, observedKeyByUrl, pauseSnaps, structuralByUrl, wireRequests } from './semantic-store.js';
import { callSandbox } from './format-worker.js';
import { fnFormatCache } from './selection.js';

export function clearSemanticEvidence(): void {
  fieldObsByUrl.clear();
  observedKeyByUrl.clear();
  pauseSnaps.length = 0;
  wireRequests.length = 0;
  nameEvidenceByUrl.clear();
  structuralByUrl.clear();
  session.inlinePause = null;
  session.branchPause = null;
  constValuesByUrl.clear();
  globalValuesByUrl.clear();
}
export function fixedValuesFor(script: Script): { declStart: number; value: string; kind: ConstKind; loads: LoadStability }[] {
  const m = constValuesByUrl.get(script.url);
  const fixed = fixedDeclsOf(script);
  if (!m || !fixed.size) return [];
  const out: { declStart: number; value: string; kind: ConstKind; loads: LoadStability }[] = [];
  for (const d of fixed) { const v = m.get(d); if (v && !v.truncated) out.push({ declStart: d, value: v.value, kind: v.kind, loads: loadStatus(loadKeyOf(script, d)) }); }
  return out;
}
const INLINE_MAX = 6;

// ── 定值（2026-11-29 用户：「_0x528173 不是定值吗？哪些是定值显示出来，太长用省略号，点一下上方出现完整的值」） ──
// 还原视图按加密库参数约定认出、且从未重新赋值的 key / iv / 密钥文本等（script._cryptoConstants）；
// 断点时读到一次值后整个页面期间都显示（定值不会变），在两栏里出现这个名字的每一行行尾。点行尾在上方弹出完整的值
type ConstKind = 'string' | 'number' | 'boolean';
export const constValuesByUrl = new Map<string, Map<number, { value: string; kind: ConstKind; truncated: boolean }>>();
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
export const inlineItemsOfTd = new WeakMap<Element, { name: string; full: string; ref?: { objectId: string; pauseId: number } }[]>();
export function placeInlineMarker(td: Element): void {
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
export const inlineDecorators = new WeakMap<HTMLPreElement, (row: HTMLTableRowElement) => void>();
export function decorateInline(): void {
  for (const pre of [codeOriginal, codeRecovered]) {
    inlineDecorators.delete(pre);
    pre.querySelectorAll('td.line-code > .inl').forEach((m) => m.remove());
    pre.querySelectorAll('td.line-code[data-inline]').forEach((td) => td.removeAttribute('data-inline'));
    pre.querySelectorAll('tr.code-row.cov-skip').forEach((tr) => tr.classList.remove('cov-skip'));
  }
  const sc: any = session.activeScript;
  if (!sc) return;
  const ip = session.inlinePause && session.inlinePause.url === sc.url ? session.inlinePause : null;
  const bp = session.branchPause && session.branchPause.url === sc.url ? session.branchPause : null;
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
export function constRow(c: { name: string; full: string; ref?: { objectId: string; pauseId: number } }, onFull?: () => void): HTMLElement {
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
  if (c.ref && session.manualPanel) {
    void session.manualPanel.fullObject(c.ref.objectId, c.ref.pauseId).then((t) => {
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
export function showCodeValue(el: HTMLElement, text: string, onFormatted?: () => void): void {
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
export const constPop = document.createElement('div');
