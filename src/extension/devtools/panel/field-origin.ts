/**
 * 请求字段：取出字段、在哪写的、是不是现成的值
 */
import { type ClosureFn } from '../manual-panel.js';
import { lineStartOffsets } from '../../../core/generator.js';
import { extractWireFields, type WireField } from '../../../core/semantic-names.js';
import { type FieldWriter, type WantedTarget } from '../../../core/field-writers.js';
import { standardVectorMatch, type CryptoFinding } from '../../../core/crypto-detect.js';
import { isChanged, type Atom } from '../../../core/field-verdict.js';
import { type CharArithMatch, type CharArithPart } from '../../../core/char-arith.js';
import { type CustomEnvelopeMatch } from '../../../core/custom-envelope.js';
import { algorithmCard, cardFields, cardNode, cardPair, samplePair } from '../algorithm-card.js';
import { type UuidGen, type UuidLayout } from '../../../core/uuid-detect.js';
import { jsonpCallback } from '../../../core/request-secrets.js';
import { bodyFacts, rsaKeyFor, sameBytesWritten, type BodyFacts, type RsaModulus } from '../../../core/body-facts.js';
import type { CryptoVectorResult } from '../../../core/restored-view.js';
import type { CallValue } from '../../../core/crypto-calls.js';
import { type CryptoResult } from '../../../core/local-analysis.js';
import { plainFieldWrite, escapedFieldWrite } from '../../../core/escaped-names.js';
import type { NetworkRequestInfo, CallRecordRow } from '../../debugger/types.js';
import type { PageDoc, Script } from './types.js';
import { inspectedWindow } from './dom.js';
import { dataText, shortUrl } from './text.js';
import { rtLog } from './log.js';
import { session } from './session.js';
import { discoveredScripts, scripts } from './script-store.js';
import { retiredScriptIds } from './decoder-list.js';
import { provEvidence, provHead, provLine } from './detail-lines.js';
import { localJob, localTry } from './local-worker.js';
import { restoredPosOf } from './selection.js';
import { codeKey, liveScriptId } from './decrypt-sites.js';
import { viewEvidenceCheck, viewPrefetchFailed } from './view-workers.js';
import { cryptoVectorsBy, cryptoVectorsFor, cvKey, ensureRestoredViews, viewInFlight } from './restored-view.js';
import { callRec, cryptoCalls, requestValuesKept } from './recording-store.js';

/**
 * 打开一个有加密字段的请求时：调用栈上已经有解码值的脚本，还原视图先在后台生成起来，点字段时就不用等或者少等（与字段溯源看的是同样几个脚本）。
 * 没有解码值的脚本不在这里生成：点字段时先在原文上看一遍（viewNeed），多数用不着还原视图。
 * 2026-12-06 chng：原来把调用栈上的脚本全生成一遍，2.4 MB 的打包文件一个就要 40 秒，里面既没有那个字段名、还原视图也变不出来
 */
export function prefetchStackViews(r: NetworkRequestInfo): void {
  const seen = new Set<Script>();
  for (const fr of r.frames) {
    const at = frameScriptOffset(fr);
    if (at) seen.add(at.sc);
    if (seen.size >= PROV_SCRIPT_MAX) break;
  }
  const evidence = viewEvidenceCheck();
  const todo = [...seen].filter((sc) => typeof sc.recovered !== 'string' && !viewPrefetchFailed.has(sc) && !viewInFlight.has(sc) && !!evidence(sc));
  if (!todo.length) return;
  rtLog('info', '这个请求有加密字段：先在后台生成调用栈上 ' + todo.length + ' 个有解码值的脚本的还原视图（点字段时不用再等）');
  ensureRestoredViews(todo);
}

// ── 2026-12-02 路线第 2 项（docs/ROADMAP.md）：字段溯源 ──
// 点请求里的一个字段：①同一接口记录到的值按形状分组（两种长度时可能有不止一条写入路径）；②断点时哪个变量的值就是它；
// ③在这次请求调用栈上的脚本（还原后代码，混淆的键已经解码）里找所有写这个字段的位置，按调用栈排出先后，标出调用栈上最后一次写入。
// Skill：references/multi-writer-field-playbook.md（每一类写入都要对到发请求时的调用栈；发出的值与调用栈比只在源码里找到的候选更可信）
/** 每个脚本里写某个字段的位置（在 Worker 里找；同一个页面上再点这个字段、点别的请求的同名字段，不重新找） */
export const writersBy = new Map<string, FieldWriter[]>();
/**
 * 2026-12-06：一个请求拆出的字段记住（比较字段怎么变时，这次和刷新前几次页面加载的请求每点一次都要拆一遍，正文要解析 JSON）。
 * Cookie、请求头、正文、地址换了（Cookie 是后到的）就重新拆。拿到的数组不要改
 */
const wireKept = new WeakMap<NetworkRequestInfo, { url: string; headers: unknown; postData: unknown; cookies: unknown; fields: WireField[] }>();
export function wireFieldsOf(r: NetworkRequestInfo): WireField[] {
  const k = wireKept.get(r);
  if (k && k.url === r.url && k.headers === r.headers && k.postData === r.postData && k.cookies === r.cookies) return k.fields;
  const fields = wireFieldsFresh(r);
  wireKept.set(r, { url: r.url, headers: r.headers, postData: r.postData, cookies: r.cookies, fields });
  return fields;
}
function wireFieldsFresh(r: NetworkRequestInfo): WireField[] {
  const ct = (r.headers ?? []).find((h) => h.name.toLowerCase() === 'content-type')?.value;
  const req = { method: r.method, url: r.url, headers: r.headers ?? [], ...(r.postData !== undefined ? { postData: { text: r.postData, ...(ct ? { mimeType: ct } : {}) } } : {}) };
  const cookies: WireField[] = (r.cookies ?? []).map((c) => ({ where: 'cookie', path: c.name, field: c.name, value: c.value }));
  const all = extractWireFields(req);
  // 2026-12-05 ccprec（honsanCloudAct）：整段请求体是密文（二进制、整段 Base64……），拆不出 JSON、表单字段。
  // 这时整段正文列成一个字段「(正文)」；拆得出字段的，整段不列（字段各自列）
  const split = all.some((f) => f.where === 'body' || f.where === 'form');
  const fields = all.flatMap((f): WireField[] => {
    if (f.where !== 'raw-body') return [f];
    if (split) return [];
    // 整段是 JSON 字符串（"…"）：看引号里面的
    let v = f.value;
    if (/^\s*"/.test(v)) { try { const s = JSON.parse(v); if (typeof s === 'string') v = s; } catch { /* 原样 */ } }
    return [{ ...f, value: v }];
  });
  return [...fields, ...cookies];
}
/** 请求头里写的 Content-Type（页面没写的是 null） */
export function contentTypeOf(r: NetworkRequestInfo): string | null {
  return (r.headers ?? []).find((h) => h.name.toLowerCase() === 'content-type')?.value ?? null;
}
/**
 * 记录到的调用里返回了这次请求的整段正文的（加密它的那次调用，离发请求最近的一次）。
 * 只是换写法的不算（hex2b64：传给它的十六进制和返回的 Base64 是同一串字节；原样传进去又原样返回的也不算）：传给它的不是明文。
 * 2026-12-16：参数没有记全的（partial），返回时的变量里有一段数据的才算：别的看不出是不是只换写法，明文是哪一个也不知道
 */
export function bodyProducer(r: NetworkRequestInfo): CallRecordRow | null {
  const body = (r.postData ?? '').trim();
  if (body.length < 16 || r.postDataTruncated) return null;
  let best: CallRecordRow | null = null;
  for (const c of cryptoCalls) {
    if (c.ret?.s !== body || c.time > r.time + 300 || (best && c.time <= best.time)) continue;
    // 它自己的变量不看：算出来的密文常常先放在变量里；参数最后放的就是返回的这段文字，也是它算出来的
    if (c.args.some((a) => a.frame === 0 && a.local !== 'own' && !(a.local && a.s === body) && ((a.s !== undefined && sameBytesWritten(a.s, body)) || (a.h !== undefined && sameBytesWritten(a.h, body))))) continue;
    if (c.partial && !c.args.some((a) => a.frame === 0 && a.s !== undefined && dataText(a.s))) continue;
    best = c;
  }
  return best;
}
/**
 * 2026-12-08 birdreport：正文是加密的，记录到了加密它的那次调用：传给它的字符串（它自己这一帧的）就是请求体加密前的明文。
 * 核对别的字段（sign = MD5(明文 + requestid + timestamp)）时当这次请求里的一个值；点的就是整段正文时不用
 */
export function bodyPlainAtoms(r: NetworkRequestInfo, f: WireField): Atom[] {
  const made = f.where === 'raw-body' ? null : bodyProducer(r);
  if (!made) return [];
  const body = (r.postData ?? '').trim();
  // 返回时才读的里面，它自己的变量、可能改过的参数，像一段数据的才算（encrypt(o) 里的 data = JSON.stringify(o)），照实写是它里面的；参数没有记全的都这样看
  const loose = (a: CallValue): boolean => !!a.local || !!made.partial;
  return made.args.filter((a) => a.frame === 0 && a.s !== undefined && a.s.length >= 2 && a.s !== body && (!loose(a) || dataText(a.s)))
    .sort((a, b) => Number(!!a.local) - Number(!!b.local)).slice(0, 3)
    .map((a) => ({ label: '请求体加密前的明文（' + (a.local === 'own' ? made.label + ' 里的变量 ' + a.name : a.local ? made.label + ' 的参数 ' + a.name + '，返回时的值' : '传给 ' + made.label + ' 的 ' + a.name) + '）', text: a.s!, kind: 'whole' as const }));
}
/** 每个脚本里写着的 RSA 密钥的模（Worker 里找；按脚本留着，同一页上的请求都用） */
const rsaModuliBy = new Map<string, RsaModulus[]>();
interface BodyRsa { sc: Script; key: RsaModulus; blocks: number }
/** 每个请求的正文像不像用页面脚本里写着的 RSA 密钥加密的（点「(正文)」和点别的字段时共用） */
const bodyRsaBy = new WeakMap<NetworkRequestInfo, Promise<BodyRsa | null>>();
/**
 * 2026-12-08 birdreport：请求体像不像 RSA 加密的密文——解码后的字节数是页面脚本里写着的某把 RSA 密钥的模长的整数倍，
 * 每一段按整数都比模小（body-facts.ts 的 rsaKeyFor）。发这次请求的调用栈上的脚本在前。
 * 在「返回内容」那一节的 Worker 里找：换了请求时和那一节剩下的活一起取消（取消了的不留，下次再看）。
 * 那一节开始时会取消上一个请求剩下的活，所以要在它开始之后再调
 */
export function bodyRsaOf(r: NetworkRequestInfo, bytes: Uint8Array): Promise<BodyRsa | null> {
  const had = bodyRsaBy.get(r);
  if (had) return had;
  const p = (async (): Promise<BodyRsa | null> => {
    const near: Script[] = [];
    for (const fr of r.frames) { const at = frameScriptOffset(fr); if (at && !near.includes(at.sc)) near.push(at.sc); }
    for (const sc of [...near, ...scripts.filter((s) => !near.includes(s))]) {
      if (sc.source.length > 3_000_000) continue;
      const k = codeKey(sc, false, sc.source);
      let keys = rsaModuliBy.get(k);
      if (!keys) {
        keys = await localJob<RsaModulus[]>({ job: 'rsa-moduli', code: sc.source }, 'resp');
        if (rsaModuliBy.size >= 256) rsaModuliBy.delete(rsaModuliBy.keys().next().value as string);
        rsaModuliBy.set(k, keys);
      }
      const hit = keys.length ? rsaKeyFor(bytes, keys) : null;
      if (hit) return { sc, ...hit };
    }
    return null;
  })();
  p.catch(() => { if (bodyRsaBy.get(r) === p) bodyRsaBy.delete(r); });
  bodyRsaBy.set(r, p);
  return p;
}
/** 正文解码后的字节数够不够像 RSA 密文的（至少 512 位的一段，整 32 字节）：才去和脚本里的密钥比 */
export const rsaSized = (facts: BodyFacts): boolean => !!facts.bytes && facts.bytes.length >= 64 && facts.bytes.length % 32 === 0;
/** 浏览器、库都会带的请求头（看脚本和请求有没有关系时不算） */
const STD_HEADER = /^(accept|accept-[\w-]+|content-type|content-length|user-agent|referer|origin|host|connection|cache-control|pragma|sec-[\w-]+|x-requested-with|if-[\w-]+|range|dnt|priority|cookie|upgrade-insecure-requests)$/i;
/**
 * 写着这把密钥的脚本和这个请求有看得出的关系：在发这次请求的调用栈上，或者代码里带引号写着这个请求的自定义请求头名、地址路径的末尾两段。
 * 只凭模长、大小对得上的字节随机的也常常满足（rsaBlocks）：页面里有一把公钥、这个请求却是别的加密（长度碰巧一样）时，不说「公钥加密，无明文」
 */
export function rsaTied(r: NetworkRequestInfo, sc: Script): boolean {
  if (r.frames.some((fr) => frameScriptOffset(fr)?.sc === sc)) return true;
  const src = sc.source;
  // 短的名字（sign、ts）在不相干的脚本里也常写着，不算
  const names = (r.headers ?? []).map((h) => h.name).filter((n) => n.length >= 6 && !STD_HEADER.test(n));
  if (names.some((n) => ['"', "'", '`'].some((q) => src.includes(q + n + q)))) return true;
  try {
    const tail = new URL(r.url).pathname.split('/').filter(Boolean).slice(-2).join('/');
    if (tail.length >= 6 && src.includes(tail)) return true;
  } catch { /* 地址解析不了 */ }
  return false;
}
/**
 * 2026-12-08 用户（birdreport 的 sign）：请求体是 RSA 公钥加密的密文、请求里没有它的明文时，sign 写「无法确认，因为请求体是 RSA 公钥密文」，
 * 不按长度说是 MD5。记录到了加密请求体的调用（明文有了）的不写
 */
export async function bodyRsaNote(r: NetworkRequestInfo, f: WireField): Promise<HTMLElement | null> {
  if (f.where === 'raw-body' || r.postData === undefined || r.postDataTruncated || bodyProducer(r)) return null;
  const facts = bodyFacts(r.postData, contentTypeOf(r));
  if ((facts.kind !== 'value' && facts.kind !== 'binary') || !rsaSized(facts)) return null;
  const hit = await bodyRsaOf(r, facts.bytes!).catch(() => null);
  if (!hit || hit.key.kind !== 'public' || !rsaTied(r, hit.sc)) return null;
  return provLine('info', '无法确认：请求体是 RSA 公钥加密的密文，请求里没有它的明文。这个值要是用请求体的明文算的，只凭这次请求核对不了' + (callRec.active ? '' : '；记录到加密请求体的那次调用就有明文了（点下面这一行开始记录）'));
}
/** 调用栈一帧所在的脚本（左侧列表里的）与它在原文里的偏移 */
export function frameScriptOffset(fr: { scriptId: string; lineNumber: number; columnNumber: number }): { sc: Script; offset: number } | null {
  const ds = discoveredScripts.get(fr.scriptId);
  const sc = ds && typeof ds.source === 'string' ? scripts.find((x) => x.url === ds.url && x.source === ds.source) : scripts.find((x) => x.scriptId === fr.scriptId);
  if (!sc) return null;
  const sl = ds?.startLine ?? sc.startLine ?? 0;
  const line = fr.lineNumber - sl;
  const col = fr.lineNumber === sl ? fr.columnNumber - (ds?.startColumn ?? sc.startColumn ?? 0) : fr.columnNumber;
  const starts = lineStartsOfScript(sc);
  if (line < 0 || line >= starts.length || col < 0) return null;
  return { sc, offset: starts[line] + col };
}
/** 脚本每一行的起始位置。调用栈的每一帧都要用（一次请求详情几十帧，实测每次重算整份源码，一次详情约 30 毫秒）：每个脚本算一次，源码换了才重算 */
const lineStartsCache = new WeakMap<Script, { source: string; starts: number[] }>();
export function lineStartsOfScript(sc: Script): number[] {
  const hit = lineStartsCache.get(sc);
  if (hit && hit.source === sc.source) return hit.starts;
  const starts = lineStartOffsets(sc.source);
  lineStartsCache.set(sc, { source: sc.source, starts });
  return starts;
}
/** 字段溯源一次最多在调用栈上的这么多个脚本里找（离发请求最近的在前；每个都要先有还原视图） */
export const PROV_SCRIPT_MAX = 6;
/**
 * 调用栈上的脚本里没有确认的写入时，最多再看这么多个不在调用栈上的脚本：写这个字段的函数发请求前就返回了，
 * 它所在的脚本可能整个都不在调用栈上（单独的签名脚本、别的打包文件）。2026-12-04 用户：「我要的是针对所有网站」
 */
export const PROV_EXTRA_MAX = 4;
/**
 * 这个脚本里像是有写这个字段的代码（name: / name = / "name", / &name=）：只用来挑要不要去看它。
 * 原文里字段名被混淆掉的，已经有还原视图时在还原后的代码里看。
 * 2026-12-15（猿人学 match/1）：键名写成转义字的（o['\x6d'] = …）也算，给 'escaped'；原来就认得的给 'plain'
 */
export function fieldMention(sc: Script, field: string, ignoreCase: boolean): 'plain' | 'escaped' | null {
  const texts = typeof sc.recovered === 'string' ? [sc.source, sc.recovered] : [sc.source];
  if (texts.some((t) => plainFieldWrite(t, field, ignoreCase))) return 'plain';
  return texts.some((t) => escapedFieldWrite(t, field, ignoreCase)) ? 'escaped' : null;
}
export function mayWriteField(sc: Script, field: string, ignoreCase: boolean): boolean { return fieldMention(sc, field, ignoreCase) !== null; }
/** 这个脚本里定义了调用栈上的函数调用到的模块（webpack 的模块号、import 的文件名）之一 */
export function definesWanted(sc: Script, wanted: WantedTarget[]): boolean {
  const base = (u: string): string => u.replace(/[?#].*$/, '').replace(/^.*[\\/]/, '');
  const ids: string[] = [];
  for (const w of wanted) {
    if (w.kind === 'import') { if (base(sc.url) === base(w.source)) return true; }
    else ids.push(w.module.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  }
  if (!ids.length) return false;
  // 88077: function (n, t, r) {、88077: (n, t, r) => {、88077(n, t, r) {、"abc1": function
  return new RegExp('(?:^|[,{\\s])["\']?(?:' + ids.join('|') + ')["\']?\\s*(?::\\s*(?:function\\b|\\(|[A-Za-z_$][\\w$]*\\s*=>)|\\([\\w$,\\s]*\\)\\s*\\{)').test(sc.source);
}
function capturedDocuments(): Promise<{ docs: PageDoc[]; missing: string[] }> {
  if (session.pageDocsKept) return Promise.resolve(session.pageDocsKept);
  return new Promise((resolve) => {
    const docs: PageDoc[] = [];
    const missing: string[] = [];
    let done = false;
    // 读到了的留着：同一次页面加载里文档的原文不变（页面刷新、跳转时清掉）
    const finish = (): void => { if (!done) { done = true; const got = { docs, missing }; if (docs.length) session.pageDocsKept = got; resolve(got); } };
    setTimeout(finish, 6000);
    try {
      const iw: any = inspectedWindow;
      if (typeof iw.getResources !== 'function') { finish(); return; }
      iw.getResources((resources: any[]) => {
        const listed = (resources ?? []).filter((r) => r && r.type === 'document' && /^https?:/.test(String(r.url))).slice(0, 4);
        let left = listed.length;
        if (!left) { finish(); return; }
        for (const r of listed) {
          try {
            r.getContent((content: any, encoding: any) => {
              if (typeof content === 'string' && content.length > 0 && encoding !== 'base64' && content.length <= 5_000_000) docs.push({ url: String(r.url), content });
              else missing.push(String(r.url));
              if (--left === 0) finish();
            });
          } catch { missing.push(String(r.url)); if (--left === 0) finish(); }
        }
      });
    } catch { finish(); }
  });
}
/**
 * 2026-12-05 用户：36kr 登录请求体里的 nonce 是 HTML 内联脚本 window.__GATEWAY_SIGN__="…" 里的值，「为什么没有分析出来」。
 * 实测：页面先打开，过一阵才打开 DevTools、连接调试器，面板写了「不确定」。
 *   - 页面 HTML 的原文读不到，Chrome 报 "Resource was not cached"：DevTools 没看到页面加载，浏览器也没留原文。
 *   - 那段内联脚本只给全局变量赋值，跑完就被 V8 回收了，调试器的脚本列表里也没有它。
 * 所以主文档的原文读不到时，经调试器读页面现在的 HTML（DOM.getOuterHTML，不在页面里执行代码），标 live。
 */
export async function pageDocuments(): Promise<PageDoc[]> {
  const { docs, missing } = await capturedDocuments();
  if (docs.length && !missing.length) return docs;
  if (!session.manualPanel || session.rtStatus !== 'connected') return docs;
  if (!session.liveHtmlKept || Date.now() - session.liveHtmlKept.at > 3000) session.liveHtmlKept = { at: Date.now(), got: await session.manualPanel.liveHtml() };
  const live = session.liveHtmlKept.got;
  if ('error' in live || !live.html) return docs;
  // 读到了一部分原文（例如内嵌的页面）：主文档要是读不到原文的那个才用它现在的 HTML。
  // 读到了的原文里没有这个值，就不能再到现在的 HTML 里找：那里多出来的是页面脚本后来写进去的
  const noHash = (u: string): string => u.split('#')[0];
  if (docs.length && !missing.some((u) => noHash(u) === noHash(live.url))) return docs;
  return [...docs, { url: live.url, content: live.html, live: true }];
}
/**
 * 页面现在的 HTML（live）里，值写在哪。只认两处：没有 src 的 <script> 的正文，<meta> 标签。
 * 这两处页面脚本一般不会动；别处（属性、文字）的值可能是页面脚本后来写进 DOM 的，不能说是服务器给的
 */
/**
 * 2026-12-05 用户：「页面没有算，是页面 HTML 里的内联脚本写着的（www.qcc.com/web/search）」写简单一点，
 * 直接写通过服务器生成页面时写入 HTML 的内联脚本里。值在页面 HTML 里的几种说法都这样开头；
 * 后面那行不再重复「服务器生成页面时写进去的」
 */
export const SERVER_HTML = '服务器生成页面时写进 HTML ';
export const SERVER_HTML_NOTE = '页面原样带上（重新打开页面，服务器可能给一个新的）';
export function liveHtmlHit(html: string, find: (code: string) => number): { where: string; code: string; at: number } | null {
  const re = /<script\b([^>]*)>([\s\S]*?)<\/script\s*>|<meta\b[^>]*>/gi;
  for (let m = re.exec(html); m; m = re.exec(html)) {
    if (m[2] !== undefined) {
      if (/\ssrc\s*=/i.test(m[1] ?? '')) continue;
      const at = find(m[2]);
      if (at >= 0) return { where: '内联脚本', code: m[2], at };
    } else {
      const at = find(m[0]);
      if (at >= 0) return { where: ' meta 标签', code: m[0], at };
    }
  }
  return null;
}
export const FIELD_WHERE: Record<string, string> = { query: 'query 参数 ', body: '请求体字段 ', form: '表单字段 ', header: '请求头 ', cookie: 'Cookie ' };
/** 名字像摘要、签名的调用：它们附近的字面量可能是盐、密钥 */
export const HASH_CALL = /^(md5|hex_?md5|sha1|sha256|sha512|sha3|sm3|hmac\w*|\w*hmac|sign\w*|\w*sign|signature|getSign\w*|digest|hash\w*)$/i;
/** 每个脚本里认出的摘要常量和名字像摘要的函数（在 Worker 里认；同一个页面上连着点几个字段，用的是同一批脚本） */
export const cryptoBy = new Map<string, CryptoResult>();
/** 认出的、常量改过的摘要（按脚本分组）：重算记到的调用时也按改过的常量算 */
export function modifiedFindings(): CryptoFinding[][] {
  return [...cryptoBy.values()].map((c) => c.findings.filter(isChanged)).filter((x) => x.length);
}
export async function cryptoOf(sc: Script, restored: boolean, code: string): Promise<CryptoResult | null> {
  const key = codeKey(sc, restored, code);
  let got = cryptoBy.get(key) ?? null;
  if (!got) {
    got = await localTry<CryptoResult>({ job: 'crypto', code }, 'field', '加密方式核对：分析 ' + shortUrl(sc.url) + ' 出错');
    if (got) { if (cryptoBy.size >= 24) cryptoBy.delete(cryptoBy.keys().next().value as string); cryptoBy.set(key, got); }
  }
  return got;
}
/** 标准摘要（MD5、SHA-1、SHA-256、SM3）开头两个常量的十六进制、十进制写法：原文里有其中之一的脚本才去找改过的常量 */
export const DIGEST_MARK = /cbbb9d5d|3418070365|80008081|2147516545|\bsin\W.{0,40}?(?:4294967296|0x100000000)|(?:4294967296|0x100000000)\s*\*.{0,40}?\bsin\b|d76aa478|3614090360|680876936|e8c7b756|3905402710|389564586|5a827999|1518500249|6ed9eba1|1859775393|428a2f98|1116352408|71374491|1899447441|7380166f|1937774191|4914b2b9|1226093241|79cc4519|2043430169/i;
/** 每种摘要取一对常量（十六进制、十进制两种写法）：标准实现里两个都在，只剩一个的多半是改过的 */
export const DIGEST_PAIRS: [RegExp, RegExp][] = [
  [/d76aa478|3614090360|680876936/i, /e8c7b756|3905402710|389564586/i], [/5a827999|1518500249/i, /6ed9eba1|1859775393/i],
  [/428a2f98|1116352408/i, /71374491|1899447441/i], [/7380166f|1937774191/i, /4914b2b9|1226093241/i],
];
/**
 * 加密字段的值是怎么来的。核对得出来的写「确定」和依据：与别的字段相同、用请求里的值在本地重算出了同样的摘要、
 * 原样写在脚本里、用脚本里的密钥在本地解开了、原样出现在更早的返回内容里；都核对不出来就写「不确定」和查过什么。
 * 返回 null：用户已经点了别的字段
 */
/**
 * 脚本里名字像标准摘要的函数用固定输入 "abc" 核对的结果。生成还原视图时已经核对过的直接用（cryptoVectorsFor）；
 * 没核对成的（函数在闭包里、从全局取不到）按定义位置找到页面里的函数对象，只读地调一次（V8 的只读检查不让过的记为没做成）
 */
const digestChecked = new Set<string>();
export async function digestVectorsOf(sc: Script): Promise<CryptoVectorResult[]> {
  const have = cryptoVectorsFor(sc);
  if (!session.manualPanel || sc.source.length > 3_000_000 || digestChecked.has(cvKey(sc) + ':' + (liveScriptId(sc) ?? ''))) return have;
  try {
    const cr = await cryptoOf(sc, false, sc.source);
    if (!cr) return have;
    const cands = cr.cands.filter((c) => !have.some((h) => h.at === c.at && h.label === c.label && h.result !== 'failed')).slice(0, 12);
    const fns: ClosureFn[] = cands.map((c, i) => ({ key: 'h' + i, start: c.fn.start, end: c.fn.end, arity: c.fn.arity, names: c.fn.names }));
    if (!fns.length) return have;
    const r = await session.manualPanel.closureEval({ url: sc.url, source: sc.source, scriptId: liveScriptId(sc) }, fns, fns.map((x) => ({ id: x.key, target: x.key, expression: '__f(__v)', names: [], value: 'abc' })));
    if (!r || !r.success) return have;
    if (digestChecked.size >= 64) digestChecked.clear();
    digestChecked.add(cvKey(sc) + ':' + (liveScriptId(sc) ?? ''));
    const fresh: CryptoVectorResult[] = [];
    for (const x of r.results) {
      const c = cands[Number(x.id.slice(1))];
      if (!c || !x.ok || typeof x.value !== 'string') continue;
      fresh.push(standardVectorMatch(c.algo, x.value) ? { at: c.at, label: c.label, algo: c.algo, result: 'standard' } : { at: c.at, label: c.label, algo: c.algo, result: 'different', got: x.value.slice(0, 130) });
    }
    if (fresh.length) cryptoVectorsBy.set(cvKey(sc), [...have.filter((h) => !fresh.some((x) => x.at === h.at && x.label === h.label)), ...fresh]);
  } catch (err: any) { rtLog('warn', '摘要核对：' + shortUrl(sc.url) + ' 出错：' + String(err?.message ?? err)); }
  return cryptoVectorsFor(sc);
}
export interface FieldOrigin { lines: HTMLElement[]; settled: boolean; looked: number; pageDocs: number; otherScripts: number;
  /** 结论已经完整，不再找写入位置（空的值、JSONP 的回调名：写入位置只会列出不相干的同名键） */
  final?: boolean;
  /** 只是编码的：解开之后的文本（里面可能套着摘要，见 encodedLines） */
  encoded?: string }
/** literalInScripts 的结果（值 → 是否原样写在脚本里）；脚本列表变了就重来 */
const literalSeen = { key: '', hits: new Map<string, boolean>() };
/**
 * 这个值原样写在页面的脚本里（左侧列表里的脚本、页面 HTML 的内联脚本）：页面没有算。不看 except 这个地址的（请求自己的返回内容）、
 * JSONP 的返回内容（服务器给的）；一次最多看 12 MB 的原文
 */
export function literalInScripts(v: string, except: string): boolean {
  const key = scripts.length + ':' + discoveredScripts.size;
  if (literalSeen.key !== key) { literalSeen.key = key; literalSeen.hits.clear(); }
  const memo = literalSeen.hits.get(v + '\n' + except);
  if (memo !== undefined) return memo;
  let budget = 12_000_000;
  let hit = false;
  const look = (url: string, src: string): boolean => {
    if (url === except || src.length > budget || urlCarries(url, v)) return false;
    budget -= src.length;
    return src.includes(v) && !jsonpCallback(url, src);
  };
  for (const sc of scripts) if (look(sc.url, sc.source)) { hit = true; break; }
  if (!hit) for (const x of discoveredScripts.values()) if (typeof x.source === 'string' && !retiredScriptIds.has(x.scriptId) && look(x.url, x.source)) { hit = true; break; }
  if (literalSeen.hits.size > 500) literalSeen.hits.clear();
  literalSeen.hits.set(v + '\n' + except, hit);
  return hit;
}
/**
 * 这个请求自己的地址、正文里带着这个值：它的返回内容里有这个值，是服务器原样带回来的，不是它给的（9d 复核 E1：页面算出 V、
 * 发 J(?token=V)、J 返回 cb({"token":"V"})，之后的请求带 V，原来说成服务器给的）
 */
export function carries(x: NetworkRequestInfo, v: string): boolean {
  // 按字段比（9d 复核 C1–C4）：请求头、Cookie 里带着的也算；地址参数、表单、JSON 正文都是解码后的值，整段地址里碰巧有这一段不算。
  // 正文拆不出字段的（整段 raw-body）看它里面有没有
  // 字段里包着它的也算（地址参数里是一段 JSON、JSON 里套 JSON 字符串、Authorization: Bearer V；9d 复核 N1、N1c）；包着的要 12 个字符以上，
  // 免得短数字碰巧是另一个号码的一段（C4）。地址里没编码的 Base64（"?token=" + t，+ 被读成空格）按原样再看一遍（N2）
  const inside = (g: string): boolean => g === v || (v.length >= 12 && g.includes(v));
  return wireFieldsOf(x).some((g) => inside(g.value)) || urlCarries(x.url, v) || rawQueryValues(x.url).some(inside);
}
/** 地址参数的值只按 %xx 解码（+ 不当空格）：没编码的 Base64 原样拼进地址时，+ 还是 + */
function rawQueryValues(url: string): string[] {
  const q = url.indexOf('?');
  if (q < 0) return [];
  return url.slice(q + 1).split('#')[0].split('&').map((kv) => { const e = kv.indexOf('='); const raw = e < 0 ? '' : kv.slice(e + 1); try { return decodeURIComponent(raw); } catch { return raw; } });
}
/** 地址的路径里原样有这个值（/api/item/V），或有一个参数解码后就是它 */
export function urlCarries(url: string, v: string): boolean {
  let u: URL;
  try { u = new URL(url); } catch { return url.includes(v); }
  if (v.length >= 12 && u.pathname.includes(v)) return true;
  let hit = false;
  u.searchParams.forEach((x) => { if (x === v) hit = true; });
  return hit;
}
/** 这个地址的返回内容是 JSONP（以脚本的形式在脚本列表里、或 DevTools 发现的脚本里）：回调参数和函数名；不是、或还没有返回内容时 null */
export function jsonpOfUrl(url: string): { param: string; name: string } | null {
  const sc = scripts.find((x) => x.url === url);
  const src = sc?.source ?? [...discoveredScripts.values()].find((d) => d.url === url && typeof d.source === 'string')?.source;
  return typeof src === 'string' ? jsonpCallback(url, src) : null;
}
/** 值 → 原样给出它的那次返回内容（哪一次页面加载里的）：刷新后浏览器不再给刷新前的返回内容，靠这里记着的接上 */
export const serverGave = new Map<string, { label: string; load: string }>();
/** 空输入的 MD5、SHA-1、SHA-256、SM3（十六进制小写、Base64） */
export const EMPTY_DIGESTS = new Set([
  'd41d8cd98f00b204e9800998ecf8427e', '1B2M2Y8AsgTpgAmY7PhCfg==', '1B2M2Y8AsgTpgAmY7PhCfg',
  'da39a3ee5e6b4b0d3255bfef95601890afd80709', '2jmj7l5rSw0yVb/vlWAYkK/YBwk=', '2jmj7l5rSw0yVb/vlWAYkK/YBwk',
  'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855', '47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU=', '47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU',
  '1ab21d8355cfa17f8e61194831e81a8f22bec8c728fefb747ed035eb5082aa2b', 'GrIdg1XPoX+OYRlIMegajyK+yMco/vt0ftA161CCqis=', 'GrIdg1XPoX+OYRlIMegajyK+yMco/vt0ftA161CCqis',
]);
/** 「，存在 Cookie X 里」：这个值也是某个 Cookie 的值（字段本身就是那个 Cookie 时不说） */
export function keptIn(r: NetworkRequestInfo, f: WireField): string {
  const c = wireFieldsOf(r).find((g) => g.where === 'cookie' && g.value === f.value && !(f.where === 'cookie' && g.field === f.field));
  return c ? '，存在 Cookie ' + c.field + ' 里' : '';
}
/** 生成 UUID 的函数在哪个脚本的哪段代码里（还原后的代码，或原文） */
export interface UuidAt { sc: Script; code: string; restored: boolean }
/** 写入位置调用的函数不在那个脚本里（全局函数在别的脚本里定义）：按调用时用的名字在别的脚本里找生成 UUID 的函数 */
export async function uuidGenNamed(name: string, except: Script, alive: () => boolean): Promise<{ gen: UuidGen; at: UuidAt } | null> {
  const cands = scripts.filter((sc) => sc !== except && sc.source.length <= 3_000_000 && sc.source.includes(name) && /Math\.random|getRandomValues|randomUUID/.test(sc.source)).slice(0, 6);
  for (const sc of cands) {
    const restored = typeof sc.recovered === 'string' && !!restoredPosOf.get(sc);
    const code = restored ? (sc.recovered as string) : sc.source;
    const gens = await localTry<UuidGen[]>({ job: 'uuid-named', code, names: [name] }, 'field', '加密方式核对：在 ' + shortUrl(sc.url) + ' 里找 ' + name + ' 出错');
    if (!alive()) return null;
    if (gens?.length) return { gen: gens[0], at: { sc, code, restored } };
  }
  return null;
}
/** 摘要输出写成十六进制的格式（字节数按算法；认不出的算法长度为 null） */
export function digestHexLayout(algo: string): UuidLayout {
  const bytes: Record<string, number> = { MD5: 16, 'SHA-1': 20, 'SHA-224': 28, 'SHA-256': 32, 'SHA-512': 64, SM3: 32 };
  return { length: bytes[algo] ? bytes[algo] * 2 : null, dashes: [], version: null, variant: null, same: [], letters: 'any' };
}
/** 逐字符变换：先对照本次输入输出，再看密钥、拼接顺序与公式。页面里的字符串只当文本显示。 */
export function charArithLines(m: CharArithMatch): HTMLElement[] {
  const el = cardNode;
  const opName = m.op === 'add' ? '加' : m.op === 'sub' ? '减' : '异或';
  const encName = m.encoding === 'hex' ? '十六进制' : m.encoding === 'base64url' ? 'URL 写法的 Base64' : 'Base64';
  const head = provHead('ok', '加密方式', '自定义变换：逐字符' + opName + '密钥（mod 256）后转' + encName);
  head.classList.add('arith-head');
  head.append(el('span', 'arith-check', m.sampleCount + ' 组重算一致'));

  const { facts, row } = cardFields();
  const dynamic = m.keyValues.some((v) => v !== m.key);
  const keyNotes = [m.key.length + ' 个字符'];
  if (dynamic) keyNotes.push('随请求变化');
  if (m.keyLabel) keyNotes.push(m.keyLabel);
  if (!dynamic && m.key && [...m.key].every((c) => c === m.key[0])) {
    keyNotes.push('每个字符 ' + JSON.stringify(m.key[0]) + ' = 0x' + (m.key.charCodeAt(0) & 0xff).toString(16));
  }
  row('密钥', el('code', 'arith-key', JSON.stringify(m.key)), el('span', 'arith-note', keyNotes.join(' · ')));

  // 加号与后一项一起换行；密钥在拼接式里沿用上面一行的标记。
  const term = (p: CharArithPart, i: number): HTMLElement => {
    const item = el('span', 'arith-term');
    if (i) item.append(el('span', 'arith-plus', ' + '));
    const isKey = p.kind === 'key' || (p.kind === 'const' && p.isKey);
    const name = p.kind === 'const' ? JSON.stringify(p.text) : p.kind === 'key' ? '密钥' : p.label;
    const source = el('span', 'arith-source');
    source.append(isKey ? el('code', 'arith-key', name) : el('span', 'arith-part', name));
    const note = p.kind === 'const' && p.isKey ? '就是密钥，同时拼在输入里' : p.kind === 'const' || p.kind === 'key' ? p.label : '';
    if (note) source.append(el('span', 'arith-note', '（' + note + '）'));
    item.append(source);
    return item;
  };
  row('输入拼接', ...m.parts.map(term));

  const expr = m.op === 'add' ? '(charCode + 密钥字符码) % 256' : m.op === 'sub' ? '(charCode - 密钥字符码 + 256) % 256' : '(charCode ^ 密钥字符码) % 256';
  // 密钥每个字符都相同时（如 "oooooo"）：逐字符循环和源码里「每 4 个字符一组、组内从密钥开头循环」结果完全一样，写明免得被当成两种分组有出入
  const uniformKey = !dynamic && !!m.key && [...m.key].every((c) => c === m.key[0]);
  const idx = m.align.kind === 'cycle'
    ? '密钥逐字符循环（i % 当前密钥长度）' + (uniformKey ? '；密钥的每个字符相同，和每 4 个字符一组、组内从密钥开头循环的结果等价' : '')
    : '每 ' + m.align.size + ' 个字符一组，组内从密钥开头循环（(i % ' + m.align.size + ') % 当前密钥长度）';
  row('变换公式', el('code', 'arith-formula', expr), el('span', 'arith-note', idx));
  const card = algorithmCard('自定义变换', samplePair(m.inputs[0], m.outputs[0]), facts);
  return [head, card, provEvidence('依据：用这一页 ' + m.sampleCount + ' 个请求里的请求字段、请求头、请求时间和上面的输入模板逐一重算，结果与线上值逐字相同')];
}
/**
 * 自定义字母表 Base64 的 JSON 封套：外层直接解开、列出字段；核心若由页面全局函数（如 window.mnsv2）生成、
 * 而提供它的脚本是字节码虚拟机，就在加密方式/依据里写明「JSVMP 字节码，不反编译」，不只写笼统的「不确定」。
 */
export function customEnvelopeLines(env: CustomEnvelopeMatch): HTMLElement[] {
  const { core } = env;
  // 已确认的是封套格式；核心的来源单列，不把外层解码标为整条算法重算成功。
  const head = provHead('ok', '加密方式', core ? '外层是自定义字母表的 Base64 JSON 封套' : '自定义编码：自定义字母表的 Base64（JSON）');
  const pair = cardPair(
    { label: '外层编码', text: (env.prefix ? JSON.stringify(env.prefix) + ' + ' : '') + '自定义字母表 Base64(UTF8(JSON))' },
    { label: '解码结果', text: 'JSON', note: '展示 ' + env.fields.length + ' 个字段' },
  );
  const { facts, row } = cardFields();
  if (env.alphabetScript) row('字母表来源', cardNode('span', 'arith-part', env.alphabetScript));
  row('字段', ...env.fields.map(({ key, value }) => {
    const text = value.length > 220 ? value.slice(0, 220) + '…' : value;
    return cardNode('code', core?.field === key ? 'arith-key' : 'arith-part', key + ' = ' + JSON.stringify(text));
  }));
  const out = [head, algorithmCard('自定义 JSON 封套', pair, facts)];
  if (core) {
    const where = (core.fnName || '(匿名函数)') + ' 里（' + core.scriptLabel + ' 第 ' + core.line + ' 行' + (core.column >= 200 ? '第 ' + (core.column + 1) + ' 列' : '') + '）';
    row('核心签名', cardNode('code', 'arith-key', core.field), cardNode('span', 'arith-notice', '由 ' + core.callee + ' 生成' + (env.provider?.kind === 'vm' ? '（JSVMP 字节码，不反编译）' : '（仅确认外层编码）')));
    row('核心签名位置', cardNode('code', 'arith-formula', core.field + ' = ' + core.callee + '(…)'), cardNode('span', 'arith-note', ' 写在 ' + where));
    if (env.provider) out.push(provEvidence('依据：' + env.provider.evidence));
    else out.push(provEvidence('依据：解开的 JSON 字段与脚本里的对象字面量对应；' + core.callee + ' 的定义脚本不在当前页面脚本里'));
  } else {
    out.push(provEvidence('依据：用脚本里的自定义字母表解开外层 Base64 后是合法 JSON；没在脚本里找到生成它的对象字面量'));
  }
  return out;
}
export function hookPosOf(sc: Script, off: number): string {
  const st = lineStartsOfScript(sc);
  let ln = 0;
  while (ln + 1 < st.length && st[ln + 1] <= off) ln++;
  return '第 ' + (ln + 1) + ' 行第 ' + (off - st[ln] + 1) + ' 列';
}
export function requestValuesOf(r: NetworkRequestInfo): string[] {
  const kept = requestValuesKept.get(r);
  if (kept && kept.cookies === r.cookies) return kept.vals;
  const vals: string[] = [];
  for (const f of wireFieldsOf(r)) {
    if (vals.length >= 120) break;
    if (f.value.length >= 8 && f.value.length <= (f.where === 'raw-body' ? 262144 : 8192)) vals.push(f.value);
    if (/^[0-9a-f]{16,}$/i.test(f.field)) vals.push(f.field);
  }
  requestValuesKept.set(r, { cookies: r.cookies, vals });
  return vals;
}
