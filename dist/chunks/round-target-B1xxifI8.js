const ROUND_FILE = {
  /** 412 的响应体原样（原来叫 seed.html） */
  html: "412返回的HTML.html",
  /** 412 的返回头，Set-Cookie 的值打了码（原来叫 seed.header） */
  header: "412返回头.txt",
  /** 412 页 r='m' 外链的源码，同一次加载拿到的（原来叫 challenge.js） */
  bundle: "挑战JS.js",
  /** 这一轮的元数据，没有 Cookie 原值；iv8 有它才复放，所以最后写（原来叫 round.json） */
  meta: "这一轮的说明.json",
  /** 种子 Cookie 的原值（凭据）（原来叫 round.secret.json） */
  secret: "种子Cookie值-含凭据.json"
};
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
  credentialWarning as c,
  exportTarget as e,
  writeOrder as w
};
