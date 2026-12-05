/**
 * 2026-12-05 用户（swguancha 的返回内容）：「响应这里，如果响应是加密的，也要写解密位置与加密字段那里一样」。
 * 老师给的解密位置是两层：function f（里面调用 AES.decrypt）和 function d（var e = f(t.data)）。
 *
 * 从代码里的一个位置（解密的调用）按调用关系往外找：它在哪个函数里，那个函数在哪里被调用，调用它的函数又在哪里被调用……
 * 只写脚本里写着的：
 *   - 函数有名字（function f、var f = function、f = function）：作用域里引用这个名字的地方就是全部——
 *     写成 f(…)、f.call(…)、Object(f)(…)、(0, f)(…) 的是调用；别的写法是把它当值传出去；
 *   - 传出去的方式是打包器的导出（n.d(e, "a", function(){ return f })、n.d(e, { a: () => f })、e.a = f、t.exports = f）：
 *     记下模块编号和导出的名字，再找引入这个模块的地方（c = n("编号")）里对这个名字的调用 c.a(…)、Object(c["a"])(…)、(0, c.a)(…)，
 *     引入它的模块可以在别的脚本里（面板拿 imports 再去别的脚本里找）；
 *   - 没有名字、直接写在一个调用的参数里的（回调）：写明它是传给谁的，到这里为止；
 *   - 一写出来就执行的：外面那个函数就是调用它的；
 *   - 对象的属性、类的方法：谁调用它按作用域定不了，只按名字找写成 x.名字(…) 的调用（照实标成按名字找的），到这里为止。
 */
import * as t from '@babel/types';
import type { NodePath, Binding } from '@babel/traverse';
import type { File } from '@babel/types';
import { traverse } from './transforms/_common.js';
import { fnLabel } from './decrypt-sites.js';

type Fn = NodePath<t.Function>;
export type ModuleId = string | number;

export interface ChainRow {
  /** 0：解密调用所在的函数；1：调用它的地方；2：再往外…… */
  depth: number;
  /**
   * fn：解密调用所在的函数（start、end 是这个函数的范围）；call：这里调用了 callee；ref：这里把 callee 当值传出去；
   * callback：callee 没有名字，是直接写在这个调用的参数里的回调（passedTo 是这个调用的写法）；
   * export：这里把 callee 导出；byname：写成 x.callee(…) 的调用（按名字找的，同名的别的函数的调用也在里面）
   */
  how: 'fn' | 'call' | 'ref' | 'callback' | 'export' | 'byname';
  /** 被调用（被引用）的函数叫什么 */
  callee: string;
  start: number;
  end: number;
  /** 包着这一处的函数叫什么；null：不在函数里（脚本顶层、模块加载时就执行） */
  fn: string | null;
  /** 包着这一处的函数是直接写在一个调用的参数里的回调：那个调用的写法（d.interceptors.response.use） */
  passedTo?: string;
  /** export：导出到哪个模块的哪个名字；call / ref：是通过这个导出找到的（引入模块的地方） */
  exported?: { id: ModuleId; name: string };
  /** 对 callee 的这一类引用一共几处（列出来的最多 6 处） */
  total: number;
}
/** 导出到别的模块的函数：引入它的地方还要到别的脚本里找 */
export interface ChainImport { id: ModuleId; name: string; callee: string; depth: number }
export interface ChainResult { rows: ChainRow[]; imports: ChainImport[] }

const MAX_DEPTH = 3;
const MAX_ROWS = 18;
const PER_CALLEE = 6;

/** 括号不算一层 */
const outer = (p: NodePath): NodePath => { let c = p; while (c.parentPath?.isParenthesizedExpression()) c = c.parentPath; return c; };
const isCall = (p: NodePath | null | undefined): p is NodePath<t.CallExpression | t.NewExpression | t.OptionalCallExpression> => !!p && (p.isCallExpression() || p.isNewExpression() || p.isOptionalCallExpression());
const keyName = (k: t.Node, computed: boolean): string | null => (!computed && t.isIdentifier(k) ? k.name : t.isStringLiteral(k) ? k.value : t.isNumericLiteral(k) ? String(k.value) : null);
const memberName = (m: t.MemberExpression | t.OptionalMemberExpression): string | null => keyName(m.property, m.computed);

type Bound =
  | { kind: 'named'; binding: Binding }
  | { kind: 'callback'; call: NodePath }
  | { kind: 'iife'; call: NodePath }
  | { kind: 'property'; name: string | null }
  | { kind: 'other' };

/** 这个函数是怎么让别人够得着的 */
function boundOf(F: Fn): Bound {
  const n = F.node as any;
  if (F.isFunctionDeclaration()) {
    const b = n.id ? F.scope.parent?.getBinding(n.id.name) : undefined;
    return b && b.path.node === n && b.constantViolations.length === 0 ? { kind: 'named', binding: b } : { kind: 'other' };
  }
  if (F.isObjectMethod() || F.isClassMethod()) return { kind: 'property', name: keyName(n.key, !!n.computed) };
  const self = outer(F);
  const p = self.parentPath;
  if (!p) return { kind: 'other' };
  if (p.isVariableDeclarator() && p.node.init === self.node && t.isIdentifier(p.node.id)) {
    const b = p.scope.getBinding(p.node.id.name);
    return b && b.constantViolations.length === 0 ? { kind: 'named', binding: b } : { kind: 'other' };
  }
  if (p.isAssignmentExpression() && p.node.operator === '=' && p.node.right === self.node) {
    const l = p.node.left;
    if (t.isIdentifier(l)) {
      const b = p.scope.getBinding(l.name);
      // 先声明、只在这里赋值一次的才算：别处还赋过别的值的，按名字调用的不一定是它
      const once = !!b && b.constantViolations.length === 1 && b.constantViolations[0].node === p.node && (!b.path.isVariableDeclarator() || !b.path.node.init);
      return b && once ? { kind: 'named', binding: b } : { kind: 'other' };
    }
    return t.isMemberExpression(l) ? { kind: 'property', name: memberName(l) } : { kind: 'other' };
  }
  if (isCall(p)) return p.node.callee === self.node ? { kind: 'iife', call: p } : { kind: 'callback', call: p };
  // (function(){…}).call(this)
  if (p.isMemberExpression() && p.node.object === self.node && /^(call|apply)$/.test(memberName(p.node) ?? '')) {
    const m = outer(p);
    if (isCall(m.parentPath) && m.parentPath.node.callee === m.node) return { kind: 'iife', call: m.parentPath };
  }
  if ((p.isObjectProperty() || p.isClassProperty()) && (p.node as any).value === self.node) return { kind: 'property', name: keyName((p.node as any).key, !!(p.node as any).computed) };
  return { kind: 'other' };
}

interface Use { how: 'call' | 'ref' | 'export'; at: NodePath; exported?: { id: ModuleId; name: string } }

/** 一个表示函数的表达式（名字、c["a"]）是怎么用的：调用，还是当值 */
function useOf(expr: NodePath): Use {
  const e = outer(expr);
  const p = e.parentPath;
  if (isCall(p) && p.node.callee === e.node) return { how: 'call', at: p };
  if (p) {
    // f.call(…)、f.apply(…)
    if (p.isMemberExpression() && p.node.object === e.node && /^(call|apply)$/.test(memberName(p.node) ?? '')) {
      const m = outer(p);
      if (isCall(m.parentPath) && m.parentPath.node.callee === m.node) return { how: 'call', at: m.parentPath };
    }
    // Object(f)(…)、(0, f)(…)：打包器这样写是为了不带 this
    const wrapped = (p.isCallExpression() && t.isIdentifier(p.node.callee, { name: 'Object' }) && p.node.arguments.length === 1 && p.node.arguments[0] === e.node)
      || (p.isSequenceExpression() && p.node.expressions[p.node.expressions.length - 1] === e.node);
    if (wrapped) {
      const w = outer(p);
      if (isCall(w.parentPath) && w.parentPath.node.callee === w.node) return { how: 'call', at: w.parentPath };
    }
  }
  const host = e.findParent((x) => isCall(x) || x.isAssignmentExpression() || x.isVariableDeclarator() || x.isReturnStatement() || x.isStatement());
  return { how: 'ref', at: host ?? e };
}

/**
 * 打包模块的函数的编号。模块函数写在模块表里：{ "90c5": function(t, e, n){…}, b775: function…, 9112: function… } 或数组的一项——
 * 表里全是函数，键是编号（至少三成不是普通的名字；全是名字的是普通的方法表）。不是模块函数返回 null
 */
function moduleIdOf(M: NodePath): ModuleId | null {
  const self = outer(M);
  const p = self.parentPath;
  if (p?.isArrayExpression()) {
    const i = p.node.elements.indexOf(self.node as any);
    return i >= 0 && p.node.elements.length >= 2 && p.node.elements.every((x) => x === null || t.isFunction(x)) ? i : null;
  }
  const prop = M.isObjectMethod() ? M : p?.isObjectProperty() && p.node.value === self.node ? p : null;
  const obj = prop?.parentPath;
  if (!prop || !obj?.isObjectExpression()) return null;
  const props = obj.node.properties;
  if (props.length < 2 || !props.every((x) => t.isObjectMethod(x) || (t.isObjectProperty(x) && t.isFunction(x.value)))) return null;
  const plain = (x: any): boolean => !x.computed && (t.isIdentifier(x.key) || (t.isStringLiteral(x.key) && /^[A-Za-z_$][\w$]*$/.test(x.key.value)));
  if (props.filter((x) => !plain(x)).length * 10 < props.length * 3) return null;
  const k = prop.node as any;
  return t.isNumericLiteral(k.key) ? k.key.value : keyName(k.key, !!k.computed);
}
/**
 * 这些位置各自在哪个打包模块里（模块表里的那个函数的范围）；不在模块里的为 null。
 * 加密库和业务代码打包在同一个脚本里时，调用栈上第一个不在库那个模块里的帧才是业务代码
 */
export function moduleAt(ast: File, offsets: number[]): ({ start: number; end: number } | null)[] {
  const out: ({ start: number; end: number } | null)[] = offsets.map(() => null);
  traverse(ast, {
    Function(p: Fn) {
      const s = p.node.start!, e = p.node.end!;
      const idx: number[] = [];
      offsets.forEach((o, i) => { if (o >= s && o < e) idx.push(i); });
      if (!idx.length) { p.skip(); return; }
      if (p.node.params.length <= 3 && moduleIdOf(p) !== null) for (const i of idx) out[i] = { start: s, end: e };
    },
  } as any);
  return out;
}
/** name 是不是模块函数 M 的第 index 个参数 */
function paramOf(at: NodePath, name: string, index: number): Fn | null {
  const b = at.scope.getBinding(name);
  if (!b || b.kind !== 'param') return null;
  const M = b.scope.path;
  if (!M.isFunction() || M.node.params.length < 2 || M.node.params.length > 3) return null;
  const prm = M.node.params[index];
  return prm && t.isIdentifier(prm, { name }) ? (M as Fn) : null;
}

/** 对函数的这个引用是不是打包器的导出：导出到哪个模块的哪个名字 */
function exportOf(ref: NodePath): Use | null {
  const p = ref.parentPath;
  if (!p) return null;
  const made = (target: t.Node, name: string | null, at: NodePath, viaModule = false): Use | null => {
    if (name === null || !t.isIdentifier(target)) return null;
    const M = paramOf(ref, target.name, viaModule ? 0 : 1);
    const id = M ? moduleIdOf(M) : null;
    return id === null ? null : { how: 'export', at, exported: { id, name } };
  };
  // 取值函数：function(){ return f }、() => f
  let getter: NodePath | null = null;
  if (p.isReturnStatement()) {
    const g = p.getFunctionParent();
    const body = g?.node.body;
    if (g && t.isBlockStatement(body) && body.body.length === 1 && body.body[0] === p.node && g.node.params.length === 0) getter = g;
  } else if (p.isArrowFunctionExpression() && p.node.body === ref.node && p.node.params.length === 0) getter = p;
  if (getter) {
    const g = outer(getter);
    const gp = g.parentPath;
    const dotD = (c: t.Node): boolean => t.isMemberExpression(c) && memberName(c) === 'd';
    // n.d(e, "a", function(){ return f })
    if (gp?.isCallExpression() && gp.node.arguments[2] === g.node && dotD(gp.node.callee) && t.isStringLiteral(gp.node.arguments[1])) return made(gp.node.arguments[0], gp.node.arguments[1].value, gp);
    if (gp?.isObjectProperty() && gp.node.value === g.node) {
      const obj = gp.parentPath;
      const call = obj?.parentPath;
      if (obj?.isObjectExpression() && call?.isCallExpression()) {
        // n.d(e, { a: function(){ return f } })
        if (call.node.arguments[1] === obj.node && dotD(call.node.callee)) return made(call.node.arguments[0], keyName(gp.node.key, gp.node.computed), gp);
        // Object.defineProperty(e, "a", { enumerable: true, get: function(){ return f } })
        const c = call.node.callee;
        if (call.node.arguments[2] === obj.node && keyName(gp.node.key, gp.node.computed) === 'get' && t.isMemberExpression(c) && memberName(c) === 'defineProperty' && t.isStringLiteral(call.node.arguments[1])) return made(call.node.arguments[0], call.node.arguments[1].value, call);
      }
    }
    return null;
  }
  // e.a = f、t.exports = f
  if (p.isAssignmentExpression() && p.node.operator === '=' && p.node.right === ref.node && t.isMemberExpression(p.node.left)) {
    const l = p.node.left;
    const name = memberName(l);
    if (name === 'exports') return made(l.object, '*', p, true);
    // t.exports.a = f、e.a = f
    if (t.isMemberExpression(l.object) && memberName(l.object) === 'exports') return made(l.object.object, name, p, true);
    return made(l.object, name, p);
  }
  return null;
}

/** 包着这一处的函数（一写出来就执行的那几层不算）；null：不在函数里，或只在模块函数里（模块加载时就执行） */
function hostFn(at: NodePath): Fn | null {
  let g = at.getFunctionParent() as Fn | null;
  while (g) {
    const b = boundOf(g);
    if (b.kind !== 'iife') break;
    g = b.call.getFunctionParent() as Fn | null;
  }
  // 模块函数里直接写着的：模块加载时就执行
  return g && g.node.params.length <= 3 && moduleIdOf(g) !== null ? null : g;
}

/**
 * from.offset：从包着这个位置的函数开始往外找；from.imports：从引入这些导出的地方开始（在别的脚本里接着找）。
 * code 只用来取「回调是传给谁的」那一小段写法
 */
export function callerChain(ast: File, code: string, from: { offset: number } | { imports: ChainImport[] }): ChainResult {
  const rows: ChainRow[] = [];
  const imports: ChainImport[] = [];
  const queue: { F: Fn; depth: number }[] = [];
  const seen = new Set<t.Node>();
  let wants: ChainImport[] = [];
  const push = (F: Fn | null, depth: number): void => { if (F && depth < MAX_DEPTH && !seen.has(F.node)) { seen.add(F.node); queue.push({ F, depth }); } };
  const row = (u: Use, callee: string, depth: number, total: number, how: ChainRow['how'] = u.how): void => {
    if (rows.length >= MAX_ROWS) return;
    const G = hostFn(u.at);
    const r: ChainRow = { depth, how, callee, start: u.at.node.start!, end: u.at.node.end!, fn: G ? fnLabel(G) : null, total, ...(u.exported ? { exported: u.exported } : {}) };
    let next = G;
    if (G) {
      const b = boundOf(G);
      if (b.kind === 'callback') {
        const c = (b.call.node as t.CallExpression).callee;
        r.passedTo = code.slice(c.start!, Math.min(c.end!, c.start! + 80));
        next = null;
      }
    }
    if (rows.some((x) => x.start === r.start && x.end === r.end && x.how === r.how && x.callee === r.callee)) return;
    rows.push(r);
    if (how === 'call') push(next, depth);
  };
  /** 一组引用：调用的、当值传出去的各列最多 PER_CALLEE 处 */
  const emit = (uses: Use[], callee: string, depth: number): void => {
    for (const how of ['call', 'export', 'ref'] as const) {
      const list = uses.filter((u) => u.how === how);
      for (const u of list.slice(0, PER_CALLEE)) row(u, callee, depth, list.length);
      if (how === 'export') for (const u of list) if (u.exported && !wants.some((w) => w.id === u.exported!.id && w.name === u.exported!.name)) wants.push({ ...u.exported, callee, depth: depth - 1 });
    }
  };

  let start: Fn | null = null;
  if ('offset' in from) {
    const off = from.offset;
    traverse(ast, { Function(p: Fn) { if (off >= p.node.start! && off < p.node.end!) start = p; } } as any);
    if (!start) return { rows, imports };
    const F = start as Fn;
    rows.push({ depth: 0, how: 'fn', callee: fnLabel(F), start: F.node.start!, end: F.node.end!, fn: fnLabel(F), total: 1 });
    seen.add(F.node);
    queue.push({ F, depth: 0 });
  } else {
    wants = from.imports.map((w) => ({ ...w }));
  }
  for (let round = 0; round < 6 && (queue.length || wants.length); round++) {
    while (queue.length) {
      const { F, depth } = queue.shift()!;
      const label = fnLabel(F);
      const b = boundOf(F);
      if (b.kind === 'named') {
        const uses: Use[] = [];
        for (const ref of b.binding.referencePaths) {
          const s = ref.node.start ?? -1;
          if (s >= F.node.start! && s < F.node.end!) continue; // 自己调用自己
          const u = useOf(ref);
          uses.push(u.how === 'ref' ? exportOf(outer(ref)) ?? u : u);
        }
        emit(uses, label, depth + 1);
      } else if (b.kind === 'iife') {
        row({ how: 'call', at: b.call }, label, depth + 1, 1);
      } else if (b.kind === 'callback') {
        // 它自己就是回调：传给谁的写在这一行
        const c = (b.call.node as t.CallExpression).callee;
        if (rows.length < MAX_ROWS) rows.push({ depth: depth + 1, how: 'callback', callee: label, start: b.call.node.start!, end: b.call.node.end!, fn: (() => { const G = hostFn(b.call); return G ? fnLabel(G) : null; })(), passedTo: code.slice(c.start!, Math.min(c.end!, c.start! + 80)), total: 1 });
      } else if (b.kind === 'property' && b.name && b.name.length >= 4) {
        // 对象的属性、类的方法：只能按名字找写成 x.名字(…) 的调用
        const name = b.name;
        const found: Use[] = [];
        traverse(ast, {
          CallExpression(p: NodePath<t.CallExpression>) {
            const c = p.node.callee;
            if ((t.isMemberExpression(c) || t.isOptionalMemberExpression(c)) && memberName(c) === name && !(p.node.start! >= F.node.start! && p.node.start! < F.node.end!)) found.push({ how: 'call', at: p });
          },
        } as any);
        for (const u of found.slice(0, PER_CALLEE)) row(u, name, depth + 1, found.length, 'byname');
      }
    }
    if (!wants.length) break;
    // 引入这些模块的地方：c = n("90c5")，再看 c.a、c["a"] 是怎么用的
    const asked = wants;
    wants = [];
    const got = new Map<ChainImport, Use[]>(asked.map((w) => [w, []]));
    traverse(ast, {
      CallExpression(p: NodePath<t.CallExpression>) {
        const c = p.node;
        if (c.arguments.length !== 1 || !t.isIdentifier(c.callee)) return;
        const a = c.arguments[0];
        const id = t.isStringLiteral(a) ? a.value : t.isNumericLiteral(a) ? a.value : null;
        if (id === null) return;
        const ws = asked.filter((w) => String(w.id) === String(id));
        if (!ws.length || p.scope.getBinding(c.callee.name)?.kind !== 'param') return;
        const self = outer(p);
        const pp = self.parentPath;
        let holders: NodePath[] = [self];
        if (pp?.isVariableDeclarator() && pp.node.init === self.node && t.isIdentifier(pp.node.id)) holders = pp.scope.getBinding(pp.node.id.name)?.referencePaths ?? [];
        else if (pp?.isAssignmentExpression() && pp.node.right === self.node && t.isIdentifier(pp.node.left)) holders = pp.scope.getBinding(pp.node.left.name)?.referencePaths ?? [];
        for (const h0 of holders) {
          const h = outer(h0);
          for (const w of ws) {
            if (w.name === '*') { const u = useOf(h); if (u.how === 'call') got.get(w)!.push({ ...u, exported: { id: w.id, name: w.name } }); continue; }
            const m = h.parentPath;
            if (!m || !(m.isMemberExpression() || m.isOptionalMemberExpression()) || m.node.object !== h.node || memberName(m.node) !== w.name) continue;
            got.get(w)!.push({ ...useOf(m), exported: { id: w.id, name: w.name } });
          }
        }
      },
    } as any);
    for (const w of asked) {
      imports.push(w);
      const uses = got.get(w)!;
      const calls = uses.filter((u) => u.how === 'call');
      for (const u of calls.slice(0, PER_CALLEE)) row(u, w.callee, w.depth + 1, calls.length);
      const refs = uses.filter((u) => u.how === 'ref');
      for (const u of refs.slice(0, 2)) row(u, w.callee, w.depth + 1, refs.length);
    }
  }
  rows.sort((a, b) => a.depth - b.depth);
  return { rows, imports };
}
