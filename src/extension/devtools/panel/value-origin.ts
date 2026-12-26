/**
 * 一个值是从哪来的：原样出现在哪、由哪几段拼成
 */
import { requestLabel, type WireField } from '../../../core/semantic-names.js';
import { valueShape, type Atom } from '../../../core/field-verdict.js';
import { base64Of } from '../../../core/algo-kit.js';
import { utf8TextOf } from '../../../core/binary-payload.js';
import { cipherName, type SecretSource, type CipherHit } from '../../../core/cipher-search.js';
import type { CallSearch, CallValue, TextPart } from '../../../core/crypto-calls.js';
import { pieceOfReturn, pieceText, textPiece, bytesLabelText } from '../../../core/param-chain.js';
import { type CipherResult } from '../../../core/local-analysis.js';
import type { DiscoveredScript, NetworkRequestInfo, CallRecordRow } from '../../debugger/types.js';
import type { Script } from './types.js';
import { bytesAsText, fmtAgo, hexText, pageName, quoteShort, shortUrl } from './text.js';
import { setStatus } from './log.js';
import { session } from './session.js';
import { bodyBlock } from './body-block.js';
import { discoveredScripts, scripts } from './script-store.js';
import { retiredScriptIds } from './decoder-list.js';
import { type ParamRow, provClick, provEvidence, provLine, provLink } from './detail-lines.js';
import { localTry } from './local-worker.js';
import { restoredPosOf } from './selection.js';
import { cryptoCalls } from './recording-store.js';
import { pastLoads } from './rounds.js';
import { FIELD_WHERE, SERVER_HTML, frameScriptOffset, liveHtmlHit, pageDocuments, wireFieldsOf } from './field-origin.js';
import { sameFieldIn } from './requests.js';
import { chainFrame, frameNo, jsonSourcesNear, literalNear, outermostHolder, producedBy } from './native-calls.js';
import { type CodeSpot, codeSpot, jumpToFrame, jumpToFunction } from './code-links.js';

/**
 * 一个值原样写在哪。where：「原样写在脚本里（…，点这里定位）」「是服务器生成页面时写进 HTML 的内联脚本里的（… 第 N 行）」这样的一句；
 * excerpt：前后的一小段原文；html：写在页面的 HTML 里（服务器生成页面时写进去的）；code、at：在哪段原文的什么位置（几样写在同一处时合成一段原文）
 */
interface VerbatimPlace { where: string; excerpt: string; html: boolean; code: string; at: number; jump?: () => void; follow?: CodeSpot['follow'] }
/** 调用栈经过的脚本，按查找的先后：面板列出的脚本（sc，能定位），或只在调试器里见过的（d：内联、运行时生成的） */
type StackSources = { sc?: Script; d?: DiscoveredScript }[];
/**
 * 一个值是不是原样写在脚本、页面 HTML 里（短的值要带着引号才算）：写在哪。
 * stack：先按给的先后在这些脚本里找。2026-12-06 kugou：签名用的 32 位字面量在 infSign.min.js 的签名函数里，kguser.v2.min.js 里也有一个一样的，
 * 按脚本列表的先后找就写成了 kguser。拆一次调用的消息时传这次调用的调用栈经过的脚本（stackSources），写调用栈上的那一处
 */
async function verbatimPlace(v: string, stack: StackSources = []): Promise<VerbatimPlace | null> {
  if (v.length < 8) return null;
  const inCode = (code: string): number => {
    for (let at = code.indexOf(v); at >= 0; at = code.indexOf(v, at + 1)) {
      if (v.length >= 16 || (/["'`]/.test(code[at - 1] ?? '') && /["'`\\]/.test(code[at + v.length] ?? ''))) return at;
    }
    return -1;
  };
  const around = (code: string, at: number): string => ((at > 40 ? '…' : '') + code.slice(Math.max(0, at - 40), at) + (v.length > 40 ? v.slice(0, 40) + '…' : v) + code.slice(at + v.length, at + v.length + 16)).replace(/\s+/g, ' ');
  const lineOf = (code: string, at: number): number => code.slice(0, at).split('\n').length;
  const inScript = (sc: Script): VerbatimPlace | null => {
    const at = inCode(sc.source);
    if (at < 0) return null;
    const spot = codeSpot(sc, sc.source, at, false);
    return { where: '原样写在脚本里（' + spot.text + '，点这里定位）', excerpt: around(sc.source, at), html: false, code: sc.source, at, jump: spot.jump };
  };
  const inDiscovered = (d: DiscoveredScript): VerbatimPlace | null => {
    if (retiredScriptIds.has(d.scriptId) || typeof d.source !== 'string' || d.source.length > 3_000_000) return null;
    const at = inCode(d.source);
    if (at < 0) return null;
    const inline = !!d.url && (d.startLine > 0 || d.startColumn > 0);
    return { where: inline ? '是' + SERVER_HTML + '的内联脚本里的（' + pageName(d.url) + ' 第 ' + (d.startLine + lineOf(d.source, at)) + ' 行）' : d.url ? '原样写在脚本 ' + shortUrl(d.url) + ' 里' : '原样写在页面运行时生成的一段脚本里', excerpt: around(d.source, at), html: inline, code: d.source, at };
  };
  for (const s of stack) { const hit = s.sc ? inScript(s.sc) : s.d ? inDiscovered(s.d) : null; if (hit) return hit; }
  for (const sc of scripts) { const hit = inScript(sc); if (hit) return hit; }
  for (const d of discoveredScripts.values()) { const hit = inDiscovered(d); if (hit) return hit; }
  for (const d of await pageDocuments()) {
    if (d.live) {
      // 原文读不到，用的是页面现在的 HTML：只认内联脚本、meta 标签，没有原文的行号
      const hit = liveHtmlHit(d.content, inCode);
      if (hit) return { where: '是' + SERVER_HTML + '的' + hit.where + '里的（' + pageName(d.url) + '）', excerpt: around(hit.code, hit.at), html: true, code: hit.code, at: hit.at };
      continue;
    }
    const at = inCode(d.content);
    if (at >= 0) return { where: '是' + SERVER_HTML + '里的（' + pageName(d.url) + ' 第 ' + lineOf(d.content, at) + ' 行）', excerpt: around(d.content, at), html: true, code: d.content, at };
  }
  // 2026-12-06 nhsa：混淆过的脚本把字符串放在字符串数组里（还编了码），原文里找不到；已经有还原视图的，在还原后的代码里找
  for (const sc of scripts) {
    const rec = sc.recovered;
    if (typeof rec !== 'string' || !restoredPosOf.get(sc)) continue;
    const at = inCode(rec);
    if (at < 0) continue;
    const spot = codeSpot(sc, rec, at, true);
    return { where: '写在脚本里（' + spot.text + '，点这里定位）', excerpt: around(rec, at), html: false, code: rec, at, jump: spot.jump, follow: spot.follow };
  }
  return null;
}
/** 同 verbatimPlace，写在哪和原文连成一句 */
async function verbatimSpot(v: string, stack?: StackSources): Promise<{ text: string; jump?: () => void; follow?: CodeSpot['follow'] } | null> {
  const p = await verbatimPlace(v, stack);
  return p ? { text: p.where + '：' + p.excerpt, jump: p.jump, follow: p.follow } : null;
}
/**
 * 一次调用的调用栈经过的脚本，拆它的消息时字面量按这个先后找：从第 1 帧（调用加密函数的那一层，消息多半在这里拼）往外，
 * 第 0 帧（加密函数自己，常在单独的库里）放最后
 */
function stackSources(c: CallRecordRow): StackSources {
  const out: StackSources = [];
  const seen = new Set<string>();
  for (const fr of [...c.frames.slice(1), ...c.frames.slice(0, 1)]) {
    if (seen.has(fr.scriptId)) continue;
    seen.add(fr.scriptId);
    const sc = frameScriptOffset(fr)?.sc;
    const d = discoveredScripts.get(fr.scriptId);
    if (sc) out.push({ sc });
    else if (d) out.push({ d });
  }
  return out;
}
/**
 * 2026-12-06 用户（qccqcc 列表页 GetPageList）：「请求体Content加密方式是没问题，但是iv和key……从HTML里来的，而且刷新一次就会变，插件没有分析出来」。
 * 解出密文之后，参数框里的密钥、IV 原来只写到加密（解密）调用时它在哪个变量里（外层变量、记录到的参数），不写这个值是哪来的、刷新后换不换。
 * 现在对密钥、IV（口令）各看三样，不认网站、变量名：
 *   ① 值原样写在哪：脚本、页面 HTML 的内联脚本、页面的 HTML（verbatimPlace）。代码里的字面量 localHitLines 已经写了行号，
 *      切出来、摘要出来的不是原样的值，这两种不找；
 *   ② 这次请求里有没有字段原样就是它（qccqcc 的 IV 同时作为请求体字段 IV 发出）；
 *   ③ 和刷新前那次页面加载里解同一个接口的同一部分时定下来的是不是同一个（只记在内存里，关掉面板就没了）。
 * ①② 接在参数框那一行后面；原文、刷新前后的比较写在框下面。
 * 「每次打开页面，服务器写进一个新的」只在两样都看到时写：刷新前后不同，而且这次的值原样写在页面的 HTML 里。
 * 只看到刷新前后不同时照实写不同：每个请求都换的密钥（随机生成、RSA 加密后发出去的那种）刷新前后也不同
 */
type ParamRole = '密钥' | 'IV' | '口令';
/** 「主机 接口 哪一部分 密钥/IV」→ 每次页面加载里定下来的值（十六进制）、是哪个请求的 */
const paramLoads = new Map<string, { load: string; req: string; hex: string }[]>();
/** 密钥、IV 在页面里可能的写法：来源本身的文字（十六进制、Base64 写的就是那段文字）；字节能当文本读的写文本，读不成的写成十六进制 */
function paramTexts(m: CipherHit['key']): string[] {
  const out: string[] = [];
  if (typeof m.source.text === 'string') out.push(m.source.text);
  const t = utf8TextOf(m.bytes);
  if (t !== null && /^[\x20-\x7e]+$/.test(t)) out.push(t);
  else out.push(hexText(m.bytes), hexText(m.bytes).toUpperCase());
  return [...new Set(out)].filter((s) => s.length >= 8);
}
/**
 * 2026-12-26：密钥、IV 原样（文字、十六进制、Base64）写在列出的脚本里，原文混淆过的看还原后的代码；短的要带着引号才算。
 * 只看列出的脚本（列出来的内联脚本也算，和直接从脚本里找到密钥的一样），HTML 别处写着的不算。
 * 服务器每次打开都换一把的，这里看不出来：导出时拿上一次打开页面的请求核对，解不开就不带（analysis-export.ts 的 pipeSource）
 */
export function secretWritten(m: CipherHit['key']): boolean {
  const b64 = base64Of(m.bytes), hex = hexText(m.bytes), texts = [...new Set([...paramTexts(m), hex, hex.toUpperCase(), b64, b64.replace(/=+$/, '')])];
  const holds = (code: string | undefined): boolean => !!code && texts.some((t) => (t.length >= 16 ? code.includes(t) : ['"', "'", '`'].some((q) => code.includes(q + t + q))));
  return scripts.some((sc) => holds(sc.source) || holds(sc.recovered));
}
/**
 * lines：刚排好的解密结论（里面有参数框）；r、part：解的是哪个请求的哪一部分（「body Content」「返回内容 (正文)」）；
 * f：解的是请求里的字段时给（刷新前没点过它，就拿刷新前那次页面加载里它的值来解）。
 * 参数框那几行后面接上来历，框下面加原文、刷新前后的比较。返回 false：中途换了请求
 */
export async function withParamOrigins(h: CipherHit, lines: HTMLElement[], r: NetworkRequestInfo, part: string, alive: () => boolean, f?: WireField): Promise<boolean> {
  const box = lines.findIndex((x) => x.dataset.role === 'params');
  if (box < 0) return true;
  const rowOf = (role: ParamRole): HTMLElement | null => (Array.from(lines[box].children) as HTMLElement[]).find((x) => x.textContent?.startsWith(role + '：')) ?? null;
  // 和 localHitLines 一样：「，」只在整行连成一句话时用，框里不显示
  const note = (row: HTMLElement, text: string): void => {
    const comma = document.createElement('span');
    comma.className = 'px';
    comma.textContent = '，';
    const more = document.createElement('span');
    more.className = 'pm';
    more.textContent = text;
    (row.querySelector('.pv') ?? row).append(comma, more);
  };
  const roles: [ParamRole, CipherHit['key']][] = [[h.derived ? '口令' : '密钥', h.key]];
  if (h.iv && !h.derived && h.mode && h.mode !== 'ECB') roles.push(['IV', h.iv]);
  const fields = wireFieldsOf(r);
  let host = '';
  try { host = new URL(r.url).host; } catch { /* 不是网址 */ }
  const id = host + ' ' + requestLabel({ method: r.method, url: r.url }) + ' ' + part;
  const quotes: { role: ParamRole; place: VerbatimPlace; len: number }[] = [];
  const changed: ParamRole[] = [];
  const same: ParamRole[] = [];
  const perRequest: ParamRole[] = [];
  /** 这次请求里原样带着它的字段 */
  const twins = new Map<ParamRole, WireField>();
  /** ④ 是另一次记录到的调用的输出：那次调用写在框下面（密钥、IV 出自同一次调用的只写一次） */
  const chains: HTMLElement[] = [];
  const chainSeen = new Set<number>();
  let prevLoads = 0;
  for (const [role, m] of roles) {
    const row = rowOf(role);
    if (!row) continue;
    const s = m.source;
    const texts = role === '口令' ? [s.text ?? ''].filter((x) => x.length >= 8) : paramTexts(m);
    // ① 值原样写在哪
    if (s.at === undefined && !s.derived) {
      for (const t of texts) {
        const place = await verbatimPlace(t);
        if (!alive()) return false;
        if (!place) continue;
        note(row, place.where);
        if (place.jump) provClick(row, '在代码里定位这个值', place.jump);
        place.follow?.(row);
        quotes.push({ role, place, len: t.length });
        break;
      }
    }
    // ② 这次请求里原样带着它的字段
    const twin = fields.find((g) => texts.includes(g.value));
    if (twin) { note(row, '也原样带在这次请求的' + (FIELD_WHERE[twin.where] ?? '') + twin.path + ' 里'); twins.set(role, twin); }
    // ④ 不是写在哪里的值：是不是另一次记录到的调用的输出（nhsa 的 SM4 密钥是另一次 SM4 加密的输出的前 16 个字符）
    if (s.at === undefined && !s.derived && role !== '口令' && !quotes.some((q) => q.role === role)) {
      const ch = await paramChain(texts, m.bytes, r, alive, chainSeen);
      if (ch === false) return false;
      if (ch) { note(row, ch.note); chains.push(...ch.lines); }
    }
    // ③ 记下这次页面加载里的值，和刷新前的比
    const key = id + ' ' + role;
    const hex = hexText(m.bytes);
    const seen = paramLoads.get(key) ?? [];
    if (!seen.some((x) => x.load === session.pageLoadId && x.req === r.requestId)) seen.push({ load: session.pageLoadId, req: r.requestId, hex });
    if (seen.length > 30) seen.splice(0, seen.length - 30);
    paramLoads.delete(key);
    paramLoads.set(key, seen);
    if (paramLoads.size > 300) paramLoads.delete(paramLoads.keys().next().value as string);
    if (seen.some((x) => x.load === session.pageLoadId && x.hex !== hex)) perRequest.push(role);
    const before = seen.filter((x) => x.load !== session.pageLoadId);
    if (!before.length) continue;
    prevLoads = Math.max(prevLoads, new Set(before.map((x) => x.load)).size);
    (before.every((x) => x.hex === hex) ? same : changed).push(role);
  }
  // 「密钥、IV 与……」：按框里的先后写，以 IV 结尾时后面空一格
  const names = (list: ParamRole[]): string => {
    const s = roles.map(([role]) => role).filter((role) => list.includes(role));
    return s.join('、') + (s[s.length - 1] === 'IV' ? ' ' : '');
  };
  // ③' 刷新前没解过这个字段：拿刷新前那次页面加载里这个接口带着这个字段的最后一个请求（pastLoads：刷新时留下的请求）。
  //   · 密钥、IV 也原样带在这次请求的别的字段里（qccqcc 的 IV 是请求体字段 IV）：直接比那个请求里的这个字段；
  //   · 再用这次的密钥（IV 换了的话用那个请求里的 IV）在本地解那个请求里这个字段的值：解得开就是同一把密钥；
  //     CBC 从第二个分组起解得开、开头一个分组不对：IV 换了；解不开：密钥换了。
  // 解不开时说得出是密钥换了的：IV 是对的（那个请求里的 IV、和这次相同的 IV）、没有 IV（ECB、RC4）、IV 有固定的规则（全 0、与密钥相同、带在密文开头），
  // 或者 CBC、明文是文本、有三个分组以上（第二个分组起与 IV 无关）。别的（CTR、GCM……）只能说密钥、IV 至少换了一个
  let either = false;
  const open = roles.map(([role]) => role).filter((role) => !same.includes(role) && !changed.includes(role));
  if (f && !h.derived && open.length) {
    const label = requestLabel({ method: r.method, url: r.url });
    const prev = [...pastLoads].reverse().map((l) => l.filter((x) => requestLabel({ method: x.method, url: x.url }) === label && sameFieldIn(x, r, f).length > 0)).find((l) => l.length);
    const px = prev?.[prev.length - 1];
    const pv = px ? sameFieldIn(px, r, f)[0] : undefined;
    if (px && pv !== undefined) {
      const n0 = same.length + changed.length;
      let prevIv: string | null = null;
      for (const role of open) {
        const t = twins.get(role);
        const was = t ? sameFieldIn(px, r, t)[0] : undefined;
        if (!t || was === undefined) continue;
        (was === t.value ? same : changed).push(role);
        if (role === 'IV' && was !== t.value) prevIv = was;
      }
      const left = open.filter((role) => !same.includes(role) && !changed.includes(role));
      // 密文一个字符不差：密钥、IV（和明文）都没换（换了密钥还得出同一段密文的可能小到不用考虑）
      if (pv === f.value) same.push(...left);
      else if (left.includes('密钥')) {
        const ivRight = (!h.iv && !h.ivUnknown) || prevIv !== null || same.includes('IV');
        const sources: SecretSource[] = [{ from: '这次的密钥', bytes: h.key.bytes, near: true },
          ...(prevIv !== null ? [{ from: '刷新前的 IV', text: prevIv, near: true }] : h.iv ? [{ from: '这次的 IV', bytes: h.iv.bytes, near: true }] : [])];
        const cr = await localTry<CipherResult>({ job: 'cipher', value: pv, sources, maxMs: 1500 }, 'field', '加密方式核对：用这次的密钥解刷新前的值出错');
        if (!alive()) return false;
        if (cr) {
          const got = cr.hit;
          const sameKey = !!got && hexText(got.key.bytes) === hexText(h.key.bytes);
          const blocks = (valueShape(pv).bytes?.length ?? 0) / (h.algo === 'AES' || h.algo === 'SM4' ? 16 : 8);
          const keyTells = ivRight || (h.mode === 'CBC' && h.text !== null && !h.compressed && blocks >= 3);
          if (sameKey) same.push('密钥');
          else if (!got && keyTells) changed.push('密钥');
          if (left.includes('IV') && got && sameKey && h.iv) {
            if (got.iv && hexText(got.iv.bytes) === hexText(h.iv.bytes) && !got.ivLikely) same.push('IV');
            else if (got.ivUnknown) changed.push('IV');
          }
          either = !got && !keyTells;
        }
      }
      if (same.length + changed.length > n0 || either) prevLoads = Math.max(prevLoads, 1);
    }
  }
  const extra: HTMLElement[] = [...chains];
  // 原文：写在同一处的（qccqcc 的密钥、IV 在同一行里）只写一次，从第一样前面截到最后一样后面
  const places = [...new Set(quotes.map((q) => q.place.where))];
  for (const w of places) {
    const qs = quotes.filter((q) => q.place.where === w);
    const p = qs[0].place;
    const start = Math.min(...qs.map((q) => q.place.at));
    const end = Math.max(...qs.map((q) => q.place.at + q.len));
    const excerpt = qs.length > 1 && qs.every((q) => q.place.code === p.code) && end - start <= 240
      ? ((start > 40 ? '…' : '') + p.code.slice(Math.max(0, start - 40), end + 16) + (end + 16 < p.code.length ? '…' : '')).replace(/\s+/g, ' ')
      : p.excerpt;
    extra.push(provLine('info', (places.length > 1 ? qs.map((q) => q.role).join('、') + ' 的' : '') + '原文：' + excerpt));
  }
  const inHtml = (role: ParamRole): boolean => quotes.some((q) => q.role === role && q.place.html);
  if (changed.length) {
    extra.push(provLine('info', '刷新前那次页面加载里的' + names(changed) + '与这次的不同' + (same.length ? '，' + names(same) + '相同' : '')
      + (!perRequest.length && changed.every(inHtml) ? '：是服务器生成页面时写进 HTML 的，每次打开页面换一个' : '')));
  } else if (same.length) {
    extra.push(provLine('info', names(same) + '与刷新前' + (prevLoads > 1 ? '的 ' + prevLoads + ' 次' : '那次') + '页面加载里的相同：刷新页面不换'));
  } else if (either) {
    extra.push(provLine('info', '刷新前那次页面加载里的' + names(open) + '至少有一个与这次的不同'));
  } else if (roles.some(([role]) => inHtml(role))) {
    extra.push(provEvidence('重新打开页面，服务器可能写进一个新的：刷新后再看一次，这里会写明换没换'));
  }
  if (perRequest.length) extra.push(provLine('info', '同一次页面加载里，另一个请求用的' + names(perRequest) + '与这个不同'));
  lines.splice(box + 1, 0, ...extra);
  return true;
}
/**
 * ④ 密钥、IV 不是写在哪里的值时：是不是另一次记录到的调用的输出（整个或一段，core/param-chain.ts）。
 * 2026-12-06 用户（国家医保局 nhsa 的 queryFixedHospital）：「你去看看插件能不能分析出来…如果插件不能分析请改进，记住我要的是所有网站都能分析」。
 * 那里 encData 的 SM4 密钥 "C3AE5873D08418DA" 是页面先用 SM4-ECB 加密一个写在脚本里的字符串（密钥是请求体字段 appCode 的前 16 个字符），
 * 输出写成十六进制取前 16 个字符；原来参数框里只写到「记录到的变量 …」。
 * 找到那次调用后在本地重算它：输出是密文的，拿它记录到的变量当密钥解（解得开就知道哪个是密钥、明文是什么）；是摘要的，拿变量重算。
 * note 接在参数框那一行后面；lines 写在框下面：那次调用（点了定位）、它的密钥和消息各是什么、从哪来的——这次请求里的字段或其中一段、
 * 写在脚本或页面里的值、又是更早一次调用的输出（再往前追一层）。seen：已经写过的调用（密钥、IV 出自同一次的只写一次）。
 * null：不是记录到的调用的输出；false：用户已经点了别的
 */
async function paramChain(texts: string[], bytes: Uint8Array, r: NetworkRequestInfo, alive: () => boolean, seen: Set<number>, depth = 0): Promise<{ note: string; lines: HTMLElement[] } | null | false> {
  const usable = cryptoCalls.filter((c) => c.ret && (typeof c.ret.s === 'string' || (typeof c.ret.h === 'string' && !c.ret.big)));
  if (!usable.length) return null;
  // 发这次请求之前的在前（离得最近的最先），之后的排在后面
  const before = usable.filter((c) => c.time <= r.time + 300).sort((a, b) => b.time - a.time || b.seq - a.seq);
  const after = usable.filter((c) => c.time > r.time + 300).sort((a, b) => a.time - b.time || a.seq - b.seq);
  const piece = pieceOfReturn({ texts, bytes }, [...before, ...after].map((c) => ({ id: c.seq, ret: c.ret })));
  if (!piece) return null;
  const c = usable.find((x) => x.seq === piece.id)!;
  const ret = c.ret!;
  const retText = typeof ret.s === 'string' ? ret.s : ret.h!;
  const shape = valueShape(retText);
  const fromOf = (a: CallValue): string => '变量 ' + a.name + (a.frame > 0 ? '（往上第 ' + frameNo(c.frames, a.frame) + ' 帧）' : '');
  const bytesOfArg = (a: CallValue): Uint8Array => (a.s !== undefined ? new TextEncoder().encode(a.s) : Uint8Array.from((a.h!.match(/../g) ?? []).map((x) => parseInt(x, 16))));
  /** 那次调用的输入：密钥、IV、明文（消息） */
  const inputs: { role: string; bytes: Uint8Array; text: string | null }[] = [];
  let what = '';
  let cipher = false;
  // 输出是密文：记录到的变量当密钥在本地解
  const sources: SecretSource[] = c.args.filter((a) => (a.s ?? a.h ?? '').length >= 1 && (a.s ?? a.h ?? '').length <= 4096)
    .map((a) => (a.s !== undefined ? { from: fromOf(a), text: a.s, near: true } : { from: fromOf(a), bytes: bytesOfArg(a), near: true }));
  if (sources.length && shape.bytes && shape.bytes.length >= 8) {
    const cr = await localTry<CipherResult>({ job: 'cipher', value: retText, sources, maxMs: 1500 }, 'field', '密钥的来历：重算那次加密出错');
    if (!alive()) return false;
    const h = cr?.hit;
    if (h && !h.ivUnknown && !h.derived) {
      what = cipherName(h) + ' 加密';
      cipher = true;
      inputs.push({ role: '密钥', bytes: h.key.bytes, text: null });
      if (h.iv) inputs.push({ role: 'IV', bytes: h.iv.bytes, text: null });
      inputs.push({ role: '明文', bytes: h.plain, text: h.text });
    }
  }
  // 输出是摘要：拿记录到的变量重算
  if (!what && shape.bytes) {
    const search = await localTry<CallSearch>({ job: 'match-calls', value: retText, calls: [{ id: c.seq, args: c.args }], findings: [], maxMs: 1500, slice: false }, 'field', '密钥的来历：重算那次摘要出错');
    if (!alive()) return false;
    const m = search?.matches.find((x) => x.how === 'recomputed');
    if (m) {
      what = (m.hmac ? 'HMAC-' : '') + m.kind;
      const ka = m.key !== undefined ? c.args[m.key] : undefined;
      const ma = m.msg !== undefined ? c.args[m.msg] : undefined;
      if (ka) inputs.push({ role: '密钥', bytes: bytesOfArg(ka), text: ka.s ?? null });
      if (ma) inputs.push({ role: '消息', bytes: bytesOfArg(ma), text: ma.s ?? null });
    }
  }
  // 「是另一次 SM4-ECB 加密的输出的第 1～16 个字符」「是 MD5 的输出……」「是函数 getKey 的输出」
  const head = cipher ? '另一次 ' + what : what ? ' ' + what + ' ' : c.label + (/[A-Za-z0-9]$/.test(c.label) ? ' ' : '');
  const note = '是' + head + '的' + pieceText(piece);
  if (seen.has(c.seq)) return { note, lines: [] };
  seen.add(c.seq);
  const lines: HTMLElement[] = [];
  // 请求的时间和记录的时间不是同一个钟：差不到 300 毫秒的写「发这次请求时」，不写「之前 0 毫秒」
  const dt = r.time - c.time;
  const when = dt >= 300 ? '发这次请求之前 ' + fmtAgo(dt) : dt > -300 ? '发这次请求时' : '发这次请求之后 ' + fmtAgo(-dt);
  const fr = chainFrame(c, texts, bytes);
  const title = '那次' + (what ? ' ' + what : '调用') + '：' + c.label + '，' + when + (fr ? '（点这里定位）' : '');
  lines.push(fr ? provLink('info', title, '在代码里定位这次调用', () => jumpToFrame(fr)) : provLine('info', title));
  const whose = cipher ? '那次加密的' : what ? '那次 ' + what + ' 的' : '';
  for (const x of inputs) {
    const lab = bytesLabelText(x.bytes);
    // 明文是文本时写文本；密钥、IV 能读的写文字，读不了的写十六进制
    const shown = x.text !== null && x.text.length ? x.text : lab.text;
    const isHex = !(x.text !== null && x.text.length) && lab.hex;
    const where = await valueOrigin(shown, x.bytes, r, alive, seen, depth);
    if (where === false) return false;
    const text = whose + x.role + ' ' + (isHex ? '（十六进制）' + (shown.length > 64 ? shown.slice(0, 64) + '…' : shown) : quoteShort(shown)) + (where ? '：' + where.text : '');
    const line = where?.jump ? provLink('info', text, '在代码里定位这个值', where.jump) : provLine('info', text);
    lines.push(where?.follow?.(line) ?? line);
    if (where?.more) lines.push(...where.more);
  }
  return { note, lines };
}
/**
 * 那次调用的一个输入从哪来：这次请求里的字段（或其中一段）、写在脚本或页面里（verbatimPlace）、又是更早一次调用的输出（只再往前追一层）。
 * null：看不出来（不写）；false：用户已经点了别的
 */
async function valueOrigin(text: string, bytes: Uint8Array, r: NetworkRequestInfo, alive: () => boolean, seen: Set<number>, depth: number): Promise<{ text: string; jump?: () => void; follow?: CodeSpot['follow']; more?: HTMLElement[] } | null | false> {
  for (const g of wireFieldsOf(r)) {
    const p = textPiece(g.value, text);
    if (p) return { text: '是这次请求的' + (FIELD_WHERE[g.where] ?? '') + g.path + (p.from === 0 && p.to === p.of ? '' : ' 的第 ' + (p.from + 1) + '～' + p.to + ' 个字符') };
  }
  const place = text.length >= 8 ? await verbatimPlace(text) : null;
  if (!alive()) return false;
  if (place) return { text: place.where, ...(place.jump ? { jump: place.jump } : {}), ...(place.follow ? { follow: place.follow } : {}) };
  if (depth >= 1) return null;
  const hex = hexText(bytes);
  const ch = await paramChain([...new Set([text, hex, hex.toUpperCase()])], bytes, r, alive, seen, depth + 1);
  if (ch === false) return false;
  return ch ? { text: ch.note, more: ch.lines } : null;
}
export async function explainCallParam(what: string, a: CallValue, as: string | undefined, atoms: Atom[], alive: () => boolean, c: CallRecordRow): Promise<{ row: ParamRow; formula: string | null; notes: HTMLElement[] } | null> {
  const notes: HTMLElement[] = [];
  const named = what.startsWith('参数') ? '' : '变量 ' + a.name + (a.frame > 0 ? '（往上第 ' + frameNo(c.frames, a.frame) + ' 帧）' : '');
  if (a.h !== undefined) return { row: { k: what, v: a.h, m: a.h.length / 2 + ' 个字节，十六进制' + (named ? ' · ' + named : '') }, formula: null, notes };
  const s = a.s ?? '';
  const parts = (await localTry<TextPart[]>({ job: 'explain-text', text: s, atoms: atoms.filter((x) => x.kind !== 'salt').map((x) => ({ label: x.label, text: x.text })), json: /[{[]/.test(s) ? jsonSourcesNear(c, atoms) : [] }, 'field', '加密方式核对：拆 ' + what + ' 出错')) ?? [{ text: s }];
  if (!alive()) return null;
  const labelled = parts.some((p) => p.label);
  // 「参数 t」后面接中文时空一格：参数 t 不在这次请求里
  const whatSp = /[!-~]$/.test(what) ? what + ' ' : what;
  const out = notes;
  // 对不上请求里的值的几段：是不是写死在脚本、页面里（先在这次调用的调用栈经过的脚本里找）
  let unknown = 0;
  const stack = stackSources(c);
  // 同一段出现两次（盐 + … + 盐）只写一次
  for (const p of [...new Map(parts.filter((x) => !x.label).map((x) => [x.text, x])).values()].slice(0, 4)) {
    const spot = p.text.length >= 8 ? await verbatimSpot(p.text, stack) : null;
    if (!alive()) return null;
    const whole = parts.length === 1 ? whatSp : '其中 ' + quoteShort(p.text) + ' ';
    const by = spot ? null : producedBy(p.text, c);
    const near = spot || by ? null : literalNear(c, p.text);
    if (spot) {
      const line = spot.jump ? provLink('info', '其中 ' + quoteShort(p.text) + ' ' + spot.text, '在代码里定位这个值', spot.jump) : provLine('info', '其中 ' + quoteShort(p.text) + ' ' + spot.text);
      out.push(spot.follow?.(line) ?? line);
    } else if (by) {
      // 运行时看到的：这个值是另一个记录到的函数返回的
      const own = by.args.filter((x) => x.frame === 0 && !x.local && x.s !== undefined).slice(0, 3);
      const fr = by.frames[0];
      out.push(provLink('ok', whole + '是 ' + by.label + ' 返回的（这次调用之前 ' + fmtAgo(Math.max(0, c.time - by.time)) + '，点这里定位）'
        + (own.length ? '；传给它的值' + (own.some((x) => x.held) ? '（对象的内容是返回时读的）' : '') + '：' + own.map((x) => x.name + ' = ' + quoteShort(x.s ?? '') + (atoms.find((t2) => t2.text === x.s) ? '（' + atoms.find((t2) => t2.text === x.s)!.label + '）' : '')).join('，') + (by.partial ? '（' + by.partial + '）' : '') : ''),
        '在代码里定位这个函数', () => { if (fr) void jumpToFunction({ scriptId: fr.scriptId, lineNumber: fr.lineNumber, columnNumber: fr.columnNumber }, true).then((why) => { if (why) setStatus('定位：' + why); }); }));
    } else if (near) out.push(provLine('info', '其中 ' + quoteShort(p.text) + ' ' + near));
    else if (p.text.length >= 8) unknown++;
  }
  if (unknown) {
    const pointed = !!outermostHolder(c, a);
    out.push(provLine('info', labelled || parts.length > 1 ? '其余对不上的部分不在这次请求里，也不是脚本或页面 HTML 里写死的值：是调用时算出来的'
      : whatSp + '不在这次请求里，也不是脚本或页面 HTML 里写死的值：是调用时算出来的' + (a.local ? '' : pointed ? '（怎么算的，看下面调用栈里标着「' + whatSp + '在…」的那一行）' : '（是从更上面的调用一路传下来的，看下面的调用栈）')));
  }
  return { row: { k: what, v: s, m: s.length + ' 个字符' + bytesAsText(as) + (named ? ' · ' + named : '') }, formula: labelled ? parts.map((p) => p.label ?? quoteShort(p.text)).join(' + ') : null, notes };
}
/** 同上，一个参数单独写：「消息（变量 x，N 个字符） = … + …」一行、值、说明（不在参数框里的地方用） */
export async function explainCallValue(what: string, a: CallValue, as: string | undefined, atoms: Atom[], alive: () => boolean, c: CallRecordRow): Promise<HTMLElement[] | null> {
  const p = await explainCallParam(what, a, as, atoms, alive, c);
  if (!p) return null;
  const who = what.startsWith('参数') ? '（' : what === '变量 ' + a.name ? (a.frame > 0 ? '（往上第 ' + frameNo(c.frames, a.frame) + ' 帧，' : '（') : '（变量 ' + a.name + (a.frame > 0 ? '，往上第 ' + frameNo(c.frames, a.frame) + ' 帧' : '') + '，';
  if (a.h !== undefined) return [provLine('info', what + who + a.h.length / 2 + ' 个字节，下面是十六进制）：'), bodyBlock(a.h, { encoded: true })];
  const s = a.s ?? '';
  return [provLine('info', what + who + s.length + ' 个字符' + bytesAsText(as) + '）' + (p.formula ? ' = ' + p.formula : '：')), bodyBlock(s, { plain: true }), ...p.notes];
}
