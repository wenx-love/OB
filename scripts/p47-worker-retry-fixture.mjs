// Prepare a disposable unpacked extension for a real DevTools Worker retry.
// Usage: node scripts/p47-worker-retry-fixture.mjs <new-directory>
import { cpSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root = fileURLToPath(new URL('../', import.meta.url));
if (!process.argv[2]) throw new Error('Specify a new directory for the fixture');
const dir = path.resolve(process.argv[2]);
mkdirSync(dir);
const ext = path.join(dir, 'extension');
cpSync(path.join(root, 'dist'), ext, { recursive:true });
const asset = readdirSync(path.join(ext,'assets')).filter(f => /^decoder-analysis\.worker-.*\.js$/.test(f));
if (asset.length !== 1) throw new Error('Expected one production module Worker');
cpSync(path.join(root, 'scripts/p47-panel-worker-retry-probe.js'), path.join(ext, 'qa-probe.js'));
const panel = path.join(ext,'panel.html');
writeFileSync(panel, readFileSync(panel,'utf8').replace(/<head>/i, '<head><script src="qa-probe.js"></script>'));
writeFileSync(path.join(ext,'qa-first-worker.js'), "import './qa-fault.js';\nimport './assets/" + asset[0] + "';\n");
writeFileSync(path.join(ext,'qa-fault.js'), `self.addEventListener('message', event => {
  if (event.data.scriptUrl?.endsWith('/unified-view.js')) {
    event.stopImmediatePropagation();
    throw new Error('P47 controlled native error');
  }
});\n`);
writeFileSync(path.join(dir,'unified-view.html'), `<!doctype html><meta charset="utf-8"><title>OB-Recover Worker retry</title>
<button id="load-worker-fixture">Load controlled script</button>
<script>document.querySelector('button').onclick = function () {
  this.disabled=true;
  const script=document.createElement('script'); script.src='unified-view.js'; document.head.appendChild(script);
};</script>`);
cpSync(path.join(root,'test-pages/unified-view.js'),path.join(dir,'unified-view.js'));
console.log(JSON.stringify({ extension:ext, fixture:path.join(dir,'unified-view.html'), asset:asset[0] }));
