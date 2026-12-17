/**
 * 一个请求只留名字，不留值（2026-12-09 用户：「只记名字，不记值」）。「导出这一轮」的 round.json 里列这一页看到的请求用。
 * 后台（cdp-client）记页面发的请求、面板交出用户点开的那一个，写法一样；不带 @babel/parser，后台能用。
 * 2026-12-17 用户（reproContract 4）：加 contentType，请求体是 JSON、表单还是 multipart，光看名字认不出来
 */
import { multipartParts } from './multipart.js';

/**
 * path 是地址的路径（「;」带的路径参数去掉：里面可能是会话号）；paramNames：查询参数的名字；
 * headerNames：请求头的名字（页面设的和浏览器加的，Cookie 不在里面）；bodyNames：正文是表单或 JSON 对象时，字段的名字；
 * contentType：请求头 Content-Type 的媒体类型（application/json 这种），分号后面的 charset、boundary 不要，没有这个头就没有这一项
 */
export interface ObservedRequest { method: string; type: string; host: string; path: string; contentType?: string; paramNames: string[]; headerNames: string[]; bodyNames?: string[] }

/** Content-Type 里的媒体类型，小写；没有、不是「类型/子类型」的给 undefined */
export function mediaType(v: string | null | undefined): string | undefined {
  const t = String(v ?? '').split(/[;,]/)[0].trim().toLowerCase();
  return /^[\w!#$&^.+-]{1,100}\/[\w!#$&^.+-]{1,100}$/.test(t) ? t : undefined;
}

/** 查询参数、表单的参数名（按出现的先后，不重复） */
function paramNamesOf(q: URLSearchParams): string[] {
  const out: string[] = [];
  q.forEach((_v, k) => { if (!out.includes(k)) out.push(k); });
  return out;
}

/** 正文的字段名：JSON 对象取第一层的键，表单取参数名，multipart 取字段名；别的不取。最多 50 个 */
function bodyNamesOf(body: string | null, contentType: string): string[] {
  if (!body) return [];
  const parts = mediaType(contentType) === 'multipart/form-data' ? multipartParts(new TextEncoder().encode(body), contentType) : null;
  if (parts) return [...new Set(parts.map((p) => p.name))].slice(0, 50);
  const t = body.trim();
  if (t.startsWith('{')) {
    try { const o = JSON.parse(t); return o && typeof o === 'object' && !Array.isArray(o) ? Object.keys(o).slice(0, 50) : []; } catch { return []; }
  }
  if (/x-www-form-urlencoded/i.test(contentType) || /^[\w.%\-[\]]+=[^\s]*$/.test(t)) {
    try { return paramNamesOf(new URLSearchParams(t)).slice(0, 50); } catch { return []; }
  }
  return [];
}

/** 不是 http(s)、ws(s) 的，地址不完整的：null */
export function observedRequest(r: { method: string; type: string; url: string; headers: { name: string; value: string }[]; body: string | null }): ObservedRequest | null {
  let u: URL;
  try { u = new URL(r.url); } catch { return null; }
  if (!/^(https?|wss?):$/.test(u.protocol)) return null;
  const ct = r.headers.find((h) => h.name.toLowerCase() === 'content-type')?.value ?? '';
  const bodyNames = bodyNamesOf(r.body, ct), contentType = mediaType(ct);
  return {
    method: r.method || 'GET', type: r.type || 'Other', host: u.host, path: u.pathname.replace(/;[^/]*/g, ''), ...(contentType ? { contentType } : {}),
    paramNames: paramNamesOf(u.searchParams).slice(0, 50), headerNames: r.headers.map((h) => h.name).slice(0, 50),
    ...(bodyNames.length ? { bodyNames } : {}),
  };
}
