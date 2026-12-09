import { toIso } from '../infra/time.js';

export interface RawJob {
  _class?: string;
  name?: string;
  fullName?: string;
  displayName?: string;
  url?: string;
  color?: string;
  description?: string | null;
  buildable?: boolean;
  disabled?: boolean;
  inQueue?: boolean;
  property?: RawProperty[];
  healthReport?: { score?: number; description?: string }[];
  lastBuild?: RawBuild | null;
  lastSuccessfulBuild?: RawBuild | null;
  lastFailedBuild?: RawBuild | null;
  builds?: RawBuild[];
  jobs?: RawJob[];
  views?: { name?: string; url?: string; _class?: string }[];
}

export interface RawProperty {
  _class?: string;
  parameterDefinitions?: {
    _class?: string;
    name?: string;
    type?: string;
    description?: string;
    defaultParameterValue?: { value?: unknown; _class?: string };
    choices?: string[];
    trim?: boolean;
  }[];
}

export interface RawBuild {
  _class?: string;
  number?: number;
  result?: string | null;
  building?: boolean;
  timestamp?: number;
  duration?: number;
  estimatedDuration?: number;
  displayName?: string;
  description?: string | null;
  url?: string;
  artifacts?: { fileName?: string; relativePath?: string }[];
  actions?: {
    _class?: string;
    causes?: { _class?: string; shortDescription?: string; userId?: string; userName?: string }[];
    parameters?: { name?: string; value?: unknown }[];
  }[];
  changeSet?: { items?: { commitId?: string; msg?: string; author?: { fullName?: string } }[] };
}

export type JobType = 'pipeline' | 'multibranch' | 'freestyle' | 'matrix' | 'folder' | 'unknown';

export type JobStatus =
  | 'success'
  | 'failure'
  | 'unstable'
  | 'aborted'
  | 'disabled'
  | 'notbuilt'
  | 'running'
  | 'unknown';

export function jobTypeOf(className: string | undefined): JobType {
  if (!className) return 'unknown';
  if (className.includes('WorkflowMultiBranchProject')) return 'multibranch';
  if (className.includes('WorkflowJob')) return 'pipeline';
  if (className.includes('WorkflowRun')) return 'pipeline';
  if (className.includes('MatrixProject')) return 'matrix';
  if (className.includes('FreeStyleProject')) return 'freestyle';
  if (className.includes('Folder')) return 'folder';
  return 'unknown';
}

export function statusOfColor(color: string | undefined): { status: JobStatus; building: boolean } {
  if (!color) return { status: 'unknown', building: false };
  const building = color.endsWith('_anime');
  const base = color.replace('_anime', '');
  const map: Record<string, JobStatus> = {
    blue: 'success',
    red: 'failure',
    yellow: 'unstable',
    grey: 'notbuilt',
    disabled: 'disabled',
    aborted: 'aborted',
    notbuilt: 'notbuilt',
  };
  return { status: map[base] ?? 'unknown', building };
}

/** Jenkins returns absolute URLs using its configured root (often http://); rewrite to the configured baseUrl. */
export function normalizeUrl(raw: string | undefined, baseUrl: string): string | null {
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    return `${baseUrl.replace(/\/+$/, '')}${parsed.pathname}${parsed.search}`;
  } catch {
    return raw;
  }
}

export function extractParameters(actions: RawBuild['actions']): { name: string; value: unknown }[] {
  const action = actions?.find((item) => item._class === 'hudson.model.ParametersAction');
  return (action?.parameters ?? []).map((param) => ({ name: param.name ?? '', value: param.value }));
}

export function extractCauses(
  actions: RawBuild['actions'],
): { type: string; userId?: string; userName?: string; description?: string }[] {
  const action = actions?.find((item) => item._class === 'hudson.model.CauseAction' || item.causes);
  return (action?.causes ?? []).map((cause) => {
    const className = cause._class ?? '';
    const type = className.includes('UserIdCause')
      ? 'user'
      : className.includes('TimerTrigger')
        ? 'timer'
        : className.includes('SCMTrigger')
          ? 'scm'
          : className.includes('UpstreamCause')
            ? 'upstream'
            : 'other';
    return {
      type,
      ...(cause.userId ? { userId: cause.userId } : {}),
      ...(cause.userName ? { userName: cause.userName } : {}),
      ...(cause.shortDescription ? { description: cause.shortDescription } : {}),
    };
  });
}

export function mapJobSummary(job: RawJob, baseUrl: string, timeZone: string) {
  const { status, building } = statusOfColor(job.color);
  return {
    name: job.name ?? '',
    fullName: job.fullName ?? job.name ?? '',
    type: jobTypeOf(job._class),
    className: job._class ?? '',
    url: normalizeUrl(job.url, baseUrl),
    status,
    building,
    ...(job.lastBuild ? { lastBuild: mapBuildSummary(job.lastBuild, baseUrl, timeZone) } : {}),
  };
}

export function mapBuildSummary(build: RawBuild, baseUrl: string, timeZone: string) {
  return {
    number: build.number ?? null,
    result: build.result ?? null,
    building: Boolean(build.building),
    timestamp: toIso(build.timestamp, timeZone),
    durationMs: build.duration && build.duration > 0 ? build.duration : null,
    displayName: build.displayName ?? null,
    url: normalizeUrl(build.url, baseUrl),
  };
}
