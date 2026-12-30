/** A component owns one poller per independent read. */
export function createPoll<T>(
  read: (options: { inFlight: Map<string, Promise<T>> }) => Promise<T>,
  apply: (value: T) => void,
  fail: (cause: unknown) => void,
) {
  const inFlight = new Map<string, Promise<T>>()
  let pending: Promise<T> | undefined
  let issued = 0
  let settled = 0

  const poll = async () => {
    const response = read({ inFlight })
    // The client coalesces overlapping ticks. Subscribe only once per GET.
    if (response === pending) return
    pending = response
    const request = ++issued
    try {
      const value = await response
      // Ordinary reads supersede older ones only when they settle.
      if (request < settled) return
      settled = request
      apply(value)
    } catch (cause) {
      if (request < settled) return
      settled = request
      fail(cause)
    } finally {
      if (pending === response) pending = undefined
    }
  }

  const invalidate = () => {
    settled = ++issued
    inFlight.clear()
    pending = undefined
  }
  const refresh = () => {
    invalidate()
    return poll()
  }
  return { poll, refresh, invalidate }
}
