export async function mapLimit<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let cursor = 0;
  const workers = Array.from({ length: Math.min(Math.max(1, limit), items.length || 1) }, async () => {
    while (cursor < items.length) {
      const index = cursor;
      cursor += 1;
      const item = items[index] as T;
      results[index] = await fn(item, index);
    }
  });
  await Promise.all(workers);
  return results;
}

export interface Page<T> {
  items: T[];
  total: number;
  hasMore: boolean;
  nextOffset?: number;
}

export function paginate<T>(items: readonly T[], limit: number, offset: number): Page<T> {
  const total = items.length;
  const start = Math.max(0, Math.min(offset, total));
  const page = items.slice(start, start + limit);
  const hasMore = start + page.length < total;
  return { items: page, total, hasMore, ...(hasMore ? { nextOffset: start + page.length } : {}) };
}
