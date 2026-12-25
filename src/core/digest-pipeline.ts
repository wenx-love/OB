/**
 * 2026-12-10 用户（mashangpa 第 4 题）：sign = MD5("tuling" + timestamp + pageNumber)，timestamp 作为 _ts、pageNumber 作为 page 发出。
 * 原来面板写的是 MD5(字面量 "tuling" + query 参数按名字排序、只把值连起来)：这一个请求上拼出来一样（_ts 排在 page 前面），
 * 但那是重算时试的一种拼法，不是页面的算法；用户要的是能执行、多组样本逐字验证的管线，输入各是哪个字段要写明。
 *
 * 两个来源，写成同一种管线（core/algorithm-ir.ts 的 digest 节点）：
 *   - 代码（core/digest-inputs.ts）：摘要调用的实参各段——字面量写成常量，变量写成它作为哪个字段发出去；有一段写不成就不用代码的；
 *   - 重算找到的拼法：盐写成常量，单个字段写成字段，「只把值连起来」的参数串拆成它的各个字段（照它的先后）。
 *     参数串是这次请求里的全部参数，「固定的这几个参数」和「全部参数排好再拼」看不出来：记在 unsure 里，有它就不算定了。
 * 都只写标准摘要、没有套两层的；别的照原来的写法显示。截取了十六进制里一段的，摘要后面加一步 slice（2026-12-25）。
 * 2026-12-25：HMAC 也写，密钥是脚本里的字面量的才写（digestStdOf）。密钥是请求里的字段、由字段拼出来的，换一个请求就不一样，不能写成常量
 */
import type { IrNode } from './algorithm-ir.js';
import { DIGESTS, type ConstSwap, type DigestName } from './algo-kit.js';
import type { Atom, DigestMatch } from './field-verdict.js';
import type { DigestCall } from './digest-inputs.js';

/** hmac：HMAC 的密钥（脚本里的字面量）；slice：只取十六进制里的一段；swap、shifts：改过的常量、MD5 的左移位数 */
export interface DigestStd { alg: DigestName; out: 'hex' | 'HEX' | 'base64'; swap?: ConstSwap[]; shifts?: number[]; hmac?: string; slice?: { from: number; to: number } }
export type MatchPart = Atom | { sep: string };

/** 重算对上的，能不能写成管线的摘要那一步：能的给出算法、输出写法、HMAC 的密钥；不能的（套两层、改过常量的 HMAC、密钥不是字面量）null */
export function digestStdOf(m: DigestMatch): DigestStd | null {
  const out = m.output === '十六进制（小写）' ? 'hex' as const : m.output === '十六进制（大写）' ? 'HEX' as const : m.output === 'Base64' ? 'base64' as const : null;
  const { changes, swaps, shifts } = m.kind, alg = changes ? m.kind.alg : m.kind.name;
  if (!out || m.inner || (m.slice && out === 'base64') || !alg || !Object.prototype.hasOwnProperty.call(DIGESTS, alg)) return null;
  // 2026-12-25：改过常量的也写（以前只有搜索出来的才写）；改过的 HMAC 管线里没有
  if (changes && (m.hmacKey || (!swaps?.length && !shifts))) return null;
  if (m.hmacKey && (m.hmacKey.kind !== 'salt' || !m.hmacKey.text)) return null;
  return { alg: alg as DigestName, out, ...(changes && swaps?.length ? { swap: swaps } : {}), ...(changes && shifts ? { shifts } : {}), ...(m.hmacKey ? { hmac: m.hmacKey.text } : {}), ...(m.slice ? { slice: { ...m.slice } } : {}) };
}
/** 摘要那一步；截取的后面再加一步 */
function digestNode(std: DigestStd, nodes: IrNode[], ev: string, unsure: string[] = []): IrNode {
  const d: IrNode = { op: 'digest', alg: std.alg, out: std.out, ...(std.swap ? { swap: std.swap } : {}), ...(std.shifts ? { shifts: std.shifts } : {}), ...(std.hmac !== undefined ? { hmac: std.hmac } : {}), of: ofParts(nodes), ev, ...(unsure.length ? { unsure } : {}) };
  return std.slice ? { op: 'slice', from: std.slice.from, to: std.slice.to, of: d, ev: '值是这个摘要的十六进制里的一段' } : d;
}

const ofParts = (nodes: IrNode[]): IrNode => (nodes.length === 1 ? nodes[0] : { op: 'concat', sep: '', parts: nodes });

/** 字段在请求里的位置写成人话（管线各步的说明用） */
const WHERE_TEXT: Record<string, string> = { query: '地址参数', body: '请求体字段', form: '表单字段' };

/**
 * 代码里的摘要调用写成管线。has：这次请求里有没有这个字段（地址参数或请求体字段）。
 * 一段是变量、却找不到它作为哪个字段发出去（或者这次请求里没有那个字段）：写不成，null
 */
export function pipelineFromCall(call: DigestCall, std: DigestStd, has: (name: string) => boolean): IrNode | null {
  if (call.argc !== 1) return null;
  const nodes: IrNode[] = [];
  for (const p of call.parts) {
    if (p.kind === 'lit') { if (p.text) nodes.push({ op: 'const', value: p.text, ev: '代码里的字面量' }); continue; }
    if (p.kind !== 'ref' || !p.field || !has(p.field)) return null;
    const from = p.source === 'param' ? '函数的参数 ' + p.name : p.source === 'time' ? p.name + ' = ' + (p.init ?? '') + '（页面取时）' : p.init ? p.name + ' = ' + p.init : '变量 ' + p.name;
    nodes.push({ op: 'field', name: p.field, ev: from + '，作为 ' + p.field + ' 发出' });
  }
  if (!nodes.length) return null;
  return digestNode(std, nodes, '代码里调用 ' + call.callee);
}

/** 重算找到的拼法写成管线；有写不成的一段（请求头、Cookie、路径、整段查询串、k=v 的串……）时 null */
export function pipelineFromMatch(parts: MatchPart[], std: DigestStd): IrNode | null {
  const nodes: IrNode[] = [];
  const unsure: string[] = [];
  for (const p of parts) {
    if ('sep' in p) { if (p.sep) nodes.push({ op: 'const', value: p.sep, ev: '分隔符' }); continue; }
    if (p.kind === 'salt') { nodes.push({ op: 'const', value: p.text, ev: p.label }); continue; }
    if (p.kind === 'field' && p.name && p.where && WHERE_TEXT[p.where]) { nodes.push({ op: 'field', name: p.name, ev: p.label }); continue; }
    if (p.kind === 'canon' && p.fields?.length && p.order) {
      for (const n of p.fields) nodes.push({ op: 'field', name: n, ev: p.label });
      unsure.push('是固定的这几个参数（' + p.fields.join('、') + '）照这个先后拼，还是全部参数' + (p.order === 'sorted' ? '按名字排序' : '照原来的先后') + '再拼：这次请求里只有这几个参数，只看值分不出来');
      continue;
    }
    return null;
  }
  if (!nodes.length) return null;
  return digestNode(std, nodes, '用请求里的值重算找到的拼法', unsure);
}

/**
 * 管线写成一个公式：MD5("tuling" + _ts + page)，写成十六进制（小写）；HMAC-SHA-256(密钥 = "…"，消息 = kw + page)。常量写成带引号的字面量，字段写名字。
 * 不是「摘要（常量、字段连起来）」这种形状时 null
 */
export function pipelineFormula(whole: IrNode): string | null {
  const root = whole.op === 'slice' ? whole.of : whole;
  // 2026-12-14（match/1）：按 UTF-16 转字节的写不成 MD5(…) 这种公式，不写，照步骤列。2026-12-25：常量改过的写明「改过的」，不会当成标准的
  if (root.op !== 'digest' || root.enc) return null;
  const parts = root.of.op === 'concat' && root.of.sep === '' ? root.of.parts : [root.of];
  const text: string[] = [];
  for (const p of parts) {
    if (p.op === 'const') text.push(JSON.stringify(p.value));
    else if (p.op === 'field') text.push(p.name);
    else return null;
  }
  const call = root.hmac !== undefined ? 'HMAC-' + root.alg + '(密钥 = ' + JSON.stringify(root.hmac) + '，消息 = ' + text.join(' + ') + ')' : (root.swap?.length || root.shifts ? '改过的 ' : '') + root.alg + '(' + text.join(' + ') + ')';
  return call + (whole.op === 'slice' ? ' 的十六进制的第 ' + (whole.from + 1) + '～' + whole.to + ' 个字符' : '') + '，写成' + (root.out === 'base64' ? ' Base64' : '十六进制（' + (root.out === 'HEX' ? '大写' : '小写') + '）');
}
