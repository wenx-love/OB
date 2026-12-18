/**
 * 2026-12-18（8e，match/1）：页面停着的时间。开着「记录加密调用」翻两页，第 2、3 个请求从算出时间到发出，比不记录时多了 1.2 秒、2.2 秒：
 * 断点停住页面时，时钟照走，脚本不动。认时间那一步（pipeline-search 的 solveTime、site-rules 的 ruleRun）各请求的差因此拉开，
 * 压在 timeSkewLimit 的 3 秒线上，有一次超过，加密方式成了不确定。
 * 这里只按页面停着的时间放宽，别的不放宽：停着的那段从各请求的差里去掉，再按原来的 2 秒、3 秒比。没停过的请求和原来一样。
 * 谁停的都算（记录加密调用的断点、用户自己的断点、被跳过的 debugger、单步）：页面停着，算出的时间就旧了这么多。
 * 认 XOR 包里时间戳的那几处（xor-envelope）不用这里：那几处的阈值是用户 2026-12-08 定的，放宽过就在对抗的例子里给错密钥。
 */

/** 往回数页面自己跑的时间，数满这么多毫秒为止：timeSkewLimit 最大的那个（秒的、只到整秒的毫秒是 3 秒） */
export const HELD_RUN_MS = 3000;

/**
 * 发请求那一刻（t，毫秒）以前页面停着的毫秒数：从 t 往回走，只数页面自己跑的时间，数满 run 为止，把这一路上的停顿加起来。
 * 时间是在页面自己跑的最后 run 毫秒里算出来的话，这些停顿都可能夹在「算出时间」和「发出请求」中间；
 * 更早的停顿夹不进去（页面自己跑的就超过 run 了，差本来就超过上限），不算。
 * spans：页面停着的各段，按先后排、互不重叠，平铺成 [起, 止, 起, 止, …]，和 t 用同一个钟。t 以后才开始的段不算，跨过 t 的只算到 t
 */
export function heldBefore(spans: readonly number[], t: number, run: number = HELD_RUN_MS): number {
  let held = 0, ran = 0, cur = t;
  for (let k = spans.length - 2; k >= 0; k -= 2) {
    const a = spans[k];
    if (!(a < cur)) continue;
    const b = Math.min(spans[k + 1], cur);
    ran += cur - b;
    if (ran >= run) break;
    held += b - a;
    cur = a;
  }
  return held;
}

/** 请求上带多久以内的停顿段（毫秒）：开着记录时，8e 在 match/1 上量到读钟到发出最长 11 秒（用电池） */
export const STOPS_BACK_MS = 20_000;
/** 请求上最多带几段停顿（多了留最近的） */
export const STOPS_MAX = 2000;

/**
 * 2026-12-18（8e 实测 match/1）：往回只数页面自己跑的 3 秒，算出的 held 只有多出来的时间的一小部分（548 毫秒对 2～3 秒、1.1 秒对 7 秒）。
 * 要分清是 3 秒的窗口漏了更早的停顿，还是记录时页面没停也变慢了，先把停顿段本身带在请求上：
 * 发请求那一刻（t）以前 back 毫秒里页面停着的各段，换成相对 t 的毫秒（负数），按先后平铺成 [起, 止, 起, 止, …]。
 * 跨过窗口开头的从开头算起，跨过 t 的止于 0；最多 max 段，多了留最近的。spans 同 heldBefore
 */
export function stopsBefore(spans: readonly number[], t: number, back: number = STOPS_BACK_MS, max: number = STOPS_MAX): number[] {
  const rev: number[] = [];
  for (let k = spans.length - 2; k >= 0 && rev.length < max * 2; k -= 2) {
    const a = spans[k];
    if (!(a < t)) continue;
    const b = Math.min(spans[k + 1], t);
    if (b <= t - back) break;
    rev.push(b - t, Math.max(a, t - back) - t);
  }
  return rev.reverse();
}

/**
 * 各请求「发请求的时间 − 值里的时间」（d，毫秒）去掉页面停着的那部分。停着只会让 d 变大，真实的 d 在 [d − held, d] 里。
 * 各个往最小的那个 d 靠，最多靠 held：这是各次差得最少的一组，最大的减最小的正好是 max(d − held) − min(d)。
 * held 都是 0（没停过）时就是 d 本身。held 不是正数的当 0
 */
export function heldPulled(d: readonly number[], held: readonly (number | undefined)[]): number[] {
  if (!d.length) return [];
  const lo = Math.min(...d);
  return d.map((x, i) => {
    const h = held[i];
    return typeof h === 'number' && h > 0 ? Math.max(x - h, lo) : x;
  });
}
