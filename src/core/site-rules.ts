/**
 * 2026-12-10 未知自定义算法第 3 步（开发流程文档 L4「规则化」）：一个站点一个字段的管线核对过以后存成规则，下次打开自动用上。
 *
 * 用户定的（2026-12-09/10）：
 * - 只存本机（chrome.storage.local），不进公开仓库（规则里有密钥这类常量）；
 * - 规则是 JSON（管线 IR），不存、不执行任意 JS；
 * - 「这一页全对上、但有一处这一页看不出来」的（七麦外层 Base64 的写法）存成候选规则：以后每次打开都拿新请求核对、累积，
 *   哪一次的值把那一处定下来了就升成定了；候选规则面板上照旧不写定了；
 * - 每条可以单独停用、回滚到上一版（留最近 5 版）。
 *
 * 匹配：站点（origin）+ 字段位置和名字。七麦的 analysis 各接口是同一套算法（接口路径本身是输入），所以不按单个接口。
 * 管线里时间那一步减去的运行时偏移每次加载都不同：比较两条管线是不是同一条时不算它，每次用当页反推出来的。
 * 纯函数，不碰 chrome.*；存取在面板里。
 */
import type { IrNode } from './algorithm-ir.js';

export const RULE_FORMAT = 'ob-recover-rule';
const HISTORY_CAP = 5;

export interface RuleScript { url: string; hash: string }
export interface RuleBody {
  version: number;
  status: 'confirmed' | 'candidate';
  pipeline: IrNode;
  /** 写这个字段的脚本（地址、内容的 SHA-256）；空：没找到写入的脚本 */
  scripts: RuleScript[];
  /** 这一版管线累计在多少个请求、多少次打开上逐字对上 */
  requests: number;
  pages: number;
  /** 还没定下来的地方（候选规则才有） */
  unsure: string[];
  /** 见过的接口（GET /rank/offline） */
  endpoints: string[];
  updatedAt: string;
}
export interface SiteRule extends RuleBody {
  format: typeof RULE_FORMAT;
  id: string;
  enabled: boolean;
  createdAt: string;
  match: { origin: string; where: string; path: string };
  /** 旧版本，新的在前 */
  history: RuleBody[];
}

/** 这一页核对的结果（verifyPipeline 的结果里用得到的几项） */
export interface PageVerdict { n: number; exact: number; unknown: boolean; unsure: string[]; confirmed: boolean }

export const ruleId = (origin: string, where: string, path: string): string => origin + ' ' + where + ' ' + path;

/** 管线的样子：去掉说明（ev），运行时偏移不算 */
export function pipelineShape(n: IrNode): string {
  return JSON.stringify(n, (k, v) => (k === 'ev' ? undefined : k === 'runtime' ? 0 : v));
}

function stripEv(n: IrNode): IrNode {
  return JSON.parse(JSON.stringify(n, (k, v) => (k === 'ev' ? undefined : v))) as IrNode;
}

const settled = (requests: number, unsure: string[]): boolean => requests >= 3 && unsure.length === 0;
const sameScripts = (a: RuleScript[], b: RuleScript[]): boolean => {
  // 两边都知道写入的脚本：同一地址的内容哈希要相同（地址带版本号换了也算换了）；有一边不知道时不拿它判
  if (!a.length || !b.length) return true;
  const byUrl = new Map(a.map((s) => [s.url, s.hash]));
  const shared = b.filter((s) => byUrl.has(s.url));
  return shared.length > 0 && shared.every((s) => byUrl.get(s.url) === s.hash);
};
const union = (a: string[], b: string[]): string[] => [...new Set([...a, ...b])].sort();

export type RuleChange =
  /** 新存了一条 */
  | 'created'
  /** 同一条管线又在这一页对上了，累积 */
  | 'verified'
  /** 累积以后定下来了（候选 → 定了） */
  | 'promoted'
  /** 存的那一版在这一页对不上（或者脚本换了），这一页的新管线全对上：存成新一版，旧的进历史 */
  | 'updated'
  /** 存的那一版在这一页对不上，这一页也没有全对上的管线：不信规则 */
  | 'failed'
  /** 规则停用了：不用、不改 */
  | 'disabled'
  /** 没有规则，这一页的管线也不够存 */
  | 'none';

export interface PageInput {
  origin: string;
  field: { where: string; path: string };
  /** 这一页合成、核对过的管线；没有时只核对规则 */
  root?: IrNode;
  verdict?: PageVerdict;
  /** 存的那一版管线在这一页的核对结果（面板用规则的管线、这一页反推的运行时偏移跑一遍） */
  ruleVerdict?: PageVerdict;
  endpoints: string[];
  scripts: RuleScript[];
  /** 这一页的请求里以前没算过的个数（同一页点两次不重复累积）；不给就是全部 */
  fresh?: number;
  now: number;
}

/** 这一页的管线够不够存：没有认不出的一段、3 个以上请求、全部逐字相同 */
const storable = (v: PageVerdict | undefined): v is PageVerdict => !!v && !v.unknown && v.n >= 3 && v.exact === v.n;
const passes = (v: PageVerdict | undefined): boolean => !!v && !v.unknown && v.n > 0 && v.exact === v.n;

function bodyOf(r: SiteRule): RuleBody {
  const { version, status, pipeline, scripts, requests, pages, unsure, endpoints, updatedAt } = r;
  return { version, status, pipeline, scripts, requests, pages, unsure, endpoints, updatedAt };
}

/**
 * 用这一页的结果更新（或新建）规则。existing：这个站点这个字段已有的规则。返回新的规则（不改传进来的）和发生了什么
 */
export function applyPage(existing: SiteRule | undefined, page: PageInput): { rule: SiteRule | null; change: RuleChange } {
  const at = new Date(page.now).toISOString();
  const fresh = (root: IrNode, v: PageVerdict, version: number): RuleBody => ({
    version, status: v.confirmed && settled(v.n, v.unsure) ? 'confirmed' : 'candidate', pipeline: stripEv(root), scripts: page.scripts,
    requests: v.n, pages: 1, unsure: [...v.unsure].sort(), endpoints: [...new Set(page.endpoints)].sort(), updatedAt: at,
  });
  if (!existing) {
    if (!page.root || !storable(page.verdict)) return { rule: null, change: 'none' };
    return {
      rule: { format: RULE_FORMAT, id: ruleId(page.origin, page.field.where, page.field.path), enabled: true, createdAt: at, match: { origin: page.origin, ...page.field }, history: [], ...fresh(page.root, page.verdict, 1) },
      change: 'created',
    };
  }
  if (!existing.enabled) return { rule: existing, change: 'disabled' };
  const scriptsOk = sameScripts(existing.scripts, page.scripts);
  const sameShape = !!page.root && pipelineShape(page.root) === pipelineShape(existing.pipeline);
  // 存的那一版这一页还对得上：同一条管线（这一页合成出来一样）或者面板拿规则的管线跑过一遍全对上
  const ruleOk = scriptsOk && (sameShape ? passes(page.verdict) : passes(page.ruleVerdict));
  if (ruleOk) {
    const v = sameShape ? page.verdict! : page.ruleVerdict!;
    // 还没定下来的：这一页合成出同一条管线、而且这一页的值把它定下来了（这一页的 unsure 里没有它），就算定了
    const unsure = sameShape ? existing.unsure.filter((u) => page.verdict!.unsure.includes(u)) : existing.unsure;
    const add = Math.min(page.fresh ?? v.n, v.n);
    const requests = existing.requests + add;
    const status: RuleBody['status'] = settled(requests, unsure) ? 'confirmed' : 'candidate';
    const rule: SiteRule = {
      ...existing, requests, pages: existing.pages + (add > 0 ? 1 : 0), unsure, status, endpoints: union(existing.endpoints, page.endpoints),
      scripts: page.scripts.length ? page.scripts : existing.scripts, updatedAt: at,
      // 时间那一步的运行时偏移照最近一次的
      ...(sameShape && page.root ? { pipeline: stripEv(page.root) } : {}),
    };
    return { rule, change: existing.status === 'candidate' && status === 'confirmed' ? 'promoted' : 'verified' };
  }
  if (page.root && storable(page.verdict)) {
    const rule: SiteRule = {
      ...existing, ...fresh(page.root, page.verdict, existing.version + 1),
      history: [bodyOf(existing), ...existing.history].slice(0, HISTORY_CAP),
    };
    return { rule, change: 'updated' };
  }
  return { rule: existing, change: 'failed' };
}

export function setEnabled(r: SiteRule, enabled: boolean, now: number): SiteRule {
  return { ...r, enabled, updatedAt: new Date(now).toISOString() };
}

/** 回滚到上一版；没有上一版时返回 null */
export function rollback(r: SiteRule): SiteRule | null {
  const [prev, ...rest] = r.history;
  if (!prev) return null;
  return { ...r, ...prev, history: rest };
}

// ── 从存储里读回来的（可能被改过、版本不对）：逐项检查，不对的整条不要 ──
const OPS: Record<string, (n: Record<string, unknown>) => boolean> = {
  path: (n) => typeof n.drop === 'number',
  params: (n) => (n.from === 'query' || n.from === 'query+body') && (n.order === 'sorted' || n.order === 'given'),
  field: (n) => typeof n.name === 'string',
  time: (n) => (n.unit === 'ms' || n.unit === 's') && typeof n.minus === 'number' && typeof n.runtime === 'number',
  const: (n) => typeof n.value === 'string',
  join: (n) => typeof n.sep === 'string' && isNode(n.of),
  base64: (n) => typeof n.utf8 === 'boolean' && typeof n.url === 'boolean' && typeof n.pad === 'boolean' && isNode(n.of),
  concat: (n) => typeof n.sep === 'string' && Array.isArray(n.parts) && n.parts.every(isNode),
  xor: (n) => typeof n.key === 'string' && n.key.length > 0 && Number.isInteger(n.shift) && isNode(n.of),
  urlencode: (n) => isNode(n.of),
  unknown: (n) => typeof n.what === 'string',
};
function isNode(x: unknown, depth = 0): x is IrNode {
  if (depth > 40 || !x || typeof x !== 'object' || Array.isArray(x)) return false;
  const n = x as Record<string, unknown>;
  const check = typeof n.op === 'string' ? OPS[n.op] : undefined;
  return !!check && check(n);
}
const strs = (x: unknown): x is string[] => Array.isArray(x) && x.every((s) => typeof s === 'string');
function isBody(x: unknown): x is RuleBody {
  if (!x || typeof x !== 'object') return false;
  const b = x as Record<string, unknown>;
  return Number.isInteger(b.version) && (b.status === 'confirmed' || b.status === 'candidate') && isNode(b.pipeline)
    && Array.isArray(b.scripts) && b.scripts.every((s) => !!s && typeof (s as RuleScript).url === 'string' && typeof (s as RuleScript).hash === 'string')
    && Number.isInteger(b.requests) && Number.isInteger(b.pages) && strs(b.unsure) && strs(b.endpoints) && typeof b.updatedAt === 'string'
    // 定了的必须真的够：读回来的说定了但累积不够、还有没定的，不认
    && (b.status === 'candidate' || settled(b.requests as number, b.unsure as string[]));
}
export function parseRules(x: unknown): SiteRule[] {
  if (!Array.isArray(x)) return [];
  return x.filter((r): r is SiteRule => {
    if (!isBody(r)) return false;
    const s = r as unknown as Record<string, unknown>;
    const m = s.match as Record<string, unknown> | undefined;
    return s.format === RULE_FORMAT && typeof s.enabled === 'boolean' && typeof s.createdAt === 'string'
      && !!m && typeof m.origin === 'string' && typeof m.where === 'string' && typeof m.path === 'string'
      && s.id === ruleId(m.origin, m.where, m.path) && Array.isArray(s.history) && s.history.every(isBody);
  });
}

export function findRule(rules: SiteRule[], origin: string, where: string, path: string): SiteRule | undefined {
  const id = ruleId(origin, where, path);
  return rules.find((r) => r.id === id);
}
/** 换掉（或加上）一条 */
export function putRule(rules: SiteRule[], r: SiteRule): SiteRule[] {
  return [...rules.filter((x) => x.id !== r.id), r];
}

/** 脚本内容的指纹（判脚本换没换，不用于安全）：两路 FNV-1a 32 位 */
export function scriptHash(src: string): string {
  let a = 0x811c9dc5, b = 0x01000193 ^ src.length;
  for (let i = 0; i < src.length; i++) {
    const c = src.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193) >>> 0;
    b = Math.imul(b ^ c ^ (i & 0xff), 0x01000193) >>> 0;
  }
  return 'fnv64:' + a.toString(16).padStart(8, '0') + b.toString(16).padStart(8, '0') + ':' + src.length;
}
