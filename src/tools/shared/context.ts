import type { AppContext } from '../../app.js';
import type { EnvironmentConfig } from '../../config/schema.js';

export function resolveEnv(ctx: AppContext, args: Record<string, unknown>): EnvironmentConfig {
  return ctx.environments.resolve({
    environment: typeof args.environment === 'string' ? args.environment : undefined,
  });
}

export function str(args: Record<string, unknown>, key: string): string | undefined {
  const value = args[key];
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

export function num(args: Record<string, unknown>, key: string, fallback: number): number {
  const value = args[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

export function bool(args: Record<string, unknown>, key: string, fallback = false): boolean {
  const value = args[key];
  return typeof value === 'boolean' ? value : fallback;
}

export function arr<T extends string>(args: Record<string, unknown>, key: string, fallback: T[]): T[] {
  const value = args[key];
  return Array.isArray(value) ? (value.filter((item) => typeof item === 'string') as T[]) : fallback;
}
