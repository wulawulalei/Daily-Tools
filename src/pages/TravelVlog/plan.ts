/**
 * 照片 → 机位：只按照片自带的 GPS 坐标聚类、排序。
 * 没有 GPS 的照片不会套用任何预设路线，由调用方提示用户跳过。
 */
import type { TravelMode, VlogStop } from './engine';
import type { LngLat, Pt2 } from './geo';
import { Planar, wgs2gcj } from './geo';

/**
 * 按两站之间的距离自动选出行方式，不再让用户手选。
 *
 * 阈值按「人真的会怎么走」定，不是按接口能力定的：
 * 2.5km 以内走路（景区里逛），14km 以内骑车（城郊、环湖），再远就开车。
 * 一段路用哪套贴图、多快走完、调哪个路径接口，全看这个结果。
 */
export function pickTravelMode(km: number): TravelMode {
  if (km <= 2.5) return 'walk';
  if (km <= 14) return 'bike';
  return 'drive';
}

export type LoadedPhoto = {
  id: string;
  name: string;
  url: string;
  image?: HTMLImageElement;
  lat?: number;
  lng?: number;
  time?: Date;
};

export function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('图片解码失败'));
    image.src = url;
  });
}

export type StopNameMap = Record<string, string>;

export type Scene = {
  stops: VlogStop[];
  /** 平面原点（GCJ-02），取第一张有 GPS 照片的位置；没有照片时为空 */
  origin?: LngLat;
};

/**
 * 导演权重的判定集中在 plan 这一层：engine 只管按 rank 出时长。
 *
 * 关键不是「谁更重要」，而是「全片必须有对比」。哪怕每站都有两张照片，
 * 也只能让一部分站当重音——均质的重音等于没有重音。
 * 所以先打重要性分，再按配额取前 N 个当 main：
 * - 首站必 main（开场要站住）
 * - 末站必 main（收尾的重音）
 * - 其余按 照片数、站间跨度 打分排序，取到总数的一半左右
 */
/**
 * 照片归属：**每个站的照片留在自己的站**，只处理「一站塞太多」的情况。
 *
 * 这里原来干的是反过来的事：路过站不弹卡，所以把它超过 1 张的照片全部
 * 转给相邻的重音站，理由是「不转就白丢」。但那是旧的分镜策略——现在
 * 每个站都会出图，再抢走照片的后果就是用户明明在某站传了 2 张，
 * 片子里这个站只剩 1 张，而且照片还跑到了别的站名下，更难解释。
 *
 * 所以现在只做一件事：单站超过 MAX_PER_STOP 张时，把多出来的顺延给
 * 后面还有位置的重音站。其余一张不动。
 */
const MAX_PER_STOP = 3;

function reallocatePhotos(stops: VlogStop[]): VlogStop[] {
  const out = stops.map((stop) => ({ ...stop, photos: [...stop.photos] }));

  out.forEach((stop, i) => {
    if (stop.photos.length <= MAX_PER_STOP) return;
    const spare = stop.photos.slice(MAX_PER_STOP);
    stop.photos = stop.photos.slice(0, MAX_PER_STOP);
    // 优先往后找还有位置的重音站，再往前找；都没有就留在这个站（宁可丢在结尾墙，
    // 也不要把照片改名换姓挂到不相干的站上）
    const mains = out.map((s, k) => (s.rank === 'main' ? k : -1)).filter((k) => k >= 0);
    const target =
      mains.find((m) => m > i && out[m].photos.length < MAX_PER_STOP) ??
      [...mains].reverse().find((m) => m < i && out[m].photos.length < MAX_PER_STOP) ??
      -1;
    if (target < 0) return;
    const room = MAX_PER_STOP - out[target].photos.length;
    out[target].photos.push(...spare.slice(0, room));
  });

  return out;
}

function assignRanks(stops: VlogStop[]): VlogStop[] {
  if (stops.length <= 2) return stops.map((s) => ({ ...s, rank: 'main' as const }));

  const gap = (a: VlogStop, b: VlogStop) => Math.hypot(a.x - b.x, a.y - b.y);
  // 重音配额：一半左右，至少 2 个（首末），不超过 4 个
  const quota = Math.max(2, Math.min(4, Math.round(stops.length * 0.5)));

  const score = stops.map((stop, i) => {
    let s = stop.photos.length * 2;
    // 站间跨度大说明这段路值得讲
    const prev = stops[i - 1];
    const next = stops[i + 1];
    if (prev) s += Math.min(3, gap(prev, stop) / 1200);
    if (next) s += Math.min(3, gap(stop, next) / 1200);
    return { i, s };
  });

  const picked = new Set<number>([0, stops.length - 1]);
  const rest = score
    .filter((entry) => entry.i !== 0 && entry.i !== stops.length - 1)
    .sort((a, b) => b.s - a.s);
  for (const entry of rest) {
    if (picked.size >= quota) break;
    picked.add(entry.i);
  }

  return stops.map((stop, i) => ({
    ...stop,
    rank: picked.has(i) ? ('main' as const) : ('short' as const),
  }));
}

/** 先定权重，再把路过站的多余照片转给重音站 */
function direct(stops: VlogStop[]): VlogStop[] {
  return reallocatePhotos(assignRanks(stops));
}

export function buildScene(photos: LoadedPhoto[], names: StopNameMap): Scene {
  const withGps = photos.filter((p) => typeof p.lat === 'number' && typeof p.lng === 'number');
  if (!withGps.length) return { stops: [] };

  const nameOf = (id: string, fallback: string) => names[id]?.trim() || fallback;
  const first = wgs2gcj(withGps[0].lng as number, withGps[0].lat as number);
  const planar = new Planar(first);
  const points = withGps.map((photo) => {
    const g = wgs2gcj(photo.lng as number, photo.lat as number);
    return { photo, geo: g, at: planar.toXY(g.lng, g.lat) };
  });
  points.sort((a, b) => (a.photo.time?.getTime() ?? 0) - (b.photo.time?.getTime() ?? 0));

  const stops: VlogStop[] = [];
  for (const point of points) {
    const last = stops[stops.length - 1];
    const near = last ? Math.hypot(last.x - point.at.x, last.y - point.at.y) < 130 : false;
    if (last && near && last.photos.length < 2) {
      last.photos.push({ id: point.photo.id, url: point.photo.url, image: point.photo.image });
      continue;
    }
    const id = `s${stops.length}`;
    stops.push({
      id,
      name: nameOf(id, `第 ${stops.length + 1} 站`),
      x: point.at.x,
      y: point.at.y,
      geo: point.geo,
      photos: [{ id: point.photo.id, url: point.photo.url, image: point.photo.image }],
      rank: 'main',
    });
  }
  return { stops: direct(stops), origin: first };
}

/**
 * 把高德路径规划返回的道路折线（GCJ-02 经纬度）转成场景米制坐标。
 * 任一段缺路径就整体返回 null，让调用方回退弧线——半真半假的路线比全弧线更怪。
 *
 * 高德跨省一段能返回上万点，每帧全部投影会拖慢播放；按最小间距抽稀，
 * 但转角超过阈值的点保留，急弯不会被抹平。首尾强制落在站点上，
 * 站点的 GPS 本来就可能离公路几十米，这样人不会从半路凭空出现。
 */
export function roadLegs(
  stops: VlogStop[],
  roads: (LngLat[] | undefined)[],
  planar: Planar,
  minGap = 90,
): Pt2[][] | null {
  if (stops.length < 2) return [];
  const out: Pt2[][] = [];
  for (let i = 1; i < stops.length; i += 1) {
    const road = roads[i - 1];
    const fromGeo = stops[i - 1].geo;
    const toGeo = stops[i].geo;
    if (!road || road.length < 2 || !fromGeo || !toGeo) return null;
    const raw = road.map((p) => planar.toXY(p.lng, p.lat));
    const first = planar.toXY(fromGeo.lng, fromGeo.lat);
    const last = planar.toXY(toGeo.lng, toGeo.lat);
    const kept: Pt2[] = [first];
    let lastDir: Pt2 | null = null;
    for (let k = 1; k < raw.length - 1; k += 1) {
      const p = raw[k];
      const prev = kept[kept.length - 1];
      const dx = p.x - prev.x;
      const dy = p.y - prev.y;
      const d = Math.hypot(dx, dy);
      const dir = d > 0 ? { x: dx / d, y: dy / d } : null;
      // 方向突变（叉积大）说明是拐弯，即使间距不够也留住
      const turn = dir && lastDir ? Math.abs(dir.x * lastDir.y - dir.y * lastDir.x) : 0;
      if (d >= minGap || turn > 0.5) {
        kept.push(p);
        lastDir = dir;
      }
    }
    kept.push(last);
    out.push(kept);
  }
  return out;
}

/**
 * 用户照片没有真实路径数据时，两站之间画一条轻微外扩的弧线。
 * 在真实地图上，直连/弧线看起来就是「示意连线」，比伪造一条街区路径诚实。
 */
export function arcLegs(stops: VlogStop[]): Pt2[][] {
  const out: Pt2[][] = [];
  for (let i = 1; i < stops.length; i += 1) {
    const a = stops[i - 1];
    const b = stops[i];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len = Math.hypot(dx, dy) || 1;
    const bulge = Math.min(len * 0.14, 420);
    const cx = (a.x + b.x) / 2 - (dy / len) * bulge;
    const cy = (a.y + b.y) / 2 + (dx / len) * bulge;
    const pts: Pt2[] = [];
    for (let k = 0; k <= 20; k += 1) {
      const t = k / 20;
      const u = 1 - t;
      pts.push({
        x: u * u * a.x + 2 * u * t * cx + t * t * b.x,
        y: u * u * a.y + 2 * u * t * cy + t * t * b.y,
      });
    }
    out.push(pts);
  }
  return out;
}
