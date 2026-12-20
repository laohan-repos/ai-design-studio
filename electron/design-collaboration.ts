import { randomUUID } from 'node:crypto'
import type { DesignCandidate } from '../src/lib/design-candidates'
import type { PosterContent, PosterOperation } from '../src/lib/poster'
import type { Database } from './sqlite'

export type CandidateContent = { content: PosterContent; operations: PosterOperation[] }
export type NewCandidate = Omit<DesignCandidate, 'candidateId' | 'createdAt'> & CandidateContent

export function initializeDesignCollaboration(db: Database) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS design_changes (
      design_id TEXT NOT NULL REFERENCES designs(id) ON DELETE CASCADE,
      revision INTEGER NOT NULL,
      entry_revision INTEGER NOT NULL,
      layers_json TEXT NOT NULL,
      actor TEXT NOT NULL,
      PRIMARY KEY (design_id, revision)
    );
    CREATE TABLE IF NOT EXISTS design_candidates (
      id TEXT PRIMARY KEY,
      design_id TEXT NOT NULL REFERENCES designs(id) ON DELETE CASCADE,
      base_revision INTEGER NOT NULL,
      revision INTEGER NOT NULL,
      layer_ids_json TEXT NOT NULL,
      label TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      content_json TEXT NOT NULL,
      operations_json TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_design_candidates_design ON design_candidates(design_id, created_at DESC);
  `)
}

// Undo/redo changes the history cursor, but the revision clock is monotonic.
// Keep the footprint separate from the truncatable history so a stale edit
// cannot cross an undo or slip through after a branch was pruned.
function writersSince(db: Database, id: string, from: number, current: number) {
  const layers = new Map<string, 'ai' | 'user'>()
  if (from === current) return layers
  if (!Number.isSafeInteger(from) || from < 1 || from > current) return undefined
  const rows = db.rows(`SELECT layers_json, actor FROM design_changes
    WHERE design_id = ? AND revision > ? AND revision <= ? ORDER BY revision`, [id, from, current])
  // A pre-M3 revision has no journal. Never assume that an unknown edit was safe.
  if (rows.length !== current - from) return undefined
  for (const [value, actor] of rows) {
    const ids: string[] = JSON.parse(String(value))
    if (ids.includes('*')) return undefined
    // A later AI edit must not hide an earlier user change on the same layer.
    for (const layer of ids) {
      if (layers.get(layer) !== 'user') layers.set(layer, actor === 'ai' ? 'ai' : 'user')
    }
  }
  return layers
}

export function changesSince(db: Database, id: string, from: number, current: number): string[] {
  const writers = writersSince(db, id, from, current)
  return writers ? [...writers.keys()] : ['*']
}

export function canPreferUser(db: Database, id: string, from: number, current: number, layerIds: readonly string[]) {
  return layerIds.length === 1 && writersSince(db, id, from, current)?.get(layerIds[0]) === 'ai'
}

const metadata = `id AS candidateId, design_id AS designId, base_revision AS baseRevision, revision,
  layer_ids_json AS layers, label, created_at AS createdAt`

function describe(row: Record<string, unknown>): DesignCandidate {
  return {
    candidateId: String(row.candidateId), designId: String(row.designId), baseRevision: Number(row.baseRevision),
    revision: Number(row.revision), layerIds: JSON.parse(String(row.layers)), label: String(row.label),
    createdAt: Number(row.createdAt)
  }
}

export function insertCandidate(db: Database, input: NewCandidate): DesignCandidate {
  const { designId, baseRevision, revision, layerIds, label, content, operations } = input
  const candidateId = 'candidate:' + randomUUID()
  const createdAt = Date.now()
  db.run(`INSERT INTO design_candidates
    (id, design_id, base_revision, revision, layer_ids_json, label, created_at, content_json, operations_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`, [candidateId, designId, baseRevision, revision, JSON.stringify(layerIds),
    label, createdAt, JSON.stringify(content), JSON.stringify(operations)])
  return { candidateId, designId, baseRevision, revision, layerIds, label, createdAt }
}

export function listCandidates(db: Database, designId: string) {
  return db.all(`SELECT ${metadata} FROM design_candidates WHERE design_id = ? ORDER BY created_at DESC, rowid DESC`,
    [designId]).map(describe)
}

export function getCandidate(db: Database, designId: string, candidateId: string): DesignCandidate & CandidateContent {
  const row = db.get(`SELECT ${metadata}, content_json, operations_json FROM design_candidates
    WHERE design_id = ? AND id = ?`, [designId, candidateId])
  if (!row) throw new Error('找不到该设计稿的 AI 备选方案')
  return { ...describe(row), content: JSON.parse(String(row.content_json)), operations: JSON.parse(String(row.operations_json)) }
}

export function removeCandidate(db: Database, designId: string, candidateId: string) {
  const { changes } = db.run('DELETE FROM design_candidates WHERE design_id = ? AND id = ?', [designId, candidateId])
  if (!changes) throw new Error('找不到该设计稿的 AI 备选方案')
}
