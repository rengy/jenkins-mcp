import { z } from 'zod';
import type { AppContext } from '../../app.js';
import { listBuilds } from '../../services/build-service.js';
import { bool, num, resolveEnv, str } from '../shared/context.js';
import { textResult, toErrorResult } from '../shared/result.js';
import type { ToolDefinition } from '../types.js';

const inputSchema = z.object({
  environment: z.string().optional(),
  job: z.string().min(1),
  limit: z.number().int().positive().max(200).optional(),
  offset: z.number().int().min(0).optional(),
  result: z.enum(['SUCCESS', 'FAILURE', 'UNSTABLE', 'ABORTED', 'IN_PROGRESS']).optional(),
  since: z.string().optional().describe('ISO 时间，只返回此时间之后的构建'),
  until: z.string().optional(),
  includeParameters: z.boolean().optional(),
});

export const listBuildsTool: ToolDefinition = {
  name: 'jenkins_list_builds',
  title: '构建记录',
  description: '列出任务的构建记录，支持按结果与时间过滤、分页。',
  toolset: 'builds',
  minMode: 'read-only',
  inputSchema,
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  async handler(args, ctx: AppContext) {
    try {
      const env = resolveEnv(ctx, args);
      const job = str(args, 'job');
      if (!job) return textResult('需要 job 参数');
      const limit = Math.min(num(args, 'limit', 20), ctx.config.limits.maxListItems);
      const data = await listBuilds(ctx, env, {
        job,
        limit,
        offset: num(args, 'offset', 0),
        ...(str(args, 'result') ? { result: str(args, 'result') as 'SUCCESS' } : {}),
        ...(str(args, 'since') ? { since: str(args, 'since') } : {}),
        ...(str(args, 'until') ? { until: str(args, 'until') } : {}),
        includeParameters: bool(args, 'includeParameters'),
      });
      const lines = [`${job} 共 ${data.total} 条构建，返回 ${data.items.length} 条（环境 ${env.name}）`];
      for (const item of data.items.slice(0, 20)) {
        lines.push(
          `- #${item.number ?? '?'} ${item.result ?? (item.building ? '运行中' : '未知')} · ${item.timestamp ?? ''}`,
        );
      }
      return textResult(lines.join('\n'), { environment: env.name, job, ...data });
    } catch (error) {
      return toErrorResult(error, ctx);
    }
  },
};
