/**
 * 2026-12-26 用户（mashangpa 第 10 题，选中 hoo）：「明明是标准的SHA256」，复现代码却缺 sha256、读不到输入。
 * 从停着的那个函数对象出发取代码（core/live-code.ts 决定要什么，debugger/live-read.ts 只读地取）：这里接上面板的脚本、还原视图和沙箱。
 */
import { functionInView, isFunctionInView, mapRange } from '../../../core/pos-map.js';
import { buildExportCheck, pageJsonExpression, valueCode, type ExportValues } from '../../../core/function-export.js';
import { shaped, type LibShape } from '../../../core/bundled-libs.js';
import { rsaClassCheck, rsaPair, sm2Check, umdValue, type LibVerdict } from '../../../core/library-check.js';
import { classifyMissing, standardReproCode, type LibName } from '../../../core/repro-code.js';
import { LOAD } from '../../../core/cryptojs-call.js';
import { DATA_FN, EXPR_REF, planLiveExport, type LiveOptions, type LivePage, type LivePlan, type LiveText } from '../../../core/live-code.js';
import { exprText, fnTextOf, type FnText } from '../../../core/live-text.js';
import type { LiveCall, LiveNode, LiveValue } from '../../../core/live-types.js';
import type { CallMatch, RecordedCall } from '../../../core/crypto-calls.js';
import type { ExportReject } from '../../../core/function-export.js';
import type { Script } from './types.js';
import { rtLog } from './log.js';
import { session } from './session.js';
import { callSandbox } from './format-worker.js';
import { localTry } from './local-worker.js';
import { restoredPosOf } from './selection.js';
import { ensureRestoredView } from './restored-view.js';
import { frameScriptOffset } from './field-origin.js';

type FnNode = Extract<LiveNode, { kind: 'fn' }>;
/** 还没有还原视图的混淆脚本，不太大的先还原再取它的函数（写出来的代码看得懂）；等太久的用原文 */
const RESTORE_CHARS = 1_500_000, RESTORE_MS = 12_000;

/** 这几个函数的代码：有还原视图的用还原后的（名字对回页面里的原名），没有的、plain 的用原文；不在脚本列表里的用 V8 给的源码 */
async function textsOf(fns: FnNode[], plain: boolean): Promise<(LiveText | null)[]> {
  const got = await viewTexts(fns, plain), left = plain ? [] : got.flatMap((x, i) => (x ? [] : [i]));
  if (left.length) (await viewTexts(left.map((i) => fns[i]), true)).forEach((x, j) => { got[left[j]] = x; });
  return got.map((x, i) => {
    const own = x ? null : fnTextOf(fns[i].source);
    return own ? { ...own, names: own.free.map((y) => y.name), unit: 'v8:' + (fns[i].at?.scriptId ?? i), page: true } : x;
  });
}
async function viewTexts(fns: FnNode[], plain: boolean): Promise<(LiveText | null)[]> {
  const out: (LiveText | null)[] = fns.map(() => null), jobs = new Map<string, { sc: Script; restored: boolean; items: { i: number; at: number; cls: boolean }[] }>();
  const ats = fns.map((f) => (f.at ? frameScriptOffset(f.at) : null));
  if (!plain) for (const sc of new Set(ats.flatMap((a) => (a ? [a.sc] : [])))) {
    if (typeof sc.recovered === 'string' || sc.source.length > RESTORE_CHARS || !/_0x[0-9a-f]{4,}/.test(sc.source)) continue;
    try { await Promise.race([ensureRestoredView(sc), new Promise((r) => setTimeout(r, RESTORE_MS))]); } catch (e: any) { rtLog('warn', '复现代码：生成还原视图失败：' + String(e?.message ?? e)); }
  }
  fns.forEach((f, i) => {
    const a = ats[i], cls = /^class\b/.test(f.source);
    if (!a) return;
    const pm = restoredPosOf.get(a.sc), rs = !plain && pm && typeof a.sc.recovered === 'string' ? functionInView(pm, a.offset, a.sc.source, a.sc.recovered) : undefined, restored = rs !== undefined;
    const key = a.sc.url + '|' + a.sc.source.length + '|' + restored, job = jobs.get(key) ?? { sc: a.sc, restored, items: [] };
    job.items.push({ i, at: restored ? rs + 1 : a.offset, cls });
    jobs.set(key, job);
  });
  for (const { sc, restored, items } of jobs.values()) {
    const got = await localTry<(FnText | null)[]>({ job: 'live-fns', code: restored ? sc.recovered! : sc.source, items: items.map(({ at, cls }) => ({ at, cls })) }, 'field', '复现代码：看函数的代码出错'), pm = restoredPosOf.get(sc);
    items.forEach(({ i }, j) => {
      const x = got?.[j], offset = ats[i]!.offset, from = sc.source.lastIndexOf(fns[i].source, offset);
      // 还原时去掉了的函数，对到的是外面包着它的那一个：拿到的不是它，照原文写
      if (!x || (restored ? !(x.kind === 'class' ? (mapRange(pm!, 'gen-to-input', x.start, x.start + 1, sc.source)?.start ?? -1) >= from : isFunctionInView(pm!, x.start, x.end, offset, sc.source)) : from >= 0 && (x.start < from || x.end !== from + fns[i].source.length))) return;
      // 同一处声明的变量是同一个：都按原文里的位置算
      const free = x.free.map((f) => {
        const r = restored && pm && f.decl >= 0 ? mapRange(pm, 'gen-to-input', f.decl, f.decl + 1, sc.source) : null, m = r && /^[\p{L}_$][\p{L}\p{N}_$]*/u.exec(sc.source.slice(r.start, r.start + 200));
        return m ? { f: { ...f, decl: r!.start }, name: m[0] } : { f, name: f.name };
      });
      out[i] = { ...x, free: free.map((y) => y.f), names: free.map((y) => y.name), unit: sc.url + '|' + sc.source.length, page: !restored };
    });
  }
  return out;
}

export interface Ran { ok: boolean; value?: string | null; error?: string }
export class LiveExport {
  private constructor(private readonly id: number, private readonly call: LiveCall, private readonly values: LiveValue[], private readonly names: { name: string; owner: string }, private readonly alive: () => boolean) {}
  /** 打开这次读取；读不了的给出原因 */
  static async open(call: LiveCall, names: { name: string; owner: string }, alive: () => boolean): Promise<LiveExport | string> {
    const mp = session.manualPanel;
    if (!mp) return '没有连接调试器';
    const r = await mp.live({ op: 'open', frameIndex: call.frameIndex, pauseId: call.pauseId, exprs: [call.callee, call.self ?? 'undefined', ...(call.args ?? [])], dataFn: DATA_FN });
    return r.ok ? new LiveExport(r.id, call, r.values ?? [], names, alive) : r.error;
  }
  async close(): Promise<void> { try { await session.manualPanel?.live({ op: 'close', id: this.id }); } catch { /* 已经继续运行 */ } }
  private readonly page: LivePage = {
    read: async (ask) => {
      const r = await session.manualPanel!.live({ op: 'read', id: this.id, ask });
      if (!r.ok) throw new Error(r.error);
      return r.reply!;
    },
    texts: textsOf,
  };
  /** 每个参数都直接读得到（函数、undefined 也算） */
  get argsRead(): boolean { return this.call.args !== null && this.values.slice(2).every((v) => v.no === undefined); }
  private own: Promise<LivePlan | ExportReject> | null = null;
  /** 页面自己打包的库和 npm 的对一对。make：拿到页面自己的代码（库也照页面的写）以后，核对的程序怎么写；null：代码里找不到那个库 */
  async againstNpm(make: (p: LivePlan) => string | null): Promise<LibVerdict> {
    const p = await (this.own ??= this.plan(false, { ownLibs: true }));
    if ('ok' in p) return { same: null, why: p.message };
    const program = make(p);
    return program === null ? { same: null, why: '没有找到页面自己的那一份' } : runCheck(program, p);
  }
  /** 切出的函数里面用到的 jsencrypt、sm2，页面自己的和 npm 的是不是一回事。没有要核对的 null */
  async libraries(libs: LibUse[], code: string): Promise<LibVerdict | null> {
    const all: LibVerdict[] = [];
    for (const l of libs) {
      const member = l.member ?? l.name;
      if (l.lib !== 'jsencrypt' && !(l.lib === 'sm-crypto' && member === 'sm2')) continue;
      const npm = await npmValue(l.lib, member), pair = l.lib === 'jsencrypt' ? await rsaPair(1024) : null;
      if (l.lib === 'jsencrypt' && !pair) return { same: null, why: '没能生成临时密钥' };
      const used = [...code.matchAll(/\.(do[A-Z]\w+)\(/g)].map((m) => m[1]);
      all.push(await this.againstNpm((p) => { const name = p.named.find((v) => v.base === l.name)?.name, at = name === undefined ? undefined : name + { none: '', default: '.default', a: '.a', call: '()', 'a+call': '.a' }[l.shape ?? 'none']; return at === undefined ? null : pair ? rsaClassCheck(at, npm, pair) : sm2Check(at, npm, used); }));
    }
    return all.find((v) => v.same === false) ?? all.find((v) => v.same === null) ?? all[0] ?? null;
  }
  /** 切出这个函数。withArgs：这次调用的参数也写成代码 */
  async plan(withArgs: boolean, o: LiveOptions = {}): Promise<LivePlan | ExportReject> {
    const { call } = this;
    return this.guard(() => planLiveExport(this.page, { ...this.names, fn: this.values[0], self: call.self !== null ? this.values[1] : null, key: call.key, args: withArgs ? this.values.slice(2) : [] }, { alive: this.alive, ...o }));
  }
  private async guard(f: () => Promise<LivePlan | ExportReject>): Promise<LivePlan | ExportReject> {
    try { return await f(); } catch (e: any) { return { ok: false, message: String(e?.message ?? e) }; }
  }
  /**
   * 参数里 V8 不让读的调用（hoo(callback(arg2)) 里的 callback(arg2)）：切出这几个用到的页面代码，在沙箱里算，别的参数照样从页面里读。
   * 页面里什么都没有执行。算两次不一样的（随机数）不用；clock：用到了时间，和页面这次传的可能不同。
   * json：全部参数写成 JSON；有的参数是函数这样写不成的 null（plan(true) 写成代码）
   */
  async argsInSandbox(): Promise<{ json: string | null; clock: boolean } | { reason: string }> {
    const texts = this.call.args ?? [], left = texts.flatMap((_, i) => (this.values[i + 2]?.no !== undefined ? [i] : [])), expr = exprText('[' + left.map((i) => texts[i]).join(', ') + ']');
    if (!left.length || !expr) return { reason: '参数的写法拆不开' };
    const p = await this.guard(() => planLiveExport(this.page, { name: 'inputs', owner: 'inputs', fn: { ref: EXPR_REF }, self: null, key: null, args: [], expr }, { alive: this.alive, ownLibs: true }));
    if ('ok' in p) return { reason: p.message };
    const k = classifyMissing(p.plan, p.values), lack = [...k.browser, ...k.other];
    if (lack.length || k.libs.length) return { reason: '算参数的代码还缺页面里的 ' + [...lack, ...k.libs].map((x) => x.name).join('、') };
    // 函数、类实例写成 JSON 会悄悄丢掉：和在页面里读一样，遇到就报错
    const name = p.plan.target.callee, pure = { name: '__ob_inputs', code: 'function __ob_inputs() { return ' + name + '().map(function (x) { return x === undefined ? null : ' + pageJsonExpression('x') + '; }); }', start: 1e9 };
    const code = buildExportCheck({ ...p.plan, target: { ...p.plan.target, callee: pure.name }, pieces: [...p.plan.pieces, pure] }, p.values, ['[]'], { node: k.node });
    const run = async (): Promise<Ran | null> => { const r: any = await callSandbox('export-run', { code }); return Array.isArray(r) ? r[0] : null; };
    let got: (string | null)[];
    try {
      const a = await run(), b = await run();
      if (!a?.ok || typeof a.value !== 'string') return { reason: '算参数的代码在沙箱里报错：' + String(a?.error ?? '没有返回结果').slice(0, 160).replace('ob-not-data', '参数不是纯数据') };
      if (b?.value !== a.value) return { reason: '参数里有随机数，每次算出来都不一样' };
      got = JSON.parse(a.value) as (string | null)[];
    } catch (e: any) { return { reason: '沙箱运行失败：' + String(e?.message ?? e) }; }
    left.forEach((i, j) => { this.values[i + 2] = { code: got[j] === null ? 'undefined' : valueCode(got[j]!) }; });
    const all: (string | null)[] = [];
    for (const [i, x] of texts.entries()) {
      const j = left.indexOf(i), r = j >= 0 ? got[j] : await session.manualPanel!.readIn(this.call, x);
      all.push(r === null || typeof r === 'string' ? r : 'json' in r && r.json !== 'undefined' ? r.json : null);
    }
    return { json: all.includes(null) ? null : '[' + all.join(',') + ']', clock: p.plan.pieces.some((x) => /\bnew Date\b|\bDate\.now\b|\bDate\(\)|performance\.now/.test(x.code)) };
  }
  /**
   * 切出的代码里，哪几个函数本身就是标准的摘要算法：让它们在沙箱里跑断点时这次的输入，每次调用的参数都按标准算法重算，全对得上的换成 crypto-js 的写法。
   * run：在沙箱里跑一段程序。没有的 null
   */
  async standardInside(p: LivePlan, args: string, node: { name: string; heads: string[] | null }[]): Promise<{ instead: NonNullable<LiveOptions['instead']>; found: { name: string; algo: string; calls: number }[] } | null> {
    const root = p.plan.target.callee, fns = p.fns.filter((f) => f.name !== root && f.params > 0);
    if (!fns.length) return null;
    const trace = '{ var __ob_calls = [];\n' + fns.map((f, i) => f.name + ' = new Proxy(' + f.name + ', { apply: function (t, s, a) { var r = Reflect.apply(t, s, a), x; if (typeof r === "string" && r.length >= 16 && r.length <= 256 && __ob_calls.length < 300) { x = [].slice.call(a); if (x.some(function (v) { return typeof v === "string"; }) && x.every(function (v) { return typeof v !== "string" || v.length < 20000; })) __ob_calls.push({ f: ' + i + ', a: x.map(function (v) { return typeof v === "string" ? v : null; }), r: r }); } return r; } });').join('\n') + ' }\nfunction __ob_traced() { ' + root + '.apply(' + (root.includes('.') ? root.slice(0, root.lastIndexOf('.')) : 'undefined') + ', arguments); return __ob_calls; }';
    let calls: { f: number; a: (string | null)[]; r: string }[];
    try {
      const res: any = await callSandbox('export-run', { code: buildExportCheck({ ...p.plan, target: { ...p.plan.target, callee: '__ob_traced' }, pieces: [...p.plan.pieces, { name: '__ob_traced', code: trace, start: 1e9 }] }, p.values, [args], { node }) });
      if (!Array.isArray(res) || !res[0]?.ok) return null;
      calls = JSON.parse(res[0].value);
    } catch { return null; }
    const instead: NonNullable<LiveOptions['instead']> = new Map(), found: { name: string; algo: string; calls: number }[] = [];
    for (const [i, f] of fns.entries()) {
      const own = calls.filter((c) => c.f === i).slice(0, 12), codes = new Set<string>();
      let algo = '';
      for (const c of own) {
        const rc: RecordedCall = { id: 0, args: c.a.map((s, k) => ({ name: 'arg' + (k + 1), frame: 0, ...(s !== null ? { s } : {}) })), ret: { s: c.r } };
        const got = await localTry<{ matches: CallMatch[] }>({ job: 'match-calls', value: c.r, calls: [rc], findings: [], maxMs: 1500, slice: false }, 'field', '复现代码：按标准算法核对出错');
        if (!this.alive()) return null;
        const m = got?.matches.find((x) => x.how === 'recomputed'), std = m ? standardReproCode(m, { callee: f.name, args: c.a.map((s, k) => ({ text: 'arg' + (k + 1), value: s })), expected: c.r, awaited: false, fnAt: '', callAt: '' }) : null;
        const body = std && /^function [^(]*(\([^)]*\) \{\n[\s\S]*?\n\})/m.exec(std.code);
        if (!std || !body || !/CryptoJS/.test(body[1])) { codes.clear(); break; }
        codes.add('function ' + body[1]);
        algo = std.algo;
      }
      if (codes.size !== 1) continue;
      instead.set(f.ref, { code: [...codes][0], libs: [{ name: 'CryptoJS', lib: 'crypto-js' as LibName }] });
      found.push({ name: f.name, algo, calls: own.length });
    }
    return instead.size ? { instead, found } : null;
  }
}
type LibUse = { name: string; lib: LibName; shape?: LibShape; member?: string };
/** npm 的这个库在沙箱里怎么写（用到才读它的文件） */
export async function npmValue(lib: LibName, member = ''): Promise<string> {
  if (lib === 'crypto-js') return '(' + LOAD + ')([' + JSON.stringify((await import('crypto-js/crypto-js.js?raw')).default) + '])';
  // jsencrypt 的 package.json 用 exports 挡住了 bin 下面的文件，按路径拿
  const file = lib === 'jsencrypt' ? import('../../../../node_modules/jsencrypt/bin/jsencrypt.min.js?raw') : member === 'sm2' ? import('sm-crypto/dist/sm2.js?raw') : member === 'sm3' ? import('sm-crypto/dist/sm3.js?raw') : import('sm-crypto/dist/sm4.js?raw');
  return umdValue((await file).default);
}
/** 代码里用到的库 → 沙箱里的值（buildExportCheck 的 values） */
export async function npmValues(libs: LibUse[]): Promise<ExportValues> {
  const out: ExportValues = {};
  for (const l of libs) out[l.name] = '(' + shaped(await npmValue(l.lib, l.member ?? l.name), l.shape) + ')';
  return out;
}
/** 在沙箱里跑核对的程序（library-check.ts 写的 __ob_lib）；p：页面自己的代码，null 只用 npm 的 */
async function runCheck(program: string, p: LivePlan | null): Promise<LibVerdict> {
  const target = { label: '__ob_lib', callee: '__ob_lib', thisArg: null, form: 'variable' as const, start: 0, end: 0 }, piece = { name: '__ob_lib', code: program, start: 1e9 };
  const plan = p ? { ...p.plan, target, pieces: [...p.plan.pieces, piece] } : { ok: true as const, target, pieces: [piece], externals: [], strict: false, renamed: [] };
  const k = p ? classifyMissing(p.plan, p.values) : null, lack = k ? [...k.browser, ...k.other] : [];
  if (lack.length) return { same: null, why: '页面自己的那一份还缺 ' + lack.slice(0, 5).map((x) => x.name).join('、') };
  try {
    const r: any = await callSandbox('export-run', { code: buildExportCheck(plan, p?.values ?? {}, ['[]'], { node: k?.node ?? [] }) }), one = Array.isArray(r) ? r[0] : null;
    return one?.ok && typeof one.value === 'string' ? JSON.parse(one.value) as LibVerdict : { same: null, why: '沙箱里报错：' + String(one?.error ?? '没有返回结果').slice(0, 160) };
  } catch (e: any) { return { same: null, why: '沙箱运行失败：' + String(e?.message ?? e) }; }
}
/** 只用 npm 的算一次 */
export const runNpm = (program: string): Promise<LibVerdict> => runCheck(program, null);
