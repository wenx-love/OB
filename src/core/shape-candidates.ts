/**
 * 2026-12-14 《加密位置从值出发》（用户：「能不能插件自己分析出加密位置，比如一个陌生的没见过的网站」）。
 * 原来记录加密调用只在认得出的函数上等着（crypto-calls.ts 的 cryptoEntries：CryptoJS 的入口、名字像加密 / 签名的、含摘要常量的），
 * 网站自己写的算法、名字又被压缩了的，一个也等不到。用户同意改成「按代码写法挑函数 + 停下时往上找调用者」：
 * 这里按代码在干什么给每个函数打分，不看名字。满足下面任一条的算候选：
 *   - 做散列、加密的：循环里有 4 个以上位运算、有 Math.imul，或者有字符转数字（charCodeAt / fromCharCode）又有位运算；
 *   - 做编码的：循环里有字符转数字，或者有 toString(16) 这类进制转换（十六进制、Base64 一类）；
 *   - 混淆过的（规则 B）：循环里有位运算，又调用了名字藏起来的方法 x[变量](…)——混淆能把方法名藏进字符串表，运算符藏不住。
 * 传给 map、forEach、reduce、replace 的回调当成循环（回调里逐个处理字符的写法）。
 * 记录时在候选的入口和返回处下断点；停在入口时，调用它的那几层还在执行，后台当场在它们返回的地方也下断点（call-recorder.ts 的 climb），
 * 谁返回了请求里的值，最里面那个就是算出值的函数。
 * S1 实测（D:\Temp\ob-recover\7c-s1，Chrome 159）：本地测试页 a、b、c 和七麦都在第 1 次请求定到；七麦 26,688 个函数挑出 128 个，
 * 规则 B 在全站只命中 3 个，正好是签名模块里的两个异或函数和一个 FNV 散列。
 */
import type { File } from '@babel/types';
import { traverse } from './transforms/_common.js';
import { fnName } from './crypto-detect.js';

export interface ShapeCandidate {
  /** 显示用：函数 h（循环里有异或、名字藏起来的调用） */
  label: string;
  /** 函数在原文里的范围、函数体开始的位置（一定在这个函数里面：按它问 V8 这个函数里可以停的位置） */
  start: number;
  end: number;
  bodyStart: number;
  /** 分数越高越像在做计算 */
  score: number;
}

/** 一个脚本最多给几个候选（按分数，高的在前） */
export const SHAPE_PER_SCRIPT = 60;
const BIT_BIN = new Set(['^', '&', '|', '<<', '>>', '>>>']);
const BIT_ASG = new Set(['^=', '&=', '|=', '<<=', '>>=', '>>>=']);
const CHR = new Set(['charCodeAt', 'fromCharCode', 'codePointAt', 'fromCodePoint']);
const ENC = new Set(['btoa', 'atob', 'encodeURIComponent', 'escape', 'unescape']);
const ITER = new Set(['map', 'forEach', 'reduce', 'reduceRight', 'filter', 'some', 'every', 'replace', 'replaceAll', 'from', 'sort', 'find', 'findIndex']);
const RADIX = new Set([2, 16, 32, 36]);

interface Tally { start: number; end: number; bodyStart: number; name: string; bit: number; xor: number; imul: number; chr: number; radix: number; enc: number; loop: number; hidden: number }

/** 被调用的是哪个方法：a.b(…) 的 b、a["b"](…) 的 b、b(…) 的 b；a[变量](…) 是空串 */
function callName(c: any): string {
  if (c?.type === 'Identifier') return c.name;
  if (c?.type !== 'MemberExpression') return '';
  if (!c.computed && c.property?.type === 'Identifier') return c.property.name;
  if (c.property?.type === 'StringLiteral') return c.property.value;
  return '';
}
/** 方法名藏起来的调用：a[变量](…)、a[f(…)](…)（名字是运行时才有的字符串） */
function hiddenCall(c: any): boolean {
  return c?.type === 'MemberExpression' && c.computed && c.property?.type !== 'StringLiteral' && c.property?.type !== 'NumericLiteral';
}

/**
 * 2026-12-14 DeepSeek 验收 G（Bilibili 点 w_rid 后页面卡死）：框架代码里的位运算大多是在看标志位，不是在算——Vue 的 patchElement 里
 * if (patchFlag & 16)、patchFlag & 2 && …，move、hydrateNode 里 shapeFlag & 6，webpack 的 1 & o && …，SVG 路径库的 g.type & we.ARC。
 * 原来这些都算位运算，循环里凑够 4 个就挑出来了；记录时停在 Vue 的渲染函数里，页面的一次更新再也做不完（同一份脚本里不经扩展、
 * 只用一个调试会话停下马上继续也一样）。这几种不算：
 *   - a & b 的结果只当真假用：if / while / for / 三元的条件，&& || 的一边，!，和数字比（!== 0、=== 4）；
 *   - 设、清、带上标志：x |= 4、x |= y.flag & 16、x &= ~4（压缩后是 x &= -5）；
 *   - ~s.indexOf(t) 这种「找到没有」的写法。
 * 散列、加密里的位运算结果都接着算（移位、异或、下标、赋给变量），照样算。
 */
const COMPARE = new Set(['===', '!==', '==', '!=', '>', '<', '>=', '<=']);
const FOUND = new Set(['indexOf', 'lastIndexOf', 'search', 'findIndex']);
/** 像标志位的数字：不是 0 的正整数，最多两个比特（1、2、4、6、16、512…） */
function flagLit(n: any): boolean {
  if (n?.type !== 'NumericLiteral' || !Number.isInteger(n.value) || n.value <= 0 || n.value > 0xffffffff) return false;
  let x = n.value >>> 0, c = 0;
  while (x) { c += x & 1; x >>>= 1; }
  return c <= 2;
}
/** 清标志位用的数：~4，或压缩后的 -5 */
function clearLit(n: any): boolean {
  if (n?.type === 'UnaryExpression' && n.operator === '~') return flagLit(n.argument);
  if (n?.type === 'UnaryExpression' && n.operator === '-' && n.argument?.type === 'NumericLiteral' && Number.isInteger(n.argument.value)) return flagLit({ type: 'NumericLiteral', value: n.argument.value - 1 });
  return false;
}
/** 这个 a & b 的结果只当真假用（条件、&& || 的一边、!、和数字比；逗号表达式里丢掉的也算） */
function asTest(p: any): boolean {
  let cur = p;
  for (let k = 0; k < 8; k++) {
    const par = cur.parentPath;
    const n = par?.node;
    if (!n) return false;
    if (par.isIfStatement() || par.isWhileStatement() || par.isDoWhileStatement() || par.isForStatement() || par.isConditionalExpression()) return n.test === cur.node;
    if (par.isLogicalExpression()) return true;
    if (par.isUnaryExpression() && n.operator === '!') return true;
    if (par.isBinaryExpression() && COMPARE.has(n.operator)) return (n.left === cur.node ? n.right : n.left)?.type === 'NumericLiteral';
    if (par.isSequenceExpression()) {
      if (n.expressions[n.expressions.length - 1] !== cur.node) return true;
      cur = par;
      continue;
    }
    if (par.isParenthesizedExpression?.()) { cur = par; continue; }
    return false;
  }
  return false;
}
/** a & b 在看、带上标志位，不是在算（见上） */
function flagAnd(p: any): boolean {
  if (asTest(p)) return true;
  const n = p.node, par = p.parent;
  // x |= y.flag & 16：把别处的标志带过来
  if (par?.type === 'AssignmentExpression' && par.operator === '|=' && par.right === n) return flagLit(n.left) || flagLit(n.right);
  return false;
}
/** x |= 4、x |= y.flag & 16、x &= ~4：设、清标志位 */
function flagAssign(n: any): boolean {
  if (n.operator === '|=') return flagLit(n.right) || (n.right?.type === 'BinaryExpression' && n.right.operator === '&' && (flagLit(n.right.left) || flagLit(n.right.right)));
  if (n.operator === '&=') return clearLit(n.right);
  return false;
}
/** ~ 不算的：~s.indexOf(t)（找到没有）、x &= ~4 里清标志位的那个 */
function idiomNot(p: any): boolean {
  const n = p.node, par = p.parent;
  if (n.argument?.type === 'CallExpression' && FOUND.has(callName(n.argument.callee))) return true;
  return par?.type === 'AssignmentExpression' && par.operator === '&=' && par.right === n && flagLit(n.argument);
}

function scoreOf(f: Tally): number {
  const looping = f.loop > 0;
  const core = looping && (f.bit >= 4 || f.imul > 0 || (f.chr > 0 && f.bit > 0) || (f.bit >= 1 && f.hidden > 0));
  const encoding = (looping && f.chr > 0) || f.radix > 0;
  if (!core && !encoding) return 0;
  return f.bit + 3 * f.imul + 2 * f.chr + 2 * f.radix + f.enc + (looping ? 2 : 0) + (f.xor > 0 ? 2 : 0);
}

function whyOf(f: Tally): string {
  const parts: string[] = [];
  if (f.xor) parts.push('异或');
  else if (f.bit) parts.push('位运算');
  if (f.imul) parts.push('Math.imul');
  if (f.chr) parts.push('字符转数字');
  if (f.radix) parts.push('进制转换');
  if (f.hidden && !f.chr && f.bit) parts.push('名字藏起来的调用');
  return (f.loop ? '循环里有' : '有') + parts.join('、');
}

/** 脚本里按写法挑出的做计算的函数，分数高的在前，最多 max 个 */
export function shapeCandidates(ast: File, max = SHAPE_PER_SCRIPT): ShapeCandidate[] {
  const out: (ShapeCandidate & { size: number })[] = [];
  const stack: Tally[] = [];
  const top = (): Tally | undefined => stack[stack.length - 1];
  traverse(ast as any, {
    Function: {
      enter(p: any) {
        const f = p.node;
        if (f.start == null || f.end == null || f.body?.start == null) { stack.push({ start: -1, end: -1, bodyStart: -1, name: '', bit: 0, xor: 0, imul: 0, chr: 0, radix: 0, enc: 0, loop: 0, hidden: 0 }); return; }
        // 传给 map / forEach / reduce / replace… 的回调：逐个处理，当成循环
        const pp = p.parentPath;
        const callback = !!pp?.isCallExpression?.() && pp.node.arguments.includes(f) && ITER.has(callName(pp.node.callee));
        stack.push({ start: f.start, end: f.end, bodyStart: f.body.start, name: fnName(p), bit: 0, xor: 0, imul: 0, chr: 0, radix: 0, enc: 0, loop: callback ? 1 : 0, hidden: 0 });
      },
      exit() {
        const f = stack.pop();
        if (!f || f.start < 0) return;
        const score = scoreOf(f);
        if (score > 0) out.push({ label: '函数 ' + (f.name || '(匿名函数)') + '（' + whyOf(f) + '）', start: f.start, end: f.end, bodyStart: f.bodyStart, score, size: f.end - f.start });
      },
    },
    BinaryExpression(p: any) {
      const f = top();
      if (!f || !BIT_BIN.has(p.node.operator) || (p.node.operator === '&' && flagAnd(p))) return;
      f.bit++;
      if (p.node.operator === '^') f.xor++;
    },
    AssignmentExpression(p: any) {
      const f = top();
      if (!f || !BIT_ASG.has(p.node.operator) || flagAssign(p.node)) return;
      f.bit++;
      if (p.node.operator === '^=') f.xor++;
    },
    UnaryExpression(p: any) { const f = top(); if (f && p.node.operator === '~' && !idiomNot(p)) f.bit++; },
    CallExpression(p: any) {
      const f = top();
      if (!f) return;
      const callee = p.node.callee;
      const n = callName(callee);
      if (hiddenCall(callee)) f.hidden++;
      // 这个函数里调用了 map / forEach…（带回调）：它自己也在逐个处理
      if (ITER.has(n) && p.node.arguments.some((a: any) => a.type === 'FunctionExpression' || a.type === 'ArrowFunctionExpression')) f.loop++;
      if (CHR.has(n)) f.chr++;
      else if (n === 'imul') f.imul++;
      else if (ENC.has(n)) f.enc++;
      else if (n === 'toString' && p.node.arguments.length === 1 && p.node.arguments[0].type === 'NumericLiteral' && RADIX.has(p.node.arguments[0].value)) f.radix++;
    },
    'ForStatement|WhileStatement|DoWhileStatement|ForInStatement|ForOfStatement'() { const f = top(); if (f) f.loop++; },
  } as any);
  // 分数相同的，小的在前（按块、按轮的内部函数常常也挑得出来，外面那一层更大）
  out.sort((a, b) => b.score - a.score || a.size - b.size || a.start - b.start);
  return out.slice(0, max).map(({ size: _size, ...c }) => c);
}
