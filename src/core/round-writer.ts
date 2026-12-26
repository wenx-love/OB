/**
 * 2026-12-08 用户（报告 8.10 第 1 条）：「导出这一轮」写盘的三道保护。
 *   1. 写入超时：每一步（建目录、写一个文件并读回、自检、删标记）超过 30 秒（2026-12-26 前是 10 秒），提示并删掉半截目录；
 *   2. 失败、中断都清理半截目录：出错、读回核对不上、超时，当场删；关窗口、崩溃这类当场删不了的，靠目录里的标记文件，下次导出时删；
 *   3. 写完自检：目录里正好是交来的这些文件，每个读回来的字节数和 sha256 与内存里的一致，才算成功。
 * 2026-12-09 用户（两段导出那张卡）：一轮不再是固定的五个文件——固定的 412.html、412.headers.txt、round.json、round.secret.json、说明.md，
 * 第 1 段一个 001_ 开头的脚本；有第 2 段时再加 200.html、200.headers.txt 和 002_ 起的脚本（notARound 按这个样子核对）。
 * 根因（同日查的，未证实，记 P1）：Chrome 用 File System Access 写完一个文件、关闭时，会给它打「来自网络」的标记（Zone.Identifier），
 * 这一步会让杀毒软件扫这个文件，扫完 close() 才返回。12-08 10:02 那次，Windows Defender 的云查询一直失败（10:03:38 起），
 * 导出停在了 challenge.js 之后。
 * 2026-12-26 上面那条根因查实（Edge 实测）：Windows Defender 把每个新的 .js 传到云端分析（事件 2050），close() 要等 2.5～11 秒；
 * .html、.json、.md、.txt 约 0.1～0.4 秒；不走代理、关掉 SmartScreen 都没有变快
 * 2026-12-17 用户（有瑞数的都要有「导出这一轮」）：第 1 段不是 412 的，两个文件叫 seed.html、seed.headers.txt；它自己加载的脚本也从 002 起，没有第 2 段时也有。
 * 2026-12-08 ob-recover-7a 审查 3e0c449 的 5 条低（都不是假成功），这一版改了：
 *   ① 当场没删掉目录时，按目录里实际还有没有标记写提示（原来一律写「半截的、下次会删」）；
 *   ② 标记文件里记下写下的时间（浏览器的钟），清理时按它判断是不是 5 分钟前的，不用文件系统的修改时间（两边的钟可能不一样）；
 *   ③ 只写一轮的那五个文件：交来的名字不是正好这五个，一个都不写（2026-12-09 起按一轮的样子核对，见 notARound）；
 *   ④ 目录建好先看是不是空的：不空（可能是另一个导出窗口在写同名的一轮）就不写，也不删；
 *   ⑤ 查目录在不在也限时（dirExists，导出窗口用）。
 * 7a 第二轮（审 5449798）的 L1～L4，再改了：
 *   L1 删标记那一步超时（还没返回）时，不按「标记还在」下结论，按「说不准、手动删」提示；
 *   L2、L3 同一个浏览器里一次只让一个导出窗口清理、写（withExportLock，Web Locks）：不会有两个窗口同时写同名目录，也不会清理时删掉另一个窗口刚放下的标记；
 *   L4 删目录时目录已经不在（NotFoundError）算删掉了；查名字时同名的是文件（TypeMismatchError）算名字已被占。
 * 纯逻辑，只用到目录句柄的几个方法：导出窗口传真的 FileSystemDirectoryHandle，单测传内存里的假目录
 */
import { writeOrder, ROUND_FILE, SCRIPT_FILE_RE } from './round-target.js';

/**
 * 每一步最多等多久（毫秒）。页面抓到的文件是同时写的，那一步按「这么久一个都没写完」算（见 writeTogether）
 * 2026-12-26 用户：10 秒改 30 秒。Defender 查单个 .js 实测有超过 10 秒的，只有一个脚本的一轮会被误报失败
 */
export const STEP_MS = 30_000;
/**
 * 页面抓到的文件最多几个一起写（2026-12-17 真机，23 个文件）：全部一起写，后面的排队等浏览器的安全检查，一共 6～14 秒，单个最长 14 秒；
 * 16 个一起，一共 6～7 秒，单个最长 5.5 秒。再少就慢了（4 个一起要 12～15 秒）
 */
export const WRITE_TOGETHER = 16;
/**
 * 标记文件写下超过这么久（毫秒）才算没人在写了：一次导出多半几秒，慢的几十秒，5 分钟内的可能是另一个导出窗口正在写，不碰
 */
export const STALE_MS = 5 * 60_000;
/** 写的过程中放在这一轮目录里的标记文件：写完、自检通过才删。下次导出时，带着它、而且写下超过 STALE_MS 的目录是半截的一轮，删掉 */
export const WRITING_MARK = '.ob-writing';
/** 一轮里每次都有的文件（用户定的目录契约，见 ROUND_FILE）；另有脚本（第 1 段的 001_…，第 2 段的 002_… 起）和第 2 段的两个文件。第 1 段不是 412 的，前两个换成 seed.html、seed.headers.txt */
export const ROUND_FILES = [ROUND_FILE.html, ROUND_FILE.header, ROUND_FILE.meta, ROUND_FILE.secret, ROUND_FILE.readme] as const;

/** 标记文件的内容：第一行是写下的时间（浏览器的 Date.now()，毫秒），清理时按它算过了多久 */
function markText(now: number): string {
  return now + '\nOB-Recover 正在写这一轮。写完、自检通过后会删掉这个文件；它还在，说明这一轮是半截的，别拿去复放，下次导出时会删掉这个目录。\n';
}

/** 用到的目录句柄方法（FileSystemDirectoryHandle 的子集） */
export interface WDir {
  getDirectoryHandle(name: string, opts?: { create?: boolean }): Promise<WDir>;
  getFileHandle(name: string, opts?: { create?: boolean }): Promise<WFile>;
  removeEntry(name: string, opts?: { recursive?: boolean }): Promise<void>;
  entries(): AsyncIterable<[string, { kind: string }]>;
}
export interface WFile {
  createWritable(): Promise<{ write(data: string): Promise<void>; close(): Promise<void> }>;
  getFile(): Promise<{ arrayBuffer(): Promise<ArrayBuffer>; lastModified: number }>;
}
/** 一轮里的一个文件：内容、导出时算的字节数和 sha256 */
export interface RoundFileLike { name: string; text: string; bytes: number; sha256: string }

/**
 * 写的结果。没写成时：removed 是当场删掉了这个目录；没删掉时 left 说目录现在的样子——
 * marked：带着标记，下次导出时删；unmarked：没有标记（删的那一步还没返回，里面是什么说不准），下次导出不会自动删，要手动删；
 * untouched：目录原来就有东西，或者不知道目录是不是这次建的，没写、没删；none：一个文件都没写，没建目录
 */
export type WriteOutcome = { ok: true; files: number }
  | { ok: false; why: string; timedOut: boolean; removed: boolean; left?: 'marked' | 'unmarked' | 'untouched' | 'none' };

/** 浏览器给的 DOMException 按 name 认（NotFoundError、TypeMismatchError） */
const isNamed = (e: unknown, name: string): boolean => !!e && typeof e === 'object' && (e as { name?: unknown }).name === name;

class StepTimeout extends Error {
  constructor(readonly what: string, readonly ms: number) { super(what + ' 超过 ' + Math.round(ms / 1000) + ' 秒没完成'); }
}

/** p 在 ms 毫秒内没完成就抛 StepTimeout（p 本身停不下来，结果不再用） */
export function withTimeout<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  return new Promise<T>((ok, bad) => {
    const t = setTimeout(() => bad(new StepTimeout(what, ms)), ms);
    p.then((v) => { clearTimeout(t); ok(v); }, (e) => { clearTimeout(t); bad(e); });
  });
}

const hex = (buf: ArrayBuffer): string => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
async function sha256Hex(data: ArrayBuffer | Uint8Array): Promise<string> {
  return hex(await globalThis.crypto.subtle.digest('SHA-256', data as BufferSource));
}
const utf8 = (s: string): Uint8Array => new TextEncoder().encode(s);

async function writeText(dir: WDir, name: string, text: string): Promise<void> {
  const fh = await dir.getFileHandle(name, { create: true });
  const w = await fh.createWritable();
  await w.write(text);
  await w.close();
}

/** 写一个文件，读回来核对字节数和 sha256（和导出时算的比） */
async function writeAndCheck(dir: WDir, f: RoundFileLike): Promise<boolean> {
  await writeText(dir, f.name, f.text);
  const buf = await (await (await dir.getFileHandle(f.name)).getFile()).arrayBuffer();
  return buf.byteLength === f.bytes && (await sha256Hex(buf)) === f.sha256;
}

/**
 * 同时写页面抓到的文件，按给的先后开始，最多 WRITE_TOGETHER 个一起。都写成、读回来都对返回 null；有不对的，按先后报第一个（出错、超时的抛出）。
 * 限时按「ms 毫秒里一个都没写完」算，不按单个文件自己用了多久：浏览器写完一个 .js、.html 要等下载安全检查，连不上检查的服务器时
 * （2026-12-17 实测：代理关着）每个都要等 9 秒多，它们在往前走，不是卡住；真卡住的，照旧过 ms 毫秒就停
 */
async function writeTogether(dir: WDir, files: RoundFileLike[], ms: number, wrote: () => void): Promise<string | null> {
  const writing = new Set<number>(), failed = new Map<number, { error?: unknown }>();
  let next = 0, moved = (): void => undefined;
  for (;;) {
    // 有一个不对就不再开始新的，等正在写的停下来（目录才删得掉）
    while (!failed.size && next < files.length && writing.size < WRITE_TOGETHER) {
      const i = next++;
      writing.add(i);
      void writeAndCheck(dir, files[i]).then((same) => { if (same) wrote(); else failed.set(i, {}); }, (error) => { failed.set(i, { error }); })
        .then(() => { writing.delete(i); moved(); });
    }
    if (!writing.size) break;
    const stuck = await new Promise<boolean>((ok) => {
      const t = setTimeout(() => ok(true), ms);
      moved = () => { clearTimeout(t); ok(false); };
    });
    if (!stuck) continue;
    for (const i of writing) failed.set(i, { error: new StepTimeout('写 ' + files[i].name, ms) });
    break;
  }
  if (!failed.size) return null;
  const first = Math.min(...failed.keys()), f = failed.get(first)!;
  if ('error' in f) throw f.error;
  return '写完读回来核对不上：' + files[first].name;
}

async function listNames(dir: WDir): Promise<string[]> {
  const out: string[] = [];
  for await (const [name] of dir.entries()) out.push(name);
  return out.sort();
}

/**
 * 交来的文件名不是一轮的样子时，说哪里不对；对的时候 null。一轮的样子：ROUND_FILES 都在；正好一个 001_ 开头的脚本（第 1 段）；
 * 200.html、200.headers.txt 要么都有、要么都没有；002_ 起的脚本只在有第 2 段时有，编号不重；别的名字一个都不收；不重名。
 * 第 1 段不是 412 的一轮（2026-12-17）：seed.html、seed.headers.txt 换掉 412 的那两个（两套不混），002_ 起的脚本没有第 2 段时也可以有
 */
export function notARound(files: RoundFileLike[]): string | null {
  const names = files.map((f) => f.name);
  const seed = !names.includes(ROUND_FILE.html) && !names.includes(ROUND_FILE.header) && (names.includes(ROUND_FILE.seedHtml) || names.includes(ROUND_FILE.seedHeader));
  const always: string[] = seed ? [ROUND_FILE.seedHtml, ROUND_FILE.seedHeader, ...ROUND_FILES.slice(2)] : [...ROUND_FILES];
  const fixed = [...always, ROUND_FILE.html2, ROUND_FILE.header2] as string[];
  const scripts = names.filter((n) => !fixed.includes(n) && SCRIPT_FILE_RE.test(n));
  const nums = scripts.map((n) => SCRIPT_FILE_RE.exec(n)![1]);
  const stage2 = [ROUND_FILE.html2, ROUND_FILE.header2].filter((n) => names.includes(n));
  const missing: string[] = always.filter((n) => !names.includes(n));
  if (!nums.includes('001')) missing.push('第 1 段的脚本（001_…）');
  if (stage2.length === 1) missing.push(stage2[0] === ROUND_FILE.html2 ? ROUND_FILE.header2 : ROUND_FILE.html2);
  const extra = names.filter((n) => !fixed.includes(n) && !SCRIPT_FILE_RE.test(n));
  if (!stage2.length && !seed) extra.push(...scripts.filter((n) => SCRIPT_FILE_RE.exec(n)![1] !== '001'));
  const dup = [...new Set(names.filter((n, i) => names.indexOf(n) !== i))];
  const dupNum = [...new Set(nums.filter((x, i) => nums.indexOf(x) !== i))].filter((x) => !dup.some((n) => n.startsWith(x + '_')));
  if (!missing.length && !extra.length && !dup.length && !dupNum.length) return null;
  return [missing.length ? '缺 ' + missing.join('、') : '', extra.length ? '多出 ' + extra.join('、') : '', dup.length ? '重名 ' + dup.join('、') : '',
    dupNum.length ? '脚本编号重了 ' + dupNum.join('、') : ''].filter(Boolean).join('；');
}

/**
 * 写完自检：交来的是一轮的样子（notARound）；目录里正好是这些文件（mark 为 true 时另有标记文件）；每个读回来的字节数、sha256 与内存里的一致
 * （内存里的：按文件内容现算一遍，也要等于导出时算的 f.sha256）。返回不对的地方，空数组就是通过
 */
export async function checkRound(dir: WDir, files: RoundFileLike[], mark: boolean): Promise<string[]> {
  const problems: string[] = [];
  const bad = notARound(files);
  if (bad) problems.push('交来的不是一轮的文件（' + bad + '）');
  const want = files.map((f) => f.name);
  const names = await listNames(dir);
  const missing = want.filter((n) => !names.includes(n));
  const extra = names.filter((n) => !want.includes(n) && !(mark && n === WRITING_MARK));
  if (missing.length) problems.push('缺 ' + missing.join('、'));
  if (extra.length) problems.push('多出 ' + extra.join('、'));
  for (const f of files) {
    if (missing.includes(f.name)) continue;
    const buf = await (await (await dir.getFileHandle(f.name)).getFile()).arrayBuffer();
    const disk = await sha256Hex(buf);
    const mem = await sha256Hex(utf8(f.text));
    if (mem !== f.sha256) problems.push(f.name + ' 内存里的内容和导出时算的 sha256 对不上');
    if (buf.byteLength !== utf8(f.text).length || disk !== mem) {
      problems.push(f.name + ' 盘上 ' + buf.byteLength + ' 字节、sha256 ' + disk.slice(0, 12) + '…，内存里 ' + utf8(f.text).length + ' 字节、' + mem.slice(0, 12) + '…');
    }
  }
  return problems;
}

/**
 * 在 parent 下建 name 目录，写这一轮。顺序：核对交来的是一轮的样子 → 建目录、看它是空的 → 标记文件
 * → 页面抓到的文件（同时写）→ 凭据、说明 → round.json 最后（见 writeOrder）
 * → 自检（带着标记）→ 删标记 → 再看一遍目录正好是这些文件。
 * 任何一步出错、核对不上、超时：删掉 name 目录（删也限时）；不是这次建的空目录不删。删不掉时按目录里还有没有标记写 left。
 * onFile：一个文件写完、读回来对上时调一次，给的是到现在写好了几个（导出窗口显示进度用）
 */
export async function writeRound(parent: WDir, name: string, files: RoundFileLike[], stepMs = STEP_MS, now = Date.now(), onFile?: (done: number) => void): Promise<WriteOutcome> {
  const step = <T>(p: Promise<T>, what: string) => withTimeout(p, stepMs, what);
  const bad = notARound(files);
  if (bad) return { ok: false, why: '交来的不是一轮的文件（' + bad + '），一个都没写', timedOut: false, removed: false, left: 'none' };
  let why: string | null = null;
  let timedOut = false;
  let out: WDir | null = null;
  /** 目录建好时是空的：失败时才删它（7a 低 ④：别的窗口在写的同名目录不碰） */
  let mine = false;
  /** 正在删标记文件（7a 第二轮 L1：这一步超时时它还没返回，过后可能删成，标记在不在说不准） */
  let removingMark = false;
  let done = 0;
  const wrote = (): void => onFile?.(++done);
  try {
    out = await step(parent.getDirectoryHandle(name, { create: true }), '建目录 ' + name);
    const before = await step(listNames(out), '看目录是不是空的');
    if (before.length) {
      return { ok: false, why: '目录 ' + name + ' 里原来就有东西（' + before.join('、') + '），可能是另一个导出窗口在写同名的一轮；没写，也没删', timedOut: false, removed: false, left: 'untouched' };
    }
    mine = true;
    await step(writeText(out, WRITING_MARK, markText(now)), '写标记文件');
    // 2026-12-15 用户（截图圈出「导出到这个目录」）：「导出到本地这里很慢，改进」。浏览器在每个文件 close() 时做下载安全检查，
    // .html、.js 每个约 2 秒（Edge 实测：一个一个写这 14 个文件 19.3 秒，其中 close() 19.2 秒；同时写 3～4.5 秒）。
    // 页面抓到的文件（HTML、返回头、脚本）同时写，每个读回来核对；有一个不对就按写的顺序报第一个，凭据、说明、round.json 不再写。
    // 都成了再一个一个写凭据、说明，round.json 最后（有 round.json 就说明别的都写好了）
    const order = writeOrder(files);
    const tail = new Set<string>([ROUND_FILE.secret, ROUND_FILE.readme, ROUND_FILE.meta]);
    const page = order.filter((f) => !tail.has(f.name));
    why = await writeTogether(out, page, stepMs, wrote);
    for (const f of order.filter((x) => tail.has(x.name))) {
      if (why) break;
      if (!(await step(writeAndCheck(out, f), '写 ' + f.name))) why = '写完读回来核对不上：' + f.name;
      else wrote();
    }
    if (!why) {
      const problems = await step(checkRound(out, files, true), '写完自检');
      if (problems.length) why = '写完自检不过：' + problems.join('；');
    }
    if (!why) {
      removingMark = true;
      await step(out.removeEntry(WRITING_MARK), '删标记文件');
      removingMark = false;
      const names = await step(listNames(out), '写完再看一遍目录');
      const want = files.map((f) => f.name).sort();
      if (JSON.stringify(names) !== JSON.stringify(want)) why = '写完自检不过：目录里是 ' + names.join('、') + '，应该正好是 ' + want.join('、');
    }
  } catch (e) {
    timedOut = e instanceof StepTimeout;
    why = timedOut ? (e as Error).message + '（停在这一步）' : '写的时候出错：' + (e instanceof Error ? e.message : String(e));
  }
  if (!why) return { ok: true, files: files.length };
  // 建目录、看目录那两步就没成：不知道目录是不是这次建的空目录，不删
  if (!mine) return { ok: false, why, timedOut, removed: false, left: out ? 'untouched' : 'none' };
  // 目录已经不在（别处删了）也算删掉了（7a 第二轮 L4）
  const removed = await withTimeout(parent.removeEntry(name, { recursive: true }), stepMs, '删半截目录').then(() => true, (e) => isNamed(e, 'NotFoundError'));
  if (removed) return { ok: false, why, timedOut, removed };
  // 没删掉：看目录里现在还有没有标记（7a 低 ①：删标记那一步超时、后来又删成了，目录里就没有标记，下次不会自动删）。
  // 删标记那一步超时、还没返回时，现在看到的标记过后可能就没了，不按「带着标记」说（7a 第二轮 L1）
  if (timedOut && removingMark) return { ok: false, why, timedOut, removed, left: 'unmarked' };
  const marked = await withTimeout(out!.getFileHandle(WRITING_MARK), stepMs, '看标记').then(() => true, () => false);
  return { ok: false, why, timedOut, removed, left: marked ? 'marked' : 'unmarked' };
}

/** 标记写下的时间：先读第一行记的浏览器时间（7a 低 ②）；读不出来（内容坏了）才用文件的修改时间 */
async function markedAt(fh: WFile): Promise<number> {
  const f = await fh.getFile();
  const m = /^(\d{10,})\n/.exec(new TextDecoder().decode(await f.arrayBuffer()));
  return m ? Number(m[1]) : f.lastModified;
}

/**
 * 删掉 rounds 目录下半截的一轮：带着标记文件的子目录（关窗口、崩溃、上次删不掉留下的）。不带标记的目录不碰；
 * 标记写下不到 STALE_MS 的也不碰（可能是另一个导出窗口正在写），记进 busy。每一步限时；返回删掉的、没删掉的、正在写的目录名
 */
export async function sweepHalfRounds(rounds: WDir, stepMs = STEP_MS, now = Date.now()): Promise<{ removed: string[]; left: string[]; busy: string[] }> {
  const removed: string[] = [], left: string[] = [], busy: string[] = [];
  const dirs: { name: string; h: WDir }[] = [];
  try {
    await withTimeout((async () => {
      for await (const [name, h] of rounds.entries()) if (h.kind === 'directory') dirs.push({ name, h: h as unknown as WDir });
    })(), stepMs, '列出 rounds 目录');
  } catch { return { removed, left, busy }; }
  for (const d of dirs) {
    const at = await withTimeout(d.h.getFileHandle(WRITING_MARK).then(markedAt), stepMs, '看标记').then((t) => t, () => null);
    if (at === null) continue;
    if (now - at < STALE_MS) { busy.push(d.name); continue; }
    const ok = await withTimeout(rounds.removeEntry(d.name, { recursive: true }), stepMs, '删半截目录').then(() => true, (e) => isNamed(e, 'NotFoundError'));
    (ok ? removed : left).push(d.name);
  }
  return { removed, left, busy };
}

/**
 * 查 parent 下这个名字有没有被占，限时（7a 低 ⑤）。同名的是文件（TypeMismatchError）也算占了（7a 第二轮 L4）。
 * 超时抛出「查目录 X 超过 N 秒没完成」，由调用方报出来
 */
export function dirExists(parent: WDir, name: string, stepMs = STEP_MS): Promise<boolean> {
  return withTimeout(parent.getDirectoryHandle(name).then(() => true, (e) => isNamed(e, 'TypeMismatchError')), stepMs, '查目录 ' + name);
}

/** navigator.locks 用到的部分 */
export interface LockManagerLike {
  request(name: string, opts: { ifAvailable: boolean }, cb: (lock: unknown) => Promise<boolean>): Promise<boolean>;
}
/** 导出窗口写盘用的锁名（同一个扩展的各个窗口共用） */
export const EXPORT_LOCK = 'ob-recover-ruishu-export';

/**
 * 同一个浏览器里一次只让一个导出窗口清理、查名字、写（7a 第二轮 L2、L3）。拿不到锁不排队，返回 false，由调用方提示「另一个导出窗口正在写」；
 * 拿到了跑 fn，返回 true。没有 navigator.locks 时直接跑（不同浏览器、不同 profile 写同一个目录时，仍然靠 STALE_MS）
 */
export async function withExportLock(locks: LockManagerLike | undefined, fn: () => Promise<void>): Promise<boolean> {
  if (!locks) { await fn(); return true; }
  return locks.request(EXPORT_LOCK, { ifAvailable: true }, async (lock) => {
    if (!lock) return false;
    await fn();
    return true;
  });
}
