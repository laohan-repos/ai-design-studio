import { useEffect, useRef } from 'react'
import { Blend, Check, Crop, Image, Layers3, LoaderCircle, Palette, PanelsTopLeft, SlidersHorizontal } from 'lucide-react'
import type { EditorHistory } from '@/lib/editor-history'

const historyIcons = { initial: Image, layers: Layers3, mask: Blend, crop: Crop, grade: Palette, photo: SlidersHorizontal, apply: PanelsTopLeft }

export function EditorHistoryPanel({ history, disabled, onGoTo }: {
  history?: EditorHistory
  disabled: boolean
  onGoTo(index: number): void
}) {
  const active = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    active.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [history?.revision])

  if (!history) return <div className="flex items-center gap-2 py-2 text-xs text-muted-foreground" role="status">
    <LoaderCircle className="size-4 animate-spin text-primary" />正在读取历史
  </div>

  return <div className="editor-history">
    <div className="flex justify-between">
      <h3>编辑历史</h3>
      <span className="text-xs tabular-nums text-muted-foreground">{history.cursor + 1} / {history.entries.length}</span>
    </div>
    <ol aria-label="编辑历史" className="space-y-0.5">
      {history.entries.map((entry, index) => {
        const current = index === history.cursor
        const Icon = historyIcons[entry.kind]
        return <li key={index}>
          <button type="button" ref={current ? active : undefined} aria-current={current ? 'step' : undefined}
            disabled={disabled || current} onClick={() => onGoTo(index)}
            className={index > history.cursor ? 'text-muted-foreground' : undefined}>
            <Icon className="size-4 shrink-0" aria-hidden="true" />
            <span className="min-w-0 flex-1 break-words">{entry.label}</span>
            {entry.actor && <span className={`shrink-0 rounded px-1.5 py-0.5 text-[11px] font-medium ${entry.actor === 'ai'
              ? 'bg-violet-100 text-violet-800' : 'bg-slate-200/80 text-slate-700'}`}>
              {entry.actor === 'ai' ? 'AI' : '用户'}
            </span>}
            {current && <Check className="size-3.5 shrink-0" aria-hidden="true" />}
          </button>
        </li>
      })}
    </ol>
  </div>
}
