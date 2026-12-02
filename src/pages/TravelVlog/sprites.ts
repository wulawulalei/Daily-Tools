/**
 * 人物贴图。原图为 1024×1536、单张 2 MB+，
 * 这里用裁掉透明边 + 缩到高 512 的 webp 版本（合计约 220 KB）。
 *
 * 每张图记三件事：
 * - face：原画朝哪边（1 朝右，-1 朝左），沿路线走时按前进方向翻面
 * - ratio：相对「标准身高」的缩放，车比人矮、摩托车略高
 * - img：加载好的位图
 */
import walkUrl from './art/walk.webp';
import bikeUrl from './art/bike.webp';
import carUrl from './art/car.webp';
import hikeUrl from './art/hike.webp';
import cameraUrl from './art/camera.webp';

export type SpriteKind = 'walk' | 'bike' | 'car' | 'hike' | 'camera';

export type Sprite = {
  img: HTMLImageElement;
  /** 原画朝向：1 朝右，-1 朝左 */
  face: 1 | -1;
  /** 相对标准身高的缩放 */
  ratio: number;
};

export type SpriteSet = Partial<Record<SpriteKind, Sprite>>;

const SOURCES: Record<SpriteKind, { url: string; face: 1 | -1; ratio: number }> = {
  walk: { url: walkUrl, face: 1, ratio: 1 },
  hike: { url: hikeUrl, face: 1, ratio: 1 },
  bike: { url: bikeUrl, face: 1, ratio: 0.96 },
  car: { url: carUrl, face: -1, ratio: 0.78 },
  camera: { url: cameraUrl, face: -1, ratio: 1 },
};

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      // decode() 能让第一帧就画出来，不是必须，失败也无所谓
      const done = () => resolve(img);
      if (typeof img.decode === 'function') void img.decode().then(done).catch(done);
      else done();
    };
    img.onerror = () => reject(new Error(`人物素材没加载上：${url}`));
    img.src = url;
  });
}

/** 全部加载；单张失败就跳过，调用方退回代码绘制的小人 */
export async function loadSprites(): Promise<SpriteSet> {
  const kinds = Object.keys(SOURCES) as SpriteKind[];
  const loaded = await Promise.all(
    kinds.map(async (kind) => {
      try {
        const img = await loadImage(SOURCES[kind].url);
        return [kind, { img, face: SOURCES[kind].face, ratio: SOURCES[kind].ratio }] as const;
      } catch {
        return null;
      }
    }),
  );
  return Object.fromEntries(loaded.filter((entry) => entry !== null)) as SpriteSet;
}
