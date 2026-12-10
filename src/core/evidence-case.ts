/**
 * 2026-12-10 未知自定义算法第 2 步（docs/OB-Recover-未知自定义算法分析开发流程.md A4「生成证据包」、C3「开发者简报」）：
 * 面板解释不了的字段（加密方式写了不确定，或管线还没定下来）导出一个能离线看的证据包 case.json，开发者简报（dev-brief.ts）从它生成。
 *
 * 只在本机生成、由用户自己复制或保存，不上传。脱敏（evidence-redact.ts）：
 * - 样本请求整个过一遍 redactForEvidence：密码 <redacted>、Cookie 值和长令牌换成长度、私密请求头留前 4 个字、用户名 3***2；
 *   要分析的这个字段放进 keep 原样留着（它就是要解的值；名字像密码的照样遮）；
 * - 面板上的话（看得见的结论和不显示的依据）里可能引了某个 Cookie、令牌的值：被换掉的原值在所有文字里再按值抹一遍。
 * 纯函数，不碰 DOM、chrome.*。
 */
import { redactForEvidence, isPasswordName, isIdentityName, type EvidenceKeep, type EvidenceRequest } from './evidence-redact.js';

export type CaseWhere = 'body' | 'form' | 'query' | 'header' | 'cookie' | 'raw-body';
export type CaseLevel = 'L0' | 'L1' | 'L2' | 'L3';

export interface CaseRequestIn {
  method: string;
  url: string;
  /** 毫秒时间戳 */
  time: number;
  headers?: { name: string; value: string }[];
  cookies?: { name: string; value: string }[];
  body?: string;
}
/** 面板上的一行。hidden：面板上不显示的依据（试过的、怎么核对的）；code：一段代码或值 */
export interface CaseLineIn { kind: string; text: string; hidden?: boolean; code?: boolean; head?: boolean }
export interface CasePipelineIn {
  steps: string[];
  n: number;
  exact: number;
  unknown: boolean;
  unsure: string[];
  confirmed: boolean;
  /** 第一处对不上：第几组样本、第几步（1 起；null：只知道最后的值不同） */
  firstFail?: { sample: number; step: number | null };
}
export interface CaseInput {
  field: { where: CaseWhere; path: string; name: string };
  /** 同一接口带这个字段的请求，要分析的那一个在最前 */
  requests: CaseRequestIn[];
  /** 各请求里这个字段的值（和 requests 一一对应） */
  values: string[];
  lines: CaseLineIn[];
  pipeline?: CasePipelineIn;
  /** 生成时间（测试注入） */
  now?: number;
}

export interface CaseSample { time: number; value: string; request: EvidenceRequest & { redacted: string[] } }
export interface EvidenceCase {
  format: 'ob-recover-case';
  version: 1;
  caseId: string;
  createdAt: string;
  /** 开发流程文档的 L0–L3：L0 只看到字段，L1 找到写入点，L2 有候选（管线没定下来），L3 多组逐字相同 */
  level: CaseLevel;
  endpoint: { method: string; origin: string; path: string };
  field: { location: CaseWhere; path: string; name: string; shape: string };
  samples: CaseSample[];
  pipeline?: CasePipelineIn;
  /** 面板上看得见的结论（写入位置、调用栈也在这里） */
  panelLines: { kind: string; text: string; code?: boolean }[];
  /** 面板上不显示的依据：试过的标准算法、怎么核对的 */
  checks: string[];
  unknowns: string[];
  missing: string[];
  breakpoints: string[];
  /** 说明文字里按值抹掉了几处 */
  scrubbed: number;
}

const MASK = '<已遮盖>';
const SAMPLE_CAP = 8;
const CODE_CAP = 2000;

const WHERE_LABEL: Record<CaseWhere, string> = { query: '地址参数', form: '表单字段', body: '正文字段', 'raw-body': '整段正文', header: '请求头', cookie: 'Cookie' };
export const caseWhereLabel = (w: CaseWhere): string => WHERE_LABEL[w];

function keepFor(f: CaseInput['field']): EvidenceKeep {
  switch (f.where) {
    case 'query': return { query: [f.name] };
    case 'form': case 'body': return { body: [f.name] };
    case 'header': return { header: [f.name] };
    case 'cookie': return { cookie: [f.name] };
    default: return {};
  }
}

/** 值的样子：长度、用到的字符 */
export function valueShape(values: string[]): string {
  const v = values.filter((x) => x !== undefined);
  if (!v.length) return '';
  const lens = [...new Set(v.map((x) => [...x].length))].sort((a, b) => a - b);
  const all = v.join('');
  const cls = /^[0-9a-f]+$/.test(all) ? '小写十六进制' : /^[0-9A-F]+$/.test(all) ? '大写十六进制' : /^\d+$/.test(all) ? '数字'
    : /^[A-Za-z0-9+/]+=*$/.test(all.replace(/=+(?=.)/g, '')) && v.every((x) => /^[A-Za-z0-9+/]+=*$/.test(x)) ? 'Base64 字符'
      : v.every((x) => /^[A-Za-z0-9_-]+=*$/.test(x)) ? 'URL 写法的 Base64 字符' : '混合字符';
  return (lens.length === 1 ? lens[0] + ' 个字符' : lens[0] + '–' + lens[lens.length - 1] + ' 个字符') + '，' + cls;
}

/** 一个字符：原样、UTF-8 各字节的百分号转义（大小写都认）、空格还可以是 + */
function charAlt(c: string): string {
  const lit = c.replace(/[.*+?^${}()|[\]\\/-]/g, '\\$&');
  const pct = Array.from(new TextEncoder().encode(c), (b) => '%' + b.toString(16).padStart(2, '0').toUpperCase().replace(/[A-F]/g, (h) => '[' + h + h.toLowerCase() + ']')).join('');
  return '(?:' + [lit, pct, ...(c === ' ' ? ['\\+'] : [])].join('|') + ')';
}
/** 认一组值（不管怎么转义）的正则；短于 8 个字符的值两头要是边界（Cookie 值 mode 不抹 model） */
function valuesRegex(values: Iterable<string>): RegExp | null {
  const list = [...new Set(values)].filter((v) => [...v].length >= 4).sort((a, b) => b.length - a.length);
  if (!list.length) return null;
  const alnum = /[A-Za-z0-9]/;
  return new RegExp(list.map((v) => {
    const cs = [...v];
    const body = cs.map(charAlt).join('');
    if (cs.length >= 8) return body;
    return (alnum.test(cs[0]) ? '(?<![A-Za-z0-9])' : '') + body + (alnum.test(cs[cs.length - 1]) ? '(?![A-Za-z0-9])' : '');
  }).join('|'), 'g');
}

const ASSIGN = /([A-Za-z_\u4e00-\u9fff][\w\-\u4e00-\u9fff]*)(\s*[=:：]\s*["'「]?)([^\s"'」;&,，；<>]+)/g;
const SCHEME = /\b(Bearer|Basic|Token)(\s+)([A-Za-z0-9._~+/=-]{4,})/g;
const COOKIE_LINE = /(Cookie\s*[:：]\s*)([^\n]*)/gi;

/**
 * 说明文字按值再抹（2026-12-10 Codex 任务 D 找出的漏、误抹）：
 * - 名字说明了它是秘密的「名字=值」：名字像密码、像用户名/手机号，或者是样本里被遮掉的字段的名字，值换掉，不管多短；
 *   「Bearer 令牌」「Cookie: a=b; c=d」也是；
 * - 被遮掉的原值出现在哪都换掉，各种转义写法都认；
 * - 要解的值（不是密码名时）不动：先把它们切出来，剩下的部分再抹。
 */
function scrubber(secrets: Set<string>, maskedNames: Set<string>, targets: string[]): { run: (t: string) => string; count: () => number } {
  const secretRe = valuesRegex(secrets);
  const targetRe = valuesRegex(targets);
  let n = 0;
  const secretName = (name: string): boolean => isPasswordName(name) || isIdentityName(name) || maskedNames.has(name);
  const named = (t: string): string => t
    .replace(COOKIE_LINE, (_, head: string, rest: string) => { n++; return head + rest.replace(/([^=;\s]+)=([^;]*)/g, (_m, k: string) => k + '=' + MASK); })
    .replace(SCHEME, (_, s: string, sp: string) => { n++; return s + sp + MASK; })
    .replace(ASSIGN, (m, name: string, sep: string, value: string) => (secretName(name) && value !== MASK && !LENGTHY.test(value) ? (n++, name + sep + MASK) : m));
  const byValue = (t: string): string => (secretRe ? t.replace(secretRe, () => { n++; return MASK; }) : t);
  return {
    run: (t: string): string => {
      const s = named(t);
      if (!targetRe) return byValue(s);
      let out = '', at = 0;
      for (const m of s.matchAll(targetRe)) { out += byValue(s.slice(at, m.index)) + m[0]; at = m.index! + m[0].length; }
      return out + byValue(s.slice(at));
    },
    count: () => n,
  };
}
/** 已经换成标记的值（<12 个字符>、<redacted>、138***78、Bear…<N 个字符>）不再算一次 */
const LENGTHY = /^<[^>]*>$|^\S*\*\*\*\S*$|…<\d+/;

function idOf(method: string, path: string, field: string, now: number): string {
  const base = (method + ' ' + path + ' ' + field).replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '').toLowerCase().slice(0, 60);
  return (base || 'case') + '-' + new Date(now).toISOString().slice(0, 10);
}

const toReq = (r: CaseRequestIn): EvidenceRequest => ({ method: r.method, url: r.url, ...(r.headers ? { headers: r.headers } : {}), ...(r.cookies ? { cookies: r.cookies } : {}), ...(r.body !== undefined ? { body: r.body } : {}) });
/** 请求里的各个字符串都过一遍 */
function scrubRequest<T>(v: T, run: (t: string) => string): T {
  if (typeof v === 'string') return run(v) as T;
  if (Array.isArray(v)) return v.map((x) => scrubRequest(x, run)) as T;
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, k === 'name' || k === 'method' ? x : scrubRequest(x, run)])) as T;
  return v;
}

export function buildEvidenceCase(input: CaseInput): EvidenceCase {
  const now = input.now ?? Date.now();
  const { field } = input;
  const first = input.requests[0];
  const keep = keepFor(field);
  const targetIsPassword = isPasswordName(field.name);
  const targets = targetIsPassword ? [] : input.values.slice(0, SAMPLE_CAP);
  // 被遮掉的原值和它们的名字：所有请求（不只导出的前 8 个）都不留要解的字段地过一遍——和它同名的别处的字段（other.sign）也算
  const secrets = new Set<string>();
  const maskedNames = new Set<string>();
  const sink = (value: string, path: string): void => {
    secrets.add(value);
    const name = /\["(.*)"\]$/.exec(path)?.[1] ?? path.split('.').pop() ?? '';
    if (name) maskedNames.add(name);
    // 复合的值（Authorization: Bearer x；Cookie: a=b; c=d）里的各段也算
    if (/^(header|cookie)/.test(path)) for (const part of value.split(/[;\s]+/)) {
      const v = part.includes('=') ? part.slice(part.indexOf('=') + 1) : part;
      if (v && !/^(Bearer|Basic|Token|Digest)$/i.test(v)) secrets.add(v);
    }
  };
  for (const r of input.requests) redactForEvidence(toReq(r), {}, sink);
  if (targetIsPassword) for (const v of input.values) secrets.add(v);
  else { for (const v of input.values) secrets.delete(v); maskedNames.delete(field.name); }
  const scrub = scrubber(secrets, maskedNames, targets);
  const text = (t: string, code?: boolean): string => {
    const s = scrub.run(t);
    return code && s.length > CODE_CAP ? s.slice(0, CODE_CAP) + '…（共 ' + s.length + ' 个字符）' : s;
  };

  const samples: CaseSample[] = input.requests.slice(0, SAMPLE_CAP).map((r, i) => {
    const red = redactForEvidence(toReq(r), keep) as EvidenceRequest & { redacted: string[] };
    // 整段正文就是要解的值：原样留着
    if (field.where === 'raw-body' && !targetIsPassword && r.body !== undefined) red.body = r.body;
    return { time: r.time, value: targetIsPassword ? '<redacted>' : input.values[i] ?? '', request: scrubRequest(red, scrub.run) };
  });

  let origin = '', path = '';
  try { const u = new URL(first?.url ?? ''); origin = u.origin; path = scrub.run(u.pathname); } catch { path = scrub.run(first?.url ?? ''); }

  const panelLines = input.lines.filter((l) => !l.hidden && l.text.trim()).map((l) => ({ kind: l.kind, text: text(l.text, l.code), ...(l.code ? { code: true } : {}) }));
  const checks = input.lines.filter((l) => l.hidden && l.text.trim()).map((l) => text(l.text.replace(/^依据：/, '')));

  const p0 = input.pipeline;
  const p = p0 ? { ...p0, steps: p0.steps.map((s) => scrub.run(s)), unsure: p0.unsure.map((s) => scrub.run(s)) } : undefined;
  // L3 只认证据本身：3 组以上、全部逐字相同、没有认不出的、没有看不出来的（传进来的 confirmed 和这些对不上时不算）
  const settled = !!p && p.confirmed && p.n >= 3 && p.exact === p.n && !p.unknown && !p.unsure.length;
  const unknowns: string[] = [];
  if (p?.unknown) unknowns.push('管线里有认不出的一段（见管线各步里写「认不出」的那一步）');
  for (const u of p?.unsure ?? []) unknowns.push(u);
  for (const l of panelLines) if (!l.code && /不确定/.test(l.text) && !unknowns.includes(l.text)) unknowns.push(l.text);

  // 写入点：结论行「写入位置 / 加密位置：…」，代码里的字样不算，没找到、不确定的不算
  const NOT_FOUND = /不确定|没找到|找不到|未找到|没有/;
  const writers = panelLines.filter((l) => !l.code).map((l) => /^(写入位置|加密位置)[：:]\s*(.+)$/.exec(l.text)?.[2]?.trim()).filter((x): x is string => !!x && !NOT_FOUND.test(x));
  const level: CaseLevel = settled ? 'L3' : p ? 'L2' : writers.length ? 'L1' : 'L0';

  const missing: string[] = [];
  const n = input.requests.length;
  if (n < 3) missing.push('样本只有 ' + n + ' 个：再让页面发 ' + (3 - n) + ' 个以上带这个字段的请求（翻页、换条件），多组逐字一致才能定下来');
  if (p && p.exact < p.n) missing.push(p.n - p.exact + ' 个样本按管线算出的值和线上的不一样' + (p.firstFail?.step ? '：从第 ' + p.firstFail.step + ' 步开始' : ''));
  for (const u of p?.unsure ?? []) missing.push('这一页的值定不下来：' + u);
  if (!writers.length) missing.push('写这个字段的代码：在 Sources 里搜字段名「' + field.name + '」，或在面板「记录加密调用」后再发一次请求');
  if (!p) missing.push('算法：写入处的代码里，这个值由哪些输入、经过哪几步算出来');

  const breakpoints = writers.map((w) => w + '（在这一行下断点，看传进来的参数和算出来的值）');
  if (field.where === 'header') breakpoints.push('XMLHttpRequest.prototype.setRequestHeader 或 fetch：请求头名是「' + field.name + '」时停');
  else if (field.where === 'cookie') breakpoints.push('document.cookie 的写入：写的串含「' + field.name + '=」时停');
  breakpoints.push('XHR/fetch 断点：地址含「' + path + '」；停下后在调用栈里往上找拼「' + field.name + '」的那一帧');

  return {
    format: 'ob-recover-case',
    version: 1,
    caseId: idOf(first?.method ?? '', path, field.path, now),
    createdAt: new Date(now).toISOString(),
    level,
    endpoint: { method: first?.method ?? '', origin, path },
    field: { location: field.where, path: field.path, name: field.name, shape: targetIsPassword ? '' : valueShape(input.values) },
    samples,
    ...(p ? { pipeline: p } : {}),
    panelLines,
    checks,
    unknowns,
    missing,
    breakpoints,
    scrubbed: scrub.count(),
  };
}
