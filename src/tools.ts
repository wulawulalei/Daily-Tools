import { Eraser, ScanLine } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';

export type Tool = {
  id: string;
  path: string;
  name: string;
  label: string;
  description: string;
  icon: LucideIcon;
};

export const tools: Tool[] = [
  {
    id: 'ocr',
    path: '/tools/ocr',
    name: '文字识别',
    label: 'OCR',
    description: '从图片中提取文字，支持框选查看、逐行复制与导出。',
    icon: ScanLine,
  },
  {
    id: 'watermark-remover',
    path: '/tools/watermark-remover',
    name: '图片去水印',
    label: 'INPAINT',
    description: '涂抹图片中的水印区域，使用本地修复模型重建画面。',
    icon: Eraser,
  },
];
