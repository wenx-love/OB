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
import { redactForEvidence, isPasswordName, type EvidenceKeep, type EvidenceRequest } from './evidence-redact.js';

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

/** 按值抹：长的先抹，原样和 URL 编码过的都抹；短于 4 个字符的不抹（会把正常的话抹坏） */
function scrubber(secrets: Iterable<string>): { run: (t: string) => string; count: () => number } {
  const forms = new Set<string>();
  for (const s of secrets) {
    if ([...s].length < 4) continue;
    forms.add(s);
    const enc = encodeURIComponent(s);
    if (enc !== s) { forms.add(enc); forms.add(enc.replace(/%20/g, '+')); }
  }
  const list = [...forms].sort((a, b) => b.length - a.length);
  let n = 0;
  return {
    run: (t: string): string => {
      let out = t;
      for (const s of list) {
        if (!out.includes(s)) continue;
        const parts = out.split(s);
        n += parts.length - 1;
        out = parts.join(MASK);
      }
      return out;
    },
    count: () => n,
  };
}

function idOf(method: string, path: string, field: string, now: number): string {
  const base = (method + ' ' + path + ' ' + field).replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '').toLowerCase().slice(0, 60);
  return (base || 'case') + '-' + new Date(now).toISOString().slice(0, 10);
}

export function buildEvidenceCase(input: CaseInput): EvidenceCase {
  const now = input.now ?? Date.now();
  const { field } = input;
  const first = input.requests[0];
  let origin = '', path = '';
  try { const u = new URL(first?.url ?? ''); origin = u.origin; path = u.pathname; } catch { path = first?.url ?? ''; }
  const keep = keepFor(field);
  const targetIsPassword = isPasswordName(field.name);
  const hidden = new Set<string>();
  const kept = new Set(targetIsPassword ? [] : input.values);
  const samples: CaseSample[] = input.requests.slice(0, SAMPLE_CAP).map((r, i) => {
    const req: EvidenceRequest = { method: r.method, url: r.url, ...(r.headers ? { headers: r.headers } : {}), ...(r.cookies ? { cookies: r.cookies } : {}), ...(r.body !== undefined ? { body: r.body } : {}) };
    const red = redactForEvidence(req, keep, hidden) as EvidenceRequest & { redacted: string[] };
    return { time: r.time, value: targetIsPassword ? '<redacted>' : input.values[i] ?? '', request: red };
  });
  // 只看前 8 个样本的请求也要把后面那些请求里的秘密收进来（说明文字可能引到它们）
  for (const r of input.requests.slice(SAMPLE_CAP)) redactForEvidence({ method: r.method, url: r.url, headers: r.headers, cookies: r.cookies, body: r.body }, keep, hidden);
  if (targetIsPassword) for (const v of input.values) hidden.add(v);
  // 要解的值本身留着：和它同值的别的字段（例如同值的 Cookie）被遮了，也不要把它从说明里抹掉
  for (const v of kept) hidden.delete(v);
  const scrub = scrubber(hidden);
  const text = (t: string, code?: boolean): string => {
    const s = scrub.run(t);
    return code && s.length > CODE_CAP ? s.slice(0, CODE_CAP) + '…（共 ' + s.length + ' 个字符）' : s;
  };
  const panelLines = input.lines.filter((l) => !l.hidden && l.text.trim()).map((l) => ({ kind: l.kind, text: text(l.text, l.code), ...(l.code ? { code: true } : {}) }));
  const checks = input.lines.filter((l) => l.hidden && l.text.trim()).map((l) => text(l.text.replace(/^依据：/, '')));

  const p = input.pipeline;
  const unknowns: string[] = [];
  if (p?.unknown) unknowns.push('管线里有认不出的一段（见管线各步里写「认不出」的那一步）');
  for (const u of p?.unsure ?? []) unknowns.push(scrub.run(u));
  const uncertain = panelLines.filter((l) => /不确定/.test(l.text)).map((l) => l.text);
  for (const u of uncertain) if (!unknowns.includes(u)) unknowns.push(u);

  const hasWriter = panelLines.some((l) => /^(写入位置|加密位置)/.test(l.text) && !/不确定|没找到/.test(l.text));
  const level: CaseLevel = p?.confirmed ? 'L3' : p ? 'L2' : hasWriter ? 'L1' : 'L0';

  const missing: string[] = [];
  const n = input.requests.length;
  if (n < 3) missing.push('样本只有 ' + n + ' 个：再让页面发 ' + (3 - n) + ' 个以上带这个字段的请求（翻页、换条件），多组逐字一致才能定下来');
  if (p && !p.confirmed && p.exact < p.n) missing.push(p.n - p.exact + ' 个样本按管线算出的值和线上的不一样' + (p.firstFail?.step ? '：从第 ' + p.firstFail.step + ' 步开始' : ''));
  for (const u of p?.unsure ?? []) missing.push('这一页的值定不下来：' + scrub.run(u));
  if (!hasWriter) missing.push('写这个字段的代码：在 Sources 里搜字段名「' + field.name + '」，或在面板「记录加密调用」后再发一次请求');
  if (!p) missing.push('算法：写入处的代码里，这个值由哪些输入、经过哪几步算出来');

  const breakpoints: string[] = [];
  for (const l of panelLines) {
    const m = /^(写入位置|加密位置)[：:]\s*(.+)$/.exec(l.text);
    if (m && !/不确定|没找到/.test(m[2])) breakpoints.push(m[2].trim() + '（在这一行下断点，看传进来的参数和算出来的值）');
  }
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
    ...(p ? { pipeline: { ...p, steps: p.steps.map((s) => scrub.run(s)), unsure: p.unsure.map((s) => scrub.run(s)) } } : {}),
    panelLines,
    checks,
    unknowns,
    missing,
    breakpoints,
    scrubbed: scrub.count(),
  };
}
