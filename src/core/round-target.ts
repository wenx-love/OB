/**
 * 2026-12-07 用户（「导出这一轮」的修复，ob-recover-cf 审查的低 5、低 7）：导出窗口写到哪里、按什么顺序写、写完怎么提示。
 * 纯函数，导出窗口（ruishu-export.ts）用，单测也测。单独一个文件：导出窗口不引 ruishu-round（它带着 @babel/parser）
 */
interface NamedFile { name: string }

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
 * 写文件的顺序：round.json 最后写（cf 低 5）。iv8 要 round.json 才复放：写到一半中断（关了窗口、面板又交来一轮），
 * 目录里没有 round.json，iv8 直接报错，不会拿一个缺 round.secret.json 的目录不出声地复放
 */
export function writeOrder<T extends NamedFile>(files: T[]): T[] {
  return [...files.filter((f) => f.name !== 'round.json'), ...files.filter((f) => f.name === 'round.json')];
}

/** 写完的提醒：哪些文件含凭据（round.secret.json；种子值也出现在 seed.html 里时还有它） */
export function credentialWarning(files: (NamedFile & { secret?: boolean })[]): string {
  const names = files.filter((f) => f.secret).map((f) => f.name);
  return names.join('、') + ' 含种子 Cookie 的原值（凭据），别随目录一起分享';
}
