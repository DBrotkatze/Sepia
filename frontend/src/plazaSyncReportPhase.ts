export function plazaSyncReportPhase(phase: string, result: unknown) {
  // Cancellation can arrive after the catalog changes have been committed.
  return phase === 'cancelled' && result != null ? 'done' : phase
}
