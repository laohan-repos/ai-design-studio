import { useEffect, useState, type FormEvent } from 'react'
import { Copy, FilePlus2, Layers3, LoaderCircle, Pencil, Plus, Trash2 } from 'lucide-react'
import { artworkThumbnail, parseArtworkUrl } from '@/lib/artwork-url'
import type { DesignSummary } from '@/lib/design'
import type { Artwork } from '@/types'
import { Button } from './ui/button'
import { Input } from './ui/input'
import { SettingsSheet } from './SettingsSheet'
import { DesignThumbnail } from './DesignThumbnail'
import './DesignLibrary.css'

type LibraryProps = {
  designs: DesignSummary[]
  sources: Artwork[]
  artwork?: Artwork
  onOpen(design: DesignSummary): void
  onClose(): void
}

const actions = {
  create: { title: '新建设计稿', icon: FilePlus2, submit: '创建并打开' },
  duplicate: { title: '复制设计稿', icon: Copy, submit: '复制并打开' },
  rename: { title: '重命名设计稿', icon: Pencil, submit: '保存' },
  delete: { title: '删除设计稿', icon: Trash2, submit: '确认删除' },
}
type Action = { type: 'create'; source: Artwork } | { type: 'duplicate' | 'rename' | 'delete'; design: DesignSummary }
const date = new Intl.DateTimeFormat('zh-CN', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
const errorMessage = (error: unknown) => error instanceof Error
  ? error.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '') : '操作失败，请重试'

function initialName(action: Action, designs: DesignSummary[]) {
  if (action.type === 'rename' || action.type === 'delete') return action.design.name
  const base = action.type === 'duplicate' ? action.design.name.slice(0, 64) + ' 副本' : '设计稿'
  const names = new Set(designs.map(item => item.name))
  let index = 1
  while (names.has(base + ' ' + index)) index++
  return base + ' ' + index
}

export function DesignSheet({ action, designs, sources, onOpen, onClose }: {
  action: Action
  designs: DesignSummary[]
  sources: Artwork[]
  onOpen(design: DesignSummary): void
  onClose(): void
}) {
  const [name, setName] = useState(() => initialName(action, designs))
  const [source, setSource] = useState(action.type === 'create' ? action.source : undefined)
  const [posterRevision, setPosterRevision] = useState<number | null>()
  const [copyPoster, setCopyPoster] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const deleting = action.type === 'delete'
  const { title, icon, submit } = actions[action.type]

  useEffect(() => {
    if (!source) return
    let current = true
    window.studio.getDefaultPosterRevision(source.id).then(value => { if (current) setPosterRevision(value) })
      .catch(reason => { if (current) { setPosterRevision(null); setError(errorMessage(reason)) } })
    return () => { current = false }
  }, [source])

  const save = async (event: FormEvent) => {
    event.preventDefault()
    const label = name.trim()
    if (busy || (!deleting && !label) || (source && posterRevision === undefined)) return
    setError('')
    setBusy(true)
    try {
      switch (action.type) {
        case 'create':
          if (!source) return
          onOpen(copyPoster && posterRevision
            ? await window.studio.duplicateDesign({ artworkId: source.id, revision: posterRevision, name: label })
            : await window.studio.createDesign({ artworkId: source.id, versionId: parseArtworkUrl(source.src)?.versionId, name: label }))
          break
        case 'duplicate':
          onOpen(await window.studio.duplicateDesign({ designId: action.design.designId, revision: action.design.revision, name: label }))
          break
        case 'rename': {
          await window.studio.renameDesign(action.design.designId, label)
          onClose()
          break
        }
        case 'delete':
          await window.studio.deleteDesign(action.design.designId, action.design.revision)
          onClose()
          break
      }
    } catch (reason) { setError(errorMessage(reason)) }
    finally { setBusy(false) }
  }

  return <SettingsSheet compact destructive={deleting} title={title} icon={icon} closeLabel="关闭" onClose={onClose} busy={busy}>
    <form onSubmit={save} className="settings-form">
      <div className="settings-content space-y-4">
        {deleting ? <p className="break-all leading-relaxed">将永久删除「{name}」及其编辑历史和 AI 备选，无法撤销。原图和其他设计稿会保留。</p> :
          <label className="block space-y-2 font-medium"><span>设计稿名称</span>
            <Input data-autofocus value={name} maxLength={80} disabled={busy} onFocus={e => e.target.select()}
              onChange={e => setName(e.target.value)} placeholder="输入设计稿名称" />
          </label>}
        {source && <label className="block space-y-2 font-medium"><span>来源图片</span>
          <span className="flex items-center gap-2">
            <img src={artworkThumbnail(source.src, 96)} alt="" className="size-10 shrink-0 rounded-md border bg-white object-contain" />
            <select className="setting-select min-w-0" value={source.id} disabled={busy} onChange={event => {
              setSource(sources.find(item => item.id === event.target.value))
              setPosterRevision(undefined)
              setCopyPoster(false)
              setError('')
            }}>
              {sources.map((item, index) => <option key={item.id} value={item.id}>{index + 1}. {(item.prompt || '未命名图片').slice(0, 72)}</option>)}
            </select>
          </span>
        </label>}
        {source && <div>
          {posterRevision != null && <div className="settings-segments" role="group" aria-label="创建方式">
            <button type="button" disabled={busy} aria-pressed={!copyPoster} onClick={() => setCopyPoster(false)}>从图片新建</button>
            <button type="button" disabled={busy} aria-pressed={copyPoster} onClick={() => setCopyPoster(true)}>复制原海报</button>
          </div>}
          <p className="settings-note">{copyPoster ? '保留原海报的图层、蒙版和像素编辑。新稿从复制时开始记录历史。' : '使用图片在画布上显示的版本。之后修改原图，设计稿保持不变。'}</p>
        </div>}
        {action.type === 'duplicate' && <p className="settings-note">复制当前图层和画面。副本会单独保存编辑历史。</p>}
        {error && <p className="break-words text-red-600" role="alert">{error}</p>}
      </div>
      <footer className="settings-footer">
        <Button type="button" variant="outline" data-autofocus={deleting} onClick={onClose} disabled={busy}>取消</Button>
        <Button type="submit" variant={deleting ? 'destructive' : 'default'}
          disabled={busy || (!deleting && !name.trim()) || (!!source && posterRevision === undefined)}>
          {busy && <LoaderCircle className="size-4 animate-spin" />}{submit}
        </Button>
      </footer>
    </form>
  </SettingsSheet>
}

export function DesignLibrary({ designs, sources, artwork, onOpen, onClose }: LibraryProps) {
  const [filtered, setFiltered] = useState(!!artwork)
  const [action, setAction] = useState<Action>()
  const source = sources.find(item => item.id === artwork?.id) ?? sources[0]
  const related = designs.filter(item => item.sourceArtworkId === artwork?.id)
  const visible = artwork && filtered ? related : designs
  const create = <Button size="sm" onClick={() => setAction({ type: 'create', source })} disabled={!source}><Plus className="size-4" />新建设计稿</Button>
  return <>
    <SettingsSheet title="设计稿" icon={Layers3} closeLabel="关闭设计稿" busy={!!action} onClose={onClose}>
      <div className="design-library">
        <div className="design-toolbar">
          {artwork ? <div className="settings-segments" role="group" aria-label="设计稿范围">
            <button type="button" aria-pressed={filtered} onClick={() => setFiltered(true)}>当前图片 {related.length}</button>
            <button type="button" aria-pressed={!filtered} onClick={() => setFiltered(false)}>全部设计稿 {designs.length}</button>
          </div> : <span className="text-muted-foreground">本画布共 {designs.length} 份设计稿</span>}
          {!!visible.length && (source ? create : <span className="text-xs text-muted-foreground">原图已移除，仍可编辑或复制设计稿。</span>)}
        </div>
        {!visible.length ? <div className="design-empty">
          <Layers3 className="size-9 text-primary" />
          <h3>{artwork && filtered ? '这张图片还没有设计稿' : '还没有设计稿'}</h3>
          <p>{source ? '同一张图片可以做多套方案，每套都能单独编辑、撤销和重做。' : '先在画布中导入或生成一张图片。'}</p>
          {source && create}
        </div> : <div className="design-list" role="list" aria-label="设计稿列表">
          {visible.map(item => <article key={item.designId} role="listitem">
            <button type="button" className="design-open" title={item.name} aria-label={'打开「' + item.name + '」'} onClick={() => onOpen(item)}>
              <DesignThumbnail className="design-preview checkerboard" designId={item.designId} revision={item.revision} />
              <span className="block truncate px-3 pt-2.5 font-medium">{item.name}</span>
            </button>
            <div className="design-actions">
              <time dateTime={new Date(item.updatedAt).toISOString()}>{date.format(item.updatedAt)}</time>
              {(['duplicate', 'rename', 'delete'] as const).map(type => {
                const { title, icon: Icon } = actions[type]
                return <button key={type} type="button" title={title} aria-label={title + '「' + item.name + '」'}
                  onClick={() => setAction({ type, design: item })}><Icon className="size-3.5" /></button>
              })}
            </div>
          </article>)}
        </div>}
      </div>
    </SettingsSheet>
    {action && <DesignSheet action={action} designs={designs} sources={sources} onOpen={onOpen}
      onClose={() => setAction(undefined)} />}
  </>
}
