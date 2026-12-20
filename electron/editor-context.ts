import { createHash } from 'node:crypto'
import { layerKey } from '../src/lib/design-changes'
import type { EditorSelection } from '../src/lib/photo-edits'
import type { StoredPoster, StudioDatabase } from './database'

function layerInfo(poster: StoredPoster, id: string) {
  const { content } = poster
  if (id === 'subject') return { id, type: 'subject', name: '主体', artworkId: poster.sourceArtworkId ?? poster.artworkId, versionId: poster.sourceVersionId }
  if (id === 'shadow') return { id, type: 'shadow', name: '阴影' }
  if (id === 'background') {
    const bg = content.background
    return { id, type: 'background', name: '背景', ...(bg.type === 'image' ? { artworkId: bg.artworkId, versionId: bg.versionId } : {}) }
  }
  const text = content.textLayers.find(layer => 'text:' + layer.id === id)
  if (text) return { id, type: 'text', name: text.text, text: text.text }
  const image = content.imageLayers.find(layer => 'image:' + layer.id === id)
  if (image) return { id, type: 'image', name: image.name, artworkId: image.artworkId, versionId: image.versionId }
}

// Selection coordinates belong to the layer's source, before its canvas
// transform. Editing an unrelated layer must not invalidate this reference.
export function layerContext(state: EditorSelection, poster?: StoredPoster, photoVersion?: string) {
  const layer = state.activeLayerId && poster ? layerInfo(poster, state.activeLayerId) : undefined
  const source = layer && 'artworkId' in layer ? layer : !state.activeLayerId && state.editingArtworkId && photoVersion
    ? { id: 'photo', artworkId: state.editingArtworkId, versionId: photoVersion } : undefined
  let selection = null
  if (source?.artworkId && source.versionId && state.selection) {
    const geometry = { layerId: source.id, artworkId: source.artworkId, versionId: source.versionId,
      coordinateSpace: 'normalized_source', mask: state.selection }
    const key = poster && layer ? layerKey(poster.content, layer.id) : undefined
    const selectionId = createHash('sha256').update(JSON.stringify([state.editingDesignId, state.editingArtworkId, geometry, key])).digest('hex')
    selection = { ...geometry, selectionId }
  }
  return { activeTool: state.activeTool, activeLayerId: layer?.id, activeLayer: layer, selection }
}

export function describeEditorContext(database: StudioDatabase, selection?: EditorSelection) {
  const canvas = selection?.canvasId && database.listCanvases(false).find(item => item.id === selection.canvasId)
  if (!canvas) return { canvas: null, selectedArtworks: [], selectedDesigns: [], target: null, designTarget: null }
  const ids = [...new Set(selection.editingDesignId ? [] : selection.selectedArtworkIds)]
  const designIds = selection.editingDesignId ? [selection.editingDesignId] : [...new Set(selection.selectedDesignIds)]
  const selectedDesigns = database.designs.selected(canvas.id, designIds)
  const selectedArtworks = ids.flatMap(id => {
    const artwork = database.getArtworkReference(id)
    return artwork?.canvasId === canvas.id ? [artwork] : []
  })
  const editing = !selection.editingDesignId && selection.editingArtworkId && database.getArtworkReference(selection.editingArtworkId)
  // A mixed, ambiguous or stale selection must never resolve to the source
  // photo (or to a different document) just because only one photo remains.
  const only = !designIds.length && !ids.length && !canvas.designCount && canvas.artworkCount === 1
    && database.listArtworkMetadata(canvas.id, 1, 0)[0]
  const fallback = only ? database.getArtworkReference(only.id) : undefined
  const viewed = editing && editing.canvasId === canvas.id ? editing : undefined
  const target = viewed || (!designIds.length && ids.length === 1 ? selectedArtworks[0] : fallback)
  const design = !viewed && !ids.length && designIds.length === 1 ? selectedDesigns[0] : undefined
  const viewedVersion = viewed && selection.viewedVersionId
    && database.listArtworkVersionMetadata(viewed.artworkId).find(version => version.id === selection.viewedVersionId)
  const photoVersion = viewedVersion ? viewedVersion.id : viewed ? viewed.currentVersionId : undefined
  const designState = design && selection.editingDesignId ? selection : undefined
  const staleView = designState?.editorRevision !== undefined && design && designState.editorRevision !== design.revision
    && overlapsView(database, design.designId, designState)
  return {
    contextVersion: selection.contextVersion,
    canvas: { id: canvas.id, name: canvas.name, artworkCount: canvas.artworkCount, designCount: canvas.designCount },
    selectedArtworks,
    selectedDesigns,
    editingDesignId: design ? selection.editingDesignId : undefined,
    designTarget: design ? { ...design, reason: selection.editingDesignId ? 'editing' : 'selected',
      busy: Boolean(selection.editingDesignId && selection.designBusy),
      manualTakeover: Boolean(designState?.manualTakeover), pendingLayerId: designState?.pendingLayerId,
      exclusive: Boolean(designState?.designExclusive || designState?.manualTakeover),
      ...(designState && !staleView ? layerContext(designState, database.designs.getPoster(design.designId))
        : { activeLayerId: undefined, activeLayer: undefined, activeTool: undefined, selection: null }) } : null,
    target: target ? { ...target, versionId: viewedVersion ? viewedVersion.id : target.currentVersionId,
      ...(viewed ? layerContext(selection, selection.activeLayerId ? database.getPoster(viewed.artworkId) : undefined, photoVersion) : {}),
      reason: viewed ? 'editing' : selectedArtworks.length === 1 ? 'selected' : 'only_artwork' } : null
  }
}

function overlapsView(database: StudioDatabase, id: string, view: EditorSelection) {
  const changes = database.designs.changesSince(id, view.editorRevision!)
  return changes.includes('*') || (view.activeLayerId && changes.includes(view.activeLayerId))
}
