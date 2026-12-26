/**
 * 2026-12-07 用户（「导出这一轮」的修复，ob-recover-cf 审查的低 5、低 7）：导出窗口写到哪里、按什么顺序写、写完怎么提示。
 * 纯函数，导出窗口（ruishu-export.ts）用，单测也测。单独一个文件：导出窗口不引 ruishu-round（它带着 @babel/parser）
 */
interface NamedFile { name: string }

/**
 * 2026-12-09 用户（两段导出那张卡）：一个目录一次导完两段——第 1 段是 412 和它 r='m' 的外链，第 2 段是同一次页面打开里接着来的 200 和它加载的脚本。
 * round.json 是索引（stage1、stage2 列出各段的文件），iv8 的 main.py 按它读；脚本用「三位编号_地址里的文件名」（scriptFileName）。
 * 同日早些时候用过一套中文名（412返回的HTML.html、412返回头.txt、挑战JS.js、这一轮的说明.json、种子Cookie值-含凭据.json），这张卡换成下面这套。
 * 名字只在这里写一次，写盘、自检、界面上的提示都用它
 */
export const ROUND_FILE = {
  /** 412 的响应体原样（最早叫 seed.html） */
  html: '412.html',
  /** 412 的返回头，Set-Cookie 的值打了码（最早叫 seed.header） */
  header: '412.headers.txt',
  /** 2026-12-17：不是 412 的第 1 段（第一次就返回 200，或者先返回 202、404 的瑞数页面）的响应体原样、返回头（打了码） */
  seedHtml: 'seed.html',
  seedHeader: 'seed.headers.txt',
  /** 第 2 段：接着那次加载返回的 200 的 HTML（只有文档的 HTML，不存接口的返回） */
  html2: '200.html',
  /** 第 2 段：200 的返回头，Set-Cookie 的值打了码 */
  header2: '200.headers.txt',
  /** 索引和元数据，没有 Cookie 原值；iv8 有它才复放，所以最后写 */
  meta: 'round.json',
  /** Cookie 的原值（凭据），只在这个文件里 */
  secret: 'round.secret.json',
  /** 给人看的说明：两段各有什么、第 2 段缺了为什么、截断了什么 */
  readme: '说明.md',
} as const;

/** 文件名里不能有的字符（Windows 也要能建） */
const BAD_NAME_CHARS = /[<>:"/\\|?*\u0000-\u001f\u007f]/g;
/**
 * 第 n 个脚本（从 1 数，第 1 段的挑战 JS 是 1）的文件名：三位编号 + 下划线 + 地址里的文件名（真名）。
 * 文件名按地址最后一段取（%xx 还原），不能放进文件名的字符换成下划线，太长的截短（留扩展名），不以 .js / .mjs 结尾的补 .js；
 * 地址里没有文件名（以「/」结尾）的叫 script.js
 */
export function scriptFileName(n: number, url: string): string {
  let path = url;
  try { path = new URL(url).pathname; } catch { path = url.split(/[?#]/)[0]; }
  let base = path.slice(path.lastIndexOf('/') + 1);
  try { base = decodeURIComponent(base); } catch { /* 不是合法的 %xx：照原样 */ }
  base = base.replace(BAD_NAME_CHARS, '_').replace(/[. ]+$/, '');
  if (!base) base = 'script';
  if (!/\.m?js$/i.test(base)) base += '.js';
  if (base.length > 100) {
    const ext = /\.m?js$/i.exec(base)![0];
    base = base.slice(0, 100 - ext.length) + ext;
  }
  return String(n).padStart(3, '0') + '_' + base;
}
/** 第 2 段的脚本最多导出这么多个、合起来这么多字节（UTF-8），多的不导出，说明.md 写明（2026-12-09 用户） */
export const STAGE2_MAX_SCRIPTS = 20;
export const STAGE2_MAX_BYTES = 20 * 1024 * 1024;
/** 第 2 段的文档要在 412 返回之后这么久之内请求，才算同一次页面打开（挑战脚本算完 Cookie 就重新打开，不会等这么久） */
export const STAGE2_WINDOW_MS = 60_000;
/** 第 2 段没导出的脚本的原因（后台抓的时候、拼的时候用同一句） */
export const STAGE2_CAP_COUNT = '第 2 段的脚本超过 ' + STAGE2_MAX_SCRIPTS + ' 个，没导出';
export const STAGE2_CAP_BYTES = '第 2 段的脚本合起来超过 20 MB，没导出';
/** 2026-12-17：不是 412 的瑞数页面自己加载的脚本（只有一段时就是业务脚本），上限同第 2 段 */
export const PAGE_CAP_COUNT = '这一页的脚本超过 ' + STAGE2_MAX_SCRIPTS + ' 个，没导出';
export const PAGE_CAP_BYTES = '这一页的脚本合起来超过 20 MB，没导出';
/** 没有第 2 段的原因：这次打开直接返回 200、没有接着自己重新打开的（2026-12-17）。不是缺了什么，界面上不提示 */
export const ONE_PAGE = '这次打开直接返回 200，脚本和请求都在第 1 段里';
/** 一轮里脚本文件的名字（scriptFileName 写出来的样子） */
export const SCRIPT_FILE_RE = /^(\d{3})_[^<>:"/\\|?*\u0000-\u001f\u007f]+\.m?js$/i;

/**
 * 用户在导出窗口里填的目录名（2026-12-25 起可以改；前后空格由调用方去掉）不能用时说为什么，能用是 null。
 * 这里查常见的几样；浏览器另有限制的名字，建目录那一步会报出来
 */
export function badDirName(name: string): string | null {
  if (!name) return '目录名不能为空';
  if (name.search(BAD_NAME_CHARS) >= 0) return '目录名里不能有 < > : " / \\ | ? *';
  if (name.endsWith('.')) return '目录名不能以点结尾';
  if (/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(name)) return '「' + name + '」是 Windows 的保留名，换一个';
  return null;
}

/**
 * 所选目录下的相对路径、给 iv8 的运行提示。
 * 2026-12-15 用户：导出到本地时不要套那么多子目录 —— 现在直接写在所选目录下面（一轮一个 <host>-<时间> 文件夹），
 * 不再套 js_reverse_cache/ruishu/rounds 三层（原来那样；选的目录本身叫 js_reverse_cache 时也直接写它下面）。
 * 2026-12-25 目录名可以改了：有空格、括号这类命令行会另作解释的字符时，命令里加引号
 */
export function exportTarget(rootName: string, dir: string): { subdirs: string[]; rel: string; runIn: string; cmd: string } {
  return {
    subdirs: [],
    rel: dir,
    runIn: rootName + ' 目录',
    cmd: 'python main.py --round ' + (/^[\p{L}\p{N}._-]+$/u.test(dir) ? dir : '"' + dir + '"'),
  };
}

/**
 * 写文件的顺序：索引（ROUND_FILE.meta，round.json）最后写（cf 低 5）。iv8 要它才复放：写到一半中断（关了窗口、面板又交来一轮），
 * 目录里没有它，iv8 直接报错，不会拿一个缺种子 Cookie 值的目录不出声地复放
 */
export function writeOrder<T extends NamedFile>(files: T[]): T[] {
  return [...files.filter((f) => f.name !== ROUND_FILE.meta), ...files.filter((f) => f.name === ROUND_FILE.meta)];
}

/** 写完的提醒：哪些文件含凭据（ROUND_FILE.secret；种子值也出现在 412 的 HTML、脚本里时还有它们） */
export function credentialWarning(files: (NamedFile & { secret?: boolean })[]): string {
  const names = files.filter((f) => f.secret).map((f) => f.name);
  return names.join('、') + ' 含种子 Cookie 的原值（凭据），别随目录一起分享';
}
