export type JenkinsErrorCode =
  | 'AUTH_FAILED'
  | 'FORBIDDEN'
  | 'CSRF_FAILED'
  | 'NOT_FOUND'
  | 'JOB_NOT_FOUND'
  | 'BUILD_NOT_FOUND'
  | 'CAPABILITY_UNSUPPORTED'
  | 'TOO_LARGE'
  | 'POLICY_DENIED'
  | 'UNKNOWN_PARAM'
  | 'MISSING_REQUIRED_PARAMS'
  | 'NOT_PARAMETERIZED'
  | 'CONFIRM_REQUIRED'
  | 'CONFIRM_INVALID'
  | 'QUEUE_TIMEOUT'
  | 'BUILD_NOT_RUNNING'
  | 'NOT_BUILD_OWNER'
  | 'WEBHOOK_DISABLED'
  | 'WEBHOOK_UNSUPPORTED'
  | 'WEBHOOK_AUTH_FAILED'
  | 'WEBHOOK_BAD_PAYLOAD'
  | 'WEBHOOK_BAD_PARAM'
  | 'WEBHOOK_REDIRECT'
  | 'WEBHOOK_TIMEOUT'
  | 'PATH_NOT_ALLOWED'
  | 'RATE_LIMITED'
  | 'TIMEOUT'
  | 'TLS_ERROR'
  | 'UPSTREAM_ERROR'
  | 'ENV_NOT_FOUND'
  | 'CONFIG_ERROR';

export class JenkinsError extends Error {
  readonly code: JenkinsErrorCode;
  readonly hint?: string;
  readonly retryable: boolean;
  readonly httpStatus?: number;
  readonly environment?: string;

  constructor(
    code: JenkinsErrorCode,
    message: string,
    options: { hint?: string; retryable?: boolean; httpStatus?: number; environment?: string } = {},
  ) {
    super(message);
    this.name = 'JenkinsError';
    this.code = code;
    this.hint = options.hint;
    this.retryable = options.retryable ?? false;
    this.httpStatus = options.httpStatus;
    this.environment = options.environment;
  }

  toPayload(): { code: string; message: string; hint?: string; retryable: boolean; httpStatus?: number } {
    return {
      code: this.code,
      message: this.message,
      ...(this.hint ? { hint: this.hint } : {}),
      retryable: this.retryable,
      ...(this.httpStatus ? { httpStatus: this.httpStatus } : {}),
    };
  }
}

export function mapHttpError(status: number, bodySnippet: string, url: string, environment: string): JenkinsError {
  const snippet = bodySnippet.replace(/\s+/g, ' ').slice(0, 200);
  const looksLikeCrumb = /no valid crumb/i.test(bodySnippet);
  if (status === 401) {
    return new JenkinsError('AUTH_FAILED', '认证失败（401）', {
      hint: `检查 ${environment} 的用户名与 API Token 是否有效、是否过期`,
      environment,
      httpStatus: status,
    });
  }
  if (status === 403 && looksLikeCrumb) {
    return new JenkinsError('CSRF_FAILED', 'CSRF 校验失败（403 No valid crumb）', {
      hint: '改用 API Token 认证；若必须用密码，需要同时携带 crumb 与会话 Cookie',
      httpStatus: status,
      environment,
    });
  }
  if (status === 403) {
    return new JenkinsError('FORBIDDEN', '权限不足（403）', {
      hint: '该账号缺少对应权限（Overall/Read、Job/Read、Job/ExtendedRead 等）',
      httpStatus: status,
      environment,
    });
  }
  if (status === 404) {
    return new JenkinsError('NOT_FOUND', `资源不存在（404）：${url}`, {
      hint: '检查任务全名与环境是否正确',
      httpStatus: status,
      environment,
    });
  }
  if (status === 429) {
    return new JenkinsError('RATE_LIMITED', '被 Jenkins 限流（429）', {
      hint: '稍后重试，或降低并发',
      retryable: true,
      httpStatus: status,
      environment,
    });
  }
  if (status >= 500) {
    return new JenkinsError('UPSTREAM_ERROR', `Jenkins 返回 ${status}`, {
      hint: snippet || undefined,
      retryable: true,
      httpStatus: status,
      environment,
    });
  }
  return new JenkinsError('UPSTREAM_ERROR', `Jenkins 返回 ${status}`, {
    hint: snippet || undefined,
    httpStatus: status,
    environment,
  });
}
