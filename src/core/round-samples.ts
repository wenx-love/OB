/**
 * 2026-12-17 用户（导出件补三样，reproContract 3 → 4）：接口的请求体、响应体原文，给「生成采集器」认请求怎么编码、字段的值、怎么翻页、列表和总数在响应的哪里。
 * 值只进 round.secret.json 的 observedSamples，别的文件里不出现。
 * 用户定的挑法：只要 XHR、Fetch；只要返回 JSON 的（Content-Type 是 JSON，或者响应体 JSON.parse 得了）；同一个路径只留第一条；最多 10 条，按出现的先后；
 * 请求体最多 16 KB、响应体最多 1 MB，超了截断、写明；合起来 4 MB，到了就停。
 * 同一天用户同意加 query：GET 接口的关键词、页码在地址里，只有名字看不出来。地址里「?」后面的原文，保护脚本加的那个参数不要（生成的采集脚本自己会加，旧值不能再用）
 * 后台（round-capture.ts）收完一个请求就用 sampleOf 做一条，交给面板；导出时 pickSamples 挑
 */
import { observedRequest, mediaType, type ObservedRequest } from './observed-request.js';
import { multipartParts, textFieldsJson, utf8Text } from './multipart.js';

export const SAMPLE_MAX = 10;
export const SAMPLE_BODY_MAX = 16 * 1024;
export const SAMPLE_RESPONSE_MAX = 1024 * 1024;
export const SAMPLES_MAX_BYTES = 4 * 1024 * 1024;

/** round.secret.json 的 observedSamples 里的一条（格式是用户定的；binaryFields 是补的：用户只说「只记字段名和长度」） */
export interface ObservedSample {
  method: string;
  path: string;
  paramNames: string[];
  /** 地址里「?」后面的原文，没有保护脚本加的参数（round.json 的 addedParams）；剩下是空的没有这一项 */
  query?: string;
  queryTruncated?: true;
  contentType?: string;
  /** 请求体原文；multipart 的是文本字段写成的 JSON。没有请求体就没有这一项 */
  body?: string;
  /** body 不全：截断了；没有 body 时是有请求体、但没存（不是文字，或者浏览器没给） */
  bodyTruncated?: true;
  /** multipart 里的文件：字段名，几个字节（浏览器没给、算不出来的不写） */
  binaryFields?: { name: string; length?: number }[];
  status: number;
  responseContentType?: string;
  response: string;
  responseTruncated?: true;
}
/** 后台交给面板的一条：id 是浏览器给这个请求的编号，order 是这次加载里请求发出的先后；这两样和 host 都不写进文件 */
export interface RoundSample extends ObservedSample { id: string; order: number; host: string }

/** 一个收完了的请求 */
export interface Exchange {
  id: string;
  order: number;
  method: string;
  type: string;
  url: string;
  headers: { name: string; value: string }[];
  /** 请求体的字节；没有请求体是 null；有、但没取到是 undefined */
  body: Uint8Array | null | undefined;
  /** 实际发出的 Content-Length：用户选的文件，浏览器不给内容，按它算有多长 */
  sentLength?: number;
  status: number;
  /** 返回头里的 Content-Type */
  responseType: string;
  response: string;
}

const enc = new TextEncoder();
/** 截到 max 个字节（UTF-8）以内，不把一个字截成两半 */
export function cutUtf8(s: string, max: number): { text: string; cut: boolean } {
  if (s.length * 3 <= max) return { text: s, cut: false };
  const { read } = enc.encodeInto(s, new Uint8Array(max));
  return read < s.length ? { text: s.slice(0, read), cut: true } : { text: s, cut: false };
}

/** application/json、text/json、application/problem+json 这些 */
export const isJsonType = (type: string): boolean => /[/+](x-)?json$/.test(mediaType(type) ?? '');
function parses(s: string): boolean {
  try { JSON.parse(s.replace(/^\ufeff/, '')); return true; } catch { return false; }
}

/** 请求体那几项 */
function bodyOf(x: Exchange): Pick<ObservedSample, 'body' | 'bodyTruncated' | 'binaryFields'> {
  if (x.body === undefined) return { bodyTruncated: true };
  if (!x.body?.length) return {};
  const bytes = x.body, ct = x.headers.find((h) => h.name.toLowerCase() === 'content-type')?.value ?? '';
  const parts = mediaType(ct) === 'multipart/form-data' ? multipartParts(bytes, ct) : null;
  const text = parts ? textFieldsJson(parts) : utf8Text(bytes);
  if (text === null) return { bodyTruncated: true };
  const files = (parts ?? []).filter((p) => p.text === undefined);
  // 用户选的文件：浏览器给的正文里内容是空的。只有一个时，实际发出的长度减去给了的就是它的长度；有几个分不清
  const empty = files.filter((p) => !p.length).length, missing = x.sentLength === undefined || x.sentLength < bytes.length ? null : x.sentLength - bytes.length;
  const length = (n: number): number | undefined => n || (missing === null ? undefined : !missing ? 0 : empty === 1 ? missing : undefined);
  const c = cutUtf8(text, SAMPLE_BODY_MAX);
  return {
    body: c.text, ...(c.cut ? { bodyTruncated: true } : {}),
    ...(files.length ? { binaryFields: files.map((p) => { const n = length(p.length); return { name: p.name, ...(n !== undefined ? { length: n } : {}) }; }) } : {}),
  };
}

/** 一个请求和它的返回做成一条样例；不是 XHR、Fetch 的，返回的不是 JSON、是空的：null */
export function sampleOf(x: Exchange): RoundSample | null {
  if (x.type !== 'XHR' && x.type !== 'Fetch') return null;
  const o = observedRequest({ method: x.method, type: x.type, url: x.url, headers: x.headers, body: null });
  if (!o || !x.response.trim() || !(isJsonType(x.responseType) || parses(x.response))) return null;
  const r = cutUtf8(x.response, SAMPLE_RESPONSE_MAX), type = mediaType(x.responseType), q = cutUtf8(new URL(x.url).search.slice(1), SAMPLE_BODY_MAX);
  return {
    id: x.id, order: x.order, host: o.host, method: o.method, path: o.path, paramNames: o.paramNames, ...(q.text ? { query: q.text } : {}), ...(q.cut ? { queryTruncated: true } : {}), ...(o.contentType ? { contentType: o.contentType } : {}), ...bodyOf(x),
    status: x.status, ...(type ? { responseContentType: type } : {}), response: r.text, ...(r.cut ? { responseTruncated: true } : {}),
  };
}

/** 去掉这几个名字的参数，别的照原样、先后不变 */
function without(query: string, names: readonly string[]): string {
  const named = (p: string): boolean => { const n = p.split('=')[0]; try { return names.includes(decodeURIComponent(n)); } catch { return names.includes(n); } };
  return names.length ? query.split('&').filter((p) => !named(p)).join('&') : query;
}
/** 写进文件的样子：键的先后照用户给的例子，后台多带的三项、保护脚本加的参数（added）去掉 */
function plain(s: RoundSample, added: readonly string[]): ObservedSample {
  const query = without(String(s.query ?? ''), added);
  return {
    method: String(s.method), path: String(s.path), paramNames: (s.paramNames ?? []).map(String), ...(query ? { query } : {}), ...(s.queryTruncated ? { queryTruncated: true } : {}), ...(s.contentType ? { contentType: String(s.contentType) } : {}),
    ...(s.body !== undefined ? { body: String(s.body) } : {}), ...(s.bodyTruncated ? { bodyTruncated: true } : {}), ...(s.binaryFields?.length ? { binaryFields: s.binaryFields } : {}),
    status: Number(s.status), ...(s.responseContentType ? { responseContentType: String(s.responseContentType) } : {}), response: String(s.response), ...(s.responseTruncated ? { responseTruncated: true } : {}),
  };
}
const sizeOf = (s: ObservedSample): number => enc.encode((s.query ?? '') + (s.body ?? '')).length + enc.encode(s.response).length;
/** 有没有哪一样没存全 */
export const notWhole = (s: ObservedSample): boolean => !!(s.queryTruncated || s.bodyTruncated || s.responseTruncated);

/** samples：存的几条；total：能做样例的接口一共几个；stopped：没存全时，按先后存到第几条、为什么停的；clicked：点开的那个接口留的是哪个请求（编号），没有它的样例是 null */
export interface SamplePick { samples: ObservedSample[]; total: number; stopped: { front: number; by: 'count' | 'bytes' } | null; clicked: string | null }
/**
 * 挑样例。clicked：导出时点开的那个请求，要采的就是它：它的那一条一定留（www.ouyeel.com 的搜索接口排在第 15 个，按先后只留 10 条就没有它了；
 * 别的网站上也有同一个路径的，留它这个网站的），别的照先后补到 10 条、4 MB。
 * opened：点开的那一次自己的（面板在导出时取）。翻页、搜索、换条件都是同一个路径后发的，最先那次常常没有关键词、没有 start
 * （ec.chng.com.cn 首页先发的是 {"type":"113","limit":6}）：有它就用它，排在这个接口第一次出现的地方。added：保护脚本加的参数的名字
 */
export function pickSamples(list: readonly RoundSample[], clicked?: Pick<ObservedRequest, 'host' | 'path'> | null, opened?: RoundSample | null, added: readonly string[] = []): SamplePick {
  const sorted = [...list].sort((a, b) => a.order - b.order), all: RoundSample[] = [];
  const want = opened ?? (clicked ? sorted.find((s) => s.path === clicked.path && s.host === clicked.host) : undefined);
  for (const s of sorted) {
    if (s.path !== want?.path) { if (!all.some((x) => x.path === s.path)) all.push(s); }
    else if (s.host === want.host && !all.includes(want)) all.push(want);
  }
  if (want && !all.includes(want)) all.push(want);
  const samples: ObservedSample[] = [];
  let room = SAMPLE_MAX - (want ? 1 : 0), left = SAMPLES_MAX_BYTES - (want ? sizeOf(want) : 0);
  let stopped: SamplePick['stopped'] = null;
  for (const s of all) {
    const size = s === want || stopped ? 0 : sizeOf(s);
    if (s !== want) {
      if (stopped) continue;
      if (!room || size > left) { stopped = { front: samples.length, by: room ? 'bytes' : 'count' }; continue; }
      room--; left -= size;
    }
    samples.push(plain(s, added));
  }
  return { samples, total: all.length, stopped, clicked: want?.id ?? null };
}
