import { z } from 'zod';
import type { AppContext } from '../../app.js';
import { listQueue } from '../../services/queue-service.js';
import { num, resolveEnv } from '../shared/context.js';
import { textResult, toErrorResult } from '../shared/result.js';
import type { ToolDefinition } from '../types.js';

const inputSchema = z.object({
  environment: z.string().optional(),
  limit: z.number().int().positive().max(200).optional(),
});

export const listQueueTool: ToolDefinition = {
  name: 'jenkins_list_queue',
  title: '构建队列',
  description: '列出排队中的构建，含阻塞原因（why）、是否卡住与已排队时长。',
  toolset: 'queue',
  minMode: 'read-only',
  inputSchema,
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  async handler(args, ctx: AppContext) {
    try {
      const env = resolveEnv(ctx, args);
      const data = await listQueue(ctx, env, { limit: num(args, 'limit', 50) });
      const lines = [`队列共 ${data.total} 项（环境 ${env.name}）`];
      for (const item of data.items.slice(0, 20)) {
        lines.push(`- #${item.id ?? '?'} ${item.taskName ?? ''}：${item.why ?? ''}`);
      }
      return textResult(lines.join('\n'), { environment: env.name, ...data });
    } catch (error) {
      return toErrorResult(error, ctx);
    }
  },
};
