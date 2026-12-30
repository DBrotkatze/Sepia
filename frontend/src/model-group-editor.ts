// Searching changes the visible set but must never unlock a pending draft.
export function modelGroupEditorControls(saving: boolean, visibleCount: number) {
  return {
    draftDisabled: saving,
    bulkDisabled: saving || visibleCount === 0,
  }
}
