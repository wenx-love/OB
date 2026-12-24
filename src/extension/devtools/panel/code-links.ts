/**
 * 可以点的代码位置：跳到函数、跳到调用栈的一帧
 */
import { paneCodeText } from '../code-reading.js';
import { lineStartOffsets } from '../../../core/generator.js';
import { mapRange } from '../../../core/pos-map.js';
import type { ChainResult, ChainRow } from '../../../core/call-chain.js';
import type { CallRecordFrame } from '../../debugger/types.js';
import type { Script } from './types.js';
import { codeOriginal, codeRecovered } from './dom.js';
import { shortUrl, waitUntil } from './text.js';
import { rtLog, setStatus } from './log.js';
import { session } from './session.js';
import { discoveredScripts, isInlineScript, pageLine, scripts } from './script-store.js';
import { lineForOffset } from './semantic-store.js';
import { provEvidence, provHead } from './detail-lines.js';
import { type LocalOwner, localTry } from './local-worker.js';
import { cdpPosOf, runtimeOf } from './breakpoints.js';
import { ensurePaneVisible } from './locate.js';
import { type FnLoc, restoredPosOf } from './selection.js';
import { type CodeSrc, liveScriptId } from './decrypt-sites.js';
import { RECOVERED_EMPTY, RECOVERED_PENDING, ensureRestoredView, prefetchRowView } from './restored-view.js';
import { ONE_SCRIPT_MAX } from './recording-store.js';
import { flashRow, prefetchFormat, revealOffset, scriptLi } from './jump.js';
import { selectScriptSoon } from './script-flow.js';
import { frameScriptOffset } from './field-origin.js';
import { listFrameScripts } from './page-scripts.js';
import { frameSpot, nativeFrameText, scriptLabel } from './native-calls.js';

// ── 跳到函数定义、回到断点（2026-12-01 用户：「悬停发现是个函数，点击一下就定位到那个函数那边，然后通过点击手动断点来回到断点的位置」）──
export async function jumpToFunction(loc: FnLoc, fromRight = false): Promise<string> {
  const seq = ++session.jumpSeq;
  let ds = discoveredScripts.get(loc.scriptId);
  let sc = ds && typeof ds.source === 'string' ? scripts.find((x) => x.url === ds!.url && x.source === ds!.source) : scripts.find((x) => x.scriptId === loc.scriptId);
  // 2026-12-15：页面 HTML 里的内联脚本、eval 出来的脚本还不在列表里：加进去再定位（eval 出来的小脚本后台没取源码的，向后台要）
  if (!sc) {
    await listFrameScripts([{ scriptId: loc.scriptId, lineNumber: loc.lineNumber, columnNumber: loc.columnNumber }], () => seq === session.jumpSeq);
    if (seq !== session.jumpSeq) return '';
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
  session.lastJump = { sc, offset, seq, at: Date.now() };
  if (session.activeScript !== sc) {
    selectScriptSoon(sc, scriptLi(sc));
    const ok = await waitUntil(() => session.activeScript === sc && paneCodeText(codeOriginal) === ((sc as any)._formatted ?? sc.source), 20000);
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
    if (session.activeScript === sc) codeRecovered.textContent = RECOVERED_PENDING;
    setStatus('原始代码里已标出这一处；正在生成 ' + shortUrl(sc.url) + ' 的还原视图，好了再标到还原后代码里…');
    try {
      await ensureRestoredView(sc);
    } catch (e: any) {
      rtLog('warn', '跳到定义：生成还原视图失败：' + String(e?.message ?? e));
    }
    if (seq !== session.jumpSeq || session.activeScript !== sc) return '';
    if (typeof sc.recovered !== 'string') {
      if (codeRecovered.textContent === RECOVERED_PENDING) codeRecovered.textContent = RECOVERED_EMPTY;
      setStatus('还原视图没有生成出来：原始代码里标出的就是这一处');
      return '';
    }
    const st = sc.stats ?? {};
    setStatus('✅ ' + shortUrl(sc.url) + ' 的还原视图（跳到定义时自动生成）' + (typeof st.runtime === 'number' ? '— 运行时替换 ' + st.runtime + ' 处，静态化简 ' + st.static + ' 处' : ''));
    await waitUntil(() => session.activeScript === sc && typeof sc.recovered === 'string' && paneCodeText(codeRecovered) === sc.recovered, 20000);
    if (seq !== session.jumpSeq || session.activeScript !== sc) return '';
  }
  const showRight = fromRight && typeof sc.recovered === 'string';
  await ensurePaneVisible(showRight ? codeRecovered : codeOriginal);
  const r = revealOffset(sc, offset);
  return (showRight ? r.right : r.left || r.right) ? '' : '没能在' + (showRight ? '还原后代码' : '两栏') + '里找到这一行';
}
export function hookJump(sc: Script, off: number): void {
  const d = runtimeOf(sc);
  const pos = d ? cdpPosOf(sc, off, d) : null;
  if (!d || !pos) { setStatus('这一处对不回页面里的脚本'); return; }
  void jumpToFunction({ scriptId: d.scriptId, lineNumber: pos.lineNumber, columnNumber: pos.columnNumber }, true).then((why) => { if (why) setStatus('定位：' + why); });
}
export function nativeFrameRow(fr: CallRecordFrame, tag: string, strong: boolean): HTMLElement {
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
export const jumpToFrame = (fr: CallRecordFrame): void => {
  void jumpToFunction({ scriptId: fr.scriptId, lineNumber: fr.lineNumber, columnNumber: fr.columnNumber }, true).then((why) => { if (why) setStatus('定位：' + why); });
};
/** 记录到的一帧：在哪、那一行的代码；点了在代码里定位 */
export function callFrameRow(fr: CallRecordFrame, tag: string, strong: boolean): HTMLElement {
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
/** 代码里一个位置的说明与定位：脚本名、第几行；点了在代码栏里定位（restored：位置是还原后代码里的） */
export function codeSpot(sc: Script, code: string, offset: number, restored: boolean): { text: string; jump: () => void } {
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
export function codeRow(src: CodeSrc, start: number, end: number, tag: string, where: string, strong: boolean): HTMLElement {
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
export async function codePlaceRows(src: CodeSrc, at: { start: number; end: number; fn: string }, word: '解密' | '加密', owner: LocalOwner, alive: () => boolean, isCall = true, name = word + '位置'): Promise<HTMLElement[] | null> {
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
