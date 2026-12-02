/**
 * 坐标：WGS-84（GPS / 照片 EXIF）→ GCJ-02（高德）→ 以首站为原点的米制平面。
 *
 * 平面用 Web Mercator，而不是「经纬度乘常数」：后者在南北方向会和真实地图
 * 差 1/cos(lat) 的比例，几十公里的路线上能偏出好几条街。
 * Mercator 的米是「投影米」，比地面米大约 1/cos(lat)；这里统一乘 cos(lat0)，
 * 于是整个场景里的 1 米就是地上的 1 米，里程数才和导航对得上。
 */

export type LngLat = { lng: number; lat: number };
export type Pt2 = { x: number; y: number };

const R = 6378137;
const RAD = Math.PI / 180;

/** 世界周长（米），Web Mercator 在 z=0 时的一张图 */
export const WORLD_CIRC = 2 * Math.PI * R;

/** 每像素代表多少「投影米」 */
export function metersPerPixel(z: number): number {
  return WORLD_CIRC / (256 * 2 ** z);
}

/** 两点间地面距离（米），用来判断这一段该走路、骑车还是开车 */
export function distanceMeters(a: LngLat, b: LngLat): number {
  const dLat = (b.lat - a.lat) * RAD;
  const dLng = (b.lng - a.lng) * RAD;
  const mean = ((a.lat + b.lat) / 2) * RAD;
  const x = dLng * Math.cos(mean);
  return Math.hypot(dLat, x) * R;
}

export function mercator(lng: number, lat: number): Pt2 {
  const clamped = Math.max(-85.05112878, Math.min(85.05112878, lat));
  return {
    x: R * lng * RAD,
    y: -R * Math.log(Math.tan(Math.PI / 4 + (clamped * RAD) / 2)),
  };
}

/** 国内坐标偏移（GCJ-02 加偏算法，境外原样返回） */
export function wgs2gcj(lng: number, lat: number): LngLat {
  if (!(72.004 <= lng && lng <= 137.8347 && 0.8293 <= lat && lat <= 55.8271)) {
    return { lng, lat };
  }
  const a = 6378245;
  const ee = 0.00669342162296594323;
  const x = lng - 105;
  const y = lat - 35;

  const dLat =
    -100 +
    2 * x +
    3 * y +
    0.2 * y * y +
    0.1 * x * y +
    0.2 * Math.sqrt(Math.abs(x)) +
    ((20 * Math.sin(6 * x * Math.PI) + 20 * Math.sin(2 * x * Math.PI)) * 2) / 3 +
    ((20 * Math.sin(y * Math.PI) + 40 * Math.sin((y / 3) * Math.PI)) * 2) / 3 +
    ((160 * Math.sin((y / 12) * Math.PI) + 320 * Math.sin((y * Math.PI) / 30)) * 2) / 3;
  const dLng =
    300 +
    x +
    2 * y +
    0.1 * x * x +
    0.1 * x * y +
    0.1 * Math.sqrt(Math.abs(x)) +
    ((20 * Math.sin(6 * x * Math.PI) + 20 * Math.sin(2 * x * Math.PI)) * 2) / 3 +
    ((20 * Math.sin(x * Math.PI) + 40 * Math.sin((x / 3) * Math.PI)) * 2) / 3 +
    ((150 * Math.sin((x / 12) * Math.PI) + 300 * Math.sin((x / 30) * Math.PI)) * 2) / 3;

  const radLat = lat * RAD;
  const magic = 1 - ee * Math.sin(radLat) ** 2;
  const sqrtMagic = Math.sqrt(magic);
  const dLatDeg = (dLat * 180) / (((a * (1 - ee)) / (magic * sqrtMagic)) * Math.PI);
  const dLngDeg = (dLng * 180) / ((a / sqrtMagic) * Math.cos(radLat) * Math.PI);
  return { lng: lng + dLngDeg, lat: lat + dLatDeg };
}

/**
 * 以 origin 为原点的平面坐标系（单位：米）。
 * 已经乘过 cos(lat0)，所以 1 单位 ≈ 地面 1 米，瓦片按同样的比例缩放即可对齐。
 */
export class Planar {
  readonly origin: LngLat;
  private readonly ox: number;
  private readonly oy: number;
  /** 投影米 → 地面米的系数 */
  readonly k: number;

  constructor(origin: LngLat) {
    this.origin = origin;
    const p = mercator(origin.lng, origin.lat);
    this.ox = p.x;
    this.oy = p.y;
    this.k = Math.cos(origin.lat * RAD);
  }

  toXY(lng: number, lat: number): Pt2 {
    const p = mercator(lng, lat);
    return { x: (p.x - this.ox) * this.k, y: (p.y - this.oy) * this.k };
  }

  /**
   * 场景米 → 该层级下的瓦片坐标（带小数，单位是「张瓦片」）。
   * Mercator 的经纬度都换算成以赤道/本初子午线为 0 的米，而瓦片坐标是从
   * 西北角（-180°, 85°）开始数的，所以两维都要补回半个世界（πR）。
   */
  tileUnits(x: number, y: number, z: number): Pt2 {
    const spanPx = 256 * metersPerPixel(z);
    const half = Math.PI * R;
    return {
      x: (x / this.k + this.ox + half) / spanPx,
      y: (y / this.k + this.oy + half) / spanPx,
    };
  }

  /** 第 (tx, ty) 张瓦片的左上角在场景里的位置（米） */
  tileOrigin(tx: number, ty: number, z: number): Pt2 {
    const spanPx = 256 * metersPerPixel(z);
    return {
      x: (tx * spanPx - Math.PI * R - this.ox) * this.k,
      y: (ty * spanPx - Math.PI * R - this.oy) * this.k,
    };
  }

  /** 一张瓦片在场景里占多少米 */
  tileSpan(z: number): number {
    return 256 * metersPerPixel(z) * this.k;
  }
}
