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
 *
 * 2026-11-29 用户要求（「没有值的就语义转换」）：
 *   - 对象变量：断点时只读地取它自己的字段，字段与请求正文的同名字段逐一相等 → 叫 requestBody（object-fields，按完全相等处理）；
 *   - 按代码结构（structural）：断点所在函数里，变量作为对象字段 K 的值（{ K: v }）或赋给 X.K（X.K = v），
 *     全文件里它的这类用法都指向同一个名字时改名为 K，注释写「推测（按代码结构）」；线上证据（named/conflict/speculative）优先。
 */
import { evalScopeInfo } from './eval-scope.js';
import * as t from '@babel/types';
import type { NodePath, Binding, Scope } from '@babel/traverse';
import type { File } from '@babel/types';
import { traverse } from './transforms/_common.js';
import { someNode, traverseWhere, walkUp } from './quick-walk.js';
import type { CdpPosition } from './capture-plan.js';

// ── 请求字段 ──

export type WireWhere = 'body' | 'form' | 'query' | 'header' | 'cookie' | 'raw-body';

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

/**
 * 2026-12-08 用户：「POST 请求体即使不是 key=value 表单，也要有“请求体”区域」。
 * - 起因：birdreport 的 activity/search，Content-Type 写的是表单，正文却整段是 RSA 密文的 Base64（172 个字符，末尾一个 =）。
 * - 原来照 Content-Type 拆成了一个表单字段：名字是整段密文（+ 变成了空格），值是空的；整段正文「(正文)」因此不列。
 * - 现在整段是一个编码过的值的，不当表单拆：
 *   - 一个 = 也没有；
 *   - 或者只有末尾一两个 =（Base64 的填充），没有 &，长度是 4 的倍数，前面至少 16 个 Base64 字符。
 * - 拆得出一个 key=value 的（data=…、a=1&b=）照旧拆。
 * - 整段是一个 JSON 字符串（"…"，引号里的 Base64 带着 = 填充）的也不拆：表单不会是一个合法的 JSON 字符串。
 */
export function encodedBodyNotForm(text: string): boolean {
  const s = text.trim();
  if (!s.includes('=')) return true;
  if (s.length >= 2 && s.startsWith('"') && s.endsWith('"')) { try { if (typeof JSON.parse(s) === 'string') return true; } catch { /* 不是 JSON 字符串 */ } }
  const m = /^([^=&]+)(={1,2})$/.exec(s);
  return !!m && s.length % 4 === 0 && m[1].length >= 16 && /^[A-Za-z0-9+/_-]+$/.test(m[1]);
}

export function extractWireFields(req: WireRequestLike): WireField[] {
  const out: WireField[] = [];
  const add = (where: WireWhere, path: string, field: string, value: unknown) => {
    if (out.length >= MAX_FIELDS) return;
    if (typeof value === 'number' && Number.isFinite(value)) value = String(value);
    if (typeof value !== 'string') return;
    out.push({ where, path, field, value });
  };
  // 请求头名不分大小写；同名头出现多次时实际发出的是逗号连起来的一个值（DeepSeek X 复核 abe195e：X-Sign 与 x-sign 是同一个头）
  // 每一行请求头各留一项（路径用小写名），值都取这个头实际合起来的值：只等于其中一行的变量不算完全相等
  const kept = (req.headers ?? []).filter((h) => { const n = h.name.toLowerCase(); return !(n.startsWith(':') || n.startsWith('sec-') || BROWSER_HEADERS.has(n)); });
  const combined = new Map<string, string[]>();
  for (const h of kept) { const n = h.name.toLowerCase(); combined.set(n, [...(combined.get(n) ?? []), h.value]); }
  for (const h of kept) { const n = h.name.toLowerCase(); add('header', n, h.name, combined.get(n)!.join(', ')); }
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
    } else if (!encodedBodyNotForm(trimmed) && (/x-www-form-urlencoded/i.test(pd?.mimeType ?? '') || /^[^=&\s]+=[^&]*(&[^=&\s]+=[^&]*)*$/.test(trimmed))) {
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
  /** 对象变量：断点时只读取到的自有字段（字符串、数字、布尔，转成文本） */
  fields?: Record<string, string>;
  /** fields 里数字、布尔字段原来的类型（没标的是字符串）；断点读到的字段值直接替换时按它写字面量 */
  fieldKinds?: Record<string, 'number' | 'boolean'>;
  /** value 原来的类型（显示定值时用） */
  kind?: 'string' | 'number' | 'boolean';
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

export type MatchKind = 'exact' | 'value-in-field' | 'field-in-value' | 'object-fields';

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
  // 正文顶层字段（JSON 或表单）：对象变量逐字段比较
  const top = new Map<string, string>();
  for (const f of fields) if ((f.where === 'body' || f.where === 'form') && f.path === f.field) top.set(f.field, f.value);
  for (const v of values) {
    if (v.fields) {
      const entries = Object.entries(v.fields);
      // 对象的每个字段都在正文里且值相同（正文可以多出断点之后才加的字段），至少 2 个字段、其中有一个值有区分度
      if (top.size > 0 && entries.length >= 2 && entries.every(([k, x]) => top.get(k) === x) && entries.some(([, x]) => informative(x))) {
        out.push({ declStart: v.declStart, original: v.name, where: 'raw-body', path: RAW_BODY, field: RAW_BODY, request, match: 'object-fields', length: entries.length, pauseId });
      }
      continue;
    }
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

export type SemanticStatus = 'named' | 'speculative' | 'conflict' | 'structural';

export interface SemanticPlanItem {
  declStart: number;
  original: string;
  status: SemanticStatus;
  /** 只有 named 有：建议的阅读名（还要经过 applySemanticNames 的冲突检查） */
  name: string | null;
  /** 证据摘要：字段、位置、请求、匹配方式、断点次数 */
  facts: string[];
  /** structural 的依据（注释里写在原名后面），缺省为「推测（按代码结构）」 */
  basis?: string;
  /**
   * 2026-12-26 用户（mashangpa 第 10 题的 hoo）：「加密函数名为什么没有语义转换」。这是加密函数、名字又看不出意思：声明在脚本顶层也改。
   * 顶层的函数别的脚本能按名字调用，所以行尾写明页面里仍叫什么；这个脚本自己就按名字用它的（window.hoo、"hoo()"、导出）不改
   */
  topLevel?: true;
}

const WHERE_LABEL: Record<WireWhere, string> = { body: '正文字段', form: '表单字段', query: '查询参数', header: '请求头', cookie: 'Cookie', 'raw-body': '整段正文' };

const fieldKey = (e: NameEvidence) => e.request + '|' + e.where + '|' + e.path;
const fieldText = (e: NameEvidence) => e.request + ' 的' + WHERE_LABEL[e.where] + (e.where === 'raw-body' ? '' : ' ' + e.path);

/** 字段名 → 合法的阅读名（camelCase）；整段正文叫 requestBody */
export function readingName(e: Pick<NameEvidence, 'where' | 'field'>): string {
  if (e.where === 'raw-body') return 'requestBody';
  const parts = e.field.split(/[^A-Za-z0-9_$]+/).filter(Boolean);
  if (parts.length === 0) return '';
  // 全大写的首段（KM、IV、URL）整段小写；其余首字母小写
  let s = parts.map((p, i) => (i === 0 ? (/^[A-Z0-9]+$/.test(p) ? p.toLowerCase() : p.charAt(0).toLowerCase() + p.slice(1)) : p.charAt(0).toUpperCase() + p.slice(1))).join('');
  if (/^\d/.test(s)) s = '_' + s;
  if (!t.isValidIdentifier(s, true) || ['arguments', 'eval', 'undefined', 'NaN', 'Infinity'].includes(s)) s = s + '_';
  return t.isValidIdentifier(s, true) ? s : '';
}

export function planSemanticNames(evidence: NameEvidence[], structural: StructuralItem[] = []): SemanticPlanItem[] {
  const byBinding = new Map<number, NameEvidence[]>();
  for (const e of evidence) { if (!byBinding.has(e.declStart)) byBinding.set(e.declStart, []); byBinding.get(e.declStart)!.push(e); }
  const out: SemanticPlanItem[] = [];
  for (const [declStart, list] of [...byBinding].sort((a, b) => a[0] - b[0])) {
    const exact = new Map<string, NameEvidence[]>();
    const partial = new Map<string, NameEvidence[]>();
    for (const e of list) {
      const m = e.match === 'exact' || e.match === 'object-fields' ? exact : partial;
      if (!m.has(fieldKey(e))) m.set(fieldKey(e), []);
      m.get(fieldKey(e))!.push(e);
    }
    const pauses = (es: NameEvidence[]) => new Set(es.map((e) => e.pauseId)).size;
    const original = list[0].original;
    // 完全相等的字段必须是同一个位置的同一个路径（不同请求里的同一字段算一个）。
    // DeepSeek X 复核（abe195e）：data.Sign 与 meta.Sign 是两个字段，最后一段同名也不能合并
    const exactKeys = [...exact.keys()];
    const places = new Set(exactKeys.map((k) => { const e = exact.get(k)![0]; return e.where + '|' + e.path; }));
    const name = exactKeys.length > 0 && places.size === 1 ? readingName(exact.get(exactKeys[0])![0]) : '';
    if (name) {
      out.push({ declStart, original, status: 'named', name, facts: exactKeys.map((k) => {
        const g = exact.get(k)!;
        const obj = g.find((e) => e.match === 'object-fields');
        return obj
          ? '对象的 ' + obj.length + ' 个字段与 ' + obj.request + ' 的正文字段逐一相等（' + pauses(g) + ' 次断点观测）'
          : '值等于 ' + fieldText(g[0]) + '（' + g[0].length + ' 字符，' + pauses(g) + ' 次断点观测）';
      }) });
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
  // 没有线上证据的变量：按代码结构推测
  const have = new Set(out.map((x) => x.declStart));
  for (const st of structural) {
    if (have.has(st.declStart)) continue;
    have.add(st.declStart);
    out.push({ declStart: st.declStart, original: st.original, status: 'structural', name: st.name, facts: st.facts });
  }
  out.sort((a, b) => a.declStart - b.declStart);
  return out;
}

// ── 按代码结构推测（断点所在函数里的 { K: v } 与 X.K = v） ──

export interface StructuralItem {
  declStart: number;
  original: string;
  name: string;
  facts: string[];
}

/** 混淆器的代理对象常用 5 个字母的随机键（PMgAD、tRTeS），不当作有含义的名字 */
function meaningfulKey(k: string): boolean {
  if (k.length < 2 || /^_0x/i.test(k) || /^\d/.test(k)) return false;
  if (/^[A-Za-z]{5}$/.test(k) && (k.replace(/[^A-Z]/g, '').length >= 2 || (/^[a-z]/.test(k) && /[A-Z]/.test(k)))) return false;
  return true;
}

function propKey(n: t.ObjectProperty | t.MemberExpression): string | null {
  const key = t.isObjectProperty(n) ? n.key : n.property;
  if (!n.computed && t.isIdentifier(key)) return key.name;
  if (t.isStringLiteral(key)) return key.value;
  return null;
}

/** 引用 r 处的结构角色：{ K: r } 或 X.K = r 时返回 K */
function roleKey(r: NodePath): string | null {
  const parent = r.parentPath;
  if (!parent) return null;
  if (parent.isObjectProperty() && parent.node.value === r.node) {
    const obj = parent.parentPath;
    if (obj?.isObjectExpression() && obj.node.properties.some((q) => t.isObjectMethod(q) || (t.isObjectProperty(q) && t.isFunction(q.value)))) return null;
    return propKey(parent.node);
  }
  if (parent.isAssignmentExpression({ operator: '=' }) && parent.node.right === r.node && t.isMemberExpression(parent.node.left)) return propKey(parent.node.left);
  return null;
}

/** 断点所在函数（不含嵌套函数）里作为对象字段值或成员赋值右侧出现的变量；全文件里这类用法都指向同一个名字才算 */
export function structuralNamesAt(ast: File, pos: CdpPosition): StructuralItem[] {
  const at = innermostAt(ast, pos);
  const fn = at ? (at.isFunction() ? at : at.getFunctionParent()) : null;
  if (!fn) return [];
  const found = new Map<Binding, string>();
  fn.traverse({
    Function(q: NodePath) { q.skip(); },
    Identifier(q: NodePath<t.Identifier>) {
      if (!q.isReferencedIdentifier()) return;
      const k = roleKey(q);
      if (!k || !meaningfulKey(k)) return;
      const b = q.scope.getBinding(q.node.name);
      if (b && typeof b.identifier.start === 'number' && !found.has(b)) found.set(b, k);
    },
  } as any);
  const out: StructuralItem[] = [];
  for (const [b, k] of found) {
    if (b.kind === 'module' || t.isFunctionDeclaration(b.path.node)) continue;
    const keys = new Set<string>();
    for (const r of b.referencePaths) { const rk = roleKey(r); if (rk && meaningfulKey(rk)) keys.add(rk); }
    const names = new Set([...keys].map((x) => readingName({ where: 'body', field: x })).filter(Boolean));
    if (names.size !== 1) continue;
    const name = [...names][0];
    out.push({
      declStart: b.identifier.start!, original: b.identifier.name, name,
      facts: ['作为对象字段 ' + [...keys].join(' / ') + ' 的值（断点处没有观测到它随请求发出，未经请求核对）'],
    });
  }
  return out.sort((a, b) => a.declStart - b.declStart);
}

/** 断点所在函数在原文里的区间，以及其中嵌套函数的区间（右栏标运行时值只标这个函数自己的行） */
export function pausedFunctionRange(ast: File, pos: CdpPosition): { start: number; end: number; nested: [number, number][] } | null {
  const at = innermostAt(ast, pos);
  const fn = at ? (at.isFunction() ? at : at.getFunctionParent()) : null;
  if (!fn || typeof fn.node.start !== 'number' || typeof fn.node.end !== 'number') return null;
  const nested: [number, number][] = [];
  // DeepSeek X 第二轮（58372b3）：行的偏移按行首算时，缩进的嵌套函数声明行行首落在函数 start 之前，会被当成外层行。
  // 嵌套函数是独占这一行开头的语句（同一行前面只有空白）时，区间从行首算起
  fn.traverse({
    Function(q: NodePath) {
      const n = q.node;
      if (typeof n.start === 'number' && typeof n.end === 'number') {
        let start = n.start;
        if (q.isFunctionDeclaration() && n.loc) {
          const prev = q.getPrevSibling();
          const block = q.parentPath;
          const ownsLine = prev.node ? !!prev.node.loc && prev.node.loc.end.line < n.loc.start.line : !!block?.node.loc && block.node.loc.start.line < n.loc.start.line;
          if (ownsLine) start = n.start - n.loc.start.column;
        }
        nested.push([start, n.end]);
      }
      q.skip();
    },
  } as any);
  return { start: fn.node.start, end: fn.node.end, nested };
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
  /** 注释正文（生成代码后由 moveNotesToLineEnd 挪到这一行的最后） */
  note?: string;
}

/** 声明处先放的占位注释；生成代码后换成行尾注释 */
const NOTE_MARK = 'OBSN:';
const NOTE_RE = /\s?\/\*OBSN:(\d+)\*\//g;

/**
 * 2026-11-29 用户要求：语义命名的注释放到整行代码的最后（`var sign = …; // 原名 _0x4e：…`）。
 * 占位注释所在行的末尾若处在模板字符串或没闭合的块注释里，往行尾追加会改变代码或被吞进别的注释，这时就地写回块注释。
 * 只改行内文字，不增减行，所以还原视图的行映射不受影响。
 */
/**
 * 与 moveNotesToLineEnd 相同的结果，另给出「挪动前的偏移 → 挪动后的偏移」（2026-12-01：两栏互相定位用的位置映射要跟着改）。
 * 挪动只在同一行里删掉（或替换）注释标记、在行尾加注释：行数不变，只有同一行里标记后面的位置往前移
 */
export function moveNotesToLineEndMapped(code: string, notes: string[]): { code: string; mapOffset(o: number): number } {
  const out = moveNotesToLineEnd(code, notes);
  if (out === code) return { code, mapOffset: (o) => o };
  const oldLines = code.split('\n');
  const newLines = out.split('\n');
  const oldStarts: number[] = [];
  const newStarts: number[] = [];
  let a = 0, b = 0;
  for (let i = 0; i < oldLines.length; i++) { oldStarts.push(a); newStarts.push(b); a += oldLines[i].length + 1; b += (newLines[i] ?? '').length + 1; }
  // 每一行里被删掉 / 替换的标记：[原列, 原长度, 新长度]
  const edits = new Map<number, [number, number, number][]>();
  for (let i = 0; i < oldLines.length; i++) {
    const line = oldLines[i];
    if (!line.includes('/*' + NOTE_MARK)) continue;
    const rest = line.slice(line.lastIndexOf('/*' + NOTE_MARK));
    const tail = rest.slice(rest.indexOf('*/') + 2);
    const unsafe = line.includes('`') || tail.lastIndexOf('/*') > tail.lastIndexOf('*/');
    const list: [number, number, number][] = [];
    for (const m of line.matchAll(NOTE_RE)) {
      const repl = unsafe ? ' /* ' + (notes[Number(m[1])] ?? '').replace(/\*\//g, '*\\/') + ' */' : '';
      list.push([m.index ?? 0, m[0].length, repl.length]);
    }
    edits.set(i, list);
  }
  const mapOffset = (o: number): number => {
    let lo = 0, hi = oldStarts.length - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (oldStarts[mid] <= o) lo = mid; else hi = mid - 1; }
    const col = o - oldStarts[lo];
    let shift = 0;
    for (const [c, oldLen, newLen] of edits.get(lo) ?? []) {
      if (c + oldLen <= col) shift += newLen - oldLen;
      else if (c < col) shift += c - col; // 落在标记里面：挪到标记开头
    }
    return newStarts[lo] + Math.min(col + shift, (newLines[lo] ?? '').length);
  };
  return { code: out, mapOffset };
}

/** 在节点后放一个占位注释，生成代码后由 moveNotesToLineEnd 换成这一行末尾的注释（notes 与 applySemanticNames 的记录共用编号） */
export function addLineNote(node: t.Node, notes: string[], text: string): void {
  t.addComment(node, 'trailing', NOTE_MARK + notes.length, false);
  notes.push(text);
}

export function moveNotesToLineEnd(code: string, notes: string[]): string {
  if (notes.length === 0 || !code.includes('/*' + NOTE_MARK)) return code;
  return code.split('\n').map((line) => {
    if (!line.includes('/*' + NOTE_MARK)) return line;
    const ids: number[] = [];
    for (const m of line.matchAll(NOTE_RE)) ids.push(Number(m[1]));
    const rest = line.slice(line.lastIndexOf('/*' + NOTE_MARK));
    const tail = rest.slice(rest.indexOf('*/') + 2);
    const unsafe = line.includes('`') || tail.lastIndexOf('/*') > tail.lastIndexOf('*/');
    if (unsafe) return line.replace(NOTE_RE, (_m, k) => ' /* ' + (notes[Number(k)] ?? '').replace(/\*\//g, '*\\/') + ' */');
    const text = ids.map((k) => notes[k]).filter(Boolean).join('；').replace(/[\r\n\u2028\u2029]/g, ' ');
    return line.replace(NOTE_RE, '').replace(/\s+$/, '') + ' // ' + text;
  }).join('\n');
}

/**
 * 作用域内的 eval / with：看不清的（非字面量的直接 eval、with）整个作用域不改名；字面量 eval 字符串里出现的名字不改、也不当新名字
 * （2026-12-01：qccqcc 的 IIFE 里只有字面量 eval 与间接 eval，原来一律不改名，key、iv、加密函数都停在 _0x…；见 eval-scope.ts）
 */
function evalBlocks(scopePath: NodePath, name: string, newName?: string): boolean {
  const info = evalScopeInfo(scopePath.node);
  return info.unknown || info.names.has(name) || (!!newName && info.names.has(newName));
}

/** 顶层的名字在这个脚本里还被按名字用到：window.hoo、"hoo()"（onclick、setTimeout 的字符串）、ES 模块导出 */
function usedByName(ast: File, b: Binding): boolean {
  if (b.path.parentPath?.isExportDeclaration() || b.path.parentPath?.parentPath?.isExportDeclaration()) return true;
  const name = b.identifier.name, call = new RegExp('(?:^|[^\\w$.])' + name.replace(/\$/g, '\\$') + '\\s*\\(');
  return someNode(ast, (n) => {
    if (n.type === 'StringLiteral') return n.value === name || call.test(n.value);
    if (n.type === 'TemplateElement') return call.test(n.value.cooked ?? n.value.raw);
    if ((n.type !== 'MemberExpression' && n.type !== 'OptionalMemberExpression') || !t.isIdentifier(n.object) || !GLOBALS.has(n.object.name)) return false;
    return !n.computed && t.isIdentifier(n.property, { name });
  });
}
const GLOBALS = new Set(['window', 'self', 'globalThis', 'top', 'parent']);

const SAME_NAME = '原名就是这个名字';
/**
 * toOriginal：派生源码偏移 → 原文偏移（与还原视图的 mapStart 一致）。
 * 只改名：声明不在脚本顶层（顶层变量是全局对象的属性，别的脚本可能按名字用它）、作用域里没有直接 eval / with、
 * 新名字在整份代码里没有出现过（不会遮蔽或被遮蔽）。其余只在声明处加注释。
 */
export function applySemanticNames(ast: File, plan: SemanticPlanItem[], toOriginal: (d: number) => { offset: number; exact: boolean }): SemanticApplyRecord[] {
  if (plan.length === 0) return [];
  if (!plan.length) return [];
  const want = new Map<number, SemanticPlanItem>();
  for (const p of plan) want.set(p.declStart, p);
  const found = new Map<number, Binding>();
  const used = new Set<string>();
  // 只有变量引用与声明会与新名字冲突；对象的键、成员属性名（{ trace: x }、a.body）不会
  walkUp(ast, (n, parent, grand) => { if (n.type === 'Identifier' && (t.isReferenced(n, parent, grand) || t.isBinding(n, parent, grand))) used.add(n.name); });
  const declared = (n: any): boolean => { if (n.type !== 'Identifier' || typeof n.start !== 'number') return false; const o = toOriginal(n.start); return o.exact && want.has(o.offset); };
  traverseWhere(ast, declared, {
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
    if ((item.status === 'named' || item.status === 'structural') && item.name) {
      const top = b.scope.path.isProgram();
      if (top && !item.topLevel) reason = '脚本顶层变量是全局属性，改名会影响按名字引用它的其他代码';
      else if (top && usedByName(ast, b)) reason = '这个脚本里还按名字用到它';
      else if (b.identifier.name !== item.original) reason = '还原视图里这个声明已不是原名';
      else if (evalBlocks(b.scope.path, item.original, item.name)) reason = '作用域里有 eval 或 with，可能按名字引用它';
      else {
        let n = item.name;
        // 2026-12-25：原名就是这个名字（没混淆的 rsaEncrypt、key）：留着，不改成 rsaEncrypt2
        for (let i = 2; n !== item.original && used.has(n); i++) n = item.name + i;
        if (n === item.original) reason = SAME_NAME;
        else {
          used.add(n);
          b.scope.rename(item.original, n);
          renamedTo = n;
        }
      }
    }
    const head = reason === SAME_NAME ? (item.status === 'named' ? '' : (item.basis ?? '推测（按代码结构）') + '：') : item.status === 'named'
      ? (renamedTo ? '原名 ' + item.original + '：' : '阅读名 ' + item.name + '（未改名：' + reason + '）：')
      : item.status === 'structural'
        ? (renamedTo ? '原名 ' + item.original + (b.scope.path.isProgram() ? '（顶层函数，页面和别的脚本里仍是这个名字）' : '') + '，' + (item.basis ?? '推测（按代码结构）') + '：' : '推测阅读名 ' + item.name + '（未改名：' + reason + '）：')
        : item.status === 'conflict' ? '不改名，' : '推测，不改名：';
    const note = head + item.facts.join('；');
    t.addComment(b.identifier, 'trailing', NOTE_MARK + out.length, false);
    out.push({ item, renamedTo, reason, derivedStart, note });
  }
  return out;
}
