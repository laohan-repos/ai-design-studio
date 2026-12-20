import type { PosterContent, PosterLayerId, PosterMaskLayerId, PosterOperation } from './poster'
import { maxPosterImageLayers, maxPosterTextLayers } from './poster-limits'

// Keys use the editor's layer IDs, so text and image layers with the same
// user-supplied suffix remain independent. '*' denotes a document-wide edit.
export function layerKey(content: PosterContent, id: string): string {
  if (id.startsWith('text:')) return JSON.stringify(content.textLayers.find(layer => layer.id === id.slice(5)) ?? null)
  if (id === 'shadow') return JSON.stringify(content.shadow)
  const imageId = id as PosterMaskLayerId
  const layer = id === 'subject' ? [content.subject, content.mask, content.subjectMaskAnchor]
    : id === 'background' ? [content.background, content.backgroundFrame]
      : content.imageLayers.find(item => 'image:' + item.id === id)
  return JSON.stringify([layer, content.layerMasks?.[imageId], content.pixelLayers?.[imageId]])
}

export function changedLayers(before: PosterContent, after: PosterContent): string[] {
  if (before.width !== after.width || before.height !== after.height) return ['*']
  const oldOrder = new Set(before.layerOrder)
  const nextOrder = new Set(after.layerOrder)
  // Adding or removing one layer does not move the surviving layers relative
  // to one another. An explicit reorder depends on the entire stack.
  if (before.layerOrder.filter(id => nextOrder.has(id)).join() !== after.layerOrder.filter(id => oldOrder.has(id)).join()) return ['*']
  return [...new Set(['background', 'shadow', 'subject', ...oldOrder, ...nextOrder])]
    .filter(id => layerKey(before, id) !== layerKey(after, id))
}

export function operationLayers(ops: readonly PosterOperation[]) {
  const ids = ops.map(op => {
    switch (op.op) {
      case 'set_size':
      case 'set_canvas_size':
      case 'reorder_layers': return '*'
      case 'set_background': return 'background'
      case 'set_shadow': return 'shadow'
      case 'set_subject':
      case 'set_mask': return 'subject'
      case 'paint_layer_mask':
      case 'set_layer_mask': return op.layerId
      case 'add_image':
      case 'remove_image':
      case 'set_image': return 'image:' + op.layerId
      case 'remove_text': return 'text:' + op.layerId
      case 'upsert_text': return 'text:' + op.layer.id
    }
  })
  return ids.includes('*') ? ['*'] : [...new Set(ids)]
}

export function overlaps(a: readonly string[], b: readonly string[]) {
  return Boolean(a.length && b.length && (a.includes('*') || b.includes('*') || a.some(id => b.includes(id))))
}

function replaceItem<T extends { id: string }>(current: T[], source: T[], id: string, limit: number) {
  const replacement = source.find(item => item.id === id)
  if (!replacement) return current.filter(item => item.id !== id)
  if (current.some(item => item.id === id)) return current.map(item => item.id === id ? replacement : item)
  if (current.length >= limit) throw new Error('图层数量已达上限')
  return [...current, replacement]
}

// Copy one layer from the frame the user edited, including its pixel and
// mask state. Never rewind another layer or reorder the surviving stack.
export function projectLayer(current: PosterContent, source: PosterContent, id: string): PosterContent {
  const next = { ...current }
  if (id === 'shadow') return { ...next, shadow: source.shadow }
  if (id === 'subject') {
    next.subject = source.subject
    next.mask = source.mask
    next.subjectMaskAnchor = source.subjectMaskAnchor
  } else if (id === 'background') {
    next.background = source.background
    next.backgroundFrame = source.backgroundFrame
  } else {
    if (id.startsWith('text:')) next.textLayers = replaceItem(current.textLayers, source.textLayers, id.slice(5), maxPosterTextLayers)
    else if (id.startsWith('image:')) next.imageLayers = replaceItem(current.imageLayers, source.imageLayers, id.slice(6), maxPosterImageLayers)
    else throw new Error('未知图层')
    const key = id as PosterLayerId
    const index = source.layerOrder.indexOf(key)
    if (index < 0) next.layerOrder = current.layerOrder.filter(layer => layer !== key)
    else if (!current.layerOrder.includes(key)) {
      const following = source.layerOrder.slice(index + 1).find(layer => current.layerOrder.includes(layer))
      next.layerOrder = [...current.layerOrder]
      next.layerOrder.splice(following ? next.layerOrder.indexOf(following) : next.layerOrder.length, 0, key)
    }
    if (id.startsWith('text:')) return next
  }
  const key = id as PosterMaskLayerId
  if (current.layerMasks?.[key] || source.layerMasks?.[key]) {
    next.layerMasks = { ...current.layerMasks }
    if (source.layerMasks?.[key]) next.layerMasks[key] = source.layerMasks[key]
    else delete next.layerMasks[key]
  }
  if (current.pixelLayers?.[key] || source.pixelLayers?.[key]) {
    next.pixelLayers = { ...current.pixelLayers }
    if (source.pixelLayers?.[key]) next.pixelLayers[key] = source.pixelLayers[key]
    else delete next.pixelLayers[key]
  }
  return next
}
