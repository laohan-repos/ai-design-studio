# M5 · Windows 安装与升级核验

**截至 2026 年 12 月 20 日，Windows x64、ARM64 安装包的离线检查均通过，实际安装与升级待验证。** 本次运行环境为 Apple Silicon Mac，没有可用的 Windows 虚拟机或原生设备。两个候选包供内部测试，未做 Authenticode 签名，未发布。

## 本次检查记录

| 目标 | 原版本 | 本地候选版本 | 解包核对文件数 | Windows 全新安装 | Windows 旧库升级、重启和导出 |
| --- | --- | --- | ---: | --- | --- |
| Windows x64 | 1.0.0 | 1.1.0-rc.1 | 8,743 | 待测 | 待测 |
| Windows ARM64 | 1.0.0 | 1.1.0-rc.1 | 8,742 | 待测 | 待测 |

[构建脚本](../../scripts/m5/windows-build.mjs)对比了旧包与新包。NSIS 启动器均为 x86，实际架构按包内 `Chutu.exe`、根目录全部 DLL 和 Skia 原生模块的 PE 头判定。两套安装包中应用和原生模块对应各自目标架构。安装脚本按处理器类型拦截错包，尚需 Windows 验证拦截行为。

- 旧版 Electron 为 33.4.11。候选版本使用项目锁定的 44.8.0，下载包 SHA-256 与 Electron 包内校验清单一致。
- 每个候选包仅包含本架构的 Canvas 1.1.1 原生模块。npm 压缩包通过锁文件 SHA-512 验证，解包后的原生模块与同架构旧包逐字节一致。
- 候选包解包后，程序目录中的全部文件均与构建输入逐一比对。另查了主进程、预加载、渲染器、缩略图和图片编辑工作线程、局部重绘、ONNX 模型、WASM 与 YuNet 授权文件。
- 在独立 macOS Electron 测试副本中预跑了 Windows 验收脚本里的 MCP 和数据库断言。沿用新旧 Windows 软件包的应用代码，换成本机的 Electron 和 Canvas，隔离数据目录和端口。导入 [Sony A5000](assets/sony-a5000.png)、保存价格层、升级、旧库备份、重启与两次竖图导出均通过。两次 PNG 的 SHA-256 相同。这个检查不涉及 Windows 安装器执行、系统注册表、原生模块加载或 Windows 字体渲染。

### 本地文件

旧版在 `release/`，候选包与检查记录在 `release/m5/`。构建产物不随 Git 跟踪。校验值对应本次安装包，重新打包后应使用新生成的报告。

| 安装包 | SHA-256 |
| --- | --- |
| `Chutu-1.0.0-win-x64-setup.exe` | `c6a709c00c9339dae51391ece673c1c6870980b5ec173dc2f3a031421c5bf07d` |
| `Chutu-1.0.0-win-arm64-setup.exe` | `a598d0dc17c4542bc8bfcb7e618aadea3f9980d5bb5d5249afb000d54399dc28` |
| `Chutu-1.1.0-rc.1-win-x64-setup.exe` | `856d45f4f83749438f3bdc428567f09afdb8fc7598286c4ec26f1963ee947ebc` |
| `Chutu-1.1.0-rc.1-win-arm64-setup.exe` | `d9cd9a318df85de9d6d9579426b7b88d64e3ba73d51227eb044578ace87fa91d` |

## 在 Windows 上验证

本次已按架构整理 `release/m5/Chutu-M5-verify-win-x64.zip` 和 `release/m5/Chutu-M5-verify-win-arm64.zip`。任选对应架构的压缩包完整解压，在解压目录打开终端。包内已包含下面列出的文件，无需单独收集。

准备两种芯片各自的 Windows 测试环境。每次从干净的测试账号或虚拟机快照开始，事先安装 Node.js 22.16 或更高版本，启用 Windows PowerShell。请使用本地磁盘，避免网络共享目录。无需安装 npm 依赖，无需模型密钥。

向测试机复制以下文件并保持项目内目录结构。每台只需所测架构对应的文件。

- `scripts/m5/windows-smoke.mjs`
- `docs/m5/assets/sony-a5000.png`
- `release/Chutu-1.0.0-win-<arch>-setup.exe`
- `release/m5/Chutu-1.1.0-rc.1-win-<arch>-setup.exe`
- `release/m5/windows-<arch>-checks.json`

在项目根目录运行[验收脚本](../../scripts/m5/windows-smoke.mjs)。先测全新安装。

```powershell
node .\scripts\m5\windows-smoke.mjs clean
```

保存报告后，换新测试账号或恢复干净快照，再测升级。

```powershell
node .\scripts\m5\windows-smoke.mjs upgrade
```

脚本自动识别处理器并核对包哈希。若已有出图程序、资料库、旧程序备份或端口被占用，检查会停止。两条路径均会实际启动 NSIS 并安装应用，在新测试资料库中临时启用本机 MCP，使用真实商品图片测试。升级路径先装 1.0.0，创建画布、导入照片、保存可编辑价格，再退出应用并装候选包。验证项目如下。

1. 核对注册表版本、安装目录、程序与 Canvas 原生模块架构。
2. 核对旧海报修订号与价格、原图字节、SQLite 完整性、资料库版本和唯一升级备份。全新安装应无升级备份。
3. 在独立稿上写入价格，导出 1080 × 1620 PNG，暂停队列并正常关闭。重启后核对原图、价格和暂停状态，恢复队列，再次导出并比较 PNG 哈希。

成功时显示 `PASS`，在 `release/m5/tested-win-<arch>-<mode>-<时间戳>.json` 记录 Windows 版本、芯片、安装包与素材哈希、导出哈希和备份数。成功后停用测试账号的 MCP，保留测试应用和导出文件。需要两种架构各自的 clean 和 upgrade 共四份成功记录才能宣布 Windows 实机验证完成。

## 升级保护

[安装脚本](../../scripts/m5/windows-installer.nsi)沿用当前用户的 `%LOCALAPPDATA%\Programs\Chutu`，保留旧版的卸载注册项名称。升级前先退出出图。候选程序先解包到临时目录，原程序目录改名为 `Chutu.before-m5` 后再放入候选程序。已有该备份时安装器会停止，以免覆盖。卸载候选包时保留旧程序备份与用户资料库。

资料库在 `%APPDATA%\lumina-ai-design-studio`。测试旧库首次升级前会生成 `lumina-studio.db.before-designs-<随机值>\original.db`。旧版程序应配合升级前的资料库副本使用。需要回退时，先退出应用，另存当前数据和新导出文件，在测试环境恢复升级前快照。直接还原旧库会丢失升级后的改动。

## 在 macOS 上复核安装包

需要 Node、NSIS、ImageMagick、7-Zip 和项目依赖。可以用 `SEVEN_ZIP` 指定 `7zz`，也可用 `CHUTU_WIN_CACHE` 指定存放两个 Electron ZIP 与两个 Canvas TGZ 的缓存目录。下载时会验证项目锁定的摘要。

```sh
npm ci
npm run build
node scripts/m5/windows-build.mjs x64 --check-only
node scripts/m5/windows-build.mjs arm64 --check-only
```

省略 `--check-only` 可新建候选包及检查记录。若存在同名候选包，先将已有包和记录归档。构建不会修改 1.0.0 安装包或发布到远端。
