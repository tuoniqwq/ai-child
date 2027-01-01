# 从干净源码到 Windows 桌面验证

在 Windows x64 上使用 Git、Node.js 24 和 PowerShell 7.4 或更高版本。这里的命令从仓库根目录执行。`package.json` 没有安装脚本和 npm 依赖。单元测试和生成应用包都不需要用户密钥。

## 取得源码

```powershell
git clone https://github.com/tuoniqwq/ai-child.git
Set-Location -LiteralPath .\ai-child
git status -sb
git rev-parse HEAD
node --version
node -p "require('./package.json').version"
```

已有工作区先核对差异。打包工具用 Git 的跟踪清单，直接下载的源码 ZIP 缺少 `.git`。在干净克隆中复现最简单。

## 完整测试

```powershell
node --test --test-concurrency=1 --test-reporter=spec tests/*.test.cjs
```

单独排查交接时的几组案例，可以运行下面的命令。

```powershell
node --test --test-concurrency=1 --test-reporter=spec tests/agency.test.cjs tests/skills.test.cjs tests/review-141.test.cjs tests/review-142.test.cjs
```

检查退出码和失败数。测试用到模拟时间、本地服务及临时文件。不要把日常数据复制进测试目录。

## 历史检索基准

```powershell
node --expose-gc tools/check-history.cjs
```

脚本在系统临时目录里建立 24 个月、每月 1000 条虚构聊天。它会核对命中内容和打开归档的次数，记录省内存模式的堆增量、首次检索和重复检索的耗时。请在相同 Node.js 版本和相近负载下对照。堆增量只反映这个测试进程里的 JavaScript 对象，不能直接当作整个桌面程序的内存占用。

## 真实对话能力测试

常规测试和完整桌面检查都不消耗真实模型额度。仅在已授权使用当前聊天服务的 Windows 设备上，按需单独运行以下检查。可在更换模型或更新对话功能后复测。

```powershell
.\tools\check-desktop.ps1 -ElectronExe $exe -LiveAbilitiesOnly
```

这里的 `$exe` 是实际安装程序的可执行文件。检查使用安装目录的服务商配置和当前账户的 Electron 加密环境。隔离副本仅临时使用系统保护的加密配置，退出后清理。程序发送虚构性格、合成花盆、固定测试问题和本次模型回答，最多六次请求。不会读取个人聊天、记忆或附件。检查报告区分本机分流和真实模型判断，列出服务商返回的用量。中断或超时可能没有回传用量。排查分类时可同时加 `-IntentOnly` 跳过前三轮聊天，仍会用真实服务判断一条口语问题。单项诊断最多等 45 秒来区分答错与慢响应，超过程序实际等待时间仍标记为未通过。关键词检查只是初筛，仍需阅读实际回答，检查因果关系和是否虚报操作。请勿把本地运行结果提交到仓库。

## 桌面测试

准备一套可信的 Windows x64 Electron 运行时，保留它原有的 DLL、资源和 `locales` 目录。也可使用已有桌面程序的运行时。把示例中的路径换成实际可执行文件路径。交接验证所用的本机运行时报告 Electron 33.4.11，这只记录测试环境，不是对新发行版的版本要求。

```powershell
$exe = 'C:\Electron\electron.exe'
.\tools\check-desktop.ps1 -ElectronExe $exe
.\tools\check-desktop.ps1 -ElectronExe $exe -Full
```

- 默认跑 `atelier`、`review-162`、`house`、`growth`、`review-141`、`skills`、`agency` 七个场景。`-Full` 包含这七个及其余常规场景，共 39 个。看每项结果、最后的通过数和命令退出状态。
- `atelier` 用临时画布生成静音视频与截图，验证截帧、取消和确认。用离线音频上下文检查两种合成音色，无需播放声音或采集系统音频。
- [检查脚本](tools/check-desktop.ps1) 复制指定运行时所需的文件，在系统临时目录中生成应用包，并为每个场景创建独立的 `data`、窗口配置和本机模拟服务。运行时可能出现测试窗口。不会启动输入路径处的原程序。
- [桌面入口](tests/desktop-review.cjs) 会在测试程序旁写入模拟配置。切勿把它放到日常程序中执行。真实设备音量检查 [另有入口](tests/desktop-volume.cjs)，常规场景不启用它。
- 遇到超时或目录异常时，先检查脚本报告的位置和测试进程。只处理本次创建的临时目录。不要结束所有同名进程。

## 生成和核对应用包

[打包工具](tools/app-asar.cjs) 从 Git 取得运行文件名单，读取这些文件当前在工作区的内容。未提交的已跟踪修改也会进入包。新文件需审查并加入 Git 才会被收录。默认拒绝未支持的运行路径、链接、空文件和超过 4 MiB 的单文件。新增素材类型时一起检查 `.gitignore`、工具清单和测试。

以下示例创建一个唯一的临时输出目录。保留验证结果供本次交付，使用完后核对路径再清理。

```powershell
$out = Join-Path ([IO.Path]::GetTempPath()) ('ai-child-build-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $out | Out-Null
$package = Join-Path $out 'app.asar'
node tools/app-asar.cjs pack $package
if ($LASTEXITCODE) { throw '生成失败' }
node tools/app-asar.cjs check $package
if ($LASTEXITCODE) { throw '核对失败' }
Get-FileHash -Algorithm SHA256 -LiteralPath $package
```

`pack` 只创建新文件，拒绝覆盖。`check` 只读现有包，输出内部版本和 SHA-256，再和当前源码生成的包逐字节比较。可独立检查已有安装。

```powershell
$installed = Join-Path (Split-Path -Parent $exe) 'resources\app.asar'
node tools/app-asar.cjs check $installed
```

这里的 `$exe` 要指向已安装的 AI 孩子程序。原版 Electron 可能没有该包。外壳文件版本、应用版本和 Git 提交号各自独立。仅比较版本号不足以判定相同。有差异时保留两份，查清原因再决定哪份应当部署。

`check` 退出码为 0 表示整包字节相同。退出码为 2 表示只有文本换行不同，工具会列出文件名。交接时曾在本机的 `renderer/pet.js` 上遇到 CRLF 和 Git 检出的 LF 不同。其他非零结果表示校验未通过，请检查源码和打包方式。安装时仍以实际测过的包的完整哈希为准。

## 本机更新与回滚

1. 只有用户授权安装并且有目标设备访问权限时才切换。先核对目标程序、数据路径、当前版本和新包哈希。确认待安装包和桌面验证包的 SHA-256 一致。
2. 等待正在生成的回复完成，从托盘正常退出，确认目标路径的进程已结束。单独备份原 `resources/app.asar` 和实际数据目录，验证备份可读。不要将备份提交到 Git。
3. 保持同一兼容运行时，只替换目标 `resources/app.asar`。核验哈希和内部版本。重新启动后检查历史记录、待办和小屋能否正常读取。无需为此发送真实模型请求。
4. 校验或启动失败时退出程序，恢复原包并核对其哈希。若发生过数据迁移，先保留当前数据并评估兼容性。覆盖数据会丢失更新后的内容，需要单独确认。
5. 回报本地部署、源代码同步和安装包发布各自的结果。仓库工具只生成 `app.asar`，不制作或签名 Windows 安装程序。Git 推送不会自动创建安装包。

## 已获授权时同步主仓库

暂存本次相关文件后检查 `git diff --cached` 和 `git diff --cached --check`。确认当前分支是 `main`，`git remote get-url --push --all origin` 只有 `https://github.com/tuoniqwq/ai-child.git`。创建提交后正常执行 `git push origin main`。对比 `git rev-parse HEAD` 与 `git ls-remote origin refs/heads/main` 的提交号。推送被拒时先获取远端变化，保留双方提交并重新验证。
