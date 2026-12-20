import { useEffect, useRef, useState, type CSSProperties } from 'react'
import { ImageOff, Layers3 } from 'lucide-react'
import { createDesignThumbnails } from '@/lib/design-thumbnails'
import type { DesignSummary } from '@/lib/design'

type Props = Pick<DesignSummary, 'designId' | 'revision'> & {
  className: string
  style?: CSSProperties
  paused?: boolean
  compact?: boolean
}

const subscribe = createDesignThumbnails((id, revision) => window.studio.getDesignThumbnail(id, revision))
const visibility = new WeakMap<Element, (visible: boolean) => void>()
let observer: IntersectionObserver

export function DesignThumbnail({ designId, revision, className, style, paused, compact }: Props) {
  const frame = useRef<HTMLSpanElement>(null)
  const [preview, setPreview] = useState<{ id: string; revision: number; url: string }>()
  const url = preview?.id === designId && preview.revision === revision ? preview.url : undefined

  useEffect(() => {
    if (paused) return
    const node = frame.current!
    let cancel: (() => void) | undefined
    observer ??= new IntersectionObserver(entries => {
      for (const entry of entries) visibility.get(entry.target)?.(entry.isIntersecting)
    })
    visibility.set(node, visible => {
      if (visible) cancel ??= subscribe(designId, revision, url => setPreview({ id: designId, revision, url }))
      else {
        cancel?.()
        cancel = undefined
        setPreview(undefined)
      }
    })
    observer.observe(node)
    return () => {
      observer.unobserve(node)
      visibility.delete(node)
      cancel?.()
    }
  }, [designId, revision, paused])

  return <span ref={frame} className={className} style={style}>
    {url ? <img src={url} alt="" draggable={false} decoding="async" className="size-full min-h-0 min-w-0 object-contain" />
      : url === '' ? <span className="flex items-center gap-1 text-xs"><ImageOff className="size-4" />{!compact && '无法预览'}</span>
      : <Layers3 className="size-4 text-muted-foreground" />}
  </span>
}
