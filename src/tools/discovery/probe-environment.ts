import { z } from 'zod';
import type { AppContext } from '../../app.js';
import { probeEnvironment } from '../../services/probe-service.js';
import { textResult, toErrorResult } from '../shared/result.js';
import type { ToolDefinition } from '../types.js';

const inputSchema = z.object({
  environment: z.string().optional().describe('环境名；省略时使用默认环境'),
  deep: z.boolean().optional().describe('true 时额外探测 Pipeline 阶段能力（需要 job 参数）'),
  job: z.string().optional().describe('用于探测 wfapi 的样例任务全名，如 team/app/deploy'),
});

function describe(report: Awaited<ReturnType<typeof probeEnvironment>>): string {
  const lines = [
    `环境 ${report.environment} 可达：Jenkins ${report.jenkinsVersion}（profile=${report.profile}），耗时 ${report.latencyMs}ms`,
    `身份：${report.auth.authenticated ? (report.auth.user ?? '已认证') : '未认证'}`,
  ];
  const caps = Object.entries(report.capabilities)
    .map(([key, value]) => `${key}=${value === undefined ? '-' : value ? '✓' : '✗'}`)
    .join(' ');
  lines.push(`能力：${caps}`);
  if (report.problems.length > 0) {
    lines.push(`问题（${report.problems.length}）：`);
    for (const problem of report.problems) lines.push(`- ${problem.code}: ${problem.message}`);
  }
  return lines.join('\n');
}

export const probeEnvironmentTool: ToolDefinition = {
  name: 'jenkins_probe_environment',
  title: '探测 Jenkins 环境',
  description:
    '探测一个环境的连通性、版本（X-Jenkins）、当前身份、CSRF 状态与插件能力。返回延迟与问题清单，用于排障与选择环境。',
  toolset: 'discovery',
  minMode: 'read-only',
  inputSchema,
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  async handler(args, ctx: AppContext) {
    try {
      const environment = ctx.environments.resolve({
        environment: typeof args.environment === 'string' ? args.environment : undefined,
      });
      const report = await probeEnvironment(ctx, environment, {
        deep: args.deep === true,
        ...(typeof args.job === 'string' ? { job: args.job } : {}),
      });
      return textResult(describe(report), { ...report });
    } catch (error) {
      return toErrorResult(error, ctx);
    }
  },
};
