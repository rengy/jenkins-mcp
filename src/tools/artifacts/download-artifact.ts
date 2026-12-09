import { z } from 'zod';
import type { AppContext } from '../../app.js';
import { downloadArtifact } from '../../services/artifact-service.js';
import { resolveEnv, str } from '../shared/context.js';
import { textResult, toErrorResult } from '../shared/result.js';
import type { ToolDefinition } from '../types.js';

const inputSchema = z.object({
  environment: z.string().optional(),
  job: z.string().min(1),
  buildNumber: z.union([z.number().int(), z.string()]).optional(),
  relativePath: z.string().min(1).describe('来自 list_artifacts'),
  saveTo: z.string().optional().describe('落盘路径（相对 downloadDir 或绝对路径，需在允许目录内）'),
});

export const downloadArtifactTool: ToolDefinition = {
  name: 'jenkins_download_artifact',
  title: '下载产物',
  description: '下载产物。传 saveTo 落盘（受允许目录限制），否则返回 base64（≤5 MiB）。返回 sha256 便于校验。',
  toolset: 'artifacts',
  minMode: 'read-only',
  inputSchema,
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  async handler(args, ctx: AppContext) {
    try {
      const env = resolveEnv(ctx, args);
      const job = str(args, 'job');
      const relativePath = str(args, 'relativePath');
      if (!job || !relativePath) return textResult('需要 job 与 relativePath 参数');
      const data = await downloadArtifact(ctx, env, {
        job,
        buildNumber: args.buildNumber ?? 'lastBuild',
        relativePath,
        ...(str(args, 'saveTo') ? { saveTo: str(args, 'saveTo') as string } : {}),
        maxBytes: ctx.config.limits.maxArtifactMb * 1024 * 1024,
      });
      const lines = [
        `${data.fileName} 下载完成（${data.sizeBytes} 字节，sha256=${data.sha256.slice(0, 16)}…）`,
        data.savedTo ? `已保存到 ${data.savedTo}` : '已返回 base64 内容',
      ];
      return textResult(lines.join('\n'), { environment: env.name, job, ...data });
    } catch (error) {
      return toErrorResult(error, ctx);
    }
  },
};
