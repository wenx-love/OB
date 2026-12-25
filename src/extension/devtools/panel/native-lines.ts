/**
 * 调用栈、浏览器自带函数、加密过程的显示
 */
import { type WireField } from '../../../core/semantic-names.js';
import { findingNote } from '../../../core/crypto-detect.js';
import { groupAlgorithmDetails } from '../algorithm-card.js';
import type { CallValue } from '../../../core/crypto-calls.js';
import { describeCall, type ProcCall } from '../../../core/call-process.js';
import type { NetworkRequestInfo, CallRecordRow, CallRecordFrame, CallRecordWatch } from '../../debugger/types.js';
import type { Script } from './types.js';
import { hostOf, shortUrl } from './text.js';
import { setStatus } from './log.js';
import { provEvidence, provHead, provLine, provLink } from './detail-lines.js';
import { type LocalOwner, localTry } from './local-worker.js';
import { ONE_SCRIPT_MAX, type RecPoint, cryptoCalls, mixedUp, nestedIn, recPoints } from './recording-store.js';
import { riverRound } from './rounds.js';
import { cryptoOf, frameScriptOffset } from './field-origin.js';
import { cookieLifeText, cookieSetBy } from './requests.js';
import { type StackMark, WATCH_TEXT, frameShown, holderBeyond, hookedAs, matchCookie, matchHeader, matchQuery, nativeFrameText, outermostHolder, sameParam, stackFrames, vmBelow, vmText } from './native-calls.js';
import { callFrameRow, jumpToFunction, nativeFrameRow } from './code-links.js';
import { riverMarkers } from './round-section.js';

/**
 * 请求参数、请求头、Cookie 是谁加的（记录时停在浏览器自带的函数上记到的），和 Cookie 是不是服务器发的。
 * lines：写在「写入位置」前面；why：加密方式写不确定的原因（在 JSVMP 解释器里）；found：有确定的结果（「写入位置 没找到」不再写）
 */
export async function nativeFieldLines(r: NetworkRequestInfo, f: WireField, alive: () => boolean): Promise<{ lines: HTMLElement[]; why: HTMLElement[]; found: boolean } | null> {
  const lines: HTMLElement[] = [];
  const why: HTMLElement[] = [];
  let found = false;
  const stack = (c: CallRecordRow, tag: (i: number) => string, strong: (i: number) => boolean, top: number): void => {
    lines.push(provHead('info', '这一次的调用栈', '', { hint: '点一行定位；第 0 帧是' + (c.what === 'cookie' ? '写 document.cookie 的代码' : '调用浏览器自带的 ' + WATCH_TEXT[c.what as CallRecordWatch['what']] + ' 的代码') }));
    c.frames.slice(0, Math.max(6, top + 2)).forEach((fr, i) => lines.push(nativeFrameRow(fr, tag(i), strong(i))));
  };
  const hookedLine = (c: CallRecordRow, fr: CallRecordFrame): string => {
    const names = hookedAs(c, fr);
    const all = (c.hooked ?? []).filter((h) => h.scriptId === fr.scriptId && fr.fn && h.lineNumber === fr.fn.lineNumber && h.columnNumber === fr.fn.columnNumber);
    return '页面把 ' + names.join('、') + ' 换成了自己的函数（' + nativeFrameText({ ...fr, lineNumber: all[0]?.lineNumber ?? fr.lineNumber, columnNumber: all[0]?.columnNumber ?? fr.columnNumber }).replace(/ · .*$/, '') + ' 开始的函数' + (names.length > 1 ? '，这几个是同一段代码造出的函数' : '') + '）';
  };
  if (f.where === 'query') {
    const m = matchQuery(r, f);
    if (m && m.c.kind === 'native') {
      const c = m.c;
      const label = WATCH_TEXT[c.what as CallRecordWatch['what']];
      const hk = m.adder >= 0 ? hookedAs(c, c.frames[m.adder]) : [];
      found = true;
      if (m.adder >= 0) {
        lines.push(provHead('ok', '加上这个参数的位置', hk.length ? '页面换上去的 ' + hk[0] : nativeFrameText(c.frames[m.adder])));
        const caller = c.frames[m.adder + 1];
        lines.push(provLine('ok', (caller ? '调用它的代码（帧 #' + (m.adder + 1) + '，' + nativeFrameText(caller) + '）' : '调用它的代码') + '传的地址里还没有「' + f.field + '」，发出去的请求地址里有'
          + (m.full ? '（帧 #0 调用浏览器自带的 ' + label + ' 时，帧里读到的地址已经带着它）' : '（' + label + ' 的地址在调用时就定了）') + '：'
          + '这个参数是' + (hk.length ? '页面换上去的这个函数' : '帧 #' + m.adder + ' 的函数') + (m.adder > 0 ? '和它调用的函数' : '') + '在调用浏览器自带的 ' + label + ' 之前加的，不是调用它的代码加的'));
        if (hk.length) lines.push(provLine('info', hookedLine(c, c.frames[m.adder])));
      } else {
        lines.push(provHead('ok', '调用浏览器自带的 ' + label + ' 的位置', nativeFrameText(c.frames[0])));
        lines.push(provLine('info', '这一次调用时，帧里读到的地址已经带着「' + f.field + '」'));
      }
      const vm = await vmBelow(c, m.adder > 0 ? m.adder - 1 : 0, alive);
      if (vm === undefined && !alive()) return null;
      if (vm) {
        const t = vmText(c, vm, '把这个参数加进地址、调用 ' + label + ' ');
        why.push(provEvidence(t + '，加密方式核对不了'));
      }
      stack(c, (i) => (i === 0 ? '调用浏览器自带的 ' + label + '（地址里已经有这个参数）' : i === m.adder ? '加上参数' + (hk.length ? '：页面换上去的 ' + hk[0] : '') : i === m.adder + 1 ? '传的地址里还没有这个参数' : i < m.adder ? '加参数的函数里面' : '再往上 #' + i),
        (i) => i === m.adder || (m.adder < 0 && i === 0), m.adder + 1);
    } else if (m) {
      const c = m.c;
      const hk = hookedAs(c, c.frames[0]);
      found = true;
      lines.push(provHead('ok', '加上这个参数的位置', '页面换上去的 ' + (hk[0] ?? 'XMLHttpRequest 方法')));
      lines.push(provLine('ok', '调用它的代码（帧 #1' + (c.frames[1] ? '，' + nativeFrameText(c.frames[1]) : '') + '）传的地址里还没有「' + f.field + '」：这个参数是页面换上去的这个函数（或它调用的函数）加的，不是调用它的代码加的'));
      if (hk.length) lines.push(provLine('info', hookedLine(c, c.frames[0])));
      lines.push(provLine('info', '页面在开始记录之前就换掉了这个方法，浏览器自带的那个这次盯不到：记录着的时候刷新页面，再让页面发一次这个请求，能看到调用浏览器自带的 open 的那一处（在不在 JSVMP 解释器里要看那一处）'));
      stack(c, (i) => (i === 0 ? '页面换上去的函数（刚进入）' : i === 1 ? '传的地址里还没有这个参数' : '再往上 #' + i), (i) => i === 0, 1);
    }
  } else if (f.where === 'header') {
    const m = matchHeader(r, f);
    if (m) {
      const c = m.c;
      const k = m.hookedFrame;
      const at = c.kind === 'hook' ? 1 : 0;
      found = true;
      lines.push(provHead('ok', '设这个请求头的位置', nativeFrameText(c.frames[at] ?? c.frames[0])));
      // 2026-12-06 同花顺：调用处写的实参（this.setRequestHeader(Pn, c) 的 Pn、c，闭包里的也读得到）
      const va = c.args.find((a) => a.arg !== undefined && a.s === f.value);
      const na = c.args.find((a) => a.arg === 0 && a.s !== undefined && a.s.toLowerCase() === f.field.toLowerCase() && !/^["'`]/.test(a.name));
      lines.push(provLine('ok', '帧 #' + at + ' 调用' + (c.kind === 'hook' ? '页面换上去的' : '浏览器自带的') + ' setRequestHeader 设了「' + f.field + '」，'
        + (va ? '调用处写的 ' + (na ? na.name + '（读出来是 "' + na.s + '"）、' : '') + va.name + ' 读出来就是这次请求里的值'
          : m.exact ? '调用栈上读到的值就是这次请求里的值' : '这次请求的 open 之后、发出之前只有这一次设这个请求头（调用栈上没读到值）')));
      // 2026-12-07 用户（gdtv.cn）：「找到后显示“由哪个函数写入、在哪个请求前调用”」
      { const ms = r.time - c.time; lines.push(provLine('info', '在这次请求（' + r.method + ' ' + shortUrl(r.url) + '）发出' + (ms > 0 ? '前 ' + ms + ' 毫秒' : '之前') + '设的')); }
      if (k >= 0) {
        const hk = hookedAs(c, c.frames[k]);
        lines.push(provLine('ok', '这时在页面换上去的 ' + hk.join(' / ') + ' 里（帧 #' + k + '）' + (c.frames[k + 1] ? '：调用它的代码（帧 #' + (k + 1) + '，' + nativeFrameText(c.frames[k + 1]) + '）没有设这个请求头' : '')));
        lines.push(provLine('info', hookedLine(c, c.frames[k])));
      }
      const vm = await vmBelow(c, k > 0 ? k - 1 : at, alive);
      if (vm === undefined && !alive()) return null;
      if (vm) {
        const t = vmText(c, vm, '设这个请求头');
        why.push(provEvidence(t + '，加密方式核对不了'));
      }
      stack(c, (i) => (i === at ? '调用 setRequestHeader 设这个请求头' : i === k ? '页面换上去的 ' + hookedAs(c, c.frames[k]).join(' / ') : i === k + 1 && k >= 0 ? '调用的是换上去的函数' : i < at ? '页面换上去的 setRequestHeader（刚进入）' : '再往上 #' + i),
        (i) => i === at || i === k, Math.max(k + 1, at));
    }
  } else if (f.where === 'cookie') {
    const set = cookieSetBy(f.field);
    const last = set[set.length - 1];
    if (last) {
      found = true;
      lines.push(provHead('ok', 'Cookie 来源', '服务器用 Set-Cookie 发的'));
      lines.push(provEvidence(shortUrl(last.url) + ' 的响应（状态 ' + last.status + '，' + (last.document ? '文档请求' : last.type) + '）用 Set-Cookie 设的' + (set.length > 1 ? '（一共 ' + set.length + ' 个响应设过它）' : '')
        + '，' + cookieLifeText(last) + (last.httpOnly ? '，HttpOnly：页面脚本读不到也改不了' : '，页面脚本也能改写它')));
    }
    const m = matchCookie(r, f);
    if (m) {
      const c = m.c;
      const k = m.hookedFrame;
      found = true;
      lines.push(provHead('ok', '写这个 Cookie 的位置', nativeFrameText(c.frames[0])));
      lines.push(provLine('ok', '页面脚本写了「' + f.field + '」：记录期间停到 ' + m.count + ' 次浏览器自带的 document.cookie 写入（帧 #0 是写它的代码）' + (m.exact ? '，这次请求带的值就是其中一次写的' : '')));
      if (k >= 0) lines.push(provLine('info', '这一次是在页面换上去的 ' + hookedAs(c, c.frames[k]).join(' / ') + ' 里写的（帧 #' + k + '）'));
      const vm = await vmBelow(c, k > 0 ? k - 1 : 0, alive);
      if (vm === undefined && !alive()) return null;
      if (vm) {
        const t = vmText(c, vm, '写这个 Cookie ');
        why.push(provEvidence(t + '，加密方式核对不了'));
      }
      stack(c, (i) => (i === 0 ? '写 document.cookie' : i === k ? '页面换上去的 ' + hookedAs(c, c.frames[k]).join(' / ') : '再往上 #' + i), (i) => i === 0, Math.max(k, 0));
    }
  }
  if (f.where === 'query' || f.where === 'header' || f.where === 'cookie') {
    // 2026-12-06 field-writers-06 复核：412、换掉 XMLHttpRequest 的方法、解释器、成对的 Cookie，自己写的防护也会有；至少要有一个瑞数特有的（页面脚本里的 $_ts.nsd / cd）才写名字
    const mk = riverMarkers(r);
    // 依据和各层（挑战页、成对的 Cookie、每个请求都加的参数）写在请求详情的「瑞数」一节
    const at = riverRound(r)?.page;
    if (mk.all.length >= 2 && mk.specific >= 1 && (!at || hostOf(at.url) === hostOf(r.url))) lines.push(provLine('info', '这些做法与瑞数（River Security）的防护相符：依据和它的各层见这个请求的「瑞数（River Security）」一节'));
  }
  return { lines, why, found };
}
export async function callStackRows(c: CallRecordRow, marks: { what: string; verb: string; value: CallValue }[], alive: () => boolean, produced = false, word: '加密' | '解密' = '加密', owner: LocalOwner = 'field', through = 0, at?: StackMark): Promise<{ rows: HTMLElement[]; place: CallRecordFrame | null } | null> {
  const out: HTMLElement[] = [];
  const first = c.frames[0];
  if (!first) return { rows: out, place: null };
  if (at) {
    out.push(provHead('info', at.title, '', { hint: '点一行在代码里定位' }));
    const mark = at.index > 0 ? frameShown(c.frames, at.index) : at.index;
    for (const { fr, i, no } of stackFrames(c.frames, Math.max(10, at.index + 2), mark)) out.push(callFrameRow(fr, i === mark ? at.name + '：' + at.here : i === 0 ? at.self : i < mark ? at.self.replace(/函数$/, '') + '库里的外层' : '再往上 #' + no, i === mark));
    return { rows: out, place: c.frames[mark] ?? null };
  }
  const made: { what: string; verb: string; frame: number; inside: boolean }[] = [];
  for (const m of marks) {
    // 2026-12-16：返回时才读到的、它自己的变量：就是在这个函数里给出的，标准算法也是在它里面调用的。可能改过的参数定不了是哪里给出的
    if (m.value.local) { if (m.value.local === 'own' && !through) made.push({ what: m.what, verb: m.verb, frame: 0, inside: true }); continue; }
    let h = outermostHolder(c, m.value);
    // 2026-12-18 8e 的反例：读到的下一帧里没有这个值时，那一行交过去的不是现拼的（取属性、闭包、全局的名字、自己的变量、参数）就说不准是那一行拼的：不标，退回按库的边界
    if (h && h.frame + 1 < c.frames.length && h.frame + 1 < (c.read ?? 1)) {
      const aK = frameScriptOffset(c.frames[h.frame]), aN = frameScriptOffset(c.frames[h.frame + 1]);
      const pk = aK && aK.sc.source.length <= ONE_SCRIPT_MAX ? (await localTry<(string[] | null)[]>({ job: 'fn-params', code: aK.sc.source, offsets: [aK.offset] }, owner, word + '位置：看参数出错'))?.[0] ?? null : null;
      if (!alive()) return null;
      const ix = pk ? h.names.map((n) => pk.indexOf(n)).find((i) => i >= 0) : undefined;
      // 参数在这一帧往下调用之前可能改过：不看外面那一行，交给下面按 param-same 认
      let keep = ix !== undefined;
      if (keep && h.frame >= 1 && aK && pk) { keep = await sameParam(aK, pk[ix!], owner, word); if (!alive()) return null; }
      if (keep && ix !== undefined && aN && aN.sc.source.length <= ONE_SCRIPT_MAX) {
        const ps2 = (await localTry<({ kind: string } | null)[]>({ job: 'call-pass', code: aN.sc.source, items: [{ at: aN.offset, index: ix }] }, owner, word + '位置：看调用的实参出错'))?.[0] ?? null;
        if (!alive()) return null;
        // 那一行交过去的是那个函数在调用前写进对象属性的现拼的值（o.d = o.d + '#'; md5(o.d)）：标在那一帧，在那个函数里拼的
        if (ps2?.kind === 'made') h = { frame: h.frame + 1, names: [] };
        else if (ps2 && ps2.kind !== 'expr') continue;
      }
    }
    if (!h) {
      const b = await holderBeyond(c, m.value, owner, word, alive);
      if (b === undefined) return null;
      h = b;
    }
    if (!h) continue;
    let inside = false;
    if (h.frame >= 1) {
      // 这个值在这一帧是参数还是函数里的变量
      const at = frameScriptOffset(c.frames[h.frame]);
      const ps = at && at.sc.source.length <= ONE_SCRIPT_MAX ? await localTry<(string[] | null)[]>({ job: 'fn-params', code: at.sc.source, offsets: [at.offset] }, owner, word + '位置：看 ' + shortUrl(at.sc.url) + ' 里函数的参数出错') : null;
      if (!alive()) return null;
      const names = ps?.[0] ?? null;
      if (!names) continue;
      inside = !h.names.some((n) => names.includes(n));
      // 2026-12-18 8e 的反例（var y = G; return md5(y)）：拿着它的局部变量只是抄了参数、闭包和全局的名字、对象的属性的，不是在这个函数里拼的：不标，退回按库的边界
      const mine = [...new Set(h.names)];
      if (inside && at && mine.length) {
        const made = await localTry<('made' | 'copied' | 'unknown')[]>({ job: 'local-made', code: at.sc.source, items: mine.map((name) => ({ at: at.offset, name })) }, owner, word + '位置：看变量是不是在这里拼的出错');
        if (!alive()) return null;
        if (!made || !made.includes('made') || made.includes('unknown')) continue;
      }
      if (!inside && at) {
        const own = [...new Set(h.names.filter((n) => names.includes(n)))];
        // 2026-12-18 8e 的反例：参数在这次调用之前改过（function L3(x) { x = x + '#'; return md5(x); }）就不是外面那一行拼的：改过的标在这个函数里，看不出的不标
        const same = await localTry<('same' | 'changed' | 'unknown')[]>({ job: 'param-same', code: at.sc.source, items: own.map((name) => ({ at: at.offset, name })) }, owner, word + '位置：看参数改过没有出错');
        if (!alive()) return null;
        if (!same) continue;
        if (!same.includes('same')) { if (same.includes('changed')) inside = true; else continue; }
      }
    }
    const frame = inside ? h.frame : h.frame + 1;
    // 落在库里一层层传值的那几帧上的不标：加密位置在它们外面
    if (frame < c.frames.length && frame > through) made.push({ what: m.what, verb: m.verb, frame, inside });
  }
  // 往里追到的函数：调用它的那一帧就是加密位置；认出的库函数：第一个不在库那个脚本里的帧；库里一层层传出来的：它们外面那一帧
  // 2026-12-14：按写法挑出的函数（shape）可能在库里：和认出的库函数一样按库的边界找
  const libLike = !produced || c.kind === 'shape';
  let biz = through > 0 ? Math.min(through + 1, c.frames.length - 1) : !libLike ? -1 : c.frames.findIndex((fr, i) => i > 0 && (fr.url !== first.url || fr.scriptId !== first.scriptId));
  // 库和业务代码打包在同一个脚本里：第一个不在库那个模块里的帧
  if (biz < 0 && libLike && c.frames.length > 2) {
    const ats = c.frames.slice(0, 10).map((fr) => frameScriptOffset(fr));
    const sc0 = ats[0]?.sc;
    if (sc0 && sc0.source.length <= ONE_SCRIPT_MAX && ats.every((a) => !a || a.sc === sc0)) {
      const mods = await localTry<({ start: number; end: number } | null)[]>({ job: 'module-at', code: sc0.source, offsets: ats.map((a) => (a ? a.offset : -1)) }, owner, word + '位置：看 ' + shortUrl(sc0.url) + ' 里的模块出错');
      if (!alive()) return null;
      const m0 = mods?.[0];
      if (m0) biz = ats.findIndex((a, i) => i > 0 && !!a && (a.offset < m0.start || a.offset >= m0.end));
    }
  }
  if (biz < 0) biz = c.frames.length > 1 ? 1 : 0;
  // 落在代理函数上的：那一句在右栏写在调用它的那一行（2026-12-25）
  if (biz > 0) biz = frameShown(c.frames, biz);
  for (const x of made) if (x.frame > 0) { const k = frameShown(c.frames, x.frame); if (k !== x.frame) { x.frame = k; x.inside = false; } }
  const top = made.length ? Math.max(...made.map((x) => x.frame)) : biz;
  out.push(provHead('info', '这次' + word + '调用的调用栈', '', { hint: '点一行在代码里定位；' + word + '位置标在行上' }));
  for (const { fr, i, no } of stackFrames(c.frames, Math.max(10, top + 2), top)) {
    const here = made.filter((x) => x.frame === i);
    const tag = here.length ? word + '位置：' + here.map((x) => x.what + (x.inside ? '在这个函数里' : '在这一行') + x.verb).join('，')
      : !made.length && i === biz ? (produced ? word + '位置：这里调用了它' : word + '位置：这里调用了' + word) : i === 0 ? (produced ? '算出这个值的函数' : word + '函数') : i < top ? (i < biz ? word + '库里的外层' : '原样传下去') : '再往上 #' + no;
    out.push(callFrameRow(fr, tag, here.length > 0 || (!made.length && i === biz)));
  }
  return { rows: out, place: c.frames[made.length ? made[0].frame : biz] ?? null };
}
/**
 * 2026-12-05 用户（ccprec）：「就是那种不确定的加密方式能不能像这样写一下」「我要的是所有网站」。
 * 算法认不出来时，把这次调用里记录到的过程写出来：它先后调用了哪些函数、各自拿到什么、算出什么、最后的输出由哪几段组成。
 * 全是按这次调用里实际出现的值对出来的（core/call-process.ts），不读代码、不猜
 */
export async function processLines(c: CallRecordRow, alive: () => boolean): Promise<HTMLElement[]> {
  // 各步的函数里有、或引用了哪些认得出的算法常量（AES 的 S 盒、MD5 的轮常量……）：按代码里变量的引用定的
  const constBy = new Map<Script, Map<number, string[]>>();
  const constsOf = async (sc: Script): Promise<Map<number, string[]>> => {
    let m = constBy.get(sc);
    if (m) return m;
    m = new Map();
    constBy.set(sc, m);
    if (sc.source.length > 3_000_000) return m;
    const cr = await cryptoOf(sc, false, sc.source);
    for (const f of cr?.findings ?? []) {
      // 只写定得下来的：整组常量都在（与标准相同，或认得出改了哪几个）；只找到一部分的（「像」）不写
      if (f.status === 'partial' || f.note) continue;
      const note = findingNote(f).replace(/^识别：/, '');
      for (const b of new Set([...(f.usedIn ?? []), ...(f.fn?.body !== undefined ? [f.fn.body] : [])])) { const a = m.get(b) ?? []; if (!a.includes(note) && a.length < 3) a.push(note); m.set(b, a); }
    }
    return m;
  };
  const usesBy = new Map<number, string>();
  const usesOf = async (row: CallRecordRow): Promise<void> => {
    const at = /#(\d+)$/.exec(recPoints[row.point]?.key ?? '');
    const sc = row.frames[0] ? frameScriptOffset(row.frames[0])?.sc : null;
    if (!at || !sc) return;
    const m = await constsOf(sc);
    const notes = m.get(Number(at[1])) ?? m.get(Number(at[1]) - 1) ?? [];
    if (notes.length) usesBy.set(row.point, '函数里用到 ' + notes.join('、'));
  };
  const seenPoints = new Set<number>();
  for (const x of [c, ...cryptoCalls.filter((y) => y.out !== undefined && nestedIn(y, c))]) {
    if (seenPoints.has(x.point) || seenPoints.size >= 40) continue;
    seenPoints.add(x.point);
    await usesOf(x);
    if (!alive()) return [];
  }
  const nameOf = (label: string): string => label.replace(/（[^（）]*）$/, '').replace(/（对外叫 [^（）]*）$/, '').replace(/^函数 /, '');
  const byId = new Map<number, CallRecordRow>();
  const tree = (top: CallRecordRow, depth: number): ProcCall => {
    byId.set(top.seq, top);
    const inside = depth < 3 ? cryptoCalls.filter((x) => x.out !== undefined && nestedIn(x, top)) : [];
    const direct = inside.filter((x) => !inside.some((o) => o !== x && nestedIn(x, o))).sort((a, b) => (a.in ?? 0) - (b.in ?? 0));
    const m = recPoints[top.point];
    const kidsMeta = (m?.kids ?? []).map((i) => recPoints[i]).filter((k): k is RecPoint => !!k);
    const hot = kidsMeta.filter((k) => k.muted === 'hot');
    // 2026-12-15（6d 的记录器：调用栈很深、页面内存涨多了也会撤掉猜的函数）：原因照实写，不说成调用太频繁
    const deepKids = kidsMeta.filter((k) => k.muted === 'deep');
    const heapKids = kidsMeta.filter((k) => k.muted === 'heap');
    const kidNames = (l: RecPoint[]): string => l.slice(0, 3).map((k) => nameOf(k.label)).join('、');
    const mutedText = [hot.length ? kidNames(hot) + ' 调用太频繁（在循环里），没有逐次记录' : '', deepKids.length ? kidNames(deepKids) + ' 停在很深的调用里，记过一次就不再记录' : '', heapKids.length ? kidNames(heapKids) + ' 因为页面内存涨多了，不再记录' : ''].filter(Boolean);
    // 它里面的情况：没有再调用页面函数（算法就写在它里面）、里面的函数调用太频繁没逐次记、里面的还没开始记录
    const state = depth === 0 ? '' : m?.standard && m.inside ? '里面用的是' + (/^[A-Za-z]/.test(m.standard) ? ' ' : '') + m.standard + '（标准的：拿它返回时的变量在本地重算过）' : m?.standard ? '是' + (/^[A-Za-z]/.test(m.standard) ? ' ' : '') + m.standard + '（标准的：拿它的参数在本地重算过）'
      : m?.resolved && m.resolved.found === 0 ? '它里面没有再调用页面自己的函数：怎么算的就写在这个函数里'
      : mutedText.length ? '它里面的 ' + mutedText.join('；')
      : kidsMeta.length && !direct.length && kidsMeta.some((k) => k.ok && k.armedAt > top.time) ? '它里面调用的函数是这次调用之后才开始记录的，页面再发一次请求后这里会接着往里写'
      // 只往结果用到了后面的函数里追（返回值进了请求，或传给了后面的步骤）：这个函数的结果没有原样用到，里面没有记录
      : m?.pending?.length ? '它里面还调用了 ' + m.pending.length + ' 个页面函数，没有往里记录（它的结果没有原样传给后面的步骤）' : '';
    const inner = [usesBy.get(top.point) ?? '', state].filter(Boolean).join('；');
    return {
      id: top.seq, name: nameOf(top.label),
      args: [...top.args.filter((a) => a.frame === 0 && !a.big && !a.local).map((a) => ({ name: a.name, ...(a.s !== undefined ? { s: a.s } : { h: a.h ?? '' }), ...(a.at !== undefined ? { at: a.at } : {}), ...(a.held ? { held: true } : {}) })), ...(top.lits ?? []).map((l) => ({ name: l.name, lit: l.text, at: l.at }))],
      ...(top.ret && !top.ret.big ? { ret: top.ret.s !== undefined ? { s: top.ret.s } : { h: top.ret.h ?? '' } } : {}), ...(top.note ? { note: top.note } : {}), ...(top.partial ? { partial: top.partial } : {}),
      ...(direct.length ? { kids: direct.slice(0, 60).map((x) => tree(x, depth + 1)) } : {}), ...(inner ? { inner } : {}),
    };
  };
  const top = tree(c, 0);
  if (!top.kids?.length) return [];
  const others = cryptoCalls.filter((x) => x.point === c.point && x !== c && x.out !== undefined).slice(-3).map((x) => tree(x, 0)).filter((x) => x.kids?.length);
  const src = frameScriptOffset(c.frames[0])?.sc.source ?? '';
  const proc = describeCall(top, others, (text) => text.length >= 2 && text.length <= 200 && (src.includes(JSON.stringify(text)) || src.includes("'" + text + "'")));
  if (!proc) return [];
  const out: HTMLElement[] = [provHead('info', '加密过程', nameOf(c.label), { hint: '这次调用里实际发生的，按先后；点一步在代码里定位' })];
  for (const x of proc.inputs) out.push(provLine('info', '输入：' + x));
  if (usesBy.has(c.point)) out.push(provLine('info', nameOf(c.label) + ' 自己的' + usesBy.get(c.point)));
  for (const st of proc.steps) {
    const row = byId.get(st.id);
    const fr = row?.frames[0];
    const line = provLink('info', st.n + '. ' + st.text, '在代码里定位这个函数', () => { if (fr) void jumpToFunction({ scriptId: fr.scriptId, lineNumber: fr.lineNumber, columnNumber: fr.columnNumber }, true).then((why) => { if (why) setStatus('定位：' + why); }); });
    line.dataset.role = 'step';
    if (st.depth > 0) line.style.paddingLeft = st.depth * 18 + 'px';
    out.push(line);
  }
  const mixed = mixedUp(c).length;
  if (mixed) out.push(provLine('info', '另有 ' + mixed + ' 次调用分不清是不是在这一次里面（它会停在半路，停着的时候也可能是它的另一次调用在执行），没有写进来'));
  if (proc.output) out.push(provLine(proc.outputComplete ? 'ok' : 'info', '输出：' + proc.output));
  else out.push(provLine('info', '输出：对不上上面任何一步的结果（最后一段是在这个函数自己里面算的，或者算它的函数没有记录到）'));
  const tail: string[] = [];
  if (proc.folded) tail.push('另有 ' + proc.folded + ' 次调用只是换写法（文字 ↔ 字节、十六进制、Base64、把几段接起来），已经并进上面各步');
  if (others.length) tail.push('「每次相同 / 每次不同」是和同一个函数的另外 ' + others.length + ' 次调用比出来的');
  tail.push('每一步写的都是这次调用里记录到的值，按值对出来的；函数里面具体怎么算，点那一步看代码');
  // 2026-12-07 用户圈出这一行：「这些不需要显示」
  groupAlgorithmDetails(out, 1, '加密过程');
  out.push(provEvidence(tail.join('；'), { hide: true }));
  return out;
}
