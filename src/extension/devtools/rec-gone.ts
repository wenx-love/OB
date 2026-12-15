/**
 * 2026-12-15（6d 在 bilibili 上看到，9 次里 2 次）：记录着的时候刷新，页面有时加载的是另一版脚本（index-cdc388bf.js → index-e919523e.js）。
 * 记录器的断点按地址下（call-recorder.ts 的 setBreakpointByUrl），新文档里加载了同一个地址的脚本才放得上；换了一版就一个也放不上，请求照发。
 * 面板原来接着写「记录着的 N 个函数一次都没有被调用：算它的函数不在记录着的函数里……再发请求也一样」，在这种情况下是错的：那些函数这次
 * 根本不会被调用，在这个页面上重新记录就记得到。
 *
 * 这里只看按地址下的断点（http(s) 脚本）：地址在这次加载里没有解析过的，断点就放不上。按 CDP 哈希、按脚本编号下的不在这里算
 * （不知道的不说成放不上）。
 */
export interface RecGone {
  /** 设上了断点、这次放不上的函数有几个 */
  n: number;
  /** 设上了断点的函数都放不上 */
  all: boolean;
  /** 它们所在的脚本地址（按出现的先后，不重复） */
  urls: string[];
}

/** points：记录着的函数（下标和后台的一样，中间可能有空位）；loaded：这次加载解析过的脚本地址 */
export function recGoneOf(points: readonly ({ ok: boolean; url?: string } | undefined)[], loaded: ReadonlySet<string>): RecGone {
  const urls: string[] = [];
  let n = 0;
  let ok = 0;
  for (const m of points) {
    if (!m?.ok) continue;
    ok++;
    if (!m.url || loaded.has(m.url)) continue;
    n++;
    if (!urls.includes(m.url)) urls.push(m.url);
  }
  return { n, all: n > 0 && n === ok, urls };
}
