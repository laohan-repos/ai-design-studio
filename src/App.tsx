import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ArrowDownToLine, Brush, CopyPlus, Download, Ellipsis, FolderInput, FolderPlus, Grid2x2, Layers3, LoaderCircle, PanelLeft, Pencil, Plus, Sparkles, Trash2, X } from 'lucide-react'
import { WorkspaceSidebar } from '@/components/WorkspaceSidebar'
import { DeletePictureSheet, GenerateSheet, NameSheet, ShortcutSheet, type GenerationOptions } from '@/components/CanvasDialogs'
import { artworkThumbnail, artworkUrl } from '@/lib/artwork-url'
import { Button } from '@/components/ui/button'
import { ModelDialog } from '@/components/ModelDialog'
import { McpDialog } from '@/components/McpDialog'
import { ImageJobButton, ImageJobsProvider, useImageJobSubmission } from '@/components/ImageJobs'
import { ImageEditor, type PhotoContext } from '@/components/ImageEditor'
import { DesignEditor } from '@/components/DesignEditor'
import { DesignLibrary, DesignSheet } from '@/components/DesignLibrary'
import type { DesignSummary } from '@/lib/design'
import { InfiniteCanvas, type CanvasDesign, type CanvasImage, type CanvasItem } from '@/components/InfiniteCanvas'
import { CanvasArtworkGroups } from '@/components/CanvasArtworkGroups'
import { ArtworkGroupDialog, type GroupDialog } from '@/components/ArtworkGroupDialog'
import type { GeneratedArtwork, InfiniteCanvasRecord, ModelConfig } from '@/types'
import type { ArtworkGroup, ArtworkGroupChangeInput } from '@/lib/canvas-groups'

type ArtworkMove = Pick<CanvasImage, 'id' | 'x' | 'y'>

function designCard(design: DesignSummary): CanvasDesign {
  return { ...design, id: design.designId, kind: 'design' }
}

function isDesign(item: CanvasItem): item is CanvasDesign { return item.kind === 'design' }
function isImage(item: CanvasItem): item is CanvasImage { return !isDesign(item) }

const emptyCanvas: CanvasItem[] = []

async function loadCanvas(id: string) {
  const [images, designs, grouping] = await Promise.all([
    window.studio.listArtworks(id), window.studio.listDesigns(id), window.studio.listArtworkGroups(id)
  ])
  return { cards: [...images, ...designs.map(designCard)], groups: grouping.groups }
}

function withPositions(items: CanvasItem[], updates: ArtworkMove[]) {
  if (!updates.length) return items
  const positions = new Map(updates.map(update => [update.id, update]))
  return items.map(item => {
    const position = positions.get(item.id)
    return position ? { ...item, x: position.x, y: position.y } : item
  })
}

function mergeArtworks(loaded: CanvasItem[], additions: CanvasImage[]) {
  const loadedIds = new Set(loaded.map(item => item.id))
  return [...additions.filter(item => !loadedIds.has(item.id)), ...loaded]
}

export default function App() {
  const [models, setModels] = useState<ModelConfig[]>([])
  const [canvases, setCanvases] = useState<InfiniteCanvasRecord[]>([])
  const [activeCanvasId, setActiveCanvasId] = useState('')
  const activeCanvasIdRef = useRef('')
  const canvasRequest = useRef(0)
  const workspaceRevision = useRef(0)
  const [pendingMoves, setPendingMoves] = useState<Array<{ canvasId: string; updates: ArtworkMove[] }>>([])
  const [selectedIds, setSelectedIds] = useState<string[]>([])
  const [configOpen, setConfigOpen] = useState(false)
  const [sidebarOpen, setSidebarOpen] = useState(false)
  const [mcpOpen, setMcpOpen] = useState(false)
  const [editing, setEditing] = useState<CanvasImage>()
  const [library, setLibrary] = useState<{ canvasId: string; sourceId?: string; design?: DesignSummary; fromCanvas?: boolean }>()
  const [designAction, setDesignAction] = useState<{ type: 'duplicate' | 'rename' | 'delete'; design: DesignSummary }>()
  const [newCards, setNewCards] = useState<string[]>([])
  const [viewedVersion, setViewedVersion] = useState<PhotoContext>()
  const [loadingCanvas, setLoadingCanvas] = useState(true)
  const [creating, setCreating] = useState(false)
  const [createDialogOpen, setCreateDialogOpen] = useState(false)
  const [canvasName, setCanvasName] = useState('')
  const [contextMenu, setContextMenu] = useState<{ canvasId: string; x: number; y: number; artwork?: CanvasImage }>()
  const [renamingCanvasId, setRenamingCanvasId] = useState<string>()
  const [renameValue, setRenameValue] = useState('')
  const [imageCanvasId, setImageCanvasId] = useState<string>()
  const [collapsed, setCollapsed] = useState(false)
  const [showGrid, setShowGrid] = useState(true)
  const [shortcuts, setShortcuts] = useState(false)
  const [sheetError, setSheetError] = useState('')
  const [importing, setImporting] = useState(false)
  const search = useRef<HTMLInputElement>(null)
  const { submit: submitGeneration, submitting: submittingGeneration } = useImageJobSubmission()
  const [uploadCanvasId, setUploadCanvasId] = useState<string>()
  const [deletingArtwork, setDeletingArtwork] = useState<CanvasImage>()
  const [deleting, setDeleting] = useState(false)
  const [expandedCanvasIds, setExpandedCanvasIds] = useState<string[]>([])
  const [canvasItems, setCanvasItems] = useState<Record<string, CanvasItem[]>>({})
  const [canvasGroups, setCanvasGroups] = useState<Record<string, ArtworkGroup[]>>({})
  const [groupDialog, setGroupDialog] = useState<GroupDialog>()
  const [focusArtworks, setFocusArtworks] = useState<{ ids: string[]; fit?: boolean }>()
  const [toast, setToast] = useState<string>()
  const fileInput = useRef<HTMLInputElement>(null)
  const activeCanvas = canvases.find(canvas => canvas.id === activeCanvasId)
  const gallery = canvasItems[activeCanvasId] ?? emptyCanvas
  const designs = useMemo(() => gallery.filter(isDesign), [gallery])
  const images = useMemo(() => gallery.filter(isImage), [gallery])
  // Keep pending moves separate from committed positions so a failed save only drops its own drag.
  const savingMoves = pendingMoves.filter(batch => batch.canvasId === activeCanvasId)
  const visibleItems = withPositions(gallery, savingMoves.flatMap(batch => batch.updates))
  const selected = selectedIds.length === 1 ? images.find(item => item.id === selectedIds[0]) : undefined
  const selectedDesign = selectedIds.length === 1 ? designs.find(item => item.id === selectedIds[0]) : undefined
  const textModels = models.filter(model => model.taskType === 'text-to-image')

  useLayoutEffect(() => {
    // The design editor reports its own busy state and active layer.
    if (library?.design) return
    const designIds = new Set(designs.map(item => item.designId))
    window.studio.updateEditorContext({ canvasId: editing?.canvasId || activeCanvasId || undefined,
      selectedArtworkIds: selectedIds.filter(id => !designIds.has(id)).slice(0, 512),
      selectedDesignIds: selectedIds.filter(id => designIds.has(id)).slice(0, 512),
      editingArtworkId: editing?.id,
      ...(editing && viewedVersion?.artworkId === editing.id ? { viewedVersionId: viewedVersion.versionId,
        activeLayerId: viewedVersion.activeLayerId, activeTool: viewedVersion.activeTool, selection: viewedVersion.selection } : {}) })
  }, [activeCanvasId, editing, selectedIds, designs, viewedVersion, library?.design])

  const readWorkspace = useCallback(async function readLatest<T>(read: () => Promise<T>): Promise<T> {
    const revision = workspaceRevision.current
    const data = await read()
    return revision === workspaceRevision.current ? data : readLatest(read)
  }, [])

  const openCanvas = useCallback(async (id: string) => {
    if (id === activeCanvasIdRef.current) return
    const request = ++canvasRequest.current
    activeCanvasIdRef.current = id
    setActiveCanvasId(id)
    setSelectedIds([])
    setNewCards([])
    setFocusArtworks(undefined)
    if (!id) { setLoadingCanvas(false); return }
    setLoadingCanvas(true)
    try {
      const { cards, groups } = await readWorkspace(() => loadCanvas(id))
      if (request !== canvasRequest.current) return
      setCanvasItems(items => ({ ...items, [id]: cards }))
      setCanvasGroups(current => ({ ...current, [id]: groups }))
    } catch (error) {
      if (request === canvasRequest.current) setToast(error instanceof Error ? error.message : '画布加载失败')
    } finally {
      if (request === canvasRequest.current) setLoadingCanvas(false)
    }
  }, [readWorkspace])

  const showGeneratedArtwork = useCallback(({ artwork, artworkCount }: GeneratedArtwork) => {
    const { canvasId } = artwork
    setCanvases(items => items.map(canvas => {
      if (canvas.id !== canvasId) return canvas
      return { ...canvas, artworkCount, coverSrc: canvas.coverSrc || artworkThumbnail(artwork.src, 96), updatedAt: Math.max(canvas.updatedAt, artwork.createdAt) }
    }))
    setCanvasItems(items => ({ ...items, [canvasId]: mergeArtworks(items[canvasId] || [], [artwork]) }))
  }, [])

  useEffect(() => {
    let closed = false
    const unsubscribe = window.studio.onMcpWorkspaceChanged(change => {
      if (change.type === 'poster_updated' || change.type === 'artwork_versions_changed' || change.type === 'editor_history_changed') return
      workspaceRevision.current++
      if (change.type === 'design_changed') {
        const { design, designCount, created } = change
        const { canvasId, designId, updatedAt } = design
        setCanvases(items => items.map(canvas => canvas.id === canvasId
          ? { ...canvas, designCount, updatedAt: Math.max(updatedAt, canvas.updatedAt) } : canvas))
        setCanvasItems(current => {
          if (!current[canvasId] && activeCanvasIdRef.current !== canvasId) return current
          const cards = current[canvasId] ?? []
          const index = cards.findIndex(item => item.id === designId)
          const previous = cards[index]
          if (previous && (!isDesign(previous) || previous.revision > design.revision)) return current
          const next = cards.slice()
          next[index < 0 ? cards.length : index] = designCard(design)
          return { ...current, [canvasId]: next }
        })
        if (created && activeCanvasIdRef.current === canvasId) {
          setNewCards(ids => ids.includes(designId) ? ids : [...ids, designId])
        }
      } else if (change.type === 'design_deleted') {
        const { canvasId, designId, designCount } = change
        setCanvases(items => items.map(canvas => canvas.id === canvasId ? { ...canvas, designCount } : canvas))
        setCanvasItems(items => items[canvasId]
          ? { ...items, [canvasId]: items[canvasId].filter(item => item.id !== designId) } : items)
        setSelectedIds(ids => ids.filter(id => id !== designId))
        setNewCards(ids => ids.filter(id => id !== designId))
        setLibrary(current => current?.design?.designId === designId ? undefined : current)
        setDesignAction(current => current?.design.designId === designId ? undefined : current)
      } else if (change.type === 'canvas_created') {
        setCanvases(items => items.some(canvas => canvas.id === change.canvas.id) ? items : [change.canvas, ...items])
        if (!activeCanvasIdRef.current) void openCanvas(change.canvas.id)
      } else if (change.type === 'canvas_renamed') {
        const { canvasId, name, updatedAt } = change
        setCanvases(items => items.map(canvas => canvas.id === canvasId ? { ...canvas, name, updatedAt } : canvas))
      } else if (change.type === 'canvas_deleted') {
        const { canvasId, nextCanvasId } = change
        setCanvases(items => items.filter(canvas => canvas.id !== canvasId))
        setExpandedCanvasIds(items => items.filter(id => id !== canvasId))
        setCanvasItems(items => Object.fromEntries(Object.entries(items).filter(([id]) => id !== canvasId)))
        setCanvasGroups(groups => Object.fromEntries(Object.entries(groups).filter(([id]) => id !== canvasId)))
        setGroupDialog(dialog => dialog?.canvasId === canvasId ? undefined : dialog)
        setContextMenu(menu => menu?.canvasId === canvasId ? undefined : menu)
        setRenamingCanvasId(id => id === canvasId ? undefined : id)
        setImageCanvasId(id => id === canvasId ? undefined : id)
        setEditing(item => item?.canvasId === canvasId ? undefined : item)
        setLibrary(current => current?.canvasId === canvasId ? undefined : current)
        setDesignAction(current => current?.design.canvasId === canvasId ? undefined : current)
        setDeletingArtwork(item => item?.canvasId === canvasId ? undefined : item)
        if (activeCanvasIdRef.current === canvasId) void openCanvas(nextCanvasId ?? '')
      } else if (change.type === 'canvas_groups_changed') {
        const { canvasId, groups, assignment } = change.result
        setCanvasGroups(current => ({ ...current, [canvasId]: groups }))
        if (assignment) {
          const ids = new Set([...assignment.artworkIds, ...(assignment.designIds ?? [])])
          const update = (item: CanvasItem) => ids.has(item.id) ? { ...item, groupId: assignment.groupId } : item
          setCanvasItems(items => items[canvasId] ? { ...items, [canvasId]: items[canvasId].map(update) } : items)
        }
      } else if (change.type === 'artwork_created') {
        showGeneratedArtwork(change.result)
      } else if (change.type === 'artwork_moved') {
        const { artworkId, canvasId, x, y, updatedAt } = change
        const move = (item: CanvasItem) => item.id === artworkId ? { ...item, x, y } : item
        setCanvasItems(items => items[canvasId] ? { ...items, [canvasId]: items[canvasId].map(move) } : items)
        setCanvases(items => items.map(canvas => canvas.id === canvasId ? { ...canvas, updatedAt } : canvas))
      } else if (change.type === 'artwork_deleted') {
        const { artworkId, canvasId, artworkCount, updatedAt, coverSrc } = change
        const remaining = (items: CanvasItem[]) => items.filter(item => item.id !== artworkId)
        setCanvasItems(items => items[canvasId] ? { ...items, [canvasId]: remaining(items[canvasId]) } : items)
        setSelectedIds(ids => ids.filter(id => id !== artworkId))
        setCanvases(items => items.map(canvas => canvas.id === canvasId ? { ...canvas, artworkCount, updatedAt, coverSrc } : canvas))
        setContextMenu(menu => menu?.artwork?.id === artworkId ? undefined : menu)
        setEditing(item => item?.id === artworkId ? undefined : item)
        setDeletingArtwork(item => item?.id === artworkId ? undefined : item)
      } else if (change.type === 'artwork_version_applied') {
        const { canvasId, version, isCover, updatedAt } = change.result
        const refresh = (item: CanvasImage) => item.id === version.artworkId ? { ...item, src: artworkThumbnail(version.src, 384), prompt: version.prompt } : item
        setCanvasItems(items => items[canvasId]
          ? { ...items, [canvasId]: items[canvasId].map(item => isImage(item) ? refresh(item) : item) } : items)
        setCanvases(items => items.map(canvas => canvas.id === canvasId ? { ...canvas, updatedAt, coverSrc: isCover ? artworkThumbnail(version.src, 96) : canvas.coverSrc } : canvas))
        setEditing(item => item && refresh(item))
        if (!change.viaEdit && !change.viaHistory) setToast(`已切换到 V${version.versionNumber}`)
      }
    })
    readWorkspace(() => Promise.all([window.studio.listModels(), window.studio.listCanvases()])).then(async ([savedModels, savedCanvases]) => {
      if (closed) return
      setModels(savedModels)
      setCanvases(items => {
        const existing = new Set(items.map(canvas => canvas.id))
        return [...items, ...savedCanvases.filter(canvas => !existing.has(canvas.id))]
      })
      if (!activeCanvasIdRef.current && savedCanvases[0]) await openCanvas(savedCanvases[0].id)
      else if (!activeCanvasIdRef.current) setLoadingCanvas(false)
    }).catch(error => {
      if (closed) return
      setToast(error instanceof Error ? error.message : '读取本地数据库失败')
      if (!activeCanvasIdRef.current) setLoadingCanvas(false)
    })
    return () => { closed = true; unsubscribe() }
  }, [openCanvas, readWorkspace, showGeneratedArtwork])

  useEffect(() => {
    if (!toast) return
    const timer = setTimeout(() => setToast(undefined), 2600)
    return () => clearTimeout(timer)
  }, [toast])

  const toggleCanvas = async (id: string) => {
    if (expandedCanvasIds.includes(id)) { setExpandedCanvasIds(items => items.filter(item => item !== id)); return }
    setExpandedCanvasIds(items => [...items, id])
    if (canvasGroups[id] && canvasItems[id]) return
    try {
      const { cards, groups } = await readWorkspace(() => loadCanvas(id))
      setCanvasItems(items => ({ ...items, [id]: cards }))
      setCanvasGroups(current => ({ ...current, [id]: groups }))
    } catch (error) { setToast(error instanceof Error ? error.message : '图片列表加载失败') }
  }

  const openArtwork = async (canvasId: string, artworkId: string) => {
    if (canvasId !== activeCanvasIdRef.current) await openCanvas(canvasId)
    if (canvasId !== activeCanvasIdRef.current) return
    setSelectedIds([artworkId])
    setFocusArtworks({ ids: [artworkId] })
    setSidebarOpen(false)
  }

  const focusGroup = async (canvasId: string, ids: string[]) => {
    if (canvasId !== activeCanvasIdRef.current) await openCanvas(canvasId)
    if (canvasId !== activeCanvasIdRef.current) return
    setSelectedIds(ids)
    setFocusArtworks({ ids, fit: true })
    setSidebarOpen(false)
  }

  const changeGroups = async (input: ArtworkGroupChangeInput) => {
    try { await window.studio.changeArtworkGroups(input) }
    catch (error) {
      setToast(error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '') : '分组操作失败')
    }
  }

  const assignSelection = () => {
    if (!activeCanvasId || !selectedIds.length) return
    const selection = new Set(selectedIds)
    const chosen = gallery.filter(item => selection.has(item.id))
    if (!chosen.length) return
    const groupId = chosen[0].groupId ?? null
    setGroupDialog({ type: 'assign', canvasId: activeCanvasId, artworkIds: chosen.filter(isImage).map(item => item.id),
      designIds: chosen.filter(isDesign).map(item => item.id),
      groupId: chosen.every(item => (item.groupId ?? null) === groupId) ? groupId : null })
  }

  const showCreateDialog = () => {
    setSheetError('')
    const names = new Set(canvases.map(canvas => canvas.name))
    let number = 1
    let name = '画布'
    while (names.has(name)) name = `画布 ${++number}`
    setCanvasName(name)
    setCreateDialogOpen(true)
  }

  const createCanvas = async () => {
    const name = canvasName.trim()
    if (!name) return
    setCreating(true)
    try {
      const canvas = await window.studio.createCanvas(crypto.randomUUID(), name)
      setCanvases(items => [canvas, ...items])
      canvasRequest.current++
      activeCanvasIdRef.current = canvas.id
      setActiveCanvasId(canvas.id)
      setNewCards([])
      setFocusArtworks(undefined)
      setLoadingCanvas(false)
      setSelectedIds([])
      setSidebarOpen(false)
      setCreateDialogOpen(false)
      setCanvasName('')
      setToast('已新建画布')
    } catch (error) { setSheetError(error instanceof Error ? error.message : '新建画布失败') }
    finally { setCreating(false) }
  }

  const showRenameDialog = (canvasId: string) => {
    const canvas = canvases.find(item => item.id === canvasId)
    if (!canvas) return
    setContextMenu(undefined)
    setSheetError('')
    setRenameValue(canvas.name)
    setRenamingCanvasId(canvasId)
  }

  const showCanvasActions = (canvasId: string, x: number, y: number, artwork?: CanvasImage) => {
    setContextMenu({ canvasId, x: Math.max(8, Math.min(x, window.innerWidth - 214)),
      y: Math.max(8, Math.min(y, window.innerHeight - (artwork ? 266 : 220))), artwork })
  }

  useEffect(() => {
    const desktop = window.matchMedia('(min-width: 768px)')
    const closeDrawer = () => setSidebarOpen(false)
    desktop.addEventListener('change', closeDrawer)
    return () => desktop.removeEventListener('change', closeDrawer)
  }, [])

  useEffect(() => {
    if (!sidebarOpen && !contextMenu) return
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      if (contextMenu) setContextMenu(undefined)
      else setSidebarOpen(false)
    }
    window.addEventListener('keydown', closeOnEscape)
    return () => window.removeEventListener('keydown', closeOnEscape)
  }, [sidebarOpen, contextMenu])

  const renameCanvas = async () => {
    const name = renameValue.trim()
    if (!name || !renamingCanvasId) return
    setCreating(true)
    try {
      const updatedAt = await window.studio.renameCanvas(renamingCanvasId, name)
      setCanvases(items => items.map(canvas => canvas.id === renamingCanvasId ? { ...canvas, name, updatedAt } : canvas))
      setRenamingCanvasId(undefined)
      setToast('画布名称已修改')
    } catch (error) { setSheetError(error instanceof Error ? error.message : '修改名称失败') }
    finally { setCreating(false) }
  }

  const showImageDialog = (canvasId: string) => {
    setContextMenu(undefined)
    setImageCanvasId(canvasId)
    setSheetError('')
  }

  const generateImage = async (settings: GenerationOptions) => {
    const canvasId = imageCanvasId
    if (!canvasId || submittingGeneration) return
    setSheetError('')
    try {
      await submitGeneration({ kind: 'generate', canvasId, ...settings })
      setImageCanvasId(undefined)
      setToast('生图已加入后台任务，完成后会添加到画布')
    } catch (error) { setSheetError(error instanceof Error ? error.message : '提交失败，请检查模型配置') }
  }

  const importFiles = async (files: File[], target = activeCanvasId, point?: { x: number; y: number }) => {
    if (!target || importing || !files.length) return
    if (files.some(file => !file.type.startsWith('image/'))) { setToast('请选择图片文件'); return }
    if (files.some(file => file.size > 20 * 1024 * 1024)) { setToast('每张图片不能超过 20 MB'); return }
    setImporting(true)
    const count = canvases.find(canvas => canvas.id === target)?.artworkCount ?? 0
    const columns = Math.ceil(Math.sqrt(files.length))
    const ids: string[] = []
    try {
      // Read bounded batches so a large drop never holds the entire set as base64.
      while (ids.length < files.length) {
        const batch: CanvasImage[] = []
        let bytes = 0
        while (ids.length + batch.length < files.length) {
          const index = ids.length + batch.length
          const file = files[index]
          if (batch.length && bytes + file.size > 20 * 1024 * 1024) break
          const src = await new Promise<string>((resolve, reject) => {
            const reader = new FileReader()
            reader.onerror = () => reject(new Error('无法读取' + file.name))
            reader.onload = () => resolve(reader.result as string)
            reader.readAsDataURL(file)
          })
          batch.push({
            id: crypto.randomUUID(), canvasId: target, src, prompt: file.name, createdAt: Date.now() + index,
            x: (point ? point.x - 160 : count * 36) + index % columns * 352,
            y: (point ? point.y - 160 : count * 36) + Math.floor(index / columns) * 410, width: 320
          })
          bytes += file.size
        }
        await window.studio.saveArtworks(batch)
        workspaceRevision.current++
        for (const item of batch) {
          ids.push(item.id)
          item.src = artworkUrl(item.id, 'original-' + item.id)
        }
        setCanvases(items => items.map(canvas => canvas.id === target ? { ...canvas,
          artworkCount: canvas.artworkCount + batch.length, coverSrc: canvas.coverSrc || artworkThumbnail(batch[0].src, 96),
          updatedAt: Date.now() } : canvas))
        const additions = [...batch].reverse()
        setCanvasItems(items => ({ ...items, [target]: mergeArtworks(items[target] || [], additions) }))
      }
      if (activeCanvasIdRef.current === activeCanvasId && target !== activeCanvasId) await openCanvas(target)
      if (activeCanvasIdRef.current === target) {
        setSelectedIds(ids)
        if (!point || ids.length > 1) setFocusArtworks({ ids, fit: true })
        setSidebarOpen(false)
      }
      setToast(`已导入 ${ids.length} 张图片`)
    } catch (error) {
      const reason = error instanceof Error ? error.message : '图片导入失败'
      setToast(ids.length ? `已导入 ${ids.length} 张，${reason}` : reason)
    } finally { setImporting(false) }
  }

  const requestUpload = (canvasId: string) => {
    setContextMenu(undefined)
    setUploadCanvasId(canvasId)
    fileInput.current?.click()
  }

  const deleteArtwork = async (poster: import('@/lib/design').PosterDeletionChoice) => {
    if (!deletingArtwork) return
    setDeleting(true)
    try {
      await window.studio.deleteArtwork(deletingArtwork.id, poster)
      setToast(poster.keep && poster.revision ? '图片已删除，原海报已保留在「设计稿」中' : '图片已删除')
    } catch (error) { setSheetError(error instanceof Error ? error.message : '删除图片失败') }
    finally { setDeleting(false) }
  }

  const saveModels = async (items: ModelConfig[]) => {
    await window.studio.saveModels(items)
    setModels(items)
    setConfigOpen(false)
    setToast('模型配置已保存')
  }
  const saveDirect = async (src: string) => {
    try {
      const path = await window.studio.saveImage(src, `ai-design-${Date.now()}.png`)
      if (path) setToast(`已保存到 ${path}`)
    } catch (error) { setToast(error instanceof Error ? error.message : '保存图片失败') }
  }
  const commitMoves = async (updates: ArtworkMove[]) => {
    const canvasId = activeCanvasId
    const batch = { canvasId, updates }
    setPendingMoves(batches => [...batches, batch])
    try {
      const designIds = new Set(designs.map(item => item.id))
      const { updatedAt } = await window.studio.moveCanvasItems(canvasId,
        updates.map(move => ({ ...move, kind: designIds.has(move.id) ? 'design' : 'artwork' })))
      workspaceRevision.current++
      setCanvasItems(items => items[canvasId] ? { ...items, [canvasId]: withPositions(items[canvasId], updates) } : items)
      setCanvases(items => items.map(canvas => canvas.id === canvasId ? { ...canvas, updatedAt: Math.max(updatedAt, canvas.updatedAt) } : canvas))
    } catch {
      setToast('画布位置自动保存失败，本次移动已撤销')
    } finally {
      setPendingMoves(batches => batches.filter(item => item !== batch))
    }
  }

  const toggleSidebar = () => {
    if (window.matchMedia('(min-width: 768px)').matches) setCollapsed(value => !value)
    else setSidebarOpen(value => !value)
  }
  const newGroup = (canvasId: string) => {
    setContextMenu(undefined)
    setGroupDialog({ type: 'create', canvasId })
  }
  const confirmDelete = (item: CanvasItem) => {
    setContextMenu(undefined)
    if (isDesign(item)) { setDesignAction({ type: 'delete', design: item }); return }
    setSheetError('')
    setDeletingArtwork(item)
  }
  const openDesign = (design: DesignSummary) => {
    if (design.canvasId !== activeCanvasIdRef.current) return
    setDesignAction(undefined)
    setLibrary(current => current ? { ...current, design } : { canvasId: design.canvasId, design, fromCanvas: true })
    if (library && !library.fromCanvas) return
    setNewCards(ids => ids.filter(id => id !== design.designId))
    if (!gallery.some(item => item.id === design.designId) || designAction?.type === 'duplicate') {
      setFocusArtworks({ ids: [design.designId] })
    }
    setSelectedIds([design.designId])
  }
  const editCard = (item: CanvasItem) => {
    if (isDesign(item)) openDesign(item)
    else setEditing(item)
  }
  const modal = Boolean(editing || library || designAction || mcpOpen || configOpen || groupDialog || createDialogOpen || renamingCanvasId || imageCanvasId || deletingArtwork || shortcuts)
  useEffect(() => {
    if (modal) return
    const handleCommand = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || (!event.metaKey && !event.ctrlKey) || event.altKey || event.shiftKey) return
      const key = event.key.toLowerCase()
      if (!['n', 'f', 'o', ','].includes(key)) return
      event.preventDefault()
      setContextMenu(undefined)
      if (key === 'f') {
        setCollapsed(false)
        setSidebarOpen(!window.matchMedia('(min-width: 768px)').matches)
        requestAnimationFrame(() => search.current?.select())
      } else if (key === 'n') showCreateDialog()
      else if (key === ',') setConfigOpen(true)
      else if (activeCanvasId && !importing) requestUpload(activeCanvasId)
    }
    window.addEventListener('keydown', handleCommand)
    return () => window.removeEventListener('keydown', handleCommand)
  }, [modal, activeCanvasId, importing, canvases])

  return <ImageJobsProvider canvases={canvases} onLocate={editing || library ? undefined : openArtwork} onNotify={setToast}>
    <div className="studio-shell">
    <div className="contents" {...(editing || library?.design ? { inert: '' } : {})}>
    <WorkspaceSidebar canvases={canvases} activeId={activeCanvasId} search={search} expanded={expandedCanvasIds}
      drawer={sidebarOpen} collapsed={collapsed} mcpOpen={mcpOpen} onToggleSidebar={toggleSidebar}
      onNew={showCreateDialog} onSettings={() => setConfigOpen(true)} onMcp={() => setMcpOpen(true)}
      onExpand={toggleCanvas} onMenu={showCanvasActions} onOpen={id => {
        if (id === activeCanvasId) {
          if (!sidebarOpen) void toggleCanvas(id)
        } else {
          if (!sidebarOpen) setExpandedCanvasIds(items => items.includes(id) ? items : [...items, id])
          void openCanvas(id)
        }
        setSidebarOpen(false)
      }}
      renderGroups={id => <CanvasArtworkGroups groups={canvasGroups[id] ?? []} artworks={canvasItems[id] ?? []} previewsPaused={Boolean(editing || library)}
        selectedIds={activeCanvasId === id ? selectedIds : []} onOpenArtwork={artworkId => void openArtwork(id, artworkId)}
        onFocusGroup={ids => void focusGroup(id, ids)} onRename={group => setGroupDialog({ type: 'rename', canvasId: id, group })}
        onDelete={group => setGroupDialog({ type: 'delete', canvasId: id, group })}
        onReorder={groupIds => void changeGroups({ type: 'reorder', canvasId: id, groupIds })}
        onAssign={(artworkIds, groupId, designIds) => void changeGroups({ type: 'assign', canvasId: id, artworkIds, designIds, groupId })} />} />

    <main className="canvas-workspace" data-wide={collapsed}>
      <header className="workspace-bar drag-region">
        <button className="chrome-icon sidebar-reveal" onClick={toggleSidebar} aria-label="画布列表" aria-controls="canvas-list" title="显示画布列表"><PanelLeft /></button>
        <div className="document-title">
          <h1 title={activeCanvas?.name}>{activeCanvas?.name || '出图'}</h1>
          {!!activeCanvasId && <span>{images.length} 张图片{designs.length ? ' · ' + designs.length + ' 份设计稿' : ''}</span>}
        </div>
        <span className="workspace-status" role="status">{importing ? '正在导入…' : savingMoves.length > 0 ? '正在保存位置…' : ''}</span>
        <div className="bar-actions no-drag">
          {gallery.length > 0 && <>
            <Button variant="ghost" size="sm" disabled={importing} title="导入图片" aria-label="导入图片" onClick={() => requestUpload(activeCanvasId)}>
              <ArrowDownToLine className="size-4" /><span>导入图片</span>
            </Button>
            <Button size="sm" title="AI 生图" aria-label="AI 生图" onClick={() => showImageDialog(activeCanvasId)}>
              <Sparkles className="size-4" /><span>AI 生图</span>
            </Button>
            <div className="bar-divider" />
          </>}
          {!editing && !library?.design && <ImageJobButton label />}
          {activeCanvasId && <>
          <button className="chrome-icon" aria-label="设计稿" disabled={loadingCanvas} title="本画布的全部设计稿" onClick={() => setLibrary({ canvasId: activeCanvasId })}>
            <Layers3 /><span>设计稿</span>
          </button>
          <button className="chrome-icon new-group" aria-label="新建分组" title="新建分组" onClick={() => newGroup(activeCanvasId)}><FolderPlus /><span>新建分组</span></button>
          <button className="chrome-icon grid-toggle" title={showGrid ? '隐藏网格' : '显示网格'} aria-label="画布网格" aria-pressed={showGrid}
            onClick={() => setShowGrid(value => !value)}><Grid2x2 /></button>
          <button className="chrome-icon" aria-label="画布操作" title="画布操作" aria-expanded={!!contextMenu} onClick={event => {
            const rect = event.currentTarget.getBoundingClientRect()
            showCanvasActions(activeCanvasId, rect.right - 206, rect.bottom + 6, selected)
          }}><Ellipsis /></button>
          </>}
        </div>
      </header>
      <div className="relative min-h-0 flex-1">
        <input ref={fileInput} type="file" multiple accept="image/*" hidden onChange={event => {
          void importFiles(Array.from(event.target.files || []), uploadCanvasId || activeCanvasId)
          setUploadCanvasId(undefined)
          event.target.value = ''
        }} />
        {activeCanvasId && <InfiniteCanvas key={activeCanvasId} active={!modal && !contextMenu && !sidebarOpen} showGrid={showGrid}
          previewsPaused={Boolean(editing || library)}
          items={visibleItems} groups={canvasGroups[activeCanvasId] ?? []} selectedIds={selectedIds} focusArtworks={focusArtworks}
          onSelect={setSelectedIds} onMoveEnd={commitMoves} onEdit={editCard} onDelete={confirmDelete} importing={importing}
          onRenameDesign={design => setDesignAction({ type: 'rename', design })}
          onDuplicateDesign={design => setDesignAction({ type: 'duplicate', design })}
          onUpload={() => requestUpload(activeCanvasId)} onGenerate={() => showImageDialog(activeCanvasId)}
          onImport={(files, point) => void importFiles(files, activeCanvasId, point)} onHelp={() => setShortcuts(true)} />}
        {selectedIds.length > 0 && <div className="selection-actions floating-tools" role="group" aria-label="所选项目操作">
          <span className="selection-count">{selectedDesign ? '设计稿' : `已选 ${selectedIds.length} 项`}</span>
          {selected && <button onClick={() => setEditing(selected)} aria-label="编辑" title="编辑"><Brush />编辑</button>}
          {selected && <button onClick={() => setLibrary({ canvasId: activeCanvasId, sourceId: selected.id })}
            aria-label="图片设计稿" title="查看或新建这张图片的设计稿"><Layers3 /><span>设计稿</span></button>}
          {selectedDesign && <>
            <button onClick={() => openDesign(selectedDesign)} aria-label="编辑设计稿" title="编辑设计稿"><Brush /><span>编辑</span></button>
            <button onClick={() => setDesignAction({ type: 'duplicate', design: selectedDesign })} aria-label="复制设计稿" title="复制设计稿"><CopyPlus /><span>复制</span></button>
            <button onClick={() => setDesignAction({ type: 'rename', design: selectedDesign })} aria-label="重命名设计稿" title="重命名设计稿"><Pencil /><span>重命名</span></button>
          </>}
          <button onClick={assignSelection} aria-label="移动到分组" title="移动到分组"><FolderInput /><span>分组</span></button>
          {selected && <>
            <button onClick={() => saveDirect(selected.src)} aria-label="保存图片" title="保存图片"><Download /><span>保存</span></button>
            <div className="bar-divider" />
            <button title="删除选中图片" aria-label="删除选中图片" className="delete-selection" onClick={() => confirmDelete(selected)}><Trash2 /></button>
          </>}
          {selectedDesign && <button title="删除设计稿" aria-label="删除设计稿" className="delete-selection"
            onClick={() => confirmDelete(selectedDesign)}><Trash2 /></button>}
          <button onClick={() => setSelectedIds([])} title="取消选择" aria-label="取消选择"><X /></button>
        </div>}
        {!modal && !!newCards.length && <div className="new-design-notice floating-tools">
          <button onClick={() => {
            setFocusArtworks({ ids: newCards, fit: true })
            setSelectedIds(newCards)
            setNewCards([])
          }}><Layers3 />查看 {newCards.length} 份新设计稿</button>
          <button aria-label="忽略新稿提示" onClick={() => setNewCards([])}><X /></button>
        </div>}
        {!activeCanvasId && !loadingCanvas && <div className="absolute inset-0 grid place-items-center">
          <Button onClick={showCreateDialog}><Plus className="size-4" />新建画布</Button>
        </div>}
        {loadingCanvas && <div className="absolute inset-0 z-20 grid place-items-center bg-background text-muted-foreground" role="status">
          <div className="flex items-center gap-2"><LoaderCircle className="size-4 animate-spin" />正在加载画布…</div>
        </div>}
      </div>
    </main>
    </div>
    {contextMenu && <div className="fixed inset-0 z-[60]" onMouseDown={() => setContextMenu(undefined)}
      onContextMenu={event => { event.preventDefault(); setContextMenu(undefined) }}>
      <div className="command-list" aria-label="画布操作" style={{ left: contextMenu.x, top: contextMenu.y }}
        onMouseDown={event => event.stopPropagation()}>
        <button autoFocus onClick={() => showRenameDialog(contextMenu.canvasId)}><Pencil />修改画布名称</button>
        <button onClick={() => newGroup(contextMenu.canvasId)}><FolderPlus />新建分组</button>
        <button onClick={() => { setShowGrid(value => !value); setContextMenu(undefined) }}>
          <Grid2x2 />{showGrid ? '隐藏网格' : '显示网格'}
        </button>
        <hr />
        <button disabled={importing} onClick={() => requestUpload(contextMenu.canvasId)}><ArrowDownToLine />导入图片…</button>
        <button onClick={() => showImageDialog(contextMenu.canvasId)}><Sparkles />AI 生图…</button>
        {contextMenu.artwork && <><hr /><button className="danger" onClick={() => confirmDelete(contextMenu.artwork!)}><Trash2 />删除选中图片</button></>}
      </div>
    </div>}
    {createDialogOpen && <NameSheet name={canvasName} setName={setCanvasName} busy={creating} error={sheetError}
      onSubmit={createCanvas} onClose={() => setCreateDialogOpen(false)} />}
    {renamingCanvasId && <NameSheet rename name={renameValue} setName={setRenameValue} busy={creating} error={sheetError}
      onSubmit={renameCanvas} onClose={() => setRenamingCanvasId(undefined)} />}
    {imageCanvasId && <GenerateSheet canvasName={canvases.find(canvas => canvas.id === imageCanvasId)?.name || ''} models={textModels}
      busy={submittingGeneration} error={sheetError} onGenerate={generateImage} onClose={() => setImageCanvasId(undefined)} onSettings={() => setConfigOpen(true)} />}
    {deletingArtwork && <DeletePictureSheet item={deletingArtwork} busy={deleting} onClose={() => setDeletingArtwork(undefined)} onSubmit={deleteArtwork} error={sheetError} />}
    {shortcuts && <ShortcutSheet onClose={() => setShortcuts(false)} />}
    <ModelDialog open={configOpen} models={models} onClose={() => setConfigOpen(false)} onSave={saveModels} />
    {mcpOpen && <McpDialog onClose={() => setMcpOpen(false)} />}
    {groupDialog && <ArtworkGroupDialog dialog={groupDialog} groups={canvasGroups[groupDialog.canvasId] ?? []}
      onClose={() => setGroupDialog(undefined)} onSaved={result => {
        if (groupDialog.type === 'create') {
          if (!expandedCanvasIds.includes(result.canvasId)) void toggleCanvas(result.canvasId)
          setCollapsed(false)
          setSidebarOpen(!window.matchMedia('(min-width: 768px)').matches)
          setToast('分组已创建')
        } else if (groupDialog.type === 'assign') setToast('分组已更新')
        setGroupDialog(undefined)
      }} />}
    {editing && <ImageEditor key={editing.id} artwork={editing} models={models} onVersionChange={setViewedVersion}
      onClose={() => { setEditing(undefined); setViewedVersion(undefined) }} onSaved={path => setToast(`已保存到 ${path}`)} />}
    {library && (library.design
      ? <DesignEditor design={library.design} models={models} fromCanvas={library.fromCanvas}
        onClose={() => { setDesignAction(undefined); setLibrary(library.fromCanvas ? undefined : { canvasId: library.canvasId, sourceId: library.sourceId }) }}
        onDuplicate={revision => setDesignAction({ type: 'duplicate', design: { ...library.design!, revision } })} />
      : <DesignLibrary designs={designs} sources={images} artwork={images.find(item => item.id === library.sourceId)}
        onOpen={openDesign} onClose={() => setLibrary(undefined)} />)}
    {designAction && <DesignSheet action={designAction} designs={designs} sources={images}
      onOpen={openDesign} onClose={() => setDesignAction(undefined)} />}
    {toast && <div role="status" className="workspace-toast">{toast}</div>}
  </div>
  </ImageJobsProvider>
}
