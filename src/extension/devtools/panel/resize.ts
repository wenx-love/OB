/**
 * 拖动调节区域大小
 */
import { startDrag } from '../drag-shield.js';

// ── 拖拽调节区域大小 ──
export function setupResize(
  handle: HTMLElement,
  getTarget: () => HTMLElement,
  direction: 'width' | 'flex',
  min: number,
  max: number,
  siblingEl?: HTMLElement,
): void {
  let startX = 0;
  let startSize = 0;
  let siblingStartSize = 0;

  handle.addEventListener('mousedown', (e: MouseEvent) => {
    e.preventDefault();
    // 两栏上下排列时（编辑区 data-layout=col）分隔条横放，按纵向拖动改两栏高度
    const vert = !!siblingEl && handle.parentElement?.dataset.layout === 'col';
    const pos = (ev: MouseEvent): number => (vert ? ev.clientY : ev.clientX);
    const lo = vert ? 90 : min;
    startX = pos(e);
    const target = getTarget();
    startSize = vert ? target.getBoundingClientRect().height : target.getBoundingClientRect().width;
    if (siblingEl) siblingStartSize = vert ? siblingEl.getBoundingClientRect().height : siblingEl.getBoundingClientRect().width;
    handle.classList.add('dragging');

    const total = startSize + siblingStartSize;
    // 两栏模式下另一栏也至少保留最小尺寸
    const sizeAt = (ev: MouseEvent): number => {
      const upper = siblingEl ? Math.min(max, total - lo) : max;
      return Math.max(lo, Math.min(upper, startSize + (pos(ev) - startX)));
    };
    // 拖动时只移动参考线，松手时才改尺寸（见 drag-shield.ts）
    startDrag(e, {
      cursor: vert ? 'row-resize' : 'col-resize',
      axis: vert ? 'y' : 'x',
      guideAt: (ev) => startX + (sizeAt(ev) - startSize),
      commit: (ev) => {
        const newSize = sizeAt(ev);
        if (direction === 'width') {
          target.style.width = newSize + 'px';
        } else if (siblingEl) {
          // 按比例记住两栏的分配（flex-grow 取像素值、基准 0）：文件栏收起/展开、窗口变宽变窄时两栏按同一比例伸缩，
          // 不会在右边留出空白（2026-11-30 用户：文件栏收起后最右边出现空白，原来是两栏固定像素宽）
          target.style.flex = `${newSize} 1 0px`;
          siblingEl.style.flex = `${total - newSize} 1 0px`;
        }
      },
      onEnd: () => handle.classList.remove('dragging'),
    });
  });
}
