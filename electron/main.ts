import { app, BrowserWindow, clipboard, dialog, ipcMain, protocol } from 'electron'
import { join, extname } from 'path'
import { readFile, writeFile } from 'fs/promises'
import { productName } from '../package.json'
import appIcon from '../src/assets/chutu-app-icon.png?asset'
import { ArtworkImages } from './artwork-images'
import { StudioDatabase } from './database'
import { apiRoot, normalizeModelConfig, proxyRules } from '../src/lib/models'
import { fetchModel, ModelNetworkError, suggestLocalModelProxy } from './model-network'
import { ImageJobs } from './image-jobs'
import { createImageProvider } from './image-provider'
import { LocalMcp } from './local-mcp'
import { createStudioMcpTools } from './mcp-tools'
import { PosterService } from './poster-service'
import { createPortraitRetouch } from './retouch-service'
import { PhotoEdits } from './photo-edits'
import { describeEditorContext } from './editor-context'
import { desktopEdit, previewCandidate, resolveCandidate, type DesignTools } from './design-editing'
import { editorSelectionInput, type EditorSelection } from '../src/lib/photo-edits'
import { artworkGroupChangeInput, listArtworkGroupsInput, type ArtworkGroupChangeInput } from '../src/lib/canvas-groups'
import type { PosterOutput } from '../src/lib/poster'
import type { DesignSummary } from '../src/lib/design'
import type { McpWorkspaceChange, ModelConfig } from '../src/types'

const onePerTask = (models: ModelConfig[]) => (['text-to-image', 'image-to-image'] as const).map(taskType => models.find(model => model.taskType === taskType)).filter((model): model is ModelConfig => Boolean(model))

protocol.registerSchemesAsPrivileged([{ scheme: 'chutu-image', privileges: {
  standard: true, secure: true, corsEnabled: true, supportFetchAPI: true
} }])
app.setName(productName)
// Keep using the existing data directory after the user-facing product rename.
app.setPath('userData', join(app.getPath('appData'), 'lumina-ai-design-studio'))
const isPrimaryInstance = app.requestSingleInstanceLock()
if (!isPrimaryInstance) app.quit()
const editorSelections = new WeakMap<Electron.WebContents, EditorSelection>()
let contextVersion = 0

let quitting = false

async function createWindow(database: StudioDatabase) {
  const win = new BrowserWindow({
    width: 1440, height: 920, minWidth: 320, minHeight: 460,
    title: productName, icon: appIcon, backgroundColor: '#f6f7f9',
    ...(process.platform === 'darwin' ? { titleBarStyle: 'hiddenInset' as const, trafficLightPosition: { x: 17, y: 21 } } : {}),
    webPreferences: {
      preload: join(__dirname, '../preload/preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  })
  // The app uses a single editor window. Finish debounced edits before tearing
  // down the renderer, then wait for queued SQLite transactions as well.
  let ready = false
  let waiting = false
  win.on('close', event => {
    if (ready || win.webContents.isDestroyed() || win.webContents.isCrashed()) return
    event.preventDefault()
    if (waiting) return
    waiting = true
    const finish = async (ok: boolean) => {
      if (!ok) { waiting = false; quitting = false; return }
      await database.flush()
      if (win.isDestroyed()) return
      ready = true
      if (quitting) app.quit()
      else win.close()
    }
    if (win.webContents.isLoadingMainFrame()) { void finish(true); return }
    win.webContents.ipc.once('editor:flushed', (_reply, ok: boolean) => { void finish(ok) })
    win.webContents.send('editor:flush')
  })
  win.webContents.on('did-start-loading', () => { editorSelections.delete(win.webContents) })
  win.webContents.on('did-fail-load', (_event, code, description) => console.error('[renderer:load]', code, description))
  win.webContents.on('console-message', ({ level, message, lineNumber, sourceId }) => console.log(`[renderer:${level}]`, message, `${sourceId}:${lineNumber}`))
  if (process.env.ELECTRON_RENDERER_URL) await win.loadURL(process.env.ELECTRON_RENDERER_URL)
  else await win.loadFile(join(__dirname, '../../out/renderer/index.html'))
}

if (isPrimaryInstance) void app.whenReady().then(async () => {
  app.dock?.setIcon(appIcon)
  const databasePath = join(app.getPath('userData'), 'lumina-studio.db')
  let database: StudioDatabase
  try {
    database = await StudioDatabase.open(databasePath, { imageUrls: true })
  } catch (error) {
    dialog.showErrorBox('无法打开出图资料库', '请检查剩余磁盘空间及资料库目录的读写权限，再重新启动。\n' +
      databasePath + (error instanceof Error ? '\n' + error.message : ''))
    app.quit()
    return
  }
  const images = new ArtworkImages(database)
  protocol.handle('chutu-image', request => images.serve(request))
  if (!database.listModels().length) {
    try {
      const legacy = JSON.parse(await readFile(join(app.getPath('userData'), 'models.json'), 'utf8')) as Array<ModelConfig & { supportsImage?: boolean }>
      if (legacy.length) await database.saveModels(legacy.slice(0, 1).map(model => ({ ...model, taskType: 'text-to-image' })))
    } catch { /* no legacy configuration */ }
  }
  const storedModels = database.listModels()
  const uniqueModels = onePerTask(storedModels).map(normalizeModelConfig)
  if (uniqueModels.length !== storedModels.length || uniqueModels.some((model, index) => model.baseUrl !== storedModels[index]?.baseUrl)) await database.saveModels(uniqueModels)
  const publish = (change: McpWorkspaceChange, channel = 'mcp:workspace-changed') => {
    if (change.type === 'artwork_deleted' || change.type === 'canvas_deleted') images.clear()
    for (const window of BrowserWindow.getAllWindows()) {
      if (window.isDestroyed() || window.webContents.isDestroyed()) continue
      try { window.webContents.send(channel, change) }
      catch { /* A window can close after the data has been saved. */ }
    }
  }
  const posters = new PosterService(database, join(app.getPath('downloads'), 'AI设计助手'),
    poster => publish({ type: 'poster_updated', poster }), publish)
  const retouch = createPortraitRetouch(database, publish)
  const photoEdits = new PhotoEdits(database, publish)
  const editorContext = () => {
    const window = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
    return describeEditorContext(database, window && editorSelections.get(window.webContents))
  }
  const applyVersion = async (artworkId: string, versionId: string) => {
    const result = await database.applyArtworkVersion(artworkId, versionId)
    if (!result) throw new Error('找不到指定的图片版本')
    publish({ type: 'artwork_version_applied', result })
    publish({ type: 'editor_history_changed', history: database.getEditorHistory(artworkId), reason: 'edit' })
    return result.version
  }
  const changeArtworkGroups = async (input: ArtworkGroupChangeInput) => {
    const result = await database.changeArtworkGroups(input)
    publish({ type: 'canvas_groups_changed', result })
    return result
  }
  ipcMain.handle('portrait:retouch', (_e, input: unknown) => retouch(input))
  ipcMain.on('photo:editor-context', (event, input: unknown) => {
    const parsed = editorSelectionInput.safeParse(input)
    if (parsed.success) editorSelections.set(event.sender, { ...parsed.data, contextVersion: ++contextVersion })
    else editorSelections.delete(event.sender)
  })
  ipcMain.handle('photo:inspect', (_e, input: unknown) => photoEdits.inspect(input))
  ipcMain.handle('photo:inspect-colors', (_e, input: unknown) => photoEdits.inspectColors(input))
  ipcMain.handle('photo:suggest-crops', (_e, input: unknown) => photoEdits.suggestCrops(input))
  ipcMain.handle('photo:edit-recipe', (_e, input: unknown) => photoEdits.recipe(input))
  ipcMain.handle('photo:preview-mask', (_e, input: unknown) => photoEdits.previewMask(input))
  ipcMain.handle('photo:preview-edit', (_e, input: unknown) => photoEdits.preview(input))
  ipcMain.handle('photo:save-current', (_e, input: unknown) => photoEdits.saveCurrent(input))
  ipcMain.handle('photo:save-edit', (_e, draftId: string) => photoEdits.save(draftId))
  function bindEditor(prefix: '' | 'design:', posters: PosterService) {
    ipcMain.handle(prefix + 'editor-history:get', (_e, artworkId: string) => posters.getEditorHistory(artworkId))
    ipcMain.handle(prefix + 'editor-history:navigate', (_e, artworkId: string, revision: number, cursor: number) => posters.navigateEditorHistory(artworkId, revision, cursor))
    ipcMain.handle(prefix + 'poster:open', (_e, id: string, versionId?: string) => prefix ? posters.get(id) : posters.open(id, versionId))
    ipcMain.handle(prefix + 'poster:edit', (_e, input: unknown) =>
      prefix ? desktopEdit(database.designs, posters, input, false, designTools.candidatesChanged) : posters.edit(input))
    ipcMain.handle(prefix + 'poster:undo', (_e, id: string, revision: number) => posters.undo(id, revision))
    ipcMain.handle(prefix + 'poster:preview', (_e, id: string, size?: PosterOutput['size'], transform?: unknown) => posters.preview(id, size, transform))
    ipcMain.handle(prefix + 'poster:transform-planes', (_e, id: string, size: PosterOutput['size'], target: unknown) => posters.transformPlanes(id, size, target))
    ipcMain.handle(prefix + 'poster:layer-mask-preview', (_e, id: string, layerId: unknown, revision: number) => posters.previewLayerMask(id, layerId, revision))
    ipcMain.handle(prefix + 'poster:pixels-inspect', (_e, input: unknown) => posters.inspectLayerPixels(input))
    ipcMain.handle(prefix + 'poster:pixels-paint', (_e, input: unknown) =>
      prefix ? desktopEdit(database.designs, posters, input, true, designTools.candidatesChanged) : posters.paintLayerPixels(input))
    ipcMain.handle(prefix + 'poster:pixels-region-preview', (_e, input: unknown) => posters.previewLayerRegion(input))
    ipcMain.handle(prefix + 'poster:pixels-region-save', (_e, draftId: string) => posters.saveLayerRegion(draftId))
    ipcMain.handle(prefix + 'poster:source', async (_e, id: string) => {
      const source = await posters.previewSubjectSource(id)
      return `data:image/png;base64,${source.toString('base64')}`
    })
    ipcMain.handle(prefix + 'poster:export', (_e, id: string, options: PosterOutput) =>
      posters.export(id, options, prefix ? database.designs.summary(id).name : '海报'))
  }
  bindEditor('', posters)
  const designs = database.designs
  const publishDesign = (change: McpWorkspaceChange) => publish(change, 'design:workspace-changed')
  const publishCard = (design: DesignSummary, created = false) => {
    publish({ type: 'design_changed', design, created, designCount: designs.count(design.canvasId) })
  }
  const designEditor = new PosterService(designs, join(app.getPath('downloads'), '出图'),
    poster => {
      publishDesign({ type: 'poster_updated', poster })
      publishCard(designs.summary(poster.artworkId))
    }, publishDesign)
  bindEditor('design:', designEditor)
  const selection = (id: string) => BrowserWindow.getAllWindows().map(win => editorSelections.get(win.webContents))
    .find(view => view?.editingDesignId === id)
  const designTools: DesignTools = {
    editor: designEditor, created: design => publishCard(design, true), selection,
    isBusy: id => Boolean(selection(id)?.designBusy),
    candidatesChanged: designId => publish({ type: 'design_candidates_changed', designId })
  }
  ipcMain.handle('designs:candidates', (_e, id: string) => designs.listCandidates(id))
  ipcMain.handle('designs:candidate-preview', (_e, id: string, candidateId: string, revision: number) =>
    previewCandidate(designs, designEditor, id, candidateId, revision))
  ipcMain.handle('designs:candidate-resolve', (_e, input: unknown) => resolveCandidate(designs, designTools, input))
  const jobs = new ImageJobs(database, {
    provider: createImageProvider(fetchModel), posters, designs: designTools, publish,
    changed: () => {
      for (const win of BrowserWindow.getAllWindows()) {
        try {
          if (!win.isDestroyed() && !win.webContents.isDestroyed()) win.webContents.send('jobs:changed')
        } catch { /* A closing renderer must not interrupt a durable job. */ }
      }
    }
  })
  ipcMain.handle('jobs:submit', (_e, input: unknown) => jobs.submit(input, 'user'))
  ipcMain.handle('jobs:list', () => ({ jobs: jobs.list(), paused: jobs.paused }))
  ipcMain.handle('jobs:set-paused', (_e, paused: boolean) => jobs.setPaused(paused))
  ipcMain.handle('jobs:preview', (_e, id: string) => jobs.preview(id))
  ipcMain.handle('jobs:apply', (_e, id: string) => jobs.apply(id, 'user'))
  ipcMain.handle('jobs:cancel', (_e, id: string, attempt: number) => jobs.cancel(id, attempt))
  ipcMain.handle('jobs:retry', (_e, id: string, attempt: number, confirmCharge?: boolean) => jobs.retry(id, attempt, confirmCharge))
  await jobs.start()
  const mcp = new LocalMcp(join(app.getPath('userData'), 'mcp-settings.json'), createStudioMcpTools(
    database, () => jobs, publish, posters, { retouch, applyVersion }, { photoEdits, editorContext }, changeArtworkGroups,
    designTools))
  const reportCreated = async (pending: ReturnType<typeof designs.create>) => {
    const design = await pending
    publishCard(design, true)
    return design
  }
  ipcMain.handle('designs:list', (_e, canvasId: string) => designs.list(canvasId))
  ipcMain.handle('designs:default-revision', (_e, id: string) => designs.defaultRevision(id))
  ipcMain.handle('designs:create', (_e, input: unknown) => reportCreated(designs.create(input)))
  ipcMain.handle('designs:copy', (_e, input: unknown) => reportCreated(designs.duplicate(input)))
  ipcMain.handle('designs:rename', async (_e, id: string, name: string) => {
    const updated = await designs.rename(id, name)
    publishCard(updated)
    return updated
  })
  ipcMain.handle('designs:delete', async (_e, id: string, revision: number) => {
    const { canvasId } = designs.summary(id)
    await designs.delete(id, revision)
    publish({ type: 'design_deleted', canvasId, designId: id, designCount: designs.count(canvasId) })
  })
  ipcMain.handle('designs:thumbnail', (_e, id: string, revision: number) => designEditor.thumbnail(id, revision))
  app.on('before-quit', () => { quitting = true })
  app.on('will-quit', () => {
    jobs.close()
    void mcp.close()
    images.close()
    database.close()
  })
  ipcMain.handle('mcp:status', () => mcp.getStatus())
  ipcMain.handle('mcp:set-enabled', (_e, enabled: unknown) => {
    if (typeof enabled !== 'boolean') throw new Error('无效的 MCP 服务状态')
    return mcp.setEnabled(enabled)
  })
  ipcMain.handle('mcp:copy-connection', async (_e, format: unknown) => {
    const { url, token } = await mcp.getConnection()
    if (format === 'token') clipboard.writeText(token)
    else if (format === 'codex') clipboard.writeText(`[mcp_servers.ai_design_studio]\nurl = "${url}"\nhttp_headers = { Authorization = "Bearer ${token}" }\n`)
    else throw new Error('无效的连接配置格式')
  })
  ipcMain.handle('models:list', () => database.listModels())
  ipcMain.handle('models:save', async (_e, models: ModelConfig[]) => {
    const normalized = onePerTask(models).map(normalizeModelConfig)
    normalized.forEach(model => { if (model.provider === 'openai' && model.proxyEnabled) proxyRules(model.proxyUrl || '') })
    await database.saveModels(normalized)
    return true
  })
  ipcMain.handle('model:test', async (_e, model: ModelConfig) => testModelConnection(model))
  ipcMain.handle('canvases:list', () => database.listCanvases())
  ipcMain.handle('canvases:create', async (_e, id: string, name: string) => database.createCanvas(id, name))
  ipcMain.handle('canvases:rename', async (_e, id: string, name: string) => database.renameCanvas(id, name))
  ipcMain.handle('artworks:list', async (_e, canvasId: string) => {
    await database.flush()
    return database.listArtworks(canvasId)
  })
  ipcMain.handle('canvas-groups:list', (_e, canvasId: unknown) => database.listArtworkGroups(listArtworkGroupsInput.parse({ canvasId }).canvasId))
  ipcMain.handle('canvas-groups:change', (_e, input: unknown) => changeArtworkGroups(artworkGroupChangeInput.parse(input)))
  ipcMain.handle('artworks:save', async (_e, artworks) => { await database.saveArtworks(artworks); return true })
  ipcMain.handle('artworks:move', async (_e, id: string, x: number, y: number) => { await database.moveArtwork(id, x, y); return true })
  ipcMain.handle('artworks:move-many', (_e, updates, canvasId: string) => database.moveArtworks(updates, canvasId))
  ipcMain.handle('canvas:move-items', (_e, canvasId: string, moves) => database.moveCanvasItems(canvasId, moves))
  ipcMain.handle('artworks:delete', async (_e, id: string, poster: import('../src/lib/design').PosterDeletionChoice) => {
    const result = await database.deleteArtwork(id, poster)
    publish({ type: 'artwork_deleted', ...result })
    if (result.keptDesign) publishCard(result.keptDesign, true)
    return true
  })
  ipcMain.handle('artwork-versions:list', (_e, artworkId: string) => database.listArtworkVersions(artworkId))
  ipcMain.handle('artwork-versions:save', (_e, version) => database.saveArtworkVersion(version))
  ipcMain.handle('artwork-versions:apply', (_e, artworkId: string, versionId: string) => applyVersion(artworkId, versionId))
  ipcMain.handle('image:save', async (_e, dataUrl: string, suggestedName: string) => {
    const source = images.original(dataUrl)
    const mime = source?.mime ?? dataUrl.match(/^data:(image\/[\w.+-]+);base64,/)?.[1]
    const extension = mime === 'image/jpeg' ? '.jpg' : mime === 'image/webp' ? '.webp' : extname(suggestedName) || '.png'
    if (extension !== extname(suggestedName)) suggestedName = suggestedName.replace(/\.[^.]*$/, '') + extension
    const result = await dialog.showSaveDialog({ defaultPath: suggestedName, filters: [{ name: '图片', extensions: [extension.slice(1)] }] })
    if (result.canceled || !result.filePath) return null
    const bytes = source?.bytes ?? Buffer.from(dataUrl.slice(dataUrl.indexOf(',') + 1), 'base64')
    await writeFile(result.filePath, bytes)
    return result.filePath
  })
  createWindow(database)
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(database) })
  app.on('second-instance', () => {
    const window = BrowserWindow.getAllWindows()[0]
    if (!window) { void createWindow(database); return }
    if (window.isMinimized()) window.restore()
    window.focus()
  })
})
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit() })

async function testModelConnection(config: ModelConfig) {
  config = normalizeModelConfig(config)
  if (!config.apiKey.trim()) return { ok: false, modelFound: false, message: '请先填写 API Key' }
  const startedAt = Date.now()
  try {
    const endpoint = `${apiRoot(config.baseUrl)}/models`
    const response = await fetchModel(config, endpoint, { headers: { Authorization: `Bearer ${config.apiKey}` }, signal: AbortSignal.timeout(15_000) })
    const raw = await response.text()
    if (!response.ok) {
      let message = raw
      try { message = JSON.parse(raw)?.error?.message || raw } catch { /* keep response text */ }
      return { ok: false, modelFound: false, message: response.status === 401 || response.status === 403 ? 'API Key 无效或没有访问权限' : `连接失败（HTTP ${response.status}）：${message.slice(0, 180)}` }
    }
    let models: Array<{ id?: string }> = []
    try { const json = JSON.parse(raw); models = Array.isArray(json.data) ? json.data : Array.isArray(json.models) ? json.models : [] } catch { /* endpoint is reachable */ }
    const modelFound = models.some(item => item.id === config.model)
    return { ok: true, modelFound, latencyMs: Date.now() - startedAt, message: modelFound ? `连接成功，已找到 ${config.model}` : `连接成功，但模型列表中未找到 ${config.model}` }
  } catch (error) {
    if (error instanceof ModelNetworkError) {
      const proxySuggestion = config.provider === 'openai' && !config.proxyEnabled ? suggestLocalModelProxy() : undefined
      return { ok: false, modelFound: false, message: error.message, proxySuggestion }
    }
    return { ok: false, modelFound: false, message: error instanceof Error ? error.message : '无法连接模型服务' }
  }
}
