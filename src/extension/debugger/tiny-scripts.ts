/**
 * 很短的匿名脚本来得太密时，后台怎么记、怎么转给面板。
 * 2026-12-17 实测 datasearch.nmpa.gov.cn：反调试每 2 秒新建约 2.46 万段 Function("debugger")，Chrome 对每一段都报一次 Debugger.scriptParsed。
 * 原来每一条都转给面板，浏览器主进程来不及，越积越多，十几秒后 DevTools 窗口、面板、网页都没有响应；后台自己的表也一直涨。
 * 这里只省掉转给面板的那一份：Chrome 交给后台的照样每秒一万多条，实测能撑到 45～90 秒。这个网站不装插件也会拖垮 DevTools 窗口（两分钟后一次卡 15 秒以上）。
 * 面板对同样内容的本来就只留最新的一份（panel.ts 的 tinyParsed），所以来得太密时同样内容的只转最新那一份；平常照旧立刻转
 */
import type { ScriptParsedInfo } from './types.js';

type Parsed = Pick<ScriptParsedInfo, 'url' | 'startLine' | 'startColumn' | 'endLine' | 'endColumn'> & { length?: number; hash?: string; scriptId: string };

/**
 * 没有地址、不到 500 个字符：不可能是混淆解码器，不取源码。按 CDP 给的长度判断，不看行数（Function("debugger") 有 3、4 行）；
 * 旧版 Chrome 不给长度，只认一行的
 */
export const isTinyAnonymous = (p: Parsed): boolean => !p.url && (typeof p.length === 'number' ? p.length < 500 : p.endLine === p.startLine && p.endColumn - p.startColumn < 500);
/** 同样内容的是同一个（和面板的 tinyParsed 一样）；没有哈希的各算各的 */
export const tinyKey = (p: Parsed): string => (p.hash || p.scriptId) + ':' + (p.length ?? '');

/** 记着哪些很短的匿名脚本：同样内容的只留最近 copies 份，一共最多 total 份。add 返回该忘掉的旧编号 */
export class RecentTiny {
  private keyOf = new Map<string, string>();
  private idsOf = new Map<string, Set<string>>();
  constructor(private copies = 200, private total = 20000) {}
  add(key: string, id: string): string[] {
    if (this.keyOf.has(id)) return [];
    const ids = this.idsOf.get(key) ?? new Set<string>(), gone: string[] = [];
    this.idsOf.set(key, ids);
    ids.add(id);
    this.keyOf.set(id, key);
    if (ids.size > this.copies) gone.push(this.drop(first(ids)));
    if (this.keyOf.size > this.total) gone.push(this.drop(first(this.keyOf)));
    return gone;
  }
  private drop(id: string): string {
    const key = this.keyOf.get(id)!, ids = this.idsOf.get(key)!;
    this.keyOf.delete(id);
    ids.delete(id);
    if (!ids.size) this.idsOf.delete(key);
    return id;
  }
}
const first = (x: Set<string> | Map<string, string>): string => x.keys().next().value as string;

/** 转给面板：一段时间（ms）里头 now 条立刻转，后面的攒着，同样内容的只留最新一份，到时间一起转 */
export class TinyForward<T> {
  private held = new Map<string, T>();
  private sent = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  constructor(private send: (m: T) => void, private now = 50, private ms = 500, private max = 4000) {}
  push(key: string, m: T): void {
    this.timer ??= setTimeout(() => { this.timer = null; this.sent = 0; this.flush(); }, this.ms);
    if (this.sent < this.now) { this.sent++; this.send(m); return; }
    this.held.delete(key);
    this.held.set(key, m);
    if (this.held.size > this.max) this.held.delete(this.held.keys().next().value as string);
  }
  /** 攒着的现在就转（页面停下来之前：面板要先知道这些脚本） */
  flush(): void {
    const all = [...this.held.values()];
    this.held.clear();
    for (const m of all) this.send(m);
  }
  /** 攒着的不要了（页面换了） */
  clear(): void { this.held.clear(); }
}

/**
 * 2026-12-18 用户（datasearch.nmpa.gov.cn，报告「等你定的」第 2 条答「停收」）：很短的匿名脚本最近 secs 秒里一共新建了 perSec × secs 段以上，
 * 就停收脚本通知（cdp-client.ts 的 stopScriptNotices）。那个网站每秒 1.2 万段；平常的网页、启动时递归几千段就停的反调试，都远到不了。
 * add 记一段，刚到门槛的那一次返回 true（之后不再返回 true）
 */
export class FloodMeter {
  private counts: number[];
  private stamps: number[];
  private done = false;
  constructor(private perSec = 5000, private secs = 5, private now: () => number = Date.now) {
    this.counts = new Array(secs).fill(0);
    this.stamps = new Array(secs).fill(-Infinity);
  }
  add(): boolean {
    if (this.done) return false;
    const s = Math.floor(this.now() / 1000), slot = ((s % this.secs) + this.secs) % this.secs;
    if (this.stamps[slot] !== s) { this.stamps[slot] = s; this.counts[slot] = 0; }
    this.counts[slot]++;
    // 每 64 段看一次总数（每秒上万段时也不多算）
    if (this.counts[slot] % 64 || this.total() < this.perSec * this.secs) return false;
    this.done = true;
    return true;
  }
  /** 最近 secs 秒里一共多少段 */
  total(): number {
    const s = Math.floor(this.now() / 1000);
    let t = 0;
    for (let i = 0; i < this.secs; i++) if (s - this.stamps[i] < this.secs) t += this.counts[i];
    return t;
  }
}
