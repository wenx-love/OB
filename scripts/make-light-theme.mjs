// 把面板的深色样式换成白底（2026-11-28，用户要求）。一次性转换脚本，按 CSS 属性的角色换算颜色：
//   背景 / 边框 / 阴影里的中性灰：亮度反转后压到浅色区（深灰底 → 近白），带色调的深色底 → 同色调的浅色底；
//   文字颜色：中性浅灰 → 深灰（亮度反转），彩色 → 保留色相、压暗到与白底对比度 ≥ 4.5；
//   同一条规则里有彩色背景（例如蓝色按钮）时，文字颜色保持不变（白字仍在彩色底上）。
// 用法：node scripts/make-light-theme.mjs <css 文件>…（原地改写）
import { readFileSync, writeFileSync } from 'node:fs';

const hex2rgb = (h) => {
  const s = h.length === 3 ? h.split('').map((c) => c + c).join('') : h.slice(0, 6);
  return [0, 2, 4].map((i) => parseInt(s.slice(i, i + 2), 16) / 255);
};
const lin = (c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const lum = (rgb) => 0.2126 * lin(rgb[0]) + 0.7152 * lin(rgb[1]) + 0.0722 * lin(rgb[2]);
const contrastWhite = (rgb) => 1.05 / (lum(rgb) + 0.05);
function rgb2hsl([r, g, b]) {
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  let h = 0, s = 0; const l = (max + min) / 2;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
    h /= 6;
  }
  return [h, s, l];
}
function hsl2rgb([h, s, l]) {
  if (s === 0) return [l, l, l];
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s, p = 2 * l - q;
  const f = (t) => { if (t < 0) t += 1; if (t > 1) t -= 1; if (t < 1 / 6) return p + (q - p) * 6 * t; if (t < 1 / 2) return q; if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6; return p; };
  return [f(h + 1 / 3), f(h), f(h - 1 / 3)];
}
const toHex = (rgb) => rgb.map((c) => Math.round(Math.min(1, Math.max(0, c)) * 255).toString(16).padStart(2, '0')).join('');

/** 背景 / 边框：深 → 浅。中性色亮度 L → 1 - 0.55·L（#1e1e1e → #f0f0f0 左右）；彩色深底 → 同色调浅底；本来就浅或很鲜艳的保持 */
function lightSurface(hex) {
  const [h, s, l] = rgb2hsl(hex2rgb(hex));
  if (l >= 0.6) return hex; // 已经是浅色（例如 #ffffff、#f0f5ff）
  if (s > 0.45 && l > 0.25) return hex; // 鲜艳的强调色（按钮蓝等）保持
  if (s < 0.12) return toHex(hsl2rgb([h, s, Math.min(0.985, 1 - 0.55 * l)]));
  return toHex(hsl2rgb([h, Math.min(s, 0.7), Math.min(0.96, 1 - 0.35 * l)]));
}
/** 文字：中性色亮度反转，彩色压暗到对比度 ≥ 4.5 */
function lightText(hex) {
  let [h, s, l] = rgb2hsl(hex2rgb(hex));
  if (s < 0.12) l = Math.min(1 - l, 0.42);
  let rgb = hsl2rgb([h, s, l]);
  while (contrastWhite(rgb) < 4.5 && l > 0) { l -= 0.01; rgb = hsl2rgb([h, s, l]); }
  return toHex(rgb);
}

function convert(css) {
  // 按规则块处理，便于判断「同一规则里有没有彩色背景」
  return css.replace(/([^{}]*)\{([^{}]*)\}/g, (all, sel, body) => {
    const hasColoredBg = /background(?:-color)?\s*:\s*(?:var\(--accent\)|#([0-9a-fA-F]{6}|[0-9a-fA-F]{3})\b)/.test(body) && (() => {
      const m = /background(?:-color)?\s*:\s*(?:var\(--accent\)|#([0-9a-fA-F]{6}|[0-9a-fA-F]{3}))/.exec(body);
      if (!m) return false;
      if (!m[1]) return true;
      const [, s, l] = rgb2hsl(hex2rgb(m[1]));
      return s > 0.45 && l > 0.25 && l < 0.6;
    })();
    const out = body.replace(/(^|;|\n)(\s*)([a-z-]+)(\s*:\s*)([^;]*)/g, (d, pre, ws, prop, colon, value) => {
      const isText = prop === 'color' || prop === 'caret-color';
      if (isText && hasColoredBg) return d; // 彩色按钮上的文字保持
      const fn = isText ? lightText : lightSurface;
      const v = value.replace(/#([0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3})\b/g, (m, hex) => {
        const alpha = hex.length === 8 ? hex.slice(6) : '';
        return '#' + fn(hex.length === 8 ? hex.slice(0, 6) : hex) + alpha;
      });
      return pre + ws + prop + colon + v;
    });
    return sel + '{' + out + '}';
  });
}

for (const f of process.argv.slice(2)) {
  const before = readFileSync(f, 'utf8');
  const after = convert(before);
  writeFileSync(f, after);
  const n = (before.match(/#[0-9a-fA-F]{3,8}\b/g) || []).filter((c, i) => c !== (after.match(/#[0-9a-fA-F]{3,8}\b/g) || [])[i]).length;
  console.log(f, 'colors changed:', n);
}
