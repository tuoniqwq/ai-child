# AI 孩子

一个在 Windows 上运行的 Electron 桌面伙伴，支持聊天、记忆、主动消息、像素画、共创画布和小屋活动。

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

仓库保存源代码和测试。运行时、打包产物、服务商配置、API 密钥、聊天记录、记忆、个人图片和本机备份都留在本地。请单独备份自己的数据目录。
