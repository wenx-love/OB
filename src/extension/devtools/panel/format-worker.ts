/**
 * 格式化原始代码（交给沙箱页里的 Worker）
 */
import type { Script } from './types.js';
import { sandboxEl, sandboxReady, sandboxReadyP } from './script-store.js';

// ── Sandbox 通信 ──
export function callSandbox(method: string, params: any): Promise<any> {
  const ready = sandboxReady ? Promise.resolve() : Promise.race([sandboxReadyP, new Promise<void>((_, rej) => setTimeout(() => rej(new Error('沙箱页 20 秒内没有加载好（请关掉 DevTools 再打开）')), 20000))]);
  return ready.then(() => new Promise((resolve, reject) => {
    if (!sandboxEl.contentWindow) {
      reject(new Error('Sandbox not loaded'));
      return;
    }
    const ch = new MessageChannel();
    // 2026-11-30 nhsa：6 万处替换的还原视图在沙箱页里要算几十秒，60 秒上限会把结果丢掉；还原视图放宽到 5 分钟
    const limit = method === 'restore-view' || method === 'sandbox-decode' ? 300000 : 60000;
    const timer = setTimeout(() => reject(new Error('Sandbox 超时 (' + limit / 1000 + 's)')), limit);
    ch.port1.onmessage = (e) => {
      clearTimeout(timer);
      if (e.data.error) reject(new Error(e.data.error));
      else resolve(e.data.result);
    };
    sandboxEl.contentWindow!.postMessage({ method, params }, '*', [ch.port2]);
  }));
}

// ── 格式化原始代码 ──
// 2026-12-07 gdtv（用户：点请求详情里调用栈的一行，「左边的代码出现的好慢，改进」）：client_1bf3e7ba.js 4.7 MB、压成一行，
// 左栏要等格式化结果才显示。格式化本身约 2 秒，原来在沙箱页的主线程上做，排在还原视图后面（沙箱页按新的请求证据、摘要核对结果
// 重算大脚本的还原视图，一次十几秒），点了 18 秒才出来；15 秒时先退回显示原文（一行 4.7 MB，排版又占 2.7 秒），只能标到「第 2 行」，
// 格式化结果来了把标记冲掉、回到第 1 行。
// 现在沙箱页开一个格式化用的 Worker（format.worker.ts，在沙箱页的进程里），把通它的端口交给面板，面板直接在这个端口上请它格式化：
// 不排在沙箱页主线程的活后面，也不占面板进程的内存（面板和它的 Worker 共用 4 GB，gdtv 上点加密字段时已经到 3.5 GB）。
// 用户正在打开的排最前；同一个脚本正在格式化就等那一次，不再发第二次；请求详情里列出调用栈时，栈上的脚本先在后台格式化好。
// 端口还没交来、出错或超时时，用户打开的这一次改走沙箱页（与原来相同），后台的就不做了；解析不了的（沙箱页里也一样）直接用简单格式化
export interface FormatResult { code: string; lineOrigins?: number[]; posMap?: Int32Array; /** 每块开头的高亮状态（highlight.ts 的 chunkStates） */ hl?: Uint8Array }
/** urgent：0 是后台预先格式化；用户打开的按先后编号，最后打开的先算 */
interface FmtJob { script: Script; urgent: number; resolve: (v: FormatResult) => void; reject: (e: Error) => void }
const FMT_TIMEOUT_MS = 120000;
export const fmtJobs: FmtJob[] = [];
export const fmtInFlight = new WeakMap<Script, Promise<void>>();
/** 沙箱页交来、接通格式化 Worker 的端口（Worker 回了 ready 才用） */
let fmtPort: MessagePort | null = null;
let fmtJob: FmtJob | null = null;
let fmtId = 0;
let fmtTimer: number | null = null;
export function listenFormatWorker(): void {
  window.addEventListener('message', (e) => {
    if (!e.data || e.data.type !== 'sandbox-format-port' || e.source !== sandboxEl.contentWindow || !e.ports[0]) return;
    const port = e.ports[0];
    port.onmessage = (ev: MessageEvent) => {
      const d = ev.data;
      if (d?.ready) { fmtPort = port; pumpFormatJobs(); return; }
      const job = fmtJob;
      if (!job || port !== fmtPort || d?.id !== fmtId) return;
      fmtJob = null;
      if (fmtTimer !== null) { clearTimeout(fmtTimer); fmtTimer = null; }
      if (d.ok && d.result && typeof d.result.code === 'string') job.resolve(d.result as FormatResult);
      else job.reject(Object.assign(new Error(String(d?.error ?? '格式化 Worker 没有返回结果')), { parse: d?.ok === false }));
      pumpFormatJobs();
    };
  });
}
export function pumpFormatJobs(): void {
  if (fmtJob || fmtJobs.length === 0) return;
  let next = 0;
  for (let i = 1; i < fmtJobs.length; i++) if (fmtJobs[i].urgent > fmtJobs[next].urgent) next = i;
  const job = fmtJobs.splice(next, 1)[0];
  const port = fmtPort;
  if (!port) { job.reject(new Error('格式化 Worker 还没接上')); pumpFormatJobs(); return; }
  fmtJob = job;
  const id = ++fmtId;
  fmtTimer = window.setTimeout(() => {
    // 没回音：这个端口不再用（沙箱页重新加载时会交来新的），这一次按失败处理
    fmtTimer = null;
    if (fmtJob !== job) return;
    fmtJob = null;
    if (fmtPort === port) fmtPort = null;
    job.reject(new Error('格式化超时 (' + FMT_TIMEOUT_MS / 1000 + 's)'));
    pumpFormatJobs();
  }, FMT_TIMEOUT_MS);
  try { port.postMessage({ id, source: job.script.source }); } catch (e: any) {
    if (fmtTimer !== null) { clearTimeout(fmtTimer); fmtTimer = null; }
    fmtJob = null;
    if (fmtPort === port) fmtPort = null;
    job.reject(new Error('发给格式化 Worker 失败：' + String(e?.message ?? e)));
    pumpFormatJobs();
  }
}
/** 后台预先格式化的脚本最大多少字符：实测格式化时的堆约是源码每个字符 170 字节（4.95 M 字符约 835 MB，在沙箱页的进程里，那里同时可能在生成还原视图）；更大的等用户打开时再格式化 */
export const FMT_PREFETCH_MAX_CHARS = 6_000_000;
/** 简单格式化：在 ; } { 后插入换行，加基本缩进 */
export function simpleFormat(code: string): string {
  let result = '';
  let indent = 0;
  let inStr = false;
  let strCh = '';

  for (let i = 0; i < code.length; i++) {
    const ch = code[i];

    // 字符串内不处理
    if (inStr) {
      result += ch;
      if (ch === '\\' && i + 1 < code.length) { result += code[++i]; continue; }
      if (ch === strCh) inStr = false;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      inStr = true;
      strCh = ch;
      result += ch;
      continue;
    }

    if (ch === '{') {
      indent++;
      result += ' {\n' + '    '.repeat(indent);
      continue;
    }
    if (ch === '}') {
      indent = Math.max(0, indent - 1);
      result += '\n' + '    '.repeat(indent) + '}';
      // } 后如果不是 else/catch/finally 则换行
      const next = code.slice(i + 1, i + 10).trimStart();
      if (!next.startsWith('else') && !next.startsWith('catch') && !next.startsWith('finally') && !next.startsWith(',') && !next.startsWith(')') && !next.startsWith(';')) {
        result += '\n' + '    '.repeat(indent);
      }
      continue;
    }
    if (ch === ';') {
      result += ';\n' + '    '.repeat(indent);
      continue;
    }

    result += ch;
  }
  return result;
}
