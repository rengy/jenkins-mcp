import type { CallToolResult } from '@modelcontextprotocol/server';
import type { AppContext } from '../../app.js';
import { JenkinsError, type JenkinsErrorCode } from '../../jenkins/errors.js';

export type ToolTextResult = CallToolResult;

export function textResult(text: string, structuredContent?: Record<string, unknown>): CallToolResult {
  return {
    content: [{ type: 'text', text }],
    ...(structuredContent ? { structuredContent } : {}),
  } as CallToolResult;
}

export function errorResult(
  code: JenkinsErrorCode | string,
  message: string,
  hint?: string,
  retryable = false,
  environment?: string,
): CallToolResult {
  const payload: Record<string, unknown> = { code, message, retryable };
  if (hint) payload.hint = hint;
  if (environment) payload.environment = environment;
  const firstLine = `${code}: ${message}`;
  const text = hint ? `${firstLine}\n提示：${hint}` : firstLine;
  return {
    isError: true,
    content: [{ type: 'text', text }],
    structuredContent: payload,
  } as CallToolResult;
}

export function toErrorResult(error: unknown, ctx: AppContext, environment?: string): CallToolResult {
  if (error instanceof JenkinsError) {
    return errorResult(error.code, error.message, error.hint, error.retryable, error.environment ?? environment);
  }
  const message = error instanceof Error ? error.message : String(error);
  ctx.logger.error('tool.error', { error: message, environment });
  return errorResult('UPSTREAM_ERROR', message, '设置 JENKINS_MCP_LOG_LEVEL=debug 查看细节', false, environment);
}
