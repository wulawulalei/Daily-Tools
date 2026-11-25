import { useEffect, useRef, useState } from 'react';
import type { PointerEvent as ReactPointerEvent } from 'react';
import {
  ArrowDownToLine,
  ArrowLeft,
  Check,
  Eraser,
  ImagePlus,
  LoaderCircle,
  RotateCcw,
  ScanLine,
  Sparkles,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { Link } from 'react-router-dom';
import {
  disposeWatermarkModel,
  preloadWatermarkModel,
  removeWatermark,
} from './inpaint';
import styles from './index.module.less';

function classNames(...names: Array<string | false | undefined>): string {
  return names.filter(Boolean).join(' ');
}

type Phase = 'edit' | 'result' | 'original';

type Point = {
  x: number;
  y: number;
};

function createImageCanvas(image: HTMLImageElement): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = image.naturalWidth;
  canvas.height = image.naturalHeight;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('无法创建图片画布');
  context.drawImage(image, 0, 0);
  return canvas;
}

function maskFromCanvas(canvas: HTMLCanvasElement): Uint8Array {
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) throw new Error('无法读取涂抹区域');
  const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
  const mask = new Uint8Array(canvas.width * canvas.height);
  for (let index = 0; index < mask.length; index += 1) {
    mask[index] = pixels[index * 4 + 3] > 20 ? 1 : 0;
  }
  return mask;
}

function canvasToBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error('无法生成修复结果'));
    }, 'image/png');
  });
}

function WatermarkRemoverPage() {
  const [sourceUrl, setSourceUrl] = useState('');
  const [resultUrl, setResultUrl] = useState('');
  const [fileName, setFileName] = useState('');
  const [imageSize, setImageSize] = useState<{ width: number; height: number } | null>(
    null,
  );
  const [phase, setPhase] = useState<Phase>('edit');
  const [brushSize, setBrushSize] = useState(32);
  const [hasMask, setHasMask] = useState(false);
  const [processing, setProcessing] = useState(false);
  const [modelLoading, setModelLoading] = useState(true);
  const [dragging, setDragging] = useState(false);
  const [error, setError] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);
  const sourceCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const maskCanvasRef = useRef<HTMLCanvasElement>(null);
  const sourceUrlRef = useRef('');
  const resultUrlRef = useRef('');
  const activePointer = useRef<number | null>(null);
  const lastPoint = useRef<Point | null>(null);

  useEffect(() => {
    let active = true;
    document.title = '图片去水印 · Daily Tools';
    // 等首屏完成绘制后再启动模型，保证返回按钮先可响应。
    const timer = window.setTimeout(() => {
      void preloadWatermarkModel()
        .catch(() => undefined)
        .finally(() => {
          if (active) setModelLoading(false);
        });
    }, 0);
    return () => {
      active = false;
      window.clearTimeout(timer);
      disposeWatermarkModel();
    };
  }, []);

  useEffect(
    () => () => {
      if (sourceUrlRef.current) URL.revokeObjectURL(sourceUrlRef.current);
      if (resultUrlRef.current) URL.revokeObjectURL(resultUrlRef.current);
    },
    [],
  );

  useEffect(() => {
    const canvas = maskCanvasRef.current;
    if (!canvas || !imageSize) return;
    canvas.width = imageSize.width;
    canvas.height = imageSize.height;
    canvas.getContext('2d')?.clearRect(0, 0, canvas.width, canvas.height);
    setHasMask(false);
  }, [imageSize, sourceUrl]);

  async function useFile(file: File | undefined): Promise<void> {
    if (!file || processing) return;
    if (!file.type.startsWith('image/')) {
      setError('请选择图片文件');
      return;
    }
    const url = URL.createObjectURL(file);
    try {
      const image = new Image();
      image.src = url;
      await image.decode();
      sourceCanvasRef.current = createImageCanvas(image);
      if (sourceUrlRef.current) URL.revokeObjectURL(sourceUrlRef.current);
      sourceUrlRef.current = url;
      setSourceUrl(url);
      setFileName(file.name);
      setImageSize({ width: image.naturalWidth, height: image.naturalHeight });
      setPhase('edit');
      setError('');
      if (resultUrlRef.current) {
        URL.revokeObjectURL(resultUrlRef.current);
        resultUrlRef.current = '';
      }
      setResultUrl('');
    } catch {
      URL.revokeObjectURL(url);
      setError('图片读取失败，请换一张图片重试');
    }
  }

  function pointOf(event: ReactPointerEvent<HTMLCanvasElement>): Point {
    const canvas = event.currentTarget;
    const rect = canvas.getBoundingClientRect();
    return {
      x: ((event.clientX - rect.left) / rect.width) * canvas.width,
      y: ((event.clientY - rect.top) / rect.height) * canvas.height,
    };
  }

  function brushWidthOf(canvas: HTMLCanvasElement): number {
    const rect = canvas.getBoundingClientRect();
    return brushSize * (canvas.width / Math.max(1, rect.width));
  }

  function drawDot(event: ReactPointerEvent<HTMLCanvasElement>, point: Point): void {
    const canvas = event.currentTarget;
    const context = canvas.getContext('2d');
    if (!context) return;
    context.fillStyle = 'rgba(231, 111, 63, 0.62)';
    context.beginPath();
    context.arc(point.x, point.y, brushWidthOf(canvas) / 2, 0, Math.PI * 2);
    context.fill();
  }

  function drawLine(
    event: ReactPointerEvent<HTMLCanvasElement>,
    from: Point,
    to: Point,
  ): void {
    const canvas = event.currentTarget;
    const context = canvas.getContext('2d');
    if (!context) return;
    context.strokeStyle = 'rgba(231, 111, 63, 0.62)';
    context.lineCap = 'round';
    context.lineJoin = 'round';
    context.lineWidth = brushWidthOf(canvas);
    context.beginPath();
    context.moveTo(from.x, from.y);
    context.lineTo(to.x, to.y);
    context.stroke();
  }

  function startStroke(event: ReactPointerEvent<HTMLCanvasElement>): void {
    if (event.button !== 0 || processing) return;
    const point = pointOf(event);
    activePointer.current = event.pointerId;
    lastPoint.current = point;
    event.currentTarget.setPointerCapture(event.pointerId);
    drawDot(event, point);
    setHasMask(true);
  }

  function moveStroke(event: ReactPointerEvent<HTMLCanvasElement>): void {
    if (activePointer.current !== event.pointerId || !lastPoint.current) return;
    const point = pointOf(event);
    drawLine(event, lastPoint.current, point);
    lastPoint.current = point;
  }

  function endStroke(event: ReactPointerEvent<HTMLCanvasElement>): void {
    if (activePointer.current !== event.pointerId) return;
    activePointer.current = null;
    lastPoint.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  }

  function clearMask(): void {
    const canvas = maskCanvasRef.current;
    canvas?.getContext('2d')?.clearRect(0, 0, canvas.width, canvas.height);
    setHasMask(false);
    setPhase('edit');
  }

  async function repair(): Promise<void> {
    const source = sourceCanvasRef.current;
    const maskCanvas = maskCanvasRef.current;
    if (!source || !maskCanvas || processing) return;
    const mask = maskFromCanvas(maskCanvas);
    if (!mask.some(Boolean)) {
      setError('请先涂抹需要去掉的水印');
      return;
    }
    setProcessing(true);
    setError('');
    try {
      const result = await removeWatermark(source, mask);
      const blob = await canvasToBlob(result);
      if (resultUrlRef.current) URL.revokeObjectURL(resultUrlRef.current);
      const url = URL.createObjectURL(blob);
      resultUrlRef.current = url;
      setResultUrl(url);
      setPhase('result');
      setModelLoading(false);
    } catch (cause) {
      console.error(cause);
      setError(cause instanceof Error ? cause.message : '修复失败，请稍后重试');
    } finally {
      setProcessing(false);
    }
  }

  function downloadResult(): void {
    if (!resultUrl) return;
    const link = document.createElement('a');
    link.href = resultUrl;
    link.download = `${fileName.replace(/\.[^.]+$/, '') || 'image'}-去水印.png`;
    link.click();
  }

  const statusText = processing
    ? '模型修复中'
    : modelLoading
      ? '模型加载中'
      : phase === 'result'
        ? '修复完成'
        : sourceUrl
          ? '等待涂抹'
          : 'CDN 模型';

  return (
    <main className="app-shell">
      <header className="topbar">
        <Link className="brand" to="/" aria-label="Daily Tools 首页">
          <span className="brand-mark">
            <Eraser size={19} strokeWidth={1.9} />
          </span>
          <span>Daily Tools</span>
          <span className="brand-tag">LOCAL INPAINT</span>
        </Link>
        <Link className={styles.backLink} to="/" aria-label="返回全部工具">
          <ArrowLeft size={14} />
          <span>全部工具</span>
        </Link>
        <div
          className={styles.engineStatus}
          data-state={
            processing
              ? 'processing'
              : modelLoading
                ? 'loading'
                : phase === 'result'
                  ? 'done'
                  : 'ready'
          }
          role="status"
          aria-live="polite"
        >
          {modelLoading ? (
            <LoaderCircle className={styles.spin} size={13} />
          ) : (
            <span className={styles.statusDot} />
          )}
          <span>{statusText}</span>
        </div>
      </header>

      <section className={styles.intro}>
        <div>
          <p className="eyebrow">
            <span>02</span> 浏览器即工作台
          </p>
          <h1>
            涂掉水印，
            <br />
            <em>细节</em>交给模型。
          </h1>
        </div>
        <p className={styles.introCopy}>
          涂抹水印区域后，由浏览器内的 LaMa ONNX 模型重建画面；图片仅在本机处理。
        </p>
      </section>

      <section className={styles.workspace}>
        <div
          className={classNames(styles.imagePanel, dragging && styles.isDragging)}
          onDragOver={(event) => {
            event.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(event) => {
            event.preventDefault();
            setDragging(false);
            void useFile(event.dataTransfer.files[0]);
          }}
        >
          <div className={styles.panelHead}>
            <div className={styles.fileMeta}>
              <span className={styles.fileIcon}>
                <ImagePlus size={17} />
              </span>
              <span>
                <b>{fileName || '尚未选择图片'}</b>
                <small>
                  {imageSize
                    ? `${imageSize.width} × ${imageSize.height} · 仅本机处理`
                    : 'JPG · PNG · WEBP · 仅本机处理'}
                </small>
              </span>
            </div>
            {resultUrl && (
              <div className={styles.viewSwitch} aria-label="图片预览">
                <button
                  type="button"
                  className={classNames(phase === 'result' && styles.isActive)}
                  onClick={() => setPhase('result')}
                >
                  修复结果
                </button>
                <button
                  type="button"
                  className={classNames(phase === 'original' && styles.isActive)}
                  onClick={() => setPhase('original')}
                >
                  原图
                </button>
              </div>
            )}
          </div>

          <div className={styles.canvasStage}>
            {modelLoading && (
              <div className={styles.modelLoading} role="status" aria-live="polite">
                <div>
                  <LoaderCircle className={styles.spin} size={34} strokeWidth={1.8} />
                  <span>
                    <b>正在加载修复模型</b>
                    <small>首次使用从 CDN 下载约 192 MB，之后复用浏览器缓存</small>
                  </span>
                </div>
              </div>
            )}
            {sourceUrl ? (
              <div className={styles.imageFrame}>
                <img
                  src={phase === 'result' && resultUrl ? resultUrl : sourceUrl}
                  alt={phase === 'result' ? '去水印结果' : '待处理图片'}
                />
                <canvas
                  ref={maskCanvasRef}
                  className={classNames(
                    styles.maskCanvas,
                    phase !== 'edit' && styles.isHidden,
                  )}
                  aria-label="涂抹水印区域"
                  aria-hidden={phase !== 'edit'}
                  onPointerDown={startStroke}
                  onPointerMove={moveStroke}
                  onPointerUp={endStroke}
                  onPointerCancel={endStroke}
                />
              </div>
            ) : (
              <button
                type="button"
                className={styles.uploadPlaceholder}
                onClick={() => inputRef.current?.click()}
              >
                <span className={styles.uploadPlaceholderIcon}>
                  <ImagePlus size={24} />
                </span>
                <strong>选择一张图片开始</strong>
                <small>点击选择，或将图片拖到这里</small>
              </button>
            )}
            {dragging && (
              <div className={styles.dropState}>
                <Upload size={28} />
                <span>松开即可载入</span>
              </div>
            )}
            {processing && (
              <div className={styles.processState} role="status" aria-live="polite">
                <div>
                  <LoaderCircle className={styles.spin} size={20} />
                  <span>
                    <b>正在重建画面</b>
                    <small>首次使用需从 CDN 加载修复模型</small>
                  </span>
                </div>
              </div>
            )}
          </div>

          <div className={styles.panelFoot}>
            <p>
              <span className={styles.statusDot} />
              {processing
                ? '推理在本机执行，请保持页面开启'
                : phase === 'result'
                  ? '结果已生成，可切回原图对照'
                  : hasMask
                    ? '橙色区域会被模型重建'
                    : '使用画笔涂满水印边缘'}
            </p>
          </div>
        </div>

        <aside className={styles.sidePanel}>
          <div className={styles.sideHead}>
            <div>
              <p className="section-label">INPAINT</p>
              <h2>{phase === 'result' ? '修复结果' : '修复设置'}</h2>
            </div>
            {phase === 'result' && (
              <button
                type="button"
                className={classNames(styles.iconButton, styles.bordered)}
                onClick={downloadResult}
                aria-label="下载 PNG"
                title="下载 PNG"
              >
                <ArrowDownToLine size={17} />
              </button>
            )}
          </div>

          <div className={styles.sideBody}>
            {phase === 'result' ? (
              <>
                <div className={styles.resultCard}>
                  <span className={styles.resultCheck}>
                    <Check size={20} />
                  </span>
                  <div>
                    <strong>水印区域已重建</strong>
                    <p>模型只替换橙色涂抹区域，其余像素保持原样。</p>
                  </div>
                </div>
                <div className={styles.metaList}>
                  <span>
                    <b>输出格式</b>
                    <small>PNG</small>
                  </span>
                  <span>
                    <b>图片尺寸</b>
                    <small>
                      {imageSize ? `${imageSize.width} × ${imageSize.height}` : '—'}
                    </small>
                  </span>
                  <span>
                    <b>处理方式</b>
                    <small>LaMa · ONNX</small>
                  </span>
                </div>
                <button type="button" className={styles.primaryButton} onClick={downloadResult}>
                  <ArrowDownToLine size={18} />
                  下载修复图片
                </button>
                <button
                  type="button"
                  className={styles.secondaryButton}
                  onClick={() => setPhase('edit')}
                >
                  <RotateCcw size={16} />
                  继续调整涂抹
                </button>
              </>
            ) : (
              <>
                <div className={styles.brushPreview}>
                  <span
                    style={{
                      width: Math.min(52, brushSize),
                      height: Math.min(52, brushSize),
                    }}
                  />
                  <div>
                    <b>水印画笔</b>
                    <small>完全覆盖水印并留一点边缘</small>
                  </div>
                </div>
                <label className={styles.rangeField}>
                  <span>
                    <b>画笔大小</b>
                    <small>{brushSize} px</small>
                  </span>
                  <input
                    type="range"
                    min="8"
                    max="120"
                    step="2"
                    value={brushSize}
                    onChange={(event) => setBrushSize(Number(event.target.value))}
                  />
                </label>
                <button
                  type="button"
                  className={styles.clearButton}
                  disabled={!hasMask || processing}
                  onClick={clearMask}
                >
                  <Trash2 size={15} />
                  清除涂抹
                </button>
                <div className={styles.modelNote}>
                  {modelLoading ? (
                    <LoaderCircle className={styles.spin} size={17} />
                  ) : (
                    <ScanLine size={17} />
                  )}
                  <p>
                    <b>CDN LaMa 模型</b>
                    <span>首次进入自动加载，图片不会上传。</span>
                  </p>
                </div>
                <button
                  type="button"
                  className={styles.primaryButton}
                  disabled={!hasMask || processing}
                  onClick={() => void repair()}
                >
                  {processing ? (
                    <LoaderCircle className={styles.spin} size={18} />
                  ) : (
                    <Sparkles size={18} />
                  )}
                  {processing ? '正在修复' : '开始去水印'}
                </button>
              </>
            )}
          </div>

          <div className={styles.sideFoot}>
            <span>MODEL · LAMA</span>
            <span>ONNX RUNTIME · WASM</span>
          </div>
        </aside>
      </section>

      <footer className={styles.bottomBar}>
        <div className={styles.uploadGroup}>
          <input
            ref={inputRef}
            type="file"
            accept="image/*"
            hidden
            onChange={(event) => {
              void useFile(event.target.files?.[0]);
              event.target.value = '';
            }}
          />
          <button
            type="button"
            className={styles.secondaryButton}
            disabled={processing}
            onClick={() => inputRef.current?.click()}
          >
            <Upload size={17} />
            {sourceUrl ? '换一张图片' : '选择图片'}
          </button>
          {sourceUrl && phase !== 'edit' && (
            <button
              type="button"
              className={styles.secondaryButton}
              onClick={() => setPhase('edit')}
            >
              <RotateCcw size={16} />
              重新涂抹
            </button>
          )}
        </div>
        <p>
          <Sparkles size={15} />
          LaMa · ONNX · 100% LOCAL
        </p>
      </footer>

      {error && (
        <button
          type="button"
          className={styles.toast}
          onClick={() => setError('')}
          aria-label="关闭提示"
        >
          <X size={16} />
          {error}
        </button>
      )}
    </main>
  );
}

export default WatermarkRemoverPage;
