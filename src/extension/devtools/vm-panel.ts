/**
 * 2026-12-04 路线第 6 项：底部「虚拟机」页。2026-12-17 用户：页签不再显示，由「WASM」页的「记录调用」打开。
 *   - 选中脚本里认出的 JSVMP 解释器（还原视图给出），点「定位」在右栏看取指那一行与各分支的类别；
 *   - 「开始记录」：在原生函数（字符串与编码、时间与随机数、加密、请求与存储）上设函数调用断点，记下调用方、参数、结果；
 *     可选在解释器的取指语句上按指令地址范围逐条记录（pc、操作码、栈顶）。停止、到上限、页面刷新、面板关闭时断点全部撤掉；
 *   - 记录表：按值查找（例如请求里签名的值），点一条看完整的输入输出与「往回追」（这条记录的输入来自哪些更早记录的输出）。
 * Skill：references/jsvmp-analysis-playbook.md「Four-technique methodology」第 1、3 条，「Instruction-pointer-gated tracing」。
 */
import { NATIVES, NATIVE_GROUP_TEXT, dispatchExpression, rangeCondition, rowValues, rowMatches, inputsOf, previewText, decodePreview, type NativeGroup, type VmTraceRow, type RowValues } from '../../core/vm-trace.js';
import type { WasmCall } from './wasm-panel.js';
import { VM_KIND_TEXT } from '../../core/jsvmp.js';
import type { VmInterpreterView } from '../../core/restored-view.js';
import type { VmTracePlan, VmTraceReader } from '../debugger/types.js';

export interface VmPanelSelected {
  name: string;
  /** 调试器里的脚本编号；对不上时为 null，why 说明原因 */
  runtimeId: string | null;
  why: string;
  interpreters: VmInterpreterView[];
  startLine: number;
  startColumn: number;
  /** 还原视图还没生成 */
  noView: boolean;
}

export interface VmPanelCtx {
  tabId: number;
  getPort(): chrome.runtime.Port | null;
  selected(): VmPanelSelected | null;
  reader(req: { scriptId: string; lineNumber: number; columnNumber: number; label: string }): VmTraceReader;
  /** 在还原后代码里定位（CDP 坐标）；返回不能跳的原因 */
  jump(loc: { scriptId: string; lineNumber: number; columnNumber: number }): Promise<string>;
  showPane(): void;
  log(level: 'info' | 'warn' | 'error', message: string): void;
  /** 2026-12-04 路线第 7 项：WASM 模块的短名（记录里的 wasm#编号.导出名 显示成 模块.导出名）；记录到 WASM 调用时通知 WASM 页 */
  wasmName(scriptId: string): string;
  onWasmRows(): void;
}

const MAX_SHOWN = 4000;

export function initVmPanel(ctx: VmPanelCtx) {
  const root = document.getElementById('vm-pane');
  if (!root) throw new Error('vm-pane missing');
  root.innerHTML = '';
  const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
  };

  // ── 顶栏 ──
  const bar = el('div', 'pane-bar');
  const title = el('span', 'pane-title', '调用记录');
  const btnStart = el('button', 'vm-btn', '开始记录');
  const btnStop = el('button', 'vm-btn', '停止');
  btnStop.disabled = true;
  const status = el('span', 'vm-status', '');
  bar.append(title, btnStart, btnStop, status);

  const body = el('div', 'vm-body');
  const side = el('div', 'vm-side');
  const main = el('div', 'vm-main');
  body.append(side, main);
  root.append(bar, body);

  // ── 左边：解释器与记录设置 ──
  const list = el('div', 'vm-list');
  const opts = el('div', 'vm-opts');
  side.append(list, opts);
  const groups: Record<NativeGroup, HTMLInputElement> = {} as any;
  const groupBox = el('div', 'vm-opt-group');
  groupBox.append(el('div', 'req-hint', '记录哪些原生函数的调用（调用时停一下、读完立刻继续，不改页面）：'));
  for (const g of Object.keys(NATIVE_GROUP_TEXT) as NativeGroup[]) {
    const lab = el('label', 'vm-check');
    const cb = el('input');
    cb.type = 'checkbox';
    cb.checked = true;
    groups[g] = cb;
    const names = NATIVES.filter((n) => n.group === g).map((n) => n.label).join('、');
    lab.title = names;
    lab.append(cb, document.createTextNode(' ' + NATIVE_GROUP_TEXT[g]));
    groupBox.appendChild(lab);
  }
  const wasmLab = el('label', 'vm-check');
  const wasmBox = el('input');
  wasmBox.type = 'checkbox';
  wasmBox.checked = true;
  // 2026-12-06 spa14：断点按模块字节里的位置下在导出函数的入口和返回处（原来查堆找实例，有的页面上一直不返回，卡在「正在设断点…」）
  wasmLab.title = '开始记录时在页面里 WASM 模块导出的函数的入口和返回处设断点（按模块的字节找位置）：记下调用方、参数、返回值，数字参数与返回值当作地址读内存里的内容';
  wasmLab.append(wasmBox, document.createTextNode(' WASM 导出函数的调用'));
  groupBox.appendChild(wasmLab);
  const onlyLab = el('label', 'vm-check');
  const onlyBox = el('input');
  onlyBox.type = 'checkbox';
  onlyBox.checked = true;
  onlyLab.append(onlyBox, document.createTextNode(' 只记录选中脚本里发起的调用'));
  const opBox = el('div', 'vm-opt-group');
  const opLab = el('label', 'vm-check');
  const opOn = el('input');
  opOn.type = 'checkbox';
  opLab.append(opOn, document.createTextNode(' 按指令地址逐条记录'));
  const vmSel = el('select', 'vm-select');
  const from = el('input', 'vm-num');
  const to = el('input', 'vm-num');
  from.type = to.type = 'number';
  from.placeholder = '起';
  to.placeholder = '止';
  const opRow = el('div', 'vm-op-row');
  opRow.append(vmSel, el('span', '', ' 地址 '), from, el('span', '', ' – '), to);
  opBox.append(opLab, opRow, el('div', 'req-hint', '取指语句上设条件断点，pc 在范围里才停。页面每执行一条指令都要判断一次（实测约 0.3 毫秒），范围要窄；可以先只记原生函数，从记录的 pc 一列挑范围。'));
  const limRow = el('div', 'vm-op-row');
  const maxRows = el('input', 'vm-num');
  const maxSec = el('input', 'vm-num');
  maxRows.type = maxSec.type = 'number';
  maxRows.value = '3000';
  maxSec.value = '120';
  limRow.append(el('span', '', '上限 '), maxRows, el('span', '', ' 条，'), maxSec, el('span', '', ' 秒'));
  opts.append(groupBox, onlyLab, opBox, limRow);

  // ── 右边：记录 ──
  const searchRow = el('div', 'vm-search-row');
  const search = el('input', 'vm-search');
  search.type = 'search';
  search.placeholder = '查找值（例如请求里签名的值、它的一部分）';
  const matchInfo = el('span', 'vm-status', '');
  const onlyMatchLab = el('label', 'vm-check');
  const onlyMatch = el('input');
  onlyMatch.type = 'checkbox';
  onlyMatchLab.append(onlyMatch, document.createTextNode(' 只看匹配'));
  const btnClear = el('button', 'vm-btn', '清空');
  searchRow.append(search, matchInfo, onlyMatchLab, btnClear);
  const table = el('div', 'vm-table');
  const detail = el('div', 'vm-detail');
  main.append(searchRow, table, detail);
  table.appendChild(el('div', 'empty-state', '选中脚本、点「开始记录」，再在页面上操作（例如触发要签名的请求）。记录的是原生函数的调用：谁调用的、参数、结果'));

  // ── 状态 ──
  let rows: VmTraceRow[] = [];
  let values: RowValues[] = [];
  const bySeq = new Map<number, number>();
  let selectedIdx = -1;
  let recording = false;
  let traceVms: VmInterpreterView[] = [];
  let pending: { type: string; resolve: (msg: any) => void } | null = null;

  function send(msg: Record<string, unknown>): void {
    const port = ctx.getPort();
    if (!port) throw new Error('与后台的连接断开了');
    port.postMessage({ ...msg, tabId: ctx.tabId });
  }
  function request(msg: Record<string, unknown>, type: string): Promise<any> {
    return new Promise((resolve, reject) => {
      pending = { type, resolve };
      try { send(msg); } catch (e) { pending = null; reject(e); }
      setTimeout(() => { if (pending?.type === type) { pending = null; reject(new Error('后台没有回复')); } }, 30000);
    });
  }

  /** 解释器列表里各项展开没有（按脚本名和取指位置记，用户点过的才记） */
  const openState = new Map<string, boolean>();

  function renderList(): void {
    list.innerHTML = '';
    vmSel.innerHTML = '';
    const s = ctx.selected();
    if (!s) { list.appendChild(el('div', 'empty-state', '先在「文件」列表里选一个脚本')); return; }
    const head = el('div', 'req-hint', s.name + '：' + (s.noView ? '还原视图还没生成（点「还原」或下断点后自动生成），生成后列出认出的解释器' : s.interpreters.length ? '认出 ' + s.interpreters.length + ' 个 JSVMP 解释器' : '没有认出 JSVMP 解释器（不影响记录原生函数的调用）'));
    list.appendChild(head);
    // 2026-12-08 用户（D）：一个脚本里认出几个解释器时，默认展开分支最多的那个，其余收起（点标题展开）；用户点开、收起的，重画时照旧
    let largest = 0;
    s.interpreters.forEach((v, i) => { if (v.handlers.length > s.interpreters[largest].handlers.length) largest = i; });
    s.interpreters.forEach((v, i) => {
      const box = el('details', 'vm-item');
      const key = s.name + ':' + v.fetch.offset;
      box.open = openState.get(key) ?? i === largest;
      box.addEventListener('toggle', () => { openState.set(key, box.open); });
      const how = v.dispatch === 'switch' ? 'switch' : v.dispatch === 'table' ? '处理函数表' : 'if 树';
      const line1 = el('summary', 'vm-item-head', '#' + (i + 1) + ' ' + (v.fnName ?? '(匿名函数)') + ' · ' + how + ' · ' + v.handlers.length + ' 个分支 · 第 ' + (v.fetch.lineNumber + 1) + ' 行');
      const go = el('button', 'vm-btn small', '定位');
      go.addEventListener('click', (e) => {
        // 按钮在标题里：点它只定位，不展开、收起
        e.preventDefault();
        if (!s.runtimeId) { ctx.log('warn', '定位解释器：' + s.why); return; }
        void ctx.jump(cdpLoc(s, v.fetch.lineNumber, v.fetch.columnNumber)).then((why) => { if (why) ctx.log('warn', '定位解释器：' + why); });
      });
      line1.appendChild(go);
      // 双流解释器（瑞数）：操作码一条流、操作数另一条流，两条都写出来
      // 2026-12-08 用户（报告 8.10 第 3 条）：同一组的（瑞数 _$_Y）经组长的同层取值函数读，写「经 _$lG 的同层 _$gZ 读取」
      const via = v.operandVia?.length ? [...new Set(v.operandVia.map((o) => o.owner))].map((o) => o + ' 的同层 ' + v.operandVia!.filter((x) => x.owner === o).map((x) => x.helper).join('、')).join('；') : '';
      const operand = v.streams && v.streams.length > 1 ? ' / 操作数 ' + v.streams.slice(1).join('、') + (v.operandHelpers?.length ? '（经同层 ' + v.operandHelpers.join('、') + ' 读取）' : via ? '（经 ' + via + ' 读取）' : '') : '';
      const line2 = el('div', 'vm-item-sub', '指令指针 ' + v.pc + '，取指 ' + v.opcode + operand + (v.stack ? '，栈 ' + v.stack : '') + (v.programLength !== null ? '，字节码 ' + v.programLength + ' 项' : '，字节码运行时组装，长度未知'));
      const hist = (v.kinds ?? Object.entries(v.histogram).sort((a, b) => b[1] - a[1]).map(([k, n]) => [VM_KIND_TEXT[k as keyof typeof VM_KIND_TEXT], n] as [string, number])).map(([k, n]) => k + ' ' + n).join('、');
      const line3 = el('div', 'vm-item-sub', '分支类别（按代码形状推测）：' + hist);
      box.append(line1, line2, line3, ...familyLines(v, s.interpreters).map((t) => el('div', 'vm-item-sub', t)));
      list.appendChild(box);
      const o = el('option');
      o.value = String(i);
      o.textContent = '#' + (i + 1) + ' ' + (v.fnName ?? '(匿名)') + '（' + v.pc + '）';
      vmSel.appendChild(o);
    });
    opOn.disabled = vmSel.disabled = from.disabled = to.disabled = s.interpreters.length === 0;
    if (s.interpreters.length === 0) opOn.checked = false;
  }

  /** 视图里的行列（相对脚本源码）换成 CDP 坐标（内联脚本有起始偏移） */
  function cdpLoc(s: VmPanelSelected, line: number, col: number): { scriptId: string; lineNumber: number; columnNumber: number } {
    return { scriptId: s.runtimeId!, lineNumber: line + s.startLine, columnNumber: line === 0 ? col + s.startColumn : col };
  }

  function setStatus(text: string): void { status.textContent = text; }

  async function start(): Promise<void> {
    const s = ctx.selected();
    if (!s) { setStatus('先在「文件」列表里选一个脚本'); return; }
    if (!s.runtimeId) { setStatus(s.why); return; }
    const natives = NATIVES.filter((n) => groups[n.group].checked).map((n) => ({ label: n.label, expression: n.expression, result: n.result }));
    const ops: VmTracePlan['ops'] = [];
    traceVms = s.interpreters;
    if (opOn.checked && s.interpreters.length) {
      const i = Number(vmSel.value) || 0;
      const v = s.interpreters[i];
      const f = from.value.trim() === '' ? null : Number(from.value);
      const tt = to.value.trim() === '' ? null : Number(to.value);
      const loc = cdpLoc(s, v.fetch.lineNumber, v.fetch.columnNumber);
      ops.push({ label: String(i), ...loc, condition: rangeCondition(v.pc, f, tt), expr: dispatchExpression(v) });
    }
    if (natives.length === 0 && ops.length === 0 && !wasmBox.checked) { setStatus('什么也没选'); return; }
    const plan: VmTracePlan = { natives, scriptIds: onlyBox.checked ? [s.runtimeId] : [], ops, wasm: wasmBox.checked, maxRows: Math.max(10, Number(maxRows.value) || 3000), maxMs: Math.max(5, Number(maxSec.value) || 120) * 1000 };
    rows = []; values = []; bySeq.clear(); selectedIdx = -1;
    renderTable();
    detail.innerHTML = '';
    btnStart.disabled = true;
    setStatus('正在设断点…');
    try {
      const res = await request({ type: 'vm-trace-start', plan }, 'vm-trace-start-response');
      const d = res && res.data;
      if (!d || !d.success) throw new Error((d && d.error) || '后台没有开始记录');
      const okN = d.natives.filter((n: any) => n.ok).length;
      const bad = d.natives.filter((n: any) => !n.ok).map((n: any) => n.label + '（' + n.error + '）');
      const wrapped = d.natives.filter((n: any) => n.entry).map((n: any) => n.label);
      const opsOk = d.ops.filter((o: any) => o.ok).length;
      const wasmOk = (d.wasm ?? []).filter((w: any) => w.ok).length;
      if (okN + opsOk + wasmOk === 0) throw new Error('一个断点也没设上：' + [...bad, ...(d.wasm ?? []).filter((w: any) => !w.ok).map((w: any) => w.error)].join('、'));
      recording = true;
      btnStop.disabled = false;
      setStatus('记录中：' + okN + ' 个原生函数' + (ops.length ? '，' + (opsOk ? '逐条记录指令' : '逐条记录没设上') : '') + (wasmBox.checked ? '，' + (wasmOk ? wasmOk + ' 个 WASM 导出函数' : 'WASM：' + ((d.wasm ?? [])[0]?.error ?? '没有导出函数')) : '') + '。去页面上操作，记完点「停止」');
      if (bad.length) ctx.log('warn', '虚拟机记录：这些函数没设上断点：' + bad.join('、'));
      if (wrapped.length) ctx.log('warn', '虚拟机记录：页面把这些原生函数换成了自己的函数，停在它们的入口读参数：' + wrapped.join('、'));
    } catch (e: any) {
      btnStart.disabled = false;
      setStatus('没开始：' + String(e?.message ?? e));
    }
  }

  async function stop(): Promise<void> {
    btnStop.disabled = true;
    try { await request({ type: 'vm-trace-stop' }, 'vm-trace-stop-response'); } catch (e: any) { setStatus('停止失败：' + String(e?.message ?? e)); }
  }

  btnStart.addEventListener('click', () => { void start(); });
  btnStop.addEventListener('click', () => { void stop(); });
  btnClear.addEventListener('click', () => { rows = []; values = []; bySeq.clear(); selectedIdx = -1; detail.innerHTML = ''; renderTable(); });
  search.addEventListener('input', () => renderTable());
  onlyMatch.addEventListener('change', () => renderTable());

  // ── 记录表 ──
  function opText(r: VmTraceRow, v: RowValues): string {
    const vm = traceVms[Number(r.label)];
    const [op, top, second, depth] = v.args;
    const code = op && op[0] === 'n' ? Number(op[1]) : null;
    // 2026-12-07 用户（指令序号）：if 树叶子的标签是它实际处理的操作码，连续的一段写成 "a–b"，落在段里的也算这个分支
    const has = (labels: (number | string)[], n: number) => labels.some((l) => {
      if (l === n) return true;
      const m = typeof l === 'string' ? /^(-?\d+)–(-?\d+)$/.exec(l) : null;
      return !!m && n >= Number(m[1]) && n <= Number(m[2]);
    });
    const h = vm && code !== null ? vm.handlers.find((x) => has(x.labels, code)) : null;
    return '指令 ' + (code ?? '?') + (h ? '（' + (h.kindText ?? VM_KIND_TEXT[h.kind] + (h.detail ? ' ' + h.detail : '')) + '）' : '') + ' · 栈顶 ' + previewText(top, 60) + ' · 次栈顶 ' + previewText(second, 60) + ' · 栈深 ' + previewText(depth);
  }
  function cells(i: number): HTMLElement {
    const r = rows[i];
    const v = values[i];
    const row = el('div', 'vm-row' + (i === selectedIdx ? ' active' : '') + (r.kind === 'op' ? ' op' : ''));
    row.dataset.idx = String(i);
    row.append(el('span', 'vm-c-seq', '#' + r.seq), el('span', 'vm-c-t', r.t + 'ms'));
    if (r.kind === 'wasm') {
      const memArg = (k: number) => { const m = v.memory.find((x) => x.where === '参数 ' + (k + 1)); return m && m.printable ? ' @' + JSON.stringify(m.text.length > 40 ? m.text.slice(0, 40) + '…' : m.text) : ''; };
      const mr = v.memory.find((x) => x.where === '返回值');
      row.append(el('span', 'vm-c-name', wasmLabel(r.label)), el('span', 'vm-c-pc', 'WASM'),
        el('span', 'vm-c-in', '(' + v.args.map((a, k) => previewText(a, 40) + memArg(k)).join(', ') + ')'),
        el('span', 'vm-c-out', v.result ? '→ ' + previewText(v.result, 60) + (mr && mr.printable ? ' @' + JSON.stringify(mr.text.slice(0, 60)) : '') : r.error ? '（' + r.error.slice(0, 60) + '）' : ''));
    } else if (r.kind === 'native') {
      row.append(el('span', 'vm-c-name', r.label), el('span', 'vm-c-pc', v.pc !== null ? 'pc ' + v.pc : ''));
      const ins = [v.receiver && v.receiver[0] !== 'u' && v.receiver[0] !== 'x' && USES_THIS.has(r.label) ? previewText(v.receiver, 80) + '.' : '', '(' + v.args.map((a) => previewText(a, 80)).join(', ') + ')'].join('');
      row.append(el('span', 'vm-c-in', ins), el('span', 'vm-c-out', v.result ? '→ ' + previewText(v.result, 100) + (v.resultFrom === 'computed' ? ' ⓒ' : '') : r.error ? '（' + r.error.slice(0, 60) + '）' : ''));
    } else {
      row.append(el('span', 'vm-c-name', '逐条'), el('span', 'vm-c-pc', v.pc !== null ? 'pc ' + v.pc : ''), el('span', 'vm-c-in', opText(r, v)), el('span', 'vm-c-out', r.error ? '（' + r.error.slice(0, 60) + '）' : ''));
    }
    row.title = (r.fn || '(匿名)') + ' @ 第 ' + (r.lineNumber + 1) + ' 行第 ' + (r.columnNumber + 1) + ' 列' + (v.resultFrom === 'computed' ? '\nⓒ 结果是扩展按同样的输入算的（纯函数，不在页面里执行）' : '');
    return row;
  }
  function renderTable(): void {
    const needle = search.value;
    table.innerHTML = '';
    if (rows.length === 0) {
      table.appendChild(el('div', 'empty-state', recording ? '记录中，还没有调用' : '还没有记录'));
      matchInfo.textContent = '';
      return;
    }
    let matched = 0;
    const frag = document.createDocumentFragment();
    let shown = 0;
    for (let i = 0; i < rows.length; i++) {
      const hit = !!needle && rowMatches(values[i], needle);
      if (hit) matched++;
      if (onlyMatch.checked && needle && !hit) continue;
      if (shown >= MAX_SHOWN) continue;
      const c = cells(i);
      if (hit) c.classList.add('hit');
      frag.appendChild(c);
      shown++;
    }
    table.appendChild(frag);
    if (shown >= MAX_SHOWN) table.appendChild(el('div', 'req-hint', '只显示前 ' + MAX_SHOWN + ' 条'));
    matchInfo.textContent = needle ? '匹配 ' + matched + ' 条' : '共 ' + rows.length + ' 条';
  }
  table.addEventListener('click', (e) => {
    const row = (e.target as HTMLElement).closest('.vm-row') as HTMLElement | null;
    if (!row) return;
    select(Number(row.dataset.idx));
  });

  function select(i: number): void {
    selectedIdx = i;
    table.querySelectorAll('.vm-row.active').forEach((x) => x.classList.remove('active'));
    const row = table.querySelector(`.vm-row[data-idx="${i}"]`);
    row?.classList.add('active');
    row?.scrollIntoView({ block: 'nearest' });
    renderDetail(i);
  }

  function renderDetail(i: number): void {
    detail.innerHTML = '';
    const r = rows[i];
    const v = values[i];
    if (!r) return;
    const head = el('div', 'req-head', '#' + r.seq + ' ' + (r.kind === 'native' ? r.label : r.kind === 'wasm' ? 'WASM ' + wasmLabel(r.label) + '（调用方）' : '逐条记录') + ' · ' + (r.fn || '(匿名)') + ' 第 ' + (r.lineNumber + 1) + ' 行');
    const go = el('button', 'vm-btn small', '在还原后代码里定位');
    go.addEventListener('click', () => { void ctx.jump({ scriptId: r.scriptId, lineNumber: r.lineNumber, columnNumber: r.columnNumber }).then((why) => { if (why) ctx.log('warn', '定位：' + why); }); });
    head.appendChild(go);
    detail.appendChild(head);
    const kv = (k: string, val: string) => { const d = el('div', 'vm-kv'); d.append(el('span', 'vm-k', k), el('span', 'vm-v', val)); detail.appendChild(d); };
    if (r.kind === 'wasm') {
      v.args.forEach((a, k) => kv('参数 ' + (k + 1), previewText(a, 2000)));
      kv('返回值', v.result ? previewText(v.result, 2000) + '（WASM 函数返回时读的）' : r.error ? '（' + r.error + '）' : '（还没返回）');
      for (const m of v.memory) kv(m.where + ' @' + m.address, (m.printable ? JSON.stringify(m.text) : m.text) + (m.printable ? '' : '（十六进制，前 64 字节）'));
    } else if (r.kind === 'native') {
      if (v.pc !== null) kv('pc', String(v.pc));
      if (v.receiver && v.receiver[0] !== 'u') kv('接收者', previewText(v.receiver, 2000));
      v.args.forEach((a, k) => kv('参数 ' + (k + 1), previewText(a, 2000)));
      kv('结果', v.result ? previewText(v.result, 2000) + (v.resultFrom === 'computed' ? '（扩展按同样的输入算的）' : '（单步越过调用后在页面里读的）') : '（没读：这个函数不在纯函数表里，或输入不全）');
    } else {
      kv('内容', opText(r, v));
    }
    if (r.error) kv('说明', r.error);
    // 往回追（Skill：reverse-tracing）
    const back = el('div', 'vm-back');
    back.appendChild(el('div', 'req-hint', '往回追：这条记录的输入来自哪些更早记录的输出（字符串是其中一段、数字相等）'));
    const seen = new Set<number>();
    const tree = (j: number, depth: number, into: HTMLElement) => {
      for (const k of inputsOf(values, j).slice(0, 8)) {
        const line = el('div', 'vm-back-line');
        line.style.paddingLeft = (depth * 14) + 'px';
        const vk = values[k];
        line.textContent = '← #' + rows[k].seq + ' ' + rows[k].label + '(' + vk.args.map((a) => previewText(a, 30)).join(', ') + ') → ' + previewText(vk.result, 60);
        line.addEventListener('click', () => select(k));
        into.appendChild(line);
        if (depth < 4 && !seen.has(k)) { seen.add(k); tree(k, depth + 1, into); }
      }
    };
    tree(i, 0, back);
    if (back.childNodes.length === 1) back.appendChild(el('div', 'vm-back-line', '（没找到：输入可能来自没记录的函数，或是常量）'));
    detail.appendChild(back);
  }

  function wasmLabel(label: string): string {
    const m = /^wasm#([^.]*)\.(.*)$/.exec(label);
    return m ? ctx.wasmName(m[1]) + '.' + m[2] : label;
  }

  function addRows(list2: VmTraceRow[]): void {
    let appended = false;
    if (list2.some((r) => r.kind === 'wasm')) setTimeout(() => ctx.onWasmRows(), 0);
    for (const r of list2) {
      const at = bySeq.get(r.seq);
      if (at !== undefined) { rows[at] = r; values[at] = rowValues(r); continue; }
      bySeq.set(r.seq, rows.length);
      rows.push(r);
      values.push(rowValues(r));
      appended = true;
    }
    if (appended || list2.length) renderTable();
  }

  renderList();

  return {
    onEvent(ev: any): void {
      if (ev.kind === 'vm-trace-rows') addRows(ev.rows as VmTraceRow[]);
      else if (ev.kind === 'vm-trace-need-reader') {
        let reader: VmTraceReader;
        try { reader = ctx.reader(ev); } catch (e: any) { reader = { error: '面板算读法出错：' + String(e?.message ?? e) }; }
        try { send({ type: 'vm-trace-reader', key: ev.key, reader }); } catch { /* 后台断开 */ }
      } else if (ev.kind === 'vm-trace-stopped') {
        recording = false;
        btnStart.disabled = false;
        btnStop.disabled = true;
        setStatus('记录结束：' + ev.reason + '。共 ' + ev.total + ' 条' + (ev.skipped ? '（别的脚本里的调用 ' + ev.skipped + ' 次没记）' : '') + '；断点已撤掉');
        ctx.log('info', '虚拟机记录结束：' + ev.reason + '，共 ' + ev.total + ' 条');
        renderTable();
      }
    },
    handleResponse(msg: any): void {
      if (pending && pending.type === msg.type) { const p = pending; pending = null; p.resolve(msg); }
    },
    refresh: renderList,
    onPageReset(): void { renderList(); },
    countMatches(needle: string): number { return needle ? values.filter((v) => rowMatches(v, needle)).length : 0; },
    search(needle: string): void {
      ctx.showPane();
      search.value = needle;
      onlyMatch.checked = false;
      renderTable();
      const first = values.findIndex((v) => rowMatches(v, needle));
      if (first >= 0) select(first);
    },
    isRecording: () => recording,
    /** 2026-12-04 路线第 7 项：某个 WASM 模块的导出函数调用（给「WASM」页导出测试用例） */
    wasmCalls(moduleScriptId: string): WasmCall[] {
      const out: WasmCall[] = [];
      rows.forEach((r, i) => {
        const m = /^wasm#([^.]*)\.(.*)$/.exec(r.label);
        if (r.kind !== 'wasm' || !m || m[1] !== moduleScriptId) return;
        const v = values[i];
        const val = (p: any) => { const d = p ? decodePreview(p) : { ok: false as const }; return d.ok ? (d as any).value : p ? previewText(p, 2000) : null; };
        out.push({ seq: r.seq, exportName: m[2], args: v.args.map(val), result: val(v.result), memory: v.memory, caller: { scriptId: r.scriptId, lineNumber: r.lineNumber, columnNumber: r.columnNumber, fn: r.fn } });
      });
      return out;
    },
  };
}

const USES_THIS = new Set(['charCodeAt', 'charAt', 'substring', 'substr', 'slice', 'split', 'concat', 'replace', 'join', 'Number#toString', 'Date#getTime', 'XMLHttpRequest#open', 'XMLHttpRequest#setRequestHeader', 'XMLHttpRequest#send', 'TextEncoder#encode']);

/**
 * 2026-12-08 用户（D）：解释器那一项里同一组、调用关系的几行（原名）。调用只写静态可证的（jsvmp linkInterpreters）；
 * 证不出来的原样写（里面都带「关系不明」）
 */
export function familyLines(v: VmInterpreterView, all: VmInterpreterView[]): string[] {
  const out: string[] = [];
  const name = (x: VmInterpreterView) => x.fnName ?? '(匿名函数)';
  if (v.family) {
    const mates = all.filter((o) => o !== v && o.family && o.family.table === v.family!.table);
    if (v.family.lead) out.push('同一组：字节码取自 ' + v.family.table + '[' + v.family.slot + ']，和 ' + v.family.lead + ' 用同一张表；单独看没过门槛，按同一组认');
    else if (mates.length) out.push('同一组：字节码取自 ' + v.family.table + '[' + v.family.slot + ']；同一张表另有 ' + mates.map((o) => name(o) + '（' + o.family!.table + '[' + o.family!.slot + ']）').join('、'));
  }
  if (v.inside) out.push('函数写在 ' + v.inside + ' 里面');
  const nested = (c: { nested: number }) => (c.nested ? '（其中 ' + c.nested + ' 处在内层函数里）' : '');
  const rel: string[] = [];
  const calls = v.calls ?? [];
  const others = calls.filter((c) => c.name !== v.fnName), self = calls.find((c) => c.name === v.fnName);
  if (others.length) rel.push('调用 ' + others.map((c) => c.name + ' ' + c.sites + ' 处' + nested(c)).join('、'));
  if (self) rel.push('调用自己 ' + self.sites + ' 处' + nested(self));
  for (const c of v.calledBy ?? []) rel.push('被 ' + c.name + ' 调用 ' + c.sites + ' 处' + nested(c));
  if (v.outsideCalls) rel.push('解释器以外的代码调用它 ' + v.outsideCalls + ' 处');
  if (rel.length) out.push('调用关系（静态可证的）：' + rel.join('；'));
  for (const u of v.unclear ?? []) out.push(u);
  return out;
}
