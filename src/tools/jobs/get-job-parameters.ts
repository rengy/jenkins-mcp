import { z } from 'zod';
import type { AppContext } from '../../app.js';
import { getJobParameters } from '../../services/job-service.js';
import { resolveEnv, str } from '../shared/context.js';
import { textResult, toErrorResult } from '../shared/result.js';
import type { ToolDefinition } from '../types.js';

const inputSchema = z.object({
  environment: z.string().optional(),
  job: z.string().min(1),
});

export const getJobParametersTool: ToolDefinition = {
  name: 'jenkins_get_job_parameters',
  title: '任务参数定义',
  description: '读取任务的构建参数定义（名称、类型、默认值、可选值），触发前用来校验参数。',
  toolset: 'jobs',
  minMode: 'read-only',
  inputSchema,
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  async handler(args, ctx: AppContext) {
    try {
      const env = resolveEnv(ctx, args);
      const job = str(args, 'job');
      if (!job) return textResult('需要 job 参数');
      const data = await getJobParameters(ctx, env, job);
      const lines = data.parameterized
        ? [
            `${job} 有 ${data.parameters.length} 个参数`,
            ...data.parameters.map(
              (p) => `- ${p.name}: ${p.type}${p.defaultValue !== null ? ` = ${String(p.defaultValue)}` : ''}`,
            ),
          ]
        : [`${job} 没有构建参数`];
      return textResult(lines.join('\n'), { environment: env.name, ...data });
    } catch (error) {
      return toErrorResult(error, ctx);
    }
  },
};
