import { z } from 'zod';
import type { AppContext } from '../../app.js';
import { cancelQueueItem } from '../../services/write-service.js';
import { resolveEnv } from '../shared/context.js';
import { textResult, toErrorResult } from '../shared/result.js';
import type { ToolDefinition } from '../types.js';

const inputSchema = z.object({
  environment: z.string().optional(),
  queueId: z.number().int().positive().describe('来自 jenkins_list_queue'),
});

export const cancelQueueItemTool: ToolDefinition = {
  name: 'jenkins_cancel_queue_item',
  title: '取消排队',
  description: '取消一个尚未开始执行的排队条目；已开跑的构建请用 jenkins_stop_build。',
  toolset: 'queue',
  minMode: 'standard',
  inputSchema,
  annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
  async handler(args, ctx: AppContext) {
    try {
      const env = resolveEnv(ctx, args);
      const queueId = args.queueId;
      if (typeof queueId !== 'number') return textResult('需要 queueId 参数');
      const data = await cancelQueueItem(ctx, env, queueId);
      return textResult(`已取消排队条目 ${data.queueId}（${env.name}）`, { environment: env.name, ...data });
    } catch (error) {
      return toErrorResult(error, ctx);
    }
  },
};
