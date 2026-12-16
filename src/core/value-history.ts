/**
 * 2026-12-06 用户（华能电商 ec.chng.com.cn，瑞数）：读了「华能电商瑞数Cookie与Token生成流程.md」后说「瑞数这里还是不太行……再去改进一下插件」。
 * 那份流程里最要紧的结论都是比较同一个字段的多个值得出的：
 *   · kbfJdf1e 每个请求都不同；同一次页面加载里各个值中间有一大段相同（会话块），刷新页面后这一段整个换掉；
 *   · 服务器发的 Cookie 一直不变，脚本写的 Cookie 每个请求都换（实测：发每个接口请求之前都重写）。
 * 这些不用读代码，只看实际发出的值就能定。这里是纯计算：给出这次页面加载里的值、之前几次页面加载里的值，
 * 说它怎么变（每个请求都换 / 一次页面加载里不变、刷新后换 / 刷新几次都不变），以及各个值共有的那一段在哪。
 * 不认某个网站、某个字段名；面板把同一主机上同名同位置的字段（地址参数、请求头、Cookie、正文字段）放在一起比。
 */

export type LifecycleKind =
  /** 这次页面加载里只见到一个值，也没有之前的页面加载可比 */
  | 'single'
  /** 这次页面加载里每个请求的值都不同 */
  | 'per-request'
  /** 这次页面加载里不变（两个以上的请求），没有之前的页面加载可比 */
  | 'per-load-unknown'
  /** 这次页面加载里不变，和之前的页面加载不同：跟着页面加载换 */
  | 'per-load'
  /** 这次页面加载里不变，之前几次页面加载也都是这个值 */
  | 'constant'
  /** 这次页面加载里有的相同、有的不同 */
  | 'mixed'
  /**
   * 每次页面加载都只见到一个请求带它，和之前的不同：分不出是每个请求都换还是跟着页面加载换
   * （2026-12-06 d2 复核：qcc 的 Content 是 AES-CBC，刷新后第一个请求曾被写成「一次页面加载里不变，刷新后换了」）
   */
  | 'differs-from-prev';

export interface ValueLifecycle {
  kind: LifecycleKind;
  /** 这次页面加载里带这个字段的请求数、不同的值的个数 */
  n: number;
  distinct: number;
  /** 拿来比的之前的页面加载有几次（有这个字段的） */
  prevLoads: number;
  /** 之前的页面加载里有几次的值和这次的相同（只在这次页面加载里不变时算） */
  prevSame?: number;
  /** 之前的页面加载里，每个请求都换值的有几次（kind 为 per-request 时看） */
  prevPerRequest?: number;
}

/** cur：这次页面加载里的值（按发出的先后）；prev：之前每一次页面加载里的值（最近的在最后），没有这个字段的那一次给空数组 */
export function valueLifecycle(cur: readonly string[], prev: readonly (readonly string[])[]): ValueLifecycle {
  const n = cur.length;
  const distinct = new Set(cur).size;
  const loads = prev.filter((p) => p.length > 0);
  const base = { n, distinct, prevLoads: loads.length };
  if (n >= 2 && distinct === n) {
    return { kind: 'per-request', ...base, prevPerRequest: loads.filter((p) => p.length >= 2 && new Set(p).size === p.length).length };
  }
  if (distinct > 1) return { kind: 'mixed', ...base };
  if (n === 0) return { kind: 'single', ...base };
  const v = cur[0];
  // 之前的页面加载里，值只有一个的才拿来比（每个请求都换的那种和这次的不是一回事）
  const steady = loads.filter((p) => new Set(p).size === 1);
  if (!steady.length) return { kind: n >= 2 ? 'per-load-unknown' : 'single', ...base };
  const same = steady.filter((p) => p[0] === v).length;
  // 和之前的都相同：同一个值出现在几次页面加载里，不会是每个请求都换的
  if (same === steady.length) return { kind: 'constant', ...base, prevLoads: steady.length, prevSame: same };
  // 不同：要见过「一次页面加载里两个以上的请求都是同一个值」，才说得上是跟着页面加载换
  const steadyWithin = (n >= 2) || steady.some((p) => p.length >= 2);
  return { kind: steadyWithin ? 'per-load' : 'differs-from-prev', ...base, prevLoads: steady.length, prevSame: same };
}

/** 带它的请求到这么多个、值全都一样，就算「三次都不变」（见 neverChanged） */
export const STEADY_REQUESTS = 3;
/**
 * 2026-12-16 用户：「怎么变的如果三次都不变，就显示成绿色」：带这个字段的请求（这次和刷新前几次页面加载的）有 STEADY_REQUESTS 个以上，值全都和 v 一样。
 * 有一个不一样就不算，包括 valueLifecycle 不拿来比的那几次（之前那次页面加载里每个请求都换的）
 */
export function neverChanged(v: string, cur: readonly string[], prev: readonly (readonly string[])[], requests: number): boolean {
  return requests >= STEADY_REQUESTS && cur.every((x) => x === v) && prev.every((p) => p.every((x) => x === v));
}

export interface SharedBlock {
  /** 各个值共有的那一段 */
  text: string;
  /** 在 of（给的第一个值）里的起止位置（从 0 数，end 不含） */
  start: number;
  end: number;
  /** of 的长度 */
  of: number;
}

/** 太长的值不找（逐段比较的量和长度的平方成正比） */
export const SHARED_MAX_LEN = 2048;

/**
 * 几个互不相同的值里都有的最长的一段（至少 minLen 个字符，并且不短于最短的值的六分之一）。
 * 第一个值是要定位的那个（面板里点的那一个），位置按它算。少于两个不同的值、没有够长的共同段：null
 */
export function sharedBlock(values: readonly string[], minLen = 12): SharedBlock | null {
  const uniq = [...new Set(values)].filter((v) => v.length > 0);
  if (uniq.length < 2 || uniq.some((v) => v.length > SHARED_MAX_LEN)) return null;
  const first = uniq[0];
  const shortest = uniq.reduce((a, b) => (b.length < a.length ? b : a));
  const floor = Math.max(minLen, Math.ceil(shortest.length / 6));
  if (shortest.length < floor) return null;
  const others = uniq.filter((v) => v !== shortest);
  /** shortest 里长 L、在其余每个值里都出现的一段（第一个找到的） */
  const common = (L: number): string | null => {
    for (let i = 0; i + L <= shortest.length; i++) {
      const s = shortest.slice(i, i + L);
      if (others.every((v) => v.includes(s))) return s;
    }
    return null;
  };
  // 有长 L 的共同段，就有长 L-1 的：二分找最长
  let lo = floor, hi = shortest.length;
  let best = common(lo);
  if (!best) return null;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    const got = common(mid);
    if (got) { best = got; lo = mid; } else hi = mid - 1;
  }
  const start = first.indexOf(best);
  return { text: best, start, end: start + best.length, of: first.length };
}

/** 一个值像不像毫秒时间戳，离 at（毫秒）多远：13 位数字、和 at 差不到一天；不像时 null */
export function msTimestampNear(value: string, at: number): number | null {
  if (!/^1\d{12}$/.test(value)) return null;
  const d = Number(value) - at;
  return Math.abs(d) < 86_400_000 ? d : null;
}

/** 地址里像毫秒时间戳的参数（名字、值、和 at 差多少毫秒）：第一个 */
export function msTimestampParam(url: string, at: number): { name: string; value: string; delta: number } | null {
  let u: URL;
  try { u = new URL(url); } catch { return null; }
  let hit: { name: string; value: string; delta: number } | null = null;
  u.searchParams.forEach((value, name) => {
    const d = hit ? null : msTimestampNear(value, at);
    if (d !== null) hit = { name, value, delta: d };
  });
  return hit;
}

/** Set-Cookie 的过期时间（毫秒时间戳）：Max-Age 优先，其次 Expires；都没有（会话 Cookie）或写错了：null。now：收到这个响应的时间 */
export function setCookieExpiry(line: string, now: number): number | null {
  const attrs = line.split(';').slice(1).map((s) => s.trim());
  for (const a of attrs) {
    const m = /^max-age\s*=\s*(-?\d+)$/i.exec(a);
    if (m) return now + Number(m[1]) * 1000;
  }
  for (const a of attrs) {
    const m = /^expires\s*=\s*(.+)$/i.exec(a);
    if (m) { const t = Date.parse(m[1]); if (Number.isFinite(t)) return t; }
  }
  return null;
}

/** 有效期写成「到 2036-12-03（约 10 年）」这样：until 是过期时间，from 是设的时间 */
export function expiryText(until: number, from: number): string {
  const d = new Date(until);
  const day = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  const ms = until - from;
  if (ms <= 0) return '到 ' + day + '（已过期，用来删掉它）';
  const days = ms / 86_400_000;
  const span = days >= 365 * 1.5 ? '约 ' + Math.round(days / 365) + ' 年' : days >= 60 ? '约 ' + Math.round(days / 30) + ' 个月' : days >= 2 ? '约 ' + Math.round(days) + ' 天'
    : ms >= 7_200_000 ? '约 ' + Math.round(ms / 3_600_000) + ' 小时' : '约 ' + Math.max(1, Math.round(ms / 60_000)) + ' 分钟';
  return '到 ' + day + '（' + span + '）';
}
