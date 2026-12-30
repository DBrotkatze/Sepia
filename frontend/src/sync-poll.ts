const POLL_MS = 1500
const MAX_FAILURES = 3

/** Follow one sync at a time. A missing job is definitive, a failed read may be transient. */
export function pollSyncJob<Job>(
  read: () => Promise<Job | null>,
  track: (job: Job) => boolean,
  unavailable: () => void,
) {
  let stopped = false
  let failures = 0
  const follow = async () => {
    let job: Job | null
    try {
      job = await read()
    } catch {
      if (stopped) return
      if (++failures >= MAX_FAILURES) return unavailable()
      timer = setTimeout(follow, POLL_MS)
      return
    }
    if (stopped) return
    if (!job) return unavailable()
    failures = 0
    if (track(job)) timer = setTimeout(follow, POLL_MS)
  }
  let timer = setTimeout(follow, POLL_MS)
  return () => {
    stopped = true
    clearTimeout(timer)
  }
}
