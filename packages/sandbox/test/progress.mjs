/** 使用独立标记区分子进程的结构化进度与普通测试输出。 */
export const progressPrefix = 'rcm:sandbox:progress:'

/** 按用例分组上报当前检查项，计时和展示由父进程统一处理。 */
export function progress(group) {
  const step = (message) => console.log(progressPrefix + JSON.stringify({ group, message }))
  step('准备测试环境')
  return step
}
