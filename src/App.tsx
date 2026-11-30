import { Suspense } from 'react';
import { Route, Routes } from 'react-router-dom';
import AppShell from './components/AppShell';
import HomePage from './pages/Home';
import { toolRoutes } from './routes';

function App() {
  return (
    <Routes>
      <Route element={<AppShell />}>
        <Route index element={<HomePage />} />
        {toolRoutes.map(({ path, element }) => (
          <Route
            key={path}
            path={path}
            element={
              <Suspense fallback={<div className="route-loading">正在打开工具…</div>}>
                {element}
              </Suspense>
            }
          />
        ))}
        <Route path="*" element={<HomePage />} />
      </Route>
    </Routes>
  );
}

export default App;
