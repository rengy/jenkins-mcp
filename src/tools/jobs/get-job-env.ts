import { z } from 'zod';
import type { AppContext } from '../../app.js';
import { getJobEnv } from '../../services/job-service.js';
import { arr, resolveEnv, str } from '../shared/context.js';
import { textResult, toErrorResult } from '../shared/result.js';
import type { ToolDefinition } from '../types.js';

const inputSchema = z.object({
  environment: z.string().optional(),
  job: z.string().min(1),
  buildNumber: z.union([z.number().int(), z.string()]).optional().describe('构建号或 lastBuild 等关键字'),
  sources: z
    .array(z.enum(['parameters', 'injected', 'jobConfig', 'system']))
    .optional()
    .describe('默认 parameters + injected'),
  includeValues: z.boolean().optional(),
});

export const getJobEnvTool: ToolDefinition = {
  name: 'jenkins_get_job_env',
  title: '任务环境变量',
  description:
    '读取任务的环境变量：构建参数定义、构建注入变量、任务配置中的 envVars。取不到的来源会返回 supported:false 说明原因，不会编造。',
  toolset: 'jobs',
  minMode: 'read-only',
  inputSchema,
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  async handler(args, ctx: AppContext) {
    try {
      const env = resolveEnv(ctx, args);
      const job = str(args, 'job');
      if (!job) return textResult('需要 job 参数');
      const sources = arr<'parameters' | 'injected' | 'jobConfig' | 'system'>(args, 'sources', [
        'parameters',
        'injected',
      ]);
      const data = await getJobEnv(ctx, env, {
        job,
        ...(args.buildNumber !== undefined ? { buildNumber: args.buildNumber } : {}),
        sources,
      });
      const includeValues = args.includeValues !== false;
      const lines = [`${job} 的环境变量（环境 ${env.name}）`];
      for (const source of data.sources) {
        if (!source.supported) {
          lines.push(`- ${source.source}: 不可用 — ${source.reason ?? '未知原因'}`);
          continue;
        }
        lines.push(`- ${source.source}: ${source.variables.length} 个变量`);
        if (includeValues) {
          for (const variable of source.variables.slice(0, 20)) {
            lines.push(`  · ${variable.name}=${variable.value ?? ''}`);
          }
        }
      }
      return textResult(lines.join('\n'), {
        environment: env.name,
        job: job,
        buildNumber: data.buildNumber,
        sources: data.sources,
        ...(includeValues ? { merged: data.merged } : {}),
      });
    } catch (error) {
      return toErrorResult(error, ctx);
    }
  },
};
