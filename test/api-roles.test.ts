// 语义还原：按加密库（CryptoJS / JSEncrypt）的参数约定起阅读名（2026-11-29 用户的真实案例）。
// Run: npx vitest run test/api-roles.test.ts
import { describe, it, expect } from 'vitest';
import vm from 'node:vm';
import { buildRestoredView } from '../src/core/restored-view.js';

const NL = String.fromCharCode(10);
const view = (source: string) => buildRestoredView({ scriptId: 's', url: '', source } as any, null);
const lineOf = (code: string, re: RegExp) => code.split(NL).find((l) => re.test(l)) ?? '';

// 用户贴出的那一段（解码后的写法），放进真实那样的外层 IIFE：_0x528173、_0x33afe2 是外层从未重新赋值的变量
const CASE = [
  '(function () {',
  '  var _0x28f994 = function () {};',
  '  var _0x528173 = "k16-fixed-key-xx", _0x33afe2 = "iv16-fixed-iv-xx";',
  '  var _0x2a5b01;',
  '  _0x2a5b01 = function (_0x3be236) {',
  '    var _0x1ed08c = _0x28f994;',
  '    var _0x500445 = CryptoJS.enc.Utf8.parse(_0x528173);',
  '    var _0x112ea0 = CryptoJS.enc.Utf8.parse(_0x33afe2);',
  '    var _0xb3b8df = CryptoJS.enc.Base64.stringify(CryptoJS.enc.Hex.parse(_0x3be236));',
  '    var _0x13737a = CryptoJS.lib.CipherParams.create({',
  '      ciphertext: CryptoJS.enc.Base64.parse(_0xb3b8df)',
  '    });',
  '    var _0x23c803 = CryptoJS.AES.decrypt(_0x13737a, _0x500445, {',
  '      iv: _0x112ea0,',
  '      mode: CryptoJS.mode.CBC,',
  '      padding: CryptoJS.pad.Pkcs7',
  '    });',
  '    return _0x23c803.toString(CryptoJS.enc.Utf8);',
  '  };',
  '  globalThis.out = _0x2a5b01("a1b2");',
  '})();',
].join(NL);

// 只用来核对「改名前后执行结果相同」的最小替身：每一步把参数拼进字符串
const STUB = `var CryptoJS = { enc: {}, lib: { CipherParams: { create: function (o) { return { ct: o.ciphertext }; } } }, mode: { CBC: 'CBC' }, pad: { Pkcs7: 'P7' },
  AES: { decrypt: function (c, k, cfg) { return { toString: function () { return 'dec(' + c.ct + ',' + k + ',' + cfg.iv + ',' + cfg.mode + ')'; } }; } } };
['Utf8', 'Hex', 'Base64'].forEach(function (n) { CryptoJS.enc[n] = { parse: function (s) { return n + '<' + s + '>'; }, stringify: function (w) { return n + '[' + w + ']'; } }; });`;
const run = (code: string) => { const c: any = {}; vm.createContext(c); vm.runInContext(STUB + NL + code, c); return c.out; };

describe('语义还原：CryptoJS.AES.decrypt 的 key、iv、密文', () => {
  it('用户的真实案例：key / iv / 密文及其来源都按参数约定起名，注释在行尾；key 的来源固定不变；执行结果不变', async () => {
    const v = await view(CASE);
    const c = v.code;
    expect(lineOf(c, /var key = /)).toMatch(/var key = CryptoJS\.enc\.Utf8\.parse\(keyText\); \/\/ 原名 _0x500445，按加密库的参数约定：CryptoJS\.AES\.decrypt 的 key（第 2 个参数）/);
    expect(lineOf(c, /keyText = "k16/)).toMatch(/原名 _0x528173，按加密库的参数约定：.*key（第 2 个参数） 经 CryptoJS\.enc\.Utf8\.parse 转换前的文本；外层变量，从未重新赋值，固定不变/);
    expect(lineOf(c, /var key = /)).toMatch(/；由固定不变的 _0x528173（外层变量）转换而来，每次调用都一样$/);
    expect(lineOf(c, /var ciphertextBase64 = /)).toMatch(/：CryptoJS\.AES\.decrypt 的密文（CipherParams 里的 ciphertext） 经 CryptoJS\.enc\.Base64\.parse 转换前的 Base64 串$/);
    expect(lineOf(c, /var iv = /)).toMatch(/var iv = CryptoJS\.enc\.Utf8\.parse\(ivText\); \/\/ 原名 _0x112ea0，按加密库的参数约定：CryptoJS\.AES\.decrypt 的 iv（配置 iv）/);
    expect(c).toMatch(/ivText = "iv16-fixed-iv-xx"/);
    expect(lineOf(c, /var cipherParams = /)).toMatch(/原名 _0x13737a，按加密库的参数约定：CryptoJS\.AES\.decrypt 的密文（第 1 个参数）（由 CryptoJS\.lib\.CipherParams\.create 包装的密文）/);
    expect(c).toMatch(/var ciphertextBase64 = CryptoJS\.enc\.Base64\.stringify\(CryptoJS\.enc\.Hex\.parse\(ciphertextHex\)\);/);
    expect(c).toContain('ciphertext: CryptoJS.enc.Base64.parse(ciphertextBase64)');
    expect(lineOf(c, /var decrypted = /)).toMatch(/原名 _0x23c803，按加密库的参数约定：CryptoJS\.AES\.decrypt 的结果（解密后的明文）/);
    expect(c).toMatch(/aesDecrypt = function \(ciphertextHex\)/);
    expect(c).toContain('iv: iv,');
    expect(c).toContain('CryptoJS.AES.decrypt(cipherParams, key, {');
    expect(c).toContain('globalThis.out = aesDecrypt("a1b2");');
    // 解码函数别名：解码调用都换成值以后没人用，从右栏删掉（2026-11-30 unused-alias），不会被按加密库约定改名
    expect(c).not.toContain('_0x1ed08c');
    expect(run(c)).toBe(run(CASE));
  });

  it('加密、哈希、HMAC：明文、key、结果各自起名', async () => {
    const src = ['(function () {', '  var _0xk = "0123456789abcdef";', '  globalThis.enc = function (_0xd) {', '    var _0xa = CryptoJS.enc.Utf8.parse(_0xk);', '    var _0xr = CryptoJS.AES.encrypt(_0xd, _0xa, { mode: CryptoJS.mode.ECB }).toString();', '    return _0xr;', '  };', '  globalThis.sig = function (_0xm, _0xs) {', '    var _0xh = CryptoJS.HmacSHA256(_0xm, _0xs);', '    var _0x5 = CryptoJS.MD5(_0xm);', '    return [_0xh, _0x5];', '  };', '})();'].join(NL);
    const c = (await view(src)).code;
    expect(c).toMatch(/globalThis\.enc = function \(plaintext\)/);
    expect(c).toMatch(/var key = CryptoJS\.enc\.Utf8\.parse\(keyText\);/);
    expect(c).toMatch(/var encrypted = CryptoJS\.AES\.encrypt\(plaintext, key/);
    expect(c).toMatch(/globalThis\.sig = function \(message, hmacKey\)/);
    expect(c).toMatch(/var hmac = CryptoJS\.HmacSHA256\(message, hmacKey\);/);
    expect(c).toMatch(/var md5Hash = CryptoJS\.MD5\(message\);/);
  });

  it('JSEncrypt：公钥、明文、密文', async () => {
    const src = ['(function () {', '  globalThis.rsa = function (_0xpk, _0xd) {', '    var _0xe = new JSEncrypt();', '    _0xe.setPublicKey(_0xpk);', '    var _0xo = _0xe.encrypt(_0xd);', '    return _0xo;', '  };', '})();'].join(NL);
    const c = (await view(src)).code;
    expect(c).toMatch(/function \(publicKey, plaintext\)/);
    expect(c).toMatch(/var rsa = new JSEncrypt\(\);/);
    expect(c).toMatch(/var encrypted = rsa\.encrypt\(plaintext\);/);
  });
});

describe('语义还原反例', () => {
  it('函数里有同名的局部 CryptoJS（不是库）：不起名', async () => {
    const src = ['(function () {', '  globalThis.f = function (_0xd, _0xk) {', '    var CryptoJS = { AES: { decrypt: function (a, b) { return a + b; } } };', '    return CryptoJS.AES.decrypt(_0xd, _0xk);', '  };', '})();'].join(NL);
    const c = (await view(src)).code;
    expect(c).toContain('function (_0xd, _0xk)');
    expect(c).not.toMatch(/按加密库的参数约定/);
  });

  it('同一个变量既当 key 又当明文：两个名字冲突，不起名', async () => {
    const src = ['(function () {', '  globalThis.f = function (_0xv) {', '    return CryptoJS.AES.encrypt(_0xv, _0xv);', '  };', '})();'].join(NL);
    const c = (await view(src)).code;
    expect(c).toContain('function (_0xv)');
  });

  it('key 由配置切片得到：只给直接作 key 的变量起名，不穿过切片把整个配置当成 key', async () => {
    const src = ['(function () {', '  var _0xcfg = "prefix-0123456789abcdef-suffix";', '  globalThis.f = function (_0xd) {', '    var _0xs = _0xcfg.slice(7, 23);', '    var _0xa = CryptoJS.enc.Utf8.parse(_0xs);', '    return CryptoJS.AES.encrypt(_0xd, _0xa);', '  };', '})();'].join(NL);
    const c = (await view(src)).code;
    expect(c).toMatch(/var key = CryptoJS\.enc\.Utf8\.parse\(keyText\);/);
    expect(c).toMatch(/var keyText = _0xcfg\.slice\(7, 23\);/);
    expect(c).toContain('var _0xcfg = "prefix-0123456789abcdef-suffix";');
  });
});

describe('语义还原：明文转换前的文本', () => {
  it('Utf8.parse(明文文本) 作明文：转换前的文本叫 plaintextStr', async () => {
    const src = ['(function () {', '  globalThis.f = function (_0xt) {', '    var _0xp = CryptoJS.enc.Utf8.parse(_0xt);', '    return CryptoJS.AES.encrypt(_0xp, "k");', '  };', '})();'].join(NL);
    const c = (await view(src)).code;
    expect(c).toMatch(/function \(plaintextStr\)/);
    expect(c).toMatch(/var plaintext = CryptoJS\.enc\.Utf8\.parse\(plaintextStr\);/);
  });
});

describe('定值（只赋一次值、整个页面期间不变）', () => {
  it('IIFE 里从未重新赋值的 key 文本是定值；形参、普通函数里的局部变量、脚本顶层变量都不算', async () => {
    const src = [
      'var _0xtop = "top-level-key-text";',
      '(function () {',
      '  var _0xk = ["a", "b"].join("");',
      '  globalThis.f = function (_0xd, _0xp) {',
      '    var _0xl = _0xp + "-local";',
      '    CryptoJS.AES.encrypt(_0xd, CryptoJS.enc.Utf8.parse(_0xk));',
      '    CryptoJS.AES.encrypt(_0xd, CryptoJS.enc.Utf8.parse(_0xl));',
      '    return CryptoJS.AES.encrypt(_0xd, CryptoJS.enc.Utf8.parse(_0xtop));',
      '  };',
      '})();',
    ].join(NL);
    const v = await view(src);
    const by = Object.fromEntries(v.cryptoConstants.map((c) => [c.original, c.name]));
    expect(by).toEqual({ _0xk: 'keyText' });
  });
});

describe('定值直接替换（2026-11-29 用户：「_0x528173 这些定值能直接替换掉吗」）', () => {
  const at = (src: string, needle: string) => src.indexOf(needle);
  it('断点时读到的 key / iv 文本：读取处换成值，声明保留；改名照常；执行结果不变', async () => {
    const fixedValues = [
      { declStart: at(CASE, '_0x528173 = "'), value: 'k16-fixed-key-xx', kind: 'string' as const },
      { declStart: at(CASE, '_0x33afe2 = "'), value: 'iv16-fixed-iv-xx', kind: 'string' as const },
    ];
    const v = await buildRestoredView({ scriptId: 's', url: '', source: CASE } as any, null, { fixedValues });
    expect(v.code).toMatch(/var key = CryptoJS\.enc\.Utf8\.parse\("k16-fixed-key-xx"\);/);
    expect(v.code).toMatch(/var iv = CryptoJS\.enc\.Utf8\.parse\("iv16-fixed-iv-xx"\);/);
    expect(v.code).toMatch(/var keyText = "k16-fixed-key-xx",/);
    expect(v.changes.filter((c) => c.rule === 'fixed-value').map((c) => c.original).sort()).toEqual(['_0x33afe2', '_0x528173']);
    expect(run(v.code)).toBe(run(CASE));
  });

  it('反例：赋值之前就会执行的读取、形参不换；过长的值单独声明 const 再引用', async () => {
    const src = [
      '(function () {',
      '  early();',
      '  var _0xk = ["a", "b"].join("");',
      '  function early() { globalThis.seen = typeof _0xk + ":" + _0xk; }',
      '  globalThis.f = function (_0xd) { return CryptoJS.AES.encrypt(_0xd, CryptoJS.enc.Utf8.parse(_0xk)); };',
      '  var _0xlong = "x";',
      '  globalThis.g = function (_0xd) { return CryptoJS.AES.encrypt(_0xd, CryptoJS.enc.Utf8.parse(_0xlong)); };',
      '})();',
    ].join(NL);
    const fixedValues = [
      { declStart: at(src, '_0xk = ['), value: 'ab', kind: 'string' as const },
      { declStart: at(src, '_0xd) { return CryptoJS.AES.encrypt(_0xd, CryptoJS.enc.Utf8.parse(_0xk'), value: 'P', kind: 'string' as const },
      { declStart: at(src, '_0xlong = "'), value: 'y'.repeat(200), kind: 'string' as const },
    ];
    const c = (await buildRestoredView({ scriptId: 's', url: '', source: src } as any, null, { fixedValues })).code;
    // 函数声明 early 在赋值之前被调用：里面的读取不换；赋值之后才会被调用的函数表达式里换
    expect(c).toMatch(/typeof keyText \+ ":" \+ keyText/);
    expect(c).toMatch(/CryptoJS\.enc\.Utf8\.parse\("ab"\)/);
    // 形参不是定值：即使给了值也不换
    expect(c).toContain('return CryptoJS.AES.encrypt(plaintext, CryptoJS.enc.Utf8.parse("ab"));');
    // 2026-11-30 用户改要求：「太长可以自己声明 const」。200 个字符的值只在一条 const 里出现一次，读取处引用这个常量
    const m = c.match(/const ([A-Z_0-9]+) = "y{200}";/);
    expect(m).not.toBeNull();
    expect(c.split('y'.repeat(200)).length - 1).toBe(1);
    expect(c).toContain('CryptoJS.enc.Utf8.parse(' + m![1] + ')');
  });
});
