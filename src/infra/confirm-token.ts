import { createHmac, timingSafeEqual } from 'node:crypto';

export interface ConfirmPayload {
  environment: string;
  job: string;
  paramsHash: string;
}

export interface ConfirmToken {
  token: string;
  expiresAt: string;
}

function sign(secret: string, body: string): string {
  return createHmac('sha256', secret).update(body).digest('base64url');
}

function encode(payload: Record<string, unknown>): string {
  return Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
}

export function paramsHash(params: Record<string, unknown>): string {
  const sorted = Object.keys(params)
    .sort()
    .map((key) => [key, params[key]]);
  return createHmac('sha256', 'params').update(JSON.stringify(sorted)).digest('base64url').slice(0, 32);
}

export function createConfirmToken(secret: string, payload: ConfirmPayload, ttlMs = 120_000): ConfirmToken {
  const expiresAt = Date.now() + ttlMs;
  const body = encode({ ...payload, exp: expiresAt });
  return { token: `${body}.${sign(secret, body)}`, expiresAt: new Date(expiresAt).toISOString() };
}

export function verifyConfirmToken(
  secret: string,
  token: string,
  expected: ConfirmPayload,
): { ok: true } | { ok: false; reason: string } {
  const [body, signature] = token.split('.');
  if (!body || !signature) return { ok: false, reason: '令牌格式不正确' };
  const expectedSignature = Buffer.from(sign(secret, body));
  const actualSignature = Buffer.from(signature);
  if (expectedSignature.length !== actualSignature.length || !timingSafeEqual(expectedSignature, actualSignature)) {
    return { ok: false, reason: '令牌签名不匹配' };
  }
  let payload: Record<string, unknown>;
  try {
    payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as Record<string, unknown>;
  } catch {
    return { ok: false, reason: '令牌内容无法解析' };
  }
  if (typeof payload.exp !== 'number' || payload.exp < Date.now()) {
    return { ok: false, reason: '令牌已过期，请重新发起确认' };
  }
  if (
    payload.environment !== expected.environment ||
    payload.job !== expected.job ||
    payload.paramsHash !== expected.paramsHash
  ) {
    return { ok: false, reason: '令牌与本次请求的环境/任务/参数不一致' };
  }
  return { ok: true };
}
