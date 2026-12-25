/**
 * 选中的文字对回原文的哪一段
 */
import { paneSelection, paneCodeText } from '../code-reading.js';
import { parseCode } from '../../../core/parser.js';
import { FN_SOURCE_MAX } from '../../debugger/capture-types.js';
import { lineStartOffsets } from '../../../core/generator.js';
import { mapRange, pickedSpots, type PickedSpots } from '../../../core/pos-map.js';
import type { Script } from './types.js';
import { codeOriginal, codeRecovered, tipPosSel } from './dom.js';
import { session } from './session.js';
import { discoveredScripts } from './script-store.js';
import { selectionToOriginal } from './locate.js';

/** 右栏用的已验证替换（原文 [start, end) → 值的写法），不写进缓存 */
export const decodedSpansOf = new WeakMap<Script, { start: number; end: number; text: string }[]>();
/** 位置映射 [生成代码偏移, 原文偏移, …]：还原后代码（还原视图给出）、格式化后的原文（格式化时给出）。两栏互相定位用，不写进缓存 */
export const restoredPosOf = new WeakMap<Script, Int32Array>();
export const formattedPosOf = new WeakMap<Script, Int32Array>();
/** 还原视图里代入的值在原文里换掉的整段 [起点, 终点, …] */
export const restoredExtendOf = new WeakMap<Script, Int32Array>();
/** 还原视图里整段删掉的代码在原文里的范围 [起点, 终点, …] */
export const restoredRemovedOf = new WeakMap<Script, Int32Array>();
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
export const selTip = document.createElement('div');
export type FnLoc = { scriptId: string; lineNumber: number; columnNumber: number };
/** 设置「悬停显示位置」（2026-12-01 用户）：above 上方（默认）、below 下方、auto 哪边空间大放哪边 */
export const TIP_POS_KEY = 'ob_recover_tip_pos';
export function tipPos(): 'above' | 'below' | 'auto' { const v = tipPosSel?.value || localStorage.getItem(TIP_POS_KEY) || 'above'; return v === 'below' || v === 'auto' ? v : 'above'; }
/** 函数代码格式化后的结果（按源码缓存） */
export const fnFormatCache = new Map<string, string>();
/** 右栏代码解析一次后缓存（只在页面给的函数文本被截断、要按语法树找函数结尾时用） */
let restoredAstCache: { code: string; ast: any } | null = null;
/**
 * 页面给的函数文本（Function.prototype.toString，原文）在右栏里对应的还原后函数。
 * 按函数位置在原文里找到这段文本（位置落在函数开头或参数处，取它之前最近的一处），用位置映射对到右栏；
 * 截出来的必须能当一个完整的函数（函数表达式或对象方法）解析，再去掉整体缩进。别的脚本、右栏不是当前的还原结果、对不上时返回 null
 */
export function restoredFunctionText(loc: FnLoc, original: string): string | null {
  const sc = session.activeScript;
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
export function mouseOnSelection(x: number, y: number): boolean {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return false;
  const range = sel.getRangeAt(0);
  if (!codeOriginal.contains(range.commonAncestorContainer) && !codeRecovered.contains(range.commonAncestorContainer)) return false;
  for (const rc of Array.from(range.getClientRects())) if (x >= rc.left - 2 && x <= rc.right + 2 && y >= rc.top - 2 && y <= rc.bottom + 2) return true;
  return false;
}
export function hideSelTip(): void {
  selTip.hidden = true;
}
/**
 * 2026-12-01：选区在原文里的范围 [s, e)。左栏显示原文：就是选区；格式化后的原文、右栏：按位置映射（posMap）对回原文——
 * 选区里每个有位置的记号对回原文，取最前到最后一个记号的末尾、补齐括号；右栏的解码值对回整个解码调用。没有映射时退回按文字比对
 */
export function selectionOriginalRange(pre: HTMLPreElement): { sc: Script; s: number; e: number; exact: boolean; spots?: PickedSpots } | null {
  const sc = session.activeScript;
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
    if (r) return { sc, s: r.start, e: r.end, exact: r.exact, ...(pre === codeRecovered && r.exact ? { spots: pickedSpots(pm, fs0, fe0, sc.source) ?? undefined } : {}) };
  }
  const o = selectionToOriginal(pre);
  return o ? { sc, s: o.offset, e: o.offset + Math.max(1, fe0 - fs0), exact: false } : null;
}
/** 原文 [s, e) 在某一栏代码里的范围（左栏显示原文时就是它；否则按这一栏的位置映射）；对不上返回 null */
export function originalRangeInPane(to: HTMLPreElement, sc: Script, s: number, e: number): { start: number; end: number; exact: boolean } | null {
  const code = paneCodeText(to);
  if (code === null) return null;
  if (to === codeOriginal && code === sc.source) return { start: s, end: e, exact: true };
  const pm = to === codeOriginal ? formattedPosOf.get(sc) : restoredPosOf.get(sc);
  const current = to === codeOriginal ? code === (sc as any)._formatted : code === sc.recovered;
  if (!pm || !current) return null;
  return mapRange(pm, 'input-to-gen', s, e, code);
}
