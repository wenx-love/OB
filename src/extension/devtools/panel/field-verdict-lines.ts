/**
 * 按记录到的调用写加密方式的结论
 */
import { type WireField } from '../../../core/semantic-names.js';
import { valueShape, digestsOfSize, requestAtoms } from '../../../core/field-verdict.js';
import { groupAlgorithmDetails } from '../algorithm-card.js';
import { openEnvelope, couldBeEnvelope, base64Tables, envelopeFieldShape } from '../../../core/value-envelope.js';
import { isBinaryString, utf8TextOf } from '../../../core/binary-payload.js';
import type { BigCall, RsaVerdict } from '../../../core/rsa-check.js';
import { parseSm2Cipher, sm2PointHex, type Sm2Cipher, type Sm2Verified, type Sm2KeySpot, type Sm2KeyUse, type Sm2SignMatch } from '../../../core/sm2.js';
import { cipherName, type SecretSource } from '../../../core/cipher-search.js';
import type { RecordedCall, CallSearch, CallMatch, CallValue, TextPart } from '../../../core/crypto-calls.js';
import { subtleMatch, type SubtleHit } from '../../../core/subtle-match.js';
import { BINARY_OUTPUT } from '../../../core/crypto-calls.js';
import { exportedFunctions, functionExpr, evalExpr, exprText, functionJs, type WExpr, type WasmFunc } from '../../../core/wasm-code.js';
import { type CipherResult } from '../../../core/local-analysis.js';
import type { NetworkRequestInfo, CallRecordRow, CallRecordFrame } from '../../debugger/types.js';
import type { Script } from './types.js';
import { fmtAgo, pageName, quoteShort, shortUrl } from './text.js';
import { rtLog, setStatus } from './log.js';
import { session } from './session.js';
import { bodyBlock } from './body-block.js';
import { discoveredScripts, scripts } from './script-store.js';
import { retiredScriptIds } from './decoder-list.js';
import { type ParamRow, actionLink, hitDetails, paramBox, paramsBlock, provClick, provEvidence, provHead, provLine, provLink } from './detail-lines.js';
import { localTry } from './local-worker.js';
import { codeKey } from './decrypt-sites.js';
import { callRec, cryptoCalls, mayNest, nativeCalls, ranIn, recPoints, returnUnseen, unseenLabels } from './recording-store.js';
import { bodyPlainAtoms, cryptoBy, frameScriptOffset, wireFieldsOf } from './field-origin.js';
import { WHERE_LABEL, carriedOverText, keptFromBefore, recomputeHint, requests, sameFieldIn, sameThroughLoad } from './requests.js';
import { noteRsa } from './analysis-store.js';
import { type RecordedVerdict, frameNo, libraryLayers, stackFrames, traceStatusLine } from './native-calls.js';
import { callFrameRow, codeSpot, jumpToFunction } from './code-links.js';
import { explainCallParam, explainCallValue, withParamOrigins } from './value-origin.js';
import { rsaLines } from './field-origin-lines.js';
import { callStackRows, processLines } from './native-lines.js';
import { startCallRecording } from './call-recording.js';

// ── 2026-12-05 SM2（国密）公钥加密 ──
// 用户（知网登录 login.cnki.net 的 LoginPo，请求体的 pwd）：「请求体pwd插件分析不出来，你自己去学这些加密」。
// 只看值就认得出：C1 的 64 个字节在 SM2 曲线上（core/sm2.ts 的 parseSm2Cipher）——结论马上写，不用等找写入位置；
// C3、C2 谁在前、明文是什么只看值定不了：记录加密调用时记到了加密内部的 SM3 调用（输入里有 x2、y2），在本地核对出来（verifySm2）。
/** 各脚本里的 SM2 公钥（按脚本的内容记：同一批脚本连着点几个字段不用重找） */
const sm2KeysBy = new Map<string, Sm2KeySpot[]>();
/** 脚本里的一个 SM2 公钥：第一处写在哪（点了定位），它传给了哪些调用 */
interface Sm2KeyAt { key: string; text: string; jump?: () => void; uses: { name: string | null; text: string; at: string; jump?: () => void }[] }
/** 左侧列表里的脚本和内联、运行时生成的脚本里的 SM2 公钥（不同的公钥各取第一处，最多 4 个）。null：用户已经点了别的字段 */
async function sm2KeysInScripts(alive: () => boolean): Promise<Sm2KeyAt[] | null> {
  const out: Sm2KeyAt[] = [];
  const codes: { key: string; code: string; label: string; spot: (o: number) => { text: string; jump?: () => void } }[] = [];
  for (const sc of scripts) {
    if (sc.source.length > 3_000_000 || codes.length >= 80) continue;
    codes.push({ key: codeKey(sc, false, sc.source), code: sc.source, label: shortUrl(sc.url), spot: (o) => codeSpot(sc, sc.source, o, false) });
  }
  for (const d of discoveredScripts.values()) {
    if (codes.length >= 120 || retiredScriptIds.has(d.scriptId) || typeof d.source !== 'string' || d.source.length > 3_000_000 || scripts.some((sc) => sc.url === d.url && sc.source === d.source)) continue;
    const src = d.source;
    const inline = !!d.url && (d.startLine > 0 || d.startColumn > 0);
    codes.push({ key: 'd:' + d.scriptId + ':' + src.length, code: src, label: d.url ? pageName(d.url) : '运行时生成的脚本',
      spot: (o) => ({ text: (inline ? '页面 HTML 里的内联脚本（' + pageName(d.url) + ' 第 ' + (d.startLine + src.slice(0, o).split('\n').length) + ' 行）' : d.url ? shortUrl(d.url) + ' 第 ' + src.slice(0, o).split('\n').length + ' 行' : '页面运行时生成的一段脚本') }) });
  }
  // 找的活都在 Worker 里（主线程上连粗筛也不做：大脚本多的网站上，连着几十个脚本跑正则也会卡住面板）；一共最多送 60 MB
  let budget = 60_000_000;
  for (const c of codes) {
    let spots = sm2KeysBy.get(c.key);
    if (!spots) {
      if ((budget -= c.code.length) < 0) break;
      spots = (await localTry<Sm2KeySpot[]>({ job: 'sm2-keys', code: c.code }, 'field', '加密方式核对：在 ' + c.label + ' 里找 SM2 公钥出错')) ?? [];
      if (!alive()) return null;
      if (sm2KeysBy.size >= 200) sm2KeysBy.delete(sm2KeysBy.keys().next().value as string);
      sm2KeysBy.set(c.key, spots);
    }
    const fresh = spots.filter((s, i) => !out.some((k) => k.key === s.key) && spots!.findIndex((x) => x.key === s.key) === i).slice(0, 4 - out.length);
    if (!fresh.length) continue;
    const uses = (await localTry<Sm2KeyUse[][]>({ job: 'sm2-key-uses', code: c.code, starts: fresh.map((s) => s.start) }, 'field', '加密方式核对：看 ' + c.label + ' 里的公钥传给了谁出错')) ?? [];
    if (!alive()) return null;
    fresh.forEach((s, i) => {
      const at = c.spot(s.start);
      out.push({ key: s.key, text: at.text, ...(at.jump ? { jump: at.jump } : {}), uses: (uses[i] ?? []).map((u) => { const us = c.spot(u.start); return { name: u.name, text: u.text, at: us.text, ...(us.jump ? { jump: us.jump } : {}) }; }) });
    });
    if (out.length >= 4) break;
  }
  return out;
}
/** 记录到的一次调用的参数里（这一帧的在前）是 SM2 公钥的那一个：给出公钥和参数名 */
function sm2KeyInCall(c: CallRecordRow): { key: string; name: string } | null {
  for (const a of [...c.args].sort((x, y) => x.frame - y.frame)) {
    const k = a.s !== undefined ? sm2PointHex(a.s) : a.h !== undefined ? sm2PointHex(a.h) : null;
    if (k) return { key: k, name: a.name + (a.frame > 0 ? '（往上第 ' + frameNo(c.frames, a.frame) + ' 帧）' : '') };
  }
  return null;
}
/**
 * SM2 的结论。ver：记录到的 SM3 调用核对出了先后和明文（call 是那次 SM3 调用，outer 是包着它的加密函数那一次）；没有时只写只看值能定的，
 * 先后写不确定，下面给开始记录的入口（note：记录过了、没核对成的原因）。返回 null：用户已经点了别的字段
 */
export async function sm2VerdictLines(c: Sm2Cipher, ver: { v: Sm2Verified; call: CallRecordRow; outer: CallRecordRow | null; when: string } | null, note: string, during: boolean, alive: () => boolean, progress: (text: string) => void): Promise<HTMLElement[] | null> {
  const out: HTMLElement[] = [];
  const n = c.plainLen;
  const order = c.der ? 'C1C3C2' : ver?.v.order ?? null;
  const enc = c.encoding === 'Base64' ? ' Base64' : '十六进制';
  out.push(provHead('ok', '加密方式', 'SM2 公钥加密（国密）' + (order ? '，' + order + ' 排列' : '')));
  if (c.der) out.push(provLine('info', '这个值 = GM/T 0009 的 ASN.1（DER）写法 SEQUENCE { C1 的 x, C1 的 y, C3, C2 }，写成' + enc));
  else if (order) out.push(provLine('info', '这个值 = ' + (c.prefix04 ? '04 + ' : '') + (order === 'C1C2C3' ? 'C1 + C2 + C3' : 'C1 + C3 + C2') + '，写成' + enc));
  progress('正在核对 SM2 的公钥：在脚本里找 SM2 曲线上的点…');
  const keys = await sm2KeysInScripts(alive);
  if (!keys) return null;
  // 公钥：记录到的加密那次调用的参数里有的，就是这次用的；没有记录时脚本里只有一个的照实写「只有这一个」
  const used = ver ? sm2KeyInCall(ver.outer ?? ver.call) : null;
  const usedAt = used ? keys.find((k) => k.key === used.key) ?? null : null;
  const rows: (string | ParamRow)[] = [];
  const clicks: { prefix: string; jump: () => void }[] = [];
  // 2026-12-07 用户：要加密的明文也放进框里（核对出来的时候）
  if (ver) { const t = utf8TextOf(ver.v.plain); rows.push({ k: '明文', v: t ?? [...ver.v.plain].map((b) => (b < 16 ? '0' : '') + b.toString(16)).join(''), m: t !== null ? t.length + ' 个字符' : ver.v.plain.length + ' 个字节，十六进制' }); }
  if (used) {
    rows.push('公钥：65 字节，十六进制 ' + used.key + '——加密时传进去的（' + (ver!.outer ?? ver!.call).label + ' 的参数 ' + used.name + '）' + (usedAt ? '，写在 ' + usedAt.text + (usedAt.jump ? '（点这里定位）' : '') : '；脚本的字面量里没有它（是运行时拼出来的或从接口取的）'));
    if (usedAt?.jump) clicks.push({ prefix: '公钥：', jump: usedAt.jump });
  } else if (keys.length === 1) {
    rows.push('公钥：65 字节，十六进制 ' + keys[0].key + '——SM2 曲线上的点，写在 ' + keys[0].text + (keys[0].jump ? '（点这里定位）' : '') + '；脚本里只有这一个');
    if (keys[0].jump) clicks.push({ prefix: '公钥：', jump: keys[0].jump });
  } else {
    keys.forEach((k, i) => {
      rows.push('公钥 ' + (i + 1) + '：65 字节，十六进制 ' + k.key + '——SM2 曲线上的点，写在 ' + k.text + (k.jump ? '（点这里定位）' : ''));
      if (k.jump) clicks.push({ prefix: '公钥 ' + (i + 1) + '：', jump: k.jump });
    });
  }
  rows.push('C1：64 字节，十六进制 ' + c.x1 + c.y1 + '——曲线上的点 k·G' + (c.prefix04 ? '（04 后面的 64 个字节）' : ''));
  const tailHex = (from: number, to: number): string => [...c.tail.subarray(from, to)].map((b) => (b < 16 ? '0' : '') + b.toString(16)).join('');
  if (order) {
    const c3 = order === 'C1C3C2' ? [0, 32] : [n, n + 32];
    const c2 = order === 'C1C3C2' ? [32, 32 + n] : [0, n];
    const r2 = 'C2：' + n + ' 字节，十六进制 ' + tailHex(c2[0], c2[1]) + '——明文 ⊕ KDF(x2 ‖ y2)，和明文一样长';
    const r3 = 'C3：32 字节，十六进制 ' + tailHex(c3[0], c3[1]) + '——SM3(x2 ‖ 明文 ‖ y2)';
    rows.push(...(order === 'C1C2C3' ? [r2, r3] : [r3, r2]));
  } else rows.push('C3 和 C2：' + (32 + n) + ' 字节，十六进制 ' + tailHex(0, 32 + n) + '——32 个字节的 SM3 摘要 C3，和 ' + n + ' 个字节的 C2（和明文一样长）');
  const box = paramBox(rows);
  for (const k of clicks) {
    const row = (Array.from(box.children) as HTMLElement[]).find((x) => x.textContent?.startsWith(k.prefix));
    if (row) provClick(row, '在代码里定位这个公钥', k.jump);
  }
  out.push(box);
  if (!used && keys.length > 1) out.push(provLine('info', '脚本里有 ' + keys.length + ' 个 SM2 公钥（曲线上的点），这次用的是哪一个不确定'));
  // 公钥传给了谁：页面里调用加密的那一处（核对出来的，下面的调用栈里就是那一处，不再列）
  for (const k of (ver ? [] : keys).slice(0, 2)) {
    for (const u of k.uses.slice(0, 2)) {
      const text = (keys.length > 1 ? '公钥 ' + (keys.indexOf(k) + 1) : '这个公钥') + (u.name ? '（' + u.name + '）' : '') + '传给了 ' + u.text + '（' + u.at + (u.jump ? '，点这里定位' : '') + '）';
      out.push(u.jump ? provLink('info', text, '在代码里定位这一处调用', u.jump) : provLine('info', text));
    }
  }
  if (ver) {
    out.push(provEvidence('依据：' + ver.when + '页面调用了 ' + ver.call.label + '，记录到的输入' + (ver.v.from === 'c3' ? '是 x2 ‖ 明文 ‖ y2' : '以 x2 ‖ y2 开头') + '，(x2, y2) 在 SM2 曲线上。'
      + '用它在本地按标准的 KDF（SM3）算出 ' + n + ' 个字节的密钥流，与 C2 异或得出明文，再算 SM3(x2 ‖ 明文 ‖ y2)，与 C3 一个字节不差；C1 也在曲线上'));
    return out;
  }
  if (!c.der) out.push(provHead('warn', 'C3 和 C2 的先后', '不确定', { hint: '只看值分不出来：C3 是摘要，C2 是明文异或出来的，都像随机的字节；没有私钥，明文也解不开' }));
  if (note) out.push(provLine('info', note));
  else if (callRec.active) out.push(provLine('info', during ? '这次请求是记录期间发的，记录到的调用里没有 SM2 加密内部的 SM3 调用' : '正在记录加密调用：这次请求是开始记录之前发的。让页面再发一次这个请求，再点新请求里的这个字段'));
  else out.push(actionLink((c.der ? '要看到明文' : '要核对 C3 和 C2 的先后、看到明文') + '：点这里开始记录加密调用，然后让页面再发一次这个请求，再点新请求里的这个字段', '在脚本里认出的加密函数和它里面的 SM3 上记录页面的调用（只读，不改页面）', () => { void startCallRecording(); }));
  out.push(provEvidence('依据：' + (c.der ? 'ASN.1 里的 x、y' : c.prefix04 ? '04 后面的 64 个字节当坐标 (x, y)' : '开头的 64 个字节当坐标 (x, y)') + '，满足 SM2 推荐曲线的方程 y² = x³ + ax + b (mod p)。'
    + '随机的 64 个字节碰巧落在这条曲线上的机会约 2^-255，所以这是 SM2 加密的 C1 = k·G；k 是每次加密现取的随机数，同样的明文每次的值都不同'));
  return out;
}
/**
 * 拿记录到的加密调用对这个字段。settled：加密方式确定了（拿参数在本地重算出了这个值，或当密文用参数里的密钥解开了）。
 * 只有返回值对上的：加密位置确定，算法接着用别的办法核对。返回 null：用户已经点了别的字段
 */
/**
 * 2026-12-06 用户（spa14.scrape.center）：「接口地址：https://spa14.scrape.center/api/movie/?limit=10&offset=0&sign=598859561 插件没有分析出来，继续改进」。
 * sign 是 Wasm.wasm 的导出函数 encrypt(offset, 秒级时间戳) 的返回值（记录加密调用时在导出函数的入口读参数、出口读返回值）。这里写：
 *   - 参数各是什么：这次请求里的哪个字段（值相同的），或调用时的时间戳（秒、毫秒）；
 *   - 函数体是一串整数运算的（不分支、不调用、不读写内存，core/wasm-code.ts）：写成算式，拿这次调用的参数按 WASM 的规则重算，
 *     与这个值相同才写出来，并给出算得一样的 JS；
 *   - 函数体做不成算式的：写原因，参数、返回值照样写
 * 返回 null：用户已经点了别的字段
 */
async function wasmVerdictLines(c: CallRecordRow, v: string, r: NetworkRequestInfo, f: WireField, alive: () => boolean): Promise<{ lines: HTMLElement[]; settled: boolean; note: string } | null> {
  const out: HTMLElement[] = [];
  const fr = c.frames[0];
  const bytes = fr ? session.wasmPanel?.bytesOf(fr.scriptId, fr.url) ?? null : null;
  let fn: WasmFunc | undefined;
  let expr: WExpr | null = null;
  let why = '';
  if (bytes && fr) {
    try {
      fn = exportedFunctions(bytes).find((x) => x.entry === fr.columnNumber);
      if (fn) { const e = functionExpr(bytes, fn); if ('expr' in e) expr = e.expr; else why = e.why; }
      else why = '在模块里没对上这个函数';
    } catch (e: any) { why = '模块读不了（' + String(e?.message ?? e).slice(0, 80) + '）'; }
  } else why = '没拿到模块的字节';
  const name = fn?.name ?? /导出函数 (\S+?)（/.exec(c.label)?.[1] ?? 'WASM 函数';
  // 参数：函数自己这一帧读到的（入口时的前几个局部变量）
  const params = c.args.filter((a) => a.frame === 0 && a.s !== undefined).sort((a, b) => (a.at ?? 0) - (b.at ?? 0));
  const fields = wireFieldsOf(r);
  const idents = new Set<string>();
  const ident = (want: string, i: number): string => {
    let id = /^[A-Za-z_$][\w$]*$/.test(want) && !/^(?:var|let|const|function|return|new|this|class|if|else|for|while|do|in|of|typeof|void|delete)$/.test(want) ? want : String.fromCharCode(97 + (i % 26));
    while (idents.has(id)) id += '_';
    idents.add(id);
    return id;
  };
  // 这次请求里值相同的字段（不算这个字段自己）
  const sames = params.map((a) => fields.filter((g) => g !== f && g.value === a.s));
  // 2026-12-06 spa14 第 2 页（offset=10）：limit、offset 都是 10，原来取了第一个，算式写成 limit + …（错的）。
  // 值相同的字段不止一个：看调用处的代码，传进去的实参写进了哪个字段（arg-fields.ts，在 Worker 里）；分不出的写不确定
  const picked = new Map<number, WireField>();
  const amb = sames.map((s, i) => ({ i, names: [...new Set(s.map((g) => g.field))] })).filter((x) => sames[x.i].length > 1);
  const callerAt = amb.length && c.frames[1] ? frameScriptOffset(c.frames[1]) : null;
  if (callerAt) {
    const got = await localTry<(string | null)[]>({ job: 'arg-fields', code: callerAt.sc.source, at: callerAt.offset, args: amb.map((x) => ({ index: params[x.i].at ?? x.i, names: x.names })), argc: params.length }, 'field', '加密方式核对：看调用处的代码出错');
    if (!alive()) return null;
    got?.forEach((nm, k) => { const g = nm ? sames[amb[k].i].filter((x) => x.field === nm) : []; if (g.length === 1) picked.set(amb[k].i, g[0]); });
  }
  const pickedWhy: string[] = [];
  const roles = params.map((a, i) => {
    const t = a.s!;
    const same = sames[i];
    const g = picked.get(i) ?? (same.length === 1 ? same[0] : null);
    if (g) {
      const others = same.filter((x) => x !== g);
      if (others.length) pickedWhy.push('依据：参数 ' + (i + 1) + ' = ' + t + '，' + others.map((x) => WHERE_LABEL[x.where] + ' ' + x.path).join('、') + ' 也是这个值；调用处的代码把传进去的这个实参写进了 ' + g.path);
      return { label: g.path, line: '这次请求的' + WHERE_LABEL[g.where] + ' ' + g.path, id: ident(g.field, i) };
    }
    if (same.length) return { label: '参数 ' + (i + 1), line: '这次请求的' + same.map((x) => WHERE_LABEL[x.where] + ' ' + x.path).join('或') + '（几个都是这个值，不确定是哪个）', id: ident('', i) };
    // 调用时的时间戳
    const n = Number(t);
    if (/^\d{9,13}$/.test(t) && Number.isFinite(n)) {
      if (Math.abs(n * 1000 - c.time) <= 120_000) return { label: '时间戳（秒）', line: '调用时的时间，秒级时间戳（' + new Date(n * 1000).toLocaleString() + '）', id: ident('ts', i) };
      if (Math.abs(n - c.time) <= 120_000) return { label: '时间戳（毫秒）', line: '调用时的时间，毫秒级时间戳（' + new Date(n).toLocaleString() + '）', id: ident('ts', i) };
    }
    return { label: '参数 ' + (i + 1), line: '', id: ident('', i) };
  });
  let settled = false;
  if (expr) {
    let got: bigint | null = null;
    try { got = evalExpr(expr, params.map((a) => BigInt(a.s!))); } catch { got = null; }
    if (got !== null && /^-?\d+$/.test(v) && got === BigInt(v)) {
      const t = exprText(expr, roles.map((x) => x.label));
      out.push(provHead('ok', '加密方式', 'WASM 函数 ' + name + '（' + wasmModuleLabel(fr, c.label) + ' 导出的，整数运算）'));
      out.push(provLine('info arith-equation', f.path + ' = ' + t.text + (t.notes.length ? '（' + t.notes.join('；') + '）' : '')));
      out.push(provEvidence('依据：拿这次调用的参数（' + params.map((a) => a.s).join('，') + '）按 WASM 的规则算这个函数体，结果 ' + got + ' 就是这个值'));
      settled = true;
    } else why = '函数体写成算式后，拿这次调用的参数重算对不上';
  }
  if (!settled) out.push(provLine('info', '这个值是 WASM 函数 ' + name + '（' + wasmModuleLabel(fr, c.label) + ' 导出的）的返回值' + (why ? '；函数体' + (why.startsWith('函数体') ? why.slice(3) : why) + '，没写成算式，要看算法到「WASM」页看这个函数' : '')));
  params.forEach((a, i) => out.push(provLine('info', '参数 ' + (i + 1) + ' = ' + a.s + (roles[i].line ? '：' + roles[i].line : ''))));
  for (const w of pickedWhy) out.push(provEvidence(w));
  if (settled && expr) {
    groupAlgorithmDetails(out, 1, 'WASM 整数运算');
    const js = functionJs(name, expr, roles.map((x) => x.id));
    if (js) { out.push(provLine('info', '写成 JS（与 WASM 算的一样）：')); out.push(bodyBlock(js, { plain: true })); }
  }
  return { lines: out, settled, note: settled ? '' : 'WASM 函数 ' + name + ' 的返回值就是这个值' + (why ? '；函数体' + (why.startsWith('函数体') ? why.slice(3) : why) + '，没写成算式' : '') };
}
const wasmModuleLabel = (fr: CallRecordFrame | undefined, label = ''): string => {
  const tail = fr ? fr.url.split(/[?#]/)[0].split('/').filter(Boolean).pop() ?? '' : '';
  if (fr && tail && !/^wasm:/.test(fr.url)) return tail;
  // 记录里的名字：WASM 导出函数 encrypt（Wasm.wasm）
  return /（([^（）]+)）$/.exec(label)?.[1] ?? 'WASM 模块';
};
/**
 * 2026-12-14 《加密位置从值出发》S5：页面把加密交给了浏览器自带的 crypto.subtle。记录到的 encrypt / sign / digest 和 importKey 的实参
 * （call-recorder.ts 的 subtleArgs）在本地按 WebCrypto 重算（core/subtle-match.ts），算出来的字节在这个值里才写：加密方式、密钥、IV、明文。
 * located：前面已经定了加密位置，这里只写加密方式；没定时加密位置是调用 crypto.subtle 的那一行。没对上：空数组；用户已经点了别的字段：null
 */
export async function subtleVerdictLines(r: NetworkRequestInfo, f: WireField, located: boolean, alive: () => boolean): Promise<HTMLElement[] | null> {
  const rows = nativeCalls.filter((c) => typeof c.what === 'string' && c.what.startsWith('subtle-') && c.what !== 'subtle-decrypt' && c.time <= r.time + 300);
  if (!rows.some((c) => c.what !== 'subtle-import')) return [];
  const v = isBinaryString(f.value) ? f.value : f.value.trim();
  let hit: SubtleHit | null = null;
  try { hit = await subtleMatch(v, rows.map((c) => ({ seq: c.seq, time: c.time, what: String(c.what), args: c.args }))); } catch { hit = null; }
  if (!alive()) return null;
  if (!hit) return [];
  const call = rows.find((x) => x.seq === hit!.seq);
  const out: HTMLElement[] = [provHead('ok', '加密方式', hit.algo + '（浏览器自带的 crypto.subtle）')];
  const ps: ParamRow[] = [];
  if (hit.key) ps.push({ k: '密钥', v: hit.key, m: hit.key.length / 2 + ' 个字节，十六进制 · 页面用 crypto.subtle.importKey 导入的原始密钥' });
  if (hit.iv) ps.push({ k: 'IV', v: hit.iv, m: hit.iv.length / 2 + ' 个字节，十六进制' });
  if (hit.counter) ps.push({ k: 'counter', v: hit.counter, m: hit.counter.length / 2 + ' 个字节，十六进制' });
  if (hit.additionalData) ps.push({ k: '附加数据', v: hit.additionalData, m: hit.additionalData.length / 2 + ' 个字节，十六进制' });
  const bytes = Uint8Array.from((hit.data.match(/../g) ?? []).map((x) => parseInt(x, 16)));
  let text: string | null = null;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); if (/[\u0000-\u0008\u000e-\u001f]/.test(text)) text = null; } catch { text = null; }
  ps.push(text !== null ? { k: hit.algo.startsWith('AES') ? '明文' : '消息', v: text, m: bytes.length + ' 个字节，UTF-8' } : { k: hit.algo.startsWith('AES') ? '明文' : '消息', v: hit.data, m: bytes.length + ' 个字节，十六进制' });
  out.push(paramBox(ps));
  const enc = { base64: 'Base64', base64url: 'URL 写法的 Base64', hex: '十六进制', raw: '原始字节' }[hit.enc];
  const n = hit.out.length / 2;
  const head = hit.at > 0 ? '前 ' + hit.at + ' 个字节' + (hit.iv && hit.at === hit.iv.length / 2 && hit.prefix.endsWith(hit.iv) ? '就是 IV' : '是另外拼上的') + '，' : '';
  const sp = /^[A-Za-z]/.test(enc) ? ' ' : '';
  out.push(provLine('info', hit.whole ? '这个值就是 crypto.subtle 算出来的 ' + n + ' 个字节，写成' + sp + enc
    : '这个值是' + sp + enc + '：' + head + '从第 ' + (hit.at + 1) + ' 个字节起的 ' + n + ' 个字节是 crypto.subtle 算出来的' + (hit.algo === 'AES-GCM' ? '（密文连同 16 个字节的校验值）' : '')));
  if (!located && call?.frames[0]) {
    const what = String(call.what).replace('subtle-', '');
    // 2026-12-18 用户（截图圈出调用栈上面的「加密位置：…」）：「所有网站都不要这句话，我自己会点击下面的栈的」。第一行标绿的就是位置
    out.push(provHead('info', '这次加密调用的调用栈', '', { hint: '点一行在代码里定位；加密位置标在行上' }));
    for (const { fr, i, no } of stackFrames(call.frames, 8)) out.push(callFrameRow(fr, i === 0 ? '加密位置：这里调用了 crypto.subtle.' + what : '再往上 #' + no, i === 0));
  }
  return out;
}
/**
 * 2026-12-25（zfcg 的 nsssjss，导出这一轮要带上它）：这个字段是 RSA 公钥加密的，把公钥和明文记下来；同名字段的别的请求也对一遍，
 * 导出时拿它们的明文核对拼法
 */
async function noteRsaCalls(r: NetworkRequestInfo, f: WireField, rsa: RsaVerdict, calls: BigCall[], texts: string[]): Promise<void> {
  const plain = new Map([[r.requestId, rsa.text!]]);
  for (const x of [...requests].reverse()) {
    if (plain.size >= 8) break;
    const v = x === r ? undefined : sameFieldIn(x, r, f)[0]?.trim();
    if (!v || v === f.value.trim()) continue;
    const got = await localTry<RsaVerdict | null>({ job: 'rsa-match', value: v, calls, maxMs: 1000, texts }, 'field', '加密方式核对：重算记录到的模幂出错');
    if (got && got.n === rsa.n && got.e === rsa.e && got.padding.kind === 'pkcs1-enc' && got.text !== null && !got.reversed) plain.set(x.requestId, got.text);
  }
  const v = f.value.trim();
  noteRsa(r, f, { n: rsa.n, e: rsa.e, out: rsa.output === 'Base64' ? 'base64' : /[A-F]/.test(v) ? 'HEX' : 'hex', pad: v.includes('=') || Math.ceil(rsa.n.length / 2) % 3 === 0 }, plain);
}
export async function recordedVerdictLines(r: NetworkRequestInfo, f: WireField, alive: () => boolean, progress: (text: string) => void): Promise<RecordedVerdict | null> {
  const out: HTMLElement[] = [];
  const res: RecordedVerdict = { lines: out, settled: false, note: '' };
  if (!cryptoCalls.length) return res;
  progress('正在核对「' + f.path + '」的加密方式：对记录到的 ' + cryptoCalls.length + ' 次加密调用…');
  // 发这次请求之前的在前（离得最近的最先），之后的排在后面
  const byIdEarly = new Map(cryptoCalls.map((c) => [c.seq, c]));
  const before = cryptoCalls.filter((c) => c.time <= r.time + 300).sort((a, b) => b.time - a.time || b.seq - a.seq);
  const after = cryptoCalls.filter((c) => c.time > r.time + 300).sort((a, b) => a.time - b.time || a.seq - b.seq);
  // 加密函数入口上记到的在前（参数、返回值都是它自己的），算法内部的函数上记到的在后
  const inner = (c: CallRecordRow): number => Number(c.kind === 'core');
  const calls: RecordedCall[] = [...before, ...after].sort((a, b) => inner(a) - inner(b)).slice(0, 800).map((c) => ({ id: c.seq, args: c.args, ...(c.ret ? { ret: c.ret } : {}) }));
  // 重算只用加密函数自己这一帧读到的值（算法内部的函数：消息在调用它的那几层手里，连往上几帧的一起）；下标仍然对着 c.args
  for (const x of calls) { const row = byIdEarly.get(x.id); if (row && row.kind !== 'core') x.args = x.args.map((a) => (a.frame === 0 ? a : { name: a.name, frame: a.frame })); }
  const byId = new Map(cryptoCalls.map((c) => [c.seq, c]));
  const findings = [...cryptoBy.values()].map((c) => c.findings).filter((x) => x.length);
  // 二进制的值（整段请求体）：头尾的字节也是值的一部分，不去
  const v = isBinaryString(f.value) ? f.value : f.value.trim();
  const hexish = /^[0-9a-f]+$/i.test(v);
  const search = await localTry<CallSearch>({ job: 'match-calls', value: v, calls, findings, maxMs: 2500, slice: hexish && v.length % 2 === 0 && (digestsOfSize(v.length / 2).length ? 'after' as const : true) }, 'field', '加密方式核对：对记录到的加密调用出错');
  if (!alive()) return null;
  // 2026-12-08 birdreport：消息里有请求体加密前的明文时，标成「请求体加密前的明文」（原来标的是碰巧读到它的那次调用的变量）
  const atoms = [...bodyPlainAtoms(r, f), ...requestAtoms(wireFieldsOf(r), { method: r.method, url: r.url, ...(r.postData !== undefined ? { postData: r.postData } : {}) }, f)];
  const when = (c: CallRecordRow): string => (c.time <= r.time + 300 ? '发这次请求之前 ' + fmtAgo(Math.max(0, r.time - c.time)) : '发这次请求之后 ' + fmtAgo(c.time - r.time) + '（同样的输入又算了一次）');
  const formula = (m: CallMatch, c: CallRecordRow): string => {
    const name = (m.hmac ? 'HMAC-' : '') + m.kind;
    const arg = (i: number | undefined): string => (i === undefined ? '' : '变量 ' + (c.args[i]?.name ?? '?'));
    return name + '(' + (m.hmac ? '密钥 = ' + arg(m.key) + '，消息 = ' + arg(m.msg) : arg(m.msg)) + ')' + (m.slice ? ' 的十六进制（共 ' + m.slice.of + ' 个字符）的第 ' + (m.slice.from + 1) + '～' + m.slice.to + ' 个字符' : '，写成' + (/^[A-Za-z]/.test(m.output ?? '') ? ' ' : '') + m.output);
  };
  /** 已经写过来历的密钥（字段的名字和值常常用同一个密钥） */
  const keysShown = new Set<string>();
  const inputs = async (m: CallMatch, c: CallRecordRow): Promise<boolean> => {
    const msg = m.msg !== undefined ? c.args[m.msg] : undefined;
    const key = m.key !== undefined ? c.args[m.key] : undefined;
    // 2026-12-07 用户：消息、密钥放进一个框（和 AES 的密钥框一样），怎么拼成的写在框下面
    const ps: { row: ParamRow; formula: string | null; notes: HTMLElement[] }[] = [];
    const extra: ParamRow[] = [];
    if (msg) { const p = await explainCallParam('消息', msg, m.msgAs, atoms, alive, c); if (!p) return false; ps.push(p); }
    const kt = key ? (key.s !== undefined ? 's' + key.s : 'h' + key.h) : '';
    if (key && keysShown.has(kt)) extra.push({ k: '密钥', v: key.s ?? key.h ?? '', m: '与上面的是同一个' });
    else if (key) { keysShown.add(kt); const p = await explainCallParam('密钥', key, m.keyAs, atoms, alive, c); if (!p) return false; ps.push(p); }
    if (ps.length || extra.length) out.push(...paramsBlock(ps, extra));
    for (const ch of m.changes ?? []) out.push(provLine('warn', '与标准 ' + (m.kind ?? '').replace('改过的 ', '') + ' 不同的地方：' + ch + '（别的都与标准相同：只换这几个常量就算出了线上的值）'));
    return true;
  };
  // 2026-12-05 SM2（知网登录的 pwd）：记录到了加密内部的 SM3 调用（输入里有曲线上的 x2、y2）：在本地核对出 C3、C2 的先后和明文
  const sm2c = parseSm2Cipher(v);
  let sm2v: { v: Sm2Verified; call: CallRecordRow; outer: CallRecordRow | null; when: string } | null = null;
  if (sm2c) {
    const seen = new Set<string>();
    const sm2In: string[] = [];
    const owners: CallRecordRow[] = [];
    for (const c of [...before, ...after].slice(0, 800)) {
      for (const a of c.args) {
        if (a.h === undefined || a.h.length < 128 || seen.has(a.h)) continue;
        seen.add(a.h);
        sm2In.push(a.h);
        owners.push(c);
      }
    }
    if (sm2In.length) progress('正在核对「' + f.path + '」：用记录到的 SM3 输入核对 SM2 的密文…');
    const got = sm2In.length ? await localTry<Sm2Verified | null>({ job: 'sm2-match', value: v, inputs: sm2In }, 'field', '加密方式核对：用记录到的 SM3 输入核对 SM2 的密文出错') : null;
    if (!alive()) return null;
    const call = got ? owners[got.index] : undefined;
    if (got && call) {
      // 包着这次 SM3 调用的加密函数那一次（参数里有明文、公钥，调用栈从它开始）：在它之前进去、那时还没返回的，离它最近的一层
      // （加密函数没有返回的断点时没有返回的时刻：取它之前最后进去的那一次）
      const outer = cryptoCalls.filter((x) => x !== call && x.what === 'cipher' && x.in !== undefined && call.in !== undefined && x.in < call.in && (x.out === undefined || call.in < x.out) && (!x.waits || ranIn(call, x, true)) && call.time - x.time < 5000)
        .sort((a, b) => (b.in ?? 0) - (a.in ?? 0))[0] ?? null;
      sm2v = { v: got, call, outer, when: when(call) };
    }
  }
  // 2026-12-06 nhsa 的 signData（sm-crypto 的 doSignature，私钥写在脚本里）：SM2 签名带随机数，每次都不同，拿参数重算比不上。
  // 只能验：记录到的调用里有私钥（算出公钥）或公钥的，用它对这次调用的各个参数验这个签名（core/sm2.ts 的 sm2SignMatch）
  let sm2s: { m: Sm2SignMatch; call: CallRecordRow } | null = null;
  const sigBytes = !sm2v ? valueShape(v).bytes : null;
  if (sigBytes && (sigBytes.length === 64 || (sigBytes[0] === 0x30 && sigBytes.length >= 8 && sigBytes.length <= 74))) {
    const keyish = (a: CallValue): boolean => { const t = (a.h ?? a.s ?? '').trim(); return /^(?:00)?[0-9a-fA-F]{64}$/.test(t) || /^(?:04)?[0-9a-fA-F]{128}$/.test(t); };
    const cand = [...before, ...after].filter((c) => !c.args.some((a) => a.big) && c.args.some(keyish)).sort((a, b) => Number(b.what === 'sign') - Number(a.what === 'sign')).slice(0, 200);
    if (cand.length) {
      progress('正在核对「' + f.path + '」：用记录到的密钥验 SM2 签名…');
      const sigCalls = cand.map((c) => ({ id: c.seq, args: c.args.map((a) => (a.s !== undefined ? { s: a.s } : a.h !== undefined ? { h: a.h } : {})) }));
      const got = await localTry<Sm2SignMatch | null>({ job: 'sm2-sign-match', value: v, calls: sigCalls, maxMs: 3000 }, 'field', '加密方式核对：验 SM2 签名出错');
      if (!alive()) return null;
      const call = got ? byId.get(got.id) : undefined;
      if (got && call) sm2s = { m: got, call };
    }
  }
  // 2026-12-16：发这次请求之前的里面，参数没有记全的（partial）有几次。对不上、重算不出的可能就是它们：不说没有记录到，也不说算法不标准。
  // 记到了返回值、返回的又不是这个值的，不是算它的那一次，不算在内（返回时才读变量的里面，没有记全的不少）；SM2 里面的 SM3 返回 32 个字节
  const missed = before.filter((c) => c.partial && !c.ret).length, gaps = sm2c ? before.filter((c) => c.partial && (!c.ret || (c.ret.h ?? c.ret.s ?? '').length === 64)).length : missed;
  const sm2Note = '记录到 ' + cryptoCalls.length + ' 次加密调用，' + (gaps ? '记下的参数里没有 SM2 加密内部的 SM3 的输入（' : '里面没有 SM2 加密内部的 SM3 调用（输入是 ') + 'x2 ‖ 明文 ‖ y2、或以 x2 ‖ y2 开头的那种）：C3 和 C2 的先后、明文核对不了'
    + (callRec.startedAt > r.time ? (sameThroughLoad(r, f) ? '。这次请求是开始记录之前发的：' + recomputeHint(r, f) : '。这次请求是开始记录之前发的：让页面再发一次，点新的那一次请求')
      : !callRec.active && callRec.stoppedAt && r.time > callRec.stoppedAt ? '。这次请求是停止记录之后发的：点记录期间发的那一次请求，或点「再记录」后让页面再发一次'
      : gaps ? '（发这次请求之前有 ' + gaps + ' 次调用的参数没有记全，SM3 的那次可能就在里面；也可能是页面里算 SM3 的函数没认出来，或没有记录到）' : '（页面里算 SM3 的函数没认出来，或没有记录到）');
  // RSA：记录到的模幂调用（底数、指数、模、返回值都是大整数）里，返回值就是这个值的那一次，在本地重算核对
  const bigCalls: BigCall[] = [...before, ...after].filter((c) => c.ret?.big && c.ret.h).slice(0, 200).map((c) => ({ id: c.seq, nums: c.args.filter((a) => a.big && a.h && a.frame === 0).map((a) => ({ name: a.name, hex: a.h! })), ret: c.ret!.h! }));
  // 同一次记录里读到的字符串（外面那层 encryptedString 收到的参数……）：底数正着、倒着都读得通时按它定方向（2026-12-07 网易云音乐）
  const recTexts = bigCalls.length ? [...new Set([...before, ...after].flatMap((c) => [...c.args.map((a) => a.s), c.ret?.s]).filter((s): s is string => typeof s === 'string' && s.length >= 1 && s.length <= 512))].slice(0, 400) : [];
  const rsa = bigCalls.length ? await localTry<RsaVerdict | null>({ job: 'rsa-match', value: v, calls: bigCalls, maxMs: 2000, texts: recTexts }, 'field', '加密方式核对：重算记录到的模幂出错') : null;
  if (!alive()) return null;
  const rsaCall = rsa ? byId.get(rsa.id) ?? null : null;
  const matches = search?.matches ?? [];
  const recomputed = matches.find((m) => m.how === 'recomputed');
  // 返回了这个值的调用里最里面的那一个：没有别的返回这个值的调用是在它执行期间发生的（外面几层只是把它传出来）
  // WASM 导出函数返回的是数：短的值（0、10 这种）碰巧相等的多，不算（2026-12-06 spa14）
  const returnedAll = matches.filter((m) => m.how !== 'recomputed').map((m) => ({ m, c: byId.get(m.id)! })).filter((x) => !!x.c && (x.c.kind !== 'wasm' || v.length >= 6));
  let innermost = returnedAll[0] ?? null;
  /** 外面几层：也返回了这个值、算出它的那次调用是在它们执行期间发生的（由里到外） */
  let outer: CallRecordRow[] = [];
  if (innermost) {
    const first = innermost.c;
    const root = returnedAll.filter((x) => x.c === first || mayNest(first, x.c)).sort((a, b) => (a.c.in ?? 0) - (b.c.in ?? 0))[0];
    const within = returnedAll.filter((x) => x.c === root.c || mayNest(x.c, root.c)).sort((a, b) => (a.c.out ?? 1e15) - (b.c.out ?? 1e15));
    innermost = within[0] ?? innermost;
    const me = innermost.c;
    outer = returnedAll.filter((x) => x.c !== me && mayNest(me, x.c)).map((x) => x.c).sort((a, b) => (b.in ?? 0) - (a.in ?? 0));
  }
  const returned = innermost?.m;
  let shown: CallRecordRow | null = null;
  let produced = false;
  /** 记录到的那次调用外面，库里一层层把同一个值传出来的加密函数有几帧（libraryLayers）：加密位置在它们外面 */
  let through = 0;
  /** 「加密位置」那个标题在 out 里的位置（-1：还没有这个标题，放在调用栈前面） */
  let placeAt = -1;
  const marksOf = (m: CallMatch, c: CallRecordRow): { what: string; verb: string; value: CallValue }[] => [
    ...(m.msg !== undefined && c.args[m.msg] ? [{ what: '消息', verb: '拼成', value: c.args[m.msg] }] : []),
    ...(m.key !== undefined && c.args[m.key] ? [{ what: '密钥', verb: '给出', value: c.args[m.key] }] : []),
  ];
  let shownMarks: { what: string; verb: string; value: CallValue }[] = [];
  if (sm2v && sm2c) {
    // SM2：加密位置是调用栈上第一个不在加密库里的帧（业务代码里调用加密的那一处）
    const l = await sm2VerdictLines(sm2c, sm2v, '', false, alive, progress);
    if (!l) return null;
    out.push(...l);
    shown = sm2v.outer ?? sm2v.call;
    res.settled = true;
    res.located = true;
  } else if (sm2s) {
    const { m, call: c } = sm2s;
    shown = c;
    const shape = valueShape(v);
    const hashText = m.hash === 'za' ? 'SM3withSM2：摘要 = SM3(Z ‖ 消息)，Z 由用户 ID 和公钥按标准算出' : m.hash === 'sm3' ? '摘要 = SM3(消息)，不带 Z 值' : '传进去的消息本身就是摘要';
    out.push(provHead('ok', '加密方式', 'SM2 签名（' + hashText + '）'));
    out.push(provLine('info', '这个值 = 用' + (m.keyKind === 'private' ? '私钥' : '公钥对应的私钥') + '对消息做的 SM2 签名：r、s 两个 32 字节的整数'
      + (m.der ? '按 DER 写' : '接在一起') + '，写成' + (shape.enc === 'base64' || shape.enc === 'base64url' ? ' Base64' : '十六进制')
      + '。签名里有随机数，同样的消息每次签出来都不同，所以不重算比对，用公钥验签'));
    // 2026-12-07 用户（截图：SM2 签名的几行）：消息、私钥、公钥、用户 ID 放进一个框（和 AES 的密钥框一样），消息怎么拼成的写在框下面
    const msgArg = c.args[m.msg];
    const keyArg = c.args[m.key];
    const ps: { row: ParamRow; formula: string | null; notes: HTMLElement[] }[] = [];
    if (msgArg) { const p = await explainCallParam('消息', msgArg, m.msgAs === 'utf8' ? undefined : m.msgAs, atoms, alive, c); if (!p) return null; ps.push(p); }
    if (keyArg) { const p = await explainCallParam(m.keyKind === 'private' ? '私钥' : '公钥', keyArg, undefined, atoms, alive, c); if (!p) return null; ps.push(p); }
    const extra: ParamRow[] = [];
    if (m.keyKind === 'private') extra.push({ k: '公钥', v: m.publicKey, m: m.publicKey.length / 2 + ' 个字节，十六进制 · 由私钥算出，验签用这个' });
    if (m.hash === 'za' && m.userId !== undefined) extra.push({ k: '用户 ID', v: m.userId, m: m.userId.length + ' 个字符 · 算 Z 值用的' + (m.userId === '1234567812345678' ? '（标准的默认值）' : '') });
    out.push(...paramsBlock(ps, extra));
    out.push(provEvidence('依据：' + when(c) + '页面调用了 ' + c.label + '，用记录到的' + (m.keyKind === 'private' ? '私钥算出公钥' : '公钥') + '，对记录到的消息按标准 SM2 验这个值，验签通过'
      + (returned && returned.id === c.seq ? '；它的返回值' + (returned.retAs === 'hex' ? '（十六进制写的）' : '') + '换成' + (returned.output ?? '') + '就是这个值' : '')
      + '——消息、密钥、算法有一样不对都验不过'));
    shownMarks = [...(msgArg ? [{ what: '消息', verb: '拼成', value: msgArg }] : []), ...(keyArg ? [{ what: m.keyKind === 'private' ? '私钥' : '公钥', verb: '给出', value: keyArg }] : [])];
    produced = c.kind === 'traced' || c.kind === 'named' || c.kind === 'shape';
    res.settled = true;
    res.located = true;
  } else if (recomputed) {
    const c = byId.get(recomputed.id)!;
    shown = c;
    const name = (recomputed.hmac ? 'HMAC-' : '') + recomputed.kind;
    out.push(provHead('ok', '加密方式', name + (recomputed.changes ? '（不是标准的：常量改过，改的地方见下面）' : '（标准的）')));
    const detailAt = out.length;
    out.push(provLine(recomputed.changes ? 'info arith-equation' : 'info', '这个值 = ' + formula(recomputed, c)));
    if (!(await inputs(recomputed, c))) return null;
    if (recomputed.changes) groupAlgorithmDetails(out, detailAt, '自定义摘要');
    out.push(provEvidence('依据：' + when(c) + '页面调用了 ' + c.label + '，拿当时记录到的参数在本地' + (recomputed.changes ? '按改过的常量' : '按标准实现') + '重算，' + (recomputed.slice ? '结果里取出来的一段与这个值一个字符不差' : '结果与这个值一个字符不差')));
    shownMarks = marksOf(recomputed, c);
    res.settled = true;
  } else if (rsa && rsaCall) {
    // 加密位置：模幂是库的最里面一层，调用栈上第一个不在库里的帧就是业务代码里调用加密的那一处
    shown = rsaCall;
    // 2026-12-08 birdreport：JSEncrypt 和调用它的 beforeSend 写在同一个脚本里，只按「第一个不在库那个脚本里的帧」标到了 jQuery 的 ajax。
    // 外面一层层也返回这个值的加密函数（RSAKey.encryptLong、JSEncrypt.encryptLong）是库里的几层，加密位置在它们外面那一帧（和别的加密一样，见 libraryLayers）
    through = libraryLayers(rsaCall, returnedAll.filter((x) => x.c !== rsaCall && mayNest(rsaCall, x.c)).map((x) => x.c).sort((a, b) => (b.in ?? 0) - (a.in ?? 0)));
    const l = await rsaLines(rsa, rsaCall, r, when(rsaCall), alive);
    if (!l) return null;
    out.push(...l);
    res.settled = rsa.padding.kind !== 'unknown';
    if (rsa.padding.kind === 'pkcs1-enc' && rsa.e.length <= 16 && rsa.text !== null && !rsa.reversed) await noteRsaCalls(r, f, rsa, bigCalls, recTexts);
    if (!alive()) return null;
    res.located = true;
    if (!res.settled) res.note = 'RSA 的模幂核对上了，填充对不上已知的几种';
  } else if (returned && byId.get(returned.id)?.kind === 'wasm') {
    // 2026-12-06 spa14：WASM 导出函数的返回值。加密位置是调用它的那一行（调用栈第 1 帧），算法看函数体
    const c = byId.get(returned.id)!;
    shown = c;
    placeAt = out.length;
    out.push(provHead('ok', '加密位置', c.label));
    const w = await wasmVerdictLines(c, v, r, f, alive);
    if (!w) return null;
    // 2026-12-08 用户：「加密方式要写在加密位置的前面」：函数体核对出了加密方式的，加密方式、算式、参数这几行挪到加密位置前面
    if (w.settled) { out.splice(placeAt, 0, ...w.lines); placeAt += w.lines.length; } else out.push(...w.lines);
    res.settled = w.settled;
    res.located = true;
    if (!w.settled) res.note = w.note;
  } else if (returned) {
    const c = byId.get(returned.id)!;
    shown = c;
    // 标题先写函数占着位置：调用栈看完之后换成标出来的那一帧
    placeAt = out.length;
    out.push(provHead('ok', '加密位置', c.label));
    out.push(provEvidence('依据：' + when(c) + (c.frames.length > 1 ? '页面从这一处调用了 ' : '页面调用了 ') + c.label + '，'
      + (returned.how === 'returned' ? '它的返回值就是这个值'
        // 整段请求体是二进制：它返回的字节原样发了出去
        : returned.how === 'returned-bytes' && returned.output === BINARY_OUTPUT ? '它返回的字节原样就是这段请求体'
        : returned.how === 'returned-bytes' && returned.retAs === 'raw' ? '它返回的是一串原始字节（每个字符一个字节），写成' + (/^[A-Za-z]/.test(returned.output ?? '') ? ' ' : '') + returned.output + '就是这个值'
        : returned.how === 'returned-bytes' && returned.retAs ? '它返回的是' + (returned.retAs === 'hex' ? '十六进制' : ' Base64 ') + '写的字节，换成' + (/^[A-Za-z]/.test(returned.output ?? '') ? ' ' : '') + returned.output + '就是这个值'
        : returned.how === 'returned-bytes' ? '它返回的字节写成' + (/^[A-Za-z]/.test(returned.output ?? '') ? ' ' : '') + returned.output + '就是这个值' : '这个值是它的返回值里的一段')));
    // 加密函数：记录到的参数当密钥，在本地按标准算法解开了，算法也就确定了
    const sources: SecretSource[] = c.args.filter((a) => (a.s ?? a.h ?? '').length <= 4096).map((a) => (a.s !== undefined ? { from: '记录到的变量 ' + a.name, text: a.s, near: true } : { from: '记录到的变量 ' + a.name, bytes: (a.h!.match(/../g) ?? []).map((x) => parseInt(x, 16)), near: true }));
    const shape = valueShape(v);
    if (c.what === 'cipher' && sources.length && shape.bytes && shape.bytes.length >= 8) {
      const cr = await localTry<CipherResult>({ job: 'cipher', value: v, sources, maxMs: 1500 }, 'field', '加密方式核对：用记录到的参数解密出错');
      if (!alive()) return null;
      if (cr?.hit) {
        const h = cr.hit;
        const m: HTMLElement[] = [provHead('ok', '加密方式', cipherName(h) + (h.padding && h.padding !== 'None' ? '，填充 ' + (h.padding === 'Zero' ? '补 0' : h.padding) : ''))];
        const det = hitDetails(h);
        if (!(await withParamOrigins(h, det, r, f.where + ' ' + f.path, alive, f))) return null;
        m.push(...det);
        if (h.text !== null) { m.push(provHead('info', '解开后的明文', '')); m.push(bodyBlock(h.text, { plain: true })); }
        // 2026-12-08 用户：「加密方式要写在加密位置的前面」：加密方式、密钥、解开后的明文这几行挪到加密位置前面
        out.splice(placeAt, 0, ...m);
        placeAt += m.length;
        res.settled = true;
      }
    }
    res.located = true;
    produced = c.kind === 'traced' || c.kind === 'named' || c.kind === 'shape';
    through = libraryLayers(c, outer);
    // 外面几层也返回这个值：传给它们的值（明文常常在外面一层手里）
    for (const o of outer.slice(0, 3)) {
      const own = o.args.filter((a) => a.frame === 0 && !a.local && a.s !== undefined && a.s.length >= 4).slice(0, 3);
      const fr = o.frames[0];
      const texts: string[] = [];
      for (const a of own) {
        const parts = (await localTry<TextPart[]>({ job: 'explain-text', text: a.s!, atoms: atoms.filter((x) => x.kind !== 'salt').map((x) => ({ label: x.label, text: x.text })) }, 'field', '加密方式核对：拆参数出错')) ?? [{ text: a.s! }];
        if (!alive()) return null;
        texts.push(a.name + ' = ' + quoteShort(a.s!) + (parts.some((x) => x.label) ? '（= ' + parts.map((x) => x.label ?? quoteShort(x.text)).join(' + ') + '）' : ''));
      }
      out.push(provLink('info', '往外一层：' + o.label + ' 也返回这个值（上面那次调用是在它执行期间发生的，点这里定位）' + (texts.length ? '；传给它的值' + (own.some((a) => a.held) ? '（对象的内容是返回时读的）' : '') + '：' + texts.join('，') + (o.partial ? '（' + o.partial + '）' : '') : ''),
        '在代码里定位这个函数', () => { if (fr) void jumpToFunction({ scriptId: fr.scriptId, lineNumber: fr.lineNumber, columnNumber: fr.columnNumber }, true).then((why) => { if (why) setStatus('定位：' + why); }); }));
    }
    // SM2 的密文：算法只看值就定了（结论在上面），这里只差 C3、C2 的先后和明文——不写「重算不出」「传给它的值」
    if (!res.settled && sm2c) res.note = sm2Note;
    else if (!res.settled) {
      // 重算用的是每一次调用的参数：这次调用自己的没有记全的写原因，别的写有几次
      const others = missed + new Set([...before, ...outer].filter((x) => x.partial && x.ret && returnedAll.some((y) => y.c === x))).size;
      const lack = c.partial ? '（' + c.partial + '，不能靠这个说算法不标准）' : others ? '（记录到的调用里有 ' + others + ' 次的参数没有记全，不能靠这个说算法不标准）' : '';
      res.note = (produced ? c.label + ' 不是认出的标准算法入口；' : '') + '拿这次调用的参数按标准的' + (search?.kinds.length ? ' ' + search.kinds.join('、') + '（连同 HMAC）' : '摘要') + '重算不出这个值' + (c.what === 'cipher' ? '，当密文用这些参数当密钥也解不开' : '')
        + (lack ? lack : produced ? '：算法是页面自己写的，或在标准算法外面又处理过（它的代码见下面「加密位置」里标着「算出这个值的函数」的那一行）' : '');
      // 过程从最外面那个也返回这个值的函数写起（往里追之后，最里面返回这个值的常常只是把几段接起来的那个函数）
      const procTop = outer.length ? outer[outer.length - 1] : c;
      if (produced) { try { res.process = await processLines(procTop, alive); if (!alive()) return null; } catch (e: any) { rtLog('warn', '写加密过程出错：' + String(e?.message ?? e)); } }
      if (res.process?.length) res.note = procTop.label + ' 不是认出的标准算法入口，拿记录到的参数按标准的' + (search?.kinds.length ? ' ' + search.kinds.join('、') + '（连同 HMAC）' : '摘要') + '重算不出这个值' + (c.what === 'cipher' || procTop.what === 'cipher' ? '，当密文用这些参数当密钥也解不开' : '') + (lack || '：叫不出它是哪种算法') + '。它这次是怎么算的，见下面的加密过程';
      // 2026-12-07 93（本地复现易盾的 fp）：返回这个值的函数这次只是读出存着的值（getFp 先读本地存储）：值和刷新前一样，时间戳也没变
      if (keptFromBefore(r, f)) res.note += '。这次的值和刷新前一样，这次调用可能只是读出存着的值，没有重算：' + recomputeHint(r, f);
      const st = traceStatusLine(c);
      // 有过程时：结论（这个值最早是从哪个函数里出来的）照写；「再发一次请求接着追」不写了，过程里哪一步还没追进去，那一步自己写着
      if (st && (!res.process?.length || /最早是从这个函数里出来的/.test(st.textContent ?? ''))) out.push(st);
      // 传给它的值（明文）：只列它自己这一帧的；与请求里的值相同的写出来
      const own = c.args.filter((a) => a.frame === 0 && !a.local);
      const list = (own.length || c.args.some((a) => a.local) ? own : c.args).slice(0, 6);
      // 返回时才读到的：它自己的变量、可能重新赋值过的参数另外列（见 CallRecordValue.local）；和返回值一样的不写
      const vars = c.args.filter((a) => a.local && !(a.s !== undefined ? a.s === c.ret?.s : a.h === c.ret?.h)).slice(0, Math.max(0, 6 - list.length));
      // 2026-12-16：它自己的一个也没记下时，列的是调用它的那几层里的变量，不说成传给它的，也不拿它们定加密位置
      const passed = c.partial && !own.length ? '变量 ' : '参数 ';
      out.push(provLine('info', list.length && passed === '变量 ' ? '这次调用传给它的值没有记到（' + c.partial + '）。调用它的那几层里的变量（' + list.length + ' 个）：' : list.length ? '这次调用传给它的值（' + list.length + ' 个' + (list.some((a) => a.held) ? '；对象的内容是返回时读的' : '') + (c.partial ? '；' + c.partial : '') + '）：' : c.partial ? '这次调用传给它的值没有记到（' + c.partial + '）' : '这次调用没有读到传给它的字符串或字节（参数是对象、数字，或没有参数）'));
      for (const a of [...list, ...vars]) {
        const word = a.local === 'own' ? '变量 ' : a.local ? '参数 ' : passed;
        if (a === vars[0]) out.push(provLine('info', vars.some((x) => x.local === 'changed') ? '它返回时的值（' + vars.length + ' 个；参数在函数里可能改过）：' : '它返回时的变量（' + vars.length + ' 个）：'));
        if (a.s !== undefined && a.s.length >= 4) {
          const l = await explainCallValue(word + a.name, a, undefined, atoms, alive, c);
          if (!l) return null;
          out.push(...l);
          if (word === '参数 ' && a.s.length >= 8 && shownMarks.length < 3) shownMarks.push({ what: '参数 ' + a.name + ' ', verb: '给出', value: a });
        } else {
          out.push(provLine('info', word + a.name + (a.frame > 0 ? '（往上第 ' + frameNo(c.frames, a.frame) + ' 帧）' : '') + (a.h !== undefined ? '（' + a.h.length / 2 + ' 个字节，十六进制）' : '（' + (a.s ?? '').length + ' 个字符）') + '：'));
          out.push(bodyBlock(a.h ?? a.s ?? '', a.h !== undefined ? { encoded: true } : { plain: true }));
        }
      }
    }
  } else if (sm2c) res.note = sm2Note;
  else {
    const n = before.length;
    // 往里追的起点是不是这个字段（请求头的名字不分大小写）
    const seedIsThis = !!callRec.seedField && callRec.seedField.toLowerCase() === (f.where === 'header' ? f.path.toLowerCase() : f.path.toLowerCase());
    const carried = carriedOverText(r, f);
    // 参数记全了、返回值没有记到的：可能就是算它的那一次
    const unseen = before.filter((c) => !c.partial && returnUnseen(c));
    res.note = '记录到 ' + cryptoCalls.length + ' 次加密调用（发这次请求之前的 ' + n + ' 次' + (gaps ? '，其中 ' + gaps + ' 次的参数没有记全，也没有记到返回值' : '') + (unseen.length ? (gaps ? '，另有 ' : '，其中 ') + unseen.length + ' 次没有记到返回值' : '') + '）：' + (gaps || unseen.length ? '记到的返回值里没有这个值' : '没有哪一次的返回值是这个值') + (search?.kinds.length ? '，拿它们的参数按标准的 ' + search.kinds.join('、') + '（连同 HMAC）重算也算不出' : '')
      + (search?.timedOut ? '（调用太多，没对完）' : '') + (callRec.startedAt > r.time ? (sameThroughLoad(r, f) ? '。这次请求是开始记录之前发的：' + recomputeHint(r, f) : '。这次请求是开始记录之前发的：让页面再发一次，点新的那一次请求')
        : !callRec.active && callRec.stoppedAt && r.time > callRec.stoppedAt ? '。这次请求是停止记录之后发的，算它的那几次调用没有记录：点记录期间发的那一次请求，或点「再记录」后让页面再发一次'
        : keptFromBefore(r, f) ? '。' + recomputeHint(r, f)
        : carried ? '。' + carried
        : (gaps ? '。参数没有记全的' + (unseen.length ? '、没有记到返回值的（' + unseenLabels(unseen) + '）' : '') + '可能就是算它的那一次，不能靠重算不出说算法不标准；也可能算出来之后又处理过，或者算它的函数没有记录'
          : unseen.length ? '。没有记到返回值的可能就是算它的那一次（' + unseenLabels(unseen) + '）；也可能算出来之后又处理过，或者算它的函数没有记录' : '。算它的函数不在记录着的函数里（名字被压缩了、算法是页面自己写的），或者算出来之后又处理过')
          + (callRec.seeds && seedIsThis ? '；正在从写「' + callRec.seedField + '」的函数往里追（已追到 ' + recPoints.filter((m) => m.kind === 'traced' && m.depth >= 1 && m.ok).length + ' 个函数）：每发一次请求追深一层，' + (sameThroughLoad(r, f) ? recomputeHint(r, f) : '让页面再发一次，再点新请求里的这个字段')
            // 2026-12-08 birdreport：点的是 x-captcha-ticket，记录是从写 sign 的函数开始追的，原来照样说「正在从写「sign」的函数往里追」
            : callRec.seeds ? '；这次记录是从写「' + callRec.seedField + '」的函数往里追的，追不到这个字段' + (callRec.active ? '：要从这个字段追，先点「停止记录」，再点这个字段下面的「记录加密调用」' : '：点「再记录」会从这个字段的写入位置所在的函数往里追')
            : callRec.active ? '' : '；点「再记录」会从这个字段的写入位置所在的函数往里追'));
  }
  if (shown) {
    res.frames = shown.frames.map((x) => ({ scriptId: x.scriptId, lineNumber: x.lineNumber, columnNumber: x.columnNumber }));
    // 库里一层层传出来的：调用栈按认出的加密函数写（加密函数、加密库里的外层、这里调用了加密），不写「算出这个值的函数」
    // 2026-12-18 a0 复核 lark：库里调用它的那几层（encryptedString 调用 BarrettMu_powMod）原来写「加密函数内部」，读起来像在它里面，改成「加密库里的外层」
    const st = await callStackRows(shown, shownMarks, alive, produced && !through, '加密', 'field', through);
    if (!st) return null;
    // 2026-12-18 用户（截图圈出调用栈上面的「加密位置：…」）：「所有网站都不要这句话，我自己会点击下面的栈的」。调用栈里标绿的那一行就是位置，上面不再写；
    // 占着位置的标题留着、不显示（后面按 placeAt 往它前面插加密方式那几行）。调用栈里没有标出来的才写（同解密位置，见 decryptPlaceLines）
    if (st.place && placeAt >= 0) out[placeAt].style.display = 'none';
    // 没有标题的（只有一帧）：这一段从调用栈的第一行起
    if (placeAt < 0 && st.rows.length) placeAt = out.length;
    res.rowsAt = out.length;
    out.push(...st.rows);
  }
  if (placeAt >= 0) res.placeAt = placeAt;
  // 字段的名字也是算出来的（一串十六进制）：同样拿记录到的调用去对
  if (/^[0-9a-f]{16,}$/i.test(f.field) && !/[.[]/.test(f.path)) {
    const ns = await localTry<CallSearch>({ job: 'match-calls', value: f.field, calls, findings, maxMs: 2500, slice: true }, 'field', '加密方式核对：对字段的名字出错');
    if (!alive()) return null;
    const m = ns?.matches.find((x) => x.how === 'recomputed');
    const c = m ? byId.get(m.id) : undefined;
    if (m && c) {
      res.nameComputed = true;
      out.push(provLine('ok', '这个字段的名字「' + f.field + '」也是算出来的：' + formula(m, c) + '（' + when(c) + '的另一次调用，同样在本地重算核对过）'));
      if (!(await inputs(m, c))) return null;
      if (c !== shown) { const st = await callStackRows(c, marksOf(m, c), alive); if (!st) return null; out.push(...st.rows); }
    }
  }
  return res;
}
/** 各个脚本原文里换过顺序的 Base64 字母表（value-envelope.ts 的 base64Tables）：按脚本记着，源码换了重找。11 MB 的脚本找一遍十几毫秒 */
const base64TablesOf = new WeakMap<Script, { len: number; tables: { table: string; at: number }[] }>();
function scriptBase64Tables(): { sc: Script; table: string; at: number }[] {
  const out: { sc: Script; table: string; at: number }[] = [];
  for (const sc of scripts) {
    let c = base64TablesOf.get(sc);
    if (!c || c.len !== sc.source.length) { c = { len: sc.source.length, tables: base64Tables(sc.source) }; base64TablesOf.set(sc, c); }
    for (const x of c.tables) if (!out.some((y) => y.table === x.table)) out.push({ sc, table: x.table, at: x.at });
  }
  return out;
}
/**
 * 2026-12-07 用户（请求页四站实测）：值是「前缀 + Base64 包着的 JSON」（字母表可能是脚本里换过顺序的）时，整个值重算不出来，面板只写了「不确定」。
 * 把这一层拆开：前缀、用的哪张字母表（脚本里的点了定位）、里面每个字段的值和样子。只是解码，里面的字段怎么算的不在这里说
 */
export function envelopeLines(value: string, near: number): HTMLElement[] {
  if (isBinaryString(value) || valueShape(value).jwt) return [];
  let env = openEnvelope(value);
  let at: { sc: Script; table: string; at: number } | null = null;
  // 标准的两种字母表解不开、去掉前缀后又全是 Base64 的字符：再试脚本里换过顺序的字母表
  if (!env && couldBeEnvelope(value)) {
    const found = scriptBase64Tables();
    if (found.length) env = openEnvelope(value, found.map((x) => x.table));
    at = env?.table ? found.find((x) => x.table === env!.table) ?? null : null;
  }
  if (!env) return [];
  const how = env.alphabet === 'standard' ? 'Base64' : env.alphabet === 'url' ? 'Base64（URL 写法）' : 'Base64（字母表换过顺序）';
  const total = env.fields.length + env.more;
  const out: HTMLElement[] = [provHead('info', '值的结构', (env.prefix ? '「' + env.prefix + '」后面是 ' : '整个值是 ') + how + ' 包着的一段 JSON，里面 ' + total + ' 个字段' + (env.more ? '（下面列前 ' + env.fields.length + ' 个）' : ''))];
  out[0].dataset.role = 'envelope';
  if (at) {
    const spot = codeSpot(at.sc, at.sc.source, at.at, false);
    out.push(provLink('info', '字母表 "' + at.table + '" 写在 ' + spot.text + '（点这里定位）', '在代码里定位这张字母表', spot.jump));
  }
  // 一个字段一行：名字、值（长的只留开头）、样子。字符串写成带引号的，和别的参数框一个排法
  const cut = (t: string): string => (t.length > 120 ? t.slice(0, 120) + '…' : t);
  out.push(paramBox(env.fields.map((x) => x.path + '：' + (x.type === 'string' ? JSON.stringify(cut(x.value)) : x.value) + '——' + envelopeFieldShape(x, near))));
  return out;
}
