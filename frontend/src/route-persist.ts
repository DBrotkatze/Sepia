import { ApiError } from './api.ts'
import type { RouteRule } from './workspace'

/** A route patch, or a function computing one from the latest committed/pending route. */
export type RouteEdit = Partial<RouteRule> | ((latest: RouteRule) => Partial<RouteRule>)

type Entry = {
  /** Explicitly edited fields stay authoritative through intermediate SSE refreshes. */
  edited: Partial<RouteRule>
  /** Optimistic route: latest committed state plus every pending edit. */
  current: RouteRule
  /** Full form snapshots are FIFO. Later card edits can still coalesce. */
  submissions: RouteRule[]
  pending: Partial<RouteRule> | null
  saving: boolean
  /** Only the latest submission may close the form after reconciliation. */
  onSaved?: (earlierWriteFailed: boolean) => void
}

type RouteUpdateQueueOptions = {
  save: (route: RouteRule, changes: Partial<RouteRule>) => Promise<void>
  reload: () => Promise<void>
  onChange?: (overlays: ReadonlyMap<number, RouteRule>) => void
  onError?: (cause: unknown, routeName?: string) => void
}

function accessDenied(cause: unknown) {
  return cause instanceof ApiError && (cause.status === 401 || cause.status === 403)
}

/**
 * Serializes and coalesces full-route PUTs per route. Each save is built from
 * the latest committed or pending route, additional card edits during a save merge
 * into one follow-up save, server refreshes rebase pending edits rather than
 * discarding them, and a failed save is reconciled before the next form.
 */
export class RouteUpdateQueue {
  private entries = new Map<number, Entry>()
  private tasks = new Set<Promise<void>>()
  private options: RouteUpdateQueueOptions

  constructor(options: RouteUpdateQueueOptions) {
    this.options = options
  }

  /** The latest optimistic or committed view known for a route. */
  peek(route: RouteRule): RouteRule {
    return this.entries.get(route.id)?.current ?? route
  }

  /** Current optimistic overlays; empty when every route has settled. */
  overlays(): Map<number, RouteRule> {
    const result = new Map<number, RouteRule>()
    for (const [id, entry] of this.entries) result.set(id, entry.current)
    return result
  }

  /**
   * Apply an edit immediately against the latest route state, expose it as an
   * overlay, and queue a save. Explicit form submissions (onSaved) must
   * persist even when they match the values from when the editor opened.
   */
  enqueue(route: RouteRule, edit: RouteEdit, onSaved?: Entry['onSaved']): void {
    const id = route.id
    const existing = this.entries.get(id)
    const current = existing?.current ?? route
    const patch = typeof edit === 'function' ? edit(current) : edit
    const next = { ...current, ...patch }
    if (!onSaved && JSON.stringify(next) === JSON.stringify(current)) return
    const entry: Entry = existing ?? { edited: {}, current: route, submissions: [], pending: null, saving: false }
    if (!existing) this.entries.set(id, entry)
    entry.current = next
    entry.edited = { ...entry.edited, ...patch }
    if (onSaved) {
      entry.submissions.push(next)
      entry.onSaved = onSaved
      entry.pending = null // The snapshot already includes pending card edits.
    } else {
      entry.pending = { ...entry.pending, ...patch }
    }
    this.publish()
    if (!entry.saving) this.schedule(id)
  }

  /**
   * Rebase pending edits onto refreshed server routes so an unrelated server
   * field change survives while local pending fields remain visible.
   */
  sync(routes: readonly RouteRule[]): Map<number, RouteRule> {
    const byId = new Map(routes.map((route) => [route.id, route]))
    let changed = false
    for (const [id, entry] of this.entries) {
      const server = byId.get(id)
      if (!server) continue
      const next = { ...server, ...entry.edited }
      if (JSON.stringify(next) !== JSON.stringify(entry.current)) {
        entry.current = next
        changed = true
      }
    }
    if (changed) this.publish()
    return this.overlays()
  }

  /** Resolves when every queued save and its reconciliation have finished. */
  async whenIdle(): Promise<void> {
    while (this.tasks.size) await Promise.all([...this.tasks])
  }

  private publish() {
    this.options.onChange?.(this.overlays())
  }

  private schedule(id: number) {
    const task = this.flush(id).finally(() => {
      this.tasks.delete(task)
    })
    this.tasks.add(task)
  }

  private async flush(id: number): Promise<void> {
    const entry = this.entries.get(id)
    if (!entry || entry.saving) return
    entry.saving = true
    let earlierWriteFailed = false
    const discard = () => {
      if (this.entries.get(id) !== entry) return
      this.entries.delete(id)
      this.publish()
    }
    try {
      while (this.entries.get(id) === entry) {
        const submission = entry.submissions.shift()
        const changes = submission ?? entry.pending
        if (changes) {
          if (!submission) entry.pending = null
          const route = submission ?? entry.current
          try {
            await this.options.save(route, changes)
            continue
          } catch (cause) {
            // The failed write was already consumed. Only a later complete
            // form can stand on its own after a failed optimistic edit.
            earlierWriteFailed = true
            if (accessDenied(cause) || !entry.submissions.length) discard()
            this.options.onError?.(cause, route.name)
          }
        }
        // Read back after a failure or after the last successful write.
        try {
          await this.options.reload()
        } catch (cause) {
          this.options.onError?.(cause)
          if (accessDenied(cause) || (!entry.pending && !entry.submissions.length)) discard()
          continue
        }
        if (this.entries.get(id) === entry && !entry.pending && !entry.submissions.length) {
          discard()
          entry.onSaved?.(earlierWriteFailed)
          return
        }
      }
    } finally {
      if (this.entries.get(id) === entry) entry.saving = false
    }
  }
}
