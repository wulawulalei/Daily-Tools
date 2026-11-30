import InpaintWorker from './inpaint.worker?worker';

const MODEL_SIZE = 512;
const FEATHER_RADIUS = 2;

type WorkerResponse =
  | { requestId: number; output: Float32Array; error?: undefined }
  | { requestId: number; output?: undefined; error: string }
  | { type: 'progress'; loaded: number; total: number; cached: boolean };

export type ModelProgress = {
  /** 已下载字节数；从缓存读取时为 0 */
  loaded: number;
  /** 总字节数；未知时为 0 */
  total: number;
  /** 是否直接命中本地缓存 */
  cached: boolean;
};

let worker: Worker | undefined;
let requestId = 0;
let modelReady = false;
let preloadPromise: Promise<void> | undefined;
let progressListener: ((progress: ModelProgress) => void) | undefined;
const pending = new Map<
  number,
  {
    resolve: (output: Float32Array) => void;
    reject: (error: Error) => void;
  }
>();

function rejectPending(error: Error): void {
  pending.forEach(({ reject }) => reject(error));
  pending.clear();
}

function getWorker(): Worker {
  if (worker) return worker;
  worker = new InpaintWorker();
  const currentWorker = worker;
  currentWorker.addEventListener(
    'message',
    (event: MessageEvent<WorkerResponse>) => {
      const data = event.data;
      if ('type' in data && data.type === 'progress') {
        progressListener?.({
          loaded: data.loaded,
          total: data.total,
          cached: data.cached,
        });
        return;
      }
      const { requestId: id, output, error } = data as Exclude<
        WorkerResponse,
        { type: 'progress' }
      >;
      const request = pending.get(id);
      if (!request) return;
      pending.delete(id);
      if (id === 0 && !error) modelReady = true;
      if (error) {
        if (id === 0) {
          modelReady = false;
          preloadPromise = undefined;
        }
        request.reject(new Error(error));
      } else if (output) {
        request.resolve(output);
      } else {
        request.resolve(new Float32Array());
      }
    },
  );
  currentWorker.addEventListener('error', (event) => {
    const error = new Error(event.message || '修复模型运行失败');
    modelReady = false;
    preloadPromise = undefined;
    worker = undefined;
    currentWorker.terminate();
    rejectPending(error);
  });
  return currentWorker;
}

function canvasOf(width: number, height: number): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

function contextOf(canvas: HTMLCanvasElement): CanvasRenderingContext2D {
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) throw new Error('无法创建 Canvas 绘图上下文');
  return context;
}

export function preloadWatermarkModel(
  onProgress?: (progress: ModelProgress) => void,
): Promise<void> {
  progressListener = onProgress;
  if (modelReady) return Promise.resolve();
  preloadPromise ??= new Promise((resolve, reject) => {
    pending.set(0, {
      resolve: () => resolve(),
      reject: (error) => {
        preloadPromise = undefined;
        reject(error);
      },
    });
    getWorker().postMessage({
      requestId: 0,
      image: new Float32Array(),
      mask: new Float32Array(),
    });
  });
  return preloadPromise;
}

export function disposeWatermarkModel(): void {
  worker?.terminate();
  worker = undefined;
  modelReady = false;
  preloadPromise = undefined;
  progressListener = undefined;
  rejectPending(new Error('修复模型已停止加载'));
}

type Region = {
  x: number;
  y: number;
  width: number;
  height: number;
};

function inferSize(
  imageWidth: number,
  imageHeight: number,
  mask: Uint8Array,
): Region {
  let left = imageWidth;
  let top = imageHeight;
  let right = 0;
  let bottom = 0;
  for (let y = 0; y < imageHeight; y += 1) {
    for (let x = 0; x < imageWidth; x += 1) {
      if (!mask[y * imageWidth + x]) continue;
      left = Math.min(left, x);
      top = Math.min(top, y);
      right = Math.max(right, x + 1);
      bottom = Math.max(bottom, y + 1);
    }
  }
  if (right <= left) throw new Error('请先涂抹需要去除的区域');
  const maskWidth = right - left;
  const maskHeight = bottom - top;
  const span = Math.max(maskWidth, maskHeight);
  const margin = Math.max(16, span * 0.45);
  const side = Math.min(
    imageWidth,
    imageHeight,
    Math.ceil(span + margin * 2),
  );
  const centerX = (left + right) / 2;
  const centerY = (top + bottom) / 2;
  const x = Math.round(Math.min(imageWidth - side, Math.max(0, centerX - side / 2)));
  const y = Math.round(Math.min(imageHeight - side, Math.max(0, centerY - side / 2)));

  // 极端宽扁图片无法放入完整正方形裁剪时，保留矩形区域以优先覆盖遮罩。
  if (side < maskWidth || side < maskHeight) {
    return {
      x: Math.floor(Math.max(0, left - margin)),
      y: Math.floor(Math.max(0, top - margin)),
      width: Math.min(imageWidth, Math.ceil(maskWidth + margin * 2)),
      height: Math.min(imageHeight, Math.ceil(maskHeight + margin * 2)),
    };
  }

  return {
    x,
    y,
    width: side,
    height: side,
  };
}

function createInputs(
  image: HTMLCanvasElement,
  imageMask: Uint8Array,
  region: Region,
): { image: Float32Array; mask: Float32Array } {
  const imageCanvas = canvasOf(MODEL_SIZE, MODEL_SIZE);
  const imageContext = contextOf(imageCanvas);
  imageContext.drawImage(
    image,
    region.x,
    region.y,
    region.width,
    region.height,
    0,
    0,
    MODEL_SIZE,
    MODEL_SIZE,
  );
  const pixels = imageContext.getImageData(0, 0, MODEL_SIZE, MODEL_SIZE).data;
  const imageData = new Float32Array(3 * MODEL_SIZE * MODEL_SIZE);
  const maskData = new Float32Array(MODEL_SIZE * MODEL_SIZE);
  for (let y = 0; y < MODEL_SIZE; y += 1) {
    const sourceY =
      region.y + Math.min(region.height - 1, Math.floor((y / MODEL_SIZE) * region.height));
    for (let x = 0; x < MODEL_SIZE; x += 1) {
      const sourceX =
        region.x + Math.min(region.width - 1, Math.floor((x / MODEL_SIZE) * region.width));
      const index = y * MODEL_SIZE + x;
      maskData[index] = imageMask[sourceY * image.width + sourceX] ? 1 : 0;
      imageData[index] = pixels[index * 4] / 255;
      imageData[MODEL_SIZE * MODEL_SIZE + index] =
        pixels[index * 4 + 1] / 255;
      imageData[2 * MODEL_SIZE * MODEL_SIZE + index] =
        pixels[index * 4 + 2] / 255;
    }
  }
  return { image: imageData, mask: maskData };
}

async function runInWorker(
  image: Float32Array,
  mask: Float32Array,
): Promise<Float32Array> {
  await preloadWatermarkModel();
  return new Promise((resolve, reject) => {
    const id = ++requestId;
    pending.set(id, { resolve, reject });
    getWorker().postMessage(
      { requestId: id, image, mask },
      [image.buffer, mask.buffer],
    );
  });
}

function blendResult(
  source: HTMLCanvasElement,
  imageMask: Uint8Array,
  region: Region,
  output: Float32Array,
): HTMLCanvasElement {
  const result = canvasOf(source.width, source.height);
  const context = contextOf(result);
  context.drawImage(source, 0, 0);
  const patch = canvasOf(MODEL_SIZE, MODEL_SIZE);
  const patchContext = contextOf(patch);
  const patchImage = patchContext.createImageData(MODEL_SIZE, MODEL_SIZE);
  const mask = canvasOf(MODEL_SIZE, MODEL_SIZE);
  const maskContext = contextOf(mask);
  const maskImage = maskContext.createImageData(MODEL_SIZE, MODEL_SIZE);
  for (let y = 0; y < MODEL_SIZE; y += 1) {
    const sourceY =
      region.y + Math.min(region.height - 1, Math.floor((y / MODEL_SIZE) * region.height));
    for (let x = 0; x < MODEL_SIZE; x += 1) {
      const sourceX =
        region.x + Math.min(region.width - 1, Math.floor((x / MODEL_SIZE) * region.width));
      const index = y * MODEL_SIZE + x;
      patchImage.data[index * 4] = Math.max(0, Math.min(255, output[index]));
      patchImage.data[index * 4 + 1] = Math.max(
        0,
        Math.min(255, output[MODEL_SIZE * MODEL_SIZE + index]),
      );
      patchImage.data[index * 4 + 2] = Math.max(
        0,
        Math.min(255, output[2 * MODEL_SIZE * MODEL_SIZE + index]),
      );
      patchImage.data[index * 4 + 3] = 255;
      if (imageMask[sourceY * source.width + sourceX]) {
        maskImage.data[index * 4] = 255;
        maskImage.data[index * 4 + 1] = 255;
        maskImage.data[index * 4 + 2] = 255;
        maskImage.data[index * 4 + 3] = 255;
      }
    }
  }
  patchContext.putImageData(patchImage, 0, 0);
  maskContext.putImageData(maskImage, 0, 0);

  // 只在遮罩边缘羽化，避免模型结果与原图之间出现硬接缝。
  const featheredMask = canvasOf(MODEL_SIZE, MODEL_SIZE);
  const featheredContext = contextOf(featheredMask);
  featheredContext.filter = `blur(${FEATHER_RADIUS}px)`;
  featheredContext.drawImage(mask, 0, 0);
  patchContext.globalCompositeOperation = 'destination-in';
  patchContext.drawImage(featheredMask, 0, 0);
  patchContext.globalCompositeOperation = 'source-over';
  context.drawImage(
    patch,
    region.x,
    region.y,
    region.width,
    region.height,
  );
  return result;
}

export async function removeWatermark(
  image: HTMLCanvasElement,
  imageMask: Uint8Array,
): Promise<HTMLCanvasElement> {
  const region = inferSize(image.width, image.height, imageMask);
  const inputs = createInputs(image, imageMask, region);
  const output = await runInWorker(inputs.image, inputs.mask);
  return blendResult(
    image,
    imageMask,
    region,
    output,
  );
}
