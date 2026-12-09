import type { AppContext } from '../app.js';
import type { EnvironmentConfig } from '../config/schema.js';
import { JenkinsError } from '../jenkins/errors.js';
import { buildPath, parseBuildRef } from '../jenkins/paths.js';

const ESC = '\\u001b';
const ANSI_RE = new RegExp(`${ESC}\\[[0-9;]*[A-Za-z]`, 'g');
const NOTE_RE = new RegExp(`${ESC}\\[8mha:[\\s\\S]*?${ESC}\\[0m`, 'g');
const NOTE_PREFIX = `${String.fromCharCode(27)}[8mha:`;
const NOTE_SUFFIX = `${String.fromCharCode(27)}[0m`;

export function stripAnsi(text: string): string {
  return text.replace(NOTE_RE, '').replace(ANSI_RE, '');
}

/** Drops a leading console-note fragment when the window started inside one. */
function stripLeadingNoteFragment(text: string): string {
  if (!text.startsWith(NOTE_PREFIX)) return text;
  const end = text.indexOf(NOTE_SUFFIX);
  return end >= 0 ? text.slice(end + NOTE_SUFFIX.length) : text;
}

function truncateTail(text: string, maxChars: number): { content: string; truncated: boolean } {
  if (text.length <= maxChars) return { content: text, truncated: false };
  return { content: text.slice(text.length - maxChars), truncated: true };
}

function truncateHead(text: string, maxChars: number): { content: string; truncated: boolean } {
  if (text.length <= maxChars) return { content: text, truncated: false };
  return { content: text.slice(0, maxChars), truncated: true };
}

function alignToLine(text: string, start: number): string {
  if (start === 0) return text;
  const newline = text.indexOf('\n');
  return newline >= 0 ? text.slice(newline + 1) : '';
}

function hasMoreData(headers: Record<string, string | string[] | undefined>): boolean {
  const raw = headers['x-more-data'];
  const value = Array.isArray(raw) ? raw[0] : raw;
  return value === 'true' || value === '1';
}

function headerNumber(headers: Record<string, string | string[] | undefined>, name: string): number | undefined {
  const raw = headers[name];
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (!value) return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

export interface LogOptions {
  job: string;
  buildNumber: unknown;
  mode: 'tail' | 'range' | 'search';
  maxBytes: number;
  maxScanBytes: number;
  start?: number;
  query?: string;
  regex: boolean;
  contextLines: number;
  maxMatches: number;
  stripAnsi: boolean;
}

export interface LogMatch {
  charOffset: number;
  lineNo: number;
  line: string;
  context: string;
}

export async function getBuildLog(ctx: AppContext, environment: EnvironmentConfig, options: LogOptions) {
  const client = ctx.environments.client(environment);
  const build = parseBuildRef(options.buildNumber);
  const base = `${buildPath(options.job, build)}/logText/progressiveText`;
  const clean = (text: string) => (options.stripAnsi ? stripAnsi(text) : text);

  if (options.mode === 'search') {
    if (!options.query) {
      throw new JenkinsError('UPSTREAM_ERROR', 'search 模式需要 query 参数');
    }
    const result = await client.fetchLimited(`${buildPath(options.job, build)}/consoleText`, options.maxScanBytes, {
      timeoutMs: Math.max(environment.timeoutMs, 60_000),
    });
    const lines = result.body.split('\n');
    let matcher: (line: string) => boolean;
    if (options.regex) {
      let re: RegExp;
      try {
        re = new RegExp(options.query, 'i');
      } catch {
        throw new JenkinsError('UPSTREAM_ERROR', `正则非法：${options.query}`);
      }
      matcher = (line) => re.test(line);
    } else {
      const needle = options.query.toLowerCase();
      matcher = (line) => line.toLowerCase().includes(needle);
    }

    const matches: LogMatch[] = [];
    let offset = 0;
    for (let index = 0; index < lines.length && matches.length < options.maxMatches; index += 1) {
      const line = lines[index] ?? '';
      if (matcher(line)) {
        const startIndex = Math.max(0, index - options.contextLines);
        const endIndex = Math.min(lines.length - 1, index + options.contextLines);
        matches.push({
          charOffset: offset,
          lineNo: index + 1,
          line,
          context: lines.slice(startIndex, endIndex + 1).join('\n'),
        });
      }
      offset += line.length + 1;
    }

    return {
      buildNumber: build,
      mode: options.mode,
      matches,
      scannedChars: result.totalBytes,
      truncated: result.truncated,
    };
  }

  const cleanText = (text: string) => clean(text).replace(/\r\n/g, '\n');

  let cursor: number | undefined;
  try {
    const headers = await client.fetchHeaders(`${base}?start=0`);
    cursor = headerNumber(headers.headers, 'x-text-size');
  } catch {
    cursor = undefined;
  }

  if (options.mode === 'range') {
    const start = Math.max(0, options.start ?? 0);
    const response = await client.fetch(`${base}?start=${start}`);
    const visible = cleanText(stripLeadingNoteFragment(alignToLine(response.body, start)));
    const { content, truncated } = truncateHead(visible, options.maxBytes);
    return {
      buildNumber: build,
      mode: options.mode,
      encoding: 'utf-8',
      content,
      startOffset: start,
      nextStart: cursor ?? start + response.body.length,
      hasMore: hasMoreData(response.headers),
      truncated,
    };
  }

  // tail: raw offsets include console notes, so expand the window until enough visible text is collected.
  const total = cursor ?? 0;
  let windowSize = Math.max(64 * 1024, options.maxBytes * 16);
  let start = Math.max(0, total - windowSize);
  let visible = '';
  let hasMore = false;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const response = await client.fetch(`${base}?start=${start}`);
    visible = cleanText(stripLeadingNoteFragment(alignToLine(response.body, start)));
    hasMore = hasMoreData(response.headers);
    if (visible.length >= options.maxBytes || start === 0) break;
    windowSize *= 4;
    start = Math.max(0, total - windowSize);
  }
  const { content, truncated } = truncateTail(visible, options.maxBytes);
  return {
    buildNumber: build,
    mode: options.mode,
    encoding: 'utf-8',
    content,
    startOffset: start,
    nextStart: cursor ?? start,
    hasMore,
    truncated,
  };
}
