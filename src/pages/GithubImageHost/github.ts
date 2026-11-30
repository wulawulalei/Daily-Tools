export const MAX_IMAGE_SIZE = 100 * 1024 * 1024;

export type GithubImageConfig = {
  owner: string;
  repo: string;
  branch: string;
  folder: string;
};

export type UploadedImage = {
  path: string;
  rawUrl: string;
  cdnUrl: string;
  htmlUrl: string;
  sha: string;
};

type GithubContentResponse = {
  content?: {
    path?: string;
    html_url?: string;
    sha?: string;
  } | null;
};

const MIME_EXTENSIONS: Record<string, string> = {
  'image/avif': 'avif',
  'image/gif': 'gif',
  'image/heic': 'heic',
  'image/heif': 'heif',
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/svg+xml': 'svg',
  'image/webp': 'webp',
};

function encodePath(path: string): string {
  return path.split('/').map(encodeURIComponent).join('/');
}

function safeFileParts(file: File): { stem: string; extension: string } {
  const lastDot = file.name.lastIndexOf('.');
  const rawStem = lastDot > 0 ? file.name.slice(0, lastDot) : file.name;
  const rawExtension =
    lastDot > 0 ? file.name.slice(lastDot + 1) : MIME_EXTENSIONS[file.type] || 'jpg';
  const stem =
    rawStem
      .normalize('NFKC')
      .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '-')
      .replace(/\s+/g, '-')
      .replace(/-+/g, '-')
      .replace(/^[.-]+|[.-]+$/g, '')
      .slice(0, 80) || 'image';
  const extension =
    rawExtension.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 10) || 'jpg';
  return { stem, extension };
}

function imagePath(file: File, folder: string): string {
  const now = new Date();
  const date = [
    now.getFullYear(),
    String(now.getMonth() + 1).padStart(2, '0'),
    String(now.getDate()).padStart(2, '0'),
  ].join('-');
  const { stem, extension } = safeFileParts(file);
  const unique = `${now.getTime().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  return [folder, date, `${unique}-${stem}.${extension}`].filter(Boolean).join('/');
}

function readBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('图片读取失败'));
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      const comma = result.indexOf(',');
      if (comma < 0) {
        reject(new Error('图片读取失败'));
        return;
      }
      resolve(result.slice(comma + 1));
    };
    reader.readAsDataURL(file);
  });
}

async function githubError(response: Response): Promise<Error> {
  let detail = '';
  try {
    const body = (await response.json()) as { message?: unknown };
    if (typeof body.message === 'string') detail = `：${body.message}`;
  } catch {
    detail = '';
  }

  if (response.status === 401) return new Error('Token 无效或已过期');
  if (response.status === 403) return new Error('Token 没有仓库内容写入权限');
  if (response.status === 404) return new Error('仓库不存在，或 Token 无权访问');
  if (response.status === 422) return new Error('分支不存在，或图片路径不合法');
  return new Error(`GitHub 请求失败（${response.status}）${detail}`);
}

export function normalizeFolder(folder: string): string {
  return folder
    .trim()
    .replace(/\\/g, '/')
    .split('/')
    .filter((segment) => segment && segment !== '.')
    .join('/');
}

export function validateGithubConfig(
  config: GithubImageConfig,
  token: string,
): string {
  const owner = config.owner.trim();
  const repo = config.repo.trim();
  const branch = config.branch.trim();
  const folder = normalizeFolder(config.folder);

  if (!owner) return '请填写仓库所有者';
  if (!/^[A-Za-z0-9-]+$/.test(owner)) return '仓库所有者格式不正确';
  if (!repo) return '请填写仓库名称';
  if (!/^[A-Za-z0-9._-]+$/.test(repo)) return '仓库名称格式不正确';
  if (!branch) return '请填写分支名称';
  if (folder.split('/').includes('..')) return '上传目录不能包含 ..';
  if (!token.trim()) return '请填写 GitHub Token';
  return '';
}

export async function uploadImage(
  file: File,
  config: GithubImageConfig,
  token: string,
): Promise<UploadedImage> {
  if (!file.type.startsWith('image/')) throw new Error('请选择图片文件');
  if (!file.size) throw new Error('图片内容为空');
  if (file.size > MAX_IMAGE_SIZE) throw new Error('单张图片不能超过 100 MB');

  const owner = config.owner.trim();
  const repo = config.repo.trim();
  const branch = config.branch.trim();
  const folder = normalizeFolder(config.folder);
  const path = imagePath(file, folder);
  const content = await readBase64(file);
  const response = await fetch(
    `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${encodePath(path)}`,
    {
      method: 'PUT',
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${token.trim()}`,
        'Content-Type': 'application/json',
        'X-GitHub-Api-Version': '2022-11-28',
      },
      body: JSON.stringify({
        message: `upload ${file.name}`,
        content,
        branch,
      }),
    },
  );

  if (!response.ok) throw await githubError(response);

  const body = (await response.json()) as GithubContentResponse;
  const encodedBranch = branch.split('/').map(encodeURIComponent).join('/');
  const encodedPath = encodePath(path);
  return {
    path,
    rawUrl: `https://raw.githubusercontent.com/${owner}/${repo}/${encodedBranch}/${encodedPath}`,
    cdnUrl: `https://cdn.jsdelivr.net/gh/${owner}/${repo}@${encodedBranch}/${encodedPath}`,
    htmlUrl:
      body.content?.html_url ||
      `https://github.com/${owner}/${repo}/blob/${encodedBranch}/${encodedPath}`,
    sha: body.content?.sha || '',
  };
}
