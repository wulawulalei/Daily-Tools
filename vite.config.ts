import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// GitHub Pages 项目站点落在 /<repo>/ 下，构建时补上前缀；本地开发仍用根路径。
// 若要部署到用户站点或自定义域名，用 BASE_PATH=/xxx/ npm run build 覆盖。
const REPO = 'Daily-Tools';

export default defineConfig(({ command }) => ({
  base: process.env.BASE_PATH ?? (command === 'build' ? `/${REPO}/` : '/'),
  plugins: [react()],
  // public/ 里只有本地模型缓存（体积 200MB+，运行时从远端拉取），不参与构建与部署
  build: {
    copyPublicDir: false,
  },
  server: {
    host: '0.0.0.0',
  },
}));
