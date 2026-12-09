import { z } from 'zod';
import type { AppContext } from '../../app.js';
import { getJob } from '../../services/job-service.js';
import { arr, resolveEnv, str } from '../shared/context.js';
import { textResult, toErrorResult } from '../shared/result.js';
import type { ToolDefinition } from '../types.js';

const inputSchema = z.object({
  environment: z.string().optional(),
  job: z.string().min(1).describe('任务 fullName，如 team/app/deploy'),
  include: z
    .array(z.enum(['parameters', 'health', 'scm', 'triggers', 'recentBuilds']))
    .optional()
    .describe('额外返回的片段'),
});

export const getJobTool: ToolDefinition = {
  name: 'jenkins_get_job',
  title: '任务详情',
  description: '读取任务详情：类型、状态、描述、参数、健康度与最近构建。',
  toolset: 'jobs',
  minMode: 'read-only',
  inputSchema,
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  async handler(args, ctx: AppContext) {
    try {
      const env = resolveEnv(ctx, args);
      const job = str(args, 'job');
      if (!job) return textResult('需要 job 参数');
      const data = await getJob(ctx, env, {
        job,
        include: arr<'parameters' | 'health' | 'scm' | 'triggers' | 'recentBuilds'>(args, 'include', [
          'parameters',
          'health',
          'recentBuilds',
        ]),
      });
      const lines = [
        `${data.fullName}（${data.type}）状态 ${data.status}${data.building ? '（构建中）' : ''}`,
        `可构建：${data.buildable ? '是' : '否'}；禁用：${data.disabled ? '是' : '否'}；排队中：${data.inQueue ? '是' : '否'}`,
      ];
      if (Array.isArray(data.parameters) && data.parameters.length > 0) {
        lines.push(`参数：${(data.parameters as { name: string }[]).map((param) => param.name).join(', ')}`);
      }
      if (data.lastBuild && typeof data.lastBuild === 'object') {
        const build = data.lastBuild as { number?: number; result?: string | null; timestamp?: string | null };
        lines.push(`最近构建：#${build.number ?? '?'} ${build.result ?? '运行中'} · ${build.timestamp ?? ''}`);
      }
      return textResult(lines.join('\n'), { environment: env.name, ...data });
    } catch (error) {
      return toErrorResult(error, ctx);
    }
  },
};
