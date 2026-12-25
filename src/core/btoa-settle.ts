/**
 * 2026-12-10 未知自定义算法第 4 步（原语记录）：管线里一步 Base64 的写法（标准还是 URL 写法、带不带 =）这一页的值看不出来时，
 * 看页面是不是把这一步的字节交给了浏览器自带的 btoa。
 *
 * 记录加密调用时在浏览器自带的 btoa 上下函数调用断点（页面换掉了的不算：那是页面自己的函数），读调用处的第一个实参。
 * 某个请求的这一步按管线算出的字节（UTF-8 的先转成字节，每个字节一个字符）正好是交给 btoa 的实参：页面这一步用的是 btoa，
 * btoa 只有一种写法——标准字符表（+ /）、补 =。这一步的 unsure 去掉，写法改成标准的；调用方再整条核对一遍（线上的值要逐字对上）。
 *
 * 只定这一步自己的写法。btoa 之后页面要是还改了字符（比如 + 换成 -），那是另外一步：这一页的值里没有这些字符就看不出来，
 * 以后的请求里出现时，整条核对会对不上（规则照实写对不上），不会当成定了的。
 */
import type { IrNode, IrSample, IrVerdict } from './algorithm-ir.js';
import { runPipeline, verifyPipeline } from './algorithm-ir.js';
import { ruleRun } from './site-rules.js';

/** 字节按每个字节一个字符写成字符串（btoa 收的就是这种） */
function latin1(x: string, utf8: boolean): string | null {
  if (!utf8) {
    for (let i = 0; i < x.length; i++) if (x.charCodeAt(i) > 255) return null;
    return x;
  }
  let out = '';
  for (const b of new TextEncoder().encode(x)) out += String.fromCharCode(b);
  return out;
}

/** 把树里的一个节点换掉（其余的照原样，返回新的树） */
function replaceNode(n: IrNode, from: IrNode, to: IrNode): IrNode {
  if (n === from) return to;
  if (n.op === 'concat') {
    const parts = n.parts.map((p) => replaceNode(p, from, to));
    return parts.every((p, i) => p === n.parts[i]) ? n : { ...n, parts };
  }
  if ('of' in n) {
    const of = replaceNode(n.of, from, to);
    return of === n.of ? n : ({ ...n, of } as IrNode);
  }
  return n;
}

/**
 * Base64 写法那两条没定的说明（标准还是 URL 写法、带不带 =）：btoa 只定这两条。合成（algorithm-synthesis.ts）写的是「外层 Base64 …」，
 * 搜管线（pipeline-search.ts）写的是「Base64 …」。2026-12-14 f3 复核：原来把这一步的说明整个去掉，别的没定的也跟着没了
 */
export const B64_NOTE = /Base64 是标准写法|Base64 带不带 =/;

function base64Nodes(n: IrNode, out: Extract<IrNode, { op: 'base64' }>[] = []): Extract<IrNode, { op: 'base64' }>[] {
  // 用脚本里的字母表的不是 btoa 直接做的
  if (n.op === 'base64' && !n.table) out.push(n);
  if (n.op === 'concat') n.parts.forEach((p) => base64Nodes(p, out));
  else if ('of' in n) base64Nodes(n.of, out);
  return out;
}

export interface BtoaSettled {
  root: IrNode;
  /** 定下来的几步（按管线里的先后） */
  steps: number;
  /** 哪几个样本（下标）这一步的字节正好交给了 btoa */
  samples: number[];
}

/**
 * root：管线；samples、clocks：和 verifyPipeline 用的一样；btoaArgs：记录到的交给浏览器自带 btoa 的实参。
 * 没有一步能定下来时返回 null
 */
export function settleByBtoa(root: IrNode, samples: IrSample[], clocks: (number | undefined)[], btoaArgs: string[]): BtoaSettled | null {
  const given = new Set(btoaArgs.filter((a) => a.length > 0));
  if (!given.size) return null;
  const open = base64Nodes(root).filter((b) => (b.unsure ?? []).some((x) => B64_NOTE.test(x)));
  if (!open.length) return null;
  const runs = samples.map((s, i) => runPipeline(root, s, { clock: clocks[i] }));
  let out = root, steps = 0;
  const hit = new Set<number>();
  for (const b of open) {
    const seen: number[] = [];
    runs.forEach((r, i) => {
      if ('error' in r) return;
      const x = r.trace.get(b.of);
      if (x === undefined) return;
      const bytes = latin1(x, b.utf8);
      if (bytes !== null && bytes.length > 0 && given.has(bytes)) seen.push(i);
    });
    if (!seen.length) continue;
    // 只去掉写法那两条，别的没定的照旧留着
    const left = (b.unsure ?? []).filter((x) => !B64_NOTE.test(x));
    const { unsure: _drop, ...rest } = b;
    const fixed: IrNode = { ...rest, ...(left.length ? { unsure: left } : {}), url: false, pad: true, by: 'btoa', ev: '页面把这一步的字节交给了浏览器自带的 btoa（标准写法：+ /，补 =）' };
    out = replaceNode(out, b, fixed);
    steps++;
    seen.forEach((i) => hit.add(i));
  }
  return steps ? { root: out, steps, samples: [...hit].sort((a, b) => a - b) } : null;
}

/**
 * 2026-12-16 用户（match/12）：「如果……记录加密调用时已经通过 btoa 钩子确认，请在规则步骤或证据中写出『浏览器自带 btoa』」。
 * 上面的 settleByBtoa 只管写法没定的那几步；这里给每一步 Base64 记下看得出来的两件事（写法、算出来的值都不变）：
 *   - by：某个请求的这一步按管线算出的字节正好是交给浏览器自带 btoa 的实参，这一步就是它做的（写法本来就定了的也记）；
 *   - utf8By：有请求的这一步里有不是 ASCII 的字、按 UTF-8 转的字节逐字对得上（管线要已经逐字核对过），按 UTF-8 转就有了依据。
 * 一处都看不出时原样返回
 */
export function markSeen(root: IrNode, samples: IrSample[], clocks: (number | undefined)[], btoaArgs: string[]): IrNode {
  const given = new Set(btoaArgs.filter((a) => a.length > 0));
  const traces = samples.map((s, i) => runPipeline(root, s, { clock: clocks[i] })).flatMap((r) => ('error' in r ? [] : [r.trace]));
  let out = root;
  // 里面的步骤在外面的前面：换掉里面的以后，外面那一步是新的节点，按原来的位置找
  const walk = (n: IrNode): IrNode => {
    let x: IrNode = n;
    if (n.op === 'concat') { const parts = n.parts.map(walk); if (parts.some((p, i) => p !== n.parts[i])) x = { ...n, parts }; }
    else if ('of' in n) { const of = walk(n.of); if (of !== n.of) x = { ...n, of } as IrNode; }
    if (n.op !== 'base64' || x.op !== 'base64' || n.table) return x;
    const ins = traces.map((t) => t.get(n.of)).filter((v): v is string => v !== undefined);
    const called = !n.by && given.size > 0 && ins.some((v) => { const b = latin1(v, n.utf8); return !!b && given.has(b); });
    const wire = n.utf8 && !n.utf8By && ins.some((v) => /[^\x00-\x7f]/.test(v));
    if (!called && !wire) return x;
    return { ...x, ...(called ? { by: 'btoa' as const, ev: '记录到页面把这一步的字节交给了浏览器自带的 btoa' } : {}), ...(wire ? { utf8By: 'wire' as const } : {}) };
  };
  if (traces.length) out = walk(root);
  return out;
}

/**
 * 2026-12-10 第 4 步收尾：这一页合成不出管线、只能用本机存的候选规则时，同样用 btoa 定规则里没定的 Base64 写法。
 * 用规则的管线在这一页跑（时间那一步换成这一页推回的运行时偏移，core/site-rules.ts 的 ruleRun），算出这一步交给 Base64 的字节，
 * 和 btoa 收到的一样就定这一步；定了以后这一页的请求还要全部逐字对上。
 * 返回定下来的管线和它在这一页的核对结果（调用方当成这一页的管线交给 applyPage：和规则是同一条管线，规则照第 3 步升级）；定不了时 null
 */
export function settleRuleByBtoa(pipeline: IrNode, samples: IrSample[], btoaArgs: string[]): { root: IrNode; verdict: IrVerdict } | null {
  if (!btoaArgs.length || !samples.length) return null;
  const run = ruleRun(pipeline, samples);
  // 各请求推回的运行时偏移差得比 limit 还多（timeSkewLimit：毫秒的 2 秒、秒的 3 秒；面板的 ruleLines 同样按 limit）：规则的时间那一步对不上这一页
  if (run.skew > run.limit) return null;
  const st = settleByBtoa(run.root, samples, run.clocks, btoaArgs);
  if (!st) return null;
  const verdict = verifyPipeline(st.root, samples, { clock: (_, i) => run.clocks[i] });
  return verdict.exact === verdict.n && !verdict.unknown ? { root: st.root, verdict } : null;
}
