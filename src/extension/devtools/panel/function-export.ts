/**
 * 复现代码、导出函数，用断点读到的输入输出核对
 */
import { type PromiseResult, type ResultPart } from '../manual-panel.js';
import type { FinishOutcome } from '../../debugger/finish-call.js';
import { lineStartOffsets } from '../../../core/generator.js';
import { mapRange } from '../../../core/pos-map.js';
import { planFunctionExport, buildExportFile, buildExportCheck, missingExternals, exportFileName, type ExportValues, type ExportCase, type ExportExternal } from '../../../core/function-export.js';
import { readablePlain, type OutsideRef } from '../../../core/response-decode.js';
import { isBinaryString, latin1Bytes, bytesArgCode } from '../../../core/binary-payload.js';
import type { RecordedCall, CallSearch } from '../../../core/crypto-calls.js';
import { standardReproCode, reproName, classifyMissing, nodeReproFile, iv8ReproFile, libraryCallOf, libraryCallCode, recordedReturn, waitsForOthers, DOUBT } from '../../../core/repro-code.js';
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
import { cryptoCalls } from './recording-store.js';
import { frameScriptOffset } from './field-origin.js';

// ── 2026-12-03 路线第 8 项（docs/ROADMAP.md）：返回数据解密 ──
// 先固定原始返回内容的身份（状态、类型、长度、SHA-256），分出看起来加密的部分；再在调用栈上的脚本和当前脚本的还原后代码里找解密函数，
// 在页面里只读地对加密的部分各试一次（outsideRefFor 取到的必须就是这个函数），解出明文的显示在请求旁边，可以导出解密函数（第 4 项，带上这组输入输出核对）。
// Skill：references/response-decode-playbook.md（先固定原始内容；按层还原；别把「只是编码」当成加密）
/**
 * 页面里只读调用被拒绝时：切出这个解密函数（第 4 项），读它用到的页面里的值，在沙箱里解一次。
 * 2026-12-05 ccprec：二进制的密文按 ArrayBuffer 传（axios 的 responseType: 'arraybuffer' 交给处理函数的就是它），解出来的不像明文再按 Uint8Array 试一次。
 * args：解出明文的那组输入（导出解密函数时用它核对）
 */
async function decryptInSandbox(sc: Script, o: { start: number; end: number }, rStart: number | undefined, value: string, owner: LocalOwner = 'resp', alive?: () => boolean): Promise<{ out?: string; reason?: string; args?: string }> {
  if (typeof sc.recovered !== 'string') { try { await refreshRestoredView(sc); } catch { /* 下面说明 */ } }
  const pm = restoredPosOf.get(sc);
  if (typeof sc.recovered !== 'string' || !pm) return { reason: '没有还原视图' };
  const rs = rStart ?? mapRange(pm, 'input-to-gen', o.start, o.start + 1, sc.recovered)?.start;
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
        try { sb = await decryptInSandbox(sc, x.o, x.rStart, value, owner, alive); } catch (e) { sb = { reason: errText(e) }; }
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
      return { hit: { sc, c: x.c, o: x.o, rStart: x.rStart, out: t.out, plain, json: typeof v === 'string' ? rd.json : v, where: t.where ?? '', ref: t.ref ?? x.c.label, source, args }, tries };
    }
  }
  return { hit: null, tries };
}

// ── 2026-12-02 路线第 4 项（docs/ROADMAP.md）：导出这个函数，用断点读到的输入输出核对 ──
// 切出（function-export.ts）→ 对回原文 → 暂停时在这个函数的帧里读输入与外部名字的值、页面里只读调用得到结果（manual-panel.exportProbe）
// → 沙箱里运行导出的代码（没读到值的页面名字遮成 undefined）→ 结果相同才算通过
export let exportFile: { name: string; text: string } | null = null;
let exportSeq = 0;
type ExportLine = { kind: 'ok' | 'bad' | 'warn' | 'info'; text: string };
export function showExport(title: string, lines: ExportLine[], file: { name: string; text: string } | null): void {
  exportTitle.textContent = title;
  exportStatus.replaceChildren(...lines.map((l) => { const d = document.createElement('div'); d.className = l.kind; d.textContent = l.text; return d; }));
  exportFile = file;
  exportCode.textContent = file ? file.text : '';
  (document.getElementById('export-copy') as HTMLButtonElement).disabled = !file;
  (document.getElementById('export-download') as HTMLButtonElement).disabled = !file;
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
export async function reproduceAt(s: { fn: FnLoc; req?: SelectionRequest; shown: string; sc: Script | null }): Promise<void> {
  const seq = ++exportSeq;
  const sc = s.sc;
  const named = /^[A-Za-z_$][\w$]*(\.[A-Za-z_$][\w$]*)*$/.test(s.shown) ? s.shown : '';
  const title = '复现 ' + (named || '这个函数');
  showExport(title, [{ kind: 'info', text: '正在读断点时这次调用的输入…' }], null);
  // ① 这次调用
  const call = sc && s.req && session.manualPanel ? await session.manualPanel.evaluateCall({ url: sc.url, source: sc.source, scriptId: sc.scriptId }, s.req, decodedSpansOf.get(sc) ?? []) : null;
  if (seq !== exportSeq) return;
  const lineIn = (src: string, offset: number): number => src.slice(0, Math.max(0, offset)).split('\n').length;
  const callAt = sc && s.req ? shortUrl(sc.url) + ' 第 ' + lineIn(sc.source, s.req.approxStart) + ' 行' : '';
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
  if (sc && call && call.ok && args && expectedJson === null && (!promise || (!got && threw === undefined && !part.path.length && !part.parsed))) {
    const { site, argTexts } = call, at = frameScriptOffset(s.fn);
    const ps = at ? await localTry<(string[] | null)[]>({ job: 'fn-params', code: at.sc.source, offsets: [at.offset] }, 'field', '复现代码：看函数的参数出错') : null;
    if (seq !== exportSeq) return;
    const rec = recordedReturn(cryptoCalls, s.fn, { args, argTexts, params: ps?.[0] ?? null, awaited: !!promise,
      here: (fr) => { const c = frameScriptOffset(fr); return !!c && !!site && c.sc.url === sc.url && c.sc.source === sc.source && c.offset >= site.from && c.offset < site.to; } });
    if ('json' in rec) { expectedJson = rec.json; fromRecord = true; if (promise) { got = { value: JSON.parse(rec.json) }; unheard = ''; } } else noRecord = '。' + rec.no;
  }
  if (expectedJson !== null && expectedJson !== 'undefined') { try { expected = JSON.parse(expectedJson); haveExpected = true; } catch { /* 同上 */ } }
  const callee = named || (call && call.ok ? call.callee : '');
  const whose = fromRecord ? '「记录加密调用」记到的那次调用（输入和断点时这次相同）' : '断点时这次调用的输入';
  const by = promise ? '页面 await 得到的' : '页面算出的', movedLine: ExportLine[] = moved ? [{ kind: 'info', text: moved }] : [];
  // ② 标准算法
  if (call && call.ok && args && haveExpected && typeof expected === 'string' && expected.length >= 8 && !part.path.length) {
    const a = args;
    const rc: RecordedCall = { id: 0, args: a.map((v, i) => ({ name: call.argTexts[i] ?? 'arg' + (i + 1), frame: 0, ...(typeof v === 'string' ? { s: v } : {}) })), ret: { s: expected } };
    const search = await localTry<CallSearch>({ job: 'match-calls', value: expected, calls: [rc], findings: [], maxMs: 1500, slice: false }, 'field', '复现代码：按标准算法核对出错');
    if (seq !== exportSeq) return;
    const m = search?.matches.find((x) => x.how === 'recomputed');
    const std = m ? standardReproCode(m, { callee, args: a.map((v, i) => ({ text: call.argTexts[i] ?? '', value: v })), expected, awaited: !!promise, fnAt, callAt }) : null;
    if (std) {
      showExport(title, [{ kind: 'ok', text: '✅ 标准 ' + std.algo + '：' + whose + '，在本地算出的和' + by + '一样' }, ...movedLine], { name: reproName(callee) + '.js', text: std.code });
      rtLog('info', title + '：标准 ' + std.algo);
      return;
    }
  }
  // ②b 页面调用的就是库自己的函数（sm-crypto 的 sm2.doEncrypt）：照用户的复现.js 用 require 写，不切库的内部（切出来缺打包时的模块加载函数）
  const lc = call && call.ok && args ? libraryCallOf(callee || call.callee, call.calleeKeys, args) : null;
  if (lc && call && call.ok && args) {
    const a = args;
    const code = libraryCallCode(lc, { callee: callee || call.callee, args: a.map((v, i) => ({ text: call.argTexts[i] ?? '', value: v })), expected: expectedJson, fnAt, callAt });
    showExport(title, [{ kind: 'info', text: lc.what + "：写成 require('sm-crypto')，输入照断点时这次的" + (lc.random ? '；每次带随机数，结果每次都不同，没法和页面算出的逐字比' : '；插件里没有 sm-crypto，没有核对') }], { name: lc.method + '.js', text: code });
    rtLog('info', title + '：' + lc.what);
    return;
  }
  // ②c 标准的加密、解密（AES、3DES、SM4……）：看这次调用的值认，不看函数叫什么（cipher-call.ts）。密钥写死在代码里的，切出来以后带上代码里的值再认一次
  const cipherOf = async (pieces?: string[], values?: ExportValues): Promise<CipherCall | null> => (call && call.ok && args
    ? localTry<CipherCall | null>({ job: 'cipher-call', args, got: got ?? (haveExpected ? { value: expected } : null), maxMs: 4000, ...(pieces ? { pieces, values } : {}) }, 'field', '复现代码：按标准的加密、解密核对出错') : null);
  const showCipher = (m: CipherCall): void => {
    if (!call || !call.ok || !args) return;
    // 浏览器自带的 crypto.subtle 都返回 Promise：写 Node 自带的 crypto；别的照用户的习惯写 crypto-js
    const { code } = cipherCallCode(m, { callee, args: args.map((v, i) => ({ text: call.argTexts[i] ?? '', value: v })), expected: expectedJson, awaited: !!promise, doubt: !!doubt && !m.same, fnAt, callAt }, promise ? 'crypto' : 'crypto-js');
    const line: ExportLine = m.same ? { kind: 'ok', text: '✅ 标准 ' + m.name + '：' + whose + '，在本地' + (m.op === 'decrypt' ? '解' : '算') + '出的和' + by + '一样' + alsoText(m) }
      : { kind: 'warn', text: '按标准 ' + m.name + ' 能解出读得通的文字，' + (m.same === null ? '没有拿到页面的结果，没有和页面核对' + (unheard ? '：' + unheard + noRecord : '') : '但和' + by + '不一样：页面返回以前还处理过' + (doubt ? '，或者读到的不是断点时这一次' : '')) };
    showExport(title, [line, ...movedLine], { name: reproName(callee, m.op) + '.js', text: code });
    rtLog('info', title + '：' + line.text);
  };
  const cipher = await cipherOf();
  if (seq !== exportSeq) return;
  // 只有一个分组的流式模式，几种算出来一样：有还原后的代码时，按代码里写的定
  if (cipher && cipher.same !== false && !(cipher.also && typeof fsc?.recovered === 'string')) { showCipher(cipher); return; }
  // ③ 切出页面的代码
  const lines: ExportLine[] = [...movedLine];
  if (!call) lines.push({ kind: 'warn', text: '没有暂停，读不到这次调用的输入' });
  else if (!call.ok) lines.push({ kind: 'warn', text: call.reason });
  else if (call.args === null) lines.push({ kind: 'warn', text: '这次调用的输入读不成纯数据：' + (call.argsReason ?? '') });
  else if (promise) { if (unheard) lines.push({ kind: 'warn', text: '没有拿到页面这次的结果：' + unheard + noRecord }); }
  else if (fromRecord) lines.push({ kind: 'info', text: '页面里不让只读调用它：页面算出的结果取自' + whose });
  else if (call.expected === null) lines.push({ kind: 'warn', text: /副作用/.test(call.expectedReason ?? '') ? 'V8 的只读检查没让调用这个函数（里面有它确认不了安全的写法）；插件不在页面里执行可能有副作用的代码' + noRecord : '页面里调用它没有得到纯数据结果：' + (call.expectedReason ?? '') });
  if (!fsc) { showExport(title, [...lines, { kind: 'bad', text: '这个函数所在的脚本不在「文件」列表里（可能是页面动态生成的代码），切不出它的代码' }], null); return; }
  const line = s.fn.lineNumber - sl;
  const col = s.fn.lineNumber === sl ? s.fn.columnNumber - (ds?.startColumn ?? fsc.startColumn ?? 0) : s.fn.columnNumber;
  const starts = lineStartOffsets(fsc.source);
  if (line < 0 || line >= starts.length || col < 0) { showExport(title, [...lines, { kind: 'bad', text: '函数的位置不在这个脚本里' }], null); return; }
  const offset = starts[line] + col;
  if (typeof fsc.recovered !== 'string') {
    showExport(title, [...lines, { kind: 'info', text: '正在生成 ' + shortUrl(fsc.url) + ' 的还原视图，再从里面切出这个函数…' }], null);
    try { await ensureRestoredView(fsc); } catch (e: any) { rtLog('warn', '复现代码：生成还原视图失败：' + String(e?.message ?? e)); }
    if (seq !== exportSeq) return;
  }
  const pm = restoredPosOf.get(fsc);
  const rs = pm && typeof fsc.recovered === 'string' ? mapRange(pm, 'input-to-gen', offset, offset + 1, fsc.recovered)?.start : undefined;
  if (rs === undefined || typeof fsc.recovered !== 'string') { showExport(title, [...lines, { kind: 'bad', text: '在还原后代码里找不到这个函数' }], null); return; }
  showExport(title, [...lines, { kind: 'info', text: '正在切出这个函数和它依赖的代码…' }], null);
  const plan = await localTry<ReturnType<typeof planFunctionExport>>({ job: 'export-plan', code: fsc.recovered, at: rs + 1 }, 'field', '复现代码：切出它的代码出错');
  if (seq !== exportSeq) return;
  if (!plan) { showExport(title, [...lines, { kind: 'bad', text: '没能切出这个函数' }], null); return; }
  if (!plan.ok) { showExport(title, [...lines, { kind: 'bad', text: plan.message }], null); return; }
  // 读到了输入就交给它（页面算出的结果没有也一样）：不在这个函数自己的帧里时，按定义位置找到页面里的这个函数，在它的闭包里读外层的值
  const known = call && call.ok && call.args !== null ? { args: call.args, expected: expectedJson } : undefined;
  const { probe, values, reasons } = await exportValuesFor(fsc, plan, known, 'field', () => seq === exportSeq);
  if (seq !== exportSeq) return;
  // 页面里没能只读调用它（例如用了 btoa、atob，V8 不让）、也没有记录到的：读到的输入照样写进文件
  const c: ExportCase | null = known ? { args: known.args, ...(known.expected !== null ? { expected: known.expected, ...(doubt ? { doubt: true } : {}) } : {}) }
    : probe && probe.args !== null ? { args: probe.args, ...(probe.expected !== null ? { expected: probe.expected } : {}) } : null;
  const again = !cipher || cipher.also || cipher.same === false ? await cipherOf(plan.pieces.map((p) => p.code), values) : null;
  if (seq !== exportSeq) return;
  if (again && again.same !== false) { showCipher(again); return; }
  if (cipher && cipher.same !== false) { showCipher(cipher); return; }
  const later = !!promise || !!plan.target.async, half = again ?? cipher;
  const waits = later ? waitsForOthers(plan) : null;
  if (waits) {
    if (half) { showCipher(half); return; }
    const there = waits === 'iframe' ? '隐藏的 iframe ' : waits === '别的窗口' ? waits : ' ' + waits + ' ';
    showExport(title, [...lines, { kind: 'bad', text: '这个函数自己不算：它把数据发给' + there.trimEnd() + '，等那边算完发回来。单独切出来只会一直等，没有生成代码。在' + there + '里真正计算的那个函数上下断点，停下后再点「复现代码」' }], null);
    rtLog('info', title + '：要靠' + there + '发回结果');
    return;
  }
  const kinds = classifyMissing(plan, values);
  const head = ['复现 ' + plan.target.label + (fnAt ? '（页面里的函数在 ' + fnAt + '）' : '')];
  const libText = [...new Set(kinds.libs.map((l) => l.lib))].join('、');
  // r(0)、r(4) 这样按编号加载模块的：说清它是什么，不只说「不是纯数据」
  const missingText = (x: ExportExternal): string => {
    const ids = kinds.loaders.get(x.name);
    if (ids) return x.name + '（打包时的模块加载函数：' + ids.slice(0, 3).map((i) => x.name + '(' + i + ')').join('、') + (ids.length > 3 ? ' 等' : '') + ' 是同一个脚本里打包进来的模块）';
    return describeExternal(x) + (reasons.has(x.name) ? '——' + reasons.get(x.name) : '');
  };
  let file: { name: string; text: string }, checked = false;
  if (half && (kinds.other.length || kinds.browser.length)) { showCipher(half); return; }
  if (kinds.browser.length && kinds.node.some((x) => x.subtle)) {
    showExport(title, [...lines, { kind: 'bad', text: '它同时要用 crypto.subtle 和浏览器环境（' + kinds.browser.map((x) => describeExternal(x)).join('、') + '）：Node 里没有后一样，iv8 的说明里没有前一样，单独切出来跑不了，没有生成代码' }], null);
    return;
  }
  if (kinds.other.length) {
    lines.push({ kind: 'warn', text: '还缺页面里的 ' + kinds.other.map(missingText).join('；') + '：这段代码还不能单独运行' });
    file = { name: exportFileName(plan), text: nodeReproFile(plan, values, kinds, c, [...head, '还缺页面里的 ' + kinds.other.map((x) => x.name).join('、') + '，补上之前运行会报错'], later) };
  } else if (kinds.browser.length) {
    const page = call && call.ok && call.page ? call.page : { url: sc?.url ?? fsc.url, userAgent: navigator.userAgent };
    lines.push({ kind: 'info', text: '用到了浏览器环境（' + kinds.browser.map((x) => describeExternal(x)).join('、') + '）：写成 iv8 的 Python 脚本' + (libText ? '，' + libText + ' 从本地 node_modules 读' : '') + '。插件里跑不了 iv8，没有核对' });
    file = { name: plan.target.label.replace(/[^\w$.-]+/g, '_') + '.py', text: iv8ReproFile(plan, values, kinds, c, page, head, later) };
  } else {
    file = { name: exportFileName(plan), text: nodeReproFile(plan, values, kinds, c, head, later) };
    if (kinds.libs.length) lines.push({ kind: 'info', text: '用到了 ' + libText + '：写成了 require，本地装好就能运行；插件里没有这些库，没有核对' });
    else if (c) {
      try {
        const run = async (): Promise<any> => { const res: any = await callSandbox('export-run', { code: buildExportCheck(plan, values, [c.args], { later, node: kinds.node }), later }); return Array.isArray(res) ? res[0] : null; };
        const r0 = await run();
        if (seq !== exportSeq) return;
        const out = r0 ? String(r0.value ?? 'undefined') : '';
        // 页面的结果只读到一部分的，比同样的一部分
        const same = got && r0?.ok ? sameData(out === 'undefined' ? undefined : partOf(JSON.parse(out), part), got.value) : out === c.expected, known = !!got || c.expected !== undefined;
        if (!r0) lines.push({ kind: 'bad', text: '沙箱没有返回结果' });
        else if (!r0.ok && threw && String(r0.error).includes(threw.split('\n')[0])) lines.push({ kind: 'ok', text: '✅ 切出的代码用同样的输入，在沙箱里抛出同样的异常' });
        else if (!r0.ok) lines.push({ kind: 'bad', text: '❌ 切出的代码在沙箱里报错：' + String(r0.error).slice(0, 200) });
        else if (!known) lines.push({ kind: 'info', text: '切出的代码在沙箱里用断点时这次的输入算出：' + out.slice(0, 200) + (promise ? '（没有和页面核对）' : '（页面里没能调用它，没有和页面核对）') });
        else if (same) {
          lines.push({ kind: 'ok', text: '✅ ' + whose + '，切出的代码在沙箱里算出的和' + by + '一样' });
          if (doubt) { checked = true; file.text = nodeReproFile(plan, values, kinds, { args: c.args, expected: c.expected }, head, later); }
        }
        else {
          // 记录到的那次，V8 不让只读调用：常常是带随机数的。同样的输入再算一次，自己就不一样的不说成不一致
          const r1 = fromRecord || promise ? await run() : null;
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
  showExport(title, lines, file);
  rtLog('info', title + '：' + lines.map((l) => l.text).join(' / '));
}
