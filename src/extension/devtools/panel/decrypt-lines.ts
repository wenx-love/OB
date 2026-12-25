/**
 * 返回内容的解密位置、密钥位置
 */
import { mapRange } from '../../../core/pos-map.js';
import type { ViewGain } from '../../../core/view-gain.js';
import { readablePlain, type DecryptCandidate } from '../../../core/response-decode.js';
import { cipherName } from '../../../core/cipher-search.js';
import type { CallValue } from '../../../core/crypto-calls.js';
import { sameLong } from '../../../core/long-text.js';
import type { KeyUses } from '../../../core/key-uses.js';
import type { NetworkRequestInfo, CallRecordRow } from '../../debugger/types.js';
import type { Script } from './types.js';
import { fmtAgo, hexText, shortUrl } from './text.js';
import { rtLog } from './log.js';
import { session } from './session.js';
import { scripts } from './script-store.js';
import { allCaptures } from './decoder-list.js';
import { pauseSnaps } from './semantic-store.js';
import { hitDetails, provClick, provEvidence, provHead, provLink } from './detail-lines.js';
import { LOCAL_CANCELLED, type LocalOwner, localJob, localTry } from './local-worker.js';
import { restoredPosOf } from './selection.js';
import { type CandAt, type CodeSrc, type LocalDecrypt, candsBy, codeKey } from './decrypt-sites.js';
import { VIEW_GAIN_TEXT, viewEvidenceCheck, viewGainBy } from './view-workers.js';
import { ensureRestoredView, ensureRestoredViews } from './restored-view.js';
import { ONE_SCRIPT_MAX, callRec, cryptoCalls, nativeCalls, nestedIn } from './recording-store.js';
import { CRYPTO_FILE, CRYPTO_LIB_CODE, type DecryptCall, type DecryptClues, type RecordedKeyHit, cipherLook, heldIn, looksSame, openCallsWith, subtleHeld } from './decrypt-local.js';
import { frameScriptOffset } from './field-origin.js';
import { LIB_URL } from './requests.js';
import { libraryLayers, scriptLabel } from './native-calls.js';
import { codeRow, codeSpot } from './code-links.js';
import { callStackRows } from './native-lines.js';

/** 本地解出来之后：结论、密钥和 IV、它们写在哪、页面里解它的地方、依据。path：返回内容里解开的是哪一部分（加密字段里不写） */
export function localHitLines(local: LocalDecrypt, path: string, withSite = true): HTMLElement[] {
  const h = local.hit!;
  const out: HTMLElement[] = [];
  out.push(provHead('ok', '加密方式' + (path && path !== '(正文)' ? '（' + path + '）' : ''), cipherName(h) + (h.padding && h.padding !== 'None' ? '，填充 ' + (h.padding === 'Zero' ? '补 0' : h.padding) : '')
    + (h.ivUnknown ? '（IV 没找到，明文少开头的一个分组）' : '')));
  const det = hitDetails(h);
  const ev = det.filter((x) => x.dataset.role === 'ev');
  out.push(...det.filter((x) => x.dataset.role !== 'ev'));
  // 密钥、IV 是字面量时：写在哪一行，点了定位
  for (const [what, m] of [['密钥', h.key], ['IV', h.iv]] as const) {
    const s = m?.source;
    const [ui, si] = String(s?.script ?? '').split('#');
    const u = local.used[Number(ui)];
    if (!s || !u || si !== undefined || s.at === undefined) continue;
    const spot = codeSpot(u.sc, u.code, s.at, u.restored);
    const line = out.flatMap((x) => (x.dataset.role === 'params' ? Array.from(x.children) as HTMLElement[] : [x])).find((x) => x.dataset.role !== 'head' && x.textContent?.startsWith(what + '：'));
    if (line) {
      const more = document.createElement('span');
      more.className = 'pm';
      more.textContent = '写在 ' + spot.text + '（点这里定位）';
      const comma = document.createElement('span');
      comma.className = 'px';
      comma.textContent = '，';
      (line.querySelector('.pv') ?? line).append(comma, more);
      spot.follow(provClick(line, '在代码里定位这个字面量', spot.jump));
    }
    else out.push(spot.follow(provLink('info', what + ' 写在 ' + spot.text + '（点这里定位）', '在代码里定位这个字面量', spot.jump)));
  }
  if (local.site && withSite) {
    const { u, site } = local.site;
    const spot = codeSpot(u.sc, u.code, site.start, u.restored);
    out.push(spot.follow(provLink('info', '页面里的' + (local.kind === 'encrypt' ? '加密' : '解密') + '调用：' + spot.text + (site.fn ? ' · ' + site.fn.label : ' · 顶层') + '：' + site.callee + '(' + site.args.map((a) => (a.text.length > 40 ? a.text.slice(0, 40) + '…' : a.text)).join(', ') + ')（点这里定位）',
      '在代码里定位这一处调用', spot.jump)));
  }
  out.push(...ev);
  return out;
}
/**
 * 记录到的调用里，解这段密文的那一次（记录加密调用时，解密函数的调用也记了）：它的调用栈就是这次返回内容的解密位置。
 * 发这次请求之后最早的那一次；它里面还有拿着这段密文的解密函数的，取最里面的一层（调用栈最全）。
 * 2026-12-16：解密入口那一次的参数没有记全（partial，密文那个没记下）时，拿着密文的只剩它里面做 Base64 解码的函数：取外面的解密入口，via 是里面拿着密文的那一次。
 * 2026-12-17 用户（剑鱼标讯 searchList：t = J.rsaDecrypt(o, q.privateKey) 先解出密钥，再 await J.AESDecrypt(c, t)，两处写在同一个函数里）：
 * 「解密位置标成了 RSA 解密钥的调用处」。解密钥的那次，调用它的那一层里也有变量 c，原来只要哪一层有就算。现在密文是它自己参数的优先；只在外面几层看到的，
 * 它解的是别的部分、返回的就是密钥的不算。
 * 页面把密文转交给隐藏的 iframe 去解的（剑鱼）：转交的那个函数（decryptInFrame(secretKey, data)）和 iframe 里真正解的那个，密文都是自己的参数。取看得出真的在解的：
 * 返回了明文的、拿着那把密钥的、密钥就是在它里面算出来的、浏览器自带的 decrypt 是在它里面收到密文的；都看不出来才取最早的
 */
export function recordedDecryptCall(value: string, r: NetworkRequestInfo, o: DecryptClues = {}): DecryptCall | null {
  if (value.length < 16) return null;
  const k = cipherLook(value), others = (o.others ?? []).map(cipherLook), rows = o.open?.length ? [...cryptoCalls, ...o.open] : cryptoCalls;
  const isKey = (v: CallRecordRow['ret']): boolean => !!v && !v.big && !!o.isKey?.(v);
  const plainHex = typeof o.plain === 'string' ? hexText(new TextEncoder().encode(o.plain)) : null;
  const gave = (c: CallRecordRow): boolean => !!c.ret && !isKey(c.ret) && (typeof o.plain === 'string' ? c.ret.s === o.plain || (c.ret.h !== undefined && c.ret.h === plainHex) : c.ret.s !== undefined && readablePlain(c.ret.s, value).readable);
  /** 第 0 帧到第 frame 帧里有返回内容里别的加密的部分 */
  const other = (c: CallRecordRow, frame: number): boolean => others.some((x) => { const a = heldIn(c, x); return !!a && a.frame <= frame; });
  const soon = (c: CallRecordRow): boolean => c.time >= r.time - 50 && c.time <= r.time + 120_000;
  type Hit = { c: CallRecordRow; arg: CallValue };
  const subtle = nativeCalls.flatMap((c): Hit[] => { const arg = c.what === 'subtle-decrypt' ? subtleHeld(c, k) : null; return arg ? [{ c, arg }] : []; });
  const keyMade = o.isKey ? rows.filter((c) => soon(c) && isKey(c.ret)) : [];
  const inScript = (c: CallRecordRow, of: CallRecordRow): boolean => c.frames.some((fr) => fr.scriptId === of.frames[0]?.scriptId);
  const weight = (c: CallRecordRow): number => (gave(c) ? 4 : 0) + (c.args.some((a) => a.frame === 0 && isKey(a)) || keyMade.some((x) => nestedIn(x, c)) ? 2 : 0)
    + (subtle.some((x) => nestedIn(x.c, c)) ? 2 : subtle.some((x) => inScript(x.c, c)) ? 1 : 0);
  /** 它和里外几层一起看 */
  const weightOf = (x: Hit, list: Hit[]): number => Math.max(...list.filter((y) => y.c === x.c || nestedIn(y.c, x.c) || nestedIn(x.c, y.c)).map((y) => weight(y.c)));
  const pick = (list: Hit[], how: DecryptCall['how']): DecryptCall | null => {
    const at = new Map(how === 'own' ? list.map((x) => [x, weightOf(x, list)] as const) : []);
    const later = list.filter((x) => x.c.time >= r.time - 50).sort((a, b) => (at.get(b) ?? 0) - (at.get(a) ?? 0) || a.c.time - b.c.time || (a.c.in ?? 0) - (b.c.in ?? 0));
    const first = later[0] ?? list.slice().sort((a, b) => b.c.time - a.c.time)[0];
    if (!first) return null;
    const deep = (a: Hit, b: Hit): number => Number(b.c.what === 'decipher') - Number(a.c.what === 'decipher') || (b.c.in ?? 0) - (a.c.in ?? 0);
    const best = list.filter((x) => x === first || nestedIn(x.c, first.c)).sort(deep)[0];
    return { ...best, how, layers: list.map((x) => x.c).filter((c) => c !== best.c && nestedIn(best.c, c)).sort((a, b) => (b.in ?? 0) - (a.in ?? 0)) };
  };
  const held = rows.flatMap((c): Hit[] => { const arg = heldIn(c, k); return arg ? [{ c, arg }] : []; });
  // 摘要、签名函数收到密文是拿它验签，不是解密
  const own = held.filter((x) => x.arg.frame === 0 && !/^(?:digest|hmac|sign)$/.test(x.c.what ?? '') && !isKey(x.c.ret));
  const sure = own.filter((x) => x.c.what === 'decipher' || gave(x.c)), mine = pick(sure, 'own'), native = pick(subtle, 'subtle');
  // 密文是在别处交给浏览器自带的 decrypt 的，这个函数又看不出在解：它只是转交
  if (mine && (!native || native.c.time < r.time - 50 || weightOf(mine, sure) > 0)) return mine;
  if (native ?? mine) return native ?? mine;
  const deciphers = rows.filter((c) => c.what === 'decipher' && soon(c) && !isKey(c.ret) && !other(c, 0));
  if (typeof o.plain === 'string') {
    const gives = pick(deciphers.filter(gave).map((c) => ({ c, arg: { name: '返回值', frame: 0, ...c.ret } })), 'plain');
    if (gives) return gives;
  }
  const keyed = o.isKey ? pick(deciphers.flatMap((c): Hit[] => { const arg = c.args.find((a) => a.frame === 0 && o.isKey!(a)); return arg ? [{ c, arg }] : []; }), 'key') : null;
  if (keyed) return keyed;
  const part = pick(own, 'part');
  if (part) {
    const entry = cryptoCalls.filter((x) => x.partial && x.what === 'decipher' && nestedIn(part.c, x)).sort((a, b) => (b.in ?? 0) - (a.in ?? 0))[0];
    return entry ? { c: entry, arg: part.arg, via: part.c, layers: [], how: 'part' } : part;
  }
  return pick(held.filter((x) => x.arg.frame > 0 && x.c.what === 'decipher' && !isKey(x.c.ret) && !other(x.c, x.arg.frame)), 'outer');
}
/** 已经返回的里面没有密文是它自己参数的，再问还没返回的。null：没有，或者用户已经点了别的 */
export async function findDecryptCall(value: string, r: NetworkRequestInfo, o: DecryptClues, alive: () => boolean): Promise<DecryptCall | null> {
  const d = recordedDecryptCall(value, r, o);
  if (d?.how === 'own' || value.length < 16 || !callRec.active) return d;
  const open = await openCallsWith(value);
  if (!alive()) return null;
  // 等的时候可能又记到了几条：重新找
  return recordedDecryptCall(value, r, { ...o, open });
}
/**
 * 这次解密（由里到外是 layers 那几层），业务代码在调用栈的第几帧。解密函数在库自己的文件里的：第一个不在库里的帧；和业务代码在同一个脚本里的：库的模块外面的第一帧，
 * 没有模块、就是页面自己写的解密函数的：调用它的那一帧——再往外第一个别的脚本常常是框架（axios、jQuery 的回调），不是解密位置。
 * outer：取外面几层之外的（密钥：rsaDecrypt 里面调用 JSEncrypt 的 decrypt，取调用 rsaDecrypt 的那一处）。null：用户已经点了别的
 */
async function decryptCallerAt(c: CallRecordRow, layers: CallRecordRow[], alive: () => boolean, outer = false): Promise<number | null> {
  const f0 = c.frames[0], last = c.frames.length - 1;
  if (last < 1) return 0;
  const through = libraryLayers(c, layers), next = Math.min(through + 1, last);
  if (outer && through > 0) return next;
  const file = c.frames.findIndex((fr, i) => i > 0 && (fr.url !== f0.url || fr.scriptId !== f0.scriptId));
  if (file > 0 && file <= next) return file;
  if (file > 0 && !LIB_URL.test(c.frames[file].url) && (LIB_URL.test(f0.url) || CRYPTO_FILE.test(f0.url.split(/[?#]/)[0].split('/').pop() ?? ''))) return file;
  const ats = c.frames.slice(0, file > 0 ? file : 10).map((fr) => frameScriptOffset(fr)), sc = ats[0]?.sc;
  if (ats.length > 2 && sc && sc.source.length <= ONE_SCRIPT_MAX && CRYPTO_LIB_CODE.test(sc.source)) {
    const mods = await localTry<({ start: number; end: number } | null)[]>({ job: 'module-at', code: sc.source, offsets: ats.map((a) => (a ? a.offset : -1)) }, 'resp', '解密位置：看 ' + shortUrl(sc.url) + ' 里的模块出错');
    if (!alive()) return null;
    const m = mods?.[0], out = m && CRYPTO_LIB_CODE.test(sc.source.slice(m.start, m.end)) ? ats.findIndex((a, i) => i > 0 && !!a && (a.offset < m.start || a.offset >= m.end)) : -1;
    if (out > 0) return out;
  }
  return next;
}
/**
 * 解密位置的几行：依据、调用栈。name：「解密位置」「data 解密位置」；title：调用栈那一行叫什么。null：用户已经点了别的。
 * 2026-12-17 用户（截图圈出「data 解密位置：…」「密钥解密位置：…」两行）：「不需要写，我自己会点击绿色的栈」。调用栈里标绿的那一行就是位置，上面不再写一遍；
 * 没有调用栈可标的才写
 */
export async function decryptPlaceLines(d: DecryptCall, r: NetworkRequestInfo, name: string, title: string, alive: () => boolean): Promise<HTMLElement[] | null> {
  const { c, arg, via, how } = d, native = how === 'subtle';
  const index = native ? 0 : await decryptCallerAt(c, d.layers, alive);
  if (index === null) return null;
  const st = await callStackRows(c, [], alive, false, '解密', 'resp', 0, { index, name, title, self: '解密函数', here: native ? '这里调用了 crypto.subtle.decrypt' : index ? '这里调用了解密' : '解密函数' });
  if (!st) return null;
  const from = !!st.place && (native || index > 0);
  const held = how === 'plain' ? '它返回的就是这段明文' : (via ? '它里面的 ' + via.label + ' 收到的' : arg.local ? '它里面的' : arg.frame === 0 ? '传给它的' : '调用它的那几层里的') + '变量 ' + arg.name + (how === 'key' ? ' 就是解这段密文的密钥' : ' 就是这段密文' + (arg.s === undefined ? '（解码后的字节）' : ''));
  return [...(st.place ? [] : [provHead('ok', name, c.label)]),
    provEvidence('依据：' + (c.time >= r.time - 50 ? '发这次请求之后 ' + fmtAgo(Math.max(0, c.time - r.time)) : '更早的一次请求返回过同样的密文，那时') + (from ? '页面从这一处调用了 ' : '页面调用了 ') + c.label + '，' + held), ...st.rows];
}
/**
 * 2026-12-17 用户（剑鱼标讯）：「请拆成两层分别显示：密钥解密位置、data 解密位置」。解出来用的密钥出自哪次调用：解密函数算出来的是「密钥解密位置」；
 * 摘要之类算出来的是「密钥生成位置」；只看到它被当参数传的是「密钥使用位置」。index：标在调用栈的哪一帧，没有记录到 data 的解密调用时从那里按代码往后找
 */
export async function keyPlaceLines(key: RecordedKeyHit, r: NetworkRequestInfo, isKey: NonNullable<DecryptClues['isKey']>, unlocked: boolean, alive: () => boolean): Promise<{ lines: HTMLElement[]; index: number } | null> {
  const c = key.row, made = key.role === 'ret';
  const outer = made ? cryptoCalls.filter((x) => x !== c && !!x.ret && !x.ret.big && isKey(x.ret) && nestedIn(c, x)).sort((a, b) => (b.in ?? 0) - (a.in ?? 0)) : [];
  const index = await decryptCallerAt(c, outer, alive, true);
  if (index === null) return null;
  const word = unlocked ? ['密钥解密位置', '解密密钥的调用栈', '解密函数', '这里调用了解密'] : made ? ['密钥生成位置', '算出密钥的调用栈', '算出密钥的函数', '这里调用了它'] : ['密钥使用位置', '用到密钥的调用栈', '收到密钥的函数', '这里调用了它'];
  const st = await callStackRows(c, [], alive, false, '解密', 'resp', 0, { index, name: word[0], title: word[1], self: word[2], here: index ? word[3] : word[2] });
  if (!st) return null;
  const from = !!st.place && index > 0;
  return { index, lines: [...(st.place ? [] : [provHead('ok', word[0], c.label)]),
    provEvidence('依据：发这次请求之后 ' + fmtAgo(Math.max(0, c.time - r.time)) + (from ? '页面从这一处调用了 ' : '页面调用了 ') + c.label + '，' + (made ? '它的返回值' : '传给它的值') + '就是解这段密文的密钥'), ...st.rows] };
}
/**
 * 没有记录到拿着密文的那次调用：从算出密钥的那一处（调用栈的第 from 帧）往后看代码，密钥交给了谁（core/key-uses.ts）；这个函数把密钥返回出去了的，到调用它的那一层接着看。
 * 没找到：空数组；用户已经点了别的：null
 */
export async function staticDecryptPlace(c: CallRecordRow, from: number, value: string, name: string, alive: () => boolean): Promise<HTMLElement[] | null> {
  const k = cipherLook(value);
  for (let i = from; i > 0 && i < c.frames.length && i < from + 3; i++) {
    const at = frameScriptOffset(c.frames[i]);
    if (!at || at.sc.source.length > ONE_SCRIPT_MAX) break;
    const holds = [...c.args.filter((a) => a.frame === i && looksSame(a, k)), ...(c.longs ?? []).filter((a) => a.frame === i && sameLong(a, k.long))].map((a) => a.name.split('.')[0]);
    const u = await localTry<KeyUses>({ job: 'key-uses', code: at.sc.source, at: at.offset, holds: [...new Set(holds)] }, 'resp', '解密位置：分析 ' + shortUrl(at.sc.url) + ' 出错');
    if (!alive()) return null;
    if (!u) break;
    if (u.uses.length) return keyUseRows({ sc: at.sc, code: at.sc.source, restored: false }, u.uses, name);
    if (!u.returned) break;
  }
  return [];
}
/** 按代码找到的、拿着密钥的几处调用（data：看得出是拿它解密文的） */
export function keyUseRows(src: CodeSrc, uses: KeyUses['uses'], name: string): HTMLElement[] {
  return [provHead('info', name, '', { hint: '没有记录到这次调用，按代码找到的；点一行定位', tip: '从算出密钥的那一处往后看：代码里把密钥交给了哪几处调用' }),
    ...uses.map((x) => codeRow(src, x.start, x.end, x.data ? name + '：这里调用了解密' : '拿着密钥的调用', x.fn ?? '不在函数里（加载时执行）', x.data))];
}
export function respWorld(r: NetworkRequestInfo): string {
  // 这次请求之后又记到了调用：可能就是解密的那一次
  const seen = [cryptoCalls, nativeCalls].reduce((n, l) => n + l.reduce((m, c) => m + Number(c.time >= r.time - 50 && c.time <= r.time + 120_000), 0), 0);
  return seen + ':' + scripts.length + ':' + scripts.reduce((n, sc) => n + (typeof sc.recovered === 'string' ? 1 : 0), 0) + ':' + pauseSnaps.length + ':' + (session.activeScript ? session.activeScript.url : '');
}
/**
 * 调用栈上的脚本（先生成还原视图：混淆的名字、字符串已经解码）和别的脚本里，解密函数的候选。
 * 2026-12-05 ccprec：调用栈上最先的是库（axios、CryptoJS 所在的 chunk-vendors），它里面名字像 decrypt 的函数多，原来按脚本先后取满 16 个就停，
 * 页面自己的解密函数排不进来。现在各脚本的候选放在一起排：名字像解密的在前，只收一个参数的在前（解返回内容的函数只收这一段；库里的 decrypt 收好几个），再按脚本先后。
 * null：用户已经点了别的
 */
export async function decryptCandsIn(near: Script[], others: Script[], owner: LocalOwner, alive: () => boolean, progress: (text: string) => void): Promise<CandAt[] | null> {
  const cands: (CandAt & { order: number })[] = [];
  const nearN = Math.min(near.length, 6);
  const list = [...near.slice(0, nearN), ...others];
  // 2026-12-06 nhsa（返回内容加密，记录之前）：原来调用栈上的脚本一律先等还原视图，一个等完再开始下一个（app.js 32 秒，再等另一个 17 秒）；
  // 普通的打包文件（chng 的 2.4 MB chunk-vendors）也等，而名字在原文里本来就看得到。与点字段时一样：有运行时证据（解码值、断点读到的值）的等；
  // 没有的在原文上看一遍（Worker 里，core/view-gain.ts）：还原视图能让 decrypt、decode 这类名字多出来（字符串表里的名字、拼出来的键、
  // 控制流平坦化……）才等。要等的先一起开始生成（大的先开始），再按顺序等
  const evidence = viewEvidenceCheck();
  const needView = new Map<Script, string>();
  for (const sc of near.slice(0, nearN)) {
    if (typeof sc.recovered === 'string') continue;
    let why = evidence(sc);
    if (!why) {
      const gk = codeKey(sc, false, sc.source) + ':decrypt-names';
      let gain = viewGainBy.get(gk);
      if (gain === undefined) {
        progress('正在看 ' + scriptLabel(sc) + ' 要不要先生成还原视图…');
        // 在原文上没看成（解析不了、超时）：照旧等还原视图
        try { gain = await localJob<ViewGain>({ job: 'view-gain', code: sc.source, names: ['decrypt', 'decipher', 'decode'] }, owner); } catch (err: any) {
          if (String(err?.message ?? err) === LOCAL_CANCELLED) return null;
          rtLog('warn', '找解密函数：分析 ' + scriptLabel(sc) + ' 出错：' + String(err?.message ?? err));
          gain = 'many';
        }
        if (!alive()) return null;
        if (viewGainBy.size >= 256) viewGainBy.delete(viewGainBy.keys().next().value as string);
        viewGainBy.set(gk, gain);
      }
      why = gain ? VIEW_GAIN_TEXT[gain] : '';
    }
    if (why) { needView.set(sc, why); ensureRestoredViews([sc]); }
  }
  for (let i = 0; i < list.length && cands.length < 48; i++) {
    const sc = list[i];
    const why = needView.get(sc);
    if (why && typeof sc.recovered !== 'string') {
      progress('正在生成 ' + scriptLabel(sc) + ' 的还原视图（' + why + '）…');
      try { await ensureRestoredView(sc); } catch (err: any) { rtLog('warn', '找解密函数：生成还原视图失败：' + String(err?.message ?? err)); }
      if (!alive()) return null;
    }
    const pm = restoredPosOf.get(sc);
    const restored = typeof sc.recovered === 'string' && !!pm;
    const code = restored ? (sc.recovered as string) : sc.source;
    // 候选是名字像解密的函数、里面调用了 .decrypt 的函数：代码里连这些字样都没有的不用看
    if (!/de(crypt|cipher|code)|unseal|unpack|解密/i.test(code)) continue;
    const ck = codeKey(sc, restored, code);
    let found = candsBy.get(ck) ?? null;
    if (!found) {
      progress('正在 ' + scriptLabel(sc) + ' 里找解密函数…');
      found = await localTry<DecryptCandidate[]>({ job: 'decrypt-cands', code }, owner, '找解密函数：分析 ' + scriptLabel(sc) + ' 出错');
      if (!alive()) return null;
      if (!found) continue;
      if (candsBy.size >= 48) candsBy.delete(candsBy.keys().next().value as string);
      candsBy.set(ck, found);
    }
    for (const c of found) {
      const o = restored ? mapRange(pm!, 'gen-to-input', c.start, c.end, sc.source) : { start: c.start, end: c.end };
      if (o) cands.push({ sc, c, o, ...(restored ? { view: { code, start: c.start } } : {}), near: i < nearN, order: i });
    }
  }
  // 调用栈上的脚本里的在前（nhsa：不在调用栈上的地图 SDK 里名字像 decode 的函数排在前面，试它们花了 20 秒）；同一组里名字像解密的、只收一个参数的在前
  cands.sort((a, b) => Number(a.order >= nearN) - Number(b.order >= nearN) || a.c.rank - b.c.rank || Number(a.c.params !== 1) - Number(b.c.params !== 1) || a.order - b.order || a.c.start - b.c.start);
  return cands.slice(0, 16).map(({ order: _, ...x }) => x);
}
/**
 * 不下断点解码一个脚本（与选中它时同一条路：页面里只读核对、沙箱补出全部调用、应用到右栏），等它做完；返回解出的值的个数。
 * 解码函数不在脚本顶层（读不到）、页面正暂停、自动解码关着时什么也不做，和原来一样
 */
export async function decodeForField(sc: Script, runtimeId: string): Promise<number> {
  const t0 = performance.now();
  await session.manualPanel!.decodeWithoutPause(runtimeId);
  const got = allCaptures().filter((c) => c.scriptUrl === sc.url).length;
  if (got) rtLog('info', '字段溯源：不下断点解码 ' + scriptLabel(sc) + '，' + got + ' 个值，' + Math.round(performance.now() - t0) + ' ms');
  return got;
}
