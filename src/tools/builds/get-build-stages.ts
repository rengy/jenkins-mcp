import { z } from 'zod';
import type { AppContext } from '../../app.js';
import { getStages } from '../../services/build-service.js';
import { resolveEnv, str } from '../shared/context.js';
import { textResult, toErrorResult } from '../shared/result.js';
import type { ToolDefinition } from '../types.js';

const inputSchema = z.object({
  environment: z.string().optional(),
  job: z.string().min(1),
  buildNumber: z.union([z.number().int(), z.string()]).optional(),
});

export const getBuildStagesTool: ToolDefinition = {
  name: 'jenkins_get_build_stages',
  title: 'Pipeline 阶段',
  description: '读取 Pipeline 构建的阶段状态（依赖 workflow-api 插件）；不可用时返回 supported:false 与替代建议。',
  toolset: 'builds',
  minMode: 'read-only',
  inputSchema,
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  async handler(args, ctx: AppContext) {
    try {
      const env = resolveEnv(ctx, args);
      const job = str(args, 'job');
      if (!job) return textResult('需要 job 参数');
      const data = await getStages(ctx, env, { job, buildNumber: args.buildNumber ?? 'lastBuild' });
      if (!data.supported) {
        return textResult(`无法读取阶段：${data.reason ?? '不支持'}`, { environment: env.name, job, ...data });
      }
      const lines = [
        `#${args.buildNumber ?? 'lastBuild'} 共 ${data.stages.length} 个阶段，整体 ${data.status ?? '未知'}`,
      ];
      for (const stage of data.stages) lines.push(`- ${stage.name}: ${stage.status} (${stage.durationMs ?? '-'}ms)`);
      return textResult(lines.join('\n'), { environment: env.name, job, ...data });
    } catch (error) {
      return toErrorResult(error, ctx);
    }
  },
};
