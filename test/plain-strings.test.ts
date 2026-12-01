// 2026-12-01 中国报告大厅：obfuscator.io 把字符串写成 '\x3d'、'\x69\x61\x56\x55\x4e'。右栏按值重新写出（"="、"iaVUN"），
// 值里有控制字符、不可见字符时保留原写法；左栏（原文）不变。
// 输入用普通字符串拼出反斜杠（vitest 编译测试文件时会改写 String.raw 里的 \u 转义）
import { describe, it, expect } from 'vitest';
import vm from 'node:vm';
import { buildRestoredView } from '../src/core/restored-view.js';

const BS = String.fromCharCode(92); // 反斜杠
const view = async (src: string) => (await buildRestoredView({ scriptId: 's', url: 'u', source: src } as any, null, {} as any)).code as string;

describe('右栏：转义写法的字符串按值写出', () => {
  it('\\x 与 \\u 转义写成普通字符串；对象键、成员访问一起变；值不变', async () => {
    const src = "function f(a){var b={'" + BS + 'x69' + BS + "x61':1};return a+'" + BS + "x3d'+'" + BS + "u0026'+b['" + BS + 'x69' + BS + "x61']+'" + BS + "u4e2d';}";
    expect(src).toContain(BS + 'u0026');
    const code = await view(src);
    expect(code).toContain('a + "=" + "&"');
    expect(code).toContain('"中"');
    expect(code).not.toContain(BS + 'x');
    expect(code).not.toContain(BS + 'u');
    expect(vm.runInNewContext(code + ';f("k")')).toBe(vm.runInNewContext(src + ';f("k")'));
  });

  it('值里有控制字符或不可见字符：保留转义写法', async () => {
    const src = "var s = '" + BS + "x00x', z = '" + BS + "u200b', t = '" + BS + "x41';";
    const code = await view(src);
    expect(code).toContain("'" + BS + "x00x'");
    expect(code).toContain("'" + BS + "u200b'");
    expect(code).toContain('"A"');
  });
});
