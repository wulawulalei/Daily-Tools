import { Suspense } from 'react';
import { Route, Routes } from 'react-router-dom';
import HomePage from './pages/Home';
import { toolRoutes } from './routes';

function App() {
  return (
    <Suspense fallback={<div className="route-loading">正在打开工具…</div>}>
      <Routes>
        <Route path="/" element={<HomePage />} />
        {toolRoutes.map(({ path, element }) => (
          <Route key={path} path={path} element={element} />
        ))}
      </Routes>
    </Suspense>
  );
}

export default App;
