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
 * 2026-12-01 用户：「这个 val 之前不是 requestBody 吗……转义成 val 根本看不懂」「语义转换还得改进，多参考 Skill」。
 * 只看声明处的初值（= null → val）不够：先看值流向哪里、再看所有赋值（见 usageOf、hintFor）。按 Skill 的请求传输与加解密词汇：
 *   ⓪发请求的地方：类 ajax 选项（有 url，再有 type / method / dataType / contentType / success / headers / data / body 之一）的 data / body，
 *     fetch(url, { body })、xhr.send(x)、$.post / axios.post(url, x) 的第二个参数 → requestBody；同样位置的 url → url，headers → headers；
 *     JSON.stringify(x)、String(x)、encodeURIComponent(x) 包一层也算；赋成这个选项对象本身的 → requestOptions；
 *     ajax 选项里 success(data, textStatus, jqXHR) / error(jqXHR, textStatus, errorThrown) / complete / beforeSend 的参数；
 *   按读取键的调用起名：x.cookie("GuestId")、getItem("token")、getAttribute("data-id")、getCookie / getQueryString("k") → guestId、token……；
 *   作为对象字段的值（Sign: x → sign，async: x → isAsync）；所有赋值里取最有信息的那个（= 0 之后 = options.dataVer → dataVer）；
 *   交给 JSON.stringify 的参数 → params；加解密：.encrypt(…) → encrypted，.decrypt(…) → decrypted，md5 / sha* / hmac → digest，btoa → base64Str。
 * 安全条件：脚本顶层的变量不动（是全局属性）；所在函数里有直接 eval 或 with 的不动（可能按名字引用）；
 * 新名字在这个作用域及上层都没有同名绑定、在每一处引用的位置都不会被内层同名绑定遮蔽、也不是代码里用到的全局名字或保留字；
 * 2026-12-02（DeepSeek 复核 weiling：外层模块对象与 init 里的状态对象都叫 obj2，三个不同的参数都叫 arg1）：也不与外层已有的名字、
 * 内层不改名的变量同名——同一条作用域链上不出现两个同名变量，读的人不用分辨指的是哪一个。
 * 只改这个绑定自己的声明、引用与赋值处，代价与引用数成正比（不用 scope.rename，它每次都要遍历整个作用域）。
 */
import * as t from '@babel/types';
import type { NodePath, Binding, Scope } from '@babel/traverse';
import type { File } from '@babel/types';
import { traverse } from './transforms/_common.js';
import { freshScopes, someNode } from './quick-walk.js';
import { evalStringInfo, isDirectEvalCall } from './eval-scope.js';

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
  // 2026-12-02（weiling）：x.onload = function (e) {…}、xhr.onerror = …：事件处理函数的参数是事件；window.onerror 的参数是 (message, source, lineno, colno, error)
  if (parent.isAssignmentExpression({ operator: '=' }) && parent.node.right === fn.node && t.isMemberExpression(parent.node.left)) {
    const prop = lastName(parent.node.left);
    if (prop && /^on[a-z]+$/.test(prop)) {
      const obj = lastName(parent.node.left.object);
      if (prop === 'onerror' && (obj === 'window' || obj === 'self' || obj === 'globalThis')) return ['message', 'source', 'lineno', 'colno', 'error'][idx] ?? null;
      return idx === 0 ? 'event' : null;
    }
  }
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

/** 只有字符串才有的方法（slice、indexOf、split 数组也有，不算） */
const STRING_ONLY_PROPS = ['charCodeAt', 'charAt', 'codePointAt', 'toUpperCase', 'toLowerCase', 'substr', 'substring', 'trim', 'trimStart', 'trimEnd', 'padStart', 'padEnd', 'localeCompare', 'normalize'];

/** 只有页面元素（DOM 节点）才有的属性和方法 */
const DOM_NODE_PROPS = ['parentNode', 'appendChild', 'removeChild', 'insertBefore', 'setAttribute', 'getAttribute', 'removeAttribute', 'clearAttributes', 'classList', 'innerHTML', 'childNodes', 'nodeType', 'tagName'];

/** 初始值是 document.createElement("script") 这类：按标签起名（script、img、iframe；a 叫 anchor）；标签不是字面量或不能当名字时叫 el；不是这类初始值时 null */
function elementName(values: t.Node[]): string | null {
  if (values.length === 0) return null;
  let tag: string | null | undefined;
  for (const v of values) {
    if (!t.isCallExpression(v) || !t.isMemberExpression(v.callee) || lastName(v.callee) !== 'createElement') return null;
    const a = v.arguments[0];
    const name = t.isStringLiteral(a) ? a.value.toLowerCase() : null;
    tag = tag === undefined ? name : tag === name ? tag : null;
  }
  if (tag === 'a') return 'anchor';
  return tag && /^[a-z][a-z0-9]+$/.test(tag) && t.isValidIdentifier(tag) ? tag : 'el';
}

/**
 * 2026-12-04：断点时读到的对象自有字段名（按派生源码里声明的起点给出）。按属性猜角色时并进去：代码里只读了 .headers、.data，
 * 断点时这个对象有 url、method，就是请求配置（config），不是返回结果
 */
let observedKeysAt: ((derivedStart: number) => Set<string> | undefined) | null = null;
function roleOf(info: ReturnType<typeof propsOf>, b: Binding): string | null {
  const st = b.identifier.start;
  const extra = observedKeysAt && typeof st === 'number' ? observedKeysAt(st) : undefined;
  if (!extra || !extra.size) return roleFromProps(info);
  return roleFromProps({ ...info, props: new Set([...info.props, ...extra]) });
}

function roleFromProps(info: ReturnType<typeof propsOf>): string | null {
  const p = info.props;
  if (p.has('exports')) return 'module';
  // jQuery（$）：读 .ajax，或同时读 .extend 与 .each（2026-12-01）
  if (p.has('ajax') || (p.has('extend') && p.has('each'))) return 'jq';
  // 2026-12-02（3conline 的 JSONP）：<script> 元素也有 onreadystatechange（旧 IE）、readyState、onload，同时读 parentNode、clearAttributes 这类
  // 节点属性又不调 open / send 的是页面元素，不是 XMLHttpRequest
  if (!(p.has('open') && p.has('send')) && DOM_NODE_PROPS.some((k) => p.has(k))) return 'el';
  // 2026-12-02（weiling）：XMLHttpRequest 也读 .response，原来被当成 axios 的错误对象叫 error
  if ((p.has('open') && p.has('send')) || p.has('setRequestHeader') || p.has('onreadystatechange') || p.has('getResponseHeader') || p.has('responseText')) return 'xhr';
  if (p.has('url') && (p.has('method') || p.has('headers') || p.has('baseURL'))) return 'config';
  // 2026-12-04 用户（mashangpa）：请求拦截器里的请求配置只读写了 .headers、.data，被叫成 response——请求配置同样有 data、headers。
  // 返回结果要读到 status / statusText 才算
  if (p.has('data') && (p.has('status') || p.has('statusText')) && !p.has('url') && !p.has('method')) return 'response';
  if (p.has('response') || (p.has('message') && p.has('stack'))) return 'error';
  // 2026-12-02（导出函数时看到 function _0x1a3f(options) { … options.charCodeAt(i) … }）：调字符串才有的方法的是字符串
  if (STRING_ONLY_PROPS.some((k) => p.has(k))) return 'str';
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
  // 比较、取反、以比较结尾的 && / ||：真假值（2026-12-01：qccqcc 的 _0x2e25c3 = x && qccrkeys[0] == "1" 原来叫 val3）
  const boolish = (n: t.Node): boolean => (t.isBinaryExpression(n) && /^(==|!=|===|!==|<|>|<=|>=|instanceof|in)$/.test(n.operator)) || t.isUnaryExpression(n, { operator: '!' }) || (t.isLogicalExpression(n) && n.operator !== '??' && boolish(n.right));
  if (boolish(init)) return 'flag';
  if (t.isThisExpression(init)) return 'self';
  // 别名 var a = b：沿用 b 的名字（去掉数字后缀），重名时由调用方加编号；原来加 Ref 后缀，链式别名会变成 fnRefRefRef
  if (t.isIdentifier(init) && readable(init.name)) return init.name === 'window' ? 'win' : lowerFirst(init.name.replace(/_?\d+$/, '')) || 'val';
  return null;
}

/**
 * 函数按做的事起名（2026-12-01，Skill 的加解密词汇）：函数体里调了 AES / RSA 的加解密、签名、摘要。
 * 只看这个函数自己的函数体（不进嵌套函数），看不出来返回 null
 */
function fnRoleName(fn: t.Node | null | undefined): string | null {
  if (!fn || !(t.isFunctionExpression(fn) || t.isArrowFunctionExpression(fn) || t.isFunctionDeclaration(fn))) return null;
  let aes = false, rsa = false, enc = false, dec = false, sign = false, verify = false, hash = false;
  const scan = (n: t.Node): void => {
    t.traverseFast(n as any, (x: any) => {
      if (x !== fn && (t.isFunctionExpression(x) || t.isArrowFunctionExpression(x) || t.isFunctionDeclaration(x))) return;
      if (t.isMemberExpression(x) || t.isIdentifier(x)) {
        const nm = t.isIdentifier(x) ? x.name : lastName(x);
        if (nm === 'AES' || nm === 'DES' || nm === 'TripleDES' || nm === 'SM4') aes = true;
        if (nm === 'JSEncrypt' || nm === 'RSAKey' || nm === 'KEYUTIL' || /RSA/.test(String(nm))) rsa = true;
      }
      if (t.isStringLiteral(x) && /RSA/i.test(x.value)) rsa = true;
      if (t.isNewExpression(x) && /Signature$/.test(String(lastName(x.callee)))) sign = true;
      if (!t.isCallExpression(x)) return;
      const m = lastName(x.callee);
      if (!m) return;
      if (m === 'encrypt') enc = true;
      else if (m === 'decrypt') dec = true;
      else if (m === 'sign' || m === 'signString') sign = true;
      else if (m === 'verify') verify = true;
      else if (/^(md5|sha1|sha256|sha512|SHA1|SHA256|SHA512|MD5|HmacSHA256|HmacSHA1|HmacMD5)$/.test(m)) hash = true;
    });
  };
  scan(fn);
  const algo = aes ? 'aes' : rsa ? 'rsa' : '';
  if (sign) return algo === 'rsa' ? 'rsaSign' : 'makeSign';
  if (verify) return 'verifySign';
  if (enc && !dec) return algo ? algo + 'Encrypt' : 'encrypt';
  if (dec && !enc) return algo ? algo + 'Decrypt' : 'decrypt';
  if (hash) return 'hash';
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

/** 对象字面量的键名 */
const keyOf = (p: t.ObjectProperty | t.ObjectMethod): string | null => (t.isIdentifier(p.key) && !p.computed ? p.key.name : t.isStringLiteral(p.key) ? p.key.value : null);
const keysOf = (o: t.ObjectExpression): Set<string> => { const k = new Set<string>(); for (const p of o.properties) if (t.isObjectProperty(p) || t.isObjectMethod(p)) { const n = keyOf(p); if (n) k.add(n); } return k; };
/** 类 ajax 请求选项：有 url，再有 type / method / dataType / contentType / success / headers / data / body 之一 */
function isRequestOptions(o: t.ObjectExpression): boolean {
  const k = keysOf(o);
  return k.has('url') && ['type', 'method', 'dataType', 'contentType', 'success', 'headers', 'data', 'body'].some((x) => k.has(x));
}
/** fetch(url, { … }) 的第二个参数 */
const isFetchOptions = (op: NodePath): boolean => {
  const c = op.parentPath;
  return !!c && c.isCallExpression() && c.node.arguments[1] === op.node && lastName(c.node.callee) === 'fetch';
};
/** 把值原样或换个写法交出去：JSON.stringify(x)、String(x)、encodeURIComponent(x)、x.toString() */
function unwrapPassthrough(r: NodePath): NodePath {
  let cur = r;
  for (let k = 0; k < 3; k++) {
    const p = cur.parentPath;
    if (!p) break;
    if (p.isCallExpression() && p.node.arguments[0] === cur.node) {
      const c = p.node.callee;
      const m = lastName(c);
      const obj = t.isMemberExpression(c) ? lastName(c.object) : null;
      if ((obj === 'JSON' && m === 'stringify') || (t.isIdentifier(c) && /^(String|encodeURIComponent|encodeURI|escape)$/.test(c.name))) { cur = p; continue; }
    }
    if (p.isMemberExpression() && p.node.object === cur.node && lastName(p.node) === 'toString' && p.parentPath?.isCallExpression()) { cur = p.parentPath; continue; }
    break;
  }
  return cur;
}
/** 键名 → 变量名：GuestId → guestId，IV → iv，app-guestid → appGuestid；与关键字撞名的加前后缀 */
function keyToName(key: string, isBool = false): string | null {
  const parts = key.split(/[^A-Za-z0-9]+/).filter(Boolean);
  if (!parts.length) return null;
  let n = parts.map((w, i) => {
    const lw = /^[A-Z0-9]+$/.test(w) ? w.toLowerCase() : w;
    return i === 0 ? lowerFirst(lw) : lw[0].toUpperCase() + lw.slice(1);
  }).join('');
  if (/^\d/.test(n)) n = 'v' + n;
  if (!/^[A-Za-z][A-Za-z0-9]{0,30}$/.test(n)) return null;
  if (RESERVED.has(n) || CONTEXTUAL.has(n)) n = isBool ? 'is' + n[0].toUpperCase() + n.slice(1) : n + 'Value';
  return n;
}
const CONTEXTUAL = new Set(['async', 'await', 'get', 'set', 'of', 'static', 'let', 'yield', 'type', 'from', 'as']);

/**
 * 按值流向哪里起名（比初值可靠）：发请求的位置（requestBody / url / headers），作为对象字段的值（字段名），交给 JSON.stringify（参数叫 params）
 */
function usageOf(b: Binding): { strong: string | null; fieldKey: string | null; stringified: boolean } {
  let fieldKey: string | null = null;
  let stringified = false;
  for (const r of b.referencePaths) {
    const v = unwrapPassthrough(r);
    if (v !== r) stringified = true;
    const p = v.parentPath;
    if (!p) continue;
    if (p.isObjectProperty() && p.node.value === v.node) {
      const key = keyOf(p.node);
      const op = p.parentPath;
      if (key && op?.isObjectExpression() && (isRequestOptions(op.node) || isFetchOptions(op))) {
        if (key === 'data' || key === 'body') return { strong: 'requestBody', fieldKey, stringified };
        if (key === 'url') return { strong: 'url', fieldKey, stringified };
        if (key === 'headers') return { strong: 'headers', fieldKey, stringified };
      }
      if (key && !fieldKey) fieldKey = key;
      continue;
    }
    if ((p.isCallExpression() || p.isNewExpression()) && (p.node.arguments as t.Node[]).includes(v.node)) {
      const idx = (p.node.arguments as t.Node[]).indexOf(v.node);
      const callee = p.node.callee;
      const m = lastName(callee);
      const obj = t.isMemberExpression(callee) ? lastName(callee.object) : null;
      if (m === 'send' && p.node.arguments.length === 1 && t.isMemberExpression(callee)) return { strong: 'requestBody', fieldKey, stringified };
      if (m === 'fetch' && idx === 0) return { strong: 'url', fieldKey, stringified };
      if (m === 'open' && idx === 1 && p.node.arguments.length >= 2 && t.isMemberExpression(callee)) return { strong: 'url', fieldKey, stringified };
      if (m && /^(post|put|patch)$/.test(m) && obj && /^(\$|jQuery|axios|http|request)$/.test(obj)) return { strong: idx === 0 ? 'url' : idx === 1 ? 'requestBody' : null, fieldKey, stringified };
      if (m && /^(get|delete|head|getJSON)$/.test(m) && obj && /^(\$|jQuery|axios|http)$/.test(obj) && idx === 0 && v === r) return { strong: 'url', fieldKey, stringified };
    }
  }
  return { strong: null, fieldKey, stringified };
}

/** 按读取的键起名的调用：x.cookie("GuestId")、localStorage.getItem("token")、el.getAttribute("data-id")、getCookie("k") */
function nameFromGetter(init: t.Node | null | undefined): string | null {
  if (!t.isCallExpression(init) || init.arguments.length < 1 || !t.isStringLiteral(init.arguments[0])) return null;
  const m = lastName(init.callee);
  if (!m || !/^(cookie|getItem|getAttribute|get|getCookie|getParam|getQueryString|getQuery|getUrlParam|getQueryParam|param|query|attr|data)$/i.test(m)) return null;
  if (init.arguments.length > 1 && /^(cookie|attr|data|getAttribute)$/.test(m)) return null; // 写入（$.cookie(k, v)、attr(k, v)）
  return keyToName(init.arguments[0].value);
}

/** 加解密与编码（Skill 的加解密词汇）：结果叫什么 */
function nameFromCrypto(init: t.Node | null | undefined): string | null {
  if (!t.isCallExpression(init)) return null;
  let c: t.Node = init.callee;
  // CryptoJS.AES.encrypt(...).toString() 之类：看里面那一层
  if (t.isMemberExpression(c) && lastName(c) === 'toString' && t.isCallExpression(c.object)) c = c.object.callee;
  const m = lastName(c);
  if (!m) return null;
  if (/^encrypt$/i.test(m)) return 'encrypted';
  if (/^decrypt$/i.test(m)) return 'decrypted';
  if (/^(md5|sha1|sha256|sha512|sha224|sha384|hmacmd5|hmacsha1|hmacsha256|hmacsha512)$/i.test(m)) return 'digest';
  if (m === 'btoa') return 'base64Str';
  if (m === 'atob') return 'decodedStr';
  return null;
}

const GENERIC = new Set(['str', 'num', 'flag', 'list', 'obj', 'fn', 'self', 'val', 'json', 'parts', 'el', 'els', 'promise']);

/** 声明处与之后每一次 = 赋值的右边 */
function assignedValues(b: Binding): t.Node[] {
  const out: t.Node[] = [];
  if (b.path.isVariableDeclarator() && b.path.node.init) out.push(b.path.node.init);
  for (const v of b.constantViolations) if (v.isAssignmentExpression({ operator: '=' }) && t.isIdentifier(v.node.left)) out.push(v.node.right);
  return out;
}

/** ajax 选项里回调函数的参数：success(data, textStatus, jqXHR) 等 */
function ajaxCallbackParamName(fn: NodePath, idx: number): string | null {
  const prop = fn.parentPath;
  if (!prop?.isObjectProperty() || prop.node.value !== fn.node) return null;
  const op = prop.parentPath;
  if (!op?.isObjectExpression() || !isRequestOptions(op.node)) return null;
  const key = keyOf(prop.node);
  if (key === 'success') return ['response', 'textStatus', 'xhr'][idx] ?? null;
  if (key === 'error') return ['xhr', 'textStatus', 'errorThrown'][idx] ?? null;
  if (key === 'complete') return ['xhr', 'textStatus'][idx] ?? null;
  if (key === 'beforeSend') return ['xhr', 'settings'][idx] ?? null;
  return null;
}

function hintFor(b: Binding): string {
  const kind = b.kind as string;
  if (kind === 'param') {
    const fn = b.scope.path;
    const params = (fn.node as any).params as t.Node[] | undefined;
    const idx = params ? params.findIndex((p) => p === b.identifier || (t.isAssignmentPattern(p) && p.left === b.identifier)) : -1;
    if (idx >= 0) {
      const cb = callbackParamName(fn, idx) ?? ajaxCallbackParamName(fn, idx);
      if (cb) return cb;
      // 2026-12-02：立即调用的函数，参数按传进来的实参起名：(function (x) {…})(window.history) → history，(window) → win
      const call = fn.parentPath;
      if (call?.isCallExpression() && call.node.callee === fn.node) {
        const arg = call.node.arguments[idx] as t.Node | undefined;
        if (t.isIdentifier(arg, { name: 'window' })) return 'win';
        const n = t.isMemberExpression(arg) ? lastName(arg) : null;
        if (readable(n)) return lowerFirst(n);
      }
      // webpack 模块工厂 function (module, exports, require)：第一个参数读 .exports
      const first = params && t.isIdentifier(params[0]) ? b.scope.getBinding((params[0] as t.Identifier).name) : undefined;
      if (first && idx <= 2 && propsOf(first).props.has('exports')) return ['module', 'exports', 'require'][idx];
    }
    const info = propsOf(b);
    if (info.calledWithNumbersOnly && !info.props.size) return 'require';
    const use = usageOf(b);
    if (use.strong) return use.strong;
    const role = roleOf(info, b);
    if (role) return role;
    if (info.called && !info.props.size) return 'callback';
    const fk = use.fieldKey ? keyToName(use.fieldKey) : null;
    if (fk) return fk;
    if (use.stringified) return 'params';
    // 只读它的字段（至少两个）、或只判断它在不在：选项参数（arg4 && arg4.dataVer、arg4.async → options）
    if (info.props.size >= 2 && !info.index && !info.called && b.constantViolations.length === 0 && b.referencePaths.every((r) => { const q = r.parentPath; return !!q && ((q.isMemberExpression() && q.node.object === r.node) || (q.isLogicalExpression() && q.node.left === r.node) || (q.isIfStatement() && q.node.test === r.node) || q.isUnaryExpression({ operator: '!' })); })) return 'options';
    return 'arg' + (idx >= 0 ? idx + 1 : '');
  }
  if (b.path.parentPath?.isCatchClause() || b.path.isCatchClause()) return 'err';
  if (kind === 'hoisted' || b.path.isFunctionDeclaration()) return functionDeclName(b) ?? fnRoleName(b.path.node) ?? (propsOf(b).calledWithNumbersOnly ? 'requireModule' : 'fn');
  if (kind === 'local') return 'fn';
  const info = propsOf(b);
  // 值流向发请求的位置（requestBody / url / headers）最可靠
  const use = usageOf(b);
  if (use.strong) return use.strong;
  const values = b.path.isVariableDeclarator() ? assignedValues(b) : [];
  // 2026-12-02：初始值直接说明是什么元素（document.createElement("script")），比按读取的属性猜（onreadystatechange → xhr）可靠
  const elem = elementName(values);
  if (elem) return elem;
  // 按读取的属性（config、response……）比「看起来像请求选项」更具体，放前面
  const role = roleOf(info, b);
  if (role) return role;
  // 赋成类 ajax 请求选项的对象
  if (values.some((v) => t.isObjectExpression(v) && isRequestOptions(v))) return 'requestOptions';
  for (const v of values) { const g = nameFromGetter(v) ?? nameFromCrypto(v) ?? fnRoleName(v); if (g) return g; }
  // 作为对象字段的值：字段名（布尔值撞了关键字时叫 isXxx）
  if (use.fieldKey) {
    const fk = keyToName(use.fieldKey, values.length > 0 && values.every((v) => t.isBooleanLiteral(v)));
    if (fk) return fk;
  }
  // 2026-12-02（DeepSeek 复核 weiling：外层 { init, getQrCodeUrl } 与 init 里的 { name, stay_time, … } 都叫 obj2）：对象字面量按用法区分——
  // 属性全是函数的是一组接口（api），之后改写它字段的是状态（state）
  const objInit = values.length === 1 && t.isObjectExpression(values[0]) && values[0].properties.length > 0 ? values[0] : null;
  if (objInit) {
    if (objInit.properties.every((p) => t.isObjectMethod(p) || (t.isObjectProperty(p) && (t.isFunctionExpression(p.value) || t.isArrowFunctionExpression(p.value))))) return 'api';
    if (b.referencePaths.some((r) => {
      const m = r.parentPath;
      if (!m?.isMemberExpression() || m.node.object !== r.node) return false;
      const up = m.parentPath;
      return !!up && ((up.isAssignmentExpression() && up.node.left === m.node) || up.isUpdateExpression());
    })) return 'state';
  }
  // 所有赋值里取最有信息的：= null / 0 之后又赋了 options.dataVer → dataVer
  let generic: string | null = null;
  for (const v of values) {
    const n = nameFromInit(v);
    if (!n) continue;
    if (!GENERIC.has(n)) return n;
    generic ??= n;
  }
  if (generic) return generic;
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
function usable(name: string, b: Binding, freeNames: Set<string>, keptNames: Map<string, t.Node[]>): boolean {
  if (RESERVED.has(name) || freeNames.has(name)) return false;
  if (b.scope.hasOwnBinding(name)) return false;
  // 2026-12-02：外层（由外到内取名，外层已经改好）有同名的、内层有不改名的同名变量，都不用
  if (b.scope.parent?.getBinding(name)) return false;
  const block = b.scope.block;
  for (const k of keptNames.get(name) ?? []) if (k !== block && inside(k, block)) return false;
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

export function applyReadableNames(ast: File, opts: { observedKeys?: (derivedStart: number) => Set<string> | undefined } = {}): ReadableRename[] {
  observedKeysAt = opts.observedKeys ?? null;
  try { return applyReadableNamesNow(ast); } finally { observedKeysAt = null; }
}

function applyReadableNamesNow(ast: File): ReadableRename[] {
  if (!someNode(ast, (n) => n.type === 'Identifier' && OBF.test(n.name))) return [];
  freshScopes(ast);
  // 含直接 eval / with 的函数（含外层）：里面的名字可能被按字符串引用，不改
  const dynamicFns = new Set<t.Node>();
  /** 函数（含嵌套）里字面量 eval 字符串用到的名字：这些名字不改，也不能当新名字（2026-12-01，见 eval-scope.ts） */
  const evalNames = new Map<t.Node, Set<string>>();
  const fnStack: t.Node[] = [];
  const freeNames = new Set<string>();
  const scopes: Scope[] = [];
  const seenScopes = new Set<Scope>();
  /** 不改名的变量（不是 _0x… 形状）：名字 → 所在作用域的节点 */
  const keptNames = new Map<string, t.Node[]>();
  traverse(ast as any, {
    Function: { enter(p: any) { fnStack.push(p.node); }, exit() { fnStack.pop(); } },
    WithStatement() { for (const f of fnStack) dynamicFns.add(f); },
    CallExpression(p: any) {
      // 直接 eval 才看得到局部变量；(0, eval)(…)、window.eval(…) 在全局执行，不影响
      if (!isDirectEvalCall(p.node) || p.scope.getBinding('eval')) return;
      const arg = p.node.arguments[0];
      const info = p.node.arguments.length === 1 && t.isStringLiteral(arg) ? evalStringInfo(arg.value) : null;
      for (const f of fnStack) {
        if (!info || info.unknown) { dynamicFns.add(f); continue; }
        let set = evalNames.get(f);
        if (!set) evalNames.set(f, (set = new Set()));
        for (const x of info.names) set.add(x);
      }
    },
    Identifier(p: any) {
      if (p.isReferencedIdentifier() && !p.scope.getBinding(p.node.name)) freeNames.add(p.node.name);
    },
    Scopable(p: any) {
      if (seenScopes.has(p.scope)) return;
      seenScopes.add(p.scope);
      scopes.push(p.scope);
      for (const name of Object.keys(p.scope.bindings)) {
        if (OBF.test(name)) continue;
        const l = keptNames.get(name);
        if (l) l.push(p.scope.block); else keptNames.set(name, [p.scope.block]);
      }
    },
  } as any);
  const out: ReadableRename[] = [];
  // 由外到内：外层先取名，内层取名时能看到外层已用的名字
  for (const scope of scopes) {
    if (scope.path.isProgram()) continue;
    const fnBlock = scope.getFunctionParent()?.block ?? null;
    if (!fnBlock || dynamicFns.has(fnBlock)) continue;
    const pinned = evalNames.get(fnBlock);
    for (const [name, b] of Object.entries((scope as any).bindings as Record<string, Binding>)) {
      if (!OBF.test(name) || b.identifier.name !== name || pinned?.has(name)) continue;
      const base = hintFor(b);
      let candidate = base;
      for (let k = 2; !usable(candidate, b, freeNames, keptNames) || pinned?.has(candidate); k++) candidate = base + (/\d$/.test(base) ? '_' : '') + k;
      const derivedStart = typeof b.identifier.start === 'number' ? b.identifier.start : null;
      renameBinding(b, name, candidate);
      out.push({ original: name, renamedTo: candidate, derivedStart });
    }
  }
  return out;
}
