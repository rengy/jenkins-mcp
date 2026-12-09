import type { AppContext } from '../app.js';
import type { EnvironmentConfig } from '../config/schema.js';
import { paginate } from '../infra/async.js';
import { extractCauses, extractParameters, mapBuildSummary, normalizeUrl, type RawBuild } from '../jenkins/dto.js';
import { JenkinsError } from '../jenkins/errors.js';
import { buildPath, jobPath, parseBuildRef } from '../jenkins/paths.js';

function query(path: string, tree: string): string {
  return `${path}/api/json?tree=${encodeURIComponent(tree)}`;
}

export interface ListBuildsOptions {
  job: string;
  limit: number;
  offset: number;
  result?: 'SUCCESS' | 'FAILURE' | 'UNSTABLE' | 'ABORTED' | 'IN_PROGRESS';
  since?: string;
  until?: string;
  includeParameters: boolean;
}

const BUILD_LIST_TREE = (includeParameters: boolean): string =>
  `builds[number,result,building,timestamp,duration,displayName,url${
    includeParameters ? ',actions[_class,parameters[name,value]]' : ''
  }]{0,200}`;

export async function listBuilds(ctx: AppContext, environment: EnvironmentConfig, options: ListBuildsOptions) {
  const client = ctx.environments.client(environment);
  const data = await client.fetchJson<{ builds?: RawBuild[] }>(
    query(jobPath(options.job), BUILD_LIST_TREE(options.includeParameters)),
  );

  let builds = data.builds ?? [];
  if (options.result) {
    if (options.result === 'IN_PROGRESS') {
      builds = builds.filter((build) => build.building);
    } else {
      builds = builds.filter((build) => build.result === options.result);
    }
  }
  const since = options.since ? Date.parse(options.since) : undefined;
  const until = options.until ? Date.parse(options.until) : undefined;
  if (since !== undefined && Number.isFinite(since)) {
    builds = builds.filter((build) => (build.timestamp ?? 0) >= since);
  }
  if (until !== undefined && Number.isFinite(until)) {
    builds = builds.filter((build) => (build.timestamp ?? 0) <= until);
  }

  const page = paginate(builds, options.limit, options.offset);
  return {
    items: page.items.map((build) => ({
      ...mapBuildSummary(build, environment.baseUrl, ctx.config.timezone),
      ...(options.includeParameters ? { parameters: extractParameters(build.actions) } : {}),
    })),
    total: page.total,
    hasMore: page.hasMore,
    ...(page.nextOffset ? { nextOffset: page.nextOffset } : {}),
  };
}

const BUILD_DETAIL_TREE =
  'number,result,building,timestamp,duration,estimatedDuration,displayName,description,url,' +
  'actions[_class,parameters[name,value],causes[_class,shortDescription,userId,userName]],' +
  'changeSet[items[commitId,msg,author[fullName]]],artifacts[fileName,relativePath]';

export async function getBuild(
  ctx: AppContext,
  environment: EnvironmentConfig,
  options: { job: string; buildNumber: unknown; include: ('causes' | 'parameters' | 'changes' | 'artifacts')[] },
) {
  const client = ctx.environments.client(environment);
  const build = parseBuildRef(options.buildNumber);
  const data = await client.fetchJson<RawBuild>(query(buildPath(options.job, build), BUILD_DETAIL_TREE));

  const payload: Record<string, unknown> = {
    number: data.number ?? null,
    result: data.result ?? null,
    building: Boolean(data.building),
    url: normalizeUrl(data.url, environment.baseUrl),
    timestamp: mapBuildSummary(data, environment.baseUrl, ctx.config.timezone).timestamp,
    durationMs: data.duration && data.duration > 0 ? data.duration : null,
    estimatedDurationMs: data.estimatedDuration && data.estimatedDuration > 0 ? data.estimatedDuration : null,
    displayName: data.displayName ?? null,
    description: data.description ?? null,
  };

  if (options.include.includes('causes')) payload.causes = extractCauses(data.actions);
  if (options.include.includes('parameters')) payload.parameters = extractParameters(data.actions);
  if (options.include.includes('changes')) {
    payload.changes = (data.changeSet?.items ?? []).map((item) => ({
      commitId: item.commitId ?? null,
      message: item.msg ?? null,
      author: item.author?.fullName ?? null,
    }));
  }
  if (options.include.includes('artifacts')) {
    payload.artifacts = (data.artifacts ?? []).map((artifact) => ({
      fileName: artifact.fileName ?? null,
      relativePath: artifact.relativePath ?? null,
      url: artifact.relativePath
        ? normalizeUrl(
            `${jobPath(options.job)}/${data.number ?? build}/artifact/${artifact.relativePath}`,
            environment.baseUrl,
          )
        : null,
    }));
  }
  return payload;
}

export async function getStages(
  ctx: AppContext,
  environment: EnvironmentConfig,
  options: { job: string; buildNumber: unknown },
) {
  const client = ctx.environments.client(environment);
  const build = parseBuildRef(options.buildNumber);
  try {
    const data = await client.fetchJson<{
      status?: string;
      stages?: {
        id?: string;
        name?: string;
        status?: string;
        startTimeMillis?: number;
        endTimeMillis?: number;
        durationMillis?: number;
        pauseDurationMillis?: number;
      }[];
    }>(`${buildPath(options.job, build)}/wfapi/describe`);
    return {
      supported: true,
      status: data.status ?? null,
      stages: (data.stages ?? []).map((stage) => ({
        id: stage.id ?? null,
        name: stage.name ?? '',
        status: stage.status ?? null,
        startTime: stage.startTimeMillis ? new Date(stage.startTimeMillis).toISOString() : null,
        endTime: stage.endTimeMillis ? new Date(stage.endTimeMillis).toISOString() : null,
        durationMs: stage.durationMillis ?? null,
        pauseDurationMs: stage.pauseDurationMillis ?? null,
      })),
    };
  } catch (error) {
    if (error instanceof JenkinsError && error.httpStatus === 404) {
      return {
        supported: false,
        status: null,
        stages: [],
        reason: '该环境未安装 workflow-api 插件，或该任务不是 Pipeline',
        hint: '可改用 jenkins_get_build_log 的 search 模式定位失败步骤',
      };
    }
    throw error;
  }
}

export async function getTests(
  ctx: AppContext,
  environment: EnvironmentConfig,
  options: { job: string; buildNumber: unknown; onlyFailures: boolean; limit: number },
) {
  const client = ctx.environments.client(environment);
  const build = parseBuildRef(options.buildNumber);
  try {
    const data = await client.fetchJson<{
      total?: number;
      passCount?: number;
      failCount?: number;
      skipCount?: number;
      duration?: number;
      suites?: {
        name?: string;
        cases?: {
          name?: string;
          status?: string;
          duration?: number;
          errorDetails?: string;
          errorStackTrace?: string;
        }[];
      }[];
    }>(`${buildPath(options.job, build)}/testReport/api/json`);

    const cases = (data.suites ?? []).flatMap((suite) =>
      (suite.cases ?? [])
        .filter((testCase) => !options.onlyFailures || testCase.status === 'FAILED' || testCase.status === 'REGRESSION')
        .map((testCase) => ({
          suite: suite.name ?? '',
          name: testCase.name ?? '',
          status: testCase.status ?? 'UNKNOWN',
          durationMs: testCase.duration ?? null,
          errorDetails: testCase.errorDetails ?? null,
        })),
    );

    return {
      supported: true,
      total: data.total ?? cases.length,
      passed: data.passCount ?? 0,
      failed: data.failCount ?? 0,
      skipped: data.skipCount ?? 0,
      durationMs: data.duration ?? null,
      cases: cases.slice(0, options.limit),
      order: 'suite-order',
    };
  } catch (error) {
    if (error instanceof JenkinsError && error.httpStatus === 404) {
      return {
        supported: false,
        reason: '该构建没有测试报告（未安装 junit 插件，或没有归档测试结果）',
      };
    }
    throw error;
  }
}
