/**
 * 页面全局变量：脚本里按全局变量读取、却没有在这个脚本里声明的名字。
 *
 * 2026-12-04 用户（mashangpa 第 8 题）：「Gas 的值是 "headers"，为什么没有解出来？」页面运行时用算出来的名字把常量挂到 window 上
 * （Gas = "headers"、Has = "data"、mas = "Content-Type"……；源码里只有 _0x416a83[Gas] 这样的使用，没有声明，字符串数组里也没有），
 * 原来的定值规则只看脚本里声明的变量。这里找出这些名字，断点时（或不下断点时在脚本的执行上下文里）只读地读出值，
 * 还原视图把读取处换成值；规则与来自页面的定值相同（第一次读到就换，名字或值像每次生成的不换，重新加载或同一次加载里读到不同的值撤回）。
 *
 * 只认这样的读取：任何作用域里都没有这个名字的声明；所在的函数链上没有 with、没有直接 eval（它们能在运行时引入同名的局部变量）；
 * 这个脚本里从不给它赋值（赋值、自增、for-in 左边、delete、window.X = …）。页面里只读取「全局对象自己的数据属性、值是字符串、数字或布尔」的：
 * 浏览器自带的 name、origin、innerWidth 这类是访问器属性，undefined、NaN、Infinity 不可写，都不算。
 */
import { traverse, t } from './transforms/_common.js';
import type { File } from '@babel/types';
import { parseCode } from './parser.js';

/** 不读的名字：语言内置与常见的浏览器全局对象（运行时也会被「数据属性、原始值」筛掉，这里只是少读一些） */
const SKIP = new Set([
  'undefined', 'NaN', 'Infinity', 'arguments', 'eval', 'globalThis', 'window', 'self', 'top', 'parent', 'frames', 'document', 'location',
  'navigator', 'console', 'history', 'screen', 'performance', 'crypto', 'localStorage', 'sessionStorage', 'Object', 'Array', 'String',
  'Number', 'Boolean', 'Symbol', 'BigInt', 'Math', 'JSON', 'Date', 'RegExp', 'Error', 'TypeError', 'RangeError', 'SyntaxError', 'Promise',
  'Map', 'Set', 'WeakMap', 'WeakSet', 'Proxy', 'Reflect', 'Function', 'parseInt', 'parseFloat', 'isNaN', 'isFinite', 'encodeURIComponent',
  'decodeURIComponent', 'encodeURI', 'decodeURI', 'escape', 'unescape', 'atob', 'btoa', 'setTimeout', 'setInterval', 'clearTimeout',
  'clearInterval', 'requestAnimationFrame', 'fetch', 'XMLHttpRequest', 'Uint8Array', 'Int8Array', 'Uint16Array', 'Int16Array',
  'Uint32Array', 'Int32Array', 'Float32Array', 'Float64Array', 'ArrayBuffer', 'DataView', 'TextEncoder', 'TextDecoder', 'WebAssembly',
  'alert', 'confirm', 'prompt', 'require', 'module', 'exports', 'define', '$', 'jQuery',
]);

const GLOBAL_OBJECTS = new Set(['window', 'self', 'globalThis', 'top', 'parent', 'frames']);

/**
 * 这个函数（或整个脚本）自己的代码里有没有直接 eval（不看嵌套函数：嵌套函数里的 eval 只能给那个函数加变量）。
 * 直接 eval 能在运行时给所在函数加同名的 var，遮住全局变量，这个函数里和它里面的读取都不认
 */
function hasDirectEval(block: t.Node, cache: WeakMap<t.Node, boolean>): boolean {
  let r = cache.get(block);
  if (r !== undefined) return r;
  r = false;
  const walk = (n: any, top: boolean): void => {
    if (r || !n || typeof n.type !== 'string') return;
    if (!top && t.isFunction(n)) return;
    if (t.isCallExpression(n) && t.isIdentifier(n.callee, { name: 'eval' })) { r = true; return; }
    for (const k of (t.VISITOR_KEYS as Record<string, string[]>)[n.type] ?? []) {
      const c = n[k];
      if (Array.isArray(c)) { for (const x of c) walk(x, false); } else walk(c, false);
    }
  };
  walk(block, true);
  cache.set(block, r);
  return r;
}

/** 这个标识符是不是在读一个页面全局变量（没有声明、不在 with 里、所在函数链上没有直接 eval、不是 typeof / delete 的操作数） */
export function readsFreeGlobal(p: any, dynamicCache: WeakMap<t.Node, boolean>): boolean {
  const name = p.node.name as string;
  if (SKIP.has(name) || !p.isReferencedIdentifier() || p.scope.getBinding(name)) return false;
  const up = p.parentPath;
  if (up?.isUnaryExpression({ operator: 'typeof' }) || up?.isUnaryExpression({ operator: 'delete' })) return false;
  // with (o) { … } 里面（含里面定义的函数）的名字可能是 o 的字段
  if (p.findParent((x: any) => x.key === 'body' && x.parentPath?.isWithStatement())) return false;
  for (let s = p.scope; s; s = s.parent) {
    if ((s.path.isFunction() || s.path.isProgram()) && hasDirectEval(s.block, dynamicCache)) return false;
  }
  return true;
}

/** 字符串字面量、没有插值的模板、字符串字面量相加：静态的代码文本；不是时 null */
function staticString(n: any): string | null {
  if (t.isStringLiteral(n)) return n.value;
  if (t.isTemplateLiteral(n) && n.expressions.length === 0) return n.quasis.map((q: any) => q.value.cooked ?? q.value.raw).join('');
  if (t.isBinaryExpression(n) && n.operator === '+') { const a = staticString(n.left); const b = a === null ? null : staticString(n.right); return a !== null && b !== null ? a + b : null; }
  return null;
}
const EVAL_HOSTS = new Set(['window', 'self', 'globalThis']);
/** eval 调用（直接 eval、window.eval、(0, eval)）的被调用者 */
function isEvalCallee(p: any): boolean {
  const c = p.node.callee;
  if (t.isIdentifier(c, { name: 'eval' })) return !p.scope.getBinding('eval');
  if (t.isMemberExpression(c) && !c.computed && t.isIdentifier(c.property, { name: 'eval' }) && t.isIdentifier(c.object) && EVAL_HOSTS.has(c.object.name)) return true;
  if (t.isSequenceExpression(c)) { const last = c.expressions[c.expressions.length - 1]; return t.isIdentifier(last, { name: 'eval' }) && !p.scope.getBinding('eval'); }
  return false;
}

/**
 * 脚本里给哪些全局名字写过值（赋值、自增、for-in 左边、delete、window.X = …）。
 * 2026-12-04 DeepSeek 复核问题 3：嵌套函数里的 eval("Gas = 'other'") 也能给全局变量赋值。eval、Function、setTimeout 的参数是写死的字符串时，
 * 解析这段代码，里面写的名字（以及 eval 在顶层声明的 var / function）一并算写过；参数是运行时拼出来的看不出写了什么，
 * 和别的脚本改它一样，靠下次断点或重新加载读到不同的值撤回
 */
export function writtenGlobals(ast: File, depth = 0): Set<string> {
  const out = new Set<string>();
  const fromCode = (code: string, asFunctionBody: boolean): void => {
    if (depth >= 3 || code.length > 200_000) return;
    let sub: File;
    try { sub = parseCode(asFunctionBody ? '(function(){' + code + '\n})' : code) as File; } catch { return; }
    for (const n of writtenGlobals(sub, depth + 1)) out.add(n);
    if (asFunctionBody) return;
    // eval 的代码在顶层声明的 var / function：在全局执行时就是给全局变量赋值
    for (const st of sub.program.body) {
      if (t.isVariableDeclaration(st) && st.kind === 'var') for (const d of st.declarations) for (const name of Object.keys(t.getBindingIdentifiers(d.id))) out.add(name);
      else if (t.isFunctionDeclaration(st) && st.id) out.add(st.id.name);
    }
  };
  const codeArgs = (p: any): void => {
    const c = p.node.callee;
    const args = p.node.arguments;
    if (!args.length) return;
    if (p.isCallExpression() && isEvalCallee(p)) { const s = staticString(args[0]); if (s !== null) fromCode(s, false); return; }
    const name = t.isIdentifier(c) ? c.name : t.isMemberExpression(c) && !c.computed && t.isIdentifier(c.property) && t.isIdentifier(c.object) && EVAL_HOSTS.has(c.object.name) ? c.property.name : null;
    if (!name || p.scope.getBinding(name)) return;
    if (name === 'Function') { const s = staticString(args[args.length - 1]); if (s !== null) fromCode(s, true); }
    else if ((name === 'setTimeout' || name === 'setInterval') && p.isCallExpression()) { const s = staticString(args[0]); if (s !== null) fromCode(s, false); }
  };
  const freeIds = (p: any) => {
    const ids = p.getBindingIdentifiers ? p.getBindingIdentifiers() : {};
    for (const name of Object.keys(ids)) if (!p.scope.getBinding(name)) out.add(name);
  };
  const memberOfGlobal = (n: any) => {
    if (!t.isMemberExpression(n) || !t.isIdentifier(n.object) || !GLOBAL_OBJECTS.has(n.object.name)) return;
    if (!n.computed && t.isIdentifier(n.property)) out.add(n.property.name);
    else if (t.isStringLiteral(n.property)) out.add(n.property.value);
  };
  traverse(ast as any, {
    AssignmentExpression(p: any) { freeIds(p.get('left')); memberOfGlobal(p.node.left); },
    UpdateExpression(p: any) {
      if (t.isIdentifier(p.node.argument) && !p.scope.getBinding(p.node.argument.name)) out.add(p.node.argument.name);
      memberOfGlobal(p.node.argument);
    },
    'ForInStatement|ForOfStatement'(p: any) { if (!t.isVariableDeclaration(p.node.left)) freeIds(p.get('left')); },
    UnaryExpression(p: any) {
      if (p.node.operator !== 'delete') return;
      if (t.isIdentifier(p.node.argument)) out.add(p.node.argument.name);
      memberOfGlobal(p.node.argument);
    },
    'CallExpression|NewExpression'(p: any) { codeArgs(p); },
  } as any);
  return out;
}

/** 脚本里按页面全局变量读取、从不写的名字（按读取次数从多到少，最多 limit 个） */
export function freeGlobalReads(ast: File, limit = 300): string[] {
  const written = writtenGlobals(ast);
  const counts = new Map<string, number>();
  const cache = new WeakMap<t.Node, boolean>();
  traverse(ast as any, {
    Identifier(p: any) {
      const name = p.node.name as string;
      if (written.has(name) || !readsFreeGlobal(p, cache)) return;
      counts.set(name, (counts.get(name) ?? 0) + 1);
    },
  } as any);
  return [...counts].sort((a, b) => b[1] - a[1]).slice(0, limit).map(([n]) => n);
}

export type GlobalValueKind = 'string' | 'number' | 'boolean';
/**
 * from：script = 别的脚本顶层的 let / const / class（全局词法绑定，不在 window 上）；没有时是 window 自己的数据属性。
 * 2026-12-04 DeepSeek 复核问题 1：两种来源分开写明，不再一律说「挂在 window 上」
 */
export interface GlobalValue { name: string; value: string; kind: GlobalValueKind; truncated: boolean; from?: 'script' }

/** 字符串太长不读全（与断点读变量的上限相同量级）；读到的超长值不换成字面量 */
const MAX_CHARS = 4000;

/**
 * 只读地读这些全局变量的表达式（断点处 evaluateOnCallFrame / 不暂停时 Runtime.evaluate，都带 throwOnSideEffect）：
 * 只取全局对象自己的、可写的数据属性，值是字符串、有限数字或布尔；不调用 getter
 */
/** 要在页面里核对的两边（顶层名字的成员读取、它指向的名字），例如 dd.a 与 CryptoJS */
export interface AliasPair { left: string; right: string; /** 日志里怎么说这一对；没有时写两边 */ label?: string }
export const aliasPairKey = (p: AliasPair): string => p.left + ' === ' + p.right;
/** 每一对各得一个字符：1 相等，0 不相等，? 现在读不到（脚本还没执行到、名字不在全局上、两边都还没有值） */
export function aliasPairsExpression(pairs: AliasPair[]): string {
  return '(function(t){return ""' + pairs.map((p) => '+t(function(){return ' + p.left + '},function(){return ' + p.right + '})').join('')
    + '})(function(a,b){try{var x=a(),y=b();return x===undefined||y===undefined?"?":x===y?"1":"0"}catch(e){return "?"}})';
}

export function globalValuesExpression(names: string[]): string {
  const safe = names.filter((n) => /^[A-Za-z_$][\w$]*$/.test(n));
  return '(function(n){var g=globalThis,o={};for(var i=0;i<n.length;i++){var d=Object.getOwnPropertyDescriptor(g,n[i]);'
    + 'if(!d||!("value" in d)||d.writable===false)continue;var v=d.value,k=typeof v;'
    + 'if(k==="string"){o[n[i]]=[k,v.length>' + MAX_CHARS + '?v.slice(0,' + MAX_CHARS + '):v,v.length>' + MAX_CHARS + ']}'
    + 'else if(k==="boolean"||(k==="number"&&isFinite(v))){o[n[i]]=[k,String(v),false]}}return JSON.stringify(o)})('
    + JSON.stringify(safe) + ')';
}

/** 解析上面表达式的结果（JSON 字符串） */
export function parseGlobalValues(raw: unknown): GlobalValue[] {
  if (typeof raw !== 'string') return [];
  let o: any;
  try { o = JSON.parse(raw); } catch { return []; }
  if (!o || typeof o !== 'object') return [];
  const out: GlobalValue[] = [];
  for (const [name, v] of Object.entries(o)) {
    if (!Array.isArray(v) || v.length < 3) continue;
    const [kind, value, truncated] = v as [unknown, unknown, unknown];
    if ((kind === 'string' || kind === 'number' || kind === 'boolean') && typeof value === 'string') out.push({ name, value, kind, truncated: truncated === true });
  }
  return out;
}
