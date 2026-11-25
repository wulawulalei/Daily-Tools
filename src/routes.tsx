import { lazy } from 'react';
import type { ReactElement } from 'react';

type ToolRoute = {
  path: string;
  element: ReactElement;
};

const OcrPage = lazy(() => import('./pages/Ocr'));
const WatermarkRemoverPage = lazy(() => import('./pages/WatermarkRemover'));

export const toolRoutes: ToolRoute[] = [
  {
    path: '/tools/ocr',
    element: <OcrPage />,
  },
  {
    path: '/tools/watermark-remover',
    element: <WatermarkRemoverPage />,
  },
];
