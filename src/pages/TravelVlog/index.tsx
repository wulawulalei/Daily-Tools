import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Bike,
  Car,
  Download,
  Footprints,
  ImagePlus,
  KeyRound,
  LoaderCircle,
  Mountain,
  Pause,
  Play,
  RotateCcw,
  Trash2,
  Volume2,
  VolumeX,
} from 'lucide-react';
import PageHeader from '../../components/PageHeader';
import Button from '../../components/Button';
import { Page, PageBody } from '../../components/Page';
import SectionLabel from '../../components/SectionLabel';
import StatusChip from '../../components/StatusChip';
import { hasKey as hasAmapKey, keyTail, regeoName, routeRoads } from './amap';
import { buildMap } from './basemap';
import type { MapModel } from './basemap';
import { VlogAudio } from './audio';
import {
  buildTimeline,
  camAt,
  pointAt,
  renderFrame,
  soundCues,
} from './engine';
import type { Scene, Timeline, TravelMode, VlogSpec, VlogStop } from './engine';
import { readPhotoMeta } from './exif';
import { globeReady, loadGlobeData } from './globe';
import { distanceMeters, Planar } from './geo';
import type { LngLat } from './geo';
import { arcLegs, buildScene, loadImage, pickTravelMode, roadLegs } from './plan';
import type { LoadedPhoto, StopNameMap } from './plan';
import { loadSprites } from './sprites';
import type { SpriteSet } from './sprites';
import { TileLayer } from './tiles';
import styles from './index.module.less';

const CANVAS_W = 1080;
const CANVAS_H = 1920;
const MAX_PHOTOS = 100;

/** 一段路可选的出行方式；默认值由距离推出来，用户可以逐段改 */
const MODE_OPTIONS = [
  { mode: 'walk', label: '走路', Icon: Footprints },
  { mode: 'hike', label: '徒步', Icon: Mountain },
  { mode: 'bike', label: '骑行', Icon: Bike },
  { mode: 'drive', label: '开车', Icon: Car },
] as const;

/** 段的身份：用两端坐标当键，改站名、增删照片都不会让用户改过的选择跑到别的段上 */
function legKey(a: VlogStop, b: VlogStop): string {
  const at = (s: VlogStop) => `${Math.round(s.x)},${Math.round(s.y)}`;
  return `${at(a)}>${at(b)}`;
}

/** 优先 MP4（H.264 + AAC）：iPhone、微信、剪辑软件都能直接打开；不行再退回 WebM。 */
const RECORD_FORMATS = [
  { mime: 'video/mp4;codecs=avc1.42E01E,mp4a.40.2', ext: 'mp4' },
  { mime: 'video/mp4;codecs=avc1', ext: 'mp4' },
  { mime: 'video/mp4', ext: 'mp4' },
  { mime: 'video/webm;codecs=vp9,opus', ext: 'webm' },
  { mime: 'video/webm;codecs=vp8,opus', ext: 'webm' },
  { mime: 'video/webm', ext: 'webm' },
] as const;

function pickRecordFormat(): { mime: string; ext: string } | null {
  if (typeof MediaRecorder === 'undefined') return null;
  for (const item of RECORD_FORMATS) {
    if (MediaRecorder.isTypeSupported(item.mime)) return { mime: item.mime, ext: item.ext };
  }
  return null;
}

function TravelVlogPage() {
  const [photos, setPhotos] = useState<LoadedPhoto[]>([]);
  const [names, setNames] = useState<StopNameMap>({});
  const [stay, setStay] = useState(2.4);
  const [soundOn, setSoundOn] = useState(true);
  // 没上传照片前不播放：空照片也会生成一条默认时间轴，初始就播等于凭空空转
  const [playing, setPlaying] = useState(false);
  // 第一遍播时瓦片还在路上：当前这一屏没缓存好就先停住，别露出纯色示意底图
  const [buffering, setBuffering] = useState(false);
  // 内部空跑预热中：这时候别让用户按播放，否则又会撞上冷启动
  const [warming, setWarming] = useState(false);
  // 预热完成、停在片头等用户点播放
  const [warmed, setWarmed] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [downloadUrl, setDownloadUrl] = useState('');
  const [exportExt, setExportExt] = useState('mp4');
  const [dragging, setDragging] = useState(false);
  const [notice, setNotice] = useState('');
  const [tileStats, setTileStats] = useState({ total: 0, ready: 0, pending: 0 });
  const [naming, setNaming] = useState(false);
  const [sprites, setSprites] = useState<SpriteSet>({});
  // 高德真实道路折线（GCJ-02 经纬度），按「上一站→本站」排列；取不到就留空用弧线
  const [roads, setRoads] = useState<(LngLat[] | undefined)[]>([]);
  const [routing, setRouting] = useState(false);
  // 用户逐段改过的出行方式：键是「两端坐标」，空着表示这一段走自动判断
  const [modeEdits, setModeEdits] = useState<Record<string, TravelMode>>({});

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const ctxRef = useRef<CanvasRenderingContext2D | null>(null);
  const sceneRef = useRef<{ scene: Scene; duration: number; cues: ReturnType<typeof soundCues> } | null>(null);
  const timeRef = useRef(0);
  const playingRef = useRef(false);
  // 缓冲计时：当前视口瓦片没到位时暂停推进，累计到 4s 就放行，避免个别瓦片失败卡死全片
  const bufferWaitRef = useRef(0);
  const bufferingRef = useRef(false);
  const soundRef = useRef(true);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<BlobPart[]>([]);
  const progressRef = useRef<HTMLInputElement>(null);
  const clockRef = useRef<HTMLSpanElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const audioRef = useRef(new VlogAudio());
  const objectUrls = useRef<string[]>([]);
  const downloadRef = useRef('');
  const namedRef = useRef<Set<string>>(new Set());
  const namingSigRef = useRef('');
  // 同一组站点 + 同一出行方式只取一次路径，避免重渲染或切回时反复请求
  const routingSigRef = useRef('');
  const routeCacheRef = useRef<Map<string, LngLat[]>>(new Map());

  const built = useMemo(() => buildScene(photos, names), [photos, names]);
  const stops = built.stops;

  /**
   * 每段的出行方式：先按两站之间的实际距离推一个默认值（2.5km 内走路、
   * 14km 内骑车、再远开车），用户点过哪段就以用户的选择为准。
   *
   * 结果同时喂给路径规划和引擎，「车怎么走的」和「画面上是车还是人」
   * 永远是同一件事。改一段只重取那一段的路，缓存按 方式+两端坐标 命中。
   */
  const autoModes = useMemo<TravelMode[]>(() => {
    const out: TravelMode[] = [];
    for (let i = 1; i < stops.length; i += 1) {
      const a = stops[i - 1].geo;
      const b = stops[i].geo;
      out.push(pickTravelMode(a && b ? distanceMeters(a, b) / 1000 : 0));
    }
    return out;
  }, [stops]);

  const legModes = useMemo<TravelMode[]>(
    () =>
      autoModes.map(
        (mode, i) => modeEdits[legKey(stops[i], stops[i + 1])] ?? mode,
      ),
    [autoModes, modeEdits, stops],
  );

  // 每段的路程，列表里直接显示，省得用户为了看一眼距离去改参数
  const legKm = useMemo<number[]>(
    () =>
      stops.slice(1).map((stop, i) => {
        const a = stops[i].geo;
        const b = stop.geo;
        return a && b ? distanceMeters(a, b) / 1000 : 0;
      }),
    [stops],
  );

  const chooseMode = useCallback(
    (index: number, mode: TravelMode) => {
      const a = stops[index];
      const b = stops[index + 1];
      if (!a || !b) return;
      const key = legKey(a, b);
      setModeEdits((prev) => {
        const next = { ...prev };
        // 点亮的再点一次就交回自动判断，省掉一个「重置」按钮
        if (next[key] === mode) delete next[key];
        else next[key] = mode;
        return next;
      });
    },
    [stops],
  );

  const spec = useMemo<VlogSpec>(() => {
    // 真实道路优先；只要有一段没拿到就用弧线，避免半真半假的路线
    const real = built.origin
      ? roadLegs(stops, roads, new Planar(built.origin))
      : null;
    return {
      stops,
      mode: legModes[0] ?? 'drive',
      legModes,
      bpm: 120,
      seed: 3,
      stay,
      width: CANVAS_W,
      height: CANVAS_H,
      origin: built.origin,
      legs: real ?? arcLegs(stops),
    };
  }, [stops, roads, legModes, stay, built.origin]);

  const map = useMemo<MapModel>(
    () => buildMap(stops.map((s) => ({ x: s.x, y: s.y })), 5),
    [stops],
  );

  const tiles = useMemo(
    () => (built.origin ? new TileLayer(built.origin) : null),
    [built.origin],
  );

  const timeline = useMemo<Timeline>(() => buildTimeline(spec, map), [spec, map]);
  const cues = useMemo(() => soundCues(timeline, spec.bpm), [timeline, spec.bpm]);

  // 整个场景只拼一次：预览、录制用的是同一个对象，贴图也一起带上
  const scene = useMemo<Scene>(
    () => ({ spec, map, timeline, tiles, sprites }),
    [spec, map, timeline, tiles, sprites],
  );

  // 人物贴图是本地静态资源，加载完补一帧；万一失败就继续用代码画的小人
  useEffect(() => {
    let alive = true;
    void loadSprites()
      .then((set) => {
        if (alive && Object.keys(set).length) setSprites(set);
      })
      .catch(() => {
        // 素材拿不到不影响出片，只是回到默认小人
      });
    return () => {
      alive = false;
    };
  }, []);

  const gpsCount = photos.filter((p) => typeof p.lat === 'number').length;

  // 沿时间轴采样机位，把整片会用到的瓦片一次性拉下来：出片是实时录制，
  // 录到一半才去请求瓦片就会拍到空白
  useEffect(() => {
    if (!tiles) {
      setTileStats({ total: 0, ready: 0, pending: 0 });
      return;
    }
    tiles.onProgress = () => {
      const next = tiles.stats();
      setTileStats((prev) =>
        prev.total === next.total && prev.ready === next.ready && prev.pending === next.pending
          ? prev
          : next,
      );
    };
    // 采样口径按「距离」而非时间等距：
    // - 总览/片头/片尾：一个机位，视野覆盖整条路线。
    // - 每站停留：站上的近景机位，各取一帧。
    // - 赶路段：沿真实路径按距离走，步长取当前瓦片在地面的宽度，
    //   保证相邻采样点的视口首尾相接、不重不漏。时间等距会在跨省长段上
    //   采得太稀（中间的瓦片没缓存到），短段上又白采一堆重叠帧。
    type Sample = { cam: { cx: number; cy: number; scale: number }; width: number; height: number };
    const samples: Sample[] = [];
    const pushCam = (cam: { cx: number; cy: number; scale: number }) =>
      samples.push({ cam, width: CANVAS_W, height: CANVAS_H });

    pushCam(timeline.camAll);
    for (const stay of timeline.stays) pushCam(stay.camA);

    // 片头对准 + 俯冲：直接用 camAt 沿这两段的时间轴取机位，和渲染完全同源。
    // intro 里球体旋转时视野一路移到首站头顶（对准），overview 原地垂直俯冲，
    // 按 z 每级插帧，保证经过的每一级瓦片都已缓存，不会露示意底图。
    const firstStay = timeline.stays[0];
    if (firstStay) {
      for (const seg of timeline.segs) {
        if (seg.kind !== 'intro' && seg.kind !== 'overview') continue;
        const s0 = camAt(timeline, seg.t0 + 0.001).scale;
        const s1 = camAt(timeline, seg.t1 - 0.001).scale;
        const z0 = tiles.zoomFor(s0);
        const z1 = tiles.zoomFor(s1);
        const steps = Math.max(8, Math.abs(z1 - z0) * 3);
        for (let i = 0; i <= steps; i += 1) {
          pushCam(camAt(timeline, seg.t0 + ((seg.t1 - seg.t0) * i) / steps));
        }
      }
    }

    for (const leg of timeline.legs) {
      // 这段路用的瓦片层级 → 一张瓦片在地面上有多宽（米）
      const z = tiles.zoomFor(leg.camA.scale);
      const tileMeters = (2 * Math.PI * 6378137 * Math.cos((leg.from.geo?.lat ?? 25) * (Math.PI / 180))) / 2 ** z;
      // 视口宽度（米）与步长：按半屏推进，既覆盖又不重复太多
      const viewMeters = CANVAS_W / leg.camA.scale;
      const stepMeters = Math.max(tileMeters, viewMeters * 0.5);
      const count = Math.max(1, Math.ceil(leg.dist / stepMeters));
      for (let i = 0; i <= count; i += 1) {
        const at = (leg.dist * i) / count;
        const p = pointAt(leg.path, leg.cum, at).p;
        pushCam({ cx: p.x, cy: p.y - leg.follow, scale: leg.camA.scale });
      }
      // 每段起步先原地缩到跟拍倍率（人还没走），这段原地 zoom 按 z 补采样
      const fromStay = timeline.stays.find((s) => s.stop === leg.from);
      if (fromStay) {
        const s0 = Math.max(fromStay.camB.scale, leg.camA.scale);
        const s1 = leg.camA.scale;
        const start = pointAt(leg.path, leg.cum, 0).p;
        const steps = Math.max(4, Math.abs(tiles.zoomFor(s1) - tiles.zoomFor(s0)) * 2);
        for (let i = 1; i < steps; i += 1) {
          const p = i / steps;
          const sc = s0 * (s1 / s0) ** p;
          pushCam({ cx: start.x, cy: start.y - (leg.follow * s1) / sc, scale: sc });
        }
      }
      // 到站俯冲：中心点放大（站点钉在屏幕固定位置），按 z 每级补采样
      const toStay = timeline.stays.find((s) => s.stop === leg.to && s.arriveCam);
      if (toStay?.arriveCam) {
        const a = toStay.arriveCam;
        const screenOffset = (toStay.stop.y - a.cy) * a.scale;
        const steps = Math.max(4, Math.abs(tiles.zoomFor(toStay.camA.scale) - tiles.zoomFor(a.scale)) * 2);
        for (let i = 1; i < steps; i += 1) {
          const p = i / steps;
          const sc = a.scale * (toStay.camA.scale / a.scale) ** p;
          pushCam({
            cx: toStay.stop.x,
            cy: toStay.stop.y - screenOffset / sc,
            scale: sc,
          });
        }
      }
    }
    tiles.prefetchAll(samples);
    setTileStats(tiles.stats());
    return () => {
      tiles.onProgress = undefined;
    };
  }, [tiles, timeline]);

  // .env 里配了 VITE_AMAP_KEY 就给还没起名的机位做逆地理取名；一个组合只跑一轮，失败就停手不刷屏
  useEffect(() => {
    if (!hasAmapKey || !stops.length) return;
    const sig = stops.map((stop) => stop.id).join(',');
    if (namingSigRef.current === sig) return;
    namingSigRef.current = sig;
    const todo = stops.filter((stop) => stop.geo && !namedRef.current.has(stop.id));
    if (!todo.length) return;

    setNaming(true);
    void (async () => {
      let done = 0;
      for (const stop of todo) {
        if (!stop.geo) continue;
        try {
          const name = await regeoName(stop.geo);
          namedRef.current.add(stop.id);
          done += 1;
          setNames((prev) => (prev[stop.id]?.trim() ? prev : { ...prev, [stop.id]: name }));
        } catch (error) {
          setNotice(`高德 key 没用上：${(error as Error).message}；站名先保持默认`);
          break;
        }
        // 个人 key 有 QPS 限制，串行也别贴太紧
        if (todo.length > 1) await new Promise((resolve) => setTimeout(resolve, 140));
      }
      setNaming(false);
      if (done) setNotice(`高德逆地理取了 ${done} 个站名，想改直接在机位列表里改`);
    })();
  }, [stops]);

  useEffect(() => {
    document.title = '旅行 Vlog · Daily Tools';
    return () => {
      audioRef.current.stop();
      recorderRef.current?.state === 'recording' && recorderRef.current.stop();
      objectUrls.current.forEach((url) => URL.revokeObjectURL(url));
      if (downloadRef.current) URL.revokeObjectURL(downloadRef.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    soundRef.current = soundOn;
  }, [soundOn]);

  const draw = useCallback(() => {
    const ctx = ctxRef.current;
    const current = sceneRef.current;
    if (!ctx || !current) return;
    renderFrame(ctx, current.scene, timeRef.current);
  }, []);

  const syncUi = useCallback(() => {
    if (progressRef.current) progressRef.current.value = String(timeRef.current);
    if (clockRef.current) {
      // 没照片时对外显示 0s：内部那条默认时间轴只是给绘制兜底，不该当成一条片子
      const hasStops = (sceneRef.current?.scene.spec.stops.length ?? 0) > 0;
      const total = hasStops ? (sceneRef.current?.duration ?? 0) : 0;
      clockRef.current.textContent = `${timeRef.current.toFixed(1)} / ${total.toFixed(1)}s`;
    }
  }, []);

  // 按站点对拉真实道路：拿到就替换弧线，播放器重建时间轴从头跑；拿不到就用弧线继续。
  // 依赖用站点 id 拼出的签名，而不是 stops 引用——逆地理取名会更新 stops，
  // 若跟着重跑会把进行中的请求取消，只剩第一段有路、其余段退回弧线。
  // 出行方式也进签名：用户把某段从「开车」改成「走路」，那段的路本身就得重取。
  const routeSig = `${stops.map((s) => s.id).join(',')}|${legModes.join(',')}`;
  const stopsRef = useRef(stops);
  stopsRef.current = stops;
  // 每段的出行方式跟着站点走；放进 ref 让 effect 拿最新值又不重跑请求
  const legModesRef = useRef(legModes);
  legModesRef.current = legModes;
  useEffect(() => {
    const liveStops = stopsRef.current;
    const liveModes = legModesRef.current;
    if (!hasAmapKey || liveStops.length < 2) return;
    const sig = routeSig;
    if (routingSigRef.current === sig) return;

    const pairs: [LngLat, LngLat, string, TravelMode][] = [];
    for (let i = 1; i < liveStops.length; i += 1) {
      const a = liveStops[i - 1].geo;
      const b = liveStops[i].geo;
      if (!a || !b) continue;
      const legMode = liveModes[i - 1] ?? 'drive';
      pairs.push([a, b, `${legMode}|${a.lng},${a.lat}|${b.lng},${b.lat}`, legMode]);
    }
    if (!pairs.length) return;
    routingSigRef.current = sig;

    const cached = pairs.map(([, , key]) => routeCacheRef.current.get(key));
    if (cached.every(Boolean)) {
      setRoads(cached);
      return;
    }

    let alive = true;
    setRouting(true);
    void (async () => {
      const result: (LngLat[] | undefined)[] = [];
      let ok = 0;
      for (const [a, b, key, legMode] of pairs) {
        if (!alive) return;
        const hit = routeCacheRef.current.get(key);
        if (hit) {
          result.push(hit);
          ok += 1;
          continue;
        }
        try {
          const pts = await routeRoads(a, b, legMode);
          routeCacheRef.current.set(key, pts);
          result.push(pts);
          ok += 1;
        } catch {
          // 这一段拿不到道路就留空，roadLegs 会整体回退弧线
          result.push(undefined);
        }
        // 个人 key 限流，串行之间留点间隔
        if (pairs.length > 1) await new Promise((resolve) => setTimeout(resolve, 160));
      }
      if (!alive) return;
      setRoads(result);
      setRouting(false);
      if (ok === pairs.length) {
        setNotice('已沿真实道路规划路线');
        // 路线换了，时间轴和瓦片都要重算，从头来一遍并让预热重新跑，
        // 别拿弧线版热过的结果去播真路线
        timeRef.current = 0;
        bufferWaitRef.current = 0;
        bufferingRef.current = false;
        playingRef.current = false;
        setBuffering(false);
        setPlaying(false);
        setWarmed(false);
        syncUi();
      } else {
        setNotice('有路段没拿到真实道路，这些段先用示意连线代替');
      }
    })();
    return () => {
      alive = false;
    };
  }, [routeSig, syncUi]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    ctxRef.current = canvas.getContext('2d');
    draw();
  }, [draw]);

  // 开场地球的陆地/边界数据按需加载：没到位先留个纯色球，加载完补画一帧
  useEffect(() => {
    if (globeReady()) {
      draw();
      return;
    }
    let alive = true;
    void loadGlobeData()
      .then(() => {
        if (alive) draw();
      })
      .catch(() => {
        // 数据拿不到就只留球体，不影响正片
      });
    return () => {
      alive = false;
    };
  }, [draw]);

  useEffect(() => {
    sceneRef.current = { scene, duration: timeline.duration, cues };
    if (timeRef.current > timeline.duration - 0.2) timeRef.current = 0;
    draw();
    syncUi();
    if (playingRef.current && soundRef.current && audioRef.current.context) {
      audioRef.current.play(timeRef.current, cues, timeline.duration, spec.bpm, spec.seed);
    }
  }, [scene, spec, cues, draw, syncUi]);

  /**
   * 内部先空跑一遍整条片子（离屏画布，不显示、不出声），跑完停在片头让用户自己播。
   *
   * 第一次播放之所以卡，有三个冷启动叠在一起：
   *   ① 照片位图还没解码，第一张出卡是空白；
   *   ② 离屏绘制路径没走过一遍，首帧要建底图、贴图、排字体；
   *   ③ 底图瓦片刚发请求，播到没缓存的区域只能停下来等。
   * ①② 在这里用离屏渲染付掉，③ 用「按真实镜头走一遍 + 缺图就等」付掉。
   */
  const warmSigRef = useRef('');
  // 预热轮次：依赖一变就起新一轮，旧那轮的 finally 不能把新一轮的
  // 「预加载中」提前关掉（否则按钮会在预热到一半时就解禁）
  const warmGenRef = useRef(0);
  const routingRef = useRef(routing);
  routingRef.current = routing;
  const warmingRef = useRef(warming);
  warmingRef.current = warming;
  useEffect(() => {
    const gen = (warmGenRef.current += 1);
    const current = sceneRef.current;
    // 路线还在规划时先不热：等真实道路替换完弧线，热的才是最终那条时间轴
    if (!current || routing || !current.scene.spec.stops.length) {
      setWarming(false);
      return;
    }
    // 签名里带上真实道路的点数：弧线换成真路时签名一定会变，
    // 否则可能拿「弧线版热过的结果」当成熟路线的预热结果，白白跳过一次真预热。
    const roadKey = roads.map((r) => r?.length ?? 0).join('.');
    const sig = `${routeSig}|${roadKey}|${stay}|${current.duration.toFixed(2)}`;
    if (warmSigRef.current === sig) {
      setWarming(false);
      return;
    }

    let alive = true;
    let ready = false;
    setWarmed(false);
    setWarming(true);
    void (async () => {
      try {
        // 上传后路径规划是紧接着才发起的，这里先让一帧，
        // 确认没在规划再开热——否则热的是弧线版时间轴，白热一遍。
        await new Promise((resolve) => setTimeout(resolve, 400));
        if (!alive || routingRef.current) return;

        // 1) 位图先解码：img.complete 只代表下载完了，没解码的话第一帧照样是空白
        const bitmaps: HTMLImageElement[] = [];
        for (const stop of current.scene.spec.stops) {
          for (const photo of stop.photos) if (photo.image) bitmaps.push(photo.image);
        }
        for (const sprite of Object.values(current.scene.sprites ?? {})) {
          if (sprite) bitmaps.push(sprite.img);
        }
        await Promise.all(bitmaps.map((img) => img.decode?.().catch(() => undefined)));
        if (!alive) return;

        // 2) 用离屏画布把整条时间轴走一遍：底图、人物、路线、照片卡各走一次，
        //    冷启动的开销（首次建底图、首次贴图、首次出卡）都在这里付掉。
        const off = document.createElement('canvas');
        off.width = CANVAS_W;
        off.height = CANVAS_H;
        const offCtx = off.getContext('2d');
        if (offCtx) {
          const began = performance.now();
          let n = 0;
          for (let t = 0; t < current.duration; t += 0.6) {
            if (!alive) return;
            renderFrame(offCtx, current.scene, t);
            n += 1;
            // 让出主线程用 setTimeout，不能用 requestAnimationFrame：
            // 页面在后台/未渲染时 rAF 会被节流甚至不触发，预热会永远卡在这一步。
            if (n % 3 === 0) await new Promise((resolve) => setTimeout(resolve, 0));
            // 预算 3 秒：大场景太慢就直接放行，别把用户晾在「预加载」里
            if (performance.now() - began > 3000) break;
          }
        }

        // 3) 让底图追上镜头：上面那一步只花 CPU，瓦片还在路上。
        //    按真实播放的镜头顺序采样，缺图就等一等——把「第一遍播到新区
        //    要停下来等瓦片」提前在这里付掉，用户点播放时才是连贯的。
        const layer = current.scene.tiles;
        if (layer) {
          const until = performance.now() + 4000;
          for (const seg of current.scene.timeline.segs) {
            if (seg.kind === 'intro' || seg.kind === 'outro') continue;
            // 段内镜头是平移，取首尾两点就知道这段要哪些瓦片
            for (let i = 0; i <= 1; i += 1) {
              if (!alive) return;
              const cam = camAt(current.scene.timeline, seg.t0 + (seg.t1 - seg.t0) * i * 0.98);
              // 先按当前视口插队，保证这一刻要的图排在整条时间轴的预取前面
              layer.ensure(layer.visible(cam, CANVAS_W, CANVAS_H), true);
              // 预算用完就只排队、不再等：后面几段等不起，用户已经在等了
              if (performance.now() >= until) continue;
              while (
                alive &&
                performance.now() < until &&
                layer.readiness(cam, CANVAS_W, CANVAS_H) < 0.92
              ) {
                await new Promise((resolve) => setTimeout(resolve, 120));
              }
            }
          }
        }
        ready = true;
      } catch {
        // 预热只是加速手段，失败就跳过，正片照常播
      } finally {
        // 只有「最新这一轮」能解除预加载状态：被依赖变化打断、且新一轮已经
        // 起来的情况下，这里再关一次会让播放按钮在预热中途就解禁。
        if (warmGenRef.current === gen) setWarming(false);
        if (alive && ready) {
          warmSigRef.current = sig;
          // 热完停在片头，让用户自己按播放
          timeRef.current = 0;
          bufferWaitRef.current = 0;
          bufferingRef.current = false;
          playingRef.current = false;
          setBuffering(false);
          setPlaying(false);
          audioRef.current.stop();
          setWarmed(true);
          draw();
          syncUi();
        }
      }
    })();
    return () => {
      alive = false;
    };
  }, [routeSig, roads, stay, routing, draw, syncUi]);

  useEffect(() => {
    let raf = 0;
    let last = performance.now();
    const tick = (now: number) => {
      const dt = Math.min(0.06, (now - last) / 1000);
      last = now;
      const current = sceneRef.current;
      // 没有机位（没上传带 GPS 的照片）就不推进时间，界面停在纸面，不出声。
      // 预热期间也不推进：界面上写着「预加载画面」却在动会很怪，还会和离屏
      // 预热抢主线程。录制时不拦，出片要走完整条时间轴。
      const frozenByWarm = warmingRef.current && !recorderRef.current;
      if (playingRef.current && !frozenByWarm && current && current.scene.spec.stops.length > 0) {
        // 第一遍播放时预取还在跑。地图段当前这一屏瓦片没到位就先停住，
        // 别让程序化底图的纯色块先露出来——这正是「第二遍才有真地图」的原因。
        // 片头是地球贴纸、片尾是照片墙，都不需要地图，直接走。
        const scene = current.scene;
        const active = scene.timeline.segs.find(
          (s) => timeRef.current >= s.t0 && timeRef.current < s.t1,
        );
        const onMap =
          active !== undefined &&
          active.kind !== 'intro' &&
          active.kind !== 'outro' &&
          Boolean(scene.tiles) &&
          // 导出前已确认瓦片加载完成，此时别再为失败的个别瓦片卡住录制
          !recorderRef.current;
        let waiting = false;
        if (onMap && scene.tiles) {
          const cam = camAt(scene.timeline, timeRef.current);
          const ready = scene.tiles.readiness(cam, CANVAS_W, CANVAS_H);
          // 迟滞：开始等待用 0.72，恢复播放要 0.9。
          // 同一个阈值会让状态在 0.72 上下每帧抖一次，「缓存中/播放中」闪个不停。
          const gate = bufferingRef.current ? 0.9 : 0.72;
          if (ready < gate) {
            bufferWaitRef.current += dt;
            waiting = bufferWaitRef.current < 4;
          }
        }
        if (!waiting) bufferWaitRef.current = 0;
        if (waiting !== bufferingRef.current) {
          bufferingRef.current = waiting;
          setBuffering(waiting);
          // 音频跟着画面停/走，否则停画面那几秒声音还在往前跑
          if (waiting) audioRef.current.stop();
          else if (soundRef.current && audioRef.current.context) {
            audioRef.current.play(
              timeRef.current,
              current.cues,
              current.duration,
              spec.bpm,
              spec.seed,
            );
          }
        }
        if (!waiting) {
          let t = timeRef.current + dt;
          if (t >= current.duration) {
            if (recorderRef.current) {
              t = current.duration;
              recorderRef.current.stop();
              recorderRef.current = null;
              playingRef.current = false;
              setPlaying(false);
              audioRef.current.stop();
            } else {
              t = 0;
              if (soundRef.current) {
                audioRef.current.play(0, current.cues, current.duration, spec.bpm, spec.seed);
              }
            }
          }
          timeRef.current = t;
          syncUi();
        }
      }
      draw();
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [draw, syncUi, spec.bpm, spec.seed]);

  const startAudio = useCallback(
    (from: number) => {
      const current = sceneRef.current;
      if (!current) return;
      audioRef.current.prepareBgm(current.duration, spec.bpm, spec.seed);
      audioRef.current.play(from, current.cues, current.duration, spec.bpm, spec.seed);
    },
    [spec.bpm, spec.seed],
  );

  const togglePlay = useCallback(() => {
    if (!sceneRef.current?.scene.spec.stops.length) return;
    const next = !playingRef.current;
    playingRef.current = next;
    setPlaying(next);
    if (!next) {
      audioRef.current.stop();
      bufferWaitRef.current = 0;
      bufferingRef.current = false;
      setBuffering(false);
      return;
    }
    if (timeRef.current >= (sceneRef.current?.duration ?? 0) - 0.1) timeRef.current = 0;
    if (soundRef.current) startAudio(timeRef.current);
  }, [startAudio]);

  const seek = useCallback(
    (value: number) => {
      if (!sceneRef.current?.scene.spec.stops.length) return;
      timeRef.current = value;
      bufferWaitRef.current = 0;
      bufferingRef.current = false;
      setBuffering(false);
      syncUi();
      draw();
      if (playingRef.current && soundRef.current) startAudio(value);
    },
    [draw, startAudio, syncUi],
  );

  const addFiles = useCallback(
    async (fileList: FileList | null) => {
      if (!fileList || !fileList.length) return;
      const room = MAX_PHOTOS - photos.length;
      if (room <= 0) {
        setNotice(`最多 ${MAX_PHOTOS} 张照片`);
        return;
      }
      const files = Array.from(fileList).slice(0, room);
      const loaded = await Promise.all(
        files.map(async (file) => {
          const url = URL.createObjectURL(file);
          objectUrls.current.push(url);
          const meta = await readPhotoMeta(file);
          let image: HTMLImageElement | undefined;
          try {
            image = await loadImage(url);
          } catch {
            image = undefined;
          }
          return {
            id: `${file.name}-${file.lastModified}-${Math.random().toString(36).slice(2, 7)}`,
            name: file.name.replace(/\.[^.]+$/, ''),
            url,
            image,
            ...meta,
          } satisfies LoadedPhoto;
        }),
      );
      const hasGps = (item: LoadedPhoto) =>
        typeof item.lat === 'number' && typeof item.lng === 'number';
      const usable = loaded.filter(hasGps);
      const skipped = loaded.filter((item) => !hasGps(item));
      // 没 GPS 的照片排不了机位，也不该留着占内存
      objectUrls.current = objectUrls.current.filter((url) => !skipped.some((item) => item.url === url));
      skipped.forEach((item) => URL.revokeObjectURL(item.url));

      setPhotos((prev) => [...prev, ...usable].slice(0, MAX_PHOTOS));
      // 上传完只归零、不自动播：接着会先内部预热一遍，热完停在片头等用户按播放。
      // 这里若直接开播，冷启动那一下又全砸在用户眼前了。
      timeRef.current = 0;
      bufferWaitRef.current = 0;
      bufferingRef.current = false;
      playingRef.current = false;
      setBuffering(false);
      setPlaying(false);
      setWarmed(false);
      syncUi();
      setNotice(
        skipped.length
          ? `已加入 ${usable.length} 张带 GPS 的照片，${skipped.length} 张没有 GPS，已跳过`
          : `已加入 ${usable.length} 张照片，按 GPS 自动排了机位`,
      );
    },
    [photos.length, syncUi],
  );

  const clearPhotos = useCallback(() => {
    setPhotos([]);
    setNames({});
    setModeEdits({});
    namedRef.current.clear();
    namingSigRef.current = '';
    routingSigRef.current = '';
    setRoads([]);
    // 清空就停播并归零，别让默认空场景继续在那儿空转
    playingRef.current = false;
    setPlaying(false);
    timeRef.current = 0;
    bufferWaitRef.current = 0;
    bufferingRef.current = false;
    setBuffering(false);
    warmSigRef.current = '';
    setWarming(false);
    setWarmed(false);
    audioRef.current.stop();
    syncUi();
    setNotice('照片已清空，添加带 GPS 的原图即可');
  }, [syncUi]);

  const handleExport = useCallback(async () => {
    const canvas = canvasRef.current;
    const current = sceneRef.current;
    if (!canvas || !current || exporting) return;
    if (tiles && tileStats.pending > 0) {
      setNotice(`地图还在缓存（${tileStats.ready}/${tileStats.total}），等它加载完再导出，不然会录到空白`);
      return;
    }

    const format = pickRecordFormat();
    if (!format) {
      setNotice('当前浏览器不支持录制，换 Chrome / Edge 试试');
      return;
    }
    setExporting(true);
    setDownloadUrl('');
    setExportExt(format.ext);
    timeRef.current = 0;
    bufferWaitRef.current = 0;
    bufferingRef.current = false;
    setBuffering(false);
    syncUi();

    const audioStream = soundRef.current ? audioRef.current.openExportStream() : null;
    const videoStream = canvas.captureStream(30);
    const tracks: MediaStreamTrack[] = [...videoStream.getVideoTracks()];
    if (audioStream) tracks.push(...audioStream.getAudioTracks());
    const stream = new MediaStream(tracks);
    const recorder = new MediaRecorder(stream, {
      mimeType: format.mime,
      videoBitsPerSecond: 6_500_000,
    });
    chunksRef.current = [];
    recorder.ondataavailable = (event) => {
      if (event.data.size) chunksRef.current.push(event.data);
    };
    recorder.onstop = () => {
      const blob = new Blob(chunksRef.current, { type: format.mime });
      const url = URL.createObjectURL(blob);
      setDownloadUrl((prev) => {
        if (prev) URL.revokeObjectURL(prev);
        downloadRef.current = url;
        return url;
      });
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = `travel-vlog.${format.ext}`;
      anchor.click();
      audioRef.current.closeExportStream();
      setExporting(false);
    };

    recorderRef.current = recorder;
    playingRef.current = true;
    setPlaying(true);
    if (soundRef.current) {
      audioRef.current.prepareBgm(current.duration, spec.bpm, spec.seed);
      audioRef.current.play(0, current.cues, current.duration, spec.bpm, spec.seed);
    }
    recorder.start(200);
    setNotice('正在实时录制，画面会从头跑一遍，跑完自动下载');
  }, [exporting, spec.bpm, spec.seed, syncUi]);

  const statusLabel = exporting
    ? '正在出片'
    : warming
      ? '预加载画面'
      : buffering
        ? '地图缓存中'
        : playing
          ? '预览播放中'
          : warmed
            ? '画面已就绪'
            : '停在某一帧';
  const statusState = exporting
    ? 'working'
    : warming || buffering
      ? 'working'
      : playing
        ? 'scanning'
        : 'ready';

  const kmLabel = timeline.totalKm.toFixed(1);
  // 没照片就没有片子：进度条上限、时长、里程都显示 0，不暴露兜底的那条空时间轴
  const displayDuration = stops.length ? timeline.duration : 0;
  const secondsLabel = displayDuration.toFixed(0);

  return (
    <Page>
      <PageHeader
        index="05"
        kind="MAP VLOG · 竖屏动画"
        title="旅行 Vlog"
        description="一组带 GPS 的旅行照片，按坐标排出机位，小人和小车沿站间路线走完每一站、咔嚓拍照、里程累加，最后照片墙收尾。开场是真实地球（含南海诸岛与九段线），主体底图是高德瓦片，渲染、配乐、出片都在浏览器里完成。"
        side={
          <>
            <StatusChip state={statusState} busy={exporting} label={statusLabel} />
            <Button
              variant="primary"
              onClick={() => void handleExport()}
              disabled={exporting || !stops.length}
            >
              {exporting ? <LoaderCircle size={14} className={styles.spin} /> : <Download size={14} />}
              {exporting ? '录制中' : '导出视频'}
            </Button>
          </>
        }
      />

      <PageBody>
        <div className={styles.workspace}>
          <section
            className={[styles.stage, dragging ? styles.dragging : ''].filter(Boolean).join(' ')}
            onDragOver={(event) => {
              event.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={(event) => {
              event.preventDefault();
              setDragging(false);
              void addFiles(event.dataTransfer.files);
            }}
          >
            <div className={styles.stageBar}>
              <span className={styles.stageMeta}>
                1080 × 1920 · {stops.length} 个机位 · {kmLabel} km · {secondsLabel}s
              </span>
              <span className={styles.stageHint}>把照片拖到这里</span>
            </div>

            <div className={styles.canvasWrap}>
              <canvas ref={canvasRef} width={CANVAS_W} height={CANVAS_H} className={styles.canvas} />
            </div>

            <div className={styles.player}>
              <button
                type="button"
                className={styles.playBtn}
                onClick={togglePlay}
                disabled={!stops.length || warming}
                data-ready={warmed && !playing}
                title={warming ? '正在预加载画面，稍等一下' : warmed && !playing ? '画面已备好，点这里播放' : undefined}
                aria-label={playing ? '暂停' : '播放'}
              >
                {playing ? <Pause size={15} /> : <Play size={15} />}
              </button>
              <input
                ref={progressRef}
                className={styles.scrub}
                type="range"
                min={0}
                max={displayDuration}
                step={0.02}
                defaultValue={0}
                disabled={!stops.length}
                onChange={(event) => seek(Number(event.target.value))}
                aria-label="播放进度"
              />
              <span ref={clockRef} className={styles.clock}>
                0.0 / {displayDuration.toFixed(1)}s
              </span>
              <button
                type="button"
                className={styles.iconBtn}
                onClick={() => setSoundOn((v) => !v)}
                aria-label={soundOn ? '关闭声音' : '打开声音'}
                data-on={soundOn}
              >
                {soundOn ? <Volume2 size={15} /> : <VolumeX size={15} />}
              </button>
            </div>
          </section>

          <aside className={styles.side}>
            <div className={styles.block}>
              <div className={styles.blockHead}>
                <SectionLabel>PHOTOS · 照片</SectionLabel>
                <span className={styles.counter}>
                  {photos.length}/{MAX_PHOTOS} · GPS {gpsCount}
                </span>
              </div>
              <div className={styles.photoGrid}>
                {photos.map((photo) => (
                  <figure key={photo.id} className={styles.thumb}>
                    <img src={photo.url} alt={photo.name} />
                    <span
                      className={styles.gpsDot}
                      data-has={typeof photo.lat === 'number'}
                      title={typeof photo.lat === 'number' ? '有 GPS' : '没有 GPS'}
                    />
                    <button
                      type="button"
                      className={styles.thumbRemove}
                      onClick={() => setPhotos((prev) => prev.filter((p) => p.id !== photo.id))}
                      aria-label={`移除 ${photo.name}`}
                      title={`移除 ${photo.name}`}
                    >
                      <Trash2 size={12} strokeWidth={2.4} />
                    </button>
                  </figure>
                ))}
                <button type="button" className={styles.addTile} onClick={() => inputRef.current?.click()}>
                  <ImagePlus size={16} />
                  <span>加照片</span>
                </button>
              </div>
              <input
                ref={inputRef}
                type="file"
                accept="image/*"
                multiple
                hidden
                onChange={(event) => {
                  void addFiles(event.target.files);
                  event.target.value = '';
                }}
              />
              <div className={styles.blockFoot}>
                <span className={styles.note}>要原图，聊天里转存过的会丢 GPS</span>
                <Button variant="text" onClick={clearPhotos}>
                  <RotateCcw size={12} />
                  清空
                </Button>
              </div>
              {notice ? <p className={styles.notice}>{notice}</p> : null}
            </div>

            <div className={styles.block}>
              <div className={styles.blockHead}>
                <SectionLabel>STOPS · 机位</SectionLabel>
                <span className={styles.counter}>{naming ? '高德取名中…' : `${kmLabel} km`}</span>
              </div>
              <ul className={styles.stopList}>
                {stops.map((stop, index) => {
                  const next = stops[index + 1];
                  const key = next ? legKey(stop, next) : '';
                  const isAuto = !!key && !modeEdits[key];
                  return (
                    <Fragment key={stop.id}>
                      <li className={styles.stopRow} data-rank={stop.rank}>
                        <span className={styles.stopIndex}>{String(index + 1).padStart(2, '0')}</span>
                        <input
                          value={stop.name}
                          onChange={(event) =>
                            setNames((prev) => ({ ...prev, [stop.id]: event.target.value }))
                          }
                          aria-label={`第 ${index + 1} 站名称`}
                        />
                        <span className={styles.stopMeta}>
                          {stop.rank === 'main' ? `重音 ${stop.photos.length} 张` : '路过'}
                        </span>
                      </li>
                      {next ? (
                        <li className={styles.legRow} data-auto={isAuto}>
                          <span className={styles.legRail} aria-hidden="true" />
                          <span className={styles.legDist}>{legKm[index].toFixed(1)} km</span>
                          <div
                            className={styles.legModes}
                            role="group"
                            aria-label={`第 ${index + 1} 站到第 ${index + 2} 站的出行方式`}
                          >
                            {MODE_OPTIONS.map(({ mode, label, Icon }) => (
                              <button
                                key={mode}
                                type="button"
                                className={styles.legMode}
                                data-on={legModes[index] === mode}
                                aria-pressed={legModes[index] === mode}
                                title={`${label}${isAuto ? '（按距离自动选）' : ''}${
                                  legModes[index] === mode ? ' · 再点一次交回自动' : ''
                                }`}
                                onClick={() => chooseMode(index, mode)}
                              >
                                <Icon size={11} />
                                {label}
                              </button>
                            ))}
                          </div>
                        </li>
                      ) : null}
                    </Fragment>
                  );
                })}
                {!stops.length ? <li className={styles.emptyRow}>还没有照片，先加几张</li> : null}
              </ul>
              <p className={styles.note}>
                每段的出行方式按距离自动选（2.5km 内走路、14km 内骑行、更远开车），点一下可改，
                点亮的那项再点一次就交回自动。爬山那段可以手动改成徒步，人会走得更慢。
              </p>
            </div>

            <div className={styles.block}>
              <div className={styles.blockHead}>
                <SectionLabel>LOOK · 参数</SectionLabel>
              </div>
              <div className={styles.fields}>
                <div className={styles.field}>
                  <span>高德 key</span>
                  <span className={styles.keyEnv} data-ready={hasAmapKey} title={hasAmapKey ? '从 .env 的 VITE_AMAP_KEY 读取' : '在 .env 里填 VITE_AMAP_KEY，重启 dev 后生效'}>
                    {hasAmapKey ? `.env · 尾号 ${keyTail}` : 'env 未配置'}
                  </span>
                </div>
                <label className={styles.field}>
                  <span>每站停留 {stay.toFixed(1)}s</span>
                  <input
                    type="range"
                    min={1.6}
                    max={3.6}
                    step={0.2}
                    value={stay}
                    onChange={(event) => setStay(Number(event.target.value))}
                  />
                </label>
              </div>
              <p className={styles.note}>
                {tiles
                  ? tileStats.pending > 0
                    ? `高德瓦片缓存中 ${tileStats.ready}/${tileStats.total}，铺满后就都是真地图`
                    : '底图 © 高德地图 · 开场地球：Natural Earth 陆地 / DataV 边界'
                  : '放入带 GPS 的照片后才会加载高德瓦片底图'}
              </p>
            </div>

            {downloadUrl ? (
              <a className={styles.download} href={downloadUrl} download={`travel-vlog.${exportExt}`}>
                <Download size={13} />
                下载刚才那一版
              </a>
            ) : null}
          </aside>
        </div>
      </PageBody>
    </Page>
  );
}

export default TravelVlogPage;
