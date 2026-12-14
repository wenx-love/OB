const ROUND_FILE = {
  /** 412 的响应体原样（最早叫 seed.html） */
  html: "412.html",
  /** 412 的返回头，Set-Cookie 的值打了码（最早叫 seed.header） */
  header: "412.headers.txt",
  /** 第 2 段：接着那次加载返回的 200 的 HTML（只有文档的 HTML，不存接口的返回） */
  html2: "200.html",
  /** 第 2 段：200 的返回头，Set-Cookie 的值打了码 */
  header2: "200.headers.txt",
  /** 索引和元数据，没有 Cookie 原值；iv8 有它才复放，所以最后写 */
  meta: "round.json",
  /** Cookie 的原值（凭据），只在这个文件里 */
  secret: "round.secret.json",
  /** 给人看的说明：两段各有什么、第 2 段缺了为什么、截断了什么 */
  readme: "说明.md"
};
const BAD_NAME_CHARS = /[<>:"/\\|?*\u0000-\u001f\u007f]/g;
function scriptFileName(n, url) {
  let path = url;
  try {
    path = new URL(url).pathname;
  } catch {
    path = url.split(/[?#]/)[0];
  }
  let base = path.slice(path.lastIndexOf("/") + 1);
  try {
    base = decodeURIComponent(base);
  } catch {
  }
  base = base.replace(BAD_NAME_CHARS, "_").replace(/[. ]+$/, "");
  if (!base) base = "script";
  if (!/\.m?js$/i.test(base)) base += ".js";
  if (base.length > 100) {
    const ext = /\.m?js$/i.exec(base)[0];
    base = base.slice(0, 100 - ext.length) + ext;
  }
  return String(n).padStart(3, "0") + "_" + base;
}
const STAGE2_MAX_SCRIPTS = 20;
const STAGE2_MAX_BYTES = 20 * 1024 * 1024;
const STAGE2_WINDOW_MS = 6e4;
const STAGE2_CAP_COUNT = "第 2 段的脚本超过 " + STAGE2_MAX_SCRIPTS + " 个，没导出";
const STAGE2_CAP_BYTES = "第 2 段的脚本合起来超过 20 MB，没导出";
const SCRIPT_FILE_RE = /^(\d{3})_[^<>:"/\\|?*\u0000-\u001f\u007f]+\.m?js$/i;
function exportTarget(rootName, dir) {
  const inCache = rootName === "js_reverse_cache";
  const subdirs = inCache ? ["ruishu", "rounds"] : ["js_reverse_cache", "ruishu", "rounds"];
  return {
    subdirs,
    rel: [...subdirs, dir].join("/"),
    runIn: inCache ? "js_reverse_cache 的上一级目录" : rootName + " 目录",
    cmd: "python main.py --round js_reverse_cache/ruishu/rounds/" + dir
  };
}
function writeOrder(files) {
  return [...files.filter((f) => f.name !== ROUND_FILE.meta), ...files.filter((f) => f.name === ROUND_FILE.meta)];
}
function credentialWarning(files) {
  const names = files.filter((f) => f.secret).map((f) => f.name);
  return names.join("、") + " 含种子 Cookie 的原值（凭据），别随目录一起分享";
}
export {
  ROUND_FILE as R,
  SCRIPT_FILE_RE as S,
  STAGE2_WINDOW_MS as a,
  STAGE2_MAX_SCRIPTS as b,
  credentialWarning as c,
  STAGE2_MAX_BYTES as d,
  exportTarget as e,
  STAGE2_CAP_COUNT as f,
  STAGE2_CAP_BYTES as g,
  scriptFileName as s,
  writeOrder as w
};
