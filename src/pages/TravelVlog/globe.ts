/**
 * 开场地球：真实世界陆地 + 中国边界。
 *
 * 数据来自 travel-vlog 仓库的 `assets/`（陆地 Natural Earth，边界 DataV.GeoAtlas，
 * 含南海诸岛与九段线，请勿删改），随页面按需加载，不请求任何在线地图服务。
 * 投影是正交球面投影：只画朝向观察者的那一半，边缘外的点直接断开。
 */
import type { LngLat } from './geo';

type Ring = number[][];
/** jd 是「每段九段线各自包一层」的四层结构，用之前要拍平 */
type RawChina = { provinces: { rings: Ring[] }[]; jd: Ring[][] };

type Paths = {
  /** 经度、纬度（弧度）交错存放 */
  pts: Float32Array;
  rings: { at: number; n: number }[];
};

type GeoData = { land: Paths; china: Paths; jd: Paths };

const RAD = Math.PI / 180;

let data: GeoData | null = null;
let loading: Promise<void> | null = null;

function prepare(rings: Ring[]): Paths {
  let total = 0;
  for (const ring of rings) total += ring.length;
  const pts = new Float32Array(total * 2);
  const out: { at: number; n: number }[] = [];
  let i = 0;
  for (const ring of rings) {
    out.push({ at: i, n: ring.length });
    for (const point of ring) {
      pts[i * 2] = point[0] * RAD;
      pts[i * 2 + 1] = point[1] * RAD;
      i += 1;
    }
  }
  return { pts, rings: out };
}

export function globeReady(): boolean {
  return data !== null;
}

/** 拉到数据后不会再请求第二次；页面进来自动调用一次即可 */
export function loadGlobeData(): Promise<void> {
  if (data) return Promise.resolve();
  if (loading) return loading;
  loading = Promise.all([import('./geo/land.json'), import('./geo/china.json')]).then(([land, china]) => {
    const rawChina = china.default as unknown as RawChina;
    data = {
      land: prepare(land.default as unknown as Ring[]),
      china: prepare(rawChina.provinces.flatMap((province) => province.rings)),
      jd: prepare(rawChina.jd.flatMap((seg) => seg)),
    };
  });
  return loading;
}

/**
 * 填充用：把背面的点压到球缘上，而不是直接丢掉。
 * 直接丢掉会让一圈大陆的首尾用一条弦连起来，弦会横穿球心，画面上就是一条斜的亮带。
 * 压到边缘后，背面的部分塌在球缘上，看起来就是「绕到球后面去了」。
 */
function traceFill(
  ctx: CanvasRenderingContext2D,
  paths: Paths,
  cx: number,
  cy: number,
  r: number,
  s0: number,
  c0: number,
  lng0: number,
): void {
  const pts = paths.pts;
  for (const ring of paths.rings) {
    const end = ring.at + ring.n;
    let visible = false;
    for (let i = ring.at; i < end; i += 1) {
      const lam = pts[i * 2] - lng0;
      const cosc =
        s0 * Math.sin(pts[i * 2 + 1]) + c0 * Math.cos(pts[i * 2 + 1]) * Math.cos(lam);
      if (cosc > 0) {
        visible = true;
        break;
      }
    }
    // 整圈都在背面：压边后会退化成一个贴着球缘的圆，填起来就是一整块圆饼
    if (!visible) continue;

    for (let i = ring.at; i < end; i += 1) {
      const lam = pts[i * 2] - lng0;
      const phi = pts[i * 2 + 1];
      const cl = Math.cos(lam);
      const sl = Math.sin(lam);
      const cp = Math.cos(phi);
      const sp = Math.sin(phi);
      let dx = cp * sl;
      let dy = -(c0 * sp - s0 * cp * cl);
      const len = Math.hypot(dx, dy);
      if (len < 1e-6) continue;
      const cosc = s0 * sp + c0 * cp * cl;
      if (cosc <= 0) {
        dx /= len;
        dy /= len;
      }
      const x = cx + r * dx;
      const y = cy + r * dy;
      if (i === ring.at) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.closePath();
  }
}

/** 描线用：转到背面的点会把路径断开，避免连出穿过球心的直线 */
function traceStroke(
  ctx: CanvasRenderingContext2D,
  paths: Paths,
  cx: number,
  cy: number,
  r: number,
  s0: number,
  c0: number,
  lng0: number,
): void {
  const pts = paths.pts;
  for (const ring of paths.rings) {
    let started = false;
    const end = ring.at + ring.n;
    for (let i = ring.at; i < end; i += 1) {
      const lam = pts[i * 2] - lng0;
      const phi = pts[i * 2 + 1];
      const cl = Math.cos(lam);
      const sl = Math.sin(lam);
      const cp = Math.cos(phi);
      const sp = Math.sin(phi);
      if (s0 * sp + c0 * cp * cl < 0.02) {
        started = false;
        continue;
      }
      const x = cx + r * cp * sl;
      const y = cy - r * (c0 * sp - s0 * cp * cl);
      if (started) ctx.lineTo(x, y);
      else {
        ctx.moveTo(x, y);
        started = true;
      }
    }
  }
}

export type GlobeOpts = {
  cx: number;
  cy: number;
  r: number;
  /** 球面中心对准的经纬度（第一站），让落点一开始就在视线中央 */
  center: LngLat;
  /** 自转角（弧度） */
  spin: number;
  unit: number;
  time: number;
  /**
   * paper：手账纸上的平面地球（片头默认）。浅蓝海面 + 奶油陆地 + 暖灰细线，
   * 和全片的米黄纸是一个体系；深色盘面留给需要夜景的场合。
   */
  theme?: 'paper' | 'night';
  /** 陆地不透明度，给「慢慢显影」用 */
  landAlpha?: number;
  /** 目的地红点不透明度，片头交给地图前再出现 */
  targetAlpha?: number;
};

/** 只在球体已经 clip 好、海面已经铺好的前提下画陆地和边界 */
export function drawGlobe(ctx: CanvasRenderingContext2D, opts: GlobeOpts): boolean {
  if (!data) return false;
  const { cx, cy, r, center, spin, unit, time } = opts;
  const paper = opts.theme === 'paper';
  const landAlpha = opts.landAlpha ?? 1;
  const lat0 = center.lat * RAD;
  const lng0 = center.lng * RAD + spin;
  const s0 = Math.sin(lat0);
  const c0 = Math.cos(lat0);

  ctx.beginPath();
  traceFill(ctx, data.land, cx, cy, r, s0, c0, lng0);
  // 奶油陆地与米黄纸同明度，靠浅蓝海面把轮廓托出来
  ctx.fillStyle = paper ? '#f1e7ca' : '#7d9a6b';
  ctx.globalAlpha = (paper ? 0.98 : 0.96) * landAlpha;
  ctx.fill();
  // 陆缘只压一道暖灰细线，保持参考片的干净平面感
  if (paper) {
    ctx.strokeStyle = `rgba(190,174,142,${0.38 * landAlpha})`;
    ctx.lineWidth = Math.max(0.6, 1 * unit);
    ctx.stroke();
  }
  ctx.globalAlpha = 1;

  ctx.beginPath();
  traceStroke(ctx, data.china, cx, cy, r, s0, c0, lng0);
  // 纸面省界压到接近陆地色，避免小屏上出现密密麻麻的深色线
  ctx.strokeStyle = paper ? 'rgba(174,157,126,0.30)' : 'rgba(255,248,234,0.42)';
  ctx.lineWidth = Math.max(0.5, 0.8 * unit);
  ctx.stroke();

  ctx.save();
  ctx.beginPath();
  traceStroke(ctx, data.jd, cx, cy, r, s0, c0, lng0);
  // 数据本身就是十段断开的线，再套虚线会碎成看不见的点，直接实线画
  ctx.strokeStyle = paper ? 'rgba(176,120,92,0.42)' : 'rgba(255,248,234,0.85)';
  ctx.lineWidth = Math.max(1, 2 * unit);
  ctx.stroke();
  ctx.restore();

  // 落点：中心那一站在球面上的位置就是 (cx, cy)，接近地图时再出现
  const targetAlpha = opts.targetAlpha ?? 1;
  if (targetAlpha > 0) {
    ctx.save();
    ctx.globalAlpha = targetAlpha;
    const pulse = (time * 0.9) % 1;
    ctx.beginPath();
    ctx.arc(cx, cy, (5 + pulse * 26) * unit, 0, Math.PI * 2);
    ctx.strokeStyle = paper
      ? `rgba(201,90,52,${0.7 * (1 - pulse)})`
      : `rgba(255,206,128,${0.75 * (1 - pulse)})`;
    ctx.lineWidth = 2 * unit;
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(cx, cy, 4.5 * unit, 0, Math.PI * 2);
    ctx.fillStyle = paper ? '#c95a34' : '#ffce80';
    ctx.fill();
    ctx.restore();
  }

  return true;
}
