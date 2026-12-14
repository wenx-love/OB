/**
 * 2026-12-07 用户（指令 B，docs/P47-RUISHU-NEXT-INSTRUCTION.md）：「瑞数」一节「导出这一轮」——把抓到的那一轮挑战导出成一个目录，
 * 给 iv8 复放（python main.py --round <目录>）。只导出已经抓到的那一轮，不发请求。
 * 四件必须同一轮：同一份挑战页响应（返回 412 的文档），和它响应体里 r='m' 的外链（按文档的 loaderId 配对，地址也要对上），跨轮不拼。
 * r='m' 从响应体取，不从 DOM 取：瑞数在解析时就把这些标签删了。
 *
 * 用户定的格式（2026-12-07，iv8 那边已经按它改好）：
 *   - 文件固定：seed.html / seed.header / challenge.js / round.json，外加 round.secret.json（界面标「含凭据」）；
 *   - round.json：url、capturedAt、userAgent、status、challengeJs、entry、seedCookies:[{ name, valueChars, valueSha256, source }]（没有 value）、
 *     bundle:{ file, bytes, sha256 }、seedHtml:{ file, bytes, sha256 }、ts:{ nsd, cdChars, cdSha256 }、metas:[{ id, chars, rm }]；
 *   - round.secret.json：{ seedCookies:[{ name, value }] }；
 *   - seed.header 也脱敏：Set-Cookie 的值打码成 <redacted chars=N sha256=HEX>，只留名字、长度、sha256，别的照抄。
 * 字节数、sha256 按写到盘上的 UTF-8 算。entry 用 iv8 同一个正则在整份 seed.html 上取（iv8 不读 round.json 的 entry，自己再取一次）。
 *
 * 2026-12-07 用户看了 ob-recover-cf 的审查后定的（「照这个做，不要再来问」）：
 *   - 中 1：没收到这次 412 的原始返回头（Set-Cookie 只在那里看得全）、正文没到（空的 seed.html）、四件有空的、外链和 HTML 不是同一个
 *     loaderId：都不导出，给原因；
 *   - 中 2：412 没有用 Set-Cookie 重发的种子（浏览器里已经有了），从这次请求实际带的 Cookie 补：只补缺的（412 发了同名的就绝不用请求里的）；
 *     seedCookies[].source = "response" | "request"；请求来的值同样只落 round.secret.json；响应和请求同名不同值：不导出、不猜；
 *     界面提示「种子取自请求，可能是陈旧值，复放可能失败」。补哪些：请求里 HttpOnly 的（只能是服务器发的）；页面脚本能写的
 *     （瑞数的 T Cookie，挑战 JS 会重新算）不算种子；
 *   - 用户的断言（双规则）：seed.header 每一行 Set-Cookie 的值槽都是 <redacted chars=N sha256=HEX>；seed.header、round.json、seed.html
 *     全文不出现 round.secret.json 里任何原值中 8 个字符以上的片段。导出前这里先按它查一遍：seed.header、round.json 不满足就不导出；
 *     seed.html 是原样的响应，改不了：出现了就把它也标「含凭据」。
 *
 * 2026-12-08 用户（cf 复核 bcffa89 第 1 条：412 发的同名 Set-Cookie 被浏览器拒收）：不阻断导出。
 *   - 被拒收的那个照样进 seedCookies，标 accepted:false；收下的、从请求补的标 accepted:true。语义钉死：accepted:false = 只作记录，不进复放种子
 *     （iv8 的 main.py 缺省当 true，false 直接跳过）。值仍只进 round.secret.json，那一项也带 accepted:false（main.py 在那里也按它跳过）；
 *   - round.json 顶层加 warnings：哪个名字被拒、浏览器给的原因；
 *   - 412 发了同名的（收没收都算）就绝不用请求里那个：被拒的名字不再从请求补，请求带的值不一样也不阻断，写进 warnings；
 *   - 提示文字：「被浏览器拒收（<name>）：已记录，复放时不使用」。
 *
 * 2026-12-09 用户：五个文件改成人能看懂的名字；同日的两段导出那张卡又换成 round-target.ts 的 ROUND_FILE 那一套：
 *   seed.html → 412.html、seed.header → 412.headers.txt、challenge.js → 001_<真名>.js、round.json、round.secret.json，另加 说明.md。
 *   上面和下面注释里的旧名字指的是同一个文件；界面上的提示都用新名字。
 *
 * 2026-12-09 用户（两段导出那张卡）：「把两段整合成一轮，插件只负责抓 + 落盘」。
 *   - 第 2 段：412 之后同一个框架里接着来的那次加载（200.html、200.headers.txt、它加载的脚本 002_… 起，按加载顺序编号）；
 *   - round.json 变索引，旧字段照留：stage1 { html, header, scripts }、stage2 { state, html, header, scripts … }、
 *     status { stage1: 412, stage2: 200 }（原来的数字 status 就是现在的 status.stage1）、observedRequests（第 2 段看到的请求，只有名字）、reproContract: 3；
 *   - 硬约束：两段必须是同一次页面打开（cdp-client 认：412 之后同一个框架的下一次加载，是这一页自己发起的、没有用户手势、一分钟内），跨次不拼；
 *     凭据只在 round.secret.json，412.headers.txt、200.headers.txt、round.json、200.html、说明.md 都不许出现原值（8 字符片段）；
 *     第 2 段脚本最多 20 个、合起来 20 MB，多的不导出、说明.md 写明；200.html 只存文档的 HTML；
 *     抓不到第 2 段时只导第 1 段，stage2 写 state: "missing" 和原因
 */
import { parseCode } from './parser.js';
import { ROUND_FILE as F, scriptFileName, STAGE2_MAX_SCRIPTS, STAGE2_MAX_BYTES, STAGE2_WINDOW_MS, STAGE2_CAP_COUNT, STAGE2_CAP_BYTES } from './round-target.js';
import { parseSetCookie, setCookieAttrs, isDeletion, defaultPath, type SetCookie } from './set-cookie.js';
import { lastEntryCall } from './challenge-page.js';
export { parseSetCookie } from './set-cookie.js';

/** 挑战页那次返回的元数据（cdp-client 在返回 412 的文档上记下）。值只在面板内存里，导出时写进 round.secret.json */
export interface ChallengeRoundMeta {
  /** 这次加载文档的 loaderId（它加载的脚本带同一个） */
  loaderId: string | null;
  /** CDP 的 response.protocol：http/1.1、h2、h3…… */
  protocol: string;
  statusText: string;
  /** HTTP/1.1 的原始返回头（含状态行，Network.responseReceivedExtraInfo 的 headersText）；h2、h3 没有 */
  headersText: string | null;
  /** 返回头，一行一个（多个 Set-Cookie 拆开） */
  headers: [string, string][];
  /** 这次返回用 Set-Cookie 发的 Cookie（名字、值、名字值之后的属性）；没有「=」的名字是空的。浏览器拒收的不在这里（见 blockedSetCookies） */
  setCookies: SetCookie[];
  /** 浏览器拒收的 Set-Cookie（responseReceivedExtraInfo.blockedCookies）：名字和原因；不算种子 */
  blockedSetCookies?: { name: string; reasons: string[] }[];
  /** 收到了这次返回的原始返回头（responseReceivedExtraInfo）。没收到时 Set-Cookie 可能不全：不导出 */
  extraInfo: boolean;
  /** 请求挑战页时实际带上的 Cookie（requestWillBeSentExtraInfo 的 associatedCookies 里没被拦下的）；没收到为 null：不导出 */
  requestCookies: { name: string; value: string; httpOnly: boolean }[] | null;
  /** 请求挑战页时的 User-Agent 请求头 */
  userAgent: string | null;
  /** 收到返回的时间（毫秒） */
  capturedAt: number;
}

export interface RoundSeed { url: string; status: number; html: string; truncated?: boolean; meta?: ChallengeRoundMeta | null }
export interface RoundBundle { url: string; loaderId?: string | null; source: string; truncated?: boolean }

/**
 * 第 2 段看到的一个请求，只有名字，不记值（2026-12-09 用户）。path 是地址的路径（「;」带的路径参数去掉：里面可能是会话号）；
 * paramNames：查询参数的名字；headerNames：请求头的名字（页面设的和浏览器加的，Cookie 不在里面）；bodyNames：正文是表单或 JSON 对象时，字段的名字
 */
export interface ObservedRequest { method: string; type: string; host: string; path: string; paramNames: string[]; headerNames: string[]; bodyNames?: string[] }
/** 第 2 段加载的一个外链脚本：order 是请求发出的先后；dropped：没抓（超过上限、加载失败……）的原因；pending：导出时还没加载完 */
export interface Stage2Script { order: number; url: string; source?: string; truncated?: boolean; dropped?: string; pending?: boolean }
/**
 * 第 2 段：cdp-client 在 412 之后同一个框架里的下一次加载上抓到的（面板按 412 的 loaderId 存，导出时交给 buildRound）。
 * linked：这次加载是 412 那一页自己发起的（发起方不是 other、没有用户手势、412 返回后一分钟内）；不是时 why 写为什么
 */
export interface RoundStage2 {
  /** 412 文档的 loaderId */
  from: string;
  loaderId: string;
  url: string;
  linked: boolean;
  why?: string;
  initiatorType: string;
  requestedAt: number;
  /** 文档到了（返回头）才有；html 在正文收完、是 HTML 时才有；url：返回到的地址（经过重定向时是最后那一个，上面的 url 是一开始请求的） */
  doc?: { status: number; mimeType: string; html?: string; truncated?: boolean; meta?: ChallengeRoundMeta | null; why?: string; url?: string };
  scripts: Stage2Script[];
  requests: ObservedRequest[];
}

export type SeedSource = 'response' | 'request';
/** 一个 Cookie 的记号：名字、长度、sha256，没有值 */
export interface CookieMark { name: string; valueChars: number; valueSha256: string; httpOnly?: boolean }
/** round.json 里的一个脚本 */
export interface RoundScript { file: string; url: string; bytes: number; sha256: string }
export type RoundStage2Json =
  | { state: 'ok'; url: string; html: typeof F.html2; header: typeof F.header2; scripts: RoundScript[];
      /** 没导出的脚本和原因；truncated：有超过上限（20 个、20 MB）没导出的 */
      dropped: { url: string; why: string }[]; truncated: boolean;
      /** 200 用 Set-Cookie 发的；newCookies：200 的请求比 412 的请求多带的（或换了值的）、种子之外的 Cookie（挑战脚本写的那种） */
      setCookies: CookieMark[]; newCookies: CookieMark[] }
  | { state: 'missing'; why: string };
export interface RoundJson {
  url: string;
  capturedAt: string;
  userAgent: string;
  /** 2026-12-09 用户：两段的状态码（原来是数字 412，就是现在的 stage1）；第 2 段缺了时 stage2 是 null */
  status: { stage1: number; stage2: number | null };
  challengeJs: string;
  entry: string | null;
  /** accepted:false = 浏览器拒收了这个 Set-Cookie：只作记录，不进复放种子（2026-12-08 用户） */
  seedCookies: { name: string; valueChars: number; valueSha256: string; source: SeedSource; accepted: boolean }[];
  bundle: { file: string; bytes: number; sha256: string };
  seedHtml: { file: typeof F.html; bytes: number; sha256: string };
  ts: { nsd: number; cdChars: number; cdSha256: string };
  metas: { id: string; chars: number; rm: boolean }[];
  /** 导出照常、但复放要知道的事。现在只有一种：412 发的 Set-Cookie 被浏览器拒收（名字、浏览器给的原因）；没有就是空数组 */
  warnings: RoundWarning[];
  /** 2026-12-09 用户（两段导出）：索引 */
  stage1: { html: typeof F.html; header: typeof F.header; scripts: RoundScript[] };
  stage2: RoundStage2Json;
  observedRequests: ObservedRequest[];
  reproContract: 3;
}
export interface RoundWarning { kind: 'set-cookie-rejected'; name: string; reasons: string[]; text: string }

/** secret：含凭据（round.secret.json；种子值也出现在 seed.html 里时还有它） */
export interface RoundFile { name: string; text: string; bytes: number; sha256: string; secret?: boolean }
/** dir：建议的目录名 <host>-<时间>；notes：导出时要告诉用户的（不妨碍导出） */
export interface RoundExport { dir: string; files: RoundFile[]; json: RoundJson; notes: string[] }
export type RoundResult = { ok: true; round: RoundExport } | { ok: false; why: string };

/**
 * iv8（D:\AI-TEST\main.py）取入口函数的正则，在整份 seed.html 上取，注释也算。它跑在 Python 里：\s 换成 Python 的空白字符
 * （JS 的 \s 多一个 \uFEFF、少 \x1c-\x1f 和 \x85），取到的和 iv8 一样
 */
const PY_WS = '[\\t\\n\\v\\f\\r\\x1c-\\x1f \\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000]';
export const IV8_ENTRY_RE = new RegExp(`<script[^>]*r=['"]m['"][^>]*>${PY_WS}*(_\\$[A-Za-z0-9_]+)${PY_WS}*\\(${PY_WS}*\\)${PY_WS}*;`);

const enc = new TextEncoder();
export const utf8Bytes = (s: string): number => enc.encode(s).length;
export async function sha256Hex(s: string): Promise<string> {
  const d = await crypto.subtle.digest('SHA-256', enc.encode(s));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

// ── 响应体按浏览器的规矩读（cf 审查低 8、低 9） ──

/** HTML 的空白（换行已经统一成 \n） */
const HTML_WS = /[\t\n\f ]/;
/** 内容原样当文字、里面的「<」不算标签的元素（脚本开着时 noscript 也是） */
const RAW_TEXT = new Set(['script', 'style', 'xmp', 'iframe', 'noembed', 'noframes', 'noscript', 'textarea', 'title']);
const NAMED_REFS: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0' };
/** 不带分号也认的旧式命名引用（这几个里 apos 不是） */
const LEGACY_REFS = new Set(['amp', 'lt', 'gt', 'quot', 'nbsp']);
/** 数字引用落在 0x80–0x9F 的，按 windows-1252 换（HTML 规范的表；不在表里的照原样） */
const C1_REMAP: Record<number, number> = {
  0x80: 0x20ac, 0x82: 0x201a, 0x83: 0x0192, 0x84: 0x201e, 0x85: 0x2026, 0x86: 0x2020, 0x87: 0x2021, 0x88: 0x02c6, 0x89: 0x2030, 0x8a: 0x0160,
  0x8b: 0x2039, 0x8c: 0x0152, 0x8e: 0x017d, 0x91: 0x2018, 0x92: 0x2019, 0x93: 0x201c, 0x94: 0x201d, 0x95: 0x2022, 0x96: 0x2013, 0x97: 0x2014,
  0x98: 0x02dc, 0x99: 0x2122, 0x9a: 0x0161, 0x9b: 0x203a, 0x9c: 0x0153, 0x9e: 0x017e, 0x9f: 0x0178,
};

/**
 * 属性值里的字符引用按浏览器还原。数字引用：带不带分号都认；0、超出 0x10FFFF、代理区换成 U+FFFD（原来 String.fromCodePoint 直接抛错，
 * 导出没反应——cf 低 9）。命名引用只认 amp、lt、gt、quot、apos、nbsp；旧式的不带分号也认，但后面紧跟字母数字或「=」时照原样（属性值里的规矩）。
 * 别的命名引用照原样（瑞数的 meta 里没有）
 */
export function decodeAttr(s: string): string {
  return s.replace(/&(?:#[xX]([0-9a-fA-F]+);?|#([0-9]+);?|([a-zA-Z][a-zA-Z0-9]*)(;?))/g, (m: string, hex: string | undefined, dec: string | undefined, name: string | undefined, semi: string, at: number, str: string) => {
    if (hex !== undefined || dec !== undefined) {
      let cp = hex !== undefined ? parseInt(hex, 16) : parseInt(dec!, 10);
      if (!Number.isFinite(cp) || cp === 0 || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) return '\ufffd';
      cp = C1_REMAP[cp] ?? cp;
      return String.fromCodePoint(cp);
    }
    if (semi && NAMED_REFS[name!] !== undefined) return NAMED_REFS[name!];
    if (!semi && LEGACY_REFS.has(name!) && str[at + m.length] !== '=') return NAMED_REFS[name!];
    return m;
  });
}

export interface HtmlTag { name: string; attrs: Record<string, string>; text?: string }

/**
 * 响应体里的开始标签（按出现的先后），像浏览器那样跳过注释、script / style 这类原样文本里的内容；script 带上它的内容。
 * 注释按 HTML 规范收尾：「<!-->」「<!--->」到此为止，否则到第一个「-->」或「--!>」，都没有就到结尾
 * （cf 低 8：原来只认「-->」，<!--> 后面的 r='m' 外链会被当成注释吞掉，绕过「多于一个 r='m' 不导出」）。
 * 属性按规范的属性状态读（引号里的「>」不算收尾），值里的字符引用还原；同名属性取第一个（浏览器也是）
 */
export function htmlTags(input: string): HtmlTag[] {
  const html = input.replace(/\r\n?/g, '\n');
  const n = html.length;
  const out: HtmlTag[] = [];
  let i = 0;
  while (i < n) {
    const lt = html.indexOf('<', i);
    if (lt < 0) break;
    const c1 = html[lt + 1] ?? '';
    if (html.startsWith('<!--', lt)) {
      const a = lt + 4;
      if (html[a] === '>') { i = a + 1; continue; }
      if (html.startsWith('->', a)) { i = a + 2; continue; }
      const e1 = html.indexOf('-->', a), e2 = html.indexOf('--!>', a);
      if (e1 < 0 && e2 < 0) break;
      i = e2 < 0 || (e1 >= 0 && e1 < e2) ? e1 + 3 : e2 + 4;
      continue;
    }
    // <!DOCTYPE …>、<![CDATA[…]]>、<?…>（浏览器当假注释）和结束标签：到下一个「>」
    if (c1 === '!' || c1 === '?' || c1 === '/') {
      const gt = html.indexOf('>', lt + 2);
      if (gt < 0) break;
      i = gt + 1;
      continue;
    }
    if (!/[A-Za-z]/.test(c1)) { i = lt + 1; continue; }
    let j = lt + 1;
    while (j < n && !HTML_WS.test(html[j]) && html[j] !== '/' && html[j] !== '>') j++;
    const name = html.slice(lt + 1, j).toLowerCase();
    const attrs: Record<string, string> = {};
    for (;;) {
      while (j < n && (HTML_WS.test(html[j]) || html[j] === '/')) j++;
      if (j >= n || html[j] === '>') break;
      let k = j + 1;
      while (k < n && !HTML_WS.test(html[k]) && html[k] !== '/' && html[k] !== '>' && html[k] !== '=') k++;
      const an = html.slice(j, k).toLowerCase();
      j = k;
      while (j < n && HTML_WS.test(html[j])) j++;
      let av = '';
      if (html[j] === '=') {
        j++;
        while (j < n && HTML_WS.test(html[j])) j++;
        const q = html[j];
        if (q === '"' || q === "'") {
          const e = html.indexOf(q, j + 1);
          av = html.slice(j + 1, e < 0 ? n : e);
          j = e < 0 ? n : e + 1;
        } else {
          let e = j;
          while (e < n && !HTML_WS.test(html[e]) && html[e] !== '>') e++;
          av = html.slice(j, e);
          j = e;
        }
      }
      if (!(an in attrs)) attrs[an] = decodeAttr(av);
    }
    // 标签没收尾就到了结尾：浏览器丢掉它
    if (j >= n) break;
    j++;
    const tag: HtmlTag = { name, attrs };
    out.push(tag);
    if (name === 'plaintext') break;
    if (RAW_TEXT.has(name)) {
      const re = new RegExp('</' + name + '(?=[\\t\\n\\f />])', 'gi');
      re.lastIndex = j;
      const m = re.exec(html);
      if (name === 'script') tag.text = html.slice(j, m ? m.index : n);
      if (!m) break;
      const gt = html.indexOf('>', m.index);
      i = gt < 0 ? n : gt + 1;
      continue;
    }
    i = j;
  }
  return out;
}

/**
 * 响应体里 r='m' 的外链脚本（按文档的基准地址补全，去重；注释、原样文本里的不算：浏览器不执行它们，例如 IE 的条件注释）。
 * 基准地址按 HTML 规范：第一个带 href 的 <base>（按页面地址补全），没有就是页面地址。浏览器准备脚本时才补全 src，
 * 所以只管它后面的脚本（cf 新发现 11：原来不看 <base href>）
 */
export function rmScriptSrcs(html: string, base: string): string[] {
  const out: string[] = [];
  let docBase = base;
  let based = false;
  for (const t of htmlTags(html)) {
    if (t.name === 'base' && !based && t.attrs.href !== undefined) {
      based = true;
      try { docBase = new URL(t.attrs.href.trim(), base).href; } catch { /* <base href> 补不全：用页面地址 */ }
      continue;
    }
    if (t.name !== 'script' || t.attrs.r !== 'm' || !t.attrs.src) continue;
    let url = t.attrs.src.trim();
    try { url = new URL(url, docBase).href; } catch { /* 地址不完整：照原样 */ }
    if (!out.includes(url)) out.push(url);
  }
  return out;
}

/** 去掉地址里的 #片段（请求不带它，CDP 的 request.url 也没有） */
const noHash = (u: string): string => { const i = u.indexOf('#'); return i < 0 ? u : u.slice(0, i); };

/**
 * JS 字符串字面量里的转义还原（语法树解析不了的脚本才用：取 $_ts.cd 的值）。八进制按 V8 非严格模式：
 * 0–3 开头最多三位，4–7 开头最多两位（cf 低 10：原来不看首位，\400 还原成一个字符，V8 是「 0」两个）；\8、\9 就是 8、9
 */
export function decodeJsString(raw: string): string {
  const simple: Record<string, string> = { n: '\n', r: '\r', t: '\t', b: '\b', f: '\f', v: '\v' };
  return raw.replace(/\\(?:u\{([0-9a-fA-F]+)\}|u([0-9a-fA-F]{4})|x([0-9a-fA-F]{2})|([0-3][0-7]{0,2}|[4-7][0-7]?)|(\r\n|[\s\S]))/g, (_m, cp, u4, x2, oct, c) => {
    if (cp) { const v = parseInt(cp, 16); return v <= 0x10ffff ? String.fromCodePoint(v) : '\ufffd'; }
    if (u4) return String.fromCharCode(parseInt(u4, 16));
    if (x2) return String.fromCharCode(parseInt(x2, 16));
    if (oct) return String.fromCharCode(parseInt(oct, 8));
    if (c === '\r\n' || c === '\n' || c === '\r' || c === '\u2028' || c === '\u2029') return '';
    return simple[c] ?? c;
  });
}

/** 浏览器会执行的脚本类型（type 不写、空的、module、JS 的 MIME 类型） */
const JS_TYPES = /^(module|(application|text)\/(x-)?(ecma|java)script|text\/javascript1\.[0-5]|text\/(jscript|livescript))$/i;

/** 用语法树取 $_ts.nsd = 数、$_ts.cd = 字符串（注释、别的字符串里的不算；字符串的值按 JS 规则还原）。解析不了返回 false */
function tsByAst(code: string, module: boolean, nsds: Set<number>, cds: Set<string>): boolean {
  let ast: any;
  try { ast = parseCode(code, { sourceType: module ? 'module' : 'script', errorRecovery: true }); } catch { return false; }
  const skip = new Set(['loc', 'start', 'end', 'extra', 'leadingComments', 'trailingComments', 'innerComments', 'comments', 'tokens', 'errors']);
  const keyOf = (m: any): string | null => !m.computed && m.property?.type === 'Identifier' ? m.property.name : m.computed && m.property?.type === 'StringLiteral' ? m.property.value : null;
  // $_ts，或者全局对象上的 $_ts：window.$_ts、self.$_ts、globalThis.$_ts、window['$_ts']（cf 新发现 10：原来只认 $_ts 这个名字）
  const isTs = (o: any): boolean => (o?.type === 'Identifier' && o.name === '$_ts')
    || (o?.type === 'MemberExpression' && o.object?.type === 'Identifier' && ['window', 'self', 'globalThis', 'top', 'parent'].includes(o.object.name) && keyOf(o) === '$_ts');
  // 字符串常量：字面量、字面量用 + 拼起来的、没有插值的模板字符串。a+b+c 是往左嵌套的，沿左边循环展开（拼得再长也不递归）
  const constString = (n: any): string | null => {
    const parts: any[] = [];
    let x = n;
    while (x?.type === 'BinaryExpression' && x.operator === '+') { parts.push(x.right); x = x.left; }
    parts.push(x);
    let out = '';
    for (let i = parts.length - 1; i >= 0; i--) {
      const p = parts[i];
      const s = p?.type === 'StringLiteral' ? p.value
        : p?.type === 'TemplateLiteral' && p.expressions.length === 0 ? (p.quasis[0]?.value?.cooked ?? null)
        : p?.type === 'BinaryExpression' && p.operator === '+' ? constString(p)
        : null;
      if (s === null || s === undefined) return null;
      out += s;
    }
    return out;
  };
  // 用显式的栈走语法树：嵌套再深（长长的 a+b+c…）也不爆调用栈（Babel 能解析出来的，这里都走得完）
  const stack: any[] = [ast.program];
  while (stack.length) {
    const node = stack.pop();
    if (!node || typeof node !== 'object') continue;
    if (Array.isArray(node)) { for (let i = node.length - 1; i >= 0; i--) stack.push(node[i]); continue; }
    if (node.type === 'AssignmentExpression' && node.operator === '=' && node.left?.type === 'MemberExpression' && isTs(node.left.object)) {
      const key = keyOf(node.left);
      const r = node.right;
      if (key === 'nsd') {
        const v = r?.type === 'NumericLiteral' ? r.value : r?.type === 'UnaryExpression' && r.operator === '-' && r.argument?.type === 'NumericLiteral' ? -r.argument.value : null;
        if (v !== null) nsds.add(v);
      } else if (key === 'cd') { const s = constString(r); if (s !== null) cds.add(s); }
    }
    for (const k of Object.keys(node)) if (!skip.has(k)) stack.push(node[k]);
  }
  return true;
}

/**
 * 内联脚本给 $_ts.nsd、$_ts.cd 赋的值；几处赋了不同的值时给出原因。按语法树取：JS 注释里留着的一份旧赋值不算
 * （cf 低 13：原来按正则扫，注释里的也算进来，报「赋了 2 个不同的值」）；解析不了的脚本照原来按正则扫
 */
export function tsValues(html: string): { nsd: number | null; cd: string | null; conflict: string | null } {
  const nsds = new Set<number>();
  const cds = new Set<string>();
  for (const t of htmlTags(html)) {
    if (t.name !== 'script' || t.attrs.src !== undefined || t.text === undefined) continue;
    const type = (t.attrs.type ?? '').trim();
    if (type && !JS_TYPES.test(type)) continue;
    if (tsByAst(t.text, type.toLowerCase() === 'module', nsds, cds)) continue;
    for (const x of t.text.matchAll(/\$_ts\.nsd\s*=\s*(-?\d+)/g)) nsds.add(Number(x[1]));
    for (const x of t.text.matchAll(/\$_ts\.cd\s*=\s*(["'])((?:\\[\s\S]|(?!\1)[^\\])*)\1/g)) cds.add(decodeJsString(x[2]));
  }
  const conflict = nsds.size > 1 ? '$_ts.nsd 赋了 ' + nsds.size + ' 个不同的值' : cds.size > 1 ? '$_ts.cd 赋了 ' + cds.size + ' 个不同的值' : null;
  return { nsd: nsds.size ? [...nsds][0] : null, cd: cds.size ? [...cds][0] : null, conflict };
}

/** 响应体里 r='m' 的 meta（按出现的先后；注释、脚本里的不算）：id、content 的长度（字符引用按浏览器还原之后） */
export function rmMetas(html: string): { id: string; chars: number; rm: boolean }[] {
  return htmlTags(html).filter((t) => t.name === 'meta' && t.attrs.r === 'm' && t.attrs.content !== undefined)
    .map((t) => ({ id: t.attrs.id ?? '', chars: t.attrs.content.length, rm: true }));
}

const protocolLabel = (p: string): string => {
  const x = p.toLowerCase();
  if (x === 'http/1.0') return 'HTTP/1.0';
  if (x === 'h2' || x === 'http/2' || x === 'http/2.0') return 'HTTP/2';
  if (x.startsWith('h3') || x === 'quic' || x === 'http/3') return 'HTTP/3';
  return 'HTTP/1.1';
};

/** 打码的记号：只留长度和 sha256 */
export async function redactMark(v: string): Promise<string> {
  return '<redacted chars=' + v.length + ' sha256=' + await sha256Hex(v) + '>';
}

/**
 * seed.header：有原始返回头（HTTP/1.1）照抄，没有的（h2、h3）按状态和返回头写出来；Set-Cookie 的值打码。
 * 没有「=」的 Set-Cookie（名字是空的，整段是值）写成「Set-Cookie: =<redacted …>」：语义不变（RFC 6265bis），值槽照样是记号
 * （cf 低 3：原来这种行原样留着，值漏在 seed.header 里）。
 * 打码之后别处要是还有这些原值（例如别的头里抄了一份），也换成同样的记号；hide：另外要藏的值（从请求补的种子）。
 * 先换成占位再换成记号：原值恰好是记号里的一段（比如就叫 redacted）时，不会把记号拆坏
 */
export async function seedHeaderText(status: number, meta: Pick<ChallengeRoundMeta, 'headersText' | 'headers' | 'protocol' | 'statusText'>, hide: string[] = []): Promise<string> {
  const raw = meta.headersText && /^HTTP\/\d/.test(meta.headersText) ? meta.headersText
    : protocolLabel(meta.protocol) + ' ' + status + (meta.statusText ? ' ' + meta.statusText : '') + '\r\n' + meta.headers.map(([k, v]) => k + ': ' + v + '\r\n').join('') + '\r\n';
  const vals: string[] = [];
  const index = new Map<string, number>();
  const hold = (v: string): string => {
    let k = index.get(v);
    if (k === undefined) { k = vals.length; index.set(v, k); vals.push(v); }
    return '\u0000' + k + '\u0000';
  };
  const lines = raw.split(/(\r?\n)/);
  for (let i = 0; i < lines.length; i += 2) {
    const m = /^set-cookie\s*:\s*(.*)$/i.exec(lines[i]);
    if (!m) continue;
    const c = parseSetCookie(m[1]);
    // 名字和值都是空的（「Set-Cookie: ; Path=/」「=;」、空的）：浏览器整条忽略。照样写成「=<记号>」，值槽过用户的断言（cf 新发现 7：原来原样留着，按没打码拒）
    if (!c) { const semi = m[1].indexOf(';'); lines[i] = 'Set-Cookie: =' + hold('') + (semi < 0 ? '' : m[1].slice(semi)); continue; }
    lines[i] = 'Set-Cookie: ' + c.name + '=' + hold(c.value) + c.rest;
  }
  for (const v of hide) if (v) hold(v);
  let text = lines.join('');
  for (const v of [...vals].sort((a, b) => b.length - a.length)) if (v.length >= 8) text = text.split(v).join(hold(v));
  const marks = await Promise.all(vals.map(redactMark));
  return text.replace(/\u0000(\d+)\u0000/g, (_m, k: string) => marks[Number(k)]);
}

/** 用户断言的第一条：Set-Cookie 行的值槽（冒号后到第一个分号是 pair，pair 里第一个「=」之后）必须正好是这个记号 */
export const REDACTED_SLOT = /^<redacted chars=\d+ sha256=[0-9a-f]{64}>$/;
export function setCookieSlots(header: string): { name: string; ok: boolean }[] {
  return header.split(/\r?\n/).filter((l) => /^set-cookie\s*:/i.test(l)).map((line) => {
    const v = line.slice(line.indexOf(':') + 1).trim();
    const semi = v.indexOf(';');
    const pair = semi < 0 ? v : v.slice(0, semi);
    const eq = pair.indexOf('=');
    return { name: eq < 0 ? '' : pair.slice(0, eq), ok: eq >= 0 && REDACTED_SLOT.test(pair.slice(eq + 1).trim()) };
  });
}

/** 用户断言的第二条：text 里出现了 v 的某一段（min 个字符以上）没有。查每个长 min 的窗口就够：更长的片段一定含着一个 */
export function hasFragment(text: string, v: string, min = 8): boolean {
  return hasAnyFragment(text, fragmentWindows([v], min), min);
}

/** 这些原值所有长 min 的窗口 */
export function fragmentWindows(vals: string[], min = 8): Set<string> {
  const set = new Set<string>();
  for (const v of vals) for (let i = 0; i + min <= v.length; i++) set.add(v.slice(i, i + min));
  return set;
}

/**
 * text 里有没有 windows 里的某一段。text 只扫一遍、每个位置查一次集合
 * （cf 新发现 4：原来每个窗口在全文里 includes 一次，480 KB 的 seed.html、10 个 4000 字符的种子要 10 秒，在面板主线程上）
 */
export function hasAnyFragment(text: string, windows: Set<string>, min = 8): boolean {
  if (!windows.size) return false;
  for (let i = 0; i + min <= text.length; i++) if (windows.has(text.slice(i, i + min))) return true;
  return false;
}

const pad = (n: number, w = 2): string => String(n).padStart(w, '0');
/** 目录名：<host>-<本地时间 YYYYMMDD-HHMMSS>（端口里的冒号换成下划线） */
export function roundDirName(url: string, at: number): string {
  let host = 'page';
  try { host = new URL(url).host.replace(/:/g, '_'); } catch { /* 地址不完整 */ }
  const d = new Date(at);
  return host + '-' + d.getFullYear() + pad(d.getMonth() + 1) + pad(d.getDate()) + '-' + pad(d.getHours()) + pad(d.getMinutes()) + pad(d.getSeconds());
}

/** 这次返回所有 Set-Cookie 的值：setCookies、原始返回头、返回头里的都算（导出前的核对按最全的来） */
function setCookieValues(meta: ChallengeRoundMeta): string[] {
  const raw = [
    ...(meta.headersText ?? '').split(/\r?\n/).map((l) => /^set-cookie\s*:\s*(.*)$/i.exec(l)?.[1]).filter((v): v is string => v !== undefined),
    ...meta.headers.filter(([k]) => k.toLowerCase() === 'set-cookie').map(([, v]) => v),
  ];
  return [...meta.setCookies.map((c) => c.value), ...raw.map((v) => parseSetCookie(v)?.value ?? '')].filter(Boolean);
}

/** accepted：false 是浏览器拒收的 Set-Cookie，只作记录，不进复放种子 */
interface Seed { name: string; value: string; source: SeedSource; accepted: boolean }
const RETRY = '：点「连接」之后刷新页面，等挑战页重新出现再导出';
const CLEAR_RETRY = '清掉这个站点的 Cookie 后刷新页面，等挑战页重新出现再导出';

/**
 * 412 返回头里名字是 name、被浏览器拒收的那几行。cdp-client 交来的 setCookies 是收下的（拒收的原行已去掉，同一行原文不会既收又拒），
 * 所以从返回头的 Set-Cookie 里按名字取，逐个抵掉收下的，剩下的就是拒收的
 */
function refusedSetCookiesOf(meta: ChallengeRoundMeta, name: string): SetCookie[] {
  const left = meta.setCookies.filter((c) => c.name === name).map((c) => c.value + '\u0000' + c.rest);
  const out: SetCookie[] = [];
  for (const [k, v] of meta.headers) {
    if (k.toLowerCase() !== 'set-cookie') continue;
    const c = parseSetCookie(v);
    if (!c || c.name !== name) continue;
    const i = left.indexOf(c.value + '\u0000' + c.rest);
    if (i >= 0) { left.splice(i, 1); continue; }
    out.push(c);
  }
  return out;
}

/**
 * 种子 Cookie（中 2）。412 用 Set-Cookie 发的：同名、同 Path、同 Domain 的后到的覆盖先到的（浏览器也是）；删 Cookie 的不算；
 * Path 或 Domain 不同的同名 Cookie 在浏览器里是两个，值不一样就不导出。没有名字、值是空的不放进种子（iv8 不收）。
 * 这次请求带的：412 发了同名的绝不用请求里的，值不一样不导出；412 没发的、HttpOnly 的补成种子（source "request"）
 * 2026-12-08 用户：412 发的被浏览器拒收的，照样进种子、标 accepted:false（只作记录，不进复放种子），写进 warnings；不阻断导出，
 * 也不从请求补同名的（请求带的值不一样也只写进 warnings）
 */
function seedCookiesOf(meta: ChallengeRoundMeta, url: string): { ok: true; list: Seed[]; notes: string[]; warnings: RoundWarning[] } | { ok: false; why: string } {
  const notes: string[] = [];
  const date = Date.parse(meta.headers.find(([k]) => k.toLowerCase() === 'date')?.[1] ?? '');
  const now = Number.isFinite(date) ? date : meta.capturedAt;
  const groups = new Map<string, Map<string, SetCookie>>();
  // 没写 Path（或者 Path 不以「/」开头）的用默认 Path（cf 新发现 8：S=v1 和 S=v2; Path=/ 在根目录的页面上是同一个 Cookie）
  const dp = defaultPath(url);
  for (const c of meta.setCookies) {
    const a = setCookieAttrs(c.rest);
    const key = (a.path ?? dp) + '|' + (a.domain ?? '');
    let g = groups.get(c.name);
    if (!g) groups.set(c.name, (g = new Map()));
    g.delete(key);
    g.set(key, c);
  }
  const list: Seed[] = [];
  const answered = new Map<string, string | null>();
  for (const [name, g] of groups) {
    const all = [...g.values()];
    if (!name) {
      answered.set(name, null);
      notes.push('412 用 Set-Cookie 发了没有名字的 Cookie（' + all.map((c) => c.value.length + ' 个字符').join('、') + '）：iv8 不收没有名字的，没放进种子；' + F.header + ' 里照样打了码');
      continue;
    }
    const live = all.filter((c) => !isDeletion(c, now));
    if (!live.length) { answered.set(name, null); notes.push('412 用 Set-Cookie 删掉了 ' + name + '（Max-Age=0 或者过期时间已过）：不算种子'); continue; }
    const vals = [...new Set(live.map((c) => c.value))];
    if (vals.length > 1) return { ok: false, why: '412 用 Set-Cookie 发了 ' + live.length + ' 个 ' + name + '（Path 或 Domain 不同，浏览器里是 ' + live.length + ' 个同名的 Cookie），值不一样：分不清 iv8 该用哪个，不导出' };
    answered.set(name, vals[0]);
    if (!vals[0]) { notes.push('412 用 Set-Cookie 把 ' + name + ' 设成了空值：iv8 不收空值，没放进种子'); continue; }
    list.push({ name, value: vals[0], source: 'response', accepted: true });
  }
  // 浏览器拒收的 Set-Cookie（cdp-client 已经从 setCookies 里去掉）：照样记下，accepted:false，复放时不使用；写进 warnings（2026-12-08 用户）
  const warnings: RoundWarning[] = [];
  const refused = new Map<string, RoundWarning>();
  const blockedByName = new Map<string, string[]>();
  for (const b of meta.blockedSetCookies ?? []) {
    const r = blockedByName.get(b.name) ?? [];
    for (const x of b.reasons) if (!r.includes(x)) r.push(x);
    blockedByName.set(b.name, r);
  }
  for (const [name, reasons] of blockedByName) {
    const why = reasons.length ? '（浏览器给的原因：' + reasons.join('、') + '）' : '';
    const w: RoundWarning = { kind: 'set-cookie-rejected', name, reasons, text: '412 用 Set-Cookie 发的 ' + (name || '没有名字的 Cookie') + ' 被浏览器拒收' + why + '：已记录，复放时不使用' };
    warnings.push(w);
    if (!name) { notes.push('被浏览器拒收（没有名字的 Cookie）：已记录，复放时不使用' + why + '；iv8 不收没有名字的，没放进 seedCookies'); continue; }
    refused.set(name, w);
    let extra = '';
    if (answered.has(name)) extra = '；同名的另一个 ' + name + ' 浏览器收下了，种子用的是收下的那个';
    else {
      const live = refusedSetCookiesOf(meta, name).filter((c) => !isDeletion(c, now));
      const vals = [...new Set(live.map((c) => c.value))];
      if (!live.length) extra = '；它是删 Cookie 的（或者返回头里没有这一行），没有值可记';
      else if (vals.length > 1) extra = '；它发了 ' + vals.length + ' 个不同的值，分不清记哪个，没放进 seedCookies';
      else if (!vals[0]) extra = '；值是空的，没放进 seedCookies';
      else list.push({ name, value: vals[0], source: 'response', accepted: false });
    }
    w.text += extra;
    notes.push('被浏览器拒收（' + name + '）：已记录，复放时不使用' + why + extra);
  }
  const req = new Map<string, { value: string; httpOnly: boolean }[]>();
  for (const c of meta.requestCookies ?? []) {
    const l = req.get(c.name);
    if (l) l.push(c); else req.set(c.name, [c]);
  }
  /** 请求带的、412 没发、不是 HttpOnly 的：页面脚本也写得了，分不清是不是服务器发的，不当种子，只列名字（cf 新发现 6） */
  const plain: string[] = [];
  for (const [name, l] of req) {
    if (answered.has(name)) {
      const v = answered.get(name);
      if (v !== null && v !== undefined && l.some((c) => c.value !== v)) return { ok: false, why: '412 用 Set-Cookie 发的 ' + name + ' 和这次请求带的 ' + name + ' 值不一样：分不清 iv8 该用哪个，不导出。' + CLEAR_RETRY };
      continue;
    }
    // 412 发了同名的、被浏览器拒收：也算发了，绝不用请求里那个；值不一样不阻断导出，写进 warnings（2026-12-08 用户）
    const w = refused.get(name);
    if (w) {
      const v = list.find((s) => s.name === name && !s.accepted)?.value;
      if (l.some((c) => c.value !== v)) {
        const t = '；这次请求带的 ' + name + ' 是另一个值，也没用（412 发了同名的就不用请求里的）';
        w.text += t;
        notes.push('这次请求带的 ' + name + ' 和 412 发的（被浏览器拒收的）不是同一个值：没用请求里的（412 发了同名的就不用请求里的）');
      }
      continue;
    }
    const ho = l.filter((c) => c.httpOnly);
    if (!ho.length) { if (name) plain.push(name); continue; }
    if (!name) { notes.push('这次请求带了没有名字的 HttpOnly Cookie：iv8 不收没有名字的，没放进种子'); continue; }
    const vals = [...new Set(ho.map((c) => c.value))];
    if (vals.length > 1) return { ok: false, why: '这次请求带了 ' + ho.length + ' 个 HttpOnly 的 ' + name + '（Path 或 Domain 不同），值不一样：分不清 iv8 该用哪个，不导出。' + CLEAR_RETRY };
    if (!vals[0]) { notes.push('这次请求带的 HttpOnly 的 ' + name + ' 是空值：iv8 不收空值，没放进种子'); continue; }
    list.push({ name, value: vals[0], source: 'request', accepted: true });
    notes.push('种子取自请求，可能是陈旧值，复放可能失败：' + name + '（412 没有用 Set-Cookie 重发，用的是这次请求带的值）');
  }
  if (plain.length) notes.push('这次请求还带了 ' + plain.length + ' 个不是 HttpOnly 的 Cookie：' + plain.join('、')
    + '。页面脚本也写得了这种 Cookie，分不清是不是服务器发的，没当种子；复放要用到服务器发的那种，得自己补');
  // 种子是空的：412 什么都没发、请求也没带 HttpOnly 的，照直说；不然是发了、带了但都当不了种子（删掉的、空值、没有名字的），上面每个都有一条（ob-recover-41）
  if (!list.length) {
    const sent = meta.setCookies.length > 0 || (meta.requestCookies ?? []).some((c) => c.httpOnly);
    notes.push(sent ? '种子 Cookie 是空的：412 用 Set-Cookie 发的、这次请求带的 HttpOnly Cookie 都不能当种子（原因见上面几条）'
      : '种子 Cookie 是空的：412 没有用 Set-Cookie 发，这次请求也没带 HttpOnly 的 Cookie');
  } else if (!list.some((c) => c.accepted)) notes.push('能用来复放的种子 Cookie 是空的：seedCookies 里只有被浏览器拒收的（accepted:false，只作记录）');
  return { ok: true, list, notes, warnings };
}

/** 页面的 HTML 的 MIME 类型 */
const HTML_MIME = /^(text\/html|application\/xhtml\+xml)$/i;

/** 第 2 段拼好的（文件还没算 sha256）；missing：缺了第 2 段的原因 */
type Stage2Built =
  | { missing: string }
  | { missing: null; url: string; html: string; meta: ChallengeRoundMeta;
      scripts: { file: string; url: string; source: string }[]; dropped: { url: string; why: string }[]; truncated: boolean;
      setCookies: { name: string; value: string }[]; newCookies: { name: string; value: string; httpOnly: boolean }[]; requests: ObservedRequest[] };

/**
 * 第 2 段能不能用（2026-12-09 用户的硬约束 1、2、5、6）：同一次页面打开、在这次加载里抓的、返回 200 的 HTML；不能用时给原因（只导第 1 段）。
 * 脚本按请求发出的先后编号（002 起），最多 20 个、合起来 20 MB（约束 4），多的、没抓到的、没加载完的列进 dropped
 */
function stage2Of(meta: ChallengeRoundMeta, seeds: Seed[], s: RoundStage2 | null | undefined): Stage2Built {
  if (!s) return { missing: '没抓到这次 412 之后接着的那次加载：页面还没自己重新打开，或者重新打开时调试器没连着。等页面自己重新打开、加载完再导出' };
  if (s.from !== meta.loaderId) return { missing: '抓到的第 2 段接在另一次 412 后面（loaderId 不同），不和这一次拼' };
  if (!s.linked) return { missing: s.why ?? '412 之后的那次加载不是这一页自己发起的，不算同一次页面打开' };
  const after = s.requestedAt - meta.capturedAt;
  if (after > STAGE2_WINDOW_MS) return { missing: '接着那次加载在 412 返回 ' + Math.round(after / 1000) + ' 秒之后才发出，不算同一次页面打开' };
  const d = s.doc;
  if (!d) return { missing: '接着那次加载（' + s.url + '）还没返回：等页面加载完再导出' };
  if (d.why) return { missing: d.why };
  if (d.status !== 200) return { missing: '接着那次加载返回 ' + d.status + (d.status === 412 ? '（又是挑战页，挑战没过）' : '') + '，不是 200' };
  if (!HTML_MIME.test(d.mimeType.trim())) return { missing: '接着那次加载返回的不是 HTML（' + (d.mimeType || '没有类型') + '）：' + F.html2 + ' 只存文档的 HTML' };
  if (d.html === undefined) return { missing: '200 的正文还没收完：等页面加载完再导出' };
  if (d.truncated) return { missing: '200 的 HTML 太长，只抓到前面一段，' + F.html2 + ' 会不完整' };
  if (!d.html.trim()) return { missing: '200 的正文是空的' };
  const m2 = d.meta;
  if (!m2 || !m2.extraInfo) return { missing: '没收到 200 的原始返回头（Set-Cookie 只在那里看得全），' + F.header2 + ' 打不全码' };
  // 脚本：按请求发出的先后；没抓到的、没加载完的、超过上限的列进 dropped
  const scripts: { file: string; url: string; source: string }[] = [];
  const dropped: { url: string; why: string }[] = [];
  let bytes = 0;
  let truncated = false;
  for (const x of [...s.scripts].sort((a, b) => a.order - b.order)) {
    const why = x.dropped ?? (x.pending ? '导出时还没加载完' : x.source === undefined ? '没抓到源码' : x.truncated ? '太长，只抓到前面一段' : !x.source.trim() ? '抓到的是空的' : null);
    if (why) { dropped.push({ url: x.url, why }); if (why === STAGE2_CAP_COUNT || why === STAGE2_CAP_BYTES) truncated = true; continue; }
    const b = utf8Bytes(x.source!);
    if (scripts.length >= STAGE2_MAX_SCRIPTS) { dropped.push({ url: x.url, why: STAGE2_CAP_COUNT }); truncated = true; continue; }
    if (bytes + b > STAGE2_MAX_BYTES) { dropped.push({ url: x.url, why: STAGE2_CAP_BYTES }); truncated = true; continue; }
    bytes += b;
    scripts.push({ file: scriptFileName(2 + scripts.length, x.url), url: x.url, source: x.source! });
  }
  // Cookie：200 用 Set-Cookie 发的（浏览器收下的），和 200 的请求比 412 的请求多带的（或换了值的）、种子之外的（挑战脚本写的那种）
  const setCookies = m2.setCookies.filter((c) => c.name && c.value).map((c) => ({ name: c.name, value: c.value }));
  const before = new Set((meta.requestCookies ?? []).map((c) => c.name + '\u0000' + c.value));
  const seedPairs = new Set(seeds.map((c) => c.name + '\u0000' + c.value));
  const newCookies = (m2.requestCookies ?? []).filter((c) => c.name && c.value && !before.has(c.name + '\u0000' + c.value) && !seedPairs.has(c.name + '\u0000' + c.value))
    .map((c) => ({ name: c.name, value: c.value, httpOnly: c.httpOnly }));
  // 地址写返回 200 的那一个（经过重定向时是最后那一个：ec.chng.com.cn 的 / → 302 → /channel/home/）
  return { missing: null, url: d.url || s.url, html: d.html, meta: m2, scripts, dropped, truncated, setCookies, newCookies, requests: s.requests.map(cleanRequest) };
}

/** 只留名字（防后台交来多余的字段）；路径里「;」带的路径参数去掉（;jsessionid=… 这种是值） */
function cleanRequest(r: ObservedRequest): ObservedRequest {
  return {
    method: String(r.method), type: String(r.type), host: String(r.host), path: String(r.path).replace(/;[^/]*/g, ''),
    paramNames: (r.paramNames ?? []).map(String), headerNames: (r.headerNames ?? []).map(String), ...(r.bodyNames?.length ? { bodyNames: r.bodyNames.map(String) } : {}),
  };
}

/** 说明.md：给人看的，没有 Cookie 原值（导出前和别的文件一样查一遍） */
function readmeText(json: RoundJson, files: RoundFile[], notes: string[], droppedRequests: number): string {
  const L: string[] = [];
  let host = json.url;
  try { host = new URL(json.url).host; } catch { /* 地址不完整：照原样 */ }
  L.push('# 瑞数一轮：' + host, '');
  L.push('- 页面：' + json.url);
  L.push('- 抓到的时间：' + json.capturedAt);
  L.push('- 状态码：第 1 段 ' + json.status.stage1 + '，第 2 段 ' + (json.status.stage2 ?? '没有'));
  L.push('- 复放：python main.py --round js_reverse_cache/ruishu/rounds/<这个目录>（按 ' + F.meta + ' 的 stage1、stage2 读文件）');
  L.push('', '## 第 1 段（' + json.status.stage1 + '）', '');
  L.push('- ' + F.html + '：412 的响应体原样');
  L.push('- ' + F.header + '：412 的返回头，Set-Cookie 的值打了码（只留名字、长度、sha256）');
  for (const x of json.stage1.scripts) L.push('- ' + x.file + '：412 页 r="m" 的外链（挑战 JS），' + x.url);
  L.push('- 种子 Cookie：' + (json.seedCookies.length ? json.seedCookies.map((c) => c.name + '（' + c.valueChars + ' 个字符，'
    + (c.source === 'request' ? '取自这次请求带的' : '取自 412 的 Set-Cookie') + (c.accepted ? '' : '，被浏览器拒收，复放时不使用') + '）').join('、') : '没有') + '；值在 ' + F.secret);
  const s2 = json.stage2;
  L.push('', '## 第 2 段（' + (json.status.stage2 ?? '没有') + '）', '');
  if (s2.state === 'missing') {
    L.push('没有第 2 段：' + s2.why, '', F.meta + ' 里 stage2.state 是 "missing"，只导出了第 1 段。');
  } else {
    L.push('- 页面：' + s2.url + '（412 之后同一次页面打开里接着来的那次加载）');
    L.push('- ' + F.html2 + '：200 的 HTML 原样（只有文档的 HTML，没有接口的返回）');
    L.push('- ' + F.header2 + '：200 的返回头，Set-Cookie 的值打了码');
    for (const x of s2.scripts) L.push('- ' + x.file + '：' + x.url);
    if (!s2.scripts.length) L.push('- 这次加载没有导出外链脚本');
    for (const x of s2.dropped) L.push('- 没导出：' + x.url + '（' + x.why + '）');
    if (s2.truncated) L.push('', '第 2 段的脚本超过上限（' + STAGE2_MAX_SCRIPTS + ' 个、合起来 20 MB），只导出了按加载顺序的前 ' + s2.scripts.length + ' 个，超出的见上面「没导出」的几条。');
    if (s2.setCookies.length) L.push('- 200 用 Set-Cookie 发的：' + s2.setCookies.map((c) => c.name + '（' + c.valueChars + ' 个字符）').join('、') + '；值在 ' + F.secret);
    if (s2.newCookies.length) L.push('- 200 的请求比 412 的请求多带的 Cookie（种子之外，挑战脚本写的那种）：' + s2.newCookies.map((c) => c.name + '（' + c.valueChars + ' 个字符' + (c.httpOnly ? '，HttpOnly' : '') + '）').join('、') + '；值在 ' + F.secret);
  }
  L.push('', '## 第 2 段看到的请求（只有名字，不记值）', '');
  const reqs = json.observedRequests;
  if (!reqs.length) L.push(s2.state === 'missing' ? '没有第 2 段，没有记。' : '（没有）');
  for (const r of reqs.slice(0, 100)) {
    L.push('- ' + r.method + ' ' + r.host + r.path + '（' + r.type + '）' + (r.paramNames.length ? '，参数：' + r.paramNames.join('、') : '')
      + (r.bodyNames?.length ? '，正文字段：' + r.bodyNames.join('、') : '') + (r.headerNames.length ? '，请求头：' + r.headerNames.join('、') : ''));
  }
  if (reqs.length > 100) L.push('- ……共 ' + reqs.length + ' 个，这里列了前 100 个，全部在 ' + F.meta + ' 的 observedRequests 里');
  if (droppedRequests) L.push('- 另有 ' + droppedRequests + ' 个请求的地址里出现了 Cookie 原值里的一段，没有记');
  L.push('', '## 含凭据的文件', '');
  L.push(files.filter((f) => f.secret).map((f) => f.name).join('、') + ' 含 Cookie 的原值（凭据），别随目录一起分享。');
  if (notes.length) {
    L.push('', '## 导出时的提示', '');
    for (const n of notes) L.push('- ' + n);
  }
  return L.join('\n') + '\n';
}

/**
 * 拼出这一轮的文件。seed：挑战页那次返回（HTML 和元数据）；bundles：抓到的挑战页外链脚本（可以混着别的轮次，按 loaderId 和地址挑）；
 * fallbackUa：请求头里没记下 UA 时用的（面板给 navigator.userAgent）；stage2：412 之后接着那次加载（第 2 段，cdp-client 抓的；没有就只导第 1 段）。
 * 拼不成同一轮、内容不全、过不了用户的断言时不导出，给原因
 */
export async function buildRound(seed: RoundSeed, bundles: RoundBundle[], fallbackUa?: string, stage2?: RoundStage2 | null): Promise<RoundResult> {
  const meta = seed.meta;
  if (!meta) return { ok: false, why: '这一轮抓到时还没有记下配对用的信息（文档的 loaderId、返回头、Set-Cookie）' + RETRY };
  if (seed.status !== 412) return { ok: false, why: '只导出返回 412 的挑战页（这一页返回 ' + seed.status + '）' };
  if (!meta.extraInfo) return { ok: false, why: '没收到这次 412 的原始返回头（responseReceivedExtraInfo），Set-Cookie 可能没抓全，导出的种子 Cookie 会缺' + RETRY };
  if (!meta.requestCookies) return { ok: false, why: '没收到这次请求实际带的 Cookie（requestWillBeSentExtraInfo），核对不了种子 Cookie' + RETRY };
  if (!meta.loaderId) return { ok: false, why: '这一轮挑战页没有 loaderId，配不上它加载的外链' + RETRY };
  if (!seed.html.trim()) return { ok: false, why: '这一轮 412 的正文没取到（返回头到了，正文是空的），' + F.html + ' 会是空的' + RETRY };
  if (seed.truncated) return { ok: false, why: '挑战页的 HTML 太长，只存了前面一段，导出的 ' + F.html + ' 会不完整' };
  const srcs = rmScriptSrcs(seed.html, seed.url);
  if (!srcs.length) return { ok: false, why: '这一轮挑战页的响应体里没有 r="m" 的外链脚本' };
  if (srcs.length > 1) return { ok: false, why: '这一轮挑战页的响应体里有 ' + srcs.length + ' 个不同的 r="m" 外链，分不清哪个是挑战 JS：' + srcs.join('、') };
  const challengeJs = srcs[0];
  // src 带 #片段 时 challengeJs 照 HTML 写（iv8 按它找 resources），和抓到的比对时去掉片段（cf 新发现 11）
  const same = bundles.filter((b) => noHash(b.url) === noHash(challengeJs));
  const bundle = same.find((b) => b.loaderId === meta.loaderId);
  if (!bundle) {
    const other = same.find((b) => b.loaderId && b.loaderId !== meta.loaderId);
    return { ok: false, why: other ? '抓到的 ' + challengeJs + ' 是另一轮加载的（文档的 loaderId 不同），不能和这一轮的 HTML 拼在一起'
      : '这一轮的挑战 JS（' + challengeJs + '）没有抓到源码' + RETRY };
  }
  const bundleFile = scriptFileName(1, challengeJs);
  if (bundle.truncated) return { ok: false, why: '挑战 JS 太长，只存了前面一段，导出的 ' + bundleFile + ' 会不完整' };
  if (!bundle.source.trim()) return { ok: false, why: '这一轮的挑战 JS（' + challengeJs + '）抓到的是空的' + RETRY };
  const ts = tsValues(seed.html);
  if (ts.conflict) return { ok: false, why: '挑战页的内联脚本里' + ts.conflict + '，分不清用哪个' };
  if (ts.nsd === null || ts.cd === null) return { ok: false, why: '挑战页的内联脚本里没有找到 ' + (ts.nsd === null ? '$_ts.nsd' : '$_ts.cd') + ' 的赋值' };

  const notes: string[] = [];
  const ua = meta.userAgent || fallbackUa || '';
  if (!meta.userAgent) notes.push(ua ? '请求挑战页时的 User-Agent 没记下，' + F.meta + ' 里写的是这个浏览器的 navigator.userAgent' : '没有 User-Agent：iv8 要它，' + F.meta + ' 里写的是空字符串');
  const entry = IV8_ENTRY_RE.exec(seed.html)?.[1] ?? null;
  if (!entry) {
    // 2026-12-07（实测：第二个 412 的入口是 _$$t();）：HTML 里调用了入口，iv8 的正则没认出来时说清楚为什么，不说「没有入口」
    const seen = htmlTags(seed.html).filter((x) => x.name === 'script' && x.attrs.r === 'm' && x.attrs.src === undefined && x.text)
      .map((x) => lastEntryCall(x.text!)).filter((x): x is string => !!x).pop();
    notes.push(!seen ? F.html + ' 里没有 r="m" 的内联入口调用（_$xx();）：iv8 会跳过入口调用，' + F.meta + ' 的 entry 写 null'
      : F.html + ' 调用了入口 ' + seen + '()，iv8 的入口正则认不出' + (/^_\$[A-Za-z0-9_]+$/.test(seen)
        ? '（它只认 <script r="m"> 一开头就是 _$xx(); 的写法）'
        : '名字里 _$ 后面的 $（它只认 _$ 后面跟字母、数字、下划线）')
        + '：iv8 会跳过入口调用，' + F.meta + ' 的 entry 写 null。要 iv8 调到它，得改 main.py 的 ROUND_ENTRY_RE');
  }
  const seeds = seedCookiesOf(meta, seed.url);
  if (!seeds.ok) return seeds;
  notes.push(...seeds.notes);
  const list = seeds.list;

  const s2 = stage2Of(meta, list, stage2);
  // 第 2 段的请求只有名字；名字、路径里出现了 Cookie 原值片段的不记（下面整个 round.json 还会再查一遍）
  const stage2Vals = s2.missing === null ? [...setCookieValues(s2.meta), ...s2.setCookies.map((c) => c.value), ...s2.newCookies.map((c) => c.value)] : [];
  const protect = [...new Set([...setCookieValues(meta), ...list.map((c) => c.value), ...stage2Vals])].filter((v) => v.length >= 8);
  const guard = fragmentWindows(protect);
  const allReqs = s2.missing === null ? s2.requests : [];
  const observed = allReqs.filter((r) => !hasAnyFragment(JSON.stringify(r), guard));
  const marks = (xs: { name: string; value: string; httpOnly?: boolean }[]): Promise<CookieMark[]> =>
    Promise.all(xs.map(async (c) => ({ name: c.name, valueChars: c.value.length, valueSha256: await sha256Hex(c.value), ...(c.httpOnly !== undefined ? { httpOnly: c.httpOnly } : {}) })));
  const script = async (file: string, url: string, text: string): Promise<RoundScript> => ({ file, url, bytes: utf8Bytes(text), sha256: await sha256Hex(text) });
  const stage1Script = await script(bundleFile, challengeJs, bundle.source);

  const json: RoundJson = {
    url: seed.url,
    capturedAt: new Date(meta.capturedAt).toISOString(),
    userAgent: ua,
    status: { stage1: seed.status, stage2: s2.missing === null ? 200 : null },
    challengeJs,
    entry,
    seedCookies: await Promise.all(list.map(async (c) => ({ name: c.name, valueChars: c.value.length, valueSha256: await sha256Hex(c.value), source: c.source, accepted: c.accepted }))),
    bundle: { file: bundleFile, bytes: stage1Script.bytes, sha256: stage1Script.sha256 },
    seedHtml: { file: F.html, bytes: utf8Bytes(seed.html), sha256: await sha256Hex(seed.html) },
    ts: { nsd: ts.nsd, cdChars: ts.cd.length, cdSha256: await sha256Hex(ts.cd) },
    metas: rmMetas(seed.html),
    warnings: seeds.warnings,
    stage1: { html: F.html, header: F.header, scripts: [stage1Script] },
    stage2: s2.missing !== null ? { state: 'missing', why: s2.missing } : {
      state: 'ok', url: s2.url, html: F.html2, header: F.header2,
      scripts: await Promise.all(s2.scripts.map((x) => script(x.file, x.url, x.source))),
      dropped: s2.dropped, truncated: s2.truncated,
      setCookies: await marks(s2.setCookies), newCookies: await marks(s2.newCookies),
    },
    observedRequests: observed,
    reproContract: 3,
  };
  const header = await seedHeaderText(seed.status, meta, list.map((c) => c.value));
  const roundText = JSON.stringify(json, null, 2) + '\n';
  // 被浏览器拒收的那项在 secret 里也带 accepted:false（main.py 在 secret 上也按它跳过，不进复放种子）；收下的照旧只有 name、value。
  // 第 2 段的 Cookie 原值（200 发的、200 的请求多带的）也只在这里
  const secretText = JSON.stringify({
    seedCookies: list.map((c) => (c.accepted ? { name: c.name, value: c.value } : { name: c.name, value: c.value, accepted: false })),
    ...(s2.missing === null ? { stage2: { setCookies: s2.setCookies, newCookies: s2.newCookies.map((c) => ({ name: c.name, value: c.value })) } } : {}),
  }, null, 2) + '\n';
  // 用户的断言（双规则）先在这里查一遍：Cookie 原值（412 发的、从请求补的、第 2 段的）只能在 round.secret.json 里
  const unmasked = setCookieSlots(header).filter((s) => !s.ok);
  if (unmasked.length) return { ok: false, why: F.header + ' 里有 Set-Cookie 的值没打成 <redacted chars=N sha256=HEX>（' + unmasked.map((s) => s.name || '没有名字的').join('、') + '），不导出' };
  const leak = (name: string, text: string): string | null => {
    if (!hasAnyFragment(text, guard)) return null;
    // 去掉记号还查得到：原值真的漏了；查不到：原值和记号本身重合（比如值就叫 redacted），用户的断言照样过不了
    const bare = text.replace(/<redacted chars=\d+ sha256=[0-9a-f]{64}>/g, '');
    return hasAnyFragment(bare, guard) ? '打码之后 ' + name + ' 里还有 Cookie 原值里的一段（8 个字符以上），不导出'
      : 'Cookie 原值里的一段（8 个字符以上）和打码记号本身重合（例如值就是 redacted），' + name + ' 过不了「不出现原值片段」的核对，不导出';
  };
  const headerLeak = leak(F.header, header);
  if (headerLeak) return { ok: false, why: headerLeak };
  if (hasAnyFragment(roundText, guard)) return { ok: false, why: F.meta + ' 里出现了 Cookie 原值里的一段（8 个字符以上，例如值和页面地址、UA 里的某一段相同），不导出' };
  // 412.html、001 的挑战 JS 是原样抓到的，改不了：种子的原值（片段）在里面就把它也标「含凭据」（cf 低 14；挑战 JS 是 cf 新发现 5）
  const seedWindows = fragmentWindows(list.map((c) => c.value));
  const htmlSecret = hasAnyFragment(seed.html, seedWindows);
  if (htmlSecret) notes.push('种子 Cookie 原值里的一段（8 个字符以上）出现在 ' + F.html + ' 里（412 的响应体本来就带着，改不了）：' + F.html + ' 也含凭据，别随目录一起分享');
  const jsSecret = hasAnyFragment(bundle.source, seedWindows);
  if (jsSecret) notes.push('种子 Cookie 原值里的一段（8 个字符以上）出现在 ' + bundleFile + ' 里（抓到的挑战 JS 本来就带着，改不了）：' + bundleFile + ' 也含凭据，别随目录一起分享');
  // 第 2 段的 Cookie 原值（200 发的、200 的请求多带的）出现在第 1 段原样抓到的文件里：同样标「含凭据」
  const stage2Windows = fragmentWindows(stage2Vals);
  const html2In1 = !htmlSecret && hasAnyFragment(seed.html, stage2Windows);
  if (html2In1) notes.push('第 2 段的 Cookie 原值里的一段（8 个字符以上）出现在 ' + F.html + ' 里（412 的响应体本来就带着，改不了）：' + F.html + ' 也含凭据，别随目录一起分享');
  const js2In1 = !jsSecret && hasAnyFragment(bundle.source, stage2Windows);
  if (js2In1) notes.push('第 2 段的 Cookie 原值里的一段（8 个字符以上）出现在 ' + bundleFile + ' 里（抓到的挑战 JS 本来就带着，改不了）：' + bundleFile + ' 也含凭据，别随目录一起分享');
  const file = async (name: string, text: string, secret?: boolean): Promise<RoundFile> => ({ name, text, bytes: utf8Bytes(text), sha256: await sha256Hex(text), ...(secret ? { secret: true } : {}) });
  const files = [
    await file(F.html, seed.html, htmlSecret || html2In1),
    await file(F.header, header),
    await file(bundleFile, bundle.source, jsSecret || js2In1),
  ];
  if (s2.missing === null) {
    // 2026-12-09 用户：200.headers.txt、200.html 都不许出现原值，出现了不导出（200.html 是原样的，改不了）
    const header2 = await seedHeaderText(200, s2.meta, stage2Vals);
    const unmasked2 = setCookieSlots(header2).filter((s) => !s.ok);
    if (unmasked2.length) return { ok: false, why: F.header2 + ' 里有 Set-Cookie 的值没打成 <redacted chars=N sha256=HEX>（' + unmasked2.map((s) => s.name || '没有名字的').join('、') + '），不导出' };
    const header2Leak = leak(F.header2, header2);
    if (header2Leak) return { ok: false, why: header2Leak };
    if (hasAnyFragment(s2.html, guard)) return { ok: false, why: F.html2 + ' 里出现了 Cookie 原值里的一段（8 个字符以上；200 的 HTML 是原样的，改不了），不导出' };
    files.push(await file(F.html2, s2.html), await file(F.header2, header2));
    // 第 2 段的脚本是原样抓到的：原值片段在里面就标「含凭据」（和挑战 JS 一样）
    for (const x of s2.scripts) {
      const sec = hasAnyFragment(x.source, guard);
      if (sec) notes.push('Cookie 原值里的一段（8 个字符以上）出现在 ' + x.file + ' 里（抓到的脚本本来就带着，改不了）：' + x.file + ' 也含凭据，别随目录一起分享');
      files.push(await file(x.file, x.source, sec));
    }
  }
  files.push(await file(F.meta, roundText), await file(F.secret, secretText, true));
  const readme = readmeText(json, files, notes, allReqs.length - observed.length);
  if (hasAnyFragment(readme, guard)) return { ok: false, why: F.readme + ' 里出现了 Cookie 原值里的一段（8 个字符以上），不导出' };
  files.push(await file(F.readme, readme));
  const empty = files.filter((f) => !f.text.trim()).map((f) => f.name);
  if (empty.length) return { ok: false, why: empty.join('、') + ' 是空的，不导出' };
  return { ok: true, round: { dir: roundDirName(seed.url, meta.capturedAt), files, json, notes } };
}
