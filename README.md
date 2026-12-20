# 出图

一款本地优先的桌面 AI 图片创作工具，支持多画布、文生图、图生图、图片编辑和版本管理。

> 这个仓库已经准备好用于 Vibe Coding。开始开发前，请先运行项目，再阅读需求文档并对照真实 UI 设计稿，不要只根据文字重新想象界面。

![画布和图片分组](./docs/design/10-画布和分组.png)

## Vibe Coding 入口

- [需求文档](./docs/需求文档.md)：产品目标、功能需求、交互规则、实现顺序和验收标准。
- 画布操作见 [空画布](./docs/design/09-空画布.png) 和 [画布和分组](./docs/design/10-画布和分组.png)。
- 编辑工具见 [图片编辑器](./docs/design/11-图片编辑器.png) 和 [图层合成](./docs/design/12-图层合成.png)。
- 同图多方案见 [设计稿列表](./docs/design/13-独立设计稿.png)、[画布多方案](./docs/design/15-画布多方案.png) 和 [手动接管](./docs/design/16-手动接管.png)。
- 人机协同见 [AI 备选](./docs/design/17-AI备选.png)、[协同历史](./docs/design/18-协同历史.png) 和 [开发计划](./docs/出图人机协同开发计划.md)。
- 从真实商品照片到三稿比选、手动改价和竖版交付，见 [M5 演示和验收](./docs/m5/README.md)、[商品海报 Skill](./skills/chutu-product-poster/SKILL.md) 和 [Codex / WorkBuddy 操作示例](./docs/m5/双客户端操作.md)。装好依赖后用 `npm run demo:m5` 亲自接手改价。

<details>
<summary>早期界面截图</summary>

- [主界面](./docs/design/01-主界面.png)
- [新建画布](./docs/design/02-新建画布.png)
- [画布右键菜单](./docs/design/03-画布右键菜单.png)
- [新建图片](./docs/design/04-新建图片.png)
- [图片右键菜单](./docs/design/05-图片右键菜单.png)
- [删除确认](./docs/design/06-删除确认.png)
- [图片编辑器](./docs/design/07-图片编辑器.png)
- [图生图与版本](./docs/design/08-图生图版本.png)

</details>

## 当前已经实现

### 多画布

- 在左侧栏新建、搜索和切换画布。可以收起侧栏以扩大工作区。
- 点击画布卡片直接打开，并展开或收起图片元素列表。
- 画布卡片展示首张作品封面、作品数量和更新时间。
- 右键画布可以修改名称、新建 AI 图片或上传图片。

### 画布交互

- 无限平移和缩放。
- 选择工具、抓手工具、框选和多选。
- 拖动结束时自动保存坐标。多选移动在同一次事务中保存，失败时整批恢复原位。
- 适配全部内容和适配选中内容。
- 侧栏可定位原图和独立设计稿。设计稿卡片显示合成预览，双击可打开图层，右键可复制、重命名或删除。

### 图片管理

- 通过「导入图片」或直接拖放将多张本地图片加入画布。单张图片最大 20 MB。
- 选中单张图片后可以编辑、分组、保存或删除。选中多张后可以一起移动和分组。
- 图片右键菜单支持编辑和删除。
- 删除前提示影响范围。删除素材后，其他海报中已使用的图层和背景仍可编辑、导出。
- 将图片以 PNG、JPEG 或 WebP 保存到本地。

### AI 图片生成

- 文生图、图生图和局部重绘共用[后台任务](#后台任务)。桌面端和 MCP 都可以查进度、取消、重试和查看结果。
- 文生图和图生图使用两套独立模型配置。
- 内置 OpenAI 官方服务预设，也支持 Constreet 和自定义 OpenAI 兼容服务。
- 选择 OpenAI 官方后自动填入接口地址，模型 ID 支持建议列表和手动输入。
- OpenAI 官方服务支持可选的 HTTP、HTTPS、SOCKS5 网络代理；连接测试、图片生成、图片编辑及结果下载共用对应模型的代理配置。
- 支持正方形、横图和竖图尺寸。
- 支持 `low`、`medium`、`high` 三档质量。
- 模型配置支持连接测试，可检查 API Key、网络和目标模型。

### 图片编辑与版本

- 亮度、对比度和饱和度实时调整。
- 左转、右转、水平翻转和垂直翻转。
- 原始图片自动保存为 V1。
- 基础调整、旋转、翻转和调色会自动保存到选中版本，保留版本号。可手动保存并在历史中撤销、重做。
- 每次图生图生成一个递增的新版本。
- 可以在版本列表中预览、选择和应用历史版本。
- 按图片原始分辨率导出调整结果。

### 本地持久化

- 画布、图片、提示词、坐标、版本、模型配置和后台任务保存在本地。
- SQLite 按事务写入变更。一次拖动只提交一次坐标，自动保存会同时提交图片版本和编辑历史。
- Electron 渲染进程不直接访问 Node.js、数据库或本地文件系统。
- API 请求和文件保存统一由 Electron 主进程处理。

## 技术栈

| 层级 | 技术 |
| --- | --- |
| 桌面容器 | Electron 44 |
| 前端 | React 18 + TypeScript |
| 构建 | electron-vite + Vite |
| 样式 | Tailwind CSS + shadcn/ui 风格组件 |
| 图标 | Lucide React |
| 本地数据 | SQLite（内置 `node:sqlite`） |
| AI 接口 | OpenAI Images API 兼容协议 |

## 快速运行

环境要求：

- Node.js 22.16 及以上的 22.x 版本，或 Node.js 24 及以上版本。
- npm 10 或更高版本。
- macOS 或 Windows 桌面环境。

安装依赖并启动开发模式：

```bash
npm install
npm run dev
```

运行回归测试并执行生产构建校验

```bash
npm test
npm run build
```

预览生产构建：

```bash
npm run preview
```

## 第一次使用

1. 启动应用。
2. 点击左侧栏底部的「模型配置」。
3. 分别配置文生图模型和图片编辑模型。
   - 使用官方服务时，服务类型选择“OpenAI 官方”，填写自己的 OpenAI API Key；接口地址自动填入，模型 ID 可按账户权限修改。
   - 默认使用 `gpt-image-2.6-flare`，支持的模型与参数可查看 [OpenAI 图片生成文档](https://developers.openai.com/api/docs/guides/image-generation)。
   - 如需网络代理，在对应模型下勾选“使用代理”，填写完整地址，例如 `http://127.0.0.1:7890` 或 `socks5://127.0.0.1:1080`。代理程序需要已启动，当前支持无需用户名和密码的代理。关闭后直连，文生图和图生图分别保存设置。
4. 点击「测试连接」检查 API 地址、API Key 和模型名称，再点击「保存配置」。
5. 打开已有画布，或在侧栏点「新建」。
6. 在空画布中央点「AI 生图」或「导入图片」。添加第一张图片后，这两个操作会移到画布顶栏。

没有配置模型时，上传图片、画布和本地基础编辑仍然可以使用。

## 用本机 Agent 操作画布

1. 打开桌面应用，点击侧栏底部的 **MCP 接入 → 启动服务**。服务地址为 `http://127.0.0.1:38473/mcp`。
2. 使用 Codex 时，点击 **复制 Codex 配置**，粘贴到用户级 `~/.codex/config.toml`，重新加载 Codex。其他支持 Streamable HTTP 的客户端可使用上面的地址，并在 `Authorization` 请求头填入 `Bearer <MCP 访问令牌>`。
3. 试着对 Agent 说「列出出图里的画布」，或者「在『夏季新品』画布生成一张 3:2 的商品海报」。

- 用 `list_canvases` 查画布，用 `create_canvas` 新建，用 `rename_canvas` 重命名。
- 用 `list_artwork_groups` 查看画布内分组，再按任务用 `create_artwork_group` 自定名称。用 `rename_artwork_group` 重命名，`reorder_artwork_groups` 按提交的全部分组 ID 排序。用 `assign_artworks_to_group` 同时传入 `artworkIds` 和 `designIds` 批量归组，`groupId: null` 移回未分组。`delete_artwork_group` 删除分组，组内原图和稿件回到未分组。
- 用 `import_local_image` 传入 `canvasId` 和 `filePath`，将本机图片导入指定画布。路径须为运行出图的电脑上的绝对路径，支持不超过 20 MB 的 PNG、JPEG 和 WebP。工具返回 `artworkId`、文件名及图片尺寸。
- 用 `list_artworks` 查画布里的图片，可按 `groupId` 筛选。用 `move_artwork` 设置图片左上角的画布坐标 `x` 和 `y`，支持负坐标。
- `delete_artwork` 会永久删除图片、该图的版本和默认海报，独立设计稿保留。`delete_canvas` 会连同画布里的设计稿一起删除。两项操作均需要 `confirm: true`。删除画布前用 `list_canvases` 核对图片数和设计稿数，若有独立稿，需传入经用户确认的 `designCount`。其他画布仍在使用的素材会保留到最后一个引用消失。
- 用 `generate_image` 提交文生图，用 `get_image_job` 查进度。完整的[后台任务工具](#用-mcp-管理后台任务)也能处理图生图和局部重绘。

MCP 仅供本机使用，调用时需保持应用运行。服务开关和访问令牌会在下次启动时恢复。停止 MCP 服务后，已提交的任务仍会继续执行。请把复制的访问令牌保存在客户端的本地配置中。

## 后台任务

提交后可以继续编辑、切换画布或离开当前稿件。在画布顶栏点「任务」，也可以在图片或设计稿编辑器顶栏点「后台任务」图标。任务列表可切换「全部」「进行中」「待处理」「已完成」，点开一项可以看到目标、提示词、模型、发起人和进度。服务商提供进度时显示百分比，其余时间显示当前阶段。

| 任务 | 在哪里提交 | 完成后 |
| --- | --- | --- |
| 文生图 | 在画布点「AI 生图」，填写提示词并点「生成图片」 | 图片自动加入提交时指定的画布 |
| 图生图 | 在图片编辑器选好来源版本，打开「AI 图生图」，点「生成新版本」 | 在原图的「版本」中新增一项，当前版本保持不变 |
| 局部重绘 | 在默认海报或独立稿选中图片层，点「像素编辑 → 局部重绘」，画好选区、填写提示词，点「生成预览」 | 在「待处理」中点「查看结果」，确认满意后再点「应用结果」。只修改原目标层的选区 |

独立稿等待重绘期间可修改其他图层。应用时如果同一层、图片来源、画幅或历史位置已变，系统会保留预览，拒绝覆盖。默认海报要求修订号仍与提交时一致。删除目标后，未应用的重绘只保留预览。

[查看任务面板](./docs/design/19-后台任务.png) · [查看重启后的任务状态](./docs/design/20-重启恢复.png)

### 取消、重试和重启恢复

一次最多运行两项任务。点「暂停队列」会暂停所有画布的新请求，重启后仍然有效。已发出的请求继续接收和保存结果。重新提交前可检查排队列表，取消不需要的任务，再点「恢复队列」。

「取消任务」会停止本机后续处理和写入。请求已发出时需要点「确认取消」，服务商仍可能继续生成并收费。退出应用会中断本机处理，重新打开后按已保存的进度恢复。

| 退出或中断时的进度 | 出图如何处理 |
| --- | --- |
| 正在排队或准备图片，尚未开始提交 | 重启后继续排队 |
| 已保存服务商查询地址或图片下载地址 | 重启后继续查询原任务或下载结果。下载链接失效时，若保存了原查询地址，会尝试从原任务获取新链接 |
| 已收到并保存模型输出 | 继续本地处理和保存，无须再调用模型 |
| 已开始提交，无法确认服务商是否接收，或只拿到任务 ID 没有查询地址 | 标记「结果待确认」，不自动重新提交 |

**可能再次收费时，先核对服务商的任务记录和账单。** 详情里有服务商任务 ID 时可用它查询。确实要重新生成，再点「重试 → 确认重新提交」。只想查看进度时请打开原任务。再次点生成按钮会创建一项新任务。若原任务提示模型或服务地址已更改，恢复原配置后再重试。

### 用 MCP 管理后台任务

新生成使用唯一的 `requestId`，保存返回的 `jobId`。客户端超时或重启后可用相同参数和原 `requestId` 找回同一任务。相同 ID 改参数会被拒绝。兼容旧客户端时，`generate_image` 和默认海报重绘允许省略 `requestId`，相同参数会复用原任务。

| MCP 工具 | 参数和用途 |
| --- | --- |
| `generate_image` | 传 `canvasId`、`prompt` 和 `requestId`。可选 `modelId`、`size`、`quality` |
| `generate_image_version` | 传 `artworkId`、`versionId`、`prompt` 和 `requestId`。尺寸、质量和模型可选 |
| `redraw_design_region` | 传 `designId`、`expectedRevision`、`layerId`、`selection`、`prompt`、`modelId` 和 `requestId`。使用当前选区时另传 `expectedSelectionId` |
| `list_image_jobs` | 查看队列是否暂停（`paused`）和桌面、MCP 发起的任务。可用 `canvasId`、`status` 筛选，用 `offset`、`limit` 分页。默认返回最新 20 条 |
| `set_image_queue_paused` | 按用户要求传 `paused: true` 暂停整个队列，传 `paused: false` 恢复。恢复后排队任务会继续提交，可能收费 |
| `get_image_job`、`preview_image_job` | 传 `jobId` 查状态或预览。查看 `status`、`phase`、`attempt` 和可选的 `progress`。预览工具在完成后返回图片 |
| `cancel_image_job`、`retry_image_job` | 传 `jobId` 和刚读到的 `attempt`，分别检查 `canCancel`、`canRetry`。重复发送同一次操作沿用原 `attempt` |
| `apply_image_job` | 用户看过预览并同意应用局部重绘后，传 `jobId` 和 `confirm: true`。重复调用不会重复写入 |

文生图和图生图的 `size` 支持 `1024x1024`、`1536x1024` 和 `1024x1536`，默认方图。任务状态 `status` 包括 `queued`、`running`、`completed`、`cancelled`、`failed` 和 `uncertain`。重绘的 `completed` 表示预览已生成，`applied` 表示是否已经写入。

当 `status` 为 `uncertain` 时，先让用户核对原请求。若 `requiresConfirmation` 为 `true`，必须先取得用户对可能再次收费的明确同意，才能在 `retry_image_job` 中传 `confirmCharge: true`。不要通过新建请求绕过确认。

下例用 `get_editor_context` 的 `designTarget` 和 `list_image_edit_models` 返回的模型 ID，组装 `redraw_design_region` 参数。

```js
function redrawSelection({ designTarget }, modelId, requestId) {
  const region = designTarget?.selection
  if (!region || region.layerId !== designTarget.activeLayerId) throw new Error('请先选中需要重绘的区域')
  return {
    designId: designTarget.designId,
    expectedRevision: designTarget.revision,
    layerId: region.layerId,
    selection: region.mask,
    expectedSelectionId: region.selectionId,
    prompt: '把选区里的纸杯改为白瓷杯，保持原来的光照和透视',
    modelId,
    requestId
  }
}
```

## 画布内分组

点击顶栏的「新建分组」并填写名称。窄窗口里可以从「…」菜单找到它。在侧栏把图片或设计稿拖到组名上，也可以在画布里框选多张卡片，点击浮动工具栏的「分组」。点击组名可在画布中定位整组。分组菜单提供重命名、上移、下移和删除。

## 大画布和多图层预览

- 画布只加载可见区域及其周边的图片。缩小时使用缩略图，放大时自动提高分辨率。按 Shift+1 查看全部，按 Shift+2 聚焦选中图片。
- 海报拖动、缩放、旋转和调节不透明度时，编辑器复用选中图层上方和下方的合成结果。松手后刷新正式预览。蒙版和像素画笔可以连续落笔，每笔可单独撤销。
- 基础调整的「适合窗口」预览长边最多 1800 像素。选择「100%」可检查原尺寸细节。直接保存、导出和图生图均使用对应版本的完整图像。

## 用一张图片做多套设计稿

1. 在画布选中图片，点击浮动工具栏的「设计稿 → 新建设计稿」。选择「从图片新建」使用画布当前版本。已有分层海报时，也可以点「复制原海报」，连同图层、蒙版和像素修改一起保留。
2. 打开一份稿件后，点顶栏「复制设计稿」制作另一套方案。副本从复制时的画面开始记录历史。每套稿件单独保存最近 60 个状态，支持「历史」面板、⌘Z / Ctrl+Z 撤销、⌘⇧Z / Ctrl+Shift+Z 重做。回退后继续修改只会清除当前稿件的后续重做记录。
3. 从画布顶栏「设计稿」查看全部稿件、重命名、复制或删除。删除原图后，仍能从这里打开、编辑和导出独立稿。删除图片时如果有默认海报，桌面端默认勾选「把原海报保留为独立设计稿」，会保留当时的画面，原图的混合历史随图片删除。

新稿自动排在来源附近，默认继承分组。卡片位置单独保存，移动卡片不占用图层撤销记录。旧项目中的独立稿也会显示在画布上。双击原图进入「图层合成」或使用 MCP 的 `open_poster` 仍然打开默认海报和原有历史。

### 和 AI 同时编辑一份设计稿

1. 选中商品图，对已连接的 Agent 说「用选中图片做 A、B、C 三份独立设计稿，分别做成方图、横图和竖图。标题和价格都用可编辑文字层，先让我看预览。」点击画布上的「查看 3 份新设计稿」即可一起比较。
2. 双击 B，选中标题层，输入「山海之约」。这时可让 Agent「把这份设计稿的背景换成暖灰色」。背景更新时，输入框里的文字会保留。
3. 如果 AI 同时改这个标题，顶栏「AI 备选」会显示数量。先点「应用文字」，再打开「AI 备选」，对比「当前已保存」和 AI 的方案。备选会保留到下次打开这份稿件。
4. 点「应用备选」采纳结果，或点「另存新稿」同时保留两个方案。只要自己的版本时，点「丢弃备选」并确认。如果原图层已删除或画幅变化导致备选无法直接应用，仍可另存备选的原始画面。
5. 打开「历史」查看每一步的「用户」或「AI」标记。应用备选记为一步 AI 编辑，撤销即可回到采纳前的状态。旧记录没有来源信息时不显示标记。

选中图片图层并画好选区后，也可以说「把我现在选的这块区域转成这层的蒙版」。需要暂停整份稿件的自动写入时，点「手动接管」。期间仍可自己处理备选。点「恢复 AI 编辑」或退出编辑器后，Agent 可继续编辑。其他稿件不受影响。

### Agent 如何读写独立设计稿

| 目的 | MCP 调用 |
| --- | --- |
| 确认目标 | `get_editor_context` 返回上下文序号 `contextVersion`。独立稿看 `designTarget`，原图和默认海报看 `target`。多选时查看 `selectedArtworks` 和 `selectedDesigns`，等用户明确目标。用 `list_designs` 按画布和分组分页查询 |
| 创建与复制 | `create_design` 传 `canvasId`、`artworkId`、`name` 和 `requestId`，可指定 `versionId`。`duplicate_design` 传原稿 ID、修订号、请求 ID 和新名称。两者都可指定卡片坐标 `x`、`y` |
| 读写图层 | `get_design` 返回卡片信息 `design`、最新已保存的图层文档 `document`、编辑状态和 `candidateCount`。卡片宽高是画布显示尺寸，导出尺寸以文档为准。`edit_design` 的一组 `operations` 成功应用后对应一次撤销 |
| 查看备选 | `list_design_candidates` 传 `designId`，返回 `design` 和 `candidates`。`preview_design_candidate` 传 `designId`、`candidateId` 和当前稿件的 `expectedRevision`，返回 PNG 预览。若有 `applyBlocked`，向用户说明无法直接应用的原因。备选由用户在桌面处理 |
| 预览与交付 | `preview_design` 返回指定稿的 PNG 预览。`export_design` 支持 `png` 或 `jpeg`，可指定 `current`、`square` 或 `portrait`。文件保存到本机下载目录的「出图」文件夹 |
| 历史 | `get_design_history` 返回 `history.entries` 和 `history.cursor`。每步的 `actor` 为 `user` 或 `ai`，旧记录可缺省。`navigate_design_history` 指定 `action` 为 `undo` 或 `redo`，也可单独传 `cursor` 跳转 |

**识别当前图层**　打开独立稿时，`designTarget` 提供 `activeLayerId`、`activeLayer`、`activeTool` 和 `selection`。例如选中 `text:title` 时，`upsert_text` 传入完整文字层，`layer.id` 填 `title`。选中 `image:logo` 时，`set_image` 的 `layerId` 填 `logo`。操作蒙版时保留完整图层 ID。

**使用当前选区**　没有可用选区时 `selection` 为 `null`。有选区时，`selection` 包含 `layerId`、`artworkId` 和 `versionId`。`selection.mask` 使用图层变换前的源图 0–1 坐标，`coordinateSpace` 为 `normalized_source`。下例用同一次 `get_editor_context` 的结果组装 `edit_design` 参数。

```js
function maskEdit({ designTarget }, requestId) {
  const s = designTarget?.selection
  if (!s || s.layerId !== designTarget.activeLayerId) throw new Error('请先在目标图层画好选区')
  return {
    designId: designTarget.designId,
    expectedRevision: designTarget.revision,
    expectedSelectionId: s.selectionId,
    requestId,
    operations: [{ op: 'set_layer_mask', layerId: s.layerId, base: { type: 'selection', selection: s.mask } }]
  }
}
```

**处理并发编辑**　复制、修改、历史跳转和导出都要传 `designId`、`expectedRevision` 和 `requestId`。每次新操作使用唯一请求 ID，只有工具和参数完全相同的重试才复用。

- `busy` 为真时，复制、历史跳转和导出需等待。若 `exclusive` 为假且有 `pendingLayerId`，`edit_design` 仍可修改其他图层。手动接管（`designTarget.manualTakeover`）、调整尺寸、图层排序或历史跳转期间暂停整稿写入。
- `applied: true` 表示本次编辑已提交。即使修订号前进，只要改动没有交集，系统也可以在最新稿上合并。后续操作读取返回的 `design.revision`。
- `applied: false` 且有 `candidate` 表示整组修改已存为备选，例如与用户同时改同一层，或依赖的选区已变化。告知用户去桌面比较，勿换修订号强行重试。预览备选前重新获取当前稿件的修订号。
- 收到 `DESIGN_BUSY` 等用户完成。收到 `REVISION_CONFLICT` 用 `get_design` 重读最新状态，再决定下一步。收到 `REQUEST_CONFLICT` 检查请求 ID 和参数，避免重复创建或导出。

## 图片编辑器

双击画布里的图片进入编辑器。左侧的「图像」包含基础调整、裁剪和调色，「修饰」包含局部精修和人像磨皮，「创作」包含图层合成和 AI 图生图。中间查看效果，右侧可切换「属性」「图层」「版本」或「历史」。窄窗口会将工具栏和属性面板排在图片上下。

「调整」和「调色」会在停止修改约 0.7 秒后保存。点「保存到当前版本」或按 ⌘S / Ctrl+S 可以立即保存。切换工具、切换版本、返回画布或关闭窗口时会先提交待保存的调整。保存失败会保留当前修改，并提示重试。未确认的裁剪、局部重绘预览、AI 生成请求仍需按相应工具的按钮提交。

调整画布当前版本时，画布、列表和封面同步更新。编辑其他版本时，只更新选中版本，需要点「应用到画布」才能切换画布显示。版本号保持不变，每次保存会分配指向本次画面的版本 ID。Agent 可调用 `list_artwork_versions` 获取最新 ID。已绑定旧画面的海报仍使用当时的图片。

打开「图层 → 添加图片」可从当前画布一次选入多张图片。拖动列表右侧的手柄调整图片、主体和文字的叠放顺序。选中图片后，拖动图片可移动，拖动四角可等比缩放，拖动四边的手柄可单向拉伸，拖动圆形旋转手柄可转动图片。也可以在属性面板输入位置、大小、角度并调整不透明度。背景位于底层，接触阴影随主体移动。

在「基础调整」的属性面板或「图层合成」的工具栏中可找到「图像尺寸」与「画布尺寸」。前者缩放图片内容或海报排版，可锁定宽高比。后者按九宫格锚点扩展或裁切边缘，保持已有内容的大小。单图尺寸调整另存为版本，海报尺寸直接保存在文档中。

主体的纯色背景可通过边缘颜色去除，复杂背景可沿主体边缘手动描边。每张图片的图层文档首次创建时绑定选中的图片版本。新增图片图层绑定添加时的素材版本。修改会自动保存。

选中主体、图片图层或图片背景，点「添加蒙版」后用「隐藏」和「恢复」画笔修边。可开启「显示蒙版叠加」查看隐藏区域。用「绘制选区」框出要保留的范围，再点「选区转蒙版」。精修和调色中的选区也可以用于同一图片版本的图层。已有的纯色抠图和手动描边蒙版都可以继续修边。

选中图片图层后点「像素编辑」。画笔可调颜色、大小和不透明度，橡皮擦将涂过的像素擦成透明。仿制图章可先点「选择取样点」，也可以按住 Option 或 Alt 选点，随后连续涂抹。每笔修改自动保存到当前图层，并进入统一历史。

在像素编辑中点「移除物体」后框选区域，生成预览再点「应用结果」。移除在本机用周围像素填补，适合简单背景。「局部重绘」调用图生图模型，在[后台任务](#后台任务)里查看和应用结果。

顶部可逐步撤销和重做，右侧「历史」可直接点选任一步。图层修改、每笔蒙版、尺寸调整、基础调整、旋转、翻转、调色、另存的裁剪版本及应用到画布按提交顺序记录，每张图片保留最近 60 个状态。回到旧步骤后继续编辑，会清除后续重做记录，已经保存的图片版本仍可在「版本」中查看。

Agent 可用 `get_artwork_preview` 看原图，用 `open_poster` 创建或打开文档，按返回的 `revision` 通过 `edit_poster` 修改图层。用 `get_editor_history` 查看历史，用 `navigate_editor_history` 跳到任一步。用 `preview_poster` 检查排版，用 `export_poster` 导出。支持 PNG 和 JPEG，可导出当前尺寸、1080 × 1080 方图或 1080 × 1620 竖图，文件保存到本机下载目录中的「AI设计助手」。

用 `inspect_poster_layer_pixels` 查看当前图层，用 `preview_poster_layer_mask` 查看图层与蒙版。用 `paint_poster_layer_pixels` 提交一笔画笔、橡皮擦或连续仿制图章。图层点位使用 0–1 坐标，每笔都记录到统一历史。

默认海报使用 `preview_poster_layer_region`。`mode: "remove"` 在本机处理，直接返回临时预览和 `draftId`。`mode: "redraw"` 传 `artworkId`、`revision`、`layerId`、`selection`、`prompt`、`modelId` 和 `requestId`，返回后台任务。用 `get_poster_region_job` 传 `jobId` 取重绘预览和 `draftId`。用户确认后，两种模式都可以用 `save_poster_layer_region` 传 `draftId` 应用。独立稿请使用 `redraw_design_region` 和 `apply_image_job`。

可以对 Agent 说「用画布上的商品图做一张海报。抠掉白底，换成暖灰背景，加接触阴影，标题写『夏日限定』，价格写『¥ 99』，先预览，再导出方图和竖图。」

## 用 Agent 精修人像

图片编辑器提供「人像磨皮」，支持调整磨皮、提亮强度和处理范围。也可以请 Codex 先看预览，按肤质、光线和用户要求决定强度，再调用 `retouch_portrait`。合照可以处理所有人脸、主要人脸，或框选要处理的人脸。

- `underEyeShadows` 轻抬眼下阴影，`cheekTone` 均匀两颊的局部色差。两项强度均为 0–100，可独立使用。
- `dressHighlights` 压低白纱亮部。填写 `strength`（1–100），并在 `region` 中沿白纱传入原图归一化的多边形顶点 `[{ x, y }, …]`。
- 用 `versionId` 指定精修的源版本。可把三项精修与 `smoothing`、`brighten` 一起提交。MCP 中省略 `smoothing` 时，磨皮强度为 0。

精修和人脸定位在本机执行，结果保存为新版本。Agent 可用 `get_artwork_preview` 传入版本 ID 检查结果，确认后用 `apply_artwork_version` 应用到画布。让 Codex 看图时，预览缩略图会通过 MCP 返回给 Codex。

人脸定位使用 [OpenCV Zoo 的 YuNet 模型](https://github.com/opencv/opencv_zoo/tree/47534e27c9851bb1128ccc0102f1145e27f23f98/models/face_detection_yunet)，MIT 许可证随模型保存在 `electron/assets/yunet`。

## 局部精修

在图片编辑器点「局部精修」，可以框选放大、用矩形、椭圆、描边或画笔加选和保护区域，再添加调色、点修、取样克隆或纹理操作。点「预览对比」查看同位置的前后效果，满意后另存为新版本。切换画布上的图片通过编辑器的「应用到画布」完成。

在 Codex 里可以直接说「看下当前这张，眼下的阴影提一点，先给我看看对比」。

1. `get_editor_context` 返回当前画布、选图和正在查看的版本；按名称查找可用 `list_canvases` 和 `list_artworks`。
2. `inspect_artwork` 读取全图或局部裁切。`region` 的 `x`、`y`、`width`、`height` 相对于整张源图，取值 0–1；元数据也记录原图尺寸和裁切像素位置。
3. `preview_photo_mask` 读取加选、保护和羽化后的叠加预览。调色或纹理操作可直接携带同样的 `mask`，省略即调整全图。点修可自动取样，克隆需要指定取样位置。
4. `preview_photo_edit` 按顺序渲染一组操作，返回同范围的前后图和临时 `draftId`。预览阶段不写入版本库。支持再次生成对比来调整方案。
5. `save_photo_edit_version` 把草稿另存为全分辨率版本，`apply_artwork_version` 再将指定版本显示到画布。预览草稿在当前进程中保留 20 分钟，最多保留近期 32 份。

## 调色

打开「图片编辑器 → 调色」，可以在底图上取样、查看 RGB 直方图、调整白平衡和曝光、编辑 RGB 或单通道曲线、分颜色调 HSL、给不同亮度范围上色。用「保护区域」圈出白纱或肤色，可以保护这些区域。调色自动保存到选中版本。点击「预览对比」可查看底图与调色结果，还可以另存一份新版本。

- `inspect_photo_colors` 读取直方图及局部色样。`preview_photo_edit` 接受 `grade` 操作，可以和其他修图操作串联。`mask.include` 为 `[]` 时，`exclude` 从全图减去相应区域。
- 另存调色版本时会保留底图和参数。应用中选中该版本再次点「调色」会加载配方，MCP 可用 `get_photo_edit_recipe` 读取后改参数重新预览。

## 黄金构图裁剪

打开「图片编辑器 → 裁剪」，选画幅比例或自由裁剪。拖动框内移动裁剪框，拖角调整大小，可以切换 38.2%／61.8% 黄金网格。选定比例后点选主体，再点「推荐裁法」比较候选。点「预览裁剪」查看原图构图框和裁剪结果，再按需另存版本或应用到画布。

点「拉直」，沿地平线或其他水平边缘拖出参考线。也可以用角度滑杆或数值微调。裁剪框会收在旋转后的图像范围内，避开露出的空边。

1. MCP 用 `inspect_artwork` 查看指定源版本，定位构图重点。
2. 用 `suggest_artwork_crop` 传入 `aspect`，可选 `focus`、必须完整保留的矩形 `keep`，以及水平线位置 `horizon`。这三项使用相对源图的 0–1 坐标。返回候选的像素框、保留比例和效果图。
3. 把选中的像素框传给 `preview_photo_edit` 的 `{ "type": "crop", "box": … }`，裁剪须在操作列表末尾。预览生成后可用 `save_photo_edit_version` 另存全分辨率裁剪版本，再用 `apply_artwork_version` 切换画布版本。

## 推荐的 Vibe Coding 流程

1. 阅读 [需求文档](./docs/需求文档.md) 中对应模块的功能和验收标准。
2. 打开 [UI 设计稿目录](./docs/design/)，确认目标状态真实长什么样。
3. 执行 `npm run dev`，亲自操作当前功能，理解现有交互。
4. 使用 `rg` 找到对应组件和主进程接口，尽量复用现有结构。
5. 完成一个小闭环后立即在运行中的 Electron 应用内验证。
6. 执行 `npm run build`，保证 TypeScript 和三个构建目标全部通过。
7. 涉及 UI 的修改，在 `1440 × 920` 窗口下对照设计稿检查。

## Vibe Coding 约束

- 不要把画布改成普通图片网格或瀑布流。
- 不要制作只有视觉、没有实际行为的静态按钮和菜单。
- 保持单行顶栏、可折叠侧栏和画布的主要结构，窄窗口使用抽屉式侧栏。
- 界面使用浅灰底色、蓝色选中反馈和主按钮，保留紫色应用图标。
- 新建、生成、保存和删除操作必须有加载、成功或错误反馈。
- 删除等破坏性操作必须二次确认。
- 画布平移、缩放、选择、拖动和居中定位必须真实可用。
- 修改数据持久化逻辑时必须兼容已有本地数据。
- 不要在渲染进程中直接访问 API Key、文件系统或数据库。
- 需求文档与真实运行行为冲突时，先确认产品意图再大范围重构。

## 开发完成标准

提交代码前至少完成：

- 对应功能能够从 UI 入口完整操作成功。
- 取消操作保留原作品。已取消的后台任务保留记录，迟到结果不会写回。
- 失败状态有明确提示，不会伪装成成功。
- 重启应用后，已经保存的画布、图片、位置和版本仍然存在。
- `npm run build` 通过。
- 控制台没有由本次修改引入的持续错误。
- UI 修改与 `docs/design` 中的真实运行基线保持一致。

更完整的逐项验收标准请查看 [需求文档](./docs/需求文档.md#11-验收标准)。

## 本地数据位置

数据库文件名为：

```text
lumina-studio.db
```

数据库位于 Electron 用户数据目录中的 `lumina-ai-design-studio`，供出图和旧版本使用。旧版 `models.json` 会在首次启动时自动迁移。

旧库升级前，应用会在数据库同级目录创建备份文件夹，将原库保存为 `original.db`，再用事务升级。备份目录取决于升级前的版本。

| 升级前的版本 | 备份目录 |
| --- | --- |
| M3，已有分层协同和 AI 备选 | `lumina-studio.db.before-image-jobs-随机后缀` |
| M2，已有画布上的设计稿卡片 | `lumina-studio.db.before-design-collaboration-随机后缀` |
| M1，已有独立稿 | `lumina-studio.db.before-design-cards-随机后缀` |
| 更早版本 | `lumina-studio.db.before-designs-随机后缀` |

备份包含升级前的作品和模型配置，请妥善保管。备份失败时程序会停止升级并提示检查磁盘空间和目录权限。
