import { z } from 'zod';
import type { AppContext } from '../../app.js';
import { listProjects } from '../../services/job-service.js';
import { arr, bool, num, resolveEnv } from '../shared/context.js';
import { textResult, toErrorResult } from '../shared/result.js';
import type { ToolDefinition } from '../types.js';

const inputSchema = z.object({
  environment: z.string().optional().describe('环境名；省略时用默认环境'),
  kinds: z
    .array(z.enum(['view', 'folder', 'job']))
    .optional()
    .describe('只列某几类项目'),
  includeJobCount: z.boolean().optional().describe('统计每个项目的任务数（会多发请求）'),
  limit: z.number().int().positive().max(500).optional(),
});

export const listProjectsTool: ToolDefinition = {
  name: 'jenkins_list_projects',
  title: '列出项目',
  description: '列出视图（view）、文件夹（folder）与顶层任务，用于了解 Jenkins 的组织结构。',
  toolset: 'jobs',
  minMode: 'read-only',
  inputSchema,
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  async handler(args, ctx: AppContext) {
    try {
      const env = resolveEnv(ctx, args);
      const limit = Math.min(num(args, 'limit', 100), ctx.config.limits.maxListItems);
      const kinds = arr<'view' | 'folder' | 'job'>(args, 'kinds', ['view', 'folder', 'job']);
      const data = await listProjects(ctx, env, { kinds, includeJobCount: bool(args, 'includeJobCount') });
      const items = data.items.slice(0, limit);
      const lines = [`共 ${data.items.length} 个项目（环境 ${env.name}）`];
      for (const item of items.slice(0, 15)) {
        lines.push(`- [${item.kind}] ${item.path}${item.jobCount !== undefined ? ` · ${item.jobCount} 个任务` : ''}`);
      }
      return textResult(lines.join('\n'), {
        environment: env.name,
        jenkinsVersion: ctx.lastProbes.get(env.name)?.jenkinsVersion ?? null,
        items,
        total: data.items.length,
      });
    } catch (error) {
      return toErrorResult(error, ctx);
    }
  },
};
