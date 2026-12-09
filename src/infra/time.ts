const formatterCache = new Map<string, Intl.DateTimeFormat>();

function formatter(timeZone: string): Intl.DateTimeFormat {
  const cached = formatterCache.get(timeZone);
  if (cached) return cached;
  const created = new Intl.DateTimeFormat('sv-SE', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
  formatterCache.set(timeZone, created);
  return created;
}

function offsetFor(timeZone: string, date: Date): string {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone, timeZoneName: 'longOffset' }).formatToParts(date);
  const name = parts.find((part) => part.type === 'timeZoneName')?.value ?? 'GMT';
  const match = /GMT([+-]\d{2}:\d{2})/.exec(name);
  return match?.[1] ?? '+00:00';
}

/** Formats epoch millis as ISO-8601 in the given time zone (e.g. 2026-12-08T22:14:03+08:00). */
export function toIso(ms: number | null | undefined, timeZone: string): string | null {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return null;
  const date = new Date(ms);
  const datePart = formatter(timeZone).format(date).replace(' ', 'T');
  return `${datePart}${offsetFor(timeZone, date)}`;
}

export function ageMs(timestamp: number | null | undefined, now = Date.now()): number | null {
  if (timestamp === null || timestamp === undefined || !Number.isFinite(timestamp)) return null;
  return Math.max(0, now - timestamp);
}
