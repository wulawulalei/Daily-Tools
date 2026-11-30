import * as ort from 'onnxruntime-web/wasm';

const MODEL_SIZE = 512;

// 与 node_modules/onnxruntime-web 的版本保持一致，指向 npmmirror 的 npm 文件服务。
// 默认会从打包产物同源加载，而 GitHub Pages 在国内拉这个 20MB+ 的 wasm 只有几十 KB/s，
// 换成阿里源后是 MB/s 级别。
const ORT_VERSION = '1.31.1';
const ORT_WASM_BASE = `https://registry.npmmirror.com/onnxruntime-web/${ORT_VERSION}/files/dist/`;

// 模型优先走 ModelScope（阿里 CDN，国内实测 3MB/s 以上，且 302 末跳也带 ACAO:*）。
// hf-mirror 的末跳是 xethub CDN，缺 CORS 头，浏览器会直接拒绝，所以只作为兜底。
const MODEL_REVISION = 'c3c0c9e468934d62e79c329e35d82dd09ff8c444';
const HF_MODEL_PATH = `Carve/LaMa-ONNX/resolve/${MODEL_REVISION}/lama_fp32.onnx`;
const MODEL_SOURCES = [
  'https://www.modelscope.cn/models/jingqingdai/watermark-remover-lama/resolve/master/lama.onnx',
  `https://hf-mirror.com/${HF_MODEL_PATH}`,
  `https://huggingface.co/${HF_MODEL_PATH}`,
];

// 复用 Cache Storage：HF 系链路是 302 跳临时签名地址，HTTP 缓存键每次都变，命中不了；
// 换成固定 key 的 Cache API 后，198MB 只下一次。
const CACHE_NAME = 'daily-tools-models-v1';
const CACHE_KEY = '/__daily-tools__/lama_fp32.onnx';

// 只限制拿到响应头的耗时，body 不限时，否则大文件在慢网络下会被误杀。
const HEADER_TIMEOUT = 20_000;
const PROGRESS_INTERVAL = 200;

type WorkerRequest = {
  requestId: number;
  image: Float32Array;
  mask: Float32Array;
};

type WorkerResponse =
  | { requestId: number; output?: undefined; error?: undefined }
  | { requestId: number; output: Float32Array; error?: undefined }
  | { requestId: number; output?: undefined; error: string }
  | { type: 'progress'; loaded: number; total: number; cached: boolean };

let sessionPromise: Promise<ort.InferenceSession> | undefined;
let requestQueue = Promise.resolve();
const workerScope = globalThis as unknown as {
  addEventListener(
    type: 'message',
    listener: (event: MessageEvent<WorkerRequest>) => void,
  ): void;
  postMessage(message: WorkerResponse, transfer?: Transferable[]): void;
};

function postProgress(loaded: number, total: number, cached = false): void {
  workerScope.postMessage({ type: 'progress', loaded, total, cached });
}

async function openModelCache(): Promise<Cache | undefined> {
  if (typeof caches === 'undefined') return undefined;
  try {
    return await caches.open(CACHE_NAME);
  } catch (error) {
    console.warn('[inpaint] 无法打开模型缓存', error);
    return undefined;
  }
}

async function readCachedModel(): Promise<Uint8Array<ArrayBuffer> | undefined> {
  const cache = await openModelCache();
  if (!cache) return undefined;
  const hit = await cache.match(CACHE_KEY);
  if (!hit) return undefined;
  postProgress(0, 0, true);
  return new Uint8Array(await hit.arrayBuffer());
}

async function writeCachedModel(bytes: Uint8Array<ArrayBuffer>): Promise<void> {
  const cache = await openModelCache();
  if (!cache) return;
  try {
    await cache.put(
      CACHE_KEY,
      new Response(bytes, {
        headers: {
          'content-type': 'application/octet-stream',
          'content-length': String(bytes.byteLength),
        },
      }),
    );
  } catch (error) {
    // 配额不足等情况不影响本次推理，只是下次还要重新下载。
    console.warn('[inpaint] 模型写入缓存失败', error);
  }
}

async function downloadModel(url: string): Promise<Uint8Array<ArrayBuffer>> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), HEADER_TIMEOUT);
  let response: Response;
  try {
    response = await fetch(url, { signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
  if (!response.ok) throw new Error(`HTTP ${response.status}`);

  const total = Number(response.headers.get('content-length')) || 0;
  // 有 content-length 就预分配，避免 chunks 数组 + 合并时内存翻倍（198MB 很敏感）。
  const buffer: Uint8Array<ArrayBuffer> | undefined = total
    ? new Uint8Array(total)
    : undefined;
  const chunks: Uint8Array[] = [];
  let loaded = 0;
  let lastTick = 0;

  if (response.body) {
    const reader = response.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      if (buffer) buffer.set(value, loaded);
      else chunks.push(value);
      loaded += value.byteLength;
      const now = Date.now();
      if (now - lastTick > PROGRESS_INTERVAL) {
        lastTick = now;
        postProgress(loaded, total || loaded);
      }
    }
  } else {
    const fallback = new Uint8Array(await response.arrayBuffer());
    loaded = fallback.byteLength;
    if (buffer) buffer.set(fallback);
    else chunks.push(fallback);
  }

  postProgress(loaded, total || loaded);

  if (!buffer) {
    const merged = new Uint8Array(loaded);
    let offset = 0;
    for (const chunk of chunks) {
      merged.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return merged;
  }
  return loaded === buffer.byteLength ? buffer : buffer.subarray(0, loaded);
}

async function fetchModel(): Promise<Uint8Array<ArrayBuffer>> {
  const cached = await readCachedModel();
  if (cached) return cached;

  const failures: string[] = [];
  for (const url of MODEL_SOURCES) {
    try {
      const bytes = await downloadModel(url);
      await writeCachedModel(bytes);
      return bytes;
    } catch (error) {
      failures.push(
        `${new URL(url).host}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
  console.warn('[inpaint] 模型下载全部失败', failures);
  throw new Error('修复模型下载失败（镜像与源站均不可用），请检查网络后重试');
}

function getSession(): Promise<ort.InferenceSession> {
  sessionPromise ??= (async () => {
    ort.env.wasm.numThreads = 1;
    ort.env.wasm.wasmPaths = ORT_WASM_BASE;
    const model = await fetchModel();
    return ort.InferenceSession.create(model, {
      executionProviders: ['wasm'],
      graphOptimizationLevel: 'all',
    });
  })().catch((error: unknown) => {
    sessionPromise = undefined;
    throw error;
  });
  return sessionPromise;
}

async function run(
  image: Float32Array,
  mask: Float32Array,
): Promise<Float32Array> {
  const session = await getSession();
  const result = await session.run({
    image: new ort.Tensor('float32', image, [1, 3, MODEL_SIZE, MODEL_SIZE]),
    mask: new ort.Tensor('float32', mask, [1, 1, MODEL_SIZE, MODEL_SIZE]),
  });
  return Object.values(result)[0].data as Float32Array;
}

workerScope.addEventListener('message', (event: MessageEvent<WorkerRequest>) => {
  const { requestId, image, mask } = event.data;
  requestQueue = requestQueue
    .then(async () => {
      if (requestId === 0) {
        await getSession();
        const response: WorkerResponse = { requestId };
        workerScope.postMessage(response);
        return;
      }
      const output = await run(image, mask);
      const response: WorkerResponse = { requestId, output };
      workerScope.postMessage(response, [output.buffer]);
    })
    .catch((error: unknown) => {
      const response: WorkerResponse = {
        requestId,
        error: error instanceof Error ? error.message : '修复失败，请稍后重试',
      };
      workerScope.postMessage(response);
    });
});
