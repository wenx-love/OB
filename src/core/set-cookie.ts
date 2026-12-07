/**
 * 2026-12-07 用户（「导出这一轮」的修复，ob-recover-cf 审查的低 3、低 12）：Set-Cookie 头的解析。
 * 挑战页（cdp-client，在后台页里跑）和导出这一轮（ruishu-round）共用。单独一个文件，后台只引这一点：
 * 导出用的代码和它用的 @babel/parser 不进后台。
 * 按 RFC 6265bis 5.6：名字值那一段没有「=」时，名字是空的、整段是值（Chrome 也这么存）；名字和值都空的整条不算。
 */
export interface SetCookie {
  name: string;
  value: string;
  /** 名字值之后的部分（「; Path=/; …」），没有给空字符串 */
  rest: string;
}

export function parseSetCookie(v: string): SetCookie | null {
  const semi = v.indexOf(';');
  const pair = semi < 0 ? v : v.slice(0, semi);
  const rest = semi < 0 ? '' : v.slice(semi);
  const eq = pair.indexOf('=');
  const c = eq < 0 ? { name: '', value: pair.trim(), rest } : { name: pair.slice(0, eq).trim(), value: pair.slice(eq + 1).trim(), rest };
  return c.name || c.value ? c : null;
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

/**
 * Expires 的日期，按 RFC 6265 5.1.1 的 cookie-date：按分隔符切开，依次认时间（h:m:s）、日（1–2 位数字）、月（英文月名开头）、年（2–4 位数字），
 * 四样都有、都在范围里、日子存在才算，否则返回 null（Chrome 读不懂的 Expires 也当没写，Cookie 照存）。
 * 2026-12-07 用户（ob-recover-cf 复核 c501f2a 的新发现 2）：原来用 Date.parse，「Expires=0」「Expires=-1」「Expires=2020」读成 2000、2001、2020 年，
 * 当成删掉了这个 Cookie，种子空着导出
 */
export function cookieDate(s: string): number | null {
  const tokens = s.split(/[\x09\x20-\x2F\x3B-\x40\x5B-\x60\x7B-\x7E]+/).filter(Boolean);
  let time: number[] | null = null;
  let day: number | null = null, month: number | null = null, year: number | null = null;
  for (const tok of tokens) {
    let m: RegExpExecArray | null;
    if (!time && (m = /^(\d{1,2}):(\d{1,2}):(\d{1,2})(?:\D[\s\S]*)?$/.exec(tok))) { time = [+m[1], +m[2], +m[3]]; continue; }
    if (day === null && (m = /^(\d{1,2})(?:\D[\s\S]*)?$/.exec(tok))) { day = +m[1]; continue; }
    const mon = MONTHS.indexOf(tok.slice(0, 3).toLowerCase());
    if (month === null && mon >= 0) { month = mon; continue; }
    if (year === null && (m = /^(\d{2,4})(?:\D[\s\S]*)?$/.exec(tok))) { year = +m[1]; continue; }
  }
  if (year !== null && year >= 70 && year <= 99) year += 1900;
  else if (year !== null && year <= 69) year += 2000;
  if (!time || day === null || month === null || year === null) return null;
  if (day < 1 || day > 31 || year < 1601 || time[0] > 23 || time[1] > 59 || time[2] > 59) return null;
  const t = Date.UTC(year, month, day, time[0], time[1], time[2]);
  // 不存在的日子（2 月 30 日）
  return new Date(t).getUTCDate() === day ? t : null;
}

/**
 * 默认 Path（RFC 6265 5.1.4）：请求地址的路径到最后一个「/」之前；路径是空的、不以「/」开头、只有一个「/」的是「/」。
 * 2026-12-07 用户（cf 新发现 8）：S=v1（没写 Path）和 S=v2; Path=/ 在站点根目录的页面上是同一个 Cookie，原来当成两个
 */
export function defaultPath(url: string): string {
  let p: string;
  try { p = new URL(url).pathname; } catch { return '/'; }
  if (!p.startsWith('/')) return '/';
  const i = p.lastIndexOf('/');
  return i <= 0 ? '/' : p.slice(0, i);
}

/**
 * 属性：Max-Age、Expires（毫秒）、Path、Domain。名字不分大小写，同名取最后一个；Max-Age 不是整数、Expires 读不懂的当没写（cookieDate）。
 * Path 是空的、不以「/」开头的给 null，表示用默认 Path（defaultPath）；Domain 是空的当没写（RFC 6265 5.2.3）
 */
export function setCookieAttrs(rest: string): { maxAge: number | null; expires: number | null; path: string | null; domain: string | null } {
  const out = { maxAge: null as number | null, expires: null as number | null, path: null as string | null, domain: null as string | null };
  for (const part of rest.split(';')) {
    const eq = part.indexOf('=');
    const k = (eq < 0 ? part : part.slice(0, eq)).trim().toLowerCase();
    const v = eq < 0 ? '' : part.slice(eq + 1).trim();
    if (k === 'max-age' && /^-?\d+$/.test(v)) out.maxAge = Number(v);
    else if (k === 'expires') { const t = cookieDate(v); if (t !== null) out.expires = t; }
    else if (k === 'path') out.path = v.startsWith('/') ? v : null;
    else if (k === 'domain' && v) out.domain = v.toLowerCase().replace(/^\./, '');
  }
  return out;
}

/**
 * 删 Cookie 的 Set-Cookie：Max-Age 小于等于 0，或者 Expires 不晚于 now（返回头 Date 的时间；没有就用收到返回的时间）。
 * Max-Age 优先于 Expires（RFC 6265bis 5.6.2）
 */
export function isDeletion(c: SetCookie, now: number): boolean {
  const a = setCookieAttrs(c.rest);
  if (a.maxAge !== null) return a.maxAge <= 0;
  return a.expires !== null && a.expires <= now;
}
