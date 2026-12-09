import { z } from 'zod';
import type { AppContext } from '../../app.js';
import { stopBuild } from '../../services/write-service.js';
import { resolveEnv, str } from '../shared/context.js';
import { textResult, toErrorResult } from '../shared/result.js';
import type { ToolDefinition } from '../types.js';

const inputSchema = z.object({
  environment: z.string().optional(),
  job: z.string().min(1),
  buildNumber: z.number().int().min(0).describe('必须是具体构建号'),
  reason: z.string().optional().describe('仅用于审计记录'),
});

export const stopBuildTool: ToolDefinition = {
  name: 'jenkins_stop_build',
  title: '停止构建',
  description:
    '停止正在运行的构建：先确认构建确实在跑，再下发停止，并回报停止后的状态。已结束的构建返回 BUILD_NOT_RUNNING。',
  toolset: 'builds',
  minMode: 'standard',
  inputSchema,
  annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
  async handler(args, ctx: AppContext) {
    try {
      const env = resolveEnv(ctx, args);
      const job = str(args, 'job');
      const buildNumber = args.buildNumber;
      if (!job || typeof buildNumber !== 'number') return textResult('需要 job 与 buildNumber 参数');
      if (str(args, 'reason'))
        ctx.logger.info('audit.stop', { environment: env.name, job, buildNumber, reason: str(args, 'reason') });
      const data = await stopBuild(ctx, env, { job, buildNumber });
      const lines = [
        `已下发停止 ${job} #${data.buildNumber}（${env.name}）`,
        data.buildingAfter ? '构建仍在收尾，稍后再查状态' : `当前结果：${data.result ?? 'unknown'}`,
      ];
      return textResult(lines.join('\n'), { environment: env.name, job, ...data });
    } catch (error) {
      return toErrorResult(error, ctx);
    }
  },
};
