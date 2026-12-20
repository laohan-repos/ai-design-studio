import { useLayoutEffect, useState } from 'react'
import type { PosterMaskLayerId } from '@/lib/poster'
import { brushRasterState, type BrushState } from '@/lib/poster-strokes'
import { usePosterGesture } from './PosterSession'

type Load<T> = (studio: PosterBridge, artworkId: string, layerId: PosterMaskLayerId, revision: number, current: () => boolean) => Promise<T | undefined>

async function decode(src: string) {
  const image = new Image()
  image.src = src
  await image.decode()
  return image
}

export async function loadMask(studio: PosterBridge, artworkId: string, layerId: PosterMaskLayerId, revision: number, current: () => boolean) {
  const preview = await studio.getPosterLayerMaskPreview(artworkId, layerId, revision)
  if (!current()) return
  const [sourceImage, maskImage] = await Promise.all([decode(preview.source), decode(preview.mask)])
  return { ...preview, sourceImage, maskImage }
}

export async function loadPixels(studio: PosterBridge, artworkId: string, layerId: PosterMaskLayerId, revision: number, current: () => boolean) {
  const view = await studio.inspectPosterLayerPixels({ artworkId, layerId, revision })
  if (!current()) return
  return { ...view, image: await decode(view.src) }
}

// A series of local strokes uses the canvas's working raster until idle.
// Decode the authoritative replacement before swapping it in, never mid-stroke.
export function usePosterBrushView<T extends { revision: number }>(
  load: Load<T>, artworkId: string, layerId: PosterMaskLayerId, revision: number, layerKey: string, active: boolean, brush: BrushState
) {
  const [loaded, setLoaded] = useState<{ view: T; failures: number; layerKey: string }>()
  const [error, setError] = useState('')
  const [drawing, setDrawing] = useState(false)
  const { saving, failures } = brush
  // A different layer may have changed while this brush was down. Keep the
  // working raster and pointer capture if this layer still has the same data.
  const state = brushRasterState(loaded, brush, layerKey)
  const ready = state === 'ready'
  const local = state === 'working'
  const studio = usePosterGesture(drawing)
  useLayoutEffect(() => {
    if (!active || ready || saving || (local && drawing)) return
    let current = true
    const timer = setTimeout(async () => {
      setError('')
      try {
        const view = await load(studio, artworkId, layerId, revision, () => current)
        if (current && view?.revision === revision) setLoaded({ view, failures, layerKey })
      } catch (cause) {
        if (!current) return
        setLoaded(undefined)
        setError(cause instanceof Error ? cause.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '') : '无法读取图层预览')
      }
    }, local ? 140 : 0)
    return () => { current = false; clearTimeout(timer) }
  }, [active, studio, artworkId, drawing, failures, layerId, layerKey, load, local, ready, revision, saving])
  const canDraw = active && state !== 'stale'
  return { view: loaded?.view, error, ready, canDraw, drawing, setDrawing }
}
