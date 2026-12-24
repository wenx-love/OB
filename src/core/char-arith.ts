/**
 * 自定义逐字符算术变换：charCode 与短密钥逐字符做 + / - / xor，结果 % 256，再转十六进制或 Base64。
 *
 * 例（mashangpa 第 8 题）：m = OOOoOo(str + time + page, str)，str = "oooooo"：
 *   每个字符 (charCode + 'o') % 256，再转 2 位十六进制。
 *
 * 这里不看函数名、不认站点：用这一页同一个字段的几个请求，从值反推：
 *   - 输出编码：十六进制 / Base64（标准或 URL 写法）；
 *   - 运算：+ / - / xor，密钥逐字符循环，或每 4 个字符一组重新从密钥开头（obfuscator 常见写法）；
 *   - 密钥：脚本里的字面量、页面全局变量的值、请求字段 / 请求头 Base64 解码值 / 请求时间；
 *   - 输入：由常量、请求字段、Base64 解码后的请求头、请求时间拼成（顺序按拼出来的样子，
 *     所有请求共用同一个模板，至少含一个请求相关的片段）。
 * 再用拼出的输入正向重算，必须和线上值逐字相同。
 */
import { base64Bytes, base64Of } from './algo-kit.js';

export type CharArithOp = 'add' | 'sub' | 'xor';
export type CharArithEncoding = 'hex' | 'base64' | 'base64url';
export type CharArithAlign = { kind: 'cycle' } | { kind: 'group'; size: number };

export interface CharArithField { where: string; path: string; field: string; value: string; }
export interface CharArithSample {
  /** 这个字段在这次请求里的值 */
  value: string;
  /** 发请求的时间（毫秒时间戳） */
  time: number;
  /** 这次请求里的其余字段（请求头、地址参数、请求体、Cookie 等） */
  fields: CharArithField[];
}
export interface CharArithConst { text: string; label?: string; }

export type CharArithPart =
  | { kind: 'const'; text: string; isKey?: boolean; label?: string; values: string[] }
  | { kind: 'key'; label?: string; values: string[] }
  | { kind: 'field'; where: string; path: string; field: string; label: string; values: string[] }
  | { kind: 'header-decoded'; field: string; label: string; values: string[] }
  | { kind: 'time'; unit: 'ms' | 's'; label: string; values: string[] };

export interface CharArithMatch {
  encoding: CharArithEncoding;
  op: CharArithOp;
  /** 第一个样本（点了的那个请求）用的密钥 */
  key: string;
  /** 每个样本用的密钥；密钥也可能是随请求变化的时间戳 / 解码后的请求头 / 请求字段 */
  keyValues: string[];
  keyLabel?: string;
  align: CharArithAlign;
  /** 输入怎么拼的（按出现顺序），values 与 samples 一一对应 */
  parts: CharArithPart[];
  inputs: string[];
  outputs: string[];
  sampleCount: number;
}

const MAX_KEY = 64;
const MAX_PARTS = 6;
const MAX_STATES = 40_000;
const HOST_FIELDS = new Set(['body', 'form', 'query']);

/** 解出输出里的每个字节（一个字符一字节），不是这种编码给 null */
function decodeOut(value: string, enc: CharArithEncoding): string | null {
  const v = value.trim();
  if (!v) return null;
  if (enc === 'hex') {
    if (v.length < 2 || v.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(v)) return null;
    let s = '';
    for (let i = 0; i < v.length; i += 2) s += String.fromCharCode(parseInt(v.slice(i, i + 2), 16));
    return s;
  }
  if (!/^[A-Za-z0-9+/_-]+={0,2}$/.test(v)) return null;
  const b = base64Bytes(v);
  if (!b) return null;
  let s = '';
  for (let i = 0; i < b.length; i++) s += String.fromCharCode(b[i]);
  return s;
}

function encodingOf(value: string): CharArithEncoding[] {
  const v = value.trim();
  const out: CharArithEncoding[] = [];
  if (/^[0-9a-fA-F]+$/.test(v) && v.length >= 2 && v.length % 2 === 0) out.push('hex');
  if (/^[A-Za-z0-9+/_-]+={0,2}$/.test(v) && v.length >= 8) {
    if (base64Bytes(v)) { out.push(/[-_]/.test(v) ? 'base64url' : 'base64'); }
    if (out.length === 0 && base64Bytes(v)) out.push('base64');
  }
  return out;
}

function encodeOut(s: string, enc: CharArithEncoding): string | null {
  const bytes = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) bytes[i] = s.charCodeAt(i) & 0xff;
  if (enc === 'hex') return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  let b = base64Of(bytes);
  if (enc === 'base64url') b = b.replace(/\+/g, '-').replace(/\//g, '_');
  return b;
}

function keyCodeAt(key: string, align: CharArithAlign, i: number): number {
  const idx = align.kind === 'cycle' ? i % key.length : (i % align.size) % key.length;
  return key.charCodeAt(idx) & 0xff;
}

function plainOf(out: string, key: string, op: CharArithOp, align: CharArithAlign): string {
  let s = '';
  for (let i = 0; i < out.length; i++) {
    const b = out.charCodeAt(i) & 0xff, k = keyCodeAt(key, align, i);
    const c = op === 'add' ? (b - k + 256) & 0xff : op === 'sub' ? (b + k) & 0xff : b ^ k;
    s += String.fromCharCode(c);
  }
  return s;
}

function applyOp(input: string, key: string, op: CharArithOp, align: CharArithAlign): string {
  let s = '';
  for (let i = 0; i < input.length; i++) {
    const c = input.charCodeAt(i) & 0xff, k = keyCodeAt(key, align, i);
    const b = op === 'add' ? (c + k) & 0xff : op === 'sub' ? (c - k + 256) & 0xff : c ^ k;
    s += String.fromCharCode(b);
  }
  return s;
}

const printableText = (s: string): boolean => {
  if (!s.length || s.length > 128) return false;
  for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); if (c < 0x20 || c === 0x7f) return false; }
  return true;
};

function decodeHeaderText(v: string): string | null {
  const s = v.trim();
  if (s.length < 4 || s.length > 256 || !/^[A-Za-z0-9+/_-]+={0,2}$/.test(s)) return null;
  const b = base64Bytes(s);
  if (!b) return null;
  try {
    const t = new TextDecoder('utf-8', { fatal: true }).decode(b);
    return printableText(t) ? t : null;
  } catch { return null; }
}

function whereLabel(where: string, field: string): string {
  switch (where) {
    case 'body': case 'form': return '请求体字段 ' + field;
    case 'query': return '查询参数 ' + field;
    case 'header': return '请求头 ' + field;
    case 'cookie': return 'Cookie ' + field;
    default: return where + ' 字段 ' + field;
  }
}

interface Role {
  id: string;
  part: (values: string[]) => CharArithPart;
  values: string[];
  rank: number;
  varying: boolean;
  nonConst: boolean;
}

function fieldKey(where: string, path: string): string {
  return where + '\u0000' + (where === 'header' ? path.toLowerCase() : path);
}

/**
 * 识别逐字符算术变换。samples 至少 1 个（同一个字段）；constants 是脚本里的字面量、页面全局变量的值等候选密钥/常量。
 * 返回最先匹配且重算逐字一致的结论，认不出返回 null。
 */
export function detectCharArith(samples: CharArithSample[], constants: CharArithConst[]): CharArithMatch | null {
  if (!samples.length) return null;
  const values = samples.map((s) => s.value.trim());
  if (values.some((v) => !v)) return null;
  if (samples.length > 1 && new Set(values).size === 1) return null; // 值都没变，不靠多请求推断
  const encs = encodingOf(values[0]);
  if (!encs.length) return null;
  const encoding = encs[0];
  const outs = values.map((v) => decodeOut(v, encoding));
  if (outs.some((o) => o === null)) return null;
  const outStrings = outs as string[];
  if (outStrings.some((o) => o.length < 2 || o.length > 4096)) return null;

  // 请求字段：所有样本里都有的字段才当模板片段
  const first = samples[0];
  const fieldRoles: Role[] = [];
  const seenRole = new Set<string>();
  const decodedHeaderValues = new Map<string, string[]>();
  const addRole = (id: string, values: string[], rank: number, nonConst: boolean, part: (vs: string[]) => CharArithPart) => {
    if (seenRole.has(id)) return;
    if (values.some((v) => !v)) return;
    seenRole.add(id);
    fieldRoles.push({ id, values, rank, varying: new Set(values).size > 1, nonConst, part });
  };
  for (const f of first.fields) {
    const k = fieldKey(f.where, f.path);
    const vals: string[] = [];
    let ok = true;
    for (const s of samples) {
      const hit = s.fields.find((g) => fieldKey(g.where, g.path) === k);
      if (!hit || !hit.value) { ok = false; break; }
      vals.push(hit.value);
    }
    if (!ok || vals.some((v) => v.length > 256 || !v.length)) continue;
    const label = whereLabel(f.where, f.field || f.path);
    addRole('field:' + k, vals, HOST_FIELDS.has(f.where) ? 1 : 5, true, (vs) => ({ kind: 'field', where: f.where, path: f.path, field: f.field || f.path, label, values: vs }));
    if (f.where === 'header') {
      const dec = vals.map(decodeHeaderText);
      if (dec.every((x): x is string => x !== null) && !dec.every((x, i) => x === vals[i])) {
        decodedHeaderValues.set(f.path, dec as string[]);
        const allMs = (dec as string[]).every((x) => /^\d{13}$/.test(x));
        const allSec = (dec as string[]).every((x) => /^\d{10}$/.test(x));
        const kind = allMs ? '毫秒时间戳' : allSec ? '秒级时间戳' : '';
        const label2 = '请求头 ' + (f.field || f.path) + ' 的 Base64 解码值' + (kind ? '（' + kind + '）' : '');
        addRole('hdrb64:' + f.path.toLowerCase(), dec as string[], 2, true, (vs) => ({ kind: 'header-decoded', field: f.field || f.path, label: label2, values: vs }));
      }
    }
  }
  // 请求时间
  if (samples.every((s) => Number.isFinite(s.time) && s.time > 0)) {
    const ms = samples.map((s) => String(Math.round(s.time)));
    const sec = samples.map((s) => String(Math.floor(s.time / 1000)));
    addRole('time:ms', ms, 3, true, (vs) => ({ kind: 'time', unit: 'ms', label: '发请求的时间（毫秒）', values: vs }));
    addRole('time:s', sec, 3, true, (vs) => ({ kind: 'time', unit: 's', label: '发请求的时间（秒）', values: vs }));
  }

  // 常量候选（密钥也从这里来；密钥本身也是输入里的常量）
  const consts: { text: string; label?: string; rank: number }[] = [];
  const seenConst = new Set<string>();
  const pushConst = (text: string, label: string | undefined, rank: number) => {
    if (!text || text.length > 128 || seenConst.has(text)) return;
    seenConst.add(text);
    consts.push({ text, ...(label ? { label } : {}), rank });
  };
  for (const c of constants) if (typeof c.text === 'string' && c.text.length <= 128) pushConst(c.text, c.label, 4);
  // 密钥候选：脚本常量、页面全局值在前；请求字段/解码后的头/时间在后（这些每个请求可能取不同的值）
  interface KeyCand { values: string[]; label?: string; rank: number; dynamic: boolean; }
  const keys: KeyCand[] = [];
  const seenKey = new Set<string>();
  const addKey = (values: string[], label: string | undefined, rank: number) => {
    if (!values.length || values.some((v) => !v || v.length > MAX_KEY)) return;
    const sig = values.join('\u0000');
    if (seenKey.has(sig)) return;
    seenKey.add(sig);
    keys.push({ values, ...(label ? { label } : {}), rank, dynamic: new Set(values).size > 1 });
  };
  for (const c of consts) addKey(samples.map(() => c.text), c.label, 0);
  for (const r of fieldRoles) {
    if (r.values.some((v) => v.length > MAX_KEY)) continue;
    const p = r.part(r.values);
    if (p.kind === 'field' || p.kind === 'header-decoded' || p.kind === 'time') addKey(r.values.slice(), p.label, 1);
  }
  if (!keys.length) return null;

  const alignments: CharArithAlign[] = [{ kind: 'cycle' }];
  for (const size of [4, 2, 3, 8]) alignments.push({ kind: 'group', size });
  const ops: CharArithOp[] = ['add', 'sub', 'xor'];

  interface Found { match: CharArithMatch; keyRank: number; keyLen: number; parts: number; }
  let best: Found | null = null;

  outer:
  for (const kc of keys) {
    if (best && best.keyRank === 0 && best.parts <= 3) break; // 已经拿到最自然的结论
    const keyVals = kc.values;
    const keyText = keyVals[0];
    for (const align of alignments) {
      if (best && best.keyRank === 0 && best.parts <= 3) break outer;
      for (const op of ops) {
        if (best && best.keyRank === 0 && best.parts <= 3) break outer;
        const plains = outStrings.map((o, s) => plainOf(o, keyVals[s], op, align));
        // 所有明文中都出现的常量才可能是模板片段
        const roles: Role[] = [];
        const keyRole: Role = { id: 'key', values: keyVals, rank: 0, varying: kc.dynamic, nonConst: false,
          part: (vs) => (kc.dynamic
            ? { kind: 'key', ...(kc.label ? { label: kc.label } : {}), values: vs }
            : { kind: 'const', text: keyText, isKey: true, ...(kc.label ? { label: kc.label } : {}), values: vs }) };
        roles.push(keyRole);
        for (const r of fieldRoles) roles.push(r);
        for (const c of consts) {
          if (!kc.dynamic && c.text === keyText) continue;
          if (!plains.every((p) => p.includes(c.text))) continue;
          roles.push({ id: 'const:' + c.text, values: samples.map(() => c.text), rank: 5, varying: false, nonConst: false,
            part: (vs) => ({ kind: 'const', text: c.text, ...(c.label ? { label: c.label } : {}), values: vs }) });
        }
        roles.sort((a, b) => a.rank - b.rank || b.values[0].length - a.values[0].length);
        const n = plains.length;
        const lens = plains.map((p) => p.length);
        const startKey = lens.map(() => 0).join(',');
        const goalKey = lens.join(',');
        type Node = { pos: number[]; parts: Role[] };
        const queue: Node[] = [{ pos: lens.map(() => 0), parts: [] }];
        const seen = new Set<string>([startKey]);
        let goal: Role[] | null = null;
        for (let qi = 0; qi < queue.length && qi < MAX_STATES && !goal; qi++) {
          const cur = queue[qi];
          if (cur.parts.length >= MAX_PARTS) continue;
          for (const r of roles) {
            let ok = true;
            const next = cur.pos.slice();
            const v0 = r.values[0];
            if (!v0) continue;
            for (let s = 0; s < n; s++) {
              const v = r.values[s];
              if (!v || plains[s].slice(next[s], next[s] + v.length) !== v) { ok = false; break; }
              next[s] += v.length;
            }
            if (!ok) continue;
            const k2 = next.join(',');
            if (seen.has(k2)) continue;
            seen.add(k2);
            const parts = [...cur.parts, r];
            if (k2 === goalKey) { goal = parts; break; }
            if (parts.length < MAX_PARTS) queue.push({ pos: next, parts });
          }
        }
        if (!goal) continue;
        if (!goal.some((r) => r.nonConst)) continue;
        // 正向重算，必须与线上值逐字一致（十六进制不分大小写）
        let ok = true;
        for (let s = 0; s < n; s++) {
          const input = goal.map((r) => r.values[s]).join('');
          const got = encodeOut(applyOp(input, keyVals[s], op, align), encoding);
          const want = values[s];
          if (got === null || (encoding === 'hex' ? got.toLowerCase() !== want.toLowerCase() : got !== want)) { ok = false; break; }
        }
        if (!ok) continue;
        const parts: CharArithPart[] = goal.map((r) => r.part(r.values));
        const inputs = samples.map((_, s) => goal.map((r) => r.values[s]).join(''));
        const match: CharArithMatch = { encoding, op, key: keyText, keyValues: keyVals, ...(kc.label ? { keyLabel: kc.label } : {}), align, parts, inputs, outputs: values, sampleCount: samples.length };
        const partsCount = parts.length;
        const cand: Found = { match, keyRank: kc.rank, keyLen: keyText.length, parts: partsCount };
        const score = (x: Found) => x.parts * 1000 + x.keyRank * 50 - Math.min(50, x.keyLen);
        if (!best || score(cand) < score(best)) best = cand;
        break; // 这个运算已核对成功，不再试别的运算
      }
    }
  }
  return best ? (best as Found).match : null;
}
