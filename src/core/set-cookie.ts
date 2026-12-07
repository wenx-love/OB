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

/** 属性：Max-Age、Expires（毫秒）、Path、Domain。名字不分大小写，同名取最后一个；Max-Age 不是整数、Expires 读不懂的当没写 */
export function setCookieAttrs(rest: string): { maxAge: number | null; expires: number | null; path: string | null; domain: string | null } {
  const out = { maxAge: null as number | null, expires: null as number | null, path: null as string | null, domain: null as string | null };
  for (const part of rest.split(';')) {
    const eq = part.indexOf('=');
    const k = (eq < 0 ? part : part.slice(0, eq)).trim().toLowerCase();
    const v = eq < 0 ? '' : part.slice(eq + 1).trim();
    if (k === 'max-age' && /^-?\d+$/.test(v)) out.maxAge = Number(v);
    else if (k === 'expires') { const t = Date.parse(v); if (Number.isFinite(t)) out.expires = t; }
    else if (k === 'path') out.path = v;
    else if (k === 'domain') out.domain = v.toLowerCase().replace(/^\./, '');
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
