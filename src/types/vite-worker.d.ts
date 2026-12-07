// Vite 的 ?worker&url：Worker 单独打包成一个文件，这里拿到它的地址（沙箱页读出代码、从 blob 地址开，见 sandbox.ts）
declare module '*?worker&url' {
  const url: string;
  export default url;
}
