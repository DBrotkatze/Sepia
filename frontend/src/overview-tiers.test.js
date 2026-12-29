import assert from 'node:assert/strict'
import test from 'node:test'
import { loadOverviewTiers } from './overview-tiers.ts'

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
