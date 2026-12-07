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
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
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
const subdirs = (h) => h.name === "js_reverse_cache" ? ["ruishu", "rounds"] : ["js_reverse_cache", "ruishu", "rounds"];
function render() {
  const s = $("summary");
  s.className = "";
  s.textContent = "";
  if (!round) {
    s.className = "muted";
    s.textContent = "等面板把这一轮交过来……";
    return;
  }
  const j = round.json;
  const line = (k, v) => {
    const d = el("div", "row");
    d.append(el("span", "muted", k + "："), el("code", "", v));
    s.append(d);
  };
  line("页面", j.url + "（返回 " + j.status + "）");
  line("抓到的时间", new Date(j.capturedAt).toLocaleString());
  line("挑战 JS", j.challengeJs);
  line("入口", j.entry ?? "（没有，iv8 会跳过入口调用）");
  line("种子 Cookie", j.seedCookies.length ? j.seedCookies.map((c) => c.name + "（" + c.valueChars + " 个字符）").join("、") : "（没有）");
  const notes = $("notes");
  notes.textContent = "";
  for (const n of round.notes) notes.append(el("div", "row warn", n));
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
  const t = $("target");
  t.textContent = "";
  if (root) t.append(el("span", "muted", "写到："), el("code", "", [root.name, ...subdirs(root), round.dir].join("/") + "/"));
  else t.append(el("span", "muted", "先选项目目录（例如 iv8 的 main.py 所在的目录）。会写到它下面的 js_reverse_cache/ruishu/rounds/" + round.dir + "/"));
  $("btn-write").disabled = !root || busy;
  $("btn-pick").disabled = busy;
}
function say(cls, text) {
  const d = el("div", "row " + cls, text);
  $("result").append(d);
  return d;
}
async function exists(dir, name) {
  try {
    await dir.getDirectoryHandle(name);
    return true;
  } catch {
    return false;
  }
}
async function writeFile(dir, f) {
  const fh = await dir.getFileHandle(f.name, { create: true });
  const w = await fh.createWritable();
  await w.write(f.text);
  await w.close();
  const buf = await (await fh.getFile()).arrayBuffer();
  return buf.byteLength === f.bytes && hex(await crypto.subtle.digest("SHA-256", buf)) === f.sha256;
}
async function exportNow() {
  if (!round || !root || busy) return;
  busy = true;
  render();
  $("result").textContent = "";
  try {
    const h = root;
    if (await h.queryPermission({ mode: "readwrite" }) !== "granted" && await h.requestPermission({ mode: "readwrite" }) !== "granted") {
      say("bad", "没有得到这个目录的写权限，没写");
      return;
    }
    let dir = root;
    for (const s of subdirs(root)) dir = await dir.getDirectoryHandle(s, { create: true });
    let name = round.dir;
    for (let n = 2; await exists(dir, name); n++) name = round.dir + "-" + n;
    const out = await dir.getDirectoryHandle(name, { create: true });
    const bad = [];
    for (const f of round.files) if (!await writeFile(out, f)) bad.push(f.name);
    const rel = [...subdirs(root), name].join("/");
    if (bad.length) {
      say("bad", "写完读回来核对不上：" + bad.join("、"));
      return;
    }
    say("ok", "已写入 " + root.name + "/" + rel + "/，" + round.files.length + " 个文件，读回来核对字节数和 sha256 都一致");
    say("warn", "round.secret.json 含种子 Cookie 的原值（凭据），别随目录一起分享");
    const cmd = el("div", "row");
    cmd.append(el("span", "muted", "在 " + root.name + " 目录里运行："), el("code", "", "python main.py --round " + rel));
    $("result").append(cmd);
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
window.addEventListener("message", (e) => {
  if (e.origin !== location.origin || e.source !== window.opener) return;
  const d = e.data;
  if (d?.type !== "ob-ruishu-export-round" || !d.round) return;
  round = d.round;
  $("result").textContent = "";
  render();
});
void (async () => {
  root = await loadRoot();
  render();
  window.opener?.postMessage({ type: "ob-ruishu-export-ready" }, location.origin);
})();
