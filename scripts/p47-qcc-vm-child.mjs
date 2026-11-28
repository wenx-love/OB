// I1/I2 离线装置的被调试端：在 node:vm 中执行 qccqcc 归档脚本。由 p47-qcc-offline-capture.mts 以 --inspect-brk 启动。
// 两处 debugger 语句是给父进程的同步点：第一处之前脚本已编译（父进程拿到 scriptId 后布点），第二处在脚本执行完之后（父进程停止捕获并收集记录）。
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { makeEnv } from './p47-qcc-vm-env.mjs';

const [file, url] = process.argv.slice(2);
const source = readFileSync(file, 'utf8');
const env = makeEnv({ extraGlobals: ['qccppm'] });
const script = new vm.Script(source, { filename: url });
debugger; // ARM
const t0 = Date.now();
let runError = null;
try { script.runInContext(env.ctx); } catch (e) { runError = String(e && e.message || e); }
globalThis.__qccRun = { runMs: Date.now() - t0, runError, callbackErrors: env.errors.length, callbackErrorSample: env.errors.slice(0, 5), stubCalls: env.stats().calls };
debugger; // DONE
