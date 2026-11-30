import { useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  Check,
  ExternalLink,
  Eye,
  EyeOff,
  FileImage,
  FolderOpen,
  GitBranch,
  History,
  ImagePlus,
  Images,
  KeyRound,
  LoaderCircle,
  Settings2,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { Link } from 'react-router-dom';
import {
  MAX_IMAGE_SIZE,
  normalizeFolder,
  uploadImage,
  validateGithubConfig,
} from './github';
import type { GithubImageConfig, UploadedImage } from './github';
import {
  deleteUploadRecord,
  listUploadRecords,
  saveUploadRecord,
} from './history';
import type { UploadRecord } from './history';
import styles from './index.module.less';

type LinkMode = 'cdn' | 'raw' | 'markdown';
type UploadStatus = 'pending' | 'uploading' | 'done' | 'error';

type QueueItem = {
  id: string;
  file: File;
  previewUrl: string;
  status: UploadStatus;
  result?: UploadedImage;
  error?: string;
};

const SETTINGS_KEY = 'daily-tools:github-image-host';
const TOKEN_KEY = 'daily-tools:github-image-token';
const LINK_MODES: Array<{ value: LinkMode; label: string }> = [
  { value: 'cdn', label: 'CDN' },
  { value: 'raw', label: 'Raw' },
  { value: 'markdown', label: 'Markdown' },
];

function classNames(...names: Array<string | false | undefined>): string {
  return names.filter(Boolean).join(' ');
}

function imageMarkdown(fileName: string, url: string): string {
  return `![${fileName.replace(/[[\]]/g, '')}](${url})`;
}

function formatRecordTime(timestamp: number): string {
  return new Intl.DateTimeFormat('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).format(timestamp);
}

function readSettings(): GithubImageConfig {
  const fallback: GithubImageConfig = {
    owner: '',
    repo: '',
    branch: 'main',
    folder: 'images',
  };
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) return fallback;
    const value = JSON.parse(raw) as Partial<GithubImageConfig>;
    return {
      owner: typeof value.owner === 'string' ? value.owner : '',
      repo: typeof value.repo === 'string' ? value.repo : '',
      branch: typeof value.branch === 'string' ? value.branch : 'main',
      folder: typeof value.folder === 'string' ? value.folder : 'images',
    };
  } catch {
    return fallback;
  }
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function statusLabel(status: UploadStatus): string {
  if (status === 'uploading') return '上传中';
  if (status === 'done') return '已上传';
  if (status === 'error') return '上传失败';
  return '待上传';
}

function GithubImageHostPage() {
  const [config, setConfig] = useState<GithubImageConfig>(readSettings);
  const [token, setToken] = useState(() => {
    try {
      return sessionStorage.getItem(TOKEN_KEY) || '';
    } catch {
      return '';
    }
  });
  const [tokenVisible, setTokenVisible] = useState(false);
  const [items, setItems] = useState<QueueItem[]>([]);
  const [dragging, setDragging] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState({ done: 0, total: 0 });
  const [linkMode, setLinkMode] = useState<LinkMode>('cdn');
  const [copied, setCopied] = useState('');
  const [history, setHistory] = useState<UploadRecord[]>([]);
  const [historyLoading, setHistoryLoading] = useState(true);
  const [deleteTarget, setDeleteTarget] = useState<UploadRecord | null>(null);
  const [deletingRecord, setDeletingRecord] = useState(false);
  const [error, setError] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);
  const itemsRef = useRef<QueueItem[]>([]);
  const copiedTimer = useRef(0);

  useEffect(() => {
    document.title = 'GitHub 图床 · Daily Tools';
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(config));
    } catch {
      // 浏览器禁用存储时，配置仍可在当前页面使用。
    }
  }, [config]);

  useEffect(() => {
    try {
      if (token) sessionStorage.setItem(TOKEN_KEY, token);
      else sessionStorage.removeItem(TOKEN_KEY);
    } catch {
      // 浏览器禁用存储时，Token 仅保留在当前页面状态中。
    }
  }, [token]);

  useEffect(() => {
    itemsRef.current = items;
  }, [items]);

  useEffect(() => {
    let active = true;
    listUploadRecords()
      .then((records) => {
        if (active) setHistory(records);
      })
      .catch(() => {
        if (active) setError('上传记录读取失败');
      })
      .finally(() => {
        if (active) setHistoryLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (!deleteTarget) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !deletingRecord) setDeleteTarget(null);
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [deleteTarget, deletingRecord]);

  useEffect(
    () => () => {
      itemsRef.current.forEach((item) => URL.revokeObjectURL(item.previewUrl));
      window.clearTimeout(copiedTimer.current);
    },
    [],
  );

  function updateConfig(key: keyof GithubImageConfig, value: string): void {
    setConfig((current) => ({ ...current, [key]: value }));
  }

  function addFiles(files: FileList | File[]): void {
    if (uploading) return;
    const next: QueueItem[] = [];
    const rejected: string[] = [];

    Array.from(files).forEach((file) => {
      if (!file.type.startsWith('image/')) {
        rejected.push(`${file.name} 不是图片`);
        return;
      }
      if (!file.size) {
        rejected.push(`${file.name} 内容为空`);
        return;
      }
      if (file.size > MAX_IMAGE_SIZE) {
        rejected.push(`${file.name} 超过 100 MB`);
        return;
      }
      next.push({
        id: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
        file,
        previewUrl: URL.createObjectURL(file),
        status: 'pending',
      });
    });

    if (next.length) setItems((current) => [...current, ...next]);
    setError(rejected.join('；'));
  }

  function removeItem(id: string): void {
    if (uploading) return;
    const item = items.find((candidate) => candidate.id === id);
    if (item) URL.revokeObjectURL(item.previewUrl);
    setItems((current) => current.filter((candidate) => candidate.id !== id));
  }

  function clearQueue(): void {
    if (uploading) return;
    items.forEach((item) => URL.revokeObjectURL(item.previewUrl));
    setItems([]);
    setUploadProgress({ done: 0, total: 0 });
  }

  async function copyLink(value: string, key: string): Promise<void> {
    if (!value) return;
    try {
      await navigator.clipboard.writeText(value);
      setCopied(key);
      window.clearTimeout(copiedTimer.current);
      copiedTimer.current = window.setTimeout(() => setCopied(''), 1600);
    } catch {
      setError('浏览器未允许复制，请手动选择链接');
    }
  }

  async function uploadPending(): Promise<void> {
    if (uploading) return;
    const pending = items.filter(
      (item) => item.status === 'pending' || item.status === 'error',
    );
    if (!pending.length) return;

    const validation = validateGithubConfig(config, token);
    if (validation) {
      setError(validation);
      return;
    }

    const destination = {
      ...config,
      owner: config.owner.trim(),
      repo: config.repo.trim(),
      branch: config.branch.trim(),
      folder: normalizeFolder(config.folder),
    };
    setError('');
    setUploading(true);
    setUploadProgress({ done: 0, total: pending.length });

    for (let index = 0; index < pending.length; index += 1) {
      const item = pending[index];
      setItems((current) =>
        current.map((candidate) =>
          candidate.id === item.id
            ? { ...candidate, status: 'uploading', error: undefined }
            : candidate,
        ),
      );
      try {
        const result = await uploadImage(item.file, destination, token);
        setItems((current) =>
          current.map((candidate) =>
            candidate.id === item.id
              ? { ...candidate, status: 'done', result, error: undefined }
              : candidate,
          ),
        );
        const record: UploadRecord = {
          ...result,
          id: `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`,
          owner: destination.owner,
          repo: destination.repo,
          branch: destination.branch,
          fileName: item.file.name,
          fileSize: item.file.size,
          createdAt: Date.now(),
        };
        try {
          await saveUploadRecord(record);
          setHistory((current) => [
            record,
            ...current.filter((candidate) => candidate.id !== record.id),
          ]);
        } catch {
          setError('图片已上传，但上传记录保存失败');
        }
      } catch (cause) {
        const message =
          cause instanceof Error ? cause.message : '上传失败，请稍后重试';
        setItems((current) =>
          current.map((candidate) =>
            candidate.id === item.id
              ? { ...candidate, status: 'error', error: message }
              : candidate,
          ),
        );
      }
      setUploadProgress({ done: index + 1, total: pending.length });
    }
    setUploading(false);
  }

  function itemLink(item: QueueItem): string {
    if (!item.result) return '';
    if (linkMode === 'raw') return item.result.rawUrl;
    if (linkMode === 'markdown') return imageMarkdown(item.file.name, item.result.cdnUrl);
    return item.result.cdnUrl;
  }

  async function removeRecord(): Promise<void> {
    if (!deleteTarget || deletingRecord) return;
    setDeletingRecord(true);
    try {
      await deleteUploadRecord(deleteTarget.id);
      setHistory((current) =>
        current.filter((record) => record.id !== deleteTarget.id),
      );
      setDeleteTarget(null);
    } catch {
      setError('上传记录删除失败');
    } finally {
      setDeletingRecord(false);
    }
  }

  const doneCount = items.filter((item) => item.status === 'done').length;
  const failedCount = items.filter((item) => item.status === 'error').length;
  const remainingCount = items.filter(
    (item) => item.status === 'pending' || item.status === 'error',
  ).length;
  const configurationError = validateGithubConfig(config, token);
  const statusState = uploading
    ? 'working'
    : failedCount
      ? 'error'
      : doneCount && !remainingCount
        ? 'done'
        : configurationError
          ? 'idle'
          : 'ready';
  const statusText = uploading
    ? `上传中 ${Math.min(uploadProgress.done + 1, uploadProgress.total)}/${uploadProgress.total}`
    : failedCount
      ? `${failedCount} 张上传失败`
      : doneCount && !remainingCount
        ? `${doneCount} 张已上传`
        : items.length
          ? `${remainingCount} 张待上传`
          : configurationError
            ? '等待配置'
            : '配置已就绪';

  return (
    <main className="app-shell">
      <header className="topbar">
        <Link className="brand" to="/" aria-label="Daily Tools 首页">
          <span className="brand-mark">
            <Images size={19} strokeWidth={1.9} />
          </span>
          <span>Daily Tools</span>
          <span className="brand-tag">GITHUB IMAGE HOST</span>
        </Link>
        <Link className={styles.backLink} to="/" aria-label="返回全部工具">
          <ArrowLeft size={14} />
          <span>全部工具</span>
        </Link>
        <div
          className={styles.engineStatus}
          data-state={statusState}
          role="status"
          aria-live="polite"
        >
          {uploading ? (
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
            <span>03</span> GitHub 图床
          </p>
          <h1>
            图片放进仓库，
            <br />
            <em>链接</em>马上可用。
          </h1>
        </div>
        <p className={styles.introCopy}>
          图片通过 GitHub Contents API 写入公开仓库，可生成 Raw、jsDelivr
          和 Markdown 链接。Token 仅保存在当前标签页。
        </p>
      </section>

      <section className={styles.workspace}>
        <div className={styles.uploadPanel}>
          <div className={styles.panelHead}>
            <div className={styles.fileMeta}>
              <span className={styles.fileIcon}>
                <ImagePlus size={17} />
              </span>
              <span>
                <b>上传队列</b>
                <small>
                  {items.length
                    ? `${items.length} 张图片 · ${doneCount} 张已完成`
                    : 'JPG · PNG · WEBP · GIF · SVG'}
                </small>
              </span>
            </div>
            <button
              type="button"
              className={styles.iconButton}
              onClick={clearQueue}
              disabled={!items.length || uploading}
              aria-label="清空上传队列"
              title="清空上传队列"
            >
              <Trash2 size={17} />
            </button>
          </div>

          <div className={styles.panelBody}>
            <button
              type="button"
              className={classNames(styles.dropZone, dragging && styles.isDragging)}
              onClick={() => inputRef.current?.click()}
              onDragEnter={(event) => {
                event.preventDefault();
                if (!uploading) setDragging(true);
              }}
              onDragOver={(event) => {
                event.preventDefault();
                if (!uploading) setDragging(true);
              }}
              onDragLeave={() => setDragging(false)}
              onDrop={(event) => {
                event.preventDefault();
                setDragging(false);
                addFiles(event.dataTransfer.files);
              }}
              disabled={uploading}
            >
              <span className={styles.dropIcon}>
                <Upload size={23} />
              </span>
              <strong>{dragging ? '松开即可加入队列' : '拖入图片，或点击选择'}</strong>
              <small>支持多选 · 单张不超过 100 MB</small>
            </button>

            <input
              ref={inputRef}
              type="file"
              accept="image/*"
              multiple
              hidden
              onChange={(event) => {
                if (event.target.files) addFiles(event.target.files);
                event.target.value = '';
              }}
            />

            {doneCount > 0 && (
              <div className={styles.queueTools}>
                <span>链接格式</span>
                <div className={styles.linkSwitch} aria-label="链接格式">
                  {LINK_MODES.map((mode) => (
                    <button
                      type="button"
                      key={mode.value}
                      className={classNames(linkMode === mode.value && styles.isActive)}
                      aria-pressed={linkMode === mode.value}
                      onClick={() => setLinkMode(mode.value)}
                    >
                      {mode.label}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {items.length > 0 && (
              <div className={styles.queueList} aria-live="polite">
                {items.map((item) => {
                  const link = itemLink(item);
                  const targetUrl =
                    linkMode === 'raw' ? item.result?.rawUrl : item.result?.cdnUrl;
                  const copyKey = `${item.id}:${linkMode}`;
                  return (
                    <article className={styles.uploadItem} key={item.id}>
                      <span className={styles.thumb}>
                        <img src={item.previewUrl} alt="" />
                      </span>
                      <div className={styles.itemBody}>
                        <div className={styles.itemTop}>
                          <div className={styles.itemName}>
                            {targetUrl ? (
                              <a
                                href={targetUrl}
                                target="_blank"
                                rel="noreferrer"
                                title="打开图片"
                              >
                                {item.file.name}
                              </a>
                            ) : (
                              <b title={item.file.name}>{item.file.name}</b>
                            )}
                            <small>
                              {formatSize(item.file.size)} · {statusLabel(item.status)}
                            </small>
                          </div>
                          <div className={styles.itemActions}>
                            <span
                              className={styles.statusBadge}
                              data-status={item.status}
                            >
                              {item.status === 'uploading' && (
                                <LoaderCircle className={styles.spin} size={12} />
                              )}
                              {statusLabel(item.status)}
                            </span>
                            <button
                              type="button"
                              className={styles.iconButton}
                              onClick={() => removeItem(item.id)}
                              disabled={uploading}
                              aria-label={`移除 ${item.file.name}`}
                              title="移除图片"
                            >
                              <X size={15} />
                            </button>
                          </div>
                        </div>

                        {item.error && <p className={styles.itemError}>{item.error}</p>}
                        {item.result && (
                          <div className={styles.linkRow}>
                            <button
                              type="button"
                              className={classNames(
                                styles.copyLink,
                                copied === copyKey && styles.isCopied,
                              )}
                              aria-label={`${item.file.name} ${linkMode} 链接，点击复制`}
                              title="点击复制链接"
                              onClick={() => void copyLink(link, copyKey)}
                            >
                              <span>{link}</span>
                            </button>
                          </div>
                        )}
                      </div>
                    </article>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        <aside className={styles.configPanel}>
          <div className={styles.sideHead}>
            <div>
              <p className="section-label">DESTINATION</p>
              <h2>仓库配置</h2>
            </div>
            <Settings2 size={19} strokeWidth={1.7} />
          </div>

          <form
            className={styles.configForm}
            onSubmit={(event) => {
              event.preventDefault();
              void uploadPending();
            }}
          >
            <div className={styles.sideBody}>
              <div className={styles.fieldRow}>
                <label className={styles.field}>
                  <span>仓库所有者</span>
                  <input
                    type="text"
                    value={config.owner}
                    onChange={(event) => updateConfig('owner', event.target.value)}
                    placeholder="octocat"
                    autoComplete="off"
                    spellCheck={false}
                    disabled={uploading}
                  />
                </label>
                <label className={styles.field}>
                  <span>仓库名称</span>
                  <input
                    type="text"
                    value={config.repo}
                    onChange={(event) => updateConfig('repo', event.target.value)}
                    placeholder="images"
                    autoComplete="off"
                    spellCheck={false}
                    disabled={uploading}
                  />
                </label>
              </div>

              <div className={styles.fieldRow}>
                <label className={styles.field}>
                  <span>
                    <GitBranch size={13} />
                    分支
                  </span>
                  <input
                    type="text"
                    value={config.branch}
                    onChange={(event) => updateConfig('branch', event.target.value)}
                    placeholder="main"
                    autoComplete="off"
                    spellCheck={false}
                    disabled={uploading}
                  />
                </label>
                <label className={styles.field}>
                  <span>
                    <FolderOpen size={13} />
                    上传目录
                  </span>
                  <input
                    type="text"
                    value={config.folder}
                    onChange={(event) => updateConfig('folder', event.target.value)}
                    placeholder="images"
                    autoComplete="off"
                    spellCheck={false}
                    disabled={uploading}
                  />
                </label>
              </div>

              <div className={styles.field}>
                <span className={styles.fieldLabel}>
                  <span>
                    <KeyRound size={13} />
                    Fine-grained Token
                  </span>
                  <a
                    href="https://github.com/settings/personal-access-tokens/new"
                    target="_blank"
                    rel="noreferrer"
                  >
                    创建 Token
                    <ExternalLink size={11} />
                  </a>
                </span>
                <span className={styles.passwordField}>
                  <input
                    type={tokenVisible ? 'text' : 'password'}
                    value={token}
                    onChange={(event) => setToken(event.target.value)}
                    placeholder="github_pat_..."
                    autoComplete="off"
                    spellCheck={false}
                    disabled={uploading}
                  />
                  <button
                    type="button"
                    onClick={() => setTokenVisible((value) => !value)}
                    disabled={uploading}
                    aria-label={tokenVisible ? '隐藏 Token' : '显示 Token'}
                    title={tokenVisible ? '隐藏 Token' : '显示 Token'}
                  >
                    {tokenVisible ? <EyeOff size={16} /> : <Eye size={16} />}
                  </button>
                </span>
                <small className={styles.tokenNote}>
                  Token 只存入当前标签页，关闭页面后清除。仅需目标仓库的 Contents
                  读写权限。
                </small>
              </div>

              <div className={styles.uploadSummary}>
                <span>
                  <b>{remainingCount}</b>
                  <small>待上传</small>
                </span>
                <span>
                  <b>{doneCount}</b>
                  <small>已完成</small>
                </span>
                <span>
                  <b>{failedCount}</b>
                  <small>失败</small>
                </span>
              </div>
            </div>

            <div className={styles.sideFoot}>
              <button
                type="submit"
                className={styles.primaryButton}
                disabled={!remainingCount || uploading}
              >
                {uploading ? (
                  <LoaderCircle className={styles.spin} size={17} />
                ) : doneCount && remainingCount ? (
                  <Upload size={17} />
                ) : (
                  <Images size={17} />
                )}
                {uploading
                  ? `正在上传 ${uploadProgress.done}/${uploadProgress.total}`
                  : remainingCount
                    ? `上传 ${remainingCount} 张图片`
                    : doneCount
                      ? '全部上传完成'
                      : '请先选择图片'}
              </button>
            </div>
          </form>
        </aside>
      </section>

      <section
        className={styles.historyPanel}
        aria-labelledby="upload-history-title"
      >
        <div className={styles.historyHead}>
          <div className={styles.historyTitle}>
            <span className={styles.historyIcon}>
              <History size={17} />
            </span>
            <div>
              <h2 id="upload-history-title">上传记录</h2>
              <p className={styles.historyHint}>
                备注：点击文件名打开图片，点击地址复制链接
              </p>
            </div>
          </div>
        </div>

        {historyLoading ? (
          <div className={styles.historyEmpty}>
            <LoaderCircle className={styles.spin} size={17} />
            <span>正在读取上传记录</span>
          </div>
        ) : history.length ? (
          <div className={styles.historyList} aria-live="polite">
            {history.map((record) => {
              const copyKey = `history:${record.id}`;
              return (
                <article className={styles.historyItem} key={record.id}>
                  <span className={styles.historyThumb}>
                    <img
                      src={record.cdnUrl}
                      alt={`${record.fileName} 预览`}
                      loading="lazy"
                      onError={(event) => {
                        const image = event.currentTarget;
                        if (image.dataset.fallback !== 'raw') {
                          image.dataset.fallback = 'raw';
                          image.src = record.rawUrl;
                        } else {
                          image.style.visibility = 'hidden';
                        }
                      }}
                    />
                  </span>
                  <div className={styles.historyMeta}>
                    <a
                      className={styles.historyName}
                      href={record.cdnUrl}
                      target="_blank"
                      rel="noreferrer"
                      title="打开图片"
                    >
                      {record.fileName}
                    </a>
                    <small>
                      {formatSize(record.fileSize)} · {formatRecordTime(record.createdAt)}
                    </small>
                  </div>
                  <div className={styles.linkRow}>
                    <button
                      type="button"
                      className={classNames(
                        styles.copyLink,
                        copied === copyKey && styles.isCopied,
                      )}
                      aria-label={`${record.fileName} CDN 历史链接，点击复制`}
                      title="点击复制 CDN 地址"
                      onClick={() => void copyLink(record.cdnUrl, copyKey)}
                    >
                      <span>{record.cdnUrl}</span>
                    </button>
                    <button
                      type="button"
                      className={styles.iconButton}
                      onClick={() => setDeleteTarget(record)}
                      aria-label={`删除 ${record.fileName} 的上传记录`}
                      title="删除记录"
                    >
                      <X size={15} />
                    </button>
                  </div>
                </article>
              );
            })}
          </div>
        ) : (
          <div className={styles.historyEmpty}>
            <History size={20} />
            <span>上传成功后，CDN 链接会保存在本机</span>
          </div>
        )}
      </section>

      <footer className={styles.bottomBar}>
        <p>
          <FileImage size={15} />
          GITHUB CONTENTS API
        </p>
        <p>公开仓库 · 单张 ≤ 100 MB · TOKEN 仅当前标签页</p>
      </footer>

      {deleteTarget && (
        <div
          className={styles.modalBackdrop}
          onMouseDown={(event) => {
            if (event.target === event.currentTarget && !deletingRecord) {
              setDeleteTarget(null);
            }
          }}
        >
          <section
            className={styles.confirmModal}
            role="dialog"
            aria-modal="true"
            aria-labelledby="delete-record-title"
            aria-describedby="delete-record-description"
          >
            <div className={styles.modalBody}>
              <h2 id="delete-record-title">删除这条上传记录？</h2>
              <p id="delete-record-description">
                只会移除本机保存的 CDN 链接，不会删除 GitHub 仓库中的图片。
              </p>
              <div className={styles.modalFile}>
                <FileImage size={15} />
                <span title={deleteTarget.fileName}>{deleteTarget.fileName}</span>
                <small>仅本地</small>
              </div>
            </div>
            <div className={styles.modalActions}>
              <button
                type="button"
                className={styles.cancelButton}
                onClick={() => setDeleteTarget(null)}
                disabled={deletingRecord}
                autoFocus
              >
                取消
              </button>
              <button
                type="button"
                className={styles.dangerButton}
                onClick={() => void removeRecord()}
                disabled={deletingRecord}
              >
                {deletingRecord && (
                  <LoaderCircle className={styles.spin} size={16} />
                )}
                {deletingRecord ? '正在删除' : '删除记录'}
              </button>
            </div>
          </section>
        </div>
      )}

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

      {copied && (
        <div className={styles.successToast} role="status" aria-live="polite">
          <Check size={16} />
          链接已复制
        </div>
      )}
    </main>
  );
}

export default GithubImageHostPage;
