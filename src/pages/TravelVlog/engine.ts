/**
 * vlog 渲染引擎：路线生成 → 时间轴 → 逐帧绘制。
 * 与参考实现（compile.py 编译期 + mm.js 运行期）同构，只是合成一套 TypeScript：
 * 编译和渲染共用一个 Scene，画面是时间的纯函数，预览和导出走同一条路径。
 */
import type { Camera, MapModel, Pt } from './basemap';
import { drawBasemap, fitCamera, project } from './basemap';
import type { LngLat } from './geo';
import { drawGlobe } from './globe';
import type { Sprite, SpriteSet } from './sprites';
import type { TileLayer } from './tiles';

export type VlogPhoto = {
  id: string;
  url: string;
  image?: HTMLImageElement;
  caption?: string;
};

export type VlogStop = {
  id: string;
  name: string;
  x: number;
  y: number;
  /** 机位的 GCJ-02 经纬度：开场地球靠它对准，逆地理取名也靠它 */
  geo?: LngLat;
  photos: VlogPhoto[];
  /** 导演权重：main 是全片重音（双图 + 定格），short 只路过不停 */
  rank: 'main' | 'short';
};

/** 出行方式：影响赶路速度、人物贴图和路径接口 */
export type TravelMode = 'walk' | 'hike' | 'bike' | 'drive';

/** 赶路速度：km 对应的秒数系数，越大越慢 */
const SPEED: Record<TravelMode, number> = {
  walk: 1.2,
  hike: 1.05,
  bike: 0.9,
  drive: 0.6,
};

export type VlogSpec = {
  stops: VlogStop[];
  mode: TravelMode;
  /** 每一段的出行方式（按距离自动定）；缺省时整条片子都用 mode */
  legModes?: TravelMode[];
  bpm: number;
  seed: number;
  stay: number;
  width: number;
  height: number;
  /** 首站经纬度（GCJ-02），开场地球对准这里 */
  origin?: LngLat;
  /** 两站之间的示意连线；没有就按街区网格自己生成 */
  legs?: Pt[][];
};

export type Leg = {
  kind: 'leg';
  t0: number;
  t1: number;
  from: VlogStop;
  to: VlogStop;
  path: Pt[];
  cum: number[];
  dist: number;
  camA: Camera;
  camB: Camera;
  /** 跟拍时把角色往上抬多少米，和停留镜头保持同一构图 */
  follow: number;
  /** 这一段用哪种出行方式（按距离自动定） */
  mode: TravelMode;
};

export type Stay = {
  kind: 'stay';
  t0: number;
  t1: number;
  stop: VlogStop;
  index: number;
  km: number;
  camA: Camera;
  camB: Camera;
  /** 赶路到达时的广角机位：到站后从这里俯冲放大到 camA 近景，不再硬切 */
  arriveCam?: Camera;
  /** 过场站：不弹卡、不停留，只在站名 chip 上闪一下就走 */
  brief: boolean;
};

/** 一整条时间轴上的节拍表，UI 拿它显示「2.2 / 2.2 / 4.2…」 */
export type BeatSheet = {
  intro: number;
  overview: number;
  outro: number;
  main: number;
  short: number;
  brief: number;
};

export type Intro = { kind: 'intro'; t0: number; t1: number; cam: Camera };
export type Overview = { kind: 'overview'; t0: number; t1: number; cam: Camera };
export type Outro = { kind: 'outro'; t0: number; t1: number; cam: Camera; km: number };
export type Seg = Leg | Stay | Intro | Overview | Outro;

export type Timeline = {
  segs: Seg[];
  duration: number;
  legs: Leg[];
  stays: Stay[];
  totalKm: number;
  camAll: Camera;
  stops: VlogStop[];
  /** 本次实际用的节拍表，UI 直接显示 */
  beats: BeatSheet;
};

export type SoundCue = {
  t: number;
  type: 'step' | 'shutter' | 'pop' | 'ding' | 'whoosh' | 'chime';
  gain: number;
};

const TAU = Math.PI * 2;
const clamp01 = (v: number) => Math.max(0, Math.min(1, v));
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const easeInOut = (t: number) => (t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2);
const easeOut = (t: number) => 1 - (1 - t) ** 3;
/** 贴纸「按到纸上」的回弹：末尾冲过 1 再收回，几乎不超调 */
const easeOutBack = (t: number) => 1 + 0.42 * (t - 1) ** 3 + 0.16 * (t - 1) ** 2;

const SKIN = '#f8d6bd';
const HAIR = '#3b2a20';
const TOP = '#ffcc33';
const PANTS = '#6f9fd8';
const BAG = '#ff7a45';
const OUTLINE = '#3a2a18';
const RIM = '#fffaf0';

export function mulberry32(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function distance(a: Pt, b: Pt): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

export function cumulative(path: Pt[]): number[] {
  const cum = [0];
  for (let i = 1; i < path.length; i += 1) cum.push(cum[i - 1] + distance(path[i - 1], path[i]));
  return cum;
}

export function pointAt(path: Pt[], cum: number[], d: number): { p: Pt; angle: number } {
  if (!path.length) return { p: { x: 0, y: 0 }, angle: 0 };
  if (path.length === 1) return { p: path[0], angle: 0 };
  const total = cum[cum.length - 1];
  const target = Math.max(0, Math.min(total, d));
  let i = 1;
  while (i < cum.length - 1 && cum[i] < target) i += 1;
  const prev = path[i - 1];
  const next = path[i];
  const span = Math.max(1e-6, cum[i] - cum[i - 1]);
  const f = (target - cum[i - 1]) / span;
  return {
    p: { x: lerp(prev.x, next.x, f), y: lerp(prev.y, next.y, f) },
    angle: Math.atan2(next.y - prev.y, next.x - prev.x),
  };
}

/** 沿街道网格生成折线：起点 → 所在列 → 横穿 → 目标列 → 终点，拐角倒圆 */
export function buildRoute(a: Pt, b: Pt, spacing: number, rnd: () => number): Pt[] {
  const snap = (v: number) => Math.round(v / spacing) * spacing;
  const colA = snap(a.x);
  const colB = snap(b.x);
  const midRow = rnd() < 0.5 ? snap((a.y + b.y) / 2) : snap(lerp(a.y, b.y, 0.36 + rnd() * 0.3));

  const raw: Pt[] = [
    { x: a.x, y: a.y },
    { x: colA, y: a.y },
    { x: colA, y: midRow },
    { x: colB, y: midRow },
    { x: colB, y: b.y },
    { x: b.x, y: b.y },
  ];

  const rounded: Pt[] = [];
  const radius = Math.min(36, spacing * 0.24);
  for (let i = 0; i < raw.length; i += 1) {
    const prev = raw[i - 1];
    const cur = raw[i];
    const next = raw[i + 1];
    if (!prev || !next) {
      rounded.push(cur);
      continue;
    }
    const d1 = distance(prev, cur);
    const d2 = distance(cur, next);
    if (d1 < 1 || d2 < 1) {
      rounded.push(cur);
      continue;
    }
    const r = Math.min(radius, d1 * 0.45, d2 * 0.45);
    const p1 = { x: cur.x + ((prev.x - cur.x) / d1) * r, y: cur.y + ((prev.y - cur.y) / d1) * r };
    const p2 = { x: cur.x + ((next.x - cur.x) / d2) * r, y: cur.y + ((next.y - cur.y) / d2) * r };
    rounded.push(p1);
    for (let k = 1; k < 7; k += 1) {
      const t = k / 7;
      rounded.push({
        x: (1 - t) ** 2 * p1.x + 2 * (1 - t) * t * cur.x + t * t * p2.x,
        y: (1 - t) ** 2 * p1.y + 2 * (1 - t) * t * cur.y + t * t * p2.y,
      });
    }
    rounded.push(p2);
  }

  const dense: Pt[] = [];
  for (let i = 1; i < rounded.length; i += 1) {
    const from = rounded[i - 1];
    const to = rounded[i];
    const seg = distance(from, to);
    const steps = Math.max(1, Math.ceil(seg / 14));
    for (let k = 0; k < steps; k += 1) {
      dense.push({ x: lerp(from.x, to.x, k / steps), y: lerp(from.y, to.y, k / steps) });
    }
  }
  dense.push(rounded[rounded.length - 1]);
  return dense;
}

/**
 * 节拍表：整条片子的「音量」全在这里。
 * 钩子 3.0 / 总览 3.2 / 主站 4.2 / 常规 2.8 / 过场 1.6 / 收尾 3.8，
 * 站数多的时候按比例收一点停留，避免 12 站做出 90 秒。
 */
export function beatSheet(stopCount: number, baseStay: number): BeatSheet {
  const density = stopCount <= 7 ? 1 : stopCount <= 10 ? 0.86 : 0.74;
  return {
    intro: 3.0,
    overview: stopCount > 1 ? 3.2 : 0,
    outro: 3.8,
    main: Math.max(3.2, baseStay * 1.75 * density),
    // 到站要明显比常规站短，观众才感觉得到"这里只是经过"。
    // 但到站现在是「俯冲→报地名→按快门」三步，1.8s 连一步都分不到：
    // 俯冲 34% 就 0.7s，地名再占 0.9s，剩下的才够照片进场。
    short: Math.max(2.6, baseStay * 0.78 * density),
    brief: 1.6,
  };
}

export function buildTimeline(spec: VlogSpec, map: MapModel): Timeline {
  const rnd = mulberry32(spec.seed * 331 + 7);
  const { width, height } = spec;
  const stops = spec.stops;
  const segs: Seg[] = [];
  const legs: Leg[] = [];
  const stays: Stay[] = [];
  // 总览必须装下整条路线：跨度越大，scale 越小（视野越广）。下限按路线跨度推算，
  // 不能写死成「小街区」的量级，否则跨省路线只能看到几十公里，首尾站直接被裁掉。
  const fitPts = [...stops.map((s) => ({ x: s.x, y: s.y }))];
  spec.legs?.forEach((leg) => leg.forEach((p) => fitPts.push(p)));
  // 先量出路线跨度，反推「刚好铺满画面」所需的 scale，用它当下限
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of fitPts) {
    minX = Math.min(minX, p.x);
    minY = Math.min(minY, p.y);
    maxX = Math.max(maxX, p.x);
    maxY = Math.max(maxY, p.y);
  }
  const spanX = Math.max(260, maxX - minX);
  const spanY = Math.max(260, maxY - minY);
  const fitScale = Math.min((width * 0.72) / spanX, (height * 0.72 * 0.86) / spanY);
  const camAll = fitCamera(fitPts, width, height, 0.72, [Math.min(0.03, fitScale), 3.4]);
  // 跟拍近景：保持相对街区的尺度，而不是跟着总览一起缩小；
  // 否则跨省路线里每一站看到的仍是几百公里，失去「落到这一站」的感觉。
  const blockScale = 124 / 320; // 一个基础街区约占画面 1/3 宽
  const stayScale = Math.max(blockScale, Math.min(3.6, camAll.scale * 1.85));
  // 首站要承担地球俯冲后的第一次落脚，单独拉开层级；按原整体倍率只像湖区总览
  const firstScale = Math.max(stayScale, Math.min(14, stayScale * 3));
  const followOffset = (height * 0.16) / stayScale;

  const beats = beatSheet(stops.length, spec.stay);
  let t = 0;
  segs.push({ kind: 'intro', t0: 0, t1: beats.intro, cam: camAll });
  t = beats.intro;

  if (beats.overview > 0) {
    segs.push({ kind: 'overview', t0: t, t1: t + beats.overview, cam: camAll });
    t += beats.overview;
  }

  let km = 0;
  // 上一个赶路段结束时人物落地的广角机位；到站后据此俯冲放大进近景
  let arriveCam: Camera | undefined;
  for (let i = 0; i < stops.length; i += 1) {
    if (i > 0) {
      const real = spec.legs?.[i - 1];
      const path = real && real.length >= 2 ? real : buildRoute(stops[i - 1], stops[i], map.spacing, rnd);
      const cum = cumulative(path);
      const dist = cum[cum.length - 1];
      const kmLeg = dist / 1000;
      // 出行方式按段定：这一段的距离决定走路、骑车还是开车，
      // 影响赶路节奏（车最快、走路最慢）和画面里的人物贴图
      const legMode = spec.legModes?.[i - 1] ?? spec.mode;
      const speed = SPEED[legMode];
      const dur = Math.max(1.6, Math.min(6, 1.2 + kmLeg * speed));
      // 跟拍视野按这段路的实际距离算：路越长，镜头越广（scale 越小），
      // 让一整段在几屏内走完。否则跨省路段仍用近景，沿途上千张高 zoom 瓦片
      // 都要预取，缓存队列直接堵死；画面上也只看到无穷无尽的近处路面。
      // 下限是总览视野（不比全局还广），上限是站点近景（短途保持临场感）。
      const legScale = Math.max(camAll.scale, Math.min(stayScale, (width * 3) / Math.max(1, dist)));
      const legFollow = (height * 0.16) / legScale;
      const mid = pointAt(path, cum, dist / 2).p;
      const camA: Camera = { cx: mid.x, cy: mid.y - legFollow, scale: legScale };
      const leg: Leg = {
        kind: 'leg',
        t0: t,
        t1: t + dur,
        from: stops[i - 1],
        to: stops[i],
        path,
        cum,
        dist,
        camA,
        camB: camA,
        follow: legFollow,
        mode: legMode,
      };
      legs.push(leg);
      segs.push(leg);
      t += dur;
      km += kmLeg;
      // 记下赶路终点（人物到站那一刻）的广角机位，供到站俯冲用。
      // cx/cy 落在站点上，scale 沿用跟拍广角——到站后从这里放大进近景。
      arriveCam = { cx: stops[i].x, cy: stops[i].y - legFollow, scale: legScale };
    }
    // 两级音量：main 双图 + 定格，short 单图快过，首站略短让位给钩子
    const isMain = stops[i].rank === 'main';
    const stayDur = i === 0 ? Math.max(2, beats.short) : isMain ? beats.main : beats.short;
    // 首站用近景镜头，文案和人物先成为视觉主体，再交给照片
    const stopScale = i === 0 ? firstScale : stayScale;
    const stopOffset = (height * 0.16) / stopScale;
    const camA: Camera = {
      cx: stops[i].x,
      cy: stops[i].y - stopOffset,
      scale: stopScale,
    };
    const stay: Stay = {
      kind: 'stay',
      t0: t,
      t1: t + stayDur,
      stop: stops[i],
      index: i,
      km,
      camA,
      camB: { ...camA, scale: camA.scale * (isMain ? 1.06 : 1.03) },
      // 首站从地球俯冲落位，不走「到站俯冲」；其余站从赶路广角放大进来
      arriveCam: i > 0 ? arriveCam : undefined,
      brief: false,
    };
    stays.push(stay);
    segs.push(stay);
    t += stayDur;
  }

  segs.push({ kind: 'outro', t0: t, t1: t + beats.outro, cam: camAll, km });
  t += beats.outro;

  return { segs, duration: t, legs, stays, totalKm: km, camAll, stops, beats };
}

/** 每段起步先原地缩到跟拍广角，到位前人不走；镜头/人物/路线/里程共用这一条进度 */
const LEG_ZOOM_FRAC = 0.34;
function legWalk(seg: Leg, time: number, tl: Timeline): number {
  const raw = clamp01((time - seg.t0) / Math.max(0.001, seg.t1 - seg.t0));
  // 每一段都先「缩到位、再起步」，和到站俯冲是同一个道理：
  // 上一站拍完照，镜头先慢慢退到这段路的跟拍视野，人再动身。
  if (raw < LEG_ZOOM_FRAC) return 0;
  return easeInOut((raw - LEG_ZOOM_FRAC) / (1 - LEG_ZOOM_FRAC));
}

/** 到站俯冲在停留段里占的比例，和 camAt 里的 diveFrac 必须是同一个数 */
const STAY_DIVE_FRAC = 0.34;
/** 地址牌淡入/淡出各占的时长 */
const ADDR_FADE = 0.16;
/** 快门和照片落位之间的空档：让「咔嚓」自己成立，不跟照片挤在一起 */
const SHUTTER_GAP = 0.22;

export interface StayBeats {
  /** 主站：双图叠放 + 快门闪光；过场站：单图一闪而过 */
  isMain: boolean;
  /** 俯冲结束时刻（相对停留起点）：这之前镜头还在放大 */
  diveEnd: number;
  /** 地址牌上下场时刻 */
  addrAt: number;
  addrOut: number;
  /** 按快门：「咔嚓」那一下，闪光在这一刻最亮 */
  shutterAt: number;
  /** 照片开始落位：快门之后才动，先把「咔嚓」让出来 */
  cardAt: number;
  cardDur: number;
}

/**
 * 到站的先后节奏：先把俯冲做完，再报地址让人看清地名，最后才按快门出图。
 *
 * 原来是倒过来的——闪光在 0.46s 就响，而俯冲要 1.09s 才到位，
 * 等于镜头还在往前冲的时候就「拍」了一张，照片也跟着在放大的过程中弹出来。
 * 音效（soundCues）和画面共用这一份时间，避免改了画面忘了声音。
 */
export function stayBeats(stay: Stay): StayBeats {
  const dur = Math.max(0.001, stay.t1 - stay.t0);
  const isMain = stay.stop.rank === 'main' || stay.index === 0;
  // 首站是从地球俯冲落位的，停留段开始时已经在近景，不用再等一次
  const diveEnd = stay.index === 0 ? 0.08 : dur * STAY_DIVE_FRAC;
  const addrAt = diveEnd + 0.06;
  // 地址牌亮够时间才按快门，否则停留段里只闪一下，等于没报站
  const hold = isMain ? 0.62 : 0.5;
  const shutterAt = addrAt + ADDR_FADE + hold;
  // 快门和照片之间留一道缝：「咔嚓」先单独成立，照片再落下来
  const cardAt = shutterAt + SHUTTER_GAP;
  return {
    isMain,
    diveEnd,
    addrAt,
    addrOut: shutterAt - ADDR_FADE,
    shutterAt,
    cardAt,
    // 照片进场：从上往下落到桌面上，主站慢一点看清动作，过场站快
    cardDur: isMain ? 0.52 : 0.34,
  };
}

export function camAt(tl: Timeline, time: number): Camera {
  const seg = tl.segs.find((s) => time >= s.t0 && time < s.t1) ?? tl.segs[tl.segs.length - 1];
  if (!seg) return tl.camAll;
  if (seg.kind === 'intro') {
    const first = tl.stays[0]?.camA;
    if (!first) return seg.cam;
    const dur = Math.max(0.001, seg.t1 - seg.t0);
    // 「对准」必须在地球旋转阶段完成：cx/cy 跟着球体从非洲转到目的地的过程，
    // 一路从路线总览中心移到首站正上方。等球体淡出时视野已经在首站头顶，
    // overview 只需垂直落下，不会再出现「先横移一下、再继续俯冲」。
    const aim = easeInOut(clamp01((time - seg.t0) / (dur * 0.78)));
    // 球体放大时，底图同步从总览缩到区域视野（缩放仍和球体放大同步）
    const dive = easeInOut(clamp01((time - (seg.t1 - 0.72)) / 0.72));
    return {
      cx: lerp(seg.cam.cx, first.cx, aim),
      cy: lerp(seg.cam.cy, first.cy, aim),
      scale: seg.cam.scale * lerp(1, 0.38, dive),
    };
  }
  if (seg.kind === 'overview') {
    const first = tl.stays[0]?.camA;
    if (!first) return seg.cam;
    const dur = Math.max(0.001, seg.t1 - seg.t0);
    // 位置已在 intro 的地球旋转阶段对准首站，这里只剩一件事：垂直俯冲。
    // 中心全程钉死在首站，只有 scale 从区域视野放大到首站近景，
    // 不会再有俯冲中途又横移一下的别扭感。
    const dive = easeInOut(clamp01((time - seg.t0) / dur));
    const base = seg.cam.scale * 0.38;
    return {
      cx: first.cx,
      cy: first.cy,
      scale: base * (first.scale / base) ** dive,
    };
  }
  if (seg.kind === 'outro') return seg.cam;

  const raw = clamp01((time - seg.t0) / Math.max(0.001, seg.t1 - seg.t0));

  if (seg.kind === 'leg') {
    const move = legWalk(seg, time, tl);
    const here = pointAt(seg.path, seg.cum, seg.dist * move).p;
    // 跟拍倍率在 buildTimeline 里已按这段路的距离算进 camA.scale：
    // 短途近景、长途广角，一段路几屏走完。这里直接用，不再二次缩退。
    const scale = seg.camA.scale;
    // 每段都先「原地缩到跟拍广角、人再起步」：上一站拍完照，
    // 镜头从站点近景慢慢退到这段路的视野，到位后人物才沿路走。
    // 原来只有首段这么做，其余段一边走一边缩，看得人发晕。
    const fromStay = tl.stays.find((s) => s.stop === seg.from);
    const fromScale = (fromStay?.camB.scale ?? scale) > scale ? (fromStay?.camB.scale ?? scale) : scale;
    const zoom = easeInOut(clamp01(raw / LEG_ZOOM_FRAC));
    const s = fromScale * (scale / fromScale) ** zoom;
    return {
      cx: here.x,
      // 缩小时同步改机位偏移，人物的屏幕位置才不会向下跳
      cy: here.y - seg.follow * (scale / s),
      scale: s,
    };
  }

  // 到站：先从上一段赶路的广角机位俯冲放大到站点近景，到位后再缓慢推近。
  // 原来一到站 scale 直接跳成近景，是硬切；现在这段俯冲给出「落地」的过程。
  if (seg.kind === 'stay' && seg.arriveCam) {
    const a = seg.arriveCam;
    // 俯冲必须和 stayBeats 用同一个比例：出图时刻是按它算出来的，
    // 两处不一致就会出现「还在放大就按了快门」
    const dive = easeInOut(clamp01(raw / STAY_DIVE_FRAC));
    const scale = a.scale * (seg.camA.scale / a.scale) ** dive;
    // 中心点放大：站点钉死在屏幕同一位置（离屏幕中心固定像素），只放大内容。
    // 之前用 lerp(cy) 会让站点在画面里上下游走，看着像斜着飞，不是纯俯冲。
    const screenOffset = (seg.stop.y - a.cy) * a.scale;
    return {
      cx: seg.stop.x,
      cy: seg.stop.y - screenOffset / scale,
      scale,
    };
  }

  const e = easeInOut(raw);
  return {
    cx: lerp(seg.camA.cx, seg.camB.cx, e),
    cy: lerp(seg.camA.cy, seg.camB.cy, e),
    scale: seg.camA.scale * (seg.camB.scale / seg.camA.scale) ** e,
  };
}

export function soundCues(tl: Timeline, bpm: number): SoundCue[] {
  const cues: SoundCue[] = [{ t: 0.05, type: 'whoosh', gain: 0.7 }];
  const beat = 60 / Math.max(60, bpm);
  for (const leg of tl.legs) {
    for (let t = leg.t0 + beat / 2; t < leg.t1 - 0.1; t += beat / 2) {
      cues.push({ t, type: 'step', gain: 0.45 });
    }
  }
  for (const stay of tl.stays) {
    // 音量跟着镜头分级：主站上行双音 + 快门，过场站快门更轻、pop 更小。
    // 时间点全部取自 stayBeats，和画面里「报地址→咔嚓→照片落位」一一对上，
    // 否则会出现画面还在放大、快门声先响的错位。
    const beats = stayBeats(stay);
    if (beats.isMain) {
      cues.push({ t: stay.t0 + beats.addrAt, type: 'chime', gain: 0.5 });
      // 「咔嚓」单独落在快门时刻：照片是之后才落位的，声音不能和它挤在一起
      cues.push({ t: stay.t0 + beats.shutterAt, type: 'shutter', gain: 0.95 });
      cues.push({ t: stay.t0 + beats.cardAt + beats.cardDur * 0.5, type: 'pop', gain: 0.55 });
    } else {
      cues.push({ t: stay.t0 + beats.shutterAt, type: 'shutter', gain: 0.42 });
      cues.push({ t: stay.t0 + beats.cardAt + 0.05, type: 'pop', gain: 0.28 });
    }
  }
  const outro = tl.segs[tl.segs.length - 1];
  const photos = tl.stops.reduce((sum, s) => sum + Math.min(2, s.photos.length), 0);
  for (let i = 0; i < photos; i += 1) {
    cues.push({ t: outro.t0 + 0.4 + i * 0.16, type: 'pop', gain: 0.32 });
  }
  cues.push({ t: outro.t0 + 0.55 + photos * 0.16, type: 'ding', gain: 0.45 });
  return cues.sort((a, b) => a.t - b.t);
}

function roundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, Math.max(0, Math.min(r, w / 2, h / 2)));
}

function withShadow(
  ctx: CanvasRenderingContext2D,
  draw: () => void,
  blur: number,
  dy: number,
  color = 'rgba(72,52,26,0.28)',
): void {
  ctx.save();
  ctx.shadowColor = color;
  ctx.shadowBlur = blur;
  ctx.shadowOffsetY = dy;
  draw();
  ctx.restore();
}

function fillSticker(
  ctx: CanvasRenderingContext2D,
  unit: number,
  color: string,
  build: () => void,
): void {
  build();
  ctx.fillStyle = color;
  ctx.fill();
  build();
  ctx.strokeStyle = RIM;
  ctx.lineWidth = 10 * unit;
  ctx.stroke();
  build();
  ctx.strokeStyle = OUTLINE;
  ctx.lineWidth = 3 * unit;
  ctx.stroke();
}

function strokeSticker(
  ctx: CanvasRenderingContext2D,
  unit: number,
  color: string,
  width: number,
  build: () => void,
): void {
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  build();
  ctx.strokeStyle = RIM;
  ctx.lineWidth = width + 9 * unit;
  ctx.stroke();
  build();
  ctx.strokeStyle = OUTLINE;
  ctx.lineWidth = width + 4 * unit;
  ctx.stroke();
  build();
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.stroke();
}

/** 贴图版人物/车辆：底边中点对准脚下的点，按前进方向翻面 */
function drawSprite(
  ctx: CanvasRenderingContext2D,
  sprite: Sprite,
  x: number,
  y: number,
  height: number,
  opts: { facing: number; hop: number; unit: number; rot?: number },
): void {
  const { img, face, ratio } = sprite;
  const h = height * ratio;
  const w = (img.naturalWidth / img.naturalHeight) * h;

  // 接地阴影：贴图四周是透明边，没有影子会像浮在地图上
  ctx.save();
  ctx.globalAlpha = 0.2;
  ctx.fillStyle = '#4a3a22';
  ctx.beginPath();
  ctx.ellipse(x, y, w * 0.28, Math.max(3, 7 * opts.unit), 0, 0, TAU);
  ctx.fill();
  ctx.restore();

  ctx.save();
  ctx.translate(x, y - opts.hop);
  if (opts.rot) ctx.rotate(opts.rot);
  ctx.scale(opts.facing * face, 1);
  ctx.drawImage(img, -w / 2, -h, w, h);
  ctx.restore();
}

function drawAvatar(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  height: number,
  opts: { phase: number; facing: number; pose: 'walk' | 'snap'; hop: number; unit: number },
): void {
  const s = height / 420;
  const { phase, facing, pose, hop, unit } = opts;
  const swing = pose === 'walk' ? Math.sin(phase) * 22 : 4;
  const lift = pose === 'walk' ? Math.abs(Math.cos(phase)) * 6 : 0;

  ctx.save();
  // 让脚底正好落在传入的点上：本地坐标里脚底在 y≈404、身体中心在 x≈147
  ctx.translate(x - facing * 147 * s, y - hop - 404 * s);
  ctx.scale(facing * s, s);

  ctx.save();
  ctx.globalAlpha = 0.2;
  ctx.fillStyle = '#4a3a22';
  ctx.beginPath();
  ctx.ellipse(147, 410, 62, 13, 0, 0, TAU);
  ctx.fill();
  ctx.restore();

  fillSticker(ctx, unit, BAG, () => {
    roundRect(ctx, 66, 206, 58, 92, 20);
  });

  strokeSticker(ctx, unit, PANTS, 26, () => {
    ctx.beginPath();
    ctx.moveTo(140, 330);
    ctx.lineTo(116 - swing * 0.5, 384 - lift);
    ctx.moveTo(168, 330);
    ctx.lineTo(196 + swing * 0.5, 384 - lift * 0.5);
  });

  fillSticker(ctx, unit, '#fffdf6', () => {
    ctx.beginPath();
    ctx.ellipse(110 - swing * 0.5, 396 - lift, 25, 13, 0, 0, TAU);
    ctx.moveTo(228 + swing * 0.5, 396 - lift * 0.5);
    ctx.ellipse(202 + swing * 0.5, 396 - lift * 0.5, 25, 13, 0, 0, TAU);
  });

  fillSticker(ctx, unit, TOP, () => {
    roundRect(ctx, 106, 216, 96, 122, 30);
  });

  if (pose === 'snap') {
    strokeSticker(ctx, unit, TOP, 22, () => {
      ctx.beginPath();
      ctx.moveTo(176, 248);
      ctx.lineTo(212, 180);
      ctx.moveTo(146, 250);
      ctx.lineTo(198, 186);
    });
  } else {
    strokeSticker(ctx, unit, TOP, 22, () => {
      ctx.beginPath();
      ctx.moveTo(130, 244);
      ctx.lineTo(110 - swing * 0.3, 300);
      ctx.moveTo(180, 244);
      ctx.lineTo(208 + swing * 0.3, 296);
    });
  }

  fillSticker(ctx, unit, '#eef2f6', () => {
    ctx.beginPath();
    ctx.arc(155, 120, 84, 0, TAU);
  });

  fillSticker(ctx, unit, SKIN, () => {
    ctx.beginPath();
    ctx.arc(155, 126, 74, 0, TAU);
  });

  fillSticker(ctx, unit, HAIR, () => {
    ctx.beginPath();
    ctx.arc(155, 118, 76, Math.PI * 1.02, TAU * 0.995);
    ctx.lineTo(230, 120);
    ctx.lineTo(226, 96);
    ctx.lineTo(190, 60);
    ctx.lineTo(120, 58);
    ctx.lineTo(84, 100);
    ctx.closePath();
    ctx.moveTo(84, 100);
    ctx.lineTo(104, 146);
    ctx.lineTo(112, 96);
    ctx.closePath();
  });

  if (pose === 'snap') {
    fillSticker(ctx, unit, '#41464f', () => {
      roundRect(ctx, 176, 96, 84, 62, 10);
    });
    fillSticker(ctx, unit, '#9fc4e8', () => {
      ctx.beginPath();
      ctx.arc(218, 127, 20, 0, TAU);
    });
    fillSticker(ctx, unit, '#41464f', () => {
      roundRect(ctx, 190, 88, 22, 12, 3);
    });
  } else {
    ctx.fillStyle = OUTLINE;
    ctx.beginPath();
    ctx.ellipse(186, 132, 8.5, 11, 0, 0, TAU);
    ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(188.5, 128, 3.2, 0, TAU);
    ctx.fill();
    ctx.strokeStyle = OUTLINE;
    ctx.lineWidth = 4 * unit;
    ctx.beginPath();
    ctx.arc(192, 152, 15, 0.15 * Math.PI, 0.75 * Math.PI);
    ctx.stroke();
  }

  ctx.fillStyle = 'rgba(255,138,120,0.5)';
  ctx.beginPath();
  ctx.ellipse(212, 156, 14, 8, 0, 0, TAU);
  ctx.fill();

  ctx.restore();
}

function drawRouteLeg(
  ctx: CanvasRenderingContext2D,
  leg: Leg,
  cam: Camera,
  width: number,
  height: number,
  progress: number,
  unit: number,
  active: boolean,
): void {
  const toScreen = (p: Pt) => project(cam, p, width, height);
  const full = leg.path.map(toScreen);
  if (full.length < 2) return;

  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  // 真实道路一段能有五千多点，全量描三遍会掉帧。按屏幕外扩一段裁剪，
  // 连续的可见点才连成线——拐出屏幕再拐回来不会被一段直线跨屏连上。
  const pad = 160;
  const visible: Pt[][] = [];
  let run: Pt[] = [];
  for (const p of full) {
    if (p.x >= -pad && p.x <= width + pad && p.y >= -pad && p.y <= height + pad) {
      run.push(p);
    } else if (run.length) {
      if (run.length > 1) visible.push(run);
      run = [];
    }
  }
  if (run.length > 1) visible.push(run);

  if (progress < 1) {
    // 还没走到的部分：只画虚线，不铺白底，否则在真实地图上会被看成一条白色道路
    ctx.setLineDash([Math.max(4, 6 * unit), Math.max(9, 13 * unit)]);
    ctx.strokeStyle = active ? 'rgba(190,58,42,0.78)' : 'rgba(184,96,74,0.5)';
    ctx.lineWidth = Math.max(3, 5 * unit);
    for (const seg of visible) {
      ctx.beginPath();
      seg.forEach((p, i) => (i === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
      ctx.stroke();
    }
    ctx.setLineDash([]);
  }

  if (progress > 0) {
    const target = leg.cum[leg.cum.length - 1] * progress;
    const walked: Pt[] = [];
    for (let i = 0; i < leg.path.length; i += 1) {
      if (leg.cum[i] <= target) walked.push(full[i]);
      else {
        walked.push(toScreen(pointAt(leg.path, leg.cum, target).p));
        break;
      }
    }
    const done: Pt[][] = [];
    let run: Pt[] = [];
    for (const p of walked) {
      if (p.x >= -pad && p.x <= width + pad && p.y >= -pad && p.y <= height + pad) {
        run.push(p);
      } else if (run.length) {
        if (run.length > 1) done.push(run);
        run = [];
      }
    }
    if (run.length > 1) done.push(run);

    for (const pts of done) {
      ctx.beginPath();
      pts.forEach((p, i) => (i === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
      // 走线用偏冷的深红：高德底图的高速/国道本身就是橙色，同色会糊在一起
      ctx.strokeStyle = 'rgba(255,250,240,0.92)';
      ctx.lineWidth = Math.max(9, 17 * unit);
      ctx.stroke();
      ctx.strokeStyle = '#c0342a';
      ctx.lineWidth = Math.max(5.5, 10 * unit);
      ctx.stroke();
      ctx.strokeStyle = 'rgba(255,214,196,0.55)';
      ctx.lineWidth = Math.max(1.2, 2.2 * unit);
      ctx.stroke();
    }
  }
  ctx.restore();
}

function drawPin(
  ctx: CanvasRenderingContext2D,
  stop: VlogStop,
  cam: Camera,
  width: number,
  height: number,
  unit: number,
  state: 'todo' | 'current' | 'done',
  index: number,
  withLabel = true,
): void {
  const p = project(cam, stop, width, height);
  const r = (state === 'current' ? 16 : 11) * unit;

  ctx.save();
  ctx.shadowColor = 'rgba(70,48,22,0.3)';
  ctx.shadowBlur = 10 * unit;
  ctx.beginPath();
  ctx.arc(p.x, p.y, r, 0, TAU);
  ctx.fillStyle = state === 'done' ? '#c95a34' : state === 'current' ? '#f4a259' : '#fffaf0';
  ctx.fill();
  ctx.restore();

  ctx.beginPath();
  ctx.arc(p.x, p.y, r, 0, TAU);
  ctx.strokeStyle = '#c95a34';
  ctx.lineWidth = Math.max(1.4, 2.6 * unit);
  ctx.stroke();

  if (state === 'done') {
    ctx.strokeStyle = '#fff8ea';
    ctx.lineWidth = Math.max(1.4, 3 * unit);
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(p.x - r * 0.36, p.y);
    ctx.lineTo(p.x - r * 0.04, p.y + r * 0.34);
    ctx.lineTo(p.x + r * 0.4, p.y - r * 0.32);
    ctx.stroke();
  } else {
    ctx.fillStyle = state === 'current' ? '#fff8ea' : '#c95a34';
    ctx.font = `700 ${Math.round(13 * unit)}px "SFMono-Regular", ui-monospace, monospace`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(index + 1), p.x, p.y + 0.5 * unit);
  }

  // 小人站在这一站时不再画站名，否则会被身体挡住半个字（信息由照片卡片承担）
  if (!withLabel) return;

  ctx.font = `600 ${Math.round(20 * unit)}px "PingFang SC", "Hiragino Sans GB", sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const boxW = ctx.measureText(stop.name).width + 26 * unit;
  const boxH = 32 * unit;
  const boxY = p.y - r - boxH - 5 * unit;
  ctx.fillStyle = state === 'current' ? 'rgba(255,250,240,0.96)' : 'rgba(255,250,240,0.8)';
  withShadow(
    ctx,
    () => {
      roundRect(ctx, p.x - boxW / 2, boxY, boxW, boxH, boxH / 2);
      ctx.fill();
    },
    10 * unit,
    3 * unit,
    'rgba(80,56,24,0.16)',
  );
  ctx.fillStyle = state === 'current' ? '#7c4326' : '#8b7350';
  ctx.fillText(stop.name, p.x, boxY + boxH / 2 + 0.5 * unit);
}

function drawCover(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement | undefined,
  x: number,
  y: number,
  w: number,
  h: number,
): void {
  if (img && img.complete && img.naturalWidth) {
    const scale = Math.max(w / img.naturalWidth, h / img.naturalHeight);
    const dw = img.naturalWidth * scale;
    const dh = img.naturalHeight * scale;
    ctx.drawImage(img, x + (w - dw) / 2, y + (h - dh) / 2, dw, dh);
    return;
  }
  ctx.fillStyle = '#e5d8bd';
  ctx.fillRect(x, y, w, h);
  ctx.fillStyle = '#bda88a';
  ctx.font = `500 ${Math.round(h * 0.08)}px "PingFang SC", sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('照片载入中', x + w / 2, y + h / 2);
}

function drawPhotoCard(
  ctx: CanvasRenderingContext2D,
  photo: VlogPhoto,
  cx: number,
  cy: number,
  cardW: number,
  progress: number,
  rotation: number,
  caption: string,
  sub: string,
  unit: number,
  cardH?: number,
): void {
  const pad = 16 * unit;
  const imageH = cardH ? cardH - pad * 2 - 76 * unit : cardW * 0.72;
  const captionH = 76 * unit;
  const h = cardH ?? imageH + pad * 2 + captionH;
  const p = clamp01(progress);
  const settle = easeOut(p);
  /**
   * 落位动画：照片从上方带一点倾角掉下来，落定时刚好归正。
   *
   * 原来只有「从 0.84 放大到 1 + 一点回弹」，看着像照片自己在膨胀。
   * 现在多了位移和倾角，读起来是「一张实体照片被放到桌面上」：
   * 起手稍微大一点（离镜头近）、偏 4°，落下过程中缩小、转正。
   */
  const scale = 1.1 - 0.1 * settle + Math.sin(p * Math.PI) * 0.015;
  const drop = (1 - settle) * 86 * unit;
  const tilt = rotation - (1 - settle) * 0.055;
  const alpha = clamp01(progress * 3.2);

  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.translate(cx, cy - drop);
  ctx.rotate(tilt);
  ctx.scale(scale, scale);
  ctx.translate(-cardW / 2, -h / 2);

  withShadow(
    ctx,
    () => {
      roundRect(ctx, 0, 0, cardW, h, 20 * unit);
      ctx.fillStyle = '#fffdf7';
      ctx.fill();
    },
    36 * unit,
    16 * unit,
    'rgba(60,40,16,0.3)',
  );

  const iw = cardW - pad * 2;
  ctx.save();
  roundRect(ctx, pad, pad, iw, imageH, 8 * unit);
  ctx.clip();
  drawCover(ctx, photo.image, pad, pad, iw, imageH);
  ctx.restore();

  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#3f3222';
  ctx.font = `700 ${Math.round(30 * unit)}px "PingFang SC", "Hiragino Sans GB", sans-serif`;
  ctx.fillText(caption, pad + 4 * unit, pad + imageH + 30 * unit);

  ctx.fillStyle = '#8a7350';
  ctx.font = `500 ${Math.round(20 * unit)}px "PingFang SC", "Hiragino Sans GB", sans-serif`;
  ctx.fillText(sub, pad + 4 * unit, pad + imageH + 60 * unit);

  ctx.restore();
}

/**
 * 站卡双图叠放：主卡 4:3 满幅，副卡小一号压在右下、错开一点角度。
 * 照片只有一张时退化成原来的单卡，不硬凑。
 */
function drawPhotoStack(
  ctx: CanvasRenderingContext2D,
  photos: VlogPhoto[],
  cx: number,
  cy: number,
  cardW: number,
  progress: number,
  caption: string,
  sub: string,
  unit: number,
  opacity = 1,
): void {
  const [main, second, third] = photos;

  if (!second) {
    ctx.save();
    ctx.globalAlpha = opacity;
    drawPhotoCard(ctx, main, cx, cy, cardW, progress, -0.03, caption, sub, unit);
    ctx.restore();
    return;
  }

  // 第三张（如果有）压在最下面，露一个角就够，像随手摊开的一叠
  if (third) {
    const thirdP = clamp01((progress - 0.34) / 0.62);
    if (thirdP > 0) {
      const w3 = cardW * 0.42;
      const h3 = w3 * 0.9;
      ctx.save();
      ctx.globalAlpha = clamp01(thirdP * 2.6) * 0.96 * opacity;
      ctx.translate(cx - cardW * 0.3, cy + cardW * 0.3);
      ctx.rotate(-0.085);
      ctx.scale(0.82 + 0.18 * easeOut(clamp01(thirdP)), 0.82 + 0.18 * easeOut(clamp01(thirdP)));
      withShadow(
        ctx,
        () => {
          roundRect(ctx, -w3 / 2, -h3 / 2, w3, h3, 14 * unit);
          ctx.fillStyle = '#fffdf7';
          ctx.fill();
        },
        24 * unit,
        10 * unit,
        'rgba(60,40,16,0.3)',
      );
      const p3 = 9 * unit;
      ctx.save();
      roundRect(ctx, -w3 / 2 + p3, -h3 / 2 + p3, w3 - p3 * 2, h3 - p3 * 2, 6 * unit);
      ctx.clip();
      drawCover(ctx, third.image, -w3 / 2 + p3, -h3 / 2 + p3, w3 - p3 * 2, h3 - p3 * 2);
      ctx.restore();
      ctx.restore();
    }
  }

  // 副卡先入场（在主卡后面），主卡随后压上来，读起来像把照片一张张摊在桌上
  const secondP = clamp01((progress - 0.2) / 0.7);
  if (secondP > 0) {
    const w2 = cardW * 0.56;
    const h2 = w2 * 0.86;
    const p2 = clamp01(secondP);
    const scale = 0.82 + 0.18 * easeOut(p2);
    ctx.save();
    ctx.globalAlpha = clamp01(secondP * 3) * opacity;
    ctx.translate(cx + cardW * 0.26, cy + cardW * 0.34);
    ctx.rotate(0.055);
    ctx.scale(scale, scale);
    withShadow(
      ctx,
      () => {
        roundRect(ctx, -w2 / 2, -h2 / 2, w2, h2, 16 * unit);
        ctx.fillStyle = '#fffdf7';
        ctx.fill();
      },
      30 * unit,
      14 * unit,
      'rgba(60,40,16,0.34)',
    );
    const pad2 = 11 * unit;
    ctx.save();
    roundRect(ctx, -w2 / 2 + pad2, -h2 / 2 + pad2, w2 - pad2 * 2, h2 - pad2 * 2, 7 * unit);
    ctx.clip();
    drawCover(ctx, second.image, -w2 / 2 + pad2, -h2 / 2 + pad2, w2 - pad2 * 2, h2 - pad2 * 2);
    ctx.restore();
    ctx.restore();
  }

  ctx.save();
  ctx.globalAlpha = opacity;
  drawPhotoCard(ctx, main, cx, cy, cardW, progress, -0.028, caption, sub, unit);
  ctx.restore();
}

function drawChip(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  text: string,
  unit: number,
  opts: { size?: number; accent?: boolean; align?: 'left' | 'right' | 'center' } = {},
): number {
  const size = opts.size ?? 22;
  ctx.font = `600 ${Math.round(size * unit)}px "PingFang SC", "Hiragino Sans GB", sans-serif`;
  const w = ctx.measureText(text).width + 30 * unit;
  const h = (size + 20) * unit;
  const left = opts.align === 'right' ? x - w : opts.align === 'center' ? x - w / 2 : x;
  ctx.fillStyle = opts.accent ? 'rgba(201,90,52,0.95)' : 'rgba(255,252,243,0.93)';
  withShadow(
    ctx,
    () => {
      roundRect(ctx, left, y, w, h, h / 2);
      ctx.fill();
    },
    14 * unit,
    5 * unit,
    'rgba(80,56,24,0.18)',
  );
  ctx.fillStyle = opts.accent ? '#fff8ea' : '#7c6444';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, left + w / 2, y + h / 2 + 0.5 * unit);
  return w;
}

/**
 * 到站地名牌：比普通 chip 重得多的一块「站牌」。
 *
 * 原来复用的是小 chip（22~30px 半透明奶白底），压在高德底图的路名和 POI 里
 * 根本分辨不出来——等于没报站。这里改成实底奶白牌 + 描边 + 投影 + 左侧定位点，
 * 字号翻倍，还带一个指向人物的小三角，让人一眼知道「现在到这儿了」。
 */
function drawPlaceLabel(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  text: string,
  unit: number,
  opts: { size: number; alpha: number; pop: number },
): void {
  const { size, alpha, pop } = opts;
  const padX = 34 * unit;
  const h = (size + 30) * unit;
  const font = (px: number) =>
    `800 ${Math.round(px)}px "PingFang SC", "Hiragino Sans GB", "Noto Sans SC", sans-serif`;
  ctx.save();
  ctx.font = font(size * unit);
  let textW = ctx.measureText(text).width;
  // 名字太长就缩字号，别让牌子顶到画布两边
  const maxTextW = 820 * unit - padX * 2;
  if (textW > maxTextW && textW > 0) {
    const k = maxTextW / textW;
    ctx.font = font(size * unit * k);
    textW = ctx.measureText(text).width;
  }
  const dot = 17 * unit;
  const w = textW + padX * 2 + dot;
  const tail = 17 * unit;

  ctx.globalAlpha = alpha;
  ctx.translate(x, y);
  // 从下方弹出来一点点，比纯淡入更抓眼
  ctx.scale(pop, pop);

  // 指向人物的小三角（和牌身同色，先画，牌身盖住接缝）
  ctx.fillStyle = 'rgba(255,251,242,0.98)';
  ctx.beginPath();
  ctx.moveTo(-15 * unit, 0);
  ctx.lineTo(0, tail);
  ctx.lineTo(15 * unit, 0);
  ctx.closePath();
  ctx.fill();

  withShadow(
    ctx,
    () => {
      ctx.fillStyle = 'rgba(255,251,242,0.98)';
      roundRect(ctx, -w / 2, -h, w, h, h / 2);
      ctx.fill();
    },
    26 * unit,
    10 * unit,
    'rgba(52,32,8,0.34)',
  );
  ctx.strokeStyle = 'rgba(178,104,50,0.5)';
  ctx.lineWidth = 3.2 * unit;
  roundRect(ctx, -w / 2, -h, w, h, h / 2);
  ctx.stroke();

  // 左侧定位点：红点 + 白圈，和地图图钉呼应
  const dotX = -w / 2 + padX * 0.72;
  ctx.beginPath();
  ctx.arc(dotX, -h / 2, dot, 0, TAU);
  ctx.fillStyle = '#c0342a';
  ctx.fill();
  ctx.beginPath();
  ctx.arc(dotX, -h / 2, dot * 0.38, 0, TAU);
  ctx.fillStyle = '#fff8ea';
  ctx.fill();

  ctx.font = ctx.font;
  ctx.fillStyle = '#3d2710';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, dot / 2, -h / 2 + 1.5 * unit);
  ctx.restore();
}


/** 驾车模式的小车：侧面视角，人从车顶探出头，和步行小人共用一套贴纸描边 */
function drawCar(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  size: number,
  opts: { facing: number; unit: number; bob: number },
): void {
  const s = size / 210;
  const { facing, unit, bob } = opts;

  ctx.save();
  ctx.translate(x, y - bob);
  ctx.scale(facing * s, s);

  ctx.save();
  ctx.globalAlpha = 0.22;
  ctx.fillStyle = '#3a2c18';
  ctx.beginPath();
  ctx.ellipse(0, -2, 112, 16, 0, 0, TAU);
  ctx.fill();
  ctx.restore();

  // 轮子
  for (const wx of [-62, 62]) {
    fillSticker(ctx, unit, '#3b3b40', () => {
      ctx.beginPath();
      ctx.arc(wx, -26, 26, 0, TAU);
    });
    fillSticker(ctx, unit, '#efe8d6', () => {
      ctx.beginPath();
      ctx.arc(wx, -26, 10, 0, TAU);
    });
  }

  // 车厢
  fillSticker(ctx, unit, '#cfd8d2', () => {
    roundRect(ctx, -102, -108, 204, 76, 24);
  });
  // 车顶
  fillSticker(ctx, unit, '#cfd8d2', () => {
    roundRect(ctx, -56, -152, 122, 52, 20);
  });
  // 窗
  fillSticker(ctx, unit, '#bfd9e6', () => {
    roundRect(ctx, -48, -144, 52, 34, 10);
  });
  fillSticker(ctx, unit, '#bfd9e6', () => {
    roundRect(ctx, 14, -144, 48, 34, 10);
  });
  // 后厢的红色箱子
  fillSticker(ctx, unit, '#e26146', () => {
    roundRect(ctx, -112, -148, 48, 32, 9);
  });
  // 车灯
  fillSticker(ctx, unit, '#ffe6a2', () => {
    ctx.beginPath();
    ctx.ellipse(96, -66, 12, 9, 0, 0, TAU);
  });

  // 探出头的司机
  fillSticker(ctx, unit, '#f8d6bd', () => {
    ctx.beginPath();
    ctx.arc(-6, -164, 28, 0, TAU);
  });
  fillSticker(ctx, unit, HAIR, () => {
    ctx.beginPath();
    ctx.arc(-6, -171, 28, Math.PI * 1.06, Math.PI * 1.94);
    ctx.closePath();
  });
  ctx.fillStyle = '#2b2018';
  ctx.beginPath();
  ctx.arc(12, -162, 3.2, 0, TAU);
  ctx.fill();

  ctx.restore();
}

/** 按出行方式粗估耗时（分钟）：片头和总览共用同一套口径，不能两处各算一遍 */
function estimateMinutes(km: number, mode: 'walk' | 'hike' | 'bike' | 'drive'): number {
  const speed = mode === 'walk' ? 4.2 : mode === 'hike' ? 3.6 : mode === 'bike' ? 12 : 44;
  return Math.max(1, Math.round(km / speed));
}

/** 片头：纸面地球自转后快速放大俯冲，再把镜头交给目的地地图 */

/** 片头底色：参考片同款暖米色纸，只保留极轻的明暗变化 */
const SPACE_TOP = '#ede9dc';
const SPACE_BOT = '#e7e1d1';

/**
 * 球缘：一层极淡的水彩边，不是太空辉光。
 *
 * 参考片里地球周围没有发光，只有一圈暖灰柔影。
 * 做成蓝色辉光，立刻就从手账跳到了科幻片。
 */
function drawAtmosphere(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  r: number,
  unit: number,
): void {
  const halo = ctx.createRadialGradient(cx, cy, r * 0.96, cx, cy, r * 1.2);
  halo.addColorStop(0, 'rgba(112,108,94,0.22)');
  halo.addColorStop(0.48, 'rgba(112,108,94,0.10)');
  halo.addColorStop(1, 'rgba(112,108,94,0)');
  ctx.fillStyle = halo;
  ctx.beginPath();
  ctx.arc(cx, cy, r * 1.2, 0, TAU);
  ctx.fill();

  // 球缘只留一道低对比的干笔边
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, TAU);
  ctx.strokeStyle = 'rgba(112,130,136,0.24)';
  ctx.lineWidth = Math.max(0.8, 1.25 * unit);
  ctx.stroke();
}

/**
 * 纸面颗粒：不是星空，而是纸张的纤维感。
 * 深色底上撒白点是星，纸底上再撒白点就脏了——所以这里只做极轻的明暗噪点，
 * 让大面积纯色不至于像一块占位色块。
 */
function drawPaperGrain(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  unit: number,
  opacity = 1,
): void {
  ctx.save();
  const rnd = mulberry32(20261130);
  for (let i = 0; i < 160; i += 1) {
    const x = rnd() * width;
    const y = rnd() * height;
    const r = (0.8 + rnd() * 1.6) * unit;
    ctx.globalAlpha = opacity * (0.05 + rnd() * 0.06);
    ctx.fillStyle = rnd() < 0.5 ? '#8a7350' : '#fffdf6';
    ctx.beginPath();
    ctx.arc(x, y, r, 0, TAU);
    ctx.fill();
  }
  ctx.restore();
}

function drawIntro(
  ctx: CanvasRenderingContext2D,
  time: number,
  width: number,
  height: number,
  unit: number,
  origin?: LngLat,
): void {
  const cx = width / 2;
  const cy = height * 0.5;

  // 起始直径约占画面宽度 81%，后段快速放大到球体冲出画面
  const r0 = width * 0.406;
  const settle = lerp(0.98, 1.02, easeOut(clamp01(time / 2.35)));
  const dive = easeInOut(clamp01((time - 2.28) / 0.72));
  const r = r0 * settle * lerp(1, 2.2, dive);
  const paperA = 1 - clamp01((time - 2.52) / 0.48);
  const globeFade = clamp01((time - 2.58) / 0.42);
  const globeA = 1 - globeFade * globeFade;

  if (paperA > 0) {
    ctx.save();
    ctx.globalAlpha = paperA;
    const bg = ctx.createLinearGradient(0, 0, width * 0.3, height);
    bg.addColorStop(0, SPACE_TOP);
    bg.addColorStop(1, SPACE_BOT);
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, width, height);
    ctx.restore();
    drawPaperGrain(ctx, width, height, unit, paperA);
  }

  // 没有带 GPS 的照片就没有落点，片头只留纸面，不拿预设坐标画一个假地球
  if (!origin) return;

  ctx.save();
  ctx.globalAlpha = globeA;
  drawAtmosphere(ctx, cx, cy, r, unit);

  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, TAU);
  ctx.clip();
  const sea = ctx.createRadialGradient(cx - r * 0.28, cy - r * 0.34, r * 0.08, cx + r * 0.08, cy + r * 0.16, r * 1.08);
  sea.addColorStop(0, '#9fc9dd');
  sea.addColorStop(0.56, '#94bfd8');
  sea.addColorStop(1, '#8ab7d1');
  ctx.fillStyle = sea;
  ctx.fillRect(cx - r, cy - r, r * 2, r * 2);

  drawGlobe(ctx, {
    cx,
    cy,
    r,
    center: origin,
    // 从非洲一侧缓慢转到目的地，和参考片的视线移动一致
    spin: lerp(-1.85, 0, easeInOut(clamp01(time / 2.35))),
    unit,
    time,
    theme: 'paper',
    landAlpha: globeA,
    targetAlpha: 0,
  });
  ctx.restore();

  ctx.restore();
}

function drawOutroWall(
  ctx: CanvasRenderingContext2D,
  tl: Timeline,
  local: number,
  width: number,
  height: number,
  unit: number,
): void {
  const items: { photo: VlogPhoto; stop: string; group: number }[] = [];
  tl.stops.forEach((stop, group) => {
    stop.photos.slice(0, 2).forEach((photo) => items.push({ photo, stop: stop.name, group }));
  });

  const veil = clamp01(local / 0.4);
  ctx.save();
  // 暖灰罩压低地图噪点，同时保留路线作为照片墙的背景
  ctx.globalAlpha = veil * 0.46;
  ctx.fillStyle = '#6f756e';
  ctx.fillRect(0, 0, width, height);
  ctx.restore();

  if (!items.length) return;

  // 按站点分组：同一站的照片用同一列宽，落下来时也是「一站一组」，而不是一堆缩略图糊上来
  const cols = Math.min(3, Math.ceil(Math.sqrt(items.length)));
  const rows = Math.ceil(items.length / cols);
  const gapX = 24 * unit;
  const gapY = 26 * unit;
  const topPad = 108 * unit;
  const textSpace = 330 * unit;
  const availH = height - topPad - textSpace;
  // 两边留出余量：卡片带轻微旋转，包围盒会比原始宽高更大，不留边就会被切掉
  const sidePad = 56 * unit;
  const fitW = (width - sidePad * 2 - (cols - 1) * gapX) / cols;
  let cardW = Math.min(width * 0.34, 348 * unit, fitW);
  let cardH = cardW * 1.14;
  if (rows * cardH + (rows - 1) * gapY > availH) {
    cardH = (availH - (rows - 1) * gapY) / rows;
    cardW = cardH / 1.14;
  }
  const gridW = cols * cardW + (cols - 1) * gapX;
  const gridH = rows * cardH + (rows - 1) * gapY;
  const originX = (width - gridW) / 2;
  const originY = topPad + Math.max(0, (availH - gridH) / 2);

  items.forEach((item, i) => {
    // 同一站的两张照片一起落，读起来是「一站一组」，比逐张贴上去更有回望感
    const groupIndex = item.group;
    const appear = clamp01((local - 0.12 - groupIndex * 0.2) / 0.42);
    if (appear <= 0) return;
    const col = i % cols;
    const row = Math.floor(i / cols);
    const jitter = ((i * 37) % 11) / 11 - 0.5;
    const x = originX + col * (cardW + gapX) + cardW / 2;
    const targetY = originY + row * (cardH + gapY) + cardH / 2;
    const y = lerp(targetY - 240 * unit, targetY, easeOut(appear));

    ctx.save();
    ctx.globalAlpha = clamp01(appear * 2.2);
    ctx.translate(x, y);
    ctx.rotate(jitter * 0.1);
    withShadow(
      ctx,
      () => {
        roundRect(ctx, -cardW / 2, -cardH / 2, cardW, cardH, 12 * unit);
        ctx.fillStyle = '#fffdf7';
        ctx.fill();
      },
      22 * unit,
      10 * unit,
      'rgba(60,40,16,0.26)',
    );

    const pad = 10 * unit;
    const iw = cardW - pad * 2;
    const ih = cardH - pad * 2 - 34 * unit;
    ctx.save();
    roundRect(ctx, -cardW / 2 + pad, -cardH / 2 + pad, iw, ih, 6 * unit);
    ctx.clip();
    drawCover(ctx, item.photo.image, -cardW / 2 + pad, -cardH / 2 + pad, iw, ih);
    ctx.restore();

    ctx.fillStyle = '#8b7350';
    ctx.font = `600 ${Math.round(17 * unit)}px "PingFang SC", "Hiragino Sans GB", sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(item.stop, 0, cardH / 2 - 22 * unit);
    ctx.restore();
  });

  // 文字比墙晚到，墙落完才开始数数：里程从 0 滚到实际值，是全片的情绪落点
  const textStart = 0.35 + tl.stops.length * 0.2;
  const textAlpha = clamp01((local - textStart) / 0.5);
  if (textAlpha > 0) {
    const roll = easeOut(clamp01((local - textStart - 0.15) / 0.85));
    ctx.save();
    ctx.globalAlpha = textAlpha;
    ctx.textAlign = 'center';
    ctx.fillStyle = '#4a3a22';
    ctx.font = `700 ${Math.round(44 * unit)}px "PingFang SC", "Hiragino Sans GB", sans-serif`;
    ctx.fillText(
      `${tl.stops.length} 个机位 · ${items.length} 张照片`,
      width / 2,
      height - 262 * unit,
    );
    ctx.font = `600 ${Math.round(26 * unit)}px "SFMono-Regular", ui-monospace, monospace`;
    ctx.fillStyle = '#c95a34';
    ctx.fillText(`共走 ${(tl.totalKm * roll).toFixed(1)} km`, width / 2, height - 212 * unit);
    // 落款
    ctx.globalAlpha = textAlpha * clamp01((local - textStart - 0.6) / 0.5);
    ctx.font = `400 ${Math.round(21 * unit)}px "PingFang SC", "Hiragino Sans GB", sans-serif`;
    ctx.fillStyle = 'rgba(107,86,56,0.6)';
    ctx.fillText('照片在本地，路自己走过', width / 2, height - 158 * unit);
    ctx.restore();
  }
}

export type Scene = {
  spec: VlogSpec;
  map: MapModel;
  timeline: Timeline;
  tiles?: TileLayer | null;
  /** 人物贴图；没加载好时退回 engine 里代码绘制的小人 */
  sprites?: SpriteSet;
};

export function renderFrame(
  ctx: CanvasRenderingContext2D,
  scene: Scene,
  time: number,
): void {
  const { spec, map, timeline } = scene;
  const { width, height } = spec;
  const unit = width / 1080;
  const cam = camAt(timeline, time);
  const activeSeg = timeline.segs.find((s) => time >= s.t0 && time < s.t1) ?? timeline.segs[timeline.segs.length - 1];
  const currentLeg = activeSeg?.kind === 'leg' ? activeSeg : null;
  const currentStay = activeSeg?.kind === 'stay' ? activeSeg : null;

  ctx.clearRect(0, 0, width, height);
  drawBasemap(ctx, map, cam, width, height, unit);
  // 瓦片是渐进式的：到了几张画几张，缺的位置由示意底图顶着。
  // 这样跟拍时画面一直在「变清楚」，而不是在「真图和假图之间来回跳」。
  if (scene.tiles) {
    scene.tiles.draw(ctx, cam, width, height);
    // 暖色统一铺一层，只盖在瓦片上的话会出现半暖半冷的接缝
    scene.tiles.tint(ctx, width, height);
  }

  // 片头结束后只保留一支连续俯冲，不铺整条路线，也不先给路线总览
  const overviewLocal = activeSeg?.kind === 'overview' ? time - activeSeg.t0 : -1;
  const routeAlpha = overviewLocal >= 0 ? 0 : 1;

  for (const leg of timeline.legs) {
    const progress = legWalk(leg, time, timeline);
    // 和小人用同一条缓动曲线，否则红线会落在人脚后面
    ctx.save();
    ctx.globalAlpha = routeAlpha;
    drawRouteLeg(ctx, leg, cam, width, height, progress, unit, leg === currentLeg);
    ctx.restore();
  }

  let kmNow = 0;
  if (currentLeg) {
    const before = timeline.stays.find((s) => s.index === timeline.stops.indexOf(currentLeg.from));
    const p = legWalk(currentLeg, time, timeline);
    kmNow = (before?.km ?? 0) + (currentLeg.dist / 1000) * p;
  } else if (currentStay) {
    kmNow = currentStay.km;
  } else if (activeSeg?.kind === 'outro') {
    kmNow = timeline.totalKm;
  } else if (activeSeg?.kind === 'overview') {
    kmNow = 0;
  }

  timeline.stops.forEach((stop, i) => {
    const stay = timeline.stays[i];
    // 俯冲时球体还在，提前画图钉只会变成球面下的小脏点
    if (activeSeg?.kind === 'intro') return;
    if (!stay || time < stay.t0 - 0.6) return;
    // 俯冲段只让首站图钉在落点附近出现，其他站等路线真正走到时再出现
    if (activeSeg?.kind === 'overview') {
      if (i !== 0) return;
      const appear = clamp01((time - activeSeg.t0 - 2.35) / 0.28);
      if (appear <= 0) return;
      ctx.save();
      ctx.globalAlpha = appear;
      drawPin(ctx, stop, cam, width, height, unit, 'current', i, false);
      ctx.restore();
      return;
    }
    const state: 'todo' | 'current' | 'done' =
      stay && time >= stay.t1 ? 'done' : currentStay?.index === i ? 'current' : 'todo';
    drawPin(ctx, stop, cam, width, height, unit, state, i, currentStay?.index !== i);
  });

  let avatar:
    | { p: Pt; facing: number; pose: 'walk' | 'snap'; phase: number; hop: number }
    | null = null;

  if (currentLeg) {
    const walk = legWalk(currentLeg, time, timeline);
    const at = pointAt(currentLeg.path, currentLeg.cum, currentLeg.dist * walk);
    avatar = {
      p: at.p,
      facing: Math.cos(at.angle) >= 0 ? 1 : -1,
      pose: 'walk',
      phase: time * 11,
      hop: Math.abs(Math.sin(time * 5.5)) * 5 * unit,
    };
  } else if (currentStay) {
    const local = time - currentStay.t0;
    avatar = {
      p: { x: currentStay.stop.x, y: currentStay.stop.y },
      facing: 1,
      // 俯冲到位后才举相机：镜头还在往前冲的时候就摆拍，看着像抢拍
      pose: local > stayBeats(currentStay).diveEnd ? 'snap' : 'walk',
      phase: time * 6,
      hop: local < 0.3 ? Math.abs(Math.sin(local * 16)) * 14 * unit : 0,
    };
  } else if (activeSeg?.kind === 'outro') {
    const last = timeline.stops[timeline.stops.length - 1];
    const stay = timeline.stays[timeline.stays.length - 1];
    if (last && stay && time < stay.t1 + 0.9) {
      avatar = { p: { x: last.x, y: last.y }, facing: 1, pose: 'snap', phase: 0, hop: 0 };
    }
  }

  const screenPoint = avatar ? project(cam, avatar.p, width, height) : null;
  if (avatar && screenPoint) {
    if (avatar.pose === 'walk') {
      for (let i = 1; i <= 3; i += 1) {
        ctx.save();
        ctx.globalAlpha = 0.14 / i;
        ctx.fillStyle = '#8a7250';
        ctx.beginPath();
        ctx.arc(
          screenPoint.x - avatar.facing * 26 * i * unit,
          screenPoint.y + 10 * unit,
          Math.max(1, (9 - i) * unit),
          0,
          TAU,
        );
        ctx.fill();
        ctx.restore();
      }
    }
    // 到站那一刻举相机；赶路时按这一段的出行方式换人：开车坐车、骑行骑车、徒步背大包、步行走路
    const sprites = scene.sprites;
    const byMode = {
      walk: sprites?.walk,
      hike: sprites?.hike,
      bike: sprites?.bike,
      drive: sprites?.car,
    } as const;
    // 段内用这一段自己的方式，停留段没有段就用全片默认
    const rideMode: TravelMode = currentLeg?.mode ?? spec.mode;
    const sprite = avatar.pose === 'snap' ? sprites?.camera : byMode[rideMode];

    if (sprite) {
      const vehicle = rideMode === 'drive' || rideMode === 'bike';
      drawSprite(ctx, sprite, screenPoint.x, screenPoint.y, 200 * unit, {
        facing: avatar.facing,
        // 车/摩托按半频轻微起伏，人按步频颠，再带一点点前倾，不然贴图会像在滑行
        hop: avatar.hop + (vehicle ? Math.abs(Math.sin(avatar.phase * 0.5)) * 2.5 * unit : Math.abs(Math.sin(avatar.phase)) * 3 * unit),
        rot: vehicle ? 0 : Math.sin(avatar.phase) * 0.03,
        unit,
      });
    } else if (rideMode === 'drive') {
      drawCar(ctx, screenPoint.x, screenPoint.y, 200 * unit, {
        facing: avatar.facing,
        unit,
        bob: Math.abs(Math.sin(avatar.phase * 0.5)) * 2.5 * unit,
      });
    } else {
      drawAvatar(ctx, screenPoint.x, screenPoint.y, 200 * unit, {
        phase: avatar.phase,
        facing: avatar.facing,
        pose: avatar.pose,
        hop: avatar.hop,
        unit,
      });
    }
  }

  if (currentStay && screenPoint) {
    const local = time - currentStay.t0;
    /**
     * 每个站都出图，区别在「音量」而不是「有没有」。
     *
     * 原先是 `rank === 'main'` 才弹卡，路过站一张照片都不给——
     * 用户传了 12 张，片子里只看到 5 张，剩下 7 张只在结尾墙上闪一下。
     * 而且「这里明明停过却什么都没有」比「卡有点小」难解释得多。
     *
     * 现在：main 站双图叠放、带快门闪光和 0.62s 的完整入场；
     * short 站单图、卡片缩到 0.78 倍、入场压到 0.3s，一闪而过不抢戏。
     */
    const beats = stayBeats(currentStay);
    const { isMain, addrAt, addrOut, shutterAt, cardAt, cardDur } = beats;

    // 先报地址：俯冲停稳、地名立住，读完就撤，把画面让给快门
    const chipIn = clamp01((local - addrAt) / ADDR_FADE);
    const chipAlpha = chipIn * (1 - clamp01((local - addrOut) / ADDR_FADE));
    if (chipAlpha > 0.01) {
      const name = currentStay.stop.name;
      const labelY = Math.max(height * 0.14, screenPoint.y - 214 * unit);
      drawPlaceLabel(ctx, screenPoint.x, labelY, name, unit, {
        size: name.length > 9 ? 38 : isMain ? 44 : 40,
        alpha: chipAlpha,
        // 弹出：从 0.88 弹到 1，比纯淡入抓眼
        pop: 0.88 + 0.12 * easeInOut(clamp01((local - addrAt) / 0.24)),
      });
    }

    {
      const photos = currentStay.stop.photos;
      const multi = isMain && photos.length > 1;
      const cardW = (multi ? 596 : 620) * (isMain ? 1 : 0.78) * unit;
      const cardY = multi ? height * 0.31 : height * 0.33;

      /**
       * ① 咔嚓：光晕扩散 + 放射线。
       *
       * 这段画在照片之前，快门时刻照片还没出现，所以这一下是真的独立存在的——
       * 之前把闪光、放射线和出图压在同一帧，看起来就只是「照片淡入」。
       * 放射线原来贴着人物头顶，正好被照片卡片整块盖住，从没露出来过。
       */
      if (local > shutterAt - 0.02 && local < shutterAt + 0.4) {
        const q = clamp01((local - (shutterAt - 0.02)) / 0.4);
        const grow = easeOut(q);
        ctx.save();
        ctx.globalAlpha = 1;
        ctx.translate(width / 2, cardY);
        ctx.strokeStyle = `rgba(255,240,214,${(isMain ? 0.8 : 0.55) * (1 - q)})`;
        ctx.lineWidth = (8 - 6 * q) * unit;
        ctx.beginPath();
        ctx.arc(0, 0, cardW * (0.2 + 0.62 * grow), 0, TAU);
        ctx.stroke();
        ctx.strokeStyle = `rgba(255,198,104,${(isMain ? 0.95 : 0.7) * (1 - q)})`;
        ctx.lineWidth = (isMain ? 5 : 3.5) * unit;
        ctx.lineCap = 'round';
        const r0 = cardW * (0.28 + 0.16 * grow);
        const r1 = cardW * (0.34 + 0.3 * grow);
        for (let i = 0; i < 12; i += 1) {
          const a = (i / 12) * TAU + 0.26;
          ctx.beginPath();
          ctx.moveTo(Math.cos(a) * r0, Math.sin(a) * r0);
          ctx.lineTo(Math.cos(a) * r1, Math.sin(a) * r1);
          ctx.stroke();
        }
        ctx.restore();
      }

      // ② 照片随后落位：从上方带一点角度落下来，落定才归正
      if (photos.length && local > cardAt) {
        const exitAlpha = currentStay.index === 0
          ? clamp01((currentStay.t1 - time) / 0.18)
          : 1;
        drawPhotoStack(
          ctx,
          photos,
          width / 2,
          cardY,
          cardW,
          (local - cardAt) / cardDur,
          currentStay.stop.name,
          `第 ${currentStay.index + 1} 站 · 已走 ${currentStay.km.toFixed(1)} km`,
          unit,
          exitAlpha,
        );
      }

      // ③ 闪光压在最上层：整屏过曝一下，快门才「亮」，照片从白光里显出来
      if (local > shutterAt - 0.02 && local < shutterAt + 0.3) {
        const flash = 1 - clamp01((local - (shutterAt - 0.02)) / 0.3);
        const a = flash * flash * (isMain ? 0.95 : 0.62);
        ctx.save();
        // 显式复位变换和透明度：这里不能继承前面任何一个绘制步骤留下的状态，
        // 否则闪光会被外层残留的 globalAlpha 打折，看起来像没闪。
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.globalAlpha = 1;
        ctx.fillStyle = `rgba(255,250,240,${a})`;
        ctx.fillRect(0, 0, ctx.canvas.width, ctx.canvas.height);
        ctx.restore();
      }
    }
  }

  // 站点地名统一在上面 currentStay 里按「俯冲→报地址→拍照」的节奏出，
  // 这里不再单独给首站补一块，否则首站会同时冒两个地名。

  if (activeSeg?.kind !== 'intro' && activeSeg?.kind !== 'outro') {
    const hudAlpha = clamp01((time - 0.6) / 0.5);
    if (hudAlpha > 0) {
      ctx.save();
      ctx.globalAlpha = hudAlpha;
      ctx.save();
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      ctx.font = `700 ${Math.round(54 * unit)}px "SFMono-Regular", ui-monospace, monospace`;
      ctx.fillStyle = '#7c4326';
      ctx.shadowColor = 'rgba(255,250,240,0.95)';
      ctx.shadowBlur = 14 * unit;
      ctx.fillText(kmNow.toFixed(1), width - 74 * unit, 92 * unit);
      ctx.font = `600 ${Math.round(19 * unit)}px "SFMono-Regular", ui-monospace, monospace`;
      ctx.fillStyle = '#a08a68';
      ctx.textAlign = 'right';
      ctx.fillText('km', width - 74 * unit, 128 * unit);

      // 赶路时在总里程下方补一行「还剩 x km」：长段只有平移，这个数字是唯一的进展感
      if (currentLeg) {
        const p = easeInOut(clamp01((time - currentLeg.t0) / Math.max(0.001, currentLeg.t1 - currentLeg.t0)));
        const legLeft = Math.max(0, (currentLeg.dist / 1000) * (1 - p));
        ctx.globalAlpha = hudAlpha * clamp01((time - currentLeg.t0) / 0.4);
        ctx.font = `600 ${Math.round(21 * unit)}px "SFMono-Regular", ui-monospace, monospace`;
        ctx.fillStyle = 'rgba(124,100,68,0.72)';
        ctx.fillText(
          `还剩 ${legLeft < 10 ? legLeft.toFixed(1) : Math.round(legLeft)}`,
          width - 74 * unit,
          164 * unit,
        );
      }
      ctx.restore();

      if (currentLeg) {
        drawChip(ctx, 52 * unit, height - 100 * unit, `${currentLeg.from.name} → ${currentLeg.to.name}`, unit, {
          size: 20,
        });
      } else if (currentStay) {
        // 过场站不弹卡，但要让观众知道「这是第几站、只是路过」
        const brief = currentStay.stop.rank !== 'main';
        drawChip(
          ctx,
          52 * unit,
          height - 100 * unit,
          brief
            ? `路过 ${currentStay.stop.name} · ${currentStay.index + 1}/${timeline.stops.length}`
            : `第 ${currentStay.index + 1} / ${timeline.stops.length} 站`,
          unit,
          { size: 20, accent: !brief },
        );
      }

      const total = timeline.stops.length;
      const gap = 26 * unit;
      const startX = width / 2 - ((total - 1) * gap) / 2;
      for (let i = 0; i < total; i += 1) {
        const stay = timeline.stays[i];
        const done = stay ? time >= stay.t0 : false;
        ctx.beginPath();
        ctx.arc(startX + i * gap, height - 76 * unit, done ? 7 * unit : 4 * unit, 0, TAU);
        ctx.fillStyle = done ? '#c95a34' : 'rgba(140,112,78,0.32)';
        ctx.fill();
      }
      ctx.restore();
    }
  }

  if (activeSeg?.kind === 'intro') {
    drawIntro(ctx, time, width, height, unit, spec.origin);
  } else if (activeSeg?.kind === 'outro') {
    drawOutroWall(ctx, timeline, time - activeSeg.t0, width, height, unit);
  }
}
