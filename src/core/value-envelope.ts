/**
 * 2026-12-07 用户（请求页四站实测）：有的字段值是「前缀 + Base64 包着的一段 JSON」，Base64 的字母表可能换过顺序
 * （脚本里一个 64 个字符的字面量）。整个值重算不出来时，面板只写了「不确定」，没把这一层拆开。
 *
 * 这里只做两件确定的事：解码、看形状。
 *   - 前缀：开头到某个分隔符（_ - . : | ~ ! @ # $ * , ; = 空格）为止的一小段，没有也行；
 *   - 字母表：先试标准的两种（+/ 和 -_），再试脚本里找到的、把这 64 个字符换了顺序的字面量（base64Tables）；
 *   - 解出来的字节是一段 UTF-8 的 JSON（对象或数组）才算；列出里面的字段和各自的样子（长度、十六进制、时间戳……）。
 * 不认算法：里面哪个字段是摘要、怎么算的，要在本地重算对上才说（field-verdict.ts），这里只说长度对得上哪些摘要。
 * 不认某个网站、某个字段名。
 */
import { valueShape, digestsOfSize } from './field-verdict.js';
import { timestampUnit } from './request-secrets.js';

const STD = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const URL_SAFE = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const STD_SET = new Set(STD);
const URL_SET = new Set(URL_SAFE);
/** 前缀到这些字符为止 */
const SEPARATORS = new Set('_-.:|~!@#$*,;= ');
/** 前缀最长多少个字符（连分隔符）；包着的那一段最短多少个字符（{"a":1} 的 Base64 是 12 个） */
const PREFIX_MAX = 24;
const BODY_MIN = 12;
/** 值太长的不看（请求头、参数里的信封没有这么长的） */
const VALUE_MAX = 65536;
/** 最多列多少个字段、嵌套看几层 */
const FIELDS_MAX = 40;
const DEPTH_MAX = 4;

export interface EnvelopeField {
  /** 字段路径：嵌套的写成 a.b、a[0] */
  path: string;
  type: 'string' | 'number' | 'boolean' | 'null' | 'object' | 'array';
  /** 值的文字：字符串原样，数字、布尔、null 是 JSON 的写法；空对象、空数组（或太深没再往里看的）是 {} / [] / {…} / […] */
  value: string;
}

export interface Envelope {
  /** 前缀（连分隔符）；没有是空串 */
  prefix: string;
  /** 包着的那一段用的字母表：标准的、URL 写法的，或脚本里换过顺序的 */
  alphabet: 'standard' | 'url' | 'custom';
  /** 换过顺序的字母表（64 个字符）；标准的两种不给 */
  table?: string;
  /** 解码出来的 JSON 文本 */
  text: string;
  fields: EnvelopeField[];
  /** 没列出来的字段数 */
  more: number;
}

/**
 * 代码里把 Base64 的 64 个字符换了顺序的字面量：正好 64 个互不相同的字符，都在标准字母表（+/ 或 -_）里，
 * 顺序和标准的不一样；后面跟一个 = 的（填充字符写在一起）也算。同一张表只给第一次出现的位置
 */
export function base64Tables(code: string): { table: string; at: number }[] {
  const out: { table: string; at: number }[] = [];
  const seen = new Set<string>();
  const re = /(["'`])([A-Za-z0-9+/_-]{64})=?\1/g;
  for (let m = re.exec(code); m; m = re.exec(code)) {
    const table = m[2];
    if (table === STD || table === URL_SAFE || seen.has(table)) continue;
    const set = new Set(table);
    if (set.size !== 64) continue;
    let std = true, url = true;
    for (const c of set) { if (!STD_SET.has(c)) std = false; if (!URL_SET.has(c)) url = false; }
    if (!std && !url) continue;
    seen.add(table);
    out.push({ table, at: m.index + 1 });
  }
  return out;
}

/** 按字母表把 Base64 解成字节：字符不在表里、长度不对（余 1）给 null。末尾的 = 填充去掉再解 */
function decodeWith(body: string, table: string): Uint8Array | null {
  const text = body.replace(/=+$/, '');
  if (text.length % 4 === 1) return null;
  const index = new Map<string, number>();
  for (let i = 0; i < table.length; i++) index.set(table[i], i);
  const out = new Uint8Array(Math.floor(text.length * 3 / 4));
  let acc = 0, bits = 0, n = 0;
  for (let i = 0; i < text.length; i++) {
    const x = index.get(text[i]);
    if (x === undefined) return null;
    acc = (acc << 6) | x;
    bits += 6;
    if (bits >= 8) { bits -= 8; out[n++] = (acc >> bits) & 0xff; acc &= (1 << bits) - 1; }
  }
  return out;
}

/** 字节是一段 UTF-8 的 JSON 对象或数组（至少有一项）：给文本和解析出来的值 */
function jsonOf(bytes: Uint8Array): { text: string; json: object } | null {
  let text: string;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { return null; }
  const head = text.trimStart()[0];
  if (head !== '{' && head !== '[') return null;
  let json: unknown;
  try { json = JSON.parse(text); } catch { return null; }
  if (json === null || typeof json !== 'object') return null;
  if ((Array.isArray(json) ? json.length : Object.keys(json).length) === 0) return null;
  return { text, json };
}

function flatten(json: object): { fields: EnvelopeField[]; more: number } {
  const fields: EnvelopeField[] = [];
  let more = 0;
  const put = (f: EnvelopeField): void => { if (fields.length < FIELDS_MAX) fields.push(f); else more++; };
  const walk = (v: unknown, path: string, depth: number): void => {
    if (v === null) { put({ path, type: 'null', value: 'null' }); return; }
    if (typeof v === 'string') { put({ path, type: 'string', value: v }); return; }
    if (typeof v === 'number' || typeof v === 'boolean') { put({ path, type: typeof v as 'number' | 'boolean', value: String(v) }); return; }
    if (typeof v !== 'object') return;
    const arr = Array.isArray(v);
    const keys = arr ? (v as unknown[]).map((_x, i) => i) : Object.keys(v as object);
    if (keys.length === 0 || depth >= DEPTH_MAX) { put({ path, type: arr ? 'array' : 'object', value: keys.length === 0 ? (arr ? '[]' : '{}') : arr ? '[…]' : '{…}' }); return; }
    for (const k of keys) {
      const sub = arr ? path + '[' + k + ']' : path ? path + '.' + k : String(k);
      walk((v as any)[k], sub, depth + 1);
    }
  };
  walk(json, '', 0);
  return { fields, more };
}

/** 包着的那一段只能是 Base64 的字符（两种写法的都算，末尾可以有 =） */
const BODY = /^[A-Za-z0-9+/_-]+={0,2}$/;
/** 可能的前缀：没有，或到开头一小段里的每个分隔符为止（短的在前） */
function prefixesOf(v: string): string[] {
  const out = [''];
  for (let i = 0; i < v.length - BODY_MIN && i < PREFIX_MAX; i++) if (SEPARATORS.has(v[i])) out.push(v.slice(0, i + 1));
  return out;
}

/** 值有没有可能是信封：去掉可能的前缀之后，剩下的全是 Base64 的字符。要不要去脚本里找换过顺序的字母表，先用它看一眼 */
export function couldBeEnvelope(value: string): boolean {
  const v = value.trim();
  if (v.length < BODY_MIN || v.length > VALUE_MAX) return false;
  return prefixesOf(v).some((p) => BODY.test(v.slice(p.length)));
}

/**
 * 值是「前缀 + Base64 包着的 JSON」时把它拆开；不是给 null。
 * tables：脚本里找到的换过顺序的字母表（base64Tables），标准的两种不用给。先试没有前缀、标准字母表，再试短的前缀、别的字母表
 */
export function openEnvelope(value: string, tables: readonly string[] = []): Envelope | null {
  const v = value.trim();
  if (v.length < BODY_MIN || v.length > VALUE_MAX) return null;
  const prefixes = prefixesOf(v);
  const kinds: { alphabet: Envelope['alphabet']; table: string }[] = [
    { alphabet: 'standard', table: STD }, { alphabet: 'url', table: URL_SAFE },
    ...tables.filter((x) => x.length === 64 && x !== STD && x !== URL_SAFE).map((table) => ({ alphabet: 'custom' as const, table })),
  ];
  for (const k of kinds) {
    for (const prefix of prefixes) {
      const body = v.slice(prefix.length);
      // 有别的字符的不解（省得每张表都白走一遍）
      if (!BODY.test(body)) continue;
      const bytes = decodeWith(body, k.table);
      const got = bytes && jsonOf(bytes);
      if (!got) continue;
      const { fields, more } = flatten(got.json);
      return { prefix, alphabet: k.alphabet, ...(k.alphabet === 'custom' ? { table: k.table } : {}), text: got.text, fields, more };
    }
  }
  return null;
}

/**
 * 信封里一个字段的样子（显示用）：时间戳（near：发请求的时间，和它差不到一天才认）、十六进制 / Base64 的长度和字节数。
 * 字节数正好是某种标准摘要的输出长度时只说「长度对得上」，不说它就是哪种摘要
 */
export function envelopeFieldShape(f: EnvelopeField, near?: number): string {
  if (f.type === 'null') return 'null';
  if (f.type === 'boolean') return '布尔值';
  if (f.type === 'object' || f.type === 'array') return f.value === '{}' ? '空对象' : f.value === '[]' ? '空数组' : f.type === 'array' ? '数组（里面没再展开）' : '对象（里面没再展开）';
  if (f.value === '') return '空字符串';
  const unit = near === undefined ? null : timestampUnit(f.value, near);
  if (unit) return f.value.length + ' 位数字，' + unit + '时间戳（和发这个请求的时间差不到一天）';
  if (f.type === 'number') return '数字';
  const shape = valueShape(f.value, near);
  // 和返回内容的格式提示一致，20 字节本身不提供算法证据。
  if (shape.bytes?.length === 20) return shape.text;
  const sized = shape.bytes ? digestsOfSize(shape.bytes.length) : [];
  return shape.text + (sized.length ? '（' + sized.join('、') + ' 的输出是这么长，只凭长度定不了）' : '');
}
