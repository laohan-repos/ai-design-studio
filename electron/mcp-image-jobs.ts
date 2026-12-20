import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import { imageSettings, jobStatus, redrawSettings } from '../src/lib/image-jobs'
import { posterId as id } from '../src/lib/poster'
import type { ImageJobs } from './image-jobs'
import { sourceThumbnail } from './poster-render'

const paid = { destructiveHint: false, openWorldHint: true }
const read = { readOnlyHint: true, openWorldHint: false }
const update = { idempotentHint: true, destructiveHint: false, openWorldHint: false }
const requestId = id.describe('新的生成请给唯一 ID，原样重发复用此 ID，不会再次扣费提交')
const job = { jobId: id }
const attempt = z.number().int().positive().describe('先查询任务，使用返回的 attempt。重发同一次操作时沿用原值')
export const jobResult = (data: Record<string, unknown>) => ({
  structuredContent: data, content: [{ type: 'text' as const, text: JSON.stringify(data) }]
})

export async function jobPreview(jobs: ImageJobs, jobId: string, redrawOnly = false) {
  const item = jobs.get(jobId)
  if (redrawOnly && item.kind !== 'redraw') throw new Error('这不是局部重绘任务')
  if (item.status !== 'completed') return jobResult(item)
  const { src, ...meta } = await jobs.preview(jobId)
  const bytes = Buffer.from(src.slice(src.indexOf(',') + 1), 'base64')
  const png = item.kind === 'redraw' ? bytes : await sourceThumbnail(bytes, 1000)
  return {
    structuredContent: { ...item, ...meta, ...(item.kind === 'redraw' && !item.detached && { draftId: jobId }) },
    content: [{ type: 'image' as const, mimeType: 'image/png', data: png.toString('base64') }]
  }
}

export function registerImageJobTools(server: McpServer, jobs: () => ImageJobs) {
  server.registerTool('generate_image', {
    description: '后台文生图并添加到指定画布，可能收费。返回 jobId。请提供唯一 requestId，未提供时相同参数只生成一次。',
    inputSchema: { canvasId: id, ...imageSettings, requestId: requestId.optional() }, annotations: paid
  }, async input => jobResult(await jobs().submit({ ...input, kind: 'generate' }, 'ai')))

  server.registerTool('generate_image_version', {
    description: '从指定图片版本生成新版本，可能收费。不切换当前版本。用 get_image_job 查进度。',
    inputSchema: { artworkId: id, versionId: id, ...imageSettings, requestId }, annotations: paid
  }, async input => jobResult(await jobs().submit({ ...input, kind: 'version' }, 'ai')))

  server.registerTool('redraw_design_region', {
    description: '后台重绘独立设计稿的选区，可能收费。用 list_image_edit_models 取 modelId。沿用当前选区时传 selection.mask 作为 selection、selection.selectionId 作为 expectedSelectionId。不会自动覆盖原稿。先预览，再由用户确认应用。',
    inputSchema: redrawSettings.omit({ artworkId: true, revision: true, design: true }).extend({
      designId: id, expectedRevision: z.number().int().positive(), requestId
    }), annotations: paid
  }, async ({ designId, expectedRevision, ...input }) => jobResult(await jobs().submit({
    ...input, kind: 'redraw', design: true, artworkId: designId, revision: expectedRevision
  }, 'ai')))

  server.registerTool('list_image_jobs', {
    description: '按创建时间从新到旧查看桌面和 MCP 共有的后台任务，可按画布或状态筛选。uncertain 表示可能已经扣费，先核对服务商记录，不要新建相同请求。',
    inputSchema: { canvasId: id.optional(), status: jobStatus.optional(), limit: z.number().int().min(1).max(100).default(20),
      offset: z.number().int().nonnegative().default(0) }, annotations: read
  }, ({ canvasId, status, limit, offset }) => {
    const items = jobs().list().filter(item => (!canvasId || item.canvasId === canvasId) && (!status || item.status === status))
    return jobResult({ paused: jobs().paused, total: items.length, jobs: items.slice(offset, offset + limit) })
  })

  server.registerTool('set_image_queue_paused', {
    description: '仅在用户要求时暂停或恢复整台设备的新生成请求。暂停跨重启保留，已提交的任务会继续接收结果。恢复后会继续提交排队任务，可能产生模型费用。',
    inputSchema: { paused: z.boolean() }, annotations: { ...paid, idempotentHint: true }
  }, async ({ paused }) => jobResult(await jobs().setPaused(paused)))

  server.registerTool('get_image_job', {
    description: '查询任意后台任务。phase 是当前阶段，服务商提供时 progress 是百分比。返回状态、attempt、结果、错误和可执行操作。uncertain 时先核对原请求，禁止自动重发。',
    inputSchema: job, annotations: read
  }, ({ jobId }) => jobResult(jobs().get(jobId)))

  server.registerTool('cancel_image_job', {
    description: '取消排队或运行中的任务。停止本机后续处理和回写，已提交的外部请求可能继续执行和计费。',
    inputSchema: { ...job, attempt }, annotations: { ...update, destructiveHint: true }
  }, async ({ jobId, attempt }) => jobResult(await jobs().cancel(jobId, attempt)))

  server.registerTool('retry_image_job', {
    description: '仅重试 canRetry 的任务。优先续查、下载或本地保存。若 requiresConfirmation 为 true，必须先让用户核对并明确同意可能再次收费，才能传 confirmCharge=true。复用原 attempt 可安全重发本次重试。',
    inputSchema: { ...job, attempt, confirmCharge: z.boolean().default(false) }, annotations: paid
  }, async ({ jobId, attempt, confirmCharge }) => jobResult(await jobs().retry(jobId, attempt, confirmCharge)))

  server.registerTool('preview_image_job', {
    description: '查看已完成的文生图、图生图或局部重绘结果，未完成时返回当前进度。',
    inputSchema: job, annotations: read
  }, ({ jobId }) => jobPreview(jobs(), jobId))

  server.registerTool('apply_image_job', {
    description: '用户确认后，将已预览的局部重绘合入原目标图层。同层变化时保留预览并拒绝覆盖。不会重新生成。',
    inputSchema: { ...job, confirm: z.literal(true) }, annotations: update
  }, async ({ jobId }) => jobResult(await jobs().apply(jobId, 'ai')))
}
