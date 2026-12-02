import { lazy } from 'react';
import type { ReactElement } from 'react';

type ToolRoute = {
  path: string;
  element: ReactElement;
};

const OcrPage = lazy(() => import('./pages/Ocr'));
const WatermarkRemoverPage = lazy(() => import('./pages/WatermarkRemover'));
const GithubImageHostPage = lazy(() => import('./pages/GithubImageHost'));
const LunarBirthdayPage = lazy(() => import('./pages/LunarBirthday'));
const TravelVlogPage = lazy(() => import('./pages/TravelVlog'));

export const toolRoutes: ToolRoute[] = [
  {
    path: 'tools/ocr',
    element: <OcrPage />,
  },
  {
    path: 'tools/watermark-remover',
    element: <WatermarkRemoverPage />,
  },
  {
    path: 'tools/github-image-host',
    element: <GithubImageHostPage />,
  },
  {
    path: 'tools/lunar-birthday',
    element: <LunarBirthdayPage />,
  },
  {
    path: 'tools/travel-vlog',
    element: <TravelVlogPage />,
  },
];
