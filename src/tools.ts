import { Cake, Eraser, Images, ScanLine } from 'lucide-react';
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
  {
    id: 'github-image-host',
    path: '/tools/github-image-host',
    name: 'GitHub 图床',
    label: 'REMOTE',
    description: '把图片写入 GitHub 仓库，批量生成 Raw、CDN 与 Markdown 链接。',
    icon: Images,
  },
  {
    id: 'lunar-birthday',
    path: '/tools/lunar-birthday',
    name: '农历生日',
    label: 'CALENDAR',
    description: '选择阳历生日，查看今年和未来三年的农历生日与倒计时。',
    icon: Cake,
  },
];
