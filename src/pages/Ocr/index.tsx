import { useEffect, useRef, useState } from 'react';
import {
  ArrowDownToLine,
  ArrowLeft,
  Check,
  Clipboard,
  Copy,
  ImagePlus,
  Layers3,
  LoaderCircle,
  Maximize2,
  RotateCcw,
  ScanLine,
  Sparkles,
  Upload,
  X,
} from 'lucide-react';
import { Link } from 'react-router-dom';
import { prepareOcr, scanImage } from './ocr';
import type { ScanResult } from './ocr';
import styles from './index.module.less';

function classNames(...names: Array<string | false | undefined>): string {
  return names.filter(Boolean).join(' ');
}

type AppStatus = 'loading' | 'ready' | 'scanning' | 'done' | 'error';

function OcrPage() {
  const [imageUrl, setImageUrl] = useState('');
  const [fileName, setFileName] = useState('');
  const [status, setStatus] = useState<AppStatus>('loading');
  const [lines, setLines] = useState<string[]>([]);
  const [points, setPoints] = useState<ScanResult['points']>([]);
  const [imageSize, setImageSize] = useState<{
    width: number;
    height: number;
  } | null>(null);
  const [activeLine, setActiveLine] = useState(-1);
  const [message, setMessage] = useState('首次使用，正在从 CDN 加载识别模型');
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);
  const [copiedLine, setCopiedLine] = useState(-1);
  const [dragging, setDragging] = useState(false);
  const [showOverlay, setShowOverlay] = useState(true);
  const inputRef = useRef<HTMLInputElement>(null);
  const imageRef = useRef<HTMLImageElement>(null);
  const objectUrl = useRef('');
  const engineReady = useRef(false);
  const scanId = useRef(0);
  const copiedLineTimer = useRef(0);

  useEffect(() => {
    document.title = '文字识别 · Daily Tools';
  }, []);

  useEffect(() => {
    let alive = true;
    // 等页面首帧进入空闲期后再加载 OCR SDK，避免解析大包阻塞路由切换。
    let timer = 0;
    const idleId = window.requestIdleCallback(() => {
      timer = window.setTimeout(() => {
        prepareOcr()
          .then(() => {
            if (!alive) return;
            engineReady.current = true;
            setStatus('ready');
            setMessage('识别引擎已就绪，选择图片开始识别');
          })
          .catch((error) => {
            if (!alive) return;
            console.error(error);
            setStatus('error');
            setMessage('模型加载失败，请检查网络');
            setError('模型加载失败，请检查网络后刷新页面重试');
          });
      }, 0);
    }, { timeout: 500 });
    return () => {
      alive = false;
      window.cancelIdleCallback(idleId);
      window.clearTimeout(timer);
    };
  }, []);

  useEffect(
    () => () => {
      if (objectUrl.current) URL.revokeObjectURL(objectUrl.current);
      window.clearTimeout(copiedLineTimer.current);
    },
    [],
  );

  async function runOcr(url: string): Promise<void> {
    const currentScan = ++scanId.current;
    setError('');
    setStatus('scanning');
    setLines([]);
    setPoints([]);
    setActiveLine(-1);
    setCopiedLine(-1);
    setMessage('正在检测文字区域与识别内容');
    try {
      const image = new Image();
      image.crossOrigin = 'anonymous';
      image.src = url;
      await image.decode();
      const startedAt = performance.now();
      const result = await scanImage(image);
      if (currentScan !== scanId.current) return;
      const elapsed = ((performance.now() - startedAt) / 1000).toFixed(1);
      setLines(result.text);
      setPoints(result.points);
      setStatus('done');
      const rotated = result.rotation ? ' · 已自动摆正' : '';
      setMessage(
        result.text.length
          ? `找到 ${result.text.length} 行文字${rotated} · 用时 ${elapsed} 秒`
          : `没有发现可识别文字${rotated} · 用时 ${elapsed} 秒`,
      );
    } catch (error) {
      if (currentScan !== scanId.current) return;
      console.error(error);
      setStatus(engineReady.current ? 'ready' : 'error');
      setMessage('识别未完成，请换一张更清晰的图片重试');
      setError('识别未完成，请换一张更清晰的图片重试');
    }
  }

  function useFile(file: File | undefined): void {
    if (!file) return;
    if (!engineReady.current) {
      setMessage('模型仍在加载，请稍候');
      return;
    }
    if (!file.type.startsWith('image/')) {
      setError('请选择图片文件');
      return;
    }
    if (objectUrl.current) URL.revokeObjectURL(objectUrl.current);
    const url = URL.createObjectURL(file);
    objectUrl.current = url;
    setImageUrl(url);
    setFileName(file.name);
    setImageSize(null);
    runOcr(url);
  }

  async function copyResult(): Promise<void> {
    if (!lines.length) return;
    try {
      await navigator.clipboard.writeText(resultText);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      setError('浏览器未允许复制，请手动选择文本');
    }
  }

  async function copyLine(line: string, index: number): Promise<void> {
    try {
      await navigator.clipboard.writeText(line);
      setCopiedLine(index);
      window.clearTimeout(copiedLineTimer.current);
      copiedLineTimer.current = window.setTimeout(() => setCopiedLine(-1), 1600);
    } catch {
      setError('浏览器未允许复制，请手动选择文本');
    }
  }

  function downloadResult(): void {
    if (!lines.length) return;
    const blob = new Blob([resultText], {
      type: 'text/plain;charset=utf-8',
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${fileName.replace(/\.[^.]+$/, '') || 'ocr'}-文字.txt`;
    link.click();
    URL.revokeObjectURL(url);
  }

  const isBusy = status === 'loading' || status === 'scanning';
  const resultText = lines.join('\n');
  const resultHeading = lines.length ? (
    <>
      {lines.length} <span>行</span>
    </>
  ) : status === 'loading' ? (
    '准备中'
  ) : status === 'scanning' ? (
    '识别中'
  ) : status === 'done' ? (
    '无文字'
  ) : (
    '等待图片'
  );

  return (
    <main className="app-shell">
      <header className="topbar">
        <Link
          className="brand"
          to="/"
          aria-label="Daily Tools 首页"
        >
          <span className="brand-mark">
            <ScanLine size={19} strokeWidth={1.9} />
          </span>
          <span>Daily Tools</span>
          <span className="brand-tag">LOCAL OCR</span>
        </Link>
        <Link className={styles.backLink} to="/" aria-label="返回全部工具">
          <ArrowLeft size={14} />
          <span>全部工具</span>
        </Link>
        <div className={styles.engineStatus} data-state={status}>
          <span className={styles.statusDot} />
          <span>
            {status === 'loading'
              ? '模型加载中'
              : status === 'error'
                ? '引擎异常'
                : status === 'scanning'
                  ? '正在识别'
                : '浏览器识别'}
          </span>
        </div>
      </header>

      <section className={styles.intro}>
        <div>
          <p className="eyebrow">
            <span>01</span> 浏览器即工作台
          </p>
          <h1>
            图片留在手里，
            <br />
            <em>文字</em>现在出来。
          </h1>
        </div>
        <p className={styles.introCopy}>
          PaddleOCR 模型首次使用从 CDN 加载，图片仅在浏览器内识别，不进行上传。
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
            useFile(event.dataTransfer.files[0]);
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
                  {imageUrl ? '原图 · 仅本机处理' : 'JPG · PNG · WEBP · 仅本机处理'}
                </small>
              </span>
            </div>
            <div className={styles.panelActions}>
              <button
                type="button"
                className={classNames(styles.iconButton, showOverlay && styles.isActive)}
                onClick={() => setShowOverlay((value) => !value)}
                disabled={!imageUrl}
                aria-label={showOverlay ? '隐藏文字框' : '显示文字框'}
                title={showOverlay ? '隐藏文字框' : '显示文字框'}
              >
                <Layers3 size={17} />
              </button>
              <button
                type="button"
                className={styles.iconButton}
                onClick={() => imageRef.current?.requestFullscreen?.()}
                disabled={!imageUrl}
                aria-label="全屏查看"
                title="全屏查看"
              >
                <Maximize2 size={17} />
              </button>
            </div>
          </div>

          <div className={styles.canvasStage}>
            {imageUrl ? (
              <div className={styles.imageFrame}>
                <img
                  ref={imageRef}
                  src={imageUrl}
                  alt="待识别图片"
                  onLoad={(event) =>
                    setImageSize({
                      width: event.currentTarget.naturalWidth,
                      height: event.currentTarget.naturalHeight,
                    })
                  }
                />
                {showOverlay && imageSize && (
                  <svg
                    className={styles.boxLayer}
                    viewBox={`0 0 ${imageSize.width} ${imageSize.height}`}
                    preserveAspectRatio="none"
                    role="group"
                    aria-label="图片文字区域"
                  >
                    {points.map((box, index) => (
                      <polygon
                        key={`${box[0][0]}-${box[0][1]}-${index}`}
                        className={classNames(
                          styles.textBox,
                          activeLine === index && styles.isActive,
                          copiedLine === index && styles.isCopied,
                        )}
                        points={box.map(([x, y]) => `${x},${y}`).join(' ')}
                        role="button"
                        tabIndex={0}
                        aria-label={`复制第 ${index + 1} 行：${lines[index]}`}
                        onClick={() => copyLine(lines[index], index)}
                        onKeyDown={(event) => {
                          if (event.key !== 'Enter' && event.key !== ' ') return;
                          event.preventDefault();
                          copyLine(lines[index], index);
                        }}
                        onMouseEnter={() => setActiveLine(index)}
                        onMouseLeave={() => setActiveLine(-1)}
                        onFocus={() => setActiveLine(index)}
                        onBlur={() => setActiveLine(-1)}
                      >
                        <title>{`复制：${lines[index]}`}</title>
                      </polygon>
                    ))}
                  </svg>
                )}
              </div>
            ) : (
              <button
                type="button"
                className={styles.uploadPlaceholder}
                disabled={status === 'loading' || status === 'error'}
                onClick={() => inputRef.current?.click()}
              >
                <span className={styles.uploadPlaceholderIcon}>
                  <ImagePlus size={24} />
                </span>
                <strong>{status === 'error' ? '识别引擎加载失败' : '选择一张图片开始'}</strong>
                <small>
                  {status === 'error' ? '刷新页面后重试' : '点击选择，或将图片拖到这里'}
                </small>
              </button>
            )}
            {isBusy && (
              <div className={styles.scanState} role="status" aria-live="polite">
                <div className={styles.scanMessage}>
                  <LoaderCircle className={styles.spin} size={19} />
                  <span>
                    <b>{status === 'loading' ? '正在加载 OCR 模型' : '正在扫描文字'}</b>
                    <small>
                      {status === 'loading'
                        ? message
                        : '正在检测文字区域与识别内容'}
                    </small>
                  </span>
                </div>
              </div>
            )}
            {dragging && (
              <div className={styles.dropState}>
                <Upload size={28} />
                <span>松开即可识别</span>
              </div>
            )}
            {!isBusy && status === 'done' && (
              <button
                type="button"
                className={styles.rescanButton}
                onClick={() => runOcr(imageUrl)}
              >
                <RotateCcw size={15} />
                重新识别
              </button>
            )}
          </div>

          <div className={styles.panelFoot}>
            <p>
              <span className={classNames(styles.statusDot, styles[status])} />
              {message}
            </p>
          </div>
        </div>

        <aside className={styles.resultPanel}>
          <div className={styles.resultHead}>
            <div>
              <p className="section-label">识别结果</p>
              <h2>{resultHeading}</h2>
            </div>
            <div className={styles.resultActions}>
              <button
                type="button"
                className={styles.smallButton}
                disabled={!resultText}
                onClick={copyResult}
                title="复制全部文字"
              >
                {copied ? <Check size={15} /> : <Copy size={15} />}
                {copied ? '已复制' : '复制'}
              </button>
              <button
                type="button"
                className={classNames(styles.iconButton, styles.bordered)}
                disabled={!resultText}
                onClick={downloadResult}
                aria-label="导出 TXT"
                title="导出 TXT"
              >
                <ArrowDownToLine size={16} />
              </button>
            </div>
          </div>

          <div className={styles.lineList} aria-live="polite">
            {lines.length ? (
              lines.map((line, index) => (
                <button
                  type="button"
                  className={classNames(
                    styles.lineItem,
                    activeLine === index && styles.isActive,
                  )}
                  key={`${line}-${index}`}
                  onMouseEnter={() => setActiveLine(index)}
                  onMouseLeave={() => setActiveLine(-1)}
                  onFocus={() => setActiveLine(index)}
                  onBlur={() => setActiveLine(-1)}
                  onClick={() => copyLine(line, index)}
                >
                  <span className={styles.lineIndex}>{String(index + 1).padStart(2, '0')}</span>
                  <span>{line}</span>
                  {copiedLine === index ? (
                    <Check
                      className={classNames(styles.lineCopy, styles.isCopied)}
                      size={14}
                    />
                  ) : (
                    <Copy className={styles.lineCopy} size={14} />
                  )}
                </button>
              ))
            ) : (
              <div className={styles.emptyResult}>
                <div className={styles.emptyArt}>
                  <span>文</span>
                  <ScanLine size={26} strokeWidth={1.4} />
                </div>
                <h3>
                  {status === 'loading'
                    ? '正在加载识别模型'
                    : status === 'scanning'
                      ? '文字正在显影'
                      : status === 'done'
                        ? '没有发现文字'
                        : status === 'error'
                          ? '识别引擎加载失败'
                          : '选择图片开始识别'}
                </h3>
                <p>
                  {status === 'loading'
                    ? '首次使用需从 CDN 加载约 31 MB 模型，加载完成后可直接识别。'
                    : status === 'scanning'
                      ? '正在分析图片中的文字区域，请稍候。'
                      : status === 'done'
                        ? '可以换一张文字更清晰的图片重试。'
                        : status === 'error'
                          ? '请检查网络后刷新页面重试。'
                          : '选择照片，或直接将图片拖到左侧。'}
                </p>
              </div>
            )}
          </div>

          {lines.length > 0 && (
            <textarea
              className={styles.plainText}
              value={resultText}
              aria-label="可编辑识别文本"
              onChange={(event) => setLines(event.target.value.split('\n'))}
            />
          )}

          <div className={styles.resultFoot}>
            <span>
              <Clipboard size={14} />
              点击图片红框或单行即可复制
            </span>
            <span>WEBGPU · WASM</span>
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
            onChange={(event) => useFile(event.target.files?.[0])}
          />
          <button
            type="button"
            className={styles.primaryButton}
            disabled={status === 'loading'}
            onClick={() => inputRef.current?.click()}
          >
            <Upload size={18} />
            选择图片
          </button>
          <button
            type="button"
            className={styles.cameraButton}
            disabled={status === 'loading'}
            onClick={() => {
              const input = document.createElement('input');
              input.type = 'file';
              input.accept = 'image/*';
              input.capture = 'environment';
              input.onchange = () => useFile(input.files?.[0]);
              input.click();
            }}
          >
            拍照识别
          </button>
        </div>
        <p>
          <Sparkles size={15} />
          PaddleOCR · PP-OCRv6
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

export default OcrPage;
