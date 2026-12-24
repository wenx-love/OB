/**
 * 2026-12-05 用户（birdreport 的请求头 requestid）：「这个是UUID，插件没有问题能找到加密位置，就是我说一下这个是UUID你看看，
 * 让插件认识一下以后就说是UUID」。
 * 那个值是 getUuid() 生成的：Math.random 逐个取 32 个十六进制字符，把第 15 个固定成 4、第 20 个用 &3|8 变成 8～b
 * （UUID 第 4 版的版本位、变体位，只是没有加连字符）。形状上与 MD5 一样（32 个十六进制字符），只看值定不了。这里从代码认：
 *   ① 写入位置写进去的值，顺着变量、函数调用（包一层再返回的也跟进去）找到给出它的函数；
 *   ② 认出常见的几种生成 UUID 的写法，得出它生成的格式（多长、连字符在哪、版本位、变体位、哪几个字符相同）。
 * 面板再核对线上的值（同一接口的每一个）都符合这个格式，才写「加密方式：UUID」。
 *
 * 认得的写法（不认某个网站）：
 *   randomUUID：crypto.randomUUID()
 *   template：'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, …)，([1e7]+-1e3+-4e3+-8e3+-1e11).replace(/[018]/g, …)
 *   chars：数组逐个放随机的十六进制字符，再把一个固定成版本号、一个用 &3|8 变成 8～b（s[14] = "4"; s[19] = hex.substr(s[19] & 3 | 8, 1)）
 *   bytes：随机字节，b[6] = b[6] & 15 | 64、b[8] = b[8] & 63 | 128（uuid 库的 v4）
 *   segments：几段 ((1 + Math.random()) * 0x10000 | 0).toString(16).substring(1) 用 "-" 连起来（没有版本位）
 */
import * as t from '@babel/types';
import type { NodePath, Binding } from '@babel/traverse';
import type { File } from '@babel/types';
import { traverse } from './transforms/_common.js';
import { fnName } from './crypto-detect.js';

export interface UuidLayout {
  /** 总长；bytes 写法里转成文字的函数不在这里时 null（按标准的两种写法核对） */
  length: number | null;
  /** 连字符的位置（从 0 数） */
  dashes: number[];
  /** 版本位：位置和那一位的数字 */
  version: { at: number; digit: string } | null;
  /** 变体位（8、9、a、b 之一）的位置 */
  variant: number | null;
  /** 这几组位置上的字符相同（s[8] = s[13] = s[18] = s[23]：前三个抄了第 24 个字符）；每组第一个是被抄的那个 */
  same: number[][];
  /** 十六进制字母的大小写 */
  letters: 'lower' | 'upper' | 'any';
  /** bytes：按标准的位置（36 个字符带连字符：版本在第 15 个、变体在第 20 个；32 个不带：第 13、17 个） */
  standard?: boolean;
}
export type UuidHow = 'randomUUID' | 'template' | 'chars' | 'bytes' | 'segments';
export interface UuidGen {
  /** 生成函数在这段代码里的范围（randomUUID、模板直接写在写入的值里时，是那个调用） */
  start: number;
  end: number;
  /** 函数名；直接写在写入的值里时是空串 */
  name: string;
  how: UuidHow;
  /** 随机数从哪来：Math.random、crypto.getRandomValues、crypto.randomUUID；看不出来时 null */
  random: string | null;
  layout: UuidLayout;
  /** template：模板和被换掉的字符 */
  template?: { text: string; chars: string[]; variant: string | null };
  /** chars：逐个放了几个随机字符；segments：几段、每段几个字符 */
  count?: number;
  segments?: number[];
}
export type UuidTransform = 'upper' | 'lower' | 'strip-dashes';
export interface UuidSource {
  /** 写入位置（field-writers 给的 start） */
  writer: number;
  gen: UuidGen | null;
  /** 从写入的值到生成函数经过的几步（代码原文，截短）：requestId = getUuid() */
  steps: string[];
  /** 生成函数不在这段代码里：调用时用的名字（getUuid；API.getUuid 记 getUuid） */
  unresolved: string | null;
  /** 生成之后又做过的、不改变它是 UUID 的处理（按先后）：转大写、转小写、去掉连字符 */
  transforms: UuidTransform[];
  /**
   * 生成的 UUID 又取了摘要（md5(uuid())）：摘要函数的名字、按名字认的算法、函数范围（找不到定义时 null）。transforms 只记摘要之后的（转大小写）；
   * inner：取摘要之前对 UUID 做的处理（md5(uuid().replace(/-/g, '')) 摘要的是去掉连字符的 32 个字符），没有时不给
   */
  hash?: { name: string; algo: string; fn: { start: number; end: number } | null; inner?: UuidTransform[] };
  /**
   * 写 Cookie 的：同一个函数里先读了同名 Cookie，写入在以读到的值为条件的分支里（没有时才生成）：读的那一处（start、end），
   * 那个 if 的条件（test），写入在 if 的哪一支（branch：then 是条件成立的那一支，else 是 else 那一支）
   */
  cookieRead?: { start: number; end: number; test: { start: number; end: number }; branch: 'then' | 'else' };
}

const STANDARD: UuidLayout = { length: null, dashes: [8, 13, 18, 23], version: { at: 14, digit: '4' }, variant: 19, same: [], letters: 'any', standard: true };
const RANDOM_UUID: UuidLayout = { length: 36, dashes: [8, 13, 18, 23], version: { at: 14, digit: '4' }, variant: 19, same: [], letters: 'lower' };

export const keyName = (p: t.Node, computed: boolean): string | null => (!computed && t.isIdentifier(p) ? p.name : t.isStringLiteral(p) ? p.value : null);
const isNum = (n: t.Node | null | undefined, v?: number): n is t.NumericLiteral => !!n && t.isNumericLiteral(n) && (v === undefined || n.value === v);
const idxOf = (m: t.Node): number | null => (t.isMemberExpression(m) && m.computed && t.isNumericLiteral(m.property) && Number.isInteger(m.property.value) ? m.property.value : null);
const arrOf = (m: t.Node): string | null => (t.isMemberExpression(m) && t.isIdentifier(m.object) ? m.object.name : null);
const isFn = (n: t.Node | null | undefined): n is t.Function => !!n && t.isFunction(n);

/** 这段代码里取随机数的地方 */
function randomIn(n: t.Node): string | null {
  let got: string | null = null;
  t.traverseFast(n, (x: any) => {
    if (got || (x.type !== 'MemberExpression' && x.type !== 'OptionalMemberExpression')) return;
    const k = keyName(x.property, x.computed);
    if (k === 'random' && t.isIdentifier(x.object, { name: 'Math' })) got = 'Math.random';
    else if (k === 'getRandomValues') got = 'crypto.getRandomValues';
    else if (k === 'randomUUID') got = 'crypto.randomUUID';
  });
  return got;
}
/** x | orV 里另一边是 y & andV（(r & 0x3) | 0x8、15 & b[6] | 64） */
function orAnd(n: t.Node, orV: number, andV: number): boolean {
  let hit = false;
  const isAnd = (y: any): boolean => !!y && y.type === 'BinaryExpression' && y.operator === '&' && (isNum(y.left, andV) || isNum(y.right, andV));
  t.traverseFast(n, (x: any) => {
    if (hit || x.type !== 'BinaryExpression' || x.operator !== '|') return;
    if ((isNum(x.right, orV) && isAnd(x.left)) || (isNum(x.left, orV) && isAnd(x.right))) hit = true;
  });
  return hit;
}
/** 变体位：r & 3 | 8（只能是 8、9、a、b） */
const variantBits = (n: t.Node): boolean => orAnd(n, 8, 3);
/** ([1e7]+-1e3+-4e3+-8e3+-1e11).replace(/[018]/g, c => (c ^ … & 15 >> c / 4).toString(16))：模板里的 8 换成 8～b */
function broofaBits(n: t.Node): boolean {
  let hit = false;
  t.traverseFast(n, (x: any) => {
    if (!hit && x.type === 'BinaryExpression' && x.operator === '>>' && isNum(x.left, 15) && x.right?.type === 'BinaryExpression' && x.right.operator === '/' && isNum(x.right.right, 4)) hit = true;
  });
  return hit;
}
function callsProp(n: t.Node, prop: string, arg?: number): boolean {
  let hit = false;
  t.traverseFast(n, (x: any) => {
    if (hit || x.type !== 'CallExpression' || !t.isMemberExpression(x.callee) || keyName(x.callee.property, x.callee.computed) !== prop) return;
    if (arg === undefined || isNum(x.arguments[0], arg)) hit = true;
  });
  return hit;
}
/** 取的是小写还是大写的十六进制（"0123456789abcdef"、toString(16)） */
function lettersIn(p: NodePath): UuidLayout['letters'] {
  let lower = false, upper = false;
  const look = (s: string): void => { if (/^0123456789abcdef$/.test(s)) lower = true; else if (/^0123456789ABCDEF$/.test(s)) upper = true; };
  if (p.isStringLiteral()) look(p.node.value);
  p.traverse({
    StringLiteral(q: NodePath<t.StringLiteral>) { look(q.node.value); },
    Identifier(q: NodePath<t.Identifier>) {
      const b = q.scope.getBinding(q.node.name);
      const init = b && b.path.isVariableDeclarator() ? b.path.node.init : null;
      if (init && t.isStringLiteral(init)) look(init.value);
    },
  } as any);
  if (callsProp(p.node, 'toString', 16)) lower = true;
  if (callsProp(p.node, 'toUpperCase')) return 'upper';
  return lower && !upper ? 'lower' : upper && !lower ? 'upper' : 'any';
}

type St = { k: 'rand' } | { k: 'fixed'; ch: string } | { k: 'variant' } | { k: 'dash' } | { k: 'copy'; root: number };

/** 由每个位置的情况得出格式；版本位要正好一个固定的数字 */
function layoutOf(st: St[], letters: UuidLayout['letters'], needVersion: boolean): UuidLayout | null {
  const fixed = st.flatMap((s, i) => (s.k === 'fixed' ? [i] : []));
  const variants = st.flatMap((s, i) => (s.k === 'variant' ? [i] : []));
  const dashes = st.flatMap((s, i) => (s.k === 'dash' ? [i] : []));
  if (st.length - dashes.length !== 32) return null;
  const v = fixed.length === 1 && /^[1-8]$/.test((st[fixed[0]] as { ch: string }).ch) ? { at: fixed[0], digit: (st[fixed[0]] as { ch: string }).ch } : null;
  if ((needVersion && !v) || fixed.length > 1) return null;
  const groups = new Map<number, number[]>();
  st.forEach((s, i) => { if (s.k === 'copy') groups.set(s.root, [...(groups.get(s.root) ?? [s.root]), i]); });
  return { length: st.length, dashes, version: v, variant: variants.length === 1 ? variants[0] : null, same: [...groups.values()], letters };
}

/** chars：for (i = 0; i < 32; i++) s[i] = 随机的十六进制字符；s[14] = "4"; s[19] = … & 3 | 8; s[8] = s[13] = …；return s.join("") */
function charsGen(fp: NodePath<t.Function>): UuidGen | null {
  const body = fp.get('body') as unknown as NodePath;
  if (!body.isBlockStatement()) return null;
  let arr: string | null = null, random: string | null = null, letters: UuidLayout['letters'] = 'any', bad = false, joined = false;
  let st: St[] = [];
  const rootOf = (k: number): number => { const s = st[k]; return s && s.k === 'copy' ? s.root : k; };
  const apply = (targets: number[], valPath: NodePath): void => {
    const val = valPath.node;
    let s: St | null = null;
    if (t.isStringLiteral(val) && val.value.length === 1) s = val.value === '-' ? { k: 'dash' } : /^[0-9a-f]$/i.test(val.value) ? { k: 'fixed', ch: val.value.toLowerCase() } : null;
    else if (isNum(val) && Number.isInteger(val.value) && val.value >= 0 && val.value < 16) s = { k: 'fixed', ch: val.value.toString(16) };
    else if (variantBits(val)) s = { k: 'variant' };
    else if (arrOf(val) === arr && idxOf(val) !== null) {
      const q = idxOf(val)!;
      const sq = st[q];
      s = !sq ? null : sq.k === 'fixed' || sq.k === 'dash' ? sq : { k: 'copy', root: rootOf(q) };
    } else if (randomIn(val)) s = { k: 'rand' };
    if (!s) { bad = true; return; }
    for (const k of targets) { if (k >= st.length) { bad = true; return; } st[k] = s; }
  };
  const joinOf = (n: t.Node | null | undefined, scope: NodePath['scope']): boolean => {
    if (n && t.isIdentifier(n)) { const b = scope.getBinding(n.name); n = b && b.path.isVariableDeclarator() && b.constantViolations.length === 0 ? b.path.node.init : null; }
    return !!n && t.isCallExpression(n) && t.isMemberExpression(n.callee) && arrOf(n.callee) === arr && keyName(n.callee.property, n.callee.computed) === 'join'
      && t.isStringLiteral(n.arguments[0]) && (n.arguments[0] as t.StringLiteral).value === '';
  };
  body.traverse({
    Function(p: NodePath) { p.skip(); },
    ForStatement(p: NodePath<t.ForStatement>) {
      const test = p.node.test;
      if (arr || !test || !t.isBinaryExpression(test) || test.operator !== '<' || !t.isIdentifier(test.left) || !isNum(test.right)) return;
      const i = test.left.name, n = test.right.value;
      if (n < 32 || n > 40) return;
      let fill: { a: string; rnd: string; letters: UuidLayout['letters'] } | null = null;
      (p.get('body') as unknown as NodePath).traverse({
        Function(q: NodePath) { q.skip(); },
        AssignmentExpression(q: NodePath<t.AssignmentExpression>) {
          const l = q.node.left;
          if (fill || q.node.operator !== '=' || !t.isMemberExpression(l) || !l.computed || !t.isIdentifier(l.property, { name: i }) || !t.isIdentifier(l.object)) return;
          const rnd = randomIn(q.node.right);
          if (rnd) fill = { a: l.object.name, rnd, letters: lettersIn(q.get('right') as unknown as NodePath) };
        },
      } as any);
      if (!fill) return;
      const fl = fill as { a: string; rnd: string; letters: UuidLayout['letters'] };
      arr = fl.a; random = fl.rnd; letters = fl.letters;
      st = Array.from({ length: n }, () => ({ k: 'rand' }) as St);
    },
    AssignmentExpression(p: NodePath<t.AssignmentExpression>) {
      if (!arr || p.node.operator !== '=' || (p.parentPath.isAssignmentExpression() && p.parentPath.node.right === p.node)) return;
      // s[8] = s[13] = s[18] = s[23]：从里往外赋值，前几个都是最后那个值
      const targets: number[] = [];
      let q: NodePath = p;
      while (q.isAssignmentExpression() && q.node.operator === '=' && arrOf(q.node.left) === arr && idxOf(q.node.left) !== null) {
        targets.push(idxOf(q.node.left)!);
        q = q.get('right') as unknown as NodePath;
      }
      if (targets.length) apply(targets.reverse(), q);
    },
    ReturnStatement(p: NodePath<t.ReturnStatement>) {
      if (arr && joinOf(p.node.argument, p.scope)) joined = true;
    },
  } as any);
  if (!arr || !joined || bad || st.some((s) => !s)) return null;
  const layout = layoutOf(st, letters, true);
  if (!layout) return null;
  return { start: fp.node.start!, end: fp.node.end!, name: fnName(fp), how: 'chars', random, layout, count: st.filter((s) => s.k !== 'dash').length };
}

/** bytes：b[6] = b[6] & 15 | 64（版本 4）、b[8] = b[8] & 63 | 128（变体）——uuid 库的 v4 */
function bytesGen(fp: NodePath<t.Function>): UuidGen | null {
  let six = false, eight = false;
  t.traverseFast(fp.node.body, (x: any) => {
    if (x.type !== 'AssignmentExpression' || x.operator !== '=') return;
    const i = idxOf(x.left);
    if (i === 6 && orAnd(x.right, 64, 15)) six = true;
    if (i === 8 && orAnd(x.right, 128, 63)) eight = true;
  });
  if (!six || !eight) return null;
  // 随机字节常由另一个函数给（rng()）：看不到时也是随机的（第 4 版按规范就是随机生成的）
  return { start: fp.node.start!, end: fp.node.end!, name: fnName(fp), how: 'bytes', random: randomIn(fp.node) ?? '随机字节', layout: STANDARD };
}

/** 一段 ((1 + Math.random()) * 0x10000 | 0).toString(16).substring(1) 有几个字符（0x10000 是 16 的 4 次方：4 个） */
function segWidth(fn: t.Function): number | null {
  if (!randomIn(fn) || !callsProp(fn, 'toString', 16) || !(callsProp(fn, 'substring', 1) || callsProp(fn, 'substr', 1) || callsProp(fn, 'slice', 1))) return null;
  let k: number | null = null;
  t.traverseFast(fn, (x: any) => {
    if (k !== null || x.type !== 'NumericLiteral') return;
    for (let e = 2; e <= 8; e++) if (x.value === 16 ** e) k = e;
  });
  return k;
}
/** segments：return S4() + S4() + "-" + S4() + …（每段是随机的几位十六进制） */
function segmentsGen(fp: NodePath<t.Function>): UuidGen | null {
  const ret = singleReturn(fp);
  if (!ret || !t.isBinaryExpression(ret.node) || ret.node.operator !== '+') return null;
  const parts: NodePath[] = [];
  const flat = (p: NodePath): void => { if (p.isBinaryExpression() && p.node.operator === '+') { flat(p.get('left') as unknown as NodePath); flat(p.get('right') as unknown as NodePath); } else parts.push(p); };
  flat(ret);
  const st: St[] = [];
  const widths: number[] = [];
  let random: string | null = null;
  for (const p of parts) {
    if (p.isStringLiteral()) { if (!/^-*$/.test(p.node.value)) return null; for (let i = 0; i < p.node.value.length; i++) st.push({ k: 'dash' }); continue; }
    if (!p.isCallExpression() || !t.isIdentifier(p.node.callee) || p.node.arguments.length) return null;
    const f = fnOfBinding(p.scope.getBinding(p.node.callee.name));
    const w = f ? segWidth(f.node) : null;
    if (!w || !f) return null;
    random = random ?? randomIn(f.node);
    if (st.length && st[st.length - 1].k !== 'dash' && widths.length) widths[widths.length - 1] += w; else widths.push(w);
    for (let i = 0; i < w; i++) st.push({ k: 'rand' });
  }
  const layout = layoutOf(st, 'lower', false);
  if (!layout || !layout.dashes.length) return null;
  return { start: fp.node.start!, end: fp.node.end!, name: fnName(fp), how: 'segments', random, layout, segments: widths };
}

/** 函数里唯一的 return 的值（不算里面嵌套的函数）；箭头函数的表达式体也算 */
export function singleReturn(fp: NodePath<t.Function>): NodePath | null {
  const body = fp.get('body') as unknown as NodePath;
  if (!body.isBlockStatement()) return body.isExpression() ? body : null;
  const rets: NodePath<t.ReturnStatement>[] = [];
  body.traverse({ Function(p: NodePath) { p.skip(); }, ReturnStatement(p: NodePath<t.ReturnStatement>) { rets.push(p); } } as any);
  if (rets.length !== 1 || !rets[0].node.argument) return null;
  return rets[0].get('argument') as unknown as NodePath;
}

/** 绑定就是一个函数（函数声明、只赋值一次的变量的初始值是函数） */
function fnOfBinding(b: Binding | undefined): NodePath<t.Function> | null {
  if (!b || b.constantViolations.length) return null;
  if (b.path.isFunctionDeclaration()) return b.path as NodePath<t.Function>;
  if (b.path.isVariableDeclarator() && isFn(b.path.node.init)) return b.path.get('init') as unknown as NodePath<t.Function>;
  return null;
}

/** 模板：'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, …)；直接 crypto.randomUUID() */
function callGen(cp: NodePath<t.CallExpression>): UuidGen | null {
  const c = cp.node.callee;
  if (!t.isMemberExpression(c) && !t.isOptionalMemberExpression(c)) return null;
  const prop = keyName(c.property, c.computed);
  const at = { start: cp.node.start!, end: cp.node.end!, name: '' };
  if (prop === 'randomUUID' && cp.node.arguments.length === 0) return { ...at, how: 'randomUUID', random: 'crypto.randomUUID', layout: RANDOM_UUID };
  if (prop !== 'replace') return null;
  const [re, cb] = cp.node.arguments;
  if (!re || !t.isRegExpLiteral(re) || !re.flags.includes('g')) return null;
  const m = /^\[([0-9a-zA-Z]+)\]$/.exec(re.pattern) ?? /^([0-9a-zA-Z])$/.exec(re.pattern);
  if (!m) return null;
  const chars = [...m[1]];
  let text: string | null = t.isStringLiteral(c.object) ? c.object.value : null;
  if (text === null) { const ev = (cp.get('callee.object') as unknown as NodePath).evaluate(); if (ev.confident && typeof ev.value === 'string') text = ev.value; }
  if (text === null || !/^[0-9a-zA-Z-]{32,40}$/.test(text)) return null;
  // 回调：写在这里的函数，或同一作用域里的函数名
  let cbNode: t.Node | null = isFn(cb) ? cb : null;
  if (!cbNode && cb && t.isIdentifier(cb)) cbNode = fnOfBinding(cp.scope.getBinding(cb.name))?.node ?? null;
  const random = cbNode ? randomIn(cbNode) : null;
  if (!cbNode || !random) return null;
  const variant = chars.includes('y') && variantBits(cbNode) ? 'y' : chars.includes('8') && broofaBits(cbNode) ? '8' : null;
  const st: St[] = [];
  for (const ch of text) {
    if (chars.includes(ch)) st.push(ch === variant ? { k: 'variant' } : { k: 'rand' });
    else if (ch === '-') st.push({ k: 'dash' });
    else if (/[0-9a-f]/i.test(ch)) st.push({ k: 'fixed', ch: ch.toLowerCase() });
    else return null;
  }
  const layout = layoutOf(st, callsProp(cbNode, 'toString', 16) ? 'lower' : 'any', false);
  if (!layout) return null;
  return { ...at, how: 'template', random, layout, template: { text, chars, variant } };
}

/** 往回找的结果：生成函数、或不在这段代码里的函数名；中间取过一层摘要的带上 hash */
type Traced = { gen: UuidGen | null; unresolved: string | null; hash?: NonNullable<UuidSource['hash']> };

/** 这个函数是不是生成 UUID 的（按上面几种写法认；只是转一手的跟进去，最多几层）。hashed：外面已经取过一层摘要 */
function fnGen(fp: NodePath<t.Function>, steps: string[], tr: UuidTransform[], code: string, depth: number, hashed = false): Traced | null {
  const g = charsGen(fp) ?? bytesGen(fp) ?? segmentsGen(fp);
  if (g) return { gen: g, unresolved: null };
  const ret = singleReturn(fp);
  if (!ret) return null;
  const inner = traceValue(ret, steps, tr, code, depth + 1, hashed);
  // 模板、randomUUID 写在这个函数的 return 里：生成它的就是这个函数
  if (inner?.gen && (inner.gen.how === 'template' || inner.gen.how === 'randomUUID') && inner.gen.name === '') inner.gen = { ...inner.gen, start: fp.node.start!, end: fp.node.end!, name: fnName(fp) };
  return inner;
}

const snippet = (code: string, n: t.Node): string => code.slice(n.start!, n.end!).replace(/\s+/g, ' ').slice(0, 80);
/** 浏览器自带的全局函数、对象：不会是别的脚本里定义的生成函数（MD5 里 return String(h) 不用去别的脚本找 String） */
const BUILTINS = new Set(['String', 'Number', 'Boolean', 'Object', 'Array', 'Date', 'JSON', 'Math', 'RegExp', 'Symbol', 'BigInt', 'Error', 'Promise', 'Reflect',
  'parseInt', 'parseFloat', 'isNaN', 'isFinite', 'encodeURIComponent', 'decodeURIComponent', 'encodeURI', 'decodeURI', 'escape', 'unescape', 'btoa', 'atob',
  'setTimeout', 'setInterval', 'fetch', 'require', 'eval', 'Function', 'Uint8Array', 'ArrayBuffer', 'TextEncoder', 'TextDecoder', 'crypto', 'window', 'self', 'globalThis', 'document', 'navigator', 'location']);

/** 调用的函数：同一脚本里的声明、对象字面量里的方法；不在这段代码里的给出调用时用的名字（浏览器自带的不算） */
export function resolveCallee(p: NodePath<t.CallExpression>): { fp: NodePath<t.Function> | null; unresolved: string | null } {
  const c = p.node.callee;
  const prop = t.isMemberExpression(c) ? keyName(c.property, c.computed) : null;
  let fp: NodePath<t.Function> | null = null;
  let unresolved: string | null = null;
  if (t.isIdentifier(c)) {
    const b = p.scope.getBinding(c.name);
    if (!b) unresolved = BUILTINS.has(c.name) ? null : c.name;
    else fp = fnOfBinding(b);
  } else if (t.isMemberExpression(c) && t.isIdentifier(c.object) && prop) {
    const b = p.scope.getBinding(c.object.name);
    if (!b) unresolved = BUILTINS.has(c.object.name) ? null : prop;
    else if (b.path.isVariableDeclarator() && t.isObjectExpression(b.path.node.init)) {
      const props = (b.path.get('init.properties') as unknown as NodePath[]);
      const hit = props.find((x) => (x.isObjectProperty() || x.isObjectMethod()) && keyName((x.node as any).key, (x.node as any).computed) === prop);
      if (hit?.isObjectMethod()) fp = hit as unknown as NodePath<t.Function>;
      else if (hit?.isObjectProperty()) {
        const v = hit.get('value') as unknown as NodePath;
        if (v.isFunction()) fp = v as NodePath<t.Function>;
        else if (v.isIdentifier()) fp = fnOfBinding(v.scope.getBinding(v.node.name));
      }
    }
  }
  return { fp, unresolved };
}

/**
 * 输出十六进制的摘要函数，按名字认：md5、hex_md5、sha1、sha_256、SM3……（b64_md5、str_md5 这种输出不是十六进制，不算）。
 * 2026-12-06 kugou（Cookie kg_mid、mid、uuid）：生成的 UUID 又取了一次 MD5 再写进 Cookie
 */
const HASHES: [RegExp, string][] = [
  [/^(hex_?)?md5$/i, 'MD5'], [/^(hex_?)?sha_?1$/i, 'SHA-1'], [/^(hex_?)?sha_?224$/i, 'SHA-224'],
  [/^(hex_?)?sha_?256$/i, 'SHA-256'], [/^(hex_?)?sha_?512$/i, 'SHA-512'], [/^(hex_?)?sm3$/i, 'SM3'],
];
const hashAlgo = (name: string | null): string | null => (name ? HASHES.find(([re]) => re.test(name))?.[1] ?? null : null);

/** 从写入的值往回找：变量的初始值、函数调用的返回值，直到认出生成 UUID 的写法。hashed：外面已经取过一层摘要（只认一层） */
function traceValue(p: NodePath, steps: string[], tr: UuidTransform[], code: string, depth: number, hashed = false): Traced | null {
  if (depth > 6) return null;
  if (p.isSequenceExpression()) { const es = p.get('expressions') as unknown as NodePath[]; return traceValue(es[es.length - 1], steps, tr, code, depth + 1, hashed); }
  if (p.isCallExpression()) {
    const c = p.node.callee;
    const prop = t.isMemberExpression(c) ? keyName(c.property, c.computed) : null;
    const obj = (): NodePath => p.get('callee.object') as unknown as NodePath;
    // 转大小写、去掉连字符：还是同一个 UUID
    if ((prop === 'toUpperCase' || prop === 'toLowerCase') && p.node.arguments.length === 0) { tr.unshift(prop === 'toUpperCase' ? 'upper' : 'lower'); return traceValue(obj(), steps, tr, code, depth + 1, hashed); }
    if (prop === 'replace' && t.isRegExpLiteral(p.node.arguments[0]) && /^\\?-$/.test((p.node.arguments[0] as t.RegExpLiteral).pattern) && (p.node.arguments[0] as t.RegExpLiteral).flags.includes('g')
      && t.isStringLiteral(p.node.arguments[1]) && (p.node.arguments[1] as t.StringLiteral).value === '') { tr.unshift('strip-dashes'); return traceValue(obj(), steps, tr, code, depth + 1, hashed); }
    if (prop === 'replaceAll' && t.isStringLiteral(p.node.arguments[0]) && (p.node.arguments[0] as t.StringLiteral).value === '-' && t.isStringLiteral(p.node.arguments[1]) && (p.node.arguments[1] as t.StringLiteral).value === '') { tr.unshift('strip-dashes'); return traceValue(obj(), steps, tr, code, depth + 1, hashed); }
    // 摘要：md5(uuid())。往里找唯一的参数；摘要里面做的处理（去掉连字符、转大小写）改变的是被摘要的串，记在 hash.inner，
    // 不进 transforms（transforms 只记摘要外面的）；摘要套摘要不认。
    // 只认一个参数的：blueimp-md5 的 md5(x, key) 是 HMAC-MD5，md5(x, key, true) 返回的是原始字节（93 审查 4fb02fd）
    const hashName = t.isIdentifier(c) ? c.name : prop;
    const algo = hashAlgo(hashName);
    if (algo && p.node.arguments.length >= 1) {
      const a0 = (p.get('arguments') as unknown as NodePath[])[0];
      if (hashed || p.node.arguments.length !== 1 || !a0.isExpression()) return null;
      const innerTr: UuidTransform[] = [];
      const inner = traceValue(a0, steps, innerTr, code, depth + 1, true);
      if (!inner || (!inner.gen && !inner.unresolved)) return null;
      const { fp } = resolveCallee(p as NodePath<t.CallExpression>);
      return { ...inner, hash: { name: hashName!, algo, fn: fp ? { start: fp.node.start!, end: fp.node.end! } : null, ...(innerTr.length ? { inner: innerTr } : {}) } };
    }
    const direct = callGen(p as NodePath<t.CallExpression>);
    if (direct) return { gen: direct, unresolved: null };
    const { fp, unresolved } = resolveCallee(p as NodePath<t.CallExpression>);
    if (unresolved) return { gen: null, unresolved };
    if (!fp) return null;
    return fnGen(fp, steps, tr, code, depth, hashed);
  }
  if (p.isIdentifier()) {
    const v = valueOf(p as NodePath<t.Identifier>);
    if (!v) return null;
    steps.push(p.node.name + ' = ' + snippet(code, v.node));
    return traceValue(v, steps, tr, code, depth + 1, hashed);
  }
  return null;
}

/**
 * 变量在这里的值是哪一次赋的：只赋过一次值的（初始值、或唯一的一次 =），照原来的做法；
 * 赋过几次的（var 重复声明、几处 =）用 reachingDef，定不了时 null
 */
export function valueOf(id: NodePath<t.Identifier>): NodePath | null {
  const b = id.scope.getBinding(id.node.name);
  if (!b || b.kind === 'param' || b.kind === 'module' || !b.path.isVariableDeclarator()) return null;
  const vals: NodePath[] = [];
  let plain = true;
  if (b.path.node.init) vals.push(b.path.get('init') as unknown as NodePath);
  for (const v of b.constantViolations) {
    if (!v.isAssignmentExpression() || v.node.operator !== '=') { plain = false; break; }
    vals.push(v.get('right') as unknown as NodePath);
  }
  if (plain && vals.length <= 1) return vals[0] ?? null;
  return reachingDef(id, b);
}

const LOOPS = new Set(['ForStatement', 'ForInStatement', 'ForOfStatement', 'WhileStatement', 'DoWhileStatement']);
/**
 * x 是不是它的父节点里有条件执行的那一部分：if、?: 的分支，&& || ?? 的右边，参数默认值，switch 的一个 case，循环体，
 * try 块（中途抛错时后面的不执行）、catch 块，可选链 ?. 后面的部分。是的给出那一部分（switch 给整个 case）
 */
function armOf(x: NodePath): t.Node | null {
  const par = x.parentPath;
  if (!par) return null;
  const key = x.listKey ?? x.key;
  const n = par.node;
  switch (n.type) {
    case 'IfStatement': case 'ConditionalExpression': return key === 'consequent' || key === 'alternate' ? x.node : null;
    case 'LogicalExpression': case 'AssignmentPattern': return key === 'right' ? x.node : null;
    case 'SwitchCase': return key === 'consequent' ? n : null;
    case 'CatchClause': return key === 'body' ? x.node : null;
    case 'TryStatement': return key === 'block' ? x.node : null;
    case 'OptionalCallExpression': return key === 'arguments' ? x.node : null;
    case 'OptionalMemberExpression': return key === 'property' ? x.node : null;
    // a ||= b、a &&= b、a ??= b：左边已有值（或没有值）时右边不执行（93 审查 4fb02fd）
    case 'AssignmentExpression': return key === 'right' && (n.operator === '||=' || n.operator === '&&=' || n.operator === '??=') ? x.node : null;
    // 带标签的块：块里有 break 这个标签时，可以跳过后面的赋值（out: { if (skip) break out; n = uuid(); }）。没有这样的 break 的照常；带标签的循环照循环算
    case 'LabeledStatement': {
      if (key !== 'body' || LOOPS.has(x.node.type)) return null;
      const label = n.label.name;
      let breaks = false;
      x.traverse({ Function(q: NodePath) { q.skip(); }, BreakStatement(q: NodePath<t.BreakStatement>) { if (q.node.label?.name === label) { breaks = true; q.stop(); } } } as any);
      return breaks ? x.node : null;
    }
  }
  return LOOPS.has(n.type) && (key === 'body' || key === 'update') ? x.node : null;
}
const covers = (n: t.Node, s: number, e: number): boolean => n.start != null && n.end != null && n.start <= s && e <= n.end;

/**
 * 赋过几次值的变量：取用的地方之前最后一次赋值（var 重复声明的初始值、= 的右边），且它支配用的地方——
 * 它所在的每一个有条件执行的部分（armOf）都包含用的地方，执行到用的地方时它一定执行过。
 * 定不了的都给 null：有 += / ++ / for-in / 解构这类赋值；有赋值在别的函数里（闭包里改的，什么时候执行不知道）；
 * 用的地方在循环里、选中的那次在循环外，而循环里还有别的赋值（下一圈先到这里的是那一次）。
 * 2026-12-06 kugou：var n = Guid() 在 if 分支里，else 分支里又 var n = 画布指纹；写 Cookie 的 Md5(n) 在 if 分支里，用的是前一个
 */
function reachingDef(use: NodePath<t.Identifier>, b: Binding): NodePath | null {
  const name = use.node.name;
  const defs: { path: NodePath; value: NodePath }[] = [];
  const add = (d: NodePath): boolean => {
    if (d.isVariableDeclarator()) {
      if (!t.isIdentifier(d.node.id, { name })) return false;
      // for (var n of list) / for (var n in obj)：没有初始值，但每一圈都给 n 赋值（93 审查 4fb02fd）：定不了
      const decl = d.parentPath;
      if (decl?.parentPath && (decl.parentPath.isForInStatement() || decl.parentPath.isForOfStatement()) && decl.key === 'left') return false;
      // 没有初始值的重复声明（var n;）不改变值
      if (d.node.init) defs.push({ path: d, value: d.get('init') as unknown as NodePath });
      return true;
    }
    if (d.isAssignmentExpression() && d.node.operator === '=' && t.isIdentifier(d.node.left, { name })) { defs.push({ path: d, value: d.get('right') as unknown as NodePath }); return true; }
    return false;
  };
  if (!add(b.path)) return null;
  for (const v of b.constantViolations) if (!add(v)) return null;
  const fn = use.getFunctionParent()?.node ?? null;
  if (defs.some((d) => (d.path.getFunctionParent()?.node ?? null) !== fn)) return null;
  const us = use.node.start, ue = use.node.end;
  if (us == null || ue == null) return null;
  let chosen: { path: NodePath; value: NodePath } | null = null;
  for (const d of defs) { const e = d.path.node.end; if (e != null && e <= us && (!chosen || e > chosen.path.node.end!)) chosen = d; }
  if (!chosen || chosen.path.node.start == null) return null;
  const pick = chosen;
  const ps = pick.path.node.start!, pe = pick.path.node.end!;
  // 选中的那次在循环里每一圈都会重新执行的部分（循环体、条件、update）：这个循环不用管。
  // for 的 init、for-in/of 的 right 只执行一次，算在循环外面（for (var n = uuid(); …) { 用 n; n = other(); }：第二圈用的是 other()，93 审查 4fb02fd）
  const onceIn = (loop: t.Node): boolean => (t.isForStatement(loop) && !!loop.init && covers(loop.init, ps, pe))
    || ((t.isForInStatement(loop) || t.isForOfStatement(loop)) && covers(loop.right, ps, pe));
  for (let q: NodePath | null = use.parentPath; q && q.node !== fn; q = q.parentPath) {
    if (!LOOPS.has(q.node.type) || (covers(q.node, ps, pe) && !onceIn(q.node))) continue;
    const loop = q.node;
    if (defs.some((d) => d !== pick && covers(loop, d.path.node.start!, d.path.node.end!))) return null;
  }
  for (let x: NodePath = pick.path; x.parentPath && x.node !== fn; x = x.parentPath) {
    const arm = armOf(x);
    if (arm && !covers(arm, us, ue)) return null;
  }
  return pick.value;
}

/** 名字里有 cookie 的（Cookie.write、$.cookie、getCookie；同 field-writers 的 cookieName） */
function cookieNamed(n: t.Node): boolean {
  if (t.isIdentifier(n)) return /cookie/i.test(n.name);
  if (t.isMemberExpression(n)) { const k = keyName(n.property, n.computed); return (!!k && /cookie/i.test(k)) || cookieNamed(n.object); }
  return false;
}
/** 读名为 name 的 Cookie 的调用：Cookie.read("x")、Cookies.get("x")、getCookie("x")、$.cookie("x")（只有一个参数的） */
function cookieReadCall(n: t.Node, name: string): n is t.CallExpression {
  if (!t.isCallExpression(n) || !cookieNamed(n.callee) || !t.isStringLiteral(n.arguments[0], { value: name })) return false;
  const own = t.isIdentifier(n.callee) ? n.callee.name : t.isMemberExpression(n.callee) ? keyName(n.callee.property, n.callee.computed) : null;
  if (own && /^(set|write|add|put|remove|delete|del|clear|erase)/i.test(own)) return false;
  const m = own ? /^(get|read)/i.exec(own) : null;
  const rest = m ? own!.slice(m[0].length) : null;
  return (rest !== null && (rest === '' || /^[A-Z_$0-9]/.test(rest) || /^cookie/i.test(rest))) || n.arguments.length === 1;
}
/**
 * 写 Cookie 的调用（Cookie.write("x", 值)）在一个 if 里，if 的条件直接读了同名 Cookie、或条件里的变量在那里的值是读到的
 * （var e = Cookie.read("x"); if (IsEmpty(e)) { … Cookie.write("x", …) }）：没有这个 Cookie 时才生成、写进去。
 * 给出读的那一处、那个 if 的条件、写入在哪一支；套着几层 if 时取最里面那个对得上的
 */
function cookieReadOf(w: NodePath): NonNullable<UuidSource['cookieRead']> | null {
  if (!w.isCallExpression() || !cookieNamed(w.node.callee) || !t.isStringLiteral(w.node.arguments[0]) || w.node.start == null) return null;
  const name = w.node.arguments[0].value, ws = w.node.start;
  const fn = w.getFunctionParent()?.node ?? null;
  const fnOf = (q: NodePath): t.Node | null => q.getFunctionParent()?.node ?? null;
  const ok = (n: t.Node | null | undefined, q: NodePath): { start: number; end: number } | null =>
    n && n !== w.node && cookieReadCall(n, name) && n.start != null && n.end != null && n.end <= ws && fnOf(q) === fn ? { start: n.start, end: n.end } : null;
  for (let x: NodePath = w; x.parentPath && x.node !== fn; x = x.parentPath) {
    const par = x.parentPath;
    if (!par.isIfStatement() || (x.key !== 'consequent' && x.key !== 'alternate')) continue;
    // look 在回调里给 hit 赋值：写成 as，免得 TypeScript 把它当成一直是 null
    let hit = null as { start: number; end: number } | null;
    const look = (q: NodePath): void => {
      if (hit) return;
      if (q.isCallExpression()) hit = ok(q.node, q);
      else if (q.isIdentifier() && q.isReferencedIdentifier()) {
        // 读的那一次要支配条件（每条路径上都执行过）：if (useCookie) e = Cookie.read("x") 这种只在有时读，不算（93 审查 4fb02fd）。
        // 只赋过一次值的也走 reachingDef（valueOf 的单值路径不看支配）
        const b = q.scope.getBinding(q.node.name);
        if (!b || b.kind === 'param' || b.kind === 'module' || !b.path.isVariableDeclarator()) return;
        const v = reachingDef(q as NodePath<t.Identifier>, b);
        if (!v) return;
        // var e = Cookie.read("x") || ""
        const n = v.isLogicalExpression() ? v.node.left : v.node;
        hit = ok(n, v);
      }
    };
    const test = par.get('test') as unknown as NodePath;
    look(test);
    test.traverse({ Function(q: NodePath) { q.skip(); }, CallExpression: look, Identifier: look } as any);
    const tn = test.node;
    if (hit && tn.start != null && tn.end != null) return { start: hit.start, end: hit.end, test: { start: tn.start, end: tn.end }, branch: x.key === 'consequent' ? 'then' : 'else' };
  }
  return null;
}

/** 写入位置写进去的值（setRequestHeader("x", 值)、{ x: 值 }、a.x = 值、headers.set("x", 值)） */
function writtenValue(p: NodePath): NodePath | null {
  if (p.isObjectProperty()) return p.get('value') as unknown as NodePath;
  if (p.isAssignmentExpression()) return p.get('right') as unknown as NodePath;
  if (p.isCallExpression() && p.node.arguments.length >= 2) return p.get('arguments.1') as unknown as NodePath;
  return null;
}

/** 每个写入位置写进去的值是不是生成 UUID 的函数给的（offsets：field-writers 给的 start） */
export function uuidSources(ast: File, code: string, offsets: number[]): UuidSource[] {
  const want = new Set(offsets);
  const at = new Map<number, NodePath>();
  const visit = (p: NodePath): void => { const s = p.node.start; if (s != null && want.has(s) && !at.has(s)) at.set(s, p); };
  traverse(ast, { ObjectProperty: visit, AssignmentExpression: visit, CallExpression: visit } as any);
  return offsets.map((o) => {
    const res: UuidSource = { writer: o, gen: null, steps: [], unresolved: null, transforms: [] };
    const w = at.get(o);
    if (w) { try { const cr = cookieReadOf(w); if (cr) res.cookieRead = cr; } catch { /* 认不出 */ } }
    const v = w ? writtenValue(w) : null;
    if (!v) return res;
    try {
      const got = traceValue(v, res.steps, res.transforms, code, 0);
      if (got) { res.gen = got.gen; res.unresolved = got.unresolved; if (got.hash) res.hash = got.hash; }
    } catch { /* 认不出 */ }
    if (!res.gen && !res.unresolved) { res.steps = []; res.transforms = []; delete res.hash; }
    return res;
  });
}

/** 别的脚本里：叫这些名字的函数里生成 UUID 的（写入位置调用的函数在别的脚本里时用） */
export function uuidGensNamed(ast: File, code: string, names: string[]): UuidGen[] {
  const out: UuidGen[] = [];
  traverse(ast, {
    Function(p: NodePath<t.Function>) {
      if (out.length >= 4 || !names.includes(fnName(p))) return;
      try { const g = fnGen(p, [], [], code, 0); if (g?.gen) out.push(g.gen); } catch { /* 认不出 */ }
    },
  } as any);
  return out;
}

/** 生成之后又转了大小写、去掉了连字符：格式跟着变 */
export function uuidLayoutAfter(l: UuidLayout, tr: UuidTransform[]): UuidLayout {
  let out = l;
  for (const x of tr) {
    if (x === 'upper' || x === 'lower') { out = { ...out, letters: x }; continue; }
    if (out.standard || !out.dashes.length) { out = { ...out, ...(out.standard ? {} : { dashes: [] }) }; continue; }
    const ds = out.dashes;
    const map = (i: number): number => i - ds.filter((d) => d < i).length;
    out = {
      ...out, length: out.length === null ? null : out.length - ds.length, dashes: [],
      version: out.version ? { at: map(out.version.at), digit: out.version.digit } : null,
      variant: out.variant === null ? null : map(out.variant),
      same: out.same.map((g) => g.map(map)),
    };
  }
  return out;
}

/** 线上的值符不符合这个格式 */
export function uuidFits(value: string, l: UuidLayout): boolean {
  const v = value.trim();
  if (l.standard) {
    if (v.length === 36) return fits(v, { ...l, length: 36, dashes: [8, 13, 18, 23], version: l.version && { at: 14, digit: l.version.digit }, variant: 19 });
    if (v.length === 32) return fits(v, { ...l, length: 32, dashes: [], version: l.version && { at: 12, digit: l.version.digit }, variant: 16 });
    return false;
  }
  return fits(v, l);
}
function fits(v: string, l: UuidLayout): boolean {
  if (l.length !== null && v.length !== l.length) return false;
  const dash = new Set(l.dashes);
  for (let i = 0; i < v.length; i++) {
    const c = v[i];
    if (dash.has(i)) { if (c !== '-') return false; continue; }
    if (!/[0-9a-fA-F]/.test(c)) return false;
    if ((l.letters === 'lower' && /[A-F]/.test(c)) || (l.letters === 'upper' && /[a-f]/.test(c))) return false;
  }
  if (l.version && (v[l.version.at] ?? '').toLowerCase() !== l.version.digit) return false;
  if (l.variant !== null && !/^[89ab]$/i.test(v[l.variant] ?? '')) return false;
  return l.same.every((g) => g.every((i) => v[i] === v[g[0]]));
}

const nth = (i: number): string => '第 ' + (i + 1) + ' 个';
const list = (xs: number[]): string => xs.map((i) => i + 1).join('、');

/** 格式写成一句话：32 个小写的十六进制字符，第 15 个是 4，第 20 个是 8、9、a、b 之一，第 9、14、19 个与第 24 个相同 */
export function uuidLayoutText(l: UuidLayout): string {
  if (l.standard) return '带连字符的 36 个字符（8-4-4-4-12）或不带连字符的 32 个，版本位是 4，变体位是 8、9、a、b 之一';
  const hex = (l.length ?? 0) - l.dashes.length;
  const kind = (l.letters === 'lower' ? '小写的' : l.letters === 'upper' ? '大写的' : '') + '十六进制字符';
  const parts = [l.dashes.length ? l.length + ' 个字符，' + hex + ' 个' + kind + '用连字符分成 ' + (l.dashes.length + 1) + ' 段' : hex + ' 个' + kind];
  if (l.version) parts.push(nth(l.version.at) + '是 ' + l.version.digit);
  if (l.variant !== null) parts.push(nth(l.variant) + '是 8、9、a、b 之一');
  for (const g of l.same) parts.push('第 ' + list(g.slice(1)) + ' 个与第 ' + (g[0] + 1) + ' 个相同');
  return parts.join('，');
}

/** 生成的方法写成一句话（依据） */
export function uuidHowText(g: UuidGen): string {
  const who = g.name || '这里';
  const l = g.layout;
  switch (g.how) {
    case 'randomUUID':
      return (g.name ? g.name + ' 调用' : '调用') + '浏览器自带的 crypto.randomUUID()，它按规范生成第 4 版 UUID';
    case 'template': {
      const tp = g.template!;
      const rand = tp.chars.filter((c) => c !== tp.variant);
      return who + ' 用 ' + g.random + ' 把模板 "' + tp.text + '" 里的 ' + rand.join('、') + ' 换成随机的十六进制字符'
        + (tp.variant ? '、' + tp.variant + ' 换成 8、9、a、b 之一' : '');
    }
    case 'chars':
      return who + ' 用 ' + g.random + ' 逐个取 ' + g.count + ' 个随机的十六进制字符，再把' + (l.version ? nth(l.version.at) + '固定成 ' + l.version.digit : '')
        + (l.variant !== null ? '、' + nth(l.variant) + '变成 8、9、a、b 之一' : '')
        + (l.dashes.length ? '，第 ' + list(l.dashes) + ' 个放连字符' : '')
        + l.same.map((s) => '，第 ' + list(s.slice(1)) + ' 个抄了第 ' + (s[0] + 1) + ' 个').join('');
    case 'bytes':
      return who + ' 取 16 个随机字节，把第 7 个字节的高 4 位设成 0100（版本 4）、第 9 个字节的高 2 位设成 10（变体），这是 uuid 库生成第 4 版 UUID 的方法';
    case 'segments':
      return who + ' 用 ' + g.random + ' 取 ' + (g.segments ?? []).join('、') + ' 个随机的十六进制字符，用连字符连起来';
  }
}

/** 生成函数给的就是标准写法：36 个字符，8-4-4-4-12 带连字符（bytes 的按标准位置转成文字） */
const standardForm = (l: UuidLayout): boolean => !!l.standard || (l.length === 36 && l.dashes.join() === STANDARD.dashes.join());

/**
 * 「加密方式」那一行写什么。2026-12-17 用户（birdreport 的 requestid：32 个字符、没有连字符，第 15 个固定是 4）：标题只写「UUID（第 4 版，随机生成）」，没有点明是变体。
 * 生成函数自己给的格式有第 4 版的版本位和变体位、又不是标准的 36 个字符带连字符的，写成变体；标准的生成以后再去掉连字符的（tr 里有 strip-dashes）不算
 */
export function uuidTitle(g: UuidGen, tr: UuidTransform[]): string {
  const { version, variant } = g.layout, random = g.random ? '，随机生成' : '';
  if (!version) return 'UUID（随机生成；这种写法没有设版本位）';
  if (version.digit === '4' && variant !== null && !standardForm(g.layout) && !tr.includes('strip-dashes')) return 'UUID v4 变体（非标准 36 位带横线写法' + random + '）';
  return 'UUID（第 ' + version.digit + ' 版' + random + '）';
}

/** 是哪一种 UUID：第 4 版（随机）、没有版本位的…… */
export function uuidKindText(g: UuidGen): string {
  const l = g.layout;
  if (!l.version) return '这是 UUID 的写法（8-4-4-4-12），但没有按规范设版本位、变体位，只是随机的十六进制';
  const v = l.version.digit === '4' ? 'UUID 第 4 版（随机生成）' : 'UUID 第 ' + l.version.digit + ' 版';
  return '这是 ' + v + '的版本位' + (l.variant !== null || l.standard ? '和变体位' : '') + (!l.standard && !l.dashes.length ? '，只是没有加连字符' : '');
}
