/** The install job an accepted package starts (`POST /plugins/install` → `202`). */
export type InstallJob = {
  startedAt: string
  phase: 'validating' | 'migrating' | 'storing' | 'reloading' | 'done' | 'failed' | string
  error: string
}

const MAX_EMPTY_POLLS = 3

// The gateway only remembers the latest install. A different job replaces
// ours immediately, but a missing snapshot can be transient.
export function nextInstallPoll(job: InstallJob, next: InstallJob | null, emptyPolls: number) {
  if (next) return next.startedAt === job.startedAt ? { job: next, emptyPolls: 0 } : null
  if (emptyPolls + 1 >= MAX_EMPTY_POLLS) return null
  return { job, emptyPolls: emptyPolls + 1 }
}
