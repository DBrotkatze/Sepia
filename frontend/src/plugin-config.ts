export type ConfigSchema = {
  type?: string
  properties?: Record<string, { type?: string; description?: string; default?: unknown }>
}

export function isPluginInteger(raw: string) {
  return /^[+-]?\d+$/.test(raw) && Number.isSafeInteger(Number(raw))
}

// Keep the original digits for the editor where JSON.parse exposes them.
// Older engines still produce an out-of-range number that fails validation.
export function parsePluginList(text: string) {
  const sources = new WeakMap<object, Map<string, string>>()
  const plugins = JSON.parse(text, function (this: object, key, value, context?: { source?: string }) {
    if (typeof value === 'number' && Math.abs(value) > Number.MAX_SAFE_INTEGER && context?.source) {
      if (!sources.has(this)) sources.set(this, new Map())
      sources.get(this)!.set(key, context.source)
    }
    return value
  })
  // Only the schema can distinguish integer fields from ordinary JSON numbers.
  for (const plugin of plugins) {
    const fields = sources.get(plugin.config)
    if (!fields) continue
    const schema: ConfigSchema = plugin.config_schema
    for (const [key, source] of fields) {
      if (schema?.properties?.[key]?.type === 'integer') plugin.config[key] = source
    }
  }
  return plugins
}
