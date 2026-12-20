import { z } from 'zod'
import { posterId } from './poster'
import { posterRegionInput } from './poster-pixels'

export const imageSettings = {
  modelId: posterId.optional(),
  prompt: z.string().trim().min(1).max(32000),
  size: z.enum(['1024x1024', '1536x1024', '1024x1536']).default('1024x1024'),
  quality: z.enum(['low', 'medium', 'high']).default('medium')
}
export const redrawSettings = posterRegionInput.options[1].omit({ mode: true }).extend({
  design: z.boolean().default(false),
  expectedSelectionId: posterId.optional()
})
export const imageJobInput = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('generate'), canvasId: posterId, ...imageSettings }),
  z.strictObject({ kind: z.literal('version'), artworkId: posterId, versionId: posterId, ...imageSettings }),
  redrawSettings.extend({ kind: z.literal('redraw') }).strict()
])
export type ImageJobInput = z.input<typeof imageJobInput> & { requestId: string }
export type ImageJobSpec = z.output<typeof imageJobInput>
export const jobStatus = z.enum(['queued', 'running', 'completed', 'cancelled', 'failed', 'uncertain'])
export type ImageJob = {
  jobId: string
  kind: ImageJobSpec['kind']
  status: z.infer<typeof jobStatus>
  phase: 'queued' | 'preparing' | 'submitting' | 'polling' | 'downloading' | 'saving' | 'completed' | 'cancelled' | 'failed' | 'uncertain'
  progress?: number
  attempt: number
  requiresConfirmation: boolean
  canRetry: boolean
  canCancel: boolean
  submitted: boolean
  actor: 'ai' | 'user'
  canvasId: string
  prompt: string
  model: string
  createdAt: number
  updatedAt: number
  artworkId?: string
  versionId?: string
  designId?: string
  layerId?: string
  revision?: number
  applied?: boolean
  detached?: boolean
  error?: string
  targetName?: string
  providerTaskId?: string
}
export type ImageJobPreview = { src: string; width: number; height: number; revision?: number }
export type ImageJobsBridge = {
  submitImageJob(input: ImageJobInput): Promise<ImageJob>
  listImageJobs(): Promise<{ jobs: ImageJob[]; paused: boolean }>
  setImageQueuePaused(paused: boolean): Promise<{ paused: boolean }>
  onImageJobsChanged(callback: () => void): () => void
  cancelImageJob(jobId: string, attempt: number): Promise<ImageJob>
  retryImageJob(jobId: string, attempt: number, confirmCharge?: boolean): Promise<ImageJob>
  previewImageJob(jobId: string): Promise<ImageJobPreview>
  applyImageJob(jobId: string): Promise<ImageJob>
}
