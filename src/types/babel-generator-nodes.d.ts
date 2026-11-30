// generator.ts 替换逗号表达式的打印函数时用到 Babel 生成器内部的表（@babel/generator 7.29，没有自带类型声明）
declare module '@babel/generator/lib/nodes.js' {
  /** 节点类型 → [打印函数, 节点编号, 是否需要括号] */
  export const generatorInfosMap: Map<string, any[]>;
}
