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
import { DIGESTS, SWAPPABLE, isMd5Shifts, type ConstSwap, type DigestName } from './algo-kit.js';
import { cipherSpec, fromTable, hasUnknown, isB64Table, isCipherSpec, openText, runPipeline, type IrNode, type IrSample } from './algorithm-ir.js';
import { heldPulled } from './held-time.js';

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
  // unsure 只是「这一页看不出来」的记号，不改算法（2026-12-10 第 4 步：记到 btoa 把外层写法定下来的那一页，和候选规则是同一条管线）。
  // by、utf8By 是「这一步是谁做的、怎么知道的」，也不改算法
  return JSON.stringify(n, (k, v) => (k === 'ev' || k === 'unsure' || k === 'by' || k === 'utf8By' ? undefined : k === 'runtime' ? 0 : v));
}

type B64 = Extract<IrNode, { op: 'base64' }>;
/** 一边按 UTF-8 写、没有依据（字都是 ASCII，先这么写的），另一边知道是 btoa、每个字符当一个字节：只是知道得多少不一样 */
const guessed = (a: B64, b: B64): boolean => a.utf8 && !a.utf8By && !b.utf8 && b.by === 'btoa';
/**
 * 2026-12-16（match/12）：是不是同一条管线。和 pipelineShape 一样比，只多认一种：Base64 那一步一边知道是浏览器自带的 btoa（每个字符当一个字节），
 * 另一边不知道、先按 UTF-8 写的。以前存的规则、代码里看不出来的那一页都是后一种，不能当成换了管线
 */
export function samePipeline(a: IrNode, b: IrNode): boolean {
  if (a.op === 'base64' && b.op === 'base64') return a.url === b.url && a.pad === b.pad && a.table === b.table && (a.utf8 === b.utf8 || guessed(a, b) || guessed(b, a)) && samePipeline(a.of, b.of);
  if (a.op === 'concat' && b.op === 'concat') return a.sep === b.sep && a.parts.length === b.parts.length && a.parts.every((p, i) => samePipeline(p, b.parts[i]));
  if (a.op !== b.op) return false;
  if ('of' in a && 'of' in b) return pipelineShape({ ...a, of: END } as IrNode) === pipelineShape({ ...b, of: END } as IrNode) && samePipeline(a.of, b.of);
  return pipelineShape(a) === pipelineShape(b);
}
const END: IrNode = { op: 'const', value: '' };
/**
 * 同一条管线（samePipeline）：now 这一页的，old 以前存的。这一页没看出是 btoa、以前看出来了的，照以前的；按 UTF-8 转字节以前有依据的也留着。
 * 返回的别的都照 now（时间的运行时偏移、这一页的说明）
 */
export function keepKnown(now: IrNode, old: IrNode): IrNode {
  if (now.op === 'concat' && old.op === 'concat' && now.parts.length === old.parts.length) {
    const parts = now.parts.map((p, i) => keepKnown(p, old.parts[i]));
    return parts.every((p, i) => p === now.parts[i]) ? now : { ...now, parts };
  }
  if (!('of' in now) || !('of' in old) || now.op !== old.op) return now;
  const of = keepKnown(now.of, old.of);
  if (now.op === 'base64' && old.op === 'base64') {
    const by = now.by ?? old.by;
    const direct = guessed(now, old);
    const utf8By = direct || !now.utf8 ? undefined : now.utf8By ?? (old.utf8 ? old.utf8By : undefined);
    if (by === now.by && !direct && utf8By === now.utf8By && of === now.of) return now;
    const { by: _by, utf8By: _u, ...rest } = now;
    return { ...rest, utf8: direct ? false : now.utf8, ...(by ? { by } : {}), ...(utf8By ? { utf8By } : {}), of };
  }
  return of === now.of ? now : ({ ...now, of } as IrNode);
}

function stripEv(n: IrNode, allowed?: string[]): IrNode {
  // allowed：规则还没定的那几处；管线各步上别的 unsure 记号去掉（规则已经定了的，不因为这一页看不出来又写回去）
  return JSON.parse(JSON.stringify(n, (k, v) => {
    if (k === 'ev') return undefined;
    if (k === 'unsure' && allowed && Array.isArray(v)) { const kept = v.filter((u: unknown) => allowed.includes(u as string)); return kept.length ? kept : undefined; }
    return v;
  })) as IrNode;
}

const settled = (requests: number, unsure: string[]): boolean => requests >= 3 && unsure.length === 0;
/**
 * 2026-12-14（DeepSeek 任务 G 的 P04）：两页记的是不是同一处看不出来的。第 5 步「这一页还有别的写法也逐字对得上，…时两种算出来不一样」那句
 * （pipeline-search otherWayNote）中间改的是什么、句尾带不带「用到了脚本里别的字面量」，换一页、换个样本的先后都会变：比的时候都不看；别的话按原话比
 */
const OTHER_WAY = /^这一页还有别的写法也逐字对得上，[\s\S]*?时两种算出来不一样，分不出是哪一种/;
export const noteKey = (u: string): string => (OTHER_WAY.test(u) ? '\u0001还有别的写法' : u);
/**
 * 2026-12-14（DeepSeek 任务 G 的 N02）：时间那一步各请求推出的偏移最多能差多少毫秒（发请求比算出值晚一些；秒的再加上这一秒里的零头）。
 * 搜索（pipeline-search solveTime）和拿规则跑（ruleRun 的 limit）用同一个数：搜索认作时间的，规则那边也认。
 * 2026-12-18 用户定「收紧」：原来毫秒的 5 秒、秒的 6 秒，现在 2 秒、3 秒（秒的多 1 秒是这一秒里的零头）。和 xor-envelope 里认时间戳的抖动同样是 2 秒；
 * 记录加密调用时断点会停住页面，算出时间和发出请求之间被拉长：真实网站上量到的单次停顿最长约 0.3 秒，一个请求中间只停几次，2 秒以内。
 * 2026-12-18（8e，match/1）：上面这句在 match/1 上不成立，一个请求中间停了 1～2 秒。页面停着的时间先从各请求的差里去掉再比（core/held-time.ts），这个数不变。
 * whole：毫秒数只到整秒（末三位都是 000，match/1 的 Date.parse(new Date())），和秒的一样多 1 秒的零头
 */
export const timeSkewLimit = (unit: 'ms' | 's', whole = false): number => (unit === 's' || whole ? 3000 : 2000);
export const sameScripts = (a: RuleScript[], b: RuleScript[]): boolean => {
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
  const sameShape = !!page.root && samePipeline(page.root, existing.pipeline);
  // 存的那一版这一页还对得上：同一条管线（这一页合成出来一样）或者面板拿规则的管线跑过一遍全对上
  const ruleOk = scriptsOk && (sameShape ? passes(page.verdict) : passes(page.ruleVerdict));
  if (ruleOk) {
    const v = sameShape ? page.verdict! : page.ruleVerdict!;
    // 还没定下来的：这一页合成出同一条管线、而且这一页的值把它定下来了（这一页的 unsure 里没有它），就算定了
    // 比的是同一处、不是同一个字（noteKey）：「还有别的写法」那句里改的是什么，换一页可能写得不一样
    const keys = sameShape ? new Set(page.verdict!.unsure.map(noteKey)) : null;
    const unsure = keys ? existing.unsure.filter((u) => keys.has(noteKey(u))) : existing.unsure;
    const add = Math.min(page.fresh ?? v.n, v.n);
    const requests = existing.requests + add;
    const status: RuleBody['status'] = settled(requests, unsure) ? 'confirmed' : 'candidate';
    const rule: SiteRule = {
      ...existing, requests, pages: existing.pages + (add > 0 ? 1 : 0), unsure, status, endpoints: union(existing.endpoints, page.endpoints),
      scripts: page.scripts.length ? page.scripts : existing.scripts, updatedAt: at,
      // 时间那一步的运行时偏移照最近一次的；以前看出来的（这一步是浏览器自带的 btoa）这一页没看出来也留着
      ...(sameShape && page.root ? { pipeline: stripEv(keepKnown(page.root, existing.pipeline), unsure) } : {}),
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
  // 只拿版本内容（不让旧版里夹带的别的字段改掉规则的身份）
  return { ...r, ...bodyOf({ ...r, ...prev } as SiteRule), history: rest };
}

// ── 从存储里读回来的（可能被改过、别的版本写的）：逐项检查，按认识的字段重新搭一份；不对的整条不要 ──
// 2026-12-10 Codex 任务 E、DeepSeek 任务 D 找出的：原型上的名字（__proto__、toString）当节点类型、嵌套深度没往下传
// （parts.every 还把下标当成了深度）、NaN / Infinity / 负数 / 第 0 版、1 MB 的串、历史版本不成序列或夹带别的规则的 id
const MAX_DEPTH = 40;
const RULE_ONLY = ['format', 'id', 'enabled', 'createdAt', 'match', 'history'];
const WHERES = new Set(['body', 'form', 'query', 'header', 'cookie', 'raw-body']);
const MAX_NODES = 2000;
const MAX_STR = 65536;
const own = (o: object, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k);
const isObj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x) && !own(x, '__proto__');
const str = (x: unknown, nonEmpty = false): x is string => typeof x === 'string' && x.length <= MAX_STR && (!nonEmpty || x.length > 0);
const int = (x: unknown, min: number): x is number => Number.isSafeInteger(x) && (x as number) >= min;
const num = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
const u32 = (x: unknown): x is number => Number.isInteger(x) && (x as number) >= 0 && (x as number) <= 0xffffffff;
const strList = (x: unknown, max: number): x is string[] => Array.isArray(x) && x.length <= max && x.every((s) => str(s));
const time = (x: unknown): x is string => str(x) && Number.isFinite(Date.parse(x));

function readNode(x: unknown, depth: number, budget: { n: number }): IrNode | null {
  if (depth > MAX_DEPTH || --budget.n < 0 || !isObj(x) || !str(x.op) || !own(OPS_READ, x.op)) return null;
  return OPS_READ[x.op](x, (c) => readNode(c, depth + 1, budget));
}
type Child = (x: unknown) => IrNode | null;
const unsureOk = (n: Record<string, unknown>): boolean => n.unsure === undefined || strList(n.unsure, 20);
/** 2026-12-14 第 5 步：各种节点都可能带 unsure（这一页看不出来的地方），读回来照样带上，不合规矩的整条不要 */
const keepUnsure = <T extends IrNode>(node: T | null, n: Record<string, unknown>): T | null => (!node || !unsureOk(n) ? null : n.unsure ? ({ ...node, unsure: [...n.unsure as string[]] }) : node);
const OPS_READ: Record<string, (n: Record<string, unknown>, child: Child) => IrNode | null> = {
  path: (n) => keepUnsure(int(n.drop, 0) && n.drop <= 16 ? { op: 'path', drop: n.drop } : null, n),
  params: (n) => ((n.from === 'query' || n.from === 'query+body') && (n.order === 'sorted' || n.order === 'given') && unsureOk(n)
    ? { op: 'params', from: n.from, order: n.order, ...(n.unsure ? { unsure: [...n.unsure as string[]] } : {}) } : null),
  field: (n) => keepUnsure(str(n.name, true) ? { op: 'field', name: n.name } : null, n),
  // 2026-12-14 第 5 步：参数写成「名字=值」的列表
  pairs: (n) => keepUnsure((n.from === 'query' || n.from === 'query+body') && (n.order === 'sorted' || n.order === 'given') && str(n.eq) && (n.eq as string).length <= 16
    ? { op: 'pairs', from: n.from, order: n.order, eq: n.eq as string } : null, n),
  // 2026-12-14（match/1）：whole 只有毫秒的那一步才有（毫秒只到整秒）
  time: (n) => keepUnsure((n.unit === 'ms' || n.unit === 's') && num(n.minus) && num(n.runtime) && (n.whole === undefined || (n.whole === true && n.unit === 'ms'))
    ? { op: 'time', unit: n.unit, minus: n.minus, runtime: n.runtime, ...(n.whole ? { whole: true as const } : {}) } : null, n),
  const: (n) => keepUnsure(str(n.value) ? { op: 'const', value: n.value } : null, n),
  join: (n, c) => { const of = str(n.sep) ? c(n.of) : null; return keepUnsure(of ? { op: 'join', sep: n.sep as string, of } : null, n); },
  base64: (n, c) => {
    if (typeof n.utf8 !== 'boolean' || typeof n.url !== 'boolean' || typeof n.pad !== 'boolean' || !unsureOk(n)) return null;
    // 2026-12-16（match/12）：by 只有浏览器自带的 btoa；utf8By 只有按 UTF-8 转字节的那一步才有
    if ((n.by !== undefined && n.by !== 'btoa') || (n.utf8By !== undefined && (!n.utf8 || (n.utf8By !== 'code' && n.utf8By !== 'wire')))) return null;
    // 2026-12-25：脚本里换过顺序的字母表；不会同时是 URL 写法，也不是 btoa 直接做的
    if (n.table !== undefined && (!isB64Table(n.table) || n.url || n.by !== undefined)) return null;
    const of = c(n.of);
    return of ? {
      op: 'base64', utf8: n.utf8, url: n.url, pad: n.pad, ...(n.table !== undefined ? { table: n.table as string } : {}), ...(n.by ? { by: 'btoa' as const } : {}), ...(n.utf8By ? { utf8By: n.utf8By as 'code' | 'wire' } : {}),
      of, ...(n.unsure ? { unsure: [...n.unsure as string[]] } : {}),
    } : null;
  },
  concat: (n, c) => {
    if (!str(n.sep) || !Array.isArray(n.parts) || !n.parts.length || n.parts.length > 64) return null;
    const parts: IrNode[] = [];
    for (const p of n.parts) { const x = c(p); if (!x) return null; parts.push(x); }
    return keepUnsure({ op: 'concat', sep: n.sep, parts }, n);
  },
  xor: (n, c) => { const of = str(n.key, true) && int(n.shift, 0) ? c(n.of) : null; return keepUnsure(of ? { op: 'xor', key: n.key as string, shift: n.shift as number, of } : null, n); },
  // 2026-12-14 第 5 步：转成字节再写成十六进制
  hex: (n, c) => {
    if (typeof n.utf8 !== 'boolean' || typeof n.upper !== 'boolean') return null;
    const of = c(n.of);
    return keepUnsure(of ? { op: 'hex', utf8: n.utf8, upper: n.upper, of } : null, n);
  },
  // 2026-12-25：截取的一段
  slice: (n, c) => { const of = int(n.from, 0) && int(n.to, 1) && (n.to as number) > (n.from as number) && (n.to as number) <= MAX_STR ? c(n.of) : null; return keepUnsure(of ? { op: 'slice', from: n.from as number, to: n.to as number, of } : null, n); },
  // 2026-12-25：分组加密；算法、模式、填充只认这几种，密钥、IV 的长度要对
  cipher: (n, c) => { const of = isCipherSpec(n) ? c(n.of) : null; return keepUnsure(of && isCipherSpec(n) ? { op: 'cipher', ...cipherSpec(n), of } : null, n); },
  urlencode: (n, c) => { const of = c(n.of); return keepUnsure(of ? { op: 'urlencode', of } : null, n); },
  // 2026-12-10 标准摘要（mashangpa 第 4 题）：算法、输出写法只认这几种
  digest: (n, c) => {
    if (!str(n.alg) || !own(DIGESTS, n.alg) || (n.out !== 'hex' && n.out !== 'HEX' && n.out !== 'base64') || !unsureOk(n)) return null;
    // 2026-12-14（match/1）：按 UTF-16 转字节；改过的常量（只有常量能换的几种，最多 64 个，都是 32 位无符号；原来的写法只认整数）
    if (n.enc !== undefined && n.enc !== 'utf16le') return null;
    let swap: ConstSwap[] | undefined;
    if (n.swap !== undefined) {
      if (!Array.isArray(n.swap) || !n.swap.length || n.swap.length > 64 || !SWAPPABLE.includes(n.alg as DigestName)) return null;
      swap = [];
      for (const x of n.swap) {
        if (!isObj(x) || !u32(x.from) || !u32(x.to) || (x.text !== undefined && !(str(x.text) && /^-?(?:\d{1,20}|0x[0-9a-f]{1,16})$/i.test(x.text)))) return null;
        swap.push({ from: x.from, to: x.to, ...(x.text !== undefined ? { text: x.text } : {}) });
      }
    }
    // 2026-12-25：改过的 MD5 左移位数
    if (n.shifts !== undefined && (n.alg !== 'MD5' || !isMd5Shifts(n.shifts))) return null;
    // 2026-12-25：HMAC 的密钥；不和 UTF-16、改过的常量一起用，没有分组长度的（CRC32）不能做 HMAC
    if (n.hmac !== undefined && (!str(n.hmac, true) || n.enc !== undefined || swap || n.shifts !== undefined || !DIGESTS[n.alg as DigestName].block)) return null;
    const of = c(n.of);
    return of ? { op: 'digest', alg: n.alg as DigestName, out: n.out, ...(n.enc ? { enc: 'utf16le' as const } : {}), ...(swap ? { swap } : {}), ...(n.shifts !== undefined ? { shifts: [...n.shifts as number[]] } : {}), ...(n.hmac !== undefined ? { hmac: n.hmac as string } : {}), of, ...(n.unsure ? { unsure: [...n.unsure as string[]] } : {}) } : null;
  },
  unknown: (n) => (str(n.what) ? { op: 'unknown', what: n.what } : null),
};

function readBody(x: unknown): RuleBody | null {
  if (!isObj(x)) return null;
  if (!int(x.version, 1) || (x.status !== 'confirmed' && x.status !== 'candidate') || !int(x.requests, 1) || !int(x.pages, 1)
    || !strList(x.unsure, 20) || !strList(x.endpoints, 500) || !time(x.updatedAt) || !Array.isArray(x.scripts) || x.scripts.length > 50) return null;
  const scripts: RuleScript[] = [];
  for (const s of x.scripts) { if (!isObj(s) || !str(s.url) || !str(s.hash)) return null; scripts.push({ url: s.url, hash: s.hash }); }
  const pipeline = readNode(x.pipeline, 0, { n: MAX_NODES });
  // 存进去的从来不会有认不出的一段；定了的必须真的够
  if (!pipeline || hasUnknown(pipeline) || (x.status === 'confirmed' && !settled(x.requests, x.unsure))) return null;
  return { version: x.version, status: x.status, pipeline, scripts, requests: x.requests, pages: x.pages, unsure: [...x.unsure], endpoints: [...x.endpoints], updatedAt: x.updatedAt };
}

function readRule(x: unknown): SiteRule | null {
  if (!isObj(x) || x.format !== RULE_FORMAT || typeof x.enabled !== 'boolean' || !time(x.createdAt) || !isObj(x.match) || !Array.isArray(x.history) || x.history.length > HISTORY_CAP) return null;
  const m = x.match;
  // 12-10 Codex 任务 E：id 用空格拼，origin 里带空格、位置不是那 6 种时会撞——这样的不收；找规则也按匹配范围逐项比（findRule）
  if (!str(m.origin, true) || /\s/.test(m.origin) || !WHERES.has(m.where as string) || !str(m.path, true) || x.id !== ruleId(m.origin, m.where as string, m.path)) return null;
  const body = readBody(x);
  if (!body || Date.parse(x.createdAt as string) > Date.parse(body.updatedAt)) return null;
  // 历史：新的在前，版本号严格变小、都比当前小，时间不晚于后一版
  const history: RuleBody[] = [];
  let newer = body;
  for (const h of x.history) {
    // 旧版里只能有版本内容：夹带 id、match 这类规则级的字段（想借回滚改掉规则身份）整条不要
    if (isObj(h) && RULE_ONLY.some((k) => own(h, k))) return null;
    const b = readBody(h);
    if (!b || b.version >= newer.version || Date.parse(b.updatedAt) > Date.parse(newer.updatedAt)) return null;
    history.push(b);
    newer = b;
  }
  return { format: RULE_FORMAT, id: x.id as string, enabled: x.enabled, createdAt: x.createdAt as string, match: { origin: m.origin, where: m.where as string, path: m.path }, history, ...body };
}

export function parseRules(x: unknown): SiteRule[] {
  if (!Array.isArray(x)) return [];
  const out: SiteRule[] = [];
  for (const r of x) {
    const v = readRule(r);
    // 同一个站点同一个字段只留一条（后写的）
    if (v) { const i = out.findIndex((o) => o.id === v.id); if (i >= 0) out.splice(i, 1); out.push(v); }
  }
  return out;
}

export function findRule(rules: SiteRule[], origin: string, where: string, path: string): SiteRule | undefined {
  return rules.find((r) => r.match.origin === origin && r.match.where === where && r.match.path === path);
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

// ── 这一页合成不出管线时（例如只有一个请求，反推不出密钥）直接用存的规则 ──
/** Base64 解成字符串（每个字节一个字符，utf8 时按 UTF-8 解）；不是 Base64 时 null */
function unBase64(v: string, url: boolean, utf8: boolean): string | null {
  const std = url ? v.replace(/-/g, '+').replace(/_/g, '/') : v;
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(std) || (url ? /[+/]/.test(v) : /[-_]/.test(v))) return null;
  const pad = std.replace(/=+$/, '');
  if (pad.length % 4 === 1) return null;
  const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const bytes: number[] = [];
  let acc = 0, bits = 0;
  for (const c of pad) { acc = (acc << 6) | A.indexOf(c); bits += 6; if (bits >= 8) { bits -= 8; bytes.push((acc >> bits) & 0xff); } }
  if (!utf8) return String.fromCharCode(...bytes);
  try { return new TextDecoder('utf-8', { fatal: true }).decode(new Uint8Array(bytes)); } catch { return null; }
}
/** 十六进制解成字符串（每个字节一个字符，utf8 时按 UTF-8 解）；不是十六进制时 null */
function unHex(v: string, utf8: boolean): string | null {
  if (v.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(v)) return null;
  const bytes = new Uint8Array(v.length / 2);
  for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(v.slice(2 * i, 2 * i + 2), 16);
  if (!utf8) { let o = ''; for (const b of bytes) o += String.fromCharCode(b); return o; }
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { return null; }
}
/** 有这次请求的输入（路径、参数）时给 timeOfValue：拼接的分隔符是空的，靠算出别的各段找时间那一段 */
type TimeSample = { time: number; held?: number; value: string; path?: string; query?: { name: string; value: string }[]; body?: { name: string; value: string }[] };
const fullSample = (s: TimeSample | undefined): IrSample | null => (s && typeof s.path === 'string' && Array.isArray(s.query) && Array.isArray(s.body) ? s as IrSample : null);
/** 从线上的值往回解到时间那一段：外层 urlencode（值已经是解码后的）→ base64 / 十六进制 → xor → concat 里的 time。拿不到时 null */
const reEsc = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** 摘要那一步写出来固定几个字符（十六进制、Base64）：和时间直接连着时按长度切开（不然摘要末尾的数字会算进时间） */
const digestWidth = (n: IrNode): number | null => (n.op === 'slice' ? n.to - n.from : n.op === 'digest' ? (n.out === 'base64' ? Math.ceil(DIGESTS[n.alg].size / 3) * 4 : DIGESTS[n.alg].size * 2) : null);
/** 这一步（和它里面的几层）有没有时间那一步 */
const hasTime = (n: IrNode): boolean => n.op === 'time' || ('of' in n && hasTime(n.of)) || (n.op === 'concat' && n.parts.some(hasTime));

/**
 * 2026-12-26：最外面几层只是编码、里面是分组加密的管线：用它的密钥解得开这个值吗。不是这样的管线、值不是这种编码：null（说不上）。
 * 解不开就是换了密钥；从明文里取时间（timeOfValue）取不出来时，靠它和「时间看不出来」分开
 */
export function cipherOpens(root: IrNode, value: string): boolean | null {
  let n: IrNode = root, v: string | null = value;
  for (let guard = 0; guard < 8 && v !== null; guard++) {
    if (n.op === 'cipher') return openText(n, v) !== null;
    if (n.op === 'base64') { const std: string | null = n.table ? fromTable(v, n.table) : v; v = std === null ? null : unBase64(std, n.url, n.utf8); }
    else if (n.op === 'hex') v = unHex(v, n.utf8);
    else if (n.op !== 'urlencode') return null;
    n = n.of;
  }
  return null;
}

export function timeOfValue(root: IrNode, value: string, sample?: TimeSample): { t: number; node: Extract<IrNode, { op: 'time' }> } | null {
  let n: IrNode = root, v = value;
  for (let guard = 0; guard < 16; guard++) {
    // 剥到最后就是时间本身（外面没有拼接）
    if (n.op === 'time') return /^-?\d+$/.test(v) ? { t: Number(v), node: n } : null;
    if (n.op === 'urlencode') { n = n.of; continue; }
    if (n.op === 'base64') { const std = n.table ? fromTable(v, n.table) : v; const d = std === null ? null : unBase64(std, n.url, n.utf8); if (d === null) return null; v = d; n = n.of; continue; }
    if (n.op === 'cipher') { const d = openText(n, v); if (d === null) return null; v = d; n = n.of; continue; }
    if (n.op === 'hex') { const d = unHex(v, n.utf8); if (d === null) return null; v = d; n = n.of; continue; }
    if (n.op === 'xor') { let o = ''; for (let i = 0; i < v.length; i++) o += String.fromCharCode(v.charCodeAt(i) ^ n.key.charCodeAt((i + n.shift) % n.key.length)); v = o; n = n.of; continue; }
    if (n.op === 'concat') {
      // 时间那一步在哪一段里（直接是时间，或者在这一段里面几层：第 5 步搜出来的会有）。
      // 2026-12-14（match/1：摘要(时间) + "丨" + 时间）：有直接是时间的一段时从它取，里面几层才有时间的那几段当成任意一段
      const direct = n.parts.findIndex((p) => p.op === 'time');
      const i = direct >= 0 ? direct : n.parts.findIndex(hasTime);
      if (i < 0) return null;
      const part = n.parts[i];
      const segs = n.sep ? v.split(n.sep) : [v];
      let mid: string;
      if (segs.length === n.parts.length) mid = segs[i];
      else {
        // 2026-12-14 第 5 步：分隔符是空的（或者别的段里也有分隔符）：用这次请求算出别的各段，时间那几段（同一个时间可以出现几次）当数字，
        // 里面几层才有时间的那一段只能有一个；一次匹配，取第一段时间所在的那一段
        const smp = fullSample(sample);
        if (!smp) return null;
        const timed = n.parts.filter(hasTime);
        if (direct < 0 && timed.length > 1) return null;
        let re = '^';
        let group = 0, at = 1;
        for (let k = 0; k < n.parts.length; k++) {
          if (k) re += reEsc(n.sep);
          const p = n.parts[k];
          if (p.op === 'time') { if (k === i) at = group + 1; group++; re += '(-?\\d+)'; continue; }
          if (hasTime(p)) { if (k === i) at = group + 1; group++; const w = direct >= 0 ? digestWidth(p) : null; re += w ? '([\\s\\S]{' + w + '})' : direct >= 0 ? '([\\s\\S]*?)' : '([\\s\\S]*)'; continue; }
          const r = runPipeline(p, smp);
          if ('error' in r) return null;
          re += reEsc(r.value);
        }
        const m = new RegExp(re + '$').exec(v);
        if (!m) return null;
        mid = m[at];
      }
      if (part.op === 'time') return /^-?\d+$/.test(mid) ? { t: Number(mid), node: part } : null;
      n = part; v = mid;
      continue;
    }
    return null;
  }
  return null;
}
export interface RuleRun {
  /** 时间那一步换成这一页的运行时偏移以后的管线 */
  root: IrNode;
  /** 各样本的时钟（解出的时间推回去的） */
  clocks: (number | undefined)[];
  /** 这一页的运行时偏移（发请求的时间 − 减去的数 − 解出的时间，取第一个样本的；2026-12-18 起先去掉页面停着的那部分，见 heldPulled）；管线里没有时间那一步时 null */
  runtime: number | null;
  /** 各样本推出的偏移和它最多差多少毫秒（应该只有几毫秒到几百毫秒） */
  skew: number;
  /** skew 最多能到多少（timeSkewLimit：毫秒的 2 秒、秒的 3 秒）；超过就是时间那一步对不上这一页 */
  limit: number;
}
/**
 * 用存的管线在这一页跑：时间那一步，用规则里的密钥把线上的值解开、取出时间那一段，推回这一页的运行时偏移。
 * 这样时间那一段按定义对得上，别的各步（参数、路径、常量、密钥、外层写法）逐字核对
 */
export function ruleRun(root: IrNode, samples: TimeSample[]): RuleRun {
  const tv = samples.map((s) => timeOfValue(root, s.value, s));
  const first = tv.findIndex((x) => x !== null);
  if (first < 0) return { root, clocks: samples.map(() => undefined), runtime: null, skew: 0, limit: timeSkewLimit('ms') };
  const node = tv[first]!.node;
  const scale = node.unit === 's' ? 1000 : 1;
  // 2026-12-18（8e，match/1）：去掉页面停着的那部分（core/held-time.ts heldPulled）：记录加密调用时断点停住页面，请求晚发了；没停过的和原来一样
  const raw = samples.map((s, i) => (tv[i] ? s.time - node.minus - tv[i]!.t * scale : null));
  const got = raw.flatMap((x, i) => (x === null ? [] : [i]));
  const pulled = heldPulled(got.map((i) => raw[i]!), got.map((i) => samples[i].held));
  const at = new Map(got.map((i, k) => [i, pulled[k]]));
  const est = (i: number): number | null => at.get(i) ?? null;
  const runtime = est(first)!;
  const skew = Math.max(0, ...samples.map((_, i) => est(i)).filter((x): x is number => x !== null).map((x) => Math.abs(x - runtime)));
  // 几段时间各有偏移时（第 5 步搜出来的会有）：都平移同一个差，保留它们之间的差（只有一段、或者偏移都一样时和直接换成 runtime 一样）
  const shift = runtime - node.runtime;
  const swapped = JSON.parse(JSON.stringify(root), (k, x) => (k === 'runtime' && typeof x === 'number' ? x + shift : x)) as IrNode;
  // 秒的：时钟取这一秒的开头再加上偏移的毫秒，算出来的秒数和解出的一样
  const clocks = tv.map((x) => (x ? x.t * scale + node.minus + runtime : undefined));
  return { root: swapped, clocks, runtime, skew, limit: timeSkewLimit(node.unit, node.whole === true || tv.every((x) => !x || x.t % 1000 === 0)) };
}
