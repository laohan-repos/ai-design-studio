import { useId, useLayoutEffect, useRef, type ReactNode } from 'react'
import { X, type LucideIcon } from 'lucide-react'
import { Button } from './ui/button'
import '../settings.css'

type Props = {
  title: string
  icon: LucideIcon
  closeLabel: string
  busy: boolean
  compact?: boolean
  destructive?: boolean
  onClose(): void
  children: ReactNode
}

export function SettingsSheet({ title, icon: Icon, closeLabel, busy, compact, destructive, onClose, children }: Props) {
  const titleId = useId()
  const dialog = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const sheet = dialog.current!
    sheet.showModal()
    // React's autoFocus runs while the native dialog is still hidden.
    sheet.querySelector<HTMLElement>('[data-autofocus="true"]')?.focus()
    return () => sheet.close()
  }, [])

  return <dialog ref={dialog} role={destructive ? 'alertdialog' : 'dialog'} aria-modal="true" aria-labelledby={titleId}
    className={`settings-sheet no-drag ${compact ? 'settings-compact' : ''}`}
    onCancel={event => { event.preventDefault(); if (!busy) onClose() }}
    onKeyDown={event => event.stopPropagation()}
    onMouseDown={event => { if (!busy && event.target === event.currentTarget) onClose() }}>
    <div className="settings-layout">
      <header className="settings-header">
        <Icon aria-hidden="true" className={`size-[18px] ${destructive ? 'text-destructive' : 'text-primary'}`} />
        <h2 id={titleId} className="flex-1 text-[15px] font-semibold">{title}</h2>
        <Button type="button" variant="ghost" size="icon" aria-label={closeLabel} onClick={onClose} disabled={busy}
          className="size-7 rounded-full text-muted-foreground"><X className="size-4" /></Button>
      </header>
      {children}
    </div>
  </dialog>
}
