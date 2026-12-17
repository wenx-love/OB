import { startDrag } from './drag-shield.js';

/**
 * OB-Recover 面板布局控制
 *
 * 只负责布局：文件栏折叠、编辑器左右/上下/单栏/源码切换、同步滚动、底部抽屉、转换报告过滤、响应式。
 * 不包含业务逻辑；与 panel.ts 仅通过 DOM id / class 解耦，状态同步用 MutationObserver。
 * 布局状态以 data-* 属性写在 DOM 上，具体样式见 panel-layout.css。
 */

/**
 * source（2026-12-04 用户：「编辑器布局加一个源码，跟单栏差不多，不同的是没有原始混淆代码这一栏」）：只显示还原后代码，
 * 上面没有切换两栏的标签。只能在设置里选，自动模式不会选到它
 */
type LayoutMode = 'auto' | 'row' | 'col' | 'tabs' | 'source';
type ResolvedLayout = 'row' | 'col' | 'tabs' | 'source';
type SidebarPref = 'auto' | 'open' | 'closed';
type DockPane = 'runtime' | 'decoder' | 'report' | 'manual' | 'requests' | 'vm' | 'wasm';
/** 2026-12-04 用户：「加一个能停靠在右侧的按钮」。分析面板停在代码区下面（bottom）或右边（right） */
type DockSide = 'bottom' | 'right';
type SizeClass = 'lg' | 'md' | 'sm';
type EditorId = 'original' | 'recovered';

interface LayoutPrefs {
  sidebar: SidebarPref;
  mode: LayoutMode;
  sync: boolean;
  dockOpen: boolean;
  dockPane: DockPane;
  dockHeight: number | null;
  dockSide: DockSide;
  /** 停在右边时的宽度（像素；null 用默认） */
  dockWidth: number | null;
  /** 2026-11-29 用户要求：工具栏可收起 */
  toolbarHidden: boolean;
  /** 手动断点命中后自动解码（设置页，默认开） */
  autoDecode: boolean;
}

const STORAGE_KEY = 'ob_recover_layout_v1';
const DEFAULT_PREFS: LayoutPrefs = {
  sidebar: 'auto',
  mode: 'auto',
  sync: true,
  dockOpen: false,
  dockPane: 'runtime',
  dockHeight: null,
  dockSide: 'bottom',
  dockWidth: null,
  toolbarHidden: false,
  autoDecode: true,
};

const BREAK_LG = 1100; // 面板宽度 >= 此值：大尺寸，文件栏默认展开
const BREAK_MD = 700; // 面板宽度 >= 此值：中等尺寸；更小为小尺寸
const SHORT_H = 500; // 面板高度 < 此值：自动折叠底部抽屉
const NARROW_EDITORS = 560; // 自动模式下，编辑区宽度 < 此值就不再左右并排
const MIN_COL_H = 440; // 自动模式下，上下布局至少需要的编辑区高度，不足则改单栏
const DOCK_MIN_W = 280; // 面板停在右边时的最小宽度
const EDITORS_MIN_W = 240; // 面板停在右边时，代码区至少留这么宽

const MODES: LayoutMode[] = ['auto', 'row', 'col', 'tabs', 'source'];
/** 有页签的。上次停在没有页签的 decoder、vm 时，打开面板回到 runtime */
const DOCK_PANES: DockPane[] = ['runtime', 'report', 'manual', 'requests', 'wasm'];
const MODE_LABEL: Record<LayoutMode, string> = { auto: '自动', row: '左右', col: '上下', tabs: '单栏', source: '源码' };
const LAYOUT_LABEL: Record<ResolvedLayout, string> = { row: '左右', col: '上下', tabs: '单栏', source: '源码' };

function loadPrefs(): LayoutPrefs {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const p = JSON.parse(raw);
      return {
        sidebar: ['auto', 'open', 'closed'].includes(p.sidebar) ? p.sidebar : 'auto',
        mode: MODES.includes(p.mode) ? p.mode : 'auto',
        sync: p.sync !== false,
        dockOpen: p.dockOpen === true,
        dockPane: DOCK_PANES.includes(p.dockPane) ? p.dockPane : 'runtime',
        dockHeight: typeof p.dockHeight === 'number' && p.dockHeight >= 100 ? p.dockHeight : null,
        dockSide: p.dockSide === 'right' ? 'right' : 'bottom',
        dockWidth: typeof p.dockWidth === 'number' && p.dockWidth >= DOCK_MIN_W ? p.dockWidth : null,
        toolbarHidden: p.toolbarHidden === true,
        autoDecode: p.autoDecode !== false,
      };
    }
  } catch {
    /* 存储不可用时使用默认布局 */
  }
  return { ...DEFAULT_PREFS };
}

function savePrefs(p: LayoutPrefs): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(p));
  } catch {
    /* ignore */
  }
}

function clearPrefs(): void {
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {
    /* ignore */
  }
}

function byId<T extends HTMLElement = HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error('layout: missing #' + id);
  return el as T;
}

function shortName(url: string): string {
  const [path, query] = url.split('#')[0].split('?');
  const last = path.split('/').filter(Boolean).pop() || url;
  return query ? last + '?' + query : last;
}

function init(): void {
  const app = byId('app');
  const main = byId('main');
  const sidebar = byId('sidebar');
  const scriptList = byId('script-list');
  const editors = byId('editors');
  const tabsBar = byId('editor-tabs');
  const codePanels = byId('code-panels');
  const panelOriginal = byId('panel-original');
  const panelRecovered = byId('panel-recovered');
  const codeOriginal = byId('code-original');
  const codeRecovered = byId('code-recovered');
  const work = byId('work');
  const dock = byId('dock');
  const dockResize = byId('resize-dock');
  const dockBody = dock.querySelector('.dock-body') as HTMLElement;
  const dockTabs = Array.from(dock.querySelectorAll<HTMLElement>('.dock-tab'));
  const dockPanes = Array.from(dock.querySelectorAll<HTMLElement>('.dock-pane'));
  const edTabs = Array.from(tabsBar.querySelectorAll<HTMLElement>('.ed-tab'));
  const btnSidebar = byId('btn-toggle-sidebar');
  const btnCollapse = byId('btn-collapse-sidebar');
  const modeRadios = Array.from(document.querySelectorAll<HTMLInputElement>('input[name="layout-mode"]'));
  const btnSync = byId('btn-sync-scroll');
  const btnReset = byId('btn-reset-layout');
  const btnDock = byId('btn-dock-toggle');
  const btnDockSide = byId('btn-dock-side');
  const btnDetails = byId('btn-rt-details');

  let prefs = loadPrefs();
  let sizeClass: SizeClass = 'lg';
  let isShort = false;
  let dockOpen = prefs.dockOpen || prefs.dockSide === 'right';
  let smSidebarOpen = false; // 小尺寸下文件栏是覆盖层，只在当次会话生效
  let activeEditor: EditorId = 'original';

  // ── 文件栏 ──
  const sidebarVisible = (): boolean => {
    if (sizeClass === 'sm') return smSidebarOpen;
    if (prefs.sidebar === 'open') return true;
    if (prefs.sidebar === 'closed') return false;
    return sizeClass === 'lg';
  };

  const renderSidebar = (): void => {
    const v = sidebarVisible();
    app.dataset.sidebar = v ? 'open' : 'closed';
    btnSidebar.setAttribute('aria-pressed', String(v));
    btnSidebar.title = v ? '折叠「文件」列表' : '展开「文件」列表';
  };

  const toggleSidebar = (): void => {
    if (sizeClass === 'sm') {
      smSidebarOpen = !smSidebarOpen;
    } else {
      prefs.sidebar = sidebarVisible() ? 'closed' : 'open';
      savePrefs(prefs);
    }
    renderSidebar();
  };

  // ── 编辑器布局 ──
  const resolveLayout = (): ResolvedLayout => {
    if (prefs.mode !== 'auto') return prefs.mode;
    const w = editors.clientWidth;
    if (w === 0 || w >= NARROW_EDITORS) return 'row';
    const h = editors.clientHeight + (tabsBar.hidden ? 0 : tabsBar.offsetHeight);
    return h >= MIN_COL_H ? 'col' : 'tabs';
  };

  /** 只显示一栏（单栏、源码）：另一栏看不见，两栏之间不同步滚动 */
  const onePane = (): boolean => codePanels.dataset.layout === 'tabs' || codePanels.dataset.layout === 'source';

  const renderEditors = (): void => {
    const layout = resolveLayout();
    // 源码布局只有还原后代码这一栏；之后换到单栏时也接着显示它
    if (layout === 'source') activeEditor = 'recovered';
    if (codePanels.dataset.layout !== layout) {
      codePanels.dataset.layout = layout;
      // 清掉拖拽分隔条留下的内联 flex，避免左右布局的像素值污染上下布局
      panelOriginal.style.flex = '';
      panelRecovered.style.flex = '';
    }
    tabsBar.hidden = layout !== 'tabs';
    codePanels.dataset.active = activeEditor;
    edTabs.forEach((b) => b.classList.toggle('active', b.dataset.target === activeEditor));
    for (const r of modeRadios) r.checked = r.value === prefs.mode;
    const autoLabel = modeRadios.find((r) => r.value === 'auto')?.parentElement;
    if (autoLabel) autoLabel.title = '自动：当前' + LAYOUT_LABEL[layout] + '（' + MODE_LABEL[prefs.mode] + '）';
  };

  // ── 底部抽屉 ──
  const renderDock = (): void => {
    dock.dataset.open = String(dockOpen);
    dock.dataset.pane = prefs.dockPane;
    dockTabs.forEach((t) => {
      const on = dockOpen && t.dataset.pane === prefs.dockPane;
      t.classList.toggle('active', on);
      t.setAttribute('aria-selected', String(on));
    });
    dockPanes.forEach((p) => {
      p.hidden = p.dataset.pane !== prefs.dockPane;
    });
    btnDock.textContent = dockOpen ? '▾' : '▴';
    btnDock.title = dockOpen ? '折叠面板' : '展开面板';
    btnDetails.classList.toggle('active', dockOpen && prefs.dockPane === 'runtime');
    const right = prefs.dockSide === 'right';
    work.dataset.dockSide = prefs.dockSide;
    btnDockSide.title = right ? '停靠在底部' : '停靠在右侧';
    btnDockSide.setAttribute('aria-label', btnDockSide.title);
    dockResize.title = right ? '拖动调整面板宽度' : '拖动调整面板高度（可选）';
    // 直接设在抽屉主体的 height 上：--dock-h 是会继承的自定义属性，改它会让抽屉里所有元素（运行日志、转换报告）重算样式。
    // 停在右边时高度跟着代码区，宽度用记下的值
    dockBody.style.height = !right && prefs.dockHeight ? prefs.dockHeight + 'px' : '';
    dock.style.width = right && prefs.dockWidth ? prefs.dockWidth + 'px' : '';
  };

  const activateDock = (pane: DockPane): void => {
    // 停在右边时面板一直展开（收起后右边只剩一条标签栏、下面空着）：再点当前的标签不收起
    if (dockOpen && prefs.dockPane === pane && prefs.dockSide !== 'right') {
      dockOpen = false;
    } else {
      prefs.dockPane = pane;
      dockOpen = true;
    }
    prefs.dockOpen = dockOpen;
    savePrefs(prefs);
    renderDock();
  };

  // ── 响应式 ──
  let measured = false;
  const measure = (): void => {
    const w = app.clientWidth;
    const h = app.clientHeight;
    if (w === 0 || h === 0) return;
    const next: SizeClass = w >= BREAK_LG ? 'lg' : w >= BREAK_MD ? 'md' : 'sm';
    const short = h < SHORT_H;
    // 尺寸档位与「高度不足」都没变时不写 DOM：拖动分隔条 / 抽屉会让观察器每帧回调，
    // 每次都改 #app 的 data-* 会让整个面板（含两张大表格）重算样式
    // 编辑区的左右 / 上下 / 标签页取决于编辑区自身尺寸（拖侧栏、抽屉也会改变），这一项变化时也要重绘
    if (measured && next === sizeClass && short === isShort && resolveLayout() === codePanels.dataset.layout) return;
    measured = true;
    const becameShort = short && !isShort;
    sizeClass = next;
    isShort = short;
    app.dataset.size = next;
    app.dataset.short = String(short);
    if (becameShort && dockOpen && prefs.dockSide !== 'right') {
      // 高度不足：自动折叠分析抽屉（不写入偏好，窗口变高后用户可再展开）
      dockOpen = false;
      renderDock();
    }
    renderSidebar();
    renderEditors();
  };

  // ── 同步滚动（2026-11-29 用户要求：两栏速度一样） ──
  // 一栏滚动多少像素，另一栏就滚动多少像素，两栏之间的相对位置（例如断点跳转、或用户手动对好的位置）保持不变。
  // 不按代码位置逐行对齐：右栏展开、内联后同一段代码占的行数和左栏不同，逐行对齐会让一栏快、一栏慢。
  // 也不按滚动比例对齐：两栏总行数不同，按比例会把用户已对好的位置拉偏。
  const lastTop = new Map<HTMLElement, number>();
  // 写入滚动位置时对齐到设备像素：带小数的滚动位置会让浏览器无法直接平移已绘制的文字，每帧重绘两栏（实测帧间隔 p50 从 6ms 变成 61ms）。
  // 累加仍按不取整的目标位置（wantTop），所以不会因取整慢慢偏开
  const snapPx = (v: number): number => { const d = window.devicePixelRatio || 1; return Math.round(v * d) / d; };
  // 同步写入的目标位置（不取整）：浏览器会把 scrollTop 对齐到设备像素，每次按实际值累加会让两栏慢慢偏开
  const wantTop = new Map<HTMLElement, number>();
  // 同步写入对方栏后，对方栏会在下一帧触发一次滚动事件。
  // 这次「回声」若再写回本栏，会打断本栏正在进行的滚动（例如搜索跳转），所以识别出来跳过。
  // 不用「写入后锁一帧」的办法：锁住期间本栏的滚动距离会被丢掉，两栏就不再一样快。
  const echo = new Map<HTMLElement, number>();
  const linkScroll = (src: HTMLElement, dst: HTMLElement): void => {
    src.addEventListener(
      'scroll',
      () => {
        const prev = lastTop.get(src) ?? src.scrollTop;
        lastTop.set(src, src.scrollTop);
        const expected = echo.get(src);
        if (expected !== undefined) {
          echo.delete(src);
          if (Math.abs(src.scrollTop - expected) <= 2) return;
        }
        // 本栏是自己动的（滚轮、拖滚动条、搜索或断点跳转）：之后再被同步写入时，从它的实际位置开始累加
        wantTop.delete(src);
        // syncHold：面板正在把两栏分别跳到各自的目标行（例如断点位置），这时不互相带动
        if (!prefs.sync || onePane() || codePanels.dataset.syncHold === '1') return;
        const delta = src.scrollTop - prev;
        if (delta === 0) return;
        const max = Math.max(0, dst.scrollHeight - dst.clientHeight);
        const want = Math.min(max, Math.max(0, (wantTop.get(dst) ?? dst.scrollTop) + delta));
        const before = dst.scrollTop;
        dst.scrollTop = snapPx(want);
        wantTop.set(dst, want);
        lastTop.set(dst, dst.scrollTop);
        // 对方栏已经到头、没有真的移动时不会有滚动事件，也就不记回声
        if (dst.scrollTop !== before) echo.set(dst, dst.scrollTop);
      },
      { passive: true },
    );
  };
  linkScroll(codeOriginal, codeRecovered);
  linkScroll(codeRecovered, codeOriginal);

  // ── 同步开启时由面板接管滚轮（2026-11-29 用户反馈：两边响应速度不同） ──
  // 浏览器原生的滚轮滚动在合成线程上进行：鼠标下的那一栏立刻开始平滑滚动，另一栏要等主线程收到 scroll 事件
  // （同时在重绘近万行）才跟上，总是慢一到几帧、一顿一顿地追。这里改为在同一帧里给两栏写入同样的位移，
  // 两栏同时起步、同时停下。拖滚动条、键盘翻页仍走上面的 scroll 事件同步。
  let wheelPending = 0;
  let wheelRaf = 0;
  let wheelLast = 0;
  const wheelStep = (now: number): void => {
    wheelRaf = 0;
    if (!prefs.sync || onePane()) { wheelPending = 0; return; }
    // 指数缓动：约 120ms 走完一次滚轮的距离（与浏览器原生平滑滚动的手感接近），按帧间隔换算，掉帧时不会变慢
    const dt = Math.min(64, wheelLast ? now - wheelLast : 16.7);
    wheelLast = now;
    const k = 1 - Math.pow(0.68, dt / 16.7);
    let step = wheelPending * k;
    if (Math.abs(wheelPending) <= 1 || Math.abs(step) < 0.5) step = wheelPending;
    wheelPending -= step;
    moveBoth(step);
    if (wheelPending !== 0) wheelRaf = requestAnimationFrame(wheelStep);
    else wheelLast = 0;
  };
  /** 给两栏写入同样的位移（同一帧） */
  const moveBoth = (step: number): void => {
    for (const pane of [codeOriginal, codeRecovered]) {
      const max = Math.max(0, pane.scrollHeight - pane.clientHeight);
      const want = Math.min(max, Math.max(0, (wantTop.get(pane) ?? pane.scrollTop) + step));
      const before = pane.scrollTop;
      pane.scrollTop = snapPx(want);
      wantTop.set(pane, want);
      lastTop.set(pane, pane.scrollTop);
      // 两栏都是这里写的：随后的 scroll 事件是回声，不再互相带动
      if (pane.scrollTop !== before) echo.set(pane, pane.scrollTop);
    }
  };
  // 2026-11-29 用户反馈「慢慢滚时要先滚一小段代码才开始动」：以前滚动开始时关掉两栏的指针命中、停下 120ms 后再打开，
  // 每切换一次浏览器都要遍历两栏近 19 万个元素；慢慢滚时每一格都是一次新的开始，每格开头都先卡这一下，
  // 滚动刚停时的第一次点击也会落空。行号格子不再吸附之后命中测试已经不贵，这个开关去掉了。
  const panes = [codeOriginal, codeRecovered];
  const onWheel = (e: WheelEvent): void => {
    if (!prefs.sync || e.ctrlKey || onePane() || codePanels.dataset.syncHold === '1') return;
    // 横向滚动（Shift+滚轮、触控板横扫）交给浏览器：两栏只同步纵向位置
    if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
    // 只接管落在代码区上的滚轮
    const t = e.target as Element | null;
    if (!t || !panes.some((p) => p.contains(t))) return;
    const unit = e.deltaMode === 1 ? 20 : e.deltaMode === 2 ? codeOriginal.clientHeight : 1;
    e.preventDefault();
    const delta = e.deltaY * unit;
    // 小幅滚动（高精度滚轮、慢慢拨、触控板：一次不到 50px）跟手：在事件里两栏立刻移动完整距离，不做缓动。
    // 用户反馈：以前每一点都摊到约 120ms 里慢慢走，慢慢滚时手停了代码还在追，看起来跟不上；滚快时位移大，看不出来
    if (Math.abs(delta) < 50 && !wheelRaf) {
      moveBoth(delta);
      return;
    }
    // 普通滚轮一格（约 100px）保留平滑；新一轮的第一步在事件里直接走，不等下一帧
    wheelPending += delta;
    if (!wheelRaf) wheelStep(performance.now());
  };
  codePanels.addEventListener('wheel', onWheel, { passive: false });

  const renderSync = (): void => {
    btnSync.classList.toggle('active', prefs.sync);
    btnSync.setAttribute('aria-pressed', String(prefs.sync));
    btnSync.title = prefs.sync ? '同步滚动：开' : '同步滚动：关';
  };

  // ── 按钮事件 ──
  btnSidebar.addEventListener('click', toggleSidebar);
  btnCollapse.addEventListener('click', toggleSidebar);

  scriptList.addEventListener('click', () => {
    // 小尺寸下文件栏是覆盖层，选中文件后自动收起
    if (sizeClass === 'sm' && smSidebarOpen) {
      smSidebarOpen = false;
      renderSidebar();
    }
  });

  // 小尺寸下点遮罩关闭文件栏
  app.addEventListener('click', (e) => {
    if (e.target === app && sizeClass === 'sm' && smSidebarOpen) {
      smSidebarOpen = false;
      renderSidebar();
    }
  });

  for (const r of modeRadios) {
    r.addEventListener('change', () => {
      if (!r.checked || !MODES.includes(r.value as LayoutMode)) return;
      prefs.mode = r.value as LayoutMode;
      savePrefs(prefs);
      renderEditors();
    });
  }

  // ── 设置页（占满整个插件）：布局、命中后自动解码、恢复默认布局 ──
  const settings = byId('settings');
  const autoDecode = byId<HTMLInputElement>('man-auto');
  autoDecode.checked = prefs.autoDecode;
  autoDecode.addEventListener('change', () => { prefs.autoDecode = autoDecode.checked; savePrefs(prefs); });
  const openSettings = (): void => { settings.hidden = false; byId('btn-settings-close').focus(); };
  const closeSettings = (): void => { settings.hidden = true; };
  byId('btn-settings').addEventListener('click', openSettings);
  byId('btn-settings-close').addEventListener('click', closeSettings);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !settings.hidden) { e.preventDefault(); e.stopPropagation(); closeSettings(); }
  }, true);

  // ── 工具栏收起 / 展开：收起后顶端中间露出一小截箭头，鼠标靠近时滑下来（CSS），点击展开 ──
  const peekZone = byId('toolbar-peek-zone');
  const renderToolbar = (): void => {
    app.dataset.toolbar = prefs.toolbarHidden ? 'hidden' : 'shown';
    peekZone.hidden = !prefs.toolbarHidden;
  };
  byId('btn-toolbar-collapse').addEventListener('click', () => { prefs.toolbarHidden = true; savePrefs(prefs); renderToolbar(); });
  byId('btn-toolbar-expand').addEventListener('click', () => { prefs.toolbarHidden = false; savePrefs(prefs); renderToolbar(); });
  renderToolbar();

  // 2026-11-29 用户反馈：搜索时忘了开同步，点了「同步」再按回车，另一栏没跳。原因是点按钮把焦点从搜索框拿走了，
  // 回车变成再按一次「同步」（又关掉了）。按下时不抢焦点：焦点留在搜索框，回车仍是下一个匹配
  btnSync.addEventListener('mousedown', (e) => e.preventDefault());
  btnSync.addEventListener('click', () => {
    prefs.sync = !prefs.sync;
    savePrefs(prefs);
    renderSync();
    // 2026-11-29 用户：搜索时点了同步，两栏都要到搜索的地方（另一栏跳到解码后对应的位置）
    if (prefs.sync) requestAnimationFrame(() => (globalThis as any).__obAlignToSearch?.());
  });

  edTabs.forEach((b) =>
    b.addEventListener('click', () => {
      const next: EditorId = b.dataset.target === 'recovered' ? 'recovered' : 'original';
      // 2026-11-29 用户改进 3：单栏时开着同步，切过去的那一栏显示同一段代码（按原文位置对齐，与切换前那一栏顶上的代码同高）
      const from = activeEditor === 'original' ? codeOriginal : codeRecovered;
      const to = next === 'original' ? codeOriginal : codeRecovered;
      const anchor = next !== activeEditor && prefs.sync && codePanels.dataset.layout === 'tabs' ? (globalThis as any).__obPaneAnchor?.(from) : null;
      activeEditor = next;
      renderEditors();
      if (anchor) requestAnimationFrame(() => (globalThis as any).__obPaneAlign?.(to, anchor));
    }),
  );

  dockTabs.forEach((t) => t.addEventListener('click', () => activateDock(t.dataset.pane as DockPane)));
  btnDock.addEventListener('click', () => {
    if (prefs.dockSide === 'right') return; // 停在右边时不收起（按钮也隐藏了）
    dockOpen = !dockOpen;
    prefs.dockOpen = dockOpen;
    savePrefs(prefs);
    renderDock();
  });
  btnDetails.addEventListener('click', () => activateDock('runtime'));
  // 停靠在右侧 / 底部：换到右边时面板展开（右边没有收起的样子）
  btnDockSide.addEventListener('click', () => {
    prefs.dockSide = prefs.dockSide === 'right' ? 'bottom' : 'right';
    if (prefs.dockSide === 'right') { dockOpen = true; prefs.dockOpen = true; }
    savePrefs(prefs);
    renderDock();
    measure();
  });

  btnReset.addEventListener('click', () => {
    prefs = { ...DEFAULT_PREFS };
    clearPrefs();
    smSidebarOpen = false;
    dockOpen = false;
    activeEditor = 'original';
    sidebar.style.width = '';
    dock.style.width = '';
    panelOriginal.style.flex = '';
    panelRecovered.style.flex = '';
    // 报告的搜索框与范围也恢复默认；筛选在 panel.ts 里，改值后发 change 让它重算
    byId<HTMLInputElement>('report-filter').value = '';
    const scopeSel = byId<HTMLSelectElement>('report-scope');
    scopeSel.value = 'all';
    scopeSel.dispatchEvent(new Event('change'));
    renderDock();
    renderSync();
    // 偏好已重置：尺寸档位没变时 measure() 不再重绘，这里直接按新偏好重绘侧栏与编辑区
    renderSidebar();
    renderEditors();
    renderToolbar();
    autoDecode.checked = prefs.autoDecode;
    measure();
  });

  // 抽屉高度拖拽（可选功能：默认高度已够用）
  dockResize.addEventListener('mousedown', (e: MouseEvent) => {
    e.preventDefault();
    if (prefs.dockSide === 'right') {
      // 停在右边：拖左边缘改宽度
      const startX = e.clientX;
      const startW = dock.getBoundingClientRect().width;
      dockResize.classList.add('dragging');
      const maxW = Math.max(DOCK_MIN_W, work.clientWidth - EDITORS_MIN_W);
      const widthAt = (ev: MouseEvent): number => Math.round(Math.max(DOCK_MIN_W, Math.min(maxW, startW + (startX - ev.clientX))));
      startDrag(e, {
        cursor: 'col-resize',
        axis: 'x',
        guideAt: (ev) => startX - (widthAt(ev) - startW),
        commit: (ev) => {
          const w = widthAt(ev);
          prefs.dockWidth = w;
          dock.style.width = w + 'px';
        },
        onEnd: () => {
          dockResize.classList.remove('dragging');
          savePrefs(prefs);
        },
      });
      return;
    }
    const startY = e.clientY;
    const startH = dockBody.getBoundingClientRect().height;
    dockResize.classList.add('dragging');
    const maxH = Math.max(120, main.clientHeight - 220);
    const heightAt = (ev: MouseEvent): number => Math.round(Math.max(100, Math.min(maxH, startH + (startY - ev.clientY))));
    // 拖动时只移动参考线，松手时才改高度（见 drag-shield.ts）
    startDrag(e, {
      cursor: 'row-resize',
      axis: 'y',
      guideAt: (ev) => startY - (heightAt(ev) - startH),
      commit: (ev) => {
        const h = heightAt(ev);
        prefs.dockHeight = h;
        dockBody.style.height = h + 'px';
      },
      onEnd: () => {
        dockResize.classList.remove('dragging');
        savePrefs(prefs);
      },
    });
  });

  // ── 转换报告：搜索与范围筛选已移到 panel.ts（2026-11-30：报告只渲染看得见的行，筛选按数据做，不再逐行改 DOM） ──

  // ── 与 panel.ts 状态同步（只读观察，不修改它的数据） ──
  const mirrorText = (srcId: string, apply: (text: string) => void): void => {
    const src = document.getElementById(srcId);
    if (!src) return;
    const run = (): void => apply((src.textContent ?? '').trim());
    new MutationObserver(run).observe(src, { childList: true, characterData: true, subtree: true });
    run();
  };

  const tbCount = byId('tb-count');
  const badgeReport = byId('dock-rep-badge');
  const badgeDecoder = byId('dock-dec-badge');

  mirrorText('transform-count', (t) => {
    const has = t !== '' && t !== '0';
    badgeReport.textContent = has ? t : '';
    tbCount.innerHTML = '<b>' + t.replace(/[^0-9]/g, '') + '</b><span class="lbl"> 处转换</span>';
    tbCount.hidden = !has;
  });
  mirrorText('dec-candidates', (t) => {
    badgeDecoder.textContent = t !== '' && t !== '0' ? t : '';
  });
  const manTab = dockTabs.find((t) => t.dataset.pane === 'manual');
  mirrorText('man-state', (t) => {
    manTab?.classList.toggle('live', t === '已暂停');
  });
  // 单栏模式下还原完成后自动切到还原代码
  mirrorText('stats-recovered', (t) => {
    // 正在原始代码里搜索时不切走（2026-11-29 用户反馈：搜索框和高亮不见了）
    if (t.includes('次转换') && codePanels.dataset.layout === 'tabs' && !panelOriginal.classList.contains('searching')) {
      activeEditor = 'recovered';
      renderEditors();
    }
  });

  // 状态文字被截断时，悬停可看完整内容
  mirrorText('status', (t) => {
    byId('status').title = t;
  });

  // 工具栏显示当前选中的文件
  const tbFile = byId('tb-file');
  const tbFileFull = byId('tb-file-full');
  const updateFile = (): void => {
    const li = scriptList.querySelector('li.active') as HTMLElement | null;
    const full = li?.title ?? '';
    tbFile.textContent = full ? shortName(full) : '';
    tbFile.title = full ? '点击查看完整文件名' : '';
    tbFile.dataset.full = full;
    tbFileFull.hidden = true;
  };
  tbFile.addEventListener('click', (e) => {
    e.stopPropagation();
    const full = tbFile.dataset.full || '';
    if (!full || !tbFileFull.hidden) { tbFileFull.hidden = true; return; }
    tbFileFull.textContent = full;
    const r = tbFile.getBoundingClientRect();
    tbFileFull.style.left = Math.max(8, Math.min(r.left, window.innerWidth - 420)) + 'px';
    tbFileFull.style.top = r.bottom + 6 + 'px';
    tbFileFull.hidden = false;
  });
  tbFileFull.addEventListener('click', (e) => e.stopPropagation());
  document.addEventListener('click', () => { tbFileFull.hidden = true; });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') tbFileFull.hidden = true; });
  new MutationObserver(updateFile).observe(scriptList, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: ['class'],
  });

  // ── 初始化 ──
  renderSync();
  renderDock();
  measure();
  const ro = new ResizeObserver(() => measure());
  ro.observe(app);
  ro.observe(editors);
}

try {
  init();
} catch (err) {
  // 布局增强失败不能影响面板的业务功能
  console.error('[OB-Recover] layout init failed:', err);
}
