import assert from 'node:assert/strict'
import test from 'node:test'
import { ApiError } from './api.ts'
import { RouteUpdateQueue } from './route-persist.ts'

const route = {
  id: 7,
  slug: 'smart',
  name: 'Smart',
  description: '',
  strategy: 'weighted',
  active: true,
  maxAttempts: null,
  requests: '12',
  patterns: ['*'],
  listMembers: false,
  isDefault: false,
  headers: [],
  paramReplace: [],
  promptReplace: [],
  paramDefaults: [],
  candidates: [
    { id: '7-0', provider: 'Alpha', model: 'model-a', enabled: true, weight: 1 },
    { id: '7-1', provider: 'Beta', model: 'model-b', enabled: true, weight: 2 },
  ],
}

function deferred() {
  let resolve
  let reject
  const promise = new Promise((settle, fail) => {
    resolve = settle
    reject = fail
  })
  return { promise, resolve, reject }
}

const silentError = () => {}

test('consecutive form saves commit in order and only the latest submit closes the form', async () => {
  const first = deferred()
  const second = deferred()
  const reloading = deferred()
  const started = []
  const committed = []
  const completed = []
  const queue = new RouteUpdateQueue({
    save: async (next) => {
      started.push(next.name)
      if (next.name === 'V1') await first.promise
      committed.push(next.name)
      if (next.name === 'V2') second.resolve()
    },
    reload: () => reloading.promise,
  })

  queue.enqueue(route, { ...route, name: 'V1' }, () => completed.push('V1'))
  queue.enqueue(route, { ...route, name: 'V2' }, () => completed.push('V2'))
  assert.deepEqual(started, ['V1'])
  assert.deepEqual(committed, [])
  assert.deepEqual(completed, [])

  first.resolve()
  await second.promise
  assert.deepEqual(started, ['V1', 'V2'])
  assert.deepEqual(committed, ['V1', 'V2'])
  assert.deepEqual(completed, [])
  reloading.resolve()
  await queue.whenIdle()
  assert.deepEqual(completed, ['V2'])
})

for (const status of [400, 503, 'offline', 401, 403]) {
  test(`a later page's complete submission survives PUT ${status} unless access is denied`, async () => {
    const first = deferred()
    const reading = deferred()
    const readback = deferred()
    const calls = []
    const errors = []
    const closed = []
    let stored = route
    let active = 0
    let peak = 0
    const queue = new RouteUpdateQueue({
      save: async (next) => {
        calls.push(`PUT ${next.name}`)
        peak = Math.max(peak, ++active)
        try {
          if (next.name === 'Earlier') await first.promise
          stored = next
        } finally {
          active--
        }
      },
      reload: async () => {
        calls.push(`GET ${stored.name}`)
        reading.resolve()
        await readback.promise
        queue.sync([stored])
      },
      onError: (cause, name) => errors.push([cause, name]),
    })
    queue.enqueue(route, { ...route, name: 'Earlier' }, () => closed.push('Earlier'))
    const reopened = queue.peek(route)
    queue.enqueue(reopened, { ...reopened, name: 'Later' }, (failed) => closed.push(['Later', failed]))
    assert.deepEqual(calls, ['PUT Earlier'])
    const cause = status === 'offline' ? new TypeError('Failed to fetch') : new ApiError('Earlier rejected', status)
    first.reject(cause)
    await reading.promise
    const denied = status === 401 || status === 403
    assert.deepEqual(calls, ['PUT Earlier', 'GET Smart'])
    assert.equal(queue.peek(route).name, denied ? 'Smart' : 'Later')
    assert.deepEqual(closed, [])
    readback.resolve()
    await queue.whenIdle()
    assert.deepEqual(calls, denied ? ['PUT Earlier', 'GET Smart'] : ['PUT Earlier', 'GET Smart', 'PUT Later', 'GET Later'])
    assert.equal(peak, 1)
    assert.deepEqual(errors, [[cause, 'Earlier']])
    assert.equal(queue.overlays().size, 0)
    assert.equal(stored.name, denied ? 'Smart' : 'Later')
    assert.deepEqual(closed, denied ? [] : [['Later', true]])
  })
}

for (const status of [503, 401, 403]) {
  test(`after a failed write, recovery GET ${status} preserves FIFO only while authorized`, async () => {
    const first = deferred()
    const saved = []
    const errors = []
    const closed = []
    const queue = new RouteUpdateQueue({
      save: async (next) => {
        saved.push(next.name)
        if (saved.length === 1) await first.promise
      },
      reload: async () => {
        if (saved.length === 1) throw new ApiError('read failed', status)
      },
      onError: (cause) => errors.push(cause.message),
    })
    for (const name of ['Earlier', 'Middle', 'Later']) {
      queue.enqueue(route, { ...route, name }, () => closed.push(name))
    }
    first.reject(new ApiError('Earlier rejected', 400))
    await queue.whenIdle()
    assert.deepEqual(saved, status === 503 ? ['Earlier', 'Middle', 'Later'] : ['Earlier'])
    assert.deepEqual(closed, status === 503 ? ['Later'] : [])
    assert.deepEqual(errors, ['Earlier rejected', 'read failed'])
    assert.equal(queue.overlays().size, 0)
  })
}

test('a card patch alone cannot replay a failed form', async () => {
  const first = deferred()
  const saved = []
  let closed = false
  const queue = new RouteUpdateQueue({
    save: async (next) => {
      saved.push(next.name)
      if (saved.length === 1) await first.promise
    },
    reload: async () => {},
  })
  queue.enqueue(route, { ...route, name: 'Earlier' }, () => { closed = true })
  queue.enqueue(route, { maxAttempts: 3 })
  first.reject(new ApiError('Earlier rejected', 400))
  await queue.whenIdle()
  assert.deepEqual(saved, ['Earlier'])
  assert.equal(queue.peek(route), route)
  assert.equal(closed, false)
})

for (const failed of [true, false]) {
  test(`a new page's Later submission survives the earlier successful PUT's ${failed ? 'failed' : 'successful'} readback`, async () => {
    const reading = deferred()
    const earlierRead = deferred()
    const laterRead = deferred()
    const reconciling = deferred()
    const calls = []
    const errors = []
    const closed = []
    let stored = route
    const queue = new RouteUpdateQueue({
      save: async (next) => {
        calls.push(`PUT ${next.name}`)
        stored = next
      },
      reload: async () => {
        calls.push(`GET ${stored.name}`)
        if (stored.name === 'Earlier') {
          reading.resolve()
          await earlierRead.promise
        } else {
          reconciling.resolve()
          await laterRead.promise
        }
        queue.sync([stored])
      },
      onError: (cause) => errors.push(cause.message),
    })
    queue.enqueue(route, { ...route, name: 'Earlier' }, () => closed.push('Earlier'))
    await reading.promise
    const reopened = queue.peek(route)
    queue.enqueue(reopened, { ...reopened, name: 'Later' }, () => closed.push('Later'))
    assert.deepEqual(calls, ['PUT Earlier', 'GET Earlier'])
    if (failed) earlierRead.reject(new Error('read offline'))
    else earlierRead.resolve()
    await reconciling.promise
    assert.deepEqual(calls, ['PUT Earlier', 'GET Earlier', 'PUT Later', 'GET Later'])
    assert.equal(queue.peek(route).name, 'Later')
    assert.deepEqual(closed, [])
    laterRead.resolve()
    await queue.whenIdle()
    assert.equal(stored.name, 'Later')
    assert.deepEqual(closed, ['Later'])
    assert.deepEqual(errors, failed ? ['read offline'] : [])
    assert.equal(queue.overlays().size, 0)
  })
}

for (const status of [401, 403, 503]) {
  test(`readback HTTP ${status} only stops queued form writes when access is denied`, async () => {
    const reading = deferred()
    const read = deferred()
    const saved = []
    const closed = []
    const queue = new RouteUpdateQueue({
      save: async (next) => { saved.push(next.name) },
      reload: async () => {
        if (saved.length === 1) {
          reading.resolve()
          await read.promise
        }
      },
    })
    queue.enqueue(route, { name: 'First' }, () => closed.push('First'))
    await reading.promise
    queue.enqueue(route, { name: 'Second' }, () => closed.push('Second'))
    queue.enqueue(route, { name: 'Third' }, () => closed.push('Third'))
    read.reject(new ApiError('read failed', status))
    await queue.whenIdle()
    assert.deepEqual(saved, status === 503 ? ['First', 'Second', 'Third'] : ['First'])
    assert.deepEqual(closed, status === 503 ? ['Third'] : [])
    assert.equal(queue.overlays().size, 0)
  })
}

test('form submissions behind a card reorder retain its order and are sent FIFO', async () => {
  const card = deferred()
  const saves = []
  let closed = false
  const queue = new RouteUpdateQueue({
    save: async (next) => {
      saves.push([next.name, next.candidates.map((item) => item.id)])
      if (saves.length === 1) await card.promise
    },
    reload: async () => {},
  })
  queue.enqueue(route, { candidates: [...route.candidates].reverse() })
  const editing = queue.peek(route)
  queue.enqueue(editing, { ...editing, name: 'V1' }, () => { closed = true })
  queue.enqueue(editing, { ...editing, name: 'V2' }, () => { closed = true })
  assert.equal(saves.length, 1)
  assert.equal(closed, false)
  card.resolve()
  await queue.whenIdle()
  assert.deepEqual(saves, ['Smart', 'V1', 'V2'].map((name) => [name, ['7-1', '7-0']]))
  assert.equal(closed, true)
})

test('a failed follow-up save reports the error without closing the form for the earlier success', async () => {
  const errors = []
  let stored = route
  let closed = false
  const queue = new RouteUpdateQueue({
    save: async (next) => {
      if (next.name === 'V2') throw new Error('rejected')
      stored = next
    },
    reload: async () => {},
    onError: (cause) => errors.push(cause.message),
  })
  const close = () => { closed = true }
  queue.enqueue(route, { ...route, name: 'V1' }, close)
  queue.enqueue(route, { ...route, name: 'V2' }, close)
  await queue.whenIdle()
  assert.deepEqual(errors, ['rejected'])
  assert.equal(closed, false)
  assert.equal(queue.overlays().size, 0)
  assert.equal(stored.name, 'V1')

  // A retry can match the original form values even though V1 was committed.
  queue.enqueue(route, route, close)
  assert.equal(closed, false)
  await queue.whenIdle()
  assert.equal(stored.name, route.name)
  assert.equal(closed, true)
})

test('serializes and coalesces same-route edits from the latest pending state', async () => {
  const firstSave = deferred()
  let firstStarted
  const started = new Promise((resolve) => { firstStarted = resolve })
  const saves = []
  const reloads = []
  const overlays = []
  const queue = new RouteUpdateQueue({
    save: async (next) => {
      saves.push(next)
      if (saves.length === 1) {
        firstStarted()
        await firstSave.promise
      }
    },
    reload: async () => { reloads.push(true) },
    onChange: (next) => { overlays.push(next) },
    onError: silentError,
  })

  // Blur on the weight input.
  queue.enqueue(route, (latest) => ({
    candidates: latest.candidates.map((candidate) =>
      candidate.id === '7-0' ? { ...candidate, weight: 5 } : candidate,
    ),
  }))
  await started
  assert.equal(saves.length, 1)
  assert.equal(saves[0].candidates[0].weight, 5)

  // Move candidate while the first PUT is still pending; the move builds from
  // the pending weight edit, not the old route object from render.
  queue.enqueue(route, (latest) => {
    const list = latest.candidates
    assert.equal(list[0].weight, 5)
    const next = [...list]
    const [moved] = next.splice(1, 1)
    next.unshift(moved)
    return { candidates: next }
  })
  // A third edit while pending coalesces into the same follow-up save.
  queue.enqueue(route, { maxAttempts: 2 })
  assert.equal(saves.length, 1)

  const pending = queue.peek(route)
  assert.equal(pending.candidates[0].id, '7-1')
  assert.equal(pending.candidates[1].weight, 5)
  assert.equal(pending.maxAttempts, 2)

  firstSave.resolve()
  await queue.whenIdle()

  assert.equal(saves.length, 2)
  assert.equal(saves[0].candidates[0].id, '7-0')
  assert.equal(saves[0].candidates[0].weight, 5)
  assert.equal(saves[1].candidates[0].id, '7-1')
  assert.equal(saves[1].candidates[1].weight, 5)
  assert.equal(saves[1].maxAttempts, 2)
  assert.equal(reloads.length, 1)
  assert.equal(queue.overlays().size, 0)
  assert.equal(overlays.at(-1).size, 0)
})

test('reverting an edit while its first save refreshes keeps the final choice', async () => {
  const first = deferred()
  const saved = []
  const queue = new RouteUpdateQueue({
    save: async (next) => {
      saved.push(next.active)
      if (saved.length === 1) await first.promise
    },
    reload: async () => {},
  })
  queue.enqueue(route, { active: false })
  queue.enqueue(route, { active: true })
  queue.sync([{ ...route, active: false }])
  first.resolve()
  await queue.whenIdle()
  assert.deepEqual(saved, [false, true])
})
test('server refresh rebases pending edits without losing them or newer server fields', async () => {
  const firstSave = deferred()
  const saves = []
  let reloads = 0
  const queue = new RouteUpdateQueue({
    save: async (next) => {
      saves.push(next)
      if (saves.length === 1) await firstSave.promise
    },
    reload: async () => { reloads++ },
    onError: silentError,
  })

  queue.enqueue(route, {
    candidates: route.candidates.map((candidate) =>
      candidate.id === '7-0' ? { ...candidate, weight: 6 } : candidate,
    ),
  })
  assert.equal(saves.length, 1)

  // An unrelated server refresh (rename/description) lands while the first PUT
  // is pending. Pending candidate edits must survive the rebase.
  const synced = queue.sync([{ ...route, name: 'Renamed remotely', description: 'server note' }])
  assert.equal(synced.get(7).name, 'Renamed remotely')
  assert.equal(synced.get(7).description, 'server note')
  assert.equal(synced.get(7).candidates[0].weight, 6)

  // A later edit applies on top of the rebased pending state.
  queue.enqueue(route, (latest) => {
    assert.equal(latest.name, 'Renamed remotely')
    return { candidates: [...latest.candidates].reverse() }
  })

  firstSave.resolve()
  await queue.whenIdle()
  assert.equal(saves.length, 2)
  assert.equal(saves[1].name, 'Renamed remotely')
  assert.equal(saves[1].description, 'server note')
  assert.equal(saves[1].candidates[0].id, '7-1')
  assert.equal(saves[1].candidates[1].weight, 6)
  assert.equal(reloads, 1)
  assert.equal(queue.overlays().size, 0)
})

test('a failed route save drops optimistic edits and re-reads the authoritative route', async () => {
  let error
  let overlays = new Map()
  let reloads = 0
  const saves = []
  const queue = new RouteUpdateQueue({
    save: async (next) => {
      saves.push(next)
      if (saves.length === 1) throw new Error('route rejected')
    },
    reload: async () => { reloads++ },
    onChange: (next) => { overlays = next },
    onError: (cause) => { error = cause },
  })

  queue.enqueue(route, {
    candidates: route.candidates.map((candidate) =>
      candidate.id === '7-0' ? { ...candidate, weight: 9 } : candidate,
    ),
  })
  assert.equal(overlays.get(7).candidates[0].weight, 9)
  await queue.whenIdle()

  assert.equal(error.message, 'route rejected')
  assert.equal(reloads, 1)
  assert.equal(overlays.size, 0)
  assert.equal(queue.peek(route).candidates[0].weight, 1)

  // After the reload, the next edit starts from the authoritative route rather
  // than resurrecting the failed optimistic weight.
  const reloaded = { ...route, name: 'Reloaded' }
  queue.enqueue(reloaded, (latest) => {
    assert.equal(latest.name, 'Reloaded')
    return {
      candidates: latest.candidates.map((candidate) =>
        candidate.id === '7-1' ? { ...candidate, weight: 4 } : candidate,
      ),
    }
  })
  await queue.whenIdle()
  assert.equal(saves.length, 2)
  assert.equal(saves[1].name, 'Reloaded')
  assert.equal(saves[1].candidates[0].weight, 1)
  assert.equal(saves[1].candidates[1].weight, 4)
  assert.equal(reloads, 2)
  assert.equal(overlays.size, 0)
})

test('a failed reconciliation is reported as a failed path instead of being swallowed', async () => {
  const errors = []
  const queue = new RouteUpdateQueue({
    save: async () => { throw new Error('put offline') },
    reload: async () => { throw new Error('read offline') },
    onError: (cause) => errors.push(cause.message),
  })
  queue.enqueue(route, { name: 'Draft' })
  await queue.whenIdle()
  assert.deepEqual(errors, ['put offline', 'read offline'])
  assert.equal(queue.overlays().size, 0)
  assert.equal(queue.peek(route).name, 'Smart')
})

test('one route queue keeps FIFO ordering when a page subscriber is replaced', async () => {
  const oldPut = deferred()
  const saves = []
  const queue = new RouteUpdateQueue({
    save: async (next) => {
      saves.push(next.name)
      if (saves.length === 1) await oldPut.promise
    },
    reload: async () => {},
  })
  queue.enqueue(route, { name: 'Old page' })
  // A new RoutingView instance subscribes to the same workspace queue and
  // submits before the old PUT has answered.
  queue.enqueue({ ...route, name: 'Old page' }, { name: 'New page' })
  assert.deepEqual(saves, ['Old page'])
  oldPut.resolve()
  await queue.whenIdle()
  assert.deepEqual(saves, ['Old page', 'New page'])
})

test('no-op edits do not schedule a route save or leave an overlay behind', async () => {
  let saves = 0
  const queue = new RouteUpdateQueue({
    save: async () => { saves++ },
    reload: async () => {},
    onError: silentError,
  })
  queue.enqueue(route, { name: route.name })
  queue.enqueue(route, (latest) => ({
    candidates: latest.candidates.map((candidate) => ({ ...candidate })),
  }))
  await queue.whenIdle()
  assert.equal(saves, 0)
  assert.equal(queue.overlays().size, 0)
  assert.equal(queue.peek(route), route)
})

for (const status of ['offline', 503, 200, 401, 403]) {
  test(`a second card reorder waits for the first readback (${status}) and stops only on access denial`, async () => {
    const started = deferred()
    const read = deferred()
    const [a, b] = route.candidates
    const c = { ...b, id: '7-2', model: 'model-c' }
    let server = { ...route, candidates: [a, b, c] }
    let page = server
    const calls = []
    const errors = []
    const order = (value) => value.candidates.map(({ model }) => model.at(-1)).join()
    const queue = new RouteUpdateQueue({
      save: async (next) => {
        calls.push(`PUT ${order(next)}`)
        server = next
      },
      reload: async () => {
        calls.push(`GET ${order(server)}`)
        if (calls.length === 2) {
          started.resolve()
          await read.promise
        }
        page = server
        queue.sync([page])
      },
      onError: (cause) => errors.push(cause.status ?? cause.message),
    })
    queue.enqueue(page, { candidates: [b, a, c] })
    await started.promise
    queue.enqueue(page, { candidates: [b, c, a] })
    assert.equal(order(queue.peek(page)), 'b,c,a')
    assert.deepEqual(calls, ['PUT b,a,c', 'GET b,a,c'])
    if (status === 200) read.resolve()
    else read.reject(status === 'offline' ? new Error(status) : new ApiError('read failed', status))
    await queue.whenIdle()
    assert.deepEqual(errors, status === 200 ? [] : [status])
    assert.equal(queue.overlays().size, 0)
    if (status === 401 || status === 403) {
      assert.deepEqual(calls, ['PUT b,a,c', 'GET b,a,c'])
      assert.equal(order(server), 'b,a,c')
    } else {
      assert.deepEqual(calls, ['PUT b,a,c', 'GET b,a,c', 'PUT b,c,a', 'GET b,c,a'])
      assert.equal(order(server), 'b,c,a')
      assert.equal(order(queue.peek(page)), 'b,c,a')
    }
  })
}
