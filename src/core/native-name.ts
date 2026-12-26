/** V8 给的函数说明是浏览器自带函数的，取里面的名字（bind 过的是空的）；页面自己的函数 null */
export function nativeName(description: string | undefined): string | null {
  const m = /^function ([^()]*)\(\) \{ \[native code\] \}$/.exec(description ?? '');
  return m ? m[1].trim() : null;
}
