import { z } from 'zod';
import type { AppContext } from '../../app.js';
import { listArtifacts } from '../../services/artifact-service.js';
import { resolveEnv, str } from '../shared/context.js';
import { textResult, toErrorResult } from '../shared/result.js';
import type { ToolDefinition } from '../types.js';

const inputSchema = z.object({
  environment: z.string().optional(),
  job: z.string().min(1),
  buildNumber: z.union([z.number().int(), z.string()]).optional().describe('默认 lastBuild'),
});

export const listArtifactsTool: ToolDefinition = {
  name: 'jenkins_list_artifacts',
  title: '产物清单',
  description: '列出某次构建的产物（文件名、相对路径、下载 URL）。',
  toolset: 'artifacts',
  minMode: 'read-only',
  inputSchema,
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  async handler(args, ctx: AppContext) {
    try {
      const env = resolveEnv(ctx, args);
      const job = str(args, 'job');
      if (!job) return textResult('需要 job 参数');
      const data = await listArtifacts(ctx, env, { job, buildNumber: args.buildNumber ?? 'lastBuild' });
      const lines = [`#${data.buildNumber} 共 ${data.total} 个产物（环境 ${env.name}）`];
      for (const item of data.items.slice(0, 20)) lines.push(`- ${item.relativePath}`);
      return textResult(lines.join('\n'), { environment: env.name, job, ...data });
    } catch (error) {
      return toErrorResult(error, ctx);
    }
  },
};
