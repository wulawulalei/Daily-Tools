/**
 * 高德瓦片底图（style=8：路网 + 水系，几乎没有 POI 标注）。
 *
 * 为什么要自己拼瓦片而不是用地图 SDK：整个片子是 canvas 逐帧画出来的，
 * 需要一个能被 captureStream 录进去、且不带水印/控件的纯图层。
 * 高德瓦片带 Access-Control-Allow-Origin: *，加 crossOrigin 后画进 canvas
 * 不会污染画布，导出才不会被浏览器拦。
 */
import type { LngLat } from './geo';
import { Planar, WORLD_CIRC } from './geo';

type Cam = { cx: number; cy: number; scale: number };
type Tile = { z: number; x: number; y: number };

const SUBDOMAINS = [1, 2, 3, 4];
const MAX_Z = 18;
const MIN_Z = 4;

function tileUrl({ z, x, y }: Tile): string {
  const s = SUBDOMAINS[Math.abs(x + y) % SUBDOMAINS.length];
  return `https://webrd0${s}.is.autonavi.com/appmaptile?lang=zh_cn&size=1&scl=1&style=8&x=${x}&y=${y}&z=${z}`;
}

type Entry = { state: 'loading' | 'ok' | 'err'; img?: HTMLImageElement };

export class TileLayer {
  readonly planar: Planar;
  private entries = new Map<string, Entry>();
  private queue: Tile[] = [];
  private inflight = 0;
  private okCount = 0;

  /** 统计用的回调，UI 拿它显示「地图缓存 12/48」 */
  onProgress?: () => void;

  constructor(origin: LngLat) {
    this.planar = new Planar(origin);
  }

  /** 让瓦片在屏幕上接近 1:1，避免糊或者出现马赛克 */
  zoomFor(scale: number): number {
    const z = Math.log2((WORLD_CIRC * this.planar.k * scale) / 256);
    return Math.max(MIN_Z, Math.min(MAX_Z, Math.round(z)));
  }

  private static key(t: Tile): string {
    return `${t.z}/${t.x}/${t.y}`;
  }

  /** 当前画面需要哪些瓦片 */
  visible(cam: Cam, width: number, height: number, z = this.zoomFor(cam.scale)): Tile[] {
    const halfW = width / 2 / cam.scale;
    const halfH = height / 2 / cam.scale;
    const tl = this.planar.tileUnits(cam.cx - halfW, cam.cy - halfH, z);
    const br = this.planar.tileUnits(cam.cx + halfW, cam.cy + halfH, z);
    const minX = Math.floor(tl.x);
    const maxX = Math.floor(br.x);
    const minY = Math.floor(tl.y);
    const maxY = Math.floor(br.y);
    const n = 2 ** z;
    const out: Tile[] = [];
    for (let y = minY; y <= maxY; y += 1) {
      if (y < 0 || y >= n) continue;
      for (let x = minX; x <= maxX; x += 1) {
        out.push({ z, x: ((x % n) + n) % n, y });
      }
    }
    return out;
  }

  /** 把一批瓦片排进队列（去重、限并发；priority 用于当前视口插队） */
  ensure(tiles: Tile[], priority = false): void {
    const fresh: Tile[] = [];
    for (const t of tiles) {
      const key = TileLayer.key(t);
      const entry = this.entries.get(key);
      if (entry) {
        if (!priority || entry.state !== 'loading') continue;
        const at = this.queue.findIndex((queued) => TileLayer.key(queued) === key);
        if (at > 0) {
          const [pending] = this.queue.splice(at, 1);
          this.queue.unshift(pending);
        }
        continue;
      }
      this.entries.set(key, { state: 'loading' });
      fresh.push(t);
    }
    if (fresh.length) this.queue = priority ? [...fresh, ...this.queue] : [...this.queue, ...fresh];
    this.pump();
  }

  private pump(): void {
    while (this.inflight < 6 && this.queue.length) {
      const tile = this.queue.shift() as Tile;
      this.inflight += 1;
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.decoding = 'async';
      img.onload = () => {
        this.entries.set(TileLayer.key(tile), { state: 'ok', img });
        this.okCount += 1;
        this.finish();
      };
      img.onerror = () => {
        this.entries.set(TileLayer.key(tile), { state: 'err' });
        this.finish();
      };
      img.src = tileUrl(tile);
    }
  }

  private finish(): void {
    this.inflight -= 1;
    this.pump();
    this.onProgress?.();
  }

  /**
   * 当前视口的瓦片到位比例。播放时用它做「缓冲」：
   * 没到位就不推进时间，避免第一遍播到还没缓存的区域时露出纯色示意底图。
   * 和 draw() 同一套 visible()/zoomFor()，判断口径与实际绘制一致。
   */
  readiness(cam: Cam, width: number, height: number): number {
    const z = this.zoomFor(cam.scale);
    const tiles = this.visible(cam, width, height, z);
    let ready = 0;
    for (const t of tiles) {
      if (this.entries.get(TileLayer.key(t))?.state === 'ok') ready += 1;
    }
    return ready / Math.max(1, tiles.length);
  }

  /** 请求过的瓦片总数 / 已成功数 / 还在路上的数量 */
  stats(): { total: number; ready: number; pending: number } {
    let pending = 0;
    this.entries.forEach((e) => {
      if (e.state === 'loading') pending += 1;
    });
    return { total: this.entries.size, ready: this.okCount, pending };
  }

  /** 采样整条时间轴，把会出现的瓦片提前拉下来（出片前必须做，否则录到空白） */
  prefetchAll(samples: { cam: Cam; width: number; height: number }[]): void {
    const all: Tile[] = [];
    const seen = new Set<string>();
    for (const s of samples) {
      // 只取绘制时真正会用的那一级。draw() 当前级不够时退到 z-1，
      // 永远不会用 z+1；原先多取一级会让请求量翻 4 倍（z+1 瓦片数是 4 倍），
      // 跨省路线能堆到六千多张，把缓存队列彻底堵死。
      const z = this.zoomFor(s.cam.scale);
      for (const t of this.visible(s.cam, s.width, s.height, z)) {
        const key = TileLayer.key(t);
        if (seen.has(key)) continue;
        seen.add(key);
        all.push(t);
      }
    }
    this.ensure(all);
  }

  /**
   * 画到画布上。
   *
   * 关键改动：**有就画，缺的留空**，不再「不足一半就整层放弃」。
   * 原来的写法在跟拍时最难受——镜头一动、新瓦片还没到，整片地图瞬间退回到
   * 示意底图，下一帧又跳回真图，看起来就是一路在闪。
   *
   * 现在改成渐进式：已到位的瓦片立刻画上去，还没到的位置保持上一次的
   * 画面（由调用方的底图垫着），瓦片到一张补一张，视觉上是「慢慢变清晰」
   * 而不是「整块开关」。同时把当前镜头需要的瓦片就地排进队列，
   * 不必等预取把整条时间轴都拉完。
   */
  draw(ctx: CanvasRenderingContext2D, cam: Cam, width: number, height: number): number {
    // 始终跟随镜头级别，预取和绘制才落在同一批 key 上
    const z = this.zoomFor(cam.scale);
    const tiles = this.visible(cam, width, height, z);

    // 当前级没到齐时，用更粗一级的瓦片垫底
    // 当前帧先拿，别让整条时间轴的预取把真正要画的交接帧压在队尾
    this.ensure(tiles, true);

    let ready = 0;
    for (const t of tiles) {
      if (this.entries.get(TileLayer.key(t))?.state === 'ok') ready += 1;
    }

    if (ready / Math.max(1, tiles.length) < 0.72 && z > MIN_Z) {
      const coarseZ = z - 1;
      const coarse = this.visible(cam, width, height, coarseZ);
      this.ensure(coarse);
      this.paint(ctx, coarse, coarseZ, cam, width, height);
    }

    this.paint(ctx, tiles, z, cam, width, height);
    return ready / Math.max(1, tiles.length);
  }

  private paint(
    ctx: CanvasRenderingContext2D,
    tiles: Tile[],
    z: number,
    cam: Cam,
    width: number,
    height: number,
  ): void {
    const span = this.planar.tileSpan(z);
    const px = span * cam.scale;
    ctx.save();
    for (const t of tiles) {
      const entry = this.entries.get(TileLayer.key(t));
      if (entry?.state !== 'ok' || !entry.img) continue;
      const at = this.planar.tileOrigin(t.x, t.y, z);
      const x = width / 2 + (at.x - cam.cx) * cam.scale;
      const y = height / 2 + (at.y - cam.cy) * cam.scale;
      // 外扩半像素：相邻瓦片之间不留发丝缝
      ctx.drawImage(entry.img, x, y, px + 0.5, px + 0.5);
    }
    ctx.restore();
  }

  /**
   * 把暖色统一到整块画布上（而不是只在瓦片范围内铺一遍）。
   * 分离出来是因为瓦片现在可能只盖住一部分画面，暖色必须整体一致，
   * 否则半张偏暖半张偏冷，比缺瓦片还难看。
   */
  tint(ctx: CanvasRenderingContext2D, width: number, height: number): void {
    ctx.save();
    ctx.fillStyle = 'rgba(252,244,226,0.26)';
    ctx.fillRect(0, 0, width, height);
    ctx.restore();
  }
}
