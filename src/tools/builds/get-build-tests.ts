import { z } from 'zod';
import type { AppContext } from '../../app.js';
import { getTests } from '../../services/build-service.js';
import { bool, num, resolveEnv, str } from '../shared/context.js';
import { textResult, toErrorResult } from '../shared/result.js';
import type { ToolDefinition } from '../types.js';

const inputSchema = z.object({
  environment: z.string().optional(),
  job: z.string().min(1),
  buildNumber: z.union([z.number().int(), z.string()]).optional(),
  onlyFailures: z.boolean().optional().describe('默认 true'),
  limit: z.number().int().positive().max(500).optional(),
});

export const getBuildTestsTool: ToolDefinition = {
  name: 'jenkins_get_build_tests',
  title: '测试报告',
  description: '读取构建的测试报告（依赖 junit 插件）；没有报告时返回 supported:false。',
  toolset: 'builds',
  minMode: 'read-only',
  inputSchema,
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  async handler(args, ctx: AppContext) {
    try {
      const env = resolveEnv(ctx, args);
      const job = str(args, 'job');
      if (!job) return textResult('需要 job 参数');
      const data = await getTests(ctx, env, {
        job,
        buildNumber: args.buildNumber ?? 'lastBuild',
        onlyFailures: bool(args, 'onlyFailures', true),
        limit: Math.min(num(args, 'limit', 50), ctx.config.limits.maxListItems),
      });
      if (!data.supported) {
        return textResult(`没有测试报告：${data.reason ?? ''}`, { environment: env.name, job, ...data });
      }
      const cases = data.cases ?? [];
      const lines = [
        `测试 ${data.total ?? 0}：通过 ${data.passed ?? 0}，失败 ${data.failed ?? 0}，跳过 ${data.skipped ?? 0}`,
        ...cases.slice(0, 10).map((testCase) => `- [${testCase.suite}] ${testCase.name}: ${testCase.status}`),
      ];
      return textResult(lines.join('\n'), { environment: env.name, job, ...data });
    } catch (error) {
      return toErrorResult(error, ctx);
    }
  },
};
