import { z } from 'zod';
import type { AppContext } from '../../app.js';
import { triggerBuild } from '../../services/write-service.js';
import { bool, num, resolveEnv, str } from '../shared/context.js';
import { textResult, toErrorResult } from '../shared/result.js';
import type { ToolDefinition } from '../types.js';

const paramValue = z.union([z.string(), z.number(), z.boolean(), z.array(z.string())]);

const inputSchema = z.object({
  environment: z.string().optional(),
  job: z.string().min(1),
  params: z.record(z.string(), paramValue).optional().describe('构建参数，键为参数名'),
  useDefaults: z.boolean().optional().describe('允许对缺失参数使用默认值'),
  dryRun: z.boolean().optional().describe('只校验与预览，不触发构建'),
  waitForStartMs: z.number().int().min(0).max(60_000).optional().describe('等待拿到构建号的时间'),
  confirmToken: z.string().optional().describe('requireConfirm 环境的确认令牌'),
});

export const triggerBuildTool: ToolDefinition = {
  name: 'jenkins_trigger_build',
  title: '触发构建',
  description:
    '触发构建：先校验参数，可 dryRun 预览；需要二次确认的环境会返回 confirmation_required（不触发），带 confirmToken 重试才真正触发。',
  toolset: 'builds',
  minMode: 'standard',
  inputSchema,
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  async handler(args, ctx: AppContext) {
    try {
      const env = resolveEnv(ctx, args);
      const job = str(args, 'job');
      if (!job) return textResult('需要 job 参数');
      const params = (args.params as Record<string, unknown> | undefined) ?? {};
      const data = await triggerBuild(ctx, env, {
        job,
        params,
        useDefaults: bool(args, 'useDefaults'),
        dryRun: bool(args, 'dryRun'),
        waitForStartMs: num(args, 'waitForStartMs', 0),
        ...(str(args, 'confirmToken') ? { confirmToken: str(args, 'confirmToken') as string } : {}),
      });

      if (data.confirmation) {
        return textResult(
          [
            `环境 ${env.name} 需要二次确认，尚未触发：`,
            `任务：${data.confirmation.preview.job}`,
            `参数：${JSON.stringify(data.confirmation.preview.params)}`,
            `请在用户确认后带 confirmToken（${data.confirmation.expiresAt} 前有效）重试。`,
          ].join('\n'),
          { environment: env.name, job, ...data },
        );
      }
      if (data.dryRun) {
        return textResult(
          [
            `dryRun：将调用 ${data.endpoint}（${env.name} / ${job}）`,
            `参数：${JSON.stringify(data.usedParameters)}`,
            ...data.warnings.map((warning) => `注意：${warning}`),
          ].join('\n'),
          { environment: env.name, job, ...data },
        );
      }
      const lines = [`已触发 ${job}（${env.name}）`, data.queueId ? `队列：${data.queueId}` : ''];
      if (data.buildNumber) lines.push(`构建号：#${data.buildNumber}`);
      if (data.warnings.length > 0) lines.push(...data.warnings.map((warning) => `注意：${warning}`));
      return textResult(lines.filter(Boolean).join('\n'), { environment: env.name, job, ...data });
    } catch (error) {
      return toErrorResult(error, ctx);
    }
  },
};
