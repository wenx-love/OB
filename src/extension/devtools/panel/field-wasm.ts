/**
 * WASM 写的字段
 */
import { type WireField } from '../../../core/semantic-names.js';
import { wasmCallGraph, dataHasText } from '../../../core/wasm-code.js';
import { glueImportUses, glueExportCalls, wasmBuilders, webpackModuleAt, type WasmBuilder, type GlueCall } from '../../../core/wasm-glue.js';
import { wasmFrameUrl } from '../../debugger/wasm-frames.js';
import type { NetworkRequestInfo } from '../../debugger/types.js';
import type { Script } from './types.js';
import { session } from './session.js';
import { scripts } from './script-store.js';
import { actionLink, provEvidence, provHead, provLine, provLink } from './detail-lines.js';
import { callRec, cryptoCalls, wasmMemTokens } from './recording-store.js';
import { frameScriptOffset, wireFieldsOf } from './field-origin.js';
import { recomputeHint, requests } from './requests.js';
import { codeSpot } from './code-links.js';
import { startCallRecording } from './call-recording.js';

interface WasmModuleFacts { builders: WasmBuilder[]; glue: Script; calls: GlueCall[] }
const wasmFactsBy = new Map<string, WasmModuleFacts>();
export interface WasmLead { mod: { scriptId: string; url: string; name: string; bytes: Uint8Array }; b: WasmBuilder; glue: Script; calls: GlueCall[]; link: string | null }
function wasmModuleFacts(m: { scriptId: string; bytes: Uint8Array }): WasmModuleFacts | null {
  const key = m.scriptId + '|' + m.bytes.length;
  const had = wasmFactsBy.get(key);
  if (had) return had;
  try {
    const g = wasmCallGraph(m.bytes);
    // 胶水：导入的名字（wasm-bindgen 的名字带哈希，够长）出现得最多的脚本
    const names = [...new Set(g.importNames)].filter((n) => n.length >= 12 && /^[A-Za-z_$][\w$]*$/.test(n)).sort((a, b) => b.length - a.length);
    let glue: Script | null = null;
    let best = 0;
    for (const sc of names.length ? scripts : []) {
      if (!sc.source.includes(names[0]) && !(names[1] && sc.source.includes(names[1]))) continue;
      const n = names.filter((x) => sc.source.includes(x)).length;
      if (n > best) { best = n; glue = sc; }
    }
    // 胶水还没加载（或不在「文件」列表里）：不记，下次再找
    if (!glue) return null;
    const builders = wasmBuilders(g, glueImportUses(glue.source, g.importNames));
    const facts: WasmModuleFacts = { builders, glue, calls: builders.length ? glueExportCalls(glue.source, builders.map((b) => b.exportName)) : [] };
    wasmFactsBy.set(key, facts);
    if (wasmFactsBy.size > 16) wasmFactsBy.delete(wasmFactsBy.keys().next().value as string);
    return facts;
  } catch { return null; }
}
/** 记录里 WASM 帧的地址是不是这个模块（data: 地址在记录里只写了长度和摘要；页面里只有一个模块时不用比） */
export function wasmModuleMatcher(m: { url: string }): (url: string) => boolean {
  if ((session.wasmPanel?.modules().length ?? 0) <= 1) return () => true;
  const short = wasmFrameUrl(m.url);
  return (url) => url === m.url || url === short;
}
/** JS 里找不到写这个字段的代码时：页面里构造请求头的 WASM 导出函数（只有一个说得清是哪个的才给） */
export function wasmLeadFor(f: WireField): WasmLead | null {
  const mods = session.wasmPanel?.modules() ?? [];
  if (!mods.length) return null;
  // 同一个字段（同一处、同名）在各次请求里的值：够长、不会碰巧在内存里出现的
  const vals = [...new Set(requests.flatMap((x) => wireFieldsOf(x).filter((g) => g.where === f.where && g.path === f.path).map((g) => g.value)))].filter((v) => v.length >= 8).slice(-200);
  const leads: WasmLead[] = [];
  for (const m of mods) {
    const facts = wasmModuleFacts(m);
    if (!facts?.builders.length) continue;
    // 几个导出函数都会构造的：胶水里有调用点的那个；还分不出就不写
    const bs = facts.builders.length === 1 ? facts.builders : facts.builders.filter((b) => facts.calls.some((c) => c.exportName === b.exportName));
    if (bs.length !== 1) continue;
    let link: string | null = null;
    if (f.field.length >= 4 && dataHasText(m.bytes, f.field, f.where === 'header')) link = '字段名「' + f.field + '」写在这个模块的数据里';
    if (!link && vals.length) {
      const mine = wasmModuleMatcher(m);
      const toks = [...wasmMemTokens].filter(([, x]) => mine(x.url));
      let hit = toks.find(([t]) => vals.includes(t));
      if (!hit) hit = toks.find(([t]) => t.length > 8 && vals.some((v) => t.includes(v)));
      if (hit) {
        const v = vals.find((s) => hit![0] === s || hit![0].includes(s))!;
        link = '记录加密调用时，' + hit[1].fn + ' 返回那一刻模块的内存里有这个字段的值（' + (v === f.value ? '就是这次请求的值' : '同一字段另一次请求的值') + '）';
      }
    }
    leads.push({ mod: m, b: bs[0], glue: facts.glue, calls: facts.calls.filter((c) => c.exportName === bs[0].exportName), link });
  }
  // 确定写了它的模块只有一个就是它；都只是线索时，只有一个模块会构造才写
  const linked = leads.filter((x) => x.link);
  return linked.length === 1 ? linked[0] : linked.length === 0 && leads.length === 1 ? leads[0] : null;
}
function wasmWhere(w: WasmLead): string {
  return 'WASM 导出函数 ' + w.b.exportName + (w.b.container === 'setRequestHeader' ? ' 里调用 setRequestHeader 写的' : ' 返回的 ' + w.b.container + ' 里的字段');
}
/** JS 调用点（胶水里调用这个导出函数的地方）；记录过它的调用的，JS 里是谁调的（调用栈上胶水之外的几帧） */
function wasmCallRows(w: WasmLead): HTMLElement[] {
  const out: HTMLElement[] = [];
  for (const c of w.calls.slice(0, 2)) {
    const spot = codeSpot(w.glue, w.glue.source, c.at, false);
    out.push(provLink('info', 'JS 调用点：' + (c.fn?.label ? c.fn.label + '（' + c.fn.params + ' 个参数）' : '这里') + ' 调用导出函数 ' + c.exportName + '——' + spot.text + (c.module ? '，webpack 模块 ' + c.module : '') + '（点这里定位）', '在代码里定位这个调用', spot.jump));
  }
  const mine = wasmModuleMatcher(w.mod);
  const row = [...cryptoCalls].reverse().find((c) => c.kind === 'wasm' && c.label.includes('导出函数 ' + w.b.exportName + '（') && mine(c.frames[0]?.url ?? ''));
  let n = 0;
  for (const fr of row?.frames.slice(1) ?? []) {
    if (n >= 3) break;
    const at = frameScriptOffset(fr);
    // 胶水里那一帧（上面「JS 调用点」已经写了）不再列；刷新过的页面里同一个脚本是另一个对象，按地址比
    if (!at || at.sc === w.glue || (at.sc.url && at.sc.url === w.glue.url)) continue;
    n++;
    const spot = codeSpot(at.sc, at.sc.source, at.offset, false);
    const mod = webpackModuleAt(at.sc.source, at.offset);
    out.push(provLink('info', (n === 1 ? '记录到的调用方：' : '再往上：') + (fr.functionName || '（匿名函数）') + '——' + spot.text + (mod ? '，webpack 模块 ' + mod.id : '') + '（点这里定位）', '在代码里定位这一帧', spot.jump));
  }
  return out;
}
/** 写入位置：WASM 导出函数构造的请求头 */
export function wasmWriterLines(r: NetworkRequestInfo, f: WireField, w: WasmLead): HTMLElement[] {
  const out: HTMLElement[] = [];
  if (w.link) out.push(provHead('info', '写入位置', wasmWhere(w)));
  else {
    out.push(provHead('warn', '写入位置', '不确定', { hint: 'JS 脚本里没有写「' + f.field + '」的代码。页面里的 WASM 模块（' + w.mod.name + '）的导出函数 ' + w.b.exportName
      + (w.b.container === 'setRequestHeader' ? ' 会直接调用 setRequestHeader' : ' 会构造一个 ' + w.b.container + ' 返回给 JS') + (w.b.clock ? '，还会读当前时间（' + w.b.clock + '）' : '')
      + '，可能是它写的' }));
  }
  out.push(...wasmCallRows(w));
  if (!w.link) {
    if (callRec.active) out.push(provLine('info', '正在记录加密调用：' + recomputeHint(r, f) + '。' + w.b.exportName + ' 返回时模块内存里有这个字段的值，就能确定是它写的'));
    else out.push(actionLink('要确定是不是它写的：点这里开始记录加密调用，然后' + recomputeHint(r, f) + '（' + w.b.exportName + ' 返回时模块内存里有这个字段的值，就是它写的）', '在脚本里认出的加密函数和 WASM 导出函数上记录页面的调用（只读，不改页面）', () => { void startCallRecording(); }));
  }
  if (w.link) out.push(provEvidence('依据：JS 脚本里没有写「' + f.field + '」的代码；' + w.link + '；' + w.b.exportName + ' 沿直接调用会经胶水的导入'
    + (w.b.container === 'setRequestHeader' ? '调用 setRequestHeader' : '构造 ' + w.b.container + '、往里写键值') + '，胶水把它的返回值交给 JS'));
  return out;
}
