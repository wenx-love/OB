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
 *
 * DeepSeek V 复核（b8424c9）后补的三条约束：
 *   - 别名链走到底的外层绑定必须是函数，并且只在它自己的函数体里被重新赋值（自替换的解码函数），
 *     名字也不能被任何 eval 字符串写到（eval 里的 var/function 声明会泄漏到外层，对外层名字的赋值同理）；
 *   - 字符串里还有 eval 或 with 时，运行时可以改写字符串里任何名字，整段不还原；
 *   - 「页面缓存」证据是断点时读到的值；它在 eval 执行时仍成立，要么解码函数有可证明的私有缓存（命中时返回存下的值，
 *     数组后来被改也不变），要么解码函数只读外层从不改变的状态（只作 X[…] 取值读取，从不赋值、调用方法或传出去）。
 */
import * as t from '@babel/types';
import type { NodePath, Binding } from '@babel/traverse';
import { traverse, generate } from './transforms/_common.js';
import { parseCode } from './parser.js';
import { someNode, traverseWhere } from './quick-walk.js';
import { findCallPathsAt } from './ast-locate.js';
import type { ReplacementCandidate } from './replacement-dryrun.js';
import { applyPrivateCache } from './private-cache.js';
import { analyzeFunctionFeatures } from './function-features.js';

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
function canonical(binding: Binding | undefined, written?: Set<string>): Binding | undefined {
  const seen = new Set<Binding>();
  let b = binding;
  while (b && !seen.has(b)) {
    seen.add(b);
    if (written?.has(b.identifier.name)) return undefined;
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
const evalOfString = (n: any): boolean => n.type === 'CallExpression' && t.isIdentifier(n.callee, { name: 'eval' }) && n.arguments.length === 1 && t.isStringLiteral(n.arguments[0]);
function eachEval(ast: t.File, visit: (p: NodePath<t.CallExpression>, code: string, inner: t.File) => void): void {
  traverseWhere(ast, evalOfString, {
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

/** 外层绑定沿别名链走到底后是脚本顶层的、稳定的函数声明时，返回它的名字 */
function topLevelName(b: Binding | undefined, written: Set<string>): string | null {
  return b && b.scope.path.isProgram() && stableFunction(b, written) ? b.identifier.name : null;
}

/** 绑定是函数，并且只在它自己的函数体里被重新赋值（自替换的解码函数）；名字没被任何 eval 字符串写到 */
function stableFunction(b: Binding, written: Set<string>): boolean {
  if (written.has(b.identifier.name)) return false;
  const node = b.path.node;
  const fn = t.isFunctionDeclaration(node)
    ? node
    : t.isVariableDeclarator(node) && (t.isFunctionExpression(node.init) || t.isArrowFunctionExpression(node.init))
      ? node.init
      : null;
  if (!fn) return false;
  return b.constantViolations.every((v) => !!v.findParent((x) => x.node === fn));
}

/** 字符串里还有 eval 调用或 with：运行时能改写字符串里的任何名字 */
function rewritesOwnScope(inner: t.File): boolean {
  let found = false;
  traverse(inner, {
    CallExpression(q: NodePath<t.CallExpression>) {
      if (t.isIdentifier(q.node.callee, { name: 'eval' }) && !q.scope.getBinding('eval')) { found = true; q.stop(); }
    },
    WithStatement(q: NodePath) { found = true; q.stop(); },
  } as any);
  return found;
}

/** 文件里所有 eval 字符串会写到的外层名字：字符串顶层的 var/function 声明（会泄漏到调用处的作用域），对字符串里没有绑定的名字的赋值 */
function evalWrittenNames(ast: t.File): Set<string> {
  const out = new Set<string>();
  eachEval(ast, (_p, _code, inner) => {
    traverse(inner, {
      Program(q: NodePath<t.Program>) {
        for (const [name, b] of Object.entries(q.scope.bindings)) if (b.kind === 'var' || b.kind === 'hoisted') out.add(name);
      },
      'AssignmentExpression|UpdateExpression'(q: NodePath<t.AssignmentExpression | t.UpdateExpression>) {
        const target = q.isAssignmentExpression() ? (q.node as t.AssignmentExpression).left : (q.node as t.UpdateExpression).argument;
        for (const name of Object.keys(t.getBindingIdentifiers(target as t.Node))) {
          const b = q.scope.getBinding(name);
          if (!b || b.scope.path.isProgram()) out.add(name);
        }
      },
    } as any);
  });
  return out;
}

/** 解码函数读到的外层状态都不会改变：外层绑定从未重新赋值，且每处引用都只是 X[…] / X.y 取值（不赋值、不调用方法、不传出去） */
function readsOnlyFrozenState(b: Binding): boolean {
  const node = b.path.node;
  const fn = t.isFunctionDeclaration(node) ? node : t.isVariableDeclarator(node) ? node.init : null;
  if (!fn || !t.isFunction(fn)) return false;
  const fnPath = t.isFunctionDeclaration(node) ? b.path : b.path.get('init');
  const deps = new Set<Binding>();
  let ok = true;
  (fnPath as NodePath).traverse({
    ReferencedIdentifier(q: NodePath<t.Identifier>) {
      const d = q.scope.getBinding(q.node.name);
      if (!d || d === b) return;
      if (d.path.findParent((x) => x.node === fn) || d.path.node === fn) return; // 函数自己的形参与局部变量
      deps.add(d);
    },
  } as any);
  const readOnly = (r: NodePath): boolean => {
    const m = r.parentPath;
    if (!m?.isMemberExpression() || m.node.object !== r.node) return false;
    const up = m.parentPath;
    if (up?.isAssignmentExpression() && up.node.left === m.node) return false;
    if (up?.isUpdateExpression() || up?.isUnaryExpression({ operator: 'delete' })) return false;
    if (up?.isCallExpression() && up.node.callee === m.node) return false;
    return true;
  };
  for (const d of deps) {
    if (!d.constant || !d.path.isVariableDeclarator()) { ok = false; break; }
    if (!d.referencePaths.every(readOnly)) { ok = false; break; }
  }
  return ok;
}

/** 有可证明私有缓存的解码函数（自替换包装 R = function…）：返回 R 的声明节点 */
function cacheProvenRoots(ast: t.File): Set<t.Node> {
  const out = new Set<t.Node>();
  traverse(ast, {
    Function(fp: NodePath<t.Function>) {
      const a = fp.parentPath;
      if (!a?.isAssignmentExpression({ operator: '=' }) || !t.isIdentifier(a.node.left)) return;
      const root = a.scope.getBinding(a.node.left.name);
      if (!root || out.has(root.path.node)) return;
      try {
        const feats: any = applyPrivateCache(fp, analyzeFunctionFeatures(fp));
        if ((feats.privateCaches ?? []).some((x: any) => x.ok)) out.add(root.path.node);
      } catch { /* 证明不了：不用缓存证据 */ }
    },
  } as any);
  return out;
}

/**
 * 列出 eval 字符串里、指向某个顶层函数的调用（实参全是字面量），供面板在断点时查缓存或交给沙箱。
 * expr 是用顶层名字写的调用表达式。
 */
export function listEvalDecoderCalls(ast: t.File): Array<{ fn: string; args: Literal[]; expr: string }> {
  const out = new Map<string, { fn: string; args: Literal[]; expr: string }>();
  const written = evalWrittenNames(ast);
  eachEval(ast, (p, _code, inner) => {
    if (rewritesOwnScope(inner)) return;
    traverse(inner, {
      CallExpression(q: NodePath<t.CallExpression>) {
        if (!t.isIdentifier(q.node.callee)) return;
        const args = literalArgs(q.node);
        const name = args ? outerNameOf(q) : '';
        if (!args || !name) return;
        const fn = topLevelName(canonical(p.scope.getBinding(name), written), written);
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
  if (!someNode(ast, evalOfString)) return [];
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
  const written = evalWrittenNames(ast);
  const cacheRoots = extra.some((e) => e.source === 'cache') ? cacheProvenRoots(ast) : new Set<t.Node>();

  // ② 全局的直接 eval（字符串字面量实参）
  const out: EvalAnnotation[] = [];
  eachEval(ast, (p, code, inner) => {
    let decoded = 0;
    let kept = 0;
    const by = { verified: 0, cache: 0, sandbox: 0 };
    const dynamic = rewritesOwnScope(inner);
    traverse(inner, {
      CallExpression(q: NodePath<t.CallExpression>) {
        if (!t.isIdentifier(q.node.callee)) return;
        const args = literalArgs(q.node);
        if (!args) return;
        const name = dynamic ? '' : outerNameOf(q);
        if (!name) { kept++; return; }
        const c = canonical(p.scope.getBinding(name), written);
        const outer = c && stableFunction(c, written) ? c : undefined;
        const key = outer && ids.has(outer.path.node) ? ids.get(outer.path.node) + '|' + JSON.stringify(args) : null;
        let v: Literal | undefined;
        if (key && known.has(key) && !conflict.has(key)) { v = known.get(key); by.verified++; }
        else {
          const fn = topLevelName(outer, written);
          const e = fn ? extraByKey.get(fn + '|' + JSON.stringify(args)) : undefined;
          if (e && (e.source !== 'cache' || cacheRoots.has(outer!.path.node) || readsOnlyFrozenState(outer!))) { v = e.value; by[e.source]++; }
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
