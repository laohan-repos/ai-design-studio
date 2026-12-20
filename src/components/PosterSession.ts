import { createContext, useContext, useLayoutEffect } from 'react'
import type { PhotoMask } from '@/lib/photo-edits'

export type PosterInspectorChange = (layerId: string, pending: boolean, tool: string, selection?: PhotoMask) => void

// Independent designs share the layer tools, but their document and history
// never use the source picture's default poster API.
export const PosterSession = createContext<{
  designId: string
  navigationRevision?: number
  studio: PosterBridge
  onGestureChange(active: boolean): void
  onPreviewChange(active: boolean): void
  onInspectorChange: PosterInspectorChange
} | null>(null)

// Exactly one surface owns the live layer context. The parent inspector
// yields to a mask/pixel editor until that editor closes.
export function usePosterInspector(active: boolean, report: PosterInspectorChange | undefined,
  layerId: string, pending: boolean, tool: string, selection?: PhotoMask) {
  useLayoutEffect(() => {
    if (active) report?.(layerId, pending, tool, selection)
  }, [active, report, layerId, pending, tool, selection])
}

// Gestures precede the save queue. Protect them from a keyboard undo, copy,
// or window close while the changing pixels still exist only in the UI.
export function usePosterGesture(active: boolean) {
  const session = useContext(PosterSession)
  useLayoutEffect(() => {
    if (!active || !session) return
    session.onGestureChange(true)
    return () => session.onGestureChange(false)
  }, [active, session])
  return session?.studio ?? window.studio
}
