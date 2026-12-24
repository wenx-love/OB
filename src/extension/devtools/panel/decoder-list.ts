/**
 * Decoder 页：找到的解码函数，和当前页面还有效的脚本
 */
import { type CandidateDecoder } from '../../../core/decoder-discovery.js';
import type { DecoderCapture } from '../../debugger/capture-types.js';
import { type ValidationScript } from '../../../core/capture-validation.js';
import type { Script } from './types.js';
import { decCandidatesEl } from './dom.js';
import { session } from './session.js';
import { UNLISTED_CHARS, UNLISTED_MAX, allCandidates, discoveredScripts, isInlineDiscovered, scripts, tinySource, unlistedScriptOf } from './script-store.js';

/**
 * 不在列表里、有源码的页面脚本：页面 HTML 里的内联脚本、eval / new Function 生成的（新的在前）。内容相同的只给一个。
 * similar：只差几个字面量的 eval 脚本（每次调用都 eval 一次的库）按长度和开头当成同一个，只给最新的
 */
export function unlistedScripts(similar = false): Script[] {
  const out: Script[] = [];
  const seen = new Set<string>();
  // 这些脚本要在面板主线程上用正则粗筛：最多 UNLISTED_MAX 个、一共 UNLISTED_CHARS 个字符（新的在前）
  let chars = 0;
  const take = (id: string, url: string, src: string, startLine: number, startColumn: number): void => {
    if (out.length >= UNLISTED_MAX || chars + src.length > UNLISTED_CHARS) return;
    if (!src || src.length > 3_000_000 || scripts.some((s) => s.url === url && s.source === src)) return;
    const key = url + '\n' + src.length + '\n' + (similar && !url ? src.slice(0, 200) : src.slice(0, 200) + src.slice(-200) + src.length);
    if (seen.has(key)) return;
    seen.add(key);
    chars += src.length;
    out.push(unlistedScriptOf(id, url, src, startLine, startColumn));
  };
  const all = [...discoveredScripts.values()];
  for (let i = all.length - 1; i >= 0; i--) {
    const d = all[i];
    if (retiredScriptIds.has(d.scriptId) || typeof d.source !== 'string') continue;
    // 有地址、不是内联的（网络里收到的外部文件）不在这里管
    if (d.url && !isInlineDiscovered(d)) continue;
    take(d.scriptId, d.url, d.source, d.startLine ?? 0, d.startColumn ?? 0);
  }
  for (const [id, src] of [...tinySource].reverse()) if (!discoveredScripts.has(id) && !retiredScriptIds.has(id)) take(id, '', src, 0, 0);
  return out;
}

// ── 日志工具 ──
// ═══════════════════════════════════════════════════════════════════════════
// Phase 2: Decoder Discovery
// ═══════════════════════════════════════════════════════════════════════════

const decTotalEl      = document.getElementById('dec-total')      as HTMLSpanElement;
const decAnalyzedEl   = document.getElementById('dec-analyzed')   as HTMLSpanElement;
const decHighEl       = document.getElementById('dec-high')       as HTMLSpanElement;
const decCallsEl      = document.getElementById('dec-calls')      as HTMLSpanElement;
const decoderListEl   = document.getElementById('decoder-list')   as HTMLDivElement;
export const btnRefreshEl    = document.getElementById('btn-refresh-discovery') as HTMLButtonElement;
/**
 * 2026-12-02 用户：「剑鱼标讯这个案例我下断点解析完后有点卡」。真实网站实测：页面的反调试不停生成匿名脚本，每个分析完都把 Decoder 页的
 * 候选列表整张重建（几百张卡片、十几万个节点），Decoder 页没打开也建：暂停中空闲 8 秒里 4.2 秒在重建它，滚动右栏时单次卡顿到 748ms。
 * 改为：分析完只记下「要更新」，统计最多每 800ms 更新一次；列表只在 Decoder 页显示时画（打开它时补画），最多列 DECODER_LIST_MAX 个候选，
 * 卡片的详情（识别依据、依赖、调用位置）点开时才生成
 */
let decoderDirty = false;
let decoderTimer: number | null = null;
const DECODER_LIST_MAX = 200;
function decoderPaneVisible(): boolean {
  const dock = document.getElementById('dock');
  const pane = document.querySelector('.dock-pane[data-pane=decoder]') as HTMLElement | null;
  return !!dock && !!pane && !pane.hidden && dock.dataset.open === 'true';
}
export function scheduleDecoderList(): void {
  decoderDirty = true;
  if (decoderTimer !== null) return;
  decoderTimer = window.setTimeout(() => {
    decoderTimer = null;
    updateDecoderStats();
    if (decoderPaneVisible()) { decoderDirty = false; renderDecoderList(); }
  }, 800);
}
export function watchDecoderPane(): void {
  {
    const dock = document.getElementById('dock');
    // 打开底部面板、切到 Decoder 页：有没画的更新就马上画
    if (dock) new MutationObserver(() => { if (decoderDirty && decoderPaneVisible()) { decoderDirty = false; updateDecoderStats(); renderDecoderList(); } })
      .observe(dock, { attributes: true, subtree: true, attributeFilter: ['data-open', 'data-pane', 'hidden'] });
  }
}
/**
 * 更新统计信息
 */
function updateDecoderStats(): void {
  const analyzed = Array.from(discoveredScripts.values()).filter(s => s.analyzed).length;
  const high = allCandidates.filter(c => c.confidence === 'high').length;
  const totalCalls = allCandidates.reduce((sum, c) => sum + (c.callSitesTotal ?? c.callSites.length), 0);

  decTotalEl.textContent = String(discoveredScripts.size);
  decAnalyzedEl.textContent = String(analyzed);
  decCandidatesEl.textContent = String(allCandidates.length);
  decHighEl.textContent = String(high);
  decCallsEl.textContent = String(totalCalls);
}
/**
 * 渲染候选解码器列表
 */
function renderDecoderList(): void {
  decoderListEl.innerHTML = '';

  if (allCandidates.length === 0) {
    decoderListEl.innerHTML = '<div class="empty-state">未发现候选解码函数</div>';
    return;
  }

  // 按置信度排序
  const sorted = [...allCandidates].sort((a, b) => {
    const order = { high: 3, medium: 2, low: 1 };
    return order[b.confidence] - order[a.confidence];
  });

  for (const cand of sorted.slice(0, DECODER_LIST_MAX)) {
    const card = document.createElement('div');
    card.className = 'decoder-card';

    const header = document.createElement('div');
    header.className = 'decoder-card-header';
    let built = false;
    header.onclick = () => {
      if (!built) { card.appendChild(decoderCardBody(cand)); built = true; }
      card.classList.toggle('open');
    };

    const left = document.createElement('div');
    left.className = 'decoder-card-left';

    const name = document.createElement('span');
    name.className = 'decoder-name';
    name.textContent = cand.name || '(anonymous)';

    const badges = document.createElement('div');
    badges.className = 'decoder-badges';

    const confBadge = document.createElement('span');
    confBadge.className = `decoder-badge ${cand.confidence}`;
    confBadge.textContent = cand.confidence;

    const callBadge = document.createElement('span');
    callBadge.className = 'decoder-badge';
    callBadge.textContent = `${cand.callCount} calls`;
    callBadge.style.background = '#3a3a5a';
    callBadge.style.color = '#a0a0e0';

    badges.appendChild(confBadge);
    badges.appendChild(callBadge);

    left.appendChild(name);
    left.appendChild(badges);

    const toggle = document.createElement('span');
    toggle.className = 'decoder-toggle';
    toggle.textContent = '▶';

    header.appendChild(left);
    header.appendChild(toggle);

    card.appendChild(header);
    decoderListEl.appendChild(card);
  }
  if (sorted.length > DECODER_LIST_MAX) {
    const more = document.createElement('div');
    more.className = 'empty-state';
    more.textContent = '只列出可信度最高的 ' + DECODER_LIST_MAX + ' 个，还有 ' + (sorted.length - DECODER_LIST_MAX) + ' 个候选没有列出';
    decoderListEl.appendChild(more);
  }
}
/** 一张候选卡片的详情（点开时才生成） */
function decoderCardBody(cand: CandidateDecoder): HTMLElement {
    const body = document.createElement('div');
    body.className = 'decoder-card-body';

    // 基本信息
    body.innerHTML += `
      <div class="decoder-info-row"><strong>类型:</strong> ${cand.kind}</div>
      <div class="decoder-info-row"><strong>参数:</strong> ${cand.paramCount} (${cand.paramNames.join(', ')})</div>
      <div class="decoder-info-row"><strong>位置:</strong> ${cand.location.startLine}:${cand.location.startColumn}</div>
    `;

    // 证据
    if (cand.evidence.length > 0) {
      const evSection = document.createElement('div');
      evSection.className = 'decoder-evidence';
      evSection.innerHTML = '<div class="decoder-evidence-title">识别依据:</div>';
      const evList = document.createElement('ul');
      evList.className = 'evidence-list';
      for (const ev of cand.evidence) {
        const li = document.createElement('li');
        li.textContent = ev;
        evList.appendChild(li);
      }
      evSection.appendChild(evList);
      body.appendChild(evSection);
    }

    // 依赖
    if (cand.dependencies.length > 0) {
      const depsSection = document.createElement('div');
      depsSection.className = 'decoder-deps';
      depsSection.innerHTML = '<div class="decoder-evidence-title">依赖:</div>';
      for (const dep of cand.dependencies) {
        const depItem = document.createElement('div');
        depItem.className = 'dep-item';
        depItem.innerHTML = `<code>${dep.name}</code> — ${dep.description}`;
        depsSection.appendChild(depItem);
      }
      body.appendChild(depsSection);
    }

    // 调用位置（最多显示 5 个；分析结果里每个候选也只带前 5 个，总数是 callSitesTotal）
    const callTotal = cand.callSitesTotal ?? cand.callSites.length;
    if (cand.callSites.length > 0) {
      const callsSection = document.createElement('div');
      callsSection.className = 'decoder-calls';
      callsSection.innerHTML = `<div class="decoder-evidence-title">调用位置 (${callTotal}):</div>`;
      const limit = Math.min(5, cand.callSites.length);
      for (let i = 0; i < limit; i++) {
        const site = cand.callSites[i];
        const callItem = document.createElement('div');
        callItem.className = 'call-item';
        callItem.innerHTML = `${site.location.startLine}:${site.location.startColumn} — <code>${site.callText}</code>`;
        callsSection.appendChild(callItem);
      }
      if (callTotal > limit) {
        callsSection.innerHTML += `<div class="call-item" style="color:#606060">... 还有 ${callTotal - limit} 个</div>`;
      }
      body.appendChild(callsSection);
    }
    return body;
}
// ═══════════════════════════════════════════════════════════════════════════
// 断点取得的解码值：Phase 3.2 验证 + Phase 4 位置级替换
// 2026-12-02 用户：「capture这个模块我感觉用不到，能不能不要了」——Capture 页（自动捕获）已去掉。
// 手动断点面板取得的值照常经过验证、预检，按位置替换进右栏；页面传来的值一律视为不可信：只用 textContent 渲染，绝不用 innerHTML
// ═══════════════════════════════════════════════════════════════════════════

// 页面刷新后，刷新前发现的脚本不再是「当前脚本」：这些 scriptId 上的旧记录会被判为 stale-script
export const retiredScriptIds = new Set<string>();
export function currentValidationScripts(): ValidationScript[] {
  const out: ValidationScript[] = [];
  for (const s of discoveredScripts.values()) {
    if (!s.source || retiredScriptIds.has(s.scriptId)) continue;
    out.push({ scriptId: s.scriptId, source: s.source, url: s.url, startLine: s.startLine, startColumn: s.startColumn });
  }
  return out;
}
export function allCaptures(): DecoderCapture[] {
  return session.manualPanel ? session.manualPanel.getCaptures() : [];
}
