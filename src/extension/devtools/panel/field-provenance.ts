/**
 * 点一个字段：把来源、加密方式、位置合起来写
 */
import { mapRange } from '../../../core/pos-map.js';
import { requestLabel, matchPauseValues, type WireField } from '../../../core/semantic-names.js';
import { fieldShapes, recordedAt, type FieldWriter, type RelatedWriter, type StackOffset } from '../../../core/field-writers.js';
import type { ViewGain } from '../../../core/view-gain.js';
import { valueShape } from '../../../core/field-verdict.js';
import { isBinaryString, latin1Bytes, hexDump, binaryFacts } from '../../../core/binary-payload.js';
import { parseSm2Cipher } from '../../../core/sm2.js';
import { decodeOnly } from '../../../core/cipher-search.js';
import { type RelatedResult, type FieldScan } from '../../../core/local-analysis.js';
import type { NetworkRequestInfo } from '../../debugger/types.js';
import type { Script, TraceSeed } from './types.js';
import { fmtSeconds, shortUrl } from './text.js';
import { rtLog } from './log.js';
import { session } from './session.js';
import { bodyBlock } from './body-block.js';
import { definesGlobal, isInlineScript, pageLine, pauseTrail, scripts } from './script-store.js';
import { unlistedScripts } from './decoder-list.js';
import { pauseSnaps } from './semantic-store.js';
import { ROLE_TEXT, ROLE_TIP, actionLink, beforeRecLine, provEvidence, provHead, provLine, whyUnsure } from './detail-lines.js';
import { dropLocalJobs, localTry } from './local-worker.js';
import { restoredPosOf } from './selection.js';
import { pairsOf } from './view-spots.js';
import { decodableWithoutPause } from './runtime-script.js';
import { candHitHint, codeKey, liveScriptId, plainTextOf } from './decrypt-sites.js';
import { VIEW_GAIN_TEXT, viewEvidenceCheck, viewGainBy } from './view-workers.js';
import { ensureRestoredView, ensureRestoredViews, prefetchRowView, viewInFlight } from './restored-view.js';
import { callRec, recGone } from './recording-store.js';
import { localDecrypt } from './decrypt-local.js';
import { waitAnalyzed } from './script-flow.js';
import { PROV_EXTRA_MAX, PROV_SCRIPT_MAX, definesWanted, fieldMention, frameScriptOffset, lineStartsOfScript, mayWriteField, wireFieldsOf, writersBy } from './field-origin.js';
import { recomputeHint, requests, sameValueText, steadyField, valueChangeLines } from './requests.js';
import { adoptScript, fetchTinyScripts, listFrameScripts } from './page-scripts.js';
import { tryDecryptCands } from './function-export.js';
import { type RecordedVerdict, scriptLabel, watchesFor } from './native-calls.js';
import { type CodeSpot, codePlaceRows, codeSpot } from './code-links.js';
import { hookCookieLines, hookHeaderWriters, hookWriteLines } from './header-writers.js';
import { withParamOrigins } from './value-origin.js';
import { bodyRsaLines, fieldOriginLines } from './field-origin-lines.js';
import { nativeFieldLines } from './native-lines.js';
import { decodeForField, decryptCandsIn, localHitLines } from './decrypt-lines.js';
import { goneLines, startCallRecording } from './call-recording.js';
import { type FoundWriter, type RuleShown, explained, headerValueSourceLines, writerSpot, ruleOnlyLines, ruleStepsByCode, xorLeadFor, xorLeadLines } from './field-custom.js';
import { wasmLeadFor, wasmWriterLines } from './field-wasm.js';
import { envelopeLines, recordedVerdictLines, sm2VerdictLines, subtleVerdictLines } from './field-verdict-lines.js';
import { encodedLines, fieldVerdictLines, hashPlaceLines, holdsDigest, noteCipher, noteDigest } from './standard-verdict.js';
import { noteLater } from './analysis-store.js';

// ── WASM 写的字段 ──
// 2026-12-07 gdtv.cn（用户：X-ITOUCHTV-Ca-Timestamp「写入位置：没找到」，要写成「WASM 导出函数 a 返回的 Map 字段」、加密方式写
// 「WASM 内部 new Date().getTime()，毫秒时间戳」，Ca-Signature 不要在 JS 里爆破摘要；「最好是所有类似的网站都能分析出来，比如另一个网站是TimeStamp，也能分析出来」）。
// 请求头是 WASM 导出函数构造好、装在 Map 里返回给 JS 的，字段名在 WASM 里是加密的，JS 脚本里没有，按名字找写入位置找不到。
// 按页面里 WASM 模块的字节和 JS 胶水（core/wasm-code.ts、core/wasm-glue.ts，只读源码，不执行）：
//   - 哪个导出函数沿直接调用会构造 Map / 对象 / Headers 并往里写键值（或直接 setRequestHeader），会不会读当前时间；
//   - 胶水里调用它的地方（JS 调用点）、所在的 webpack 模块；记录过它的调用的，JS 里是谁调的（调用栈）；
//   - 这个字段是不是它写的：字段名写在模块的数据里，或记录加密调用时导出函数返回那一刻模块内存里有这个字段的值（任一次请求的）。
//     两样都没有时只是线索：写入位置写「不确定」，不当结论
export async function showFieldProvenance(r: NetworkRequestInfo, f: WireField, out: HTMLElement): Promise<void> {
  const seq = ++session.provSeq;
  dropLocalJobs('field');
  dropLocalJobs('ahead');
  out.replaceChildren(provLine('info', '正在找写「' + f.path + '」的位置…'));
  // 开始记录时据此盯浏览器自带的函数（这个请求里像加密的请求头、Cookie 和发请求的 open、fetch）
  if (f.where === 'query' || f.where === 'header' || f.where === 'cookie') session.watchFor = { field: f.field, watches: watchesFor(r) };
  const lines: HTMLElement[] = [];
  // ① 同一接口记录到的值
  // 2026-12-05 用户：「这里写的不好，地址就不用写了，把加密的结果显示出来；加密方式我不要推测的……我要确定的，不确定的就写着不确定，
  // 包括是魔改的算法也要确定是哪里魔改了」。开头不写接口地址，直接显示这个字段的值；加密方式在下面核对之后填进来（fieldVerdictLines）
  const label = requestLabel({ method: r.method, url: r.url });
  const vals = requests.filter((x) => requestLabel({ method: x.method, url: x.url }) === label).flatMap((x) => wireFieldsOf(x).filter((g) => g.where === f.where && g.path === f.path).map((g) => g.value));
  const shapes = fieldShapes(vals);
  // 带时间戳的：与发这个请求的时间比一比（时间戳是发请求时取的，就是每次都变的那一段）
  const vs = valueShape(f.value, r.time);
  const lag = vs.stamp ? Math.round((r.time - vs.stamp.ms) / 1000) : null;
  lines.push(provHead('info', '值', vs.text + (lag === null ? '' : Math.abs(lag) <= 2 ? '，就是发这个请求的时间' : lag > 0 ? '，比发这个请求早 ' + fmtSeconds(lag) : '，比发这个请求晚 ' + fmtSeconds(-lag))));
  const valueBox = bodyBlock(f.value, { encoded: true });
  lines.push(valueBox);
  // 2026-12-07 用户（请求页四站实测）：值是「前缀 + Base64 包着的 JSON」的，把这一层拆开
  lines.push(...envelopeLines(f.value, r.time));
  const distinct = [...new Set(vals)];
  // 2026-12-06 华能电商（瑞数）：怎么变（每个请求都换 / 一次页面加载里不变、刷新后换）、各个值共有的那一段
  const same = sameValueText(r, f), change = valueChangeLines(r, f, same);
  lines.push(...change);
  if (same && !change.length) lines.push(provLine('info', same));
  // 上面已经写了怎么变：同一接口的值只有一种形状时不再列（有几种长度时下面要提醒可能有几条写入路径，照旧列出来）
  if (vals.length > 1 && (!change.length || (distinct.length > 1 && shapes.length > 1))) {
    lines.push(provLine('info', distinct.length === 1 ? '同一接口的 ' + vals.length + ' 次请求里这个值都相同' : '同一接口的 ' + vals.length + ' 次请求里有 ' + distinct.length + ' 个不同的值（' + shapes.map((s) => s.shape + ' ×' + s.count).join('；') + '），另外的：'));
    for (const v of distinct.filter((v) => v !== f.value).slice(0, 3)) lines.push(bodyBlock(v, { encoded: true }));
  }
  let verdictAt = lines.length;
  // 值先显示出来；不用找写入位置就能确定的来源（写死在脚本或页面 HTML 里、更早的返回内容给的）马上查，确定了就写在值的下面
  out.replaceChildren(...lines, provLine('info', '正在核对「' + f.path + '」的加密方式…'));
  const origin = await fieldOriginLines(r, f, () => seq === session.provSeq, (text) => { if (seq === session.provSeq) out.replaceChildren(...lines, provLine('info', text)); });
  if (seq !== session.provSeq || !origin) return;
  if (origin.settled) lines.push(...origin.lines);
  if (origin.final) { out.replaceChildren(...lines); return; }
  /** 本机存的规则定下的加密方式那几行（这一页的请求按规则算出的值和线上的逐字相同）；没有用规则时 null */
  let byRule: HTMLElement[] | null = null;
  let ruleShown: RuleShown | undefined;
  // 2026-12-07 七麦 analysis：「分段明文 → 循环密钥异或 → Base64」这一类认出来了：算法、明文各段、写入位置、输入都写出来，
  // 不再试标准的摘要、密文（用户：「检测到 @# 结构后直接走自定义编码规则……不要 27055 种组合乱撞」）
  if (!origin.settled) {
    const xl = await xorLeadFor(r, f);
    if (seq !== session.provSeq) return;
    if (xl) {
      // 2026-12-10 第 4 步：记录加密调用时从拼这个值的函数开始（它执行期间记页面调用的浏览器自带函数）
      if (xl.w && xl.sc) session.traceSeedsFor = { field: f.field, header: f.where === 'header', seeds: [{ sc: xl.sc, start: xl.w.at, end: xl.w.at + 1 }], scan: [xl.sc], value: f.value };
      const xv = xorLeadLines(r, f, xl);
      const writeAt = lines.length + xv.writeAt;
      lines.push(...xv.lines); out.replaceChildren(...lines);
      // 2026-12-16：记录到算出这个值的那次调用的，加密位置（连同它的调用栈）照样列在写入位置前面。2026-12-15 用户说过按规则定下来的那种
      // 「怎么没有加密位置了？改进」，这里原来也是认出来就只写写入位置
      const rec = await recordedVerdictLines(r, f, () => seq === session.provSeq, () => { /* 上面已经写出来了，不写进度 */ });
      if (seq !== session.provSeq || rec?.placeAt === undefined) return;
      // 明文是它的哪个参数、密钥从哪来，上面的框里已经写了：传给它的值不再列一遍（那里按请求里的值对，还会说时间、分隔符「对不上」），只要标题和调用栈
      const brief = xl.seen?.sample === 0 && rec.rowsAt !== undefined;
      const place = brief ? [...rec.lines.slice(rec.placeAt, Math.min(rec.placeAt + 2, rec.rowsAt!)), ...rec.lines.slice(rec.rowsAt)] : rec.lines.slice(rec.placeAt);
      lines.splice(writeAt, 0, ...place); out.replaceChildren(...lines); return;
    }
    // 2026-12-10 第 3 步：这一页合成不出、本机有规则：用规则；对不上的照实写一行，接着走原来的分析。
    // 2026-12-15 用户（截图：按本机存的规则算出了加密方式，下面什么位置都没有）：「怎么没有加密位置了？改进」——原来用规则定下来就到此为止。
    // 现在当作定下来的加密方式（写在加密位置前面），下面照常写记录到的加密位置、找写入位置，和按这一页的请求算出来时一样
    const ro = await ruleOnlyLines(r, f, () => seq === session.provSeq);
    if (seq !== session.provSeq) return;
    if (ro?.ok) { byRule = ro.lines; ruleShown = ro.shown; lines.push(...ro.lines); out.replaceChildren(...lines); }
    else if (ro) lines.push(...ro.lines);
  }
  // 记录到的加密调用里有算出这个值的：马上写出来（加密位置、能重算的连算法一起），不用等找写入位置
  let recorded: RecordedVerdict | null = null;
  let sm2Settled = false;
  if (!origin.settled) {
    recorded = await recordedVerdictLines(r, f, () => seq === session.provSeq, (text) => { if (seq === session.provSeq) out.replaceChildren(...lines, provLine('info', text)); });
    if (seq !== session.provSeq || !recorded) return;
    // 加密方式已经按规则定了（上面那几行）：记录里只要加密位置这一段（placeAt 起），记录自己核对出的加密方式不再写一遍；当作定了，后面不再核对
    if (byRule) recorded = { ...recorded, settled: true, lines: recorded.placeAt !== undefined ? recorded.lines.slice(recorded.placeAt) : [], ...(recorded.placeAt !== undefined ? { placeAt: 0 } : {}) };
    // 2026-12-05 SM2（知网登录的 pwd）：记录里没核对出来的，只看值也认得出（C1 在 SM2 曲线上）：结论写在记录到的那几行（加密位置）前面，不用等找写入位置
    const sm2c = recorded.settled ? null : parseSm2Cipher(isBinaryString(f.value) ? '' : f.value);
    if (sm2c) {
      const during = callRec.startedAt > 0 && r.time >= callRec.startedAt && (callRec.active || !callRec.stoppedAt || r.time <= callRec.stoppedAt);
      const l = await sm2VerdictLines(sm2c, null, recorded.note, during, () => seq === session.provSeq, (text) => { if (seq === session.provSeq) out.replaceChildren(...lines, provLine('info', text)); });
      if (seq !== session.provSeq || !l) return;
      lines.push(...l);
      sm2Settled = true;
    }
    const recAt = lines.length;
    lines.push(...recorded.lines);
    // 2026-12-08 用户（截图：加密位置和它的调用栈排在前面，「加密方式：UUID（第 4 版，随机生成）」排在后面）：「加密方式要写在加密位置的前面」。
    // 记录到的这几行没定下加密方式时，后面核对出来的加密方式（定了的、不确定的）插在加密位置这一段前面
    verdictAt = recorded.placeAt !== undefined ? recAt + recorded.placeAt : lines.length;
  }
  // 2026-12-14 S5：加密交给了浏览器自带的 crypto.subtle：记录到的调用在本地按 WebCrypto 重算，算出来的字节在这个值里才算定了。
  // 前面已经定了加密位置的（按写法挑出的函数拼成了这个值），加密方式插在加密位置前面；没定的，连加密位置一起写
  if (!origin.settled && recorded && !recorded.settled && !sm2Settled) {
    const sl = await subtleVerdictLines(r, f, recorded, () => seq === session.provSeq);
    if (seq !== session.provSeq || !sl) return;
    if (sl.length) {
      if (recorded.located) { lines.splice(verdictAt, 0, ...sl); verdictAt += sl.length; } else lines.push(...sl);
      recorded.settled = true;
      recorded.located = true;
    }
  }
  const settledEarly = origin.settled || !!recorded?.settled || sm2Settled;
  const headEnd = lines.length;
  out.replaceChildren(...lines, provLine('info', '正在找写「' + f.path + '」的位置…'));
  // 2026-12-04 路线第 6 项：虚拟机记录里有这个值（例如签名在 btoa 的结果里）：点一下去「虚拟机」页，从那一条往回追
  const vmHits = f.value.length >= 4 ? session.vmPanel?.countMatches(f.value) ?? 0 : 0;
  if (vmHits > 0) {
    const l = provLine('ok', '虚拟机记录里有 ' + vmHits + ' 条含这个值：点这里查看、往回追');
    l.style.cursor = 'pointer';
    l.addEventListener('click', () => session.vmPanel?.search(f.value));
    lines.push(l);
  }
  // SM2 的密文：长度跟着明文变，DER 写法里 x、y 最高位是 1 时前面还要补一个 0——长度不同是这个缘故，不是有几条写入路径
  let lenWarn: HTMLElement | null = null;
  // 2026-12-15：按规则定下加密方式、规则把这些值都逐字算出来了的：长度不同是输入长短不同，不写这句（同最后按搜到的管线去掉它）
  const ruleEx = byRule?.map((h) => explained.get(h)).find((x) => !!x);
  if (new Set(shapes.map((s) => s.shape.split(' · ')[0])).size > 1 && !(ruleEx && vals.every((x) => ruleEx.has(x.trim()))) && ![...new Set(vals)].slice(0, 20).every((x) => !isBinaryString(x) && !!parseSm2Cipher(x.trim()))) {
    lenWarn = provLine('warn', '同一字段有不止一种长度：可能有不止一条写入路径（例如签名后又被包装函数改写、重试时换了值）。每一种都要对到实际发出的请求，再决定用哪一种');
    lines.push(lenWarn);
  }
  // ② 断点时变量的值
  for (const snap of pauseSnaps) {
    const sc = scripts.find((x) => x.url === snap.url);
    for (const e of matchPauseValues(snap.id, snap.values, label, [f])) {
      const ln = sc && e.declStart >= 0 ? sc.source.slice(0, e.declStart).split('\n').length : 0;
      const how = e.match === 'exact' ? '与它相同' : e.match === 'value-in-field' ? '是它的一部分' : '包含它';
      lines.push(provLine('ok', '断点时变量 ' + e.original + '（' + shortUrl(snap.url) + (ln ? ' 第 ' + ln + ' 行声明' : '') + '）的值' + how));
    }
  }
  // 记录时停在浏览器自带的函数上记到的：参数、请求头、Cookie 是谁加的（源码里找不到写入位置的那种），Cookie 是不是服务器发的
  const nat = f.where === 'query' || f.where === 'header' || f.where === 'cookie' ? await nativeFieldLines(r, f, () => seq === session.provSeq) : null;
  if (seq !== session.provSeq) return;
  if (nat?.lines.length) { lines.push(...nat.lines); out.replaceChildren(...lines, provLine('info', '正在找写「' + f.path + '」的位置…')); }
  // ③ 写入位置：这次请求调用栈上的脚本
  // 2026-12-15（6d，猿人学 match/1）：调用栈上不在「文件」列表里的脚本——页面 HTML 里的内联脚本、eval 出来的——先加进列表（下面只在列表里的脚本里找）
  if (session.rtStatus === 'connected') {
    await listFrameScripts([...r.frames, ...(recorded?.frames ?? []), ...pauseTrail.filter((p) => p.time <= r.time).flatMap((p) => p.frames)], () => seq === session.provSeq);
    if (seq !== session.provSeq) return;
  }
  const byScript = new Map<Script, { scriptId: string; stack: StackOffset[] }>();
  r.frames.forEach((fr, i) => {
    const at = frameScriptOffset(fr);
    if (!at) return;
    const e = byScript.get(at.sc) ?? { scriptId: fr.scriptId, stack: [] };
    e.stack.push({ frame: i, offset: at.offset });
    byScript.set(at.sc, e);
  });
  // 2026-12-06 Fable 复核（nhsa 的 x-tif-signature、encData）：请求拦截器里写的字段，发请求时调用栈上没有它（拦截器早就返回了），
  // 但上面记录到的、算出这个值的那次加密调用的调用栈经过它：这几帧在各脚本里的位置（原文偏移）
  const recAt = new Map<Script, number[]>();
  for (const fr of recorded?.frames ?? []) {
    const at = frameScriptOffset(fr);
    if (!at) continue;
    const list = recAt.get(at.sc) ?? [];
    list.push(at.offset);
    recAt.set(at.sc, list);
  }
  // 发这次请求之前的暂停：调用栈上各帧在各脚本里的位置（原文偏移）
  const pausedAt = new Map<Script, number[]>();
  for (const p of pauseTrail) {
    if (p.time > r.time) continue;
    for (const fr of p.frames) {
      const at = frameScriptOffset(fr);
      if (!at) continue;
      const list = pausedAt.get(at.sc) ?? [];
      list.push(at.offset);
      pausedAt.set(at.sc, list);
    }
  }
  interface Prep { sc: Script; scriptId: string; restored: boolean; code: string; stack: StackOffset[]; paused: number[]; rec: number[]; writers: FieldWriter[]; offStack: boolean }
  /**
   * 按调用栈分类时给每个脚本的名字（写在「在 某某 第几行调用」里）。2026-12-15：一个页面的几段内联脚本名字相同，带上起点分开，显示时换回名字和页面上的行号（见 callAtText）
   */
  const relLabel = (p: Prep): string => scriptLabel(p.sc) + (isInlineScript(p.sc) ? '@' + (p.sc.startLine ?? 0) + ':' + (p.sc.startColumn ?? 0) : '') + (p.restored ? ' 还原后' : ' ');
  /** 「在 某某 第几行」：内联脚本的行号按页面；还原后的按那一行第一个字认位置 */
  const callAtText = (label: string, line: number | undefined): { text: string; spot?: CodeSpot } => {
    const p = prepared.find((x) => relLabel(x) === label);
    if (!p) return { text: label + '第 ' + line + ' 行' };
    if (!p.restored || !line) return { text: scriptLabel(p.sc) + (p.restored ? ' 还原后第 ' + line : ' 第 ' + pageLine(p.sc, line ?? 0)) + ' 行' };
    let at = 0;
    for (let n = 1; n < line; n++) at = p.code.indexOf('\n', at) + 1;
    while (p.code[at] === ' ') at++;
    const spot = codeSpot(p.sc, p.code, at, true);
    return { text: spot.text, spot };
  };
  const prepared: Prep[] = [];
  const progress = (text: string): void => { out.replaceChildren(...lines.slice(0, headEnd), provLine('info', text)); };
  const keepWriters = (wk: string, ws: FieldWriter[]): void => { if (writersBy.size >= 64) writersBy.delete(writersBy.keys().next().value as string); writersBy.set(wk, ws); };
  // 2026-12-06 chng（瑞数）的 kbfJdf1e：第一次点等了 61 秒，41.7 秒在等 2.4 MB 的 chunk-vendors 的还原视图、8.6 秒在等 eval 生成的脚本的，
  // 这两个脚本里没有这个名字，还原视图也变不出来。还没有还原视图的脚本先看要不要等：有运行时证据的（解码值、断点读到的值）等；
  // 没有的在原文上看一遍（Worker 里，core/view-gain.ts）——还原视图的静态变换能让这个字段多出写入位置、或脚本做过控制流平坦化的才等，
  // 其余的直接在原文里找。原因写在进度那一行里
  let evidence = viewEvidenceCheck();
  const needs = new Map<Script, string>();
  /** 在原文上看一遍：等还原视图有没有帮助、不等的话写入位置在哪（都记下来）；没看成返回 undefined */
  const scanning = new Map<string, Promise<ViewGain | undefined>>();
  const scanField = (sc: Script, wk: string): Promise<ViewGain | undefined> => {
    const had = scanning.get(wk);
    if (had) return had;
    const run = localTry<FieldScan>({ job: 'field-scan', code: sc.source, field: f.field, header: f.where === 'header', cookie: f.where === 'cookie' }, 'field', '字段溯源：分析 ' + scriptLabel(sc) + ' 出错').then((scan) => {
      scanning.delete(wk);
      if (!scan) return undefined;
      if (viewGainBy.size >= 256) viewGainBy.delete(viewGainBy.keys().next().value as string);
      viewGainBy.set(wk, scan.gain);
      if (scan.writers) keepWriters(wk, scan.writers);
      return scan.gain;
    });
    scanning.set(wk, run);
    return run;
  };
  /** 还没有还原视图的脚本要等还原视图的原因；空字符串：不用等，在原文里找。null：用户已经点了别的字段 */
  const viewNeed = async (sc: Script): Promise<string | null> => {
    const known = needs.get(sc);
    if (known !== undefined) return known;
    let why = evidence(sc);
    if (!why) {
      const wk = codeKey(sc, false, sc.source) + ':' + f.where + ':' + f.field;
      let gain = viewGainBy.get(wk);
      if (gain === undefined) {
        progress('正在 ' + scriptLabel(sc) + ' 里找写「' + f.path + '」的位置…');
        gain = await scanField(sc, wk);
        if (seq !== session.provSeq) return null;
      }
      // 在原文上没看成（解析不了、超时）：照旧等还原视图
      why = gain === undefined ? '混淆的字段名要先解码' : gain ? VIEW_GAIN_TEXT[gain] : '';
      if (gain) rtLog('info', '字段溯源：' + scriptLabel(sc) + ' 要等还原视图（' + VIEW_GAIN_TEXT[gain] + '）');
    }
    needs.set(sc, why);
    return why;
  };
  /** 这几个脚本里要等还原视图的同时开始生成（各在自己的 Worker 里），下面按原来的顺序一个个取用。false：用户已经点了别的字段 */
  const startViews = async (list: Script[]): Promise<boolean> => {
    const todo = list.filter((sc) => typeof sc.recovered !== 'string');
    ensureRestoredViews(todo.filter((sc) => !!evidence(sc)));
    for (const sc of todo) {
      const why = await viewNeed(sc);
      if (why === null) return false;
      if (why) ensureRestoredViews([sc]);
    }
    return true;
  };
  /** 准备一个脚本（要的话等还原视图、写入位置；解析和查找在 Worker 里做）。false：用户已经点了别的字段，这一次作废 */
  /**
   * 2026-12-06 nhsa：原文里找不到写这个字段的代码、脚本里有认出的解码函数（字段名可能是编码的）：先不下断点解码它，
   * 有了解码值，还原视图里就有这个名字（evidence 变为真，照旧等还原视图）。一个 3–4 MB 的脚本要一分钟左右，所以按调用栈的顺序一个个来，
   * 前面的脚本里已经找到写入位置就不再解码后面的。false：用户已经点了别的字段
   */
  const decodeIfHidden = async (sc: Script): Promise<boolean> => {
    if (prepared.some((p) => p.writers.some((w) => !w.undecoded))) return true;
    let gate = decodableWithoutPause(sc);
    if (!gate) return true;
    const header = f.where === 'header';
    if (header ? sc.source.toLowerCase().includes(f.field.toLowerCase()) : sc.source.includes(f.field)) {
      const wk = codeKey(sc, false, sc.source) + ':' + f.where + ':' + f.field;
      let raw = writersBy.get(wk);
      if (!raw) {
        progress('正在 ' + scriptLabel(sc) + ' 里找写「' + f.path + '」的位置…');
        const got = await localTry<FieldWriter[]>({ job: 'field-writers', code: sc.source, field: f.field, header, cookie: f.where === 'cookie' }, 'field', '字段溯源：分析 ' + scriptLabel(sc) + ' 出错');
        if (seq !== session.provSeq) return false;
        if (!got) return true;
        keepWriters(wk, got);
        raw = got;
      }
      // 请求头的写入要确认写进了请求头（x.headers[…]、headers:{…}、setRequestHeader…）才算已找到：
      // 同名的 this["m"] 误报、obj[Gas]["m"]（Gas 是页面全局变量，静态还认不出是 headers，toHeader 为 false）都不算，继续不下断点解码去读页面全局变量
      // 拼接用的代理函数还没解码、按写法认的：接着解码，解码后的代码看得清楚，也才对得到调用栈
      const confirmed = header ? raw.some((w) => w.toHeader) : raw.some((w) => !w.undecoded);
      if (confirmed) return true;
    }
    // 静态分析还没做完：等它（看它有没有解码函数）
    if ('analyzing' in gate) {
      progress('正在等 ' + scriptLabel(sc) + ' 的静态分析做完（原文里找不到写「' + f.field + '」的代码，要看它有没有解码函数）…');
      if (!(await waitAnalyzed(gate.analyzing, () => seq === session.provSeq))) return false;
      gate = decodableWithoutPause(sc);
      if (!gate || 'analyzing' in gate) return true;
    }
    progress('正在解码 ' + scriptLabel(sc) + ' 里的字符串（原文里找不到写「' + f.field + '」的代码，名字可能是编码的；大的脚本要一分钟左右）…');
    const got = await decodeForField(sc, gate.runtimeId);
    if (seq !== session.provSeq) return false;
    if (got) { needs.delete(sc); evidence = viewEvidenceCheck(); }
    return true;
  };
  const prepare = async (sc: Script, scriptId: string, rawStack: StackOffset[], offStack: boolean): Promise<boolean> => {
    if (!(await decodeIfHidden(sc))) return false;
    if (typeof sc.recovered !== 'string') {
      const why = await viewNeed(sc);
      if (why === null) return false;
      if (why) {
        const others = [...viewInFlight.keys()].filter((x) => x !== sc).length;
        progress('正在生成 ' + scriptLabel(sc) + ' 的还原视图（' + why + (others ? '；另外 ' + others + ' 个脚本的也在生成或者排着' : '') + '）…');
        try { await ensureRestoredView(sc); } catch (err: any) { rtLog('warn', '字段溯源：生成还原视图失败：' + String(err?.message ?? err)); }
        if (seq !== session.provSeq) return false;
      }
    }
    const pm = restoredPosOf.get(sc);
    const restored = typeof sc.recovered === 'string' && !!pm;
    const code = restored ? (sc.recovered as string) : sc.source;
    const wk = codeKey(sc, restored, code) + ':' + f.where + ':' + f.field;
    let writers = writersBy.get(wk) ?? null;
    if (!writers) {
      progress('正在 ' + scriptLabel(sc) + ' 里找写「' + f.path + '」的位置…');
      writers = await localTry<FieldWriter[]>({ job: 'field-writers', code, field: f.field, header: f.where === 'header', cookie: f.where === 'cookie' }, 'field', '字段溯源：分析 ' + scriptLabel(sc) + ' 出错');
      if (seq !== session.provSeq) return false;
      // 解析不了的脚本不看（与原来相同）
      if (!writers) return true;
      keepWriters(wk, writers);
    }
    const stack = rawStack.map((s) => ({ frame: s.frame, offset: restored ? (mapRange(pm!, 'input-to-gen', s.offset, s.offset + 1, code)?.start ?? -1) : s.offset })).filter((s) => s.offset >= 0);
    const toView = (o: number): number => (restored ? (mapRange(pm!, 'input-to-gen', o, o + 1, code)?.start ?? -1) : o);
    const paused = (pausedAt.get(sc) ?? []).map(toView).filter((o) => o >= 0);
    const rec = (recAt.get(sc) ?? []).map(toView).filter((o) => o >= 0);
    prepared.push({ sc, scriptId, restored, code, stack, paused, rec, writers, offStack });
    return true;
  };
  // 要等还原视图的几个脚本同时生成（各在自己的 Worker 里），下面按原来的顺序一个个取用：结果与一个个生成时相同，只是不用一个等一个
  const firstScripts = [...byScript].slice(0, PROV_SCRIPT_MAX);
  if (!(await startViews(firstScripts.map(([sc]) => sc)))) return;
  /**
   * 不在看过的脚本里、原文（或已有的还原后代码）里像是写了这个字段的脚本。
   * 2026-12-15：还不在列表里的内联脚本、eval 出来的脚本也算（选中了才加进列表）
   */
  const candidateMentions = (): { sc: Script; escaped: boolean }[] => [...scripts, ...(session.rtStatus === 'connected' ? unlistedScripts() : [])]
    .filter((sc) => !prepared.some((p) => p.sc === sc)).map((sc) => ({ sc, m: fieldMention(sc, f.field, f.where === 'header') }))
    .filter((x) => x.m !== null).map((x) => ({ sc: x.sc, escaped: x.m === 'escaped' }));
  // 有要等还原视图的：等的时候分析字段的 Worker 闲着，先看一遍不在调用栈上、像是写了这个字段的脚本（调用栈上没有确认的写入时就要看它们，见下面的 candidates）
  const waitingViews = (): boolean => seq === session.provSeq && firstScripts.some(([sc]) => typeof sc.recovered !== 'string' && viewInFlight.has(sc));
  if (waitingViews()) void (async () => {
    for (const { sc } of candidateMentions().filter((x) => scripts.includes(x.sc) && !firstScripts.some(([y]) => y === x.sc)).slice(0, PROV_EXTRA_MAX)) {
      const wk = codeKey(sc, false, sc.source) + ':' + f.where + ':' + f.field;
      if (!waitingViews()) return;
      if (typeof sc.recovered !== 'string' && !viewGainBy.has(wk) && !evidence(sc)) await scanField(sc, wk);
    }
  })();
  for (const [sc, e] of firstScripts) if (!(await prepare(sc, e.scriptId, e.stack, false))) return;
  // 所有脚本放在一起对：写字段的函数和调用它的函数常常不在同一个文件里（写 code 的 k 在 8551，调用它的在 4678）
  /**
   * null：用户已经点了别的字段。
   * 看过的脚本里一处写入都没有时不做：没有要分类的，也没有要靠中间那一层接上的（这个活要给每个脚本建作用域，2.4 MB 的脚本一次几秒）。
   * wantTargets：一处写入都没有也做——候选的脚本比一次看的多，要靠「调用栈上的函数调用到的模块」排先后
   */
  const relate = async (wantTargets = false): Promise<RelatedResult | null> => {
    if (!wantTargets && prepared.every((p) => p.writers.length === 0)) return { related: prepared.map(() => []), wanted: [] };
    // 写入位置由 Worker 用它自己找出来的那一批（分类要靠对象本身找回语法树里的节点），这里只给代码和调用栈
    const list = prepared.map((p) => ({ label: relLabel(p), url: p.sc.url, code: p.code, stack: p.stack }));
    progress('正在按这次请求的调用栈核对找到的写入位置…');
    const got = await localTry<RelatedResult>({ job: 'relate-writers', scripts: list, field: f.field, header: f.where === 'header', cookie: f.where === 'cookie' }, 'field', '字段溯源：按调用栈给写入位置分类时出错');
    if (seq !== session.provSeq) return null;
    // 分类出错也要把找到的写入位置列出来（都按未确认），不能停在「正在找…」
    return got ?? { related: prepared.map((x) => x.writers.map((w) => ({ ...w, role: 'elsewhere' as const, frame: null }))), wanted: [] };
  };
  const candidates = (): Script[] => candidateMentions().map((x) => x.sc);
  let res: RelatedResult;
  { const got = await relate(byScript.size > 0 && prepared.every((p) => p.writers.length === 0) && candidates().length > PROV_EXTRA_MAX); if (!got) return; res = got; }
  // 调用栈上的脚本里没有确认的写入（在调用栈上的、发请求前调用过的）：写它的函数所在的脚本可能整个都不在调用栈上。
  // 先看原文里像是写了这个字段的脚本（调用栈上的函数调用到的模块所在的排前面）；还没有，再把调用到的模块所在的脚本找来接上中间那一层
  // 记录到的、算出这个值的那次加密调用经过的写入也算确认了（不用再去找不在调用栈上的脚本）
  const confirmed = (): boolean => res.related.some((ws, i) => ws.some((w) => w.role === 'last' || w.role === 'on-stack' || w.role === 'called-before'
    || (!!prepared[i] && recordedAt(w, prepared[i].writers, prepared[i].rec) === 'line')));
  let extraLeft = PROV_EXTRA_MAX;
  let skipped = 0;
  if (byScript.size > 0 && !confirmed()) {
    // 调用栈上排在第 6 个之后、前面没看的脚本也在候选里（带着它自己的帧）
    const more = (sc: Script): Promise<boolean> => { const e = byScript.get(sc); return prepare(sc, e?.scriptId ?? liveScriptId(sc) ?? '', e?.stack ?? [], !e); };
    const rest = scripts.filter((sc) => !prepared.some((p) => p.sc === sc));
    const withField = candidateMentions();
    const rank = (sc: Script): number => (byScript.has(sc) ? 0 : res.wanted.length && definesWanted(sc, res.wanted) ? 1 : 2);
    // 2026-12-15：同一档里，只有键名写成转义字才认得出的排在原来就认得的后面（原来挑中的不被挤掉）
    const ranked = withField.map((x) => ({ sc: x.sc, r: rank(x.sc) * 2 + (x.escaped ? 1 : 0) })).sort((a, b) => a.r - b.r).map((x) => x.sc);
    skipped = Math.max(0, ranked.length - extraLeft);
    const pick = ranked.slice(0, extraLeft).map(adoptScript).filter((sc): sc is Script => !!sc);
    if (!(await startViews(pick))) return;
    for (const sc of pick) { if (!(await more(sc))) return; extraLeft--; }
    if (extraLeft < PROV_EXTRA_MAX) { const got = await relate(); if (!got) return; res = got; }
    if (!confirmed() && res.wanted.length && extraLeft > 0) {
      const bridges = rest.filter((sc) => !prepared.some((p) => p.sc === sc) && definesWanted(sc, res.wanted)).slice(0, Math.min(2, extraLeft));
      if (!(await startViews(bridges))) return;
      for (const sc of bridges) { if (!(await more(sc))) return; extraLeft--; }
      if (bridges.length) { const got = await relate(); if (!got) return; res = got; }
    }
  }
  // 2026-12-15（6d，猿人学 match/1）：调用栈上的函数在发请求之前调用的全局函数（window.reqm()、reqm()），看过的脚本里没有它的定义：
  // 定义它的脚本——列表里别的文件、页面里别的 <script>、eval 出来的——也拿来看。两段写在一个文件里时（c.html）这一处本来就找得到，
  // 页面把它们分成两段 <script>、或者 eval 出来时也要找得到。已经有确认的写入时只看像是写了这个字段的；最多再看 3 个
  if (byScript.size > 0 && session.rtStatus === 'connected') {
    let left = 3;
    for (let round = 0; round < 3 && left > 0 && res.globals?.length; round++) {
      const names = res.globals;
      const defined = (list: Script[]): Script[] => list.filter((sc) => !prepared.some((p) => p.sc === sc) && sc.source.length <= 3_000_000 && definesGlobal(sc.source, names));
      let defs = defined([...scripts, ...unlistedScripts()]);
      // 列表里和后台送来的脚本里都没有：可能在后台没取源码的小匿名脚本里（eval 出来的一个函数）
      if (!defs.length) {
        progress('正在找定义 ' + names.slice(0, 3).join('、') + ' 的脚本…');
        if (!(await fetchTinyScripts(() => seq === session.provSeq))) return;
        defs = defined(unlistedScripts());
      }
      const writes = (sc: Script): boolean => mayWriteField(sc, f.field, f.where === 'header');
      const strict = confirmed();
      const pick = defs.filter((sc) => !strict || writes(sc)).sort((a, b) => Number(writes(b)) - Number(writes(a)))
        .slice(0, Math.min(2, left)).map(adoptScript).filter((sc): sc is Script => !!sc && !prepared.some((p) => p.sc === sc));
      if (!pick.length) break;
      if (!(await startViews(pick))) return;
      for (const sc of pick) { if (!(await prepare(sc, liveScriptId(sc) ?? '', [], true))) return; left--; }
      const got = await relate();
      if (!got) return;
      res = got;
    }
  }
  if (seq !== session.provSeq) return;
  // 按记录到的调用定下来的：导出这一轮要的拼法还没有，导出时再算
  if (recorded?.settled && !origin.settled) { const hit = recorded.cipher; noteLater(r, f, () => (hit ? noteCipher(r, f, hit, prepared, () => true) : noteDigest(r, f, prepared, () => true))); }
  const verdictPending = settledEarly ? null : provLine('info', '正在核对「' + f.path + '」的加密方式…');
  if (verdictPending) lines.splice(verdictAt, 0, verdictPending);
  // 2026-12-18（match/1）：加密方式已经按规则定了的，真正算摘要的那一处也写在加密方式后面、写入位置上面（见 hashPlaceLines）。值是页面、脚本里写死的不写
  const hashSlot = settledEarly && !origin.settled && !recorded?.located ? document.createElement('div') : null;
  if (hashSlot) { hashSlot.hidden = true; lines.splice(verdictAt, 0, hashSlot); }
  // 2026-12-25：只是编码的，解开的文本里套着摘要：写入位置列出来以后再核对它怎么拼的，写在解开的文本下面
  const encodedSlot = origin.encoded && holdsDigest(origin.encoded) ? provLine('info', '正在核对解开的文本里的摘要是怎么算的…') : null;
  if (encodedSlot) lines.splice(headEnd, 0, encodedSlot);
  const found: FoundWriter[] = [];
  prepared.forEach((p, i) => {
    for (const w of res.related[i]) {
      // 断点停在过这个函数里（所在函数里最内层的那一个）：这次页面加载里、发这次请求之前，它执行过
      const pausedIn = !!w.fn && p.paused.some((o) => o >= w.fn!.start && o <= w.fn!.end);
      // 算出这个值的那次加密调用经过这一处写入（line），或发生在它所在的函数执行期间（fn）
      const rec = recordedAt(w, p.writers, p.rec);
      found.push({ sc: p.sc, scriptId: p.scriptId, w, restored: p.restored, code: p.code, offStack: p.offStack, ...(pausedIn ? { pausedIn } : {}), ...(rec ? { rec } : {}) });
    }
  });
  // 每个脚本各自排出了一个「最后一次写入」：跨脚本只留离发请求最近（帧号最小）的那个，其余的就是在调用栈上
  const lasts = found.filter((x) => x.w.role === 'last').sort((a, b) => (a.w.frame ?? 99) - (b.w.frame ?? 99));
  for (const x of lasts.slice(1)) x.w = { ...x.w, role: 'on-stack' };
  const order: Record<RelatedWriter['role'], number> = { last: 0, 'on-stack': 1, branch: 2, 'called-before': 3, used: 4, callback: 5, 'after-call': 6, elsewhere: 7 };
  const recRank = (x: { rec?: 'line' | 'fn' }): number => (x.rec === 'line' ? 0 : x.rec === 'fn' ? 1 : 2);
  found.sort((a, b) => recRank(a) - recRank(b) || order[a.w.role] - order[b.w.role] || Number(!!b.pausedIn) - Number(!!a.pausedIn) || Number(!!b.w.certain) - Number(!!a.w.certain)
    || Number(a.offStack) - Number(b.offStack) || (a.w.through?.length ?? 0) - (b.w.through?.length ?? 0) || (a.w.frame ?? 99) - (b.w.frame ?? 99));
  // 往里追的起点（记录加密调用时用）：这个字段的写入位置，对回原文
  {
    const seeds: TraceSeed[] = [];
    for (const x of found.slice(0, 8)) {
      const pm = x.restored ? pairsOf(x.sc, x.code) : null;
      const o = !x.restored ? { start: x.w.start, end: x.w.end } : pm ? mapRange(pm, 'gen-to-input', x.w.start, x.w.end, x.sc.source) : null;
      if (o && o.start >= 0) seeds.push({ sc: x.sc, start: o.start, end: o.end });
    }
    session.traceSeedsFor = { field: f.field, header: f.where === 'header', seeds, scan: prepared.filter((x) => !x.offStack).map((x) => x.sc), value: f.value };
  }
  // 调用栈上的脚本比一次找的多时照实说：只找了离发请求最近的几个；另外看了不在调用栈上的脚本也照实说
  const extra = prepared.filter((p) => p.offStack).length;
  const onStack = prepared.length - extra;
  const searched = (byScript.size <= onStack ? '在这次请求调用栈上的 ' + byScript.size + ' 个脚本'
    : '这次请求调用栈上有 ' + byScript.size + ' 个脚本，在' + (onStack === PROV_SCRIPT_MAX ? '离发请求最近的 ' + PROV_SCRIPT_MAX + ' 个' : '其中 ' + onStack + ' 个'))
    + (extra ? '、另外 ' + extra + ' 个不在调用栈上的脚本' : '') + (skipped ? '（还有 ' + skipped + ' 个像是写了这个字段的脚本没看）' : '') + '里';
  // 2026-12-06 同花顺：请求头是在页面换上去的 XMLHttpRequest 方法、fetch 里设的（发请求那一刻的调用栈上没有它，名字是运行时算出来的）
  let hooked: { lines: HTMLElement[]; seeds: TraceSeed[] } | null = null;
  if (found.length === 0 && (f.where === 'header' || f.where === 'cookie') && !nat?.found && !recorded?.nameComputed && session.rtStatus === 'connected') {
    const hw = await hookHeaderWriters(() => seq === session.provSeq, progress);
    if (seq !== session.provSeq) return;
    hooked = hw?.length ? (f.where === 'cookie' ? hookCookieLines(f, hw) : hookWriteLines(f, hw)) : null;
    if (hooked?.seeds.length) {
      session.traceSeedsFor = { field: f.field, header: f.where === 'header', seeds: hooked.seeds, scan: session.traceSeedsFor?.scan ?? [], value: f.value };
      session.hookSeedsKept = { field: f.field, value: f.value, seeds: hooked.seeds };
    }
  }
  // 上面已经写了是谁加的（停在浏览器自带的函数上看到的）：源码里找不到的不再写
  // 2026-12-07 gdtv：JS 里没找到写它的代码：页面里的 WASM 导出函数构造了请求头的（确定是它写的，或只是线索）
  const wasm = found.length === 0 && !hooked ? wasmLeadFor(f) : null;
  if (hooked) lines.push(...hooked.lines);
  // 确定是 WASM 写的：浏览器自带的函数上看到的（谁调的 setRequestHeader）上面写了，这里写它是哪里来的；只是线索时，只在源码里找不到的时候写
  else if (wasm && (wasm.link || (!nat?.found && !recorded?.nameComputed))) lines.push(...wasmWriterLines(r, f, wasm));
  else if (byScript.size === 0) { if (!nat?.found) lines.push(provHead('warn', '写入位置', '找不到'), provEvidence('这次请求调用栈上的脚本都不在「文件」列表里')); }
  // 2026-12-05 用户：「这句话搜不到就不用写」——名字是运行时算出来的，上面已经写了；这里只指回上面的调用栈，不再解释搜不到
  else if (found.length === 0 && recorded?.nameComputed) lines.push(provHead('info', '写入位置', '见上面「加密位置」的调用栈'));
  else if (found.length === 0 && nat?.found) { /* 上面已经写了 */ }
  else if (found.length === 0) lines.push(provHead('warn', '写入位置', '没找到'), provEvidence(searched + '没找到写「' + f.field + '」的代码：字段名可能是运行时拼出来的、还没解码（在发请求的位置下断点，解码后再看），也可能是浏览器或别的脚本加的'
    + (f.where === 'query' || f.where === 'header' || f.where === 'cookie' ? '。开始记录加密调用、再刷新页面让它发一次这个请求：会停在浏览器自带的 ' + (f.where === 'query' ? 'XMLHttpRequest.open、fetch' : f.where === 'header' ? 'setRequestHeader' : 'document.cookie 的写入') + ' 上，看是哪段代码加的' : '')));
  else {
    lines.push(provHead('info', '写入位置', '', { tip: searched + '找' }));
    if (f.where === 'header' && !found.some((x) => x.w.toHeader)) {
      lines.push(provLine('warn', '没找到明确写进请求头的代码（x.headers[…]、headers: { … }、setRequestHeader…）：下面只是同名属性的写入，可能和这个请求头无关'));
    } else if (f.where === 'header' && found.length === 1) {
      lines.push(provEvidence((extra ? '找过的脚本里' : '调用栈上的脚本里') + '只有这一处把「' + f.field + '」写进请求头'));
    }
  }
  // 2026-12-26（mashangpa 第 10 题的 t）：jQuery 发每个请求之前都执行登记的回调，这一处每次都往地址后面拼一个 ?名字=；地址里只有一个、别处也没有拼它的：就是这里拼的。
  // 页面里有几份 jQuery 的，登记到哪一份上看不出来，不算
  const inUrl = f.where === 'query' ? wireFieldsOf(r).filter((g) => g.where === 'query' && g.field === f.field).length : 0;
  const onlyHook = (x: FoundWriter): boolean => !!x.w.hook && !!x.w.certain && x.w.kind === 'query-string' && inUrl === 1
    && !found.some((y) => y !== x && y.w.role !== 'elsewhere' && y.w.role !== 'after-call') && scripts.filter((sc) => /\bajaxPrefilter["']?\s*:/.test(sc.source)).length === 1;
  // 2026-12-26 用户（网易云的 params）：真正的写入在调用栈上的分支里，下面混着几十行别的脚本里同名的写入。
  // 对象的字段名和这次请求的一组字段完全一样的（{ params: …, encSecKey: … }，请求体正好是这两个）标出来：是很强的线索，但证明不了这次走了这个分支，不标成确认的
  const sent = f.path === f.field ? [...new Set(wireFieldsOf(r).filter((g) => g.where === f.where).map((g) => g.path))] : [];
  const sameKeys = (x: FoundWriter): boolean => (f.where === 'body' || f.where === 'form' || f.where === 'query') && sent.length > 1 && !!x.w.siblings
    && new Set(x.w.siblings).size === sent.length && sent.every((k) => x.w.siblings!.includes(k));
  const sure = (x: FoundWriter): boolean => x.w.role === 'last' || x.rec === 'line' || onlyHook(x);
  // 有确认的一行，或调用栈上有字段名完全一样的：不在调用栈上的收起来（网易云的会员收银台脚本里也有 7 处写 { params, encSecKey }，字段名一样的也不留在外面）
  const stray = (x: FoundWriter): boolean => !sure(x) && !x.rec && !x.pausedIn && (x.w.role === 'callback' || x.w.role === 'elsewhere' || x.w.role === 'after-call');
  const strays = found.filter(stray).length, fold = strays >= 4 && found.some((x) => sure(x) || (sameKeys(x) && !stray(x))) ? document.createElement('details') : null;
  if (fold) {
    fold.className = 'req-writers-more';
    const s = document.createElement('summary');
    s.textContent = '另外 ' + strays + ' 处也写了「' + f.field + '」，没有确认是这次请求用的';
    s.title = '它们不在这次请求的调用栈上，只是写了同名的字段。点一下展开';
    fold.append(s);
  }
  // 记录到的那次加密调用同时经过两处写入的（网易云的 encSecKey：asrsea 里 h.encSecKey = c(…)，返回以后 bc0a 再写 encSecKey: r.encSecKey）：
  // 发请求时还在调用栈上的函数在外层，写进请求的是它；已经返回的在里层，只是算出来先存着
  const live = (x: FoundWriter): boolean => x.w.role === 'last' || x.w.role === 'on-stack' || x.w.role === 'branch';
  const outer = found.find((x) => x.rec === 'line' && live(x));
  let toConfirm = !callRec.active && !found.some(sure);
  for (const x of found.slice(0, 40)) {
    const into = (...els: HTMLElement[]): void => { if (fold && stray(x)) fold.append(...els); else lines.push(...els); };
    const row = document.createElement('div');
    row.className = 'req-writer role-' + x.w.role;
    const tag = document.createElement('span');
    tag.className = 'req-tag' + (x.w.role === 'elsewhere' || x.w.role === 'after-call' ? ' lib' : '');
    // 发请求前调用过：是谁调用的（帧、函数；隔了几层时中间经过谁；在别的脚本里时写出脚本和行）、调用时用的名字（导出名、别名）；
    // 有一层没对到声明、或那次调用不一定走过的标「静态推断」。用到：是谁用到了哪个对象（都是静态推断）
    const calledAt = x.w.role === 'called-before' && x.w.callScript ? callAtText(x.w.callScript, x.w.callLine) : null;
    const calledBy = x.w.role === 'called-before'
      ? (x.w.certain ? '' : '（静态推断）') + '（帧 #' + x.w.frame + ' ' + (x.w.via || '(匿名函数)')
        + (x.w.through?.length ? '，经 ' + x.w.through.join(' → ') + ' 调到这里' : '')
        + (calledAt ? '，在 ' + calledAt.text : '') + (x.w.calledAs ? '，调用时用的名字是 ' + x.w.calledAs : '')
        + (x.w.callbackOf ? '，是它传给 ' + x.w.callbackOf + ' 的回调' : '') + (x.w.hook ? '，它发请求前会执行 ' + x.w.hook + ' 登记的回调' : '') + '）'
      : x.w.role === 'used' ? '（静态推断）（帧 #' + x.w.frame + ' ' + (x.w.via || '(匿名函数)') + ' 用到了 ' + x.w.object + '）' : null;
    tag.textContent = ROLE_TEXT[x.w.role] + (calledBy !== null ? calledBy : x.w.role === 'callback' ? '（传给 ' + (x.w.via || '别的函数') + '，发请求前执行完已返回）'
      : x.w.frame !== null && x.w.role !== 'last' && x.w.role !== 'elsewhere' ? '（帧 #' + x.w.frame + (x.w.via ? ' ' + x.w.via : '') + '）' : x.w.role === 'last' ? '（帧 #' + x.w.frame + '）' : '');
    if (ROLE_TIP[x.w.role]) tag.title = ROLE_TIP[x.w.role]!;
    // 2026-12-18 用户（match/1 的 m）：分清拼接的位置和写进请求的位置（发请求前就执行完的、调用栈上的都写；只是同名的写入不写）
    if (x.w.value && x.w.role !== 'elsewhere' && x.w.role !== 'after-call') tag.textContent += x.w.value === 'join' ? ' · 拼接位置' : ' · 写入请求位置';
    if (x.w.undecoded) tag.textContent += ' · 拼接用的函数名还没解码，按写法认的';
    if (!sure(x) && sameKeys(x)) tag.textContent += ' · 字段名和这次请求的完全一样（' + sent.slice(0, 6).join('、') + (sent.length > 6 ? '……' : '') + '）';
    if (x.rec === 'line' && outer && !live(x)) {
      tag.classList.remove('lib');
      tag.textContent = '算出来先存在这里（算出它的那次加密调用经过' + (x.w.valueAt?.name ? '给 ' + x.w.valueAt.name + ' 赋值的那一行' : '这一行') + '），再由 ' + (outer.w.fn?.name || '(匿名函数)') + ' 写进请求';
      tag.title = '这一行所在的函数发请求之前就返回了；记录到的那次加密调用的调用栈上，外层是 ' + (outer.w.fn?.name || '(匿名函数)') + '，它发请求时还在调用栈上，把这个值写进了请求（绿色的那一行）';
    } else if (x.rec === 'line' && x.w.role !== 'last' && x.w.role !== 'on-stack') {
      // 记录到的那次加密调用（返回值就是这个值）的调用栈经过这一行：这次的值就是这里写进去的，不再说「未确认」
      row.className = 'req-writer role-last';
      tag.classList.remove('lib');
      tag.textContent = '这次的值写在这里（算出它的那次加密调用经过' + (x.w.valueAt?.name ? '给 ' + x.w.valueAt.name + ' 赋值的那一行' : '这一行') + '）';
      tag.title = (x.w.role === 'branch' ? '这一行在 if 之类的分支里。发请求那一刻，调用栈上的 ' + (x.w.fn?.name || '(匿名函数)') + '（帧 #' + x.w.frame + '）已经执行到分支后面，只看调用栈定不了这次走没走这个分支；'
        : '发请求那一刻的调用栈上没有这一行（请求拦截器之类，发请求之前就执行完返回了）；') + '上面记录到的那次加密调用返回的正是这个值，它的调用栈经过' + (x.w.valueAt?.name ? '给 ' + x.w.valueAt.name + ' 赋值的那一行，这里再把 ' + x.w.valueAt.name + ' 写进请求' : '这一行');
    } else if (onlyHook(x)) {
      row.className = 'req-writer role-last';
      tag.textContent = '这次的值写在这里（' + x.w.hook + ' 登记的回调，jQuery 发每个请求之前都会执行）';
      tag.title = '发请求那一刻的调用栈上没有这一行：回调执行完就返回了。调用栈上的 ' + x.w.via + '（帧 #' + x.w.frame + '）在发出之前把登记的回调都执行一遍，这一处不在任何分支里，每次都往地址后面拼上 ' + f.field + '=；这个地址里只有一个 ' + f.field + '，代码里别处也没找到拼它的';
    } else if (x.rec === 'line' || x.rec === 'fn') {
      tag.classList.remove('lib');
      tag.textContent += x.rec === 'line' ? ' · 算出这个值的那次加密调用经过这一行' : ' · 算出这个值的那次加密调用发生在这个函数里';
    }
    if (x.pausedIn) {
      // 这次页面加载里、发这次请求之前断点停在过这个函数里：它确实执行过（是不是写给这次请求，看断点时的值）
      tag.classList.remove('lib');
      tag.textContent += ' · 发请求前断点停过这个函数';
    }
    const loc = document.createElement('span');
    loc.className = 'req-loc';
    // 原文压缩成一行时只写行号定不了位：把列也写出来
    const rawCol = x.restored ? 0 : x.w.start - (lineStartsOfScript(x.sc)[x.w.line - 1] ?? 0);
    const spot = writerSpot(x, x.w.start, '写入位置');
    loc.textContent = (x.restored ? spot.text : scriptLabel(x.sc) + ' 第 ' + pageLine(x.sc, x.w.line) + ' 行') + (rawCol >= 200 ? '第 ' + (rawCol + 1) + ' 列' : '') + (x.w.fn ? ' · ' + (x.w.fn.name || '(匿名函数)') : ' · 顶层')
      // 2026-12-07 用户（请求页四站实测）：字段名先放进变量再写的（var R = "X-Sign"; r.headers[R] = …），写明这个变量是什么
      + (x.w.keyVar ? ' · 字段名写的是变量 ' + x.w.keyVar.name + '（声明时是 ' + JSON.stringify(x.w.keyVar.value) + '）' : '');
    const code = document.createElement('code');
    code.className = 'req-writer-code';
    code.textContent = x.w.text;
    calledAt?.spot?.follow(tag);
    row.append(tag, loc, code);
    row.title = '在还原后代码里定位这一行';
    prefetchRowView(x.sc, false);
    row.addEventListener('click', spot.jump);
    spot.follow(loc);
    into(row, ...headerValueSourceLines(x));
    // 在调用栈上、但这次走没走定不了的：给一个确认的入口（记录到算出这个值的那次加密调用经过这里，就能定）
    if (toConfirm && x.w.role === 'branch') {
      toConfirm = false;
      lines.push(actionLink('要确认这次的值是不是写在这里：点这里开始记录加密调用', '这一行在 if 之类的分支里，发请求那一刻已经执行到分支后面，只看调用栈定不了这次走没走。记录加密调用以后，算出这个值的那次调用经过哪一行就看得出来（只读，不改页面）。开始以后' + recomputeHint(r, f), () => { void startCallRecording(); }));
    }
  }
  if (found.length > 40) (fold ?? { append: (e: HTMLElement) => lines.push(e) }).append(provLine('info', '……共 ' + found.length + ' 处，只列前 40 处'));
  if (fold) lines.push(fold as unknown as HTMLElement);
  out.replaceChildren(...lines);
  // 2026-12-16（match/12）：加密方式是按规则写的：写它的代码找到了，Base64 是不是浏览器自带的 btoa 做的再看一遍
  if (ruleShown) await ruleStepsByCode(ruleShown, r, f, found, prepared, () => seq === session.provSeq);
  if (hashSlot && seq === session.provSeq) {
    const hp = await hashPlaceLines(r, f, found, prepared, () => seq === session.provSeq);
    if (seq !== session.provSeq) return;
    if (hp?.length) hashSlot.replaceWith(...hp);
  }
  if (encodedSlot) {
    const el = await encodedLines(r, f, prepared, () => seq === session.provSeq);
    if (seq !== session.provSeq) return;
    encodedSlot.replaceWith(...el);
  }
  // 写入位置已经显示出来；加密方式核对完再填到值的下面
  if (!verdictPending) return;
  const verdict = await fieldVerdictLines(r, f, prepared, origin, recorded, () => seq === session.provSeq, (text) => { if (seq === session.provSeq) verdictPending.textContent = text; }, nat?.why ?? [], wasm, found);
  if (seq !== session.provSeq || !verdict) return;
  // 2026-12-18 用户（match/1 的 m）：真正算摘要的那一处（eval 出来的 window.f = hex_md5(…)）也标出来，接在加密方式后面、写入位置上面。
  // 记录到的调用已经在调用栈里标出加密位置的（绿色那一行）不再写
  if (!recorded?.located) {
    const hp = await hashPlaceLines(r, f, found, prepared, () => seq === session.provSeq);
    if (seq !== session.provSeq || !hp) return;
    verdict.push(...hp);
  }
  // 2026-12-16 用户（写在截图的值旁边）：「如果不变而且分析不出来是什么加密就变成绿色」：三次都没变过、加密方式没定下来的，值是绿色的。
  // 2026-12-17 用户（app-guestid，5 个请求都是这个值，圈出「加密方式：不确定」）：「不变的话就不用说加密方式不确定」：
  // 这一行、和下面怎么做才能确定的几行（开始记录、再发一次）都不显示
  const unsure = verdict.filter((x) => x.dataset.role === 'head' && x.classList.contains('warn') && /^加密方式/.test(x.textContent ?? ''));
  if (unsure.length && steadyField(r, f)) {
    valueBox.classList.add('steady');
    for (const x of verdict) if ((unsure.includes(x) && /不确定/.test(x.textContent ?? '')) || x.dataset.role === 'action' || x.dataset.role === 'before') x.style.display = 'none';
  }
  verdictPending.replaceWith(...verdict);
  // 2026-12-14 第 5 步：搜到的管线把那句提醒里的每一个值（同一个请求里的第二个、别的站点同名接口的也算）都逐字算出来了：
  // 长度不同是输入长短不同，不是有几条写入路径（独立复核 #6：只看「全都对上」会把没搜到的值也算进去）
  const ex = verdict.map((h) => explained.get(h)).find((x) => !!x);
  if (lenWarn && ex && vals.every((x) => ex.has(x.trim()))) { lenWarn.remove(); lines.splice(lines.indexOf(lenWarn), 1); }
}
/**
 * 2026-12-05 用户：「目标地址：https://www.ccprec.com/projectSecPage/#/cqzspl 接口地址：https://www.ccprec.com/honsanCloudAct 请求体和响应是加密的 插件没有解出来」。
 * 整段请求体是密文（二进制、整段 Base64……），没有字段名可以找写入位置。点「(正文)」：
 *   ① 值（二进制的写成十六进制）；
 *   ② 记录到的加密调用里返回了这段请求体的：加密位置、传给它的值（明文），和别的加密字段一样；
 *   ③ 只是编码的：在本地解码；
 *   ④ 在本地按标准算法解（脚本里加密调用附近的字面量、加密函数闭包里的值当密钥）；
 *   ⑤ 页面里的解密函数：请求体和返回内容常用同一套加解密（ccprec 的 { encrypt: A, decrypt: k }），用它解得出明文就是这段请求体的明文
 *      （页面自己的函数算的，算法照旧写不确定）；
 *   都不行写不确定。加密位置要记录到那次加密调用才确定：给记录加密调用的入口
 */
export async function showBodyProvenance(r: NetworkRequestInfo, f: WireField, out: HTMLElement): Promise<void> {
  const seq = ++session.provSeq;
  dropLocalJobs('field');
  dropLocalJobs('ahead');
  const alive = (): boolean => seq === session.provSeq;
  const bin = isBinaryString(f.value);
  const bytes = bin ? latin1Bytes(f.value) : null;
  const lines: HTMLElement[] = [];
  lines.push(provHead('info', '值', bytes ? binaryFacts(bytes) : valueShape(f.value).text));
  lines.push(bodyBlock(bytes ? hexDump(bytes) : f.value, { encoded: true }));
  if (r.postDataTruncated) lines.push(provLine('warn', '正文超过 32 KB，这里只有前 32 KB：解出来的明文也只有前面一段，或者解不出来'));
  const progress = (text: string): void => { if (alive()) out.replaceChildren(...lines, provLine('info', text)); };
  progress('正在核对请求体…');
  // ② 记录到的加密调用里返回了这段请求体的
  const recorded = await recordedVerdictLines(r, f, alive, progress);
  if (!alive() || !recorded) return;
  const recAt = lines.length;
  lines.push(...recorded.lines);
  if (recorded.located) {
    // 2026-12-08 用户：「加密方式要写在加密位置的前面」：没定下加密方式的，「不确定」和它的说明、加密过程插在加密位置这一段前面
    if (!recorded.settled) lines.splice(recorded.placeAt !== undefined ? recAt + recorded.placeAt : lines.length, 0, provHead('warn', '加密方式', '不确定'), ...(recorded.note ? [whyUnsure(recorded.note)] : []), ...(recorded.process ?? []));
    out.replaceChildren(...lines);
    return;
  }
  // ③ 只是编码
  if (!bin) {
    const dec = decodeOnly(f.value.trim());
    if (dec) {
      lines.push(provHead('ok', '加密方式', '没有加密，只是编码（' + dec.steps.join(' → ') + '之后就是读得通的文本）'));
      lines.push(bodyBlock(dec.text, { plain: true }));
      out.replaceChildren(...lines);
      return;
    }
  }
  // 发这次请求的调用栈上的脚本在前
  const near: Script[] = [];
  for (const fr of r.frames) { const at = frameScriptOffset(fr); if (at && !near.includes(at.sc)) near.push(at.sc); }
  if (session.activeScript && !near.includes(session.activeScript)) near.push(session.activeScript);
  const others = scripts.filter((s) => !near.includes(s) && s.source.length <= 3_000_000);
  // ④ 本地按标准算法解
  const local = await localDecrypt(f.value, [...near.slice(0, 6), ...others], new Set(), alive, progress, 'encrypt', Date.now() + 5000);
  if (!alive() || !local) return;
  if (local.hit && !local.hit.ivUnknown) {
    const h = local.hit;
    const place = local.site ? await codePlaceRows(local.site.u, { start: local.site.site.start, end: local.site.site.end, fn: local.site.site.fn ? local.site.site.fn.label : '顶层' }, '加密', 'field', alive) : [];
    if (!alive() || !place) return;
    const det = localHitLines(local, '', !place.length);
    if (!(await withParamOrigins(h, det, r, f.where + ' ' + f.path, alive, f))) return;
    lines.push(...det, ...place);
    if (h.text !== null) { lines.push(provHead('info', '解开后的明文', '', h.compressed ? { hint: '解密后还有一层 ' + h.compressed + ' 压缩，已经解压' } : {})); lines.push(bodyBlock(h.text, { plain: true })); }
    out.replaceChildren(...lines);
    return;
  }
  // ⑤ 页面里的解密函数
  progress('正在找页面里的解密函数（请求体和返回内容常用同一套加解密）…');
  const cands = await decryptCandsIn(near, others, 'field', alive, progress);
  if (!alive() || !cands) return;
  const got = cands.length && f.value.length <= 512 * 1024 ? await tryDecryptCands(f.value, cands, 'field', alive, progress) : { hit: null, tries: [] as string[] };
  if (!alive() || !got) return;
  if (got.hit) {
    const h = got.hit;
    lines.push(provHead('ok', '明文', '', { hint: candHitHint(h, '请求体') }));
    lines.push(bodyBlock(plainTextOf(h.plain, h.json), { plain: true }));
    // 2026-12-07 用户圈出「当密文解：……都解不开」：「这些不需要显示」。试过没试出来的这里也不显示
    lines.push(provHead('warn', '加密方式', '不确定'), whyUnsure('上面的明文是页面自己的函数算出来的，由此看不出它用的是什么算法'));
    if (local.used.length) lines.push(provEvidence('在本地按标准的 AES / SM4 / 3DES / DES / RC4 试了 ' + local.tried + ' 种组合，都解不开', { hide: true }));
  } else {
    const rsa = await bodyRsaLines(r);
    if (!alive()) return;
    lines.push(provHead('warn', '加密方式', '不确定'), ...rsa);
    lines.push(provEvidence('没解出来。' + (local.used.length ? '在本地按标准的 AES / SM4 / 3DES / DES / RC4 试了 ' + local.tried + ' 种组合（' + local.siteCount + ' 处加密调用附近的 ' + local.literals + ' 个字面量' + (local.live ? '、加密函数闭包里的 ' + local.live + ' 个值' : '') + '当密钥），都解不开' : '脚本里没找到写成 x.encrypt(…) 的加密调用，没有可以在本地试的密钥')
      + '；' + (cands.length ? '页面里的解密函数试了 ' + Math.min(cands.length, 16) + ' 个，都没解出明文：' + got.tries.slice(0, 4).join('；') : '页面里没找到解密函数（名字像 decrypt，或里面调用了 x.decrypt(…)）'), { hide: true }));
  }
  // 加密位置：记录到那次加密调用才确定。和别的字段一样：这次请求是记录期间发的还对不上，再发也一样，不叫用户再发
  const during = callRec.startedAt > 0 && r.time >= callRec.startedAt && (callRec.active || !callRec.stoppedAt || r.time <= callRec.stoppedAt);
  if (recorded.note) lines.push(whyUnsure(recorded.note));
  else if (during && recGone(r).n) lines.push(...goneLines(recGone(r), '加密的'));
  else if (during) lines.push(whyUnsure('这次请求是记录期间发的，记录着的 ' + (callRec.points + callRec.seeds) + ' 个函数一次都没有被调用：加密它的函数不在记录着的函数里（名字被压缩了，或算法是页面自己写的），再发请求也一样'));
  if (callRec.active) { if (!during) lines.push(beforeRecLine('让页面再发一次，再点新请求里的「(正文)」', '重新搜索、翻页或刷新页面都会再发；记录到的那次加密调用就是加密位置')); }
  // 2026-12-14 晚上用户：「遇到不确定的不要自动开启加密定位记录」：只给开始记录的入口
  else lines.push(actionLink('要确定它的加密位置：点这里开始记录加密调用', '在脚本里认出的加密、解密、摘要、签名函数上记录页面的调用（只读，不改页面）。开始以后让页面再发一次这个请求（重新搜索、翻页或刷新页面），再点新请求里的「(正文)」', () => { void startCallRecording(); }));
  out.replaceChildren(...lines);
}
