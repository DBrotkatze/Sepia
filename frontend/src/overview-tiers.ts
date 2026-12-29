// Progressive reads of the Overview board. One batch of window requests is
// applied tier by tier: the KPI figures (analytics totals and the key usage
// totals) land as soon as their own answers arrive, the model cards follow,
// and the year activity calendar — the slowest region, read on its own —
// never holds back a figure that is already on screen.
//
// The loader knows nothing about the board: the caller labels every request
// slot with the region it feeds and receives each region's answers together.

export type OverviewTier = 'critical' | 'cards' | 'activity'

/** One slot's answer; `undefined` marks a slot that belongs to another region. */
export type SettledRead<Value> = PromiseSettledResult<Value> | undefined

export type TierPlan<Value> = {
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
  /** Once, after every request of the batch has settled. */
  settled: () => void
}

const TIERS: readonly OverviewTier[] = ['critical', 'cards', 'activity']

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
  for (const tier of TIERS) {
    const own = slots.filter((slot) => slot.url !== null && slot.tier === tier)
    if (own.length === 0) continue
    pending += own.length
    const sparse = (pick: (slot: (typeof slots)[number]) => SettledRead<Value>) => {
      const results: SettledRead<Value>[] = new Array(slots.length).fill(undefined)
      for (const slot of own) results[slot.index] = pick(slot)
      return results
    }
    void Promise.all(own.map((slot) => plan.cached(slot.url as string))).then((entries) => {
      if (answered.has(tier)) return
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
      const held = new Map(own.map((slot, position) => [slot, results[position]]))
      for (const slot of own) {
        const result = held.get(slot)
        if (result?.status === 'fulfilled') plan.remember(slot.url as string, result.value)
      }
      answered.add(tier)
      plan.apply(tier, sparse((slot) => held.get(slot)), false)
      pending -= own.length
      if (pending === 0) plan.settled()
    })
  }
}
