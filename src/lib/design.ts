import { z } from 'zod'
import { posterId } from './poster'

export const designName = z.string().trim().min(1, '请填写设计稿名称').max(80, '设计稿名称最多 80 字')
export const designRevision = z.number().int().positive()
const position = { x: z.number().optional(), y: z.number().optional() }
const paired = ({ x, y }: { x?: number; y?: number }) => (x === undefined) === (y === undefined)
export const newDesign = z.object({
  canvasId: posterId.optional(), artworkId: posterId, versionId: posterId.optional(), name: designName, ...position,
}).strict().refine(paired, '请同时指定设计稿的 x 和 y 坐标')
const copyOptions = z.object({ revision: designRevision, name: designName, ...position })
export const designCopy = z.union([
  copyOptions.extend({ designId: posterId }).strict(),
  copyOptions.extend({ artworkId: posterId }).strict()
]).refine(paired, '请同时指定设计稿的 x 和 y 坐标')
export type NewDesign = z.input<typeof newDesign>
export type DesignCopy = z.input<typeof designCopy>
export type PosterDeletionChoice = { revision: number | null; keep: boolean }

export type CanvasItemMove = { kind: 'artwork' | 'design'; id: string; x: number; y: number }

export type DesignSummary = {
  designId: string
  canvasId: string
  name: string
  sourceArtworkId: string
  sourceVersionId: string
  x: number
  y: number
  width: number
  height: number
  groupId: string | null
  revision: number
  createdAt: number
  updatedAt: number
}

export type DesignManagement = {
  listDesigns(canvasId: string): Promise<DesignSummary[]>
  getDefaultPosterRevision(artworkId: string): Promise<number | null>
  createDesign(input: NewDesign): Promise<DesignSummary>
  duplicateDesign(input: DesignCopy): Promise<DesignSummary>
  renameDesign(designId: string, name: string): Promise<DesignSummary>
  deleteDesign(designId: string, revision: number): Promise<void>
  getDesignThumbnail(designId: string, revision: number): Promise<string>
}
