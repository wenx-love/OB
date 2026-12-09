/**
 * 2026-12-07 用户（「导出这一轮」的修复，ob-recover-cf 审查的低 5、低 7）：导出窗口写到哪里、按什么顺序写、写完怎么提示。
 * 纯函数，导出窗口（ruishu-export.ts）用，单测也测。单独一个文件：导出窗口不引 ruishu-round（它带着 @babel/parser）
 */
interface NamedFile { name: string }

/**
 * 2026-12-09 用户：一轮的五个文件用人能看懂的名字（原来是 seed.html、seed.header、challenge.js、round.json、round.secret.json）。
 * iv8 的 main.py 同日改成两套都认：目录里有 meta 那个名字就按这一套读，有 round.json 就按原来那套读（早先导出的、自己抓的轮次目录）。
 * 名字只在这里写一次，写盘、自检、界面上的提示都用它
 */
export const ROUND_FILE = {
  /** 412 的响应体原样（原来叫 seed.html） */
  html: '412返回的HTML.html',
  /** 412 的返回头，Set-Cookie 的值打了码（原来叫 seed.header） */
  header: '412返回头.txt',
  /** 412 页 r='m' 外链的源码，同一次加载拿到的（原来叫 challenge.js） */
  bundle: '挑战JS.js',
  /** 这一轮的元数据，没有 Cookie 原值；iv8 有它才复放，所以最后写（原来叫 round.json） */
  meta: '这一轮的说明.json',
  /** 种子 Cookie 的原值（凭据）（原来叫 round.secret.json） */
  secret: '种子Cookie值-含凭据.json',
} as const;

/**
 * 所选目录下的相对路径、给 iv8 的运行提示。所选目录本身就叫 js_reverse_cache 时不再套一层；
 * 这时 main.py 在它的上一级，提示也要写上一级、路径带上 js_reverse_cache/（cf 低 7：原来提示「在 js_reverse_cache 目录里运行」，路径少一层）
 */
export function exportTarget(rootName: string, dir: string): { subdirs: string[]; rel: string; runIn: string; cmd: string } {
  const inCache = rootName === 'js_reverse_cache';
  const subdirs = inCache ? ['ruishu', 'rounds'] : ['js_reverse_cache', 'ruishu', 'rounds'];
  return {
    subdirs,
    rel: [...subdirs, dir].join('/'),
    runIn: inCache ? 'js_reverse_cache 的上一级目录' : rootName + ' 目录',
    cmd: 'python main.py --round js_reverse_cache/ruishu/rounds/' + dir,
  };
}

/**
 * 写文件的顺序：说明文件（ROUND_FILE.meta，原来的 round.json）最后写（cf 低 5）。iv8 要它才复放：写到一半中断（关了窗口、面板又交来一轮），
 * 目录里没有它，iv8 直接报错，不会拿一个缺种子 Cookie 值的目录不出声地复放
 */
export function writeOrder<T extends NamedFile>(files: T[]): T[] {
  return [...files.filter((f) => f.name !== ROUND_FILE.meta), ...files.filter((f) => f.name === ROUND_FILE.meta)];
}

/** 写完的提醒：哪些文件含凭据（ROUND_FILE.secret；种子值也出现在 412 的 HTML、挑战 JS 里时还有它们） */
export function credentialWarning(files: (NamedFile & { secret?: boolean })[]): string {
  const names = files.filter((f) => f.secret).map((f) => f.name);
  return names.join('、') + ' 含种子 Cookie 的原值（凭据），别随目录一起分享';
}
