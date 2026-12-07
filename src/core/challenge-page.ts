/**
 * 2026-12-06 用户（华能电商 ec.chng.com.cn/channel/home/#/purchase?top=0）：「这个案例插件显示瑞数的地方没有从 412 响应 HTML 里
 * 提取挑战 JS 地址，这些流程里重要的步骤能加上吗」。
 * Skill 的 river-security/PROVIDER.md：一轮挑战要留全——第一次的返回、种子 Cookie、挑战页的 HTML、保护脚本、生成的状态、复现的边界；
 * cases/iv8/chng-ruishu-announcement：从 412 的 HTML 里取 r="m" 的外链保护脚本，用同一个会话下载、执行。
 *
 * 挑战页（412，或 202 的那一种）的 HTML 里看得到的：
 *   - 外链脚本：地址按页面地址补全；带 r="m" 的是瑞数的保护脚本；
 *   - 内联脚本给 $_ts 赋值：nsd 的值、cd 的长度、赋值的字段名；
 *   - <meta … content="…" r="m">：一段令牌（只记长度）；
 *   - 最后调用的入口函数 _$xx()（名字每次都换）。
 * 只读这段文字，不执行
 */

export interface ChallengeScript {
  /** 补全后的地址 */
  url: string;
  /** 带 r="m"（瑞数的标记） */
  rm: boolean;
}

export interface ChallengeFacts {
  chars: number;
  /** 外链脚本，按出现的先后 */
  scripts: ChallengeScript[];
  /** 内联脚本给 $_ts 赋的值：nsd 的值、cd 的长度、赋值的字段名（按出现的先后） */
  ts: { nsd: string | null; cdChars: number | null; keys: string[] } | null;
  /** 带 content 的 meta：r="m" 的，或有 id、content 32 个字符以上的 */
  metas: { id: string; chars: number; rm: boolean }[];
  /** 最后调用的入口函数（_$ 开头） */
  entry: string | null;
  /** 内联脚本几段 */
  inline: number;
}

/** 标签里的属性：名字转小写；只有名字的给空字符串（ruishu-round 导出这一轮时也用） */
export function attrsOf(s: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of s.matchAll(/([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g)) {
    const k = m[1].toLowerCase();
    if (!(k in out)) out[k] = m[2] ?? m[3] ?? m[4] ?? '';
  }
  return out;
}

export function challengeFacts(html: string, base: string): ChallengeFacts {
  const scripts: ChallengeScript[] = [];
  const metas: ChallengeFacts['metas'] = [];
  let ts = null as ChallengeFacts['ts'];
  let entry: string | null = null;
  let inline = 0;
  for (const m of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)) {
    const a = attrsOf(m[1]);
    const rm = a.r === 'm';
    if (a.src) {
      let url = a.src.trim();
      try { url = new URL(url, base).href; } catch { /* 地址不完整：照原样 */ }
      if (!scripts.some((s) => s.url === url)) scripts.push({ url, rm });
      continue;
    }
    inline++;
    const body = m[2];
    if (/\$_ts\b/.test(body)) {
      const nsd = /\$_ts\.nsd\s*=\s*(-?\d+)/.exec(body)?.[1] ?? null;
      const cd = /\$_ts\.cd\s*=\s*(["'])((?:\\[\s\S]|(?!\1)[^\\])*)\1/.exec(body)?.[2];
      const keys = [...new Set([...body.matchAll(/\$_ts\.([A-Za-z_$][\w$]*)\s*=(?!=)/g)].map((x) => x[1]))];
      if (nsd !== null || cd !== undefined || keys.length) {
        ts = {
          nsd: nsd ?? ts?.nsd ?? null,
          cdChars: cd !== undefined ? cd.length : ts?.cdChars ?? null,
          keys: [...new Set([...(ts?.keys ?? []), ...keys])],
        };
      }
    }
    const e = /(?:^|[;}\s])(_\$[\w$]+)\s*\(\s*\)\s*;?\s*$/.exec(body);
    if (e) entry = e[1];
  }
  for (const m of html.matchAll(/<meta\b([^>]*)>/gi)) {
    const a = attrsOf(m[1]);
    if (a.content === undefined) continue;
    const rm = a.r === 'm';
    if (!rm && !(a.id && a.content.length >= 32)) continue;
    metas.push({ id: a.id ?? '', chars: a.content.length, rm });
  }
  return { chars: html.length, scripts, ts, metas, entry, inline };
}
