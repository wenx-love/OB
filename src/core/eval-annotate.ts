/**
 * 第 3 项（2026-11-29）：还原 eval("…") 字符串里的代码，供阅读。
 *
 * eval 调用本身原样保留（换成直接执行的代码会改变作用域与变量声明的行为，右栏还要能复制），
 * 而是在 eval 后面加一段注释，把字符串里的代码格式化显示出来。
 * 注释里的解码调用只在有证据时才换成值，来源按顺序：
 *   ①同一个解码函数上同一组实参的已验证替换：字符串里的被调用者经字符串内的别名（var A = B）指向外层名字 N，
 *     N 在 eval 处解析到的绑定沿「var X = Y 且从未重新赋值」的别名链，与已验证调用点的被调用者落到同一个绑定；
 *   ②断点时面板为字符串里的调用查到的值（EvalArgEvidence）：页面缓存里这组实参的值，或已与运行时值核对过的沙箱值，
 *     要求外层绑定沿别名链落到同名的顶层声明上。
 * 其余调用保留原样。只处理全局的直接 eval（eval 没有被本地绑定遮蔽）、实参是单个字符串字面量的情形。
 */
import * as t from '@babel/types';
import type { NodePath, Binding } from '@babel/traverse';
import { traverse, generate } from './transforms/_common.js';
import { parseCode } from './parser.js';
import { findCallPathsAt } from './ast-locate.js';
import type { ReplacementCandidate } from './replacement-dryrun.js';

type Literal = string | number | boolean | null;

export interface EvalAnnotation {
  /** eval 调用在 ast 所属源码里的起点 */
  start: number;
  /** 字符串的内容（用来在派生源码里找回同一个 eval） */
  code: string;
  /** 注释正文（已格式化、已转义注释结束符） */
  comment: string;
  decoded: number;
  kept: number;
}

/** 断点时面板为 eval 字符串里的调用找到的值：fn 是顶层解码函数的名字，值来自页面缓存或（已核对的）沙箱 */
export interface EvalArgEvidence {
  fn: string;
  args: Literal[];
  value: string | number;
  source: 'cache' | 'sandbox';
}

/** 沿「var X = Y、从未重新赋值」的别名链走到底，返回最终的绑定 */
function canonical(binding: Binding | undefined): Binding | undefined {
  const seen = new Set<Binding>();
  let b = binding;
  while (b && !seen.has(b)) {
    seen.add(b);
    if (!b.constant || !b.path.isVariableDeclarator()) return b;
    const init = (b.path.node as t.VariableDeclarator).init;
    if (!t.isIdentifier(init)) return b;
    const next = b.path.scope.getBinding(init.name);
    if (!next) return b;
    b = next;
  }
  return b;
}

function literalArgs(call: t.CallExpression): Literal[] | null {
  const out: Literal[] = [];
  for (const a of call.arguments) {
    if (t.isStringLiteral(a) || t.isNumericLiteral(a) || t.isBooleanLiteral(a)) out.push(a.value);
    else if (t.isNullLiteral(a)) out.push(null);
    else if (t.isUnaryExpression(a, { operator: '-' }) && t.isNumericLiteral(a.argument)) out.push(-a.argument.value);
    else return null;
  }
  return out;
}

/** 字符串里的被调用者：沿字符串内的「var A = B」（从未重新赋值）走到一个字符串里没有绑定的名字，那就是外层的名字；走不通返回空串 */
function outerNameOf(q: NodePath<t.CallExpression>): string {
  let name = (q.node.callee as t.Identifier).name;
  const seen = new Set<string>();
  for (let ib = q.scope.getBinding(name); ib; ib = q.scope.getBinding(name)) {
    if (seen.has(name) || !ib.constant || !ib.path.isVariableDeclarator()) return '';
    seen.add(name);
    const init = (ib.path.node as t.VariableDeclarator).init;
    if (!t.isIdentifier(init)) return '';
    name = init.name;
  }
  return name;
}

/** 全局的直接 eval（eval 没被本地绑定遮蔽、实参是单个字符串字面量）：对每一个调用 visit(eval 路径, 字符串内容, 字符串的 AST) */
function eachEval(ast: t.File, visit: (p: NodePath<t.CallExpression>, code: string, inner: t.File) => void): void {
  traverse(ast, {
    CallExpression(p: NodePath<t.CallExpression>) {
      const n = p.node;
      if (!t.isIdentifier(n.callee, { name: 'eval' }) || p.scope.getBinding('eval')) return;
      if (n.arguments.length !== 1 || !t.isStringLiteral(n.arguments[0])) return;
      const code = (n.arguments[0] as t.StringLiteral).value;
      let inner: t.File;
      try { inner = parseCode(code) as t.File; } catch { return; }
      visit(p, code, inner);
    },
  } as any);
}

/** 外层绑定沿别名链走到底后是脚本顶层的声明时，返回它的名字 */
function topLevelName(b: Binding | undefined): string | null {
  return b && b.scope.path.isProgram() ? b.identifier.name : null;
}

/**
 * 列出 eval 字符串里、指向某个顶层函数的调用（实参全是字面量），供面板在断点时查缓存或交给沙箱。
 * expr 是用顶层名字写的调用表达式。
 */
export function listEvalDecoderCalls(ast: t.File): Array<{ fn: string; args: Literal[]; expr: string }> {
  const out = new Map<string, { fn: string; args: Literal[]; expr: string }>();
  eachEval(ast, (p, _code, inner) => {
    traverse(inner, {
      CallExpression(q: NodePath<t.CallExpression>) {
        if (!t.isIdentifier(q.node.callee)) return;
        const args = literalArgs(q.node);
        const name = args ? outerNameOf(q) : '';
        if (!args || !name) return;
        const fn = topLevelName(canonical(p.scope.getBinding(name)));
        if (!fn) return;
        const expr = fn + '(' + args.map((x) => JSON.stringify(x)).join(', ') + ')';
        out.set(expr, { fn, args, expr });
      },
    } as any);
  });
  return [...out.values()];
}

const END = '*' + '/';

/**
 * ast 是原文（与 candidates 的位置同一口径）的 AST。返回每个可还原的 eval 的注释。
 */
export function annotateEvalStrings(ast: t.File, candidates: ReplacementCandidate[], extra: EvalArgEvidence[] = []): EvalAnnotation[] {
  // ① 已验证替换：被调用者的最终绑定 + 实参 → 值；同一个键出现不同的值就不用（冲突）
  // 绑定的身份用声明它的语法树节点：还原视图中途会清空遍历缓存，之后再遍历拿到的 Binding 是新对象，节点不变
  const ids = new Map<t.Node, number>();
  const idOf = (b: Binding): number => { const k = b.path.node; let i = ids.get(k); if (i === undefined) { i = ids.size; ids.set(k, i); } return i; };
  const known = new Map<string, Literal>();
  const conflict = new Set<string>();
  for (const c of candidates) {
    const hits = findCallPathsAt(ast, c.position);
    if (hits.length !== 1) continue;
    const call = hits[0].path.node as t.CallExpression;
    if (!t.isIdentifier(call.callee)) continue;
    const b = canonical(hits[0].path.scope.getBinding(call.callee.name));
    const args = literalArgs(call);
    if (!b || !args) continue;
    const key = idOf(b) + '|' + JSON.stringify(args);
    if (known.has(key) && known.get(key) !== c.value) conflict.add(key);
    known.set(key, c.value);
  }
  const extraByKey = new Map<string, EvalArgEvidence>();
  for (const e of extra) extraByKey.set(e.fn + '|' + JSON.stringify(e.args), e);

  // ② 全局的直接 eval（字符串字面量实参）
  const out: EvalAnnotation[] = [];
  eachEval(ast, (p, code, inner) => {
    let decoded = 0;
    let kept = 0;
    const by = { verified: 0, cache: 0, sandbox: 0 };
    traverse(inner, {
      CallExpression(q: NodePath<t.CallExpression>) {
        if (!t.isIdentifier(q.node.callee)) return;
        const args = literalArgs(q.node);
        if (!args) return;
        const name = outerNameOf(q);
        if (!name) { kept++; return; }
        const outer = canonical(p.scope.getBinding(name));
        const key = outer && ids.has(outer.path.node) ? ids.get(outer.path.node) + '|' + JSON.stringify(args) : null;
        let v: Literal | undefined;
        if (key && known.has(key) && !conflict.has(key)) { v = known.get(key); by.verified++; }
        else {
          const fn = topLevelName(outer);
          const e = fn ? extraByKey.get(fn + '|' + JSON.stringify(args)) : undefined;
          if (e) { v = e.value; by[e.source]++; }
        }
        if (v === undefined) { kept++; return; }
        q.replaceWith(t.valueToNode(v) as t.Expression);
        decoded++;
      },
    } as any);
    if (decoded === 0 && kept === 0) return;
    const body = generate(inner as any, { comments: false }).code.split(END).join('*\\/');
    const from = [by.verified ? '同组已验证 ' + by.verified : '', by.cache ? '页面缓存 ' + by.cache : '', by.sandbox ? '沙箱 ' + by.sandbox : ''].filter(Boolean).join('、');
    const head = ' eval 执行的代码（还原 ' + decoded + ' 处解码调用' + (from ? '：' + from : '') + (kept ? '；' + kept + ' 处没有证据保留原样' : '') + '）：';
    out.push({ start: p.node.start!, code, comment: head + '\n' + body.split('\n').map((l) => '   ' + l).join('\n') + '\n', decoded, kept });
  });
  return out;
}

/** 在派生源码的 AST 里找回同一个 eval（实参字符串相同），把注释挂在它后面；返回挂上的个数 */
export function attachEvalAnnotations(ast: t.File, notes: EvalAnnotation[]): number {
  if (notes.length === 0) return 0;
  const byCode = new Map<string, EvalAnnotation[]>();
  for (const a of notes) { if (!byCode.has(a.code)) byCode.set(a.code, []); byCode.get(a.code)!.push(a); }
  let attached = 0;
  traverse(ast, {
    CallExpression(p: NodePath<t.CallExpression>) {
      const n = p.node;
      if (!t.isIdentifier(n.callee, { name: 'eval' }) || n.arguments.length !== 1 || !t.isStringLiteral(n.arguments[0])) return;
      const list = byCode.get((n.arguments[0] as t.StringLiteral).value);
      if (!list || list.length === 0) return;
      const note = list.shift()!;
      // 挂在最近的声明项或语句后面：eval 常写在多项 var 声明的某一项里，挂在整条声明后面会离得很远；
      // 声明里只有这一项时挂在整条语句后面（否则分号会被挤到注释下一行）
      let near = p.findParent((x) => x.isVariableDeclarator() || x.isStatement());
      if (near?.isVariableDeclarator() && (near.parent as t.VariableDeclaration).declarations.length === 1) near = near.parentPath;
      const host = (near ?? p).node;
      t.addComment(host, 'trailing', note.comment, false);
      attached++;
    },
  } as any);
  return attached;
}
