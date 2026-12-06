/**
 * 2026-12-04 路线第 7 项：底部「WASM」页（Skill：references/wasm-static-analysis-playbook.md 第一、二层）。
 *   - 页面编译的每个 WASM 模块：大小、SHA-256、工具链、段、导入（模块要页面给什么）、导出（名字像签名的标出来）与参数、返回值类型；
 *     只读字节，不实例化、不执行；
 *   - 「下载 .wasm」：离线执行导出函数用（Skill 第二层：用固定输入调用导出函数得到结果）；
 *   - 「导出测试用例」：在「虚拟机」页勾选「WASM 导出函数的调用」记录到的调用（参数、返回值、按地址读到的内存），
 *     连同模块的 SHA-256 写成 JSON。Skill：导出函数在固定输入上复现出页面的结果之前，都只是假设。
 */
import { inspectWasm, sigText, type WasmModuleInfo } from '../../core/wasm-inspect.js';

export interface WasmCall {
  seq: number;
  exportName: string;
  args: unknown[];
  result: unknown;
  memory: { where: string; address: number; text: string; printable: boolean }[];
  caller: { scriptId: string; lineNumber: number; columnNumber: number; fn: string };
}

export interface WasmPanelCtx {
  /** 「虚拟机」页记录到的这个模块的导出函数调用 */
  calls(moduleScriptId: string): WasmCall[];
  showVmPane(): void;
  log(level: 'info' | 'warn' | 'error', message: string): void;
}

interface Mod { scriptId: string; url: string; length: number; bytes: Uint8Array | null; info: WasmModuleInfo | null; error: string | null; sha256: string | null }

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
  const bar = el('div', 'pane-bar');
  const title = el('span', 'pane-title', 'WASM (0)');
  const hint = el('span', 'vm-status', '页面编译的 WASM 模块（只读字节，不执行）。要记录导出函数的调用：到「虚拟机」页勾选「WASM 导出函数的调用」再开始记录');
  bar.append(title, hint);
  const body = el('div', 'wasm-body');
  body.appendChild(el('div', 'empty-state', '连接调试器后，页面编译的 WASM 模块会列在这里（刷新页面才能看到连接之前就编译好的模块）'));
  root.append(bar, body);
  const mods = new Map<string, Mod>();

  const short = (m: Mod): string => (m.url.startsWith('wasm://') ? m.url.replace(/^wasm:\/\/wasm\//, 'wasm/') : m.url.split('/').pop() || m.url);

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

  function render(): void {
    title.textContent = 'WASM (' + mods.size + ')';
    body.innerHTML = '';
    if (mods.size === 0) { body.appendChild(el('div', 'empty-state', '还没有看到 WASM 模块')); return; }
    for (const m of mods.values()) {
      const box = el('div', 'wasm-mod');
      const head = el('div', 'wasm-head');
      head.append(el('b', '', short(m)), el('span', 'vm-status', ' · ' + m.length + ' 字节' + (m.sha256 ? ' · SHA-256 ' + m.sha256.slice(0, 16) + '…' : '') + (m.info?.toolchain ? ' · ' + m.info.toolchain : '')));
      if (m.bytes) {
        const dl = el('button', 'vm-btn small', '下载 .wasm');
        dl.addEventListener('click', () => download(short(m).replace(/[^\w.-]+/g, '_') + '.wasm', m.bytes!.slice().buffer as ArrayBuffer, 'application/wasm'));
        head.appendChild(dl);
      }
      const n = ctx.calls(m.scriptId).length;
      const tc = el('button', 'vm-btn small', '导出测试用例（' + n + ' 次调用）');
      tc.disabled = !m.info;
      tc.title = n ? '记录到的调用连同模块的 SHA-256 写成 JSON' : '还没有记录到调用：到「虚拟机」页勾选「WASM 导出函数的调用」，开始记录后在页面上操作';
      tc.addEventListener('click', () => {
        if (!ctx.calls(m.scriptId).length) { ctx.showVmPane(); ctx.log('info', 'WASM：先在「虚拟机」页勾选「WASM 导出函数的调用」并开始记录'); return; }
        download(short(m).replace(/[^\w.-]+/g, '_') + '-cases.json', testCases(m), 'application/json');
      });
      head.appendChild(tc);
      box.appendChild(head);
      if (m.error) box.appendChild(el('div', 'req-prov-line warn', m.error));
      const info = m.info;
      if (info) {
        const kv = (k: string, v: string) => { const d = el('div', 'vm-kv'); d.append(el('span', 'vm-k', k), el('span', 'vm-v', v)); box.appendChild(d); };
        kv('函数', '模块里定义 ' + info.functions.defined + ' 个，导入 ' + info.functions.imported + ' 个');
        kv('内存', info.memories.length ? info.memories.map((x) => (x.imported ? '导入的 ' : '自己的 ') + x.min + (x.max !== null ? '–' + x.max : '') + ' 页（每页 64 KB）' + (x.shared ? '，共享' : '')).join('；') : '没有');
        if (info.start !== null) kv('起始函数', '实例化时自动执行函数 ' + info.start);
        if (info.producers.length) kv('编译器', info.producers.join('；'));
        kv('段', info.sections.map((s) => s.name + ' ' + s.size).join('、'));
        const ex = el('div', 'wasm-list');
        ex.appendChild(el('div', 'req-hint', '导出（页面能调用的）' + (info.signerLike.length ? '：名字像签名、加解密的已标出' : '')));
        for (const e of info.exports) {
          const calls = ctx.calls(m.scriptId).filter((c) => c.exportName === e.name).length;
          const line = el('div', 'wasm-line' + (info.signerLike.includes(e.name) ? ' signer' : ''), e.name + (e.internalName ? '（内部名 ' + e.internalName + '）' : '') + '  ' + (e.kind === 'func' ? sigText(e.type) : e.kind) + (calls ? '  · 记录到 ' + calls + ' 次调用' : ''));
          ex.appendChild(line);
        }
        box.appendChild(ex);
        const im = el('div', 'wasm-list');
        im.appendChild(el('div', 'req-hint', '导入（模块要页面提供的；离线执行时要补上）：' + info.imports.length + ' 个'));
        for (const i of info.imports.slice(0, 200)) im.appendChild(el('div', 'wasm-line', i.module + '.' + i.name + '  ' + i.kind + ' ' + i.detail));
        if (info.imports.length > 200) im.appendChild(el('div', 'req-hint', '……只列前 200 个'));
        box.appendChild(im);
      }
      body.appendChild(box);
    }
  }

  return {
    async onModule(ev: { scriptId: string; url: string; length: number; bytecode?: string; bytesError?: string }): Promise<void> {
      const m: Mod = { scriptId: ev.scriptId, url: ev.url, length: ev.length, bytes: null, info: null, error: ev.bytesError ?? null, sha256: null };
      if (ev.bytecode) {
        try {
          const bin = atob(ev.bytecode);
          const bytes = new Uint8Array(bin.length);
          for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
          m.bytes = bytes;
          m.length = bytes.length;
          const d = await crypto.subtle.digest('SHA-256', bytes);
          m.sha256 = Array.from(new Uint8Array(d)).map((b) => b.toString(16).padStart(2, '0')).join('');
          // 同一个模块（字节相同）实例化多次时，调试器每次都报一次：只留一个
          for (const o of mods.values()) if (o.sha256 === m.sha256) { m.error = '与 ' + short(o) + ' 字节相同'; break; }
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
      if (url) for (const o of mods.values()) if (o.url === url && o.bytes) return o.bytes;
      return null;
    },
    /** 页面里有几个 WASM 模块 */
    count(): number { return mods.size; },
    onPageReset(): void { mods.clear(); render(); },
    refresh: render,
  };
}
