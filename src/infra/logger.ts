import type { LogFormat, LogLevel } from '../config/schema.js';
import { redactText } from './redact.js';

const LEVELS: Record<LogLevel, number> = { trace: 10, debug: 20, info: 30, warn: 40, error: 50 };

export interface Logger {
  trace(event: string, fields?: Record<string, unknown>): void;
  debug(event: string, fields?: Record<string, unknown>): void;
  info(event: string, fields?: Record<string, unknown>): void;
  warn(event: string, fields?: Record<string, unknown>): void;
  error(event: string, fields?: Record<string, unknown>): void;
}

export interface LoggerOptions {
  level: LogLevel;
  format: LogFormat;
}

function stringify(fields: Record<string, unknown> | undefined): string {
  if (!fields) return '';
  const parts: string[] = [];
  for (const [key, value] of Object.entries(fields)) {
    if (value === undefined) continue;
    const rendered = typeof value === 'string' ? value : JSON.stringify(value);
    parts.push(`${key}=${redactText(String(rendered))}`);
  }
  return parts.length > 0 ? ` ${parts.join(' ')}` : '';
}

export function createLogger(options: LoggerOptions): Logger {
  const threshold = LEVELS[options.level];

  const emit = (level: LogLevel, event: string, fields?: Record<string, unknown>): void => {
    if (LEVELS[level] < threshold) return;
    const time = new Date().toISOString();
    if (options.format === 'pretty') {
      process.stderr.write(`${time} ${level.toUpperCase().padEnd(5)} ${event}${stringify(fields)}\n`);
      return;
    }
    const line = JSON.stringify({ time, level, event, ...fields });
    process.stderr.write(`${redactText(line)}\n`);
  };

  return {
    trace: (event, fields) => emit('trace', event, fields),
    debug: (event, fields) => emit('debug', event, fields),
    info: (event, fields) => emit('info', event, fields),
    warn: (event, fields) => emit('warn', event, fields),
    error: (event, fields) => emit('error', event, fields),
  };
}

export function silentLogger(): Logger {
  return {
    trace: () => {},
    debug: () => {},
    info: () => {},
    warn: () => {},
    error: () => {},
  };
}
