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

async function getEngine(): Promise<OcrEngine> {
  paddleOcrPromise ??= import('@paddleocr/paddleocr-js');
  const { PaddleOCR } = await paddleOcrPromise;
  initialization ??= PaddleOCR.create({
    worker: true,
    textDetectionModelName: 'PP-OCRv6_small_det',
    textRecognitionModelName: 'PP-OCRv6_small_rec',
    textDetectionModelAsset: {
      url: 'https://paddle-model-ecology.bj.bcebos.com/paddlex/official_inference_model/paddle3.0.0/PP-OCRv6_small_det_onnx_infer.tar',
    },
    textRecognitionModelAsset: {
      url: 'https://paddle-model-ecology.bj.bcebos.com/paddlex/official_inference_model/paddle3.0.0/PP-OCRv6_small_rec_onnx_infer.tar',
    },
    textDetectionBatchSize: 1,
    textRecognitionBatchSize: 6,
    textDetLimitSideLen: 1280,
    textDetLimitType: 'max',
    textDetMaxSideLimit: 2560,
    ortOptions: {
      backend: 'auto',
      numThreads: 1,
      wasmPaths: ORT_WASM_BASE,
    },
  })
    .catch((error: unknown) => {
      initialization = undefined;
      throw error;
    });
  return initialization;
}

export async function prepareOcr(): Promise<InitializationSummary | null> {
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
