import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ChevronLeft, CopyPlus, Hand, LockKeyhole, Redo2, Undo2 } from 'lucide-react'
import type { ModelConfig } from '@/types'
import type { DesignSummary } from '@/lib/design'
import type { PhotoMask } from '@/lib/photo-edits'
import { designStudio } from '@/lib/design-studio'
import type { EditorHistory } from '@/lib/editor-history'
import { Button } from './ui/button'
import { DesignCandidates } from './DesignCandidates'
import { ImageJobButton } from './ImageJobs'
import { EditorHistoryPanel } from './EditorHistoryPanel'
import { EditorInspector, type EditorPanel } from './EditorToolSurface'
import { ImageLayerEditor } from './PosterEditor'
import { PosterSession } from './PosterSession'

type Props = {
  design: DesignSummary
  models: ModelConfig[]
  fromCanvas?: boolean
  onClose(): void
  onDuplicate(revision: number): void
}

export function DesignEditor(props: Props) {
  // A copy can open directly from the original. Drop previews, gestures,
  // history and pending stroke state even if both use the same source pixels.
  return <DesignWorkspace key={props.design.designId} {...props} />
}

function DesignWorkspace({ design, models, onClose, onDuplicate, fromCanvas }: Props) {
  const { designId, sourceArtworkId, sourceVersionId, canvasId, name } = design
  const [panel, setPanel] = useState<EditorPanel>('layers')
  const [actionBar, setActionBar] = useState<HTMLDivElement | null>(null)
  const [history, setHistory] = useState<EditorHistory>()
  const latest = useRef<EditorHistory>()
  const navigationPending = useRef(false)
  const [navigation, setNavigation] = useState<{ revision: number; view: 'poster' }>()
  const [navigating, setNavigating] = useState(false)
  const [commit, setCommit] = useState<{ layerId?: string }>()
  const committing = Boolean(commit)
  const onBusyChange = useCallback((active: boolean, layerId?: string) => {
    setCommit(active ? { layerId } : undefined)
  }, [])
  const [gesturing, setGesturing] = useState(false)
  const [previewing, setPreviewing] = useState(false)
  const [closeBlocked, setCloseBlocked] = useState(false)
  const [manual, setManual] = useState(false)
  const [inspector, setInspector] = useState<{ layerId: string; pending: boolean; tool: string; selection?: PhotoMask }>()
  const [pointerDown, setPointerDown] = useState(false)
  const [sortingLayers, setSortingLayers] = useState(false)
  const [comparing, setComparing] = useState(false)
  const [resolving, setResolving] = useState(false)
  const [error, setError] = useState('')
  const busy = navigating || committing || gesturing || previewing || resolving

  const session = useMemo(() => ({
    designId, navigationRevision: navigation?.revision, studio: designStudio,
    onGestureChange: setGesturing, onPreviewChange: setPreviewing,
    onInspectorChange: (layerId: string, pending: boolean, tool: string, selection?: PhotoMask) =>
      setInspector({ layerId, pending, tool, selection })
  }), [designId, navigation?.revision])
  const exclusiveTool = inspector?.tool === 'image_size' || inspector?.tool === 'canvas_size'
  // The pixel and mask editors remain on one layer until their save queue
  // drains. A layer-list action can instead target a different layer.
  const localEditor = inspector?.tool.startsWith('pixel_') || inspector?.tool.startsWith('mask_')
  const committingLayer = commit && (commit.layerId ?? (localEditor ? inspector?.layerId : undefined))
  const editingLayer = inspector?.pending || pointerDown || gesturing || previewing ? inspector?.layerId : undefined
  const pendingLayerId = committingLayer ?? editingLayer
  const exclusiveCommit = committing && (!committingLayer || Boolean(editingLayer && committingLayer !== editingLayer))
  const designExclusive = exclusiveTool || navigating || exclusiveCommit || sortingLayers || comparing || !history || !inspector
  const designBusy = designExclusive || manual || !!pendingLayerId
  useLayoutEffect(() => {
    window.studio.updateEditorContext({ canvasId, editingDesignId: designId, selectedDesignIds: [designId],
      selectedArtworkIds: [], designBusy, designExclusive, manualTakeover: manual, pendingLayerId,
      activeLayerId: inspector?.layerId, activeTool: inspector?.tool, selection: inspector?.selection,
      editorRevision: history?.revision })
  }, [canvasId, designId, designBusy, designExclusive, manual, pendingLayerId, inspector, history?.revision])
  useLayoutEffect(() => {
    const end = () => setPointerDown(false)
    window.addEventListener('pointerup', end, true)
    window.addEventListener('pointercancel', end, true)
    window.addEventListener('blur', end)
    return () => {
      window.removeEventListener('pointerup', end, true)
      window.removeEventListener('pointercancel', end, true)
      window.removeEventListener('blur', end)
    }
  }, [])
  const accept = useCallback((next: EditorHistory, navigate = false) => {
    if (next.artworkId !== designId || (latest.current && next.revision <= latest.current.revision)) return
    latest.current = next
    setHistory(next)
    setError('')
    if (navigate) setNavigation({ revision: next.revision, view: 'poster' })
  }, [designId])

  useEffect(() => {
    let closed = false
    const unsubscribe = designStudio.onMcpWorkspaceChanged(change => {
      if (change.type === 'editor_history_changed') accept(change.history, change.reason === 'navigate')
    })
    void designStudio.getEditorHistory(designId).then(value => {
      if (!closed) accept(value)
    }).catch(() => {
      if (!closed && !latest.current) setError('无法读取设计稿历史，请重新打开设计稿。')
    })
    return () => { closed = true; unsubscribe() }
  }, [accept, designId])

  const goTo = useCallback(async (cursor: number) => {
    const current = latest.current
    if (busy || navigationPending.current || !current || cursor === current.cursor || cursor < 0 || cursor >= current.entries.length) return
    navigationPending.current = true
    setNavigating(true)
    setError('')
    try {
      accept(await designStudio.navigateEditorHistory(designId, current.revision, cursor), true)
    } catch (cause) {
      try { accept(await designStudio.getEditorHistory(designId)) }
      catch { /* Keep the last visible history until the next successful read. */ }
      setError(cause instanceof Error ? cause.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '') : '切换设计稿历史失败')
    } finally {
      navigationPending.current = false
      setNavigating(false)
    }
  }, [accept, busy, designId])

  useLayoutEffect(() => {
    function shortcut(event: KeyboardEvent) {
      if (event.defaultPrevented || event.isComposing || event.altKey || !(event.metaKey || event.ctrlKey)) return
      const key = event.key.toLowerCase()
      if (key !== 'z' && !(event.ctrlKey && key === 'y' && !event.shiftKey)) return
      if (event.target instanceof HTMLElement && (event.target.isContentEditable ||
        event.target.closest('dialog, textarea, input:not([type="range"]):not([type="checkbox"]):not([type="radio"])'))) return
      event.preventDefault()
      if (!event.repeat && latest.current) void goTo(latest.current.cursor + (key === 'z' && !event.shiftKey ? -1 : 1))
    }
    window.addEventListener('keydown', shortcut)
    return () => window.removeEventListener('keydown', shortcut)
  }, [goTo])

  useLayoutEffect(() => {
    if (!busy) setCloseBlocked(false)
    return window.studio.onFlushEdits(async () => {
      if (busy) setCloseBlocked(true)
      return !busy
    })
  }, [busy])

  const backLabel = fromCanvas ? '返回画布' : '返回设计稿列表'
  return <div className="image-workbench design-workbench" aria-label="设计稿编辑器" onPointerDownCapture={() => setPointerDown(true)}
    onDragStartCapture={() => setSortingLayers(true)} onDragEndCapture={() => setSortingLayers(false)} onDropCapture={() => setSortingLayers(false)}>
    <header className="editor-titlebar drag-region">
      <div className="editor-navigation">
        <Button variant="ghost" className="editor-back no-drag" aria-label={backLabel} title={backLabel}
          disabled={busy} onClick={onClose}><ChevronLeft className="size-[18px]" /><span>{fromCanvas ? '画布' : '设计稿'}</span></Button>
        <div className="editor-history-actions no-drag" role="group" aria-label="编辑历史操作">
          <Button variant="ghost" size="icon" aria-label="撤销" title="撤销（⌘Z 或 Ctrl+Z）" disabled={busy || !history?.cursor}
            onClick={() => history && void goTo(history.cursor - 1)}><Undo2 className="size-[17px]" /></Button>
          <Button variant="ghost" size="icon" aria-label="重做" title="重做（⌘⇧Z 或 Ctrl+Shift+Z）"
            disabled={busy || !history || history.cursor >= history.entries.length - 1}
            onClick={() => history && void goTo(history.cursor + 1)}><Redo2 className="size-[17px]" /></Button>
        </div>
        <Button variant="ghost" size="sm" className="design-copy no-drag" aria-label="复制设计稿" title="复制设计稿"
          disabled={busy || !history} onClick={() => history && onDuplicate(history.revision)}>
          <CopyPlus className="size-4" /><span>复制设计稿</span>
        </Button>
        <Button variant="ghost" size="sm" className="design-takeover no-drag" aria-pressed={manual}
          aria-label={manual ? '恢复 AI 编辑' : '手动接管'} onClick={() => setManual(value => !value)}
          title={manual ? '允许 AI 继续编辑已保存的设计稿' : '暂停 AI 修改本稿，直到恢复或退出编辑器'}>
          {manual ? <LockKeyhole className="size-4" /> : <Hand className="size-4" />}
          <span>{manual ? '恢复 AI 编辑' : '手动接管'}</span>
        </Button>
        <ImageJobButton />
      </div>
      <div className="editor-title">
        <h1 title={name}>{name}</h1>
        <div className="editor-title-detail" role="status">
          {committing ? '正在处理…' : navigating ? '正在切换…' : previewing ? '生成预览中'
            : manual ? '已暂停 AI 修改本稿' : inspector?.pending || gesturing ? '手动调整中' : '独立设计稿'}
        </div>
      </div>
      <div ref={setActionBar} className="editor-actions no-drag">
        <DesignCandidates design={design} revision={history?.revision} pending={!!inspector?.pending || exclusiveTool}
          open={comparing} onOpenChange={setComparing} busy={busy} onSavingChange={setResolving} />
      </div>
    </header>
    {closeBlocked && <p role="status" className="border-b bg-amber-50 px-4 py-2 text-xs text-amber-900">操作尚未完成，请稍后再关闭窗口。</p>}
    {error && <p role="alert" className="shrink-0 border-b bg-red-50 px-4 py-2 text-xs text-red-700">{error}</p>}
    <PosterSession.Provider value={session}>
      <EditorInspector.Provider value={{ panel, openPanel: setPanel, actionBar, canOpenLayers: true,
        history: <EditorHistoryPanel history={history} disabled={busy} onGoTo={goTo} /> }}>
        <div className="min-h-0 min-w-0 flex-1">
          <ImageLayerEditor artwork={{ id: sourceArtworkId, canvasId }} versionId={sourceVersionId} models={models}
            historyNavigating={navigating} historyNavigation={navigation} onBusyChange={onBusyChange} />
        </div>
      </EditorInspector.Provider>
    </PosterSession.Provider>
  </div>
}
