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
