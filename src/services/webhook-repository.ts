import { JenkinsError } from '../jenkins/errors.js';

export type RepositoryUrlKind = 'http' | 'ssh';

export interface ParsedRepository {
  kind: RepositoryUrlKind;
  /** 原样写入 repository.url 的 clone 地址 */
  url: string;
  pathWithNamespace: string;
  name: string;
  namespace: string;
  webUrl: string;
  httpUrl: string;
  /** 仅 SSH 地址有值 */
  sshUrl?: string;
}

const REPO_URL_HINT =
  '支持 https://、http://、ssh:// 与 git@host:path 形式，例如 https://git.example.com/group/project.git';
const GITLAB_BASE_HINT = 'gitlabBaseUrl 是 GitLab Web 根地址，例如 https://git.example.com；仅本次调用生效';

function badParam(message: string, hint?: string): JenkinsError {
  return new JenkinsError('WEBHOOK_BAD_PARAM', message, hint ? { hint } : {});
}

function hasControlCharacter(value: string): boolean {
  for (const character of value) {
    const code = character.codePointAt(0) ?? 0;
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return false;
}

interface GitlabBase {
  url: URL;
  /** origin + 去尾斜杠的 pathname */
  normalized: string;
  /** 以 / 结尾的 pathname，至少为 / */
  prefix: string;
}

interface ParsedPath {
  path: string;
  name: string;
  namespace: string;
}

function parseGitlabBase(raw: string): GitlabBase {
  const trimmed = raw.trim();
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw badParam('gitlabBaseUrl 不是合法的 URL', '示例：https://git.example.com');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw badParam('gitlabBaseUrl 只支持 http/https 地址', '示例：https://git.example.com');
  }
  if (url.username || url.password) {
    throw badParam('gitlabBaseUrl 不能包含凭据');
  }
  if (url.search || url.hash) {
    throw badParam('gitlabBaseUrl 不能包含查询参数或片段', '示例：https://git.example.com');
  }
  const pathname = url.pathname.replace(/\/+$/g, '');
  return {
    url,
    normalized: `${url.origin}${pathname}`,
    prefix: `${pathname}/`,
  };
}

function parseRepositoryPath(rawPath: string, source: string, hint?: string): ParsedPath {
  const trimmed = rawPath.replace(/^\/+|\/+$/g, '');
  if (!trimmed) {
    throw badParam(`${source} 缺少仓库路径`, hint);
  }
  const segments = trimmed.split('/').map((segment) => {
    let decoded: string;
    try {
      decoded = decodeURIComponent(segment);
    } catch {
      throw badParam(`${source} 包含无效的 URL 编码`);
    }
    if (
      !decoded ||
      decoded === '.' ||
      decoded === '..' ||
      decoded.includes('/') ||
      decoded.includes('\\') ||
      decoded.includes('?') ||
      decoded.includes('#') ||
      hasControlCharacter(decoded)
    ) {
      throw badParam(`${source} 的仓库路径不合法`, hint);
    }
    return decoded;
  });
  const last = segments.at(-1);
  if (!last) {
    throw badParam(`${source} 缺少仓库路径`, hint);
  }
  const name = last.replace(/\.git$/i, '');
  if (!name) {
    throw badParam(`${source} 的仓库名称为空`, hint);
  }
  if (segments.length < 2) {
    throw badParam(`${source} 需包含 namespace/project 两段路径`, hint);
  }
  const normalizedSegments = [...segments.slice(0, -1), name];
  return {
    path: normalizedSegments.join('/'),
    name,
    namespace: normalizedSegments.slice(0, -1).join('/'),
  };
}

function encodeRepoPath(path: string): string {
  return path
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/');
}

function buildSshResult(raw: string, parsedPath: ParsedPath, base: GitlabBase): ParsedRepository {
  const encodedPath = encodeRepoPath(parsedPath.path);
  return {
    kind: 'ssh',
    url: raw,
    pathWithNamespace: parsedPath.path,
    name: parsedPath.name,
    namespace: parsedPath.namespace,
    webUrl: `${base.normalized}/${encodedPath}`,
    httpUrl: `${base.normalized}/${encodedPath}.git`,
    sshUrl: raw,
  };
}

function parseHttpRepository(raw: string, base?: GitlabBase): ParsedRepository {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw badParam('repositoryUrl 不是合法的仓库地址', REPO_URL_HINT);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw badParam('repositoryUrl 只支持 http/https/ssh 地址', REPO_URL_HINT);
  }
  if (url.username || url.password) {
    throw badParam('repositoryUrl 不能包含用户名或密码');
  }
  if (url.search || url.hash) {
    throw badParam('repositoryUrl 不能包含查询参数或片段');
  }
  if (!url.hostname) {
    throw badParam('repositoryUrl 缺少主机名', REPO_URL_HINT);
  }

  if (base) {
    if (url.origin !== base.url.origin) {
      throw badParam('repositoryUrl 与 gitlabBaseUrl 的主机或端口不一致');
    }
    if (!url.pathname.startsWith(base.prefix)) {
      throw badParam('repositoryUrl 不在 gitlabBaseUrl 的路径下', `gitlabBaseUrl：${base.normalized}`);
    }
    const parsedPath = parseRepositoryPath(url.pathname.slice(base.prefix.length), 'repositoryUrl', REPO_URL_HINT);
    return {
      kind: 'http',
      url: raw,
      pathWithNamespace: parsedPath.path,
      name: parsedPath.name,
      namespace: parsedPath.namespace,
      webUrl: `${base.normalized}/${encodeRepoPath(parsedPath.path)}`,
      httpUrl: raw,
    };
  }

  const parsedPath = parseRepositoryPath(url.pathname, 'repositoryUrl', REPO_URL_HINT);
  const webPathname = url.pathname.replace(/\/+$/g, '').replace(/\.git$/i, '');
  if (!webPathname) {
    throw badParam('repositoryUrl 不是合法的仓库地址', REPO_URL_HINT);
  }
  return {
    kind: 'http',
    url: raw,
    pathWithNamespace: parsedPath.path,
    name: parsedPath.name,
    namespace: parsedPath.namespace,
    webUrl: `${url.origin}${webPathname}`,
    httpUrl: raw,
  };
}

function parseSshRepository(raw: string, base: GitlabBase): ParsedRepository {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw badParam('repositoryUrl 不是合法的 SSH 地址', REPO_URL_HINT);
  }
  if (url.password) {
    throw badParam('repositoryUrl 不能包含密码');
  }
  if (url.search || url.hash) {
    throw badParam('repositoryUrl 不能包含查询参数或片段');
  }
  if (!url.hostname) {
    throw badParam('repositoryUrl 缺少主机名', REPO_URL_HINT);
  }
  return buildSshResult(raw, parseRepositoryPath(url.pathname, 'repositoryUrl', REPO_URL_HINT), base);
}

export function parseRepositoryUrl(rawInput: string, gitlabBaseUrl?: string): ParsedRepository {
  const raw = rawInput.trim();
  if (!raw) {
    throw badParam('repositoryUrl 不能为空', REPO_URL_HINT);
  }
  if (hasControlCharacter(raw)) {
    throw badParam('repositoryUrl 包含非法字符');
  }

  const base = gitlabBaseUrl !== undefined ? parseGitlabBase(gitlabBaseUrl) : undefined;
  const schemeMatch = /^([a-z][a-z0-9+.-]*):\/\//i.exec(raw);
  if (schemeMatch) {
    const scheme = (schemeMatch[1] ?? '').toLowerCase();
    if (scheme === 'http' || scheme === 'https') {
      return parseHttpRepository(raw, base);
    }
    if (scheme === 'ssh') {
      if (!base) {
        throw badParam('repositoryUrl 为 SSH 地址时必须提供 gitlabBaseUrl', GITLAB_BASE_HINT);
      }
      return parseSshRepository(raw, base);
    }
    throw badParam('repositoryUrl 只支持 http/https/ssh 地址', REPO_URL_HINT);
  }

  const scpMatch = /^([^@\s/:]+)@([A-Za-z0-9.-]+):(.+)$/.exec(raw);
  if (scpMatch) {
    if (!base) {
      throw badParam('repositoryUrl 为 SSH 地址时必须提供 gitlabBaseUrl', GITLAB_BASE_HINT);
    }
    const pathPart = scpMatch[3];
    if (!pathPart) {
      throw badParam('repositoryUrl 缺少仓库路径', REPO_URL_HINT);
    }
    return buildSshResult(raw, parseRepositoryPath(pathPart, 'repositoryUrl', REPO_URL_HINT), base);
  }

  throw badParam('repositoryUrl 不是合法的 Git 仓库地址', REPO_URL_HINT);
}

export function normalizePathWithNamespace(raw: string): string {
  return parseRepositoryPath(raw.trim(), 'pathWithNamespace').path;
}
