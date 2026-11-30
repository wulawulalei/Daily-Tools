import * as ort from 'onnxruntime-web/wasm';

// 模型托管在 HuggingFace，国内直连 huggingface.co 常被重置（ERR_CONNECTION_CLOSED），
// 所以优先走 hf-mirror 镜像，失败再回源。两处路径与 revision 完全一致。
const MODEL_REVISION = 'c3c0c9e468934d62e79c329e35d82dd09ff8c444';
const MODEL_PATH = `Carve/LaMa-ONNX/resolve/${MODEL_REVISION}/lama_fp32.onnx`;
const MODEL_SOURCES = [
  `https://hf-mirror.com/${MODEL_PATH}`,
  `https://huggingface.co/${MODEL_PATH}`,
];
const MODEL_SIZE = 512;
// 只限制拿到响应头的耗时；拿到后 body 下载不限时，198MB 慢网络也要能下完
const HEADER_TIMEOUT = 20_000;

type WorkerRequest = {
  requestId: number;
  image: Float32Array;
  mask: Float32Array;
};

type WorkerResponse =
  | { requestId: number; output?: undefined; error?: undefined }
  | { requestId: number; output: Float32Array; error?: undefined }
  | { requestId: number; output?: undefined; error: string };

let sessionPromise: Promise<ort.InferenceSession> | undefined;
let requestQueue = Promise.resolve();
const workerScope = globalThis as unknown as {
  addEventListener(
    type: 'message',
    listener: (event: MessageEvent<WorkerRequest>) => void,
  ): void;
  postMessage(message: WorkerResponse, transfer?: Transferable[]): void;
};

async function fetchModel(): Promise<Uint8Array> {
  const failures: string[] = [];
  for (const url of MODEL_SOURCES) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), HEADER_TIMEOUT);
    try {
      let response: Response;
      try {
        response = await fetch(url, { signal: controller.signal });
      } finally {
        clearTimeout(timer);
      }
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return new Uint8Array(await response.arrayBuffer());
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
