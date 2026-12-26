/**
 * 复现代码、导出函数，用断点读到的输入输出核对
 */
import { type CallValues, type PromiseResult, type ResultPart } from '../manual-panel.js';
import type { FinishOutcome } from '../../debugger/finish-call.js';
import { lineStartOffsets } from '../../../core/generator.js';
import { functionInView, isFunctionInView, mapRange } from '../../../core/pos-map.js';
import { planFunctionExport, buildExportFile, buildExportCheck, missingExternals, valueCode, exportFileName, type ExportValues, type ExportCase, type ExportExternal } from '../../../core/function-export.js';
import { readablePlain, type OutsideRef } from '../../../core/response-decode.js';
import { isBinaryString, latin1Bytes, bytesArgCode } from '../../../core/binary-payload.js';
import type { CallMatch, RecordedCall, CallSearch } from '../../../core/crypto-calls.js';
import { type MissingKinds, CONSTANT, argsOfCall, standardReproCode, reproName, classifyMissing, nodeReproFile, iv8ReproFile, libraryCallOf, libraryCallCode, recordedCases, recordedInside, recordedReturn, shownArgs, waitsForOthers, cut, DOUBT } from '../../../core/repro-code.js';
import { jsencryptKeyPem, jsencryptMethod, jsencryptReproCode } from '../../../core/jsencrypt-repro.js';
import { calleeParts, momentNote, nativeRepro, type NativeFn } from '../../../core/native-repro.js';
import { cjsCheckProgram, cjsRepro, plainJson, writeParts, type CheckOut, type Written } from '../../../core/cryptojs-call.js';
import { sameData, type CipherCall, type PageResult } from '../../../core/cipher-call.js';
import { alsoText, cipherCallCode } from '../../../core/cipher-code.js';
import type { SelectionRequest } from '../../../core/selection-eval.js';
import { type FnAt, type ExportStatic } from '../../../core/local-analysis.js';
import type { Script } from './types.js';
import { exportCode, exportDialog, exportStatus, exportTitle } from './dom.js';
import { errText, shortUrl } from './text.js';
import { rtLog } from './log.js';
import { session } from './session.js';
import { discoveredScripts, scripts } from './script-store.js';
import { callSandbox } from './format-worker.js';
import { type LocalOwner, localTry } from './local-worker.js';
import { type FnLoc, decodedSpansOf, restoredPosOf } from './selection.js';
import { type CandAt, type CandHit, callByLocation, codeKey, decryptArgs, liveScriptId, refsBy } from './decrypt-sites.js';
import { ensureRestoredView, refreshRestoredView } from './restored-view.js';
import { askToRecord, cryptoCalls } from './recording-store.js';
import { checkCases, fromRecords, nextCall, type CheckCase, type Checked } from './repro-check.js';
import { frameScriptOffset } from './field-origin.js';
import { LiveExport, npmValue, npmValues, runNpm, type Ran as SandboxRan } from './live-export.js';
import { npmOnly, rsaInstanceCheck, rsaPair, smCallCheck, type LibVerdict } from '../../../core/library-check.js';
import type { LivePlan } from '../../../core/live-code.js';
import type { LiveCall } from '../../../core/live-types.js';


// ── 2026-12-03 路线第 8 项（docs/ROADMAP.md）：返回数据解密 ──
// 先固定原始返回内容的身份（状态、类型、长度、SHA-256），分出看起来加密的部分；再在调用栈上的脚本和当前脚本的还原后代码里找解密函数，
// 在页面里只读地对加密的部分各试一次（outsideRefFor 取到的必须就是这个函数），解出明文的显示在请求旁边，可以导出解密函数（第 4 项，带上这组输入输出核对）。
// Skill：references/response-decode-playbook.md（先固定原始内容；按层还原；别把「只是编码」当成加密）
/**
 * 页面里只读调用被拒绝时：切出这个解密函数（第 4 项），读它用到的页面里的值，在沙箱里解一次。
 * 2026-12-05 ccprec：二进制的密文按 ArrayBuffer 传（axios 的 responseType: 'arraybuffer' 交给处理函数的就是它），解出来的不像明文再按 Uint8Array 试一次。
 * args：解出明文的那组输入（导出解密函数时用它核对）
 */
async function decryptInSandbox(sc: Script, o: { start: number; end: number }, view: CandAt['view'], value: string, owner: LocalOwner = 'resp', alive?: () => boolean): Promise<{ out?: string; reason?: string; args?: string }> {
  if (typeof sc.recovered !== 'string') { try { await refreshRestoredView(sc); } catch { /* 下面说明 */ } }
  const pm = restoredPosOf.get(sc);
  if (typeof sc.recovered !== 'string' || !pm) return { reason: '没有还原视图' };
  const rs = view && view.code === sc.recovered ? view.start : functionInView(pm, o.start, sc.source, sc.recovered);
  if (rs === undefined) return { reason: '在还原后代码里找不到这个函数' };
  const plan = await localTry<ReturnType<typeof planFunctionExport>>({ job: 'export-plan', code: sc.recovered, at: rs + 1 }, owner, '解密函数：切出它的代码出错');
  // 用户已经点了别的（这一类的 Worker 活被取消）：不再往下做（2026-12-06 nhsa：接着做的那一步在面板主线程上解析整个原文，2 秒）
  if (alive && !alive()) return { reason: '已经在看别的' };
  if (!plan) return { reason: '没能切出这个函数' };
  if (!plan.ok) return { reason: plan.message };
  const forms = isBinaryString(value) ? (['ArrayBuffer', 'Uint8Array'] as const) : [null];
  const { values, reasons } = await exportValuesFor(sc, plan, { args: decryptArgs(value, forms[0]), expected: 'null' }, owner, alive);
  if (alive && !alive()) return { reason: '已经在看别的' };
  // 没读到的页面里的值和原因（沙箱里报错时多半是缺了它们）
  const missing = missingExternals(plan, values).map((x) => x.name + (reasons.get(x.name) ? '：' + reasons.get(x.name) : ''));
  let last: { out?: string; reason?: string; args?: string } = { reason: '沙箱没有返回结果' };
  for (const form of forms) {
    const args = decryptArgs(value, form);
    const res: any = await callSandbox('export-run', { code: buildExportCheck(plan, values, [args]) });
    const r0 = Array.isArray(res) ? res[0] : null;
    if (!r0) { last = { reason: '沙箱没有返回结果' }; continue; }
    if (!r0.ok) { last = { reason: '沙箱里报错：' + String(r0.error).slice(0, 120) + (missing.length ? '（没读到页面里的 ' + missing.join('；') + '）' : '') }; continue; }
    last = { out: r0.value ?? 'undefined', args };
    let v: unknown;
    try { v = JSON.parse(last.out!); } catch { v = undefined; }
    if (readablePlain(typeof v === 'string' ? v : v !== undefined ? JSON.stringify(v) : '', value).readable) return last;
  }
  return last;
}
/**
 * 逐个用候选解 value（cands 已排好，最多 16 个），第一个解出明文的为准。null：用户已经点了别的。
 *   - 从外面取得到的，在页面里按这个写法只读调用（tryDecrypt）；
 *   - 取不到的（模块里的局部函数）：按定义位置找到页面里的函数对象再只读调用；
 *   - V8 的只读检查不让调用的：切出这个函数和它依赖的代码，读它用到的页面里的值，在沙箱里解（最多 4 个候选走这一步）。
 * 二进制的 value（每个字符一个字节）按 ArrayBuffer 传：axios 的 responseType: 'arraybuffer' 交给处理函数的就是它
 */
export async function tryDecryptCands(value: string, cands: CandAt[], owner: LocalOwner, alive: () => boolean, progress: (text: string) => void): Promise<{ hit: CandHit | null; tries: string[] } | null> {
  if (!session.manualPanel) return { hit: null, tries: ['没有连接调试器'] };
  const bin = isBinaryString(value);
  const argCode = bin ? bytesArgCode('ArrayBuffer', JSON.stringify(Array.from(latin1Bytes(value)))) : undefined;
  const tries: string[] = [];
  let sandboxLeft = 4;
  const byScript = new Map<Script, CandAt[]>();
  for (const x of cands.slice(0, 16)) byScript.set(x.sc, [...(byScript.get(x.sc) ?? []), x]);
  for (const [sc, list] of byScript) {
    // 每个候选从函数外面怎么取到（原文里的写法），在 Worker 里一遍算完，按脚本留着
    const rk = codeKey(sc, false, sc.source);
    const need = list.filter((x) => !refsBy.has(rk + ':' + x.o.start + ':' + x.o.end));
    if (need.length) {
      const refs = await localTry<OutsideRef[]>({ job: 'outside-refs', code: sc.source, items: need.map((x) => ({ start: x.o.start, end: x.o.end })) }, owner, '找解密函数：分析 ' + shortUrl(sc.url) + ' 出错');
      if (!alive()) return null;
      if (!refs) { for (const x of list) tries.push(x.c.label + '：没能分析它所在的脚本'); continue; }
      if (refsBy.size >= 400) refsBy.clear();
      need.forEach((x, i) => refsBy.set(rk + ':' + x.o.start + ':' + x.o.end, refs[i]));
    }
    progress('正在页面里试 ' + shortUrl(sc.url) + ' 里的解密函数（只读）…');
    // 2026-12-06 国家医保局（nhsa）：沙箱里解 doDecrypt 超时抛出来，没人接，「返回内容」一直停在「正在沙箱里解…」。
    // 每一步出错都只算这个候选没做成（写进原因），接着试下一个，最后照样写结论
    let res: Awaited<ReturnType<typeof session.manualPanel.tryDecrypt>>;
    try { res = await session.manualPanel.tryDecrypt({ url: sc.url, source: sc.source, scriptId: liveScriptId(sc) }, list.map((x) => ({ label: x.c.label, start: x.o.start, end: x.o.end, ...refsBy.get(rk + ':' + x.o.start + ':' + x.o.end)! })), value, alive, argCode); } catch (e) {
      if (!alive()) return null;
      for (const x of list) tries.push(x.c.label + '：页面里调用出错：' + errText(e));
      continue;
    }
    if (!alive()) return null;
    // 2026-12-06 nhsa：按定义位置找函数，每个候选都把 3.4 MB 的原文解析一遍（一次 0.8 秒）。同一个脚本里要找的一次找完
    const unreach = list.filter((_, i) => res[i] && res[i].out === undefined && res[i].unreachable);
    const fnOf = new Map<CandAt, FnAt | null>();
    if (unreach.length > 1) {
      const fa = await localTry<(FnAt | null)[]>({ job: 'fn-ranges', code: sc.source, ranges: unreach.map((x) => ({ start: x.o.start, end: x.o.end })) }, owner, '找解密函数：分析 ' + shortUrl(sc.url) + ' 出错');
      if (!alive()) return null;
      if (fa) unreach.forEach((x, i) => fnOf.set(x, fa[i] ?? null));
    }
    for (let i = 0; i < res.length; i++) {
      const t = res[i];
      const x = list[i];
      let source: 'page' | 'sandbox' = 'page';
      let args = decryptArgs(value, bin ? 'ArrayBuffer' : null);
      // 2026-12-05 ccprec：解密函数 k 是 webpack 模块里的局部函数，没有暂停时从外面取不到：按定义位置找到它再调用
      if (t.out === undefined && t.unreachable) {
        progress('正在按定义位置找页面里的 ' + x.c.label + '，只读地调用它…');
        let d: { out?: string; reason: string };
        try { d = await callByLocation(x, value, owner, alive, fnOf.has(x) ? fnOf.get(x) : undefined); } catch (e) { d = { reason: '按定义位置调用出错：' + errText(e) }; }
        if (!alive()) return null;
        if (d.out !== undefined) { t.out = d.out; t.where = '按定义位置找到页面里的这个函数'; }
        else t.reason = d.reason;
      }
      // 页面里的只读调用被 V8 拒绝（atob 这类浏览器自带函数、用数组构造 Uint8Array……它确认不了）：在沙箱里用导出的这个函数解
      // 收两个以上参数的（库里的 decrypt(密文, 密钥, …)）只拿这段密文在沙箱里也解不了：不切（nhsa：doDecrypt、decodeDer 各花 3～4 秒）
      if (t.out === undefined && /副作用/.test(t.reason ?? '') && x.c.params > 1) t.reason = (t.reason ?? '') + '；它收 ' + x.c.params + ' 个参数，只有这段密文解不了，不在沙箱里试';
      // 沙箱要切出函数和它依赖的代码，慢（nhsa：地图 SDK 里的 decodeStyleList 一个就 14 秒）：只给调用栈上的脚本里的候选
      else if (t.out === undefined && /副作用/.test(t.reason ?? '') && x.near === false) t.reason = (t.reason ?? '') + '；它不在发这个请求的调用栈上的脚本里，不在沙箱里试';
      else if (t.out === undefined && /副作用/.test(t.reason ?? '') && sandboxLeft > 0) {
        sandboxLeft--;
        progress('正在沙箱里解：页面里只读调用 ' + x.c.label + ' 被 V8 拒绝，切出它和它依赖的代码、读它用到的页面里的值…');
        let sb: { out?: string; reason?: string; args?: string };
        try { sb = await decryptInSandbox(sc, x.o, x.view, value, owner, alive); } catch (e) { sb = { reason: errText(e) }; }
        if (!alive()) return null;
        if (sb.out !== undefined) { t.out = sb.out; t.where = '沙箱'; source = 'sandbox'; if (sb.args) args = sb.args; }
        else t.reason = (t.reason ?? '') + '；沙箱里也没解成：' + sb.reason;
      }
      if (t.out === undefined) { tries.push(x.c.label + '：' + (t.reason ?? '没做成')); continue; }
      let v: unknown;
      try { v = JSON.parse(t.out); } catch { v = undefined; }
      const plain = typeof v === 'string' ? v : v !== undefined ? JSON.stringify(v) : '';
      const rd = readablePlain(plain, value);
      if (!rd.readable) { tries.push(x.c.label + '：解出来的不像明文' + (source === 'sandbox' ? '（沙箱）' : '')); continue; }
      return { hit: { sc, c: x.c, o: x.o, view: x.view, out: t.out, plain, json: typeof v === 'string' ? rd.json : v, where: t.where ?? '', ref: t.ref ?? x.c.label, source, args }, tries };
    }
  }
  return { hit: null, tries };
}

// ── 2026-12-02 路线第 4 项（docs/ROADMAP.md）：导出这个函数，用断点读到的输入输出核对 ──
// 切出（function-export.ts）→ 对回原文 → 暂停时在这个函数的帧里读输入与外部名字的值、页面里只读调用得到结果（manual-panel.exportProbe）
// → 沙箱里运行导出的代码（没读到值的页面名字遮成 undefined）→ 结果相同才算通过
export let exportFile: { name: string; text: string } | null = null;
let exportSeq = 0;
/** act：这一行后面的按钮 */
type ExportLine = { kind: 'ok' | 'bad' | 'warn' | 'info'; text: string; act?: { label: string; title: string; run: () => void } };
export function showExport(title: string, lines: ExportLine[], file: { name: string; text: string } | null): void {
  exportTitle.textContent = title;
  exportStatus.replaceChildren(...lines.map((l) => { const d = document.createElement('div'); d.className = l.kind; d.textContent = l.text;
    if (l.act) { const b = document.createElement('button'); b.className = 'btn btn-sm'; b.textContent = l.act.label; b.title = l.act.title; b.addEventListener('click', l.act.run); d.append(b); }
    return d; }));
  const copy = document.getElementById('export-copy') as HTMLButtonElement;
  // 「已复制」说的是上一份
  if (file?.text !== exportFile?.text) copy.textContent = '复制';
  exportFile = file;
  exportCode.textContent = file ? file.text : '';
  copy.disabled = !file;
  exportDialog.hidden = false;
}
/** 关掉对话框：正在做的都不要了，也不再等页面走完那一句 */
export function closeExport(): void {
  exportDialog.hidden = true;
  exportSeq++;
  session.manualPanel?.cancelFinish();
}
function describeExternal(x: ExportExternal): string {
  return x.uses.length && x.uses[0] !== x.name ? x.name + '（' + x.uses.join('、') + '）' : x.name;
}
/** 导出时已知的一组输入输出与它的来源：page 页面里只读调用算的；pause 断点时变量的值；sandbox 沙箱里算的（没在页面里核对过） */
type KnownCase = { args: string; expected: string; source: 'page' | 'pause' | 'sandbox'; note?: string };
/** 导出函数要用的页面里的值：右栏函数与外部名字对回原文（取原名），再在页面里只读地读 */
async function exportValuesFor(sc: Script, plan: Extract<ReturnType<typeof planFunctionExport>, { ok: true }>, known?: { args: string; expected: string | null }, owner: LocalOwner = 'field', alive?: () => boolean) {
  const pm = restoredPosOf.get(sc);
  const fnR = pm ? mapRange(pm, 'gen-to-input', plan.target.start, plan.target.end, sc.source) : null;
  // 外部名字在页面里的原名：右栏改过名的，按声明位置对回原文取那里的名字
  const origOf = (x: ExportExternal): string => {
    if (x.kind === 'global' || !pm || x.declStart < 0) return x.name;
    const r = mapRange(pm, 'gen-to-input', x.declStart, x.declStart + 1, sc.source);
    const m = r ? /^[\p{L}_$][\p{L}\p{N}_$]*/u.exec(sc.source.slice(r.start, r.start + 200)) : null;
    return m ? m[0] : x.name;
  };
  const reads = plan.externals.map((x) => ({ x, orig: origOf(x) }));
  // 2026-12-03 路线第 8 项：known 是返回内容与解出的明文（导出解密函数时），没有暂停在这个函数里也能核对
  // 2026-12-06 nhsa（8d 实测）：没有暂停时 exportProbe 每次在面板主线程上解析整个原文（3.4 MB，一次 1.5～1.8 秒）。要在原文上看的几样先在 Worker 里看好
  const pre = fnR && session.manualPanel ? await localTry<ExportStatic>({ job: 'export-static', code: sc.source, start: fnR.start, end: fnR.end }, owner, '导出函数：分析 ' + shortUrl(sc.url) + ' 出错') : null;
  // 要这些值的那次分析已经不要了（Worker 活被取消）：不在页面里读，也不退回主线程上解析
  if (alive && !alive()) return { fnR, probe: null, values: {} as ExportValues, reasons: new Map<string, string>() };
  const probe = fnR && session.manualPanel ? await session.manualPanel.exportProbe({ url: sc.url, source: sc.source, scriptId: liveScriptId(sc) }, fnR.start, fnR.end, reads.map((r) => ({ name: r.orig, kind: r.x.kind })), known, pre) : null;
  const values: ExportValues = {};
  const reasons = new Map<string, string>();
  for (const r of reads) {
    const v = probe?.values[r.orig];
    if (v && 'json' in v) values[r.x.name] = v.json;
    else if (v) reasons.set(r.x.name, v.reason);
  }
  return { fnR, probe, values, reasons };
}
export async function exportFunctionAt(sc: Script, offset: number, known?: KnownCase): Promise<void> {
  const seq = ++exportSeq;
  const code = sc.recovered as string;
  const plan = planFunctionExport(code, offset);
  if (!plan.ok) { showExport('导出函数', [{ kind: 'bad', text: plan.message }], null); return; }
  const title = '导出 ' + plan.target.label;
  showExport(title, [{ kind: 'info', text: '正在切出代码、读取断点时的值…' }], null);
  const { fnR, probe, values, reasons } = await exportValuesFor(sc, plan, known);
  if (seq !== exportSeq) return;
  const cases: ExportCase[] = probe && probe.args !== null ? [{ args: probe.args, ...(probe.expected !== null ? { expected: probe.expected } : {}) }] : [];
  const line = fnR ? sc.source.slice(0, fnR.start).split('\n').length : 0;
  const text = buildExportFile(plan, values, cases, sc.url + (line ? ' 第 ' + line + ' 行' : ''));
  const file = { name: exportFileName(plan), text };
  const lines: ExportLine[] = [];
  const deps = plan.pieces.filter((p) => p.name !== plan.target.label && p.name !== plan.target.methodKey).map((p) => p.name);
  lines.push({ kind: 'info', text: '切出 ' + plan.pieces.length + ' 段代码' + (deps.length ? '（依赖：' + deps.slice(0, 12).join('、') + (deps.length > 12 ? ' 等' : '') + '）' : '') + (plan.renamed.length ? '；同名改名：' + plan.renamed.map((r) => r.from + ' → ' + r.to).join('、') : '') });
  const got = plan.externals.filter((x) => x.name in values);
  if (got.length) lines.push({ kind: 'info', text: '断点时页面里的值写进了文件：' + got.map((x) => x.name).join('、') });
  const missing = missingExternals(plan, values);
  if (missing.length) lines.push({ kind: 'warn', text: '缺页面环境，导出的代码还不能单独运行：' + missing.map((x) => describeExternal(x) + (reasons.has(x.name) ? '——' + reasons.get(x.name) : '')).join('；') });
  if (!fnR) lines.push({ kind: 'warn', text: '右栏这段对不回原文，没法在页面里读值核对' });
  else if (!probe) lines.push({ kind: 'warn', text: '没有暂停：在这个函数里下断点，停下后再导出，插件会读这次调用的输入、在页面里算出结果来核对' });
  else {
    if (probe.argsError) lines.push({ kind: 'warn', text: probe.argsError });
    if (probe.expectedError) lines.push({ kind: 'warn', text: probe.expectedError });
  }
  if (probe && probe.args !== null && probe.expected !== null) {
    try {
      const res: any = await callSandbox('export-run', { code: buildExportCheck(plan, values, [probe.args]) });
      if (seq !== exportSeq) return;
      const r0 = Array.isArray(res) ? res[0] : null;
      if (!r0) lines.push({ kind: 'bad', text: '沙箱没有返回结果' });
      else if (!r0.ok) lines.push({ kind: 'bad', text: '❌ 导出的代码在沙箱里报错：' + String(r0.error).slice(0, 200) + (missing.length ? '（缺的页面环境见上）' : '') });
      else if ((r0.value ?? 'undefined') === probe.expected && known?.source === 'sandbox') lines.push({ kind: 'warn', text: '这组输入输出是沙箱算的（页面里只读调用解密函数被 V8 拒绝，例如用了 atob），不是页面算的：这里只说明导出的文件能单独算出同样的结果。在处理返回的地方下断点，断点时的变量与这段明文一致时，才算与页面核对过' });
      else if ((r0.value ?? 'undefined') === probe.expected && known?.source === 'pause') lines.push({ kind: 'ok', text: '✅ 核对通过：' + (known.note ?? '断点时的变量') + '（页面算出的明文）与导出的代码在沙箱里算出的结果一致' });
      else if ((r0.value ?? 'undefined') === probe.expected) lines.push({ kind: 'ok', text: '✅ 核对通过：' + (probe.frame ?? '') + ' 这次调用的输入，导出的代码在沙箱里算出的结果与页面一致' });
      else lines.push({ kind: 'bad', text: '❌ 结果不一致：页面 ' + probe.expected.slice(0, 120) + '，导出的代码 ' + String(r0.value).slice(0, 120) });
    } catch (e: any) {
      lines.push({ kind: 'bad', text: '沙箱运行失败：' + String(e?.message ?? e) });
    }
  }
  showExport(title, lines, file);
  rtLog('info', title + '：' + lines.map((l) => l.text).join(' / '));
}
/**
 * 2026-12-09 用户（知网登录：断点停在 var signature = md5(signatureold) 这一行，选中 md5 悬停，提示框里函数代码下面圈了一个空位写「复现代码」）：
 * 「像这种对加密参数加密的函数这里能不能加个复现代码？如果需要补环境的话用iv8，你默认我本地有crypto-js、npm install jsencrypt这些库」。
 * ① 断点处这次调用的输入、页面只读调用一次算出的结果（manualPanel.evaluateCall）；
 * ② 拿输入在本地按标准算法重算出了页面的结果（Worker 里的 matchCalls）：照用户自己的复现.js 用 crypto-js / sm-crypto 写（repro-code.ts）；
 * ③ 不是标准算法：切出页面里这个函数和它依赖的代码（同「导出这个函数」），页面加载的 crypto-js、jsencrypt、sm-crypto 换成 require，
 *    还缺浏览器环境的写成 iv8 的 Python 脚本；只用纯 JS 的在沙箱里用同一组输入跑一次，和页面算出的比。
 * 2026-12-16 用户（剑鱼标讯 await J.AESDecrypt(c, t)）：这次调用返回的是 Promise 的，① 等它完成（awaitedResult）；标准的加密、解密（AES-CTR……）看值认出来，
 * 写成 Node 里直接能跑的；③ 里 async 的函数要等它完成，靠 iframe、Worker 算的不给跑不了的代码
 */

/**
 * 这次调用返回的是 Promise：页面停着时不会完成。让页面自己把这一句走完（不另外再调用一次），停在后一句，读它 await 得到的。
 * doubt：拿到了，没能认定是这组输入的结果，为什么；moved：页面因此走到了哪；unheard：没有拿到结果的原因；threw：这次调用抛的异常；
 * again：点的时候读到的输入不是这次调用的，要重新点
 */
async function awaitedResult(p: PromiseResult, title: string, seq: number): Promise<{ json: string | null; doubt: string; moved: string; unheard: string; threw?: string; again?: string }> {
  if (p.at === 'ready') return { json: p.json, doubt: p.doubt, moved: '', unheard: '' };
  if (p.at === 'no') return { json: null, doubt: '', moved: '', unheard: p.reason };
  // 继续以后可能马上又停在用户别的断点上：看停的是不是点的时候那一次
  const first = session.rtPauseInfo;
  let shown = '';
  const say = (): void => {
    const text = session.rtIsPaused && session.rtPauseInfo !== first ? '页面停在了别的断点上：让它继续运行，走完这一句以后接着复现' : '它返回的是 Promise，页面停着时不会完成。正在让页面把这一句走完，读它 await 得到的结果…';
    if (text === shown || seq !== exportSeq) return;
    shown = text;
    showExport(title, [{ kind: 'info', text }], null);
  };
  say();
  const tick = window.setInterval(say, 300);
  let o: FinishOutcome;
  try { o = await session.manualPanel!.finishCall(p.ticket); } finally { window.clearInterval(tick); }
  const paused = 'paused' in o && o.paused;
  // 结果先到，这次停随后才交给面板：等它来，后面要在停着的帧里读值
  for (let i = 0; paused && i < 40 && !session.rtIsPaused; i++) await new Promise((r) => setTimeout(r, 50));
  // 页面一停下，DevTools 自己就切到「源代码」，盖住这个对话框；插件切不回来（ExtensionPanel.show 只在用户点 DevTools 里的链接时有效，Chrome 159 实测）。写一句，用户回来时看得到为什么
  const front = '（DevTools 因此切到了「源代码」）';
  if (o.status === 'changed') return { json: null, doubt: '', moved: '', unheard: '', again: '页面走到这次调用时，参数和点的时候不一样了（断点以后又改过，或者是另一次调用）。页面现在停在它上面' + front + '：重新选中它，再点「复现代码」，就用现在的参数' };
  const moved = o.status === 'gone' ? '' : o.status === 'skipped' ? '页面停在了后面' + front : paused ? '页面已经走完这一句，停在它后面' + front : '页面已经继续运行';
  if (o.status === 'value') return { json: o.json, doubt: o.sure ? '' : p.ticket.spec.loose || '这个函数可能同时在跑几次', moved, unheard: '' };
  return { json: null, doubt: '', moved, ...(o.status === 'threw' ? { threw: o.text } : {}), unheard: o.status === 'threw' ? '这次调用抛了异常' + (o.text ? '：' + o.text : '') + (o.sure ? '' : DOUBT) : o.status === 'skipped' ? '页面走过去了，这次没有调用它（条件不成立，或者用了别的值）'
    : o.status === 'timeout' ? (o.called ? '页面运行了 15 秒，这一句还没有走完（也可能抛了异常）' : '页面运行了 15 秒，没有用断点时的输入走到这次调用') : o.reason };
}
/** 读到的只是结果的一部分时（(await f()).data、const { data } = await f()、JSON.parse(await f())）：从整个结果里取同样的一部分 */
function partOf(whole: unknown, part: ResultPart): unknown {
  let v: any = whole;
  for (const k of part.path) v = v?.[k];
  if (part.parsed) { try { v = JSON.parse(v); } catch { return undefined; } }
  return part.keys && v && typeof v === 'object' ? Object.fromEntries(part.keys.map((k) => [k, v[k]])) : v;
}
/** 原文里的这次调用在右栏里的写法；对不上的空着 */
function callInRight(sc: Script, at: { start: number; end: number }): string {
  const pm = restoredPosOf.get(sc), right = sc.recovered, m = pm && typeof right === 'string' ? mapRange(pm, 'input-to-gen', at.start, at.end, right) : null, text = m?.exact ? right!.slice(m.start, m.end).trim() : '';
  return text.endsWith(')') && calleeParts(text) ? text : '';
}
/** 每个参数的写法：用右栏里的（time，不是 _0x1167c7）；写死的值、右栏里对不上的照原来的 */
function argTextsInRight(sc: Script, call: Extract<CallValues, { ok: true }>): string[] {
  const shown = call.via ? argsOfCall(callInRight(sc, call), call.argTexts.length) : null;
  return shown ? call.argTexts.map((text, i) => (CONSTANT.test(text) ? text : shown[i])) : call.argTexts;
}
// ── 2026-12-25 用户（mashangpa 第 7 题）：encodeURIComponent(CryptoJS.SHA256(m2 + "xxoo")) 里的两个函数「复现代码还是没有成功」 ──
type Ran = { written: Written; out: CheckOut; files: { url: string; name: string }[] };
/** 拆开的调用写成代码，在沙箱里用 npm 的 crypto-js、页面自己的各算一次。跑不了的 null */
async function runComposed(sc: Script, c: NonNullable<Extract<CallValues, { ok: true }>['composed']>): Promise<Ran | null> {
  const written = writeParts(c.part, c.whole ? callInRight(sc, c.part.span) : '');
  // 页面里的 crypto-js：先只用它的函数所在的那个文件；分成几个文件的（core.js、sha256.js），按顺序一起跑
  const at = c.lib?.at ? discoveredScripts.get(c.lib.at.scriptId) : undefined, own = at && typeof at.source === 'string' ? { url: at.url, source: at.source } : null;
  const all = c.lib ? scripts.filter((x) => x.source.length < 6_000_000 && (/_createHelper|_createHmacHelper|BlockCipherMode/.test(x.source) || (/CryptoJS/.test(x.source) && /[._](?:enc|mode|pad|format|algo)\.\w+\s*=[^=]/.test(x.source)))) : [], sets = [...(own ? [[own]] : []), ...(all.length > 1 || (all.length && !own) ? [all] : [])];
  try {
    const npm = c.lib ? (await import('crypto-js/crypto-js.js?raw')).default : null;
    const out = await callSandbox('export-run', { code: cjsCheckProgram(written, { npm, pages: sets.map((x) => x.map((f) => f.source)), live: c.live }) }) as CheckOut | null;
    if (!out?.npm) return null;
    // 网址里的 ?v=1 不是文件名的一部分
    return { written, out, files: (out.page ? sets[out.from] : own ? [own] : []).map((f) => ({ url: f.url, name: (f.url.split(/[?#]/)[0].split('/').pop() || 'crypto-js.js').replace(/[^\w.$-]+/g, '_') })) };
  } catch (e: any) { rtLog('warn', '复现代码：核对 crypto-js 出错：' + String(e?.message ?? e)); return null; }
}
/** 整个调用都拆开写了的：写出来，true。跑不了的 false，照别的办法做 */
async function showComposed(title: string, seq: number, sc: Script, call: Extract<CallValues, { ok: true }>, shown: string, callAt: string): Promise<boolean> {
  const c = call.composed;
  if (!c?.whole) return false;
  const ran = await runComposed(sc, c);
  if (seq !== exportSeq) return true;
  if (!ran) return false;
  const r = cjsRepro({ part: c.part, written: ran.written, out: ran.out, callText: callInRight(sc, c.part.span) || shown, callAt, pageFiles: ran.files, note: momentNote(call.moment) });
  if (!r) return false;
  showExport(title, r.lines, r.file);
  rtLog('info', title + '：' + r.lines.map((l) => l.text).join(' / '));
  return true;
}
/** 只有参数要拆的（md5(CryptoJS.SHA256(x).toString())）：参数在本地算好，接着照读到的一样做。返回要说明的 */
async function fillArgs(sc: Script, call: Extract<CallValues, { ok: true }>): Promise<ExportLine[]> {
  const c = call.composed;
  if (!c || c.whole || call.args !== null) return [];
  const o = (await runComposed(sc, c))?.out, got = o?.page?.ok ? o.page : o?.npm;
  if (!o || !got?.ok || !got.json || !plainJson(got.json)) return [];
  if (o.again.json !== o.npm.json) { call.argsReason = '参数里有随机数，每次算出来都不一样'; return []; }
  call.args = got.json;
  call.expectedReason ??= 'V8 认为调用它会有副作用，没有调用';
  return [{ kind: 'info', text: '参数里有 V8 不让读的调用，这次的输入是在本地算的' + (c.lib ? '（用' + (o.page?.ok ? '页面自己的' : ' npm 的') + ' crypto-js）' : '') + '：' + cut(got.json, 160) }];
}
/**
 * 2026-12-24 用户：「悬停选中浏览器原生函数调用（如 btoa(time)）时也显示「复现代码」，点击后用断点这次调用的实参生成可运行的复现代码」。
 * 浏览器自带的函数没有代码可以切：读这次调用的实参、页面只读调用一次的结果，写法见 native-repro.ts。返回 Promise 的不让页面往下走
 */
export async function reproduceNativeAt(s: { native: NativeFn; req?: SelectionRequest; shown: string; sc: Script | null }): Promise<void> {
  const seq = ++exportSeq, { sc, native: fn } = s, title = '复现 ' + (fn.standard ?? (fn.name || '浏览器自带的函数'));
  showExport(title, [{ kind: 'info', text: '正在读断点时这次调用的输入…' }], null);
  const call = sc && s.req && session.manualPanel ? await session.manualPanel.evaluateCall({ url: sc.url, source: sc.source, scriptId: sc.scriptId }, s.req, decodedSpansOf.get(sc) ?? [], true) : null;
  if (seq !== exportSeq) return;
  if (!sc || !s.req || !call || !call.ok || !call.native) { showExport(title, [{ kind: 'bad', text: (call && !call.ok ? call.reason : '没有暂停，读不到这次调用的输入') + '。没有生成代码' }], null); return; }
  // 被调函数的写法：选中的那一栏里显示的名字；那里还是没解码的写法、经代理函数转发的（O.f(btoa, t)）用执行的那一个
  const own = calleeParts(call.native.callee), shown = calleeParts(s.shown), name = shown && !call.via?.hops && (!shown.object || shown.prop) ? shown : own, p = call.promise;
  const callAt = shortUrl(sc.url) + ' 第 ' + sc.source.slice(0, Math.max(0, s.req.approxStart)).split('\n').length + ' 行';
  if (await showComposed(title, seq, sc, call, s.shown, callAt)) return;
  const filled = await fillArgs(sc, call);
  if (seq !== exportSeq) return;
  const argTexts = argTextsInRight(sc, call);
  const { lines, file } = nativeRepro({
    fn, callee: name?.text ?? call.callee, argTexts, args: call.args, argsReason: call.argsReason, self: call.native.self, moment: call.moment,
    result: call.expected ?? (p?.at === 'ready' && !p.part.path.length && !p.part.parsed && !p.doubt ? '[' + p.json + ']' : null), resultReason: call.expectedReason, promise: !!p,
    callAt,
  });
  lines.push(...filled);
  showExport(title, lines, file);
  rtLog('info', title + '：' + lines.map((l) => l.text).join(' / '));
}
/** 切出的代码和页面返回的比过以后写的那一行。which：用的是页面哪几次的输入 */
function checkedLine(r: Checked, which: string, plan: Extract<ReturnType<typeof planFunctionExport>, { ok: true }>): ExportLine {
  if (r.status === 'same') return { kind: 'ok', text: '✅ ' + which + '，切出的代码在沙箱里算出的和页面算出的一样' };
  if (r.status === 'varies') return { kind: 'info', text: '切出的代码用同样的输入，每次算出的都不一样（带随机数），没法和页面算出的逐字比' };
  if (r.status === 'failed') return { kind: 'bad', text: '❌ ' + which + '，切出的代码在沙箱里报错：' + r.why };
  return { kind: 'bad', text: '❌ 结果不一致：' + which + '，页面 ' + r.page.slice(0, 120) + '，切出的代码 ' + r.out.slice(0, 120) + (plan.externals.length ? '（它用到的外面的变量后来变过，也会不一样）' : '') };
}
type ReproAt = { fn: FnLoc; req?: SelectionRequest; shown: string; sc: Script | null };
type OkPlan = Extract<ReturnType<typeof planFunctionExport>, { ok: true }>;
/** 切出来的代码。live：从停着的函数对象出发取的（live-export.ts），不是在还原后的代码上切的 */
interface Cut { plan: OkPlan; values: ExportValues; reasons: Map<string, string>; c: ExportCase | null; live: LivePlan | null }
export async function reproduceAt(s: ReproAt): Promise<void> {
  const seq = ++exportSeq, opened: LiveExport[] = [];
  try { await reproduceCall(s, seq, opened); } finally { for (const x of opened) void x.close(); }
}
async function reproduceCall(s: ReproAt, seq: number, opened: LiveExport[]): Promise<void> {
  const sc = s.sc;
  const named = /^[A-Za-z_$][\w$]*(\.[A-Za-z_$][\w$]*)*$/.test(s.shown) ? s.shown : '';
  const title = '复现 ' + (named || '这个函数');
  showExport(title, [{ kind: 'info', text: '正在读断点时这次调用的输入…' }], null);
  // ① 这次调用
  const call = sc && s.req && session.manualPanel ? await session.manualPanel.evaluateCall({ url: sc.url, source: sc.source, scriptId: sc.scriptId }, s.req, decodedSpansOf.get(sc) ?? []) : null;
  if (seq !== exportSeq) return;
  // 经混淆器的代理函数调用的（原文 O.f(md5, t)）：和右栏一样写成 md5(t)
  const argTexts = sc && call && call.ok ? argTextsInRight(sc, call) : [];
  const lineIn = (src: string, offset: number): number => src.slice(0, Math.max(0, offset)).split('\n').length;
  const callAt = sc && s.req ? shortUrl(sc.url) + ' 第 ' + lineIn(sc.source, s.req.approxStart) + ' 行' : '';
  if (call && !call.ok && call.lib) { showExport(title, [{ kind: 'bad', text: call.reason + '。没有生成代码' }], null); return; }
  if (sc && call && call.ok && await showComposed(title, seq, sc, call, s.shown, callAt)) return;
  const filled = sc && call && call.ok ? await fillArgs(sc, call) : [];
  if (seq !== exportSeq) return;
  const alive = (): boolean => seq === exportSeq;
  /** 从停着的这个函数对象出发取代码；用到时才打开。读不了的 null */
  let liveOnce: Promise<{ at: LiveCall; x: LiveExport } | null> | null = null;
  const live = (): Promise<{ at: LiveCall; x: LiveExport } | null> => (liveOnce ??= (async () => {
    if (!sc || !s.req || !session.manualPanel) return null;
    const at = call && call.ok ? call.live ?? null : await session.manualPanel.liveTarget({ url: sc.url, source: sc.source, scriptId: sc.scriptId }, s.req, decodedSpansOf.get(sc) ?? []);
    if (!at) return null;
    const names = (named || (call && call.ok ? call.callee : '')).match(/[\p{L}_$][\p{L}\p{N}_$]*/gu) ?? [], x = await LiveExport.open(at, { name: names[names.length - 1] ?? 'fn', owner: names.length > 1 && names[names.length - 2] !== 'this' ? names[names.length - 2] : 'self' }, alive);
    if (typeof x === 'string') { rtLog('warn', title + '：读停着的函数出错：' + x); return null; }
    opened.push(x);
    return { at, x };
  })());
  // 参数是 V8 不让读的调用（hoo(callback(arg2))）：切出它用到的页面代码，在沙箱里算
  if (call && call.ok && call.args === null) {
    const l = await live();
    if (l && !l.x.argsRead) {
      showExport(title, [...filled, { kind: 'info', text: '参数里有 V8 不让读的调用，正在切出它用到的代码，在沙箱里算…' }], null);
      const got = await l.x.argsInSandbox();
      if (seq !== exportSeq) return;
      if ('json' in got && got.json !== null) {
        call.args = got.json;
        filled.push({ kind: 'info', text: '参数里有 V8 不让读的调用，这次的输入是用切出的页面代码在沙箱里算的' + (got.clock ? '（它用到了当前时间，和页面这次传的可能不一样）' : '') + '：' + cut(got.json, 160) });
        const back = await session.manualPanel!.readIn(l.at, l.at.callee + '(' + valueCode(got.json).replace(/^\[|\]$/g, '') + ')');
        if (seq !== exportSeq) return;
        if ('json' in back) call.expected = back.json; else call.expectedReason = back.reason;
      } else if ('json' in got) filled.push({ kind: 'info', text: '参数里 V8 不让读的调用，值是用切出的页面代码在沙箱里算的' + (got.clock ? '（它用到了当前时间，和页面这次传的可能不一样）' : '') });
      else call.argsReason = (call.argsReason ?? '') + '；' + got.reason;
    }
  }
  const ds = discoveredScripts.get(s.fn.scriptId);
  const fsc = ds && typeof ds.source === 'string' ? scripts.find((x) => x.url === ds.url && x.source === ds.source) : scripts.find((x) => x.scriptId === s.fn.scriptId);
  const sl = ds?.startLine ?? fsc?.startLine ?? 0;
  const fnAt = fsc ? shortUrl(fsc.url) + ' 第 ' + (s.fn.lineNumber - sl + 1) + ' 行' : '';
  let args: unknown[] | null = null;
  let expected: unknown;
  let haveExpected = false;
  if (call && call.ok) { try { const v = call.args !== null ? JSON.parse(call.args) : null; if (Array.isArray(v)) args = v; } catch { /* 读到的不是 JSON */ } }
  // 页面算出的结果：只读调用一次；V8 不让（用了 btoa、随机数……）时，用「记录加密调用」记到的同一个函数、同样输入的那次调用的返回值
  let expectedJson: string | null = call && call.ok ? call.expected : null;
  let fromRecord = false, noRecord = '';
  /** 「记录加密调用」记到的、页面用别的输入调用它的几次 */
  let records: CheckCase[] = [];
  // 返回的是 Promise：等它完成。只读到一部分的，照函数返回的样子写成整个（JSON.parse 过的写不回原文）
  const promise = call && call.ok ? call.promise : null, part: ResultPart = promise && promise.at !== 'no' ? promise.part : { path: [], parsed: false };
  let got: PageResult | null = null, doubt = '', moved = '', unheard = '', threw: string | undefined;
  if (promise) {
    const r = await awaitedResult(promise, title, seq);
    if (seq !== exportSeq) return;
    if (r.again) { showExport(title, [{ kind: 'warn', text: r.again }], null); return; }
    // doubt：读到的没能核对出是断点时这一次的。本地算得出一样的就是同样的输入；没有算、算出来不一样的，照实写
    ({ doubt, moved, unheard, threw } = r);
    if (r.json !== null && r.json !== 'undefined') {
      const value: unknown = JSON.parse(r.json);
      got = { value, ...part };
      expectedJson = part.parsed ? null : JSON.stringify([...part.path].reverse().reduce<unknown>((v, k) => ({ [k]: v }), value));
    } else expectedJson = part.path.length || part.parsed ? null : r.json;
  }
  // 返回 Promise 的：没等到结果、又不是抛了异常的，也看记录里有没有同一次；记录里只有文字，只读到一部分的对不上
  if (sc && call && call.ok && args && expectedJson === null && (!promise || (!got && threw === undefined))) {
    const { site } = call, at = frameScriptOffset(s.fn);
    if (at) askToRecord(at.sc, at.offset);
    const ps = at ? await localTry<(string[] | null)[]>({ job: 'fn-params', code: at.sc.source, offsets: [at.offset] }, 'field', '复现代码：看函数的参数出错') : null;
    if (seq !== exportSeq) return;
    // 多传了参数的（从 arguments 里取），记录里没有
    if (args.length <= (ps?.[0]?.length ?? -1)) records = fromRecords(recordedCases(cryptoCalls, s.fn, ps![0], !!promise));
    const rec = part.path.length || part.parsed ? { no: '' } : recordedReturn(cryptoCalls, s.fn, { args, argTexts, params: ps?.[0] ?? null, awaited: !!promise, hops: call.via?.hops ?? 0,
      here: (fr) => { const c = frameScriptOffset(fr); return !!c && !!site && c.sc.url === sc.url && c.sc.source === sc.source && c.offset >= site.from && c.offset < site.to; } });
    if ('json' in rec) { expectedJson = rec.json; fromRecord = true; if (promise) { got = { value: JSON.parse(rec.json) }; unheard = ''; } }
    else noRecord = rec.no ? '。' + rec.no : records.length ? '' : '。开着「记录加密调用」让页面再调用它一次（输入不用一样），再点「复现代码」就能核对';
  }
  if (expectedJson !== null && expectedJson !== 'undefined') { try { expected = JSON.parse(expectedJson); haveExpected = true; } catch { /* 同上 */ } }
  const callee = named || (call && call.ok ? call.callee : '');
  const whose = fromRecord ? '「记录加密调用」记到的那次调用（输入和断点时这次相同）' : '断点时这次调用的输入';
  const by = promise ? '页面 await 得到的' : '页面算出的', movedLine: ExportLine[] = [...filled, ...(moved ? [{ kind: 'info' as const, text: moved }] : [])];
  // 写给人看的照右栏：原文还是混淆的写法时，看不出参数是怎么拼的
  const pmHere = sc && restoredPosOf.get(sc), rAt = sc && pmHere && typeof sc.recovered === 'string' && call && call.ok && !call.via ? mapRange(pmHere, 'input-to-gen', call.start, call.start + 1, sc.recovered) : null;
  const shownTexts = sc && args && rAt?.exact ? shownArgs(sc.recovered!, rAt.start, named, args.length) : null;
  /** 认出算法靠的不是页面这次的结果时，说清页面的为什么没有拿到（可能这次根本没有调用它） */
  const noPage: ExportLine[] = promise && unheard ? [{ kind: 'info', text: '没有拿到页面这次的结果：' + unheard + noRecord }] : [];
  const reproArgs = (args ?? []).map((v, i) => ({ text: shownTexts?.[i] ?? argTexts[i] ?? '', value: v }));
  /** 拿输入按标准的摘要算法算，和返回值一样的那一种 */
  const digestOf = async (rc: RecordedCall): Promise<CallMatch | undefined> => {
    const value = rc.ret?.s;
    if (value === undefined || value.length < 8) return undefined;
    const search = await localTry<CallSearch>({ job: 'match-calls', value, calls: [rc], findings: [], maxMs: 1500, slice: false }, 'field', '复现代码：按标准算法核对出错');
    return search?.matches.find((x) => x.how === 'recomputed');
  };
  /** 断点时这次的输入按标准算法算，和 value 一样：写成库的调用。from：value 不是页面这次算出的时，怎么来的 */
  const showDigest = async (value: unknown, from?: string): Promise<boolean> => {
    if (!(call && call.ok && args) || typeof value !== 'string') return false;
    const m = await digestOf({ id: 0, args: args.map((v, i) => ({ name: argTexts[i] ?? 'arg' + (i + 1), frame: 0, ...(typeof v === 'string' ? { s: v } : {}) })), ret: { s: value } });
    if (seq !== exportSeq) return true;
    const std = m ? standardReproCode(m, { callee, args: reproArgs, expected: value, ...(from ? { from } : {}), awaited: !!promise, fnAt, callAt }) : null;
    if (!std) return false;
    showExport(title, [{ kind: 'ok', text: '✅ 标准 ' + std.algo + '：' + whose + '，在本地算出的和' + (from ?? by) + '一样' }, ...(from ? noPage : []), ...movedLine], { name: reproName(callee) + '.js', text: std.code });
    rtLog('info', title + '：标准 ' + std.algo + (from ? '（' + from + '）' : ''));
    return true;
  };
  /**
   * 切出的代码跑不了时：「记录加密调用」记到过它里面算的是标准算法，照样写成库的调用。
   * 记到的就是这个函数自己的，几次都要对得上；只记到它里面那一层的，它返回的是不是原样这个值不知道，照实写
   */
  const showRecorded = async (): Promise<boolean> => {
    const at = frameScriptOffset(s.fn);
    if (!args || !at || !cryptoCalls.length) return false;
    const ps = (await localTry<(string[] | null)[]>({ job: 'fn-params', code: at.sc.source, offsets: [at.offset] }, 'field', '复现代码：看函数的参数出错'))?.[0];
    if (seq !== exportSeq) return true;
    const all = ps ? recordedInside(cryptoCalls, s.fn, ps) : [], own = all.filter((r) => r.own);
    const hits: { r: (typeof all)[number]; m: CallMatch; key: string }[] = [];
    for (const r of own.length ? own : all) {
      const m = await digestOf(r.call);
      if (seq !== exportSeq) return true;
      if (!m || m.msg === undefined) { if (r.own) return false; continue; }
      const to = { ...m, msg: r.at[m.msg], ...(m.key !== undefined ? { key: r.at[m.key] } : {}) };
      hits.push({ r, m: to, key: JSON.stringify([to.kind, to.hmac, to.msg, to.key, to.output, to.msgAs, to.keyAs, to.changes, to.slice]) });
    }
    if (!hits.length || new Set(hits.map((h) => h.key)).size > 1) return false;
    const { r, m } = hits[0], used = [m.msg!, ...(m.hmac && m.key !== undefined ? [m.key] : [])];
    if (!used.every((i) => typeof args![i] === 'string')) return false;
    const input = r.call.args.map((a) => JSON.stringify(cut(a.s ?? '', 80))).join(', ');
    const std = standardReproCode(m, { callee, args: reproArgs, expected: r.call.ret!.s!, from: '「记录加密调用」记到的，输入是 ' + input + ' 的那一次，' + (r.own ? '它返回的' : '它里面算出的'), fnAt, callAt });
    if (!std) return false;
    showExport(title, [
      { kind: r.own ? 'ok' : 'warn', text: (r.own ? '✅ ' : '') + '标准 ' + std.algo + '：「记录加密调用」记到过' + (r.own ? '这个函数，' + hits.length + ' 次返回的都和本地算出的一样' : '它里面算的 ' + hits.length + ' 次，都和本地算出的一样；它是不是原样返回这个值，没有核对') },
      ...(noPage.length ? noPage : [{ kind: 'info' as const, text: '断点时这次的结果没有读到' }]), ...movedLine,
    ], { name: reproName(callee) + '.js', text: std.code });
    rtLog('info', title + '：标准 ' + std.algo + '（按记录到的调用）');
    return true;
  };
  // ② 标准算法
  if (haveExpected && !part.path.length && await showDigest(expected)) return;
  /**
   * 选中的就是库自己的函数：npm 的库和页面自己打包的那一份在沙箱里对一对（core/library-check.ts）。
   * 结果固定的，先和页面真的算出来的比（only：只用 npm 的算一次）；没有页面的结果、每次都不同的，拿页面自己的代码比
   */
  const libraryOk = async (lib: string, only: string | null, make: (p: LivePlan) => string | null): Promise<LibVerdict & { from?: string }> => {
    showExport(title, [...movedLine, { kind: 'info', text: '正在和 npm 的 ' + lib + ' 核对…' }], null);
    if (only !== null && haveExpected && !part.path.length) {
      const r = await runNpm(only);
      if (r.got !== undefined && r.got === JSON.stringify(expected)) return { same: true, from: by };
    }
    const l = seq === exportSeq ? await live() : null;
    return l ? { ...await l.x.againstNpm(make), from: '切出的页面代码在沙箱里算出的' } : { same: null, why: '读不到页面里的这个函数' };
  };
  /** 对不上的（页面改过的）：不写成 require，照页面自己的代码切 */
  const changedLib = (lib: string): void => { movedLine.push({ kind: 'warn', text: '页面里的这个函数和 npm 的 ' + lib + ' 算出来不一样，是改过的：照页面自己的代码写' }); rtLog('info', title + '：页面的 ' + lib + ' 和 npm 的不一样'); };
  const temporary = '每次带随机数，结果每次都不同，没法和页面算出的逐字比';
  // ②a 选中的就是 JSEncrypt 实例的 encrypt、decrypt：用 jsencrypt 写，密钥是这个实例上设好的
  const rsaMethod = call && call.ok && typeof args?.[0] === 'string' ? jsencryptMethod(callee || call.callee, call.calleeKeys) : null;
  const rsaKey = rsaMethod && call && call.ok ? jsencryptKeyPem(call.rsaKey) : null;
  if (rsaMethod && rsaKey && call && call.ok && (rsaMethod === 'encrypt' || rsaKey.kind === 'private')) {
    const enc = rsaMethod === 'encrypt', input = args![0] as string, npm = await npmValue('jsencrypt'), pair = enc ? await rsaPair(rsaKey.bits) : null;
    const v: LibVerdict & { from?: string } = enc && !pair ? { same: null, why: '没能生成临时密钥' }
      : await libraryOk('jsencrypt', enc ? null : npmOnly(npm, '(function () { var r = new lib(); r.setPrivateKey(' + JSON.stringify(rsaKey.pem) + '); return r.decrypt(' + JSON.stringify(input) + '); })()'), (p) => (p.owner === null ? null : rsaInstanceCheck({ method: rsaMethod, owner: p.owner, callee: p.plan.target.callee, npm, pem: rsaKey.pem, input, pair })));
    if (seq !== exportSeq) return;
    if (v.same === false) changedLib('jsencrypt');
    else {
      const text = jsencryptReproCode(rsaMethod, rsaKey, { callee: callee || call.callee, args: reproArgs, expected: expectedJson, fnAt, callAt });
      const what = '标准 RSA ' + (enc ? '加密' : '解密') + '（JSEncrypt）：写成 require(\'jsencrypt\')，密钥是页面里这个实例上设好的' + (rsaKey.kind === 'public' ? '公钥' : '私钥') + '（' + rsaKey.bits + ' 位）';
      const checked = v.same ? (enc ? '。换一对临时密钥核对过：页面自己的代码加密的，npm 的 jsencrypt 解得开，就是这次的输入' : '。用断点时这次的输入，npm 的 jsencrypt 解出的和' + v.from + '一样') : '；没有核对：' + v.why;
      showExport(title, [{ kind: v.same ? 'ok' : 'info', text: (v.same ? '✅ ' : '') + what + checked }, ...(enc ? [{ kind: 'info' as const, text: temporary }] : []), ...movedLine], { name: (enc ? 'rsaEncrypt' : 'rsaDecrypt') + '.js', text });
      rtLog('info', title + '：标准 RSA，写成 jsencrypt' + checked);
      return;
    }
  }
  // ②b 页面调用的就是库自己的函数（sm-crypto 的 sm2.doEncrypt）：照用户的复现.js 用 require 写，不切库的内部（切出来缺打包时的模块加载函数）
  const lc = call && call.ok && args ? libraryCallOf(callee || call.callee, call.calleeKeys, args) : null;
  if (lc && call && call.ok && args) {
    const npm = await npmValue('sm-crypto', lc.obj), given = valueCode(call.args!);
    const v = await libraryOk('sm-crypto', lc.random ? null : npmOnly(npm, 'lib.' + lc.method + '(...' + given + ')'), (p) => smCallCheck({ obj: lc.obj, method: lc.method, callee: p.plan.target.callee, npm, args: given }));
    if (seq !== exportSeq) return;
    if (v.same === false) changedLib('sm-crypto');
    else {
      const code = libraryCallCode(lc, { callee: callee || call.callee, args: reproArgs, expected: expectedJson, fnAt, callAt });
      const checked = !v.same ? '；没有核对：' + v.why : lc.method === 'doEncrypt' ? '。换一对临时密钥核对过：页面自己的代码加密的，npm 的 sm-crypto 解得开，就是这次的输入'
        : lc.method === 'doSignature' ? '。核对过：页面自己的代码用这次的输入签的名，npm 的 sm-crypto 验得过' : '。npm 的 sm-crypto 算出的和' + v.from + '一样';
      showExport(title, [{ kind: v.same ? 'ok' : 'info', text: (v.same ? '✅ ' : '') + lc.what + "：写成 require('sm-crypto')，输入照断点时这次的" + checked }, ...(lc.random ? [{ kind: 'info' as const, text: temporary }] : []), ...movedLine], { name: lc.method + '.js', text: code });
      rtLog('info', title + '：' + lc.what + checked);
      return;
    }
  }
  // ②c 标准的加密、解密（AES、3DES、SM4……）：看这次调用的值认，不看函数叫什么（cipher-call.ts）。密钥写死在代码里的，切出来以后带上代码里的值再认一次
  const cipherOf = async (pieces?: string[], values?: ExportValues, ran?: PageResult): Promise<CipherCall | null> => (call && call.ok && args
    ? localTry<CipherCall | null>({ job: 'cipher-call', args, got: ran ?? got ?? (haveExpected ? { value: expected } : null), maxMs: 4000, ...(pieces ? { pieces, values } : {}) }, 'field', '复现代码：按标准的加密、解密核对出错') : null);
  const showCipher = (m: CipherCall, ran?: { json: string; from: string }): void => {
    if (!call || !call.ok || !args) return;
    // 浏览器自带的 crypto.subtle 都返回 Promise：写 Node 自带的 crypto；别的照用户的习惯写 crypto-js
    const { code } = cipherCallCode(m, { callee, args: reproArgs, expected: ran ? ran.json : expectedJson, ...(ran ? { from: ran.from } : {}), awaited: !!promise, doubt: !!doubt && !m.same, fnAt, callAt }, promise ? 'crypto' : 'crypto-js');
    const line: ExportLine = m.same ? { kind: 'ok', text: '✅ 标准 ' + m.name + '：' + whose + '，在本地' + (m.op === 'decrypt' ? '解' : '算') + '出的和' + (ran?.from ?? by) + '一样' + alsoText(m) }
      : { kind: 'warn', text: '按标准 ' + m.name + ' 能解出读得通的文字，' + (m.same === null ? '没有拿到页面的结果，没有和页面核对' + (unheard ? '：' + unheard + noRecord : '') : '但和' + by + '不一样：页面返回以前还处理过' + (doubt ? '，或者读到的不是断点时这一次' : '')) };
    showExport(title, [line, ...(ran ? noPage : []), ...movedLine], { name: reproName(callee, m.op) + '.js', text: code });
    rtLog('info', title + '：' + line.text);
  };
  const cipher = await cipherOf();
  if (seq !== exportSeq) return;
  // 只有一个分组的流式模式，几种算出来一样：有还原后的代码时，按代码里写的定
  if (cipher && cipher.same !== false && !(cipher.also && typeof fsc?.recovered === 'string')) { showCipher(cipher); return; }
  // ③ 切出页面的代码
  /** 从还原后的代码上切；切不出来的是原因，已经显示了别的 null */
  const cutFromView = async (): Promise<Cut | string | null> => {
    if (!fsc) return '这个函数所在的脚本不在「文件」列表里（可能是页面动态生成的代码），切不出它的代码';
    const line = s.fn.lineNumber - sl;
    const col = s.fn.lineNumber === sl ? s.fn.columnNumber - (ds?.startColumn ?? fsc.startColumn ?? 0) : s.fn.columnNumber;
    const starts = lineStartOffsets(fsc.source);
    if (line < 0 || line >= starts.length || col < 0) return '函数的位置不在这个脚本里';
    const offset = starts[line] + col;
    if (typeof fsc.recovered !== 'string') {
      showExport(title, [...movedLine, { kind: 'info', text: '正在生成 ' + shortUrl(fsc.url) + ' 的还原视图，再从里面切出这个函数…' }], null);
      try { await ensureRestoredView(fsc); } catch (e: any) { rtLog('warn', '复现代码：生成还原视图失败：' + String(e?.message ?? e)); }
      if (seq !== exportSeq) return null;
    }
    const pm = restoredPosOf.get(fsc);
    const rs = pm && typeof fsc.recovered === 'string' ? functionInView(pm, offset, fsc.source, fsc.recovered) : undefined;
    if (rs === undefined || typeof fsc.recovered !== 'string') return '在还原后代码里找不到这个函数';
    showExport(title, [...movedLine, { kind: 'info', text: '正在切出这个函数和它依赖的代码…' }], null);
    const plan = await localTry<ReturnType<typeof planFunctionExport>>({ job: 'export-plan', code: fsc.recovered, at: rs + 1, as: /[A-Za-z_$][\w$]*$/.exec(callee)?.[0] ?? 'fn' }, 'field', '复现代码：切出它的代码出错');
    if (seq !== exportSeq) return null;
    if (!plan) return '没能切出这个函数';
    if (!plan.ok) return plan.message;
    if (!isFunctionInView(pm!, plan.target.start, plan.target.end, offset, fsc.source)) return '在还原后代码里找不到这个函数';
    // 读到了输入就交给它（页面算出的结果没有也一样）：不在这个函数自己的帧里时，按定义位置找到页面里的这个函数，在它的闭包里读外层的值
    const known = call && call.ok && call.args !== null ? { args: call.args, expected: expectedJson } : undefined;
    const { probe, values, reasons } = await exportValuesFor(fsc, plan, known, 'field', alive);
    if (seq !== exportSeq) return null;
    // 页面里没能只读调用它（例如用了 btoa、atob，V8 不让）、也没有记录到的：读到的输入照样写进文件
    const c: ExportCase | null = caseOf ?? (probe && probe.args !== null ? { args: probe.args, ...(probe.expected !== null ? { expected: probe.expected } : {}) } : null);
    return { plan, values, reasons, c, live: null };
  };
  const caseOf: ExportCase | null = call && call.ok && call.args !== null ? { args: call.args, ...(expectedJson !== null ? { expected: expectedJson, ...(doubt ? { doubt: true } : {}) } : {}) } : null;
  /** 参数里有函数、undefined 这样写不成 JSON 的，但是都读得到：写成代码 */
  const codeArgs = !!call && call.ok && call.args === null && !!(await live())?.x.argsRead;
  const laterOf = (p: OkPlan): boolean => !!promise || !!p.target.async;
  type Runner = (given: string[]) => Promise<SandboxRan[] | null>;
  /** 在沙箱里跑切出的代码（用到的库是 npm 的）；还缺东西的 null */
  const runnerOf = async (x: Cut, k: MissingKinds): Promise<Runner | null> => {
    if (k.other.length || k.browser.length) return null;
    const known = new Set(x.plan.externals.map((e) => e.name)), more = k.libs.filter((l) => !known.has(l.name));
    const plan: OkPlan = k.libs.length ? { ...x.plan, pieces: x.plan.pieces.filter((p) => !k.dropPieces.has(p.name)), externals: [...x.plan.externals, ...more.map((l): ExportExternal => ({ name: l.name, kind: 'global', declStart: -1, uses: [] }))] } : x.plan;
    const values: ExportValues = { ...x.values, ...await npmValues(k.libs) }, later = laterOf(plan);
    return async (given) => { const res: any = await callSandbox('export-run', { code: buildExportCheck(plan, values, given, { later, node: k.node }), later }); return Array.isArray(res) ? res : null; };
  };
  const ranOnce = async (x: Cut, k = classifyMissing(x.plan, x.values)): Promise<SandboxRan | null> => { try { const run = x.c && await runnerOf(x, k); return run ? (await run([x.c!.args]))?.[0] ?? null : null; } catch (e: any) { return { ok: false, error: String(e?.message ?? e) }; } };
  /** 沙箱里算出的和页面的一样；没有页面的可比 null */
  const agrees = (r: SandboxRan, x: Cut): boolean | null => {
    const out = String(r.value ?? 'undefined');
    if (!r.ok) return false;
    return got ? sameData(out === 'undefined' ? undefined : partOf(JSON.parse(out), part), got.value) : x.c?.expected !== undefined ? out === x.c.expected : null;
  };
  let liveWhy = '';
  const inside: ExportLine[] = [], codeOf = (x: Cut): string => x.plan.pieces.map((p) => p.code).join('\n');
  /**
   * 从停着的这个函数对象出发取。had：在还原后的代码上切出来的。它是完整的、跑得起来、和页面的对得上时不用再取（null）：
   * 代码上切的看不到运行时才接上的东西，同一段代码建出的几个闭包也分不清
   */
  const cutFromPage = async (had: Cut | null): Promise<Cut | null> => {
    const hk = had && classifyMissing(had.plan, had.values), whole = !!hk && !hk.other.length && !hk.browser.length;
    // 代码上切的，闭包里的值是按定义位置找到的那一个函数的，可能是另一个闭包的；没有页面的结果可比时，和这个函数对象的比一比
    const loose = !!had && had.plan.externals.some((x) => x.kind === 'closure' && x.name in had.values);
    let before: SandboxRan | null = null;
    if (whole && !codeArgs) {
      before = await ranOnce(had!, hk!);
      if (before ? (before.ok && agrees(before, had!) !== false && !(loose && agrees(before, had!) === null)) || (threw && String(before.error).includes(threw.split('\n')[0])) : had!.c || !loose) return null;
    }
    const l = seq === exportSeq ? await live() : null;
    if (!l) return null;
    showExport(title, [...movedLine, { kind: 'info', text: '正在从页面停着的这个函数出发，取它用到的代码…' }], null);
    const take = async (ownLibs: boolean): Promise<Cut | null> => {
      const p = await l.x.plan(codeArgs, { ownLibs });
      if ('ok' in p) { liveWhy = p.message; return null; }
      return { plan: p.plan, values: p.values, reasons: p.why, c: codeArgs ? { args: '[' + p.args.join(', ') + ']', ...(expectedJson !== null ? { expected: expectedJson } : {}) } : caseOf ?? had?.c ?? null, live: p };
    };
    let next = await take(false);
    if (!next || seq !== exportSeq) return null;
    let nk = classifyMissing(next.plan, next.values);
    const lack = nk.other.length + next.live!.lost.length;
    if (hk && !whole && lack >= hk.other.length && (lack || nk.browser.length >= hk.browser.length)) return null;
    if (whole && (lack || nk.browser.length)) return null;
    // 页面自己打包的库换成了 npm 的：算出来要和页面自己的一样，不一样的照页面的写。每次算出的都不同的，换临时密钥互相加解密
    if (nk.libs.length && next.c) {
      const r = await ranOnce(next, nk);
      if (r && !(r.ok && agrees(r, next) === true)) {
        const varies = r.ok && (await ranOnce(next, nk))?.value !== r.value, own = await take(true), or = own && await ranOnce(own);
        const changed = !r.ok || (varies ? (await l.x.libraries(nk.libs, codeOf(next)))?.same === false : !!or?.ok && or.value !== r.value);
        if (seq !== exportSeq) return null;
        if (changed && own && or?.ok && (varies || agrees(or, own) !== false)) {
          const names = [...new Set(nk.libs.map((x) => x.lib))].join('、');
          next = own; nk = classifyMissing(own.plan, own.values);
          inside.push({ kind: 'warn', text: '页面里的 ' + names + ' 和 npm 的算出来不一样，是改过的：照页面自己的代码写' });
        }
      }
    }
    // 原来的是完整的，只是跑不起来、对不上：新的要跑得起来、对得上才换
    if (whole && !codeArgs && next.c) { const r = await ranOnce(next, nk); if (!r || !r.ok || agrees(r, next) === false || (before?.ok && before.value === r.value)) return null; }
    return seq === exportSeq ? next : null;
  };
  /** 页面的结果没有读到（V8 不让只读调用、也没有记录到）：切出的就是页面的代码，它算出的也认得出是什么算法 */
  const triedOut = new Set<string>();
  const asStandard = async (x: Cut, out: string): Promise<boolean> => {
    if (got || x.c?.expected !== undefined || out === 'undefined' || triedOut.has(out)) return false;
    triedOut.add(out);
    const ran: PageResult = { value: JSON.parse(out) }, from = '切出的页面代码在沙箱里算出的';
    if (await showDigest(ran.value, from)) return true;
    const m = await cipherOf(x.plan.pieces.map((p) => p.code), x.values, ran);
    if (seq !== exportSeq) return true;
    if (m?.same) { showCipher(m, { json: out, from }); return true; }
    return false;
  };
  const first = await cutFromView();
  if (first === null || seq !== exportSeq) return;
  let now: Cut | null = typeof first === 'string' ? null : first, half = cipher;
  /** 带上代码里的值再认一次加密、解密；认出来的写出来，true */
  const byCipher = async (x: Cut): Promise<boolean> => {
    const again = !cipher || cipher.also || cipher.same === false ? await cipherOf(x.plan.pieces.map((p) => p.code), x.values) : null;
    if (seq !== exportSeq) return true;
    if (again && again.same !== false) { showCipher(again); return true; }
    if (cipher && cipher.same !== false) { showCipher(cipher); return true; }
    half = again ?? half;
    return false;
  };
  if (now && await byCipher(now)) return;
  const waits = now && laterOf(now.plan) ? waitsForOthers(now.plan) : null;
  if (waits) {
    if (half) { showCipher(half); return; }
    const there = waits === 'iframe' ? '隐藏的 iframe ' : waits === '别的窗口' ? waits : ' ' + waits + ' ';
    showExport(title, [...movedLine, { kind: 'bad', text: '这个函数自己不算：它把数据发给' + there.trimEnd() + '，等那边算完发回来。单独切出来只会一直等，没有生成代码。在' + there + '里真正计算的那个函数上下断点，停下后再点「复现代码」' }], null);
    rtLog('info', title + '：要靠' + there + '发回结果');
    return;
  }
  const better = half && now ? null : await cutFromPage(now);
  if (seq !== exportSeq) return;
  if (better) {
    now = better;
    if (await byCipher(better)) return;
    // 里面有标准的摘要函数（xoo 里的 sha256）：换成 crypto-js 的写法，算出来还要一样
    const k = classifyMissing(better.plan, better.values), r = await ranOnce(better, k), l = await live();
    if (seq !== exportSeq) return;
    if (r?.ok && l && better.live && better.c) {
      if (await asStandard(better, String(r.value ?? 'undefined'))) return;
      const std = k.libs.length ? null : await l.x.standardInside(better.live, better.c.args, k.node);
      const p = std && seq === exportSeq ? await l.x.plan(codeArgs, { instead: std.instead }) : null;
      if (seq !== exportSeq) return;
      if (std && p && !('ok' in p)) {
        const x: Cut = { ...better, plan: p.plan, values: p.values, reasons: p.why, live: p, c: codeArgs ? { ...better.c, args: '[' + p.args.join(', ') + ']' } : better.c }, xr = await ranOnce(x);
        if (seq !== exportSeq) return;
        // 换掉的函数里面用到的，也不在代码里了
        const kept = std.found.filter((f) => p.plan.pieces.some((y) => y.name === f.name && /CryptoJS/.test(y.code)));
        if (xr?.ok && xr.value === r.value && kept.length) { now = x; inside.push({ kind: 'info', text: '里面的 ' + kept.map((f) => f.name + ' 是标准 ' + f.algo).join('，') + '，换成了 crypto-js 的写法：这次调用里它们各自的输入都按标准算法重算过，结果一样' }); }
      }
    }
  }
  const lines: ExportLine[] = [...movedLine];
  /** V8 不让插件替页面调用它（用了 Array.from、split、随机数……）：能拿它自己的调用核对的，在后面写 */
  const refused = !!call && call.ok && call.args !== null && !promise && !haveExpected && /副作用/.test(call.expectedReason ?? '');
  if (!call) lines.push({ kind: 'warn', text: '没有暂停，读不到这次调用的输入' });
  else if (!call.ok) lines.push({ kind: 'warn', text: call.reason });
  else if (call.args === null) { if (!(codeArgs && now?.live)) lines.push({ kind: 'warn', text: '这次调用的输入读不成纯数据：' + (call.argsReason ?? '') }); }
  else if (promise) { if (unheard) lines.push({ kind: records.length ? 'info' : 'warn', text: '没有拿到页面这次的结果：' + unheard + noRecord }); }
  else if (fromRecord) lines.push({ kind: 'info', text: '页面里不让只读调用它：页面算出的结果取自' + whose });
  else if (call.expected === null && !refused) lines.push({ kind: 'warn', text: '页面里调用它没有得到纯数据结果：' + (call.expectedReason ?? '') });
  if (!now) {
    if (!haveExpected && await showRecorded()) return;
    showExport(title, [...lines, { kind: 'bad', text: first as string }, ...(liveWhy ? [{ kind: 'info' as const, text: '从页面停着的这个函数出发也没有取成：' + liveWhy }] : [])], null);
    return;
  }
  const { plan, values, reasons, c } = now, later = laterOf(plan);
  lines.push(...inside);
  if (now.live?.lost.length) lines.push({ kind: 'warn', text: '没能带上：' + now.live.lost.slice(0, 5).join('；') + '（代码里写成了 undefined）' });
  const kinds = classifyMissing(plan, values);
  /** 写进代码里的输入和页面算出的；refusedLeft：还没有和页面核对过 */
  let final = c, refusedLeft = true;
  const head = ['复现 ' + plan.target.label + (fnAt ? '（页面里的函数在 ' + fnAt + '）' : '')];
  const libText = [...new Set(kinds.libs.map((l) => l.lib))].join('、');
  // r(0)、r(4) 这样按编号加载模块的：说清它是什么，不只说「不是纯数据」
  const missingText = (x: ExportExternal): string => {
    const ids = kinds.loaders.get(x.name);
    if (ids) return x.name + '（打包时的模块加载函数：' + ids.slice(0, 3).map((i) => x.name + '(' + i + ')').join('、') + (ids.length > 3 ? ' 等' : '') + ' 是同一个脚本里打包进来的模块）';
    return describeExternal(x) + (reasons.has(x.name) ? '——' + reasons.get(x.name) : '');
  };
  let name = exportFileName(plan), write = (x: ExportCase | null): string => nodeReproFile(plan, values, kinds, x, head, later), checked = false;
  /** 在沙箱里依次算几组输入；插件里跑不了的没有 */
  let run: Runner | null = null;
  if (half && (kinds.other.length || kinds.browser.length)) { showCipher(half); return; }
  if (kinds.browser.length && kinds.node.some((x) => x.subtle)) {
    showExport(title, [...lines, { kind: 'bad', text: '它同时要用 crypto.subtle 和浏览器环境（' + kinds.browser.map((x) => describeExternal(x)).join('、') + '）：Node 里没有后一样，iv8 的说明里没有前一样，单独切出来跑不了，没有生成代码' }], null);
    return;
  }
  // 切不完整、跑不了的：记录里认得出是标准算法，就不用切
  if ((kinds.other.length || kinds.browser.length) && !haveExpected && await showRecorded()) return;
  if (kinds.other.length) {
    lines.push({ kind: 'warn', text: '还缺页面里的 ' + kinds.other.map(missingText).join('；') + '：这段代码还不能单独运行' });
    write = (x) => nodeReproFile(plan, values, kinds, x, [...head, '还缺页面里的 ' + kinds.other.map((y) => y.name).join('、') + '，补上之前运行会报错'], later);
  } else if (kinds.browser.length) {
    const page = call && call.ok && call.page ? call.page : { url: sc?.url ?? fsc?.url ?? '', userAgent: navigator.userAgent };
    lines.push({ kind: 'info', text: '用到了浏览器环境（' + kinds.browser.map((x) => describeExternal(x)).join('、') + '）：写成 iv8 的 Python 脚本' + (libText ? '，' + libText + ' 从本地 node_modules 读' : '') + '。插件里跑不了 iv8，没有核对' });
    name = plan.target.label.replace(/[^\w$.-]+/g, '_') + '.py';
    write = (x) => iv8ReproFile(plan, values, kinds, x, page, head, later);
  } else {
    run = await runnerOf(now, kinds);
    if (kinds.libs.length) lines.push({ kind: 'info', text: '用到了 ' + libText + '：写成了 require，本地装好就能运行' });
    if (c && run) {
      try {
        const r0 = (await run([c.args]))?.[0];
        if (seq !== exportSeq) return;
        const out = r0 ? String(r0.value ?? 'undefined') : '';
        // 页面的结果没有读到（V8 不让只读调用、也没有记录到）：切出的就是页面的代码，它算出的也认得出是什么算法
        if (r0?.ok && await asStandard(now, out)) return;
        if (r0 && !r0.ok && !haveExpected && threw === undefined && await showRecorded()) return;
        // 用到 jsencrypt、sm2 的，常常每次算出的都不同：和页面算出的比不了，核对页面自己打包的那一份和 npm 的是不是一回事
        const varies = !!r0?.ok && kinds.libs.some((x) => x.lib !== 'crypto-js') && String((await run([c.args]))?.[0]?.value ?? 'undefined') !== out;
        const v = varies && seq === exportSeq ? await (await live())?.x.libraries(kinds.libs, codeOf(now)) ?? null : null;
        if (seq !== exportSeq) return;
        // 页面的结果只读到一部分的，比同样的一部分
        const same = got && r0?.ok ? sameData(out === 'undefined' ? undefined : partOf(JSON.parse(out), part), got.value) : out === c.expected, known = !!got || c.expected !== undefined;
        if (!r0) lines.push({ kind: 'bad', text: '沙箱没有返回结果' });
        else if (varies) {
          refusedLeft = false;
          lines.push(v?.same ? { kind: 'ok', text: '✅ 换临时密钥核对过：页面自己打包的 ' + libText + ' 和 npm 的互相认：一边加密（签名）的，另一边解得开（验得过）' } : v?.same === false ? { kind: 'bad', text: '❌ 页面自己打包的 ' + libText + ' 和 npm 的对不上，是改过的：这份代码算出的页面不认' } : { kind: 'info', text: '没有和页面自己打包的 ' + libText + ' 核对' + (v?.why ? '：' + v.why : '') });
          lines.push({ kind: 'info', text: temporary + '。这一次算出：' + out.slice(0, 200) });
        }
        else if (!r0.ok && threw && String(r0.error).includes(threw.split('\n')[0])) lines.push({ kind: 'ok', text: '✅ 切出的代码用同样的输入，在沙箱里抛出同样的异常' });
        else if (!r0.ok) lines.push({ kind: 'bad', text: '❌ 切出的代码在沙箱里报错：' + String(r0.error).slice(0, 200) });
        // 页面已经把这次的结果存下来了，和切出的代码算出的一字不差。不一样的说明不了什么（那里可能又存过别的）；太短的可能是碰巧
        else if (!known && call && call.ok && call.stored === out && out.length >= 6) {
          lines.push({ kind: 'ok', text: '✅ 断点时这次调用的输入，切出的代码在沙箱里算出的和页面算出的一样' });
          final = { args: c.args, expected: out };
          refusedLeft = false;
        }
        else if (!known) {
          const r = records.length ? await checkCases(run, records) : null;
          if (seq !== exportSeq) return;
          if (r) lines.push(checkedLine(r, '「记录加密调用」记到的 ' + records.length + ' 次调用（输入和断点时不同）', plan));
          lines.push({ kind: 'info', text: '切出的代码在沙箱里用断点时这次的输入算出：' + out.slice(0, 200) + (r || refused ? '' : '（没有和页面核对）') });
          if (r) refusedLeft = false;
        }
        else if (same) {
          lines.push({ kind: 'ok', text: '✅ ' + whose + '，切出的代码在沙箱里算出的和' + by + '一样' });
          if (doubt) { checked = true; final = { args: c.args, expected: c.expected }; }
        }
        else {
          // 记录到的那次，V8 不让只读调用：常常是带随机数的。同样的输入再算一次，自己就不一样的不说成不一致
          const r1 = (await run([c.args]))?.[0];
          if (seq !== exportSeq) return;
          if (r1?.ok && String(r1.value ?? 'undefined') !== out) lines.push({ kind: 'info', text: '切出的代码用同样的输入，每次算出的都不一样（带随机数），没法和页面算出的逐字比。这一次算出：' + out.slice(0, 200) });
          else lines.push({ kind: 'bad', text: '❌ 结果不一致：页面 ' + (got ? JSON.stringify(got.value) : c.expected!).slice(0, 120) + '，切出的代码 ' + out.slice(0, 120) + (fromRecord ? '（页面的是记到的那一次的：它用到的变量后来变过，也会不一样）' : '') });
        }
      } catch (e: any) {
        lines.push({ kind: 'bad', text: '沙箱运行失败：' + String(e?.message ?? e) });
      }
    }
  }
  if (doubt && !checked) lines.push({ kind: 'warn', text: '没能认定页面 await 得到的是不是断点时这一次：' + doubt });
  const show = (more: ExportLine[]): void => showExport(title, [...lines, ...more], { name, text: write(final) });
  /** 用户点了才让页面继续：它一调用这个函数，就拿那次的输入和返回值核对。插件里跑不了的，只要断点时这一次的结果，写进代码里 */
  const goOn = async (): Promise<void> => {
    show([{ kind: 'info', text: '页面在继续运行，等它调用这个函数…（没有动静就翻页、重新搜索一下；停在别的断点上时，让它接着运行）' }]);
    const r = await nextCall(s.fn, run ? null : c!.args, () => seq === exportSeq);
    if (seq !== exportSeq) return;
    if ('why' in r) { show([offer('没有核对成：' + r.why)]); return; }
    const same = r.call.args === c!.args;
    if (same && r.json !== null) final = { args: c!.args, expected: r.json };
    const line: ExportLine = run ? checkedLine(await checkCases(run, [r.call]), same ? '断点时这次调用的输入' : '页面刚才用别的输入调用了它，用那次的输入', plan) : { kind: 'info', text: '页面这次算出的已经写进代码里：' + cut(r.call.page, 200) };
    if (seq !== exportSeq) return;
    show([line]);
    rtLog('info', title + '：' + line.text);
  };
  const offer = (text: string): ExportLine => ({ kind: 'info', text, act: { label: '继续运行并核对', title: '让页面继续运行。它一调用这个函数，就用那次的输入和返回值核对这份代码，不用重新选中', run: () => { void goOn(); } } });
  show(refused && refusedLeft && c && !lines.some((l) => l.kind === 'bad') ? [offer('还没有和页面核对：页面停着的时候，插件不能替它运行这个函数')] : []);
  rtLog('info', title + '：' + lines.map((l) => l.text).join(' / '));
}
