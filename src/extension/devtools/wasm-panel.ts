/**
 * 2026-12-04 路线第 7 项：底部「WASM」页（Skill：references/wasm-static-analysis-playbook.md 第一、二层）。
 *   - 页面编译的每个 WASM 模块：大小、SHA-256、工具链、段、导入（模块要页面给什么）、导出（名字像签名的标出来）与参数、返回值类型；
 *     只读字节，不实例化、不执行；
 *   - 「下载 .wasm」：离线执行导出函数用（Skill 第二层：用固定输入调用导出函数得到结果）；
 *   - 「记录调用」：打开调用记录，记下导出函数的参数、返回值、按地址读到的内存；记到了才有「导出测试用例」，
 *     连同模块的 SHA-256 写成 JSON。Skill：导出函数在固定输入上复现出页面的结果之前，都只是假设。
 *
 * 2026-12-06 用户：「WASM 的界面美化一下，有些废话就不用显示了」，标签上「这里要显示 1，就像请求那一栏旁边写了数字表示几个请求」。
 *   - 标签上写模块个数（字节相同的算一个），页里不再有「WASM (1)」和那一行说明（怎么记录调用写在「记录调用」的提示里）；
 *   - 不显示段的大小；SHA-256 和编译器（producers 段）放在模块名字的提示里；字节相同的模块只列一次，写实例化了几次；
 *   - 函数、内存、导入合成一行；导出只列页面会调用的函数（像签名、加解密的标出），内存、函数表、全局变量和编译器加的运行时函数
 *     （stackSave、_initialize……）收在「另外 N 个」里，点开再看；导入少的直接列出，多的收起来
 */
import { inspectWasm, sigText, type WasmModuleInfo } from '../../core/wasm-inspect.js';
import { wasmFrameUrl } from '../debugger/wasm-frames.js';

export interface WasmCall {
  seq: number;
  exportName: string;
  args: unknown[];
  result: unknown;
  memory: { where: string; address: number; text: string; printable: boolean }[];
  caller: { scriptId: string; lineNumber: number; columnNumber: number; fn: string };
}

export interface WasmPanelCtx {
  /** 记录到的这个模块的导出函数调用 */
  calls(moduleScriptId: string): WasmCall[];
  showVmPane(): void;
  log(level: 'info' | 'warn' | 'error', message: string): void;
}

interface Mod { scriptId: string; url: string; length: number; bytes: Uint8Array | null; info: WasmModuleInfo | null; error: string | null; sha256: string | null; /** 字节相同、先列出来的那个模块（这个不再单独列） */ sameAs: Mod | null }

/** 编译器加的运行时函数和变量（Emscripten、wasm-bindgen、WASI）：页面的业务代码一般不直接调用，列在「另外 N 个」里 */
const RUNTIME_EXPORT = /^(?:_initialize|_start|__wasm_call_ctors|__indirect_function_table|stackSave|stackRestore|stackAlloc|stackGetCurrent|emscripten_\w+|_emscripten_\w+|__errno_location|__stdio_exit|fflush|__data_end|__heap_base|__dso_handle|__stack_pointer|__wbindgen_\w+|__wbg_\w+)$/;
const KIND_TEXT: Record<string, string> = { memory: '内存', table: '函数表', global: '全局变量', tag: '异常标签' };

export function initWasmPanel(ctx: WasmPanelCtx) {
  const root = document.getElementById('wasm-pane');
  if (!root) throw new Error('wasm-pane missing');
  root.innerHTML = '';
  const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
  };
  // 标签上的个数（和「请求」标签一样）
  const badge = document.getElementById('dock-wasm-badge');
  const body = el('div', 'wasm-body');
  body.appendChild(el('div', 'empty-state', '连接后，页面编译的 WASM 模块会列在这里（刷新页面才能看到连接之前就编译好的模块）'));
  root.append(body);
  const mods = new Map<string, Mod>();

  // 2026-12-07 gdtv.cn：data: 地址（整个模块的 Base64）原来取最后一个「/」之后的一段，名字成了 Base64 的末尾
  const short = (m: Mod): string => (/^data:/i.test(m.url) ? '内嵌的 WASM 模块' : m.url.startsWith('wasm://') ? m.url.replace(/^wasm:\/\/wasm\//, 'wasm/') : m.url.split('/').pop() || m.url);
  const fileBase = (m: Mod): string => (/^data:/i.test(m.url) ? 'inline-wasm' : short(m).replace(/[^\w.-]+/g, '_'));

  function download(name: string, data: BlobPart, type: string): void {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([data], { type }));
    a.download = name;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  }

  function testCases(m: Mod): string {
    const calls = ctx.calls(m.scriptId);
    return JSON.stringify({
      note: '页面里记录到的 WASM 导出函数调用（参数、返回值、按地址读到的内存）。离线调用同一个导出函数、用同样的输入（含内存里的内容）得到同样的返回值，才说明找对了导出函数',
      module: { url: m.url, size: m.length, sha256: m.sha256, toolchain: m.info?.toolchain ?? null },
      imports: m.info?.imports.map((i) => ({ module: i.module, name: i.name, kind: i.kind, type: i.detail })) ?? [],
      exports: m.info?.exports.map((e) => ({ name: e.name, kind: e.kind, type: e.kind === 'func' ? sigText(e.type) : undefined })) ?? [],
      calls: calls.map((c) => ({ export: c.exportName, args: c.args, result: c.result, memory: c.memory.map((x) => ({ where: x.where, address: x.address, [x.printable ? 'text' : 'hex']: x.text })) })),
    }, null, 2);
  }

  /** 一行导出：名字（内部名）、类型、记录到的调用 */
  function exportLine(m: Mod, info: WasmModuleInfo, e: WasmModuleInfo['exports'][number]): HTMLElement {
    const signer = info.signerLike.includes(e.name);
    const line = el('div', 'wasm-line' + (signer ? ' signer' : ''));
    if (signer) line.title = '名字像签名、加解密';
    line.append(el('span', 'wasm-name', e.name + (e.internalName ? '（内部名 ' + e.internalName + '）' : '')),
      el('span', 'wasm-sig', '  ' + (e.kind === 'func' ? sigText(e.type) : KIND_TEXT[e.kind] ?? e.kind)));
    const calls = ctx.calls(m.scriptId).filter((c) => c.exportName === e.name).length;
    if (calls) line.appendChild(el('span', 'wasm-calls', '  · 记录到 ' + calls + ' 次调用'));
    return line;
  }

  /** 收起来的一组：标题 + 点开才显示的几行 */
  function folded(summary: string, rows: HTMLElement[], open = false): HTMLElement {
    const d = el('details', 'wasm-more');
    d.open = open;
    d.append(el('summary', '', summary), ...rows);
    return d;
  }

  function render(): void {
    const shown = [...mods.values()].filter((m) => !m.sameAs);
    if (badge) badge.textContent = shown.length ? String(shown.length) : '';
    body.innerHTML = '';
    if (shown.length === 0) { body.appendChild(el('div', 'empty-state', '还没有看到 WASM 模块（刷新页面才能看到连接之前就编译好的）')); return; }
    for (const m of shown) {
      const box = el('div', 'wasm-mod');
      const head = el('div', 'wasm-head');
      const name = el('b', 'wasm-title', short(m));
      name.title = m.url + (m.sha256 ? '\nSHA-256 ' + m.sha256 : '') + (m.info?.producers.length ? '\n编译器：' + m.info.producers.join('；') : '');
      const copies = [...mods.values()].filter((o) => o.sameAs === m).length;
      head.append(name, el('span', 'wasm-meta', m.length + ' 字节' + (m.info?.toolchain ? ' · ' + m.info.toolchain : '') + (copies ? ' · 实例化了 ' + (copies + 1) + ' 次' : '')));
      const tools = el('span', 'wasm-tools');
      if (m.bytes) {
        const dl = el('button', 'vm-btn small', '下载 .wasm');
        dl.title = '离线调用导出函数时用';
        dl.addEventListener('click', () => download(fileBase(m) + '.wasm', m.bytes!.slice().buffer as ArrayBuffer, 'application/wasm'));
        tools.appendChild(dl);
      }
      const n = ctx.calls(m.scriptId).length;
      const rec = el('button', 'vm-btn small', '记录调用');
      rec.disabled = !m.info;
      rec.title = '打开调用记录：勾选「WASM 导出函数的调用」，点「开始记录」，再在页面上操作';
      rec.addEventListener('click', () => ctx.showVmPane());
      tools.appendChild(rec);
      if (n) {
        const tc = el('button', 'vm-btn small', '导出测试用例（' + n + ' 次调用）');
        tc.title = '记录到的调用（参数、返回值、按地址读到的内存）连同模块的 SHA-256 写成 JSON';
        tc.addEventListener('click', () => download(fileBase(m) + '-cases.json', testCases(m), 'application/json'));
        tools.appendChild(tc);
      }
      head.appendChild(tools);
      box.appendChild(head);
      if (m.error) box.appendChild(el('div', 'req-prov-line warn', m.error));
      const info = m.info;
      if (info) {
        // 函数、内存、导入合成一行
        const facts: string[] = [info.functions.defined + ' 个函数' + (info.functions.imported ? '（另有 ' + info.functions.imported + ' 个从页面导入）' : '')];
        for (const x of info.memories) facts.push((x.imported ? '内存从页面导入，' : '内存 ') + x.min + (x.max !== null && x.max !== x.min ? '–' + x.max : '') + ' 页（' + (x.min >= 16 ? Math.round(x.min / 16) + ' MB' : x.min * 64 + ' KB') + '）' + (x.shared ? '，共享' : ''));
        if (!info.imports.length) facts.push('不需要页面提供导入');
        if (info.start !== null) facts.push('实例化时先执行函数 ' + info.start);
        box.appendChild(el('div', 'wasm-facts', facts.join(' · ')));
        // 导出：页面会调用的函数列出来，其余的收起来
        const main = info.exports.filter((e) => e.kind === 'func' && !RUNTIME_EXPORT.test(e.name));
        const rest = info.exports.filter((e) => !main.includes(e));
        const ex = el('div', 'wasm-list');
        ex.appendChild(el('div', 'wasm-sub', '导出的函数' + (main.length ? '' : '：没有（只有下面这些）')));
        for (const e of main) ex.appendChild(exportLine(m, info, e));
        if (rest.length) {
          const kinds = [...new Set(rest.map((e) => (e.kind === 'func' ? '编译器加的运行时函数' : KIND_TEXT[e.kind] ?? e.kind)))];
          ex.appendChild(folded('另外 ' + rest.length + ' 个：' + kinds.join('、'), rest.map((e) => exportLine(m, info, e))));
        }
        box.appendChild(ex);
        // 导入：离线执行时要补上的
        if (info.imports.length) {
          const rows = info.imports.slice(0, 200).map((i) => el('div', 'wasm-line', i.module + '.' + i.name + '  ' + i.kind + ' ' + i.detail));
          if (info.imports.length > 200) rows.push(el('div', 'req-hint', '……只列前 200 个'));
          box.appendChild(folded('导入 ' + info.imports.length + ' 个（模块要页面提供的，离线执行时要补上）', rows, info.imports.length <= 12));
        }
      }
      body.appendChild(box);
    }
  }

  return {
    async onModule(ev: { scriptId: string; url: string; length: number; bytecode?: string; bytesError?: string }): Promise<void> {
      const m: Mod = { scriptId: ev.scriptId, url: ev.url, length: ev.length, bytes: null, info: null, error: ev.bytesError ?? null, sha256: null, sameAs: null };
      if (ev.bytecode) {
        try {
          const bin = atob(ev.bytecode);
          const bytes = new Uint8Array(bin.length);
          for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
          m.bytes = bytes;
          m.length = bytes.length;
          const d = await crypto.subtle.digest('SHA-256', bytes);
          m.sha256 = Array.from(new Uint8Array(d)).map((b) => b.toString(16).padStart(2, '0')).join('');
          // 同一个模块（字节相同）实例化多次时，调试器每次都报一次：只列一次，写实例化了几次
          // 同一 scriptId 重复上报时不能把旧项当成另一份模块，否则新项会被标成 sameAs 并覆盖旧项，modules() 反而为空
          for (const o of mods.values()) if (o.scriptId !== m.scriptId && o.sha256 === m.sha256 && !o.sameAs) { m.sameAs = o; break; }
          m.info = inspectWasm(bytes);
        } catch (e: any) {
          m.error = '读结构失败：' + String(e?.message ?? e);
        }
      }
      mods.set(m.scriptId, m);
      ctx.log('info', 'WASM 模块：' + short(m) + '（' + m.length + ' 字节' + (m.info ? '，导出 ' + m.info.exports.length + ' 个、导入 ' + m.info.imports.length + ' 个' : '') + '）');
      render();
    },
    /** 记录表里显示的名字：模块短名 */
    shortName(scriptId: string): string { const m = mods.get(scriptId); return m ? short(m) : 'wasm#' + scriptId; },
    /** 2026-12-06 spa14：模块的字节（核对记录到的 WASM 调用、把函数写成算式）。脚本编号对不上的（刷新过）按地址找；没有字节给 null */
    bytesOf(scriptId: string, url = ''): Uint8Array | null {
      const m = mods.get(scriptId);
      if (m?.bytes) return m.bytes;
      // 记录里 data: 地址只写了长度和摘要（wasmFrameUrl）
      if (url) for (const o of mods.values()) if ((o.url === url || wasmFrameUrl(o.url) === url) && o.bytes) return o.bytes;
      return null;
    },
    /** 2026-12-07 gdtv：有字节的模块（字节相同的只给先列出来的那个）：找哪个导出函数构造了请求头（字段溯源） */
    modules(): { scriptId: string; url: string; name: string; bytes: Uint8Array }[] {
      return [...mods.values()].filter((m) => m.bytes && !m.sameAs).map((m) => ({ scriptId: m.scriptId, url: m.url, name: short(m), bytes: m.bytes! }));
    },
    /** 页面里有几个 WASM 模块 */
    count(): number { return mods.size; },
    onPageReset(): void { mods.clear(); render(); },
    refresh: render,
  };
}
