import type { NodePath, Binding } from '@babel/traverse';
import * as t from '@babel/types';
import { GLOBAL_IDIOM_NAMES, globalIdiomRefs, memberName, writeTargetOf } from './global-object-idiom.js';

/**
 * Phase 3.2：函数静态特征（只读 AST 分析，不执行任何代码）。
 *
 * 用途：给「同参数不同返回值」提供线索，并在观测一致时拦截「看起来稳定、实际可能依赖时间/随机/外部状态」的函数。
 * 这些只是线索，不能用来断言具体原因。
 *
 * 局限：只分析函数体本身，不追踪它调用的脚本内其他函数。
 */

export type FeatureCategory =
  | 'time-source'
  | 'random-source'
  | 'environment-read'
  | 'io'
  | 'outer-state-write'
  | 'global-write'
  | 'self-memoization'
  | 'calls-script-function';

export interface FunctionFeature {
  category: FeatureCategory;
  message: string;
  /** Babel 位置：行从 1 开始，列从 0 开始 */
  line: number;
  column: number;
}

export interface FunctionFeatures {
  /** 会阻止验证与替换的特征 */
  blocking: FunctionFeature[];
  /** 仅提示，不阻止 */
  notes: FunctionFeature[];
  /** 函数体调用了的、声明在函数外部的脚本函数名（供 dry-run 解析并分析这些辅助函数） */
  calledScriptFunctions: string[];
  /** 函数体调用了的、没有任何声明的全局函数名（不在纯内置白名单里）：无法分析其行为，dry-run 默认按无法确认处理 */
  calledUnboundFunctions: string[];
}

const TIME_GLOBALS = new Set(['Date', 'performance']);
const ENV_GLOBALS = new Set(['document', 'navigator', 'location', 'localStorage', 'sessionStorage', 'history']);
const IO_GLOBALS = new Set(['fetch', 'XMLHttpRequest', 'WebSocket', 'setTimeout', 'setInterval', 'requestAnimationFrame', 'console', 'alert', 'confirm', 'prompt']);
export const MUTATING_METHODS = new Set(['push', 'pop', 'shift', 'unshift', 'splice', 'sort', 'reverse', 'fill', 'copyWithin', 'set', 'delete', 'add', 'clear']);
const MAX_PER_LIST = 20;
/** 可以确认不依赖脚本状态、不产生外部副作用的内置函数：调用它们不算「无法分析的全局函数」 */
const PURE_GLOBAL_CALLS = new Set(['atob', 'btoa', 'parseInt', 'parseFloat', 'isNaN', 'isFinite', 'String', 'Number', 'Boolean', 'BigInt', 'Array', 'Object', 'Symbol', 'RegExp', 'Error', 'TypeError', 'RangeError', 'decodeURIComponent', 'encodeURIComponent', 'decodeURI', 'encodeURI', 'escape', 'unescape']);

/** 解码函数里的局部构造函数（见 analyzeFunctionFeatures 里的 localClassOf） */
interface LocalClass {
  /** 构造函数本身和原型上的方法 */
  fns: Set<t.Node>;
  /** 每次赋的都是新建的数组、对象、函数字面量的字段 */
  freshFields: Set<string>;
}

function rootOf(node: t.Node | null | undefined): t.Identifier | t.ThisExpression | null {
  let cur: t.Node | null | undefined = node;
  while (cur && (t.isMemberExpression(cur) || t.isOptionalMemberExpression(cur))) cur = cur.object;
  if (cur && (t.isIdentifier(cur) || t.isThisExpression(cur))) return cur;
  return null;
}

/** 函数引用自己的名字：自身名、持有它的变量名、赋值左侧的属性名 */
function collectSelfNames(fnPath: NodePath<t.Function>): Set<string> {
  const names = new Set<string>();
  const node = fnPath.node;
  const parent = fnPath.parent;
  if ((t.isFunctionDeclaration(node) || t.isFunctionExpression(node)) && node.id) names.add(node.id.name);
  if (t.isVariableDeclarator(parent) && parent.init === node && t.isIdentifier(parent.id)) names.add(parent.id.name);
  if (t.isAssignmentExpression(parent) && parent.right === node) {
    if (t.isIdentifier(parent.left)) names.add(parent.left.name);
    else if (t.isMemberExpression(parent.left) && t.isIdentifier(parent.left.property)) names.add(parent.left.property.name);
  }
  return names;
}

export function analyzeFunctionFeatures(fnPath: NodePath<t.Function>): FunctionFeatures {
  const blocking: FunctionFeature[] = [];
  const notes: FunctionFeature[] = [];
  const selfNames = collectSelfNames(fnPath);
  const calledScriptFns = new Set<string>();
  const calledUnbound = new Set<string>();
  // 没有绑定的 Function、window……：「取全局对象」写法（global-object-idiom.ts）里的 Function(…) 不算无法分析的全局函数，
  // 经全局对象的写入算写入全局
  const idiomRefs: NodePath[] = [];
  /** 经局部变量别名的写入（aliasOf），全局对象那一步之后再记 */
  const aliasWrites: Array<{ node: t.Node; list: FunctionFeature[]; category: FeatureCategory; message: string }> = [];
  const functionCalls: NodePath[] = [];

  const add = (list: FunctionFeature[], category: FeatureCategory, message: string, node: t.Node): void => {
    if (list.length >= MAX_PER_LIST) return;
    const loc = node.loc?.start;
    list.push({ category, message, line: loc?.line ?? 0, column: loc?.column ?? 0 });
  };

  /** 绑定是否声明在这个函数内部（含参数和嵌套函数里的变量） */
  const isLocal = (b: Binding): boolean => {
    for (let p: NodePath<any> | null = b.scope.path; p; p = p.parentPath) {
      if (p.node === fnPath.node) return true;
    }
    return false;
  };

  /**
   * 2026-12-01 jianyu360：obfuscator.io 的 self-defending 在解码函数里定义 const d=function(a){this.x=a,…}、d.prototype.m=function(){…this…}，
   * 再 new d(l).m()。这里的 this 是函数内 new 出来的对象，写它不影响函数外部。
   * 2026-12-08 复核收紧：K.prototype.constructor.call(o)、K['prototype']['m']['call'](o) 让 this 指到外部对象 o，原来也当局部放行。现在要求：
   * - d 是被分析的函数里的局部绑定，只出现在 new d(…).m(…)（或整条语句 new d(…)）和 d.prototype.m = function(){…}（整条语句）里；
   * - 类里的函数（d 和这些方法，连同其中的箭头函数）里，this 只作为常量名字的成员 this.f 出现；
   *   原型上的方法、类里没赋过值的名字（constructor、__proto__……）只直接调用 this.m(…)；
   * - this.f[k] = …、this.f.push(…) 改的是字段里装的对象：这个字段每次赋的都是新建的数组、对象、函数字面量才算局部，再深的写入不算。
   */
  // d.prototype，或 d['prototype']（2026-12-08 birdreport aes.util.js：老版本 obfuscator.io 把属性都写成方括号，
  // self-defending 是 _0x5b30a4['prototype']['checkState']=function(){…this…}，原来认不出、104 个解码值全被拦下）
  const isPrototypeOf = (m: t.Node): m is t.MemberExpression => t.isMemberExpression(m) && t.isIdentifier(m.object)
    && (m.computed ? t.isStringLiteral(m.property, { value: 'prototype' }) : t.isIdentifier(m.property, { name: 'prototype' }));
  /** 整条语句就是它，或逗号表达式里的一项（值没人用） */
  const discarded = (q: NodePath): boolean => q.parentPath!.isExpressionStatement()
    || (q.parentPath!.isSequenceExpression() && q.parentPath!.parentPath!.isExpressionStatement());
  const freshLiteral = (n: t.Node | null | undefined): boolean => t.isArrayExpression(n) || t.isObjectExpression(n) || t.isFunctionExpression(n) || t.isArrowFunctionExpression(n);
  const classes = new Map<Binding, LocalClass | null>();
  const buildClass = (b: Binding): LocalClass | null => {
    const ctor = b.path.isFunctionDeclaration() ? b.path
      : b.path.isVariableDeclarator() && t.isFunctionExpression(b.path.node.init) ? b.path.get('init') as unknown as NodePath : null;
    if (!ctor) return null;
    const fns: NodePath[] = [ctor];
    const methods = new Set<string>();
    for (const r of b.referencePaths) {
      const pp = r.parentPath!;
      if (pp.isNewExpression() && r.key === 'callee') {
        const up = pp.parentPath!;
        if (discarded(pp)) continue;
        if (up.isMemberExpression() && pp.key === 'object' && memberName(up.node) !== null && up.key === 'callee' && up.parentPath!.isCallExpression()) continue;
        return null;
      }
      if (pp.isMemberExpression() && r.key === 'object' && isPrototypeOf(pp.node)) {
        const q = pp.parentPath!;
        const a = q.parentPath!;
        const name = q.isMemberExpression() && pp.key === 'object' ? memberName(q.node) : null;
        if (name !== null && q.key === 'left' && a.isAssignmentExpression({ operator: '=' }) && t.isFunctionExpression(a.node.right) && discarded(a)) {
          fns.push(a.get('right') as unknown as NodePath);
          methods.add(name);
          continue;
        }
      }
      return null;
    }
    const thisPaths: NodePath[] = [];
    for (const f of fns) {
      f.traverse({
        Function(q: NodePath) { if (!q.isArrowFunctionExpression()) q.skip(); },
        ThisExpression(q: NodePath) { thisPaths.push(q); },
      } as any);
    }
    const fields = new Map<string, boolean>();
    const reads: Array<{ name: string; m: NodePath }> = [];
    for (const q of thisPaths) {
      const m = q.parentPath!;
      const name = (m.isMemberExpression() || m.isOptionalMemberExpression()) && q.key === 'object' ? memberName(m.node as t.MemberExpression) : null;
      if (name === null) return null;
      const w = writeTargetOf(m);
      if (!w) { reads.push({ name, m }); continue; }
      const isFresh = t.isAssignmentExpression(w.node, { operator: '=' }) && w.node.left === m.node && freshLiteral(w.node.right);
      fields.set(name, (fields.get(name) ?? true) && isFresh);
    }
    for (const { name, m } of reads) {
      const direct = m.key === 'callee' && m.parentPath!.isCallExpression();
      if ((methods.has(name) || !fields.has(name)) && !direct) return null;
    }
    return { fns: new Set(fns.map((f) => f.node)), freshFields: new Set([...fields].filter(([, v]) => v).map(([k]) => k)) };
  };
  const localClassOf = (fn: NodePath<any>): LocalClass | null => {
    if (fn.node === fnPath.node || !fn.findParent((q) => q.node === fnPath.node)) return null;
    let name: string | null = null;
    let scope = fn.scope.parent;
    const par = fn.parentPath;
    if (fn.isFunctionDeclaration() && fn.node.id) { name = fn.node.id.name; scope = fn.parentPath?.scope ?? scope; }
    else if (par?.isVariableDeclarator() && par.node.init === fn.node && t.isIdentifier(par.node.id)) { name = par.node.id.name; scope = par.scope; }
    else if (par?.isAssignmentExpression({ operator: '=' }) && par.node.right === fn.node && t.isMemberExpression(par.node.left)) {
      const obj = par.node.left.object;
      if (isPrototypeOf(obj)) { name = (obj.object as t.Identifier).name; scope = par.scope; }
    }
    if (!name || !scope) return null;
    const b = scope.getBinding(name);
    if (!b || !isLocal(b) || b.constantViolations.length > 0) return null;
    if (!classes.has(b)) classes.set(b, buildClass(b));
    const c = classes.get(b) ?? null;
    return c && c.fns.has(fn.node) ? c : null;
  };
  /**
   * 2026-12-08 复核（42 扫了 46 个真站脚本、76 个解码函数：解码函数里没有这种写法，库代码里有 172 处）：
   * 局部变量装着外面的对象时，经它写就是写外面。局部变量（var / let / const）的某一次写入（声明的初值、此后的 =）是
   * 外层的名字（var t = tbl）、外层名字的成员（var c = f.data）、外层函数的无参调用（const a = _0x4c1d()）、
   * 或者又是这样的局部变量（var u = t）时，经它的写（赋值、更深一层、++/--、delete、改对象的方法）按写外层的根算。
   * 有一次写入是外面的就算（写入时机分不清，可能写到外面就拦）；外层根是函数自己（缓存）时照旧只记一条提示。
   * 参数别名（(function(t){ t.push(x) })(tbl)）、经对象和数组转手的别名不在这里
   */
  const aliasOf = (b: Binding, seen: Set<Binding> = new Set()): { name: string; bound: boolean; call: boolean } | null => {
    if (seen.has(b) || seen.size > 8 || !['var', 'let', 'const'].includes(b.kind)) return null;
    seen.add(b);
    const values: NodePath[] = [];
    if (b.path.isVariableDeclarator() && t.isIdentifier(b.path.node.id) && b.path.node.init) values.push(b.path.get('init') as unknown as NodePath);
    for (const w of b.constantViolations) if (w.isAssignmentExpression({ operator: '=' }) && t.isIdentifier(w.node.left)) values.push(w.get('right') as unknown as NodePath);
    let self: { name: string; bound: boolean; call: boolean } | null = null;
    for (const v of values) {
      let name: string | null = null;
      let call = false;
      if (v.isIdentifier()) name = v.node.name;
      else if (v.isMemberExpression() || v.isOptionalMemberExpression()) { const r = rootOf(v.node); if (r && t.isIdentifier(r)) name = r.name; }
      else if (v.isCallExpression() && v.node.arguments.length === 0 && t.isIdentifier(v.node.callee)) { name = v.node.callee.name; call = true; }
      if (name === null) continue;
      const vb = v.scope.getBinding(name);
      // 无参调用：只认外层（脚本里的）函数；没有绑定的全局函数（Object()、Array()）给的是新对象
      if (call && (!vb || isLocal(vb))) continue;
      if (vb && isLocal(vb)) {
        const up = aliasOf(vb, seen);
        if (up && !selfNames.has(up.name)) return up;
        if (up) self = up;
        continue;
      }
      const hit = { name, bound: !!vb, call };
      if (!selfNames.has(name)) return hit;
      self = hit;
    }
    return self;
  };
  /** 写入目标的根 root（名字或 this）；obj 是被改的那个对象（obj[k] = …、obj.push(…) 的 obj） */
  const checkWrite = (root: t.Identifier | t.ThisExpression | null, viaMember: boolean, p: NodePath<any>, node: t.Node, how: string, obj?: t.Node): void => {
    if (!root) return;
    if (t.isThisExpression(root)) {
      const owner = p.findParent((q) => q.isFunction() && !q.isArrowFunctionExpression());
      const cls = owner ? localClassOf(owner) : null;
      // 改的是 this 本身，或每次都装着新建字面量的字段 this.f
      const field = (t.isMemberExpression(obj) || t.isOptionalMemberExpression(obj)) && t.isThisExpression(obj.object) ? memberName(obj) : null;
      if (cls && (t.isThisExpression(obj) || (field !== null && cls.freshFields.has(field)))) {
        add(notes, 'self-memoization', `${how}：写入函数内 new 出来的对象（局部构造函数的 this），不影响函数外部`, node);
        return;
      }
      add(blocking, 'outer-state-write', `${how}：写入 this 上的状态`, node);
      return;
    }
    const b = p.scope.getBinding(root.name);
    if (b && isLocal(b)) {
      const a = viaMember ? aliasOf(b) : null;
      if (!a) return;
      const what = a.name + (a.call ? '() 给的对象' : '');
      const via = `${how}：经局部变量 ${root.name}（装着 ${what}）`;
      // 先记下：变量装的是全局对象（G = window、getGlobal()……）时由「取全局对象」那一步判（它豁免「没有才补」），见下面 idiom.covered
      if (selfNames.has(a.name)) aliasWrites.push({ node, list: notes, category: 'self-memoization', message: `${via}写入函数自身 ${a.name} 的缓存或属性（常见的解码结果缓存写法）` });
      else if (!a.bound) aliasWrites.push({ node, list: blocking, category: 'global-write', message: `${via}写入全局 ${a.name}` });
      else aliasWrites.push({ node, list: blocking, category: 'outer-state-write', message: `${via}写入函数外部变量 ${what}` });
      return;
    }
    if (selfNames.has(root.name)) {
      add(notes, 'self-memoization', `${how}：写入函数自身 ${root.name} 的缓存或属性（常见的解码结果缓存写法）`, node);
      return;
    }
    if (!b) add(blocking, 'global-write', `${how}：写入全局 ${root.name}${viaMember ? ' 的属性' : ''}`, node);
    else add(blocking, 'outer-state-write', `${how}：写入函数外部变量 ${root.name}${viaMember ? ' 的属性' : ''}`, node);
  };

  fnPath.traverse({
    Identifier(p) {
      if (!p.isReferencedIdentifier()) return;
      const name = p.node.name;
      if (p.scope.getBinding(name)) return;
      if (GLOBAL_IDIOM_NAMES.has(name)) idiomRefs.push(p);
      if (TIME_GLOBALS.has(name)) add(blocking, 'time-source', `引用了全局 ${name}（时间来源）`, p.node);
      else if (name === 'crypto') add(blocking, 'random-source', '引用了全局 crypto（随机来源）', p.node);
      else if (ENV_GLOBALS.has(name)) add(blocking, 'environment-read', `读取了运行环境 ${name}`, p.node);
      else if (IO_GLOBALS.has(name)) add(blocking, 'io', `使用了全局 ${name}（有外部副作用）`, p.node);
    },
    MemberExpression(p) {
      const n = p.node;
      if (!t.isIdentifier(n.object, { name: 'Math' }) || p.scope.getBinding('Math')) return;
      const prop = n.computed ? (t.isStringLiteral(n.property) ? n.property.value : null) : (t.isIdentifier(n.property) ? n.property.name : null);
      if (prop === 'random') add(blocking, 'random-source', '调用了 Math.random（随机来源）', n);
    },
    AssignmentExpression(p) {
      const left = p.node.left;
      if (t.isMemberExpression(left) || t.isOptionalMemberExpression(left)) checkWrite(rootOf(left), true, p, p.node, '赋值', left.object);
      else if (t.isIdentifier(left)) checkWrite(left, false, p, p.node, '赋值');
      else for (const id of Object.values(t.getBindingIdentifiers(left))) checkWrite(id as t.Identifier, false, p, p.node, '解构赋值');
    },
    UpdateExpression(p) {
      const arg = p.node.argument;
      if (t.isMemberExpression(arg) || t.isOptionalMemberExpression(arg)) checkWrite(rootOf(arg), true, p, p.node, '自增自减', arg.object);
      else if (t.isIdentifier(arg)) checkWrite(arg, false, p, p.node, '自增自减');
    },
    UnaryExpression(p) {
      if (p.node.operator !== 'delete') return;
      const arg = p.node.argument;
      if (t.isMemberExpression(arg) || t.isOptionalMemberExpression(arg)) checkWrite(rootOf(arg), true, p, p.node, 'delete', arg.object);
    },
    CallExpression(p) {
      const callee = p.node.callee;
      if (t.isMemberExpression(callee)) {
        const prop = callee.computed ? (t.isStringLiteral(callee.property) ? callee.property.value : null) : (t.isIdentifier(callee.property) ? callee.property.name : null);
        if (prop && MUTATING_METHODS.has(prop)) checkWrite(rootOf(callee.object), true, p, p.node, `调用 .${prop}()`, callee.object);
      } else if (t.isIdentifier(callee)) {
        const b = p.scope.getBinding(callee.name);
        if (b && !isLocal(b)) calledScriptFns.add(callee.name);
        else if (!b && callee.name === 'Function') functionCalls.push(p.get('callee') as unknown as NodePath);
        else if (!b && !PURE_GLOBAL_CALLS.has(callee.name) && !TIME_GLOBALS.has(callee.name) && !ENV_GLOBALS.has(callee.name) && !IO_GLOBALS.has(callee.name) && callee.name !== 'crypto') calledUnbound.add(callee.name);
      }
    },
  });

  let covered = new Set<t.Node>();
  if (idiomRefs.length > 0) {
    // 全局对象上只认直接调用纯内置函数、「没有才补」纯内置函数（这些名字页面里都有：扩展只跑在 Chrome 里，这句不执行）
    const idiom = globalIdiomRefs(idiomRefs, (k) => PURE_GLOBAL_CALLS.has(k), { fillable: (k) => PURE_GLOBAL_CALLS.has(k), mutating: (k) => MUTATING_METHODS.has(k) });
    for (const w of idiom.writes) add(blocking, 'global-write', `${w.how}：经全局对象写入全局 ${w.name}${w.viaMember ? ' 的属性' : ''}`, w.node);
    covered = idiom.covered;
    if (functionCalls.some((p) => !idiom.excused.has(p.node))) calledUnbound.add('Function');
  }
  for (const w of aliasWrites) if (!covered.has(w.node)) add(w.list, w.category, w.message, w.node);
  if (calledScriptFns.size > 0) {
    add(notes, 'calls-script-function', `调用了脚本内其他函数：${Array.from(calledScriptFns).slice(0, 8).join(', ')}（静态检查不追踪它们的内部行为）`, fnPath.node);
  }
  if (calledUnbound.size > 0) {
    add(notes, 'calls-script-function', `调用了没有声明的全局函数：${Array.from(calledUnbound).slice(0, 8).join(', ')}（无法分析它们的行为）`, fnPath.node);
  }
  return { blocking, notes, calledScriptFunctions: Array.from(calledScriptFns), calledUnboundFunctions: Array.from(calledUnbound) };
}
