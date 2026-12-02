import { Cake, Eraser, Images, MapPinned, ScanLine } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';

export type Tool = {
  id: string;
  path: string;
  name: string;
  label: string;
  description: string;
  icon: LucideIcon;
  mode: 'local' | 'network';
  detail: string;
};

export const tools: Tool[] = [
  {
    id: 'ocr',
    path: '/tools/ocr',
    name: '文字识别',
    label: 'OCR',
    description: '从图片中提取文字，支持框选查看、逐行复制与导出。',
    icon: ScanLine,
    mode: 'local',
    detail: '框选任意一行即可复制，支持导出 TXT',
  },
  {
    id: 'watermark-remover',
    path: '/tools/watermark-remover',
    name: '图片去水印',
    label: 'INPAINT',
    description: '涂抹图片中的水印区域，使用本地修复模型重建画面。',
    icon: Eraser,
    mode: 'local',
    detail: '笔刷大小可调，修复结果下载为 PNG',
  },
  {
    id: 'github-image-host',
    path: '/tools/github-image-host',
    name: 'GitHub 图床',
    label: 'REMOTE',
    description: '把图片写入 GitHub 仓库，批量生成 Raw、CDN 与 Markdown 链接。',
    icon: Images,
    mode: 'network',
    detail: '批量上传，生成 CDN / Raw / Markdown 链接',
  },
  {
    id: 'lunar-birthday',
    path: '/tools/lunar-birthday',
    name: '农历生日',
    label: 'CALENDAR',
    description: '选择阳历生日，查看今年和未来三年的农历生日与倒计时。',
    icon: Cake,
    mode: 'local',
    detail: '未来四年对照，自动处理闰月',
  },
  {
    id: 'travel-vlog',
    path: '/tools/travel-vlog',
    name: '旅行 Vlog',
    label: 'MAP VLOG',
    description: '照片按 GPS 排成机位，沿真实道路走、到站拍照，里程累加，出竖屏短片。',
    icon: MapPinned,
    mode: 'local',
    detail: '高德瓦片底图 · 本地合成配乐 · 导出 MP4',
  },
];
