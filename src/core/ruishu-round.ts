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
 *
 * 2026-12-17 用户：「我要如果有瑞数的都要有导出这一轮」。第 1 段不再只认 412：响应体里有瑞数标志的页面（html-tags.ts 的 riverPage）都能导出——
 * 先返回 404、202 再自己重新打开的，和第一次打开就返回 200、只有一段的。412 的那一轮，文件和文字都照旧；不是 412 的：
 *   - 第 1 段的文件叫 seed.html、seed.headers.txt；status.stage1 是实际的状态码；
 *   - 这一页自己加载的别的脚本也导出（stage1.scripts，001 是 r="m" 的那个，别的从 002 起），只有一段时 observedRequests 就是这一页看到的；
 *   - 业务页面的 Cookie 换新值是平常的事：返回和请求里同名不同值不拦，用返回里新发的；同名的有几个不同的值、分不清的不放进种子；
 *   - $_ts.nsd、$_ts.cd 两个都没有的（老版本）照样导出；只缺一个的还是不导出（多半没抓全）。
 * 面板知道时，round.json 末尾再写三样（只有名字）：cookiePair（成对的 Cookie）、addedParams（保护脚本给每个请求加的参数）、clickedRequest（用户点开的那个请求）
 *
 * 2026-12-17 用户（导出件补三样，reproContract 3 → 4），下游按它生成采集脚本，换站不用改代码：
 *   - observedRequests、clickedRequest 多一个 contentType：请求头 Content-Type 的媒体类型，没有就不写；
 *   - round.secret.json 多一项 observedSamples：接口的请求体、响应体原文（挑法、上限见 round-samples.ts；点开的那个接口用点开的那一次的）。值只在这个文件里，没有样例就没有这一项；
 *     每条里还可以有 query（同一天用户同意加的）：地址里「?」后面的原文，去掉了 addedParams 里的参数。可选的一项，reproContract 还是 4；
 *   - 两样都是可选的：旧的导出没有，读的时候跳过
 *
 * 2026-12-24 用户（和「生成采集器」对接，reproContract 4 → 5；两边商定的格式在 collector-repo/docs/插件对接需求.md）：
 *   - observedSamples 一个接口最多两条：原来那一条照旧排在前面，另一次的接在后面；每条带 headers，点开的那一次带 opened: true（round-samples.ts）；
 *   - round.secret.json 多一项 analysis：面板核对过的签名、响应解密，写成自己带着算法的 JS 函数（sign-export.ts）。里面有密钥，只在这个文件里；
 *   - 都是可选的，没有就不写
 */
import { parseCode } from './parser.js';
import type { RoundAnalysis } from './sign-export.js';
import { ROUND_FILE as F, scriptFileName, STAGE2_MAX_SCRIPTS, STAGE2_MAX_BYTES, STAGE2_WINDOW_MS, STAGE2_CAP_COUNT, STAGE2_CAP_BYTES, PAGE_CAP_COUNT, PAGE_CAP_BYTES, ONE_PAGE } from './round-target.js';
import { parseSetCookie, setCookieAttrs, isDeletion, defaultPath, type SetCookie } from './set-cookie.js';
import { lastEntryCall, lastSsEntryCall } from './challenge-page.js';
import { htmlTags, rmScriptSrcs, noHash } from './html-tags.js';
import type { ObservedRequest } from './observed-request.js';
import { pickSamples, notWhole, secretHeaders, SAMPLE_MAX, type RoundSample, type SamplePick } from './round-samples.js';
export { parseSetCookie } from './set-cookie.js';
export { htmlTags, rmScriptSrcs, decodeAttr, type HtmlTag } from './html-tags.js';
export type { ObservedRequest } from './observed-request.js';
export type { RoundSample, ObservedSample } from './round-samples.js';

/** 第 1 段、第 2 段那次返回的元数据（round-capture.ts 在返回 412 的、认出是瑞数的文档上记下）。值只在面板内存里，导出时写进 round.secret.json */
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

export interface RoundSeed {
  url: string; status: number; html: string; truncated?: boolean; meta?: ChallengeRoundMeta | null;
  /** 不是 412 的瑞数页面自己加载的脚本（r="m" 的那个不在里面）、看到的请求名（2026-12-17）。不是 412 又没有它的不导出 */
  own?: { scripts: Stage2Script[]; requests: ObservedRequest[]; samples?: RoundSample[] } | null;
}
/** 成对的 Cookie：server 是服务器发的，script 是保护脚本写的（名字只差最后一个字符） */
export interface CookiePair { server: string; script: string }
/** 面板知道、这一轮的文件里看不全的几样，只有名字（2026-12-17）：知道才写进 round.json */
export interface RoundExtras {
  cookiePair?: CookiePair | null;
  /** 保护脚本给每个请求加的参数 */
  addedParams?: string[];
  /** 用户点开的那个请求 */
  clicked?: ObservedRequest | null;
  /**
   * 点开的那一次：请求的编号、在哪次加载里发的、自己的请求体和响应体（没取到是 null）。值只进 round.secret.json。
   * 可以不是导出的那次加载发的：www.ouyeel.com 上搜一次会打开新的页面，点开的接口在新页面里，导出的两段是前面那次打开。
   * 「跨次禁止拼」管的是两段的 HTML、脚本、Cookie；样例只用来认字段和编码，说明.md 里写明是另一次打开里发的
   */
  opened?: { id: string; loaderId: string; sample: RoundSample | null } | null;
  /** 点开的请求实际带上的请求头（名字 + 值）。值只进 round.secret.json 的 clickedRequestHeaders，不进 round.json/说明.md */
  clickedHeaders?: { name: string; value: string }[] | null;
  /** 2026-12-24：核对过的签名、响应解密（sign-export.ts）。里面有密钥，只进 round.secret.json */
  analysis?: RoundAnalysis | null;
}
export interface RoundBundle { url: string; loaderId?: string | null; source: string; truncated?: boolean }

/** 第 2 段（或不是 412 的第 1 段）加载的一个外链脚本：order 是请求发出的先后；dropped：没抓（超过上限、加载失败……）的原因；pending：导出时还没加载完 */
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
  /** 挑战页和这一页之间，页面自己还打开过哪几页（www.189.cn：412 → 200 的壳页 → /web/）。紧接着挑战页的没有 */
  via?: string[];
  initiatorType: string;
  requestedAt: number;
  /** 文档到了（返回头）才有；html 在正文收完、是 HTML 时才有；url：返回到的地址（经过重定向时是最后那一个，上面的 url 是一开始请求的） */
  doc?: { status: number; mimeType: string; html?: string; truncated?: boolean; meta?: ChallengeRoundMeta | null; why?: string; url?: string };
  scripts: Stage2Script[];
  requests: ObservedRequest[];
  /** 这次加载里返回 JSON 的接口请求：请求体、响应体的原文，先后不一定（2026-12-17） */
  samples?: RoundSample[];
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
      setCookies: CookieMark[]; newCookies: CookieMark[];
      /** 2026-12-17：挑战页和这一页之间，页面自己还打开过哪几页（来源 + 路径，没导出）。紧接着挑战页的没有这一项 */
      via?: string[] }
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
  seedHtml: { file: typeof F.html | typeof F.seedHtml; bytes: number; sha256: string };
  /** nsd、cdSha256 是 null：这一页没有给 $_ts.nsd、$_ts.cd 赋值（老版本） */
  ts: { nsd: number | null; cdChars: number; cdSha256: string | null };
  metas: { id: string; chars: number; rm: boolean }[];
  /** 导出照常、但复放要知道的事。现在只有一种：412 发的 Set-Cookie 被浏览器拒收（名字、浏览器给的原因）；没有就是空数组 */
  warnings: RoundWarning[];
  /** 2026-12-09 用户（两段导出）：索引 */
  stage1: { html: typeof F.html | typeof F.seedHtml; header: typeof F.header | typeof F.seedHeader; scripts: RoundScript[];
    /** 不是 412 的才有：这一页没导出的脚本和原因；truncated：有超过上限没导出的 */
    dropped?: { url: string; why: string }[]; truncated?: boolean };
  stage2: RoundStage2Json;
  observedRequests: ObservedRequest[];
  reproContract: 5;
  /** 2026-12-17：知道才有，只有名字（见 RoundExtras） */
  cookiePair?: CookiePair;
  addedParams?: string[];
  clickedRequest?: ObservedRequest;
}
export interface RoundWarning { kind: 'set-cookie-rejected'; name: string; reasons: string[]; text: string }

/** secret：含凭据（round.secret.json；种子值也出现在 seed.html 里时还有它） */
export interface RoundFile { name: string; text: string; bytes: number; sha256: string; secret?: boolean }
/** dir：建议的目录名 <host>-<时间>；notes：导出时要告诉用户的（不妨碍导出）；samples：存了几条接口样例（first：是几个接口的）、几条截断了、能做样例的接口一共几个；analysis：带了几个签名、几个解密函数，skipped：点过但没带出来的和原因（面板填，只在导出窗口里显示） */
export interface RoundExport { dir: string; files: RoundFile[]; json: RoundJson; notes: string[]; samples?: { count: number; first: number; cut: number; total: number }; analysis?: { signers: number; decrypts: number; skipped?: string[] } }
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

/** 用语法树取 $_ts / $_ss 的 nsd = 数、cd = 字符串（注释、别的字符串里的不算；字符串的值按 JS 规则还原）。解析不了返回 false */
function tsByAst(code: string, module: boolean, nsds: Set<number>, cds: Set<string>, used = new Set<string>()): boolean {
  let ast: any;
  try { ast = parseCode(code, { sourceType: module ? 'module' : 'script', errorRecovery: true }); } catch { return false; }
  const skip = new Set(['loc', 'start', 'end', 'extra', 'leadingComments', 'trailingComments', 'innerComments', 'comments', 'tokens', 'errors']);
  const keyOf = (m: any): string | null => !m.computed && m.property?.type === 'Identifier' ? m.property.name : m.computed && m.property?.type === 'StringLiteral' ? m.property.value : null;
  // $_ts / $_ss，或者全局对象上的：window.$_ts、self.$_ss、globalThis['$_ss'] 等
  const tsNameOf = (o: any): '$_ts' | '$_ss' | null => {
    if (o?.type === 'Identifier' && (o.name === '$_ts' || o.name === '$_ss')) return o.name;
    if (o?.type === 'MemberExpression' && o.object?.type === 'Identifier' && ['window', 'self', 'globalThis', 'top', 'parent'].includes(o.object.name)) {
      const k = keyOf(o);
      if (k === '$_ts' || k === '$_ss') return k;
    }
    return null;
  };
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
    if (node.type === 'AssignmentExpression' && node.operator === '=' && node.left?.type === 'MemberExpression') {
      const objName = tsNameOf(node.left.object);
      if (objName) {
        used.add(objName);
        const key = keyOf(node.left);
        const r = node.right;
        if (key === 'nsd') {
          const v = r?.type === 'NumericLiteral' ? r.value : r?.type === 'UnaryExpression' && r.operator === '-' && r.argument?.type === 'NumericLiteral' ? -r.argument.value : null;
          if (v !== null) nsds.add(v);
        } else if (key === 'cd') { const s = constString(r); if (s !== null) cds.add(s); }
      }
    }
    for (const k of Object.keys(node)) if (!skip.has(k)) stack.push(node[k]);
  }
  return true;
}

/**
 * 内联脚本给 $_ts（或新版瑞数 $_ss）的 nsd、cd 赋的值；几处赋了不同的值时给出原因。按语法树取：JS 注释里留着的一份旧赋值不算
 * （cf 低 13：原来按正则扫，注释里的也算进来，报「赋了 2 个不同的值」）；解析不了的脚本照原来按正则扫
 */
export function tsValues(html: string): { nsd: number | null; cd: string | null; conflict: string | null; varName?: '$_ss' } {
  const nsds = new Set<number>(), cds = new Set<string>(), used = new Set<string>();
  for (const t of htmlTags(html)) {
    if (t.name !== 'script' || t.attrs.src !== undefined || t.text === undefined) continue;
    const type = (t.attrs.type ?? '').trim();
    if (type && !JS_TYPES.test(type)) continue;
    if (tsByAst(t.text, type.toLowerCase() === 'module', nsds, cds, used)) continue;
    for (const name of ['$_ts', '$_ss'] as const) {
      const esc = '\\' + name;
      const nsdRe = new RegExp(esc + '\\.nsd\\s*=\\s*(-?\\d+)', 'g');
      for (const x of t.text.matchAll(nsdRe)) { used.add(name); nsds.add(Number(x[1])); }
      const cdRe = new RegExp(esc + '\\.cd\\s*=\\s*(["\'])((?:\\\\[\\s\\S]|(?!\\1)[^\\\\])*)\\1', 'g');
      for (const x of t.text.matchAll(cdRe)) { used.add(name); cds.add(decodeJsString(x[2])); }
    }
  }
  const ssOnly = used.has('$_ss') && !used.has('$_ts');
  const label = ssOnly ? '$_ss' : used.has('$_ss') ? '$_ts/$_ss' : '$_ts';
  const conflict = nsds.size > 1 ? label + '.nsd 赋了 ' + nsds.size + ' 个不同的值' : cds.size > 1 ? label + '.cd 赋了 ' + cds.size + ' 个不同的值' : null;
  return { nsd: nsds.size ? [...nsds][0] : null, cd: cds.size ? [...cds][0] : null, conflict, ...(ssOnly ? { varName: '$_ss' as const } : {}) };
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

/** 每组窗口最后 4 个字符的指纹（20 位，一位一个）：对得上才切出来查集合 */
const tailMarks = new WeakMap<Set<string>, { size: number; bits: Uint8Array }>();
/**
 * text 里有没有 windows 里的某一段。text 只扫一遍、每个位置查一次集合
 * （cf 新发现 4：原来每个窗口在全文里 includes 一次，480 KB 的 seed.html、10 个 4000 字符的种子要 10 秒，在面板主线程上）。
 * 2026-12-17：只有一段的瑞数页面要查它全部的业务脚本（ecp.sgcc.com.cn 有 750 万个字符）。先看每个位置最后 4 个字符的指纹
 * （每进一个字符左移 5 位、留 20 位，移 4 次就出去了，所以只和最后 4 个字符有关），对得上才切出 min 个字符查集合
 */
export function hasAnyFragment(text: string, windows: Set<string>, min = 8): boolean {
  if (!windows.size) return false;
  if (min < 4) {
    for (let i = 0; i + min <= text.length; i++) if (windows.has(text.slice(i, i + min))) return true;
    return false;
  }
  let m = tailMarks.get(windows);
  if (!m || m.size !== windows.size) {
    const bits = new Uint8Array(1 << 17);
    for (const w of windows) {
      let h = 0;
      for (let i = w.length - 4; i < w.length; i++) h = ((h << 5) ^ w.charCodeAt(i)) & 0xfffff;
      bits[h >> 3] |= 1 << (h & 7);
    }
    tailMarks.set(windows, (m = { size: windows.size, bits }));
  }
  const bits = m.bits;
  for (let i = 0, h = 0; i < text.length; i++) {
    h = ((h << 5) ^ text.charCodeAt(i)) & 0xfffff;
    if (i + 1 >= min && bits[h >> 3] & (1 << (h & 7)) && windows.has(text.slice(i + 1 - min, i + 1))) return true;
  }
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

/** 文字里怎么叫第 1 段的那次返回：「412 」「404 」；第一次就返回 200 的叫「这一页」（第 2 段也返回 200，写 200 分不清是哪一段） */
const pageWord = (status: number): string => (status === 200 ? '这一页' : status + ' ');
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
 * 2026-12-17：不是 412 的（status）多半是业务页面，服务器给 Cookie 换新值是平常的事：上面「不导出」的三种都照样导出——
 * 返回和请求里同名不同值用返回里新发的，同名的有几个不同的值的不放进种子，都写一句
 */
function seedCookiesOf(meta: ChallengeRoundMeta, url: string, status: number): { ok: true; list: Seed[]; notes: string[]; warnings: RoundWarning[] } | { ok: false; why: string } {
  const notes: string[] = [];
  const w412 = pageWord(status), strict = status === 412;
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
      notes.push(w412 + '用 Set-Cookie 发了没有名字的 Cookie（' + all.map((c) => c.value.length + ' 个字符').join('、') + '）：iv8 不收没有名字的，没放进种子；' + (strict ? F.header : F.seedHeader) + ' 里照样打了码');
      continue;
    }
    const live = all.filter((c) => !isDeletion(c, now));
    if (!live.length) { answered.set(name, null); notes.push(w412 + '用 Set-Cookie 删掉了 ' + name + '（Max-Age=0 或者过期时间已过）：不算种子'); continue; }
    const vals = [...new Set(live.map((c) => c.value))];
    if (vals.length > 1) {
      const t = w412 + '用 Set-Cookie 发了 ' + live.length + ' 个 ' + name + '（Path 或 Domain 不同，浏览器里是 ' + live.length + ' 个同名的 Cookie），值不一样';
      if (strict) return { ok: false, why: t + '：分不清 iv8 该用哪个，不导出' };
      answered.set(name, null);
      notes.push(t + '：分不清用哪个，没放进种子');
      continue;
    }
    answered.set(name, vals[0]);
    if (!vals[0]) { notes.push(w412 + '用 Set-Cookie 把 ' + name + ' 设成了空值：iv8 不收空值，没放进种子'); continue; }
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
    const w: RoundWarning = { kind: 'set-cookie-rejected', name, reasons, text: w412 + '用 Set-Cookie 发的 ' + (name || '没有名字的 Cookie') + ' 被浏览器拒收' + why + '：已记录，复放时不使用' };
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
      if (v !== null && v !== undefined && l.some((c) => c.value !== v)) {
        if (strict) return { ok: false, why: '412 用 Set-Cookie 发的 ' + name + ' 和这次请求带的 ' + name + ' 值不一样：分不清 iv8 该用哪个，不导出。' + CLEAR_RETRY };
        notes.push(w412 + '用 Set-Cookie 给 ' + name + ' 换了新值：种子用的是新值，不是这次请求带的');
      }
      continue;
    }
    // 412 发了同名的、被浏览器拒收：也算发了，绝不用请求里那个；值不一样不阻断导出，写进 warnings（2026-12-08 用户）
    const w = refused.get(name);
    if (w) {
      const v = list.find((s) => s.name === name && !s.accepted)?.value;
      if (l.some((c) => c.value !== v)) {
        const t = '；这次请求带的 ' + name + ' 是另一个值，也没用（' + w412 + '发了同名的就不用请求里的）';
        w.text += t;
        notes.push('这次请求带的 ' + name + ' 和' + (strict ? ' ' : '') + w412 + '发的（被浏览器拒收的）不是同一个值：没用请求里的（' + w412 + '发了同名的就不用请求里的）');
      }
      continue;
    }
    const ho = l.filter((c) => c.httpOnly);
    if (!ho.length) { if (name) plain.push(name); continue; }
    if (!name) { notes.push('这次请求带了没有名字的 HttpOnly Cookie：iv8 不收没有名字的，没放进种子'); continue; }
    const vals = [...new Set(ho.map((c) => c.value))];
    if (vals.length > 1) {
      const t = '这次请求带了 ' + ho.length + ' 个 HttpOnly 的 ' + name + '（Path 或 Domain 不同），值不一样';
      if (strict) return { ok: false, why: t + '：分不清 iv8 该用哪个，不导出。' + CLEAR_RETRY };
      notes.push(t + '：分不清用哪个，没放进种子');
      continue;
    }
    if (!vals[0]) { notes.push('这次请求带的 HttpOnly 的 ' + name + ' 是空值：iv8 不收空值，没放进种子'); continue; }
    list.push({ name, value: vals[0], source: 'request', accepted: true });
    // 返回 200 的：服务器认了这次请求带的值，不是陈旧的
    if (status !== 200) notes.push('种子取自请求，可能是陈旧值，复放可能失败：' + name + '（' + w412 + '没有用 Set-Cookie 重发，用的是这次请求带的值）');
  }
  if (plain.length) notes.push('这次请求还带了 ' + plain.length + ' 个不是 HttpOnly 的 Cookie：' + plain.join('、')
    + '。页面脚本也写得了这种 Cookie，分不清是不是服务器发的，没当种子；复放要用到服务器发的那种，得自己补');
  // 种子是空的：412 什么都没发、请求也没带 HttpOnly 的，照直说；不然是发了、带了但都当不了种子（删掉的、空值、没有名字的），上面每个都有一条（ob-recover-41）
  if (!list.length) {
    const sent = meta.setCookies.length > 0 || (meta.requestCookies ?? []).some((c) => c.httpOnly);
    notes.push(sent ? '种子 Cookie 是空的：' + w412 + '用 Set-Cookie 发的、这次请求带的 HttpOnly Cookie 都不能当种子（原因见上面几条）'
      : '种子 Cookie 是空的：' + w412 + '没有用 Set-Cookie 发，这次请求也没带 HttpOnly 的 Cookie');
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
      setCookies: { name: string; value: string }[]; newCookies: { name: string; value: string; httpOnly: boolean }[];
      /** 没收进来的：别的脚本写的 Cookie 的名字 */
      others: string[]; requests: ObservedRequest[]; via: string[] };

/**
 * 一段的脚本：按请求发出的先后编号（从 first 起），最多 20 个、合起来 20 MB（2026-12-09 用户的硬约束 4），多的、没抓到的、没加载完的列进 dropped
 */
function scriptsOf(list: Stage2Script[], first: number, caps: { count: string; bytes: string }): { scripts: { file: string; url: string; source: string }[]; dropped: { url: string; why: string }[]; truncated: boolean } {
  const scripts: { file: string; url: string; source: string }[] = [];
  const dropped: { url: string; why: string }[] = [];
  let bytes = 0;
  let truncated = false;
  for (const x of [...list].sort((a, b) => a.order - b.order)) {
    const why = x.dropped ?? (x.pending ? '导出时还没加载完' : x.source === undefined ? '没抓到源码' : x.truncated ? '太长，只抓到前面一段' : !x.source.trim() ? '抓到的是空的' : null);
    if (why) { dropped.push({ url: x.url, why }); if (why === caps.count || why === caps.bytes) truncated = true; continue; }
    const b = utf8Bytes(x.source!);
    if (scripts.length >= STAGE2_MAX_SCRIPTS) { dropped.push({ url: x.url, why: caps.count }); truncated = true; continue; }
    if (bytes + b > STAGE2_MAX_BYTES) { dropped.push({ url: x.url, why: caps.bytes }); truncated = true; continue; }
    bytes += b;
    scripts.push({ file: scriptFileName(first + scripts.length, x.url), url: x.url, source: x.source! });
  }
  return { scripts, dropped, truncated };
}
/**
 * 第 2 段能不能用（2026-12-09 用户的硬约束 1、2、5、6）：同一次页面打开、在这次加载里抓的、返回 200 的 HTML；不能用时给原因（只导第 1 段）。
 * status：第 1 段的状态码；first：第 2 段的脚本从几号编起（002，不是 412 的第 1 段自己也有脚本时接在它们后面）
 */
function stage2Of(meta: ChallengeRoundMeta, seeds: Seed[], s: RoundStage2 | null | undefined, status: number, first: number, pair: CookiePair | null): Stage2Built {
  const w = pageWord(status);
  // 第一次就返回 200 的，多半只有这一页（2026-12-17 实测 ecp.sgcc.com.cn、zxgk.court.gov.cn、www.ouyeel.com）
  if (!s && status === 200) return { missing: ONE_PAGE };
  if (!s) return { missing: '没抓到这次 ' + w + '之后接着的那次加载：页面还没自己重新打开，或者重新打开时调试器没连着。等页面自己重新打开、加载完再导出' };
  if (s.from !== meta.loaderId) return { missing: '抓到的第 2 段接在另一次' + (status === 200 ? '打开' : ' ' + w.trim() + ' ') + '后面（loaderId 不同），不和这一次拼' };
  if (!s.linked) return { missing: s.why ?? w + '之后的那次加载不是这一页自己发起的，不算同一次页面打开' };
  const after = s.requestedAt - meta.capturedAt;
  if (after > STAGE2_WINDOW_MS) return { missing: '接着那次加载在' + (status === 200 ? '这一页' : ' ' + w) + '返回 ' + Math.round(after / 1000) + ' 秒之后才发出，不算同一次页面打开' };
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
  const { scripts, dropped, truncated } = scriptsOf(s.scripts, first, { count: STAGE2_CAP_COUNT, bytes: STAGE2_CAP_BYTES });
  // Cookie：200 用 Set-Cookie 发的（浏览器收下的），和 200 的请求比 412 的请求多带的（或换了值的）、种子之外的（挑战脚本写的那种）
  const setCookies = m2.setCookies.filter((c) => c.name && c.value).map((c) => ({ name: c.name, value: c.value }));
  const before = new Set((meta.requestCookies ?? []).map((c) => c.name + '\u0000' + c.value));
  const seedPairs = new Set(seeds.map((c) => c.name + '\u0000' + c.value));
  const all = (m2.requestCookies ?? []).filter((c) => c.name && c.value && !before.has(c.name + '\u0000' + c.value) && !seedPairs.has(c.name + '\u0000' + c.value));
  // 2026-12-17：不是 412 的第一页可能就是业务页面，统计脚本写的 Cookie 也带上来了，值里常有页面地址、时间：收进来的话，round.json 里的页面地址就成了
  // 「Cookie 原值里的一段」，整轮导不出来。知道成对的是哪两个时，别的脚本写的只列名字（值很短的照收，撞不上）
  // 中间隔着别的页的 412 也一样：那一页的统计脚本已经写过 Cookie 了
  const mine = (c: { name: string; value: string; httpOnly: boolean }): boolean => (status === 412 && !s.via) || !pair || c.httpOnly || c.value.length < 8 || c.name === pair.server || c.name === pair.script;
  const newCookies = all.filter(mine).map((c) => ({ name: c.name, value: c.value, httpOnly: c.httpOnly }));
  const others = [...new Set(all.filter((c) => !mine(c)).map((c) => c.name))];
  // 地址写返回 200 的那一个（经过重定向时是最后那一个：ec.chng.com.cn 的 / → 302 → /channel/home/）
  return { missing: null, url: d.url || s.url, html: d.html, meta: m2, scripts, dropped, truncated, setCookies, newCookies, others, requests: s.requests.map(cleanRequest), via: (s.via ?? []).map((u) => u.replace(/[?#;].*$/s, '')) };
}

const CLICKED_HEADER_TYPES = new Set(['xhr', 'fetch', 'ping', 'eventsource']);
/**
 * 浏览器自己加的标准请求头（不是站点凭据）。2026-12-22 EMS：点开的 getNews 带 accept: application/json, text/plain，
 * round.json 里某处（脚本名/文本）有 "applicat" 这 8 个字符，结果整轮被当「请求头值泄漏」拒绝导出。
 * 这些头不含凭据，不参加防泄漏核对；带 Authorization、Cookie、USER-SIGN 这类站点自己加的头照旧核对。
 */
const PUBLIC_CLICKED_HEADERS = new Set([
  'accept', 'accept-charset', 'accept-encoding', 'accept-language', 'access-control-request-headers', 'access-control-request-method',
  'cache-control', 'connection', 'content-encoding', 'content-language', 'content-length', 'content-type', 'dnt', 'expect', 'host',
  'if-match', 'if-modified-since', 'if-none-match', 'if-range', 'if-unmodified-since', 'keep-alive', 'origin', 'pragma', 'priority',
  'range', 'referer', 'sec-ch-ua', 'sec-ch-ua-arch', 'sec-ch-ua-bitness', 'sec-ch-ua-full-version', 'sec-ch-ua-full-version-list',
  'sec-ch-ua-mobile', 'sec-ch-ua-model', 'sec-ch-ua-platform', 'sec-ch-ua-platform-version', 'sec-ch-ua-wow64',
  'sec-fetch-dest', 'sec-fetch-mode', 'sec-fetch-site', 'sec-fetch-user', 'sec-purpose', 'purpose', 'te', 'trailer',
  'transfer-encoding', 'upgrade', 'upgrade-insecure-requests', 'user-agent', 'via', 'warning', 'x-requested-with',
]);
/** 只留名字（防后台交来多余的字段）；路径里「;」带的路径参数去掉（;jsessionid=… 这种是值） */
function cleanRequest(r: ObservedRequest): ObservedRequest {
  return {
    method: String(r.method), type: String(r.type), host: String(r.host), path: String(r.path).replace(/;[^/]*/g, ''), ...(r.contentType ? { contentType: String(r.contentType) } : {}),
    paramNames: (r.paramNames ?? []).map(String), headerNames: (r.headerNames ?? []).map(String), ...(r.bodyNames?.length ? { bodyNames: r.bodyNames.map(String) } : {}),
  };
}

/** 说明.md 里接口样例的那几行：只写方法、路径、大小，没有值。clean：能不能写进 说明.md（路径里有 Cookie 原值的一段的不能）；opened：导出时点开的那一次是哪个路径的，elsewhere：是在另一次打开里发的；lost：点开的那个接口一条样例都没有 */
function sampleLines(pick: SamplePick, clean: (s: string) => boolean, opened: { path: string; elsewhere: boolean } | null, lost: boolean, added: readonly string[]): string[] {
  const { samples, first, stopped, total, dropped } = pick;
  if (!samples.length) return ['没有抓到返回 JSON 的接口请求（XHR、Fetch）。'];
  const cut = samples.filter(notWhole).length;
  const size = (s: string): string => utf8Bytes(s) + ' 字节';
  const L = ['带了 ' + samples.length + ' 条样例' + (samples.length > first ? '（' + first + ' 个接口，' + (samples.length - first) + ' 个有两条）' : '') + '，在 ' + F.secret + ' 的 observedSamples 里，' + (cut ? '有 ' + cut + ' 条没存全。' : '都没有截断。'), ''];
  const lines = samples.map((s, i) => '- ' + s.method + ' ' + s.path + (s.contentType ? '（' + s.contentType + '）' : '') + '：'
    + (s.query !== undefined ? '地址参数 ' + size(s.query) + (s.queryTruncated ? '（超过 16 KB，截断了）' : '') + '，' : '')
    + (s.body !== undefined ? '请求体 ' + size(s.body) + (s.bodyTruncated ? '（超过 16 KB，截断了）' : '') : s.bodyTruncated ? '请求体没存（不是文字，或者没取到）' : '没有请求体')
    + (s.binaryFields ? '，文件字段只记了名字和长度' : '') + '，返回 ' + s.status + '，响应体 ' + size(s.response) + (s.responseTruncated ? '（超过 1 MB，截断了）' : '') + (i >= first ? '，同一个接口的另一次' : '') + (opened && (s.opened || (i < first && s.path === opened.path)) ? '，是导出时点开的那一次' + (opened.elsewhere ? '（在另一次打开里发的）' : '') : ''));
  const shown = lines.filter(clean);
  L.push(...shown);
  if (shown.length < lines.length) L.push('- 另有 ' + (lines.length - shown.length) + ' 条的地址里出现了 Cookie 原值里的一段，没有列');
  if (stopped) {
    L.push('', '只存了前 ' + stopped.front + ' 条样例' + (first > stopped.front ? '，和导出时点开的那个请求的' : '')
      + '（' + (stopped.by === 'count' ? '最多 ' + SAMPLE_MAX + ' 条' : '合起来最多 4 MB') + '，这一段返回 JSON 的接口有 ' + total + ' 个）。');
  }
  if (dropped) L.push('', '有 ' + dropped + ' 个接口的另一次没有存（合起来最多 4 MB）。');
  if (samples.length === first) L.push('', '每个接口都只有一条：导出前先翻到第 2 页，再导出，就会带上两次不同的请求，采集脚本认得准哪个字段是页码。');
  if (lost) L.push('', '导出时点开的那个请求没有样例：返回的不是 JSON，或者没取到。');
  if (samples.some((s) => s.query !== undefined)) L.push('', '地址参数在 query 里，是地址里「?」后面的原文' + (added.length ? '，去掉了保护脚本加的 ' + added.join('、') : '') + '。');
  return [...L, '', F.secret + ' 里含请求/响应原文与业务数据，别整包分享。'];
}

/** 说明.md 里签名、解密的那几行：只写接口和字段的名字；js 里有密钥，只在 round.secret.json */
function analysisLines(a: RoundAnalysis | null, clean: (s: string) => boolean): string[] {
  const signers = a?.signers ?? [], decrypts = a?.decrypts ?? [];
  if (!signers.length && !decrypts.length) return ['没有带。签名字段、加密的返回内容，导出前要在面板里点开过、算法是确定的，才会写成函数带出来。'];
  const lines = [
    ...signers.map((x) => '- 签名：' + x.endpoint.method + ' ' + x.endpoint.path + ' 的 ' + x.fields.map((f) => f.name).join('、') + '，用抓到的 ' + x.verified.samples + ' 个请求核对过，都逐字相同' + (x.unsure.length ? '；有 ' + x.unsure.length + ' 处要留意，写在 unsure 里' : '')),
    ...decrypts.map((x) => '- 解密：' + x.endpoint.method + ' ' + x.endpoint.path + ' 返回的 ' + (x.input || '整段内容')),
  ];
  const shown = lines.filter(clean);
  return ['写成了 JS 函数，在 ' + F.secret + ' 的 analysis 里，函数里写着密钥。', '', ...shown, ...(shown.length < lines.length ? ['- 另有 ' + (lines.length - shown.length) + ' 个的名字里出现了 Cookie 原值里的一段，没有列'] : [])];
}

/** 说明.md：给人看的，没有 Cookie 原值（导出前和别的文件一样查一遍） */
function readmeText(json: RoundJson, files: RoundFile[], notes: string[], droppedRequests: number, samples: string[], analysis: string[], hasClickedHeaders = false): string {
  const L: string[] = [];
  // 412 的那一轮照旧；不是 412 的（2026-12-17）：叫「这一页」，第 1 段多列它自己加载的脚本
  const is412 = json.status.stage1 === 412;
  const s1 = json.stage1;
  let host = json.url;
  try { host = new URL(json.url).host; } catch { /* 地址不完整：照原样 */ }
  L.push('# 瑞数一轮：' + host, '');
  L.push('- 页面：' + json.url);
  L.push('- 抓到的时间：' + json.capturedAt);
  L.push('- 状态码：第 1 段 ' + json.status.stage1 + '，第 2 段 ' + (json.status.stage2 ?? '没有'));
  if (is412) L.push('- 复放：python main.py --round <这个目录>（按 ' + F.meta + ' 的 stage1、stage2 读文件）');
  L.push('', '## 第 1 段（' + json.status.stage1 + '）', '');
  L.push('- ' + s1.html + '：' + (is412 ? '412 ' : '这一页') + '的响应体原样');
  L.push('- ' + s1.header + '：' + (is412 ? '412 ' : '这一页') + '的返回头，Set-Cookie 的值打了码（只留名字、长度、sha256）');
  s1.scripts.forEach((x, i) => L.push('- ' + x.file + '：' + (i ? '' : (is412 ? '412 页 ' : '这一页 ') + 'r="m" 的外链（' + (json.status.stage1 === 200 ? '保护脚本' : '挑战 JS') + '），') + x.url));
  for (const x of s1.dropped ?? []) L.push('- 没导出：' + x.url + '（' + x.why + '）');
  L.push('- 种子 Cookie：' + (json.seedCookies.length ? json.seedCookies.map((c) => c.name + '（' + c.valueChars + ' 个字符，'
    + (c.source === 'request' ? '取自这次请求带的' : is412 ? '取自 412 的 Set-Cookie' : '取自 Set-Cookie') + (c.accepted ? '' : '，被浏览器拒收，复放时不使用') + '）').join('、') : '没有') + '；值在 ' + F.secret);
  if (json.cookiePair) L.push('- 成对的 Cookie：' + json.cookiePair.server + '（服务器发的）、' + json.cookiePair.script + '（保护脚本写的）');
  if (json.addedParams) L.push('- 保护脚本给每个请求加的参数：' + json.addedParams.join('、'));
  if (json.clickedRequest) L.push('- 导出时点开的请求：' + json.clickedRequest.method + ' ' + json.clickedRequest.host + json.clickedRequest.path);
  const s2 = json.stage2;
  L.push('', '## 第 2 段（' + (json.status.stage2 ?? '没有') + '）', '');
  if (s2.state === 'missing') {
    L.push('没有第 2 段：' + s2.why, '', F.meta + ' 里 stage2.state 是 "missing"，只导出了第 1 段。');
  } else {
    L.push('- 页面：' + s2.url + '（' + (is412 ? '412 ' : '第 1 段') + '之后同一次页面打开里' + (s2.via ? '，页面先打开了 ' + s2.via.join('、') + '（没导出），再接着打开的这一页）' : '接着来的那次加载）'));
    L.push('- ' + F.html2 + '：200 的 HTML 原样（只有文档的 HTML，没有接口的返回）');
    L.push('- ' + F.header2 + '：200 的返回头，Set-Cookie 的值打了码');
    for (const x of s2.scripts) L.push('- ' + x.file + '：' + x.url);
    if (!s2.scripts.length) L.push('- 这次加载没有导出外链脚本');
    for (const x of s2.dropped) L.push('- 没导出：' + x.url + '（' + x.why + '）');
    if (s2.truncated) L.push('', '第 2 段的脚本超过上限（' + STAGE2_MAX_SCRIPTS + ' 个、合起来 20 MB），只导出了按加载顺序的前 ' + s2.scripts.length + ' 个，超出的见上面「没导出」的几条。');
    if (s2.setCookies.length) L.push('- 200 用 Set-Cookie 发的：' + s2.setCookies.map((c) => c.name + '（' + c.valueChars + ' 个字符）').join('、') + '；值在 ' + F.secret);
    if (s2.newCookies.length) L.push('- ' + (is412 ? '200 的请求比 412 的请求' : '第 2 段的请求比第 1 段的请求') + '多带的 Cookie（种子之外，挑战脚本写的那种）：' + s2.newCookies.map((c) => c.name + '（' + c.valueChars + ' 个字符' + (c.httpOnly ? '，HttpOnly' : '') + '）').join('、') + '；值在 ' + F.secret);
  }
  const inPage = !is412 && s2.state === 'missing';
  L.push('', '## ' + (inPage ? '第 1 段' : '第 2 段') + '看到的请求（只有名字，不记值）', '');
  const reqs = json.observedRequests;
  if (!reqs.length) L.push(s2.state === 'missing' && is412 ? '没有第 2 段，没有记。' : '（没有）');
  for (const r of reqs.slice(0, 100)) {
    L.push('- ' + r.method + ' ' + r.host + r.path + '（' + r.type + '）' + (r.contentType ? '，Content-Type：' + r.contentType : '') + (r.paramNames.length ? '，参数：' + r.paramNames.join('、') : '')
      + (r.bodyNames?.length ? '，正文字段：' + r.bodyNames.join('、') : '') + (r.headerNames.length ? '，请求头：' + r.headerNames.join('、') : ''));
  }
  if (reqs.length > 100) L.push('- ……共 ' + reqs.length + ' 个，这里列了前 100 个，全部在 ' + F.meta + ' 的 observedRequests 里');
  if (droppedRequests) L.push('- 另有 ' + droppedRequests + ' 个请求的地址里出现了 Cookie 原值里的一段，没有记');
  L.push('', '## 接口样例', '', ...samples);
  L.push('', '## 签名和解密', '', ...analysis);
  L.push('', '## 含凭据的文件', '');
  L.push(files.filter((f) => f.secret).map((f) => f.name).join('、') + ' 含 Cookie 的原值（凭据），别随目录一起分享。');
  if (hasClickedHeaders) L.push(F.secret + ' 里新增了 clickedRequestHeaders：导出时点开的请求的实际请求头（含请求头凭据，明文保存在 secret），别整包分享。');
  if (notes.length) {
    L.push('', '## 导出时的提示', '');
    for (const n of notes) L.push('- ' + n);
  }
  return L.join('\n') + '\n';
}

/**
 * 拼出这一轮的文件。seed：挑战页那次返回（HTML 和元数据）；bundles：抓到的挑战页外链脚本（可以混着别的轮次，按 loaderId 和地址挑）；
 * fallbackUa：请求头里没记下 UA 时用的（面板给 navigator.userAgent）；stage2：412 之后接着那次加载（第 2 段，cdp-client 抓的；没有就只导第 1 段）；
 * extras：面板知道的几样名字（RoundExtras）。
 * 拼不成同一轮、内容不全、过不了用户的断言时不导出，给原因
 */
export async function buildRound(seed: RoundSeed, bundles: RoundBundle[], fallbackUa?: string, stage2?: RoundStage2 | null, extras?: RoundExtras): Promise<RoundResult> {
  const meta = seed.meta;
  // 第 1 段是不是 412。不是的：文件叫 seed.html、seed.headers.txt，它自己加载的脚本、看到的请求也导出（2026-12-17）
  const is412 = seed.status === 412;
  const own = is412 ? null : seed.own ?? null;
  const page = pageWord(seed.status), HTML1 = is412 ? F.html : F.seedHtml, HEADER1 = is412 ? F.header : F.seedHeader;
  if (!meta) return { ok: false, why: '这一轮抓到时还没有记下配对用的信息（文档的 loaderId、返回头、Set-Cookie）' + RETRY };
  const retry = is412 ? RETRY : '：点「连接」之后刷新页面，等它加载完再导出';
  // 第一次就返回 200 的没有挑战页：叫「这一页」「保护脚本」，和「瑞数」一节里一样
  const plain = seed.status === 200, round1 = plain ? '这一页' : '这一轮挑战页', inHtml = plain ? '这一页' : '挑战页', guardJs = plain ? '保护脚本' : '挑战 JS';
  if (!is412 && !own) return { ok: false, why: '只导出返回 412 的挑战页，和认出是瑞数的页面（这一页返回 ' + seed.status + '，没抓到它加载的脚本）' + retry };
  if (is412 && !meta.extraInfo) return { ok: false, why: '没收到这次 412 的原始返回头（responseReceivedExtraInfo），Set-Cookie 可能没抓全，导出的种子 Cookie 会缺' + RETRY };
  if (is412 && !meta.requestCookies) return { ok: false, why: '没收到这次请求实际带的 Cookie（requestWillBeSentExtraInfo），核对不了种子 Cookie' + RETRY };
  if (!meta.loaderId) return { ok: false, why: round1 + '没有 loaderId，配不上它加载的外链' + retry };
  if (!seed.html.trim()) return { ok: false, why: '这一轮 ' + page + '的正文没取到（返回头到了，正文是空的），' + HTML1 + ' 会是空的' + retry };
  if (seed.truncated) return { ok: false, why: (is412 ? '挑战页' : '这一页') + '的 HTML 太长，只存了前面一段，导出的 ' + HTML1 + ' 会不完整' };
  const srcs = rmScriptSrcs(seed.html, seed.url);
  if (!srcs.length) return { ok: false, why: round1 + '的响应体里没有 r="m" 的外链脚本' };
  if (srcs.length > 1) return { ok: false, why: round1 + '的响应体里有 ' + srcs.length + ' 个不同的 r="m" 外链，分不清哪个是' + guardJs + '：' + srcs.join('、') };
  const challengeJs = srcs[0];
  // src 带 #片段 时 challengeJs 照 HTML 写（iv8 按它找 resources），和抓到的比对时去掉片段（cf 新发现 11）
  const same = bundles.filter((b) => noHash(b.url) === noHash(challengeJs));
  const bundle = same.find((b) => b.loaderId === meta.loaderId);
  if (!bundle) {
    const other = same.find((b) => b.loaderId && b.loaderId !== meta.loaderId);
    return { ok: false, why: other ? '抓到的 ' + challengeJs + ' 是另一轮加载的（文档的 loaderId 不同），不能和这一轮的 HTML 拼在一起'
      : '这一轮的' + guardJs + '（' + challengeJs + '）没有抓到源码' + retry };
  }
  const bundleFile = scriptFileName(1, challengeJs);
  if (bundle.truncated) return { ok: false, why: guardJs + (plain ? '' : ' ') + '太长，只存了前面一段，导出的 ' + bundleFile + ' 会不完整' };
  if (!bundle.source.trim()) return { ok: false, why: '这一轮的' + guardJs + '（' + challengeJs + '）抓到的是空的' + retry };
  const ts = tsValues(seed.html);
  const tsVar = ts.varName ?? '$_ts';
  if (ts.conflict) return { ok: false, why: inHtml + '的内联脚本里' + ts.conflict + '，分不清用哪个' };
  // 两个都没有的是老版本（$_ts/$_ss 的内容由保护脚本自己算）：照样导出；只缺一个，多半没抓全
  if ((ts.nsd === null) !== (ts.cd === null)) return { ok: false, why: inHtml + '的内联脚本里没有找到 ' + (ts.nsd === null ? tsVar + '.nsd' : tsVar + '.cd') + ' 的赋值' };

  const notes: string[] = [];
  if (ts.nsd === null) notes.push('这一页没有给 ' + tsVar + '.nsd、' + tsVar + '.cd 赋值（老版本的瑞数这样）：' + F.meta + ' 的 ts 写 null');
  const ua = meta.userAgent || fallbackUa || '';
  if (!meta.userAgent) notes.push(ua ? '请求挑战页时的 User-Agent 没记下，' + F.meta + ' 里写的是这个浏览器的 navigator.userAgent' : '没有 User-Agent：iv8 要它，' + F.meta + ' 里写的是空字符串');
  let entry = IV8_ENTRY_RE.exec(seed.html)?.[1] ?? null;
  if (!entry) entry = htmlTags(seed.html).filter((x) => x.name === 'script' && x.attrs.r === 'm' && x.attrs.src === undefined && x.text)
    .map((x) => lastSsEntryCall(x.text!)).filter((x): x is string => !!x).pop() ?? null;
  // 不是 412 的：HTML 里没有调用入口的，是保护脚本自己启动（直接返回 200 的页面都这样），不提示；入口照 HTML 里调用的写
  if (!entry && !is412) {
    entry = htmlTags(seed.html).filter((x) => x.name === 'script' && x.attrs.r === 'm' && x.attrs.src === undefined && x.text)
      .map((x) => lastEntryCall(x.text!)).filter((x): x is string => !!x).pop() ?? null;
  } else if (!entry) {
    // 2026-12-07（实测：第二个 412 的入口是 _$$t();）：HTML 里调用了入口，iv8 的正则没认出来时说清楚为什么，不说「没有入口」
    const seen = htmlTags(seed.html).filter((x) => x.name === 'script' && x.attrs.r === 'm' && x.attrs.src === undefined && x.text)
      .map((x) => lastEntryCall(x.text!)).filter((x): x is string => !!x).pop();
    notes.push(!seen ? F.html + ' 里没有 r="m" 的内联入口调用（_$xx();）：iv8 会跳过入口调用，' + F.meta + ' 的 entry 写 null'
      : F.html + ' 调用了入口 ' + seen + '()，iv8 的入口正则认不出' + (/^_\$[A-Za-z0-9_]+$/.test(seen)
        ? '（它只认 <script r="m"> 一开头就是 _$xx(); 的写法）'
        : '名字里 _$ 后面的 $（它只认 _$ 后面跟字母、数字、下划线）')
        + '：iv8 会跳过入口调用，' + F.meta + ' 的 entry 写 null。要 iv8 调到它，得改 main.py 的 ROUND_ENTRY_RE');
  }
  const seeds = seedCookiesOf(meta, seed.url, seed.status);
  if (!seeds.ok) return seeds;
  if (!is412 && (!meta.extraInfo || !meta.requestCookies)) notes.push('没收到这次打开的原始' + (meta.extraInfo ? '请求头' : '返回头') + '（页面从浏览器缓存里打开时没有）：种子 Cookie 可能不全');
  // 业务页面上 Cookie 换值、删掉、脚本自己写几个都是平常的事：这几条只写进 说明.md，导出窗口里不提示
  if (seed.status !== 200) notes.push(...seeds.notes);
  // 2026-12-17：不是 412 的，Cookie 的值里有这个网站的地址的（returnUrl=https%3A%2F%2F… 这种）不收：页面地址要写在 round.json 里，收了就成了「Cookie 原值里的一段」。
  // 随机的值撞不上网站的地址
  let home = '';
  if (!is412) try { home = new URL(seed.url).host; } catch { /* 地址不完整 */ }
  const isHome = (v: string): boolean => !!home && hasAnyFragment(home, fragmentWindows([v]));
  const list = seeds.list.filter((c) => !isHome(c.value));
  const left = seeds.list.filter((c) => isHome(c.value)).map((c) => c.name);
  const pair = extras?.cookiePair ? { server: String(extras.cookiePair.server), script: String(extras.cookiePair.script) } : null;

  const own1 = own ? scriptsOf(own.scripts, 2, { count: PAGE_CAP_COUNT, bytes: PAGE_CAP_BYTES }) : null;
  const s2 = stage2Of(meta, list, stage2, seed.status, 2 + (own1?.scripts.length ?? 0), pair);
  if (s2.missing === null && !is412) {
    left.push(...s2.others, ...[...s2.setCookies, ...s2.newCookies].filter((c) => isHome(c.value)).map((c) => c.name));
    s2.setCookies = s2.setCookies.filter((c) => !isHome(c.value));
    s2.newCookies = s2.newCookies.filter((c) => !isHome(c.value));
  }
  // 第 2 段的请求只有名字；名字、路径里出现了 Cookie 原值片段的不记（下面整个 round.json 还会再查一遍）
  const stage2Vals = s2.missing === null ? [...setCookieValues(s2.meta), ...s2.setCookies.map((c) => c.value), ...s2.newCookies.map((c) => c.value)] : [];
  // 2026-12-26 用户：维普「点击导出这一轮无法导出」。统计脚本把网站域名本身写进 Cookie（__root_domain_v=.cqvip.com），页面地址、
  // 200.html、请求的主机名里天然就有这一段，老访客一点导出就被拒。整个值就是网站域名里的一段的，不是凭据，不查（种子照样收）
  let site = '';
  try { site = '.' + new URL(seed.url).hostname.toLowerCase(); } catch { /* 地址不完整 */ }
  const secretVals = (vals: string[]): string[] => vals.filter((v) => !(site && site.includes(v.toLowerCase())));
  const protect = secretVals([...new Set([...setCookieValues(meta), ...list.map((c) => c.value), ...stage2Vals])]).filter((v) => v.length >= 8 && !isHome(v));
  const guard = fragmentWindows(protect);
  // 地址的参数里有 Cookie 原值的一段时去掉参数。脚本地址一律这样处理（2026-12-26 维普：时间戳、登录 Cookie 被拼在脚本地址里，
  // 脚本内容另存成文件，复放用不上那些参数）；页面地址复放要用：不是 412 的去掉参数，412 的照旧不导出
  const bare = (u: string): string => (hasAnyFragment(u, guard) ? u.replace(/[?#;].*$/s, '') : u);
  const addr = (u: string): string => (is412 ? u : bare(u));
  // 没有第 2 段、又不是 412 的：接口请求就在这一页里
  const allReqs = s2.missing === null ? s2.requests : (own?.requests ?? []).map(cleanRequest);
  const observed = allReqs.filter((r) => !hasAnyFragment(JSON.stringify(r), guard));
  const marks = (xs: { name: string; value: string; httpOnly?: boolean }[]): Promise<CookieMark[]> =>
    Promise.all(xs.map(async (c) => ({ name: c.name, valueChars: c.value.length, valueSha256: await sha256Hex(c.value), ...(c.httpOnly !== undefined ? { httpOnly: c.httpOnly } : {}) })));
  const script = async (file: string, url: string, text: string): Promise<RoundScript> => ({ file, url, bytes: utf8Bytes(text), sha256: await sha256Hex(text) });
  const stage1Script = await script(bundleFile, challengeJs, bundle.source);
  // 面板交来的几样名字：带着 Cookie 原值片段的不写
  const clean = <T>(x: T | null | undefined): x is T => !!x && !hasAnyFragment(JSON.stringify(x), guard);
  const clicked = extras?.clicked && cleanRequest(extras.clicked);
  const names = (extras?.addedParams ?? []).map(String), added = names.filter(clean);
  // 只有真正的接口请求（XHR/Fetch/Ping/EventSource）才记请求头值；Document、JSONP 等脚本请求都不记。
  // 名字和保护脚本每次现加的地址参数相同的头（如瑞数动态头）也不静态保存，避免采集时重放过期值。
  const dynamicAdded = new Set(added.map((x) => x.toLowerCase()));
  const clickedHeaders = clicked && CLICKED_HEADER_TYPES.has(clicked.type.toLowerCase())
    ? secretHeaders(extras?.clickedHeaders).filter((h) => !dynamicAdded.has(h.name.toLowerCase())) : [];

  const json: RoundJson = {
    url: addr(seed.url),
    capturedAt: new Date(meta.capturedAt).toISOString(),
    userAgent: ua,
    status: { stage1: seed.status, stage2: s2.missing === null ? 200 : null },
    challengeJs,
    entry,
    seedCookies: await Promise.all(list.map(async (c) => ({ name: c.name, valueChars: c.value.length, valueSha256: await sha256Hex(c.value), source: c.source, accepted: c.accepted }))),
    bundle: { file: bundleFile, bytes: stage1Script.bytes, sha256: stage1Script.sha256 },
    seedHtml: { file: HTML1, bytes: utf8Bytes(seed.html), sha256: await sha256Hex(seed.html) },
    ts: { nsd: ts.nsd, cdChars: ts.cd?.length ?? 0, cdSha256: ts.cd === null ? null : await sha256Hex(ts.cd) },
    metas: rmMetas(seed.html),
    warnings: seeds.warnings,
    stage1: { html: HTML1, header: HEADER1, scripts: [stage1Script, ...await Promise.all((own1?.scripts ?? []).map((x) => script(x.file, bare(x.url), x.source)))], ...(own1 ? { dropped: own1.dropped.map((x) => ({ ...x, url: bare(x.url) })), truncated: own1.truncated } : {}) },
    stage2: s2.missing !== null ? { state: 'missing', why: s2.missing } : {
      state: 'ok', url: addr(s2.url), html: F.html2, header: F.header2,
      scripts: await Promise.all(s2.scripts.map((x) => script(x.file, bare(x.url), x.source))),
      dropped: s2.dropped.map((x) => ({ ...x, url: bare(x.url) })), truncated: s2.truncated,
      setCookies: await marks(s2.setCookies), newCookies: await marks(s2.newCookies),
      ...(s2.via.length ? { via: s2.via } : {}),
    },
    observedRequests: observed,
    reproContract: 5,
    ...(clean(pair) ? { cookiePair: pair } : {}),
    ...(added.length ? { addedParams: added } : {}),
    ...(clean(clicked) ? { clickedRequest: clicked } : {}),
  };
  const header = await seedHeaderText(seed.status, meta, secretVals(list.map((c) => c.value)));
  const roundText = JSON.stringify(json, null, 2) + '\n';
  // 被浏览器拒收的那项在 secret 里也带 accepted:false（main.py 在 secret 上也按它跳过，不进复放种子）；收下的照旧只有 name、value。
  // 第 2 段的 Cookie 原值（200 发的、200 的请求多带的）也只在这里。接口样例取自 observedRequests 的那一段，值也只在这里（2026-12-17）
  const part = s2.missing === null ? { loaderId: stage2?.loaderId, samples: stage2?.samples } : { loaderId: meta.loaderId, samples: own?.samples };
  // clickedRequest 是 Document（页面文档本身就是业务数据）时，不拿它挑 observedSamples：样例仍只按返回 JSON 的接口收集
  const sampleClicked = clicked?.type === 'Document' ? null : clicked;
  const opened = extras?.opened ?? null, pick = pickSamples(part.samples ?? [], sampleClicked, opened?.sample, names), isOpened = !!opened && pick.clicked === opened.id;
  // 不是点开的那一次要说：下游照样例里的值生成（搜的什么、第几页）
  if (opened && pick.clicked !== null && !isOpened) notes.push('点开的那一次请求返回的不是 JSON，或者没取到：接口样例里放的是同一个接口最先的那一次');
  const signers = extras?.analysis?.signers ?? [], decrypts = extras?.analysis?.decrypts ?? [];
  const secretText = JSON.stringify({
    seedCookies: list.map((c) => (c.accepted ? { name: c.name, value: c.value } : { name: c.name, value: c.value, accepted: false })),
    ...(s2.missing === null ? { stage2: { setCookies: s2.setCookies, newCookies: s2.newCookies.map((c) => ({ name: c.name, value: c.value })) } } : {}),
    ...(pick.samples.length ? { observedSamples: pick.samples } : {}),
    ...(clickedHeaders.length ? { clickedRequestHeaders: clickedHeaders } : {}),
    ...(signers.length || decrypts.length ? { analysis: { ...(signers.length ? { signers } : {}), ...(decrypts.length ? { decrypts } : {}) } } : {}),
  }, null, 2) + '\n';
  // 用户的断言（双规则）先在这里查一遍：Cookie 原值（412 发的、从请求补的、第 2 段的）只能在 round.secret.json 里
  const unmasked = setCookieSlots(header).filter((s) => !s.ok);
  if (unmasked.length) return { ok: false, why: HEADER1 + ' 里有 Set-Cookie 的值没打成 <redacted chars=N sha256=HEX>（' + unmasked.map((s) => s.name || '没有名字的').join('、') + '），不导出' };
  const leak = (name: string, text: string): string | null => {
    if (!hasAnyFragment(text, guard)) return null;
    // 去掉记号还查得到：原值真的漏了；查不到：原值和记号本身重合（比如值就叫 redacted），用户的断言照样过不了
    const bare = text.replace(/<redacted chars=\d+ sha256=[0-9a-f]{64}>/g, '');
    return hasAnyFragment(bare, guard) ? '打码之后 ' + name + ' 里还有 Cookie 原值里的一段（8 个字符以上），不导出'
      : 'Cookie 原值里的一段（8 个字符以上）和打码记号本身重合（例如值就是 redacted），' + name + ' 过不了「不出现原值片段」的核对，不导出';
  };
  const headerLeak = leak(HEADER1, header);
  if (headerLeak) return { ok: false, why: headerLeak };
  if (hasAnyFragment(roundText, guard)) {
    // 说清是哪个 Cookie、撞在哪一项（只写名字和字段名，不写值）
    const hit = [...list, ...(s2.missing === null ? [...s2.setCookies, ...s2.newCookies] : []), ...meta.setCookies]
      .find((c) => protect.includes(c.value) && hasAnyFragment(roundText, fragmentWindows([c.value])));
    const at = hit && Object.entries(json).find(([, v]) => hasAnyFragment(JSON.stringify(v) ?? '', fragmentWindows([hit.value])))?.[0];
    return { ok: false, why: F.meta + ' 里出现了 Cookie 原值里的一段（8 个字符以上' + (hit && at ? '：Cookie「' + hit.name + '」和 ' + at + ' 里的一段相同' : '，例如值和页面地址、UA 里的某一段相同') + '），不导出' };
  }
  // 点开的请求头值、接口样例的请求头值只许在 round.secret.json；round.json / 说明.md / 返回头文件里出现了（除去 URL、UA、请求元数据里本来就有的段）就不导出
  const publicMeta = [
    seed.url, ua,
    clean(clicked) ? JSON.stringify(clicked) : '',
    JSON.stringify(observed),
    JSON.stringify(pick.samples.map((x) => [x.method, x.path, x.contentType])), JSON.stringify([...signers, ...decrypts].map((x) => x.endpoint)), JSON.stringify(signers.map((x) => x.fields.map((f) => f.name))),
    String(meta.headersText ?? ''), JSON.stringify(meta.headers ?? []),
    ...(s2.missing === null ? [s2.url, String(s2.meta.headersText ?? ''), JSON.stringify(s2.meta.headers ?? [])] : []),
    // 2026-12-22：round.json 里本来就会写的公开元数据（挑战脚本/脚本地址和文件名、文件名的编号、Cookie 名字等）
    // 也要算「公共」，否则点开的请求头值里碰巧含这一段（例如脚本文件名、Cookie 名字）会被误判成泄漏、整轮导不出。
    JSON.stringify({
      challengeJs, entry, metas: rmMetas(seed.html), bundle: bundleFile, html1: HTML1, header1: HEADER1,
      seedNames: list.map((c) => c.name), cookiePair: pair, warnings: json.warnings.map((w) => w.text),
      stage1: [challengeJs, bundleFile, ...(own1?.scripts ?? []).flatMap((x) => [x.url, x.file])],
      stage2: s2.missing === null ? {
        url: s2.url, html: F.html2, header: F.header2, scripts: s2.scripts.flatMap((x) => [x.url, x.file]),
        dropped: s2.dropped.map((x) => x.url), via: s2.via, setCookies: s2.setCookies.map((c) => c.name), newCookies: s2.newCookies.map((c) => c.name),
      } : null,
    }),
    // 2026-12-24：每条样例的请求头都要核对，请求头里有当天的日期（X-Time: 2026-12-24T…）、response 这种普通的词就整轮导不出：
    // 导出时间、round.json 自己的字段名、种子的来源、文件名和说明.md 里提到的字段名不是从请求头来的
    json.capturedAt, [...roundText.matchAll(/"(\w+)":/g)].map((x) => x[1]).join(' '), list.map((c) => c.source).join(' '), Object.values(F).join(' '), 'observedSamples clickedRequestHeaders',
  ].join('\n');
  const clickedHeaderWindows = new Set<string>();
  const secretHeaderList = [...clickedHeaders, ...pick.samples.flatMap((x) => x.headers ?? [])];
  for (const h of secretHeaderList) {
    const lower = h.name.toLowerCase();
    if (PUBLIC_CLICKED_HEADERS.has(lower) || lower.startsWith('sec-ch-') || lower.startsWith('sec-fetch-')) continue;
    if (h.value.length < 8 || publicMeta.includes(h.value)) continue;
    const win = fragmentWindows([h.value]);
    // 值里有一段本来就在 URL/UA/请求元数据/公开元信息里（例如 Origin、Sec-Fetch-* 这类公共头），不拿它当凭据防泄漏
    if (hasAnyFragment(publicMeta, win)) continue;
    for (const w of win) clickedHeaderWindows.add(w);
  }
  const headerValueLeak = (name: string, text: string): string | null => {
    if (!hasAnyFragment(text, clickedHeaderWindows)) return null;
    const hit = [...clickedHeaderWindows].find((w) => text.includes(w)) ?? '';
    const h = hit ? secretHeaderList.find((x) => x.value.includes(hit)) : undefined;
    return name + ' 里出现了' + (h && !clickedHeaders.includes(h) ? '接口样例的' : '点开的') + '请求头值的一段（8 个字符以上' + (h ? '：请求头 ' + h.name + ' 的 ' + JSON.stringify(hit) : '') + '），不导出';
  };
  const headerValueLeak1 = headerValueLeak(F.meta, roundText) ?? headerValueLeak(HEADER1, header);
  if (headerValueLeak1) return { ok: false, why: headerValueLeak1 };
  // 412.html、001 的挑战 JS 是原样抓到的，改不了：种子的原值（片段）在里面就把它也标「含凭据」（cf 低 14；挑战 JS 是 cf 新发现 5）
  const seedWindows = fragmentWindows(secretVals(list.map((c) => c.value)));
  const htmlSecret = hasAnyFragment(seed.html, seedWindows);
  if (htmlSecret) notes.push('种子 Cookie 原值里的一段（8 个字符以上）出现在 ' + HTML1 + ' 里（' + page + '的响应体本来就带着，改不了）：' + HTML1 + ' 也含凭据，别随目录一起分享');
  const jsSecret = hasAnyFragment(bundle.source, seedWindows);
  if (jsSecret) notes.push('种子 Cookie 原值里的一段（8 个字符以上）出现在 ' + bundleFile + ' 里（抓到的挑战 JS 本来就带着，改不了）：' + bundleFile + ' 也含凭据，别随目录一起分享');
  // 第 2 段的 Cookie 原值（200 发的、200 的请求多带的）出现在第 1 段原样抓到的文件里：同样标「含凭据」
  const stage2Windows = fragmentWindows(secretVals(stage2Vals));
  const html2In1 = !htmlSecret && hasAnyFragment(seed.html, stage2Windows);
  if (html2In1) notes.push('第 2 段的 Cookie 原值里的一段（8 个字符以上）出现在 ' + HTML1 + ' 里（' + page + '的响应体本来就带着，改不了）：' + HTML1 + ' 也含凭据，别随目录一起分享');
  const js2In1 = !jsSecret && hasAnyFragment(bundle.source, stage2Windows);
  if (js2In1) notes.push('第 2 段的 Cookie 原值里的一段（8 个字符以上）出现在 ' + bundleFile + ' 里（抓到的挑战 JS 本来就带着，改不了）：' + bundleFile + ' 也含凭据，别随目录一起分享');
  const file = async (name: string, text: string, secret?: boolean): Promise<RoundFile> => ({ name, text, bytes: utf8Bytes(text), sha256: await sha256Hex(text), ...(secret ? { secret: true } : {}) });
  const files = [
    await file(HTML1, seed.html, htmlSecret || html2In1),
    await file(HEADER1, header),
    await file(bundleFile, bundle.source, jsSecret || js2In1),
  ];
  /** 页面加载的脚本是原样抓到的：原值片段在里面就标「含凭据」（和挑战 JS 一样） */
  const pageScripts = async (xs: { file: string; source: string }[]): Promise<void> => {
    for (const x of xs) {
      const sec = hasAnyFragment(x.source, guard);
      if (sec) notes.push('Cookie 原值里的一段（8 个字符以上）出现在 ' + x.file + ' 里（抓到的脚本本来就带着，改不了）：' + x.file + ' 也含凭据，别随目录一起分享');
      files.push(await file(x.file, x.source, sec));
    }
  };
  await pageScripts(own1?.scripts ?? []);
  if (s2.missing === null) {
    // 2026-12-09 用户：200.headers.txt、200.html 都不许出现原值，出现了不导出（200.html 是原样的，改不了）
    const header2 = await seedHeaderText(200, s2.meta, secretVals(stage2Vals));
    const unmasked2 = setCookieSlots(header2).filter((s) => !s.ok);
    if (unmasked2.length) return { ok: false, why: F.header2 + ' 里有 Set-Cookie 的值没打成 <redacted chars=N sha256=HEX>（' + unmasked2.map((s) => s.name || '没有名字的').join('、') + '），不导出' };
    const header2Leak = leak(F.header2, header2);
    if (header2Leak) return { ok: false, why: header2Leak };
    const header2ValueLeak = headerValueLeak(F.header2, header2);
    if (header2ValueLeak) return { ok: false, why: header2ValueLeak };
    if (hasAnyFragment(s2.html, guard)) return { ok: false, why: F.html2 + ' 里出现了 Cookie 原值里的一段（8 个字符以上；200 的 HTML 是原样的，改不了），不导出' };
    files.push(await file(F.html2, s2.html), await file(F.header2, header2));
    await pageScripts(s2.scripts);
  }
  files.push(await file(F.meta, roundText), await file(F.secret, secretText, true));
  const more = left.length ? ['没写进来的 Cookie（别的脚本写的，或者值里就是这个网站的地址）：' + [...new Set(left)].join('、')] : [];
  const readme = readmeText(json, files, seed.status === 200 ? [...notes, ...seeds.notes, ...more] : [...notes, ...more], allReqs.length - observed.length, sampleLines(pick, (s) => !hasAnyFragment(s, guard), isOpened && sampleClicked ? { path: sampleClicked.path, elsewhere: opened.loaderId !== part.loaderId } : null, !!opened && pick.clicked === null, added), analysisLines(extras?.analysis ?? null, (s) => !hasAnyFragment(s, guard)), clickedHeaders.length > 0);
  if (hasAnyFragment(readme, guard)) return { ok: false, why: F.readme + ' 里出现了 Cookie 原值里的一段（8 个字符以上），不导出' };
  const readmeValueLeak = headerValueLeak(F.readme, readme);
  if (readmeValueLeak) return { ok: false, why: readmeValueLeak };
  files.push(await file(F.readme, readme));
  const empty = files.filter((f) => !f.text.trim()).map((f) => f.name);
  if (empty.length) return { ok: false, why: empty.join('、') + ' 是空的，不导出' };
  const samples = { count: pick.samples.length, first: pick.first, cut: pick.samples.filter(notWhole).length, total: pick.total };
  return { ok: true, round: { dir: roundDirName(seed.url, meta.capturedAt), files, json, notes, samples, analysis: { signers: signers.length, decrypts: decrypts.length } } };
}
