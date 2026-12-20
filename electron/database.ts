import { backup } from 'node:sqlite'
import { mkdtemp } from 'node:fs/promises'
import { join } from 'node:path'
import { DesignStore, initializeDesigns } from './design-store'
import { ImageJobStore, initializeImageJobs } from './image-job-store'
import type { CanvasItemMove, DesignSummary, PosterDeletionChoice } from '../src/lib/design'
import { PosterTiles } from './poster-tiles'
import { Database } from './sqlite'
import { imageMime } from './local-image'
import { artworkUrl } from '../src/lib/artwork-url'
import { randomUUID } from 'node:crypto'
import type { Artwork, ArtworkVersion, Adjustments, ModelConfig } from '../src/types'
import type { PhotoEditPlan } from '../src/lib/photo-edits'
import { pruneRevisions, restoreVersionHeads } from './revision-storage'
import type { PosterContent } from '../src/lib/poster'
import type { PosterPixelTileWrite } from '../src/lib/poster-pixels'
import type { ArtworkGroupChangeInput, CanvasGrouping, CanvasGroupingChange } from '../src/lib/canvas-groups'
import type { EditorHistory, EditorHistoryEntry, EditorPhotoHistoryEdit, EditorPosterHistoryEdit } from '../src/lib/editor-history'
import { appendEditorHistory, describeEditorHistory, editorStateAt, type StoredEditorHistory } from './editor-history'
import { initializePosterSources, retainDeletedSources, retainedPosterBytes, syncPosterSources } from './poster-sources'

export type StoredPoster = {
  sourceArtworkId?: string
  artworkId: string
  sourceVersionId: string
  revision: number
  content: PosterContent
  history: PosterContent[]
}

type LegacyPosterContent = Omit<PosterContent, 'imageLayers' | 'layerOrder'> & Partial<Pick<PosterContent, 'imageLayers' | 'layerOrder'>>

function readPosterContent({ imageLayers = [], layerOrder, ...content }: LegacyPosterContent): PosterContent {
  return {
    ...content, imageLayers,
    layerOrder: layerOrder ?? [
      'subject',
      ...content.textLayers.map(layer => `text:${layer.id}` as const),
      ...imageLayers.map(layer => `image:${layer.id}` as const)
    ]
  }
}

export type StoredArtwork = Artwork

export type StoredArtworkVersion = ArtworkVersion
type BasicEdit = { sourceVersionId: string; settings: Adjustments }

export type AppliedArtworkVersion = {
  canvasId: string
  isCover: boolean
  updatedAt: number
  version: StoredArtworkVersion
}

type EditorHistoryNavigation = { history: EditorHistory; poster?: StoredPoster; applied?: AppliedArtworkVersion }

function describeArtwork(canvasId: string, row: Record<string, unknown>): Omit<StoredArtwork, 'src'> {
  return { id: String(row.id), canvasId, groupId: row.group_id === null ? null : String(row.group_id),
    prompt: String(row.prompt), createdAt: Number(row.created_at), x: Number(row.x), y: Number(row.y), width: Number(row.canvas_width) }
}

export class StudioDatabase {
  private writeQueue: Promise<void> = Promise.resolve()
  readonly designs: DesignStore
  private tiles: PosterTiles
  readonly imageJobs: ImageJobStore
  private constructor(private db: Database, private urls: boolean) {
    this.tiles = new PosterTiles(db, 'poster_pixel_tiles')
    this.imageJobs = new ImageJobStore(db, action => this.write(action))
    this.designs = new DesignStore(db, this, action => this.write(action))
  }

  static async open(filePath: string, { imageUrls = false } = {}) {
    const db = new Database(filePath)
    try {
      // A one-time, consistent pre-upgrade snapshot, including any recovered
      // journal pages. A failed backup must leave the old schema untouched.
      const schema = Number(db.rows('PRAGMA user_version')[0][0])
      const backupNames = ['.before-designs-', '.before-design-cards-', '.before-design-collaboration-', '.before-image-jobs-']
      const upgrade = schema < backupNames.length
      if (upgrade && db.get("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'artworks'")) {
        const directory = await mkdtemp(filePath + backupNames[schema])
        await backup(db, join(directory, 'original.db'))
      }
      db.exec('PRAGMA foreign_keys = ON; PRAGMA synchronous = FULL; PRAGMA cache_size = -16384; BEGIN IMMEDIATE')
      const store = this.initialize(db, imageUrls)
      if (upgrade) db.exec(`PRAGMA user_version = ${backupNames.length}`)
      db.exec('COMMIT')
      return store
    } catch (error) {
      if (db.isTransaction) db.exec('ROLLBACK')
      db.close()
      throw error
    }
  }

  private static initialize(db: Database, imageUrls: boolean) {
    const hadCanvasTable = Boolean(db.rows("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'canvases'").length)
    db.exec(`
      CREATE TABLE IF NOT EXISTS canvases (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS artwork_groups (
        id TEXT PRIMARY KEY,
        canvas_id TEXT NOT NULL REFERENCES canvases(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        sort_order INTEGER NOT NULL,
        UNIQUE(canvas_id, name)
      );
      CREATE TABLE IF NOT EXISTS models (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        provider TEXT NOT NULL,
        task_type TEXT NOT NULL DEFAULT 'text-to-image',
        base_url TEXT NOT NULL,
        api_key TEXT NOT NULL DEFAULT '',
        model TEXT NOT NULL,
        proxy_enabled INTEGER NOT NULL DEFAULT 0,
        proxy_url TEXT NOT NULL DEFAULT '',
        supports_image INTEGER NOT NULL DEFAULT 1,
        sort_order INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS artworks (
        id TEXT PRIMARY KEY,
        canvas_id TEXT NOT NULL DEFAULT 'default-canvas',
        mime_type TEXT NOT NULL,
        image_data BLOB NOT NULL,
        prompt TEXT NOT NULL DEFAULT '',
        created_at INTEGER NOT NULL,
        canvas_x REAL NOT NULL DEFAULT 0,
        canvas_y REAL NOT NULL DEFAULT 0,
        canvas_width REAL NOT NULL DEFAULT 320,
        current_version_id TEXT
      );
      CREATE TABLE IF NOT EXISTS artwork_versions (
        id TEXT PRIMARY KEY,
        artwork_id TEXT NOT NULL,
        mime_type TEXT NOT NULL,
        image_data BLOB NOT NULL,
        prompt TEXT NOT NULL DEFAULT '',
        created_at INTEGER NOT NULL,
        version_number INTEGER NOT NULL,
        edit_recipe_json TEXT,
        FOREIGN KEY (artwork_id) REFERENCES artworks(id) ON DELETE CASCADE
      );
      CREATE TABLE IF NOT EXISTS posters (
        artwork_id TEXT PRIMARY KEY,
        source_version_id TEXT NOT NULL,
        revision INTEGER NOT NULL,
        content_json TEXT NOT NULL,
        history_json TEXT NOT NULL,
        FOREIGN KEY (artwork_id) REFERENCES artworks(id) ON DELETE CASCADE
      );
      CREATE TABLE IF NOT EXISTS editor_histories (
        artwork_id TEXT PRIMARY KEY REFERENCES artworks(id) ON DELETE CASCADE,
        state_json TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS poster_pixel_tiles (
        artwork_id TEXT NOT NULL REFERENCES artworks(id) ON DELETE CASCADE,
        id TEXT NOT NULL,
        image_data BLOB NOT NULL,
        PRIMARY KEY (artwork_id, id)
      );
      CREATE INDEX IF NOT EXISTS idx_artworks_created_at ON artworks(created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_artwork_versions ON artwork_versions(artwork_id, version_number DESC);
    `)
    const modelColumns = db.rows('PRAGMA table_info(models)').map(row => String(row[1]))
    if (!modelColumns.includes('task_type')) db.run("ALTER TABLE models ADD COLUMN task_type TEXT NOT NULL DEFAULT 'text-to-image'")
    if (!modelColumns.includes('proxy_enabled')) db.run('ALTER TABLE models ADD COLUMN proxy_enabled INTEGER NOT NULL DEFAULT 0')
    if (!modelColumns.includes('proxy_url')) db.run("ALTER TABLE models ADD COLUMN proxy_url TEXT NOT NULL DEFAULT ''")
    const artworkColumns = db.rows('PRAGMA table_info(artworks)').map(row => String(row[1]))
    if (!artworkColumns.includes('canvas_id')) db.run("ALTER TABLE artworks ADD COLUMN canvas_id TEXT NOT NULL DEFAULT 'default-canvas'")
    if (!artworkColumns.includes('current_version_id')) db.run('ALTER TABLE artworks ADD COLUMN current_version_id TEXT')
    if (!artworkColumns.includes('group_id')) db.run('ALTER TABLE artworks ADD COLUMN group_id TEXT REFERENCES artwork_groups(id) ON DELETE SET NULL')
    db.exec(`
      CREATE INDEX IF NOT EXISTS idx_artworks_canvas_group ON artworks(canvas_id, group_id);
      CREATE INDEX IF NOT EXISTS idx_artworks_canvas_order ON artworks(canvas_id, created_at, id);
      CREATE TABLE IF NOT EXISTS artwork_positions (
        artwork_id TEXT PRIMARY KEY REFERENCES artworks(id) ON DELETE CASCADE,
        x REAL NOT NULL, y REAL NOT NULL
      );
    `)
    const versionColumns = db.rows('PRAGMA table_info(artwork_versions)').map(row => String(row[1]))
    if (!versionColumns.includes('superseded')) db.run('ALTER TABLE artwork_versions ADD COLUMN superseded INTEGER NOT NULL DEFAULT 0')
    if (!versionColumns.includes('adjustment_json')) db.run('ALTER TABLE artwork_versions ADD COLUMN adjustment_json TEXT')
    if (!versionColumns.includes('edit_recipe_json')) db.run('ALTER TABLE artwork_versions ADD COLUMN edit_recipe_json TEXT')
    db.exec(`
      INSERT OR IGNORE INTO artwork_versions (id, artwork_id, mime_type, image_data, prompt, created_at, version_number)
      SELECT 'original-' || id, id, mime_type, image_data, prompt, created_at, 1 FROM artworks
      WHERE current_version_id IS NULL OR NOT EXISTS (SELECT 1 FROM artwork_versions WHERE artwork_id = artworks.id);
      UPDATE artworks SET current_version_id = 'original-' || id WHERE current_version_id IS NULL;
    `)
    if (!hadCanvasTable) {
      const now = Date.now()
      db.run('INSERT INTO canvases (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)', ['default-canvas', '我的第一个画布', now, now])
    }
    initializeDesigns(db)
    initializeImageJobs(db)
    const store = new StudioDatabase(db, imageUrls)
    if (initializePosterSources(db)) {
      for (const [id] of db.rows('SELECT artwork_id FROM posters')) {
        store.syncPosterAssets(String(id), store.readEditorHistory(String(id)), true)
      }
    }
    return store
  }

  listCanvases(includeCovers = true, urls = this.urls) {
    const canvases = this.db.all(`
      SELECT canvases.*, COUNT(artworks.id) AS artwork_count,
        (SELECT COUNT(*) FROM designs WHERE canvas_id = canvases.id) AS design_count,
        (SELECT first_artwork.id FROM artworks AS first_artwork WHERE first_artwork.canvas_id = canvases.id ORDER BY first_artwork.created_at, first_artwork.id LIMIT 1) AS cover_id
      FROM canvases LEFT JOIN artworks ON artworks.canvas_id = canvases.id
      GROUP BY canvases.id ORDER BY canvases.updated_at DESC
    `)
    const rows: Array<{ id: string; name: string; createdAt: number; updatedAt: number; artworkCount: number; designCount: number; coverSrc?: string }> = []
    for (const row of canvases) {
      const coverSrc = includeCovers && row.cover_id ? this.getCoverSource(String(row.cover_id), urls) : undefined
      rows.push({ id: String(row.id), name: String(row.name), createdAt: Number(row.created_at), updatedAt: Number(row.updated_at),
        artworkCount: Number(row.artwork_count), designCount: Number(row.design_count), coverSrc })
    }
    return rows
  }

  private getCoverSource(artworkId: string, urls = this.urls) {
    if (urls) {
      const version = this.db.get('SELECT current_version_id FROM artworks WHERE id = ?', [artworkId])
      return version && artworkUrl(artworkId, String(version.current_version_id), 96) || undefined
    }
    const row = this.db.rows('SELECT mime_type, image_data FROM artworks WHERE id = ?', [artworkId])[0]
    if (!row) return undefined
    return `data:${String(row[0])};base64,${Buffer.from(row[1] as Uint8Array).toString('base64')}`
  }

  getCanvasArtworkCount(id: string, groupId?: string | null): number | undefined {
    const result = this.db.rows(`
      SELECT COUNT(artworks.id) FROM canvases LEFT JOIN artworks ON artworks.canvas_id = canvases.id
        ${groupId !== undefined ? 'AND artworks.group_id IS ?' : ''}
      WHERE canvases.id = ? GROUP BY canvases.id
    `, groupId === undefined ? [id] : [groupId, id])
    const count = result[0]?.[0]
    return typeof count === 'number' ? count : undefined
  }

  createCanvas(id: string, name: string) {
    return this.write(() => {
      const now = Date.now()
      this.db.run('INSERT INTO canvases (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)', [id, name, now, now])
      return { id, name, createdAt: now, updatedAt: now, artworkCount: 0, designCount: 0 }
    })
  }

  renameCanvas(id: string, name: string) {
    return this.write(() => {
      const updatedAt = Date.now()
      const { changes } = this.db.run('UPDATE canvases SET name = ?, updated_at = ? WHERE id = ?', [name, updatedAt, id])
      if (!changes) throw new Error('画布不存在')
      return updatedAt
    })
  }

  deleteCanvas(id: string, confirmedDesignCount = 0) {
    return this.write(() => {
      const artworkCount = this.getCanvasArtworkCount(id)
      if (artworkCount === undefined) throw new Error('画布不存在')
      const count = this.designs.count(id)
      if (confirmedDesignCount !== count) throw new Error(`画布当前有 ${count} 份独立设计稿，请核对后重新确认删除`)
      this.deleteArtworkRows('canvas_id', id)
      this.db.run('DELETE FROM artwork_groups WHERE canvas_id = ?', [id])
      this.db.run('DELETE FROM canvases WHERE id = ?', [id])
      this.imageJobs.detachMissingPreviews()
      const nextCanvasId = this.db.rows('SELECT id FROM canvases ORDER BY updated_at DESC, id LIMIT 1')[0]?.[0]
      return { canvasId: id, artworkCount, nextCanvasId: typeof nextCanvasId === 'string' ? nextCanvasId : undefined }
    })
  }

  listArtworkGroups(canvasId: string): CanvasGrouping {
    const count = this.getCanvasArtworkCount(canvasId)
    if (count === undefined) throw new Error('画布不存在')
    const query = this.db.rows(`
      SELECT artwork_groups.id, artwork_groups.name, COUNT(artworks.id),
        (SELECT COUNT(*) FROM design_cards WHERE group_id = artwork_groups.id) AS design_count
      FROM artwork_groups LEFT JOIN artworks ON artworks.group_id = artwork_groups.id AND artworks.canvas_id = artwork_groups.canvas_id
      WHERE artwork_groups.canvas_id = ? GROUP BY artwork_groups.id
      ORDER BY artwork_groups.sort_order, artwork_groups.id
    `, [canvasId])
    const groups = query.map(([id, name, artworkCount, designCount]) => ({
      id: String(id), name: String(name), artworkCount: Number(artworkCount), designCount: Number(designCount),
    }))
    const ungroupedCount = count - groups.reduce((total, group) => total + group.artworkCount, 0)
    const ungroupedDesignCount = this.designs.count(canvasId) - groups.reduce((total, group) => total + group.designCount, 0)
    return { canvasId, groups, ungroupedCount, ungroupedDesignCount }
  }

  changeArtworkGroups(input: ArtworkGroupChangeInput): Promise<CanvasGroupingChange> {
    const { canvasId } = input
    return this.write(() => {
      const { groups } = this.listArtworkGroups(canvasId)
      let groupId = 'groupId' in input ? input.groupId ?? undefined : undefined
      let assignment: CanvasGroupingChange['assignment']
      if (groupId && !groups.some(group => group.id === groupId)) throw new Error('分组不在指定画布中')
      if ('name' in input && groups.some(group => group.name === input.name && group.id !== groupId)) {
        throw new Error('此画布已有同名分组')
      }

      switch (input.type) {
        case 'create':
          groupId = randomUUID()
          this.db.run(`
            INSERT INTO artwork_groups (id, canvas_id, name, sort_order)
            VALUES (?, ?, ?, (SELECT COALESCE(MAX(sort_order), -1) + 1 FROM artwork_groups WHERE canvas_id = ?))
          `, [groupId, canvasId, input.name, canvasId])
          break
        case 'rename':
          this.db.run('UPDATE artwork_groups SET name = ? WHERE id = ?', [input.name, input.groupId])
          break
        case 'reorder': {
          const order = new Set(input.groupIds)
          if (order.size !== groups.length || groups.some(group => !order.has(group.id))) {
            throw new Error('分组列表已变化，请重新查询后排序')
          }
          input.groupIds.forEach((id, index) => this.db.run('UPDATE artwork_groups SET sort_order = ? WHERE id = ?', [index, id]))
          break
        }
        case 'delete': {
          const rows = this.db.rows('SELECT id FROM artworks WHERE canvas_id = ? AND group_id = ?', [canvasId, input.groupId])
          const artworkIds = rows.map(([id]) => String(id))
          const designIds = this.db.rows('SELECT design_id FROM design_cards WHERE group_id = ?', [input.groupId]).map(([id]) => String(id))
          this.db.run('UPDATE artworks SET group_id = NULL WHERE canvas_id = ? AND group_id = ?', [canvasId, input.groupId])
          // design_cards references the group with ON DELETE SET NULL.
          this.db.run('DELETE FROM artwork_groups WHERE id = ?', [input.groupId])
          assignment = { artworkIds, designIds, groupId: null }
          break
        }
        case 'assign': {
          const artworkIds = [...new Set(input.artworkIds)]
          const designIds = [...new Set(input.designIds)]
          if (!artworkIds.length && !designIds.length) throw new Error('请选择图片或设计稿')
          if (artworkIds.length) {
            const { changes } = this.db.run(`UPDATE artworks SET group_id = ? WHERE canvas_id = ? AND id IN (${artworkIds.map(() => '?')})`,
              [input.groupId, canvasId, ...artworkIds])
            if (changes !== artworkIds.length) throw new Error('有图片不存在或不在指定画布中')
          }
          if (designIds.length) {
            const { changes } = this.db.run(`UPDATE design_cards SET group_id = ? WHERE design_id IN
              (SELECT id FROM designs WHERE canvas_id = ? AND id IN (${designIds.map(() => '?')}))`, [input.groupId, canvasId, ...designIds])
            if (changes !== designIds.length) throw new Error('有设计稿不存在或不在指定画布中')
          }
          assignment = { artworkIds, designIds, groupId: input.groupId }
          break
        }
      }
      return { ...this.listArtworkGroups(canvasId), groupId, assignment }
    })
  }

  listModels(): ModelConfig[] {
    const models = this.db.all('SELECT * FROM models ORDER BY sort_order, created_at')
    const rows: ModelConfig[] = []
    for (const row of models) {
      rows.push({ id: String(row.id), name: String(row.name), provider: row.provider as ModelConfig['provider'], taskType: (row.task_type || 'text-to-image') as ModelConfig['taskType'], baseUrl: String(row.base_url), apiKey: String(row.api_key), model: String(row.model), proxyEnabled: Boolean(row.proxy_enabled), proxyUrl: String(row.proxy_url || '') })
    }
    return rows
  }

  saveModels(models: ModelConfig[]) {
    return this.write(() => {
      this.db.run('DELETE FROM models')
      const statement = this.db.prepare('INSERT INTO models (id, name, provider, task_type, base_url, api_key, model, proxy_enabled, proxy_url, supports_image, sort_order, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      models.forEach((item, index) => statement.run(item.id, item.name, item.provider, item.taskType, item.baseUrl, item.apiKey, item.model, item.proxyEnabled ? 1 : 0, item.proxyUrl || '', item.taskType === 'image-to-image' ? 1 : 0, index, Date.now()))
    })
  }

  private artworkRows(canvasId: string, includeBytes: boolean, limit = -1, offset = 0, groupId?: string | null) {
    // Moving an image should never rewrite overflow pages containing its pixels.
    // Old projects use their existing coordinates until the first move.
    return this.db.all(`
      SELECT a.id, a.group_id, a.prompt, a.created_at, a.canvas_width, a.current_version_id,
             COALESCE(p.x, a.canvas_x) AS x, COALESCE(p.y, a.canvas_y) AS y
             ${includeBytes ? ', a.mime_type, a.image_data' : ''}
      FROM artworks a LEFT JOIN artwork_positions p ON p.artwork_id = a.id
      WHERE a.canvas_id = ? ${groupId !== undefined ? 'AND a.group_id IS ?' : ''}
      ORDER BY a.created_at DESC, a.id LIMIT ? OFFSET ?
    `, groupId === undefined ? [canvasId, limit, offset] : [canvasId, groupId, limit, offset])
  }

  listArtworks(canvasId: string, urls = this.urls): StoredArtwork[] {
    return this.artworkRows(canvasId, !urls).map(row => ({
      ...describeArtwork(canvasId, row),
      src: urls ? artworkUrl(String(row.id), String(row.current_version_id))
        : `data:${String(row.mime_type)};base64,${Buffer.from(row.image_data as Uint8Array).toString('base64')}`
    }))
  }

  listArtworkMetadata(canvasId: string, limit: number, offset: number, groupId?: string | null) {
    return this.artworkRows(canvasId, false, limit, offset, groupId).map(row => describeArtwork(canvasId, row))
  }

  listArtworkVersions(artworkId: string, urls = this.urls): StoredArtworkVersion[] {
    const versions = this.db.all(`
      SELECT v.id, v.version_number, v.prompt, v.created_at, v.adjustment_json, a.current_version_id
             ${urls ? '' : ', v.mime_type, v.image_data'}
      FROM artwork_versions AS v JOIN artworks AS a ON a.id = v.artwork_id
      WHERE v.artwork_id = ? AND v.superseded = 0 ORDER BY v.version_number DESC
    `, [artworkId])
    return versions.map(row => ({
      id: String(row.id), artworkId, prompt: String(row.prompt), createdAt: Number(row.created_at),
      versionNumber: Number(row.version_number), isCurrent: row.current_version_id === row.id,
      src: urls ? artworkUrl(artworkId, String(row.id), 0)
        : `data:${String(row.mime_type)};base64,${Buffer.from(row.image_data as Uint8Array).toString('base64')}`,
      adjustment: typeof row.adjustment_json === 'string'
        ? this.describeAdjustment(artworkId, JSON.parse(row.adjustment_json), urls) : undefined
    }))
  }

  listArtworkVersionMetadata(artworkId: string) {
    const query = this.db.rows(`
      SELECT versions.id, versions.version_number, versions.created_at, versions.id = artworks.current_version_id
      FROM artwork_versions AS versions JOIN artworks ON artworks.id = versions.artwork_id
      WHERE versions.artwork_id = ? AND versions.superseded = 0 ORDER BY versions.version_number DESC
    `, [artworkId])
    return query.map(([id, number, time, current]) => ({
      id: String(id), versionNumber: Number(number), createdAt: Number(time), isCurrent: Boolean(current)
    }))
  }

  getArtworkReference(artworkId: string) {
    const row = this.db.rows('SELECT canvas_id, prompt, current_version_id, group_id FROM artworks WHERE id = ?', [artworkId])[0]
    if (!row) return undefined
    return { artworkId, canvasId: String(row[0]), title: String(row[1]).slice(0, 240), currentVersionId: String(row[2]),
      groupId: typeof row[3] === 'string' ? row[3] : null }
  }

  private describeAdjustment(artworkId: string, adjustment: BasicEdit, urls = this.urls) {
    if (urls) return { ...adjustment, src: artworkUrl(artworkId, adjustment.sourceVersionId, 0) }
    const source = this.getArtworkSource(artworkId, adjustment.sourceVersionId)
    if (!source) throw new Error('基础调整的原图不存在')
    return { ...adjustment, src: `data:${source.mime};base64,${source.bytes.toString('base64')}` }
  }

  getEditBase(artworkId: string, versionId: string) {
    const row = this.db.rows('SELECT adjustment_json, edit_recipe_json FROM artwork_versions WHERE artwork_id = ? AND id = ? AND superseded = 0',
      [artworkId, versionId])[0]
    if (!row) return undefined
    return {
      adjustment: typeof row[0] === 'string' ? JSON.parse(row[0]) as BasicEdit : undefined,
      recipeSourceId: typeof row[1] === 'string' ? JSON.parse(row[1]).versionId as string : undefined
    }
  }

  commitCurrentEdit(input: {
    artworkId: string; versionId: string; expectedRevision: number; label: string
    bytes: Uint8Array; mime: string; adjustment?: BasicEdit; recipe?: PhotoEditPlan
  }) {
    const { artworkId, versionId, expectedRevision, label, bytes, mime, adjustment, recipe } = input
    return this.write(() => {
      const state = this.editorHistoryState(artworkId, { versionId, view: 'photo' })
      if (state.revision !== expectedRevision) throw new Error('编辑历史已更新，未覆盖其他修改')
      const id = randomUUID()
      const row = this.db.rows(`SELECT prompt, created_at, version_number FROM artwork_versions
        WHERE artwork_id = ? AND id = ? AND superseded = 0`, [artworkId, versionId])[0]
      if (!row) throw new Error('图片版本已删除或被修改')
      const isCurrent = this.getArtworkReference(artworkId)?.currentVersionId === versionId
      this.db.run('UPDATE artwork_versions SET superseded = 1 WHERE artwork_id = ? AND id = ?', [artworkId, versionId])
      this.db.run(`INSERT INTO artwork_versions
        (id, artwork_id, mime_type, image_data, prompt, created_at, version_number, edit_recipe_json, adjustment_json)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [id, artworkId, mime, bytes, ...row, recipe ? JSON.stringify(recipe) : null, adjustment ? JSON.stringify(adjustment) : null])
      const applied = isCurrent ? this.writeAppliedArtworkVersion(artworkId, id) : undefined
      const next = appendEditorHistory(state, {
        entry: { kind: recipe ? 'grade' : 'photo', label, view: 'photo', versionId: id },
        replacesVersionId: versionId, appliedVersionId: applied?.version.id
      })
      this.writeEditorHistory(artworkId, next)
      const saved = applied?.version ?? {
        id, artworkId, prompt: String(row[0]), createdAt: Number(row[1]), versionNumber: Number(row[2]),
        src: this.urls ? artworkUrl(artworkId, id, 0) : `data:${mime};base64,${Buffer.from(bytes).toString('base64')}`, isCurrent
      }
      const version = { ...saved, adjustment: adjustment && this.describeAdjustment(artworkId, adjustment) }
      return { version, applied, history: describeEditorHistory(artworkId, next) }
    })
  }

  getArtworkEditRecipe(artworkId: string, versionId: string) {
    const result = this.db.rows('SELECT edit_recipe_json FROM artwork_versions WHERE artwork_id = ? AND id = ?', [artworkId, versionId])
    const recipe = result[0]?.[0]
    return typeof recipe === 'string' && JSON.parse(recipe).operations?.length ? recipe : undefined
  }

  saveArtworkVersion(item: Omit<StoredArtworkVersion, 'isCurrent' | 'versionNumber'>, editRecipe?: string, historyEdit?: EditorPhotoHistoryEdit,
    job?: { jobId: string; attempt: number }): Promise<StoredArtworkVersion> {
    const match = item.src.match(/^data:(.*?);base64,(.*)$/)
    if (!match) return Promise.reject(new Error('仅支持保存 data URL 图片'))
    return this.write(() => {
      const state = historyEdit && this.editorHistoryState(item.artworkId, { versionId: historyEdit.sourceVersionId, view: 'photo' })
      if (historyEdit && state) {
        if (historyEdit.expectedRevision !== undefined && historyEdit.expectedRevision !== state.revision) throw new Error('编辑历史已更新，请重新预览后再保存')
        const source = this.db.rows('SELECT 1 FROM artwork_versions WHERE artwork_id = ? AND id = ?', [item.artworkId, historyEdit.sourceVersionId])[0]
        if (!source) throw new Error('找不到编辑使用的图片版本')
      }
      const { changes } = this.db.run(`
        INSERT INTO artwork_versions (id, artwork_id, mime_type, image_data, prompt, created_at, edit_recipe_json, version_number)
        SELECT ?, artworks.id, ?, ?, ?, ?, ?, (SELECT COALESCE(MAX(version_number), 0) + 1 FROM artwork_versions WHERE artwork_id = artworks.id)
        FROM artworks WHERE artworks.id = ?
      `, [item.id, match[1], Buffer.from(match[2], 'base64'), item.prompt, item.createdAt, editRecipe ?? null, item.artworkId])
      if (!changes) throw new Error('原图已不存在，无法保存版本')
      if (job) this.imageJobs.complete(job.jobId, job.attempt, { versionId: item.id })
      const versionNumber = Number(this.db.rows('SELECT version_number FROM artwork_versions WHERE id = ?', [item.id])[0][0])
      if (historyEdit && state) {
        const { kind, label } = historyEdit
        this.writeEditorHistory(item.artworkId, appendEditorHistory(state, { entry: { kind, label, view: 'photo', versionId: item.id } }))
      }
      return { ...item, src: this.urls ? artworkUrl(item.artworkId, item.id, 0) : item.src, versionNumber, isCurrent: false }
    })
  }

  getArtworkSource(artworkId: string, versionId?: string) {
    const result = this.db.rows(`
      SELECT versions.id, versions.image_data, versions.mime_type, versions.prompt FROM artworks
      JOIN artwork_versions AS versions ON versions.artwork_id = artworks.id
        AND versions.id = COALESCE(?, artworks.current_version_id)
      WHERE artworks.id = ?
    `, [versionId ?? null, artworkId])
    const row = result[0]
    if (!row) return undefined
    const pixels = row[1] as Uint8Array
    const bytes = Buffer.from(pixels.buffer, pixels.byteOffset, pixels.byteLength)
    return { versionId: String(row[0]), bytes, mime: imageMime(bytes, String(row[2])), prompt: String(row[3]) }
  }

  getPosterLayerBytes(posterId: string, sourceId: string, versionId?: string) {
    return retainedPosterBytes(this.db, posterId, sourceId, versionId) ?? this.getArtworkSource(sourceId, versionId)?.bytes
  }

  getPoster(artworkId: string): StoredPoster | undefined {
    const row = this.db.rows('SELECT source_version_id, revision, content_json, history_json FROM posters WHERE artwork_id = ?', [artworkId])[0]
    if (!row) return undefined
    const content: LegacyPosterContent = JSON.parse(String(row[2]))
    const history: LegacyPosterContent[] = JSON.parse(String(row[3]))
    return { artworkId, sourceVersionId: String(row[0]), revision: Number(row[1]), content: readPosterContent(content), history: history.map(readPosterContent) }
  }

  savePoster(poster: StoredPoster, previousRevision: number, historyEdit?: EditorPosterHistoryEdit, pixelTiles: readonly PosterPixelTileWrite[] = []) {
    const { artworkId, sourceVersionId, content } = poster
    return this.write(() => {
      const state = historyEdit && this.editorHistoryState(artworkId, { versionId: sourceVersionId, view: 'poster' })
      this.writePoster(historyEdit ? { ...poster, history: [] } : poster, previousRevision)
      this.tiles.write(artworkId, pixelTiles)
      if (historyEdit && state) {
        const { kind, label } = historyEdit
        const versionId = state.steps[state.cursor]?.entry.versionId ?? sourceVersionId
        const actor = this.imageJobs.commitApplication(artworkId, false)
        const entry: EditorHistoryEntry = { kind, label, view: 'poster', versionId, ...(actor && { actor }) }
        this.writeEditorHistory(artworkId, appendEditorHistory(state, { entry, poster: content }))
      } else if (!previousRevision) {
        // A poster opened after photo edits still needs a baseline for those earlier steps.
        const existing = this.readEditorHistory(artworkId)
        if (existing && !existing.baseline.poster) {
          this.writeEditorHistory(artworkId, { ...existing, baseline: { ...existing.baseline, poster: content } })
        } else this.syncPosterAssets(artworkId, existing)
      } else this.syncPosterAssets(artworkId, this.readEditorHistory(artworkId))
    })
  }

  private writePoster({ artworkId, sourceVersionId, revision, content, history }: StoredPoster, previousRevision: number) {
    const contentJson = JSON.stringify(content)
    const historyJson = JSON.stringify(history)
    const { changes } = !previousRevision
      ? this.db.run(`INSERT OR IGNORE INTO posters
        SELECT id, ?, ?, ?, ? FROM artworks WHERE id = ?`, [sourceVersionId, revision, contentJson, historyJson, artworkId])
      : this.db.run('UPDATE posters SET revision = ?, content_json = ?, history_json = ? WHERE artwork_id = ? AND revision = ?', [revision, contentJson, historyJson, artworkId, previousRevision])
    if (!changes) throw new Error('海报已更新或原图已删除，请重新打开')
  }

  private readEditorHistory(artworkId: string): StoredEditorHistory | undefined {
    const json = this.db.rows('SELECT state_json FROM editor_histories WHERE artwork_id = ?', [artworkId])[0]?.[0]
    return typeof json === 'string' ? JSON.parse(json) : undefined
  }

  private editorHistoryState(artworkId: string, first?: Pick<EditorHistoryEntry, 'versionId' | 'view'>): StoredEditorHistory {
    const stored = this.readEditorHistory(artworkId)
    if (stored) return stored
    const artwork = this.getArtworkReference(artworkId)
    if (!artwork) throw new Error('图片不存在')
    const poster = this.getPoster(artworkId)
    const baseline = { appliedVersionId: artwork.currentVersionId, poster: poster?.history[0] ?? poster?.content }
    const start = poster?.history.length
      ? { versionId: poster.sourceVersionId, view: 'poster' as const }
      : first ?? { versionId: artwork.currentVersionId, view: 'photo' as const }
    const steps: StoredEditorHistory['steps'] = [{ entry: { ...start, label: '初始状态', kind: 'initial' } }]
    if (poster?.history.length) {
      for (const content of [...poster.history.slice(1), poster.content]) {
        steps.push({ entry: { versionId: poster.sourceVersionId, view: 'poster', label: '编辑海报', kind: 'layers' }, poster: content })
      }
    }
    return { revision: poster?.revision ?? 1, cursor: steps.length - 1, steps, baseline }
  }

  private writeEditorHistory(artworkId: string, state: StoredEditorHistory) {
    this.db.run(`INSERT INTO editor_histories (artwork_id, state_json) VALUES (?, ?)
      ON CONFLICT(artwork_id) DO UPDATE SET state_json = excluded.state_json`, [artworkId, JSON.stringify(state)])
    this.syncPosterAssets(artworkId, state)
    pruneRevisions(this.db, artworkId, state)
  }

  getPosterPixelTiles(artworkId: string, ids: Iterable<string>) {
    return this.tiles.read(artworkId, ids)
  }

  private syncPosterAssets(artworkId: string, state?: StoredEditorHistory, migrating = false) {
    const poster = this.getPoster(artworkId)
    if (!poster) return
    const contents = [poster.content, ...poster.history, state?.baseline.poster, ...(state?.steps.map(step => step.poster) ?? [])]
    syncPosterSources(this.db, artworkId, poster.sourceVersionId, contents, migrating)
    if (!migrating) this.tiles.prune(artworkId, contents)
  }

  getEditorHistory(artworkId: string): EditorHistory {
    return describeEditorHistory(artworkId, this.editorHistoryState(artworkId))
  }

  navigateEditorHistory(artworkId: string, revision: number, cursor: number): Promise<EditorHistoryNavigation> {
    return this.write(() => {
      const state = this.editorHistoryState(artworkId)
      if (revision !== state.revision) throw new Error('编辑历史已更新，请刷新后重试')
      if (!Number.isInteger(cursor) || cursor < 0 || cursor >= state.steps.length) throw new Error('找不到该历史状态')
      const poster = this.getPoster(artworkId)
      if (cursor === state.cursor) return { history: describeEditorHistory(artworkId, state), poster }

      restoreVersionHeads(this.db, artworkId, state, cursor)
      const target = editorStateAt(state, cursor)
      const updated = { ...state, cursor, revision: state.revision + 1 }
      let applied: AppliedArtworkVersion | undefined
      if (target.appliedVersionId !== this.getArtworkReference(artworkId)?.currentVersionId) {
        applied = this.writeAppliedArtworkVersion(artworkId, target.appliedVersionId)
        if (!applied) throw new Error('找不到该历史状态应用的图片版本')
      }
      const restored = poster && { ...poster, content: target.poster ?? poster.content, revision: poster.revision + 1, history: [] }
      if (restored) this.writePoster(restored, poster.revision)
      this.writeEditorHistory(artworkId, updated)
      return { history: describeEditorHistory(artworkId, updated), poster: restored, applied }
    })
  }

  applyArtworkVersion(artworkId: string, versionId: string): Promise<AppliedArtworkVersion | undefined> {
    return this.write(() => {
      const artwork = this.getArtworkReference(artworkId)
      if (!artwork) return undefined
      const state = versionId !== artwork.currentVersionId ? this.editorHistoryState(artworkId) : undefined
      const applied = this.writeAppliedArtworkVersion(artworkId, versionId)
      if (applied && state) {
        const entry: EditorHistoryEntry = { versionId, view: 'photo', label: '应用到画布', kind: 'apply' }
        this.writeEditorHistory(artworkId, appendEditorHistory(state, { entry, appliedVersionId: versionId }))
      }
      return applied
    })
  }

  private writeAppliedArtworkVersion(artworkId: string, versionId: string): AppliedArtworkVersion | undefined {
    const row = this.db.rows(`
      SELECT version.mime_type, ${this.urls ? 'NULL' : 'version.image_data'}, version.prompt, version.created_at, version.version_number, artworks.canvas_id,
        artworks.id = (SELECT first.id FROM artworks AS first WHERE first.canvas_id = artworks.canvas_id ORDER BY first.created_at, first.id LIMIT 1)
      FROM artwork_versions AS version JOIN artworks ON artworks.id = version.artwork_id
      WHERE version.id = ? AND version.artwork_id = ? AND version.superseded = 0
    `, [versionId, artworkId])[0]
    if (!row) return undefined
    const [mime, bytes, prompt, createdAt, versionNumber, canvasId, isCover] = row
    const updatedAt = Date.now()
    this.db.run(`UPDATE artworks SET mime_type = ?, image_data = (SELECT image_data FROM artwork_versions WHERE id = ?),
      prompt = ?, current_version_id = ? WHERE id = ?`, [mime, versionId, prompt, versionId, artworkId])
    this.db.run('UPDATE canvases SET updated_at = ? WHERE id = ?', [updatedAt, canvasId])
    const version: StoredArtworkVersion = {
      id: versionId, artworkId, src: this.urls ? artworkUrl(artworkId, versionId, 0) : `data:${String(mime)};base64,${Buffer.from(bytes as Uint8Array).toString('base64')}`,
      prompt: String(prompt), createdAt: Number(createdAt), versionNumber: Number(versionNumber), isCurrent: true
    }
    return { canvasId: String(canvasId), isCover: Boolean(isCover), updatedAt, version }
  }

  addArtwork(source: Pick<StoredArtwork, 'canvasId' | 'src' | 'prompt'>, job?: { jobId: string; attempt: number }) {
    return this.write(() => {
      const count = this.getCanvasArtworkCount(source.canvasId)
      if (count === undefined) throw new Error('画布不存在，无法保存图片')
      const artwork = { ...source, id: randomUUID(), groupId: null, createdAt: Date.now(), x: count * 36, y: count * 36, width: 320 }
      this.writeArtworks([artwork])
      if (job) this.imageJobs.complete(job.jobId, job.attempt, { artworkId: artwork.id, versionId: 'original-' + artwork.id })
      if (this.urls) artwork.src = artworkUrl(artwork.id, 'original-' + artwork.id)
      return { artwork, artworkCount: count + 1 }
    })
  }

  saveArtworks(items: StoredArtwork[]) {
    return this.write(() => this.writeArtworks(items))
  }

  private writeArtworks(items: StoredArtwork[]) {
    const canvasIds = new Set(items.map(item => item.canvasId))
    for (const canvasId of canvasIds) {
      if (this.getCanvasArtworkCount(canvasId) === undefined) throw new Error('画布不存在，无法保存图片')
    }
    const statement = this.db.prepare(`
      INSERT INTO artworks (id, canvas_id, mime_type, image_data, prompt, created_at, canvas_x, canvas_y, canvas_width, current_version_id, group_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, (SELECT group_id FROM artworks WHERE id = ? AND canvas_id = ?))
    `)
    for (const item of items) {
      if (item.id.startsWith('design:') && this.db.get('SELECT 1 FROM designs WHERE id = ?', [item.id])) {
        throw new Error('图片标识与设计稿冲突')
      }
      const match = item.src.match(/^data:(.*?);base64,(.*)$/)
      if (!match) throw new Error('仅支持保存 data URL 图片')
      const bytes = Buffer.from(match[2], 'base64')
      statement.run(item.id, item.canvasId, match[1], bytes, item.prompt, item.createdAt, item.x, item.y, item.width, `original-${item.id}`, item.id, item.canvasId)
      this.db.run('INSERT OR IGNORE INTO artwork_versions (id, artwork_id, mime_type, image_data, prompt, created_at, version_number) VALUES (?, ?, ?, ?, ?, ?, 1)', [`original-${item.id}`, item.id, match[1], bytes, item.prompt, item.createdAt])
    }
    const updatedAt = Date.now()
    for (const canvasId of canvasIds) this.db.run('UPDATE canvases SET updated_at = ? WHERE id = ?', [updatedAt, canvasId])
  }

  async moveArtwork(artworkId: string, x: number, y: number) {
    const result = await this.moveArtworks([{ id: artworkId, x, y }])
    return { ...result, artworkId, x, y }
  }

  moveArtworks(updates: readonly Pick<StoredArtwork, 'id' | 'x' | 'y'>[], canvasId?: string) {
    return this.write(() => {
      if (!Array.isArray(updates) || !updates.length) throw new Error('请选择要移动的图片')
      const target = canvasId ?? this.requireArtworkCanvas(updates[0].id)
      return this.writeMoves(target, updates.map(({ id, x, y }) => ({ kind: 'artwork', id, x, y })))
    })
  }

  moveCanvasItems(canvasId: string, moves: readonly CanvasItemMove[]) {
    return this.write(() => this.writeMoves(canvasId, moves))
  }

  private writeMoves(canvasId: string, moves: readonly CanvasItemMove[]) {
    if (!Array.isArray(moves) || !moves.length) throw new Error('请选择要移动的图片或设计稿')
    const moved = new Set<string>()
    const artwork = this.db.prepare(`
      INSERT INTO artwork_positions (x, y, artwork_id)
      SELECT ?, ?, id FROM artworks WHERE id = ? AND canvas_id = ?
      ON CONFLICT(artwork_id) DO UPDATE SET x = excluded.x, y = excluded.y
    `)
    const design = this.db.prepare(`
      UPDATE design_cards SET x = ?, y = ? WHERE design_id = ?
        AND EXISTS (SELECT 1 FROM designs WHERE id = design_cards.design_id AND canvas_id = ?)
    `)
    for (const { kind, id, x, y } of moves) {
      if ((kind !== 'design' && kind !== 'artwork') || typeof id !== 'string' || moved.has(id) || !Number.isFinite(x) || !Number.isFinite(y)) {
        throw new Error('画布位置数据无效')
      }
      const statement = kind === 'design' ? design : artwork
      if (!statement.run(x, y, id, canvasId).changes) throw new Error('图片或设计稿不存在或不在指定画布中')
      moved.add(id)
    }
    const updatedAt = Date.now()
    this.db.run('UPDATE canvases SET updated_at = ? WHERE id = ?', [updatedAt, canvasId])
    return { canvasId, updatedAt }
  }

  deleteArtwork(artworkId: string, poster?: PosterDeletionChoice) {
    return this.write(() => {
      const canvasId = this.requireArtworkCanvas(artworkId)
      if (poster && this.designs.defaultRevision(artworkId) !== poster.revision) throw new Error('原海报已变化，请重新确认删除')
      let keptDesign: DesignSummary | undefined
      if (poster?.keep && poster.revision !== null) {
        const name = this.getArtworkReference(artworkId)?.title.slice(0, 64).trim() || '海报'
        keptDesign = this.designs.copyDefaultInTransaction(artworkId, poster.revision, name + ' · 独立稿')
      }
      this.deleteArtworkRows('id', artworkId)
      this.imageJobs.detachMissingPreviews()
      const updatedAt = Date.now()
      this.db.run('UPDATE canvases SET updated_at = ? WHERE id = ?', [updatedAt, canvasId])
      const artworkCount = this.getCanvasArtworkCount(canvasId) ?? 0
      const coverId = this.db.rows('SELECT id FROM artworks WHERE canvas_id = ? ORDER BY created_at, id LIMIT 1', [canvasId])[0]?.[0]
      const coverSrc = typeof coverId === 'string' ? this.getCoverSource(coverId) : undefined
      return { artworkId, canvasId, artworkCount, updatedAt, coverSrc, keptDesign }
    })
  }

  private requireArtworkCanvas(artworkId: string) {
    const canvasId = this.db.rows('SELECT canvas_id FROM artworks WHERE id = ?', [artworkId])[0]?.[0]
    if (typeof canvasId !== 'string') throw new Error('图片不存在')
    return canvasId
  }

  private deleteArtworkRows(column: 'id' | 'canvas_id', value: string) {
    retainDeletedSources(this.db, column, value)
    const matchingArtworks = `SELECT id FROM artworks WHERE ${column} = ?`
    this.db.run(`DELETE FROM poster_pixel_tiles WHERE artwork_id IN (${matchingArtworks})`, [value])
    this.db.run(`DELETE FROM editor_histories WHERE artwork_id IN (${matchingArtworks})`, [value])
    this.db.run(`DELETE FROM posters WHERE artwork_id IN (${matchingArtworks})`, [value])
    this.db.run(`DELETE FROM artwork_versions WHERE artwork_id IN (${matchingArtworks})`, [value])
    this.db.run(`DELETE FROM artworks WHERE ${column} = ?`, [value])
  }

  private write<T>(mutate: () => T): Promise<T> {
    const operation = this.writeQueue.then(async () => {
      this.db.exec('BEGIN IMMEDIATE')
      try {
        const result = mutate()
        await this.persist()
        return result
      } catch (error) {
        if (this.db.isTransaction) this.db.exec('ROLLBACK')
        throw error
      }
    })
    this.writeQueue = operation.then(() => undefined, () => undefined)
    return operation
  }

  async flush() {
    let pending: Promise<void>
    do {
      pending = this.writeQueue
      await pending
    } while (pending !== this.writeQueue)
  }

  private async persist() {
    this.db.exec('COMMIT')
  }

  close() { if (this.db.isOpen) this.db.close() }
}
