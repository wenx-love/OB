// I1/I2 离线装置的页面环境：一个「什么属性都有、什么都能调用」的替身，用来让 qccqcc 归档脚本在 node:vm 中尽量多地执行。
// 传给替身的函数参数会被立即调用（模拟 $(fn)、事件回调、定时器），异常就地吞掉，并设有调用预算。
// 这只是执行环境，不是参考答案：返回值、调用位置都来自脚本自己的真实执行。
import vm from 'node:vm';

export const GLOBAL_NAMES = ['document', 'navigator', 'location', 'jQuery', '$', 'localStorage', 'sessionStorage', 'history',
  'XMLHttpRequest', 'FormData', 'Image', 'HTMLElement', 'Element', 'Node', 'Event', 'CustomEvent', 'MutationObserver',
  'setTimeout', 'setInterval', 'clearTimeout', 'clearInterval', 'requestAnimationFrame', 'getComputedStyle', 'screen',
  'alert', 'confirm', 'Blob', 'File', 'FileReader', 'URL', 'ActiveXObject', 'define', 'plupload', 'mOxie', 'moxie', 'o', 'layer', 'template',
  'addEventListener', 'removeEventListener', 'attachEvent', 'innerWidth', 'innerHeight', 'pageXOffset', 'pageYOffset', 'scrollTo', 'open', 'top', 'parent', 'frames', 'opener', 'event', 'external', 'DOMParser', 'performance'];

export function makeEnv({ budget = 300000, extraGlobals = [] } = {}) {
  let calls = 0;
  let depth = 0;
  const stubs = new WeakSet();
  const invoked = new WeakSet();
  const errors = [];
  const call = (fn, self, args) => {
    if (invoked.has(fn) || depth > 12) return;
    invoked.add(fn);
    depth++;
    try { fn.apply(self, args); } catch (e) { if (errors.length < 50) errors.push(String(e && e.message || e).slice(0, 160)); } finally { depth--; }
  };
  const make = () => {
    const cache = new Map();
    const target = function () {};
    const p = new Proxy(target, {
      get(_t, k) {
        if (k === Symbol.toPrimitive) return (hint) => (hint === 'number' ? 0 : '');
        if (k === 'then' || k === Symbol.iterator || k === Symbol.asyncIterator) return undefined;
        if (k === 'length') return 0;
        if (k === 'prototype') return target.prototype;
        if (k === 'toString' || k === 'valueOf') return () => '';
        if (!cache.has(k)) cache.set(k, make());
        return cache.get(k);
      },
      set(_t, k, v) { cache.set(k, v); return true; },
      has() { return true; },
      apply(_t, self, args) {
        if (++calls > budget) throw new Error('stub call budget exhausted');
        for (const a of args) if (typeof a === 'function' && !stubs.has(a)) call(a, p, [make(), make(), make()]);
        return make();
      },
      construct() { if (++calls > budget) throw new Error('stub call budget exhausted'); return make(); },
    });
    stubs.add(p);
    return p;
  };
  const sandbox = {};
  const ctx = vm.createContext(sandbox);
  const g = vm.runInContext('this', ctx);
  g.window = g; g.self = g; g.globalThis = g;
  for (const n of [...GLOBAL_NAMES, ...extraGlobals]) g[n] = make();
  g.console = { log() {}, warn() {}, error() {}, info() {}, debug() {} };
  return { ctx, global: g, errors, stats: () => ({ calls }) };
}
