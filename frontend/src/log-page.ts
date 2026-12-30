import type { LiveRead } from './use-live-read'

export type LogPage = { page: number; total: number | null; has_more?: boolean; items: unknown[] }

export function logPageAfterRead(page: number, pages: number | null, { data, failed, loading, stale }: LiveRead<LogPage>) {
  // Stepping back on a cached empty page would cancel its pending refresh.
  if (loading || failed || stale || data?.page !== page) return page
  if (pages !== null) return Math.min(page, pages)
  return page > 1 && data.items.length === 0 ? page - 1 : page
}
