/**
 * 可读名字（2026-11-30 用户：「尽量少出现 _0x… 这种，变成能看懂的，看不懂的就换个英文」）。
 *
 * 在还原视图的派生 AST 上，把仍是 _0x… 形状的局部变量改成读得懂的英文名。只在右栏生效，页面执行的仍是原始脚本。
 * 名字按下面的顺序取（都是推测，按用法与写法起名，不是线上证据；线上证据支持的改名由 semantic-names.ts 先做）：
 *   ①回调参数：.then(result, error)、.catch(error)、forEach / map / filter / some / every / find（item, index, list）、
 *     reduce（acc, item, index, list）、sort（a, b）、new Promise(resolve, reject)、addEventListener / on（event）、catch 子句（err）；
 *   ②webpack 模块工厂：读 .exports 的参数叫 module，只用数字字面量调用的参数叫 require；
 *   ③按读取的属性：url + method / headers / baseURL → config，data + status / headers → response，response 或 message + stack → error，
 *     exports → module，length + push / 下标 / 迭代方法 → list，then → promise；
 *   ④按初值：new X() → x，a.b → b，a.getKey() → key，JSON.parse → data，JSON.stringify → json，字符串 / 数字 / 布尔 / 数组 / 对象 / 函数 / this
 *     → str / num / flag / list / obj / fn / self；
 *   ⑤看不出来：参数 arg1、arg2…，变量 val，函数 fn。
 * 安全条件：脚本顶层的变量不动（是全局属性）；所在函数里有直接 eval 或 with 的不动（可能按名字引用）；
 * 新名字在这个作用域及上层都没有同名绑定、在每一处引用的位置都不会被内层同名绑定遮蔽、也不是代码里用到的全局名字或保留字。
 * 只改这个绑定自己的声明、引用与赋值处，代价与引用数成正比（不用 scope.rename，它每次都要遍历整个作用域）。
 */
import * as t from '@babel/types';
import type { NodePath, Binding, Scope } from '@babel/traverse';
import type { File } from '@babel/types';
import { traverse } from './transforms/_common.js';

export interface ReadableRename {
  original: string;
  renamedTo: string;
  /** 声明标识符在派生源码里的起点（换算回原文由调用方做） */
  derivedStart: number | null;
}

const OBF = /^(?:[A-Za-z]\d*_)?_0x[0-9a-fA-F]{2,}$/;
const RESERVED = new Set(('break case catch class const continue debugger default delete do else enum export extends false finally for function if import in ' +
  'instanceof new null return super switch this throw true try typeof var void while with yield let static implements interface package private ' +
  'protected public await arguments eval undefined NaN Infinity').split(' '));
const ITER_METHODS = new Set(['forEach', 'map', 'filter', 'some', 'every', 'find', 'findIndex', 'flatMap', 'findLast', 'findLastIndex']);

const lowerFirst = (s: string): string => (s ? s[0].toLowerCase() + s.slice(1) : s);
const readable = (s: string | undefined | null): s is string => !!s && /^[A-Za-z][A-Za-z0-9]{1,30}$/.test(s) && !OBF.test(s) && !/^_0x/.test(s);
const lastName = (n: t.Node | null | undefined): string | null => {
  if (!n) return null;
  if (t.isIdentifier(n)) return n.name;
  if (t.isMemberExpression(n) && !n.computed && t.isIdentifier(n.property)) return n.property.name;
  if (t.isMemberExpression(n) && n.computed && t.isStringLiteral(n.property)) return n.property.value;
  return null;
};
// 用 Map：普通对象按 constructor、toString 这类键会取到原型上的函数
const ABBR = new Map<string, string>([['XMLHttpRequest', 'xhr'], ['RegExp', 're'], ['HTMLElement', 'el'], ['FormData', 'formData'], ['URLSearchParams', 'params']]);

function propsOf(b: Binding): { props: Set<string>; index: boolean; called: boolean; calledWithNumbersOnly: boolean } {
  const props = new Set<string>();
  let index = false, called = false, numericCalls = 0, otherCalls = 0;
  for (const r of b.referencePaths) {
    const p = r.parentPath;
    if (!p) continue;
    if (p.isMemberExpression() && p.node.object === r.node) {
      if (!p.node.computed && t.isIdentifier(p.node.property)) props.add(p.node.property.name);
      else if (p.node.computed && t.isStringLiteral(p.node.property)) props.add(p.node.property.value);
      else if (p.node.computed) index = true;
    } else if ((p.isCallExpression() || p.isNewExpression()) && p.node.callee === r.node) {
      called = true;
      if (p.node.arguments.length > 0 && p.node.arguments.every((a) => t.isNumericLiteral(a) || t.isStringLiteral(a))) numericCalls++; else otherCalls++;
    }
  }
  return { props, index, called, calledWithNumbersOnly: numericCalls > 0 && otherCalls === 0 };
}

/** 回调参数：所在函数作为某个方法调用的实参时，按方法名给参数起名 */
function callbackParamName(fn: NodePath, idx: number): string | null {
  const parent = fn.parentPath;
  if (!parent) return null;
  if (parent.isNewExpression() && t.isIdentifier(parent.node.callee, { name: 'Promise' })) return ['resolve', 'reject'][idx] ?? null;
  if (!parent.isCallExpression() || !(parent.node.arguments as t.Node[]).includes(fn.node)) return null;
  const argIdx = (parent.node.arguments as t.Node[]).indexOf(fn.node);
  const m = lastName(parent.node.callee);
  if (!m) return null;
  if (m === 'then') return argIdx === 0 ? (['result'][idx] ?? null) : (['error'][idx] ?? null);
  if (m === 'catch') return ['error'][idx] ?? null;
  if (m === 'finally') return null;
  if (ITER_METHODS.has(m)) return ['item', 'index', 'list'][idx] ?? null;
  if (m === 'reduce' || m === 'reduceRight') return ['acc', 'item', 'index', 'list'][idx] ?? null;
  if (m === 'sort') return ['a', 'b'][idx] ?? null;
  if (m === 'addEventListener' || m === 'on' || m === 'once' || m === 'off') return ['event'][idx] ?? null;
  if (m === 'replace' || m === 'replaceAll') return ['match'][idx] ?? null;
  if (m === 'setTimeout' || m === 'setInterval' || m === 'requestAnimationFrame') return null;
  return null;
}

function roleFromProps(info: ReturnType<typeof propsOf>): string | null {
  const p = info.props;
  if (p.has('exports')) return 'module';
  if (p.has('url') && (p.has('method') || p.has('headers') || p.has('baseURL'))) return 'config';
  if (p.has('data') && (p.has('status') || p.has('headers')) && !p.has('url')) return 'response';
  if (p.has('response') || (p.has('message') && p.has('stack'))) return 'error';
  if (p.has('length') && (info.index || p.has('push') || p.has('pop') || p.has('shift') || p.has('slice') || p.has('splice') || p.has('forEach') || p.has('map') || p.has('join'))) return 'list';
  if (p.has('then') && p.size <= 2) return 'promise';
  if (p.has('prototype')) return 'ctor';
  if (p.has('preventDefault') || p.has('stopPropagation') || (p.has('target') && p.has('type'))) return 'event';
  return null;
}

function nameFromInit(init: t.Node | null | undefined): string | null {
  if (!init) return null;
  if (t.isNewExpression(init)) {
    const c = lastName(init.callee);
    if (c && ABBR.has(c)) return ABBR.get(c)!;
    return readable(c) ? lowerFirst(c) : null;
  }
  if (t.isCallExpression(init)) {
    const callee = init.callee;
    if (t.isIdentifier(callee) && /^(require|requireModule|__webpack_require__)$/.test(callee.name) && init.arguments.length === 1 && (t.isNumericLiteral(init.arguments[0]) || t.isStringLiteral(init.arguments[0]))) return 'mod';
    const m = lastName(callee);
    const obj = t.isMemberExpression(callee) ? lastName(callee.object) : null;
    if (obj === 'JSON' && m === 'parse') return 'data';
    if (obj === 'JSON' && m === 'stringify') return 'json';
    if (m === 'create' && readable(obj)) return lowerFirst(obj);
    if (m && /^get[A-Z]\w*$/.test(m)) return lowerFirst(m.slice(3));
    if (m && /^(querySelector|getElementById|createElement|closest)$/.test(m)) return 'el';
    if (m && /^(querySelectorAll|getElementsByClassName|getElementsByTagName)$/.test(m)) return 'els';
    if (m === 'split') return 'parts';
    if (m && /^(join|toString|toLowerCase|toUpperCase|trim|substring|substr|slice|replace|padStart|padEnd)$/.test(m)) return 'str';
    if (m && /^(filter|map|concat|keys|values|entries|from)$/.test(m)) return 'list';
    if (m === 'then') return 'promise';
    if (m === 'bind') return 'fn';
    if (readable(m) && t.isMemberExpression(callee)) return lowerFirst(m) + 'Result';
    return null;
  }
  if (t.isMemberExpression(init)) {
    const n = lastName(init);
    return readable(n) ? lowerFirst(n) : null;
  }
  if (t.isStringLiteral(init) || t.isTemplateLiteral(init)) return 'str';
  if (t.isNumericLiteral(init)) return 'num';
  if (t.isBooleanLiteral(init)) return 'flag';
  if (t.isArrayExpression(init)) return 'list';
  if (t.isObjectExpression(init)) return 'obj';
  if (t.isFunctionExpression(init) || t.isArrowFunctionExpression(init)) return 'fn';
  if (t.isThisExpression(init)) return 'self';
  // 别名 var a = b：沿用 b 的名字（去掉数字后缀），重名时由调用方加编号；原来加 Ref 后缀，链式别名会变成 fnRefRefRef
  if (t.isIdentifier(init) && readable(init.name)) return init.name === 'window' ? 'win' : lowerFirst(init.name.replace(/_?\d+$/, '')) || 'val';
  return null;
}

/** 函数声明：被赋给某个属性（obj.name = fn）时取属性名 */
function functionDeclName(b: Binding): string | null {
  for (const r of b.referencePaths) {
    const p = r.parentPath;
    if (p?.isAssignmentExpression() && p.node.right === r.node) {
      const n = lastName(p.node.left);
      if (readable(n)) return lowerFirst(n);
    }
    if (p?.isObjectProperty() && p.node.value === r.node) {
      const k = t.isIdentifier(p.node.key) ? p.node.key.name : t.isStringLiteral(p.node.key) ? p.node.key.value : null;
      if (readable(k)) return lowerFirst(k);
    }
  }
  return null;
}

function hintFor(b: Binding): string {
  const kind = b.kind as string;
  if (kind === 'param') {
    const fn = b.scope.path;
    const params = (fn.node as any).params as t.Node[] | undefined;
    const idx = params ? params.findIndex((p) => p === b.identifier || (t.isAssignmentPattern(p) && p.left === b.identifier)) : -1;
    if (idx >= 0) {
      const cb = callbackParamName(fn, idx);
      if (cb) return cb;
      // webpack 模块工厂 function (module, exports, require)：第一个参数读 .exports
      const first = params && t.isIdentifier(params[0]) ? b.scope.getBinding((params[0] as t.Identifier).name) : undefined;
      if (first && idx <= 2 && propsOf(first).props.has('exports')) return ['module', 'exports', 'require'][idx];
    }
    const info = propsOf(b);
    if (info.calledWithNumbersOnly && !info.props.size) return 'require';
    const role = roleFromProps(info);
    if (role) return role;
    if (info.called && !info.props.size) return 'callback';
    return 'arg' + (idx >= 0 ? idx + 1 : '');
  }
  if (b.path.parentPath?.isCatchClause() || b.path.isCatchClause()) return 'err';
  if (kind === 'hoisted' || b.path.isFunctionDeclaration()) return functionDeclName(b) ?? (propsOf(b).calledWithNumbersOnly ? 'requireModule' : 'fn');
  if (kind === 'local') return 'fn';
  const info = propsOf(b);
  const role = roleFromProps(info);
  if (role) return role;
  if (b.path.isVariableDeclarator()) {
    const n = nameFromInit(b.path.node.init);
    if (n) return n;
    // 没有初值、只在后面赋一次值的：按那次赋的值起名
    if (!b.path.node.init && b.constantViolations.length === 1) {
      const v = b.constantViolations[0];
      if (v.isAssignmentExpression({ operator: '=' })) { const m = nameFromInit(v.node.right); if (m) return m; }
    }
  }
  if (info.called) return 'fn';
  return 'val';
}

/** 新名字在这个绑定的作用域里能用：本层与上层没有同名绑定，每处引用的位置都不会被内层同名绑定遮蔽，也不是用到的全局名字或保留字 */
const inside = (n: t.Node | null | undefined, block: t.Node): boolean =>
  !!n && typeof n.start === 'number' && typeof n.end === 'number' && typeof block.start === 'number' && typeof block.end === 'number' && n.start >= block.start && n.end <= block.end;

/**
 * 新名字能用：不是保留字或用到的全局名字；本作用域没有同名绑定；
 * 上层的同名绑定可以被遮蔽，但它在这个作用域里不能有引用或赋值（否则那些地方会改指到这个绑定）；
 * 这个绑定的每处引用、赋值所在的位置，不能有更内层的同名绑定（否则会被遮蔽）
 */
function usable(name: string, b: Binding, freeNames: Set<string>): boolean {
  if (RESERVED.has(name) || freeNames.has(name)) return false;
  if (b.scope.hasOwnBinding(name)) return false;
  const block = b.scope.block;
  const outer = b.scope.parent?.getBinding(name);
  if (outer) {
    if (outer.referencePaths.some((r) => inside(r.node, block))) return false;
    if (outer.constantViolations.some((v) => inside(v.node, block))) return false;
  }
  const shadowedAt = (sc: Scope): boolean => { const f = sc.getBinding(name); return !!f && f !== outer && f.scope !== b.scope; };
  for (const r of b.referencePaths) if (shadowedAt(r.scope)) return false;
  for (const v of b.constantViolations) if (shadowedAt(v.scope)) return false;
  return true;
}

function renameBinding(b: Binding, from: string, to: string): void {
  const fix = (id: t.Identifier, path: NodePath | null): void => {
    if (id.name !== from) return;
    // 简写属性 { a } 改名后要写成 { a: newName }，属性名不能跟着变
    const parent = path?.parentPath;
    if (parent?.isObjectProperty() && parent.node.shorthand && parent.node.value === id) {
      parent.node.shorthand = false;
      parent.node.key = t.identifier(from);
    }
    id.name = to;
  };
  fix(b.identifier, b.path);
  for (const r of b.referencePaths) if (t.isIdentifier(r.node)) fix(r.node, r);
  for (const v of b.constantViolations) {
    const ids = (v as any).getBindingIdentifiers?.() as Record<string, t.Identifier | t.Identifier[]> | undefined;
    const got = ids?.[from];
    for (const id of Array.isArray(got) ? got : got ? [got] : []) fix(id, null);
    // var 重复声明：constantViolations 里是声明项本身
    if (v.isVariableDeclarator() && t.isIdentifier(v.node.id)) fix(v.node.id, v);
  }
  const scope = b.scope as Scope & { bindings: Record<string, Binding> };
  delete scope.bindings[from];
  scope.bindings[to] = b;
}

export function applyReadableNames(ast: File): ReadableRename[] {
  (traverse as any).cache?.clear?.();
  // 含直接 eval / with 的函数（含外层）：里面的名字可能被按字符串引用，不改
  const dynamicFns = new Set<t.Node>();
  const fnStack: t.Node[] = [];
  const freeNames = new Set<string>();
  const scopes: Scope[] = [];
  const seenScopes = new Set<Scope>();
  traverse(ast as any, {
    Function: { enter(p: any) { fnStack.push(p.node); }, exit() { fnStack.pop(); } },
    WithStatement() { for (const f of fnStack) dynamicFns.add(f); },
    Identifier(p: any) {
      if (p.node.name === 'eval') for (const f of fnStack) dynamicFns.add(f);
      if (p.isReferencedIdentifier() && !p.scope.getBinding(p.node.name)) freeNames.add(p.node.name);
    },
    Scopable(p: any) { if (!seenScopes.has(p.scope)) { seenScopes.add(p.scope); scopes.push(p.scope); } },
  } as any);
  const out: ReadableRename[] = [];
  // 由外到内：外层先取名，内层取名时能看到外层已用的名字
  for (const scope of scopes) {
    if (scope.path.isProgram()) continue;
    const fnBlock = scope.getFunctionParent()?.block ?? null;
    if (!fnBlock || dynamicFns.has(fnBlock)) continue;
    for (const [name, b] of Object.entries((scope as any).bindings as Record<string, Binding>)) {
      if (!OBF.test(name) || b.identifier.name !== name) continue;
      const base = hintFor(b);
      let candidate = base;
      for (let k = 2; !usable(candidate, b, freeNames); k++) candidate = base + (/\d$/.test(base) ? '_' : '') + k;
      const derivedStart = typeof b.identifier.start === 'number' ? b.identifier.start : null;
      renameBinding(b, name, candidate);
      out.push({ original: name, renamedTo: candidate, derivedStart });
    }
  }
  return out;
}
