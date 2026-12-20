import { deserialize, serialize } from 'node:v8'
import { deflateSync, inflateSync } from 'node:zlib'
import { loadImage } from '@napi-rs/canvas'
import { photoSizeMaxPixels } from '../src/lib/document-size'
import type { PhotoMask } from '../src/lib/photo-edits'
import { posterPixelInput, type PosterPixelInput, type PosterPixelLayer, type PosterPixelView } from '../src/lib/poster-pixels'
import { sourceThumbnail } from './poster-render'
import { composeStoredPixels, finishPosterRedraw, pixelPatch, preparePosterRedraw, type PixelPatch, type RedrawPlan } from './poster-pixel-render'

type Destination = { target: PosterPixelInput; sourceKey: string; sourceHash: string }
type Snapshot = Destination & { source: Uint8Array; layer?: PosterPixelLayer; tiles: Map<string, Uint8Array> }
type Basis = Snapshot & { format: 'redraw-v1'; plan: RedrawPlan }
type Result = Destination & { format: 'redraw-tiles-v1'; patch: PixelPatch }
export type RegionWork =
  | { type: 'prepare'; snapshot: Snapshot; selection: PhotoMask }
  | { type: 'finish'; basis: Uint8Array; generated: Uint8Array }
export type RegionOutput = { image: Buffer; mask: Buffer; basis: Buffer } | (PosterPixelView & { patch: Buffer })

// Worker messages and SQLite return Uint8Array views, sometimes with nonzero
// offsets. Reuse only the view's bytes, never the whole backing buffer.
export function regionBuffer(view: Uint8Array): Buffer {
  return Buffer.from(view.buffer, view.byteOffset, view.byteLength)
}

async function decode({ source, layer, tiles }: Snapshot) {
  const original = await loadImage(regionBuffer(source))
  return { original, canvas: await composeStoredPixels(original, layer, tiles) }
}

// Neither checkpoint crosses IPC to the renderer, MCP, or the model. The basis
// contains the original encoded image plus already edited tiles, so finishing
// never has to reopen a deleted source or read a newer layer from the editor.
export async function renderRegionWork(work: RegionWork): Promise<RegionOutput> {
  if (work.type === 'prepare') {
    const { canvas } = await decode(work.snapshot)
    const { image, mask, plan } = await preparePosterRedraw(canvas, work.selection)
    plan.selection.alpha = deflateSync(plan.selection.alpha, { level: 1 })
    const basis = serialize({ format: 'redraw-v1', ...work.snapshot, plan } satisfies Basis)
    return { image, mask, basis }
  }

  const saved: Basis = deserialize(regionBuffer(work.basis))
  if (saved?.format !== 'redraw-v1') throw new Error('无法读取这份重绘任务的原始图层')
  const { plan, target, sourceKey, sourceHash } = saved
  const { original, canvas } = await decode(saved)
  const { selection } = plan
  selection.alpha = inflateSync(selection.alpha, { maxOutputLength: photoSizeMaxPixels })
  if (selection.alpha.length !== selection.rect.width * selection.rect.height) throw new Error('局部重绘的选区数据不完整')
  const rect = await finishPosterRedraw(canvas, plan, regionBuffer(work.generated))
  const patch = await pixelPatch(canvas, original, rect, saved.layer)
  const preview = await sourceThumbnail(canvas, 1000)
  return {
    src: 'data:image/png;base64,' + preview.toString('base64'),
    width: canvas.width, height: canvas.height, revision: target.revision,
    patch: serialize({ format: 'redraw-tiles-v1', target, sourceKey, sourceHash, patch } satisfies Result)
  }
}

export function readBackgroundPatch(bytes: Buffer) {
  const result: Result = deserialize(bytes)
  if (result?.format !== 'redraw-tiles-v1' || !result.sourceHash || !result.sourceKey) {
    throw new Error('无法读取这份局部重绘的结果')
  }
  posterPixelInput.parse(result.target)
  return result
}
