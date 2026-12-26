/**
 * 标准内置的对象、函数在哪条路径上（Array.prototype.push）。页面里的函数是浏览器自带的时，按 V8 给的名字找到候选，再在页面里用 === 核对。
 * 从插件自己的环境里列出来，和页面是同一个 V8。
 */
export interface BuiltinPath { keys: string[] }

const TYPED = ['Int8Array', 'Uint8Array', 'Uint8ClampedArray', 'Int16Array', 'Uint16Array', 'Int32Array', 'Uint32Array', 'Float32Array', 'Float64Array', 'BigInt64Array', 'BigUint64Array'];
const ROOTS = ['Object', 'Function', 'Array', 'String', 'Number', 'Boolean', 'Symbol', 'BigInt', 'Math', 'JSON', 'Reflect', 'Date', 'RegExp', 'Error', 'AggregateError', 'EvalError', 'RangeError', 'ReferenceError', 'SyntaxError', 'TypeError', 'URIError',
  'Map', 'Set', 'WeakMap', 'WeakSet', 'WeakRef', 'Promise', 'Proxy', 'ArrayBuffer', 'DataView', 'Atomics', ...TYPED,
  'parseInt', 'parseFloat', 'isNaN', 'isFinite', 'encodeURI', 'encodeURIComponent', 'decodeURI', 'decodeURIComponent', 'escape', 'unescape', 'eval'];

const byName = new Map<string, BuiltinPath[]>();
/** 不是函数的：各个原型、Math、JSON……，和页面的全局对象 */
export const BUILTIN_OBJECTS: BuiltinPath[] = [{ keys: ['globalThis'] }];

const isObject = (v: unknown): v is object => (typeof v === 'object' && v !== null) || typeof v === 'function';
function add(keys: string[], v: unknown): void {
  if (typeof v === 'function') {
    const list = byName.get(v.name) ?? [];
    list.push({ keys });
    byName.set(v.name, list);
  } else if (isObject(v)) BUILTIN_OBJECTS.push({ keys });
}
/** 自己的（inherited：连同继承来的）函数。读 getter 会执行它，不读 */
function addMembers(at: string[], o: object, inherited: boolean): void {
  for (let p: object | null = o; p && p !== Object.prototype && p !== Function.prototype; p = inherited ? Object.getPrototypeOf(p) as object | null : null) {
    for (const k of Reflect.ownKeys(p)) {
      const v = Object.getOwnPropertyDescriptor(p, k)?.value as unknown, key = typeof k === 'string' ? k : /^Symbol\(Symbol\.(\w+)\)$/.exec(String(k))?.[1];
      if (typeof v === 'function' && key && k !== 'constructor') add([...at, typeof k === 'string' ? k : '@@' + key], v);
    }
  }
}
for (const root of ROOTS) {
  const v = (globalThis as any)[root] as unknown;
  if (!isObject(v)) continue;
  add([root], v);
  addMembers([root], v, false);
  const proto = (v as any).prototype as unknown;
  if (typeof v === 'function' && isObject(proto)) { if (typeof proto === 'object') BUILTIN_OBJECTS.push({ keys: [root, 'prototype'] }); addMembers([root, 'prototype'], proto, TYPED.includes(root)); }
}
for (const p of Object.getOwnPropertyNames(Object.prototype)) { const v = Object.getOwnPropertyDescriptor(Object.prototype, p)?.value as unknown; if (typeof v === 'function' && p !== 'constructor') add(['Object', 'prototype', p], v); }
for (const p of ['apply', 'bind', 'call', 'toString']) add(['Function', 'prototype', p], (Function.prototype as any)[p]);

/** 名字是 name 的标准内置函数 */
export const builtinNamed = (name: string): BuiltinPath[] => byName.get(name) ?? [];
/** 写成代码 */
export const pathCode = (p: BuiltinPath): string => p.keys.map((k, i) => (k.startsWith('@@') ? '[Symbol.' + k.slice(2) + ']' : (i ? '.' : '') + k)).join('');
