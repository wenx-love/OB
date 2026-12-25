import { w as writeOrder, R as ROUND_FILE, S as SCRIPT_FILE_RE, O as ONE_PAGE, b as badDirName, e as exportTarget, c as credentialWarning } from "./chunks/round-target-BSHv1wsf.js";
const STEP_MS = 3e4;
const WRITE_TOGETHER = 16;
const STALE_MS = 5 * 6e4;
const WRITING_MARK = ".ob-writing";
const ROUND_FILES = [ROUND_FILE.html, ROUND_FILE.header, ROUND_FILE.meta, ROUND_FILE.secret, ROUND_FILE.readme];
function markText(now) {
  return now + "\nOB-Recover 正在写这一轮。写完、自检通过后会删掉这个文件；它还在，说明这一轮是半截的，别拿去复放，下次导出时会删掉这个目录。\n";
}
const isNamed = (e, name) => !!e && typeof e === "object" && e.name === name;
class StepTimeout extends Error {
  constructor(what, ms) {
    super(what + " 超过 " + Math.round(ms / 1e3) + " 秒没完成");
    this.what = what;
    this.ms = ms;
  }
}
function withTimeout(p, ms, what) {
  return new Promise((ok, bad) => {
    const t = setTimeout(() => bad(new StepTimeout(what, ms)), ms);
    p.then((v) => {
      clearTimeout(t);
      ok(v);
    }, (e) => {
      clearTimeout(t);
      bad(e);
    });
  });
}
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
async function sha256Hex(data) {
  return hex(await globalThis.crypto.subtle.digest("SHA-256", data));
}
const utf8 = (s) => new TextEncoder().encode(s);
async function writeText(dir, name, text) {
  const fh = await dir.getFileHandle(name, { create: true });
  const w = await fh.createWritable();
  await w.write(text);
  await w.close();
}
async function writeAndCheck(dir, f) {
  await writeText(dir, f.name, f.text);
  const buf = await (await (await dir.getFileHandle(f.name)).getFile()).arrayBuffer();
  return buf.byteLength === f.bytes && await sha256Hex(buf) === f.sha256;
}
async function writeTogether(dir, files, ms, wrote) {
  const writing = /* @__PURE__ */ new Set(), failed = /* @__PURE__ */ new Map();
  let next = 0, moved = () => void 0;
  for (; ; ) {
    while (!failed.size && next < files.length && writing.size < WRITE_TOGETHER) {
      const i = next++;
      writing.add(i);
      void writeAndCheck(dir, files[i]).then((same) => {
        if (same) wrote();
        else failed.set(i, {});
      }, (error) => {
        failed.set(i, { error });
      }).then(() => {
        writing.delete(i);
        moved();
      });
    }
    if (!writing.size) break;
    const stuck = await new Promise((ok) => {
      const t = setTimeout(() => ok(true), ms);
      moved = () => {
        clearTimeout(t);
        ok(false);
      };
    });
    if (!stuck) continue;
    for (const i of writing) failed.set(i, { error: new StepTimeout("写 " + files[i].name, ms) });
    break;
  }
  if (!failed.size) return null;
  const first = Math.min(...failed.keys()), f = failed.get(first);
  if ("error" in f) throw f.error;
  return "写完读回来核对不上：" + files[first].name;
}
async function listNames(dir) {
  const out = [];
  for await (const [name] of dir.entries()) out.push(name);
  return out.sort();
}
function notARound(files) {
  const names = files.map((f) => f.name);
  const seed = !names.includes(ROUND_FILE.html) && !names.includes(ROUND_FILE.header) && (names.includes(ROUND_FILE.seedHtml) || names.includes(ROUND_FILE.seedHeader));
  const always = seed ? [ROUND_FILE.seedHtml, ROUND_FILE.seedHeader, ...ROUND_FILES.slice(2)] : [...ROUND_FILES];
  const fixed = [...always, ROUND_FILE.html2, ROUND_FILE.header2];
  const scripts = names.filter((n) => !fixed.includes(n) && SCRIPT_FILE_RE.test(n));
  const nums = scripts.map((n) => SCRIPT_FILE_RE.exec(n)[1]);
  const stage2 = [ROUND_FILE.html2, ROUND_FILE.header2].filter((n) => names.includes(n));
  const missing = always.filter((n) => !names.includes(n));
  if (!nums.includes("001")) missing.push("第 1 段的脚本（001_…）");
  if (stage2.length === 1) missing.push(stage2[0] === ROUND_FILE.html2 ? ROUND_FILE.header2 : ROUND_FILE.html2);
  const extra = names.filter((n) => !fixed.includes(n) && !SCRIPT_FILE_RE.test(n));
  if (!stage2.length && !seed) extra.push(...scripts.filter((n) => SCRIPT_FILE_RE.exec(n)[1] !== "001"));
  const dup = [...new Set(names.filter((n, i) => names.indexOf(n) !== i))];
  const dupNum = [...new Set(nums.filter((x, i) => nums.indexOf(x) !== i))].filter((x) => !dup.some((n) => n.startsWith(x + "_")));
  if (!missing.length && !extra.length && !dup.length && !dupNum.length) return null;
  return [
    missing.length ? "缺 " + missing.join("、") : "",
    extra.length ? "多出 " + extra.join("、") : "",
    dup.length ? "重名 " + dup.join("、") : "",
    dupNum.length ? "脚本编号重了 " + dupNum.join("、") : ""
  ].filter(Boolean).join("；");
}
async function checkRound(dir, files, mark) {
  const problems = [];
  const bad = notARound(files);
  if (bad) problems.push("交来的不是一轮的文件（" + bad + "）");
  const want = files.map((f) => f.name);
  const names = await listNames(dir);
  const missing = want.filter((n) => !names.includes(n));
  const extra = names.filter((n) => !want.includes(n) && !(n === WRITING_MARK));
  if (missing.length) problems.push("缺 " + missing.join("、"));
  if (extra.length) problems.push("多出 " + extra.join("、"));
  for (const f of files) {
    if (missing.includes(f.name)) continue;
    const buf = await (await (await dir.getFileHandle(f.name)).getFile()).arrayBuffer();
    const disk = await sha256Hex(buf);
    const mem = await sha256Hex(utf8(f.text));
    if (mem !== f.sha256) problems.push(f.name + " 内存里的内容和导出时算的 sha256 对不上");
    if (buf.byteLength !== utf8(f.text).length || disk !== mem) {
      problems.push(f.name + " 盘上 " + buf.byteLength + " 字节、sha256 " + disk.slice(0, 12) + "…，内存里 " + utf8(f.text).length + " 字节、" + mem.slice(0, 12) + "…");
    }
  }
  return problems;
}
async function writeRound(parent, name, files, stepMs = STEP_MS, now = Date.now(), onFile) {
  const step = (p, what) => withTimeout(p, stepMs, what);
  const bad = notARound(files);
  if (bad) return { ok: false, why: "交来的不是一轮的文件（" + bad + "），一个都没写", timedOut: false, removed: false, left: "none" };
  let why = null;
  let timedOut = false;
  let out = null;
  let mine = false;
  let removingMark = false;
  let done = 0;
  const wrote = () => onFile?.(++done);
  try {
    out = await step(parent.getDirectoryHandle(name, { create: true }), "建目录 " + name);
    const before = await step(listNames(out), "看目录是不是空的");
    if (before.length) {
      return { ok: false, why: "目录 " + name + " 里原来就有东西（" + before.join("、") + "），可能是另一个导出窗口在写同名的一轮；没写，也没删", timedOut: false, removed: false, left: "untouched" };
    }
    mine = true;
    await step(writeText(out, WRITING_MARK, markText(now)), "写标记文件");
    const order = writeOrder(files);
    const tail = /* @__PURE__ */ new Set([ROUND_FILE.secret, ROUND_FILE.readme, ROUND_FILE.meta]);
    const page = order.filter((f) => !tail.has(f.name));
    why = await writeTogether(out, page, stepMs, wrote);
    for (const f of order.filter((x) => tail.has(x.name))) {
      if (why) break;
      if (!await step(writeAndCheck(out, f), "写 " + f.name)) why = "写完读回来核对不上：" + f.name;
      else wrote();
    }
    if (!why) {
      const problems = await step(checkRound(out, files, true), "写完自检");
      if (problems.length) why = "写完自检不过：" + problems.join("；");
    }
    if (!why) {
      removingMark = true;
      await step(out.removeEntry(WRITING_MARK), "删标记文件");
      removingMark = false;
      const names = await step(listNames(out), "写完再看一遍目录");
      const want = files.map((f) => f.name).sort();
      if (JSON.stringify(names) !== JSON.stringify(want)) why = "写完自检不过：目录里是 " + names.join("、") + "，应该正好是 " + want.join("、");
    }
  } catch (e) {
    timedOut = e instanceof StepTimeout;
    why = timedOut ? e.message + "（停在这一步）" : "写的时候出错：" + (e instanceof Error ? e.message : String(e));
  }
  if (!why) return { ok: true, files: files.length };
  if (!mine) return { ok: false, why, timedOut, removed: false, left: out ? "untouched" : "none" };
  const removed = await withTimeout(parent.removeEntry(name, { recursive: true }), stepMs, "删半截目录").then(() => true, (e) => isNamed(e, "NotFoundError"));
  if (removed) return { ok: false, why, timedOut, removed };
  if (timedOut && removingMark) return { ok: false, why, timedOut, removed, left: "unmarked" };
  const marked = await withTimeout(out.getFileHandle(WRITING_MARK), stepMs, "看标记").then(() => true, () => false);
  return { ok: false, why, timedOut, removed, left: marked ? "marked" : "unmarked" };
}
async function markedAt(fh) {
  const f = await fh.getFile();
  const m = /^(\d{10,})\n/.exec(new TextDecoder().decode(await f.arrayBuffer()));
  return m ? Number(m[1]) : f.lastModified;
}
async function sweepHalfRounds(rounds, stepMs = STEP_MS, now = Date.now()) {
  const removed = [], left = [], busy2 = [];
  const dirs = [];
  try {
    await withTimeout((async () => {
      for await (const [name, h] of rounds.entries()) if (h.kind === "directory") dirs.push({ name, h });
    })(), stepMs, "列出 rounds 目录");
  } catch {
    return { removed, left, busy: busy2 };
  }
  for (const d of dirs) {
    const at = await withTimeout(d.h.getFileHandle(WRITING_MARK).then(markedAt), stepMs, "看标记").then((t) => t, () => null);
    if (at === null) continue;
    if (now - at < STALE_MS) {
      busy2.push(d.name);
      continue;
    }
    const ok = await withTimeout(rounds.removeEntry(d.name, { recursive: true }), stepMs, "删半截目录").then(() => true, (e) => isNamed(e, "NotFoundError"));
    (ok ? removed : left).push(d.name);
  }
  return { removed, left, busy: busy2 };
}
function dirExists(parent, name, stepMs = STEP_MS) {
  return withTimeout(parent.getDirectoryHandle(name).then(() => true, (e) => isNamed(e, "TypeMismatchError")), stepMs, "查目录 " + name);
}
const EXPORT_LOCK = "ob-recover-ruishu-export";
async function withExportLock(locks, fn) {
  if (!locks) {
    await fn();
    return true;
  }
  return locks.request(EXPORT_LOCK, { ifAvailable: true }, async (lock) => {
    if (!lock) return false;
    await fn();
    return true;
  });
}
let round = null;
let root = null;
let busy = false;
const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== void 0) e.textContent = text;
  return e;
};
const DB = "ob-ruishu-export", STORE = "kv", KEY = "root";
function db() {
  return new Promise((ok, bad) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE);
    r.onsuccess = () => ok(r.result);
    r.onerror = () => bad(r.error);
  });
}
async function loadRoot() {
  try {
    const d = await db();
    return await new Promise((ok) => {
      const q = d.transaction(STORE).objectStore(STORE).get(KEY);
      q.onsuccess = () => ok(q.result ?? null);
      q.onerror = () => ok(null);
    });
  } catch {
    return null;
  }
}
async function saveRoot(h) {
  const d = await db();
  await new Promise((ok, bad) => {
    const t = d.transaction(STORE, "readwrite");
    t.objectStore(STORE).put(h, KEY);
    t.oncomplete = () => ok();
    t.onerror = () => bad(t.error);
  });
}
let none = null;
let typed = null;
const dirName = () => (typed ?? round?.dir ?? "").trim();
function renderTarget() {
  const why = round ? badDirName(dirName()) : null;
  $("root-name").textContent = (root ? root.name : "项目目录") + "/";
  const input = $("dir-name");
  input.disabled = !round || busy;
  input.setAttribute("aria-invalid", String(!!why));
  const hint = $("dir-hint");
  hint.className = why ? "bad" : "muted";
  hint.textContent = why ?? (round && !root ? "先选项目目录（例如 iv8 的 main.py 所在的目录），会写到它下面" : "");
  $("btn-write").disabled = !round || !root || busy || !!why;
  $("btn-pick").disabled = busy;
}
function render() {
  const s = $("summary");
  s.className = "";
  s.textContent = "";
  if (!round) {
    s.className = none ? "bad" : "muted";
    s.textContent = none ? "这一轮导不出来：" + none : "等面板把这一轮交过来……";
    $("notes").textContent = "";
    $("files").hidden = true;
    $("dir-name").value = "";
    renderTarget();
    return;
  }
  const j = round.json;
  const line = (k, v) => {
    const d = el("div", "row");
    d.append(el("span", "muted", k + "："), el("code", "", v));
    s.append(d);
  };
  line("页面", j.url + "（返回 " + j.status.stage1 + "）");
  line("抓到的时间", new Date(j.capturedAt).toLocaleString());
  const is412 = j.status.stage1 === 412;
  const s2 = j.stage2, onePage = s2.state === "missing" && s2.why === ONE_PAGE;
  line(j.status.stage1 === 200 ? "保护脚本" : "挑战 JS", j.challengeJs);
  const more = j.stage1.scripts.length - 1, lost = j.stage1.dropped?.length ?? 0;
  if (!is412 && (onePage || more || lost)) line("这一页别的脚本", more + " 个" + (lost ? "，" + lost + " 个没导出" : "") + (j.stage1.truncated ? "，超过上限，见 " + ROUND_FILE.readme : ""));
  if (!onePage) line("第 2 段", s2.state === "missing" ? "没有：" + s2.why + "（只导出第 1 段，" + ROUND_FILE.meta + ' 里 stage2.state 是 "missing"）' : s2.url + "（返回 200，" + s2.scripts.length + " 个脚本" + (s2.dropped.length ? "，" + s2.dropped.length + " 个没导出" : "") + (s2.truncated ? "，超过上限，见 " + ROUND_FILE.readme : "") + "）");
  line(!is412 && s2.state === "missing" ? "看到的请求" : "第 2 段看到的请求", j.observedRequests.length + " 个（只有名字）");
  if (j.clickedRequest) line("点开的请求", j.clickedRequest.method + " " + j.clickedRequest.host + j.clickedRequest.path);
  const n = round.samples;
  if (n) line("接口样例", n.count ? n.count + " 条请求体、响应体原文" + (n.count > n.first ? "（" + n.first + " 个接口，" + (n.count - n.first) + " 个有两条）" : "") + "，在 " + ROUND_FILE.secret + " 里" + (n.cut ? "，" + n.cut + " 条没存全" : "") + (n.total > n.first ? "（返回 JSON 的接口共 " + n.total + " 个）" : "") : "没有");
  const a = round.analysis;
  if (a) line("签名和解密", a.signers || a.decrypts ? [a.signers ? a.signers + " 个签名函数" : "", a.decrypts ? a.decrypts + " 个解密函数" : ""].filter(Boolean).join("、") + "，在 " + ROUND_FILE.secret + " 里（含密钥）" : a.skipped?.length ? "没有带" : "没有带：先在面板里点开签名字段、加密的返回内容，再导出");
  for (const x of a?.skipped ?? []) line("没带的", x);
  line("入口", j.entry ?? (is412 ? "（没有，iv8 会跳过入口调用）" : "（没有，保护脚本自己启动）"));
  line("种子 Cookie", j.seedCookies.length ? j.seedCookies.map((c) => c.name + "（" + c.valueChars + " 个字符，" + (c.source === "request" ? "取自这次请求带的 Cookie" : is412 ? "取自 412 的 Set-Cookie" : "取自 Set-Cookie") + (c.accepted === false ? "，被浏览器拒收：已记录，复放时不使用" : "") + "）").join("、") : "（没有）");
  const notes = $("notes");
  notes.textContent = "";
  for (const n2 of round.notes) notes.append(el("div", "row " + (n2.startsWith("种子取自请求") ? "bad" : "warn"), n2));
  const table = $("files");
  const body = table.tBodies[0];
  body.textContent = "";
  for (const f of round.files) {
    const tr = document.createElement("tr");
    const tag = el("td");
    if (f.secret) tag.append(el("span", "tag", "含凭据"));
    tr.append(el("td", "", f.name), el("td", "num", f.bytes.toLocaleString()), Object.assign(el("td"), { title: f.sha256 }), tag);
    tr.children[2].append(el("code", "", f.sha256.slice(0, 16) + "…"));
    body.append(tr);
  }
  table.hidden = false;
  $("dir-name").value = typed ?? round.dir;
  renderTarget();
}
function say(cls, text) {
  const d = el("div", "row " + cls, text);
  $("result").append(d);
  return d;
}
async function exportNow() {
  const wanted = dirName();
  if (!round || !root || busy || badDirName(wanted)) return;
  busy = true;
  render();
  $("result").textContent = "";
  try {
    const h = root;
    if (await h.queryPermission({ mode: "readwrite" }) !== "granted" && await h.requestPermission({ mode: "readwrite" }) !== "granted") {
      say("bad", "没有得到这个目录的写权限，没写");
      return;
    }
    const r = round;
    const base = root;
    const got = await withExportLock(navigator.locks, async () => {
      let dir = base;
      for (const s of exportTarget(base.name, r.dir).subdirs) dir = await withTimeout(dir.getDirectoryHandle(s, { create: true }), STEP_MS, "打开目录 " + s);
      const swept = await sweepHalfRounds(dir);
      if (swept.removed.length) say("warn", "删掉了上次留下的半截目录：" + swept.removed.join("、"));
      if (swept.left.length) say("bad", "上次留下的半截目录删不掉：" + swept.left.join("、") + "，里面不是完整的一轮，别拿去复放");
      if (swept.busy.length) say("warn", swept.busy.join("、") + " 带着 5 分钟内放下的标记，可能另一个导出窗口还在写，没碰；它要是半截的，5 分钟后再导出时会删");
      let name = wanted;
      for (let n = 2; await dirExists(dir, name); n++) name = wanted + "-" + n;
      const t = exportTarget(base.name, name);
      const progress = say("muted", "");
      const show = (done) => {
        progress.textContent = "正在写入：" + done + "/" + r.files.length + " 个文件已写好。.js 文件要等安全软件查过，常要几秒到十几秒";
      };
      show(0);
      const res = await writeRound(dir, name, r.files, STEP_MS, Date.now(), show);
      progress.remove();
      if (!res.ok) {
        const at = base.name + "/" + t.rel + "/";
        const left = res.removed ? "。已删掉这个目录，没留半截的一轮" : res.left === "marked" ? "。这个目录没删掉：" + at + "，里面带着标记文件，是半截的一轮，别拿去复放；下次导出时（5 分钟以后）会删" : res.left === "unmarked" ? "。这个目录没删掉：" + at + "，里面已经没有标记文件，是不是完整的一轮说不准（删它的那一步还没返回），别拿去复放；下次导出不会自动删，请手动删掉" : res.left === "untouched" ? "。" + at + " 没动" : "";
        say("bad", "导出失败：" + res.why + (res.timedOut ? "。可能是杀毒软件在扫刚写的文件（Windows Defender 的云查询不通时会这样），过一会儿再导出一次" : "") + left);
        return;
      }
      say("ok", "已写入 " + base.name + "/" + t.rel + "/，" + r.files.length + " 个文件，读回来核对字节数和 sha256 都一致；写完自检：" + r.files.length + " 个文件都在、没有多的，sha256 与内存里的一致");
      say("warn", credentialWarning(r.files));
      if (r.json.status.stage1 === 412) {
        const cmd = el("div", "row");
        cmd.append(el("span", "muted", "在 " + t.runIn + "里运行："), el("code", "", t.cmd));
        $("result").append(cmd);
      }
    });
    if (!got) say("bad", "另一个导出窗口正在写一轮，这次没写：等它写完，再点「导出到这个目录」");
  } catch (e) {
    say("bad", "导出失败：" + (e instanceof Error ? e.message : String(e)));
  } finally {
    busy = false;
    render();
  }
}
$("btn-pick").addEventListener("click", async () => {
  try {
    const picker = window.showDirectoryPicker;
    if (typeof picker !== "function") {
      say("bad", "这个浏览器不支持选目录（showDirectoryPicker）");
      return;
    }
    root = await picker({ id: "ob-ruishu-rounds", mode: "readwrite" });
    await saveRoot(root);
    render();
  } catch (e) {
    if (!(e instanceof DOMException && e.name === "AbortError")) say("bad", "选目录失败：" + (e instanceof Error ? e.message : String(e)));
  }
});
$("btn-write").addEventListener("click", () => {
  void exportNow();
});
$("dir-name").addEventListener("input", () => {
  typed = $("dir-name").value;
  renderTarget();
});
window.addEventListener("beforeunload", (e) => {
  if (busy) {
    e.preventDefault();
    e.returnValue = "";
  }
});
window.addEventListener("message", (e) => {
  if (e.origin !== location.origin || e.source !== window.opener) return;
  const d = e.data;
  if (d?.type !== "ob-ruishu-export-round" && d?.type !== "ob-ruishu-export-none") return;
  if (busy) {
    say("warn", "正在写上一轮，写完再在面板里点一次「导出这一轮」");
    return;
  }
  if (d.type === "ob-ruishu-export-round" && d.round) {
    if (d.round.dir !== round?.dir) typed = null;
    round = d.round;
    none = null;
  } else {
    round = null;
    typed = null;
    none = d.why ?? "面板没给原因";
  }
  $("result").textContent = "";
  render();
});
void (async () => {
  root = await loadRoot();
  render();
  window.opener?.postMessage({ type: "ob-ruishu-export-ready" }, location.origin);
})();
