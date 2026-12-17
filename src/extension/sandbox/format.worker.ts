/**
 * 格式化原始代码的 Worker（2026-12-07 gdtv，用户：点请求详情里调用栈的一行，「左边的代码出现的好慢，改进」）。
 *
 * 由沙箱页开（sandbox.ts）：在沙箱页自己的进程里，不占面板进程的内存（面板和它开的 Worker 共用一个进程的 4 GB，
 * gdtv 上点加密字段时那几个 Worker 加起来已经到 3.5 GB，再放一个 4.7 MB 脚本的格式化进去就满了，面板整个不答话）。
 * 面板经沙箱页交过去的 MessagePort 直接和它说话，不经过沙箱页的主线程：沙箱页生成一个大脚本的还原视图要占主线程十几秒，
 * 原来格式化排在它后面，点了 18 秒左栏才出来。
 *
 * 与沙箱页的 format 是同样的两步（parseCode + generateCodeWithLineOrigins），结果相同。
 * 收：{ port }（沙箱页交来，之后只在这个端口上收发）；端口上收 { id, source }，回 { id, ok, result | error }；接上端口时先回 { ready: true }
 */
import { parseCode } from '../../core/parser.js';
import { generateCodeWithLineOrigins } from '../../core/generator.js';
import { chunkStates } from '../devtools/highlight.js';

self.onmessage = (ev: MessageEvent) => {
  const port: MessagePort | undefined = ev.data?.port;
  if (!port) return;
  port.onmessage = (e: MessageEvent) => {
    const id = e.data?.id;
    const code = String(e.data?.source ?? '');
    try {
      const f = generateCodeWithLineOrigins(parseCode(code), code, { indent: '    ' });
      // posMap 的缓冲区直接转过去，不复制（4.7 MB 的脚本有 340 万个位置）
      port.postMessage({ id, ok: true, result: { code: f.code, lineOrigins: f.lineOrigins, posMap: f.positions, hl: chunkStates(f.code) } }, [f.positions.buffer]);
    } catch (err: any) {
      // 解析不了：沙箱页里也一样，面板改用简单格式化
      port.postMessage({ id, ok: false, error: err && err.message ? err.message : String(err) });
    }
  };
  port.postMessage({ ready: true });
};
