# AI 孩子

一个在 Windows 上运行的 Electron 桌面伙伴，支持聊天、记忆、主动消息、像素画、共创画布和小屋活动。

## 下载与初次使用

1. 打开 [最新版本](https://github.com/tuoniqwq/ai-child/releases/latest)，在 Assets 中下载文件名以 `Windows-x64-Setup.exe` 结尾的安装程序。GitHub 自动生成的 Source code 压缩包只含源码。
2. 在 64 位 Windows 上安装，打开「AI 孩子」，点击「去设置」。安装程序没有代码签名，下载后可用 PowerShell 的 `Get-FileHash` 与发布页的 SHA-256 核对。
3. 配置兼容的模型服务，按服务商要求填写模型名和 API 密钥，再给孩子取名。在线服务可能收费，使用时请留意自动任务和用量设置。

## 隐私与反馈

聊天记录和设置保存在安装目录的 `data` 文件夹。可从托盘菜单打开数据文件夹，另请留意设置中的备份位置。升级前请先从托盘退出并备份，卸载会保留已有个人数据。

对话会提交给你配置的模型服务。分享文件、开启识图或使用联网功能前，请检查接收方和授权范围。请勿将自己的运行目录打包发给别人。

遇到问题或有功能建议，欢迎[提交 Issue](https://github.com/tuoniqwq/ai-child/issues/new)。请写明程序版本、Windows 版本、操作步骤、预期结果和实际现象。Issue 对公众可见，请隐去密钥、聊天原文和个人信息。

## 目录

- `main.js`、`preload.js` 负责主进程和窗口通信。
- `core/` 包含聊天、记忆、绘图、文件读取和备份等逻辑。
- `ipc/`、`renderer/` 包含桌面交互和界面。
- `assets/` 仅包含随程序分发的内置素材。
- `tests/` 包含自动化测试和隔离桌面测试入口。

## 测试

在 Windows 上用 Node.js 24 运行以下命令。

```powershell
node --test --test-concurrency=1 --test-reporter=spec tests/*.test.cjs
```

桌面集成测试需要独立的 Electron 测试副本和临时数据目录。测试会写入模拟数据，不能在日常使用的程序目录里直接运行。

## 数据与发布

Git 仓库保存源代码、内置素材和测试。Windows 安装程序通过 GitHub Releases 单独分发。0.10.50 的公开安装包使用 Electron 45.7.0 x64，随附 Electron 与 Chromium 的许可文件。
