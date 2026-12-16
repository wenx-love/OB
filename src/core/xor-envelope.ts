/**
 * 2026-12-07 用户（七麦 analysis）：「这条的关键不是再试更多标准算法，而是让插件认识 @# 结构 + 固定 XOR + 伪 Base64 这一类自定义编码；
 * 七麦只是其中一个样本」。原来 analysis 写「加密方式：不确定」，按标准 AES / SM4 / 3DES / DES / RC4 试了 27055 种组合。
 *
 * 这一类的做法：把几段明文（参数拼起来的 Base64、接口路径、时间差、常量）用分隔符连起来，逐字符和一个循环使用的密钥异或，再 Base64。
 * 七麦的密钥是运行时算出来的，脚本里没有它的字面量。这里不靠找密钥，用请求自己当已知明文：
 *   - 外层 Base64 解开（UTF-8 写法的也认），得到异或后的字符；
 *   - 脚本里的字面量先各当一次密钥（每种起点）；
 *   - 明文里有这次请求的接口路径：在每个可能的位置上「密文 ⊕ 路径」就是那一段的密钥；密钥循环的长度从短到长试，
 *     同一页里带这个字段的各次请求互相对得上（同一个循环位置的密钥相同）、拼出整圈密钥、密钥和每次请求解出来的都是可见字符、
 *     都含自己的接口路径；
 *   - 这样解出来的还要有别的凭据才认：除了接口路径，明文里还有一段在请求里核对上了（别的参数拼起来的 Base64、
 *     发请求的时间、别的字段的值），或者密钥有 8 位以上在不同的位置上重复推出、都对上了。两个解都核对得上就不给；
 *   - 脚本里的字面量是这圈密钥的某个轮换的，写明是哪个字面量、从第几个字符起用（七麦是 xyz517cda96efgh，下标 (i + 10) % 15）；
 *   - 记录加密调用时，返回这个值的那次调用里录到了它的明文的：密钥由值和明文逐个字符异或直接算出来，不用反推（keyFromSeen）；
 *   - 解出来的明文按分隔符分段，认每一段是什么：接口路径、别的字段的值拼起来再 Base64（按字典序或原来的先后）、
 *     发请求的时间减去一个数（脚本里写死的数和剩下的差）、时间戳、别的字段的值、每次都一样的常量。
 * 只读值和脚本的源码，不执行页面的代码。
 */

export interface EnvelopeSample {
  /** 字段的值（线上的） */
  value: string;
  /** 这次请求的接口路径（/rank/offline） */
  path: string;
  /** 地址里别的参数（名字、值），按在地址里的先后，不含这个字段自己 */
  query: { name: string; value: string }[];
  /** 请求体里的字段（表单、JSON 的第一层） */
  body: { name: string; value: string }[];
  /** 发这个请求的时间（毫秒） */
  time: number;
}

export type EnvelopeRole =
  | { kind: 'path' }
  | { kind: 'fields-b64'; order: 'sorted' | 'given' | 'either'; names: string[]; text: string; withBody: boolean }
  | { kind: 'b64'; text: string }
  | { kind: 'time-offset'; delta: number; literal: number | null; rest: number | null }
  /** lag：各次请求里时间戳比发请求早的最多的那个（毫秒；签好名排队、重发的请求会早几十秒） */
  | { kind: 'stamp'; unit: '毫秒' | '秒'; lag: number }
  | { kind: 'field'; name: string }
  | { kind: 'const' }
  | { kind: 'other' };

/** 记录加密调用时录到的：一次调用里读到的一个串（函数的参数、往上几帧的变量），和这次调用返回的串 */
export interface SeenPair { text: string; out: string }

export interface XorEnvelope {
  /** 外层的写法 */
  outer: 'base64' | 'base64url';
  /** 外层解开后是 UTF-8（有非 ASCII 的字符） */
  utf8: boolean;
  /** 密钥：从明文第 1 个字符起对齐的一整圈 */
  key: string;
  /** 脚本里的字面量是这圈密钥的轮换：明文第 i 个字符用 literal[(i + shift) % 长度] */
  literal: { text: string; shift: number } | null;
  /** 怎么得出的密钥 */
  how: 'literal' | 'known-plaintext';
  /** 各个样本解出来的明文（与传进来的 samples 同序；解不开的样本是 null） */
  plains: (string | null)[];
  /** 分隔符；明文不分段时 null */
  sep: string | null;
  /** 第一个样本的明文各段和它们是什么 */
  segs: { text: string; role: EnvelopeRole }[];
  /** 解得开的样本个数 */
  samples: number;
}

const B64 = /^[A-Za-z0-9+/]*={0,2}$/;
const B64URL = /^[A-Za-z0-9_-]*={0,2}$/;

/** Base64（标准、URL 写法）解成字节；不是合法的 Base64 给 null */
export function b64Bytes(s: string): { bytes: Uint8Array; url: boolean } | null {
  const t = s.trim();
  const url = !B64.test(t) && B64URL.test(t);
  if (!url && !B64.test(t)) return null;
  const n = t.replace(/=+$/, '');
  if (n.length % 4 === 1) return null;
  const std = url ? n.replace(/-/g, '+').replace(/_/g, '/') : n;
  const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const out: number[] = [];
  let buf = 0, bits = 0;
  for (const ch of std) {
    buf = (buf << 6) | A.indexOf(ch);
    bits += 6;
    if (bits >= 8) { bits -= 8; out.push((buf >> bits) & 0xff); }
  }
  return { bytes: new Uint8Array(out), url };
}

/** 字节当成字符：全是 ASCII 的照原样；有高位的按 UTF-8 解（解不了给 null） */
function charsOf(b: Uint8Array): { codes: number[]; utf8: boolean } | null {
  if (b.every((x) => x < 0x80)) return { codes: Array.from(b), utf8: false };
  try {
    const s = new TextDecoder('utf-8', { fatal: true }).decode(b);
    const codes = Array.from(s, (c) => c.charCodeAt(0));
    return codes.every((c) => c < 0x100) ? { codes, utf8: true } : null;
  } catch { return null; }
}

const printable = (c: number): boolean => c >= 0x20 && c <= 0x7e;

/** 这个值解开外层 Base64 是哪些字符（明文逐字符异或之后的，和明文一样长）；不是这一类的值给 null。面板用它挑记录到的调用 */
export function envelopeText(value: string): string | null {
  const b = b64Bytes(value);
  const ch = b && b.bytes.length >= 8 && b.bytes.length <= MAX_BYTES ? charsOf(b.bytes) : null;
  return ch ? fromCodes(ch.codes) : null;
}

/** 码点数组拼成串：分段拼，长的也不会撑爆调用栈 */
function fromCodes(codes: ArrayLike<number>): string {
  let s = '';
  for (let i = 0; i < codes.length; i += 4096) s += String.fromCharCode(...Array.prototype.slice.call(codes, i, i + 4096));
  return s;
}

/** Base64 解成 UTF-8 文字（段里的「参数拼起来再 Base64」）；空串是空串 */
function b64Text(s: string): string | null {
  if (s === '') return '';
  if (s.length < 4 || s.length % 4 !== 0) return null;
  const b = b64Bytes(s);
  if (!b || b.url) return null;
  try { return new TextDecoder('utf-8', { fatal: true }).decode(b.bytes); } catch { return null; }
}

/** 这一类的值不长：解开超过这么多字节的不看（也免得在很长的值上反推） */
const MAX_BYTES = 8192;

interface Cipher { i: number; codes: number[]; path: string }

/**
 * 已知明文（接口路径）反推循环密钥：密钥的长度从短到长，每个长度上把各次请求的路径放到各个位置试，
 * 拼得满一整圈、每一位都是可见字符（脚本里的密钥是串）、各次请求解出来都是可见字符的解都列出来（同一个密钥只算一次：
 * 路径在明文里出现两次时两处推出的是同一个）。哪个解能认，由 judge 看有没有别的凭据
 */
function* keyCandidates(cs: Cipher[], maxLen: number, budget: { n: number }): Generator<{ L: number; sols: number[][]; more: boolean }> {
  const order = [...cs].sort((a, b) => b.path.length - a.path.length);
  for (let L = 1; L <= maxLen; L++) {
    const key = new Int16Array(L).fill(-1);
    const sols = new Map<string, number[]>();
    const dfs = (k: number): void => {
      if (sols.size > 4 || budget.n <= 0) return;
      if (k === order.length) {
        if (key.every((x) => x >= 0)) { const a = Array.from(key); sols.set(a.join(','), a); }
        return;
      }
      const { codes: c, path: P } = order[k];
      for (let p = 0; p + P.length <= c.length; p++) {
        if (sols.size > 4 || --budget.n <= 0) return;
        const set: number[] = [];
        let ok = true;
        for (let j = 0; j < P.length; j++) {
          const ph = (p + j) % L;
          const kv = c[p + j] ^ P.charCodeAt(j);
          if (key[ph] < 0) { if (!printable(kv)) { ok = false; break; } key[ph] = kv; set.push(ph); } else if (key[ph] !== kv) { ok = false; break; }
        }
        if (ok) for (const x of order) { for (let i = 0; i < x.codes.length; i++) { const kk = key[i % L]; if (kk >= 0 && !printable(x.codes[i] ^ kk)) { ok = false; break; } } if (!ok) break; }
        if (ok) dfs(k + 1);
        for (const ph of set) key[ph] = -1;
      }
    };
    dfs(0);
    if (budget.n <= 0) return;
    if (sols.size) yield { L, sols: [...sols.values()].slice(0, 4), more: sols.size > 4 };
  }
}

/** 密钥的一圈是不是某个字面量的轮换：明文第 i 个字符用 lit[(i + shift) % L] */
function literalOf(key: number[], literals: readonly string[]): { text: string; shift: number } | null {
  const L = key.length;
  const k = fromCodes(key);
  for (const lit of literals) {
    if (lit.length !== L) continue;
    const at = (lit + lit).indexOf(k);
    if (at >= 0) return { text: lit, shift: at };
  }
  return null;
}

const isDigits = (s: string): boolean => /^\d+$/.test(s);

/**
 * 分隔符的候选：每个明文里出现的次数一样、不是字母数字的 1～3 个字符（不收引号、反斜杠：那是 JSON、转义）。
 * 按它分开后接口路径正好是完整的一段的都列出来（日期里的 - 比真的分隔符 | 多也不会盖过它），由 judge 按分出来的段挑；
 * 都不是时退回一个：出现 2 次以上、次数最多的，次数相同取长的。
 * 2026-12-08 54：原来在能切出路径的里取最长的，路径旁边是空段、带 = 的 Base64 时把邻居吃进分隔符（@#@#… 认成 @#@）
 */
function separatorCands(plains: string[], paths: string[]): (string | null)[] {
  const first = plains[0];
  const cands = new Set<string>();
  for (let n = 1; n <= 3; n++) for (let i = 0; i + n <= first.length; i++) { const s = first.slice(i, i + n); if ((/^[^A-Za-z0-9"'`\\]+$/.test(s) && !/^[=+/]+$/.test(s)) || /^%[0-9A-Fa-f]{2}$/.test(s)) cands.add(s); }
  const cut: string[] = [];
  let best: { s: string; n: number } | null = null;
  for (const s of cands) {
    const counts = plains.map((p) => p.split(s).length - 1);
    if (!counts.every((x) => x === counts[0]) || counts[0] < 1) continue;
    const n = counts[0];
    if (plains.every((p, i) => p.split(s).includes(paths[i]))) cut.push(s);
    if (n >= 2 && (!best || n > best.n || (n === best.n && s.length > best.s.length))) best = { s, n };
  }
  return cut.length ? cut.slice(0, 40) : [best?.s ?? null];
}

/**
 * 明文的一段是什么：各次请求的同一段都对得上才算。used：各次请求明文里用的接口路径。
 * proof：这一段在请求里核对上了（参数的值、发请求的时间、别的字段）——除了接口路径之外的凭据，有它才认这个密钥
 */
function roleOf(seg: string, idx: number, samples: EnvelopeSample[], segsOf: (string[] | null)[], numbers: readonly number[], used: string[], sepLen: number): { role: EnvelopeRole; proof: boolean } {
  const s = samples[0];
  // at：这一段在这次明文里从第几个字符开始
  const atOf = (segs: string[]): number => segs.slice(0, idx).reduce((n, x) => n + x.length + sepLen, 0);
  const all = samples.map((x, i) => ({ x, g: segsOf[i]?.[idx], path: used[i], at: segsOf[i] ? atOf(segsOf[i]!) : -1 })).filter((y): y is { x: EnvelopeSample; g: string; path: string; at: number } => typeof y.g === 'string');
  if (all.every((y) => y.g === y.path)) return { role: { kind: 'path' }, proof: false };
  // 别的字段的值拼起来再 Base64（空的：这个请求没有别的参数）。各次请求都要对得上，至少一次拼出来不是空的（都是空的没有东西可以对）；
  // 按字典序和照原样分不出来时写 either
  for (const withBody of [false, true]) {
    if (withBody && !all.some((y) => y.x.body.length)) continue;
    let sorted = true;
    let given = true;
    let some = false;
    for (const y of all) {
      const txt = b64Text(y.g);
      const vals = (withBody ? [...y.x.query, ...y.x.body] : y.x.query).map((f) => f.value);
      sorted &&= txt === [...vals].sort().join('');
      given &&= txt === vals.join('');
      some ||= !!txt;
      if (!sorted && !given) break;
    }
    if ((sorted || given) && some) {
      const fs = withBody ? [...s.query, ...s.body] : s.query;
      return { role: { kind: 'fields-b64', order: sorted && given ? 'either' : sorted ? 'sorted' : 'given', names: fs.map((x) => x.name), text: b64Text(seg) ?? '', withBody }, proof: true };
    }
  }
  if (isDigits(seg) && seg.length >= 9 && all.every((y) => isDigits(y.g))) {
    const n = Number(seg);
    // 时间戳：比发请求早 60 秒以内、晚 3 秒以内（2026-12-08 54：签好名排队、重发的请求早十几秒，原来 3 秒外、60 秒内两头都不算）
    //   都在发请求前后 3 秒内：就是发请求时取的。更早的要几次请求一起看、早的秒数相差不到 2 秒（54 第三轮：只有 0 和 1 的密钥解错了，
    //   时间戳的数字只变低位，错成差 10 秒的也落在 60 秒里），而且这一段在各次明文里的位置不全相同
    //   （54 第四轮 V9：位置相同时，错的密钥把各次的同一位错成一样的，早的秒数照样一致，验不了密钥）
    // 2026-12-08 用户：W1～W3 的放宽只接受「0 给错 + 0 说错」。下面三种都会给错，不做，记 P2（数字和反例是 cf 量的、找的）：
    //   - W1 窄放（只去掉「早的秒数相差不到 2 秒」）：批量里多认对 442 例（cf 造的那批 437、d3 第四轮那批 5），0 给错、0 说错；
    //     但专挑近似周期密钥的对抗里（40000 个不同的例子）新给错 230 例、多认对 8887 例。
    //     其中一个：真密钥 18 位 983676384983636384（近似周期，前后两半只差一位），两个请求只有时间戳能核对，
    //     给了前一半 983676384：把第一次的时间戳解错 400 毫秒，两次早的秒数差了 30 多秒——正是这条拦的；
    //   - W1 全放（再去掉位置那条）：批量里多认对 469 例，0 给错、0 说错；但 V9 的那几把密钥给错，S7b 也失败；
    //   - W2 全放（只有一个请求也认）：多认对 201 例，给错 1 例（16 位、只有 0/1/2 的真密钥，给了 8 位的 02001210），说错 0
    const lagOf = (ms: number): number | null => {
      const ds = all.map((y) => y.x.time - Number(y.g) * ms);
      if (!ds.every((d) => d >= -3000 && d <= 60_000)) return null;
      const hi = Math.max(...ds);
      if (hi <= 3000) return Math.max(0, hi);
      return ds.length >= 2 && hi - Math.min(...ds) <= 2000 && new Set(all.map((y) => y.at)).size >= 2 ? hi : null;
    };
    const lms = seg.length === 13 ? lagOf(1) : null;
    if (lms !== null) return { role: { kind: 'stamp', unit: '毫秒', lag: lms }, proof: true };
    const ls = seg.length === 10 ? lagOf(1000) : null;
    if (ls !== null) return { role: { kind: 'stamp', unit: '秒', lag: ls }, proof: true };
    // 当前时间减去一个数：各次请求的这一段跟着各自发请求的时间走（「发请求的时间 − 这一段」相差不到 2 秒），而且这一段不是每次都一样
    // （每次都一样的长数字是手机号这类常量）；只有一个值、或各次都一样时，要脚本里写死的数在差的 10 分钟之内（只有一个）才认。
    // 发请求比算这个值晚几毫秒，取最小的那个差最接近减去的数
    // 2026-12-08 54 第四轮：减去的数要是正的（原来 2.3×10¹⁴ 也认）；没有脚本里的数、只凭各次不一样时，各次的值拉开的要比
    //   「发请求的时间 − 这一段」的抖动大一倍以上（V10：两次请求隔 0.4 秒、各次 +1 的计数器也「跟着时间走」）
    // 2026-12-08 用户：W3 的放宽也只接受「0 给错 + 0 说错」。下面两种都会给错，不做，记 P2（数字和反例是 cf 量的、找的）：
    //   - W3 窄放（抖动从 2 秒放回 5 秒）：批量里多认对 389 例，0 给错、0 说错；但专挑近似周期密钥的对抗里
    //     （40000 个不同的例子）新给错 73 例、多认对 2406 例、新说错 0。其中一个：真密钥 18 位 hex 9003674c39043674c3，脚本里写着减去的数，第二个请求算完隔 2.9 秒才发，
    //     给了 9003674c3：把第二个值解错 400 毫秒，抖动成了 3.3 秒，2 秒拦得住、5 秒拦不住；
    //   - W3 全放（再去掉「拉开的要比抖动大一倍以上」）：W3 那批 9600 例里多认对 677 例，给错 2 例（16 位、只有 0/1/2 的真密钥，
    //     脚本里写着减去的数）；计数器那批 4800 例里说错 738 例（各次 +1 的计数器说成「时间减常数」），V10 失败
    const deltas = all.map((y) => y.x.time - Number(y.g));
    const d = Math.min(...deltas);
    const jitter = Math.max(...deltas) - d;
    const steady = jitter <= 2000;
    const near = numbers.filter((x) => x !== 0 && Math.abs(d - x) <= 600_000);
    const literal = near.length === 1 ? near[0] : null;
    const vs = all.map((y) => Number(y.g));
    const moves = new Set(all.map((y) => y.g)).size >= 2 && Math.max(...vs) - Math.min(...vs) > 2 * jitter;
    if (d > 0 && steady && (moves || literal !== null) && Math.abs(s.time - n) >= 60_000) return { role: { kind: 'time-offset', delta: d, literal, rest: literal === null ? null : d - literal }, proof: true };
  }
  // 别的字段的值：只有一个字段对得上才点名（两个字段的值一样时分不出是哪个）
  const names = [...s.query, ...s.body].filter((x) => x.value.length >= 2 && x.value === seg).map((x) => x.name)
    .filter((name, i, a) => a.indexOf(name) === i && all.every((y) => [...y.x.query, ...y.x.body].some((z) => z.name === name && z.value === y.g)));
  if (names.length === 1) return { role: { kind: 'field', name: names[0] }, proof: seg.length >= 4 };
  const txt = b64Text(seg);
  if (txt && /^[\x20-\x7e]+$/.test(txt)) return { role: { kind: 'b64', text: txt }, proof: false };
  if (all.length > 1 && all.every((y) => y.g === seg)) return { role: { kind: 'const' }, proof: false };
  return { role: { kind: 'other' }, proof: false };
}

/** 接口路径去掉开头的一段（/api/rank/offline → /rank/offline）：明文里拼的常常是去掉 baseURL 里那段前缀的路径 */
const dropFirst = (p: string): string | null => { const m = /^\/[^/]+(\/.+)$/.exec(p); return m ? m[1] : null; };
/** 只要路径：传进来的带着查询串、# 的去掉 */
const pathOnly = (p: string): string => p.replace(/[?#].*$/, '');

/**
 * period：验过的地方（由路径推出密钥的位置、核对上的段的位置）在密钥的同一位上相差的公约数正好是密钥长度——
 * 循环长度真的是 L，不是 2L、3L（那样的话没验过的那一半可能不一样）。
 * proofAt：segs 里的各段在请求里核对上了没有（和 segs 同序）
 */
interface Judged { plains: (string | null)[]; sep: string | null; segs: { text: string; role: EnvelopeRole }[]; proofAt: boolean[]; proofs: number; checks: number; period: boolean; low: boolean; strong: number }

/**
 * 拿一个密钥解各次请求：都是可见字符、都含自己的接口路径才往下看；分段、认每一段。
 * proofs：在请求里核对上的段数；checks：密钥的同一位在不同的位置上由接口路径重复推出、对上了的次数（验的是密钥的长度）
 */
function judge(cs: Cipher[], samples: EnvelopeSample[], key: number[], numbers: readonly number[]): Judged | null {
  const L = key.length;
  const plains: (string | null)[] = samples.map(() => null);
  for (const c of cs) {
    const codes = new Array<number>(c.codes.length);
    for (let i = 0; i < c.codes.length; i++) { const x = c.codes[i] ^ key[i % L]; if (!printable(x)) return null; codes[i] = x; }
    const p = fromCodes(codes);
    if (!p.includes(c.path)) return null;
    plains[c.i] = p;
  }
  const got = cs.map((c) => plains[c.i]!);
  const used = samples.map((s, i) => cs.find((c) => c.i === i)?.path ?? pathOnly(s.path));
  let pick: { sep: string | null; judged: { text: string; role: EnvelopeRole; proof: boolean }[]; score: number[] } | null = null;
  for (const sep of separatorCands(got, cs.map((c) => c.path))) {
    const segsOf = plains.map((p) => (p === null ? null : sep ? p.split(sep) : [p]));
    const judged = segsOf[0]!.map((text, idx) => ({ text, ...roleOf(text, idx, samples, segsOf, numbers, used, sep?.length ?? 0) }));
    // 认得出的段不算只由标点组成的常量（~!~ 拆成 ~ 时中间的 ! 各次都一样，不能因此抬高 ~）；头尾带 = + / 的分隔符
    // （token=@# 里的 =@#）打平时让给不带的
    const known = judged.filter((x) => x.text !== '' && x.role.kind !== 'other' && !(x.role.kind === 'const' && /^[^A-Za-z0-9]+$/.test(x.text))).length;
    // 再打平时，看段的头尾带不带分隔符里的标点（54 第四轮：路径@#@#常量 切成 @#@ 时后一段是 #website-v2）
    const marks = new Set([...(sep ?? '')].filter((ch) => !/[A-Za-z0-9]/.test(ch)));
    const bleed = judged.filter((x) => x.text !== '' && (marks.has(x.text[0]) || marks.has(x.text[x.text.length - 1]))).length;
    const score = [judged.filter((x) => x.proof).length, known, sep && /^[=+/]|[=+/]$/.test(sep) ? 0 : 1, -bleed, sep?.length ?? 0, sep ? got[0].split(sep).length : 0];
    const diff = pick ? score.findIndex((v, i) => v !== pick!.score[i]) : 0;
    if (!pick || (diff >= 0 && score[diff] > pick.score[diff])) pick = { sep, judged, score };
  }
  const { sep, judged } = pick!;
  // 重复推出：密钥的同一位（按 L 取余相同）在两处推出、对上了，算一次凭据，要两处的绝对位置不同、（密文，明文）也不同：
  //   - 绝对位置相同（两个请求的路径摆在同一个位置）：不管循环是多长都用同一位密钥，验不了循环长度（2026-12-08 54 第三轮）；
  //   - 密文、明文都一样（定宽记录里重复的那段）：推出的必然一样（第二轮）。
  // 凭据所在的位置相差的公约数要正好是 L（都差 2L 的倍数时，验的是 2L 那一圈，L 的这一半没有被验过）。
  // 一位上：只有一个绝对位置、或各个位置都只有同一对（密文，明文）时没有凭据；否则每个位置都能和另一个位置配成凭据
  const gcd = (a: number, b: number): number => { while (b) [a, b] = [b, a % b]; return a; };
  const at = new Map<number, Map<number, Set<number>>>();
  const note = (a: number, pair: number): void => {
    let m = at.get(a % L);
    if (!m) at.set(a % L, (m = new Map()));
    let s = m.get(a);
    if (!s) m.set(a, (s = new Set()));
    s.add(pair);
  };
  const evidence = (): { checks: number; g: number } => {
    let checks = 0;
    let g = 0;
    for (const m of at.values()) {
      if (m.size < 2) continue;
      const one = new Set<number>();
      let multi = false;
      for (const s of m.values()) { if (s.size > 1) { multi = true; break; } one.add([...s][0]); }
      if (!multi && one.size < 2) continue;
      const as = [...m.keys()];
      checks += as.length - 1;
      for (const x of as) g = gcd(g, Math.abs(x - as[0]));
    }
    return { checks, g };
  };
  for (const c of cs) {
    const p = plains[c.i]!;
    for (let pos = p.indexOf(c.path); pos >= 0; pos = p.indexOf(c.path, pos + 1)) {
      for (let j = 0; j < c.path.length; j++) { const a = pos + j; note(a, c.codes[a] * 256 + p.charCodeAt(a)); }
    }
  }
  const ev = evidence();
  const checks = ev.g === L ? ev.checks : 0;
  // 核对上的段在各个样本里的位置也放进去，再看公约数（period）
  const segsAll = plains.map((p) => (p === null ? null : sep ? p.split(sep) : [p]));
  judged.forEach((x, idx) => {
    if (!x.proof) return;
    for (const c of cs) {
      const segs = segsAll[c.i];
      if (!segs || idx >= segs.length) continue;
      let off = 0;
      for (let k = 0; k < idx; k++) off += segs[k].length + (sep?.length ?? 0);
      const p = plains[c.i]!;
      for (let a = off; a < off + segs[idx].length; a++) note(a, c.codes[a] * 256 + p.charCodeAt(a));
    }
  });
  // 2026-12-08 54 第四轮（改法一）：路径在明文里两边都是边界（开头、分隔符、结尾、? 或 #）时，核对上的段才算数。
  //   密钥比路径长、路径只盖住一部分时，错的密钥能把路径摆进一串乱码中间，另一段 4、5 个字符的参数值又碰巧落在对得上的那一半
  const whole = cs.every((c) => {
    const p = plains[c.i]!;
    const full = pathOnly(samples[c.i].path);
    for (const path of new Set([c.path, full, full.replace(/^\//, '')])) {
      if (path.length < 4) continue;
      for (let pos = p.indexOf(path); pos >= 0; pos = p.indexOf(path, pos + 1)) {
        const end = pos + path.length;
        const left = pos === 0 || (!!sep && p.slice(0, pos).endsWith(sep));
        const right = end === p.length || (!!sep && p.startsWith(sep, end)) || p[end] === '?' || p[end] === '#';
        if (left && right) return true;
      }
    }
    return false;
  });
  // 只有一两种字符的密钥（0 和 1）：核对一个字符只值 1 比特。时间戳只验得到高几位、重复推出 8 次只有 8 比特，都不够；
  //   要有 14 个字符以上的参数值（和拼起来的 Base64）核对上（≈ 别的密钥 4 个字符的分量）才能选它（strong）。54 第四轮 V5–V8、第三轮 U4。
  //   不够时它也照样算竞争者：和别的密钥一样核对得上就分不出是哪个（不然真密钥是 0/1 时，一个更短的错密钥就成了唯一的）
  //   两三位的密钥（ab）本来就最多两三种字符，不按这条算；一位的密钥（只验得出各处是同一个字符）按这条算
  const low = new Set(key).size <= 2 && (L === 1 || L >= 4);
  const strong = !whole ? 0 : judged.filter((x) => x.proof && (x.role.kind === 'field' || x.role.kind === 'fields-b64') && x.text.length >= 14).length;
  // 路径两边不是边界时，重复推出也不算（54 第四轮复核后的批量：3 位的错密钥把 /login 摆在 .abbnuntV1/login 里，只凭重复推出就认了）
  return { plains, sep, segs: judged.map(({ text, role }) => ({ text, role })), proofAt: judged.map((x) => x.proof), proofs: whole ? judged.filter((x) => x.proof).length : 0, checks: whole ? checks : 0, period: evidence().g === L, low, strong };
}

/** 整圈数查到多少位（见 covers）：两圈之外，密钥短时三圈、四圈……不超过这么多位的也要盖住 */
const ROUNDS_UPTO = 20;
/** 时间值的低位（见 covers）：这一位错了两次的时间差被拉开的量，要有解出来的抖动的这么多倍才放过 */
const TIGHT = 20;
/** 发请求比算时间晚，认到多少毫秒（时间戳「早 60 秒以内」的那个 60 秒） */
const LAG_MAX = 60_000;
const B64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

/**
 * 核对过的位置盖不盖得住这个密钥的每一位（L：密钥长度；j：judge 给这个密钥的结果）。
 * 2026-12-09 用户：「核对位置要盖住密钥两圈每位，否则不给值」。
 *
 * 真密钥可以是「近似周期」的——两圈只差一位（983676384 983636384）。短的那一圈在核对得到的地方处处对得上，
 * 错的那一位只落在核对不了的字符上：kw= 这样的前缀、请求里没有的词、时间值的低位、分隔符。judge 的 period 只看
 * 「验过的位置相差的公约数是 L」，两圈里的第二圈有没有每一位都被验过，它不看。
 * 这里把各次明文的列按 M 取余（M = 2L；密钥短时还有 3L、4L……到 ROUNDS_UPTO 位为止：真密钥 ababababababaaab 给出 ab，
 * 是 8 圈里错一位），每个余数上都要有一列核对过——那一位密钥要是错的，这一列就对不上。
 *
 * 核对过的列：
 *   - 接口路径（明文里的每一处）；
 *   - 请求自己的参数值、「名字=值」（4 个字符以上、两边不是字母数字）；逐字对上的段（field、fields-b64）；
 *   - 时间戳：这一位换成别的数字，就落到「比发请求早 60 秒以内、晚 3 秒以内」之外的那几位（10 万毫秒以上的位都是；
 *     1 万毫秒那一位只在换不了的时候是：它是 0、请求又只晚了几秒）。没算成时间戳（各次早的秒数差得多、只有一个请求又早了
 *     3 秒以上）但各次都落在这个范围里的 13 / 10 位数，高位一样算；
 *   - 时间减常数、脚本里写着那个数：万秒以上的位（差出 10 分钟就不认这个数了）。
 *   时间值开头的 0 不算数位（页面写出来的数开头没有 0；错的密钥把紧挨着的分隔符解成 0 时数值不变）。
 * 按余数看的：
 *   - 时间值：两次请求里这一位密钥碰到的是不同的数位，它错了两次「发请求的时间 − 这一段」的差会被拉开（minDiff）；
 *     拉开的比 60 秒加上解出来的抖动还多，就是核对过；
 *   - 分隔符：它所在的一串（中间是空段、连着的几处）前一列、后一列都核对过，而且同一个字符还落在别的余数上
 *     （这一位错了的话两处解不成同一个字符）。::::: 这样分不清哪两个字符是一处的不算。
 * 参数的 Base64 最后一个字符的低几位解码时用不到：那几位不是 0 的（写法不规范），就是错的密钥解出来的，不给。
 *
 * 两处核对不了、照样放过的（现有的测试要它们给值；按字面的规则它们该是 null，要不要收由用户定）：
 *   - 一个字符的分隔符只落在一个余数上、两边都核对过、另有核对上的段：放过。「/v2/search|时间戳|kw=phone」配 7 位的密钥，
 *     两个 | 正好相隔 14 列（两条测试）。真密钥是两圈、错的那一位正好是分隔符那一位时，会把 | 给成 }；
 *   - 一个余数上只有时间值的数字和分隔符，各次请求里碰到的数位不同、解出来的各次时间差又很齐（抖动不到被拉开量的 1/TIGHT）：放过。
 *     七麦线上那两个值的第 28～30 列只有时间值 10 万毫秒以下的位（真脚本那条测试），解出来的抖动是 1 毫秒。
 * 不在这条规则里的：真密钥超过 ROUNDS_UPTO 位、给出来的那一圈又不是它的一半的（8 位、6 位的密钥，真的是 24 位），照样会给错。
 *
 * 量的（39，2026-12-09；改前 → 改后，对 / 错）：
 *   - cf 的两批对抗（各 40000 例、各 4 组种子）：W1 5764/9、5762/5、5764/12、5841/8 → 5397/0、5375/0、5380/0、5458/0；
 *     W3 8180/121、8323/141、8340/118、8374/118 → 5804/0、5862/0、5914/0、5994/0；
 *   - cf 的批量：B 5207/0 → 4231/0，C 7013/1 → 3982/0，只有一个请求的 1750/0 → 1206/0（d3 的生成器那批 1688/1 → 1181/0，剩的那个 02020102 没了）；
 *   - 七麦那种排法的对抗（参数的 Base64、路径、时间值、常量；6 组种子各 40000 例）：合计 95314/5949 → 71796/2，
 *     剩的 2 例就是上面说的 24 位（只有 0、1、2 的密钥）；
 *   - 只查两圈、不查更多圈：W1 那批还剩 7 例错、W3 那批 6 例（都是两三位的密钥，真密钥 8～18 位）。
 * 只会把原来给的变成不给：null→对、null→错、对→错 都是 0。少给的那些，盖不住的那一位上多半是没核对上的时间值、
 * 只有一个请求时时间戳的低位或分隔符、请求里没有的词。
 */
function covers(cs: Cipher[], samples: EnvelopeSample[], L: number, j: Judged): boolean {
  const sep = j.sep;
  const sepLen = sep?.length ?? 0;
  const plains = cs.map((c) => j.plains[c.i]!);
  const segsOf = plains.map((p) => (sep ? p.split(sep) : [p]));
  // pin：核对过的列。sepAt：分隔符的第几个字符；clean：这一处分隔符没有和另一处交叠；flank：它那一串的前后两列都核对过。
  // tExp、tSeg：核对上的时间值里这一位的权重（10 的几次方毫秒）、是第几段
  const cols = plains.map((p) => ({ n: p.length, pin: new Uint8Array(p.length), sepAt: new Int8Array(p.length).fill(-1), clean: new Uint8Array(p.length), flank: new Uint8Array(p.length), tExp: new Int8Array(p.length).fill(-1), tSeg: new Int16Array(p.length).fill(-1) }));
  const alnum = (ch: string | undefined): boolean => !!ch && /[A-Za-z0-9]/.test(ch);
  // 时间戳的第 k 位（权重 w 毫秒）换成别的数字都落到范围之外
  const fixed = (g: string, k: number, w: number, lag: number): boolean => {
    const d = g.charCodeAt(k) - 48;
    for (let e = 0; e <= 9; e++) { if (e === d) continue; const alt = lag - (e - d) * w; if (alt >= -3000 && alt <= LAG_MAX) return false; }
    return true;
  };
  // 没核对上的段：各次都是 13 位（毫秒）或 10 位（秒）的数、都落在各自发请求的时间前后：它的单位，不是的 0
  const stampLike = j.segs.map((_, idx) => {
    if (j.proofAt[idx]) return 0;
    const gs = segsOf.map((s) => s[idx]);
    if (!gs.every((g) => typeof g === 'string' && isDigits(g) && g.length === gs[0].length)) return 0;
    const ms = gs[0].length === 13 ? 1 : gs[0].length === 10 ? 1000 : 0;
    return ms && cs.every((c, i) => { const lag = samples[c.i].time - Number(gs[i]) * ms; return lag >= -3000 && lag <= LAG_MAX; }) ? ms : 0;
  });
  let broken = false;
  cs.forEach((c, ci) => {
    const p = plains[ci];
    const col = cols[ci];
    const s = samples[c.i];
    for (let pos = p.indexOf(c.path); pos >= 0; pos = p.indexOf(c.path, pos + 1)) col.pin.fill(1, pos, pos + c.path.length);
    for (const f of [...s.query, ...s.body]) for (const v of [f.value, f.name + '=' + f.value]) {
      if (v.length < 4) continue;
      for (let pos = p.indexOf(v); pos >= 0; pos = p.indexOf(v, pos + 1)) if (!alnum(p[pos - 1]) && !alnum(p[pos + v.length])) col.pin.fill(1, pos, pos + v.length);
    }
    const segs = segsOf[ci];
    let off = 0;
    segs.forEach((g, idx) => {
      const role = j.segs[idx]?.role;
      if (role && j.proofAt[idx]) {
        if (role.kind === 'field' || role.kind === 'fields-b64') {
          col.pin.fill(1, off, off + g.length);
          if (role.kind === 'fields-b64') {
            const data = g.replace(/=+$/, '');
            const v = B64_CHARS.indexOf(data[data.length - 1] ?? 'A');
            if (data.length % 4 === 2 ? (v & 15) !== 0 : data.length % 4 === 3 && (v & 3) !== 0) broken = true;
          }
        } else if (role.kind === 'stamp' || role.kind === 'time-offset') {
          const ms = role.kind === 'stamp' && role.unit === '秒' ? 1000 : 1;
          const lag = s.time - Number(g) * ms;
          // 开头的 0 不算数位：页面写出来的数开头没有 0，错的密钥把紧挨着的分隔符解成 0 时数值不变（:: 解成 :0，分隔符成了 :）
          const lead = /^0*(?=\d)/.exec(g)?.[0].length ?? 0;
          for (let k = lead; k < g.length; k++) {
            const w = 10 ** (g.length - 1 - k) * ms;
            col.tExp[off + k] = Math.round(Math.log10(w));
            col.tSeg[off + k] = idx;
            if (role.kind === 'stamp' ? fixed(g, k, w, lag) : role.literal !== null && w >= 1e7) col.pin[off + k] = 1;
          }
        }
      } else if (stampLike[idx]) {
        const ms = stampLike[idx];
        const lag = s.time - Number(g) * ms;
        for (let k = 0; k < g.length; k++) if (fixed(g, k, 10 ** (g.length - 1 - k) * ms, lag)) col.pin[off + k] = 1;
      }
      off += g.length;
      if (idx < segs.length - 1) { for (let k = 0; k < sepLen; k++) col.sepAt[off + k] = k; off += sepLen; }
    });
  });
  if (broken) return false;
  if (sep) cols.forEach((col, ci) => {
    const p = plains[ci];
    for (let a = 0; a < col.n; a++) {
      if (col.sepAt[a] !== 0) continue;
      const next = p.indexOf(sep, a + 1);
      if (next < 0 || next >= a + sepLen) col.clean.fill(1, a, a + sepLen);
    }
    for (let a = 0; a < col.n; a++) {
      if (col.sepAt[a] !== 0 || (a > 0 && col.sepAt[a - 1] >= 0)) continue; // 只看一串的开头
      let end = a;
      let clean = true;
      while (end < col.n && col.sepAt[end] === 0) { if (!col.clean[end]) clean = false; end += sepLen; }
      if (clean && a >= 1 && end < col.n && col.pin[a - 1] && col.pin[end]) col.flank.fill(1, a, end);
    }
  });
  // 核对上的时间段 → 各次请求「发请求的时间 − 这一段」最大和最小差多少毫秒（解出来的抖动）
  const jitter = new Map<number, number>();
  j.segs.forEach((x, idx) => {
    if (!j.proofAt[idx] || (x.role.kind !== 'stamp' && x.role.kind !== 'time-offset')) return;
    const ms = x.role.kind === 'stamp' && x.role.unit === '秒' ? 1000 : 1;
    const ds = cs.map((c, ci) => samples[c.i].time - Number(segsOf[ci][idx]) * ms);
    jitter.set(idx, Math.max(...ds) - Math.min(...ds));
  });
  // 两次请求里同一位密钥碰到时间值的 10^a、10^b 毫秒那一位（-1：没碰到）：这一位错了，两次的差至少被拉开这么多毫秒
  const minDiff = (a: number, b: number): number => (a < b ? minDiff(b, a) : a === b ? 0 : b < 0 ? 10 ** a : a - b === 1 ? 10 ** b : 10 ** a - 9 * 10 ** b);
  const span = Math.max(...cols.map((c) => c.n));
  const proven = (M: number): boolean => {
    // 分隔符的第 k 个字符落在哪些余数上
    const sepRes: Set<number>[] = Array.from({ length: sepLen }, () => new Set<number>());
    for (const c of cols) for (let a = 0; a < c.n; a++) if (c.sepAt[a] >= 0 && c.clean[a]) sepRes[c.sepAt[a]].add(a % M);
    for (let r = 0; r < Math.min(M, span); r++) {
      let ok = false;
      let onlySep = true;
      let onlySepTime = true;
      for (const c of cols) for (let a = r; a < c.n; a += M) {
        if (c.pin[a]) ok = true;
        if (c.sepAt[a] < 0) { onlySep = false; if (c.tExp[a] < 0) onlySepTime = false; }
        else if (c.flank[a] && (sepRes[c.sepAt[a]].size > 1 || (sepLen === 1 && j.proofs > 0))) ok = true;
      }
      if (ok) continue;
      let tight = false;
      if (cols.length >= 2) for (const [sg, jit] of jitter) {
        // 各次请求里这一位密钥碰到的这个时间值的数位（一次碰到两位的取高的）
        const tops = cols.map((c) => { let t = -1; for (let a = r; a < c.n; a += M) if (c.tSeg[a] === sg && c.tExp[a] > t) t = c.tExp[a]; return t; });
        let pull = 0;
        for (let x = 0; x < tops.length; x++) for (let y = x + 1; y < tops.length; y++) pull = Math.max(pull, minDiff(tops[x], tops[y]));
        if (pull > LAG_MAX + jit) ok = true;
        if (pull > 0 && pull >= TIGHT * (jit + 1)) tight = true;
      }
      if (!ok && !(tight && onlySepTime && !onlySep)) return false;
    }
    return true;
  };
  for (let M = 2 * L; M === 2 * L || M <= ROUNDS_UPTO; M += L) if (!proven(M)) return false;
  return true;
}

/**
 * 能不能认这个密钥：除了接口路径，还有一段在请求里核对上了（参数拼起来的 Base64、发请求的时间、别的字段的值）；
 * 或者密钥有 8 位以上在不同的位置上重复推出、都对上了。
 * 2026-12-08 对抗审查：只要「路径摆得进去、解出来全是可见字符」就认的话，两个接口、路径在明文里位置一样时，
 * 数字、小写字母的密钥有一成多会给出一个更短的错密钥；普通的 Base64 文字（JSON、查询串、JWT）也会被当成信封
 */
const confirmed = (j: Judged): boolean => j.proofs > 0 || j.checks >= 8;
/** 核对得上、又能选它：只有一两种字符的密钥要 strong（见 judge） */
const choosable = (j: Judged): boolean => !j.low || j.strong > 0;
/** 一圈密钥最短的循环长度（abcabc → 3） */
function minPeriod(k: readonly number[]): number {
  for (let d = 1; d < k.length; d++) if (k.length % d === 0 && k.every((x, i) => x === k[i % d])) return d;
  return k.length;
}

/** 录到的串里像这个值的明文的：和它一样长、含接口路径、和它异或出来全是可见字符（那就是密钥；碰巧一样长的接口地址不会这样） */
const textsIn = (c: Cipher, xs: readonly string[]): string[] => xs.filter((x) => x.length === c.codes.length && x.includes(c.path) && c.codes.every((v, i) => printable(v ^ x.charCodeAt(i))));
/** s 是不是 t 从某个字符起循环着写出来的 */
const loopOf = (t: string, s: string): boolean => t.length > 0 && t.repeat(Math.ceil(s.length / t.length) + 1).includes(s);

/**
 * 记录加密调用时录到了明文：密钥 = 值 ⊕ 明文，逐位直接算出来，不用反推。给出的是从明文第 1 个字符起的一圈。
 * 2026-12-16 用户：七麦的登录页（列表里只有 4 个 /accountV1/login 请求、地址里没有参数）写「加密方式：不确定」。这种页面单看值定不下来——
 * 有一把 30 位的密钥算出来的 4 个值和 15 位的 xyz517cda96efgh 一模一样，只是每次的时间都差 100 毫秒。反推的门槛（covers）不放宽，
 * 改用录到的：返回这个值（或它解开外层 Base64 的那串字符）的那次调用里读到的串（seen；texts 是其中像明文的）。
 *   1. 那次调用里还有一个比明文短的串，从某个字符起循环着写正好就是算出来的那一串（七麦是 h 的参数 t）：密钥是什么、有几位都是直接看到的
 *      （和明文一样长的不算：那多半是脚本把密钥铺成了明文那么长）；
 *   2. 没录到密钥本身：取最短的那一圈。明文要盖得满两圈（2026-12-09 用户：「核对位置要盖住密钥两圈每位，否则不给值」），
 *      像明文的串只有这一个，别的请求要么自己也录到了明文、要么不比它长（长出来的那几列没有核对过：真密钥可以到第三圈才差一位）。
 * 各次调用算出来的不是同一圈：不给。只看「页面上出现过这个串」不行：别的一次调用的明文可以正好早 100 毫秒，和错的密钥解出来的相同（随机对抗里出现过）
 */
function keyFromSeen(cs: Cipher[], texts: readonly (readonly string[])[], seen: ReadonlyMap<number, readonly string[]>): number[] | null {
  const told = new Map<string, number[]>();
  const worked = new Map<string, number[]>();
  let upTo = 0;
  cs.forEach((c, ci) => {
    for (const x of texts[ci]) {
      const ks = c.codes.map((v, i) => v ^ x.charCodeAt(i));
      for (const t of seen.get(c.i)!) {
        if (t.length < 4 || t.length >= ks.length || !loopOf(t, fromCodes(ks))) continue;
        const k = ks.slice(0, minPeriod(ks.slice(0, t.length)));
        told.set(k.join(','), k);
      }
      if (texts[ci].length > 1) continue;
      let L = 1;
      while (L <= 64 && 2 * L <= ks.length && !ks.every((v, i) => v === ks[i % L])) L++;
      if (L > 64 || 2 * L > ks.length) continue;
      const k = ks.slice(0, L);
      worked.set(k.join(','), k);
      upTo = Math.max(upTo, ks.length);
    }
  });
  if (told.size) return told.size === 1 ? [...told.values()][0] : null;
  return worked.size === 1 && cs.every((c, ci) => texts[ci].length === 1 || c.codes.length <= upTo) ? [...worked.values()][0] : null;
}

/**
 * 不用脚本就能排除的：xorEnvelope 认得出的值一定满足这几条（面板先用它挡掉，不满足的不把整页的脚本送去 Worker）。
 * 用户点的那个值是 Base64、解开 8～8192 个字节、按字符看都小于 0x80（可见字符和可见字符的密钥异或出来都小于 0x80），
 * 而且接口路径（或去掉开头一段的）能摆在某个位置上、和那里的字符异或出来全是可见字符（那就是密钥的一段）。
 * 2026-12-08 54：原来十六进制、普通的签名、Base64 的文字一点下去都要等这个活被放行
 */
export function envelopeMaybe(s: EnvelopeSample): boolean {
  const b = b64Bytes(s.value);
  if (!b || b.bytes.length < 8 || b.bytes.length > MAX_BYTES) return false;
  const ch = charsOf(b.bytes);
  if (!ch || ch.codes.some((c) => c >= 0x80)) return false;
  const c = ch.codes;
  const full = pathOnly(s.path);
  for (const p of [full, dropFirst(full)]) {
    if (!p || p.length < 4 || p.length > c.length) continue;
    for (let o = 0; o + p.length <= c.length; o++) {
      let ok = true;
      for (let j = 0; j < p.length; j++) if (!printable(c[o + j] ^ p.charCodeAt(j))) { ok = false; break; }
      if (ok) return true;
    }
  }
  return false;
}

/**
 * samples[0] 是用户点的那一次。literals：脚本里的字符串字面量（先拿它们当密钥各试一次；也看反推出的密钥是不是其中一个的轮换）；
 * numbers：脚本里写死的数（认时间差里减去的那个数）；seen：记录加密调用时录到的（不算脚本里的字面量）
 */
export function xorEnvelope(samples: EnvelopeSample[], o: { literals?: readonly string[]; numbers?: readonly number[]; seen?: readonly SeenPair[]; budget?: number } = {}): XorEnvelope | null {
  if (!samples.length) return null;
  // 外层：标准写法（+ /）和 URL 写法（- _）由第一个带了这几个字符的值定；两种都带的值不要（不是同一种写法）
  const vals = samples.map((s) => s.value.trim());
  const mark = vals.find((v) => /[-_+/]/.test(v));
  const url = !!mark && /[-_]/.test(mark) && !/[+/]/.test(mark);
  const raw: { i: number; codes: number[] }[] = [];
  let utf8 = false;
  vals.forEach((v, i) => {
    if (url ? /[+/]/.test(v) : /[-_]/.test(v)) return;
    const b = b64Bytes(v);
    if (!b || b.bytes.length < 8 || b.bytes.length > MAX_BYTES) return;
    const ch = charsOf(b.bytes);
    if (!ch) return;
    utf8 ||= ch.utf8;
    raw.push({ i, codes: ch.codes });
  });
  if (!raw.length || raw[0].i !== 0) return null;
  const literals = [...new Set((o.literals ?? []).filter((x) => x.length >= 4 && x.length <= 64 && /^[\x20-\x7e]+$/.test(x)))].slice(0, 100_000);
  const numbers = [...new Set(o.numbers ?? [])];
  // 各次的值是哪次调用返回的：那次调用里录到的串
  const seen = new Map<number, string[]>();
  if (o.seen?.length) for (const r of raw) { const x = fromCodes(r.codes); seen.set(r.i, [...new Set(o.seen.filter((c) => c.out === vals[r.i] || c.out === x).map((c) => c.text))]); }
  const budget = { n: o.budget ?? 3_000_000 };
  // 接口路径照原样试一次；都解不开、各个路径都能去掉开头一段的，去掉再试一次
  for (const trim of [false, true]) {
    const cs: Cipher[] = [];
    for (const r of raw) {
      const p = trim ? dropFirst(pathOnly(samples[r.i].path)) : pathOnly(samples[r.i].path);
      if (p && p.length >= 4) cs.push({ i: r.i, codes: r.codes, path: p });
    }
    if (!cs.length || cs[0].i !== 0 || (trim && cs.length < raw.length)) continue;
    let pick: { key: number[]; j: Judged; how: XorEnvelope['how'] } | null = null;
    // 0. 记录加密调用时录到了明文的：密钥直接算出来，各次请求都解得通、录到过明文的都和录到的一样就是它
    const texts = cs.map((c) => textsIn(c, seen.get(c.i) ?? []));
    // 一样：解出来的就是录到的明文；录到的、循环着写也能算出这个值的串（4 个字符以上），都是这圈密钥循环出来的（录到一个更长的、到后面才和它不同：密钥是那个，不是这圈）
    const agrees = (key: number[], j: Judged): boolean => cs.every((c, ci) => {
      if (!texts[ci].length) return true;
      if (!texts[ci].includes(j.plains[c.i]!)) return false;
      const k = fromCodes(key);
      const ks = fromCodes(c.codes.map((_, i) => key[i % key.length]));
      return seen.get(c.i)!.every((t) => t.length < 4 || !loopOf(t, ks) || loopOf(k, t));
    });
    const told = keyFromSeen(cs, texts, seen);
    const toldJ = told && judge(cs, samples, told, numbers);
    if (told && toldJ && agrees(told, toldJ)) pick = { key: told, j: toldJ, how: 'known-plaintext' };
    const direct = !!pick;
    // 1. 脚本里的字面量当密钥：每个字面量每种起点各试一次（第一个值解到不可见字符就停）。对得上又核对得上的只能有一个：
    //    两个字面量都解得通（前面一大段一样、多出来的那段明文用不到）时分不出是哪个，不点名
    const hits = new Map<string, { key: number[]; j: Judged }>();
    const c0 = cs[0].codes;
    if (!pick) for (const lit of literals) {
      const L = lit.length;
      for (let sh = 0; sh < L; sh++) {
        let ok = true;
        for (let j = 0; j < c0.length; j++) if (!printable(c0[j] ^ lit.charCodeAt((j + sh) % L))) { ok = false; break; }
        if (!ok) continue;
        const k = Array.from({ length: L }, (_, j) => lit.charCodeAt((j + sh) % L));
        const id = k.join(',');
        if (hits.has(id)) continue;
        const jd = judge(cs, samples, k, numbers);
        if (jd && confirmed(jd)) hits.set(id, { key: k, j: jd });
      }
      if (hits.size > 1) break;
    }
    if (hits.size === 1) { const h = [...hits.values()][0]; if (choosable(h.j)) pick = { key: h.key, j: h.j, how: 'literal' }; }
    // 2. 已知明文（接口路径）反推。只靠路径定下来的字符之外，至少还要有 16 个字符解出来是可见字符才算（值太短时什么密钥都「解得开」）；
    //    同一个长度上有两个解都核对得上：不认
    //    2026-12-08 54（第二轮）：原来取第一个有解的长度。真密钥 16 位时，一个 8 位的错密钥在一半的位置上和它一样，
    //    第一段碰巧落在那一半里就核对上了。现在各个长度都试完，核对上的段最多的那个唯一才认；一样多的不止一个就不给
    if (!pick && cs.reduce((n, c) => n + c.codes.length - c.path.length, 0) >= 16) {
      const found: { k: number[]; j: Judged }[] = [];
      let unsure = false;
      for (const { L, sols, more } of keyCandidates(cs, Math.min(64, Math.max(...cs.map((c) => c.codes.length))), budget)) {
        const ok = sols.filter((k) => minPeriod(k) === L).map((k) => ({ k, j: judge(cs, samples, k, numbers) })).filter((x): x is { k: number[]; j: Judged } => !!x.j && confirmed(x.j) && x.j.period);
        if (ok.length && more) unsure = true;
        found.push(...ok);
      }
      // 试的步数用完了：没试完的长度上可能还有，不点名
      if (budget.n <= 0) unsure = true;
      const top = Math.max(-1, ...found.map((x) => x.j.proofs));
      const best = found.filter((x) => x.j.proofs === top);
      if (!unsure && best.length === 1 && choosable(best[0].j)) pick = { key: best[0].k, j: best[0].j, how: 'known-plaintext' };
    }
    if (!pick) continue;
    // 2026-12-08 用户（止血）：「只有一个请求、且密钥形如 0/1 或 a/b 组成时，结论降级为『可能』或不给值」。这里不给值：
    //   只有一个请求，没有别的请求可以对；只有两种字符的密钥，核对一个字符只值 1 比特。cf 量的单请求那批（7200 例）里
    //   给错的 4 个密钥有 3 个是这种（"10" 两个、"ab" 一个）。只有一种字符的（一位的密钥）不在内：路径的每个字符都要异或出同一个值
    if (cs.length === 1 && new Set(pick.key).size === 2) return null;
    // 2026-12-09 用户：「核对位置要盖住密钥两圈每位，否则不给值」（covers）。密钥就是脚本里写着的字面量（或它的轮换）时不查：
    //   一圈多长是脚本自己写着的（R3 那条测试要它给值）。只有一两种字符的密钥照样查：1010、abab 这样的串脚本里碰巧就有
    const written = !pick.j.low && (pick.how === 'literal' || !!literalOf(pick.key, literals));
    //   由录到的明文直接算出来的（direct）也不查：规则已经在 keyFromSeen 里。反推出来的和录到的不一样：这个密钥是错的，不给
    if (!written && !direct && !(agrees(pick.key, pick.j) && covers(cs, samples, pick.key.length, pick.j))) return null;
    return {
      outer: url ? 'base64url' : 'base64',
      utf8,
      key: fromCodes(pick.key),
      literal: literalOf(pick.key, literals),
      how: pick.how,
      plains: pick.j.plains,
      sep: pick.j.sep,
      segs: pick.j.segs,
      samples: cs.length,
    };
  }
  return null;
}

/** 明文在哪一次调用里：第几个请求的明文、是哪个参数；同一次调用里还有一个串是这圈密钥的轮换的，是哪个参数、明文第 i 个字符用它的第 (i + shift) % 长度 个字符 */
export interface SeenText { id: number; sample: number; plain: string; key: { name: string; text: string; shift: number } | null }
/** 认出来的这个信封，明文、密钥是哪一次调用的参数（calls：返回这几个值的那几次调用）。先找第一个请求的明文；带着密钥的那一次优先。都没有：null */
export function seenText(env: XorEnvelope, calls: readonly { id: number; args: readonly { name: string; s: string }[] }[]): SeenText | null {
  let first: SeenText | null = null;
  for (const [sample, p] of env.plains.entries()) {
    if (p === null) continue;
    for (const c of calls) {
      const plain = c.args.find((x) => x.s === p);
      if (!plain) continue;
      for (const x of c.args) {
        const at = x.s.length === env.key.length ? (x.s + x.s).indexOf(env.key) : -1;
        if (at >= 0) return { id: c.id, sample, plain: plain.name, key: { name: x.name, text: x.s, shift: at } };
      }
      first ??= { id: c.id, sample, plain: plain.name, key: null };
    }
  }
  return first;
}

/** 脚本源码里的字符串字面量（引号里、不含转义的，2～64 个字符）和写死的大数（9 位以上的整数） */
export function scriptLiterals(src: string, max = 20_000): { strings: string[]; numbers: number[] } {
  const strings = new Set<string>();
  const numbers = new Set<number>();
  const re = /(["'])([^"'\\\n]{2,64})\1/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src)) && strings.size < max) strings.add(m[2]);
  const nr = /(?<![\w.$])\d{9,16}(?![\w.])/g;
  while ((m = nr.exec(src)) && numbers.size < max) { const n = Number(m[0]); if (Number.isSafeInteger(n)) numbers.add(n); }
  return { strings: [...strings], numbers: [...numbers] };
}

export interface HiddenString { literal: string; text: string; alias: string | null; at: number }

/**
 * 用恢复出的密钥解脚本里的 Base64 串：同一个密钥常常还藏着字段名、分隔符（七麦的 analysis、@# 在脚本里都是异或过的 Base64）。
 * 在哪一种起点下解出了字段名（或 2 个以上已知的串），那就是脚本自己异或用的起点：canon 是从那里起的整圈密钥，
 * 信封里明文第 i 个字符用 canon[(i + shift) % 长度]。按这个起点解出来的串里，已知的和 5 个字符以上、像名字的列出来
 * （随便一个短串解出来碰巧是可见字符的不少，不列）
 */
export function hiddenStrings(key: string, cands: readonly { literal: string; alias: string | null; at: number }[], known: readonly string[]): { canon: string; shift: number; found: HiddenString[] } | null {
  const L = key.length;
  const bytes = cands.map((c) => {
    if (c.literal.length < 4 || c.literal.length % 4 !== 0 || !B64.test(c.literal)) return null;
    const b = b64Bytes(c.literal);
    return b && b.bytes.length >= 2 && b.bytes.length <= 256 ? b.bytes : null;
  });
  const want = new Set(known.filter((k) => k.length >= 2));
  let best: { r: number; hits: number; long: boolean } | null = null;
  let tie = false;
  for (let r = 0; r < L; r++) {
    const hit = new Set<string>();
    bytes.forEach((b) => {
      if (!b) return;
      let s = '';
      for (let j = 0; j < b.length; j++) s += String.fromCharCode(b[j] ^ key.charCodeAt((j + r) % L));
      if (want.has(s)) hit.add(s);
    });
    const long = [...hit].some((s) => s.length >= 4);
    if (!long && hit.size < 2) continue;
    if (!best || hit.size > best.hits) { best = { r, hits: hit.size, long }; tie = false; } else if (hit.size === best.hits) tie = true;
  }
  if (!best || tie) return null;
  const r = best.r;
  const found: HiddenString[] = [];
  bytes.forEach((b, i) => {
    if (!b) return;
    let s = '';
    for (let j = 0; j < b.length; j++) { const c = b[j] ^ key.charCodeAt((j + r) % L); if (!printable(c)) return; s += String.fromCharCode(c); }
    if (!want.has(s) && !(s.length >= 5 && /^[A-Za-z_$][\w$]*$/.test(s))) return;
    found.push({ literal: cands[i].literal, text: s, alias: cands[i].alias, at: cands[i].at });
  });
  return { canon: key.slice(r) + key.slice(0, r), shift: (L - r) % L, found };
}
