import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { GitCompare, LoaderCircle, Sparkles, Trash2 } from 'lucide-react'
import type { DesignSummary } from '@/lib/design'
import type { DesignCandidate, ResolveDesignCandidate } from '@/lib/design-candidates'
import type { PosterImage } from '@/lib/poster'
import { designStudio } from '@/lib/design-studio'
import { SettingsSheet } from './SettingsSheet'
import { Button } from './ui/button'
import { Input } from './ui/input'
import './DesignCandidates.css'

type Props = {
  design: DesignSummary
  revision?: number
  pending: boolean
  busy: boolean
  open: boolean
  onOpenChange(open: boolean): void
  onSavingChange(saving: boolean): void
}

const timestamp = new Intl.DateTimeFormat('zh-CN', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' })
const errorMessage = (cause: unknown) => cause instanceof Error
  ? cause.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '') : '读取 AI 备选失败，请重试。'

export function DesignCandidates({ design, revision, pending, busy, open, onOpenChange, onSavingChange }: Props) {
  const { designId } = design
  const [items, setItems] = useState<DesignCandidate[]>([])
  const [selectedId, setSelectedId] = useState<string>()
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)
  // New conflicts arrive at the front of the list. Keep the reviewed item
  // stable until the user switches it or finishes resolving it.
  const selected = items.find(item => item.candidateId === selectedId) ?? items[0]

  useEffect(() => {
    let latest = 0
    const load = async () => {
      const request = ++latest
      try {
        const results = await window.studio.listDesignCandidates(designId)
        if (request !== latest) return
        setItems(results)
        setError('')
      } catch (cause) {
        if (request === latest) setError(errorMessage(cause))
      }
    }
    const unsubscribe = window.studio.onMcpWorkspaceChanged(change => {
      if (change.type === 'design_candidates_changed' && change.designId === designId) void load()
    })
    void load()
    return () => { latest++; unsubscribe() }
  }, [designId, attempt])

  useEffect(() => {
    if (!notice) return
    const timer = setTimeout(() => setNotice(''), 3000)
    return () => clearTimeout(timer)
  }, [notice])

  const count = items.length
  const close = () => onOpenChange(false)
  const title = count ? `查看 ${count} 份 AI 备选` : 'AI 备选'
  return <>
    <Button className="design-candidates-trigger" variant="ghost" size="sm" aria-label="AI 备选" title={title}
      aria-haspopup="dialog" aria-expanded={open} disabled={busy || !revision} data-active={!!count}
      onClick={() => { setSelectedId(items[0]?.candidateId); setNotice(''); onOpenChange(true) }}>
      <Sparkles className="size-4" /><span>AI 备选</span>
      {!!count && <b>{count > 99 ? '99+' : count}</b>}
    </Button>
    <span className="sr-only" role="status">{count ? title : ''}</span>
    {notice && createPortal(<div className="workspace-toast" role="status">{notice}</div>, document.body)}
    {open && createPortal(<SettingsSheet title="AI 备选" icon={GitCompare} busy={busy} onClose={close} closeLabel="关闭 AI 备选">
      {error ? <div className="settings-content space-y-3">
        <p role="alert" className="break-words text-red-600">{error}</p>
        <Button variant="outline" size="sm" onClick={() => setAttempt(value => value + 1)}>重试</Button>
      </div> : selected && revision ? <>
        <div className="candidate-picker">
          <select className="setting-select" aria-label="选择 AI 备选" disabled={busy} value={selected.candidateId}
            onChange={event => setSelectedId(event.target.value)}>
            {items.map((item, i) => <option key={item.candidateId} value={item.candidateId}>
              {i + 1}. {item.label} · {timestamp.format(item.createdAt)}
            </option>)}
          </select>
          <span>共 {count} 份</span>
        </div>
        <CompareCandidate key={selected.candidateId + '/' + revision} design={design} selected={selected} revision={revision}
          busy={busy} pending={pending} onSavingChange={onSavingChange} onResolved={message => {
            setItems(current => current.filter(item => item.candidateId !== selected.candidateId))
            setNotice(message)
            close()
          }} />
      </> : <div className="candidate-empty">
        <Sparkles aria-hidden="true" className="size-7 text-primary" />
        <h3>暂时没有备选</h3>
        <p>当你和 AI 同时修改同一图层时，你的修改会保留，AI 的方案会放在这里。</p>
      </div>}
    </SettingsSheet>, document.body)}
  </>
}

type CompareProps = Pick<Props, 'design' | 'busy' | 'pending' | 'onSavingChange'> & {
  selected: DesignCandidate
  revision: number
  onResolved(message: string): void
}

function CompareCandidate({ design, selected, revision, busy, pending, onSavingChange, onResolved }: CompareProps) {
  const { designId, candidateId } = selected
  const [preview, setPreview] = useState<{ current: PosterImage; candidate: PosterImage & { applyBlocked?: string } }>()
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)
  const [confirm, setConfirm] = useState<'discard' | 'duplicate'>()
  const [name, setName] = useState(() => design.name.slice(0, 70) + ' · AI 备选')

  useEffect(() => {
    let closed = false
    setError('')
    void Promise.all([designStudio.previewPoster(designId, 'current'),
      window.studio.previewDesignCandidate(designId, candidateId, revision)]).then(([current, candidate]) => {
      if (closed) return
      if (current.revision !== revision) { setError('设计稿刚刚更新，请重新比较。'); return }
      setPreview({ current, candidate })
    }).catch(cause => { if (!closed) setError(errorMessage(cause)) })
    return () => { closed = true }
  }, [candidateId, designId, revision, attempt])

  const blocked = preview?.candidate.applyBlocked
  const guidance = pending ? '当前有未提交的调整。请先关闭对比，应用修改或完成当前操作，再处理备选。'
    : confirm === 'discard' ? '丢弃后无法恢复这份备选。当前设计稿和编辑历史会保留。'
      : blocked || '你的设计稿已保留。应用备选会更新对应图层，另存新稿可同时保留两种方案。'
  async function resolve(action: ResolveDesignCandidate['action']) {
    if (busy || pending || (action !== 'discard' && !preview) || (action === 'apply' && blocked)) return
    onSavingChange(true)
    setError('')
    try {
      const saved = await window.studio.resolveDesignCandidate({ designId, candidateId, revision, action,
        ...(action === 'duplicate' ? { name: name.trim() } : {}) })
      onResolved(action === 'duplicate' ? `已在画布中另存「${saved?.name ?? name}」`
        : action === 'apply' ? '已应用 AI 备选，可在历史中撤销' : '已丢弃 AI 备选')
    } catch (cause) { setError(errorMessage(cause)) }
    finally { onSavingChange(false) }
  }

  return <>
    <div className="settings-content candidate-content">
      {preview ? <div className="candidate-comparison">
        <Preview label="当前已保存" image={preview.current} />
        <Preview label="AI 备选" image={preview.candidate} />
      </div> : !error && <p role="status" className="flex items-center justify-center gap-2 py-12">
        <LoaderCircle className="size-4 animate-spin" />正在生成对比预览…
      </p>}
      {error && <div role="alert" className="flex items-center justify-between gap-2 text-red-600">
        <span className="min-w-0 break-words">{error}</span>
        {!preview && <Button size="sm" variant="outline" onClick={() => setAttempt(value => value + 1)}>重试</Button>}
      </div>}
    </div>
    <p role="status" className="candidate-guidance">{guidance}</p>
    {confirm === 'duplicate'
      ? <form className="settings-footer candidate-footer" onSubmit={event => { event.preventDefault(); void resolve('duplicate') }}>
        <Input autoFocus aria-label="新稿名称" className="min-w-0 flex-1" value={name} maxLength={80}
          disabled={busy} onChange={event => setName(event.target.value)} onFocus={event => event.currentTarget.select()} />
        <Button size="sm" variant="ghost" disabled={busy} type="button" onClick={() => setConfirm(undefined)}>取消</Button>
        <Button size="sm" type="submit" disabled={busy || pending || !name.trim()}>保存</Button>
      </form>
      : <footer className="settings-footer candidate-footer">
        {confirm === 'discard' ? <>
          <Button size="sm" variant="outline" disabled={busy} onClick={() => setConfirm(undefined)}>取消</Button>
          <Button size="sm" variant="destructive" disabled={busy || pending} onClick={() => void resolve('discard')}>确认丢弃</Button>
        </> : <>
          <Button variant="ghost" size="sm" className="mr-auto text-destructive" aria-label="丢弃备选" title="丢弃备选"
            disabled={busy || pending} onClick={() => setConfirm('discard')}><Trash2 className="size-4" /><span>丢弃备选</span></Button>
          <Button variant="outline" size="sm" disabled={busy || pending || !preview} onClick={() => setConfirm('duplicate')}>另存新稿</Button>
          <Button size="sm" disabled={busy || pending || !preview || !!blocked} onClick={() => void resolve('apply')}>应用备选</Button>
        </>}
      </footer>}
  </>
}

function Preview({ label, image }: { label: string; image: PosterImage }) {
  return <figure>
    <figcaption>{label}<span>{image.width} × {image.height}</span></figcaption>
    <div className="checkerboard"><img src={image.src} alt={label} draggable={false} /></div>
  </figure>
}
