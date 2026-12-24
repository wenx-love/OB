/**
 * 2026-12-17 用户：「瑞数这里只有华能电子商务才有导出这一轮吗？我要如果有瑞数的都要有导出这一轮」。
 * 「瑞数」一节里和页面元素无关的几块：点开的这个请求属于哪一轮、成对的 Cookie 叫什么、哪些值像保护脚本加的、分析流程的几步怎么写。
 * 瑞数的页面是后台看 HTML 认出来的（round-capture.ts），不看状态码、不看是哪个网站；面板只管存和挑
 */
import { STAGE2_WINDOW_MS } from '../../core/round-target.js';
import type { ChallengeRoundMeta, RoundStage2 } from '../../core/ruishu-round.js';

/**
 * river：后台在 HTML 里认出了瑞数的标志（没有的是返回 412、但 HTML 里没有 r="m" 的）。
 * prev：它是前面一轮的第 2 段自己打开的：那次加载的 loaderId（www.189.cn 的 /web/，是 412 之后的壳页打开的）
 */
export interface RiverPage { url: string; status: number; river?: boolean; round?: ChallengeRoundMeta | null; prev?: { loaderId: string; requestedAt: number; initiatorType: string } }
/** 一轮：第一页，和同一次页面打开里接着的那次加载（没有就是 null） */
export interface RiverRound<P extends RiverPage> { page: P; stage2: RoundStage2 | null }

const hostOf = (u: string | undefined): string => { try { return new URL(String(u)).host; } catch { return ''; } };
/** 来源 + 路径（不管查询参数和 #） */
const pathOf = (u: string): string => { try { const x = new URL(u); return x.origin + x.pathname; } catch { return u.split(/[?#]/)[0]; } };

/**
 * 这个请求属于哪一轮。pages 按抓到的先后；chains 按第一页的 loaderId；asStage2：有 prev 的那一页当第 2 段用时的样子（东西已经不留了的给 null）。
 *   1. 它就是第一页、或者第一页那次加载发的；或者是第 2 段那次加载发的；
 *   2. 都不是（后面打开的页面自己没有瑞数的标志；不知道是哪次加载发的）：同一个网站最近抓到的那一页。
 * 带着 Cookie 刷新，服务器直接返回 200，只有这一页；前面抓到过先返回挑战页、最后打开的也是这一页的，用那一轮（两段都有）。
 * 第一页就返回 200 的，接着那次加载要也是返回 200 的网页才算第 2 段：页面里点了下载、跳转取消了的，还是只有这一页。
 * 先返回挑战页、之后页面自己接着跳了两次以上的（www.189.cn：412 → 200 的壳页 → /web/），每一跳都算同一次打开：第 2 段是点开的请求所在的那一页
 */
export function riverRoundOf<P extends RiverPage>(r: { url: string; documentURL?: string; loaderId?: string }, pages: P[], chains: ReadonlyMap<string, RoundStage2>, asStage2: (page: P) => RoundStage2 | null): RiverRound<P> | null {
  const whole = (page: P): RiverRound<P> => {
    const s = page.round?.loaderId ? chains.get(page.round.loaderId) : undefined;
    const d = s?.doc;
    return { page, stage2: !s || (page.status === 200 && d && (d.status !== 200 || !/html/i.test(d.mimeType))) ? null : s };
  };
  /** 从这个挑战页起，页面自己接着打开的每一页（离挑战页一分钟以内，和第 2 段的规定一样）。隔着别的页的，via 写中间经过了哪几页 */
  const later = (page: P): RoundStage2[] => {
    const out: RoundStage2[] = [];
    const at = page.round;
    for (let id = at?.loaderId; at?.loaderId && id && out.length < 5; id = out.at(-1)!.loaderId) {
      const p = pages.find((x) => x.prev?.loaderId === id), s = chains.get(id) ?? (p && asStage2(p));
      if (!s?.linked || s.requestedAt - at.capturedAt > STAGE2_WINDOW_MS) break;
      out.push(out.length ? { ...s, from: at.loaderId, via: out.map((x) => x.doc?.url ?? x.url) } : s);
    }
    return out;
  };
  /** 离得最近的挑战页那一轮，第 2 段是 ok 的那一次加载（抓全了的） */
  const after = (ok: (s: RoundStage2, url: string) => boolean): RiverRound<P> | null => {
    for (const page of pages.filter((x) => x.status !== 200).reverse()) {
      const s = later(page).reverse().find((x) => x.doc?.status === 200 && x.doc.html !== undefined && ok(x, x.doc.url ?? x.url));
      if (s) return { page, stage2: s };
    }
    return null;
  };
  const best = (page: P): RiverRound<P> => {
    const x = whole(page);
    if (page.status !== 200) return x;
    const at = pathOf(page.url);
    return after((s) => s.loaderId === page.round?.loaderId) ?? (x.stage2?.linked ? x : after((_, url) => pathOf(url) === at) ?? x);
  };
  if (r.loaderId) {
    const own = pages.find((p) => p.round?.loaderId === r.loaderId);
    if (own) return best(own);
    const from = after((s) => s.loaderId === r.loaderId) ?? pages.map(whole).find((x) => x.stage2?.linked && x.stage2.loaderId === r.loaderId);
    if (from) return from;
  }
  for (const host of [hostOf(r.documentURL), hostOf(r.url)]) {
    const p = host ? pages.filter((x) => hostOf(x.url) === host).pop() : undefined;
    if (p) return best(p);
  }
  return null;
}

/**
 * 成对的 Cookie 的名字：保护脚本写的那个，是服务器发的那个的名字最后一个字母往后数一个（O → P、S → T）。
 * httpOnly：请求带上的 HttpOnly 的（服务器发的多半是）；plain：别的。两个都不是 HttpOnly 的，只认名字像随机串的（大小写和数字都有，没有别的字符：百度统计的 Hm_lvt_… 不是）
 */
export function cookiePairOf(httpOnly: readonly string[], plain: readonly string[]): { server: string; script: string } | null {
  const next = (n: string): string => n.slice(0, -1) + String.fromCharCode(n.charCodeAt(n.length - 1) + 1);
  const has = new Set(plain);
  const pair = (from: readonly string[], ok: (n: string) => boolean): { server: string; script: string } | null => {
    const s = from.find((n) => n.length >= 6 && /[A-Ya-y]$/.test(n) && ok(n) && has.has(next(n)));
    return s ? { server: s, script: next(s) } : null;
  };
  return pair(httpOnly, (n) => /[A-Z]$/.test(n)) ?? pair(httpOnly, () => true)
    ?? pair(plain, (n) => /^[A-Za-z0-9]{10,}$/.test(n) && /[a-z]/.test(n) && /[A-Z]/.test(n) && /\d/.test(n));
}

/**
 * 每个请求都带、每次都换的值，是不是保护脚本加的那种：很长的一串，字母、数字、下划线、点、横线混着（2026-12-17 实测 8 个网站，96 到 312 个字符）。
 * 网站自己每次都换的不是：时间戳、随机数只有数字（datasearch.nmpa.gov.cn 的搜索接口自己带 timestamp），摘要、UUID 是十六进制
 */
export const guardValue = (v: string): boolean => /^[\w.~-]{20,}$/.test(v) && /\d/.test(v) && /[g-z]/i.test(v);

/** 分析流程的一步：标题，「干什么」（这一步防护在做什么），「怎么做」（在插件和 DevTools 里看哪里、点什么） */
export interface RiverStep { kind: 'open' | 'cookie' | 'again' | 'api'; title: string; what: string; how: string }
/**
 * 2026-12-09 用户（华能电商，参考自己整理的瑞数分析报告）：「插件的瑞数那一栏分析的不怎么清楚……重新改进瑞数那一栏的排版只要分析流程就行」
 * 「每一步要干什么，要怎么做，说清楚」；问了范围，用户选「流程替掉三层表，复现保留」（原来开头是挑战层 / 令牌层 / 运行时层的三层结构表）。
 * 分析流程按防护本身的先后分四步。只是分析和展示：不生成 Cookie、不绕过。
 * 名称用 River Security（瑞数是别名，Skill river-security/PROVIDER.md）；Cookie 不写死 O/P，按「成对、名字只差最后一个字符」描述
 */
const RIVER_STEPS: RiverStep[] = [
  {
    kind: 'open',
    title: '挑战页：服务器先返回 412',
    what: '第一次打开页面时，服务器先不给业务页面，返回 412 的挑战页，同时用 Set-Cookie 发一个 HttpOnly 的种子 Cookie（页面脚本读不到）。'
      + '挑战页的 HTML 很短：内联脚本给 $_ts / $_ss（nsd、cd）赋值，再加载一个 r="m" 的外链脚本，就是挑战 JS。有的网站第一次就返回 200，$_ts / $_ss 和保护脚本直接写在这一页里',
    how: '看页面文档那次请求的状态码和 Set-Cookie 发的 Cookie；点开下面 412 返回的 HTML，找 $_ts / $_ss 的赋值和 r="m" 脚本的地址'
      + '（这个地址每一轮可能不同，要从当次的 HTML 里取）；点挑战 JS 那一行，在「文件」里打开它',
  },
  {
    kind: 'cookie',
    title: '挑战 JS 算出配对的 Cookie',
    what: '挑战 JS 在浏览器里执行，读 $_ts / $_ss，算出另一个 Cookie 写进 document.cookie。它和服务器发的种子 Cookie 成对，名字只差最后一个字符；'
      + '服务器凭这一对确认挑战确实在浏览器里执行过，这一对必须是同一轮的',
    how: '看挑战页之后的请求带的 Cookie：服务器没有用 Set-Cookie 设过、名字和种子 Cookie 只差最后一个字符的那个，就是挑战 JS 算出来的；'
      + '点上面「加密字段」里的它，看每次的值怎么变',
  },
  {
    kind: 'again',
    title: '带上这对 Cookie 重新打开页面',
    what: '页面带上这对 Cookie 重新请求同一个地址（地址后面多了一个毫秒时间戳的参数），这次返回 200 的业务页面。'
      + '业务页面里也有 $_ts / $_ss 和第二段保护脚本，所以判断进没进业务页，要看返回的内容，不能只看有没有 $_ts / $_ss',
    how: '在「请求」里找挑战页之后的那次页面文档请求，看它的状态码、地址里多出的参数和带的 Cookie；点这一页的保护脚本，在「文件」里打开它',
  },
  {
    kind: 'api',
    title: '第二段保护脚本给每个接口请求现算参数',
    what: '第二段保护脚本换掉了页面的 XMLHttpRequest。之后页面发的每个接口请求，发出前都被它加上一个参数（在地址里，有时请求头里还有一个，两个值不同），'
      + '每个请求现算，旧值不能再用',
    how: '看同一个网站的几个接口请求：每个都带、值每次都换的地址参数和请求头就是它加的；点上面「加密字段」里的它看值怎么变；'
      + '开始「记录加密调用」再刷新页面，能看到是哪个函数在发出前加上的',
  },
];
/**
 * 这一轮的几步。status：第一次打开返回的状态码（没抓到那一页的给 null，照 412 的写）；again：页面接着自己重新打开过。
 * 2026-12-17：先返回 404、202 这些的，和 412 一样是四步，换掉状态码；直接返回 200 的没有单独的挑战页，也不重新打开，是三步。
 * 写「直接返回」，不写「第一次就返回」：www.nmpa.gov.cn 第一次打开返回 412，按提示点「刷新页面」之后的这一次才直接返回 200
 */
export function riverSteps(status: number | null, again: boolean): RiverStep[] {
  if (status === null || status === 412) return RIVER_STEPS;
  const [open, cookie, reopen, api] = RIVER_STEPS;
  if (status !== 200) {
    return [
      { ...open, title: '挑战页：服务器先返回 ' + status,
        what: '第一次打开页面时，服务器先不给业务页面，返回 ' + status + ' 的挑战页，同时用 Set-Cookie 发一个 HttpOnly 的种子 Cookie（页面脚本读不到）。'
          + '挑战页的 HTML 很短：内联脚本给 $_ts / $_ss 赋值，再加载一个 r="m" 的外链脚本，就是挑战 JS',
        how: open.how.replace('412', String(status)) },
      cookie,
      { ...reopen, what: '页面带上这对 Cookie 重新打开，这次返回 200 的业务页面。业务页面里也有 $_ts / $_ss 和保护脚本，所以判断进没进业务页，要看返回的内容，不能只看有没有 $_ts / $_ss',
        how: '在「请求」里找挑战页之后的那次页面文档请求，看它的状态码和带的 Cookie；点这一页的保护脚本，在「文件」里打开它' },
      api,
    ];
  }
  return [
    { kind: 'open', title: '打开页面：直接返回 200',
      what: '服务器这次没有先返回挑战页，直接给了业务页面：内联脚本给 $_ts / $_ss 赋值，再加载一个 r="m" 的外链脚本，就是保护脚本。服务器另外用 Set-Cookie 发一个 HttpOnly 的种子 Cookie（页面脚本读不到）',
      how: '点开下面这一页的 HTML，找 $_ts / $_ss 的赋值和 r="m" 脚本的地址（这个地址可能会换，要从当次的 HTML 里取）；点保护脚本那一行，在「文件」里打开它' },
    { kind: 'cookie', title: '保护脚本算出配对的 Cookie',
      what: '保护脚本在浏览器里执行，读 $_ts / $_ss，算出另一个 Cookie 写进 document.cookie。它和服务器发的种子 Cookie 成对，名字只差最后一个字符；服务器凭这一对确认保护脚本确实在浏览器里执行过',
      how: '看这一页发的请求带的 Cookie：服务器没有用 Set-Cookie 设过、名字和种子 Cookie 只差最后一个字符的那个，就是保护脚本算出来的；点上面「加密字段」里的它，看每次的值怎么变' },
    ...(again ? [{ kind: 'again' as const, title: '带上这对 Cookie 打开下一页', what: '页面接着自己打开了下面这个地址，请求带上了这对 Cookie', how: '在「请求」里找那次页面文档请求，看它的地址和带的 Cookie' }] : []),
    { ...api, title: '保护脚本给每个接口请求现算参数', what: api.what.replace('第二段保护脚本', '保护脚本') },
  ];
}
