/**
 * 面板下方的日志和状态文字
 */
import { rtLogEl, statusEl } from './dom.js';
import { esc } from './text.js';

export function setStatus(text: string): void {
  // 2026-11-29 用户要求：工具栏状态前面不要对号
  statusEl.textContent = text.replace(/^✅\s*/, '');
}
export function rtLog(level: 'info' | 'warn' | 'error' | 'paused' | 'event', message: string): void {
  const now = new Date();
  const time = `${String(now.getHours()).padStart(2, '0')}:` +
               `${String(now.getMinutes()).padStart(2, '0')}:` +
               `${String(now.getSeconds()).padStart(2, '0')}`;

  const entry = document.createElement('div');
  entry.className = `rt-log-entry ${level}`;
  entry.innerHTML =
    `<span class="rt-time">${time}</span>` +
    `<span class="rt-msg">${esc(message)}</span>`;

  rtLogEl.appendChild(entry);

  // 保留最多 300 条
  while (rtLogEl.children.length > 300) {
    rtLogEl.removeChild(rtLogEl.firstChild!);
  }

  // 滚动到底部
  rtLogEl.scrollTop = rtLogEl.scrollHeight;
}
