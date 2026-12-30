import type { Plugin } from './workspace'

export type PluginEditor = { id: number; plugin: Plugin; isCurrent: () => boolean }

// Reopening the same plugin starts a new draft, even while the old PUT is pending.
export function createPluginEditors() {
  let nextId = 0
  let currentId: number | null = null
  return {
    open(plugin: Plugin): PluginEditor {
      const id = ++nextId
      currentId = id
      return { id, plugin, isCurrent: () => currentId === id }
    },
    close() {
      currentId = null
    },
  }
}
