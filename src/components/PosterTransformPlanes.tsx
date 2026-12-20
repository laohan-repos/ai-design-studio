import { memo, useEffect, useRef, useState } from 'react'
import type { PosterBox, PosterDocument, PosterImage, PosterOutput, PosterTransformPlanes, PosterTransformPreview } from '@/lib/poster'
import { layerPlacement, layerSourcePlacement } from '@/lib/poster-preview'
import { usePosterGesture } from './PosterSession'

type LayerId = PosterTransformPreview['layerId']
type Planes = PosterTransformPlanes & { key: string }
type Props = {
  poster: PosterDocument
  preview: PosterImage
  size: PosterOutput['size']
  layerId?: LayerId
  bounds?: PosterBox
  rotation: number
  opacity: number
  dragging: boolean
}

// Fetch once per selection, then slide a single texture between two stationary
// composites. A fast drag may start before the textures arrive. Keep the
// committed preview and moving handles visible until all textures are ready.
export const TransformPreview = memo(function TransformPreview({ poster, preview, size, layerId, bounds, rotation, opacity, dragging }: Props) {
  const studio = usePosterGesture(dragging)
  const { artworkId } = poster
  const { revision } = preview
  const [planes, setPlanes] = useState<Planes>()
  const key = JSON.stringify([artworkId, revision, size, layerId])
  const prepareNow = useRef<() => void>()

  useEffect(() => {
    if (!layerId) { setPlanes(undefined); return }
    let current = true
    const prepare = async () => {
      clearTimeout(timer)
      prepareNow.current = undefined
      try {
        const result = await studio.getPosterTransformPlanes(artworkId, size, { revision, layerId })
        if (!current || result.revision !== revision) return
        await Promise.all([result.under, result.layer, result.over].map(src => {
          if (!src) return
          const image = new Image()
          image.src = src
          return image.decode()
        }))
        if (current) setPlanes({ ...result, key })
      } catch {
        // A new revision, canceled selection, or failed preview must never
        // block the actual edit. The saved result is always rendered afresh.
        if (current) setPlanes(undefined)
      }
    }
    const timer = setTimeout(prepare, 60)
    prepareNow.current = prepare
    return () => { current = false; clearTimeout(timer); prepareNow.current = undefined }
  }, [studio, artworkId, key, revision, layerId, size])

  // Skip the selection debounce when a gesture starts immediately.
  useEffect(() => { if (dragging) prepareNow.current?.() }, [dragging, key])

  const current = planes?.key === key ? planes : undefined
  const show = Boolean(current && bounds && dragging)
  const subject = layerId === 'subject' ? poster.subject : undefined
  const shadow = poster.shadow
  return <div className="checkerboard pointer-events-none absolute inset-0 overflow-hidden rounded-sm shadow-xl">
    <img alt="图层合成预览" src={preview.src} draggable={false}
      className="absolute inset-0 block size-full" style={{ visibility: show ? 'hidden' : 'visible' }} />
    {current && bounds && <div aria-hidden="true" className="absolute inset-0" style={{ visibility: show ? 'visible' : 'hidden' }}>
      <img src={current.under} alt="" className="absolute inset-0 size-full" />
      <div className="absolute inset-0 origin-top-left" style={{ transform: layerPlacement(poster, bounds, rotation), willChange: show ? 'transform' : undefined }}>
        {subject && shadow.visible && shadow.opacity > 0 && <div className="absolute" style={{
          left: '-12%', top: '98%', width: '124%', height: `${Math.max(13, 400 * poster.height / (bounds.height * preview.height))}%`,
          transform: 'translateY(-50%)', opacity: opacity * shadow.opacity,
          background: `radial-gradient(ellipse closest-side, ${shadow.color}, ${shadow.color}00)`
        }} />}
        <img src={current.layer} alt="" className="absolute max-w-none" style={{
          ...layerSourcePlacement(current.sourceBox), opacity,
          filter: subject && (subject.brightness !== 100 || subject.saturation !== 100)
            ? `brightness(${subject.brightness}%) saturate(${subject.saturation}%)` : undefined
        }} />
      </div>
      {current.over && <img src={current.over} alt="" className="absolute inset-0 size-full" />}
    </div>}
  </div>
})
