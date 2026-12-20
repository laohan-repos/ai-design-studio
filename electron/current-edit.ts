import type { StudioDatabase } from './database'
import type { PhotoWork, PhotoWorkResult } from './photo-edit-render'
import { currentEditInput, neutralAdjustments } from '../src/lib/current-edit'

// Always render from the same immutable source while moving a slider. Rendering
// from the last saved preview would apply the same filter more than once.
export async function saveCurrentEdit(database: StudioDatabase, input: unknown, render: (work: PhotoWork) => Promise<PhotoWorkResult>) {
  const { artworkId, versionId, expectedRevision, edit } = currentEditInput.parse(input)
  const base = database.getEditBase(artworkId, versionId)
  if (!base || database.getEditorHistory(artworkId).revision !== expectedRevision) throw new Error('版本或编辑历史已更新，未覆盖其他修改')
  const basic = edit.type === 'adjust'
  const sourceVersionId = basic ? base.adjustment?.sourceVersionId ?? versionId : edit.sourceVersionId
  if (!basic && sourceVersionId !== versionId && sourceVersionId !== base.recipeSourceId) throw new Error('调色底图已变更，请重新打开调色')
  const source = database.getArtworkSource(artworkId, sourceVersionId)
  if (!source) throw new Error('找不到编辑使用的图片版本')
  const before = base.adjustment?.settings ?? neutralAdjustments
  const rotation = basic && edit.settings.rotation !== before.rotation
  const flip = basic && (edit.settings.flipX !== before.flipX || edit.settings.flipY !== before.flipY)
  const label = !basic ? '调色' : rotation ? '旋转图片' : flip ? '翻转图片' : '基础调整'
  const reset = basic ? JSON.stringify(edit.settings) === JSON.stringify(neutralAdjustments) : !edit.operations.length
  const bytes = reset ? source.bytes : (await render(basic
    ? { type: 'adjust', bytes: source.bytes, settings: edit.settings }
    : { type: 'render', bytes: source.bytes, operations: edit.operations })).after
  return database.commitCurrentEdit({
    artworkId, versionId, expectedRevision, label,
    bytes, mime: reset ? source.mime : 'image/png',
    adjustment: basic ? { sourceVersionId, settings: edit.settings } : undefined,
    recipe: basic ? undefined : { artworkId, versionId: sourceVersionId, operations: edit.operations }
  })
}
