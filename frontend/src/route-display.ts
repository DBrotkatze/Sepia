import type { RequestRecord, RouteCandidate, RouteRule } from './workspace'

export function routeDisplayCandidates(route: RouteRule): RouteCandidate[] {
  return (route.candidates || []).filter((candidate) => candidate.enabled)
}

// Candidate edits operate on the FULL saved list by identity (never on the
// enabled-only display projection), so reordering or removing one candidate
// keeps every other candidate's position, weight and enabled state intact.
// Each helper returns the next list, or null when the edit is a no-op.

export function moveRouteCandidate(
  list: readonly RouteCandidate[],
  candidateId: string,
  direction: -1 | 1,
): RouteCandidate[] | null {
  const index = list.findIndex((item) => item.id === candidateId)
  const target = index + direction
  if (index < 0 || target < 0 || target >= list.length) return null
  const next = [...list]
  const [moved] = next.splice(index, 1)
  next.splice(target, 0, moved)
  return next
}

export function reorderRouteCandidates(
  list: readonly RouteCandidate[],
  sourceId: string,
  targetId: string,
): RouteCandidate[] | null {
  if (!sourceId || sourceId === targetId) return null
  const source = list.findIndex((item) => item.id === sourceId)
  const target = list.findIndex((item) => item.id === targetId)
  if (source < 0 || target < 0 || source === target) return null
  const next = [...list]
  const [moved] = next.splice(source, 1)
  next.splice(target, 0, moved)
  return next
}

export function removeRouteCandidate(
  list: readonly RouteCandidate[],
  candidateId: string,
): RouteCandidate[] | null {
  if (!list.some((item) => item.id === candidateId)) return null
  return list.filter((item) => item.id !== candidateId)
}

export function latestSuccessfulRouteRequest(route: RouteRule, requests: RequestRecord[]) {
  return requests.find((request) => request.route === route.slug && request.status === 'success')
}
