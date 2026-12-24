/**
 * 自定义 Base64 字母表的 JSON 封套（如小红书 x-s 的 "XYS_" + 自定义 Base64(JSON)）：
 *   - 在页面脚本里找长度 64、由 Base64 字符组成但不是标准字母表的字符串；
 *   - 用这个字母表把值解成 JSON，展开字段；
 *   - 回到脚本里找生成这个 JSON 的对象字面量，看哪个字段读的是页面全局函数
 *     （例如 x3 = window.mnsv2(...)），再看提供这个全局函数的脚本是不是字节码虚拟机；
 *   - 是的话在依据里写明：核心来自哪个全局函数 / 哪个脚本 / JSVMP 字节码不反编译。
 * 都按结构识别，不写死站点、前缀、字段名或函数名。
 */
import * as t from '@babel/types';
import type { NodePath } from '@babel/traverse';
import { traverse } from './transforms/_common.js';
import { parseCode } from './parser.js';

export interface EnvelopeScript { code: string; label: string; url?: string; }

export interface EnvelopeCore {
  /** JSON 里由这个全局函数生成的字段（如 x3） */
  field: string;
  /** window.mnsv2 / mnsv2 */
  callee: string;
  /** 全局函数名（mnsv2） */
  name: string;
  /** 包着这个调用的函数（如 seccore_signv2） */
  fnName: string;
  scriptIndex: number;
  scriptLabel: string;
  url?: string;
  start: number;
  line: number;
  column: number;
}

export interface EnvelopeProvider {
  label: string;
  url?: string;
  kind: 'vm' | 'js';
  evidence: string;
}

export interface CustomEnvelopeMatch {
  prefix: string;
  alphabet: string;
  json: Record<string, unknown>;
  fields: { key: string; value: string }[];
  /** 自定义字母表写在哪份脚本里 */
  alphabetScript: string;
  core?: EnvelopeCore;
  provider?: EnvelopeProvider;
}

interface Alphabet { alphabet: string; scriptIndex: number; label: string; }
const alphabetCache = new Map<string, Alphabet[]>();
const STD64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const URL64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const HOSTS = new Set(['window', 'globalThis', 'self']);

function alphabetsIn(code: string, scriptIndex: number, label: string): Alphabet[] {
  const key = scriptIndex + ':' + code.length + ':' + label;
  const hit = alphabetCache.get(key);
  if (hit) return hit;
  const out: Alphabet[] = [];
  const seen = new Set<string>();
  const re = /['"`]([A-Za-z0-9+/]{64}|[A-Za-z0-9_-]{64})['"`]/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(code))) {
    const a = m[1];
    if (seen.has(a) || new Set(a).size !== 64) continue;
    const set = [...a].sort().join('');
    if (set !== [...STD64].sort().join('') && set !== [...URL64].sort().join('')) continue;
    if (a === STD64 || a === URL64) continue;
    seen.add(a);
    out.push({ alphabet: a, scriptIndex, label });
    if (out.length >= 4) break;
  }
  if (alphabetCache.size >= 64) alphabetCache.delete(alphabetCache.keys().next().value as string);
  alphabetCache.set(key, out);
  return out;
}

function decodeCustomB64(s: string, alphabet: string): Uint8Array | null {
  const clean = s.replace(/=+$/, '');
  if (!clean || clean.length % 4 === 1) return null;
  const map = new Map<string, number>();
  for (let i = 0; i < alphabet.length; i++) map.set(alphabet[i], i);
  const bytes: number[] = [];
  let acc = 0, bits = 0;
  for (const ch of clean) {
    const v = map.get(ch);
    if (v === undefined) return null;
    acc = ((acc << 6) | v) & 0xffffff;
    bits += 6;
    if (bits >= 8) { bits -= 8; bytes.push((acc >> bits) & 0xff); }
  }
  return Uint8Array.from(bytes);
}

function decodeJsonEnvelope(value: string, script: EnvelopeScript, alphabets: Alphabet[]): { prefix: string; json: Record<string, unknown>; alphabet: string; label: string } | null {
  const v = value.trim();
  if (v.length < 16) return null;
  for (const a of alphabets) {
    const maxSplit = Math.min(16, v.length - 8);
    for (let split = 0; split <= maxSplit; split++) {
      const body = v.slice(split);
      if (!body || body.length % 4 === 1) continue;
      if (!/^[A-Za-z0-9+/_-]+={0,2}$/.test(body)) continue;
      const bytes = decodeCustomB64(body, a.alphabet);
      if (!bytes || bytes.length < 8 || bytes.length > 2_000_000) continue;
      let text: string;
      try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes).trim(); } catch { continue; }
      if (!text.startsWith('{') || !text.endsWith('}')) continue;
      let parsed: unknown;
      try { parsed = JSON.parse(text); } catch { continue; }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) continue;
      const json = parsed as Record<string, unknown>;
      if (Object.keys(json).length < 2) continue;
      return { prefix: v.slice(0, split), json, alphabet: a.alphabet, label: a.label };
    }
  }
  return null;
}

function staticKey(k: t.Node, computed: boolean): string | null {
  if (!computed && t.isIdentifier(k)) return k.name;
  if (t.isStringLiteral(k) || t.isNumericLiteral(k)) return String(k.value);
  return null;
}

function fnNameOf(fn: NodePath<t.Function>): string {
  const n: any = fn.node;
  if (n.id && t.isIdentifier(n.id)) return n.id.name;
  const p = fn.parentPath;
  if (p?.isVariableDeclarator() && t.isIdentifier(p.node.id)) return p.node.id.name;
  if (p?.isAssignmentExpression()) {
    const l = p.node.left;
    if (t.isIdentifier(l)) return l.name;
    if (t.isMemberExpression(l)) return staticKey(l.property, l.computed) ?? '';
  }
  if ((fn.isObjectMethod() || fn.isClassMethod()) && n.key) return staticKey(n.key, n.computed) ?? '';
  if (p?.isObjectProperty()) return staticKey(p.node.key, p.node.computed) ?? '';
  return '';
}

function globalCallee(call: t.CallExpression, scope: NodePath['scope']): { callee: string; name: string } | null {
  const c = call.callee;
  if (t.isMemberExpression(c) && !c.computed && t.isIdentifier(c.property)) {
    if (t.isIdentifier(c.object) && HOSTS.has(c.object.name) && !scope.getBinding(c.object.name)) {
      return { callee: c.object.name + '.' + c.property.name, name: c.property.name };
    }
    return null;
  }
  if (t.isIdentifier(c) && !scope.getBinding(c.name)) return { callee: c.name, name: c.name };
  return null;
}

const coreCache = new Map<string, Omit<EnvelopeCore, 'scriptIndex' | 'scriptLabel' | 'url'> | null>();

/** 找对象字面量里读页面全局函数的字段（如 x3: v 且 v = window.mnsv2(...)） */
function findCoreCall(script: EnvelopeScript, scriptIndex: number, json: Record<string, unknown>, prefix: string): EnvelopeCore | null {
  const keys = Object.keys(json);
  const candidates = script.code.includes(prefix || 'JSON.stringify') ? [script] : [];
  if (!candidates.length) return null;
  const ck = script.code.length + '|' + prefix + '|' + keys.join(',');
  if (coreCache.has(ck)) {
    const hit = coreCache.get(ck);
    return hit ? { ...hit, scriptIndex, scriptLabel: script.label, ...(script.url ? { url: script.url } : {}) } : null;
  }
  if (coreCache.size >= 32) coreCache.delete(coreCache.keys().next().value as string);
  let ast: t.File;
  try { ast = parseCode(script.code); } catch { return null; }
  let best: { score: number; core: EnvelopeCore } | null = null;
  traverse(ast, {
    ObjectExpression(p: NodePath<t.ObjectExpression>) {
      let matches = 0;
      const props: { key: string; value: t.Node; path: NodePath }[] = [];
      for (const prop of p.node.properties) {
        if (!t.isObjectProperty(prop)) continue;
        const key = staticKey(prop.key, prop.computed);
        if (!key || !(key in json)) continue;
        matches++;
        props.push({ key, value: prop.value, path: (p.get('properties') as unknown as NodePath[]).find((q) => q.node === prop)! });
      }
      if (matches < Math.max(2, Math.min(4, keys.length - 2))) return;
      const fn = p.getFunctionParent();
      for (const { key, value, path } of props) {
        let call: t.CallExpression | null = null;
        let scope = path.scope;
        if (t.isCallExpression(value)) call = value;
        else if (t.isIdentifier(value)) {
          const b = path.scope.getBinding(value.name);
          if (b && b.path.isVariableDeclarator() && t.isCallExpression(b.path.node.init)) {
            call = b.path.node.init;
            scope = b.path.scope;
          }
        }
        if (!call) continue;
        const g = globalCallee(call, scope);
        if (!g) continue;
        const vlen = typeof json[key] === 'string' ? (json[key] as string).length : 0;
        const score = matches * 1000 + vlen;
        if (best && best.score >= score) continue;
        best = {
          score,
          core: {
            field: key, callee: g.callee, name: g.name,
            fnName: fn ? fnNameOf(fn) : '',
            scriptIndex, scriptLabel: script.label, ...(script.url ? { url: script.url } : {}),
            start: call.start ?? 0,
            line: call.loc?.start.line ?? 0,
            column: call.loc?.start.column ?? -1,
          },
        };
      }
    },
  } as any);
  const found = best as { score: number; core: EnvelopeCore } | null;
  if (found) {
    const { scriptIndex: _i, scriptLabel: _l, url: _u, ...rest } = found.core;
    coreCache.set(ck, rest);
    return found.core;
  }
  coreCache.set(ck, null);
  return null;
}

function staticDefines(code: string, name: string): boolean {
  const n = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp('(?:function\\s+' + n + '\\b|(?:var|let|const)\\s+' + n + '\\b|(?:window|globalThis|self)\\s*(?:\\.\\s*' + n + '|\\[\\s*[\'"]' + n + '[\'"]\\s*\\])\\s*=|(?:^|[^\\w$])' + n + '\\s*=\\s*(?:async\\s*)?(?:function\\b|\\())').test(code);
}

/** 字节码虚拟机（JSVMP 风格）的通用特征：脚本里有很长的十六进制/编码字节码串 */
function vmEvidence(code: string): string | null {
  let run = 0;
  for (const m of code.matchAll(/[0-9a-fA-F]{256,}/g)) run = Math.max(run, m[0].length);
  if (run >= 1024) return '含 ' + run + ' 个字符的十六进制字节码';
  let b64 = 0;
  for (const m of code.matchAll(/[A-Za-z0-9+/]{2048,}={0,2}/g)) b64 = Math.max(b64, m[0].length);
  if (b64 >= 2048) return '含 ' + b64 + ' 个字符的编码字节码';
  return null;
}

function findProvider(core: EnvelopeCore, scripts: EnvelopeScript[]): EnvelopeProvider | undefined {
  for (let i = 0; i < scripts.length; i++) {
    if (i === core.scriptIndex) continue;
    const sc = scripts[i];
    if (staticDefines(sc.code, core.name)) return { label: sc.label, ...(sc.url ? { url: sc.url } : {}), kind: 'js', evidence: '脚本里定义了全局函数 ' + core.name };
  }
  let best: { sc: EnvelopeScript; ev: string; len: number } | null = null;
  // 先在小脚本里找（安全 SDK / 虚拟机脚本通常几十 KB）；大 bundle 里偶尔带编码数据，不要误当成虚拟机
  const small = scripts.map((sc, i) => ({ sc, i })).filter((x) => x.i !== core.scriptIndex && x.sc.code.length <= 800_000);
  const pool = small.length ? small : scripts.map((sc, i) => ({ sc, i })).filter((x) => x.i !== core.scriptIndex);
  for (const { sc } of pool) {
    const ev = vmEvidence(sc.code);
    if (!ev) continue;
    const len = Math.max(0, ...(sc.code.match(/[0-9a-fA-F]{1024,}/g) ?? []).map((x) => x.length));
    if (!best || len > best.len) best = { sc, ev, len };
  }
  if (best) {
    return {
      label: best.sc.label, ...(best.sc.url ? { url: best.sc.url } : {}), kind: 'vm',
      evidence: best.sc.label + ' ' + best.ev + '，是字节码虚拟机（JSVMP 字节码，不反编译；插件只识别，不还原核心算法）',
    };
  }
  return undefined;
}

export function detectCustomJsonEnvelope(value: string, scripts: EnvelopeScript[]): CustomEnvelopeMatch | null {
  const v = value.trim();
  if (!v || v.length < 16) return null;
  let dec: ReturnType<typeof decodeJsonEnvelope> | null = null;
  for (let i = 0; i < scripts.length && !dec; i++) {
    const sc = scripts[i];
    const alphas = alphabetsIn(sc.code, i, sc.label);
    if (!alphas.length) continue;
    dec = decodeJsonEnvelope(v, sc, alphas);
  }
  if (!dec) return null;
  const fields = Object.entries(dec.json).map(([key, val]) => ({ key, value: typeof val === 'string' ? val : JSON.stringify(val) }));
  // 字母表可能写在一个公共脚本里，生成 JSON 的代码在另一个脚本里：都要找
  let core: EnvelopeCore | undefined;
  let bestScore = -1;
  for (let i = 0; i < scripts.length; i++) {
    const c = findCoreCall(scripts[i], i, dec.json, dec.prefix);
    if (!c) continue;
    const vlen = typeof dec.json[c.field] === 'string' ? (dec.json[c.field] as string).length : 0;
    const score = vlen + (c.callee.includes('.') ? 100000 : 0);
    if (score > bestScore) { bestScore = score; core = c; }
  }
  const provider = core ? findProvider(core, scripts) : undefined;
  return {
    prefix: dec.prefix, alphabet: dec.alphabet, json: dec.json, fields,
    alphabetScript: dec.label, ...(core ? { core } : {}), ...(provider ? { provider } : {}),
  };
}
