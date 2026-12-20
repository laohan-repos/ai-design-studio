import { randomUUID } from 'node:crypto'
import { designCopy, designName, designRevision, newDesign, type DesignSummary } from '../src/lib/design'
import { changedLayers } from '../src/lib/design-changes'
import { initialContent, posterId, type PosterContent } from '../src/lib/poster'
import type { EditorPosterHistoryEdit } from '../src/lib/editor-history'
import type { PosterPixelTileWrite } from '../src/lib/poster-pixels'
import type { StoredPoster, StudioDatabase } from './database'
import type { PosterStorage } from './poster-service'
import type { Database } from './sqlite'
import { appendEditorHistory, describeEditorHistory, editorStateAt, type StoredEditorHistory } from './editor-history'
import { releasePosterSources, syncPosterSources } from './poster-sources'
import { PosterTiles } from './poster-tiles'
import { designCardHeight, designCardWidth, initializeDesignCards, placeDesignCard } from './design-cards'
import { DesignRequests, initializeDesignRequests } from './design-requests'
import { canPreferUser, changesSince, getCandidate, initializeDesignCollaboration, insertCandidate, listCandidates,
  removeCandidate, type NewCandidate } from './design-collaboration'

export function initializeDesigns(db: Database) {
  // Source IDs identify immutable pixels, not parents. Only deletion of the
  // containing canvas (or an explicit delete) removes the design.
  db.exec(`
    CREATE TABLE IF NOT EXISTS designs (
      id TEXT PRIMARY KEY,
      canvas_id TEXT NOT NULL REFERENCES canvases(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      source_artwork_id TEXT NOT NULL,
      source_version_id TEXT NOT NULL,
      revision INTEGER NOT NULL,
      content_json TEXT NOT NULL,
      state_json TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_designs_canvas ON designs(canvas_id, updated_at DESC);
    CREATE TABLE IF NOT EXISTS design_pixel_tiles (
      design_id TEXT NOT NULL REFERENCES designs(id) ON DELETE CASCADE,
      id TEXT NOT NULL,
      image_data BLOB NOT NULL,
      PRIMARY KEY(design_id, id)
    );
  `)
  initializeDesignCards(db)
  initializeDesignRequests(db)
  initializeDesignCollaboration(db)
}

const summaryQuery = `SELECT id AS designId, canvas_id AS canvasId, name, source_artwork_id AS sourceArtworkId,
  source_version_id AS sourceVersionId, revision, created_at AS createdAt, updated_at AS updatedAt,
  c.x, c.y, ${designCardWidth} AS width, c.height, c.group_id AS groupId
  FROM designs JOIN design_cards c ON c.design_id = designs.id`
const stale = '设计稿已更新或删除，请重新打开'

// This adapter gives the existing layer engine a separate document namespace.
// Its legacy artworkId parameter is the document key here. Only sourceArtworkId
// resolves the subject. Photo history and version heads are never written here.
export class DesignStore implements PosterStorage {
  private tiles: PosterTiles
  readonly requests: DesignRequests

  constructor(private db: Database, private studio: StudioDatabase, private write: <T>(action: () => T) => Promise<T>) {
    this.tiles = new PosterTiles(db, 'design_pixel_tiles')
    this.requests = new DesignRequests(db, id => this.summary(id))
  }

  count(canvasId: string, groupId?: string | null) {
    if (groupId === undefined) return Number(this.db.rows('SELECT COUNT(*) FROM designs WHERE canvas_id = ?', [canvasId])[0][0])
    return Number(this.db.rows(`SELECT COUNT(*) FROM designs JOIN design_cards c ON c.design_id = designs.id
      WHERE canvas_id = ? AND c.group_id IS ?`, [canvasId, groupId])[0][0])
  }

  list(canvasId: string, limit = -1, offset = 0, groupId?: string | null) {
    const params = groupId === undefined ? [posterId.parse(canvasId)] : [posterId.parse(canvasId), groupId]
    return this.db.all(`${summaryQuery} WHERE canvas_id = ? ${groupId === undefined ? '' : 'AND c.group_id IS ?'}
      ORDER BY updated_at DESC, designs.rowid DESC LIMIT ? OFFSET ?`, [...params, limit, offset]) as DesignSummary[]
  }

  summary(id: string): DesignSummary {
    const row = this.db.get(`${summaryQuery} WHERE id = ?`, [posterId.parse(id)])
    if (!row) throw new Error('找不到设计稿')
    return row as DesignSummary
  }

  selected(canvasId: string, ids: readonly string[]): DesignSummary[] {
    if (!ids.length) return []
    const rows = this.db.all(`${summaryQuery} WHERE canvas_id = ? AND id IN (${ids.map(() => '?').join(',')})`,
      [canvasId, ...ids]) as DesignSummary[]
    const byId = new Map(rows.map(row => [row.designId, row]))
    return ids.flatMap(id => byId.get(id) ?? [])
  }

  defaultRevision(artworkId: string) {
    const row = this.db.get('SELECT revision FROM posters WHERE artwork_id = ?', [posterId.parse(artworkId)])
    return row ? Number(row.revision) : null
  }

  create(input: unknown) {
    return this.write(() => {
      const { artworkId, versionId, name, canvasId, x, y } = newDesign.parse(input)
      const ref = this.studio.getArtworkReference(artworkId)
      if (!ref) throw new Error('找不到原图，无法创建设计稿')
      if (canvasId && ref.canvasId !== canvasId) throw new Error('原图不在指定画布中')
      return this.insert(ref.canvasId, name, artworkId, versionId ?? ref.currentVersionId, initialContent, { x, y })
    })
  }

  duplicate(input: unknown) {
    return this.write(() => {
      const copy = designCopy.parse(input)
      if ('artworkId' in copy) return this.copyDefaultInTransaction(copy.artworkId, copy.revision, copy.name, copy)
      const parent = this.summary(copy.designId)
      if (parent.revision !== copy.revision) throw new Error(stale)
      const poster = this.getPoster(copy.designId)!
      return this.insert(parent.canvasId, copy.name, parent.sourceArtworkId, parent.sourceVersionId, poster.content, copy,
        { id: copy.designId, legacy: false })
    })
  }

  // Used by "keep a copy and delete the image" inside the same transaction.
  copyDefaultInTransaction(artworkId: string, revision: number, name: string, position: { x?: number; y?: number } = {}) {
    if (!this.db.isTransaction) throw new Error('复制海报需要写入事务')
    const ref = this.studio.getArtworkReference(artworkId)
    const poster = this.studio.getPoster(artworkId)
    if (!ref || !poster || poster.revision !== revision) throw new Error('原海报已变化，请重新打开')
    const { content } = poster
    const bg = content.background
    if (bg.type === 'image' && !bg.versionId) {
      const pinned = this.studio.getArtworkReference(bg.artworkId)?.currentVersionId
      if (pinned) bg.versionId = pinned
    }
    return this.insert(ref.canvasId, designName.parse(name), artworkId, poster.sourceVersionId, content, position,
      { id: artworkId, legacy: true })
  }

  private insert(canvasId: string, name: string, sourceId: string, versionId: string, content: PosterContent,
    position: { x?: number; y?: number }, parent?: { id: string; legacy: boolean }, actor = this.requests.actor) {
    const id = 'design:' + randomUUID()
    if (this.studio.getArtworkReference(id)) throw new Error('设计稿标识冲突，请重试')
    const now = Date.now()
    const state: StoredEditorHistory = {
      revision: 1, cursor: 0,
      baseline: { appliedVersionId: versionId, poster: content },
      steps: [{ entry: { view: 'poster', kind: 'initial', label: parent ? '复制设计稿' : '新建设计稿', versionId, actor, revision: 1 } }]
    }
    this.db.run(`INSERT INTO designs
      (id, canvas_id, name, source_artwork_id, source_version_id, revision, content_json, state_json, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?, ?)`,
    [id, canvasId, name, sourceId, versionId, JSON.stringify(content), JSON.stringify(state), now, now])
    syncPosterSources(this.db, id, versionId, [content], false, sourceId, parent?.id)
    if (parent) this.tiles.copyCurrent(id, parent.id, parent.legacy, content)
    placeDesignCard(this.db, id, canvasId, parent?.id ?? sourceId, content, position)
    this.touchCanvas(id, now)
    this.requests.commit(id)
    return this.summary(id)
  }

  rename(id: string, name: string) {
    return this.write(() => {
      const now = Date.now()
      this.db.run('UPDATE designs SET name = ?, updated_at = ? WHERE id = ?',
        [designName.parse(name), now, posterId.parse(id)])
      this.touchCanvas(id, now)
      return this.summary(id)
    })
  }

  delete(id: string, revision: number) {
    return this.write(() => {
      const { changes } = this.db.run('DELETE FROM designs WHERE id = ? AND revision = ?',
        [posterId.parse(id), designRevision.parse(revision)])
      if (!changes) throw new Error(stale)
      this.studio.imageJobs.detachMissingPreviews()
      releasePosterSources(this.db, id)
    })
  }

  getPoster(id: string): StoredPoster | undefined {
    const row = this.db.get('SELECT source_artwork_id, source_version_id, revision, content_json FROM designs WHERE id = ?', [id])
    if (!row) return undefined
    return { artworkId: id, sourceArtworkId: String(row.source_artwork_id), sourceVersionId: String(row.source_version_id),
      revision: Number(row.revision), content: JSON.parse(String(row.content_json)), history: [] }
  }

  getArtworkSource(id: string, versionId?: string) { return this.studio.getArtworkSource(id, versionId) }
  currentVersion(id: string) { return this.studio.getArtworkReference(id)?.currentVersionId }
  getPosterLayerBytes(id: string, sourceId: string, versionId?: string) { return this.studio.getPosterLayerBytes(id, sourceId, versionId) }
  getPosterPixelTiles(id: string, ids: Iterable<string>) { return this.tiles.read(id, ids) }

  private history(id: string): StoredEditorHistory {
    const row = this.db.get('SELECT state_json FROM designs WHERE id = ?', [id])
    if (!row) throw new Error('找不到设计稿')
    return JSON.parse(String(row.state_json))
  }

  getEditorHistory(id: string) { return describeEditorHistory(id, this.history(id)) }

  changesSince(id: string, revision: number) {
    return changesSince(this.db, id, revision, this.summary(id).revision)
  }

  canPreferUser(id: string, baseRevision: number, layerIds: readonly string[]) {
    return canPreferUser(this.db, id, baseRevision, this.summary(id).revision, layerIds)
  }

  // The desktop rendered a frame just before MCP committed on this layer.
  // Preserve the displaced AI version and commit the user's merged layer together.
  preferUser(input: {
    designId: string; baseRevision: number; revision: number; layerIds: readonly string[]
    label: string; content: PosterContent; tiles?: readonly PosterPixelTileWrite[]
  }) {
    return this.write(() => {
      const { designId, baseRevision, revision, layerIds, label, content, tiles } = input
      const design = this.summary(designId)
      if (this.requests.actor !== 'user' || revision !== design.revision ||
        !canPreferUser(this.db, designId, baseRevision, revision, layerIds)) throw new Error(stale)
      const previous = this.getPoster(designId)!.content
      if (changedLayers(previous, content).some(id => id !== layerIds[0])) throw new Error(stale)
      const candidate = insertCandidate(this.db, { designId, baseRevision, revision, layerIds: [...layerIds],
        label: '保留 AI 修改', content: previous, operations: [] })
      this.commitContent(design, content, { kind: 'layers', label }, tiles ?? [], 'user')
      return candidate
    })
  }

  contentAtRevision(id: string, revision: number): PosterContent | undefined {
    const state = this.history(id)
    if (state.revision === revision) return editorStateAt(state, state.cursor).poster
    // Undo and redo use a new revision while pointing to an existing step.
    // Never infer an old revision from the cursor or resurrect a dropped branch.
    const alias = this.db.get('SELECT entry_revision FROM design_changes WHERE design_id = ? AND revision = ?', [id, revision])
    const entryRevision = alias?.entry_revision ?? revision
    const cursor = state.steps.findIndex(step => step.entry.revision === entryRevision)
    return cursor < 0 ? undefined : editorStateAt(state, cursor).poster
  }

  listCandidates(id: string) {
    return listCandidates(this.db, posterId.parse(id))
  }

  getCandidate(id: string, candidateId: string) {
    return getCandidate(this.db, posterId.parse(id), posterId.parse(candidateId))
  }

  saveCandidate(input: NewCandidate & { tiles?: readonly PosterPixelTileWrite[] }) {
    return this.write(() => {
      const { designId: id, revision, baseRevision } = input
      const design = this.summary(id)
      // Inserting a frozen proposal does not change the document. Strokes
      // committed while preparing it should never starve this write. Check
      // that every referenced asset and tile still exists before committing.
      if (designRevision.parse(revision) > design.revision || designRevision.parse(baseRevision) > revision) throw new Error(stale)
      const candidate = insertCandidate(this.db, { ...input, revision: design.revision })
      if (input.tiles) this.tiles.write(id, input.tiles)
      this.tiles.verify(id, input.content)
      this.syncAssets(id, design.sourceArtworkId, this.history(id))
      this.requests.commit(id, candidate)
      return candidate
    })
  }

  discardCandidate(id: string, candidateId: string, revision?: number) {
    return this.write(() => {
      const design = this.summary(id)
      if (revision !== undefined && revision !== design.revision) throw new Error(stale)
      removeCandidate(this.db, id, posterId.parse(candidateId))
      this.syncAssets(id, design.sourceArtworkId, this.history(id))
      this.requests.commit(id)
    })
  }

  applyCandidate(id: string, candidateId: string, revision: number, content: PosterContent) {
    return this.write(() => {
      const design = this.summary(id)
      if (design.revision !== revision) throw new Error(stale)
      const candidate = this.getCandidate(id, candidateId)
      removeCandidate(this.db, id, candidateId)
      this.commitContent(design, content, { kind: 'layers', label: candidate.label }, [], 'ai')
      return this.summary(id)
    })
  }

  copyCandidate(id: string, candidateId: string, name: string, revision: number, content?: PosterContent) {
    return this.write(() => {
      const design = this.summary(id)
      if (design.revision !== revision) throw new Error(stale)
      const candidate = this.getCandidate(id, candidateId)
      // Copy before pruning: the source and tiles can now exist only in this candidate.
      const copy = this.insert(design.canvasId, designName.parse(name), design.sourceArtworkId, design.sourceVersionId,
        content ?? candidate.content, {}, { id, legacy: false }, 'ai')
      removeCandidate(this.db, id, candidateId)
      this.syncAssets(id, design.sourceArtworkId, this.history(id))
      return copy
    })
  }

  savePoster(poster: StoredPoster, previousRevision: number, edit?: EditorPosterHistoryEdit, tiles: readonly PosterPixelTileWrite[] = []) {
    return this.write(() => {
      const design = this.summary(poster.artworkId)
      if (!edit || previousRevision !== design.revision || poster.revision !== previousRevision + 1) throw new Error(stale)
      const actor = this.studio.imageJobs.commitApplication(poster.artworkId, true)
      this.commitContent(design, poster.content, edit, tiles, actor ?? this.requests.actor)
    })
  }

  private commitContent(design: DesignSummary, content: PosterContent, edit: EditorPosterHistoryEdit,
    tiles: readonly PosterPixelTileWrite[], actor: 'user' | 'ai') {
    const { designId: id, sourceArtworkId, sourceVersionId: versionId, revision } = design
    const state = this.history(id)
    if (revision !== state.revision) throw new Error(stale)
    const previous = editorStateAt(state, state.cursor).poster
    // First M3 write to a migrated design: only the visible step has a known revision.
    state.steps[state.cursor].entry.revision ??= revision
    const entry = { ...edit, view: 'poster' as const, versionId, actor, revision: revision + 1 }
    const updated = appendEditorHistory(state, { entry, poster: content })
    // Applying a candidate credits AI in the visible history, but the user's
    // explicit acceptance must also block a stale desktop edit on that layer.
    this.persist(id, updated, content, previous ? changedLayers(previous, content) : ['*'], this.requests.actor)
    this.tiles.write(id, tiles)
    this.syncAssets(id, sourceArtworkId, updated)
    this.requests.commit(id)
  }

  private syncAssets(id: string, sourceArtworkId: string, state: StoredEditorHistory) {
    const snapshots = [state.baseline.poster, ...state.steps.map(step => step.poster)]
    // Candidate snapshots share the design's immutable tile IDs and pinned
    // artwork versions, even if undo removes those pixels from normal history.
    for (const [json] of this.db.rows('SELECT content_json FROM design_candidates WHERE design_id = ?', [id])) {
      snapshots.push(JSON.parse(String(json)))
    }
    syncPosterSources(this.db, id, state.baseline.appliedVersionId, snapshots, false, sourceArtworkId)
    this.tiles.prune(id, snapshots)
  }

  private touchCanvas(id: string, now: number) {
    this.db.run('UPDATE canvases SET updated_at = ? WHERE id = (SELECT canvas_id FROM designs WHERE id = ?)', [now, id])
  }

  private persist(id: string, state: StoredEditorHistory, content: PosterContent, layers: string[], actor: 'ai' | 'user') {
    const now = Date.now()
    const { changes } = this.db.run(`UPDATE designs SET revision = ?, content_json = ?, state_json = ?, updated_at = ?
      WHERE id = ? AND revision = ?`, [state.revision, JSON.stringify(content), JSON.stringify(state), now, id, state.revision - 1])
    if (!changes) throw new Error(stale)
    this.db.run(`INSERT INTO design_changes (design_id, revision, entry_revision, layers_json, actor) VALUES (?, ?, ?, ?, ?)`,
      [id, state.revision, state.steps[state.cursor].entry.revision!, JSON.stringify(layers), actor])
    this.touchCanvas(id, now)
    const height = designCardHeight(content)
    this.db.run('UPDATE design_cards SET height = ? WHERE design_id = ? AND height <> ?', [height, id, height])
  }

  navigateEditorHistory(id: string, revision: number, cursor: number) {
    return this.write(() => {
      const state = this.history(id)
      if (state.revision !== revision) throw new Error(stale)
      if (!Number.isInteger(cursor) || cursor < 0 || cursor >= state.steps.length) throw new Error('找不到该历史状态')
      if (cursor !== state.cursor) {
        const content = editorStateAt(state, cursor).poster
        if (!content) throw new Error('无法恢复设计稿历史')
        state.steps[state.cursor].entry.revision ??= state.revision
        state.cursor = cursor
        state.revision++
        state.steps[cursor].entry.revision ??= state.revision
        this.persist(id, state, content, ['*'], this.requests.actor)
      }
      this.requests.commit(id)
      return { history: describeEditorHistory(id, state), poster: this.getPoster(id) }
    })
  }
}
