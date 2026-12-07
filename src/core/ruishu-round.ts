/**
 * 2026-12-07 用户（指令 B，docs/P47-RUISHU-NEXT-INSTRUCTION.md）：「瑞数」一节「导出这一轮」——把抓到的那一轮挑战导出成一个目录，
 * 给 iv8 复放（python main.py --round <目录>）。只导出已经抓到的那一轮，不发请求。
 * 四件必须同一轮：同一份挑战页响应（412 这类文档），和它响应体里 r='m' 的外链（按文档的 loaderId 配对，地址也要对上），跨轮不拼。
 * r='m' 从响应体取，不从 DOM 取：瑞数在解析时就把这些标签删了。
 *
 * 用户定的格式（2026-12-07，iv8 那边已经按它改好）：
 *   - 文件固定：seed.html / seed.header / challenge.js / round.json，外加 round.secret.json（界面标「含凭据」）；
 *   - round.json：url、capturedAt、userAgent、status、challengeJs、entry、seedCookies:[{ name, valueChars, valueSha256 }]（没有 value）、
 *     bundle:{ file, bytes, sha256 }、seedHtml:{ file, bytes, sha256 }、ts:{ nsd, cdChars, cdSha256 }、metas:[{ id, chars, rm }]；
 *   - round.secret.json：{ seedCookies:[{ name, value }] }；
 *   - seed.header 也脱敏：Set-Cookie 的值打码成 <redacted chars=N sha256=HEX>，只留名字、长度、sha256，别的照抄。
 * 字节数、sha256 按写到盘上的 UTF-8 算。entry 用 iv8 同一个正则在整份 seed.html 上取（iv8 不读 round.json 的 entry，自己再取一次）。
 */
import { attrsOf } from './challenge-page.js';

/** 挑战页那次返回的元数据（cdp-client 在挑战页返回时记下）。setCookies 带值：只在挑战页上给，只留在面板内存里，导出时写进 round.secret.json */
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
  /** 这次返回用 Set-Cookie 发的 Cookie（名字、值） */
  setCookies: { name: string; value: string }[];
  /** 请求挑战页时的 User-Agent 请求头 */
  userAgent: string | null;
  /** 收到返回的时间（毫秒） */
  capturedAt: number;
}

export interface RoundSeed { url: string; status: number; html: string; truncated?: boolean; meta?: ChallengeRoundMeta | null }
export interface RoundBundle { url: string; loaderId?: string | null; source: string; truncated?: boolean }

export interface RoundJson {
  url: string;
  capturedAt: string;
  userAgent: string;
  status: number;
  challengeJs: string;
  entry: string | null;
  seedCookies: { name: string; valueChars: number; valueSha256: string }[];
  bundle: { file: 'challenge.js'; bytes: number; sha256: string };
  seedHtml: { file: 'seed.html'; bytes: number; sha256: string };
  ts: { nsd: number; cdChars: number; cdSha256: string };
  metas: { id: string; chars: number; rm: boolean }[];
}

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

const stripComments = (html: string): string => html.replace(/<!--[\s\S]*?-->/g, '');

/** 响应体里 r='m' 的外链脚本（按页面地址补全，去重；注释里的不算：浏览器不执行它们，例如 IE 的条件注释） */
export function rmScriptSrcs(html: string, base: string): string[] {
  const out: string[] = [];
  for (const m of stripComments(html).matchAll(/<script\b([^>]*)>/gi)) {
    const a = attrsOf(m[1]);
    if (a.r !== 'm' || !a.src) continue;
    let url = a.src.trim();
    try { url = new URL(url, base).href; } catch { /* 地址不完整：照原样 */ }
    if (!out.includes(url)) out.push(url);
  }
  return out;
}

/** JS 字符串字面量里的转义还原（$_ts.cd 的值） */
export function decodeJsString(raw: string): string {
  const simple: Record<string, string> = { n: '\n', r: '\r', t: '\t', b: '\b', f: '\f', v: '\v' };
  return raw.replace(/\\(?:u\{([0-9a-fA-F]+)\}|u([0-9a-fA-F]{4})|x([0-9a-fA-F]{2})|([0-7]{1,3})|(\r\n|[\s\S]))/g, (_m, cp, u4, x2, oct, c) => {
    if (cp) return String.fromCodePoint(parseInt(cp, 16));
    if (u4) return String.fromCharCode(parseInt(u4, 16));
    if (x2) return String.fromCharCode(parseInt(x2, 16));
    if (oct) return String.fromCharCode(parseInt(oct, 8));
    if (c === '\r\n' || c === '\n' || c === '\r' || c === '\u2028' || c === '\u2029') return '';
    return simple[c] ?? c;
  });
}

/** 内联脚本给 $_ts.nsd、$_ts.cd 赋的值（注释里的不算）；几处赋了不同的值时给出原因 */
export function tsValues(html: string): { nsd: number | null; cd: string | null; conflict: string | null } {
  const nsds = new Set<number>();
  const cds = new Set<string>();
  for (const m of stripComments(html).matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)) {
    if (attrsOf(m[1]).src) continue;
    for (const x of m[2].matchAll(/\$_ts\.nsd\s*=\s*(-?\d+)/g)) nsds.add(Number(x[1]));
    for (const x of m[2].matchAll(/\$_ts\.cd\s*=\s*(["'])((?:\\[\s\S]|(?!\1)[^\\])*)\1/g)) cds.add(decodeJsString(x[2]));
  }
  const conflict = nsds.size > 1 ? '$_ts.nsd 赋了 ' + nsds.size + ' 个不同的值' : cds.size > 1 ? '$_ts.cd 赋了 ' + cds.size + ' 个不同的值' : null;
  return { nsd: nsds.size ? [...nsds][0] : null, cd: cds.size ? [...cds][0] : null, conflict };
}

const decodeEntities = (s: string): string => s.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (_m, e: string) =>
  e[0] === '#' ? String.fromCodePoint(e[1] === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)) : ({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" } as Record<string, string>)[e]);

/** 响应体里 r='m' 的 meta（按出现的先后；注释、脚本里的不算）：id、content 的长度 */
export function rmMetas(html: string): { id: string; chars: number; rm: boolean }[] {
  const out: { id: string; chars: number; rm: boolean }[] = [];
  const body = stripComments(html).replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, '');
  for (const m of body.matchAll(/<meta\b([^>]*)>/gi)) {
    const a = attrsOf(m[1]);
    if (a.r !== 'm' || a.content === undefined) continue;
    out.push({ id: a.id ?? '', chars: decodeEntities(a.content).length, rm: true });
  }
  return out;
}

/** Set-Cookie 头的值：名字、值、名字值之后的部分（「; Path=/; …」，没有给空字符串） */
export function parseSetCookie(v: string): { name: string; value: string; rest: string } | null {
  const semi = v.indexOf(';');
  const pair = semi < 0 ? v : v.slice(0, semi);
  const eq = pair.indexOf('=');
  if (eq < 0) return null;
  return { name: pair.slice(0, eq).trim(), value: pair.slice(eq + 1).trim(), rest: semi < 0 ? '' : v.slice(semi) };
}

const protocolLabel = (p: string): string => {
  const x = p.toLowerCase();
  if (x === 'http/1.0') return 'HTTP/1.0';
  if (x === 'h2' || x === 'http/2' || x === 'http/2.0') return 'HTTP/2';
  if (x.startsWith('h3') || x === 'quic' || x === 'http/3') return 'HTTP/3';
  return 'HTTP/1.1';
};

/**
 * seed.header：有原始返回头（HTTP/1.1）照抄，没有的（h2、h3）按状态和返回头写出来；Set-Cookie 的值打码。
 * 打码之后其余地方要是还有种子 Cookie 的原值（例如别的头里抄了一份），也换成同样的记号
 */
export async function seedHeaderText(status: number, meta: ChallengeRoundMeta): Promise<string> {
  const raw = meta.headersText && /^HTTP\/\d/.test(meta.headersText) ? meta.headersText
    : protocolLabel(meta.protocol) + ' ' + status + (meta.statusText ? ' ' + meta.statusText : '') + '\r\n' + meta.headers.map(([k, v]) => k + ': ' + v + '\r\n').join('') + '\r\n';
  const lines = raw.split(/(\r?\n)/);
  const marks = new Map<string, string>();
  for (let i = 0; i < lines.length; i += 2) {
    const m = /^set-cookie\s*:\s*(.*)$/i.exec(lines[i]);
    if (!m) continue;
    const c = parseSetCookie(m[1]);
    if (!c) continue;
    const mark = '<redacted chars=' + c.value.length + ' sha256=' + await sha256Hex(c.value) + '>';
    if (c.value) marks.set(c.value, mark);
    lines[i] = 'Set-Cookie: ' + c.name + '=' + mark + c.rest;
  }
  let text = lines.join('');
  for (const [v, mark] of [...marks].sort((a, b) => b[0].length - a[0].length)) if (v.length >= 8) text = text.split(v).join(mark);
  return text;
}

const pad = (n: number, w = 2): string => String(n).padStart(w, '0');
/** 目录名：<host>-<本地时间 YYYYMMDD-HHMMSS>（端口里的冒号换成下划线） */
export function roundDirName(url: string, at: number): string {
  let host = 'page';
  try { host = new URL(url).host.replace(/:/g, '_'); } catch { /* 地址不完整 */ }
  const d = new Date(at);
  return host + '-' + d.getFullYear() + pad(d.getMonth() + 1) + pad(d.getDate()) + '-' + pad(d.getHours()) + pad(d.getMinutes()) + pad(d.getSeconds());
}

/**
 * 拼出这一轮的五个文件。seed：挑战页那次返回（HTML 和元数据）；bundles：抓到的挑战页外链脚本（可以混着别的轮次，按 loaderId 和地址挑）；
 * fallbackUa：请求头里没记下 UA 时用的（面板给 navigator.userAgent）。拼不成同一轮、内容不全时不导出，给原因
 */
export async function buildRound(seed: RoundSeed, bundles: RoundBundle[], fallbackUa?: string): Promise<RoundResult> {
  const meta = seed.meta;
  if (!meta) return { ok: false, why: '这一轮抓到时还没有记下配对用的信息（文档的 loaderId、返回头、Set-Cookie）：点「连接」之后刷新页面，等挑战页重新出现再导出' };
  if (seed.truncated) return { ok: false, why: '挑战页的 HTML 太长，只存了前面一段，导出的 seed.html 会不完整' };
  const srcs = rmScriptSrcs(seed.html, seed.url);
  if (!srcs.length) return { ok: false, why: '这一轮挑战页的响应体里没有 r="m" 的外链脚本' };
  if (srcs.length > 1) return { ok: false, why: '这一轮挑战页的响应体里有 ' + srcs.length + ' 个不同的 r="m" 外链，分不清哪个是挑战 JS：' + srcs.join('、') };
  const challengeJs = srcs[0];
  const same = bundles.filter((b) => b.url === challengeJs);
  const bundle = same.find((b) => !!meta.loaderId && b.loaderId === meta.loaderId);
  if (!bundle) {
    const other = same.find((b) => b.loaderId && b.loaderId !== meta.loaderId);
    return { ok: false, why: other ? '抓到的 ' + challengeJs + ' 是另一轮加载的（文档的 loaderId 不同），不能和这一轮的 HTML 拼在一起'
      : '这一轮的挑战 JS（' + challengeJs + '）没有抓到源码：点「连接」之后刷新页面，等挑战页重新出现再导出' };
  }
  if (bundle.truncated) return { ok: false, why: '挑战 JS 太长，只存了前面一段，导出的 challenge.js 会不完整' };
  const ts = tsValues(seed.html);
  if (ts.conflict) return { ok: false, why: '挑战页的内联脚本里' + ts.conflict + '，分不清用哪个' };
  if (ts.nsd === null || ts.cd === null) return { ok: false, why: '挑战页的内联脚本里没有找到 ' + (ts.nsd === null ? '$_ts.nsd' : '$_ts.cd') + ' 的赋值' };

  const notes: string[] = [];
  const ua = meta.userAgent || fallbackUa || '';
  if (!meta.userAgent) notes.push(ua ? '请求挑战页时的 User-Agent 没记下，round.json 里写的是这个浏览器的 navigator.userAgent' : '没有 User-Agent：iv8 要它，round.json 里写的是空字符串');
  const entry = IV8_ENTRY_RE.exec(seed.html)?.[1] ?? null;
  if (!entry) notes.push('seed.html 里没有 r="m" 的内联入口调用（_$xx();）：iv8 会跳过入口调用，round.json 的 entry 写 null');
  // 同名的 Set-Cookie 取最后一个（浏览器也是后到的覆盖先到的）
  const cookies = new Map<string, string>();
  for (const c of meta.setCookies) cookies.set(c.name, c.value);
  if (!cookies.size) notes.push('这一轮的挑战页没有用 Set-Cookie 发 Cookie：seedCookies 是空的');

  const seedCookies = await Promise.all([...cookies].map(async ([name, value]) => ({ name, valueChars: value.length, valueSha256: await sha256Hex(value) })));
  const json: RoundJson = {
    url: seed.url,
    capturedAt: new Date(meta.capturedAt).toISOString(),
    userAgent: ua,
    status: seed.status,
    challengeJs,
    entry,
    seedCookies,
    bundle: { file: 'challenge.js', bytes: utf8Bytes(bundle.source), sha256: await sha256Hex(bundle.source) },
    seedHtml: { file: 'seed.html', bytes: utf8Bytes(seed.html), sha256: await sha256Hex(seed.html) },
    ts: { nsd: ts.nsd, cdChars: ts.cd.length, cdSha256: await sha256Hex(ts.cd) },
    metas: rmMetas(seed.html),
  };
  const header = await seedHeaderText(seed.status, meta);
  const roundText = JSON.stringify(json, null, 2) + '\n';
  const secretText = JSON.stringify({ seedCookies: [...cookies].map(([name, value]) => ({ name, value })) }, null, 2) + '\n';
  // 种子 Cookie 的原值只能在 round.secret.json 里（seed.html 是原样的响应，改不了：出现了就告诉用户）
  for (const v of cookies.values()) {
    if (v.length < 8) continue;
    if (header.includes(v) || roundText.includes(v)) return { ok: false, why: '打码之后 seed.header 或 round.json 里还有种子 Cookie 的原值，不导出' };
    if (seed.html.includes(v)) notes.push('种子 Cookie 的值原样出现在 seed.html 里（响应体本来就带着），这个文件也含凭据');
  }
  const file = async (name: string, text: string, secret?: boolean): Promise<RoundFile> => ({ name, text, bytes: utf8Bytes(text), sha256: await sha256Hex(text), ...(secret ? { secret: true } : {}) });
  const files = [
    await file('seed.html', seed.html),
    await file('seed.header', header),
    await file('challenge.js', bundle.source),
    await file('round.json', roundText),
    await file('round.secret.json', secretText, true),
  ];
  return { ok: true, round: { dir: roundDirName(seed.url, meta.capturedAt), files, json, notes } };
}
