/**
 * 2026-12-08 用户（报告 8.10 第 1 条）：「导出这一轮」写盘的三道保护。
 *   1. 写入超时：每一步（建目录、写一个文件并读回、自检、删标记）超过 10 秒，提示并删掉半截目录；
 *   2. 失败、中断都清理半截目录：出错、读回核对不上、超时，当场删；关窗口、崩溃这类当场删不了的，靠目录里的标记文件，下次导出时删；
 *   3. 写完自检：目录里正好是这五个文件，每个读回来的字节数和 sha256 与内存里的一致，才算成功。
 * 根因（同日查的）：Chrome 用 File System Access 写完一个文件、关闭时，会给它打「来自网络」的标记（Zone.Identifier），
 * 这一步会让杀毒软件扫这个文件，扫完 close() 才返回。12-08 10:02 那次，Windows Defender 的云查询一直失败（10:03:38 起），
 * 扫 challenge.js 一直不返回，导出就停在了 challenge.js 之后。
 * 纯逻辑，只用到目录句柄的几个方法：导出窗口传真的 FileSystemDirectoryHandle，单测传内存里的假目录
 */
import { writeOrder } from './round-target.js';

/** 每一步最多等多久（毫秒） */
export const STEP_MS = 10_000;
/**
 * 标记文件写下超过这么久（毫秒）才算没人在写了：一次导出最多 9 步、每步限时 10 秒，5 分钟内的可能是另一个导出窗口正在写，不碰
 */
export const STALE_MS = 5 * 60_000;
/** 写的过程中放在这一轮目录里的标记文件：写完、自检通过才删。下次导出时，带着它、而且写下超过 STALE_MS 的目录是半截的一轮，删掉 */
export const WRITING_MARK = '.ob-writing';
const MARK_TEXT = 'OB-Recover 正在写这一轮。写完、自检通过后会删掉这个文件；它还在，说明这一轮是半截的，别拿去复放，下次导出时会删掉这个目录。\n';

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

export type WriteOutcome = { ok: true; files: number } | { ok: false; why: string; timedOut: boolean; removed: boolean };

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

async function listNames(dir: WDir): Promise<string[]> {
  const out: string[] = [];
  for await (const [name] of dir.entries()) out.push(name);
  return out.sort();
}

/**
 * 写完自检：目录里正好是这几个文件（mark 为 true 时另有标记文件），每个读回来的字节数、sha256 与内存里的一致
 * （内存里的：按文件内容现算一遍，也要等于导出时算的 f.sha256）。返回不对的地方，空数组就是通过
 */
export async function checkRound(dir: WDir, files: RoundFileLike[], mark: boolean): Promise<string[]> {
  const problems: string[] = [];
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
 * 在 parent 下建 name 目录，写这一轮。顺序：标记文件 → 各文件（round.json 最后，见 writeOrder）→ 自检（带着标记）→ 删标记 → 再看一遍目录正好五个文件。
 * 任何一步出错、核对不上、超时：删掉 name 目录（删也限时）。删不掉时标记文件还在，下次 sweepHalfRounds 删
 */
export async function writeRound(parent: WDir, name: string, files: RoundFileLike[], stepMs = STEP_MS): Promise<WriteOutcome> {
  const step = <T>(p: Promise<T>, what: string) => withTimeout(p, stepMs, what);
  let why: string | null = null;
  let timedOut = false;
  try {
    const out = await step(parent.getDirectoryHandle(name, { create: true }), '建目录 ' + name);
    await step(writeText(out, WRITING_MARK, MARK_TEXT), '写标记文件');
    for (const f of writeOrder(files)) {
      if (!(await step(writeAndCheck(out, f), '写 ' + f.name))) { why = '写完读回来核对不上：' + f.name; break; }
    }
    if (!why) {
      const problems = await step(checkRound(out, files, true), '写完自检');
      if (problems.length) why = '写完自检不过：' + problems.join('；');
    }
    if (!why) {
      await step(out.removeEntry(WRITING_MARK), '删标记文件');
      const names = await step(listNames(out), '写完再看一遍目录');
      const want = files.map((f) => f.name).sort();
      if (JSON.stringify(names) !== JSON.stringify(want)) why = '写完自检不过：目录里是 ' + names.join('、') + '，应该正好是 ' + want.join('、');
    }
  } catch (e) {
    timedOut = e instanceof StepTimeout;
    why = timedOut ? (e as Error).message + '（停在这一步）' : '写的时候出错：' + (e instanceof Error ? e.message : String(e));
  }
  if (!why) return { ok: true, files: files.length };
  const removed = await withTimeout(parent.removeEntry(name, { recursive: true }), stepMs, '删半截目录').then(() => true, () => false);
  return { ok: false, why, timedOut, removed };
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
    const at = await withTimeout(d.h.getFileHandle(WRITING_MARK).then((fh) => fh.getFile()), stepMs, '看标记').then((f) => f.lastModified, () => null);
    if (at === null) continue;
    if (now - at < STALE_MS) { busy.push(d.name); continue; }
    const ok = await withTimeout(rounds.removeEntry(d.name, { recursive: true }), stepMs, '删半截目录').then(() => true, () => false);
    (ok ? removed : left).push(d.name);
  }
  return { removed, left, busy };
}
