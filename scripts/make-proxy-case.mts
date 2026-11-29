// 生成 S 行受控页 test-pages/proxy-case.{js,html}（2026-11-29）。
//
// 从归档 run-20261128T0454Z/script.js 原样截取：
//   - _0xodf / _0x374d / _0x3a3a 与旋转表达式；
//   - _0x27a7e9 的对象字面量（319 个成员，只读代理映射）。
// 再追加一个仿 _0x45d93a 的函数；断点前不执行代理成员的动态解码调用。
//
// Run: npx tsx scripts/make-proxy-case.mts
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import vm from 'node:vm';
import { parse } from '@babel/parser';
import traverseModule from '@babel/traverse';
import * as t from '@babel/types';

const traverse = (traverseModule as any).default ?? traverseModule;
const ROOT = process.cwd();
const ARCHIVE = ROOT + '/test/fixtures/real-ob-sites/l1-qccqcc-hangzhou/run-20261128T0454Z/script.js';
const source = readFileSync(ARCHIVE, 'utf8');
const ast = parse(source, { sourceType: 'unambiguous', allowReturnOutsideFunction: true });
const body = ast.program.body;
const functionDecl = (name: string) => body.find((n: any) => n.type === 'FunctionDeclaration' && n.id?.name === name);
const odfVar = body.find((n: any) => n.type === 'VariableDeclaration' && n.declarations.some((d: any) => d.id?.name === '_0xodf'));
const decoder = functionDecl('_0x374d');
const provider = functionDecl('_0x3a3a');
const rotation = body.find((n: any) => n.type === 'ExpressionStatement' && n.start >= provider.end && source.slice(n.start, n.end).includes('_0x374d'));
let objectNode: any = null;
traverse(ast, {
  VariableDeclarator(p: any) {
    if (p.node.id?.name === '_0x27a7e9' && t.isObjectExpression(p.node.init)) objectNode = p.node.init;
  },
} as any);
if (!odfVar || !decoder || !provider || !rotation || !objectNode) throw new Error('archive pieces not found');

const decoderSource = [odfVar, decoder, provider, rotation].map((n: any) => source.slice(n.start, n.end)).join('\n');
const objectSource = source.slice(objectNode.start, objectNode.end);

const bodyTail = [
  '(function () {',
  '  var _0x28f994 = _0x374d;',
  'var _0x27a7e9 = ' + objectSource + ';',
  '// 仿 _0x45d93a：方法名 _0x28b023(693,"kFL$") 在断点所在行之后才会执行。',
  'var _0x45d93a = function (_0x1906cc, _0x35f4f4) {',
  '  var _0x28b023 = _0x28f994;',
  '  var _0x4bb30e = _0x1906cc;',
  '  var _0x59bf0d = _0x4bb30e + ":" + _0x35f4f4;',
  '  return {',
  '    proxyCmp: _0x27a7e9[_0x28b023(693, "kFL$")]("MEZsE", _0x4bb30e),',
  '    proxyEq: _0x27a7e9.MiVhO(_0x35f4f4, 41),',
  '    proxySum: _0x27a7e9.IFSKs(_0x35f4f4, 1),',
  '    proxyCall: _0x27a7e9.CNBgI(parseInt, "42"),',
  '    joined: _0x59bf0d',
  '  };',
  '};',
  'window.runP = function () {',
  '  var _0x59bf0d = _0x45d93a("MEZsE", 41);',
  '  window.__pResult = JSON.stringify(_0x59bf0d);',
  '  return window.__pResult;',
  '};',
  '})();',
  '',
].join('\n');

const out = decoderSource + '\n' + bodyTail;
writeFileSync(ROOT + '/test-pages/proxy-case.js', out);
writeFileSync(ROOT + '/test-pages/proxy-case.html', '<!doctype html>\n<html><head><meta charset="utf-8"><title>proxy-case</title></head>\n<body>\n<p>S 受控页：代理函数还原（断点在动态方法名解码调用之前）</p>\n<script src="proxy-case.js"></script>\n</body></html>\n');

// 生成时独立执行一遍：对象初始化、函数调用和页面结果必须在 node:vm 中成立。
const ctx: any = { window: null, JSON, parseInt, String, Number, Math };
ctx.window = ctx;
vm.createContext(ctx);
vm.runInContext(out, ctx);
const result = vm.runInContext('runP()', ctx);
const expected = { proxyCmp: false, proxyEq: true, proxySum: 42, proxyCall: 42, joined: 'MEZsE:41' };
console.log(JSON.stringify({
  archiveSha256: createHash('sha256').update(source).digest('hex'),
  scriptBytes: Buffer.byteLength(out, 'utf8'),
  objectChars: objectSource.length,
  result: JSON.parse(result),
  expected,
}, null, 2));
