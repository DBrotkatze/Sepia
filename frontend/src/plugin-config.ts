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

export type PluginConfigIssue =
  | { issue: 'pluginConfigInvalid' }
  | { issue: 'pluginConfigIntegerInvalid'; field: string }

export function pluginConfigRequest(
  stored: Record<string, unknown>,
  properties: Record<string, { type?: string }>,
  draft: Record<string, string>,
): { request: Record<string, unknown> } | PluginConfigIssue | null {
  const entries = Object.entries(properties)
  if (!entries.length) return null

  // The gateway replaces the whole config, including fields absent from this schema.
  const config = { ...stored }
  for (const [key, property] of entries) {
    const raw = (draft[key] || '').trim()
    if (!raw) {
      delete config[key]
      continue
    }
    if (property.type === 'integer') {
      // A decimal that is not a safe integer would be rounded silently before the PUT.
      if (!isPluginInteger(raw)) return { issue: 'pluginConfigIntegerInvalid', field: key }
      config[key] = Number(raw)
    } else if (property.type === 'number') {
      const parsed = Number(raw)
      if (!Number.isFinite(parsed)) return { issue: 'pluginConfigInvalid' }
      config[key] = parsed
    } else if (property.type === 'boolean') {
      config[key] = raw === 'true'
    } else if (property.type === 'array' || property.type === 'object') {
      try {
        config[key] = JSON.parse(raw)
      } catch {
        return { issue: 'pluginConfigInvalid' }
      }
    } else {
      config[key] = raw
    }
  }
  return { request: config }
}
