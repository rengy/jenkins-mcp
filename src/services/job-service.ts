import type { AppContext } from '../app.js';
import type { EnvironmentConfig } from '../config/schema.js';
import { mapLimit, paginate } from '../infra/async.js';
import type { JenkinsClient } from '../jenkins/client.js';
import {
  extractParameters,
  jobTypeOf,
  mapBuildSummary,
  mapJobSummary,
  normalizeUrl,
  type RawJob,
  type RawProperty,
  statusOfColor,
} from '../jenkins/dto.js';
import { JenkinsError } from '../jenkins/errors.js';
import { jobPath, parseBuildRef } from '../jenkins/paths.js';

const JOBS_TREE = 'jobs[_class,name,url,color]';

function query(path: string, tree: string): string {
  return `${path}/api/json?tree=${encodeURIComponent(tree)}`;
}

function containerPath(folder?: string): string {
  return folder?.trim() ? jobPath(folder) : '';
}

async function fetchContainerJobs(client: JenkinsClient, folder?: string): Promise<RawJob[]> {
  const data = await client.fetchJson<{ jobs?: RawJob[] }>(query(containerPath(folder), JOBS_TREE));
  return data.jobs ?? [];
}

export interface ListJobsOptions {
  folder?: string;
  recursive: boolean;
  nameContains?: string;
  status?: 'success' | 'failure' | 'running' | 'unstable' | 'disabled' | 'any';
  includeLastBuild: boolean;
  limit: number;
  offset: number;
}

export interface JobListItem {
  name: string;
  fullName: string;
  type: string;
  url: string | null;
  status: string;
  building: boolean;
  lastBuild?: ReturnType<typeof mapBuildSummary>;
}

function matchesStatus(job: RawJob, status: ListJobsOptions['status']): boolean {
  if (!status || status === 'any') return true;
  const mapped = statusOfColor(job.color);
  if (status === 'running') return mapped.building;
  return mapped.status === status;
}

async function collectJobs(client: JenkinsClient, folder: string | undefined, recursive: boolean): Promise<RawJob[]> {
  const first = await fetchContainerJobs(client, folder);
  if (!recursive) return first;
  const collected = [...first];
  const queue: { job: RawJob; depth: number }[] = first
    .filter((job) => jobTypeOf(job._class) === 'folder')
    .map((job) => ({ job, depth: 1 }));
  let guard = 0;
  while (queue.length > 0 && guard < 2000) {
    guard += 1;
    const next = queue.shift();
    if (!next) break;
    if (next.depth > 3) continue;
    const childFolder = next.job.fullName ?? next.job.name ?? '';
    const children = await fetchContainerJobs(client, childFolder);
    for (const child of children) {
      collected.push({ ...child, fullName: child.fullName ?? `${childFolder}/${child.name ?? ''}` });
      if (jobTypeOf(child._class) === 'folder') queue.push({ job: child, depth: next.depth + 1 });
    }
  }
  return collected;
}

function fullNameOf(job: RawJob, parent?: string): string {
  if (job.fullName) return job.fullName;
  const name = job.name ?? '';
  return parent ? `${parent}/${name}` : name;
}

export async function listJobs(
  ctx: AppContext,
  environment: EnvironmentConfig,
  options: ListJobsOptions,
): Promise<{ items: JobListItem[]; total: number; hasMore: boolean; nextOffset?: number }> {
  const client = ctx.environments.client(environment);
  const raw = await collectJobs(client, options.folder, options.recursive);
  const parent = options.folder;
  let filtered = raw.map((job) => ({ ...job, fullName: fullNameOf(job, parent) }));

  if (options.nameContains) {
    const needle = options.nameContains.toLowerCase();
    filtered = filtered.filter((job) => (job.name ?? '').toLowerCase().includes(needle));
  }
  filtered = filtered.filter((job) => matchesStatus(job, options.status));

  const page = paginate(filtered, options.limit, options.offset);
  let items: JobListItem[] = page.items.map((job) => ({
    ...mapJobSummary(job, environment.baseUrl, ctx.config.timezone),
    fullName: job.fullName ?? job.name ?? '',
  }));

  if (options.includeLastBuild && items.length > 0) {
    const withBuilds = await mapLimit(items, environment.concurrency, async (item) => {
      try {
        const detail = await client.fetchJson<{ lastBuild?: RawJob['lastBuild'] }>(
          query(jobPath(item.fullName), 'lastBuild[number,result,building,timestamp,duration,displayName,url]'),
        );
        return detail.lastBuild
          ? { ...item, lastBuild: mapBuildSummary(detail.lastBuild, environment.baseUrl, ctx.config.timezone) }
          : item;
      } catch (error) {
        if (error instanceof JenkinsError && error.httpStatus === 404) return item;
        throw error;
      }
    });
    items = withBuilds;
  }

  return {
    items,
    total: page.total,
    hasMore: page.hasMore,
    ...(page.nextOffset ? { nextOffset: page.nextOffset } : {}),
  };
}

export interface ProjectItem {
  kind: 'view' | 'folder' | 'job';
  name: string;
  path: string;
  url: string | null;
  type?: string;
  jobCount?: number;
}

export async function listProjects(
  ctx: AppContext,
  environment: EnvironmentConfig,
  options: { kinds?: ('view' | 'folder' | 'job')[]; includeJobCount: boolean },
): Promise<{ items: ProjectItem[] }> {
  const client = ctx.environments.client(environment);
  const data = await client.fetchJson<{ views?: { name?: string; url?: string; _class?: string }[]; jobs?: RawJob[] }>(
    query('', 'views[name,url,_class],jobs[_class,name,url,color]'),
  );
  const kinds = options.kinds ?? ['view', 'folder', 'job'];
  const items: ProjectItem[] = [];

  for (const view of data.views ?? []) {
    if (!kinds.includes('view')) continue;
    items.push({
      kind: 'view',
      name: view.name ?? '',
      path: view.name ?? '',
      url: normalizeUrl(view.url, environment.baseUrl),
    });
  }

  for (const job of data.jobs ?? []) {
    const type = jobTypeOf(job._class);
    const kind: 'folder' | 'job' = type === 'folder' ? 'folder' : 'job';
    if (!kinds.includes(kind)) continue;
    items.push({
      kind,
      name: job.name ?? '',
      path: job.name ?? '',
      url: normalizeUrl(job.url, environment.baseUrl),
      type,
    });
  }

  if (options.includeJobCount) {
    const counts = await mapLimit(items, environment.concurrency, async (item) => {
      try {
        if (item.kind === 'view') {
          const viewData = await client.fetchJson<{ jobs?: unknown[] }>(
            query(`/view/${encodeURIComponent(item.name)}`, 'jobs[name]'),
          );
          return { ...item, jobCount: viewData.jobs?.length ?? 0 };
        }
        if (item.kind === 'folder') {
          const folderData = await client.fetchJson<{ jobs?: unknown[] }>(query(jobPath(item.path), 'jobs[name]'));
          return { ...item, jobCount: folderData.jobs?.length ?? 0 };
        }
        return item;
      } catch {
        return item;
      }
    });
    return { items: counts };
  }

  return { items };
}

export async function searchJobs(
  ctx: AppContext,
  environment: EnvironmentConfig,
  options: { query: string; fields: ('name' | 'description')[]; regex: boolean; limit: number; offset: number },
) {
  const client = ctx.environments.client(environment);
  const raw = await collectJobs(client, undefined, true);
  let items = raw.map((job) => ({ ...job, fullName: fullNameOf(job) }));

  const matcher = (value: string | null | undefined): boolean => {
    if (!value) return false;
    if (options.regex) {
      try {
        return new RegExp(options.query, 'i').test(value);
      } catch {
        throw new JenkinsError('UPSTREAM_ERROR', `正则非法：${options.query}`, { hint: '检查括号与转义' });
      }
    }
    return value.toLowerCase().includes(options.query.toLowerCase());
  };

  items = items.filter((job) => {
    if (options.fields.includes('name') && matcher(job.name)) return true;
    return false;
  });

  if (options.fields.includes('description')) {
    const candidates = items.slice(0, 200);
    const described = await mapLimit(candidates, environment.concurrency, async (job) => {
      try {
        const detail = await client.fetchJson<{ description?: string | null }>(
          query(jobPath(job.fullName ?? ''), 'description'),
        );
        return { job, description: detail.description ?? '' };
      } catch {
        return { job, description: '' };
      }
    });
    const matched = new Set(described.filter((entry) => matcher(entry.description)).map((entry) => entry.job.fullName));
    items = items.filter((job) => matched.has(job.fullName));
  }

  const page = paginate(items, options.limit, options.offset);
  return {
    items: page.items.map((job) => ({
      ...mapJobSummary(job, environment.baseUrl, ctx.config.timezone),
      fullName: job.fullName ?? job.name ?? '',
    })),
    total: page.total,
    hasMore: page.hasMore,
    ...(page.nextOffset ? { nextOffset: page.nextOffset } : {}),
  };
}

const JOB_DETAIL_TREE =
  'name,fullName,displayName,_class,url,description,buildable,disabled,inQueue,color,' +
  'healthReport[score,description],' +
  'lastBuild[number,result,building,timestamp,duration,displayName,url],' +
  'lastSuccessfulBuild[number,result,building,timestamp,duration,displayName,url],' +
  'lastFailedBuild[number,result,building,timestamp,duration,displayName,url],' +
  'property[_class,parameterDefinitions[_class,name,type,description,defaultParameterValue[value],choices]],' +
  'builds[number,result,building,timestamp,duration,displayName,url]{0,10}';

export async function getJob(
  ctx: AppContext,
  environment: EnvironmentConfig,
  options: { job: string; include: ('parameters' | 'health' | 'scm' | 'triggers' | 'recentBuilds')[] },
) {
  const client = ctx.environments.client(environment);
  const data = await client.fetchJson<RawJob>(query(jobPath(options.job), JOB_DETAIL_TREE));
  const { status, building } = statusOfColor(data.color);
  const payload: Record<string, unknown> = {
    name: data.name ?? '',
    fullName: data.fullName ?? options.job,
    type: jobTypeOf(data._class),
    className: data._class ?? '',
    url: normalizeUrl(data.url, environment.baseUrl),
    description: data.description ?? null,
    buildable: Boolean(data.buildable),
    disabled: Boolean(data.disabled),
    inQueue: Boolean(data.inQueue),
    status,
    building,
    lastBuild: data.lastBuild ? mapBuildSummary(data.lastBuild, environment.baseUrl, ctx.config.timezone) : null,
    lastSuccessfulBuild: data.lastSuccessfulBuild
      ? mapBuildSummary(data.lastSuccessfulBuild, environment.baseUrl, ctx.config.timezone)
      : null,
    lastFailedBuild: data.lastFailedBuild
      ? mapBuildSummary(data.lastFailedBuild, environment.baseUrl, ctx.config.timezone)
      : null,
  };
  if (options.include.includes('parameters')) payload.parameters = parameterList(data.property);
  if (options.include.includes('health')) {
    payload.health = (data.healthReport ?? []).map((item) => ({
      score: item.score ?? null,
      description: item.description ?? '',
    }));
  }
  if (options.include.includes('recentBuilds')) {
    payload.recentBuilds = (data.builds ?? []).map((build) =>
      mapBuildSummary(build, environment.baseUrl, ctx.config.timezone),
    );
  }
  if (options.include.includes('scm') || options.include.includes('triggers')) {
    payload.note = 'SCM 与触发器需要额外端点，M2 暂未开放';
  }
  return payload;
}

function parameterList(property: RawProperty[] | undefined) {
  const definitions = (property ?? []).flatMap((item) => item.parameterDefinitions ?? []);
  return definitions.map((definition) => ({
    name: definition.name ?? '',
    type: (definition.type ?? definition._class ?? '').replace(/^hudson\.model\./, ''),
    description: definition.description ?? '',
    defaultValue: definition.defaultParameterValue?.value ?? null,
    ...(definition.choices ? { choices: definition.choices } : {}),
  }));
}

export async function getJobParameters(ctx: AppContext, environment: EnvironmentConfig, job: string) {
  const client = ctx.environments.client(environment);
  const data = await client.fetchJson<{ property?: RawProperty[] }>(
    query(
      jobPath(job),
      'property[_class,parameterDefinitions[_class,name,type,description,defaultParameterValue[value],choices]]',
    ),
  );
  const parameters = parameterList(data.property);
  return { job, parameterized: parameters.length > 0, parameters };
}

export interface EnvSource {
  source: 'parameters' | 'injected' | 'jobConfig' | 'system';
  supported: boolean;
  variables: { name: string; value: string | null; masked?: boolean }[];
  reason?: string;
}

export async function getJobEnv(
  ctx: AppContext,
  environment: EnvironmentConfig,
  options: { job: string; buildNumber?: unknown; sources: ('parameters' | 'injected' | 'jobConfig' | 'system')[] },
) {
  const client = ctx.environments.client(environment);
  const sources: EnvSource[] = [];
  const build = options.buildNumber ? parseBuildRef(options.buildNumber) : 'lastBuild';

  if (options.sources.includes('parameters')) {
    const data = await getJobParameters(ctx, environment, options.job);
    sources.push({
      source: 'parameters',
      supported: true,
      variables: data.parameters.map((param) => ({
        name: param.name,
        value: param.defaultValue === null || param.defaultValue === undefined ? null : String(param.defaultValue),
      })),
    });
  }

  if (options.sources.includes('injected')) {
    try {
      const data = await client.fetchJson<{ envMap?: Record<string, string> }>(
        `${jobPath(options.job)}/${build}/injectedEnvVars/api/json`,
      );
      const envMap = data.envMap ?? {};
      sources.push({
        source: 'injected',
        supported: true,
        variables: Object.entries(envMap).map(([name, value]) => ({ name, value: String(value) })),
      });
    } catch (error) {
      const notFound = error instanceof JenkinsError && error.httpStatus === 404;
      sources.push({
        source: 'injected',
        supported: false,
        variables: [],
        reason: notFound
          ? '该构建没有注入变量（未安装 envinject，或任务为 Pipeline）'
          : error instanceof Error
            ? error.message
            : String(error),
      });
    }
  }

  if (options.sources.includes('jobConfig')) {
    try {
      const response = await client.fetch(`${jobPath(options.job)}/config.xml`);
      const variables = parseEnvVarsXml(response.body);
      sources.push({ source: 'jobConfig', supported: true, variables });
    } catch (error) {
      const forbidden = error instanceof JenkinsError && error.httpStatus === 403;
      sources.push({
        source: 'jobConfig',
        supported: false,
        variables: [],
        reason: forbidden
          ? '缺少 Job/ExtendedRead 权限，无法读取 config.xml'
          : error instanceof Error
            ? error.message
            : String(error),
      });
    }
  }

  if (options.sources.includes('system')) {
    sources.push({
      source: 'system',
      supported: false,
      variables: [],
      reason: '系统全局环境变量需要 Overall/Administer 权限，当前模式不开放',
    });
  }

  const merged: Record<string, string | null> = {};
  for (const source of sources) {
    if (!source.supported) continue;
    for (const variable of source.variables) merged[variable.name] = variable.value;
  }

  return { job: options.job, buildNumber: build, sources, merged };
}

function parseEnvVarsXml(xml: string): { name: string; value: string | null }[] {
  const variables: { name: string; value: string | null }[] = [];
  const blockRe = /<envVars>([\s\S]*?)<\/envVars>/g;
  for (const block of xml.matchAll(blockRe)) {
    const body = block[1] ?? '';
    const key = /<key>([\s\S]*?)<\/key>/.exec(body)?.[1]?.trim();
    const value = /<value>([\s\S]*?)<\/value>/.exec(body)?.[1] ?? null;
    if (key) variables.push({ name: key, value });
  }
  return variables;
}

export type { JenkinsClient };
export { extractParameters, normalizeUrl };

export function redactXmlSecrets(xml: string): string {
  return xml
    .replace(/(<(?:password|token|secret|apiToken)>)([\s\S]*?)(<\/(?:password|token|secret|apiToken)>)/gi, '$1***$3')
    .replace(/(credentialsId\s*[=:]\s*)(["']?)([^"'\s<>]+)(\2)/gi, '$1$2***$4')
    .replace(/(<credentialsId>)([\s\S]*?)(<\/credentialsId>)/gi, '$1***$3');
}

export async function getJobConfig(
  ctx: AppContext,
  environment: EnvironmentConfig,
  options: { job: string; redactSecrets: boolean; maxBytes: number },
) {
  const client = ctx.environments.client(environment);
  const response = await client.fetch(`${jobPath(options.job)}/config.xml`);
  const truncated = response.body.length > options.maxBytes;
  const raw = truncated ? response.body.slice(0, options.maxBytes) : response.body;
  return {
    job: options.job,
    format: 'xml' as const,
    xml: options.redactSecrets ? redactXmlSecrets(raw) : raw,
    redacted: options.redactSecrets,
    truncated,
  };
}
