/**
 * 请求详情的「返回内容」
 */
import { functionInView, mapRange } from '../../../core/pos-map.js';
import { requestLabel } from '../../../core/semantic-names.js';
import { classifyPayload, readablePlain, sha256Hex } from '../../../core/response-decode.js';
import { bytesString, base64ToBytes, hexDump, knownBinaryFormat, utf8TextOf, binaryFacts } from '../../../core/binary-payload.js';
import { cipherName, encodingFacts, decodeOnly, type SecretSource } from '../../../core/cipher-search.js';
import { type CipherResult } from '../../../core/local-analysis.js';
import { nodeDecryptCode, type ExportKeyLayer, type DecryptExportContext } from '../../../core/cipher-export.js';
import type { NetworkRequestInfo } from '../../debugger/types.js';
import type { Script } from './types.js';
import { errText, labelInText, shortUrl } from './text.js';
import { rtLog, setStatus } from './log.js';
import { session } from './session.js';
import { bodyBlock } from './body-block.js';
import { scripts } from './script-store.js';
import { pauseSnaps } from './semantic-store.js';
import { provEvidence, provHead, provLine, reqSection, whyUnsure } from './detail-lines.js';
import { dropLocalJobs, localJob, localTry } from './local-worker.js';
import { restoredPosOf } from './selection.js';
import { pairsOf } from './view-spots.js';
import { type CandHit, type LocalDecrypt, candHitHint, decryptArgs, plainTextOf, respDone } from './decrypt-sites.js';
import { refreshRestoredView } from './restored-view.js';
import { callRec, cryptoCalls } from './recording-store.js';
import { type DecryptCall, type RecordedKeyHit, keyLayerLines, keyOrigin, keySiteUses, keyTester, localDecrypt, recordedKeyDecrypt } from './decrypt-local.js';
import { frameScriptOffset } from './field-origin.js';
import { requests } from './requests.js';
import { exportFunctionAt, showExport, tryDecryptCands } from './function-export.js';
import { codePlaceRows } from './code-links.js';
import { noteDecrypt } from './analysis-store.js';
import { withParamOrigins } from './value-origin.js';
import { decryptCandsIn, decryptPlaceLines, findDecryptCall, keyPlaceLines, keyUseRows, localHitLines, respWorld, staticDecryptPlace } from './decrypt-lines.js';
import { callRecBar, callRecBarEl, recordHintLine } from './call-recording.js';

let respSeq = 0;

// ── 2026-12-05 解密位置：和加密字段的「加密位置」一样，一行一处、点了定位 ──
// 用户（swguancha 的返回内容）：「响应这里，如果响应是加密的，也要写解密位置与加密字段那里一样」；
// 老师给的解密位置是两层：f（里面调用 AES.decrypt）和 d（var e = f(t.data)）。
// 这里没有记录到这次调用，写的是脚本里写着的调用关系（call-chain.ts）：解密调用所在的函数、调用它的地方、再往外；
// 有几处调用的都列出来，这次经过的是哪一处照实说看不出来
export function renderResponseSection(r: NetworkRequestInfo): HTMLElement {
  const { box, body } = reqSection('返回内容', '原始返回内容；加密的先用脚本里、解密函数闭包里找到的密钥在本地按标准算法解，解不出再在页面里找解密函数解一次');
  box.classList.add('req-resp');
  const out = document.createElement('div');
  out.className = 'req-prov';
  body.appendChild(out);
  // 文档请求的响应体就是页面 HTML，页面可能已导航、浏览器未必还给；不向浏览器读取，导出这一轮时已保存为 HTML 文件
  if (r.type === 'Document') {
    out.appendChild(provLine('info', '文档请求的正文就是页面 HTML：不向浏览器读取响应体，导出这一轮时已随这一轮保存为 HTML 文件'));
    return box;
  }
  void showResponse(r, out);
  return box;
}
/** 返回内容是加密的：这条请求的详情里要有「记录加密调用」那一行（「加密字段」那一节里一直有；这里是兜底），补在这一节里 */
function ensureRecBar(out: HTMLElement): void {
  // 等这条请求的详情放到页面上再看：正在画的时候，上一条请求的那一行还在页面上
  setTimeout(() => { if (out.isConnected && !(callRecBar && callRecBar.isConnected)) out.before(callRecBarEl()); }, 0);
}
/**
 * 2026-12-06 用户（国家医保局 fuwu.nhsa.gov.cn 的 queryFixedHospital）：「这个案例的响应也是加密的，插件解不出来，改进」。
 * 分析返回内容的某一步抛了错没人接时，这一节一直停在最后那行「正在…」（实测停在「正在沙箱里解…」，7 分钟没动）。
 * 出错时把那一行换成出错的原因（已经写出来的照旧），记录加密调用的入口照样给
 */
export async function showResponse(r: NetworkRequestInfo, out: HTMLElement): Promise<void> {
  const mine = respSeq + 1;
  try { await showResponseIn(r, out); } catch (e) {
    if (respSeq !== mine) return;
    rtLog('warn', '返回内容：分析出错：' + errText(e));
    // 进度那一行下面可能还有「点这里开始记录」那一行：按文字找进度那一行
    for (const el of Array.from(out.children)) if (/^正在(?!记录)/.test(el.textContent ?? '')) el.remove();
    out.append(provLine('warn', '分析返回内容时出错，没做完：' + errText(e)));
    ensureRecBar(out);
  }
}
async function showResponseIn(r: NetworkRequestInfo, out: HTMLElement): Promise<void> {
  const seq = ++respSeq;
  // 上一个请求还在算的不要了（Worker 空出来给这一个）
  dropLocalJobs('resp');
  const doneKey = r.requestId + '\n' + r.url;
  // 请求列表清空过：留着的结果对应的请求已经不在了，放掉
  for (const [k, d] of respDone) if (!requests.includes(d.r)) respDone.delete(k);
  const done = respDone.get(doneKey);
  if (done && (done.final || done.world === respWorld(r))) { out.replaceChildren(...done.lines); if (done.enc) ensureRecBar(out); return; }
  if (!session.manualPanel) { out.replaceChildren(provLine('warn', '没有连接调试器')); return; }
  out.replaceChildren(provLine('info', '正在读取返回内容…'));
  let got = await session.manualPanel.responseBody(r.requestId, r.url);
  if (seq !== respSeq) return;
  // 刚发出的请求还没收完时读不到（真实站点上点得快就会遇到）：等一等自己再读，不用再点一次；老的请求读不到就是读不到，不等
  for (const wait of [800, 1500, 2500, 3500]) {
    if (!('error' in got) || !/No data found|No resource with given identifier/i.test(got.error) || Date.now() - r.time > 60_000) break;
    out.replaceChildren(provLine('info', '正在等返回内容（请求还没收完）…'));
    await new Promise<void>((res) => setTimeout(res, wait));
    if (seq !== respSeq) return;
    got = await session.manualPanel.responseBody(r.requestId, r.url);
    if (seq !== respSeq) return;
  }
  if ('error' in got) { out.replaceChildren(provLine('warn', '读不到返回内容：' + got.error.split('\n')[0].slice(0, 160) + '（请求还没完成；XHR 要等处理函数执行完浏览器才交出，停在处理函数里时继续执行后再看；或者浏览器已经丢掉了较早的返回内容）')); return; }
  const lines: HTMLElement[] = [];
  /** 认出了加密的部分（不只是编码） */
  let enc = false;
  /** 这次的结果：显示出来并留着 */
  const finish = (final: boolean, ...extra: HTMLElement[]): void => {
    const all = [...lines, ...extra];
    out.replaceChildren(...all);
    respDone.delete(doneKey);
    if (respDone.size >= 20) respDone.delete(respDone.keys().next().value as string);
    respDone.set(doneKey, { r, lines: all, final, world: respWorld(r), enc });
  };
  // 2026-12-05 ccprec（honsanCloudAct）：返回内容是二进制密文（开头是 "HS_CRYPT_V3"），调试协议给的是 Base64。
  // 原来二进制一律写成「图片、压缩包、protobuf 等，不在这里解」。现在：认得出的文件格式（图片、字体、压缩包……）不解；
  // 能按 UTF-8 读通的当文本；其余的当二进制密文（每个字节写成一个字符），和文本的密文一样找页面里解它的函数
  let body = got.body;
  let bin: Uint8Array | null = null;
  let fmt: string | null = null;
  if (got.base64Encoded) {
    bin = base64ToBytes(got.body);
    fmt = bin ? knownBinaryFormat(bin, r.mimeType ?? '') : null;
    const text = bin && !fmt ? utf8TextOf(bin) : null;
    if (text !== null) { body = text; bin = null; }
  }
  const sha = await sha256Hex(bin ?? body);
  if (seq !== respSeq) return;
  lines.push(provLine('info', [r.status ? '状态 ' + r.status : '', r.mimeType || '', (bin ? '二进制 ' + bin.length + ' 个字节' : body.length + ' 个字符') + (got.truncated ? '（只取了前 2 MB）' : ''), 'SHA-256 ' + sha.slice(0, 16) + '…'].filter(Boolean).join(' · ')));
  if (got.via) lines.push(provLine('info', '返回内容：' + got.via));
  if (got.base64Encoded && !bin && body === got.body) { lines.push(provLine('warn', '二进制内容，调试器给的 Base64 解不开')); finish(true); return; }
  if (fmt) { lines.push(provLine('info', '二进制内容：' + fmt + '，不是密文，不在这里解')); finish(true); return; }
  let info: ReturnType<typeof classifyPayload>;
  if (bin) {
    lines.push(bodyBlock(hexDump(bin), { encoded: true }));
    info = { kind: 'encoded', encoded: [{ path: '(正文)', value: bytesString(bin), guess: '二进制' }] };
    // 只写看得出来的事实（多少字节、开头的格式标记），不由此猜算法
    lines.push(provLine('warn', '看起来加密过：' + binaryFacts(bin)));
  } else {
    info = classifyPayload(body);
    if (info.kind !== 'empty') lines.push(bodyBlock(body, { encoded: info.kind === 'encoded' }));
    if (info.encoded.length === 0) {
      lines.push(provLine('info', info.kind === 'json' ? '是普通 JSON，没有看起来加密的字段' : info.kind === 'empty' ? '返回内容是空的' : '是普通文本'));
      finish(true);
      return;
    }
    // 只写看得出来的事实（怎么编码的、解码后多少字节），不按长度猜算法：算法要解出来了才算数
    lines.push(provLine('warn', '看起来加密或编码过的部分：' + info.encoded.slice(0, 4).map((e) => e.path + '（' + encodingFacts(e.value) + '）').join('；')));
  }
  out.replaceChildren(...lines, provLine('info', '正在找页面里的解密函数…'));
  // 解密函数的候选：调用栈上的脚本 + 当前选中的脚本，在还原后代码里找（混淆的名字已经解码）
  const near: Script[] = [];
  for (const fr of r.frames) { const at = frameScriptOffset(fr); if (at && !near.includes(at.sc)) near.push(at.sc); }
  if (session.activeScript && !near.includes(session.activeScript)) near.push(session.activeScript);
  const others = scripts.filter((s) => !near.includes(s) && s.source.length <= 3_000_000);
  // 对最长的那一段解
  const value = info.encoded[0].value;
  // 断点时页面算出的明文与解出来的配对
  const pairLines = (plain: string, json: unknown, note: string): { lines: HTMLElement[]; paired: string | null } => {
    const res: HTMLElement[] = [];
    let paired: string | null = null;
    for (const snap of pauseSnaps) {
      const sc = scripts.find((x) => x.url === snap.url);
      for (const v of snap.values) {
        const same = v.fields && json && typeof json === 'object' && !Array.isArray(json)
          ? Object.keys(v.fields).length >= 2 && Object.entries(v.fields).every(([k, x]) => String((json as any)[k]) === x)
          : !v.truncated && v.value === plain;
        if (!same) continue;
        const ln = sc && v.declStart >= 0 ? sc.source.slice(0, v.declStart).split('\n').length : 0;
        res.push(provLine('ok', '断点时变量 ' + v.name + '（' + shortUrl(snap.url) + (ln ? ' 第 ' + ln + ' 行声明' : '') + '）的值就是这段明文' + note));
        if (!paired && !v.fields) paired = '断点时变量 ' + v.name;
      }
    }
    return { lines: res, paired };
  };
  // ① 不在页面里执行解密：脚本里、解密函数闭包里找到的密钥，在本地按标准算法解
  const localSeen = new Set<string>();
  // 2026-12-06 nhsa：记录之前在页面里找解密函数要很久，找不到的最后才写「点这里开始记录」。认出是加密的之后，记录的入口就放在进度那一行下面
  let hint: { el: HTMLElement; active: boolean } | null = null;
  const progress = (text: string): void => {
    if (seq !== respSeq) return;
    if (enc && !rec && (!hint || hint.active !== callRec.active)) hint = { el: recordHintLine(), active: callRec.active };
    out.replaceChildren(...lines, provLine('info', text), ...(enc && !rec && hint ? [hint.el] : []));
  };
  const alive = (): boolean => seq === respSeq;
  /** 返回内容里别的加密的部分（剑鱼标讯的 secretKey） */
  const rest = info.encoded.slice(1).map((e) => e.value);
  /** 记录到了解这段密文的那次调用：解密位置用它的调用栈（确定的），不用按脚本里的调用关系找 */
  let rec: DecryptCall | null = null;
  const recPlace = async (): Promise<HTMLElement[] | null> => (rec ? decryptPlaceLines(rec, r, '解密位置', '这次解密调用的调用栈', alive) : []);
  /** 密钥是记录到的某次调用算出来的（recordedKeyDecrypt） */
  let recKey: RecordedKeyHit | null = null;
  const showLocal = async (local: LocalDecrypt): Promise<void> => {
    const h = local.hit!;
    // 密钥是记录到的某次调用刚算出来的：写明是哪一次（后面据此说明返回内容里另一个加密的部分）
    if (!recKey && cryptoCalls.length) {
      recKey = keyOrigin(h, r);
      if (recKey && !/返回值$/.test(h.key.source.from)) h.key.source.from += '，它就是' + labelInText(recKey.row.label) + '这次的返回值';
    }
    progress('解出来了（' + cipherName(h) + '），正在按调用关系找解密位置…');
    const part = info.encoded[0].path, isKey = keyTester(h);
    const call = await findDecryptCall(value, r, { others: rest, isKey, plain: h.text }, alive);
    if (!alive()) return;
    // 解开就是上面那把密钥的那一部分（另一层：RSA 密文里放着对称密钥）；同时留下结构化结果给导出代码用
    const layers = new Map<string, HTMLElement[]>();
    const keyLayers: ExportKeyLayer[] = [];
    for (const e of recKey ? info.encoded.slice(1, 4) : []) {
      const l = await keyLayerLines(e, recKey!, r, alive, part);
      if (!alive()) return;
      if (l) { layers.set(e.path, l.lines); if (l.layer) keyLayers.push(l.layer); }
    }
    // 2026-12-17 用户（剑鱼标讯）：密钥也是解密算出来的，两层的位置分开写；没有记录到解 data 的那次调用时，不拿算出密钥的那一处顶替
    const unlocked = !!recKey && recKey.role === 'ret' && (recKey.row.what === 'decipher' || recKey.row.what === 'modpow' || layers.size > 0);
    const key = recKey && (unlocked || !call) ? await keyPlaceLines(recKey, r, isKey, unlocked, alive) : null;
    if (!alive()) return;
    // 没有记录到的：按代码找到的那一处解出来的是不是密钥
    const keySite = !call && local.site ? await keySiteUses(local.site, h.key.source.from, rest.length > 0, alive) : null;
    if (!alive() || keySite === undefined) return;
    const of = part === '(正文)' ? '返回内容' : part + ' ', name = key || keySite ? of + '解密位置' : '解密位置';
    const siteRows = (title: string): Promise<HTMLElement[] | null> => { const { u, site } = local.site!; return codePlaceRows(u, { start: site.start, end: site.end, fn: site.fn ? site.fn.label : '顶层' }, '解密', 'resp', alive, true, title); };
    let place = call ? await decryptPlaceLines(call, r, name, key ? '解密 ' + (part === '(正文)' ? '返回内容' : part) + ' 的调用栈' : '这次解密调用的调用栈', alive)
      : keySite ? (keySite.uses.length ? keyUseRows(local.site!.u, keySite.uses, name) : []) : local.site ? await siteRows(name) : [];
    if (place && !place.length && key) place = await staticDecryptPlace(recKey!.row, key.index, value, name, alive);
    if (!alive() || !place) return;
    // 密钥那一层：记录到的在前；没有记录到的，按代码找到的那一处
    const keyRows = key ? key.lines : keySite?.key ? await siteRows('密钥解密位置') : [];
    if (!alive() || !keyRows) return;
    const det = localHitLines(local, part, !place.length && !keySite);
    if (!(await withParamOrigins(h, det, r, '返回内容 ' + part, alive))) return;
    if ((key || keySite) && !place.length) place = [provLine('warn', name + '未确定'), provEvidence('没有记录到拿着这段密文的调用，从算出密钥的那一处往后，代码里也没看出把密钥交给了谁', { hide: true })];
    lines.push(...det, ...place);
    if (!call) lines.push(recordHintLine());
    if (key) lines.push(...[...layers.values()].flat());
    lines.push(...keyRows);
    // 密钥要从返回内容的另一处解出来的不记：换一次返回就解不开。别的密钥是不是固定的，导出时再看
    if (!keyLayers.length) noteDecrypt(r, part, value, h);
    if (h.text !== null) {
      lines.push(provHead('info', '明文', '', h.compressed ? { hint: '解密后还有一层 ' + h.compressed + ' 压缩，已经解压' } : {}));
      lines.push(bodyBlock(h.text, { plain: true }));
      let json: unknown;
      try { json = JSON.parse(h.text); } catch { json = undefined; }
      lines.push(...pairLines(h.text, json, '：本地解出的与页面一致').lines);
    } else {
      lines.push(provLine('info', '明文不是文本（' + (h.inflated ?? h.plain).length + ' 字节的二进制' + (h.compressed ? '，解密后还有一层 ' + h.compressed + ' 压缩，已经解压' : '') + '）：开头 ' + Array.from((h.inflated ?? h.plain).subarray(0, 24), (b) => b.toString(16).padStart(2, '0')).join(' ')));
    }
    // 其余加密的部分用同一把密钥解
    const again: SecretSource[] = [{ from: h.key.source.from, bytes: h.key.bytes, near: true }, ...(h.derived && h.key.source.text ? [{ from: h.key.source.from, text: h.key.source.text, near: true }] : []), ...(h.iv ? [{ from: h.iv.source.from, bytes: h.iv.bytes, near: true }] : [])];
    for (const e of info.encoded.slice(1, 4)) {
      // 这一部分解开就是上面那把密钥的：已经有说法了
      const layer = layers.get(e.path);
      if (layer) { if (!key) lines.push(...layer); continue; }
      const x = (await localTry<CipherResult>({ job: 'cipher', value: e.value, sources: again, maxMs: 500 }, 'resp', '返回数据解密：试密钥出错'))?.hit ?? null;
      if (seq !== respSeq) return;
      if (x && x.text !== null && cipherName(x) === cipherName(h)) { lines.push(provLine('ok', e.path + ' 用同一把密钥解出来（' + cipherName(x) + '）：')); lines.push(bodyBlock(x.text, { plain: true })); }
      else lines.push(provLine('warn', e.path + ' 用这把密钥解不出来：不确定它是怎么来的'));
    }
    const btn = document.createElement('button');
    btn.className = 'btn btn-sm';
    btn.textContent = '导出解密代码';
    btn.title = '导出一个能单独运行的 Node.js 文件（用 crypto-js，SM4 用 sm-crypto）：密文就写在代码里的 data，算法、密钥、IV 就是上面确定下来的这些，不依赖页面里的代码';
    btn.addEventListener('click', () => {
      const path = info.encoded[0].path;
      // 整份响应体是 JSON 时导出 decryptResponse(resp)：密钥从响应字段按已核对出的密钥链现场算，不再把最终密钥写死
      let respJson: unknown = undefined;
      try { respJson = JSON.parse(body); } catch { /* 不是 JSON：退回单段密文的导出 */ }
      const useResponse = respJson !== null && typeof respJson === 'object' && path !== '(正文)';
      const keySource = recKey ? '密钥出自记录到的' + labelInText(recKey.row.label) + '的返回值' : undefined;
      const keyNote = recKey && !keyLayers.length ? '记录到的密钥来源调用（' + recKey.row.label + '）没有核对出可导出的解密层' : undefined;
      const ctx: DecryptExportContext | undefined = useResponse
        ? { response: respJson, dataPath: path, keyLayers, ...(keySource ? { keySource } : {}), ...(keyNote ? { keyNote } : {}) }
        : undefined;
      const ex = nodeDecryptCode(h, requestLabel({ method: r.method, url: r.url }) + ' 的返回内容' + (path === '(正文)' ? '' : ' 里的 ' + path), { value, path, quoted: !bin && path === '(正文)' && body.trim().startsWith('"') }, ctx);
      if (ex.unsupported) { showExport('导出解密代码', [{ kind: 'warn', text: ex.unsupported }], null); return; }
      showExport('导出解密代码', [{ kind: 'ok', text: cipherName(h) + '：已经用这段代码用的算法、密钥在本地解出了这次的返回内容' }], { name: ex.name, text: ex.text });
    });
    lines.push(btn);
    if (local.notes.length) lines.push(provLine('info', local.notes.slice(0, 4).join('；')));
    // IV 没找到的（明文少开头一个分组）以后还可能补得上；解密位置不是记录到的，以后可能记到
    finish(!h.ivUnknown && (call ? /^(?:own|subtle|plain)$/.test(call.how) || !callRec.active : !key && !callRec.active));
  };
  /** 本地没解出来时照实说试过什么 */
  const localNote = (ls: LocalDecrypt[]): string => {
    const sum = (f: (l: LocalDecrypt) => number): number => ls.reduce((n, l) => n + f(l), 0);
    const notes = ls.flatMap((l) => l.notes);
    if (!sum((l) => l.used.length)) return '脚本里没找到写成 x.decrypt(…) 的解密调用，没有可以在本地试的密钥';
    return '在本地按标准的 AES / SM4 / 3DES / DES / RC4 试过：' + sum((l) => l.used.length) + ' 个脚本里的 ' + sum((l) => l.siteCount) + ' 处解密调用附近的 ' + sum((l) => l.literals) + ' 个字面量'
      + (sum((l) => l.live) ? '、解密函数闭包里读到的 ' + sum((l) => l.live) + ' 个值' : '') + '，' + sum((l) => l.tried) + ' 种组合都解不出（密钥是调用时才算出来的，或者算法不是标准的）' + (notes.length ? '；' + notes.slice(0, 3).join('；') : '');
  };
  // 只是编码、没有加密的（Base64、十六进制，可以再有一层压缩）：在本地解码就是明文
  // 大的在 Worker 里解（解码、解压几 MB 的内容要几十毫秒）
  let dec: ReturnType<typeof decodeOnly>;
  // 二进制的不是 Base64、十六进制这类编码
  if (bin) dec = null;
  else if (value.length <= 100_000) dec = decodeOnly(value);
  else {
    try { dec = await localJob<ReturnType<typeof decodeOnly>>({ job: 'decode-only', value }, 'resp'); } catch { if (seq !== respSeq) return; dec = decodeOnly(value); }
    if (seq !== respSeq) return;
  }
  if (dec) {
    lines.push(provHead('ok', '加密方式' + (info.encoded[0].path !== '(正文)' ? '（' + info.encoded[0].path + '）' : ''), '没有加密，只是编码（' + dec.steps.join(' → ') + '之后就是读得通的文本）'));
    lines.push(bodyBlock(dec.text, { plain: true }));
    let json: unknown;
    try { json = JSON.parse(dec.text); } catch { json = undefined; }
    lines.push(...pairLines(dec.text, json, '：本地解码的与页面一致').lines);
    finish(true);
    return;
  }
  enc = true;
  ensureRecBar(out);
  rec = await findDecryptCall(value, r, { others: rest }, alive);
  if (!alive()) return;
  /** 记录到的那次解密调用返回的明文（页面自己的解密函数这次算出来的） */
  let recPlain: { text: string; json?: unknown; label: string } | null = null;
  if (rec) {
    const { c, arg } = rec;
    // 这次调用里记录到的别的参数当密钥：密钥是调用时才算出来的也在这里
    const sources: SecretSource[] = c.args.filter((a) => a !== arg && (a.s ?? a.h ?? '').length >= 1 && (a.s ?? a.h ?? '').length <= 4096)
      .map((a) => (a.s !== undefined ? { from: '记录到的变量 ' + a.name, text: a.s, near: true } : { from: '记录到的变量 ' + a.name, bytes: (a.h!.match(/../g) ?? []).map((x) => parseInt(x, 16)), near: true }));
    if (sources.length) {
      progress('正在用记录到的那次解密调用的参数当密钥，在本地按标准算法解…');
      const cr = await localTry<CipherResult>({ job: 'cipher', value, sources, maxMs: 2000 }, 'resp', '返回数据解密：用记录到的参数解密出错');
      if (seq !== respSeq) return;
      if (cr?.hit && !cr.hit.ivUnknown) { await showLocal({ hit: cr.hit, site: null, used: [], kind: 'decrypt', siteCount: 0, literals: 0, live: 0, keys: 0, tried: 0, notes: [], direct: null }); return; }
    }
    // 2026-12-05 ccprec：它返回的就是明文（记录时读到的返回值），算法是页面自己写的也不要紧
    const rs = c.ret?.s;
    const rd = typeof rs === 'string' ? readablePlain(rs, value) : null;
    if (rs !== undefined && rd?.readable) recPlain = { text: rs, json: rd.json, label: c.label };
  }
  // 密钥是收到返回内容之后页面才算出来的（jianyu360：RSA 私钥解出 AES 的密钥）：记录到的调用里出现过的值逐个当密钥试
  if (cryptoCalls.length) {
    progress('正在用发这次请求之后记录到的调用里的值当密钥，在本地按标准算法解…');
    recKey = await recordedKeyDecrypt(value, r, () => seq === respSeq);
    if (seq !== respSeq) return;
    if (recKey) {
      await showLocal({ hit: recKey.hit, site: null, used: [], kind: 'decrypt', siteCount: 0, literals: 0, live: 0, keys: 0, tried: 0, notes: [], direct: null });
      return;
    }
  }
  const local = await localDecrypt(value, [...near.slice(0, 6), ...others], localSeen, () => seq === respSeq, progress);
  if (seq !== respSeq || !local) return;
  if (local.hit && !local.hit.ivUnknown) { await showLocal(local); return; }
  if (recPlain) {
    lines.push(provHead('ok', '明文', '', { hint: '记录到的这次解密调用（' + recPlain.label + '）返回的' }));
    lines.push(bodyBlock(plainTextOf(recPlain.text, recPlain.json), { plain: true }));
    lines.push(provHead('warn', '加密方式', '不确定'), whyUnsure('上面的明文是页面自己的解密函数这次返回的，由此看不出它用的是什么算法'), provEvidence(localNote([local]), { hide: true }));
    const place = await recPlace();
    if (!alive() || !place) return;
    lines.push(...place, ...pairLines(recPlain.text, recPlain.json, '').lines);
    finish(false);
    return;
  }
  progress('正在找页面里的解密函数…');
  const cands = await decryptCandsIn(near, others, 'resp', () => seq === respSeq, progress);
  if (seq !== respSeq || !cands) return;
  // 调用栈上的脚本这时有了还原视图（混淆掉的名字、字符串已经解码）：在还原后的代码里再找一次解密调用，再在本地试一次
  const more = await localDecrypt(value, near.slice(0, 6), localSeen, () => seq === respSeq, progress);
  if (seq !== respSeq || !more) return;
  if (more.hit && !more.hit.ivUnknown) { await showLocal(more); return; }
  const locals = [local, more];
  // 算法、密钥确定了但 IV 没找到的（明文少开头的一个分组）：页面里的函数也解不出时用它
  const partial = locals.find((l) => l.hit) ?? null;
  const direct = local.direct ?? more.direct;
  if (cands.length === 0 && !direct) {
    if (partial) { await showLocal(partial); return; }
    finish(false, provHead('warn', '加密方式', '不确定'), provEvidence('没解出来。' + localNote(locals) + '。在调用栈上的脚本和当前脚本里也没找到解密函数（名字像 decrypt / decode，或里面调用了 AES.decrypt 一类的函数）', { hide: true }),
      provEvidence('可以在处理返回内容的地方下断点，看是哪个函数把它变成明文的'));
    return;
  }
  // 对最长的那一段逐个试（最多 16 个候选），第一个解出明文的为准
  if (value.length > 512 * 1024) {
    if (partial) { await showLocal(partial); return; }
    finish(false, provLine('warn', '加密的部分太大（超过 512 KB），不在页面里试。' + localNote(locals)));
    return;
  }
  const tries: string[] = [];
  let hit: CandHit | null = null;
  // 解密调用所在的函数：按定义位置找到页面里的函数对象后直接只读调用过了（闭包里的函数从全局取不到，这样才够得着）
  if (direct && direct.at.site.fn) {
    const { u, site } = direct.at;
    const fn = site.fn!;
    const v = direct.out;
    const plain = typeof v === 'string' ? v : JSON.stringify(v);
    const rd = readablePlain(plain, value);
    const pm = u.restored ? pairsOf(u.sc, u.code) : null;
    const o = !u.restored ? { start: fn.start, end: fn.end } : pm ? mapRange(pm, 'gen-to-input', fn.start, fn.end, u.sc.source) : null;
    if (rd.readable && o) {
      hit = { sc: u.sc, c: { label: fn.label, at: fn.start, start: fn.start, end: fn.end, why: '里面调用了 ' + site.callee, rank: 1, params: fn.params }, o, ...(u.restored ? { view: { code: u.code, start: fn.start } } : {}), out: JSON.stringify(v), plain, json: typeof v === 'string' ? rd.json : v, where: '按定义位置找到页面里的这个函数', ref: fn.label, source: 'page', args: decryptArgs(value, bin ? 'ArrayBuffer' : null) };
    } else tries.push(fn.label + '：解出来的不像明文');
  }
  if (!hit) {
    const got = await tryDecryptCands(value, cands, 'resp', () => seq === respSeq, progress);
    if (seq !== respSeq || !got) return;
    hit = got.hit;
    tries.push(...got.tries);
  }
  if (!hit) {
    if (partial) { await showLocal(partial); return; }
    const place = rec ? await recPlace() : [recordHintLine()];
    if (!alive() || !place) return;
    finish(false, provHead('warn', '加密方式', '不确定'), provEvidence('没解出来。' + localNote(locals) + '。页面里的函数试了 ' + Math.min(cands.length, 16) + ' 个候选，都没解出明文：' + tries.slice(0, 6).join('；'), { hide: true }), ...place);
    return;
  }
  const h = hit as NonNullable<typeof hit>;
  lines.push(provHead('ok', '明文', '', { hint: candHitHint(h, info.encoded[0].path === '(正文)' ? '返回内容' : info.encoded[0].path) }));
  lines.push(bodyBlock(plainTextOf(h.plain, h.json), { plain: true }));
  // 加密方式：明文是页面自己的函数算出来的，这说明不了它用的是什么算法。本地确定了算法和密钥（只差 IV）的照实写，否则写不确定
  if (partial) {
    const det = localHitLines(partial, info.encoded[0].path);
    if (!(await withParamOrigins(partial.hit!, det, r, '返回内容 ' + info.encoded[0].path, () => seq === respSeq))) return;
    lines.push(...det);
  }
  else lines.push(provHead('warn', '加密方式', '不确定'), whyUnsure('上面的明文是页面自己的函数算出来的，由此看不出它用的是什么算法'), provEvidence(localNote(locals), { hide: true }));
  const place = rec ? await recPlace() : await codePlaceRows({ sc: h.sc, code: h.sc.source, restored: false }, { start: h.o.start, end: h.o.end, fn: h.c.label }, '解密', 'resp', () => seq === respSeq, false);
  if (seq !== respSeq || !place) return;
  lines.push(...place);
  if (!rec) lines.push(recordHintLine());
  // 与断点时的值配对（页面在断点时算出的明文：沙箱算的结果由它核对）
  const pairs = pairLines(h.plain, h.json, h.source === 'sandbox' ? '：沙箱解出的与页面一致' : '');
  lines.push(...pairs.lines);
  const paired = pairs.paired;
  const btn = document.createElement('button');
  btn.className = 'btn btn-sm';
  btn.textContent = '导出解密函数';
  btn.title = '导出 ' + h.ref + ' 和它依赖的代码；用这次的返回内容和页面解出的明文核对';
  btn.addEventListener('click', () => {
    void (async () => {
      // 候选是在原文里找到的（这个脚本还没有还原视图）：先生成，再按位置映射找到还原后代码里的这个函数
      if (typeof h.sc.recovered !== 'string') {
        setStatus('正在生成 ' + shortUrl(h.sc.url) + ' 的还原视图…');
        try { await refreshRestoredView(h.sc); } catch (err: any) { setStatus('生成还原视图失败：' + String(err?.message ?? err)); return; }
      }
      const pm = restoredPosOf.get(h.sc);
      const rs = h.view && h.view.code === h.sc.recovered ? h.view.start : (pm && typeof h.sc.recovered === 'string' ? functionInView(pm, h.o.start, h.sc.source, h.sc.recovered) : undefined);
      if (rs === undefined || typeof h.sc.recovered !== 'string') { setStatus('在还原后代码里找不到这个函数'); return; }
      void exportFunctionAt(h.sc, rs + 1, { args: h.args, expected: h.out, source: h.source === 'page' ? 'page' : paired ? 'pause' : 'sandbox', ...(paired ? { note: paired } : {}) });
    })();
  });
  lines.push(btn);
  if (tries.length) lines.push(provLine('info', '其他候选：' + tries.slice(0, 6).join('；')));
  finish(false);
}
