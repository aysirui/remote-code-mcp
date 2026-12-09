/** 已知 Node CLI 的包身份及常规行为；不以名称相同作为可信依据。 */
export const javascriptTools: Readonly<
  Record<string, { packages: readonly string[]; actions?: readonly string[] }>
> = {
  tsc: { packages: ['typescript'] },
  'vue-tsc': { packages: ['vue-tsc'] },
  eslint: { packages: ['eslint'] },
  prettier: { packages: ['prettier'] },
  biome: { packages: ['@biomejs/biome'], actions: ['check', 'lint', 'format', 'ci'] },
  vite: { packages: ['vite'], actions: ['build', 'dev', 'preview', 'serve'] },
  vitepress: { packages: ['vitepress'], actions: ['build', 'dev', 'preview'] },
  webpack: { packages: ['webpack'] },
  rollup: { packages: ['rollup', '@rollup/wasm-node'] },
  esbuild: { packages: ['esbuild'] },
  rspack: { packages: ['@rspack/cli'] },
  next: { packages: ['next'], actions: ['build', 'dev', 'start', 'lint', 'typegen'] },
  nuxt: {
    packages: ['nuxt'],
    actions: ['build', 'dev', 'prepare', 'typecheck', 'generate', 'preview'],
  },
  astro: { packages: ['astro'], actions: ['build', 'dev', 'check', 'preview', 'sync'] },
  ng: { packages: ['@angular/cli'], actions: ['build', 'serve', 'test', 'lint'] },
  'vue-cli-service': {
    packages: ['@vue/cli-service'],
    actions: ['build', 'serve', 'lint', 'test:unit'],
  },
  jest: { packages: ['jest'] },
  vitest: { packages: ['vitest'], actions: ['run', 'watch', 'dev', 'related'] },
  mocha: { packages: ['mocha'] },
  playwright: { packages: ['@playwright/test', 'playwright'], actions: ['test', 'show-report'] },
  cypress: { packages: ['cypress'], actions: ['run', 'open', 'verify'] },
  tsx: { packages: ['tsx'] },
  turbo: { packages: ['turbo'], actions: ['run', 'build', 'test', 'lint', 'typecheck', 'check'] },
  nx: { packages: ['nx'], actions: ['build', 'test', 'lint', 'typecheck'] },
  lerna: { packages: ['lerna'], actions: ['run', 'list'] },
  tsup: { packages: ['tsup'] },
  unbuild: { packages: ['unbuild'] },
}
