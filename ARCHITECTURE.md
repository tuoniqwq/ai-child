# 代码地图

入口是 [package.json](package.json) 指向的 [main.js](main.js)。主进程创建窗口、组织服务并处理本地数据。窗口通过 [preload.js](preload.js) 暴露的 `window.child` 方法和事件与主进程通信。主要窗口在 [renderer/index.html](renderer/index.html)，桌面小人在 [renderer/pet.html](renderer/pet.html)。

## 从症状找代码

| 症状 | 建议跟踪顺序 | 回归入口 |
| --- | --- | --- |
| 消息重复、窗口重开后丢回复 | [队列](core/chat-queue.js) → [聊天流程](ipc/chat.js) → [写入](core/memory.js) → [气泡](renderer/renderer.js) | [聊天上下文](tests/chat-context.test.cjs)、桌面 `review-044` |
| 时间答错、提醒没进列表 | [时钟](core/util.js) → [命令](core/chat-commands.js) → [时间解析](core/reminder-time.js) → [保存](ipc/chat-input.js) → [计时](core/reminders.js) → [待办界面](renderer/todos.js) | [跨日](tests/review-142.test.cjs)、桌面 `background-reminder` |
| 切换模型、文件或图片发错接收方 | [优先级](core/provider-routing.js) → [接收范围](core/recipients.js) → [附件上下文](core/file-context.js) → [服务请求](core/brain.js) | [路由](tests/provider-routing.test.cjs)、[附件](tests/attachments.test.cjs) |
| 许诺画画却没收到、无法识别旧画 | [计划](core/plan-state.js) → [绘画](ipc/drawing.js) → [像素渲染](core/pixelart.js) → [画作索引](core/artwork-index.js) → [重发](core/artwork-replay.js) | [主动画画](tests/proactive-drawing.test.cjs)、[重发](tests/artwork-replay.test.cjs) |
| 旧聊天不见了、回忆不相关 | [归档格式](core/archive-text.js) → [历史检索](core/historyview.js) → [增强请求](ipc/chat-request.js) 或 [历史界面](renderer/history.js) | [索引](tests/review-056.test.cjs)、[月档](tests/migration-intent.test.cjs) |
| 不主动、只画画、反复提同一件事 | [主动调度](core/proactive.js) → [独处记录](core/life.js) → [活动选择](core/agency.js) → [预算](core/comfort.js) | [自主选择](tests/agency.test.cjs)、[小屋生活](tests/living.test.cjs) |
| 问题、未来信、性格变化与留画 | [反思](core/reflect.js) / [独处](core/life.js) → [成长记录](core/growth.js) → [手记和相册](core/keepsakes.js) → [展示](renderer/journal.js) | [多日模拟](tests/growth.test.cjs)、[桌面 growth 场景](tests/desktop-review.cjs) |
| 创作间、礼物、书稿、选展、看电影或小调 | [状态和创作选择](core/atelier.js) → [确认和请求](ipc/atelier.js) → [界面](renderer/atelier.js) / [媒体](renderer/atelier-media.js) | [创作间](tests/atelier.test.cjs)、桌面场景 `atelier` |
| 房间、兴趣、技能状态异常 | [小屋](core/workshop.js) → [布置](core/room.js) / [故事](core/story.js) / [技能](core/skills.js) → [界面](renderer/workshop.js) | [小屋](tests/workshop.test.cjs)、[故事](tests/story.test.cjs)、[技能](tests/skills.test.cjs) |
| 家具、礼物、跨房间移动、相册或小游戏 | [目录与寻路](core/house.js) → [状态与权限](core/house-state.js) → [小屋界面](renderer/house-ui.js) / [像素场景](renderer/house-art.js) / [小游戏](renderer/house-games.js) / [本机进度](core/room-games.js) | [小屋 2.0](tests/house.test.cjs)、桌面场景 `house` |
| 花期、压花、换种、来客和小人动作 | [生长和环境](core/plant-climate.js) → [花与来客](core/garden.js) → [独处选择](core/life.js) / [保存](core/workshop.js) → [动作控制](renderer/pixel-room.js) / [房间](renderer/house-ui.js) | [生长](tests/plant-climate.test.cjs)、[花盆和来客](tests/garden.test.cjs)、[自主选择](tests/agency.test.cjs)、桌面场景 `house` 和 `review-068` |
| 电脑音量、音频确认异常 | [音量界面](renderer/sound.js) → [声音 IPC](ipc/sound.js) → [系统音频](core/system-sound.js) | 先查模拟桌面场景。真实设备另需授权 |

## 记忆、约定、日历和时光

[经历记录](core/continuity.js) 读取各功能已有存档。更正只修改长期事实和同文档案，历史原文保留。引用核对依赖消息时间、摘要与位置，原话归档后展开时才查对应月份。[成长](core/growth.js) 处理有理由的观点和可选回顾。[故事交互](ipc/story.js) 单独核对手动比较和翻看时的接收方与授权。不要将日历的聊天预览或整份相册传给模型。

## 一轮聊天里的四个判断

1. **收到了什么。** [聊天输入](ipc/chat-input.js) 核对媒体、权限、本地命令和用户原话。[意图判断](core/intent.js) 只能提议。检查本机能否直接处理、是否需要确认，以及本次哪些资料允许发出。
2. **模型真正看到了什么。** [对话规则](core/dialogue.js) 处理话题、例句、身份和口吻。[请求组装](ipc/chat-request.js) 合并 [提示词](core/prompt.js)、近期聊天、回忆和技能。模型上下文不足可能裁掉资料。技能本用 `onFitted` 核对是否实际用过提示。「本轮说明」取最终请求的统计，话题线索不代表工具已执行。检查重试时的时钟、模型、接收方和预算。
3. **真正完成了什么。** [聊天流程](ipc/chat.js) 区分本机答复、流式回复、图片和保存重试。核对原话、结果和本地状态分别有没有落盘。重试不能把已经完成的绘画或写入再执行一次。
4. **用户看到了什么。** 主进程投递时窗口可能已经换了。核对当前窗口、历史加载顺序和卡片状态。已投递的提醒仍需用户勾选才完成。

## 数据生命周期

`main.js` 的 `dataDir()` 优先选择可执行文件同级已存在的 `data/`，否则使用用户主目录下的 `.ai-child/`。两处是不同的数据位置。换运行目录后发现空白，先查实际选中了哪一处，避免覆盖原件。

- [MemoryStore](core/memory.js) 管理近期聊天、记忆、设置、提醒、承诺和情绪等。聊天异步写临时文件再替换，近期原文逐条保存，超过约 1000 条后分批追加到月档。浏览翻页、检索和归档去重必须一同验证。
- `atelier.json` 单独保存作品、暂停项和版本号。窗口只收到已分享的内容，收到而未拆的礼物只返回编号和时间。原画仍在图片目录。创作间随完整数据备份保留，不进入记忆包。
- `workshop.json` 保存小屋状态，`skills.json` 保存技能和连载。`emotion.json` 包含生活记录和待交付画作等状态。图片文件和数据库记录需要对应起来。仅复制源码无法恢复这些内容。
- [备份](core/backup.js)、[导入检查](core/import-review.js)、[记忆包](core/pack.js) 涉及多份文件。[导入门控](core/chat-queue.js) 等待未完成的聊天、提醒和写入。不要绕过锁直接覆盖运行中的文件。
- [密钥处理](core/secure.js) 使用 Electron 提供的系统存储能力。纯 Node 环境可能退回明文。测试只能用假配置，备份也按敏感数据管理。

## 后台活动

`main.js` 启动提醒、主动联系、小屋、日记和备份等任务。主动联系受用户设置、勿扰、冷却和新消息影响。排查“没发消息”时先看是否主动选择了安静、服务是否可用、计划是否暂停，再追踪调用和投递。不要为了复现绕过隐私开关。
