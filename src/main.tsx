import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import App from './App';
import './styles.less';

// GitHub Pages 项目站点部署在子路径下（形如 /Daily-Tools/），路由必须用同一个 basename，
// 否则 Link 跳转会把这个前缀丢掉。BASE_URL 由 vite 按 vite.config.ts 的 base 注入：
// 构建期是 /Daily-Tools/，开发期是 /。这里去掉末尾斜杠，react-router 要求 basename 不带尾斜杠。
const BASE_URL = import.meta.env.BASE_URL.replace(/\/+$/, '');

const root = document.getElementById('root');
if (!root) throw new Error('找不到应用挂载节点');

createRoot(root).render(
  <StrictMode>
    <BrowserRouter basename={BASE_URL || '/'}>
      <App />
    </BrowserRouter>
  </StrictMode>,
);
