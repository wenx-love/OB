/**
 * 转换报告的窗口化列表
 */
import type { ReportRow } from './types.js';
import { reportQueryEl, reportScopeEl, reportShownEl, transformCountEl, transformListEl } from './dom.js';
import { esc } from './text.js';
import { session } from './session.js';

// ── 转换报告 ──
/**
 * 转换报告：只渲染看得见的行（2026-11-30 用户：「点击什么滑动什么立刻响应」）。
 * nhsa（3.4 MB）有约 2 万条转换，原来全部写进 DOM（12 万个元素），报告页每次显示 / 隐藏都要整体重排 3–4 秒，
 * 切底部页签时整个面板卡住（p47-perf-probe 的 trace：LayoutInvalidationTracking 里 transform-item 被重新加入排版 4 × 2 万次）。
 * 现在数据留在内存里，每行固定高度，滚动时只重绘屏幕上下各 30 行；搜索与范围筛选按数据做。
 */
const REPORT_ROW_H = 26;
const REPORT_OVERSCAN = 30;
export function showTransforms(transforms: any[]): void {
  transformCountEl.textContent = String(transforms.length);
  session.reportAll = transforms.map((t) => {
    const loc = (t.line > 0 ? 'L' + t.line + ':' + t.column : '位置未知') + (t.exact === false ? '≈' : '');
    // 截取过长的文本防止撑爆布局
    const orig = t.original.length > 120 ? t.original.slice(0, 117) + '...' : t.original;
    const repl = t.replaced.length > 120 ? t.replaced.slice(0, 117) + '...' : t.replaced;
    return { loc, exact: t.exact !== false, tag: t.kind === 'runtime' ? '运行时' : t.kind === 'static' ? '静态' : '', rule: t.rule || '', orig, repl };
  });
  transformListEl.scrollTop = 0;
  applyReportFilter();
}
export function applyReportFilter(): void {
  const q = (reportQueryEl?.value ?? '').trim().toLowerCase();
  const scope = reportScopeEl?.value ?? 'all';
  const text = (r: ReportRow): string => (scope === 'orig' ? r.orig : scope === 'new' ? r.repl : scope === 'loc' ? r.loc : r.loc + ' ' + r.tag + ' ' + r.orig + ' → ' + r.repl);
  session.reportView = q ? session.reportAll.filter((r) => text(r).toLowerCase().includes(q)) : session.reportAll;
  if (reportShownEl) reportShownEl.textContent = q ? '(显示 ' + session.reportView.length + '/' + session.reportAll.length + ')' : '';
  session.reportWindowKey = '';
  renderReportWindow();
}
function reportRowHtml(r: ReportRow): string {
  return '<div class="transform-item">' +
    '<span class="transform-loc" title="' + (r.exact ? '原文位置（行从 1、列从 0）' : '该变化落在前一步生成的节点上，位置取所在原文片段的起点') + '">' + esc(r.loc) + '</span>' +
    (r.tag ? '<span class="transform-kind" title="' + esc(r.rule) + '">' + r.tag + '</span>' : '') +
    '<code class="transform-orig" title="' + esc(r.orig) + '">' + esc(r.orig) + '</code>' +
    '<span class="transform-arrow">→</span>' +
    '<code class="transform-new" title="' + esc(r.repl) + '">' + esc(r.repl) + '</code>' +
  '</div>';
}
export function renderReportWindow(): void {
  const n = session.reportView.length;
  if (n === 0) { transformListEl.innerHTML = ''; session.reportWindowKey = ''; return; }
  const h = transformListEl.clientHeight || 400;
  const top = transformListEl.scrollTop;
  const first = Math.max(0, Math.floor(top / REPORT_ROW_H) - REPORT_OVERSCAN);
  const last = Math.min(n, Math.ceil((top + h) / REPORT_ROW_H) + REPORT_OVERSCAN);
  const key = n + ':' + first + ':' + last;
  if (key === session.reportWindowKey && transformListEl.firstElementChild) return;
  session.reportWindowKey = key;
  let html = '';
  for (let i = first; i < last; i++) html += reportRowHtml(session.reportView[i]);
  transformListEl.innerHTML = '<div class="report-spacer" style="height:' + (n * REPORT_ROW_H) + 'px"><div class="report-window" style="transform:translateY(' + (first * REPORT_ROW_H) + 'px)">' + html + '</div></div>';
}
let reportScrollRaf = 0;
export function wireReportScroll(): void {
  transformListEl.addEventListener('scroll', () => {
    if (reportScrollRaf) return;
    reportScrollRaf = requestAnimationFrame(() => { reportScrollRaf = 0; renderReportWindow(); });
  });
}
let reportFilterTimer: number | undefined;
export function wireReportFilter(): void {
  reportQueryEl?.addEventListener('input', () => { window.clearTimeout(reportFilterTimer); reportFilterTimer = window.setTimeout(() => { transformListEl.scrollTop = 0; applyReportFilter(); }, 150); });
}
