import type { OverviewPeriod, WindowEcho } from './analytics.ts'
import type { RankDimension } from './overview-dashboard.ts'
import type { UsageSeriesResponse, UsageSeriesRow } from './usage.ts'

// Start totals and rankings first. The key sparklines and the activity
// calendar can each finish independently of both and of one another.
const TIERS = ['critical', 'cards', 'keyTrend', 'activity'] as const
export type OverviewTier = (typeof TIERS)[number]

const WINDOW_FIELDS = 'totals,previous_totals,series,by_provider,by_provider_series,coverage'

/** Slot order matches the board's sparse results. Keep each URL next to the region it updates. */
export function overviewWindowRequests(options: {
  query: string
  dimension: RankDimension
  reuseStats: boolean
  readActivity: boolean
}) {
  const { query, dimension, reuseStats, readActivity } = options
  const slots: [OverviewTier, string | null][] = [
    ['critical', reuseStats ? null : `/api/v1/analytics?${query}&fields=${WINDOW_FIELDS}`],
    ['critical', `/api/v1/usage?${query}&group_by=key`],
    ['keyTrend', `/api/v1/usage/series?${query}&group_by=key`],
    // The call-model ranking also feeds the receipt when another lens is active.
    ['cards', `/api/v1/usage?${query}&group_by=model`],
    ['cards', `/api/v1/usage/series?${query}&group_by=${dimension}`],
    ['cards', dimension === 'model' ? null : `/api/v1/usage?${query}&group_by=${dimension}`],
    ['activity', readActivity ? '/api/v1/analytics/activity' : null],
  ]
  return { requests: slots.map(([, url]) => url), tiers: slots.map(([tier]) => tier) }
}

/** One slot's answer; `undefined` marks a slot that belongs to another region. */
export type SettledRead<Value> = PromiseSettledResult<Value> | undefined

export type KeyTrendState = { window?: WindowEcho; series?: UsageSeriesRow[]; failed: boolean }

const MAX_CLOCK_SKEW_MS = 5_000

export function utcDay(instant?: string | null) {
  return instant ? Math.floor(Date.parse(instant) / 86_400_000) : null
}

/** The gateway samples the clock separately for totals and usage. Only live
 * bounds may move, and both reads must still cover the same UTC buckets. */
export function sameWindow(period: OverviewPeriod, a?: WindowEcho, b?: WindowEcho) {
  if (!a || !b || a.bucket_seconds !== b.bucket_seconds) return false
  if (a.from === b.from && a.to === b.to) return true
  if (!a.from || !b.from || !a.to || !b.to) return false
  const rolling = ['24 hours', '7 days', '30 days', '90 days'].includes(period)
  if (!rolling && !['today', 'this week', 'this month'].includes(period)) return false

  const from = Date.parse(a.from)
  const otherFrom = Date.parse(b.from)
  const to = Date.parse(a.to)
  const otherTo = Date.parse(b.to)
  const step = a.bucket_seconds * 1000
  const shift = otherTo - to
  return Math.abs(shift) <= MAX_CLOCK_SKEW_MS &&
    otherFrom - from === (rolling ? shift : 0) &&
    utcDay(a.from) === utcDay(b.from) && utcDay(a.to) === utcDay(b.to) &&
    Math.floor(from / step) === Math.floor(otherFrom / step) &&
    // The upper bound is exclusive, as in heatmapSpan.
    Math.floor((to - 1) / step) === Math.floor((otherTo - 1) / step)
}

/** Start in parallel with totals. A later event can adopt the pending GET,
 * but only the latest batch can publish it, once its summary has arrived. */
export function createKeyTrendTracker() {
  type Pending = { answer: Promise<PromiseSettledResult<UsageSeriesResponse>>; window?: WindowEcho }
  let pending: Pending | undefined
  let active: symbol | undefined
  function invalidate() {
    active = undefined
    pending = undefined
  }
  return {
    invalidate,
    begin(period: OverviewPeriod, keyFilter: number | null, fetch: () => Promise<UsageSeriesResponse>) {
      const id = Symbol()
      active = id
      const isCurrent = () => active === id
      const matches = (window: WindowEcho, value: UsageSeriesResponse) =>
        value?.period === period && value.group_by === 'key' && sameWindow(period, window, value.window) &&
        Array.isArray(value.series) && (keyFilter === null || value.series.every((row) => row.client_key_id === keyFilter))
      let align!: (window?: WindowEcho) => void
      const summary = new Promise<WindowEcho | undefined>((resolve) => { align = resolve })
      // Capture a rejection immediately, even if totals are slow or superseded.
      const start = (window?: WindowEcho): Pending => ({
        window, answer: Promise.allSettled([fetch()]).then(([answer]) => answer),
      })
      return {
        isCurrent,
        align,
        async cached(get: (accept: (value: UsageSeriesResponse) => boolean) => Promise<{ value: UsageSeriesResponse } | undefined>) {
          const window = await summary
          if (!isCurrent() || !window) return
          return get((value) => isCurrent() && matches(window, value))
        },
        async read() {
          pending ??= start()
          const window = await summary
          if (!isCurrent() || !pending) return
          if (!window) {
            invalidate()
            return
          }
          // An event may have crossed a boundary while the old GET is still hanging.
          if (pending.window && !sameWindow(period, pending.window, window)) pending = start(window)
          pending.window ??= window
          // Parallel reads may straddle midnight. Retry just the trend once.
          for (let attempt = 0; attempt < 2; attempt++) {
            if (attempt) pending = start(window)
            const result = await pending.answer
            if (!isCurrent()) return
            if (result.status === 'rejected') throw result.reason
            if (matches(window, result.value)) return result.value
          }
          // Keep this batch current so the board offers its usual retry action.
          throw new Error('Key trend does not match the overview window')
        },
        finish() { if (isCurrent()) invalidate() },
      }
    },
  }
}

/** A failed refresh keeps the last points. Only a fresh success clears the warning. */
export function updateKeyTrend(previous: KeyTrendState, result: SettledRead<unknown>, fromCache: boolean): KeyTrendState {
  const series = result?.status === 'fulfilled' ? (result.value as UsageSeriesResponse)?.series : undefined
  return { series: series ?? previous.series, failed: fromCache ? previous.failed : !series }
}

export type TierPlan<Value> = {
  /** A superseded batch still settles, but cannot replace current data or cache entries. */
  isCurrent?: (tier?: OverviewTier) => boolean
  /** One entry per request slot; null = nothing to read for that slot in this batch. */
  requests: readonly (string | null)[]
  /** The region each slot feeds, parallel to `requests`. */
  tiers: readonly OverviewTier[]
  /** The answer served earlier for a URL, when there is one. */
  cached: (url: string) => Promise<{ value: Value } | undefined>
  read: (url: string) => Promise<Value>
  remember: (url: string, value: Value) => void
  /**
   * One region's answers as a whole: one entry per slot of the whole batch
   * (other regions' slots are `undefined`), in slot order.
   */
  apply: (tier: OverviewTier, results: readonly SettledRead<Value>[], fromCache: boolean) => void
  /** Once, after totals, rankings and activity for the batch have settled. */
  settled: () => void
  /** Called when an individual tier's fresh reads settle, including stale batches. */
  tierSettled?: (tier: OverviewTier) => void
}

/**
 * Starts one batch. Every region reads on its own: a region applies its
 * answers when all of its requests have settled, whether the other regions
 * are still in flight or not. An earlier (cached) answer of a region fills
 * the board at once, but never lands after that region's fresh answer.
 */
export function loadOverviewTiers<Value>(plan: TierPlan<Value>): void {
  const slots = plan.requests.map((url, index) => ({ url, tier: plan.tiers[index], index }))
  const answered = new Set<OverviewTier>()
  let pending = 0
  let coreSettled = false
  const settleCore = () => {
    if (!coreSettled && pending === 0) {
      coreSettled = true
      plan.settled()
    }
  }
  for (const tier of TIERS) {
    const own = slots.filter((slot) => slot.url !== null && slot.tier === tier)
    if (own.length === 0) continue
    // Key trends stay in their own in-flight lane. Totals, rankings and the
    // activity calendar may release the next event-triggered batch while a
    // slow trend read is still pending.
    if (tier !== 'keyTrend') pending += own.length
    const sparse = (pick: (slot: (typeof slots)[number]) => SettledRead<Value>) => {
      const results: SettledRead<Value>[] = new Array(slots.length).fill(undefined)
      for (const slot of own) results[slot.index] = pick(slot)
      return results
    }
    void Promise.all(own.map((slot) => plan.cached(slot.url as string))).then((entries) => {
      if (answered.has(tier) || plan.isCurrent?.(tier) === false) return
      const held = new Map(own.map((slot, position) => [slot, entries[position]]))
      if ([...held.values()].every((entry) => entry === undefined)) return
      plan.apply(
        tier,
        sparse((slot) => {
          const entry = held.get(slot)
          return entry ? { status: 'fulfilled', value: entry.value } : { status: 'rejected', reason: new Error('not cached') }
        }),
        true,
      )
    })
    void Promise.allSettled(own.map((slot) => plan.read(slot.url as string))).then((results) => {
      answered.add(tier)
      if (plan.isCurrent?.(tier) !== false) {
        const held = new Map(own.map((slot, position) => [slot, results[position]]))
        for (const slot of own) {
          const result = held.get(slot)
          if (result?.status === 'fulfilled') plan.remember(slot.url as string, result.value)
        }
        plan.apply(tier, sparse((slot) => held.get(slot)), false)
      }
      plan.tierSettled?.(tier)
      if (tier !== 'keyTrend') {
        pending -= own.length
        settleCore()
      }
    })
  }
  settleCore()
}
