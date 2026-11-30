import type {
  InitializationSummary,
  OcrResult,
  OcrResultItem,
  Point2D,
} from '@paddleocr/paddleocr-js';

type PaddleOcrModule = typeof import('@paddleocr/paddleocr-js');
type OcrEngine = Awaited<
  ReturnType<PaddleOcrModule['PaddleOCR']['create']>
>;
type OcrImage = HTMLImageElement | HTMLCanvasElement;
type Rotation = 0 | 90 | 180 | 270;

export interface ScanResult {
  text: string[];
  points: Point2D[][];
  scores: number[];
  rotation: Rotation;
  runtime: OcrResult['runtime'];
}

let initialization: Promise<OcrEngine> | undefined;
let paddleOcrPromise: Promise<PaddleOcrModule> | undefined;

// paddleocr-js 默认把 onnxruntime 的 wasm 指向 cdn.jsdelivr.net，该域名在国内经常连不上，
// 会导致 OCR 初始化直接失败。改用 npmmirror 的 npm 文件服务，版本必须与库内部默认一致（1.24.3），
// 否则 wasm 与 glue 代码的 ABI 对不上。
const ORT_WASM_BASE =
  'https://registry.npmmirror.com/onnxruntime-web/1.24.3/files/dist/';

const MODEL_BASE =
  'https://paddle-model-ecology.bj.bcebos.com/paddlex/official_inference_model/paddle3.0.0/';
const DETECTION_MODEL_URL = `${MODEL_BASE}PP-OCRv6_small_det_onnx_infer.tar`;
const RECOGNITION_MODEL_URL = `${MODEL_BASE}PP-OCRv6_small_rec_onnx_infer.tar`;

// bcebos 不返回 Cache-Control，浏览器不会缓存这个 31MB 的模型包，每次进页面都要重下。
// 这里自己把它写进 Cache Storage（固定 key），再用 blob URL 交给 worker 读取。
// worker 与主线程同源，可以 fetch 主线程创建的 blob URL（已在 Chrome 验证）。
const OCR_CACHE_NAME = 'daily-tools-ocr-models-v1';

export interface OcrModelProgress {
  loaded: number;
  total: number;
  fromCache: boolean;
}

type ProgressListener = (progress: OcrModelProgress) => void;
type TarLoadState = { loaded: number; total: number; cached: boolean };

const loadStates = new Map<string, TarLoadState>();
let progressListener: ProgressListener | undefined;
let lastNotifyAt = 0;

function notifyProgress(force = false): void {
  if (!progressListener) return;
  const now = Date.now();
  if (!force && now - lastNotifyAt < 200) return;
  lastNotifyAt = now;
  let loaded = 0;
  let total = 0;
  let cached = 0;
  for (const state of loadStates.values()) {
    loaded += state.loaded;
    total += state.total;
    if (state.cached) cached += 1;
  }
  progressListener({
    loaded,
    total,
    fromCache: loadStates.size > 0 && cached === loadStates.size,
  });
}

function cacheKeyFor(url: string): string {
  const name = url.split('/').pop() ?? 'model.tar';
  return new URL(`__ocr_models__/${name}`, `${window.location.origin}/`).href;
}

/** 下载模型包并缓存；返回可以直接 fetch 的 URL（命中缓存时是 blob URL）。 */
async function prepareTar(url: string): Promise<string> {
  const key = cacheKeyFor(url);
  let cache: Cache | undefined;
  try {
    cache = await caches.open(OCR_CACHE_NAME);
  } catch {
    cache = undefined;
  }

  const cached = await cache?.match(key);
  if (cached) {
    const blob = await cached.blob();
    loadStates.set(url, { loaded: blob.size, total: blob.size, cached: true });
    notifyProgress(true);
    return URL.createObjectURL(blob);
  }

  const response = await fetch(url);
  if (!response.ok || !response.body) {
    throw new Error(`识别模型下载失败（HTTP ${String(response.status)}）`);
  }

  const declared = Number(response.headers.get('content-length')) || 0;
  loadStates.set(url, { loaded: 0, total: declared, cached: false });
  notifyProgress(true);

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let loaded = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    loaded += value.byteLength;
    loadStates.set(url, {
      loaded,
      total: declared || loaded,
      cached: false,
    });
    notifyProgress();
  }

  const bytes = new Uint8Array(loaded);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }

  if (cache) {
    try {
      await cache.put(
        key,
        new Response(bytes, { headers: { 'content-type': 'application/x-tar' } }),
      );
    } catch {
      // 配额不足或隐私模式禁写，忽略即可，本次仍能正常使用
    }
  }
  notifyProgress(true);
  return URL.createObjectURL(new Blob([bytes], { type: 'application/x-tar' }));
}

function imageSize(image: OcrImage): { width: number; height: number } {
  if (image instanceof HTMLImageElement) {
    return {
      width: image.naturalWidth || image.width,
      height: image.naturalHeight || image.height,
    };
  }
  return {
    width: image.width,
    height: image.height,
  };
}

function rotatedCanvas(
  image: OcrImage,
  rotation: Rotation,
  scale = 1,
): HTMLCanvasElement {
  const { width, height } = imageSize(image);
  const swap = rotation % 180 !== 0;
  const canvas = document.createElement('canvas');
  const drawWidth = width * scale;
  const drawHeight = height * scale;
  canvas.width = Math.round((swap ? height : width) * scale);
  canvas.height = Math.round((swap ? width : height) * scale);
  const context = canvas.getContext('2d');
  if (!context) throw new Error('无法创建 Canvas 绘图上下文');
  context.imageSmoothingQuality = 'high';
  context.translate(canvas.width / 2, canvas.height / 2);
  context.rotate((rotation * Math.PI) / 180);
  context.drawImage(image, -drawWidth / 2, -drawHeight / 2, drawWidth, drawHeight);
  return canvas;
}

function resultScore(items: OcrResultItem[]): number {
  return items.reduce(
    (total, item) =>
      total + Array.from(item.text).length * Math.max(0.05, item.score),
    0,
  );
}

function mapPoint(
  [x, y]: Point2D,
  rotation: Rotation,
  width: number,
  height: number,
): Point2D {
  if (rotation === 90) return [y, height - x];
  if (rotation === 180) return [width - x, height - y];
  if (rotation === 270) return [width - y, x];
  return [x, y];
}

async function createEngine(): Promise<OcrEngine> {
  paddleOcrPromise ??= import('@paddleocr/paddleocr-js');
  const { PaddleOCR } = await paddleOcrPromise;

  const [detectionUrl, recognitionUrl] = await Promise.all([
    prepareTar(DETECTION_MODEL_URL).catch(() => DETECTION_MODEL_URL),
    prepareTar(RECOGNITION_MODEL_URL).catch(() => RECOGNITION_MODEL_URL),
  ]);

  const options = {
    worker: true,
    textDetectionModelName: 'PP-OCRv6_small_det' as const,
    textRecognitionModelName: 'PP-OCRv6_small_rec' as const,
    textDetectionBatchSize: 1,
    textRecognitionBatchSize: 6,
    textDetLimitSideLen: 1280,
    textDetLimitType: 'max' as const,
    textDetMaxSideLimit: 2560,
    ortOptions: {
      backend: 'auto' as const,
      numThreads: 1,
      wasmPaths: ORT_WASM_BASE,
    },
  };

  try {
    return await PaddleOCR.create({
      ...options,
      textDetectionModelAsset: { url: detectionUrl },
      textRecognitionModelAsset: { url: recognitionUrl },
    });
  } catch (error) {
    // 个别浏览器可能不允许 worker 读取主线程的 blob URL，退回直连原始地址
    console.warn('本地缓存模型加载失败，改用直连', error);
    return PaddleOCR.create({
      ...options,
      textDetectionModelAsset: { url: DETECTION_MODEL_URL },
      textRecognitionModelAsset: { url: RECOGNITION_MODEL_URL },
    });
  }
}

async function getEngine(): Promise<OcrEngine> {
  initialization ??= createEngine().catch((error: unknown) => {
    initialization = undefined;
    throw error;
  });
  return initialization;
}

export async function prepareOcr(
  onProgress?: ProgressListener,
): Promise<InitializationSummary | null> {
  progressListener = onProgress;
  const engine = await getEngine();
  return engine.getInitializationSummary();
}


export async function scanImage(image: HTMLImageElement): Promise<ScanResult> {
  const engine = await getEngine();
  const { width, height } = imageSize(image);
  const previewScale = Math.min(1, 640 / Math.max(width, height));
  let rotation: Rotation = 0;
  let bestScore = -1;
  let originalScore = 0;
  let bestChars = 0;

  // 先用低分辨率比较四个方向，避免竖拍图片只识别出部分文字。
  const candidates: Rotation[] = [0, 90, 180, 270];
  for (const candidate of candidates) {
    const [preview] = await engine.predict(rotatedCanvas(image, candidate, previewScale));
    const score = resultScore(preview.items);
    const chars = preview.items.reduce(
      (total, item) => total + Array.from(item.text).length,
      0,
    );
    if (candidate === 0) originalScore = score;
    if (score > bestScore) {
      bestScore = score;
      bestChars = chars;
      rotation = candidate;
    }
  }

  // 零散字迹不足以判断方向，避免普通照片被无明显收益的旋转误判。
  if (
    rotation &&
    (bestChars < 8 || bestScore < 6 || bestScore < originalScore * 1.25)
  ) {
    rotation = 0;
  }

  const source = rotation ? rotatedCanvas(image, rotation) : image;
  const [result] = await engine.predict(source, {
    textDetLimitSideLen: 1280,
    textDetLimitType: 'max',
    textDetMaxSideLimit: 2560,
  });
  return {
    text: result.items.map((item) => item.text),
    points: result.items.map((item) =>
      item.poly.map((point) => mapPoint(point, rotation, width, height)),
    ),
    scores: result.items.map((item) => item.score),
    rotation,
    runtime: result.runtime,
  };
}
