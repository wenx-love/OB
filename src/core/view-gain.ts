/**
 * 字段溯源要不要先等这个脚本的还原视图（2026-12-06）。
 *
 * 实测 ec.chng.com.cn（瑞数）：第一次点请求里的字段 kbfJdf1e 等了 61 秒，其中 41.7 秒在等 2.4 MB 的 chunk-vendors 的还原视图、
 * 8.6 秒在等 eval 生成的 392K 脚本的——这两个脚本里既没有这个名字，还原视图也变不出它来；直接在原文里找只要一两秒。
 *
 * 还原视图比原文多出来的字符串只有两个来源：
 *   1. 运行时证据：断点或沙箱读到的解码值、定值、页面全局变量、对象字段值——有没有，面板自己知道（panel.ts 的 viewEvidence）；
 *   2. 静态变换：只含字面量的运算折叠（"si" + "gn"）、字面量条件取分支、只读对象的属性换成字面量（O.k）、
 *      包装函数内联（O.f("si", "gn") → "si" + "gn"），见 restored-view.ts 和 transforms/read-only-objects.ts。
 * 没有运行时证据时，这里在原文的语法树上把第 2 类能得到的值算出来（viewGain）：算出来的键、append / set / setRequestHeader 的
 * 第一个参数化简后正好是字段名，或者某个表达式化简成带 ?name= 的字符串，还原视图里才会多出写入位置；都没有，就在原文里找，不等还原视图。
 *
 * 只读对象按名字对（不建作用域：2.4 MB 的脚本建一次作用域要几秒）。同名的对象全算上，所以只会多算、不会少算：
 * 多算的后果是照旧生成还原视图，少算才会丢结果。还原视图要先证明对象只读才替换，这里不证明，一律当作会替换。
 *
 * 另外两种情况整份脚本的还原视图都要：调用了「只把运算或调用转一手」的包装函数属性（O.f(a, b) 就是 a + b、a(b)），
 * 或者有 "3|1|2" 这种调度表——这是控制流平坦化，还原视图会把它展开、把调用还原出来（O.f(md5, s) → md5(s)），
 * 加密调用、写入位置所在的分支都要在展开后的代码里才看得出。实测：qccqcc 56 处、chinabgao 561 处这样的调用，
 * chunk-vendors、jQuery、nhsa、网易易盾的 core 都是 0 处。
 * 同样整份都要的还有：拆开的字符串当成员的键（x["en" + "crypt"]，拼回去才认得出调用的是什么），
 * 数字成批地写成算式（0x25a1 + 0x2 * -0x1381 + 0x3 * 0x76，算出来才认得出加密算法的常量）。压缩过的普通代码里这两种写法没有或只有零星几处
 * （压缩工具已经算掉了）：实测 14 个脚本里键上的字符串拼接都是 0 处；三个数以上的算式 chinabgao 3759 处，其余最多 2 处。
 */
import * as t from '@babel/types';
import type { File } from '@babel/types';

type V = string | number | boolean | null;
/** 化简后可能的值；'many'：组合太多没法逐个看（按「可能」处理）；null：化简不成字面量 */
type Vals = V[] | 'many' | null;

/** 还原视图比原文多得出什么（给日志看的原因）；null：对找这个字段没有帮助 */
export type ViewGain = 'wrappers' | 'dispatch' | 'split' | 'numbers' | 'key' | 'query' | 'wrapper-arg' | 'many' | 'deep' | 'strings' | null;

const FOLDABLE = new Set(['+', '-', '*', '/', '%', '**', '==', '!=', '===', '!==', '<', '<=', '>', '>=', '<<', '>>', '>>>', '&', '|', '^']);
const MAX_VALUES = 4096;
/** 调度表：obfuscator.io 控制流平坦化的执行顺序（"3|1|0|2".split("|")） */
const DISPATCH = /^\d+(?:\|\d+)+$/;
const KEYS = t.VISITOR_KEYS as Record<string, string[]>;
/** 三个数以上的纯数字算式到这么多处，算作「数字成批地写成了算式」 */
const NUMBER_EXPRESSIONS = 8;

function binary(op: string, x: any, y: any): V | undefined {
  switch (op) {
    case '+': return x + y; case '-': return x - y; case '*': return x * y; case '/': return x / y; case '%': return x % y; case '**': return x ** y;
    case '==': return x == y; case '!=': return x != y; case '===': return x === y; case '!==': return x !== y;
    case '<': return x < y; case '<=': return x <= y; case '>': return x > y; case '>=': return x >= y;
    case '<<': return x << y; case '>>': return x >> y; case '>>>': return x >>> y; case '&': return x & y; case '|': return x | y; case '^': return x ^ y;
  }
  return undefined;
}

/** a.k / a["k"] 的键；算出来的键 null */
function staticKey(m: any): string | null {
  if (!m.computed) return m.property.type === 'Identifier' ? m.property.name : null;
  return m.property.type === 'StringLiteral' ? m.property.value : null;
}

/** 能当只读对象属性值的写法：字面量、能化简的运算、函数表达式（别的写法还原视图不替换） */
function propValue(v: any): boolean {
  switch (v?.type) {
    case 'StringLiteral': case 'NumericLiteral': case 'BooleanLiteral': case 'NullLiteral':
    case 'UnaryExpression': case 'BinaryExpression': case 'ConditionalExpression': case 'MemberExpression': case 'CallExpression': case 'FunctionExpression':
      return true;
  }
  return false;
}

/** 包装函数：普通函数表达式，参数都是标识符，函数体只有一条 return 表达式 */
function isWrapper(f: any): boolean {
  return f.type === 'FunctionExpression' && !f.async && !f.generator && f.params.every((p: any) => p.type === 'Identifier')
    && f.body.body.length === 1 && f.body.body[0].type === 'ReturnStatement' && !!f.body.body[0].argument;
}
/** 只把运算或调用转一手的包装函数：return a + b、return a && b、return a(b, c)、return !a（控制流平坦化生成的那种） */
function isForwarder(f: any): boolean {
  if (!isWrapper(f)) return false;
  const e = f.body.body[0].argument;
  const params = new Set<string>(f.params.map((p: any) => p.name));
  const isParam = (x: any): boolean => x.type === 'Identifier' && params.has(x.name);
  if (e.type === 'BinaryExpression' || e.type === 'LogicalExpression') return isParam(e.left) && isParam(e.right);
  if (e.type === 'CallExpression') return isParam(e.callee) && e.arguments.every(isParam);
  if (e.type === 'UnaryExpression') return isParam(e.argument);
  return false;
}
/** 包装函数体里调用了成员、或用参数当键读成员（a.set(b, c)、a[b]）：内联后实参会落到调用的参数、键的位置上 */
function usesMember(f: any): boolean {
  let hit = false;
  t.traverseFast(f.body, (x: any) => { if ((x.type === 'CallExpression' && x.callee.type === 'MemberExpression') || (x.type === 'MemberExpression' && x.computed)) hit = true; });
  return hit;
}

/**
 * 原文里可能有这个名字：字段名（不分大小写）出现在把转义还原之后的源码里。
 * findFieldWriters 认的每一种写法——对象的键、x.name = …、append / set / setRequestHeader("name", …)、字符串里的 ?name=——
 * 名字都要完整地出现在标识符或字符串里；字符串里可以写成转义（"\x73ign"、"sign"、"\163ign"），所以先把转义还原。
 * 名字拆成几段拼的（"&si" + "gn"、经过代理函数的 O.a(O.a(u, "&si"), "gn=")）：把两个字符串之间的引号、加号、逗号、右括号去掉再看一遍。
 * 返回 false：原文里一处写入也不会有，不用建语法树去找。数字写的键（{ 0x10: … } 的键是 "16"）、带反斜杠或非 ASCII 的名字不在这里判断，一律 true
 */
export function sourceMayName(code: string, field: string): boolean {
  if (!field || field.includes('\\') || /[^\x20-\x7e]/.test(field)) return true;
  if (String(Number(field)) === field) return true;
  const text = code.includes('\\') ? code.replace(/\\(?:x([0-9a-fA-F]{2})|u([0-9a-fA-F]{4})|u\{([0-9a-fA-F]{1,6})\}|([0-3][0-7]{0,2}|[4-7][0-7]?)|(\r\n|[\s\S]))/g, (_m, x, u, ub, oct, other) => {
    if (x !== undefined) return String.fromCharCode(parseInt(x, 16));
    if (u !== undefined) return String.fromCharCode(parseInt(u, 16));
    if (ub !== undefined) { const cp = parseInt(ub, 16); return cp <= 0x10ffff ? String.fromCodePoint(cp) : ''; }
    if (oct !== undefined) return String.fromCharCode(parseInt(oct, 8));
    // 续行（反斜杠后面直接换行）什么都不留；\n、\t 这些是控制字符，字段名里没有；其余的（\'、\"、\\、\s）就是那个字符本身
    if (other === '\n' || other === '\r\n' || other === '\r' || other === ' ' || other === ' ') return '';
    return 'nrtbfv'.includes(other) ? ' ' : other;
  }) : code;
  const has = (x: string): boolean => x.toLowerCase().includes(field.toLowerCase());
  return has(text) || has(text.replace(/["'`][\s)]*[+,]\s*["'`]/g, ''));
}

/**
 * 没有运行时证据时，这个脚本的还原视图对找字段 field 的写入位置有没有帮助（原文的语法树上算，不改语法树）。
 * ignoreCase：请求头（名字不分大小写）；cookie：找的是 Cookie 的写入
 */
export function viewGain(ast: File, field: string, ignoreCase = false, cookie = false): ViewGain {
  try {
    return gainOf(ast, field, ignoreCase, cookie);
  } catch (err) {
    // 嵌套太深（几千项连加）栈不够：照旧生成还原视图
    if (err instanceof RangeError) return 'deep';
    throw err;
  }
}

function gainOf(ast: File, field: string, ignoreCase: boolean, cookie: boolean): ViewGain {
  const fold = (s: string): string => (ignoreCase ? s.toLowerCase() : s);
  const F = fold(field);
  const FL = field.toLowerCase();
  const esc = field.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // 与 findFieldWriters 相同：字符串里的 ?name= / &name=；Cookie 是开头或 ; 之后的 name=
  const inText = cookie ? new RegExp('(^|;\\s*)' + esc + '=') : new RegExp('(^|[?&])' + esc + '=', ignoreCase ? 'i' : '');

  // ① 用对象字面量声明的变量（var O = { … }）、先 {} 再逐个赋值的（W["k"] = …）、紧接着取的别名（const e = W）：名字 → 属性 → 值
  const objects = new Map<string, Map<string, t.Node[]>>();
  const emptyInit = new Set<string>();
  const assigned: { name: string; key: string; value: t.Node }[] = [];
  const aliases = new Map<string, Set<string>>();
  /** 声明成写死的文字的变量（var k = "t"）：findFieldWriters 认得出，拼接里当成文字 */
  const texts = new Map<string, Set<string>>();
  let dispatch = false;
  let split = false;
  let numberExprs = 0;
  /** 只含字面量的运算有几个字面量：全是数字的是正数，里面有字符串的是负数；不是只含字面量的 0 */
  const leavesMemo = new Map<t.Node, number>();
  const leaves = (n: any): number => {
    switch (n.type) {
      case 'StringLiteral': return -1;
      case 'NumericLiteral': return 1;
      case 'UnaryExpression': return n.operator === '-' && n.argument.type === 'NumericLiteral' ? 1 : 0;
      case 'BinaryExpression': {
        const hit = leavesMemo.get(n);
        if (hit !== undefined) return hit;
        const a = leaves(n.left);
        const b = a ? leaves(n.right) : 0;
        const r = !a || !b ? 0 : a < 0 || b < 0 ? -(Math.abs(a) + Math.abs(b)) : a + b;
        leavesMemo.set(n, r);
        return r;
      }
    }
    return 0;
  };
  const addProp = (name: string, key: string, value: t.Node): void => {
    let o = objects.get(name);
    if (!o) { o = new Map(); objects.set(name, o); }
    const l = o.get(key);
    if (l) l.push(value); else o.set(key, [value]);
  };
  /** inLiteral：n 在一个只含字面量的运算里面（那个运算已经数过了） */
  const collect = (n: any, inLiteral: boolean): void => {
    if (!n || typeof n.type !== 'string') return;
    let inside = inLiteral;
    switch (n.type) {
      case 'BinaryExpression':
        if (!inLiteral) { const k = leaves(n); if (k) { inside = true; if (k >= 3) numberExprs++; } }
        break;
      case 'MemberExpression': case 'OptionalMemberExpression':
        if (n.computed && n.property.type === 'BinaryExpression' && leaves(n.property) < 0) split = true;
        break;
      case 'VariableDeclarator':
        if (n.id.type !== 'Identifier' || !n.init) break;
        if (n.init.type === 'ObjectExpression') {
          if (n.init.properties.length === 0) emptyInit.add(n.id.name);
          for (const p of n.init.properties) {
            if (p.type !== 'ObjectProperty' || p.computed || !propValue(p.value)) continue;
            const k = p.key.type === 'Identifier' ? p.key.name : p.key.type === 'StringLiteral' ? p.key.value : null;
            if (k !== null) addProp(n.id.name, k, p.value);
          }
        } else if (n.init.type === 'StringLiteral') {
          let s = texts.get(n.id.name);
          if (!s) { s = new Set(); texts.set(n.id.name, s); }
          s.add(n.init.value);
        } else if (n.init.type === 'Identifier') {
          let s = aliases.get(n.id.name);
          if (!s) { s = new Set(); aliases.set(n.id.name, s); }
          s.add(n.init.name);
        }
        break;
      case 'AssignmentExpression':
        if (n.operator === '=' && n.left.type === 'MemberExpression' && n.left.object.type === 'Identifier' && propValue(n.right)) {
          const k = staticKey(n.left);
          if (k !== null) assigned.push({ name: n.left.object.name, key: k, value: n.right });
        }
        break;
      case 'StringLiteral':
        if (DISPATCH.test(n.value)) dispatch = true;
        break;
    }
    for (const k of KEYS[n.type] ?? []) {
      const c = n[k];
      if (Array.isArray(c)) { for (const x of c) collect(x, inside); } else if (c) collect(c, inside);
    }
  };
  collect(ast.program, false);
  if (dispatch) return 'dispatch';
  if (split) return 'split';
  if (numberExprs >= NUMBER_EXPRESSIONS) return 'numbers';
  for (const a of assigned) if (emptyInit.has(a.name)) addProp(a.name, a.key, a.value);

  const propsMemo = new Map<string, t.Node[]>();
  const none: t.Node[] = [];
  // 别名只跟两层：还原视图只认「先 {} 逐个赋值、紧接着 const e = W」这一种（read-only-objects.ts 的 foldObjectAssembly）
  const propsOf = (name: string, key: string, depth = 0): t.Node[] => {
    const mk = depth === 0 ? name + '\u0000' + key : '';
    if (mk) { const hit = propsMemo.get(mk); if (hit) return hit; }
    let out: t.Node[] = objects.get(name)?.get(key) ?? none;
    if (depth < 2) {
      const al = aliases.get(name);
      if (al) for (const a of al) { const more = propsOf(a, key, depth + 1); if (more.length) out = out === none ? more : [...out, ...more]; }
    }
    if (mk) propsMemo.set(mk, out);
    return out;
  };

  // ② 表达式化简后可能的值：字面量运算折叠、字面量条件取分支、只读对象的属性、包装函数内联
  const memo = new Map<t.Node, Vals>();
  const busy = new Set<t.Node>();
  const union = (into: Set<V>, r: Vals): boolean => {
    if (r === 'many') return false;
    if (r) for (const v of r) into.add(v);
    return into.size <= MAX_VALUES;
  };
  /** env：正在内联的包装函数的参数 → 实参化简后的值 */
  const ev = (n: any, env: Map<string, Vals> | null): Vals => {
    if (!n) return null;
    switch (n.type) {
      case 'StringLiteral': case 'NumericLiteral': case 'BooleanLiteral': return [n.value];
      case 'NullLiteral': return [null];
      case 'Identifier': return env && env.has(n.name) ? env.get(n.name)! : null;
      case 'UnaryExpression': case 'BinaryExpression': case 'ConditionalExpression': case 'MemberExpression': case 'CallExpression': break;
      default: return null;
    }
    if (env) return ev0(n, env);
    const hit = memo.get(n);
    if (hit !== undefined) return hit;
    if (busy.has(n)) return null;
    busy.add(n);
    const r = ev0(n, null);
    busy.delete(n);
    memo.set(n, r);
    return r;
  };
  const ev0 = (n: any, env: Map<string, Vals> | null): Vals => {
    switch (n.type) {
      case 'UnaryExpression': {
        const a = n.argument;
        // ![]、!{}：还原视图直接化成 false
        if (n.operator === '!' && ((a.type === 'ArrayExpression' && a.elements.length === 0) || (a.type === 'ObjectExpression' && a.properties.length === 0))) return [false];
        if (n.operator !== '-' && n.operator !== '+' && n.operator !== '!' && n.operator !== '~') return null;
        const r = ev(a, env);
        if (!r || r === 'many') return r;
        return [...new Set(r.map((x: any): V => (n.operator === '-' ? -x : n.operator === '+' ? +x : n.operator === '!' ? !x : ~x)))];
      }
      case 'BinaryExpression': {
        if (!FOLDABLE.has(n.operator) || n.left.type === 'PrivateName') return null;
        const a = ev(n.left, env);
        if (!a) return null;
        const b = ev(n.right, env);
        if (!b) return null;
        if (a === 'many' || b === 'many' || a.length * b.length > MAX_VALUES) return 'many';
        const out = new Set<V>();
        for (const x of a) for (const y of b) { const v = binary(n.operator, x, y); if (v !== undefined) out.add(v); }
        return out.size ? [...out] : null;
      }
      case 'ConditionalExpression': {
        const c = ev(n.test, env);
        if (!c) return null;
        const out = new Set<V>();
        let any = false;
        if (c === 'many' || c.some((x) => !!x)) { const r = ev(n.consequent, env); if (r) any = true; if (!union(out, r)) return 'many'; }
        if (c === 'many' || c.some((x) => !x)) { const r = ev(n.alternate, env); if (r) any = true; if (!union(out, r)) return 'many'; }
        return any ? [...out] : null;
      }
      case 'MemberExpression': {
        // 包装函数体里只有参数和字面量才内联：读别的对象的属性不算
        if (env || n.object.type !== 'Identifier') return null;
        const k = staticKey(n);
        if (k === null) return null;
        const props = propsOf(n.object.name, k);
        if (!props.length) return null;
        const out = new Set<V>();
        let any = false;
        for (const v of props) {
          if (v.type === 'FunctionExpression') continue;
          const r = ev(v, null);
          if (r) any = true;
          if (!union(out, r)) return 'many';
        }
        return any ? [...out] : null;
      }
      case 'CallExpression': {
        const c = n.callee;
        if (env || c.type !== 'MemberExpression' || c.object.type !== 'Identifier') return null;
        const k = staticKey(c);
        if (k === null) return null;
        const props = propsOf(c.object.name, k);
        if (!props.length) return null;
        const out = new Set<V>();
        let any = false;
        for (const f of props as any[]) {
          if (!isWrapper(f) || f.params.length !== n.arguments.length) continue;
          const inner = new Map<string, Vals>();
          f.params.forEach((p: any, i: number) => inner.set(p.name, ev(n.arguments[i], null)));
          const r = ev(f.body.body[0].argument, inner);
          if (r) any = true;
          if (!union(out, r)) return 'many';
        }
        return any ? [...out] : null;
      }
    }
    return null;
  };

  // ③ 走一遍：键的位置化简后正好是字段名；任何表达式化简成带 ?name= 的字符串；调用了控制流平坦化的包装函数
  let why: ViewGain = null;
  const sameKey = (v: V, anyCase: boolean): boolean => (typeof v === 'string' ? (anyCase ? v.toLowerCase() === FL : fold(v) === F) : typeof v === 'number' ? String(v) === field : false);
  /** 写键的位置：原文里不是字面量、化简后是字段名 */
  const keyAt = (e: any, anyCase = false): void => {
    if (why || !e || e.type === 'StringLiteral' || e.type === 'NumericLiteral' || e.type === 'Identifier') return;
    const r = ev(e, null);
    if (r === 'many') why = 'many';
    else if (r && r.some((v) => sameKey(v, anyCase))) why = 'key';
  };
  const textAt = (r: Vals): void => {
    if (why || !r) return;
    if (r === 'many') why = 'many';
    else if (r.some((v) => typeof v === 'string' && inText.test(v))) why = 'query';
  };
  /**
   * 2026-12-26（mashangpa 第 10 题）：findFieldWriters 认得隔着别的值拼的名字（url + "&t" + "="），这里跟着认：url + O.a + "="。
   * 紧挨着的、化简得出文字的几段连起来看；几段全是原文里写着的文字的不算，原文里就找得到
   */
  const joined = new Set<any>();
  const isJoin = (n: any): boolean => (n.type === 'BinaryExpression' && n.operator === '+') || (n.type === 'TemplateLiteral' && n.expressions.length > 0);
  const joinAt = (root: any): void => {
    let run: Vals = [''];
    let derived = false;
    const put = (r: Vals, fromView: boolean): void => {
      if (r === null) { if (derived) textAt(run); run = ['']; derived = false; return; }
      if (r === 'many' || run === 'many' || run!.length * r.length > MAX_VALUES) { why = 'many'; return; }
      run = [...new Set((run as V[]).flatMap((a) => (r as V[]).map((b) => String(a) + String(b))))];
      if (fromView) derived = true;
    };
    const rest: any[] = [root];
    while (rest.length && !why) {
      const n = rest.pop();
      if (typeof n === 'string') { put([n], false); continue; }
      const r = n.type === 'Identifier' ? (texts.has(n.name) ? [...texts.get(n.name)!] : null) : ev(n, null);
      if (r || !isJoin(n)) { put(r, n.type !== 'Identifier' && n.type !== 'StringLiteral'); continue; }
      joined.add(n);
      if (n.type === 'BinaryExpression') rest.push(n.right, n.left);
      else for (let i = n.quasis.length - 1; i >= 0; i--) { rest.push(n.quasis[i].value.cooked ?? n.quasis[i].value.raw); if (i > 0) rest.push(n.expressions[i - 1]); }
    }
    if (!why) put(null, false);
  };
  /** folded：n 在一个整体能化简的表达式里面（那个整体已经看过了） */
  const walk = (n: any, folded: boolean): void => {
    if (why || !n || typeof n.type !== 'string') return;
    let inside = folded;
    switch (n.type) {
      case 'ObjectProperty':
        if (n.computed) keyAt(n.key);
        break;
      case 'BinaryExpression': case 'ConditionalExpression':
        if (!folded) { const r = ev(n, null); if (r) { inside = true; textAt(r); } else if (isJoin(n) && !joined.has(n)) joinAt(n); }
        break;
      case 'TemplateLiteral':
        if (!folded && isJoin(n) && !joined.has(n)) joinAt(n);
        break;
      case 'MemberExpression': case 'OptionalMemberExpression':
        if (n.computed) keyAt(n.property);
        if (!folded && n.type === 'MemberExpression' && n.object.type === 'Identifier') { const r = ev(n, null); if (r) { inside = true; textAt(r); } }
        break;
      case 'CallExpression': {
        const c = n.callee;
        const a0 = n.arguments[0];
        if (c.type === 'MemberExpression' || c.type === 'OptionalMemberExpression') {
          const m = staticKey(c);
          if (a0 && (m === 'append' || m === 'set')) keyAt(a0);
          else if (a0 && m === 'setRequestHeader') keyAt(a0, true);
          if (c.type === 'MemberExpression' && c.object.type === 'Identifier' && m !== null) {
            const props = propsOf(c.object.name, m) as any[];
            for (const f of props) {
              if (why || !isWrapper(f) || f.params.length !== n.arguments.length) continue;
              if (isForwarder(f)) { why = 'wrappers'; break; }
              if (usesMember(f)) for (const a of n.arguments) { const r = ev(a, null); if (r === 'many') why = 'many'; else if (r && r.some((v) => sameKey(v, true))) why = 'wrapper-arg'; }
            }
            if (!why && !folded && props.length) { const r = ev(n, null); if (r) { inside = true; textAt(r); } }
          }
        }
        // Cookie：setCookie("name", …)、Cookies.set("name", …)
        if (cookie && a0) keyAt(a0);
        break;
      }
    }
    for (const k of KEYS[n.type] ?? []) {
      const c = n[k];
      if (Array.isArray(c)) { for (const x of c) walk(x, inside); } else if (c) walk(c, inside);
    }
  };
  walk(ast.program, false);
  return why;
}

/**
 * 2026-12-06 nhsa 的返回内容：脚本里有字符串表（一个全是字符串的大数组，混淆工具把代码里的字符串都收在这里，用到的地方写成 f(0x1a2)），
 * 名字（decrypt……）在表里，或者表很大而且整张编码过（原文里看不到名字）：还原视图把查表换回字符串之后，
 * x[f(0x1a2)](…) 才看得出是 x.decrypt(…)。在原文上看不到这些调用。
 * 浏览器自带的 decodeURI、decodeURIComponent 几乎每张表里都有，不算。表里有 length、push 这类常用的词原样写着的，是没编码的表：
 * 名字不在表里，还原视图也变不出来（一张表里有的编码有的不编码的，这里认不出）
 */
export function stringTableHas(ast: File, names: string[]): boolean {
  const low = names.map((n) => n.toLowerCase());
  const PLAIN = new Set(['length', 'push', 'prototype', 'call', 'apply', 'toString', 'split', 'join', 'charCodeAt', 'indexOf', 'replace', 'slice']);
  let hit = false;
  const stack: any[] = [ast.program];
  while (stack.length && !hit) {
    const n = stack.pop();
    if (!n || typeof n.type !== 'string') continue;
    // 小脚本的表也短（test/fixtures/real-ob 的只有二三十个）：名字在表里的，十个以上就算
    if (n.type === 'ArrayExpression' && n.elements.length >= 10) {
      let strs = 0;
      let named = false;
      let plain = 0;
      for (const e of n.elements) {
        if (!e || e.type !== 'StringLiteral') continue;
        strs++;
        if (PLAIN.has(e.value)) plain++;
        if (!named) { const v = e.value.toLowerCase().replace(/decodeuri(component)?/g, ''); named = low.some((x) => v.includes(x)); }
      }
      if (strs === n.elements.length && (named || (strs >= 200 && plain < 2))) { hit = true; break; }
      if (strs === n.elements.length) continue;
    }
    for (const k of KEYS[n.type] ?? []) {
      const c = n[k];
      if (Array.isArray(c)) { for (let i = c.length - 1; i >= 0; i--) if (c[i]) stack.push(c[i]); } else if (c) stack.push(c);
    }
  }
  return hit;
}
