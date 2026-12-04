/**
 * 2026-12-02 路线第 2 项（docs/ROADMAP.md）：字段溯源——请求里的一个字段（sign）是哪里写的，发请求前最后一次写的是哪一处。
 *
 * Skill：references/multi-writer-field-playbook.md——字段名不等于一个算法；每一类写入都要对到发请求时的调用栈，
 * 发出请求的调用栈与实际发出的值比只在源码里找到的候选更可信；同一字段出现两种长度时，说明可能有不止一条写入路径。
 *
 * 这里只做静态的部分：在（还原后的）代码里找所有写这个字段的位置，再按请求发出时的调用栈排出先后：
 *   - 写入所在的函数就在调用栈上、写在调用位置之前：这次一定执行过，离发请求越近（帧号越小、同一帧里越靠后）越晚；
 *   - 所在函数不在调用栈上，但调用栈上的函数在发请求之前调用过它（按名字，静态推断）：可能执行过；
 *   - 都不是：这次的调用栈上看不到它（可能是之前调用过、已经返回的函数，也可能是别的请求用的）。
 */
import * as t from '@babel/types';
import type { NodePath } from '@babel/traverse';
import type { File } from '@babel/types';
import { traverse } from './transforms/_common.js';

export type WriterKind = 'object-key' | 'assign' | 'append' | 'header' | 'query-string' | 'cookie';

export interface FieldWriter {
  kind: WriterKind;
  /** 写入在代码里的范围 */
  start: number;
  end: number;
  /** 行号（从 1 开始） */
  line: number;
  /** 这一行代码（去掉首尾空白，最多 160 个字） */
  text: string;
  /** 所在的最内层函数；在顶层时 null */
  fn: { start: number; end: number; name: string } | null;
  /**
   * 从所在函数到这一处之间的条件分支（if / else、三元、&& ||、switch 的 case、循环体、catch）的范围：
   * 发请求的位置也在这些范围里，说明这些分支这次走过，写入一定执行过；否则这次走没走要断点确认
   */
  conds: { start: number; end: number }[];
}

/** 从 p 往上到所在函数为止，经过的条件分支 */
function conditionalArms(p: NodePath): { start: number; end: number }[] {
  const out: { start: number; end: number }[] = [];
  for (let q: NodePath | null = p; q && q.parentPath && !q.isFunction(); q = q.parentPath) {
    const par = q.parentPath;
    const n = q.node;
    const arm = (par.isIfStatement() && (n === par.node.consequent || n === par.node.alternate))
      || (par.isConditionalExpression() && (n === par.node.consequent || n === par.node.alternate))
      || (par.isLogicalExpression() && n === par.node.right)
      || par.isSwitchCase() || par.isCatchClause()
      || ((par.isWhileStatement() || par.isForStatement() || par.isForInStatement() || par.isForOfStatement() || par.isDoWhileStatement()) && n === (par.node as any).body);
    if (arm && n.start != null && n.end != null) out.push({ start: n.start, end: n.end });
  }
  return out;
}

const keyOf = (k: t.Node, computed: boolean): string | null => {
  if (!computed && t.isIdentifier(k)) return k.name;
  if (t.isStringLiteral(k)) return k.value;
  if (t.isNumericLiteral(k)) return String(k.value);
  return null;
};

function fnName(f: NodePath<t.Function>): string {
  const n = f.node as any;
  if (n.id && t.isIdentifier(n.id)) return n.id.name;
  const p = f.parentPath;
  if (p?.isVariableDeclarator() && t.isIdentifier(p.node.id)) return p.node.id.name;
  if (p?.isAssignmentExpression()) {
    const l = p.node.left;
    if (t.isIdentifier(l)) return l.name;
    if (t.isMemberExpression(l)) { const k = keyOf(l.property, l.computed); if (k) return k; }
  }
  if (f.isObjectMethod() || f.isClassMethod()) { const k = keyOf(n.key, n.computed); if (k) return k; }
  if (p?.isObjectProperty()) { const k = keyOf(p.node.key, p.node.computed); if (k) return k; }
  return '';
}

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * 代码里所有写字段 field 的位置：对象字面量的键、x.field = …、append / set("field", …)、setRequestHeader("field", …)、
 * 字符串或模板里的 ?field= / &field=。请求头不分大小写（ignoreCase）
 */
export function findFieldWriters(ast: File, code: string, field: string, ignoreCase = false, cookie = false): FieldWriter[] {
  const out: FieldWriter[] = [];
  const seen = new Set<number>();
  const same = (k: string | null): boolean => k !== null && (ignoreCase ? k.toLowerCase() === field.toLowerCase() : k === field);
  const lineText = (pos: number): string => {
    const a = code.lastIndexOf('\n', pos - 1) + 1;
    let b = code.indexOf('\n', pos);
    if (b < 0) b = code.length;
    return code.slice(a, b).trim().slice(0, 160);
  };
  const add = (kind: WriterKind, node: t.Node, p: NodePath): void => {
    if (node.start == null || node.end == null || seen.has(node.start)) return;
    seen.add(node.start);
    const f = p.getFunctionParent() as NodePath<t.Function> | null;
    out.push({
      kind, start: node.start, end: node.end, line: node.loc?.start.line ?? 0, text: lineText(node.start),
      fn: f && f.node.start != null && f.node.end != null ? { start: f.node.start, end: f.node.end, name: fnName(f) } : null,
      conds: conditionalArms(p),
    });
  };
  // 2026-12-04 用户：「我只要加密的请求头、Cookie……」。Cookie 的写入：document.cookie = "s=" + …（字符串或模板里以 名字= 开头，
  // 或在 ; 之后），以及名字带 cookie 的函数（setCookie("s", …)、Cookies.set("s", …)）。只认这两种，别的同名键不算
  if (cookie) {
    const named = new RegExp('(^|;\\s*)' + escapeRe(field) + '=');
    const hasName = (n: t.Node): boolean => {
      let hit = false;
      t.traverseFast(n, (x: any) => {
        if (hit) return;
        if (x.type === 'StringLiteral' && named.test(x.value)) hit = true;
        else if (x.type === 'TemplateLiteral' && x.quasis.some((q: any) => named.test(q.value.cooked ?? q.value.raw))) hit = true;
      });
      return hit;
    };
    const cookieName = (n: t.Node): boolean => {
      if (t.isIdentifier(n)) return /cookie/i.test(n.name);
      if (t.isMemberExpression(n)) { const k = keyOf(n.property, n.computed); return (!!k && /cookie/i.test(k)) || cookieName(n.object); }
      return false;
    };
    traverse(ast, {
      AssignmentExpression(p: NodePath<t.AssignmentExpression>) {
        const l = p.node.left;
        if (t.isMemberExpression(l) && keyOf(l.property, l.computed) === 'cookie' && hasName(p.node.right)) add('cookie', p.node, p);
      },
      CallExpression(p: NodePath<t.CallExpression>) {
        const a0 = p.node.arguments[0];
        if (t.isStringLiteral(a0) && a0.value === field && cookieName(p.node.callee)) add('cookie', p.node, p);
      },
    } as any);
    return out.sort((a, b) => a.start - b.start);
  }
  const inQuery = new RegExp('(^|[?&])' + escapeRe(field) + '=', ignoreCase ? 'i' : '');
  traverse(ast, {
    ObjectProperty(p: NodePath<t.ObjectProperty>) {
      // 解构（const { sign } = x）是读，不是写
      if (p.parentPath.isObjectPattern()) return;
      if (same(keyOf(p.node.key, p.node.computed))) add('object-key', p.node, p);
    },
    AssignmentExpression(p: NodePath<t.AssignmentExpression>) {
      const l = p.node.left;
      if (t.isMemberExpression(l) && same(keyOf(l.property, l.computed))) add('assign', p.node, p);
    },
    CallExpression(p: NodePath<t.CallExpression>) {
      const c = p.node.callee;
      if (!t.isMemberExpression(c)) return;
      const m = keyOf(c.property, c.computed);
      const a0 = p.node.arguments[0];
      if (!t.isStringLiteral(a0)) return;
      if ((m === 'append' || m === 'set') && same(a0.value)) add('append', p.node, p);
      else if (m === 'setRequestHeader' && a0.value.toLowerCase() === field.toLowerCase()) add('header', p.node, p);
    },
    StringLiteral(p: NodePath<t.StringLiteral>) {
      if (inQuery.test(p.node.value)) add('query-string', p.node, p);
    },
    TemplateLiteral(p: NodePath<t.TemplateLiteral>) {
      if (p.node.quasis.some((q) => inQuery.test(q.value.cooked ?? q.value.raw))) add('query-string', p.node, p);
    },
  } as any);
  return out.sort((a, b) => a.start - b.start);
}

/** 请求发出时调用栈的一帧在这段代码里的位置（帧号从 0 开始，0 是发出请求的那一帧） */
export interface StackOffset {
  frame: number;
  offset: number;
}

/** last：调用栈上最后一次写入；on-stack：在调用栈上、一定执行过；branch：在调用栈上、但在这次不一定走过的分支里 */
export type WriterRole = 'last' | 'on-stack' | 'branch' | 'called-before' | 'after-call' | 'elsewhere';

export interface RelatedWriter extends FieldWriter {
  role: WriterRole;
  /** 所在函数在调用栈上的帧号（called-before 时是调用它的那一帧） */
  frame: number | null;
  /** called-before：调用它的函数名 */
  via?: string;
}

const ROLE_ORDER: Record<WriterRole, number> = { last: 0, 'on-stack': 1, branch: 2, 'called-before': 3, 'after-call': 4, elsewhere: 5 };

/** 按调用栈给写入位置分类，排出先后（见文件开头） */
export function relateWritersToStack(ast: File, writers: FieldWriter[], stack: StackOffset[]): RelatedWriter[] {
  // 每一帧所在的最内层函数
  const fns: { start: number; end: number; name: string; path: NodePath<t.Function> }[] = [];
  traverse(ast, { Function(p: NodePath<t.Function>) { if (p.node.start != null && p.node.end != null) fns.push({ start: p.node.start, end: p.node.end, name: fnName(p), path: p }); } } as any);
  const innermost = (o: number) => {
    let best: (typeof fns)[number] | null = null;
    for (const f of fns) if (o >= f.start && o <= f.end && (!best || f.start >= best.start)) best = f;
    return best;
  };
  const frames = stack.map((s) => ({ ...s, fn: innermost(s.offset) }));
  const out: RelatedWriter[] = writers.map((w) => {
    const mine = frames.filter((f) => (f.fn ? !!w.fn && f.fn.start === w.fn.start && f.fn.end === w.fn.end : !w.fn)).sort((a, b) => a.frame - b.frame);
    if (mine.length) {
      const f = mine[0];
      if (w.start > f.offset) return { ...w, role: 'after-call', frame: f.frame };
      const certain = w.conds.every((c) => f.offset >= c.start && f.offset <= c.end);
      return { ...w, role: certain ? 'on-stack' : 'branch', frame: f.frame };
    }
    // 调用栈上的函数在发请求之前按名字调用过它（静态推断）
    if (w.fn && w.fn.name) {
      const name = w.fn.name;
      for (const f of [...frames].sort((a, b) => a.frame - b.frame)) {
        if (!f.fn) continue;
        let hit = false;
        f.fn.path.traverse({
          CallExpression(p: NodePath<t.CallExpression>) {
            if (hit || p.node.start == null || p.node.start >= f.offset) return;
            const c = p.node.callee;
            const n = t.isIdentifier(c) ? c.name : t.isMemberExpression(c) ? keyOf(c.property, c.computed) : null;
            if (n === name && p.getFunctionParent()?.node === f.fn!.path.node) hit = true;
          },
        } as any);
        if (hit) return { ...w, role: 'called-before', frame: f.frame, via: f.fn.name || '(匿名函数)' };
      }
    }
    return { ...w, role: 'elsewhere', frame: null };
  });
  // 调用栈上最后一次写入：一定执行过的写入里帧号最小（离发请求最近）、同一帧里最靠后。
  // 比它更晚、但在不一定走过的分支里的写入（branch）也可能覆盖它，面板一并列出
  let last: RelatedWriter | null = null;
  for (const w of out) if (w.role === 'on-stack' && (!last || w.frame! < last.frame! || (w.frame === last.frame && w.start > last.start))) last = w;
  if (last) last.role = 'last';
  return out.sort((a, b) => ROLE_ORDER[a.role] - ROLE_ORDER[b.role] || (a.frame ?? 99) - (b.frame ?? 99) || b.start - a.start);
}

/** 值的形状：长度 + 字符种类 */
export function shapeOf(v: string): string {
  const kind = v === '' ? '空' : /^\d+$/.test(v) ? '数字' : /^[0-9a-f]+$/i.test(v) ? '十六进制' : /^[A-Za-z0-9]+$/.test(v) ? '字母数字'
    : /^[A-Za-z0-9+/]+=*$/.test(v) ? 'base64' : /^[A-Za-z0-9_-]+=*$/.test(v) ? 'base64url' : '其他';
  return '长度 ' + v.length + ' · ' + kind;
}

/** 同一字段在多个请求里的值按形状分组（多的在前）；长度不止一种时可能有不止一条写入路径 */
export function fieldShapes(values: string[]): { shape: string; count: number }[] {
  const m = new Map<string, number>();
  for (const v of values) m.set(shapeOf(v), (m.get(shapeOf(v)) ?? 0) + 1);
  return [...m].map(([shape, count]) => ({ shape, count })).sort((a, b) => b.count - a.count);
}
