/**
 * 自定义算法：搜出来的步骤、循环异或、网站规则
 */
import { requestLabel, type WireField } from '../../../core/semantic-names.js';
import { type FieldWriter, type RelatedWriter } from '../../../core/field-writers.js';
import { type CryptoFinding } from '../../../core/crypto-detect.js';
import { type Atom } from '../../../core/field-verdict.js';
import { algorithmCard, cardFields, cardNode, ruleActionMenu, samplePair } from '../algorithm-card.js';
import { cipherLabel, runPipeline, verifyPipeline, stepsOf, stepLines, type CipherSpec, type IrNode, type IrSample, type IrVerdict } from '../../../core/algorithm-ir.js';
import { pageFromSearch, ruleCiphers, ruleLiterals, ruleVariants, worthSearchAgain, searchBudgetMs, type DigestVariant, type SearchResult } from '../../../core/pipeline-search.js';
import { envelopePipeline } from '../../../core/algorithm-synthesis.js';
import { settleByBtoa, settleRuleByBtoa, markSeen } from '../../../core/btoa-settle.js';
import { settleByCode, mayReplaceBtoa, type WrittenExpr } from '../../../core/btoa-source.js';
import { pipelineFromCall, pipelineFromMatch, pipelineFormula, type DigestStd } from '../../../core/digest-pipeline.js';
import type { DigestCall } from '../../../core/digest-inputs.js';
import { applyPage, findRule, keepKnown, parseRules, putRule, rollback, samePipeline, sameScripts, scriptHash, setEnabled, ruleRun, type PageInput, type RuleRun, type RuleScript, type SiteRule } from '../../../core/site-rules.js';
import { envelopeMaybe, envelopeText, seenText, type XorEnvelope, type EnvelopeSample, type EnvelopeRole, type HiddenString, type SeenPair, type SeenText } from '../../../core/xor-envelope.js';
import type { EnvelopeWriter } from '../../../core/envelope-writer.js';
import type { XorLead } from '../../../core/local-analysis.js';
import type { NetworkRequestInfo, CallRecordRow } from '../../debugger/types.js';
import type { Script } from './types.js';
import { labelInText, shortUrl } from './text.js';
import { setStatus } from './log.js';
import { session } from './session.js';
import { discoveredScripts, isInlineScript, pageLine, scripts } from './script-store.js';
import { unlistedScripts } from './decoder-list.js';
import { provClick, provEvidence, provHead, provLine, provLink, stepsBox } from './detail-lines.js';
import { bodyBlock } from './body-block.js';
import { type LocalOwner, localTry } from './local-worker.js';
import { cryptoCalls, nativeCalls, primCalls } from './recording-store.js';
import { HASH_CALL, frameScriptOffset, wireFieldsOf } from './field-origin.js';
import { scriptBase64Tables } from './base64-tables.js';
import { cipherSpecOf } from '../../../core/cipher-pipeline.js';
import type { CipherHit } from '../../../core/cipher-search.js';
import { requests, sameFieldIn } from './requests.js';
import { scriptLabel } from './native-calls.js';
import { type CodeSpot, codeSpot } from './code-links.js';
import { notePipe } from './analysis-store.js';

// ── 自定义编码的信封：分段明文 → 循环密钥逐字符异或 → Base64 ──
/**
 * 2026-12-07 用户（七麦 analysis：「加密方式：不确定」「写入位置：没找到」，按标准 AES / SM4 / 3DES / DES / RC4 试了 27055 种组合）：
 * 「这条的关键不是再试更多标准算法，而是让插件认识 @# 结构 + 固定 XOR + 伪 Base64 这一类自定义编码；七麦只是其中一个样本」。
 * 这一页里带这个字段的各个请求（不同接口）一起看：脚本里的字面量先各当一次密钥，再用接口路径当已知明文反推循环的密钥（core/xor-envelope.ts），
 * 解出来的明文分段认出各是什么，除了路径还有一段在请求里核对上了才认；认出来就不再试标准的摘要、密文。
 * 写入位置用解出来的东西回到脚本里找：时间那段减去的写死的数、用同一个密钥藏起来的字段名（core/envelope-writer.ts），
 * 拼字别名按作用域换回字面量（core/char-table.ts；换回后的代码只用来看拼之前有没有 .sort()，2026-12-09 起不显示）。都在本地分析的 Worker 里做（xor-lead）；只读值和源码，不执行页面的代码
 */
/**
 * raws：各个样本这个字段在地址里原样的写法（URL 编码过的；不在地址里的没有），验证管线最后一步 URL 编码用。
 * seen：明文（和密钥）是记录到的哪一次调用的参数，fn 是那个函数；known：解出来的明文和录到的对上了
 */
interface XorLeadView { env: XorEnvelope; samples: EnvelopeSample[]; raws: (string | undefined)[]; w: EnvelopeWriter | null; sc: Script | null; seen: (SeenText & { fn: string }) | null; known: boolean }
/** 地址里某个参数原样的写法（不解码）；没有这个参数时 undefined */
function rawQueryValue(url: string, name: string): string | undefined {
  const q = url.indexOf('?');
  if (q < 0) return undefined;
  for (const part of url.slice(q + 1).split('#')[0].split('&')) {
    const i = part.indexOf('=');
    const k = i < 0 ? part : part.slice(0, i);
    let dk = k;
    try { dk = decodeURIComponent(k.replace(/\+/g, ' ')); } catch { /* 原样 */ }
    if (dk === name) return i < 0 ? '' : part.slice(i + 1);
  }
  return undefined;
}
/** 一个请求当信封的样本：接口路径、地址里别的参数（按先后）、正文第一层的字段，都不含这个字段自己 */
function envelopeSampleOf(x: NetworkRequestInfo, f: WireField, value: string): (EnvelopeSample & { held?: number }) | null {
  let u: URL;
  try { u = new URL(x.url); } catch { return null; }
  const query: { name: string; value: string }[] = [];
  u.searchParams.forEach((v, k) => { if (!(f.where === 'query' && k === f.field)) query.push({ name: k, value: v }); });
  const body = wireFieldsOf(x).filter((g) => (g.where === 'form' || g.where === 'body') && !/[.[]/.test(g.path) && !(g.where === f.where && g.path === f.path)).map((g) => ({ name: g.path, value: g.value }));
  // 2026-12-18：发请求以前页面停着的毫秒数一起带上：认时间那一步先从差里去掉（core/held-time.ts；XOR 包里认时间戳的不用它）
  return { value, path: u.pathname, query, body, time: x.time, ...(x.held ? { held: x.held } : {}) };
}
export async function xorLeadFor(r: NetworkRequestInfo, f: WireField): Promise<XorLeadView | null> {
  const v = f.value.trim();
  if (v.length < 12 || !/^[A-Za-z0-9+/_-]+={0,2}$/.test(v)) return null;
  const first = envelopeSampleOf(r, f, v);
  // 一定认不出的（十六进制、普通签名、Base64 的文字……）不把整页的脚本送去 Worker：不然每个加密字段一点下去都要等它被预算放行
  if (!first || !envelopeMaybe(first)) return null;
  const samples: EnvelopeSample[] = [first];
  const raw = (x: NetworkRequestInfo): string | undefined => (f.where === 'query' ? rawQueryValue(x.url, f.field) : undefined);
  const raws: (string | undefined)[] = [raw(r)];
  const seen = new Set([v]);
  for (const x of requests) {
    if (samples.length >= 12) break;
    if (x === r) continue;
    const val = sameFieldIn(x, r, f).map((s) => s.trim()).find((s) => !seen.has(s));
    if (!val) continue;
    const s = envelopeSampleOf(x, f, val);
    if (s) { samples.push(s); raws.push(raw(x)); seen.add(val); }
  }
  const pool = scripts.filter((sc) => sc.source.length <= 3_000_000);
  const onStack = new Set(r.frames.map((fr) => frameScriptOffset(fr)?.sc).filter((x): x is Script => !!x));
  // 2026-12-16 用户（七麦的登录页：这一页只有 4 个 /accountV1/login 请求，「加密方式：不确定」）：路径短、地址里没有参数时，单看这几个值，
  // 密钥有几位核对不到。记录加密调用时记到了算它的那次调用的（返回的是这个值，或它解开外层 Base64 的那串字符），把那次调用录到的
  // 和它一样长的串（明文）、短的串（密钥）一起交过去（xor-envelope.ts keyFromSeen）
  const outs = new Map<string, number>();
  for (const s of samples) { const t = envelopeText(s.value); if (t !== null) { outs.set(s.value.trim(), t.length); outs.set(t, t.length); } }
  const calls = cryptoCalls.filter((c) => c.ret?.s !== undefined && outs.has(c.ret.s));
  const told: SeenPair[] = calls.flatMap((c) => c.args.filter((a) => a.s !== undefined && (a.s.length === outs.get(c.ret!.s!) || (a.s.length >= 4 && a.s.length <= 256))).map((a) => ({ text: a.s!, out: c.ret!.s! })));
  const res = await localTry<XorLead | null>({ job: 'xor-lead', samples, field: f.field, scripts: pool.map((sc) => ({ code: sc.source, stack: onStack.has(sc) })), seen: told }, 'field', '自定义编码核对出错');
  if (!res) return null;
  const sc = res.writer ? pool[res.writer.script] ?? null : null;
  // 明文、密钥是哪个函数的哪个参数（只看函数自己的参数）
  const at = seenText(res.env, calls.map((c) => ({ id: c.seq, args: c.args.filter((a) => a.frame === 0 && a.s !== undefined).map((a) => ({ name: a.name, s: a.s! })) })));
  const call = at ? calls.find((c) => c.seq === at.id) : undefined;
  return { env: res.env, samples, raws, w: sc ? res.writer!.w : null, sc, known: told.some((x) => res.env.plains.includes(x.text)),
    seen: at && call ? { ...at, fn: call.frames[0]?.functionName ? '函数 ' + call.frames[0].functionName : call.label } : null };
}
/**
 * 2026-12-15 用户：「能分析出来就不要写不确定，分析不出来写不确定」。分析出来了：3 个以上的请求按管线算出的值全都和线上的逐字相同、
 * 没有认不出的一段。这一页分不出的地方（unsure：拼没拼进去、写死的还是算出来的、别的写法没搜完……）不再让面板写成没定，
 * 只留在本机规则里（以后的请求接着核对，对不上时规则那一行照实写）。请求不到 3 个的照旧写不确定
 */
function analyzed(v: IrVerdict): boolean { return v.confirmed || (!v.unknown && v.n >= 3 && v.exact === v.n); }
/**
 * 2026-12-09 用户（docs/OB-Recover-未知自定义算法分析开发流程.md，第 1 步）：认出的结构写成能执行的管线（core/algorithm-ir.ts、algorithm-synthesis.ts），
 * 用这一页带这个字段的各个请求逐字验证：3 个以上全部逐字相同才算定了；对不上的写出是第几步。
 * 时间那一步用这次解出的时间推回去的时钟（页面签名时的 Date.now() 拿不到）。每一步的依据放在悬停说明里，不另起一行
 */
/**
 * 2026-12-10 用户（mashangpa 第 4 题）：sign = MD5("tuling" + timestamp + pageNumber)。重算找到的「参数按名字排序、只把值连起来」
 * 在这一个请求上和它一样，但不是页面的算法。这里写成管线（core/digest-pipeline.ts）：
 *   - 先看代码：写这个字段的函数里摘要调用的各段（core/digest-inputs.ts），字面量写成常量、变量写成它作为哪个字段发出去；
 *   - 代码里读不出的，用重算找到的拼法，参数串拆成它的各个字段，「固定这几个还是全部参数排好」看不出来时记在 unsure 里。
 * 用同一接口带这个字段的各个请求逐字验证：3 个以上全对、没有看不出来的地方才算定了。规则照第 3 步存本机
 */
export async function digestPipe(r: NetworkRequestInfo, f: WireField, std: DigestStd, parts: (Atom | { sep: string })[], prepared: { sc: Script; restored: boolean; code: string; writers: FieldWriter[] }[], alive: () => boolean): Promise<{ formula: string; inputs: HTMLElement[]; pipe: HTMLElement[]; placed: string[] } | null> {
  if (f.where !== 'query' && f.where !== 'body' && f.where !== 'form') return null;
  const v0 = f.value.trim();
  const first = envelopeSampleOf(r, f, v0);
  if (!first) return null;
  // 同一接口带这个字段的请求（值各不相同）
  const label = requestLabel({ method: r.method, url: r.url });
  const samples: IrSample[] = [first];
  const seen = new Set([v0]);
  for (const x of requests) {
    if (samples.length >= 12) break;
    if (x === r || requestLabel({ method: x.method, url: x.url }) !== label) continue;
    const val = sameFieldIn(x, r, f).map((t) => t.trim()).find((t) => !seen.has(t));
    if (!val) continue;
    const smp = envelopeSampleOf(x, f, val);
    if (smp) { samples.push(smp); seen.add(val); }
  }
  const has = (name: string): boolean => samples.every((smp) => [...smp.query, ...smp.body].some((q) => q.name === name));
  // ① 代码：写这个字段的函数里的摘要调用
  let code: { root: IrNode; v: ReturnType<typeof verifyPipeline>; call: DigestCall; p: (typeof prepared)[number] } | null = null;
  for (const p of prepared.slice(0, 8)) {
    if (code || !p.writers.length) continue;
    const calls = await localTry<DigestCall[]>({ job: 'digest-inputs', code: p.code, offsets: p.writers.slice(0, 6).map((w) => w.start), hashCall: HASH_CALL.source }, 'field', '加密方式核对：分析 ' + shortUrl(p.sc.url) + ' 出错');
    if (!alive()) return null;
    for (const call of calls ?? []) {
      const root = pipelineFromCall(call, std, has);
      if (!root) continue;
      const v = verifyPipeline(root, samples);
      if (v.exact === v.n) { code = { root, v, call, p }; break; }
    }
  }
  // ② 重算找到的拼法
  const root = code?.root ?? pipelineFromMatch(parts, std);
  if (!root) return null;
  const v = code?.v ?? verifyPipeline(root, samples);
  const formula = pipelineFormula(root);
  // 有对不上的请求就不用管线：照原来的写法（只说这一个请求重算对上的拼法），别的站点的显示不变
  if (!formula || v.exact < v.n) return null;
  if (!v.unknown) notePipe(r, f, root, samples);
  const inputs: HTMLElement[] = [];
  if (code) {
    const { call, p } = code;
    const spot = (at: number) => codeSpot(p.sc, p.code, at, p.restored);
    const where = (call.fn?.name ? call.fn.name + ' 里' : '');
    const c0 = spot(call.at);
    inputs.push(c0.follow(provLink('info', '摘要调用：' + call.callee + '(…) 写在 ' + c0.text + (where ? '（' + where + '）' : '') + '（点这里定位）', '在代码里定位这次摘要调用', c0.jump)));
    for (const part of call.parts) {
      if (part.kind === 'lit') { if (part.text) { const sp = spot(part.at); inputs.push(sp.follow(provLink('info', JSON.stringify(part.text) + '：字面量，写在 ' + sp.text + '（点这里定位）', '在代码里定位这个字面量', sp.jump))); } continue; }
      if (part.kind !== 'ref' || !part.field) continue;
      const val = [...first.query, ...first.body].find((q) => q.name === part.field)?.value;
      const fromText = part.source === 'param' ? (call.fn?.name ? call.fn.name + ' 的参数 ' : '函数的参数 ') + part.name
        : part.source === 'time' ? part.name + ' = ' + (part.init ?? '') + '（页面取时' + (val && /^\d{13}$/.test(val) ? (r.time >= Number(val) ? '；这次比发请求早 ' + (r.time - Number(val)) : '；这次比发请求晚 ' + (Number(val) - r.time)) + ' 毫秒' : '') + '）'
          : part.init ? part.name + ' = ' + part.init : '变量 ' + part.name;
      const sp = spot(part.fieldAt ?? part.at);
      inputs.push(sp.follow(provLink('info', part.field + '：' + fromText + '，作为' + (f.where === 'query' ? '地址参数 ' : '字段 ') + part.field + ' 发出' + (val !== undefined ? '（这次是 ' + JSON.stringify(val.length > 40 ? val.slice(0, 40) + '…' : val) + '）' : '') + '，写在 ' + sp.text + '（点这里定位）', '在代码里定位它', sp.jump)));
    }
  } else {
    // 重算找到的拼法：各个字段这次的值
    const fieldsUsed = stepsOf(root).filter((n): n is Extract<IrNode, { op: 'field' }> => n.op === 'field').map((n) => n.name);
    const vals = [...new Set(fieldsUsed)].map((n) => n + ' = ' + JSON.stringify([...first.query, ...first.body].find((q) => q.name === n)?.value ?? ''));
    if (vals.length) inputs.push(provLine('info', '其中 ' + vals.join('、') + '（这次请求里的值）'));
  }
  const pipe = pipeBlock(r, f, root, v, samples, [], code ? [{ url: code.p.sc.url, hash: scriptHash(code.p.sc.source) }] : []);
  return { formula, inputs, pipe, placed: code ? code.call.parts.filter((x) => x.kind === 'lit').map((x) => (x as { text: string }).text) : [] };
}
/** 标准算法的管线：核对了几个请求、各步、规则（摘要、分组加密用；v 已经全都对上） */
function pipeBlock(r: NetworkRequestInfo, f: WireField, root: IrNode, v: IrVerdict, samples: IrSample[], clocks: (number | undefined)[], scripts: RuleScript[]): HTMLElement[] {
  const st = stepLines(root, samples, (_, i) => clocks[i]);
  const pipe: HTMLElement[] = [];
  if (analyzed(v)) pipe.push(provHead('ok', '管线', st.steps.length + ' 步；这一页 ' + v.n + ' 个请求按它算出的值和线上的逐字相同'));
  // 没定的原因只剩请求不到 3 个（2026-12-15：这一页看不出来的写法不再算，见 analyzed）
  else pipe.push(provHead('info', '管线', st.steps.length + ' 步；这一页 ' + v.n + ' 个请求都对上了', { hint: (v.n < 3 ? '要 3 个以上的请求' : '有认不出的一段') + '。翻页、换条件，让页面多发几个带这个字段的请求，再点这个字段' }));
  pipe.push(stepsBox(st));
  const rl = ruleLines(f, r, { root, verdict: v, samples, scripts });
  if (rl.head) pipe[0] = rl.head;
  attachRuleMenu(pipe[0], rl.menu);
  pipe.push(...rl.lines);
  return pipe;
}
/** 分组加密的字段最多再等多久：算法已经写得出了，多知道的只是明文怎么拼的 */
const CIPHER_PIPE_MS = 1500;
/**
 * 2026-12-25 加密识别升级第 1.4 步：在一个值上解开的分组加密（cipher-search.ts）写成管线——各个请求的值都解开，明文用请求里的值解释，再加密回去逐字比。
 * 写不成的（密钥只在页面闭包里读到、IV 每次随机、明文里有请求里没有的东西……）返回空的，照原来的显示
 */
export async function cipherPipe(r: NetworkRequestInfo, f: WireField, hit: CipherHit, samples: IrSample[], consts: string[], scripts: RuleScript[], findings: CryptoFinding[] = []): Promise<HTMLElement[]> {
  const spec = cipherSpecOf(hit);
  if (!spec || samples.length < 2) return [];
  const sl = await searchLeadFor(f, samples, consts, { ciphers: [spec], findings, maxMs: CIPHER_PIPE_MS });
  if (!sl || sl.verdict.unknown || sl.verdict.exact !== sl.verdict.n || !cipherOf(sl.root)) return [];
  if (analyzed(sl.verdict)) notePipe(r, f, sl.root, sl.samples, sl.clocks);
  return pipeBlock(r, f, sl.root, sl.verdict, sl.samples, sl.clocks, scripts);
}
/**
 * 2026-12-25：只是编码的值（Base64 的 page|MD5(kw + 盐)），解开的文本里套着摘要的：各个请求都解开，文本怎么由请求里的值和脚本里的字面量拼成的写成管线。
 * 有一段解释不了、里面没有摘要的返回空的，照原来的显示
 */
export async function encodedPipe(r: NetworkRequestInfo, f: WireField, samples: IrSample[], consts: string[], scripts: RuleScript[], findings: CryptoFinding[]): Promise<HTMLElement[]> {
  const sl = await searchLeadFor(f, samples, consts, { findings, maxMs: CIPHER_PIPE_MS });
  if (!sl || sl.verdict.unknown || sl.verdict.exact !== sl.verdict.n || !stepsOf(sl.root).some((n) => n.op === 'digest')) return [];
  if (analyzed(sl.verdict)) notePipe(r, f, sl.root, sl.samples, sl.clocks);
  return pipeBlock(r, f, sl.root, sl.verdict, sl.samples, sl.clocks, scripts);
}
/** 管线里的分组加密那一步；没有、不止一步的 undefined */
function cipherOf(root: IrNode): Extract<IrNode, { op: 'cipher' }> | undefined {
  const all = stepsOf(root).filter((n): n is Extract<IrNode, { op: 'cipher' }> => n.op === 'cipher');
  return all.length === 1 ? all[0] : undefined;
}
function pipelineLines(lead: XorLeadView, f: WireField, r: NetworkRequestInfo): HTMLElement[] {
  const samples: IrSample[] = lead.samples.map((s, i) => (lead.raws[i] !== undefined ? { ...s, raw: lead.raws[i] } : s));
  // 密钥和上面参数框里写的一样：记录到它是哪个参数的照那个参数写；脚本自己用这个密钥藏了别的串的，按脚本的起点写
  const hid = lead.w?.hidden;
  const arg = lead.seen?.key;
  const key = arg ? { text: arg.text, shift: arg.shift, ev: '密钥是运行时算出来的，记录到的调用里，' + labelInText(lead.seen!.fn).trimStart() + '的参数 ' + arg.name + ' 就是它' } : hid ? { text: hid.canon, shift: hid.shift, ev: '密钥用各次请求的值和接口路径反推出来；脚本里用它藏了 ' + hid.found.length + ' 个串，起点照脚本' } : undefined;
  const p0 = envelopePipeline(lead.env, samples, { inQuery: f.where === 'query', sortedHint: !!lead.w && /\.sort\(\)/.test(lead.w.code), key });
  if (!p0) return [];
  // 2026-12-10 第 4 步：Base64 的写法这一页的值看不出来时，看记录加密调用记到的、交给浏览器自带 btoa 的串
  const st = settleByBtoa(p0.root, samples, p0.clocks, btoaArgs());
  const p = { ...p0, root: markSeen(st?.root ?? p0.root, samples, p0.clocks, btoaArgs()) };
  const v = verifyPipeline(p.root, samples, { clock: (_, i) => p.clocks[i], expect: (_, i) => p.expect[i] });
  // 2026-12-10 第 3 步：站点规则（本机）。核对过的存起来，以后打开接着核对、累积；存的那一版对不上的照实写
  const rl = ruleLines(f, r, { root: p.root, verdict: v, samples, scripts: lead.sc ? [{ url: lead.sc.url, hash: scriptHash(lead.sc.source) }] : [] });
  const { steps, no, lines } = stepLines(knownBy(rl.rule, p.root, v), samples, (_, i) => p.clocks[i]);
  const out: HTMLElement[] = [];
  if (v.unknown) out.push(provHead('warn', '管线', '有认不出的一段，还不能执行'));
  else if (analyzed(v)) out.push(provHead('ok', '管线', steps.length + ' 步；这一页 ' + v.n + ' 个请求按它算出的值和线上的逐字相同'));
  else if (v.exact === v.n) {
    // 没定的原因：请求不到 3 个（2026-12-15：这一页看不出来的写法不再算没定的原因，见 analyzed）
    out.push(provHead('info', '管线', steps.length + ' 步；这一页 ' + v.n + ' 个请求都对上了', { hint: '要 3 个以上的请求。翻页、换条件，让页面多发几个带这个字段的请求，再点这个字段' }));
  }
  else {
    const f0 = v.fails[0];
    out.push(provHead('warn', '管线', '这一页 ' + v.n + ' 个请求里 ' + (v.n - v.exact) + ' 个算出的值和线上的不一样' + (f0.at ? '：第 ' + no.get(f0.at) + ' 步对不上' : '')));
  }
  out.push(algorithmCard('计算步骤', stepsBox({ steps, lines })));
  const pl = primLine(r);
  if (pl) out.push(pl);
  // Base64 的写法还没定：记录加密调用时也盯浏览器自带的 btoa（2026-12-15：不再单为它给记录的入口，这一页分不出的地方不写，见 analyzed）
  if (!st && v.unsure.some((u) => /Base64/.test(u))) session.btoaWanted = f.field;
  if (rl.head) out[0] = rl.head;
  if (analyzed(v) || rl.head) notePipe(r, f, p.root, samples, p.clocks);
  attachRuleMenu(out[0], rl.menu);
  out.push(...rl.lines);
  return out;
}
/**
 * 发这个请求之前最近那一次写字段的调用里页面调用的浏览器自带函数，按先后写成一行：sort → join("") → btoa("MQ==") → new Date → …
 * 连着的同一个函数合成一个（×N）；实参是字符串的写前 24 个字符。没记到时 null
 */
function primLine(r: NetworkRequestInfo): HTMLElement | null {
  const near = primCalls.filter((c) => c.time <= r.time + 1000 && r.time - c.time < 10_000);
  if (!near.length) return null;
  const last = near[near.length - 1].within;
  const group = near.filter((c) => c.within === last).sort((a, b) => a.seq - b.seq);
  const short = (s: string): string => JSON.stringify(s.length > 24 ? s.slice(0, 24) : s).replace(/"$/, s.length > 24 ? '…"' : '"');
  const one = (c: CallRecordRow): string => {
    const a = c.args.find((x) => x.frame === 0 && x.arg === 0 && typeof x.s === 'string');
    const how = c.what === 'sort' && c.argc === 0 ? '（没传比较函数：按字典序）' : c.what === 'random' ? '（随机数）' : '';
    return c.label + (a?.s !== undefined ? '(' + short(a.s) + ')' : '') + how;
  };
  const parts: { text: string; n: number }[] = [];
  for (const c of group) {
    const t = one(c), prev = parts[parts.length - 1];
    if (prev && prev.text.split('(')[0] === t.split('(')[0] && c.what !== 'btoa' && c.what !== 'atob' && c.what !== 'join') prev.n++;
    else parts.push({ text: t, n: 1 });
  }
  // 记录器同一次里一个函数记到 4 次就不再记（逐个字符的循环）
  const counts = new Map<string, number>();
  for (const c of group) counts.set(c.what, (counts.get(c.what) ?? 0) + 1);
  const capped = [...counts.values()].some((n) => n >= 4) ? '（同一个函数调用多的只记了前 4 次）' : '';
  return provLine('info', '写这个字段时页面调用的浏览器自带函数（按先后）：' + parts.map((p) => p.text + (p.n > 1 ? ' ×' + p.n : '')).join(' → ') + capped);
}
/** 记到的交给浏览器自带 btoa 的串（调用处的第一个实参；页面换掉了 btoa 的不算） */
function btoaArgs(): string[] {
  return [...nativeCalls.filter((c) => c.what === 'btoa' && c.kind === 'native'), ...primCalls.filter((c) => c.what === 'btoa' && c.note !== 'hook')].flatMap((c) => c.args.filter((a) => a.frame === 0 && a.arg === 0 && typeof a.s === 'string').map((a) => a.s!));
}
const RULES_KEY = 'obSiteRules';
export let siteRules: SiteRule[] = [];
export function loadSiteRules(): void {
  void (async () => { try { siteRules = parseRules((await chrome.storage.local.get(RULES_KEY))[RULES_KEY]); } catch { /* 读不到就当没有规则 */ } })();
}
function saveRules(): void { void chrome.storage.local.set({ [RULES_KEY]: siteRules }).catch(() => { /* 存不下：这次照常显示，下次没有规则 */ }); }
/** 这次打开面板已经算进规则的请求（按值）：同一页点两次不重复累积 */
export const ruleCounted = new Map<string, Set<string>>();
/** 2026-12-14（独立复核 #8）：按站点、字段在哪（地址、正文、请求头……）、字段名分开数：同名的地址参数和请求头不混在一起 */
const countKey = (origin: string, f: WireField): string => origin + ' ' + f.where + ' ' + f.path;
/** 这一页用来核对规则的：这一页自己合成的管线（有的话）和它的核对结果、样本、写入的脚本 */
interface RulePage { root?: IrNode; verdict?: ReturnType<typeof verifyPipeline>; samples: IrSample[]; scripts: RuleScript[] }
/** 自定义算法标题：沿用普通加密方式的绿色标题，右侧放重算组数和规则操作菜单。 */
function customAlgorithmHead(groups: number, menu?: HTMLElement, name = '自定义算法'): HTMLElement {
  const head = provHead('ok', '加密方式', name);
  head.classList.add('arith-head');
  const tools = cardNode('span', 'rule-tools');
  tools.append(cardNode('span', 'arith-check', groups + ' 组重算一致'));
  if (menu) tools.append(menu);
  head.append(tools);
  return head;
}
function attachRuleMenu(head: HTMLElement, menu?: HTMLElement): void {
  if (!menu) return;
  head.classList.add('rule-head');
  head.append(menu);
}
/** head：规则累积下来定了、这一页单看没定时，换掉管线那一行。菜单放在最终显示的标题上。 */
function ruleLines(f: WireField, r: NetworkRequestInfo, page: RulePage): { head?: HTMLElement; lines: HTMLElement[]; menu?: HTMLElement; rule?: SiteRule; run?: RuleRun; ruleVerdict?: ReturnType<typeof verifyPipeline> } {
  let origin = '';
  try { origin = new URL(r.url).origin; } catch { return { lines: [] }; }
  const { samples, verdict: v } = page;
  const existing = findRule(siteRules, origin, f.where, f.path);
  // 存的那一版和这一页合成的不一样（或者这一页合成不出）：用存的跑一遍——用规则里的密钥把值解开、取出时间那一段推回这一页的运行时偏移
  let run: RuleRun | undefined;
  let ruleVerdict: ReturnType<typeof verifyPipeline> | undefined;
  if (existing?.enabled && (!page.root || !samePipeline(existing.pipeline, page.root))) {
    run = ruleRun(existing.pipeline, samples);
    const rv = verifyPipeline(run.root, samples, { clock: (_, i) => run!.clocks[i] });
    // 各请求推出的偏移差得比 limit 还多（毫秒的 2 秒、秒的 3 秒，只到整秒的毫秒也是 3 秒，和搜索认时间时一样）：时间那一步对不上这一页（规则的时间写法不对）
    ruleVerdict = run.skew > run.limit ? { ...rv, exact: 0 } : rv;
  }
  const counted = ruleCounted.get(countKey(origin, f)) ?? new Set<string>();
  const input: PageInput = {
    origin, field: { where: f.where, path: f.path }, ...(page.root && v ? { root: page.root, verdict: v } : {}), ...(ruleVerdict ? { ruleVerdict } : {}),
    endpoints: [...new Set(samples.map((s) => s.path))], scripts: page.scripts,
    fresh: samples.filter((s) => !counted.has(s.value)).length, now: Date.now(),
  };
  const { rule, change } = applyPage(existing, input);
  if (!rule) return { lines: [] };
  if (change !== 'failed' && change !== 'disabled') {
    siteRules = putRule(siteRules, rule);
    saveRules();
    for (const s of samples) counted.add(s.value);
    ruleCounted.set(countKey(origin, f), counted);
  }
  const tally = '累计 ' + rule.requests + ' 个请求（分 ' + rule.pages + ' 次核对）都对上了';
  const scriptsChanged = !!existing && change === 'updated' && existing.scripts.length > 0 && input.scripts.length > 0 && !existing.scripts.some((x) => input.scripts.some((y) => y.url === x.url && y.hash === x.hash));
  // 2026-12-15 用户：「能分析出来就不要写不确定」：存下来的规则都是 3 个以上请求逐字对上的（storable），候选的也照定了的写；
  // 候选只在本机里留着这一页分不出的地方，以后的请求接着核对（对不上时照实写「对不上」）
  const line = change === 'created'
    ? provHead('ok', '规则', '存在本机', { hint: '下次打开这个站点，点这个字段直接用它核对' })
    : change === 'verified' || change === 'promoted' ? provHead('ok', '规则', tally)
        : change === 'updated' ? provHead('warn', '规则', '本机存的规则这一页对不上' + (scriptsChanged ? '（写它的脚本换了）' : '') + '，换成这一页的规则')
          : change === 'failed' ? provHead('warn', '规则', '本机存的规则这一页对不上', { hint: (ruleVerdict ? ruleVerdict.n - ruleVerdict.exact + ' 个请求按它算出的值和线上的不一样；' : '') + (page.root ? '这一页的值也没能合成出全都对上的管线，所以没有改存的规则' : '这一页的请求不够，合成不出新的管线，所以没有改存的规则') })
            : provHead('info', '规则', '本机存的这条已停用');
  // 2026-12-15 用户（截图圈出「规则：本机第 1 版，累计 7 个请求（分 4 次核对）都对上了」）：「规则就不用显示了」。
  // 这一行都不显示（元素还在，核对脚本照样读得到，同 provEvidence 的 hide）。这一页对不上、没有用它（failed）时按钮也不显示：
  // 上面没有一句说到规则，单独一个「停用这条规则」看不懂
  line.style.display = 'none';
  const menu = change === 'failed' ? undefined : ruleActionMenu(() => {
    // 面板显示后，后续核对可能更新规则。菜单每次打开都以当前状态为准。
    const current = findRule(siteRules, origin, f.where, f.path) ?? rule;
    const put = (next: SiteRule, msg: string): void => {
      siteRules = putRule(siteRules, next);
      saveRules();
      setStatus(msg);
    };
    const items = [{
      label: current.enabled ? '停用这条规则' : '启用这条规则',
      tip: current.enabled ? '暂停使用和更新这条规则，可随时启用' : '下次点击这个字段时使用这条规则',
      run: () => put(setEnabled(current, !current.enabled, Date.now()), current.enabled ? '已停用：再点这个字段起不再用它' : '已启用：再点这个字段起接着用'),
    }];
    if (current.history.length) items.push({
      label: '回滚到上一版', tip: '换回上一版的管线（这一版丢掉）',
      run: () => { const back = rollback(current); if (back) put(back, '已回滚到上一版：再点这个字段起用它'); },
    });
    return items;
  });
  // 规则累积下来 3 个以上请求都对上了、这一页单看没定（这一页请求不到 3 个）：管线那一行照规则写（2026-12-15：候选的也算）
  const head = page.root && v && rule.enabled && !analyzed(v) && v.exact === v.n && !v.unknown && (change === 'verified' || change === 'promoted')
    ? provHead('ok', '管线', stepsOf(page.root).length + ' 步；这一页 ' + v.n + ' 个请求按它算出的值和线上的逐字相同') : undefined;
  return { ...(head ? { head } : {}), lines: [line], ...(menu ? { menu } : {}), rule, ...(run ? { run } : {}), ...(ruleVerdict ? { ruleVerdict } : {}) };
}
/**
 * 2026-12-10 第 3 步：这一页合成不出管线（例如只有一个请求、反推不出密钥）、本机有这个站点这个字段的规则：直接用规则。
 * ok：这一页的请求按规则算出的值和线上的逐字相同（写出加密方式、管线、规则）；不 ok：只写规则那一行（照实写对不上），接着走原来的分析
 */
export async function ruleOnlyLines(r: NetworkRequestInfo, f: WireField, alive: () => boolean = () => true): Promise<{ ok: boolean; lines: HTMLElement[]; shown?: RuleShown } | null> {
  let origin = '';
  try { origin = new URL(r.url).origin; } catch { return null; }
  const rule0 = findRule(siteRules, origin, f.where, f.path);
  if (!rule0?.enabled) return null;
  const samples = fieldSamples(r, f);
  if (!samples.length) return null;
  // 2026-12-10 第 4 步收尾：候选规则里 Base64 的写法还没定：和这一页合成出管线时一样，看记录加密调用记到的、交给浏览器自带 btoa 的串。
  // 定下来的管线当成这一页的管线交给规则那一行（和规则是同一条管线：规则照第 3 步升成定了）
  const b64Open = (u: string[]): boolean => u.some((x) => /Base64/.test(x));
  let page: RulePage = { samples, scripts: [] };
  if (rule0.status === 'candidate' && b64Open(rule0.unsure)) {
    const st = settleRuleByBtoa(rule0.pipeline, samples, btoaArgs());
    if (st) page = { root: st.root, verdict: st.verdict, samples, scripts: [] };
  }
  // 2026-12-14 第 5 步：候选规则里还有 Base64 写法之外、单看值就分得出的地方（参数名各次都一样、两种拼法一样、两个字段的值一样……）：
  // 用这一页的请求再搜一次。搜出来和规则是同一条管线的，当成这一页的管线交给规则那一行：这一页的值分得出的那处就定了（同第 3 步）。
  // 要靠脚本里的字面量才查得出的几句（needsScript）这一页查不了，照旧留着；密钥、减去的数照规则里的给（常量的值不给：写死的还是算出来的要看脚本）
  // 2026-12-14（独立复核 #1、#8）：这一页的请求都核对过了（同一页再点一次）：没有新的值，什么也定不下来，不再搜；
  // 等搜的时候用户点了别的字段：不再往下（不存规则、不改 btoa 盯的字段）
  const counted = ruleCounted.get(countKey(origin, f));
  if (!page.root && rule0.status === 'candidate' && worthSearchAgain(rule0.unsure) && samples.some((s) => !counted?.has(s.value))) {
    const sl = await searchLeadFor(f, samples, ruleLiterals(rule0.pipeline), { variants: ruleVariants(rule0.pipeline), ciphers: ruleCiphers(rule0.pipeline) });
    if (!alive()) return null;
    const pg = sl ? pageFromSearch(rule0, sl) : null;
    if (pg) page = { ...pg, samples, scripts: [] };
  }
  // 2026-12-16（match/12）：写法早就定了的规则，这一页记录到了那次 btoa：也当成这一页的管线，记进规则
  if (!page.root) {
    const run = ruleRun(rule0.pipeline, samples), root = markSeen(run.root, samples, run.clocks, btoaArgs());
    const v = root !== run.root && run.skew <= run.limit ? verifyPipeline(root, samples, { clock: (_, i) => run.clocks[i] }) : null;
    if (v && !v.unknown && v.exact === v.n) page = { root, verdict: v, samples, scripts: [] };
  }
  const rl = ruleLines(f, r, page);
  // 规则跑过一遍的（这一页没有定下来的管线，或者定下来的和规则不是同一条）照规则的写；否则照定下来的写
  const root0 = rl.run?.root ?? page.root, rv = rl.ruleVerdict ?? page.verdict, rule = rl.rule;
  if (!rv || !root0 || !rule) return null;
  if (rv.exact !== rv.n || rv.unknown) return { ok: false, lines: rl.lines };
  const p: Piped = { root: knownBy(rule, root0, rv), samples, clocks: (rl.run ?? ruleRun(rule.pipeline, samples)).clocks };
  const st = stepLines(p.root, samples, (_, i) => p.clocks[i]);
  notePipe(r, f, p.root, samples, p.clocks);
  // 2026-12-15 用户：「能分析出来就不要写不确定」：候选规则（存的时候 3 个以上请求逐字对上，只是有这一页分不出的地方）也照定了的写
  const cand = rule.status === 'candidate';
  // 2026-12-25：里面是标准的分组加密的，写它的名字；这次请求解开后的明文照样写
  const enc = cipherOf(p.root), ran = enc ? runPipeline(p.root, samples[0], { clock: p.clocks[0] }) : null;
  const plain = enc && ran && !('error' in ran) ? ran.trace.get(enc.of) : undefined;
  const head = customAlgorithmHead(rv.n, rl.menu, enc ? cipherLabel(enc) : undefined);
  // 2026-12-15：这些值都是按规则逐字算出来的（「同一字段有不止一种长度」那句看它，见 showFieldProvenance）
  explained.set(head, new Set(samples.map((s) => s.value)));
  const box = stepsBox(st), lines: HTMLElement[] = [head, algorithmCard('计算步骤', box)];
  if (plain !== undefined) lines.push(provHead('info', '解开后的明文', ''), bodyBlock(plain, { plain: true }));
  const pl = primLine(r);
  if (pl) lines.push(pl);
  // 规则里 Base64 的写法还没定：记录加密调用时也盯浏览器自带的 btoa（同 pipelineLines）。写这个字段的函数这一页没找（没有合成），
  // 上次点别的字段留下的起点不用：btoa 在全局盯（2026-12-15：不再单为它给记录的入口，见 analyzed）
  if (cand && b64Open(rule.unsure)) {
    session.btoaWanted = f.field;
    if (session.traceSeedsFor && session.traceSeedsFor.field !== f.field) session.traceSeedsFor = null;
  }
  return { ok: true, lines: [...lines, ...rl.lines], shown: { p, head, box } };
}

// ── 2026-12-16 Base64 那一步是不是浏览器自带的 btoa 做的（core/btoa-source.ts、core/btoa-settle.ts） ──
/** 一条管线和它核对过的请求（clocks：和 verifyPipeline 用的一样） */
interface Piped { root: IrNode; samples: IrSample[]; clocks: (number | undefined)[] }
/** 按规则写出来的步骤：找到写入位置以后再从代码里看一遍、改写用 */
export interface RuleShown { p: Piped; head: HTMLElement; box: HTMLElement }
/** 找到的一处写入，排好了先后的（showFieldProvenance）。rec：算出这个值的那次加密调用经过这一处写入（line），或发生在它所在的函数执行期间（fn） */
export interface FoundWriter { sc: Script; scriptId: string; w: RelatedWriter; restored: boolean; /** 位置所在的那一份代码（restored：还原后的那一版） */ code: string; offStack: boolean; pausedIn?: boolean; rec?: 'line' | 'fn' }
/** 写入点和取值点分别定位；还原后的偏移不能直接当作原文偏移。 */
export const writerSpot = (x: FoundWriter, offset: number, label: string): CodeSpot => codeSpot(x.sc, x.code, offset, x.restored, label, x.scriptId);
export function headerValueSourceLines(x: FoundWriter): HTMLElement[] {
  const sources = x.w.valueSources;
  if (!sources?.length) return [];
  return sources.map((s, i) => {
    const title = sources.length > 1 ? `取值来源候选 ${i + 1}（静态推断）` : '取值来源（静态推断）';
    const base = !x.restored && s.line === 1 && isInlineScript(x.sc) ? (discoveredScripts.get(x.scriptId)?.startColumn ?? x.sc.startColumn ?? 0) : 0;
    const spot = writerSpot(x, s.start, '取值来源');
    const where = (x.restored ? spot.text : scriptLabel(x.sc) + ' 第 ' + pageLine(x.sc, s.line) + ' 行') + '第 ' + (base + s.column + 1) + ' 列';
    return spot.follow(provLink('info', title + '：' + s.text + ' · ' + where, '点击定位赋值右侧的表达式；静态位置不代表本次一定执行', spot.jump));
  });
}
/** 全都对上的、和规则是同一条的：这一页没看出来、规则里以前看出来了的（这一步是浏览器自带的 btoa）照规则的写 */
const knownBy = (rule: SiteRule | undefined, root: IrNode, v: IrVerdict): IrNode => (rule && !v.unknown && v.exact === v.n && samePipeline(root, rule.pipeline) ? keepKnown(root, rule.pipeline) : root);
/** 写这个字段的脚本（最多 3 个），和它内容的哈希 */
export const writerScripts = (prepared: { sc: Script; writers: FieldWriter[] }[]): RuleScript[] => prepared.filter((p) => p.writers.length).slice(0, 3).map((p) => ({ url: p.sc.url, hash: scriptHash(p.sc.source) }));
/** 页面有没有把全局的 btoa 换成自己的函数（记录时看到的，或者脚本里写着的）：换掉了的不能说是浏览器自带的。看不了的脚本当成换了 */
const btoaSwaps = new WeakMap<Script, boolean>();
async function btoaReplaced(alive: () => boolean): Promise<boolean> {
  if (nativeCalls.some((c) => c.what === 'btoa' && c.kind === 'hook') || primCalls.some((c) => c.what === 'btoa' && c.note === 'hook')) return true;
  for (const sc of [...scripts, ...(session.rtStatus === 'connected' ? unlistedScripts(true) : [])]) {
    let yes = btoaSwaps.get(sc);
    if (yes === undefined) {
      yes = mayReplaceBtoa(sc.source) && (sc.source.length > 3_000_000 || ((await localTry<boolean>({ job: 'replaces-btoa', code: sc.source }, 'field', '核对加密方式：分析 ' + scriptLabel(sc) + ' 出错')) ?? true));
      if (!alive()) return true;
      btoaSwaps.set(sc, yes);
    }
    if (yes) return true;
  }
  return false;
}
/**
 * 2026-12-16 用户（猿人学 match/12，第 38 行 m: btoa("yuanrenxue" + page)）：「如果这一步实际由浏览器原生 btoa 完成……请在规则步骤或证据中写出
 * 『浏览器自带 btoa』，不要把它完全抹成通用 Base64」。管线（已经逐字对上的）里有 Base64 时，按排好的先后看写这个字段的代码：就是 btoa(…) 算的，
 * 返回标好的管线。这次的值是它写的就算；定不了是不是它写的，要写死的字（4 个以上）和各次的值都对得上，同一档里又没有别的写法。看不出来的：null
 */
export async function btoaInCode(p: Piped, f: WireField, found: FoundWriter[], prepared: { sc: Script; code: string }[], alive: () => boolean): Promise<IrNode | null> {
  if (!stepsOf(p.root).some((n) => n.op === 'base64')) return null;
  const near = found.slice(0, 12), exprs = new Map<Script, (WrittenExpr | null)[]>();
  let hit: { root: IrNode; role: RelatedWriter['role'] } | null = null;
  for (const x of near) {
    const code = prepared.find((y) => y.sc === x.sc)?.code ?? x.sc.source, mine = near.filter((y) => y.sc === x.sc);
    let list = exprs.get(x.sc);
    if (!list) {
      list = (await localTry<(WrittenExpr | null)[]>({ job: 'written-exprs', code, spots: mine.map((y) => ({ start: y.w.start, end: y.w.end })), field: f.field, cookie: f.where === 'cookie' }, 'field', '字段溯源：分析 ' + scriptLabel(x.sc) + ' 出错')) ?? [];
      if (!alive()) return null;
      exprs.set(x.sc, list);
    }
    const e = list[mine.indexOf(x)], got = e ? settleByCode(p.root, p.samples, p.clocks, e, (at) => codeSpot(x.sc, code, at, x.restored).text) : null;
    const sure = x.rec === 'line' || x.w.role === 'last' || x.w.role === 'on-stack' || (x.w.role === 'called-before' && !!x.w.certain);
    if (got === 'other') { if (!hit || hit.role === x.w.role) return null; continue; }
    if (got && (sure || got.lits >= 4)) hit ??= { root: got.root, role: x.w.role };
    if (hit && sure) break;
  }
  return hit && !(await btoaReplaced(alive)) && alive() ? hit.root : null;
}
/**
 * 按规则写出来的步骤：写它的代码找到了，再从代码里看一遍，看出来的改写上面的步骤、记进规则（以前存的规则里没有这一项，用户机器上的多半就是这种）。
 * 写它的脚本换过了、代码里又看不出来的：以前看出来的不算了
 */
export async function ruleStepsByCode(shown: RuleShown, r: NetworkRequestInfo, f: WireField, found: FoundWriter[], prepared: { sc: Script; code: string; writers: FieldWriter[] }[], alive: () => boolean): Promise<void> {
  const { p, head, box } = shown;
  let root = await btoaInCode(p, f, found, prepared, alive);
  if (!alive()) return;
  if (root) ruleLines(f, r, { root, verdict: verifyPipeline(root, p.samples, { clock: (_, i) => p.clocks[i] }), samples: p.samples, scripts: [] });
  else {
    const rule = findRule(siteRules, new URL(r.url).origin, f.where, f.path), now = writerScripts(prepared);
    if (!rule?.enabled || sameScripts(rule.scripts, now) || !stepsOf(p.root).some((n) => n.op === 'base64' && n.by)) return;
    const plain = (n: IrNode): IrNode => JSON.parse(JSON.stringify(n, (k, v) => (k === 'by' ? undefined : v))) as IrNode;
    root = plain(p.root);
    siteRules = putRule(siteRules, { ...rule, pipeline: plain(rule.pipeline) });
    saveRules();
  }
  const st = stepLines(root, p.samples, (_, i) => p.clocks[i]);
  box.replaceChildren(...Array.from(stepsBox(st).children));
}

// ── 2026-12-14 未知自定义算法第 5 步：超出已知结构的合成（core/pipeline-search.ts） ──
/** Base64 写法那两句（标准还是 URL 写法、带不带 =）：记到 btoa 就定得下来（btoa-settle.ts） */
const B64_STYLE = /Base64 是标准写法|Base64 带不带 =/;
interface SearchLead { root: IrNode; clocks: (number | undefined)[]; verdict: IrVerdict; samples: IrSample[]; cut: boolean }
/** 加密方式那一行 → 搜到的管线逐字算出来的值（全都对上时）：「同一字段有不止一种长度」那句里的值都在这里面，才去掉那句 */
export const explained = new WeakMap<HTMLElement, Set<string>>();
/**
 * 这一页带这个字段的请求当样本：接口路径、地址里别的参数、正文第一层的字段，地址参数带原样的写法；值一样的只要一个，最多 12 个，r 在最前。
 * 同一个站点、同一类请求的都算（不同接口的也要：接口路径、参数不一样才看得出用的是哪些）
 */
export function fieldSamples(r: NetworkRequestInfo, f: WireField): IrSample[] {
  const raw = (x: NetworkRequestInfo): string | undefined => (f.where === 'query' ? rawQueryValue(x.url, f.field) : undefined);
  const v0 = f.value.trim();
  const first = envelopeSampleOf(r, f, v0);
  if (!first) return [];
  const samples: IrSample[] = [{ ...first, ...(raw(r) !== undefined ? { raw: raw(r) } : {}) }];
  const seen = new Set([v0]);
  for (const x of requests) {
    if (samples.length >= 12) break;
    if (x === r) continue;
    const val = sameFieldIn(x, r, f).map((s) => s.trim()).find((s) => !seen.has(s));
    if (!val) continue;
    const s = envelopeSampleOf(x, f, val);
    if (s) { samples.push({ ...s, ...(raw(x) !== undefined ? { raw: raw(x) } : {}) }); seen.add(val); }
  }
  return samples;
}
/** 一个请求当管线的样本（带地址里原样的写法）：导出签名函数时用 */
export function irSampleOf(x: NetworkRequestInfo, f: WireField, value: string): IrSample | null {
  const s = envelopeSampleOf(x, f, value), raw = f.where === 'query' ? rawQueryValue(x.url, f.field) : undefined;
  return s && { ...s, ...(raw !== undefined ? { raw } : {}) };
}
/** 在 Worker 里搜（core/pipeline-search.ts）；少于 2 个不同的值不搜。consts：脚本里的字面量（常量、密钥、减去的数只从这里认） */
export async function searchLeadFor(f: WireField, given: IrSample[], consts: string[], more: { findings?: CryptoFinding[]; variants?: DigestVariant[]; ciphers?: CipherSpec[]; maxMs?: number } = {}, owner: LocalOwner = 'field'): Promise<SearchLead | null> {
  if (given.length < 2) return null;
  // 2026-12-14（独立复核 #1）：按发请求的先后排好再搜：点哪一个请求都是同一组样本、同样的先后，搜出来一样
  const samples = [...given].sort((a, b) => a.time - b.time || (a.value < b.value ? -1 : a.value > b.value ? 1 : 0));
  // 2026-12-15（match/1）：搜索的时间按字面量多少给（searchBudgetMs），不再固定 300 ms
  // 'ahead'：和试密钥同时跑，两边都会慢一点，多给三成时间，搜到的不比单独跑少
  const res = await localTry<SearchResult | null>({ job: 'pipeline-search', input: { samples, consts, tables: scriptBase64Tables().map((x) => x.table), budgetMs: Math.min(more.maxMs ?? Infinity, Math.round(searchBudgetMs(consts.length) * (owner === 'ahead' ? 1.3 : 1))), btoaArgs: btoaArgs(), inQuery: f.where === 'query', ...(more.findings?.length ? { findings: more.findings } : {}), ...(more.variants?.length ? { variants: more.variants } : {}), ...(more.ciphers?.length ? { ciphers: more.ciphers } : {}) } }, owner, '核对加密方式：搜算法的步骤出错');
  if (!res) return null;
  // Worker 送回来的是副本：这里再核对一遍（步骤编号、对不上的那一步按这里的节点）
  const verdict = verifyPipeline(res.root, samples, { clock: (_, i) => res.clocks[i] });
  const sl: SearchLead = { root: res.root, clocks: res.clocks, verdict, samples, cut: res.cut };
  // 2026-12-16（match/12）：全都对上的，记录加密调用时记到的 btoa 标在它做的那一步上
  return verdict.unknown || verdict.exact !== verdict.n ? sl : leadWith(sl, markSeen(sl.root, samples, sl.clocks, btoaArgs()));
}
/** 换成标过的管线（算法没变，只是多知道了一些），重新核对一遍 */
export const leadWith = (sl: SearchLead, root: IrNode): SearchLead => (root === sl.root ? sl : { ...sl, root, verdict: verifyPipeline(root, sl.samples, { clock: (_, i) => sl.clocks[i] }) });
/**
 * 搜到的、全都逐字对上的管线写成加密方式：3 个以上的请求（或者本机规则累积下来 3 个以上）都对上了的直接写结论，
 * 有这一页分不出的地方也一样（2026-12-15 用户：「能分析出来就不要写不确定」，见 analyzed）；
 * 不到 3 个请求的：写不确定，原因是请求不够。步骤照写，规则照第 3 步存本机。
 * Base64 的写法没定时，记录加密调用也盯浏览器自带的 btoa（入口由调用的地方给）
 */
export function searchLeadLines(r: NetworkRequestInfo, f: WireField, sl: SearchLead, scripts: RuleScript[]): { lines: HTMLElement[]; settled: boolean } {
  const { verdict: v, samples } = sl;
  const rl = ruleLines(f, r, { root: sl.root, verdict: v, samples, scripts });
  const p: Piped = { root: knownBy(rl.rule, sl.root, v), samples, clocks: sl.clocks };
  const st = stepLines(p.root, samples, (_, i) => p.clocks[i]);
  const settled = analyzed(v) || !!rl.head;
  if (settled) notePipe(r, f, p.root, samples, p.clocks);
  let head: HTMLElement;
  if (settled) head = customAlgorithmHead(v.n, rl.menu);
  else {
    // 调用前已经是全都逐字对上、没有认不出的：没定只会是请求不到 3 个
    head = provHead('warn', '加密方式', '不确定', { hint: '让页面多发几个带这个字段的请求，再点这个字段', tip: '这一页 ' + v.n + ' 个请求按下面的步骤算都和线上的逐字相同；要 3 个以上的请求。翻页、换条件、换个接口都会再发' });
    if (v.unsure.some((u) => B64_STYLE.test(u))) session.btoaWanted = f.field;
    attachRuleMenu(head, rl.menu);
  }
  if (!v.unknown && v.exact === v.n) explained.set(head, new Set(samples.map((s) => s.value)));
  const lines: HTMLElement[] = [head, algorithmCard('计算步骤', stepsBox(st))];
  const pl = primLine(r);
  if (pl) lines.push(pl);
  lines.push(...rl.lines);
  return { lines, settled };
}
/** 脚本里用同一个密钥藏起来的串：字段名、分隔符排在前面，最多列 6 个 */
function hiddenList(found: HiddenString[], field: string, sep: string | null): string {
  const rank = (t: string): number => (t === field ? 0 : t === sep ? 1 : 2);
  const texts = [...new Set(found.map((h) => h.text))].sort((a, b) => rank(a) - rank(b));
  return texts.slice(0, 6).map((t) => JSON.stringify(t) + (t === field ? '（就是这个字段名）' : t === sep ? '（分隔符）' : '')).join('、') + (texts.length > 6 ? ' 等 ' + texts.length + ' 个串' : '');
}
/** 明文的一段是什么（参数框里那一行的说明） */
function envelopeSegText(role: EnvelopeRole, lead: XorLeadView): string {
  switch (role.kind) {
    case 'path': return '接口路径';
    case 'fields-b64': {
      const where = role.withBody ? '地址参数和正文字段' : '地址里别的参数';
      // 这一页的值按字典序和照原来的先后拼出来一样（分不出）时，拼它的代码里有 .sort() 的照代码写
      const sorted = role.order === 'sorted' || (role.order === 'either' && !!lead.w && /\.sort\(\)/.test(lead.w.code));
      const order = sorted ? '按字典序排好' : role.order === 'given' ? '照原来的先后' : '';
      return role.names.length
        ? where + '（' + role.names.slice(0, 8).join('、') + (role.names.length > 8 ? ' 等 ' + role.names.length + ' 个' : '') + '）的值' + order + '拼起来（' + JSON.stringify(role.text.length > 60 ? role.text.slice(0, 60) + '…' : role.text) + '），再 Base64（UTF-8）'
        : '空：这个请求' + (role.withBody ? '' : '地址里') + '没有别的参数（有参数时是它们的值' + order + '拼起来再 Base64）';
    }
    case 'b64': return 'Base64，解开是 ' + JSON.stringify(role.text.length > 60 ? role.text.slice(0, 60) + '…' : role.text);
    case 'time-offset': return role.literal !== null
      ? '发请求的时间（毫秒）减去 ' + role.literal + '（脚本里写死的）' + (role.rest !== null && role.rest !== 0 ? '，再减去约 ' + role.rest + '（不是写死的数，各次请求都一样）' : '')
      : '发请求的时间（毫秒）减去约 ' + role.delta + '（各次请求都一样）';
    case 'stamp': return (role.lag > 3000 ? '时间戳，比发请求早约 ' + Math.round(role.lag / 1000) + ' 秒' : '发请求的时间') + '（' + role.unit + '时间戳）';
    case 'field': return '字段 ' + role.name + ' 的值';
    case 'const': return lead.samples.length > 1 ? '各次请求都一样的常量' : '常量';
    default: return '这一段认不出是什么';
  }
}
/** writeAt：「写入位置」那一行在 lines 里的位置（记录到的加密位置插在它前面） */
export function xorLeadLines(r: NetworkRequestInfo, f: WireField, lead: XorLeadView): { lines: HTMLElement[]; writeAt: number } {
  const { env, w, sc, seen } = lead;
  const out: HTMLElement[] = [];
  const L = env.key.length;
  const segN = env.segs.length;
  // 2026-12-09 用户：「（不是 AES、MD5、HMAC 这类标准算法）」如果不是的话这句话就不用说——只写它是什么
  out.push(provHead('ok', '加密方式', '自定义编码：' + (env.sep ? '明文分 ' + segN + ' 段用 ' + JSON.stringify(env.sep) + ' 连起来，' : '') + '逐字符和 ' + L + ' 个字符的密钥循环异或，再 Base64'));
  // 密钥：脚本里有这个字面量的照它写；记录到它是哪个参数的照那个参数写；脚本自己用这个密钥藏了别的串的，按脚本的起点写；都没有就从明文第 1 个字符起写
  const canon = env.literal ? { text: env.literal.text, shift: env.literal.shift } : seen?.key ? { text: seen.key.text, shift: seen.key.shift } : w?.hidden ? { text: w.hidden.canon, shift: w.hidden.shift } : { text: env.key, shift: 0 };
  const idx = canon.shift ? '(i + ' + canon.shift + ') % ' + L : 'i % ' + L;
  const detail = '明文第 i 个字符和密钥第 ' + idx + ' 个字符异或（i 从 0 数）。' + (env.utf8 ? '外层 Base64 是先 encodeURIComponent、再把 %XX 还原成字节的写法（等于 UTF-8 的 Base64）' : '');
  // 2026-12-16：记录到的调用里有这个密钥的，来源写是哪个函数的哪个参数；只有一个接口的页面不写「不同接口」
  const from = lead.known ? '记录到的明文和值逐个字符异或得到'
    : '用这一页带它的各个请求' + (new Set(lead.samples.map((s) => s.path)).size > 1 ? '（不同接口）' : '') + '的值和接口路径反推出来';
  const hides = w?.hidden ? '。脚本里还用它异或藏了 ' + hiddenList(w.hidden.found, f.field, env.sep) : '';
  const keyFrom = env.literal ? '脚本里写着这个字面量'
    : seen?.key ? '脚本里没有直接写，是运行时算出来的；记录到的调用里，' + labelInText(seen.fn).trimStart() + '的参数 ' + seen.key.name + ' 就是它' + hides
    : w?.hidden ? '脚本里没有直接写，是运行时算出来的；' + from + hides
    : from + '；脚本里没有这个字面量';
  const { facts, row } = cardFields();
  // 第一个请求解不开时这里是 null（不是 undefined）：不列明文，照样写密钥和公式
  const plain = env.plains[0] ?? undefined;
  row('密钥', cardNode('code', 'arith-key', JSON.stringify(canon.text)), cardNode('span', 'arith-note', L + ' 个字符 · ' + keyFrom));
  if (plain !== undefined && plain.length > 160) row('完整明文', cardNode('code', 'arith-formula', JSON.stringify(plain)));
  if (seen?.sample === 0) row('明文来源', cardNode('span', 'arith-note', labelInText(seen.fn) + '的参数 ' + seen.plain));
  env.segs.forEach((s, i) => row('第 ' + (i + 1) + ' 段', cardNode('code', 'arith-part', JSON.stringify(s.text)), cardNode('span', 'arith-note', envelopeSegText(s.role, lead))));
  row('变换公式', cardNode('code', 'arith-formula', '这个值 = Base64(明文 ⊕ 密钥)'), cardNode('span', 'arith-note', detail));
  const card = algorithmCard('循环异或编码', facts);
  if (plain !== undefined) card.prepend(samplePair(plain, f.value, '本次输入（明文）'));
  out.push(card);
  // 2026-12-09 用户（未知自定义算法，第 1 步）：写成能执行的管线，用这一页的各个请求逐字验证（接在加密方式后面、写入位置前面）
  out.push(...pipelineLines(lead, f, r));
  const writeAt = out.length;
  // 写入位置
  if (w && sc) {
    const spot = codeSpot(sc, sc.source, w.fnAt, false);
    const what = w.interceptor ? 'axios 请求拦截器（interceptors.request.use 注册的函数）' : w.callee ? '传给 ' + w.callee + ' 的函数' : '函数';
    out.push(provClick(provHead('ok', '写入位置', what + '——' + spot.text + (w.module ? '，webpack 模块 ' + w.module : '') + '（点这里定位）'), '在代码里定位这个函数', spot.jump));
    const by = [...new Set(w.anchors.map((a) => (a.kind === 'number' ? '写死的数 ' + a.text : a.kind === 'name' ? '字段名 ' + JSON.stringify(a.text) : '用同一个密钥藏起来的字段名 ' + JSON.stringify(a.text) + '（解出来是 ' + f.field + '）')))];
    out.push(provEvidence('依据：' + by.join('、') + ' 都在这个函数里', { hide: true }));
    // 2026-12-09 用户（七麦登录请求的截图）圈出「拼这个值的代码（字符表拼出来的名字已换回字面量）」和下面的代码：「这个也不要」。
    // 只留上面写入位置这一行，点它在代码里定位
  } else {
    out.push(provHead('warn', '写入位置', '不确定', { hint: '算法和明文是从这一页的值反推出来的；已加载的脚本里没找到拼它的代码（时间那段减去的数、字段名），或者找到的不止一处、分不出是哪一处' }));
  }
  // 输入
  const ins: string[] = [];
  const consts: string[] = [];
  for (const s of env.segs) {
    const k = s.role.kind;
    if (k === 'fields-b64' && s.role.kind === 'fields-b64') {
      const sorted = s.role.order === 'sorted' || (s.role.order === 'either' && !!w && /\.sort\(\)/.test(w.code));
      ins.push((s.role.withBody ? '别的地址参数和正文字段的值' : '别的地址参数的值') + (sorted ? '（按字典序拼接）' : ''));
    }
    else if (k === 'path') ins.push('接口路径');
    else if (k === 'time-offset' || k === 'stamp') ins.push('Date.now()');
    else if (k === 'field' && s.role.kind === 'field') ins.push('字段 ' + s.role.name);
    if (s.role.kind === 'time-offset' && s.role.literal !== null) consts.push(String(s.role.literal));
    if (k === 'const') consts.push(JSON.stringify(s.text));
  }
  if (env.sep) consts.push('分隔符 ' + JSON.stringify(env.sep));
  consts.push('密钥 ' + JSON.stringify(canon.text));
  out.push(provHead('info', '输入', [...new Set(ins)].join('、') + '；常量：' + consts.join('、')));
  return { lines: out, writeAt };
}
