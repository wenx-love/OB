/**
 * 2026-12-18 用户（猿人学 match/1 的 m）：面板只标出了拼接、写入的位置（request 里的 obj.m = …、req 里的 m: window.match1），
 * 真正算 MD5 的地方——oo0O0 每次 eval 出来的那段脚本里的 window.f = hex_md5(mwqqppz)——没有标出来。
 *
 * 从含摘要常量的函数（core_md5）按脚本里写着的调用关系往外找（call-chain.ts 的 callerChain），找到页面把消息交给摘要库的那一处调用：
 * 摘要库 = 含常量的那个函数，加上链上名字像摘要的函数（hex_md5、b64_md5、core_hmac_md5……）。调用摘要库、自己又不在摘要库里的那一处就是：
 *   - 写在顶层的调用（加载时执行，eval 出来的那段最后一句 window.f = hex_md5(mwqqppz)）；
 *   - 或写在名字不像摘要的函数里（function getSign(p) { return hex_md5(p + salt) } 里的那一处，不是再外面调 getSign 的地方）。
 * 不算：实参全是字面量、结果也没写进哪里的自检（md5_vm_test 里的 hex_md5("abc") == "…"，它的名字也像摘要）。结果写进变量、全局属性的照算：
 * match/1 每次 eval 前把 mwqqppz 换成了带引号的时间，eval 出来的那句是 window.f = hex_md5('1797676685')
 * 结果写进哪里也带出来（window.f = …、var h = …）：面板拿它对上拼这个字段的函数里读的是不是它。
 */
import * as t from '@babel/types';
import type { File } from '@babel/types';
import { callerChain } from './call-chain.js';

export interface HashCallSite {
  /** 这次调用在代码里的范围 */
  start: number;
  end: number;
  /** 行号（从 1 开始） */
  line: number;
  /** 调用所在的那一句（赋值、声明的整句；最多 160 个字） */
  text: string;
  /** 被调用的函数叫什么（hex_md5） */
  callee: string;
  /** 包着这一处的函数；null：写在顶层（加载时执行） */
  fn: string | null;
  /** 调用的结果写进了哪里：window.f、h；不是直接赋值、声明的 null */
  target: string | null;
}

/** 摘要库里的函数名字（hex_md5、b64_sha1、core_hmac_md5、sm3Digest……） */
const DIGEST_NAME = /md5|sha\d*|hash|hmac|digest|sm3|crc/i;
const MAX_SITES = 3;

/** 从包着 offset 的函数（含摘要常量的那个）往外，找页面调用摘要库的地方 */
export function hashCallSites(ast: File, code: string, offset: number): HashCallSite[] {
  const chain = callerChain(ast, code, { offset });
  const calls = chain.rows.filter((r) => r.how === 'call');
  if (!calls.length) return [];
  const lib = new Set<string>(chain.rows.filter((r) => r.how === 'fn').map((r) => r.callee));
  for (const r of calls) if (r.fn !== null && DIGEST_NAME.test(r.fn)) lib.add(r.fn);
  // 每一处调用对应的语法节点（callerChain 给的范围就是调用表达式的范围）
  const nodes = new Map<number, { call: t.CallExpression | t.NewExpression | t.OptionalCallExpression; parent: t.Node | null; stmt: t.Node | null }>();
  const want = new Set(calls.map((r) => r.start));
  const walk = (n: t.Node, parent: t.Node | null, stmt: t.Node | null): void => {
    const s = t.isStatement(n) ? n : stmt;
    if ((t.isCallExpression(n) || t.isNewExpression(n) || t.isOptionalCallExpression(n)) && n.start != null && want.has(n.start) && !nodes.has(n.start)) nodes.set(n.start, { call: n, parent, stmt: s });
    for (const k of t.VISITOR_KEYS[n.type] ?? []) {
      const v = (n as unknown as Record<string, unknown>)[k];
      for (const c of Array.isArray(v) ? v : [v]) if (c && typeof (c as t.Node).type === 'string') walk(c as t.Node, n, s);
    }
  };
  walk(ast.program, null, null);
  const literalOnly = (c: t.CallExpression | t.NewExpression | t.OptionalCallExpression): boolean => c.arguments.length > 0 && c.arguments.every((a) => t.isLiteral(a) && !t.isTemplateLiteral(a));
  const out: HashCallSite[] = [];
  for (const r of [...calls].sort((a, b) => a.depth - b.depth || a.start - b.start)) {
    // 调的不是摘要库（再外面调 getSign 的地方），或者调用的地方本身在摘要库里（hex_md5 里调 core_md5）
    if (!lib.has(r.callee) || (r.fn !== null && lib.has(r.fn))) continue;
    const at = nodes.get(r.start);
    if (!at) continue;
    const p = at.parent;
    const target = p && t.isAssignmentExpression(p) && p.right === at.call && p.left.start != null && p.left.end != null ? code.slice(p.left.start, p.left.end)
      : p && t.isVariableDeclarator(p) && p.init === at.call && t.isIdentifier(p.id) ? p.id.name : null;
    if (literalOnly(at.call) && target === null) continue;
    // 把整个摘要库包起来的 !function () { … }()：没有实参、结果也没写进哪里，不是把消息交给它（2026-12-25 mashangpa 第 10 题）
    if (!at.call.arguments.length && target === null && t.isFunction(at.call.callee)) continue;
    // 一句写得太长（压缩成一行的）：只取赋值、声明这一段
    const whole = at.stmt && at.stmt.start != null && at.stmt.end != null && at.stmt.end - at.stmt.start <= 160 ? at.stmt
      : p && (t.isAssignmentExpression(p) || t.isVariableDeclarator(p)) ? p : at.call;
    const text = code.slice(whole.start!, Math.min(whole.end!, whole.start! + 160)).replace(/\s+/g, ' ').trim();
    out.push({ start: r.start, end: r.end, line: at.call.loc?.start.line ?? code.slice(0, r.start).split('\n').length, text, callee: r.callee, fn: r.fn, target });
    if (out.length >= MAX_SITES) break;
  }
  return out;
}

/**
 * 拼这个字段的函数的代码里读没读 target（摘要调用的结果写进的地方）：只认全局对象上的属性（window.f、self["f"]、globalThis.f），
 * 和至少 3 个字符的名字（短名字在压缩过的代码里到处都是）
 */
export function readsTarget(body: string, target: string): boolean {
  const m = /^(?:window|self|globalThis|top)\s*(?:\.\s*([A-Za-z_$][\w$]*)|\[\s*(['"])([^'"]+)\2\s*\])$/.exec(target.trim());
  const name = m ? (m[1] ?? m[3]) : /^[A-Za-z_$][\w$]*$/.test(target.trim()) && target.trim().length >= 3 ? target.trim() : null;
  if (!name) return false;
  const esc = name.replace(/[$]/g, '\\$');
  const member = new RegExp('\\b(?:window|self|globalThis|top)\\s*(?:\\.\\s*' + esc + '(?![\\w$])|\\[\\s*([\'"])' + esc + '\\1\\s*\\])');
  if (member.test(body)) return true;
  // 不带 window. 的名字：只在 target 本身也不带时认（var h = hex_md5(…) 和读 h 的在同一个函数里）
  return !m && new RegExp('(?<![\\w$.])' + esc + '(?![\\w$])').test(body);
}
