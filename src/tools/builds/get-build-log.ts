import { z } from 'zod';
import type { AppContext } from '../../app.js';
import { getBuildLog } from '../../services/log-service.js';
import { bool, num, resolveEnv, str } from '../shared/context.js';
import { textResult, toErrorResult } from '../shared/result.js';
import type { ToolDefinition } from '../types.js';

const inputSchema = z.object({
  environment: z.string().optional(),
  job: z.string().min(1),
  buildNumber: z.union([z.number().int(), z.string()]).optional().describe('默认 lastBuild'),
  mode: z.enum(['tail', 'range', 'search']).optional().describe('默认 tail'),
  maxBytes: z.number().int().positive().max(1_048_576).optional(),
  start: z.number().int().min(0).optional().describe('range 模式的起始偏移'),
  query: z.string().optional().describe('search 模式的关键字或正则'),
  regex: z.boolean().optional(),
  contextLines: z.number().int().min(0).max(20).optional(),
  maxMatches: z.number().int().positive().max(200).optional(),
  stripAnsi: z.boolean().optional(),
});

export const getBuildLogTool: ToolDefinition = {
  name: 'jenkins_get_build_log',
  title: '构建日志',
  description:
    '读取构建日志：tail 取尾部窗口，range 指定偏移，search 在服务端检索关键字/正则。返回 nextStart 游标，日志很大时用游标继续。',
  toolset: 'builds',
  minMode: 'read-only',
  inputSchema,
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  async handler(args, ctx: AppContext) {
    try {
      const env = resolveEnv(ctx, args);
      const job = str(args, 'job');
      if (!job) return textResult('需要 job 参数');
      const mode = (str(args, 'mode') ?? 'tail') as 'tail' | 'range' | 'search';
      const maxBytes = Math.min(num(args, 'maxBytes', ctx.config.limits.maxLogBytes), ctx.config.limits.maxLogBytes);
      const data = await getBuildLog(ctx, env, {
        job,
        buildNumber: args.buildNumber ?? 'lastBuild',
        mode,
        maxBytes,
        maxScanBytes: ctx.config.limits.maxScanBytes,
        ...(args.start !== undefined && typeof args.start === 'number' ? { start: args.start } : {}),
        ...(str(args, 'query') ? { query: str(args, 'query') } : {}),
        regex: bool(args, 'regex'),
        contextLines: num(args, 'contextLines', 3),
        maxMatches: num(args, 'maxMatches', 20),
        stripAnsi: bool(args, 'stripAnsi', true),
      });

      if (mode === 'search') {
        const matches = (data as { matches: { lineNo: number; line: string }[] }).matches;
        const lines = [`#${data.buildNumber} 日志检索命中 ${matches.length} 处（环境 ${env.name}）`];
        for (const match of matches.slice(0, 10)) {
          lines.push(`- 第 ${match.lineNo} 行：${match.line.trim().slice(0, 200)}`);
        }
        return textResult(lines.join('\n'), { environment: env.name, job, ...data });
      }

      const payload = data as { content: string; truncated: boolean; nextStart: number };
      const lines = [
        `#${data.buildNumber} 日志（${mode}，环境 ${env.name}）${payload.truncated ? '已截断' : ''}`,
        `游标：nextStart=${payload.nextStart}`,
        payload.content,
      ];
      return textResult(lines.join('\n'), { environment: env.name, job, ...data });
    } catch (error) {
      return toErrorResult(error, ctx);
    }
  },
};
