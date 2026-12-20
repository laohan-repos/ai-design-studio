# M5 · 从实拍商品到竖版交付

使用 [Tiia Monto 的 Sony A5000 实拍照片](./assets/README.md) 和项目的 [出图 Logo](../../src/assets/chutu-logo.png) 排版。照片及海报改编作品按 [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/) 提供。示例价格为测试数据。素材、图层和导出全在本机处理，无需生图模型或 API Key。

[![三套可编辑方稿](./samples/01-three.png)](./samples/01-three.png)

| 交付文件 | 尺寸 | 价格 | 验证重点 |
| --- | --- | --- | --- |
| [A 日光画报](./samples/A.png) | 1080 × 1080 | ¥1,699 | B 改价后 A 的内容和修订均保持不变 |
| [B 晴空漫游初稿](./samples/B-initial.png) | 1080 × 1080 | ¥1,699 | 与 A、C 共用同一版商品和 Logo |
| [B 桌面调整后](./samples/B.png) | 1080 × 1080 | ¥1,499 | 保存价格和拖动后的位置，保留 MCP 更新的背景与标题 |
| [C 蓝调时刻](./samples/C.png) | 1080 × 1080 | ¥1,699 | 机型文字位于相机后，B 的编辑不改变 C |
| [D 晴空漫游竖版](./samples/D.png) | 1080 × 1620 | ¥1,499 | 复制 B 最新修订后重新布局，保留 B 方稿及各个可编辑层 |

## 亲自接手

在仓库根目录安装锁定的依赖后运行 `npm run demo:m5`。应用会启动一个独立测试副本，自动完成三稿并打开 B 的价格层。

1. 输入新价格，例如 ¥1,299，点「应用文字」。还可以选「主体」拖动相机。
2. 点左上角返回画布。脚本重新读取 B 的已保存修订，生成独立的 D 稿，把 B 和 D 保存为 PNG。保持原价返回将结束演示。
3. 本次结果在终端显示的 `release/m5/flow-随机值/` 下。B.png 和 D.png 分别是方版和竖版。可在演示窗口继续调整，关闭后本次演示结束。每次执行都使用新资料库。

日常使用时，在自己的画布选择商品和 Logo，再按 [Codex 和 WorkBuddy 分步示例](./双客户端操作.md) 交接。可复用 [商品海报 Skill](../../skills/chutu-product-poster/SKILL.md)。示例文案与背景色可以替换。

## 2026-12-20 验收记录

在 macOS 27.3 ARM64 上运行 `npm run test:m5`。此命令先做类型检查和生产构建，再启动 Electron。测试副本仅重定向资料库、下载目录和本机 MCP 端口。脚本使用 MCP SDK 的 Streamable HTTP 连接，所有设计稿读写、预览和交付由出图的 MCP 工具完成。Playwright 通过桌面按钮、输入框、鼠标和快捷键模拟用户操作。没有使用真人试用数据，尚未在 Codex 与 WorkBuddy 两个独立客户端各自完成整套实测。

- MCP 导入两张图。桌面多选后通过 `get_editor_context` 核对素材及版本，创建 A、B、C。重发同一创建请求不会多建稿。
- [桌面接手](./samples/02-price.png)后先修改价格，恢复 AI 编辑。价格尚未提交时 MCP 仅将 B 的浅紫渐变换成天蓝渐变。输入框保留 ¥1,499。用户应用后拖动主体，位置从 (124, 296) 变为 (145, 310)。
- 桌面选中标题后，MCP 核对层 ID，将标题纵坐标从 146 改为 126。桌面一次撤销只还原标题，重做后整稿与上移后相同。最近四步来源依次为 AI、用户、用户、AI。
- [从 B 复制 D](./samples/03-portrait.png)，重新设置竖版画布、渐变、组件位置与字号。核对 B 未变化、A 和 C 的内容与修订不变。重新发送同一导出请求会返回同一文件路径。
- 重启应用并重新连接 MCP。四份设计稿各自重新导出，PNG 字节与重启前一致。见 [价格、位置、历史及文件摘要](./reports/posters.json)。
- 另用 `node scripts/m5/acceptance.mjs --manual-smoke` 模拟在交互演示中把价格改为 ¥1,299，已验证竖版沿用本次手动输入。
- `npm test` 共 101 项通过。自动化脚本见 [流程断言](../../scripts/m5/acceptance.mjs)、[布局操作](../../scripts/m5/posters.mjs) 和 [隔离启动](../../scripts/m5/studio.mjs)。

## 安装和升级

以原有 1.0.0 安装包和本地构建的 1.1.0-rc.1 候选包测试。候选包、校验记录和测试资料都在 `release/m5/`，未对外发布。

| 平台 | 已完成 | 仍需验证 | 记录 |
| --- | --- | --- | --- |
| Mac ARM64 | 原生全新安装、升级、备份、重启、导出 | 公证和下载后首启 | [原生记录](./reports/mac-arm64.json) |
| Mac x64 | Rosetta 下运行 Intel 包，同样完成安装升级和导出 | Intel 真机 | [转译记录](./reports/mac-x64.json) |
| Windows x64 | 解包核对 8,743 个文件、程序与原生模块架构 | 实机全新安装及旧版升级 | [离线记录](./reports/windows-x64.json) |
| Windows ARM64 | 解包核对 8,742 个文件、程序与原生模块架构 | 实机全新安装及旧版升级 | [离线记录](./reports/windows-arm64.json) |

**兼容性变更**　Mac 候选包的最低系统版本从 macOS 11 升到 13。Mac 为本地临时签名，Windows 未签名。详细复现步骤和回退办法见 [Mac 实测](./mac.md) 和 [Windows 验收](./windows.md)。Windows 实机工具包按架构分别包含旧包、候选包、校验值、素材和 [验收脚本](../../scripts/m5/windows-smoke.mjs)，解压后在干净测试账号中使用。
