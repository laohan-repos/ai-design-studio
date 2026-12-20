import { z } from 'zod'
import { photoOperation } from './photo-edits'
import type { Adjustments, ArtworkVersion } from '../types'
import type { EditorHistory } from './editor-history'

export const neutralAdjustments: Adjustments = { brightness: 100, contrast: 100, saturation: 100, rotation: 0, flipX: false, flipY: false }
const percent = z.number().int().min(0).max(200)
const settings = z.object({
  brightness: percent, contrast: percent, saturation: percent,
  rotation: z.number().int().multipleOf(90).transform(value => ((value % 360) + 360) % 360),
  flipX: z.boolean(), flipY: z.boolean()
})
const id = z.string().min(1).max(128)
export const currentEditInput = z.object({
  artworkId: id, versionId: id, expectedRevision: z.number().int().positive(),
  edit: z.discriminatedUnion('type', [
    z.object({ type: z.literal('adjust'), settings }),
    z.object({ type: z.literal('grade'), sourceVersionId: id,
      operations: z.array(photoOperation).max(16).refine(items => items.every(item =>
        item.type !== 'crop' && item.type !== 'resize' && item.type !== 'canvas_size')) })
  ])
})

export type CurrentEditRequest = z.input<typeof currentEditInput>
export type CurrentEdit = CurrentEditRequest['edit']
export type CurrentEditResult = { version: ArtworkVersion; history: EditorHistory }

export function adjustmentFilter(value: Adjustments) {
  return `brightness(${value.brightness}%) contrast(${value.contrast}%) saturate(${value.saturation}%)`
}
