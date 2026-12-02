/**
 * 程序化的「手账纸感」底图：街道网格、街区、建筑、公园、水域全部按固定 seed 生成。
 * 世界坐标是米（x 向东，y 向南），相机负责缩放平移。
 * 不接任何在线瓦片：既没有 key 依赖，也不涉及地图数据版权。
 */

export type Pt = {
  x: number;
  y: number;
};

export type Camera = {
  cx: number;
  cy: number;
  /** 每米多少像素 */
  scale: number;
};

type Street = {
  a: Pt;
  b: Pt;
  major: boolean;
};

type Footprint = { x: number; y: number; w: number; h: number };

type Block = {
  x: number;
  y: number;
  w: number;
  h: number;
  kind: 'block' | 'park';
  tone: number;
  buildings: Footprint[];
};

type MapLabel = {
  x: number;
  y: number;
  text: string;
  kind: 'street' | 'place';
};

export type MapModel = {
  bbox: { minX: number; minY: number; maxX: number; maxY: number };
  spacing: number;
  streets: Street[];
  blocks: Block[];
  lake: Pt[];
  river: Pt[];
  labels: MapLabel[];
};

const STREET = '#f7efdb';
const BLOCK = '#e5d6b8';
const BUILDING = '#f5ead1';
const PARK = '#cfdcb6';
const WATER = '#a9cbd6';

const STREET_NAMES = [
  '梧桐路',
  '清河街',
  '长乐巷',
  '半塘里',
  '柳岸道',
  '观云路',
  '新桥街',
  '桂香里',
  '石阶路',
  '青苔巷',
];

const PLACE_NAMES = ['旧码头', '南岸公园', '钟楼', '菜市口', '竹影桥', '老书店', '河湾草坪'];

function mulberry32(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function blob(cx: number, cy: number, radius: number, rnd: () => number): Pt[] {
  const points: Pt[] = [];
  const count = 16;
  for (let i = 0; i < count; i += 1) {
    const angle = (i / count) * Math.PI * 2;
    const r = radius * (0.74 + rnd() * 0.46);
    points.push({
      x: cx + Math.cos(angle) * r * 1.3,
      y: cy + Math.sin(angle) * r * 0.88,
    });
  }
  return points;
}

function splitBlock(x: number, y: number, w: number, h: number, rnd: () => number): Footprint[] {
  const out: Footprint[] = [];
  const cols = w > 90 ? 3 : w > 55 ? 2 : 1;
  const rows = h > 90 ? 3 : h > 55 ? 2 : 1;
  const cw = w / cols;
  const ch = h / rows;
  for (let i = 0; i < cols; i += 1) {
    for (let j = 0; j < rows; j += 1) {
      if (rnd() < 0.22) continue;
      const inset = 4 + rnd() * 7;
      out.push({
        x: x + i * cw + inset,
        y: y + j * ch + inset,
        w: Math.max(6, cw - inset * 2 - rnd() * 4),
        h: Math.max(6, ch - inset * 2 - rnd() * 4),
      });
    }
  }
  return out;
}

export function buildMap(stops: Pt[], seed = 1): MapModel {
  const rnd = mulberry32(seed * 7919 + 13);
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const stop of stops) {
    minX = Math.min(minX, stop.x);
    minY = Math.min(minY, stop.y);
    maxX = Math.max(maxX, stop.x);
    maxY = Math.max(maxY, stop.y);
  }
  if (!Number.isFinite(minX)) {
    minX = 0;
    minY = 0;
    maxX = 800;
    maxY = 800;
  }

  // 网格间距随跨度自适应：跨度几百公里时若仍按 124m 铺，会生成上千万个街区
  // 和建筑，同步循环直接卡死主线程。上限约 56×56 个格子足够做示意底图。
  const span = Math.max(maxX - minX, maxY - minY, 800);
  const spacing = Math.max(124, Math.ceil(span / 56));
  const pad = Math.min(420, spacing * 2);
  const bbox = {
    minX: Math.floor((minX - pad) / spacing) * spacing,
    minY: Math.floor((minY - pad) / spacing) * spacing,
    maxX: Math.ceil((maxX + pad) / spacing) * spacing,
    maxY: Math.ceil((maxY + pad) / spacing) * spacing,
  };

  const columns: number[] = [];
  const rows: number[] = [];
  for (let x = bbox.minX; x <= bbox.maxX + 1; x += spacing) columns.push(x);
  for (let y = bbox.minY; y <= bbox.maxY + 1; y += spacing) rows.push(y);

  const streets: Street[] = [];
  columns.forEach((x, i) => {
    streets.push({
      a: { x, y: bbox.minY - spacing },
      b: { x, y: bbox.maxY + spacing },
      major: i % 3 === 1,
    });
  });
  rows.forEach((y, i) => {
    streets.push({
      a: { x: bbox.minX - spacing, y },
      b: { x: bbox.maxX + spacing, y },
      major: i % 4 === 2,
    });
  });

  const blocks: Block[] = [];
  for (let i = 0; i < columns.length - 1; i += 1) {
    for (let j = 0; j < rows.length - 1; j += 1) {
      const gap = i % 3 === 1 || j % 4 === 2 ? 22 : 16;
      const x = columns[i] + gap;
      const y = rows[j] + gap;
      const w = columns[i + 1] - columns[i] - gap * 2;
      const h = rows[j + 1] - rows[j] - gap * 2;
      if (w < 20 || h < 20) continue;
      const roll = rnd();
      const kind: Block['kind'] = roll > 0.88 ? 'park' : 'block';
      blocks.push({
        x,
        y,
        w,
        h,
        kind,
        tone: rnd(),
        buildings: kind === 'block' ? splitBlock(x, y, w, h, rnd) : [],
      });
    }
  }

  // 湖面挑一个离所有机位最远的角，避免路线从水里穿过去
  const corners = [
    [0.16, 0.16],
    [0.84, 0.16],
    [0.16, 0.84],
    [0.84, 0.84],
    [0.5, 0.12],
    [0.88, 0.5],
    [0.12, 0.5],
    [0.5, 0.88],
  ].map(([fx, fy]) => ({
    x: bbox.minX + (bbox.maxX - bbox.minX) * fx,
    y: bbox.minY + (bbox.maxY - bbox.minY) * fy,
  }));
  const scored = corners.map((c) => ({
    ...c,
    dist: stops.length
      ? Math.min(...stops.map((stop) => Math.hypot(stop.x - c.x, stop.y - c.y)))
      : 0,
  }));
  scored.sort((a, b) => b.dist - a.dist);
  const lakeCenter = scored[0];
  const lake = blob(lakeCenter.x, lakeCenter.y, 150 + rnd() * 70, rnd);

  const river: Pt[] = [];
  const riverY = bbox.minY + (bbox.maxY - bbox.minY) * (0.72 + rnd() * 0.06);
  // 同样按间距自适应，别在几百公里的跨度上按 38m 采出上万个点
  const riverStep = Math.max(38, spacing / 8);
  for (let x = bbox.minX - spacing; x <= bbox.maxX + spacing; x += riverStep) {
    river.push({ x, y: riverY + Math.sin((x - bbox.minX) / 560) * 62 });
  }

  const labels: MapLabel[] = [];
  const streetNames = [...STREET_NAMES].sort(() => rnd() - 0.5);
  columns.forEach((x, i) => {
    if (i % 2 !== 1) return;
    labels.push({
      x,
      y: bbox.minY + (bbox.maxY - bbox.minY) * (0.1 + rnd() * 0.8),
      text: streetNames[(i >> 1) % streetNames.length],
      kind: 'street',
    });
  });
  const placeNames = [...PLACE_NAMES].sort(() => rnd() - 0.5);
  placeNames.slice(0, 5).forEach((text, i) => {
    labels.push({
      x: bbox.minX + (bbox.maxX - bbox.minX) * (0.18 + i * 0.17),
      y: bbox.minY + (bbox.maxY - bbox.minY) * (0.26 + rnd() * 0.5),
      text,
      kind: 'place',
    });
  });

  return { bbox, spacing, streets, blocks, lake, river, labels };
}

/** 相机把一组点框进画面 */
export function fitCamera(
  points: Pt[],
  width: number,
  height: number,
  padding = 0.58,
  scaleLimit: [number, number] = [0.55, 4.2],
): Camera {
  if (!points.length) return { cx: 0, cy: 0, scale: 1.4 };
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of points) {
    minX = Math.min(minX, p.x);
    minY = Math.min(minY, p.y);
    maxX = Math.max(maxX, p.x);
    maxY = Math.max(maxY, p.y);
  }
  const spanX = Math.max(260, maxX - minX);
  const spanY = Math.max(260, maxY - minY);
  const scale = Math.min((width * padding) / spanX, (height * padding * 0.86) / spanY);
  return {
    cx: (minX + maxX) / 2,
    cy: (minY + maxY) / 2 - spanY * 0.04,
    scale: Math.max(scaleLimit[0], Math.min(scaleLimit[1], scale)),
  };
}

/** 屏幕坐标 */
export function project(cam: Camera, p: Pt, width: number, height: number): Pt {
  return {
    x: width / 2 + (p.x - cam.cx) * cam.scale,
    y: height / 2 + (p.y - cam.cy) * cam.scale,
  };
}

let grainPattern: CanvasPattern | null = null;

function getGrain(ctx: CanvasRenderingContext2D): CanvasPattern | null {
  if (grainPattern) return grainPattern;
  const tile = document.createElement('canvas');
  tile.width = 96;
  tile.height = 96;
  const tctx = tile.getContext('2d');
  if (!tctx) return null;
  const image = tctx.createImageData(96, 96);
  for (let i = 0; i < image.data.length; i += 4) {
    const v = 140 + Math.random() * 80;
    image.data[i] = v;
    image.data[i + 1] = v - 14;
    image.data[i + 2] = v - 40;
    image.data[i + 3] = 22;
  }
  tctx.putImageData(image, 0, 0);
  grainPattern = ctx.createPattern(tile, 'repeat');
  return grainPattern;
}

export function drawBasemap(
  ctx: CanvasRenderingContext2D,
  map: MapModel,
  cam: Camera,
  width: number,
  height: number,
  unit: number,
): void {
  const view = {
    minX: cam.cx - width / 2 / cam.scale,
    maxX: cam.cx + width / 2 / cam.scale,
    minY: cam.cy - height / 2 / cam.scale,
    maxY: cam.cy + height / 2 / cam.scale,
  };
  const visible = (minX: number, minY: number, maxX: number, maxY: number) =>
    maxX >= view.minX && minX <= view.maxX && maxY >= view.minY && minY <= view.maxY;

  ctx.fillStyle = STREET;
  ctx.fillRect(0, 0, width, height);

  for (const block of map.blocks) {
    if (block.kind !== 'block') continue;
    if (!visible(block.x, block.y, block.x + block.w, block.y + block.h)) continue;
    const a = project(cam, { x: block.x, y: block.y }, width, height);
    const bw = block.w * cam.scale;
    const bh = block.h * cam.scale;
    ctx.fillStyle = BLOCK;
    ctx.globalAlpha = 0.72 + block.tone * 0.28;
    ctx.fillRect(a.x, a.y, bw, bh);

    if (cam.scale > 0.55 && block.buildings.length) {
      ctx.globalAlpha = 1;
      for (const b of block.buildings) {
        const p = project(cam, b, width, height);
        ctx.globalAlpha = 0.9;
        ctx.fillStyle = BUILDING;
        ctx.fillRect(p.x, p.y, b.w * cam.scale, b.h * cam.scale);
        ctx.strokeStyle = 'rgba(208,190,158,0.9)';
        ctx.lineWidth = Math.max(0.4, 0.5 * unit);
        ctx.strokeRect(p.x, p.y, b.w * cam.scale, b.h * cam.scale);
      }
    }
    ctx.globalAlpha = 1;
  }

  for (const block of map.blocks) {
    if (block.kind !== 'park') continue;
    if (!visible(block.x, block.y, block.x + block.w, block.y + block.h)) continue;
    const a = project(cam, { x: block.x, y: block.y }, width, height);
    const bw = block.w * cam.scale;
    const bh = block.h * cam.scale;
    ctx.fillStyle = PARK;
    ctx.beginPath();
    ctx.roundRect(a.x, a.y, bw, bh, Math.min(10 * unit, bw * 0.1));
    ctx.fill();

    if (cam.scale > 0.7) {
      ctx.fillStyle = '#b3c396';
      const step = 34 * cam.scale;
      for (let x = a.x + step * 0.7; x < a.x + bw - 4; x += step) {
        for (let y = a.y + step * 0.7; y < a.y + bh - 4; y += step) {
          if ((x + y) % 3 < 1) continue;
          ctx.beginPath();
          ctx.arc(x, y, Math.max(0.9, 2.6 * cam.scale * 0.5), 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }
  }

  if (map.river.length) {
    ctx.beginPath();
    map.river.forEach((p, i) => {
      const s = project(cam, p, width, height);
      if (i === 0) ctx.moveTo(s.x, s.y);
      else ctx.lineTo(s.x, s.y);
    });
    ctx.strokeStyle = WATER;
    ctx.lineWidth = Math.max(10, 40 * cam.scale);
    ctx.lineCap = 'round';
    ctx.stroke();
    ctx.strokeStyle = 'rgba(255,255,255,0.32)';
    ctx.lineWidth = Math.max(2, 12 * cam.scale);
    ctx.stroke();
  }

  ctx.beginPath();
  map.lake.forEach((p, i) => {
    const s = project(cam, p, width, height);
    if (i === 0) ctx.moveTo(s.x, s.y);
    else ctx.lineTo(s.x, s.y);
  });
  ctx.closePath();
  ctx.fillStyle = WATER;
  ctx.fill();
  ctx.strokeStyle = 'rgba(255,255,255,0.5)';
  ctx.lineWidth = Math.max(1, 3 * cam.scale);
  ctx.stroke();

  if (cam.scale > 0.9) {
    ctx.save();
    ctx.setLineDash([Math.max(4, 10 * cam.scale), Math.max(6, 14 * cam.scale)]);
    ctx.strokeStyle = 'rgba(214,196,158,0.85)';
    ctx.lineWidth = Math.max(1, 1.6 * cam.scale);
    for (const street of map.streets) {
      if (!street.major) continue;
      if (
        !visible(
          Math.min(street.a.x, street.b.x),
          Math.min(street.a.y, street.b.y),
          Math.max(street.a.x, street.b.x),
          Math.max(street.a.y, street.b.y),
        )
      ) {
        continue;
      }
      const a = project(cam, street.a, width, height);
      const b = project(cam, street.b, width, height);
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
    }
    ctx.restore();
  }

  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  for (const label of map.labels) {
    if (!visible(label.x - 80, label.y - 40, label.x + 80, label.y + 40)) continue;
    const s = project(cam, label, width, height);
    if (label.kind === 'street') {
      ctx.fillStyle = 'rgba(150,132,102,0.62)';
      ctx.font = `500 ${Math.round(15 * unit)}px "PingFang SC", "Hiragino Sans GB", sans-serif`;
    } else {
      ctx.fillStyle = 'rgba(134,116,86,0.58)';
      ctx.font = `600 ${Math.round(18 * unit)}px "PingFang SC", "Hiragino Sans GB", sans-serif`;
    }
    ctx.fillText(label.text, s.x, s.y);
  }

  const grain = getGrain(ctx);
  if (grain) {
    ctx.save();
    ctx.globalAlpha = 0.45;
    ctx.fillStyle = grain;
    ctx.fillRect(0, 0, width, height);
    ctx.restore();
  }

  const vignette = ctx.createRadialGradient(
    width / 2,
    height / 2,
    Math.min(width, height) * 0.3,
    width / 2,
    height / 2,
    Math.max(width, height) * 0.8,
  );
  vignette.addColorStop(0, 'rgba(120,96,64,0)');
  vignette.addColorStop(1, 'rgba(120,96,64,0.16)');
  ctx.fillStyle = vignette;
  ctx.fillRect(0, 0, width, height);
}
