/**
 * 拖动分隔条 / 抽屉（2026-11-29，用户反馈拖动不流畅，要求测快速拖动）。
 *
 * 实测（真实归档，两栏各约 9 千行）：实时改尺寸时，每次鼠标移动 60–190ms。开销来自三处：
 *   1. 光标扫过大表格时的命中测试与 :hover 样式重算；
 *   2. 改 body 的 user-select（继承属性）引发整页约 19 万个元素的样式重算（拖动开始、结束各一次）；
 *   3. 代码栏尺寸变化后，整张大表格重新排版与绘制前处理（滚到文件中间时更重）。
 * 做法：拖动期间盖一层透明遮罩（解决 1，也挡住了文字选择，不再改 user-select，解决 2）；
 * 拖动时只移动一条参考线，松手时才真正改尺寸（解决 3：整个拖动过程只排版一次）。
 */
export interface DragOptions {
  cursor: 'col-resize' | 'row-resize';
  /** 参考线方向：x 为竖线（左右拖），y 为横线（上下拖） */
  axis: 'x' | 'y';
  /** 鼠标在 ev 处时参考线应在的视口坐标（调用方负责按最小 / 最大尺寸夹住） */
  guideAt: (ev: MouseEvent) => number;
  /** 松手时按最后一次鼠标位置真正改尺寸 */
  commit: (ev: MouseEvent) => void;
  onEnd?: () => void;
}

export function startDrag(start: MouseEvent, opts: DragOptions): void {
  const shield = document.createElement('div');
  shield.className = 'drag-shield';
  shield.style.cursor = opts.cursor;
  const guide = document.createElement('div');
  guide.className = 'drag-guide ' + (opts.axis === 'x' ? 'drag-guide-x' : 'drag-guide-y');
  shield.appendChild(guide);
  document.body.appendChild(shield);
  let last: MouseEvent = start;
  let frame = 0;
  const place = (): void => {
    frame = 0;
    const p = Math.round(opts.guideAt(last));
    guide.style.transform = opts.axis === 'x' ? `translateX(${p}px)` : `translateY(${p}px)`;
  };
  place();
  const move = (ev: MouseEvent): void => {
    last = ev;
    if (!frame) frame = requestAnimationFrame(place);
  };
  const up = (ev: MouseEvent): void => {
    last = ev;
    if (frame) { cancelAnimationFrame(frame); frame = 0; }
    document.removeEventListener('mousemove', move);
    document.removeEventListener('mouseup', up);
    shield.remove();
    opts.commit(last);
    opts.onEnd?.();
  };
  document.addEventListener('mousemove', move);
  document.addEventListener('mouseup', up);
}
