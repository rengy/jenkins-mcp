import { JenkinsError } from './errors.js';

export const BUILD_ALIASES = [
  'lastBuild',
  'lastSuccessfulBuild',
  'lastFailedBuild',
  'lastCompletedBuild',
  'lastStableBuild',
  'lastUnstableBuild',
] as const;

export type BuildRef = number | (typeof BUILD_ALIASES)[number];

const MAX_SEGMENT = 255;
const MAX_SEGMENTS = 12;

function validateSegments(fullName: string): string[] {
  const trimmed = fullName.trim();
  if (!trimmed) {
    throw new JenkinsError('NOT_FOUND', '任务名不能为空');
  }
  if (trimmed.startsWith('/') || trimmed.includes('//')) {
    throw new JenkinsError('NOT_FOUND', `任务名格式非法：${fullName}`, { hint: '使用 fullName，例如 team/app/deploy' });
  }
  const segments = trimmed.split('/').filter(Boolean);
  if (segments.length === 0 || segments.length > MAX_SEGMENTS) {
    throw new JenkinsError('NOT_FOUND', `任务层级非法：${fullName}`);
  }
  for (const segment of segments) {
    if (segment === '.' || segment === '..') {
      throw new JenkinsError('NOT_FOUND', `任务名不允许包含 . 或 ..：${fullName}`);
    }
    if (segment.length > MAX_SEGMENT) {
      throw new JenkinsError('NOT_FOUND', `任务名片段过长：${segment.slice(0, 32)}…`);
    }
    if (/[?#]/.test(segment)) {
      throw new JenkinsError('NOT_FOUND', `任务名不允许包含 ? 或 #：${segment}`);
    }
  }
  return segments;
}

/** Accepts `a/b/c` or `job/a/job/b/job/c` and returns the URL path prefix `/job/a/job/b/job/c`. */
export function jobPath(fullName: string): string {
  const normalized = fullName.trim().replace(/^\/+/, '');
  const withoutJobPrefix =
    normalized.startsWith('job/') && normalized.split('/').length % 2 === 0
      ? normalized
          .split('/')
          .filter((_part, index) => index % 2 === 1)
          .join('/')
      : normalized;
  const segments = validateSegments(withoutJobPrefix);
  return segments.map((segment) => `/job/${encodeURIComponent(segment)}`).join('');
}

export function parseBuildRef(raw: unknown): BuildRef {
  if (typeof raw === 'number') {
    if (!Number.isInteger(raw) || raw < 0) {
      throw new JenkinsError('BUILD_NOT_FOUND', `构建编号非法：${raw}`);
    }
    return raw;
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if ((BUILD_ALIASES as readonly string[]).includes(trimmed)) return trimmed as BuildRef;
    if (/^\d+$/.test(trimmed)) return Number(trimmed);
  }
  throw new JenkinsError('BUILD_NOT_FOUND', `构建编号非法：${String(raw)}`, {
    hint: `可用数字或 ${BUILD_ALIASES.join(' / ')}`,
  });
}

export function buildPath(fullName: string, build: BuildRef): string {
  return `${jobPath(fullName)}/${build}`;
}
