export type ProviderKeyDraftState<Check = unknown, Probe = unknown> = {
  id: number
  value: string
  sourceRevision: number
  configured: boolean
  models: string[] | null
  error: string | null
  check: Check | null
  probe: Probe | null
  endpointId: number
  storedId: number | null
}

export type ProviderEndpointDraftState = {
  id: number
  storedId: number | null
}

export type ProviderKeyWireDraft = {
  value: string
  models: string[] | null
  storedId: number | null
  endpointId: number
}

// Keep the selected models, but invalidate requests even if the operator
// restores the original key or address before detection finishes.
function resetKeySource<Check, Probe>(key: ProviderKeyDraftState<Check, Probe>, value = key.value) {
  return { ...key, value, sourceRevision: key.sourceRevision + 1, error: null, check: null, probe: null }
}

export function updateProviderKeyValue<Check, Probe>(
  drafts: ProviderKeyDraftState<Check, Probe>[],
  id: number,
  value: string,
): ProviderKeyDraftState<Check, Probe>[] {
  return drafts.map((key) => key.id === id ? resetKeySource(key, value) : key)
}

export function invalidateEndpointKeys<Check, Probe>(
  drafts: ProviderKeyDraftState<Check, Probe>[],
  endpointId: number,
): ProviderKeyDraftState<Check, Probe>[] {
  return drafts.map((key) => key.endpointId === endpointId ? resetKeySource(key) : key)
}

// A key can only serve the provider models its own catalog lists, so a
// limited scope starts from that intersection in provider order; models the
// upstream lists but the provider does not carry are not part of the scope.
export function detectedKeyScope(catalog: string[], detected: string[]): string[] {
  const available = new Set(detected)
  return catalog.filter((model) => available.has(model))
}

// Checkbox edits replace the scope array. Both the scope and its source
// must still match for a detection result or error to apply.
export function applyKeyScopeDetection<Check, Probe>(
  drafts: ProviderKeyDraftState<Check, Probe>[],
  atStart: ProviderKeyDraftState<Check, Probe>,
  result: { models?: string[]; error: string | null },
): ProviderKeyDraftState<Check, Probe>[] {
  return drafts.map((key) =>
    key.id === atStart.id && key.sourceRevision === atStart.sourceRevision &&
    key.models !== null && key.models === atStart.models
      ? { ...key, ...result }
      : key,
  )
}

// A stored key with a non-empty value is replaced in place by its stored id
// (providerInput emits it only in key_replacements), so it must not also enter
// removed_key_ids. Blank stored keys stay untouched; dropped endpoints still
// remove their stored keys.
export function planProviderKeySave<Check, Probe, Endpoint extends ProviderEndpointDraftState>(
  keyDrafts: ProviderKeyDraftState<Check, Probe>[],
  endpointDrafts: Endpoint[],
  mode: 'single' | 'unified',
  removedKeyIds: readonly number[],
  existing: boolean,
): {
  activeDrafts: Endpoint[]
  submitKeys: ProviderKeyDraftState<Check, Probe>[]
  wireKeys: ProviderKeyWireDraft[]
  removed: number[]
} {
  const activeDrafts = mode === 'unified' ? endpointDrafts : endpointDrafts.slice(0, 1)
  const activeIds = new Set(activeDrafts.map((entry) => entry.id))
  const submitKeys = keyDrafts.filter(
    (key) => activeIds.has(key.endpointId) && (key.configured || key.value.trim() !== ''),
  )
  const removed = existing ? [...removedKeyIds] : []
  if (existing) {
    for (const key of keyDrafts) {
      if (key.storedId === null || activeIds.has(key.endpointId)) continue
      if (!removed.includes(key.storedId)) removed.push(key.storedId)
    }
  }
  const wireKeys: ProviderKeyWireDraft[] = submitKeys.map((key) => ({
    value: key.value.trim(),
    models: key.models,
    storedId: key.storedId,
    endpointId: endpointDrafts.find((entry) => entry.id === key.endpointId)?.storedId ?? -key.endpointId,
  }))
  return { activeDrafts, submitKeys, wireKeys, removed }
}
