/**
 * 可选依赖：高德 Web 服务 key，只用来给机位做逆地理取名（对应仓库里的「高德逆地理取景点名」）。
 *
 * key 走构建期环境变量 `VITE_AMAP_KEY`（本地放 `.env.local`，不进版本库）。
 * 不配也能用，机位就叫「第 N 站」。
 *
 * 必须知道的一点：`VITE_` 前缀的变量会被 Vite 内联进产物，
 * 也就是说打包上线后 key 在前端是**能看到的**（不像后端环境变量那样保密）。
 * 个人项目请到高德控制台给这把 key 配域名白名单，别用无限制的 key。
 *
 * 另外 key 的类型要选「Web 服务」，不是「Web 端 (JS API)」，类型不对会在 10009 上被拒。
 */
import type { LngLat } from './geo';

/** 构建期注入；没配就是空串 */
const KEY = (import.meta.env.VITE_AMAP_KEY ?? '').trim();

// 早期版本把 key 存在 localStorage 里，改成 env 后顺手擦掉，别让明文 key 留在浏览器
try {
  localStorage.removeItem('daily-tools.amap-key');
} catch {
  // 隐私模式读不了 localStorage，无所谓
}

export const hasKey = KEY.length > 0;

/** 只露末四位，够认出是哪把 key，又不至于把整串写进界面 */
export const keyTail = KEY.slice(-4);

type AmapText = string | string[] | undefined;

type Poi = { name?: string; type?: string };

type Regeo = {
  status?: string;
  info?: string;
  infocode?: string;
  regeocode?: {
    formatted_address?: string;
    addressComponent?: {
      province?: AmapText;
      city?: AmapText;
      district?: AmapText;
      township?: AmapText;
      street?: AmapText;
    };
    pois?: Poi[];
  };
};

/** 高德错误码 → 人话。命中不了的保持原文，至少不误导 */
const HINTS: Record<string, string> = {
  '10001': 'key 不存在或还没生效，控制台里复制完整再试',
  '10002': '高德这个服务暂时不可用，过会儿再试',
  '10003': '今天的调用量用完了，明天再来或换配额更高的 key',
  '10004': '请求太密被限流了，等几秒再点',
  '10005': '访问太频繁，等几秒',
  '10009': 'key 类型不对，要选「Web 服务」而不是「Web 端 (JS API)」',
  '10010': '这个 key 绑了 IP 白名单，浏览器直连对不上',
  '10011': '这个 key 绑了域名白名单，换成当前访问的域名或先解绑',
  '10012': '这个 key 开了数字签名，网页里直连用不了',
  '10013': 'key 已被删除或回收',
  '10019': 'key 校验没过，去控制台确认状态',
  '10021': '坐标参数不合法',
  '10044': '今天的调用量用完了',
};

export function describeFailure(info: string | undefined, infocode: string | undefined): string {
  const code = (infocode ?? '').trim();
  const hint = HINTS[code];
  const label = (info ?? '').trim() || '未知错误';
  return hint ? `${label} · ${hint}` : code ? `${label} (${code})` : label;
}

function pick(value: AmapText): string {
  const first = Array.isArray(value) ? value[0] : value;
  return (first ?? '').trim();
}

/**
 * 站名要短，也要有「到过哪儿」的感觉。
 * 优先取风景名胜类 POI（玉龙雪山、洱海、飞来寺…），没有再退回乡镇/街道。
 * 站名只占视频里一行标签，太长会出画，所以截掉景区后缀。
 */
const SCENIC_PREFIX = '风景名胜';

function tidyPoi(name: string): string {
  return name
    .replace(new RegExp(`^.*?(?=${SCENIC_PREFIX})`), '')
    .replace(/国家级风景名胜区/g, '')
    .replace(/[-－].*$/, '')
    .trim();
}

export function shortName(json: Regeo): string | null {
  const pois = json.regeocode?.pois ?? [];
  for (const poi of pois) {
    if (!poi.type?.startsWith('风景名胜')) continue;
    const raw = poi.name?.trim();
    if (!raw) continue;
    const short = tidyPoi(raw);
    if (short.length >= 2 && short.length <= 16) return short;
    if (raw.length <= 16) return raw;
  }
  const comp = json.regeocode?.addressComponent;
  const name = comp ? pick(comp.township) || pick(comp.district) || pick(comp.city) : '';
  return name || json.regeocode?.formatted_address?.trim() || null;
}

type PathResult = {
  status?: string;
  info?: string;
  infocode?: string;
  errcode?: number;
  errmsg?: string;
  route?: { paths?: { distance?: string; steps?: { polyline?: string }[] }[] };
  data?: { paths?: { distance?: string; steps?: { polyline?: string }[] }[] };
};

/**
 * 沿路网取两站之间的真实道路折线（GCJ-02 经纬度）。
 *
 * 步行接口对跨省这种长距离会直接 OVER_DIRECTION_RANGE，骑行是另一套 v4 接口；
 * 所以按出行方式先试对应接口，拿不到就退驾车，驾车再失败才让上层画弧线。
 * 每段 polyline 是 "lng,lat;lng,lat;..."，steps 之间首尾相接。
 */
export async function routeRoads(
  from: LngLat,
  to: LngLat,
  mode: 'walk' | 'hike' | 'bike' | 'drive',
  signal?: AbortSignal,
): Promise<LngLat[]> {
  if (!KEY) throw new Error('没配 VITE_AMAP_KEY');
  const origin = `${from.lng.toFixed(6)},${from.lat.toFixed(6)}`;
  const destination = `${to.lng.toFixed(6)},${to.lat.toFixed(6)}`;
  const query = `key=${encodeURIComponent(KEY)}&origin=${origin}&destination=${destination}&output=json`;

  type Attempt = { url: string; ok: (j: PathResult) => boolean; read: (j: PathResult) => PathResult['route'] };
  const attempts: Attempt[] = [];
  if (mode === 'bike') {
    attempts.push({
      url: `https://restapi.amap.com/v4/direction/bicycling?${query}`,
      ok: (j) => j.errcode === 0 || j.status === '1',
      read: (j) => j.data,
    });
  } else if (mode === 'walk' || mode === 'hike') {
    attempts.push({
      url: `https://restapi.amap.com/v3/direction/walking?${query}`,
      ok: (j) => j.status === '1',
      read: (j) => j.route,
    });
  }
  // 长距离步行/骑行接口会拒，统一留驾车兜底；用户选 drive 时它就是首选
  attempts.push({
    url: `https://restapi.amap.com/v3/direction/driving?${query}`,
    ok: (j) => j.status === '1',
    read: (j) => j.route,
  });

  let lastError = '没拿到路径';
  for (const attempt of attempts) {
    const res = await fetch(attempt.url, { signal });
    if (!res.ok) {
      lastError = `路径接口返回 ${res.status}`;
      continue;
    }
    const json = (await res.json()) as PathResult;
    if (!attempt.ok(json)) {
      lastError = describeFailure(json.info ?? json.errmsg, json.infocode && String(json.infocode));
      continue;
    }
    const path = attempt.read(json)?.paths?.[0];
    const steps = path?.steps ?? [];
    const pts: LngLat[] = [];
    for (const step of steps) {
      const raw = step.polyline ?? '';
      if (!raw) continue;
      for (const pair of raw.split(';')) {
        const [lng, lat] = pair.split(',').map(Number);
        if (Number.isFinite(lng) && Number.isFinite(lat)) pts.push({ lng, lat });
      }
    }
    if (pts.length >= 2) return pts;
    lastError = '路径里没有折线点';
  }
  throw new Error(lastError);
}

/** 一次逆地理查询，返回短地名；失败抛出带人话说明的错误 */
export async function regeoName(at: LngLat, signal?: AbortSignal): Promise<string> {
  if (!KEY) throw new Error('没配 VITE_AMAP_KEY');
  const url =
    'https://restapi.amap.com/v3/geocode/regeo' +
    `?key=${encodeURIComponent(KEY)}` +
    `&location=${at.lng.toFixed(6)},${at.lat.toFixed(6)}` +
    '&extensions=all&radius=3000';
  const res = await fetch(url, { signal });
  if (!res.ok) throw new Error(`高德接口返回 ${res.status}`);
  const json = (await res.json()) as Regeo;
  if (json.status !== '1') throw new Error(describeFailure(json.info, json.infocode));
  const name = shortName(json);
  if (!name) throw new Error('这一带没有可用地名');
  return name;
}
