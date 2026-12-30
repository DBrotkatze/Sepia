import type { Provider, RouteRule } from './workspace'
import type { KeyPolicyDraft } from './key-policy'

/// Virtual built-in model group served by the gateway (policy.rs
/// ALL_ROUTES_GROUP_ID): every enabled route slug plus its candidate models,
/// recomputed live. Never stored, edited or deleted.
export const ALL_ROUTES_GROUP_ID = -1

export function setVisibleMembers(members: string[], visible: string[], selected: boolean) {
  if (selected) return [...new Set([...members, ...visible])]
  const visibleSet = new Set(visible)
  return members.filter((member) => !visibleSet.has(member))
}

export function setVisibleKeyModels(
  draft: KeyPolicyDraft,
  field: 'routeModels' | 'providerModels',
  visible: string[],
  groupGranted: ReadonlyMap<string, string>,
  selected: boolean,
): KeyPolicyDraft {
  // Locked rows can also have an explicit grant. Leave that grant untouched.
  const editable = visible.filter((model) => !groupGranted.has(model))
  return { ...draft, [field]: setVisibleMembers(draft[field], editable, selected) }
}

export function scopedModels(providers: Pick<Provider, 'modelsList'>[], routes: Pick<RouteRule, 'id' | 'active' | 'slug' | 'name'>[]) {
  const routeModels = []
  const seenRoutes = new Set<string>()
  for (const route of routes) {
    if (!route.active) continue
    const value = route.slug || String(route.id)
    if (seenRoutes.has(value)) continue
    seenRoutes.add(value)
    routeModels.push({ value, label: route.name || value, detail: value, route: true })
  }
  const providerModels = [...new Set(providers.flatMap((provider) => provider.modelsList))].map((model) => ({ value: model, label: model, detail: '', route: false }))
  return [...routeModels, ...providerModels]
}

/// Current members of the built-in all-routes group, mirroring the backend:
/// enabled route slugs first, then their enabled candidate models, deduplicated.
export function allRouteModels(routes: Pick<RouteRule, 'id' | 'active' | 'slug' | 'candidates'>[]) {
  const members: string[] = []
  for (const route of routes) {
    if (!route.active) continue
    const slug = route.slug || String(route.id)
    if (!members.includes(slug)) members.push(slug)
    for (const candidate of route.candidates || []) {
      if (candidate.enabled && !members.includes(candidate.model)) members.push(candidate.model)
    }
  }
  return members
}
