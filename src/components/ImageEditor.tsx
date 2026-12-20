import { useCallback, useEffect, useRef, useState } from 'react'
import { Check, ChevronLeft, ChevronRight, Crop, Download, FlipHorizontal2, FlipVertical2, Focus, Frame, History, Layers3, LoaderCircle, Palette, Redo2, RotateCcw, RotateCw, Save, ScanFace, Scaling, SlidersHorizontal, Sparkles, Undo2, WandSparkles } from 'lucide-react'
import { Button } from './ui/button'
import { Slider } from './ui/slider'
import { Label } from './ui/label'
import { Textarea } from './ui/textarea'
import { ImageLayerEditor } from './PosterEditor'
import { ImageJobButton, useImageJobSubmission, JobLink } from './ImageJobs'
import type { GenerationOptions } from './CanvasDialogs'
import { EditorInspector, EditorToolSurface, type EditorPanel } from './EditorToolSurface'
import { EditorHistoryPanel } from './EditorHistoryPanel'
import { LocalPhotoEditor } from './LocalPhotoEditor'
import { PhotoCropEditor } from './PhotoCropEditor'
import { PhotoSizeEditor } from './PhotoSizeEditor'
import type { Adjustments, Artwork, ArtworkVersion, ModelConfig } from '@/types'
import type { PhotoMask, PhotoOperation, PhotoSelectionReference, SavedPhotoEdit } from '@/lib/photo-edits'
import type { CropBox } from '@/lib/photo-crop'
import type { EditorHistory, EditorHistoryEntry } from '@/lib/editor-history'
import { documentSizeLabels, type DocumentSizeMode } from '@/lib/document-size'
import { adjustmentFilter, neutralAdjustments as initial, type CurrentEdit } from '@/lib/current-edit'
import { EditAutosave, type SaveStatus } from '@/lib/edit-autosave'
import { artworkThumbnail } from '@/lib/artwork-url'

export type PhotoContext = { artworkId: string; versionId: string; activeTool: string; activeLayerId?: string; selection?: PhotoMask }

type Props = {
  artwork: Artwork
  models: ModelConfig[]
  onClose(): void
  onSaved(path: string): void
  onVersionChange(selection: PhotoContext): void
}

const toolGroups = [
  { title: '图像', tools: [
    { id: 'adjust', label: '调整', name: '基础调整', icon: SlidersHorizontal },
    { id: 'crop', label: '裁剪', name: '裁剪', icon: Crop },
    { id: 'grade', label: '调色', name: '调色', icon: Palette },
  ] },
  { title: '修饰', tools: [
    { id: 'local', label: '精修', name: '局部精修', icon: Focus },
    { id: 'retouch', label: '磨皮', name: '人像磨皮', icon: ScanFace },
  ] },
  { title: '创作', tools: [
    { id: 'layers', label: '合成', name: '图层合成', icon: Layers3 },
    { id: 'ai', label: '图生图', name: 'AI 图生图', icon: Sparkles },
  ] },
] as const
const editorTools = toolGroups.map(group => group.tools).flat()
const versionDate = new Intl.DateTimeFormat('zh-CN', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
const photoTools = ['crop', 'grade', 'local'] as const
type PhotoTool = typeof photoTools[number]
type Tool = typeof toolGroups[number]['tools'][number]['id'] | 'size'
type PhotoWorkspace = {
  selectedId: string
  versionId: string
  versionNumber: number
  recipe?: PhotoOperation[]
  initialBox?: CropBox
  initialAngle?: number
}
const isPhotoTool = (tool: Tool): tool is PhotoTool => tool === 'crop' || tool === 'grade' || tool === 'local'

export function ImageEditor({ artwork, models, onClose, onSaved, onVersionChange }: Props) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const [actionBar, setActionBar] = useState<HTMLDivElement | null>(null)
  const [draftAdjust, setDraftAdjust] = useState<Adjustments>()
  const [saveStatus, setSaveStatus] = useState<SaveStatus>('idle')
  const [saveError, setSaveError] = useState('')
  const [leaving, setLeaving] = useState(false)
  const [closeBlocked, setCloseBlocked] = useState(false)
  const [format, setFormat] = useState<'png' | 'jpeg' | 'webp'>('png')
  const [versions, setVersions] = useState<ArtworkVersion[]>([])
  const [activeVersionId, setActiveVersionId] = useState('')
  const [tool, setTool] = useState<Tool>('adjust')
  const [panel, setPanel] = useState<EditorPanel>('properties')
  const [sizeMode, setSizeMode] = useState<DocumentSizeMode>('image')
  const [actualSize, setActualSize] = useState(false)
  const [decoded, setDecoded] = useState<{ src: string; img: HTMLImageElement }>()
  const [rendered, setRendered] = useState<{ src: string; adjust: Adjustments; width: number; height: number }>()
  const [smoothing, setSmoothing] = useState(35)
  const [brighten, setBrighten] = useState(0)
  const [faces, setFaces] = useState<'all' | 'primary'>('all')
  const [retouching, setRetouching] = useState(false)
  const [prompt, setPrompt] = useState('')
  const imageModels = models.filter(model => model.taskType === 'image-to-image')
  const [modelId, setModelId] = useState(imageModels[0]?.id || '')
  const [size, setSize] = useState<GenerationOptions['size']>('1024x1024')
  const [quality, setQuality] = useState<'low' | 'medium' | 'high'>('medium')
  const [loading, setLoading] = useState(true)
  const { submit: submitVersion, submitting: submittingVersion } = useImageJobSubmission()
  const [jobId, setJobId] = useState<string>()
  const [applying, setApplying] = useState(false)
  const [message, setMessage] = useState<string>()
  const [layerSeedId, setLayerSeedId] = useState<string>()
  const [layerSourceId, setLayerSourceId] = useState<string>()
  const [photoSelection, setPhotoSelection] = useState<PhotoSelectionReference>()
  const [layerContext, setLayerContext] = useState<Pick<PhotoContext, 'activeLayerId' | 'activeTool' | 'selection'>>()
  const reportLayer = useCallback((activeLayerId: string, _pending: boolean, activeTool: string, selection?: PhotoMask) => {
    setLayerContext({ activeLayerId, activeTool, selection })
  }, [])
  const [workspaces, setWorkspaces] = useState<Partial<Record<PhotoTool, PhotoWorkspace>>>({})
  const [openingWorkspace, setOpeningWorkspace] = useState(false)
  const [history, setHistory] = useState<EditorHistory>()
  const [historyLoading, setHistoryLoading] = useState(true)
  const [historyNavigating, setHistoryNavigating] = useState(false)
  const [editCommitting, setEditCommitting] = useState(false)
  const [historyError, setHistoryError] = useState('')
  const [historyNavigation, setHistoryNavigation] = useState<{ revision: number; view: EditorHistoryEntry['view'] }>()
  const historyRef = useRef<EditorHistory>()
  const navigationPending = useRef(false)
  const workspaceRequest = useRef(0)
  const activeVersion = versions.find(version => version.id === activeVersionId)
  const image = activeVersion?.adjustment?.src || activeVersion?.src
  const adjust = draftAdjust ?? activeVersion?.adjustment?.settings ?? initial
  const simpleTool = tool === 'adjust' || tool === 'retouch' || tool === 'ai'
  const activeWorkspace = isPhotoTool(tool) && workspaces[tool]?.selectedId === activeVersionId ? workspaces[tool] : undefined
  const layerVersionNumber = versions.find(version => version.id === (layerSourceId || layerSeedId))?.versionNumber
  const canvasReady = !!image && rendered?.src === image && rendered.adjust === adjust
  const historyBusy = historyNavigating || editCommitting || applying || submittingVersion || retouching || leaving

  const acceptHistory = useCallback((next: EditorHistory, restore?: 'open' | 'navigate') => {
    if (historyRef.current && next.revision <= historyRef.current.revision) return
    historyRef.current = next
    setHistory(next)
    setHistoryError('')
    if (!restore) return
    const step = next.entries[next.cursor]
    if (!step) return
    workspaceRequest.current++
    setOpeningWorkspace(false)
    setWorkspaces({})
    setPhotoSelection(undefined)
    setDraftAdjust(undefined)
    setSaveStatus('idle')
    setActiveVersionId(step.versionId)
    setMessage(undefined)
    if (restore === 'navigate') setHistoryNavigation({ revision: next.revision, view: step.view })
    if (step.view === 'poster') {
      setLayerSeedId(current => current || step.versionId)
      setTool('layers')
      setPanel(current => current === 'history' ? current : 'layers')
    } else {
      setTool('adjust')
      setPanel(current => current === 'history' ? current : 'properties')
    }
  }, [])

  const [autosave] = useState(() => new EditAutosave(input => window.studio.saveCurrentEdit(input),
    ({ version, history }, type) => {
      acceptHistory(history)
      setVersions(items => items.map(item => item.versionNumber === version.versionNumber ? version : item))
      setActiveVersionId(version.id)
      // Keep an open grade panel on the same base while its saved head advances.
      setWorkspaces(current => type === 'grade' && current.grade
        ? { grade: { ...current.grade, selectedId: version.id } } : {})
      if (type === 'adjust') setPhotoSelection(undefined)
    }, (status, message) => {
      setSaveStatus(status)
      setSaveError(message ?? '')
      if (status === 'saved') setDraftAdjust(undefined)
    }))

  const schedule = (edit: CurrentEdit) => {
    const current = historyRef.current
    if (!activeVersion || !current) return
    autosave.schedule({ artworkId: artwork.id, versionId: activeVersion.id, expectedRevision: current.revision, edit })
  }
  const beforeLeave = async () => {
    if (!autosave.dirty) return activeVersion
    setLeaving(true)
    try {
      const result = await autosave.flush()
      return result === false ? false : result?.version ?? activeVersion
    } finally { setLeaving(false) }
  }
  const retrySave = async () => {
    if (!activeVersion || historyBusy) return
    setLeaving(true)
    try {
      const latest = await window.studio.getEditorHistory(artwork.id)
      const versions = await window.studio.listArtworkVersions(artwork.id)
      const same = versions.find(item => item.id === activeVersion.id)
      if (!same || same.isCurrent !== activeVersion.isCurrent) {
        setSaveError('目标版本已变更，已保留本次调整，请先导出或恢复原来的画布版本再重试。')
        return
      }
      if (historyRef.current?.revision !== latest.revision &&
          !window.confirm('编辑历史已经变化。要把当前调整保存到最新历史位置吗？该位置之后的重做记录将清除。')) return
      setVersions(versions)
      await autosave.retry(same.id, latest.revision)
    } catch { setSaveError('读取最新版本失败，请稍后重试') }
    finally { setLeaving(false) }
  }
  useEffect(() => {
    const saveNow = () => void autosave.flush()
    const saveKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's' && !event.altKey && !event.shiftKey) {
        event.preventDefault()
        saveNow()
      }
    }
    const beforeUnload = (event: BeforeUnloadEvent) => {
      if (!autosave.dirty) return
      event.preventDefault()
      event.returnValue = true
      saveNow()
    }
    window.addEventListener('keydown', saveKey)
    window.addEventListener('blur', saveNow)
    window.addEventListener('beforeunload', beforeUnload)
    return () => {
      window.removeEventListener('keydown', saveKey)
      window.removeEventListener('blur', saveNow)
      window.removeEventListener('beforeunload', beforeUnload)
    }
  }, [autosave])
  useEffect(() => {
    if (!historyBusy) setCloseBlocked(false)
    return window.studio.onFlushEdits?.(async () => {
      if (historyBusy) {
        setCloseBlocked(true)
        return false
      }
      return (await autosave.flush()) !== false
    })
  }, [autosave, historyBusy])

  useEffect(() => {
    let disposed = false
    let versionRequest = 0
    const restoreHistory = async () => {
      try {
        const next = await window.studio.getEditorHistory(artwork.id)
        if (!disposed) acceptHistory(next, !historyRef.current && next.entries.length > 1 ? 'open' : undefined)
      } catch {
        if (!disposed) setHistoryError('读取编辑历史失败')
      } finally {
        if (!disposed) setHistoryLoading(false)
      }
    }
    const refresh = () => {
      const request = ++versionRequest
      return window.studio.listArtworkVersions(artwork.id).then(items => {
        if (disposed || request !== versionRequest) return
        setVersions(items)
        setActiveVersionId(id => id || items.find(item => item.isCurrent)?.id || items[0]?.id || '')
      }).catch(error => { if (!disposed && request === versionRequest) setMessage(error instanceof Error ? error.message : '版本读取失败') })
        .finally(() => { if (!disposed && request === versionRequest) setLoading(false) })
    }
    void refresh()
    const unsubscribe = window.studio.onMcpWorkspaceChanged(change => {
      if (change.type === 'artwork_versions_changed' && change.artworkId === artwork.id) void refresh()
      if (change.type === 'artwork_version_applied' && !change.viaEdit && change.result.version.artworkId === artwork.id && !autosave.dirty) {
        if (!change.viaHistory) {
          setActiveVersionId(change.result.version.id)
          setTool('adjust')
        }
        void refresh()
      }
      if (change.type === 'editor_history_changed' && change.history.artworkId === artwork.id) {
        if (autosave.dirty) return
        if (change.reason === 'navigate') void refresh()
        acceptHistory(change.history, change.reason === 'navigate' ? 'navigate' : undefined)
      }
    })
    void restoreHistory()
    return () => { disposed = true; unsubscribe() }
  }, [acceptHistory, artwork.id, autosave])

  const navigateHistory = useCallback(async (cursor: number, undo = false) => {
    if (historyBusy || navigationPending.current) return
    navigationPending.current = true
    setHistoryNavigating(true)
    setHistoryError('')
    try {
      const previous = historyRef.current
      if (await autosave.flush() === false) return
      const current = historyRef.current
      if (!current) return
      if (undo) cursor = current.cursor - 1
      else if (previous && previous !== current) {
        const appended = current.revision - previous.revision
        cursor -= Math.max(0, previous.cursor + appended - current.cursor)
      }
      if (cursor < 0 || cursor >= current.entries.length || cursor === current.cursor) return
      acceptHistory(await window.studio.navigateEditorHistory(artwork.id, current.revision, cursor), 'navigate')
    } catch (cause) {
      try { acceptHistory(await window.studio.getEditorHistory(artwork.id)) }
      catch { /* Retain the last history and surface the navigation error. */ }
      setHistoryError(cause instanceof Error ? cause.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '') : '切换编辑历史失败')
    } finally {
      navigationPending.current = false
      setHistoryNavigating(false)
    }
  }, [acceptHistory, artwork.id, historyBusy, autosave])

  useEffect(() => {
    const handleHistoryKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.altKey || !(event.metaKey || event.ctrlKey)) return
      const key = event.key.toLowerCase()
      if (key !== 'z' && (key !== 'y' || !event.ctrlKey || event.shiftKey)) return
      const target = event.target instanceof HTMLElement ? event.target : undefined
      if (target?.isContentEditable || target?.closest('textarea, input:not([type="range"]):not([type="checkbox"]):not([type="radio"])')) return
      const current = historyRef.current
      if (!current) return
      event.preventDefault()
      const undo = key === 'z' && !event.shiftKey
      if (!event.repeat && (undo || !autosave.dirty)) void navigateHistory(current.cursor + (undo ? -1 : 1), undo)
    }
    window.addEventListener('keydown', handleHistoryKey)
    return () => window.removeEventListener('keydown', handleHistoryKey)
  }, [navigateHistory, autosave])

  useEffect(() => {
    if (!simpleTool || !image || historyLoading) {
      setDecoded(undefined)
      return
    }
    const img = new Image()
    img.crossOrigin = 'anonymous'
    img.decoding = 'async'
    img.onload = () => setDecoded({ src: image, img })
    img.onerror = () => setMessage('图片加载失败，请重新打开编辑器')
    img.src = image
    return () => { img.onload = img.onerror = null }
  }, [image, simpleTool, historyLoading])

  useEffect(() => {
    if (!simpleTool || !image || decoded?.src !== image) return
    const frame = requestAnimationFrame(() => {
      if (!canvas.current) return
      const dimensions = draw(decoded.img, canvas.current, adjust, actualSize ? Infinity : 1800)
      setRendered({ src: image, adjust, ...dimensions })
    })
    return () => cancelAnimationFrame(frame)
  }, [image, decoded, simpleTool, adjust, actualSize])

  useEffect(() => {
    setWorkspaces({})
    setPhotoSelection(undefined)
    setOpeningWorkspace(false)
    return () => { workspaceRequest.current++ }
  }, [activeVersion?.versionNumber])
  useEffect(() => {
    const versionId = (tool === 'layers' ? layerSourceId || layerSeedId : activeWorkspace?.versionId) || activeVersionId
    if (!versionId) return
    const selection = (tool === 'grade' || tool === 'local') && photoSelection?.versionId === versionId ? photoSelection.selection : undefined
    onVersionChange({ artworkId: artwork.id, versionId, activeTool: tool, selection, ...(tool === 'layers' ? layerContext : {}) })
  }, [activeVersionId, activeWorkspace?.versionId, artwork.id, layerSeedId, layerSourceId, onVersionChange, tool, layerContext, photoSelection])

  const patch = (next: Partial<Adjustments>) => {
    if (!activeVersion || !history || historyBusy) return
    const settings = { ...adjust, ...next }
    settings.rotation = ((settings.rotation % 360) + 360) % 360
    if (saveStatus !== 'saving' && JSON.stringify(settings) === JSON.stringify(activeVersion.adjustment?.settings ?? initial)) {
      autosave.discard()
      setDraftAdjust(undefined)
      return
    }
    setDraftAdjust(settings)
    schedule({ type: 'adjust', settings })
  }
  const save = async () => {
    if (!canvas.current || !canvasReady || !image || decoded?.src !== image || !rendered) return
    try {
      let output = canvas.current
      if (output.width !== rendered.width || output.height !== rendered.height) {
        output = document.createElement('canvas')
        draw(decoded.img, output, adjust)
      }
      const data = output.toDataURL(`image/${format}`, .92)
      const path = await window.studio.saveImage(data, `ai-design-${Date.now()}.${format === 'jpeg' ? 'jpg' : format}`)
      if (path) { setMessage(`已导出到 ${path}`); onSaved(path) }
    } catch (error) { setMessage(error instanceof Error ? error.message : '导出图片失败') }
  }

  const createVersion = async () => {
    const config = imageModels.find(model => model.id === modelId)
    if (historyBusy || !config || !prompt.trim() || !activeVersion) return
    setMessage(undefined)
    try {
      const job = await submitVersion({ kind: 'version', modelId: config.id, prompt: prompt.trim(), size, quality,
        artworkId: artwork.id, versionId: activeVersion.id })
      setJobId(job.jobId)
      setPrompt(current => current === prompt ? '' : current)
    } catch (error) { setMessage(error instanceof Error ? error.message : '提交失败，请检查模型配置') }
  }

  const applyVersion = async () => {
    if (historyBusy || !activeVersion || activeVersion.isCurrent) return
    setApplying(true)
    try {
      const selected = await beforeLeave()
      if (!selected) return
      const applied = await window.studio.applyArtworkVersion(artwork.id, selected.id)
      if (!applied) throw new Error('版本不存在')
      setVersions(items => items.map(item => ({ ...item, isCurrent: item.id === applied.id })))
    } catch (error) { setMessage(error instanceof Error ? error.message : '应用版本失败') }
    finally { setApplying(false) }
  }

  const openTool = async (next: Tool) => {
    if (historyBusy || (!activeVersion && next !== 'adjust')) return
    if (tool === next && openingWorkspace) { setPanel('properties'); return }
    const selected = await beforeLeave()
    if (selected === false) return
    const request = ++workspaceRequest.current
    setTool(next)
    setPanel(next === 'layers' ? 'layers' : 'properties')
    setOpeningWorkspace(false)
    setMessage(undefined)
    if (next === 'layers') {
      setLayerSeedId(current => current || selected?.id)
      return
    }
    if (!isPhotoTool(next) || !selected || workspaces[next]?.selectedId === selected.id) return
    if (next === 'local') {
      setWorkspaces(current => ({ ...current, local: { selectedId: selected.id, versionId: selected.id, versionNumber: selected.versionNumber } }))
      return
    }
    setOpeningWorkspace(true)
    try {
      const recipe = await window.studio.getPhotoEditRecipe({ artworkId: artwork.id, versionId: selected.id })
      if (request !== workspaceRequest.current) return
      const crop = recipe?.operations.find(operation => operation.type === 'crop')
      const initialBox = next === 'crop' && recipe?.operations.length === 1 ? crop?.box : undefined
      const initialAngle = initialBox && crop?.angle
      const grade = next === 'grade' && !crop ? recipe : undefined
      const base = recipe && (grade || initialBox)
        ? versions.find(version => version.id === recipe.versionId) ?? { id: recipe.versionId, versionNumber: selected.versionNumber }
        : selected
      setWorkspaces(current => ({ ...current, [next]: { selectedId: selected.id, versionId: base.id, versionNumber: base.versionNumber,
        recipe: grade?.operations, initialBox, initialAngle } }))
    } catch (error) {
      if (request === workspaceRequest.current) setMessage(error instanceof Error ? error.message : '读取编辑配方失败')
    } finally {
      if (request === workspaceRequest.current) setOpeningWorkspace(false)
    }
  }

  const openSize = async (mode: DocumentSizeMode) => {
    if (historyBusy || !activeVersion || !await beforeLeave()) return
    workspaceRequest.current++
    setOpeningWorkspace(false)
    setSizeMode(mode)
    setTool('size')
    setPanel('properties')
    setMessage(undefined)
  }

  const onPhotoEditSaved = (version: SavedPhotoEdit) => {
    setActiveVersionId(version.versionId)
    setTool('adjust')
    setPanel(current => current === 'history' ? current : 'versions')
    setMessage(`已另存为 V${version.versionNumber}`)
  }

  const openPanel = (next: EditorPanel) => {
    if (next === 'layers' && tool !== 'layers') void openTool('layers')
    else setPanel(next)
  }

  const viewVersion = async (versionId: string) => {
    if (historyBusy) return
    if (versionId !== activeVersionId || !simpleTool) {
      const selected = await beforeLeave()
      if (selected === false) return
      setSaveStatus('idle')
      setActiveVersionId(versionId === activeVersionId && selected ? selected.id : versionId)
      setTool('adjust')
    }
  }

  const retouchPortrait = async () => {
    if (!activeVersion || historyBusy) return
    setRetouching(true)
    setMessage(undefined)
    try {
      const { version, faceCount } = await window.studio.retouchPortrait({ artworkId: artwork.id, versionId: activeVersion.id, smoothing, brighten, faces })
      setVersions(items => items.some(item => item.id === version.id) ? items : [version, ...items])
      setActiveVersionId(version.id)
      setTool('adjust')
      setPanel('versions')
      setMessage(`已处理 ${faceCount} 张人脸，结果保存为 V${version.versionNumber}`)
    } catch (error) {
      setMessage(error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '') : '人像磨皮失败')
    } finally { setRetouching(false) }
  }

  const toolProperties = tool === 'adjust' ? <fieldset className="editor-controls" disabled={!history || !activeVersion || historyBusy}>
    <section aria-label="光线与颜色">
      <h3>光线与颜色</h3>
      <Control name="亮度" value={adjust.brightness} onChange={value => patch({ brightness: value })} />
      <Control name="对比度" value={adjust.contrast} onChange={value => patch({ contrast: value })} />
      <Control name="饱和度" value={adjust.saturation} onChange={value => patch({ saturation: value })} />
    </section>
    <section aria-label="旋转与翻转">
      <h3>旋转与翻转</h3>
      <div className="grid grid-cols-2 gap-2">
        <Button size="sm" variant="outline" onClick={() => patch({ rotation: adjust.rotation - 90 })}><RotateCcw className="size-4" />左转</Button>
        <Button size="sm" variant="outline" onClick={() => patch({ rotation: adjust.rotation + 90 })}><RotateCw className="size-4" />右转</Button>
        <Button size="sm" variant="outline" aria-label="水平" aria-pressed={adjust.flipX} onClick={() => patch({ flipX: !adjust.flipX })}><FlipHorizontal2 className="size-4" />水平翻转</Button>
        <Button size="sm" variant="outline" aria-label="垂直" aria-pressed={adjust.flipY} onClick={() => patch({ flipY: !adjust.flipY })}><FlipVertical2 className="size-4" />垂直翻转</Button>
      </div>
    </section>
    <section aria-label="尺寸">
      <h3>尺寸</h3>
      <div className="editor-dimensions">
        {(['image', 'canvas'] as const).map(mode => {
          const Icon = mode === 'image' ? Scaling : Frame
          return <button key={mode} type="button" onClick={() => void openSize(mode)}>
            <Icon className="size-4" aria-hidden="true" />{documentSizeLabels[mode]}
            <ChevronRight className="ml-auto size-3.5 text-muted-foreground" aria-hidden="true" />
          </button>
        })}
      </div>
    </section>
  </fieldset> : tool === 'retouch' ? <div className="editor-controls">
    <section>
      <h3>处理范围</h3>
      <select aria-label="处理范围" className="setting-select" value={faces} onChange={event => setFaces(event.target.value as typeof faces)}>
        <option value="all">所有人脸</option><option value="primary">主要人脸</option>
      </select>
    </section>
    <section>
      <h3>人像调整</h3>
      <Control name="磨皮强度" value={smoothing} max={100} onChange={setSmoothing} />
      <Control name="提亮强度" value={brighten} max={30} onChange={setBrighten} />
      <p className="mt-4 text-xs leading-5 text-muted-foreground">在本机处理选中版本的人脸，结果将另存为新版本。</p>
    </section>
  </div> : <div className="editor-controls">
    <section>
      <h3><label htmlFor="edit-prompt">编辑要求</label></h3>
      <Textarea id="edit-prompt" value={prompt} onChange={event => setPrompt(event.target.value)} placeholder="保留人物，将背景换成海边日落…" className="min-h-32 resize-y leading-5" />
    </section>
    <section>
      <h3>生成设置</h3>
      <Label htmlFor="edit-model">图生图模型</Label>
      <select id="edit-model" value={modelId} onChange={event => setModelId(event.target.value)} className="setting-select mt-1.5">
        <option value="" disabled>选择模型</option>
        {imageModels.map(model => <option key={model.id} value={model.id}>{model.name}</option>)}
      </select>
      <div className="mt-4 grid grid-cols-2 gap-3">
        <div><Label htmlFor="edit-size">尺寸</Label>
          <select id="edit-size" value={size} onChange={event => setSize(event.target.value as typeof size)} className="setting-select mt-1.5">
            <option value="1024x1024">1:1 方图</option><option value="1536x1024">3:2 横图</option><option value="1024x1536">2:3 竖图</option>
          </select>
        </div>
        <div><Label htmlFor="edit-quality">质量</Label>
          <select id="edit-quality" value={quality} onChange={event => setQuality(event.target.value as typeof quality)} className="setting-select mt-1.5">
            <option value="low">低</option><option value="medium">中</option><option value="high">高</option>
          </select>
        </div>
      </div>
      {!imageModels.length && <p className="mt-3 text-xs leading-5 text-amber-700">请返回画布，在模型配置中添加图生图模型。</p>}
      {!!imageModels.length && <p className="mt-3 text-xs leading-5 text-muted-foreground">在后台生成新版本，完成后可在「版本」中查看。</p>}
      {jobId && <JobLink jobId={jobId} />}
    </section>
  </div>

  const toolFooter = tool === 'adjust' ? <>
    <Button size="sm" variant={autosave.dirty ? 'default' : 'outline'} className="w-full" onClick={() => void autosave.flush()}
      disabled={!autosave.dirty || saveStatus === 'saving' || historyBusy}>
      <Save className="size-3.5" />保存到当前版本
    </Button>
    <p className="mt-2 text-center text-[11px] leading-4 text-muted-foreground">
      {activeVersion && !activeVersion.isCurrent ? '调整将自动保存。点「应用到画布」切换画布图片。' : '停止调整后自动保存，可在历史中撤销。'}
    </p>
  </> : tool === 'retouch' ? <Button size="sm" className="w-full" onClick={retouchPortrait} disabled={!activeVersion || historyBusy || (!smoothing && !brighten)}>
    {retouching ? <LoaderCircle className="size-4 animate-spin" /> : <WandSparkles className="size-4" />}{retouching ? '正在处理…' : '磨皮并保存新版本'}
  </Button> : tool === 'ai' && <Button size="sm" onClick={createVersion} disabled={!prompt.trim() || !modelId || historyBusy || !activeVersion} className="w-full">
    {submittingVersion ? <><LoaderCircle className="size-4 animate-spin" />正在提交…</> : <><Sparkles className="size-4" />生成新版本</>}
  </Button>

  const name = editorTools.find(item => item.id === tool)?.name ?? '图像尺寸'
  const title = artwork.prompt.trim() || '未命名图片'
  const currentNumber = tool === 'layers' ? layerVersionNumber : activeVersion?.versionNumber
  const versionHistory = panel === 'versions' && <div className="editor-versions" aria-label="图片版本">
    <h3>图片版本</h3>
    {versions.map(version => <button key={version.id} type="button" disabled={historyBusy} aria-pressed={version.id === activeVersionId} onClick={() => viewVersion(version.id)}>
      <img src={artworkThumbnail(version.src, 96)} loading="lazy" decoding="async" alt="" className="size-11 shrink-0 rounded-md bg-slate-100 object-cover" />
      <span className="min-w-0 flex-1">
        <span className="block font-semibold">V{version.versionNumber}</span>
        <span className="mt-1 block truncate text-[11px] text-muted-foreground">{versionDate.format(version.createdAt)}</span>
      </span>
      {version.isCurrent && <span className="flex items-center gap-1 whitespace-nowrap text-[11px] font-medium text-emerald-700"><Check className="size-3.5" />画布当前</span>}
    </button>)}
    {!versions.length && <p className="py-2 text-xs text-muted-foreground">{loading ? '正在读取版本…' : '暂无版本'}</p>}
  </div>
  const editingHistory = history || historyLoading
    ? <EditorHistoryPanel history={history} disabled={historyBusy} onGoTo={cursor => void navigateHistory(cursor)} />
    : <p className="py-2 text-xs text-slate-600">编辑历史暂不可用</p>

  return <div className="image-workbench" aria-label="图片编辑器">
    <header className="editor-titlebar drag-region">
      <div className="editor-navigation">
        <Button variant="ghost" aria-label="返回画布" title="返回画布" className="editor-back no-drag" disabled={historyBusy}
          onClick={async () => { if (await beforeLeave() !== false) onClose() }}><ChevronLeft className="size-[18px]" /><span>画布</span></Button>
        <div className="editor-history-actions no-drag" role="group" aria-label="编辑历史操作">
          <Button variant="ghost" size="icon" aria-label="撤销" title="撤销（⌘Z 或 Ctrl+Z）"
            disabled={historyBusy || (!history?.cursor && !autosave.dirty)} onClick={() => history && void navigateHistory(history.cursor - 1, true)}><Undo2 className="size-[17px]" /></Button>
          <Button variant="ghost" size="icon" aria-label="重做" title="重做（⌘⇧Z 或 Ctrl+Shift+Z）"
            disabled={historyBusy || autosave.dirty || !history || history.cursor >= history.entries.length - 1}
            onClick={() => history && void navigateHistory(history.cursor + 1)}><Redo2 className="size-[17px]" /></Button>
          <Button variant="ghost" size="icon" aria-label="历史面板" title="历史面板"
            aria-pressed={panel === 'history'} onClick={() => setPanel(current => current === 'history' ? (tool === 'layers' ? 'layers' : 'properties') : 'history')}>
            <History className="size-[17px]" />
          </Button>
        </div>
        <ImageJobButton />
      </div>
      <div className="editor-title">
        <h1 title={title}>{title}</h1>
        <div className="editor-title-detail">
          {currentNumber && <span>V{currentNumber}</span>}
          <span role="status" aria-live="polite">
            {saveStatus === 'failed' ? <span className="text-red-700">保存失败</span>
              : saveStatus === 'saving' || editCommitting ? '正在保存…'
                : saveStatus === 'dirty' ? '待保存' : saveStatus === 'saved' ? '已保存' : ''}
          </span>
        </div>
      </div>
      <div ref={setActionBar} className="editor-actions no-drag">
        {simpleTool && <>
          {activeVersion && !activeVersion.isCurrent && <Button size="sm" variant="outline" onClick={applyVersion} disabled={historyBusy} aria-label="应用到画布" title="应用到画布">
            {applying ? <LoaderCircle className="size-3.5 animate-spin" /> : <Check className="size-3.5" />}应用到画布</Button>}
          <select aria-label="导出格式" value={format} onChange={event => setFormat(event.target.value as typeof format)}>
            <option value="png">PNG</option><option value="jpeg">JPEG</option><option value="webp">WebP</option>
          </select>
          <Button size="sm" aria-label="导出图片" onClick={save} disabled={loading || !canvasReady || historyNavigating}><Download className="size-4" />导出图片</Button>
        </>}
      </div>
    </header>
    {saveError && <div role="alert" className="flex shrink-0 flex-wrap items-center gap-2 border-b bg-red-50 px-4 py-2 text-xs text-red-700">
      <span className="min-w-0 flex-1 break-words">{saveError}</span>
      <Button variant="outline" size="sm" disabled={historyBusy} onClick={() => void retrySave()}>重试保存</Button>
      <Button variant="ghost" size="sm" disabled={historyBusy} onClick={() => {
        if (window.confirm('放弃尚未保存的调整并返回画布？')) { autosave.discard(); onClose() }
      }}>放弃未保存的调整</Button>
    </div>}
    {closeBlocked && <p role="status" className="border-b bg-amber-50 px-4 py-2 text-xs text-amber-900">操作尚未完成，请稍后再关闭窗口。</p>}
    {historyError && <p className="shrink-0 border-b bg-red-50 px-4 py-2 text-xs text-red-700" role="alert">{historyError}</p>}
    <EditorInspector.Provider value={{ panel, openPanel, versions: versionHistory, history: editingHistory, actionBar, canOpenLayers: Boolean(activeVersion) && !historyBusy }}>
      <div className="editor-workspace">
        <nav className="editor-tools" aria-label="图片编辑工具">
          {toolGroups.map(group => <div key={group.title} className="editor-tool-group" role="group" aria-label={group.title}>
            <div className="editor-tool-heading" aria-hidden="true">{group.title}</div>
            {group.tools.map(({ id, label, name, icon: Icon }) => <button key={id} type="button"
              aria-pressed={tool === id || (tool === 'size' && id === 'adjust')} aria-label={name}
              title={id === 'crop' ? '黄金构图裁剪' : name}
              disabled={historyBusy || (id !== 'adjust' && !activeVersion) || (id === 'grade' && !history)} onClick={() => void openTool(id)}>
              <Icon className="size-[18px]" aria-hidden="true" />
              <span className="editor-tool-long">{name}</span><span className="editor-tool-short">{label}</span>
            </button>)}
          </div>)}
        </nav>
        <div className="min-h-0 min-w-0 flex-1">
          <div className={simpleTool || (!activeWorkspace && tool !== 'layers' && tool !== 'size') ? 'h-full' : 'hidden'}>
            <EditorToolSurface name={name} options={simpleTool && <>
              <div className="editor-view-modes" role="group" aria-label="预览大小">
                <button type="button" aria-pressed={!actualSize} onClick={() => setActualSize(false)}>适合窗口</button>
                <button type="button" aria-pressed={actualSize} onClick={() => setActualSize(true)}>100%</button>
              </div>
              {tool === 'adjust' && <Button size="sm" variant="ghost" disabled={historyBusy} onClick={() => patch(initial)}><RotateCcw className="size-3.5" />重置</Button>}
            </>}
              properties={simpleTool ? toolProperties : <p className="text-xs text-muted-foreground">{openingWorkspace ? '正在读取编辑配方…' : '点工具重新加载'}</p>}
              footer={(message || toolFooter) && <>
                {message && <p role="status" className="max-h-16 overflow-auto break-words text-xs leading-5 text-muted-foreground">{message}</p>}
                {toolFooter}
              </>}
              status={<>
                {canvasReady && rendered && <><span>{rendered.width} × {rendered.height} px</span><span>{actualSize ? '100%' : '适合窗口'}</span></>}
                {panel === 'versions' && message && <span role="status" className="truncate" title={message}>{message}</span>}
              </>}>
              <div className={actualSize ? 'absolute inset-0 overflow-auto' : 'flex h-full w-full items-center justify-center'}>
                <div className={actualSize ? 'grid min-h-full min-w-full w-max place-items-center p-5' : 'flex h-full w-full items-center justify-center'}>
                  <canvas ref={canvas} className={`checkerboard block rounded-sm shadow-xl ${actualSize ? 'max-w-none' : 'max-h-full max-w-full object-contain'}`} aria-label="图片" />
                </div>
              </div>
              {(loading || openingWorkspace && !simpleTool) && <div className="absolute inset-0 flex items-center justify-center bg-white/60" role="status" aria-label="正在加载"><LoaderCircle className="size-6 animate-spin text-blue-600" /></div>}
            </EditorToolSurface>
          </div>
          {photoTools.map(mode => {
            const workspace = workspaces[mode]
            if (!workspace || workspace.selectedId !== activeVersionId) return null
            const props = { artworkId: artwork.id, versionId: workspace.versionId, versionNumber: workspace.versionNumber,
              onSaved: onPhotoEditSaved, saveDisabled: historyNavigating, onSavingChange: setEditCommitting }
            return <div key={mode + ':' + workspace.versionId} className={tool === mode ? 'h-full' : 'hidden'}>
              {mode === 'crop' ? <PhotoCropEditor {...props} initialBox={workspace.initialBox} initialAngle={workspace.initialAngle} /> : <LocalPhotoEditor {...props} mode={mode} recipe={workspace.recipe}
                onSelectionChange={tool === mode ? setPhotoSelection : undefined}
                savedImage={mode === 'grade' ? activeVersion : undefined}
                currentDirty={mode === 'grade' && autosave.dirty} savingCurrent={saveStatus === 'saving'}
                onSaveCurrent={mode === 'grade' ? () => void autosave.flush() : undefined}
                onGradeChange={tool === 'grade' && mode === 'grade' ? operations =>
                  schedule({ type: 'grade', sourceVersionId: workspace.versionId, operations }) : undefined} />}
            </div>
          })}
          {tool === 'size' && activeVersion && <PhotoSizeEditor key={`${sizeMode}:${activeVersion.id}`} artworkId={artwork.id}
            versionId={activeVersion.id} mode={sizeMode} disabled={historyNavigating} onClose={() => void openTool('adjust')}
            onSaved={onPhotoEditSaved} onSavingChange={setEditCommitting} />}
          {layerSeedId && <div className={tool === 'layers' ? 'h-full' : 'hidden'}>
            <ImageLayerEditor active={tool === 'layers'} artwork={artwork} versionId={layerSeedId} versionNumber={layerVersionNumber} models={models} photoSelection={photoSelection} onInspectorChange={reportLayer}
              historyNavigating={historyNavigating} historyNavigation={historyNavigation} onBusyChange={setEditCommitting} onSourceChange={setLayerSourceId} />
          </div>}
        </div>
      </div>
    </EditorInspector.Provider>
  </div>
}

function Control({ name, value, onChange, max = 200 }: { name: string; value: number; max?: number; onChange(value: number): void }) {
  return <div className="editor-control">
    <div className="flex justify-between"><span>{name}</span><span className="tabular-nums text-muted-foreground">{value}%</span></div>
    <Slider aria-label={name} min={0} max={max} step={1} value={[value]} onValueChange={next => onChange(next[0])} />
  </div>
}

function draw(img: HTMLImageElement, canvas: HTMLCanvasElement, adjustment: Adjustments, maxEdge = Infinity) {
  const turns = ((adjustment.rotation % 360) + 360) % 360
  const swap = turns === 90 || turns === 270
  const width = swap ? img.naturalHeight : img.naturalWidth
  const height = swap ? img.naturalWidth : img.naturalHeight
  const ratio = Math.min(1, maxEdge / Math.max(width, height))
  const w = Math.max(1, Math.round(width * ratio))
  const h = Math.max(1, Math.round(height * ratio))
  if (canvas.width !== w) canvas.width = w
  if (canvas.height !== h) canvas.height = h
  const context = canvas.getContext('2d')!
  context.clearRect(0, 0, canvas.width, canvas.height)
  context.save()
  context.translate(canvas.width / 2, canvas.height / 2)
  context.scale(w / width, h / height)
  context.rotate(adjustment.rotation * Math.PI / 180)
  context.scale(adjustment.flipX ? -1 : 1, adjustment.flipY ? -1 : 1)
  if (adjustment.brightness !== 100 || adjustment.contrast !== 100 || adjustment.saturation !== 100) {
    context.filter = adjustmentFilter(adjustment)
  }
  context.drawImage(img, -img.naturalWidth / 2, -img.naturalHeight / 2)
  context.restore()
  return { width, height }
}
