/**
 * 2026-12-09 用户（「OB-Recover-未知自定义算法分析开发流程.md」，docs/ 里有副本）第 1 步：已经认出的自定义结构写成能执行的管线（algorithm-ir.ts），
 * 用这一页带这个字段的各个请求逐字验证。先做 XOR 信封（xor-envelope.ts：七麦 analysis 这一类）：
 *   各段 → 节点（接口路径、其余参数的值拼起来再 Base64、时间减去偏移、时间戳、某个字段、常量；认不出的段是 unknown），
 *   用分隔符连起来 → 逐字符循环异或 → 外层 Base64 → 在地址里的再 URL 编码。
 * 时间那一段：每组样本注入的时钟由这次解出的那一段推回去（页面签名时的 Date.now() 拿不到），注入的时钟和发请求的时间之差另外给出。
 * 每组样本还给出各段、拼起来的明文、异或后的字符这几个节点的期望输出：对不上时能说出是第几步。
 */
import type { IrNode, IrSample } from './algorithm-ir.js';
import { b64Bytes, type XorEnvelope } from './xor-envelope.js';

export interface EnvelopePipeline {
  root: IrNode;
  /** 每组样本注入的时钟（毫秒）；没有时间段时 undefined */
  clocks: (number | undefined)[];
  /** 注入的时钟 − 发请求的时间（毫秒）；没有时间段时空 */
  skew: number[];
  /** 每组样本各节点的期望输出（解不开的样本是 null） */
  expect: (Map<IrNode, string> | null)[];
}

/** /api/rank/offline 去掉开头 1 段 → /rank/offline */
const dropSegs = (p: string, k: number): string => (k > 0 ? '/' + p.split('/').slice(1 + k).join('/') : p);

/**
 * XOR 信封写成管线。samples 与识别时同序（env.plains 对应它们）；sortedHint：参数按字典序、照原来的先后这一页分不出时，
 * 写它的代码里看得出排序（有 .sort()）给 true；inQuery：这个字段在地址里（最后一步 URL 编码）
 */
export function envelopePipeline(env: XorEnvelope, samples: IrSample[], o: { inQuery: boolean; sortedHint?: boolean; key?: { text: string; shift: number; ev: string } }): EnvelopePipeline | null {
  if (!samples.length || env.plains.length !== samples.length) return null;
  const sep = env.sep ?? '';
  const segsOf = env.plains.map((p) => (p === null ? null : env.sep ? p.split(env.sep) : [p]));
  const nSeg = env.segs.length;
  if (segsOf.some((g) => g !== null && g.length !== nSeg)) return null;
  const clocks: (number | undefined)[] = samples.map(() => undefined);
  const parts: IrNode[] = env.segs.map((seg, k) => {
    const r = seg.role;
    const vals = segsOf.map((g) => (g ? g[k] : null));
    switch (r.kind) {
      case 'path': {
        // 拼进去的是完整路径，还是去掉了开头一段（baseURL 的前缀）：各组都要一样
        const drop = [0, 1].find((d) => samples.every((s, i) => vals[i] === null || vals[i] === dropSegs(s.path, d)));
        return drop === undefined ? { op: 'unknown', what: '接口路径的写法各次不同' } : { op: 'path', drop, ev: '各次请求的这一段都是自己的接口路径' };
      }
      case 'fields-b64': {
        const order = r.order === 'either' ? (o.sortedHint ? 'sorted' : 'given') : r.order;
        const ev = '各次请求的这一段 Base64 解开都是' + (r.withBody ? '地址参数和请求体字段' : '其余地址参数') + '的值' + (r.order === 'either' ? '（这一页按字典序和照原来的先后拼出来一样' + (o.sortedHint ? '，写它的代码里有 .sort()' : '') + '）' : r.order === 'sorted' ? '按字典序拼起来' : '照原来的先后拼起来');
        // 按字典序和照原来的先后这一页拼出来一样、代码里也看不出：换一组参数可能就不一样
        const unsure = r.order === 'either' && !o.sortedHint ? ['参数按字典序还是照原来的先后拼：这一页两种拼出来一样'] : undefined;
        return { op: 'base64', utf8: true, url: false, pad: true, ev, of: { op: 'join', sep: '', of: { op: 'params', from: r.withBody ? 'query+body' : 'query', order, ...(unsure ? { unsure } : {}) } } };
      }
      case 'time-offset': {
        const minus = r.literal ?? r.delta;
        const runtime = r.literal !== null ? r.rest ?? 0 : 0;
        samples.forEach((_, i) => { if (vals[i] !== null) clocks[i] = Number(vals[i]) + minus + runtime; });
        return { op: 'time', unit: 'ms', minus, runtime, ev: r.literal !== null ? '减去的 ' + r.literal + ' 写在脚本里；剩下的 ' + runtime + ' 各次请求都一样' : '各次请求的这一段都等于发请求的时间减去 ' + r.delta };
      }
      case 'stamp': {
        const ms = r.unit === '秒' ? 1000 : 1;
        samples.forEach((_, i) => { if (vals[i] !== null) clocks[i] = Number(vals[i]) * ms; });
        return { op: 'time', unit: r.unit === '秒' ? 's' : 'ms', minus: 0, runtime: 0, ev: '各次请求的这一段都是发请求时的时间戳' };
      }
      case 'field': return { op: 'field', name: r.name, ev: '各次请求的这一段都是字段 ' + r.name + ' 的值' };
      case 'const': return { op: 'const', value: seg.text, ev: '各次请求的这一段都一样' };
      case 'b64': {
        const same = vals.every((v) => v === null || v === seg.text);
        return same ? { op: 'const', value: seg.text, ev: '各次请求的这一段都一样' } : { op: 'unknown', what: '第 ' + (k + 1) + ' 段（Base64，解开是 ' + JSON.stringify(r.text.slice(0, 40)) + '，各次不同、不知道从哪来）' };
      }
      default: return { op: 'unknown', what: '第 ' + (k + 1) + ' 段（' + JSON.stringify(seg.text.slice(0, 40)) + '）' };
    }
  });
  const body: IrNode = env.sep ? { op: 'concat', sep, parts, ev: '各次请求解出的明文都按 ' + JSON.stringify(sep) + ' 分成 ' + nSeg + ' 段' } : parts[0];
  // 密钥的写法：脚本里的字面量；没有字面量时调用方给的（脚本用同一个密钥藏起来的串定的起点）——都要是反推出来那一圈的轮换；都没有就从明文第 1 个字符起
  const rot = (k: { text: string; shift: number }): boolean => k.text.length === env.key.length && Array.from(env.key).every((c, j) => k.text[(j + k.shift) % k.text.length] === c);
  const given = !env.literal && o.key && rot(o.key) ? o.key : null;
  const key = env.literal ? env.literal.text : given ? given.text : env.key;
  const shift = env.literal ? env.literal.shift : given ? given.shift : 0;
  const xor: IrNode = { op: 'xor', key, shift, of: body, ev: env.literal ? '密钥写在脚本里（' + JSON.stringify(env.literal.text) + '）' : given ? given.ev : '密钥用各次请求的值和接口路径反推出来' };
  // 外层：标准还是 URL 写法、带不带 =，只照线上的值里看得到的定；看不到的先按常见的写，记在 unsure 里（有它就不算定了）。
  // 2026-12-09 DeepSeek 的反例：原来 pad 一律按标准写法补 =；值里没有 + / - _ 时照 xorEnvelope 默认的标准写法，换一个请求就错
  const vals = samples.map((s) => s.value.trim());
  const sawUrl = vals.some((v) => /[-_]/.test(v));
  const sawStd = vals.some((v) => /[+/]/.test(v));
  const url = sawUrl ? true : sawStd ? false : env.outer === 'base64url';
  const sawPad = vals.some((v) => /=$/.test(v));
  const sawBare = vals.some((v) => v.length % 4 !== 0);
  const pad = sawPad ? true : sawBare ? false : !url;
  const unsure: string[] = [];
  if (!sawUrl && !sawStd) unsure.push('外层 Base64 是标准写法（+ /）还是 URL 写法（- _）：这一页的值里这几个字符都没有');
  if (!sawPad && !sawBare) unsure.push('外层 Base64 带不带 =：这一页的值都不用补 =');
  const outer: IrNode = { op: 'base64', utf8: env.utf8, url, pad, of: xor, ev: '线上的值是' + (url ? ' URL 写法的' : '') + ' Base64' + (pad ? '' : '，不带 ='), ...(unsure.length ? { unsure } : {}) };
  const root: IrNode = o.inQuery ? { op: 'urlencode', of: outer, ev: '这个字段在地址里' } : outer;
  // 各组样本的期望：各段、拼起来的明文、异或后的字符、外层（就是线上的值）
  const expect = samples.map((s, i) => {
    const g = segsOf[i];
    if (!g) return null;
    const m = new Map<IrNode, string>();
    parts.forEach((p, k) => m.set(p, g[k]));
    if (body !== parts[0]) m.set(body, env.plains[i]!);
    const b = b64Bytes(s.value);
    if (b) m.set(xor, env.utf8 ? new TextDecoder().decode(b.bytes) : String.fromCharCode(...b.bytes));
    m.set(outer, s.value.trim());
    if (o.inQuery && s.raw !== undefined) m.set(root, s.raw);
    return m;
  });
  const skew = clocks.every((c) => c === undefined) ? [] : clocks.map((c, i) => (c === undefined ? NaN : c - samples[i].time));
  return { root, clocks, skew, expect };
}
