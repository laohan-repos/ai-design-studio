import type { PosterContent } from '../src/lib/poster'
import type { PosterPixelTileWrite } from '../src/lib/poster-pixels'
import type { Database } from './sqlite'

// Tiles are immutable, and scoped to the document whose history references them.
function usedTileIds(contents: (PosterContent | undefined)[]) {
  const ids = new Set<string>()
  for (const content of contents) {
    for (const layer of Object.values(content?.pixelLayers ?? {})) {
      if (layer) for (const id of Object.values(layer.tiles)) ids.add(id)
    }
  }
  return ids
}

export class PosterTiles {
  constructor(private db: Database, private table: 'poster_pixel_tiles' | 'design_pixel_tiles') {}

  private get ownerColumn() { return this.table === 'design_pixel_tiles' ? 'design_id' : 'artwork_id' }

  read(owner: string, ids: Iterable<string>) {
    const tiles = new Map<string, Buffer>()
    const uniqueIds = new Set(ids)
    if (!uniqueIds.size) return tiles
    const statement = this.db.prepare(`SELECT image_data FROM ${this.table} WHERE ${this.ownerColumn} = ? AND id = ?`)
    for (const id of uniqueIds) {
      const row = statement.get(owner, id)
      if (!row) throw new Error('图层的部分像素数据已丢失')
      tiles.set(id, Buffer.from(row.image_data as Uint8Array))
    }
    return tiles
  }

  write(owner: string, tiles: readonly PosterPixelTileWrite[]) {
    if (!tiles.length) return
    const statement = this.db.prepare(`INSERT OR IGNORE INTO ${this.table} (${this.ownerColumn}, id, image_data) VALUES (?, ?, ?)`)
    for (const tile of tiles) statement.run(owner, tile.id, tile.bytes)
  }

  verify(owner: string, content: PosterContent) {
    const ids = usedTileIds([content])
    if (!ids.size) return
    const check = this.db.prepare(`SELECT 1 FROM ${this.table} WHERE ${this.ownerColumn} = ? AND id = ?`)
    for (const id of ids) if (!check.get(owner, id)) throw new Error('备选的部分像素已经不可用')
  }

  copyCurrent(owner: string, parent: string, legacy: boolean, content: PosterContent) {
    const ids = usedTileIds([content])
    if (!ids.size) return
    const copy = this.db.prepare(`INSERT INTO ${this.table} (${this.ownerColumn}, id, image_data)
      SELECT ?, id, image_data FROM ${legacy ? 'poster_pixel_tiles' : 'design_pixel_tiles'} WHERE ${legacy ? 'artwork_id' : 'design_id'} = ? AND id = ?`)
    for (const id of ids) {
      if (!copy.run(owner, parent, id).changes) throw new Error('原稿的部分像素数据已丢失，无法复制')
    }
  }

  prune(owner: string, contents: (PosterContent | undefined)[]) {
    const rows = this.db.rows(`SELECT id FROM ${this.table} WHERE ${this.ownerColumn} = ?`, [owner])
    if (!rows.length) return
    const retained = usedTileIds(contents)
    const statement = this.db.prepare(`DELETE FROM ${this.table} WHERE ${this.ownerColumn} = ? AND id = ?`)
    for (const [id] of rows) {
      if (!retained.has(String(id))) statement.run(owner, id)
    }
  }
}
