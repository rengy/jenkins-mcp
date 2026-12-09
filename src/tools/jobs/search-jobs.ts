import { z } from 'zod';
import type { AppContext } from '../../app.js';
import { searchJobs } from '../../services/job-service.js';
import { arr, bool, num, resolveEnv, str } from '../shared/context.js';
import { textResult, toErrorResult } from '../shared/result.js';
import type { ToolDefinition } from '../types.js';

const inputSchema = z.object({
  environment: z.string().optional(),
  query: z.string().min(1).describe('关键字或正则'),
  fields: z
    .array(z.enum(['name', 'description']))
    .optional()
    .describe('匹配字段，默认 name'),
  regex: z.boolean().optional(),
  limit: z.number().int().positive().max(200).optional(),
  offset: z.number().int().min(0).optional(),
});

export const searchJobsTool: ToolDefinition = {
  name: 'jenkins_search_jobs',
  title: '搜索任务',
  description: '按任务名（可选描述）关键字或正则搜索任务，递归覆盖所有文件夹。',
  toolset: 'jobs',
  minMode: 'read-only',
  inputSchema,
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  async handler(args, ctx: AppContext) {
    try {
      const env = resolveEnv(ctx, args);
      const query = str(args, 'query');
      if (!query) {
        return textResult('search 需要 query 参数');
      }
      const limit = Math.min(num(args, 'limit', 50), ctx.config.limits.maxListItems);
      const data = await searchJobs(ctx, env, {
        query,
        fields: arr<'name' | 'description'>(args, 'fields', ['name']),
        regex: bool(args, 'regex'),
        limit,
        offset: num(args, 'offset', 0),
      });
      const lines = [`命中 ${data.total} 个任务，返回 ${data.items.length} 个（环境 ${env.name}）`];
      for (const item of data.items.slice(0, 20)) lines.push(`- ${item.fullName} [${item.type}]`);
      return textResult(lines.join('\n'), { environment: env.name, ...data });
    } catch (error) {
      return toErrorResult(error, ctx);
    }
  },
};
