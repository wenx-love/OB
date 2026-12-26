/**
 * 浏览器自带函数的调用：认出是哪个请求、哪个头、哪个 Cookie
 */
import { lineStartOffsets } from '../../../core/generator.js';
import { mapRange, viewSpotAt, type ViewSpot } from '../../../core/pos-map.js';
import { type WireField } from '../../../core/semantic-names.js';
import { type Atom } from '../../../core/field-verdict.js';
import { classifyFields } from '../../../core/request-secrets.js';
import type { CipherHit } from '../../../core/cipher-search.js';
import type { CallValue } from '../../../core/crypto-calls.js';
import { type VmInterpreterSpot } from '../../../core/local-analysis.js';
import type { NetworkRequestInfo, CallRecordRow, CallRecordFrame, CallRecordWatch } from '../../debugger/types.js';
import type { Script } from './types.js';
import { hexText, shortUrl } from './text.js';
import { discoveredScripts, isInlineScript, pageLine } from './script-store.js';
import { lineForOffset } from './semantic-store.js';
import { provLine } from './detail-lines.js';
import { type LocalOwner, localTry } from './local-worker.js';
import { restoredPosOf, restoredRemovedOf } from './selection.js';
import { ENTRY_SCAN_MAX, ONE_SCRIPT_MAX, type RecPoint, TRACE_DEPTH_MAX, callRec, cryptoCalls, mixedUp, nativeCalls, nestedIn, ranIn, recPoints, returnUnseen, unseenLabels } from './recording-store.js';
import { frameScriptOffset, lineStartsOfScript, wireFieldsOf } from './field-origin.js';
import { fetchScriptSource } from './page-scripts.js';

// ── 2026-12-06 盯浏览器自带的函数（debugger/types.ts 的 CallRecordWatch）：请求参数、请求头、Cookie 是谁加的 ──
// 用户（华能电商 ec.chng.com.cn）：「瑞数也去了解一下」「这个案例有JSVMP」「你看看插件能不能弄这个了」。地址里的 kbfJdf1e、同名请求头、
// Cookie S6J51OuUjLieP 都不是业务代码写的，名字也是运行时算的，在源码里找不到写入位置：记录时停在浏览器自带的那几个函数上，看是谁调用的
export const WATCH_TEXT: Record<CallRecordWatch['what'], string> = { 'xhr-open': 'XMLHttpRequest.open', fetch: 'fetch', 'set-header': 'setRequestHeader', cookie: 'document.cookie 的写入', btoa: 'btoa',
  'subtle-encrypt': 'crypto.subtle', 'subtle-decrypt': 'crypto.subtle', 'subtle-sign': 'crypto.subtle', 'subtle-digest': 'crypto.subtle', 'subtle-import': 'crypto.subtle' };
/** 一个请求里值像加密的请求头、Cookie 盯着（只在写这几个名字时停）；open、fetch 都盯（看是谁调用的、XMLHttpRequest 的方法换没换）。同一个函数只给一项（后台按函数下断点） */
export function watchesFor(r: NetworkRequestInfo): CallRecordWatch[] {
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
export const watchText = (ws: CallRecordWatch[]): string => [...new Set(ws.map((w) => WATCH_TEXT[w.what] + (w.names?.length ? '（' + w.names.join('、') + '）' : '')))].join('、');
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
export async function vmBelow(c: CallRecordRow, upTo: number, alive: () => boolean): Promise<{ frame: number; spot: VmInterpreterSpot } | null | undefined> {
  for (let i = 0; i <= Math.min(upTo, 3, c.frames.length - 1); i++) {
    const s = await vmOfFrame(c.frames[i], alive);
    if (!alive()) return undefined;
    if (s) return { frame: i, spot: s };
  }
  return null;
}
export function vmText(c: CallRecordRow, v: { frame: number; spot: VmInterpreterSpot }, did: string): string {
  const s = v.spot;
  return '帧 #' + v.frame + '（' + nativeFrameText(c.frames[v.frame]) + '）在一个 JSVMP 解释器里：函数 ' + (s.fnName || '(匿名函数)') + '，' + DISPATCH_TEXT[s.dispatch] + '，' + s.handlers + ' 个处理分支'
    + (s.programLength !== null ? '，字节码 ' + s.programLength + ' 个' : '，字节码运行时组装，长度未知') + '。' + did + '是解释器一条条执行字节码做的，算法不以源码的形式出现';
}
/** 一帧在哪：左侧列表里有这个脚本的照常写；没有的（eval 出来的）写「没有地址的脚本」和它有多大 */
export function nativeFrameText(fr: CallRecordFrame): string {
  if (frameScriptOffset(fr)) return frameSpot(fr).text;
  const ds = discoveredScripts.get(fr.scriptId);
  const size = ds && typeof ds.source === 'string' && ds.source ? '，' + ds.source.length.toLocaleString() + ' 个字符' : '';
  return (fr.url ? shortUrl(fr.url) : '没有地址的脚本（eval 之类生成的' + size + '）') + ' 第 ' + (fr.lineNumber + 1) + ' 行第 ' + (fr.columnNumber + 1) + ' 列 · ' + (fr.functionName || '(匿名函数)');
}
/** 这一帧的函数是页面换上去的哪几个（停下时读的 XMLHttpRequest 的方法、fetch 的位置；同一段代码造出的几个函数位置相同） */
export function hookedAs(c: CallRecordRow, fr: CallRecordFrame | undefined): string[] {
  if (!fr?.fn || !c.hooked?.length) return [];
  return c.hooked.filter((h) => h.scriptId === fr.scriptId && h.lineNumber === fr.fn!.lineNumber && h.columnNumber === fr.fn!.columnNumber).map((h) => h.name.replace('.prototype', ''));
}
export const argStrings = (c: CallRecordRow, frame: number): string[] => c.args.filter((a) => a.frame === frame && a.name.startsWith('arguments[') && a.s !== undefined).map((a) => a.s!);
/** 地址里去掉一个参数：业务代码调用时传的应当就是它。raw：参数在地址里的原样（name=value） */
export function withoutParam(url: string, name: string): { bare: string; raw: string } | null {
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
export function sameUrl(s: string, full: string): boolean {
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
export function matchQuery(r: NetworkRequestInfo, f: WireField): NativeMatch | null {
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
export function matchHeader(r: NetworkRequestInfo, f: WireField): NativeMatch | null {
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
export function matchCookie(r: NetworkRequestInfo, f: WireField): NativeMatch | null {
  const named = (c: CallRecordRow): boolean => (c.names?.length === 1 && c.names[0] === f.field) || c.args.some((a) => a.s !== undefined && a.s.startsWith(f.field + '='));
  const rows = nativeCalls.filter((c) => c.what === 'cookie' && c.time <= r.time + 1000 && named(c));
  if (!rows.length) return null;
  const has = (c: CallRecordRow): boolean => f.value.length >= 6 && c.args.some((a) => a.s !== undefined && (a.s === f.value || a.s.startsWith(f.field + '=' + f.value)));
  const exact = rows.filter(has).sort((a, b) => b.time - a.time)[0];
  const c = exact ?? rows.sort((a, b) => b.time - a.time)[0];
  return { c, adder: -1, hookedFrame: firstHooked(c, 0), count: rows.length, exact: !!exact };
}
/** 记到页面脚本写过的 Cookie 的名字 */
export function scriptCookieNames(): string[] {
  const out = new Set<string>();
  for (const c of nativeCalls) {
    if (c.what !== 'cookie') continue;
    if (c.names?.length === 1) out.add(c.names[0]);
    else for (const n of c.names ?? []) if (c.args.some((a) => a.s !== undefined && a.s.startsWith(n + '='))) out.add(n);
  }
  return [...out];
}
/**
 * 定位一次调用：调用栈上从加密函数往外，和用这个值的那次调用（参数里有这个值、时间离得最近的）开始不同的那一帧——
 * 两次都经过同一个加密函数、同一个包装函数时，从这一帧起才是各走各的（nhsa：派生密钥的那一处）。找不到用它的调用时，取调用加密函数的那一帧
 */
export function chainFrame(c: CallRecordRow, texts: string[], bytes: Uint8Array): CallRecordFrame | null {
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
export const scriptLabel = (sc: Script): string => sc.url ? shortUrl(sc.url) + (isInlineScript(sc) ? '（内联脚本）' : '')
  : (sc.scriptId ? 'VM' + sc.scriptId + '（eval 之类生成的，' : '没有地址的脚本（eval 之类生成的，') + sc.source.length.toLocaleString() + ' 个字符）';
/**
 * 这一帧的函数在右栏里叫什么（2026-12-26 mashangpa 第 10 题：hoo 在右栏叫 sha256Hash）：右栏改过名的写右栏的名字，后面注明页面里的原名。
 * 同一个原名在几个函数里都有的，取这一帧前面最近的那个声明
 */
function nameInView(sc: Script, fn: string, offset: number): string {
  let hit: { renamedTo: string; declStart: number } | null = null;
  for (const r of ((sc as any)._semanticRenames ?? []) as { original: string; renamedTo: string; declStart: number }[])
    if (r.original === fn && (!hit || (r.declStart <= offset && (hit.declStart > offset || r.declStart > hit.declStart)))) hit = r;
  return hit ? hit.renamedTo + '（原名 ' + fn + '）' : fn;
}
/** 记录到的一帧在哪：脚本、行（有还原视图的写还原后的行；压成一行的脚本写第几列）、函数名，和那一行的代码 */
export function frameSpot(fr: CallRecordFrame): { text: string; code: string | null; view?: { sc: Script; spot: ViewSpot; inView: (code: string, at: number, line: number) => { text: string; code: string } } } {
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
    const inView = (code: string, x: number, ln: number): { text: string; code: string } => {
      const ls = code.lastIndexOf('\n', x - 1) + 1, le = code.indexOf('\n', x);
      return { text: scriptLabel(sc) + ' 还原后第 ' + ln + ' 行 · ' + nameInView(sc, fn, at.offset), code: code.slice(ls, le < 0 ? code.length : le).trim().slice(0, 240) };
    };
    const spot = viewSpotAt(pm!, g);
    return { ...inView(rec, g, line), ...(spot ? { view: { sc, spot, inView } } : {}) };
  }
  const starts = lineStartsOfScript(sc);
  const ln = lineForOffset(starts, at.offset);
  const ls = ln >= 0 ? starts[ln] : 0;
  const le = ln >= 0 && ln + 1 < starts.length ? starts[ln + 1] : sc.source.length;
  // 内联脚本的行号按页面（2026-12-15：内联脚本现在也会进列表；和写入位置那几行、「源代码」面板里 HTML 的行号一样）
  return { text: scriptLabel(sc) + ' 第 ' + pageLine(sc, ln + 1) + ' 行' + (le - ls > 500 ? '第 ' + (at.offset - ls + 1) + ' 列' : '') + ' · ' + fn, code: sc.source.slice(at.offset, at.offset + 160).replace(/\s+/g, ' ') };
}
/**
 * 2026-12-25 用户（mashangpa 第 10 题，调用栈里一半是 DRJAz、kLqfJ 这种）：混淆器的代理函数（function (a, b) { return a(b); }）在右栏已经内联、删掉了，
 * 这样的帧没有对应的行，照位置表会指到包着它的函数的第一行。这一帧是不是落在右栏删掉的代码里
 */
export function frameGone(fr: CallRecordFrame): boolean {
  const at = frameScriptOffset(fr), del = at && typeof at.sc.recovered === 'string' ? restoredRemovedOf.get(at.sc) : undefined;
  if (!at || !del) return false;
  for (let i = 0; i < del.length; i += 2) if (at.offset >= del[i] && at.offset < del[i + 1]) return true;
  return false;
}
/** 第 k 帧在右栏删掉了的话，往外找到还在的那一帧：代理函数那一句在右栏就写在调用它的那一行。都删掉了的还给 k */
export function frameShown(frames: CallRecordFrame[], k: number): number {
  let i = k;
  while (i < frames.length && frameGone(frames[i])) i++;
  return i < frames.length ? i : k;
}
/** 第 k 帧在列出来的调用栈里是第几帧（右栏删掉的不列、不数） */
export function frameNo(frames: CallRecordFrame[], k: number): number {
  const at = frameShown(frames, k);
  let n = 0;
  for (let i = 1; i <= at; i++) if (!frameGone(frames[i])) n++;
  return n || k;
}
/** 列出来的调用栈：第 0 帧（加密函数自己）和 keep 总是列，右栏删掉的不列。i 是原来的第几帧，no 是列出来的第几帧 */
export function stackFrames(frames: CallRecordFrame[], count: number, keep = 0): { fr: CallRecordFrame; i: number; no: number }[] {
  const out: { fr: CallRecordFrame; i: number; no: number }[] = [];
  for (let i = 0; i < frames.length && (out.length < count || i <= keep); i++) if (i === 0 || i === keep || !frameGone(frames[i])) out.push({ fr: frames[i], i, no: out.length });
  return out;
}
/** 一个值最早出现在哪一帧：从读到它的那一帧往上，局部变量里还有它的最外面一帧。null：读过的几帧里都有（更上面的没读，定不了） */
export function outermostHolder(c: CallRecordRow, a: CallValue): { frame: number; names: string[] } | null {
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
export async function sameParam(at: NonNullable<ReturnType<typeof frameScriptOffset>>, name: string, owner: LocalOwner, word: string): Promise<boolean> {
  const r = await localTry<('same' | 'changed' | 'unknown')[]>({ job: 'param-same', code: at.sc.source, items: [{ at: at.offset, name }] }, owner, word + '位置：看参数改过没有出错');
  return r?.[0] === 'same';
}
export async function holderBeyond(c: CallRecordRow, a: CallValue, owner: LocalOwner, word: string, alive: () => boolean): Promise<{ frame: number; names: string[] } | null | undefined> {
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
export function frameOfCall(c: CallRecordRow, o: CallRecordRow, from: number): number {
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
export function libraryLayers(c: CallRecordRow, outer: CallRecordRow[]): number {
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
export interface StackMark { index: number; name: string; title: string; /** 第 0 帧是什么函数 */ self: string; /** 标着的那一行做了什么 */ here: string }
/** 记录到的一个参数是怎么来的：与请求里的哪些值相同、是不是写死的；都不是就是调用时算出来的 */
/** 短的一段（"9527" 这种）是不是带着引号原样写在这次调用的调用栈前几帧所在的那几行代码里 */
export function literalNear(c: CallRecordRow, text: string): string | null {
  if (text.length < 2 || text.length > 200) return null;
  for (let i = 0; i < Math.min(6, c.frames.length); i++) {
    const at = frameScriptOffset(c.frames[i]);
    if (!at) continue;
    const win = at.sc.source.slice(Math.max(0, at.offset - 600), at.offset + 600);
    if (['"', "'", '`'].some((q) => win.includes(q + text + q))) return '原样写在' + (i === 0 ? '这个函数' : '调用栈往上第 ' + frameNo(c.frames, i) + ' 帧') + '那一处的代码里（' + shortUrl(at.sc.url) + ' · ' + (c.frames[i].functionName || '(匿名函数)') + '，见下面的调用栈）';
  }
  return null;
}
/** 一个值是不是别的记录到的函数返回的（往里追时连同记下来的）：离这次调用最近的那一次 */
export function producedBy(text: string, c: CallRecordRow): CallRecordRow | null {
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
export function jsonSourcesNear(c: CallRecordRow, atoms: Atom[]): { label: string; text: string }[] {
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
export interface RecordedVerdict { lines: HTMLElement[]; settled: boolean; note: string; nameComputed?: boolean; located?: boolean; process?: HTMLElement[];
  /** 定下来的是分组加密：算法、密钥、IV、明文（面板上已经写了，导出时用，见 noteCipher） */
  cipher?: CipherHit;
  /**
   * lines 里「加密位置」这一段（标题、调用栈）从第几行起；没有这一段时没有。
   * 2026-12-08 用户：「加密方式要写在加密位置的前面」——这里没定下加密方式时，后面核对出来的加密方式插在这一行前面
   */
  placeAt?: number;
  /** 调用栈那几行从 lines 的第几行起（它前面是标题和传给它的值） */
  rowsAt?: number;
  /** 算出这个值的那次加密调用（上面写了它的调用栈）的各帧：写入位置在这些帧经过的地方的，就是这次的值的写入位置 */
  frames?: { scriptId: string; lineNumber: number; columnNumber: number }[] }
/** 往里追到哪了：算出这个值的函数里面调用的函数有没有也记录、有没有返回这个值的 */
export function traceStatusLine(c: CallRecordRow): HTMLElement | null {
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
