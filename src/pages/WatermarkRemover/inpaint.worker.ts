import * as ort from 'onnxruntime-web/wasm';

const MODEL_URL =
  'https://huggingface.co/Carve/LaMa-ONNX/resolve/c3c0c9e468934d62e79c329e35d82dd09ff8c444/lama_fp32.onnx';
const MODEL_SIZE = 512;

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

function getSession(): Promise<ort.InferenceSession> {
  sessionPromise ??= (async () => {
    ort.env.wasm.numThreads = 1;
    const response = await fetch(MODEL_URL);
    if (!response.ok) throw new Error('修复模型加载失败，请刷新页面重试');
    const model = new Uint8Array(await response.arrayBuffer());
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
