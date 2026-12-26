/**
 * 2026-12-24 用户（「导出这一轮」和「生成采集器」对接）：导出时把面板核对过的签名、响应解密写成 JS 函数（core/sign-export.ts），
 * 先在沙箱页里用抓到的请求重算一遍，全部逐字相同的才带。只用已经抓到的，不发请求
 */
import { stepsOf, unsureOf, type IrNode } from '../../../core/algorithm-ir.js';
import { isBinaryString } from '../../../core/binary-payload.js';
import type { CipherHit, SecretSource } from '../../../core/cipher-search.js';
import { valueShape } from '../../../core/field-verdict.js';
import { observedRequest } from '../../../core/observed-request.js';
import { cipherOpens, ruleRun } from '../../../core/site-rules.js';
import { chainDrafts, checkCode, decrypterOf, decryptPassed, inputPath, settleSigner, signCalls, signerDrafts, type CheckRow, type Decrypter, type RoundAnalysis, type OtherField, type Signer, type SignerDraft, type SignRequest, type SignSource } from '../../../core/sign-export.js';
import type { NetworkRequestInfo } from '../../debugger/types.js';
import { hostOf } from './text.js';
import { scripts } from './script-store.js';
import { callSandbox } from './format-worker.js';
import { pastLoads, riverOwn, roundStage2 } from './rounds.js';
import { requests, sameFieldIn } from './requests.js';
import { wireFieldsOf } from './field-origin.js';
import { irSampleOf } from './field-custom.js';
import { decryptNotes, signKey, signLater, signNotes, type DecryptNote, type SignNote } from './analysis-store.js';

const SAMPLES_MAX = 12;
const TARGETS_MAX = 12;
/** 核对一共最多用这么久，到了就不再核对下一个（正在核对的那个由沙箱页自己限时） */
const CHECK_MS = 15_000;
/** 按记录定下加密方式的字段，导出时再重算拼法，一共最多等这么久 */
const LATER_MS = 20_000;

const siteOf = (r: NetworkRequestInfo): string => hostOf(r.documentURL || r.url);
const endpointOf = (r: NetworkRequestInfo): { method: string; path: string } | null => { const o = observedRequest({ method: r.method, type: r.type, url: r.url, headers: [], body: null }); return o && { method: o.method, path: o.path }; };
const sameEndpoint = (a: NetworkRequestInfo, b: NetworkRequestInfo): boolean => { const x = endpointOf(a), y = endpointOf(b); return !!x && !!y && hostOf(a.url) === hostOf(b.url) && x.method === y.method && x.path === y.path; };
const run = async (list: { js: string; calls: unknown[][] }[]): Promise<CheckRow[]> => { const got: unknown = await callSandbox('export-run', { code: checkCode(list) }); return Array.isArray(got) ? got as CheckRow[] : []; };

function signRequest(r: NetworkRequestInfo, clock?: number): SignRequest {
  const headers = r.headers?.length ? r.headers : r.sentHeaders ?? [];
  return {
    method: r.method.toUpperCase(), url: r.url, headers, body: r.postData ?? null, ...(r.postDataTruncated || (r.postData !== undefined && isBinaryString(r.postData)) ? { bodyCut: true } : {}),
    contentType: headers.find((h) => h.name.toLowerCase() === 'content-type')?.value ?? '', time: r.time, ...(clock !== undefined ? { clock } : {}),
  };
}
/** 这个接口带着这个字段的请求，anchor 在最前，别的先取最近的 */
function sameRequests(anchor: NetworkRequestInfo, n: SignNote): NetworkRequestInfo[] {
  const out = [anchor], seen = new Set([sameFieldIn(anchor, n.r, n.f)[0]]);
  for (const x of [...pastLoads.flat(), ...requests].reverse()) {
    if (out.length >= SAMPLES_MAX) break;
    const v = x === anchor || !sameEndpoint(x, anchor) ? undefined : sameFieldIn(x, n.r, n.f)[0];
    if (v !== undefined && !seen.has(v)) { seen.add(v); out.push(x); }
  }
  return out;
}
/**
 * 管线用到时间的，每个请求要有核对用的时钟：能从值里解出来的解，解不出来的用当时搜到的，都没有的请求不拿来核对。
 * 2026-12-26：是加密的、用这把密钥根本解不开的不算「时间看不出来」：密钥换过（多半是上一次打开页面时的请求），写成函数下次就不能用了
 */
function pipeSource(n: SignNote, list: NetworkRequestInfo[]): { source: SignSource; requests: SignRequest[] } | { no: string } | null {
  let root: IrNode = n.pipe!.root;
  if (!stepsOf(root).some((x) => x.op === 'time')) return { source: { root, unsure: unsureOf(root) }, requests: list.map((x) => signRequest(x)) };
  const had = list.flatMap((r) => { const s = irSampleOf(r, n.f, sameFieldIn(r, n.r, n.f)[0].trim()); return s ? [{ r, s }] : []; });
  const got = ruleRun(root, had.map((x) => x.s)), solved = got.runtime !== null && got.skew <= got.limit;
  if (solved) root = got.root;
  if (had.some((x, i) => got.clocks[i] === undefined && !n.pipe!.clocks.has(x.s.value) && cipherOpens(root, x.s.value) === false)) return { no: '同一个接口别的请求里的值用这把密钥解不开：密钥不是固定的' };
  const out = had.flatMap((x, i) => { const clock = solved ? got.clocks[i] : n.pipe!.clocks.get(x.s.value); return clock === undefined ? [] : [signRequest(x.r, clock)]; });
  return out.length ? { source: { root, unsure: unsureOf(root) }, requests: out } : null;
}
type Made = { signer: Signer; draft: SignerDraft };
async function signerFor(n: SignNote, anchor: NetworkRequestInfo, added: readonly string[], others: readonly OtherField[] = [], list = sameRequests(anchor, n)): Promise<Made | { no: string }> {
  const endpoint = endpointOf(anchor)!;
  let no = '没有可以拿来核对的请求';
  // 有管线的先用管线：重算找到的拼法只在一个请求上对上过，可能是碰巧
  const heard = n.rsa ? list.filter((r) => n.rsa!.plain.has(r.requestId)) : [];
  if (n.rsa && !heard.includes(anchor)) return { no: '发这次请求时没有记录到它的 RSA 加密：点「记录加密调用」以后让页面再发一次，点新的那一次' };
  for (const x of [n.rsa ? { source: { rsa: n.rsa }, requests: heard.map((r) => ({ ...signRequest(r), plain: n.rsa!.plain.get(r.requestId)! })) } : null, n.pipe ? pipeSource(n, list) : null, n.recipe ? { source: { recipe: n.recipe }, requests: list.map((r) => signRequest(r)) } : null]) {
    if (!x) continue;
    if ('no' in x) { no = x.no; continue; }
    const d = signerDrafts({ where: n.f.where, path: n.f.path, field: n.f.field }, x.source, x.requests, endpoint, added, others);
    const got = 'no' in d ? d : await settle(d.drafts, d.why);
    if ('signer' in got) return got;
    no = got.no;
  }
  return { no };
}
const settle = async (drafts: SignerDraft[], why?: string): Promise<Made | { no: string }> => settleSigner(drafts, await run(drafts.map((y) => ({ js: y.signer.js, calls: signCalls(y.tests) }))), why);
/**
 * 同一个接口上的几个签名：那边调用每一个时，参数里都去掉所有签名字段。各自去掉别人的字段再核对一遍；
 * 去掉就算不对的，是用到了别的签名的值，和它们合成一个；共用一个随机数的也合成一个
 */
async function together(all: { n: SignNote; got: Made }[], anchor: NetworkRequestInfo, added: readonly string[]): Promise<{ signers: Signer[]; no?: string }> {
  if (all.length < 2) return { signers: all.map((x) => x.got.signer) };
  const has = (r: NetworkRequestInfo): boolean => all.every(({ n }) => sameFieldIn(r, n.r, n.f).length > 0);
  const without = (x: (typeof all)[number], from: typeof all): OtherField[] => from.filter((y) => y !== x).flatMap((y) => y.got.signer.fields).filter((f) => !x.got.signer.fields.some((g) => g.name === f.name && g.at === f.at));
  const free: typeof all = [], bound: typeof all = [];
  for (const x of all) {
    const got = await signerFor(x.n, anchor, added, without(x, all));
    if ('signer' in got) free.push({ n: x.n, got });
    else bound.push(x);
  }
  const random = free.flatMap((x) => x.got.signer.fields.filter((f) => f.random).map((f) => f.at + ' ' + f.name));
  if (!bound.length && new Set(random).size === random.length) return { signers: free.map((x) => x.got.signer) };
  const list = has(anchor) ? sameRequests(anchor, all[0].n).filter(has) : [], parts: SignerDraft[] = [];
  for (const x of list.length ? [...free, ...bound] : []) {
    // 自己不靠别人的：去掉所有别人的；靠别人的：只去掉同样靠别人的
    const got = await signerFor(x.n, anchor, added, without(x, bound.includes(x) ? bound : all), list);
    if ('draft' in got) parts.push(got.draft);
  }
  const one = parts.length === all.length ? chainDrafts(parts) : { no: '' }, made = 'draft' in one ? await settle([one.draft]) : one;
  if ('signer' in made) return { signers: [made.signer] };
  const lone = bound.length ? free : free.slice(0, 1), left = all.filter((x) => !lone.some((y) => y.n === x.n));
  return { signers: lone.map((x) => x.got.signer), no: left.map((x) => x.n.f.field).join('、') + ' 要和 ' + (lone.map((x) => x.n.f.field).join('、') || '别的签名') + ' 一起算，没能合成一个函数' };
}

/**
 * 2026-12-25（zfcg：请求头 sign 带了、nsssjss 没带，生成器那边提出）：同一个接口上还有别的每次都变、像算出来的值没有带，
 * 发出去的就是新的签名配旧的它，网站核对两者配不配套时反而更早失败。列出这些字段
 */
function staleFields(g: { r: NetworkRequestInfo; all: { n: SignNote }[] }, given: readonly Signer[], added: readonly string[]): string[] {
  const list = sameRequests(g.r, g.all[0].n), have = new Set(given.flatMap((s) => s.fields).map((x) => x.name.toLowerCase()));
  if (list.length < 2) return [];
  return wireFieldsOf(g.r).filter((f) => {
    if (!['header', 'query', 'body', 'form'].includes(f.where) || have.has(f.field.toLowerCase()) || added.includes(f.field) || (valueShape(f.value).bytes?.length ?? 0) < 16) return false;
    const values = list.map((x) => sameFieldIn(x, g.r, f)[0]);
    return values.every((v) => v !== undefined && (valueShape(v).bytes?.length ?? 0) >= 16) && new Set(values).size === values.length;
  }).map((f) => f.field);
}

/** 返回内容里的一处 */
function valueAt(response: string, path: string): string | null {
  if (!path) return response;
  let v: unknown;
  try { v = JSON.parse(response); } catch { return null; }
  for (const k of path.split('.')) { if (!v || typeof v !== 'object') return null; v = (v as Record<string, unknown>)[k]; }
  return typeof v === 'string' && v ? v : null;
}
const isJson = (s: unknown): boolean => { if (typeof s !== 'string') return false; try { JSON.parse(s); return true; } catch { return false; } };
/** 密钥、IV 是脚本里写着的 */
function written(h: CipherHit): boolean {
  const has = (s: SecretSource): boolean => s.at !== undefined || (!!s.text && s.text.length >= 4 && scripts.some((x) => x.source.includes(s.text!)));
  return has(h.key.source) && (!h.iv || has(h.iv.source));
}
async function decrypterFor(n: DecryptNote): Promise<{ d: Decrypter } | { no: string }> {
  const made = decrypterOf(n.hit, { endpoint: endpointOf(n.r)!, path: n.path, value: n.value });
  if ('no' in made) return made;
  // 同一个接口别的几次返回也用这个函数解一遍：别的一次打开里的排前面，那里也解得开才说得上密钥是固定的
  const at = made.d.endpoint, others = [...[...riverOwn].map(([load, x]) => ({ load, samples: x.samples })), ...[...roundStage2.values()].map((x) => ({ load: x.loaderId, samples: x.samples }))]
    .flatMap(({ load, samples }) => (samples ?? []).map((s) => ({ s, far: load !== n.r.loaderId })))
    .filter(({ s }) => s.id !== n.r.requestId && s.host === hostOf(n.r.url) && s.method === at.method && s.path === at.path && !s.responseTruncated)
    .flatMap(({ s, far }) => { const v = valueAt(s.response, made.d.input); return v && v !== n.value ? [{ v, far }] : []; }).sort((a, b) => Number(b.far) - Number(a.far)).slice(0, 2);
  const [rows = []] = await run([{ js: made.d.js, calls: [n.value, ...others.map((x) => x.v)].map((v) => [v]) }]);
  if (!decryptPassed(made.d, rows)) return { no: '写成函数以后解出来的和面板上的不一样' };
  const json = isJson(made.d.tests[0].expect), good = rows.slice(1).every((x) => (json ? isJson(x.value) : typeof x.value === 'string'));
  if (others.length && !good) return { no: '同一个接口另一次返回的内容用这把密钥解不开：密钥不是固定的' };
  if (!written(n.hit) && !(json && others[0]?.far)) return { no: '密钥不是脚本里写着的，每次打开页面可能都换' };
  return made;
}

/** from：导出时点开的请求（只带同一个页面里的）；added：保护脚本加的地址参数。skipped：点过、但没带出来的和原因，只在导出窗口里显示 */
export async function collectAnalysis(from: NetworkRequestInfo, added: readonly string[]): Promise<{ analysis: RoundAnalysis | null; skipped: string[] }> {
  const signers: Signer[] = [], decrypts: Decrypter[] = [], skipped: string[] = [];
  const mine = <T extends { r: NetworkRequestInfo }>(m: Map<string, T>): T[] => [...m.values()].reverse().filter((n) => siteOf(n.r) === siteOf(from) && endpointOf(n.r));
  const enough = Date.now() + LATER_MS;
  for (const n of mine(signLater)) {
    const e = endpointOf(n.r)!;
    const why = Date.now() < enough ? await Promise.race([n.run().catch(() => undefined), new Promise<void>((res) => setTimeout(res, enough - Date.now()))]) : undefined;
    if (!signNotes.has(signKey(n.r, n.f))) skipped.push('签名 ' + n.f.field + '（' + e.method + ' ' + e.path + '）：' + (why || '加密方式是对着记录到的调用定的，没认出它的输入是怎么由这次请求的参数拼成的'));
  }
  const until = Date.now() + CHECK_MS;
  // 别的接口上点过的字段，点开的这个接口也带着的：多半是同一种签名，也核对一次
  const targets = mine(signNotes).flatMap((n) => [...(!sameEndpoint(from, n.r) && endpointOf(from) && sameFieldIn(from, n.r, n.f).length ? [{ n, r: from }] : []), { n, r: n.r }])
    .sort((a, b) => Number(sameEndpoint(b.r, from)) - Number(sameEndpoint(a.r, from)));
  // 文件里只写方法和路径，不写网站：两个网站有同一个路径的只带前面那个
  const taken = new Map<string, string>(), fits = (r: NetworkRequestInfo): boolean => { const e = endpointOf(r)!, k = e.method + ' ' + e.path, h = hostOf(r.url), had = taken.get(k); if (had === undefined) taken.set(k, h); return had === undefined || had === h; };
  const done = new Set<string>(), groups = new Map<string, { r: NetworkRequestInfo; all: { n: SignNote; got: Made }[] }>();
  for (const { n, r } of targets) {
    const e = endpointOf(r)!, k = e.method + ' ' + e.path + ' ' + n.f.where + ' ' + n.f.path, name = '签名 ' + n.f.field + '（' + e.method + ' ' + e.path + '）';
    if (done.has(k) || !fits(r)) continue;
    done.add(k);
    if (done.size > TARGETS_MAX || Date.now() > until) { skipped.push(name + '：没来得及核对'); continue; }
    try {
      const got = await signerFor(n, r, added);
      if ('signer' in got) {
        const at = e.method + ' ' + e.path, g = groups.get(at) ?? { r, all: [] };
        g.all.push({ n, got });
        groups.set(at, g);
      } else skipped.push(name + '：' + got.no);
    } catch (err) { skipped.push(name + '：核对时出错（' + (err instanceof Error ? err.message : String(err)) + '）'); }
  }
  for (const [at, g] of groups) {
    try {
      const x = await together(g.all, g.r, added);
      signers.push(...x.signers);
      const stale = x.signers.length ? staleFields(g, x.signers, added) : [];
      if (stale.length) skipped.push(stale.join('、') + '（' + at + '）：也是每次都变，没有带，采集器只能用导出时的旧值，可能和新的签名对不上。点它一下；加密方式不确定、或是 RSA 的，点「记录加密调用」，让页面再发一次，点新的那一次，再导出');
      if (x.no) skipped.push('签名（' + at + '）：' + x.no);
    } catch (err) { skipped.push('签名（' + at + '）：核对时出错（' + (err instanceof Error ? err.message : String(err)) + '）'); }
  }
  for (const n of mine(decryptNotes)) {
    const e = endpointOf(n.r)!, name = '解密 ' + (inputPath(n.path) || '返回内容') + '（' + e.method + ' ' + e.path + '）';
    if (!fits(n.r)) continue;
    if (Date.now() > until) { skipped.push(name + '：没来得及核对'); continue; }
    try {
      const got = await decrypterFor(n);
      if ('d' in got) decrypts.push(got.d);
      else skipped.push(name + '：' + got.no);
    } catch (err) { skipped.push(name + '：核对时出错（' + (err instanceof Error ? err.message : String(err)) + '）'); }
  }
  return { analysis: signers.length || decrypts.length ? { ...(signers.length ? { signers } : {}), ...(decrypts.length ? { decrypts } : {}) } : null, skipped };
}
