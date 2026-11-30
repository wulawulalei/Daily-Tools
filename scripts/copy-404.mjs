// 构建产物收尾：
// 1. 复制 index.html 为 404.html，深链刷新时由前端路由接管，避免 404 白屏
// 2. 写入 .nojekyll，阻止 Jekyll 处理产物目录
// 3. 删除无用的 onnxruntime wasm：运行时由 ort.env.wasm.wasmPaths 指向 npmmirror，
//    打包产物这份（约 42MB）永远不会被请求，留着只会拖慢 gh-pages 部署与拉取。
import { copyFileSync, existsSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const dist = join(process.cwd(), 'dist');
const assets = join(dist, 'assets');

if (!existsSync(join(dist, 'index.html'))) {
  console.error('[postbuild] 未找到 dist/index.html，请先执行 vite build');
  process.exit(1);
}

copyFileSync(join(dist, 'index.html'), join(dist, '404.html'));
writeFileSync(join(dist, '.nojekyll'), '');

let removedBytes = 0;
let removedCount = 0;
if (existsSync(assets)) {
  for (const name of readdirSync(assets)) {
    if (!name.startsWith('ort-wasm-') || !name.endsWith('.wasm')) continue;
    const file = join(assets, name);
    removedBytes += statSync(file).size;
    rmSync(file);
    removedCount += 1;
  }
}

console.log('[postbuild] 已生成 dist/404.html 与 dist/.nojekyll');
if (removedCount > 0) {
  const mb = (removedBytes / 1024 / 1024).toFixed(0);
  console.log(`[postbuild] 已移除 ${removedCount} 个未使用的 ort wasm（约 ${mb}MB）`);
}
