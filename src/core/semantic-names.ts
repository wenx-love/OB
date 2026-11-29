/**
 * Phase 5（2026-11-29）：变量语义命名，只按「线上实际发出的值」命名。
 *
 * 依据（web-protocol-recovery 的取证纪律）：
 *   - 以线上为准（decoy-and-real-request）：变量叫什么，看它的值在实际发出的请求里落在哪个字段，而不是看源码里像流向哪里；
 *   - 一个字段名不等于一个写入者（multi-writer-field）：同一个变量的值等于两个不同字段时不挑一个顺眼的，标为冲突、不改名；
 *   - 只留可复查的事实（minimal-verifiable-facts）：证据只记字段名、请求方法与路径、值的长度和匹配方式，不记原值。
 *
 * 流程：用户断点暂停时，面板读暂停帧作用域里的字符串值（PauseValue），按暂停位置在原文 AST 里找到它们的声明（resolvePauseBindings）；
 * 页面发出的请求（DevTools 网络记录）拆成字段（extractWireFields）；二者的值相等即一条证据（matchPauseValues）。
 * planSemanticNames 按证据决定：
 *   named       值与且只与一个字段完全相等：改成该字段名（右栏声明处注明原名与证据）；
 *   speculative 只有包含关系（变量值是字段的一部分，或反之）：不改名，注释里标「推测」；
 *   conflict    值完全等于两个以上不同字段：不改名，注释里列出。
 * applySemanticNames 在还原视图的派生 AST 上执行；改名不改变程序行为（见各项拒绝条件），否则只加注释。
 */
import * as t from '@babel/types';
import type { NodePath, Binding, Scope } from '@babel/traverse';
import type { File } from '@babel/types';
import { traverse } from './transforms/_common.js';
import type { CdpPosition } from './capture-plan.js';

// ── 请求字段 ──

export type WireWhere = 'body' | 'form' | 'query' | 'header' | 'raw-body';

export interface WireField {
  where: WireWhere;
  /** 字段路径：JSON 正文嵌套时用 a.b / a[0]；整段正文为 (正文) */
  path: string;
  /** 用来起名的字段名：路径的最后一段 */
  field: string;
  value: string;
}

/** HAR 里的请求部分（chrome.devtools.network 的 request.request） */
export interface WireRequestLike {
  method: string;
  url: string;
  headers?: { name: string; value: string }[];
  queryString?: { name: string; value: string }[];
  postData?: { mimeType?: string; text?: string; params?: { name: string; value?: string }[] };
}

/** 浏览器自己写的请求头：值与某个变量相等也不说明是这个变量写进去的 */
const BROWSER_HEADERS = new Set([
  'cookie', 'user-agent', 'accept', 'accept-language', 'accept-encoding', 'referer', 'origin', 'host', 'connection',
  'content-length', 'cache-control', 'pragma', 'priority', 'upgrade-insecure-requests', 'dnt', 'te',
]);
const MAX_FIELDS = 500;
const RAW_BODY = '(正文)';

export function extractWireFields(req: WireRequestLike): WireField[] {
  const out: WireField[] = [];
  const add = (where: WireWhere, path: string, field: string, value: unknown) => {
    if (out.length >= MAX_FIELDS) return;
    if (typeof value === 'number' && Number.isFinite(value)) value = String(value);
    if (typeof value !== 'string') return;
    out.push({ where, path, field, value });
  };
  for (const h of req.headers ?? []) {
    const n = h.name.toLowerCase();
    if (n.startsWith(':') || n.startsWith('sec-') || BROWSER_HEADERS.has(n)) continue;
    add('header', h.name, h.name, h.value);
  }
  let query = req.queryString;
  if (!query) {
    try { const sp = new URL(req.url).searchParams; const q: { name: string; value: string }[] = []; sp.forEach((value, name) => { q.push({ name, value }); }); query = q; } catch { query = []; }
  }
  for (const q of query) add('query', q.name, q.name, q.value);
  const pd = req.postData;
  const text = pd?.text;
  if (typeof text === 'string' && text.length > 0) {
    add('raw-body', RAW_BODY, RAW_BODY, text);
    let json: unknown = undefined;
    const trimmed = text.trim();
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) { try { json = JSON.parse(trimmed); } catch { /* 不是 JSON */ } }
    if (json !== undefined) {
      const walk = (v: unknown, path: string, field: string, depth: number) => {
        if (depth > 6 || out.length >= MAX_FIELDS) return;
        if (Array.isArray(v)) v.forEach((x, i) => walk(x, path + '[' + i + ']', field, depth + 1));
        else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) walk(x, path ? path + '.' + k : k, k, depth + 1);
        else if (path) add('body', path, field, v);
      };
      walk(json, '', '', 0);
    } else if (/x-www-form-urlencoded/i.test(pd?.mimeType ?? '') || /^[^=&\s]+=[^&]*(&[^=&\s]+=[^&]*)*$/.test(trimmed)) {
      try { new URLSearchParams(trimmed).forEach((v, k) => add("form", k, k, v)); } catch { /* ignore */ }
    }
  }
  return out;
}

/** 请求的标签：方法 + 路径（不含查询串，不含主机之外的东西） */
export function requestLabel(req: WireRequestLike): string {
  let path = req.url;
  try { path = new URL(req.url).pathname; } catch { /* keep */ }
  return req.method.toUpperCase() + ' ' + path;
}

// ── 值是否有区分度 ──

const STOP_VALUES = new Set(['undefined', 'null', 'true', 'false', 'object', 'function', 'string', 'number', 'NaN', 'Infinity', '[object Object]']);

/** 值够长、够杂，相等不太可能是巧合 */
export function informative(v: string): boolean {
  if (v.length < 6 || STOP_VALUES.has(v)) return false;
  if (/^(.)\1*$/.test(v)) return false;
  if (/^\d+$/.test(v) && v.length < 10) return false;
  if (new Set(v).size < 4) return false;
  return true;
}

// ── 暂停时的变量值 → 原文里的声明 ──

export interface PauseValue {
  /** CDP 作用域类型：local / block / closure / catch / script / global */
  scope: string;
  name: string;
  value: string;
  /** 值被截断（只能做前缀比较，不能当作完全相等） */
  truncated?: boolean;
}

export interface ResolvedPauseValue extends PauseValue {
  /** 声明该变量的标识符在原文里的偏移 */
  declStart: number;
}

const fnScope = (s: Scope): Scope => s.getFunctionParent() ?? s.getProgramParent();

/** 原文 AST 中包含 pos（CDP 行列，从 0 开始）的最内层节点的路径 */
function innermostAt(ast: File, pos: CdpPosition): NodePath | null {
  const line = pos.lineNumber + 1;
  const col = pos.columnNumber;
  const inside = (n: t.Node): boolean => {
    const l = n.loc;
    if (!l) return false;
    const afterStart = line > l.start.line || (line === l.start.line && col >= l.start.column);
    const beforeEnd = line < l.end.line || (line === l.end.line && col < l.end.column);
    return afterStart && beforeEnd;
  };
  let best: NodePath | null = null;
  traverse(ast, {
    enter(p: NodePath) {
      if (!inside(p.node)) { p.skip(); return; }
      best = p;
    },
  } as any);
  return best;
}

/**
 * 按暂停位置把作用域里的变量对到原文的声明上。values 按 CDP 作用域链的顺序（内层在前）：同名只取第一个（内层遮蔽外层）。
 * 对不上的（Babel 解析不到、作用域层级与 CDP 不一致、被截断）不返回。
 */
export function resolvePauseBindings(ast: File, pos: CdpPosition, values: PauseValue[]): ResolvedPauseValue[] {
  const at = innermostAt(ast, pos);
  if (!at) return [];
  const here = fnScope(at.scope);
  const seen = new Set<string>();
  const out: ResolvedPauseValue[] = [];
  for (const v of values) {
    if (seen.has(v.name)) continue;
    seen.add(v.name);
    if (v.scope === 'global' || v.scope === 'script' || v.scope === 'with') continue;
    const b = at.scope.getBinding(v.name);
    if (!b || typeof b.identifier.start !== 'number') continue;
    const own = fnScope(b.scope);
    // local/block/catch：声明在暂停所在的函数里；closure：声明在外层函数里
    if (v.scope === 'closure' ? own === here : own !== here) continue;
    out.push({ ...v, declStart: b.identifier.start });
  }
  return out;
}

// ── 匹配 ──

export type MatchKind = 'exact' | 'value-in-field' | 'field-in-value';

export interface NameEvidence {
  declStart: number;
  original: string;
  where: WireWhere;
  path: string;
  field: string;
  request: string;
  match: MatchKind;
  length: number;
  pauseId: number;
}

const MIN_PART = 16;

/** 一次暂停的变量值与一个请求的字段逐个比较 */
export function matchPauseValues(pauseId: number, values: ResolvedPauseValue[], request: string, fields: WireField[]): NameEvidence[] {
  const out: NameEvidence[] = [];
  for (const v of values) {
    if (!informative(v.value)) continue;
    for (const f of fields) {
      let match: MatchKind | null = null;
      if (!v.truncated && f.value === v.value) match = 'exact';
      else if (v.value.length >= MIN_PART && f.value.length > v.value.length && f.value.includes(v.value)) match = 'value-in-field';
      else if (!v.truncated && f.value.length >= MIN_PART && informative(f.value) && v.value.length > f.value.length && v.value.includes(f.value)) match = 'field-in-value';
      else if (v.truncated && v.value.length >= MIN_PART && f.value.startsWith(v.value)) match = 'value-in-field';
      if (!match) continue;
      out.push({ declStart: v.declStart, original: v.name, where: f.where, path: f.path, field: f.field, request, match, length: f.value.length, pauseId });
    }
  }
  return out;
}

// ── 命名计划 ──

export type SemanticStatus = 'named' | 'speculative' | 'conflict';

export interface SemanticPlanItem {
  declStart: number;
  original: string;
  status: SemanticStatus;
  /** 只有 named 有：建议的阅读名（还要经过 applySemanticNames 的冲突检查） */
  name: string | null;
  /** 证据摘要：字段、位置、请求、匹配方式、断点次数 */
  facts: string[];
}

const WHERE_LABEL: Record<WireWhere, string> = { body: '正文字段', form: '表单字段', query: '查询参数', header: '请求头', 'raw-body': '整段正文' };

const fieldKey = (e: NameEvidence) => e.request + '|' + e.where + '|' + e.path;
const fieldText = (e: NameEvidence) => e.request + ' 的' + WHERE_LABEL[e.where] + (e.where === 'raw-body' ? '' : ' ' + e.path);

/** 字段名 → 合法的阅读名（camelCase）；整段正文叫 requestBody */
export function readingName(e: Pick<NameEvidence, 'where' | 'field'>): string {
  if (e.where === 'raw-body') return 'requestBody';
  const parts = e.field.split(/[^A-Za-z0-9_$]+/).filter(Boolean);
  if (parts.length === 0) return '';
  let s = parts.map((p, i) => (i === 0 ? p.charAt(0).toLowerCase() + p.slice(1) : p.charAt(0).toUpperCase() + p.slice(1))).join('');
  if (/^\d/.test(s)) s = '_' + s;
  if (!t.isValidIdentifier(s, true) || ['arguments', 'eval', 'undefined', 'NaN', 'Infinity'].includes(s)) s = s + '_';
  return t.isValidIdentifier(s, true) ? s : '';
}

export function planSemanticNames(evidence: NameEvidence[]): SemanticPlanItem[] {
  const byBinding = new Map<number, NameEvidence[]>();
  for (const e of evidence) { if (!byBinding.has(e.declStart)) byBinding.set(e.declStart, []); byBinding.get(e.declStart)!.push(e); }
  const out: SemanticPlanItem[] = [];
  for (const [declStart, list] of [...byBinding].sort((a, b) => a[0] - b[0])) {
    const exact = new Map<string, NameEvidence[]>();
    const partial = new Map<string, NameEvidence[]>();
    for (const e of list) {
      const m = e.match === 'exact' ? exact : partial;
      if (!m.has(fieldKey(e))) m.set(fieldKey(e), []);
      m.get(fieldKey(e))!.push(e);
    }
    const pauses = (es: NameEvidence[]) => new Set(es.map((e) => e.pauseId)).size;
    const original = list[0].original;
    // 同一个值也作为整段正文发出时（正文就是这一个值），按字段算，不算两个写入者
    const exactKeys = [...exact.keys()];
    const distinctNames = new Set(exactKeys.map((k) => readingName(exact.get(k)![0])).filter(Boolean));
    if (exactKeys.length > 0 && distinctNames.size === 1) {
      const name = [...distinctNames][0];
      out.push({ declStart, original, status: 'named', name, facts: exactKeys.map((k) => { const g = exact.get(k)!; return '值等于 ' + fieldText(g[0]) + '（' + g[0].length + ' 字符，' + pauses(g) + ' 次断点观测）'; }) });
    } else if (exactKeys.length > 0) {
      out.push({ declStart, original, status: 'conflict', name: null, facts: exactKeys.map((k) => '值等于 ' + fieldText(exact.get(k)![0])) });
    } else {
      // 同一个请求里已经落到正文的某个字段时，「出现在整段正文」是重复信息
      const groups = [...partial.values()];
      const inField = new Set(groups.filter((g) => g[0].where !== 'raw-body').map((g) => g[0].request));
      out.push({
        declStart, original, status: 'speculative', name: null,
        facts: groups.filter((g) => !(g[0].where === 'raw-body' && inField.has(g[0].request))).map((g) => (g[0].match === 'value-in-field' ? '值出现在 ' : '值包含 ') + fieldText(g[0]) + '（' + pauses(g) + ' 次断点观测）'),
      });
    }
  }
  return out;
}

// ── 在还原视图的派生 AST 上执行 ──

export interface SemanticApplyRecord {
  item: SemanticPlanItem;
  /** 实际用的名字；null 表示只加了注释 */
  renamedTo: string | null;
  /** 只加注释的原因（named 但没能改名时） */
  reason?: string;
  /** 声明在派生 AST 里的偏移（找不到时为 null） */
  derivedStart: number | null;
}

/** 作用域内有直接 eval 或 with：字符串里的代码可能按名字引用这个变量，改名会改变行为 */
function hasDynamicScope(scopePath: NodePath): boolean {
  let found = false;
  scopePath.traverse({
    CallExpression(p: NodePath<t.CallExpression>) { if (t.isIdentifier(p.node.callee, { name: 'eval' })) { found = true; p.stop(); } },
    WithStatement(p: NodePath) { found = true; p.stop(); },
  } as any);
  return found;
}

/**
 * toOriginal：派生源码偏移 → 原文偏移（与还原视图的 mapStart 一致）。
 * 只改名：声明不在脚本顶层（顶层变量是全局对象的属性，别的脚本可能按名字用它）、作用域里没有直接 eval / with、
 * 新名字在整份代码里没有出现过（不会遮蔽或被遮蔽）。其余只在声明处加注释。
 */
export function applySemanticNames(ast: File, plan: SemanticPlanItem[], toOriginal: (d: number) => { offset: number; exact: boolean }): SemanticApplyRecord[] {
  if (plan.length === 0) return [];
  const want = new Map<number, SemanticPlanItem>();
  for (const p of plan) want.set(p.declStart, p);
  const found = new Map<number, Binding>();
  const used = new Set<string>();
  traverse(ast, {
    Identifier(p: NodePath<t.Identifier>) { used.add(p.node.name); },
    Scope(p: NodePath) {
      for (const b of Object.values(p.scope.bindings) as Binding[]) {
        const s = b.identifier.start;
        if (typeof s !== 'number') continue;
        const o = toOriginal(s);
        if (o.exact && want.has(o.offset) && !found.has(o.offset)) found.set(o.offset, b);
      }
    },
  } as any);
  const out: SemanticApplyRecord[] = [];
  for (const item of plan) {
    const b = found.get(item.declStart);
    if (!b) { out.push({ item, renamedTo: null, reason: '还原视图里找不到这个声明', derivedStart: null }); continue; }
    const derivedStart = b.identifier.start ?? null;
    let renamedTo: string | null = null;
    let reason: string | undefined;
    if (item.status === 'named' && item.name) {
      if (b.scope.path.isProgram()) reason = '脚本顶层变量是全局属性，改名会影响按名字引用它的其他代码';
      else if (b.identifier.name !== item.original) reason = '还原视图里这个声明已不是原名';
      else if (hasDynamicScope(b.scope.path)) reason = '作用域里有 eval 或 with，可能按名字引用它';
      else {
        let n = item.name;
        for (let i = 2; used.has(n); i++) n = item.name + i;
        used.add(n);
        b.scope.rename(item.original, n);
        renamedTo = n;
      }
    }
    const head = item.status === 'named'
      ? (renamedTo ? '原名 ' + item.original + '：' : '阅读名 ' + item.name + '（未改名：' + reason + '）：')
      : item.status === 'conflict' ? '不改名，' : '推测，不改名：';
    t.addComment(b.identifier, 'trailing', ' ' + head + item.facts.join('；').replace(/\*\//g, '*\\/') + ' ', false);
    out.push({ item, renamedTo, reason, derivedStart });
  }
  return out;
}
