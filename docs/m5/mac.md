# macOS 安装和旧库升级实测

2026-12-20，在 macOS 27.3 的 Apple Silicon 主机上测试了两个架构。测试用只读挂载的 DMG 和独立的临时应用目录。每个架构实际启动四次，包括旧版、升级后首次打开、升级后重启和空资料库首次打开。

| 安装包 | 运行环境 | 全新安装 | 从 1.0.0 升级 | 保留资料和备份 | 重启与 PNG 导出 |
| --- | --- | --- | --- | --- | --- |
| 出图-1.1.0-rc.1-arm64.dmg | Apple Silicon 原生 | 通过 | 通过 | 通过 | 通过 |
| 出图-1.1.0-rc.1-x64.dmg | Apple Silicon 上的 Rosetta，进程为 x64 | 通过 | 通过 | 通过 | 通过 |

**升级前请先检查系统版本。** 两个 1.0.0 包的最低 macOS 版本字段为 11.0。候选包采用 Electron 44.8.0，最低版本字段已升至 13.0。仍在使用 macOS 11 或 12 的用户应保留旧版。测试未覆盖 Intel 真机、最低系统版本或跨架构切换。

候选包只用于本地测试。两份 DMG 都通过了磁盘映像校验，应用副本也通过了 `codesign --verify --deep --strict`。此次采用本地临时签名，未做 Developer ID 签名、公证或互联网下载后 Gatekeeper 首启验收。

## 实测内容

1. 只读挂载对应的 1.0.0 镜像，用 `ditto` 复制应用，卸载镜像，再启动安装副本。旧版运行时为 Electron 33.4.11。通过应用已有的桌面接口写入 [Sony A5000 商品图](./assets/sony-a5000.png)、两个版本和带独立价格层的默认海报。原稿价格为 ¥ 1699。
2. 关闭应用，保留测试资料库，在同一安装位置换成候选包。验证旧库版本从 0 升至 4，资料库和升级前的自动备份都通过 SQLite 完整性检查。两个图片版本的内容分别与素材逐字节一致。
3. 从原海报复制独立设计稿，把画布调整到 1080 × 1620，将副本价格改为 ¥ 1599，原稿仍为 ¥ 1699。暂停后台队列并退出。
4. 重启同一安装副本后，核对画布名、两个版本、独立稿 ID、两个价格和队列暂停状态。再次导出的方图和竖图分别与重启前逐字节相同。升级前后原海报的 PNG 也相同。
5. 以全新资料库启动候选包，重新导入和编辑，检查数据库及方图导出。四次启动均使用未修改的应用包。测试没有替换系统应用，没有读写日常资料库，也没有开启 MCP 服务。手动改价及 MCP 协同另行验收。

## 安装与回退

正式安装前，退出「出图」并备份 `~/Library/Application Support/lumina-ai-design-studio/` 整个目录。Apple Silicon 选 arm64，Intel 选 x64。打开相应 DMG，把「出图」复制到「应用程序」并替换旧版。启动后检查旧画布、图片版本、默认海报与导出。

从 1.0.0 升级时，自动备份位于上述目录下的 `lumina-studio.db.before-designs-*/original.db`。如需回退，先退出新版并另存当前资料库，保留升级后新增的工作。再恢复升级前备份的完整目录并使用旧版。此次验证了备份的可读性和图像完整性，未在用户资料库执行回退。

## 复现

在仓库根目录使用项目锁定的依赖和原始 `release/出图-1.0.0-*.dmg`。脚本默认加载项目的 `playwright-core`，也可用 `CHUTU_PLAYWRIGHT` 指向独立安装的 Playwright。本次使用 Node 22.22.2 和 Playwright Core 1.66.0。执行测试前需确保现有 `out/` 与候选包对应。构建脚本会拒绝覆盖已有候选包，已有包时可直接运行最后两行。

```sh
npm ci
npm run build
node scripts/m5/mac-build.mjs arm64
node scripts/m5/mac-build.mjs x64
node scripts/m5/mac-check.mjs arm64
node scripts/m5/mac-check.mjs x64
```

[构建脚本](../../scripts/m5/mac-build.mjs)校验 Electron ZIP 和跨架构画布模块的摘要，生成本地候选 DMG。[验收脚本](../../scripts/m5/mac-check.mjs)用 Playwright 控制已复制的应用，通过 `HOME`、`CFFIXED_USER_HOME` 和独立用户目录隔离资料与导出。完整结果写入 `release/m5/*.dmg.check.json`。如需检查临时安装目录，可预设 `CHUTU_KEEP_TEMP=1`。

| 2026-12-20 本地文件 | SHA-256 |
| --- | --- |
| ARM64 候选 DMG | `c57496fab492f24e55e35e9a00517cc30e48d1514f98bbfd523af12f12db41f0` |
| x64 候选 DMG | `3c4c2b2c33ac54900fdea763459450be4d774b92328ece75170144e3025eda9a` |
| 升级检查用原稿 1080 × 1080 PNG，两种架构一致 | `c1f31614721f1ddfbc615cb1b25392f4b5816dfd648aed91d1f598dd0a3932e8` |
| 升级检查用副本 1080 × 1620 PNG，两种架构一致 | `842d6dd68c14e862ed1a63f369738141ddb2a5db9a6c86e158531553d24eb689` |
