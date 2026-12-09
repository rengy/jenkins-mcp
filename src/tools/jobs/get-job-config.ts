import { z } from 'zod';
import type { AppContext } from '../../app.js';
import { getJobConfig } from '../../services/job-service.js';
import { bool, num, resolveEnv, str } from '../shared/context.js';
import { textResult, toErrorResult } from '../shared/result.js';
import type { ToolDefinition } from '../types.js';

const inputSchema = z.object({
  environment: z.string().optional(),
  job: z.string().min(1),
  redactSecrets: z.boolean().optional().describe('默认 true，掩码密码/Token/credentialsId'),
  maxBytes: z.number().int().positive().max(1_048_576).optional(),
});

export const getJobConfigTool: ToolDefinition = {
  name: 'jenkins_get_job_config',
  title: '任务配置 XML',
  description:
    '读取任务配置 XML（需要 Job/ExtendedRead 权限）。默认对密码、Token、credentialsId 脱敏；权限不足时返回 FORBIDDEN。',
  toolset: 'admin',
  minMode: 'full',
  inputSchema,
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  async handler(args, ctx: AppContext) {
    try {
      const env = resolveEnv(ctx, args);
      const job = str(args, 'job');
      if (!job) return textResult('需要 job 参数');
      const data = await getJobConfig(ctx, env, {
        job,
        redactSecrets: bool(args, 'redactSecrets', true),
        maxBytes: num(args, 'maxBytes', 262_144),
      });
      const lines = [
        `${job} 配置（${data.truncated ? '已截断' : '完整'}，${data.redacted ? '已脱敏' : '未脱敏'}）`,
        data.xml.slice(0, 400),
      ];
      return textResult(lines.join('\n'), { environment: env.name, ...data });
    } catch (error) {
      return toErrorResult(error, ctx);
    }
  },
};
