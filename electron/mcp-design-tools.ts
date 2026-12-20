import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import { designName, designRevision, newDesign } from '../src/lib/design'
import { posterEdit, posterId, posterOutput } from '../src/lib/poster'
import type { StudioDatabase } from './database'
import { DesignRequestConflict } from './design-requests'
import { DesignBusy, editDesign, previewCandidate, type DesignTools } from './design-editing'
export type { DesignTools } from './design-editing'

const readOnly = { readOnlyHint: true, openWorldHint: false }
const update = { idempotentHint: true, destructiveHint: false, openWorldHint: false }
const requestId = posterId.describe('每次操作使用新 ID。仅重试相同工具和参数时复用。')
const target = { designId: posterId.describe('独立设计稿 ID，来自 list_designs 或 get_editor_context') }
const write = { ...target, expectedRevision: designRevision.describe('该稿最新的 revision'), requestId }
type Target = { designId: string; expectedRevision?: number }
type Write = Target & { requestId: string; expectedRevision: number }
const result = (data: Record<string, unknown>) => ({
  structuredContent: data,
  content: [{ type: 'text' as const, text: JSON.stringify(data) }]
})
const failure = (code: string, message: string, details?: Record<string, unknown>) =>
  ({ ...result({ code, message, ...details }), isError: true })

class RevisionChanged extends Error {
  constructor(readonly expectedRevision: number) { super('设计稿修订已变化') }
}

export function registerDesignTools(server: McpServer, database: StudioDatabase, tools: DesignTools) {
  const store = database.designs
  const { editor } = tools

  function idle(id: string) {
    if (tools.isBusy(id)) throw new DesignBusy('用户正在调整这份设计稿，请等待操作结束并重新读取 get_design')
  }

  function current({ designId, expectedRevision }: Target) {
    const design = store.summary(designId)
    if (expectedRevision !== undefined && expectedRevision !== design.revision) throw new RevisionChanged(expectedRevision)
    return design
  }

  // Async rendering and image decoding can race a desktop edit. Check again
  // after a failed compare-and-swap to report the actual latest revision.
  async function guarded<T>(input: Target | undefined, run: () => T | Promise<T>) {
    try { return await run() }
    catch (error) {
      if (error instanceof DesignRequestConflict) return failure('REQUEST_CONFLICT', error.message)
      if (input) {
        const { designId } = input
        const expectedRevision = error instanceof RevisionChanged ? error.expectedRevision : input.expectedRevision
        const design = store.getPoster(designId)
        if (!design) return failure('DESIGN_NOT_FOUND', '未找到设计稿，请核对 designId', { designId })
        const latestRevision = design.revision
        if (expectedRevision !== undefined && expectedRevision !== latestRevision) {
          return failure('REVISION_CONFLICT', '设计稿已更新，请用 get_design 重读最新图层并保留用户的修改',
            { designId, expectedRevision, latestRevision })
        }
        if (error instanceof DesignBusy) return failure('DESIGN_BUSY', error.message, { designId, latestRevision })
      }
      throw error
    }
  }

  function modify(tool: string, input: Write, action: () => Promise<unknown>) {
    return guarded(input, () => store.requests.write(tool, input, () => {
      // Check after deduplication so retries still return the original receipt.
      current(input)
      idle(input.designId)
      return action()
    }, () => idle(input.designId)).then(result))
  }

  server.registerTool('list_designs', {
    description: '列出指定画布的独立设计稿、来源图片、修订号、卡片坐标和尺寸。按最近更新排序。用 get_design 读取稿件实际像素尺寸和图层。',
    inputSchema: {
      canvasId: posterId, groupId: posterId.nullable().optional().describe('省略列全部，null 只列未分组'),
      limit: z.number().int().min(1).max(100).default(30), offset: z.number().int().nonnegative().default(0)
    }, annotations: readOnly
  }, ({ canvasId, groupId, offset, limit }) => {
    if (database.getCanvasArtworkCount(canvasId) === undefined) throw new Error('画布不存在')
    if (groupId && !database.listArtworkGroups(canvasId).groups.some(group => group.id === groupId)) throw new Error('分组不在指定画布中')
    const total = store.count(canvasId, groupId)
    const designs = store.list(canvasId, limit, offset, groupId)
    return result({ canvasId, designs, total, nextOffset: offset + designs.length < total ? offset + designs.length : null })
  })

  server.registerTool('create_design', {
    description: '用当前画布内的指定图片创建独立设计稿，返回 design.designId 和 revision。省略 versionId 绑定当前版本。可同时传 x、y 指定卡片左上角，省略时自动排列。',
    inputSchema: z.strictObject({ ...newDesign.shape, canvasId: posterId, requestId }), annotations: update
  }, input => guarded(undefined, () => store.requests.write('create_design', input, async () => {
    const { requestId: _requestId, ...source } = input
    tools.created(await store.create(source))
  }).then(result)))

  server.registerTool('duplicate_design', {
    description: '从指定稿件当前修订复制新稿，保留图层、蒙版和像素，独立记录历史。可同时传 x、y 指定新卡片左上角。',
    inputSchema: z.strictObject({ ...write, name: designName, x: newDesign.shape.x, y: newDesign.shape.y }), annotations: update
  }, input => modify('duplicate_design', input, async () => {
    const { designId, expectedRevision, name, x, y } = input
    tools.created(await store.duplicate({ designId, revision: expectedRevision, name, x, y }))
  }))

  server.registerTool('get_design', {
    description: '读取独立设计稿。design 是画布卡片和来源，document 是最新已保存的稿件尺寸、图层和从底到顶的 layerOrder。修改前核对 revision，用户正在操作时 busy 为 true。',
    inputSchema: target, annotations: readOnly
  }, input => guarded(input, () => {
    const { designId } = input
    const design = store.summary(designId)
    const { artworkId: _documentKey, ...document } = editor.get(designId)
    const state = tools.selection?.(designId)
    return result({ design, document: { designId, ...document }, busy: tools.isBusy(designId),
      pendingLayerId: state?.pendingLayerId, exclusive: Boolean(state?.designExclusive || state?.manualTakeover),
      candidateCount: store.listCandidates(designId).length })
  }))

  server.registerTool('edit_design', {
    description: '按读取时的修订编辑指定稿。一次 operations 对应一步撤销。不同图层自动合并。同层冲突会返回 applied=false 和 candidate，用户在桌面决定是否采用，禁止刷新修订后强行重试。set_subject 调主体，add_image 添加素材，set_image 用图片 ID（去掉 image:），upsert_text 传完整文字层（id 去掉 text:）。使用当前选区时传 expectedSelectionId，set_layer_mask 保留 selection.layerId 原值，base 传 {type:"selection",selection:selection.mask}。',
    inputSchema: z.strictObject({ ...write, operations: posterEdit.shape.operations,
      expectedSelectionId: posterId.optional().describe('操作依赖用户选区时传 get_editor_context 返回的 designTarget.selection.selectionId') }),
    annotations: update
  }, input => guarded(input, async () => {
    const receipt = await editDesign(store, tools, input)
    return result(receipt.candidate
      ? { ...receipt, applied: false, message: '用户的修改已保留。AI 结果已存为备选，请交由用户比较，不要再次提交。' }
      : { ...receipt, applied: true })
  }))

  server.registerTool('list_design_candidates', {
    description: '列出指定稿待用户处理的 AI 备选。备选不会改变画布或编辑历史。',
    inputSchema: target, annotations: readOnly
  }, input => guarded(input, () => {
    const design = current(input)
    return result({ design, candidates: store.listCandidates(input.designId) })
  }))

  server.registerTool('preview_design_candidate', {
    description: '查看 AI 备选合成预览。用户可以在桌面端比较、应用、另存或丢弃。',
    inputSchema: { ...target, candidateId: posterId, expectedRevision: designRevision }, annotations: readOnly
  }, input => guarded(input, async () => {
    current(input)
    const { designId, candidateId, expectedRevision } = input
    const { src, ...metadata } = await previewCandidate(store, editor, designId, candidateId, expectedRevision)
    return { structuredContent: { designId, candidateId, ...metadata },
      content: [{ type: 'image' as const, mimeType: 'image/png', data: src.slice(src.indexOf(',') + 1) }] }
  }))

  server.registerTool('get_design_history', {
    description: '读取独立稿的历史、游标 cursor 和当前 revision。cursor 从 0 开始，entries[].actor 为 user 或 ai。旧条目可能缺少来源。',
    inputSchema: target, annotations: readOnly
  }, input => guarded(input, () => {
    const { designId } = input
    const { artworkId: _documentKey, ...history } = editor.getEditorHistory(designId)
    return result({ history: { designId, ...history } })
  }))

  server.registerTool('navigate_design_history', {
    description: '指定 action 为 undo 或 redo 来撤销或重做一步，也可以只指定 cursor 跳到某个历史状态。只影响指定设计稿。',
    inputSchema: z.strictObject({ ...write, cursor: z.number().int().nonnegative().optional(), action: z.enum(['undo', 'redo']).optional() })
      .refine(input => (input.cursor === undefined) !== (input.action === undefined), '请在 cursor 和 action 中选择一项'),
    annotations: update
  }, input => modify('navigate_design_history', input, () => {
    const { cursor, entries } = editor.getEditorHistory(input.designId)
    const next = input.cursor ?? (input.action === 'undo' ? cursor - 1 : cursor + 1)
    if (next < 0 || next >= entries.length) throw new Error('没有可用的历史状态，请先查询 get_design_history')
    return editor.navigateEditorHistory(input.designId, input.expectedRevision, next)
  }))

  server.registerTool('preview_design', {
    description: '预览指定独立稿的合成效果。返回 PNG、目标尺寸和修订号。省略 expectedRevision 时读取最新已保存的画面。',
    inputSchema: z.strictObject({ ...target, expectedRevision: designRevision.optional(), size: posterOutput.shape.size }),
    annotations: readOnly
  }, input => guarded(input, async () => {
    const { designId, revision } = current(input)
    const { src, ...metadata } = await editor.preview(designId, input.size)
    current({ designId, expectedRevision: revision })
    return {
      structuredContent: { designId, ...metadata },
      content: [{ type: 'image' as const, mimeType: 'image/png', data: src.slice(src.indexOf(',') + 1) }]
    }
  }))

  server.registerTool('export_design', {
    description: '将指定独立稿的已确认修订导出至本机下载目录的「出图」文件夹，返回路径、像素尺寸和修订号。可传 name 指定文件名前缀。',
    inputSchema: z.strictObject({ ...write, ...posterOutput.shape, name: designName.optional() }), annotations: update
  }, input => guarded(input, () => store.requests.export(input, async reserve => {
    const design = current(input)
    const { designId, size, format, name } = input
    idle(designId)
    const file = await editor.export(designId, { size, format }, name ?? design.name, () => {
      current(input)
      idle(designId)
      reserve()
    })
    return { designId, ...file }
  }).then(result)))
}
