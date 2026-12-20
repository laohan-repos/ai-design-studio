import { useEffect, useState } from 'react'
import { FilePlus2, Keyboard, LoaderCircle, Pencil, Sparkles, Trash2 } from 'lucide-react'
import type { Artwork, ModelConfig } from '@/types'
import { Button } from './ui/button'
import { Input } from './ui/input'
import { Textarea } from './ui/textarea'
import { SettingsSheet } from './SettingsSheet'

type CanvasFormProps = { onClose(): void; onSubmit(): void; busy: boolean; error?: string }
export function NameSheet({ name, setName, rename, onClose, onSubmit, busy, error }: CanvasFormProps & {
  rename?: boolean; name: string; setName(value: string): void
}) {
  return <SettingsSheet compact title={rename ? '修改画布名称' : '新建画布'} icon={rename ? Pencil : FilePlus2}
    onClose={onClose} closeLabel="关闭" busy={busy}>
    <form className="settings-form" onSubmit={event => { event.preventDefault(); if (!busy && name.trim()) onSubmit() }}>
      <div className="settings-content">
        <label className="block space-y-2 font-medium"><span>画布名称</span>
          <Input data-autofocus="true" value={name} onFocus={event => event.currentTarget.select()} disabled={busy} onChange={event => setName(event.target.value)} placeholder="例如 秋季新品视觉" />
        </label>
        {error && <p className="mt-2 text-red-600" role="alert">{error}</p>}
      </div>
      <footer className="settings-footer">
        <Button type="button" variant="outline" disabled={busy} onClick={onClose}>取消</Button>
        <Button type="submit" disabled={!name.trim() || busy}>{rename ? '保存' : '创建画布'}</Button>
      </footer>
    </form>
  </SettingsSheet>
}

export function DeletePictureSheet({ item, busy, onClose, onSubmit, error }: Omit<CanvasFormProps, 'onSubmit'> & {
  item: Artwork; onSubmit(poster: import('@/lib/design').PosterDeletionChoice): void
}) {
  const [revision, setRevision] = useState<number | null>()
  const [keep, setKeep] = useState(true)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    let closed = false
    window.studio.getDefaultPosterRevision(item.id).then(value => { if (!closed) setRevision(value) })
      .catch(() => { if (!closed) setFailed(true) })
    return () => { closed = true }
  }, [item.id])
  return <SettingsSheet compact destructive title="确认删除这张图片？" icon={Trash2} busy={busy} onClose={onClose} closeLabel="取消删除">
    <div className="settings-content space-y-2">
      <p className="break-words leading-relaxed">将永久删除「{item.prompt || '未命名图片'}」及其历史版本。此操作无法撤销。</p>
      {revision != null && <>
        <label className="flex items-center gap-2 font-medium"><input type="checkbox" checked={keep}
          onChange={event => setKeep(event.target.checked)} disabled={busy} />把原海报保留为独立设计稿</label>
        <p className="settings-note">{keep ? '保留当前图层、蒙版和像素修改，原编辑历史随图片删除。' : '原海报和编辑历史将一起永久删除。'}</p>
      </>}
      <p className="settings-note">独立设计稿和其他海报中引用的素材都会保留。</p>
      {failed && <p role="alert" className="text-red-600">无法检查原海报，请取消后重试。</p>}
      {error && <p className="text-red-600" role="alert">{error}</p>}
    </div>
    <footer className="settings-footer">
      <Button variant="outline" data-autofocus="true" disabled={busy} onClick={onClose}>取消</Button>
      <Button variant="destructive" disabled={busy || revision === undefined}
        onClick={() => revision !== undefined && onSubmit({ revision, keep })}>确认删除</Button>
    </footer>
  </SettingsSheet>
}

const sizes = [
  ['1024x1024', '1:1', '方图', 'size-4'],
  ['1536x1024', '3:2', '横图', 'w-[21px] h-[14px]'],
  ['1024x1536', '2:3', '竖图', 'h-[18px] w-3'],
] as const
const qualities = [['low', '低'], ['medium', '中'], ['high', '高']] as const
export type GenerationOptions = { prompt: string; modelId: string; size: typeof sizes[number][0]; quality: 'low' | 'medium' | 'high' }

export function GenerateSheet({ canvasName, models, busy, onClose, onGenerate, onSettings, error }: {
  canvasName: string; models: ModelConfig[]; busy: boolean; error?: string
  onClose(): void; onGenerate(options: GenerationOptions): void; onSettings(): void
}) {
  const [prompt, setPrompt] = useState('')
  const [modelId, setModelId] = useState(models[0]?.id || '')
  const [size, setSize] = useState<GenerationOptions['size']>(sizes[0][0])
  const [quality, setQuality] = useState<GenerationOptions['quality']>('medium')
  const model = models.find(item => item.id === modelId) ?? models[0]
  const canGenerate = !busy && Boolean(model && prompt.trim())
  return <SettingsSheet title="AI 生图" icon={Sparkles} busy={busy} onClose={onClose} closeLabel="关闭 AI 生图">
    <form className="settings-form" onSubmit={event => {
      event.preventDefault()
      if (canGenerate) onGenerate({ prompt: prompt.trim(), modelId: model.id, size, quality })
    }}>
      <div className="settings-content">
        <label htmlFor="image-prompt" className="mb-2 block font-semibold">画面描述</label>
        <Textarea data-autofocus="true" id="image-prompt" value={prompt} disabled={busy} onChange={event => setPrompt(event.target.value)}
          onKeyDown={event => {
            if (event.key !== 'Enter' || event.nativeEvent.isComposing || !(event.metaKey || event.ctrlKey)) return
            event.preventDefault()
            event.currentTarget.form?.requestSubmit()
          }}
          placeholder="描述主体、场景、光线和想要的风格…" className="min-h-28 resize-none leading-6" />
        <fieldset disabled={busy} className="settings-section">
          <legend className="mb-2 font-semibold">画面比例</legend>
          <div className="ratio-choices">
            {sizes.map(([id, ratio, label, shape]) => <button key={id} type="button" aria-pressed={size === id} onClick={() => setSize(id)}>
              <span className={shape} />{label} <small>{ratio}</small>
            </button>)}
          </div>
        </fieldset>
        <fieldset disabled={busy} className="settings-section settings-group">
          <div className="settings-field">
            <label htmlFor="drawing-model">生成模型</label>
            {models.length ? <select id="drawing-model" value={model.id} onChange={event => setModelId(event.target.value)}>
              {models.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
            </select> : <button type="button" className="text-left text-primary" onClick={onSettings}>配置文生图模型…</button>}
          </div>
          <div className="settings-field">
            <span>图片质量</span>
            <div className="settings-segments" role="group" aria-label="图片质量">
              {qualities.map(([id, label]) => <button key={id} type="button" aria-pressed={id === quality} onClick={() => setQuality(id)}>{label}</button>)}
            </div>
          </div>
        </fieldset>
        {error && <p className="mt-3 break-words text-xs text-red-600" role="alert">{error}</p>}
      </div>
      <footer className="settings-footer">
        <span className="mr-auto min-w-0 truncate text-xs text-muted-foreground">后台生成到「{canvasName}」</span>
        <Button type="button" variant="outline" onClick={onClose} disabled={busy}>取消</Button>
        <Button type="submit" disabled={!canGenerate}>{busy ? <><LoaderCircle className="size-4 animate-spin" />正在提交…</> : '生成图片'}</Button>
      </footer>
    </form>
  </SettingsSheet>
}

export function ShortcutSheet({ onClose }: { onClose(): void }) {
  const mod = window.studio.platform === 'darwin' ? '⌘' : 'Ctrl + '
  return <SettingsSheet compact title="键盘快捷键" icon={Keyboard} onClose={onClose} busy={false} closeLabel="关闭快捷键">
    <div className="settings-content space-y-4">
      {[
        [['新建画布', mod + 'N'], ['搜索画布', mod + 'F'], ['导入图片', mod + 'O'], ['模型配置', mod + ',']],
        [['选择工具', 'V'], ['抓手工具', 'H'], ['临时平移', '空格 + 拖动'], ['多选图片', 'Shift + 单击'], ['编辑图片', '双击']],
        [['放大或缩小', '+ / −'], ['原始比例', '1'], ['适配全部', 'Shift + 1'], ['适配选中', 'Shift + 2']],
      ].map(items => <dl key={items[0][0]} className="settings-group">
        {items.map(([label, key]) => <div key={label} className="flex items-center justify-between py-2"><dt>{label}</dt><dd className="text-muted-foreground">{key}</dd></div>)}
      </dl>)}
    </div>
  </SettingsSheet>
}
