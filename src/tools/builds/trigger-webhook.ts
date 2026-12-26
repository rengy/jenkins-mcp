import { z } from 'zod';
import type { AppContext } from '../../app.js';
import { triggerWebhook } from '../../services/webhook-service.js';
import { bool, num, resolveEnv, str } from '../shared/context.js';
import { textResult, toErrorResult } from '../shared/result.js';
import type { ToolDefinition } from '../types.js';

const inputSchema = z.object({
  environment: z.string().optional(),
  job: z.string().min(1).describe('Jenkins 任务 fullName，仅用于拼接 webhook 端点；不是 GitLab 项目路径'),
  repositoryUrl: z
    .string()
    .min(1)
    .describe(
      '当前被推送仓库的 Git clone 地址，支持 HTTP(S)、ssh:// 与 git@host:path；原样写入 repository.url 并用于解析仓库路径',
    ),
  gitlabBaseUrl: z
    .string()
    .min(1)
    .optional()
    .describe('GitLab Web 根地址；仅当 repositoryUrl 为 SSH 时必填，用于生成 HTTP/Web 地址；仅本次调用生效'),
  sshRepositoryUrl: z
    .string()
    .min(1)
    .optional()
    .describe('可选的 SSH clone 地址，用于覆盖自动派生的 git_ssh_url；仓库路径必须与 repositoryUrl 一致'),
  projectId: z.number().int().positive().describe('GitLab 项目 ID，不是 Jenkins job 编号'),
  pathWithNamespace: z
    .string()
    .min(1)
    .optional()
    .describe('GitLab 项目路径 group/subgroup/project；省略时由 repositoryUrl 解析，传入时必须一致'),
  branch: z.string().optional().describe('当前被推送仓库的分支名；与 ref 二选一，同时传入时必须一致'),
  ref: z
    .string()
    .optional()
    .describe('完整 Git ref，如 refs/heads/master；优先于 branch，与 branch 同时传入时必须一致'),
  commitSha: z.string().optional().describe('模拟的提交 SHA，默认随机 40 位'),
  userName: z.string().optional().describe('payload 里的 user_name，同时作为构建关联键'),
  extraPayload: z
    .record(z.string(), z.unknown())
    .optional()
    .describe('深合并进 payload 的其他字段；核心仓库字段不允许改写成不同值'),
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
      const repositoryUrl = str(args, 'repositoryUrl');
      if (!repositoryUrl) return textResult('需要 repositoryUrl 参数');
      const projectId = args.projectId;
      if (typeof projectId !== 'number') return textResult('需要 projectId 参数');
      const data = await triggerWebhook(ctx, env, {
        job,
        repositoryUrl,
        ...(str(args, 'gitlabBaseUrl') ? { gitlabBaseUrl: str(args, 'gitlabBaseUrl') as string } : {}),
        ...(str(args, 'sshRepositoryUrl') ? { sshRepositoryUrl: str(args, 'sshRepositoryUrl') as string } : {}),
        projectId,
        ...(str(args, 'ref') ? { ref: str(args, 'ref') as string } : {}),
        ...(str(args, 'branch') ? { branch: str(args, 'branch') as string } : {}),
        ...(str(args, 'commitSha') ? { commitSha: str(args, 'commitSha') as string } : {}),
        ...(str(args, 'userName') ? { userName: str(args, 'userName') as string } : {}),
        ...(str(args, 'pathWithNamespace') ? { pathWithNamespace: str(args, 'pathWithNamespace') as string } : {}),
        ...(args.extraPayload && typeof args.extraPayload === 'object'
          ? { extraPayload: args.extraPayload as Record<string, unknown> }
          : {}),
        dryRun: bool(args, 'dryRun'),
        waitForBuildMs: num(args, 'waitForBuildMs', 0),
      });

      if (data.dryRun) {
        const payload = data.payload ?? {};
        const repository = (payload.repository ?? {}) as Record<string, unknown>;
        const project = (payload.project ?? {}) as Record<string, unknown>;
        return textResult(
          [
            `dryRun：将 POST ${data.endpoint}`,
            `repository.url：${String(repository.url ?? '')}`,
            `project.path_with_namespace：${String(project.path_with_namespace ?? '')}`,
            `project.web_url：${String(project.web_url ?? '')}`,
            `repository.git_ssh_url：${String(repository.git_ssh_url ?? '')}`,
            `ref：${String(payload.ref ?? '')}`,
            `projectId：${String(project.id ?? '')}`,
            `headers：${Object.keys(data.headers ?? {}).join(', ')}`,
            `commitSha：${String(payload.after ?? '')}`,
            `payloadHash：${data.payloadHash ?? ''}`,
            ...data.warnings.map((warning) => `注意：${warning}`),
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
