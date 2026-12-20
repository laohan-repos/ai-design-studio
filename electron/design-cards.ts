import { designCaptionHeight } from '../src/lib/canvas-viewport'
import type { PosterContent } from '../src/lib/poster'
import type { Database } from './sqlite'

// Store placement separately so dragging never rewrites the document or its
// history. A card's width is constant. Only a resize changes its visible height.
export const designCardWidth = 320
const maxHeight = 480
const gap = 36
const clearance = 24 // Keep a little tolerance for hand-placed cards near the grid.
type Size = Pick<PosterContent, 'width' | 'height'>
type Position = { x?: number; y?: number }
type Card = { id: string; x: number; y: number; width: number; height: number; groupId: string | null }

export function designCardHeight(size: Size) {
  return Math.min(maxHeight, Math.max(120, Math.round(designCardWidth * size.height / size.width)))
}

export function initializeDesignCards(db: Database) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS design_cards (
      design_id TEXT PRIMARY KEY REFERENCES designs(id) ON DELETE CASCADE,
      x REAL NOT NULL,
      y REAL NOT NULL,
      height INTEGER NOT NULL,
      group_id TEXT REFERENCES artwork_groups(id) ON DELETE SET NULL
    );
    CREATE INDEX IF NOT EXISTS idx_design_cards_group ON design_cards(group_id);
  `)
  // M1 projects have documents with no placement, including designs whose
  // subject was deleted. Backfill once without changing revisions or history.
  const missing = db.all(`
    SELECT id, canvas_id, source_artwork_id, json_extract(content_json, '$.width') AS width,
           json_extract(content_json, '$.height') AS height
    FROM designs WHERE NOT EXISTS (SELECT 1 FROM design_cards WHERE design_id = designs.id)
    ORDER BY canvas_id, created_at, rowid`)
  let canvasId: string | undefined
  let cards: Card[] = []
  for (const row of missing) {
    // Read the existing positions once per canvas, even with many M1 drafts.
    if (canvasId !== row.canvas_id) {
      canvasId = String(row.canvas_id)
      cards = canvasCards(db, canvasId)
    }
    const added = insertCard(db, String(row.id), cards, String(row.source_artwork_id), {
      width: Number(row.width), height: Number(row.height)
    })
    const index = cards.findIndex(card => card.y > added.y)
    if (index < 0) cards.push(added)
    else cards.splice(index, 0, added)
  }
}

// Three columns align sibling proposals. Find the first free row in each
// column in one pass over the cards sorted by top edge. Leave room for a
// subsequent edit from square to portrait without obscuring the row below.
function nextSlot(cards: Card[], anchor?: Card) {
  const left = anchor ? anchor.x + anchor.width + gap : 0
  const top = anchor?.y ?? 0
  const rowHeight = maxHeight + designCaptionHeight + gap
  const columnWidth = designCardWidth + gap
  let best = { x: left, y: Infinity }
  for (let column = 0; column < 3; column++) {
    const x = left + column * columnWidth
    let y = top
    for (const card of cards) {
      if (card.y >= y + maxHeight + designCaptionHeight + clearance) break
      if (card.x >= x + designCardWidth + clearance || card.x + card.width + clearance <= x) continue
      const bottom = card.y + card.height + clearance
      if (bottom > y) y = top + Math.ceil((bottom - top) / rowHeight) * rowHeight
    }
    if (y < best.y) best = { x, y }
    if (y === top) break
  }
  return best
}

function canvasCards(db: Database, canvasId: string, onlyId?: string) {
  const params = onlyId ? [canvasId, onlyId] : [canvasId]
  return db.all(`
    SELECT a.id, COALESCE(p.x, a.canvas_x) AS x, COALESCE(p.y, a.canvas_y) AS y,
           a.canvas_width AS width, a.canvas_width + 72 AS height, a.group_id AS groupId
    FROM artworks a LEFT JOIN artwork_positions p ON p.artwork_id = a.id WHERE a.canvas_id = ?
    ${onlyId ? 'AND a.id = ?' : ''}
    UNION ALL
    SELECT d.id, c.x, c.y, ? AS width, ? AS height, c.group_id AS groupId
    FROM designs d JOIN design_cards c ON d.id = c.design_id WHERE d.canvas_id = ?
    ${onlyId ? 'AND d.id = ?' : ''}
    ORDER BY y`, [...params, designCardWidth, maxHeight + designCaptionHeight, ...params]) as Card[]
}

function insertCard(db: Database, id: string, cards: Card[], anchorId: string, size: Size, position: Position = {}): Card {
  const anchor = cards.find(card => card.id === anchorId)
  const point = position.x === undefined || position.y === undefined ? nextSlot(cards, anchor) : { x: position.x, y: position.y }
  const groupId = anchor?.groupId ?? null
  db.run('INSERT INTO design_cards (design_id, x, y, height, group_id) VALUES (?, ?, ?, ?, ?)',
    [id, point.x, point.y, designCardHeight(size), groupId])
  return { id, ...point, width: designCardWidth, height: maxHeight + designCaptionHeight, groupId }
}

export function placeDesignCard(db: Database, id: string, canvasId: string, anchorId: string, size: Size, position: Position) {
  const cards = canvasCards(db, canvasId, position.x === undefined ? undefined : anchorId)
  insertCard(db, id, cards, anchorId, size, position)
}
