import type { Database } from './sqlite'
import type { StoredEditorHistory } from './editor-history'
import { posterSourceVersionIds } from './poster-sources'

// The version number is the user-facing slot. A physical id always identifies
// the exact pixels a recipe, history step or poster was created from.
export function restoreVersionHeads(db: Database, artworkId: string, state: StoredEditorHistory, cursor: number) {
  const backwards = cursor < state.cursor
  const steps = state.steps.slice(Math.min(cursor, state.cursor) + 1, Math.max(cursor, state.cursor) + 1)
  for (const { entry, replacesVersionId } of backwards ? steps.reverse() : steps) {
    if (!replacesVersionId) continue
    const [show, hide] = backwards ? [replacesVersionId, entry.versionId] : [entry.versionId, replacesVersionId]
    const { changes } = db.run('UPDATE artwork_versions SET superseded = (id = ?) WHERE artwork_id = ? AND id IN (?, ?)', [hide, artworkId, hide, show])
    if (changes !== 2) throw new Error('无法还原版本，历史数据不完整')
  }
}

export function pruneRevisions(db: Database, artworkId: string, state: StoredEditorHistory) {
  const rows = db.rows(`SELECT id, superseded, adjustment_json, edit_recipe_json, version_number FROM artwork_versions WHERE artwork_id = ?`, [artworkId])
  if (!rows?.some(row => row[1])) return
  const keep = posterSourceVersionIds(db, artworkId)
  keep.add(state.baseline.appliedVersionId)
  for (const { entry, appliedVersionId, replacesVersionId } of state.steps) {
    keep.add(entry.versionId)
    if (appliedVersionId) keep.add(appliedVersionId)
    if (replacesVersionId) keep.add(replacesVersionId)
  }
  const bases = new Map<string, string>()
  for (const [id, hidden, adjustment, recipe, number] of rows) {
    if (!hidden || (number === 1 && id === 'original-' + artworkId)) keep.add(String(id))
    if (typeof adjustment === 'string') bases.set(String(id), JSON.parse(adjustment).sourceVersionId)
    else if (typeof recipe === 'string') bases.set(String(id), JSON.parse(recipe).versionId)
  }
  // Set iteration includes newly added bases, including chained edit recipes.
  for (const id of keep) {
    const base = bases.get(id)
    if (base) keep.add(base)
  }
  for (const [id, hidden] of rows) {
    if (hidden && !keep.has(String(id))) db.run('DELETE FROM artwork_versions WHERE id = ? AND artwork_id = ?', [id, artworkId])
  }
}
