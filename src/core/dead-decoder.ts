/**
 * 2026-12-02 用户（DeepSeek 复核 weiling qrcode-custom-comp）：「数组里还有 11 个 parseInt 垃圾串……把 fn(x) 全替换成字面量后，
 * 它们和数组、解密函数、移位 IIFE 可以一起删掉」「不针对这个网站，用通用规则修」。
 *
 * 解码调用全部换成值以后，字符串数组、解码函数和旋转数组的代码只剩它们互相引用。只删能证明删掉不改变其余代码行为的：
 *   - 字符串数组 A：函数声明（函数体里有字符串数组字面量）或 var A = [字符串…]；
 *   - 解码函数 D：与 A 同一作用域的函数声明（或 var D = function …），函数体里用到 A 或别的 D；
 *   - 旋转调用 R（可以没有）：语句、或语句里逗号序列的一项，形如 (function (…) { …push(…shift())… })(A, 字面量)；
 *   - A 与每个 D 的全部引用、赋值都在 A、D、R 自己里面，或只剩从未使用的 const 解码别名链；
 *   - 执行时只碰它们自己：A、D、R 里读到的外部名字只有 A、D 和不改动外部状态的内置函数（parseInt、String、decodeURIComponent……），
 *     没有 this；赋值、自增、delete 的对象只能是函数里自己的变量或 A、D（D.cache = {} 这类）；
 *   - A、D 的名字不出现在剩下代码的任何字符串里（eval / new Function / setTimeout 的字符串代码可能按名字调用它们），
 *     也没有参数不是字符串字面量的 eval / Function（运行时拼出的代码看不到）。
 * 页面执行的仍是原文；右栏只是不再列出这些只为解码服务的代码。A、D 在脚本顶层时是全局属性，
 * 页面上别的脚本若按名字用它们，仍以原文为准（转换报告里写明）。
 */
import * as t from '@babel/types';
import type { NodePath, Binding } from '@babel/traverse';
import type { File } from '@babel/types';
import { traverse } from './transforms/_common.js';
import { freshScopes, traverseWhere } from './quick-walk.js';

/** 读到、调用都不改动外部状态的内置名字（解码与旋转代码里常见）。不含 Object、JSON、window 这类能改写全局的 */
const PURE_GLOBALS = new Set(['parseInt', 'parseFloat', 'String', 'Number', 'Boolean', 'Math', 'Array', 'RegExp', 'isNaN', 'isFinite',
  'decodeURIComponent', 'encodeURIComponent', 'decodeURI', 'encodeURI', 'escape', 'unescape', 'atob', 'btoa', 'undefined', 'NaN', 'Infinity', 'arguments']);

export interface DeadDecoderRemoval {
  /** 删掉的节点（派生 AST 里的起止）与说明 */
  removed: { start: number | null; end: number | null; text: string; what: string }[];
  /** 删掉的名字 */
  names: string[];
  global: boolean;
}

const within = (n: t.Node | null | undefined, outer: t.Node): boolean =>
  !!n && typeof n.start === 'number' && typeof n.end === 'number' && typeof outer.start === 'number' && typeof outer.end === 'number' && n.start >= outer.start && n.end <= outer.end;
const insideAny = (n: t.Node | null | undefined, outers: t.Node[]): boolean => outers.some((o) => within(n, o));

/** 数组字面量里全是字符串（至少两个） */
const stringArray = (n: t.Node | null | undefined): boolean => t.isArrayExpression(n) && n.elements.length >= 2 && n.elements.every((e) => t.isStringLiteral(e));

/** 函数（或 var 函数表达式）声明的绑定 */
function functionNode(b: Binding): t.Function | null {
  if (b.path.isFunctionDeclaration()) return b.path.node;
  if (b.kind === 'var' && b.path.isVariableDeclarator() && (t.isFunctionExpression(b.path.node.init) || t.isArrowFunctionExpression(b.path.node.init))) return b.path.node.init;
  return null;
}

/** 字符串数组 A 的声明节点（函数声明或 var 声明项），不是返回 null */
function arrayHolder(b: Binding): t.Node | null {
  if (b.path.isFunctionDeclaration()) {
    let found = false;
    t.traverseFast(b.path.node.body, (x) => { if (!found && stringArray(x)) found = true; });
    return found ? b.path.node : null;
  }
  if (b.kind === 'var' && b.path.isVariableDeclarator() && stringArray(b.path.node.init)) return b.path.node;
  return null;
}

/** 旋转调用：(function (…) { …push(…shift())… })(A, 字面量…) */
function rotationCallOf(call: NodePath<t.CallExpression>, aName: string): boolean {
  const callee = call.node.callee;
  if (!t.isFunctionExpression(callee)) return false;
  const args = call.node.arguments;
  if (args.length < 1 || !t.isIdentifier(args[0], { name: aName })) return false;
  if (!args.slice(1).every((a) => t.isNumericLiteral(a) || t.isStringLiteral(a) || (t.isUnaryExpression(a, { operator: '-' }) && t.isNumericLiteral(a.argument)))) return false;
  let push = false, shift = false;
  t.traverseFast(callee.body, (x) => {
    if (!t.isCallExpression(x) || !t.isMemberExpression(x.callee)) return;
    const p = x.callee.property;
    const name = t.isIdentifier(p) && !x.callee.computed ? p.name : t.isStringLiteral(p) ? p.value : '';
    if (name === 'push') push = true;
    if (name === 'shift') shift = true;
  });
  return push && shift;
}

/**
 * 一段代码执行时只碰自己：读到的外部名字只有 allowed 里的绑定和 PURE_GLOBALS；没有 this；
 * 赋值、自增、delete 的对象只能是这段代码里自己的变量，或 allowed 里的绑定
 */
function selfContained(root: NodePath, allowed: Set<Binding>): boolean {
  const node = root.node;
  let ok = true;
  const own = (b: Binding | undefined): boolean => !!b && within(b.path.node, node);
  const rootOf = (n: t.Node): t.Identifier | null => {
    let cur: t.Node = n;
    while (t.isMemberExpression(cur) || t.isOptionalMemberExpression(cur)) cur = cur.object;
    return t.isIdentifier(cur) ? cur : null;
  };
  const writableOk = (p: NodePath, target: t.Node): boolean => {
    const id = rootOf(target);
    if (!id) return false;
    const b = p.scope.getBinding(id.name);
    return own(b) || (!!b && allowed.has(b));
  };
  root.traverse({
    ThisExpression(p) { ok = false; p.stop(); },
    Identifier(p) {
      if (!p.isReferencedIdentifier()) return;
      const b = p.scope.getBinding(p.node.name);
      if (b ? own(b) || allowed.has(b) : PURE_GLOBALS.has(p.node.name)) return;
      ok = false;
      p.stop();
    },
    AssignmentExpression(p) { if (!writableOk(p, p.node.left)) { ok = false; p.stop(); } },
    UpdateExpression(p) { if (!writableOk(p, p.node.argument)) { ok = false; p.stop(); } },
    UnaryExpression(p) { if (p.node.operator === 'delete' && !writableOk(p, p.node.argument)) { ok = false; p.stop(); } },
  });
  // 根节点自己是函数声明时，它的名字不算外部
  return ok;
}

/** 剩下的代码里有没有运行时拼出的代码（参数不是字符串字面量的 eval / Function） */
function dynamicCodeOutside(ast: File, skip: t.Node[]): boolean {
  let risk = false;
  traverse(ast as any, {
    WithStatement(p: NodePath) { if (!insideAny(p.node, skip)) risk = true; },
    'Identifier|MemberExpression'(p: NodePath) {
      if (risk || insideAny(p.node, skip)) return;
      let name = '';
      if (p.isIdentifier()) {
        if (!p.isReferencedIdentifier() || p.scope.getBinding(p.node.name)) return;
        name = p.node.name;
      } else if (p.isMemberExpression()) {
        const pr = p.node.property;
        name = t.isIdentifier(pr) && !p.node.computed ? pr.name : t.isStringLiteral(pr) ? pr.value : '';
      }
      if (name !== 'eval' && name !== 'Function') return;
      // 被调用：f(...)、(0, f)(...)、new f(...)
      let callee: NodePath = p;
      if (p.parentPath?.isSequenceExpression() && p.parentPath.node.expressions[p.parentPath.node.expressions.length - 1] === p.node) callee = p.parentPath;
      const call = callee.parentPath;
      if (call && (call.isCallExpression() || call.isNewExpression()) && call.node.callee === callee.node) {
        if (call.node.arguments.every((a) => t.isStringLiteral(a))) return;
      }
      risk = true;
    },
  } as any);
  return risk;
}

/** 名字出现在剩下代码的字符串里 */
function namedInStrings(ast: File, names: string[], skip: t.Node[]): boolean {
  let hit = false;
  t.traverseFast(ast as any, (x: any) => {
    if (hit || insideAny(x, skip)) return;
    const s = t.isStringLiteral(x) ? x.value : t.isTemplateElement(x) ? (x.value.cooked ?? x.value.raw) : null;
    if (s && names.some((n) => s.includes(n))) hit = true;
  });
  return hit;
}

/** const outer = decode; function use() { const inner = outer; … }
 * 只收集最终没人用的链，随解码器一起删。任何一处还有调用、写入、导出等，整组保留。
 * 转发 const 时还要排除暂时性死区：源别名必须是语句列表开头的第一项，且读取写在它后面。
 */
function unusedDecoderAliases(decoder: Binding, inside: t.Node[]): Binding[] | null {
  const queue = [decoder];
  for (const source of queue) {
    for (const ref of source.referencePaths) {
      if (source === decoder && insideAny(ref.node, inside)) continue;
      const d = ref.parentPath;
      if (!d?.isVariableDeclarator() || d.node.init !== ref.node || !t.isIdentifier(d.node.id)) return null;
      const decl = d.parentPath;
      if (!decl.isVariableDeclaration({ kind: 'const' }) || decl.listKey !== 'body') return null;
      const alias = d.scope.getBinding(d.node.id.name);
      if (!alias || alias.path !== d || !alias.constant) return null;
      if (source !== decoder) {
        const stmt = source.path.parentPath!;
        if (source.path.key !== 0 || stmt.key !== 0 || (source.path.node.end ?? Infinity) > (ref.node.start ?? -1)) return null;
      }
      queue.push(alias);
    }
  }
  return queue.slice(1);
}

export function removeDeadDecoders(ast: File): DeadDecoderRemoval[] {
  freshScopes(ast);
  const out: DeadDecoderRemoval[] = [];
  // 候选 A：函数声明或 var 声明的字符串数组
  const arrays: Binding[] = [];
  // 声明它的作用域一定在这个数组外面
  traverseWhere(ast, stringArray, {
    Scope(p: NodePath) {
      for (const b of Object.values((p.scope as any).bindings) as Binding[]) {
        if (b.scope === p.scope && arrayHolder(b) && !arrays.includes(b)) arrays.push(b);
      }
    },
  } as any);
  for (const A of arrays) {
    const holder = arrayHolder(A);
    if (!holder || !A.path.node) continue;
    // 旋转调用
    const rotations: NodePath<t.CallExpression>[] = [];
    for (const r of A.referencePaths) {
      const call = r.parentPath;
      if (call?.isCallExpression() && call.node.arguments[0] === r.node && rotationCallOf(call, A.identifier.name)) {
        const host = call.parentPath;
        const stmt = host?.isExpressionStatement() ? host : host?.isSequenceExpression() && host.parentPath?.isExpressionStatement() ? host.parentPath : null;
        if (stmt) rotations.push(call);
      }
    }
    // 解码函数：同一作用域、用到 A 或别的 D、引用都在 A / D / R 里（反复找到不再增加）
    const Ds: Binding[] = [];
    const aliases: Binding[] = [];
    const nodes = (): t.Node[] => [holder, ...rotations.map((r) => r.node), ...Ds.map((d) => functionNode(d)!).filter(Boolean), ...Ds.map((d) => d.path.node)];
    let grew = true;
    while (grew) {
      grew = false;
      for (const X of Object.values((A.scope as any).bindings) as Binding[]) {
        if (X === A || Ds.includes(X)) continue;
        const fn = functionNode(X);
        if (!fn) continue;
        const declNode = X.path.node;
        const usesMachinery = [A, ...Ds].some((m) => m.referencePaths.some((r) => within(r.node, declNode)));
        if (!usesMachinery) continue;
        const inside = [...nodes(), declNode];
        if (!X.constantViolations.every((v) => insideAny(v.node, inside))) continue;
        const unused = unusedDecoderAliases(X, inside);
        if (!unused) continue;
        aliases.push(...unused);
        Ds.push(X);
        grew = true;
      }
    }
    if (Ds.length === 0) continue;
    const all = nodes();
    if (!A.referencePaths.every((r) => insideAny(r.node, all)) || !A.constantViolations.every((v) => insideAny(v.node, all))) continue;
    const allowed = new Set<Binding>([A, ...Ds]);
    const holderPath = A.path;
    if (!selfContained(holderPath, allowed)) continue;
    if (!Ds.every((d) => selfContained(d.path, allowed))) continue;
    if (!rotations.every((r) => selfContained(r, allowed))) continue;
    const names = [A, ...Ds, ...aliases].map((b) => b.identifier.name);
    if (namedInStrings(ast, names, all)) continue;
    if (dynamicCodeOutside(ast, all)) continue;
    const global = A.scope.path.isProgram();
    const rec: DeadDecoderRemoval = { removed: [], names, global };
    const note = (n: t.Node, what: string): void => { rec.removed.push({ start: n.start ?? null, end: n.end ?? null, text: what, what }); };
    for (const alias of aliases.reverse()) {
      note(alias.path.node, '（删除：解码别名 ' + alias.identifier.name + ' 已没有调用）');
      alias.path.remove();
    }
    for (const r of rotations) {
      note(r.node, '（删除：旋转字符串数组 ' + A.identifier.name + ' 的代码，只改动这个数组）');
      const host = r.parentPath!;
      if (host.isSequenceExpression() && host.node.expressions.length > 1) r.remove();
      else (host.isExpressionStatement() ? host : r).remove();
    }
    for (const d of Ds) {
      note(d.path.node, '（删除：解码函数 ' + d.identifier.name + '，解码调用都已换成值，别处没有引用）');
      d.path.remove();
    }
    note(holder, '（删除：字符串数组 ' + A.identifier.name + '，只有解码函数和旋转代码用它）');
    holderPath.remove();
    out.push(rec);
  }
  return out;
}

/** 浏览器里本来就有的全局属性：给它们赋值是有意为之（导航、事件处理），不算隐式全局 */
const WINDOW_PROPS = new Set(['location', 'name', 'status', 'defaultStatus', 'opener', 'length', 'origin', 'closed', 'top', 'parent', 'self', 'frames', 'document', 'history', 'navigator']);

/** 解码尚未完成时，赋值前的逗号项还在。只有旋转函数、表和它的直接调用者都不访问业务代码，
 * 才能排除这一步提前调用后面提升的函数声明（函数可能读到赋值之前的全局对象）。 */
function followsIsolatedRotation(p: NodePath<t.AssignmentExpression>): boolean {
  const seq = p.parentPath;
  if (!seq.isSequenceExpression() || seq.node.expressions.length !== 2 || seq.node.expressions[1] !== p.node ||
      !seq.parentPath.isExpressionStatement() || !seq.parentPath.parentPath.isProgram()) return false;
  const [call] = seq.get('expressions');
  if (!call.isCallExpression()) return false;
  const arg = call.node.arguments[0];
  if (!t.isIdentifier(arg) || !rotationCallOf(call, arg.name)) return false;
  const table = call.scope.getBinding(arg.name);
  if (!table?.path.isFunctionDeclaration() || !arrayHolder(table)) return false;
  const allowed = new Set([table]);
  for (const ref of table.referencePaths) {
    const fn = ref.getFunctionParent();
    if (!fn?.isFunctionDeclaration() || !fn.node.id || !fn.parentPath.isProgram()) continue;
    const binding = table.scope.getBinding(fn.node.id.name);
    if (binding?.path === fn) allowed.add(binding);
  }
  const group = [...allowed];
  const inside = [call.node, ...group.map((b) => b.path.node)];
  return selfContained(call, allowed) && group.every((b) =>
    b.constantViolations.every((v) => insideAny(v.node, inside)) && selfContained(b.path, allowed));
}

export interface ImplicitGlobalAssignment {
  name: string;
  id: t.Identifier;
  afterRotation: boolean;
}

/**
 * 隐式全局（DeepSeek 复核 weiling：weilingURL = … 没有 var）：给本脚本里哪里都没声明的名字赋值，会写到全局对象上，严格模式下会报错。
 * 不能替它补上声明（补了以后「weilingURL in window」在赋值前就为真，别的脚本用 let 声明的同名全局也不再被赋值），只在第一次赋值的那一行末尾说明。
 * 返回每个名字第一次赋值的标识符节点（调用方加行尾注释）
 */
export function implicitGlobalAssignments(ast: File): ImplicitGlobalAssignment[] {
  freshScopes(ast);
  const seen = new Set<string>();
  const out: ImplicitGlobalAssignment[] = [];
  const plain = (n: t.AssignmentExpression): boolean => n.operator === '=' && t.isIdentifier(n.left) && !/^on[a-z]+$/.test(n.left.name) && !WINDOW_PROPS.has(n.left.name);
  traverseWhere(ast, (n) => n.type === 'AssignmentExpression' && plain(n), {
    AssignmentExpression(p: NodePath<t.AssignmentExpression>) {
      const left = p.node.left;
      if (!plain(p.node) || !t.isIdentifier(left)) return;
      const name = left.name;
      if (seen.has(name) || p.scope.getBinding(name)) return;
      seen.add(name);
      out.push({ name, id: left, afterRotation: t.isObjectExpression(p.node.right) && followsIsolatedRotation(p) });
    },
  } as any);
  return out;
}
