import type { Database } from './sqlite'
import type { PosterContent } from '../src/lib/poster'

// Track references while the source is live. Only copy image bytes when its
// artwork is deleted, once per version regardless of the number of posters.
export function initializePosterSources(db: Database) {
  const indexed = db.rows("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'poster_source_refs'").length > 0
  db.exec(`
    CREATE TABLE IF NOT EXISTS poster_source_refs (
      poster_id TEXT NOT NULL,
      source_id TEXT NOT NULL,
      version_id TEXT NOT NULL,
      PRIMARY KEY (poster_id, source_id, version_id)
    );
    CREATE INDEX IF NOT EXISTS idx_poster_source ON poster_source_refs(source_id, version_id);
    CREATE TABLE IF NOT EXISTS poster_retained_sources (
      source_id TEXT NOT NULL,
      version_id TEXT NOT NULL,
      image_data BLOB NOT NULL,
      PRIMARY KEY (source_id, version_id)
    );
  `)
  return !indexed
}

export function posterSourceVersionIds(db: Database, sourceId?: string) {
  const rows = db.rows(`
    SELECT DISTINCT COALESCE(NULLIF(ref.version_id, ''), art.current_version_id)
    FROM poster_source_refs ref LEFT JOIN artworks art ON art.id = ref.source_id
    ${sourceId === undefined ? '' : 'WHERE ref.source_id = ?'}
  `, sourceId === undefined ? [] : [sourceId])
  return new Set(rows.flatMap(([id]) => typeof id === 'string' ? [id] : []))
}

function pruneRetainedSources(db: Database) {
  db.run(`DELETE FROM poster_retained_sources WHERE NOT EXISTS (
    SELECT 1 FROM poster_source_refs ref WHERE ref.source_id = poster_retained_sources.source_id
      AND ref.version_id = poster_retained_sources.version_id
  )`)
}

export function syncPosterSources(db: Database, posterId: string, subjectVersion: string,
  contents: (PosterContent | undefined)[], migrating: boolean, subjectId = posterId, copyFrom?: string) {
  const references = new Map<string, [string, string]>()
  // Old backgrounds may have followed their artwork's current version.
  const include = (sourceId: string, versionId = '') => {
    references.set(JSON.stringify([sourceId, versionId]), [sourceId, versionId])
  }
  include(subjectId, subjectVersion)
  for (const content of contents) {
    if (content?.background.type === 'image') include(content.background.artworkId, content.background.versionId)
    for (const layer of content?.imageLayers ?? []) include(layer.artworkId, layer.versionId)
  }
  const previous = db.rows('SELECT source_id, version_id FROM poster_source_refs WHERE poster_id = ?', [posterId])
  let removed = false
  for (const [sourceId, versionId] of previous) {
    if (references.delete(JSON.stringify([sourceId, versionId]))) continue
    db.run('DELETE FROM poster_source_refs WHERE poster_id = ? AND source_id = ? AND version_id = ?', [posterId, sourceId, versionId])
    removed = true
  }
  for (const [sourceId, versionId] of references.values()) {
    // A source can disappear while the service asynchronously decodes it.
    // Reject that edit in the write transaction. Existing damaged projects
    // should still open so the affected layers can be repaired or removed.
    if (!migrating && !db.rows(`
      SELECT 1 FROM artwork_versions v JOIN artworks a ON a.id = v.artwork_id
      WHERE a.id = ? AND v.id = COALESCE(NULLIF(?, ''), a.current_version_id)
    `, [sourceId, versionId]).length) {
      // A copy can inherit its parent's retained pixels. No other document
      // can use an arbitrary deleted source ID to recover hidden assets.
      if (!copyFrom || !db.get(`SELECT 1 FROM poster_source_refs JOIN poster_retained_sources USING (source_id, version_id)
          WHERE poster_id = ? AND source_id = ? AND version_id = ?`, [copyFrom, sourceId, versionId])) {
        throw new Error('图片或版本已删除，无法将它加入海报')
      }
    }
    db.run('INSERT INTO poster_source_refs (poster_id, source_id, version_id) VALUES (?, ?, ?)', [posterId, sourceId, versionId])
  }
  if (removed) pruneRetainedSources(db)
}

export function releasePosterSources(db: Database, posterId: string) {
  db.run('DELETE FROM poster_source_refs WHERE poster_id = ?', [posterId])
  pruneRetainedSources(db)
}

export function retainDeletedSources(db: Database, column: 'id' | 'canvas_id', value: string) {
  // Do not retain references owned only by posters being deleted together.
  const { changes } = db.run(`DELETE FROM poster_source_refs WHERE poster_id IN (SELECT id FROM artworks WHERE ${column} = ?)`, [value])
  const removedDesigns = column === 'canvas_id' && db.run(
    'DELETE FROM poster_source_refs WHERE poster_id IN (SELECT id FROM designs WHERE canvas_id = ?)', [value]).changes
  if (changes || removedDesigns) pruneRetainedSources(db)
  db.run(`
    INSERT OR IGNORE INTO poster_retained_sources (source_id, version_id, image_data)
    SELECT ref.source_id, ref.version_id, v.image_data
    FROM artworks a JOIN poster_source_refs ref ON ref.source_id = a.id
    JOIN artwork_versions v ON v.artwork_id = a.id AND v.id = COALESCE(NULLIF(ref.version_id, ''), a.current_version_id)
    WHERE a.${column} = ?
  `, [value])
}

export function retainedPosterBytes(db: Database, posterId: string, sourceId: string, versionId = '') {
  const bytes = db.rows(`
    SELECT retained.image_data FROM poster_retained_sources retained
    JOIN poster_source_refs ref USING (source_id, version_id)
    WHERE ref.poster_id = ? AND ref.source_id = ? AND ref.version_id = ?
  `, [posterId, sourceId, versionId])[0]?.[0]
  return bytes instanceof Uint8Array ? Buffer.from(bytes) : undefined
}
