/**
 * 2026-12-08 用户（第 2 条，沙箱 CSP 收窄）：sandbox.html 的 CSP 不放 'unsafe-inline'。
 * sandbox.ts 的 evalInFreshFrame 建一次性 srcdoc iframe，里面有一段内联脚本（收到代码就 eval、把结果发回），
 * T（断点处沙箱预解码）和「导出代码」的核对运行都靠它。srcdoc 继承父页的 CSP，所以这段脚本只靠它的 sha256 放行。
 * hash 不手抄：构建时（vite.config.ts）从 sandbox.ts 里那段脚本的原文算出来，替换 manifest.json 里的占位符。
 * test/sandbox-csp-hash.test.ts 另外独立从 sandbox.ts 重算一遍，和构建出的 manifest 比对。
 */
import { createHash } from 'node:crypto';

/** src/extension/manifest.json 里沙箱 CSP 的占位符，构建时换成那段脚本的 'sha256-…' */
export const FRAME_SCRIPT_HASH_PLACEHOLDER = "'sha256-FILLED-BY-BUILD'";

/** 从 sandbox.ts 的源码取 srcdoc 里那段内联脚本的原文（浏览器按 <script> 与 </script> 之间的字符算 hash）。不是正好一段就抛错 */
export function sandboxFrameScript(sandboxTs: string): string {
  const docs = [...sandboxTs.matchAll(/\.srcdoc = '([^'\n]*)';/g)].map((m) => m[1].split('<\\/script>').join('</script>'));
  if (docs.length !== 1) throw new Error('sandbox.ts 里应当正好有一处 frame.srcdoc = \'…\'，现在有 ' + docs.length + ' 处');
  const scripts = [...docs[0].matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
  if (scripts.length !== 1) throw new Error('srcdoc 里应当正好有一段内联脚本，现在有 ' + scripts.length + ' 段');
  if (/\\/.test(scripts[0])) throw new Error('srcdoc 里的内联脚本含反斜杠：源码里的原文和浏览器看到的字符会不一样，这里算不准 hash');
  return scripts[0];
}

/** CSP 的 hash 源：'sha256-<base64>'，按 UTF-8 算 */
export function cspHash(script: string): string {
  return "'sha256-" + createHash('sha256').update(script, 'utf8').digest('base64') + "'";
}

/** 把 manifest.json 原文里的占位符换成那段脚本的 hash；占位符不是正好一处就抛错 */
export function fillSandboxCsp(manifestText: string, sandboxTs: string): string {
  const n = manifestText.split(FRAME_SCRIPT_HASH_PLACEHOLDER).length - 1;
  if (n !== 1) throw new Error('manifest.json 里应当正好有一处 ' + FRAME_SCRIPT_HASH_PLACEHOLDER + '，现在有 ' + n + ' 处');
  return manifestText.replace(FRAME_SCRIPT_HASH_PLACEHOLDER, cspHash(sandboxFrameScript(sandboxTs)));
}
