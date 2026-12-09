const SECRET_KEYS = /^(authorization|token|api_?token|password|secret|crumb|jenkins-crumb|x-jenkins-token)$/i;

export function redactValue(input: unknown): unknown {
  if (Array.isArray(input)) return input.map((item) => redactValue(item));
  if (input && typeof input === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(input as Record<string, unknown>)) {
      out[key] = SECRET_KEYS.test(key) && typeof value === 'string' && value.length > 0 ? '***' : redactValue(value);
    }
    return out;
  }
  return input;
}

/** Masks a secret while keeping a short fingerprint for debugging. */
export function maskSecret(secret: string | undefined): string {
  if (!secret) return '';
  if (secret.length <= 6) return '***';
  return `${secret.slice(0, 4)}***${secret.slice(-2)}`;
}

export function redactText(text: string): string {
  return text.replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]+/gi, '$1***').replace(/(Basic\s+)[A-Za-z0-9+/=]+/gi, '$1***');
}
