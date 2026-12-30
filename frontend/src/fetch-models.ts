// Pure helpers for the provider "fetch models" dialog. Detection runs against
// every key of the provider's first address (unified channels share one model
// catalog across addresses); results are merged into a union and kept per key.

export type KeyDetection = { keyId: number; models: string[] | null; error: string | null }

/** How many keys the console asks at once when it detects models, tests keys
 *  or probes inference. It matches the gateway's own limit for the hourly
 *  model sync, so one click never opens one request per key. */
export const KEY_PROBE_CONCURRENCY = 4

/** Runs `task` for every item with at most `limit` tasks in flight and hands
 *  each result to `onResult` the moment it lands. Resolves with every result
 *  in item order; a rejected task rejects the run, as `Promise.all` would. */
export async function runWithConcurrency<T, R>(items: readonly T[], limit: number, task: (item: T) => Promise<R>, onResult: (result: R) => void): Promise<R[]> {
  const results: R[] = new Array(items.length)
  let next = 0
  const worker = async () => {
    while (next < items.length) {
      const index = next++
      const result = await task(items[index])
      results[index] = result
      onResult(result)
    }
  }
  await Promise.all(Array.from({ length: Math.min(Math.max(limit, 1), items.length) }, worker))
  return results
}

/** Union of every successful key's catalog, de-duplicated, first-seen order. */
export function mergeDetectedModels(results: KeyDetection[]): string[] {
  const seen: string[] = []
  for (const result of results) {
    for (const model of result.models || []) {
      if (!seen.includes(model)) seen.push(model)
    }
  }
  return seen
}

/** Case-insensitive substring filter shared by the union and per-key lists. */
export function filterModels(models: string[], query: string): string[] {
  const needle = query.trim().toLowerCase()
  if (!needle) return models
  return models.filter((model) => model.toLowerCase().includes(needle))
}

/** Merge a selection into the configured list without duplicates, keeping order. */
export function addSelectedModels(current: string[], selected: string[]): string[] {
  const merged = [...current]
  for (const model of selected) {
    if (!merged.includes(model)) merged.push(model)
  }
  return merged
}