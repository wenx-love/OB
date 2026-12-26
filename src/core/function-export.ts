/**
 * 2026-12-02 路线第 4 项（docs/ROADMAP.md）：导出可运行的函数，用断点读到的输入输出核对。
 *
 * 在右栏（还原后代码）里选一个函数：切出它和它依赖的代码，做成能单独运行的文件。依赖分三类：
 *   - 代码：外层的函数声明、只赋值一次的变量（对象字面量只留用到的成员）——切进文件；
 *   - 页面里的值：外层函数的参数、会被改写的变量、页面全局变量——断点时在页面里读（只收能写成 JSON 的），写进文件；
 *   - 页面环境：读不成 JSON 的全局（document、navigator、页面加载的加密库……）——列出来，不假装能跑。
 * 核对：同一组输入，页面里（只读调用）算出的结果与导出的代码在沙箱里算出的结果相同，才算通过。
 *
 * Skill：references/environment-patch-playbook.md（先分层，再缩小要补的环境）；references/verification-gates.md
 * 与 references/minimal-verifiable-facts-playbook.md（推出来的代码在固定输入上复现出真实结果之前都只是假设）。
 */
import * as t from '@babel/types';
import type { NodePath, Binding } from '@babel/traverse';
import { parseCode } from './parser.js';
import { traverse, generate } from './transforms/_common.js';
import { SANDBOX_SAFE_GLOBALS, instrumentLoops } from './sandbox-decode.js';

export type ExportForm = 'declaration' | 'variable' | 'assignment' | 'method';

export interface ExportTarget {
  /** 显示用的名字（sign、api.encrypt） */
  label: string;
  /** 导出文件里调用它的写法 */
  callee: string;
  /** 调用时的 this（方法里用到 this 时是它所在的对象），否则 null */
  thisArg: string | null;
  form: ExportForm;
  /** form 为 method 时的属性名 */
  methodKey?: string;
  /** 函数在还原后代码里的范围 */
  start: number;
  end: number;
  /** async 函数：返回的是 Promise，要等它完成 */
  async?: true;
}

export interface ExportExternal {
  /** 导出文件里用的名字（右栏里的名字；全局与页面同名） */
  name: string;
  /** closure：外层函数的参数、会被改写的变量；global：页面全局 */
  kind: 'closure' | 'global';
  /** 声明在还原后代码里的位置（全局为 -1）：面板据此对回原文，找到它在页面里的原名 */
  declStart: number;
  /** 代码里怎么用它：成员路径（document.cookie、CryptoJS.AES.encrypt），最多 8 个 */
  uses: string[];
}

export interface ExportPlan {
  ok: true;
  target: ExportTarget;
  /** 依赖与函数本身生成的代码，按还原后代码里的先后 */
  pieces: { name: string; code: string; start: number }[];
  externals: ExportExternal[];
  /** 原文在严格模式下 */
  strict: boolean;
  /** 不同作用域里的同名依赖放到同一层时改的名字 */
  renamed: { from: string; to: string }[];
  /** 已经认出是用户本地有的库的名字（externals 里的） */
  libs?: { name: string; lib: 'crypto-js' | 'jsencrypt' | 'sm-crypto'; /** sm-crypto 里的哪一个（sm2） */ member?: string }[];
}

export interface ExportReject {
  ok: false;
  message: string;
}

/** 断点时读到的一组输入与页面里用它算出的结果（都是 JSON 文本） */
export interface ExportCase {
  args: string;
  expected?: string;
  /** expected 没能核对出是断点时这一次调用的 */
  doubt?: boolean;
}

type FnPath = NodePath<t.Function>;

/**
 * 导出后在 Node 里也有的标准内置对象：不算页面环境。window、document、navigator、location、crypto（随机数）这些仍算。
 * 沙箱核对时它们来自沙箱自己（与页面同一个 V8），结果不同会如实显示为不一致
 */
export const EXPORT_BUILTINS = new Set([
  ...SANDBOX_SAFE_GLOBALS,
  'Date', 'Map', 'Set', 'WeakMap', 'WeakSet', 'Symbol', 'Promise', 'Proxy', 'Reflect', 'BigInt', 'Function',
  'EvalError', 'ReferenceError', 'URIError', 'AggregateError',
  'Int8Array', 'Uint8ClampedArray', 'Int16Array', 'Uint16Array', 'Int32Array', 'Uint32Array', 'Float32Array', 'Float64Array', 'BigInt64Array', 'BigUint64Array', 'DataView',
  'TextEncoder', 'TextDecoder', 'URL', 'URLSearchParams', 'console', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'queueMicrotask', 'structuredClone',
]);

const inside = (n: t.Node, outer: t.Node): boolean =>
  typeof n.start === 'number' && typeof n.end === 'number' && typeof outer.start === 'number' && typeof outer.end === 'number' && n.start >= outer.start && n.end <= outer.end;

/** 写死的条件的真假（true、!1、"a" === "b"）；看不出的 null */
function fixedTest(n: t.Node | null | undefined): boolean | null {
  if (t.isBooleanLiteral(n)) return n.value;
  if (t.isUnaryExpression(n, { operator: '!' }) && t.isNumericLiteral(n.argument)) return !n.argument.value;
  if (t.isBinaryExpression(n) && /^[!=]==?$/.test(n.operator) && ((t.isStringLiteral(n.left) && t.isStringLiteral(n.right)) || (t.isNumericLiteral(n.left) && t.isNumericLiteral(n.right)))) return (n.left.value === n.right.value) === (n.operator[0] === '=');
  return null;
}
/**
 * 2026-12-24 mashangpa 第 8 题的 OOOoOo：混淆器塞的死代码（if (false) { … new _0x4fb763(…) }）里用到页面上根本没有的名字，
 * 原来算「还缺页面里的 _0x4fb763」，能跑的代码也说不能单独运行、没有核对。写死的条件走不到的那一段不执行，里面用到的不算依赖
 */
export function neverRuns(p: NodePath): boolean {
  const up = p.parent;
  if (t.isIfStatement(up) || t.isConditionalExpression(up)) return p.key !== 'test' && fixedTest(up.test) === (p.key === 'alternate');
  return t.isLogicalExpression(up) && p.key === 'right' && up.operator !== '??' && fixedTest(up.left) === (up.operator === '||');
}
/** 函数里属于它自己的 this（不算嵌套的普通函数里的；箭头函数里的算） */
function ownThis(fn: FnPath): NodePath<t.ThisExpression>[] {
  const out: NodePath<t.ThisExpression>[] = [];
  fn.traverse({
    ThisExpression(p: NodePath<t.ThisExpression>) { out.push(p); },
    enter(p: NodePath) { if (neverRuns(p)) p.skip(); },
    Function(p: NodePath<t.Function>) { if (!p.isArrowFunctionExpression()) p.skip(); },
  } as any);
  return out;
}

function propKey(p: t.ObjectProperty | t.ObjectMethod): string | null {
  if (p.computed) return t.isStringLiteral(p.key) ? p.key.value : null;
  if (t.isIdentifier(p.key)) return p.key.name;
  if (t.isStringLiteral(p.key)) return p.key.value;
  if (t.isNumericLiteral(p.key)) return String(p.key.value);
  return null;
}

/** obj.key、obj["key"] 的 key；不是静态成员读时 null */
function staticMember(ref: NodePath): string | null {
  const m = ref.parentPath;
  if (!m || !m.isMemberExpression() || m.node.object !== ref.node) return null;
  if (!m.node.computed && t.isIdentifier(m.node.property)) return m.node.property.name;
  if (m.node.computed && t.isStringLiteral(m.node.property)) return m.node.property.value;
  return null;
}

/** 选中位置所在、能按名字调用的最内层函数，以及它的定义方式 */
/** as：at 所在的那个函数自己没有名字时（工厂函数返回的），就用这个名字切它，不往外找。given：名字是这样来的 */
function findTarget(ast: t.File, at: number, as?: string): { fn: FnPath; form: ExportForm; name: string; owner?: NodePath<t.VariableDeclarator>; key?: string; given?: true } | ExportReject {
  const hits: FnPath[] = [];
  traverse(ast, {
    Function(p: FnPath) {
      const n = p.node;
      if (typeof n.start === 'number' && typeof n.end === 'number' && at >= n.start && at <= n.end) hits.push(p);
    },
  } as any);
  if (hits.length === 0) return { ok: false, message: '选中的位置不在任何函数里：在要导出的函数里面点右键' };
  for (let i = hits.length - 1; i >= 0; i--) {
    const fn = hits[i];
    const parent = fn.parentPath;
    if (fn.isFunctionDeclaration() && fn.node.id) return { fn, form: 'declaration', name: fn.node.id.name };
    if (parent?.isVariableDeclarator() && t.isIdentifier(parent.node.id) && parent.node.init === fn.node) return { fn, form: 'variable', name: parent.node.id.name };
    if (parent?.isAssignmentExpression() && parent.node.right === fn.node && t.isIdentifier(parent.node.left)) return { fn, form: 'assignment', name: parent.node.left.name };
    // 有名字的函数表达式（return function calc () {…}）：导出成 var calc = function calc () {…}
    if (fn.isFunctionExpression() && fn.node.id && !parent?.isObjectProperty()) return { fn, form: 'variable', name: fn.node.id.name };
    const prop = fn.isObjectMethod() ? fn : parent?.isObjectProperty() && parent.node.value === fn.node ? parent : null;
    if (prop) {
      const key = propKey(prop.node as t.ObjectProperty | t.ObjectMethod);
      if (key === null || !t.isValidIdentifier(key)) continue;
      const obj = prop.parentPath;
      const decl = obj?.parentPath;
      const owner = obj?.isObjectExpression() && decl?.isVariableDeclarator() && t.isIdentifier(decl.node.id) && decl.node.init === obj.node ? (decl as NodePath<t.VariableDeclarator>) : undefined;
      return { fn, form: 'method', name: key, owner, key };
    }
    if (parent?.isAssignmentExpression() && parent.node.right === fn.node && t.isMemberExpression(parent.node.left)) {
      const key = !parent.node.left.computed && t.isIdentifier(parent.node.left.property) ? parent.node.left.property.name : t.isStringLiteral(parent.node.left.property) ? parent.node.left.property.value : null;
      if (key && t.isValidIdentifier(key)) return { fn, form: 'method', name: key, key };
    }
    if (as && (fn.isFunctionExpression() || fn.isArrowFunctionExpression())) {
      // 它里面用到了同名的页面全局：换一个，不能盖住
      let clash = false;
      fn.traverse({ ReferencedIdentifier(p: NodePath<t.Identifier>) { if (p.node.name === as && !p.scope.getBinding(as)) clash = true; } } as any);
      return { fn, form: 'variable', name: clash ? as + '_' : as, given: true };
    }
  }
  return { ok: false, message: '选中位置所在的函数都没有名字（例如回调），导出后没法按名字调用：在有名字的函数（声明、赋给变量或对象成员的函数）里点右键' };
}

export function isStrictAt(p: NodePath, ast: t.File): boolean {
  if (ast.program.sourceType === 'module') return true;
  if ((ast.program.directives ?? []).some((d) => d.value.value === 'use strict')) return true;
  return !!p.findParent((q) => q.isFunction() && t.isBlockStatement((q.node as t.Function).body) && (((q.node as t.Function).body as t.BlockStatement).directives ?? []).some((d) => d.value.value === 'use strict'));
}

/** 一段要切进文件的代码 */
type Piece =
  | { kind: 'decl'; binding: Binding; path: NodePath<t.FunctionDeclaration | t.ClassDeclaration> }
  /** value：初始值里真正给出值的那一段（逗号表达式取最后一项） */
  | { kind: 'var'; binding: Binding; path: NodePath<t.VariableDeclarator>; value: NodePath }
  | { kind: 'object'; binding: Binding; path: NodePath<t.VariableDeclarator>; keys: Set<string>; whole: boolean }
  | { kind: 'target'; path: FnPath };

const MAX_PIECES = 400;

/**
 * 切出 at 所在的函数与它的依赖（code 是右栏的还原后代码）。不碰页面：页面里的值、输入输出由面板在断点时读，再交给 buildExportFile / buildExportCheck
 */
export function planFunctionExport(code: string, at: number, as?: string): ExportPlan | ExportReject {
  let ast: t.File;
  try { ast = parseCode(code) as t.File; } catch (e: any) { return { ok: false, message: '还原后的代码解析失败：' + String(e?.message ?? e) }; }
  const found = findTarget(ast, at, as);
  if ('ok' in found) return found;
  const { fn, form } = found;
  const usesThis = ownThis(fn).length > 0 && !fn.isArrowFunctionExpression();
  // 声明、赋给变量、赋给名字的函数：这个名字的绑定就是导出的函数本身
  const targetBinding = form === 'method' || found.given ? undefined : (fn.parentPath?.scope ?? fn.scope).getBinding(found.name);

  const pieces = new Map<t.Node, Piece>();
  const externals = new Map<Binding | string, ExportExternal>();
  const queue: NodePath[] = [];
  const objectOf = new Map<Binding, Extract<Piece, { kind: 'object' }>>();

  const addExternal = (key: Binding | string, name: string, kind: 'closure' | 'global', declStart: number, ref: NodePath): void => {
    let ex = externals.get(key);
    if (!ex) { ex = { name, kind, declStart, uses: [] }; externals.set(key, ex); }
    // 成员路径：document.cookie、CryptoJS.AES.encrypt
    let path = name;
    let q: NodePath = ref;
    for (let i = 0; i < 3; i++) {
      const m = q.parentPath;
      if (!m || !m.isMemberExpression() || m.node.object !== q.node) break;
      const k = !m.node.computed && t.isIdentifier(m.node.property) ? m.node.property.name : t.isStringLiteral(m.node.property) ? m.node.property.value : null;
      if (k === null) break;
      path += '.' + k;
      q = m;
    }
    if (!ex.uses.includes(path) && ex.uses.length < 8) ex.uses.push(path);
  };

  /** 对象依赖：只切用到的成员（obj.key 与成员方法里的 this.key）；有别的用法时整个对象 */
  const addObjectKey = (o: Extract<Piece, { kind: 'object' }>, key: string | null): void => {
    const props = (o.path.node.init as t.ObjectExpression).properties;
    if (key === null) {
      if (o.whole) return;
      o.whole = true;
      for (const p of (o.path.get('init') as unknown as NodePath<t.ObjectExpression>).get('properties')) queue.push(p);
      return;
    }
    if (o.whole || o.keys.has(key)) return;
    const idx = props.findIndex((p) => !t.isSpreadElement(p) && propKey(p as t.ObjectProperty) === key);
    // 没有这个成员（后来才加的、或在原型上）：整个对象
    if (idx < 0) { addObjectKey(o, null); return; }
    o.keys.add(key);
    queue.push((o.path.get('init') as unknown as NodePath<t.ObjectExpression>).get('properties')[idx]);
  };

  const useBinding = (b: Binding, ref: NodePath): void => {
    const bp = b.path;
    if (pieces.has(bp.node)) {
      const o = objectOf.get(b);
      if (o) addObjectKey(o, staticMember(ref));
      return;
    }
    if (b.kind === 'hoisted' && (bp.isFunctionDeclaration())) {
      pieces.set(bp.node, { kind: 'decl', binding: b, path: bp as NodePath<t.FunctionDeclaration> });
      queue.push(bp);
      return;
    }
    if (bp.isClassDeclaration() && b.constantViolations.length === 0) {
      pieces.set(bp.node, { kind: 'decl', binding: b, path: bp as NodePath<t.ClassDeclaration> });
      queue.push(bp);
      return;
    }
    const decl = bp.isVariableDeclarator() ? (bp as NodePath<t.VariableDeclarator>) : null;
    const loopHead = decl && decl.parentPath?.parentPath && (decl.parentPath.parentPath.isForInStatement() || decl.parentPath.parentPath.isForOfStatement() || (decl.parentPath.parentPath.isForStatement() && decl.parentPath.parentPath.node.init === decl.parentPath.node));
    if (decl && t.isIdentifier(decl.node.id) && decl.node.init && b.constantViolations.length === 0 && !loopHead) {
      if (t.isObjectExpression(decl.node.init)) {
        const o: Extract<Piece, { kind: 'object' }> = { kind: 'object', binding: b, path: decl, keys: new Set(), whole: false };
        pieces.set(bp.node, o);
        objectOf.set(b, o);
        addObjectKey(o, staticMember(ref));
        return;
      }
      // 2026-12-05 ccprec：压缩后的 var _ = (w.clientType, n("219c"), n("13d5"), [99, 124, …])——逗号前面的是压缩时并进来的语句
      // （只为副作用执行，这里是 webpack 加载别的模块、读一个 getter），值是最后一项。导出只切声明、不切顶层语句，这几句同样不切：
      // 原来连它们一起切进来，沙箱里没有 n（webpack 的加载函数），解密函数一行都跑不起来
      const init = decl.get('init') as unknown as NodePath;
      const value = init.isSequenceExpression() ? (init.get('expressions') as unknown as NodePath[]).slice(-1)[0] : init;
      pieces.set(bp.node, { kind: 'var', binding: b, path: decl, value });
      queue.push(value);
      return;
    }
    // 外层函数的参数、会被改写的变量、catch 的错误……：用页面断点时的值
    addExternal(b, b.identifier.name, 'closure', b.identifier.start ?? -1, ref);
  };

  /** root 里引用到的、在 root 外面声明的名字 */
  const scan = (root: NodePath): void => {
    const visit = (p: NodePath, name: string): void => {
      if (name === 'arguments' && p.getFunctionParent() && !p.getFunctionParent()!.isArrowFunctionExpression()) return;
      if (name === 'undefined' && !p.scope.getBinding(name)) return;
      const b = p.scope.getBinding(name);
      if (!b) {
        if (EXPORT_BUILTINS.has(name)) return;
        // 赋给全局名字的导出函数（sign = function () {…} 没有声明）递归调用自己
        if (name === found.name && form === 'assignment') return;
        addExternal(name, name, 'global', -1, p);
        return;
      }
      if (inside(b.path.node, root.node) || b.path.node === root.node) return;
      // 导出的函数本身（递归调用自己）
      if (b === targetBinding || b.path.node === fn.node || (b.path.isVariableDeclarator() && (b.path.node as t.VariableDeclarator).init === fn.node)) return;
      useBinding(b, p);
    };
    if (root.isIdentifier()) { visit(root, root.node.name); return; }
    root.traverse({
      enter(p: NodePath) { if (neverRuns(p)) p.skip(); },
      ReferencedIdentifier(p: NodePath<t.Identifier>) { if (p.isIdentifier()) visit(p, p.node.name); },
      AssignmentExpression(p: NodePath<t.AssignmentExpression>) { if (t.isIdentifier(p.node.left)) visit(p.get('left') as unknown as NodePath, p.node.left.name); },
      UpdateExpression(p: NodePath<t.UpdateExpression>) { if (t.isIdentifier(p.node.argument)) visit(p.get('argument') as unknown as NodePath, p.node.argument.name); },
    } as any);
    // 对象成员方法里的 this.key：同一个对象的别的成员
    const prop = root.isObjectProperty() || root.isObjectMethod() ? root : null;
    const fnNode = prop ? (prop.isObjectMethod() ? prop : prop.get('value')) : null;
    if (prop && fnNode && fnNode.isFunction() && !fnNode.isArrowFunctionExpression()) {
      const decl = prop.parentPath?.parentPath;
      const o = decl ? [...objectOf.values()].find((x) => x.path.node === decl.node) : undefined;
      if (o) for (const th of ownThis(fnNode as FnPath)) addObjectKey(o, staticMember(th));
    }
  };

  // 函数本身
  let thisArg: string | null = null;
  let callee = found.name;
  if (form === 'method' && usesThis) {
    const owner = found.owner;
    if (!owner) return { ok: false, message: '方法 ' + found.name + ' 里用到了 this，但它所在的对象不是一个变量（例如直接写在调用参数里），导出后没法还原 this' };
    const b = owner.scope.getBinding((owner.node.id as t.Identifier).name);
    if (!b || b.path.node !== owner.node || b.constantViolations.length > 0) return { ok: false, message: '方法 ' + found.name + ' 里用到了 this，它所在的对象会被重新赋值，导出后没法还原 this' };
    const o: Extract<Piece, { kind: 'object' }> = { kind: 'object', binding: b, path: owner, keys: new Set(), whole: false };
    pieces.set(owner.node, o);
    objectOf.set(b, o);
    addObjectKey(o, found.key!);
    thisArg = b.identifier.name;
    callee = thisArg + '.' + found.key;
  } else {
    pieces.set(fn.node, { kind: 'target', path: fn });
    queue.push(fn);
  }

  while (queue.length > 0) {
    if (pieces.size > MAX_PIECES) return { ok: false, message: '依赖的代码超过 ' + MAX_PIECES + ' 段，太大了，不适合单独导出（可以选更小的函数）' };
    scan(queue.shift()!);
  }

  // 放到同一层后撞名的：后出现的改名（导出的函数、页面全局不改）
  const used = new Set<string>();
  traverse(ast, { Identifier(p: NodePath<t.Identifier>) { used.add(p.node.name); } } as any);
  const taken = new Map<string, Binding | 'global' | 'target'>();
  for (const ex of externals.values()) if (ex.kind === 'global') taken.set(ex.name, 'global');
  if (thisArg === null) taken.set(found.name, 'target');
  const renamed: { from: string; to: string }[] = [];
  const fresh = (base: string): string => { let i = 2; while (used.has(base + i) || taken.has(base + i)) i++; used.add(base + i); return base + i; };
  const owned: Array<{ binding: Binding; start: number }> = [];
  for (const pc of pieces.values()) if (pc.kind !== 'target') owned.push({ binding: pc.binding, start: pc.binding.identifier.start ?? 0 });
  for (const [key, ex] of externals) if (ex.kind === 'closure') owned.push({ binding: key as Binding, start: ex.declStart });
  owned.sort((a, b) => a.start - b.start);
  for (const o of owned) {
    const name = o.binding.identifier.name;
    const prev = taken.get(name);
    if (prev === undefined || prev === o.binding) { taken.set(name, o.binding); continue; }
    const to = fresh(name);
    o.binding.scope.rename(name, to);
    taken.set(to, o.binding);
    renamed.push({ from: name, to });
    const ex = externals.get(o.binding);
    if (ex) ex.name = to;
    if (thisArg === name) { thisArg = to; callee = to + '.' + found.key; }
  }

  const gen = (n: t.Node): string => generate(n as any, { comments: true, jsescOption: { minimal: true } } as any).code;
  const out: { name: string; code: string; start: number }[] = [];
  for (const pc of pieces.values()) {
    if (pc.kind === 'decl') out.push({ name: (pc.path.node.id as t.Identifier).name, code: gen(pc.path.node), start: pc.path.node.start ?? 0 });
    else if (pc.kind === 'var') {
      const kind = (pc.path.parentPath.node as t.VariableDeclaration).kind;
      const node = pc.value.node === pc.path.node.init ? pc.path.node : t.variableDeclarator(pc.path.node.id, pc.value.node as t.Expression);
      out.push({ name: (pc.path.node.id as t.Identifier).name, code: gen(t.variableDeclaration(kind, [node])), start: pc.path.node.start ?? 0 });
    } else if (pc.kind === 'object') {
      const init = pc.path.node.init as t.ObjectExpression;
      const props = pc.whole ? init.properties : init.properties.filter((p) => !t.isSpreadElement(p) && pc.keys.has(propKey(p as t.ObjectProperty) ?? '\u0000'));
      const kind = (pc.path.parentPath.node as t.VariableDeclaration).kind;
      out.push({ name: (pc.path.node.id as t.Identifier).name, code: gen(t.variableDeclaration(kind, [t.variableDeclarator(pc.path.node.id, t.objectExpression(props))])), start: pc.path.node.start ?? 0 });
    } else {
      const n = pc.path.node;
      if (t.isFunctionDeclaration(n)) out.push({ name: found.name, code: gen(n), start: n.start ?? 0 });
      else {
        const expr = t.isObjectMethod(n) ? t.functionExpression(null, n.params as any, n.body, n.generator, n.async) : (n as t.Expression);
        out.push({ name: found.name, code: gen(t.variableDeclaration('var', [t.variableDeclarator(t.identifier(found.name), expr)])), start: n.start ?? 0 });
      }
    }
  }
  out.sort((a, b) => a.start - b.start);
  return {
    ok: true,
    target: { label: form === 'method' && thisArg ? callee : found.name, callee, thisArg, form, ...(found.key ? { methodKey: found.key } : {}), start: fn.node.start ?? 0, end: fn.node.end ?? 0, ...(fn.node.async ? { async: true as const } : {}) },
    pieces: out,
    externals: [...externals.values()].sort((a, b) => (a.kind === b.kind ? a.name.localeCompare(b.name) : a.kind === 'closure' ? -1 : 1)),
    strict: isStrictAt(fn, ast),
    renamed,
  };
}

/** 页面里读到的值（JSON 文本；带字节的写成 new Uint8Array([…])，见 valueCode），键是导出文件里的名字 */
export type ExportValues = Record<string, string>;

/** pageJsonExpression 把类型化数组、ArrayBuffer 写成 { "\u0000ob-bytes": 类型名, v: [各个元素] } */
export const BYTES_KEY = '\u0000ob-bytes';
const TYPED_NAMES = ['ArrayBuffer', 'Uint8Array', 'Uint8ClampedArray', 'Int8Array', 'Uint16Array', 'Int16Array', 'Uint32Array', 'Int32Array', 'Float32Array', 'Float64Array'];

/**
 * 页面里读到的值写成导出文件里的 JS：字节写回 new Uint8Array([…])（ArrayBuffer 写成 new Uint8Array([…]).buffer），别的原样是 JSON。
 * 2026-12-05 ccprec：解密函数用到模块里的三个 Uint8Array（页面加载时算好的密钥材料），原来读不成 JSON，导出的代码缺这三个值跑不起来
 */
export function valueCode(json: string): string {
  if (json.indexOf('\\u0000ob-bytes') < 0) return json;
  const toCode = (v: unknown): string => {
    if (Array.isArray(v)) return '[' + v.map(toCode).join(',') + ']';
    if (v && typeof v === 'object') {
      const o = v as Record<string, unknown>;
      const tn = o[BYTES_KEY];
      if (typeof tn === 'string' && TYPED_NAMES.includes(tn) && Array.isArray(o.v)) {
        const arr = '[' + (o.v as unknown[]).map((x) => (typeof x === 'number' ? String(x) : 'NaN')).join(',') + ']';
        return tn === 'ArrayBuffer' ? 'new Uint8Array(' + arr + ').buffer' : 'new ' + tn + '(' + arr + ')';
      }
      return '{' + Object.entries(o).map(([k, x]) => JSON.stringify(k) + ':' + toCode(x)).join(',') + '}';
    }
    return JSON.stringify(v) ?? 'undefined';
  };
  try { return toCode(JSON.parse(json)); } catch { return json; }
}

/** 沙箱、页面里算出的结果是字节（pageJsonExpression / buildExportCheck 写成的 BYTES_KEY 对象）时取出这些字节；不是时 null */
export function bytesOfResult(json: string): Uint8Array | null {
  if (json.indexOf('\\u0000ob-bytes') < 0) return null;
  try {
    const o = JSON.parse(json);
    if (!o || typeof o !== 'object' || !/^(ArrayBuffer|Uint8Array|Uint8ClampedArray|Int8Array)$/.test(String(o[BYTES_KEY])) || !Array.isArray(o.v)) return null;
    return Uint8Array.from(o.v as number[], (x) => x & 0xff);
  } catch { return null; }
}

/** 没有读到值的外部名字：文件里列为「缺的页面环境」 */
export function missingExternals(plan: ExportPlan, values: ExportValues): ExportExternal[] {
  return plan.externals.filter((x) => !(x.name in values));
}

/** 文件名：函数名.js */
export function exportFileName(plan: ExportPlan): string {
  return plan.target.label.replace(/[^\w$.-]+/g, '_') + '.js';
}

/** 调用导出的函数（2026-12-25 用户：「所有函数通用：不需要用apply写法」）。要绑 this 的，callee 就写在它的对象上（api.make） */
export const callWith = (plan: ExportPlan, args: string): string => plan.target.callee + '(' + args + ')';

const CASES_VAR = '__obRecoverCases';

/**
 * 导出文件：页面里的值、依赖、函数，再加断点时的输入与页面算出的结果；在 Node 里直接运行（node 文件名.js）会逐组核对并打印 PASS / FAIL
 */
export function buildExportFile(plan: ExportPlan, values: ExportValues, cases: ExportCase[], origin: string): string {
  const L: string[] = [];
  const missing = missingExternals(plan, values);
  L.push('// OB-Recover 导出：' + plan.target.label);
  if (origin) L.push('// 来源：' + origin);
  if (plan.renamed.length) L.push('// 不同作用域里的同名变量放到同一层时改了名：' + plan.renamed.map((r) => r.from + ' → ' + r.to).join('、'));
  if (missing.length) {
    L.push('// 还不能单独运行：缺页面环境 ' + missing.map((m) => (m.uses.length && m.uses[0] !== m.name ? m.name + '（' + m.uses.join('、') + '）' : m.name)).join('、') + '。');
    L.push('// 在 Node 里要先补上这些（或换成同功能的库），否则运行会报错。');
  }
  const withCases = cases.filter((c) => c.expected !== undefined);
  if (withCases.length) L.push('// 直接运行（node ' + exportFileName(plan) + '）会用断点时读到的 ' + withCases.length + ' 组输入核对，结果与页面一致时打印 PASS。');
  else if (cases.length) L.push('// 断点时读到了输入，但没能在页面里算出结果（见文件末尾），运行时只打印导出的代码算出的值。');
  else L.push('// 没有断点时的输入：在这个函数里下断点，停下后再导出，插件会读输入、在页面里算出结果写进来。');
  if (plan.strict) L.push("'use strict';");
  L.push('');
  const vals = plan.externals.filter((x) => x.name in values);
  if (vals.length) {
    for (const x of vals) L.push('var ' + x.name + ' = ' + valueCode(values[x.name]) + '; // 断点时页面里的值' + (x.kind === 'global' ? '（页面全局）' : ''));
    L.push('');
  }
  for (const p of plan.pieces) { L.push(p.code); L.push(''); }
  L.push('// 断点时读到的输入，以及页面里用同样的输入算出的结果');
  L.push('var ' + CASES_VAR + ' = [');
  for (const c of cases) L.push('  { args: ' + valueCode(c.args) + (c.expected !== undefined ? ', expected: ' + valueCode(c.expected) : '') + ' },');
  L.push('];');
  L.push('');
  L.push("if (typeof module !== 'undefined') module.exports = { " + JSON.stringify(plan.target.methodKey ?? plan.target.callee) + ': ' + plan.target.callee + ' };');
  L.push("if (typeof require !== 'undefined' && typeof module !== 'undefined' && require.main === module) {");
  L.push('  var failed = 0;');
  // 比较、打印时字节写成数组（JSON.stringify 把 ArrayBuffer 写成 {}，两个不同的 ArrayBuffer 也会「相同」）
  L.push("  var show = function (v) { return JSON.stringify(v, function (k, x) { var tg = Object.prototype.toString.call(x); if (tg === '[object ArrayBuffer]') x = new Uint8Array(x); else if (tg === '[object Array]' || !/Array\\]$/.test(tg)) return x; return { bytes: Array.prototype.slice.call(x) }; }); };");
  L.push('  ' + CASES_VAR + '.forEach(function (c, i) {');
  L.push('    var got = ' + callWith(plan, '...c.args') + ';');
  L.push("    if (!('expected' in c)) { console.log('#' + (i + 1) + ' ' + show(got)); return; }");
  L.push('    var same = show(got) === show(c.expected);');
  L.push('    if (!same) failed++;');
  L.push("    console.log((same ? 'PASS' : 'FAIL') + ' #' + (i + 1) + ' ' + show(got));");
  L.push('  });');
  L.push('  if (failed) process.exitCode = 1;');
  L.push('}');
  return L.join('\n') + '\n';
}

/**
 * 沙箱里核对用的程序：没读到值的外部名字一律声明成 undefined（沙箱页自己的 document、navigator 不能冒充页面的），
 * 循环插计数上限；返回 JSON 文本：每组输入 { ok, value（JSON 文本，undefined 为 null）} 或 { ok: false, error }。
 * 2026-12-16 later：函数返回的是 Promise，等它完成再写（程序的值是一个 Promise，完成后是那段 JSON）；node：Node 自己就有的浏览器对象
 * （repro-code.ts 的 classifyMissing），沙箱里也用沙箱自己的
 */
export function buildExportCheck(plan: ExportPlan, values: ExportValues, args: string[], opts: { later?: boolean; node?: { name: string; heads: string[] | null }[] } = {}): string {
  const missing = missingExternals(plan, values).map((m) => m.name).filter((n) => t.isValidIdentifier(n));
  const body: string[] = [];
  if (plan.strict) body.push('"use strict";');
  // 沙箱 iframe 自己的全局：没读到值的名字、常见的环境入口都遮住
  const shadow = [...new Set([...missing, 'window', 'self', 'globalThis', 'document', 'navigator', 'location', 'top', 'parent', 'frames', 'localStorage', 'sessionStorage', 'XMLHttpRequest', 'fetch'])]
    .filter((n) => !(n in values) && !plan.pieces.some((p) => p.name === n));
  body.push('var ' + shadow.join(', ') + ';');
  // atob 这些要在全局对象上调用
  const own = (k: string): string => 'typeof __ob_g.' + k + ' === "function" && !/^[A-Z]/.test("' + k + '") ? __ob_g.' + k + '.bind(__ob_g) : __ob_g.' + k;
  for (const x of opts.node ?? []) body.push(x.name + ' = ' + (x.heads ? '{ ' + x.heads.map((k) => k + ': ' + own(k)).join(', ') + ' }' : own(x.name)) + ';');
  for (const x of plan.externals) if (x.name in values) body.push('var ' + x.name + ' = ' + valueCode(values[x.name]) + ';');
  for (const p of plan.pieces) body.push(p.code);
  // args 每一项是一组输入的代码（JSON，或带字节的 [new Uint8Array([…]).buffer]）
  body.push('var __ob_out = [], __ob_cases = [' + args.map(valueCode).join(',') + '];');
  // 结果是字节（ArrayBuffer、类型化数组）：写成与 pageJsonExpression 相同的 BYTES_KEY 对象（JSON.stringify 会把它写成 {} 或一串下标）
  body.push('function __ob_bytes(k, v) { var tg = Object.prototype.toString.call(v); if (tg === "[object ArrayBuffer]") v = new Uint8Array(v); else if (!' + JSON.stringify(Object.fromEntries(TYPED_NAMES.map((n) => ['[object ' + n + ']', 1]))) + '[tg]) return v; var o = {}; o[' + JSON.stringify(BYTES_KEY) + '] = tg.slice(8, -1); o.v = Array.prototype.slice.call(v); return o; }');
  if (opts.later) {
    body.push('return Promise.all(__ob_cases.map(function (__ob_a) {');
    body.push('  return Promise.resolve().then(function () { return ' + callWith(plan, '...__ob_a') + '; }).then(function (v) { var j = JSON.stringify(v, __ob_bytes); return { ok: true, value: j === undefined ? null : j }; },');
    body.push('    function (e) { return { ok: false, error: String(e && e.message || e) }; });');
    body.push('})).then(function (r) { return JSON.stringify(r); });');
  } else {
  body.push('for (var __ob_i = 0; __ob_i < __ob_cases.length; __ob_i++) {');
  body.push('  try { var __ob_v = ' + callWith(plan, '...__ob_cases[__ob_i]') + '; var __ob_j = JSON.stringify(__ob_v, __ob_bytes); __ob_out.push({ ok: true, value: __ob_j === undefined ? null : __ob_j }); }');
  body.push('  catch (__ob_e) { __ob_out.push({ ok: false, error: String(__ob_e && __ob_e.message || __ob_e) }); }');
  body.push('}');
  body.push('return JSON.stringify(__ob_out);');
  }
  const fnText = '(function () {\n' + body.join('\n') + '\n})()';
  // 循环计数放在外面这层函数里（局部变量）：放在全局时每次计数都要查全局对象，慢很多
  const inst = instrumentLoops(fnText);
  const head = 'var __ob_guard = 0;\n';
  const rest = inst.startsWith(head) ? inst.slice(head.length) : inst;
  return '(function () { var __ob_guard = 0' + (opts.node?.length ? ', __ob_g = globalThis' : '') + '; return ' + rest + '; })()';
}

// ── 在页面里核对：原文里的同一个函数、暂停帧里怎么取到它、怎么读这次调用的输入 ──

/** 原文里导出的那个函数（面板把右栏函数的范围按位置映射对回原文后找） */
export interface PageFunctionRef {
  /** 函数在原文里的范围 */
  start: number;
  end: number;
  /** 在暂停帧里取到这个函数对象的写法（原名、this["key"]、a.b）；取不到时 null */
  ref: string | null;
  /** 在页面里调用它时的 this */
  thisRef: string;
  /** 读这次调用的输入（普通函数用 arguments，箭头函数用参数名）；读不了时 null */
  argsExpr: string | null;
}

/** 原文 [s, e) 对应的函数：范围里最外层的函数；范围里没有时取包含 s 的最内层函数 */
export function pageFunctionAt(ast: t.File, source: string, s: number, e: number): PageFunctionRef | null {
  let within: FnPath | null = null;
  let around: FnPath | null = null;
  traverse(ast, {
    Function(p: FnPath) {
      const n = p.node;
      if (n.start == null || n.end == null) return;
      if (n.start >= s && n.end <= e) { if (!within || n.start < within.node.start!) within = p; return; }
      if (n.start <= s && n.end >= s) around = p;
    },
  } as any);
  const fn = (within ?? around) as FnPath | null;
  if (!fn) return null;
  const n = fn.node;
  const parent = fn.parentPath;
  const text = (x: t.Node): string => source.slice(x.start!, x.end!);
  let ref: string | null = null;
  let thisRef = 'undefined';
  if (fn.isFunctionDeclaration() && (n as t.FunctionDeclaration).id) ref = ((n as t.FunctionDeclaration).id as t.Identifier).name;
  else if (parent?.isVariableDeclarator() && t.isIdentifier(parent.node.id) && parent.node.init === n) ref = parent.node.id.name;
  else if (parent?.isAssignmentExpression() && parent.node.right === n && t.isIdentifier(parent.node.left)) ref = parent.node.left.name;
  else if (parent?.isAssignmentExpression() && parent.node.right === n && t.isMemberExpression(parent.node.left)) { ref = text(parent.node.left); thisRef = text(parent.node.left.object); }
  else if (fn.isObjectMethod() || (parent?.isObjectProperty() && parent.node.value === n)) {
    const key = propKey((fn.isObjectMethod() ? n : parent!.node) as t.ObjectProperty | t.ObjectMethod);
    if (key !== null) { ref = 'this[' + JSON.stringify(key) + ']'; thisRef = 'this'; }
  } else if (fn.isFunctionExpression() && (n as t.FunctionExpression).id) ref = ((n as t.FunctionExpression).id as t.Identifier).name;
  let argsExpr: string | null = null;
  if (!fn.isArrowFunctionExpression()) argsExpr = 'Array.prototype.slice.call(arguments)';
  else if (n.params.every((x) => t.isIdentifier(x))) argsExpr = '[' + n.params.map((x) => (x as t.Identifier).name).join(', ') + ']';
  return { start: n.start!, end: n.end!, ref, thisRef, argsExpr };
}

/** 原文偏移 offset 直接在函数 [start, end) 里（不在它里面嵌套的函数里）：这一帧就是这个函数的一次调用 */
/**
 * 2026-12-06 nhsa（8d 实测）：没有暂停时 manual-panel.ts 的 exportProbe 每次在面板主线程上解析整个脚本（3.4 MB，一次 1.5～1.8 秒）来判断这件事。
 * 在 Worker 里一次列出 [start, end] 里嵌套的函数（最外层的那几个），主线程上用 offsetDirectlyInRanges 判断，结果与 offsetDirectlyIn 相同
 */
export function nestedFnRanges(ast: t.File, start: number, end: number): [number, number][] {
  const out: [number, number][] = [];
  traverse(ast, {
    enter(p: NodePath) {
      const n = p.node;
      if (n.start == null || n.end == null) return;
      // 与这个函数不相交的整棵子树不用看
      if (n.end < start || n.start > end) { p.skip(); return; }
      if (t.isFunction(n) && n.start > start && n.end <= end) { out.push([n.start, n.end]); p.skip(); }
    },
  } as any);
  return out;
}
/** offsetDirectlyIn 不用语法树的写法：nested 是 nestedFnRanges 列出的嵌套函数 */
export function offsetDirectlyInRanges(start: number, end: number, nested: [number, number][], offset: number): boolean {
  if (offset < start || offset > end) return false;
  return !nested.some(([a, b]) => offset >= a && offset <= b);
}
export function offsetDirectlyIn(ast: t.File, start: number, end: number, offset: number): boolean {
  if (offset < start || offset > end) return false;
  let nested = false;
  traverse(ast, {
    Function(p: FnPath) {
      const n = p.node;
      if (n.start == null || n.end == null || nested) return;
      if (n.start > start && n.end <= end && offset >= n.start && offset <= n.end) { nested = true; p.stop(); }
    },
  } as any);
  return !nested;
}

/**
 * 在页面里只读地把一个值写成 JSON：只收普通对象、数组、字符串、数字、布尔、null；遇到函数、类实例、DOM 节点就抛错
 * （JSON.stringify 自己会悄悄丢掉函数，CryptoJS 这种库对象会被写成缺了方法的数据，导出后跑不起来）
 */
export function pageJsonExpression(expr: string): string {
  // 2026-12-05：ArrayBuffer、类型化数组是数据，写成 BYTES_KEY 对象（valueCode 再写回 new Uint8Array([…])）。
  // 实测 V8 的只读检查：Object.prototype.toString.call(类型化数组) 不让过（它读的 Symbol.toStringTag 是个 getter），
  // ArrayBuffer.isView、constructor.name、instanceof ArrayBuffer、Array.prototype.slice.call、new Uint8Array(buffer) 都让过
  return 'JSON.stringify(' + expr + ', function (k, v) { if (typeof v === "function" || typeof v === "symbol" || typeof v === "bigint") throw new Error("ob-not-data"); ' +
    'if (v && typeof v === "object") { var tn = ArrayBuffer.isView(v) ? v.constructor && v.constructor.name : v instanceof ArrayBuffer ? "ArrayBuffer" : null; if (tn && ' + JSON.stringify(Object.fromEntries(TYPED_NAMES.map((n) => [n, 1]))) + '[tn] === 1) { var o = {}; o[' + JSON.stringify(BYTES_KEY) + '] = tn; o.v = Array.prototype.slice.call(tn === "ArrayBuffer" ? new Uint8Array(v) : v); return o; } } ' +
    'if (v && typeof v === "object" && !Array.isArray(v)) { var p = Object.getPrototypeOf(v); if (p !== Object.prototype && p !== null) throw new Error("ob-not-data"); } return v; })';
}
