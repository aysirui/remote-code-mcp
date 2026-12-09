/** Maven/Gradle 允许的本地开发目标；多目标调用逐项核验。 */
export const javaActions = {
  mvn: ['clean', 'compile', 'test', 'verify', 'package', 'validate'],
  gradle: ['clean', 'build', 'check', 'test', 'assemble', 'classes'],
}
export const javaTools = ['javac']
