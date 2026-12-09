import { z } from 'zod';
import type { AppContext } from '../../app.js';
import { getBuild } from '../../services/build-service.js';
import { arr, resolveEnv, str } from '../shared/context.js';
import { textResult, toErrorResult } from '../shared/result.js';
import type { ToolDefinition } from '../types.js';

const inputSchema = z.object({
  environment: z.string().optional(),
  job: z.string().min(1),
  buildNumber: z.union([z.number().int(), z.string()]).optional().describe('默认 lastBuild'),
  include: z.array(z.enum(['causes', 'parameters', 'changes', 'artifacts'])).optional(),
});

export const getBuildTool: ToolDefinition = {
  name: 'jenkins_get_build',
  title: '构建详情',
  description: '读取单次构建的结果、耗时、触发原因、参数、变更集与产物清单。',
  toolset: 'builds',
  minMode: 'read-only',
  inputSchema,
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  async handler(args, ctx: AppContext) {
    try {
      const env = resolveEnv(ctx, args);
      const job = str(args, 'job');
      if (!job) return textResult('需要 job 参数');
      const data = await getBuild(ctx, env, {
        job,
        buildNumber: args.buildNumber ?? 'lastBuild',
        include: arr<'causes' | 'parameters' | 'changes' | 'artifacts'>(args, 'include', ['causes', 'parameters']),
      });
      const causes = Array.isArray(data.causes) ? (data.causes as { description?: string }[]) : [];
      const lines = [
        `#${data.number ?? '?'} ${data.result ?? (data.building ? '运行中' : '未知')} · ${data.timestamp ?? ''} · 耗时 ${data.durationMs ?? '-'}ms`,
        causes.length > 0 ? `触发：${causes.map((cause) => cause.description ?? '').join('; ')}` : '',
      ].filter(Boolean);
      return textResult(lines.join('\n'), { environment: env.name, job, ...data });
    } catch (error) {
      return toErrorResult(error, ctx);
    }
  },
};
