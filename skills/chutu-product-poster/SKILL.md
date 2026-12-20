---
name: chutu-product-poster
description: 用「出图」本机 MCP 将商品照片、Logo 和文案排成可编辑的独立海报。适用于多方案比稿、用户手改价格后接续编辑、另做竖版及按修订导出。
---

# 商品海报协作

使用出图的设计稿工具。按用户指定的稿数、尺寸和交付范围工作。仅排版已有图片时，直接使用素材图层，无需发起付费生图或重绘。

## 定位素材和稿件

- 先读 `get_editor_context`。多选商品和 Logo 时取 `canvas.id`、`selectedArtworks[].artworkId` 与各自的 `currentVersionId`。用 `get_artwork_preview({artworkId, versionId})` 辨认角色，勿按选择顺序猜测。用指定版本时以该版本为准。
- 用户说「这版」时核对 `designTarget.designId`，说「这个图层」时还要核对 `activeLayerId` 与 `activeLayer`。多选时看 `selectedDesigns`，按名称找稿可用 `list_designs({canvasId})`。目标有歧义时先澄清。切换客户端后重读现场。
- 每次用 `get_design({designId})` 取得 `design.revision` 和 `document`。像素尺寸来自 `document.width/height`，画布卡片的大小只用于摆放。保存稿件名与 ID 的对应关系，列表会随修改重新排序。

## 分层制稿

1. 为每套独立方案调用 `create_design({canvasId, artworkId, versionId, name, requestId})`，主图用商品版本。已有合适底稿时可用 `duplicate_design` 复用。记录回执 `design.designId`，后续操作始终指向对应稿件。
2. 用 `edit_design({designId, expectedRevision, requestId, operations})` 编排，每组操作对应一次撤销。用 `set_subject` 的 `subject` 调商品，用 `set_background` 的 `background` 配底色。需要时以 `add_image` 添加 Logo，传 `layerId`、`artworkId`、`versionId`，用 `set_image` 的 `layerId` 和 `layer` 调整位置及大小。副本已有 Logo 时复用原层。
3. 标题和价格各用一个 `upsert_text`。新稿可用 `title`、`price` 作 ID，已有稿从 `document.textLayers` 查实际 ID。完整的 `layer` 含 `id, text, x, y, width, fontSize, color, weight, align, visible`。使用用户提供的价格、币种和产品信息。
4. 让各方案在构图、信息层级或色调上有清晰差异。用 `preview_design({designId, expectedRevision, size:"current"})` 逐稿看合成效果，检查商品比例、Logo、标题换行、价格与留白。用户要先比稿时，在此交接。

## 接续人工修改

- 人工输入或拖动期间，若 `exclusive` 为假且 `pendingLayerId` 明确，只提交不涉及该层的操作。例如改价期间只发一项 `set_background`。整稿锁定、手动接管或忙碌原因不明时等用户完成。复制、历史跳转与导出都等 `busy` 为假。
- 移动选中标题时匹配 `"text:" + layer.id === activeLayerId`，复制该完整文字层，只改指定字段。上移 20 像素用 `y - 20`，单独提交。图片层 `image:logo` 用 `set_image` 时传 `layerId:"logo"`。核对未涉及的价格、主体和其他图层仍与最新保存状态一致。
- 写入前将 `expectedRevision` 设为对应稿的已读修订。新操作使用唯一 `requestId`。响应丢失时用相同工具、参数与 ID 重试，收到旧回执后先重读当前稿。出现 `DESIGN_BUSY` 或 `REVISION_CONFLICT` 先重读并核对目标。若 `applied:false`，将备选交给用户比较，停止该项写入，不用新修订强行覆盖。遇到 `REQUEST_CONFLICT` 核对原操作和文件，避免重复创建或导出。

## 另做竖版并交付

1. 重读用户选定的最新稿，确认价格和主体位置已保存。用 `duplicate_design({designId, expectedRevision, requestId, name})` 创建副本，后续只改新 ID，使用副本自己的修订。
2. 在副本先做 `set_canvas_size`，传目标像素宽高及 `anchor`，例如 `"top-left"` 保持原坐标。重排商品、Logo 与文字，保留最新文案和金额。扩展画布会保留原渐变或背景图的范围，检查新增区域；需要铺满渐变时在改尺寸后重设渐变。通过 `get_design` 和预览核对成稿与原稿。
3. 用户要求导出时，按已核对的稿件和修订逐份调用 `export_design({designId, expectedRevision, requestId, name, size:"current", format:"png"})`，也支持 `"jpeg"`。若修订有变先重读并复核。核对回执 `designId, revision, width, height, path` 和可能的 `warning`，按实际路径交付。仅预览或改变导出比例不会创建独立竖稿。
