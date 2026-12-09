import { z } from 'zod';
import type { AppContext } from '../../app.js';
import { triggerWebhook } from '../../services/webhook-service.js';
import { bool, num, resolveEnv, str } from '../shared/context.js';
import { textResult, toErrorResult } from '../shared/result.js';
import type { ToolDefinition } from '../types.js';

const inputSchema = z.object({
  environment: z.string().optional(),
  job: z.string().min(1).describe('任务 fullName，用于推导 GitLab webhook 路径'),
  branch: z.string().optional().describe('分支名，默认 master'),
  ref: z.string().optional().describe('完整 ref，如 refs/heads/master；优先于 branch'),
  commitSha: z.string().optional().describe('模拟的提交 SHA，默认随机 40 位'),
  userName: z.string().optional().describe('payload 里的 user_name，同时作为构建关联键'),
  projectId: z.number().int().optional(),
  pathWithNamespace: z.string().optional().describe('GitLab 项目路径，默认取 job'),
  extraPayload: z.record(z.string(), z.unknown()).optional().describe('深合并进 payload'),
  dryRun: z.boolean().optional().describe('只返回将发送的请求'),
  waitForBuildMs: z.number().int().min(0).max(60_000).optional().describe('轮询关联构建号的时间'),
});

export const triggerWebhookTool: ToolDefinition = {
  name: 'jenkins_trigger_webhook',
  title: '通过 GitLab Webhook 触发',
  description:
    '模拟一次 GitLab push 调用任务的 webhook 端点来触发构建。该通道由插件以 SYSTEM 身份执行，可能绕过调用者的 Job/Build 限制，因此默认关闭，需按环境显式开启。',
  toolset: 'builds',
  minMode: 'standard',
  inputSchema,
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  async handler(args, ctx: AppContext) {
    try {
      const env = resolveEnv(ctx, args);
      const job = str(args, 'job');
      if (!job) return textResult('需要 job 参数');
      const data = await triggerWebhook(ctx, env, {
        job,
        ...(str(args, 'ref') ? { ref: str(args, 'ref') as string } : {}),
        ...(str(args, 'branch') ? { branch: str(args, 'branch') as string } : {}),
        ...(str(args, 'commitSha') ? { commitSha: str(args, 'commitSha') as string } : {}),
        ...(str(args, 'userName') ? { userName: str(args, 'userName') as string } : {}),
        ...(typeof args.projectId === 'number' ? { projectId: args.projectId } : {}),
        ...(str(args, 'pathWithNamespace') ? { pathWithNamespace: str(args, 'pathWithNamespace') as string } : {}),
        ...(args.extraPayload && typeof args.extraPayload === 'object'
          ? { extraPayload: args.extraPayload as Record<string, unknown> }
          : {}),
        dryRun: bool(args, 'dryRun'),
        waitForBuildMs: num(args, 'waitForBuildMs', 0),
      });

      if (data.dryRun) {
        return textResult(
          [
            `dryRun：将 POST ${data.endpoint}`,
            `headers：${Object.keys(data.headers ?? {}).join(', ')}`,
            `commitSha：${String((data.payload as Record<string, unknown>)?.after ?? '')}`,
            `payloadHash：${data.payloadHash ?? ''}`,
          ].join('\n'),
          { environment: env.name, job, ...data },
        );
      }

      const lines = [
        `webhook 已接受（HTTP ${data.httpStatus}，环境 ${env.name}）`,
        data.buildNumber !== undefined ? `关联构建：#${data.buildNumber}` : '未等待构建号（waitForBuildMs=0）',
        ...data.warnings.map((warning) => `注意：${warning}`),
      ];
      return textResult(lines.join('\n'), { environment: env.name, job, ...data });
    } catch (error) {
      return toErrorResult(error, ctx);
    }
  },
};
