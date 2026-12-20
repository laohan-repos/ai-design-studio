import { z } from 'zod'
import { operationLayers, overlaps, projectLayer } from '../src/lib/design-changes'
import { designName, designRevision, type DesignSummary } from '../src/lib/design'
import { posterEdit, posterId, type PosterContent, type PosterOperation } from '../src/lib/poster'
import { posterPixelPaintInput } from '../src/lib/poster-pixels'
import type { EditorSelection } from '../src/lib/photo-edits'
import type { StoredPoster } from './database'
import type { DesignStore } from './design-store'
import type { PosterService } from './poster-service'
import { layerContext } from './editor-context'

export type DesignTools = {
  editor: PosterService
  created(design: DesignSummary): void
  isBusy(designId: string): boolean
  selection?(designId: string): EditorSelection | undefined
  candidatesChanged?(designId: string): void
}

type DesignEdit = {
  designId: string
  expectedRevision: number
  requestId: string
  operations: PosterOperation[]
  expectedSelectionId?: string
}

export class DesignBusy extends Error {}
class NeedsReview extends Error {}
const busy = '正在手动接管或执行整稿操作，请等用户完成后重新读取设计稿'
const changed = '设计稿已更新，请重新读取最新状态'

// Include the exact asset versions used for the preview. Replaying edits
// during a comparison must not import a newer version of a background or logo.
function pinVersions(store: DesignStore, operations: PosterOperation[]) {
  return operations.map(op => {
    if (op.op === 'add_image' && !op.versionId) {
      return { ...op, versionId: store.currentVersion(op.artworkId) }
    }
    if (op.op === 'set_background' && op.background.type === 'image' && !op.background.versionId) {
      return { ...op, background: { ...op.background, versionId: store.currentVersion(op.background.artworkId) } }
    }
    return op
  })
}

function lock(tools: DesignTools, input: DesignEdit, layers: string[], poster: StoredPoster) {
  const state = tools.selection?.(input.designId)
  const pending = state?.pendingLayerId
  if (state?.manualTakeover || state?.designExclusive || (!pending && tools.isBusy(input.designId))) return 'exclusive'
  if (pending && overlaps(layers, [pending])) return 'layer'
  if (input.expectedSelectionId || state?.selection) {
    const selection = state && layerContext(state, poster).selection
    if (input.expectedSelectionId && (input.expectedSelectionId !== selection?.selectionId ||
      !overlaps(layers, [selection.layerId]))) return 'selection'
    if (selection && input.operations.some(op => op.op === 'remove_image' && 'image:' + op.layerId === selection.layerId ||
      op.op === 'set_background' && selection.layerId === 'background')) return 'selection'
  }
}

// Save a proposal against its original basis if the layer was since removed
// or its source changed. Keep a complete snapshot so it can still be forked.
async function stage(store: DesignStore, tools: DesignTools, input: DesignEdit, layers: string[], current: StoredPoster) {
  const { designId, expectedRevision, operations } = input
  const base = current.revision === expectedRevision ? current.content : store.contentAtRevision(designId, expectedRevision)
  const prepared = await tools.editor.prepareEdit({ artworkId: designId, revision: current.revision, operations }, base)
  const title = operations.find(op => op.op === 'upsert_text')?.layer.text.trim().slice(0, 32)
  await store.saveCandidate({ designId, baseRevision: expectedRevision, revision: current.revision,
    layerIds: layers, label: title ? prepared.change.label + ' · ' + title : prepared.change.label,
    content: prepared.poster.content, operations })
  tools.candidatesChanged?.(designId)
}

export function editDesign(store: DesignStore, tools: DesignTools, input: DesignEdit) {
  const { designId, expectedRevision } = input
  const layers = operationLayers(input.operations)
  let checkAtCommit: () => void
  return store.requests.write('edit_design', input, async () => {
    const operations = pinVersions(store, input.operations)
    let review = false
    // Decode outside the transaction. If a writer wins the race, re-evaluate
    // all dependencies before applying the operations to the new document.
    for (let attempt = 0; attempt < 4; attempt++) {
      const current = store.getPoster(designId)
      if (!current || expectedRevision > current.revision) throw new Error(changed)
      const reason = lock(tools, input, layers, current)
      if (!attempt && reason === 'exclusive') throw new DesignBusy(busy)
      review ||= Boolean(reason) || overlaps(layers, store.changesSince(designId, expectedRevision))
      try {
        if (review || attempt === 3) {
          await stage(store, tools, { ...input, operations }, layers, current)
        } else {
          checkAtCommit = () => {
            const conflict = lock(tools, input, layers, current)
            if (conflict === 'exclusive' && !tools.selection?.(designId)) throw new DesignBusy(busy)
            if (conflict) throw new NeedsReview()
          }
          await tools.editor.edit({ artworkId: designId, revision: current.revision, operations })
        }
        return
      } catch (error) {
        if (error instanceof NeedsReview) review = true
        else if (error instanceof DesignBusy || store.summary(designId).revision === current.revision || attempt === 3) throw error
      }
    }
  }, () => checkAtCommit())
}

// A renderer can submit a drag or brush sample from the frame just before an
// unrelated AI commit. Replaying only its operations preserves both edits.
export async function desktopEdit(store: DesignStore, editor: PosterService, input: unknown, paint = false,
  notify?: (designId: string) => void) {
  const edit = paint ? posterPixelPaintInput.parse(input) : posterEdit.parse(input)
  const { artworkId: designId, revision: baseRevision } = edit
  const layers = 'operations' in edit ? operationLayers(edit.operations) : [edit.layerId]
  for (let attempt = 0; ; attempt++) {
    const revision = store.summary(designId).revision
    try {
      const updated = { ...edit, revision }
      if (revision !== baseRevision && overlaps(layers, store.changesSince(designId, baseRevision))) {
        if (!store.canPreferUser(designId, baseRevision, layers)) throw new Error(changed)
        const base = store.contentAtRevision(designId, baseRevision)
        if (!base) throw new Error(changed)
        const current = store.getPoster(designId)!.content
        const prepared = paint ? await editor.preparePaint(updated, base) : { ...await editor.prepareEdit(updated, base), tiles: undefined }
        const content = projectLayer(current, prepared.poster.content, layers[0])
        await store.preferUser({ designId, baseRevision, revision, layerIds: layers,
          label: prepared.change.label, content, tiles: prepared.tiles })
        editor.publishCurrent(designId)
        notify?.(designId)
        return editor.get(designId)
      }
      return paint ? await editor.paintLayerPixels(updated) : await editor.edit(updated)
    } catch (error) {
      if (attempt >= 2 || store.summary(edit.artworkId).revision === revision) throw error
    }
  }
}

const resolution = z.object({
  designId: posterId, candidateId: posterId, revision: designRevision,
  action: z.enum(['apply', 'duplicate', 'discard']), name: designName.optional()
}).strict()

function sameImage(a: PosterContent, b: PosterContent, id: string) {
  if (id === 'subject') return true // the design's subject version is immutable
  const source = (c: PosterContent) => id === 'background'
    ? c.background.type === 'image' ? c.background : undefined
    : c.imageLayers.find(image => 'image:' + image.id === id)
  const left = source(a), right = source(b)
  return left?.artworkId === right?.artworkId && left?.versionId === right?.versionId
}

// Rebuild against the latest saved document for both preview and acceptance.
// If a layer disappeared, a photo was replaced, or dimensions changed, offer
// the original snapshot as a separate design only.
async function projection(store: DesignStore, editor: PosterService, designId: string, candidateId: string, revision: number) {
  const current = store.getPoster(designId)
  if (!current || current.revision !== revision) throw new Error(changed)
  const { content, operations, layerIds, baseRevision } = store.getCandidate(designId, candidateId)
  const original = { content, applyBlocked: '画幅、图层或来源已变化。可另存备选的原始画面，保留当前稿。' }
  const base = store.contentAtRevision(designId, baseRevision)
  const dimensions = base ?? content
  if (current.content.width !== dimensions.width || current.content.height !== dimensions.height) return original
  for (const op of operations) {
    if (op.op === 'remove_text' && !current.content.textLayers.some(layer => layer.id === op.layerId)) return original
    if (op.op === 'remove_image' && (!base || !current.content.imageLayers.some(layer => layer.id === op.layerId)
      || !sameImage(current.content, base, 'image:' + op.layerId))) return original
    if (op.op === 'upsert_text' && !current.content.textLayers.some(layer => layer.id === op.layer.id)
      && (!base || base.textLayers.some(layer => layer.id === op.layer.id))) return original
    if (op.op === 'set_layer_mask' || op.op === 'paint_layer_mask' || op.op === 'set_image') {
      const layer = op.op === 'set_image' ? 'image:' + op.layerId : op.layerId
      if (!sameImage(current.content, base ?? content, layer)) return original
    }
  }
  try {
    // A displaced, already committed AI layer has no operation list.
    if (!operations.length) {
      const [layer] = layerIds
      if (layerIds.length !== 1 || layer === '*') return original
      if (layer.startsWith('text:') && !current.content.textLayers.some(item => 'text:' + item.id === layer)) return original
      if ((layer === 'background' || layer.startsWith('image:')) && !sameImage(current.content, base ?? content, layer)) return original
      return { content: projectLayer(current.content, content, layer), applyBlocked: undefined }
    }
    const next = await editor.prepareEdit({ artworkId: designId, revision, operations })
    return { content: next.poster.content, applyBlocked: undefined }
  } catch {
    return original
  }
}

export async function previewCandidate(store: DesignStore, editor: PosterService, designId: string, candidateId: string, revision: number) {
  const { content, applyBlocked } = await projection(store, editor, designId, candidateId, revision)
  const image = await editor.previewContent(designId, revision, content)
  return { ...image, applyBlocked }
}

export async function resolveCandidate(store: DesignStore, tools: DesignTools, input: unknown) {
  const { designId, candidateId, revision, action, name } = resolution.parse(input)
  let result: DesignSummary | undefined
  if (action === 'discard') {
    await store.discardCandidate(designId, candidateId, revision)
  } else {
    const { content, applyBlocked } = await projection(store, tools.editor, designId, candidateId, revision)
    if (action === 'apply') {
      if (applyBlocked) throw new Error(applyBlocked)
      if (tools.selection?.(designId)?.pendingLayerId) throw new Error('请先完成当前图层的修改')
      result = await store.applyCandidate(designId, candidateId, revision, content)
      tools.editor.publishCurrent(designId)
    } else {
      result = await store.copyCandidate(designId, candidateId, name ?? 'AI 备选', revision, content)
      tools.created(result)
    }
  }
  tools.candidatesChanged?.(designId)
  return result
}
