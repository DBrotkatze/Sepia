// Request-log runs (Requests page): a stretch of consecutive requests that
// did not succeed collapses into ONE entry, so an error storm no longer
// pushes the rest of the log off the page. The gateway lists requests newest
// first; a successful or in-flight request ends a run, and the next stretch
// after it collapses separately. Presentation only — every request stays in
// the page data and opens its own details.

import type { RequestRecord } from './workspace.tsx'
import { isActiveStatus } from './status.ts'

export type RequestGroup =
  | { kind: 'row'; row: RequestRecord }
  | {
      kind: 'run'
      /** Newest first, exactly as listed. Always at least two requests. */
      rows: RequestRecord[]
      /** The newest request of the run — what the collapsed entry shows. */
      latest: RequestRecord
      /** The oldest request id, so the entry keeps its identity while newer failures pile on top. */
      key: string
    }

/** What a log view renders: one entry per card or row. */
export type RequestEntry = {
  row: RequestRecord
  /** Set on the newest request of a collapsed run. */
  run?: { key: string; count: number }
  /** An older request of an open run, listed below its summary entry. */
  nested?: boolean
}

export function groupUnsuccessfulRequests(rows: readonly RequestRecord[]): RequestGroup[] {
  const groups: RequestGroup[] = []
  for (const row of rows) {
    const last = groups[groups.length - 1]
    // In-flight requests are still open: they end a run instead of joining it.
    const unsuccessful = row.status !== 'success' && !isActiveStatus(row.status)
    if (unsuccessful && last?.kind === 'run') {
      // Rows arrive newest first: the run keeps showing its first row and
      // takes its identity from the oldest row seen so far.
      last.rows.push(row)
      last.key = row.id
    } else {
      groups.push(
        unsuccessful
          ? { kind: 'run', rows: [row], latest: row, key: row.id }
          : { kind: 'row', row },
      )
    }
  }
  // A lone request that did not succeed is shown like any other row.
  return groups.map((group): RequestGroup => (
    group.kind === 'run' && group.rows.length === 1 ? { kind: 'row', row: group.latest } : group
  ))
}

/** Flattens the groups into render entries; an open run lists its older requests. */
export function requestEntries(groups: readonly RequestGroup[], expanded: ReadonlySet<string>): RequestEntry[] {
  const entries: RequestEntry[] = []
  for (const group of groups) {
    if (group.kind === 'row') {
      entries.push({ row: group.row })
      continue
    }
    entries.push({ row: group.latest, run: { key: group.key, count: group.rows.length } })
    if (expanded.has(group.key)) {
      for (const row of group.rows.slice(1)) entries.push({ row, nested: true })
    }
  }
  return entries
}
