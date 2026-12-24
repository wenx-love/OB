/**
 * 两栏之间按位置定位，在 Sources 里打开
 */
import { paneSelection, paneRanges } from '../code-reading.js';
import { lineStartOffsets } from '../../../core/generator.js';
import { isBinaryString } from '../../../core/binary-payload.js';
import { copyHeaders, responseIsJson, type CopyRequestIn } from '../../../core/request-code.js';
import type { NetworkRequestInfo } from '../../debugger/types.js';
import type { Script } from './types.js';
import { codeOriginal } from './dom.js';
import { shortUrl } from './text.js';
import { rtLog, setStatus } from './log.js';
import { session } from './session.js';
import { bpRequest } from './breakpoints.js';

// ── 2026-12-10 用户（截图：左边的「请求」列表）：「右键请求，可以选择复制 Python 请求或者复制 Fetch 发请求（按钮名字你自己取一下）」 ──
// 写法在 core/request-code.ts（Python 照用户给的例子）。请求头用浏览器实际发出的（后台从 requestWillBeSentExtraInfo 交来）补上发请求时知道的；
// Cookie：面板记着的（不含 HttpOnly 的值）加上点复制时向后台要的这个地址现在的 HttpOnly 的（只放进复制的代码，不存）；没连接取不到的写成注释
/** 复制要用的：方法、地址、请求头、Cookie、正文。withCookies：要 HttpOnly 的 Cookie 的值（向后台要） */
export async function copyInputOf(r: NetworkRequestInfo, withCookies: boolean): Promise<CopyRequestIn> {
  const plain = r.cookies ?? [];
  let cookies = [...plain];
  const missing: string[] = [];
  const httpOnly = r.httpOnlyCookies ?? [];
  if (withCookies && httpOnly.length) {
    const got = session.rtStatus === 'connected' ? await bpRequest({ type: 'network-get-cookies', url: r.url }) : null;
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
  if (truncated && session.rtStatus === 'connected') {
    const got = await bpRequest({ type: 'network-get-post-data', netRequestId: r.requestId });
    if (got.ok && typeof got.data?.postData === 'string') { body = got.data.base64Encoded ? bodyFromBase64(got.data.postData) : got.data.postData; truncated = false; }
  }
  // 2026-12-18 用户：「自己判断响应是不是JSON，如果是就.json如果不是代码就.text」：按返回内容判断（取不到的按 Content-Type）
  let resp: string | null = null;
  if (session.manualPanel) {
    const got = await session.manualPanel.responseBody(r.requestId, r.url).catch(() => null);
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
export function selectionToOriginal(pre: HTMLPreElement): { sc: Script; offset: number; exact: boolean } | null {
  const sc = session.activeScript;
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
/** 两栏互相定位：把对上的那一段高亮（黄色，点这一栏时消失），横向看不到时滚到中间 */
const LOCATE_HL = 'ob-locate';
let locatePane: HTMLPreElement | null = null;
export function markLocate(pre: HTMLPreElement, start: number, end: number): boolean {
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
export function clearLocate(pre?: HTMLPreElement): void {
  if (pre && locatePane !== pre) return;
  (globalThis as any).CSS?.highlights?.delete(LOCATE_HL);
  locatePane = null;
}
/** 在 DevTools 的「源代码」面板里打开脚本并滚到这个原文偏移（行号、列号从 0 开始；内联脚本加上它在页面里的起点） */
export function openInSources(sc: Script, offset: number, exact: boolean): void {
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
/**
 * 两栏之间互相定位（2026-12-01 用户）：选区起点换成原文偏移（selectionToOriginal），再按目标栏的「行 → 原文偏移」表找到那一行，
 * 滚到中间、整行高亮（点这一栏时消失）；选中的文字在那一行（或往下几行）里出现时，把它选中，看得出对上的是哪一段
 */
/**
 * 单栏布局（两栏放不下时只显示一栏、上面有标签切换）里目标栏可能看不见：先切过去，等两帧让布局与切换自带的对齐做完，再定位。
 * 2026-12-01 验收：面板窄时「定位到还原后代码」把行高亮了、却停在原始代码那一栏
 */
export async function ensurePaneVisible(pre: HTMLPreElement): Promise<void> {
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
