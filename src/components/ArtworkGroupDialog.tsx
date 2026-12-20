import { useState, type FormEvent } from 'react'
import { FolderInput, FolderPen, FolderPlus, LoaderCircle, Trash2 } from 'lucide-react'
import { SettingsSheet } from './SettingsSheet'
import { Button } from './ui/button'
import { Input } from './ui/input'
import type { ArtworkGroup, ArtworkGroupChangeInput, CanvasGroupingChange } from '@/lib/canvas-groups'

export type GroupDialog =
  | { canvasId: string; type: 'create' }
  | { canvasId: string; type: 'rename'; group: ArtworkGroup }
  | { canvasId: string; type: 'delete'; group: ArtworkGroup }
  | { canvasId: string; type: 'assign'; artworkIds: string[]; designIds?: string[]; groupId: string | null }

export function ArtworkGroupDialog({ dialog, groups, onClose, onSaved }: {
  dialog: GroupDialog
  groups: ArtworkGroup[]
  onClose(): void
  onSaved(result: CanvasGroupingChange): void
}) {
  const [name, setName] = useState(dialog.type === 'rename' ? dialog.group.name : '')
  const [groupId, setGroupId] = useState(dialog.type === 'assign' ? dialog.groupId ?? '' : '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const naming = dialog.type === 'create' || dialog.type === 'rename'
  const titles = { create: '新建分组', rename: '重命名分组', delete: '删除分组', assign: '移动到分组' }
  const icons = { create: FolderPlus, rename: FolderPen, delete: Trash2, assign: FolderInput }
  const actions = { create: '创建', rename: '保存', delete: '删除分组', assign: '移动' }
  const selection = dialog.type === 'assign' && [
    dialog.artworkIds.length && dialog.artworkIds.length + ' 张图片',
    dialog.designIds?.length && dialog.designIds.length + ' 份设计稿'
  ].filter(Boolean).join('、')

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy || (naming && !name.trim())) return
    const { canvasId, type } = dialog
    let input: ArtworkGroupChangeInput
    switch (type) {
      case 'assign': input = { ...dialog, groupId: groupId || null }; break
      case 'delete': input = { type, canvasId, groupId: dialog.group.id }; break
      case 'rename': input = { type, canvasId, groupId: dialog.group.id, name: name.trim() }; break
      case 'create': input = { type, canvasId, name: name.trim() }; break
    }
    setBusy(true)
    setError('')
    try { onSaved(await window.studio.changeArtworkGroups(input)) }
    catch (reason) {
      setError(reason instanceof Error ? reason.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '') : '分组操作失败')
    } finally { setBusy(false) }
  }

  return <SettingsSheet compact destructive={dialog.type === 'delete'} title={titles[dialog.type]} icon={icons[dialog.type]}
    closeLabel="关闭分组设置" busy={busy} onClose={onClose}>
    <form onSubmit={submit} className="settings-form">
      <div className="settings-content">
        {naming && <label className="block space-y-2 font-medium">
          <span>分组名称</span>
          <Input data-autofocus value={name} maxLength={100} onChange={event => setName(event.target.value)}
            placeholder="输入分组名称" disabled={busy} />
        </label>}
        {dialog.type === 'assign' && <label className="block space-y-2 font-medium">
          <span>{selection}的目标分组</span>
          <select data-autofocus value={groupId} onChange={event => setGroupId(event.target.value)} className="setting-select" disabled={busy}>
            <option value="">未分组</option>
            {groups.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
          </select>
        </label>}
        {dialog.type === 'delete' && <p className="break-words leading-6">删除「{dialog.group.name}」后，其中的图片和设计稿会回到「未分组」。</p>}
        {error && <p role="alert" className="mt-3 break-words text-xs text-red-700">{error}</p>}
      </div>
      <footer className="settings-footer">
        <Button type="button" size="sm" variant="outline" data-autofocus={dialog.type === 'delete'} disabled={busy} onClick={onClose}>取消</Button>
        <Button type="submit" size="sm" variant={dialog.type === 'delete' ? 'destructive' : 'default'} disabled={busy || (naming && !name.trim())}>
          {busy && <LoaderCircle className="size-4 animate-spin" />}{actions[dialog.type]}
        </Button>
      </footer>
    </form>
  </SettingsSheet>
}
