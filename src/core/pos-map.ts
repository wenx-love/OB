/**
 * 两栏互相定位时，把一栏里选中的一段对到另一栏的确切位置（2026-12-01 用户：「定位到的代码一整行蓝色亮一下做的很好，
 * 然后高亮一下选中的解码或者原始代码的位置并显示在中间」）。
 *
 * pairs 是生成代码时 Babel 位置映射里的一对对 [生成代码偏移, 输入偏移]（还原视图：还原后代码 ↔ 原文；格式化：格式化后的原文 ↔ 原文）。
 * 每个有位置的节点起点一对：标识符、字面量、调用、成员读取……解码出的值在派生源码里替换了原来的调用，所以对回调用的起点。
 *
 * 从 from 一侧的 [s, e) 找 to 一侧：
 *   - 起点在 [s, e) 里的映射都算进来，取它们在 to 一侧最前的位置作起点、最后的那个记号的末尾作终点，再把没配对的括号补完；
 *   - 一个也没有（选中的是半个名字、空白）：取起点不超过 s 的最后一个映射（包含 s 的那个记号）；
 *   - extendAt：to 一侧某个位置开始的一段要整个算进来（原文里解码调用 _0x28b023(624,"rJMh") 对应还原后的一个字符串）。
 */

export type MapDir = 'gen-to-input' | 'input-to-gen';

/** text[i] 开始的那个记号的末尾：字符串到配对的引号，名字 / 数字到不再是名字字符处，其余一个字符 */
export function tokenEnd(text: string, i: number): number {
  const c = text[i];
  if (c === undefined) return i;
  if (c === '"' || c === "'" || c === '`') {
    let j = i + 1;
    while (j < text.length) {
      const d = text[j];
      if (d === '\\') { j += 2; continue; }
      if (d === c) return j + 1;
      if (d === '\n' && c !== '`') return j;
      j++;
    }
    return text.length;
  }
  const word = /[A-Za-z0-9_$\u0080-￿]/;
  if (word.test(c)) {
    const num = /[0-9]/.test(c);
    let j = i + 1;
    while (j < text.length && (word.test(text[j]) || (num && text[j] === '.'))) j++;
    return j;
  }
  return i + 1;
}

/** [start, end) 里开了没关的括号：往后找到它们配对的地方（跳过字符串）；最多多看 limit 个字符 */
export function closeBrackets(text: string, start: number, end: number, limit = 5000): number {
  const pairs: Record<string, string> = { '(': ')', '[': ']', '{': '}' };
  const stack: string[] = [];
  const step = (i: number): number => {
    const c = text[i];
    if (c === '"' || c === "'" || c === '`') return tokenEnd(text, i);
    if (pairs[c]) stack.push(pairs[c]);
    else if (c === ')' || c === ']' || c === '}') { if (stack.length && stack[stack.length - 1] === c) stack.pop(); }
    return i + 1;
  };
  let i = start;
  while (i < end) i = step(i);
  const cap = Math.min(text.length, end + limit);
  let j = Math.max(end, i);
  while (stack.length && j < cap) j = step(j);
  return stack.length ? end : j;
}

/**
 * from 一侧 [s, e) 在 to 一侧的位置（toText 是 to 一侧的全文）。返回 [起点, 终点)；对不上返回 null。
 * dir：pairs 里 [生成, 输入] 两项哪一项是 from 一侧
 */
export function mapRange(pairs: Int32Array, dir: MapDir, s: number, e: number, toText: string, extendAt?: Map<number, number>): { start: number; end: number; exact: boolean } | null {
  const fromI = dir === 'gen-to-input' ? 0 : 1;
  const toI = 1 - fromI;
  let first = Infinity;
  let last = -1;
  const hits: number[] = [];
  for (let k = 0; k < pairs.length; k += 2) {
    const f = pairs[k + fromI];
    if (f < s || f >= e) continue;
    const t = pairs[k + toI];
    hits.push(t);
    if (t < first) first = t;
    if (t > last) last = t;
  }
  let exact = true;
  if (hits.length === 0) {
    // 包含 s 的那个记号：起点不超过 s 的最后一个映射
    let bestF = -1;
    let bestT = -1;
    for (let k = 0; k < pairs.length; k += 2) {
      const f = pairs[k + fromI];
      if (f <= s && f > bestF) { bestF = f; bestT = pairs[k + toI]; }
    }
    if (bestT < 0) return null;
    first = last = bestT;
    hits.push(bestT);
    exact = false;
  }
  let end = tokenEnd(toText, last);
  if (extendAt) for (const t of hits) { const x = extendAt.get(t); if (x !== undefined && x > end) end = x; }
  end = closeBrackets(toText, first, end);
  return { start: first, end, exact };
}

/**
 * 还原后代码里的一处：它从原文的 input 来，是从那里来的第 nth 个（一个原文位置可以在右栏出现几次），离记号开头 into 个字符。
 * 还原后代码的偏移只对它自己那一版有用：右栏重新生成（多一行说明、变量改了名）以后要按这个在新的一版里找
 */
export interface ViewSpot { input: number; nth: number; into: number }
export function viewSpotAt(pairs: Int32Array, at: number): ViewSpot | null {
  let token = -1, input = -1;
  for (let k = 0; k < pairs.length; k += 2) {
    const g = pairs[k];
    if (g <= at && (g > token || (g === token && pairs[k + 1] < input))) { token = g; input = pairs[k + 1]; }
  }
  if (token < 0) return null;
  const before = new Set<number>();
  for (let k = 0; k < pairs.length; k += 2) if (pairs[k + 1] === input && pairs[k] < token) before.add(pairs[k]);
  return { input, nth: before.size, into: at - token };
}
/** 这几处在这一版里的偏移（只看一遍位置表）；没有了的：-1 */
export function spotsInView(pairs: Int32Array, spots: ViewSpot[]): number[] {
  const at = new Map(spots.map((s) => [s.input, new Set<number>()]));
  for (let k = 0; k < pairs.length; k += 2) at.get(pairs[k + 1])?.add(pairs[k]);
  return spots.map((s) => {
    const list = [...at.get(s.input)!].sort((a, b) => a - b);
    return list.length ? list[Math.min(s.nth, list.length - 1)] + s.into : -1;
  });
}

/** 右栏选中的一段对到原文里的哪些地方。only：原文 [start, end) 里显示在右栏的，都在选中的这一段里 */
export interface PickedSpots { first: number; last: number; only(start: number, end: number): boolean }
/**
 * 2026-12-25 用户（mashangpa 第 8 题，右栏选中 str + time + config.data.page，提示「不是一个完整的表达式」）：原文是
 * O.a(O.b(str, time), config[x][y])，加号是混淆器的代理函数，从第一个名字截到最后一个名字，括号对不上。改按这些地方去找语法节点（selection-eval.ts 的 wholePiece）
 */
export function pickedSpots(pairs: Int32Array, s: number, e: number, source: string): PickedSpots | null {
  const inside = new Set<number>();
  let first = Infinity, last = -1;
  for (let k = 0; k < pairs.length; k += 2) {
    if (pairs[k] < s || pairs[k] >= e) continue;
    const at = pairs[k + 1];
    inside.add(at);
    if (at < first) first = at;
    if (at > last) last = at;
  }
  if (last < 0) return null;
  // 调用末尾的右括号也有一对，落在选区后面一格，不算没选中的
  return { first, last, only: (start, end) => { for (let k = 1; k < pairs.length; k += 2) { const at = pairs[k]; if (at >= start && at < end && !inside.has(at) && !/[)\]}]/.test(source[at])) return false; } return true; } };
}

/**
 * 函数在还原后代码里的起点。offset：它在原文里的起点（V8 给的是参数前面的括号）。
 * (s) => … 还原后写成 s => …，括号没有了，照 mapRange 会落到前一个记号上（外面的函数里），改按参数找（2026-12-25，var make = (salt) => (s) => …）
 */
export function functionInView(pairs: Int32Array, offset: number, source: string, view: string): number | undefined {
  const m = mapRange(pairs, 'input-to-gen', offset, offset + 1, view);
  const open = m?.exact ? null : /^\(\s*(?=[\p{L}_$][\p{L}\p{N}_$]*\s*\)\s*=>)/u.exec(source.slice(offset, offset + 300));
  return (open ? mapRange(pairs, 'input-to-gen', offset + open[0].length, offset + open[0].length + 1, view) : m)?.start;
}
/**
 * 还原后代码里从 viewStart 开始的函数，是不是原文 offset 处（参数前面的括号）的那一个。还原时去掉了的函数（混淆器的代理 { kLqfJ: function (f, a) { return f(a) } }），
 * functionInView 落在外面包着它的函数上：那个函数从更前面开始，中间隔着它自己的 {
 */
export function isFunctionInView(pairs: Int32Array, viewStart: number, viewEnd: number, offset: number, source: string): boolean {
  let gen = Infinity, input = -1;
  for (let k = 0; k < pairs.length; k += 2) if (pairs[k] >= viewStart && pairs[k] < viewEnd && pairs[k] < gen) { gen = pairs[k]; input = pairs[k + 1]; }
  if (input < 0) return false;
  return input <= offset ? !/[{;]/.test(source.slice(input, offset)) : !/[{;]/.test(source.slice(offset, input));
}
