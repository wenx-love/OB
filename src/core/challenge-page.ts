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

import * as t from '@babel/types';
import { parseCode } from './parser.js';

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
  /** 内联脚本给 $_ts（或新版瑞数的 $_ss）赋的值：nsd 的值、cd 的长度、赋值的字段名（按出现的先后） */
  ts: { nsd: string | null; cdChars: number | null; keys: string[]; /** 只有新版 $_ss 有；老版 $_ts 不写这个字段 */ varName?: '$_ss' } | null;
  /** 带 content 的 meta：r="m" 的，或有 id、content 32 个字符以上的 */
  metas: { id: string; chars: number; rm: boolean }[];
  /** 最后调用的入口函数（_$ 开头） */
  entry: string | null;
  /**
   * 入口怎么找到的（2026-12-07 用户，指令 C 修 2）：
   *  - tail：某段内联脚本以 _$xx(); 收尾（412 挑战页的写法）；
   *  - call：没有这样收尾的，r="m" 的内联脚本里任意一处 _$xx( 调用（不要求在末尾），取最后一处；
   *  - null：HTML 里没有调用——该页面由 bundle 自行启动（bundleSelfStart 看保护脚本顶层是不是立即调用的函数）
   */
  entryHow: 'tail' | 'call' | null;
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

/** 一段脚本里最后一处 _$xx( 调用的名字（不要求在末尾；成员调用 x._$y(、函数声明 function _$xx( 不算）；没有返回 null */
export function lastEntryCall(body: string): string | null {
  let name: string | null = null;
  for (const c of body.matchAll(/(^|[^\w$.])(_\$[\w$]+)\s*\(/g)) {
    // 只看名字前面一小段（整段往前看，脚本长、调用多时是平方级）
    const at = c.index! + c[1].length;
    if (!/\bfunction\s*$/.test(body.slice(Math.max(0, at - 24), at))) name = c[2];
  }
  return name;
}
/** 新版瑞数（$_ss）的入口调用：$_ss.lcd() 这种全局对象上的无参方法（成员调用 x.$_ss.lcd( 不算） */
export function lastSsEntryCall(body: string): string | null {
  let name: string | null = null;
  for (const c of body.matchAll(/(^|[^\w$.])(\$_(?:ss)\.[A-Za-z_$][\w$]*)\s*\(/g)) name = c[2];
  return name;
}

export function challengeFacts(html: string, base: string): ChallengeFacts {
  const scripts: ChallengeScript[] = [];
  const metas: ChallengeFacts['metas'] = [];
  let ts = null as ChallengeFacts['ts'];
  let tsSeen = false, ssSeen = false;
  let entry: string | null = null;
  let anyCall: string | null = null;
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
    for (const name of ['$_ts', '$_ss'] as const) {
      if (!body.includes(name)) continue;
      const esc = '\\' + name;
      const nsd = new RegExp(esc + '\\.nsd\\s*=\\s*(-?\\d+)').exec(body)?.[1] ?? null;
      const cd = new RegExp(esc + '\\.cd\\s*=\\s*(["\\\'])((?:\\\\[\\s\\S]|(?!\\1)[^\\\\])*)\\1').exec(body)?.[2];
      const keys = [...new Set([...body.matchAll(new RegExp(esc + '\\.([A-Za-z_$][\\w$]*)\\s*=(?!=)', 'g'))].map((x) => x[1]))];
      if (nsd !== null || cd !== undefined || keys.length) {
        if (name === '$_ss') ssSeen = true; else tsSeen = true;
        ts = {
          nsd: nsd ?? ts?.nsd ?? null,
          cdChars: cd !== undefined ? cd.length : ts?.cdChars ?? null,
          keys: [...new Set([...(ts?.keys ?? []), ...keys])],
        };
      }
    }
    const e = /(?:^|[;}\s])(_\$[\w$]+)\s*\(\s*\)\s*;?\s*$/.exec(body);
    const sse = rm ? /(\$_(?:ss)\.[A-Za-z_$][\w$]*)\s*\(\s*\)\s*;?\s*$/.exec(body)?.[1] : undefined;
    if (e) entry = e[1];
    else if (sse) entry = sse;
    // 回退：r="m" 的内联脚本里任意一处 _$xx( 调用；新版瑞数还可能是 $_ss.xxx() 调用
    else if (rm) anyCall = lastSsEntryCall(body) ?? lastEntryCall(body) ?? anyCall;
  }
  if (ts && ssSeen && !tsSeen) ts.varName = '$_ss';
  const entryHow: ChallengeFacts['entryHow'] = entry ? 'tail' : anyCall ? 'call' : null;
  if (!entry) entry = anyCall;
  for (const m of html.matchAll(/<meta\b([^>]*)>/gi)) {
    const a = attrsOf(m[1]);
    if (a.content === undefined) continue;
    const rm = a.r === 'm';
    if (!rm && !(a.id && a.content.length >= 32)) continue;
    metas.push({ id: a.id ?? '', chars: a.content.length, rm });
  }
  return { chars: html.length, scripts, ts, metas, entry, entryHow, inline };
}

/**
 * 2026-12-07 用户（指令 C 修 2）：200-seed 的页面（首访就返回 200）HTML 里没有 _$xx() 调用，是保护脚本自己启动的。
 * 看保护脚本顶层最后一条语句（if (…) { … } 里的最后一条也算）是不是立即调用的函数：
 * (function(){…})(…)、!function(){…}(…)、(function(){…}).call(this, …)、(() => {…})()。是就返回这条语句的位置；不是、解析不了返回 null。
 * 13 轮实测的 bundle 全是这个形状（412 的也一样：它跑起来定义入口，412 的 HTML 再调用），所以入口先看 HTML（challengeFacts 的 tail、call），
 * HTML 里没有调用才用它下结论。解析整个保护脚本，别在面板主线程上对大脚本调用
 */
export function bundleSelfStart(js: string): { start: number; end: number } | null {
  let ast: t.File;
  try { ast = parseCode(js, { errorRecovery: false }); } catch { return null; }
  const iife = (e: t.Node | null | undefined): boolean => {
    if (t.isUnaryExpression(e) && e.operator !== 'delete' && e.operator !== 'typeof') return iife(e.argument);
    if (t.isSequenceExpression(e)) return iife(e.expressions[e.expressions.length - 1]);
    if (!t.isCallExpression(e)) return false;
    let callee: t.Node = e.callee;
    if (t.isMemberExpression(callee) && !callee.computed && (t.isIdentifier(callee.property, { name: 'call' }) || t.isIdentifier(callee.property, { name: 'apply' }))) callee = callee.object;
    return t.isFunctionExpression(callee) || t.isArrowFunctionExpression(callee);
  };
  const last = (stmts: t.Statement[]): t.Statement | null => {
    for (let i = stmts.length - 1; i >= 0; i--) if (!t.isEmptyStatement(stmts[i])) return stmts[i];
    return null;
  };
  let s = last(ast.program.body);
  while (s) {
    if (t.isExpressionStatement(s)) return iife(s.expression) ? { start: s.start ?? 0, end: s.end ?? 0 } : null;
    if (t.isIfStatement(s)) s = t.isBlockStatement(s.consequent) ? last(s.consequent.body) : s.consequent;
    else if (t.isBlockStatement(s)) s = last(s.body);
    else return null;
  }
  return null;
}
