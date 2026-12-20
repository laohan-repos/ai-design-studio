import { contextBridge, ipcRenderer } from 'electron'
import type { McpWorkspaceChange } from '../src/types'
import type { ImageJobInput } from '../src/lib/image-jobs'
import type { PosterMaskLayerId, PosterOperation, PosterOutput, PosterTransformPreview, PosterTransformTarget } from '../src/lib/poster'
import type { PosterPixelInput, PosterPixelPaintInput, PosterRegionInput } from '../src/lib/poster-pixels'
import type { RetouchInput } from '../src/lib/retouch'
import type { EditorSelection, PhotoColorsView, PhotoCropRequest, PhotoEditRequest, PhotoMaskView, PhotoView } from '../src/lib/photo-edits'
import type { ArtworkGroupChangeInput } from '../src/lib/canvas-groups'

let flushEdits: (() => Promise<boolean>) | undefined
ipcRenderer.on('editor:flush', async () => {
  let ready = false
  try { ready = flushEdits ? await flushEdits() : true }
  finally { ipcRenderer.send('editor:flushed', ready) }
})

function posterBridge(prefix: '' | 'design:') {
  const eventChannel = prefix ? 'design:workspace-changed' : 'mcp:workspace-changed'
  return {
    getEditorHistory: (artworkId: string) => ipcRenderer.invoke(prefix + 'editor-history:get', artworkId),
    navigateEditorHistory: (artworkId: string, revision: number, cursor: number) => ipcRenderer.invoke(prefix + 'editor-history:navigate', artworkId, revision, cursor),
    openPoster: (id: string, versionId?: string) => ipcRenderer.invoke(prefix + 'poster:open', id, versionId),
    editPoster: (input: { artworkId: string; revision: number; operations: PosterOperation[] }) => ipcRenderer.invoke(prefix + 'poster:edit', input),
    undoPoster: (id: string, revision: number) => ipcRenderer.invoke(prefix + 'poster:undo', id, revision),
    previewPoster: (id: string, size?: PosterOutput['size'], transform?: PosterTransformPreview) => ipcRenderer.invoke(prefix + 'poster:preview', id, size, transform),
    getPosterTransformPlanes: (id: string, size: PosterOutput['size'], target: PosterTransformTarget) => ipcRenderer.invoke(prefix + 'poster:transform-planes', id, size, target),
    getPosterLayerMaskPreview: (id: string, layerId: PosterMaskLayerId, revision: number) => ipcRenderer.invoke(prefix + 'poster:layer-mask-preview', id, layerId, revision),
    inspectPosterLayerPixels: (input: PosterPixelInput) => ipcRenderer.invoke(prefix + 'poster:pixels-inspect', input),
    paintPosterLayerPixels: (input: PosterPixelPaintInput) => ipcRenderer.invoke(prefix + 'poster:pixels-paint', input),
    previewPosterLayerRegion: (input: PosterRegionInput) => ipcRenderer.invoke(prefix + 'poster:pixels-region-preview', input),
    savePosterLayerRegion: (draftId: string) => ipcRenderer.invoke(prefix + 'poster:pixels-region-save', draftId),
    getPosterSource: (id: string) => ipcRenderer.invoke(prefix + 'poster:source', id),
    exportPoster: (id: string, options: PosterOutput) => ipcRenderer.invoke(prefix + 'poster:export', id, options),
    onMcpWorkspaceChanged: (listener: (change: McpWorkspaceChange) => void) => {
      const forward = (_event: Electron.IpcRendererEvent, change: McpWorkspaceChange) => listener(change)
      ipcRenderer.on(eventChannel, forward)
      return () => { ipcRenderer.removeListener(eventChannel, forward) }
    },
  }
}

contextBridge.exposeInMainWorld('studio', {
  ...posterBridge(''),
  designEditor: posterBridge('design:'),
  listDesignCandidates: (id: string) => ipcRenderer.invoke('designs:candidates', id),
  previewDesignCandidate: (id: string, candidateId: string, revision: number) => ipcRenderer.invoke('designs:candidate-preview', id, candidateId, revision),
  resolveDesignCandidate: (input: unknown) => ipcRenderer.invoke('designs:candidate-resolve', input),
  listDesigns: (canvasId: string) => ipcRenderer.invoke('designs:list', canvasId),
  getDefaultPosterRevision: (id: string) => ipcRenderer.invoke('designs:default-revision', id),
  createDesign: (input: unknown) => ipcRenderer.invoke('designs:create', input),
  duplicateDesign: (input: unknown) => ipcRenderer.invoke('designs:copy', input),
  renameDesign: (id: string, name: string) => ipcRenderer.invoke('designs:rename', id, name),
  deleteDesign: (id: string, revision: number) => ipcRenderer.invoke('designs:delete', id, revision),
  getDesignThumbnail: (id: string, revision: number) => ipcRenderer.invoke('designs:thumbnail', id, revision),
  platform: process.platform,
  listModels: () => ipcRenderer.invoke('models:list'),
  saveModels: (models: unknown) => ipcRenderer.invoke('models:save', models),
  testModel: (model: unknown) => ipcRenderer.invoke('model:test', model),
  listCanvases: () => ipcRenderer.invoke('canvases:list'),
  createCanvas: (id: string, name: string) => ipcRenderer.invoke('canvases:create', id, name),
  renameCanvas: (id: string, name: string) => ipcRenderer.invoke('canvases:rename', id, name),
  listArtworks: (canvasId: string) => ipcRenderer.invoke('artworks:list', canvasId),
  listArtworkGroups: (canvasId: string) => ipcRenderer.invoke('canvas-groups:list', canvasId),
  changeArtworkGroups: (input: ArtworkGroupChangeInput) => ipcRenderer.invoke('canvas-groups:change', input),
  saveArtworks: (artworks: unknown) => ipcRenderer.invoke('artworks:save', artworks),
  moveArtwork: (id: string, x: number, y: number) => ipcRenderer.invoke('artworks:move', id, x, y),
  moveArtworks: (updates: unknown, canvasId: string) => ipcRenderer.invoke('artworks:move-many', updates, canvasId),
  moveCanvasItems: (canvasId: string, updates: unknown) => ipcRenderer.invoke('canvas:move-items', canvasId, updates),
  deleteArtwork: (id: string, poster: import('../src/lib/design').PosterDeletionChoice) => ipcRenderer.invoke('artworks:delete', id, poster),
  listArtworkVersions: (artworkId: string) => ipcRenderer.invoke('artwork-versions:list', artworkId),
  saveArtworkVersion: (version: unknown) => ipcRenderer.invoke('artwork-versions:save', version),
  applyArtworkVersion: (artworkId: string, versionId: string) => ipcRenderer.invoke('artwork-versions:apply', artworkId, versionId),
  retouchPortrait: (input: RetouchInput) => ipcRenderer.invoke('portrait:retouch', input),
  updateEditorContext: (context: EditorSelection) => ipcRenderer.send('photo:editor-context', context),
  inspectPhoto: (input: PhotoView) => ipcRenderer.invoke('photo:inspect', input),
  inspectPhotoColors: (input: PhotoColorsView) => ipcRenderer.invoke('photo:inspect-colors', input),
  suggestPhotoCrops: (input: PhotoCropRequest) => ipcRenderer.invoke('photo:suggest-crops', input),
  getPhotoEditRecipe: (input: { artworkId: string; versionId: string }) => ipcRenderer.invoke('photo:edit-recipe', input),
  previewPhotoMask: (input: PhotoMaskView) => ipcRenderer.invoke('photo:preview-mask', input),
  previewPhotoEdit: (input: PhotoEditRequest) => ipcRenderer.invoke('photo:preview-edit', input),
  saveCurrentEdit: (input: unknown) => ipcRenderer.invoke('photo:save-current', input),
  onFlushEdits: (flush: () => Promise<boolean>) => {
    flushEdits = flush
    return () => { if (flushEdits === flush) flushEdits = undefined }
  },
  savePhotoEdit: (draftId: string) => ipcRenderer.invoke('photo:save-edit', draftId),
  submitImageJob: (input: ImageJobInput) => ipcRenderer.invoke('jobs:submit', input),
  listImageJobs: () => ipcRenderer.invoke('jobs:list'),
  setImageQueuePaused: (paused: boolean) => ipcRenderer.invoke('jobs:set-paused', paused),
  previewImageJob: (id: string) => ipcRenderer.invoke('jobs:preview', id),
  applyImageJob: (id: string) => ipcRenderer.invoke('jobs:apply', id),
  cancelImageJob: (id: string, attempt: number) => ipcRenderer.invoke('jobs:cancel', id, attempt),
  retryImageJob: (id: string, attempt: number, confirmCharge?: boolean) => ipcRenderer.invoke('jobs:retry', id, attempt, confirmCharge),
  onImageJobsChanged: (callback: () => void) => {
    const forward = () => callback()
    ipcRenderer.on('jobs:changed', forward)
    return () => { ipcRenderer.removeListener('jobs:changed', forward) }
  },
  getMcpStatus: () => ipcRenderer.invoke('mcp:status'),
  setMcpEnabled: (enabled: boolean) => ipcRenderer.invoke('mcp:set-enabled', enabled),
  copyMcpConnection: (format: 'codex' | 'token') => ipcRenderer.invoke('mcp:copy-connection', format),
  saveImage: (dataUrl: string, name: string) => ipcRenderer.invoke('image:save', dataUrl, name)
})
