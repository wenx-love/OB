import { describe, it, expect } from 'vitest';
import { splitObjectPreview, objectPreviewLines } from '../src/extension/devtools/object-preview';

describe('对象预览一行一个值（2026-12-01 用户：对象改成一行就一个值，键加粗）', () => {
  it('普通对象：按顶层逗号拆，字符串里的逗号、冒号不拆', () => {
    const p = splitObjectPreview('{id: "a, b: c", fromOrigin: "https://x.cn", type: "decrypt"}')!;
    expect(p.head).toBe('');
    expect(p.entries.map((e) => [e.key, e.value])).toEqual([['id', '"a, b: c"'], ['fromOrigin', '"https://x.cn"'], ['type', '"decrypt"']]);
    expect(p.more).toBe(false);
    expect(objectPreviewLines(p)).toBe('{\n  id: "a, b: c",\n  fromOrigin: "https://x.cn",\n  type: "decrypt"\n}');
  });
  it('带转义引号、嵌套括号、引号键、还有更多（…）、类名', () => {
    const p = splitObjectPreview('Foo {"a-b": "x\\", y", n: Array(3), o: {…}, f: ƒ, …}')!;
    expect(p.head).toBe('Foo');
    expect(p.entries.map((e) => e.key)).toEqual(['"a-b"', 'n', 'o', 'f']);
    expect(p.entries[0].value).toBe('"x\\", y"');
    expect(p.more).toBe(true);
    expect(objectPreviewLines(p).split('\n').slice(-2)).toEqual(['  …', '}']);
  });
  it('Map 的 => 也拆', () => {
    const p = splitObjectPreview('Map(2) {"a" => 1, "b" => 2}');
    // 类名带括号（Map(2)）不当作对象类名，照原样显示
    expect(p).toBeNull();
    const q = splitObjectPreview('{"a" => 1, "b" => 2}')!;
    expect(q.entries.map((e) => [e.key, e.sep, e.value])).toEqual([['"a"', ' => ', '1'], ['"b"', ' => ', '2']]);
  });
  it('不是对象、空对象、数组、截断的预览：返回 null（照原样一行）', () => {
    expect(splitObjectPreview('"abc"')).toBeNull();
    expect(splitObjectPreview('{}')).toBeNull();
    expect(splitObjectPreview('(3) ["a", "b", "c"]')).toBeNull();
    expect(splitObjectPreview('{a: "unterminated…')).toBeNull();
  });
});

describe('完整写法里的嵌套对象与数组（2026-12-02 用户：悬停对象显示完整，不用省略号）', () => {
  it('嵌套对象每层一行一个键；有对象的数组一行一个元素；简单数组留在一行', async () => {
    const { parseStruct, structLines, arrayNeedsRows } = await import('../src/extension/devtools/object-preview');
    const text = '{id: "a,b", data: {type: "decrypt", list: (2) [{k: 1}, {k: 2}]}, tags: (3) ["x", "y", "z"]}';
    expect(structLines(text)).toBe([
      '{',
      '  id: "a,b",',
      '  data: {',
      '    type: "decrypt",',
      '    list: (2) [',
      '      {',
      '        k: 1',
      '      },',
      '      {',
      '        k: 2',
      '      }',
      '    ]',
      '  },',
      '  tags: (3) ["x", "y", "z"]',
      '}',
    ].join('\n'));
    const arr = parseStruct('(3) ["x", "y", "z"]')!;
    expect(arr).toEqual({ kind: 'array', head: '(3)', items: ['"x"', '"y"', '"z"'], more: false });
    expect(arrayNeedsRows(arr)).toBe(false);
  });
});
