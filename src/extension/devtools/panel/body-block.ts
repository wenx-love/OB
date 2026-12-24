/**
 * 返回内容、明文这类大段文字的显示
 */
import { jsonpParts } from '../../../core/request-secrets.js';
import { formatRespBox } from './dom.js';

// ── 返回内容的显示 ──
/**
 * 2026-12-05 用户：「返回内容这里在设置里加一个格式化按钮默认格式化，而且默认用省略号，显示不下的就不显示，就不要滚动条了；
 * 如果是加密的就直接用省略号不要滚动条了」。
 *   - 设置 →「请求」→「返回内容格式化」（默认勾选）：是 JSON 时按缩进排好再显示，内容不变；取消勾选按原样显示；
 *   - 收起时（默认）最多显示几行，每行显示不下的截成省略号（样式做的），后面还有的用一行「…」表示；没有滚动条；
 *   - 整段是密文或编码（Base64、十六进制）的只显示一行，显示不下的截成省略号；
 *   - 点一下展开全部，再点收起。选中文字时的那一下不算。
 * 同一天用户试用后：「点省略号可以展开，我觉得可以在固定的框内展开，用滚动条滚动就行了，不要滚动外面的滚动条，这样太长了」。
 *   - 展开后内容在固定高度的框里（样式 .req-body-text.open 的 max-height），用框自己的滚动条看；滚到头不带着外面的面板一起滚；
 *   - 收起时仍然没有滚动条。点在滚动条上不算点击内容（不收起）。
 */
export const FORMAT_RESP_KEY = 'ob_recover_format_response';
function formatResponseOn(): boolean { return formatRespBox ? formatRespBox.checked : localStorage.getItem(FORMAT_RESP_KEY) !== '0'; }
/** 页面上的返回内容块：改了设置就地重画，不用重新读取、重新解密 */
export const bodyBlocks = new Set<{ el: HTMLElement; render: () => void }>();
/** 收起时最多显示的行数（解出的明文多给几行） */
const BODY_LINES = 12;
const BODY_LINES_PLAIN = 20;
/** 收起时每行最多放进页面的字符数（再长也显示不下）；展开后最多显示的字符数 */
const BODY_LINE_CHARS = 2000;
const BODY_OPEN_MAX = 200_000;
export function bodyBlock(text: string, o: { plain?: boolean; encoded?: boolean } = {}): HTMLElement {
  const pre = document.createElement('pre');
  pre.className = 'req-body-text' + (o.plain ? ' plain' : '');
  let open = false;
  /** 排好的文本只算一次（返回内容可能有几 MB，展开、收起、改设置时不重新解析）；null：不是 JSON */
  let pretty: string | null | undefined;
  const render = (): void => {
    let shown = text;
    if (!o.encoded && formatResponseOn()) {
      if (pretty === undefined) {
        pretty = null;
        const s = text.trim();
        if (s.startsWith('{') || s.startsWith('[')) { try { pretty = JSON.stringify(JSON.parse(s), null, 2); } catch { /* 不是 JSON：按原样显示 */ } }
        else {
          // 2026-12-07 用户：JSONP（cb({...});）勾选了格式化也没排。回调的参数是 JSON 时排参数，开头、结尾原样留着
          const jp = jsonpParts(s);
          if (jp) pretty = jp.head.trimEnd() + JSON.stringify(jp.value, null, 2) + jp.tail.trimStart();
        }
      }
      if (pretty !== null) shown = pretty;
    }
    pre.classList.toggle('open', open);
    // 展开、收起、改设置后都从头看起
    pre.scrollTop = 0;
    if (open) {
      pre.textContent = shown.length > BODY_OPEN_MAX ? shown.slice(0, BODY_OPEN_MAX) + '\n…（其余 ' + (shown.length - BODY_OPEN_MAX) + ' 个字符没有显示）' : shown;
      pre.title = '在框里滚动查看全部；点一下内容收起';
      return;
    }
    const max = o.encoded ? 1 : o.plain ? BODY_LINES_PLAIN : BODY_LINES;
    // 只取要显示的那几行（返回内容可能有几 MB，不整段切开）
    const head: string[] = [];
    let at = 0;
    let more = false;
    while (head.length < max) {
      const nl = shown.indexOf('\n', at);
      const line = nl < 0 ? shown.slice(at, at + BODY_LINE_CHARS + 1) : shown.slice(at, Math.min(nl, at + BODY_LINE_CHARS + 1));
      head.push(line.length > BODY_LINE_CHARS ? line.slice(0, BODY_LINE_CHARS) + '…' : line);
      if (nl < 0) { at = shown.length; break; }
      at = nl + 1;
    }
    if (at < shown.length) more = true;
    pre.textContent = head.join('\n') + (more ? (o.encoded ? ' …' : '\n…') : '');
    pre.title = '显示不下的用省略号表示，点一下展开全部（共 ' + shown.length + ' 个字符）';
  };
  pre.addEventListener('click', (e) => {
    // 点在展开后的滚动条上：是在滚动，不是点内容
    if (e.target === pre && (e.offsetX >= pre.clientWidth || e.offsetY >= pre.clientHeight)) return;
    // 拖动选中文字（要复制）时的那一下不算
    const sel = window.getSelection();
    if (sel && !sel.isCollapsed && pre.contains(sel.anchorNode)) return;
    open = !open;
    render();
  });
  render();
  bodyBlocks.add({ el: pre, render });
  // 早先的请求详情已经换掉了：不留着它们的内容
  if (bodyBlocks.size > 8) for (const b of [...bodyBlocks]) if (!b.el.isConnected && b.el !== pre) bodyBlocks.delete(b);
  return pre;
}
