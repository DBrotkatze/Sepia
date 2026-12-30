import assert from 'node:assert/strict'
import test from 'node:test'
import { createKeyTrendTracker, loadOverviewTiers, overviewWindowRequests, sameWindow, updateKeyTrend } from './overview-tiers.ts'
import { trendPoints } from './overview-dashboard.ts'
import { ReadCache, memoryStorage } from './read-cache.ts'

const flush = () => new Promise((resolve) => setImmediate(resolve))

/** A plan whose reads answer only when the test releases them. */
function plan(tiers) {
  const applied = []
  const remembered = []
  let settled = 0
  const reads = {}
  const release = {}
  const harness = {
    requests: tiers.map((_, index) => `url-${index}`),
    tiers,
    cached: async () => undefined,
    read: (url) =>
      new Promise((resolve) => {
        reads[url] = resolve
      }),
    remember: (url) => {
      remembered.push(url)
    },
    apply: (tier, results, fromCache) => {
      applied.push({ tier, fromCache, results })
    },
    settled: () => {
      settled += 1
    },
  }
  for (const url of harness.requests) release[url] = () => reads[url]?.(`answer ${url}`)
  return { harness, applied, remembered, release, settled: () => settled }
}

test('a region applies on its own while another region is still in flight', async () => {
  const { harness, applied, remembered, release, settled } = plan(['critical', 'critical', 'cards', 'activity'])
  loadOverviewTiers(harness)
  release['url-0']()
  release['url-1']()
  await flush()
  // The KPI figures apply before the cards and the calendar answer.
  assert.deepEqual(
    applied.map((entry) => [entry.tier, entry.fromCache]),
    [['critical', false]],
  )
  const critical = applied[0].results
  assert.equal(critical.length, 4)
  assert.equal(critical[0]?.status, 'fulfilled')
  assert.equal(critical[1]?.status, 'fulfilled')
  assert.equal(critical[2], undefined)
  assert.equal(critical[3], undefined)
  assert.deepEqual(remembered, ['url-0', 'url-1'])
  assert.equal(settled(), 0)

  release['url-3']()
  await flush()
  assert.deepEqual(
    applied.map((entry) => entry.tier),
    ['critical', 'activity'],
  )
  assert.equal(settled(), 0)

  release['url-2']()
  await flush()
  assert.deepEqual(
    applied.map((entry) => entry.tier),
    ['critical', 'activity', 'cards'],
  )
  assert.equal(settled(), 1)
})

test('a failed read is reported in its region and the batch still settles', async () => {
  const { harness, applied, remembered, release, settled } = plan(['critical', 'cards'])
  loadOverviewTiers({
    ...harness,
    read: (url) => (url === 'url-0' ? Promise.reject(new Error('offline')) : harness.read(url)),
  })
  await flush()
  assert.equal(applied.length, 1)
  assert.equal(applied[0].results[0]?.status, 'rejected')
  assert.equal(applied[0].results[1], undefined)
  assert.deepEqual(remembered, [])
  release['url-1']()
  await flush()
  assert.deepEqual(
    applied.map((entry) => entry.tier),
    ['critical', 'cards'],
  )
  assert.equal(settled(), 1)
})

test('a cached answer fills a region before its fresh answer', async () => {
  const applied = []
  loadOverviewTiers({
    requests: ['url'],
    tiers: ['critical'],
    cached: async () => ({ value: 'old' }),
    read: () => Promise.resolve('new'),
    remember: () => {},
    apply: (_tier, _results, fromCache) => {
      applied.push(fromCache)
    },
    settled: () => {},
  })
  await flush()
  await flush()
  assert.deepEqual(applied, [true, false])
})

test('a cached answer never lands after the fresh answer of the same region', async () => {
  const applied = []
  let releaseCache = () => {}
  loadOverviewTiers({
    requests: ['url'],
    tiers: ['critical'],
    cached: () =>
      new Promise((resolve) => {
        releaseCache = resolve
      }),
    read: () => Promise.resolve('new'),
    remember: () => {},
    apply: (_tier, _results, fromCache) => {
      applied.push(fromCache)
    },
    settled: () => {},
  })
  await flush()
  assert.deepEqual(applied, [false])
  releaseCache({ value: 'old' })
  await flush()
  await flush()
  assert.deepEqual(applied, [false])
})

test('a slot without a request reads nothing and an empty region never applies', async () => {
  const read = []
  const applied = []
  loadOverviewTiers({
    requests: [null, 'url-1', null],
    tiers: ['critical', 'critical', 'activity'],
    cached: async () => undefined,
    read: (url) => {
      read.push(url)
      return Promise.resolve('answer')
    },
    remember: () => {},
    apply: (tier) => {
      applied.push(tier)
    },
    settled: () => {
      applied.push('settled')
    },
  })
  await flush()
  assert.deepEqual(read, ['url-1'])
  assert.deepEqual(applied, ['critical', 'settled'])
})

const day29 = { from: '2026-12-29T00:00:00Z', to: '2026-12-29T23:59:59Z', bucket_seconds: 3600 }
const day30 = { from: '2026-12-30T00:00:00Z', to: '2026-12-30T00:00:03Z', bucket_seconds: 3600 }

const keyUsage = (window, series = [], period = 'today') => ({ period, group_by: 'key', window, series })

// Use the board's real URLs and tier assignments. Only the key trend is
// held back, so the test controls the order without wall-clock timing.
function windowRead({
  query = 'period=today', dimension = 'model', reuseStats = false, readActivity = false,
  cache, isCurrent, trendLane, window = day29, applyTrend = () => {},
} = {}) {
  const batch = overviewWindowRequests({ query, dimension, reuseStats, readActivity })
  const trendUrl = `/api/v1/usage/series?${query}&group_by=key`
  const trend = Promise.withResolvers()
  let gets = 0
  const params = new URLSearchParams(query)
  const read = trendLane?.begin(params.get('period'), Number(params.get('key_id')) || null, () => {
    gets++
    return trend.promise
  })
  const applied = []
  const remembered = new Map()
  let settled = 0
  loadOverviewTiers({
    ...batch,
    isCurrent: (tier) => tier === 'keyTrend' && trendLane ? read?.isCurrent() : isCurrent?.(tier) ?? true,
    cached: async (url) => url === trendUrl ? (read ? read.cached(async (accept) => {
      const entry = await cache
      return entry && accept(entry.value) ? entry : undefined
    }) : cache) : undefined,
    read: async (url) => url === trendUrl ? (read ? read.read() : trend.promise) : url,
    remember: (url, answer) => remembered.set(url, answer),
    tierSettled: (tier) => {
      if (tier === 'keyTrend') read?.finish()
    },
    apply(tier, results, fromCache) {
      applied.push({ tier, results, fromCache })
      if (tier === 'critical' && !fromCache) read?.align(window)
      if (tier === 'keyTrend') applyTrend(results[2], fromCache)
    },
    settled: () => { settled++ },
  })
  return { trend, trendUrl, applied, remembered, gets: () => gets, settled: () => settled }
}

test('cold key trend does not delay KPI totals or either ranking, and the batch settles only once', async () => {
  const { applied, trend, trendUrl, remembered, settled } = windowRead({
    query: 'period=today&key_id=7', dimension: 'client', readActivity: true,
  })
  await flush()
  const regions = new Map(applied.map(({ tier, results }) => [tier, results]))
  assert.deepEqual([...regions.keys()], ['critical', 'cards', 'activity'])
  assert.match(regions.get('critical')[0].value, /^\/api\/v1\/analytics\?period=today&key_id=7&fields=/)
  assert.equal(regions.get('critical')[1].value, '/api/v1/usage?period=today&key_id=7&group_by=key')
  assert.equal(regions.get('cards')[3].value, '/api/v1/usage?period=today&key_id=7&group_by=model')
  assert.equal(regions.get('cards')[5].value, '/api/v1/usage?period=today&key_id=7&group_by=client')
  for (const results of regions.values()) assert.equal(results[2], undefined)
  assert.equal(settled(), 1)
  assert.equal(remembered.has(trendUrl), false)
  const fresh = { series: [{ time: 'today' }] }
  trend.resolve(fresh)
  await flush()
  assert.equal(applied.at(-1).tier, 'keyTrend')
  assert.deepEqual(applied.at(-1).results.filter(Boolean), [{ status: 'fulfilled', value: fresh }])
  assert.equal(remembered.get(trendUrl), fresh)
  assert.equal(settled(), 1)
})

test('a pending trend does not hold back the next event batch or duplicate its GET', async () => {
  const trendLane = createKeyTrendTracker()
  const first = windowRead({ trendLane, isCurrent: () => true })
  await flush()
  assert.equal(first.settled(), 1)
  assert.deepEqual(first.applied.map(({ tier }) => tier), ['critical', 'cards'])

  const second = windowRead({ trendLane, isCurrent: () => true })
  await flush()
  assert.deepEqual(second.applied.map(({ tier }) => tier), ['critical', 'cards'])
  assert.equal(second.settled(), 1)
  assert.equal(second.applied.some(({ tier }) => tier === 'keyTrend'), false)

  assert.equal(first.gets() + second.gets(), 1)
  first.trend.resolve(keyUsage(day29, ['next']))
  await flush()
  assert.equal(second.applied.at(-1).tier, 'keyTrend')
  assert.equal(first.applied.some(({ tier }) => tier === 'keyTrend'), false)
  assert.deepEqual(second.remembered.get(second.trendUrl).series, ['next'])
})

for (const late of ['503', 'old series']) {
  test(`today to yesterday to today drops a late cache and ${late} from the first visit`, async () => {
    const trendLane = createKeyTrendTracker()
    let state = { failed: false }
    const applyTrend = (answer, cached) => { state = updateKeyTrend(state, answer, cached) }
    const cache = Promise.withResolvers()
    const first = windowRead({ trendLane, cache: cache.promise, applyTrend })
    trendLane.invalidate()
    const yesterday = windowRead({ trendLane, query: 'period=yesterday' })
    yesterday.trend.resolve(keyUsage(day29, [], 'yesterday'))
    await flush()
    trendLane.invalidate()
    const current = windowRead({ trendLane, applyTrend })
    current.trend.resolve(keyUsage(day29))
    await flush()
    const stale = keyUsage(day29, [{ input_tokens: 9999 }])
    cache.resolve({ value: stale })
    await flush()
    if (late === '503') first.trend.reject(new Error('503'))
    else first.trend.resolve(stale)
    await flush()
    assert.deepEqual(state, { series: [], failed: false })
    assert.deepEqual(current.remembered.get(current.trendUrl), keyUsage(day29))
    assert.equal(first.remembered.has(first.trendUrl), false)
    assert.equal(first.applied.some(({ tier }) => tier === 'keyTrend'), false)
  })
}

test('switching back during debounce invalidates the first read before another batch starts', async () => {
  const trendLane = createKeyTrendTracker()
  const first = windowRead({ trendLane })
  trendLane.invalidate()
  trendLane.invalidate()
  first.trend.reject(new Error('503'))
  await flush()
  assert.equal(first.applied.some(({ tier }) => tier === 'keyTrend'), false)
  const next = trendLane.begin('today', null, async () => keyUsage(day29))
  assert.ok(next.isCurrent())
  trendLane.invalidate()
  const current = trendLane.begin('today', null, async () => keyUsage(day29))
  next.finish()
  assert.equal(next.isCurrent(), false)
  assert.ok(current.isCurrent())
})

test('a persisted trend arriving after a round trip cannot overwrite the new memory entry', async () => {
  const trendLane = createKeyTrendTracker()
  const disk = Promise.withResolvers()
  const cache = new ReadCache({ ...memoryStorage(), get: () => disk.promise })
  const url = '/api/v1/usage/series?period=today&group_by=key'
  const old = cache.get(url, trendLane.begin('today', null, async () => keyUsage(day29)).isCurrent)
  trendLane.invalidate()
  trendLane.begin('today', null, async () => keyUsage(day29))
  cache.remember(url, { series: [] })
  disk.resolve({ url, value: { series: [{ input_tokens: 9999 }] } })
  assert.equal(await old, undefined)
  assert.deepEqual(cache.peek(url).value.series, [])
})

test('a window switch drops late cached and fresh key trends while both batches still settle', async () => {
  let active = 'today'
  let state = { failed: false }
  const applyTrend = (answer, cached) => { state = updateKeyTrend(state, answer, cached) }
  const cache = Promise.withResolvers()
  const old = windowRead({ isCurrent: () => active === 'today', cache: cache.promise, applyTrend })
  await flush()
  active = 'yesterday'
  const next = windowRead({ query: 'period=yesterday', isCurrent: () => active === 'yesterday', applyTrend })
  next.trend.resolve({ series: ['current'] })
  await flush()
  cache.resolve({ value: { series: ['old cached'] } })
  await flush()
  old.trend.resolve({ series: ['old fresh'] })
  await flush()
  assert.deepEqual(state, { failed: false, series: ['current'] })
  assert.equal(old.applied.some(({ tier }) => tier === 'keyTrend'), false)
  assert.equal(old.remembered.has(old.trendUrl), false)
  assert.equal(old.settled(), 1)
  assert.equal(next.settled(), 1)
})

test('a superseded read of the same window cannot publish a late trend error', async () => {
  let sequence = 1
  const old = windowRead({ isCurrent: () => sequence === 1 })
  sequence++
  const next = windowRead({ isCurrent: () => sequence === 2 })
  next.trend.resolve({ series: [] })
  await flush()
  old.trend.reject(new Error('late'))
  await flush()
  assert.equal(old.applied.length, 0)
  assert.equal(old.settled(), 1)
  assert.equal(next.applied.at(-1).results[2].status, 'fulfilled')
})

test('a trend failure is isolated, keeps cached points and clears only on a fresh success', async () => {
  let state = { failed: false }
  const applyTrend = (answer, cached) => { state = updateKeyTrend(state, answer, cached) }
  const cache = { value: { series: ['previous'] } }
  const batch = windowRead({ reuseStats: true, cache, applyTrend })
  await flush()
  assert.deepEqual(state, { series: ['previous'], failed: false })
  batch.trend.reject(new Error('unavailable'))
  await flush()
  const { applied } = batch
  assert.equal(applied.find(({ tier }) => tier === 'critical').results[0], undefined)
  const failed = applied.filter(({ results }) => results.some((result) => result?.status === 'rejected'))
  assert.deepEqual(failed.map(({ tier }) => tier), ['keyTrend'])
  assert.deepEqual(state, { series: ['previous'], failed: true })
  assert.equal(batch.remembered.has(batch.trendUrl), false)
  assert.equal(batch.settled(), 1)
  const retry = windowRead({ reuseStats: true, cache, applyTrend })
  await flush()
  assert.equal(state.failed, true)
  retry.trend.resolve({ series: [] })
  await flush()
  assert.deepEqual(state, { series: [], failed: false })
})

test('a late trend cache cannot replace fresh points or hold up analytics reuse', async () => {
  const cache = Promise.withResolvers()
  const { applied, trend } = windowRead({ reuseStats: true, cache: cache.promise })
  await flush()
  assert.deepEqual(applied.map(({ tier }) => tier), ['critical', 'cards'])
  assert.equal(applied[0].results[1].status, 'fulfilled')
  trend.resolve({ series: ['fresh'] })
  await flush()
  cache.resolve({ value: { series: ['cached'] } })
  await flush()
  assert.deepEqual(applied.filter(({ tier }) => tier === 'keyTrend').map(({ fromCache }) => fromCache), [false])
})

for (const action of ['refresh', 'visible', 'event', 'same-day refresh']) {
  test(`${action} replaces yesterday's pending trend or an explicitly refreshed same-day GET`, async () => {
    const trendLane = createKeyTrendTracker()
    const first = windowRead({ trendLane })
    await flush()
    const sameDay = action === 'same-day refresh'
    const window = sameDay ? day29 : day30
    if (action !== 'event') trendLane.invalidate()
    const next = windowRead({ trendLane, window })
    await flush()
    assert.equal(first.gets() + next.gets(), 2)
    const fresh = keyUsage(window, [{ time: window.from, input_tokens: 840, output_tokens: 84 }])
    next.trend.resolve(fresh)
    await flush()
    if (sameDay) first.trend.reject(new Error('503'))
    else first.trend.resolve(keyUsage(day29, [{ input_tokens: 9999 }]))
    await flush()
    assert.equal(first.applied.some(({ tier }) => tier === 'keyTrend'), false)
    assert.equal(first.remembered.has(first.trendUrl), false)
    assert.equal(next.remembered.get(next.trendUrl), fresh)
    assert.equal(next.applied.at(-1).results[2].value, fresh)
  })
}

test('an early trend waits for totals and retries just the trend if their window ends differ', async () => {
  const tracker = createKeyTrendTracker()
  const current = keyUsage(day30)
  const wrong = keyUsage({ ...day30, to: day29.to }, ['old'])
  let count = 0
  const read = tracker.begin('today', null, async () => ++count === 1 ? wrong : current)
  const fresh = read.read()
  await flush()
  assert.equal(count, 1)
  read.align(day30)
  assert.equal(await fresh, current)
  assert.equal(count, 2)
})

test('neither a wrong bucket size nor a stale persisted window can reach the board or memory', async () => {
  const tracker = createKeyTrendTracker()
  const storage = memoryStorage()
  const cache = new ReadCache(storage)
  const url = 'trend'
  await storage.put({ url, value: keyUsage(day29) })
  const read = tracker.begin('today', null, async () => keyUsage({ ...day30, bucket_seconds: 86400 }))
  const disk = read.cached((accept) => cache.get(url, accept))
  const fresh = read.read()
  read.align(day30)
  assert.equal(await disk, undefined)
  assert.equal(cache.peek(url), undefined)
  await assert.rejects(fresh, /does not match/)
  assert.equal(read.isCurrent(), true) // publish the failure so the operator can retry
})

for (const period of ['today', '30 days']) {
  const rolling = period === '30 days'
  const query = 'period=' + encodeURIComponent(period)
  const bounds = (shift) => ({
    from: rolling ? '2026-11-29T12:00:0' + shift + '+00:00' : '2026-12-29T00:00:00+00:00',
    to: '2026-12-29T12:00:0' + (shift + 1) + '+00:00',
    bucket_seconds: rolling ? 86400 : 3600,
  })
  const time = rolling ? '2026-11-29T00:00:00Z' : '2026-12-29T00:00:00Z'
  const rows = [{ time, input_tokens: 430, output_tokens: 43 }]
  test(period + ': a one-second server skew renders 473 and passes both cache checks', async () => {
    const window = bounds(0)
    const batch = windowRead({ trendLane: createKeyTrendTracker(), query, window, reuseStats: rolling })
    const answer = keyUsage(bounds(1), rows, period)
    batch.trend.resolve(answer)
    await flush()
    assert.equal(batch.gets(), 1)
    const result = batch.applied.find(({ tier }) => tier === 'keyTrend').results[2]
    assert.equal(trendPoints({ period, window, usageSeries: result.value.series, keyId: null, now: new Date() })[0].tokens, 473)
    const storage = memoryStorage()
    const cache = new ReadCache(storage)
    const url = batch.trendUrl
    cache.remember(url, batch.remembered.get(url), true)
    for (const reader of [cache, new ReadCache(storage)]) {
      const read = createKeyTrendTracker().begin(period, null, async () => answer)
      read.align(window)
      const held = await read.cached((accept) => reader.get(url, accept))
      assert.deepEqual(held.value, answer)
      assert.deepEqual(reader.peek(url).value, answer)
    }
  })

  test(period + ': the event five seconds later can adopt the pending trend', async () => {
    const trendLane = createKeyTrendTracker()
    const first = windowRead({ trendLane, query, window: bounds(0) })
    await flush()
    const event = windowRead({ trendLane, query, window: bounds(5) })
    await flush()
    assert.equal(event.settled(), 1)
    assert.equal(event.gets(), 0)
    first.trend.resolve(keyUsage(bounds(0), rows, period))
    await flush()
    assert.equal(first.remembered.has(first.trendUrl), false)
    assert.equal(event.remembered.get(event.trendUrl).series, rows)
    assert.equal(event.gets(), 0)
    assert.equal(sameWindow(period, bounds(0), bounds(6)), false)
  })
}

test('skew cannot change closed bounds, the calendar start, rolling duration, UTC day or bucket grid', () => {
  const base = { ...day29, to: '2026-12-29T12:00:01Z' }
  const shifted = { ...base, to: '2026-12-29T12:00:02Z' }
  for (const period of ['custom', 'yesterday', 'last week', 'last month', '30 days']) {
    assert.equal(sameWindow(period, base, shifted), false)
  }
  assert.equal(sameWindow('today', base, { ...shifted, from: '2026-12-29T00:00:01Z' }), false)
  assert.equal(sameWindow('today', day29, { ...day29, to: day30.from }), false)
  assert.equal(sameWindow('today', base, { ...base, to: '2026-12-29T12:00:00Z' }), false)
  assert.equal(sameWindow('today', base, { ...shifted, bucket_seconds: 86400 }), false)
})

test('a repeat mismatch warns without caching a different period, group or key', async () => {
  for (const answer of [
    keyUsage(day29, [], 'yesterday'),
    { ...keyUsage(day29), group_by: 'model' },
    keyUsage(day29, [{ client_key_id: 8 }]),
  ]) {
    let state = { failed: false }
    const batch = windowRead({
      query: 'period=today&key_id=7', trendLane: createKeyTrendTracker(), cache: { value: answer },
      applyTrend: (result, cached) => { state = updateKeyTrend(state, result, cached) },
    })
    batch.trend.resolve(answer)
    await flush()
    assert.equal(batch.gets(), 2)
    assert.deepEqual(batch.applied.filter(({ tier }) => tier === 'keyTrend').map(({ fromCache }) => fromCache), [false])
    assert.equal(batch.remembered.has(batch.trendUrl), false)
    assert.equal(state.failed, true)
  }
})
