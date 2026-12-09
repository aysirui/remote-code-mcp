/** Cargo 的常规开发动作；安装、发布等由风险规则单独处理。 */
export const rustActions = { cargo: ['check', 'test', 'build', 'fmt', 'clippy', 'doc'] }
export const rustTools = ['rustfmt', 'rustc']
