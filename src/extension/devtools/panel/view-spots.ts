/**
 * 请求详情里写着的「还原后第几行」：右栏重新生成以后还指着同一处
 *
 * 2026-12-25 用户（mashangpa 第 7 题，点「解密位置」）：「我点了记录加密调用页面触发了2次，第3次的时候才正确」。
 * 页面停下一次，右栏最上面多了一行说明（problemId = 7），后面的都往下移一行；列出来的那一行是按上一版算的（第 1262 行），
 * 点它时又拿上一版的偏移去查这一版的位置表，标到了第 1261 行，真正的在第 1263 行。
 * 现在：一处位置列出来的时候就按它自己那一版的位置表认下来（ViewSpot），点的时候、右栏换了一版以后都按这一版重新找，写着的行号跟着改
 */
import { mapRange, spotsInView, viewSpotAt, type ViewSpot } from '../../../core/pos-map.js';
import type { Script } from './types.js';
import { restoredPosOf } from './selection.js';

/** 前几版还原后代码和各自的位置表：分析开始时用的那一版，结果出来时右栏可能已经换了 */
const older = new WeakMap<Script, { code: string; pairs: Int32Array }[]>();
const OLDER_MAX = 6;
/** 这一份还原后代码自己的位置表；太早的、不认识的没有 */
export function pairsOf(sc: Script, code: string): Int32Array | undefined {
  return code === sc.recovered ? restoredPosOf.get(sc) : older.get(sc)?.find((v) => v.code === code)?.pairs;
}
/** 右栏要换上 next 了：现在这一版留着 */
export function keepOldView(sc: Script, next: string): void {
  const pairs = restoredPosOf.get(sc);
  if (typeof sc.recovered !== 'string' || !pairs || sc.recovered === next) return;
  const list = (older.get(sc) ?? []).filter((v) => v.code !== sc.recovered);
  older.set(sc, [{ code: sc.recovered, pairs }, ...list].slice(0, OLDER_MAX));
}

/** 在现在这一版里的偏移（对不上的按原文位置找最近的）；没有还原视图时都是 -1 */
function whereNow(sc: Script, spots: ViewSpot[]): number[] {
  const pairs = restoredPosOf.get(sc), code = sc.recovered;
  if (!pairs || typeof code !== 'string') return spots.map(() => -1);
  return spotsInView(pairs, spots).map((at, i) => (at >= 0 ? at : mapRange(pairs, 'input-to-gen', spots[i].input, spots[i].input + 1, code)?.start ?? -1));
}
const lineIn = (code: string, at: number): number => { let n = 1; for (let i = code.indexOf('\n'); i >= 0 && i < at; i = code.indexOf('\n', i + 1)) n++; return n; };
/** 还原后代码（code 这一版）里的 at 是哪一处；这一版的位置表不在了：null */
export function spotIn(sc: Script, code: string, at: number): ViewSpot | null {
  const pairs = pairsOf(sc, code);
  return pairs ? viewSpotAt(pairs, at) : null;
}
/** 这一处现在在还原后代码的第几行（从 1 数）；没有：0 */
export function lineNow(sc: Script, spot: ViewSpot): number {
  const [at] = whereNow(sc, [spot]);
  return at < 0 ? 0 : lineIn(sc.recovered as string, at);
}

/** 右栏换了一版以后，写着位置的元素怎么改。元素没人用了就跟着没有 */
interface Follow { sc: Script; spots: ViewSpot[]; write: (at: number[], code: string, line: (at: number) => number) => void }
const followsOf = new WeakMap<HTMLElement, Follow[]>();
const followers = new WeakMap<Script, Set<WeakRef<HTMLElement>>>();
export function followView(el: HTMLElement, sc: Script, spots: ViewSpot[], write: Follow['write']): void {
  const own = followsOf.get(el);
  if (own) own.push({ sc, spots, write }); else followsOf.set(el, [{ sc, spots, write }]);
  let set = followers.get(sc);
  if (!set) followers.set(sc, set = new Set());
  if (!own?.some((f) => f.sc === sc && f.write !== write)) set.add(new WeakRef(el));
}
/** 右栏刚换上新的一版：列出来的行都改成现在的行号（留着没显示的详情也改，再点开时就是对的） */
export function viewChanged(sc: Script): void {
  const set = followers.get(sc), code = sc.recovered;
  if (!set || typeof code !== 'string') return;
  const all: Follow[] = [];
  for (const ref of set) {
    const el = ref.deref();
    if (!el) set.delete(ref); else all.push(...followsOf.get(el)!.filter((f) => f.sc === sc));
  }
  if (!all.length) return;
  const at = whereNow(sc, all.flatMap((f) => f.spots));
  // 行号从前往后数一遍就够
  const lines = new Map<number, number>();
  let n = 1, i = code.indexOf('\n');
  for (const x of [...new Set(at)].sort((a, b) => a - b)) { while (i >= 0 && i < x) { n++; i = code.indexOf('\n', i + 1); } lines.set(x, n); }
  let k = 0;
  for (const f of all) {
    const mine = at.slice(k, k += f.spots.length);
    if (mine.every((x) => x >= 0)) f.write(mine, code, (x) => lines.get(x) ?? lineIn(code, x));
  }
}
/** 元素里的一段字换成另一段（只换第一处；元素的别的内容、点击都不动） */
export function swapText(el: Node, from: string, to: string): boolean {
  for (const n of Array.from(el.childNodes)) {
    if (n.nodeType !== 3) { if (swapText(n, from, to)) return true; continue; }
    const text = n.textContent ?? '';
    if (!text.includes(from)) continue;
    n.textContent = text.replace(from, () => to);
    return true;
  }
  return false;
}
