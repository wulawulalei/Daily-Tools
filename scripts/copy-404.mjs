// GitHub Pages 部署前的产物补齐：
// 1. 复制 index.html 为 404.html，深链刷新时由前端路由接管，避免 404 白屏
// 2. 写入 .nojekyll，阻止 Jekyll 处理产物目录
import { copyFileSync, existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const dist = join(process.cwd(), 'dist');

if (!existsSync(join(dist, 'index.html'))) {
  console.error('[copy-404] 未找到 dist/index.html，请先执行 vite build');
  process.exit(1);
}

copyFileSync(join(dist, 'index.html'), join(dist, '404.html'));
writeFileSync(join(dist, '.nojekyll'), '');

console.log('[copy-404] 已生成 dist/404.html 与 dist/.nojekyll');
