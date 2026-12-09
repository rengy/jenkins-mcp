import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve, sep } from 'node:path';
import type { AppContext } from '../app.js';
import type { EnvironmentConfig } from '../config/schema.js';
import { normalizeUrl } from '../jenkins/dto.js';
import { JenkinsError } from '../jenkins/errors.js';
import { buildPath, jobPath, parseBuildRef } from '../jenkins/paths.js';

function query(path: string, tree: string): string {
  return `${path}/api/json?tree=${encodeURIComponent(tree)}`;
}

export interface ArtifactItem {
  fileName: string;
  relativePath: string;
  url: string;
}

export function artifactUrl(baseUrl: string, job: string, build: string | number, relativePath: string): string {
  const encoded = relativePath
    .split('/')
    .filter((segment) => segment.length > 0)
    .map((segment) => encodeURIComponent(segment))
    .join('/');
  return `${baseUrl}${jobPath(job)}/${build}/artifact/${encoded}`;
}

export function validateRelativePath(relativePath: string): string {
  const trimmed = relativePath.trim();
  if (!trimmed || trimmed.startsWith('/') || /^[a-zA-Z]:/.test(trimmed) || trimmed.includes('\\')) {
    throw new JenkinsError('PATH_NOT_ALLOWED', `产物路径非法：${relativePath}`, {
      hint: '使用 list_artifacts 返回的 relativePath',
    });
  }
  const segments = trimmed.split('/');
  if (segments.some((segment) => segment === '..' || segment === '.' || segment === '')) {
    throw new JenkinsError('PATH_NOT_ALLOWED', `产物路径不允许包含 .. 或空段：${relativePath}`);
  }
  return segments.join('/');
}

export async function listArtifacts(
  ctx: AppContext,
  environment: EnvironmentConfig,
  options: { job: string; buildNumber: unknown },
): Promise<{ buildNumber: number | string; items: ArtifactItem[]; total: number }> {
  const client = ctx.environments.client(environment);
  const build = parseBuildRef(options.buildNumber);
  const data = await client.fetchJson<{ artifacts?: { fileName?: string; relativePath?: string }[] }>(
    query(buildPath(options.job, build), 'artifacts[fileName,relativePath]'),
  );
  const items = (data.artifacts ?? []).map((artifact) => {
    const relativePath = artifact.relativePath ?? '';
    return {
      fileName: artifact.fileName ?? relativePath.split('/').pop() ?? '',
      relativePath,
      url: artifactUrl(environment.baseUrl, options.job, build, relativePath),
    };
  });
  return { buildNumber: build, items, total: items.length };
}

export interface DownloadResult {
  fileName: string;
  relativePath: string;
  sizeBytes: number;
  contentType?: string;
  sha256: string;
  savedTo?: string;
  contentBase64?: string;
}

export async function downloadArtifact(
  ctx: AppContext,
  environment: EnvironmentConfig,
  options: { job: string; buildNumber: unknown; relativePath: string; saveTo?: string; maxBytes: number },
): Promise<DownloadResult> {
  const client = ctx.environments.client(environment);
  const build = parseBuildRef(options.buildNumber);
  const relativePath = validateRelativePath(options.relativePath);
  const path = `${jobPath(options.job)}/${build}/artifact/${relativePath
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/')}`;
  const binary = await client.fetchBinary(path, options.maxBytes, {
    timeoutMs: Math.max(environment.timeoutMs, 60_000),
  });
  const sha256 = createHash('sha256').update(binary.body).digest('hex');
  const fileName = relativePath.split('/').pop() ?? 'artifact';
  const base: DownloadResult = {
    fileName,
    relativePath,
    sizeBytes: binary.size,
    ...(binary.contentType ? { contentType: binary.contentType } : {}),
    sha256,
  };

  if (options.saveTo) {
    const target = resolveTarget(ctx, options.saveTo);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, binary.body);
    return { ...base, savedTo: target };
  }

  if (binary.size > 5 * 1024 * 1024) {
    throw new JenkinsError('TOO_LARGE', '产物超过 5 MiB，无法内联 base64', {
      hint: '传 saveTo 落盘（需在允许的目录内）',
      environment: environment.name,
    });
  }
  return { ...base, contentBase64: binary.body.toString('base64') };
}

function resolveTarget(ctx: AppContext, saveTo: string): string {
  const target = isAbsolute(saveTo) ? saveTo : join(ctx.config.download.dir, saveTo);
  const resolved = resolve(target);
  const allowed = ctx.config.download.allowedDirs.map((dir) => resolve(dir));
  const permitted = allowed.some((dir) => resolved === dir || resolved.startsWith(`${dir}${sep}`));
  if (!permitted) {
    throw new JenkinsError('PATH_NOT_ALLOWED', `落盘路径不在允许目录内：${resolved}`, {
      hint:
        allowed.length > 0
          ? `允许目录：${allowed.join(', ')}`
          : 'HTTP 模式默认禁止落盘；设置 JENKINS_MCP_ALLOWED_DOWNLOAD_DIRS',
    });
  }
  return resolved;
}

export { normalizeUrl };
