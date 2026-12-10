import dts from 'unplugin-dts/vite'
import { defineConfig } from 'vite'

export default defineConfig({
  plugins: [
    dts({
      outDirs: [
        { dir: 'dist', moduleFormat: 'esm' },
        { dir: 'dist', moduleFormat: 'cjs' },
      ],
      bundleTypes: true,
    }),
  ],
  build: {
    target: 'es2022',
    outDir: 'dist',
    emptyOutDir: true,
    minify: false,
    sourcemap: true,
    lib: {
      entry: { index: 'src/index.ts', operations: 'src/operations.ts' },
      formats: ['es', 'cjs'],
      fileName: (format, entryName) => entryName + (format === 'es' ? '.mjs' : '.cjs'),
    },
    rollupOptions: {
      // 共享 Schema 使用消费者的 Zod 实例，不重复打包依赖。
      external: [/^zod(?:\/|$)/],
    },
  },
})
