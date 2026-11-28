import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { fileURLToPath, URL } from 'node:url';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
      '@musicmanage/shared': fileURLToPath(
        new URL('../../packages/shared/src/index.ts', import.meta.url),
      ),
    },
  },
  optimizeDeps: {
    // shared 是 workspace 内的 TS 源码包，交给 Vite 直接转译，不走预打包
    exclude: ['@musicmanage/shared'],
  },
  server: {
    port: 5173,
    strictPort: true,
    proxy: {
      '/api': {
        // 允许用环境变量指向其它后端实例（例如隔离数据目录的验证实例）。
        // 默认仍是 8787，不影响日常开发与生产行为。
        target: process.env.MUSICMANAGE_API_TARGET ?? 'http://127.0.0.1:8787',
        changeOrigin: true,
      },
    },
  },
  build: {
    outDir: 'dist',
    sourcemap: true,
  },
});
