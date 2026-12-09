import type { AppContext } from '../app.js';
import type { EnvironmentConfig } from '../config/schema.js';
import { JenkinsError } from '../jenkins/errors.js';

export interface ProbeProblem {
  code: string;
  message: string;
  hint?: string;
}

export interface ProbeReport {
  environment: string;
  baseUrl: string;
  jenkinsVersion: string;
  profile: string;
  sessionId?: string;
  latencyMs: number;
  auth: {
    authenticated: boolean;
    user?: string;
    authorities?: string[];
  };
  capabilities: {
    whoAmI: boolean;
    crumb: boolean;
    pipeline?: boolean;
  };
  problems: ProbeProblem[];
}

export interface ProbeOptions {
  deep?: boolean;
  job?: string;
}

export async function probeEnvironment(
  ctx: AppContext,
  environment: EnvironmentConfig,
  options: ProbeOptions = {},
): Promise<ProbeReport> {
  const client = ctx.environments.client(environment);
  const startedAt = Date.now();
  const problems: ProbeProblem[] = [];

  const version = await client.getVersion();

  const report: ProbeReport = {
    environment: environment.name,
    baseUrl: environment.baseUrl,
    jenkinsVersion: version.version,
    profile: version.profile,
    ...(version.sessionId ? { sessionId: version.sessionId } : {}),
    latencyMs: 0,
    auth: { authenticated: false },
    capabilities: { whoAmI: false, crumb: false },
    problems,
  };

  try {
    const who = await client.whoAmI();
    if (who) {
      report.auth = {
        authenticated: who.authenticated,
        ...(who.name ? { user: who.name } : {}),
        ...(who.authorities.length > 0 ? { authorities: who.authorities } : {}),
      };
      report.capabilities.whoAmI = true;
    } else {
      problems.push({ code: 'CAPABILITY_UNSUPPORTED', message: 'whoAmI 端点不可用（404）' });
    }
  } catch (error) {
    problems.push(toProblem(error, 'whoAmI 不可用'));
  }

  try {
    const crumb = await client.crumbInfo();
    report.capabilities.crumb = crumb.enabled;
    if (!crumb.enabled) {
      problems.push({
        code: 'CAPABILITY_UNSUPPORTED',
        message: 'CSRF 防护未启用（crumbIssuer 404），写操作不需要 crumb',
      });
    }
  } catch (error) {
    problems.push(toProblem(error, 'crumbIssuer 不可用'));
  }

  if (options.deep && options.job) {
    try {
      const path = `/job/${options.job
        .split('/')
        .filter(Boolean)
        .map((segment) => encodeURIComponent(segment))
        .join('/job/')}/wfapi/describe`;
      await client.fetch(path);
      report.capabilities.pipeline = true;
    } catch (error) {
      report.capabilities.pipeline = false;
      problems.push(toProblem(error, 'wfapi 不可用（该实例未装 workflow-api，或任务不是 Pipeline）'));
    }
  }

  report.latencyMs = Date.now() - startedAt;
  ctx.lastProbes.set(environment.name, {
    jenkinsVersion: report.jenkinsVersion,
    profile: report.profile,
    latencyMs: report.latencyMs,
    at: new Date().toISOString(),
    reachable: true,
  });
  return report;
}

function toProblem(error: unknown, context: string): ProbeProblem {
  if (error instanceof JenkinsError) {
    return {
      code: error.code,
      message: `${context}：${error.message}`,
      ...(error.hint ? { hint: error.hint } : {}),
    };
  }
  return { code: 'UPSTREAM_ERROR', message: `${context}：${error instanceof Error ? error.message : String(error)}` };
}
